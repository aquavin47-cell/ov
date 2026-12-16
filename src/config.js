import { loadDotEnv } from './env.js';
loadDotEnv();
// Bot trenches fresh pump.fun menggantikan total dry-run AZ1S 16 Des 2026
// atas perintah user. DRY RUN paper dipaksa, tanpa jalur live/wallet/
// private key Solana. Approval buy/sell user berlaku untuk live, yang
// tidak dibangun di sini.
// Provenance: [User] strategi, [Kita] operasional/ambang turunan.
export const CONFIG = {
  paperBalanceSol: 5, // [Kita] modal paper dipertahankan dari ov lama
  sizeSol: 0.05, // [User] rentang 0,05-0,1; [Kita] ambil ujung bawah sampai terbukti
  maxPositions: 3, // [User]
  quoteResidualCostPct: 1, // [Kita] jaringan/deviasi eksekusi; fee pool/impact di quote
  // Filter entry [User]:
  maxBondingProgress: 0.4, // bonding curve < 40% (eksklusif)
  minHoldersActive: 51, // holders aktif balance>0 > 50
  maxTop10Rate: 0.3, // top10 < 30% (eksklusif, field GMGN)
  minVolume5mUsd: 5000, // volume 5 menit > $5k (eksklusif, kline GMGN)
  maxBundlerRate: 0.3, // [Kita] "bukan bundler mencurigakan" = bundler <=30%
  // (preset safe GMGN) dan bukan wash trading; tidak terukur = tolak.
  // Exit [User]:
  tp1Multiple: 2, tp1Fraction: 0.3, // jual 30% posisi awal di 2x
  tp2Multiple: 4, tp2Fraction: 0.4, // jual 40% posisi awal di 4x
  trailPct: 25, // [Kita] sisa 30% trailing 25% dari puncak sesudah TP2
  stopLossPct: -25, // [User]
  volumeDropRatio: 0.3, // [Kita] volume5m <=30% volume5m entry = drop drastis
  volumeDropMinAgeSec: 120, // [Kita] beri posisi umur minimal sebelum aturan volume
  maxHoldMin: 60, // [Kita] time-stop anti posisi menggantung; user tidak menyebut
  discoveryPollSec: 30, // [Kita] trenches GMGN bobot 2 -> 2 request/menit
  positionPollSec: 10, // [Kita] quote Jupiter maks 3 posisi -> <=18/menit dari 60/menit
  volumeCheckSec: 60, // [Kita] kline volume posisi maks 3/menit
  maxCandidateChecksPerCycle: 5, // [Kita] cap cek kline kandidat/cycle
  maxHolderChecksPerCycle: 2, // [Kita] cap getProgramAccounts finalis/cycle (RPC berat)
  rejectCacheMin: 2, // [Kita] mint ditolak tidak dicek ulang 2 menit
  rpcHttp: process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com',
  miniappPort: 8793,
  gmgnEnabled: Boolean(process.env.GMGN_API_KEY?.trim()),
  jupiterQuoteEnabled: Boolean(process.env.JUPITER_API_KEY?.trim()),
};
