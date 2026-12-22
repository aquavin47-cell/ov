// State Early Signal Alpha Feed + PAPER entry [User 22 Des 2026].
// PAPER dipaksa: quote Jupiter saja, tanpa live/wallet/signing/
// swap transaction. State early-signal-paper-1: definisi berubah
// dari alert-only, sampel alert lama dibuang dan tidak dicampur,
// hanya cooldown GMGN dipertahankan.
export const STATE_VERSION = 'early-signal-paper-1';
export function freshState(cfg) {
  return {
    version: STATE_VERSION,
    startedAt: Date.now(),
    counters: {
      cycles: 0, discoverySeen: 0, uniqueSeen: 0, shortlisted: 0,
      infoChecked: 0, infoFailed: 0, infoSkippedCooldown: 0, infoCached: 0,
      evaluated: 0, gatePassed: 0, alerts: 0, alertCooldownSkipped: 0,
      jupiterChecked: 0, jupiterFailed: 0, jupiterNotFound: 0,
      capSkipped: 0, rejects: {}, paperOpened: 0, paperClosed: 0,
      paperSkippedCap: 0, paperSkippedOpen: 0, paperEntryFailed: 0,
      paperExitQuoteFailed: 0,
    },
    alerts: [],
    paper: { capitalSol: cfg.paper.capitalSol, cashSol: cfg.paper.capitalSol,
      positions: [], orders: [] },
    alertedAt: {}, // mint -> ts alert terakhir (cooldown per mint)
    feed: {
      status: 'menunggu siklus pertama', gmgnEnabled: false, gmgnReason: null,
      discoveryRequests: 0, infoRequests: 0, securityRequests: 0,
      jupiterRequests: 0, jupiterKeyPresent: false, jupiterCooldownSec: 0,
      rateLimited: 0, cooldownSec: 0, cooldownReason: null,
      lastCycleAt: null, lastError: null, lastNotice: null,
    },
    gmgnCooldownUntil: 0, gmgnCooldownReason: null,
  };
}
export function normalizeState(raw, cfg) {
  if (!raw || raw.version !== STATE_VERSION) {
    const fresh = freshState(cfg);
    fresh.gmgnCooldownUntil = Number(raw?.gmgnCooldownUntil) || 0;
    fresh.gmgnCooldownReason = typeof raw?.gmgnCooldownReason === 'string'
      ? raw.gmgnCooldownReason : null;
    return fresh;
  }
  const s = freshState(cfg);
  s.startedAt = Number(raw.startedAt) || s.startedAt;
  for (const k of Object.keys(s.counters)) {
    if (k === 'rejects') {
      if (raw.counters?.rejects && typeof raw.counters.rejects === 'object') {
        for (const [rk, rv] of Object.entries(raw.counters.rejects)) {
          if (Number.isFinite(Number(rv))) s.counters.rejects[rk] = Number(rv);
        }
      }
    } else if (Number.isFinite(Number(raw.counters?.[k]))) s.counters[k] = Number(raw.counters[k]);
  }
  if (Array.isArray(raw.alerts)) {
    s.alerts = raw.alerts.filter(a => a && a.mint).slice(-cfg.ops.maxStoredAlerts);
    // Alert sebelum patch outcome: tidak punya basis MC Jupiter,
    // dilabeli tidak terukur — bukan dianggap hasil nol.
    for (const a of s.alerts) {
      if (!a.outcome) a.outcome = { status: 'tidak_terukur',
        reason: 'alert sebelum pengukuran hasil dipasang', baseMcapUsd: null,
        lastMcapUsd: null, lastAt: null, maxPct: null, minPct: null,
        finalPct: null, checks: 0, resolvedAt: null };
    }
  }
  if (raw.paper && typeof raw.paper === 'object') {
    if (Number.isFinite(Number(raw.paper.cashSol))) s.paper.cashSol = Number(raw.paper.cashSol);
    if (Array.isArray(raw.paper.positions)) {
      s.paper.positions = raw.paper.positions.filter(x => x && x.mint && x.tokenAmountRaw).slice(-cfg.paper.maxPositions);
    }
    if (Array.isArray(raw.paper.orders)) {
      s.paper.orders = raw.paper.orders.filter(x => x && x.mint).slice(-300);
    }
  }
  if (raw.alertedAt && typeof raw.alertedAt === 'object') {
    for (const [mint, ts] of Object.entries(raw.alertedAt)) {
      if (Number.isFinite(Number(ts))) s.alertedAt[mint] = Number(ts);
    }
  }
  if (raw.feed && typeof raw.feed === 'object') Object.assign(s.feed, raw.feed);
  s.gmgnCooldownUntil = Number(raw.gmgnCooldownUntil) || 0;
  s.gmgnCooldownReason = typeof raw.gmgnCooldownReason === 'string' ? raw.gmgnCooldownReason : null;
  return s;
}
export function resetState(state, cfg) {
  const fresh = freshState(cfg);
  // Cooldown GMGN dipertahankan: reset data tidak boleh membuat bot
  // request di tengah ban.
  fresh.gmgnCooldownUntil = state.gmgnCooldownUntil || 0;
  fresh.gmgnCooldownReason = state.gmgnCooldownReason || null;
  Object.assign(state, fresh);
  return state;
}
export function countReject(state, reasons) {
  for (const r of reasons) state.counters.rejects[r] = (state.counters.rejects[r] || 0) + 1;
}
export function pruneAlerted(state, cfg, now = Date.now()) {
  const cutoff = now - cfg.gate.alertCooldownHoursPerMint * 3_600_000;
  for (const [mint, ts] of Object.entries(state.alertedAt)) {
    if (ts < cutoff) delete state.alertedAt[mint];
  }
  const keys = Object.keys(state.alertedAt);
  if (keys.length > cfg.ops.maxEvaluatedKeys) {
    keys.sort((a, b) => state.alertedAt[a] - state.alertedAt[b]);
    for (const mint of keys.slice(0, keys.length - cfg.ops.maxEvaluatedKeys)) delete state.alertedAt[mint];
  }
}


