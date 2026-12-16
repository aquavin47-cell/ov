import { createServer } from 'node:http';
import { CONFIG } from './config.js';
import { stats, quoteStats } from './paper.js';
import { readiness } from './readiness.js';
import { shadowStats } from './shadow.js';

// Mini App read-only + reset data (ketik RESET). Tidak ada tombol live,
// tidak ada ubah setting. Terbuka di IP publik tanpa login: siapa pun yang
// tahu alamat bisa melihat posisi/PnL dan mereset data paper. Hanya
// simulasi yang hilang, bukan uang — tidak ada jalur live di bot ini.

export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
const fmt = (n, d = 4) => n == null ? '–' : Number(n).toFixed(d).replace('.', ',');
const pct = (n) => n == null ? '–' : `${n >= 0 ? '+' : ''}${fmt(n, 2)}%`;

// Ringkasan corong satu siklus poll: discovery per sumber, ter-enrich,
// dievaluasi, lolos, dibuka, dan alasan tolak terbanyak. Membuat penolakan
// massal terlihat, bukan diam seperti sebelumnya.
export function funnelText(f) {
  if (!f) return 'Corong siklus terakhir: belum ada poll';
  const by = Object.entries(f.bySource || {}).map(([k, v]) => `${k} ${v}`).join(', ') || '–';
  const top = Object.entries(f.rejectReasons || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, v]) => `${k}=${v}`).join(', ') || '–';
  const gt = f.gt
    ? ` · request GT siklus ini discovery ${f.gt.discovery} + OHLCV label ${f.gt.ohlcv} (cache ${f.gt.ohlcvCacheHits || 0}, dilewati anggaran ${f.gt.skippedBudget || 0}, kadens ${f.gt.skippedCadence || 0}, backoff ${f.gt.skippedBackoff || 0}, label non-lolos ${f.gt.skippedNonPriority || 0}, cache-saja ${f.gt.cachedOnly || 0}${f.gt.rateLimited ? `, kena 429 x${f.gt.rateLimited}` : ''}${f.gt.cooldownSec ? `, backoff GT sisa ${f.gt.cooldownSec}dtk` : ''})`
    : '';
  const sf = f.gmgn?.serverFilters;
  const gmgn = f.gmgn?.enabled
    ? ` · GMGN trenches request ${f.gmgn.requests || 0} terlihat ${f.gmgn.seen || 0} masuk ${f.gmgn.fit || 0} label token request ${f.gmgn.labelRequests || 0}${sf ? ` filter server=Degen MC $${sf.min_marketcap}-${sf.max_marketcap} liq>=$${sf.min_liquidity} holder>=${sf.min_holder_count} umur<=${sf.max_created}` : ''}${f.gmgn.skipped ? ` dilewati ${f.gmgn.skipped}` : ''}${f.gmgn.rateLimited ? ', kena limit' : ''}${f.gmgn.cooldownSec ? `, backoff GMGN sisa ${f.gmgn.cooldownSec}dtk` : ''}`
    : '';
  const jup = f.jupiter?.enabled
    ? ` · Jupiter recent request ${f.jupiter.requests || 0} terlihat ${f.jupiter.seen || 0} fit ${f.jupiter.fit || 0} watchlist ${f.jupiter.watchlist || 0} refresh ${f.jupiter.refreshed || 0}${f.jupiter.skipped ? ` dilewati ${f.jupiter.skipped}` : ''}${f.jupiter.rateLimited ? ', kena 429' : ''}${f.jupiter.cooldownSec ? `, backoff Jupiter sisa ${f.jupiter.cooldownSec}dtk` : ''}`
    : '';
  return `Corong siklus terakhir: discovery ${f.discovery} (${by})${f.universe ? ` universe ${f.universe}` : ''} · ter-enrich ${f.enriched} (cadangan GT/Jupiter ${f.enrichmentFallback || 0}) · dievaluasi ${f.evaluated} · lolos ${f.passed} · dibuka ${f.opened} · tolak terbanyak: ${top}${gmgn}${jup}${gt}`;
}

