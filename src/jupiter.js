// Jupiter Tokens API v2 resmi (developers.jup.ag/docs/tokens):
// GET https://api.jup.ag/tokens/v2/search?query=<mint,mint,...>
// maks 100 mint/request. Field: organicScore 0-100,
// organicScoreLabel, isVerified, liquidity, holderCount, mcap,
// audit {isSus? (hanya hadir bila terflag), mintAuthorityDisabled?,
// freezeAuthorityDisabled?, topHoldersPercentage? (skala 0-100),
// devBalancePercentage?, devMints?} — field audit kondisional,
// absen = tidak terukur, bukan bersih.
// Rate limit resmi: keyless 0,5 req/detik (30/menit), free key
// 1 req/detik (60/menit) via header x-api-key, per organisasi.
// Bot ini 1 request batch Tokens per siklus discovery 2 menit +
// quote paper: monitor exit maks 5 posisi/15 detik dan entry
// maks 4 quote/2 menit, semua quote satu antrean berurutan dengan
// pacing antar-start (keyless 2,05dtk, free key 1,05dtk) supaya
// monitor dan entry yang bersamaan tidak burst melewati limit
// per detik. Quote saja: tidak ada wallet/signing/swap transaction.
const BASE = 'https://api.jup.ag';
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function jupiterStatus(env = process.env) {
  return env.JUPITER_API_KEY && String(env.JUPITER_API_KEY).trim()
    ? { enabled: true, keyPresent: true, reason: 'key_ada' }
    : { enabled: true, keyPresent: false, reason: 'keyless_0,5rps' };
}

export function parseJupiterToken(row) {
  if (!row?.id) return null;
  const audit = row.audit || {};
  return {
    mint: row.id,
    organicScore: num(row.organicScore),
    organicScoreLabel: typeof row.organicScoreLabel === 'string' ? row.organicScoreLabel : null,
    isVerified: typeof row.isVerified === 'boolean' ? row.isVerified : null,
    liquidityUsd: num(row.liquidity),
    holderCount: num(row.holderCount),
    marketCapUsd: num(row.mcap),
    priceUsd: num(row.usdPrice),
    isSus: audit.isSus === true ? true : null, // absen = tidak terflag, bukan bukti bersih
    mintAuthorityDisabled: typeof audit.mintAuthorityDisabled === 'boolean' ? audit.mintAuthorityDisabled : null,
    freezeAuthorityDisabled: typeof audit.freezeAuthorityDisabled === 'boolean' ? audit.freezeAuthorityDisabled : null,
    topHoldersPct: num(audit.topHoldersPercentage),
    devBalancePct: num(audit.devBalancePercentage),
    devMints: num(audit.devMints),
    organicVolumeShare1hPct: (() => {
      const st = row.stats1h || {};
      const total = (num(st.buyVolume) || 0) + (num(st.sellVolume) || 0);
      const organic = (num(st.buyOrganicVolume) || 0) + (num(st.sellOrganicVolume) || 0);
      return total > 0 && (st.buyOrganicVolume != null || st.sellOrganicVolume != null)
        ? (organic / total) * 100 : null;
    })(),
    buyOrganicVolume1hUsd: num(row.stats1h?.buyOrganicVolume),
    sellOrganicVolume1hUsd: num(row.stats1h?.sellOrganicVolume),
    numTraders1h: num(row.stats1h?.numTraders),
    // stats1h.numOrganicBuyers field nyata tapi kondisional:
    // terverifikasi ada pada respons SOL, absen pada NVDA
    // 22 Des 2026. Absen = null/tidak terukur, bukan 0.
    numOrganicBuyers1h: num(row.stats1h?.numOrganicBuyers),
    numNetBuyers1h: num(row.stats1h?.numNetBuyers),
    numBuys1h: num(row.stats1h?.numBuys),
    numSells1h: num(row.stats1h?.numSells),
  };
}

