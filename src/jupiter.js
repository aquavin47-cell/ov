// Fill paper dari quote Jupiter.
//
// Bukan jalur live: hanya GET quote (Swap API v2 /order TANPA taker,
// sehingga response transaction=null), tidak ada swap/execute/signing,
// tidak ada wallet/private key. Entry menyimpan token amount persis
// dari quote beli; exit menjual token amount yang sama dan PnL paper
// dihitung dari SOL keluar vs SOL masuk. Harga observasi
// DexScreener/GeckoTerminal hanya discovery/filter dan pemicu
// TP/SL/trailing/time-stop, bukan harga fill.
//
// Key dibaca dari environment JUPITER_API_KEY (ditulis user di .env VPS).
// Key kosong = tidak ada fill jujur, posisi tidak dibuka (quote
// keyless Jupiter sengaja tidak dipakai). Key tidak pernah
// dilog/dijurnal/dikirim ke Mini App.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BASE = 'https://api.jup.ag';

let cooldownUntil = 0; // 401/429: berhenti menembak, jangan memperparah
const decimalsCache = new Map();

export function jupiterEnabled(env = process.env) {
  return Boolean(env.JUPITER_API_KEY && String(env.JUPITER_API_KEY).trim());
}

async function getJson(url, apiKey, fetchImpl, timeoutMs) {
  const res = await fetchImpl(url, {
    headers: { 'x-api-key': apiKey, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  try { body = await res.json(); } catch { /* body bukan JSON */ }
  if (!res.ok) {
    const msg = body?.error || body?.message || res.statusText || '';
    const err = new Error(`HTTP ${res.status}${msg ? ` ${String(msg).slice(0, 120)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// Desimal mint dari Price API v3 (sekalian harga USD Jupiter sebagai
// pembanding kedua). Cache per mint; desimal token tidak berubah.
async function mintInfo(mint, apiKey, fetchImpl, timeoutMs, now = Date.now()) {
  const hit = decimalsCache.get(mint);
  // Desimal tidak berubah, tapi harga USD (terutama SOL, dipakai
  // menurunkan harga implisit quote) berubah terus. Cache harga
  // selamanya membuat selisih label melenceng sejauh gerak SOL sejak
  // bot start. Harga hanya di-cache 60 detik.
  if (hit && now - hit.at < 60_000) return hit;
  const body = await getJson(
    `${BASE}/price/v3?ids=${encodeURIComponent(mint)}`, apiKey, fetchImpl, timeoutMs);
  const info = body?.[mint];
  if (!info || !Number.isInteger(info.decimals)) {
    throw new Error('desimal mint tidak ada di Price API Jupiter');
  }
  const out = { decimals: info.decimals, usdPrice: info.usdPrice ?? null, at: now };
  decimalsCache.set(mint, out);
  return out;
}

// Quote satu arah. side 'entry': SOL -> mint sebesar sizeSol.
// side 'exit': mint -> SOL sebesar tokenAmountRaw persis dari quote
// entry (wajib untuk fill; estimasi hanya untuk label lama).
// observedPriceUsd = harga pemicu observasi, untuk sanity selisih.
// Mengembalikan hasil quote; tidak pernah throw ke pemanggil.
// Batas kewajaran selisih quote vs observasi [Kita]. Di luar ini label
// ditandai tidak sah: slippage nyata size 0,05 SOL tidak menghasilkan
// harga implisit 20x lipat atau 1/20 harga observasi; angka seperti
// -99,97% adalah artefak satuan/desimal/valuasi USD Jupiter, bukan fill.
export const QUOTE_DIFF_MIN_PCT = -95;
export const QUOTE_DIFF_MAX_PCT = 1900;
export function quoteDiffSane(diffPct) {
  return Number.isFinite(diffPct) && diffPct > QUOTE_DIFF_MIN_PCT && diffPct < QUOTE_DIFF_MAX_PCT;
}

export async function jupiterQuoteCheck({
  mint, side, sizeSol, observedPriceUsd, tokenAmount = null, tokenAmountRaw = null, entryPriceUsd = null,
  env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 8_000,
  now = Date.now(),
} = {}) {
  const base = { side, at: now, source: 'jupiter_quote' };
  if (!jupiterEnabled(env)) return { ...base, ok: false, skipped: 'tanpa_key' };
  if (now < cooldownUntil) return { ...base, ok: false, skipped: 'cooldown', error: 'quote Jupiter cooldown sesudah 401/429' };
  if (!mint || !(observedPriceUsd > 0) || !(sizeSol > 0)) {
    return { ...base, ok: false, error: 'input quote tidak valid' };
  }
  const apiKey = String(env.JUPITER_API_KEY).trim();
  try {
    const { decimals, usdPrice } = await mintInfo(mint, apiKey, fetchImpl, timeoutMs, now);
    if (!(decimals >= 0 && decimals <= 18)) throw new Error(`desimal mint tidak masuk akal: ${decimals}`);
    // Harga SOL untuk menurunkan harga implisit dari AMOUNT quote.
    // inUsdValue/outUsdValue Jupiter tidak dipakai sebagai sumber harga:
    // valuasi USD token baru/illiquid di sisi Jupiter bisa sampah
    // (kasus Ninof exit -99,97% padahal TP sah), sedangkan amount
    // token/SOL dari quote adalah fakta rutenya.
    const sol = await mintInfo(SOL_MINT, apiKey, fetchImpl, timeoutMs, now);
    if (!(sol.usdPrice > 0)) throw new Error('harga SOL Jupiter tidak ada');
    let inputMint; let outputMint; let amountRaw; let amountEstimated = false;
    if (side === 'entry') {
      inputMint = SOL_MINT; outputMint = mint;
      amountRaw = String(Math.round(sizeSol * 1e9));
    } else {
      inputMint = mint; outputMint = SOL_MINT;
      let tokens = tokenAmount;
      if (tokenAmountRaw != null && String(tokenAmountRaw).match(/^\d+$/) && Number(tokenAmountRaw) > 0) {
        // Jumlah raw persis dari quote entry: tidak diturunkan ulang
        // lewat desimal, jadi kesalahan desimal tidak berlipat.
        // Raw amount bisa melewati 2^53 (supply besar): simpan sebagai
        // string persis untuk parameter quote, jangan lewat Number.
        amountRaw = String(tokenAmountRaw);
        tokens = Number(amountRaw) / 10 ** decimals;
      } else if (!(tokens > 0)) {
        // Tanpa quote entry, jumlah token paper tidak diketahui persis.
        // Estimasi berlabel: nilai USD sizeSol pada harga SOL Jupiter
        // sekarang dibagi harga observasi entry. Cukup untuk label
        // selisih, bukan untuk PnL.
        if (!(entryPriceUsd > 0)) throw new Error('jumlah token exit tidak diketahui (quote entry tidak ada)');
        tokens = sizeSol * sol.usdPrice / entryPriceUsd;
        amountEstimated = true;
      }
      if (amountRaw == null) amountRaw = String(Math.round(tokens * 10 ** decimals));
    }
    if (!(Number(amountRaw) > 0)) throw new Error('amount quote nol');
    const params = new URLSearchParams({
      inputMint, outputMint, amount: amountRaw, slippageBps: '100',
    });
    // Tanpa taker: quote saja, transaction=null, tidak bisa dieksekusi.
    const q = await getJson(`${BASE}/swap/v2/order?${params}`, apiKey, fetchImpl, timeoutMs);
    const outRaw = Number(q?.outAmount);
    if (!(outRaw > 0)) throw new Error('outAmount quote kosong');
    const inUsd = Number(q.inUsdValue) || null;
    const outUsd = Number(q.outUsdValue) || null;
    // Harga implisit dari amount + harga SOL, BUKAN inUsd/outUsd Jupiter.
    let impliedPriceUsd; let tokens; let proceedsSol = null;
    if (side === 'entry') {
      tokens = outRaw / 10 ** decimals;
      impliedPriceUsd = sizeSol * sol.usdPrice / tokens;
    } else {
      tokens = Number(amountRaw) / 10 ** decimals;
      proceedsSol = outRaw / 1e9;
      impliedPriceUsd = proceedsSol * sol.usdPrice / tokens;
    }
    if (!(impliedPriceUsd > 0) || !Number.isFinite(impliedPriceUsd)) {
      throw new Error('harga implisit quote tidak terhitung');
    }
    // Positif = quote Jupiter lebih mahal dari harga observasi paper
    // (entry paper terlalu optimistis); negatif sebaliknya.
    const diffPct = (impliedPriceUsd / observedPriceUsd - 1) * 100;
    const label = {
      ...base,
      router: q.router ?? null,
      feeBps: q.feeBps ?? null,
      priceImpactPct: Number(q.priceImpact) || 0,
      tokenAmount: tokens,
      tokenAmountRaw: side === 'entry' ? String(q.outAmount) : amountRaw,
      decimals,
      amountEstimated,
      proceedsSol,
      inUsdValue: inUsd, outUsdValue: outUsd,
      // Biaya quote hanya bila valuasi USD Jupiter konsisten dengan
      // amount-nya sendiri; bila tidak, null daripada angka sampah.
      quoteCostPct: inUsd && outUsd && quoteDiffSane((outUsd / inUsd - 1) * 100)
        ? (outUsd / inUsd - 1) * 100 : null,
      impliedPriceUsd,
      jupiterUsdPrice: usdPrice,
      solUsdPrice: sol.usdPrice,
      observedPriceUsd,
    };
    if (!quoteDiffSane(diffPct)) {
      // Asimetri rug: exit yang proceeds-nya nyaris nol (selisih
      // <= -95%) adalah fakta amount quote — token memang tidak
      // bernilai lagi — dan harus tercatat sebagai kerugian, bukan
      // ditolak sanity lalu posisi menggantung. PnL dihitung dari
      // proceedsSol amount, bukan harga implisit/desimal, jadi
      // artefak valuasi USD tidak bisa masuk. Sisi lain (entry
      // selisih liar, exit jauh di atas observasi) tetap tidak sah:
      // jangan membuka/menutup dari quote yang tidak masuk akal.
      if (side === 'exit' && diffPct <= QUOTE_DIFF_MIN_PCT) {
        return { ...label, ok: true, diffPct, rugQuote: true };
      }
      return {
        ...label, ok: false, invalid: 'selisih_tidak_masuk_akal',
        error: 'selisih quote tidak masuk akal, fill ditolak',
        rawDiffPct: diffPct, diffPct: null,
      };
    }
    return { ...label, ok: true, diffPct };
  } catch (e) {
    if (e.status === 401 || e.status === 403 || e.status === 429) {
      cooldownUntil = now + 10 * 60_000;
    }
    // Pesan error tidak memuat key (key hanya di header request).
    return { ...base, ok: false, status: e.status ?? null, error: String(e.message || e).slice(0, 160) };
  }
}

export function _resetJupiterForTest() {
  cooldownUntil = 0;
  decimalsCache.clear();
}
