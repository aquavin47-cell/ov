// Mesin paper Obicle. Exit TP +30% [User] / SL -20% [User] /
// RSI puncak [Obicle] / time-stop 24 jam [Kita], jual semua.
// Multiple TP/SL dari quote jual Jupiter (executable), bukan
// high/low candle. PnL dipotong biaya round-trip 1% [Kita].
export function dayKey(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}
export function freshState(cfg, now = Date.now()) {
  return {
    // Versi 2: bundler maks 30% [User 18 Des 2026] + pagination kline
    // GMGN maks 100 candle/request. Sampel versi 1 dibuang, restart bersih.
    version: 'obicle-paper-2', balanceSol: cfg.paper.capitalSol,
    paperCapitalSol: cfg.paper.capitalSol, realizedPnlSol: 0,
    pnlTodaySol: 0, tradesToday: 0, dayKey: dayKey(now),
    open: [], closed: [], signals: [],
    evaluatedKeys: {}, cooldownUntil: {},
    counters: {
      cycles: 0, rankSeen: 0, shortlisted: 0, sampahChecked: 0, sampahPassed: 0,
      klineChecked: 0, klineFailed: 0, klineSkipped: 0,
      evaluated: 0, triggerPassed: 0, opened: 0, capBlocked: 0, rejects: {},
    },
    feed: {
      gmgnEnabled: false, gmgnReason: null, jupiterEnabled: false, rankRequests: 0, klineRequests: 0,
      infoRequests: 0, securityRequests: 0,
      jupiterOk: 0, jupiterFailed: 0, lastError: null, lastErrorAt: null,
      lastNotice: null, lastNoticeAt: null, lastSuccessAt: null, lastCycleAt: null,
      status: null, nextEvalAt: null, intoCandleMin: null, lastEvalSlot: null,
    },
    lastResetAt: null,
  };
}
// Versi state beda = sampel definisi lama dibuang, mulai bersih dari nol.
export function normalizeState(raw, cfg) {
  const s = freshState(cfg);
  if (!raw || raw.version !== s.version) return s;
  const arr = (v) => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;
  const counters = { ...s.counters, ...obj(raw.counters), rejects: { ...obj(raw.counters?.rejects) } };
  for (const k of Object.keys(counters)) if (k !== 'rejects') counters[k] = num(counters[k], 0);
  for (const k of Object.keys(counters.rejects)) counters.rejects[k] = num(counters.rejects[k], 0);
  // State korup tidak boleh membuat Mini App/poll posisi crash atau
  // posisi macet selamanya: posisi wajib punya mint, waktu buka,
  // size, dan tokenAmountRaw angka; sinyal wajib reasons array dan
  // metrics objek; cooldown/evaluated hanya angka masa depan/wajar.
  const nowMs = Date.now();
  const open = arr(raw.open).filter(x => x.mint && Number.isFinite(Number(x.openedAt))
    && Number(x.sizeSol) > 0 && /^\d+$/.test(String(x.entryQuote?.tokenAmountRaw || ''))
    && BigInt(String(x.entryQuote.tokenAmountRaw)) > 0n)
    .map(x => ({ ...x, openedAt: Number(x.openedAt), sizeSol: Number(x.sizeSol),
      symbol: String(x.symbol || x.mint), entry: obj(x.entry),
      peakMultiple: num(x.peakMultiple, 1), lastMultiple: num(x.lastMultiple, 1),
      exitPending: x.exitPending && typeof x.exitPending === 'object' ? x.exitPending : null }));
  for (const x of open) if (!x.entry.metrics || typeof x.entry.metrics !== 'object') x.entry.metrics = {};
  const signals = arr(raw.signals).map(x => ({ ...x,
    symbol: String(x.symbol || x.mint || '-'), mint: String(x.mint || '-'),
    reasons: Array.isArray(x.reasons) ? x.reasons.map(String) : [],
    metrics: obj(x.metrics), opened: Boolean(x.opened) }));
  const cooldownUntil = {};
  for (const [k, v] of Object.entries(obj(raw.cooldownUntil))) {
    if (Number.isFinite(Number(v)) && Number(v) > nowMs) cooldownUntil[k] = Number(v);
  }
  const evaluatedKeys = {};
  for (const [k, v] of Object.entries(obj(raw.evaluatedKeys))) {
    if (Number.isFinite(Number(v))) evaluatedKeys[k] = Number(v);
  }
  const feed = { ...s.feed, ...obj(raw.feed) };
  for (const k of ['rankRequests', 'klineRequests', 'infoRequests', 'securityRequests',
    'jupiterOk', 'jupiterFailed', 'intoCandleMin']) {
    feed[k] = feed[k] == null ? (k === 'intoCandleMin' ? null : 0) : num(feed[k], k === 'intoCandleMin' ? null : 0);
  }
  for (const k of ['lastErrorAt', 'lastNoticeAt', 'lastSuccessAt', 'lastCycleAt', 'nextEvalAt', 'lastEvalSlot']) {
    feed[k] = feed[k] == null ? null : num(feed[k], null);
  }
  for (const k of ['gmgnReason', 'lastError', 'lastNotice', 'status']) {
    feed[k] = typeof feed[k] === 'string' && feed[k] ? feed[k] : null;
  }
  feed.gmgnEnabled = Boolean(feed.gmgnEnabled);
  feed.jupiterEnabled = Boolean(feed.jupiterEnabled);
  // Migrasi tampilan: candle terlambat yang ditangani retry bukan error
  // bot. State lama menyimpannya di lastError sehingga tampil merah
  // menyesatkan walau funnel jalan; pindahkan jadi catatan netral.
  if (feed.lastError && /belum memuat candle (entry|sinyal).*data terlambat.*dicoba lagi/i.test(feed.lastError)) {
    feed.lastNotice = feed.lastNotice || feed.lastError;
    feed.lastNoticeAt = feed.lastNoticeAt || feed.lastErrorAt;
    feed.lastError = null; feed.lastErrorAt = null;
  }
  return {
    ...s, ...raw,
    balanceSol: num(raw.balanceSol, s.balanceSol),
    paperCapitalSol: num(raw.paperCapitalSol, s.paperCapitalSol),
    realizedPnlSol: num(raw.realizedPnlSol, 0),
    pnlTodaySol: num(raw.pnlTodaySol, 0), tradesToday: num(raw.tradesToday, 0),
    open,
    closed: arr(raw.closed).filter(x => Number.isFinite(x.netPct) && Number.isFinite(x.pnlSol))
      .map(x => ({ ...x, symbol: String(x.symbol || x.mint || '-'),
        exitReason: String(x.exitReason || 'tidak_diketahui'),
        costsSol: num(x.costsSol, 0), holdSec: num(x.holdSec, 0),
        peakMultiple: num(x.peakMultiple, 1) })),
    signals,
    counters,
    feed,
    evaluatedKeys, cooldownUntil,
  };
}
export function rollDay(state, ts = Date.now()) {
  const k = dayKey(ts);
  if (state.dayKey !== k) { state.dayKey = k; state.pnlTodaySol = 0; state.tradesToday = 0; }
}
export function countReject(state, reasons) {
  for (const r of reasons) state.counters.rejects[r] = (state.counters.rejects[r] || 0) + 1;
}
let seq = 0;
export function openPosition(state, { candidate, metrics, entryQuote, roundtripLossPct = null, now = Date.now() }, cfg) {
  if (cfg.trade.onePositionPerMint && state.open.some(p => p.mint === candidate.mint)) return null;
  if (state.open.length >= cfg.trade.maxOpenPositions) return null;
  const reserved = state.open.reduce((a, x) => a + (x.sizeSol || 0), 0);
  if (state.balanceSol - reserved < cfg.trade.sizeSolPerTrade) return null;
  const pos = {
    id: `${now}-${++seq}`, mint: candidate.mint, symbol: candidate.symbol,
    openedAt: now, sizeSol: cfg.trade.sizeSolPerTrade,
    entry: { ...candidate, metrics },
    entryQuote: {
      tokenAmount: entryQuote.tokenAmount, tokenAmountRaw: entryQuote.tokenAmountRaw,
      impliedSolPerToken: entryQuote.impliedSolPerToken, router: entryQuote.router,
      priceImpactPct: entryQuote.priceImpactPct ?? null, decimals: entryQuote.decimals ?? null,
    },
    roundtripLossPct, peakMultiple: 1, lastMultiple: 1, exitPending: null,
  };
  state.open.push(pos);
  state.counters.opened += 1;
  return pos;
}
// Prioritas SL dulu seperti simulasi backtest dalam satu candle.
export function exitDecision(pos, multiple, now = Date.now(), cfg) {
  pos.peakMultiple = Math.max(pos.peakMultiple, multiple);
  pos.lastMultiple = multiple;
  if (multiple <= 1 + cfg.exit.stopLossPct / 100) return 'stop_loss';
  if (multiple >= 1 + cfg.exit.takeProfitPct / 100) return 'take_profit';
  if ((now - pos.openedAt) / 3_600_000 >= cfg.exit.timeStopHours) return 'time_stop';
  return null;
}
export function finalizePosition(state, pos, proceedsSol, reason, now = Date.now(), cfg, exitQuote = null) {
  const i = state.open.indexOf(pos);
  if (i < 0) return null;
  state.open.splice(i, 1);
  const costsSol = pos.sizeSol * cfg.paper.residualCostPct / 100;
  const netSol = proceedsSol - pos.sizeSol - costsSol;
  const rec = {
    id: pos.id, mint: pos.mint, symbol: pos.symbol, openedAt: pos.openedAt, closedAt: now,
    sizeSol: pos.sizeSol, entry: pos.entry, exitReason: reason,
    netPct: netSol / pos.sizeSol * 100, pnlSol: netSol, proceedsSol, costsSol,
    peakMultiple: pos.peakMultiple, holdSec: Math.round((now - pos.openedAt) / 1000),
    roundtripLossPct: pos.roundtripLossPct,
    slippage: {
      entryPriceImpactPct: pos.entryQuote.priceImpactPct ?? null,
      exitPriceImpactPct: exitQuote?.priceImpactPct ?? null,
      roundtripLossPct: pos.roundtripLossPct,
    },
  };
  state.closed.push(rec);
  if (state.closed.length > cfg.ops.maxStoredClosed) state.closed = state.closed.slice(-cfg.ops.maxStoredClosed);
  state.balanceSol += netSol;
  state.realizedPnlSol += netSol;
  rollDay(state, now);
  state.pnlTodaySol += netSol; state.tradesToday += 1;
  // Cooldown 4 jam/mint sesudah tutup [Kita], sama seperti backtest.
  if (cfg.play.cooldownHoursPerMint > 0) {
    state.cooldownUntil[pos.mint] = now + cfg.play.cooldownHoursPerMint * 3_600_000;
  }
  return rec;
}
const avgOf = (vals) => {
  const v = vals.filter(x => x != null && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
function bucketStats(rows) {
  const pcts = rows.map(r => r.netPct).sort((a, b) => a - b);
  const wins = rows.filter(r => r.netPct > 0).length;
  return {
    closed: rows.length, wins,
    wr: rows.length ? wins / rows.length * 100 : null,
    expectancyPct: avgOf(pcts),
    medianPct: rows.length ? (pcts.length % 2 ? pcts[(pcts.length - 1) / 2] : (pcts[pcts.length / 2 - 1] + pcts[pcts.length / 2]) / 2) : null,
    pnlSol: rows.reduce((a, r) => a + r.pnlSol, 0),
  };
}
export function stats(state) {
  const rows = state.closed;
  const base = bucketStats(rows);
  const pcts = rows.map(r => r.netPct).sort((a, b) => a - b);
  const lossRows = rows.filter(r => r.netPct <= 0);
  const winRows = rows.filter(r => r.netPct > 0);
  return {
    ...base, losses: lossRows.length,
    withoutTop3Pct: rows.length > 3 ? pcts.slice(0, rows.length - 3).reduce((a, b) => a + b, 0) / (rows.length - 3) : null,
    realizedProfitSol: winRows.reduce((a, r) => a + r.pnlSol, 0),
    realizedLossSol: lossRows.reduce((a, r) => a + r.pnlSol, 0),
    largestLoss: lossRows.length ? (() => { const r = lossRows.reduce((a, b) => (b.pnlSol < a.pnlSol ? b : a)); return { symbol: r.symbol, mint: r.mint, pnlSol: r.pnlSol, netPct: r.netPct }; })() : null,
    largestWin: winRows.length ? (() => { const r = winRows.reduce((a, b) => (b.pnlSol > a.pnlSol ? b : a)); return { symbol: r.symbol, mint: r.mint, pnlSol: r.pnlSol, netPct: r.netPct }; })() : null,
    totalCostsSol: rows.reduce((a, r) => a + (r.costsSol || 0), 0),
    avgCostSol: avgOf(rows.map(r => r.costsSol)),
    slippage: {
      avgEntryPriceImpactPct: avgOf(rows.map(r => r.slippage?.entryPriceImpactPct)),
      avgExitPriceImpactPct: avgOf(rows.map(r => r.slippage?.exitPriceImpactPct)),
      avgRoundtripLossPct: avgOf(rows.map(r => r.slippage?.roundtripLossPct)),
    },
    exitReasons: rows.reduce((a, r) => { a[r.exitReason] = (a[r.exitReason] || 0) + 1; return a; }, {}),
  };
}
export function resetState(cfg, now = Date.now()) {
  const s = freshState(cfg, now);
  s.lastResetAt = now;
  return s;
}
