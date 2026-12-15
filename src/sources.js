import { CONFIG, PUMP_PROGRAM, PUMP_AMM, DISC_DIST_FEES_HEX } from './config.js';

// Sumber sinyal sendiri, semua publik gratis:
// 1. fee_claim  — logsSubscribe program pump/PumpSwap di RPC publik,
//    hanya event distribusi fee yang diparse, sisanya dibuang secepatnya.
// 2. trending   — GeckoTerminal trending pools Solana jendela 5 menit.
//    Jendela bawaan 24 jam isinya token tua/besar yang semuanya gugur
//    filter MC/umur Degen; 5 menit universe-nya pool PumpSwap muda aktif.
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

async function getJson(url, timeoutMs = 15_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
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

// --- Anggaran request GeckoTerminal (perbaikan 429, operasional saja) ---
// Hitungan sebelum perbaikan, per menit poll 60 detik:
//   discovery trending + new_pools = 2 request tetap, ditambah OHLCV
//   high60m untuk SETIAP sinyal tercatat (lolos atau overlap >=2 sumber)
//   yang pool-nya tidak ada di cache 2 menit — tanpa batas jumlah.
//   R sinyal tercatat berpool beda dalam satu siklus = 2 + R request
//   dalam menit itu (mis. R=10 -> 12, R=20 -> 22), dan pool yang sama
//   tercatat tiap poll meledak serempak tiap cache 2 menit kedaluwarsa.
// Sesudah perbaikan total GeckoTerminal bot ini <= 8/menit:
//   discovery tetap 2/menit (inti, tidak pernah di-cache/dilewati —
//   posisi tidak boleh dibuka dari discovery basi), OHLCV label maks
//   6 per 60 detik bergulir, sinyal non-prioritas (overlap tapi tidak
//   lolos) maks memakai 3 di antaranya supaya kandidat lolos selalu
//   kebagian sisa. Kelebihan = label tidak_terukur, bukan request.
//   Sesudah 429 GeckoTerminal mana pun, request OHLCV opsional berhenti
//   sementara (cooldown); discovery inti tetap dicoba tiap poll dan
//   kegagalan sebagian sumber tetap tidak membuang siklus.
// Ini hanya mengatur request label/discovery: ambang strategi, PnL,
// dan kesiapan live tidak disentuh.
export const GT_LIMITS = Object.freeze({
  discoveryPerPoll: 2,
  ohlcvMaxPerMinute: 6,
  ohlcvNonPriorityMaxPerMinute: 3,
  highCacheMs: 5 * 60_000, // sukses; label saja, high bisa basi s.d. 5 menit
  highFailCacheMs: 2 * 60_000,
  cooldownMs: 2 * 60_000, // bawaan bila 429 tanpa Retry-After
  cooldownMinMs: 60_000,
  cooldownMaxMs: 10 * 60_000,
});
let gtOhlcvWindow = []; // timestamp request OHLCV 60 detik terakhir
let gtCooldownUntil = 0;
const gtStats = {
  discoveryRequests: 0, ohlcvRequests: 0, ohlcvCacheHits: 0,
  ohlcvSkippedBudget: 0, ohlcvSkippedCooldown: 0,
  rateLimited: 0, lastRateLimitedAt: null,
};
export function gtRateStats(now = Date.now()) {
  gtOhlcvWindow = gtOhlcvWindow.filter(t => now - t < 60_000);
  return {
    ...gtStats,
    ohlcvLastMinute: gtOhlcvWindow.length,
    cooldownUntil: gtCooldownUntil || null,
    cooldownRemainingMs: Math.max(0, gtCooldownUntil - now),
  };
}
export function _resetGtRateForTest() {
  gtOhlcvWindow = [];
  gtCooldownUntil = 0;
  for (const k of Object.keys(gtStats)) gtStats[k] = k === 'lastRateLimitedAt' ? null : 0;
  highCache.clear();
}
function noteGtRateLimited(err, now) {
  if (err?.status !== 429 && !/HTTP 429\b/.test(err?.message || '')) return;
  const wanted = err.retryAfterMs || GT_LIMITS.cooldownMs;
  const cooldown = Math.min(GT_LIMITS.cooldownMaxMs, Math.max(GT_LIMITS.cooldownMinMs, wanted));
  gtCooldownUntil = Math.max(gtCooldownUntil, now + cooldown);
  gtStats.rateLimited += 1;
  gtStats.lastRateLimitedAt = now;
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

// Mengembalikan Map mint -> { sources:Set, poolCreatedAt, gt }
// gt = enrichment cadangan dari pool GeckoTerminal berreserve terbesar.
export async function fetchDiscovery(now = Date.now()) {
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
  // duration=5m: universe token muda aktif. Bawaan 24 jam salah kelas
  // untuk filter Degen (MC $25-100K, umur <= 1 jam).
  // Kegagalan satu sumber (mis. 429 GeckoTerminal di satu endpoint)
  // tidak membuang sumber lain yang berhasil; error dicatat di
  // found.errors supaya terlihat di log/feed, bukan diam. Dua-duanya
  // gagal baru throw (siklus error, funnel lama tetap tampil).
  const errors = [];
  // Discovery inti selalu dicoba segar tiap poll, termasuk selama
  // cooldown label sesudah 429: tidak ada cache discovery, jadi posisi
  // tidak pernah dibuka dari data discovery basi. 429 di sini hanya
  // menghentikan request OHLCV opsional, bukan discovery berikutnya.
  try {
    gtStats.discoveryRequests += 1;
    const trending = await getJson(`${GT}/trending_pools?page=1&duration=5m`);
    for (const p of trending.data || []) add(p, 'trending');
  } catch (e) { noteGtRateLimited(e, now); errors.push(`trending: ${e.message}`); }
  try {
    gtStats.discoveryRequests += 1;
    const fresh = await getJson(`${GT}/new_pools?page=1`);
    for (const p of fresh.data || []) {
      const dex = p.relationships?.dex?.data?.id || '';
      // Pool PumpSwap baru = token baru graduated dari bonding curve.
      if (dex.includes('pumpswap')) add(p, 'graduated');
    }
  } catch (e) { noteGtRateLimited(e, now); errors.push(`graduated: ${e.message}`); }
  if (errors.length === 2) throw new Error(errors.join('; '));
  found.errors = errors;
  return found;
}

// Gabung enrichment DexScreener (utama) dengan cadangan GeckoTerminal.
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
// Cache sukses 5 menit (sebelumnya 2): sinyal token sama berulang tiap
// poll tidak membakar rate limit GeckoTerminal untuk label yang sama.
// Konsekuensi jujur: high yang dipakai bisa basi sampai 5 menit (jendela
// 60 menitnya berakhir saat request terakhir, bukan saat sinyal ini) —
// definisi kesegaran label berubah, strategi/PnL tidak. Gagal hanya
// di-cache 2 menit supaya gangguan sesaat tidak lama jadi tidak_terukur.
// priority=true untuk kandidat lolos (calon posisi/trade, labelnya yang
// masuk ringkasan shadow); non-prioritas dibatasi lebih ketat di atas.
export async function poolHighUsd(poolAddress, now = Date.now(), { priority = false } = {}) {
  if (!poolAddress) return null;
  const hit = highCache.get(poolAddress);
  const ttl = hit?.value != null ? GT_LIMITS.highCacheMs : GT_LIMITS.highFailCacheMs;
  if (hit && now - hit.at < ttl) { gtStats.ohlcvCacheHits += 1; return hit.value; }
  // Cooldown sesudah 429: label berhenti menembak, discovery tetap jalan.
  // Hasil lewati tidak di-cache, jadi sesudah cooldown bisa dicoba lagi.
  if (now < gtCooldownUntil) { gtStats.ohlcvSkippedCooldown += 1; return null; }
  gtOhlcvWindow = gtOhlcvWindow.filter(t => now - t < 60_000);
  const cap = priority ? GT_LIMITS.ohlcvMaxPerMinute : GT_LIMITS.ohlcvNonPriorityMaxPerMinute;
  if (gtOhlcvWindow.length >= cap) { gtStats.ohlcvSkippedBudget += 1; return null; }
  // Request gagal pun menghabiskan kuota server, jadi dihitung di muka.
  gtOhlcvWindow.push(now);
  gtStats.ohlcvRequests += 1;
  let value = null;
  try {
    const data = await getJson(
      `${GT}/pools/${poolAddress}/ohlcv/minute?aggregate=1&limit=60&currency=usd&token=base`,
      10_000,
    );
    value = parseOhlcvHigh(data, now);
  } catch (e) { noteGtRateLimited(e, now); value = null; }
  highCache.set(poolAddress, { at: now, value });
  if (highCache.size > 500) {
    for (const [k, v] of highCache) if (now - v.at >= GT_LIMITS.highCacheMs) highCache.delete(k);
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
