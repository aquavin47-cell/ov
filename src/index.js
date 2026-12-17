// Obicle Paper — menggantikan bot pullback yang berjalan atas perintah
// user 18 Des 2026. PAPER dipaksa, tanpa jalur live/wallet/signing.
// Screening trending GMGN rank 24h, saring sampah token/info+security,
// candle 15m GMGN, fill quote Jupiter. Backtest definisi ini negatif
// (expectancy -0,79%/trade): paper mengukur, BELUM SIAP LIVE.
// Versi state baru: sampel bot lama dibuang, mulai bersih dari nol.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, ROOT_DIR } from './config.js';
import { gmgnStatus, gmgnStats, fetchRank, fetchKline, fetchTokenInfo, fetchTokenSecurity } from './gmgn.js';
import { jupiterEnabled, jupiterStatus, jupiterQuote, entryWithSellProbe } from './jupiter.js';
import { evaluateSignal, evaluateSampah, rsiPeakExit, signalReason } from './play.js';
import {
  freshState, normalizeState, resetState, rollDay, countReject,
  openPosition, exitDecision, finalizePosition,
} from './paper.js';
import { startMiniApp, summaryText } from './miniapp.js';

const log = (...a) => console.log(`[obicle] ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);
const logErr = (...a) => console.error(`[obicle] ERROR ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);

