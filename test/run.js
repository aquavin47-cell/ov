// Test Obicle Paper: definisi play, saring sampah, parsing GMGN format
// dokumentasi/respons live helper, mesin paper, siklus mock, Mini App,
// tanpa jalur live. Jalankan: node test/run.js
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG, validateConfig } from '../src/config.js';
import { evaluateSignal, evaluateSampah, rsiPeakExit, emaSeries, stochRsi } from '../src/play.js';
import { parseRankRow, prefilter, parseKline, parseTokenInfo, parseTokenSecurity, fetchRank, fetchKline, _resetGmgnForTest } from '../src/gmgn.js';
import { jupiterQuote, _resetJupiterForTest } from '../src/jupiter.js';
import { freshState, normalizeState, openPosition, exitDecision, finalizePosition, stats } from '../src/paper.js';
import { summaryText, publicState, MINIAPP_PAGE } from '../src/miniapp.js';
import { demoCandles, demoSampah, runDemo, runCycle, checkRsiExits, resetRuntime } from '../src/index.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS ${name}`); };
const cfg = CONFIG;
const clone = (x) => JSON.parse(JSON.stringify(x));

await test('config definisi user/Obicle persis', () => {
  assert.equal(cfg.play.minAgeHours, 1);
  assert.equal(cfg.play.minMarketCapUsd, 150000);
  assert.deepEqual([cfg.play.ema1Short, cfg.play.ema1Long, cfg.play.ema2Short, cfg.play.ema2Long], [25, 50, 100, 200]);
  assert.deepEqual([cfg.play.stochRsiPeriod, cfg.play.stochPeriod, cfg.play.stochK, cfg.play.stochD], [14, 14, 3, 3]);
  assert.deepEqual([cfg.sampah.maxDevPct, cfg.sampah.maxBundlerPct, cfg.sampah.maxTop10Pct, cfg.sampah.minHolders], [5, 30, 32, 100]);
  assert.deepEqual([cfg.discovery.klineCandles, cfg.discovery.klineChunkCandles], [400, 100]);
  assert.deepEqual([cfg.exit.takeProfitPct, cfg.exit.stopLossPct, cfg.exit.timeStopHours], [30, -20, 24]);
  assert.deepEqual([cfg.trade.sizeSolPerTrade, cfg.trade.maxOpenPositions], [0.05, 3]);
  assert.throws(() => validateConfig({ ...clone(cfg), discovery: { ...clone(cfg.discovery), checksPerCycle: 100, shortlistMax: 200 } }), /budget pacing/);
  const bad = clone(cfg); bad.sampah.maxBundlerPct = 101;
  assert.throws(() => validateConfig(bad), /sampah\.maxBundlerPct/);
  const badChunk = clone(cfg); badChunk.discovery.klineChunkCandles = 101;
  assert.throws(() => validateConfig(badChunk), /klineChunkCandles/);
});

await test('demo sintetis lolos play+sampah dan tutup TP', () => {
  const { result, sampah, closed, state } = runDemo(cfg);
  assert.equal(sampah.ok, true, sampah.reasons.join(','));
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.ok(result.metrics.return24hPct >= 25);
  assert.ok(Math.abs(result.metrics.nearEma25Pct) <= 3);
  assert.equal(result.metrics.stochBottoming, true);
  assert.equal(closed.exitReason, 'take_profit');
  assert.ok(closed.netPct > 29 && closed.netPct < 31);
  assert.equal(state.counters.sampahPassed, 1);
  // cooldown 4 jam sesudah tutup
  assert.ok(state.cooldownUntil[closed.mint] > closed.closedAt);
});

