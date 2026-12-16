import { CONFIG, PUMP_PROGRAM, PUMP_AMM, DISC_DIST_FEES_HEX } from './config.js';
import { jupiterEnabled } from './jupiter.js';
import { fetchGmgnDiscovery, gmgnEnabled, GMGN_LIMITS, GMGN_SERVER_FILTERS } from './gmgn.js';

// Sumber sinyal sendiri, semua publik gratis:
// 1. fee_claim  — logsSubscribe program pump/PumpSwap di RPC publik,
//    hanya event distribusi fee yang diparse, sisanya dibuang secepatnya.
// 2. trenches_gmgn — GMGN trenches completed, sumber utama bila
//    GMGN_API_KEY + file private key Ed25519 tersedia di VPS;
//    menggantikan trending_gecko (tanpa fallback diam-diam saat
//    GMGN gagal/backoff, supaya universe tidak tercampur tanpa label).
//    Tanpa key perilaku lama: trending_gecko — GeckoTerminal trending
//    pools 5 menit, sumber utama universe muda. Kategori Jupiter Tokens v2 (toptrending/
//    toptraded/toporganicscore 5m) terverifikasi 2026-12-15 isinya
//    token mapan: 0/100 umur <=1 jam, jadi tidak cocok filter Degen
//    dan tidak dipakai discovery. Jupiter dipakai sebagai sumber
//    tambahan recent_jupiter (recent + watchlist + search refresh,
//    hanya token yang sudah masuk pita umur/MC/likuiditas Degen yang
//    jadi kandidat) + fill quote entry/exit. Label per sumber dibedakan
//    supaya sampel bisa dipecah; universe berubah lagi sejak deploy
//    ini dari trending_jupiter (yang lolos 0) kembali ke Gecko.
// 3. graduated  — GeckoTerminal new pools di PumpSwap (pool baru = baru migrasi).
// Enrichment harga/MC/flow: DexScreener, dengan atribut pool GeckoTerminal
// sebagai cadangan saat DexScreener belum mengindeks pool segar (kasus
// graduated baru lahir). Holder proksi: RugCheck report penuh
// (totalHolders termasuk akun saldo nol — bukan holder aktif, dilabeli apa adanya).
// Endpoint report/summary TIDAK membawa totalHolders (terverifikasi
// 2026-12-15: summary hanya score/risks/lpLockedPct), jadi jangan pakai itu.

const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
const DS = 'https://api.dexscreener.com/latest/dex/tokens/';
const RC = 'https://api.rugcheck.xyz/v1/tokens/';
const JUP_RECENT = 'https://api.jup.ag/tokens/v2/recent?limit=100';
const JUP_SEARCH = 'https://api.jup.ag/tokens/v2/search?query=';

async function getJson(url, timeoutMs = 15_000, { headers = {}, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json', ...headers } });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
    err.status = res.status;
    // Retry-After (detik atau tanggal HTTP) dihormati untuk cooldown
    // label GeckoTerminal; tanpa header dipakai bawaan di bawah.
    const retryAfter = res.headers?.get?.('retry-after');
    if (retryAfter) {
      const secs = Number(retryAfter);
      const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(ms) && ms > 0) err.retryAfterMs = ms;
    }
    throw err;
  }
  return res.json();
}

// --- Anggaran request GeckoTerminal (perbaikan 429 tahap 2) ---
// Limit GeckoTerminal dihitung per IP, dan VPS user menjalankan bot
// lain di IP yang sama, jadi anggaran ov harus jauh di bawah limit
// publik dan tahan tabrakan request bot lain. Total GT ov maks
// 3 request/menit: trending 1/menit, graduated 1/3 menit (tidak tiap
// siklus), OHLCV label hanya kandidat lolos maks 1/menit. Antar
// request GT diberi jarak 5-10 detik (jitter) supaya tidak serempak
// dengan bot lain. Sesudah 429 GT mana pun, SEMUA request GT berhenti
// dengan backoff eksponensial 2,4,8,... maks 30 menit (Retry-After
// server jadi lantai); percobaan pertama sesudah cooldown hanya satu
// request, 429 lagi langsung berhenti lagi. Selama cooldown kandidat
// hanya dari fee claim on-chain + enrichment DexScreener segar.
// Cache discovery hanya label sumber untuk overlap: mint yang hanya
// ada di cache TIDAK jadi kandidat dan enrichment GT basi tidak
// pernah dipakai membuka posisi. Trade-off latensi: graduated bisa
// telat s.d. 3 menit (+backoff), label jarak high sinyal tidak lolos
// sekarang tidak_terukur. Ambang strategi/PnL tidak disentuh.
export const GT_LIMITS = Object.freeze({
  totalMaxPerMinute: 3,
  trendingIntervalMs: 60_000,
  graduatedIntervalMs: 180_000,
  graduatedFirstDelayMs: 60_000,
  trendingCacheMs: 180_000,
  graduatedCacheMs: 360_000,
  ohlcvMaxPerMinute: 1,
  ohlcvNonPriorityMaxPerMinute: 0,
  highCacheMs: 10 * 60_000,
  highFailCacheMs: 5 * 60_000,
  backoffBaseMs: 2 * 60_000,
  backoffMaxMs: 30 * 60_000,
  minGapMs: 5_000,
  jitterMs: 5_000,
});
let gtWindow = []; // {at, kind} semua request GT 60 detik terakhir
let gtCooldownUntil = 0;
let gtBackoffMs = GT_LIMITS.backoffBaseMs;
let gtLastRequestAt = null;
const gtSourceState = {
  trending_gecko: { nextDueAt: 0, cache: new Map(), cachedAt: null },
  graduated: { nextDueAt: null, cache: new Map(), cachedAt: null },
};
const gtStats = {
  discoveryRequests: 0, ohlcvRequests: 0, ohlcvCacheHits: 0,
  ohlcvSkippedBudget: 0, ohlcvSkippedCooldown: 0, ohlcvSkippedNonPriority: 0,
  discoverySkippedCadence: 0, discoverySkippedBackoff: 0, discoverySkippedBudget: 0,
  rateLimited: 0, lastRateLimitedAt: null,
};
function pruneGtWindow(now) {
  gtWindow = gtWindow.filter(r => now - r.at < 60_000);
  return gtWindow;
}
export function gtRateStats(now = Date.now()) {
  const win = pruneGtWindow(now);
  return {
    ...gtStats,
    requestsLastMinute: win.length,
    ohlcvLastMinute: win.filter(r => r.kind === 'ohlcv').length,
    cooldownUntil: gtCooldownUntil || null,
    cooldownRemainingMs: Math.max(0, gtCooldownUntil - now),
    nextBackoffMs: gtBackoffMs,
  };
}
export function _resetGtRateForTest() {
  gtWindow = [];
  gtCooldownUntil = 0;
  gtBackoffMs = GT_LIMITS.backoffBaseMs;
  gtLastRequestAt = null;
  for (const st of Object.values(gtSourceState)) {
    st.nextDueAt = st === gtSourceState.graduated ? null : 0;
    st.cache = new Map(); st.cachedAt = null;
  }
  for (const k of Object.keys(gtStats)) gtStats[k] = k === 'lastRateLimitedAt' ? null : 0;
  highCache.clear();
}
const is429 = (err) => err?.status === 429 || /HTTP 429\b/.test(err?.message || '');
function noteGtRateLimited(err, now) {
  if (!is429(err)) return false;
  const wanted = Math.max(err.retryAfterMs || 0, gtBackoffMs);
  const cooldown = Math.min(GT_LIMITS.backoffMaxMs, Math.max(60_000, wanted));
  gtCooldownUntil = Math.max(gtCooldownUntil, now + cooldown);
  gtBackoffMs = Math.min(GT_LIMITS.backoffMaxMs,
    Math.max(gtBackoffMs * 2, cooldown));
  gtStats.rateLimited += 1;
  gtStats.lastRateLimitedAt = now;
  return true;
}
function noteGtSuccess() { gtBackoffMs = GT_LIMITS.backoffBaseMs; }
// Jarak antar request GT: 5 detik + jitter 0-5 detik sejak request
// terakhir. Mengembalikan waktu efektif request (now + tunggu).
async function gtGate(now, opts = {}) {
  if (gtLastRequestAt == null) return now;
  const random = opts.random || Math.random;
  const sleep = opts.sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  const gap = GT_LIMITS.minGapMs + Math.floor(random() * GT_LIMITS.jitterMs);
  const wait = gtLastRequestAt + gap - now;
  if (wait <= 0) return now;
  await sleep(wait);
  return now + wait;
}
function recordGtRequest(at, kind) {
  gtWindow.push({ at, kind });
  gtLastRequestAt = at;
  if (kind === 'ohlcv') gtStats.ohlcvRequests += 1;
  else gtStats.discoveryRequests += 1;
}

