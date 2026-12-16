import { loadDotEnv } from './env.js';

// .env VPS (ditulis user sendiri) dimuat sebelum config dibaca.
// JUPITER_API_KEY dan GMGN_API_KEY hanya dari environment/.env,
// tidak pernah di repo. Private key GMGN hanya path file di VPS.
loadDotEnv();

// Semua ambang diberi label provenance:
// [Degen]  = diambil dari strategi Degen Kaiser.charon yang jalan di VPS user
// [Kita]   = buatan kita, belum terukur, kandidat shadow sesudah sampel paper
// [Charon] = dari desain Charon asli (overlap sumber, fee claim)
export const CONFIG = {
  // PAPER dipaksa di kode. Tidak ada mode live dan tidak ada jalur
  // eksekusi nyata di repo ini. Private key Ed25519 GMGN (signing API
  // read-only) bukan kunci wallet dan tidak bisa menandatangani swap.
  // Modal paper dinaikkan 0,5 -> 5 SOL 16 Des 2026 atas perintah
  // user ("tambah saldo paper biar jalan terus") saat saldo tersisa
  // 0,1164 SOL: size 0,05 maks 3 posisi membuat gerbang saldo bisa
  // menghentikan sampel sebelum observasi 100 trade. State lama di
  // VPS menerima top-up satu kali +4,5 SOL tercatat (bukan PnL,
  // tanpa reset sampel); state baru/reset langsung mulai 5 SOL.
  // Size/filter/exit tidak berubah.
  paperBalanceSol: 5,            // [Kita]
  paperTopUpId: '2026-12-16-modal-paper-5sol',
  paperTopUpSol: 4.5,            // [Kita] 0,5 modal lama + 4,5 = 5 SOL
  sizeSol: 0.05,                 // [Degen]
  maxPositions: 3,               // [Degen]
  // Batas rugi harian (dulu 0,15 SOL [Kita]) DIHAPUS 16 Des 2026 atas
  // perintah user sesudah trade berhenti di PnL hari itu -0,1657 SOL.
  // Tidak ada gerbang PnL harian lagi; populasi trade berubah sejak
  // deploy ini, sampel sebelum/sesudah tidak dicampur tanpa label.
  costPct: 2,                    // [Kita] definisi lama pra-quote, hanya untuk
                                 // mengenali trade korup sampel lama
  // Fill paper sekarang dari quote Jupiter: fee pool, price impact,
  // dan fee router sudah tercermin di amount quote, jadi biaya model
  // 2% lama tidak boleh dikurangkan lagi (dobel). Sisa yang belum ada
  // di quote adalah fee jaringan/priority dua transaksi, transaksi
  // gagal, dan deviasi eksekusi dari quote indikatif. [Kita] 1%
  // round-trip untuk sisa itu, belum terukur live.
  quoteResidualCostPct: 1,       // [Kita]
  cooldownMin: 30,               // [Kita] cegah entry berulang token sama

  mcMinUsd: 25_000,              // [Degen]
  mcMaxUsd: 100_000,             // [Degen]
  maxAgeMin: 60,                 // [Degen] umur token <= 1 jam
  minLiquidityUsd: 6_000,        // [Degen]
  minHoldersProxy: 30,           // [Degen] angka 30; sumber kita proksi RugCheck
                                 // totalHolders (termasuk saldo nol) — BUKAN holder aktif
  minNetBuyerRatio: 0.2,         // [Degen] (buys-sells)/(buys+sells) 1 jam
  prescoreMin: 35,               // [Degen] ambang; rumus prescore kita sendiri [Kita]
  // Gerbang momentum dinaikkan 0,5 [Degen] -> 0,65 [Kita] 16 Des 2026
  // atas perintah user ("ambil momentum tinggi") sesudah observasi
  // 100 trade: kelompok tinggi >=0,65 n=11 expectancy +17,35% WR 82%,
  // rendah n=89 -15,62%. Konsekuensi struktural: skor maks sumber
  // tunggal tanpa fee claim tepat 0,65 (overlap 0,15 + pcM5 0,15 +
  // pcH1 0,10 + buyRatio 0,15 + volume 0,10), jadi sumber tunggal
  // hanya lolos bila SEMUA komponen sempurna; overlap/fee claim jauh
  // lebih mudah mencapai 0,65. Frekuensi trade turun drastis (dari
  // sampel itu hanya 11/100 trade yang akan lolos). Populasi berubah:
  // RESET sampel wajib, jangan campur sampel gerbang 0,5.
  momentumMin: 0.65,             // [Kita] kelompok tinggi shadow; skor aturan kita, bukan ML

  tpPct: 50,                     // [Degen]
  slPct: -20,                    // [Degen]
  trailingActivatePct: 10,       // [Degen]
  trailingTrailPct: 8,           // [Degen]
  maxHoldMin: 30,                // [Degen]

  minFeeClaimSol: 2,             // [Charon] ambang bawaan kode Kaiser.charon
  overlapWindowMin: 30,          // [Kita] jendela tumpang tindih antar sumber
  pollSec: 60,                   // [Kita] hemat rate limit sumber publik
  // [Kita] Poll posisi jalur sendiri (tidak antre di belakang siklus
  // kandidat) tiap 10 detik. Anggaran: maks 1 request batch
  // DexScreener/10dtk = 6/menit dan hanya bila ada posisi terbuka
  // (maks 3 mint satu batch); quote exit Jupiter hanya saat pemicu
  // menyala/exitPending retry. Inspeksi 16 Des 2026: antrean bersama
  // membuat exit bisa telat satu siklus kandidat penuh (exit quote
  // rata-rata -19,61% vs pemicu pada sampel 69 trade).
  positionPollSec: 10,           // [Kita]
  // Sanity harga posisi [Kita], bukan ambang strategi: lonjakan >3x (atau
  // jatuh <1/3) dalam satu poll posisi tidak langsung jadi PnL/peak;
  // harus terkonfirmasi poll berikutnya pada level serupa (dalam faktor 2).
  // Kasus G20 2026-12-15: exit TP tercatat +11.929% karena harga observasi
  // liar dipakai apa adanya. Fill exit selalu dibatasi level aturan.
  maxPriceJumpRatio: 3,          // [Kita]
  suspectConfirmRatio: 2,        // [Kita]
  staleExitGraceMin: 5,          // [Kita] lewat hold maks + grace tanpa harga
                                 // sah: tutup di harga sah terakhir (dibatasi
                                 // SL/TP), berlabel stale, bukan menggantung
  miniappPort: 8793,             // [Kita] 8792 Charon, 8791 terpakai di VPS user
  // Fill quote Jupiter [Kita]: entry/exit paper memakai amount quote
  // eksekusi, bukan harga observasi. Key kosong = posisi tidak dibuka
  // (tidak ada fill jujur tanpa quote). Nilai key tidak disimpan di
  // config/log.
  jupiterQuoteEnabled: Boolean(process.env.JUPITER_API_KEY?.trim()),
  // GMGN trenches menggantikan trending_gecko hanya bila API key DAN
  // file private key Ed25519 tersedia (dicek src/gmgn.js). Ambang
  // Degen/prescore/momentum/exit/fill tidak berubah oleh sumber ini.
  gmgnApiKeyPresent: Boolean(process.env.GMGN_API_KEY?.trim()),
  feeClaimEnabled: process.env.FEE_CLAIM_ENABLED !== 'false',
  wsUrl: process.env.SOLANA_WS_URL || 'wss://api.mainnet-beta.solana.com',
};
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const DISC_DIST_FEES_HEX = 'a537817004b3ca28'; // event distribusi fee pump.fun
