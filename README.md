# Overlap Trenches (DRY RUN PAPER)

Ov diganti total 16 Des 2026 atas perintah user: dry-run copy AZ1S
dihapus, sekarang bot trenches fresh pump.fun. DRY RUN paper dipaksa,
tanpa jalur live/wallet/private key Solana. Approval buy/sell user
berlaku untuk live, yang tidak dibangun di sini.

## Strategi [User]
- Fresh pump.fun launches, bonding curve < 40%.
- Filter: holders aktif > 50, top 10 holders < 30%, volume 5 menit
  > $5k, bukan bundler mencurigakan.
- Entry paper 0,05 SOL (rentang user 0,05-0,1, diambil ujung bawah
  sampai terbukti), maksimal 3 posisi, satu per mint.
- Take profit: jual 30% posisi awal di 2x, 40% di 4x, sisa trailing.
- Stop loss -25% atau volume drop drastis.

## Operasional [Kita]
- Discovery GMGN trenches `new_creation` platform Pump.fun saja,
  poll 30 detik (2 request/menit, bobot 2), filter server
  `max_progress`, `min_holder_count`, `max_top_holder_rate`,
  `max_bundler_rate`, `min_volume_24h` sebagai prefilter.
- Gerbang lokal persis: progress <40% bila field ada (selain itu
  filter server), top10 GMGN <30%, bundler <=30% (preset safe GMGN)
  dan bukan wash trading; field tidak terukur = tolak.
- Volume 5m dari kline 1m GMGN (amount USD), maks 5 cek/cycle.
- Holders aktif diverifikasi on-chain balance>0
  (`getProgramAccounts`, data slice amount), maks 2 finalis/cycle.
  Bukan holder_count GMGN, bukan totalHolders RugCheck.
- Fill paper quote Jupiter entry/exit (key `JUPITER_API_KEY` di
  `.env` VPS; kosong = posisi tidak dibuka). Multiple TP/SL/trailing
  dinilai dari quote jual sisa, poll posisi 10 detik.
- Trailing sisa 25% dari puncak sesudah TP2; volume drop = volume5m
  <=30% volume5m entry sesudah umur >=2 menit, dicek tiap 60 detik;
  time-stop 60 menit anti posisi menggantung. Net sesudah biaya
  sisa 1% (fee pool/impact sudah di quote).
- Exit quote gagal = pending retry, tidak ditutup harga karangan.
  No-route berulang lewat time-stop+5 menit ditutup proceeds 0
  berlabel. Mint yang pernah entry tidak di-entry ulang; mint
  ditolak di-cache 2 menit.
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
ketik RESET. Sampel AZ1S tidak dicampur; state definisi lama dibuang
otomatis saat start, reset Mini App tetap wajib.

Frekuensi jujur: scan manual terakhir 16 Des 21.38 WIB tidak ada
token lolos semua kriteria dari 66 pool. Bot bisa nol trade
berhari-hari; itu filter bekerja, bukan bot mati - baca funnel
discovery/dievaluasi/tolak di Mini App dan log. Baca 50 trade untuk
cek kerusakan, putuskan di 100. BELUM SIAP LIVE.
