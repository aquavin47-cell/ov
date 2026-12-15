import { CONFIG } from './config.js';

// Mesin paper murni: tidak ada wallet, tidak ada private key, tidak ada
// jalur live. Harga masuk/keluar dari DexScreener, biaya model CONFIG.costPct.

export function wibDay(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

export function freshState(cfg = CONFIG) {
  return {
    balanceSol: cfg.paperBalanceSol,
    realizedPnlSol: 0,
    open: [], closed: [], signals: [],
    day: wibDay(), pnlTodaySol: 0, tradesToday: 0, signalsToday: 0,
    lastResetAt: null,
    feed: { feeClaims: 0, polls: 0, lastPollAt: null, lastError: null, lastFunnel: null },
  };
}

export function rollDay(state, ts = Date.now()) {
  const d = wibDay(ts);
  if (state.day !== d) {
    state.day = d; state.pnlTodaySol = 0; state.tradesToday = 0; state.signalsToday = 0;
  }
  return state;
}

// Alasan tidak membuka posisi (null = boleh). Urutan: risiko dulu.
export function openBlockReason(state, mint, ts = Date.now(), cfg = CONFIG) {
  rollDay(state, ts);
  if (state.open.length >= cfg.maxPositions) return 'posisi_penuh';
  if (state.open.some(p => p.mint === mint)) return 'sudah_terbuka';
  if (state.pnlTodaySol <= -cfg.dailyLossLimitSol) return 'batas_rugi_harian';
  const exposure = state.open.reduce((a, p) => a + p.sizeSol, 0);
  if (state.balanceSol - exposure < cfg.sizeSol) return 'saldo_tidak_cukup';
  const last = [...state.closed].reverse().find(p => p.mint === mint);
  if (last && ts - last.closedAt < cfg.cooldownMin * 60_000) return 'cooldown';
  return null;
}

export function openPosition(state, c, ev, ts = Date.now(), cfg = CONFIG) {
  const pos = {
    id: `${ts}-${c.mint.slice(0, 6)}`,
    mint: c.mint, symbol: c.symbol || c.mint.slice(0, 6),
    entryPriceUsd: c.priceUsd, entryMcUsd: c.mcUsd,
    lastPriceUsd: c.priceUsd, lastMcUsd: c.mcUsd,
    sizeSol: cfg.sizeSol, openedAt: ts,
    sources: [...new Set(c.sources || [])],
    feeClaimSol: c.feeClaimSol ?? null,
    prescore: ev.prescore, momentum: ev.momentum.score, momentumParts: ev.momentum.parts,
    peakPct: 0, trailingArmed: false,
  };
  state.open.push(pos);
  state.tradesToday += 1;
  return pos;
}

// Keputusan exit untuk satu posisi pada harga sekarang.
// Mengembalikan { exit, reason, pct } — pct kotor sebelum biaya model.
export function exitDecision(pos, priceUsd, ts = Date.now(), cfg = CONFIG) {
  const pct = (priceUsd / pos.entryPriceUsd - 1) * 100;
  pos.peakPct = Math.max(pos.peakPct, pct);
  if (pct >= cfg.trailingActivatePct) pos.trailingArmed = true;
  if (pct >= cfg.tpPct) return { exit: true, reason: 'tp', pct };
  if (pct <= cfg.slPct) return { exit: true, reason: 'sl', pct };
  if (pos.trailingArmed && pct <= pos.peakPct - cfg.trailingTrailPct) {
    return { exit: true, reason: 'trailing', pct };
  }
  if (ts - pos.openedAt >= cfg.maxHoldMin * 60_000) return { exit: true, reason: 'time_stop', pct };
  return { exit: false, reason: null, pct };
}

export function closePosition(state, pos, priceUsd, mcUsd, reason, ts = Date.now(), cfg = CONFIG) {
  const grossPct = (priceUsd / pos.entryPriceUsd - 1) * 100;
  const netPct = grossPct - cfg.costPct;
  const pnlSol = pos.sizeSol * netPct / 100;
  const closed = {
    ...pos, exitPriceUsd: priceUsd, exitMcUsd: mcUsd ?? null,
    closedAt: ts, holdSec: Math.round((ts - pos.openedAt) / 1000),
    exitReason: reason, grossPct, netPct, pnlSol,
  };
  state.open = state.open.filter(p => p.id !== pos.id);
  state.closed.push(closed);
  if (state.closed.length > 500) state.closed = state.closed.slice(-500);
  state.balanceSol += pnlSol;
  state.realizedPnlSol += pnlSol;
  rollDay(state, ts);
  state.pnlTodaySol += pnlSol;
  return closed;
}

export function stats(state) {
  const closed = state.closed;
  const wins = closed.filter(p => p.netPct > 0).length;
  const losses = closed.filter(p => p.netPct < 0).length;
  const nets = closed.map(p => p.netPct).sort((a, b) => a - b);
  const median = nets.length
    ? (nets.length % 2 ? nets[(nets.length - 1) / 2] : (nets[nets.length / 2 - 1] + nets[nets.length / 2]) / 2)
    : null;
  return {
    closed: closed.length, wins, losses,
    wr: closed.length ? wins / closed.length * 100 : null,
    expectancyPct: closed.length ? nets.reduce((a, b) => a + b, 0) / closed.length : null,
    expectancySol: closed.length ? state.realizedPnlSol / closed.length : null,
    medianPct: median,
  };
}
