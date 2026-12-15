import { CONFIG } from './config.js';

// Kandidat ternormalisasi dari sumber mana pun:
// { mint, symbol, priceUsd, mcUsd, liquidityUsd, volumeH1Usd, pcM5, pcH1,
//   buysH1, sellsH1, ageMin, holdersProxy, sources[], feeClaimSol|null }
// holdersProxy: undefined = belum diukur (RugCheck hanya diminta untuk
// kandidat dekat lolos, hemat request), null = sudah dicoba dan gagal
// terukur, angka = totalHolders RugCheck (termasuk saldo nol).

export function netBuyerRatio(c) {
  const total = (c.buysH1 || 0) + (c.sellsH1 || 0);
  return total > 0 ? ((c.buysH1 || 0) - (c.sellsH1 || 0)) / total : 0;
}

// Filter keras. Mengembalikan daftar alasan tolak (kosong = lolos).
export function filterReasons(c, cfg = CONFIG) {
  const r = [];
  if (!(c.mcUsd >= cfg.mcMinUsd)) r.push(`mc_bawah_${cfg.mcMinUsd}`);
  if (c.mcUsd > cfg.mcMaxUsd) r.push(`mc_atas_${cfg.mcMaxUsd}`);
  if (c.ageMin == null) r.push('umur_tidak_terukur');
  else if (c.ageMin > cfg.maxAgeMin) r.push('umur_lewat_1jam');
  if (!(c.liquidityUsd >= cfg.minLiquidityUsd)) r.push('likuiditas_kurang');
  // undefined = belum diukur, bukan alasan tolak; null = gagal terukur.
  // Tanpa beda ini funnel menghitung holder_tidak_terukur untuk semua
  // kandidat yang memang sengaja tidak dimintakan RugCheck.
  if (c.holdersProxy === null) r.push('holder_tidak_terukur');
  else if (c.holdersProxy !== undefined && c.holdersProxy < cfg.minHoldersProxy) r.push('holder_kurang');
  if (c.pcH1 != null && c.pcH1 < 0) r.push('flow_dumping_1jam');
  if (netBuyerRatio(c) < cfg.minNetBuyerRatio) r.push('tekanan_beli_kurang');
  if (!(c.priceUsd > 0)) r.push('harga_tidak_ada');
  return r;
}

// Prescore 0-100 [Kita]: kualitas dasar token, ambang 35 dari Degen.
export function prescore(c) {
  let s = 0;
  const liqRatio = c.mcUsd > 0 ? c.liquidityUsd / c.mcUsd : 0;
  s += Math.min(30, liqRatio * 150);                       // likuiditas vs MC
  s += Math.min(25, ((c.volumeH1Usd || 0) / Math.max(1, c.mcUsd)) * 50); // volume relatif
  s += Math.min(25, Math.max(0, netBuyerRatio(c)) * 50);   // tekanan beli
  s += Math.min(20, ((c.holdersProxy || 0) / 300) * 20);   // holder proksi
  return Math.round(Math.min(100, s));
}

// Skor momentum 0-1 [Kita], pengganti model ML Charon. Setiap komponen
// terukur dan tercatat di log sinyal supaya bisa diaudit per komponen.
// Overlap antar sumber adalah komponen terbesar [Charon]: token yang kena
// fee claim + graduated/trending sekaligus diprioritaskan.
export function momentumScore(c) {
  const parts = {};
  const n = new Set(c.sources || []).size;
  // [Kita] 1 sumber 0,15 (sebelumnya 0,05 membuat skor maks sumber
  // tunggal cuma 0,55 melawan ambang 0,5 [Degen], praktis mustahil).
  // Urutan tetap 1 < 2 < 3 sumber; sumber tunggal maks 0,65 dan tetap
  // butuh komponen harga/flow/volume yang sehat, bukan lolos gratis.
  parts.overlap = n >= 3 ? 0.35 : n === 2 ? 0.30 : 0.15;
  parts.feeClaim = c.feeClaimSol >= 5 ? 0.15 : c.feeClaimSol >= 2 ? 0.10 : 0;
  // Momentum harga sehat: naik tapi belum spike. Di atas +30%/5m dihukum,
  // sejalan temuan kita jangan kejar spike.
  // Data pc hilang bukan harga datar sehat: 0 poin, bukan poin gratis.
  const pc5 = c.pcM5;
  parts.pcM5 = pc5 == null ? 0 : pc5 > 30 ? 0 : pc5 >= 2 ? 0.15 : pc5 >= 0 ? 0.08 : 0;
  const pc1 = c.pcH1;
  parts.pcH1 = pc1 == null ? 0 : pc1 > 150 ? 0 : pc1 >= 10 ? 0.10 : pc1 >= 0 ? 0.05 : 0;
  parts.buyRatio = Math.min(0.15, Math.max(0, netBuyerRatio(c)) * 0.3);
  const volLiq = c.liquidityUsd > 0 ? (c.volumeH1Usd || 0) / c.liquidityUsd : 0;
  parts.volume = volLiq >= 1 ? 0.10 : volLiq >= 0.3 ? 0.05 : 0;
  const score = Math.min(1, Object.values(parts).reduce((a, b) => a + b, 0));
  return { score: Math.round(score * 1000) / 1000, parts };
}

export function evaluate(c, cfg = CONFIG) {
  const reasons = filterReasons(c, cfg);
  const pre = prescore(c);
  if (pre < cfg.prescoreMin) reasons.push(`prescore_${pre}_di_bawah_${cfg.prescoreMin}`);
  const mom = momentumScore(c);
  if (mom.score < cfg.momentumMin) reasons.push(`momentum_${mom.score}_di_bawah_${cfg.momentumMin}`);
  // Lolos hanya bila holder benar-benar terukur; belum diukur bukan lolos.
  const pass = reasons.length === 0 && c.holdersProxy !== undefined;
  return { pass, reasons, prescore: pre, momentum: mom };
}

// Perlu minta RugCheck? Hanya bila tidak ada alasan tolak lain selain
// prescore (poin holder maks 20 bisa menyelamatkan prescore). Kandidat
// yang gugur MC/umur/momentum dll tidak membakar request RugCheck dan
// tidak dihitung holder_tidak_terukur di funnel.
export function needsHolderMeasurement(ev) {
  return ev.reasons.every(r => r.startsWith('prescore_'));
}