await test('play menolak umur/MC batas ketat dan warmup kurang', () => {
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const young = evaluateSignal(candles, { createdAt: candles[299].t - 3600_000, mcScale, now }, cfg);
  assert.ok(young.reasons.some(r => r.startsWith('umur_')));
  const smallMc = evaluateSignal(candles, { createdAt, mcScale: 150000 / candles[299].c, now }, cfg);
  assert.ok(smallMc.reasons.includes('mc_<=$150k'));
  const short = evaluateSignal(candles.slice(-100), { createdAt, mcScale, now }, cfg);
  assert.ok(short.reasons.includes('candle_kurang_warmup'));
  const stale = evaluateSignal(candles, { createdAt, mcScale, now: now + 40 * 60_000 }, cfg);
  assert.deepEqual(stale.reasons, ['candle_sinyal_tidak_ada']);
});

await test('saring sampah: ambang user, tidak terukur ditolak, can_sell diabaikan', () => {
  const info = { devPct: 5, bundlerPct: 30, top10Pct: 32, holderCount: 100, totalFeeSol: 10 };
  const sec = { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1, top10Pct: 32 };
  assert.equal(evaluateSampah(info, sec, cfg).ok, true);
  assert.ok(evaluateSampah({ ...info, devPct: 5.1 }, sec, cfg).reasons.includes('dev_>5%'));
  assert.ok(evaluateSampah({ ...info, bundlerPct: 30.1 }, sec, cfg).reasons.includes('bundler_>30%'));
  assert.ok(evaluateSampah({ ...info, bundlerPct: null }, sec, cfg).reasons.includes('bundler_tidak_terukur'));
  assert.ok(evaluateSampah({ ...info, holderCount: 99 }, sec, cfg).reasons.includes('holders_<100'));
  assert.ok(evaluateSampah(info, { ...sec, honeypot: 1 }, cfg).reasons.includes('honeypot'));
  assert.ok(evaluateSampah(info, { ...sec, renouncedMint: 0 }, cfg).reasons.includes('mint_belum_renounced'));
  assert.ok(evaluateSampah(info, null, cfg).reasons.includes('security_tidak_terukur'));
  const r = evaluateSampah(info, sec, cfg);
  assert.equal(r.metrics.unverified, 'tidak_terukur');
  assert.equal(r.metrics.terindeks, 'tidak_terukur');
});

await test('parsing GMGN info/security/rank/kline format nyata', () => {
  const info = parseTokenInfo({ code: 0, data: { symbol: 'X', holder_count: 1365, total_fee: '113.5',
    stat: { dev_team_hold_rate: 0, top_bundler_trader_percentage: 0.027, top_10_holder_rate: 0.066,
      top70_sniper_hold_rate: 0.01, insider_hold_rate: null } } });
  assert.equal(info.holderCount, 1365);
  assert.ok(Math.abs(info.bundlerPct - 2.7) < 1e-9);
  assert.ok(Math.abs(info.top10Pct - 6.6) < 1e-9);
  assert.equal(info.insiderPct, null);
  const sec = parseTokenSecurity({ code: 0, data: { honeypot: 0, can_not_sell: 0, can_sell: 0,
    blacklist: 0, renounced_mint: 1, renounced_freeze_account: 1, buy_tax: 0, sell_tax: 0,
    top_10_holder_rate: 0.066 } });
  assert.equal(sec.renouncedMint, 1);
  assert.equal('canSell' in sec, false);
  assert.equal(parseTokenInfo({ code: 0, data: { symbol: 'X' } }), null, 'info tanpa stat = format berubah');
  assert.equal(parseTokenSecurity({ code: 0, data: { foo: 1 } }), null, 'security tanpa field dikenal = format berubah');
  assert.equal(evaluateSampah({ devPct: 0, bundlerPct: 3, top10Pct: 10, holderCount: 500 },
    { honeypot: '0', canNotSell: '0', blacklist: '0', renouncedMint: '1', renouncedFreeze: '1' }, cfg).ok, true);
  const row = parseRankRow({ address: 'MintX', symbol: 'X', market_cap: 300000, price: '0.001',
    liquidity: 50000, volume: 100000, creation_timestamp: 1700000000 }, '24h');
  assert.equal(row.mcScale, 300000000);
  const now = 1700000000 * 1000 + 2 * 3600_000;
  assert.equal(prefilter(row, now, cfg), true);
  assert.equal(prefilter({ ...row, marketCapUsd: 150000 }, now, cfg), false);
  assert.equal(prefilter(row, 1700000000 * 1000 + 3600_000, cfg), false);
  // kline volume=USD, amount=token: volume menang
  const t = Math.floor(Date.now() / 900000) * 900000;
  const candles = parseKline({ data: { list: [
    { time: t - 900000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1234, amount: 999999 },
    { time: t, open: 1.5, high: 2, low: 1, close: 1.8, volume: 2000, amount: 5 },
  ] } }, cfg);
  assert.equal(candles[0].v, 1234);
});

