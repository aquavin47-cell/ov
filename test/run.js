import assert from 'node:assert';
import { evaluatePullback, findSupport } from '../src/scoring.js';
import { freshState, openPosition, exitDecision, closePosition, openBlockReason, stats, normalizeState } from '../src/paper.js';
import { selectPair, KNOWN_QUOTES } from '../src/sources.js';
import { readiness } from '../src/readiness.js';
import { summaryText, funnelText, MINIAPP_PAGE, publicState } from '../src/miniapp.js';
import { buildShadowLabel, shadowStats } from '../src/shadow.js';
import { parseDotEnv } from '../src/env.js';
import { createCycleRunner } from '../src/scheduler.js';
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { gmgnStatus, gmgnSign, gmgnRankParams, parseRankRow, parseKline, fetchGmgnRank, fetchGmgnKline, _resetGmgnForTest } from '../src/gmgn.js';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
function candles() {
  const base = Math.floor(Date.now() / 1000) - 120 * 900; const out = [];
  for (let i = 0; i < 120; i++) {
    let close = 2; if (i >= 72) close = 1.02 + (i % 10 === 0 ? 0.1 : 0);
    out.push({ time: base + i * 900, open: close, high: close * 1.01,
      low: i >= 72 && i % 8 === 0 ? 1 : close * 0.99, close });
  }
  out[119] = { ...out[119], open: 1, low: 1, close: 1.03, high: 1.04 };
  return out;
}
const cand = () => ({ mint: 'Mint11111111111111111111111111111111111111', symbol: 'T',
  priceUsd: 1.03, mcUsd: 200000, liquidityUsd: 50000, volume24Usd: 50000,
  ageHours: 72, migrated: true, sources: ['gmgn_rank24h'],
  security: { renouncedMint: true, renouncedFreeze: true, washTrading: false, honeypot: null,
    top10Pct: 15, devPct: 0, bundlerPct: 0, insiderPct: 0 },
  shadow: { smartDegenCount: 2, renownedCount: 0, feeClaim: null } });
const ev = evaluatePullback(cand(), candles());
ok(ev.pass, 'pullback support lolos: ' + ev.reasons);
ok(ev.depthPct > 48 && ev.depthPct < 50, 'depth dari high24');
ok(findSupport(candles(), 119).touches >= 2, 'support >=2');
ok(!evaluatePullback({ ...cand(), ageHours: 2 }, candles()).pass, 'umur muda gugur');
ok(!evaluatePullback({ ...cand(), migrated: false }, candles()).pass, 'belum migrasi gugur');
const badSec = cand(); badSec.security = { ...badSec.security, bundlerPct: 80 };
ok(evaluatePullback(badSec, candles()).reasons.some(r => r.startsWith('bundler')), 'bundler gerbang');
const noSec = cand(); noSec.security = { ...noSec.security, top10Pct: null };
ok(!evaluatePullback(noSec, candles()).pass, 'tidak terukur bukan 0');
ok(evaluatePullback(cand(), candles().slice(0, 50)).reasons.includes('kline_kurang'), 'kline kurang');
// GMGN rank parse + params
const row = parseRankRow({ address: cand().mint, symbol: 'T', price: '1.03', market_cap: 200000,
  liquidity: 50000, volume: 50000, creation_timestamp: Date.now() / 1000 - 72 * 3600,
  exchange: 'pump_amm', renounced_mint: 1, renounced_freeze_account: 1, is_wash_trading: false,
  top_10_holder_rate: 0.15, dev_team_hold_rate: 0, bundler_rate: 0, rat_trader_amount_rate: 0,
  smart_degen_count: 2, renowned_count: 0 });
