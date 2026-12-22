# Early Signal Alpha Feed

Bot alert early token Solana gaya format Degen Hunter, mengganti
total bot narasi lama atas perintah user 22 Des 2026. State baru
`early-signal-1`, sampel bersih dari nol. **WATCH ONLY / ALERT
SAJA**: tanpa entry, posisi, live, wallet, signing, atau swap.
Bukan rekomendasi beli. Skor dan semua ambang **[Kita]**, bukan
skor proprietary atau label smart money Degen Hunter.

## Definisi baru

- Discovery tiap 2 menit: GMGN trenches (new/near/completed,
  limit 60/section) + rank 5m/1h volume (limit 100/query),
  dedupe per mint, prioritas shortlist volume absolut.
- Info+security maks 4 kandidat/siklus, rotasi identitas,
  cache 5 menit/mint.
- Early band **[Kita]**: umur 2 menit–24 jam, MC $5K–$500K,
  likuiditas ≥$5K, holder ≥30.
- Volume hidup **[Kita]**: vol5m ≥$250, swaps5m ≥5,
  vol1h ≥$2.500, swaps1h ≥30, buy dan sell volume 5m >0.
- Gerbang fatal: honeypot/can_not_sell/blacklist,
  mint/freeze belum renounced atau security tidak terukur,
  GMGN wash trading, Jupiter `isSus`, mint/freeze authority aktif.
- Sampah non-fatal (bundler/dev/top10/bot/sniper/insider/
  entrapment/fresh/dev serial/organic rendah/Jupiter tidak
  terindeks) tidak menolak sendiri: penalti skor safety +
  risk flag + thesis. Field absen = tidak terukur.
- Skor **[Kita]** 100 = momentum 30 + likuiditas 20 +
  holder/smart 20 + safety 30. Alert skor ≥45, cooldown
  6 jam/mint. Label: Watch 45–59, Moderate 60–74,
  High Conviction ≥75; semuanya tetap WATCH ONLY.
- Kartu Mini App: EARLY Signal, skor /100, MCap, Price
  (Jupiter `usdPrice`, fallback GMGN bila ada), Liquidity,
  Detected WIB, Token age, Smart wallets (hitungan
  `wallet_tags_stat` GMGN), Buy pressure (buy volume 5m),
  Scan volume 1h, Risk/Snipers/Insider/Bundled, Thesis, CA.
- Hasil alert diukur tanpa entry: MC Jupiter saat alert jadi
  basis bila terindeks, dicek tiap siklus 2 menit dalam batch
  Jupiter yang sama; TP +30% / SL −20% mana tersentuh dulu
  dalam 24 jam, kotor sebelum biaya. Tidak terindeks =
  hasil tidak terukur, bukan nol.
- Mini App port **8795**: Alpha Feed kartu EARLY Signal,
  denominator funnel, keterangan siap salin fallback HTTP,
  reset ketik RESET. Read-only, tanpa tombol live/entry.

Kuota GMGN: maks 3 discovery + 8 info/security = **11 request/
siklus 2 menit**, pacing 2,0 detik = 22 detik pacing, burst maks
30/menit, maks 330/jam (rata-rata 5,5/menit). Jupiter 1 request
batch/siklus = 30/jam. `RATE_LIMIT_BANNED` tidak pernah di-retry:
reset resmi dihormati, tanpa reset cooldown minimum 10 menit,
cooldown persisten, nol request selama cooldown.

## Deploy VPS

Repo `aquavin47-cell/ov`, folder VPS tetap `~/obicle-paper`,
proses pm2 tetap `narasi` sampai user mengganti nama:

```
pm2 stop narasi
```
```
cd ~/obicle-paper && git pull
```
```
cd ~/obicle-paper && npm test
```
```
pm2 restart narasi
```
```
pm2 logs narasi --lines 30 --nostream
```
```
curl -I http://127.0.0.1:8795/
```
```
pm2 save
```

`.env` lama berisi `GMGN_API_KEY`; `JUPITER_API_KEY` opsional.
Sampel mulai bersih dari nol (state `early-signal-1`); state bot
narasi lama dibuang otomatis, hanya cooldown GMGN dipertahankan.
