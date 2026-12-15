# Overlap Paper

Bot paper ala Charon strategi Degen, tapi sumber sinyal sendiri dan
transparan. **PAPER dipaksa di kode**: tidak ada wallet, private key,
mode live, atau jalur eksekusi nyata di repo ini. Tidak ada tombol live
di Mini App.

## Play

Token muda yang kena beberapa sumber sekaligus (overlap), disaring,
diberi skor momentum aturan terukur, lalu posisi paper dibuka dengan
exit mekanis.

Sumber sinyal sendiri. Key Jupiter yang sudah ada di `.env` VPS
dipakai untuk sumber tambahan recent + label validasi quote; tanpa
key itu bot jalan dari trending GeckoTerminal saja:

1. **fee_claim** — event distribusi fee pump.fun dibaca on-chain lewat
   `logsSubscribe` program pump + PumpSwap di RPC publik
   (`wss://api.mainnet-beta.solana.com`, terverifikasi hidup; PublicNode
   diam untuk logsSubscribe). Hanya baris `Program data` berdiskriminator
   fee yang diparse. Matikan dengan `FEE_CLAIM_ENABLED=false` bila
   bandwidth VPS jadi masalah; bot tetap jalan dari sumber polling.
2. **trending_gecko** — GeckoTerminal trending pools 5 menit, sumber
   utama universe muda, jalan terus terlepas key Jupiter.
   **recent_jupiter** — Jupiter Tokens v2 `recent` + watchlist +
   `search` refresh, sumber tambahan bila `JUPITER_API_KEY` ada.
   Kategori Jupiter (`toptrending`/`toptraded`/`toporganicscore` 5m)
   **tidak dipakai**: smoke 2026-12-15 menunjukkan 0/100 token umur
   <= 1 jam di ketiganya (deploy toptrending di VPS: discovery 100,
   lolos 0, umur lewat 1 jam = 100) — universe-nya token mapan, tidak
   cocok filter Degen. `recent` isinya newborn (30 token, MC umumnya
   jauh di bawah $25K), jadi token ditampung watchlist s.d. umur
   60 menit dan di-refresh via `search` (batch 100 mint, maks
   3 request/menit + recent 1/menit dari limit free 60/menit bersama
   quote; 429/401/403 backoff eksponensial 2–30 menit). Hanya token
   yang field Jupiter-nya sudah masuk pita umur <= 1 jam, MC
   $25K–$100K, likuiditas >= $6K yang masuk discovery berlabel
   `recent_jupiter` dan dievaluasi penuh; newborn lain tidak
   membanjiri funnel dan tidak memberi poin overlap gratis. Label
   sumber dibedakan di sinyal/posisi/trade/funnel supaya sampel bisa
   dipecah: **universe berubah lagi sejak deploy ini dari
   trending_jupiter kembali ke trending_gecko+recent_jupiter, sinyal
   sebelum/sesudah tidak dicampur tanpa label sumber.** Ambang
   Degen/prescore/momentum/exit/PnL tidak berubah; reset tidak perlu,
   tapi expectancy gabungan harus dibaca per label.
3. **graduated** — GeckoTerminal new pools di PumpSwap (pool baru =
   token baru migrasi dari bonding curve).

Enrichment harga/MC/likuiditas/flow dari DexScreener (batch maks 30 mint),
dengan atribut pool GeckoTerminal atau token Jupiter recent sebagai
cadangan berlabel `enrichmentSource: geckoterminal` /
`jupiter_recent` saat DexScreener belum mengindeks pool segar.
`holderCount` Jupiter hanya label pembanding, gerbang holder tetap
proksi RugCheck.

Setiap siklus poll mencatat **ringkasan corong** di log (`[funnel]`) dan
Mini App: discovery per sumber, ter-enrich (termasuk berapa dari
cadangan GT/Jupiter), request/terlihat/fit/watchlist Jupiter recent, dievaluasi, lolos,
dibuka, dan alasan tolak
terbanyak. Penolakan massal tidak lagi diam.
Holder memakai proksi RugCheck `totalHolders` dari endpoint report penuh
yang **termasuk akun saldo nol — bukan holder aktif**, hanya diminta
untuk kandidat yang sudah dekat lolos, cache 30 menit (gagal 2 menit).
Endpoint `report/summary` tidak membawa `totalHolders`, jadi tidak
dipakai. Kandidat dekat lolos yang holder-nya gagal terukur ditolak
dengan label jujur, bukan diloloskan; kandidat yang gugur gerbang lain
tidak dihitung `holder_tidak_terukur` di corong.

