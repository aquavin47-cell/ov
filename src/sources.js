// Enrichment harga posisi DexScreener saja. Discovery pullback dari
// GMGN rank+kline (gmgn.js); play trenches/momentum lama diganti total.
const DS = 'https://api.dexscreener.com/latest/dex/tokens/';
async function getJson(url, timeoutMs = 15_000, { fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} dexscreener`);
  return res.json();
}
// Quote yang diakui untuk harga posisi/kandidat. Pair berquote token
// acak bisa membawa hargaUsd liar; pair seperti itu hanya dipakai bila
// persis pair entry posisi (preferredPairs).
export const KNOWN_QUOTES = new Set([
  'So11111111111111111111111111111111111111112', // WSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

// Pilih pair DexScreener untuk satu mint dari daftar pair respons.
// Identitas wajib: chain solana dan baseToken persis mint yang diminta.
// Prioritas: pair entry posisi (preferred) bila masih ada; selain itu
// pair berquote dikenal berlikuiditas terbesar. Memilih ulang pair
// terbesar tiap poll tanpa identitas adalah akar harga posisi bisa
// meloncat ke pool lain token sama (kasus G20).
export function selectPair(pairs, mint, preferredPairAddress = null) {
  const mine = (pairs || []).filter(p =>
    p.chainId === 'solana' && p.baseToken?.address === mint
    && Number(p.priceUsd) > 0);
  if (!mine.length) return null;
  if (preferredPairAddress) {
    const pref = mine.find(p => p.pairAddress === preferredPairAddress);
    if (pref) return pref;
  }
  const known = mine.filter(p => KNOWN_QUOTES.has(p.quoteToken?.address));
  const pool = known.length ? known : [];
  if (!pool.length) return null;
  return pool.reduce((a, b) =>
    ((b.liquidity?.usd || 0) > (a.liquidity?.usd || 0) ? b : a));
}

// Enrichment batch DexScreener (maks 30 mint per panggilan).
// preferredPairs: Map mint -> pairAddress entry posisi; pair itu
// diprioritaskan supaya harga posisi tidak berganti pool diam-diam.
export async function enrich(mints, _fallbacks = null, preferredPairs = null) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    let data;
    try {
      data = await getJson(DS + batch.join(','));
    } catch {
      // DexScreener gagal: mint tanpa harga masuk jalur stale.
      continue;
    }
    for (const mint of batch) {
      const oldest = (data.pairs || [])
        .filter(p => p.chainId === 'solana' && p.baseToken?.address === mint && p.pairCreatedAt)
        .reduce((a, p) => (a == null || p.pairCreatedAt < a ? p.pairCreatedAt : a), null);
      const pair = selectPair(data.pairs, mint, preferredPairs?.get(mint) || null);
      if (!pair) {
        if (oldest) out.set(mint, { oldestPairAt: oldest });
        continue;
      }
      out.set(mint, {
        oldestPairAt: oldest,
        symbol: pair.baseToken?.symbol,
        priceUsd: Number(pair.priceUsd) || 0,
        // Harga dalam mata uang quote pair (SOL untuk pair SOL):
        // basis pemicu exit murni SOL/SOL di paper.js triggerPct.
        priceNative: Number(pair.priceNative) || null,
        mcUsd: pair.marketCap || pair.fdv || 0,
        liquidityUsd: pair.liquidity?.usd || 0,
        volumeH1Usd: pair.volume?.h1 || 0,
        pcM5: pair.priceChange?.m5 ?? null,
        pcH1: pair.priceChange?.h1 ?? null,
        buysH1: pair.txns?.h1?.buys || 0,
        sellsH1: pair.txns?.h1?.sells || 0,
        pairAddress: pair.pairAddress || null,
        dexId: pair.dexId || null,
        quoteMint: pair.quoteToken?.address || null,
      });
    }
  }
  return out;
}

const holderCache = new Map(); // mint -> { at, value: security|null }
// totalHolders hanya ada di report penuh, bukan report/summary.
// Nilai ini termasuk akun saldo nol — proksi, bukan holder aktif.
export function parseHoldersProxy(data) {
  return typeof data?.totalHolders === 'number' && Number.isFinite(data.totalHolders)
    ? data.totalHolders : null;
}

// Field keamanan dari report penuh RugCheck yang sama, untuk label
// shadow saja (tidak jadi gerbang). Hanya yang benar-benar ada di
// report gratis: top holder, dev/creator, score, risks, authority,
// lpLockedPct bila ada. Bundler/insider persen tidak dikarang —
// report gratis tidak memberikannya sebagai angka terpercaya.
// Field kosong = null (tidak terukur), bukan 0.
export function parseRugcheckSecurity(data) {
  if (!data || typeof data !== 'object') return null;
  const holders = Array.isArray(data.topHolders) ? data.topHolders : null;
  const pcts = holders
    ? holders.map(h => numOrNull(h?.pct)).filter(v => v != null)
    : null;
  const sumTop = (arr, n) => (arr && arr.length
    ? Math.round(arr.slice(0, n).reduce((a, b) => a + b, 0) * 100) / 100 : null);
  // Top holder mentah biasanya akun pool/bonding curve. Versi ex-known
  // hanya dihitung bila knownAccounts tersedia untuk mengecualikannya;
  // tanpa itu angkanya tidak terukur, bukan ditebak.
  const known = data.knownAccounts && typeof data.knownAccounts === 'object'
    ? new Set(Object.keys(data.knownAccounts)) : null;
  const exKnownPcts = holders && known
    ? holders
      .filter(h => !known.has(h?.owner) && !known.has(h?.address))
      .map(h => numOrNull(h?.pct)).filter(v => v != null)
    : null;
  // Dev %: creatorBalance (raw) vs supply (raw) report yang sama.
  // Bila tidak sebanding/kosong, pakai pct creator di topHolders bila
  // ada; creator di luar daftar top bukan berarti 0% — tidak terukur.
  const supply = numOrNull(data.token?.supply);
  const creatorBalance = numOrNull(data.creatorBalance);
  let devPct = null;
  if (supply > 0 && creatorBalance != null && creatorBalance >= 0 && creatorBalance <= supply * 1.0001) {
    devPct = Math.round((creatorBalance / supply) * 100 * 100) / 100;
  } else if (holders && data.creator) {
    const own = holders.find(h => h?.owner === data.creator);
    if (own) devPct = numOrNull(own.pct);
  }
  const authority = (v) => (v === undefined ? null : Boolean(v));
  return {
    measured: true,
    source: 'rugcheck_report',
    holdersProxy: parseHoldersProxy(data),
    topHolderPct: pcts && pcts.length ? pcts[0] : null,
    top10Pct: sumTop(pcts, 10),
    topHolderExKnownPct: exKnownPcts ? (exKnownPcts[0] ?? 0) : null,
    top10ExKnownPct: exKnownPcts ? (sumTop(exKnownPcts, 10) ?? 0) : null,
    devPct,
    creator: data.creator || null,
    score: numOrNull(data.score),
    scoreNormalised: numOrNull(data.score_normalised ?? data.scoreNormalised),
    risks: Array.isArray(data.risks)
      ? data.risks.slice(0, 12).map(r => ({
        name: r?.name || null, level: r?.level || null,
        value: r?.value == null ? null : String(r.value),
      }))
      : null,
    rugged: typeof data.rugged === 'boolean' ? data.rugged : null,
    mintAuthorityActive: authority(data.mintAuthority ?? data.token?.mintAuthority),
    freezeAuthorityActive: authority(data.freezeAuthority ?? data.token?.freezeAuthority),
    lpLockedPct: numOrNull(data.lpLockedPct),
  };
}

// Satu request report penuh melayani holder proksi (gerbang) dan label
// keamanan shadow. Sukses di-cache 30 menit; gagal hanya 2 menit
// supaya gangguan sesaat tidak meracuni kandidat yang sama setengah jam.
export async function rugcheckSecurity(mint) {
  const hit = holderCache.get(mint);
  const ttl = hit?.value != null ? 30 * 60_000 : 2 * 60_000;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  let value = null;
  try {
    const data = await getJson(`${RC}${mint}/report`, 10_000);
    value = parseRugcheckSecurity(data);
  } catch { value = null; }
  holderCache.set(mint, { at: Date.now(), value });
  // Cache tidak tumbuh tanpa batas selama bot jalan berhari-hari.
  if (holderCache.size > 1000) {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [k, v] of holderCache) if (v.at < cutoff) holderCache.delete(k);
    while (holderCache.size > 1000) holderCache.delete(holderCache.keys().next().value);
  }
  return value;
}

export async function holdersProxy(mint) {
  const sec = await rugcheckSecurity(mint);
  return sec?.holdersProxy ?? null;
}

