import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG } from '../src/config.js';
import { parseInfoSecurity, gateReasons, scoreCandidate, buyPressurePct, riskAnalysis, thesisText, convictionLabel } from '../src/play.js';
import { parseDiscoveryRow, discoveryPriority, fetchDiscovery, fetchInfoSecurity, gmgnStatus, _resetGmgnForTest, cooldownMsFor, isRateBanned } from '../src/gmgn.js';
import { agentDecision, liveConfirmation, scoreBand, paperFilter } from '../src/agent.js';
import { freshState, normalizeState, resetState, openPaperPosition, markPaperPosition, paperStats, paperEntryCheck, rememberMint, enqueuePaper, prunePaperQueue, recordDecision, bandStats } from '../src/paper.js';
import { summaryText, publicState, MINIAPP_PAGE, alertLine } from '../src/miniapp.js';
import { rotate, isMainEntry, tryPaperEntry, monitorPaper, runPositionMonitor, _resetMonitorForTest, processPaperQueue, runCycle } from '../src/index.js';
import { parseJupiterToken, jupiterGateReasons, fetchJupiterTokens, fetchJupiterQuote, parseJupiterQuote, SOL_MINT, _resetJupiterForTest } from '../src/jupiter.js';
import { newOutcome, openOutcomeMints, updateOutcome, closeStaleOutcomes, outcomeStats } from '../src/outcome.js';
import { parseMeteoraPool, poolGate, sampahGate, binWallGate, runPoolAlertCycle, _resetPoolAlertForTest } from '../src/poolalert.js';
import { winLossAnalysis, analysisText, auc, entryFeatures } from '../src/analysis.js';

let pass = 0;
const t = (name, fn) => { fn(); pass += 1; console.log(`ok ${pass} - ${name}`); };
const ta = async (name, fn) => { await fn(); pass += 1; console.log(`ok ${pass} - ${name}`); };

const NOW = Date.now();
const cand = { mint: 'Mint111', symbol: 'COLONY', name: 'Colony', marketCapUsd: 7_575,
  liquidityUsd: 7_545, holders: 120, createdAt: NOW - 12 * 60_000, sources: ['trenches/new_creation'] };
const info = {
  liquidity: '7545.2', holder_count: 120,
  creation_timestamp: Math.floor((NOW - 12 * 60_000) / 1000),
  price: { market_cap: '7575.3', price: '0.0000075753', volume_5m: '4000', volume_1h: '22422', volume_6h: '22422',
    swaps_5m: 80, swaps_1h: 900, buy_volume_5m: '2400', sell_volume_5m: '1600' },
  stat: { dev_team_hold_rate: 0, top_bundler_trader_percentage: 0.154, top_10_holder_rate: 0.216,
    top70_sniper_hold_rate: 0, insider_hold_rate: 0, bot_degen_count: 40, bot_degen_rate: 0.12 },
  wallet_tags_stat: { smart_wallets: 0, renowned_wallets: 0, sniper_wallets: 0,
    bundler_wallets: 25, rat_trader_wallets: 1, creator_wallets: 1 },
  link: {},
};
const sec = { honeypot: 0, can_not_sell: 0, blacklist: 0, renounced_mint: 1, renounced_freeze_account: 1,
  top_10_holder_rate: 0.216 };

