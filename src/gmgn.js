// GMGN OpenAPI read-only untuk bot trenches: trenches new_creation +
// kline volume. Bukan jalur live/trading: tidak ada swap/order/wallet.
// Auth rute baca normal: header X-APIKEY + query timestamp + client_id
// UUID. Aktivasi mensyaratkan GMGN_API_KEY (env/.env VPS) DAN file
// private key Ed25519 GMGN yang sah di VPS (GMGN_PRIVATE_KEY_PATH,
// bawaan ~/gmgn_private.pem), sama seperti integrasi ov sebelumnya yang
// terbukti jalan. Key tidak pernah dilog/dijurnal/Mini App/repo.
// Rate limit: trenches bobot 2 (2/menit), kline bobot 2 (kandidat
// maks 5/cycle 30dtk + volume posisi maks 3/menit). 401/403/429 ->
// backoff eksponensial 2..30 menit menghormati reset_at; selama
// cooldown nol request GMGN (request saat ban memperpanjang ban).
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { CONFIG } from './config.js';

const BASE = 'https://openapi.gmgn.ai';
const QUOTE_ADDRESS_TYPES = [4, 5, 3, 1, 13, 0]; // bentuk body v2 client resmi
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const firstNum = (...vals) => { for (const v of vals) { const n = numOrNull(v); if (n != null) return n; } return null; };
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
let keyCache = { path: null, len: null, ok: false };
function loadPrivateKey(env, opts = {}) {
  const path = gmgnPrivateKeyPath(env);
  const read = opts.readFileSync || readFileSync;
  const exists = opts.existsSync || existsSync;
  let pem;
  try {
    if (!exists(path)) return { ok: false, reason: 'file_private_key_tidak_ada', path };
    pem = read(path, 'utf8');
  } catch { return { ok: false, reason: 'file_private_key_tidak_terbaca', path }; }
  if (keyCache.path === path && keyCache.len === pem.length && keyCache.ok) return { ok: true, path };
  try {
    const keyObject = createPrivateKey(pem);
    if (keyObject.asymmetricKeyType !== 'ed25519') return { ok: false, reason: 'private_key_bukan_ed25519', path };
    const probe = Buffer.from('overlap-gmgn-key-check');
    if (!verify(null, probe, createPublicKey(keyObject), sign(null, probe, keyObject))) {
      return { ok: false, reason: 'private_key_gagal_uji_tanda_tangan', path };
    }
    keyCache = { path, len: pem.length, ok: true };
    return { ok: true, path };
  } catch { return { ok: false, reason: 'private_key_tidak_valid', path }; }
}
export function gmgnStatus(env = process.env, opts = {}) {
  if (!env.GMGN_API_KEY || !String(env.GMGN_API_KEY).trim()) return { enabled: false, reason: 'tanpa_api_key' };
  const loaded = loadPrivateKey(env, opts);
  if (!loaded.ok) return { enabled: false, reason: loaded.reason, privateKeyPath: loaded.path };
  return { enabled: true, reason: 'aktif', privateKeyPath: loaded.path };
}

