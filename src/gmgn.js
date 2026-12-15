// Integrasi GMGN OpenAPI (read-only) untuk discovery trenches completed
// dan label keamanan shadow. Bukan jalur live/trading: tidak ada swap,
// order, wallet Solana, atau eksekusi apa pun di file ini.
//
// Auth resmi GMGN (docs/skills GMGNAI):
// - Rute baca normal (trenches, token info/security): header X-APIKEY
//   + query timestamp (unix detik, jendela ±5 detik) + client_id UUID
//   unik. Signature TIDAK diminta rute normal.
// - Rute kritis (trade) memakai X-Signature Ed25519 atas pesan
//   "{sub_path}:{sorted_query_string}:{request_body}:{timestamp}".
//   Bot ini tidak memakai rute kritis; signer diimplementasikan dan
//   diuji supaya file private key yang dipasang user terbukti pasangan
//   Ed25519 yang sah sebelum GMGN diaktifkan sebagai sumber utama.
// Aktivasi mensyaratkan GMGN_API_KEY (env/.env VPS) DAN file private
// key Ed25519 di VPS (GMGN_PRIVATE_KEY_PATH, bawaan ~/gmgn_private.pem).
// Key/private key tidak pernah dilog, dijurnal, dikirim ke Mini App,
// atau masuk repo. Tanpa keduanya perilaku bot lama persis.
//
// Rate limit GMGN leaky bucket per plan (Free 5/5): trenches bobot 2,
// token info/security bobot 1. Pemakaian kita jauh di bawahnya:
// trenches 1/menit, label token hanya sinyal tercatat dengan cache
// 30 menit. 401/403/429 -> backoff eksponensial 2..30 menit menghormati
// reset_at/X-RateLimit-Reset; request berulang saat ban memperpanjang
// ban GMGN, jadi selama cooldown nol request GMGN.

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { CONFIG } from './config.js';

const BASE = 'https://openapi.gmgn.ai';

export const GMGN_LIMITS = Object.freeze({
  intervalMs: 60_000,
  cacheMs: 180_000,
  labelCacheMs: 30 * 60_000,
  labelFailCacheMs: 2 * 60_000,
  backoffBaseMs: 2 * 60_000,
  backoffMaxMs: 30 * 60_000,
  limit: 80,
});

// Platform Solana bawaan server (dari dokumentasi trenches); passing
// daftar ini menggantikan allow-list bawaan, jadi daftarnya lengkap,
// bukan dipersempit ke Pump.fun saja (itu mengubah universe diam-diam).
export const GMGN_SOL_PLATFORMS = Object.freeze([
  'Pump.fun', 'pump_mayhem', 'pump_mayhem_agent', 'pump_agent',
  'letsbonk', 'bonkers', 'bags', 'memoo', 'liquid', 'bankr', 'zora',
  'surge', 'anoncoin', 'moonshot_app', 'wendotdev', 'heaven', 'sugar',
  'token_mill', 'believe', 'trendsfun', 'trends_fun', 'jup_studio',
  'Moonshot', 'boop', 'ray_launchpad', 'meteora_virtual_curve', 'xstocks',
]);
// Quote address type dari client resmi gmgn-cli (bentuk body v2);
// tanpa field ini server menjawab kolom kosong.
const QUOTE_ADDRESS_TYPES = [4, 5, 3, 1, 13, 0];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pct = (rate) => (rate == null ? null : Math.round(rate * 100 * 100) / 100);
const boolOrNull = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'yes' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'no' || v === 'false') return false;
  return null;
};

export function gmgnPrivateKeyPath(env = process.env) {
  const raw = String(env.GMGN_PRIVATE_KEY_PATH || '~/gmgn_private.pem').trim();
  if (raw === '~') return homedir();
  if (raw.startsWith('~/')) return `${homedir()}/${raw.slice(2)}`;
  return raw;
}

