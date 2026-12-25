// Alert pool memecoin Meteora DLMM gate Adrian [User 24 Des 2026].
// Submenu Alert di bot Early Signal paper-7, ALERT SAJA: tanpa
// entry/deposit/LP/live/wallet/signing/swap. Statistik, alert, dan
// cooldown terpisah total dari Early Signal/paper-7; modul ini tidak
// menyentuh definisi, sampel, posisi, atau antrean paper.
// Ambang [Kita] dari analisis pool 24 Des 2026 (config.poolAlert).
import { createRequire } from 'node:module';
import { fetchInfoSecurity } from './gmgn.js';
import { parseInfoSecurity } from './play.js';

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const QUOTE_MINTS = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
const truthy = (v) => v === 1 || v === true || v === '1';

export function freshPoolAlertState() {
  return {
    alerts: [], alertedAt: {},
    counters: { cycles: 0, poolsSeen: 0, tokensSeen: 0, poolPassed: 0,
      capSkipped: 0, cooldownSkipped: 0, gmgnChecked: 0, gmgnCached: 0,
      binChecked: 0, alerts: 0, meteoraRequests: 0, gmgnRequests: 0,
      rejects: {} },
    feed: { status: 'menunggu siklus pool pertama', lastCycleAt: null,
      lastError: null, lastNotice: null },
  };
}
export function normalizePoolAlertState(raw, cfg) {
  const s = freshPoolAlertState();
  if (!raw || typeof raw !== 'object') return s;
  if (Array.isArray(raw.alerts)) {
    s.alerts = raw.alerts.filter(a => a && a.mint && a.pool)
      .slice(-(cfg.poolAlert?.maxStoredAlerts || 100));
  }
  if (raw.alertedAt && typeof raw.alertedAt === 'object') {
    for (const [k, v] of Object.entries(raw.alertedAt)) {
      if (Number.isFinite(Number(v))) s.alertedAt[k] = Number(v);
    }
  }
  for (const k of Object.keys(s.counters)) {
    if (k === 'rejects') {
      if (raw.counters?.rejects && typeof raw.counters.rejects === 'object') {
        for (const [rk, rv] of Object.entries(raw.counters.rejects)) {
          if (Number.isFinite(Number(rv))) s.counters.rejects[rk] = Number(rv);
        }
      }
    } else if (Number.isFinite(Number(raw.counters?.[k]))) {
      s.counters[k] = Number(raw.counters[k]);
    }
  }
  if (raw.feed && typeof raw.feed === 'object') Object.assign(s.feed, raw.feed);
  return s;
}

// Satu baris pool Meteora -> kandidat token non-quote vs SOL/USDC/USDT.
export function parseMeteoraPool(p) {
  if (!p?.address || !p.token_x?.address || !p.token_y?.address) return null;
  const xQuote = QUOTE_MINTS.has(p.token_x.address);
  const yQuote = QUOTE_MINTS.has(p.token_y.address);
  if (xQuote === yQuote) return null;
  const token = xQuote ? p.token_y : p.token_x;
  const quote = xQuote ? p.token_x : p.token_y;
  return {
    pool: p.address, poolName: p.name || null, mint: token.address,
    symbol: token.symbol || token.address.slice(0, 4) + '…',
    quoteSymbol: quote.symbol || null,
    tokenX: p.token_x, tokenY: p.token_y,
    createdAt: num(p.created_at), tvlUsd: num(p.tvl),
    volume1hUsd: num(p.volume?.['1h']), volume24hUsd: num(p.volume?.['24h']),
    fees1hUsd: num(p.fees?.['1h']), fees24hUsd: num(p.fees?.['24h']),
    protocolFees24hUsd: num(p.protocol_fees?.['24h']),
    binStep: num(p.pool_config?.bin_step),
    baseFeePct: num(p.pool_config?.base_fee_pct),
    holders: num(token.holders), marketCapUsd: num(token.market_cap),
    priceUsd: num(token.price), isBlacklisted: p.is_blacklisted === true,
  };
}

