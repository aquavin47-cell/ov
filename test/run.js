import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG } from '../src/config.js';
import { evaluateSignal, findSupport, median } from '../src/play.js';
import { parseRankRow, prefilter, parseKline } from '../src/gmgn.js';
import { freshState, normalizeState, openPosition, exitDecision, finalizePosition, stats } from '../src/paper.js';
import { summaryText } from '../src/miniapp.js';
import { demoCandles, runDemo, isMainModule } from '../src/index.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`PASS ${name}`); };
const cfg = CONFIG;

ok('config semua angka play persis backtest', () => {
  assert.equal(cfg.play.minAgeHours, 24);
  assert.equal(cfg.play.minMarketCapUsd, 100000);
  assert.equal(cfg.play.maxMarketCapUsd, 500000);
  assert.equal(cfg.play.minPullbackPct, 25);
  assert.equal(cfg.play.maxPullbackPct, 60);
  assert.equal(cfg.play.relvolMin, 0.5);
  assert.equal(cfg.play.relvolMax, 2.0);
  assert.equal(cfg.exit.takeProfitPct, 30);
  assert.equal(cfg.exit.stopLossPct, -15);
  assert.equal(cfg.exit.timeStopHours, 24);
  assert.equal(cfg.trade.maxOpenPositions, 3);
  assert.equal(cfg.ops.miniappPort, 8795);
});

const demo = demoCandles(cfg);
const evalDemo = (mutate) => {
  const candles = demo.candles.map(c => ({ ...c }));
  if (mutate) mutate(candles);
  return evaluateSignal(candles, { createdAt: demo.createdAt, mcScale: demo.mcScale, now: demo.now }, cfg);
};

ok('play lolos definisi persis + shadow expanding terukur', () => {
  const r = evalDemo();
  assert.equal(r.ok, true, r.reasons.join(','));
  assert.ok(r.metrics.pullbackPct >= 25 && r.metrics.pullbackPct <= 60);
  assert.ok(r.metrics.support.touches >= 2);
  assert.equal(r.metrics.relvol, 1);
  assert.notEqual(r.metrics.expanding2h, null);
});

ok('relvol sepi dan spike ditolak', () => {
  assert.ok(evalDemo(c => { c[120].v = 100; }).reasons.includes('relvol_<0,5_sepi'));
  assert.ok(evalDemo(c => { c[120].v = 5000; }).reasons.includes('relvol_>2,0_spike'));
});

ok('trigger tidak hijau / tidak di support ditolak', () => {
  assert.ok(evalDemo(c => { c[120].o = 61; }).reasons.includes('trigger_tidak_hijau'));
  assert.ok(evalDemo(c => { c[120].l = 59.9; c[120].c = 62; c[120].o = 60; }).reasons.includes('trigger_tidak_di_support'));
});

ok('pullback di luar band, MC luar, umur muda, vol24 kecil ditolak', () => {
  const shallow = evalDemo(c => { c[30].h = 70; });
  assert.ok(shallow.reasons.includes('pullback_di_luar_25_60%'), shallow.reasons.join(','));
  const young = evaluateSignal(demo.candles, { createdAt: demo.candles[120].t - 3600_000, mcScale: demo.mcScale, now: demo.now }, cfg);
  assert.ok(young.reasons.includes('umur_<24jam'));
  const mc = evaluateSignal(demo.candles, { createdAt: demo.createdAt, mcScale: 100, now: demo.now }, cfg);
  assert.ok(mc.reasons.includes('mc_di_luar_100_500k'));
  assert.ok(evalDemo(c => { for (let j = 25; j <= 120; j++) c[j].v = 10; c[120].v = 10; }).reasons.includes('vol24_<$25k'));
});

ok('support butuh >=2 sentuhan dan pantulan', () => {
  const one = evalDemo(c => { c[100].l = 72; c[100].o = 75; c[100].c = 76; });
  assert.ok(one.reasons.includes('support_tidak_ada'), one.reasons.join(','));
  assert.equal(findSupport(demo.candles, 120, cfg).level, 58);
});

