import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { fetchDiscovery, enrich, rugcheckSecurity, poolHighUsd, gtRateStats, startFeeClaimStream } from './sources.js';
import { buildShadowLabel } from './shadow.js';
import { evaluate, needsHolderMeasurement } from './scoring.js';
import { freshState, rollDay, openBlockReason, openPosition, exitDecision, closePosition, assessPrice, sanitizeState, normalizeState } from './paper.js';
import { createCycleRunner } from './scheduler.js';
import { startMiniApp, funnelText } from './miniapp.js';
import { jupiterQuoteCheck } from './jupiter.js';

// Overlap paper: Charon Degen versi sumber sendiri. PAPER dipaksa —
// tidak ada wallet, private key, atau jalur live di file mana pun.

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
  } catch (e) { log('[state] gagal simpan (bot lanjut):', e.message); }
}
// Label quote Jupiter: dicatat, tidak pernah memblokir/mengubah paper.
// Key kosong -> skipped tanpa request, bot persis seperti sebelumnya.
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
    log(`[jupiter] ${symbol} ${label.side} quote gagal (paper lanjut): ${label.error || label.skipped}`);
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

// Fee claim terakhir per mint, jendela overlap CONFIG.overlapWindowMin.
const feeClaims = new Map();
function onFeeClaim(claim) {
  feeClaims.set(claim.mint, claim);
  state.feed.feeClaims += 1;
  log(`[fee] claim ${claim.distributedSol.toFixed(2)} SOL ${claim.mint.slice(0, 8)}…`);
}

