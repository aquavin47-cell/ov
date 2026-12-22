// Klasifikasi narasi + gerbang volume hidup + skor [Kita].
// Aturan narasi [User 22 Des 2026]: hanya berita, tweet viral, tech
// benar-benar berguna, hewan viral; di luar itu skip.
// Bot hanya membaca metadata GMGN (nama/deskripsi/link sosial).
// Bot TIDAK bisa membuktikan viral/kegunaan: setiap alert membawa
// label "belum terverifikasi". Tanpa bukti link yang cocok dengan
// kelas narasinya = unknown = skip, tidak dikarang.
const ANIMAL = /\b(cat|kitten|dog|puppy|shiba|doge|frog|pepe|monkey|ape|bear|bull|penguin|panda|otter|capybara|hamster|bunny|rabbit|fox|wolf|tiger|lion|elephant|whale|shark|octopus|duck|chicken|goat|horse|koala|raccoon|owl|turtle|snake|lizard|gecko|axolotl|kucing|anjing|monyet|beruang|bebek|ayam|kambing|kuda|kelinci|harimau|singa|gajah|paus|hiu|penyu|ular|burung)\b/i;
const TECH = /\b(api|sdk|compiler|robot|robotics|miner|mining|protocol|open[ -]?source|devnet|mainnet|wallet|hardware|software|tools?|platform|infrastructure|infra|agents?|ai|ml|model|data|indexer|oracle|bridge|dex|perps|options|vault|yield|staking|node|validator|rpc|cli|library|framework|engine|app|application|service|network|chain|rollup|zk|privacy|encryption|compute|gpu|storage|messaging|payments?|browser|extension|dashboard|analytics|terminal|bot)\b/i;
const NEWS = /\b(news|breaking|headline|press|announce[sd]?|announcement|election|president|trump|biden|fed|federal reserve|sec|etf|congress|senate|government|minister|policy|tariff|war|ceasefire|summit|berita|pemilu|presiden|pemerintah|menteri|kebijakan)\b/i;
const NEWS_DOMAIN = /(reuters\.com|apnews\.com|bloomberg\.com|bbc\.(com|co\.uk)|cnn\.com|nytimes\.com|wsj\.com|ft\.com|theguardian\.com|aljazeera\.com|coindesk\.com|cointelegraph\.com|decrypt\.co|theblock\.co|kompas\.com|detik\.com|tempo\.co)/i;

const clean = (v) => (typeof v === 'string' ? v.trim() : '');
export function socialLinks(info) {
  const link = info?.link || {};
  const tw = clean(link.twitter_username);
  return {
    twitter: tw ? (tw.startsWith('http') ? tw : `https://x.com/${tw.replace(/^@/, '')}`) : '',
    twitterRaw: tw,
    website: clean(link.website),
    telegram: clean(link.telegram),
    github: clean(link.github),
    instagram: clean(link.instagram),
    tiktok: clean(link.tiktok),
    youtube: clean(link.youtube),
    description: clean(link.description),
    verifyStatus: link.verify_status ?? null,
  };
}

