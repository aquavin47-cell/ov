// Play pullback volume moderat — definisi persis backtest 17 Des 2026
// (play_baru_pullback_volmoderat_expanding.py, varian relvol saja;
// expanding 2 jam label shadow, bukan gerbang).
// Candle 15m terurut [{t,o,h,l,c,v}] t=ms awal candle, v=volume USD.
// Sinyal = candle tertutup terakhir; entry = open candle berikutnya.
export function median(vals) {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
// Port persis find_support backtest: swing low l[j]<=min(l[j-2..j+2]),
// kandidat j di [i-48, i-1), level dikelompokkan tol 3%, sentuhan
// terpisah >=2 candle, >=2 sentuhan, pantulan max high sejak sentuhan
// pertama s.d. sebelum sinyal >= level*1,08. Terbaik = sentuhan terbanyak.
export function findSupport(candles, i, cfg) {
  const p = cfg.play;
  const l = candles.map(x => x.l), h = candles.map(x => x.h);
  const swing = [];
  for (let j = 2; j < candles.length - 2; j++) {
    if (l[j] <= Math.min(l[j - 2], l[j - 1], l[j], l[j + 1], l[j + 2])) swing.push(j);
  }
  const cand = swing.filter(j => j >= i - p.supportWindowCandles && j < i - 1);
  let best = null;
  for (const j0 of cand) {
    const lvl = l[j0];
    if (!(lvl > 0)) continue;
    const touches = [];
    for (const j of cand) {
      if (Math.abs(l[j] / lvl - 1) <= p.supportTolerancePct / 100
        && (!touches.length || j - touches[touches.length - 1] >= p.supportTouchGapCandles)) touches.push(j);
    }
    if (touches.length >= p.supportMinTouches
      && Math.max(...h.slice(touches[0], i)) >= lvl * (1 + p.supportBouncePct / 100)) {
      if (!best || touches.length > best.touches) best = { level: lvl, touches: touches.length };
    }
  }
  return best;
}
// meta: {createdAt ms|null, mcScale (MC per harga), now ms}
// mcScale dari rank GMGN: market_cap / price saat rank diambil, sama
// seperti backtest scale=fdv/harga terakhir (supply dianggap konstan).
export function evaluateSignal(candles, meta, cfg) {
  const p = cfg.play, now = meta.now;
  const candleMs = p.candleMinutes * 60_000;
  const reasons = [];
  const metrics = {};
  // Indeks candle sinyal: tertutup terakhir (t+15m <= now).
  let i = -1;
  for (let j = candles.length - 1; j >= 0; j--) {
    if (candles[j].t + candleMs <= now) { i = j; break; }
  }
  if (i < 0) return { ok: false, reasons: ['candle_sinyal_tidak_ada'], metrics, signalIndex: i };
  const sig = candles[i], entryCandle = candles[i + 1] || null;
  metrics.signalCandleAt = sig.t;
  metrics.entryDelayMin = (now - (sig.t + candleMs)) / 60_000;
  // Data basi: candle entry sendiri sudah tertutup. Ini bukan sinyal
  // slot berjalan dan tidak boleh masuk denominator sebagai
  // entry_terlambat; pemanggil mencobanya lagi saat data menyusul.
  if (metrics.entryDelayMin >= p.candleMinutes) {
    return { ok: false, reasons: ['candle_sinyal_tidak_ada'], metrics, signalIndex: i };
  }
  if (i < p.historyCandles) reasons.push('candle_kurang_24jam');
  const ageHours = meta.createdAt == null ? null : (sig.t - meta.createdAt) / 3_600_000;
  metrics.ageHours = ageHours;
  if (ageHours == null) reasons.push('umur_tidak_terukur');
  else if (ageHours < p.minAgeHours) reasons.push('umur_<24jam');
  const mcSignal = meta.mcScale > 0 ? sig.c * meta.mcScale : null;
  metrics.mcSignalUsd = mcSignal;
  if (mcSignal == null) reasons.push('mc_tidak_terukur');
  else if (mcSignal < p.minMarketCapUsd || mcSignal > p.maxMarketCapUsd) reasons.push('mc_di_luar_100_500k');
  if (i >= p.historyCandles) {
    const prev = candles.slice(i - p.historyCandles, i);
    const high24 = Math.max(...prev.map(x => x.h));
    const depthPct = high24 > 0 ? (1 - sig.c / high24) * 100 : null;
    metrics.high24 = high24; metrics.pullbackPct = depthPct;
    if (depthPct == null) reasons.push('pullback_tidak_terukur');
    else if (depthPct < p.minPullbackPct || depthPct > p.maxPullbackPct) reasons.push('pullback_di_luar_25_60%');
    const vol24 = candles.slice(i - p.historyCandles + 1, i + 1).reduce((a, x) => a + (x.v || 0), 0);
    metrics.volume24hUsd = vol24;
    if (vol24 < p.minVolume24hUsd) reasons.push('vol24_<$25k');
    const sup = findSupport(candles, i, cfg);
    metrics.support = sup;
    if (!sup) reasons.push('support_tidak_ada');
    else {
      const green = sig.c > sig.o;
      const atSupport = sig.l <= sup.level * (1 + p.triggerLowTolerancePct / 100)
        && sig.c >= sup.level * (1 + p.triggerCloseMinPct / 100)
        && sig.c <= sup.level * (1 + p.triggerCloseMaxPct / 100);
      metrics.triggerGreen = green; metrics.triggerAtSupport = atSupport;
      if (!green) reasons.push('trigger_tidak_hijau');
      if (!atSupport) reasons.push('trigger_tidak_di_support');
    }
    const med = median(prev.map(x => x.v || 0));
    const relvol = med > 0 ? (sig.v || 0) / med : null;
    metrics.medianVolume = med; metrics.relvol = relvol;
    if (relvol == null) reasons.push('relvol_tidak_terukur');
    else if (relvol < p.relvolMin) reasons.push('relvol_<0,5_sepi');
    else if (relvol > p.relvolMax) reasons.push('relvol_>2,0_spike');
    // Shadow expanding 2 jam: 8 candle s.d. sinyal vs 8 sebelumnya.
    const vol2h = candles.slice(i - 7, i + 1).reduce((a, x) => a + (x.v || 0), 0);
    const vol2hPrev = candles.slice(i - 15, i - 7).reduce((a, x) => a + (x.v || 0), 0);
    metrics.expanding2hRatio = vol2hPrev > 0 ? vol2h / vol2hPrev : null;
    metrics.expanding2h = metrics.expanding2hRatio == null ? null
      : metrics.expanding2hRatio >= cfg.shadow.expanding2hMinRatio;
  }
  if (!entryCandle || entryCandle.t !== sig.t + candleMs) reasons.push('candle_entry_tidak_ada');
  else {
    metrics.entryOpen = entryCandle.o;
    const mcEntry = meta.mcScale > 0 ? entryCandle.o * meta.mcScale : null;
    metrics.mcEntryUsd = mcEntry;
    if (mcEntry == null) reasons.push('mc_entry_tidak_terukur');
    else if (mcEntry < p.minMarketCapUsd || mcEntry > p.maxMarketCapUsd) reasons.push('mc_entry_di_luar_100_500k');
    if (metrics.entryDelayMin > cfg.discovery.maxEntryDelayMin) reasons.push('entry_terlambat');
  }
  return { ok: reasons.length === 0, reasons, metrics, signalIndex: i };
}
// Sinyal basis backtest = semua gerbang lolos kecuali relvol boleh
// gagal/tidak terukur. Cooldown 24 jam terpicu di titik ini, sebelum
// relvol menyaring; gagal relvol tidak dievaluasi lagi hari itu.
export function isBaseSignal(reasons) {
  return reasons.every(r => r.startsWith('relvol_'));
}
export function signalReason(metrics, cfg) {
  const f = (n, d = 0) => n == null ? '–' : Number(n).toFixed(d);
  return `pullback ${f(metrics.pullbackPct, 1)}% dari high24 · support disentuh ${metrics.support?.touches ?? '–'}x`
    + ` · relvol ${f(metrics.relvol, 2)}x median · vol24 $${f(metrics.volume24hUsd)}`
    + ` · MC sinyal $${f(metrics.mcSignalUsd)} · umur ${f(metrics.ageHours, 1)} jam`
    + ` · expanding2j ${metrics.expanding2h == null ? 'tidak terukur' : metrics.expanding2h ? 'ya' : 'tidak'} (shadow)`;
}
