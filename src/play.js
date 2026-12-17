// Play Obicle uptrend kuat + saring sampah — definisi persis backtest
// 17-18 Des 2026 (obicle_uptrend_tp_bertingkat_20261218.py, varian
// TP +30% tunggal) ditambah gerbang sampah GMGN [User] yang di
// backtest tidak teruji (field historisnya tidak ada).
// [Obicle] trending umur>1jam MC>$150K, entry dekat EMA + StochRSI
// bottoming, exit RSI puncak. EMA 25/50 + 100/200 dan StochRSI
// default 14,14,3,3 dari user/PDF. Ambang uptrend kuat/dekat EMA/
// bottoming/vol24/cooldown [Kita], sama seperti backtest.
// Backtest definisi ini NEGATIF: expectancy -0,79%/trade (n=317),
// train -1,43%, test +0,18%. Paper ini mengukur, bukan membuktikan.
// Candle 15m terurut [{t,o,h,l,c,v}] t=ms awal candle, v=volume USD.
// Sinyal = candle tertutup terakhir; entry = open candle berikutnya.

export function emaSeries(closes, period) {
  const k = 2 / (period + 1);
  const out = [closes[0]];
  for (let i = 1; i < closes.length; i++) out.push(out[i - 1] + k * (closes[i] - out[i - 1]));
  return out;
}
// RSI persis port backtest (rata-rata gain/loss awal lalu Wilder).
export function rsiSeries(closes, period = 14) {
  const n = closes.length, out = new Array(n).fill(50);
  let gain = 0, loss = 0;
  for (let i = 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    const g = Math.max(d, 0), lo = Math.max(-d, 0);
    if (i <= period) { gain += g / period; loss += lo / period; }
    else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + lo) / period;
    }
    out[i] = loss > 0 ? 100 - 100 / (1 + gain / loss) : 100;
  }
  return out;
}
export function stochRsi(closes, cfg) {
  const p = cfg.play;
  const rsi = rsiSeries(closes, p.stochRsiPeriod);
  const n = closes.length, raw = new Array(n).fill(null);
  for (let i = p.stochPeriod - 1; i < n; i++) {
    const w = rsi.slice(i - p.stochPeriod + 1, i + 1);
    const lo = Math.min(...w), hi = Math.max(...w);
    raw[i] = hi > lo ? 100 * (rsi[i] - lo) / (hi - lo) : 50;
  }
  const sma = (src, period) => src.map((_, i) => {
    if (i < period - 1) return null;
    const w = src.slice(i - period + 1, i + 1);
    return w.some(x => x == null) ? null : w.reduce((a, b) => a + b, 0) / period;
  });
  const k = sma(raw, p.stochK);
  return { rsi, k, d: sma(k, p.stochD) };
}
export function indicators(candles, cfg) {
  const closes = candles.map(x => x.c);
  const p = cfg.play;
  return {
    closes,
    ema1Short: emaSeries(closes, p.ema1Short),
    ema1Long: emaSeries(closes, p.ema1Long),
    ema2Short: emaSeries(closes, p.ema2Short),
    ema2Long: emaSeries(closes, p.ema2Long),
    stoch: stochRsi(closes, cfg),
  };
}
// Indeks candle tertutup terakhir; -1 bila tidak ada.
export function lastClosedIndex(candles, cfg, now) {
  const candleMs = cfg.play.candleMinutes * 60_000;
  for (let j = candles.length - 1; j >= 0; j--) {
    if (candles[j].t + candleMs <= now) return j;
  }
  return -1;
}
// Exit RSI puncak [Obicle/Kita]: StochRSI K candle tertutup terakhir
// cross-down D sesudah K sebelumnya >= ambang puncak. Sama seperti
// backtest (exit di open candle berikutnya).
export function rsiPeakExit(candles, cfg, now = Date.now()) {
  const i = lastClosedIndex(candles, cfg, now);
  if (i < 1) return { peak: false, index: i, k: null, d: null, prevK: null };
  const { k, d } = stochRsi(candles.map(x => x.c), cfg);
  const peak = k[i] != null && d[i] != null && k[i - 1] != null
    && k[i - 1] >= cfg.exit.rsiPeakMin && k[i] < d[i];
  return { peak, index: i, k: k[i], d: d[i], prevK: k[i - 1], candleAt: candles[i].t };
}
// Saring sampah [User]: dev/bundler/top10/holders dari token/info,
// keamanan dari token/security. Tidak terukur = tolak dengan alasan
// eksplisit, tidak pernah dianggap 0/bersih.
export function evaluateSampah(info, security, cfg) {
  const s = cfg.sampah, reasons = [], metrics = {};
  const check = (value, max, name) => {
    metrics[name] = value ?? null;
    if (value == null || !Number.isFinite(Number(value))) reasons.push(`${name}_tidak_terukur`);
    else if (Number(value) > max) reasons.push(`${name}_>${max}%`);
  };
  check(info?.devPct, s.maxDevPct, 'dev');
  check(info?.bundlerPct, s.maxBundlerPct, 'bundler');
  // top10: info menang, security cadangan bila info kosong.
  check(info?.top10Pct ?? security?.top10Pct, s.maxTop10Pct, 'top10');
  metrics.holders = info?.holderCount ?? null;
  if (metrics.holders == null || !Number.isFinite(Number(metrics.holders))) reasons.push('holders_tidak_terukur');
  else if (Number(metrics.holders) < s.minHolders) reasons.push(`holders_<${s.minHolders}`);
  metrics.globalFeeSol = info?.totalFeeSol ?? null;
  metrics.sniperPct = info?.sniperPct ?? null;
  metrics.insiderPct = info?.insiderPct ?? null;
  const flag = (v) => v === 1 || v === true || v === '1';
  if (!security) reasons.push('security_tidak_terukur');
  else {
    if (flag(security.honeypot)) reasons.push('honeypot');
    if (flag(security.canNotSell)) reasons.push('can_not_sell');
    if (flag(security.blacklist)) reasons.push('blacklist');
    metrics.renouncedMint = security.renouncedMint ?? null;
    metrics.renouncedFreeze = security.renouncedFreeze ?? null;
    if (s.requireRenouncedMint && !(security.renouncedMint === 1 || security.renouncedMint === true)) {
      reasons.push(security.renouncedMint == null ? 'renounced_mint_tidak_terukur' : 'mint_belum_renounced');
    }
    if (s.requireRenouncedFreeze && !(security.renouncedFreeze === 1 || security.renouncedFreeze === true)) {
      reasons.push(security.renouncedFreeze == null ? 'renounced_freeze_tidak_terukur' : 'freeze_belum_renounced');
    }
  }
  // Tidak ada field eksplisitnya di respons GMGN yang dibaca bot.
  metrics.unverified = 'tidak_terukur';
  metrics.terindeks = 'tidak_terukur';
  return { ok: reasons.length === 0, reasons, metrics };
}
// meta: {createdAt ms|null, mcScale (MC per harga), now ms,
//        sampahMetrics dari evaluateSampah}
// mcScale dari rank GMGN: market_cap / price saat rank diambil.
export function evaluateSignal(candles, meta, cfg) {
  const p = cfg.play, now = meta.now;
  const candleMs = p.candleMinutes * 60_000;
  const reasons = [], metrics = { ...(meta.sampahMetrics || {}) };
  const i = lastClosedIndex(candles, cfg, now);
  if (i < 0) return { ok: false, reasons: ['candle_sinyal_tidak_ada'], metrics, signalIndex: i };
  const sig = candles[i], entryCandle = candles[i + 1] || null;
  metrics.signalCandleAt = sig.t;
  metrics.entryDelayMin = (now - (sig.t + candleMs)) / 60_000;
  // Data basi: candle entry sendiri sudah tertutup. Bukan sinyal slot
  // berjalan, tidak masuk denominator; dicoba lagi saat data menyusul.
  if (metrics.entryDelayMin >= p.candleMinutes) {
    return { ok: false, reasons: ['candle_sinyal_tidak_ada'], metrics, signalIndex: i };
  }
  const ageHours = meta.createdAt == null ? null : (sig.t - meta.createdAt) / 3_600_000;
  metrics.ageHours = ageHours;
  if (ageHours == null) reasons.push('umur_tidak_terukur');
  else if (!(ageHours > p.minAgeHours)) reasons.push(`umur_<=${p.minAgeHours}jam`);
  const mcSignal = meta.mcScale > 0 ? sig.c * meta.mcScale : null;
  metrics.mcSignalUsd = mcSignal;
  if (mcSignal == null) reasons.push('mc_tidak_terukur');
  else if (!(mcSignal > p.minMarketCapUsd)) reasons.push('mc_<=$150k');
  if (i < p.historyCandles) {
    reasons.push('candle_kurang_warmup');
  } else {
    const ind = indicators(candles, cfg);
    const e25 = ind.ema1Short, e50 = ind.ema1Long, e100 = ind.ema2Short, e200 = ind.ema2Long;
    const closes = ind.closes, highs = candles.map(x => x.h);
    const vol24 = candles.slice(i - 95, i + 1).reduce((a, x) => a + (x.v || 0), 0);
    metrics.volume24hUsd = vol24;
    if (vol24 < p.minVolume24hUsd) reasons.push('vol24_<$25k');
    metrics.ema25 = e25[i]; metrics.ema50 = e50[i];
    metrics.ema100 = e100[i]; metrics.ema200 = e200[i];
    metrics.nearEma25Pct = e25[i] > 0 ? (sig.c / e25[i] - 1) * 100 : null;
    // Uptrend kuat [Kita] kriteria 1-5, sama seperti backtest.
    if (!(e25[i] > e50[i] && e100[i] > e200[i])) reasons.push('alignment_ema_gagal');
    metrics.slopeEma25Pct = e25[i - p.slopeCandles] > 0
      ? (e25[i] / e25[i - p.slopeCandles] - 1) * 100 : null;
    if (metrics.slopeEma25Pct == null || metrics.slopeEma25Pct < p.minSlopeEma25Pct) {
      reasons.push('slope_ema25_4j_<3%');
    }
    metrics.return24hPct = closes[i - 96] > 0 ? (sig.c / closes[i - 96] - 1) * 100 : null;
    if (metrics.return24hPct == null || metrics.return24hPct < p.minReturn24hPct) {
      reasons.push('return24j_<25%');
    }
    const high24 = Math.max(...highs.slice(i - 95, i + 1));
    const high24Prev = Math.max(...highs.slice(i - 191, i - 95));
    metrics.high24 = high24; metrics.high24Prev = high24Prev;
    if (!(high24 > high24Prev)) reasons.push('bukan_higher_high');
    metrics.drawdownFromHigh24Pct = high24 > 0 ? (1 - sig.c / high24) * 100 : null;
    if (metrics.drawdownFromHigh24Pct == null
      || metrics.drawdownFromHigh24Pct > p.maxDrawdownFromHigh24Pct) {
      reasons.push('drawdown_dari_puncak24_>30%');
    }
    if (metrics.nearEma25Pct == null || Math.abs(metrics.nearEma25Pct) > p.nearEmaPct) {
      reasons.push('harga_tidak_dekat_ema25');
    }
    const { k, d } = ind.stoch;
    metrics.stochK = k[i]; metrics.stochD = d[i];
    metrics.stochKPrev = k[i - 1]; metrics.stochDPrev = d[i - 1];
    const bottoming = k[i] != null && d[i] != null && k[i - 1] != null && d[i - 1] != null
      && k[i - 1] <= d[i - 1] && k[i] > d[i]
      && k[i] < p.stochBottomingKMax
      && Math.min(k[i], k[i - 1]) < p.stochBottomMax;
    metrics.stochBottoming = bottoming;
    if (!bottoming) reasons.push('stoch_rsi_tidak_bottoming');
  }
  if (!entryCandle || entryCandle.t !== sig.t + candleMs) reasons.push('candle_entry_tidak_ada');
  else {
    metrics.entryOpen = entryCandle.o;
    const mcEntry = meta.mcScale > 0 ? entryCandle.o * meta.mcScale : null;
    metrics.mcEntryUsd = mcEntry;
    if (mcEntry == null) reasons.push('mc_entry_tidak_terukur');
    else if (!(mcEntry > p.minMarketCapUsd)) reasons.push('mc_entry_<=$150k');
    if (metrics.entryDelayMin > cfg.discovery.maxEntryDelayMin) reasons.push('entry_terlambat');
  }
  return { ok: reasons.length === 0, reasons, metrics, signalIndex: i };
}
export function signalReason(metrics, cfg) {
  const f = (n, d = 0) => n == null || !Number.isFinite(Number(n)) ? 'tidak terukur' : Number(n).toFixed(d);
  return `MC sinyal $${f(metrics.mcSignalUsd)} · umur ${f(metrics.ageHours, 1)} jam`
    + ` · dev ${f(metrics.dev, 1)}% bundler ${f(metrics.bundler, 1)}% top10 ${f(metrics.top10, 1)}% holders ${f(metrics.holders)}`
    + ` · global fee ${f(metrics.globalFeeSol, 1)} SOL (label)`
    + ` · return24j ${f(metrics.return24hPct, 1)}% slope EMA25 ${f(metrics.slopeEma25Pct, 2)}%`
    + ` · jarak EMA25 ${f(metrics.nearEma25Pct, 2)}% · StochRSI K ${f(metrics.stochK, 1)} D ${f(metrics.stochD, 1)}`
    + ` · vol24 $${f(metrics.volume24hUsd)} · unverified/terindeks tidak terukur`;
}
