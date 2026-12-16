# Overlap Paper

Bot paper ala Charon strategi Degen, tapi sumber sinyal sendiri dan
transparan. **PAPER dipaksa di kode**: tidak ada wallet Solana, mode
live, atau jalur eksekusi nyata di repo ini. Satu-satunya private key
yang dibaca adalah kunci signing Ed25519 GMGN (API read-only) dari file
di VPS — bukan kunci wallet, tidak bisa menandatangani swap. Tidak ada
tombol live di Mini App.

## Play

Token muda yang kena beberapa sumber sekaligus (overlap), disaring,
diberi skor momentum aturan terukur, lalu posisi paper dibuka dengan
exit mekanis.

Sumber sinyal sendiri. Key Jupiter yang sudah ada di `.env` VPS
dipakai untuk sumber tambahan recent + fill quote entry/exit; tanpa
key itu tidak ada fill jujur dan posisi tidak dibuka:

1. **fee_claim** — event distribusi fee pump.fun dibaca on-chain lewat
   `logsSubscribe` program pump + PumpSwap di RPC publik
   (`wss://api.mainnet-beta.solana.com`, terverifikasi hidup; PublicNode
   diam untuk logsSubscribe). Hanya baris `Program data` berdiskriminator
   fee yang diparse. Matikan dengan `FEE_CLAIM_ENABLED=false` bila
   bandwidth VPS jadi masalah; bot tetap jalan dari sumber polling.
2. **trenches_gmgn** — GMGN trenches kategori `completed` (token sudah
   migrasi/open market), sumber utama universe muda **bila**
   `GMGN_API_KEY` ada di `.env` VPS **dan** file private key Ed25519
   tersedia di `GMGN_PRIVATE_KEY_PATH` (bawaan `~/gmgn_private.pem`,
   chmod 600, dipasang user sendiri, tidak pernah lewat chat/repo/log).
   Menggantikan trending_gecko; Gecko tetap graduated + label high
   cadangan. GMGN gagal/backoff **tidak** fallback diam-diam ke
   trending_gecko supaya universe tidak tercampur tanpa label — bolong
   satu siklus lebih jujur. Tanpa key/file, perilaku lama persis:
   **trending_gecko** — GeckoTerminal trending pools 5 menit, sumber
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
   dipecah. Filter server trenches disamakan dengan filter Degen
   lokal atas perintah user 2026-12-15 (universe berlabel
   `trenches_gmgn_filter_degen`): `min_marketcap=25000`,
   `max_marketcap=100000`, `min_liquidity=6000`,
   `min_holder_count=30`, `max_created=60m`. Yang tidak bisa
   dipetakan sama persis tetap disaring lokal: flow 1 jam (pcH1 tidak
   negatif + net buyer ratio 1 jam >= 0,2; GMGN hanya net buy
   24 jam), harga > 0, prescore, momentum. Definisi holder/umur
   server juga beda (holder_count GMGN vs proksi RugCheck termasuk
   saldo nol; created_timestamp token vs pair tertua) — gerbang
   lokal tetap jalan penuh, tidak dilonggarkan. **Universe berubah
   saat trenches_gmgn aktif dan lagi saat filter server ini aktif:
   reset sampel Mini App wajib sesudah deploy, expectancy
   sebelum/sesudah tidak dicampur.**
   Ambang Degen/prescore/momentum/exit/fill quote tidak berubah.
3. **graduated** — GeckoTerminal new pools di PumpSwap (pool baru =
   token baru migrasi dari bonding curve).

Enrichment harga/MC/likuiditas/flow dari DexScreener (batch maks 30 mint),
dengan atribut pool GeckoTerminal, token Jupiter recent, atau baris
trenches GMGN sebagai cadangan berlabel `enrichmentSource:
geckoterminal` / `jupiter_recent` / `gmgn_trenches` saat DexScreener
belum mengindeks pool segar.
`holderCount` Jupiter hanya label pembanding, gerbang holder tetap
proksi RugCheck.

