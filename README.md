# Pullback Volume Moderat Paper

Bot paper pullback volume moderat, menggantikan Obicle atas perintah user 22 Des 2026 (state `pullback-volmoderat-4`, sampel bersih dari nol, sampel Obicle berhenti). PAPER dipaksa,
tanpa jalur live/wallet/signing. Semua angka di `config.json` — ubah
di sana, restart, tanpa utak-atik kode.

## Play (definisi persis backtest 17 Des 2026)

- Token umur ≥24 jam, MC $100–500K, vol24 ≥$25K (proxy aktivitas).
- Pullback 25–60% dari high 24 jam (96 candle 15m sebelumnya).
- Support swing low disentuh ≥2x/12 jam (tol 3%), pantulan ≥8%.
- Trigger: candle hijau 15m di support (low ≤ support×1,03,
  close support×0,97–1,05).
- Volume candle trigger 0,5–2,0x median volume 96 candle sebelumnya.
  Di bawah 0,5 token mati; di atas 2,0 spike/entry terlambat.
- Entry open candle berikutnya (di bot: quote Jupiter dalam 5 menit
  pertama candle entry [Kita], delay dicatat; terlambat = skip).
- Exit TP +30% / SL −15% / time-stop 24 jam, jual semua, maks 3
  posisi, size 0,05 SOL [Kita], biaya round-trip 1% dipotong dari PnL.
- Cooldown 24 jam per mint terpicu **sinyal basis**: semua gerbang
  lolos kecuali relvol boleh gagal. Gagal relvol mengonsumsi sinyal
  itu dan mint tidak dievaluasi lagi hari itu, persis backtest awal.
- Expanding volume 2 jam (≥1,5x) label **shadow** saja, bukan gerbang:
  di backtest menjadikannya gate meruntuhkan n ke 20.

Backtest awal: n=86, expectancy +6,28%/trade — tetapi cooldown
backtest awal terpicu sinyal basis sedangkan bot pertama hanya
sesudah trigger penuh. Definisi bot yang semantiknya cocok
(cooldown sejak sinyal basis, seperti bot ini): n=131, expectancy
**+0,54%/trade**, median −16%, train −2,09%, cap-3 +0,44%.
Angka yang berlaku untuk bot ini +0,54%, bukan +6,28%.
**Caveat:** band volume post-hoc, universe survivorship-biased.
Kandidat paper, **bukan edge terbukti**. Baca 50 closed pertama
(damage check), putuskan di 100, BELUM SIAP LIVE.

## Cara kerja

- Discovery GMGN market rank **union 6 query** [Kita] disegarkan di
  awal jendela entry: 24h/6h/1h volume + 24h swaps/liquidity/
  marketcap-asc, limit 100/query (maks dokumentasi resmi; rank 24h
  volume saja hanya mengembalikan ~32 baris di VPS), dedupe per
  mint, prefilter MC $80–650K + umur ≥24 jam [Kita, dilebarkan],
  shortlist maks **100**. Volume baris interval <24h bukan vol24
  dan tidak dipakai sebagai vol24; gerbang vol24 tetap dari kline.
  Query terakhir kena 429/cooldown: kandidat yang sudah terkumpul
  tetap dipakai (union sebagian = catatan netral, bukan error merah).
- Kline 15m GMGN dicek hanya dalam jendela entry (5 menit pertama
  candle berjalan, maks delay [Kita]): semua shortlist dicek dalam
  jendela itu (maks 100/siklus, satu siklus), yang sudah dievaluasi untuk slot
  sinyal yang sama tidak dicek ulang, yang gagal kline/data terlambat
  dicoba lagi siklus berikutnya dalam jendela. Di luar jendela bot
  menunggu candle berikutnya dan statusnya tampil di Mini App/log —
  "kline dicek 0" di menit ke-6..14 itu menunggu, bukan macet.
  Slot candle kosong diisi close sebelumnya volume 0 [Kita].
- MC sinyal/entry dari skala MC/harga rank GMGN (supply konstan,
  sama seperti backtest). Umur dari creation_timestamp GMGN (backtest
  umur pool — beda kecil, dilabeli).
- Denominator: tiap candle sinyal unik yang dievaluasi dicatat,
  alasan tolak dihitung semua yang terukur. Kandidat yang tidak
  tercek dalam jendela entry tidak masuk denominator — cakupan
  shortlist adalah batas operasional, terlihat dari kline dicek vs
  shortlist di Mini App.
- Fill entry/exit quote Jupiter (tanpa taker, tidak ada swap).
  Probe quote jual sebelum entry [Kita]. Multiple exit dari quote
  jual executable, bukan high/low candle seperti backtest.
- Mini App port **8795**: badge PAPER + BELUM SIAP LIVE, kartu,
  Orders, denominator, shadow expanding, keterangan siap salin
  (fallback HTTP), reset ketik RESET. Read-only, tanpa tombol live.

