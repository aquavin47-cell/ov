import assert from 'node:assert';
import { parseWalletTx } from '../src/az1s.js';
import { freshState, openEpisode, rawFraction, applyArmSell, mechanicalDecision, finalizeEpisode, stats } from '../src/paper.js';
import { jupiterQuote, _resetJupiterForTest } from '../src/jupiter.js';
import { summaryText, publicState, MINIAPP_PAGE } from '../src/miniapp.js';
import { CONFIG } from '../src/config.js';
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS', name); };
const W = CONFIG.wallet;
function fakeTx({ solBefore, solAfter, fee = 5000, pre = [], post = [] }) {
  return { blockTime: 1700000000, meta: { err: null, fee, preBalances: [solBefore], postBalances: [solAfter],
    preTokenBalances: pre.map(([mint, amt]) => ({ owner: W, mint, uiTokenAmount: { uiAmount: amt } })),
    postTokenBalances: post.map(([mint, amt]) => ({ owner: W, mint, uiTokenAmount: { uiAmount: amt } })) },
    transaction: { signatures: ['sig1'], message: { accountKeys: [{ pubkey: W }] } } };
}
ok('parse buy dia: harga fill dari SOL bersih/token', () => {
  const p = parseWalletTx(fakeTx({ solBefore: 10e9, solAfter: 10e9 - 3.01e9 - 5000, post: [['MintA', 3010]] }));
  assert.equal(p.events[0].side, 'buy'); assert.ok(Math.abs(p.events[0].solAmount - 3.01) < 1e-6);
  assert.ok(Math.abs(p.events[0].priceSolPerToken - 0.001) < 1e-9);
});
ok('parse sell parsial: fraksi dari saldo dia sebelum', () => {
  const p = parseWalletTx(fakeTx({ solBefore: 10e9, solAfter: 10e9 + 1.5e9 - 5000, pre: [['MintA', 3010]], post: [['MintA', 1505]] }));
  assert.equal(p.events[0].side, 'sell'); assert.ok(Math.abs(p.events[0].sellFraction - 0.5) < 1e-9);
});
ok('tx gagal / wallet tidak ada -> null', () => {
  assert.equal(parseWalletTx({ meta: { err: {} } }), null);
});
ok('rawFraction BigInt persis', () => {
  assert.equal(rawFraction('45000001', 0.5), '22500000');
  assert.equal(rawFraction('45000001', 1), '45000001');
});
ok('mekanis: cut -15, cut 90dtk, TP 2x/3x, trailing, time-stop', () => {
  const s = freshState();
  const mk = () => openEpisode(s, { mint: 'M' + Math.random(), hisBuy: { solAmount: 3, priceSolPerToken: 1, signature: 'x' }, entryQuote: { tokenAmount: 1, tokenAmountRaw: '100', impliedSolPerToken: 1, diffVsHisPct: 5 }, latencyMs: 1, now: 1000000 });
  let p = mk(); assert.equal(mechanicalDecision(p, 0.84, 1005000).reason, 'cut_15'); s.open.pop();
  p = mk(); assert.equal(mechanicalDecision(p, 1.05, 1000000 + 91000).reason, 'cut_90dtk'); s.open.pop();
  p = mk(); assert.equal(mechanicalDecision(p, 1.25, 1000000 + 91000), null); s.open.pop(); // pernah +25% lolos cut 90dtk
  p = mk();
  assert.equal(mechanicalDecision(p, 2.1, 1060000).reason, 'tp_2x');
  assert.equal(mechanicalDecision(p, 3.2, 1120000).reason, 'tp_3x');
  assert.equal(mechanicalDecision(p, 3.2 * 0.74, 1180000).reason, 'trailing'); s.open.pop();
  p = mk(); mechanicalDecision(p, 1.5, 1060000);
  assert.equal(mechanicalDecision(p, 1.4, 1000000 + 16 * 60000).reason, 'time_stop'); s.open.pop();
});
ok('saldo hanya lengan mirror, mekanis pembanding', () => {
  const s = freshState();
  const p = openEpisode(s, { mint: 'MintB', hisBuy: { solAmount: 3, priceSolPerToken: 1, signature: 'x' }, entryQuote: { tokenAmount: 45, tokenAmountRaw: '45000000', impliedSolPerToken: 1, diffVsHisPct: 10 }, latencyMs: 900 });
  applyArmSell(p, 'mirror', p.arms.mirror.remainingRaw, 0.07, 'mirror_exit_dia');
  applyArmSell(p, 'mekanis', p.arms.mekanis.remainingRaw, 0.02, 'cut_15');
  const rec = finalizeEpisode(s, p);
  assert.ok(Math.abs(s.balanceSol - (5 + rec.pnlSol)) < 1e-9);
  assert.ok(rec.netPct > 0 && rec.mekanis.netPct < 0);
  assert.equal(stats(s).closed, 1);
});
ok('maks 3 posisi, satu per mint', () => {
  const s = freshState();
  const q = { tokenAmount: 1, tokenAmountRaw: '100', impliedSolPerToken: 1, diffVsHisPct: 0 };
  for (let i = 0; i < 3; i++) assert.ok(openEpisode(s, { mint: 'M' + i, hisBuy: { solAmount: 3, priceSolPerToken: 1, signature: 'x' }, entryQuote: q, latencyMs: 1 }));
  assert.equal(openEpisode(s, { mint: 'M9', hisBuy: { solAmount: 3, priceSolPerToken: 1, signature: 'x' }, entryQuote: q, latencyMs: 1 }), null);
});
ok('summary + publicState + script halaman parse', () => {
  const s = freshState();
  assert.match(summaryText(s), /Dry-Run Copy AZ1S PAPER/);
  assert.match(summaryText(s), /BELUM SIAP LIVE/);
  assert.equal(publicState(s).mode, 'PAPER');
  const script = MINIAPP_PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script.replace(/load\(\); setInterval\(load,3000\);/, ''));
});
// Quote Jupiter mock: entry selisih vs dia, sanity entry liar ditolak.
_resetJupiterForTest();
const mockFetch = async (url) => ({
  ok: true, status: 200,
  json: async () => String(url).includes('/price/')
    ? { MintA: { decimals: 6 } }
    : { outAmount: '45000000', router: 'mock', priceImpact: 1.2 },
});
const q = await jupiterQuote({ mint: 'MintA', side: 'entry', sizeSol: 0.05, hisPriceSolPerToken: 0.001, env: { JUPITER_API_KEY: 'x' }, fetchImpl: mockFetch });
assert.equal(q.ok, true); assert.ok(Math.abs(q.diffVsHisPct - 11.11) < 0.1); n++; console.log('PASS quote entry selisih vs dia');
const qBad = await jupiterQuote({ mint: 'MintA', side: 'entry', sizeSol: 0.05, hisPriceSolPerToken: 0.00001, env: { JUPITER_API_KEY: 'x' }, fetchImpl: mockFetch });
assert.equal(qBad.ok, false); n++; console.log('PASS quote entry liar ditolak');
const qNoKey = await jupiterQuote({ mint: 'MintA', side: 'entry', sizeSol: 0.05, env: {}, fetchImpl: mockFetch });
assert.equal(qNoKey.skipped, 'tanpa_key'); n++; console.log('PASS tanpa key tidak ada posisi');
console.log(`${n} check PASS`);
