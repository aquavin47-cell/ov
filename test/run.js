import assert from 'node:assert';
import { evaluate, momentumScore, filterReasons, needsHolderMeasurement } from '../src/scoring.js';
import { freshState, applyPaperTopUp, openPosition, exitDecision, triggerPct, closePosition, openBlockReason, stats, assessPrice, sanitizeState, isCorruptClosed, quoteStats, normalizeState } from '../src/paper.js';
import { parseDistFees, base58, createFeeClaimDeduper, feeClaimKey, gtPoolEnrichment, mergeEnrichment, fetchDiscovery, parseHoldersProxy, holdersProxy, selectPair, KNOWN_QUOTES, parseRugcheckSecurity, rugcheckSecurity, parseOhlcvHigh, poolHighUsd, gtRateStats, _resetGtRateForTest, GT_LIMITS, enrich, startFeeClaimStream, jupiterTokenEnrichment, jupiterTrendingStats, _resetJupiterTrendingForTest } from '../src/sources.js';
import { readiness } from '../src/readiness.js';
import { publicState, summaryText, funnelText, jupiterText, shadowText, escapeHtml, MINIAPP_PAGE } from '../src/miniapp.js';
import { buildShadowLabel, shadowStats } from '../src/shadow.js';
import { jupiterQuoteCheck, jupiterEnabled, _resetJupiterForTest, SOL_MINT } from '../src/jupiter.js';
import { parseDotEnv } from '../src/env.js';
import { createCycleRunner } from '../src/scheduler.js';
import { generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { gmgnStatus, gmgnSign, gmgnSignMessage, gmgnSortedQuery, gmgnTrenchesBody,
  gmgnServerFilters, GMGN_SERVER_FILTERS,
  parseGmgnSecurity, gmgnTrenchesEnrichment, gmgnTokenLabel, gmgnStats,
  _resetGmgnForTest } from '../src/gmgn.js';

delete process.env.JUPITER_API_KEY; // test discovery lama = perilaku tanpa key
delete process.env.GMGN_API_KEY; // idem GMGN: tanpa key perilaku lama
let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log('ok', name); };

