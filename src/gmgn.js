// GMGN OpenAPI read-only: market rank 24h (trending), token/info +
// token/security (saring sampah), token_kline 15m (candle play).
// Bukan jalur live/trading: tidak ada swap/order/wallet.
// Auth rute baca: X-APIKEY + timestamp + client_id. Dokumentasi GMGN:
// query hanya butuh API key; private key hanya untuk trading/swap,
// yang tidak dibangun di bot ini. Jadi file private key TIDAK jadi
// gerbang discovery/kline. Key tidak pernah dilog/Mini App/repo.
// Rate limit GMGN (dokumentasi resmi gmgn-skills): leaky bucket
// plan-based Free 5/5 (rate 5 unit/detik), Plus 20/20, Pro 50/50;
// token_kline bobot 2, market/rank bobot 1-3 (dokumen versi beda).
// Pacing 1 detik/request = maks 2-3 unit/detik, di bawah rate Free. 429 membawa header X-RateLimit-Reset (Unix
// detik) dan/atau reset_at di body: cooldown WAJIB mengikuti reset
// itu (biasanya <1 detik untuk RATE_LIMIT_EXCEEDED, ~5 menit untuk
// RATE_LIMIT_BANNED), bukan backoff menit karangan — request selama
// cooldown memperpanjang ban, tapi cooldown kelamaan membuang
// jendela entry 5 menit. 401/403 auth/plan: backoff 2..30 menit.
import { randomUUID } from 'node:crypto';

const BASE = 'https://openapi.gmgn.ai';
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const firstNum = (...vals) => { for (const v of vals) { const n = numOrNull(v); if (n != null) return n; } return null; };