// --- Recent Jupiter (sumber tambahan bila key ada) ---
// recent hanya berisi newborn (30 token, umur hitungan menit, MC
// umumnya jauh di bawah $25K), jadi token ditampung watchlist s.d.
// umur 60 menit dan di-refresh lewat search (batch 100 mint) untuk
// menangkap yang naik masuk pita Degen. Hanya token yang field
// Jupiter-nya sudah memenuhi umur/MC/likuiditas Degen yang masuk
// discovery berlabel recent_jupiter; sisanya tidak membanjiri funnel
// dan tidak memberi poin overlap gratis. Anggaran: recent 1/menit +
// search maks 3/menit dari limit free 60/menit bersama quote.
// 429/401/403: backoff eksponensial 2,4,8,... maks 30 menit;
// trending Gecko + graduated + fee claim tetap jalan.
export const JUP_TRENDING_LIMITS = Object.freeze({
  intervalMs: 60_000, cacheMs: 180_000,
  backoffBaseMs: 2 * 60_000, backoffMaxMs: 30 * 60_000,
  searchMaxPerCycle: 3, watchMaxAgeMs: 60 * 60_000,
});
const jupWatch = new Map(); // mint -> {createdAt,lastMc,lastBuyVol5m,lastHolders}
const jupTrendState = { nextDueAt: 0, cache: new Map(), cachedAt: null,
  cooldownUntil: 0, backoffMs: JUP_TRENDING_LIMITS.backoffBaseMs };
const jupTrendStats = { requests: 0, skippedCadence: 0, skippedCooldown: 0,
  rateLimited: 0, lastRateLimitedAt: null };
export function jupiterTrendingStats(now = Date.now()) {
  return { ...jupTrendStats,
    cooldownUntil: jupTrendState.cooldownUntil || null,
    cooldownRemainingMs: Math.max(0, jupTrendState.cooldownUntil - now),
    nextBackoffMs: jupTrendState.backoffMs };
}
export function _resetJupiterTrendingForTest() {
  jupWatch.clear();
  jupTrendState.nextDueAt = 0; jupTrendState.cache = new Map();
  jupTrendState.cachedAt = null; jupTrendState.cooldownUntil = 0;
  jupTrendState.backoffMs = JUP_TRENDING_LIMITS.backoffBaseMs;
  for (const k of Object.keys(jupTrendStats)) {
    jupTrendStats[k] = k === 'lastRateLimitedAt' ? null : 0;
  }
}

// Token Jupiter -> enrichment cadangan bentuk yang sama dengan
// DexScreener/GT. holderCount/organicScore hanya label pembanding,
// TIDAK menggantikan holder proksi RugCheck sebagai gerbang.
export function jupiterTokenEnrichment(t) {
  const created = Date.parse(t?.firstPool?.createdAt || t?.createdAt || '');
  const s1 = t?.stats1h || {};
  return {
    symbol: t?.symbol || undefined,
    priceUsd: num(t?.usdPrice),
    mcUsd: num(t?.mcap) || num(t?.fdv),
    liquidityUsd: num(t?.liquidity),
    volumeH1Usd: num(s1.buyVolume) + num(s1.sellVolume),
    pcM5: numOrNull(t?.stats5m?.priceChange),
    pcH1: numOrNull(s1.priceChange),
    buysH1: num(s1.numBuys),
    sellsH1: num(s1.numSells),
    oldestPairAt: Number.isFinite(created) ? created : null,
    pairAddress: t?.firstPool?.id || null,
    dexId: null,
    quoteMint: null,
    enrichmentSource: 'jupiter_recent',
    jupiterHolderCount: numOrNull(t?.holderCount),
    jupiterOrganicScore: numOrNull(t?.organicScore),
  };
}