const good = {
  mint: 'Mint111', symbol: 'GOOD', priceUsd: 0.00005, mcUsd: 50_000,
  liquidityUsd: 12_000, volumeH1Usd: 20_000, pcM5: 5, pcH1: 40,
  buysH1: 120, sellsH1: 60, ageMin: 30, holdersProxy: 250,
  sources: ['fee_claim', 'graduated'], feeClaimSol: 3,
  // Fill entry quote sintetis: 0,05 SOL -> 1.000 token.
  jupiterEntry: {
    ok: true, side: 'entry', tokenAmount: 1000, tokenAmountRaw: '1000000000',
    decimals: 6, impliedPriceUsd: 0.00005, diffPct: 0,
  },
};
const quoteExit = (proceedsSol, impliedPriceUsd = null, diffPct = 0) => ({
  ok: true, side: 'exit', proceedsSol, impliedPriceUsd, diffPct,
});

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
check('gerbang momentum tinggi >=0,65: tunggal sehat biasa gugur, sempurna lolos', () => {
  // Sumber tunggal komponen sehat biasa (buyRatio 0,10): skor 0,60,
  // dulu lolos ambang 0,5, sekarang gugur gerbang 0,65.
  const biasa = { ...good, sources: ['trenches_gmgn'], feeClaimSol: null };
  assert.equal(momentumScore(biasa).score, 0.6);
  const evBiasa = evaluate(biasa);
  assert.equal(evBiasa.pass, false);
  assert.ok(evBiasa.reasons.some(r => r.startsWith('momentum_0.6_di_bawah_0.65')));
  // Sumber tunggal semua komponen sempurna: tepat 0,65 = maks-nya, lolos.
  const sempurna = { ...biasa, buysH1: 150, sellsH1: 50 };
  assert.equal(momentumScore(sempurna).score, 0.65);
  assert.equal(evaluate(sempurna).pass, true);
  // Overlap sehat (good, skor 0,85) tetap lolos.
  assert.equal(evaluate(good).pass, true);
});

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
check('pemicu exit dari harga fill entry quote, bukan observasi (asimetri)', () => {
  // Entry quote 2,5% lebih mahal dari observasi (impact+fee router).
  const c = { ...good, jupiterEntry: { ...good.jupiterEntry,
    impliedPriceUsd: good.priceUsd * 1.025 } };
  const pos = openPosition(freshState(), c, evaluate(good), 0);
  // Observasi +50% hanya +46,3% terhadap fill: TP belum menyala.
  assert.equal(exitDecision(pos, good.priceUsd * 1.50, 60_000).exit, false);
  // Observasi +53,75% = +50% terhadap fill: TP menyala, ambang sama.
  assert.equal(exitDecision(pos, good.priceUsd * 1.5375, 60_000).reason, 'tp');
  // SL menyala lebih awal: observasi -18% = -20% terhadap fill.
  const pos2 = openPosition(freshState(), c, evaluate(good), 0);
  assert.equal(exitDecision(pos2, good.priceUsd * 0.819, 60_000).reason, 'sl');
  // Basis native SOL murni: fill 0,05 SOL/1.000 token = 0,00005
  // SOL/token; harga native +50% menyala TP walau USD datar.
  const pos3 = openPosition(freshState(), good, evaluate(good), 0);
  assert.ok(Math.abs(pos3.entryQuotePriceSol - 0.00005) < 1e-12);
  assert.ok(Math.abs(triggerPct(pos3, good.priceUsd, 0.000075) - 50) < 1e-6);
  assert.equal(exitDecision(pos3, good.priceUsd, 60_000, undefined, 0.0000751).reason, 'tp');
  // Posisi lama tanpa quote: jatuh ke basis observasi.
  assert.ok(Math.abs(triggerPct({ entryPriceUsd: 2 }, 3) - 50) < 1e-9);
});
{
  // Jalur terpisah: poll posisi tidak antre di belakang siklus
  // kandidat, tetapi sesama jalur tetap terserialisasi.
  const candidateRunner = createCycleRunner();
  const positionRunner = createCycleRunner();
  const order = [];
  const slow = (name, ms) => async () => {
    order.push(`${name}:mulai`);
    await new Promise(r => setTimeout(r, ms));
    order.push(`${name}:selesai`);
  };
  const a = candidateRunner.run('poll', slow('poll', 40));
  const b = positionRunner.run('posisi', slow('posisi', 1));
  const dupPos = positionRunner.run('posisi', slow('posisi2', 1));
  assert.equal(dupPos, null); // sesama posisi tidak didobelkan
  await Promise.all([a, b]);
  // Posisi selesai sebelum kandidat yang mulai lebih dulu.
  assert.deepEqual(order, ['poll:mulai', 'posisi:mulai', 'posisi:selesai', 'poll:selesai']);
  n += 1; console.log('ok poll posisi jalur terpisah, tidak antre di belakang kandidat');
}
check('close PnL dari proceeds quote, biaya sisa 1% bukan dobel 2%', () => {
  const s = freshState(); const pos = openPosition(s, good, evaluate(good), 0);
  assert.equal(pos.tokenAmountRaw, '1000000000');
  // Observasi +10%, quote exit jual 1.000 token -> 0,055 SOL.
  const closed = closePosition(s, pos, good.priceUsd * 1.10, 55_000, 'time_stop', 60_000,
    quoteExit(0.055, good.priceUsd * 1.10));
  assert.ok(Math.abs(closed.grossPct - 10) < 1e-9);
  assert.ok(Math.abs(closed.netPct - 9) < 1e-9); // gross - biaya sisa 1%
  assert.ok(Math.abs(s.balanceSol - (5 + 0.05 * 0.09)) < 1e-9); // modal paper 5 SOL
  assert.equal(closed.fillMode, 'jupiter_quote');
  assert.equal(isCorruptClosed(closed), false);
});
check('fill quote wajib: tanpa quote entry tidak membuka, tanpa quote exit tidak menutup', () => {
  const s = freshState();
  assert.equal(openPosition(s, { ...good, jupiterEntry: null }, evaluate(good), 0), null);
  assert.equal(openPosition(s, { ...good, jupiterEntry: { ok: false, error: 'HTTP 500' } }, evaluate(good), 0), null);
  assert.equal(s.open.length, 0);
  const pos = openPosition(s, good, evaluate(good), 0);
  assert.equal(closePosition(s, pos, good.priceUsd * 1.1, 55_000, 'time_stop', 60_000, null), null);
  assert.equal(closePosition(s, pos, good.priceUsd * 1.1, 55_000, 'time_stop', 60_000,
    { ok: false, error: 'HTTP 429' }), null);
  assert.equal(s.open.length, 1); // tetap terbuka, retry quote
  assert.equal(s.closed.length, 0);
  // Terminal tanpa rute: proceeds 0, net -101% (biaya sisa).
  const closed = closePosition(s, pos, good.priceUsd * 0.01, 500, 'sl', 120_000,
    { ok: false, terminalZero: true, proceedsSol: 0 });
  assert.equal(closed.proceedsSol, 0);
  assert.equal(closed.netPct, -101);
  assert.equal(isCorruptClosed(closed), false);
});
check('kasus G20: pemicu observasi liar, PnL dari proceeds quote saja', () => {
  const s = freshState();
  const pos = openPosition(s, { ...good, symbol: 'G20', mcUsd: 65_541 }, evaluate(good), 0);
  const wildPrice = good.priceUsd * 120.2913; // observasi +11.929,13%
  const d = exitDecision(pos, wildPrice, 1471_000);
  assert.equal(d.reason, 'tp');
  // Quote exit menjual token amount entry -> 0,075 SOL (+50% gross).
  const closed = closePosition(s, pos, wildPrice, 7_844_657, d.reason, 1471_000,
    quoteExit(0.075, good.priceUsd * 1.5, -98.8));
  assert.ok(Math.abs(closed.grossPct - 50) < 1e-9);
  assert.ok(Math.abs(closed.netPct - 49) < 1e-9); // sesudah biaya sisa 1%
  assert.ok(Math.abs(closed.pnlSol - 0.0245) < 1e-9);
  assert.ok(Math.abs(closed.exitMcUsd - 65_541 * 1.5) < 1e-6);
  assert.ok(closed.observedPct > 11_000); // observasi disimpan untuk audit
  assert.equal(isCorruptClosed(closed), false); // net 49 sah untuk fill quote
  // Aritmetika proceeds tidak cocok = korup.
  assert.equal(isCorruptClosed({ ...closed, netPct: 11_929 }), true);
});
check('audit data: gap SL/trailing pemicu observasi, fill proceeds quote', () => {
  const s = freshState();
  const pos = openPosition(s, good, evaluate(good), 0);
  const d = exitDecision(pos, good.priceUsd * 0.1, 60_000); // observasi -90%
  assert.equal(d.reason, 'sl');
  const closed = closePosition(s, pos, good.priceUsd * 0.1, 5_000, d.reason, 60_000,
    quoteExit(0.005, good.priceUsd * 0.1));
  assert.ok(Math.abs(closed.netPct + 91) < 1e-9); // proceeds -90% - biaya sisa 1%, bukan SL persis
  assert.equal(isCorruptClosed(closed), false); // rug sah, bukan korup
  const pos2 = openPosition(freshState(), good, evaluate(good), 0);
  exitDecision(pos2, good.priceUsd * 1.20, 60_000); // peak +20
  const d2 = exitDecision(pos2, good.priceUsd * 0.5, 120_000); // jatuh liar
  // Jatuh melewati SL sekaligus trailing: SL menang, fill observasi.
  assert.equal(d2.reason, 'sl');
  const pos3 = openPosition(freshState(), good, evaluate(good), 0);
  exitDecision(pos3, good.priceUsd * 1.20, 60_000);
  const d3 = exitDecision(pos3, good.priceUsd * 1.05, 120_000);
  assert.equal(d3.reason, 'trailing');
  assert.ok(Math.abs(d3.fillPct - 5) < 1e-9); // observasi +5, bukan peak20-trail8=+12 persis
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
check('audit data: rug jatuh >3x tiap poll tidak menghindar dari SL', () => {
  const pos = openPosition(freshState(), good, evaluate(good), 0);
  assert.equal(assessPrice(pos, good.priceUsd * 0.3, 15_000, 30_000).accepted, false);
  const second = assessPrice(pos, good.priceUsd * 0.08, 4_000, 60_000);
  assert.equal(second.accepted, true);
  assert.equal(second.reason, 'jatuh_terkonfirmasi');
  const d = exitDecision(pos, good.priceUsd * 0.08, 60_000);
  assert.equal(d.reason, 'sl');
  assert.ok(Math.abs(d.fillPct + 92) < 1e-9);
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
check('maks 3 posisi, tanpa batas rugi harian', () => {
  const s = freshState();
  for (let i = 0; i < 3; i++) openPosition(s, { ...good, mint: `M${i}` }, evaluate(good));
  assert.equal(openBlockReason(s, 'M9'), 'posisi_penuh');
  // Batas rugi harian dihapus atas perintah user 16 Des 2026:
  // PnL hari berjalan sangat negatif tidak lagi memblokir entry.
  const s2 = freshState(); s2.pnlTodaySol = -0.2;
  assert.equal(openBlockReason(s2, 'M1'), null);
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
    discovery: 22, bySource: { trending_gecko: 20, graduated: 2 },
    enriched: 21, enrichmentFallback: 3, evaluated: 21, passed: 1, opened: 0,
    rejectReasons: { mc_atas_100000: 9, umur_lewat_1jam: 12, momentum_kurang: 4 },
  };
  const t = funnelText(s.feed.lastFunnel);
  assert.ok(t.includes('discovery 22 (trending_gecko 20, graduated 2)'));
  assert.ok(t.includes('ter-enrich 21 (cadangan GT/Jupiter 3)'));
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
  _resetGtRateForTest();
  try {
    const found = await fetchDiscovery(Date.now(), { force: true, sleep: async () => {}, random: () => 0 });
    n += 1; console.log('ok discovery trending 5 menit + cadangan GT tersimpan');
    assert.ok(urls[0].includes('trending_pools?page=1&duration=5m'), urls[0]);
    const entry = found.get('FreshMint111');
    assert.ok(entry.sources.has('trending_gecko'));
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
      return { ok: true, json: async () => ({ Mint111: { decimals: 6, usdPrice: 0.000055 }, [SOL_MINT]: { decimals: 9, usdPrice: 55 } }) };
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
      return { ok: true, json: async () => ({ Mint111: { decimals: 6, usdPrice: 0.000077 }, [SOL_MINT]: { decimals: 9, usdPrice: 55 } }) };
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
  // Kegagalan quote tercatat, tidak throw (entry tidak dibuka / exit retry),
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
  n += 1; console.log('ok quote Jupiter gagal tercatat + cooldown 429, status terbawa');
  assert.equal(fail.ok, false);
  assert.ok(fail.error.includes('429'));
  assert.equal(fail.status, 429);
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
  assert.ok(jupiterText(s).includes('2 fill sah'));
  assert.ok(summaryText(s).includes('Fill quote Jupiter:'));
  assert.ok(summaryText(s).includes('biaya sisa 1%'));
  assert.equal(publicState(s).jupiter.ok, 2);
  // SOL_MINT konsisten untuk quote entry/exit.
  assert.equal(SOL_MINT, 'So11111111111111111111111111111111111111112');
});


{
  _resetJupiterForTest();
  // Regresi Ninof: token desimal 9, valuasi USD Jupiter sampah
  // (outUsdValue nyaris nol) tapi amount quote sehat. Harga implisit
  // harus dari amount + harga SOL, bukan outUsdValue, jadi selisih
  // exit wajar, bukan -99,97%.
  const fetchImpl = async (url) => {
    if (String(url).includes('/price/v3')) {
      return { ok: true, json: async () => ({
        Mint999: { decimals: 9, usdPrice: 0.000055 },
        [SOL_MINT]: { decimals: 9, usdPrice: 55 },
      }) };
    }
    // Jual 50.000 token (raw 5e13) -> 0,07 SOL; outUsdValue sampah.
    assert.ok(String(url).includes('amount=50000000000000'));
    return { ok: true, json: async () => ({
      router: 'metis', feeBps: 50, priceImpact: 0.3, transaction: null,
      inAmount: '50000000000000', outAmount: '70000000',
      inUsdValue: 3.85, outUsdValue: 0.001,
    }) };
  };
  const label = await jupiterQuoteCheck({
    mint: 'Mint999', side: 'exit', sizeSol: 0.05, observedPriceUsd: 0.00007,
    tokenAmountRaw: '50000000000000',
    env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl,
  });
  n += 1; console.log('ok quote Jupiter desimal 9 + outUsd sampah: selisih dari amount, bukan -99,97%');
  assert.equal(label.ok, true);
  assert.ok(Math.abs(label.diffPct - 10) < 1e-9, String(label.diffPct));
  assert.equal(label.quoteCostPct, null);
}
{
  _resetJupiterForTest();
  // Exit proceeds nyaris nol = rug sah (amount fakta), diterima
  // sebagai fill kerugian. Entry selisih liar tetap ditolak.
  const fetchImpl = async (url) => {
    if (String(url).includes('/price/v3')) {
      return { ok: true, json: async () => ({
        Mint111: { decimals: 6, usdPrice: 0.000055 },
        [SOL_MINT]: { decimals: 9, usdPrice: 55 },
      }) };
    }
    return { ok: true, json: async () => ({
      router: 'metis', feeBps: 50, priceImpact: 0.3, transaction: null,
      inAmount: '50000000000', outAmount: '21000', // proceeds 0,000021 SOL
      inUsdValue: 3.85, outUsdValue: 0.001,
    }) };
  };
  const bad = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'exit', sizeSol: 0.05, observedPriceUsd: 0.00007,
    tokenAmount: 50_000, env: { JUPITER_API_KEY: 'mock-key' }, fetchImpl,
  });
  n += 1; console.log('ok quote exit rug: proceeds nyaris nol diterima sebagai fill, entry liar ditolak');
  assert.equal(bad.ok, true);
  assert.equal(bad.rugQuote, true);
  assert.ok(bad.diffPct < -95);
  assert.equal(bad.proceedsSol, 0.000021);
  const badEntry = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05, observedPriceUsd: 0.00005,
    env: { JUPITER_API_KEY: 'mock-key' },
    fetchImpl: async (url) => String(url).includes('/price/v3')
      ? { ok: true, json: async () => ({ Mint111: { decimals: 6, usdPrice: 0.000055 }, [SOL_MINT]: { decimals: 9, usdPrice: 55 } }) }
      : { ok: true, json: async () => ({ router: 'metis', feeBps: 50, priceImpact: 0, inAmount: '50000000', outAmount: '1000', inUsdValue: 2.75, outUsdValue: 0.001 }) },
  });
  assert.equal(badEntry.ok, false);
  assert.equal(badEntry.invalid, 'selisih_tidak_masuk_akal');
  _resetJupiterForTest();
}
check('agregat quote mengeluarkan label lama tidak masuk akal tanpa reset', () => {
  const s = freshState();
  s.closed = [
    { netPct: 48, pnlSol: 0.024, closedAt: Date.now(),
      jupiterEntry: { ok: true, side: 'entry', diffPct: 11.5, quoteCostPct: -1 },
      jupiterExit: { ok: true, side: 'exit', diffPct: -99.97, quoteCostPct: -99 } },
  ];
  const q = quoteStats(s);
  assert.equal(q.ok, 1); // entry +11,50% sah, exit -99,97% dibuang
  assert.equal(q.invalid, 1);
  assert.equal(q.avgDiffPct, 11.5);
  assert.ok(jupiterText(s).includes('1 tidak sah ditolak'));
});

