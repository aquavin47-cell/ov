// Integrasi GMGN OpenAPI (read-only) untuk rank + kline pullback token tua
// dan label keamanan. Bukan jalur live/trading: tidak ada swap,
// order, wallet Solana, atau eksekusi apa pun di file ini.
//
// Auth resmi GMGN (docs/skills GMGNAI):
// - Rute baca normal (rank, kline, token info/security): header X-APIKEY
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
  rankRequests: 0, labelRequests: 0, skippedCadence: 0,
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
  lastKlineAt = 0;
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

// Label keamanan GMGN ternormalisasi persen. Field kosong = null
// (tidak terukur), bukan 0. Sumber rank row, token info (stat/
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
    source: security || info ? 'gmgn_token_info_security' : 'gmgn_rank',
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


// Rank 24h universe pullback. Filter server hanya mempersempit
// request; gerbang lokal di scoring.js tetap menilai semua field.
export function gmgnRankParams(cfg = CONFIG) {
  return {
    chain: 'sol', interval: '24h', limit: 100, order_by: 'volume', direction: 'desc',
    filters: ['renounced', 'frozen', 'not_wash_trading'],
    min_marketcap: cfg.mcMinUsd, max_marketcap: cfg.mcMaxUsd,
    min_liquidity: cfg.minLiquidityUsd, min_volume: cfg.minVolume24Usd,
    min_created: `${cfg.minAgeHours}h`,
    max_top10_holder_rate: cfg.maxTop10Pct / 100,
    max_bundler_rate: cfg.maxBundlerPct / 100,
    max_insider_rate: cfg.maxInsiderPct / 100,
    max_dev_team_hold_rate: cfg.maxDevPct / 100,
  };
}
const MIGRATED = /pump_amm|raydium|meteora|orca|pool_/i;
export function parseRankRow(row, now = Date.now()) {
  const mint = row?.address || row?.mint || row?.token_address;
  if (typeof mint !== 'string' || mint.length < 32) return null;
  const created = numOrNull(row.creation_timestamp ?? row.created_timestamp);
  const security = parseGmgnSecurity(row);
  // Rank membawa dev_team_hold_rate, bukan creator_balance_rate.
  if (security.devPct == null) security.devPct = security.devTeamHoldPct;
  security.honeypot = boolOrNull(row.is_honeypot);
  return {
    mint, symbol: row.symbol || mint.slice(0, 6),
    priceUsd: num(row.price), mcUsd: num(row.market_cap) || num(row.usd_market_cap),
    liquidityUsd: num(row.liquidity), volume24Usd: num(row.volume),
    ageHours: created ? Math.max(0, (now / 1000 - created) / 3600) : null,
    migrated: MIGRATED.test(String(row.exchange || row.launchpad_platform || '')),
    exchange: row.exchange || null, launchpadPlatform: row.launchpad_platform || null,
    holderCount: numOrNull(row.holder_count), security,
    shadow: { smartDegenCount: security.smartDegenCount, renownedCount: security.renownedCount,
      feeClaim: null, rugRatio: security.rugRatio },
    sources: ['gmgn_rank24h'],
  };
}
export async function fetchGmgnRank(now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env; const status = gmgnStatus(env, opts);
  const meta = { enabled: status.enabled, reason: status.reason, requests: 0, seen: 0,
    skipped: null, rateLimited: 0, cooldownSec: 0 };
  if (!status.enabled) return { candidates: [], meta, errors: [] };
  if (now < state.cooldownUntil) { meta.skipped = 'backoff'; meta.cooldownSec = Math.ceil((state.cooldownUntil - now) / 1000); return { candidates: [], meta, errors: [] }; }
  try {
    meta.requests += 1; stats.rankRequests += 1;
    const payload = await gmgnRequest('/v1/market/rank', {
      params: gmgnRankParams(), env, now, fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    const rows = payload?.data?.rank || payload?.data?.data?.rank || payload?.data || [];
    if (!Array.isArray(rows)) throw new Error('respons rank GMGN bukan array');
    meta.seen = rows.length; stats.seen += rows.length;
    state.backoffMs = GMGN_LIMITS.backoffBaseMs;
    return { candidates: rows.map(r => parseRankRow(r, now)).filter(Boolean), meta, errors: [] };
  } catch (e) {
    if (noteCooldown(e, now)) meta.rateLimited = 1;
    meta.cooldownSec = Math.ceil(Math.max(0, state.cooldownUntil - now) / 1000);
    return { candidates: [], meta, errors: [`gmgn_rank: ${e.message}`] };
  }
}
export function parseKline(payload, now = Date.now()) {
  const rows = payload?.data?.list || payload?.data?.data?.list || payload?.data || [];
  if (!Array.isArray(rows)) return [];
  return rows.map(r => {
    // Respons resmi: time Unix detik. Nilai milidetik dinormalisasi
    // supaya perubahan satuan tidak membuang semua candle diam-diam.
    const rawTime = num(r.time);
    return {
      time: rawTime > 1e12 ? Math.floor(rawTime / 1000) : rawTime,
      open: num(r.open), high: num(r.high), low: num(r.low),
      close: num(r.close), amountUsd: num(r.amount),
    };
  }).filter(c => c.time > 0 && c.close > 0 && c.high >= c.low)
    .filter(c => (c.time + 900) * 1000 <= now) // candle 15m tertutup saja
    .sort((a, b) => a.time - b.time);
}
// Kline bobot rate-limit 2, bucket Free 5/detik: jeda minimum antar
// request kline supaya 17-20 kandidat satu siklus tidak memicu 429
// beruntun yang lalu terlihat sebagai kline_kurang.
let lastKlineAt = 0;
export async function fetchGmgnKline(mint, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnEnabled(env, opts) || now < state.cooldownUntil) return null;
  const waitMs = Math.max(0, lastKlineAt + 500 - now);
  if (waitMs > 0 && !opts.noPacing) await new Promise(r => setTimeout(r, waitMs));
  lastKlineAt = Date.now();
  try {
    stats.labelRequests += 1;
    // API token_kline meminta from/to Unix MILIDETIK; CLI resmi
    // menerima detik lalu mengonversi. Mengirim detik membuat
    // jendela jatuh di 1970 dan list kosong (kline_kurang semua).
    const payload = await gmgnRequest('/v1/market/token_kline', {
      params: { chain: 'sol', address: mint, resolution: '15m',
        from: now - 36 * 3600 * 1000, to: now },
      env, now: Date.now(), fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    return parseKline(payload, Date.now());
  } catch (e) { noteCooldown(e, Date.now()); return null; }
}
