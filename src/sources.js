import { CONFIG, PUMP_PROGRAM, PUMP_AMM, DISC_DIST_FEES_HEX } from './config.js';

// Sumber sinyal sendiri, semua publik gratis:
// 1. fee_claim  — logsSubscribe program pump/PumpSwap di RPC publik,
//    hanya event distribusi fee yang diparse, sisanya dibuang secepatnya.
// 2. trending   — GeckoTerminal trending pools Solana jendela 5 menit.
//    Jendela bawaan 24 jam isinya token tua/besar yang semuanya gugur
//    filter MC/umur Degen; 5 menit universe-nya pool PumpSwap muda aktif.
// 3. graduated  — GeckoTerminal new pools di PumpSwap (pool baru = baru migrasi).
// Enrichment harga/MC/flow: DexScreener, dengan atribut pool GeckoTerminal
// sebagai cadangan saat DexScreener belum mengindeks pool segar (kasus
// graduated baru lahir). Holder proksi: RugCheck report penuh
// (totalHolders termasuk akun saldo nol — bukan holder aktif, dilabeli apa adanya).
// Endpoint report/summary TIDAK membawa totalHolders (terverifikasi
// 2026-12-15: summary hanya score/risks/lpLockedPct), jadi jangan pakai itu.

const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
const DS = 'https://api.dexscreener.com/latest/dex/tokens/';
const RC = 'https://api.rugcheck.xyz/v1/tokens/';

async function getJson(url, timeoutMs = 15_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
  return res.json();
}

