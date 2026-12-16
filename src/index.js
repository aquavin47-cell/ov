import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { enrich } from './sources.js';
import { buildShadowLabel } from './shadow.js';
import { evaluatePullback } from './scoring.js';
import { freshState, rollDay, applyPaperTopUp, openBlockReason, openPosition, exitDecision, closePosition, assessPrice, sanitizeState, normalizeState } from './paper.js';
import { createCycleRunner } from './scheduler.js';
import { startMiniApp, funnelText } from './miniapp.js';
import { jupiterQuoteCheck, SOL_MINT } from './jupiter.js';
import { gmgnStatus, fetchGmgnRank, fetchGmgnKline } from './gmgn.js';

// Overlap paper: play pullback token tua GMGN. PAPER dipaksa —
// tidak ada wallet Solana atau jalur live/trading di file mana pun.
// Satu-satunya private key yang dibaca adalah kunci signing Ed25519
// GMGN (read-only API) dari file VPS; itu bukan kunci wallet.

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE_PATH = `${ROOT}/data/state.json`;
const LOG_PATH = `${ROOT}/data/overlap.jsonl`;
const log = (...a) => console.log(new Date().toISOString(), ...a);

let state = freshState();
// Generasi state: reset dari Mini App menaikkan angka ini; siklus poll
// yang sedang jalan dari generasi lama berhenti sebelum menulis/membuka
// posisi ke state baru (reset tidak boleh dibatalkan siklus basi).
let stateGeneration = 0;
if (existsSync(STATE_PATH)) {
  try {
    state = normalizeState(JSON.parse(readFileSync(STATE_PATH, 'utf8')));
    // Karantina trade korup lama (hasil di luar aturan exit, mis. G20
    // +11.929%): ditandai, dikeluarkan dari saldo/expectancy/kesiapan,
    // posisi terbuka sah lanjut — reset manual tidak perlu.
    const clean = sanitizeState(state);
    if (clean.quarantined) {
      log(`[state] ${clean.quarantined} trade korup dikarantina, tidak dihitung ke saldo/expectancy/kesiapan live`);
    }
  }
  catch (e) {
    // State rusak jangan dihapus diam-diam: simpan salinannya untuk
    // audit, baru mulai bersih.
    try { renameSync(STATE_PATH, `${STATE_PATH}.corrupt-${Date.now()}`); } catch {}
    log('[state] gagal baca, salinan rusak disimpan, mulai bersih:', e.message);
  }
}
function save() {
  try {
    mkdirSync(dirname(STATE_PATH), { recursive: true });
    writeFileSync(`${STATE_PATH}.tmp`, JSON.stringify(state));
    renameSync(`${STATE_PATH}.tmp`, STATE_PATH);
    return true;
  } catch (e) { log('[state] gagal simpan (bot lanjut):', e.message); return false; }
}
// Quote Jupiter adalah fill paper: entry gagal = posisi tidak
// dibuka; exit gagal = posisi tetap terbuka dan di-retry poll
// berikutnya. Key kosong -> skipped tanpa request, tidak ada entry.
async function quoteLabel(args) {
  const label = await jupiterQuoteCheck(args);
  if (!label.skipped) {
    state.feed.jupiter ??= { checks: 0, ok: 0, failed: 0, lastCheckAt: null, lastError: null };
    state.feed.jupiter.checks += 1;
    state.feed.jupiter.lastCheckAt = label.at;
    if (label.ok) state.feed.jupiter.ok += 1;
    else {
      state.feed.jupiter.failed += 1;
      state.feed.jupiter.lastError = label.error || label.skipped || 'gagal';
    }
  }
  return label;
}
function logQuote(symbol, label) {
  if (label.skipped === 'tanpa_key') return;
  if (label.ok) {
    log(`[jupiter] ${symbol} ${label.side} selisih quote vs observasi ${label.diffPct >= 0 ? '+' : ''}${label.diffPct.toFixed(2)}% (router ${label.router || '-'}, impact ${label.priceImpactPct.toFixed(2)}%)`);
  } else {
    log(`[jupiter] ${symbol} ${label.side} quote gagal (${label.side === 'entry' ? 'posisi tidak dibuka' : 'exit di-retry, posisi tetap terbuka'}): ${label.error || label.skipped}`);
  }
}
function journal(entry) {
  try {
    mkdirSync(dirname(LOG_PATH), { recursive: true });
    // Rotasi sederhana: jurnal tidak tumbuh sampai memenuhi disk VPS.
    try {
      if (statSync(LOG_PATH).size > 10 * 1024 * 1024) renameSync(LOG_PATH, `${LOG_PATH}.1`);
    } catch {}
    appendFileSync(LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) { log('[jurnal] gagal tulis (bot lanjut):', e.message); }
}

async function pollCandidates() {
  const gen = stateGeneration; rollDay(state);
  const now = Date.now();
  const { candidates, meta, errors } = await fetchGmgnRank(now);
  if (gen !== stateGeneration) return;
  state.feed.polls += 1; state.feed.lastPollAt = now;
  state.feed.lastError = errors.length ? errors.join('; ') : null;
  const funnel = { at: now, discovery: candidates.length, evaluated: 0, passed: 0,
    opened: 0, rejectReasons: {}, gmgn: meta, klineRequests: 0 };
  const countReject = r => { funnel.rejectReasons[r] = (funnel.rejectReasons[r] || 0) + 1; };
  // Prefilter universe+keamanan dulu; kline hanya kandidat yang lolos
  // gerbang murah, maks per siklus supaya rate limit GMGN aman.
  const pre = [];
  for (const c of candidates) {
    const ev0 = evaluatePullback(c, null);
    const hard = ev0.reasons.filter(r => r !== 'kline_kurang');
    if (hard.length) { funnel.evaluated += 1; hard.forEach(countReject); recordSignal(c, ev0, false, hard); }
    else pre.push(c);
  }
  for (const c of pre.slice(0, CONFIG.maxKlinePerCycle)) {
    funnel.klineRequests += 1;
    const candles = await fetchGmgnKline(c.mint, Date.now());
    if (gen !== stateGeneration) return;
    const ev = evaluatePullback(c, candles);
    funnel.evaluated += 1;
    if (!ev.pass) { ev.reasons.forEach(countReject); recordSignal(c, ev, false, ev.reasons); continue; }
    funnel.passed += 1;
    let block = openBlockReason(state, c.mint, Date.now());
    let opened = !block;
    if (opened) {
      // Harga entry segar DexScreener + pair identitas; gagal = tidak buka.
      const fresh = (await enrich([c.mint])).get(c.mint);
      if (gen !== stateGeneration) return;
      if (!fresh?.priceUsd) { opened = false; block = 'harga_entry_tidak_terukur'; }
      else Object.assign(c, { priceUsd: fresh.priceUsd, mcUsd: fresh.mcUsd || c.mcUsd,
        pairAddress: fresh.pairAddress, dexId: fresh.dexId, quoteMint: fresh.quoteMint,
        enrichmentSource: 'dexscreener' });
    }
    if (opened) {
      c.shadow = buildShadowLabel(c, ev);
      c.jupiterEntry = await quoteLabel({ mint: c.mint, side: 'entry',
        sizeSol: CONFIG.sizeSol, observedPriceUsd: c.priceUsd, now: Date.now() });
      if (gen !== stateGeneration) return;
      logQuote(c.symbol, c.jupiterEntry);
      if (!c.jupiterEntry.ok) { opened = false; block = c.jupiterEntry.skipped === 'tanpa_key' ? 'quote_entry_tanpa_key' : 'quote_entry_gagal'; }
      else { block = openBlockReason(state, c.mint, Date.now()); opened = !block; }
    }
    recordSignal(c, ev, opened, opened ? [] : [block]);
    if (opened) {
      const pos = openPosition(state, c, ev, Date.now());
      if (pos) { funnel.opened += 1; save(); journal({ type: 'open', ...pos }); }
      else countReject('gagal_buka_paper');
    } else if (block) countReject(block);
  }
  if (pre.length > CONFIG.maxKlinePerCycle) countReject('kline_anggaran_siklus');
  state.feed.lastFunnel = funnel;
  log(`[funnel] ${funnelText(funnel)}`);
  save();
}
function recordSignal(c, ev, opened, reasons) {
  // Semua kandidat tercatat (lolos maupun ditolak) untuk audit funnel.
  state.signalsToday += 1;
  const rec = { at: Date.now(), mint: c.mint, symbol: c.symbol, sources: c.sources,
    mcUsd: Math.round(c.mcUsd || 0), ageHours: c.ageHours == null ? null : Math.round(c.ageHours),
    depthPct: ev.depthPct ?? null, support: ev.support ?? null,
    security: c.security ?? null, reasons, opened,
    shadow: c.shadow || buildShadowLabel(c, ev) };
  state.signals.push(rec);
  if (state.signals.length > 300) state.signals = state.signals.slice(-300);
  journal({ type: 'signal', ...rec });
  log(`[signal] ${c.symbol} pullback ${ev.depthPct == null ? 'tidak_terukur' : ev.depthPct.toFixed(1) + '%'} -> ${opened ? 'BUKA paper' : reasons.join(',')}`);
}

// Exit paper: pemicu dari harga observasi, fill dari quote Jupiter
// menjual token amount entry persis. Quote gagal/tidak sah TIDAK
// menutup posisi dengan harga karangan: posisi ditandai exitPending
// dan di-retry tiap poll posisi. Satu-satunya penutupan tanpa quote
// adalah terminalZero — quote tanpa rute (HTTP 400) berulang sampai
// lewat hold maks + grace, token tidak bisa dijual, proceeds 0.
async function closeWithQuote(pos, priceUsd, mcUsd, reason, now, stale = false) {
  if (!pos.tokenAmountRaw) {
    // Posisi definisi lama sebelum fill quote: token amount tidak
    // diketahui, exit jujur tidak bisa dihitung. Jangan mengarang;
    // reset sampel wajib sesudah deploy definisi ini.
    pos.exitPending = { reason, since: pos.exitPending?.since ?? now, attempts: pos.exitPending?.attempts ?? 0, error: 'posisi_lama_tanpa_quote_entry_reset_wajib', stale };
    log(`[posisi] ${pos.symbol} exit tertahan: posisi lama tanpa quote entry, reset sampel wajib`);
    return null;
  }
  const label = await quoteLabel({
    mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol,
    observedPriceUsd: priceUsd,
    tokenAmount: pos.tokenAmount ?? null,
    tokenAmountRaw: pos.tokenAmountRaw,
    entryPriceUsd: pos.entryPriceUsd, now,
  });
  logQuote(pos.symbol, label);
  if (label.ok) {
    const closed = closePosition(state, pos, priceUsd, mcUsd, reason, now, label);
    if (closed && stale) closed.stalePrice = true;
    if (closed) { save(); journal({ type: 'close', ...closed }); }
    return closed;
  }
  const attempts = (pos.exitPending?.attempts ?? 0) + 1;
  const since = pos.exitPending?.since ?? now;
  pos.exitPending = { reason, since, attempts, error: label.error || label.skipped || 'quote_exit_gagal', stale };
  const overdue = now - pos.openedAt >= (CONFIG.maxHoldMin + CONFIG.staleExitGraceMin) * 60_000;
  if (label.status === 400 && attempts >= 3 && overdue) {
    const fill = {
      side: 'exit', at: now, source: 'jupiter_quote', ok: false,
      terminalZero: true, proceedsSol: 0, attempts,
      error: 'quote exit tanpa rute berulang melewati grace; proceeds 0',
    };
    const closed = closePosition(state, pos, priceUsd, mcUsd, reason, now, fill);
    if (closed) {
      closed.stalePrice = stale;
      closed.quoteExitTerminalZero = true;
      save(); journal({ type: 'close', ...closed });
      log(`[close] ${closed.symbol} ${reason} TANPA RUTE quote exit x${attempts}, proceeds 0 net ${closed.netPct.toFixed(2)}% PnL ${closed.pnlSol.toFixed(4)} SOL`);
    }
    return closed;
  }
  journal({ type: 'exit_pending', mint: pos.mint, symbol: pos.symbol, reason, attempts, error: pos.exitPending.error });
  return null;
}

async function pollPositions() {
  const gen = stateGeneration;
  if (!state.open.length) return;
  const now = Date.now();
  // Pair entry diprioritaskan: harga posisi tidak berganti pool diam-diam.
  const preferred = new Map(state.open.map(p => [p.mint, p.pairAddress]));
  const enriched = await enrich(state.open.map(p => p.mint), null, preferred);
  if (gen !== stateGeneration) return;
  // Posisi diproses paralel (maks 3, mint berbeda): quote exit satu
  // posisi yang lambat tidak menunda exit posisi lain. Close
  // idempoten di paper.js; reset di tengah membuat closePosition
  // mengembalikan null untuk posisi generasi lama.
  await Promise.all([...state.open].map(async (pos) => {
    const e = enriched.get(pos.mint);
    const overdue = now - pos.openedAt
      >= (CONFIG.maxHoldMin + CONFIG.staleExitGraceMin) * 60_000;
    if (pos.exitPending) {
      // Pemicu exit sudah menyala, quote sebelumnya gagal: retry
      // quote tiap poll. Harga observasi segar dipakai untuk sanity
      // selisih bila ada; bila tidak, harga sah terakhir.
      const price = e?.priceUsd || pos.lastPriceUsd || pos.entryPriceUsd;
      const closed = await closeWithQuote(pos, price, e?.mcUsd ?? pos.lastMcUsd,
        pos.exitPending.reason, now, pos.exitPending.stale);
      if (closed) log(`[close] ${closed.symbol} ${closed.exitReason} net ${closed.netPct.toFixed(2)}% (observasi ${closed.observedPct.toFixed(2)}%, proceeds ${closed.proceedsSol.toFixed(4)} SOL) PnL ${closed.pnlSol.toFixed(4)} SOL`);
      return;
    }
    if (!e?.priceUsd) {
      // Tanpa harga observasi: pemicu tidak bisa dinilai. Lewat hold
      // maks + grace, exit time-stop dicoba lewat quote (fill tetap
      // proceeds quote, bukan harga karangan) berlabel stale.
      if (overdue) {
        const closed = await closeWithQuote(pos, pos.lastPriceUsd || pos.entryPriceUsd,
          pos.lastMcUsd, 'time_stop', now, true);
        if (closed) log(`[close] ${closed.symbol} time_stop STALE net ${closed.netPct.toFixed(2)}% (proceeds ${closed.proceedsSol.toFixed(4)} SOL) PnL ${closed.pnlSol.toFixed(4)} SOL`);
      }
      return;
    }
    // Sanity dulu: lonjakan liar satu poll tidak menyentuh peak/PnL
    // sebelum terkonfirmasi poll berikutnya.
    const sanity = assessPrice(pos, e.priceUsd, e.mcUsd, now);
    if (!sanity.accepted) {
      log(`[posisi] ${pos.symbol} harga tersangka ditahan (${sanity.reason}, rasio ${sanity.ratio?.toFixed(2)}x, pair ${e.pairAddress || '-'} vs entry ${pos.pairAddress || '-'})`);
      journal({ type: 'price_suspect', mint: pos.mint, symbol: pos.symbol, reason: sanity.reason, ratio: sanity.ratio, priceUsd: e.priceUsd, mcUsd: e.mcUsd, pairAddress: e.pairAddress ?? null, entryPairAddress: pos.pairAddress ?? null });
      if (overdue) {
        const closed = await closeWithQuote(pos, pos.lastPriceUsd || pos.entryPriceUsd,
          pos.lastMcUsd, 'time_stop', now, true);
        if (closed) log(`[close] ${closed.symbol} time_stop STALE (harga tersangka tak terkonfirmasi) net ${closed.netPct.toFixed(2)}% (proceeds ${closed.proceedsSol.toFixed(4)} SOL) PnL ${closed.pnlSol.toFixed(4)} SOL`);
      }
      return;
    }
    if (sanity.reason === 'lonjakan_terkonfirmasi') {
      log(`[posisi] ${pos.symbol} gerak harga terkonfirmasi dua poll, diterima sebagai pemicu; fill dari quote exit`);
    }
    pos.lastPriceUsd = e.priceUsd;
    if (e.mcUsd && !sanity.mcSuspect) pos.lastMcUsd = e.mcUsd;
    // Harga native hanya sah sebagai basis SOL bila quote pair ini
    // SOL; pair quote lain jatuh ke basis implisit quote USD.
    const priceNativeSol = e.quoteMint === SOL_MINT ? e.priceNative : null;
    const d = exitDecision(pos, e.priceUsd, now, CONFIG, priceNativeSol);
    if (d.exit) {
      const closed = await closeWithQuote(pos, e.priceUsd, e.mcUsd, d.reason, now);
      if (closed) log(`[close] ${closed.symbol} ${closed.exitReason} net ${closed.netPct.toFixed(2)}% (observasi ${closed.observedPct.toFixed(2)}%, proceeds ${closed.proceedsSol.toFixed(4)} SOL) PnL ${closed.pnlSol.toFixed(4)} SOL`);
    }
  }));
  if (gen === stateGeneration) save();
}

function resetData() {
  const feed = state.feed;
  stateGeneration += 1;
  state = freshState();
  state.feed = feed;
  state.lastResetAt = Date.now();
  save();
  journal({ type: 'reset_data' });
  log('[reset] data paper direset dari Mini App');
}

async function demo() {
  const s = freshState();
  const candles = [];
  const base = Math.floor(Date.now() / 1000) - 120 * 900;
  for (let i = 0; i < 120; i++) {
    let close = 2; // high 24j 2, support 1
    if (i >= 72) close = 1.02 + (i % 10 === 0 ? 0.1 : 0);
    candles.push({ time: base + i * 900, open: close, high: close * 1.01,
      low: i >= 72 && i % 8 === 0 ? 1 : close * 0.99, close });
  }
  candles[119] = { ...candles[119], open: 1.0, low: 1.0, close: 1.03, high: 1.04 };
  const c = { mint: 'DemoMint1111111111111111111111111111111111', symbol: 'DEMO',
    priceUsd: 1.03, mcUsd: 200_000, liquidityUsd: 50_000, volume24Usd: 50_000,
    ageHours: 72, migrated: true, sources: ['gmgn_rank24h'],
    security: { renouncedMint: true, renouncedFreeze: true, washTrading: false,
      honeypot: null, top10Pct: 15, devPct: 0, bundlerPct: 0, insiderPct: 0 },
    shadow: { smartDegenCount: 0, renownedCount: 0, feeClaim: null } };
  const ev = evaluatePullback(c, candles);
  c.shadow = buildShadowLabel(c, ev);
  c.jupiterEntry = { ok: true, side: 'entry', tokenAmount: 1000,
    tokenAmountRaw: '1000000000', decimals: 6, impliedPriceUsd: 1.03, diffPct: 0 };
  const pos = openPosition(s, c, ev);
  const d = exitDecision(pos, 1.03 * 1.31);
  const closed = closePosition(s, pos, 1.03 * 1.31, 262_000, d.reason, Date.now(), {
    ok: true, side: 'exit', proceedsSol: 0.065, impliedPriceUsd: 1.03 * 1.3, diffPct: 0 });
  console.log('[demo] pullback', ev.depthPct?.toFixed(1) + '%', 'support', ev.support,
    'close', closed.exitReason, 'net', closed.netPct.toFixed(2) + '%');
  if (!ev.pass || closed.exitReason !== 'tp') process.exit(1);
  console.log('[demo] PASS');
}
async function smoke() {
  const { candidates, meta, errors } = await fetchGmgnRank(Date.now());
  console.log('[smoke] gmgn rank', meta, 'kandidat', candidates.length, 'errors', errors);
  if (!meta.enabled) { console.log('[smoke] GMGN mati, smoke discovery dilewati'); return; }
  console.log('[smoke] PASS');
}
const mode = process.argv[2];
if (mode === '--demo') { await demo(); }
else if (mode === '--smoke') { await smoke(); }
else {
  const paperTopUp = applyPaperTopUp(state);
  if (paperTopUp) {
    if (save()) journal({ type: 'paper_top_up', ...paperTopUp });
    log(`[overlap] top-up modal paper +${paperTopUp.amountSol} SOL tercatat satu kali (bukan PnL): saldo ${paperTopUp.balanceBeforeSol.toFixed(4)} -> ${paperTopUp.balanceAfterSol.toFixed(4)} SOL, modal paper ${paperTopUp.paperCapitalSol} SOL`);
  }
  log(`[overlap] PAPER dipaksa, tanpa jalur live. PLAY BARU pullback token tua GMGN menggantikan total trenches/momentum 16 Des 2026: rank24h umur>=${CONFIG.minAgeHours}jam MC $${CONFIG.mcMinUsd}-${CONFIG.mcMaxUsd} liq>=$${CONFIG.minLiquidityUsd} vol24>=$${CONFIG.minVolume24Usd}, pullback ${CONFIG.pullbackMinPct}-${CONFIG.pullbackMaxPct}% high24 kline 15m + support>=2 sentuhan + bounce hijau, TP +${CONFIG.tpPct}% SL ${CONFIG.slPct}% time-stop 24jam cooldown 24jam, modal paper ${CONFIG.paperBalanceSol} SOL size ${CONFIG.sizeSol} maks ${CONFIG.maxPositions}; RESET sampel wajib, jangan campur sampel play lama`);
  const gmgnBoot = gmgnStatus();
  log(gmgnBoot.enabled
    ? '[gmgn] rank24h + kline 15m AKTIF sebagai discovery pullback; gerbang keamanan top10<=30% dev<=3% bundler<=30% insider<=5% renounced bukan wash; smart/KOL/fee claim label shadow saja'
    : `[gmgn] mati (${gmgnBoot.reason}): discovery pullback tidak jalan, posisi terbuka tetap dipantau`);
  log(CONFIG.jupiterQuoteEnabled
    ? '[jupiter] fill paper dari quote Jupiter AKTIF: entry token amount quote, exit proceeds quote, DexScreener hanya pemicu, biaya sisa 1%'
    : '[jupiter] JUPITER_API_KEY kosong: posisi TIDAK dibuka tanpa quote entry');
  log(`[overlap] poll kandidat tiap ${CONFIG.pollSec}dtk, poll posisi jalur terpisah tiap ${CONFIG.positionPollSec}dtk, pemicu exit dari harga fill entry quote`);
  startMiniApp(() => state, resetData);
  const onCycleError = (name, e) => { state.feed.lastError = `${name}: ${e.message}`; log(`[${name}] error:`, e.message); };
  const candidateRunner = createCycleRunner(onCycleError);
  const positionRunner = createCycleRunner(onCycleError);
  positionRunner.run('posisi', pollPositions);
  candidateRunner.run('poll', pollCandidates);
  setInterval(() => candidateRunner.run('poll', pollCandidates), CONFIG.pollSec * 1000);
  setInterval(() => positionRunner.run('posisi', pollPositions), CONFIG.positionPollSec * 1000);
}
