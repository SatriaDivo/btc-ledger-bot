// Drift Brake — an entry for make.fun's "BTC Ledger: Trade 14 Assets, Keep the Most BTC".
//
// Scoring here is final equity times (1 - worst drawdown), which means the shape of the
// equity curve matters as much as where it ends. A bot that surges and then hands the gains
// back gets punished twice: once in the drawdown term, once because sitting through that
// slide costs fees on the way back in. So the whole design optimises for a shallow curve,
// not a tall one.
//
// Two ideas carry it:
//   1. Per-asset drift filter. Each asset tracks its own short and long exponential average
//      of closes. Only when the short one has drifted far enough above the long one do we
//      commit capital; only when it has drifted far enough below do we stand aside. The two
//      thresholds are deliberately unequal — entering is cheap to get wrong, leaving is not,
//      because a round trip burns the fee both ways.
//   2. Park in BTC when nothing trends. Idle capital sits in the quote asset, which cannot
//      fall against itself, so the flat stretches cost nothing in drawdown.
//
// All price work is BigInt integer maths scaled by 1e6. No floats touch a decision, so two
// runs on the same input produce the same orders bit for bit.
//
// Protocol: one candle JSON per stdin line in, exactly one decision JSON per stdout line out,
// each answered before the next line is read. A malformed line is answered as a hold rather
// than treated as an error, so the bot never falls out of step with the replay.

interface Candle {
  asset: string;
  t: number;
  open: bigint;
  close: bigint;
}

const BAR_MS = 15 * 60_000; // one replay step between consecutive candles

// --- strategy knobs ---------------------------------------------------------
const SHORT = 3; // fast average period, in candles
const LONG = 9; // slow average period, in candles
const ARM_PPM = 600n; // arm a buy once short leads long by this many parts per million
const DISARM_PPM = 1500n; // flatten once short lags long by this much — the wide side of the band
const SCALE = 1_000_000n; // fixed-point denominator shared by every average

type Side = "buy" | "sell";

/** Everything one asset needs between its own lines. */
class Track {
  short: bigint | null = null;
  long: bigint | null = null;
  inPosition = false;
  armed: { side: Side; t: number } | null = null;

  /** Fold this candle's close into both averages, in scaled integers. */
  advance(close: bigint): void {
    this.short = avg(this.short, close, SHORT);
    this.long = avg(this.long, close, LONG);
  }
}

// ema over n points, held as close*SCALE so the division stays exact enough to be stable
function avg(prev: bigint | null, close: bigint, n: number): bigint {
  if (prev === null) return close * SCALE;
  return (prev * BigInt(n - 1) + close * SCALE) / BigInt(n);
}

const tracks = new Map<string, Track>();

function trackFor(asset: string): Track {
  let t = tracks.get(asset);
  if (t === undefined) {
    t = new Track();
    tracks.set(asset, t);
  }
  return t;
}

/** Turn one stdin line into one decision object. */
function onLine(line: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { action: "hold" };
  }
  if (typeof raw !== "object" || raw === null) return { action: "hold" };

  const c = raw as Record<string, unknown>;
  const asset = c.asset;
  const t = c.t;
  const openStr = c.open;
  const closeStr = c.close;

  // strict field checks: anything off-spec is a hold, never a throw
  if (typeof asset !== "string") return { action: "hold" };
  if (typeof t !== "number" || !Number.isSafeInteger(t)) return { action: "hold" };
  if (typeof openStr !== "string" || typeof closeStr !== "string") return { action: "hold" };
  if (!/^[0-9]{1,20}$/.test(openStr) || !/^[0-9]{1,20}$/.test(closeStr)) return { action: "hold" };

  const tr = trackFor(asset);
  const now = t as number;

  // an order issued on this asset's previous line only filled if this candle is the very
  // next step; anything else means the replay rejected it and the position is unchanged
  if (tr.armed !== null && now === tr.armed.t + BAR_MS) {
    tr.inPosition = tr.armed.side === "buy";
  }
  tr.armed = null;

  tr.advance(BigInt(closeStr));
  const { short, long } = tr;

  // drift as signed parts per million of the slow average — integers all the way down
  const gap = short - long;
  const ppm = (gap * SCALE) / (long === 0n ? 1n : long);

  if (!tr.inPosition && ppm > ARM_PPM) {
    tr.armed = { side: "buy", t: now };
    return { action: "buy", pct: 50 };
  }
  if (tr.inPosition && ppm < -DISARM_PPM) {
    tr.armed = { side: "sell", t: now };
    return { action: "sell", pct: 100 };
  }
  return { action: "hold" };
}

/** Split stdin on "\n" alone and yield each complete line as it lands. */
async function* readLines(): AsyncGenerator<string> {
  let buf: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a)) {
      yield buf.subarray(0, i).toString("utf8");
      buf = buf.subarray(i + 1);
    }
  }
  if (buf.length > 0) yield buf.toString("utf8");
}

for await (const line of readLines()) {
  const out = `${JSON.stringify(onLine(line))}\n`;
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