// Gerbang Jupiter [Kita] definisi paper-2: isSus, authority aktif,
// devBalancePercentage > maxJupiterDevPct, dan
// topHoldersPercentage > maxJupiterTopHoldersPct menolak. Field
// audit kondisional: absen = tidak terukur (penalti skor/label),
// bukan bersih. Tidak terindeks tidak menolak sendiri.
export function jupiterGateReasons(jup, cfg) {
  if (!jup) return [];
  const r = [];
  if (jup.isSus === true) r.push('jupiter_is_sus');
  if (jup.mintAuthorityDisabled === false) r.push('jupiter_mint_authority_aktif');
  if (jup.freezeAuthorityDisabled === false) r.push('jupiter_freeze_authority_aktif');
  if (jup.devBalancePct != null && jup.devBalancePct > cfg.gate.maxJupiterDevPct) {
    r.push('jupiter_dev_balance_besar');
  }
  if (jup.topHoldersPct != null && jup.topHoldersPct > cfg.gate.maxJupiterTopHoldersPct) {
    r.push('jupiter_top_holders_besar');
  }
  if (jup.liquidityUsd != null && cfg.gate.minJupiterLiquidityUsd > 0
    && jup.liquidityUsd < cfg.gate.minJupiterLiquidityUsd) {
    r.push('jupiter_likuiditas_rendah');
  }
  return r;
}

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const state = { cooldownUntil: 0, requests: 0, quoteRequests: 0, rateLimited: 0, lastError: null };
let quoteChain = Promise.resolve();
let lastQuoteStartAt = 0;
export function jupiterStats(now = Date.now()) {
  return { requests: state.requests, quoteRequests: state.quoteRequests, rateLimited: state.rateLimited,
    cooldownRemainingSec: Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000)),
    lastError: state.lastError };
}
export function _resetJupiterForTest() {
  state.cooldownUntil = 0; state.requests = 0; state.quoteRequests = 0; state.rateLimited = 0; state.lastError = null;
  quoteChain = Promise.resolve(); lastQuoteStartAt = 0;
}

// Satu request batch untuk semua mint siklus ini (maks 100).
// Gagal/429 = error dikembalikan, pemanggil tidak alert siklus itu
// (data Jupiter tidak dikarang). 429: hormati
// x-ratelimit-reset bila ada, selain itu cooldown 60 detik [Kita].
export async function fetchJupiterTokens(mints, cfg, opts = {}) {
  const env = opts.env ?? process.env;
  const unique = [...new Set(mints)].slice(0, 100);
  if (!unique.length) return { byMint: new Map(), requests: 0, error: null, skipped: null };
  if (Date.now() < state.cooldownUntil) {
    return { byMint: new Map(), requests: 0, skipped: 'backoff',
      error: `Jupiter cooldown ${Math.ceil((state.cooldownUntil - Date.now()) / 1000)}dtk` };
  }
  const url = `${BASE}/tokens/v2/search?query=${unique.join(',')}`;
  const headers = { accept: 'application/json' };
  if (env.JUPITER_API_KEY && String(env.JUPITER_API_KEY).trim()) {
    headers['x-api-key'] = String(env.JUPITER_API_KEY).trim();
  }
  state.requests += 1;
  let res;
  try {
    res = await (opts.fetchImpl || globalThis.fetch)(url, {
      headers, signal: AbortSignal.timeout(cfg.ops.httpTimeoutMs),
    });
  } catch (e) {
    state.lastError = `Jupiter request gagal: ${e.message}`;
    return { byMint: new Map(), requests: 1, error: state.lastError, skipped: null };
  }
  let payload = null;
  try { payload = await res.json(); } catch {}
  if (!res.ok) {
    if (res.status === 429) {
      state.rateLimited += 1;
      const resetRaw = res.headers?.get?.('x-ratelimit-reset');
      const resetNum = Number(resetRaw);
      const resetMs = Number.isFinite(resetNum) && resetNum > 0
        ? (resetNum > 1e12 ? resetNum : resetNum > 1e9 ? resetNum * 1000 : Date.now() + resetNum * 1000)
        : Date.now() + 60_000;
      state.cooldownUntil = Math.max(state.cooldownUntil, resetMs);
    }
    state.lastError = `HTTP ${res.status} Jupiter tokens/v2/search ${String(payload?.message || '').slice(0, 120)}`.trim();
    return { byMint: new Map(), requests: 1, error: state.lastError, skipped: null, status: res.status };
  }
  if (!Array.isArray(payload)) {
    state.lastError = 'format respons Jupiter tokens/v2/search tidak dikenal (bukan array)';
    return { byMint: new Map(), requests: 1, error: state.lastError, skipped: null };
  }
  const byMint = new Map();
  for (const row of payload) {
    const parsed = parseJupiterToken(row);
    if (parsed) byMint.set(parsed.mint, parsed);
  }
  state.lastError = null;
  return { byMint, requests: 1, error: null, skipped: null };
}