export function statePath(cfg = CONFIG) { return join(ROOT_DIR, cfg.ops.stateFile); }
export function loadState(cfg = CONFIG) {
  try {
    if (existsSync(statePath(cfg))) return normalizeState(JSON.parse(readFileSync(statePath(cfg), 'utf8')), cfg);
  } catch (e) {
    try { renameSync(statePath(cfg), `${statePath(cfg)}.korup-${Date.now()}`); } catch {}
    logErr(`state tidak terbaca, mulai bersih (salinan korup disimpan): ${e.message}`);
  }
  return freshState(cfg);
}
let saveSeq = 0;
export function saveState(state, cfg = CONFIG) {
  const path = statePath(cfg);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${++saveSeq}`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}

let shortlist = [];
let lastRankAt = 0;
// Rotasi berbasis identitas mint terakhir yang dicoba, bukan indeks:
// daftar eligible menyusut saat kandidat terevaluasi, indeks lama bisa
// melompati kandidat yang belum tercek.
let rotationAfterMint = null;
// Cache hasil saring sampah per mint+slot sinyal: retry candle terlambat
// tidak membakar info+security lagi dan tidak menggandakan denominator
// sampah dicek/lolos untuk kandidat yang sama di slot yang sama.
const sampahCache = new Map();
let cycleRunning = false;
let positionRunning = false;
let exitCheckRunning = false;
// RESET Mini App ikut mengosongkan runtime (shortlist/rotasi/rank/cache).
export function resetRuntime() {
  shortlist = []; lastRankAt = 0; rotationAfterMint = null; sampahCache.clear();
}
export function runtimeInfo() {
  return { shortlist: shortlist.length, lastRankAt, rotationAfterMint, sampahCache: sampahCache.size };
}
export function setFeedError(state, msg, now = Date.now()) {
  state.feed.lastError = msg; state.feed.lastErrorAt = now;
}
export function clearFeedError(state, now = Date.now()) {
  state.feed.lastError = null; state.feed.lastSuccessAt = now;
}
// Catatan netral untuk kejadian yang ditangani bot (candle GMGN
// terlambat dicoba lagi, rank union sebagian, shortlist kosong):
// funnel tetap jalan, jadi tidak boleh tampil merah sebagai error.
export function setFeedNotice(state, msg, now = Date.now()) {
  state.feed.lastNotice = msg; state.feed.lastNoticeAt = now;
}
export function clearFeedNotice(state) {
  state.feed.lastNotice = null; state.feed.lastNoticeAt = null;
}
const systemic = (res) => res?.status == null || [401, 403, 429].includes(res.status);
const jamWib = (ts) => new Date(ts).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });

// Exit RSI puncak [Obicle]: dicek sekali per slot candle tertutup untuk
// tiap posisi terbuka, di jendela entry candle berikutnya (sama seperti
// backtest exit di open candle sesudah candle puncak). Quote gagal =
// exitPending, ditutup di quote sah berikutnya, bukan harga karangan.
export async function checkRsiExits(state, cfg = CONFIG, deps = {}) {
  // Kunci bersama pollPositions: quote/finalize posisi yang sama tidak
  // boleh jalan bersamaan dari siklus entry dan poll TP/SL.
  if (exitCheckRunning) return state;
  exitCheckRunning = true;
  try {
  const nowFn = deps.nowFn || (deps.now != null ? () => deps.now : Date.now);
  const fetchKlineFn = deps.fetchKline || fetchKline;
  const quoteFn = deps.jupiterQuote || jupiterQuote;
  const candleMs = cfg.play.candleMinutes * 60_000;
  const slotStart = Math.floor(nowFn() / candleMs) * candleMs;
  for (const pos of [...state.open]) {
    if (deps.shouldAbort?.()) break;
    if (pos.lastRsiCheckSlot === slotStart || pos.exitPending) continue;
    const res = await fetchKlineFn(pos.mint, cfg, nowFn(),
      { ...deps, klineCandles: cfg.discovery.klineChunkCandles, createdAt: pos.entry?.createdAt });
    const out = Array.isArray(res) ? { candles: res, requests: 1 } : (res || {});
    state.feed.klineRequests += out.requests || 0;
    if (out.requests) state.counters.klineChecked += 1;
    if (!out.candles?.length) {
      if (out.skipped !== 'backoff' && out.skipped !== 'gmgn_mati') {
        if (out.late || !out.error) {
          setFeedNotice(state, `kline exit RSI ${pos.symbol} belum memuat candle terbaru (data GMGN terlambat), dicoba lagi; bukan error bot`, nowFn());
        } else {
          state.counters.klineFailed = (state.counters.klineFailed || 0) + 1;
          setFeedError(state, `kline exit RSI ${pos.symbol} kosong/gagal: ${out.error}`, nowFn());
        }
      }
      continue; // belum tercek slot ini, coba siklus berikutnya dalam jendela
    }
    const peak = rsiPeakExit(out.candles, cfg, nowFn());
    if (peak.candleAt !== slotStart - candleMs) {
      // Candle tertutup terakhir bukan candle sinyal slot ini: data
      // terlambat. Jangan tandai tercek, puncak RSI bisa terlewat.
      setFeedNotice(state, `kline exit RSI ${pos.symbol} belum memuat candle sinyal (data GMGN terlambat), dicoba lagi; bukan error bot`, nowFn());
      continue;
    }
    pos.lastRsiCheckSlot = slotStart;
    pos.lastStochK = peak.k; pos.lastStochD = peak.d;
    if (!peak.peak) continue;
    const q = await quoteFn({
      mint: pos.mint, side: 'exit', tokenAmountRaw: pos.entryQuote.tokenAmountRaw,
      decimals: pos.entryQuote.decimals, cfg, env: deps.env, fetchImpl: deps.fetchImpl, now: nowFn(),
    });
    if (!q.ok) {
      if (!q.skipped) state.feed.jupiterFailed += 1;
      pos.exitPending = { reason: 'rsi_puncak', error: q.error || q.skipped || 'quote gagal', at: nowFn() };
      setFeedError(state, `quote exit RSI ${pos.symbol}: ${pos.exitPending.error}`, nowFn());
      continue;
    }
    state.feed.jupiterOk += 1;
    pos.peakMultiple = Math.max(pos.peakMultiple || 1, q.proceedsSol / pos.sizeSol);
    pos.lastMultiple = q.proceedsSol / pos.sizeSol;
    const rec = finalizePosition(state, pos, q.proceedsSol, 'rsi_puncak', nowFn(), cfg, q);
    if (rec) log(`TUTUP ${pos.symbol} rsi_puncak (K ${peak.prevK?.toFixed(1)}->${peak.k?.toFixed(1)}) net ${rec.netPct.toFixed(2)}% PnL ${rec.pnlSol.toFixed(4)} SOL`);
  }
  return state;
  } finally { exitCheckRunning = false; }
}

export async function runCycle(state, cfg = CONFIG, deps = {}) {
  const nowFn = deps.nowFn || (deps.now != null ? () => deps.now : Date.now);
  const now = nowFn();
  const fetchRankFn = deps.fetchRank || fetchRank;
  const fetchKlineFn = deps.fetchKline || fetchKline;
  const fetchInfoFn = deps.fetchTokenInfo || fetchTokenInfo;
  const fetchSecurityFn = deps.fetchTokenSecurity || fetchTokenSecurity;
  const entryFn = deps.entryWithSellProbe || entryWithSellProbe;
  rollDay(state, now);
  state.counters.cycles += 1;
  state.feed.lastCycleAt = now;
  const status = gmgnStatus(deps.env ?? process.env, deps);
  state.feed.gmgnEnabled = status.enabled;
  state.feed.gmgnReason = status.reason;
  // Jendela entry: 5 menit pertama candle berjalan [Kita]. Di luar
  // jendela kandidat SENGAJA tidak dicek (entry backtest di open candle
  // sesudah sinyal), tapi statusnya wajib terlihat di Mini App/log.
  const candleMs = cfg.play.candleMinutes * 60_000;
  const slotStart = Math.floor(now / candleMs) * candleMs;
  const intoMs = now - slotStart;
  const inWindow = intoMs <= cfg.discovery.maxEntryDelayMin * 60_000;
  state.feed.intoCandleMin = Math.round(intoMs / 6000) / 10;
  state.feed.nextEvalAt = inWindow ? slotStart : slotStart + candleMs;
  state.feed.status = inWindow
    ? `jendela entry candle ${jamWib(slotStart)} WIB (menit ke-${state.feed.intoCandleMin} dari maks ${cfg.discovery.maxEntryDelayMin})`
    : `menunggu candle berikutnya, evaluasi ${jamWib(slotStart + candleMs)} WIB (kandidat hanya dicek dalam ${cfg.discovery.maxEntryDelayMin} menit pertama candle)`;
  for (const [mint, until] of Object.entries(state.cooldownUntil)) {
    if (!(Number(until) > now)) delete state.cooldownUntil[mint];
  }
  for (const key of Object.keys(state.evaluatedKeys)) {
    const slotAt = Number(key.slice(key.lastIndexOf(':') + 1));
    if (Number.isFinite(slotAt) && slotAt < slotStart - candleMs) delete state.evaluatedKeys[key];
  }
  if (!status.enabled) { setFeedError(state, `GMGN mati: ${status.reason}`, now); return state; }
  const jup = deps.jupiterStatus || (deps.entryWithSellProbe
    ? { enabled: true, cooldownSec: 0 }
    : jupiterStatus(deps.env ?? process.env, now));
  state.feed.jupiterEnabled = jup.enabled;
  if (!jup.enabled || jup.cooldownSec > 0) {
    setFeedError(state, !jup.enabled
      ? 'Jupiter tanpa key: evaluasi dijeda supaya sinyal tidak terkonsumsi'
      : `Jupiter cooldown ${jup.cooldownSec}dtk: evaluasi dijeda supaya sinyal tidak terkonsumsi`, now);
    state.feed.status = state.feed.lastError;
    return state;
  }
  const rankNeeded = lastRankAt === 0
    || (inWindow && lastRankAt < slotStart)
    || (!shortlist.length && now - lastRankAt >= cfg.discovery.rankPollSec * 1000);
  if (rankNeeded) {
    const { candidates, meta } = await fetchRankFn(cfg, now, deps);
    state.feed.rankRequests += meta.requests || 0;
    state.counters.rankSeen += meta.seen || 0;
    if (meta.skipped && !candidates.length) {
      setFeedError(state, meta.error || `rank GMGN dilewati: ${meta.skipped}${meta.cooldownSec ? ` (cooldown ${meta.cooldownSec}dtk)` : ''}`, nowFn());
    } else if (meta.error && !candidates.length && !meta.queriesDone) {
      setFeedError(state, meta.error, nowFn()); logErr(`rank GMGN: ${meta.error}`);
    } else {
      if (deps.shouldAbort?.()) return state; // reset di tengah rank: jangan hidupkan runtime lama
      shortlist = candidates;
      lastRankAt = nowFn();
      state.counters.shortlisted = candidates.length;
      if (meta.error) {
        // Rank union sebagian tapi kandidat ada: funnel jalan, catatan
        // netral saja, bukan garis merah.
        setFeedNotice(state, `${meta.error}; memakai kandidat yang ada`, nowFn());
        log(`rank GMGN sebagian: ${meta.error}`);
      }
      log(`rank trending union ${meta.queriesDone ?? meta.queries ?? 1}/${meta.queries ?? 1} query: terlihat ${meta.seen} baris, unik ${meta.unique ?? candidates.length}, shortlist umur>1jam MC>$150k ${candidates.length}`);
    }
  }
  if (!inWindow) return state;
  // Exit RSI puncak dulu: membebaskan slot posisi sebelum entry baru.
  await checkRsiExits(state, cfg, deps);
  if (!shortlist.length) {
    if (!state.feed.lastError) {
      setFeedNotice(state, 'shortlist kosong (tidak ada token lolos umur>1jam MC>$150k), tidak ada kandidat dievaluasi; bukan error bot', nowFn());
    }
    return state;
  }
  const signalSlot = slotStart - candleMs;
  state.feed.lastEvalSlot = signalSlot;
  const eligible = shortlist.filter(cand =>
    !state.open.some(p => p.mint === cand.mint)
    && (state.cooldownUntil[cand.mint] || 0) <= now
    && !state.evaluatedKeys[`${cand.mint}:${signalSlot}`]);
  const cap = Math.min(cfg.discovery.checksPerCycle, eligible.length);
  let startIdx = 0;
  if (rotationAfterMint) {
    const at = eligible.findIndex(c => c.mint === rotationAfterMint);
    if (at >= 0) startIdx = (at + 1) % eligible.length;
  }
  const batch = [];
  for (let k = 0; k < cap; k++) batch.push(eligible[(startIdx + k) % eligible.length]);
  let checkedNow = 0, evaluatedNow = 0, attempted = 0;
  const errorAtCycleStart = state.feed.lastError;
  const noticeAtCycleStart = state.feed.lastNotice;
  // Cache sampah hanya slot berjalan; slot lama dibuang.
  for (const key of sampahCache.keys()) {
    if (Number(key.slice(key.lastIndexOf(':') + 1)) < signalSlot) sampahCache.delete(key);
  }
  for (const cand of batch) {
    if (deps.shouldAbort?.()) { log('siklus dibatalkan (reset): sisa batch tidak dievaluasi'); break; }
    if (nowFn() - slotStart > cfg.discovery.maxEntryDelayMin * 60_000) {
      log(`jendela entry habis di tengah batch: ${batch.length - attempted} kandidat tidak tercek slot ini`);
      break;
    }
    attempted += 1;
    const prevRotationAfterMint = rotationAfterMint;
    rotationAfterMint = cand.mint;
    // 1) Saring sampah [User] sebelum bakar kline. Hasil slot yang sama
    // di-cache: retry candle terlambat tidak mengulang info+security
    // dan tidak menggandakan denominator sampah.
    const key = `${cand.mint}:${signalSlot}`;
    let sampah = sampahCache.get(key);
    if (!sampah) {
      const infoRes = await fetchInfoFn(cand.mint, cfg, nowFn(), deps);
      state.feed.infoRequests = (state.feed.infoRequests || 0) + (infoRes.requests || 0);
      if (infoRes.skipped === 'backoff' || infoRes.skipped === 'gmgn_mati') {
        attempted -= 1; rotationAfterMint = prevRotationAfterMint;
        log(`info dilewati ${infoRes.skipped}${infoRes.cooldownSec ? ` cooldown ${infoRes.cooldownSec}dtk` : ''}: batch berhenti, kandidat belum tercek slot ini`);
        break;
      }
      if (!infoRes.data) {
        setFeedError(state, `info ${cand.symbol} gagal: ${infoRes.error || 'data kosong'}`, nowFn());
        if (systemic(infoRes)) { log('info gagal sistemik (auth/429/jaringan): batch berhenti'); break; }
        continue;
      }
      const secRes = await fetchSecurityFn(cand.mint, cfg, nowFn(), deps);
      state.feed.securityRequests = (state.feed.securityRequests || 0) + (secRes.requests || 0);
      if (secRes.skipped === 'backoff' || secRes.skipped === 'gmgn_mati') {
        attempted -= 1; rotationAfterMint = prevRotationAfterMint;
        log(`security dilewati ${secRes.skipped}${secRes.cooldownSec ? ` cooldown ${secRes.cooldownSec}dtk` : ''}: batch berhenti, kandidat belum tercek slot ini`);
        break;
      }
      if (!secRes.data) {
        setFeedError(state, `security ${cand.symbol} gagal: ${secRes.error || 'data kosong'}`, nowFn());
        if (systemic(secRes)) { log('security gagal sistemik (auth/429/jaringan): batch berhenti'); break; }
        continue;
      }
      if (deps.shouldAbort?.()) return state; // reset di tengah info/security
      state.counters.sampahChecked = (state.counters.sampahChecked || 0) + 1;
      sampah = evaluateSampah(infoRes.data, secRes.data, cfg);
      sampahCache.set(key, sampah);
      if (!sampah.ok) {
        state.evaluatedKeys[key] = nowFn();
        state.counters.evaluated += 1; evaluatedNow += 1;
        countReject(state, sampah.reasons);
        state.signals.push({
          at: nowFn(), mint: cand.mint, symbol: cand.symbol, opened: false,
          reasons: sampah.reasons, metrics: { ...sampah.metrics, signalCandleAt: signalSlot },
        });
        trimSignals(state, cfg);
        continue;
      }
      state.counters.sampahPassed = (state.counters.sampahPassed || 0) + 1;
    }

    // 2) Candle play: uptrend kuat + dekat EMA + StochRSI bottoming.
    const raw = await fetchKlineFn(cand.mint, cfg, nowFn(), { ...deps, createdAt: cand.createdAt });
    const res = Array.isArray(raw) ? { candles: raw, requests: 1, error: null } : (raw || { candles: null, requests: 0, error: 'kline tidak ada hasil' });
    state.feed.klineRequests += res.requests || 0;
    if (res.requests) { state.counters.klineChecked += 1; checkedNow += 1; }
    if (!res.candles || !res.candles.length) {
      if (res.skipped === 'backoff' || res.skipped === 'gmgn_mati') {
        attempted -= 1; rotationAfterMint = prevRotationAfterMint;
        state.counters.klineSkipped = (state.counters.klineSkipped || 0) + 1;
        log(`kline dilewati ${res.skipped}${res.cooldownSec ? ` cooldown ${res.cooldownSec}dtk` : ''}: batch berhenti, kandidat belum tercek slot ini`);
        break;
      }
      if (res.late || !res.error) {
        setFeedNotice(state, `kline ${cand.symbol} belum memuat candle entry (data GMGN terlambat), dicoba lagi; bukan error bot`, nowFn());
        continue;
      }
      state.counters.klineFailed = (state.counters.klineFailed || 0) + 1;
      setFeedError(state, `kline kosong/gagal ${cand.symbol}: ${res.error}${res.cooldownSec ? ` (cooldown ${res.cooldownSec}dtk)` : ''}`, nowFn());
      if (systemic(res)) { log('kline gagal sistemik (auth/429/jaringan): batch berhenti'); break; }
      continue;
    }
    if (deps.shouldAbort?.()) return state; // reset di tengah kline
    const evalNow = nowFn();
    const result = evaluateSignal(res.candles, {
      createdAt: cand.createdAt, mcScale: cand.mcScale, now: evalNow, sampahMetrics: sampah.metrics,
    }, cfg);
    if (result.reasons.includes('candle_entry_tidak_ada') || result.reasons.includes('candle_sinyal_tidak_ada')) {
      const which = result.reasons.includes('candle_entry_tidak_ada') ? 'entry' : 'sinyal';
      setFeedNotice(state, `kline ${cand.symbol} belum memuat candle ${which} (data GMGN terlambat), dicoba lagi; bukan error bot`, evalNow);
      continue;
    }
    if (state.evaluatedKeys[key]) continue;
    state.evaluatedKeys[key] = evalNow;
    const keys = Object.keys(state.evaluatedKeys);
    if (keys.length > cfg.ops.maxEvaluatedKeys) {
      for (const k of keys.slice(0, keys.length - cfg.ops.maxEvaluatedKeys)) delete state.evaluatedKeys[k];
    }
    state.counters.evaluated += 1; evaluatedNow += 1;
    const signal = {
      at: evalNow, mint: cand.mint, symbol: cand.symbol, opened: false,
      reasons: result.reasons, metrics: result.metrics,
    };
    if (!result.ok) {
      countReject(state, result.reasons);
      state.signals.push(signal);
    } else {
      state.counters.triggerPassed += 1;
      log(`trigger lolos ${cand.symbol} ${cand.mint} · ${signalReason(result.metrics, cfg)}`);
      if (state.open.length >= cfg.trade.maxOpenPositions) {
        state.counters.capBlocked += 1;
        signal.reasons = ['cap_posisi_penuh'];
        countReject(state, signal.reasons);
        state.signals.push(signal);
      } else if (nowFn() - slotStart > cfg.discovery.maxEntryDelayMin * 60_000) {
        signal.reasons = ['entry_terlambat_quote'];
        countReject(state, signal.reasons);
        state.signals.push(signal);
      } else {
        const entry = await entryFn({ mint: cand.mint, cfg, env: deps.env, fetchImpl: deps.fetchImpl, now: nowFn() });
        if (deps.shouldAbort?.()) return state; // reset di tengah quote entry
        const fillNow = nowFn();
        if (!entry.ok) {
          if (!entry.entry?.skipped && !entry.probe?.skipped) state.feed.jupiterFailed += 1;
          signal.reasons = [`quote_${entry.stage}_gagal`];
          countReject(state, signal.reasons);
          setFeedError(state, entry.entry?.error || entry.entry?.skipped || entry.probe?.error || entry.probe?.skipped || signal.reasons[0], fillNow);
          logErr(`entry ${cand.symbol} gagal: ${signal.reasons[0]} ${state.feed.lastError}`);
          state.signals.push(signal);
        } else if (fillNow - slotStart > cfg.discovery.maxEntryDelayMin * 60_000) {
          signal.reasons = ['entry_terlambat_quote'];
          countReject(state, signal.reasons);
          state.signals.push(signal);
        } else {
          state.feed.jupiterOk += 1;
          result.metrics.entryFillDelayMin = (fillNow - slotStart) / 60_000;
          const pos = openPosition(state, {
            candidate: cand, metrics: result.metrics,
            entryQuote: entry.entry, roundtripLossPct: entry.roundtripLossPct, now: fillNow,
          }, cfg);
          if (pos) {
            signal.opened = true; signal.reasons = [];
            log(`DIBUKA paper ${cand.symbol} size ${cfg.trade.sizeSolPerTrade} SOL · entry delay ${result.metrics.entryDelayMin?.toFixed(1)} mnt`);
          } else {
            signal.reasons = ['saldo_paper_tidak_cukup'];
            countReject(state, signal.reasons);
          }
          state.signals.push(signal);
        }
      }
    }
    trimSignals(state, cfg);
  }
  if (evaluatedNow > 0 && state.feed.lastError === errorAtCycleStart) clearFeedError(state, nowFn());
  // Catatan lama yang sudah terlewati funnel sehat dibersihkan; catatan
  // baru siklus ini tetap terlihat sebagai catatan netral.
  if (evaluatedNow > 0 && state.feed.lastNotice === noticeAtCycleStart) clearFeedNotice(state);
  const sisa = shortlist.filter(cand => !state.evaluatedKeys[`${cand.mint}:${signalSlot}`]
    && !state.open.some(p => p.mint === cand.mint) && (state.cooldownUntil[cand.mint] || 0) <= now).length;
  log(`evaluasi candle ${jamWib(slotStart)} WIB: shortlist ${shortlist.length}, kline dicek ${checkedNow}, dievaluasi ${evaluatedNow}, sisa belum dievaluasi ${sisa}`);
  return state;
}
function trimSignals(state, cfg) {
  if (state.signals.length > cfg.ops.maxStoredSignals) {
    state.signals = state.signals.slice(-cfg.ops.maxStoredSignals);
  }
}

export async function pollPositions(state, cfg = CONFIG, deps = {}) {
  if (exitCheckRunning) return state; // RSI exit siklus sedang jalan
  exitCheckRunning = true;
  try {
  const nowFn = deps.nowFn || (deps.now != null ? () => deps.now : Date.now);
  const quoteFn = deps.jupiterQuote || jupiterQuote;
  for (const pos of [...state.open]) {
    if (deps.shouldAbort?.()) break;
    const now = nowFn();
    const q = await quoteFn({
      mint: pos.mint, side: 'exit', tokenAmountRaw: pos.entryQuote.tokenAmountRaw,
      decimals: pos.entryQuote.decimals, cfg, env: deps.env, fetchImpl: deps.fetchImpl, now,
    });
    if (!q.ok) {
      if (!q.skipped) state.feed.jupiterFailed += 1;
      const timeDue = (now - pos.openedAt) / 3_600_000 >= cfg.exit.timeStopHours;
      if (pos.exitPending || timeDue) {
        pos.exitPending = { reason: pos.exitPending?.reason || 'time_stop', error: q.error || q.skipped || 'quote gagal', at: now };
      }
      setFeedError(state, `quote posisi ${pos.symbol}: ${q.error || q.skipped}`, nowFn());
      continue;
    }
    state.feed.jupiterOk += 1;
    clearFeedError(state, nowFn());
    const multiple = q.proceedsSol / pos.sizeSol;
    pos.lastMultipleAt = nowFn();
    const reason = pos.exitPending?.reason || exitDecision(pos, multiple, nowFn(), cfg);
    if (reason) {
      const rec = finalizePosition(state, pos, q.proceedsSol, reason, nowFn(), cfg, q);
      if (rec) log(`TUTUP ${pos.symbol} ${reason} net ${rec.netPct.toFixed(2)}% PnL ${rec.pnlSol.toFixed(4)} SOL`);
    }
  }
  return state;
  } finally { exitCheckRunning = false; }
}

// Demo sintetis: seri naik kuat lalu dip kecil memenuhi play persis
// (alignment, slope, return24, dekat EMA25, StochRSI bottoming),
// posisi dibuka dan ditutup TP di memori. Tanpa jaringan/state file.
export function demoCandles(cfg = CONFIG) {
  const candleMs = cfg.play.candleMinutes * 60_000;
  const n = 301; // 300 candle s.d. sinyal (i=299) + candle entry
  const t0 = Math.floor(Date.now() / candleMs) * candleMs - (n - 1) * candleMs;
  const closes = [100];
  for (let i = 1; i < 300; i++) {
    if (i < 285) closes.push(closes[i - 1] * 1.005);
    else if (i < 299) closes.push(closes[i - 1] * 0.998);
    else closes.push(closes[i - 1] * 1.01);
  }
  const candles = closes.map((c, i) => ({
    t: t0 + i * candleMs,
    o: i === 0 ? c : closes[i - 1], h: c * 1.001, l: c * 0.999, c, v: 1000,
  }));
  candles.push({
    t: t0 + 300 * candleMs, o: closes[299] * 1.001,
    h: closes[299] * 1.01, l: closes[299] * 0.999, c: closes[299] * 1.005, v: 1000,
  });
  const now = candles[300].t + 60_000;
  return {
    candles, now,
    createdAt: candles[299].t - 72 * 3_600_000,
    mcScale: 300_000 / closes[299],
  };
}
export function demoSampah() {
  return evaluateSampah(
    { devPct: 0, bundlerPct: 3, top10Pct: 10, holderCount: 500, totalFeeSol: 20, sniperPct: 1, insiderPct: null },
    { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1, top10Pct: 10 },
    CONFIG,
  );
}
export function runDemo(cfg = CONFIG) {
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const sampah = demoSampah();
  const result = evaluateSignal(candles, { createdAt, mcScale, now, sampahMetrics: sampah.metrics }, cfg);
  const state = freshState(cfg, now);
  state.counters.sampahChecked = 1;
  state.counters.sampahPassed = sampah.ok ? 1 : 0;
  state.counters.evaluated = 1;
  let closed = null;
  if (result.ok && sampah.ok) {
    state.counters.triggerPassed = 1;
    const pos = openPosition(state, {
      candidate: { mint: 'DemoMint1111111111111111111111111111111111', symbol: 'DEMO' },
      metrics: result.metrics,
      entryQuote: { tokenAmount: 1000, tokenAmountRaw: '1000000000', impliedSolPerToken: 0.00005, router: 'demo', priceImpactPct: 0.1, decimals: 6 },
      roundtripLossPct: 0.4, now,
    }, cfg);
    const reason = exitDecision(pos, 1.31, now + 3_600_000, cfg);
    closed = finalizePosition(state, pos, cfg.trade.sizeSolPerTrade * 1.31, reason, now + 3_600_000, cfg,
      { priceImpactPct: 0.1 });
  }
  return { result, sampah, closed, state };
}

export function isMainModule(env = process.env, argv = process.argv) {
  // Di bawah pm2 fork argv[1] menunjuk wrapper pm2, bukan file ini;
  // pm_id disetel pm2. Import dari test bukan main.
  if (env.pm_id != null && env.pm_id !== '') return true;
  try { return argv[1] && fileURLToPath(import.meta.url) === argv[1]; } catch { return false; }
}

async function main() {
  const cfg = CONFIG;
  if (process.argv.includes('--demo')) {
    const { result, sampah, closed, state } = runDemo(cfg);
    console.log('[DEMO] mulai — state terpisah di memori, tidak menulis state file');
    console.log('[DEMO]', JSON.stringify({ sampahOk: sampah.ok, ok: result.ok, reasons: result.reasons, metrics: result.metrics }, null, 1));
    console.log('[DEMO] tutup:', closed ? `${closed.exitReason} net ${closed.netPct.toFixed(2)}%` : 'tidak dibuka');
    console.log(summaryText(state, cfg).split('\n').map(l => `[DEMO] ${l}`).join('\n'));
    console.log('[DEMO] selesai');
    if (!result.ok || !closed) process.exitCode = 1;
    return;
  }
  if (process.argv.includes('--smoke')) {
    const g = gmgnStatus();
    console.log(`[obicle] smoke: GMGN ${g.enabled ? 'aktif' : 'mati (' + g.reason + ')'} · Jupiter ${jupiterEnabled() ? 'key ada' : 'tanpa key'} · Mini App port ${cfg.ops.miniappPort}`);
    console.log('[obicle] smoke selesai tanpa membuka posisi');
    return;
  }
  let state = loadState(cfg);
  const g = gmgnStatus();
  log(`startup pid=${process.pid} argv1=${process.argv[1]} pm_id=${process.env.pm_id ?? '-'} node=${process.version}`);
  log(`PAPER dipaksa, tanpa jalur live. Play Obicle: trending umur>${cfg.play.minAgeHours}jam MC>$${cfg.play.minMarketCapUsd / 1000}k, saring sampah dev<=${cfg.sampah.maxDevPct}% bundler<=${cfg.sampah.maxBundlerPct}% top10<=${cfg.sampah.maxTop10Pct}% holders>=${cfg.sampah.minHolders}, uptrend kuat EMA${cfg.play.ema1Short}/${cfg.play.ema1Long} EMA${cfg.play.ema2Short}/${cfg.play.ema2Long}, entry dekat EMA${cfg.play.ema1Short} + StochRSI default bottoming, size ${cfg.trade.sizeSolPerTrade} SOL maks ${cfg.trade.maxOpenPositions}, TP +${cfg.exit.takeProfitPct}% SL ${cfg.exit.stopLossPct}% RSI puncak time-stop ${cfg.exit.timeStopHours}jam. Backtest negatif -0,79%/trade: BELUM SIAP LIVE`);
  log(`discovery [Kita]: rank trending union ${cfg.discovery.rankQueries?.length || 1} query limit ${cfg.discovery.rankLimit}/query, shortlist maks ${cfg.discovery.shortlistMax}, periksa maks ${cfg.discovery.checksPerCycle} kandidat/jendela (info+security+${Math.ceil(cfg.discovery.klineCandles / cfg.discovery.klineChunkCandles)} chunk kline maks ${cfg.discovery.klineChunkCandles} candle/request), pacing GMGN ${cfg.discovery.gmgnPacingMs}ms, siklus ${cfg.discovery.cycleSec}dtk; versi state obicle-paper-2 (bundler maks 30% [User] + pagination kline 100 candle/request; sampel versi lama dibuang, restart bersih)`);
  log(`GMGN ${g.enabled ? 'aktif' : 'MATI (' + g.reason + ')'} · Jupiter ${jupiterEnabled() ? 'key ada' : 'TANPA KEY (posisi tidak dibuka)'}`);
  log(`state ${statePath(cfg)}: dievaluasi ${state.counters.evaluated} · dibuka ${state.counters.opened} · tertutup ${state.closed.length} · posisi terbuka ${state.open.length}`);
  let generation = 0;
  startMiniApp(() => state, () => {
    generation += 1;
    state = resetState(cfg); resetRuntime(); saveState(state, cfg);
    log('RESET data Mini App: sampel mulai bersih dari nol');
  }, cfg, log);
  const tick = async () => {
    if (cycleRunning) return;
    cycleRunning = true;
    const gen = generation, stateRef = state;
    try {
      await runCycle(stateRef, cfg, { shouldAbort: () => gen !== generation });
      if (gen === generation) saveState(stateRef, cfg);
    } catch (e) {
      logErr(`siklus: ${e.message}`);
      if (gen === generation) setFeedError(stateRef, e.message);
    } finally { cycleRunning = false; }
  };
  const posTick = async () => {
    if (positionRunning || !state.open.length) return;
    positionRunning = true;
    const gen = generation, stateRef = state;
    try {
      await pollPositions(stateRef, cfg, { shouldAbort: () => gen !== generation });
      if (gen === generation) saveState(stateRef, cfg);
    } catch (e) { logErr(`poll posisi: ${e.message}`); }
    finally { positionRunning = false; }
  };
  await tick();
  setInterval(tick, cfg.discovery.cycleSec * 1000);
  setInterval(posTick, cfg.exit.positionPollSec * 1000);
  setInterval(() => {
    const gs = gmgnStats();
    log(`heartbeat: ${state.feed.status || '-'} · siklus ${state.counters.cycles} · shortlist ${shortlist.length} · sampah dicek ${state.counters.sampahChecked || 0} lolos ${state.counters.sampahPassed || 0} · dievaluasi ${state.counters.evaluated} · trigger lolos ${state.counters.triggerPassed} · dibuka ${state.counters.opened} · posisi ${state.open.length} · tertutup ${state.closed.length} · GMGN rank ${gs.rankRequests} info ${gs.infoRequests || 0} security ${gs.securityRequests || 0} kline ${gs.klineRequests}${gs.cooldownRemainingSec ? ` cooldown ${gs.cooldownRemainingSec}dtk` : ''}${state.feed.lastError ? ` · error terakhir ${state.feed.lastError}` : ''}${state.feed.lastNotice ? ` · catatan ${state.feed.lastNotice}` : ''}`);
  }, cfg.ops.heartbeatSec * 1000);
}
process.on('unhandledRejection', (e) => logErr(`unhandledRejection: ${e?.message || e}`));
if (isMainModule()) {
  main().catch((e) => { logErr(`fatal: ${e.stack || e.message}`); process.exit(1); });
}
