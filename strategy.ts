// Reserve-climb rider for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: on a pump.fun curve the token price grows roughly with the square of the virtual SOL
// reserve (about 30 SOL at creation plus whatever real SOL the curve has gathered), so the
// tradeable signal is the real reserve itself. A coin whose reserve is climbing fast, on broad
// buying (many distinct wallets, buy-dominated flow, no single wallet dominating), is partway up
// a climb that pays quadratically if it continues toward graduation (~85 SOL real reserve) and
// can be exited in one sell when it stalls. Instant bundle graduations (create and complete in
// one slot) are untradeable and are filtered out by the age and breadth conditions.
//
// Sizing is probation-then-pyramid: the first buy is a small probe; while the climb continues
// and the position is not underwater, later batches add toward a target stake that is a fixed
// fraction of current equity, so winners compound and false starts stay cheap. Every buy is
// capped by the harness rule of 1% of the coin's real reserve per reply.
//
// Exits are reserve-based, not price-based: a single shock sell, the reserve falling well below
// its peak since entry, net outflow over a short window, a trailing stop on close-out value, a
// hard stop against cost, a time stop, and a harvest sell near the graduation door. Small
// guardrail probes on liquid coins keep the distinct-coin round-trip count on pace. A drawdown
// governor shrinks (then stops) new stakes when equity falls far from its peak.
//
// Deterministic: no clock, no randomness; iteration is over insertion-ordered maps and candidate
// ranking ties break on the mint string.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry reserve window, in SOL of real reserve. */
  minRq: number;
  maxRq: number;
  /** Minimum slots since creation before entry (skips same-slot bundle graduations). */
  minAge: number;
  /** Flow window in slots for entry statistics. */
  flowWindow: number;
  /** Net inflow over the flow window, at least this many SOL and this share of reserve. */
  minNetSol: number;
  minNetShare: number;
  /** Buy share of gross flow over the window. */
  minBuyShare: number;
  /** Distinct buyers and buy trades over the window. */
  minBuyers: number;
  minBuys: number;
  /** Largest single buyer's share of window buy SOL. */
  maxBuyerShare: number;
  /** Reserve now at least this share of its recent peak. */
  nearPeak: number;
  /** Reserve growth multiple over growthWindow slots. */
  growthWindow: number;
  minGrowth: number;
  /** Probe first buy and pyramid target, as fractions of equity. */
  probeFrac: number;
  stakeFrac: number;
  /** Largest single add, as a fraction of equity (the 1%-of-reserve cap also applies). */
  addFrac: number;
  /** Minimum slots between adds to one position. */
  addGap: number;
  /** An add needs the reserve at least this multiple of the reserve at the previous buy:
   *  size is earned by the climb continuing, not by time passing at the top. */
  addStep: number;
  /** An add needs close-out value at least this multiple of cost (below 1 = dip adds). */
  addMinMultiple: number;
  /** An add needs reserve at least this share of the peak reserve since entry. */
  addNearPeak: number;
  /** Probation: exit if still not above cost after this many slots. */
  probationSlots: number;
  /** Buy slippage tolerance in bps; sells are always sent wide open. */
  buySlipBps: number;
  /** Exit: reserve below this share of its peak since entry. */
  reserveStop: number;
  /** Exit: close-out value below cost times (1 - stopLoss). */
  stopLoss: number;
  /** Exit: close-out value below peak value times (1 - trail), once peak reached cost*(1+trailArm). */
  trail: number;
  trailArm: number;
  /** Exit on one recorded sell of at least this many SOL or this share of reserve. */
  shockSol: number;
  shockShare: number;
  /** Exit when net flow over fadeWindow slots is below -fadeShare * reserve. */
  fadeWindow: number;
  fadeShare: number;
  /** Harvest: sell everything once reserve reaches this many SOL. */
  harvestRq: number;
  /** Partial harvest: sell half once value reaches cost times this (0 = off). */
  harvestMultiple: number;
  /** Time stops in slots held. */
  maxHold: number;
  staleHold: number;
  /** Slots to wait after an exit before re-entering the same coin; entries cap per coin. */
  cooldown: number;
  maxEntries: number;
  /** Guardrail probes: size in SOL and slots of elapsed time per required round trip. */
  guardProbeSol: number;
  guardPaceSlots: number;
  guardTarget: number;
  /** Launch scalp lane: buy in the first slots of a launch, sell into the opening wave. */
  scalpMaxAge: number;
  scalpMinRq: number;
  scalpMaxRq: number;
  /** Skip launches already crowded by this many distinct buyers (bundled cluster). */
  scalpMaxBuyers: number;
  /** Skip launches where the creator's own buying exceeds this many SOL. */
  scalpMaxCreatorBuy: number;
  scalpFrac: number;
  scalpTp: number;
  scalpSl: number;
  scalpMaxHold: number;
  /** A scalp whose value reaches this multiple of cost is promoted to a rider position. */
  promoteMultiple: number;
  /** Wallet credit: wallets that bought early into coins that later climbed earn credit;
   *  a climb entry needs at least this many credited buyers in the flow window (0 = off). */
  minCreditedBuyers: number;
  creditMin: number;
}

