import { CONFIG } from './config.js';
import { quoteDiffSane } from './jupiter.js';

// Mesin paper murni: tidak ada wallet, tidak ada private key, tidak ada
// jalur live. Fill entry/exit dari amount quote Jupiter (SOL masuk,
// token amount persis, SOL keluar); harga observasi DexScreener hanya
// pemicu TP/SL/trailing/time-stop. Biaya sisa CONFIG.quoteResidualCostPct
// untuk fee jaringan/deviasi eksekusi yang belum ada di quote.

export function wibDay(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

export function freshState(cfg = CONFIG) {
  return {
    balanceSol: cfg.paperBalanceSol,
    // Modal paper dipisah dari PnL: saldo = modal + PnL terealisasi.
    // State baru/reset sudah mulai di modal penuh, jadi top-up
    // tercatat sebagai termasuk modal awal dan tidak boleh
    // diterapkan lagi saat restart.
    paperCapitalSol: cfg.paperBalanceSol,
    paperTopUps: cfg.paperTopUpId ? [{
      id: cfg.paperTopUpId,
      amountSol: cfg.paperTopUpSol,
      appliedAt: null,
      includedInInitialBalance: true,
    }] : [],
    realizedPnlSol: 0,
    open: [], closed: [], signals: [],
    day: wibDay(), pnlTodaySol: 0, tradesToday: 0, signalsToday: 0,
    lastResetAt: null,
    feed: {
      feeClaims: 0, polls: 0, lastPollAt: null, lastError: null, lastFunnel: null,
      jupiter: { checks: 0, ok: 0, failed: 0, lastCheckAt: null, lastError: null },
    },
  };
}

export function rollDay(state, ts = Date.now()) {
  const d = wibDay(ts);
  if (state.day !== d) {
    state.day = d; state.pnlTodaySol = 0; state.tradesToday = 0; state.signalsToday = 0;
  }
  return state;
}

// Top-up modal paper satu kali untuk state lama yang sudah berjalan
// (16 Des 2026: +4,5 SOL, modal 0,5 -> 5 SOL atas perintah user).
// Idempoten lewat id top-up di state: restart berikutnya tidak
// menambah lagi. Top-up bukan PnL dan bukan trade: realizedPnlSol,
// closed, open, dan expectancy tidak disentuh, jadi sampel yang
// sedang berjalan lanjut tanpa reset. Mengembalikan catatan top-up
// bila baru diterapkan, null bila sudah pernah.
export function applyPaperTopUp(state, cfg = CONFIG, ts = Date.now()) {
  if (!cfg.paperTopUpId || !(cfg.paperTopUpSol > 0)) return null;
  if (!Array.isArray(state.paperTopUps)) state.paperTopUps = [];
  if (state.paperTopUps.some(t => t?.id === cfg.paperTopUpId)) return null;
  const realized = Number.isFinite(state.realizedPnlSol) ? state.realizedPnlSol : 0;
  // Modal lama: field eksplisit bila ada, selain itu tersirat dari
  // saldo - PnL (state VPS 0,1164 - (-0,3836) = 0,5), selain itu
  // modal awal lama dari config.
  const capitalBefore = Number.isFinite(state.paperCapitalSol)
    ? state.paperCapitalSol
    : (Number.isFinite(state.balanceSol)
      ? state.balanceSol - realized
      : cfg.paperBalanceSol - cfg.paperTopUpSol);
  const balanceBefore = Number.isFinite(state.balanceSol)
    ? state.balanceSol
    : capitalBefore + realized;
  state.paperCapitalSol = capitalBefore + cfg.paperTopUpSol;
  state.balanceSol = balanceBefore + cfg.paperTopUpSol;
  const record = {
    id: cfg.paperTopUpId,
    amountSol: cfg.paperTopUpSol,
    appliedAt: ts,
    balanceBeforeSol: balanceBefore,
    balanceAfterSol: state.balanceSol,
    paperCapitalSol: state.paperCapitalSol,
    realizedPnlSolAtTopUp: realized,
  };
  state.paperTopUps.push(record);
  return record;
}

// Alasan tidak membuka posisi (null = boleh). Urutan: risiko dulu.
export function openBlockReason(state, mint, ts = Date.now(), cfg = CONFIG) {
  rollDay(state, ts);
  if (state.open.length >= cfg.maxPositions) return 'posisi_penuh';
  if (state.open.some(p => p.mint === mint)) return 'sudah_terbuka';
  // Batas rugi harian dihapus 16 Des 2026 atas perintah user:
  // PnL hari berjalan (pnlTodaySol) hanya statistik Mini App,
  // tidak lagi menggerbang pembukaan posisi.
  const exposure = state.open.reduce((a, p) => a + p.sizeSol, 0);
  if (state.balanceSol - exposure < cfg.sizeSol) return 'saldo_tidak_cukup';
  const last = [...state.closed].reverse().find(p => p.mint === mint && !p.corrupt);
  if (last && ts - last.closedAt < cfg.cooldownMin * 60_000) return 'cooldown';
  return null;
}

export function openPosition(state, c, ev, ts = Date.now(), cfg = CONFIG) {
  // Pengaman terakhir di mesin paper sendiri (bukan hanya pemanggil):
  // mint yang sama tidak boleh terbuka dua kali dan maks posisi tidak
  // boleh dilewati, apa pun jalur pemanggilnya. null = tidak dibuka.
  if (state.open.some(p => p.mint === c.mint)) return null;
  if (state.open.length >= cfg.maxPositions) return null;
  // Fill entry wajib quote Jupiter sah dengan token amount persis.
  // Tanpa itu tidak ada posisi: membuka di harga observasi adalah
  // definisi lama yang menggelembungkan sampel.
  const entryQuote = c.jupiterEntry;
  if (!entryQuote?.ok || !entryQuote.tokenAmountRaw
    || !(entryQuote.tokenAmount > 0) || entryQuote.amountEstimated) return null;
  const pos = {
    id: `${ts}-${c.mint.slice(0, 6)}`,
    mint: c.mint, symbol: c.symbol || c.mint.slice(0, 6),
    // entryPriceUsd = harga observasi pemicu exit; harga fill entry
    // adalah entryQuotePriceUsd dan token amount di bawah.
    entryPriceUsd: c.priceUsd, entryMcUsd: c.mcUsd,
    fillMode: 'jupiter_quote',
    entryQuotePriceUsd: entryQuote.impliedPriceUsd ?? null,
    // Harga fill entry dalam SOL per token (size/token amount quote):
    // basis pemicu exit, lihat triggerPct.
    entryQuotePriceSol: cfg.sizeSol / entryQuote.tokenAmount,
    tokenAmount: entryQuote.tokenAmount,
    tokenAmountRaw: String(entryQuote.tokenAmountRaw),
    tokenDecimals: entryQuote.decimals ?? null,
    jupiterEntry: entryQuote,
    lastPriceUsd: c.priceUsd, lastMcUsd: c.mcUsd,
    sizeSol: cfg.sizeSol, openedAt: ts,
    sources: [...new Set(c.sources || [])],
    // Identitas pair harga masuk: poll posisi memprioritaskan pair yang
    // sama, bukan memilih ulang pair berlikuiditas terbesar tiap poll posisi
    // (pair bisa berganti ke pool lain token sama dengan harga liar).
    pairAddress: c.pairAddress ?? null,
    dexId: c.dexId ?? null,
    quoteMint: c.quoteMint ?? null,
    enrichmentSource: c.enrichmentSource ?? null,
    feeClaimSol: c.feeClaimSol ?? null,
    // Label shadow entry (jarak high, sumber, keamanan RugCheck):
    // dicatat saja, tidak dibaca gerbang/exit/PnL mana pun. Trade
    // tertutup mewarisinya lewat spread posisi di closePosition.
    shadow: c.shadow ? JSON.parse(JSON.stringify(c.shadow)) : null,
    prescore: ev.prescore, momentum: ev.momentum.score, momentumParts: ev.momentum.parts,
    peakPct: 0, trailingArmed: false,
  };
  state.open.push(pos);
  state.tradesToday += 1;
  return pos;
}

// Sanity harga posisi sebelum harga observasi boleh menyentuh peak/PnL.
// Lonjakan >maxPriceJumpRatio (atau jatuh di bawah kebalikannya) terhadap
// harga sah terakhir dalam satu poll dianggap tersangka: bisa salah pair,
// pool dimanipulasi, atau glitch enrichment. Harga tersangka harus
// terkonfirmasi poll berikutnya pada level serupa sebelum diterima; bila
// harga kembali normal, tersangka dibuang. Gerak sah bertahap tidak kena
// karena tiap poll posisi dibandingkan ke harga sah terakhir.
// MC yang menyiratkan supply jauh beda dari entry (FDV vs MC, pair lain)
// hanya menandai MC tersangka — PnL dihitung dari harga, dan exitMcUsd
// diturunkan dari entryMc, bukan MC observasi.
export function assessPrice(pos, priceUsd, mcUsd, ts = Date.now(), cfg = CONFIG) {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    return { accepted: false, suspect: true, reason: 'harga_tidak_valid' };
  }
  const ref = pos.lastPriceUsd > 0 ? pos.lastPriceUsd : pos.entryPriceUsd;
  const ratio = priceUsd / ref;
  let mcSuspect = false;
  if (mcUsd > 0 && pos.entryMcUsd > 0 && pos.entryPriceUsd > 0) {
    const supplyRatio = (mcUsd / priceUsd) / (pos.entryMcUsd / pos.entryPriceUsd);
    mcSuspect = supplyRatio > 4 || supplyRatio < 0.25;
  }
  if (ratio <= cfg.maxPriceJumpRatio && ratio >= 1 / cfg.maxPriceJumpRatio) {
    pos.suspectPriceUsd = null; pos.suspectReason = null; pos.suspectAt = null;
    pos.suspectCount = 0; pos.suspectDirection = null;
    return { accepted: true, suspect: false, reason: null, ratio, mcSuspect };
  }
  // Konfirmasi: tersangka sebelumnya pada level serupa (dalam faktor
  // suspectConfirmRatio) dan masih tersangka terhadap harga sah terakhir
  // berarti geraknya nyata, bukan glitch satu poll. Exit tetap dibatasi
  // level aturan, jadi menerima harga ini tidak menggelembungkan PnL.
  const prev = pos.suspectPriceUsd;
  const direction = ratio > 1 ? 'up' : 'down';
  const consecutive = pos.suspectDirection === direction ? (pos.suspectCount || 1) + 1 : 1;
  if (prev > 0) {
    const confirmRatio = priceUsd / prev;
    // Asimetri anti-inflasi: kenaikan liar tetap butuh level serupa
    // (glitch naik tidak boleh jadi TP), tetapi kejatuhan tersangka
    // dua poll berurutan diterima walau terus jatuh lebih dalam.
    // Tanpa ini rug yang jatuh >3x tiap poll tidak pernah
    // "terkonfirmasi" dan akhirnya ditutup di harga sah terakhir,
    // menghapus kerugian dari sampel.
    if ((confirmRatio <= cfg.suspectConfirmRatio && confirmRatio >= 1 / cfg.suspectConfirmRatio)
      || (direction === 'down' && consecutive >= 2)) {
      pos.suspectPriceUsd = null; pos.suspectReason = null; pos.suspectAt = null;
      pos.suspectCount = 0; pos.suspectDirection = null;
      return { accepted: true, suspect: false, reason: direction === 'down' ? 'jatuh_terkonfirmasi' : 'lonjakan_terkonfirmasi', ratio, mcSuspect };
    }
  }
  pos.suspectCount = consecutive;
  pos.suspectDirection = direction;
  pos.suspectPriceUsd = priceUsd;
  pos.suspectReason = ratio > 1 ? 'lonjakan_harga_tersangka' : 'jatuh_harga_tersangka';
  pos.suspectAt = ts;
  return { accepted: false, suspect: true, reason: pos.suspectReason, ratio, mcSuspect };
}

