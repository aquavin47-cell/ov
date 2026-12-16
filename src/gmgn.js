// GMGN OpenAPI read-only untuk filter ov baru: market rank 1h.
// Bukan jalur live/trading: tidak ada swap/order/wallet.
// Auth rute baca normal: header X-APIKEY + query timestamp + client_id
// UUID. Aktivasi mensyaratkan GMGN_API_KEY (env/.env VPS) DAN file
// private key Ed25519 GMGN yang sah di VPS (GMGN_PRIVATE_KEY_PATH,
// bawaan ~/gmgn_private.pem), sama seperti integrasi ov sebelumnya yang
// terbukti jalan. Key tidak pernah dilog/dijurnal/Mini App/repo.
// Rate limit: rank bobot 1 (1/menit). 401/403/429 ->
// backoff eksponensial 2..30 menit menghormati reset_at; selama
// cooldown nol request GMGN (request saat ban memperpanjang ban).
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { CONFIG } from './config.js';

const BASE = 'https://openapi.gmgn.ai';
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
const stats = { rankRequests: 0, klineRequests: 0, rateLimited: 0, seen: 0, lastError: null };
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

// Discovery GMGN market rank interval 1h: universe token yang sedang
// aktif diperdagangkan, cocok untuk MC $100k-1,5M age >=30mnt.
// Filter range dikirim ke server sebagai prefilter (nama parameter
// mengikuti konvensi min_*/max_* GMGN; metrik tak dikenal diabaikan
// server), gerbang lokal di bawah yang menentukan persis. SOL default
// filter server (renounced/frozen) tidak diminta eksplisit; gerbang
// lokal tidak menambah filter di luar daftar user.
export function gmgnRankParams(cfg = CONFIG) {
  return {
    chain: 'sol', interval: '1h', limit: 100, order_by: 'volume', direction: 'desc',
    min_marketcap: cfg.minMarketCapUsd, max_marketcap: cfg.maxMarketCapUsd,
    min_liquidity: cfg.minLiquidityUsd,
    max_top10_holder_rate: cfg.maxTop10Rate,
    max_dev_team_hold_rate: cfg.maxDevRate,
    max_bundler_rate: cfg.maxBundlerRate,
    min_created: cfg.minAgeMin, // menit, bentuk raw upstream rank
  };
}
export function parseRankRow(row) {
  if (!row?.address) return null;
  const createdSec = firstNum(row.creation_timestamp, row.created_timestamp);
  return {
    mint: row.address,
    symbol: row.symbol || row.address.slice(0, 4) + '…' + row.address.slice(-4),
    platform: row.launchpad_platform || null,
    exchange: row.exchange || null,
    marketCapUsd: firstNum(row.market_cap, row.usd_market_cap),
    liquidityUsd: firstNum(row.liquidity),
    volume1hUsd: firstNum(row.volume, row.volume_1h),
    holderCountGmgn: firstNum(row.holder_count),
    top10Rate: firstNum(row.top_10_holder_rate, row.top10_holder_rate),
    devRate: firstNum(row.dev_team_hold_rate, row.creator_balance_rate),
    bundlerRate: firstNum(row.bundler_rate, row.bundler_trader_amount_rate),
    washTrading: boolOrNull(row.is_wash_trading),
    createdAt: createdSec ? createdSec * 1000 : null,
    priceUsd: firstNum(typeof row.price === 'object' ? row.price?.price : row.price),
    priceChange1hPct: firstNum(row.price_change_percent1h, row.price_change_percent),
  };
}
export function ageMin(c, now = Date.now()) {
  return c.createdAt == null ? null : (now - c.createdAt) / 60_000;
}
// Gerbang lokal persis filter user. Field tidak terukur = tolak,
// bukan dianggap lolos. Holder count GMGN hanya label, bukan gerbang
// (filter user tidak memuat holders; holders aktif balance>0 tidak
// dipakai di play ini).
export function filterGate(c, now = Date.now(), cfg = CONFIG) {
  const reasons = [];
  if (c.marketCapUsd == null) reasons.push('mc_tidak_terukur');
  else if (c.marketCapUsd < cfg.minMarketCapUsd) reasons.push('mc_<$100k');
  else if (c.marketCapUsd > cfg.maxMarketCapUsd) reasons.push('mc_>$1,5M');
  if (c.liquidityUsd == null) reasons.push('liquidity_tidak_terukur');
  else if (c.liquidityUsd < cfg.minLiquidityUsd) reasons.push('liquidity_<$50k');
  const age = ageMin(c, now);
  if (age == null) reasons.push('age_tidak_terukur');
  else if (age < cfg.minAgeMin) reasons.push('age_<30mnt');
  if (c.top10Rate == null) reasons.push('top10_tidak_terukur');
  else if (c.top10Rate > cfg.maxTop10Rate) reasons.push('top10_>32%');
  if (c.devRate == null) reasons.push('dev_tidak_terukur');
  else if (c.devRate > cfg.maxDevRate) reasons.push('dev_>5%');
  if (c.bundlerRate == null) reasons.push('bundler_tidak_terukur');
  else if (c.bundlerRate > cfg.maxBundlerRate) reasons.push('bundler_>15%');
  return reasons;
}
// Alasan singkat usulan token untuk Mini App/keterangan.
export function candidateReason(c, now = Date.now()) {
  const age = ageMin(c, now);
  const ageText = age == null ? 'age –' : age >= 1440 ? `age ${(age / 1440).toFixed(1)} hari` : age >= 60 ? `age ${(age / 60).toFixed(1)} jam` : `age ${Math.round(age)} mnt`;
  return `lolos filter user: MC $${Math.round(c.marketCapUsd || 0)} · liq $${Math.round(c.liquidityUsd || 0)} · ${ageText} · top10 ${c.top10Rate == null ? '–' : (c.top10Rate * 100).toFixed(1) + '%'} · dev ${c.devRate == null ? '–' : (c.devRate * 100).toFixed(1) + '%'} · bundler ${c.bundlerRate == null ? '–' : (c.bundlerRate * 100).toFixed(1) + '%'}`;
}
export async function fetchRank(now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  const status = gmgnStatus(env, opts);
  const meta = { enabled: status.enabled, reason: status.reason, requests: 0, seen: 0, skipped: null, cooldownSec: 0, error: null };
  if (!status.enabled) return { candidates: [], meta };
  if (now < state.cooldownUntil) {
    meta.skipped = 'backoff'; meta.cooldownSec = Math.ceil((state.cooldownUntil - now) / 1000);
    return { candidates: [], meta };
  }
  try {
    meta.requests += 1; stats.rankRequests += 1;
    const payload = await gmgnRequest('/v1/market/rank', {
      params: gmgnRankParams(), env, now,
      fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    const rows = payload?.data?.rank || payload?.data?.data?.rank || payload?.data?.list || [];
    if (!Array.isArray(rows)) throw new Error('respons rank GMGN bukan array');
    meta.seen = rows.length; stats.seen += rows.length;
    state.backoffMs = 2 * 60_000;
    return { candidates: rows.map(parseRankRow).filter(Boolean), meta };
  } catch (e) {
    noteCooldown(e, now);
    meta.error = e.message; stats.lastError = e.message;
    meta.cooldownSec = Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000));
    return { candidates: [], meta };
  }
}