export const DEFAULT_PARAMS: Params = {
  minRq: 6,
  maxRq: 50,
  minAge: 120,
  flowWindow: 300,
  minNetSol: 3,
  minNetShare: 0.16,
  minBuyShare: 0.62,
  minBuyers: 14,
  minBuys: 20,
  maxBuyerShare: 0.42,
  nearPeak: 0.9,
  growthWindow: 500,
  minGrowth: 1.35,
  probeFrac: 0.01,
  stakeFrac: 0.08,
  addFrac: 0.03,
  addGap: 50,
  addStep: 1.08,
  addMinMultiple: 1.03,
  addNearPeak: 0.9,
  probationSlots: 200,
  buySlipBps: 2500,
  reserveStop: 0.74,
  stopLoss: 0.2,
  trail: 0.3,
  trailArm: 0.1,
  shockSol: 2.2,
  shockShare: 0.13,
  fadeWindow: 120,
  fadeShare: 0.22,
  harvestRq: 81,
  harvestMultiple: 2.2,
  maxHold: 30000,
  staleHold: 12000,
  cooldown: 900,
  maxEntries: 3,
  guardProbeSol: 0.03,
  guardPaceSlots: 3200,
  guardTarget: 24,
  scalpMaxAge: 2,
  scalpMinRq: 0.35,
  scalpMaxRq: 18,
  scalpMaxBuyers: 2,
  scalpMaxCreatorBuy: 3,
  scalpFrac: 0.015,
  scalpTp: 0.14,
  scalpSl: 0.11,
  scalpMaxHold: 16,
  promoteMultiple: 1.28,
  minCreditedBuyers: 3,
  creditMin: 1,
};

const SOL = 1e9;
const toLamports = (sol: number): bigint => BigInt(Math.max(0, Math.floor(sol * SOL)));

interface TapeTrade {
  slot: number;
  sol: number; // signed: buys positive
  user: string;
}

interface Coin {
  mint: string;
  createdSlot: number;
  creator: string;
  lastTradeSlot: number;
  rq: number; // real SOL reserve, latest known
  tape: TapeTrade[];
  rqHist: { slot: number; rq: number }[];
  entries: number;
  cooldownUntil: number;
  creatorSoldSlot: number;
  earlyBuyers: Set<string>;
  creatorBuySol: number;
  trades: number;
  scalped: boolean;
  maxRq: number;
  credited: boolean;
  debited: boolean;
  lowBuyers: Set<string>;
}

interface Meta {
  firstSlot: number;
  spentSol: number;
  peakValue: number;
  peakRq: number;
  lastAddSlot: number;
  lastAddRq: number;
  harvested: boolean;
  guardProbe: boolean;
  exitSent: boolean;
  lane: 'scalp' | 'rider' | 'guard';
}

interface FlowStats {
  net: number;
  buySol: number;
  sellSol: number;
  buys: number;
  buyers: number;
  topBuyerShare: number;
  creditedBuyers: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<string, Coin>();
  const meta = new Map<string, Meta>();
  const walletCredit = new Map<string, number>();
  const creatorCredit = new Map<string, number>();
  const roundTripped = new Set<string>();
  let firstSlot = -1;
  let peakEquity = 0;