// Cache pasangan key terverifikasi per path; isi private key tidak
// disimpan di luar KeyObject dan tidak pernah dikeluarkan dari modul.
let keyCache = { path: null, pemHash: null, keyObject: null, ok: false, reason: null };

function loadPrivateKey(env, opts = {}) {
  const path = gmgnPrivateKeyPath(env);
  const read = opts.readFileSync || readFileSync;
  const exists = opts.existsSync || existsSync;
  let pem;
  try {
    if (!exists(path)) return { ok: false, reason: 'file_private_key_tidak_ada', path };
    pem = read(path, 'utf8');
  } catch {
    return { ok: false, reason: 'file_private_key_tidak_terbaca', path };
  }
  if (keyCache.path === path && keyCache.pemHash === pem.length && keyCache.ok) {
    return { ok: true, keyObject: keyCache.keyObject, path };
  }
  try {
    const keyObject = createPrivateKey(pem);
    if (keyObject.asymmetricKeyType !== 'ed25519') {
      return { ok: false, reason: 'private_key_bukan_ed25519', path };
    }
    // Bukti pasangan sah: tanda tangan pesan uji terverifikasi public
    // key turunannya. Ini tidak membuktikan public key yang terdaftar
    // di GMGN pasangan yang sama — itu hanya terbukti request pertama.
    const probe = Buffer.from('overlap-gmgn-key-check');
    const signature = sign(null, probe, keyObject);
    if (!verify(null, probe, createPublicKey(keyObject), signature)) {
      return { ok: false, reason: 'private_key_gagal_uji_tanda_tangan', path };
    }
    keyCache = { path, pemHash: pem.length, keyObject, ok: true, reason: null };
    return { ok: true, keyObject, path };
  } catch {
    return { ok: false, reason: 'private_key_tidak_valid', path };
  }
}

// Status aktivasi tanpa membocorkan nilai key/path lengkap ke log
// publik Mini App; path hanya untuk pesan startup lokal VPS.
export function gmgnStatus(env = process.env, opts = {}) {
  const hasKey = Boolean(env.GMGN_API_KEY && String(env.GMGN_API_KEY).trim());
  if (!hasKey) return { enabled: false, reason: 'tanpa_api_key' };
  const loaded = loadPrivateKey(env, opts);
  if (!loaded.ok) return { enabled: false, reason: loaded.reason, privateKeyPath: loaded.path };
  return { enabled: true, reason: 'aktif', privateKeyPath: loaded.path };
}

export function gmgnEnabled(env = process.env, opts = {}) {
  return gmgnStatus(env, opts).enabled;
}

// Query string terurut untuk pesan tanda tangan rute kritis GMGN:
// kunci alfabetis, nilai array diulang k=v terurut nilai.
export function gmgnSortedQuery(params = {}) {
  const usp = new URLSearchParams();
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const v of [...value].filter(x => x != null).map(String).sort()) usp.append(key, v);
    } else {
      usp.append(key, String(value));
    }
  }
  return usp.toString();
}

export function gmgnSignMessage(subPath, params, body, timestamp) {
  const bodyText = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return `${subPath}:${gmgnSortedQuery(params)}:${bodyText}:${timestamp}`;
}

// Tanda tangan Ed25519 base64 persis skema rute kritis GMGN. Dipakai
// uji mock dan validasi pasangan key; rute baca normal tidak mengirim
// X-Signature karena dokumentasi resmi tidak memintanya di sana.
export function gmgnSign(privateKey, subPath, params, body, timestamp) {
  const keyObject = typeof privateKey === 'string' || Buffer.isBuffer(privateKey)
    ? createPrivateKey(privateKey) : privateKey;
  const message = gmgnSignMessage(subPath, params, body, timestamp);
  return sign(null, Buffer.from(message), keyObject).toString('base64');
}

