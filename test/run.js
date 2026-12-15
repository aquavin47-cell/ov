import assert from 'node:assert';
import { evaluate, momentumScore, filterReasons, needsHolderMeasurement } from '../src/scoring.js';
import { freshState, openPosition, exitDecision, closePosition, openBlockReason, stats } from '../src/paper.js';
import { parseDistFees, base58, createFeeClaimDeduper, feeClaimKey, gtPoolEnrichment, mergeEnrichment, fetchDiscovery, parseHoldersProxy, holdersProxy } from '../src/sources.js';
import { readiness } from '../src/readiness.js';
import { publicState, summaryText, funnelText } from '../src/miniapp.js';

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
    name: 'FRESH / SOL', pool_created_at: '2026-12-15T05:00:00Z',
    base_token_price_usd: '0.00005', fdv_usd: '50000', market_cap_usd: null,
    reserve_in_usd: '12000',
    volume_usd: { h1: '20000' },
    price_change_percentage: { m5: '5', h1: '40' },
    transactions: { h1: { buys: 120, sells: 60 } },
  },
  relationships: {
    base_token: { data: { id: 'solana_FreshMint111' } },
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

console.log(`\n${n} check PASS`);