// Prefilter sumber recent memakai ambang Degen yang sama (bukan
// melonggarkan): umur dari firstPool, MC, likuiditas field Jupiter.
// Kandidat yang lolos prefilter tetap dievaluasi penuh seperti biasa.
export function jupiterRecentFit(t, now = Date.now()) {
  const e = jupiterTokenEnrichment(t);
  if (!e.oldestPairAt) return false;
  const ageMin = (now - e.oldestPairAt) / 60_000;
  return ageMin >= 0 && ageMin <= CONFIG.maxAgeMin
    && e.mcUsd >= CONFIG.mcMinUsd && e.mcUsd <= CONFIG.mcMaxUsd
    && e.liquidityUsd >= CONFIG.minLiquidityUsd;
}

function poolMint(pool) {
  const id = pool?.relationships?.base_token?.data?.id || '';
  return id.startsWith('solana_') ? id.slice(7) : null;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// Atribut pool GeckoTerminal -> bentuk enrichment yang sama dengan
// DexScreener. Dipakai sebagai cadangan untuk pool segar yang belum
// terindeks DexScreener; tanpa ini graduated baru lahir dibuang diam-diam
// padahal GeckoTerminal sudah membawa harga/FDV/reserve/transaksi/volume.
export function gtPoolEnrichment(pool) {
  const a = pool?.attributes || {};
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  return {
    symbol: (a.name || '').split('/')[0].trim() || undefined,
    priceUsd: num(a.base_token_price_usd),
    mcUsd: num(a.market_cap_usd) || num(a.fdv_usd),
    liquidityUsd: num(a.reserve_in_usd),
    volumeH1Usd: num(a.volume_usd?.h1),
    pcM5: numOrNull(a.price_change_percentage?.m5),
    pcH1: numOrNull(a.price_change_percentage?.h1),
    buysH1: num(a.transactions?.h1?.buys),
    sellsH1: num(a.transactions?.h1?.sells),
    oldestPairAt: Number.isFinite(created) ? created : null,
    // Identitas pair: alamat pool + dex + quote, supaya harga posisi
    // bisa divalidasi pair-nya, bukan asal pair token sama.
    pairAddress: a.address || null,
    dexId: pool?.relationships?.dex?.data?.id || null,
    quoteMint: (() => {
      const id = pool?.relationships?.quote_token?.data?.id || '';
      return id.startsWith('solana_') ? id.slice(7) : null;
    })(),
    enrichmentSource: 'geckoterminal',
  };
}

// Mengembalikan Map mint -> { sources:Set, poolCreatedAt, gt } untuk
// kandidat SEGAR siklus ini saja. gt = enrichment cadangan segar
// siklus ini (pool GeckoTerminal, atau token Jupiter recent fit bila
// key ada; tidak pernah dari cache).
// found.cachedSources: Map mint -> Set label sumber dari cache
// discovery (untuk overlap kandidat segar/fee claim); mint cache-saja
// tidak masuk found, jadi posisi tidak dibuka dari discovery basi.
// found.errors / found.gtMeta untuk log funnel. Tidak throw: semua
// sumber GT gagal/backoff berarti siklus lanjut dari fee claim saja.
export async function fetchDiscovery(now = Date.now(), opts = {}) {
  const found = new Map();
  const add = (pool, source) => {
    const mint = poolMint(pool);
    if (!mint) return;
    const createdAt = pool.attributes?.pool_created_at
      ? Date.parse(pool.attributes.pool_created_at) : null;
    const cur = found.get(mint) || { sources: new Set(), poolCreatedAt: null, gt: null };
    cur.sources.add(source);
    if (createdAt && (!cur.poolCreatedAt || createdAt < cur.poolCreatedAt)) cur.poolCreatedAt = createdAt;
    const gt = gtPoolEnrichment(pool);
    if (!cur.gt || gt.liquidityUsd > cur.gt.liquidityUsd) cur.gt = gt;
    found.set(mint, cur);
  };
  const addJupiter = (t) => {
    const mint = typeof t?.id === 'string' && t.id.length >= 32 ? t.id : null;
    if (!mint) return;
    const enr = jupiterTokenEnrichment(t);
    const cur = found.get(mint) || { sources: new Set(), poolCreatedAt: null, gt: null };
    cur.sources.add('recent_jupiter');
    if (enr.oldestPairAt && (!cur.poolCreatedAt || enr.oldestPairAt < cur.poolCreatedAt)) {
      cur.poolCreatedAt = enr.oldestPairAt;
    }
    if (!cur.gt || enr.liquidityUsd > cur.gt.liquidityUsd) cur.gt = enr;
    found.set(mint, cur);
  };
  const addGmgn = (mint, entry) => {
    const cur = found.get(mint) || { sources: new Set(), poolCreatedAt: null, gt: null, gmgn: null };
    cur.sources.add('trenches_gmgn');
    if (entry.poolCreatedAt && (!cur.poolCreatedAt || entry.poolCreatedAt < cur.poolCreatedAt)) {
      cur.poolCreatedAt = entry.poolCreatedAt;
    }
    if (!cur.gt || entry.enrichment.liquidityUsd > cur.gt.liquidityUsd) cur.gt = entry.enrichment;
    cur.gmgn = entry.gmgn;
    found.set(mint, cur);
  };
  const errors = [];
  const fetched = [];
  const skipped = [];
  if (gtSourceState.graduated.nextDueAt == null) {
    gtSourceState.graduated.nextDueAt = now + GT_LIMITS.graduatedFirstDelayMs;
  }
  const env = opts.env ?? process.env;
  const useJupiter = jupiterEnabled(env);
  const useGmgn = gmgnEnabled(env, opts);
  let gmgnMeta = { enabled: useGmgn, fetched: false, skipped: null,
    requests: 0, rateLimited: 0, cooldownSec: 0, seen: 0, fit: 0,
    serverFilters: { ...GMGN_SERVER_FILTERS } };
  let gmgnCacheState = null;
  if (useGmgn) {
    const gmgn = await fetchGmgnDiscovery(now, opts);
    gmgnMeta = gmgn.meta;
    gmgnCacheState = { cache: gmgn.cache, cachedAt: gmgn.cachedAt };
    errors.push(...gmgn.errors);
    if (gmgn.meta.fetched) fetched.push('trenches_gmgn');
    if (gmgn.meta.skipped) skipped.push(`trenches_gmgn:${gmgn.meta.skipped}`);
    for (const [mint, entry] of gmgn.entries) addGmgn(mint, entry);
  }
  const jupiterMeta = { enabled: useJupiter, fetched: false, skipped: null,
    requests: 0, rateLimited: 0, cooldownSec: 0, seen: 0, fit: 0,
    watchlist: jupWatch.size, refreshed: 0 };
  if (useJupiter) {
    // Recent Jupiter 1/menit + search refresh watchlist maks
    // 3/menit. Key hanya di header, tidak dilog.
    if (!opts.force && now < jupTrendState.nextDueAt) {
      jupTrendStats.skippedCadence += 1; jupiterMeta.skipped = 'kadens';
      skipped.push('recent_jupiter:kadens');
    } else if (now < jupTrendState.cooldownUntil) {
      jupTrendStats.skippedCooldown += 1; jupiterMeta.skipped = 'backoff';
      skipped.push('recent_jupiter:backoff');
    } else {
      const headers = { 'x-api-key': String(env.JUPITER_API_KEY).trim() };
      const fetchImpl = opts.fetchImpl || globalThis.fetch;
      const fitCache = new Map();
      const noteToken = (t) => {
        if (typeof t?.id !== 'string' || t.id.length < 32) return;
        const createdAt = Date.parse(t.firstPool?.createdAt || t.createdAt || '');
        if (Number.isFinite(createdAt)) {
          jupWatch.set(t.id, { createdAt, lastMc: num(t.mcap) || num(t.fdv),
            lastBuyVol5m: num(t.stats5m?.buyVolume),
            lastHolders: num(t.holderCount) });
        }
        if (jupiterRecentFit(t, now)) {
          addJupiter(t); fitCache.set(t.id, createdAt || null);
          jupiterMeta.fit += 1;
        }
      };
      try {
        jupTrendStats.requests += 1; jupiterMeta.requests += 1;
        const list = await getJson(JUP_RECENT, 15_000, { headers, fetchImpl });
        if (!Array.isArray(list)) throw new Error('respons recent Jupiter bukan array');
        jupiterMeta.seen = list.length;
        const freshIds = new Set();
        for (const t of list) { freshIds.add(t?.id); noteToken(t); }
        // Prune watchlist lewat umur Degen; refresh yang menjanjikan:
        // umur <10 menit dulu, lalu MC/volume/holder terakhir terbesar.
        for (const [mint, w] of jupWatch) {
          if (now - w.createdAt > JUP_TRENDING_LIMITS.watchMaxAgeMs) jupWatch.delete(mint);
        }
        const refreshIds = [...jupWatch.entries()]
          .filter(([mint]) => !freshIds.has(mint))
          .sort((a, b) => {
            const youngA = now - a[1].createdAt < 10 * 60_000 ? 0 : 1;
            const youngB = now - b[1].createdAt < 10 * 60_000 ? 0 : 1;
            return youngA - youngB || b[1].lastMc - a[1].lastMc
              || b[1].lastBuyVol5m - a[1].lastBuyVol5m
              || b[1].lastHolders - a[1].lastHolders;
          })
          .slice(0, JUP_TRENDING_LIMITS.searchMaxPerCycle * 100)
          .map(([mint]) => mint);
        for (let i = 0; i < refreshIds.length; i += 100) {
          jupTrendStats.requests += 1; jupiterMeta.requests += 1;
          const batch = refreshIds.slice(i, i + 100);
          const refreshed = await getJson(JUP_SEARCH + batch.join(','), 15_000,
            { headers, fetchImpl });
          if (!Array.isArray(refreshed)) throw new Error('respons search Jupiter bukan array');
          jupiterMeta.refreshed += refreshed.length;
          for (const t of refreshed) noteToken(t);
        }
        // Cache label overlap hanya token yang pernah fit pita Degen,
        // bukan semua newborn watchlist (poin overlap tidak gratis).
        jupTrendState.cache = fitCache; jupTrendState.cachedAt = now;
        jupTrendState.nextDueAt = now + JUP_TRENDING_LIMITS.intervalMs;
        jupTrendState.backoffMs = JUP_TRENDING_LIMITS.backoffBaseMs;
        jupiterMeta.fetched = true; fetched.push('recent_jupiter');
      } catch (e) {
        errors.push(`recent_jupiter: ${e.message}`);
        if (e.status === 429 || e.status === 401 || e.status === 403) {
          const cooldown = Math.min(JUP_TRENDING_LIMITS.backoffMaxMs,
            Math.max(60_000, e.retryAfterMs || 0, jupTrendState.backoffMs));
          jupTrendState.cooldownUntil = Math.max(jupTrendState.cooldownUntil, now + cooldown);
          jupTrendState.backoffMs = Math.min(JUP_TRENDING_LIMITS.backoffMaxMs,
            Math.max(jupTrendState.backoffMs * 2, cooldown));
          jupTrendStats.rateLimited += 1; jupTrendStats.lastRateLimitedAt = now;
          jupiterMeta.rateLimited = 1;
          jupTrendState.nextDueAt = now + cooldown;
        } else {
          jupTrendState.nextDueAt = now + 60_000;
        }
      }
      jupiterMeta.watchlist = jupWatch.size;
    }
    jupiterMeta.cooldownSec = Math.ceil(
      Math.max(0, jupTrendState.cooldownUntil - now) / 1000);
  }
  const plan = [
    // Trending Gecko sumber utama universe muda TANPA GMGN. Bila GMGN
    // aktif, trenches_gmgn menggantikannya; Gecko tetap graduated +
    // label high cadangan. GMGN gagal/backoff tidak fallback diam-diam
    // ke trending_gecko (universe tercampur tanpa label).
    ...(useGmgn ? [] : [{ source: 'trending_gecko', intervalMs: GT_LIMITS.trendingIntervalMs,
      url: `${GT}/trending_pools?page=1&duration=5m`, accept: () => true }]),
    { source: 'graduated', intervalMs: GT_LIMITS.graduatedIntervalMs,
      url: `${GT}/new_pools?page=1`,
      // Pool PumpSwap baru = token baru graduated dari bonding curve.
      accept: (pool) => (pool.relationships?.dex?.data?.id || '').includes('pumpswap') },
  ];
  for (const step of plan) {
    const st = gtSourceState[step.source];
    const due = opts.force || now >= st.nextDueAt;
    if (!due) { gtStats.discoverySkippedCadence += 1; skipped.push(`${step.source}:kadens`); continue; }
    if (now < gtCooldownUntil) {
      gtStats.discoverySkippedBackoff += 1; skipped.push(`${step.source}:backoff`); continue;
    }
    // Anggaran total 3/menit; graduated menyisakan 1 slot untuk OHLCV
    // kandidat lolos, jadi hanya jalan bila jendela masih <=1.
    const cap = step.source === 'graduated'
      ? GT_LIMITS.totalMaxPerMinute - 1 : GT_LIMITS.totalMaxPerMinute;
    if (pruneGtWindow(now).length >= cap) {
      gtStats.discoverySkippedBudget += 1; skipped.push(`${step.source}:anggaran`); continue;
    }
    const reqAt = await gtGate(now, opts);
    recordGtRequest(reqAt, 'discovery');
    try {
      const res = await getJson(step.url);
      noteGtSuccess();
      const cache = new Map();
      for (const pool of res.data || []) {
        if (!step.accept(pool)) continue;
        add(pool, step.source);
        const mint = poolMint(pool);
        if (mint) {
          cache.set(mint, pool.attributes?.pool_created_at
            ? Date.parse(pool.attributes.pool_created_at) : null);
        }
      }
      st.cache = cache; st.cachedAt = reqAt;
      st.nextDueAt = reqAt + step.intervalMs;
      fetched.push(step.source);
    } catch (e) {
      const limited = noteGtRateLimited(e, reqAt);
      errors.push(`${step.source}: ${e.message}`);
      // Gagal non-429: coba lagi siklus berikut, bukan menunggu
      // interval penuh graduated. 429: backoff global yang mengatur.
      st.nextDueAt = reqAt + (limited ? step.intervalMs : 60_000);
      // 429 = limit IP bersama: jangan tembak sumber GT lain siklus ini.
      if (limited) break;
    }
  }
  // Label overlap dari cache (trending s.d. 3 menit, graduated s.d.
  // 6 menit). Hanya label: poolCreatedAt/gt cache tidak dipakai.
  const cachedSources = new Map();
  const cacheStates = [
    ...(gmgnCacheState ? [['trenches_gmgn', GMGN_LIMITS.cacheMs, gmgnCacheState]] : []),
    ['recent_jupiter', JUP_TRENDING_LIMITS.cacheMs, jupTrendState],
    ['trending_gecko', GT_LIMITS.trendingCacheMs, gtSourceState.trending_gecko],
    ['graduated', GT_LIMITS.graduatedCacheMs, gtSourceState.graduated],
  ];
  for (const [source, ttl, st] of cacheStates) {
    if (st.cachedAt == null || now - st.cachedAt > ttl) continue;
    for (const mint of st.cache.keys()) {
      if (!cachedSources.has(mint)) cachedSources.set(mint, new Set());
      cachedSources.get(mint).add(source);
      const cur = found.get(mint);
      if (cur) cur.sources.add(source);
    }
  }
  found.errors = errors;
  found.cachedSources = cachedSources;
  found.jupiterMeta = jupiterMeta;
  found.gmgnMeta = gmgnMeta;
  // Universe berlabel filter server: trenches tanpa filter server
  // (sampel sebelum perubahan ini) tidak dicampur dengan yang ini.
  const mainSource = useGmgn ? 'trenches_gmgn_filter_degen' : 'trending_gecko';
  found.universe = useJupiter ? `${mainSource}+recent_jupiter` : mainSource;
  found.gtMeta = {
    fetched, skipped,
    cachedOnly: [...cachedSources.keys()].filter(m => !found.has(m)).length,
    cooldownRemainingMs: Math.max(0, gtCooldownUntil - now),
  };
  return found;
}

// Gabung enrichment DexScreener (utama) dengan cadangan GT/Jupiter.
// DexScreener kosong/tanpa harga -> pakai cadangan utuh dan labeli
// enrichmentSource='geckoterminal'. Field DexScreener yang kosong diisi
// cadangan; oldestPairAt mengambil yang tertua dari keduanya.
export function mergeEnrichment(ds, gt) {
  if (!gt) return ds ? { ...ds, enrichmentSource: ds.enrichmentSource || 'dexscreener' } : ds;
  if (!ds || !ds.priceUsd) return { ...gt };
  const out = { ...ds, enrichmentSource: 'dexscreener' };
  // Field kosong hanya diisi cadangan bila pair-nya sama. Mengisi
  // MC/likuiditas/volume dari pool lain mencampur dua pasar berbeda
  // ke satu kandidat (harga pool A, MC pool B) dan mencemari filter.
  const samePair = !ds.pairAddress || !gt.pairAddress || ds.pairAddress === gt.pairAddress;
  if (samePair) {
    for (const k of ['symbol', 'mcUsd', 'liquidityUsd', 'volumeH1Usd', 'pcM5', 'pcH1', 'buysH1', 'sellsH1', 'pairAddress', 'dexId', 'quoteMint']) {
      if (out[k] == null || out[k] === 0 || out[k] === '') out[k] = gt[k];
    }
  }
  const oldest = [ds.oldestPairAt, gt.oldestPairAt].filter(Boolean);
  out.oldestPairAt = oldest.length ? Math.min(...oldest) : null;
  return out;
}

// Quote yang diakui untuk harga posisi/kandidat. Pair berquote token
// acak bisa membawa hargaUsd liar; pair seperti itu hanya dipakai bila
// persis pair entry posisi (preferredPairs).
export const KNOWN_QUOTES = new Set([
  'So11111111111111111111111111111111111111112', // WSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

// Pilih pair DexScreener untuk satu mint dari daftar pair respons.
// Identitas wajib: chain solana dan baseToken persis mint yang diminta.
// Prioritas: pair entry posisi (preferred) bila masih ada; selain itu
// pair berquote dikenal berlikuiditas terbesar. Memilih ulang pair
// terbesar tiap poll tanpa identitas adalah akar harga posisi bisa
// meloncat ke pool lain token sama (kasus G20).
export function selectPair(pairs, mint, preferredPairAddress = null) {
  const mine = (pairs || []).filter(p =>
    p.chainId === 'solana' && p.baseToken?.address === mint
    && Number(p.priceUsd) > 0);
  if (!mine.length) return null;
  if (preferredPairAddress) {
    const pref = mine.find(p => p.pairAddress === preferredPairAddress);
    if (pref) return pref;
  }
  const known = mine.filter(p => KNOWN_QUOTES.has(p.quoteToken?.address));
  const pool = known.length ? known : [];
  if (!pool.length) return null;
  return pool.reduce((a, b) =>
    ((b.liquidity?.usd || 0) > (a.liquidity?.usd || 0) ? b : a));
}

// Enrichment batch DexScreener (maks 30 mint per panggilan).
// fallbacks: Map mint -> enrichment GeckoTerminal (dari fetchDiscovery),
// dipakai bila DexScreener belum mengindeks mint tersebut.
// preferredPairs: Map mint -> pairAddress entry posisi; pair itu
// diprioritaskan supaya harga posisi tidak berganti pool diam-diam.
export async function enrich(mints, fallbacks = null, preferredPairs = null) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    let data;
    try {
      data = await getJson(DS + batch.join(','));
    } catch {
      // DexScreener gagal (429/down): batch ini jatuh ke cadangan
      // GeckoTerminal di bawah bila ada; untuk poll posisi, mint tanpa
      // harga masuk jalur stale, bukan menggantung tanpa exit.
      continue;
    }
    for (const mint of batch) {
      const oldest = (data.pairs || [])
        .filter(p => p.chainId === 'solana' && p.baseToken?.address === mint && p.pairCreatedAt)
        .reduce((a, p) => (a == null || p.pairCreatedAt < a ? p.pairCreatedAt : a), null);
      const pair = selectPair(data.pairs, mint, preferredPairs?.get(mint) || null);
      if (!pair) {
        if (oldest) out.set(mint, { oldestPairAt: oldest });
        continue;
      }
      out.set(mint, {
        oldestPairAt: oldest,
        symbol: pair.baseToken?.symbol,
        priceUsd: Number(pair.priceUsd) || 0,
        // Harga dalam mata uang quote pair (SOL untuk pair SOL):
        // basis pemicu exit murni SOL/SOL di paper.js triggerPct.
        priceNative: Number(pair.priceNative) || null,
        mcUsd: pair.marketCap || pair.fdv || 0,
        liquidityUsd: pair.liquidity?.usd || 0,
        volumeH1Usd: pair.volume?.h1 || 0,
        pcM5: pair.priceChange?.m5 ?? null,
        pcH1: pair.priceChange?.h1 ?? null,
        buysH1: pair.txns?.h1?.buys || 0,
        sellsH1: pair.txns?.h1?.sells || 0,
        pairAddress: pair.pairAddress || null,
        dexId: pair.dexId || null,
        quoteMint: pair.quoteToken?.address || null,
      });
    }
  }
  if (fallbacks) {
    for (const mint of mints) {
      const merged = mergeEnrichment(out.get(mint), fallbacks.get(mint));
      if (merged) out.set(mint, merged);
    }
  }
  return out;
}

const holderCache = new Map(); // mint -> { at, value: security|null }
// totalHolders hanya ada di report penuh, bukan report/summary.
// Nilai ini termasuk akun saldo nol — proksi, bukan holder aktif.
export function parseHoldersProxy(data) {
  return typeof data?.totalHolders === 'number' && Number.isFinite(data.totalHolders)
    ? data.totalHolders : null;
}

// Field keamanan dari report penuh RugCheck yang sama, untuk label
// shadow saja (tidak jadi gerbang). Hanya yang benar-benar ada di
// report gratis: top holder, dev/creator, score, risks, authority,
// lpLockedPct bila ada. Bundler/insider persen tidak dikarang —
// report gratis tidak memberikannya sebagai angka terpercaya.
// Field kosong = null (tidak terukur), bukan 0.
export function parseRugcheckSecurity(data) {
  if (!data || typeof data !== 'object') return null;
  const holders = Array.isArray(data.topHolders) ? data.topHolders : null;
  const pcts = holders
    ? holders.map(h => numOrNull(h?.pct)).filter(v => v != null)
    : null;
  const sumTop = (arr, n) => (arr && arr.length
    ? Math.round(arr.slice(0, n).reduce((a, b) => a + b, 0) * 100) / 100 : null);
  // Top holder mentah biasanya akun pool/bonding curve. Versi ex-known
  // hanya dihitung bila knownAccounts tersedia untuk mengecualikannya;
  // tanpa itu angkanya tidak terukur, bukan ditebak.
  const known = data.knownAccounts && typeof data.knownAccounts === 'object'
    ? new Set(Object.keys(data.knownAccounts)) : null;
  const exKnownPcts = holders && known
    ? holders
      .filter(h => !known.has(h?.owner) && !known.has(h?.address))
      .map(h => numOrNull(h?.pct)).filter(v => v != null)
    : null;
  // Dev %: creatorBalance (raw) vs supply (raw) report yang sama.
  // Bila tidak sebanding/kosong, pakai pct creator di topHolders bila
  // ada; creator di luar daftar top bukan berarti 0% — tidak terukur.
  const supply = numOrNull(data.token?.supply);
  const creatorBalance = numOrNull(data.creatorBalance);
  let devPct = null;
  if (supply > 0 && creatorBalance != null && creatorBalance >= 0 && creatorBalance <= supply * 1.0001) {
    devPct = Math.round((creatorBalance / supply) * 100 * 100) / 100;
  } else if (holders && data.creator) {
    const own = holders.find(h => h?.owner === data.creator);
    if (own) devPct = numOrNull(own.pct);
  }
  const authority = (v) => (v === undefined ? null : Boolean(v));
  return {
    measured: true,
    source: 'rugcheck_report',
    holdersProxy: parseHoldersProxy(data),
    topHolderPct: pcts && pcts.length ? pcts[0] : null,
    top10Pct: sumTop(pcts, 10),
    topHolderExKnownPct: exKnownPcts ? (exKnownPcts[0] ?? 0) : null,
    top10ExKnownPct: exKnownPcts ? (sumTop(exKnownPcts, 10) ?? 0) : null,
    devPct,
    creator: data.creator || null,
    score: numOrNull(data.score),
    scoreNormalised: numOrNull(data.score_normalised ?? data.scoreNormalised),
    risks: Array.isArray(data.risks)
      ? data.risks.slice(0, 12).map(r => ({
        name: r?.name || null, level: r?.level || null,
        value: r?.value == null ? null : String(r.value),
      }))
      : null,
    rugged: typeof data.rugged === 'boolean' ? data.rugged : null,
    mintAuthorityActive: authority(data.mintAuthority ?? data.token?.mintAuthority),
    freezeAuthorityActive: authority(data.freezeAuthority ?? data.token?.freezeAuthority),
    lpLockedPct: numOrNull(data.lpLockedPct),
  };
}

// Satu request report penuh melayani holder proksi (gerbang) dan label
// keamanan shadow. Sukses di-cache 30 menit; gagal hanya 2 menit
// supaya gangguan sesaat tidak meracuni kandidat yang sama setengah jam.
export async function rugcheckSecurity(mint) {
  const hit = holderCache.get(mint);
  const ttl = hit?.value != null ? 30 * 60_000 : 2 * 60_000;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  let value = null;
  try {
    const data = await getJson(`${RC}${mint}/report`, 10_000);
    value = parseRugcheckSecurity(data);
  } catch { value = null; }
  holderCache.set(mint, { at: Date.now(), value });
  // Cache tidak tumbuh tanpa batas selama bot jalan berhari-hari.
  if (holderCache.size > 1000) {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [k, v] of holderCache) if (v.at < cutoff) holderCache.delete(k);
    while (holderCache.size > 1000) holderCache.delete(holderCache.keys().next().value);
  }
  return value;
}