// --- State rate limit / cache -------------------------------------------
const state = {
  nextDueAt: 0,
  cache: new Map(), // mint -> poolCreatedAt|null, label overlap saja
  cachedAt: null,
  cooldownUntil: 0,
  backoffMs: GMGN_LIMITS.backoffBaseMs,
};
const labelCache = new Map(); // mint -> { at, value }
const stats = {
  trenchesRequests: 0, labelRequests: 0, skippedCadence: 0,
  skippedCooldown: 0, rateLimited: 0, lastRateLimitedAt: null,
  seen: 0, fit: 0,
};

export function gmgnStats(now = Date.now()) {
  return {
    ...stats,
    cooldownUntil: state.cooldownUntil || null,
    cooldownRemainingMs: Math.max(0, state.cooldownUntil - now),
    nextBackoffMs: state.backoffMs,
  };
}

export function _resetGmgnForTest() {
  state.nextDueAt = 0;
  state.cache = new Map();
  state.cachedAt = null;
  state.cooldownUntil = 0;
  state.backoffMs = GMGN_LIMITS.backoffBaseMs;
  labelCache.clear();
  keyCache = { path: null, pemHash: null, keyObject: null, ok: false, reason: null };
  for (const k of Object.keys(stats)) stats[k] = k === 'lastRateLimitedAt' ? null : 0;
}

function noteCooldown(err, now) {
  if (![401, 403, 429].includes(err?.status)) return false;
  const resetMs = err.resetAtMs && err.resetAtMs > now ? err.resetAtMs - now : 0;
  const cooldown = Math.min(GMGN_LIMITS.backoffMaxMs,
    Math.max(60_000, resetMs, err.retryAfterMs || 0, state.backoffMs));
  state.cooldownUntil = Math.max(state.cooldownUntil, now + cooldown);
  state.backoffMs = Math.min(GMGN_LIMITS.backoffMaxMs,
    Math.max(state.backoffMs * 2, cooldown));
  stats.rateLimited += 1;
  stats.lastRateLimitedAt = now;
  return true;
}