export function jupiterText(state) {
  const q = quoteStats(state);
  if (!CONFIG.jupiterQuoteEnabled && !q.checks) {
    return 'Fill quote Jupiter: mati (JUPITER_API_KEY kosong), posisi tidak dibuka tanpa quote entry';
  }
  if (!q.ok) {
    return `Fill quote Jupiter: aktif, ${q.checks} cek, ${q.failed} gagal, belum ada fill terukur`;
  }
  return `Fill quote Jupiter: ${q.ok} fill sah (entry ${q.entryChecks}, exit ${q.exitChecks}), ${q.failed} gagal${q.invalid ? `, ${q.invalid} tidak sah ditolak` : ''} · selisih quote vs observasi pemicu rata-rata ${pct(q.avgDiffPct)} (abs ${pct(q.avgAbsDiffPct)}) · entry ${pct(q.avgEntryDiffPct)} · exit ${pct(q.avgExitDiffPct)} · PnL dari proceeds quote`;
}

// Ringkasan label shadow: hasil trade tertutup sah dipecah per sumber,
// jarak dari high 60 menit, dan momentum. Label saja, bukan gerbang;
// kelompok kecil diberi peringatan supaya tidak dibaca sebagai bukti.
export function shadowText(state) {
  const sh = shadowStats(state);
  const g = (x) => `n=${x.n} exp ${pct(x.expectancyPct)} WR ${x.wr == null ? '–' : fmt(x.wr, 0) + '%'}`;
  const lines = [
    `Shadow (label saja, bukan gerbang): berlabel ${sh.labeled}/${sh.validClosed} trade sah${sh.unlabeled ? `, ${sh.unlabeled} trade lama belum berlabel` : ''}`,
    `Shadow sumber: tunggal ${g(sh.groups.source.tunggal)} · overlap ${g(sh.groups.source.overlap)} · fee claim ada ${g(sh.groups.feeClaim.ada)} / tidak ${g(sh.groups.feeClaim.tidak_ada)}`,
    `Shadow jarak high60m: dekat (>${sh.thresholds.distanceNearPct}%) ${g(sh.groups.distance.dekat)} · jauh ${g(sh.groups.distance.jauh)} · tidak terukur n=${sh.groups.distance.tidak_terukur.n}`,
    `Shadow momentum: rendah (<${String(sh.thresholds.momentumHigh).replace('.', ',')}) ${g(sh.groups.momentum.rendah)} · tinggi ${g(sh.groups.momentum.tinggi)}`,
    `Shadow GMGN: trenches ada ${g(sh.groups.trenchesGmgn.ada)} / tidak ${g(sh.groups.trenchesGmgn.tidak_ada)} · smart degen ada ${g(sh.groups.gmgnSmart.ada)} / tidak ${g(sh.groups.gmgnSmart.tidak_ada)} · bundler rendah (<${sh.thresholds.gmgnBundlerHighPct}%) ${g(sh.groups.gmgnBundler.rendah)} / tinggi ${g(sh.groups.gmgnBundler.tinggi)} · label GMGN tidak terukur n=${sh.groups.gmgnSmart.tidak_terukur.n}`,
  ];
  if (sh.smallSample) {
    lines.push(`Peringatan shadow: sampel kecil (${sh.smallGroups.join(', ')}; patokan n>=${sh.thresholds.smallSampleN}/kelompok) — jangan jadikan gerbang/keputusan dari angka ini.`);
  } else if (sh.labeled) {
    lines.push('Shadow: semua kelompok terisi n>=30, tetap label analisis, bukan bukti edge sendiri.');
  }
  return lines;
}