t('early score [Kita] + buy pressure + risk/thesis', () => {
  const m = parseInfoSecurity(info, sec);
  assert.equal(Math.round(buyPressurePct(m)), 60);
  const score = scoreCandidate(cand, m, { organicScore: 62 });
  assert.ok(score.total >= CONFIG.gate.minScore, `skor ${score.total}`);
  assert.equal(score.total, score.parts.momentum + score.parts.likuiditas
    + score.parts.holderSmart + score.parts.safety);
  const risk = riskAnalysis(cand, m, score, CONFIG);
  assert.equal(risk.snipers, 0);
  assert.equal(risk.insider, false);
  assert.equal(risk.bundled, true); // bundler 15,4% >=10 [Kita]
  assert.match(thesisText(score, risk, m), /Momentum|Risk flags|Early catch/);
  assert.equal(convictionLabel(54), 'Watch');
  assert.equal(convictionLabel(65), 'Moderate');
  assert.equal(convictionLabel(80), 'High Conviction');
});
t('parse info/security format nyata: rate 0-1 jadi persen', () => {
  const m = parseInfoSecurity(info, sec);
  assert.equal(m.bundlerPct, 15.4);
  assert.equal(m.top10Pct, 21.6);
  assert.equal(m.volume1hUsd, 22422);
  assert.equal(m.swaps5m, 80);
  assert.equal(m.priceUsd, 0.0000075753);
  assert.equal(m.smartWallets, 0);
});
t('gerbang early lolos kandidat sehat, skor >=45', () => {
  const m = parseInfoSecurity(info, sec);
  assert.deepEqual(gateReasons(cand, m, CONFIG, NOW), []);
  const s = scoreCandidate(cand, m, { organicScore: 62 });
  assert.ok(s.total >= CONFIG.gate.minScore, `skor ${s.total}`);
  assert.equal(s.total, s.parts.momentum + s.parts.likuiditas + s.parts.holderSmart + s.parts.safety);
});
t('volume mati ditolak, bukan dilonggarkan', () => {
  const dead = structuredClone(info);
  dead.price.volume_5m = '10'; dead.price.swaps_5m = 1;
  const m = parseInfoSecurity(dead, sec);
  const r = gateReasons(cand, m, CONFIG, NOW);
  assert.ok(r.includes('vol5m_mati') && r.includes('swaps5m_sepi'));
});
t('gate keras paper-3: bundler/dev/bot besar atau absen ditolak', () => {
  const dirty = structuredClone(info);
  dirty.stat.top_bundler_trader_percentage = 0.392;
  const m = parseInfoSecurity(dirty, sec);
  assert.ok(gateReasons(cand, m, CONFIG, NOW).includes('bundler_besar'));
  const devDirty = structuredClone(info); devDirty.stat.dev_team_hold_rate = 0.06;
  assert.ok(gateReasons(cand, parseInfoSecurity(devDirty, sec), CONFIG, NOW).includes('dev_besar'));
  const botDirty = structuredClone(info); botDirty.stat.bot_degen_rate = 0.51;
  assert.ok(gateReasons(cand, parseInfoSecurity(botDirty, sec), CONFIG, NOW).includes('bot_besar'));
  const edge = structuredClone(info);
  edge.stat.top_bundler_trader_percentage = 0.20; edge.stat.dev_team_hold_rate = 0.05;
  edge.stat.bot_degen_rate = 0.50;
  assert.deepEqual(gateReasons(cand, parseInfoSecurity(edge, sec), CONFIG, NOW), []);
  const zeroBot = structuredClone(info); zeroBot.stat.bot_degen_rate = 0;
  assert.equal(parseInfoSecurity(zeroBot, sec).botDegenPct, 0);
  assert.deepEqual(gateReasons(cand, parseInfoSecurity(zeroBot, sec), CONFIG, NOW), []);
  for (const [field, reason] of [['top_bundler_trader_percentage','bundler_tidak_terukur'],
    ['dev_team_hold_rate','dev_tidak_terukur'], ['bot_degen_rate','bot_tidak_terukur']]) {
    const absent = structuredClone(info); delete absent.stat[field];
    assert.ok(gateReasons(cand, parseInfoSecurity(absent, sec), CONFIG, NOW).includes(reason), reason);
  }
  const cleanScore = scoreCandidate(cand, parseInfoSecurity(info, sec), { organicScore: 62 });
  const dirtyScore = scoreCandidate(cand, m, { organicScore: 62 });
  assert.ok(dirtyScore.total < cleanScore.total);
  assert.ok(riskAnalysis(cand, m, dirtyScore, CONFIG).flags.some(x => x.includes('bundler')));
});
t('field kritis tidak terukur = tolak tercatat', () => {
  const m = parseInfoSecurity({ price: {}, stat: {}, link: {} }, {});
  const r = gateReasons(cand, m, CONFIG, NOW);
  for (const k of ['volume_tidak_terukur', 'security_tidak_terukur', 'bundler_tidak_terukur',
    'dev_tidak_terukur', 'bot_tidak_terukur']) assert.ok(r.includes(k), k);
});
t('parse baris discovery trenches/rank', () => {
  const c = parseDiscoveryRow({ address: 'MintX', symbol: 'X', name: 'X Cat', market_cap: '50000',
    liquidity: 8000, holder_count: 120, volume_24h: '90000',
    created_timestamp: Math.floor(NOW / 1000) - 600 }, 'trenches/new_creation');
  assert.equal(c.marketCapUsd, 50000);
  assert.equal(c.sources[0], 'trenches/new_creation');
  assert.equal(parseDiscoveryRow({}, 'x'), null);
});
t('state paper-6 dibuang ke paper-7, pool+cooldown dipertahankan', () => {
  const s = normalizeState({ version: 'early-signal-paper-6', counters: { cycles: 99, alerts: 238 },
    alerts: [{ mint: 'MintOld' }], paper: { cashSol: 0.62, orders: [{ mint: 'MintOld' }] },
    poolAlert: { counters: { alerts: 12, cycles: 92 },
      alerts: [{ mint: 'MintPool', pool: 'Pool1', at: NOW }] },
    gmgnCooldownUntil: NOW + 600_000, gmgnCooldownReason: 'RATE_LIMIT_BANNED' }, CONFIG);
  assert.equal(s.version, 'early-signal-paper-7');
  assert.equal(s.counters.alerts, 0);
  assert.equal(s.paper.orders.length, 0);
  assert.equal(s.poolAlert.counters.alerts, 12); // pool terpisah utuh
  assert.equal(s.poolAlert.counters.cycles, 92);
  assert.equal(s.poolAlert.alerts.length, 1);
  assert.equal(s.counters.cycles, 0);
  assert.deepEqual(s.decisions, []);
  assert.equal(s.paper.cashSol, CONFIG.paper.capitalSol);
  assert.equal(s.paper.positions.length, 0);
  assert.equal(s.alerts.length, 0);
  assert.ok(s.gmgnCooldownUntil > NOW); // sampel bersih, ban tidak dilanggar
  s.gmgnCooldownUntil = NOW + 600_000; s.gmgnCooldownReason = 'RATE_LIMIT_BANNED';
  s.counters.alerts = 5;
  resetState(s, CONFIG);
  assert.equal(s.counters.alerts, 0);
  assert.equal(s.poolAlert.counters.alerts, 12);
  assert.ok(s.gmgnCooldownUntil > NOW);
});
t('rotasi identitas tidak menghilangkan kandidat', () => {
  const list = [{ mint: 'a' }, { mint: 'b' }, { mint: 'c' }];
  assert.deepEqual(rotate(list, 'a').map(x => x.mint), ['b', 'c', 'a']);
  assert.deepEqual(rotate(list, 'zzz').map(x => x.mint), ['a', 'b', 'c']);
});
t('cooldown banned tanpa reset minimum 10 menit', () => {
  const err = { status: 429, errorCode: 'RATE_LIMIT_BANNED', message: 'account is temporarily banned' };
  assert.ok(isRateBanned(err));
  assert.equal(cooldownMsFor(err, NOW), 600_000);
  const withReset = { ...err, resetAtMs: NOW + 1_800_000 };
  assert.equal(cooldownMsFor(withReset, NOW), 1_800_250);
});
t('miniapp PAPER sub menu Utama/Alert/Orders + fallback salin HTTP', () => {
  assert.match(MINIAPP_PAGE, /EARLY Signal/);
  assert.match(MINIAPP_PAGE, /PAPER/);
  assert.match(MINIAPP_PAGE, /BELUM SIAP LIVE/);
  assert.match(MINIAPP_PAGE, /showTab\('alert'\)/);
  assert.match(MINIAPP_PAGE, /showTab\('orders'\)/);
  assert.match(MINIAPP_PAGE, /Balance paper/);
  assert.match(MINIAPP_PAGE, /PnL realisasi hari ini/);
  assert.match(MINIAPP_PAGE, /Antrean paper/);
  assert.match(MINIAPP_PAGE, /Keputusan agent terakhir/);
  assert.match(MINIAPP_PAGE, /Hasil per band skor/);
  assert.match(MINIAPP_PAGE, /paper hanya band 60-64/);
  assert.match(MINIAPP_PAGE, /quote basi/);
  assert.match(MINIAPP_PAGE, /Alpha Feed/);
  assert.match(MINIAPP_PAGE, /execCommand\('copy'\)/);
  assert.match(MINIAPP_PAGE, /Salin CA/);
  assert.match(MINIAPP_PAGE, /class="caText"/);
  assert.match(MINIAPP_PAGE, /user-select:text/);
  assert.match(MINIAPP_PAGE, /function pauseRefresh/);
  assert.match(MINIAPP_PAGE, /if\(refreshPaused\|\|copyManual\)return/);
  assert.match(MINIAPP_PAGE, /CA tersalin/);
  assert.match(MINIAPP_PAGE, /tekan lama lalu Salin/);
  const s = freshState(CONFIG);
  const sum = summaryText(s, CONFIG);
  assert.match(sum, /Mode: PAPER · BELUM SIAP LIVE/);
  assert.match(sum, /Balance\/equity:/);
  assert.match(sum, /PnL total:.*realisasi hari ini:/);
  assert.match(sum, /WR:.*expectancy:/);
  assert.match(sum, /Alert:.*dievaluasi unik:.*evaluasi.*siklus:/);
  assert.match(sum, /monitor TP\/SL 15dtk/);
  assert.doesNotMatch(sum, /Definisi|Denominator|Tolak terbanyak|Bukan rekomendasi/);
  assert.ok(sum.split('\n').length <= 12);
  assert.match(sum, /Early Signal Paper-7/);
  assert.match(sum, /Filter paper-7: skor 60-64 · bot 20-<35% · vol1h <\$100K · prioritas <40 \(hipotesis 105 trade paper-6, belum edge\) · alert >=45/);
  assert.match(sum, /Band: 45-59 alert 0 paperTertutup 0/);
  assert.match(sum, /60-64 alert 0 paperTertutup 0/);
  const m = parseInfoSecurity(info, sec);
  const score = scoreCandidate(cand, m, { organicScore: 62 });
  const risk = riskAnalysis(cand, m, score, CONFIG);
  const line = alertLine({ at: NOW, mint: cand.mint, symbol: cand.symbol, score,
    agent: agentDecision({ score, metrics: m, cfg: CONFIG }),
    conviction: convictionLabel(score.total), risk, thesis: thesisText(score, risk, m),
    jupiter: { organicScore: 62, organicVolumeShare1hPct: null, numOrganicBuyers1h: null, numTraders1h: null },
    outcome: newOutcome(7575, NOW),
    metrics: { marketCapUsd: 7575, priceUsd: 0.0000075753, liquidityUsd: 7545, ageMin: 12, discoveryPriority: 80,
      smartWallets: 0, renownedWallets: 0, buyPressurePct: 60, scanVolumeUsd: 22422,
      holders: 120, bundlerPct: 15.4, top10Pct: 21.6, devPct: 0, botDegenCount: null,
      botDegenPct: null, isWashTrading: null, clusterProxyWallets: 27 } });
  for (const k of ['EARLY Signal', 'Alpha Feed', 'First Early Catch', 'MCap', 'Price',
    'Liquidity', 'Detected', 'Token age', 'Smart wallets', 'Buy pressure', 'Scan volume',
    'Risk Analysis', 'Snipers', 'Insider', 'Bundled', 'Thesis', 'CA', 'Agent:', 'band']) assert.match(line, new RegExp(k), k);
  assert.equal(publicState(s, CONFIG).mode, 'PAPER');
  assert.equal(publicState(s, CONFIG).paper.equitySol, CONFIG.paper.capitalSol);
});
t('tidak ada jalur live/wallet/signing/swap transaction di src aktif', () => {
  const active = ['index.js', 'gmgn.js', 'play.js', 'paper.js', 'miniapp.js', 'config.js', 'env.js', 'jupiter.js', 'outcome.js', 'agent.js', 'poolalert.js', 'analysis.js'];
  for (const f of active) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!/swap\/v1\/swap|signTransaction|privateKey|Keypair|sendTransaction/i.test(src), f);
  }
  for (const f of readdirSync(new URL('../src/', import.meta.url))) {
    if (!active.includes(f)) {
      const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
      assert.match(src, /stub kosong/, f);
    }
  }
});
t('budget request config muat siklus', () => {
  const d = CONFIG.discovery;
  const req = 1 + d.rankQueries.length + d.infoChecksPerCycle * 2;
  assert.equal(req, 15);
  assert.equal(d.infoChecksPerCycle, 6);
  assert.equal(CONFIG.paper.maxPositions, 5);
  assert.ok(req * d.gmgnPacingMs <= d.cycleSec * 1000);
  assert.equal(gmgnStatus({}).enabled, false);
});