// Jupiter Swap API v1 quote resmi: GET /swap/v1/quote dengan
// inputMint/outputMint/amount (raw units)/slippageBps. Respons
// inAmount/outAmount string raw, priceImpactPct. Hanya quote untuk
// fill paper — endpoint swap transaction tidak pernah dipanggil.
export function parseJupiterQuote(row) {
  if (!row || !/^\d+$/.test(String(row.inAmount || ''))
    || !/^\d+$/.test(String(row.outAmount || ''))) return null;
  return { inputMint: row.inputMint || null, outputMint: row.outputMint || null,
    inAmount: String(row.inAmount), outAmount: String(row.outAmount),
    priceImpactPct: num(row.priceImpactPct), contextSlot: num(row.contextSlot) };
}
export function fetchJupiterQuote(args, cfg, opts = {}) {
  // Satu antrean quote global: monitor 15 detik dan entry discovery
  // tidak pernah request bersamaan. Pacing antar-start mengikuti
  // limit resmi per detik; fetchImpl tes tanpa pacing eksplisit = 0.
  const run = quoteChain.then(() => fetchJupiterQuoteOnce(args, cfg, opts));
  quoteChain = run.then(() => {}, () => {});
  return run;
}
async function fetchJupiterQuoteOnce({ inputMint, outputMint, amountRaw }, cfg, opts = {}) {
  const env = opts.env ?? process.env;
  if (Date.now() < state.cooldownUntil) {
    return { quote: null, requests: 0, skipped: 'backoff',
      error: `Jupiter cooldown ${Math.ceil((state.cooldownUntil - Date.now()) / 1000)}dtk` };
  }
  const pacingMs = opts.jupiterQuotePacingMs
    ?? (opts.fetchImpl ? 0 : (jupiterStatus(env).keyPresent ? 1050 : 2050));
  if (pacingMs > 0 && lastQuoteStartAt) {
    const waitMs = pacingMs - (Date.now() - lastQuoteStartAt);
    if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
  }
  const qs = new URLSearchParams({ inputMint, outputMint,
    amount: String(amountRaw), slippageBps: String(cfg.paper.slippageBps),
    swapMode: 'ExactIn' });
  const headers = { accept: 'application/json' };
  if (env.JUPITER_API_KEY && String(env.JUPITER_API_KEY).trim()) {
    headers['x-api-key'] = String(env.JUPITER_API_KEY).trim();
  }
  state.quoteRequests += 1;
  lastQuoteStartAt = Date.now();
  let res;
  try {
    res = await (opts.fetchImpl || globalThis.fetch)(`${BASE}/swap/v1/quote?${qs}`, {
      headers, signal: AbortSignal.timeout(cfg.ops.httpTimeoutMs) });
  } catch (e) {
    state.lastError = `Jupiter quote gagal: ${e.message}`;
    return { quote: null, requests: 1, error: state.lastError };
  }
  let payload = null;
  try { payload = await res.json(); } catch {}
  if (!res.ok) {
    if (res.status === 429) {
      state.rateLimited += 1;
      const resetNum = Number(res.headers?.get?.('x-ratelimit-reset'));
      const resetMs = Number.isFinite(resetNum) && resetNum > 0
        ? (resetNum > 1e12 ? resetNum : resetNum > 1e9 ? resetNum * 1000 : Date.now() + resetNum * 1000)
        : Date.now() + 60_000;
      state.cooldownUntil = Math.max(state.cooldownUntil, resetMs);
    }
    state.lastError = `HTTP ${res.status} Jupiter swap/v1/quote ${String(payload?.error || payload?.message || '').slice(0, 120)}`.trim();
    return { quote: null, requests: 1, error: state.lastError, status: res.status };
  }
  const quote = parseJupiterQuote(payload);
  if (!quote) {
    state.lastError = 'format respons Jupiter quote tidak dikenal';
    return { quote: null, requests: 1, error: state.lastError };
  }
  state.lastError = null;
  return { quote, requests: 1, error: null };
}