export function summaryText(state, ts = Date.now()) {
  const s = stats(state);
  const when = new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  // Modal dan top-up ditampilkan terpisah dari PnL supaya saldo yang
  // naik karena top-up tidak dibaca sebagai profit.
  const capital = Number.isFinite(state.paperCapitalSol) ? state.paperCapitalSol : CONFIG.paperBalanceSol;
  const appliedTopUps = (state.paperTopUps || []).filter(t => t.appliedAt);
  const topUpText = appliedTopUps.length
    ? ` · top-up paper ${appliedTopUps.map(t => `+${fmt(t.amountSol)} SOL`).join(', ')} tercatat, bukan PnL`
    : '';
  return [
    `Overlap PAPER — ${when} WIB`,
    `Saldo paper: ${fmt(state.balanceSol)} SOL · modal paper ${fmt(capital)} SOL${topUpText} · PnL total ${fmt(state.realizedPnlSol)} SOL · hari ini ${fmt(state.pnlTodaySol)} SOL (${state.tradesToday} trade)`,
    `Trade tertutup: ${s.closed} (menang ${s.wins} / kalah ${s.losses}) · WR ${s.wr == null ? '–' : fmt(s.wr, 1) + '%'}${s.corrupt ? ` · ${s.corrupt} trade KORUP dikarantina, tidak dihitung` : ''}`,
    `Expectancy: ${pct(s.expectancyPct)}/trade · ${s.expectancySol == null ? '–' : fmt(s.expectancySol) + ' SOL/trade'} · median ${pct(s.medianPct)}`,
    `Posisi terbuka: ${state.open.length} · sinyal hari ini: ${state.signalsToday}`,
    funnelText(state.feed?.lastFunnel),
    jupiterText(state),
    ...shadowText(state),
    `Kesiapan live: ${readiness(state).status} (kriteria buatan kita, bukan janji profit)`,
    `Catatan: paper fill quote Jupiter (entry token amount quote, exit proceeds quote; DexScreener hanya pemicu dari harga fill entry quote, poll posisi 10dtk jalur terpisah), net sesudah biaya sisa ${CONFIG.quoteResidualCostPct}% untuk jaringan/deviasi eksekusi (fee pool/impact sudah di quote), exit TP +${CONFIG.tpPct}%/SL ${CONFIG.slPct}%/trailing/hold maks ${CONFIG.maxHoldMin} menit, bukan uang sungguhan.`,
  ].join('\n');
}

export function publicState(state, ts = Date.now()) {
  const s = stats(state);
  return {
    mode: 'PAPER', updatedAt: ts,
    balanceSol: state.balanceSol, realizedPnlSol: state.realizedPnlSol,
    paperCapitalSol: state.paperCapitalSol ?? null, paperTopUps: state.paperTopUps || [],
    pnlTodaySol: state.pnlTodaySol, tradesToday: state.tradesToday,
    signalsToday: state.signalsToday, lastResetAt: state.lastResetAt,
    feed: state.feed, stats: s, readiness: readiness(state),
    jupiter: { enabled: CONFIG.jupiterQuoteEnabled, ...quoteStats(state) },
    shadow: shadowStats(state),
    open: state.open.map(p => ({
      ...p, ageSec: Math.round((ts - p.openedAt) / 1000),
      pctNow: (p.lastPriceUsd / p.entryPriceUsd - 1) * 100,
    })),
    closed: [...state.closed].slice(-100).reverse(),
    signals: [...state.signals].slice(-50).reverse(),
    summary: summaryText(state, ts),
  };
}

