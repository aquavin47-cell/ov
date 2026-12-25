// Analisis menang vs kalah paper-7 [User 25 Des 2026].
// Murni membaca state: TIDAK mengubah definisi, gate, skor,
// entry, exit, atau sampel. Filter paper-7 sendiri hipotesis
// dari 105 trade paper-6 dan belum edge; usulan analisis baru
// tetap SHADOW saja sampai diuji forward pada trade baru.
// Order lama tidak menyimpan snapshot fitur entry, jadi fitur
// diambil dari alert tersimpan yang membuka posisi itu
// (alert.paper.positionId), fallback alert mint sama terdekat
// sebelum openedAt. Yang tidak ketemu = tidak terukur, tidak
// dikarang. Posisi baru menyimpan entryFeatures sejak patch ini
// supaya analisis berikutnya tidak bergantung alert tersimpan.
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[Math.floor(s.length / 2)]
    : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
// AUC rank: peluang nilai menang > nilai kalah (seri = 0,5).
// 0,5 = tidak memisahkan; >=0,60 / <=0,40 baru layak dilihat.
export function auc(wins, losses) {
  if (!wins.length || !losses.length) return null;
  let score = 0;
  for (const w of wins) for (const l of losses) score += w > l ? 1 : w === l ? 0.5 : 0;
  return score / (wins.length * losses.length);
}
export function wibHour(ts) {
  if (!Number.isFinite(Number(ts))) return null;
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta',
    hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts)));
}
// Snapshot fitur entry dari alert, disimpan di posisi baru.
export function entryFeatures(alert) {
  const m = alert?.metrics || {}, j = alert?.jupiter || {};
  return {
    score: num(alert?.score?.total), band: alert?.agent?.band || null,
    scoreParts: alert?.score?.parts || null,
    marketCapUsd: num(m.marketCapUsd), liquidityUsd: num(m.liquidityUsd),
    holders: num(m.holders), ageMin: num(m.ageMin),
    bundlerPct: num(m.bundlerPct), devPct: num(m.devPct),
    botDegenPct: num(m.botDegenPct), top10Pct: num(m.top10Pct),
    sniperPct: num(m.sniperPct), insiderPct: num(m.insiderPct),
    entrapmentPct: num(m.entrapmentPct), freshWalletPct: num(m.freshWalletPct),
    volume5mUsd: num(m.volume5mUsd), volume1hUsd: num(m.volume1hUsd),
    buyVolume5mUsd: num(m.buyVolume5mUsd), sellVolume5mUsd: num(m.sellVolume5mUsd),
    swaps5m: num(m.swaps5m), swaps1h: num(m.swaps1h),
    buyPressurePct: num(m.buyPressurePct),
    smartWallets: num(m.smartWallets), renownedWallets: num(m.renownedWallets),
    discoveryPriority: num(m.discoveryPriority),
    organicScore: num(j.organicScore),
    organicVolumeShare1hPct: num(j.organicVolumeShare1hPct),
    numOrganicBuyers1h: num(j.numOrganicBuyers1h),
    numTraders1h: num(j.numTraders1h),
    jupiterDevBalancePct: num(j.devBalancePct),
    jupiterTopHoldersPct: num(j.topHoldersPct),
    jupiterLiquidityUsd: num(j.liquidityUsd),
    alertAt: num(alert?.at),
  };
}
// Fitur yang dibandingkan + bucket tetap [Kita] ditulis sebelum
// melihat hasil per bucket, supaya bukan threshold hasil grid.
export const FEATURES = [
  { key: 'score', label: 'Skor', unit: '', buckets: [[60, 65, '60-64'], [65, 70, '65-69'], [70, 75, '70-74'], [75, Infinity, '>=75']] },
  { key: 'marketCapUsd', label: 'MC entry', unit: '$', buckets: [[0, 25000, '<$25K'], [25000, 50000, '$25-50K'], [50000, 100000, '$50-100K'], [100000, 250000, '$100-250K'], [250000, Infinity, '>=$250K']] },
  { key: 'liquidityUsd', label: 'Likuiditas', unit: '$', buckets: [[0, 10000, '<$10K'], [10000, 25000, '$10-25K'], [25000, 50000, '$25-50K'], [50000, Infinity, '>=$50K']] },
  { key: 'holders', label: 'Holder', unit: '', buckets: [[0, 100, '<100'], [100, 300, '100-299'], [300, 1000, '300-999'], [1000, Infinity, '>=1000']] },
  { key: 'ageMin', label: 'Umur token (menit)', unit: 'm', buckets: [[0, 15, '<15m'], [15, 60, '15-59m'], [60, 360, '1-6j'], [360, Infinity, '>=6j']] },
  { key: 'bundlerPct', label: 'Bundler %', unit: '%', buckets: [[0, 5, '0-5%'], [5, 10, '5-10%'], [10, 15, '10-15%'], [15, Infinity, '>=15%']] },
  { key: 'devPct', label: 'Dev %', unit: '%', buckets: [[0, 0.0001, '0%'], [0.0001, 1, '>0-1%'], [1, 3, '1-3%'], [3, Infinity, '>=3%']] },
  { key: 'botDegenPct', label: 'Bot degen %', unit: '%', buckets: [[0, 20, '<20%'], [20, 35, '20-35%'], [35, Infinity, '>=35%']] },
  { key: 'top10Pct', label: 'Top10 %', unit: '%', buckets: [[0, 15, '<15%'], [15, 25, '15-25%'], [25, 35, '25-35%'], [35, Infinity, '>=35%']] },
  { key: 'volume5mUsd', label: 'Vol 5m', unit: '$', buckets: [[0, 1000, '<$1K'], [1000, 3000, '$1-3K'], [3000, 10000, '$3-10K'], [10000, Infinity, '>=$10K']] },
  { key: 'volume1hUsd', label: 'Vol 1j', unit: '$', buckets: [[0, 10000, '<$10K'], [10000, 30000, '$10-30K'], [30000, 100000, '$30-100K'], [100000, Infinity, '>=$100K']] },
  { key: 'swaps5m', label: 'Swaps 5m', unit: '', buckets: [[0, 20, '<20'], [20, 50, '20-49'], [50, 100, '50-99'], [100, Infinity, '>=100']] },
  { key: 'buyPressurePct', label: 'Buy pressure 5m %', unit: '%', buckets: [[0, 40, '<40%'], [40, 55, '40-55%'], [55, 70, '55-70%'], [70, Infinity, '>=70%']] },
  { key: 'organicScore', label: 'Organic Jupiter', unit: '', buckets: [[0, 0.0001, '0'], [0.0001, 50, '1-49'], [50, 75, '50-74'], [75, Infinity, '>=75']] },
  { key: 'smartTotal', label: 'Smart+renowned wallet', unit: '', buckets: [[0, 0.0001, '0'], [0.0001, 3, '1-2'], [3, 6, '3-5'], [6, Infinity, '>=6']] },
  { key: 'discoveryPriority', label: 'Prioritas discovery', unit: '', buckets: [[0, 40, '<40'], [40, 60, '40-59'], [60, 80, '60-79'], [80, Infinity, '>=80']] },
  { key: 'sniperPct', label: 'Sniper %', unit: '%', buckets: [[0, 5, '<5%'], [5, 15, '5-15%'], [15, Infinity, '>=15%']] },
  { key: 'freshWalletPct', label: 'Fresh wallet %', unit: '%', buckets: [[0, 10, '<10%'], [10, 25, '10-25%'], [25, Infinity, '>=25%']] },
  { key: 'jupiterTopHoldersPct', label: 'Top holders Jupiter %', unit: '%', buckets: [[0, 20, '<20%'], [20, 40, '20-40%'], [40, Infinity, '>=40%']] },
  { key: 'wibHour', label: 'Jam entry WIB', unit: '', buckets: [[0, 6, '00-06'], [6, 12, '06-12'], [12, 18, '12-18'], [18, 24, '18-24']] },
];
function featureValue(row, key) {
  if (key === 'wibHour') return wibHour(row.order.openedAt);
  if (key === 'smartTotal') {
    const a = num(row.features.smartWallets), b = num(row.features.renownedWallets);
    return a == null && b == null ? null : (a || 0) + (b || 0);
  }
  return num(row.features[key]);
}
// Gabungkan order tertutup ke fitur entry-nya.
export function closedRows(state) {
  const alerts = state.alerts || [];
  const byPosition = new Map();
  for (const a of alerts) {
    if (a?.paper?.positionId) byPosition.set(a.paper.positionId, a);
  }
  return (state.paper?.orders || []).map((order) => {
    let alert = byPosition.get(order.id) || null;
    let match = alert ? 'positionId' : null;
    if (!alert && !order.entryFeatures) {
      // Fallback: alert mint sama, skor sama bila ada, paling
      // dekat sebelum openedAt (antrean maks 30 menit + siklus).
      const cands = alerts.filter((a) => a.mint === order.mint
        && a.at <= order.openedAt && order.openedAt - a.at <= 2 * 3_600_000
        && (order.score == null || a.score?.total === order.score));
      cands.sort((x, y) => y.at - x.at);
      alert = cands[0] || null;
      match = alert ? 'mint+skor terdekat' : null;
    }
    const features = order.entryFeatures || (alert ? entryFeatures(alert) : {});
    if (features.marketCapUsd == null) features.marketCapUsd = num(order.entryMcapUsd);
    if (features.score == null) features.score = num(order.score);
    return { order, alert, match: order.entryFeatures ? 'snapshot entry' : match,
      features, win: Number(order.pnlSol) > 0,
      returnPct: num(order.returnPct), pnlSol: num(order.pnlSol) ?? 0 };
  });
}
function bucketStats(rows, feature) {
  return feature.buckets.map(([lo, hi, label]) => {
    const inB = rows.filter((r) => {
      const v = featureValue(r, feature.key);
      return v != null && v >= lo && v < hi;
    });
    const rets = inB.map((r) => r.returnPct).filter((v) => v != null);
    return { label, n: inB.length, wins: inB.filter((r) => r.win).length,
      winRatePct: inB.length ? inB.filter((r) => r.win).length / inB.length * 100 : null,
      expectancyPct: mean(rets),
      pnlSol: inB.reduce((a, r) => a + r.pnlSol, 0) };
  });
}
export function winLossAnalysis(state) {
  const rows = closedRows(state);
  const wins = rows.filter((r) => r.win), losses = rows.filter((r) => !r.win);
  const rets = rows.map((r) => r.returnPct).filter((v) => v != null);
  const sortedByClose = [...rows].sort((a, b) => (a.order.closedAt || 0) - (b.order.closedAt || 0));
  const half = Math.floor(sortedByClose.length / 2);
  const halves = [sortedByClose.slice(0, half), sortedByClose.slice(half)];
  const features = FEATURES.map((f) => {
    const wv = wins.map((r) => featureValue(r, f.key)).filter((v) => v != null);
    const lv = losses.map((r) => featureValue(r, f.key)).filter((v) => v != null);
    const a = auc(wv, lv);
    return { key: f.key, label: f.label, unit: f.unit,
      measuredWin: wv.length, measuredLoss: lv.length,
      measured: wv.length + lv.length, unmeasured: rows.length - wv.length - lv.length,
      medianWin: median(wv), medianLoss: median(lv),
      meanWin: mean(wv), meanLoss: mean(lv), auc: a,
      separation: a == null ? null : Math.abs(a - 0.5),
      direction: a == null ? null : a > 0.5 ? 'menang lebih tinggi' : a < 0.5 ? 'menang lebih rendah' : 'sama',
      buckets: bucketStats(rows, f) };
  }).sort((x, y) => (y.separation ?? -1) - (x.separation ?? -1));
  // Usulan shadow: bucket tetap dengan n>=20, expectancy di atas
  // keseluruhan, dan tidak berbalik negatif di paruh kedua
  // sampel (cek stabilitas kasar anti-overfit). Maks 5, dan
  // semuanya label hipotesis, bukan gate.
  const overallExp = mean(rets);
  const proposals = [];
  for (const f of features) {
    if (f.measured < 60 || (f.separation ?? 0) < 0.08) continue;
    const def = FEATURES.find((x) => x.key === f.key);
    for (const [lo, hi, label] of def.buckets) {
      const b = f.buckets.find((x) => x.label === label);
      if (!b || b.n < 20 || b.expectancyPct == null || overallExp == null
        || b.expectancyPct <= overallExp) continue;
      const halfExp = halves.map((h) => mean(h.filter((r) => {
        const v = featureValue(r, f.key);
        return v != null && v >= lo && v < hi;
      }).map((r) => r.returnPct).filter((v) => v != null)));
      const halfN = halves.map((h) => h.filter((r) => {
        const v = featureValue(r, f.key);
        return v != null && v >= lo && v < hi;
      }).length);
      proposals.push({ feature: f.label, key: f.key, bucket: label,
        n: b.n, winRatePct: b.winRatePct, expectancyPct: b.expectancyPct,
        pnlSol: b.pnlSol, auc: f.auc, halfN, halfExpectancyPct: halfExp,
        stable: halfN[0] >= 8 && halfN[1] >= 8
          && halfExp[0] != null && halfExp[1] != null
          && halfExp[0] > overallExp && halfExp[1] > overallExp });
    }
  }
  proposals.sort((x, y) => (y.stable - x.stable)
    || (y.expectancyPct - x.expectancyPct));
  const byReason = {};
  for (const r of rows) {
    const k = r.order.closeReason || 'tidak terukur';
    byReason[k] = byReason[k] || { n: 0, wins: 0, pnlSol: 0, rets: [] };
    byReason[k].n += 1; if (r.win) byReason[k].wins += 1;
    byReason[k].pnlSol += r.pnlSol;
    if (r.returnPct != null) byReason[k].rets.push(r.returnPct);
  }
  for (const v of Object.values(byReason)) {
    v.expectancyPct = mean(v.rets); delete v.rets;
  }
  return {
    closed: rows.length, wins: wins.length, losses: losses.length,
    winRatePct: rows.length ? wins.length / rows.length * 100 : null,
    expectancyPct: overallExp, medianReturnPct: median(rets),
    pnlSol: rows.reduce((a, r) => a + r.pnlSol, 0),
    matched: rows.filter((r) => r.match).length,
    unmatched: rows.filter((r) => !r.match).length,
    matchKinds: rows.reduce((acc, r) => {
      const k = r.match || 'tidak ketemu'; acc[k] = (acc[k] || 0) + 1; return acc;
    }, {}),
    byReason, features, proposals: proposals.slice(0, 5),
    caveat: 'Sampel kecil dan banyak fitur dibandingkan sekaligus: '
      + 'pemisahan terkuat bisa muncul karena kebetulan (overfit). '
      + 'Usulan di bawah hanya label shadow untuk trade baru, '
      + 'bukan gate baru. Filter paper-7 yang sedang jalan pun '
      + 'hipotesis dari 105 trade paper-6, belum edge.',
  };
}
const fmt = (n, d = 1) => (n == null || !Number.isFinite(Number(n)) ? 'tidak terukur'
  : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (n) => (n == null ? 'tidak terukur' : `${n >= 0 ? '+' : ''}${fmt(n, 1)}%`);
export function analysisText(state, ts = Date.now()) {
  const a = winLossAnalysis(state);
  const when = new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta',
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const lines = [
    `Analisis menang vs kalah paper-7 · ${when} WIB`,
    `Tertutup ${a.closed} · menang ${a.wins} · kalah ${a.losses} · WR ${a.winRatePct == null ? '–' : fmt(a.winRatePct) + '%'} · expectancy ${pct(a.expectancyPct)}/trade · median ${pct(a.medianReturnPct)} · PnL ${a.pnlSol >= 0 ? '+' : ''}${fmt(a.pnlSol, 4)} SOL`,
    `Fitur entry ketemu ${a.matched}/${a.closed} order (${Object.entries(a.matchKinds).map(([k, v]) => `${k} ${v}`).join(', ')}); sisanya tidak terukur, bukan nol.`,
    `Exit: ${Object.entries(a.byReason).map(([k, v]) => `${k} n=${v.n} exp ${pct(v.expectancyPct)}`).join(' · ') || '-'}`,
    '',
    'Pemisahan fitur entry (median menang vs kalah, AUC 0,5=tidak memisahkan):',
  ];
  for (const f of a.features) {
    lines.push(`- ${f.label}: median menang ${fmt(f.medianWin, f.unit === '$' ? 0 : 1)}${f.unit} vs kalah ${fmt(f.medianLoss, f.unit === '$' ? 0 : 1)}${f.unit} · AUC ${f.auc == null ? 'tidak terukur' : fmt(f.auc, 2)} (${f.direction || '-'}) · terukur ${f.measured}/${a.closed}`);
    lines.push(`  bucket: ${f.buckets.map((b) => `${b.label} n=${b.n} WR ${b.winRatePct == null ? '–' : fmt(b.winRatePct, 0) + '%'} exp ${pct(b.expectancyPct)}`).join(' · ')}`);
  }
  lines.push('', 'Usulan filter SHADOW saja (hipotesis, bukan gate):');
  if (!a.proposals.length) {
    lines.push('- tidak ada bucket tetap n>=20 yang expectancy-nya di atas keseluruhan dengan pemisahan cukup; jangan paksa filter dari sampel ini.');
  }
  for (const p of a.proposals) {
    lines.push(`- ${p.feature} ${p.bucket}: n=${p.n} WR ${fmt(p.winRatePct, 0)}% exp ${pct(p.expectancyPct)} · paruh1 n=${p.halfN[0]} exp ${pct(p.halfExpectancyPct[0])} · paruh2 n=${p.halfN[1]} exp ${pct(p.halfExpectancyPct[1])} · ${p.stable ? 'stabil dua paruh' : 'TIDAK stabil dua paruh'}`);
  }
  lines.push('', a.caveat,
    'Cara uji: nilai filter paper-7 pada sampel bersih ini dan label shadow baru tanpa mengubah entry; baca lagi sesudah 100 tertutup baru. Sampai itu BELUM SIAP LIVE.');
  return lines.join('\n');
}