  const coinOf = (mint: string, slot: number): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createdSlot: slot, creator: '', lastTradeSlot: -1, rq: 0,
        tape: [], rqHist: [], entries: 0, cooldownUntil: -1, creatorSoldSlot: -1,
        earlyBuyers: new Set(), creatorBuySol: 0, trades: 0, scalped: false,
        maxRq: 0, credited: false, debited: false, lowBuyers: new Set(),
      };
      coins.set(mint, c);
    }
    return c;
  };

  const flow = (c: Coin, now: number, window: number): FlowStats => {
    let net = 0, buySol = 0, sellSol = 0, buys = 0;
    const byBuyer = new Map<string, number>();
    for (let i = c.tape.length - 1; i >= 0; i--) {
      const t = c.tape[i]!;
      if (t.slot < now - window) break;
      net += t.sol;
      if (t.sol > 0) {
        buySol += t.sol;
        buys++;
        byBuyer.set(t.user, (byBuyer.get(t.user) ?? 0) + t.sol);
      } else {
        sellSol -= t.sol;
      }
    }
    let top = 0;
    let creditedBuyers = 0;
    for (const [user, v] of byBuyer) {
      if (v > top) top = v;
      if ((walletCredit.get(user) ?? 0) >= p.creditMin) creditedBuyers++;
    }
    return {
      net, buySol, sellSol, buys,
      buyers: byBuyer.size,
      topBuyerShare: buySol > 0 ? top / buySol : 1,
      creditedBuyers,
    };
  };

  const rqAgo = (c: Coin, slot: number): number => {
    let out = c.rqHist.length > 0 ? c.rqHist[0]!.rq : c.rq;
    for (const h of c.rqHist) {
      if (h.slot > slot) break;
      out = h.rq;
    }
    return out;
  };

  const peakRqRecent = (c: Coin, now: number, window: number): number => {
    let peak = c.rq;
    for (let i = c.rqHist.length - 1; i >= 0; i--) {
      const h = c.rqHist[i]!;
      if (h.slot < now - window) break;
      if (h.rq > peak) peak = h.rq;
    }
    return peak;
  };

  // Close-out value of a holding at the latest known reserves, after curve fees (approx).
  const closeValue = (state: BotState, mint: string): number => {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined || pos.token_amount === 0n) return 0;
    const t = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves) / SOL;
    const vt = Number(curve.virtual_token_reserves);
    if (vt <= 0) return 0;
    const gross = (t * vq) / (vt + t);
    const capped = Math.min(gross, Number(curve.real_quote_reserves) / SOL);
    return capped * 0.9875;
  };

  const entryScore = (c: Coin, now: number): number => {
    if (c.rq < p.minRq || c.rq > p.maxRq) return -1;
    if (now - c.createdSlot < p.minAge) return -1;
    if (now - c.lastTradeSlot > 60) return -1;
    if (c.entries >= p.maxEntries || now < c.cooldownUntil) return -1;
    if (c.creatorSoldSlot >= 0 && now - c.creatorSoldSlot < 600) return -1;
    const f = flow(c, now, p.flowWindow);
    if (f.net < Math.max(p.minNetSol, p.minNetShare * c.rq)) return -1;
    if (f.buys < p.minBuys || f.buyers < p.minBuyers) return -1;
    if (f.creditedBuyers < p.minCreditedBuyers) return -1;
    const gross = f.buySol + f.sellSol;
    if (gross <= 0 || f.buySol / gross < p.minBuyShare) return -1;
    if (f.topBuyerShare > p.maxBuyerShare) return -1;
    if (c.rq < p.nearPeak * peakRqRecent(c, now, 1200)) return -1;
    const before = rqAgo(c, now - p.growthWindow);
    if (c.rq < before * p.minGrowth && c.rq - before < 6) return -1;
    return f.net / Math.max(1, c.rq) + f.buyers / 200 + Math.min(1, f.net / 20)
      + f.creditedBuyers * 0.25 + Math.min(2, creatorCredit.get(c.creator) ?? 0) * 0.2;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (firstSlot < 0) firstSlot = now;
      const caps = state.hello.caps;
      const txSol = Number(state.txFeeLamports()) / SOL;
      const orders: OrderInput[] = [];
      const shockMints = new Set<string>();

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint, now);
          c.createdSlot = now;
          c.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint, now);
          const sol = Number(BigInt(e.quote_amount)) / SOL;
          c.rq = Number(BigInt(e.real_quote_reserves)) / SOL;
          c.lastTradeSlot = now;
          c.trades++;
          if (e.is_buy && now - c.createdSlot <= 12) c.earlyBuyers.add(e.user);
          if (e.is_buy && e.user === c.creator) c.creatorBuySol += sol;
          if (e.is_buy && c.rq < 10 && c.lowBuyers.size < 300) c.lowBuyers.add(e.user);
          if (c.rq > c.maxRq) c.maxRq = c.rq;
          if (!c.credited && c.rq >= 25) {
            c.credited = true;
            for (const u of c.lowBuyers) walletCredit.set(u, (walletCredit.get(u) ?? 0) + 1);
            if (c.creator) creatorCredit.set(c.creator, (creatorCredit.get(c.creator) ?? 0) + 1);
          }
          if (!c.debited && !c.credited && now - c.createdSlot > 4000 && c.maxRq < 4 && c.rq < 0.5) {
            c.debited = true;
            for (const u of c.lowBuyers) walletCredit.set(u, (walletCredit.get(u) ?? 0) - 0.5);
          }
          c.tape.push({ slot: now, sol: e.is_buy ? sol : -sol, user: e.user });
          const tail = c.rqHist[c.rqHist.length - 1];
          if (tail === undefined || tail.slot !== now) c.rqHist.push({ slot: now, rq: c.rq });
          else tail.rq = c.rq;
          if (!e.is_buy) {
            if (sol >= Math.max(p.shockSol, p.shockShare * c.rq)) shockMints.add(e.mint);
            if (e.user === c.creator && sol >= 0.4) c.creatorSoldSlot = now;
          }
        }
      }
      // Prune tapes of coins touched recently enough to matter; stale coins are skipped by age checks.
      for (const e of batch.events) {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        while (c.tape.length > 0 && c.tape[0]!.slot < now - 900) c.tape.shift();
        while (c.rqHist.length > 0 && c.rqHist[0]!.slot < now - 2400) c.rqHist.shift();
      }

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        const m = meta.get(f.mint);
        if (f.side === 'buy') {
          if (m === undefined) {
            meta.set(f.mint, {
              firstSlot: now, spentSol: Number(BigInt(f.quote_lamports)) / SOL,
              peakValue: 0, peakRq: coins.get(f.mint)?.rq ?? 0,
              lastAddSlot: now, lastAddRq: coins.get(f.mint)?.rq ?? 0, harvested: false, guardProbe: false, exitSent: false, lane: 'rider',
            });
          } else {
            m.spentSol += Number(BigInt(f.quote_lamports)) / SOL;
          }
        } else if (!state.positions.has(f.mint)) {
          // Position fully closed: record the round trip and cool the coin down.
          if (m !== undefined && m.spentSol >= 0.01) roundTripped.add(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) {
            c.entries++;
            c.cooldownUntil = now + p.cooldown;
          }
          meta.delete(f.mint);
        }
      }

      // Equity and the drawdown governor.
      let equity = Number(state.cash) / SOL;
      for (const mint of state.positions.keys()) equity += closeValue(state, mint);
      if (equity > peakEquity) peakEquity = equity;
      const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;
      // Shrink in a drawdown but never stop entirely: a stopped bot cannot recover, and the
      // guardrail is a 50% drawdown cap, not a target.
      const governor = drawdown > 0.42 ? 0.18 : drawdown > 0.3 ? 0.35 : drawdown > 0.18 ? 0.6 : 1;

      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      for (const pend of state.pending.values()) {
        if (pend.order.side === 'sell') pendingSell.add(pend.order.mint);
        else pendingBuy.add(pend.order.mint);
      }
      let freeCash = Number(state.freeCashLamports()) / SOL;
      let slotsFree = caps.max_open_positions - state.committedPositionCount();
      const boughtThisBatch = new Set<string>();

      const sendSell = (mint: string, fraction: number): boolean => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || pos.token_amount === 0n) return false;
        if (orders.length >= caps.max_orders_per_batch || pendingSell.has(mint)) return false;
        let tokens = (pos.token_amount * BigInt(Math.round(fraction * 1000))) / 1000n;
        if (tokens === 0n) tokens = pos.token_amount;
        // A sell whose gross quote exceeds the real reserve is rejected outright; chunk it.
        const vq = Number(curve.virtual_quote_reserves) / SOL;
        const vt = Number(curve.virtual_token_reserves);
        const rq = Number(curve.real_quote_reserves) / SOL;
        const tNum = Number(tokens);
        const gross = vt > 0 ? (tNum * vq) / (vt + tNum) : 0;
        if (gross > 0.92 * rq && rq > 0 && vq > 0.92 * rq) {
          const tMax = ((0.92 * rq) * vt) / (vq - 0.92 * rq);
          tokens = BigInt(Math.max(1, Math.floor(tMax)));
          if (tokens > pos.token_amount) tokens = pos.token_amount;
        }
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
        pendingSell.add(mint);
        return true;
      };

      const sendBuy = (mint: string, wantSol: number): number => {
        if (orders.length >= caps.max_orders_per_batch || boughtThisBatch.has(mint)) return 0;
        const capSol = (Number(state.maxBuyLamports(mint)) / SOL) * 0.98;
        const amount = Math.min(wantSol, capSol, freeCash - txSol);
        if (amount < 0.011) return 0;
        orders.push({
          side: 'buy', mint, quote_lamports: toLamports(amount), max_slippage_bps: p.buySlipBps,
        });
        boughtThisBatch.add(mint);
        freeCash -= amount + txSol;
        return amount;
      };

      // --- exits and adds on held positions ---
      for (const [mint, pos] of state.positions) {
        const c = coins.get(mint);
        let m = meta.get(mint);
        if (m === undefined) {
          m = {
            firstSlot: now, spentSol: Number(pos.cost_lamports) / SOL, peakValue: 0,
            peakRq: c?.rq ?? 0, lastAddSlot: now, lastAddRq: c?.rq ?? 0, harvested: false, guardProbe: false, exitSent: false, lane: 'rider',
          };
          meta.set(mint, m);
        }
        const cost = Number(pos.cost_lamports) / SOL;
        const value = closeValue(state, mint);
        if (value > m.peakValue) m.peakValue = value;
        if (c !== undefined && c.rq > m.peakRq) m.peakRq = c.rq;
        const held = now - m.firstSlot;

        if (m.guardProbe) {
          if (!pendingBuy.has(mint)) sendSell(mint, 1);
          continue;
        }
        if (m.lane === 'scalp') {
          if (cost > 0 && value >= cost * p.promoteMultiple && c !== undefined && c.rq >= 3) {
            // The launch wave became a climb: keep it as a rider and pyramid from here.
            m.lane = 'rider';
            m.peakValue = value;
            m.peakRq = c.rq;
            m.lastAddRq = c.rq;
            m.lastAddSlot = now;
          } else {
            const scalpExit =
              shockMints.has(mint) ||
              (c !== undefined && c.creatorSoldSlot === now) ||
              (cost > 0 && value >= cost * (1 + p.scalpTp)) ||
              (cost > 0 && value <= cost * (1 - p.scalpSl)) ||
              held > p.scalpMaxHold;
            if (scalpExit && sendSell(mint, 1)) m.exitSent = true;
            continue;
          }
        }
        let exit = false;
        if (shockMints.has(mint)) exit = true;
        else if (c !== undefined && c.creatorSoldSlot === now) exit = true;
        else if (c !== undefined && c.rq >= p.harvestRq) exit = true;
        else if (c !== undefined && m.peakRq > 0 && c.rq < p.reserveStop * m.peakRq) exit = true;
        else if (cost > 0 && value < cost * (1 - p.stopLoss)) exit = true;
        else if (m.peakValue > cost * (1 + p.trailArm) && value < m.peakValue * (1 - p.trail)) exit = true;
        else if (c !== undefined && flow(c, now, p.fadeWindow).net < -p.fadeShare * Math.max(1, c.rq)) exit = true;
        else if (held > p.maxHold) exit = true;
        else if (held > p.staleHold && value < cost * 1.12) exit = true;
        else if (held > p.probationSlots && m.spentSol <= p.probeFrac * equity * 2.5 && value < cost * 1.02) exit = true;

        if (exit) {
          if (sendSell(mint, 1)) m.exitSent = true;
          continue;
        }
        if (
          p.harvestMultiple > 0 && !m.harvested && cost > 0 &&
          value >= cost * p.harvestMultiple && !pendingSell.has(mint)
        ) {
          if (sendSell(mint, 0.5)) m.harvested = true;
          continue;
        }
        // Pyramid into strength while the climb is intact.
        if (
          governor > 0 && c !== undefined && !pendingSell.has(mint) &&
          now - m.lastAddSlot >= p.addGap && value >= cost * p.addMinMultiple &&
          c.rq >= m.lastAddRq * p.addStep &&
          c.rq >= p.addNearPeak * m.peakRq && c.rq < p.harvestRq &&
          flow(c, now, p.fadeWindow).net > -0.03 * Math.max(1, c.rq)
        ) {
          const target = p.stakeFrac * governor * equity;
          const want = Math.min(p.addFrac * governor * equity, target - m.spentSol);
          if (want > 0.011 && sendBuy(mint, want) > 0) {
            m.lastAddSlot = now;
            m.lastAddRq = c.rq;
          }
        }
      }

      // --- launch scalps: decided in the first slots, before the opening wave prices in ---
      if (slotsFree > 0 && equity > 1.2) {
        for (const e of batch.events) {
          if (slotsFree <= 0) break;
          const c = coins.get(e.mint);
          if (c === undefined || c.scalped) continue;
          if (state.positions.has(c.mint) || pendingBuy.has(c.mint)) continue;
          if (now - c.createdSlot > p.scalpMaxAge) continue;
          if (c.rq < p.scalpMinRq || c.rq > p.scalpMaxRq) continue;
          if (c.earlyBuyers.size > p.scalpMaxBuyers) continue;
          if (c.creatorBuySol > p.scalpMaxCreatorBuy) continue;
          if (c.creatorSoldSlot >= 0) continue;
          const amount = Math.max(0.02, p.scalpFrac * governor * equity);
          if (sendBuy(c.mint, amount) > 0) {
            c.scalped = true;
            slotsFree--;
            meta.set(c.mint, {
              firstSlot: now, spentSol: 0, peakValue: 0, peakRq: c.rq,
              lastAddSlot: now, lastAddRq: c.rq, harvested: false, guardProbe: false,
              exitSent: false, lane: 'scalp',
            });
          }
        }
      }

      // --- new entries, best score first ---
      if (governor > 0 && slotsFree > 0 && equity > 1.2) {
        const scored: { c: Coin; score: number }[] = [];
        for (const c of coins.values()) {
          if (state.positions.has(c.mint) || pendingBuy.has(c.mint)) continue;
          if (now - c.lastTradeSlot > 60) continue;
          const score = entryScore(c, now);
          if (score >= 0) scored.push({ c, score });
        }
        scored.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));
        for (const { c } of scored) {
          if (slotsFree <= 0) break;
          const probe = Math.max(0.05, p.probeFrac * governor * equity);
          if (sendBuy(c.mint, probe) > 0) {
            slotsFree--;
            meta.set(c.mint, {
              firstSlot: now, spentSol: 0, peakValue: 0, peakRq: c.rq,
              lastAddSlot: now, lastAddRq: c.rq, harvested: false, guardProbe: false, exitSent: false, lane: 'rider',
            });
          }
        }
      }

      // --- guardrail probes to keep the round-trip pace ---
      const elapsed = now - firstSlot;
      const paceNeed = Math.min(p.guardTarget, Math.floor(elapsed / p.guardPaceSlots));
      const committed = roundTripped.size + state.committedPositionCount();
      if (committed < paceNeed && slotsFree > 0 && orders.length < caps.max_orders_per_batch) {
        let best: Coin | undefined;
        for (const c of coins.values()) {
          if (state.positions.has(c.mint) || pendingBuy.has(c.mint) || roundTripped.has(c.mint)) continue;
          if (c.rq < 8 || c.rq > 70 || now - c.lastTradeSlot > 30) continue;
          if (best === undefined || c.rq > best.rq) best = c;
        }
        if (best !== undefined && sendBuy(best.mint, p.guardProbeSol) > 0) {
          meta.set(best.mint, {
            firstSlot: now, spentSol: 0, peakValue: 0, peakRq: best.rq,
            lastAddSlot: now, lastAddRq: best.rq, harvested: false, guardProbe: true, exitSent: false, lane: 'guard',
          });
        }
      }

      return orders;
    },
  };
}