export const MINIAPP_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Overlap Paper</title>
<style>body{font-family:system-ui;background:#0b0f17;color:#e8edf5;margin:0;padding:16px}
.badge{background:#14532d;color:#bbf7d0;padding:2px 10px;border-radius:99px;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.card{background:#141b29;border-radius:14px;padding:14px}.card small{color:#93a4bd}
.card b{font-size:22px;display:block;margin-top:4px}
button{background:#1d2739;color:#e8edf5;border:0;border-radius:99px;padding:8px 18px}
button.on{background:#2563eb}pre{white-space:pre-wrap;background:#141b29;padding:14px;border-radius:14px}
.row{background:#141b29;border-radius:12px;padding:10px 14px;margin:8px 0;font-size:14px}
.pos{color:#4ade80}.neg{color:#f87171}input{background:#141b29;color:#fff;border:1px solid #334155;border-radius:8px;padding:8px}</style>
</head><body>
<h2 style="display:inline">Overlap</h2> <span class="badge">PAPER</span>
<span id="clock" style="float:right;color:#93a4bd"></span>
<div style="margin:12px 0"><button id="bDash" class="on">Dashboard</button> <button id="bOrd">Orders</button></div>
<div id="dash"></div><div id="orders" style="display:none"></div>
<div id="summaryBox"><h3>Keterangan ringkas</h3><pre id="sum">memuat…</pre>
<button id="copyBtn" onclick="copySummary(this)">Salin keterangan</button>
<span id="copyMsg" role="status" aria-live="polite" style="margin-left:8px;font-size:14px"></span>
<div id="sumManual" style="display:none;margin-top:10px">
<textarea id="sumText" readonly rows="12" style="width:100%;box-sizing:border-box;background:#141b29;color:#e8edf5;border:1px solid #334155;border-radius:12px;padding:12px;font-size:16px;line-height:1.45"></textarea>
<button onclick="selectManual()" style="margin-top:8px">Pilih semua teks</button>
<button onclick="closeManual()" style="margin-top:8px">Tutup kotak salin manual</button></div>
<h3>Reset data</h3><input id="rst" placeholder="ketik RESET"> <button onclick="resetData()">Reset data</button>
<p style="color:#93a4bd;font-size:13px">update terakhir <span id="upd"></span></p></div>
<script>
let view='dash',data=null;
const f=(n,d=4)=>n==null?'–':Number(n).toFixed(d).replace('.',',');
const pc=n=>n==null?'–':(n>=0?'+':'')+f(n,2)+'%';
const cls=n=>n>=0?'pos':'neg';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function card(l,v){return '<div class="card"><small>'+l+'</small><b>'+v+'</b></div>'}
function shLine(p){const s=p&&p.shadow;if(!s)return '';
 const r=s.rugcheck||{};const gm=s.gmgn||{};
 return '<br><small>shadow '+esc(s.sourceKind)+(s.hasFeeClaim?' +feeClaim':'')
  +' · jarak high60m '+(s.distanceFromHighPct==null?'tidak terukur':pc(s.distanceFromHighPct)+' ('+esc(s.distanceBand)+')')
  +' · pc5m '+pc(s.pcM5)+' pc1j '+pc(s.pcH1)+' · momentum '+esc(s.momentumBand)
  +' · topExKnown '+(r.topHolderExKnownPct==null?'tidak terukur':f(r.topHolderExKnownPct,1)+'%')
  +' · dev '+(r.devPct==null?'tidak terukur':f(r.devPct,1)+'%')
  +' · score '+(r.scoreNormalised==null?(r.score==null?'tidak terukur':r.score):r.scoreNormalised)
  +' · GMGN bundler '+(gm.bundlerPct==null?'tidak terukur':f(gm.bundlerPct,1)+'%')
  +' sniper '+(gm.sniperCount==null?'tidak terukur':gm.sniperCount)
  +' insider '+(gm.insiderPct==null?'tidak terukur':f(gm.insiderPct,1)+'%')
  +' dev '+(gm.devPct==null?'tidak terukur':f(gm.devPct,1)+'%')
  +' top10 '+(gm.top10Pct==null?'tidak terukur':f(gm.top10Pct,1)+'%')
  +' smart '+(gm.smartDegenCount==null?'tidak terukur':gm.smartDegenCount)
  +'</small>'}
function shGroup(label,x){return label+' n='+x.n+' exp '+pc(x.expectancyPct)+' WR '+(x.wr==null?'–':f(x.wr,0)+'%')}
// Label quote tidak masuk akal (termasuk label lama sebelum sanity)
// tidak ditampilkan sebagai angka selisih.
function qLine(l,side){if(!l)return '';
 if(l.terminalZero)return '<br>fill quote Jupiter exit TANPA RUTE berulang, proceeds 0';
 if(l.ok&&(l.rugQuote||(l.diffPct>-95&&l.diffPct<1900)))return '<br>fill quote Jupiter '+side+' selisih vs observasi '+pc(l.diffPct)+(l.rugQuote?' (rug, proceeds nyaris nol)':'')+(side==='exit'&&l.proceedsSol!=null?' · proceeds '+f(l.proceedsSol)+' SOL':'')+(side==='entry'&&l.tokenAmount!=null?' · token '+f(l.tokenAmount,2):'');
 if(l.invalid||(l.ok&&!(l.diffPct>-95&&l.diffPct<1900)))return '<br>quote Jupiter '+side+' tidak sah, fill ditolak';
 return '<br>quote Jupiter '+side+' gagal: '+esc(l.error||l.skipped||'-')}
function render(){ if(!data)return; const s=data.stats;
 document.getElementById('dash').innerHTML='<div class="grid">'
 +card('Saldo paper',f(data.balanceSol)+' SOL')+card('PnL hari ini',f(data.pnlTodaySol)+' SOL')
 +card('Trade tertutup',s.closed+' · WR '+(s.wr==null?'–':f(s.wr,1)+'%'))
 +card('Expectancy',pc(s.expectancyPct)+'/trade')
 +card('Posisi terbuka',data.open.length)+card('Sinyal hari ini',data.signalsToday)+'</div>'
 +'<h3>Feed screening</h3><div class="row">polls '+data.feed.polls+' · fee claim '+data.feed.feeClaims
   +(data.feed.lastError?'<br><span class="neg">error terakhir: '+esc(data.feed.lastError)+'</span>':'')
   +'<br>'+(data.feed.lastFunnel?('discovery '+data.feed.lastFunnel.discovery
     +' ('+Object.entries(data.feed.lastFunnel.bySource||{}).map(x=>x[0]+' '+x[1]).join(', ')+')'
     +' · ter-enrich '+data.feed.lastFunnel.enriched+' (cadangan GT/Jupiter '+(data.feed.lastFunnel.enrichmentFallback||0)+')'
     +' · dievaluasi '+data.feed.lastFunnel.evaluated+' · lolos '+data.feed.lastFunnel.passed
     +' · dibuka '+data.feed.lastFunnel.opened
     +'<br>tolak terbanyak: '+(Object.entries(data.feed.lastFunnel.rejectReasons||{}).sort((a,b)=>b[1]-a[1]).slice(0,3).map(x=>x[0]+'='+x[1]).join(', ')||'–')
     +(data.feed.lastFunnel.gt?('<br>request GT siklus ini discovery '+data.feed.lastFunnel.gt.discovery
       +' + OHLCV label '+data.feed.lastFunnel.gt.ohlcv
       +' (cache '+(data.feed.lastFunnel.gt.ohlcvCacheHits||0)
       +', dilewati anggaran '+(data.feed.lastFunnel.gt.skippedBudget||0)
       +', kadens '+(data.feed.lastFunnel.gt.skippedCadence||0)
       +', backoff '+(data.feed.lastFunnel.gt.skippedBackoff||0)
       +(data.feed.lastFunnel.gt.rateLimited?', kena 429 x'+data.feed.lastFunnel.gt.rateLimited:'')
       +(data.feed.lastFunnel.gt.cooldownSec?', backoff GT sisa '+data.feed.lastFunnel.gt.cooldownSec+'dtk':'')+')'):'')
     )
     :'corong siklus terakhir belum ada')+'</div>'
 +'<h3>Label shadow</h3><div class="row">berlabel '+data.shadow.labeled+'/'+data.shadow.validClosed+' trade sah'
   +(data.shadow.unlabeled?' · '+data.shadow.unlabeled+' lama belum berlabel':'')
   +'<br>sumber: '+shGroup('tunggal',data.shadow.groups.source.tunggal)+' · '+shGroup('overlap',data.shadow.groups.source.overlap)
   +'<br>jarak high60m: '+shGroup('dekat',data.shadow.groups.distance.dekat)+' · '+shGroup('jauh',data.shadow.groups.distance.jauh)
   +' · tidak terukur n='+data.shadow.groups.distance.tidak_terukur.n
   +'<br>momentum: '+shGroup('rendah',data.shadow.groups.momentum.rendah)+' · '+shGroup('tinggi',data.shadow.groups.momentum.tinggi)
   +'<br>GMGN trenches: '+shGroup('ada',data.shadow.groups.trenchesGmgn.ada)+' · '+shGroup('tidak',data.shadow.groups.trenchesGmgn.tidak_ada)
   +'<br>GMGN smart degen: '+shGroup('ada',data.shadow.groups.gmgnSmart.ada)+' · '+shGroup('tidak',data.shadow.groups.gmgnSmart.tidak_ada)+' · tidak terukur n='+data.shadow.groups.gmgnSmart.tidak_terukur.n
   +'<br>GMGN bundler: '+shGroup('rendah',data.shadow.groups.gmgnBundler.rendah)+' · '+shGroup('tinggi',data.shadow.groups.gmgnBundler.tinggi)
   +(data.shadow.smallSample?'<br><span class="neg">sampel kecil ('+data.shadow.smallGroups.join(', ')+') — label analisis saja, jangan jadikan gerbang</span>':'')
   +'</div>'
 +'<h3>Kesiapan live</h3><div class="row"><b class="'+(data.readiness.ready?'pos':'neg')+'">'+data.readiness.status+'</b><br>'
   +data.readiness.criteria.map(c=>(c.ok?'✓ ':'✗ ')+c.label+' — '+c.detail).join('<br>')
   +'<br><small>'+data.readiness.note+'</small></div>'
 +'<h3>Posisi terbuka</h3>'+(data.open.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.sources.join('+'))
   +' · MC entry $'+Math.round(p.entryMcUsd).toLocaleString()+' → $'+Math.round(p.lastMcUsd).toLocaleString()
   +' · <span class="'+cls(p.pctNow)+'">'+pc(p.pctNow)+'</span> · umur '+p.ageSec+'dtk'+(p.exitPending?' · <span class="neg">exit pending quote ('+esc(p.exitPending.reason)+', coba '+p.exitPending.attempts+'x)</span>':'')+'</div>').join('')||'<div class="row">belum ada</div>')
 ;
 document.getElementById('orders').innerHTML='<h3>Open</h3>'
 +(data.open.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.mint)+'<br>sumber '+esc(p.sources.join('+'))
   +' · prescore '+p.prescore+' · momentum '+p.momentum+' · size '+p.sizeSol+' SOL · umur '+p.ageSec+'dtk'
   +shLine(p)
   +qLine(p.jupiterEntry,'entry')
   +'</div>').join('')||'<div class="row">belum ada</div>')
 +'<h3>Closed</h3>'+(data.closed.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.exitReason)
   +(p.corrupt?' · <span class="neg">KORUP — tidak dihitung</span>':'')
   +(p.stalePrice?' · harga stale':'')
   +' · MC $'+Math.round(p.entryMcUsd).toLocaleString()+' → $'+Math.round(p.exitMcUsd||0).toLocaleString()
   +' · <span class="'+cls(p.netPct)+'">'+pc(p.netPct)+'</span> · '+f(p.pnlSol)+' SOL · hold '+p.holdSec+'dtk'
   +shLine(p)
   +qLine(p.jupiterEntry,'entry')
   +qLine(p.jupiterExit,'exit')
   +'</div>').join('')||'<div class="row">belum ada</div>')
 +'<h3>Sinyal terakhir</h3>'+data.signals.map(x=>'<div class="row">'+esc(x.symbol)+' '+esc(x.sources.join('+'))
   +' · '+(x.opened?'DIBUKA':esc(x.reasons.join(', ')))+shLine(x)+'</div>').join('');
}
let copyManual=false,copyTimer=null;
function setCopyMsg(msg,ok){const el=document.getElementById('copyMsg');el.textContent=msg;el.style.color=ok?'#4ade80':'#fbbf24'}
function copyDone(btn){btn.textContent='Tersalin ✓';setCopyMsg('Keterangan tersalin, siap ditempel.',true);
 clearTimeout(copyTimer);copyTimer=setTimeout(()=>{btn.textContent='Salin keterangan'},2500)}
