// Pengukuran hasil alert [Kita]: alert saja tetap tanpa entry.
// Basis = MC Jupiter saat alert; tindak lanjut MC Jupiter tiap
// siklus dalam request batch yang sama. TP +30% / SL -20%
// [User: TP/SL manual], horizon 24 jam, resolusi snapshot 5 menit
// (sentuhan di antara snapshot tidak terlihat). Angka kotor
// sebelum biaya/slippage — bukan PnL trade, bukan rekomendasi.
export function newOutcome(jupiterMcapUsd, now) {
  if (!(Number(jupiterMcapUsd) > 0)) {
    return { status: 'tidak_terukur', reason: 'MC Jupiter saat alert tidak terukur',
      baseMcapUsd: null, lastMcapUsd: null, lastAt: null,
      maxPct: null, minPct: null, finalPct: null, checks: 0, resolvedAt: null };
  }
  return { status: 'berjalan', baseMcapUsd: Number(jupiterMcapUsd),
    lastMcapUsd: Number(jupiterMcapUsd), lastAt: now,
    maxPct: 0, minPct: 0, finalPct: 0, checks: 0, resolvedAt: null };
}

export function isOpenOutcome(alert, cfg, now) {
  const o = alert?.outcome;
  return o?.status === 'berjalan'
    && now - alert.at < cfg.ops.outcomeHorizonHours * 3_600_000;
}

// Mint alert yang hasil-nya masih berjalan, untuk dimasukkan ke
// request batch Jupiter siklus ini (tanpa request tambahan).
export function openOutcomeMints(alerts, cfg, now, exclude = new Set()) {
  const mints = [];
  for (const a of alerts) {
    if (isOpenOutcome(a, cfg, now) && !exclude.has(a.mint) && !mints.includes(a.mint)) {
      mints.push(a.mint);
    }
  }
  return mints;
}

// Satu snapshot MC Jupiter. Mengembalikan status sesudah update.
export function updateOutcome(alert, jupiterMcapUsd, cfg, now) {
  const o = alert?.outcome;
  if (!o || o.status !== 'berjalan') return o?.status ?? null;
  if (!(Number(jupiterMcapUsd) > 0) || !(o.baseMcapUsd > 0)) return o.status;
  const pct = (Number(jupiterMcapUsd) / o.baseMcapUsd - 1) * 100;
  o.checks += 1;
  o.lastMcapUsd = Number(jupiterMcapUsd);
  o.lastAt = now;
  o.finalPct = pct;
  o.maxPct = Math.max(o.maxPct ?? pct, pct);
  o.minPct = Math.min(o.minPct ?? pct, pct);
  if (pct >= cfg.ops.outcomeTpPct) { o.status = 'tp_dulu'; o.resolvedAt = now; }
  else if (pct <= cfg.ops.outcomeSlPct) { o.status = 'sl_dulu'; o.resolvedAt = now; }
  else if (now - alert.at >= cfg.ops.outcomeHorizonHours * 3_600_000) {
    o.status = 'selesai_24h'; o.resolvedAt = now;
  }
  return o.status;
}

// Alert yang melewati horizon tanpa snapshot penutup (mis. bot mati
// atau Jupiter gagal terus): tutup sebagai selesai dengan finalPct
// snapshot terakhir, dilabeli basi — bukan dibiarkan menggantung.
export function closeStaleOutcomes(alerts, cfg, now) {
  let closed = 0;
  for (const a of alerts) {
    const o = a?.outcome;
    if (o?.status === 'berjalan'
      && now - a.at >= cfg.ops.outcomeHorizonHours * 3_600_000) {
      o.status = 'selesai_24h';
      o.resolvedAt = now;
      o.staleClose = o.lastAt != null && now - o.lastAt > 30 * 60_000;
      closed += 1;
    }
  }
  return closed;
}

export function outcomeStats(alerts, cfg) {
  const s = { total: alerts.length, berjalan: 0, tp: 0, sl: 0,
    selesai: 0, tidakTerukur: 0, staleClose: 0, expectancyGrossPct: null,
    medianFinalPct: null };
  const resolvedPcts = [];
  for (const a of alerts) {
    const o = a?.outcome;
    if (!o || o.status === 'tidak_terukur') { s.tidakTerukur += 1; continue; }
    if (o.status === 'berjalan') { s.berjalan += 1; continue; }
    if (o.staleClose) s.staleClose += 1;
    if (o.status === 'tp_dulu') { s.tp += 1; resolvedPcts.push(cfg.ops.outcomeTpPct); }
    else if (o.status === 'sl_dulu') { s.sl += 1; resolvedPcts.push(cfg.ops.outcomeSlPct); }
    else if (o.status === 'selesai_24h') {
      s.selesai += 1;
      if (Number.isFinite(o.finalPct)) resolvedPcts.push(o.finalPct);
    }
  }
  if (resolvedPcts.length) {
    s.expectancyGrossPct = resolvedPcts.reduce((x, y) => x + y, 0) / resolvedPcts.length;
    const sorted = [...resolvedPcts].sort((x, y) => x - y);
    const mid = Math.floor(sorted.length / 2);
    s.medianFinalPct = sorted.length % 2 ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  s.resolved = s.tp + s.sl + s.selesai;
  return s;
}
