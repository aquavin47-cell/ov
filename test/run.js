import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { freshState, normalizeState, openPosition, rawFractionOf, applySell, exitDecision, finalizePosition, stats } from '../src/paper.js';
import { gmgnTrenchesBody, parseTrenchesRow, trenchesGate, parseVolume5m, fetchTrenches, fetchVolume5m, gmgnStatus, _resetGmgnForTest } from '../src/gmgn.js';
import { countActiveFromAccounts, fetchActiveHolders } from '../src/holders.js';
import { jupiterQuote, _resetJupiterForTest } from '../src/jupiter.js';
import { summaryText, publicState, MINIAPP_PAGE } from '../src/miniapp.js';
import { CONFIG } from '../src/config.js';
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS', name); };

const cand = (over = {}) => ({
  mint: 'MintA1111111111111111111111111111111111111', symbol: 'AAA', platform: 'Pump.fun',
  marketCapUsd: 8000, liquidityUsd: 3000, volume1hUsd: 20000, volume24hUsd: 20000,
  holderCountGmgn: 80, top10Rate: 0.2, bundlerRate: 0.1, washTrading: false,
  progress: 0.25, createdAt: Date.now(), priceUsd: 0.000008, ...over,
});
const entryQuote = { tokenAmount: 100, tokenAmountRaw: '100000000', impliedSolPerToken: 0.0005, router: 'mock' };

ok('body trenches filter server strategi user', () => {
  const b = gmgnTrenchesBody();
  assert.deepEqual(b.new_creation.launchpad_platform, ['Pump.fun']);
  assert.ok(b.new_creation.max_progress < 0.4);
  assert.equal(b.new_creation.min_holder_count, 51);
  assert.ok(b.new_creation.max_top_holder_rate < 0.3);
  assert.equal(b.new_creation.max_bundler_rate, 0.3);
  assert.equal(b.new_creation.completed, undefined);
});
ok('parse baris trenches + gerbang lolos', () => {
  const c = parseTrenchesRow({ address: 'MintX', symbol: 'XXX', launchpad_platform: 'Pump.fun', usd_market_cap: 9000, volume_1h: 30000, holder_count: 90, top_10_holder_rate: 0.18, bundler_trader_amount_rate: 0.12, is_wash_trading: false, progress: 0.3, created_timestamp: 1700000000 });
  assert.equal(c.mint, 'MintX'); assert.equal(c.progress, 0.3);
  assert.deepEqual(trenchesGate(c), []);
});
ok('gerbang tolak curve/top10/bundler/wash/tidak terukur', () => {
  assert.ok(trenchesGate(cand({ progress: 0.4 })).includes('bonding_curve_>=40%'));
  assert.ok(trenchesGate(cand({ top10Rate: 0.3 })).includes('top10_>=30%'));
  assert.ok(trenchesGate(cand({ bundlerRate: 0.31 })).includes('bundler_mencurigakan'));
  assert.ok(trenchesGate(cand({ washTrading: true })).includes('wash_trading'));
  assert.ok(trenchesGate(cand({ bundlerRate: null })).includes('bundler_tidak_terukur'));
  assert.ok(trenchesGate(cand({ holderCountGmgn: 50 })).includes('holders_gmgn_<=50'));
  assert.ok(trenchesGate(cand({ platform: 'letsbonk' })).includes('bukan_pump_fun'));
});
ok('volume5m kline amount USD jendela 5 menit', () => {
  const now = 1700000000000;
  const payload = { data: { list: [
    { time: now / 1000 - 400, amount: '99999' },
    { time: now / 1000 - 240, amount: '2000' },
    { time: now / 1000 - 60, amount: '3500' },
    { time: now, amount: '500' },
  ] } };
  assert.equal(parseVolume5m(payload, now), 6000);
  assert.equal(parseVolume5m({ data: { list: [] } }, now), null);
});
ok('holders aktif hanya amount>0', () => {
  const acct = (amt) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(amt)); return { account: { data: [b.toString('base64'), 'base64'] } }; };
  assert.equal(countActiveFromAccounts([acct(0), acct(5), acct(0), acct(9)]), 2);
});
ok('state lama AZ1S dibuang bersih', () => {
  const s = normalizeState({ version: 'az1s-dryrun-1', balanceSol: 99, closed: [1] });
  assert.equal(s.version, 'trenches-1'); assert.equal(s.balanceSol, CONFIG.paperBalanceSol); assert.equal(s.closed.length, 0);
});
ok('TP bertahap 30% 2x, 40% 4x, sisa trailing', () => {
  const s = freshState();
  const pos = openPosition(s, { candidate: cand(), entryQuote, volume5mUsd: 9000, activeHolders: 72 });
  let d = exitDecision(pos, 2.1, pos.openedAt + 60_000);
  assert.equal(d.reason, 'tp_2x'); assert.equal(d.fractionOfOriginal, 0.3);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, 0.3), 0.0315, d.reason);
  assert.equal(pos.remainingRaw, '70000000');
  d = exitDecision(pos, 4.2, pos.openedAt + 120_000);
  assert.equal(d.reason, 'tp_4x'); assert.equal(d.fractionOfOriginal, 0.4);
  applySell(pos, rawFractionOf(pos.entryQuote.tokenAmountRaw, 0.4), 0.084, d.reason);
  assert.equal(pos.remainingRaw, '30000000');
  d = exitDecision(pos, 3.0, pos.openedAt + 180_000);
  assert.equal(d.reason, 'trailing');
  applySell(pos, pos.remainingRaw, 0.045, d.reason);
  const rec = finalizePosition(s, pos);
  assert.ok(rec.netPct > 200); assert.equal(stats(s).closed, 1);
});
ok('gap loncat 4x TP1 dulu bukan langsung TP2', () => {
  const s = freshState();
  const pos = openPosition(s, { candidate: cand(), entryQuote, volume5mUsd: 9000, activeHolders: 72 });
  assert.equal(exitDecision(pos, 5, pos.openedAt + 60_000).reason, 'tp_2x');
});
ok('SL -25% dan volume drop dan time-stop', () => {
  const s = freshState();
  const p1 = openPosition(s, { candidate: cand(), entryQuote, volume5mUsd: 9000, activeHolders: 72 });
  assert.equal(exitDecision(p1, 0.75, p1.openedAt + 30_000).reason, 'stop_loss');
  const s2 = freshState();
  const p2 = openPosition(s2, { candidate: cand(), entryQuote, volume5mUsd: 9000, activeHolders: 72 });
  p2.lastVolume5mUsd = 2000;
  assert.equal(exitDecision(p2, 0.95, p2.openedAt + 180_000).reason, 'volume_drop');
  assert.equal(exitDecision(p2, 0.95, p2.openedAt + 60_000), null); // umur <2mnt aturan volume belum aktif
  const s3 = freshState();
  const p3 = openPosition(s3, { candidate: cand(), entryQuote, volume5mUsd: 9000, activeHolders: 72 });
  assert.equal(exitDecision(p3, 1.1, p3.openedAt + 61 * 60_000).reason, 'time_stop');
});
ok('maks 3 posisi satu per mint', () => {
  const s = freshState();
  for (let i = 0; i < 3; i++) assert.ok(openPosition(s, { candidate: cand({ mint: 'M' + i }), entryQuote, volume5mUsd: 9000, activeHolders: 72 }));
  assert.equal(openPosition(s, { candidate: cand({ mint: 'M9' }), entryQuote, volume5mUsd: 9000, activeHolders: 72 }), null);
  assert.equal(openPosition(s, { candidate: cand({ mint: 'M0' }), entryQuote, volume5mUsd: 9000, activeHolders: 72 }), null);
});
ok('summary + publicState + script halaman parse', () => {
  const s = freshState();
  assert.match(summaryText(s), /Overlap Trenches PAPER/);
  assert.match(summaryText(s), /BELUM SIAP LIVE/);
  assert.equal(publicState(s).mode, 'PAPER');
  const script = MINIAPP_PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script.replace(/load\(\); setInterval\(load,3000\);/, ''));
});

