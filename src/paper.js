// State Early Signal Alpha Feed + PAPER entry [User 22 Des 2026].
// PAPER dipaksa: quote Jupiter saja, tanpa live/wallet/signing/
// swap transaction. State early-signal-paper-7: agent GMGN
// deterministik (bukan LLM) di atas gate sampah keras paper-3
// bundler>20%/dev>5%/bot_degen>50% (absen=tolak). Alert >=45;
// paper hanya skor 60-64, bot_degen 20-<35%, vol1h <$100K,
// prioritas discovery <40 [User 25 Des 2026; hipotesis dari
// 105 trade paper-6, belum edge], plus konfirmasi hidup dan
// sell-probe. Monitor TP/SL tiap 15 detik, screening 6
// token/siklus, maks 5 posisi. Sampel paper-6 dibuang dan
// tidak dicampur; cooldown GMGN + alert pool terpisah
// dipertahankan.
import { scoreBand, agentDecision } from './agent.js';
import { entryFeatures } from './analysis.js';
import { freshPoolAlertState, normalizePoolAlertState } from './poolalert.js';
export const STATE_VERSION = 'early-signal-paper-7';
export function freshState(cfg) {
  return {
    version: STATE_VERSION,
    startedAt: Date.now(),
    counters: {
      cycles: 0, discoverySeen: 0, uniqueSeen: 0, shortlisted: 0,
      shortlistedTotal: 0,
      infoChecked: 0, infoFailed: 0, infoSkippedCooldown: 0, infoCached: 0,
      evaluated: 0, evaluatedUnique: 0, gatePassed: 0, alerts: 0, alertCooldownSkipped: 0,
      jupiterChecked: 0, jupiterFailed: 0, jupiterNotFound: 0,
      capSkipped: 0, rejects: {}, paperOpened: 0, paperClosed: 0,
      paperSkippedCap: 0, paperSkippedOpen: 0, paperEntryFailed: 0,
      paperExitQuoteFailed: 0, paperMonitorRuns: 0, paperQueued: 0, paperQueueExpired: 0,
      paperQueueDropped: 0, agentSkips: 0, agentAlerts: 0,
      agentPaperSignals: 0, paperSkippedScore: 0, paperSkippedFilter: 0,
      paperSkippedConfirmation: 0,
    },
    alerts: [],
    // Keputusan agent terakhir (skip/alert/paper + alasan).
    decisions: [],
    // Denominator unik sepanjang sampel, bukan per siklus.
    seenMints: [], evaluatedMints: [],
    paper: { capitalSol: cfg.paper.capitalSol, cashSol: cfg.paper.capitalSol,
      positions: [], orders: [], queue: [] },
    alertedAt: {}, // mint -> ts alert terakhir (cooldown per mint)
    feed: {
      status: 'menunggu siklus pertama', gmgnEnabled: false, gmgnReason: null,
      discoveryRequests: 0, infoRequests: 0, securityRequests: 0,
      jupiterRequests: 0, jupiterKeyPresent: false, jupiterCooldownSec: 0,
      rateLimited: 0, cooldownSec: 0, cooldownReason: null,
      lastCycleAt: null, lastMonitorAt: null, lastError: null, lastNotice: null,
    },
    gmgnCooldownUntil: 0, gmgnCooldownReason: null,
    // Alert pool memecoin DLMM: populasi terpisah, bukan sampel paper.
    poolAlert: freshPoolAlertState(),
  };
}
export function normalizeState(raw, cfg) {
  if (!raw || raw.version !== STATE_VERSION) {
    const fresh = freshState(cfg);
    fresh.gmgnCooldownUntil = Number(raw?.gmgnCooldownUntil) || 0;
    fresh.gmgnCooldownReason = typeof raw?.gmgnCooldownReason === 'string'
      ? raw.gmgnCooldownReason : null;
    // Alert pool populasi terpisah: sampel paper baru tidak
    // menghapus statistik/alert/cooldown pool yang sudah jalan.
    fresh.poolAlert = normalizePoolAlertState(raw?.poolAlert, cfg);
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
  if (Array.isArray(raw.decisions)) {
    s.decisions = raw.decisions.filter(d => d && d.mint && d.action)
      .slice(-cfg.ops.maxStoredDecisions);
  }
  if (raw.paper && typeof raw.paper === 'object') {
    if (Number.isFinite(Number(raw.paper.cashSol))) s.paper.cashSol = Number(raw.paper.cashSol);
    if (Array.isArray(raw.paper.positions)) {
      s.paper.positions = raw.paper.positions.filter(x => x && x.mint && x.tokenAmountRaw).slice(-cfg.paper.maxPositions);
    }
    if (Array.isArray(raw.paper.orders)) {
      s.paper.orders = raw.paper.orders.filter(x => x && x.mint).slice(-300);
    }
    if (Array.isArray(raw.paper.queue)) {
      s.paper.queue = raw.paper.queue.filter(x => x && x.alert?.mint)
        .slice(-cfg.paper.maxQueue);
    }
  }
  for (const key of ['seenMints', 'evaluatedMints']) {
    if (Array.isArray(raw[key])) {
      s[key] = [...new Set(raw[key].filter(x => typeof x === 'string'))]
        .slice(-cfg.ops.maxEvaluatedKeys);
    }
  }
  s.counters.uniqueSeen = s.seenMints.length;
  s.counters.evaluatedUnique = s.evaluatedMints.length;
  if (raw.alertedAt && typeof raw.alertedAt === 'object') {
    for (const [mint, ts] of Object.entries(raw.alertedAt)) {
      if (Number.isFinite(Number(ts))) s.alertedAt[mint] = Number(ts);
    }
  }
  if (raw.feed && typeof raw.feed === 'object') Object.assign(s.feed, raw.feed);
  s.poolAlert = normalizePoolAlertState(raw.poolAlert, cfg);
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
  fresh.poolAlert = normalizePoolAlertState(state.poolAlert, cfg);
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

// Denominator unik jujur: set persisten sepanjang sampel.
export function rememberMint(state, key, mint, cfg) {
  if (!mint || state[key].includes(mint)) return false;
  state[key].push(mint);
  if (state[key].length > cfg.ops.maxEvaluatedKeys) {
    state[key].splice(0, state[key].length - cfg.ops.maxEvaluatedKeys);
  }
  return true;
}

// Catat keputusan agent supaya Mini App bisa menunjukkan alasan
// setiap skip/alert/paper, bukan hanya counter tolak agregat.
export function recordDecision(state, decision, cfg) {
  state.decisions.push(decision);
  if (state.decisions.length > cfg.ops.maxStoredDecisions) {
    state.decisions.splice(0,
      state.decisions.length - cfg.ops.maxStoredDecisions);
  }
  if (decision.action === 'skip') state.counters.agentSkips += 1;
  else if (decision.action === 'alert') state.counters.agentAlerts += 1;
  else if (decision.action === 'paper') state.counters.agentPaperSignals += 1;
  return decision;
}

// Hasil dipisah per band skor [Kita]: alert gross (TP/SL/24jam,
// terpisah dari PnL) dan paper tertutup (WR/expectancy/PnL).
// Denominator = alert/order tersimpan (maks 300), bukan seluruh
// evaluasi; band 45-59 tidak pernah jadi paper definisi ini.
export function bandStats(state, cfg) {
  const bands = {};
  for (const band of ['45-59', '60-64', '65-74', '>=75']) {
    bands[band] = { band, alerts: 0, alertBerjalan: 0, alertTp: 0,
      alertSl: 0, alertSelesai: 0, alertTidakTerukur: 0,
      alertResolved: 0, alertExpectancyGrossPct: null,
      paperOpen: 0, paperQueued: 0, paperClosed: 0, paperWins: 0,
      paperWinRatePct: null, paperExpectancyPct: null,
      paperPnlSol: 0, _alertRets: [], _paperRets: [] };
  }
  for (const a of state.alerts) {
    const b = bands[a.agent?.band || scoreBand(a.score?.total)];
    if (!b) continue;
    b.alerts += 1;
    const o = a.outcome;
    if (!o || o.status === 'tidak_terukur'
      || (o.status === 'selesai_24h' && !o.checks)) b.alertTidakTerukur += 1;
    else if (o.status === 'berjalan') b.alertBerjalan += 1;
    else if (o.status === 'tp_dulu') { b.alertTp += 1; b._alertRets.push(cfg.ops.outcomeTpPct); }
    else if (o.status === 'sl_dulu') { b.alertSl += 1; b._alertRets.push(cfg.ops.outcomeSlPct); }
    else if (o.status === 'selesai_24h') {
      b.alertSelesai += 1;
      if (Number.isFinite(o.finalPct)) b._alertRets.push(o.finalPct);
    }
  }
  for (const x of state.paper.positions) {
    const b = bands[x.band || scoreBand(x.score)];
    if (b) b.paperOpen += 1;
  }
  for (const x of state.paper.queue) {
    const b = bands[x.alert?.agent?.band || scoreBand(x.alert?.score?.total)];
    if (b) b.paperQueued += 1;
  }
  for (const o of state.paper.orders) {
    const b = bands[o.band || scoreBand(o.score)];
    if (!b) continue;
    b.paperClosed += 1;
    if (o.pnlSol > 0) b.paperWins += 1;
    b.paperPnlSol += Number(o.pnlSol) || 0;
    if (Number.isFinite(Number(o.returnPct))) b._paperRets.push(Number(o.returnPct));
  }
  for (const b of Object.values(bands)) {
    b.alertResolved = b.alertTp + b.alertSl + b.alertSelesai;
    if (b._alertRets.length) {
      b.alertExpectancyGrossPct = b._alertRets.reduce((x, y) => x + y, 0) / b._alertRets.length;
    }
    if (b.paperClosed) b.paperWinRatePct = b.paperWins / b.paperClosed * 100;
    if (b._paperRets.length) {
      b.paperExpectancyPct = b._paperRets.reduce((x, y) => x + y, 0) / b._paperRets.length;
    }
    delete b._alertRets; delete b._paperRets;
  }
  return bands;
}

// Antrean paper prioritas skor [Kita]: alert kena cap/cash/quote
// gagal tidak hilang oleh cooldown alert; dicoba lagi tiap siklus
// urut skor tertinggi lalu alert tertua, kedaluwarsa
// queueExpiryMin dan maks queueMaxAttempts percobaan entry.
export function enqueuePaper(state, alert, cfg, now, reason) {
  // Agent deterministik: hanya sinyal paperEligible yang antre.
  // Alert 45-59 / tanpa konfirmasi hidup tidak masuk antrean.
  const eligible = alert.agent ? alert.agent.paperEligible
    : agentDecision({ score: alert.score, metrics: alert.metrics, cfg })
      .paperEligible;
  if (!eligible) {
    alert.paper = { status: 'alert_saja',
      reason: (alert.agent?.reasons || ['filter_paper7_tidak_lolos']).join(',') };
    return null;
  }
  if (state.paper.positions.some(x => x.mint === alert.mint)) return null;
  const existing = state.paper.queue.find(x => x.alert.mint === alert.mint);
  if (existing) {
    if ((alert.score?.total ?? 0) > (existing.alert.score?.total ?? 0)) existing.alert = alert;
    existing.reason = reason;
    sortPaperQueue(state);
    return existing;
  }
  const item = { alert, queuedAt: now, attempts: 0, nextRetryAt: now, reason };
  state.paper.queue.push(item);
  state.counters.paperQueued += 1;
  sortPaperQueue(state);
  while (state.paper.queue.length > cfg.paper.maxQueue) {
    const dropped = state.paper.queue.pop();
    dropped.alert.paper = { status: 'antre_dibuang', reason: 'antrean_penuh_skor_rendah' };
    state.counters.paperQueueDropped += 1;
  }
  return state.paper.queue.includes(item) ? item : null;
}
export function sortPaperQueue(state) {
  state.paper.queue.sort((a, b) =>
    ((b.alert.score?.total ?? 0) - (a.alert.score?.total ?? 0))
    || (a.queuedAt - b.queuedAt));
}
export function prunePaperQueue(state, cfg, now) {
  const before = state.paper.queue.length;
  state.paper.queue = state.paper.queue.filter(item => {
    const expired = now - item.queuedAt > cfg.paper.queueExpiryMin * 60_000
      || item.attempts >= cfg.paper.queueMaxAttempts;
    if (expired) {
      item.alert.paper = { status: 'antre_kedaluwarsa',
        reason: item.attempts >= cfg.paper.queueMaxAttempts
          ? 'percobaan_entry_habis' : 'antrean_kedaluwarsa' };
      state.counters.paperQueueExpired += 1;
    }
    return !expired;
  });
  return before - state.paper.queue.length;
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
    band: alert.agent?.band || scoreBand(alert.score?.total),
    agentReasons: alert.agent?.reasons || null,
    discoveryPriority: alert.metrics?.discoveryPriority ?? null,
    // Snapshot fitur entry untuk analisis menang/kalah; pencatatan
    // saja, tidak mengubah definisi/entry/sampel paper-7.
    entryFeatures: entryFeatures(alert),
    conviction: alert.conviction || null, openedAt: now,
    sizeSol, entryFeeSol, totalCostSol,
    tokenAmountRaw: String(entryQuote.outAmount),
    entryPriceUsd: alert.metrics?.priceUsd ?? null,
    entryMcapUsd: alert.metrics?.marketCapUsd ?? null,
    sellProbeProceedsSol: probeProceedsSol,
    lastProceedsSol: probeProceedsSol,
    lastNetProceedsSol: probeProceedsSol * (1 - cfg.paper.feePctPerSide / 100),
    lastReturnPct: null, lastQuoteAt: now, exitQuoteFailures: 0,
    nextExitQuoteAt: null, lastQuoteErrorAt: null,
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
  pos.exitQuoteFailures = 0;
  pos.nextExitQuoteAt = null;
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
  const staleAfterSec = cfg.paper.quoteStaleSec ?? cfg.paper.monitorSec * 3;
  const quoteAgesSec = positions.map(x => x.lastQuoteAt
    ? Math.max(0, Math.round((now - x.lastQuoteAt) / 1000)) : null);
  return {
    capitalSol: cfg.paper.capitalSol, cashSol: state.paper.cashSol,
    stalePositionCount: quoteAgesSec.filter(a => a == null || a > staleAfterSec).length,
    oldestQuoteAgeSec: quoteAgesSec.length
      ? Math.max(...quoteAgesSec.map(a => a ?? Number.MAX_SAFE_INTEGER)) : null,
    queueCount: state.paper.queue.length, maxPositions: cfg.paper.maxPositions,
    monitorSec: cfg.paper.monitorSec, quoteStaleSec: staleAfterSec,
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
