import { CONFIG } from './config.js';
import { quoteDiffSane } from './jupiter.js';

// Mesin paper murni: tidak ada wallet, tidak ada private key, tidak ada
// jalur live. Harga masuk/keluar dari DexScreener, biaya model CONFIG.costPct.

export function wibDay(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

export function freshState(cfg = CONFIG) {
  return {
    balanceSol: cfg.paperBalanceSol,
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

// Alasan tidak membuka posisi (null = boleh). Urutan: risiko dulu.
export function openBlockReason(state, mint, ts = Date.now(), cfg = CONFIG) {
  rollDay(state, ts);
  if (state.open.length >= cfg.maxPositions) return 'posisi_penuh';
  if (state.open.some(p => p.mint === mint)) return 'sudah_terbuka';
  if (state.pnlTodaySol <= -cfg.dailyLossLimitSol) return 'batas_rugi_harian';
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
  const pos = {
    id: `${ts}-${c.mint.slice(0, 6)}`,
    mint: c.mint, symbol: c.symbol || c.mint.slice(0, 6),
    entryPriceUsd: c.priceUsd, entryMcUsd: c.mcUsd,
    lastPriceUsd: c.priceUsd, lastMcUsd: c.mcUsd,
    sizeSol: cfg.sizeSol, openedAt: ts,
    sources: [...new Set(c.sources || [])],
    // Identitas pair harga masuk: poll posisi memprioritaskan pair yang
    // sama, bukan memilih ulang pair berlikuiditas terbesar tiap 30 detik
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
// karena tiap poll 30 detik dibandingkan ke harga sah terakhir.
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

// Level fill exit yang konservatif terhadap latensi poll bot sendiri.
// TP tercatat tepat +tpPct walau poll melihat +11.929% (kasus G20):
// sisi untung tidak pernah menggelembung. Sebaliknya SL/trailing
// BUKAN order stop di DEX; bot baru menjual saat poll 30 detik
// melihatnya, jadi bila harga pertama terlihat sudah -60%, fill
// paper adalah observasi -60%, bukan -20% persis. Mengasumsikan
// fill persis level SL/trailing menggelembungkan expectancy.
// Time-stop memakai observasi, dijepit hanya di sisi TP.
export function exitFillPct(pos, reason, observedPct, cfg = CONFIG) {
  if (reason === 'tp') return cfg.tpPct;
  if (reason === 'sl') return Math.min(cfg.slPct, observedPct);
  if (reason === 'trailing') return Math.min(pos.peakPct - cfg.trailingTrailPct, observedPct);
  return Math.min(cfg.tpPct, observedPct);
}

// Keputusan exit untuk satu posisi pada harga sekarang yang SUDAH lolos
// assessPrice. Mengembalikan { exit, reason, pct, fillPct } — pct
// observasi, fillPct level aturan tempat PnL dicatat.
export function exitDecision(pos, priceUsd, ts = Date.now(), cfg = CONFIG) {
  const pct = (priceUsd / pos.entryPriceUsd - 1) * 100;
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

export function closePosition(state, pos, priceUsd, mcUsd, reason, ts = Date.now(), cfg = CONFIG) {
  // Idempoten: posisi yang sudah tidak terbuka (mis. tertutup siklus
  // lain/reset) tidak ditutup lagi — PnL tidak boleh dobel.
  if (!state.open.some(p => p.id === pos.id)) return null;
  const observedPct = (priceUsd / pos.entryPriceUsd - 1) * 100;
  const grossPct = exitFillPct(pos, reason, observedPct, cfg);
  const netPct = grossPct - cfg.costPct;
  const pnlSol = pos.sizeSol * netPct / 100;
  const closed = {
    ...pos,
    // Harga/MC exit tercatat pada level aturan; observasi liar disimpan
    // terpisah untuk audit, tidak masuk PnL.
    exitPriceUsd: pos.entryPriceUsd * (1 + grossPct / 100),
    exitMcUsd: pos.entryMcUsd > 0 ? pos.entryMcUsd * (1 + grossPct / 100) : (mcUsd ?? null),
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
    state.balanceSol = cfg.paperBalanceSol + state.realizedPnlSol;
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
  for (const k of ['balanceSol', 'realizedPnlSol', 'pnlTodaySol', 'tradesToday', 'signalsToday']) {
    if (!Number.isFinite(state[k])) state[k] = fresh[k];
  }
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

// Agregat label quote Jupiter dari posisi terbuka + trade tertutup sah.
// Hanya statistik pembanding fill; tidak masuk expectancy/kesiapan.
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
  const ok = labels.filter(l => l.ok && quoteDiffSane(l.diffPct));
  const invalid = labels.filter(l => l.invalid || (l.ok && !quoteDiffSane(l.diffPct)));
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