// GMGN mock: trenches + kline, key Ed25519 uji (bukan key user).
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
  const isTrenches = String(url).includes('/v1/trenches');
  assert.equal(init.headers['X-APIKEY'], 'test-key');
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => isTrenches
    ? { code: 0, data: { new_creation: [{ address: 'MintX', symbol: 'XXX', launchpad_platform: 'Pump.fun', usd_market_cap: 9000, volume_1h: 30000, holder_count: 90, top_10_holder_rate: 0.18, bundler_trader_amount_rate: 0.12, progress: 0.3 }] } }
    : { code: 0, data: { list: [{ time: Math.floor(Date.now() / 1000) - 60, amount: '7000' }] } } };
};
const tr = await fetchTrenches(Date.now(), { ...gmgnOpts, fetchImpl: gmgnFetch });
assert.equal(tr.candidates.length, 1); assert.deepEqual(trenchesGate(tr.candidates[0]), []);
// Regresi HTTP 400 missing chain: chain=sol wajib terkirim sebagai query.
assert.ok(seenUrls.some(u => u.includes('/v1/trenches') && new URL(u).searchParams.get('chain') === 'sol'));
n++; console.log('PASS fetch trenches mock chain=sol terkirim');
const vol = await fetchVolume5m('MintX', Date.now(), { ...gmgnOpts, fetchImpl: gmgnFetch });
assert.equal(vol, 7000);
assert.ok(seenUrls.some(u => u.includes('token_kline') && /from=\d{13}/.test(u)));
n++; console.log('PASS fetch volume5m mock kline milidetik');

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
