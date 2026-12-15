import assert from 'node:assert';
import { evaluate, momentumScore, filterReasons, needsHolderMeasurement } from '../src/scoring.js';
import { freshState, openPosition, exitDecision, closePosition, openBlockReason, stats, assessPrice, sanitizeState, isCorruptClosed, quoteStats } from '../src/paper.js';
import { parseDistFees, base58, createFeeClaimDeduper, feeClaimKey, gtPoolEnrichment, mergeEnrichment, fetchDiscovery, parseHoldersProxy, holdersProxy, selectPair, KNOWN_QUOTES } from '../src/sources.js';
import { readiness } from '../src/readiness.js';
import { publicState, summaryText, funnelText, jupiterText } from '../src/miniapp.js';
import { jupiterQuoteCheck, jupiterEnabled, _resetJupiterForTest, SOL_MINT } from '../src/jupiter.js';
import { parseDotEnv } from '../src/env.js';

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log('ok', name); };

const good = {
  mint: 'Mint111', symbol: 'GOOD', priceUsd: 0.00005, mcUsd: 50_000,
  liquidityUsd: 12_000, volumeH1Usd: 20_000, pcM5: 5, pcH1: 40,
  buysH1: 120, sellsH1: 60, ageMin: 30, holdersProxy: 250,
  sources: ['fee_claim', 'graduated'], feeClaimSol: 3,
};

check('kandidat overlap lolos', () => assert.equal(evaluate(good).pass, true));
check('MC di atas 100K ditolak', () =>
  assert.ok(filterReasons({ ...good, mcUsd: 500_000 }).some(r => r.startsWith('mc_atas'))));
check('umur lewat 1 jam ditolak', () =>
  assert.ok(filterReasons({ ...good, ageMin: 90 }).includes('umur_lewat_1jam')));
check('dumping ditolak', () =>
  assert.ok(filterReasons({ ...good, pcH1: -5 }).includes('flow_dumping_1jam')));
check('holder tidak terukur ditolak jujur', () =>
  assert.ok(filterReasons({ ...good, holdersProxy: null }).includes('holder_tidak_terukur')));
check('holder belum diukur bukan alasan tolak dan bukan lolos', () => {
  const ev = evaluate({ ...good, holdersProxy: undefined });
  assert.ok(!ev.reasons.includes('holder_tidak_terukur'));
  assert.equal(ev.pass, false);
  assert.equal(needsHolderMeasurement(ev), true);
  // Gugur gerbang lain: tidak perlu RugCheck, tidak dihitung holder.
  const ev2 = evaluate({ ...good, holdersProxy: undefined, mcUsd: 500_000 });
  assert.ok(!ev2.reasons.includes('holder_tidak_terukur'));
  assert.equal(needsHolderMeasurement(ev2), false);
});
check('parse holder proksi dari report penuh, summary tanpa field = null', () => {
  assert.equal(parseHoldersProxy({ totalHolders: 1070 }), 1070);
  // Bentuk asli report/summary RugCheck: tidak ada totalHolders.
  assert.equal(parseHoldersProxy({ score: 1, risks: [], lpLockedPct: 72.5 }), null);
  assert.equal(parseHoldersProxy(null), null);
});
check('overlap menaikkan momentum', () => {
  const one = momentumScore({ ...good, sources: ['trending'], feeClaimSol: null }).score;
  const two = momentumScore(good).score;
  assert.ok(two > one, `${two} > ${one}`);
});
check('poin overlap 1<2<3 sumber, tunggal sehat lolos momentum, lemah tidak', () => {
  const base = { ...good, feeClaimSol: null };
  const one = momentumScore({ ...base, sources: ['trending'] });
  const two = momentumScore({ ...base, sources: ['trending', 'graduated'] });
  const three = momentumScore({ ...base, sources: ['trending', 'graduated', 'fee_claim'] });
  assert.equal(one.parts.overlap, 0.15);
  assert.equal(two.parts.overlap, 0.30);
  assert.equal(three.parts.overlap, 0.35);
  assert.ok(one.score < two.score && two.score < three.score);
  // Komponen lain sehat (good): sumber tunggal melewati ambang 0,5.
  assert.ok(one.score >= 0.5, `skor tunggal sehat ${one.score}`);
  // Komponen lain lemah: poin overlap saja tidak meloloskan.
  const weak = momentumScore({
    ...base, sources: ['trending'], pcM5: -2, pcH1: 0,
    buysH1: 55, sellsH1: 45, volumeH1Usd: 1_000,
  });
  assert.ok(weak.score < 0.5, `skor tunggal lemah ${weak.score}`);
});
check('spike 5m dihukum', () =>
  assert.equal(momentumScore({ ...good, pcM5: 60 }).parts.pcM5, 0));