// Level pemicu observasi, BUKAN fill. Fill exit adalah proceeds
// quote Jupiter menjual token amount entry; angka ini hanya
// mencatat seberapa jauh observasi melewati level aturan saat
// pemicu menyala (audit latensi poll).
export function exitFillPct(pos, reason, observedPct, cfg = CONFIG) {
  if (reason === 'tp') return cfg.tpPct;
  if (reason === 'sl') return Math.min(cfg.slPct, observedPct);
  if (reason === 'trailing') return Math.min(pos.peakPct - cfg.trailingTrailPct, observedPct);
  return Math.min(cfg.tpPct, observedPct);
}

// Persen gerak untuk pemicu exit, dihitung dari harga FILL entry
// quote, bukan harga observasi entry (perbaikan 16 Des 2026).
// Entry quote rata-rata +2,52% lebih mahal dari observasi (impact +
// fee router), jadi pemicu berbasis observasi membuat TP efektif
// lebih jauh dan SL efektif lebih dalam dari ambang Degen yang sama:
// asimetri sistematis merugikan. Ambang TP/SL/trailing TIDAK berubah,
// hanya basis persennya yang sekarang harga yang benar-benar dibayar.
// Urutan basis: harga native SOL pair entry vs SOL/token fill
// (murni SOL/SOL, bebas gerak harga SOL), lalu harga implisit quote
// USD, lalu harga observasi entry (posisi definisi lama tanpa quote).
export function triggerPct(pos, priceUsd, priceNativeSol = null) {
  if (priceNativeSol > 0 && pos.entryQuotePriceSol > 0) {
    return (priceNativeSol / pos.entryQuotePriceSol - 1) * 100;
  }
  const base = pos.entryQuotePriceUsd > 0 ? pos.entryQuotePriceUsd : pos.entryPriceUsd;
  return (priceUsd / base - 1) * 100;
}