// Trigger buy dari kline 1m GMGN. amount = volume USD per candle
// (field volume = jumlah token, tidak dipakai). from/to token_kline
// Unix MILIDETIK (pelajaran ov pullback). Candle kosong mungkin tidak
// dikembalikan GMGN: menit tanpa candle dihitung tidak aktif.
export function parseTrigger(payload, now = Date.now(), cfg = CONFIG) {
  const rows = payload?.data?.list || payload?.data?.data?.list || payload?.data || [];
  if (!Array.isArray(rows) || !rows.length) return null;
  const candles = [];
  for (const r of rows) {
    const rawTime = Number(r.time);
    const amount = numOrNull(r.amount);
    const open = numOrNull(r.open), close = numOrNull(r.close);
    if (!Number.isFinite(rawTime) || rawTime <= 0 || amount == null || open == null || close == null || open <= 0 || close <= 0) continue;
    const tMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
    if (tMs > now + 60_000) continue;
    candles.push({ tMs, amount, open, close });
  }
  if (!candles.length) return null;
  candles.sort((a, b) => a.tMs - b.tMs);
  const latest = candles[candles.length - 1];
  const volume15mUsd = candles.filter(c => c.tMs > now - 15 * 60_000).reduce((a, c) => a + c.amount, 0);
  // Harga 10 menit lalu: open candle terakhir yang mulai <= now-10mnt,
  // harus dalam jendela 12 menit supaya tidak memakai harga basi.
  const ref = [...candles].reverse().find(c => c.tMs <= now - 10 * 60_000 && c.tMs > now - 12 * 60_000);
  const priceChange10mPct = ref ? (latest.close / ref.open - 1) * 100 : null;
  const win = candles.filter(c => c.tMs > now - cfg.buyActivityWindowMin * 60_000);
  const activeMin = win.filter(c => c.amount > 0).length;
  const upAmountUsd = win.filter(c => c.close >= c.open).reduce((a, c) => a + c.amount, 0);
  const downAmountUsd = win.filter(c => c.close < c.open).reduce((a, c) => a + c.amount, 0);
  const latestAgeSec = Math.round((now - latest.tMs) / 1000);
  const metrics = { volume15mUsd, priceChange10mPct, activeMin, upAmountUsd, downAmountUsd, latestAgeSec, latestAmountUsd: latest.amount };
  const reasons = [];
  if (volume15mUsd < cfg.minVolume15mUsd) reasons.push('volume15m_<$6k');
  if (priceChange10mPct == null) reasons.push('harga10m_tidak_terukur');
  else if (priceChange10mPct < -cfg.maxDrop10mPct) reasons.push('harga_turun_>12%_10m');
  if (latestAgeSec > 120 || latest.amount <= 0 || activeMin < cfg.buyActivityMinActiveMin || upAmountUsd < downAmountUsd) {
    reasons.push('aktivitas_beli_berhenti');
  }
  return { ok: reasons.length === 0, reasons, metrics };
}
let lastKlineAt = 0;
export async function fetchTrigger(mint, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnStatus(env, opts).enabled || now < state.cooldownUntil) return null;
  const waitMs = Math.max(0, lastKlineAt + 500 - now);
  if (waitMs > 0 && !opts.noPacing) await new Promise(r => setTimeout(r, waitMs));
  lastKlineAt = Date.now();
  try {
    stats.klineRequests += 1;
    const payload = await gmgnRequest('/v1/market/token_kline', {
      params: { chain: 'sol', address: mint, resolution: '1m', from: now - 16 * 60_000, to: now },
      env, now: Date.now(), fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
    });
    return parseTrigger(payload, now);
  } catch (e) {
    noteCooldown(e, Date.now()); stats.lastError = e.message;
    return null;
  }
}
