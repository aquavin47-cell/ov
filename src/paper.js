// Mesin dry-run copy AZ1S. Dua lengan exit dari entry quote yang sama:
// - mirror (UTAMA, masuk saldo/PnL Mini App): jual fraksi sama saat dia jual.
// - mekanis (pembanding tercatat, tidak masuk saldo): cut -15%, cut 90dtk
//   bila belum +20%, TP 25% di 2x dan 3x, sisa trailing 25%, time 15mnt.
import { CONFIG } from './config.js';

export function freshState() {
  return {
    version: 'az1s-dryrun-1', balanceSol: CONFIG.paperBalanceSol,
    paperCapitalSol: CONFIG.paperBalanceSol, realizedPnlSol: 0,
    pnlTodaySol: 0, tradesToday: 0, signalsToday: 0, dayKey: dayKey(),
    open: [], closed: [], signals: [], seenMints: {},
    feed: { streamMessages: 0, streamBytes: 0, txFetched: 0, buysSeen: 0, sellsSeen: 0, lastEventAt: null, lastError: null, jupiter: { checks: 0, ok: 0, failed: 0, lastError: null } },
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
  if (!raw || raw.version !== s.version) return s; // definisi lama: mulai bersih, reset wajib
  return { ...s, ...raw, feed: { ...s.feed, ...(raw.feed || {}) } };
}
let seq = 0;
export function openEpisode(state, { mint, hisBuy, entryQuote, latencyMs, now = Date.now() }) {
  if (state.open.some(p => p.mint === mint)) return null;
  if (state.open.length >= CONFIG.maxPositions) return null;
  const arm = (name) => ({
    arm: name, remainingRaw: entryQuote.tokenAmountRaw, proceedsSol: 0,
    sells: [], closedAt: null, exitReason: null, peakMultiple: 1, tp1Done: false, tp2Done: false, exitPending: null,
  });
  const pos = {
    id: `${now}-${++seq}`, mint, symbol: mint.slice(0, 4) + '…' + mint.slice(-4),
    openedAt: now, sizeSol: CONFIG.sizeSol,
    hisBuySol: hisBuy.solAmount, hisPriceSolPerToken: hisBuy.priceSolPerToken,
    hisSignature: hisBuy.signature, latencyMs,
    entryQuote: { tokenAmount: entryQuote.tokenAmount, tokenAmountRaw: entryQuote.tokenAmountRaw, impliedSolPerToken: entryQuote.impliedSolPerToken, diffVsHisPct: entryQuote.diffVsHisPct, router: entryQuote.router },
    arms: { mirror: arm('mirror'), mekanis: arm('mekanis') },
    lastMultiple: 1,
  };
  state.open.push(pos);
  return pos;
}
// Fraksi raw yang dijual: fraction dari sisa (mirror) atau dari awal (TP mekanis).
export function rawFraction(remainingRaw, fraction) {
  const r = BigInt(remainingRaw);
  if (fraction >= 0.999) return remainingRaw;
  const v = (r * BigInt(Math.round(fraction * 1e6))) / 1_000_000n;
  return (v > 0n ? v : 1n).toString();
}
export function applyArmSell(pos, armName, sellRaw, proceedsSol, reason, now = Date.now()) {
  const a = pos.arms[armName];
  if (a.closedAt) return null;
  a.remainingRaw = (BigInt(a.remainingRaw) - BigInt(sellRaw)).toString();
  a.proceedsSol += proceedsSol;
  a.sells.push({ at: now, reason, sellRaw, proceedsSol });
  a.exitPending = null;
  if (BigInt(a.remainingRaw) <= 0n) { a.closedAt = now; a.exitReason = reason; }
  return a;
}
export function armResult(pos, armName) {
  const a = pos.arms[armName];
  const netSol = a.proceedsSol - pos.sizeSol * (1 + CONFIG.quoteResidualCostPct / 100);
  return { arm: armName, netPct: netSol / pos.sizeSol * 100, pnlSol: netSol, proceedsSol: a.proceedsSol, exitReason: a.exitReason, holdSec: a.closedAt ? Math.round((a.closedAt - pos.openedAt) / 1000) : null, sells: a.sells.length };
}
// Keputusan lengan mekanis dari multiple sekarang (proceeds quote sisa /
// nilai sisa pada harga entry). Mengembalikan aksi jual atau null.
export function mechanicalDecision(pos, multiple, now = Date.now(), cfg = CONFIG) {
  const a = pos.arms.mekanis;
  if (a.closedAt) return null;
  a.peakMultiple = Math.max(a.peakMultiple, multiple);
  const ageSec = (now - pos.openedAt) / 1000;
  if (multiple <= 1 + cfg.mechCutPct / 100) return { fractionOfRemaining: 1, reason: 'cut_15' };
  if (!a.tp1Done && multiple >= cfg.mechTp1Multiple) { a.tp1Done = true; return { fractionOfOriginal: cfg.mechTpFraction, reason: 'tp_2x' }; }
  if (!a.tp2Done && multiple >= cfg.mechTp2Multiple) { a.tp2Done = true; return { fractionOfOriginal: cfg.mechTpFraction, reason: 'tp_3x' }; }
  if (a.tp2Done && multiple <= a.peakMultiple * (1 - cfg.mechTrailPct / 100)) return { fractionOfRemaining: 1, reason: 'trailing' };
  if (ageSec >= cfg.mechCutSec && a.peakMultiple < 1 + cfg.mechCutMinPeakPct / 100 && !a.tp1Done) return { fractionOfRemaining: 1, reason: 'cut_90dtk' };
  if (ageSec >= cfg.maxHoldMin * 60) return { fractionOfRemaining: 1, reason: 'time_stop' };
  return null;
}
export function episodeDone(pos) { return pos.arms.mirror.closedAt && pos.arms.mekanis.closedAt; }
// Tutup episode ke closed; saldo/PnL hanya lengan mirror (utama dry-run).
export function finalizeEpisode(state, pos, now = Date.now()) {
  const i = state.open.indexOf(pos);
  if (i < 0) return null;
  state.open.splice(i, 1);
  const mirror = armResult(pos, 'mirror'), mekanis = armResult(pos, 'mekanis');
  const rec = {
    id: pos.id, mint: pos.mint, symbol: pos.symbol, openedAt: pos.openedAt, closedAt: now,
    sizeSol: pos.sizeSol, hisBuySol: pos.hisBuySol, latencyMs: pos.latencyMs,
    entryDiffVsHisPct: pos.entryQuote.diffVsHisPct,
    netPct: mirror.netPct, pnlSol: mirror.pnlSol, exitReason: mirror.exitReason, holdSec: mirror.holdSec,
    mirror, mekanis,
  };
  state.closed.push(rec);
  if (state.closed.length > 500) state.closed = state.closed.slice(-500);
  state.balanceSol += mirror.pnlSol;
  state.realizedPnlSol += mirror.pnlSol;
  rollDay(state, now);
  state.pnlTodaySol += mirror.pnlSol; state.tradesToday += 1;
  return rec;
}
export function armStats(state, armName) {
  const rows = state.closed.map(c => c[armName]).filter(Boolean);
  const n = rows.length;
  const pcts = rows.map(r => r.netPct).sort((x, y) => x - y);
  const wins = rows.filter(r => r.netPct > 0).length;
  return {
    n, wins, wr: n ? wins / n * 100 : null,
    expectancyPct: n ? pcts.reduce((a, b) => a + b, 0) / n : null,
    medianPct: n ? pcts[Math.floor((n - 1) / 2)] : null,
    pnlSol: rows.reduce((a, r) => a + r.pnlSol, 0),
    withoutTop3Pct: n > 3 ? pcts.slice(0, n - 3).reduce((a, b) => a + b, 0) / (n - 3) : null,
  };
}
export function stats(state) {
  const m = armStats(state, 'mirror');
  const diffs = state.closed.map(c => c.entryDiffVsHisPct).filter(Number.isFinite);
  const lats = state.closed.map(c => c.latencyMs).filter(Number.isFinite);
  return {
    closed: m.n, wins: m.wins, losses: m.n - m.wins, wr: m.wr,
    expectancyPct: m.expectancyPct, medianPct: m.medianPct, withoutTop3Pct: m.withoutTop3Pct,
    mirror: m, mekanis: armStats(state, 'mekanis'),
    avgEntryDiffVsHisPct: diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : null,
    avgLatencyMs: lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null,
  };
}
