import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG } from '../src/config.js';
import { evaluateSignal, findSupport, isBaseSignal, median } from '../src/play.js';
import { parseRankRow, prefilter, parseKline, fetchKline, _resetGmgnForTest } from '../src/gmgn.js';
import { freshState, normalizeState, openPosition, exitDecision, finalizePosition, stats } from '../src/paper.js';
import { summaryText } from '../src/miniapp.js';
import { demoCandles, runDemo, isMainModule, runCycle, resetRuntime } from '../src/index.js';
import { validateConfig } from '../src/config.js';
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';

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
  // Tanpa field volume: fallback amount(token) x close = USD.
  assert.equal(candles[0].v, 150);
  // Dokumentasi resmi GMGN: volume=USD, amount=token. Contoh docs
  // harga $0,0002: volume 1214, amount 5379110 -> v harus 1214.
  const doc = parseKline({ data: { list: [
    { time: 1700000000000, open: '0.0002', high: '0.0002', low: '0.0002', close: '0.0002', volume: '1214', amount: '5379110' },
  ] } }, cfg);
  assert.equal(doc[0].v, 1214);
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
  const old = normalizeState({ version: 'pullback-volmoderat-2', balanceSol: 99, closed: [{ mint: 'x', netPct: 1, pnlSol: 0.01 }] }, cfg);
  assert.equal(old.version, 'pullback-volmoderat-3');
  assert.equal(old.balanceSol, cfg.paper.capitalSol);
  assert.equal(old.closed.length, 0);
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