export async function holdersProxy(mint) {
  const sec = await rugcheckSecurity(mint);
  return sec?.holdersProxy ?? null;
}

// High 60 menit pool entry dari OHLCV candle 1 menit GeckoTerminal
// (currency USD, token base), untuk label jarak dari high saja.
// Candle di luar jendela 60 menit dibuang (interval kosong diskip
// GeckoTerminal, jadi limit 60 bisa menjangkau lebih lama pada pool
// sepi). Gagal/tidak ada candle = null (tidak terukur), tidak ditebak.
export function parseOhlcvHigh(data, now = Date.now(), windowMin = 60) {
  const list = data?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list) || !list.length) return null;
  const sinceSec = now / 1000 - windowMin * 60;
  let high = null, candles = 0, oldestSec = null;
  for (const row of list) {
    if (!Array.isArray(row)) continue;
    const ts = Number(row[0]), h = Number(row[2]);
    if (!Number.isFinite(ts) || ts < sinceSec || !Number.isFinite(h) || h <= 0) continue;
    candles += 1;
    if (high == null || h > high) high = h;
    if (oldestSec == null || ts < oldestSec) oldestSec = ts;
  }
  if (high == null) return null;
  return {
    highUsd: high,
    source: 'geckoterminal_ohlcv_1m',
    windowMin,
    candles,
    spanMin: oldestSec ? Math.round((now / 1000 - oldestSec) / 60) : null,
  };
}