Setiap siklus poll mencatat **ringkasan corong** di log (`[funnel]`) dan
Mini App: discovery per sumber, ter-enrich (termasuk berapa dari
cadangan), request/terlihat/masuk/label GMGN trenches,
request/terlihat/fit/watchlist Jupiter recent, dievaluasi, lolos,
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
| Skor momentum | >= 0,65 | buatan kita 16 Des 2026 atas perintah user (dulu ambang Degen 0,5): observasi 100 trade kelompok tinggi >=0,65 n=11 expectancy +17,35% WR 82%, rendah n=89 -15,62%; skor aturan kita (bukan ML) |
| Size / maks posisi | 0,05 SOL / 3 | Degen |
| TP / SL / trailing / hold maks | +50% / -20% / aktif +10% trail 8% / 30 menit | Degen |
| Fee claim min | 2 SOL | bawaan kode Kaiser.charon |
| Overlap | komponen skor terbesar | desain Charon |
| Biaya sisa quote | 1% round-trip | buatan kita: fee jaringan/priority + deviasi eksekusi; fee pool/impact/router sudah di amount quote, biaya model lama 2% tidak dikurangkan lagi |
| Modal paper / cooldown | 5 SOL / 30 menit | buatan kita; modal dinaikkan dari 0,5 SOL 16 Des 2026 atas perintah user, state lama menerima top-up satu kali +4,5 SOL tercatat (bukan PnL) tanpa reset |
| Batas rugi harian | tidak ada | dihapus 16 Des 2026 atas perintah user sesudah trade berhenti di PnL hari itu -0,1657 SOL; populasi trade berubah, sampel sebelum/sesudah penghapusan tidak dicampur tanpa label |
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

Sejak 16 Des 2026 gerbang momentum **>= 0,65** (kelompok tinggi
shadow saja) atas perintah user sesudah observasi 100 trade
(tinggi n=11 expectancy +17,35% WR 82%, rendah n=89 -15,62%).
Konsekuensi struktural yang disadari: skor maks sumber tunggal
tanpa fee claim tepat 0,65, jadi sumber tunggal hanya lolos bila
semua komponen sempurna; kandidat overlap/fee claim jauh lebih
mudah mencapai 0,65. Frekuensi trade turun drastis — dari sampel
100 trade itu hanya 11 yang akan lolos gerbang baru. Filter lain,
sumber, exit, dan size tidak berubah. Populasi trade berubah:
**reset sampel wajib** sesudah deploy, sampel gerbang 0,5 tidak
dicampur. Kelompok shadow momentum sesudah ini praktis semuanya
"tinggi" menurut definisi lama.

Catatan jujur: sampel paper bot ini adalah **Degen versi sumber kita**,
bukan Charon Sniper+LLM dan bukan Kaiser.charon yang jalan di VPS.
Hasilnya tidak boleh dicampur dengan sampel Charon.

## Kesiapan live

Mini App menampilkan indikator **BELUM SIAP LIVE** atau **KANDIDAT SIAP
DIPERTIMBANGKAN** beserta status tiap kriteria. Kriteria ini buatan
kita, bukan janji profit:

- sampel >= 100 trade tertutup
- expectancy positif sesudah biaya sisa quote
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
`data/overlap.jsonl`. Harga observasi posisi dicek tiap 10 detik via
DexScreener sebagai pemicu exit; fill-nya quote Jupiter.

## Modal paper 5 SOL dan top-up satu kali (16 Des 2026)

Atas perintah user ("tambah saldo paper biar jalan terus") saat saldo
tersisa 0,1164 SOL (PnL -0,3836 SOL, 69 trade tertutup, 2 terbuka),
modal paper dinaikkan **0,5 -> 5 SOL** supaya gerbang saldo
(`saldo - eksposur < size 0,05 SOL`) tidak menghentikan sampel.
Size 0,05 SOL, maks 3 posisi, filter, dan exit tidak berubah.

