# Overlap Filter MC100k (DRY RUN PAPER)

Filter ov diganti semua 16 Des 2026 atas perintah user, menggantikan
filter trenches fresh pump.fun. DRY RUN paper dipaksa, tanpa jalur
live/wallet/private key Solana. Approval buy/sell user berlaku untuk
live, yang tidak dibangun di sini.

## Filter [User]
- MC $100k-$1,5M
- Liquidity >= $50k
- Age >= 30 menit
- Top 10 holders <= 32%
- Dev holding <= 5%
- Bundlers <= 15%
- Field tidak terukur ditolak, bukan dianggap lolos.
- Entry paper 0,05 SOL (saran size user 0,03-0,05), maksimal 3
  posisi [Kita, dipertahankan], satu per mint.
- Exit: TP1 +35% jual 50%, TP2 +70% jual 30%, SL -22%.

Setiap usulan/posisi di Mini App dan keterangan menyertakan ticker +
CA, MC, liquidity, age, top10, alasan singkat, size, dan exit plan.

## Operasional [Kita]
- Discovery GMGN market rank interval 1h, poll 60 detik (bobot 1,
  1 request/menit), filter range server sebagai prefilter
  (`min_marketcap`, `max_marketcap`, `min_liquidity`,
  `max_top10_holder_rate`, `max_dev_team_hold_rate`,
  `max_bundler_rate`, `min_created` menit), gerbang lokal persis
  filter user dari field rank (`market_cap`, `liquidity`,
  `creation_timestamp`, `top_10_holder_rate`, `dev_team_hold_rate`,
  `bundler_rate`).
- Tidak ada trigger tambahan di luar filter: token lolos filter
  dibuka sebagai posisi paper bila posisi belum penuh dan quote
  entry Jupiter sah, urut volume 1h terbesar. Mint yang pernah
  entry tidak di-entry ulang; mint ditolak di-cache 5 menit.
- Holder count GMGN hanya label, bukan gerbang (filter user tidak
  memuat holders). Holders aktif balance>0 tidak dipakai di play ini.
- Fill paper quote Jupiter entry/exit (key `JUPITER_API_KEY` di
  `.env` VPS; kosong = posisi tidak dibuka). Multiple TP/SL/trailing
  dinilai dari quote jual sisa, poll posisi 10 detik.
- Sisa 20% sesudah TP2 trailing 20% dari puncak [Kita]; time-stop
  12 jam [Kita] anti posisi menggantung. Net sesudah biaya sisa 1%
  (fee pool/impact sudah di quote).
- Exit quote gagal = pending retry, tidak ditutup harga karangan.
  No-route berulang lewat time-stop+5 menit ditutup proceeds 0
  berlabel.
- GMGN butuh `GMGN_API_KEY` + file private key Ed25519 GMGN sah di
  VPS (`GMGN_PRIVATE_KEY_PATH`, bawaan `~/gmgn_private.pem`), sama
  seperti integrasi ov sebelumnya. Tanpa itu discovery mati bersih
  dan tidak ada posisi dibuka. Key tidak pernah masuk repo/chat/log.

## Deploy VPS
```
cd ~/ov && git pull
pm2 restart overlap
pm2 logs overlap --lines 30 --nostream | grep -a overlap
```
Mini App port 8793 sama, badge PAPER, keterangan siap salin, reset
ketik RESET. Sampel trenches tidak dicampur; state definisi lama
dibuang otomatis saat start, reset Mini App tetap wajib.

Frekuensi jujur: universe rank 1h MC $100k-1,5M liquidity >=$50k
jauh lebih besar dari trenches fresh, jadi kandidat lolos filter
kemungkinan jauh lebih sering dan 3 posisi bisa terisi cepat;
pergantian posisi sesudah itu dibatasi exit TP/SL/time-stop 12 jam
dan aturan satu entry per mint. Angka pastinya hanya terbaca dari
funnel Mini App/log sesudah deploy, bukan dijanjikan di sini.
Baca 50 trade untuk cek kerusakan, putuskan di 100. BELUM SIAP LIVE.
