import { loadDotEnv } from './env.js';
loadDotEnv();
// Filter ov diganti semua 16 Des 2026 atas perintah user, menggantikan
// filter trenches fresh pump.fun. DRY RUN paper dipaksa, tanpa jalur
// live/wallet/private key Solana. Approval buy/sell user berlaku untuk
// live, yang tidak dibangun di sini.
// Provenance: [User] filter/size/exit, [Kita] operasional/ambang turunan.
export const CONFIG = {
  paperBalanceSol: 5, // [Kita] modal paper dipertahankan dari ov lama
  sizeSol: 0.05, // [User] saran size 0,03-0,05; dipakai 0,05
  maxPositions: 3, // [Kita] dipertahankan dari ov lama, user tidak mengubah
  quoteResidualCostPct: 1, // [Kita] jaringan/deviasi eksekusi; fee pool/impact di quote
  // Filter entry [User], semua harus lolos, tidak terukur = tolak:
  minMarketCapUsd: 100_000, // MC >= $100k
  maxMarketCapUsd: 1_500_000, // MC <= $1,5M
  minLiquidityUsd: 50_000, // liquidity >= $50k
  minAgeMin: 30, // age >= 30 menit (creation_timestamp GMGN)
  maxTop10Rate: 0.32, // top10 holders <= 32%
  maxDevRate: 0.05, // dev holding <= 5% (dev_team_hold_rate GMGN)
  maxBundlerRate: 0.15, // bundlers <= 15% (bundler_rate GMGN)
  // Trigger buy [User], semua harus terpenuhi sesudah lolos filter:
  minVolume15mUsd: 6000, // volume 15 menit >= $6.000 (kline 1m GMGN, amount USD)
  maxDrop10mPct: 12, // harga tidak turun lebih dari 12% dalam 10 menit terakhir
  // Aktivitas beli masih berjalan [Kita, definisi dari data terlihat]:
  // kline GMGN tidak memberi buys/sells per candle, jadi dipakai proksi
  // volume terarah 5 menit terakhir: amount >0 di >=3 dari 5 candle 1m
  // terakhir, amount candle hijau (close>=open) >= amount candle merah,
  // dan candle terakhir berumur <=2 menit dengan amount >0. Ini proksi
  // tekanan beli, bukan hitungan buy sebenarnya.
  buyActivityWindowMin: 5,
  buyActivityMinActiveMin: 3,
  maxTriggerChecksPerCycle: 5, // [Kita] cap kline trigger/cycle (bobot 2)
  // Exit [User]:
  tp1Multiple: 1.35, tp1Fraction: 0.5, // TP1 +35% jual 50% posisi awal
  tp2Multiple: 1.7, tp2Fraction: 0.3, // TP2 +70% jual 30% posisi awal
  stopLossPct: -22, // SL -22%
  trailPct: 20, // [Kita] sisa 20% trailing 20% dari puncak sesudah TP2
  maxHoldMin: 720, // [Kita] time-stop 12 jam anti posisi menggantung
  discoveryPollSec: 60, // [Kita] GMGN rank bobot 1 -> 1 request/menit
  positionPollSec: 10, // [Kita] quote Jupiter maks 3 posisi -> <=18/menit dari 60/menit
  rejectCacheMin: 5, // [Kita] mint ditolak tidak dicek ulang 5 menit
  rpcHttp: process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com',
  miniappPort: 8793,
  gmgnEnabled: Boolean(process.env.GMGN_API_KEY?.trim()),
  jupiterQuoteEnabled: Boolean(process.env.JUPITER_API_KEY?.trim()),
};