## Ambang dan provenance

| Ambang | Nilai | Provenance |
|---|---|---|
| MC | $25K–$100K | Degen Kaiser.charon |
| Umur token | <= 1 jam | Degen |
| Likuiditas min | $6K | Degen |
| Holder min | 30 (proksi RugCheck) | angka Degen, sumber kita |
| Flow 1 jam | tidak negatif, net buyer ratio >= 0,2 | Degen |
| Prescore | >= 35 | ambang Degen, rumus kita |
| Skor momentum | >= 0,5 | ambang Degen, skor aturan kita (bukan ML) |
| Size / maks posisi | 0,05 SOL / 3 | Degen |
| TP / SL / trailing / hold maks | +50% / -20% / aktif +10% trail 8% / 30 menit | Degen |
| Fee claim min | 2 SOL | bawaan kode Kaiser.charon |
| Overlap | komponen skor terbesar | desain Charon |
| Biaya model | 2% round-trip | buatan kita (Degen memakai quote Jupiter) |
| Modal paper / batas rugi harian / cooldown | 0,5 SOL / 0,15 SOL / 30 menit | buatan kita |
| Jendela overlap | 30 menit | buatan kita |

Skor momentum 0–1 dihitung dari komponen tercatat: overlap sumber
(1 sumber 0,15, 2 sumber 0,30, 3 sumber 0,35 — rumus buatan kita;
poin 1 sumber dinaikkan dari 0,05 pada 15 Des 2026 atas perintah user
karena skor maks sumber tunggal sebelumnya cuma 0,55 melawan ambang
0,5, praktis mustahil; definisi skor berubah sejak deploy perubahan
ini dan sampel sebelum/sesudah tidak dicampur), besar fee claim (0,15),
momentum 5 menit sehat bukan spike (0,15), momentum 1 jam (0,10),
tekanan beli (0,15), volume vs likuiditas (0,10). Kandidat sumber
tunggal maks 0,65 dan tetap butuh komponen lain yang sehat. Setiap
sinyal yang relevan dicatat di `data/overlap.jsonl` beserta
komponennya supaya bisa diaudit.

Catatan jujur: sampel paper bot ini adalah **Degen versi sumber kita**,
bukan Charon Sniper+LLM dan bukan Kaiser.charon yang jalan di VPS.
Hasilnya tidak boleh dicampur dengan sampel Charon.

## Kesiapan live

Mini App menampilkan indikator **BELUM SIAP LIVE** atau **KANDIDAT SIAP
DIPERTIMBANGKAN** beserta status tiap kriteria. Kriteria ini buatan
kita, bukan janji profit:

- sampel >= 100 trade tertutup
- expectancy positif sesudah biaya model
- expectancy tetap positif tanpa 3 trade terbaik
- trade tersebar di >= 3 dari 4 sesi WIB
- rentang sampel >= 3 hari

Label kandidat hanya berarti sampel layak dipertimbangkan user;
keputusan dan eksekusi live selalu di luar bot paper ini.

## Mini App

Port **8793**, read-only + reset data (ketik `RESET`). Badge PAPER,
saldo/PnL, WR, expectancy, kesiapan live per kriteria, posisi terbuka,
sub menu Orders (open/closed/sinyal), keterangan ringkas siap salin,
jam WIB detik berjalan, refresh 3 detik.

Risiko: terbuka di IP publik tanpa login. Siapa pun yang tahu alamat
bisa melihat posisi/PnL dan mereset data paper. Hanya simulasi yang
hilang; tidak ada uang dan tidak ada tombol live/setting.

## Jalan

```bash
npm test          # unit test + demo
npm run smoke     # cek sumber publik + stream fee 12 detik
npm start         # bot + Mini App
```

Tanpa dependensi npm. Node >= 20 (WebSocket dan fetch bawaan).

State di `data/state.json` (atomik), jurnal sinyal/order di
`data/overlap.jsonl`. Harga posisi dicek tiap 30 detik via DexScreener;
harga basi tidak dipakai untuk exit buta.

## Integritas harga posisi (perbaikan 15 Des 2026)