await test('rank union mock: prefilter trending dan dedupe', async () => {
  _resetGmgnForTest();
  const now = Date.now();
  const mkRow = (mint, mc, ageH) => ({ address: mint, symbol: mint, market_cap: mc, price: 0.001,
    liquidity: 50000, volume: 100000, creation_timestamp: Math.floor((now - ageH * 3600_000) / 1000) });
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ code: 0, data: { rank: [mkRow('MintA', 300000, 72), mkRow('MintB', 100000, 72), mkRow('MintC', 300000, 0.5)] } }) };
  };
  const { candidates, meta } = await fetchRank(cfg, now, {
    env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true, sleep: async () => {},
  });
  assert.equal(calls, 3);
  assert.equal(meta.seen, 9);
  assert.deepEqual(candidates.map(c => c.mint), ['MintA']);
});

await test('exit RSI puncak terdeteksi dari StochRSI', () => {
  const candleMs = cfg.play.candleMinutes * 60_000;
  const t0 = Math.floor(Date.now() / candleMs) * candleMs - 80 * candleMs;
  const closes = [100];
  for (let i = 1; i < 80; i++) closes.push(closes[i - 1] * (i < 30 ? 0.99 : i < 40 ? 1.02 : 0.995));
  const candles = closes.map((c, i) => ({ t: t0 + i * candleMs, o: c, h: c * 1.001, l: c * 0.999, c, v: 1000 }));
  let found = null;
  for (let i = 30; i < candles.length; i++) {
    const r = rsiPeakExit(candles.slice(0, i + 1), cfg, candles[i].t + candleMs);
    if (r.peak) { found = r; break; }
  }
  assert.ok(found, 'cross-down sesudah >=80 harus terdeteksi');
  assert.ok(found.prevK >= 80 && found.k < found.d);
});

await test('mesin paper: cap, SL prioritas, state lama dibuang, korup aman', () => {
  const s = freshState(cfg);
  assert.equal(s.version, 'obicle-paper-2');
  assert.equal(normalizeState({ version: 'obicle-paper-1', balanceSol: 99 }, cfg).balanceSol, cfg.paper.capitalSol, 'sampel bundler 15% dibuang');
  const old = normalizeState({ version: 'pullback-volmoderat-3', balanceSol: 99, open: [{}] }, cfg);
  assert.equal(old.balanceSol, cfg.paper.capitalSol);
  assert.equal(old.open.length, 0);
  const corrupt = normalizeState({ version: 'obicle-paper-2', balanceSol: 'x',
    open: [{ mint: 'M' }, null], closed: [{ netPct: 'x' }], signals: [{ reasons: 'x' }] }, cfg);
  assert.equal(corrupt.open.length, 0);
  assert.equal(corrupt.closed.length, 0);
  assert.deepEqual(corrupt.signals[0].reasons, []);
  const legacy = normalizeState({ version: 'obicle-paper-2',
    feed: { lastError: 'kline NOAH belum memuat candle entry (data terlambat), dicoba lagi', lastErrorAt: 123 } }, cfg);
  assert.equal(legacy.feed.lastError, null, 'candle terlambat lama bukan error merah');
  assert.match(legacy.feed.lastNotice, /NOAH/);
  const pos = openPosition(s, { candidate: { mint: 'MintA', symbol: 'A' }, metrics: {},
    entryQuote: { tokenAmount: 1, tokenAmountRaw: '1000000', impliedSolPerToken: 0.05, decimals: 6 },
    now: Date.now() }, cfg);
  assert.equal(exitDecision(pos, 0.79, Date.now(), cfg), 'stop_loss');
  assert.equal(exitDecision(pos, 1.31, Date.now(), cfg), 'take_profit');
  const rec = finalizePosition(s, pos, 0.04, 'stop_loss', Date.now(), cfg, { priceImpactPct: 0.2 });
  assert.ok(rec.netPct < -20);
  assert.equal(stats(s).closed, 1);
});

