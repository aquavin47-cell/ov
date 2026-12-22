// Early Signal Alpha Feed [Kita], format kartu terinspirasi contoh
// Degen Hunter atas perintah user 22 Des 2026. Skor, ambang, label
// risk, dan thesis buatan kita; bukan skor proprietary atau label
// smart money pihak lain. Keputusan alert/paper oleh agent
// deterministik di src/agent.js sesudah gate sampah keras.
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pctRate = (v) => { const n = num(v); return n == null ? null : (n <= 1 ? n * 100 : n); };

// Normalisasi token info + security GMGN (format nyata: price.*
// volume/swaps per jendela USD, stat.* rate 0-1, link.* sosial).
export function parseInfoSecurity(info, sec) {
  const price = info?.price || {}, stat = info?.stat || {}, tags = info?.wallet_tags_stat || {}, dev = info?.dev || {};
  return {
    marketCapUsd: num(info?.market_cap) ?? num(price.market_cap),
    priceUsd: num(price.price) ?? num(info?.price_usd),
    liquidityUsd: num(info?.liquidity),
    holders: num(info?.holder_count) ?? num(stat.holder_count),
    createdAt: (() => { const t = num(info?.creation_timestamp); return t ? (t > 1e12 ? t : t * 1000) : null; })(),
    volume5mUsd: num(price.volume_5m), volume1hUsd: num(price.volume_1h),
    volume6hUsd: num(price.volume_6h), volume24hUsd: num(price.volume_24h),
    swaps5m: num(price.swaps_5m), swaps1h: num(price.swaps_1h),
    buyVolume5mUsd: num(price.buy_volume_5m), sellVolume5mUsd: num(price.sell_volume_5m),
    devPct: pctRate(stat.dev_team_hold_rate) ?? pctRate(stat.creator_hold_rate),
    bundlerPct: pctRate(stat.top_bundler_trader_percentage) ?? pctRate(stat.bundler_hold_rate),
    top10Pct: pctRate(stat.top_10_holder_rate) ?? pctRate(sec?.top_10_holder_rate),
    sniperPct: pctRate(stat.top70_sniper_hold_rate) ?? pctRate(stat.sniper_hold_rate),
    insiderPct: pctRate(stat.insider_hold_rate) ?? pctRate(stat.top_insider_hold_rate)
      ?? pctRate(stat.suspected_insider_hold_rate),
    honeypot: sec?.honeypot ?? sec?.is_honeypot ?? null,
    canNotSell: sec?.can_not_sell ?? null,
    blacklist: sec?.blacklist ?? sec?.is_blacklist ?? null,
    // Cluster/wash/bot GMGN (field nyata respons info; tidak ada
    // field cluster resmi — proxy jumlah wallet di bawah).
    botDegenCount: num(stat.bot_degen_count),
    botDegenPct: (() => { const a = pctRate(stat.bot_degen_rate), b = pctRate(stat.top_bot_degen_percentage);
      return a == null && b == null ? null : Math.max(a ?? 0, b ?? 0); })(),
    entrapmentPct: pctRate(stat.top_entrapment_trader_percentage),
    ratTraderPct: pctRate(stat.top_rat_trader_percentage),
    freshWalletPct: pctRate(stat.fresh_wallet_rate),
    creatorCreatedCount: num(stat.creator_created_count),
    creatorOpenCount: num(dev.creator_open_count),
    twitterCreateTokenCount: num(dev.twitter_create_token_count),
    bundlerWallets: num(tags.bundler_wallets),
    ratTraderWallets: num(tags.rat_trader_wallets),
    creatorWallets: num(tags.creator_wallets),
    sniperWallets: num(tags.sniper_wallets),
    freshWallets: num(tags.fresh_wallets),
    smartWallets: num(tags.smart_wallets),
    renownedWallets: num(tags.renowned_wallets),
    clusterProxyWallets: [tags.bundler_wallets, tags.rat_trader_wallets, tags.creator_wallets]
      .every(v => num(v) != null)
      ? num(tags.bundler_wallets) + num(tags.rat_trader_wallets) + num(tags.creator_wallets) : null,
    renouncedMint: sec?.renounced_mint ?? null,
    renouncedFreeze: sec?.renounced_freeze_account ?? null,
  };
}


