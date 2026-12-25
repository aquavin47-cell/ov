// Early Signal Alpha Feed + PAPER entry [User 22 Des 2026].
// PAPER dipaksa: quote Jupiter saja, tanpa live/wallet/signing/
// swap transaction. Skor/ambang/definisi paper [Kita].
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONFIG, ROOT_DIR } from './config.js';
import { gmgnStatus, gmgnStats, fetchDiscovery, fetchInfoSecurity, restoreGmgnCooldown } from './gmgn.js';
import { parseInfoSecurity, gateReasons, scoreCandidate, buyPressurePct, riskAnalysis, thesisText, convictionLabel } from './play.js';
import { jupiterStatus, jupiterStats, fetchJupiterTokens, jupiterGateReasons, fetchJupiterQuote, SOL_MINT } from './jupiter.js';
import { freshState, normalizeState, resetState, countReject, pruneAlerted, STATE_VERSION, paperEntryCheck, openPaperPosition, markPaperPosition, paperStats, rememberMint, enqueuePaper, sortPaperQueue, prunePaperQueue, recordDecision } from './paper.js';
import { agentDecision } from './agent.js';
import { startMiniApp, alertLine } from './miniapp.js';
import { newOutcome, openOutcomeMints, updateOutcome, closeStaleOutcomes } from './outcome.js';
import { runPoolAlertCycle, _resetPoolAlertForTest } from './poolalert.js';