// Gate pool murni (tanpa GMGN/bin). poolsOfToken = semua pool token
// itu yang terlihat; dominance/TVL total dihitung dari daftar itu.
// Field wajib absen = tolak tidak terukur, bukan lolos.
export function poolGate(candidate, poolsOfToken, cfg, now = Date.now()) {
  const g = cfg.poolAlert, r = [];
  const c = candidate;
  const totalVolume24h = poolsOfToken.reduce((s, p) => s + (p.volume24hUsd || 0), 0);
  const totalTvl = poolsOfToken.reduce((s, p) => s + (p.tvlUsd || 0), 0);
  const competitors = poolsOfToken.filter(p => p.pool !== c.pool
    && (p.volume24hUsd || 0) >= g.competitorMinVolume24hUsd
    && (p.tvlUsd || 0) >= g.competitorMinTvlUsd).length;
  const dominancePct = totalVolume24h > 0 && c.volume24hUsd != null
    ? c.volume24hUsd / totalVolume24h * 100 : null;
  const totalTvlMcPct = c.marketCapUsd > 0 ? totalTvl / c.marketCapUsd * 100 : null;
  const feeVolumePct = c.volume24hUsd > 0 && c.fees24hUsd != null
    ? (c.fees24hUsd + (c.protocolFees24hUsd || 0)) / c.volume24hUsd * 100 : null;
  const feePacePctPerDay = c.tvlUsd > 0 && c.fees1hUsd != null
    ? c.fees1hUsd * 24 / c.tvlUsd * 100 : null;
  const feeAvgPctPerDay = c.tvlUsd > 0 && c.fees24hUsd != null
    ? c.fees24hUsd / c.tvlUsd * 100 : null;
  const feePaceRatio = feePacePctPerDay != null && feeAvgPctPerDay > 0
    ? feePacePctPerDay / feeAvgPctPerDay : null;
  if (c.isBlacklisted) r.push('pool_blacklist');
  if (c.marketCapUsd == null) r.push('mc_tidak_terukur');
  else if (c.marketCapUsd < g.minMarketCapUsd || c.marketCapUsd > g.maxMarketCapUsd) r.push('mc_di_luar');
  if (c.createdAt == null) r.push('umur_pool_tidak_terukur');
  else if (now - c.createdAt < g.minPoolAgeHours * 3_600_000) r.push('pool_muda');
  if (c.holders == null) r.push('holder_tidak_terukur');
  else if (c.holders < g.minHolders) r.push('holder_kurang');
  if (dominancePct == null) r.push('dominansi_tidak_terukur');
  else if (dominancePct < g.minDominancePct) r.push('pool_tidak_dominan');
  if (competitors > g.maxActiveCompetitors) r.push('kompetitor_banyak');
  if (totalTvlMcPct == null) r.push('tvl_mc_tidak_terukur');
  else if (totalTvlMcPct < g.minTotalTvlMcPct || totalTvlMcPct > g.maxTotalTvlMcPct) r.push('tvl_mc_di_luar');
  if (c.tvlUsd == null || c.tvlUsd < g.minPoolTvlUsd) r.push('tvl_pool_kecil');
  if (c.binStep == null || c.binStep < g.minBinStep || c.binStep > g.maxBinStep) r.push('bin_step_di_luar');
  if (c.baseFeePct == null || c.baseFeePct < g.minBaseFeePct) r.push('base_fee_kecil');
  if (feeVolumePct == null || feeVolumePct < g.minFeeVolumePct) r.push('fee_volume_kecil');
  if (c.volume1hUsd == null || c.volume1hUsd < g.minVolume1hUsd) r.push('volume1h_kecil');
  if (feePacePctPerDay == null || feePacePctPerDay < g.minFeePacePctPerDay) r.push('fee_pace_kecil');
  if (feePaceRatio == null || feePaceRatio < g.minFeePaceRatio) r.push('fee_pace_mati');
  return { reasons: r, metrics: { totalVolume24hUsd: totalVolume24h,
    totalTvlUsd: totalTvl, competitors, dominancePct, totalTvlMcPct,
    feeVolumePct, feePacePctPerDay, feeAvgPctPerDay, feePaceRatio,
    poolAgeHours: c.createdAt ? (now - c.createdAt) / 3_600_000 : null } };
}

