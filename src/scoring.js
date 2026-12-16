import { CONFIG } from './config.js';
// Evaluasi pullback persis aturan utama backtest mid-cap kita.
// Candle GMGN 15m tertutup saja; support swing low >=2x/12j tol3%
// gap>=2 candle + pantulan >=8%; trigger hijau low<=support+3%
// close support-3%..+5%; pullback close 25-60% bawah high 96 candle.
export function findSupport(candles, i, cfg = CONFIG) {
  const win = [];
  for (let j = Math.max(2, i - cfg.supportWindowCandles); j < i - 1; j++) {
    if (candles[j].low <= Math.min(...candles.slice(j - 2, j + 3).map(c => c.low))) win.push(j);
  }
  let best = null;
  for (const j0 of win) {
    const lvl = candles[j0].low; const touches = [];
    for (const j of win) {
      if (Math.abs(candles[j].low / lvl - 1) <= cfg.supportTolerancePct / 100
        && (!touches.length || j - touches[touches.length - 1] >= 2)) touches.push(j);
    }
    if (touches.length >= 2
      && Math.max(...candles.slice(touches[0], i).map(c => c.high)) >= lvl * (1 + cfg.supportBouncePct / 100)
      && (!best || touches.length > best.touches)) best = { level: lvl, touches: touches.length };
  }
  return best;
}
export function evaluatePullback(c, candles, cfg = CONFIG) {
  const reasons = [];
  if (!(c.mcUsd >= cfg.mcMinUsd && c.mcUsd <= cfg.mcMaxUsd)) reasons.push('mc_di_luar_100_500k');
  if (!(c.ageHours >= cfg.minAgeHours)) reasons.push('umur_di_bawah_24jam');
  if (!c.migrated) reasons.push('belum_migrasi');
  if (!(c.liquidityUsd >= cfg.minLiquidityUsd)) reasons.push('likuiditas_kurang');
  if (!(c.volume24Usd >= cfg.minVolume24Usd)) reasons.push('volume24_kurang');
  const s = c.security || {};
  if (s.renouncedMint !== true) reasons.push('mint_belum_renounced');
  if (s.renouncedFreeze !== true) reasons.push('freeze_belum_renounced');
  if (s.washTrading !== false) reasons.push('wash_trading_atau_tidak_terukur');
  if (s.honeypot === true) reasons.push('honeypot');
  const gate = (v, max, name) => { if (!(v != null && v <= max)) reasons.push(name); };
  gate(s.top10Pct, cfg.maxTop10Pct, 'top10_tinggi_atau_tidak_terukur');
  gate(s.devPct, cfg.maxDevPct, 'dev_tinggi_atau_tidak_terukur');
  gate(s.bundlerPct, cfg.maxBundlerPct, 'bundler_tinggi_atau_tidak_terukur');
  gate(s.insiderPct, cfg.maxInsiderPct, 'insider_tinggi_atau_tidak_terukur');
  let depthPct = null; let support = null;
  if (!candles || candles.length < 97) reasons.push('kline_kurang');
  else {
    const i = candles.length - 1; const cur = candles[i];
    const high24 = Math.max(...candles.slice(i - 96, i).map(x => x.high));
    depthPct = high24 > 0 ? (1 - cur.close / high24) * 100 : null;
    if (!(depthPct >= cfg.pullbackMinPct && depthPct <= cfg.pullbackMaxPct)) reasons.push('pullback_di_luar_25_60');
    support = findSupport(candles, i, cfg);
    if (!support) reasons.push('support_tidak_ada');
    else if (!(cur.close > cur.open && cur.low <= support.level * 1.03
      && cur.close >= support.level * 0.97 && cur.close <= support.level * 1.05)) reasons.push('trigger_support_tidak_kena');
  }
  return { pass: reasons.length === 0, reasons, depthPct, support };
}