const jsonRes = (payload, status = 200, headers = {}) => ({
  ok: status < 400, status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => payload,
});
await ta('discovery trenches+rank dedupe, format nyata', async () => {
  _resetGmgnForTest();
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), method: opts.method, body: opts.body });
    if (String(url).includes('/v1/trenches')) {
      return jsonRes({ code: 0, data: { new_creation: [
        { address: 'MintA', symbol: 'A', name: 'A Cat', market_cap: 50000, liquidity: 9000,
          holder_count: 150, volume_24h: 80000, created_timestamp: Math.floor(NOW / 1000) - 900 }],
        completed: [] } });
    }
    return jsonRes({ code: 0, data: { rank: [
      { address: 'MintA', symbol: 'A', name: 'A Cat', market_cap: 52000, liquidity: 9500,
        holder_count: 160, volume: 40000, creation_timestamp: Math.floor(NOW / 1000) - 900 },
      { address: 'MintB', symbol: 'B', name: 'B', market_cap: 90000, liquidity: 12000,
        holder_count: 300, volume: 30000, creation_timestamp: Math.floor(NOW / 1000) - 1800 },
      { address: 'MintWash', symbol: 'W', name: 'W', market_cap: 5000, liquidity: 6000,
        holder_count: 80, volume: 20000, creation_timestamp: Math.floor(NOW / 1000) - 1800 }] } });
  };
  const { candidates, meta } = await fetchDiscovery(CONFIG, NOW,
    { env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true });
  assert.equal(meta.requests, 3);
  assert.equal(meta.unique, 3);
  assert.equal(candidates.length, 3);
  // Prioritas agent volume naik/token muda, bukan absolut:
  // MintWash volume absolut terkecil tapi turnover vol/MC
  // tertinggi, jadi naik di atas MintB yang absolutnya lebih besar.
  assert.deepEqual(candidates.map(c => c.mint), ['MintA', 'MintWash', 'MintB']);
  assert.ok(candidates.every(c => Number.isFinite(c.discoveryPriority)));
  assert.equal(candidates.find(c => c.mint === 'MintA').volume5mUsd, 40000);
  assert.equal(candidates.find(c => c.mint === 'MintA').volume1hUsd, 40000);
  const a = candidates.find(c => c.mint === 'MintA');
  assert.ok(a.sources.length >= 2);
  assert.equal(calls[0].method, 'POST');
});
await ta('429 banned: tidak retry, cooldown 10 menit, request berikutnya nol', async () => {
  _resetGmgnForTest();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonRes({ code: 429, error: 'RATE_LIMIT_BANNED',
      message: 'account is temporarily banned due to repeated rate limit violations' }, 429);
  };
  const r1 = await fetchInfoSecurity('MintA', CONFIG,
    { env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true });
  assert.equal(calls, 1);
  assert.equal(r1.requests, 1);
  assert.ok(r1.cooldownSec >= 590);
  const r2 = await fetchInfoSecurity('MintB', CONFIG,
    { env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true });
  assert.equal(calls, 1); // nol request selama cooldown
  assert.equal(r2.skipped, 'backoff');
  assert.equal(r2.requests, 0);
  _resetGmgnForTest();
});
await ta('info+security sukses dua request', async () => {
  _resetGmgnForTest();
  const fetchImpl = async (url) => String(url).includes('/token/info')
    ? jsonRes({ code: 0, data: info }) : jsonRes({ code: 0, data: sec });
  const r = await fetchInfoSecurity('MintA', CONFIG,
    { env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true });
  assert.equal(r.requests, 2);
  assert.equal(r.info.holder_count, 120);
  assert.equal(r.sec.renounced_mint, 1);
});


t('jupiter parse format resmi + gerbang sampah', () => {
  const j = parseJupiterToken({ id: 'MintA', organicScore: 62.5, organicScoreLabel: 'medium',
    isVerified: false, liquidity: 38000, holderCount: 900,
    audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true,
      topHoldersPercentage: 18.2, devBalancePercentage: 0 } });
  assert.equal(j.organicScore, 62.5);
  assert.equal(j.isSus, null); // absen = tidak terflag, bukan bersih
  assert.deepEqual(jupiterGateReasons(j, CONFIG), []); // isVerified false bukan tolak
  assert.deepEqual(jupiterGateReasons(null, CONFIG), []); // tidak terindeks label/penalti, bukan fatal
  const sus = parseJupiterToken({ id: 'MintB', organicScore: 10, liquidity: 1000,
    audit: { isSus: true, mintAuthorityDisabled: false, topHoldersPercentage: 55,
      devBalancePercentage: 82.4 } });
  const r = jupiterGateReasons(sus, CONFIG);
  for (const k of ['jupiter_is_sus', 'jupiter_mint_authority_aktif',
    'jupiter_dev_balance_besar', 'jupiter_likuiditas_rendah']) assert.ok(r.includes(k), k);
  const topHeavy = parseJupiterToken({ id: 'MintTop', organicScore: 80, liquidity: 50000,
    audit: { topHoldersPercentage: 61, devBalancePercentage: 1 } });
  assert.ok(jupiterGateReasons(topHeavy, CONFIG).includes('jupiter_top_holders_besar'));
  assert.ok(!r.includes('jupiter_organic_rendah'));
});
await ta('jupiter batch 1 request banyak mint, keyless tanpa header key', async () => {
  _resetJupiterForTest();
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url: String(url), headers: opts.headers };
    return jsonRes([{ id: 'MintA', organicScore: 70, liquidity: 50000, audit: {} }]);
  };
  const r = await fetchJupiterTokens(['MintA', 'MintB', 'MintA'], CONFIG,
    { env: {}, fetchImpl });
  assert.equal(r.requests, 1);
  assert.match(seen.url, /query=MintA,MintB/);
  assert.equal(seen.headers['x-api-key'], undefined);
  assert.equal(r.byMint.get('MintA').organicScore, 70);
  assert.equal(r.byMint.has('MintB'), false);
});
await ta('jupiter 429 cooldown, request berikutnya nol', async () => {
  _resetJupiterForTest();
  let calls = 0;
  const fetchImpl = async () => { calls += 1;
    return jsonRes({ message: 'Rate limit exceeded' }, 429); };
  const r1 = await fetchJupiterTokens(['MintA'], CONFIG, { env: {}, fetchImpl });
  assert.equal(calls, 1);
  assert.match(r1.error, /429/);
  const r2 = await fetchJupiterTokens(['MintA'], CONFIG, { env: {}, fetchImpl });
  assert.equal(calls, 1);
  assert.equal(r2.skipped, 'backoff');
  _resetJupiterForTest();
});


t('gmgn cluster/wash/bot/dev field nyata + wash fatal, sisanya risk', () => {
  const dirty = structuredClone(info);
  dirty.stat = { ...dirty.stat, bot_degen_count: 900, bot_degen_rate: 0.72,
    top_entrapment_trader_percentage: 0.55, top_rat_trader_percentage: 0.02,
    fresh_wallet_rate: 0.1, creator_created_count: 450 };
  dirty.wallet_tags_stat = { bundler_wallets: 800, rat_trader_wallets: 9, creator_wallets: 3,
    sniper_wallets: 20, fresh_wallets: 1000 };
  const m = parseInfoSecurity(dirty, sec);
  assert.equal(m.botDegenCount, 900);
  assert.equal(m.botDegenPct, 72);
  assert.equal(m.clusterProxyWallets, 812);
  const r = gateReasons({ ...cand, isWashTrading: true }, m, CONFIG, NOW);
  assert.ok(r.includes('gmgn_wash_trading') && r.includes('bot_besar'));
  const risk = riskAnalysis(cand, m, scoreCandidate(cand, m, null), CONFIG);
  assert.ok(risk.flags.some(x => x.includes('bot')));
  // wash absen = unmeasured, tidak menolak sendiri
  const clean = parseInfoSecurity(info, sec);
  assert.equal(clean.clusterProxyWallets, 27);
  assert.ok(!gateReasons(cand, clean, CONFIG, NOW).includes('gmgn_wash_trading'));
});
t('jupiter organic share + buyers kondisional, organicScore0 maks 74', () => {
  // Format nyata: stats1h.numOrganicBuyers ada di sebagian respons
  // (SOL) dan absen di token lain (NVDA 22 Des 2026).
  const j = parseJupiterToken({ id: 'MintC', organicScore: 40, liquidity: 20000, audit: {},
    stats1h: { buyVolume: 10000, sellVolume: 10000, buyOrganicVolume: 100,
      sellOrganicVolume: 100, numTraders: 608, numNetBuyers: 120,
      numBuys: 900, numSells: 700 } });
  assert.equal(j.organicVolumeShare1hPct, 1);
  assert.equal(j.numOrganicBuyers1h, null); // absen = tidak terukur, bukan 0/rasio
  assert.equal(j.numTraders1h, 608);
  assert.equal(j.numNetBuyers1h, 120);
  assert.deepEqual(jupiterGateReasons(j, CONFIG), []); // share/buyers tidak menolak
  const lowScore = parseJupiterToken({ id: 'MintLow', organicScore: 24.9, liquidity: 20000, audit: {},
    stats1h: { buyVolume: 10000, sellVolume: 10000, buyOrganicVolume: 9000,
      sellOrganicVolume: 9000, numTraders: 500 } });
  assert.deepEqual(jupiterGateReasons(lowScore, CONFIG), []);
  assert.ok(scoreCandidate(cand, parseInfoSecurity(info, sec), lowScore).total
    < scoreCandidate(cand, parseInfoSecurity(info, sec), { organicScore: 90 }).total);
  const zeroOrganic = scoreCandidate(cand, parseInfoSecurity(info, sec),
    { organicScore: 0, devBalancePct: 0, topHoldersPct: 10, liquidityUsd: 50000 });
  assert.ok(zeroOrganic.total <= 74, `organic0 skor ${zeroOrganic.total}`);
  assert.notEqual(convictionLabel(zeroOrganic.total), 'High Conviction');
  const noStats = parseJupiterToken({ id: 'MintD', organicScore: 40, liquidity: 20000, audit: {} });
  assert.equal(noStats.organicVolumeShare1hPct, null); // unmeasured
  assert.deepEqual(jupiterGateReasons(noStats, CONFIG), []);
});

