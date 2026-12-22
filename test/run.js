import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG } from '../src/config.js';
import { classifyNarrative, parseInfoSecurity, gateReasons, scoreCandidate } from '../src/play.js';
import { parseDiscoveryRow, fetchDiscovery, fetchInfoSecurity, gmgnStatus, _resetGmgnForTest, cooldownMsFor, isRateBanned } from '../src/gmgn.js';
import { freshState, normalizeState, resetState } from '../src/paper.js';
import { summaryText, publicState, MINIAPP_PAGE } from '../src/miniapp.js';
import { rotate, isMainEntry } from '../src/index.js';
import { parseJupiterToken, jupiterGateReasons, fetchJupiterTokens, _resetJupiterForTest } from '../src/jupiter.js';
import { newOutcome, openOutcomeMints, updateOutcome, closeStaleOutcomes, outcomeStats } from '../src/outcome.js';

let pass = 0;
const t = (name, fn) => { fn(); pass += 1; console.log(`ok ${pass} - ${name}`); };
const ta = async (name, fn) => { await fn(); pass += 1; console.log(`ok ${pass} - ${name}`); };

const NOW = Date.now();
const cand = { mint: 'Mint111', symbol: 'CAT', name: 'Cheese Cat', marketCapUsd: 600_000,
  liquidityUsd: 65_000, holders: 3700, createdAt: NOW - 34 * 3_600_000, sources: ['rank6h'] };
const info = {
  liquidity: '65000.5', holder_count: 3700,
  creation_timestamp: Math.floor((NOW - 34 * 3_600_000) / 1000),
  price: { market_cap: '600000', volume_5m: '8000', volume_1h: '120000', volume_6h: '591000',
    swaps_5m: 150, swaps_1h: 2400, buy_volume_5m: '4500', sell_volume_5m: '3500' },
  stat: { dev_team_hold_rate: 0, top_bundler_trader_percentage: 0.154, top_10_holder_rate: 0.216,
    top70_sniper_hold_rate: 0.04 },
  link: { twitter_username: 'cheese_tiger_cat', instagram: 'cheese_tiger_cat', website: '',
    description: 'kucing oranye yang fotonya menyebar ke mana-mana' },
};
const sec = { honeypot: 0, can_not_sell: 0, blacklist: 0, renounced_mint: 1, renounced_freeze_account: 1,
  top_10_holder_rate: 0.216 };

