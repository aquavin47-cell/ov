// Agent GMGN deterministik [User 22 Des 2026]: aturan tetap yang
// bisa diuji ulang, bukan LLM tiap siklus. Urutan wajib: gate
// sampah keras dulu, skor sesudah bersih, lalu keputusan
// skip/alert/paper dengan alasan eksplisit. Alert skor >=45;
// paper hanya skor >=60 plus konfirmasi hidup [Kita] dan
// sell-probe Jupiter di jalur entry.
export function scoreBand(score) {
  if (score == null || !Number.isFinite(Number(score))) return null;
  const s = Number(score);
  return s >= 75 ? '>=75' : s >= 60 ? '60-74' : s >= 45 ? '45-59' : '<45';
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

// Keputusan agent untuk satu kandidat yang sudah dievaluasi.
// gateReasons tidak kosong = skip sebelum skor dihitung, jadi
// sampah tidak bisa diselamatkan momentum. Skor 45-59 dan
// skor >=60 tanpa konfirmasi hidup = alert saja, hasil alertnya
// tetap diukur per band; hanya paperEligible yang boleh antre.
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
  if (total < cfg.paper.minScore) {
    return { action: 'alert', band, score: total,
      paperEligible: false, confirmation,
      reasons: ['skor_45_59_alert_saja'] };
  }
  if (!confirmation.ok) {
    return { action: 'alert', band, score: total,
      paperEligible: false, confirmation,
      reasons: [...confirmation.reasons] };
  }
  return { action: 'paper', band, score: total,
    paperEligible: true, confirmation,
    reasons: ['skor>=60', 'konfirmasi_hidup_lolos', 'sell_probe_wajib'] };
}
