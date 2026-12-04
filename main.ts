// Drift Brake — a BTC ledger entry for make.fun.
//
// Why drawdown, not return: the score is F * (1 - max drawdown), where F is the
// final ledger. Growing fast and then handing it back costs twice over — once in
// the loss itself, and again because F is taken at the end, not the peak. So the
// bot is built around one rule: be in the market only while it is going our way,
// and sit in BTC the moment it is not. BTC flat against itself cannot produce a
// drawdown, which is what keeps the worst drawdown shallow.
//
// Signal, per asset on that asset's own line: two exponential moving averages of
// the close, both held as BigInt integers scaled by 1e6, so no float ever enters
// a decision. Long when the short average is ahead by an entry margin; out when
// it drops an exit margin behind. The two margins differ on purpose — a round
// trip costs 0.6% in fees, so a tight exit donates that to the exchange and a
// wide one makes the market pay for the trade instead.
//
// Wire protocol: one JSON line in, one JSON decision line out, in lockstep.
// Any line that cannot be parsed is answered as a hold rather than a crash, so
// the bot stays in step with the replay whatever arrives.

interface Candle {
  asset: string;
  t: number;
  open: bigint;
  close: bigint;
}

interface AssetState {
  short: bigint | null; // scaled by 1e6
  long: bigint | null;  // scaled by 1e6
  inPosition: boolean;
  queued: { side: "buy" | "sell"; t: number } | null;
}

// --- parameters ------------------------------------------------------------
const SHORT_N = 3;
const LONG_N = 9;
const ENTER_BAND = 600;   // parts per million of the long average
const EXIT_BAND = 1500;   // wider than entry, to keep fees from eating us
const BUY_FRACTION = 50;
const SELL_FRACTION = 100;
const MILLION = 1_000_000n;
const STEP = 15 * 60_000; // candle width in ms; used to confirm fills

const HOLD = { action: "hold" } as const;
const states = new Map<string, AssetState>();

function nextEma(prev: bigint | null, price: bigint, n: number): bigint {
  if (prev === null) return price * MILLION;
  const numerator = prev * BigInt(n - 1) + price * MILLION;
  return numerator / BigInt(n);
}

/** Fold one close into an asset's averages and return both, scaled. */
function fold(s: AssetState, close: bigint): { short: bigint; long: bigint } {
  s.short = nextEma(s.short, close, SHORT_N);
  s.long = nextEma(s.long, close, LONG_N);
  return { short: s.short, long: s.long };
}

function parseCandle(line: string): Candle | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const { asset, t, open, close } = o;
  if (typeof asset !== "string") return null;
  if (!Number.isSafeInteger(t)) return null;
  if (typeof open !== "string" || typeof close !== "string") return null;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return null;
  return { asset, t, open: BigInt(open), close: BigInt(close) };
}

function decide(line: string): object {
  const c = parseCandle(line);
  if (c === null) return HOLD;

  let s = states.get(c.asset);
  if (s === undefined) {
    s = { short: null, long: null, inPosition: false, queued: null };
    states.set(c.asset, s);
  }

  // An order sent on the previous line only fills if this line is the next
  // step. Anything else was rejected by the replay (no_candle) and the
  // position is whatever it was before.
  if (s.queued !== null && c.t === s.queued.t + STEP) {
    s.inPosition = s.queued.side === "buy";
  }
  s.queued = null;

  const { short, long } = fold(s, c.close);
  // trend strength, in ppm of the long average — integer maths only
  const denom = long === 0n ? 1n : long;
  const tilt = ((short - long) * MILLION) / denom;

  if (tilt > BigInt(ENTER_BAND) && !s.inPosition) {
    s.queued = { side: "buy", t: c.t };
    return { action: "buy", pct: BUY_FRACTION };
  }
  if (tilt < -BigInt(EXIT_BAND) && s.inPosition) {
    s.queued = { side: "sell", t: c.t };
    return { action: "sell", pct: SELL_FRACTION };
  }
  return HOLD;
}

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
  const out = `${JSON.stringify(decide(line))}\n`;
  if (!process.stdout.write(out)) {
    await new Promise<void>((r) => process.stdout.once("drain", r));
  }
}