// Fallback HTTP (bukan secure context): navigator.clipboard tidak tersedia
// di IP publik http://, jadi salin lewat textarea tersembunyi + execCommand.
function fallbackCopy(text){let ta=null;try{ta=document.createElement('textarea');ta.value=text;
 ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.top='0';ta.style.left='0';ta.style.opacity='0';ta.style.fontSize='16px';
 document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,text.length);
 return !!document.execCommand('copy')}catch(e){return false}
 finally{if(ta&&ta.parentNode)ta.parentNode.removeChild(ta)}}
async function copySummary(btn){if(!data||!data.summary){setCopyMsg('Data belum termuat, tunggu sebentar lalu coba lagi.',false);return}
 const text=data.summary;
 if(window.isSecureContext&&navigator.clipboard&&navigator.clipboard.writeText){
  try{await navigator.clipboard.writeText(text);copyDone(btn);return}catch(e){}}
 if(fallbackCopy(text)){copyDone(btn);return}
 // Tetap gagal: tampilkan teks terpilih untuk disalin manual, dan jeda
 // refresh keterangan supaya pilihan tidak hilang oleh poll 3 detik.
 copyManual=true;document.getElementById('sumManual').style.display='';
 const ta=document.getElementById('sumText');ta.value=text;ta.focus();ta.select();ta.setSelectionRange(0,text.length);
 btn.textContent='Salin keterangan';
 setCopyMsg('Salin otomatis ditolak browser (HTTP). Teks di bawah sudah terpilih: tekan lama lalu pilih Salin. Refresh keterangan dijeda sampai kotak ditutup.',false)}
