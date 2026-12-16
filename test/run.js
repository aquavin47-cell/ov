import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { freshState, normalizeState, openPosition, rawFractionOf, applySell, exitDecision, finalizePosition, stats } from '../src/paper.js';
import { gmgnRankParams, parseRankRow, filterGate, candidateReason, parseTrigger, fetchRank, fetchTrigger, gmgnStatus, _resetGmgnForTest } from '../src/gmgn.js';
import { countActiveFromAccounts, fetchActiveHolders } from '../src/holders.js';
import { jupiterQuote, _resetJupiterForTest } from '../src/jupiter.js';
import { summaryText, publicState, formatSignalText, MINIAPP_PAGE } from '../src/miniapp.js';
import { CONFIG } from '../src/config.js';
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS', name); };

const cand = (over = {}) => ({
  mint: 'MintA1111111111111111111111111111111111111', symbol: 'AAA', platform: 'Pump.fun',
  marketCapUsd: 500000, liquidityUsd: 120000, volume1hUsd: 200000,
  holderCountGmgn: 900, top10Rate: 0.2, devRate: 0.01, bundlerRate: 0.05, washTrading: false,
  createdAt: Date.now() - 3600_000, priceUsd: 0.0005, ...over,
});
const entryQuote = { tokenAmount: 100, tokenAmountRaw: '100000000', impliedSolPerToken: 0.0005, router: 'mock' };

