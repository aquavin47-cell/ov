// Label shadow [Kita]: hanya dicatat untuk dianalisis sesudah sampel
// terkumpul. Label TIDAK mengubah strategi, ambang, entry/exit, PnL,
// expectancy utama, atau kesiapan live — tidak ada gerbang yang membaca
// file ini. Tujuannya menjawab dengan data: apakah entry dekat high,
// sumber tunggal vs overlap, dan momentum rendah vs tinggi hasilnya
// berbeda, sebelum variabel apa pun diubah.
//
// Definisi jujur:
// - Jarak dari high = harga entry vs high candle 1 menit 60 menit
//   terakhir pool entry (GeckoTerminal OHLCV, currency USD). Bukan ATH
//   dan bukan high 24 jam; token umur <1 jam high-nya sejak pool ada.
//   Bila OHLCV tidak terbaca, jarak = tidak_terukur, tidak ditebak dari
//   pcM5/pcH1 (itu perubahan vs awal periode, bukan high). Sejak
//   perbaikan 429 tahap 2, OHLCV hanya diminta untuk kandidat lolos
//   (maks 1/menit, cache s.d. 10 menit); sinyal tidak lolos jaraknya
//   tidak_terukur — cakupan label berubah, strategi/PnL tidak.
// - Keamanan = field report penuh RugCheck yang memang tersedia gratis
//   (top holder, dev/creator, score, risks, authority). Bundler/insider
//   persen TIDAK dicatat karena report gratis tidak memberikannya
//   sebagai angka yang bisa dipercaya; field kosong = tidak_terukur.
// - Ambang pengelompokan (dekat > -20%, momentum tinggi >= 0,65) adalah
//   pilihan analisis buatan kita, bukan aturan strategi.

export const SHADOW_DISTANCE_NEAR_PCT = -20;
export const SHADOW_MOMENTUM_HIGH = 0.65;
// Ambang kelompok label GMGN [Kita], bukan gerbang: bundler tinggi
// >=30% sejalan preset safe GMGN; smart degen ada = count >=1.
export const SHADOW_GMGN_BUNDLER_HIGH_PCT = 30;
export const SHADOW_SMALL_SAMPLE_N = 30;

const round = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function buildShadowLabel(candidate, ev, extras = {}) {
  const sources = [...new Set(candidate.sources || [])];
  const momentumScore = numOrNull(ev?.momentum?.score);
  const price = numOrNull(candidate.priceUsd);
  const high = extras.high && Number.isFinite(extras.high.highUsd) && extras.high.highUsd > 0
    ? extras.high : null;
  // Harga entry jauh di atas high candle (>3x) hampir pasti pair/candle
  // tidak sebanding; jangan jadikan jarak positif palsu.
  const highUsable = high && price > 0 && price / high.highUsd <= 3;
  const distancePct = highUsable
    ? Math.min(0, (price / high.highUsd - 1) * 100)
    : null;
  const rug = extras.rugcheck && extras.rugcheck.measured
    ? extras.rugcheck
    : { measured: false, reason: 'tidak_terukur' };
  // Label keamanan GMGN (bundler/snipers/insiders/dev/top10/smart
  // degen): shadow saja, tidak dibaca gerbang mana pun.
  const gmgn = extras.gmgn && extras.gmgn.measured
    ? extras.gmgn
    : { measured: false, reason: 'tidak_terukur', source: 'gmgn' };
  return {
    v: 1,
    labelOnly: true,
    at: extras.now ?? Date.now(),
    sourceCount: sources.length,
    sources,
    sourceKind: sources.length >= 2 ? 'overlap' : sources.length === 1 ? 'tunggal' : 'tidak_terukur',
    hasFeeClaim: sources.includes('fee_claim'),
    feeClaimSol: numOrNull(candidate.feeClaimSol),
    pcM5: round(numOrNull(candidate.pcM5)),
    pcH1: round(numOrNull(candidate.pcH1)),
    momentumScore,
    momentumBand: momentumScore == null ? 'tidak_terukur'
      : momentumScore >= SHADOW_MOMENTUM_HIGH ? 'tinggi' : 'rendah',
    ageMin: round(numOrNull(candidate.ageMin), 1),
    mcUsd: round(numOrNull(candidate.mcUsd), 0),
    liquidityUsd: round(numOrNull(candidate.liquidityUsd), 0),
    holdersProxy: numOrNull(candidate.holdersProxy),
    distanceFromHighPct: round(distancePct),
    distanceBand: distancePct == null ? 'tidak_terukur'
      : round(distancePct) > SHADOW_DISTANCE_NEAR_PCT ? 'dekat' : 'jauh',
    highUsd: highUsable ? high.highUsd : null,
    highSource: highUsable ? (high.source || 'geckoterminal_ohlcv_1m') : null,
    highWindowMin: highUsable ? (high.windowMin ?? 60) : null,
    highCandles: highUsable ? (high.candles ?? null) : null,
    rugcheck: rug,
    gmgn,
  };
}

