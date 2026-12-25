# Early Signal Alpha Feed + Paper

Bot early token Solana gaya format Degen Hunter dengan agent
GMGN deterministik (aturan tetap, bukan LLM tiap siklus) dan
paper entry, atas perintah user 22 Des 2026. State baru
`early-signal-paper-6`, sampel bersih dari nol; sampel paper-5
dibuang dan tidak dicampur, hanya cooldown GMGN dipertahankan. **PAPER dipaksa, BELUM SIAP LIVE**: tanpa live,
wallet, signing, atau swap transaction. Bukan rekomendasi beli.
Skor dan semua ambang **[Kita]**, bukan skor proprietary atau
label smart money Degen Hunter.

## Analisis menang vs kalah (shadow saja)

Tab Orders Mini App menampilkan analisis order tertutup menang
vs kalah per fitur entry (skor/band, MC, likuiditas, holder,
bundler/dev/bot/top10, vol/swaps, umur, organic, smart wallet,
jam WIB): median menang vs kalah, AUC pemisahan, dan bucket
tetap **[Kita]**. Fitur order lama diambil dari alert tersimpan
yang membuka posisi itu; yang tidak ketemu dilabeli tidak
terukur. Posisi baru menyimpan snapshot fitur entry. Teks
lengkap bisa disalin dari Mini App atau `GET /api/analysis`.
Usulan filter hanya label **shadow** untuk trade baru — sampel
kecil dan banyak fitur rawan overfit, bukan gate, dan analisis
ini tidak mengubah definisi/sampel paper-6.

## Definisi alert

- Discovery tiap 2 menit: GMGN trenches (new/near/completed,
  limit 60/section) + rank 5m/1h volume (limit 100/query),
  dedupe per mint. Prioritas shortlist agent **[Kita]**:
  pace volume 5m terhadap 1h (45), umur muda (25), turnover
  volume/MC (15), likuiditas (10), overlap sumber (5) —
  bukan volume absolut terbesar.
- Info+security maks 6 kandidat/siklus, rotasi identitas,
  cache 5 menit/mint.
- Early band **[Kita]**: umur 2 menit–24 jam, MC $5K–$500K,
  likuiditas ≥$5K, holder ≥30.
- Volume hidup **[Kita]**: vol5m ≥$250, swaps5m ≥5,
  vol1h ≥$2.500, swaps1h ≥30, buy dan sell volume 5m >0.
- Gerbang fatal: honeypot/can_not_sell/blacklist,
  mint/freeze belum renounced atau security tidak terukur,
  GMGN wash trading, Jupiter `isSus`, mint/freeze authority
  aktif, Jupiter `devBalancePercentage` >10%,
  `topHoldersPercentage` >60%, likuiditas Jupiter <$3K.
- Gate sampah keras **[Kita] paper-3**: bundler >20%, dev >5%,
  bot_degen >50% menolak; field bundler/dev/bot absen = tidak
  terukur dan menolak, bukan lolos. Sampah lain (top10/sniper/
  insider/entrapment/fresh/dev serial/Jupiter tidak terindeks)
  penalti skor safety + risk flag + thesis. Field audit Jupiter
  absen = tidak terukur, bukan bersih. `organicScore` 0 penalti safety besar
  dan total skor maks 74, tidak boleh High Conviction.
  `stats1h.numOrganicBuyers` kondisional: absen tampil tidak
  terukur, terpisah dari `numTraders`/`numNetBuyers`.
- Skor **[Kita]** 100 = momentum 30 + likuiditas 20 +
  holder/smart 20 + safety 30, dihitung sesudah gate sampah
  keras. Alert skor ≥45, cooldown 6 jam/mint. Label: Watch
  45–59, Moderate 60–74, High Conviction ≥75.
- Keputusan agent deterministik tercatat per kandidat yang
  dievaluasi: `skip` (gate/skor rendah/cooldown, tanpa skor
  untuk gate), `alert` (45–59 atau ≥60 tanpa konfirmasi
  hidup), `paper` (≥60 plus konfirmasi hidup), selalu dengan
  alasan dan band skor.

## Definisi paper [Kita]

- Paper hanya skor **≥60** plus konfirmasi hidup **[Kita]**
  (buy+sell volume 5m >0, vol5m ≥$500, swaps5m ≥10,
  likuiditas ≥$5K) dan sell-probe Jupiter. Skor 45–59 alert
  saja, tidak antre. Sinyal paper antre prioritas skor
  tertinggi lalu tertua. Kena cap/cash/quote gagal tetap antre
  maks 20, kedaluwarsa 30 menit, maks 5 percobaan entry,
  retry ≥120 detik, maks 2 percobaan entry/siklus. Modal
  **1 SOL**, size
  **0,05 SOL**, maks **5 posisi**, satu posisi per mint.
- Entry hanya bila quote Jupiter SOL→token dan sell-probe
  token→SOL berhasil, dan hasil sell-probe kotor ≥70% size.
  Fill entry = `outAmount` quote; exit = quote token→SOL.
- Posisi dimonitor **tiap 15 detik** lewat quote exit Jupiter
  maks 5 posisi, terpisah dari discovery 2 menit dan tanpa GMGN
  tambahan, termasuk saat GMGN cooldown dan saat siklus
  discovery masih jalan. **TP +30% / SL −20% / time-stop 24 jam**
  dari return bersih quote exit. Harga gap dicatat apa adanya;
  cek 15 detik mengurangi gap antar-cek, bukan real-time detik.