Kasus G20: exit TP tercatat MC $65.541 → $7.844.657 (+11.929%, PnL
5,9646 SOL) padahal TP +50%. Akar masalah: posisi tidak menyimpan
identitas pair, tiap poll memilih ulang pair berlikuiditas terbesar
token sama, dan PnL memakai harga observasi apa adanya tanpa batas
aturan dan tanpa sanity lonjakan.

Perbaikannya, tanpa mengubah ambang strategi:

- Posisi menyimpan `pairAddress`/`dexId`/`quoteMint` entry; poll posisi
  memprioritaskan pair yang sama. Pair DexScreener wajib baseToken
  persis mint posisi dan berquote dikenal (SOL/USDC/USDT), kecuali
  persis pair entry.
- Lonjakan harga >3x (atau jatuh <1/3) terhadap harga sah terakhir
  dalam satu poll 30 detik ditahan sebagai tersangka dan tidak
  menyentuh peak/PnL; kenaikan baru diterima bila poll berikutnya
  mengonfirmasi level serupa, sedangkan kejatuhan tersangka dua
  poll berurutan diterima walau terus jatuh (rug tidak boleh
  menghindar dari SL). MC yang menyiratkan supply jauh beda
  dari entry (FDV vs MC/pair lain) ditandai tersangka dan tidak
  dipakai; exit MC diturunkan dari entry MC.
- Fill exit konservatif terhadap latensi poll: TP tepat +50% (sisi
  untung tidak menggelembung), tetapi SL/trailing mengikuti harga
  observasi pertama yang melewati levelnya — gap ke -60% tercatat
  -60%, bukan -20% persis, karena tidak ada order stop di DEX.
  Harga entry di-refresh dari pair yang sama dan dievaluasi ulang
  tepat sebelum posisi dibuka; harga awal siklus yang basi tidak
  dipakai membuka posisi.
- Trade lama yang hasilnya di luar aturan exit (net > +48% sesudah
  biaya model, mis. G20 +11.929%) ditandai **KORUP** saat state
  dimuat, dikeluarkan dari saldo, expectancy, dan indikator
  kesiapan live, tetap terlihat berlabel di Orders. Kerugian gap
  sampai -100% adalah sah, bukan korup. Sampel tercemar tidak
  perlu reset manual; posisi terbuka yang sah lanjut, dan lewat
  hold maks + 5 menit tanpa harga sah posisi ditutup konservatif
  di level SL berlabel stale, bukan di harga sah terakhir.


## Validasi quote Jupiter (label pembanding fill)

Bila `JUPITER_API_KEY` terisi di `.env` VPS (ditulis user sendiri,
tidak pernah masuk repo/chat/log), setiap posisi paper yang dibuka dan
ditutup ditempeli label quote Jupiter: GET Swap API v2 `/order` **tanpa
taker** (quote saja, `transaction=null`) untuk size yang sama, lalu
selisih harga implisit quote vs harga observasi paper dicatat di
jurnal, Orders, dan keterangan ringkas Mini App (rata-rata selisih
entry/exit, biaya quote, jumlah gagal).

Ini **bukan jalur live/swap**: tidak ada execute, signing, wallet,
atau private key, dan labelnya tidak mengubah strategi, ambang, harga
entry/exit paper, PnL, expectancy, atau indikator kesiapan live.
Tujuannya jujur mengukur apakah harga observasi DexScreener/
GeckoTerminal yang dipakai paper realistis terhadap harga yang
benar-benar bisa dieksekusi, termasuk price impact dan fee quote
(token <24 jam kena fee platform Jupiter lebih tinggi). Kegagalan
quote (termasuk 401/429, lalu cooldown 10 menit) dicatat dan tidak
memblokir posisi paper. Key kosong = fitur mati total; quote keyless
Jupiter sengaja tidak dipakai supaya perilaku tanpa key tidak berubah.

Pasang di VPS:

```bash
cd ~/ov
printf 'JUPITER_API_KEY=' > .env
# tempel key sesudah tanda = di editor/terminal VPS sendiri, simpan,
# jangan tampilkan ke chat/screenshot
chmod 600 .env
pm2 restart overlap
pm2 logs overlap --lines 50 --nostream
```

Log startup harus memuat `[jupiter] validasi quote AKTIF`. Sampel
paper tidak perlu reset: label hanya menempel pada posisi/trade
berikutnya, definisi strategi dan PnL tidak berubah.