function groupStats(trades) {
  const n = trades.length;
  const wins = trades.filter(p => p.netPct > 0).length;
  return {
    n,
    wins,
    wr: n ? wins / n * 100 : null,
    expectancyPct: n ? trades.reduce((a, p) => a + p.netPct, 0) / n : null,
    pnlSol: trades.reduce((a, p) => a + (p.pnlSol || 0), 0),
  };
}

// Ringkasan shadow dari trade tertutup SAH saja; trade korup tidak
// dihitung, trade lama tanpa label dihitung terpisah sebagai belum
// berlabel (bukan dimasukkan ke kelompok mana pun).
export function shadowStats(state) {
  const valid = (state.closed || []).filter(p => !p.corrupt && Number.isFinite(p.netPct));
  const labeled = valid.filter(p => p.shadow && p.shadow.v === 1);
  const pick = (fn) => labeled.filter(p => fn(p.shadow));
  const groups = {
    source: {
      tunggal: groupStats(pick(s => s.sourceKind === 'tunggal')),
      overlap: groupStats(pick(s => s.sourceKind === 'overlap')),
    },
    feeClaim: {
      ada: groupStats(pick(s => s.hasFeeClaim === true)),
      tidak_ada: groupStats(pick(s => s.hasFeeClaim === false)),
    },
    distance: {
      dekat: groupStats(pick(s => s.distanceBand === 'dekat')),
      jauh: groupStats(pick(s => s.distanceBand === 'jauh')),
      tidak_terukur: groupStats(pick(s => s.distanceBand === 'tidak_terukur' || !s.distanceBand)),
    },
    momentum: {
      rendah: groupStats(pick(s => s.momentumBand === 'rendah')),
      tinggi: groupStats(pick(s => s.momentumBand === 'tinggi')),
      tidak_terukur: groupStats(pick(s => s.momentumBand === 'tidak_terukur' || !s.momentumBand)),
    },
    trenchesGmgn: {
      ada: groupStats(pick(s => (s.sources || []).includes('trenches_gmgn'))),
      tidak_ada: groupStats(pick(s => !(s.sources || []).includes('trenches_gmgn'))),
    },
    gmgnSmart: {
      ada: groupStats(pick(s => s.gmgn?.measured && s.gmgn.smartDegenCount >= 1)),
      tidak_ada: groupStats(pick(s => s.gmgn?.measured && !(s.gmgn.smartDegenCount >= 1))),
      tidak_terukur: groupStats(pick(s => !s.gmgn?.measured)),
    },
    gmgnBundler: {
      rendah: groupStats(pick(s => s.gmgn?.measured && s.gmgn.bundlerPct != null
        && s.gmgn.bundlerPct < SHADOW_GMGN_BUNDLER_HIGH_PCT)),
      tinggi: groupStats(pick(s => s.gmgn?.measured && s.gmgn.bundlerPct != null
        && s.gmgn.bundlerPct >= SHADOW_GMGN_BUNDLER_HIGH_PCT)),
      tidak_terukur: groupStats(pick(s => !s.gmgn?.measured || s.gmgn.bundlerPct == null)),
    },
  };
  const smallGroups = [];
  for (const [dim, gs] of Object.entries(groups)) {
    for (const [name, g] of Object.entries(gs)) {
      if (g.n > 0 && g.n < SHADOW_SMALL_SAMPLE_N) smallGroups.push(`${dim}.${name} n=${g.n}`);
    }
  }
  return {
    validClosed: valid.length,
    labeled: labeled.length,
    unlabeled: valid.length - labeled.length,
    groups,
    smallSample: smallGroups.length > 0,
    smallGroups,
    thresholds: {
      distanceNearPct: SHADOW_DISTANCE_NEAR_PCT,
      momentumHigh: SHADOW_MOMENTUM_HIGH,
      gmgnBundlerHighPct: SHADOW_GMGN_BUNDLER_HIGH_PCT,
      smallSampleN: SHADOW_SMALL_SAMPLE_N,
    },
  };
}