- Biaya model **1% per sisi** (2% round-trip) di luar fee
  pool/slippage yang sudah termasuk di quote.
- Quote entry gagal = antre retry. Quote exit gagal = posisi
  tetap terbuka pending retry dengan backoff per posisi
  15/30/60/120/240 detik; 429 Jupiter = cooldown bersama, nol
  request selama cooldown. Umur quote tampil di Mini App, basi
  bila >45 detik (3 cek terlewat). Harga/PnL tidak dikarang. Denominator discovery/
  dievaluasi unik dihitung persisten sepanjang sampel, terpisah
  dari jumlah evaluasi berulang.
- Hasil alert tetap diukur terpisah dari PnL paper: MC Jupiter
  saat alert, TP +30% / SL −20% dalam 24 jam, kotor.
- Hasil dipisah per band skor 45–59 / 60–74 / ≥75: alert
  TP/SL/selesai/berjalan + expectancy kotor, dan paper
  terbuka/antre/tertutup + WR/expectancy/PnL. Denominator
  alert/order tersimpan (maks 300).

## Mini App

Port **8795**, rapi dengan tiga sub menu:

- **Utama**: balance/equity paper, PnL total dan hari ini,
  trade hari ini, posisi terbuka ringkas, hasil per band
  skor, status bot, keterangan siap salin, reset ketik RESET.
- **Alert**: keputusan agent terakhir (skip/alert/paper +
  alasan), kartu EARLY Signal lengkap dengan keputusan/band
  agent + tombol Salin CA.
- **Orders**: posisi terbuka, antrean, dan order tertutup
  detail dengan band/alasan agent + tombol Salin CA.

Salin CA/keterangan memakai fallback textarea +
`execCommand('copy')` untuk HTTP publik, refresh dijeda saat
memilih teks, feedback sukses/gagal jelas. Read-only, tanpa
tombol live.

Kuota GMGN: maks 3 discovery + 12 info/security = **15 request/
siklus 2 menit**, pacing 2,0 detik, maks 450/jam.
Jupiter: monitor exit maks 5 quote/15 detik = **20/menit
(1.200/jam)** bila 5 posisi terus; discovery 1 batch Tokens +
maks 2 percobaan entry (4 quote) per 2 menit = **2,5/menit
(150/jam)**. Total maks **22,5/menit (1.350/jam)** rata-rata,
di bawah limit resmi keyless 30/menit dan free key 60/menit
per organisasi (bot lain yang berbagi key/IP ikut menghitung).
Semua quote satu antrean berurutan, pacing antar-start keyless
2,05 detik / free key 1,05 detik, jadi monitor dan entry tidak
burst bersamaan.
`RATE_LIMIT_BANNED` GMGN tidak pernah di-retry: reset resmi
dihormati, tanpa reset cooldown minimum 10 menit, cooldown
persisten, nol request selama cooldown. Jupiter 429 juga
cooldown dan nol request selama cooldown.

## Deploy VPS

Repo `aquavin47-cell/ov`, folder VPS tetap `~/obicle-paper`,
proses pm2 tetap `narasi`. Satu command:

```bash
pm2 stop narasi && cd ~/obicle-paper && git pull && npm test && pm2 restart narasi && pm2 logs narasi --lines 30 --nostream && curl -I http://127.0.0.1:8795/ && pm2 save
```

`.env` lama berisi `GMGN_API_KEY`; `JUPITER_API_KEY` untuk
quote paper dan Tokens v2. Sampel mulai bersih dari nol
(state `early-signal-paper-6`).

## Alert pool memecoin DLMM (submenu Alert, terpisah)

Atas perintah user 24 Des 2026: alert pool memecoin Meteora DLMM
gate Adrian di submenu Alert > Pool Memecoin. **Alert saja**:
tanpa entry, deposit, LP, live, wallet, signing, atau swap.
Statistik, alert, dan cooldown terpisah total dari Early
Signal/paper-6; definisi dan sampel paper-6 tidak berubah dan
tidak di-reset oleh patch ini. Ambang **[Kita]**: MC $150K–$2M,
umur pool ≥6 jam, holder ≥1.000, sampah GMGN bundler ≤20% /
dev ≤5% / bot ≤50% + mint/freeze renounced (absen = tolak),
pool dominan ≥80% volume24 Meteora token itu, kompetitor aktif
≤2, total TVL/MC 2–10%, TVL pool ≥$10K, bin step 80–125,
base fee ≥1%, fee/volume ≥1,5%, vol1h ≥$3K, fee pace 1 jam
≥3%/hari dan ≥0,3× rata-rata 24 jam, tembok bin jendela ±70:
bin tunggal ≤3% dan ±2 bin aktif ≤8%.

Budget **[Kita]**: siklus pool 15 menit, Meteora 1 request
1.000 pool + maks 3 query kompetitor; GMGN hanya kandidat
lolos gate pool, maks 3 mint × info+security = 6 request/
15 menit (0,4/menit) lewat antrean+pacing 2 detik yang sama
dengan paper-6 (7,5/menit), total rata-rata maks 7,9/menit.
Cache sampah 60 menit, cooldown alert 6 jam/mint+pool, bin RPC
maks 3 pool/siklus sesudah GMGN lolos. 429 GMGN = cooldown
bersama, nol request selama cooldown.