t('entry pm2 fork: main jalan walau argv1 ProcessContainerFork', () => {
  // Bug deploy 22 Des 2026: pm2 online, log kosong, port 8795 refused
  // karena guard import.meta.url tidak cocok di bawah pm2 fork.
  assert.equal(isMainEntry(['node', '/usr/lib/node_modules/pm2/lib/ProcessContainerFork.js'], {}), true);
  assert.equal(isMainEntry(['node', '/home/ubuntu/obicle-paper/src/index.js'], { pm_id: '27' }), true);
  assert.equal(isMainEntry(['node', '/home/hatch/workspace/pullback-volmoderat/test/run.js'], {}), false);
});


t('hasil alert: TP dulu, SL dulu, selesai 24jam, tidak terukur', () => {
  const mk = (mcap) => ({ mint: 'M' + mcap, at: NOW, outcome: newOutcome(mcap, NOW) });
  const tp = mk(100000);
  assert.equal(updateOutcome(tp, 110000, CONFIG, NOW + 300000), 'berjalan');
  assert.equal(updateOutcome(tp, 131000, CONFIG, NOW + 600000), 'tp_dulu');
  assert.ok(Math.abs(tp.outcome.maxPct - 31) < 1e-9);
  const sl = mk(100000);
  assert.equal(updateOutcome(sl, 79000, CONFIG, NOW + 300000), 'sl_dulu');
  const done = mk(100000);
  updateOutcome(done, 105000, CONFIG, NOW + 3600000);
  assert.equal(updateOutcome(done, 103000, CONFIG, NOW + 24 * 3600000), 'selesai_24h');
  assert.equal(newOutcome(null, NOW).status, 'tidak_terukur');
  const stats = outcomeStats([tp, sl, done, mk(null)], CONFIG);
  assert.equal(stats.tp, 1); assert.equal(stats.sl, 1); assert.equal(stats.selesai, 1);
  assert.equal(stats.tidakTerukur, 1);
  assert.ok(Math.abs(stats.expectancyGrossPct - (30 - 20 + 3) / 3) < 1e-9);
});
t('hasil alert: mint berjalan masuk batch, basi ditutup jujur', () => {
  const a = { mint: 'MintOpen', at: NOW, outcome: newOutcome(50000, NOW) };
  const b = { mint: 'MintDone', at: NOW, outcome: newOutcome(50000, NOW) };
  updateOutcome(b, 70000, CONFIG, NOW + 300000);
  assert.deepEqual(openOutcomeMints([a, b], CONFIG, NOW + 600000), ['MintOpen']);
  assert.deepEqual(openOutcomeMints([a], CONFIG, NOW + 600000, new Set(['MintOpen'])), []);
  // Belum pernah dicek (checks 0) lewat horizon = tidak terukur,
  // bukan selesai 0% yang menggelembungkan expectancy.
  assert.equal(closeStaleOutcomes([a], CONFIG, NOW + 25 * 3600000), 1);
  assert.equal(a.outcome.status, 'tidak_terukur');
  const c = { mint: 'MintStale', at: NOW, outcome: newOutcome(50000, NOW) };
  updateOutcome(c, 51000, CONFIG, NOW + 300000);
  assert.equal(closeStaleOutcomes([c], CONFIG, NOW + 25 * 3600000), 1);
  assert.equal(c.outcome.status, 'selesai_24h');
  assert.equal(c.outcome.staleClose, true);
  // Rotasi batch: yang paling lama tidak dicek duluan, supaya
  // alert terbaru tidak kelaparan saat alert berjalan >96.
  const many = Array.from({ length: 120 }, (_, i) => ({
    mint: 'Mint' + i, at: NOW, outcome: newOutcome(50000, NOW) }));
  for (let i = 0; i < 96; i++) updateOutcome(many[i], 50000, CONFIG, NOW + 120000);
  const batch = openOutcomeMints(many, CONFIG, NOW + 240000).slice(0, 96);
  assert.ok(batch.includes('Mint119')); // terbaru yang belum dicek masuk
  assert.ok(!batch.includes('Mint95')); // baru dicek gantian ke belakang
  const old = normalizeState({ version: 'early-signal-paper-5', alerts: [{ mint: 'MintOld', at: NOW }], gmgnCooldownUntil: NOW + 600000 }, CONFIG);
  assert.equal(old.version, 'early-signal-paper-7');
  assert.equal(old.alerts.length, 0); // sampel lama dibuang total
});


