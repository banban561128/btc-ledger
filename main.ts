// BTC Ledger bot: "confirmed-trend scale-in with hard stops".
//
// One sentence: only enter when at least 2 of ETH/SOL/RAY confirm a trend
// together (fast MA above slow MA, price above slow MA, 24-step momentum
// >= 1.2%), buy 33% of total holdings per asset, add 25% once when the
// trend extends 1.5% past entry, and exit everything on a 2% hard stop,
// a 2.5% trailing stop, or a trend break; flat and patient in chop.
//
// The protocol (agent-fun/btc-ledger/v1): one JSON line in per 15-minute
// candle, quoted in BTC, one JSON decision out, in lockstep, stdin until
// EOF. Prices are decimal integer strings in pBTC per whole unit.
//
// State tracking: the bot mirrors the ledger engine exactly, in BigInt.
// - btc: BTC balance in pBTC (falls only when a buy fills, rises on sells).
// - qty[asset]: units held, in 1e-12 units.
// - latest[asset]: latest close, for marking total holdings E.
// - pending[asset]: the order decided on the asset's last line, not yet
//   filled. It fills at the open of the asset's next candle: when this
//   asset's next line arrives at t == pending.t + 15 min, the fill is
//   applied with this line's open before deciding; a later t means the
//   order was rejected (no candle) and is dropped. A buy's spend is
//   floor(E * pct / 100); a sell's quantity is floor(E * pct / 100) worth
//   at the latest close, capped at the position left after pending sells.
//   Both pay the 0.3% fee at the fill.
// - E (total holdings) = btc + sum(value(qty, latest close)).
// - step counting: distinct close times seen; no new buys after step 280
//   (a buy that late fills once and is force-sold at the end: fee with
//   almost no upside).
//
// All comparisons are exact integer arithmetic (cross-multiplied ratios),
// so the two graded runs always agree: no floats, no randomness, no clock.
const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = PBTC;
const FEE_NUM = 9970n; // after-fee multiplier: x * 9970 / 10000
const FEE_DEN = 10000n;

// Strategy parameters (chosen on the practice window, then checked for
// robustness: full window, inverted (bear) window, each half alone, and
// one-parameter perturbations; see STRATEGY.md).
const FAST = 8; // fast MA length, in candles
const SLOW = 42; // slow MA length, in candles (10.5 h)
const MOM_N = 24; // momentum lookback, in candles (6 h)
const MOM_THR_NUM = 1012n; // momentum >= 1.2%: c * 1000 >= ref * 1012
const MOM_THR_DEN = 1000n;
const ENTRY_GAP_NUM = 1002n; // close above slow MA by >= 0.2%
const ENTRY_GAP_DEN = 1000n;
const BUY_PCT = 33; // first entry: 33% of total holdings per asset
const ADD_PCT = 25; // scale-in once: 25% of total holdings (min trade: 20)
const ADD_GAP_NUM = 1015n; // scale-in when price >= entry * 1.015
const ADD_GAP_DEN = 1000n;
const STOP_NUM = 98n; // hard stop: sell when close < entry * 0.98
const STOP_DEN = 100n;
const TRAIL_NUM = 975n; // trailing stop: sell when close < peak * 0.975
const TRAIL_DEN = 1000n;
const COOLDOWN = 8; // steps to wait after an exit before re-entering
const REGIME_MIN = 2; // at least 2 of the 3 assets must confirm the trend
const NO_BUY_AFTER_STEP = 280;

const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];

const HOLD = '{"action":"hold"}\n';
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  /** Buy: spend in pBTC. Sell: quantity in 1e-12 units. */
  amount: bigint;
}

interface AssetState {
  hist: bigint[]; // closes, oldest first (capped at SLOW)
  entry: bigint | null; // close at entry (first buy)
  peak: bigint; // highest close since entry
  added: boolean; // scale-in already used for this position
  cool: number; // steps left in re-entry cooldown
  pending: Pending | null;
  qty: bigint;
  latest: bigint;
}

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, { hist: [], entry: null, peak: 0n, added: false, cool: 0, pending: null, qty: 0n, latest: 0n });
}
let btc = START_PBTC;
let lastStepT = -1;
let stepCount = -1; // 0-based index of the current step

/** Total holdings E: BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const a of ASSETS) {
    const s = state.get(a)!;
    if (s.qty > 0n) e += valueOf(s.qty, s.latest);
  }
  return e;
}

/** Spend of buys still waiting to fill (their BTC is still in btc). */
function waitingBuySpend(): bigint {
  let w = 0n;
  for (const a of ASSETS) {
    const p = state.get(a)!.pending;
    if (p !== null && p.side === 'buy') w += p.amount;
  }
  return w;
}

/**
 * Trend confirmation for one asset on its current close: fast MA above
 * slow MA, close above slow MA by the entry gap, and 24-step momentum at
 * or above the threshold. All comparisons in integers.
 */
