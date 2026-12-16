import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { fetchRank, fetchTrigger, filterGate, candidateReason, ageMin, gmgnStatus, gmgnStats } from './gmgn.js';
import { jupiterQuote } from './jupiter.js';
import { freshState, normalizeState, rollDay, openPosition, rawFractionOf, remainingFraction, applySell, exitDecision, positionDone, finalizePosition } from './paper.js';
import { startMiniApp } from './miniapp.js';

// Filter ov diganti semua 16 Des 2026 atas perintah user.
// DRY RUN paper dipaksa, tanpa jalur live/wallet/private key Solana.
// Approval buy/sell user berlaku untuk live yang tidak dibangun.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE_PATH = `${ROOT}/data/state.json`;
const LOG_PATH = `${ROOT}/data/overlap.jsonl`;
const log = (...a) => console.log(new Date().toISOString(), ...a);
let state = freshState(); let generation = 0;
if (existsSync(STATE_PATH)) {
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    state = normalizeState(raw);
    if (raw.version !== state.version) log('[state] definisi play lama dibuang, sampel filter baru mulai bersih (reset setara wajib)');
  } catch (e) {
    try { renameSync(STATE_PATH, `${STATE_PATH}.corrupt-${Date.now()}`); } catch {}
    log('[state] gagal baca, salinan rusak disimpan, mulai bersih:', e.message);
  }
}
function save() {
  try { mkdirSync(dirname(STATE_PATH), { recursive: true }); writeFileSync(`${STATE_PATH}.tmp`, JSON.stringify(state)); renameSync(`${STATE_PATH}.tmp`, STATE_PATH); }
  catch (e) { log('[state] gagal simpan (bot lanjut):', e.message); }
}
function journal(entry) {
  try {
    mkdirSync(dirname(LOG_PATH), { recursive: true });
    try { if (statSync(LOG_PATH).size > 10 * 1024 * 1024) renameSync(LOG_PATH, `${LOG_PATH}.1`); } catch {}
    appendFileSync(LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) { log('[jurnal] gagal tulis (bot lanjut):', e.message); }
}
async function quote(args) {
  const q = await jupiterQuote(args);
  if (!q.skipped) {
    state.feed.jupiter.checks += 1;
    if (q.ok) state.feed.jupiter.ok += 1;
    else { state.feed.jupiter.failed += 1; state.feed.jupiter.lastError = q.error || q.skipped; }
  }
  return q;
}
function recordSignal(rec) {
  rollDay(state); state.signalsToday += 1;
  state.signals.push(rec);
  if (state.signals.length > 300) state.signals = state.signals.slice(-300);
  journal({ type: 'signal', ...rec });
}
function maybeFinalize(pos) {
  if (!positionDone(pos)) return;
  const rec = finalizePosition(state, pos);
  if (rec) {
    log(`[close] ${rec.symbol} ${rec.exitReason} net ${rec.netPct.toFixed(2)}% PnL ${rec.pnlSol.toFixed(4)} SOL hold ${rec.holdSec}dtk peak ${rec.peakMultiple.toFixed(2)}x`);
    journal({ type: 'close', ...rec });
  }
}
async function sellPosition(pos, sellRaw, reason, proceedsKnown = null) {
  const gen = generation;
  let proceedsSol = proceedsKnown;
  if (proceedsSol == null) {
    const q = await quote({ mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol, tokenAmountRaw: sellRaw });
    if (gen !== generation) return null;
    if (!q.ok) {
      pos.exitPending = { reason, sellRaw, error: q.error || q.skipped, attempts: (pos.exitPending?.attempts || 0) + 1, since: pos.exitPending?.since || Date.now() };
      log(`[exit] ${pos.symbol} quote gagal (${reason}), retry poll posisi: ${q.error || q.skipped}`);
      save(); return null;
    }
    proceedsSol = q.proceedsSol;
  }
  applySell(pos, sellRaw, proceedsSol, reason);
  log(`[exit] ${pos.symbol} ${reason} proceeds ${proceedsSol.toFixed(4)} SOL sisa raw ${pos.remainingRaw}`);
  journal({ type: 'sell', mint: pos.mint, reason, sellRaw, proceedsSol });
  maybeFinalize(pos); save();
  return proceedsSol;
}

// Discovery: GMGN market rank 1h + gerbang lokal persis filter user
// (MC $100k-1,5M, liquidity >=$50k, age >=30mnt, top10 <=32%,
// dev <=5%, bundlers <=15%; tidak terukur = tolak), lalu trigger buy
// user dari kline 1m GMGN: volume15m >=$6k, harga tidak turun >12%
// dalam 10mnt, aktivitas beli masih berjalan (proksi volume terarah
// 5mnt [Kita], lihat config). Lolos filter+trigger = usulan entry
// paper, dibuka bila posisi belum penuh dan quote entry Jupiter sah.
// Semua kandidat tercatat funnel; yang ditolak tidak dibuka diam-diam.
let discovering = false;
async function discoveryCycle() {
  if (discovering) return;
  discovering = true;
  const gen = generation;
  try {
    const now = Date.now(); rollDay(state);
    const { candidates, meta } = await fetchRank(now);
    if (gen !== generation) return;
    state.feed.gmgn = gmgnStats();
    const funnel = { at: now, discovery: candidates.length, evaluated: 0, triggerChecked: 0, passed: 0, opened: 0, rejects: {}, gmgn: meta };
    const signalFields = (c) => ({
      marketCapUsd: c.marketCapUsd, liquidityUsd: c.liquidityUsd,
      ageMin: ageMin(c, Date.now()), top10Rate: c.top10Rate,
      devRate: c.devRate, bundlerRate: c.bundlerRate,
      holderCountGmgn: c.holderCountGmgn, volume1hUsd: c.volume1hUsd,
    });
    const reject = (c, reasons, extra = {}, cacheMin = CONFIG.rejectCacheMin) => {
      for (const r of reasons) funnel.rejects[r] = (funnel.rejects[r] || 0) + 1;
      recordSignal({ at: Date.now(), mint: c.mint, symbol: c.symbol, opened: false, reasons, ...signalFields(c), ...extra });
      // Cache tolak trigger lebih pendek (1 mnt) supaya trigger yang
      // baru menyala tidak tertahan cache filter 5 menit.
      state.rejectCache[c.mint] = Date.now() - (CONFIG.rejectCacheMin - cacheMin) * 60_000;
    };
    const sorted = [...candidates].sort((a, b) => (b.volume1hUsd || 0) - (a.volume1hUsd || 0));
    for (const c of sorted) {
      if (gen !== generation) return;
      if (state.open.some(p => p.mint === c.mint) || state.seenMints[c.mint]) { funnel.rejects.sudah_pernah_entry = (funnel.rejects.sudah_pernah_entry || 0) + 1; continue; }
      const cachedReject = state.rejectCache[c.mint];
      if (cachedReject && Date.now() - cachedReject < CONFIG.rejectCacheMin * 60_000) { funnel.rejects.cache_tolak = (funnel.rejects.cache_tolak || 0) + 1; continue; }
      funnel.evaluated += 1;
      const gateReasons = filterGate(c, Date.now());
      if (gateReasons.length) { reject(c, gateReasons); continue; }
      if (state.open.length >= CONFIG.maxPositions) { reject(c, ['posisi_penuh'], {}, 1); continue; }
      if (funnel.triggerChecked >= CONFIG.maxTriggerChecksPerCycle) { funnel.rejects.antre_cek_trigger = (funnel.rejects.antre_cek_trigger || 0) + 1; continue; }
      funnel.triggerChecked += 1;
      const trigger = await fetchTrigger(c.mint, Date.now());
      if (gen !== generation) return;
      state.feed.gmgn = gmgnStats();
      if (!trigger) { reject(c, ['trigger_tidak_terukur'], {}, 1); continue; }
      if (!trigger.ok) { reject(c, trigger.reasons, { trigger: trigger.metrics }, 1); continue; }
      funnel.passed += 1;
      const reason = `${candidateReason(c, Date.now())} · trigger vol15m $${Math.round(trigger.metrics.volume15mUsd)} · harga10m ${trigger.metrics.priceChange10mPct.toFixed(1)}% · aktivitas beli ${trigger.metrics.activeMin}/5 mnt hijau $${Math.round(trigger.metrics.upAmountUsd)}>=merah $${Math.round(trigger.metrics.downAmountUsd)}`;
      const entryQuote = await quote({ mint: c.mint, side: 'entry', sizeSol: CONFIG.sizeSol });
      if (gen !== generation) return;
      if (!entryQuote.ok) {
        reject(c, [entryQuote.skipped === 'tanpa_key' ? 'quote_entry_tanpa_key' : 'quote_entry_gagal']);
        log(`[signal] ${c.symbol} lolos filter tapi TIDAK dibuka: quote entry ${entryQuote.error || entryQuote.skipped}`);
        continue;
      }
      const pos = openPosition(state, { candidate: c, entryQuote, reason, trigger: trigger.metrics });
      recordSignal({ at: Date.now(), mint: c.mint, symbol: c.symbol, opened: Boolean(pos), reasons: pos ? [] : ['gagal_buka'], reason, trigger: trigger.metrics, sizeSol: CONFIG.sizeSol, ...signalFields(c) });
      if (pos) {
        funnel.opened += 1;
        log(`[open] PAPER ${pos.symbol} ${pos.mint} ${reason} size ${CONFIG.sizeSol} SOL exit TP1 +35% jual 50%, TP2 +70% jual 30%, SL ${CONFIG.stopLossPct}%`);
        journal({ type: 'open', ...pos });
      }
    }
    state.feed.lastCycleAt = Date.now();
    state.feed.lastFunnel = funnel;
    state.feed.lastError = meta.error || null;
    log(`[funnel] discovery ${funnel.discovery} dievaluasi ${funnel.evaluated} cekTrigger ${funnel.triggerChecked} lolos ${funnel.passed} dibuka ${funnel.opened} tolak ${JSON.stringify(funnel.rejects)}${meta.skipped ? ` gmgn=${meta.skipped} cooldown ${meta.cooldownSec}dtk` : ''}${meta.error ? ` error=${meta.error}` : ''}${!meta.enabled ? ` gmgn_mati=${meta.reason}` : ''}`);
    save();
  } catch (e) {
    state.feed.lastError = e.message;
    log('[discovery] gagal siklus (bot lanjut):', e.message);
    save();
  } finally { discovering = false; }
}

// Poll posisi: quote jual sisa tiap 10dtk untuk multiple.
// Exit quote gagal = pending retry, tidak
// ditutup harga karangan; no-route berulang lewat time-stop+5mnt
// ditutup proceeds 0 berlabel (rug/no-route), bukan harga tebakan.
let polling = false;
async function pollPositions() {
  if (polling || !state.open.length) return;
  polling = true;
  const gen = generation;
  try {
    for (const pos of [...state.open]) {
      if (gen !== generation) return;
      const q = await quote({ mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol, tokenAmountRaw: pos.remainingRaw });
      if (gen !== generation) return;
      const ageSec = (Date.now() - pos.openedAt) / 1000;
      if (!q.ok) {
        const attempts = (pos.exitPending?.attempts || 0) + 1;
        pos.exitPending = { reason: pos.exitPending?.reason || 'quote_exit_gagal', sellRaw: pos.remainingRaw, error: q.error || q.skipped, attempts, since: pos.exitPending?.since || Date.now() };
        if (attempts >= 3 && ageSec >= (CONFIG.maxHoldMin + 5) * 60 && q.status === 400) {
          log(`[exit] ${pos.symbol} no-route berulang lewat time-stop, tutup proceeds 0`);
          await sellPosition(pos, pos.remainingRaw, 'no_route_proceeds_0', 0);
        } else {
          log(`[exit] ${pos.symbol} quote sisa gagal, retry: ${q.error || q.skipped}`);
        }
        continue;
      }
      const multiple = q.proceedsSol / (pos.sizeSol * remainingFraction(pos));
      const decision = exitDecision(pos, multiple, Date.now());
      if (!decision) { pos.exitPending = null; continue; }
      const sellRaw = decision.fractionOfRemaining != null
        ? rawFractionOf(pos.remainingRaw, decision.fractionOfRemaining)
        : rawFractionOf(pos.entryQuote.tokenAmountRaw, Math.min(decision.fractionOfOriginal, remainingFraction(pos)));
      // Jual seluruh sisa: pakai proceeds quote poll ini persis.
      // Parsial TP: quote ulang jumlah persisnya di sellPosition.
      await sellPosition(pos, sellRaw, decision.reason, sellRaw === pos.remainingRaw ? q.proceedsSol : null);
    }
    save();
  } finally { polling = false; }
}
function resetData() {
  generation += 1;
  const feed = state.feed;
  state = freshState(); state.feed = feed; state.lastResetAt = Date.now();
  save(); journal({ type: 'reset_data' });
  log('[reset] data filter baru direset dari Mini App');
}
async function demo() {
  const s = freshState();
  const pos = openPosition(s, {
    candidate: { mint: 'DemoMint1111111111111111111111111111111111', symbol: 'DEMO', marketCapUsd: 500000, liquidityUsd: 120000, holderCountGmgn: 900, top10Rate: 0.2, devRate: 0.01, bundlerRate: 0.05, volume1hUsd: 200000, createdAt: Date.now() - 3600_000 },
    entryQuote: { tokenAmount: 100, tokenAmountRaw: '100000000', impliedSolPerToken: 0.0005, router: 'demo' },
    reason: 'demo lolos filter',
  });
  let d = exitDecision(pos, 1.4, pos.openedAt + 60_000);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, d.fractionOfOriginal), 0.035, d.reason);
  d = exitDecision(pos, 1.8, pos.openedAt + 120_000);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, d.fractionOfOriginal), 0.027, d.reason);
  d = exitDecision(pos, 1.4, pos.openedAt + 180_000);
  applySell(pos, pos.remainingRaw, 0.014, d.reason);
  const rec = finalizePosition(s, pos);
  console.log('[demo] exit', rec.exitReason, 'net', rec.netPct.toFixed(2) + '%', 'saldo', s.balanceSol.toFixed(4));
  if (d.reason !== 'trailing' || !rec) process.exit(1);
  console.log('[demo] PASS');
}
const mode = process.argv[2];
if (mode === '--demo') await demo();
else if (mode === '--smoke') {
  const status = gmgnStatus();
  console.log('[smoke] GMGN', status.enabled ? 'AKTIF' : `mati (${status.reason})`, '· Jupiter quote', CONFIG.jupiterQuoteEnabled ? 'AKTIF' : 'tanpa key');
  if (status.enabled) {
    const { candidates, meta } = await fetchRank(Date.now());
    console.log('[smoke] rank discovery', candidates.length, 'meta', JSON.stringify(meta));
    for (const c of candidates.slice(0, 5)) console.log('[smoke] kandidat', c.symbol, c.mint, 'gate', filterGate(c).join(',') || 'lolos-filter');
  }
  console.log('[smoke] PASS');
} else {
  const gmgn = gmgnStatus();
  log(`[overlap] PAPER dipaksa, tanpa jalur live. FILTER BARU menggantikan semua filter trenches 16 Des 2026: MC $100k-1,5M, liquidity >=$50k, age >=30mnt, top10 <=32%, dev <=5%, bundlers <=15%, trigger volume15m >=$6k + harga tidak turun >12%/10mnt + aktivitas beli berjalan, tidak terukur ditolak; entry paper ${CONFIG.sizeSol} SOL maks ${CONFIG.maxPositions}; TP1 +35% jual 50%, TP2 +70% jual 30%, sisa trailing ${CONFIG.trailPct}% [Kita], SL ${CONFIG.stopLossPct}%, time-stop ${CONFIG.maxHoldMin / 60} jam [Kita]; modal paper ${CONFIG.paperBalanceSol} SOL; RESET sampel wajib`);
  log(gmgn.enabled ? '[gmgn] market rank 1h + kline trigger AKTIF (prefilter server + gerbang lokal + trigger volume15m/harga10m/aktivitas beli)' : `[gmgn] MATI (${gmgn.reason}): discovery tidak jalan, posisi tidak dibuka`);
  log(CONFIG.jupiterQuoteEnabled ? '[jupiter] fill paper quote AKTIF (entry token amount, exit proceeds)' : '[jupiter] JUPITER_API_KEY kosong: posisi TIDAK dibuka tanpa quote entry');
  startMiniApp(() => state, resetData);
  discoveryCycle();
  setInterval(discoveryCycle, CONFIG.discoveryPollSec * 1000);
  setInterval(pollPositions, CONFIG.positionPollSec * 1000);
}