await test('siklus mock penuh: sampah -> trigger -> dibuka paper', async () => {
  resetRuntime(); _resetGmgnForTest();
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const state = freshState(cfg, now);
  const cand = { mint: 'MintDemo', symbol: 'DEMO', createdAt, mcScale, marketCapUsd: 300000 };
  await runCycle(state, cfg, {
    now, env: { GMGN_API_KEY: 'test', JUPITER_API_KEY: 'test' },
    fetchRank: async () => ({ candidates: [cand], meta: { requests: 3, seen: 50, unique: 40, queries: 3, queriesDone: 3 } }),
    fetchTokenInfo: async () => ({ data: { devPct: 0, bundlerPct: 3, top10Pct: 10, holderCount: 500, totalFeeSol: 20 }, requests: 1 }),
    fetchTokenSecurity: async () => ({ data: { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1, top10Pct: 10 }, requests: 1 }),
    fetchKline: async () => ({ candles, requests: 1 }),
    entryWithSellProbe: async () => ({ ok: true, roundtripLossPct: 0.4,
      entry: { tokenAmount: 1000, tokenAmountRaw: '1000000000', impliedSolPerToken: 0.00005, router: 'demo', priceImpactPct: 0.1, decimals: 6 } }),
  });
  assert.equal(state.counters.sampahChecked, 1);
  assert.equal(state.counters.sampahPassed, 1);
  assert.equal(state.counters.evaluated, 1);
  assert.equal(state.counters.triggerPassed, 1);
  assert.equal(state.open.length, 1);
  assert.equal(state.signals.at(-1).opened, true);
});

await test('siklus mock sampah gagal: tidak bakar kline, denominator tercatat', async () => {
  resetRuntime();
  const { now, createdAt, mcScale } = demoCandles(cfg);
  const state = freshState(cfg, now);
  let klineCalls = 0;
  await runCycle(state, cfg, {
    now, env: { GMGN_API_KEY: 'test', JUPITER_API_KEY: 'test' },
    fetchRank: async () => ({ candidates: [{ mint: 'MintSampah', symbol: 'SMP', createdAt, mcScale }],
      meta: { requests: 3, seen: 50, unique: 40, queries: 3, queriesDone: 3 } }),
    fetchTokenInfo: async () => ({ data: { devPct: 20, bundlerPct: 60, top10Pct: 80, holderCount: 10 }, requests: 1 }),
    fetchTokenSecurity: async () => ({ data: { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1 }, requests: 1 }),
    fetchKline: async () => { klineCalls++; return { candles: [], requests: 1 }; },
    entryWithSellProbe: async () => { throw new Error('tidak boleh entry'); },
  });
  assert.equal(klineCalls, 0);
  assert.equal(state.counters.sampahChecked, 1);
  assert.equal(state.counters.sampahPassed, 0);
  assert.equal(state.counters.evaluated, 1);
  assert.ok(state.counters.rejects['bundler_>30%'] >= 1);
  assert.equal(state.open.length, 0);
});

