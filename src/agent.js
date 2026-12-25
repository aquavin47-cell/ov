// Agent GMGN deterministik [User 22 Des 2026]: aturan tetap yang
// bisa diuji ulang, bukan LLM tiap siklus. Urutan wajib: gate
// sampah keras dulu, skor sesudah bersih, lalu keputusan
// skip/alert/paper dengan alasan eksplisit. Alert skor >=45;
// paper-7 [User 25 Des 2026] hanya skor 60-64, bot_degen
// 20-<35%, vol1h <$100K, prioritas discovery <40, plus
// konfirmasi hidup [Kita] dan sell-probe Jupiter di entry.
// Filter ini hipotesis dari 105 trade paper-6, belum edge.
export function scoreBand(score) {
  if (score == null || !Number.isFinite(Number(score))) return null;
  const s = Number(score);
  return s >= 75 ? '>=75' : s >= 65 ? '65-74' : s >= 60 ? '60-64'
    : s >= 45 ? '45-59' : '<45';
}

export function liveConfirmation(metrics, cfg) {
  const m = metrics || {};
  const reasons = [];
  if (!(m.buyVolume5mUsd > 0)) reasons.push('konfirmasi_buy5m_kosong');
  if (!(m.sellVolume5mUsd > 0)) reasons.push('konfirmasi_sell5m_kosong');
  if (!(m.volume5mUsd >= cfg.paper.confirmMinVolume5mUsd)) {
    reasons.push('konfirmasi_vol5m_kurang');
  }
  if (!(m.swaps5m >= cfg.paper.confirmMinSwaps5m)) {
    reasons.push('konfirmasi_swaps5m_kurang');
  }
  if (!(m.liquidityUsd >= cfg.paper.confirmMinLiquidityUsd)) {
    reasons.push('konfirmasi_likuiditas_kurang');
  }
  return {
    ok: reasons.length === 0,
    reasons,
    buyVolume5mUsd: m.buyVolume5mUsd ?? null,
    sellVolume5mUsd: m.sellVolume5mUsd ?? null,
    volume5mUsd: m.volume5mUsd ?? null,
    swaps5m: m.swaps5m ?? null,
    liquidityUsd: m.liquidityUsd ?? null,
  };
}

// Filter paper-7 persis bucket analisis 105 trade paper-6:
// skor 60-64, bot_degen 20-<35% (bucket analisis [20,35)),
// vol1h <$100K, prioritas discovery <40. Field tidak terukur
// menolak paper (alert tetap jalan), bukan dianggap lolos.
export function paperFilter(score, metrics, cfg) {
  const m = metrics || {}, total = score?.total ?? null;
  const reasons = [];
  if (!(total >= cfg.paper.minScore && total <= cfg.paper.maxScore)) {
    reasons.push(total > cfg.paper.maxScore
      ? 'skor_di_atas_64_alert_saja' : 'skor_di_bawah_60_alert_saja');
  }
  if (m.botDegenPct == null || !Number.isFinite(Number(m.botDegenPct))) {
    reasons.push('bot_degen_tidak_terukur');
  } else if (!(m.botDegenPct >= cfg.paper.minBotDegenPct
      && m.botDegenPct < cfg.paper.maxBotDegenPctExclusive)) {
    reasons.push('bot_degen_di_luar_20_35');
  }
  if (m.volume1hUsd == null || !Number.isFinite(Number(m.volume1hUsd))) {
    reasons.push('vol1h_tidak_terukur');
  } else if (!(m.volume1hUsd < cfg.paper.maxVolume1hUsdExclusive)) {
    reasons.push('vol1h_100k_atau_lebih');
  }
  if (m.discoveryPriority == null
      || !Number.isFinite(Number(m.discoveryPriority))) {
    reasons.push('prioritas_discovery_tidak_terukur');
  } else if (!(m.discoveryPriority
      < cfg.paper.maxDiscoveryPriorityExclusive)) {
    reasons.push('prioritas_discovery_40_atau_lebih');
  }
  return { ok: reasons.length === 0, reasons,
    score: total, botDegenPct: m.botDegenPct ?? null,
    volume1hUsd: m.volume1hUsd ?? null,
    discoveryPriority: m.discoveryPriority ?? null };
}

// Keputusan agent untuk satu kandidat yang sudah dievaluasi.
// gateReasons tidak kosong = skip sebelum skor dihitung, jadi
// sampah tidak bisa diselamatkan momentum. Alert >=45 tetap
// diukur per band; paper hanya filter paper-7 + konfirmasi
// hidup, hanya paperEligible yang boleh antre.
export function agentDecision({ score = null, metrics = null, cfg,
  gateReasons = [], cooldown = false } = {}) {
  if (gateReasons.length) {
    return { action: 'skip', band: null, score: null,
      paperEligible: false, confirmation: null,
      reasons: [...gateReasons] };
  }
  const total = score?.total ?? null;
  const band = scoreBand(total);
  if (total == null || total < cfg.gate.minScore) {
    return { action: 'skip', band, score: total,
      paperEligible: false, confirmation: null,
      reasons: ['skor_rendah'] };
  }
  if (cooldown) {
    return { action: 'skip', band, score: total,
      paperEligible: false, confirmation: null,
      reasons: ['cooldown_alert_6jam'] };
  }
  const confirmation = liveConfirmation(metrics, cfg);
  const filter = paperFilter(score, metrics, cfg);
  if (!filter.ok || !confirmation.ok) {
    return { action: 'alert', band, score: total,
      paperEligible: false, confirmation, filter,
      reasons: [...filter.reasons, ...confirmation.reasons] };
  }
  return { action: 'paper', band, score: total,
    paperEligible: true, confirmation, filter,
    reasons: ['filter_paper7_lolos', 'skor_60_64', 'bot_degen_20_35',
      'vol1h_di_bawah_100k', 'prioritas_discovery_di_bawah_40',
      'konfirmasi_hidup_lolos', 'sell_probe_wajib'] };
}