// Keputusan exit untuk satu posisi pada harga observasi yang SUDAH
// lolos assessPrice. Mengembalikan { exit, reason, pct, fillPct } —
// pct/fillPct persen pemicu terhadap harga fill entry quote; PnL
// ditentukan quote exit.
export function exitDecision(pos, priceUsd, ts = Date.now(), cfg = CONFIG, priceNativeSol = null) {
  const pct = triggerPct(pos, priceUsd, priceNativeSol);
  pos.peakPct = Math.max(pos.peakPct, pct);
  if (pct >= cfg.trailingActivatePct) pos.trailingArmed = true;
  let reason = null;
  if (pct >= cfg.tpPct) reason = 'tp';
  else if (pct <= cfg.slPct) reason = 'sl';
  else if (pos.trailingArmed && pct <= pos.peakPct - cfg.trailingTrailPct) reason = 'trailing';
  else if (ts - pos.openedAt >= cfg.maxHoldMin * 60_000) reason = 'time_stop';
  if (!reason) return { exit: false, reason: null, pct, fillPct: null };
  return { exit: true, reason, pct, fillPct: exitFillPct(pos, reason, pct, cfg) };
}

export function closePosition(state, pos, priceUsd, mcUsd, reason, ts = Date.now(), fill = null, cfg = CONFIG) {
  // Idempoten: posisi yang sudah tidak terbuka (mis. tertutup siklus
  // lain/reset) tidak ditutup lagi — PnL tidak boleh dobel.
  if (!state.open.some(p => p.id === pos.id)) return null;
  // Fill wajib quote exit sah (proceeds SOL dari menjual token amount
  // entry persis), atau terminalZero: quote berulang kali tanpa rute
  // melewati grace, token tidak bisa dijual, proceeds 0 adalah batas
  // bawah jujur, bukan harga karangan yang menguntungkan. Tanpa fill
  // posisi tetap terbuka dan pemanggil menjadwalkan retry.
  const terminalZero = fill?.terminalZero === true;
  if (!terminalZero && (!fill?.ok || !Number.isFinite(fill.proceedsSol) || fill.proceedsSol < 0
    || fill.amountEstimated)) return null;
  const proceedsSol = terminalZero ? 0 : fill.proceedsSol;
  const observedPct = (priceUsd / pos.entryPriceUsd - 1) * 100;
  // Gross = return SOL quote sebelum biaya sisa; fee pool/impact/
  // router sudah di dalam amount quote. Net mengurangi hanya biaya
  // sisa jaringan/deviasi eksekusi, bukan biaya model lama 2%.
  const grossPct = (proceedsSol / pos.sizeSol - 1) * 100;
  const residualCostPct = cfg.quoteResidualCostPct;
  const netPct = grossPct - residualCostPct;
  const pnlSol = pos.sizeSol * netPct / 100;
  const exitPriceUsd = terminalZero ? 0 : (fill.impliedPriceUsd ?? null);
  const closed = {
    ...pos,
    fillMode: 'jupiter_quote',
    proceedsSol, residualCostPct,
    jupiterExit: fill,
    exitPriceUsd,
    exitMcUsd: exitPriceUsd > 0 && pos.entryQuotePriceUsd > 0 && pos.entryMcUsd > 0
      ? pos.entryMcUsd * exitPriceUsd / pos.entryQuotePriceUsd
      : (terminalZero ? 0 : (mcUsd ?? null)),
    observedExitPriceUsd: priceUsd, observedExitMcUsd: mcUsd ?? null,
    observedPct,
    closedAt: ts, holdSec: Math.round((ts - pos.openedAt) / 1000),
    exitReason: reason, grossPct, netPct, pnlSol,
  };
  state.open = state.open.filter(p => p.id !== pos.id);
  state.closed.push(closed);
  if (state.closed.length > 500) state.closed = state.closed.slice(-500);
  state.balanceSol += pnlSol;
  state.realizedPnlSol += pnlSol;
  rollDay(state, ts);
  state.pnlTodaySol += pnlSol;
  return closed;
}