check('exit TP/SL/trailing/time-stop', () => {
  const s = freshState(); const ev = evaluate(good);
  const pos = openPosition(s, good, ev, 0);
  assert.equal(exitDecision(pos, good.priceUsd * 1.55, 60_000).reason, 'tp');
  const pos2 = openPosition(freshState(), good, ev, 0);
  assert.equal(exitDecision(pos2, good.priceUsd * 0.75, 60_000).reason, 'sl');
  const pos3 = openPosition(freshState(), good, ev, 0);
  exitDecision(pos3, good.priceUsd * 1.20, 60_000); // peak +20, trailing armed
  assert.equal(exitDecision(pos3, good.priceUsd * 1.11, 120_000).reason, 'trailing');
  const pos4 = openPosition(freshState(), good, ev, 0);
  assert.equal(exitDecision(pos4, good.priceUsd * 1.02, 31 * 60_000).reason, 'time_stop');
});
check('close net sesudah biaya model', () => {
  const s = freshState(); const pos = openPosition(s, good, evaluate(good), 0);
  const closed = closePosition(s, pos, good.priceUsd * 1.10, 55_000, 'time_stop', 60_000);
  assert.ok(Math.abs(closed.netPct - 8) < 1e-9);
  assert.ok(Math.abs(s.balanceSol - (0.5 + 0.05 * 0.08)) < 1e-9);
});
check('kasus G20: TP tercatat level aturan, bukan harga liar +11929%', () => {
  const s = freshState();
  const pos = openPosition(s, { ...good, symbol: 'G20', mcUsd: 65_541 }, evaluate(good), 0);
  const wildPrice = good.priceUsd * 120.2913; // observasi +11.929,13%
  const d = exitDecision(pos, wildPrice, 1471_000);
  assert.equal(d.reason, 'tp');
  assert.equal(d.fillPct, 50);
  const closed = closePosition(s, pos, wildPrice, 7_844_657, d.reason, 1471_000);
  assert.equal(closed.grossPct, 50);
  assert.equal(closed.netPct, 48); // sesudah biaya model 2%
  assert.ok(Math.abs(closed.pnlSol - 0.024) < 1e-9);
  assert.ok(Math.abs(closed.exitMcUsd - 65_541 * 1.5) < 1e-6);
  assert.ok(closed.observedPct > 11_000); // observasi disimpan untuk audit
  assert.equal(isCorruptClosed(closed), false);
});
check('SL dan trailing juga dibatasi level aturan', () => {
  const s = freshState();
  const pos = openPosition(s, good, evaluate(good), 0);
  const d = exitDecision(pos, good.priceUsd * 0.1, 60_000); // observasi -90%
  assert.equal(d.reason, 'sl');
  const closed = closePosition(s, pos, good.priceUsd * 0.1, 5_000, d.reason, 60_000);
  assert.equal(closed.netPct, -22);
  const pos2 = openPosition(freshState(), good, evaluate(good), 0);
  exitDecision(pos2, good.priceUsd * 1.20, 60_000); // peak +20
  const d2 = exitDecision(pos2, good.priceUsd * 0.5, 120_000); // jatuh liar
  // Jatuh melewati SL sekaligus trailing: SL menang, fill -20.
  assert.equal(d2.reason, 'sl');
  const pos3 = openPosition(freshState(), good, evaluate(good), 0);
  exitDecision(pos3, good.priceUsd * 1.20, 60_000);
  const d3 = exitDecision(pos3, good.priceUsd * 1.05, 120_000);
  assert.equal(d3.reason, 'trailing');
  assert.ok(Math.abs(d3.fillPct - 12) < 1e-9); // peak 20 - trail 8, bukan observasi +5
});
check('sanity: lonjakan liar satu poll ditahan, terkonfirmasi diterima, glitch dibuang', () => {
  const pos = openPosition(freshState(), good, evaluate(good), 0);
  const wild = assessPrice(pos, good.priceUsd * 120, 7_844_657, 30_000);
  assert.equal(wild.accepted, false);
  assert.equal(wild.reason, 'lonjakan_harga_tersangka');
  assert.equal(pos.peakPct, 0); // peak tidak tersentuh harga tersangka
  // Poll berikut harga kembali normal: tersangka dibuang.
  const back = assessPrice(pos, good.priceUsd * 1.05, 52_500, 60_000);
  assert.equal(back.accepted, true);
  assert.equal(pos.suspectPriceUsd, null);
  // Lonjakan nyata dua poll berurutan level serupa: diterima.
  pos.lastPriceUsd = good.priceUsd * 1.05;
  assert.equal(assessPrice(pos, good.priceUsd * 10, 500_000, 90_000).accepted, false);
  const conf = assessPrice(pos, good.priceUsd * 11, 550_000, 120_000);
  assert.equal(conf.accepted, true);
  assert.equal(conf.reason, 'lonjakan_terkonfirmasi');
  // Gerak bertahap sah tidak pernah tersangka.
  const pos2 = openPosition(freshState(), good, evaluate(good), 0);
  for (const m of [1.4, 2.0, 2.8]) {
    assert.equal(assessPrice(pos2, good.priceUsd * m, 50_000 * m, 30_000).accepted, true);
    pos2.lastPriceUsd = good.priceUsd * m;
  }
});
check('sanity: MC menyiratkan supply beda ditandai, harga tetap dinilai dari rasio', () => {
  const pos = openPosition(freshState(), good, evaluate(good), 0);
  const a = assessPrice(pos, good.priceUsd * 1.1, 5_000_000, 30_000);
  assert.equal(a.accepted, true);
  assert.equal(a.mcSuspect, true);
});
check('trade korup G20 dikarantina dari saldo, expectancy, kesiapan', () => {
  const s = freshState();
  s.closed = [
    { symbol: 'G20', exitReason: 'tp', netPct: 11_929.13, pnlSol: 5.9646, closedAt: Date.now() },
    { symbol: 'OK', exitReason: 'tp', netPct: 48, pnlSol: 0.024, closedAt: Date.now() },
  ];
  s.balanceSol = 0.5 + 5.9646 + 0.024;
  s.realizedPnlSol = 5.9646 + 0.024;
  const clean = sanitizeState(s);
  assert.equal(clean.quarantined, 1);
  assert.equal(s.closed[0].corrupt, true);
  assert.ok(Math.abs(s.balanceSol - 0.524) < 1e-9);
  const st = stats(s);
  assert.equal(st.closed, 1);
  assert.equal(st.corrupt, 1);
  assert.equal(st.expectancyPct, 48);
  assert.ok(summaryText(s).includes('1 trade KORUP dikarantina'));
  // Kesiapan tidak menghitung trade korup sebagai sampel.
  const s2 = freshState();
  const base = Date.parse('2026-12-10T00:00:00+07:00');
  for (let i = 0; i < 120; i++) {
    s2.closed.push({ netPct: 11_929.13, pnlSol: 5.9646, closedAt: base + (i % 5) * 86_400_000 + (i % 4) * 6 * 3_600_000 });
  }
  sanitizeState(s2);
  assert.equal(readiness(s2).ready, false);
  assert.ok(readiness(s2).criteria[0].detail.startsWith('0/'));
});
check('selectPair: identitas mint, pair entry diprioritaskan, quote aneh ditolak', () => {
  const sol = [...KNOWN_QUOTES][0];
  const mk = (pairAddress, base, quote, liq, price) => ({
    chainId: 'solana', pairAddress, dexId: 'pumpswap',
    baseToken: { address: base, symbol: 'X' },
    quoteToken: { address: quote, symbol: 'Q' },
    liquidity: { usd: liq }, priceUsd: String(price),
  });
  const pairs = [
    mk('PairEntry', 'Mint111', sol, 8_000, 0.00005),
    mk('PairLiar', 'Mint111', sol, 900_000, 0.006), // likuiditas terbesar, harga 120x
    mk('PairTokenLain', 'MintLain', sol, 5_000_000, 1),
    mk('PairQuoteAneh', 'Mint111', 'QuoteAcak111', 5_000_000, 2),
  ];
  // Tanpa preferensi: quote aneh dan token lain tidak pernah dipilih.
  assert.equal(selectPair(pairs, 'Mint111').pairAddress, 'PairLiar');
  // Dengan pair entry: identitas entry menang atas likuiditas.
  assert.equal(selectPair(pairs, 'Mint111', 'PairEntry').pairAddress, 'PairEntry');
  // Hanya quote aneh: tidak ada harga sah.
  assert.equal(selectPair([pairs[3]], 'Mint111'), null);
  assert.equal(selectPair(pairs, 'MintTidakAda'), null);
});
check('maks 3 posisi dan batas rugi harian', () => {
  const s = freshState();
  for (let i = 0; i < 3; i++) openPosition(s, { ...good, mint: `M${i}` }, evaluate(good));
  assert.equal(openBlockReason(s, 'M9'), 'posisi_penuh');
  const s2 = freshState(); s2.pnlTodaySol = -0.2;
  assert.equal(openBlockReason(s2, 'M1'), 'batas_rugi_harian');
});