function selectManual(){const ta=document.getElementById('sumText');ta.focus();ta.select();ta.setSelectionRange(0,ta.value.length);
 setCopyMsg('Semua teks terpilih: tekan lama pada teks lalu pilih Salin.',false)}
function closeManual(){copyManual=false;document.getElementById('sumManual').style.display='none';
 setCopyMsg('',true);if(data)document.getElementById('sum').textContent=data.summary}
async function load(){ try{ data=await (await fetch('/api/state')).json(); render();
 if(!copyManual)document.getElementById('sum').textContent=data.summary; }catch(e){} }
async function resetData(){ const v=document.getElementById('rst').value;
 const r=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirm:v})});
 if(!r.ok) alert('Reset ditolak: ketik RESET persis'); load(); }
document.getElementById('bDash').onclick=()=>{view='dash';dash.style.display='';orders.style.display='none';bDash.className='on';bOrd.className='';document.getElementById('summaryBox').style.display=''};
document.getElementById('bOrd').onclick=()=>{view='ord';dash.style.display='none';orders.style.display='';bOrd.className='on';bDash.className='';document.getElementById('summaryBox').style.display='none'};
setInterval(()=>{document.getElementById('clock').textContent=
 new Date().toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB';
 const u=document.getElementById('upd');
 if(u&&data)u.textContent=Math.max(0,Math.round((Date.now()-data.updatedAt)/1000))+' detik lalu';},1000);
load(); setInterval(load,3000);
</script></body></html>`;

export function startMiniApp(getState, onReset, cfg = CONFIG, log = console.log) {
  const server = createServer(async (req, res) => { try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(MINIAPP_PAGE);
    }
    if (req.method === 'GET' && req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(publicState(getState())));
    }
    if (req.method === 'POST' && req.url === '/api/reset') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) { res.writeHead(413); return res.end('terlalu besar'); }
      }
      let confirm = null;
      try { confirm = JSON.parse(body).confirm; } catch {}
      if (confirm !== 'RESET') { res.writeHead(400); return res.end('ketik RESET'); }
      onReset();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(405); res.end('read-only');
  } catch (e) {
    log(`[miniapp] error request: ${e.message}`);
    if (!res.headersSent) res.writeHead(500);
    res.end('error');
  } });
  // Port terpakai/error listen tidak boleh mematikan bot paper-nya.
  server.on('error', (e) => log(`[miniapp] error server (bot lanjut tanpa Mini App): ${e.message}`));
  server.listen(cfg.miniappPort, '0.0.0.0', () =>
    log(`[miniapp] read-only http://0.0.0.0:${cfg.miniappPort}/`));
  return server;
}