Harga implisit diturunkan dari amount quote (token/SOL) × harga SOL,
bukan dari `inUsdValue`/`outUsdValue` Jupiter — valuasi USD token
baru/illiquid di sisi Jupiter bisa sampah (kasus Ninof 2026-12-15:
exit terbaca −99,97% padahal TP sah). Jumlah token exit memakai raw
amount persis dari quote entry. Selisih di luar −95% s.d. +1900%
[buatan kita] ditandai tidak sah: tidak ditampilkan sebagai angka
selisih dan tidak masuk agregat, termasuk label lama sebelum sanity
ini ada, jadi agregat lama bersih tanpa reset data. Entry +11,50%
seperti Ninof tetap sah — harga observasi yang basi memang bisa
berjarak sejauh itu dari quote.

## Label shadow (dicatat saja, bukan gerbang)

Setiap sinyal tercatat, posisi, dan trade tertutup ditempeli label
shadow untuk dianalisis sesudah sampel terkumpul. Label **tidak**
mengubah strategi, ambang, entry/exit, PnL, expectancy utama, atau
indikator kesiapan live; tidak ada gerbang yang membacanya.

Yang dicatat per sinyal/posisi/trade:

- jumlah dan jenis sumber (tunggal vs overlap), fee claim ada/tidak
  beserta besarnya;
- momentum 5 menit dan 1 jam, skor momentum dan band-nya
  (rendah < 0,65, tinggi >= 0,65 — ambang pengelompokan buatan kita);
- umur token, MC, likuiditas, holder proksi saat entry;
- **jarak dari high 60 menit**: harga entry vs high candle 1 menit
  60 menit terakhir pool entry (GeckoTerminal OHLCV, USD). Bukan ATH
  dan bukan high 24 jam. Bila OHLCV tidak terbaca, jarak ditandai
  `tidak_terukur`, tidak ditebak dari perubahan harga 5m/1j. Band
  dekat = jarak > -20%, jauh = <= -20% (pengelompokan buatan kita);
- **keamanan RugCheck** dari report penuh yang sama dengan holder
  proksi: top holder % mentah dan versi ex-known (akun pool/bonding
  curve yang dikenal RugCheck dikecualikan; tanpa `knownAccounts`
  versi ex-known tidak terukur), top10 %, dev % (`creatorBalance`
  vs supply report yang sama), score dan score ternormalisasi,
  daftar risks, status rugged, mint/freeze authority aktif atau
  tidak, `lpLockedPct` bila ada. Bundler/insider persen **tidak**
  dicatat karena report gratis tidak memberikannya sebagai angka
  terpercaya; field kosong ditandai tidak terukur, bukan 0.

Keamanan RugCheck diminta untuk sinyal yang tercatat (lolos atau
overlap >= 2 sumber), cache 30 menit. High OHLCV sejak perbaikan 429
tahap 2 hanya untuk kandidat lolos, cache sukses 10 menit (gagal
5 menit). Kegagalan keduanya tidak memblokir posisi paper.

### Anggaran request GeckoTerminal (429 tahap 2)

Limit GeckoTerminal dihitung per IP, dan VPS yang sama menjalankan
bot lain, jadi anggaran ov dibuat jauh di bawah limit publik dan
tahan tabrakan: **total maks 3 request GT/menit** (sebelumnya 8).

- trending_gecko 1 request/menit sebagai sumber utama (kategori
  Jupiter terlalu mapan untuk filter umur/MC Degen); **graduated
  1 request/3 menit**, tidak tiap siklus (pertama 60 detik sesudah
  start). Jupiter recent+search maks 4 request/menit dari limit
  free-nya sendiri, tidak menyentuh anggaran GT.
- OHLCV label jarak high **hanya kandidat lolos**, maks 1/menit,
  cache sukses 10 menit. Sinyal tidak lolos jaraknya `tidak_terukur`.
- Antar request GT ada jarak 5–10 detik (jitter) supaya tidak
  serempak dengan bot lain di IP yang sama.
- Sesudah 429 GT mana pun, **semua** request GT berhenti dengan
  backoff eksponensial 2, 4, 8, ... maks 30 menit (`Retry-After`
  server jadi lantai). Sumber lain tidak ditembak pada siklus yang
  sama; percobaan pertama sesudah cooldown hanya satu request.
  Selama backoff kandidat hanya dari fee claim on-chain dengan
  enrichment DexScreener segar.