function poolMint(pool) {
  const id = pool?.relationships?.base_token?.data?.id || '';
  return id.startsWith('solana_') ? id.slice(7) : null;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// Atribut pool GeckoTerminal -> bentuk enrichment yang sama dengan
// DexScreener. Dipakai sebagai cadangan untuk pool segar yang belum
// terindeks DexScreener; tanpa ini graduated baru lahir dibuang diam-diam
// padahal GeckoTerminal sudah membawa harga/FDV/reserve/transaksi/volume.
export function gtPoolEnrichment(pool) {
  const a = pool?.attributes || {};
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  return {
    symbol: (a.name || '').split('/')[0].trim() || undefined,
    priceUsd: num(a.base_token_price_usd),
    mcUsd: num(a.market_cap_usd) || num(a.fdv_usd),
    liquidityUsd: num(a.reserve_in_usd),
    volumeH1Usd: num(a.volume_usd?.h1),
    pcM5: numOrNull(a.price_change_percentage?.m5),
    pcH1: numOrNull(a.price_change_percentage?.h1),
    buysH1: num(a.transactions?.h1?.buys),
    sellsH1: num(a.transactions?.h1?.sells),
    oldestPairAt: Number.isFinite(created) ? created : null,
    enrichmentSource: 'geckoterminal',
  };
}

// Mengembalikan Map mint -> { sources:Set, poolCreatedAt, gt }
// gt = enrichment cadangan dari pool GeckoTerminal berreserve terbesar.
export async function fetchDiscovery() {
  const found = new Map();
  const add = (pool, source) => {
    const mint = poolMint(pool);
    if (!mint) return;
    const createdAt = pool.attributes?.pool_created_at
      ? Date.parse(pool.attributes.pool_created_at) : null;
    const cur = found.get(mint) || { sources: new Set(), poolCreatedAt: null, gt: null };
    cur.sources.add(source);
    if (createdAt && (!cur.poolCreatedAt || createdAt < cur.poolCreatedAt)) cur.poolCreatedAt = createdAt;
    const gt = gtPoolEnrichment(pool);
    if (!cur.gt || gt.liquidityUsd > cur.gt.liquidityUsd) cur.gt = gt;
    found.set(mint, cur);
  };
  // duration=5m: universe token muda aktif. Bawaan 24 jam salah kelas
  // untuk filter Degen (MC $25-100K, umur <= 1 jam).
  const trending = await getJson(`${GT}/trending_pools?page=1&duration=5m`);
  for (const p of trending.data || []) add(p, 'trending');
  const fresh = await getJson(`${GT}/new_pools?page=1`);
  for (const p of fresh.data || []) {
    const dex = p.relationships?.dex?.data?.id || '';
    // Pool PumpSwap baru = token baru graduated dari bonding curve.
    if (dex.includes('pumpswap')) add(p, 'graduated');
  }
  return found;
}

// Gabung enrichment DexScreener (utama) dengan cadangan GeckoTerminal.
// DexScreener kosong/tanpa harga -> pakai cadangan utuh dan labeli
// enrichmentSource='geckoterminal'. Field DexScreener yang kosong diisi
// cadangan; oldestPairAt mengambil yang tertua dari keduanya.
export function mergeEnrichment(ds, gt) {
  if (!gt) return ds ? { ...ds, enrichmentSource: ds.enrichmentSource || 'dexscreener' } : ds;
  if (!ds || !ds.priceUsd) return { ...gt };
  const out = { ...ds, enrichmentSource: 'dexscreener' };
  for (const k of ['symbol', 'mcUsd', 'liquidityUsd', 'volumeH1Usd', 'pcM5', 'pcH1', 'buysH1', 'sellsH1']) {
    if (out[k] == null || out[k] === 0 || out[k] === '') out[k] = gt[k];
  }
  const oldest = [ds.oldestPairAt, gt.oldestPairAt].filter(Boolean);
  out.oldestPairAt = oldest.length ? Math.min(...oldest) : null;
  return out;
}

// Enrichment batch DexScreener (maks 30 mint per panggilan).
// fallbacks: Map mint -> enrichment GeckoTerminal (dari fetchDiscovery),
// dipakai bila DexScreener belum mengindeks mint tersebut.
export async function enrich(mints, fallbacks = null) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    const data = await getJson(DS + batch.join(','));
    const best = new Map();
    for (const pair of data.pairs || []) {
      if (pair.chainId !== 'solana') continue;
      const mint = pair.baseToken?.address;
      if (!mint) continue;
      const cur = best.get(mint);
      if (!cur || (pair.liquidity?.usd || 0) > (cur.liquidity?.usd || 0)) best.set(mint, pair);
      const oldest = out.get(mint)?.oldestPairAt;
      const created = pair.pairCreatedAt || null;
      if (created && (!oldest || created < oldest)) {
        out.set(mint, { ...(out.get(mint) || {}), oldestPairAt: created });
      }
    }
    for (const [mint, pair] of best) {
      out.set(mint, {
        ...(out.get(mint) || {}),
        symbol: pair.baseToken?.symbol,
        priceUsd: Number(pair.priceUsd) || 0,
        mcUsd: pair.marketCap || pair.fdv || 0,
        liquidityUsd: pair.liquidity?.usd || 0,
        volumeH1Usd: pair.volume?.h1 || 0,
        pcM5: pair.priceChange?.m5 ?? null,
        pcH1: pair.priceChange?.h1 ?? null,
        buysH1: pair.txns?.h1?.buys || 0,
        sellsH1: pair.txns?.h1?.sells || 0,
      });
    }
  }
  if (fallbacks) {
    for (const mint of mints) {
      const merged = mergeEnrichment(out.get(mint), fallbacks.get(mint));
      if (merged) out.set(mint, merged);
    }
  }
  return out;
}

const holderCache = new Map(); // mint -> { at, value }
// totalHolders hanya ada di report penuh, bukan report/summary.
// Nilai ini termasuk akun saldo nol — proksi, bukan holder aktif.
export function parseHoldersProxy(data) {
  return typeof data?.totalHolders === 'number' && Number.isFinite(data.totalHolders)
    ? data.totalHolders : null;
}
export async function holdersProxy(mint) {
  const hit = holderCache.get(mint);
  // Sukses di-cache 30 menit; gagal hanya 2 menit supaya gangguan
  // sesaat tidak meracuni kandidat yang sama setengah jam.
  const ttl = hit?.value != null ? 30 * 60_000 : 2 * 60_000;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  let value = null;
  try {
    const data = await getJson(`${RC}${mint}/report`, 10_000);
    value = parseHoldersProxy(data);
  } catch { value = null; }
  holderCache.set(mint, { at: Date.now(), value });
  return value;
}

// --- Fee claim on-chain -------------------------------------------------
// Event distribusi fee pump.fun: discriminator 8 byte, lalu timestamp i64,
// mint, bondingCurve, sharingConfig, admin (4 pubkey), count u32,
// shareholders (pubkey+bps), distributed u64 lamport.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out || '1';
}