// --- Siklus/jendela entry (bukti VPS: siklus 3, shortlist 25, kline 0) ---
const { privateKey } = generateKeyPairSync('ed25519');
writeFileSync('/tmp/volmoderat-test-gmgn.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }));
const testEnv = { GMGN_API_KEY: 'test', GMGN_PRIVATE_KEY_PATH: '/tmp/volmoderat-test-gmgn.pem' };
const candleMs = cfg.play.candleMinutes * 60_000;
const slot = Math.floor(Date.UTC(2026, 11, 17, 12, 15, 0) / candleMs) * candleMs;
const mkCandles = () => {
  const d = demoCandles(cfg);
  const shift = (slot - candleMs) - d.candles[120].t;
  return d.candles.map(c => ({ ...c, t: c.t + shift }));
};
const mkCands = (count) => Array.from({ length: count }, (_, k) => ({
  mint: 'Mint' + k, symbol: 'T' + k, createdAt: slot - 72 * 3600_000,
  mcScale: 5000, marketCapUsd: 300000, volume24hUsd: 80000,
}));
const rankOk = (cands) => async () => ({ candidates: cands, meta: { requests: 1, seen: 29, error: null, skipped: null } });
const entryFail = async () => ({ ok: false, stage: 'entry_quote', entry: { error: 'fake' } });

resetRuntime();
{
  const state = freshState(cfg);
  let klineCalls = 0;
  const deps = (now) => ({ now, env: testEnv, fetchRank: rankOk(mkCands(25)),
    fetchKline: async () => { klineCalls++; return { candles: mkCandles(), requests: 1 }; },
    entryWithSellProbe: entryFail });
  // 19:09-19:11 WIB: di luar jendela, kline sengaja 0 tapi status jelas
  for (let m = 0; m < 3; m++) await runCycle(state, cfg, deps(slot - 6 * 60_000 + m * 60_000));
  assert.equal(state.counters.klineChecked, 0);
  assert.equal(state.counters.shortlisted, 25);
  assert.ok(state.feed.status.includes('menunggu candle berikutnya'), state.feed.status);
  assert.equal(state.feed.nextEvalAt, slot);
  // 19:15:30 WIB: jendela entry, semua 25 shortlist dicek+dievaluasi
  await runCycle(state, cfg, deps(slot + 30_000));
  assert.equal(klineCalls, 25);
  assert.equal(state.counters.klineChecked, 25);
  assert.equal(state.counters.evaluated, 25);
  // siklus berikutnya slot sama: tidak dicek ulang
  await runCycle(state, cfg, deps(slot + 90_000));
  assert.equal(klineCalls, 25);
  assert.equal(state.counters.evaluated, 25);
  n++; console.log('PASS jendela entry: menunggu terlihat, semua shortlist dievaluasi, tanpa cek ulang');
}
resetRuntime();
{
  const state = freshState(cfg);
  let attempt = 0;
  const deps = (now) => ({ now, env: testEnv, fetchRank: rankOk(mkCands(2)),
    fetchKline: async (mint) => {
      attempt++;
      if (mint === 'Mint0' && attempt <= 1) return { candles: null, requests: 0, skipped: 'backoff', cooldownSec: 2 };
      if (mint === 'Mint1' && attempt <= 2) return { candles: mkCandles().slice(0, 121), requests: 1 };
      return { candles: mkCandles(), requests: 1 };
    },
    entryWithSellProbe: entryFail });
  await runCycle(state, cfg, deps(slot + 30_000));
  // backoff: request tidak dibuat, tidak dihitung dicek/gagal, batch
  // berhenti (sisa pasti dilewati juga). Siklus berikutnya dalam
  // jendela keduanya dicoba lagi dan dievaluasi.
  assert.equal(state.counters.klineChecked, 0);
  assert.equal(state.counters.klineFailed, 0);
  assert.equal(state.counters.klineSkipped, 1);
  assert.equal(state.counters.evaluated, 0);
  await runCycle(state, cfg, deps(slot + 90_000));
  assert.equal(state.counters.evaluated, 2);
  n++; console.log('PASS kline gagal/data terlambat dicoba lagi, denominator jujur');
}
resetRuntime();
{
  // Bukti VPS 19:16: shortlist 29, kline dicek 2, gagal 28,
  // error terakhir tertimpa "(backoff)". Dilewati cooldown bukan
  // gagal per token, batch berhenti, error akar tidak tertimpa.
  const state = freshState(cfg);
  state.feed.lastError = 'HTTP 429 GMGN /v1/market/token_kline RATE_LIMIT_EXCEEDED';
  let calls = 0;
  await runCycle(state, cfg, { now: slot + 30_000, env: testEnv,
    fetchRank: rankOk(mkCands(29)),
    fetchKline: async () => { calls++; return { candles: null, requests: 0, skipped: 'backoff', cooldownSec: 2 }; },
    entryWithSellProbe: entryFail });
  assert.equal(calls, 1);
  assert.equal(state.counters.klineFailed, 0);
  assert.equal(state.counters.klineSkipped, 1);
  assert.equal(state.counters.evaluated, 0);
  assert.ok(state.feed.lastError.includes('429'), state.feed.lastError);
  n++; console.log('PASS backoff: batch berhenti, bukan gagal 28, error akar utuh');
}
{
  // Cooldown basis persis backtest: semua gerbang kecuali relvol
  // lolos -> cooldown 24 jam walau relvol gagal; candle berikutnya
  // yang relvol-nya masuk band TIDAK dievaluasi. Sinyal i+95 masih
  // terblokir, i+96 (tutup candle sinyal +24 jam) baru boleh.
  assert.equal(isBaseSignal([]), true);
  assert.equal(isBaseSignal(['relvol_<0,5_sepi']), true);
  assert.equal(isBaseSignal(['relvol_tidak_terukur']), true);
  assert.equal(isBaseSignal(['relvol_>2,0_spike', 'trigger_tidak_hijau']), false);
  const candlesAt = (entrySlot, mutate) => {
    const d = demoCandles(cfg);
    const shift = (entrySlot - candleMs) - d.candles[120].t;
    const candles = d.candles.map(c => ({ ...c, t: c.t + shift }));
    if (mutate) mutate(candles);
    return candles;
  };
  resetRuntime();
  const state = freshState(cfg);
  let calls = 0, first = true;
  const deps = (now) => ({ now, env: testEnv, fetchRank: rankOk(mkCands(1)),
    fetchKline: async () => {
      calls++;
      const entrySlot = Math.floor(now / candleMs) * candleMs;
      const candles = candlesAt(entrySlot, first ? (c) => { c[120].v = 100; } : null);
      first = false;
      return { candles, requests: 1 };
    },
    entryWithSellProbe: entryFail });
  await runCycle(state, cfg, deps(slot + 30_000));
  assert.equal(calls, 1);
  assert.equal(state.counters.evaluated, 1);
  assert.equal(state.counters.baseSignals, 1);
  assert.equal(state.counters.triggerPassed, 0);
  assert.equal(state.signals[0].baseSignal, true);
  assert.deepEqual(state.signals[0].reasons, ['relvol_<0,5_sepi']);
  assert.equal(state.cooldownUntil.Mint0, slot + 24 * 3600_000);
  await runCycle(state, cfg, deps(slot + candleMs + 30_000));
  assert.equal(calls, 1, 'gagal relvol tidak boleh dievaluasi lagi candle berikutnya');
  assert.equal(state.counters.evaluated, 1);
  await runCycle(state, cfg, deps(slot + 24 * 3600_000 - candleMs + 30_000));
  assert.equal(calls, 1, 'sinyal i+95 masih dalam cooldown');
  await runCycle(state, cfg, deps(slot + 24 * 3600_000 + 30_000));
  assert.equal(calls, 2, 'sinyal i+96 sesudah 24 jam boleh dievaluasi');
  assert.equal(state.counters.evaluated, 2);
  assert.equal(state.counters.baseSignals, 2);
  assert.equal(state.counters.triggerPassed, 1);
  n++; console.log('PASS cooldown sinyal basis: gagal relvol mengonsumsi sinyal 24 jam');
}
resetRuntime();
{
  // Gagal gerbang basis (trigger tidak hijau) TIDAK memicu cooldown:
  // candle berikutnya tetap dievaluasi seperti backtest.
  const candlesAt = (entrySlot, mutate) => {
    const d = demoCandles(cfg);
    const shift = (entrySlot - candleMs) - d.candles[120].t;
    const candles = d.candles.map(c => ({ ...c, t: c.t + shift }));
    if (mutate) mutate(candles);
    return candles;
  };
  const state = freshState(cfg);
  let calls = 0, first = true;
  const deps = (now) => ({ now, env: testEnv, fetchRank: rankOk(mkCands(1)),
    fetchKline: async () => {
      calls++;
      const entrySlot = Math.floor(now / candleMs) * candleMs;
      const candles = candlesAt(entrySlot, first ? (c) => { c[120].o = 61; } : null);
      first = false;
      return { candles, requests: 1 };
    },
    entryWithSellProbe: entryFail });
  await runCycle(state, cfg, deps(slot + 30_000));
  assert.equal(state.counters.baseSignals, 0);
  assert.equal(state.cooldownUntil.Mint0, undefined);
  await runCycle(state, cfg, deps(slot + candleMs + 30_000));
  assert.equal(calls, 2);
  assert.equal(state.counters.evaluated, 2);
  assert.equal(state.counters.triggerPassed, 1);
  n++; console.log('PASS gagal gerbang basis tidak memicu cooldown');
}
resetRuntime();
{
  // 429 reset pendek (header X-RateLimit-Reset resmi): tunggu reset
  // lalu retry sekali, bukan cooldown 2 menit karangan.
  _resetGmgnForTest();
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.ok(String(url).includes('resolution=15m'), String(url));
    assert.ok(/from=\d{13}/.test(String(url)) && /to=\d{13}/.test(String(url)), String(url));
    if (calls === 1) {
      return { ok: false, status: 429,
        headers: { get: (h) => h === 'x-ratelimit-reset' ? String(Math.floor((Date.now() + 1000) / 1000)) : null },
        json: async () => ({ code: 429, error: 'RATE_LIMIT_EXCEEDED', message: 'slow down' }) };
    }
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ code: 0, data: { list: [
        { time: slot - candleMs, open: '1', high: '2', low: '0.5', close: '1.5', volume: '1214', amount: '5379110' },
      ] } }) };
  };
  const res = await fetchKline('MintX', cfg, Date.now(),
    { env: testEnv, fetchImpl, noPacing: true, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(calls, 2);
  assert.equal(res.requests, 2);
  assert.equal(res.candles[0].v, 1214);
  assert.ok(sleeps.length === 1 && sleeps[0] <= 1500, JSON.stringify(sleeps));
  n++; console.log('PASS 429 reset pendek: retry sesudah reset resmi, format request 15m/ms');
}
{
  // 429 ban (reset_at +300dtk): tidak retry, cooldown mengikuti
  // reset resmi, request berikutnya dilewati tanpa request baru.
  _resetGmgnForTest();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: false, status: 429, headers: { get: () => null },
      json: async () => ({ code: 429, error: 'RATE_LIMIT_BANNED', reset_at: Math.floor(Date.now() / 1000) + 300 }) };
  };
  const opts = { env: testEnv, fetchImpl, noPacing: true, sleep: async () => {} };
  const res = await fetchKline('MintX', cfg, Date.now(), opts);
  assert.equal(calls, 1);
  assert.equal(res.requests, 1);
  assert.ok(res.cooldownSec >= 290 && res.cooldownSec <= 301, String(res.cooldownSec));
  const res2 = await fetchKline('MintX', cfg, Date.now(), opts);
  assert.equal(calls, 1);
  assert.equal(res2.skipped, 'backoff');
  assert.equal(res2.requests, 0);
  _resetGmgnForTest();
  n++; console.log('PASS 429 ban: cooldown ikut reset_at resmi, tanpa request selama ban');
}
resetRuntime();
ok('state korup dinormalisasi, median genap benar', () => {
  const s = normalizeState({ version: 'pullback-volmoderat-3', balanceSol: 'x', open: 'bukan-array',
    closed: [{ netPct: 10, pnlSol: 0.005 }, { netPct: -20, pnlSol: -0.01 }, { rusak: true }],
    counters: { cycles: '3', rejects: { a: '2' } }, evaluatedKeys: [] }, cfg);
  assert.equal(s.balanceSol, cfg.paper.capitalSol);
  assert.equal(s.open.length, 0);
  assert.equal(s.closed.length, 2);
  assert.equal(s.counters.cycles, 3);
  assert.equal(stats(s).medianPct, -5);
});
ok('config tidak masuk akal ditolak', () => {
  const bad = JSON.parse(JSON.stringify(cfg)); bad.play.relvolMin = 3;
  assert.throws(() => validateConfig(bad), /relvol/);
  const bad2 = JSON.parse(JSON.stringify(cfg)); bad2.discovery.cycleSec = 0;
  assert.throws(() => validateConfig(bad2), /cycleSec/);
});
console.log(`${n} check PASS`);