ok(row.migrated && row.security.top10Pct === 15 && row.security.devPct === 0, 'rank parse');
const rp = gmgnRankParams();
ok(rp.interval === '24h' && rp.min_marketcap === 100000 && rp.min_created === '24h', 'rank params');
const kl = parseKline({ data: { list: [
  { time: Math.floor(Date.now() / 1000) - 1800, open: '1', high: '1.1', low: '0.9', close: '1.05', amount: '100' },
  { time: Math.floor(Date.now() / 1000) - 60, open: '1', high: '1.1', low: '0.9', close: '1.05', amount: '100' },
] } });
ok(kl.length === 1, 'candle berjalan dibuang');
// GMGN auth status + signing mock
const { privateKey } = generateKeyPairSync('ed25519');
const pemPath = '/tmp/gmgn-test.pem';
writeFileSync(pemPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
ok(gmgnStatus({ GMGN_API_KEY: 'x', GMGN_PRIVATE_KEY_PATH: pemPath }).enabled, 'gmgn aktif key+file');
ok(!gmgnStatus({}).enabled, 'tanpa key mati');
ok(gmgnSign(privateKey, '/v1/market/rank', { chain: 'sol' }, null, 1).length > 20, 'signing');
_resetGmgnForTest();
let rankUrl = null;
const fetched = await fetchGmgnRank(Date.now(), {
  env: { GMGN_API_KEY: 'x', GMGN_PRIVATE_KEY_PATH: pemPath },
  fetchImpl: async (url) => { rankUrl = String(url); return { ok: true, headers: { get: () => null },
    json: async () => ({ code: 0, data: { rank: [{ address: cand().mint, symbol: 'T', price: 1,
      market_cap: 200000, liquidity: 50000, volume: 50000,
      creation_timestamp: Date.now() / 1000 - 72 * 3600, exchange: 'raydium',
      renounced_mint: 1, renounced_freeze_account: 1, is_wash_trading: false,
      top_10_holder_rate: 0.1, dev_team_hold_rate: 0, bundler_rate: 0, rat_trader_amount_rate: 0 }] } }) }; },
});
ok(fetched.candidates.length === 1 && rankUrl.includes('/v1/market/rank'), 'rank fetch mock');
// Kline: from/to wajib milidetik (detik = jendela 1970, list kosong)
_resetGmgnForTest();
let klineUrl = null; const klineNow = Date.now();
const klFetched = await fetchGmgnKline(cand().mint, klineNow, {
  env: { GMGN_API_KEY: 'x', GMGN_PRIVATE_KEY_PATH: pemPath }, noPacing: true,
  fetchImpl: async (url) => { klineUrl = new URL(String(url)); return { ok: true,
    headers: { get: () => null },
    json: async () => ({ code: 0, data: { list: Array.from({ length: 120 }, (_, i) => ({
      time: Math.floor(klineNow / 1000) - (120 - i) * 900, open: '1', high: '1.1',
      low: '0.9', close: '1.05', amount: '100' })) } }) }; },
});
ok(Number(klineUrl.searchParams.get('to')) > 1e12
  && Number(klineUrl.searchParams.get('to')) - Number(klineUrl.searchParams.get('from')) === 36 * 3600 * 1000,
  'kline from/to milidetik');
ok(klFetched.length >= 97, 'kline candle cukup: ' + klFetched.length);
unlinkSync(pemPath);
// Paper fill quote, exit TP/SL/time, cooldown 24j
const s = freshState(); ok(s.balanceSol === 5, 'modal 5');
const c = cand(); c.shadow = buildShadowLabel(c, ev);
c.jupiterEntry = { ok: true, side: 'entry', tokenAmount: 1000, tokenAmountRaw: '1000000000',
  decimals: 6, impliedPriceUsd: 1.03, diffPct: 0 };
const pos = openPosition(s, c, ev); ok(pos && pos.depthPct != null, 'open quote');
ok(exitDecision(pos, 1.03 * 1.31).reason === 'tp', 'TP30');
const closed = closePosition(s, pos, 1.03 * 1.31, 262000, 'tp', Date.now(),
  { ok: true, side: 'exit', proceedsSol: 0.065, impliedPriceUsd: 1.339, diffPct: 0 });
ok(Math.abs(closed.netPct - 29) < 0.01, 'net proceeds-biaya sisa');
ok(openBlockReason(s, c.mint, Date.now()) === 'cooldown', 'cooldown 24j');
ok(stats(s).closed === 1 && shadowStats(s).groups.smart.ada.n === 1, 'stats shadow');
ok(summaryText(s).includes('Pullback PAPER') && summaryText(s).includes('BELUM SIAP LIVE'), 'keterangan');
ok(funnelText({ discovery: 3, evaluated: 3, passed: 1, opened: 1, rejectReasons: {}, gmgn: {}, klineRequests: 1 }).includes('pullback_token_tua_gmgn'), 'funnel');
ok(MINIAPP_PAGE.includes('PAPER') && MINIAPP_PAGE.includes('Salin keterangan'), 'miniapp badge salin');
// Script halaman wajib ter-parse: escape di template literal yang
// bocor jadi newline asli mematikan seluruh JS (keterangan macet
// di memuat..., update terakhir kosong).
let pageJsOk = false;
try { new Function(MINIAPP_PAGE.match(/<script>([\s\S]*)<\/script>/)[1]); pageJsOk = true; } catch {}
ok(pageJsOk, 'script miniapp ter-parse');
// State play lama (shadow bentuk lama) tidak boleh membuat
// /api/state gagal sebelum reset sampel dilakukan user.
const oldState = freshState();
oldState.closed = [{ id: '1', mint: cand().mint, symbol: 'OLD', netPct: -99.74, pnlSol: -0.05,
  closedAt: Date.now(), exitReason: 'sl', entryMcUsd: 50000, exitMcUsd: 100, holdSec: 60,
  fillMode: 'jupiter_quote', proceedsSol: 0.00013, sizeSol: 0.05, residualCostPct: 1,
  shadow: { sourceType: 'overlap', momentumBand: 'tinggi' },
  jupiterEntry: { ok: true, side: 'entry', diffPct: 2 },
  jupiterExit: { ok: true, side: 'exit', diffPct: -47, proceedsSol: 0.00013 } }];
oldState.signals = [{ symbol: 'SIG', sources: ['trenches_gmgn'], reasons: ['momentum_kurang'], opened: false, shadow: {} }];
ok(publicState(oldState).summary.includes('Overlap Pullback PAPER'), 'publicState state lama');
ok(readiness(s).status === 'BELUM SIAP LIVE', 'readiness');
ok(parseDotEnv('A=1 # x\nB="2"').A === '1', 'dotenv');
ok(selectPair([{ chainId: 'solana', baseToken: { address: c.mint }, priceUsd: '1',
  quoteToken: { address: [...KNOWN_QUOTES][0] }, liquidity: { usd: 1 }, pairAddress: 'P' }], c.mint)?.pairAddress === 'P', 'pair identitas');
ok(normalizeState(null).balanceSol === 5, 'normalize');
let ran = 0; const runner = createCycleRunner(() => {});
await runner.run('x', async () => { ran++; }); ok(ran === 1, 'runner');
console.log(`${n} check PASS`);
