import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { parseWalletTx, fetchTx, startWalletStream } from './az1s.js';
import { jupiterQuote } from './jupiter.js';
import { freshState, normalizeState, rollDay, openEpisode, rawFraction, applyArmSell, mechanicalDecision, episodeDone, finalizeEpisode } from './paper.js';
import { startMiniApp } from './miniapp.js';

// Ov DRY-RUN copy AZ1S: posisi paper dibuka mengikuti buy AZ1S, exit
// dry-run, PnL dari fill quote Jupiter. PAPER dipaksa, tanpa jalur
// live/wallet/private key di file mana pun.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE_PATH = `${ROOT}/data/state.json`;
const LOG_PATH = `${ROOT}/data/overlap.jsonl`;
const log = (...a) => console.log(new Date().toISOString(), ...a);
let state = freshState(); let generation = 0;
if (existsSync(STATE_PATH)) {
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    state = normalizeState(raw);
    if (raw.version !== state.version) log('[state] definisi play lama dibuang, sampel dry-run AZ1S mulai bersih (reset setara wajib)');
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
async function sellArm(pos, armName, sellRaw, reason, hisPrice = null) {
  const gen = generation;
  const q = await quote({ mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol, tokenAmountRaw: sellRaw, hisPriceSolPerToken: hisPrice });
  if (gen !== generation) return null;
  if (!q.ok) {
    pos.arms[armName].exitPending = { reason, sellRaw, error: q.error || q.skipped, attempts: (pos.arms[armName].exitPending?.attempts || 0) + 1, since: pos.arms[armName].exitPending?.since || Date.now() };
    log(`[exit] ${pos.symbol} lengan ${armName} quote gagal (${reason}), retry poll posisi: ${q.error || q.skipped}`);
    save(); return null;
  }
  applyArmSell(pos, armName, sellRaw, q.proceedsSol, reason);
  log(`[exit] ${pos.symbol} lengan ${armName} ${reason} proceeds ${q.proceedsSol.toFixed(4)} SOL sisa raw ${pos.arms[armName].remainingRaw}`);
  journal({ type: 'arm_sell', mint: pos.mint, arm: armName, reason, sellRaw, proceedsSol: q.proceedsSol });
  maybeFinalize(pos); save();
  return q;
}
function maybeFinalize(pos) {
  if (!episodeDone(pos)) return;
  const rec = finalizeEpisode(state, pos);
  if (rec) {
    log(`[close] ${rec.symbol} mirror net ${rec.netPct.toFixed(2)}% PnL ${rec.pnlSol.toFixed(4)} SOL · mekanis net ${rec.mekanis.netPct.toFixed(2)}% · selisih entry vs dia ${rec.entryDiffVsHisPct?.toFixed(2)}% · latensi ${rec.latencyMs}ms`);
    journal({ type: 'close', ...rec });
  }
}
async function handleBuy(ev, parsed, receivedAt) {
  const now = Date.now(); rollDay(state);
  const seenAt = state.seenMints[ev.mint];
  const base = { at: now, mint: ev.mint, symbol: ev.mint.slice(0, 4) + '…' + ev.mint.slice(-4), side: 'buy', hisSol: ev.solAmount, signature: parsed.signature };
  if (ev.solAmount < CONFIG.minBuySol) { recordSignal({ ...base, opened: false, reasons: ['buy_dia_di_bawah_0,5_sol'] }); return; }
  if (seenAt && now - seenAt < CONFIG.seenMintWindowMin * 60_000) { recordSignal({ ...base, opened: false, reasons: ['add_dia_diabaikan'] }); return; }
  state.seenMints[ev.mint] = now;
  if (state.open.length >= CONFIG.maxPositions) { recordSignal({ ...base, opened: false, reasons: ['posisi_penuh'] }); save(); return; }
  if (state.balanceSol < CONFIG.sizeSol) { recordSignal({ ...base, opened: false, reasons: ['saldo_paper_kurang'] }); save(); return; }
  const gen = generation;
  const entryQuote = await quote({ mint: ev.mint, side: 'entry', sizeSol: CONFIG.sizeSol, hisPriceSolPerToken: ev.priceSolPerToken });
  if (gen !== generation) return;
  const latencyMs = parsed.blockTime ? receivedAt - parsed.blockTime * 1000 : null;
  if (!entryQuote.ok) {
    recordSignal({ ...base, opened: false, reasons: [entryQuote.skipped === 'tanpa_key' ? 'quote_entry_tanpa_key' : 'quote_entry_gagal'], error: entryQuote.error || entryQuote.skipped });
    log(`[signal] buy dia ${ev.solAmount.toFixed(2)} SOL ${base.symbol} TIDAK dibuka: quote entry ${entryQuote.error || entryQuote.skipped}`);
    save(); return;
  }
  const pos = openEpisode(state, { mint: ev.mint, hisBuy: { ...ev, signature: parsed.signature }, entryQuote, latencyMs, now: Date.now() });
  recordSignal({ ...base, opened: Boolean(pos), reasons: pos ? [] : ['gagal_buka'], entryDiffVsHisPct: entryQuote.diffVsHisPct, latencyMs });
  if (pos) {
    log(`[open] DRY-RUN copy ${pos.symbol} buy dia ${ev.solAmount.toFixed(2)} SOL, entry quote selisih vs dia ${entryQuote.diffVsHisPct?.toFixed(2)}%, latensi stream ${latencyMs}ms, size paper ${CONFIG.sizeSol} SOL`);
    journal({ type: 'open', ...pos });
  }
  save();
}
async function handleSell(ev, parsed) {
  const pos = state.open.find(p => p.mint === ev.mint);
  if (!pos || pos.arms.mirror.closedAt) return;
  const fraction = ev.hisAfter <= ev.hisBefore * 0.05 ? 1 : ev.sellFraction;
  const sellRaw = rawFraction(pos.arms.mirror.remainingRaw, fraction);
  log(`[signal] dia jual ${(fraction * 100).toFixed(0)}% ${pos.symbol}, mirror jual fraksi sama`);
  await sellArm(pos, 'mirror', sellRaw, fraction >= 1 ? 'mirror_exit_dia' : 'mirror_parsial', ev.priceSolPerToken);
}
const seenSigs = new Set();
async function onSignature(sig, receivedAt) {
  if (seenSigs.has(sig)) return;
  seenSigs.add(sig); if (seenSigs.size > 2000) seenSigs.clear();
  try {
    const tx = await fetchTx(sig);
    if (!tx) return;
    state.feed.txFetched += 1; state.feed.lastEventAt = Date.now();
    const parsed = parseWalletTx(tx);
    if (!parsed) return;
    for (const ev of parsed.events) {
      if (ev.side === 'buy') { state.feed.buysSeen += 1; await handleBuy(ev, parsed, receivedAt); }
      else { state.feed.sellsSeen += 1; await handleSell(ev, parsed); }
    }
    save();
  } catch (e) {
    state.feed.lastError = e.message;
    log('[stream] gagal ambil/parse tx:', e.message);
  }
}
// Poll posisi: lengan mekanis dinilai dari quote jual sisa; mirror yang
// exitPending di-retry; time-stop 15mnt kedua lengan.
let polling = false;
async function pollPositions() {
  if (polling || !state.open.length) return;
  polling = true;
  try {
    for (const pos of [...state.open]) {
      const now = Date.now(), ageSec = (now - pos.openedAt) / 1000;
      for (const armName of ['mirror', 'mekanis']) {
        const a = pos.arms[armName];
        if (a.closedAt) continue;
        if (a.exitPending) { await sellArm(pos, armName, a.exitPending.sellRaw, a.exitPending.reason); continue; }
        if (armName === 'mirror' && ageSec >= CONFIG.maxHoldMin * 60) {
          await sellArm(pos, 'mirror', a.remainingRaw, 'time_stop');
        }
      }
      const mech = pos.arms.mekanis;
      if (!mech.closedAt && !mech.exitPending) {
        const gen = generation;
        const q = await quote({ mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol, tokenAmountRaw: mech.remainingRaw });
        if (gen !== generation) return;
        if (q.ok) {
          const remainingFraction = Number(BigInt(mech.remainingRaw)) / Number(BigInt(pos.entryQuote.tokenAmountRaw));
          const multiple = q.proceedsSol / (pos.sizeSol * remainingFraction);
          pos.lastMultiple = multiple;
          const d = mechanicalDecision(pos, multiple, Date.now());
          if (d) {
            const sellRaw = d.fractionOfRemaining != null
              ? rawFraction(mech.remainingRaw, d.fractionOfRemaining)
              : rawFraction(pos.entryQuote.tokenAmountRaw, Math.min(d.fractionOfOriginal, remainingFraction));
            // Pakai proceeds quote poll ini bila menjual seluruh sisa;
            // parsial: quote ulang jumlah persisnya.
            if (sellRaw === mech.remainingRaw) {
              applyArmSell(pos, 'mekanis', sellRaw, q.proceedsSol, d.reason);
              log(`[exit] ${pos.symbol} lengan mekanis ${d.reason} multiple ${multiple.toFixed(2)}x proceeds ${q.proceedsSol.toFixed(4)} SOL`);
              journal({ type: 'arm_sell', mint: pos.mint, arm: 'mekanis', reason: d.reason, sellRaw, proceedsSol: q.proceedsSol });
              maybeFinalize(pos);
            } else await sellArm(pos, 'mekanis', sellRaw, d.reason);
          }
        } else if (ageSec >= CONFIG.maxHoldMin * 60) {
          mech.exitPending = { reason: 'time_stop', sellRaw: mech.remainingRaw, error: q.error || q.skipped, attempts: 1, since: now };
        }
      }
    }
    save();
  } finally { polling = false; }
}
function resetData() {
  generation += 1;
  const feed = state.feed;
  state = freshState(); state.feed = feed; state.lastResetAt = Date.now();
  save(); journal({ type: 'reset_data' });
  log('[reset] data dry-run direset dari Mini App');
}
async function demo() {
  const s = freshState();
  const pos = openEpisode(s, { mint: 'DemoMint1111111111111111111111111111111111', hisBuy: { solAmount: 3.01, priceSolPerToken: 0.001, signature: 'demo' }, entryQuote: { tokenAmount: 45, tokenAmountRaw: '45000000', impliedSolPerToken: 0.05 / 45, diffVsHisPct: 11.1, router: 'demo' }, latencyMs: 1200 });
  applyArmSell(pos, 'mirror', rawFraction(pos.arms.mirror.remainingRaw, 0.5), 0.04, 'mirror_parsial');
  applyArmSell(pos, 'mirror', pos.arms.mirror.remainingRaw, 0.03, 'mirror_exit_dia');
  const d = mechanicalDecision(pos, 2.1, pos.openedAt + 60_000);
  applyArmSell(pos, 'mekanis', rawFraction(pos.entryQuote.tokenAmountRaw, 0.25), 0.026, d.reason);
  applyArmSell(pos, 'mekanis', pos.arms.mekanis.remainingRaw, 0.02, 'cut_15');
  const rec = finalizeEpisode(s, pos);
  console.log('[demo] mirror net', rec.netPct.toFixed(2) + '%', 'mekanis net', rec.mekanis.netPct.toFixed(2) + '%', 'saldo', s.balanceSol.toFixed(4));
  if (d.reason !== 'tp_2x' || !rec) process.exit(1);
  console.log('[demo] PASS');
}
const mode = process.argv[2];
if (mode === '--demo') await demo();
else if (mode === '--smoke') {
  const { startWalletStream: sws } = await import('./az1s.js');
  const stream = sws((sig) => console.log('[smoke] signature dia:', sig));
  setTimeout(() => { console.log('[smoke] stream stats', stream.stats()); stream.stop(); console.log('[smoke] PASS'); }, 15_000);
} else {
  log(`[overlap] PAPER dipaksa, tanpa jalur live. PLAY BARU DRY-RUN copy AZ1S menggantikan total pullback 16 Des 2026: stream logsSubscribe mentions wallet RPC publik, buy dia >=${CONFIG.minBuySol} SOL mint baru -> posisi paper ${CONFIG.sizeSol} SOL fill quote Jupiter, maks ${CONFIG.maxPositions}, adds diabaikan; lengan utama MIRROR exit mengikuti fraksi sell dia masuk saldo/PnL, lengan MEKANIS pembanding cut-15%/90dtk/TP2x3x/trailing/time15mnt tercatat terpisah; modal paper ${CONFIG.paperBalanceSol} SOL; RESET sampel wajib`);
  log(CONFIG.jupiterQuoteEnabled ? '[jupiter] fill dry-run quote AKTIF (entry token amount, exit proceeds, selisih vs fill dia diukur)' : '[jupiter] JUPITER_API_KEY kosong: posisi TIDAK dibuka tanpa quote entry');
  const stream = startWalletStream(onSignature, { log });
  setInterval(() => { const st = stream.stats(); state.feed.streamMessages = st.messages; state.feed.streamBytes = st.bytes; }, 10_000);
  startMiniApp(() => state, resetData);
  setInterval(pollPositions, CONFIG.positionPollSec * 1000);
}
