# Overlap Dry-Run Copy AZ1S (PAPER)

Ov diganti total 16 Des 2026 atas perintah user: play pullback GMGN
dihapus, sekarang dry-run paper penuh mengikuti buy wallet AZ1S
(`AZ1SxJ6uXriFd7KvQB2PGPvncRUPvcgUzyzzrKSE8KND`). Bukan shadow label:
posisi paper dibuka, exit dry-run, PnL dari fill quote Jupiter.
PAPER dipaksa, tanpa jalur live/wallet/private key.

## Cara kerja
- Stream `logsSubscribe` mentions wallet di RPC publik (volume terukur
  16 Des 2026: 1 pesan/20 detik saat sepi, hanya tx dia; tidak ada RPC
  berbayar). Signature dia diambil `getTransaction`, delta token/SOL
  wallet di-parse, harga fill dia dihitung.
- Buy dia >=0,5 SOL di mint baru = sinyal. Adds dia diabaikan (jendela
  mint 15 menit), maks 3 posisi, size paper 0,05 SOL, modal paper 5 SOL.
- Entry paper = quote Jupiter SOL->mint (key `JUPITER_API_KEY` di `.env`
  VPS; kosong = posisi tidak dibuka). Selisih harga entry kita vs fill
  dia dan latensi stream dicatat per episode — variabel penentu copy.
- Dua lengan exit dari entry yang sama:
  - **Mirror (utama, masuk saldo/PnL)**: jual fraksi sama saat dia jual,
    time-stop 15 menit.
  - **Mekanis (pembanding, tidak masuk saldo)**: cut -15%, cut 90 detik
    bila belum +20%, TP 25% di 2x dan 3x, sisa trailing 25%, time 15mnt.
- Exit quote gagal = lengan tetap terbuka, retry poll posisi 5 detik.
  Net sesudah biaya sisa 1%.

## Deploy VPS
```
cd ~/ov && git pull
pm2 restart overlap
pm2 logs overlap --lines 30 --nostream | grep -a overlap
```
Mini App port 8793 sama, badge PAPER, keterangan siap salin, reset
ketik RESET. Sampel play lama tidak dicampur; state definisi lama
dibuang otomatis saat start, reset Mini App tetap dianjurkan.

Baca 50 episode untuk cek kerusakan, putuskan di 100: expectancy
mirror sesudah biaya positif dan bertahan tanpa 3 terbaik, selisih
entry vs dia rata-rata di bawah titik impas ~7,5%.
