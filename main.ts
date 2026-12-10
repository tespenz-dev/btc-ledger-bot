// BTC Ledger bot — trend + mean-reversion on ETH, SOL and RAY quoted in BTC.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in on stdin per
// 15-minute step, one JSON decision line out on stdout before the next line
// is read. Nothing else is sent either way; stdin closes after the last line.
//   In:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//   Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//        (N a whole number, 20 to 100, percent of total holdings).
// Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
// All arithmetic here is BigInt: no float ever touches a price or a balance.
//
// How it decides (see STRATEGY.md for the full reasoning):
//   - It tracks its own ledger (BTC balance, quantities, latest closes) so
//     every buy/sell size is a percent of its own estimate of total holdings.
//   - Momentum entry: the 8-candle return is at least +0.50%, the close sits
//     above its 20-candle mean and that mean is rising -> buy 40%.
//   - Mean-reversion entry: the close is at least 2% under its 20-candle
//     mean while the 8-candle return is no worse than -0.50% -> buy 20%.
//   - Exits: a momentum position is sold in full once the close is 5% above
//     its 20-candle mean; a mean-reversion position once it is 1% above it.
//     Any position is sold in full when the trend breaks: the close falls
//     under its 40-candle mean while the 8-candle return is -1% or worse.
//   - At most 2 positions at once, a 24-step (6h) cooldown before re-buying
//     an asset it just sold, no new buys in the last 12 steps, and no trades
//     before 24 candles of history. No fixed stop-loss: the trend-break exit
//     is the loss control, so a choppy uptrend is not sold on every dip.
//   - Deterministic: no randomness, no clock, no network, no input besides
//     the candle lines. Two runs on the same candles answer identically.
//
// The grader runs `node /bot/main.ts` with this directory mounted at /bot
// (Node 22.18+ runs this erasable TypeScript as it is; standard library
// only, no imports). Lines are split on "\n" alone; every line read is
// answered, an empty one or one it cannot read with a hold.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = PBTC;
const TOTAL_STEPS = 288;

// Strategy constants (basis points unless noted).
const WARMUP = 24; // candles of history before any trade
const MOM_LB = 8; // momentum lookback, in candles
const MOM_BUY_BPS = 50n; // buy the trend at +0.50% over 8 candles
const MEAN_WIN = 20; // trend mean, in candles
const MEAN_RISE_LB = 8; // mean-rise lookback, in candles
const MR_BUY_BPS = -200n; // buy the dip at 2% under the 20-candle mean
const MR_EXIT_BPS = 100n; // sell the dip-buy at 1% above the mean
const TP_MOM_BPS = 500n; // sell the trend-buy at 5% above the mean
const EXIT_MEAN_WIN = 40; // trend-break mean, in candles
const EXIT_NEED_MOM_BPS = -100n; // trend break also needs -1% over 8 candles
const BUY_MOM_PCT = 40; // percent of total holdings, trend entry
const BUY_MR_PCT = 20; // percent of total holdings, dip entry
const MAX_POS = 2; // at most this many positions at once
const COOLDOWN = 24; // steps before re-buying an asset just sold
const WIND_DOWN = 12; // no new buys in the last this many steps

const HOLD = { action: 'hold' } as const;

/** One asset's view: its closes, whether it holds some, its pending order. */
interface AssetView {
  closes: bigint[];
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number; amount: bigint } | null;
  entryClose: bigint;
  entryKind: 'mom' | 'mr' | '';
  coolUntil: number;
}

const views = new Map<string, AssetView>();

// The bot's own ledger estimate, mirroring the replay's arithmetic.
let btcBalance = START_PBTC;
const qty = new Map<string, bigint>();
const latest = new Map<string, bigint>();
let stepNo = -1;
let lastT: number | null = null;

function viewFor(asset: string): AssetView {
  let v = views.get(asset);
  if (v === undefined) {
    v = { closes: [], held: false, pending: null, entryClose: 0n, entryKind: '', coolUntil: -1 };
    views.set(asset, v);
    qty.set(asset, 0n);
  }
  return v;
}

/** Mean of the tail of `closes`, always divided by `win` (the backtest's convention). */
function meanTail(closes: readonly bigint[], win: number): bigint {
  let s = 0n;
  for (let i = Math.max(0, closes.length - win); i < closes.length; i++) s += closes[i]!;
  return s / BigInt(win);
}

/** Mean of the `win` closes ending `back` closes before the last one, divided by `win`. */
function meanSlice(closes: readonly bigint[], back: number, win: number): bigint {
  const end = closes.length - back;
  let s = 0n;
  for (let i = Math.max(0, end - win); i < end; i++) s += closes[i]!;
  return s / BigInt(win);
}

