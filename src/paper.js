// State alert narasi. Alert saja: tidak ada posisi, saldo, entry.
// State narasi-alert-2: definisi berubah 22 Des 2026 atas pilihan
// user (organic share/buyers Jupiter jadi label, prioritas discovery
// volume absolut) saat alert masih 0. Sampel lama dibuang otomatis
// dan mulai bersih; hanya cooldown GMGN yang dipertahankan supaya
// restart tidak request di tengah ban. Scorecard bacaan tetap.
export const STATE_VERSION = 'narasi-alert-2';
export function freshState(cfg) {
  return {
    version: STATE_VERSION,
    startedAt: Date.now(),
    counters: {
      cycles: 0, discoverySeen: 0, uniqueSeen: 0, shortlisted: 0,
      infoChecked: 0, infoFailed: 0, infoSkippedCooldown: 0, infoCached: 0,
      evaluated: 0, gatePassed: 0, alerts: 0, alertCooldownSkipped: 0,
      jupiterChecked: 0, jupiterFailed: 0, jupiterNotFound: 0,
      capSkipped: 0, rejects: {},
    },
    alerts: [],
    alertedAt: {}, // mint -> ts alert terakhir (cooldown per mint)
    feed: {
      status: 'menunggu siklus pertama', gmgnEnabled: false, gmgnReason: null,
      discoveryRequests: 0, infoRequests: 0, securityRequests: 0,
      jupiterRequests: 0, jupiterKeyPresent: false, jupiterCooldownSec: 0,
      rateLimited: 0, cooldownSec: 0, cooldownReason: null,
      lastCycleAt: null, lastError: null, lastNotice: null,
    },
    gmgnCooldownUntil: 0, gmgnCooldownReason: null,
  };
}
export function normalizeState(raw, cfg) {
  if (!raw || raw.version !== STATE_VERSION) {
    const fresh = freshState(cfg);
    fresh.gmgnCooldownUntil = Number(raw?.gmgnCooldownUntil) || 0;
    fresh.gmgnCooldownReason = typeof raw?.gmgnCooldownReason === 'string'
      ? raw.gmgnCooldownReason : null;
    return fresh;
  }
  const s = freshState(cfg);
  s.startedAt = Number(raw.startedAt) || s.startedAt;
  for (const k of Object.keys(s.counters)) {
    if (k === 'rejects') {
      if (raw.counters?.rejects && typeof raw.counters.rejects === 'object') {
        for (const [rk, rv] of Object.entries(raw.counters.rejects)) {
          if (Number.isFinite(Number(rv))) s.counters.rejects[rk] = Number(rv);
        }
      }
    } else if (Number.isFinite(Number(raw.counters?.[k]))) s.counters[k] = Number(raw.counters[k]);
  }
  if (Array.isArray(raw.alerts)) {
    s.alerts = raw.alerts.filter(a => a && a.mint).slice(-cfg.ops.maxStoredAlerts);
    // Alert sebelum patch outcome: tidak punya basis MC Jupiter,
    // dilabeli tidak terukur — bukan dianggap hasil nol.
    for (const a of s.alerts) {
      if (!a.outcome) a.outcome = { status: 'tidak_terukur',
        reason: 'alert sebelum pengukuran hasil dipasang', baseMcapUsd: null,
        lastMcapUsd: null, lastAt: null, maxPct: null, minPct: null,
        finalPct: null, checks: 0, resolvedAt: null };
    }
  }
  if (raw.alertedAt && typeof raw.alertedAt === 'object') {
    for (const [mint, ts] of Object.entries(raw.alertedAt)) {
      if (Number.isFinite(Number(ts))) s.alertedAt[mint] = Number(ts);
    }
  }
  if (raw.feed && typeof raw.feed === 'object') Object.assign(s.feed, raw.feed);
  s.gmgnCooldownUntil = Number(raw.gmgnCooldownUntil) || 0;
  s.gmgnCooldownReason = typeof raw.gmgnCooldownReason === 'string' ? raw.gmgnCooldownReason : null;
  return s;
}
export function resetState(state, cfg) {
  const fresh = freshState(cfg);
  // Cooldown GMGN dipertahankan: reset data tidak boleh membuat bot
  // request di tengah ban.
  fresh.gmgnCooldownUntil = state.gmgnCooldownUntil || 0;
  fresh.gmgnCooldownReason = state.gmgnCooldownReason || null;
  Object.assign(state, fresh);
  return state;
}
export function countReject(state, reasons) {
  for (const r of reasons) state.counters.rejects[r] = (state.counters.rejects[r] || 0) + 1;
}
export function pruneAlerted(state, cfg, now = Date.now()) {
  const cutoff = now - cfg.gate.alertCooldownHoursPerMint * 3_600_000;
  for (const [mint, ts] of Object.entries(state.alertedAt)) {
    if (ts < cutoff) delete state.alertedAt[mint];
  }
  const keys = Object.keys(state.alertedAt);
  if (keys.length > cfg.ops.maxEvaluatedKeys) {
    keys.sort((a, b) => state.alertedAt[a] - state.alertedAt[b]);
    for (const mint of keys.slice(0, keys.length - cfg.ops.maxEvaluatedKeys)) delete state.alertedAt[mint];
  }
}