// --- Label shadow (dicatat saja, bukan gerbang) ---
const rugReport = {
  totalHolders: 1070, score: 501, score_normalised: 42,
  creator: 'DevWallet111', creatorBalance: 2_000_000,
  token: { supply: '100000000', decimals: 6, mintAuthority: null, freezeAuthority: 'FreezeAuth111' },
  knownAccounts: { PoolAccount111: { name: 'PumpSwap Pool', type: 'pool' } },
  topHolders: [
    { address: 'PoolToken111', owner: 'PoolAccount111', pct: 55 },
    { address: 'A111', owner: 'WalletA111', pct: 6 },
    { address: 'B111', owner: 'DevWallet111', pct: 2 },
    { address: 'C111', owner: 'WalletC111', pct: 1.5 },
  ],
  risks: [{ name: 'Top holders', level: 'warn', value: '64.5%' }],
  rugged: false,
};
check('parse keamanan RugCheck: top ex-known, dev, score, risks, authority', () => {
  const sec = parseRugcheckSecurity(rugReport);
  assert.equal(sec.measured, true);
  assert.equal(sec.holdersProxy, 1070);
  assert.equal(sec.topHolderPct, 55); // mentah, termasuk pool
  assert.equal(sec.top10Pct, 64.5);
  assert.equal(sec.topHolderExKnownPct, 6); // pool dikecualikan
  assert.equal(sec.top10ExKnownPct, 9.5);
  assert.equal(sec.devPct, 2); // creatorBalance/supply
  assert.equal(sec.scoreNormalised, 42);
  assert.equal(sec.risks[0].name, 'Top holders');
  assert.equal(sec.mintAuthorityActive, false);
  assert.equal(sec.freezeAuthorityActive, true);
  assert.equal(sec.lpLockedPct, null); // kosong = tidak terukur, bukan 0
  // Tanpa knownAccounts, top ex-known tidak terukur (tidak ditebak).
  const noKnown = parseRugcheckSecurity({ ...rugReport, knownAccounts: undefined });
  assert.equal(noKnown.topHolderExKnownPct, null);
  // Report kosong/rusak: null, bukan label karangan.
  assert.equal(parseRugcheckSecurity(null), null);
  const empty = parseRugcheckSecurity({});
  assert.equal(empty.topHolderPct, null);
  assert.equal(empty.devPct, null);
  assert.equal(empty.risks, null);
});
{
  const urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, json: async () => rugReport };
  };
  try {
    const sec = await rugcheckSecurity('ShadowMint11111111111111111111111111111111');
    const holders = await holdersProxy('ShadowMint11111111111111111111111111111111');
    n += 1; console.log('ok rugcheckSecurity + holdersProxy satu report, cache bersama');
    assert.equal(sec.devPct, 2);
    assert.equal(holders, 1070);
    assert.equal(urls.length, 1); // request kedua dari cache
    assert.ok(urls[0].endsWith('/report'));
  } finally { globalThis.fetch = realFetch; }
}
check('parse high OHLCV: candle di luar 60 menit dibuang', () => {
  const now = Date.parse('2026-12-15T08:00:00Z');
  const row = (minAgo, high) => [now / 1000 - minAgo * 60, high, high, high, high, 1];
  const parsed = parseOhlcvHigh(
    { data: { attributes: { ohlcv_list: [row(1, 0.00006), row(30, 0.00008), row(90, 0.001)] } } },
    now,
  );
  assert.equal(parsed.highUsd, 0.00008);
  assert.equal(parsed.candles, 2);
  assert.equal(parseOhlcvHigh({ data: { attributes: { ohlcv_list: [] } } }, now), null);
  assert.equal(parseOhlcvHigh(null, now), null);
});
{
  const urls = [];
  const realFetch = globalThis.fetch;
  const now = Date.now();
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, json: async () => ({
      data: { attributes: { ohlcv_list: [[now / 1000 - 60, 1, 0.00008, 1, 1, 1]] } },
    }) };
  };
  _resetGtRateForTest();
  try {
    const h1 = await poolHighUsd('ShadowPool111', now, { priority: true });
    const h2 = await poolHighUsd('ShadowPool111', now + 1000, { priority: true });
    n += 1; console.log('ok poolHighUsd OHLCV 1m USD + cache');
    assert.equal(h1.highUsd, 0.00008);
    assert.equal(h2.highUsd, 0.00008);
    assert.equal(urls.length, 1);
    assert.ok(urls[0].includes('/ohlcv/minute?aggregate=1&limit=60&currency=usd'));
  } finally { globalThis.fetch = realFetch; }
}
check('label shadow: sumber, fee claim, jarak high, momentum, tidak terukur jujur', () => {
  const ev = evaluate(good);
  const sec = parseRugcheckSecurity(rugReport);
  const dekat = buildShadowLabel(good, ev, {
    rugcheck: sec,
    high: { highUsd: good.priceUsd * 1.1, source: 'geckoterminal_ohlcv_1m', windowMin: 60, candles: 40 },
  });
  assert.equal(dekat.sourceKind, 'overlap');
  assert.equal(dekat.sourceCount, 2);
  assert.equal(dekat.hasFeeClaim, true);
  assert.equal(dekat.feeClaimSol, 3);
  assert.ok(Math.abs(dekat.distanceFromHighPct - -9.09) < 0.01);
  assert.equal(dekat.distanceBand, 'dekat');
  assert.equal(dekat.pcM5, 5);
  assert.equal(dekat.pcH1, 40);
  assert.equal(dekat.ageMin, 30);
  assert.equal(dekat.mcUsd, 50_000);
  assert.equal(dekat.liquidityUsd, 12_000);
  assert.equal(dekat.rugcheck.devPct, 2);
  const jauh = buildShadowLabel(
    { ...good, sources: ['trending'], feeClaimSol: null },
    { momentum: { score: 0.55 } },
    { high: { highUsd: good.priceUsd * 2, windowMin: 60, candles: 40 } },
  );
  assert.equal(jauh.sourceKind, 'tunggal');
  assert.equal(jauh.hasFeeClaim, false);
  assert.equal(jauh.distanceFromHighPct, -50);
  assert.equal(jauh.distanceBand, 'jauh');
  assert.equal(jauh.momentumBand, 'rendah');
  assert.equal(jauh.rugcheck.measured, false);
  assert.equal(jauh.rugcheck.reason, 'tidak_terukur');
  // Tanpa high terbaca: jarak tidak terukur, tidak ditebak dari pc.
  const noHigh = buildShadowLabel(good, ev, {});
  assert.equal(noHigh.distanceFromHighPct, null);
  assert.equal(noHigh.distanceBand, 'tidak_terukur');
  assert.equal(noHigh.highSource, null);
});
check('label shadow tidak mengubah PnL/expectancy utama', () => {
  const mk = (withShadow) => {
    const s = freshState();
    const c = withShadow
      ? { ...good, shadow: buildShadowLabel(good, evaluate(good), { rugcheck: parseRugcheckSecurity(rugReport) }) }
      : good;
    const pos = openPosition(s, c, evaluate(good), 0);
    return closePosition(s, pos, good.priceUsd * 1.10, 55_000, 'time_stop', 60_000,
      quoteExit(0.055, good.priceUsd * 1.10));
  };
  const plain = mk(false), labeled = mk(true);
  assert.equal(labeled.netPct, plain.netPct);
  assert.equal(labeled.pnlSol, plain.pnlSol);
  assert.equal(labeled.shadow.sourceKind, 'overlap'); // warisan posisi -> trade
  assert.equal(plain.shadow, null);
});
check('ringkasan shadow: kelompok, korup tidak dihitung, peringatan sampel kecil', () => {
  const s = freshState();
  const mkShadow = (sourceKind, distanceBand, momentumBand, hasFeeClaim) => ({
    v: 1, sourceKind, distanceBand, momentumBand, hasFeeClaim,
  });
  s.closed = [
    { netPct: 10, pnlSol: 0.005, closedAt: Date.now(), shadow: mkShadow('tunggal', 'dekat', 'rendah', false) },
    { netPct: -10, pnlSol: -0.005, closedAt: Date.now(), shadow: mkShadow('tunggal', 'jauh', 'tinggi', false) },
    { netPct: 20, pnlSol: 0.01, closedAt: Date.now(), shadow: mkShadow('overlap', 'dekat', 'tinggi', true) },
    { netPct: 11_929, pnlSol: 5.9, corrupt: true, closedAt: Date.now(), shadow: mkShadow('overlap', 'dekat', 'tinggi', true) },
    { netPct: 5, pnlSol: 0.0025, closedAt: Date.now() }, // lama, belum berlabel
  ];
  const sh = shadowStats(s);
  assert.equal(sh.validClosed, 4);
  assert.equal(sh.labeled, 3);
  assert.equal(sh.unlabeled, 1);
  assert.equal(sh.groups.source.tunggal.n, 2);
  assert.equal(sh.groups.source.tunggal.expectancyPct, 0);
  assert.equal(sh.groups.source.overlap.n, 1); // korup tidak masuk
  assert.equal(sh.groups.distance.dekat.n, 2);
  assert.equal(sh.groups.distance.jauh.n, 1);
  assert.equal(sh.groups.momentum.rendah.n, 1);
  assert.equal(sh.groups.momentum.tinggi.n, 2);
  assert.equal(sh.groups.feeClaim.ada.n, 1);
  assert.equal(sh.smallSample, true);
  const text = shadowText(s).join('\n');
  assert.ok(text.includes('berlabel 3/4 trade sah'));
  assert.ok(text.includes('sampel kecil'));
  assert.ok(summaryText(s).includes('Shadow sumber: tunggal n=2'));
  assert.equal(publicState(s).shadow.labeled, 3);
  // Expectancy utama tetap dari semua trade sah, label tidak mengubahnya.
  assert.equal(stats(s).expectancyPct, (10 - 10 + 20 + 5) / 4);
});