check('parse event distribusi fee', () => {
  const mint = Buffer.alloc(32, 7);
  const head = Buffer.alloc(8 + 8 + 32 * 4 + 4);
  Buffer.from('a537817004b3ca28', 'hex').copy(head, 0);
  mint.copy(head, 16);
  head.writeUInt32LE(0, 8 + 8 + 32 * 4);
  const tail = Buffer.alloc(8); tail.writeBigUInt64LE(3_500_000_000n);
  const parsed = parseDistFees(Buffer.concat([head, tail]));
  assert.equal(parsed.mint, base58(mint));
  assert.equal(parsed.distributedSol, 3.5);
  assert.equal(parseDistFees(Buffer.alloc(200)), null);
});

check('dedupe fee claim: notifikasi duplikat signature sama dibuang', () => {
  const d = createFeeClaimDeduper();
  const claim = { mint: 'Mint111', distributedSol: 5.9, signature: 'SigA', eventTs: 1_700_000_000 };
  assert.equal(d.accept(claim, 1_000), true);
  // Duplikat dari subscription kedua, 15ms kemudian: harus ditolak.
  assert.equal(d.accept({ ...claim }, 1_015), false);
  assert.equal(d.size(), 1);
});
check('dedupe fee claim: claim sah berikutnya tetap lolos', () => {
  const d = createFeeClaimDeduper();
  const base = { mint: 'Mint111', distributedSol: 5.9, eventTs: 1_700_000_000 };
  assert.equal(d.accept({ ...base, signature: 'SigA' }, 1_000), true);
  // Mint dan amount sama tapi tx berbeda = claim baru yang sah.
  assert.equal(d.accept({ ...base, signature: 'SigB' }, 2_000), true);
  // Tanpa signature: timestamp event sama = duplikat, beda = baru.
  assert.equal(d.accept({ ...base }, 3_000), true);
  assert.equal(d.accept({ ...base }, 3_015), false);
  assert.equal(d.accept({ ...base, eventTs: base.eventTs + 60 }, 4_000), true);
  assert.notEqual(feeClaimKey({ ...base, signature: 'SigA' }), feeClaimKey({ ...base, signature: 'SigB' }));
});
check('dedupe fee claim: entri kedaluwarsa dibuang', () => {
  const d = createFeeClaimDeduper(60_000);
  const claim = { mint: 'Mint111', distributedSol: 5.9, signature: 'SigA' };
  assert.equal(d.accept(claim, 0), true);
  assert.equal(d.accept(claim, 30_000), false);
  assert.equal(d.accept(claim, 61_000), true);
});

