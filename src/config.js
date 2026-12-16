import { loadDotEnv } from './env.js';
loadDotEnv();
// DRY-RUN copy AZ1S menggantikan total play pullback 16 Des 2026 atas
// perintah user. Posisi paper dibuka mengikuti buy AZ1S, exit dry-run,
// PnL dari fill quote Jupiter. PAPER dipaksa, tanpa jalur live/private key.
// Provenance: [AZ1S] play terukur on-chain, [Kita] operasional uji.
export const CONFIG = {
  wallet: 'AZ1SxJ6uXriFd7KvQB2PGPvncRUPvcgUzyzzrKSE8KND',
  paperBalanceSol: 5, sizeSol: 0.05, maxPositions: 3,
  quoteResidualCostPct: 1, // [Kita] jaringan/deviasi eksekusi
  minBuySol: 0.5, // [Kita] sinyal buy dia minimal
  seenMintWindowMin: 15, // adds dia diabaikan, satu episode per mint
  maxHoldMin: 15, // [Kita] time-stop kedua lengan
  // Lengan mekanis pembanding [Kita dari bedah AZ1S]:
  mechCutPct: -15, mechCutSec: 90, mechCutMinPeakPct: 20,
  mechTp1Multiple: 2, mechTp2Multiple: 3, mechTpFraction: 0.25,
  mechTrailPct: 25,
  positionPollSec: 5,
  rpcHttp: process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com',
  rpcWs: process.env.SOLANA_WS_URL?.trim() || 'wss://api.mainnet-beta.solana.com',
  miniappPort: 8793,
  jupiterQuoteEnabled: Boolean(process.env.JUPITER_API_KEY?.trim()),
};