const truthy = (v) => v === 1 || v === true || v === '1';
const falsy = (v) => v === 0 || v === false || v === '0';
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Gerbang fatal + early band + gate sampah keras [Kita] paper-3:
// bundler/dev/bot_degen di atas ambang menolak, field absen juga
// menolak (tidak terukur bukan lolos). Sampah lain penalti skor.
export function gateReasons(cand, m, cfg, now = Date.now()) {
  const g = cfg.gate, r = [];
  const createdAt = m.createdAt ?? cand.createdAt;
  if (createdAt == null) r.push('umur_tidak_terukur');
  else {
    const ageMin = (now - createdAt) / 60_000;
    if (ageMin < g.minAgeMin) r.push('terlalu_baru');
    if (ageMin > g.maxAgeHours * 60) r.push('terlalu_tua');
  }
  const mc = m.marketCapUsd ?? cand.marketCapUsd;
  if (mc == null) r.push('mc_tidak_terukur');
  else if (mc < g.minMarketCapUsd) r.push('mc_di_bawah_min');
  else if (mc > g.maxMarketCapUsd) r.push('mc_di_atas_maks');
  const liq = m.liquidityUsd ?? cand.liquidityUsd;
  if (liq == null) r.push('likuiditas_tidak_terukur');
  else if (liq < g.minLiquidityUsd) r.push('likuiditas_rendah');
  const holders = m.holders ?? cand.holders;
  if (holders == null) r.push('holder_tidak_terukur');
  else if (holders < g.minHolders) r.push('holder_sedikit');
  if (m.volume5mUsd == null || m.swaps5m == null || m.volume1hUsd == null || m.swaps1h == null) {
    r.push('volume_tidak_terukur');
  } else {
    if (m.volume5mUsd < g.minVolume5mUsd) r.push('vol5m_mati');
    if (m.swaps5m < g.minSwaps5m) r.push('swaps5m_sepi');
    if (m.volume1hUsd < g.minVolume1hUsd) r.push('vol1h_mati');
    if (m.swaps1h < g.minSwaps1h) r.push('swaps1h_sepi');
    if (!(m.buyVolume5mUsd > 0) || !(m.sellVolume5mUsd > 0)) r.push('vol5m_satu_arah');
  }
  if (truthy(m.honeypot)) r.push('honeypot');
  if (truthy(m.canNotSell)) r.push('can_not_sell');
  if (truthy(m.blacklist)) r.push('blacklist');
  if (m.renouncedMint == null || m.renouncedFreeze == null) r.push('security_tidak_terukur');
  else {
    if (falsy(m.renouncedMint)) r.push('mint_belum_renounced');
    if (falsy(m.renouncedFreeze)) r.push('freeze_belum_renounced');
  }
  if (cand.isWashTrading === true) r.push('gmgn_wash_trading');
  // Gate sampah keras [Kita] paper-3 (user pilih 22 Des 2026 sesudah
  // paper-2 expectancy -10,3%/trade): bundler >20%, dev >5%,
  // bot_degen >50% menolak. Field absen = tidak terukur = tolak,
  // jangan dianggap lolos/bersih.
  if (m.bundlerPct == null) r.push('bundler_tidak_terukur');
  else if (m.bundlerPct > g.maxBundlerPct) r.push('bundler_besar');
  if (m.devPct == null) r.push('dev_tidak_terukur');
  else if (m.devPct > g.maxDevPct) r.push('dev_besar');
  if (m.botDegenPct == null) r.push('bot_tidak_terukur');
  else if (m.botDegenPct > g.maxBotDegenPct) r.push('bot_besar');
  return r;
}

export function buyPressurePct(m) {
  const buy = m.buyVolume5mUsd, sell = m.sellVolume5mUsd;
  return buy != null && sell != null && buy + sell > 0 ? (buy / (buy + sell)) * 100 : null;
}

// Skor [Kita] 100 = momentum30 + likuiditas20 + holder/smart20 +
// safety30. Smart wallets adalah hitungan wallet_tags_stat GMGN,
// bukan label smart money Degen Hunter.
export function scoreCandidate(cand, m, jup = null) {
  const mc = m.marketCapUsd ?? cand.marketCapUsd ?? 0;
  const liq = m.liquidityUsd ?? cand.liquidityUsd ?? 0;
  const pressure = buyPressurePct(m);
  const momentum = clamp((mc > 0 ? (m.volume1hUsd || 0) / mc : 0) * 20, 0, 15)
    + clamp((m.swaps1h || 0) / 50, 0, 8)
    + (pressure == null ? 0 : pressure >= 60 ? 7 : pressure >= 50 ? 5 : pressure >= 40 ? 3 : 0);
  const likuiditas = clamp(liq / 2500, 0, 12)
    + clamp((mc > 0 ? liq / mc : 0) * 16, 0, 8);
  const smartCount = (m.smartWallets || 0) + (m.renownedWallets || 0);
  const holderSmart = clamp((m.holders ?? cand.holders ?? 0) / 50, 0, 10)
    + clamp(smartCount * 2, 0, 10);
  let safety = 30;
  safety -= clamp((m.bundlerPct || 0) * 0.25, 0, 8);
  safety -= clamp(Math.max(0, (m.top10Pct || 0) - 15) * 0.2, 0, 5);
  safety -= clamp((m.devPct || 0) * 0.5, 0, 5);
  if (m.botDegenPct != null) safety -= clamp(m.botDegenPct / 10, 0, 5);
  if (m.sniperPct == null) safety -= 2; else safety -= clamp(m.sniperPct / 10, 0, 4);
  if (m.insiderPct == null) safety -= 2; else safety -= clamp(m.insiderPct / 2, 0, 5);
  if (m.entrapmentPct != null && m.entrapmentPct > 40) safety -= 2;
  if (m.freshWalletPct != null && m.freshWalletPct > 30) safety -= 2;
  if (m.creatorCreatedCount != null && m.creatorCreatedCount > 100) safety -= 3;
  if (!jup) safety -= 3;
  else {
    // Sampah Jupiter [Kita] paper-2: dev balance/top holders di
    // bawah ambang gate tetap penalti safety besar; absen = tidak
    // terukur, penalti kecil, bukan bersih.
    if (jup.devBalancePct == null) safety -= 2;
    else safety -= clamp(jup.devBalancePct * 0.6, 0, 10);
    if (jup.topHoldersPct == null) safety -= 2;
    else safety -= clamp(Math.max(0, jup.topHoldersPct - 15) * 0.25, 0, 8);
    if (jup.liquidityUsd != null && jup.liquidityUsd < 5000) safety -= 3;
    if (jup.organicScore != null) {
      safety += jup.organicScore === 0 ? -12
        : clamp((jup.organicScore - 50) / 10, -8, 5);
    } else safety -= 3;
  }
  safety = clamp(safety, 0, 30);
  const parts = {
    momentum: Math.round(momentum), likuiditas: Math.round(likuiditas),
    holderSmart: Math.round(holderSmart), safety: Math.round(safety),
  };
  let total = parts.momentum + parts.likuiditas + parts.holderSmart + parts.safety;
  // OrganicScore 0 [Kita]: tidak boleh High Conviction, total
  // dibatasi 74 dengan memotong safety lalu momentum supaya
  // jumlah komponen tetap sama dengan total.
  let cappedReason = null;
  if (jup?.organicScore === 0 && total > 74) {
    cappedReason = 'organic_score_0_maks_74';
    let excess = total - 74;
    const cutSafety = Math.min(parts.safety, excess);
    parts.safety -= cutSafety; excess -= cutSafety;
    if (excess > 0) parts.momentum -= Math.min(parts.momentum, excess);
    total = parts.momentum + parts.likuiditas + parts.holderSmart + parts.safety;
  }
  return { total, parts, cappedReason };
}