async function pollCandidates() {
  const gen = stateGeneration;
  rollDay(state);
  const gtStart = gtRateStats();
  const discovery = await fetchDiscovery();
  if (gen !== stateGeneration) return; // reset di tengah siklus
  if (discovery.errors?.length) {
    log(`[poll] sumber discovery sebagian gagal: ${discovery.errors.join('; ')}`);
    state.feed.lastError = `discovery sebagian: ${discovery.errors.join('; ')}`;
  }
  const now = Date.now();
  for (const [mint, claim] of feeClaims) {
    if (now - claim.at > CONFIG.overlapWindowMin * 60_000) { feeClaims.delete(mint); continue; }
    const cur = discovery.get(mint) || { sources: new Set(), poolCreatedAt: null };
    // Label overlap dari cache discovery boleh menempel ke kandidat
    // fee claim segar; mint cache-saja tanpa fee claim tidak dievaluasi.
    for (const src of discovery.cachedSources?.get(mint) || []) cur.sources.add(src);
    cur.sources.add('fee_claim');
    discovery.set(mint, cur);
  }
  state.feed.polls += 1;
  state.feed.lastPollAt = now;
  state.feed.lastError = null;

  const mints = [...discovery.keys()];
  // Ringkasan corong per siklus: penolakan massal harus terlihat di log
  // dan Mini App, bukan diam. Alasan dinormalisasi supaya terbaca.
  const funnel = {
    at: now, discovery: mints.length, bySource: {},
    enriched: 0, enrichmentFallback: 0, evaluated: 0, passed: 0, opened: 0,
    rejectReasons: {},
  };
  for (const d of discovery.values()) {
    for (const s of d.sources) funnel.bySource[s] = (funnel.bySource[s] || 0) + 1;
  }
  const countReject = (reason) => {
    const key = reason.startsWith('prescore_') ? 'prescore_kurang'
      : reason.startsWith('momentum_') ? 'momentum_kurang' : reason;
    funnel.rejectReasons[key] = (funnel.rejectReasons[key] || 0) + 1;
  };
  const finishFunnel = () => {
    // Request GeckoTerminal siklus ini terlihat di log/Mini App supaya
    // 429 dan efek anggaran OHLCV bisa diverifikasi, bukan ditebak.
    const gt = gtRateStats();
    funnel.gt = {
      discovery: gt.discoveryRequests - gtStart.discoveryRequests,
      ohlcv: gt.ohlcvRequests - gtStart.ohlcvRequests,
      ohlcvCacheHits: gt.ohlcvCacheHits - gtStart.ohlcvCacheHits,
      skippedBudget: (gt.ohlcvSkippedBudget - gtStart.ohlcvSkippedBudget)
        + (gt.discoverySkippedBudget - gtStart.discoverySkippedBudget),
      skippedCooldown: gt.ohlcvSkippedCooldown - gtStart.ohlcvSkippedCooldown,
      skippedCadence: gt.discoverySkippedCadence - gtStart.discoverySkippedCadence,
      skippedBackoff: gt.discoverySkippedBackoff - gtStart.discoverySkippedBackoff,
      skippedNonPriority: gt.ohlcvSkippedNonPriority - gtStart.ohlcvSkippedNonPriority,
      cachedOnly: discovery.gtMeta?.cachedOnly || 0,
      rateLimited: gt.rateLimited - gtStart.rateLimited,
      cooldownSec: Math.ceil(gt.cooldownRemainingMs / 1000),
    };
    funnel.jupiter = discovery.jupiterMeta || null;
    funnel.universe = discovery.universe || null;
    state.feed.lastFunnel = funnel;
    log(`[funnel] ${funnelText(funnel)}`);
  };
  if (!mints.length) { finishFunnel(); save(); return; }
  const fallbacks = new Map(mints.map(m => [m, discovery.get(m).gt]));
  const enriched = await enrich(mints, fallbacks);
  if (gen !== stateGeneration) return;
  for (const mint of mints) {
    const disc = discovery.get(mint);
    const e = enriched.get(mint);
    if (!e || !e.priceUsd) { countReject('tidak_ter_enrich'); continue; }
    funnel.enriched += 1;
    if (e.enrichmentSource && e.enrichmentSource !== 'dexscreener') funnel.enrichmentFallback += 1;
    const ageBase = Math.min(
      disc.poolCreatedAt || Infinity,
      e.oldestPairAt || Infinity,
    );
    const candidate = {
      mint, symbol: e.symbol, priceUsd: e.priceUsd, mcUsd: e.mcUsd,
      liquidityUsd: e.liquidityUsd, volumeH1Usd: e.volumeH1Usd,
      pcM5: e.pcM5, pcH1: e.pcH1, buysH1: e.buysH1, sellsH1: e.sellsH1,
      ageMin: Number.isFinite(ageBase) ? Math.max(0, (now - ageBase) / 60_000) : null,
      holdersProxy: undefined, // belum diukur
      rugcheck: undefined, // label keamanan shadow, belum diminta
      sources: [...disc.sources],
      pairAddress: e.pairAddress ?? null, dexId: e.dexId ?? null,
      quoteMint: e.quoteMint ?? null, enrichmentSource: e.enrichmentSource || 'dexscreener',
      feeClaimSol: feeClaims.get(mint)?.distributedSol ?? null,
    };
    // RugCheck hanya untuk kandidat yang sudah dekat lolos (hemat request).
    // Yang gugur gerbang lain tidak dihitung holder_tidak_terukur.
    let ev = evaluate(candidate);
    if (needsHolderMeasurement(ev)) {
      // Satu report RugCheck: holder proksi untuk gerbang, field
      // keamanan lain hanya label shadow.
      candidate.rugcheck = await rugcheckSecurity(mint);
      candidate.holdersProxy = candidate.rugcheck?.holdersProxy ?? null;
      ev = evaluate(candidate);
    }
    funnel.evaluated += 1;
    if (ev.pass) funnel.passed += 1;
    else for (const r of ev.reasons) countReject(r);
    let block = ev.pass ? openBlockReason(state, mint, now) : null;
    let opened = ev.pass && !block;
    if (opened) {
      // Harga kandidat berasal dari enrichment awal siklus; loop
      // kandidat berjalan sekuensial dengan await RugCheck/label,
      // jadi harga itu bisa basi puluhan detik saat posisi dibuka.
      // Membuka di harga basi adalah fill yang tidak pernah tersedia.
      // Refresh pair yang sama dan evaluasi ulang tepat sebelum
      // buka; gagal refresh = tidak membuka dari data basi.
      const freshMap = await enrich([mint], null, new Map([[mint, candidate.pairAddress]]));
      if (gen !== stateGeneration) return;
      const fresh = freshMap.get(mint);
      if (!fresh?.priceUsd) {
        opened = false; block = 'harga_entry_basi';
      } else {
        Object.assign(candidate, {
          symbol: fresh.symbol || candidate.symbol, priceUsd: fresh.priceUsd,
          mcUsd: fresh.mcUsd, liquidityUsd: fresh.liquidityUsd,
          volumeH1Usd: fresh.volumeH1Usd, pcM5: fresh.pcM5, pcH1: fresh.pcH1,
          buysH1: fresh.buysH1, sellsH1: fresh.sellsH1,
          pairAddress: fresh.pairAddress ?? candidate.pairAddress,
          dexId: fresh.dexId ?? candidate.dexId,
          quoteMint: fresh.quoteMint ?? candidate.quoteMint,
          enrichmentSource: fresh.enrichmentSource || candidate.enrichmentSource,
        });
        const ageBaseFresh = Math.min(disc.poolCreatedAt || Infinity, fresh.oldestPairAt || Infinity);
        if (Number.isFinite(ageBaseFresh)) {
          candidate.ageMin = Math.max(0, (Date.now() - ageBaseFresh) / 60_000);
        }
        ev = evaluate(candidate);
        if (!ev.pass) { opened = false; block = 'gugur_refresh_entry'; }
      }
    }
    // Catat sinyal yang relevan saja: lolos, atau overlap >=2 sumber.
    if (ev.pass || candidate.sources.length >= 2) {
      // Label shadow: dicatat, tidak mengubah keputusan di atas.
      // Keamanan RugCheck dan high 60 menit hanya diminta untuk sinyal
      // tercatat (cache di sources.js); gagal = tidak_terukur.
      if (candidate.rugcheck === undefined) {
        candidate.rugcheck = await rugcheckSecurity(mint);
        if (candidate.holdersProxy === undefined) {
          candidate.holdersProxy = candidate.rugcheck?.holdersProxy ?? null;
        }
      }
      // Kandidat lolos diprioritaskan dalam anggaran OHLCV label:
      // labelnya yang menempel ke posisi/trade dan masuk ringkasan
      // shadow. Urutan evaluasi/pembukaan posisi tidak diubah.
      // OHLCV label hanya kandidat lolos (hemat 429); sinyal overlap
      // tidak lolos jarak high-nya tidak_terukur.
      const high = ev.pass
        ? await poolHighUsd(candidate.pairAddress, now, { priority: true })
        : null;
      candidate.shadow = buildShadowLabel(candidate, ev, {
        rugcheck: candidate.rugcheck, high, now,
      });
      // Cek ulang tepat sebelum catat/buka: keadaan bisa berubah
      // selama await label di atas (reset, posisi lain tertutup/buka).
      if (gen !== stateGeneration) return;
      if (opened) {
        block = openBlockReason(state, mint, Date.now());
        opened = !block;
      }
      state.signalsToday += 1;
      const rec = {
        at: now, mint, symbol: candidate.symbol, sources: candidate.sources,
        mcUsd: Math.round(candidate.mcUsd), ageMin: candidate.ageMin && Math.round(candidate.ageMin),
        prescore: ev.prescore, momentum: ev.momentum.score,
        holdersProxy: candidate.holdersProxy ?? null,
        enrichmentSource: e.enrichmentSource || 'dexscreener',
        reasons: ev.pass ? (block ? [block] : []) : ev.reasons, opened,
        shadow: candidate.shadow,
      };
      state.signals.push(rec);
      if (state.signals.length > 300) state.signals = state.signals.slice(-300);
      journal({ type: 'signal', ...rec });
      const sh = candidate.shadow;
      log(`[signal] ${candidate.symbol} ${candidate.sources.join('+')} MC $${Math.round(candidate.mcUsd)} prescore ${ev.prescore} momentum ${ev.momentum.score} -> ${opened ? 'BUKA paper' : rec.reasons.join(',')} [shadow ${sh.sourceKind} jarakHigh60m ${sh.distanceFromHighPct == null ? 'tidak_terukur' : sh.distanceFromHighPct + '%'} topExKnown ${sh.rugcheck.topHolderExKnownPct ?? 'tidak_terukur'} dev ${sh.rugcheck.devPct ?? 'tidak_terukur'} score ${sh.rugcheck.scoreNormalised ?? sh.rugcheck.score ?? 'tidak_terukur'}]`);
    }
    if (opened) funnel.opened += 1;
    else if (block) countReject(block);
    if (opened) {
      const pos = openPosition(state, candidate, ev, Date.now());
      if (!pos) { funnel.opened -= 1; continue; }
      save(); // posisi tercatat sebelum quote lambat/gagal
      pos.jupiterEntry = await quoteLabel({
        mint, side: 'entry', sizeSol: pos.sizeSol,
        observedPriceUsd: candidate.priceUsd, now,
      });
      logQuote(pos.symbol, pos.jupiterEntry);
      journal({ type: 'open', ...pos });
    }
  }
  finishFunnel();
  save();
}