// --- Audit menyeluruh 2026-12-15: regresi bug pencemar sampel ---
{
  // Siklus tumpang tindih: poll dan posisi tidak pernah jalan bersamaan,
  // siklus bernama sama yang antre tidak didobelkan.
  const runner = createCycleRunner();
  const order = [];
  const slow = (name, ms) => async () => {
    order.push(`${name}:mulai`);
    await new Promise(r => setTimeout(r, ms));
    order.push(`${name}:selesai`);
  };
  const a = runner.run('poll', slow('poll', 30));
  const dup = runner.run('poll', slow('poll2', 1));
  const b = runner.run('posisi', slow('posisi', 1));
  assert.equal(dup, null);
  await Promise.all([a, b]);
  assert.deepEqual(order, ['poll:mulai', 'poll:selesai', 'posisi:mulai', 'posisi:selesai']);
  // Siklus gagal tidak memutus antrean berikutnya.
  const errs = [];
  const r2 = createCycleRunner((name, e) => errs.push(`${name}:${e.message}`));
  await r2.run('poll', async () => { throw new Error('boom'); });
  let ran = false;
  await r2.run('posisi', async () => { ran = true; });
  assert.equal(ran, true);
  assert.deepEqual(errs, ['poll:boom']);
  n += 1; console.log('ok audit: siklus terserialisasi, tidak dobel, gagal tidak memutus antrean');
}
check('audit: open/close idempoten, mint sama dan maks posisi dijaga mesin', () => {
  const s = freshState(); const ev = evaluate(good);
  const pos = openPosition(s, good, ev, 0);
  assert.ok(pos);
  assert.equal(openPosition(s, good, ev, 1), null); // mint sama
  const closed = closePosition(s, pos, good.priceUsd * 1.1, 55_000, 'time_stop', 60_000,
    quoteExit(0.055, good.priceUsd * 1.1));
  assert.ok(closed);
  const bal = s.balanceSol;
  assert.equal(closePosition(s, pos, good.priceUsd * 1.1, 55_000, 'time_stop', 61_000,
    quoteExit(0.055, good.priceUsd * 1.1)), null);
  assert.equal(s.balanceSol, bal); // PnL tidak dobel
  assert.equal(s.closed.length, 1);
});
check('audit: sanitize tidak menghapus PnL lama sesudah closed dipotong 500', () => {
  const s = freshState();
  // Saldo sudah termasuk 600 trade; daftar closed hanya 500 terakhir.
  s.balanceSol = 0.5 + 600 * 0.001;
  s.realizedPnlSol = 600 * 0.001;
  s.closed = Array.from({ length: 500 }, (_, i) => ({
    id: `t${i}`, netPct: 2, pnlSol: 0.001, closedAt: Date.now(),
  }));
  const clean = sanitizeState(s);
  assert.equal(clean.quarantined, 0);
  assert.ok(Math.abs(s.balanceSol - 1.1) < 1e-9);
  assert.ok(Math.abs(s.realizedPnlSol - 0.6) < 1e-9);
});
check('audit: sanitize karantina duplikat id, buang posisi duplikat, peak liar diturunkan', () => {
  const s = freshState();
  s.closed = [
    { id: 'x1', netPct: 10, pnlSol: 0.005, closedAt: Date.now() },
    { id: 'x1', netPct: 10, pnlSol: 0.005, closedAt: Date.now() },
  ];
  s.balanceSol = 0.51; s.realizedPnlSol = 0.01;
  s.open = [
    { mint: 'M1', entryPriceUsd: 1, lastPriceUsd: 1.05, peakPct: 11_929, trailingArmed: true, sizeSol: 0.05, openedAt: 0 },
    { mint: 'M1', entryPriceUsd: 1, lastPriceUsd: 1, peakPct: 0, sizeSol: 0.05, openedAt: 1 },
  ];
  const clean = sanitizeState(s);
  assert.equal(clean.quarantined, 1);
  assert.equal(s.closed[1].corruptReason, 'duplikat_id_trade');
  assert.ok(Math.abs(s.balanceSol - 0.505) < 1e-9);
  assert.equal(s.open.length, 1);
  assert.ok(Math.abs(s.open[0].peakPct - 5) < 1e-9); // bukan dijepit 50
  assert.equal(s.open[0].trailingArmed, false);
});
check('audit: normalizeState menambal state rusak/versi lama', () => {
  const s = normalizeState({ open: null, closed: 'rusak', feed: { polls: 7 }, balanceSol: 'x' });
  assert.deepEqual(s.open, []);
  assert.deepEqual(s.closed, []);
  assert.equal(s.feed.polls, 7);
  assert.equal(s.feed.feeClaims, 0);
  assert.equal(s.feed.jupiter.checks, 0);
  // Saldo rusak: NaN sampai sanitize menghitung ulang dari modal
  // lama 0,5 + PnL 0 (bukan modal baru 5, top-up belum diterapkan).
  assert.ok(Number.isNaN(s.balanceSol));
  assert.equal(s.paperCapitalSol, null);
  assert.deepEqual(s.paperTopUps, []);
  sanitizeState(s);
  assert.equal(s.balanceSol, 0.5);
  assert.equal(normalizeState(null).balanceSol, 5); // state baru modal 5 SOL
  assert.equal(normalizeState([1, 2]).closed.length, 0);
});
check('top-up modal paper satu kali ke state lama tanpa reset/PnL dobel', () => {
  // Persis state VPS 16 Des 2026 11:03 WIB: saldo 0,1164 SOL,
  // PnL -0,3836 SOL, 2 posisi terbuka (eksposur 0,1 SOL) sehingga
  // gerbang saldo memblokir posisi ketiga.
  const now = Date.now();
  const s = normalizeState({
    balanceSol: 0.1164, realizedPnlSol: -0.3836, pnlTodaySol: -0.3836,
    tradesToday: 71, signalsToday: 2282,
    open: [
      { id: 'o1', mint: 'MintA', entryPriceUsd: 1, lastPriceUsd: 1, sizeSol: 0.05, openedAt: now },
      { id: 'o2', mint: 'MintB', entryPriceUsd: 1, lastPriceUsd: 1, sizeSol: 0.05, openedAt: now },
    ],
    closed: [{ id: 'c1', mint: 'MintC', netPct: -20, pnlSol: -0.01, closedAt: now }],
    signals: [], feed: {},
  });
  sanitizeState(s);
  assert.equal(openBlockReason(s, 'MintBaru', now), 'saldo_tidak_cukup');
  const rec = applyPaperTopUp(s, undefined, now);
  assert.ok(rec);
  assert.equal(rec.amountSol, 4.5);
  assert.ok(Math.abs(s.balanceSol - 4.6164) < 1e-9); // 0,1164 + 4,5
  assert.equal(s.paperCapitalSol, 5);
  assert.equal(s.realizedPnlSol, -0.3836); // top-up bukan PnL
  assert.equal(s.closed.length, 1); // sampel tidak direset
  assert.equal(s.open.length, 2);
  assert.equal(openBlockReason(s, 'MintBaru', now), null); // jalan terus
  // Restart berikutnya: penanda idempoten, tidak menambah lagi.
  const s2 = normalizeState(JSON.parse(JSON.stringify(s)));
  sanitizeState(s2);
  assert.equal(applyPaperTopUp(s2, undefined, now + 1000), null);
  assert.ok(Math.abs(s2.balanceSol - 4.6164) < 1e-9);
  assert.equal(s2.paperTopUps.length, 1);
  // State baru/reset sudah modal 5: top-up tidak diterapkan.
  const fresh = freshState();
  assert.equal(fresh.balanceSol, 5);
  assert.equal(applyPaperTopUp(fresh, undefined, now), null);
  assert.equal(fresh.balanceSol, 5);
  // Ringkasan memisahkan modal/top-up dari PnL.
  const summary = summaryText(s, now);
  assert.ok(summary.includes('modal paper 5,0000 SOL'));
  assert.ok(summary.includes('top-up paper +4,5000 SOL tercatat, bukan PnL'));
  assert.ok(summary.includes('PnL total -0,3836 SOL'));
  assert.equal(publicState(s, now).paperCapitalSol, 5);
});
{
  // Satu endpoint discovery gagal: sumber lain tetap dipakai.
  const realFetch = globalThis.fetch;
  _resetGtRateForTest();
  globalThis.fetch = async (url) => {
    if (String(url).includes('trending_pools')) throw new Error('HTTP 429');
    return { ok: true, json: async () => ({ data: [] }) };
  };
  try {
    const found = await fetchDiscovery(Date.now(), { force: true, sleep: async () => {}, random: () => 0 });
    assert.equal(found.size, 0);
    assert.equal(found.errors.length, 1);
    assert.ok(found.errors[0].includes('trending'));
  } finally { globalThis.fetch = realFetch; }
  // Semua GT gagal: tidak throw, siklus lanjut dari fee claim saja.
  _resetGtRateForTest();
  globalThis.fetch = async () => { throw new Error('down'); };
  try {
    const found = await fetchDiscovery(Date.now(), { force: true, sleep: async () => {}, random: () => 0 });
    assert.equal(found.size, 0);
    assert.equal(found.errors.length, 2);
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
  n += 1; console.log('ok audit: discovery sebagian gagal tidak membuang sumber lain');
}
{
  // DexScreener gagal total: enrichment jatuh ke cadangan GT, dan
  // tanpa cadangan mint absen (jalur stale posisi), bukan throw.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('HTTP 429'); };
  try {
    const gt = { symbol: 'GT', priceUsd: 0.001, mcUsd: 50_000, liquidityUsd: 9_000, enrichmentSource: 'geckoterminal' };
    const withFb = await enrich(['MintFb'], new Map([['MintFb', gt]]));
    assert.equal(withFb.get('MintFb').priceUsd, 0.001);
    const noFb = await enrich(['MintFb']);
    assert.equal(noFb.has('MintFb'), false);
  } finally { globalThis.fetch = realFetch; }
  n += 1; console.log('ok audit: enrich DexScreener gagal jatuh ke cadangan/stale, tidak throw');
}
check('audit: mergeEnrichment tidak mencampur field pool lain', () => {
  const ds = { priceUsd: 0.001, mcUsd: 0, liquidityUsd: 0, pairAddress: 'PoolA', enrichmentSource: 'dexscreener' };
  const gtOther = { priceUsd: 0.002, mcUsd: 99_000, liquidityUsd: 50_000, pairAddress: 'PoolB', enrichmentSource: 'geckoterminal' };
  const merged = mergeEnrichment(ds, gtOther);
  assert.equal(merged.mcUsd, 0); // MC pool lain tidak dipinjam
  assert.equal(merged.liquidityUsd, 0);
  const gtSame = { ...gtOther, pairAddress: 'PoolA' };
  assert.equal(mergeEnrichment(ds, gtSame).mcUsd, 99_000);
});
check('audit: momentum data pc hilang tidak dapat poin gratis', () => {
  const m = momentumScore({ ...good, pcM5: null, pcH1: null });
  assert.equal(m.parts.pcM5, 0);
  assert.equal(m.parts.pcH1, 0);
});
check('audit: parseDotEnv membuang komentar sebaris dari key', () => {
  assert.equal(parseDotEnv('JUPITER_API_KEY=abc123 # catatan user').JUPITER_API_KEY, 'abc123');
  assert.equal(parseDotEnv('JUPITER_API_KEY="abc #123"').JUPITER_API_KEY, 'abc #123');
});
check('audit: escapeHtml menetralkan simbol token jahat', () => {
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escapeHtml('a"b\'c&d'), 'a&quot;b&#39;c&amp;d');
});
{
  // Harga SOL Jupiter tidak ter-cache selamanya: quote kedua sesudah
  // 61 detik memakai harga SOL baru.
  _resetJupiterForTest();
  let solPrice = 50;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/price/v3')) {
      const id = decodeURIComponent(u.split('ids=')[1]);
      const info = id === SOL_MINT
        ? { decimals: 9, usdPrice: solPrice }
        : { decimals: 6, usdPrice: 0.00005 };
      return { ok: true, json: async () => ({ [id]: info }) };
    }
    // Entry 0,05 SOL -> 50.000 token: harga implisit = 0,05*solPrice/50000.
    return { ok: true, json: async () => ({
      outAmount: '50000000000', router: 'metis', feeBps: 10, priceImpact: 0.1,
      inUsdValue: 2.5, outUsdValue: 2.45,
    }) };
  };
  const env = { JUPITER_API_KEY: 'mock-key' };
  const t0 = Date.now();
  const q1 = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05,
    observedPriceUsd: 0.00005, env, fetchImpl, now: t0,
  });
  assert.ok(Math.abs(q1.diffPct) < 0.01, `q1 diff ${q1.diffPct}`);
  solPrice = 100; // SOL naik 2x; harga observasi token ikut 2x
  const q2 = await jupiterQuoteCheck({
    mint: 'Mint111', side: 'entry', sizeSol: 0.05,
    observedPriceUsd: 0.0001, env, fetchImpl, now: t0 + 61_000,
  });
  assert.equal(q2.solUsdPrice, 100);
  assert.ok(Math.abs(q2.diffPct) < 0.01, `q2 diff ${q2.diffPct} (cache basi akan -50%)`);
  _resetJupiterForTest();
  n += 1; console.log('ok audit: harga SOL Jupiter segar sesudah 60 detik, bukan cache selamanya');
}
{
  // Stream fee: subscription error memicu reconnect, bukan diam;
  // mode mati tetap punya notifications() untuk smoke.
  const realWs = globalThis.WebSocket;
  const instances = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.sent = []; instances.push(this); }
    send(m) { this.sent.push(m); }
    close() { this.onclose?.(); }
  };
  try {
    const logs = [];
    const stream = startFeeClaimStream(() => {}, { feeClaimEnabled: true, wsUrl: 'ws://x', minFeeClaimSol: 2 },
      (...a) => logs.push(a.join(' ')));
    const ws = instances[0];
    ws.onopen();
    assert.equal(ws.sent.length, 2);
    ws.onmessage({ data: JSON.stringify({ id: 1, error: { code: -32000, message: 'subscription rejected' } }) });
    assert.ok(logs.some(l => l.includes('subscription error')));
    stream.stop();
    const off = startFeeClaimStream(() => {}, { feeClaimEnabled: false }, () => {});
    assert.equal(off.notifications(), 0);
    off.stop();
  } finally { globalThis.WebSocket = realWs; }
  n += 1; console.log('ok audit: fee stream subscription error reconnect, mode mati aman');
}
check('audit: quoteStats label tidak sah tidak dobel dihitung gagal', () => {
  const s = freshState();
  s.closed = [{ netPct: 48, pnlSol: 0.024, closedAt: Date.now(),
    jupiterExit: { ok: false, side: 'exit', invalid: 'selisih_tidak_masuk_akal', diffPct: null, rawDiffPct: -99.97 } }];
  const q = quoteStats(s);
  assert.equal(q.invalid, 1);
  assert.equal(q.failed, 0);
});