State lama yang sudah berjalan menerima **top-up satu kali +4,5 SOL**
saat bot start sesudah deploy: saldo bertambah (mis. 0,1164 ->
4,6164 SOL), tercatat di state (`paperTopUps`, id
`2026-12-16-modal-paper-5sol`), jurnal (`paper_top_up`), log
startup, dan keterangan Mini App terpisah dari PnL. Idempoten:
restart berikutnya tidak menambah lagi. Top-up **bukan PnL dan
bukan trade**: `realizedPnlSol`, trade tertutup/terbuka, dan
expectancy tidak disentuh, jadi **reset sampel tidak perlu** dan
sampel yang berjalan lanjut. State baru/reset langsung mulai
5 SOL. Catatan populasi: sesudah top-up gerbang saldo praktis
tidak lagi mengikat, jadi trade sesudahnya tidak disaring saldo
seperti ujung sampel modal 0,5 SOL.

## Poll posisi dan basis pemicu exit (perbaikan 16 Des 2026)

Inspeksi sampel 69 trade (expectancy -11,12%, exit quote rata-rata
-19,61% vs pemicu) menemukan dua cacat operasional, diperbaiki tanpa
mengubah filter Degen, sumber, momentum, size, atau ambang
TP/SL/trailing:

- Poll posisi sekarang jalur terserialisasi **sendiri** tiap 10 detik,
  tidak antre di belakang siklus kandidat 60 detik yang berjalan
  sekuensial per mint. Sebelumnya exit bisa telat satu siklus
  kandidat penuh di atas interval 30 detiknya. Sesama kandidat dan
  sesama posisi tetap tidak tumpang tindih; open/close idempoten dan
  cek maks 3 posisi/mint sama sinkron di mesin paper menjaga dua
  jalur yang berjalan bersamaan. Posisi dalam satu poll diproses
  paralel (maks 3). Anggaran: maks 1 request batch DexScreener per
  10 detik (6/menit) dan hanya bila ada posisi terbuka; quote exit
  Jupiter hanya saat pemicu menyala atau `exitPending` retry.
- Persen pemicu TP/SL/trailing dihitung dari **harga fill entry
  quote**, bukan harga observasi entry. Entry quote rata-rata
  +2,52% lebih mahal dari observasi, jadi basis observasi membuat
  TP efektif lebih jauh dan SL efektif lebih dalam dari ambang yang
  sama. Basisnya harga native SOL pair entry vs SOL/token fill
  (murni SOL/SOL), jatuh ke harga implisit quote USD, lalu observasi
  untuk posisi lama tanpa quote.

Populasi exit berubah sejak deploy ini: sampel sebelum/sesudah
dibaca terpisah, tidak dicampur tanpa label. Reset tidak wajib
secara teknis, tetapi angka expectancy gabungan sesudah deploy
bukan satu definisi exit.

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
  dalam satu poll posisi ditahan sebagai tersangka dan tidak
  menyentuh peak/PnL; kenaikan baru diterima bila poll berikutnya
  mengonfirmasi level serupa, sedangkan kejatuhan tersangka dua
  poll berurutan diterima walau terus jatuh (rug tidak boleh
  menghindar dari SL). MC yang menyiratkan supply jauh beda
  dari entry (FDV vs MC/pair lain) ditandai tersangka dan tidak
  dipakai; exit MC diturunkan dari entry MC.
- Harga observasi hanya pemicu TP/SL/trailing/time-stop. Fill exit
  adalah proceeds quote Jupiter menjual token amount entry persis,
  jadi gap/rug tercatat sebesar SOL yang benar-benar bisa keluar,
  bukan level aturan dan bukan harga observasi. Harga entry
  di-refresh dari pair yang sama dan dievaluasi ulang tepat sebelum
  quote entry diambil; harga awal siklus yang basi tidak dipakai.
- Trade lama yang hasilnya di luar aturan exit lama (net > +48%,
  mis. G20 +11.929%) ditandai **KORUP** saat state dimuat. Trade
  fill quote divalidasi aritmetika proceeds-nya, bukan dibatasi
  level TP observasi. **Reset sampel wajib sesudah deploy definisi
  fill quote ini**: sampel lama definisi harga observasi tidak boleh
  dicampur, dan posisi terbuka lama tanpa token amount quote tidak
  bisa ditutup jujur.


## Fill quote Jupiter (entry/exit paper)

