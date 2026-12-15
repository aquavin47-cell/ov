// Indikator kesiapan live [Kita] — buatan kita, bukan aturan Charon dan
// bukan janji profit. Fungsinya membedakan sampel yang gagal/belum cukup
// dari sampel yang layak DIPERTIMBANGKAN untuk live oleh user sendiri.
// Tidak ada tombol live di bot ini; keputusan dan eksekusi live selalu
// di tangan user di luar bot paper ini.

export const READINESS = {
  minClosed: 100,        // [Kita] sampel minimum trade tertutup
  minExpectancyPct: 0,   // expectancy net sesudah biaya sisa quote harus positif
  exTopN: 3,             // bertahan tanpa 3 trade terbaik
  minSessions: 3,        // trade tersebar di >=3 dari 4 sesi WIB
  minDays: 3,            // rentang sampel >=3 hari berbeda
};

function wibHour(ts) {
  return Number(new Date(ts).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hour12: false }));
}
function wibDay(ts) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

export function readiness(state, cfg = READINESS) {
  // Trade korup (hasil di luar aturan exit, mis. G20 +11.929%) tidak
  // pernah dihitung ke kesiapan live.
  const closed = (state.closed || []).filter(p => !p.corrupt && Number.isFinite(p.netPct) && Number.isFinite(p.closedAt));
  const nets = closed.map(p => p.netPct);
  const expectancy = nets.length ? nets.reduce((a, b) => a + b, 0) / nets.length : null;
  const sortedDesc = [...nets].sort((a, b) => b - a);
  const exTop = sortedDesc.slice(cfg.exTopN);
  const exTopExpectancy = exTop.length ? exTop.reduce((a, b) => a + b, 0) / exTop.length : null;
  const sessions = new Set(closed.map(p => Math.floor(wibHour(p.closedAt) / 6)));
  const days = new Set(closed.map(p => wibDay(p.closedAt)));

  const criteria = [
    {
      key: 'sampel', label: `Sampel >= ${cfg.minClosed} trade tertutup`,
      ok: closed.length >= cfg.minClosed,
      detail: `${closed.length}/${cfg.minClosed} trade`,
    },
    {
      key: 'expectancy', label: 'Expectancy positif sesudah biaya sisa quote',
      ok: expectancy != null && expectancy > cfg.minExpectancyPct,
      detail: expectancy == null ? 'belum ada trade' : `${expectancy >= 0 ? '+' : ''}${expectancy.toFixed(2)}%/trade`,
    },
    {
      key: 'ex_top', label: `Bertahan tanpa ${cfg.exTopN} trade terbaik`,
      ok: exTopExpectancy != null && exTopExpectancy > 0,
      detail: exTopExpectancy == null ? 'sampel terlalu kecil' : `${exTopExpectancy >= 0 ? '+' : ''}${exTopExpectancy.toFixed(2)}%/trade tanpa ${cfg.exTopN} terbaik`,
    },
    {
      key: 'sesi', label: `Tersebar >= ${cfg.minSessions} sesi WIB (dini hari/pagi/siang/malam)`,
      ok: sessions.size >= cfg.minSessions,
      detail: `${sessions.size}/4 sesi terwakili`,
    },
    {
      key: 'hari', label: `Rentang sampel >= ${cfg.minDays} hari`,
      ok: days.size >= cfg.minDays,
      detail: `${days.size} hari berbeda`,
    },
  ];
  const ready = criteria.every(c => c.ok);
  return {
    ready,
    status: ready ? 'KANDIDAT SIAP DIPERTIMBANGKAN' : 'BELUM SIAP LIVE',
    note: ready
      ? 'Kriteria sampel terpenuhi. Ini bukan janji profit dan bukan perintah live; keputusan tetap di tangan user.'
      : 'Sampel belum membuktikan edge. Tetap paper.',
    criteria,
  };
}
