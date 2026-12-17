// Fill paper dari quote Jupiter Swap API v2 /order TANPA taker
// (transaction=null): tidak ada swap/signing/wallet. Key hanya env VPS.
// Slippage dari config.trade.maxSlippageBps.
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BASE = 'https://api.jup.ag';
let cooldownUntil = 0;
const decimalsCache = new Map();
export function jupiterEnabled(env = process.env) { return Boolean(env.JUPITER_API_KEY?.trim()); }
export function jupiterStatus(env = process.env, now = Date.now()) {
  return { enabled: jupiterEnabled(env),
    cooldownSec: Math.max(0, Math.ceil((cooldownUntil - now) / 1000)) };
}
export function _resetJupiterForTest() { cooldownUntil = 0; decimalsCache.clear(); }
async function getJson(url, apiKey, fetchImpl, timeoutMs) {
  const res = await fetchImpl(url, { headers: { 'x-api-key': apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  let body = null; try { body = await res.json(); } catch {}
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status} Jupiter ${String(body?.errorMessage || body?.message || '').slice(0, 120)}`.trim());
    e.status = res.status;
    const ra = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(ra) && ra > 0) e.retryAfterMs = ra * 1000;
    throw e;
  }
  // Order bisa HTTP 200 tapi membawa errorCode (route gagal dsb).
  if (body?.errorCode || body?.errorMessage) {
    const e = new Error(`Jupiter ${body.errorCode || 'error'}: ${String(body.errorMessage || '').slice(0, 120)}`);
    e.status = null; throw e;
  }
  return body;
}
async function decimalsOf(mint, apiKey, fetchImpl, timeoutMs) {
  if (decimalsCache.has(mint)) return decimalsCache.get(mint);
  const body = await getJson(`${BASE}/price/v3?ids=${encodeURIComponent(mint)}`, apiKey, fetchImpl, timeoutMs);
  const d = body?.[mint]?.decimals ?? body?.data?.[mint]?.decimals;
  if (!Number.isInteger(d) || d < 0 || d > 18) throw new Error('desimal mint tidak terukur');
  decimalsCache.set(mint, d); return d;
}
export async function jupiterQuote({ mint, side, sizeSol, tokenAmountRaw = null, decimals: decimalsHint = null, cfg, env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const base = { side, at: now, source: 'jupiter_quote' };
  if (!jupiterEnabled(env)) return { ...base, ok: false, skipped: 'tanpa_key' };
  if (now < cooldownUntil) return { ...base, ok: false, skipped: 'cooldown', error: 'cooldown sesudah 401/429' };
  const apiKey = String(env.JUPITER_API_KEY).trim();
  const timeoutMs = cfg?.ops?.httpTimeoutMs || 10000;
  try {
    const decimals = Number.isInteger(decimalsHint) ? decimalsHint : await decimalsOf(mint, apiKey, fetchImpl, timeoutMs);
    const amountRaw = side === 'entry' ? String(Math.round(sizeSol * 1e9)) : String(tokenAmountRaw);
    if (!/^\d+$/.test(amountRaw) || BigInt(amountRaw) <= 0n) throw new Error('amount quote tidak valid');
    const params = new URLSearchParams({
      inputMint: side === 'entry' ? SOL_MINT : mint,
      outputMint: side === 'entry' ? mint : SOL_MINT,
      amount: amountRaw, slippageBps: String(cfg.trade.maxSlippageBps),
    });
    const q = await getJson(`${BASE}/swap/v2/order?${params}`, apiKey, fetchImpl, timeoutMs);
    const outRaw = q?.outAmount;
    if (!outRaw || !/^\d+$/.test(String(outRaw)) || BigInt(outRaw) <= 0n) throw new Error('outAmount quote kosong');
    let tokenAmount, proceedsSol = null, impliedSolPerToken;
    if (side === 'entry') { tokenAmount = Number(outRaw) / 10 ** decimals; impliedSolPerToken = sizeSol / tokenAmount; }
    else { tokenAmount = Number(amountRaw) / 10 ** decimals; proceedsSol = Number(outRaw) / 1e9; impliedSolPerToken = proceedsSol / tokenAmount; }
    // priceImpact = percentage points (-0,1 = -0,1%); priceImpactPct
    // lama/deprecated = rasio desimal, hanya fallback x100.
    // Number(null) === 0: null wajib jadi NaN supaya fallback legacy
    // tidak tertutup angka 0 karangan.
    const pi = q.priceImpact == null || q.priceImpact === '' ? NaN : Number(q.priceImpact);
    const piLegacy = q.priceImpactPct == null || q.priceImpactPct === '' ? NaN : Number(q.priceImpactPct);
    return { ...base, ok: true, router: q.router ?? null,
      priceImpactPct: Number.isFinite(pi) ? pi : (Number.isFinite(piLegacy) ? piLegacy * 100 : null),
      decimals, tokenAmount, tokenAmountRaw: side === 'entry' ? String(outRaw) : amountRaw,
      proceedsSol, impliedSolPerToken };
  } catch (e) {
    if ([401, 403, 429].includes(e.status)) {
      cooldownUntil = now + Math.max(10 * 60_000, e.retryAfterMs || 0);
    }
    return { ...base, ok: false, status: e.status ?? null, error: String(e.message || e).slice(0, 160) };
  }
}
// Probe bisa-dijual sebelum entry: quote beli lalu quote jual kembali
// jumlah token yang sama. Gagal jual = skip (honeypot/tidak likuid).
export async function entryWithSellProbe({ mint, decimals = null, cfg, env, fetchImpl, now = Date.now() } = {}) {
  const entry = await jupiterQuote({ mint, side: 'entry', sizeSol: cfg.trade.sizeSolPerTrade, decimals, cfg, env, fetchImpl, now });
  if (!entry.ok) return { ok: false, stage: 'entry_quote', entry };
  if (!cfg.trade.requireSellProbe) return { ok: true, entry, probe: null, roundtripLossPct: null };
  const probe = await jupiterQuote({ mint, side: 'exit', tokenAmountRaw: entry.tokenAmountRaw, decimals: entry.decimals, cfg, env, fetchImpl, now });
  if (!probe.ok) return { ok: false, stage: 'sell_probe', entry, probe };
  const roundtripLossPct = (1 - probe.proceedsSol / cfg.trade.sizeSolPerTrade) * 100;
  return { ok: true, entry, probe, roundtripLossPct };
}