const log = (...a) => console.log(`[early] ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);
const logErr = (...a) => console.error(`[early] ERROR ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`, ...a);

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

let cycleRunning = false;
let poolCycleRunning = false;
let monitorRunning = false;
let lastMonitorRunAt = 0;
let generation = 0;
let rotationAfterMint = null;
const infoCache = new Map(); // mint -> {at, info, sec}
export function resetRuntime() { generation += 1; rotationAfterMint = null; infoCache.clear(); lastMonitorRunAt = 0; _resetPoolAlertForTest(); }
export function _resetMonitorForTest() { monitorRunning = false; lastMonitorRunAt = 0; }

// Rotasi identitas: kandidat sesudah mint terakhir dicek duluan,
// supaya cap info tidak membuat ekor shortlist kelaparan permanen.
export function rotate(candidates, afterMint) {
  if (!afterMint) return candidates;
  const i = candidates.findIndex(c => c.mint === afterMint);
  if (i < 0) return candidates;
  return [...candidates.slice(i + 1), ...candidates.slice(0, i + 1)];
}

// Monitor TP/SL terpisah dari discovery [User 23 Des 2026]:
// quote exit Jupiter maks maxPositions posisi tiap monitorSec
// (15 detik), tanpa GMGN tambahan, termasuk saat GMGN cooldown
// dan saat siklus discovery 2 menit masih jalan. Single-flight:
// panggilan bersamaan (interval + awal siklus) tidak pernah quote
// posisi yang sama dua kali. Throttle monitorSec mencegah cek
// dobel berdekatan. Quote gagal/429 = posisi tetap terbuka pending
// retry, PnL tidak dikarang; 429 masuk cooldown Jupiter bersama
// dan nol request selama cooldown. Gagal berulang per posisi
// backoff 15/30/60/120/240 detik supaya token mati tidak membakar
// 4 request/menit selamanya.
export async function monitorPaper(state, cfg, opts, now, isCurrent = () => true) {
  if (monitorRunning) return { closed: 0, skipped: 'monitor_masih_jalan' };
  if (!state.paper.positions.length) return { closed: 0, skipped: 'tanpa_posisi' };
  if (!opts.forceMonitor && lastMonitorRunAt
    && now - lastMonitorRunAt < cfg.paper.monitorSec * 1000) {
    return { closed: 0, skipped: 'throttle_monitor' };
  }
  monitorRunning = true;
  lastMonitorRunAt = now;
  let closed = 0;
  try {
    state.counters.paperMonitorRuns += 1;
    state.feed.lastMonitorAt = now;
    for (const pos of [...state.paper.positions].slice(0, cfg.paper.maxPositions)) {
      if (!isCurrent()) break;
      if (!state.paper.positions.some(x => x.id === pos.id)) continue;
      if (pos.nextExitQuoteAt && now < pos.nextExitQuoteAt) continue;
      const r = await fetchJupiterQuote({ inputMint: pos.mint, outputMint: SOL_MINT,
        amountRaw: pos.tokenAmountRaw }, cfg, opts);
      if (!isCurrent()) break; // reset saat quote jalan: jangan mutasi state baru
      if (!r.quote) {
        if (r.skipped === 'backoff') {
          // Cooldown 429: nol request dibuat, jangan hitung gagal
          // per posisi dan jangan coba posisi berikutnya.
          state.feed.lastNotice = `monitor TP/SL jeda: ${r.error}, posisi tetap terbuka`;
          break;
        }
        pos.exitQuoteFailures = (pos.exitQuoteFailures || 0) + 1;
        pos.lastQuoteErrorAt = now;
        const backoffSec = Math.min(
          cfg.paper.monitorSec * 2 ** Math.min(pos.exitQuoteFailures - 1, 4), 240);
        pos.nextExitQuoteAt = now + backoffSec * 1000;
        state.counters.paperExitQuoteFailed += 1;
        state.feed.lastNotice = `quote exit paper ${pos.symbol} gagal (${pos.exitQuoteFailures}x, retry ${backoffSec}dtk), posisi tetap terbuka: ${r.error}`;
        if (r.status === 429) break; // berikutnya pasti cooldown
        continue;
      }
      const m = markPaperPosition(state, pos, r.quote, cfg, now);
      if (m.closed) {
        closed += 1;
        log(`PAPER CLOSE ${m.order.symbol} ${m.order.closeReason} return=${m.order.returnPct.toFixed(1)}% pnl=${m.order.pnlSol.toFixed(4)} SOL`);
      }
    }
    return { closed, skipped: null };
  } finally {
    monitorRunning = false;
  }
}
// Tick monitor interval: simpan state sesudah mark/close supaya
// restart tidak menghidupkan posisi yang sudah tertutup, dan
// perbarui statistik Jupiter di feed. Generation guard: reset
// saat quote jalan tidak menulis state lama ke sampel baru.
export async function runPositionMonitor(state, cfg = CONFIG, opts = {}) {
  const gen = generation;
  const isCurrent = () => gen === generation;
  const now = opts.now ?? Date.now();
  const r = await monitorPaper(state, cfg, opts, now, isCurrent);
  if (!isCurrent()) return { ...r, skipped: 'reset' };
  if (!r.skipped || r.skipped === 'throttle_monitor') {
    const js = jupiterStats();
    state.feed.jupiterRequests = js.requests;
    state.feed.jupiterQuoteRequests = js.quoteRequests;
    state.feed.jupiterCooldownSec = js.cooldownRemainingSec;
    if (!opts.noSave) {
      try { saveState(state, cfg); } catch (e) { logErr(`simpan state monitor gagal: ${e.message}`); }
    }
  }
  return r;
}
export async function tryPaperEntry(state, alert, cfg, opts, now, isCurrent = () => true) {
  // Guard agent deterministik paper-7: filter skor/bot/vol1h/
  // prioritas + konfirmasi hidup; sell-probe sesudah quote.
  const decision = alert.agent || agentDecision({ score: alert.score,
    metrics: alert.metrics, cfg });
  const eligible = decision.paperEligible;
  if (!eligible) {
    if (decision.filter && !decision.filter.ok) {
      state.counters.paperSkippedFilter += 1;
      if ((alert.score?.total ?? 0) < cfg.paper.minScore
        || (alert.score?.total ?? 0) > cfg.paper.maxScore) {
        state.counters.paperSkippedScore += 1;
      }
    } else state.counters.paperSkippedConfirmation += 1;
    alert.paper = { status: 'alert_saja',
      reason: (decision.reasons || ['tidak_lolos_agent']).join(',') };
    return alert.paper;
  }
  const blocked = paperEntryCheck(state, alert.mint, cfg);
  if (blocked) {
    if (blocked === 'cap_posisi' || blocked === 'cash_kurang') state.counters.paperSkippedCap += 1;
    else state.counters.paperSkippedOpen += 1;
    alert.paper = { status: 'antre', reason: blocked };
    return alert.paper;
  }
  const amountRaw = String(Math.round(cfg.paper.sizeSol * 1e9));
  const entry = await fetchJupiterQuote({ inputMint: SOL_MINT,
    outputMint: alert.mint, amountRaw }, cfg, opts);
  if (!isCurrent()) return { status: 'dibatalkan_reset' };
  if (!entry.quote) {
    state.counters.paperEntryFailed += 1;
    alert.paper = { status: 'antre_retry', reason: `quote entry: ${entry.error}` };
    return alert.paper;
  }
  const probe = await fetchJupiterQuote({ inputMint: alert.mint,
    outputMint: SOL_MINT, amountRaw: entry.quote.outAmount }, cfg, opts);
  if (!isCurrent()) return { status: 'dibatalkan_reset' };
  if (!probe.quote) {
    state.counters.paperEntryFailed += 1;
    alert.paper = { status: 'antre_retry', reason: `sell-probe: ${probe.error}` };
    return alert.paper;
  }
  const r = openPaperPosition(state, alert, entry.quote, probe.quote, cfg, now);
  if (!r.opened) {
    state.counters.paperEntryFailed += 1;
    alert.paper = { status: 'antre_retry', reason: r.reason };
    return alert.paper;
  }
  alert.paper = { status: 'dibuka', positionId: r.position.id,
    sizeSol: r.position.sizeSol, sellProbeProceedsSol: r.position.sellProbeProceedsSol };
  log(`PAPER OPEN ${alert.symbol} size=${r.position.sizeSol} SOL skor=${alert.score.total} probe=${r.position.sellProbeProceedsSol.toFixed(4)} SOL`);
  return alert.paper;
}
// Antrean paper prioritas skor [Kita]. budget.attempts membatasi
// percobaan entry ber-quote per siklus; cap/cash tidak membakar
// quote dan menghentikan proses antrean siklus ini.
export async function processPaperQueue(state, cfg, opts, now, isCurrent = () => true, budget = { attempts: 0 }) {
  prunePaperQueue(state, cfg, now);
  sortPaperQueue(state);
  let opened = 0;
  for (const item of [...state.paper.queue]) {
    if (!isCurrent()) break;
    if (budget.attempts >= cfg.paper.maxEntryAttemptsPerCycle) break;
    if (item.nextRetryAt > now) continue;
    const blocked = paperEntryCheck(state, item.alert.mint, cfg);
    if (blocked === 'sudah_ada_posisi') {
      state.paper.queue = state.paper.queue.filter(x => x !== item);
      item.alert.paper = { status: 'dilewati', reason: blocked };
      continue;
    }
    const eligible = (item.alert.agent || agentDecision({
      score: item.alert.score, metrics: item.alert.metrics, cfg }))
      .paperEligible;
    if (!eligible) {
      state.paper.queue = state.paper.queue.filter(x => x !== item);
      item.alert.paper = { status: 'alert_saja',
        reason: (item.alert.agent?.reasons || ['tidak_lolos_agent']).join(',') };
      continue;
    }
    if (blocked) {
      item.reason = blocked;
      item.alert.paper = { status: 'antre', reason: blocked };
      break; // cap/cash berlaku untuk semua antrean size sama
    }
    budget.attempts += 1;
    item.attempts += 1;
    const r = await tryPaperEntry(state, item.alert, cfg, opts, now, isCurrent);
    if (!isCurrent() || r.status === 'dibatalkan_reset') break;
    if (r.status === 'dibuka') {
      state.paper.queue = state.paper.queue.filter(x => x !== item);
      opened += 1;
    } else {
      item.reason = r.reason;
      item.nextRetryAt = now + cfg.paper.queueRetrySec * 1000;
      item.alert.paper = { status: 'antre_retry', reason: r.reason,
        attempts: item.attempts };
    }
  }
  prunePaperQueue(state, cfg, now);
  return opened;
}

export async function runCycle(state, cfg = CONFIG, opts = {}) {
  if (cycleRunning) return { skipped: 'siklus_masih_jalan' };
  cycleRunning = true;
  const gen = generation;
  const isCurrent = () => gen === generation;
  const entryBudget = { attempts: 0 };
  const now = opts.now ?? Date.now();
  const c = state.counters, f = state.feed;
  try {
    c.cycles += 1;
    await monitorPaper(state, cfg, opts, now, isCurrent);
    if (!isCurrent()) return { skipped: 'reset' };
    await processPaperQueue(state, cfg, opts, now, isCurrent, entryBudget);
    if (!isCurrent()) return { skipped: 'reset' };
    const status = gmgnStatus(opts.env ?? process.env, opts);
    f.gmgnEnabled = status.enabled; f.gmgnReason = status.reason;
    const { candidates, meta } = await fetchDiscovery(cfg, now, opts);
    if (!isCurrent()) return { skipped: 'reset' };
    c.discoverySeen += meta.seen;
    for (const cand of candidates) rememberMint(state, 'seenMints', cand.mint, cfg);
    c.uniqueSeen = state.seenMints.length;
    c.shortlisted = candidates.length;
    c.shortlistedTotal += candidates.length;
    f.lastCycleAt = Date.now();
    if (meta.cooldownUntil) {
      state.gmgnCooldownUntil = Math.max(state.gmgnCooldownUntil || 0, meta.cooldownUntil);
      state.gmgnCooldownReason = meta.cooldownReason || state.gmgnCooldownReason;
    }
    if (meta.skipped === 'backoff') {
      f.status = `GMGN cooldown ${meta.cooldownSec}dtk (${meta.cooldownReason || 'rate limit'}), nol request`;
      f.lastNotice = f.status;
      return { skipped: 'backoff', meta };
    }
    if (meta.error && !candidates.length) {
      f.status = 'discovery gagal';
      f.lastError = meta.error;
      return { error: meta.error, meta };
    }
    f.lastNotice = meta.partial ? meta.error : null;
    const ordered = rotate(candidates, rotationAfterMint);
    const batch = ordered.slice(0, cfg.discovery.infoChecksPerCycle);
    c.capSkipped += Math.max(0, ordered.length - batch.length);
    // Filter sampah Jupiter: 1 request batch untuk seluruh batch.
    // Gagal/429 = tidak alert siklus ini, filter tidak dibuka diam-diam.
    const jupStatus = jupiterStatus(opts.env ?? process.env);
    f.jupiterKeyPresent = jupStatus.keyPresent;
    // Hasil alert yang masih berjalan dicek dalam request batch
    // Jupiter yang sama (maks 100 mint): nol request tambahan.
    const batchMints = batch.map(x => x.mint);
    const outcomeMints = openOutcomeMints(state.alerts, cfg, now, new Set(batchMints))
      .slice(0, Math.max(0, 100 - batchMints.length));
    const jupRes = await fetchJupiterTokens([...batchMints, ...outcomeMints], cfg, opts);
    if (!isCurrent()) return { skipped: 'reset' };
    if (jupRes.error) {
      c.jupiterFailed += 1;
      f.status = `filter Jupiter gagal, siklus tanpa alert: ${jupRes.error}`;
      f.lastError = jupRes.error;
      return { error: jupRes.error, meta };
    }
    c.jupiterChecked += batch.length;
    for (const a of state.alerts) {
      if (a.outcome?.status === 'berjalan') {
        updateOutcome(a, jupRes.byMint.get(a.mint)?.marketCapUsd, cfg, now);
      }
    }
    closeStaleOutcomes(state.alerts, cfg, now);
    c.jupiterNotFound += batch.filter(x => !jupRes.byMint.has(x.mint)).length;
    let alertsNow = 0;
    for (const cand of batch) {
      if (!isCurrent()) return { skipped: 'reset' };
      rotationAfterMint = cand.mint;
      const cached = infoCache.get(cand.mint);
      let info, sec;
      if (cached && Date.now() - cached.at < cfg.discovery.infoCacheMin * 60_000) {
        ({ info, sec } = cached);
        c.infoCached += 1;
      } else {
        const res = await fetchInfoSecurity(cand.mint, cfg, opts);
        if (!isCurrent()) return { skipped: 'reset' };
        if (res.cooldownUntil) {
          state.gmgnCooldownUntil = Math.max(state.gmgnCooldownUntil || 0, res.cooldownUntil);
          state.gmgnCooldownReason = res.cooldownReason || state.gmgnCooldownReason;
        }
        if (res.skipped === 'backoff') {
          c.infoSkippedCooldown += batch.length - batch.indexOf(cand);
          f.status = `GMGN cooldown ${res.cooldownSec}dtk (${res.cooldownReason || 'rate limit'}), nol request`;
          f.lastNotice = f.status;
          break;
        }
        if (res.error || !res.info) {
          c.infoFailed += 1;
          f.lastError = res.error || 'info kosong';
          if (res.status === 429 || res.status === 401 || res.status === 403) break; // sistemik
          continue;
        }
        info = res.info; sec = res.sec;
        infoCache.set(cand.mint, { at: Date.now(), info, sec });
        c.infoChecked += 1;
      }
      const metrics = parseInfoSecurity(info, sec);
      metrics.discoveryPriority = cand.discoveryPriority ?? null;
      const jup = jupRes.byMint.get(cand.mint) || null;
      const reasons = [...gateReasons(cand, metrics, cfg, now),
        ...jupiterGateReasons(jup, cfg)];
      c.evaluated += 1;
      rememberMint(state, 'evaluatedMints', cand.mint, cfg);
      c.evaluatedUnique = state.evaluatedMints.length;
      const decisionBase = { at: now, mint: cand.mint, symbol: cand.symbol,
        sources: cand.sources, discoveryPriority: cand.discoveryPriority ?? null,
        discoveryPaceRatio: cand.discoveryPaceRatio ?? null,
        discoveryAgeMin: cand.discoveryAgeMin ?? null };
      if (reasons.length) {
        // Gate sampah keras dulu: skip tanpa skor, alasan tercatat.
        recordDecision(state, { ...decisionBase,
          ...agentDecision({ metrics, cfg, gateReasons: reasons }) }, cfg);
        countReject(state, reasons); continue;
      }
      const score = scoreCandidate(cand, metrics, jup);
      const risk = riskAnalysis(cand, metrics, score, cfg, jup);
      if (score.total < cfg.gate.minScore) {
        recordDecision(state, { ...decisionBase,
          ...agentDecision({ score, metrics, cfg }) }, cfg);
        countReject(state, ['skor_rendah']); continue;
      }
      c.gatePassed += 1;
      const lastAlert = state.alertedAt[cand.mint] || 0;
      if (now - lastAlert < cfg.gate.alertCooldownHoursPerMint * 3_600_000) {
        c.alertCooldownSkipped += 1;
        recordDecision(state, { ...decisionBase,
          ...agentDecision({ score, metrics, cfg, cooldown: true }) }, cfg);
        continue;
      }
      const decision = agentDecision({ score, metrics, cfg });
      const alert = {
        at: now, mint: cand.mint, symbol: cand.symbol, name: cand.name,
        sources: cand.sources, score, agent: decision,
        conviction: convictionLabel(score.total), risk, thesis: thesisText(score, risk, metrics), jupiter: jup,
        outcome: newOutcome(jup?.marketCapUsd, now),
        metrics: {
          marketCapUsd: metrics.marketCapUsd ?? cand.marketCapUsd,
          liquidityUsd: metrics.liquidityUsd ?? cand.liquidityUsd,
          holders: metrics.holders ?? cand.holders,
          priceUsd: jup?.priceUsd ?? metrics.priceUsd,
          smartWallets: metrics.smartWallets, renownedWallets: metrics.renownedWallets,
          buyPressurePct: buyPressurePct(metrics), scanVolumeUsd: metrics.volume1hUsd,
          volume5mUsd: metrics.volume5mUsd, volume1hUsd: metrics.volume1hUsd,
          buyVolume5mUsd: metrics.buyVolume5mUsd,
          sellVolume5mUsd: metrics.sellVolume5mUsd,
          discoveryPriority: cand.discoveryPriority ?? null,
          discoveryPaceRatio: cand.discoveryPaceRatio ?? null,
          discoveryAgeMin: cand.discoveryAgeMin ?? null,
          swaps5m: metrics.swaps5m, swaps1h: metrics.swaps1h,
          devPct: metrics.devPct, bundlerPct: metrics.bundlerPct, top10Pct: metrics.top10Pct,
          sniperPct: metrics.sniperPct, insiderPct: metrics.insiderPct,
          isWashTrading: cand.isWashTrading, rugRatio: cand.rugRatio,
          botDegenCount: metrics.botDegenCount, botDegenPct: metrics.botDegenPct,
          entrapmentPct: metrics.entrapmentPct, ratTraderPct: metrics.ratTraderPct,
          freshWalletPct: metrics.freshWalletPct,
          creatorCreatedCount: metrics.creatorCreatedCount,
          bundlerWallets: metrics.bundlerWallets, ratTraderWallets: metrics.ratTraderWallets,
          creatorWallets: metrics.creatorWallets, sniperWallets: metrics.sniperWallets,
          freshWallets: metrics.freshWallets, clusterProxyWallets: metrics.clusterProxyWallets,
          ageMin: metrics.createdAt ? Math.round((now - metrics.createdAt) / 60_000) : null,
        },
      };
      state.alerts.push(alert);
      if (state.alerts.length > cfg.ops.maxStoredAlerts) {
        state.alerts.splice(0, state.alerts.length - cfg.ops.maxStoredAlerts);
      }
      state.alertedAt[cand.mint] = now;
      c.alerts += 1; alertsNow += 1;
      if (decision.paperEligible) {
        enqueuePaper(state, alert, cfg, now, 'alert_baru');
      } else {
        if (decision.filter && !decision.filter.ok) {
          c.paperSkippedFilter += 1;
          if (score.total < cfg.paper.minScore
            || score.total > cfg.paper.maxScore) c.paperSkippedScore += 1;
        } else c.paperSkippedConfirmation += 1;
        alert.paper = { status: 'alert_saja',
          reason: decision.reasons.join(',') };
      }
      recordDecision(state, { ...decisionBase, ...decision,
        paperStatus: alert.paper?.status || 'antre' }, cfg);
      log(`ALERT agent=${decision.action} band=${decision.band} alasan=${decision.reasons.join(',')} ${alertLine(alert)}`);
    }
    if (!isCurrent()) return { skipped: 'reset' };
    await processPaperQueue(state, cfg, opts, now, isCurrent, entryBudget);
    if (!isCurrent()) return { skipped: 'reset' };
    pruneAlerted(state, cfg, now);
    f.status = `siklus selesai: shortlist siklus ini ${candidates.length}, dievaluasi unik ${c.evaluatedUnique} (evaluasi ${c.evaluated}), alert ${c.alerts}, antre paper ${state.paper.queue.length}`;
    if (!meta.partial) f.lastError = null;
    return { alertsNow, meta };
  } finally {
    if (gen === generation) {
    const gs = gmgnStats();
    f.discoveryRequests = gs.discoveryRequests; f.infoRequests = gs.infoRequests;
    f.securityRequests = gs.securityRequests; f.rateLimited = gs.rateLimited;
    const js = jupiterStats();
    f.jupiterRequests = js.requests; f.jupiterQuoteRequests = js.quoteRequests; f.jupiterCooldownSec = js.cooldownRemainingSec;
    f.cooldownSec = gs.cooldownRemainingSec; f.cooldownReason = gs.cooldownReason;
    if (!opts.noSave) { try { saveState(state, cfg); } catch (e) { logErr(`simpan state gagal: ${e.message}`); } }
    }
    cycleRunning = false;
  }
}

// Siklus alert pool terpisah [User 24 Des 2026]: 15 menit, offset
// dari startup, single-flight, tidak memblokir discovery/entry/
// monitor paper-7. GMGN berbagi antrean+pacing yang sama; 429 =
// cooldown bersama. State disimpan sesudah siklus pool.
export async function runPoolTick(state, cfg = CONFIG, opts = {}) {
  if (poolCycleRunning) return { skipped: 'siklus_pool_masih_jalan' };
  poolCycleRunning = true;
  const gen = generation;
  try {
    const r = await runPoolAlertCycle(state, cfg, opts, opts.now ?? Date.now(),
      () => gen === generation, log);
    if (gen === generation && !opts.noSave) {
      try { saveState(state, cfg); } catch (e) { logErr(`simpan state pool gagal: ${e.message}`); }
    }
    return r;
  } finally { poolCycleRunning = false; }
}

async function main() {
  const cfg = CONFIG;
  const demo = process.argv.includes('--demo');
  const smoke = process.argv.includes('--smoke');
  const state = demo || smoke ? freshState(cfg) : loadState(cfg);
  if (state.gmgnCooldownUntil > Date.now()) {
    restoreGmgnCooldown(state.gmgnCooldownUntil, state.gmgnCooldownReason);
  }
  const status = gmgnStatus();
  log(`startup pid=${process.pid} node=${process.version}`);
  log(`EARLY Signal Agent GMGN deterministik + PAPER dipaksa: bukan LLM tiap siklus; alert >=${cfg.gate.minScore}, paper-7 hanya skor ${cfg.paper.minScore}-${cfg.paper.maxScore}, bot_degen ${cfg.paper.minBotDegenPct}-<${cfg.paper.maxBotDegenPctExclusive}%, vol1h <$${cfg.paper.maxVolume1hUsdExclusive / 1000}K, prioritas discovery <${cfg.paper.maxDiscoveryPriorityExclusive}, plus konfirmasi hidup dan sell-probe, tanpa live/wallet/signing/swap transaction. Filter hipotesis dari 105 trade paper-6, belum edge. Skor [Kita], bukan skor proprietary pihak lain. BELUM SIAP LIVE.`);
  log(`paper [Kita]: modal ${cfg.paper.capitalSol} SOL, size ${cfg.paper.sizeSol} SOL, maks ${cfg.paper.maxPositions} posisi, TP +${cfg.paper.tpPct}% SL ${cfg.paper.slPct}% time-stop ${cfg.paper.timeStopHours}jam dicek quote exit tiap ${cfg.paper.monitorSec}dtk (monitor terpisah, discovery ${cfg.discovery.cycleSec}dtk, quote basi >${cfg.paper.quoteStaleSec}dtk), biaya model ${cfg.paper.feePctPerSide}%/sisi di luar quote, entry quote+sell-probe Jupiter`);
  log(`discovery [Kita]: trenches limit ${cfg.discovery.trenchesLimit} + rank ${cfg.discovery.rankQueries.map(q => q.interval).join('/')} limit ${cfg.discovery.rankLimit}, prioritas volume naik/token muda bukan volume absolut, info maks ${cfg.discovery.infoChecksPerCycle}/siklus, pacing GMGN ${cfg.discovery.gmgnPacingMs}ms, siklus ${cfg.discovery.cycleSec}dtk; versi state ${STATE_VERSION} (agent deterministik 22 Des 2026 gate keras bundler>${cfg.gate.maxBundlerPct}%/dev>${cfg.gate.maxDevPct}%/bot>${cfg.gate.maxBotDegenPct}% absen=tolak, sampel paper-6 dibuang, bersih dari nol; alert pool terpisah dipertahankan)`);
  { const ps = paperStats(state, cfg); log(`state ${statePath(cfg)}: siklus ${state.counters.cycles} · dievaluasi unik ${state.counters.evaluatedUnique} (evaluasi ${state.counters.evaluated}) · alert ${state.counters.alerts} · paper equity ${ps.equitySol.toFixed(4)} SOL · posisi ${ps.openCount} · tertutup ${ps.closedCount}`); }
  log(`alert pool memecoin DLMM [User 24 Des 2026]: submenu Alert, alert saja tanpa entry/deposit/LP, siklus ${cfg.poolAlert.cycleSec}dtk, Meteora 1+${cfg.poolAlert.maxGmgnChecksPerCycle} request/siklus, GMGN maks ${cfg.poolAlert.maxGmgnChecksPerCycle * 2} request/siklus pool hanya kandidat lolos gate pool, bin RPC maks ${cfg.poolAlert.maxGmgnChecksPerCycle} pool, statistik terpisah dari paper-7, dipertahankan saat sampel paper-7 bersih`);
  log(`GMGN ${status.enabled ? 'aktif (key ada, terbukti sesudah request pertama berhasil)' : 'mati (' + status.reason + ')'}`);
  const jupStatus = jupiterStatus();
  log(`Jupiter Tokens v2: ${jupStatus.keyPresent ? 'key ada (terbukti sesudah request pertama berhasil), free 1 req/detik' : 'keyless 0,5 req/detik'}; bot 1 request batch Tokens/siklus discovery + quote paper satu antrean pacing (monitor exit maks ${cfg.paper.maxPositions}/${cfg.paper.monitorSec}dtk, entry maks 4/2menit), gerbang isSus/authority aktif/dev balance>10%/top holders>60%/likuiditas Jupiter<$3K`);
  if (demo) {
    // Demo offline: kandidat early low-cap volume hidup harus jadi
    // kartu skor>=45 + paper TP. Tanpa request GMGN/Jupiter.
    const now = Date.now();
    const cand = { mint: 'DemoCat1111111111111111111111111111111111', symbol: 'DEMO', name: 'Demo Early',
      marketCapUsd: 7_575, liquidityUsd: 7_545, holders: 120, createdAt: now - 12 * 60_000, sources: ['demo'] };
    const info = { liquidity: 7_545, holder_count: 120, creation_timestamp: Math.floor((now - 12 * 60_000) / 1000),
      price: { market_cap: 7_575, price: 0.0000075753, volume_5m: 4000, volume_1h: 22_422, swaps_5m: 80, swaps_1h: 900,
        buy_volume_5m: 2400, sell_volume_5m: 1600 },
      stat: { dev_team_hold_rate: 0, top_bundler_trader_percentage: 0.05, top_10_holder_rate: 0.2,
        top70_sniper_hold_rate: 0.03, bot_degen_count: 40, bot_degen_rate: 0.25,
        top_entrapment_trader_percentage: 0.08, top_rat_trader_percentage: 0,
        fresh_wallet_rate: 0.02, creator_created_count: 3 },
      wallet_tags_stat: { bundler_wallets: 25, rat_trader_wallets: 1, creator_wallets: 1,
        sniper_wallets: 0, fresh_wallets: 100, smart_wallets: 0, renowned_wallets: 0 },
      link: {} };
    const sec = { honeypot: 0, can_not_sell: 0, blacklist: 0, renounced_mint: 1, renounced_freeze_account: 1 };
    const metrics = parseInfoSecurity(info, sec);
    metrics.discoveryPriority = 30;
    const reasons = gateReasons(cand, metrics, cfg, now);
    const jup = { mint: cand.mint, organicScore: 40, organicScoreLabel: 'medium', isVerified: false,
      marketCapUsd: 7_575, priceUsd: 0.0000075753, liquidityUsd: 7_545, isSus: null, mintAuthorityDisabled: true, freezeAuthorityDisabled: true,
      topHoldersPct: 18, devBalancePct: 0 };
    const jupReasons = jupiterGateReasons(jup, cfg);
    const score = scoreCandidate(cand, metrics, jup);
    const risk = riskAnalysis(cand, metrics, score, cfg);
    const decision = agentDecision({ score, metrics, cfg,
      gateReasons: [...reasons, ...jupReasons] });
    const demoAlert = { at: now, mint: cand.mint, symbol: cand.symbol, name: cand.name,
      score, agent: decision, conviction: convictionLabel(score.total),
      metrics: { priceUsd: jup.priceUsd, marketCapUsd: jup.marketCapUsd,
        volume5mUsd: metrics.volume5mUsd, swaps5m: metrics.swaps5m,
        buyVolume5mUsd: metrics.buyVolume5mUsd,
        sellVolume5mUsd: metrics.sellVolume5mUsd,
        volume1hUsd: metrics.volume1hUsd, botDegenPct: metrics.botDegenPct,
        discoveryPriority: metrics.discoveryPriority,
        liquidityUsd: metrics.liquidityUsd } };
    const opened = openPaperPosition(state, demoAlert,
      { outAmount: '1000000000' }, { outAmount: '49000000' }, cfg, now);
    const marked = opened.opened
      ? markPaperPosition(state, opened.position, { outAmount: '68000000' }, cfg, now + 600_000) : null;
    log(`demo: EARLY Signal skor=${score.total}/100 agent=${decision.action} band=${decision.band} PAPER risk=${risk.level} organic=${jup.organicScore} paper=${marked?.closed ? marked.order.closeReason + ' ' + marked.order.returnPct.toFixed(1) + '%' : 'gagal'} tolak=${[...reasons, ...jupReasons].join(',') || '-'}`);
    if (!marked?.closed || marked.order.closeReason !== 'tp') { logErr('demo paper GAGAL'); process.exit(1); }
    if (reasons.length || jupReasons.length || score.total < cfg.gate.minScore
      || !decision.paperEligible) {
      logErr('demo GAGAL'); process.exit(1);
    }
    log('demo lolos');
    return;
  }
  const server = startMiniApp(() => state, () => {
    resetRuntime(); resetState(state, cfg); saveState(state, cfg);
    log('reset data paper+alert (cooldown GMGN dipertahankan)');
  }, cfg, log);
  if (smoke) {
    await new Promise(r => setTimeout(r, 300));
    const res = await fetch(`http://127.0.0.1:${cfg.ops.miniappPort}/api/state`);
    const body = await res.json();
    log(`smoke: /api/state mode=${body.mode} alert=${body.counters.alerts} paperEquity=${body.paper?.equitySol}`);
    server.close();
    if (body.mode !== 'PAPER') process.exit(1);
    return;
  }
  const tick = async () => {
    try { await runCycle(state, cfg); }
    catch (e) { logErr(`siklus gagal: ${e.message}`); }
  };
  const monitorTick = async () => {
    try { await runPositionMonitor(state, cfg); }
    catch (e) { logErr(`monitor TP/SL gagal: ${e.message}`); }
  };
  const poolTick = async () => {
    try { await runPoolTick(state, cfg); }
    catch (e) { logErr(`siklus pool gagal: ${e.message}`); }
  };
  setTimeout(() => { void poolTick();
    setInterval(poolTick, cfg.poolAlert.cycleSec * 1000);
  }, (cfg.poolAlert.firstDelaySec || 75) * 1000);
  setInterval(tick, cfg.discovery.cycleSec * 1000);
  setInterval(monitorTick, cfg.paper.monitorSec * 1000);
  void monitorTick();
  void tick();
  setInterval(() => {
    const c = state.counters, f = state.feed;
    { const ps = paperStats(state, cfg); log(`heartbeat: siklus ${c.cycles} · shortlist ${c.shortlisted} · dievaluasi unik ${c.evaluatedUnique} (evaluasi ${c.evaluated}) · alert ${c.alerts} · paper equity ${ps.equitySol.toFixed(4)} SOL pnlRealisasiHariIni ${ps.pnlTodaySol.toFixed(4)} posisi ${ps.openCount}/${cfg.paper.maxPositions} tertutup ${ps.closedCount} · monitorTP/SL ${cfg.paper.monitorSec}dtk runs ${c.paperMonitorRuns} · alertPool ${state.poolAlert?.counters.alerts ?? 0} siklusPool ${state.poolAlert?.counters.cycles ?? 0} · status ${f.status}${f.cooldownSec ? ` · cooldown ${f.cooldownSec}dtk` : ''}`); }
  }, cfg.ops.heartbeatSec * 1000);
}

// Entry detection: di bawah pm2 fork, process.argv[1] adalah
// ProcessContainerFork.js, bukan file ini — guard import.meta.url
// saja membuat main() tidak pernah jalan (proses online, log
// kosong, Mini App tidak listen; bug deploy 22 Des 2026 11.56 WIB).
// pm2 menyetel env pm_id di proses anaknya.
export function isMainEntry(argv = process.argv, env = process.env) {
  if (import.meta.url === `file://${argv[1]}`) return true;
  if (env.pm_id !== undefined && env.pm_id !== '') return true;
  return /ProcessContainerFork\.js$/.test(String(argv[1] || ''));
}
if (isMainEntry()) {
  main().catch(e => { logErr(e.message); process.exit(1); });
}
