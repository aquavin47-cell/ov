// Pullback Volume Moderat Paper — menggantikan Obicle atas perintah
// user 22 Des 2026. PAPER dipaksa, tanpa jalur live/wallet/signing.
// Discovery GMGN rank, candle 15m GMGN (maks 100/request, target 100
// = 96 riwayat + sinyal + entry + margin), fill quote Jupiter.
// Expectancy definisi bot +0,54%/trade (bukan +6,28%): kandidat
// paper, BELUM SIAP LIVE. State pullback-volmoderat-4: sampel bersih.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, ROOT_DIR } from './config.js';
import { gmgnStatus, gmgnStats, fetchRank, fetchKline, restoreGmgnCooldown } from './gmgn.js';
import { jupiterEnabled, jupiterStatus, jupiterQuote, entryWithSellProbe } from './jupiter.js';
import { evaluateSignal, isBaseSignal, signalReason } from './play.js';
import {
  freshState, normalizeState, resetState, rollDay, countReject,
  openPosition, exitDecision, finalizePosition,
} from './paper.js';
import { startMiniApp, summaryText } from './miniapp.js';

const log = (...a) => console.log(`[volmoderat] ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);
const logErr = (...a) => console.error(`[volmoderat] ERROR ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);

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
let rotationAfterMint = null;
let cycleRunning = false;
let positionRunning = false;
// RESET Mini App harus ikut mengosongkan runtime (shortlist/rotasi/rank),
// kalau tidak kandidat lama bisa dievaluasi ulang di slot yang sama.
export function resetRuntime() { shortlist = []; lastRankAt = 0; rotationAfterMint = null; }
export function runtimeInfo() { return { shortlist: shortlist.length, lastRankAt, rotationAfterMint }; }
export function setFeedError(state, msg, now = Date.now()) {
  state.feed.lastError = msg; state.feed.lastErrorAt = now;
}
export function clearFeedError(state, now = Date.now()) {
  state.feed.lastError = null; state.feed.lastSuccessAt = now;
}
// Catatan netral kejadian yang ditangani bot (candle terlambat, rank
// union sebagian, shortlist kosong): funnel jalan, bukan error merah.
export function setFeedNotice(state, msg, now = Date.now()) {
  state.feed.lastNotice = msg; state.feed.lastNoticeAt = now;
}
export function clearFeedNotice(state) {
  state.feed.lastNotice = null; state.feed.lastNoticeAt = null;
}
const systemic = (res) => res?.status == null || [401, 403, 429].includes(res.status);
const jamWib = (ts) => new Date(ts).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });

export async function runCycle(state, cfg = CONFIG, deps = {}) {
  const nowFn = deps.nowFn || (deps.now != null ? () => deps.now : Date.now);
  const now = nowFn();
  const fetchRankFn = deps.fetchRank || fetchRank;
  const fetchKlineFn = deps.fetchKline || fetchKline;
  const entryFn = deps.entryWithSellProbe || entryWithSellProbe;
  rollDay(state, now);
  state.counters.cycles += 1;
  state.feed.lastCycleAt = now;
  const status = gmgnStatus(deps.env ?? process.env, deps);
  // Cooldown/ban GMGN persisten di state v4 yang sama: restart/deploy
  // tidak boleh request lagi sebelum reset/cooldown yang sudah diketahui.
  if (!deps.fetchRank && !deps.fetchKline) {
    restoreGmgnCooldown(state.feed.gmgnCooldownUntil, state.feed.gmgnCooldownReason, now);
  }
  state.feed.gmgnEnabled = status.enabled;
  state.feed.gmgnReason = status.reason;
  // Jendela entry: 5 menit pertama candle berjalan [Kita]. Di luar
  // jendela kline SENGAJA tidak dicek (entry backtest di open candle
  // sesudah sinyal), tapi statusnya wajib terlihat di Mini App/log
  // supaya "kline dicek 0" tidak terbaca sebagai bot macet.
  const candleMs = cfg.play.candleMinutes * 60_000;
  const slotStart = Math.floor(now / candleMs) * candleMs;
  const intoMs = now - slotStart;
  const inWindow = intoMs <= cfg.discovery.maxEntryDelayMin * 60_000;
  state.feed.intoCandleMin = Math.round(intoMs / 6000) / 10;
  state.feed.nextEvalAt = inWindow ? slotStart : slotStart + candleMs;
  state.feed.status = inWindow
    ? `jendela entry candle ${jamWib(slotStart)} WIB (menit ke-${state.feed.intoCandleMin} dari maks ${cfg.discovery.maxEntryDelayMin})`
    : `menunggu candle berikutnya, evaluasi ${jamWib(slotStart + candleMs)} WIB (kline hanya dicek dalam ${cfg.discovery.maxEntryDelayMin} menit pertama candle)`;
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
  // Rank HANYA di jendela entry, sekali per candle 15 menit (maks
  // 6 query/15 menit = 24/jam). Startup di luar jendela tidak boleh
  // membakar rank/kena ban sebelum evaluasi dimulai (22 Des 10.57).
  // Rank gagal total tidak memajukan lastRankAt: dicoba lagi siklus
  // berikutnya DALAM jendela yang sama, tetapi cooldown GMGN menahan
  // semua request selama ban/reset.
  const rankNeeded = inWindow && lastRankAt < slotStart;
  if (rankNeeded) {
    const { candidates, meta } = await fetchRankFn(cfg, now, deps);
    if (meta.cooldownUntil > nowFn()) {
      state.feed.gmgnCooldownUntil = meta.cooldownUntil;
      state.feed.gmgnCooldownReason = meta.cooldownReason || null;
    }
    state.feed.rankRequests += meta.requests || 0;
    state.counters.rankSeen += meta.seen || 0;
    if (meta.skipped && !candidates.length) {
      // Cooldown/ban yang ditangani = catatan netral, bukan error
      // merah. Request memang sengaja dijeda sampai reset/cooldown.
      setFeedNotice(state, `GMGN cooldown ${meta.cooldownReason || meta.skipped} ${meta.cooldownSec || 0}dtk: request dijeda, bukan error bot`, nowFn());
      log(`rank GMGN dijeda cooldown ${meta.cooldownSec || 0}dtk (${meta.cooldownReason || meta.skipped})`);
    }
    else if (meta.error && !candidates.length && !meta.queriesDone) {
      if (meta.cooldownSec > 0) {
        setFeedNotice(state, `GMGN cooldown ${meta.cooldownReason || '429'} ${meta.cooldownSec}dtk: request dijeda, bukan error bot`, nowFn());
        log(`rank GMGN cooldown: ${meta.error}`);
      } else { setFeedError(state, meta.error, nowFn()); logErr(`rank GMGN: ${meta.error}`); }
    }
    else {
      // Union sebagian (query terakhir 429/cooldown) tetap dipakai:
      // kandidat yang sudah terkumpul lebih baik daripada shortlist
      // basi, dan errornya tetap terlihat di Mini App/log.
      shortlist = candidates;
      lastRankAt = nowFn();
      state.counters.shortlisted = candidates.length;
      if (meta.error) { setFeedNotice(state, `rank union sebagian: ${meta.error}; kandidat terkumpul tetap dipakai, bukan error bot`, nowFn()); log(`rank GMGN sebagian: ${meta.error}`); }
      log(`rank union ${meta.queriesDone ?? meta.queries ?? 1}/${meta.queries ?? 1} query: terlihat ${meta.seen} baris, unik ${meta.unique ?? candidates.length}, shortlist ${candidates.length}`);
    }
  }
  if (!inWindow) return state;
  if (!shortlist.length) { setFeedNotice(state, 'shortlist kosong slot ini, tidak ada kandidat dievaluasi; bukan error bot', nowFn()); return state; }
  const signalSlot = slotStart - candleMs;
  state.feed.lastEvalSlot = signalSlot;
  // Yang sudah dievaluasi untuk slot sinyal ini tidak dicek ulang
  // (hemat kline, denominator tidak dobel); yang gagal kline/entry
  // candle belum ada dicoba lagi siklus berikutnya dalam jendela.
  const eligible = shortlist.filter(cand =>
    !state.open.some(p => p.mint === cand.mint)
    && (state.cooldownUntil[cand.mint] || 0) <= now
    && !state.evaluatedKeys[`${cand.mint}:${signalSlot}`]);
  const cap = Math.min(cfg.discovery.klineChecksPerCycle, eligible.length);
  // Rotasi berbasis identitas mint: eligible menyusut saat kandidat
  // terevaluasi, indeks lama bisa melompati yang belum tercek.
  let rotationStart = 0;
  if (rotationAfterMint) {
    const at = eligible.findIndex(c => c.mint === rotationAfterMint);
    if (at >= 0) rotationStart = (at + 1) % eligible.length;
  }
  const batch = [];
  for (let k = 0; k < cap; k++) batch.push(eligible[(rotationStart + k) % eligible.length]);
  let checkedNow = 0, evaluatedNow = 0, attempted = 0;
  const errorAtCycleStart = state.feed.lastError;
  const noticeAtCycleStart = state.feed.lastNotice;
  for (let batchIdx = 0; batchIdx < batch.length; batchIdx++) {
    const cand = batch[batchIdx];
    if (deps.shouldAbort?.()) { log('siklus dibatalkan (reset): sisa batch tidak dievaluasi'); break; }
    attempted += 1;
    const prevRotationAfterMint = rotationAfterMint;
    rotationAfterMint = cand.mint;
    const curNow = nowFn();
    if (curNow - slotStart > cfg.discovery.maxEntryDelayMin * 60_000) {
      attempted -= 1;
      log(`jendela entry habis di tengah batch: ${batch.length - checkedNow} kandidat tidak tercek slot ini`);
      break;
    }
    const raw = await fetchKlineFn(cand.mint, cfg, curNow, { ...deps, createdAt: cand.createdAt });
    const res = Array.isArray(raw) ? { candles: raw, requests: 1, error: null } : (raw || { candles: null, requests: 0, error: 'kline tidak ada hasil' });
    if (res.cooldownUntil > nowFn()) {
      state.feed.gmgnCooldownUntil = res.cooldownUntil;
      state.feed.gmgnCooldownReason = res.cooldownReason || null;
    }
    state.feed.klineRequests += res.requests || 0;
    if (res.requests) { state.counters.klineChecked += 1; checkedNow += 1; }
    if (!res.candles || !res.candles.length) {
      if (res.skipped === 'backoff' || res.skipped === 'gmgn_mati') {
        // Dilewati cooldown: BUKAN kegagalan kline per token dan
        // tidak boleh menimpa error akar (429/auth) di lastError.
        // Berhenti batch: sisa kandidat pasti dilewati juga; mereka
        // dicoba lagi siklus berikutnya dalam jendela entry.
        attempted -= 1; rotationAfterMint = prevRotationAfterMint;
        const skippedNow = batch.length - batchIdx;
        state.counters.klineSkipped = (state.counters.klineSkipped || 0) + skippedNow;
        setFeedNotice(state, `GMGN cooldown ${res.cooldownReason || res.skipped} ${res.cooldownSec || 0}dtk: ${skippedNow} kandidat dilewati slot ini, request dijeda; bukan error bot`, nowFn());
        log(`kline dilewati ${res.skipped}${res.cooldownSec ? ` cooldown ${res.cooldownSec}dtk` : ''}: batch berhenti, ${skippedNow} kandidat belum tercek slot ini`);
        break;
      }
      state.counters.klineFailed = (state.counters.klineFailed || 0) + 1;
      if (res.status === 429 && res.cooldownSec > 0) {
        setFeedNotice(state, `GMGN cooldown ${res.cooldownReason || '429'} ${res.cooldownSec}dtk: request dijeda, bukan error bot`, nowFn());
      } else {
        setFeedError(state, `kline kosong/gagal ${cand.symbol}${res.error ? `: ${res.error}` : ''}${res.cooldownSec ? ` (cooldown ${res.cooldownSec}dtk)` : ''}`, nowFn());
      }
      if (systemic(res)) { log('kline gagal sistemik (auth/429/jaringan): batch berhenti, sisa dicoba siklus berikutnya'); break; }
      continue;
    }
    const evalNow = nowFn();
    const result = evaluateSignal(res.candles, { createdAt: cand.createdAt, mcScale: cand.mcScale, now: evalNow }, cfg);
    // Data GMGN terlambat (candle entry/sinyal belum muncul): jangan
    // dihitung denominator/tolak, coba lagi siklus berikutnya.
    if (result.reasons.includes('candle_entry_tidak_ada') || result.reasons.includes('candle_sinyal_tidak_ada')) {
      setFeedNotice(state, `kline ${cand.symbol} belum memuat candle entry (data GMGN terlambat), dicoba lagi; bukan error bot`, evalNow);
      continue;
    }
    const key = `${cand.mint}:${result.metrics.signalCandleAt}`;
    if (state.evaluatedKeys[key]) continue;
    state.evaluatedKeys[key] = evalNow;
    const keys = Object.keys(state.evaluatedKeys);
    if (keys.length > cfg.ops.maxEvaluatedKeys) {
      for (const k of keys.slice(0, keys.length - cfg.ops.maxEvaluatedKeys)) delete state.evaluatedKeys[k];
    }
    state.counters.evaluated += 1; evaluatedNow += 1;
    // Cooldown persis backtest: terpicu sinyal basis (semua gerbang
    // kecuali relvol), bukan hanya trigger lolos semua. Gagal relvol
    // mengonsumsi sinyal itu; mint tidak dievaluasi lagi 24 jam.
    // Batasnya tutup candle sinyal +24 jam = sinyal ke-96 berikutnya
    // (i+96) baru boleh, i+95 masih terblokir.
    const baseSignal = isBaseSignal(result.reasons);
    const cooldownUntil = baseSignal
      ? result.metrics.signalCandleAt + candleMs + cfg.play.cooldownHoursPerMint * 3_600_000
      : null;
    if (baseSignal) {
      state.counters.baseSignals = (state.counters.baseSignals || 0) + 1;
      state.cooldownUntil[cand.mint] = cooldownUntil;
    }
    const signal = {
      at: evalNow, mint: cand.mint, symbol: cand.symbol, opened: false,
      reasons: result.reasons, metrics: result.metrics, baseSignal, cooldownUntil,
    };
    if (!result.ok) {
      countReject(state, result.reasons);
      if (baseSignal) log(`sinyal basis ${cand.symbol} gagal relvol (${result.reasons.join(', ')}): cooldown 24 jam, tidak dievaluasi lagi hari itu`);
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
    if (state.signals.length > cfg.ops.maxStoredSignals) {
      state.signals = state.signals.slice(-cfg.ops.maxStoredSignals);
    }
  }
  if (evaluatedNow > 0 && state.feed.lastError === errorAtCycleStart) clearFeedError(state, nowFn());
  if (evaluatedNow > 0 && state.feed.lastNotice === noticeAtCycleStart) clearFeedNotice(state);
  const sisa = shortlist.filter(cand => !state.evaluatedKeys[`${cand.mint}:${signalSlot}`]
    && !state.open.some(p => p.mint === cand.mint) && (state.cooldownUntil[cand.mint] || 0) <= now).length;
  log(`evaluasi candle ${jamWib(slotStart)} WIB: shortlist ${shortlist.length}, kline dicek ${checkedNow}, dievaluasi ${evaluatedNow}, sisa belum dievaluasi ${sisa}`);
  return state;
}

let pollLock = false;
export async function pollPositions(state, cfg = CONFIG, deps = {}) {
  if (pollLock) return state; // quote/finalize posisi sama tidak bersamaan
  pollLock = true;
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
      // Quote gagal = multiple tidak terukur, posisi tidak ditutup di
      // harga karangan. Time-stop tetap diketahui tanpa harga, jadi
      // ditandai exitPending dan ditutup di quote sah berikutnya.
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
  } finally { pollLock = false; }
}

