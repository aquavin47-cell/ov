# Alert Narasi

Bot alert narasi token Solana, menggantikan volmoderat atas perintah
user 22 Des 2026 (state `narasi-alert-2`, sampel alert bersih dari nol,
sampel definisi alert-1 berhenti saat alert masih 0). **ALERT SAJA**: tanpa entry, posisi,
live, wallet, signing, atau swap. Bukan rekomendasi beli.
Semua angka di `config.json`.

## Aturan

- Narasi **[User]**: hanya 4 jenis — berita, tweet viral, tech
  benar-benar berguna, hewan viral. Di luar itu skip.
- Klasifikasi dari metadata GMGN (nama/deskripsi/link sosial).
  Nama token saja tidak cukup: wajib link bukti yang cocok
  (tweet `/status/`, hewan + sosial, tech + github/website,
  berita + website). Tanpa bukti = `narasi_unknown` = skip.
- Bot **tidak bisa membuktikan viral/kegunaan**; setiap alert
  berlabel "belum terverifikasi". Verifikasi sumber tetap manual.
- Volume masih hidup **[Kita]**: vol5m ≥$500, swaps5m ≥10,
  vol1h ≥$5.000, swaps1h ≥60, buy dan sell volume 5m dua-duanya >0.
- Band **[Kita]**: umur 2 menit–72 jam, MC $5K–$2M,
  likuiditas ≥$5K, holder ≥50.
- Sampah **[Kita]**: dev ≤5%, bundler ≤20%, top10 ≤35%,
  sniper ≤20% dan insider ≤5% bila terukur, honeypot/can_not_sell/
  blacklist tolak, mint+freeze renounced. Field kritis tidak
  terukur = skip tercatat, bukan dianggap bersih.
- Skor **[Kita]** 100 = narasi 30 + trending 25 + sampah 25 +
  likuiditas 20; alert bila skor ≥70, cooldown 6 jam/mint.
- Filter sampah **Jupiter Tokens API v2 resmi**
  (`GET api.jup.ag/tokens/v2/search?query=`, maks 100 mint/request,
  1 request batch/siklus): organicScore ≥25 **[Kita]**,
  `audit.isSus` tolak, mint/freeze authority aktif tolak,
  `topHoldersPercentage` >40% tolak, `devBalancePercentage` >5%
  tolak, likuiditas Jupiter <$3.000 tolak, tidak terindeks Jupiter
  skip. Organic volume share + organic buyers 1h **[User
  22 Des 2026]** hanya label di alert, tidak menolak;
  organicScore tetap gerbang. `isVerified=false` bukan tolak
  (token baru normal belum verified), hanya label. Field audit kondisional yang absen =
  tidak terukur, bukan bersih. Request Jupiter gagal/429 = siklus
  tanpa alert, filter tidak dibuka diam-diam. Rate resmi: keyless
  0,5 req/detik, free key 1 req/detik (`x-api-key`, per organisasi).

## Cara kerja

- Discovery tiap 5 menit: GMGN trenches (new/near/completed,
  limit 60/section) + rank 1h/6h volume (limit 100/query),
  dedupe per mint, prefilter umur/MC kasar, prioritas shortlist
  volume absolut **[User 22 Des 2026]**, bukan rasio volume/MC.
- Info+security maks 12 kandidat/siklus, rotasi identitas supaya
  ekor shortlist tidak kelaparan; cache 30 menit/mint.
- Denominator funnel lengkap di Mini App/keterangan: discovery
  terlihat, unik, shortlist, info dicek/gagal/cache/cooldown,
  dievaluasi, gerbang lolos, alert, tertahan cooldown, terlewat cap,
  alasan tolak terbanyak.
- Mini App port **8795**: badge ALERT SAJA + TANPA ENTRY, daftar
  alert, denominator, keterangan siap salin (fallback HTTP),
  reset ketik RESET. Read-only, tanpa tombol live/entry.

Kuota GMGN: maks 3 discovery + 24 info/security = **27 request/
siklus 5 menit**, pacing 2,0 detik = 54 detik pacing, burst maks
30/menit, maks 324/jam (rata-rata 5,4/menit). 429 non-banned
ber-reset resmi pendek (≤6 detik) ditunggu sampai reset lalu retry
sekali. `RATE_LIMIT_BANNED` tidak pernah di-retry: reset resmi
dihormati persis, tanpa reset resmi cooldown minimum 10 menit
**[Kita]**, cooldown persisten di state supaya restart/reset tidak
request di tengah ban. Selama cooldown nol request.

## Deploy VPS

Repo `aquavin47-cell/ov`, folder VPS tetap `~/obicle-paper`:

```
pm2 stop volmoderat
```
```
cd ~/obicle-paper && git pull
```
```
cd ~/obicle-paper && npm test
```
```
cd ~/obicle-paper && pm2 start src/index.js --name narasi
```
```
pm2 logs narasi --lines 30 --nostream
```
```
pm2 save
```

`.env` lama berisi `GMGN_API_KEY`; `JUPITER_API_KEY` opsional
(tanpa key jalan keyless, key lama di .env otomatis dipakai). Sampel alert mulai bersih dari nol (state baru
`narasi-alert-2`); state definisi lama dibuang otomatis,
hanya cooldown GMGN dipertahankan. Scorecard bacaan tetap.