async function gmgnRequest(path, {
  method = 'GET', params = {}, body = null, env = process.env,
  fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 15_000,
  signRequest = false, uuid = randomUUID,
} = {}) {
  const timestamp = Math.floor(now / 1000);
  const query = { ...params, timestamp, client_id: uuid() };
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, String(x));
    else if (v != null) url.searchParams.set(k, String(v));
  }
  const headers = {
    'X-APIKEY': String(env.GMGN_API_KEY).trim(),
    accept: 'application/json',
  };
  let bodyText = null;
  if (body != null) {
    bodyText = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  if (signRequest) {
    const loaded = loadPrivateKey(env);
    if (!loaded.ok) throw new Error(`GMGN private key: ${loaded.reason}`);
    headers['X-Signature'] = gmgnSign(loaded.keyObject, path, query, bodyText, timestamp);
  }
  const res = await fetchImpl(url, {
    method, headers, body: bodyText ?? undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let payload = null;
  try { payload = await res.json(); } catch { /* body bukan JSON */ }
  const code = payload?.code;
  if (!res.ok || (code != null && code !== 0 && code !== '0')) {
    const status = res.ok ? Number(code) || res.status : res.status;
    const rawMsg = payload?.message || payload?.error || res.statusText || '';
    // Pesan error tidak memuat API key (key hanya di header request).
    const err = new Error(`HTTP ${status} GMGN ${path}${rawMsg ? ` ${String(rawMsg).slice(0, 120)}` : ''}`);
    err.status = status;
    const resetAt = Number(payload?.reset_at);
    if (Number.isFinite(resetAt) && resetAt > 0) err.resetAtMs = resetAt * 1000;
    const resetHeader = Number(res.headers?.get?.('x-ratelimit-reset'));
    if (Number.isFinite(resetHeader) && resetHeader > 0) {
      err.resetAtMs = Math.max(err.resetAtMs || 0, resetHeader * 1000);
    }
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
    throw err;
  }
  return payload;
}

// Filter server trenches disamakan sedekat mungkin dengan filter
// Degen lokal atas perintah user 2026-12-15. Field resmi GMGN
// (dokumentasi gmgn-market): min/max_marketcap, min_liquidity,
// min_holder_count, max_created (durasi umur token, mis. "60m").
// Yang TIDAK bisa dipetakan sama persis dan tetap disaring lokal:
// flow 1 jam (pcH1 tidak negatif + net buyer ratio 1 jam >= 0,2;
// GMGN hanya net buy/buys/sells 24 jam), harga > 0, prescore, dan
// momentum. Definisi holder juga beda: server memakai holder_count
// GMGN, gerbang lokal tetap proksi RugCheck totalHolders (termasuk
// saldo nol) — ambang lokal tidak dilonggarkan. Umur server dari
// created_timestamp token, lokal dari pair tertua; keduanya dicek.
// Tanpa filter tambahan di luar Degen (mis. min_smart_degen_count).
export function gmgnServerFilters(cfg = CONFIG) {
  return {
    min_marketcap: cfg.mcMinUsd,
    max_marketcap: cfg.mcMaxUsd,
    min_liquidity: cfg.minLiquidityUsd,
    min_holder_count: cfg.minHoldersProxy,
    max_created: `${cfg.maxAgeMin}m`,
  };
}

export const GMGN_SERVER_FILTERS = Object.freeze(gmgnServerFilters());

export function gmgnServerFilterText(filters = GMGN_SERVER_FILTERS) {
  return `filter server GMGN=Degen MC $${filters.min_marketcap}-${filters.max_marketcap} liq>=$${filters.min_liquidity} holder>=${filters.min_holder_count} umur<=${filters.max_created}`;
}

// Body trenches v2: hanya kategori completed + filter server di atas.
export function gmgnTrenchesBody(limit = GMGN_LIMITS.limit, cfg = CONFIG) {
  return {
    version: 'v2',
    completed: {
      filters: ['offchain', 'onchain'],
      launchpad_platform: [...GMGN_SOL_PLATFORMS],
      quote_address_type: [...QUOTE_ADDRESS_TYPES],
      launchpad_platform_v2: true,
      ...gmgnServerFilters(cfg),
      limit,
    },
  };
}

// Label keamanan GMGN ternormalisasi persen. Field kosong = null
// (tidak terukur), bukan 0. Sumber trenches row, token info (stat/
// wallet_tags_stat/dev), dan token security digabung apa adanya;
// label saja, tidak ada gerbang yang membacanya.
export function parseGmgnSecurity(row = {}, info = null, security = null) {
  const stat = info?.stat || {};
  const tags = info?.wallet_tags_stat || {};
  const dev = info?.dev || {};
  const first = (...vals) => {
    for (const v of vals) {
      const n = numOrNull(v);
      if (n != null) return n;
    }
    return null;
  };
  const measured = Boolean(row && Object.keys(row).length) || Boolean(info) || Boolean(security);
  if (!measured) return { measured: false, reason: 'tidak_terukur', source: 'gmgn' };
  return {
    measured: true,
    source: security || info ? 'gmgn_token_info_security' : 'gmgn_trenches',
    bundlerPct: pct(first(row.bundler_trader_amount_rate, row.bundler_rate,
      security?.bundler_trader_amount_rate, stat.top_bundler_trader_percentage)),
    sniperCount: first(row.sniper_count, security?.sniper_count, tags.sniper_wallets),
    top70SniperHoldPct: pct(first(row.top70_sniper_hold_rate, security?.top70_sniper_hold_rate)),
    insiderPct: pct(first(row.rat_trader_amount_rate, security?.rat_trader_amount_rate,
      stat.top_rat_trader_percentage)),
    suspectedInsiderHoldPct: pct(first(row.suspected_insider_hold_rate,
      security?.suspected_insider_hold_rate)),
    entrapmentPct: pct(first(row.entrapment_ratio, stat.top_entrapment_trader_percentage)),
    devPct: pct(first(row.creator_balance_rate, security?.creator_balance_rate,
      stat.creator_hold_rate)),
    devTeamHoldPct: pct(first(row.dev_team_hold_rate, security?.dev_team_hold_rate,
      stat.dev_team_hold_rate)),
    creatorTokenStatus: row.creator_token_status || security?.creator_token_status
      || dev.creator_token_status || null,
    top10Pct: pct(first(row.top_10_holder_rate, security?.top_10_holder_rate,
      stat.top_10_holder_rate, dev.top_10_holder_rate)),
    smartDegenCount: first(row.smart_degen_count, tags.smart_wallets),
    renownedCount: first(row.renowned_count, tags.renowned_wallets),
    holderCount: first(row.holder_count, info?.holder_count, stat.holder_count),
    rugRatio: first(row.rug_ratio, security?.rug_ratio),
    washTrading: boolOrNull(row.is_wash_trading ?? security?.is_wash_trading),
    renouncedMint: boolOrNull(row.renounced_mint ?? security?.renounced_mint),
    renouncedFreeze: boolOrNull(row.renounced_freeze_account ?? security?.renounced_freeze_account),
    launchpadPlatform: row.launchpad_platform || info?.launchpad_platform || null,
    exchange: row.exchange || info?.pool?.exchange || null,
  };
}

// Baris trenches completed -> enrichment cadangan bentuk yang sama
// dengan DexScreener/GT/Jupiter. DexScreener tetap enrichment utama;
// ini hanya mengisi bila DexScreener belum mengindeks. buys/sells 1 jam
// hanya bila field-nya benar-benar ada, tidak diturunkan dari 24 jam.
export function gmgnTrenchesEnrichment(row) {
  const createdSec = numOrNull(row?.created_timestamp ?? row?.creation_timestamp);
  const priceRaw = row?.price && typeof row.price === 'object' ? row.price.price : row?.price;
  return {
    symbol: row?.symbol || undefined,
    priceUsd: num(priceRaw),
    mcUsd: num(row?.usd_market_cap) || num(row?.market_cap),
    liquidityUsd: num(row?.liquidity),
    volumeH1Usd: num(row?.volume_1h),
    pcM5: numOrNull(row?.price_change_percent5m),
    pcH1: numOrNull(row?.price_change_percent1h),
    buysH1: num(row?.buys_1h),
    sellsH1: num(row?.sells_1h),
    oldestPairAt: createdSec ? createdSec * 1000 : null,
    pairAddress: row?.pool_address || row?.biggest_pool_address || null,
    dexId: row?.exchange || null,
    quoteMint: null,
    enrichmentSource: 'gmgn_trenches',
    gmgnHolderCount: numOrNull(row?.holder_count),
  };
}

// Discovery trenches completed 1/menit. Mengembalikan Map mint ->
// { enrichment, gmgn, poolCreatedAt } segar siklus ini saja, plus meta
// funnel. Cache hanya label overlap (cachedSources di sources.js).
// Tidak throw: gagal/backoff berarti siklus lanjut sumber lain, TANPA
// fallback diam-diam ke trending GeckoTerminal (universe harus tetap
// terbaca per label; bolong satu siklus lebih jujur daripada campur).
export async function fetchGmgnDiscovery(now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  const status = gmgnStatus(env, opts);
  const meta = {
    enabled: status.enabled, reason: status.reason, fetched: false,
    skipped: null, requests: 0, rateLimited: 0, cooldownSec: 0,
    seen: 0, fit: 0, serverFilters: { ...GMGN_SERVER_FILTERS },
  };
  const entries = new Map();
  const errors = [];
  if (!status.enabled) return { entries, meta, errors, cache: state.cache, cachedAt: state.cachedAt };
  if (!opts.force && now < state.nextDueAt) {
    stats.skippedCadence += 1; meta.skipped = 'kadens';
  } else if (now < state.cooldownUntil) {
    stats.skippedCooldown += 1; meta.skipped = 'backoff';
  } else {
    try {
      stats.trenchesRequests += 1; meta.requests += 1;
      const payload = await gmgnRequest('/v1/trenches', {
        method: 'POST', params: { chain: 'sol' },
        body: gmgnTrenchesBody(), env, now,
        fetchImpl: opts.fetchImpl || globalThis.fetch,
        uuid: opts.uuid,
      });
      const rows = payload?.data?.completed || payload?.data?.data?.completed || [];
      if (!Array.isArray(rows)) throw new Error('respons trenches GMGN bukan array completed');
      meta.seen = rows.length; stats.seen += rows.length;
      const cache = new Map();
      for (const row of rows) {
        const mint = row?.address || row?.mint || row?.token_address;
        if (typeof mint !== 'string' || mint.length < 32) continue;
        const enrichment = gmgnTrenchesEnrichment(row);
        entries.set(mint, {
          enrichment,
          gmgn: parseGmgnSecurity(row),
          poolCreatedAt: enrichment.oldestPairAt,
        });
        cache.set(mint, enrichment.oldestPairAt);
      }
      meta.fit = entries.size; stats.fit += entries.size;
      state.cache = cache; state.cachedAt = now;
      state.nextDueAt = now + GMGN_LIMITS.intervalMs;
      state.backoffMs = GMGN_LIMITS.backoffBaseMs;
      meta.fetched = true;
    } catch (e) {
      errors.push(`trenches_gmgn: ${e.message}`);
      if (noteCooldown(e, now)) {
        meta.rateLimited = 1;
        state.nextDueAt = state.cooldownUntil;
      } else {
        state.nextDueAt = now + 60_000;
      }
    }
  }
  meta.cooldownSec = Math.ceil(Math.max(0, state.cooldownUntil - now) / 1000);
  return { entries, meta, errors, cache: state.cache, cachedAt: state.cachedAt };
}

// Label token info+security untuk sinyal tercatat yang tidak datang
// dari trenches (fee claim/recent/graduated). Cache 30 menit sukses,
// 2 menit gagal. Gagal = label tidak_terukur, tidak memblokir paper.
export async function gmgnTokenLabel(mint, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnEnabled(env, opts)) return null;
  const hit = labelCache.get(mint);
  const ttl = hit?.value?.measured ? GMGN_LIMITS.labelCacheMs : GMGN_LIMITS.labelFailCacheMs;
  if (hit && now - hit.at < ttl) return hit.value;
  if (now < state.cooldownUntil) return { measured: false, reason: 'backoff', source: 'gmgn' };
  let value;
  try {
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    stats.labelRequests += 2;
    const infoPayload = await gmgnRequest('/v1/token/info', {
      params: { chain: 'sol', address: mint }, env, now, fetchImpl, uuid: opts.uuid,
    });
    const secPayload = await gmgnRequest('/v1/token/security', {
      params: { chain: 'sol', address: mint }, env, now, fetchImpl, uuid: opts.uuid,
    });
    const info = infoPayload?.data?.data || infoPayload?.data || infoPayload;
    const security = secPayload?.data?.data || secPayload?.data || secPayload;
    value = parseGmgnSecurity({}, info, security);
  } catch (e) {
    noteCooldown(e, now);
    value = { measured: false, reason: 'gagal', source: 'gmgn' };
  }
  labelCache.set(mint, { at: now, value });
  if (labelCache.size > 1000) {
    for (const [k, v] of labelCache) {
      if (now - v.at >= GMGN_LIMITS.labelCacheMs) labelCache.delete(k);
    }
    while (labelCache.size > 1000) labelCache.delete(labelCache.keys().next().value);
  }
  return value;
}