/** Total holdings estimate: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btcBalance;
  for (const [a, q] of qty) if (q > 0n) e += (q * latest.get(a)!) / PBTC;
  return e;
}

const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;
const valueOf = (q: bigint, price: bigint): bigint => (q * price) / PBTC;

/**
 * Apply a pending order decided on this asset's previous line: it filled at
 * this candle's open only when this is the very next step. A later line
 * means the order was rejected (no candle) and nothing changed.
 */
function applyPending(v: AssetView, asset: string, t: number, open: bigint): void {
  const pend = v.pending;
  v.pending = null;
  if (pend === null || t !== pend.t + STEP_MS) return;
  if (pend.side === 'buy') {
    const q = (afterFee(pend.amount) * PBTC) / open;
    if (q > 0n) {
      btcBalance -= pend.amount;
      qty.set(asset, qty.get(asset)! + q);
      v.held = true;
    } else {
      v.held = false;
    }
    return;
  }
  const gross = valueOf(pend.amount, open);
  btcBalance += afterFee(gross);
  qty.set(asset, qty.get(asset)! - pend.amount);
  v.held = qty.get(asset)! > 0n;
  if (!v.held) v.coolUntil = stepNo + COOLDOWN;
}

function buy(v: AssetView, asset: string, pct: number, kind: 'mom' | 'mr', close: bigint, t: number): object {
  const spend = (totalHoldings() * BigInt(pct)) / 100n;
  let reserved = 0n;
  for (const other of views.values()) {
    if (other.pending !== null && other.pending.side === 'buy') reserved += other.pending.amount;
  }
  if (spend > btcBalance - reserved) return HOLD;
  v.pending = { side: 'buy', t, amount: spend };
  v.entryClose = close;
  v.entryKind = kind;
  return { action: 'buy', pct };
}

function sellAll(v: AssetView, asset: string, t: number): object {
  const want = totalHoldings(); // pct 100: the whole of total holdings
  const q = (want * PBTC) / latest.get(asset)!;
  const pend = v.pending;
  const left = qty.get(asset)! - (pend !== null && pend.side === 'sell' ? pend.amount : 0n);
  if (left <= 0n || q === 0n) return HOLD;
  v.pending = { side: 'sell', t, amount: q >= left ? left : q };
  return { action: 'sell', pct: 100 };
}

/**
 * The decision for one candle line. A line it cannot read (never sent by
 * the replay: not JSON, a price that is not a U64 decimal of at most 20
 * digits) is answered hold, so it stays in lockstep whatever comes.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open as string);
  const k = BigInt(close as string);
  if (lastT !== tt) {
    stepNo += 1;
    lastT = tt;
  }
  const v = viewFor(a);
  applyPending(v, a, tt, o);
  latest.set(a, k);
  v.closes.push(k);
  const closes = v.closes;
  if (closes.length < WARMUP) return HOLD;

  const mean20 = meanTail(closes, MEAN_WIN);
  const mean20Prev = meanSlice(closes, MEAN_RISE_LB, MEAN_WIN);
  const exitMean = meanTail(closes, EXIT_MEAN_WIN);
  const retLb = ((k - closes[closes.length - 1 - MOM_LB]!) * 10000n) / closes[closes.length - 1 - MOM_LB]!;
  const dev = ((k - mean20) * 10000n) / mean20;
  const stepsLeft = TOTAL_STEPS - stepNo - 1;

  if (v.held) {
    if (v.entryKind === 'mom' && dev >= TP_MOM_BPS) return sellAll(v, a, tt);
    if (v.entryKind === 'mr' && dev >= MR_EXIT_BPS) return sellAll(v, a, tt);
    if (k < exitMean && retLb <= EXIT_NEED_MOM_BPS) return sellAll(v, a, tt);
    return HOLD;
  }

  let openPos = 0;
  for (const other of views.values()) if (other.held) openPos += 1;
  if (openPos >= MAX_POS || stepsLeft <= WIND_DOWN) return HOLD;
  if (stepNo < v.coolUntil) return HOLD;
  if (retLb >= MOM_BUY_BPS && k > mean20 && mean20 > mean20Prev) {
    return buy(v, a, BUY_MOM_PCT, 'mom', k, tt);
  }
  if (dev <= MR_BUY_BPS && retLb >= -50n) {
    return buy(v, a, BUY_MR_PCT, 'mr', k, tt);
  }
  return HOLD;
}

/** Every line of stdin, split on "\n" alone and decoded as UTF-8. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