const noSleep = async () => {};
const gtPoolFor = (mint) => ({
  attributes: { ...gtPool.attributes, address: `Pool${mint}` },
  relationships: {
    base_token: { data: { id: `solana_${mint}` } },
    quote_token: gtPool.relationships.quote_token,
    dex: { data: { id: 'pumpswap' } },
  },
});
{
  // Kadens: trending tiap 60dtk, graduated tiap 3 menit (pertama +60dtk).
  // Cache hanya label overlap; mint cache-saja tidak jadi kandidat.
  _resetGtRateForTest();
  const realFetch = globalThis.fetch;
  const urls = [];
  const t0 = Date.parse('2026-12-15T09:00:00Z');
  globalThis.fetch = async (url) => {
    const u = String(url); urls.push(u);
    const data = u.includes('trending_pools')
      ? [gtPoolFor('MintA'), gtPoolFor('MintB')] : [gtPoolFor('MintA')];
    return { ok: true, json: async () => ({ data }) };
  };
  const opts = { sleep: noSleep, random: () => 0 };
  try {
    let found = await fetchDiscovery(t0, opts);
    assert.deepEqual(found.gtMeta.fetched, ['trending_gecko']);
    assert.equal(found.size, 2);
    found = await fetchDiscovery(t0 + 30_000, opts);
    assert.equal(found.size, 0); // cache-saja tidak dievaluasi/dibuka
    assert.equal(found.gtMeta.cachedOnly, 2);
    assert.ok(found.cachedSources.get('MintA').has('trending_gecko'));
    assert.equal(urls.length, 1);
    found = await fetchDiscovery(t0 + 60_000, opts);
    assert.deepEqual(found.gtMeta.fetched, ['trending_gecko', 'graduated']);
    assert.ok(found.get('MintA').sources.has('graduated'));
    assert.ok(found.get('MintA').sources.has('trending_gecko'));
    found = await fetchDiscovery(t0 + 120_000, opts);
    assert.deepEqual(found.gtMeta.fetched, ['trending_gecko']); // graduated kadens
    assert.ok(found.get('MintA').sources.has('graduated')); // label cache
    assert.equal(found.get('MintA').gt.enrichmentSource, 'geckoterminal');
    found = await fetchDiscovery(t0 + 245_000, opts); // graduated jatuh tempo 65+180dtk
    assert.deepEqual(found.gtMeta.fetched, ['trending_gecko', 'graduated']);
    assert.equal(urls.filter(u => u.includes('new_pools')).length, 2);
    n += 1; console.log('ok 429 tahap2: graduated 3 menit, cache hanya label, cache-saja bukan kandidat');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
}
{
  // Anggaran total GT 3/menit; OHLCV hanya kandidat lolos maks 1/menit.
  _resetGtRateForTest();
  const realFetch = globalThis.fetch;
  const urls = [];
  const t0 = Date.parse('2026-12-15T09:10:00Z');
  globalThis.fetch = async (url) => {
    const u = String(url); urls.push(u);
    if (u.includes('/ohlcv/')) {
      return { ok: true, json: async () => ({
        data: { attributes: { ohlcv_list: [[t0 / 1000 - 60, 1, 0.00008, 1, 1, 1]] } },
      }) };
    }
    return { ok: true, json: async () => ({ data: [] }) };
  };
  const opts = { sleep: noSleep, random: () => 0 };
  try {
    assert.equal(await poolHighUsd('NonLolosPool', t0, opts), null);
    assert.equal(urls.length, 0); // non-lolos: nol request
    await fetchDiscovery(t0, { force: true, ...opts }); // 2 discovery
    assert.ok(await poolHighUsd('LolosPool1', t0, { priority: true, ...opts }));
    assert.equal(urls.length, 3); // total mentok 3/menit
    assert.equal(await poolHighUsd('LolosPool2', t0, { priority: true, ...opts }), null);
    assert.equal(urls.length, 3);
    const st = gtRateStats(t0);
    assert.equal(st.requestsLastMinute, 3);
    assert.equal(st.ohlcvSkippedNonPriority, 1);
    assert.equal(st.ohlcvSkippedBudget, 1);
    assert.ok(await poolHighUsd('LolosPoolBaru', t0 + 71_000, { priority: true, ...opts }));
    n += 1; console.log('ok 429 tahap2: total GT 3/menit, OHLCV hanya lolos 1/menit');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
}
{
  // Cache high sukses 10 menit.
  _resetGtRateForTest();
  const realFetch = globalThis.fetch;
  let calls = 0;
  const t0 = Date.parse('2026-12-15T09:20:00Z');
  globalThis.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => ({
      data: { attributes: { ohlcv_list: [[t0 / 1000 - 60, 1, 0.00008, 1, 1, 1]] } },
    }) };
  };
  const opts = { priority: true, sleep: noSleep, random: () => 0 };
  try {
    assert.ok(await poolHighUsd('CachePool10m', t0, opts));
    assert.ok(await poolHighUsd('CachePool10m', t0 + 9 * 60_000, opts));
    assert.equal(calls, 1);
    assert.ok(await poolHighUsd('CachePool10m', t0 + GT_LIMITS.highCacheMs + 1000, opts));
    assert.equal(calls, 2);
    n += 1; console.log('ok 429 tahap2: cache high60m sukses 10 menit');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
}
{
  // 429: semua GT berhenti, backoff eksponensial 2 -> 4 menit,
  // sumber lain tidak ditembak pada siklus yang sama.
  _resetGtRateForTest();
  const realFetch = globalThis.fetch;
  const urls = [];
  const t0 = Date.parse('2026-12-15T09:30:00Z');
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: false, status: 429, statusText: 'Too Many Requests',
      headers: { get: () => null }, json: async () => ({}) };
  };
  const opts = { sleep: noSleep, random: () => 0 };
  try {
    let found = await fetchDiscovery(t0, { force: true, ...opts });
    assert.equal(urls.length, 1); // graduated tidak ditembak sesudah 429
    assert.equal(found.errors.length, 1);
    assert.equal(gtRateStats(t0).cooldownRemainingMs, 120_000);
    found = await fetchDiscovery(t0 + 60_000, opts);
    assert.equal(urls.length, 1); // backoff: nol request GT
    assert.ok(found.gtMeta.skipped.some(x => x.endsWith(':backoff')));
    assert.equal(await poolHighUsd('BackoffPool', t0 + 60_000, { priority: true, ...opts }), null);
    assert.equal(urls.length, 1);
    found = await fetchDiscovery(t0 + 121_000, opts);
    assert.equal(urls.length, 2); // satu percobaan sesudah cooldown
    assert.equal(gtRateStats(t0 + 121_000).cooldownRemainingMs, 240_000);
    assert.equal(gtRateStats(t0 + 121_000).rateLimited, 2);
    n += 1; console.log('ok 429 tahap2: backoff eksponensial semua GT 2->4 menit');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
}
{
  // Retry-After jadi lantai backoff; jitter jarak antar request GT.
  _resetGtRateForTest();
  const realFetch = globalThis.fetch;
  const t0 = Date.parse('2026-12-15T09:40:00Z');
  globalThis.fetch = async (url) => {
    if (String(url).includes('/ohlcv/')) {
      return { ok: false, status: 429, statusText: 'Too Many Requests',
        headers: { get: (h) => (h === 'retry-after' ? '600' : null) },
        json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ data: [] }) };
  };
  try {
    assert.equal(await poolHighUsd('RetryAfterPool', t0,
      { priority: true, sleep: noSleep, random: () => 0 }), null);
    assert.equal(gtRateStats(t0).cooldownRemainingMs, 600_000);
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }

  const sleeps = [];
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });
  try {
    await fetchDiscovery(t0, {
      force: true, random: () => 0.5,
      sleep: async (ms) => { sleeps.push(ms); },
    });
    assert.deepEqual(sleeps, [7_500]); // 5dtk + jitter 2,5dtk
    const text = funnelText({
      discovery: 10, bySource: { trending_gecko: 10 }, enriched: 9, enrichmentFallback: 1,
      evaluated: 9, passed: 1, opened: 1, rejectReasons: {},
      gt: { discovery: 1, ohlcv: 1, ohlcvCacheHits: 0, skippedBudget: 0,
        skippedCadence: 1, skippedBackoff: 0, skippedNonPriority: 2,
        cachedOnly: 3, rateLimited: 1, cooldownSec: 120 },
    });
    assert.ok(text.includes('request GT siklus ini discovery 1 + OHLCV label 1'));
    assert.ok(text.includes('kadens 1'));
    assert.ok(text.includes('kena 429 x1'));
    assert.ok(text.includes('backoff GT sisa 120dtk'));
    n += 1; console.log('ok 429 tahap2: Retry-After lantai backoff, jitter antar request, funnel GT');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }
}