// Mengembalikan {kelas, bukti, label} atau null (unknown = skip).
// Nama token saja tidak pernah cukup: wajib link bukti yang cocok.
export function classifyNarrative(cand, info) {
  const s = socialLinks(info);
  const text = `${cand?.name || ''} ${cand?.symbol || ''} ${s.description}`;
  const hasSocial = !!(s.twitter || s.instagram || s.tiktok || s.youtube);
  if (/\/status\/\d+/.test(s.twitterRaw) || /\/status\/\d+/.test(s.twitter)) {
    return { kelas: 'tweet viral', bukti: s.twitter, label: 'tweet terhubung, viral belum terverifikasi' };
  }
  if (ANIMAL.test(text) && hasSocial) {
    return { kelas: 'hewan viral', bukti: s.instagram || s.tiktok || s.youtube || s.twitter,
      label: 'hewan + sumber sosial terhubung, viral belum terverifikasi' };
  }
  if (TECH.test(text) && (s.github || s.website)) {
    return { kelas: 'tech berguna', bukti: s.github || s.website,
      label: s.github ? 'tech + repo terhubung, kegunaan belum terverifikasi manual'
        : 'tech + website terhubung, kegunaan belum terverifikasi manual' };
  }
  if (NEWS.test(text) && NEWS_DOMAIN.test(s.website)) {
    return { kelas: 'berita', bukti: s.website, label: 'domain berita terhubung, isi belum terverifikasi' };
  }
  if (NEWS.test(text) && s.website) {
    return { kelas: 'berita', bukti: s.website, label: 'klaim berita dari website token, belum terverifikasi' };
  }
  return null;
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pctRate = (v) => { const n = num(v); return n == null ? null : (n <= 1 ? n * 100 : n); };

// Normalisasi token info + security GMGN (format nyata: price.*
// volume/swaps per jendela USD, stat.* rate 0-1, link.* sosial).
export function parseInfoSecurity(info, sec) {
  const price = info?.price || {}, stat = info?.stat || {}, tags = info?.wallet_tags_stat || {}, dev = info?.dev || {};
  return {
    marketCapUsd: num(info?.market_cap) ?? num(price.market_cap),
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
    botDegenPct: Math.max(pctRate(stat.bot_degen_rate) ?? 0, pctRate(stat.top_bot_degen_percentage) ?? 0) || null,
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

// Gerbang keras [Kita]. Daftar alasan tolak; kosong = lolos.
// Field kritis tidak terukur = tolak tercatat, bukan dianggap bersih.
export function gateReasons(cand, m, narasi, cfg, now = Date.now()) {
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
  if (m.devPct == null) r.push('dev_tidak_terukur');
  else if (m.devPct > g.maxDevPct) r.push('dev_besar');
  if (m.bundlerPct == null) r.push('bundler_tidak_terukur');
  else if (m.bundlerPct > g.maxBundlerPct) r.push('bundler_besar');
  if (m.top10Pct == null) r.push('top10_tidak_terukur');
  else if (m.top10Pct > g.maxTop10Pct) r.push('top10_besar');
  if (m.sniperPct != null && m.sniperPct > g.maxSniperPct) r.push('sniper_besar');
  if (m.insiderPct != null && m.insiderPct > g.maxInsiderPct) r.push('insider_besar');
  if (truthy(m.honeypot)) r.push('honeypot');
  if (truthy(m.canNotSell)) r.push('can_not_sell');
  if (truthy(m.blacklist)) r.push('blacklist');
  if (m.renouncedMint == null || m.renouncedFreeze == null) r.push('security_tidak_terukur');
  else {
    if (falsy(m.renouncedMint)) r.push('mint_belum_renounced');
    if (falsy(m.renouncedFreeze)) r.push('freeze_belum_renounced');
  }
  // Cluster/wash/dev-wash/bot [Kita]; field absen = unmeasured,
  // tampil di alert, tidak menolak sendiri kecuali wash eksplisit.
  if (cand.isWashTrading === true) r.push('gmgn_wash_trading');
  if (m.botDegenPct != null && m.botDegenPct > g.maxBotDegenPct) r.push('gmgn_bot_degen_besar');
  if (m.entrapmentPct != null && m.entrapmentPct > g.maxEntrapmentPct) r.push('gmgn_entrapment_besar');
  if (m.ratTraderPct != null && m.ratTraderPct > g.maxRatTraderPct) r.push('gmgn_rat_trader_besar');
  if (m.freshWalletPct != null && m.freshWalletPct > g.maxFreshWalletPct) r.push('gmgn_fresh_wallet_besar');
  if (m.creatorCreatedCount != null && m.creatorCreatedCount > g.maxCreatorCreatedCount) r.push('gmgn_dev_serial');
  if (!narasi) r.push('narasi_unknown');
  return r;
}

// Skor [Kita] 100: narasi 30 + trending 25 + sampah 25 + likuiditas 20.
export function scoreCandidate(cand, m, narasi, info, jup = null) {
  const mc = m.marketCapUsd ?? cand.marketCapUsd ?? 0;
  const liq = m.liquidityUsd ?? cand.liquidityUsd ?? 0;
  let narasiScore = 0;
  if (narasi) {
    narasiScore = narasi.kelas === 'tweet viral' ? 24
      : narasi.kelas === 'hewan viral' ? 22
      : narasi.kelas === 'tech berguna' ? (narasi.bukti.includes('github') ? 26 : 20)
      : 18;
    const s = socialLinks(info);
    const links = [s.twitter, s.website, s.telegram, s.github, s.instagram, s.tiktok, s.youtube]
      .filter(Boolean).length;
    if (links >= 2) narasiScore = Math.min(30, narasiScore + 2);
    if (s.description.length >= 40) narasiScore = Math.min(30, narasiScore + 2);
  }
  const volRatio = mc > 0 ? (m.volume1hUsd || 0) / mc : 0;
  const trending = Math.min(25, Math.min(15, volRatio * 30) + Math.min(10, (m.swaps1h || 0) / 30));
  let sampah = 25;
  sampah -= Math.min(8, (m.bundlerPct || 0) * 0.4);
  sampah -= Math.min(6, Math.max(0, (m.top10Pct || 0) - 15) * 0.3);
  sampah -= Math.min(5, (m.devPct || 0));
  if (m.sniperPct == null) sampah -= 2;
  if (m.insiderPct == null) sampah -= 2;
  // Organic score Jupiter masuk komponen sampah: 50 netral,
  // 100 = +5, 0 = -5 [Kita]. Tidak terukur = 0, bukan bonus.
  if (jup?.organicScore != null) sampah += (jup.organicScore - 50) / 10;
  if (m.botDegenPct != null) sampah -= Math.min(5, m.botDegenPct / 10);
  if (m.entrapmentPct != null) sampah -= Math.min(5, m.entrapmentPct / 8);
  sampah = Math.min(25, Math.max(0, sampah));
  const likuiditas = Math.min(20, liq / 2500);
  const parts = {
    narasi: Math.round(narasiScore), trending: Math.round(trending),
    sampah: Math.round(sampah), likuiditas: Math.round(likuiditas),
  };
  return { total: parts.narasi + parts.trending + parts.sampah + parts.likuiditas, parts };
}