await test('exit RSI siklus mock menutup posisi', async () => {
  const candleMs = cfg.play.candleMinutes * 60_000;
  const t0 = Math.floor(Date.now() / candleMs) * candleMs - 80 * candleMs;
  const closes = [100];
  for (let i = 1; i < 80; i++) closes.push(closes[i - 1] * (i < 30 ? 0.99 : i < 40 ? 1.02 : 0.995));
  const all = closes.map((c, i) => ({ t: t0 + i * candleMs, o: c, h: c * 1.001, l: c * 0.999, c, v: 1000 }));
  let idx = -1;
  for (let i = 30; i < all.length; i++) {
    if (rsiPeakExit(all.slice(0, i + 1), cfg, all[i].t + candleMs).peak) { idx = i; break; }
  }
  assert.ok(idx > 0);
  const candles = all.slice(0, idx + 1);
  const now = candles.at(-1).t + candleMs + 60_000;
  const state = freshState(cfg, now);
  openPosition(state, { candidate: { mint: 'MintRsi', symbol: 'RSI' }, metrics: {},
    entryQuote: { tokenAmount: 1, tokenAmountRaw: '1000000', impliedSolPerToken: 0.05, decimals: 6 },
    now: now - 3600_000 }, cfg);
  await checkRsiExits(state, cfg, {
    now,
    fetchKline: async () => ({ candles, requests: 1 }),
    jupiterQuote: async () => ({ ok: true, proceedsSol: 0.055, priceImpactPct: 0.1 }),
  });
  assert.equal(state.open.length, 0);
  assert.equal(state.closed[0].exitReason, 'rsi_puncak');
});

await test('Mini App keterangan jujur + fallback salin HTTP', () => {
  const { state } = runDemo(cfg);
  const text = summaryText(state, cfg);
  assert.match(text, /Obicle Paper/);
  assert.match(text, /BELUM SIAP LIVE/);
  assert.match(text, /expectancy -0,79%\/trade/);
  assert.match(text, /unverified\/terindeks tidak terukur/);
  assert.match(text, /sampah dicek 1 lolos 1/);
  assert.equal(publicState(state, cfg).mode, 'PAPER');
  assert.match(MINIAPP_PAGE, /execCommand\('copy'\)/);
  assert.match(MINIAPP_PAGE, /sumManual/);
  assert.match(MINIAPP_PAGE, /class="note">catatan:/);
  assert.doesNotMatch(MINIAPP_PAGE, /Pullback/);
});

await test('tanpa jalur live/wallet/signing di src', () => {
  const files = readdirSync(new URL('../src/', import.meta.url)).filter(f => f.endsWith('.js'));
  const all = files.map(f => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const banned of ['sendTransaction', 'signTransaction', 'Keypair', 'privateKey', 'PRIVATE_KEY',
    'swap/v2/execute', 'DRY_RUN', 'liveMode']) {
    assert.equal(all.includes(banned), false, `ditemukan jalur terlarang: ${banned}`);
  }
});

await test('indikator EMA/StochRSI waras', () => {
  const ema = emaSeries([1, 2, 3, 4, 5], 3);
  assert.ok(ema.at(-1) > ema[0] && ema.at(-1) < 5);
  const { k, d } = stochRsi(Array.from({ length: 60 }, (_, i) => 100 + i), cfg);
  assert.ok(k.at(-1) >= 0 && k.at(-1) <= 100);
  assert.ok(d.at(-1) == null || (d.at(-1) >= 0 && d.at(-1) <= 100));
  assert.equal(demoSampah().ok, true);
});

await test('kline pagination: GMGN maks 100/request digabung jadi 400 candle', async () => {
  _resetGmgnForTest();
  const candleMs = cfg.play.candleMinutes * 60_000;
  const entrySlot = Math.floor(Date.now() / candleMs) * candleMs;
  const now = entrySlot + 60_000;
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    const u = new URL(url);
    const from = Number(u.searchParams.get('from'));
    const rows = [];
    for (let k = 0; k < 100; k++) {
      const t = from + k * candleMs;
      rows.push({ time: t, open: 100, high: 101, low: 99, close: 100, volume: 1000, amount: 10 });
    }
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ code: 0, data: { list: rows } }) };
  };
  const res = await fetchKline('MintPage', cfg, now, {
    env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true, sleep: async () => {},
    createdAt: entrySlot - 500 * candleMs,
  });
  assert.equal(calls, 4);
  assert.equal(res.requests, 4);
  assert.equal(res.candles.length, 400);
  assert.equal(res.candles[0].t, entrySlot - 399 * candleMs);
  assert.equal(res.candles.at(-1).t, entrySlot);
  // Candle entry belum ada: berhenti di chunk terbaru, tidak bakar chunk lama.
  _resetGmgnForTest(); calls = 0;
  const late = await fetchKline('MintLate', cfg, now, {
    env: { GMGN_API_KEY: 'test' }, noPacing: true, sleep: async () => {},
    fetchImpl: async (url) => {
      calls++;
      const from = Number(new URL(url).searchParams.get('from'));
      const rows = Array.from({ length: 99 }, (_, k) => ({ time: from + k * candleMs,
        open: 100, high: 101, low: 99, close: 100, volume: 1000, amount: 10 }));
      return { ok: true, status: 200, headers: { get: () => null },
        json: async () => ({ code: 0, data: { list: rows } }) };
    },
  });
  assert.equal(calls, 1);
  assert.equal(late.late, true);
});

