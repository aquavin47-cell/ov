# Obicle Paper

Bot paper menggantikan bot pullback yang berjalan, atas perintah user
18 Des 2026 ("ganti bot berjalan dengan Obicle paper"). **PAPER dipaksa,
tanpa jalur live/wallet/signing/swap.** Mini App read-only + reset ketik
`RESET`, badge PAPER + BELUM SIAP LIVE, keterangan siap salin dengan
fallback HTTP.

> **Vonis backtest jujur: definisi ini negatif.** Uptrend kuat + TP 30%
> expectancy **-0,79%/trade** (n=317), train **-1,43%**, test +0,18%
> (ditopang November). Gerbang sampah belum teruji historis (field
> dev/bundler/top10 bertanggal entry tidak ada di cache). Bot ini alat
> ukur paper, bukan play terbukti dan bukan janji profit.

## Definisi

Semua angka di `config.json` dengan label provenance.

- **[Obicle]** Screening Trending: umur > 1 jam, MC > $150K, global fee
  wajar (dicatat sebagai label; tidak jadi gerbang karena rasio PDF
  ambigu dan field historisnya tidak ada di backtest).
- **[User] Saring sampah** dari GMGN `token/info`: dev ≤ 5%,
  bundler ≤ 15%, top10 ≤ 32%, holders ≥ 100. Tidak terukur = tolak.
  **[Kita]** `token/security`: honeypot/`can_not_sell`/blacklist positif
  tolak, mint dan freeze wajib renounced. Unverified dan belum
  terindeks tidak ada field eksplisit di respons GMGN yang dibaca bot:
  dilabeli tidak terukur di keterangan, tidak dianggap bersih.
  `can_sell` GMGN adalah field EVM (selalu 0 di Solana), tidak dipakai.
- **[Kita] Uptrend kuat** di candle sinyal 15m (PDF hanya contoh chart):
  EMA25 > EMA50 dan EMA100 > EMA200, slope EMA25 ≥ +3%/4 jam,
  close ≥ +25% vs 24 jam lalu, high maks 24 jam > 24 jam sebelumnya,
  close ≥ 70% high maks 24 jam, vol24 ≥ $25K.
- **[Obicle/User] Entry**: close dalam ±3% EMA25 [Kita] + Stoch RSI
  default (14,14,3,3) bottoming [Kita: K cross-up D, K < 40,
  min(K, K sebelumnya) < 30]. EMA1 25/50, EMA2 100/200 dari user/PDF.
  Entry quote Jupiter dalam 5 menit pertama candle sesudah sinyal,
  sesudah probe quote jual kembali berhasil.
- **[User] Exit**: TP +30%, SL -20%. **[Obicle]** RSI di puncak
  [Kita: StochRSI K candle tertutup cross-down sesudah ≥ 80].
  **[Kita]** time-stop 24 jam, cooldown 4 jam/mint sesudah tutup.
- Size 0,05 SOL, maks 3 posisi, modal paper 5 SOL, biaya round-trip
  1% dipotong dari PnL. Fill dari quote Jupiter tanpa taker
  (transaction null): tidak ada swap/signing.

Warmup indikator 210 candle 15m membuat umur efektif token jauh di
atas 1 jam; itu dicatat apa adanya, sama seperti backtest.

## Operasional

- Discovery GMGN rank 24h union 3 query (volume/swaps/liquidity),
  limit 100/query, dedupe per mint, shortlist maks 60.
- Per jendela entry maks 30 kandidat diperiksa
  (info + security + kline), pacing GMGN 1,2 detik/request.
  Budget nominal (3 rank + 90 request kandidat + maks 3 kline exit RSI)
  x 1,2 detik = 115 detik, di dalam jendela 5 menit.
- Denominator jujur: rank terlihat, shortlist, sampah dicek/lolos,
  kline dicek/gagal, candle sinyal dievaluasi, trigger lolos, dibuka,
  terblokir cap, alasan tolak. Request gagal/cooldown tidak masuk
  denominator dan tidak menimpa error akar.
- Versi state `obicle-paper-1`: state bot lama dibuang otomatis,
  sampel mulai bersih. State korup disimpan sebagai salinan `.korup-*`.
- Key hanya di `.env` VPS (`GMGN_API_KEY`, `JUPITER_API_KEY`), tidak
  masuk repo/chat/log/Mini App. Query GMGN hanya butuh API key;
  private key hanya untuk trading/swap yang tidak dibangun.

## Deploy VPS (menggantikan bot berjalan)

```bash
cp ~/pullback-volmoderat/.env ~/obicle.env
```

```bash
pm2 delete volmoderat
```

```bash
rm -rf ~/pullback-volmoderat
```

```bash
cd ~ && git clone https://github.com/aquavin47-cell/ov.git obicle-paper
```

```bash
cp ~/obicle.env ~/obicle-paper/.env && rm ~/obicle.env
```

```bash
cd ~/obicle-paper && npm test
```

```bash
cd ~/obicle-paper && pm2 start src/index.js --name obicle
```

```bash
pm2 save && pm2 status
```

```bash
pm2 logs obicle --lines 30 --nostream
```

Mini App: `http://<IP-VPS>:8795/` (port sama dengan bot yang diganti).
Sampel bersih dari nol; tidak perlu RESET. Baca 50 trade tertutup untuk
cek kerusakan, putuskan di 100. Live gate tidak berubah: ≥100 tertutup,
expectancy positif sesudah biaya, bertahan tanpa 3 terbaik, ≥3 sesi
WIB, ≥3 hari — sampai itu **BELUM SIAP LIVE**.