ok('parameter rank filter server user', () => {
  const q = gmgnRankParams();
  assert.equal(q.chain, 'sol'); assert.equal(q.interval, '1h');
  assert.equal(q.min_marketcap, 100000); assert.equal(q.max_marketcap, 1500000);
  assert.equal(q.min_liquidity, 50000);
  assert.equal(q.max_top10_holder_rate, 0.32);
  assert.equal(q.max_dev_team_hold_rate, 0.05);
  assert.equal(q.max_bundler_rate, 0.15);
  assert.equal(q.min_created, 30);
});
ok('parse baris rank + gerbang lolos + alasan', () => {
  const now = Date.now();
  const c = parseRankRow({ address: 'MintX', symbol: 'XXX', launchpad_platform: 'Pump.fun', market_cap: 500000, liquidity: 120000, volume: 200000, holder_count: 900, top_10_holder_rate: 0.2, dev_team_hold_rate: 0.01, bundler_rate: 0.05, is_wash_trading: false, creation_timestamp: Math.floor((now - 3600_000) / 1000) });
  assert.equal(c.mint, 'MintX'); assert.equal(c.devRate, 0.01);
  assert.deepEqual(filterGate(c, now), []);
  assert.match(candidateReason(c, now), /lolos filter user/);
});
ok('gerbang tolak MC/liq/age/top10/dev/bundler/tidak terukur', () => {
  const now = Date.now();
  assert.ok(filterGate(cand({ marketCapUsd: 99999 }), now).includes('mc_<$100k'));
  assert.ok(filterGate(cand({ marketCapUsd: 1500001 }), now).includes('mc_>$1,5M'));
  assert.ok(filterGate(cand({ liquidityUsd: 49999 }), now).includes('liquidity_<$50k'));
  assert.ok(filterGate(cand({ createdAt: now - 29 * 60000 }), now).includes('age_<30mnt'));
  assert.ok(filterGate(cand({ top10Rate: 0.33 }), now).includes('top10_>32%'));
  assert.ok(filterGate(cand({ devRate: 0.06 }), now).includes('dev_>5%'));
  assert.ok(filterGate(cand({ bundlerRate: 0.16 }), now).includes('bundler_>15%'));
  assert.ok(filterGate(cand({ devRate: null }), now).includes('dev_tidak_terukur'));
  assert.ok(filterGate(cand({ createdAt: null }), now).includes('age_tidak_terukur'));
  // Batas persis lolos: MC 100k/1,5M, liq 50k, age 30mnt, top10 32%, dev 5%, bundler 15%.
  assert.deepEqual(filterGate(cand({ marketCapUsd: 100000, liquidityUsd: 50000, createdAt: now - 30 * 60000, top10Rate: 0.32, devRate: 0.05, bundlerRate: 0.15 }), now), []);
  assert.deepEqual(filterGate(cand({ marketCapUsd: 1500000 }), now), []);
});
ok('trigger volume15m/harga10m/aktivitas beli', () => {
  const now = 1700000000000;
  const candle = (minAgo, amount, open, close) => ({ time: now / 1000 - minAgo * 60, amount: String(amount), open: String(open), close: String(close) });
  // 16 candle: harga datar-naik, volume15m besar, 5mnt terakhir hijau aktif.
  const good = { data: { list: Array.from({ length: 16 }, (_, i) => candle(15 - i, 1000, 100, 101)) } };
  const t = parseTrigger(good, now);
  assert.equal(t.ok, true); assert.ok(t.metrics.volume15mUsd >= 6000);
  assert.ok(t.metrics.priceChange10mPct > -12); assert.equal(t.metrics.activeMin, 5);
  // Volume hanya sisa lama: 15mnt cukup tapi 5mnt terakhir kosong.
  const stale = { data: { list: Array.from({ length: 11 }, (_, i) => candle(15 - i, 1000, 100, 101)) } };
  assert.ok(parseTrigger(stale, now).reasons.includes('aktivitas_beli_berhenti'));
  // Turun >12% dalam 10mnt walau volume cukup.
  const drop = { data: { list: Array.from({ length: 16 }, (_, i) => candle(15 - i, 1000, 100, i === 15 ? 80 : 100)) } };
  assert.ok(parseTrigger(drop, now).reasons.includes('harga_turun_>12%_10m'));
  // Volume15m kurang.
  const thin = { data: { list: Array.from({ length: 16 }, (_, i) => candle(15 - i, 100, 100, 101)) } };
  assert.ok(parseTrigger(thin, now).reasons.includes('volume15m_<$6k'));
  // Merah mendominasi 5mnt terakhir = bukan aktivitas beli.
  const red = { data: { list: Array.from({ length: 16 }, (_, i) => candle(15 - i, 1000, 100, i >= 11 ? 99 : 101)) } };
  assert.ok(parseTrigger(red, now).reasons.includes('aktivitas_beli_berhenti'));
  assert.equal(parseTrigger({ data: { list: [] } }, now), null);
});
ok('holders aktif hanya amount>0', () => {
  const acct = (amt) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(amt)); return { account: { data: [b.toString('base64'), 'base64'] } }; };
  assert.equal(countActiveFromAccounts([acct(0), acct(5), acct(0), acct(9)]), 2);
});
ok('state lama trenches dibuang bersih', () => {
  const s = normalizeState({ version: 'filter-mc100k-1', balanceSol: 99, closed: [1] });
  assert.equal(s.version, 'filter-mc100k-2'); assert.equal(s.balanceSol, CONFIG.paperBalanceSol); assert.equal(s.closed.length, 0);
});
ok('TP1 +35% jual 50%, TP2 +70% jual 30%, sisa trailing', () => {
  const s = freshState();
  const pos = openPosition(s, { candidate: cand(), entryQuote, reason: 'uji' });
  let d = exitDecision(pos, 1.4, pos.openedAt + 60_000);
  assert.equal(d.reason, 'tp1_+35%'); assert.equal(d.fractionOfOriginal, 0.5);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, 0.5), 0.035, d.reason);
  assert.equal(pos.remainingRaw, '50000000');
  d = exitDecision(pos, 1.8, pos.openedAt + 120_000);
  assert.equal(d.reason, 'tp2_+70%'); assert.equal(d.fractionOfOriginal, 0.3);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, 0.3), 0.027, d.reason);
  assert.equal(pos.remainingRaw, '20000000');
  d = exitDecision(pos, 1.4, pos.openedAt + 180_000);
  assert.equal(d.reason, 'trailing');
  applySell(pos, pos.remainingRaw, 0.014, d.reason);
  const rec = finalizePosition(s, pos);
  assert.ok(rec.netPct > 40); assert.equal(stats(s).closed, 1);
});
ok('gap loncat TP2: TP1 dulu bukan langsung TP2', () => {
  const s = freshState();
  const pos = openPosition(s, { candidate: cand(), entryQuote, reason: 'uji' });
  assert.equal(exitDecision(pos, 2, pos.openedAt + 60_000).reason, 'tp1_+35%');
});
ok('SL -22% dan time-stop 12 jam', () => {
  const s = freshState();
  const p1 = openPosition(s, { candidate: cand(), entryQuote, reason: 'uji' });
  assert.equal(exitDecision(p1, 0.78, p1.openedAt + 30_000).reason, 'stop_loss');
  assert.equal(exitDecision(p1, 0.79, p1.openedAt + 30_000), null);
  const s3 = freshState();
  const p3 = openPosition(s3, { candidate: cand(), entryQuote, reason: 'uji' });
  assert.equal(exitDecision(p3, 1.1, p3.openedAt + 721 * 60_000).reason, 'time_stop');
});
ok('maks 3 posisi satu per mint', () => {
  const s = freshState();
  for (let i = 0; i < 3; i++) assert.ok(openPosition(s, { candidate: cand({ mint: 'M' + i }), entryQuote, reason: 'uji' }));
  assert.equal(openPosition(s, { candidate: cand({ mint: 'M9' }), entryQuote, reason: 'uji' }), null);
  assert.equal(openPosition(s, { candidate: cand({ mint: 'M0' }), entryQuote, reason: 'uji' }), null);
});
ok('format usulan/sinyal wajib lengkap', () => {
  const text = formatSignalText({
    symbol: 'AAA', mint: 'MintA111', opened: true, sizeSol: 0.05,
    marketCapUsd: 500000, liquidityUsd: 120000, ageMin: 90,
    top10Rate: 0.2, devRate: 0.01, bundlerRate: 0.05,
    trigger: { volume15mUsd: 9000 }, reason: 'lolos filter+trigger uji',
  });
  for (const part of ['AAA MintA111', 'MC $500000', 'liquidity $120000', 'age 1,5 jam',
    'top10 20,0%', 'dev 1,0%', 'bundlers 5,0%', 'volume15m $9000',
    'alasan: lolos filter+trigger uji',
    'rencana exit: TP1 +35% jual 50%, TP2 +70% jual 30%, sisa trailing 20% [Kita], hard SL -22%']) {
    assert.ok(text.includes(part), part);
  }
});
ok('summary + publicState + script halaman parse', () => {
  const s = freshState();
  s.signals.push({ symbol: 'AAA', mint: 'MintA111', opened: true, sizeSol: 0.05, marketCapUsd: 500000, liquidityUsd: 120000, ageMin: 90, top10Rate: 0.2, devRate: 0.01, bundlerRate: 0.05, trigger: { volume15mUsd: 9000 }, reason: 'lolos filter+trigger uji' });
  assert.match(summaryText(s), /Sinyal terakhir/);
  assert.match(summaryText(s), /volume15m \$9000/);
  assert.match(summaryText(s), /Overlap Filter MC100k PAPER/);
  assert.match(summaryText(s), /BELUM SIAP LIVE/);
  assert.equal(publicState(s).mode, 'PAPER');
  const script = MINIAPP_PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script.replace(/load\(\); setInterval\(load,3000\);/, ''));
});