// Trade korup: hasil di luar yang mungkin dihasilkan aturan exit.
// TP maks net tpPct-costPct (kasus G20 +11.929% di luar itu). Sisi
// bawah sekarang sah sampai -100%-biaya: gap SL/rug yang pertama
// terlihat jauh di bawah level SL adalah kerugian nyata, bukan
// korup, dan tidak boleh dikarantina dari expectancy.
export function isCorruptClosed(p, cfg = CONFIG) {
  if (p.corrupt) return true;
  if (!Number.isFinite(p.netPct)) return true;
  if (p.fillMode === 'jupiter_quote') {
    // Fill quote tidak dibatasi level TP observasi: harga bisa gap
    // jauh melewati TP sebelum poll/quote, dan proceeds quote adalah
    // fakta fill-nya. Yang divalidasi aritmetikanya: net harus cocok
    // dengan proceeds/size dikurangi biaya sisa, proceeds tidak
    // negatif, kerugian tidak melewati -100% dikurangi biaya sisa.
    if (!Number.isFinite(p.proceedsSol) || p.proceedsSol < 0 || !(p.sizeSol > 0)) return true;
    const residual = Number.isFinite(p.residualCostPct) ? p.residualCostPct : cfg.quoteResidualCostPct;
    const expected = (p.proceedsSol / p.sizeSol - 1) * 100 - residual;
    return Math.abs(p.netPct - expected) > 0.01
      || p.netPct < -100 - residual - 0.01;
  }
  // Trade definisi lama: TP maks net tpPct-costPct (G20 +11.929% di
  // luar itu); kerugian gap sampai -100%-biaya sah, bukan korup.
  return p.netPct > cfg.tpPct - cfg.costPct + 0.01
    || p.netPct < -100 - cfg.costPct - 0.01;
}