check('kesiapan live: sampel kosong belum siap', () => {
  const r = readiness(freshState());
  assert.equal(r.ready, false);
  assert.equal(r.status, 'BELUM SIAP LIVE');
});
check('kesiapan live: sampel cukup dan stabil jadi kandidat', () => {
  const s = freshState();
  const base = Date.parse('2026-12-10T00:00:00+07:00');
  for (let i = 0; i < 120; i++) {
    s.closed.push({
      netPct: i % 3 === 0 ? -10 : 12,
      closedAt: base + (i % 5) * 86_400_000 + (i % 4) * 6 * 3_600_000,
    });
  }
  const r = readiness(s);
  assert.equal(r.ready, true, JSON.stringify(r.criteria));
});
check('kesiapan live: expectancy negatif gagal walau sampel besar', () => {
  const s = freshState();
  const base = Date.parse('2026-12-10T00:00:00+07:00');
  for (let i = 0; i < 150; i++) {
    s.closed.push({ netPct: -5, closedAt: base + (i % 5) * 86_400_000 + (i % 4) * 6 * 3_600_000 });
  }
  const r = readiness(s);
  assert.equal(r.ready, false);
  assert.equal(r.criteria.find(c => c.key === 'expectancy').ok, false);
});
check('miniapp state dan keterangan memuat kesiapan', () => {
  const s = freshState();
  assert.equal(publicState(s).readiness.status, 'BELUM SIAP LIVE');
  assert.ok(summaryText(s).includes('Kesiapan live: BELUM SIAP LIVE'));
  assert.ok(summaryText(s).includes('bukan janji profit'));
});
check('stats WR dan expectancy', () => {
  const s = freshState();
  s.closed = [{ netPct: 10 }, { netPct: -5 }];
  s.realizedPnlSol = 0.0025;
  const st = stats(s);
  assert.equal(st.wr, 50);
  assert.equal(st.expectancyPct, 2.5);
});

