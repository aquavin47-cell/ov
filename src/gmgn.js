// GMGN OpenAPI read-only: trenches + market rank (discovery) +
// token info/security (early/sampah/volume). Alert saja.
// Bukan jalur live/trading: tidak ada swap/order/wallet.
// Auth rute baca: X-APIKEY + timestamp + client_id. Dokumentasi GMGN:
// query hanya butuh API key; private key hanya untuk trading/swap,
// yang tidak dibangun di bot ini. Jadi file private key TIDAK jadi
// gerbang discovery/kline. Key tidak pernah dilog/Mini App/repo.
// Rate limit GMGN (dokumentasi resmi gmgn-skills): leaky bucket
// plan-based Free 5/5 (rate 5 unit/detik), Plus 20/20, Pro 50/50;
// token_kline bobot 2, market/rank bobot 1-3 (dokumen versi beda).
// Pacing config 2 detik/request = maks 30 request/menit, bobot
// terburuk rank 3/kline 2 setara <=1,5 unit/detik. 429 membawa
// header X-RateLimit-Reset dan/atau reset_at di body: cooldown WAJIB
// mengikuti reset resmi itu dan tidak ada request selama cooldown.
// RATE_LIMIT_BANNED tanpa reset resmi = minimum 10 menit [Kita]:
// backoff 1 detik lalu retry di tengah ban terbukti membuat 429
// berulang 22 Des 2026 dan bisa memperpanjang ban. RATE_LIMIT_EXCEEDED
// tanpa reset resmi tidak di-retry; cooldown berlipat 5..60 detik.
// 401/403 auth/plan: backoff 2..30 menit.
import { randomUUID } from 'node:crypto';

const BASE = 'https://openapi.gmgn.ai';
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const firstNum = (...vals) => { for (const v of vals) { const n = numOrNull(v); if (n != null) return n; } return null; };