const highCache = new Map(); // pool -> { at, value }
// Label OHLCV HANYA untuk kandidat lolos (priority=true), maks
// 1 request/menit dalam anggaran total GT 3/menit; sinyal tidak lolos
// jarak high-nya tidak_terukur, bukan request tambahan. Cache sukses
// 10 menit, gagal 5 menit: high bisa basi s.d. 10 menit, definisi
// kesegaran label berubah, strategi/PnL tidak.
export async function poolHighUsd(poolAddress, now = Date.now(), { priority = false, ...opts } = {}) {
  if (!poolAddress) return null;
  const hit = highCache.get(poolAddress);
  const ttl = hit?.value != null ? GT_LIMITS.highCacheMs : GT_LIMITS.highFailCacheMs;
  if (hit && now - hit.at < ttl) { gtStats.ohlcvCacheHits += 1; return hit.value; }
  if (!priority) { gtStats.ohlcvSkippedNonPriority += 1; return null; }
  if (now < gtCooldownUntil) { gtStats.ohlcvSkippedCooldown += 1; return null; }
  const win = pruneGtWindow(now);
  if (win.length >= GT_LIMITS.totalMaxPerMinute
    || win.filter(r => r.kind === 'ohlcv').length >= GT_LIMITS.ohlcvMaxPerMinute) {
    gtStats.ohlcvSkippedBudget += 1; return null;
  }
  const reqAt = await gtGate(now, opts);
  recordGtRequest(reqAt, 'ohlcv');
  let value = null;
  try {
    const data = await getJson(
      `${GT}/pools/${poolAddress}/ohlcv/minute?aggregate=1&limit=60&currency=usd&token=base`,
      10_000,
    );
    noteGtSuccess();
    value = parseOhlcvHigh(data, reqAt);
  } catch (e) { noteGtRateLimited(e, reqAt); value = null; }
  highCache.set(poolAddress, { at: reqAt, value });
  if (highCache.size > 500) {
    for (const [k, v] of highCache) if (reqAt - v.at >= GT_LIMITS.highCacheMs) highCache.delete(k);
    while (highCache.size > 500) highCache.delete(highCache.keys().next().value);
  }
  return value;
}