const gtPool = {
  attributes: {
    name: 'FRESH / SOL', address: 'PoolFresh111', pool_created_at: '2026-12-15T05:00:00Z',
    base_token_price_usd: '0.00005', fdv_usd: '50000', market_cap_usd: null,
    reserve_in_usd: '12000',
    volume_usd: { h1: '20000' },
    price_change_percentage: { m5: '5', h1: '40' },
    transactions: { h1: { buys: 120, sells: 60 } },
  },
  relationships: {
    base_token: { data: { id: 'solana_FreshMint111' } },
    quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
    dex: { data: { id: 'pumpswap' } },
  },
};
check('enrichment cadangan GeckoTerminal untuk graduated segar', () => {
  const gt = gtPoolEnrichment(gtPool);
  assert.equal(gt.symbol, 'FRESH');
  assert.equal(gt.priceUsd, 0.00005);
  assert.equal(gt.mcUsd, 50_000);
  assert.equal(gt.liquidityUsd, 12_000);
  assert.equal(gt.buysH1, 120);
  assert.equal(gt.enrichmentSource, 'geckoterminal');
  assert.equal(gt.pairAddress, 'PoolFresh111');
  assert.equal(gt.dexId, 'pumpswap');
  assert.equal(gt.quoteMint, 'So11111111111111111111111111111111111111112');
  // DexScreener belum mengindeks: cadangan dipakai utuh, kandidat dievaluasi.
  const merged = mergeEnrichment(undefined, gt);
  assert.equal(merged.enrichmentSource, 'geckoterminal');
  assert.equal(evaluate({ ...good, ...merged, ageMin: 10 }).pass, true);
  // DexScreener ada: tetap utama, field kosong diisi cadangan.
  const ds = { priceUsd: 0.00006, mcUsd: 60_000, liquidityUsd: 0, pcM5: null, oldestPairAt: gt.oldestPairAt + 60_000 };
  const m2 = mergeEnrichment(ds, gt);
  assert.equal(m2.enrichmentSource, 'dexscreener');
  assert.equal(m2.priceUsd, 0.00006);
  assert.equal(m2.liquidityUsd, 12_000);
  assert.equal(m2.pcM5, 5);
  assert.equal(m2.oldestPairAt, gt.oldestPairAt);
});
check('ringkasan corong memuat sumber, enrich, dan tolak terbanyak', () => {
  const s = freshState();
  s.feed.lastFunnel = {
    discovery: 22, bySource: { trending: 20, graduated: 2 },
    enriched: 21, enrichmentFallback: 3, evaluated: 21, passed: 1, opened: 0,
    rejectReasons: { mc_atas_100000: 9, umur_lewat_1jam: 12, momentum_kurang: 4 },
  };
  const t = funnelText(s.feed.lastFunnel);
  assert.ok(t.includes('discovery 22 (trending 20, graduated 2)'));
  assert.ok(t.includes('ter-enrich 21 (cadangan GeckoTerminal 3)'));
  assert.ok(t.includes('umur_lewat_1jam=12'));
  assert.ok(summaryText(s).includes('Corong siklus terakhir: discovery 22'));
  assert.equal(publicState(s).feed.lastFunnel.evaluated, 21);
});