// --- Ledger paper [Kita] ---
// Fill dari quote Jupiter: entry SOL->token (outAmount raw token),
// exit token->SOL (outAmount lamports). Fee pool/slippage sudah di
// dalam quote; biaya model feePctPerSide dipotong terpisah.
export function wibDayKey(ts) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}
export function paperEntryCheck(state, mint, cfg) {
  if (state.paper.positions.some(x => x.mint === mint)) return 'sudah_ada_posisi';
  if (state.paper.positions.length >= cfg.paper.maxPositions) return 'cap_posisi';
  const totalCost = cfg.paper.sizeSol * (1 + cfg.paper.feePctPerSide / 100);
  if (state.paper.cashSol < totalCost) return 'cash_kurang';
  return null;
}
export function openPaperPosition(state, alert, entryQuote, probeQuote, cfg, now) {
  const blocked = paperEntryCheck(state, alert.mint, cfg);
  if (blocked) return { opened: false, reason: blocked };
  const sizeSol = cfg.paper.sizeSol;
  const entryFeeSol = sizeSol * cfg.paper.feePctPerSide / 100;
  const totalCostSol = sizeSol + entryFeeSol;
  const probeProceedsSol = Number(probeQuote?.outAmount) / 1e9;
  if (!(Number(entryQuote?.outAmount) > 0) || !(probeProceedsSol > 0)) {
    return { opened: false, reason: 'quote_tidak_valid' };
  }
  if (probeProceedsSol < sizeSol * cfg.paper.minSellProbeReturnPct / 100) {
    return { opened: false, reason: 'sell_probe_jelek', probeProceedsSol };
  }
  const pos = {
    id: `${alert.mint}-${now}`, mint: alert.mint, symbol: alert.symbol,
    name: alert.name || null, score: alert.score?.total ?? null,
    conviction: alert.conviction || null, openedAt: now,
    sizeSol, entryFeeSol, totalCostSol,
    tokenAmountRaw: String(entryQuote.outAmount),
    entryPriceUsd: alert.metrics?.priceUsd ?? null,
    entryMcapUsd: alert.metrics?.marketCapUsd ?? null,
    sellProbeProceedsSol: probeProceedsSol,
    lastProceedsSol: probeProceedsSol,
    lastNetProceedsSol: probeProceedsSol * (1 - cfg.paper.feePctPerSide / 100),
    lastReturnPct: null, lastQuoteAt: now, exitQuoteFailures: 0,
  };
  pos.lastReturnPct = (pos.lastNetProceedsSol / totalCostSol - 1) * 100;
  state.paper.cashSol -= totalCostSol;
  state.paper.positions.push(pos);
  state.counters.paperOpened += 1;
  return { opened: true, position: pos };
}
// Satu quote exit. Tutup hanya pada TP/SL/time-stop dari return
// bersih; harga gap dicatat apa adanya, bukan dipaksa ke level.
export function markPaperPosition(state, pos, exitQuote, cfg, now) {
  const proceedsSol = Number(exitQuote?.outAmount) / 1e9;
  if (!(proceedsSol >= 0) || !Number.isFinite(proceedsSol)) return { closed: false, reason: 'quote_tidak_valid' };
  const netProceedsSol = proceedsSol * (1 - cfg.paper.feePctPerSide / 100);
  const pnlSol = netProceedsSol - pos.totalCostSol;
  const returnPct = (netProceedsSol / pos.totalCostSol - 1) * 100;
  pos.lastProceedsSol = proceedsSol;
  pos.lastNetProceedsSol = netProceedsSol;
  pos.lastReturnPct = returnPct;
  pos.lastQuoteAt = now;
  let reason = null;
  if (returnPct >= cfg.paper.tpPct) reason = 'tp';
  else if (returnPct <= cfg.paper.slPct) reason = 'sl';
  else if (now - pos.openedAt >= cfg.paper.timeStopHours * 3_600_000) reason = 'time_stop';
  if (!reason) return { closed: false, returnPct, pnlSol };
  const order = { ...pos, closedAt: now, closeReason: reason,
    exitProceedsSol: proceedsSol, exitNetProceedsSol: netProceedsSol,
    pnlSol, returnPct };
  state.paper.positions = state.paper.positions.filter(x => x.id !== pos.id);
  state.paper.orders.push(order);
  if (state.paper.orders.length > 300) state.paper.orders.splice(0, state.paper.orders.length - 300);
  state.paper.cashSol += netProceedsSol;
  state.counters.paperClosed += 1;
  return { closed: true, order, returnPct, pnlSol };
}
export function paperStats(state, cfg, now = Date.now()) {
  const orders = state.paper.orders, positions = state.paper.positions;
  const realizedPnlSol = orders.reduce((a, o) => a + (Number(o.pnlSol) || 0), 0);
  const openValueSol = positions.reduce((a, x) => a + (Number(x.lastNetProceedsSol) || 0), 0);
  const unrealizedPnlSol = positions.reduce((a, x) =>
    a + ((Number(x.lastNetProceedsSol) || 0) - (Number(x.totalCostSol) || 0)), 0);
  const equitySol = state.paper.cashSol + openValueSol;
  const today = wibDayKey(now);
  const closedToday = orders.filter(o => wibDayKey(o.closedAt) === today);
  const openedToday = [...positions, ...orders].filter(x => wibDayKey(x.openedAt) === today);
  const rets = orders.map(o => Number(o.returnPct)).filter(Number.isFinite);
  const sorted = [...rets].sort((a, b) => a - b);
  const median = sorted.length
    ? (sorted.length % 2 ? sorted[Math.floor(sorted.length / 2)]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  const without3 = rets.length > 3
    ? [...rets].sort((a, b) => b - a).slice(3) : [];
  return {
    capitalSol: cfg.paper.capitalSol, cashSol: state.paper.cashSol,
    equitySol, openValueSol, realizedPnlSol, unrealizedPnlSol,
    totalPnlSol: equitySol - cfg.paper.capitalSol,
    pnlTodaySol: closedToday.reduce((a, o) => a + (Number(o.pnlSol) || 0), 0),
    openedToday: openedToday.length, closedToday: closedToday.length,
    openCount: positions.length, closedCount: orders.length,
    wins: orders.filter(o => o.pnlSol > 0).length,
    winRatePct: orders.length ? orders.filter(o => o.pnlSol > 0).length / orders.length * 100 : null,
    expectancyPct: rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : null,
    medianReturnPct: median,
    expectancyWithout3BestPct: without3.length
      ? without3.reduce((a, b) => a + b, 0) / without3.length : null,
  };
}
