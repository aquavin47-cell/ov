# Overlap Pullback Paper

Play pullback token tua GMGN, menggantikan total play trenches/momentum
lama pada 16 Des 2026 atas perintah user. Repo, pm2 `overlap`, dan Mini
App port 8793 sama; sampel lama tidak dicampur, **reset data Mini App
wajib sesudah deploy**.

PAPER dipaksa. Tidak ada wallet Solana, private key wallet, swap, atau
jalur live. Private key Ed25519 GMGN hanya signing API read-only.

## Aturan (dikunci sebelum uji)

- Discovery GMGN rank 24h: token sudah migrasi, umur >=24 jam,
  MC $100-500K, likuiditas >=$25K, volume 24h >=$15K.
- Pullback close 25-60% di bawah high 24 jam dari kline GMGN 15m
  (candle tertutup saja).
- Support swing low disentuh >=2x dalam 12 jam (toleransi 3%, gap
  >=2 candle), pantulan >=8% pernah terjadi; trigger candle hijau,
  low <= support+3%, close support-3% s.d. +5%.
  Aturan persis backtest mid-cap kita: 205 trade, expectancy
  +3,41%/trade, positif train/test, survivorship caveat. Paper-worthy,
  bukan bukti live.
- Gerbang keamanan: mint/freeze renounced, bukan wash trading,
  honeypot terukur ditolak, top10 <=30%, dev <=3%, bundler <=30%,
  insider <=5%. Field tidak terukur ditolak, bukan dianggap 0.
- Smart degen, KOL, fee claim: label shadow saja, bukan gerbang.
  Fee claim belum ada sumber event di play ini (tidak terukur).
- Exit TP +30%, SL -15%, time-stop 24 jam, cooldown 24 jam/token.
  Tanpa trailing. Size 0,05 SOL, maks 3 posisi, modal paper 5 SOL.
- Fill paper dari quote Jupiter entry/exit; DexScreener hanya pemicu
  exit dan harga entry segar. Tanpa key Jupiter posisi tidak dibuka.
- Semua kandidat tercatat di sinyal/jurnal, termasuk yang ditolak
  beserta alasannya.

## Menjalankan di VPS

Key hanya di `.env` VPS, jangan pernah di chat/repo:

```
GMGN_API_KEY=<key user>
GMGN_PRIVATE_KEY_PATH=/home/ubuntu/gmgn_private.pem
JUPITER_API_KEY=<key user>
```

```
cd ~/ov && git pull
pm2 restart overlap
pm2 logs overlap --lines 30 --nostream | grep -a overlap
```

Log harus menyebut PLAY BARU pullback token tua GMGN. Sesudah itu reset
data Mini App (ketik RESET). Mini App read-only + reset, badge PAPER,
keterangan siap salin; siapa pun yang tahu alamat bisa melihat dan
mereset data paper, tidak bisa trading.

Frekuensi jujur: jauh lebih rendah dari play lama. Backtest menghasilkan
205 trade dari 54 pool selama berbulan-bulan; perkiraan kasar 0-3
trade/hari, bisa nol berhari-hari. Baca hasil di 50 trade untuk cek
kerusakan, keputusan awal di 100 trade; jangan live sebelum >=100
trade positif sesudah biaya, bertahan tanpa 3 terbaik, >=3 sesi dan
>=3 hari.