// Demo sintetis: candle dibangun memenuhi play persis, posisi dibuka dan
// ditutup TP di memori. Tidak menyentuh state file / jaringan.
export function demoCandles(cfg = CONFIG) {
  const candleMs = cfg.play.candleMinutes * 60_000;
  const t0 = Math.floor(Date.now() / candleMs) * candleMs - 130 * candleMs;
  const candles = [];
  for (let j = 0; j < 122; j++) {
    let o = 74, h = 76, l = 72, c = 75, v = 1000;
    if (j === 30) { h = 100; } // high24 di jendela 96 sebelum sinyal (i=120)
    if (j === 80 || j === 100) { o = 62; h = 64; l = 58; c = 61; } // sentuhan support 58
    if (j === 90) { h = 70; } // pantulan >= 58*1,08
    if (j === 120) { o = 59; h = 61; l = 58.5; c = 60; v = 1000; } // sinyal hijau di support
    if (j === 121) { o = 60.5; h = 62; l = 60; c = 61; v = 500; } // candle entry
    candles.push({ t: t0 + j * candleMs, o, h, l, c, v });
  }
  const now = candles[121].t + 60_000;
  return { candles, now, createdAt: candles[120].t - 48 * 3_600_000, mcScale: 5000 };
}
export function runDemo(cfg = CONFIG) {
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const result = evaluateSignal(candles, { createdAt, mcScale, now }, cfg);
  const state = freshState(cfg, now);
  state.counters.evaluated = 1;
  let closed = null;
  if (result.ok) {
    state.counters.baseSignals = 1;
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
  return { result, closed, state };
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
    const { result, closed, state } = runDemo(cfg);
    console.log('[DEMO] mulai — state terpisah di memori, tidak menulis state file');
    console.log('[DEMO]', JSON.stringify({ ok: result.ok, reasons: result.reasons, metrics: result.metrics }, null, 1));
    console.log('[DEMO] tutup:', closed ? `${closed.exitReason} net ${closed.netPct.toFixed(2)}%` : 'tidak dibuka');
    console.log(summaryText(state, cfg).split('\n').map(l => `[DEMO] ${l}`).join('\n'));
    console.log('[DEMO] selesai');
    if (!result.ok || !closed) process.exitCode = 1;
    return;
  }
  if (process.argv.includes('--smoke')) {
    const g = gmgnStatus();
    console.log(`[volmoderat] smoke: GMGN ${g.enabled ? 'aktif' : 'mati (' + g.reason + ')'} · Jupiter ${jupiterEnabled() ? 'key ada' : 'tanpa key'} · Mini App port ${cfg.ops.miniappPort}`);
    console.log('[volmoderat] smoke selesai tanpa membuka posisi');
    return;
  }
  let state = loadState(cfg);
  const g = gmgnStatus();
  log(`startup pid=${process.pid} argv1=${process.argv[1]} pm_id=${process.env.pm_id ?? '-'} node=${process.version}`);
  log(`PAPER dipaksa, tanpa jalur live. Play pullback volume moderat: umur>=${cfg.play.minAgeHours}jam MC $100-500k pullback ${cfg.play.minPullbackPct}-${cfg.play.maxPullbackPct}% support>=${cfg.play.supportMinTouches}x trigger hijau 15m relvol ${cfg.play.relvolMin}-${cfg.play.relvolMax}x, cooldown ${cfg.play.cooldownHoursPerMint}jam sesudah sinyal basis (gagal relvol tidak dievaluasi lagi hari itu), entry open candle berikutnya maks delay ${cfg.discovery.maxEntryDelayMin}mnt, size ${cfg.trade.sizeSolPerTrade} SOL maks ${cfg.trade.maxOpenPositions}, TP +${cfg.exit.takeProfitPct}% SL ${cfg.exit.stopLossPct}% time-stop ${cfg.exit.timeStopHours}jam, expanding2j shadow`);
  log(`discovery [Kita]: rank union ${cfg.discovery.rankQueries?.length || 1} query limit ${cfg.discovery.rankLimit}/query, shortlist maks ${cfg.discovery.shortlistMax}, kline maks ${cfg.discovery.klineChecksPerCycle}/siklus target ${cfg.discovery.klineCandles} candle (maks ${cfg.discovery.klineChunkCandles}/request GMGN), pacing GMGN ${cfg.discovery.gmgnPacingMs}ms, siklus ${cfg.discovery.cycleSec}dtk; versi state pullback-volmoderat-4 (penggantian Obicle 22 Des 2026, sampel bersih dari nol)`);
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
    }
    catch (e) { logErr(`siklus: ${e.message}`); if (gen === generation) setFeedError(stateRef, e.message); }
    finally { cycleRunning = false; }
  };
  const posTick = async () => {
    if (positionRunning || !state.open.length) return;
    positionRunning = true;
    const gen = generation, stateRef = state;
    try {
      await pollPositions(stateRef, cfg, { shouldAbort: () => gen !== generation });
      if (gen === generation) saveState(stateRef, cfg);
    }
    catch (e) { logErr(`poll posisi: ${e.message}`); }
    finally { positionRunning = false; }
  };
  await tick();
  setInterval(tick, cfg.discovery.cycleSec * 1000);
  setInterval(posTick, cfg.exit.positionPollSec * 1000);
  setInterval(() => {
    const gs = gmgnStats();
    log(`heartbeat: ${state.feed.status || '-'} · siklus ${state.counters.cycles} · shortlist ${shortlist.length} · kline dicek ${state.counters.klineChecked} · dievaluasi ${state.counters.evaluated} · trigger lolos ${state.counters.triggerPassed} · dibuka ${state.counters.opened} · posisi ${state.open.length} · tertutup ${state.closed.length} · GMGN rank ${gs.rankRequests} kline ${gs.klineRequests}${gs.cooldownRemainingSec ? ` cooldown ${gs.cooldownRemainingSec}dtk` : ''}${state.feed.lastError ? ` · error terakhir ${state.feed.lastError}` : ''}${state.feed.lastNotice ? ` · catatan ${state.feed.lastNotice}` : ''}`);
  }, cfg.ops.heartbeatSec * 1000);
}
process.on('unhandledRejection', (e) => logErr(`unhandledRejection: ${e?.message || e}`));
if (isMainModule()) {
  main().catch((e) => { logErr(`fatal: ${e.stack || e.message}`); process.exit(1); });
}