// GMGN mock: rank, key Ed25519 uji (bukan key user).
_resetGmgnForTest();
const { privateKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const gmgnEnv = { GMGN_API_KEY: 'test-key', GMGN_PRIVATE_KEY_PATH: '/tmp/gmgn-test.pem' };
const gmgnOpts = { env: gmgnEnv, existsSync: () => true, readFileSync: () => pem, noPacing: true, uuid: () => 'test-uuid' };
assert.equal(gmgnStatus(gmgnEnv, gmgnOpts).enabled, true); n++; console.log('PASS gmgn status key uji sah');
assert.equal(gmgnStatus({}, {}).enabled, false); n++; console.log('PASS gmgn tanpa key mati bersih');
const seenUrls = [];
const gmgnFetch = async (url, init) => {
  seenUrls.push(String(url));
  assert.equal(init.headers['X-APIKEY'], 'test-key');
  const isKline = String(url).includes('token_kline');
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => isKline
    ? { code: 0, data: { list: Array.from({ length: 16 }, (_, i) => ({ time: Math.floor(Date.now() / 1000) - (15 - i) * 60, amount: '1000', open: '100', close: '101' })) } }
    : { code: 0, data: { rank: [{ address: 'MintX', symbol: 'XXX', launchpad_platform: 'Pump.fun', market_cap: 500000, liquidity: 120000, volume: 200000, holder_count: 900, top_10_holder_rate: 0.2, dev_team_hold_rate: 0.01, bundler_rate: 0.05, creation_timestamp: Math.floor(Date.now() / 1000) - 3600 }] } } };
};
const tr = await fetchRank(Date.now(), { ...gmgnOpts, fetchImpl: gmgnFetch });
assert.equal(tr.candidates.length, 1); assert.deepEqual(filterGate(tr.candidates[0]), []);
// Regresi HTTP 400 missing chain: chain=sol + filter range wajib terkirim.
assert.ok(seenUrls.some(u => {
  const parsed = new URL(u);
  return u.includes('/v1/market/rank') && parsed.searchParams.get('chain') === 'sol'
    && parsed.searchParams.get('min_marketcap') === '100000'
    && parsed.searchParams.get('max_bundler_rate') === '0.15';
}));
n++; console.log('PASS fetch rank mock chain + filter terkirim');
const trig = await fetchTrigger('MintX', Date.now(), { ...gmgnOpts, fetchImpl: gmgnFetch });
assert.equal(trig.ok, true);
assert.ok(seenUrls.some(u => u.includes('token_kline') && /from=\d{13}/.test(u)));
n++; console.log('PASS fetch trigger mock kline milidetik');