// --- Fee claim on-chain -------------------------------------------------
// Event distribusi fee pump.fun: discriminator 8 byte, lalu timestamp i64,
// mint, bondingCurve, sharingConfig, admin (4 pubkey), count u32,
// shareholders (pubkey+bps), distributed u64 lamport.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out || '1';
}

export function parseDistFees(data) {
  if (!Buffer.isBuffer(data) || data.length < 8 + 8 + 32 * 4 + 4) return null;
  if (data.subarray(0, 8).toString('hex') !== DISC_DIST_FEES_HEX) return null;
  const eventTs = Number(data.readBigInt64LE(8));
  let off = 8 + 8;
  const mint = base58(data.subarray(off, off + 32)); off += 32 * 4;
  const count = data.readUInt32LE(off); off += 4 + count * 34;
  if (data.length < off + 8) return null;
  const distributed = data.readBigUInt64LE(off);
  return { mint, distributedSol: Number(distributed) / 1e9, eventTs };
}

// Dedupe event fee claim. Dua subscription logsSubscribe (program pump +
// PumpSwap) mengirim notifikasi yang sama untuk tx yang menyebut kedua
// program, jadi claim yang sama bisa tiba dua kali berselisih milidetik.
// Kunci utama signature tx; tanpa signature pakai mint+amount+timestamp
// event on-chain. Claim sah berikutnya (signature/timestamp beda) tetap
// lolos. Entri kedaluwarsa dibuang supaya Map tidak tumbuh tanpa batas.
export function feeClaimKey(claim) {
  if (claim.signature) return `sig:${claim.signature}:${claim.mint}:${claim.distributedSol}`;
  return `evt:${claim.mint}:${claim.distributedSol}:${claim.eventTs ?? ''}`;
}

