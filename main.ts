// Pump.fun Replay Sprint (24h final window) — tight-momentum paper bot
// (variant V1: strict entry, no pyramid, tight stops; dev -0.607 SOL).
//
// The read: a pump.fun curve that is already moving — several distinct
// buyers, net SOL flowing in, price up and holding near its short-window
// high — usually keeps moving for a few more minutes. So the bot buys
// small first, never pyramids, and exits on a tight stop loss, a
// trailing stop, fading flow, or a time limit.
//
// The floor: the competition ranks entries that miss the minimum bar
// (a >= 0.01 SOL round trip on each of >= 20 coins, max drawdown
// <= 50%) below every entry that meets it. Tiny probe round trips keep
// the bot on pace for 25 coins / 240 fills across the 24-hour window.
//
// Deterministic by construction: no clock, no Math.random, no
// environment; iteration only over insertion-ordered maps fed by the
// batch stream.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type BotState,
  type Mark,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps
const SOL = LAMPORTS_PER_SOL;

// --- tunables (kept deliberately round; not fitted to the dev window) ---
const SIGNAL = {
  window: 40, // entry lookback, slots
  minAge: 300, // slots since CreateEvent before an entry is allowed
  minNetSol: 2.0, // net buy SOL over the window
  minBuys: 5,
  minBuyers: 5,
  minPriceUp: 0.10,
  maxPriceUp: 0.80,
  nearHigh: 0.9,
  minRqSol: 1,
  maxRqSol: 80,
} as const;

const SIZING = {
  initialSol: 0.05,
  addSol: 0,
  stakeSol: 0.5,
  minBuySol: 0.01,
  buySlipBps: 1500,
  maxMain: 2, // of caps.max_open_positions (5); keep one slot for probes
  maxEntries: 2,
  cooldown: 150, // slots after an exit before re-entry
  maxExposureSol: 2.0,
} as const;

const RISK = {
  stopLoss: 0.12,
  trail: 0.15,
  trailArm: 0.08,
  fadeWindow: 20,
  fadeNetSol: -1.0,
  maxHold: 600, // slots
} as const;

// Guardrail pacing over the 24-hour final window.
const PACE = {
  secs: 86_400,
  targetCoins: 21,
  targetFills: 200,
  probeSol: 0.01,
  maxProbes: 1,
} as const;

interface TapeFill {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface MintTape {
  created: number | null;
  fills: TapeFill[];
  entries: number;
  lastExit: number;
}

interface OpenPosition {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
}

interface RunCtx {
  state: BotState;
  now: number;
  traded: Set<Pubkey>;
  marks: Map<Pubkey, Mark>;
  pendingByMint: Map<Pubkey, number>;
  orders: OrderInput[];
  cap: number;
  tx: number;
}

const mintTapes = new Map<Pubkey, MintTape>();
const openPositions = new Map<Pubkey, OpenPosition>();
/** Probe round trips in flight, by mint: false while buying, true once selling. */
const probeState = new Map<Pubkey, boolean>();
let fillsSeen = 0;
const coinsSeen = new Set<Pubkey>();
let windowStart: number | null = null;
let windowEnd: number | null = null;

function getTape(mint: Pubkey): MintTape {
  let t = mintTapes.get(mint);
  if (t === undefined) {
    t = { created: null, fills: [], entries: 0, lastExit: -1e12 };
    mintTapes.set(mint, t);
  }
  return t;
}

function quotePrice(vq: bigint, vt: bigint): number {
  return Number(vq) / Number(vt);
}

/** Entry signal on a curve's tape at slot `now`. */
function hasEntrySignal(t: MintTape, now: number, rqSol: number): boolean {
  if (rqSol < SIGNAL.minRqSol || rqSol > SIGNAL.maxRqSol) return false;
  if (t.created === null || now - t.created < SIGNAL.minAge) return false;
  const from = now - SIGNAL.window;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.fills) {
    if (tr.slot <= from) {
      startPrice = tr.price;
      continue;
    }
    if (startPrice < 0) startPrice = tr.price;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else {
      sellSol += tr.sol;
    }
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < SIGNAL.minBuys || byUser.size < SIGNAL.minBuyers) return false;
  if (buySol - sellSol < SIGNAL.minNetSol) return false;
  if (startPrice <= 0) return false;
  const up = last / startPrice - 1;
  if (up < SIGNAL.minPriceUp || up > SIGNAL.maxPriceUp) return false;
  if (last < high * SIGNAL.nearHigh) return false;
  return true;
}