t('klasifikasi hewan + sosial, label belum terverifikasi', () => {
  const n = classifyNarrative(cand, info);
  assert.equal(n.kelas, 'hewan viral');
  assert.match(n.label, /belum terverifikasi/);
});
t('tweet status terhubung = tweet viral belum terverifikasi', () => {
  const n = classifyNarrative({ name: 'X', symbol: 'X' },
    { link: { twitter_username: 'someone/status/1234567890', description: '' } });
  assert.equal(n.kelas, 'tweet viral');
  assert.equal(n.bukti, 'https://x.com/someone/status/1234567890');
});
t('tech + github lolos kelas, tech nama saja unknown', () => {
  const ok = classifyNarrative({ name: 'Rattle Compiler', symbol: 'RATTLE' },
    { link: { github: 'https://github.com/x/rattle', description: 'compiler to solana' } });
  assert.equal(ok.kelas, 'tech berguna');
  const no = classifyNarrative({ name: 'AI Robot Protocol', symbol: 'AIRP' },
    { link: { description: 'ai robot protocol' } });
  assert.equal(no, null);
});
t('hewan tanpa sosial unknown, berita domain berita', () => {
  assert.equal(classifyNarrative({ name: 'Cat Coin', symbol: 'CAT' }, { link: {} }), null);
  const n = classifyNarrative({ name: 'Trump Accounts', symbol: 'TA' },
    { link: { website: 'https://www.reuters.com/world/us/trump-accounts', description: 'news' } });
  assert.equal(n.kelas, 'berita');
});
t('parse info/security format nyata: rate 0-1 jadi persen', () => {
  const m = parseInfoSecurity(info, sec);
  assert.equal(m.bundlerPct, 15.4);
  assert.equal(m.top10Pct, 21.6);
  assert.equal(m.volume1hUsd, 120000);
  assert.equal(m.swaps5m, 150);
});
t('gerbang lolos kandidat sehat, skor >=70', () => {
  const m = parseInfoSecurity(info, sec);
  const n = classifyNarrative(cand, info);
  assert.deepEqual(gateReasons(cand, m, n, CONFIG, NOW), []);
  const s = scoreCandidate(cand, m, n, info);
  assert.ok(s.total >= CONFIG.gate.minScore, `skor ${s.total}`);
  assert.equal(s.total, s.parts.narasi + s.parts.trending + s.parts.sampah + s.parts.likuiditas);
});
t('volume mati ditolak, bukan dilonggarkan', () => {
  const dead = structuredClone(info);
  dead.price.volume_5m = '10'; dead.price.swaps_5m = 1;
  const m = parseInfoSecurity(dead, sec);
  const r = gateReasons(cand, m, classifyNarrative(cand, info), CONFIG, NOW);
  assert.ok(r.includes('vol5m_mati') && r.includes('swaps5m_sepi'));
});
t('bundler besar dan narasi unknown ditolak', () => {
  const dirty = structuredClone(info);
  dirty.stat.top_bundler_trader_percentage = 0.392;
  const m = parseInfoSecurity(dirty, sec);
  const r = gateReasons(cand, m, null, CONFIG, NOW);
  assert.ok(r.includes('bundler_besar') && r.includes('narasi_unknown'));
});
t('field kritis tidak terukur = tolak tercatat', () => {
  const m = parseInfoSecurity({ price: {}, stat: {}, link: {} }, {});
  const r = gateReasons(cand, m, null, CONFIG, NOW);
  for (const k of ['volume_tidak_terukur', 'dev_tidak_terukur', 'bundler_tidak_terukur',
    'top10_tidak_terukur', 'security_tidak_terukur']) assert.ok(r.includes(k), k);
});
t('parse baris discovery trenches/rank', () => {
  const c = parseDiscoveryRow({ address: 'MintX', symbol: 'X', name: 'X Cat', market_cap: '50000',
    liquidity: 8000, holder_count: 120, volume_24h: '90000',
    created_timestamp: Math.floor(NOW / 1000) - 600 }, 'trenches/new_creation');
  assert.equal(c.marketCapUsd, 50000);
  assert.equal(c.sources[0], 'trenches/new_creation');
  assert.equal(parseDiscoveryRow({}, 'x'), null);
});
t('state lama dibuang ke alert-2, reset pertahankan cooldown', () => {
  const s = normalizeState({ version: 'narasi-alert-1', counters: { cycles: 99, alerts: 0 },
    alerts: [], gmgnCooldownUntil: NOW + 600_000, gmgnCooldownReason: 'RATE_LIMIT_BANNED' }, CONFIG);
  assert.equal(s.version, 'narasi-alert-2');
  assert.equal(s.counters.cycles, 0);
  assert.equal(s.alerts.length, 0);
  assert.ok(s.gmgnCooldownUntil > NOW); // sampel bersih, ban tidak dilanggar
  s.gmgnCooldownUntil = NOW + 600_000; s.gmgnCooldownReason = 'RATE_LIMIT_BANNED';
  s.counters.alerts = 5;
  resetState(s, CONFIG);
  assert.equal(s.counters.alerts, 0);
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
t('miniapp badge alert saja + fallback salin HTTP', () => {
  assert.match(MINIAPP_PAGE, /ALERT SAJA/);
  assert.match(MINIAPP_PAGE, /execCommand\('copy'\)/);
  const s = freshState(CONFIG);
  assert.match(summaryText(s, CONFIG), /tanpa entry\/posisi/);
  assert.equal(publicState(s, CONFIG).mode, 'ALERT');
});
t('tidak ada jalur entry/wallet/swap di src aktif', () => {
  const active = ['index.js', 'gmgn.js', 'play.js', 'paper.js', 'miniapp.js', 'config.js', 'env.js', 'jupiter.js', 'outcome.js'];
  for (const f of active) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!/\/swap\/|signTransaction|privateKey|Keypair|sendTransaction/i.test(src), f);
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
  assert.equal(req, 27);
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
  // Prioritas volume absolut: MintWash rasio vol/MC tertinggi (4x)
  // tapi volume absolutnya di bawah MintA/MintB, jadi antre terakhir.
  assert.deepEqual(candidates.map(c => c.mint), ['MintA', 'MintB', 'MintWash']);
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
  assert.equal(r.info.holder_count, 3700);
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
  assert.deepEqual(jupiterGateReasons(null, CONFIG), ['jupiter_tidak_terindeks']);
  const sus = parseJupiterToken({ id: 'MintB', organicScore: 10, liquidity: 1000,
    audit: { isSus: true, mintAuthorityDisabled: false, topHoldersPercentage: 55 } });
  const r = jupiterGateReasons(sus, CONFIG);
  for (const k of ['jupiter_organic_rendah', 'jupiter_is_sus', 'jupiter_mint_authority_aktif',
    'jupiter_top_holders_besar', 'jupiter_likuiditas_rendah']) assert.ok(r.includes(k), k);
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


t('gmgn cluster/wash/bot/dev field nyata + gerbang', () => {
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
  const r = gateReasons({ ...cand, isWashTrading: true }, m, classifyNarrative(cand, info), CONFIG, NOW);
  for (const k of ['gmgn_wash_trading', 'gmgn_bot_degen_besar', 'gmgn_entrapment_besar',
    'gmgn_dev_serial']) assert.ok(r.includes(k), k);
  // wash absen = unmeasured, tidak menolak sendiri
  const clean = parseInfoSecurity(info, sec);
  assert.equal(clean.clusterProxyWallets, null);
  assert.ok(!gateReasons(cand, clean, classifyNarrative(cand, info), CONFIG, NOW)
    .includes('gmgn_wash_trading'));
});
t('jupiter organic share + buyers label saja, organicScore gerbang', () => {
  const j = parseJupiterToken({ id: 'MintC', organicScore: 40, liquidity: 20000, audit: {},
    stats1h: { buyVolume: 10000, sellVolume: 10000, buyOrganicVolume: 100,
      sellOrganicVolume: 100, numTraders: 500, numOrganicBuyers: 3 } });
  assert.equal(j.organicVolumeShare1hPct, 1);
  assert.equal(j.numOrganicBuyers1h, 3); // tetap terbaca sebagai label
  assert.deepEqual(jupiterGateReasons(j, CONFIG), []); // share/buyers tidak menolak
  const lowScore = parseJupiterToken({ id: 'MintLow', organicScore: 24.9, liquidity: 20000, audit: {},
    stats1h: { buyVolume: 10000, sellVolume: 10000, buyOrganicVolume: 9000,
      sellOrganicVolume: 9000, numTraders: 500, numOrganicBuyers: 300 } });
  assert.ok(jupiterGateReasons(lowScore, CONFIG).includes('jupiter_organic_rendah'));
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
  assert.equal(closeStaleOutcomes([a], CONFIG, NOW + 25 * 3600000), 1);
  assert.equal(a.outcome.status, 'selesai_24h');
  assert.equal(a.outcome.staleClose, true);
  const old = normalizeState({ version: 'narasi-alert-2', alerts: [{ mint: 'MintOld', at: NOW }] }, CONFIG);
  assert.equal(old.alerts[0].outcome.status, 'tidak_terukur');
});

console.log(`\n${pass} tes lolos`);