function trendOk(a: Asset): boolean {
  const s = state.get(a)!;
  const h = s.hist;
  if (h.length < SLOW) return false;
  let sumF = 0n;
  for (let i = h.length - FAST; i < h.length; i++) sumF += h[i]!;
  let sumS = 0n;
  for (const x of h) sumS += x;
  // fast MA > slow MA  <=>  sumF * SLOW > sumS * FAST
  if (sumF * BigInt(SLOW) <= sumS * BigInt(FAST)) return false;
  const c = h[h.length - 1]!;
  // close > slow MA * 1.002  <=>  c * SLOW * 1000 > sumS * 1002
  if (c * BigInt(SLOW) * ENTRY_GAP_DEN <= sumS * ENTRY_GAP_NUM) return false;
  // momentum: c / h[len-1-MOM_N] - 1 >= 1.2%
  const ref = h[h.length - 1 - MOM_N]!;
  if (c * MOM_THR_DEN < ref * MOM_THR_NUM) return false;
  return true;
}

function resetPosition(a: Asset): void {
  const s = state.get(a)!;
  s.entry = null;
  s.peak = 0n;
  s.added = false;
  s.cool = COOLDOWN;
}

/** Apply this asset's pending order if it filled at this candle's open. */
function applyPending(a: Asset, t: number, open: bigint): void {
  const s = state.get(a)!;
  const p = s.pending;
  if (p === null) return;
  s.pending = null;
  if (t !== p.t + STEP_MS) return; // no candle at the next step: rejected
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected at the fill: takes no BTC
    btc -= p.amount;
    s.qty += q;
  } else {
    const gross = valueOf(p.amount, open);
    btc += afterFee(gross);
    s.qty -= p.amount;
  }
}

function decide(line: string): string {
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
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const s = state.get(a)!;
  const o = BigInt(open);
  const k = BigInt(close);
  if (o <= 0n || k <= 0n) return HOLD;

  if ((t as number) !== lastStepT) {
    lastStepT = t as number;
    stepCount++;
  }
  applyPending(a, t as number, o);
  s.latest = k;
  s.hist.push(k);
  if (s.hist.length > SLOW) s.hist.shift();
  if (s.cool > 0) s.cool--;

  const held = s.qty > 0n;
  if (held) {
    if (s.entry === null) s.entry = k;
    if (k > s.peak) s.peak = k;
    const entry = s.entry;
    // Hard stop: close below entry * 0.98.
    if (k * STOP_DEN < entry * STOP_NUM) {
      resetPosition(a);
      s.pending = { side: 'sell', t: t as number, amount: s.qty };
      return '{"action":"sell","pct":100}\n';
    }
    // Trailing stop: close below peak * 0.975.
    if (k * TRAIL_DEN < s.peak * TRAIL_NUM) {
      resetPosition(a);
      s.pending = { side: 'sell', t: t as number, amount: s.qty };
      return '{"action":"sell","pct":100}\n';
    }
    // Trend break: exit once the confirmation is gone.
    if (s.hist.length >= SLOW && !trendOk(a)) {
      resetPosition(a);
      s.pending = { side: 'sell', t: t as number, amount: s.qty };
      return '{"action":"sell","pct":100}\n';
    }
    // Scale-in once: trend still confirmed and price >= entry * 1.015,
    // if the BTC balance covers 25% of total holdings.
    if (!s.added && k * ADD_GAP_DEN >= entry * ADD_GAP_NUM && trendOk(a) && stepCount <= NO_BUY_AFTER_STEP) {
      const e = equity();
      if (btc >= (e * BigInt(ADD_PCT)) / 100n) {
        const want = (e * BigInt(ADD_PCT)) / 100n;
        if (want <= btc - waitingBuySpend()) {
          s.added = true;
          s.pending = { side: 'buy', t: t as number, amount: want };
          return `{"action":"buy","pct":${ADD_PCT}}\n`;
        }
      }
    }
    return HOLD;
  }

  // Flat: only buy on confirmed trend, with the regime filter, and not
  // in the closing steps.
  if (s.cool > 0 || stepCount > NO_BUY_AFTER_STEP) return HOLD;
  if (!trendOk(a)) return HOLD;
  let nUp = 0;
  for (const b of ASSETS) if (trendOk(b)) nUp++;
  if (nUp < REGIME_MIN) return HOLD;
  const e = equity();
  const want = (e * BigInt(BUY_PCT)) / 100n;
  if (want > btc - waitingBuySpend()) return HOLD; // cannot afford: skip
  s.entry = k;
  s.peak = k;
  s.added = false;
  s.pending = { side: 'buy', t: t as number, amount: want };
  return `{"action":"buy","pct":${BUY_PCT}}\n`;
}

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
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
