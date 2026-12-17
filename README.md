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
  bundler ≤ 30% [User 18 Des 2026, perubahan definisi], top10 ≤ 32%, holders ≥ 100. Tidak terukur = tolak.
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
- Per jendela entry maks 30 kandidat diperiksa, pacing GMGN
  1,2 detik/request. GMGN `token_kline` terbukti live mengembalikan
  maks 100 candle/request walau rentang panjang diminta; kandidat lolos
  sampah mengambil 4 chunk jendela 100 slot (target 400 candle) supaya
  warmup 210 dan EMA200 benar. Budget nominal terburuk
  (3 rank + 30x(2 info/security + 4 chunk kline) + maks 3 kline exit
  RSI) x 1,2 detik = 223 detik, di dalam jendela 5 menit. Retry candle
  terlambat memakai cache saring sampah slot yang sama.
- Candle GMGN terlambat (belum memuat candle sinyal/entry) adalah
  catatan netral di Mini App, bukan error merah: kandidat tidak masuk
  denominator, tidak terkonsumsi, dicoba lagi siklus berikutnya.
- Denominator jujur: rank terlihat, shortlist, sampah dicek/lolos,
  kline dicek/gagal, candle sinyal dievaluasi, trigger lolos, dibuka,
  terblokir cap, alasan tolak. Request gagal/cooldown tidak masuk
  denominator dan tidak menimpa error akar.
- Versi state `obicle-paper-2` (bundler maks 30% + pagination kline):
  state versi lama dibuang otomatis, sampel restart bersih tanpa
  RESET manual. State korup disimpan sebagai salinan `.korup-*`.
- Key hanya di `.env` VPS (`GMGN_API_KEY`, `JUPITER_API_KEY`), tidak
  masuk repo/chat/log/Mini App. Query GMGN hanya butuh API key;
  private key hanya untuk trading/swap yang tidak dibangun.

## Deploy update VPS (bot Obicle sudah jalan)

Bundler maks 30% adalah perubahan definisi user: sampel restart bersih
otomatis lewat versi state `obicle-paper-2`. **Jangan RESET manual**,
tidak perlu; denominator lama memang dibuang oleh versi state baru.

```bash
cd ~/obicle-paper && git pull
```

```bash
cd ~/obicle-paper && npm test
```

```bash
pm2 restart obicle
```

```bash
pm2 logs obicle --lines 30 --nostream
```

Mini App: `http://<IP-VPS>:8795/`. Bukti deploy benar: log startup
menyebut bundler<=30% dan versi state obicle-paper-2, funnel mulai dari
nol, kandidat lolos sampah tidak lagi massal kena
`candle_kurang_warmup`, dan candle terlambat tampil sebagai catatan
netral, bukan error merah. Baca 50 trade tertutup untuk cek kerusakan,
putuskan di 100. Live gate tidak berubah: ≥100 tertutup, expectancy
positif sesudah biaya, bertahan tanpa 3 terbaik, ≥3 sesi WIB, ≥3 hari
— sampai itu **BELUM SIAP LIVE**.