`JUPITER_API_KEY` di `.env` VPS (ditulis user sendiri, tidak pernah
masuk repo/chat/log) wajib untuk membuka posisi. Entry: GET Swap
API v2 `/order` **tanpa taker** (quote saja, `transaction=null`)
SOL -> mint sebesar size; posisi menyimpan token amount raw persis
dari quote itu. Exit: pemicu TP/SL/trailing/time-stop dari harga
observasi DexScreener pair entry, lalu quote mint -> SOL menjual
token amount yang sama persis. **PnL = proceeds SOL quote exit vs
size SOL entry, dikurangi biaya sisa 1%** [buatan kita] untuk fee
jaringan/priority dua transaksi, transaksi gagal, dan deviasi
eksekusi dari quote indikatif. Fee pool, price impact, dan fee
router sudah tercermin di amount quote, jadi biaya model lama 2%
tidak dikurangkan lagi (dobel).

Ini **bukan jalur live/swap**: tidak ada execute, signing, wallet,
atau private key. Quote tetap indikatif: swap sungguhan bisa gagal,
telat masuk blok, atau terisi lebih buruk dalam toleransi slippage.

Jalur aman quote gagal:

- Entry quote gagal/tidak sah/cooldown/tanpa key: posisi **tidak
  dibuka**, alasan `quote_entry_*` tercatat di sinyal/corong.
  Tidak ada fill harga observasi sebagai cadangan.
- Exit quote gagal/tidak sah: posisi **tetap terbuka** berlabel
  `exitPending`, di-retry tiap poll posisi 10 detik. Tidak ditutup
  dengan harga karangan.
- Exit quote tanpa rute (HTTP 400) berulang >= 3 kali dan sudah
  lewat hold maks + grace 5 menit: ditutup proceeds 0 berlabel
  terminal tanpa rute (token tidak bisa dijual; net -101% termasuk
  biaya sisa). Error sementara (429/401/jaringan) tidak pernah
  memicu penutupan nol ini.
- Exit proceeds nyaris nol (selisih <= -95% vs observasi) adalah
  rug sah dari amount quote dan tercatat sebagai kerugian, bukan
  ditolak sanity. Selisih liar lain (entry di luar -95% s.d.
  +1900%, exit jauh di atas observasi) ditolak sebagai fill tidak
  masuk akal [buatan kita].

Harga implisit diturunkan dari amount quote (token/SOL) × harga SOL
untuk sanity/label selisih, bukan dari `inUsdValue`/`outUsdValue`
Jupiter — valuasi USD token baru/illiquid bisa sampah (kasus Ninof
2026-12-15). PnL sendiri murni SOL/SOL dari amount, tidak melewati
harga USD/desimal.

Deploy definisi ini: `git pull`, restart, lalu **reset data dari
Mini App (ketik RESET) sebelum membaca sampel apa pun**. Sampel
sebelumnya (fill harga observasi + biaya model 2%) adalah definisi
berbeda dan tidak boleh dicampur dengan sampel fill quote.

## Integrasi GMGN (trenches + label keamanan shadow)

Auth mengikuti dokumentasi resmi GMGN OpenAPI. Rute baca normal
(`POST /v1/trenches`, `GET /v1/token/info`, `GET /v1/token/security`)
memakai header `X-APIKEY` + query `timestamp` (unix detik) +
`client_id` UUID unik; signature tidak diminta rute normal. Skema
`X-Signature` Ed25519 atas pesan
`{sub_path}:{sorted_query_string}:{request_body}:{timestamp}` adalah
untuk rute kritis/trade — bot ini tidak memakai rute kritis, tapi
signer-nya diimplementasikan dan diuji mock, dan aktivasi GMGN
mensyaratkan file private key terbukti pasangan Ed25519 sah (uji
tanda tangan lokal). Itu tidak membuktikan public key terdaftar di
GMGN adalah pasangan yang sama; itu hanya terbukti request pertama
berhasil. Key hanya dari env, private key hanya path file VPS;
keduanya tidak dilog, dijurnal, masuk Mini App, atau masuk repo
(`*.pem` di-gitignore).