// Tutup paper persis seperti sebelumnya, lalu tempel label quote exit.
// Quote gagal/lambat tidak mengubah hasil paper yang sudah tercatat.
async function closeWithQuote(pos, priceUsd, mcUsd, reason, now, stale = false) {
  const closed = closePosition(state, pos, priceUsd, mcUsd, reason, now);
  if (!closed) return null; // sudah tertutup jalur lain, jangan dobel
  if (stale) closed.stalePrice = true;
  save(); // hasil paper tercatat sebelum quote lambat/gagal
  closed.jupiterExit = await quoteLabel({
    mint: pos.mint, side: 'exit', sizeSol: pos.sizeSol,
    observedPriceUsd: closed.observedExitPriceUsd,
    tokenAmount: pos.jupiterEntry?.ok ? pos.jupiterEntry.tokenAmount : null,
    tokenAmountRaw: pos.jupiterEntry?.ok ? pos.jupiterEntry.tokenAmountRaw ?? null : null,
    entryPriceUsd: pos.entryPriceUsd, now,
  });
  logQuote(closed.symbol, closed.jupiterExit);
  journal({ type: 'close', ...closed });
  return closed;
}

async function pollPositions() {
  const gen = stateGeneration;
  if (!state.open.length) return;
  const now = Date.now();
  // Pair entry diprioritaskan: harga posisi tidak berganti pool diam-diam.
  const preferred = new Map(state.open.map(p => [p.mint, p.pairAddress]));
  const enriched = await enrich(state.open.map(p => p.mint), null, preferred);
  if (gen !== stateGeneration) return;
  for (const pos of [...state.open]) {
    const e = enriched.get(pos.mint);
    const overdue = now - pos.openedAt
      >= (CONFIG.maxHoldMin + CONFIG.staleExitGraceMin) * 60_000;
    if (!e?.priceUsd) {
      // Harga basi: jangan exit buta, tapi juga jangan menggantung
      // melewati hold maks tanpa batas. Lewat grace, tutup di harga sah
      // terakhir (fill dijepit SL/TP) berlabel stale.
      if (overdue) {
        // Tanpa harga sah melewati grace: jangan tutup di harga sah
        // terakhir (token hilang/rug bisa terlihat impas). Fill
        // konservatif di level SL, berlabel stale.
        const slPrice = pos.entryPriceUsd * (1 + CONFIG.slPct / 100);
        const closed = await closeWithQuote(pos, slPrice, pos.entryMcUsd * (1 + CONFIG.slPct / 100), 'sl', now, true);
        if (closed) log(`[close] ${closed.symbol} sl STALE (tanpa harga sah) net ${closed.netPct.toFixed(2)}% PnL ${closed.pnlSol.toFixed(4)} SOL`);
      }
      continue;
    }
    // Sanity dulu: lonjakan liar satu poll tidak menyentuh peak/PnL
    // sebelum terkonfirmasi poll berikutnya.
    const sanity = assessPrice(pos, e.priceUsd, e.mcUsd, now);
    if (!sanity.accepted) {
      log(`[posisi] ${pos.symbol} harga tersangka ditahan (${sanity.reason}, rasio ${sanity.ratio?.toFixed(2)}x, pair ${e.pairAddress || '-'} vs entry ${pos.pairAddress || '-'})`);
      journal({ type: 'price_suspect', mint: pos.mint, symbol: pos.symbol, reason: sanity.reason, ratio: sanity.ratio, priceUsd: e.priceUsd, mcUsd: e.mcUsd, pairAddress: e.pairAddress ?? null, entryPairAddress: pos.pairAddress ?? null });
      if (overdue) {
        const slPrice = pos.entryPriceUsd * (1 + CONFIG.slPct / 100);
        const closed = await closeWithQuote(pos, slPrice, pos.entryMcUsd * (1 + CONFIG.slPct / 100), 'sl', now, true);
        if (closed) log(`[close] ${closed.symbol} sl STALE (harga tersangka tak terkonfirmasi) net ${closed.netPct.toFixed(2)}% PnL ${closed.pnlSol.toFixed(4)} SOL`);
      }
      continue;
    }
    if (sanity.reason === 'lonjakan_terkonfirmasi') {
      log(`[posisi] ${pos.symbol} gerak harga terkonfirmasi dua poll, diterima; fill TP dibatasi level aturan, SL/trailing mengikuti observasi`);
    }
    pos.lastPriceUsd = e.priceUsd;
    if (e.mcUsd && !sanity.mcSuspect) pos.lastMcUsd = e.mcUsd;
    const d = exitDecision(pos, e.priceUsd, now);
    if (d.exit) {
      const closed = await closeWithQuote(pos, e.priceUsd, e.mcUsd, d.reason, now);
      if (closed) log(`[close] ${closed.symbol} ${closed.exitReason} net ${closed.netPct.toFixed(2)}% (observasi ${closed.observedPct.toFixed(2)}%) PnL ${closed.pnlSol.toFixed(4)} SOL`);
    }
  }
  save();
}