// Bersihkan state lama saat dimuat: tandai trade korup, hitung ulang
// saldo/PnL hanya dari trade sah, jepit peak posisi terbuka yang sudah
// melewati TP (seharusnya sudah exit; peak liar tidak boleh mengarm
// trailing). Dengan ini sampel tercemar tidak perlu reset manual:
// trade korup terkarantina, posisi terbuka sah lanjut.
export function sanitizeState(state, cfg = CONFIG) {
  let quarantined = 0;
  // Duplikat id trade tertutup (warisan siklus tumpang tindih versi
  // lama): salinan berikutnya dikarantina, bukan dihitung dua kali.
  const seenClosed = new Set();
  for (const p of state.closed || []) {
    const dup = p.id != null && seenClosed.has(p.id);
    if (p.id != null) seenClosed.add(p.id);
    if (!p.corrupt && (dup || isCorruptClosed(p, cfg))) {
      p.corrupt = true;
      p.corruptReason = dup ? 'duplikat_id_trade' : 'hasil_di_luar_aturan_exit';
      quarantined += 1;
      // Saldo/PnL hanya dikurangi untuk trade yang BARU dikarantina
      // sekarang. Menghitung ulang dari daftar closed (dipotong 500
      // terakhir) akan menghapus PnL trade lama dari saldo setiap
      // restart sesudah sampel melewati 500 trade.
      if (Number.isFinite(state.balanceSol)) state.balanceSol -= (p.pnlSol || 0);
      if (Number.isFinite(state.realizedPnlSol)) state.realizedPnlSol -= (p.pnlSol || 0);
    }
  }
  const valid = (state.closed || []).filter(p => !p.corrupt);
  // State rusak/tanpa angka saldo: hitung ulang dari trade sah yang ada.
  if (!Number.isFinite(state.realizedPnlSol)) {
    state.realizedPnlSol = valid.reduce((a, p) => a + (p.pnlSol || 0), 0);
  }
  if (!Number.isFinite(state.balanceSol)) {
    // Basis modal: field eksplisit sesudah top-up, atau modal awal
    // lama (5 - 4,5 = 0,5) untuk state sebelum top-up diterapkan.
    // Memakai modal baru di sini akan menghitung top-up dua kali.
    const capital = Number.isFinite(state.paperCapitalSol)
      ? state.paperCapitalSol
      : cfg.paperBalanceSol - (cfg.paperTopUpSol || 0);
    state.balanceSol = capital + state.realizedPnlSol;
  }
  rollDay(state);
  state.pnlTodaySol = valid
    .filter(p => wibDay(p.closedAt) === state.day)
    .reduce((a, p) => a + (p.pnlSol || 0), 0);
  // Posisi terbuka duplikat mint: simpan yang paling awal saja.
  const seenOpen = new Set();
  state.open = (state.open || []).filter(pos => {
    if (seenOpen.has(pos.mint)) return false;
    seenOpen.add(pos.mint);
    return true;
  });
  for (const pos of state.open) {
    // Posisi terbuka dari sebelum basis pemicu fill quote: turunkan
    // SOL/token fill dari size/token amount yang sudah tersimpan.
    if (!(pos.entryQuotePriceSol > 0) && pos.tokenAmount > 0 && pos.sizeSol > 0) {
      pos.entryQuotePriceSol = pos.sizeSol / pos.tokenAmount;
    }
    if (pos.peakPct > cfg.tpPct) {
      // Peak liar warisan bug harga lama: jangan dijepit ke TP (itu
      // mengarm trailing pada level palsu dan bisa mencatat fill
      // trailing +42% dari harga biasa). Turunkan ke gerak harga sah
      // terakhir yang tercatat.
      const lastPct = pos.lastPriceUsd > 0 && pos.entryPriceUsd > 0
        ? (pos.lastPriceUsd / pos.entryPriceUsd - 1) * 100 : 0;
      pos.peakPct = Math.max(0, Math.min(cfg.tpPct, lastPct));
      pos.trailingArmed = pos.peakPct >= cfg.trailingActivatePct;
    }
  }
  return { quarantined, validClosed: valid.length };
}