t('paper ledger: entry quote+sell-probe, TP bersih, cash/equity rekonsiliasi', () => {
  const s = freshState(CONFIG);
  const alert = { mint: 'MintPaper', symbol: 'PAPER', name: 'Paper', score: { total: 61 },
    conviction: 'Moderate', metrics: { priceUsd: 0.001, marketCapUsd: 50000 } };
  const r = openPaperPosition(s, alert, { outAmount: '1000000000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  assert.equal(r.opened, true);
  assert.ok(Math.abs(s.paper.cashSol - (1 - 0.0505)) < 1e-12);
  assert.equal(paperEntryCheck(s, 'MintPaper', CONFIG), 'sudah_ada_posisi');
  const m = markPaperPosition(s, r.position, { outAmount: '68000000' }, CONFIG, NOW + 600000);
  assert.equal(m.closed, true);
  assert.equal(m.order.closeReason, 'tp');
  assert.ok(m.order.returnPct >= 30);
  const ps = paperStats(s, CONFIG, NOW + 600000);
  assert.equal(ps.closedCount, 1);
  assert.ok(Math.abs(ps.equitySol - (1 + ps.realizedPnlSol)) < 1e-12);
  assert.ok(Math.abs(ps.totalPnlSol - ps.realizedPnlSol) < 1e-12);
});
t('paper ledger: SL gap apa adanya, time-stop, cap 5, probe jelek ditolak', () => {
  const s = freshState(CONFIG);
  const mk = (mint) => ({ mint, symbol: mint, score: { total: 50 }, metrics: {} });
  const bad = openPaperPosition(s, mk('MintBad'), { outAmount: '1000' },
    { outAmount: '20000000' }, CONFIG, NOW); // probe 40% size <70%
  assert.equal(bad.opened, false); assert.equal(bad.reason, 'sell_probe_jelek');
  const a = openPaperPosition(s, mk('MintGap'), { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  const gap = markPaperPosition(s, a.position, { outAmount: '5000000' }, CONFIG, NOW + 120000);
  assert.equal(gap.order.closeReason, 'sl');
  assert.ok(gap.order.returnPct < -80); // bukan dipaksa -20
  const b = openPaperPosition(s, mk('MintTime'), { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  const ts = markPaperPosition(s, b.position, { outAmount: '51000000' }, CONFIG, NOW + 24 * 3600000);
  assert.equal(ts.order.closeReason, 'time_stop');
  for (const mint of ['Mint1', 'Mint2', 'Mint3', 'Mint4', 'Mint5']) {
    assert.equal(openPaperPosition(s, mk(mint), { outAmount: '1000' },
      { outAmount: '49000000' }, CONFIG, NOW).opened, true);
  }
  assert.equal(s.paper.positions.length, 5);
  assert.equal(paperEntryCheck(s, 'Mint6', CONFIG), 'cap_posisi');
});
await ta('jupiter quote format resmi + entry/monitor paper via quote', async () => {
  _resetJupiterForTest();
  assert.equal(parseJupiterQuote({ inAmount: '50000000', outAmount: '123', priceImpactPct: '0.1' }).outAmount, '123');
  assert.equal(parseJupiterQuote({ inAmount: 'x', outAmount: '123' }), null);
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const u = new URL(String(url));
    const input = u.searchParams.get('inputMint');
    if (input === SOL_MINT) return jsonRes({ inputMint: SOL_MINT, outputMint: 'MintQ',
      inAmount: '50000000', outAmount: '1000000000', priceImpactPct: '0.2' });
    // sell-probe pertama 49jt lamports, exit berikutnya 68jt (TP)
    const n = urls.filter(x => x.includes('inputMint=MintQ')).length;
    return jsonRes({ inputMint: 'MintQ', outputMint: SOL_MINT,
      inAmount: '1000000000', outAmount: n === 1 ? '49000000' : '68000000', priceImpactPct: '0.2' });
  };
  const s = freshState(CONFIG);
  const alert = { mint: 'MintQ', symbol: 'Q', score: { total: 62 }, metrics: { buyVolume5mUsd: 1000, sellVolume5mUsd: 800, volume5mUsd: 1800, swaps5m: 20, liquidityUsd: 10000, botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 } };
  const opened = await tryPaperEntry(s, alert, CONFIG, { env: {}, fetchImpl }, NOW);
  assert.equal(opened.status, 'dibuka');
  assert.equal(s.paper.positions.length, 1);
  assert.match(urls[0], /swap\/v1\/quote/);
  assert.match(urls[0], /amount=50000000/);
  _resetMonitorForTest();
  const closed = await monitorPaper(s, CONFIG, { env: {}, fetchImpl }, NOW + 15000);
  assert.equal(closed.closed, 1);
  assert.equal(s.paper.orders[0].closeReason, 'tp');
  // quote gagal: tidak entry, tidak dikarang
  const fail = await tryPaperEntry(s, { mint: 'MintFail', symbol: 'F', score: { total: 62 }, metrics: { buyVolume5mUsd: 1000, sellVolume5mUsd: 800, volume5mUsd: 1800, swaps5m: 20, liquidityUsd: 10000, botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 } },
    CONFIG, { env: {}, fetchImpl: async () => jsonRes({ error: 'no route' }, 400) }, NOW);
  assert.equal(fail.status, 'antre_retry');
  assert.equal(s.paper.positions.length, 0);
  _resetJupiterForTest();
});

t('denominator unik persisten + staleness quote posisi', () => {
  const s = freshState(CONFIG);
  assert.equal(rememberMint(s, 'seenMints', 'MintA', CONFIG), true);
  assert.equal(rememberMint(s, 'seenMints', 'MintA', CONFIG), false);
  assert.equal(s.seenMints.length, 1);
  const alert = { mint: 'MintStale', symbol: 'STALE', score: { total: 60 }, metrics: {} };
  const opened = openPaperPosition(s, alert, { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  assert.equal(CONFIG.paper.monitorSec, 15);
  assert.equal(paperStats(s, CONFIG, NOW + 44000).stalePositionCount, 0);
  const ps = paperStats(s, CONFIG, NOW + (CONFIG.paper.quoteStaleSec + 1) * 1000);
  assert.equal(ps.stalePositionCount, 1);
  assert.ok(ps.oldestQuoteAgeSec > CONFIG.paper.quoteStaleSec);
  const pub = publicState(s, CONFIG, NOW + (CONFIG.paper.quoteStaleSec + 1) * 1000);
  assert.equal(pub.positions[0].quoteStale, true);
});
await ta('monitor TP/SL 15 detik: throttle, single-flight, backoff, 429 cooldown', async () => {
  _resetJupiterForTest(); _resetMonitorForTest();
  const s = freshState(CONFIG);
  const mk = (mint) => ({ mint, symbol: mint, score: { total: 70 }, metrics: {} });
  openPaperPosition(s, mk('MintMon1'), { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  openPaperPosition(s, mk('MintMon2'), { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  let calls = 0;
  const failFetch = async () => { calls += 1; return jsonRes({ error: 'no route' }, 400); };
  // Cek pertama: 2 posisi, quote gagal, posisi tetap terbuka,
  // backoff retry 15 detik, PnL tidak dikarang.
  const r1 = await runPositionMonitor(s, CONFIG,
    { env: {}, fetchImpl: failFetch, now: NOW + 15000, noSave: true });
  assert.equal(r1.closed, 0); assert.equal(calls, 2);
  assert.equal(s.paper.positions.length, 2);
  assert.equal(s.paper.orders.length, 0);
  assert.equal(s.counters.paperMonitorRuns, 1);
  assert.equal(s.paper.positions[0].nextExitQuoteAt, NOW + 30000);
  // 5 detik kemudian: throttle, nol request tambahan.
  const r2 = await runPositionMonitor(s, CONFIG,
    { env: {}, fetchImpl: failFetch, now: NOW + 20000, noSave: true });
  assert.equal(r2.skipped, 'throttle_monitor'); assert.equal(calls, 2);
  // Single-flight: dua monitor bersamaan hanya satu yang quote.
  _resetMonitorForTest();
  let release;
  const slowFetch = () => new Promise(res => {
    release = () => res(jsonRes({ inputMint: 'x', outputMint: SOL_MINT,
      inAmount: '1000', outAmount: '49000000' }));
  });
  for (const pos of s.paper.positions) pos.nextExitQuoteAt = null;
  const p1 = monitorPaper(s, CONFIG, { env: {}, fetchImpl: slowFetch }, NOW + 60000);
  const p2 = monitorPaper(s, CONFIG, { env: {}, fetchImpl: slowFetch }, NOW + 60000);
  assert.equal((await p2).skipped, 'monitor_masih_jalan');
  release();
  // posisi kedua quote berikutnya memakai slowFetch lagi
  await new Promise(r => setTimeout(r, 10));
  release();
  assert.equal((await p1).closed, 0);
  assert.equal(s.paper.positions[0].exitQuoteFailures, 0); // sukses reset backoff
  // 429: cooldown bersama, posisi berikutnya tidak dicoba,
  // kegagalan tidak dihitung per posisi selama cooldown.
  _resetJupiterForTest(); _resetMonitorForTest();
  let calls429 = 0;
  const fetch429 = async () => { calls429 += 1;
    return { ok: false, status: 429, headers: { get: () => null },
      json: async () => ({ error: 'rate limited' }) }; };
  const r429 = await runPositionMonitor(s, CONFIG,
    { env: {}, fetchImpl: fetch429, now: NOW + 120000, noSave: true });
  assert.equal(calls429, 1); // berhenti di posisi pertama
  assert.equal(s.paper.positions.length, 2);
  const failedBefore = s.counters.paperExitQuoteFailed;
  _resetMonitorForTest();
  const rCool = await runPositionMonitor(s, CONFIG,
    { env: {}, fetchImpl: fetch429, now: NOW + 135000, noSave: true });
  assert.equal(calls429, 1); // nol request selama cooldown
  assert.equal(s.counters.paperExitQuoteFailed, failedBefore);
  assert.match(s.feed.lastNotice, /jeda/);
  _resetJupiterForTest(); _resetMonitorForTest();
});
await ta('monitor TP/SL 15 detik: 5 posisi = maks 5 quote exit', async () => {
  _resetJupiterForTest(); _resetMonitorForTest();
  const s = freshState(CONFIG);
  for (let i = 1; i <= 5; i++) {
    const r = openPaperPosition(s,
      { mint: 'MintMon5_' + i, symbol: 'MON5_' + i, score: { total: 70 }, metrics: {} },
      { outAmount: '1000' }, { outAmount: '49000000' }, CONFIG, NOW);
    assert.equal(r.opened, true);
  }
  assert.equal(paperEntryCheck(s, 'MintMon5_6', CONFIG), 'cap_posisi');
  let calls = 0;
  const fetchImpl = async () => { calls += 1;
    return jsonRes({ inputMint: 'x', outputMint: SOL_MINT,
      inAmount: '1000', outAmount: '49000000' }); };
  const r = await runPositionMonitor(s, CONFIG,
    { env: {}, fetchImpl, now: NOW + 15000, noSave: true });
  assert.equal(r.closed, 0);
  assert.equal(calls, 5);
  assert.equal(s.paper.positions.length, 5);
  _resetJupiterForTest(); _resetMonitorForTest();
});
await ta('antrean paper prioritas skor + retry quote gagal + kedaluwarsa', async () => {
  _resetJupiterForTest();
  const s = freshState(CONFIG);
  const confirmMetrics = { buyVolume5mUsd: 1000, sellVolume5mUsd: 800,
    volume5mUsd: 1800, swaps5m: 20, liquidityUsd: 10000,
    botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 };
  const watchOnly = { mint: 'MintWatchQ', symbol: 'WATCH', score: { total: 50 },
    agent: agentDecision({ score: { total: 50 }, metrics: confirmMetrics, cfg: CONFIG }),
    metrics: confirmMetrics };
  assert.equal(enqueuePaper(s, watchOnly, CONFIG, NOW, 'alert_baru'), null);
  assert.equal(watchOnly.paper.status, 'alert_saja'); // 45-59 tidak antre
  const low = { mint: 'MintLowQ', symbol: 'LOW', score: { total: 62 },
    agent: agentDecision({ score: { total: 62 }, metrics: confirmMetrics, cfg: CONFIG }),
    metrics: confirmMetrics };
  const high = { mint: 'MintHighQ', symbol: 'HIGH', score: { total: 64 },
    agent: agentDecision({ score: { total: 64 }, metrics: confirmMetrics, cfg: CONFIG }),
    metrics: confirmMetrics };
  enqueuePaper(s, low, CONFIG, NOW, 'cap_posisi');
  enqueuePaper(s, high, CONFIG, NOW + 1000, 'cap_posisi');
  assert.deepEqual(s.paper.queue.map(x => x.alert.mint), ['MintHighQ', 'MintLowQ']);
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.searchParams.get('inputMint') === SOL_MINT) {
      return jsonRes({ inputMint: SOL_MINT, outputMint: u.searchParams.get('outputMint'),
        inAmount: '50000000', outAmount: '1000000000' });
    }
    return jsonRes({ inputMint: u.searchParams.get('inputMint'), outputMint: SOL_MINT,
      inAmount: '1000000000', outAmount: '49000000' });
  };
  const budget = { attempts: 0 };
  const opened = await processPaperQueue(s, CONFIG, { env: {}, fetchImpl }, NOW + 2000,
    () => true, budget);
  assert.equal(opened, 2); // maks 2 percobaan entry/siklus, urut skor
  assert.deepEqual(s.paper.positions.map(x => x.mint), ['MintHighQ', 'MintLowQ']);
  // Quote gagal: tetap antre retry, bukan hilang/cooldown alert.
  const failAlert = { mint: 'MintRetry', symbol: 'RETRY', score: { total: 62 },
    agent: agentDecision({ score: { total: 62 }, metrics: confirmMetrics, cfg: CONFIG }),
    metrics: confirmMetrics };
  enqueuePaper(s, failAlert, CONFIG, NOW + 3000, 'alert_baru');
  await processPaperQueue(s, CONFIG,
    { env: {}, fetchImpl: async () => jsonRes({ error: 'no route' }, 400) },
    NOW + 4000, () => true, { attempts: 0 });
  assert.equal(s.paper.queue.length, 1);
  assert.equal(s.paper.queue[0].attempts, 1);
  assert.equal(failAlert.paper.status, 'antre_retry');
  assert.equal(prunePaperQueue(s, CONFIG,
    NOW + (CONFIG.paper.queueExpiryMin + 1) * 60_000), 1);
  assert.equal(failAlert.paper.status, 'antre_kedaluwarsa');
  _resetJupiterForTest();
});
await ta('race reset: quote selesai sesudah reset tidak mutasi', async () => {
  _resetJupiterForTest();
  const s = freshState(CONFIG);
  const alert = { mint: 'MintRace', symbol: 'RACE', score: { total: 62 }, metrics: { buyVolume5mUsd: 1000, sellVolume5mUsd: 800, volume5mUsd: 1800, swaps5m: 20, liquidityUsd: 10000, botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 } };
  const r = await tryPaperEntry(s, alert, CONFIG, { env: {},
    fetchImpl: async () => jsonRes({ inputMint: SOL_MINT, outputMint: 'MintRace',
      inAmount: '50000000', outAmount: '1000000000' }) }, NOW, () => false);
  assert.equal(r.status, 'dibatalkan_reset');
  assert.equal(s.paper.positions.length, 0);
  assert.equal(s.paper.cashSol, CONFIG.paper.capitalSol);
  _resetJupiterForTest();
});


t('agent paper-7: alert >=45, paper hanya filter+konfirmasi', () => {
  const m = parseInfoSecurity(info, sec);
  const paperMetrics = { ...m, botDegenPct: 25, discoveryPriority: 30 };
  const gateSkip = agentDecision({ metrics: paperMetrics, cfg: CONFIG,
    gateReasons: ['bundler_besar'] });
  assert.equal(gateSkip.action, 'skip');
  assert.equal(gateSkip.score, null); // sampah tidak diselamatkan skor
  assert.deepEqual(gateSkip.reasons, ['bundler_besar']);
  const watch = agentDecision({ score: { total: 50 }, metrics: paperMetrics, cfg: CONFIG });
  assert.equal(watch.action, 'alert');
  assert.equal(watch.band, '45-59');
  assert.equal(watch.paperEligible, false);
  const noConfirm = agentDecision({ score: { total: 62 },
    metrics: { ...paperMetrics, swaps5m: 3, sellVolume5mUsd: 0 }, cfg: CONFIG });
  assert.equal(noConfirm.action, 'alert');
  assert.equal(noConfirm.paperEligible, false);
  assert.ok(noConfirm.reasons.includes('konfirmasi_swaps5m_kurang'));
  assert.ok(noConfirm.reasons.includes('konfirmasi_sell5m_kosong'));
  for (const score of [60, 64]) {
    const paper = agentDecision({ score: { total: score }, metrics: paperMetrics, cfg: CONFIG });
    assert.equal(paper.action, 'paper');
    assert.equal(paper.band, '60-64');
    assert.equal(paper.paperEligible, true);
  }
  // Tiap batas filter menolak paper tapi alert tetap jalan.
  const cases = [
    [{ total: 59 }, paperMetrics, 'skor_di_bawah_60_alert_saja'],
    [{ total: 65 }, paperMetrics, 'skor_di_atas_64_alert_saja'],
    [{ total: 80 }, paperMetrics, 'skor_di_atas_64_alert_saja'],
    [{ total: 62 }, { ...paperMetrics, botDegenPct: 19.9 }, 'bot_degen_di_luar_20_35'],
    [{ total: 62 }, { ...paperMetrics, botDegenPct: 35 }, 'bot_degen_di_luar_20_35'],
    [{ total: 62 }, { ...paperMetrics, botDegenPct: null }, 'bot_degen_tidak_terukur'],
    [{ total: 62 }, { ...paperMetrics, volume1hUsd: 100000 }, 'vol1h_100k_atau_lebih'],
    [{ total: 62 }, { ...paperMetrics, volume1hUsd: null }, 'vol1h_tidak_terukur'],
    [{ total: 62 }, { ...paperMetrics, discoveryPriority: 40 }, 'prioritas_discovery_40_atau_lebih'],
    [{ total: 62 }, { ...paperMetrics, discoveryPriority: null }, 'prioritas_discovery_tidak_terukur'],
  ];
  for (const [score, metrics, reason] of cases) {
    const d = agentDecision({ score, metrics, cfg: CONFIG });
    assert.equal(d.action, 'alert', reason);
    assert.equal(d.paperEligible, false, reason);
    assert.ok(d.reasons.includes(reason), reason);
  }
  assert.equal(paperFilter({ total: 62 },
    { ...paperMetrics, botDegenPct: 20, volume1hUsd: 99999,
      discoveryPriority: 39.9 }, CONFIG).ok, true);
  assert.equal(liveConfirmation(paperMetrics, CONFIG).ok, true);
  assert.equal(scoreBand(45), '45-59');
  assert.equal(scoreBand(60), '60-64');
  assert.equal(scoreBand(65), '65-74');
  assert.equal(scoreBand(75), '>=75');
  assert.equal(agentDecision({ score: { total: 62 }, metrics: paperMetrics,
    cfg: CONFIG, cooldown: true }).action, 'skip');
});
t('discovery prioritas: token muda volume naik mengalahkan volume absolut tua', () => {
  const young = { mint: 'Young', marketCapUsd: 50000, liquidityUsd: 10000,
    createdAt: NOW - 15 * 60000, sources: ['rank5m', 'rank1h'],
    volume5mUsd: 10000, volume1hUsd: 20000, intervalVolumeUsd: 20000 };
  const oldHuge = { mint: 'OldHuge', marketCapUsd: 500000, liquidityUsd: 50000,
    createdAt: NOW - 20 * 3600000, sources: ['rank5m', 'rank1h'],
    volume5mUsd: 100000, volume1hUsd: 2000000, intervalVolumeUsd: 2000000 };
  assert.ok(discoveryPriority(young, NOW).score
    > discoveryPriority(oldHuge, NOW).score);
  assert.equal(discoveryPriority(young, NOW).paceRatio, 6);
  const row5 = parseDiscoveryRow({ address: 'Mint5', volume: 1234 }, 'rank5m');
  assert.equal(row5.volume5mUsd, 1234);
  assert.equal(row5.volume1hUsd, null); // jendela tidak dikarang
  const row1 = parseDiscoveryRow({ address: 'Mint1', volume: 5678 }, 'rank1h');
  assert.equal(row1.volume1hUsd, 5678);
  assert.equal(row1.volume5mUsd, null);
});
t('keputusan agent tercatat + hasil dipisah per band skor', () => {
  const s = freshState(CONFIG);
  recordDecision(s, { at: NOW, mint: 'MintSkip', symbol: 'SKIP',
    action: 'skip', band: null, score: null, reasons: ['bot_besar'] }, CONFIG);
  recordDecision(s, { at: NOW, mint: 'MintWatch', symbol: 'WATCH',
    action: 'alert', band: '45-59', score: 50,
    reasons: ['skor_45_59_alert_saja'] }, CONFIG);
  assert.equal(s.counters.agentSkips, 1);
  assert.equal(s.counters.agentAlerts, 1);
  assert.equal(publicState(s, CONFIG).decisions.length, 2);
  // Dedupe tampilan: skip identik berulang digabung + repeatCount,
  // alasan berubah tetap baris sendiri; counter/state tidak berubah.
  recordDecision(s, { at: NOW + 120000, mint: 'MintSkip', symbol: 'SKIP',
    action: 'skip', band: null, score: null, reasons: ['bot_besar'] }, CONFIG);
  recordDecision(s, { at: NOW + 240000, mint: 'MintSkip', symbol: 'SKIP',
    action: 'skip', band: null, score: null,
    reasons: ['bot_besar', 'bundler_besar'] }, CONFIG);
  const dd = publicState(s, CONFIG).decisions;
  assert.equal(dd.length, 3);
  assert.equal(dd.find(d => d.mint === 'MintSkip'
    && d.reasons.length === 1).repeatCount, 2);
  assert.equal(s.decisions.length, 4);
  assert.equal(s.counters.agentSkips, 3);
  s.alerts.push(
    { mint: 'MintWatch', at: NOW, score: { total: 50 },
      agent: { band: '45-59' }, outcome: { status: 'tp_dulu', finalPct: 31 } },
    { mint: 'MintMid', at: NOW, score: { total: 62 },
      agent: { band: '60-64' }, outcome: { status: 'sl_dulu', finalPct: -21 } },
    { mint: 'Mint65', at: NOW, score: { total: 70 },
      agent: { band: '65-74' }, outcome: { status: 'berjalan', finalPct: 5 } },
    { mint: 'MintHigh', at: NOW, score: { total: 80 },
      agent: { band: '>=75' }, outcome: { status: 'berjalan', finalPct: 5 } });
  s.paper.orders.push(
    { mint: 'MintMid', score: 62, band: '60-64', pnlSol: -0.01, returnPct: -20, openedAt: NOW, closedAt: NOW },
    { mint: 'MintHigh', score: 80, band: '>=75', pnlSol: 0.015, returnPct: 30, openedAt: NOW, closedAt: NOW });
  const bs = bandStats(s, CONFIG);
  assert.equal(bs['45-59'].alerts, 1);
  assert.equal(bs['45-59'].paperClosed, 0);
  assert.equal(bs['45-59'].alertExpectancyGrossPct, 30);
  assert.equal(bs['60-64'].paperClosed, 1);
  assert.equal(bs['60-64'].paperExpectancyPct, -20);
  assert.equal(bs['>=75'].paperWinRatePct, 100);
  assert.equal(publicState(s, CONFIG).bandStats['60-64'].alertSl, 1);
  assert.equal(bs['65-74'].alerts, 1);
});
await ta('entry guard agent: skor 50, filter gagal, tanpa konfirmasi tidak quote', async () => {
  _resetJupiterForTest();
  const s = freshState(CONFIG);
  let calls = 0;
  const fetchImpl = async () => { calls += 1;
    return jsonRes({ error: 'tidak boleh dipanggil' }, 400); };
  const watch = { mint: 'MintWatchE', symbol: 'W', score: { total: 50 },
    metrics: { buyVolume5mUsd: 1000, sellVolume5mUsd: 800,
      volume5mUsd: 1800, swaps5m: 20, liquidityUsd: 10000,
      botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 } };
  watch.agent = agentDecision({ score: watch.score,
    metrics: watch.metrics, cfg: CONFIG });
  const r1 = await tryPaperEntry(s, watch, CONFIG, { env: {}, fetchImpl }, NOW);
  assert.equal(r1.status, 'alert_saja');
  const noConfirm = { mint: 'MintNoConf', symbol: 'N', score: { total: 62 },
    metrics: { buyVolume5mUsd: 1000, sellVolume5mUsd: 0,
      volume5mUsd: 1000, swaps5m: 20, liquidityUsd: 10000,
      botDegenPct: 25, volume1hUsd: 20000, discoveryPriority: 30 } };
  noConfirm.agent = agentDecision({ score: noConfirm.score,
    metrics: noConfirm.metrics, cfg: CONFIG });
  const r2 = await tryPaperEntry(s, noConfirm, CONFIG, { env: {}, fetchImpl }, NOW);
  assert.equal(r2.status, 'alert_saja');
  const high = { mint: 'MintHighE', symbol: 'H', score: { total: 80 },
    metrics: { ...watch.metrics } };
  const r3 = await tryPaperEntry(s, high, CONFIG, { env: {}, fetchImpl }, NOW);
  assert.equal(r3.status, 'alert_saja');
  assert.match(r3.reason, /skor_di_atas_64/);
  assert.equal(calls, 0); // nol quote untuk yang tidak eligible
  assert.equal(s.paper.positions.length, 0);
  _resetJupiterForTest();
});


await ta('siklus agent penuh: kotor skip tanpa skor, bersih lolos filter paper-7 jadi paper', async () => {
  _resetGmgnForTest(); _resetJupiterForTest();
  const dirtyInfo = structuredClone(info);
  dirtyInfo.stat.top_bundler_trader_percentage = 0.392;
  const paperInfo = structuredClone(info);
  paperInfo.stat.bot_degen_rate = 0.25;
  paperInfo.creation_timestamp = Math.floor(NOW / 1000) - 12 * 3600;
  const row = (mint, symbol) => ({ address: mint, symbol, name: symbol,
    market_cap: 7575, liquidity: 7545, holder_count: 120, volume: 4000,
    volume_5m: 4000, volume_1h: 22422,
    volume_24h: 22422, creation_timestamp: Math.floor(NOW / 1000) - 12 * 3600 });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/v1/trenches')) return jsonRes({ code: 0, data: {
      new_creation: [row('MintAgentPaper', 'PAPER'), row('MintAgentDirty', 'DIRTY')] } });
    if (u.includes('/v1/market/rank')) return jsonRes({ code: 0, data: {
      rank: [row('MintAgentPaper', 'PAPER'), row('MintAgentDirty', 'DIRTY')] } });
    if (u.includes('/v1/token/info')) return jsonRes({ code: 0,
      data: u.includes('MintAgentDirty') ? dirtyInfo : paperInfo });
    if (u.includes('/v1/token/security')) return jsonRes({ code: 0, data: sec });
    if (u.includes('/tokens/v2/search')) return jsonRes([
      'MintAgentPaper', 'MintAgentDirty'].map(id => ({ id, organicScore: 40,
        liquidity: 7545, mcap: 7575, usdPrice: 0.0000075753,
        audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true,
          topHoldersPercentage: 18, devBalancePercentage: 0 } })));
    if (u.includes('/swap/v1/quote')) {
      const q = new URL(u);
      return q.searchParams.get('inputMint') === SOL_MINT
        ? jsonRes({ inputMint: SOL_MINT, outputMint: 'MintAgentPaper',
            inAmount: '50000000', outAmount: '1000000000' })
        : jsonRes({ inputMint: 'MintAgentPaper', outputMint: SOL_MINT,
            inAmount: '1000000000', outAmount: '49000000' });
    }
    throw new Error(`URL mock tidak dikenal ${u}`);
  };
  const s = freshState(CONFIG);
  const r = await runCycle(s, CONFIG, { env: { GMGN_API_KEY: 'test' },
    fetchImpl, noPacing: true, noSave: true, now: NOW });
  assert.equal(r.alertsNow, 1);
  assert.equal(s.counters.agentSkips, 1);
  assert.equal(s.counters.agentPaperSignals, 1);
  assert.equal(s.paper.positions.length, 1);
  assert.equal(s.paper.positions[0].band, '60-64');
  assert.ok(s.paper.positions[0].score >= 60 && s.paper.positions[0].score <= 64);
  assert.ok(s.paper.positions[0].discoveryPriority < 40);
  const skip = s.decisions.find(d => d.action === 'skip');
  assert.equal(skip.symbol, 'DIRTY');
  assert.equal(skip.score, null);
  assert.ok(skip.reasons.includes('bundler_besar'));
  const paperDecision = s.decisions.find(d => d.action === 'paper');
  assert.equal(paperDecision.symbol, 'PAPER');
  assert.ok(paperDecision.reasons.includes('konfirmasi_hidup_lolos'));
  assert.equal(s.alerts[0].agent.action, 'paper');
  _resetGmgnForTest(); _resetJupiterForTest();
});

// ---- Alert pool memecoin DLMM (terpisah dari paper-7) ----
const poolRow = (over = {}) => ({
  address: 'PoolCheese', name: 'CHEESE-SOL', created_at: NOW - 30 * 3_600_000,
  tvl: 32_000, volume: { '1h': 20_000, '24h': 130_000 },
  fees: { '1h': 110, '24h': 3_000 }, protocol_fees: { '24h': 300 },
  pool_config: { bin_step: 100, base_fee_pct: 2 }, is_blacklisted: false,
  token_x: { address: 'MintCheese', symbol: 'CHEESE', decimals: 6, price: 0.0005,
    holders: 3_000, market_cap: 510_000 },
  token_y: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL',
    decimals: 9, price: 60, holders: 1, market_cap: 1 },
  ...over,
});
t('pool gate Adrian lolos + tiap gate menolak', () => {
  const c = parseMeteoraPool(poolRow());
  assert.equal(poolGate(c, [c], CONFIG, NOW).reasons.length, 0);
  const wall = parseMeteoraPool(poolRow({ tvl: 120_000 }));
  assert.ok(poolGate(wall, [wall], CONFIG, NOW).reasons.includes('tvl_mc_di_luar'));
  const dead = parseMeteoraPool(poolRow({ fees: { '1h': 5, '24h': 3_000 } }));
  const dr = poolGate(dead, [dead], CONFIG, NOW).reasons;
  assert.ok(dr.includes('fee_pace_kecil') && dr.includes('fee_pace_mati'));
  const comp = { ...c, pool: 'PoolLain', volume24hUsd: 50_000, tvlUsd: 5_000 };
  assert.ok(poolGate(c, [c, comp], CONFIG, NOW).reasons.includes('pool_tidak_dominan'));
});
t('sampah pool: absen menolak, renounced wajib', () => {
  const clean = { bundlerPct: 17, devPct: 0, botDegenPct: 20,
    renouncedMint: 1, renouncedFreeze: true, honeypot: 0, canNotSell: 0, blacklist: 0 };
  assert.equal(sampahGate(clean, CONFIG).length, 0);
  assert.ok(sampahGate({ ...clean, bundlerPct: null }, CONFIG).includes('bundler_tidak_terukur'));
  assert.ok(sampahGate({ ...clean, renouncedFreeze: 0 }, CONFIG).includes('freeze_belum_renounced'));
  assert.ok(sampahGate({ ...clean, botDegenPct: 51 }, CONFIG).includes('bot_besar'));
});
t('tembok bin: tunggal dan ±2 bin menolak, jendela kosong menolak', () => {
  const bins = Array.from({ length: 141 }, (_, i) => ({ binId: i - 70, valueUsd: 100 }));
  assert.equal(binWallGate(bins, 0, CONFIG).reasons.length, 0);
  const walled = bins.map(b => Math.abs(b.binId) <= 2 ? { ...b, valueUsd: 2_000 } : b);
  const r = binWallGate(walled, 0, CONFIG).reasons;
  assert.ok(r.includes('bin_tunggal_tembok') && r.includes('bin_aktif_tembok'));
  assert.ok(binWallGate([], 0, CONFIG).reasons.includes('bin_tidak_terukur'));
});
await ta('siklus pool: alert terpisah, paper-7 tidak tersentuh', async () => {
  _resetPoolAlertForTest(); _resetGmgnForTest();
  const s = freshState(CONFIG);
  s.counters.alerts = 108; s.counters.cycles = 695;
  const jsonRes = (body) => ({ ok: true, status: 200,
    headers: { get: () => null }, json: async () => body });
  let gmgnCalls = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('dlmm.datapi.meteora.ag')) return jsonRes({ data: [poolRow()] });
    if (u.includes('/v1/token/info')) { gmgnCalls += 1; return jsonRes({ code: 0, data: {
      holder_count: 3_000, price: {}, stat: { dev_team_hold_rate: 0,
        top_bundler_trader_percentage: 0.17, bot_degen_rate: 0.2 },
      wallet_tags_stat: {} } }); }
    if (u.includes('/v1/token/security')) { gmgnCalls += 1; return jsonRes({ code: 0, data: {
      honeypot: 0, can_not_sell: 0, blacklist: 0, renounced_mint: 1,
      renounced_freeze_account: 1 } }); }
    throw new Error(`URL mock pool tidak dikenal ${u}`);
  };
  const binChecker = async () => binWallGate(
    Array.from({ length: 141 }, (_, i) => ({ binId: i - 70, valueUsd: 100 })), 0, CONFIG);
  const r = await runPoolAlertCycle(s, CONFIG,
    { env: { GMGN_API_KEY: 'test' }, fetchImpl, noPacing: true, binChecker }, NOW);
  assert.equal(r.alertsNow, 1);
  assert.equal(gmgnCalls, 2);
  assert.equal(s.poolAlert.alerts.length, 1);
  assert.equal(s.poolAlert.counters.alerts, 1);
  assert.equal(s.counters.alerts, 108); // Early Signal tidak berubah
  assert.equal(s.counters.cycles, 695);
  assert.equal(s.paper.positions.length, 0);
  assert.ok(summaryText(s, CONFIG, NOW).includes('Pool DLMM (terpisah): alert 1'));
  const pub = publicState(s, CONFIG, NOW);
  assert.equal(pub.poolAlert.alerts.length, 1);
  assert.ok(MINIAPP_PAGE.includes('Pool Memecoin') && MINIAPP_PAGE.includes('showAlertSub'));
  // Migrasi paper-6: sampel paper bersih, pool terpisah dipertahankan.
  const old = normalizeState({ version: 'early-signal-paper-6',
    counters: { alerts: 238, cycles: 1466 }, paper: { cashSol: 0.62 },
    poolAlert: { counters: { alerts: 12, cycles: 92 } } }, CONFIG);
  assert.equal(old.version, 'early-signal-paper-7');
  assert.equal(old.counters.alerts, 0);
  assert.equal(old.paper.cashSol, CONFIG.paper.capitalSol);
  assert.equal(old.poolAlert.counters.alerts, 12);
  assert.equal(old.poolAlert.counters.cycles, 92);
  _resetGmgnForTest();
});


t('analisis menang/kalah: gabung alert, AUC, bucket, shadow saja', () => {
  assert.equal(auc([2, 3], [1, 1]), 1);
  assert.equal(auc([1], [1]), 0.5);
  const s = freshState(CONFIG);
  // 40 order: likuiditas tinggi menang, rendah kalah; fitur dari
  // alert tersimpan via positionId seperti state VPS lama.
  for (let i = 0; i < 80; i++) {
    const win = i % 2 === 0;
    const openedAt = NOW - (80 - i) * 3_600_000;
    s.alerts.push({ at: openedAt - 60_000, mint: `MintA${i}`, symbol: `A${i}`,
      score: { total: 65, parts: {} }, agent: { band: '65-74' },
      paper: { status: 'dibuka', positionId: `pos-${i}` },
      jupiter: { organicScore: win ? 80 : 40 },
      metrics: { marketCapUsd: 60_000, liquidityUsd: win ? 60_000 : 8_000,
        holders: win ? 900 : 120, ageMin: 30, bundlerPct: 8, devPct: 0,
        botDegenPct: 25, top10Pct: 20, volume5mUsd: 2_000, volume1hUsd: 20_000,
        swaps5m: 30, buyPressurePct: 55, smartWallets: win ? 4 : 0,
        renownedWallets: 0, discoveryPriority: 55 } });
    s.paper.orders.push({ id: `pos-${i}`, mint: `MintA${i}`, symbol: `A${i}`,
      score: 65, band: '65-74', openedAt, closedAt: openedAt + 600_000,
      closeReason: win ? 'tp' : 'sl', pnlSol: win ? 0.015 : -0.011,
      returnPct: win ? 30 : -22, sizeSol: 0.05, entryMcapUsd: 60_000 });
  }
  // 1 order tanpa alert: tidak terukur, bukan nol.
  s.paper.orders.push({ id: 'pos-x', mint: 'MintX', symbol: 'X', score: 62,
    band: '60-64', openedAt: NOW, closedAt: NOW + 60_000, closeReason: 'sl',
    pnlSol: -0.01, returnPct: -20, sizeSol: 0.05, entryMcapUsd: 30_000 });
  const a = winLossAnalysis(s);
  assert.equal(a.closed, 81); assert.equal(a.wins, 40); assert.equal(a.losses, 41);
  assert.equal(a.matched, 80); assert.equal(a.unmatched, 1);
  const liq = a.features.find((f) => f.key === 'liquidityUsd');
  assert.equal(liq.auc, 1);
  assert.equal(liq.medianWin, 60_000); assert.equal(liq.medianLoss, 8_000);
  assert.equal(liq.measured, 80); assert.equal(liq.unmeasured, 1);
  assert.ok(a.proposals.some((p) => p.key === 'liquidityUsd' && p.stable));
  const txt = analysisText(s, NOW);
  assert.ok(txt.includes('SHADOW saja') && txt.includes('bukan gate'));
  assert.ok(txt.includes('overfit'));
  const pub = publicState(s, CONFIG, NOW);
  assert.equal(pub.analysis.closed, 81);
  assert.ok(pub.analysisText.includes('Analisis menang vs kalah'));
  assert.ok(MINIAPP_PAGE.includes('Analisis menang vs kalah')
    && MINIAPP_PAGE.includes('Salin analisis'));
  assert.equal(s.version, 'early-signal-paper-7');
  assert.match(txt, /paper-7/);
  assert.match(txt, /hipotesis dari 105 trade paper-6, belum edge/);
});
t('snapshot fitur entry tersimpan di posisi baru', () => {
  const s = freshState(CONFIG);
  const alert = { mint: 'MintSnap', symbol: 'SNAP', score: { total: 62 },
    agent: { band: '60-64', reasons: [] },
    jupiter: { organicScore: 70 },
    metrics: { marketCapUsd: 50_000, liquidityUsd: 20_000, holders: 400,
      bundlerPct: 5, devPct: 0, botDegenPct: 20, top10Pct: 18,
      volume5mUsd: 1_500, swaps5m: 25, ageMin: 20, smartWallets: 2,
      renownedWallets: 1, discoveryPriority: 50 } };
  assert.equal(entryFeatures(alert).liquidityUsd, 20_000);
  const r = openPaperPosition(s, alert, { outAmount: '1000' },
    { outAmount: '49000000' }, CONFIG, NOW);
  assert.equal(r.opened, true);
  assert.equal(r.position.entryFeatures.organicScore, 70);
  assert.equal(r.position.entryFeatures.smartWallets, 2);
});

console.log(`\n${pass} tes lolos`);