ok('entry terlambat ditolak', () => {
  const r = evaluateSignal(demo.candles, { createdAt: demo.createdAt, mcScale: demo.mcScale, now: demo.candles[121].t + 6 * 60_000 }, cfg);
  assert.ok(r.reasons.includes('entry_terlambat'), r.reasons.join(','));
});

ok('median dan kline parse isi slot hilang', () => {
  assert.equal(median([1, 3, 2]), 2);
  const candleMs = cfg.play.candleMinutes * 60_000;
  const payload = { data: { list: [
    { time: 1700000000000, open: 1, high: 2, low: 0.5, close: 1.5, amount: 100 },
    { time: 1700000000000 + 2 * candleMs, open: 1.5, high: 2, low: 1, close: 1.8, amount: 200 },
  ] } };
  const candles = parseKline(payload, cfg);
  assert.equal(candles.length, 3);
  assert.equal(candles[1].filled, true);
  assert.equal(candles[1].v, 0);
  assert.equal(candles[1].c, 1.5);
});

ok('rank parse + prefilter umur/MC', () => {
  const now = Date.now();
  const row = { address: 'Mint111', symbol: 'ABC', market_cap: 300000, price: 0.001, liquidity: 50000, volume: 80000, creation_timestamp: (now - 48 * 3600_000) / 1000 };
  const c = parseRankRow(row);
  assert.equal(c.mcScale, 300000000);
  assert.equal(prefilter(c, now, cfg), true);
  assert.equal(prefilter({ ...c, createdAt: now - 3600_000 }, now, cfg), false);
  assert.equal(prefilter({ ...c, marketCapUsd: 900000 }, now, cfg), false);
});

ok('paper TP/SL/time-stop dan biaya 1%', () => {
  const state = freshState(cfg);
  const pos = openPosition(state, {
    candidate: { mint: 'M1', symbol: 'ABC' }, metrics: { expanding2h: true },
    entryQuote: { tokenAmount: 1, tokenAmountRaw: '1000000', impliedSolPerToken: 0.05, priceImpactPct: 0, decimals: 6 },
    now: 1000,
  }, cfg);
  assert.equal(exitDecision(pos, 0.84, 2000, cfg), 'stop_loss');
  assert.equal(exitDecision(pos, 1.31, 2000, cfg), 'take_profit');
  assert.equal(exitDecision(pos, 1.0, 1000 + 24 * 3600_000, cfg), 'time_stop');
  const rec = finalizePosition(state, pos, 0.065, 'take_profit', 3000, cfg, { priceImpactPct: 0 });
  assert.ok(Math.abs(rec.netPct - 29) < 0.01, rec.netPct); // +30% - biaya 1%
  const s = stats(state);
  assert.equal(s.shadowExpanding.ya.closed, 1);
  assert.equal(s.exitReasons.take_profit, 1);
});

ok('state versi lama dibuang bersih', () => {
  const s = normalizeState({ version: 'lama', balanceSol: 99, closed: [{ mint: 'x' }] }, cfg);
  assert.equal(s.balanceSol, cfg.paper.capitalSol);
  assert.equal(s.closed.length, 0);
});

ok('demo lolos dan keterangan lengkap', () => {
  const { result, closed, state } = runDemo(cfg);
  assert.equal(result.ok, true);
  assert.equal(closed.exitReason, 'take_profit');
  const text = summaryText(state, cfg);
  for (const needle of ['Denominator', 'Tolak terbanyak', 'Shadow expanding2j', 'BELUM SIAP LIVE', 'bukan edge terbukti']) {
    assert.ok(text.includes(needle), needle);
  }
});

ok('deteksi main tahan pm2', () => {
  assert.equal(isMainModule({ pm_id: '21' }, ['node', '/usr/lib/node_modules/pm2/lib/ProcessContainerFork.js']), true);
  assert.equal(isMainModule({}, ['node', '/tidak/ada.js']), false);
});

ok('tidak ada jalur live di src', () => {
  const files = readdirSync(new URL('../src', import.meta.url)).filter(f => f.endsWith('.js'));
  const all = files.map(f => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const bad of ['sendTransaction', 'Keypair', 'signTransaction', 'VersionedTransaction', 'privateKeySolana']) {
    assert.ok(!all.includes(bad), bad);
  }
});

console.log(`${n} check PASS`);
