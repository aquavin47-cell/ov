import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { fetchTrenches, fetchVolume5m, trenchesGate, gmgnStatus, gmgnStats } from './gmgn.js';
import { fetchActiveHolders } from './holders.js';
import { jupiterQuote } from './jupiter.js';
import { freshState, normalizeState, rollDay, openPosition, rawFractionOf, remainingFraction, applySell, exitDecision, positionDone, finalizePosition } from './paper.js';
import { startMiniApp } from './miniapp.js';

// Bot trenches fresh pump.fun menggantikan total AZ1S 16 Des 2026.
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
    if (raw.version !== state.version) log('[state] definisi play lama dibuang, sampel trenches mulai bersih (reset setara wajib)');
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

// Discovery: trenches new_creation Pump.fun + filter server GMGN,
// gerbang lokal, volume5m kline, holders aktif on-chain, quote entry.
// Semua kandidat tercatat funnel; yang ditolak tidak dibuka diam-diam.
let discovering = false;
async function discoveryCycle() {
  if (discovering) return;
  discovering = true;
  const gen = generation;
  try {
    const now = Date.now(); rollDay(state);
    const { candidates, meta } = await fetchTrenches(now);
    if (gen !== generation) return;
    state.feed.gmgn = gmgnStats();
    const funnel = { at: now, discovery: candidates.length, evaluated: 0, volumeChecked: 0, holderChecked: 0, passed: 0, opened: 0, rejects: {}, gmgn: meta };
    const reject = (c, reasons) => {
      for (const r of reasons) funnel.rejects[r] = (funnel.rejects[r] || 0) + 1;
      recordSignal({ at: Date.now(), mint: c.mint, symbol: c.symbol, opened: false, reasons, marketCapUsd: c.marketCapUsd, progress: c.progress, holderCountGmgn: c.holderCountGmgn, top10Rate: c.top10Rate, bundlerRate: c.bundlerRate });
      state.rejectCache[c.mint] = Date.now();
    };
    const sorted = [...candidates].sort((a, b) => (b.volume1hUsd || 0) - (a.volume1hUsd || 0));
    for (const c of sorted) {
      if (gen !== generation) return;
      if (state.open.some(p => p.mint === c.mint) || state.seenMints[c.mint]) { funnel.rejects.sudah_pernah_entry = (funnel.rejects.sudah_pernah_entry || 0) + 1; continue; }
      const cachedReject = state.rejectCache[c.mint];
      if (cachedReject && Date.now() - cachedReject < CONFIG.rejectCacheMin * 60_000) { funnel.rejects.cache_tolak = (funnel.rejects.cache_tolak || 0) + 1; continue; }
      funnel.evaluated += 1;
      const gateReasons = trenchesGate(c);
      if (gateReasons.length) { reject(c, gateReasons); continue; }
      if (state.open.length >= CONFIG.maxPositions) { reject(c, ['posisi_penuh']); continue; }
      if (funnel.volumeChecked >= CONFIG.maxCandidateChecksPerCycle) { funnel.rejects.antre_cek_volume = (funnel.rejects.antre_cek_volume || 0) + 1; continue; }
      funnel.volumeChecked += 1;
      const volume5mUsd = await fetchVolume5m(c.mint, Date.now());
      if (gen !== generation) return;
      state.feed.gmgn = gmgnStats();
      if (volume5mUsd == null) { reject(c, ['volume5m_tidak_terukur']); continue; }
      if (!(volume5mUsd > CONFIG.minVolume5mUsd)) { reject(c, ['volume5m_<=$5k']); continue; }
      if (funnel.holderChecked >= CONFIG.maxHolderChecksPerCycle) { funnel.rejects.antre_cek_holders = (funnel.rejects.antre_cek_holders || 0) + 1; continue; }
      funnel.holderChecked += 1; state.feed.holderChecks += 1;
      let holders;
      try { holders = await fetchActiveHolders(c.mint); }
      catch (e) { reject(c, ['holders_aktif_tidak_terukur']); log(`[holders] ${c.symbol} gagal hitung on-chain: ${e.message}`); continue; }
      if (gen !== generation) return;
      if (holders.activeHolders < CONFIG.minHoldersActive) { reject(c, ['holders_aktif_<=50']); continue; }
      funnel.passed += 1;
      const entryQuote = await quote({ mint: c.mint, side: 'entry', sizeSol: CONFIG.sizeSol });
      if (gen !== generation) return;
      if (!entryQuote.ok) {
        reject(c, [entryQuote.skipped === 'tanpa_key' ? 'quote_entry_tanpa_key' : 'quote_entry_gagal']);
        log(`[signal] ${c.symbol} lolos filter tapi TIDAK dibuka: quote entry ${entryQuote.error || entryQuote.skipped}`);
        continue;
      }
      const pos = openPosition(state, { candidate: c, entryQuote, volume5mUsd, activeHolders: holders.activeHolders });
      recordSignal({ at: Date.now(), mint: c.mint, symbol: c.symbol, opened: Boolean(pos), reasons: pos ? [] : ['gagal_buka'], marketCapUsd: c.marketCapUsd, progress: c.progress, activeHolders: holders.activeHolders, top10Rate: c.top10Rate, bundlerRate: c.bundlerRate, volume5mUsd });
      if (pos) {
        funnel.opened += 1;
        log(`[open] PAPER trenches ${pos.symbol} MC $${Math.round(c.marketCapUsd || 0)} curve ${c.progress == null ? 'server<40%' : (c.progress * 100).toFixed(1) + '%'} holdersAktif ${holders.activeHolders} top10 ${(c.top10Rate * 100).toFixed(1)}% bundler ${(c.bundlerRate * 100).toFixed(1)}% vol5m $${Math.round(volume5mUsd)} size ${CONFIG.sizeSol} SOL`);
        journal({ type: 'open', ...pos });
      }
    }
    state.feed.lastCycleAt = Date.now();
    state.feed.lastFunnel = funnel;
    state.feed.lastError = meta.error || null;
    log(`[funnel] discovery ${funnel.discovery} dievaluasi ${funnel.evaluated} cekVolume ${funnel.volumeChecked} cekHolders ${funnel.holderChecked} lolos ${funnel.passed} dibuka ${funnel.opened} tolak ${JSON.stringify(funnel.rejects)}${meta.skipped ? ` gmgn=${meta.skipped} cooldown ${meta.cooldownSec}dtk` : ''}${meta.error ? ` error=${meta.error}` : ''}${!meta.enabled ? ` gmgn_mati=${meta.reason}` : ''}`);
    save();
  } catch (e) {
    state.feed.lastError = e.message;
    log('[discovery] gagal siklus (bot lanjut):', e.message);
    save();
  } finally { discovering = false; }
}