/** Net recorded SOL (buys minus sells) over the last `w` slots. */
function netFlow(t: MintTape, now: number, w: number): number {
  let net = 0;
  for (let i = t.fills.length - 1; i >= 0; i--) {
    const tr = t.fills[i]!;
    if (tr.slot <= now - w) break;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  return net;
}

/** Fold a batch into the tapes and count our own fills. Returns the mints that traded. */
function ingestBatch(state: BotState, batch: Batch): { now: number; traded: Set<Pubkey> } {
  const now = batch.slot;
  const traded = new Set<Pubkey>();
  for (const f of batch.fills) {
    if (f.status === 'filled' && !f.client_id.startsWith('_')) {
      fillsSeen++;
      coinsSeen.add(f.mint);
    }
  }
  for (const e of batch.events) {
    if (e.block_time !== null) {
      if (windowStart === null) windowStart = e.block_time;
      if (windowEnd === null || e.block_time > windowEnd) windowEnd = e.block_time;
    }
    if (e.event === 'CreateEvent') {
      getTape(e.mint).created = e.slot;
    } else if (e.event === 'TradeEvent') {
      const t = getTape(e.mint);
      const sol = Number(e.sol_amount) / LAMPORTS;
      t.fills.push({
        slot: e.slot,
        buy: e.is_buy,
        sol,
        user: e.user,
        price: quotePrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
      });
      traded.add(e.mint);
    }
  }
  // Prune tapes to the lookback we need.
  const keep = Math.max(SIGNAL.window, RISK.fadeWindow) + 5;
  for (const mint of traded) {
    const t = mintTapes.get(mint)!;
    let cut = 0;
    while (cut < t.fills.length && t.fills[cut]!.slot <= now - keep) cut++;
    if (cut > 0) t.fills.splice(0, cut);
  }
  return { now, traded };
}

/** Pure exit test: stop loss, trailing stop, fading flow, or time limit. */
function exitTriggered(h: OpenPosition, value: number, cost: number, fadeNet: number, now: number): boolean {
  if (h.exiting) return true;
  if (value < cost * (1 - RISK.stopLoss)) return true;
  if (h.peakValue >= cost * (1 + RISK.trailArm) && value < h.peakValue * (1 - RISK.trail)) return true;
  if (fadeNet < RISK.fadeNetSol) return true;
  if (now - h.opened > RISK.maxHold) return true;
  return false;
}

/** Sell any open position whose exit rule fired. */
function runExits(ctx: RunCtx): void {
  const { state, now, marks, pendingByMint, orders, cap, tx } = ctx;
  for (const [mint, h] of openPositions) {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) {
        openPositions.delete(mint);
        const t = getTape(mint);
        if (h.filled) t.lastExit = now;
        else t.entries--;
      }
      continue;
    }
    h.filled = true;
    if (curve === undefined || curve.complete) continue;
    const mk = marks.get(mint);
    const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
    const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
    const tokens = Number(pos.token_amount);
    const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
    const cost = Number(pos.cost_lamports) / LAMPORTS;
    if (value > h.peakValue) h.peakValue = value;
    h.lastValue = value;
    const fadeNet = netFlow(getTape(mint), now, RISK.fadeWindow);
    if (!exitTriggered(h, value, cost, fadeNet, now)) continue;
    h.exiting = true;
    let sellPending = false;
    for (const po of state.pending.values()) {
      if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
    }
    if (sellPending) continue;
    if (orders.length >= cap) break;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
  }
}

/** Sell the whole probe as soon as its buy has landed. */
function runProbeSells(ctx: RunCtx): void {
  const { state, pendingByMint, orders, cap } = ctx;
  for (const [mint, selling] of probeState) {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) probeState.delete(mint);
      continue;
    }
    if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
    if (orders.length >= cap) break;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    if (!selling) probeState.set(mint, true);
  }
}