export function gmgnStatus(env = process.env, opts = {}) {
  if (!env.GMGN_API_KEY || !String(env.GMGN_API_KEY).trim()) return { enabled: false, reason: 'tanpa_api_key' };
  return { enabled: true, reason: 'aktif' };
}
const state = { cooldownUntil: 0, authBackoffMs: 2 * 60_000, rateBackoffMs: 1_000, lastRequestAt: 0 };
const stats = { rankRequests: 0, klineRequests: 0, infoRequests: 0, securityRequests: 0, rateLimited: 0, seen: 0, lastError: null };
export function gmgnStats(now = Date.now()) {
  return { ...stats, cooldownRemainingSec: Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000)) };
}
export function _resetGmgnForTest() {
  state.cooldownUntil = 0; state.authBackoffMs = 2 * 60_000; state.rateBackoffMs = 1_000; state.lastRequestAt = 0;
  for (const k of Object.keys(stats)) stats[k] = k === 'lastError' ? null : 0;
}
export function cooldownMsFor(err, now = Date.now()) {
  if (![401, 403, 429].includes(err?.status)) return 0;
  const resetMs = err.resetAtMs && err.resetAtMs > now ? err.resetAtMs - now : 0;
  if (err.status === 429) {
    // Ikuti reset resmi persis (+buffer 250ms). Tanpa reset: backoff
    // pendek berlipat 1..30 detik, bukan menit.
    if (resetMs > 0) return resetMs + 250;
    if (err.retryAfterMs > 0) return err.retryAfterMs + 250;
    return state.rateBackoffMs;
  }
  return Math.min(30 * 60_000, Math.max(resetMs, err.retryAfterMs || 0, state.authBackoffMs));
}
function noteCooldown(err, now) {
  const cooldown = cooldownMsFor(err, now);
  if (!cooldown) return false;
  state.cooldownUntil = Math.max(state.cooldownUntil, now + cooldown);
  if (err.status === 429) {
    stats.rateLimited += 1;
    if (!(err.resetAtMs > now) && !(err.retryAfterMs > 0)) {
      state.rateBackoffMs = Math.min(30_000, state.rateBackoffMs * 2);
    }
  } else {
    state.authBackoffMs = Math.min(30 * 60_000, Math.max(state.authBackoffMs * 2, cooldown));
  }
  return true;
}
function noteSuccess() { state.authBackoffMs = 2 * 60_000; state.rateBackoffMs = 1_000; }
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
    const errCode = String(payload?.error || payload?.error_code || '');
    const err = new Error(`HTTP ${status} GMGN ${path} ${errCode} ${String(payload?.message || '').slice(0, 120)}`.trim());
    err.status = status;
    err.errorCode = errCode || null;
    // Reset resmi: header X-RateLimit-Reset (Unix detik) dan/atau
    // reset_at di body (Unix detik). Keduanya dibaca; yang paling
    // akhir menang supaya tidak request sebelum ban benar-benar lepas.
    const resetCandidates = [];
    const headerReset = Number(res.headers?.get?.('x-ratelimit-reset'));
    if (Number.isFinite(headerReset) && headerReset > 0) {
      resetCandidates.push(headerReset > 1e12 ? headerReset : headerReset * 1000);
    }
    for (const v of [payload?.reset_at, payload?.data?.reset_at, payload?.error?.reset_at]) {
      const resetAt = Number(v);
      if (Number.isFinite(resetAt) && resetAt > 0) {
        resetCandidates.push(resetAt > 1e12 ? resetAt : resetAt * 1000);
      }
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
// Satu retry untuk 429 ber-reset pendek (<=6 detik, pola gmgn-cli
// resmi): tunggu sampai reset, lalu coba sekali lagi. Reset panjang
// (ban) tidak di-retry; cooldown dicatat pemanggil. Mengembalikan
// jumlah request yang benar-benar dibuat.
async function gmgnRequestRetry(path, params, cfg, opts, kind) {
  let requests = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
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
      if (e.status !== 429 || attempt === 1) throw e;
      const waitMs = cooldownMsFor(e, Date.now());
      if (waitMs > 6_000) throw e;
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
  // Screening [Obicle]: umur >1 jam, MC >$150K (ketat, bukan >=).
  if (c.createdAt == null || !(now - c.createdAt > cfg.play.minAgeHours * 3_600_000)) return false;
  if (c.marketCapUsd == null || !(c.marketCapUsd > cfg.play.minMarketCapUsd)) return false;
  if (!(c.mcScale > 0)) return false; // tanpa skala MC/harga gerbang MC tidak terukur, jangan bakar request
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
    queries: queries.length, queriesDone: 0, partial: false, skipped: null, cooldownSec: 0, error: null };
  if (!status.enabled) return { candidates: [], meta };
  const byMint = new Map();
  for (const q of queries) {
    if (Date.now() < state.cooldownUntil) {
      meta.cooldownSec = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      if (!byMint.size) { meta.skipped = 'backoff'; meta.error = stats.lastError; return { candidates: [], meta }; }
      meta.partial = true;
      meta.error = meta.error || `rank union berhenti di cooldown ${meta.cooldownSec}dtk, memakai ${meta.queriesDone}/${queries.length} query`;
      break;
    }
    try {
      const { payload, requests } = await gmgnRequestRetry('/v1/market/rank', {
        chain: 'sol', interval: q.interval, limit: cfg.discovery.rankLimit,
        order_by: q.orderBy || 'volume', direction: q.direction || 'desc',
        min_marketcap: cfg.play.minMarketCapUsd,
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
  // warmup 210 + EMA200 tidak diseed dari 100 candle terakhir saja.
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
      cooldownSec: Math.ceil((state.cooldownUntil - now) / 1000) };
  }
  // GMGN token_kline terbukti live 18 Des 2026 mengembalikan MAKS 100
  // candle/request walau rentang from-to 150 jam diminta. Satu request
  // rentang panjang membuat warmup 210 mustahil untuk token aktif
  // (11/11 kandidat screenshot kena candle_kurang_warmup). Ambil chunk
  // jendela 100 slot ke belakang sampai target klineCandles (400),
  // gabung + dedupe per slot di parseKline. Chunk terverifikasi live:
  // jendela 25 jam berurutan memberi 100 candle kontigu tanpa tumpang
  // tindih. Exit RSI cukup target 100 (chunk terbaru saja).
  const candleMs = cfg.play.candleMinutes * 60_000;
  const chunkCandles = Math.min(100, cfg.discovery?.klineChunkCandles || 100);
  let target = Math.max(1, Math.floor(opts.klineCandles || cfg.discovery?.klineCandles || 400));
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
        cooldownSec: Math.ceil((state.cooldownUntil - Date.now()) / 1000) };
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
        cooldownSec: Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)) };
    }
  }
  return { candles: parseKline({ data: { list: allRows } }, cfg), requests, skipped: null, error: null };
}