// Discovery memakai trending jendela 5 menit dan menyimpan cadangan GT.
{
  const urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const data = String(url).includes('trending_pools') ? [gtPool] : [];
    return { ok: true, json: async () => ({ data }) };
  };
  try {
    const found = await fetchDiscovery();
    n += 1; console.log('ok discovery trending 5 menit + cadangan GT tersimpan');
    assert.ok(urls[0].includes('trending_pools?page=1&duration=5m'), urls[0]);
    const entry = found.get('FreshMint111');
    assert.ok(entry.sources.has('trending'));
    assert.equal(entry.gt.mcUsd, 50_000);
  } finally { globalThis.fetch = realFetch; }
}

// holdersProxy menembak report penuh (bukan summary yang tanpa totalHolders).
{
  const urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, json: async () => ({ totalHolders: 1659 }) };
  };
  try {
    const v = await holdersProxy('HolderTestMint111111111111111111111111111');
    n += 1; console.log('ok holdersProxy memakai endpoint report penuh');
    assert.equal(v, 1659);
    assert.ok(urls[0].endsWith('/report'), urls[0]);
    assert.ok(!urls[0].includes('summary'), urls[0]);
  } finally { globalThis.fetch = realFetch; }
}

// --- Validasi quote Jupiter (mock, tanpa key asli) ---
check('parse .env: komentar, quote, baris rusak diabaikan', () => {
  const env = parseDotEnv('# komentar\nJUPITER_API_KEY=abc123\nFEE_CLAIM_ENABLED="false"\nbaris rusak\n=tanpa-key\n');
  assert.equal(env.JUPITER_API_KEY, 'abc123');
  assert.equal(env.FEE_CLAIM_ENABLED, 'false');
  assert.equal(Object.keys(env).length, 2);
});
{
  _resetJupiterForTest();
  let calls = 0;
  const label = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05, observedPriceUsd: 0.00005,
    env: {}, fetchImpl: async () => { calls += 1; throw new Error('tidak boleh dipanggil'); },
  });
  n += 1; console.log('ok quote Jupiter tanpa key: mati, nol request');
  assert.equal(jupiterEnabled({}), false);
  assert.equal(label.skipped, 'tanpa_key');
  assert.equal(calls, 0);
}
{
  _resetJupiterForTest();
  const seen = [];
  // Mint desimal 6, harga Jupiter $0,000055. Quote entry 0,05 SOL
  // (inUsd $2,75) dapat 50.000 token -> harga implisit $0,000055,
  // selisih +10% vs observasi $0,00005.
  const fetchImpl = async (url, opts) => {
    seen.push({ url: String(url), key: opts.headers['x-api-key'] });
    if (String(url).includes('/price/v3')) {
      return { ok: true, json: async () => ({ Mint111: { decimals: 6, usdPrice: 0.000055 } }) };
    }
    assert.ok(String(url).includes('/swap/v2/order?'));
    assert.ok(!String(url).includes('taker='), 'quote saja, tanpa taker/swap');
    return { ok: true, json: async () => ({
      router: 'metis', feeBps: 50, priceImpact: 0.4, transaction: null,
      inAmount: '50000000', outAmount: '50000000000',
      inUsdValue: 2.75, outUsdValue: 2.70,
    }) };
  };
  const label = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05, observedPriceUsd: 0.00005,
    env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl,
  });
  n += 1; console.log('ok quote Jupiter entry: selisih vs observasi terhitung, key hanya di header');
  assert.equal(label.ok, true);
  assert.ok(Math.abs(label.diffPct - 10) < 1e-9, String(label.diffPct));
  assert.equal(label.tokenAmount, 50_000);
  assert.ok(seen.every(x => x.key === 'mock-key'));
  assert.ok(!JSON.stringify(label).includes('mock-key'));
}
{
  _resetJupiterForTest();
  // Exit: jual 50.000 token, proceeds 0,07 SOL, outUsd $3,85 ->
  // harga implisit $0,000077 vs observasi exit $0,00007 = +10%.
  const fetchImpl = async (url) => {
    if (String(url).includes('/price/v3')) {
      return { ok: true, json: async () => ({ Mint111: { decimals: 6, usdPrice: 0.000077 } }) };
    }
    assert.ok(String(url).includes('amount=50000000000'));
    return { ok: true, json: async () => ({
      router: 'metis', feeBps: 50, priceImpact: 0.3, transaction: null,
      inAmount: '50000000000', outAmount: '70000000',
      inUsdValue: 3.85, outUsdValue: 3.85,
    }) };
  };
  const label = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'exit', sizeSol: 0.05, observedPriceUsd: 0.00007,
    tokenAmount: 50_000, env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl,
  });
  n += 1; console.log('ok quote Jupiter exit: proceeds dan selisih terhitung');
  assert.equal(label.ok, true);
  assert.ok(Math.abs(label.diffPct - 10) < 1e-9);
  assert.equal(label.proceedsSol, 0.07);
  assert.equal(label.amountEstimated, false);
}
{
  _resetJupiterForTest();
  // Kegagalan quote tercatat, tidak throw (paper tidak terblokir),
  // dan 429 memicu cooldown request berikutnya.
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 429, statusText: 'Too Many Requests',
      json: async () => ({ error: 'rate limited' }) };
  };
  const fail = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05, observedPriceUsd: 0.00005,
    env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl, now: 1_000_000,
  });
  const cooled = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05, observedPriceUsd: 0.00005,
    env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl, now: 1_001_000,
  });
  n += 1; console.log('ok quote Jupiter gagal tercatat + cooldown 429, tidak memblokir');
  assert.equal(fail.ok, false);
  assert.ok(fail.error.includes('429'));
  assert.equal(cooled.skipped, 'cooldown');
  assert.equal(calls, 1);
  _resetJupiterForTest();
}
check('agregat quote di ringkasan Mini App, trade korup tidak dihitung', () => {
  const s = freshState();
  s.closed = [
    { netPct: 10, pnlSol: 0.005, closedAt: Date.now(),
      jupiterEntry: { ok: true, side: 'entry', diffPct: 4, quoteCostPct: -1.8 },
      jupiterExit: { ok: true, side: 'exit', diffPct: -2, quoteCostPct: -1.5 } },
    { netPct: 11_929, pnlSol: 5.9, corrupt: true, closedAt: Date.now(),
      jupiterEntry: { ok: true, side: 'entry', diffPct: 900, quoteCostPct: 0 } },
    { netPct: -5, pnlSol: -0.0025, closedAt: Date.now(),
      jupiterEntry: { ok: false, side: 'entry', error: 'HTTP 500' } },
  ];
  const q = quoteStats(s);
  assert.equal(q.ok, 2);
  assert.equal(q.failed, 1);
  assert.equal(q.avgDiffPct, 1);
  assert.ok(jupiterText(s).includes('2 cek sah'));
  assert.ok(summaryText(s).includes('Quote Jupiter:'));
  assert.equal(publicState(s).jupiter.ok, 2);
  // SOL_MINT konsisten untuk quote entry/exit.
  assert.equal(SOL_MINT, 'So11111111111111111111111111111111111111112');
});


console.log(`\n${n} check PASS`);