- Cache discovery (recent_jupiter fit/trending_gecko s.d. 3 menit,
  graduated s.d. 6 menit)
  hanya label sumber untuk overlap kandidat segar/fee claim. Mint
  yang hanya ada di cache tidak dievaluasi dan enrichment GT basi
  tidak pernah dipakai membuka posisi.

Trade-off latensi jujur: graduated bisa telat s.d. 3 menit (ditambah
backoff bila kena 429), entry kandidat lolos bisa telat 5–10 detik
karena jitter label OHLCV, dan cakupan label jarak high menyempit ke
kandidat lolos saja. Tidak ada jaminan nol 429 selama bot lain di IP
yang sama menembak GeckoTerminal, tapi ov sekarang menyumbang maks
3 request/menit dan langsung mundur eksponensial saat kena limit.
Request GT per siklus (discovery, OHLCV, cache, dilewati
anggaran/kadens/backoff, cache-saja, kena 429, sisa backoff) tampil
di log `[funnel]` dan Mini App. Ambang strategi, PnL, dan kesiapan
live tidak berubah; sampel paper tidak perlu reset.

Mini App menampilkan ringkasan shadow di dashboard dan keterangan
ringkas: hasil trade tertutup **sah** dipecah per sumber tunggal vs
overlap, fee claim ada/tidak, jarak high dekat vs jauh, dan momentum
rendah vs tinggi, masing-masing dengan n, expectancy, dan WR. Trade
korup tidak dihitung; trade lama sebelum label ada dihitung terpisah
sebagai belum berlabel. Kelompok dengan n < 30 diberi peringatan
sampel kecil — angka shadow bukan bukti dan tidak boleh dijadikan
gerbang sebelum kelompoknya cukup besar dan polanya konsisten.

Sampel paper tidak perlu reset: definisi strategi dan PnL tidak
berubah, label hanya menempel pada sinyal/posisi/trade berikutnya.

## Audit menyeluruh 2026-12-15

Bug yang ditemukan dan diperbaiki (ambang strategi tidak diubah,
sampel tidak perlu reset):

- Siklus poll kandidat/posisi bisa tumpang tindih bila satu siklus
  lebih lama dari intervalnya: posisi mint sama bisa dobel, maks
  posisi bisa dilewati, posisi bisa tertutup dua kali (PnL dobel).
  Sekarang semua siklus terserialisasi (`src/scheduler.js`), open/close
  idempoten di mesin paper, dan reset Mini App tidak bisa dibatalkan
  siklus basi (generasi state).
- Harga SOL Jupiter ter-cache selamanya sehingga selisih label quote
  melenceng sejauh gerak SOL sejak bot start. Sekarang harga segar
  tiap 60 detik; raw amount exit tidak lewat Number (presisi >2^53).
- Satu endpoint discovery/enrichment gagal (429/down) membuang seluruh
  siklus dan posisi bisa menggantung tanpa exit stale. Sekarang
  kegagalan sebagian ditoleransi dan terlihat di log/feed.
- Saldo dihitung ulang dari 500 trade terakhir saat restart (PnL lama
  hilang sesudah sampel >500), peak liar dijepit ke TP sehingga
  trailing bisa mencatat fill palsu, duplikat trade/posisi warisan
  tidak dibersihkan, state rusak dihapus diam-diam. Semuanya
  diperbaiki di `sanitizeState`/`normalizeState`; salinan state rusak
  disimpan sebagai `state.json.corrupt-*`.
- Stream fee claim bisa mati diam-diam (koneksi half-open/subscription
  ditolak). Sekarang ada watchdog sunyi 3 menit dan error subscription
  memicu reconnect.
- Mini App: simbol token jahat bisa XSS lewat innerHTML, body reset
  tanpa batas, dan tabrakan port mematikan seluruh bot. Ketiganya
  ditutup; error Mini App tidak mematikan bot paper.
- Kecil: data pc hilang tidak lagi dapat poin momentum gratis,
  enrichment tidak mencampur field pool lain, komentar sebaris di
  `.env` tidak merusak key, jurnal dirotasi 10MB, cache dibatasi,
  label quote tidak sah tidak dobel dihitung gagal.

## Deploy VPS (sesudah repo GitHub dibuat user)

```bash
cd ~ && git clone https://github.com/aquavin47-cell/ov.git
cd ~/ov && npm test
pm2 start src/index.js --name overlap
pm2 logs overlap --lines 50
```

Mini App: `http://43.134.26.157:8793/`