// token/info + token/security untuk saring sampah [User]. Field persen
// di stat adalah rasio desimal (0,027 = 2,7%), terbukti di saringan
// live 18 Des 2026 lewat helper custom.gmgn. Field hilang = null =
// tidak terukur, gerbang sampah menolaknya, bukan menganggap 0.
const pctOrNull = (v) => { const n = numOrNull(v); return n == null ? null : n * 100; };
export function parseTokenInfo(payload) {
  const info = payload?.data?.data || payload?.data || payload;
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  // Tanpa objek stat formatnya berubah/bukan token/info: kembalikan null
  // supaya pemanggil mencatat error format, bukan menolak semua token
  // sebagai sampah tidak terukur dan mengotori denominator.
  if (!info.stat || typeof info.stat !== 'object' || Array.isArray(info.stat)) return null;
  const stat = info.stat;
  return {
    symbol: info.symbol || null,
    holderCount: firstNum(info.holder_count, stat.holder_count),
    totalFeeSol: firstNum(info.total_fee),
    devPct: pctOrNull(firstNum(stat.dev_team_hold_rate, stat.creator_hold_rate)),
    bundlerPct: pctOrNull(firstNum(stat.top_bundler_trader_percentage, stat.bundler_hold_rate)),
    sniperPct: pctOrNull(firstNum(stat.top70_sniper_hold_rate, stat.sniper_hold_rate)),
    insiderPct: pctOrNull(firstNum(stat.insider_hold_rate, stat.top_insider_hold_rate)),
    top10Pct: pctOrNull(stat.top_10_holder_rate),
  };
}
export function parseTokenSecurity(payload) {
  const sec = payload?.data?.data || payload?.data || payload;
  if (!sec || typeof sec !== 'object' || Array.isArray(sec)) return null;
  const known = ['honeypot', 'is_honeypot', 'can_not_sell', 'blacklist', 'is_blacklist',
    'renounced_mint', 'renounced_freeze_account', 'top_10_holder_rate'];
  if (!known.some(k => k in sec)) return null; // format berubah, bukan vonis sampah
  return {
    honeypot: sec.honeypot ?? sec.is_honeypot ?? null,
    canNotSell: sec.can_not_sell ?? null,
    blacklist: sec.blacklist ?? sec.is_blacklist ?? null,
    renouncedMint: sec.renounced_mint ?? null,
    renouncedFreeze: sec.renounced_freeze_account ?? null,
    buyTaxPct: pctOrNull(sec.buy_tax),
    sellTaxPct: pctOrNull(sec.sell_tax),
    top10Pct: pctOrNull(sec.top_10_holder_rate),
    // can_sell sengaja TIDAK dibaca: field EVM, selalu 0 di Solana.
  };
}
async function fetchTokenPart(mint, cfg, now, opts, kind, path, parse) {
  const env = opts.env ?? process.env;
  if (!gmgnStatus(env, opts).enabled) return { data: null, requests: 0, skipped: 'gmgn_mati', error: null };
  if (now < state.cooldownUntil) {
    return { data: null, requests: 0, skipped: 'backoff', error: null,
      cooldownSec: Math.ceil((state.cooldownUntil - now) / 1000) };
  }
  try {
    const { payload, requests } = await gmgnRequestRetry(path, {
      chain: 'sol', address: mint,
    }, cfg, { ...opts, env }, kind);
    const data = parse(payload);
    if (!data) return { data: null, requests, skipped: null, status: null, cooldownSec: 0,
      error: `format respons ${path} GMGN tidak dikenal` };
    return { data, requests, skipped: null, error: null };
  } catch (e) {
    noteCooldown(e, Date.now()); stats.lastError = e.message;
    return { data: null, requests: e.requests || 1, skipped: null, error: e.message,
      status: e.status || null,
      cooldownSec: Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)) };
  }
}
export function fetchTokenInfo(mint, cfg, now = Date.now(), opts = {}) {
  return fetchTokenPart(mint, cfg, now, opts, 'info', '/v1/token/info', parseTokenInfo);
}
export function fetchTokenSecurity(mint, cfg, now = Date.now(), opts = {}) {
  return fetchTokenPart(mint, cfg, now, opts, 'security', '/v1/token/security', parseTokenSecurity);
}