/** New entries and pyramid adds. Returns the free cash and open slots left for pacing. */
function runEntries(ctx: RunCtx): { free: number; slotsLeft: number } {
  const { state, now, traded, pendingByMint, orders, cap, tx } = ctx;
  let free = Number(state.freeCashLamports()) / LAMPORTS;
  let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
  let mainLeft = SIZING.maxMain - openPositions.size;
  let exposure = 0;
  for (const [mint, h] of openPositions) {
    exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
  }
  for (const mint of traded) {
    if (orders.length >= cap) break;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    if (pendingByMint.has(mint) || probeState.has(mint)) continue;
    const t = mintTapes.get(mint)!;
    const h = openPositions.get(mint);
    const price = quotePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
    let want: number;
    if (h === undefined) {
      if (slotsLeft <= 0 || mainLeft <= 0) continue;
      if (t.entries >= SIZING.maxEntries || now - t.lastExit < SIZING.cooldown) continue;
      if (!hasEntrySignal(t, now, rqSol)) continue;
      want = Math.min(SIZING.initialSol, SIZING.stakeSol);
    } else {
      // Pyramid into strength only: price above the last buy, still up, inflow continues.
      if (h.exiting || !h.filled || h.invested >= SIZING.stakeSol - SIZING.minBuySol) continue;
      const pos = state.positions.get(mint);
      if (pos === undefined) continue;
      if (price < h.lastAddPrice) continue;
      if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS) continue;
      if (netFlow(t, now, SIGNAL.window) < SIGNAL.minNetSol) continue;
      if (rqSol > SIGNAL.maxRqSol) continue;
      want = Math.min(SIZING.addSol, SIZING.stakeSol - h.invested);
    }
    const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
    let amount = Math.min(capSol, want, SIZING.maxExposureSol - exposure);
    if (amount > free - tx) amount = free - tx;
    if (amount < SIZING.minBuySol) continue;
    const lamports = BigInt(Math.floor(amount * LAMPORTS));
    orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: SIZING.buySlipBps });
    free -= amount + tx;
    exposure += amount;
    if (h === undefined) {
      openPositions.set(mint, {
        opened: now,
        peakValue: 0,
        invested: amount,
        exiting: false,
        filled: false,
        lastAddPrice: price,
        lastValue: 0,
      });
      t.entries++;
      slotsLeft--;
      mainLeft--;
    } else {
      h.invested += amount;
      h.lastAddPrice = price;
    }
  }
  return { free, slotsLeft };
}

/** Guardrail pacing: open a probe when fills or coins lag the pace. */
function runPacing(ctx: RunCtx, free: number, slotsLeft: number): void {
  const { state, traded, pendingByMint, orders, cap, tx } = ctx;
  if (probeState.size < PACE.maxProbes && slotsLeft > 0 && windowStart !== null && windowEnd !== null) {
    const pace = Math.min(1, (windowEnd - windowStart) / PACE.secs);
    const needCoins = coinsSeen.size < Math.ceil(PACE.targetCoins * pace);
    const needFills = fillsSeen < Math.ceil(PACE.targetFills * pace);
    if (needCoins || needFills) {
      const minRq = (PACE.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
      for (const mint of traded) {
        if (orders.length >= cap || probeState.size >= PACE.maxProbes) break;
        if (openPositions.has(mint) || probeState.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
        if (needCoins && !needFills && coinsSeen.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
        if (free < PACE.probeSol + 2 * tx) break;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(PACE.probeSol * LAMPORTS)), max_slippage_bps: SIZING.buySlipBps });
        probeState.set(mint, false);
        free -= PACE.probeSol + tx;
      }
    }
  }
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const { now, traded } = ingestBatch(state, batch);
    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const pendingByMint = new Map<Pubkey, number>();
    for (const po of state.pending.values()) {
      pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
    }
    const ctx: RunCtx = {
      state,
      now,
      traded,
      marks,
      pendingByMint,
      orders: [],
      cap: state.hello.caps.max_orders_per_batch,
      tx: Number(state.txFeeLamports()) / LAMPORTS,
    };
    // Exits first, then probe sells, then entries, then guardrail pacing.
    runExits(ctx);
    runProbeSells(ctx);
    const { free, slotsLeft } = runEntries(ctx);
    runPacing(ctx, free, slotsLeft);
    return ctx.orders;
  },
});