function resetData() {
  const feed = state.feed;
  stateGeneration += 1;
  feeClaims.clear();
  state = freshState();
  state.feed = feed;
  state.lastResetAt = Date.now();
  save();
  journal({ type: 'reset_data' });
  log('[reset] data paper direset dari Mini App');
}

async function demo() {
  const s = freshState();
  const c = {
    mint: 'DemoMint1111111111111111111111111111111111', symbol: 'DEMO',
    priceUsd: 0.00005, mcUsd: 50_000, liquidityUsd: 12_000, volumeH1Usd: 20_000,
    pcM5: 5, pcH1: 40, buysH1: 120, sellsH1: 60, ageMin: 30,
    holdersProxy: 250, sources: ['fee_claim', 'graduated'], feeClaimSol: 3,
  };
  const ev = evaluate(c);
  c.shadow = buildShadowLabel(c, ev, {
    rugcheck: {
      measured: true, source: 'rugcheck_report', holdersProxy: 250,
      topHolderPct: 40, top10Pct: 70, topHolderExKnownPct: 4, top10ExKnownPct: 18,
      devPct: 0, creator: null, score: 12, scoreNormalised: 3,
      risks: [], rugged: false, mintAuthorityActive: false,
      freezeAuthorityActive: false, lpLockedPct: null,
    },
    high: { highUsd: c.priceUsd * 1.25, source: 'geckoterminal_ohlcv_1m', windowMin: 60, candles: 45 },
  });
  console.log('[demo] evaluasi', ev.pass, 'prescore', ev.prescore, 'momentum', ev.momentum);
  console.log('[demo] shadow', c.shadow.sourceKind, 'jarakHigh60m', c.shadow.distanceFromHighPct + '%', c.shadow.distanceBand, 'momentum', c.shadow.momentumBand);
  const pos = openPosition(s, c, ev);
  const d = exitDecision(pos, c.priceUsd * 1.55);
  const closed = closePosition(s, pos, c.priceUsd * 1.55, 77_500, d.reason);
  console.log('[demo] close', closed.exitReason, 'net', closed.netPct.toFixed(2) + '%', 'PnL', closed.pnlSol.toFixed(4), 'SOL');
  if (!ev.pass || closed.exitReason !== 'tp') process.exit(1);
  console.log('[demo] PASS');
}