// Gate sampah GMGN pool: bundler/dev/bot + mint/freeze renounced +
// honeypot/can_not_sell/blacklist. Absen = tolak tidak terukur.
export function sampahGate(metrics, cfg) {
  const g = cfg.poolAlert, r = [];
  if (metrics.bundlerPct == null) r.push('bundler_tidak_terukur');
  else if (metrics.bundlerPct > g.maxBundlerPct) r.push('bundler_besar');
  if (metrics.devPct == null) r.push('dev_tidak_terukur');
  else if (metrics.devPct > g.maxDevPct) r.push('dev_besar');
  if (metrics.botDegenPct == null) r.push('bot_tidak_terukur');
  else if (metrics.botDegenPct > g.maxBotDegenPct) r.push('bot_besar');
  if (!truthy(metrics.renouncedMint)) r.push('mint_belum_renounced');
  if (!truthy(metrics.renouncedFreeze)) r.push('freeze_belum_renounced');
  if (truthy(metrics.honeypot)) r.push('honeypot');
  if (truthy(metrics.canNotSell)) r.push('can_not_sell');
  if (truthy(metrics.blacklist)) r.push('blacklist');
  return r;
}

// Tembok bin dari nilai USD tiap bin di jendela ±binWindow:
// bin tunggal terbesar dan jumlah ±nearBinRadius dari bin aktif,
// sebagai % total jendela. Jendela kosong = tidak terukur, tolak.
export function binWallGate(bins, activeBin, cfg) {
  const g = cfg.poolAlert;
  const total = bins.reduce((s, b) => s + (b.valueUsd || 0), 0);
  if (!bins.length || !(total > 0)) {
    return { reasons: ['bin_tidak_terukur'], metrics: { windowUsd: total || 0,
      maxSingleBinPct: null, nearBinPct: null, binCount: bins.length } };
  }
  const maxSingleBinPct = Math.max(...bins.map(b => b.valueUsd || 0)) / total * 100;
  const nearBinPct = bins.filter(b => Math.abs(b.binId - activeBin) <= g.nearBinRadius)
    .reduce((s, b) => s + (b.valueUsd || 0), 0) / total * 100;
  const r = [];
  if (maxSingleBinPct > g.maxSingleBinPct) r.push('bin_tunggal_tembok');
  if (nearBinPct > g.maxNearBinPct) r.push('bin_aktif_tembok');
  return { reasons: r, metrics: { windowUsd: total, maxSingleBinPct,
    nearBinPct, binCount: bins.length, activeBin } };
}

