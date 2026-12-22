// GMGN OpenAPI read-only: market rank (discovery) + token_kline 15m
// (candle play pullback).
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
const stats = { rankRequests: 0, klineRequests: 0, rateLimited: 0, seen: 0, lastError: null };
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
export function _resetGmgnForTest() {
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
async function gmgnRequest(path, { params = {}, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 15_000, uuid = randomUUID } = {}) {
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries({ ...params, timestamp: Math.floor(now / 1000), client_id: uuid() })) {
    if (v != null) url.searchParams.set(k, String(v));
  }
  const res = await fetchImpl(url, {
    headers: { 'X-APIKEY': String(env.GMGN_API_KEY).trim(), accept: 'application/json' },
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
async function gmgnRequestRetry(path, params, cfg, opts, kind) {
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
        params, env: opts.env ?? process.env, now: Date.now(),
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
// Discovery rank union [Kita]: beberapa query interval/order_by
// (limit 100 = maks dokumentasi resmi per query; rank 24h volume
// saja hanya mengembalikan ~32 baris di VPS), dedupe per mint.
// Prefilter server dilebarkan; gerbang persis dari kline. Rank hanya
// shortlist, bukan keputusan entry. Volume baris interval <24h
// BUKAN vol24: tidak pernah dipakai sebagai volume24hUsd, gerbang
// vol24 tetap dihitung play dari kline 96 candle.
export function parseRankRow(row, interval = '24h') {
  if (!row?.address) return null;
  const createdSec = firstNum(row.creation_timestamp, row.created_timestamp);
  const priceUsd = firstNum(typeof row.price === 'object' ? row.price?.price : row.price);
  const marketCapUsd = firstNum(row.market_cap, row.usd_market_cap);
  return {
    mint: row.address,
    symbol: row.symbol || row.address.slice(0, 4) + '…' + row.address.slice(-4),
    marketCapUsd, priceUsd,
    mcScale: marketCapUsd > 0 && priceUsd > 0 ? marketCapUsd / priceUsd : null,
    liquidityUsd: firstNum(row.liquidity),
    volume24hUsd: interval === '24h' ? firstNum(row.volume, row.volume_24h) : firstNum(row.volume_24h),
    intervalVolumeUsd: firstNum(row.volume),
    // Prioritas shortlist saja: volume interval dinormalisasi ke laju
    // harian supaya volume 1h tidak dibandingkan mentah dengan 24h.
    priorityVolumeUsd: (() => { const v = firstNum(row.volume);
      const factor = { '1m': 1440, '5m': 288, '1h': 24, '6h': 4, '24h': 1 }[interval] || 1;
      return v == null ? null : v * factor; })(),
    sourceInterval: interval,
    // creation_timestamp live dalam detik; terima milidetik juga supaya
    // perubahan satuan tidak membuat semua token terlihat dari masa depan.
    createdAt: createdSec ? (createdSec > 1e12 ? createdSec : createdSec * 1000) : null,
    sources: [],
  };
}
export function prefilter(c, now, cfg) {
  const d = cfg.discovery;
  if (c.createdAt == null || now - c.createdAt < cfg.play.minAgeHours * 3_600_000) return false;
  if (c.marketCapUsd == null || c.marketCapUsd < d.prefilterMcMinUsd || c.marketCapUsd > d.prefilterMcMaxUsd) return false;
  if (!(c.mcScale > 0)) return false; // tanpa skala MC/harga gerbang MC tidak terukur, jangan bakar kline
  if (c.volume24hUsd != null && c.volume24hUsd < d.prefilterVolume24hMinUsd) return false;
  return true;
}
export function rankQueries(cfg) {
  const q = cfg.discovery.rankQueries;
  if (Array.isArray(q) && q.length) return q;
  return [{ interval: cfg.discovery.rankInterval || '24h', orderBy: 'volume', direction: 'desc' }];
}
// Gabung baris mint yang sama dari query berbeda: data query 24h
// (vol24 sah) menang, field kosong diisi query lain, sumber dicatat.
function mergeCandidate(map, cand, source) {
  const prev = map.get(cand.mint);
  if (!prev) { cand.sources = [source]; map.set(cand.mint, cand); return; }
  prev.sources.push(source);
  // Data query 24h menang atas interval lebih pendek (vol24 sah dan
  // MC/harga paling segar untuk gerbang); sesama 24h ambil yang
  // terakhir. Sebelumnya field pertama menang walau dari query 6h/1h.
  const candIs24 = cand.sourceInterval === '24h';
  const prevIs24 = prev.sourceInterval === '24h';
  for (const k of ['marketCapUsd', 'priceUsd', 'mcScale', 'liquidityUsd', 'createdAt']) {
    if (cand[k] != null && (prev[k] == null || candIs24 || !prevIs24)) prev[k] = cand[k];
  }
  if (cand.volume24hUsd != null) {
    prev.volume24hUsd = prev.volume24hUsd == null ? cand.volume24hUsd
      : Math.max(prev.volume24hUsd, cand.volume24hUsd);
  }
  if (candIs24) prev.sourceInterval = '24h';
  prev.intervalVolumeUsd = Math.max(prev.intervalVolumeUsd || 0, cand.intervalVolumeUsd || 0) || null;
  prev.priorityVolumeUsd = Math.max(prev.priorityVolumeUsd || 0, cand.priorityVolumeUsd || 0) || null;
}
export async function fetchRank(cfg, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  const status = gmgnStatus(env, opts);
  const queries = rankQueries(cfg);
  const meta = { enabled: status.enabled, reason: status.reason, requests: 0, seen: 0, unique: 0,
    queries: queries.length, queriesDone: 0, partial: false, skipped: null, cooldownSec: 0, cooldownUntil: 0, cooldownReason: null, error: null };
  if (!status.enabled) return { candidates: [], meta };
  const byMint = new Map();
  for (const q of queries) {
    if (Date.now() < state.cooldownUntil) {
      meta.cooldownSec = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      meta.cooldownUntil = state.cooldownUntil; meta.cooldownReason = state.cooldownReason;
      if (!byMint.size) { meta.skipped = 'backoff'; meta.error = stats.lastError; return { candidates: [], meta }; }
      meta.partial = true;
      meta.error = meta.error || `rank union berhenti di cooldown ${meta.cooldownSec}dtk, memakai ${meta.queriesDone}/${queries.length} query`;
      break;
    }
    try {
      const { payload, requests } = await gmgnRequestRetry('/v1/market/rank', {
        chain: 'sol', interval: q.interval, limit: cfg.discovery.rankLimit,
        order_by: q.orderBy || 'volume', direction: q.direction || 'desc',
        min_marketcap: cfg.discovery.prefilterMcMinUsd, max_marketcap: cfg.discovery.prefilterMcMaxUsd,
      }, cfg, { ...opts, env }, 'rank');
      meta.requests += requests;
      const rows = payload?.data?.rank ?? payload?.data?.data?.rank ?? payload?.data?.list;
      if (!Array.isArray(rows)) throw new Error('format respons rank GMGN tidak dikenal (data.rank bukan array)');
      meta.seen += rows.length; stats.seen += rows.length;
      meta.queriesDone += 1;
      const source = `${q.interval}/${q.orderBy || 'volume'}`;
      for (const row of rows) {
        const cand = parseRankRow(row, q.interval);
        if (cand) mergeCandidate(byMint, cand, source);
      }
    } catch (e) {
      meta.requests += e.requests || 0;
      noteCooldown(e, Date.now());
      stats.lastError = e.message;
      meta.cooldownSec = Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
      meta.cooldownUntil = state.cooldownUntil; meta.cooldownReason = state.cooldownReason;
      if (!byMint.size) { meta.error = e.message; return { candidates: [], meta }; }
      // Sebagian query sudah memberi kandidat: pakai yang ada, jangan
      // buang discovery jendela ini hanya karena query terakhir 429.
      meta.partial = true;
      meta.error = `rank union sebagian (${meta.queriesDone}/${queries.length} query): ${e.message}`;
      break;
    }
  }
  meta.unique = byMint.size;
  // Prioritas urutan saja (bukan gerbang): volume terbesar yang
  // terukur, supaya cap shortlist/kline membuang yang paling sepi.
  const priority = (c) => Math.max(c.volume24hUsd || 0, c.priorityVolumeUsd || 0);
  const candidates = [...byMint.values()]
    .filter(c => prefilter(c, now, cfg))
    .sort((a, b) => priority(b) - priority(a))
    .slice(0, cfg.discovery.shortlistMax);
  return { candidates, meta };
}
// Kline 15m GMGN (dokumentasi resmi): volume = nilai USD candle,
// amount = jumlah token. Play/backtest memakai volume USD; memakai
// amount mengacaukan volume USD dan gerbang vol24. from/to MILIDETIK (CLI resmi
// menerima detik lalu mengonversi ke milidetik). Candle kosong mungkin tidak
// dikembalikan: slot 15m yang hilang diisi o=h=l=c=close sebelumnya,
// v=0 [Kita] supaya indeks 96 candle = 24 jam tetap persis seperti cache
// backtest yang kontinu.
export function parseKline(payload, cfg) {
  const rows = payload?.data?.list || payload?.data?.data?.list || payload?.data || [];
  if (!Array.isArray(rows)) return [];
  const candleMs = cfg.play.candleMinutes * 60_000;
  const bySlot = new Map();
  for (const r of rows) {
    const rawTime = Number(r.time);
    const o = numOrNull(r.open), h = numOrNull(r.high), l = numOrNull(r.low), c = numOrNull(r.close);
    const volumeUsd = numOrNull(r.volume);
    const amountTokens = numOrNull(r.amount);
    const v = volumeUsd != null ? volumeUsd
      : (amountTokens != null && c > 0 ? amountTokens * c : null);
    if (!Number.isFinite(rawTime) || rawTime <= 0 || o == null || h == null || l == null || c == null
      || o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l || h < Math.max(o, c) || l > Math.min(o, c)) continue;
    const tMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
    const slot = Math.floor(tMs / candleMs) * candleMs;
    bySlot.set(slot, { t: slot, o, h, l, c, v: v == null || v < 0 ? 0 : v });
  }
  if (!bySlot.size) return [];
  const slots = [...bySlot.keys()].sort((a, b) => a - b);
  const out = [];
  let prevClose = null;
  // Batasi rentang isi slot: respons di luar jendela minta tidak boleh
  // membuat loop raksasa. Target klineCandles (400) dipertahankan supaya
  const keep = (cfg.discovery?.klineCandles || cfg.play.historyCandles + 24) + 80;
  const from = Math.max(slots[0], slots[slots.length - 1] - (keep - 1) * candleMs);
  for (const t of slots) { if (t < from) prevClose = bySlot.get(t).c; else break; }
  for (let t = from; t <= slots[slots.length - 1]; t += candleMs) {
    const hit = bySlot.get(t);
    if (hit) { out.push(hit); prevClose = hit.c; }
    else if (prevClose != null) out.push({ t, o: prevClose, h: prevClose, l: prevClose, c: prevClose, v: 0, filled: true });
  }
  return out;
}
// Hasil terstruktur supaya pemanggil tahu request benar-benar dibuat
// atau dilewati cooldown (denominator kline tidak boleh menggelembung).
export async function fetchKline(mint, cfg, now = Date.now(), opts = {}) {
  const env = opts.env ?? process.env;
  if (!gmgnStatus(env, opts).enabled) return { candles: null, requests: 0, skipped: 'gmgn_mati', error: null };
  if (now < state.cooldownUntil) {
    return { candles: null, requests: 0, skipped: 'backoff', error: null,
      cooldownSec: Math.ceil((state.cooldownUntil - now) / 1000),
      cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
  }
  // GMGN token_kline terbukti live 18 Des 2026 mengembalikan MAKS 100
  // candle/request walau rentang panjang diminta. Play butuh 98 slot
  // (96 riwayat + sinyal + entry), target 100 = 1 chunk/kandidat.
  // Pagination chunk 100 slot tetap ada bila target dinaikkan di
  // config; chunk terverifikasi live kontigu tanpa tumpang tindih.
  const candleMs = cfg.play.candleMinutes * 60_000;
  const chunkCandles = Math.min(100, cfg.discovery?.klineChunkCandles || 100);
  let target = Math.max(1, Math.floor(opts.klineCandles || cfg.discovery?.klineCandles || 100));
  const entrySlot = Math.floor(now / candleMs) * candleMs;
  if (Number.isFinite(Number(opts.createdAt)) && Number(opts.createdAt) > 0) {
    // Token lebih muda dari target: jangan bakar chunk sebelum lahir.
    const ageSlots = Math.floor((entrySlot - Number(opts.createdAt)) / candleMs) + 1;
    target = Math.max(1, Math.min(target, ageSlots));
  }
  const chunks = Math.ceil(target / chunkCandles);
  const allRows = [];
  let requests = 0;
  for (let j = 0; j < chunks; j++) {
    if (j > 0 && Date.now() < state.cooldownUntil) {
      return { candles: null, requests, skipped: 'backoff', error: null,
        cooldownSec: Math.ceil((state.cooldownUntil - Date.now()) / 1000),
        cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
    }
    const endSlot = entrySlot - j * chunkCandles * candleMs; // slot terakhir chunk ini
    const from = endSlot - (chunkCandles - 1) * candleMs;
    const to = j === 0 ? now : endSlot + candleMs - 1;
    try {
      const res = await gmgnRequestRetry('/v1/market/token_kline', {
        chain: 'sol', address: mint, resolution: `${cfg.play.candleMinutes}m`,
        from, to,
      }, cfg, { ...opts, env }, 'kline');
      requests += res.requests;
      const rows = res.payload?.data?.list ?? res.payload?.data?.data?.list ?? res.payload?.data;
      if (!Array.isArray(rows)) {
        return { candles: null, requests, skipped: null,
          error: 'format respons kline GMGN tidak dikenal (data.list bukan array)', status: null, cooldownSec: 0 };
      }
      allRows.push(...rows);
      if (j === 0) {
        // Candle entry belum ada = data GMGN terlambat; chunk lama tidak
        // akan membuatnya muncul. Berhenti, pemanggil retry siklus
        // berikutnya tanpa membakar kuota chunk sejarah.
        const newest = parseKline({ data: { list: rows } }, cfg);
        if (!newest.length || newest[newest.length - 1].t < entrySlot) {
          return { candles: newest, requests, skipped: null, error: null, late: true };
        }
      }
    } catch (e) {
      requests += e.requests || 0;
      noteCooldown(e, Date.now()); stats.lastError = e.message;
      return { candles: null, requests, skipped: null, error: e.message,
        status: e.status || null,
        cooldownSec: Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)),
        cooldownUntil: state.cooldownUntil, cooldownReason: state.cooldownReason };
    }
  }
  return { candles: parseKline({ data: { list: allRows } }, cfg), requests, skipped: null, error: null };
}