async function smoke() {
  // Smoke manual satu kali: paksa dua sumber discovery (kadens
  // produksi graduated 3 menit dilewati khusus smoke ini).
  const discovery = await fetchDiscovery(Date.now(), { force: true });
  console.log('[smoke] gt', discovery.gtMeta, 'errors', discovery.errors);
  const bySource = {};
  for (const d of discovery.values()) for (const s of d.sources) bySource[s] = (bySource[s] || 0) + 1;
  console.log('[smoke] discovery', discovery.size, 'mint', bySource);
  const mints = [...discovery.keys()];
  const fallbacks = new Map(mints.map(m => [m, discovery.get(m).gt]));
  const enriched = await enrich(mints, fallbacks);
  const now = Date.now();
  let smokeHighDone = false;
  const funnel = {
    at: now, discovery: mints.length, bySource,
    enriched: 0, enrichmentFallback: 0, evaluated: 0, passed: 0, opened: 0,
    rejectReasons: {},
  };
  for (const mint of mints) {
    const disc = discovery.get(mint);
    const e = enriched.get(mint);
    if (!e?.priceUsd) {
      funnel.rejectReasons.tidak_ter_enrich = (funnel.rejectReasons.tidak_ter_enrich || 0) + 1;
      continue;
    }
    funnel.enriched += 1;
    if (e.enrichmentSource && e.enrichmentSource !== 'dexscreener') funnel.enrichmentFallback += 1;
    const ageBase = Math.min(disc.poolCreatedAt || Infinity, e.oldestPairAt || Infinity);
    const candidate = {
      mint, symbol: e.symbol, priceUsd: e.priceUsd, mcUsd: e.mcUsd,
      liquidityUsd: e.liquidityUsd, volumeH1Usd: e.volumeH1Usd,
      pcM5: e.pcM5, pcH1: e.pcH1, buysH1: e.buysH1, sellsH1: e.sellsH1,
      ageMin: Number.isFinite(ageBase) ? Math.max(0, (now - ageBase) / 60_000) : null,
      holdersProxy: undefined,
      sources: [...disc.sources], feeClaimSol: null,
    };
    // Smoke menguji gerbang holder sungguhan untuk kandidat dekat lolos,
    // sama seperti poll utama, plus field keamanan label shadow.
    let ev = evaluate(candidate);
    if (needsHolderMeasurement(ev)) {
      candidate.rugcheck = await rugcheckSecurity(mint);
      candidate.holdersProxy = candidate.rugcheck?.holdersProxy ?? null;
      console.log('[smoke] holder proksi', mint.slice(0, 8) + '…', candidate.holdersProxy,
        'shadow topExKnown', candidate.rugcheck?.topHolderExKnownPct ?? 'tidak_terukur',
        'dev', candidate.rugcheck?.devPct ?? 'tidak_terukur',
        'score', candidate.rugcheck?.scoreNormalised ?? candidate.rugcheck?.score ?? 'tidak_terukur');
      ev = evaluate(candidate);
    }
    // Label high 60 menit diuji sekali untuk kandidat pertama yang
    // punya pair; gagal tidak menggagalkan smoke (label tidak_terukur).
    if (!smokeHighDone && e.pairAddress) {
      smokeHighDone = true;
      const high = await poolHighUsd(e.pairAddress, now, { priority: true });
      const label = buildShadowLabel({ ...candidate, sources: [...disc.sources] }, ev, { high, now });
      console.log('[smoke] shadow high60m', candidate.symbol || mint.slice(0, 8) + '…',
        high ? `high $${high.highUsd} candle ${high.candles}` : 'tidak_terukur',
        'jarak', label.distanceFromHighPct == null ? 'tidak_terukur' : label.distanceFromHighPct + '%');
    }
    funnel.evaluated += 1;
    if (ev.pass) funnel.passed += 1;
    else for (const r of ev.reasons) {
      const key = r.startsWith('prescore_') ? 'prescore_kurang'
        : r.startsWith('momentum_') ? 'momentum_kurang' : r;
      funnel.rejectReasons[key] = (funnel.rejectReasons[key] || 0) + 1;
    }
  }
  console.log('[smoke]', funnelText(funnel));
  if (!funnel.enriched || !funnel.evaluated) {
    console.log('[smoke] GAGAL: funnel kosong di pintu masuk');
    process.exit(1);
  }
  let claims = 0;
  const stream = startFeeClaimStream(() => { claims += 1; }, CONFIG, console.log);
  await new Promise(r => setTimeout(r, 12_000));
  stream.stop();
  console.log('[smoke] fee stream 12dtk: notifikasi', stream.notifications(), 'claim >=2 SOL', claims);
  console.log('[smoke] PASS');
}