export function gmgnStatus(env = process.env, opts = {}) {
  if (!env.GMGN_API_KEY || !String(env.GMGN_API_KEY).trim()) return { enabled: false, reason: 'tanpa_api_key' };
  return { enabled: true, reason: 'aktif' };
}
const BANNED_MIN_COOLDOWN_MS = 10 * 60_000; // [Kita] khusus banned tanpa reset resmi
const state = { cooldownUntil: 0, authBackoffMs: 2 * 60_000, rateBackoffMs: 5_000, lastRequestAt: 0, cooldownReason: null };
const stats = { discoveryRequests: 0, infoRequests: 0, securityRequests: 0, rateLimited: 0, seen: 0, lastError: null };
export function gmgnStats(now = Date.now()) {
  return { ...stats, cooldownRemainingSec: Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000)), cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
}
export function restoreGmgnCooldown(until, reason = null, now = Date.now()) {
  const at = Number(until);
  if (Number.isFinite(at) && at > now) {
    state.cooldownUntil = Math.max(state.cooldownUntil, at);
    state.cooldownReason = typeof reason === 'string' && reason ? reason : state.cooldownReason;
  }
  return state.cooldownUntil;
}
export function _resetGmgnForTest() { gmgnQueue = Promise.resolve();
  state.cooldownUntil = 0; state.authBackoffMs = 2 * 60_000; state.rateBackoffMs = 5_000; state.lastRequestAt = 0; state.cooldownReason = null;
  for (const k of Object.keys(stats)) stats[k] = k === 'lastError' ? null : 0;
}
export function isRateBanned(err) {
  return err?.status === 429 && /RATE_LIMIT_BANNED|temporarily banned|account is temporarily banned/i
    .test(`${err.errorCode || ''} ${err.message || ''}`);
}
export function cooldownMsFor(err, now = Date.now()) {
  if (![401, 403, 429].includes(err?.status)) return 0;
  const resetMs = err.resetAtMs && err.resetAtMs > now ? err.resetAtMs - now : 0;
  if (err.status === 429) {
    // Reset resmi menang, termasuk bila lebih panjang dari minimum
    // banned. Buffer kecil supaya tidak request tepat di batas reset.
    const officialMs = Math.max(resetMs, err.retryAfterMs || 0);
    if (isRateBanned(err)) return officialMs > 0 ? officialMs + 250 : BANNED_MIN_COOLDOWN_MS;
    if (officialMs > 0) return officialMs + 250;
    return state.rateBackoffMs;
  }
  return Math.min(30 * 60_000, Math.max(resetMs, err.retryAfterMs || 0, state.authBackoffMs));
}
function noteCooldown(err, now) {
  const cooldown = cooldownMsFor(err, now);
  if (!cooldown) return false;
  state.cooldownUntil = Math.max(state.cooldownUntil, now + cooldown);
  state.cooldownReason = err.status === 429
    ? (isRateBanned(err) ? 'RATE_LIMIT_BANNED' : 'RATE_LIMIT_EXCEEDED')
    : `HTTP_${err.status}`;
  if (err.status === 429) {
    stats.rateLimited += 1;
    if (!(err.resetAtMs > now) && !(err.retryAfterMs > 0)) {
      state.rateBackoffMs = Math.min(60_000, state.rateBackoffMs * 2);
    }
  } else {
    state.authBackoffMs = Math.min(30 * 60_000, Math.max(state.authBackoffMs * 2, cooldown));
  }
  return true;
}
function noteSuccess() { state.authBackoffMs = 2 * 60_000; state.rateBackoffMs = 5_000; state.cooldownReason = null; }
async function gmgnRequest(path, { params = {}, body = null, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 15_000, uuid = randomUUID } = {}) {
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries({ ...params, timestamp: Math.floor(now / 1000), client_id: uuid() })) {
    if (v != null) url.searchParams.set(k, String(v));
  }
  const res = await fetchImpl(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-APIKEY': String(env.GMGN_API_KEY).trim(), accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let payload = null; try { payload = await res.json(); } catch {}
  const code = payload?.code;
  if (!res.ok || (code != null && code !== 0 && code !== '0')) {
    const status = res.ok ? Number(code) || res.status : res.status;
    const rawErr = payload?.error ?? payload?.error_code ?? payload?.data?.error ?? payload?.data?.error_code ?? '';
    const errCode = typeof rawErr === 'string' ? rawErr
      : String(rawErr?.code || rawErr?.error_code || rawErr?.message || '');
    const message = String(payload?.message || payload?.data?.message
      || (typeof rawErr === 'object' ? rawErr?.message : '') || '');
    const err = new Error(`HTTP ${status} GMGN ${path} ${errCode} ${message.slice(0, 160)}`.trim());
    err.status = status;
    err.errorCode = errCode || null;
    // Reset resmi: header X-RateLimit-Reset (Unix detik) dan/atau
    // reset_at di body (Unix detik). Keduanya dibaca; yang paling
    // akhir menang supaya tidak request sebelum ban benar-benar lepas.
    const resetCandidates = [];
    const parseReset = (v) => {
      if (v == null || v === '') return;
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) {
        // Epoch detik/milidetik. Nilai kecil bukan epoch (mis. sisa
        // detik) tidak ditebak sebagai reset resmi.
        if (n > 1e12) resetCandidates.push(n);
        else if (n > 1e9) resetCandidates.push(n * 1000);
        return;
      }
      const at = Date.parse(String(v));
      if (Number.isFinite(at) && at > 0) resetCandidates.push(at);
    };
    parseReset(res.headers?.get?.('x-ratelimit-reset'));
    for (const v of [payload?.reset_at, payload?.resetAt, payload?.reset_time, payload?.retry_at,
      payload?.data?.reset_at, payload?.data?.resetAt, payload?.data?.reset_time, payload?.data?.retry_at,
      payload?.error?.reset_at, payload?.error?.resetAt, payload?.error?.reset_time, payload?.error?.retry_at]) {
      parseReset(v);
    }
    if (resetCandidates.length) err.resetAtMs = Math.max(...resetCandidates);
    const retryAfterRaw = res.headers?.get?.('retry-after');
    const retryAfter = Number(retryAfterRaw);
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
    else {
      const retryAt = Date.parse(String(retryAfterRaw || ''));
      if (Number.isFinite(retryAt) && retryAt > Date.now()) err.retryAfterMs = retryAt - Date.now();
    }
    throw err;
  }
  return payload;
}
async function pace(cfg, opts) {
  if (opts.noPacing) { state.lastRequestAt = Date.now(); return; }
  const wait = state.lastRequestAt + (cfg?.discovery?.gmgnPacingMs ?? 1000) - Date.now();
  if (wait > 0) await (opts.sleep || (ms => new Promise(r => setTimeout(r, ms))))(wait);
  state.lastRequestAt = Date.now();
}
// Satu retry hanya untuk 429 non-banned ber-reset RESMI pendek
// (<=6 detik, pola gmgn-cli resmi): tunggu sampai reset, lalu coba
// sekali lagi. Banned dan 429 tanpa reset resmi tidak pernah
// di-retry; cooldown dicatat pemanggil. Mengembalikan jumlah
// request yang benar-benar dibuat.
// Antrean serial bersama: discovery paper-6 dan alert pool tidak
// pernah burst bersamaan; pacing 2 detik berlaku global.
let gmgnQueue = Promise.resolve();
function gmgnRequestRetry(path, params, cfg, opts, kind, body = null) {
  const run = () => gmgnRequestRetryNow(path, params, cfg, opts, kind, body);
  const p = gmgnQueue.then(run, run);
  gmgnQueue = p.catch(() => {});
  return p;
}
async function gmgnRequestRetryNow(path, params, cfg, opts, kind, body = null) {
  let requests = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (Date.now() < state.cooldownUntil) {
      const err = new Error(`GMGN cooldown ${state.cooldownReason || 'rate limit'} sampai ${new Date(state.cooldownUntil).toISOString()}`);
      err.status = 429; err.errorCode = state.cooldownReason; err.requests = requests;
      err.resetAtMs = state.cooldownUntil;
      throw err;
    }
    await pace(cfg, opts);
    requests += 1;
    stats[`${kind}Requests`] = (stats[`${kind}Requests`] || 0) + 1;
    try {
      const payload = await gmgnRequest(path, {
        params, body, env: opts.env ?? process.env, now: Date.now(),
        fetchImpl: opts.fetchImpl || globalThis.fetch, uuid: opts.uuid,
        timeoutMs: cfg.ops.httpTimeoutMs,
      });
      noteSuccess();
      return { payload, requests };
    } catch (e) {
      e.requests = requests;
      if (e.status !== 429 || attempt === 1 || isRateBanned(e)) throw e;
      const officialMs = Math.max(e.resetAtMs && e.resetAtMs > Date.now() ? e.resetAtMs - Date.now() : 0,
        e.retryAfterMs || 0);
      if (!(officialMs > 0) || officialMs > 6_000) throw e;
      const waitMs = officialMs + 250;
      stats.rateLimited += 1;
      await (opts.sleep || (ms => new Promise(r => setTimeout(r, ms))))(waitMs);
    }
  }
  throw new Error('tidak tercapai');
}
// Discovery [Kita]: trenches (new/near/completed, limit maks 60/section)
// + rank interval volume. Baris dinormalisasi; volume interval rank
// BUKAN volume jendela lain: rank5m mengisi volume5m, rank1h
// volume1h, trenches volume_24h tetap volume24h. Field jendela
// eksplisit di baris (volume_5m dst) dibaca apa adanya bila ada.
// Gerbang persis dari token info.
export function parseDiscoveryRow(row, source) {
  if (!row?.address) return null;
  const createdSec = firstNum(row.creation_timestamp, row.created_timestamp, row.open_timestamp);
  return {
    mint: row.address,
    symbol: row.symbol || row.address.slice(0, 4) + '…' + row.address.slice(-4),
    name: typeof row.name === 'string' ? row.name : '',
    marketCapUsd: firstNum(row.market_cap, row.usd_market_cap),
    liquidityUsd: firstNum(row.liquidity),
    holders: firstNum(row.holder_count),
    intervalVolumeUsd: firstNum(row.volume, row.volume_24h),
    volume5mUsd: firstNum(row.volume_5m, source === 'rank5m' ? row.volume : null),
    volume1hUsd: firstNum(row.volume_1h, source === 'rank1h' ? row.volume : null),
    volume6hUsd: firstNum(row.volume_6h, source === 'rank6h' ? row.volume : null),
    volume24hUsd: firstNum(row.volume_24h, source === 'rank24h' ? row.volume : null),
    swaps5m: firstNum(row.swaps_5m),
    swaps1h: firstNum(row.swaps_1h),
    isWashTrading: row.is_wash_trading === true || row.is_wash_trading === 1 || row.is_wash_trading === '1'
      ? true : (row.is_wash_trading === false || row.is_wash_trading === 0 || row.is_wash_trading === '0' ? false : null),
    rugRatio: firstNum(row.rug_ratio),
    createdAt: createdSec ? (createdSec > 1e12 ? createdSec : createdSec * 1000) : null,
    sources: [source],
  };
}
function mergeCandidate(map, cand) {
  const prev = map.get(cand.mint);
  if (!prev) { map.set(cand.mint, cand); return; }
  for (const s of cand.sources) if (!prev.sources.includes(s)) prev.sources.push(s);
  for (const k of ['marketCapUsd', 'liquidityUsd', 'holders', 'createdAt', 'isWashTrading', 'rugRatio']) {
    if (prev[k] == null && cand[k] != null) prev[k] = cand[k];
  }
  if (!prev.name && cand.name) prev.name = cand.name;
  prev.intervalVolumeUsd = Math.max(prev.intervalVolumeUsd || 0, cand.intervalVolumeUsd || 0) || null;
  for (const k of ['volume5mUsd', 'volume1hUsd', 'volume6hUsd', 'volume24hUsd',
    'swaps5m', 'swaps1h']) {
    if (cand[k] != null) prev[k] = Math.max(prev[k] || 0, cand[k]);
  }
}
// Prioritas discovery agent [Kita]: volume naik + token muda,
// BUKAN volume absolut terbesar (itu mengejar wash/token yang
// sudah jalan). Skor 0-100 = pace 45 + umur muda 25 + turnover
// 15 + likuiditas 10 + overlap sumber 5. Pace = volume5m
// disetahunkan-jam (x12) dibagi volume1h; tanpa dua jendela,
// pace dari turnover volume/MC. Volume absolut hanya masuk
// relatif terhadap MC, tidak pernah sebagai angka mentah.
export function discoveryPriority(cand, now = Date.now()) {
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const mc = cand.marketCapUsd > 0 ? cand.marketCapUsd : null;
  const ageMin = cand.createdAt != null
    ? Math.max(0, (now - cand.createdAt) / 60_000) : null;
  const paceRatio = cand.volume5mUsd != null && cand.volume1hUsd > 0
    ? (cand.volume5mUsd * 12) / cand.volume1hUsd : null;
  const turnover5m = mc && cand.volume5mUsd != null
    ? cand.volume5mUsd / mc : null;
  const turnover1h = mc && cand.volume1hUsd != null
    ? cand.volume1hUsd / mc : null;
  const pace = paceRatio != null ? clamp01(paceRatio / 6)
    : turnover5m != null ? clamp01(turnover5m)
    : turnover1h != null ? clamp01(turnover1h / 3)
    : mc && cand.volume24hUsd != null ? clamp01(cand.volume24hUsd / mc / 10)
    : 0;
  const youth = ageMin == null ? 0.3 : 60 / (60 + ageMin);
  const turnover = turnover5m != null ? clamp01(turnover5m)
    : turnover1h != null ? clamp01(turnover1h / 3) : 0;
  const liquidity = clamp01((cand.liquidityUsd || 0) / 20_000);
  const overlap = clamp01((cand.sources?.length || 1) / 3);
  const score = 45 * pace + 25 * youth + 15 * turnover
    + 10 * liquidity + 5 * overlap;
  return {
    score: Math.round(score * 10) / 10,
    paceRatio: paceRatio == null ? null : Math.round(paceRatio * 100) / 100,
    ageMin: ageMin == null ? null : Math.round(ageMin),
    turnover5mPct: turnover5m == null ? null
      : Math.round(turnover5m * 1000) / 10,
  };
}
export async function fetchDiscovery(cfg, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  const status = gmgnStatus(env, opts);
  const meta = { enabled: status.enabled, reason: status.reason, requests: 0, seen: 0, unique: 0,
    queries: 1 + cfg.discovery.rankQueries.length, queriesDone: 0, partial: false,
    skipped: null, cooldownSec: 0, cooldownUntil: 0, cooldownReason: null, error: null };
  if (!status.enabled) return { candidates: [], meta };
  const byMint = new Map();
  const jobs = [
    { kind: 'trenches', path: '/v1/trenches', params: { chain: 'sol' },
      body: { version: 'v2', limit: cfg.discovery.trenchesLimit } },
    ...cfg.discovery.rankQueries.map(q => ({
      kind: `rank${q.interval}`, path: '/v1/market/rank',
      params: { chain: 'sol', interval: q.interval, limit: cfg.discovery.rankLimit,
        order_by: q.orderBy || 'volume', direction: q.direction || 'desc' }, body: null })),
  ];
  for (const job of jobs) {
    if (Date.now() < state.cooldownUntil) {
      meta.cooldownSec = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      meta.cooldownUntil = state.cooldownUntil; meta.cooldownReason = state.cooldownReason;
      if (!byMint.size) { meta.skipped = 'backoff'; meta.error = stats.lastError; return { candidates: [], meta }; }
      meta.partial = true;
      meta.error = meta.error || `discovery berhenti di cooldown ${meta.cooldownSec}dtk, memakai ${meta.queriesDone}/${jobs.length} query`;
      break;
    }
    try {
      const { payload, requests } = await gmgnRequestRetry(job.path, job.params, cfg,
        { ...opts, env }, 'discovery', job.body);
      meta.requests += requests;
      const data = payload?.data ?? payload;
      let rows = [];
      if (job.kind === 'trenches') {
        if (!data || typeof data !== 'object') throw new Error('format respons trenches GMGN tidak dikenal');
        for (const [section, list] of Object.entries(data)) {
          if (!Array.isArray(list)) continue;
          for (const row of list) {
            const cand = parseDiscoveryRow(row, `trenches/${section}`);
            if (cand) { rows.push(cand); }
          }
        }
      } else {
        const list = data?.rank ?? data?.data?.rank ?? data?.list;
        if (!Array.isArray(list)) throw new Error('format respons rank GMGN tidak dikenal (data.rank bukan array)');
        rows = list.map(row => parseDiscoveryRow(row, job.kind)).filter(Boolean);
      }
      meta.seen += rows.length; stats.seen += rows.length;
      meta.queriesDone += 1;
      for (const cand of rows) mergeCandidate(byMint, cand);
    } catch (e) {
      meta.requests += e.requests || 0;
      noteCooldown(e, Date.now());
      stats.lastError = e.message;
      meta.cooldownSec = Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
      meta.cooldownUntil = state.cooldownUntil; meta.cooldownReason = state.cooldownReason;
      if (!byMint.size) { meta.error = e.message; return { candidates: [], meta }; }
      meta.partial = true;
      meta.error = `discovery sebagian (${meta.queriesDone}/${jobs.length} query): ${e.message}`;
      break;
    }
  }
  meta.unique = byMint.size;
  // Prefilter kasar [Kita] sebelum bakar info/security: umur dan MC
  // discovery di dalam early band (dilebarkan sedikit untuk gerak
  // harga), sisanya diputuskan token info. Urutan shortlist =
  // prioritas agent volume naik/token muda, bukan volume absolut.
  const g = cfg.gate;
  const candidates = [...byMint.values()].filter(c => {
    if (c.createdAt != null) {
      const ageMin = (now - c.createdAt) / 60_000;
      if (ageMin < g.minAgeMin || ageMin > g.maxAgeHours * 60) return false;
    }
    if (c.marketCapUsd != null
      && (c.marketCapUsd < g.minMarketCapUsd * 0.7 || c.marketCapUsd > g.maxMarketCapUsd * 1.3)) return false;
    return true;
  });
  for (const c of candidates) {
    const p = discoveryPriority(c, now);
    c.discoveryPriority = p.score;
    c.discoveryPaceRatio = p.paceRatio;
    c.discoveryAgeMin = p.ageMin;
    c.discoveryTurnover5mPct = p.turnover5mPct;
  }
  candidates.sort((a, b) => b.discoveryPriority - a.discoveryPriority
    || (b.liquidityUsd || 0) - (a.liquidityUsd || 0)
    || a.mint.localeCompare(b.mint));
  return { candidates, meta };
}
// Info + security satu mint. Berhenti di 429: error sistemik tidak
// diulang per kandidat, cooldown dicatat dan pemanggil berhenti.
export async function fetchInfoSecurity(mint, cfg, opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnStatus(env, opts).enabled) return { info: null, sec: null, requests: 0, skipped: 'gmgn_mati', error: null };
  if (Date.now() < state.cooldownUntil) {
    return { info: null, sec: null, requests: 0, skipped: 'backoff', error: null,
      cooldownSec: Math.ceil((state.cooldownUntil - Date.now()) / 1000),
      cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
  }
  let requests = 0;
  try {
    const a = await gmgnRequestRetry('/v1/token/info', { chain: 'sol', address: mint }, cfg, { ...opts, env }, 'info');
    requests += a.requests;
    const b = await gmgnRequestRetry('/v1/token/security', { chain: 'sol', address: mint }, cfg, { ...opts, env }, 'security');
    requests += b.requests;
    return { info: a.payload?.data ?? a.payload, sec: b.payload?.data ?? b.payload,
      requests, skipped: null, error: null };
  } catch (e) {
    requests += e.requests || 0;
    noteCooldown(e, Date.now()); stats.lastError = e.message;
    return { info: null, sec: null, requests, skipped: null, error: e.message,
      status: e.status || null,
      cooldownSec: Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)),
      cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
  }
}