Kuota GMGN (dokumentasi resmi): leaky bucket Free 5/5 (rate
5 unit/detik), token_kline bobot 2, market/rank bobot 1–3.
Pacing 2 detik/request [Kita] = maks 30 request/menit saat batch
aktif, bobot terburuk <=1,5 unit/detik. Budget nominal per candle
15 menit: 6 rank + 100 kline = 106 request x 2 detik = 212 detik
pacing, di dalam jendela entry 5 menit; per jam maks 24 rank +
400 kline = 424 request bila semua jendela penuh (rata-rata
7,1/menit, burst jendela maks 30/menit). Rank HANYA di jendela
entry sekali per candle; di luar jendela nol request GMGN berkala,
termasuk startup. 429 non-banned ber-reset resmi pendek (<=6 detik)
ditunggu sampai X-RateLimit-Reset/reset_at lalu retry sekali.
RATE_LIMIT_BANNED tidak pernah di-retry: reset resmi dihormati
persis, tanpa reset resmi cooldown minimum 10 menit [Kita], dan
cooldown persisten di state pullback-volmoderat-4 supaya restart
tidak request sebelum reset yang sudah diketahui. Selama cooldown
nol request rank/kline; kandidat yang dilewati dicatat terpisah
dari gagal kline dan tampil sebagai catatan netral. Jupiter quote
posisi maks 6/menit + entry/probe sesekali.
Field kline GMGN: `volume` = USD, `amount` = jumlah token
(dokumentasi resmi); play memakai volume USD.

## Deploy VPS

Butuh Node ≥22. Bot ini tinggal di repo `aquavin47-cell/ov`
(isi ov lama diganti total, nama bot tetap Pullback Volume
Moderat), lalu:

```
cd ~ && git clone https://github.com/aquavin47-cell/ov.git pullback-volmoderat
```
```
cd ~/pullback-volmoderat && npm test
```
```
cp .env.example .env
```

Isi `.env` sendiri di VPS (`GMGN_API_KEY`, `JUPITER_API_KEY` — boleh
salin antar-folder di VPS, jangan lewat chat; query GMGN hanya butuh
API key, private key hanya untuk trading yang tidak dibangun), lalu:

```
pm2 start src/index.js --name volmoderat
```
```
pm2 logs volmoderat --lines 30 --nostream | grep -a volmoderat
```

Sampel mulai bersih dari nol pada deploy pertama (state baru).
Versi state naik ke pullback-volmoderat-3 pada penyamaan cooldown
ke sinyal basis backtest, jadi deploy itu membuang state definisi
lama otomatis dan sampel mulai bersih. Pelebaran discovery
(shortlist/rank union) tidak mengubah definisi play dan tidak
menaiki versi state: sampel yang jalan **tidak reset**, denominator
saja yang melebar. Reset hanya lewat Mini App ketik RESET.

## Audit bug 17 Des 2026 malam

Perbaikan operasional, definisi play dan versi state tidak berubah
(sampel paper tidak reset, jangan RESET sesudah deploy audit ini):

- Kline basi (candle entry sudah tertutup) atau candle entry bukan
  slot berikutnya tidak lagi masuk denominator sebagai sinyal slot
  berjalan; dicoba lagi saat data GMGN menyusul.
- Merge rank union: data query 24h menang atas 6h/1h, prioritas
  shortlist memakai laju volume harian ternormalisasi, kandidat
  tanpa skala MC/harga tidak membakar kline, format respons
  rank/kline yang berubah jadi error jelas bukan kosong diam.
- GMGN query tidak lagi digerbang file private key (dokumentasi:
  query cukup API key; private key untuk trading saja).
- Jupiter tanpa key/cooldown menjeda evaluasi supaya sinyal basis
  dan cooldown 24 jam tidak terkonsumsi kegagalan operasional;
  delay entry dicek ulang sebelum dan sesudah quote, waktu fill
  dicatat.
- Error terakhir dibersihkan saat funnel/quote sehat lagi, error
  akar 401/429 tidak ditimpa label cooldown, rotasi tidak melewati
  kandidat yang belum tercek karena backoff/jendela habis.
- State korup dinormalisasi lebih dalam (posisi/sinyal/cooldown),
  state tidak terbaca disimpan sebagai salinan `.korup-*` sebelum
  mulai bersih, cooldown/evaluatedKeys lama diprune, closed tersimpan
  maks 5000 supaya expectancy tidak terpotong di 500 trade.
- Reset Mini App membatalkan siklus/poll yang sedang jalan
  (generation guard), saldo terkunci posisi terbuka tampil di
  keterangan, staleness Mini App dari siklus terakhir.
- Jupiter: `priceImpact` percentage points, fallback
  `priceImpactPct` rasio x100, `errorCode` HTTP 200 ditolak,
  Retry-After dihormati.