export function parseDistFees(data) {
  if (!Buffer.isBuffer(data) || data.length < 8 + 8 + 32 * 4 + 4) return null;
  if (data.subarray(0, 8).toString('hex') !== DISC_DIST_FEES_HEX) return null;
  const eventTs = Number(data.readBigInt64LE(8));
  let off = 8 + 8;
  const mint = base58(data.subarray(off, off + 32)); off += 32 * 4;
  const count = data.readUInt32LE(off); off += 4 + count * 34;
  if (data.length < off + 8) return null;
  const distributed = data.readBigUInt64LE(off);
  return { mint, distributedSol: Number(distributed) / 1e9, eventTs };
}

// Dedupe event fee claim. Dua subscription logsSubscribe (program pump +
// PumpSwap) mengirim notifikasi yang sama untuk tx yang menyebut kedua
// program, jadi claim yang sama bisa tiba dua kali berselisih milidetik.
// Kunci utama signature tx; tanpa signature pakai mint+amount+timestamp
// event on-chain. Claim sah berikutnya (signature/timestamp beda) tetap
// lolos. Entri kedaluwarsa dibuang supaya Map tidak tumbuh tanpa batas.
export function feeClaimKey(claim) {
  if (claim.signature) return `sig:${claim.signature}:${claim.mint}:${claim.distributedSol}`;
  return `evt:${claim.mint}:${claim.distributedSol}:${claim.eventTs ?? ''}`;
}

export function createFeeClaimDeduper(ttlMs = 10 * 60_000, maxEntries = 5_000) {
  const seen = new Map(); // key -> at (ms)
  return {
    // true bila claim baru (boleh diproses), false bila duplikat.
    accept(claim, now = Date.now()) {
      for (const [key, at] of seen) {
        if (now - at > ttlMs) seen.delete(key); else break;
      }
      const key = feeClaimKey(claim);
      if (seen.has(key)) return false;
      seen.set(key, now);
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return true;
    },
    size: () => seen.size,
  };
}

export function parseLogLine(line) {
  if (!line.startsWith('Program data: ')) return null;
  try { return parseDistFees(Buffer.from(line.slice(14), 'base64')); } catch { return null; }
}

// logsSubscribe mentions program pump + PumpSwap. Ini satu-satunya stream;
// yang diparse hanya baris Program data berdiskriminator fee, sisanya dibuang.
// RPC publik bisa memutus/throttle: reconnect backoff, dan kegagalan stream
// tidak mematikan bot (sumber polling tetap jalan, label feed di Mini App).
export function startFeeClaimStream(onClaim, cfg = CONFIG, log = console.log) {
  if (!cfg.feeClaimEnabled) { log('[fee] stream dimatikan via FEE_CLAIM_ENABLED=false'); return { stop() {} }; }
  let ws = null, stopped = false, backoff = 5_000, notifications = 0;
  const deduper = createFeeClaimDeduper();
  const connect = () => {
    if (stopped) return;
    try { ws = new WebSocket(cfg.wsUrl); } catch (e) { schedule(e); return; }
    ws.onopen = () => {
      backoff = 5_000;
      log(`[fee] logsSubscribe tersambung ${cfg.wsUrl}`);
      [PUMP_PROGRAM, PUMP_AMM].forEach((program, i) => ws.send(JSON.stringify({
        jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe',
        params: [{ mentions: [program] }, { commitment: 'confirmed' }],
      })));
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const value = msg.params?.result?.value;
      if (msg.method !== 'logsNotification' || !value || value.err) return;
      notifications += 1;
      for (const line of value.logs || []) {
        const claim = parseLogLine(line);
        if (claim && claim.distributedSol >= cfg.minFeeClaimSol) {
          const full = { ...claim, signature: value.signature, at: Date.now() };
          // Notifikasi duplikat dari dua subscription dibuang di sini,
          // supaya hitungan feed dan poin overlap tidak dobel.
          if (deduper.accept(full, full.at)) onClaim(full);
        }
      }
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
    ws.onclose = () => schedule(new Error('ws closed'));
  };
  const schedule = (e) => {
    if (stopped) return;
    log(`[fee] stream putus (${e.message}), reconnect ${backoff / 1000}dtk`);
    setTimeout(connect, backoff);
    backoff = Math.min(60_000, backoff * 2);
  };
  connect();
  return { stop() { stopped = true; try { ws?.close(); } catch {} }, notifications: () => notifications };
}