export function riskAnalysis(cand, m, score, cfg, jup = null) {
  const g = cfg.gate, flags = [];
  if (m.bundlerPct != null && m.bundlerPct > g.maxBundlerPct) flags.push(`bundler ${m.bundlerPct.toFixed(1)}%`);
  if (m.devPct != null && m.devPct > g.maxDevPct) flags.push(`dev ${m.devPct.toFixed(1)}%`);
  if (m.top10Pct != null && m.top10Pct > g.maxTop10Pct) flags.push(`top10 ${m.top10Pct.toFixed(1)}%`);
  if (m.botDegenPct != null && m.botDegenPct > g.maxBotDegenPct) flags.push(`bot ${m.botDegenPct.toFixed(1)}%`);
  if (m.sniperPct != null && m.sniperPct > g.maxSniperPct) flags.push(`sniper ${m.sniperPct.toFixed(1)}%`);
  if (m.insiderPct != null && m.insiderPct > g.maxInsiderPct) flags.push(`insider ${m.insiderPct.toFixed(1)}%`);
  if (m.creatorCreatedCount != null && m.creatorCreatedCount > 100) flags.push(`dev membuat ${m.creatorCreatedCount} token`);
  if (jup?.devBalancePct != null && jup.devBalancePct > cfg.gate.maxJupiterDevPct) {
    flags.push(`dev balance Jupiter ${jup.devBalancePct.toFixed(1)}%`);
  }
  if (jup?.topHoldersPct != null && jup.topHoldersPct > cfg.gate.maxJupiterTopHoldersPct) {
    flags.push(`top holders Jupiter ${jup.topHoldersPct.toFixed(1)}%`);
  }
  if (jup?.organicScore === 0) flags.push('organicScore Jupiter 0');
  if (cand.isWashTrading == null) flags.push('wash tidak terukur');
  const level = score.parts.safety < 12 || flags.length >= 3 ? 'HIGH'
    : score.parts.safety >= 22 && !flags.length ? 'LOW' : 'MEDIUM';
  return {
    level, flags,
    snipers: m.sniperWallets ?? null,
    sniperPct: m.sniperPct ?? null,
    insider: m.insiderPct == null ? null : m.insiderPct >= 1,
    insiderPct: m.insiderPct ?? null,
    bundled: m.bundlerPct == null ? null : m.bundlerPct >= 10,
  };
}

export function thesisText(score, risk, m) {
  const pressure = buyPressurePct(m);
  if (risk.flags.length) return `Risk flags detected: ${risk.flags.join(', ')}; momentum ${pressure != null && pressure >= 55 ? 'buy pressure mendukung' : 'belum terkonfirmasi'}.`;
  if (score.total >= 75) return 'Momentum, likuiditas, dan safety relatif kuat; tetap paper, bukan live.';
  if (score.total >= 60) return 'Momentum terdeteksi dengan risk moderat; tunggu konfirmasi.';
  return 'Early catch skor rendah; momentum belum terkonfirmasi.';
}

export function convictionLabel(score) {
  return score >= 75 ? 'High Conviction' : score >= 60 ? 'Moderate' : 'Watch';
}