const state = { cooldownUntil: 0, backoffMs: 2 * 60_000 };
const stats = { trenchesRequests: 0, klineRequests: 0, rateLimited: 0, seen: 0, lastError: null };
export function gmgnStats(now = Date.now()) {
  return { ...stats, cooldownRemainingSec: Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000)) };
}
export function _resetGmgnForTest() {
  state.cooldownUntil = 0; state.backoffMs = 2 * 60_000;
  keyCache = { path: null, len: null, ok: false };
  for (const k of Object.keys(stats)) stats[k] = k === 'lastError' ? null : 0;
}
function noteCooldown(err, now) {
  if (![401, 403, 429].includes(err?.status)) return false;
  const resetMs = err.resetAtMs && err.resetAtMs > now ? err.resetAtMs - now : 0;
  const cooldown = Math.min(30 * 60_000, Math.max(60_000, resetMs, err.retryAfterMs || 0, state.backoffMs));
  state.cooldownUntil = Math.max(state.cooldownUntil, now + cooldown);
  state.backoffMs = Math.min(30 * 60_000, Math.max(state.backoffMs * 2, cooldown));
  stats.rateLimited += 1;
  return true;
}
async function gmgnRequest(path, { method = 'GET', params = {}, body = null, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 15_000, uuid = randomUUID } = {}) {
  const query = { ...params, timestamp: Math.floor(now / 1000), client_id: uuid() };
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
  const headers = { 'X-APIKEY': String(env.GMGN_API_KEY).trim(), accept: 'application/json' };
  let bodyText = null;
  if (body != null) { bodyText = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  const res = await fetchImpl(url, { method, headers, body: bodyText ?? undefined, signal: AbortSignal.timeout(timeoutMs) });
  let payload = null; try { payload = await res.json(); } catch {}
  const code = payload?.code;
  if (!res.ok || (code != null && code !== 0 && code !== '0')) {
    const status = res.ok ? Number(code) || res.status : res.status;
    const err = new Error(`HTTP ${status} GMGN ${path} ${String(payload?.message || payload?.error || '').slice(0, 120)}`.trim());
    err.status = status;
    const resetAt = Number(payload?.reset_at);
    if (Number.isFinite(resetAt) && resetAt > 0) err.resetAtMs = resetAt * 1000;
    const resetHeader = Number(res.headers?.get?.('x-ratelimit-reset'));
    if (Number.isFinite(resetHeader) && resetHeader > 0) err.resetAtMs = Math.max(err.resetAtMs || 0, resetHeader * 1000);
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
    throw err;
  }
  return payload;
}

// Filter server = strategi user sedekat yang bisa dipetakan GMGN.
// Volume 5m tidak ada di trenches (hanya 1h/24h): min_volume_24h
// dipakai prefilter kasar, gerbang persisnya kline lokal. Holders
// server = holder_count GMGN, gerbang persisnya hitung on-chain
// balance>0 lokal. Progress server max_progress; field progress baris
// juga dicek lokal bila ada.
export function gmgnTrenchesBody(cfg = CONFIG) {
  return {
    version: 'v2',
    new_creation: {
      filters: ['offchain', 'onchain'],
      launchpad_platform: ['Pump.fun'],
      quote_address_type: [...QUOTE_ADDRESS_TYPES],
      launchpad_platform_v2: true,
      max_progress: cfg.maxBondingProgress - 0.001,
      min_holder_count: cfg.minHoldersActive,
      max_top_holder_rate: cfg.maxTop10Rate - 0.001,
      max_bundler_rate: cfg.maxBundlerRate,
      min_volume_24h: cfg.minVolume5mUsd,
      limit: 80,
    },
  };
}
export function parseTrenchesRow(row) {
  if (!row?.address) return null;
  const createdSec = firstNum(row.created_timestamp, row.creation_timestamp);
  return {
    mint: row.address,
    symbol: row.symbol || row.address.slice(0, 4) + '…' + row.address.slice(-4),
    platform: row.launchpad_platform || null,
    exchange: row.exchange || null,
    marketCapUsd: firstNum(row.usd_market_cap, row.market_cap),
    liquidityUsd: firstNum(row.liquidity),
    volume1hUsd: firstNum(row.volume_1h),
    volume24hUsd: firstNum(row.volume_24h),
    holderCountGmgn: firstNum(row.holder_count),
    top10Rate: firstNum(row.top_10_holder_rate, row.top10_holder_rate),
    bundlerRate: firstNum(row.bundler_trader_amount_rate, row.bundler_rate),
    washTrading: boolOrNull(row.is_wash_trading),
    progress: firstNum(row.progress, row.bonding_curve_progress, row.curve_progress, row.launchpad_progress),
    createdAt: createdSec ? createdSec * 1000 : null,
    priceUsd: firstNum(typeof row.price === 'object' ? row.price?.price : row.price),
  };
}
// Gerbang lokal dari baris trenches (sebelum cek volume/holders mahal).
// Field tidak terukur = tolak, bukan dianggap lolos.
export function trenchesGate(c, cfg = CONFIG) {
  const reasons = [];
  if (c.platform && !/pump\.fun/i.test(c.platform)) reasons.push('bukan_pump_fun');
  if (c.progress != null && !(c.progress < cfg.maxBondingProgress)) reasons.push('bonding_curve_>=40%');
  if (c.holderCountGmgn == null) reasons.push('holders_gmgn_tidak_terukur');
  else if (c.holderCountGmgn < cfg.minHoldersActive) reasons.push('holders_gmgn_<=50');
  if (c.top10Rate == null) reasons.push('top10_tidak_terukur');
  else if (!(c.top10Rate < cfg.maxTop10Rate)) reasons.push('top10_>=30%');
  if (c.bundlerRate == null) reasons.push('bundler_tidak_terukur');
  else if (c.bundlerRate > cfg.maxBundlerRate) reasons.push('bundler_mencurigakan');
  if (c.washTrading === true) reasons.push('wash_trading');
  return reasons;
}
export async function fetchTrenches(now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  const status = gmgnStatus(env, opts);
  const meta = { enabled: status.enabled, reason: status.reason, requests: 0, seen: 0, skipped: null, cooldownSec: 0, error: null };
  if (!status.enabled) return { candidates: [], meta };
  if (now < state.cooldownUntil) {
    meta.skipped = 'backoff'; meta.cooldownSec = Math.ceil((state.cooldownUntil - now) / 1000);
    return { candidates: [], meta };
  }
  try {
    meta.requests += 1; stats.trenchesRequests += 1;
    const payload = await gmgnRequest('/v1/trenches', {
      // chain wajib sebagai query param (docs resmi gmgn-market:
      // trenches --chain sol); tanpa ini API balas HTTP 400 missing chain.
      method: 'POST', params: { chain: 'sol' }, body: gmgnTrenchesBody(), env, now,
      fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    const rows = payload?.data?.new_creation || payload?.data?.data?.new_creation || [];
    if (!Array.isArray(rows)) throw new Error('respons trenches GMGN bukan array');
    meta.seen = rows.length; stats.seen += rows.length;
    state.backoffMs = 2 * 60_000;
    return { candidates: rows.map(parseTrenchesRow).filter(Boolean), meta };
  } catch (e) {
    noteCooldown(e, now);
    meta.error = e.message; stats.lastError = e.message;
    meta.cooldownSec = Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000));
    return { candidates: [], meta };
  }
}
// Volume USD 5 menit terakhir dari kline 1m GMGN (amount = USD).
// from/to API token_kline = Unix MILIDETIK (pelajaran ov pullback).
export function parseVolume5m(payload, now = Date.now()) {
  const rows = payload?.data?.list || payload?.data?.data?.list || payload?.data || [];
  if (!Array.isArray(rows) || !rows.length) return null;
  let sum = 0, counted = 0;
  for (const r of rows) {
    const rawTime = Number(r.time);
    if (!Number.isFinite(rawTime) || rawTime <= 0) continue;
    const tMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
    if (tMs < now - 5 * 60_000 || tMs > now + 60_000) continue;
    const amount = numOrNull(r.amount);
    if (amount == null) continue;
    sum += amount; counted += 1;
  }
  return counted ? sum : null;
}
let lastKlineAt = 0;
export async function fetchVolume5m(mint, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnStatus(env, opts).enabled || now < state.cooldownUntil) return null;
  const waitMs = Math.max(0, lastKlineAt + 500 - now);
  if (waitMs > 0 && !opts.noPacing) await new Promise(r => setTimeout(r, waitMs));
  lastKlineAt = Date.now();
  try {
    stats.klineRequests += 1;
    const payload = await gmgnRequest('/v1/market/token_kline', {
      params: { chain: 'sol', address: mint, resolution: '1m', from: now - 6 * 60_000, to: now },
      env, now: Date.now(), fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    return parseVolume5m(payload, now);
  } catch (e) {
    noteCooldown(e, Date.now()); stats.lastError = e.message;
    return null;
  }
}