{
  // Kategori Jupiter terlalu mapan: Gecko kembali utama, Jupiter
  // recent+watchlist tambahan. Hanya token fit pita Degen yang masuk
  // discovery; newborn/terlalu tua tidak membanjiri funnel.
  _resetGtRateForTest(); _resetJupiterTrendingForTest();
  const realFetch = globalThis.fetch;
  const urls = []; const headersSeen = [];
  const t0 = Date.parse('2026-12-15T10:00:00Z');
  const mk = (id, ageMin, mcap, liquidity) => ({
    id, symbol: id.slice(0, 4), usdPrice: 0.00005, mcap, fdv: mcap,
    liquidity, holderCount: 321, organicScore: 77,
    stats5m: { priceChange: 5, buyVolume: 9_000 },
    stats1h: { priceChange: 40, buyVolume: 15_000, sellVolume: 5_000, numBuys: 120, numSells: 60 },
    firstPool: { id: 'Pool' + id.slice(0, 4), createdAt: new Date(t0 - ageMin * 60_000).toISOString() },
    createdAt: new Date(t0 - ageMin * 60_000).toISOString(),
  });
  const fitToken = mk('JupFitMint1111111111111111111111111111111', 30, 50_000, 12_000);
  const newborn = mk('JupNewMint1111111111111111111111111111111', 1, 2_000, 1_500);
  const oldToken = mk('JupOldMint1111111111111111111111111111111', 600, 50_000, 12_000);
  let recentCalls = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url); urls.push(u); headersSeen.push(init?.headers || {});
    if (u.includes('api.jup.ag/tokens/v2/recent')) {
      recentCalls += 1;
      return { ok: true, json: async () => (recentCalls === 1 ? [fitToken, newborn, oldToken] : []) };
    }
    if (u.includes('api.jup.ag/tokens/v2/search')) {
      // Watchlist refresh: newborn naik masuk pita Degen.
      return { ok: true, json: async () => [{ ...newborn, mcap: 40_000, liquidity: 9_000 }] };
    }
    return { ok: true, json: async () => ({ data: [] }) };
  };
  try {
    const found = await fetchDiscovery(t0, {
      force: true, sleep: noSleep, random: () => 0,
      env: { JUPITER_API_KEY: 'test-key' },
    });
    assert.equal(found.universe, 'trending_gecko+recent_jupiter');
    assert.ok(urls.some(u => u.includes('recent?limit=100')), urls.join(' '));
    assert.ok(!urls.some(u => u.includes('toptrending')), 'kategori mapan tidak dipakai');
    assert.ok(urls.some(u => u.includes('trending_pools')), 'GT trending utama tetap jalan');
    assert.ok(urls.some(u => u.includes('new_pools')), 'graduated GT tetap');
    assert.equal(headersSeen[0]['x-api-key'], 'test-key');
    const entry = found.get(fitToken.id);
    assert.ok(entry.sources.has('recent_jupiter'));
    assert.equal(entry.gt.enrichmentSource, 'jupiter_recent');
    assert.equal(entry.gt.mcUsd, 50_000);
    assert.ok(!found.has(oldToken.id), 'token tua kategori/recent tidak masuk');
    assert.equal(found.jupiterMeta.seen, 3);
    assert.equal(found.jupiterMeta.fit, 1);
    // Siklus berikut: recent kosong, watchlist search menemukan
    // newborn yang sudah naik fit; kadens tetap 1 siklus/menit.
    const found2 = await fetchDiscovery(t0 + 60_000, {
      sleep: noSleep, random: () => 0, env: { JUPITER_API_KEY: 'test-key' },
    });
    assert.ok(found2.get(newborn.id)?.sources.has('recent_jupiter'));
    assert.ok(found2.jupiterMeta.requests <= 4, 'anggaran Jupiter discovery <=4/menit');
    const before = urls.length;
    const found3 = await fetchDiscovery(t0 + 90_000, {
      sleep: noSleep, random: () => 0, env: { JUPITER_API_KEY: 'test-key' },
    });
    assert.equal(found3.jupiterMeta.skipped, 'kadens');
    assert.ok(!urls.slice(before).some(u => u.includes('api.jup.ag')));
    n += 1; console.log('ok Jupiter recent+watchlist fit saja, Gecko utama, kadens/anggaran');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); _resetJupiterTrendingForTest(); }
}
{
  // 429 Jupiter: backoff recent, Gecko utama tetap jalan.
  _resetGtRateForTest(); _resetJupiterTrendingForTest();
  const realFetch = globalThis.fetch;
  const urls = [];
  const t0 = Date.parse('2026-12-15T10:10:00Z');
  globalThis.fetch = async (url) => {
    const u = String(url); urls.push(u);
    if (u.includes('api.jup.ag')) {
      return { ok: false, status: 429, statusText: 'Too Many Requests',
        headers: { get: () => null }, json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ data: [] }) };
  };
  try {
    const found = await fetchDiscovery(t0, {
      force: true, sleep: noSleep, random: () => 0,
      env: { JUPITER_API_KEY: 'test-key' },
    });
    assert.equal(found.jupiterMeta.rateLimited, 1);
    assert.ok(found.errors[0].includes('recent_jupiter'));
    assert.ok(urls.some(u => u.includes('trending_pools')), 'Gecko utama tidak ikut mati');
    assert.ok(jupiterTrendingStats(t0).cooldownRemainingMs >= 120_000);
    const before = urls.length;
    await fetchDiscovery(t0 + 60_000, {
      force: true, sleep: noSleep, random: () => 0,
      env: { JUPITER_API_KEY: 'test-key' },
    });
    assert.ok(!urls.slice(before).some(u => u.includes('api.jup.ag')));
    n += 1; console.log('ok Jupiter recent 429 backoff, Gecko utama tetap');
  } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); _resetJupiterTrendingForTest(); }
}
check('jupiterTokenEnrichment parse field recent/search', () => {
  const e = jupiterTokenEnrichment({
    symbol: 'X', usdPrice: 0.001, fdv: 60_000, liquidity: 9_000,
    stats5m: { priceChange: 3 }, stats1h: { priceChange: 20, buyVolume: 8_000, sellVolume: 2_000, numBuys: 80, numSells: 20 },
    firstPool: { id: 'PoolX', createdAt: '2026-12-15T09:30:00Z' },
  });
  assert.equal(e.mcUsd, 60_000);
  assert.equal(e.volumeH1Usd, 10_000);
  assert.equal(e.pcM5, 3);
  assert.equal(e.enrichmentSource, 'jupiter_recent');
});