// Normalisasi bentuk state dari disk: field yang hilang/rusak (versi
// lama, edit manual, tulis terpotong) diganti default, bukan membuat
// bot/Mini App crash saat pertama membaca state.open/feed/dll.
export function normalizeState(raw, cfg = CONFIG) {
  const fresh = freshState(cfg);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fresh;
  const state = { ...fresh, ...raw };
  for (const k of ['open', 'closed', 'signals']) {
    if (!Array.isArray(state[k])) state[k] = [];
  }
  state.open = state.open.filter(p => p && typeof p === 'object' && p.mint && p.entryPriceUsd > 0);
  state.closed = state.closed.filter(p => p && typeof p === 'object');
  state.signals = state.signals.filter(p => p && typeof p === 'object');
  for (const k of ['realizedPnlSol', 'pnlTodaySol', 'tradesToday', 'signalsToday']) {
    if (!Number.isFinite(state[k])) state[k] = fresh[k];
  }
  // Saldo rusak dibiarkan NaN untuk dihitung ulang sanitizeState
  // dari modal + PnL; mengisinya modal baru di sini menghapus PnL
  // lama dan menghitung top-up dua kali pada state lama.
  if (!Number.isFinite(state.balanceSol)) state.balanceSol = NaN;
  // State lama tidak punya field modal/top-up: jangan warisi default
  // state baru (modal 5 + penanda top-up), karena top-up satu kali
  // justru harus diterapkan ke state lama itu.
  state.paperCapitalSol = Number.isFinite(raw.paperCapitalSol) ? raw.paperCapitalSol : null;
  state.paperTopUps = Array.isArray(raw.paperTopUps)
    ? raw.paperTopUps.filter(t => t && typeof t === 'object' && typeof t.id === 'string')
    : [];
  if (typeof state.day !== 'string') state.day = fresh.day;
  const feed = (raw.feed && typeof raw.feed === 'object') ? raw.feed : {};
  state.feed = { ...fresh.feed, ...feed };
  for (const k of ['feeClaims', 'polls']) {
    if (!Number.isFinite(state.feed[k])) state.feed[k] = 0;
  }
  const jup = (feed.jupiter && typeof feed.jupiter === 'object') ? feed.jupiter : {};
  state.feed.jupiter = { ...fresh.feed.jupiter, ...jup };
  return state;
}