export function createFeeClaimDeduper(ttlMs = 10 * 60_000, maxEntries = 5_000) {
  const seen = new Map(); // key -> at (ms)
  return {
    // true bila claim baru (boleh diproses), false bila duplikat.
    accept(claim, now = Date.now()) {
      for (const [key, at] of seen) {
        if (now - at > ttlMs) seen.delete(key); else break;
      }
      const key = feeClaimKey(claim);
      if (seen.has(key)) return false;
      seen.set(key, now);
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return true;
    },
    size: () => seen.size,
  };
}

export function parseLogLine(line) {
  if (!line.startsWith('Program data: ')) return null;
  try { return parseDistFees(Buffer.from(line.slice(14), 'base64')); } catch { return null; }
}

// logsSubscribe mentions program pump + PumpSwap. Ini satu-satunya stream;
// yang diparse hanya baris Program data berdiskriminator fee, sisanya dibuang.
// RPC publik bisa memutus/throttle: reconnect backoff, dan kegagalan stream
// tidak mematikan bot (sumber polling tetap jalan, label feed di Mini App).
export function startFeeClaimStream(onClaim, cfg = CONFIG, log = console.log) {
  if (!cfg.feeClaimEnabled) { log('[fee] stream dimatikan via FEE_CLAIM_ENABLED=false'); return { stop() {}, notifications: () => 0, lastNotificationAt: () => null }; }
  let ws = null, stopped = false, backoff = 5_000, notifications = 0, lastNotificationAt = null, watchdog = null;
  const deduper = createFeeClaimDeduper();
  const connect = () => {
    if (stopped) return;
    try { ws = new WebSocket(cfg.wsUrl); } catch (e) { schedule(e); return; }
    ws.onopen = () => {
      backoff = 5_000;
      lastNotificationAt = Date.now();
      // Watchdog kematian diam-diam: koneksi half-open / subscription
      // ditolak RPC tidak memicu onclose, stream terlihat hidup tapi
      // tidak ada claim yang pernah tiba. Notifikasi logs program pump
      // normalnya mengalir terus; 3 menit sunyi = paksa reconnect.
      clearInterval(watchdog);
      watchdog = setInterval(() => {
        if (!stopped && lastNotificationAt && Date.now() - lastNotificationAt > 180_000) {
          log('[fee] stream sunyi >3 menit, paksa reconnect');
          lastNotificationAt = Date.now();
          try { ws.close(); } catch {}
        }
      }, 30_000);
      watchdog.unref?.();
      log(`[fee] logsSubscribe tersambung ${cfg.wsUrl}`);
      [PUMP_PROGRAM, PUMP_AMM].forEach((program, i) => ws.send(JSON.stringify({
        jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe',
        params: [{ mentions: [program] }, { commitment: 'confirmed' }],
      })));
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.error) {
        // Subscription ditolak RPC: jangan diam di koneksi kosong.
        log(`[fee] subscription error: ${JSON.stringify(msg.error).slice(0, 120)}`);
        try { ws.close(); } catch {}
        return;
      }
      const value = msg.params?.result?.value;
      if (msg.method !== 'logsNotification' || !value || value.err) return;
      notifications += 1; lastNotificationAt = Date.now();
      for (const line of value.logs || []) {
        const claim = parseLogLine(line);
        if (claim && claim.distributedSol >= cfg.minFeeClaimSol) {
          const full = { ...claim, signature: value.signature, at: Date.now() };
          // Notifikasi duplikat dari dua subscription dibuang di sini,
          // supaya hitungan feed dan poin overlap tidak dobel.
          if (deduper.accept(full, full.at)) onClaim(full);
        }
      }
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
    ws.onclose = () => schedule(new Error('ws closed'));
  };
  const schedule = (e) => {
    clearInterval(watchdog);
    if (stopped) return;
    log(`[fee] stream putus (${e.message}), reconnect ${backoff / 1000}dtk`);
    setTimeout(connect, backoff);
    backoff = Math.min(60_000, backoff * 2);
  };
  connect();
  return { stop() { stopped = true; clearInterval(watchdog); try { ws?.close(); } catch {} }, notifications: () => notifications, lastNotificationAt: () => lastNotificationAt };
}
