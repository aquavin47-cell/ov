// Mesin paper filter baru user. Satu posisi per mint, maks 3, size 0,05.
// Exit: TP1 +35% jual 50% awal, TP2 +70% jual 30% awal, sisa 20%
// trailing 20% puncak [Kita], SL -22%, time-stop 12 jam [Kita].
// Multiple dinilai dari quote jual sisa Jupiter (proceeds executable),
// bukan harga observasi. PnL dari proceeds quote parsial + sisa.
import { CONFIG } from './config.js';

export function freshState() {
  return {
    version: 'filter-mc100k-2', balanceSol: CONFIG.paperBalanceSol,
    paperCapitalSol: CONFIG.paperBalanceSol, realizedPnlSol: 0,
    pnlTodaySol: 0, tradesToday: 0, signalsToday: 0, dayKey: dayKey(),
    open: [], closed: [], signals: [], seenMints: {}, rejectCache: {},
    feed: {
      gmgn: { rankRequests: 0, klineRequests: 0, rateLimited: 0, seen: 0, lastError: null, cooldownRemainingSec: 0 },
      jupiter: { checks: 0, ok: 0, failed: 0, lastError: null },
      lastCycleAt: null, lastFunnel: null, lastError: null,
    },
    lastResetAt: null,
  };
}
export function dayKey(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}
export function rollDay(state, ts = Date.now()) {
  const k = dayKey(ts);
  if (state.dayKey !== k) { state.dayKey = k; state.pnlTodaySol = 0; state.tradesToday = 0; state.signalsToday = 0; }
}
export function normalizeState(raw) {
  const s = freshState();
  if (!raw || raw.version !== s.version) return s; // definisi lama (trenches/AZ1S): mulai bersih, reset wajib
  return { ...s, ...raw, feed: { ...s.feed, ...(raw.feed || {}) } };
}
let seq = 0;
export function openPosition(state, { candidate, entryQuote, reason = null, trigger = null, now = Date.now() }) {
  if (state.open.some(p => p.mint === candidate.mint)) return null;
  if (state.open.length >= CONFIG.maxPositions) return null;
  if (state.balanceSol < CONFIG.sizeSol) return null;
  const pos = {
    id: `${now}-${++seq}`, mint: candidate.mint, symbol: candidate.symbol,
    openedAt: now, sizeSol: CONFIG.sizeSol,
    entry: {
      marketCapUsd: candidate.marketCapUsd, liquidityUsd: candidate.liquidityUsd,
      holderCountGmgn: candidate.holderCountGmgn,
      top10Rate: candidate.top10Rate, devRate: candidate.devRate,
      bundlerRate: candidate.bundlerRate, volume1hUsd: candidate.volume1hUsd,
      createdAt: candidate.createdAt, reason, trigger,
    },
    entryQuote: {
      tokenAmount: entryQuote.tokenAmount, tokenAmountRaw: entryQuote.tokenAmountRaw,
      impliedSolPerToken: entryQuote.impliedSolPerToken, router: entryQuote.router,
    },
    remainingRaw: entryQuote.tokenAmountRaw, proceedsSol: 0, sells: [],
    tp1Done: false, tp2Done: false, peakMultiple: 1, lastMultiple: 1,
    exitPending: null,
  };
  state.open.push(pos);
  state.seenMints[candidate.mint] = now;
  return pos;
}
export function rawFractionOf(raw, fraction) {
  const r = BigInt(raw);
  if (fraction >= 0.999) return raw;
  const v = (r * BigInt(Math.round(fraction * 1e6))) / 1_000_000n;
  return (v > 0n ? v : 1n).toString();
}
export function remainingFraction(pos) {
  return Number(BigInt(pos.remainingRaw)) / Number(BigInt(pos.entryQuote.tokenAmountRaw));
}
export function applySell(pos, sellRaw, proceedsSol, reason, now = Date.now()) {
  pos.remainingRaw = (BigInt(pos.remainingRaw) - BigInt(sellRaw)).toString();
  pos.proceedsSol += proceedsSol;
  pos.sells.push({ at: now, reason, sellRaw, proceedsSol });
  pos.exitPending = null;
  if (reason === 'tp1_+35%') pos.tp1Done = true;
  if (reason === 'tp2_+70%') pos.tp2Done = true;
  return pos;
}
export function positionDone(pos) { return BigInt(pos.remainingRaw) <= 0n; }
// Keputusan exit dari multiple quote sisa.
// Prioritas: SL > TP bertahap > trailing sisa > time-stop.
// Gap loncat melewati TP1 dan TP2: TP1 dulu, TP2 poll berikutnya.
export function exitDecision(pos, multiple, now = Date.now(), cfg = CONFIG) {
  pos.peakMultiple = Math.max(pos.peakMultiple, multiple);
  pos.lastMultiple = multiple;
  const ageSec = (now - pos.openedAt) / 1000;
  if (multiple <= 1 + cfg.stopLossPct / 100) return { fractionOfRemaining: 1, reason: 'stop_loss' };
  if (!pos.tp1Done && multiple >= cfg.tp1Multiple) return { fractionOfOriginal: cfg.tp1Fraction, reason: 'tp1_+35%' };
  if (pos.tp1Done && !pos.tp2Done && multiple >= cfg.tp2Multiple) return { fractionOfOriginal: cfg.tp2Fraction, reason: 'tp2_+70%' };
  if (pos.tp2Done && multiple <= pos.peakMultiple * (1 - cfg.trailPct / 100)) {
    return { fractionOfRemaining: 1, reason: 'trailing' };
  }
  if (ageSec >= cfg.maxHoldMin * 60) return { fractionOfRemaining: 1, reason: 'time_stop' };
  return null;
}
export function finalizePosition(state, pos, now = Date.now()) {
  const i = state.open.indexOf(pos);
  if (i < 0) return null;
  state.open.splice(i, 1);
  const netSol = pos.proceedsSol - pos.sizeSol * (1 + CONFIG.quoteResidualCostPct / 100);
  const rec = {
    id: pos.id, mint: pos.mint, symbol: pos.symbol, openedAt: pos.openedAt, closedAt: now,
    sizeSol: pos.sizeSol, entry: pos.entry,
    netPct: netSol / pos.sizeSol * 100, pnlSol: netSol, proceedsSol: pos.proceedsSol,
    exitReason: pos.sells[pos.sells.length - 1]?.reason || null,
    sells: pos.sells, peakMultiple: pos.peakMultiple,
    holdSec: Math.round((now - pos.openedAt) / 1000),
  };
  state.closed.push(rec);
  if (state.closed.length > 500) state.closed = state.closed.slice(-500);
  state.balanceSol += netSol;
  state.realizedPnlSol += netSol;
  rollDay(state, now);
  state.pnlTodaySol += netSol; state.tradesToday += 1;
  return rec;
}
export function stats(state) {
  const rows = state.closed;
  const n = rows.length;
  const pcts = rows.map(r => r.netPct).sort((a, b) => a - b);
  const wins = rows.filter(r => r.netPct > 0).length;
  return {
    closed: n, wins, losses: n - wins,
    wr: n ? wins / n * 100 : null,
    expectancyPct: n ? pcts.reduce((a, b) => a + b, 0) / n : null,
    medianPct: n ? pcts[Math.floor((n - 1) / 2)] : null,
    withoutTop3Pct: n > 3 ? pcts.slice(0, n - 3).reduce((a, b) => a + b, 0) / (n - 3) : null,
  };
}