export function stats(state) {
  const closed = (state.closed || []).filter(p => !p.corrupt && Number.isFinite(p.netPct));
  const corrupt = (state.closed || []).length - closed.length;
  const wins = closed.filter(p => p.netPct > 0).length;
  const losses = closed.filter(p => p.netPct < 0).length;
  const nets = closed.map(p => p.netPct).sort((a, b) => a - b);
  const median = nets.length
    ? (nets.length % 2 ? nets[(nets.length - 1) / 2] : (nets[nets.length / 2 - 1] + nets[nets.length / 2]) / 2)
    : null;
  const validPnlSol = closed.reduce((a, p) => a + (p.pnlSol || 0), 0);
  return {
    closed: closed.length, corrupt, wins, losses,
    wr: closed.length ? wins / closed.length * 100 : null,
    expectancyPct: closed.length ? nets.reduce((a, b) => a + b, 0) / closed.length : null,
    expectancySol: closed.length ? validPnlSol / closed.length : null,
    medianPct: median,
  };
}

// Agregat quote Jupiter (fill entry/exit) dari posisi terbuka +
// trade tertutup sah: selisih quote vs observasi pemicu.
export function quoteStats(state) {
  const labels = [];
  for (const p of state.open || []) if (p.jupiterEntry) labels.push(p.jupiterEntry);
  for (const p of state.closed || []) {
    if (p.corrupt) continue;
    if (p.jupiterEntry) labels.push(p.jupiterEntry);
    if (p.jupiterExit) labels.push(p.jupiterExit);
  }
  // Label lama sebelum sanity (mis. exit -99,97%) tetap dikeluarkan
  // dari agregat walau ok:true di state, supaya rata-rata tidak
  // tercemar tanpa perlu reset data.
  // Exit rugQuote (proceeds nyaris nol, selisih <= -95%) adalah fill
  // sah definisi baru; label lama ok dengan selisih liar tanpa flag
  // rugQuote tetap dikeluarkan.
  const ok = labels.filter(l => l.ok && (quoteDiffSane(l.diffPct) || l.rugQuote));
  const invalid = labels.filter(l => l.invalid || (l.ok && !quoteDiffSane(l.diffPct) && !l.rugQuote));
  const failed = labels.filter(l => !l.ok && !l.skipped && !l.invalid && !(l.ok === false && l.rawDiffPct != null));
  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const entry = ok.filter(l => l.side === 'entry');
  const exit = ok.filter(l => l.side === 'exit');
  return {
    checks: labels.length, ok: ok.length, failed: failed.length, invalid: invalid.length,
    entryChecks: entry.length, exitChecks: exit.length,
    avgDiffPct: avg(ok.map(l => l.diffPct)),
    avgAbsDiffPct: avg(ok.map(l => Math.abs(l.diffPct))),
    avgEntryDiffPct: avg(entry.map(l => l.diffPct)),
    avgExitDiffPct: avg(exit.map(l => l.diffPct)),
    avgQuoteCostPct: avg(ok.map(l => l.quoteCostPct).filter(Number.isFinite)),
  };
}