async function meteoraPools(params, cfg, fetchImpl) {
  const url = new URL('https://dlmm.datapi.meteora.ag/pools');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetchImpl(url, { headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(cfg.ops.httpTimeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} Meteora DLMM`);
  const body = await res.json();
  return Array.isArray(body?.data) ? body.data : [];
}

// Bin on-chain via SDK resmi Meteora (createRequire: entry ESM SDK
// 1.9.17 rusak di Node, entry CJS jalan — terverifikasi pool nyata
// 24 Des 2026). Nilai bin USD dari amount x/y + harga/desimal token
// Meteora. RPC publik bergantian; gagal semua = error, tanpa alert.
export async function fetchBinWall(candidate, cfg, opts = {}) {
  if (opts.binChecker) return opts.binChecker(candidate, cfg);
  const require = createRequire(import.meta.url);
  const DLMM = require('@meteora-ag/dlmm');
  const { Connection, PublicKey } = require('@solana/web3.js');
  let lastErr = null;
  for (const rpc of cfg.poolAlert.rpcUrls) {
    try {
      const conn = new Connection(rpc, 'confirmed');
      const dlmm = await DLMM.create(conn, new PublicKey(candidate.pool));
      const { activeBin, bins } = await dlmm.getBinsAroundActiveBin(
        cfg.poolAlert.binWindow, cfg.poolAlert.binWindow);
      const tx = candidate.tokenX, ty = candidate.tokenY;
      const valued = bins.map(b => ({ binId: b.binId,
        valueUsd: Number(b.xAmount) / 10 ** tx.decimals * (tx.price || 0)
          + Number(b.yAmount) / 10 ** ty.decimals * (ty.price || 0) }));
      return binWallGate(valued, activeBin, cfg);
    } catch (e) { lastErr = e; }
  }
  throw new Error(`bin RPC gagal: ${lastErr?.message || 'tidak diketahui'}`);
}

const sampahCache = new Map(); // mint -> {at, metrics, reasons}
export function _resetPoolAlertForTest() { sampahCache.clear(); }

// Satu siklus pool. Tidak menyentuh state Early Signal/paper sama
// sekali selain membaca cfg; hasil hanya masuk state.poolAlert.
export async function runPoolAlertCycle(state, cfg, opts = {}, now = Date.now(),
  isCurrent = () => true, log = () => {}) {
  const pa = state.poolAlert, c = pa.counters, g = cfg.poolAlert;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  c.cycles += 1;
  pa.feed.lastCycleAt = now;
  const reject = (reasons) => { for (const r of reasons) c.rejects[r] = (c.rejects[r] || 0) + 1; };
  let rows;
  try {
    c.meteoraRequests += 1;
    rows = await meteoraPools({ page: 1, page_size: g.pageSize,
      sort_by: 'volume_1h:desc', filter_by: 'is_blacklisted=false' }, cfg, fetchImpl);
  } catch (e) {
    pa.feed.status = 'discovery pool gagal';
    pa.feed.lastError = e.message;
    return { error: e.message, alertsNow: 0 };
  }
  if (!isCurrent()) return { skipped: 'reset', alertsNow: 0 };
  c.poolsSeen += rows.length;
  const byMint = new Map();
  for (const row of rows) {
    const p = parseMeteoraPool(row);
    if (!p) continue;
    if (!byMint.has(p.mint)) byMint.set(p.mint, []);
    byMint.get(p.mint).push(p);
  }
  c.tokensSeen += byMint.size;
  // Kandidat = pool volume24 terbesar per mint yang lolos gate pool
  // dari data discovery; urut fee pace tertinggi.
  const passed = [];
  for (const pools of byMint.values()) {
    const cand = [...pools].sort((a, b) => (b.volume24hUsd || 0) - (a.volume24hUsd || 0))[0];
    const gate = poolGate(cand, pools, cfg, now);
    if (gate.reasons.length) { reject(gate.reasons); continue; }
    passed.push({ cand, metrics: gate.metrics });
  }
  passed.sort((a, b) => b.metrics.feePacePctPerDay - a.metrics.feePacePctPerDay);
  c.poolPassed += passed.length;
  let alertsNow = 0, checked = 0;
  for (const item of passed) {
    if (!isCurrent()) return { skipped: 'reset', alertsNow };
    const { cand } = item;
    const key = `${cand.mint}|${cand.pool}`;
    if (now - (pa.alertedAt[key] || 0) < g.alertCooldownHoursPerMint * 3_600_000) {
      c.cooldownSkipped += 1; continue;
    }
    if (checked >= g.maxGmgnChecksPerCycle) { c.capSkipped += 1; continue; }
    checked += 1;
    // Dominansi/kompetitor/TVL total pasti: query semua pool mint
    // ini (Meteora murah), bukan hanya yang masuk 1000 teratas.
    try {
      c.meteoraRequests += 1;
      const all = await meteoraPools({ page: 1, page_size: 100, query: cand.mint,
        sort_by: 'volume_24h:desc' }, cfg, fetchImpl);
      const pools = all.map(parseMeteoraPool).filter(p => p && p.mint === cand.mint
        && !p.isBlacklisted);
      const fresh = pools.find(p => p.pool === cand.pool);
      if (fresh) Object.assign(cand, fresh);
      const gate = poolGate(cand, pools.length ? pools : [cand], cfg, now);
      item.metrics = gate.metrics;
      if (gate.reasons.length) { reject(gate.reasons); continue; }
    } catch (e) {
      pa.feed.lastError = e.message; reject(['kompetitor_tidak_terukur']); continue;
    }
    if (!isCurrent()) return { skipped: 'reset', alertsNow };
    // Sampah GMGN hanya untuk kandidat lolos pool, cache 60 menit.
    let sampah = sampahCache.get(cand.mint);
    if (sampah && now - sampah.at < g.sampahCacheMin * 60_000) {
      c.gmgnCached += 1;
    } else {
      const res = await fetchInfoSecurity(cand.mint, cfg, opts);
      if (!isCurrent()) return { skipped: 'reset', alertsNow };
      c.gmgnRequests += res.requests || 0;
      if (res.cooldownUntil) {
        state.gmgnCooldownUntil = Math.max(state.gmgnCooldownUntil || 0, res.cooldownUntil);
        state.gmgnCooldownReason = res.cooldownReason || state.gmgnCooldownReason;
      }
      if (res.skipped === 'backoff' || res.status === 429) {
        pa.feed.status = `GMGN cooldown ${res.cooldownSec || 0}dtk, alert pool jeda nol request`;
        pa.feed.lastNotice = pa.feed.status;
        break; // 429: berhenti, jangan request lagi siklus ini
      }
      if (res.error || !res.info) {
        pa.feed.lastError = res.error || 'info GMGN kosong';
        reject(['sampah_tidak_terukur']);
        if ([401, 403].includes(res.status)) break;
        continue;
      }
      const metrics = parseInfoSecurity(res.info, res.sec);
      sampah = { at: now, metrics, reasons: sampahGate(metrics, cfg) };
      sampahCache.set(cand.mint, sampah);
      c.gmgnChecked += 1;
    }
    if (sampah.reasons.length) { reject(sampah.reasons); continue; }
    // Tembok bin terakhir: RPC hanya untuk yang lolos semua di atas.
    let bin;
    try {
      bin = await fetchBinWall(cand, cfg, opts);
      c.binChecked += 1;
    } catch (e) {
      pa.feed.lastError = e.message; reject(['bin_tidak_terukur']); continue;
    }
    if (!isCurrent()) return { skipped: 'reset', alertsNow };
    if (bin.reasons.length) { reject(bin.reasons); continue; }
    const m = item.metrics, s = sampah.metrics;
    const alert = {
      at: now, mint: cand.mint, symbol: cand.symbol, pool: cand.pool,
      poolName: cand.poolName, quoteSymbol: cand.quoteSymbol,
      reasons: [
        `MC $${Math.round(cand.marketCapUsd).toLocaleString('en-US')} holder ${cand.holders}`,
        `pool dominan ${m.dominancePct.toFixed(1)}% vol24, kompetitor aktif ${m.competitors}`,
        `TVL total/MC ${m.totalTvlMcPct.toFixed(1)}%, TVL pool $${Math.round(cand.tvlUsd).toLocaleString('en-US')}`,
        `bin step ${cand.binStep}, base fee ${cand.baseFeePct}%, fee/vol ${m.feeVolumePct.toFixed(2)}%`,
        `vol1h $${Math.round(cand.volume1hUsd).toLocaleString('en-US')}, fee pace ${m.feePacePctPerDay.toFixed(1)}%/hari (${m.feePaceRatio.toFixed(2)}x rata24)`,
        `sampah lolos: bundler ${s.bundlerPct.toFixed(1)}%, dev ${s.devPct.toFixed(1)}%, bot ${s.botDegenPct.toFixed(1)}%, mint/freeze renounced`,
        `bin bersih: tunggal maks ${bin.metrics.maxSingleBinPct.toFixed(1)}%, ±${g.nearBinRadius} bin ${bin.metrics.nearBinPct.toFixed(1)}% jendela ±${g.binWindow}`,
      ],
      metrics: { marketCapUsd: cand.marketCapUsd, holders: cand.holders,
        poolAgeHours: m.poolAgeHours, tvlUsd: cand.tvlUsd,
        totalTvlUsd: m.totalTvlUsd, totalTvlMcPct: m.totalTvlMcPct,
        dominancePct: m.dominancePct, competitors: m.competitors,
        binStep: cand.binStep, baseFeePct: cand.baseFeePct,
        feeVolumePct: m.feeVolumePct, volume1hUsd: cand.volume1hUsd,
        volume24hUsd: cand.volume24hUsd, fees1hUsd: cand.fees1hUsd,
        feePacePctPerDay: m.feePacePctPerDay, feePaceRatio: m.feePaceRatio,
        bundlerPct: s.bundlerPct, devPct: s.devPct, botDegenPct: s.botDegenPct,
        maxSingleBinPct: bin.metrics.maxSingleBinPct,
        nearBinPct: bin.metrics.nearBinPct, binWindowUsd: bin.metrics.windowUsd },
    };
    pa.alerts.push(alert);
    if (pa.alerts.length > g.maxStoredAlerts) {
      pa.alerts.splice(0, pa.alerts.length - g.maxStoredAlerts);
    }
    pa.alertedAt[key] = now;
    c.alerts += 1; alertsNow += 1;
    log(`POOL ALERT $${alert.symbol} pool=${alert.pool} feePace=${m.feePacePctPerDay.toFixed(1)}%/hari dominansi=${m.dominancePct.toFixed(1)}% bin±${g.nearBinRadius}=${bin.metrics.nearBinPct.toFixed(1)}%`);
  }
  pa.feed.status = `siklus pool selesai: ${rows.length} pool, ${byMint.size} token, lolos gate pool ${passed.length}, alert pool total ${c.alerts}`;
  pa.feed.lastError = null;
  return { alertsNow, passed: passed.length };
}