// Holders RPC mock.
const acct = (amt) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(amt)); return { account: { data: [b.toString('base64'), 'base64'] } }; };
const rpcFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  const result = body.method === 'getAccountInfo'
    ? { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' } }
    : [acct(0), acct(10), acct(20), acct(0)];
  return { ok: true, status: 200, json: async () => ({ result }) };
};
const holders = await fetchActiveHolders('MintX', { fetchImpl: rpcFetch });
assert.equal(holders.activeHolders, 2); assert.equal(holders.tokenAccounts, 4);
n++; console.log('PASS holders on-chain mock');

// Jupiter quote mock.
_resetJupiterForTest();
const mockFetch = async (url) => ({
  ok: true, status: 200,
  json: async () => String(url).includes('/price/')
    ? { MintA: { decimals: 6 } }
    : { outAmount: '45000000', router: 'mock', priceImpact: 1.2 },
});
const q = await jupiterQuote({ mint: 'MintA', side: 'entry', sizeSol: 0.05, env: { JUPITER_API_KEY: 'x' }, fetchImpl: mockFetch });
assert.equal(q.ok, true); assert.equal(q.tokenAmountRaw, '45000000');
n++; console.log('PASS quote entry mock');
const qNoKey = await jupiterQuote({ mint: 'MintA', side: 'entry', sizeSol: 0.05, env: {}, fetchImpl: mockFetch });
assert.equal(qNoKey.skipped, 'tanpa_key');
n++; console.log('PASS tanpa key jupiter tidak ada posisi');
console.log(`${n} check PASS`);