const mode = process.argv[2];
if (mode === '--demo') { await demo(); }
else if (mode === '--smoke') { await smoke(); }
else {
  log(`[overlap] PAPER dipaksa, tanpa jalur live. MC $${CONFIG.mcMinUsd}-${CONFIG.mcMaxUsd}, umur <=${CONFIG.maxAgeMin}m, size ${CONFIG.sizeSol} SOL maks ${CONFIG.maxPositions} posisi, TP +${CONFIG.tpPct}% SL ${CONFIG.slPct}% trailing +${CONFIG.trailingActivatePct}%/${CONFIG.trailingTrailPct}% hold maks ${CONFIG.maxHoldMin}m`);
  log(CONFIG.jupiterQuoteEnabled
    ? '[jupiter] kategori toptrending terlalu mapan (0/100 umur <=1jam): trending Gecko kembali sumber utama, Jupiter recent+watchlist sumber tambahan berlabel recent_jupiter (hanya token masuk pita umur/MC/likuiditas Degen) + validasi quote; universe berubah sejak deploy ini, sinyal sebelum/sesudah tidak dicampur tanpa label'
    : '[jupiter] JUPITER_API_KEY kosong: trending GeckoTerminal sumber utama (label trending_gecko), recent Jupiter dan validasi quote mati');
  startFeeClaimStream(onFeeClaim);
  startMiniApp(() => state, resetData);
  // Semua siklus terserialisasi: poll kandidat dan posisi tidak pernah
  // tumpang tindih (posisi dobel / close dobel / save race).
  const runner = createCycleRunner((name, e) => {
    state.feed.lastError = `${name}: ${e.message}`;
    log(`[${name}] error:`, e.message);
  });
  await runner.run('poll', pollCandidates);
  setInterval(() => runner.run('poll', pollCandidates), CONFIG.pollSec * 1000);
  setInterval(() => runner.run('posisi', pollPositions), CONFIG.positionPollSec * 1000);
}