Body trenches v2 hanya kategori `completed` dengan daftar platform
Solana bawaan server + filter server yang disamakan dengan Degen
lokal (`min_marketcap=25000`, `max_marketcap=100000`,
`min_liquidity=6000`, `min_holder_count=30`, `max_created=60m`),
**tanpa** filter tambahan di luar Degen (mis.
`min_smart_degen_count`). Flow 1 jam/prescore/momentum tidak punya
padanan server yang sama dan tetap disaring lokal; funnel mencatat
filter server yang dipakai dan universe
`trenches_gmgn_filter_degen`. Rate limit GMGN leaky bucket per plan (Free
5/5; trenches bobot 2, token info/security bobot 1): pemakaian kita
trenches 1 request/menit dan label token hanya sinyal tercatat
(cache 30 menit), jauh di bawah limit. 401/403/429 memicu backoff
eksponensial 2–30 menit menghormati `reset_at`/`X-RateLimit-Reset`;
selama cooldown nol request GMGN (request berulang saat ban
memperpanjang ban GMGN). Funnel mencatat request/terlihat/masuk/
label/dilewati/kena limit/sisa backoff GMGN per siklus.

Label keamanan GMGN per sinyal tercatat/posisi/trade: bundler %,
sniper count (+ top70 sniper hold %), insider % (rat trader) dan
suspected insider hold %, dev % + dev team hold % + status token
creator, top10 %, smart degen count, renowned count, holder count
GMGN, rug ratio, wash trading, renounced mint/freeze. Baris trenches
membawa labelnya langsung; sinyal tercatat dari sumber lain
(fee_claim/recent_jupiter/graduated) mengambil token info+security.
Field kosong = `tidak_terukur`, bukan 0. **Shadow saja, bukan
gerbang**: tidak ada filter yang membacanya. Ringkasan shadow memecah
hasil per trenches_gmgn ada/tidak, smart degen ada/tidak, dan bundler
rendah (<30%) vs tinggi (>=30%, pengelompokan buatan kita).

Deploy: pasang `GMGN_API_KEY` + `GMGN_PRIVATE_KEY_PATH` di `.env` VPS
dan file private key chmod 600 (user sendiri, tanpa chat), `git pull`,
restart, verifikasi log `[gmgn] trenches completed AKTIF` +
`filter server GMGN=Degen`, lalu
**reset data Mini App (ketik RESET)** — universe berubah ke
`trenches_gmgn_filter_degen`, sampel trenches tanpa filter server
tidak dicampur.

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
  tidak, `lpLockedPct` bila ada. Bundler/insider persen dari RugCheck
  tidak dicatat; angka itu sekarang datang dari label GMGN di atas
  bila GMGN aktif. Field kosong ditandai tidak terukur, bukan 0.

Keamanan RugCheck diminta untuk sinyal yang tercatat (lolos atau
overlap >= 2 sumber), cache 30 menit. High OHLCV sejak perbaikan 429
tahap 2 hanya untuk kandidat lolos, cache sukses 10 menit (gagal
5 menit). Kegagalan keduanya tidak memblokir posisi paper.

### Anggaran request GeckoTerminal (429 tahap 2)

Limit GeckoTerminal dihitung per IP, dan VPS yang sama menjalankan
bot lain, jadi anggaran ov dibuat jauh di bawah limit publik dan
tahan tabrakan: **total maks 3 request GT/menit** (sebelumnya 8).

- trending_gecko 1 request/menit sebagai sumber utama tanpa GMGN
  (bila GMGN aktif, trenches_gmgn menggantikannya dan request GT
  discovery tinggal graduated); **graduated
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
overlap, fee claim ada/tidak, jarak high dekat vs jauh, momentum
rendah vs tinggi, dan kelompok GMGN (trenches/smart degen/bundler),
masing-masing dengan n, expectancy, dan WR. Trade
korup tidak dihitung; trade lama sebelum label ada dihitung terpisah
sebagai belum berlabel. Kelompok dengan n < 30 diberi peringatan
sampel kecil — angka shadow bukan bukti dan tidak boleh dijadikan
gerbang sebelum kelompoknya cukup besar dan polanya konsisten.

Label shadow sendiri tidak mengubah definisi PnL; reset wajib pada
deploy fill quote di atas adalah karena definisi fill berubah,
bukan karena label shadow.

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