await test('candle terlambat = catatan netral + cache sampah, bukan error merah', async () => {
  resetRuntime(); _resetGmgnForTest();
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const state = freshState(cfg, now);
  const cand = { mint: 'MintNoah', symbol: 'NOAH', createdAt, mcScale, marketCapUsd: 300000 };
  let infoCalls = 0, klineCalls = 0;
  const deps = {
    env: { GMGN_API_KEY: 'test', JUPITER_API_KEY: 'test' },
    fetchRank: async () => ({ candidates: [cand], meta: { requests: 3, seen: 117, unique: 39, queries: 3, queriesDone: 3 } }),
    fetchTokenInfo: async () => { infoCalls++; return { data: { devPct: 0, bundlerPct: 25, top10Pct: 10, holderCount: 500, totalFeeSol: 20 }, requests: 1 }; },
    fetchTokenSecurity: async () => ({ data: { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1, top10Pct: 10 }, requests: 1 }),
    fetchKline: async () => { klineCalls++; return { candles: klineCalls === 1 ? candles.slice(0, -1) : candles, requests: 4 }; },
    entryWithSellProbe: async () => ({ ok: true, roundtripLossPct: 0.4,
      entry: { tokenAmount: 1000, tokenAmountRaw: '1000000000', impliedSolPerToken: 0.00005, router: 'demo', priceImpactPct: 0.1, decimals: 6 } }),
  };
  await runCycle(state, cfg, { ...deps, now });
  assert.equal(state.feed.lastError, null);
  assert.match(state.feed.lastNotice, /NOAH.*terlambat.*bukan error bot/);
  assert.equal(state.counters.evaluated, 0);
  assert.equal(state.counters.sampahChecked, 1);
  assert.equal(state.counters.sampahPassed, 1);
  await runCycle(state, cfg, { ...deps, now: now + 30_000 });
  assert.equal(infoCalls, 1, 'retry memakai cache sampah slot yang sama');
  assert.equal(state.counters.sampahChecked, 1, 'denominator sampah tidak digandakan');
  assert.equal(state.counters.evaluated, 1);
  assert.equal(state.open.length, 1, 'bundler 25% lolos ambang baru 30%');
});