check('salin keterangan: clipboard aman, fallback HTTP, kotak manual terpilih', () => {
  // Mini App dibuka lewat HTTP IP publik (bukan secure context):
  // navigator.clipboard tidak boleh jadi satu-satunya jalur.
  assert.ok(MINIAPP_PAGE.includes('window.isSecureContext&&navigator.clipboard'));
  assert.ok(MINIAPP_PAGE.includes("document.execCommand('copy')"));
  assert.ok(MINIAPP_PAGE.includes('function fallbackCopy(text)'));
  assert.ok(MINIAPP_PAGE.includes('id="sumText" readonly'));
  assert.ok(MINIAPP_PAGE.includes('Pilih semua teks'));
  assert.ok(MINIAPP_PAGE.includes('tekan lama lalu pilih Salin'));
  // Refresh poll tidak menimpa pilihan manual sampai kotak ditutup.
  assert.ok(MINIAPP_PAGE.includes('if(!copyManual)document.getElementById'));
  // Umpan balik jelas untuk sukses maupun data belum termuat.
  assert.ok(MINIAPP_PAGE.includes('Keterangan tersalin, siap ditempel.'));
  assert.ok(MINIAPP_PAGE.includes('Data belum termuat'));
});

// --- Integrasi GMGN trenches + label keamanan shadow ---
{
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const keyPath = '/tmp/overlap-gmgn-test-key.pem';
  writeFileSync(keyPath, pem, { mode: 0o600 });
  const gmgnEnv = { GMGN_API_KEY: 'test-key', GMGN_PRIVATE_KEY_PATH: keyPath };
  try {
    check('GMGN signing Ed25519 pesan resmi terverifikasi, query terurut', () => {
      assert.equal(gmgnSortedQuery({ b: ['2', '10'], a: 1 }), 'a=1&b=10&b=2');
      const params = { chain: 'sol', timestamp: 1_700_000_000, client_id: 'uuid-uji' };
      const body = { version: 'v2' };
      const sig = gmgnSign(pem, '/v1/trenches', params, body, params.timestamp);
      const msg = gmgnSignMessage('/v1/trenches', params, body, params.timestamp);
      assert.equal(msg, '/v1/trenches:chain=sol&client_id=uuid-uji&timestamp=1700000000:{"version":"v2"}:1700000000');
      assert.ok(cryptoVerify(null, Buffer.from(msg), publicKey, Buffer.from(sig, 'base64')));
      // Body trenches: filter server disamakan dengan Degen lokal,
      // tanpa filter tambahan di luar Degen (smart degen dsb.).
      const trenchesBody = gmgnTrenchesBody();
      assert.equal(trenchesBody.completed.min_smart_degen_count, undefined);
      assert.ok(trenchesBody.completed.launchpad_platform.includes('Pump.fun'));
      assert.deepEqual(gmgnServerFilters(), {
        min_marketcap: 25_000, max_marketcap: 100_000,
        min_liquidity: 6_000, min_holder_count: 30, max_created: '60m',
      });
      for (const [k, v] of Object.entries(GMGN_SERVER_FILTERS)) {
        assert.equal(trenchesBody.completed[k], v, `body trenches ${k}`);
      }
      // Flow 1 jam/prescore/momentum tidak dipetakan ke server
      // (GMGN hanya net buy 24 jam): tetap disaring lokal.
      assert.equal(trenchesBody.completed.min_net_buy_24h, undefined);
    });
    check('GMGN aktivasi butuh API key + file private key Ed25519 sah', () => {
      assert.deepEqual(gmgnStatus({}), { enabled: false, reason: 'tanpa_api_key' });
      assert.equal(gmgnStatus({ GMGN_API_KEY: 'x', GMGN_PRIVATE_KEY_PATH: '/tmp/tidak-ada-gmgn.pem' }).enabled, false);
      assert.equal(gmgnStatus(gmgnEnv).enabled, true);
      const badPath = '/tmp/overlap-gmgn-test-bad.pem';
      writeFileSync(badPath, 'bukan pem');
      assert.equal(gmgnStatus({ GMGN_API_KEY: 'x', GMGN_PRIVATE_KEY_PATH: badPath }).reason,
        'private_key_tidak_valid');
      unlinkSync(badPath);
    });
    check('GMGN parse label keamanan trenches/info/security, kosong=null bukan 0', () => {
      const row = {
        address: 'GmgnMint11111111111111111111111111111111111', symbol: 'GM',
        usd_market_cap: 50_000, liquidity: 12_000, volume_1h: 9_000,
        price: '0.00005', price_change_percent5m: 4, price_change_percent1h: 30,
        created_timestamp: 1_700_000_000, holder_count: 321,
        bundler_trader_amount_rate: 0.42, sniper_count: 7,
        rat_trader_amount_rate: 0.03, suspected_insider_hold_rate: 0.02,
        creator_balance_rate: 0.01, dev_team_hold_rate: 0.005,
        top_10_holder_rate: 0.18, smart_degen_count: 3, renowned_count: 1,
        rug_ratio: 0.1, is_wash_trading: false, renounced_mint: true,
        renounced_freeze_account: 'yes', launchpad_platform: 'Pump.fun',
      };
      const label = parseGmgnSecurity(row);
      assert.equal(label.measured, true);
      assert.equal(label.bundlerPct, 42);
      assert.equal(label.sniperCount, 7);
      assert.equal(label.insiderPct, 3);
      assert.equal(label.devPct, 1);
      assert.equal(label.top10Pct, 18);
      assert.equal(label.smartDegenCount, 3);
      assert.equal(label.renouncedFreeze, true);
      const enr = gmgnTrenchesEnrichment(row);
      assert.equal(enr.mcUsd, 50_000);
      assert.equal(enr.enrichmentSource, 'gmgn_trenches');
      assert.equal(enr.oldestPairAt, 1_700_000_000_000);
      const infoLabel = parseGmgnSecurity({},
        { stat: { top_bundler_trader_percentage: 0.1, top_10_holder_rate: 0.2 },
          wallet_tags_stat: { smart_wallets: 2, sniper_wallets: 4 } },
        { creator_balance_rate: 0, rat_trader_amount_rate: null });
      assert.equal(infoLabel.bundlerPct, 10);
      assert.equal(infoLabel.devPct, 0); // nol terukur tetap 0
      assert.equal(infoLabel.insiderPct, null); // kosong tidak jadi 0
      assert.equal(parseGmgnSecurity({}).measured, false);
    });

    // Discovery: trenches_gmgn menggantikan trending_gecko, graduated
    // GT tetap, label menempel, funnel terbaca.
    _resetGtRateForTest(); _resetGmgnForTest();
    const realFetch = globalThis.fetch;
    const urls = []; const seenHeaders = []; const seenBodies = [];
    const t0 = Date.parse('2026-12-15T16:00:00Z');
    const row = {
      address: 'GmgnMint11111111111111111111111111111111111', symbol: 'GM',
      usd_market_cap: 50_000, liquidity: 12_000, volume_1h: 9_000,
      price: '0.00005', price_change_percent5m: 4, price_change_percent1h: 30,
      buys_1h: 90, sells_1h: 40,
      created_timestamp: t0 / 1000 - 1800, holder_count: 321,
      bundler_trader_amount_rate: 0.42, sniper_count: 7,
      rat_trader_amount_rate: 0.03, creator_balance_rate: 0.01,
      top_10_holder_rate: 0.18, smart_degen_count: 3,
    };
    globalThis.fetch = async (url, init) => {
      const u = String(url); urls.push(u); seenHeaders.push(init?.headers || {});
      if (init?.body) seenBodies.push(JSON.parse(init.body));
      if (u.includes('openapi.gmgn.ai/v1/trenches')) {
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['X-APIKEY'], 'test-key');
        assert.ok(u.includes('timestamp=') && u.includes('client_id='));
        assert.equal(init.headers['X-Signature'], undefined); // rute normal
        return { ok: true, json: async () => ({ code: 0, data: { completed: [row] } }) };
      }
      return { ok: true, json: async () => ({ data: [] }) };
    };
    try {
      const found = await fetchDiscovery(t0, {
        force: true, sleep: noSleep, random: () => 0, env: gmgnEnv,
      });
      assert.equal(found.universe, 'trenches_gmgn_filter_degen');
      // Body request mock membawa filter server = Degen lokal.
      const sent = seenBodies.find(b => b.completed);
      assert.equal(sent.completed.min_marketcap, 25_000);
      assert.equal(sent.completed.max_marketcap, 100_000);
      assert.equal(sent.completed.min_liquidity, 6_000);
      assert.equal(sent.completed.min_holder_count, 30);
      assert.equal(sent.completed.max_created, '60m');
      assert.deepEqual(found.gmgnMeta.serverFilters, { ...GMGN_SERVER_FILTERS });
      assert.ok(!urls.some(u => u.includes('trending_pools')), 'trending_gecko digantikan');
      assert.ok(urls.some(u => u.includes('new_pools')), 'graduated GT tetap');
      const entry = found.get(row.address);
      assert.ok(entry.sources.has('trenches_gmgn'));
      assert.equal(entry.gmgn.bundlerPct, 42);
      assert.equal(entry.gt.enrichmentSource, 'gmgn_trenches');
      assert.equal(found.gmgnMeta.seen, 1);
      assert.equal(found.gmgnMeta.requests, 1);
      const text = funnelText({
        discovery: 1, bySource: { trenches_gmgn: 1 }, universe: found.universe,
        enriched: 1,
        enrichmentFallback: 1, evaluated: 1, passed: 0, opened: 0,
        rejectReasons: {}, gmgn: { ...found.gmgnMeta, labelRequests: 2 },
      });
      assert.ok(text.includes('GMGN trenches request 1 terlihat 1 masuk 1 label token request 2'));
      assert.ok(text.includes('universe trenches_gmgn_filter_degen'));
      assert.ok(text.includes('filter server=Degen MC $25000-100000 liq>=$6000 holder>=30 umur<=60m'));
      // Kadens 1 menit: siklus berikut cache hanya label, bukan kandidat.
      const found2 = await fetchDiscovery(t0 + 30_000, {
        sleep: noSleep, random: () => 0, env: gmgnEnv,
      });
      assert.equal(found2.size, 0);
      assert.ok(found2.cachedSources.get(row.address)?.has('trenches_gmgn'));
      assert.equal(found2.gmgnMeta.skipped, 'kadens');
      n += 1; console.log('ok GMGN trenches menggantikan trending_gecko, graduated tetap, kadens/cache label');
    } finally { globalThis.fetch = realFetch; _resetGtRateForTest(); }

    // 429 GMGN: backoff menghormati reset_at, nol request selama
    // cooldown, dan TIDAK fallback diam-diam ke trending_gecko.
    _resetGmgnForTest(); _resetGtRateForTest();
    const urls429 = [];
    globalThis.fetch = async (url) => {
      const u = String(url); urls429.push(u);
      if (u.includes('openapi.gmgn.ai')) {
        return { ok: false, status: 429, statusText: 'Too Many Requests',
          headers: { get: () => null },
          json: async () => ({ code: 429, reset_at: t0 / 1000 + 600 }) };
      }
      return { ok: true, json: async () => ({ data: [] }) };
    };
    try {
      const found = await fetchDiscovery(t0, {
        force: true, sleep: noSleep, random: () => 0, env: gmgnEnv,
      });
      assert.equal(found.gmgnMeta.rateLimited, 1);
      assert.equal(found.gmgnMeta.cooldownSec, 600);
      assert.ok(found.errors[0].includes('trenches_gmgn'));
      const before = urls429.length;
      const found2 = await fetchDiscovery(t0 + 60_000, {
        force: true, sleep: noSleep, random: () => 0, env: gmgnEnv,
      });
      assert.equal(found2.gmgnMeta.skipped, 'backoff');
      assert.ok(!urls429.slice(before).some(u => u.includes('openapi.gmgn.ai')));
      assert.ok(!urls429.some(u => u.includes('trending_pools')), 'tanpa fallback diam-diam');
      n += 1; console.log('ok GMGN 429 backoff reset_at, tanpa fallback trending_gecko');
    } finally { globalThis.fetch = realFetch; _resetGmgnForTest(); _resetGtRateForTest(); }

    // Label token info/security untuk sinyal non-trenches + cache.
    _resetGmgnForTest();
    let labelCalls = 0;
    const labelFetch = async (url) => {
      labelCalls += 1;
      if (String(url).includes('/token/info')) {
        return { ok: true, json: async () => ({ code: 0, data: {
          stat: { top_bundler_trader_percentage: 0.5, top_10_holder_rate: 0.25 },
          wallet_tags_stat: { smart_wallets: 0, sniper_wallets: 9 },
        } }) };
      }
      return { ok: true, json: async () => ({ code: 0, data: {
        creator_balance_rate: 0.02, rat_trader_amount_rate: 0.04,
      } }) };
    };
    const lab = await gmgnTokenLabel(row.address, t0, { env: gmgnEnv, fetchImpl: labelFetch });
    assert.equal(lab.bundlerPct, 50);
    assert.equal(lab.smartDegenCount, 0);
    assert.equal(lab.devPct, 2);
    await gmgnTokenLabel(row.address, t0 + 60_000, { env: gmgnEnv, fetchImpl: labelFetch });
    assert.equal(labelCalls, 2); // cache 30 menit
    assert.equal(gmgnStats(t0).labelRequests, 2);
    assert.equal(await gmgnTokenLabel(row.address, t0, { env: {}, fetchImpl: labelFetch }), null);
    n += 1; console.log('ok GMGN token info/security label + cache, tanpa key null');
    _resetGmgnForTest();

    check('shadow GMGN: kelompok trenches/smart/bundler, bukan gerbang', () => {
      const cand = { ...good, sources: ['trenches_gmgn'] };
      const shadow = buildShadowLabel(cand, evaluate(cand), {
        gmgn: parseGmgnSecurity({ bundler_trader_amount_rate: 0.42, smart_degen_count: 3 }),
      });
      assert.equal(shadow.gmgn.bundlerPct, 42);
      const s = freshState();
      s.closed = [
        { netPct: 10, pnlSol: 0.005, closedAt: Date.now(), shadow },
        { netPct: -10, pnlSol: -0.005, closedAt: Date.now(),
          shadow: buildShadowLabel(good, evaluate(good), {
            gmgn: parseGmgnSecurity({ bundler_trader_amount_rate: 0.1, smart_degen_count: 0 }),
          }) },
      ];
      const sh = shadowStats(s);
      assert.equal(sh.groups.trenchesGmgn.ada.n, 1);
      assert.equal(sh.groups.gmgnSmart.ada.n, 1);
      assert.equal(sh.groups.gmgnBundler.tinggi.n, 1);
      assert.equal(sh.groups.gmgnBundler.rendah.n, 1);
      assert.ok(shadowText(s).join('\n').includes('Shadow GMGN: trenches ada n=1'));
      // Label tidak mengubah evaluasi/gerbang.
      assert.equal(evaluate(cand).pass, evaluate(good).pass);
    });
  } finally {
    try { unlinkSync(keyPath); } catch {}
    _resetGmgnForTest();
  }
}


console.log(`\n${n} check PASS`);