// Poll posisi: quote jual sisa tiap 10dtk untuk multiple; volume5m
// dicek ulang tiap 60dtk. Exit quote gagal = pending retry, tidak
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
      if (Date.now() - pos.lastVolumeCheckAt >= CONFIG.volumeCheckSec * 1000) {
        const vol = await fetchVolume5m(pos.mint, Date.now());
        if (gen !== generation) return;
        pos.lastVolumeCheckAt = Date.now();
        if (vol != null) pos.lastVolume5mUsd = vol;
        state.feed.gmgn = gmgnStats();
      }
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
  log('[reset] data trenches direset dari Mini App');
}
async function demo() {
  const s = freshState();
  const pos = openPosition(s, {
    candidate: { mint: 'DemoMint1111111111111111111111111111111111', symbol: 'DEMO', marketCapUsd: 8000, progress: 0.25, holderCountGmgn: 80, top10Rate: 0.2, bundlerRate: 0.1, volume1hUsd: 20000, createdAt: Date.now() },
    entryQuote: { tokenAmount: 100, tokenAmountRaw: '100000000', impliedSolPerToken: 0.0005, router: 'demo' },
    volume5mUsd: 9000, activeHolders: 72,
  });
  let d = exitDecision(pos, 2.1, pos.openedAt + 60_000);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, d.fractionOfOriginal), 0.0315, d.reason);
  d = exitDecision(pos, 4.2, pos.openedAt + 120_000);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, d.fractionOfOriginal), 0.084, d.reason);
  d = exitDecision(pos, 3.0, pos.openedAt + 180_000);
  applySell(pos, pos.remainingRaw, 0.045, d.reason);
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
    const { candidates, meta } = await fetchTrenches(Date.now());
    console.log('[smoke] trenches discovery', candidates.length, 'meta', JSON.stringify(meta));
    for (const c of candidates.slice(0, 5)) console.log('[smoke] kandidat', c.symbol, c.mint, 'gate', trenchesGate(c).join(',') || 'lolos-gate-baris');
  }
  console.log('[smoke] PASS');
} else {
  const gmgn = gmgnStatus();
  log(`[overlap] PAPER dipaksa, tanpa jalur live. PLAY BARU TRENCHES fresh pump.fun menggantikan total AZ1S 16 Des 2026: bonding curve <40%, holders aktif >50, top10 <30%, volume5m >$5k, bundler <=30% bukan wash; entry paper ${CONFIG.sizeSol} SOL maks ${CONFIG.maxPositions}; TP 30% di 2x, 40% di 4x, sisa trailing ${CONFIG.trailPct}%, SL ${CONFIG.stopLossPct}%, volume drop <=${CONFIG.volumeDropRatio * 100}% entry, time-stop ${CONFIG.maxHoldMin}mnt; modal paper ${CONFIG.paperBalanceSol} SOL; RESET sampel wajib`);
  log(gmgn.enabled ? '[gmgn] trenches new_creation Pump.fun AKTIF (filter server + gerbang lokal + kline volume5m + holders on-chain)' : `[gmgn] MATI (${gmgn.reason}): discovery tidak jalan, posisi tidak dibuka`);
  log(CONFIG.jupiterQuoteEnabled ? '[jupiter] fill paper quote AKTIF (entry token amount, exit proceeds)' : '[jupiter] JUPITER_API_KEY kosong: posisi TIDAK dibuka tanpa quote entry');
  startMiniApp(() => state, resetData);
  discoveryCycle();
  setInterval(discoveryCycle, CONFIG.discoveryPollSec * 1000);
  setInterval(pollPositions, CONFIG.positionPollSec * 1000);
}