await test('rotasi identitas tidak melompati kandidat belum tercek', async () => {
  resetRuntime(); _resetGmgnForTest();
  const { candles, now, createdAt, mcScale } = demoCandles(cfg);
  const small = clone(cfg); small.discovery.checksPerCycle = 2;
  const state = freshState(small, now);
  const cands = ['A', 'B', 'C', 'D'].map(x => ({ mint: `Mint${x}`, symbol: x, createdAt, mcScale }));
  const klineOrder = [];
  let aCalls = 0;
  const deps = {
    env: { GMGN_API_KEY: 'test', JUPITER_API_KEY: 'test' },
    fetchRank: async () => ({ candidates: cands, meta: { requests: 3, seen: 4, unique: 4, queries: 3, queriesDone: 3 } }),
    fetchTokenInfo: async () => ({ data: { devPct: 0, bundlerPct: 3, top10Pct: 10, holderCount: 500 }, requests: 1 }),
    fetchTokenSecurity: async () => ({ data: { honeypot: 0, canNotSell: 0, blacklist: 0, renouncedMint: 1, renouncedFreeze: 1 }, requests: 1 }),
    fetchKline: async (mint) => {
      klineOrder.push(mint);
      if (mint === 'MintA' && ++aCalls === 1) return { candles: candles.slice(0, -1), requests: 1 };
      return { candles: candles.slice(-100), requests: 1 }; // warmup reject = terevaluasi
    },
    entryWithSellProbe: async () => { throw new Error('tidak boleh entry'); },
  };
  await runCycle(state, small, { ...deps, now });
  assert.deepEqual(klineOrder, ['MintA', 'MintB']);
  klineOrder.length = 0;
  await runCycle(state, small, { ...deps, now: now + 30_000 });
  assert.deepEqual(klineOrder, ['MintA', 'MintC'], 'retry A lalu C, bukan melompat ke D');
});

await test('info gagal sistemik menghentikan batch, tidak bakar request berikutnya', async () => {
  resetRuntime(); _resetGmgnForTest();
  const { now, createdAt, mcScale } = demoCandles(cfg);
  const state = freshState(cfg, now);
  let infoCalls = 0, secCalls = 0;
  await runCycle(state, cfg, {
    now, env: { GMGN_API_KEY: 'test', JUPITER_API_KEY: 'test' },
    fetchRank: async () => ({ candidates: [
      { mint: 'Mint1', symbol: 'S1', createdAt, mcScale },
      { mint: 'Mint2', symbol: 'S2', createdAt, mcScale }],
      meta: { requests: 3, seen: 2, unique: 2, queries: 3, queriesDone: 3 } }),
    fetchTokenInfo: async () => { infoCalls++; return { data: null, requests: 1, status: 401, error: 'HTTP 401 GMGN' }; },
    fetchTokenSecurity: async () => { secCalls++; return { data: {}, requests: 1 }; },
    fetchKline: async () => { throw new Error('tidak boleh kline'); },
    entryWithSellProbe: async () => { throw new Error('tidak boleh entry'); },
  });
  assert.equal(infoCalls, 1);
  assert.equal(secCalls, 0);
  assert.match(state.feed.lastError, /401/);
});

await test('exit RSI data terlambat tidak ditandai tercek', async () => {
  const { candles, now, createdAt } = demoCandles(cfg);
  const state = freshState(cfg, now);
  const pos = openPosition(state, { candidate: { mint: 'MintRsiLate', symbol: 'RL', createdAt }, metrics: {},
    entryQuote: { tokenAmount: 1, tokenAmountRaw: '1000000', impliedSolPerToken: 0.05, decimals: 6 },
    now: now - 3600_000 }, cfg);
  await checkRsiExits(state, cfg, {
    now,
    fetchKline: async () => ({ candles: candles.slice(0, -2), requests: 1 }),
    jupiterQuote: async () => { throw new Error('tidak boleh quote'); },
  });
  assert.equal(state.open.length, 1);
  assert.equal(pos.lastRsiCheckSlot, undefined);
  assert.match(state.feed.lastNotice, /terlambat/);
  assert.equal(state.feed.lastError, null);
});

await test('Jupiter priceImpact null tidak menutup fallback legacy', async () => {
  _resetJupiterForTest();
  const fetchImpl = async (url) => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => String(url).includes('/price/')
      ? { MintJup: { decimals: 6 } }
      : { outAmount: '1000000', router: 'demo', priceImpact: null, priceImpactPct: -0.002 },
  });
  const q = await jupiterQuote({ mint: 'MintJup', side: 'entry', sizeSol: 0.05, cfg,
    env: { JUPITER_API_KEY: 'test' }, fetchImpl, now: Date.now() });
  assert.equal(q.ok, true);
  assert.ok(Math.abs(q.priceImpactPct + 0.2) < 1e-9);
});


console.log(`\n${passed} test PASS`);
