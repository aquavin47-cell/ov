import { loadDotEnv } from './env.js';
loadDotEnv();
// Play pullback token tua GMGN menggantikan total play trenches/momentum
// 16 Des 2026 atas perintah user. Provenance: [Backtest] aturan utama
// mid-cap pullback kita (205 trade +3,41%, paper-worthy bukan bukti live),
// [Kita] operasional/ambang keamanan yang dikunci sebelum uji.
export const CONFIG = {
  paperBalanceSol: 5, paperTopUpId: '2026-12-16-modal-paper-5sol', paperTopUpSol: 4.5,
  sizeSol: 0.05, maxPositions: 3, quoteResidualCostPct: 1, costPct: 2,
  cooldownMin: 24 * 60, // [Backtest] cooldown 24j/token
  mcMinUsd: 100_000, mcMaxUsd: 500_000, // [Backtest]
  minAgeHours: 24, minLiquidityUsd: 25_000, minVolume24Usd: 15_000, // [Kita/backtest universe]
  pullbackMinPct: 25, pullbackMaxPct: 60, // [Backtest] dari high 24j kline
  supportWindowCandles: 48, supportTolerancePct: 3, supportBouncePct: 8,
  tpPct: 30, slPct: -15, maxHoldMin: 24 * 60, // [Backtest], tanpa trailing
  trailingActivatePct: 999, trailingTrailPct: 8, // mati, kompatibilitas paper lama
  // Gerbang keamanan dikunci [Kita, rata-rata spire yang disetujui user]:
  maxTop10Pct: 30, maxDevPct: 3, maxBundlerPct: 30, maxInsiderPct: 5,
  pollSec: 300, positionPollSec: 60, maxKlinePerCycle: 20,
  maxPriceJumpRatio: 3, suspectConfirmRatio: 2, staleExitGraceMin: 30,
  miniappPort: 8793,
  jupiterQuoteEnabled: Boolean(process.env.JUPITER_API_KEY?.trim()),
  gmgnApiKeyPresent: Boolean(process.env.GMGN_API_KEY?.trim()),
};
