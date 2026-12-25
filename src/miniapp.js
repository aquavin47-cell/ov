import { createServer } from 'node:http';
// Mini App read-only + reset ketik RESET. PAPER dipaksa, tanpa
// tombol live. Utama ringkas, Alert dan Orders sub menu terpisah.
// Keterangan/CA siap salin fallback HTTP (textarea + execCommand,
// refresh dijeda saat salin manual).
import { paperStats, bandStats } from './paper.js';
import { winLossAnalysis, analysisText } from './analysis.js';
const fmt = (n, d = 0) => n == null || !Number.isFinite(Number(n)) ? '–'
  : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d, minimumFractionDigits: d });
const priceFmt = (n) => n == null || !Number.isFinite(Number(n)) ? 'tidak terukur'
  : '$' + Number(n).toLocaleString('en-US', { maximumSignificantDigits: 6 });
const ageText = (min) => min == null ? 'tidak terukur' : min < 60 ? `${min}m` : `${Math.floor(min / 60)}j ${min % 60}m`;
const yesNo = (v) => v == null ? 'tidak terukur' : v ? 'Yes' : 'No';
export function alertLine(a) {
  const m = a.metrics, detected = new Date(a.at).toLocaleString('id-ID',
    { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return [
    `🟣 EARLY Signal · SOL`,
    `$${a.symbol}  ${a.score.total}/100 [Kita]`,
    `👀 Alpha Feed · ${a.conviction || ''} · paper ${a.paper?.status || 'belum dicoba'}${a.paper?.reason ? ' (' + a.paper.reason + ')' : ''}`,
    `🤖 Agent: ${a.agent?.action || 'tidak terukur'} · band ${a.agent?.band || 'tidak terukur'} · alasan ${(a.agent?.reasons || []).join(', ') || 'tidak terukur'} · prioritas discovery ${m.discoveryPriority == null ? 'tidak terukur' : fmt(m.discoveryPriority, 1)}`, 
    `🎯 First Early Catch`,
    `💰 MCap  $${fmt(m.marketCapUsd)}`,
    `💵 Price  ${priceFmt(m.priceUsd)}`,
    `💧 Liquidity  $${fmt(m.liquidityUsd)}`,
    `🕐 Detected  ${detected} WIB`,
    `⏳ Token age  ${ageText(m.ageMin)}`,
    `🧠 Smart Money (GMGN wallet tags, bukan label Degen Hunter)`,
    `Smart wallets  ${m.smartWallets == null && m.renownedWallets == null ? 'tidak terukur' : fmt((m.smartWallets || 0) + (m.renownedWallets || 0))}`,
    `Buy pressure  ${m.buyPressurePct == null ? 'tidak terukur' : fmt(m.buyPressurePct) + '%'} (buy vol 5m)`,
    `Scan volume  $${fmt(m.scanVolumeUsd)} (1h)`,
    `🛡️ Risk Analysis`,
    `Risk  ${a.risk?.level || 'tidak terukur'} · Snipers ${a.risk?.snipers == null ? 'tidak terukur' : fmt(a.risk.snipers)}`,
    `Insider  ${yesNo(a.risk?.insider)} · Bundled  ${yesNo(a.risk?.bundled)}`,
    `Skor [Kita]: momentum ${a.score.parts.momentum}/30 · likuiditas ${a.score.parts.likuiditas}/20 · holder/smart ${a.score.parts.holderSmart}/20 · safety ${a.score.parts.safety}/30`,
    `Holder ${fmt(m.holders)} · bundler ${fmt(m.bundlerPct, 1)}% · top10 ${fmt(m.top10Pct, 1)}% · dev ${fmt(m.devPct, 1)}% · bot ${fmt(m.botDegenCount)} (${fmt(m.botDegenPct, 1)}%) · wash ${m.isWashTrading == null ? 'tidak terukur' : m.isWashTrading ? 'YA' : 'tidak'} · clusterProxy ${fmt(m.clusterProxyWallets)} wallet`,
    `Jupiter organic ${a.jupiter ? fmt(a.jupiter.organicScore, 1) : 'tidak terindeks/tidak terukur'} · devBalance ${a.jupiter?.devBalancePct == null ? 'tidak terukur' : fmt(a.jupiter.devBalancePct, 1) + '%'} · topHolders ${a.jupiter?.topHoldersPct == null ? 'tidak terukur' : fmt(a.jupiter.topHoldersPct, 1) + '%'} · organicVol1h ${a.jupiter?.organicVolumeShare1hPct == null ? 'tidak terukur' : fmt(a.jupiter.organicVolumeShare1hPct, 1) + '%'} · organicBuyers1h ${a.jupiter?.numOrganicBuyers1h == null ? 'tidak terukur' : fmt(a.jupiter.numOrganicBuyers1h)} · traders1h ${a.jupiter?.numTraders1h == null ? 'tidak terukur' : fmt(a.jupiter.numTraders1h)} · netBuyers1h ${a.jupiter?.numNetBuyers1h == null ? 'tidak terukur' : fmt(a.jupiter.numNetBuyers1h)}`,
    `📜 Thesis`,
    `🟣 ${a.thesis || 'Momentum belum terkonfirmasi.'}`,
    `Hasil terukur: ${outcomeText(a)}`,
    `CA`,
    `${a.mint}`,
  ].join('\n');
}
export function outcomeText(a) {
  const o = a.outcome;
  if (!o || o.status === 'tidak_terukur') return 'tidak terukur';
  const pct = (v) => v == null ? '–' : (v >= 0 ? '+' : '') + fmt(v, 1) + '%';
  if (o.status === 'berjalan') return `berjalan ${pct(o.finalPct)} (maks ${pct(o.maxPct)}, min ${pct(o.minPct)}, cek ${o.checks}x)`;
  if (o.status === 'tp_dulu') return `TP +30% dulu (maks ${pct(o.maxPct)})`;
  if (o.status === 'sl_dulu') return `SL -20% dulu (min ${pct(o.minPct)})`;
  return `selesai 24jam ${pct(o.finalPct)} (maks ${pct(o.maxPct)}, min ${pct(o.minPct)}${o.staleClose ? ', tutup basi' : ''})`;
}
export function summaryText(state, cfg, ts = Date.now()) {
  const c = state.counters, f = state.feed;
  const when = new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const ps = paperStats(state, cfg, ts);
  const sol = (v) => (v == null ? '–' : (v >= 0 ? '+' : '') + fmt(v, 4) + ' SOL');
  const pct = (v) => v == null ? '–' : (v >= 0 ? '+' : '') + fmt(v, 1) + '%';
  return [
    `Early Signal Paper-7 · ${when} WIB`,
    `Mode: PAPER · BELUM SIAP LIVE`,
    `Filter paper-7: skor ${cfg.paper.minScore}-${cfg.paper.maxScore} · bot ${cfg.paper.minBotDegenPct}-<${cfg.paper.maxBotDegenPctExclusive}% · vol1h <$${cfg.paper.maxVolume1hUsdExclusive / 1000}K · prioritas <${cfg.paper.maxDiscoveryPriorityExclusive} (hipotesis 105 trade paper-6, belum edge) · alert >=${cfg.gate.minScore}`,
    `Balance/equity: ${fmt(ps.equitySol, 4)} SOL (cash ${fmt(ps.cashSol, 4)} SOL)`,
    `PnL total: ${sol(ps.totalPnlSol)} · realisasi hari ini: ${sol(ps.pnlTodaySol)}`,
    `Trade hari ini: dibuka ${ps.openedToday} · tertutup ${ps.closedToday}`,
    `Posisi terbuka: ${ps.openCount}/${cfg.paper.maxPositions} · tertutup: ${ps.closedCount} · antre: ${ps.queueCount} · quote basi: ${ps.stalePositionCount} · monitor TP/SL ${cfg.paper.monitorSec}dtk`,
    `WR: ${ps.winRatePct == null ? '–' : fmt(ps.winRatePct, 1) + '%'} · expectancy: ${pct(ps.expectancyPct)}/trade`,
    `Alert: ${c.alerts} · dievaluasi unik: ${c.evaluatedUnique} (evaluasi ${c.evaluated}) · siklus: ${c.cycles}`,
    (() => { const bs = bandStats(state, cfg);
      const one = (b) => `${b} alert ${bs[b].alerts} paperTertutup ${bs[b].paperClosed} exp ${pct(bs[b].paperExpectancyPct)}`;
      return `Band: ${one('45-59')} · ${one('60-64')} · ${one('65-74')} · ${one('>=75')}`; })(),
    `Pool DLMM (terpisah): alert ${state.poolAlert?.counters.alerts ?? 0} · siklus ${state.poolAlert?.counters.cycles ?? 0} · lolos gate pool ${state.poolAlert?.counters.poolPassed ?? 0} · GMGN dicek ${state.poolAlert?.counters.gmgnChecked ?? 0} · bin dicek ${state.poolAlert?.counters.binChecked ?? 0}`,
    `Status: ${f.status || '-'} · pool: ${state.poolAlert?.feed.status || '-'}`, 
  ].join('\n');
}
// Tampilan saja: keputusan identik (mint+aksi+alasan) yang berulang
// tiap siklus digabung jadi baris terbaru + repeatCount, supaya
// daftar 20 teratas tidak penuh skip yang sama dan keputusan
// alert/paper tidak terdorong keluar. State, counter, definisi,
// dan sampel tidak berubah.
export function dedupeDecisions(decisions) {
  const byKey = new Map();
  for (const d of decisions || []) {
    const key = [d.mint, d.action, [...(d.reasons || [])].sort().join(',')].join('|');
    const prev = byKey.get(key);
    if (prev) { prev.repeatCount += 1; prev.at = d.at ?? prev.at;
      prev.discoveryPriority = d.discoveryPriority ?? prev.discoveryPriority;
      prev.score = d.score ?? prev.score; prev.band = d.band ?? prev.band; }
    else byKey.set(key, { ...d, repeatCount: 1 });
  }
  return [...byKey.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
}
export function publicState(state, cfg, ts = Date.now()) {
  return {
    mode: 'PAPER', updatedAt: ts, counters: state.counters, feed: state.feed,
    paper: paperStats(state, cfg, ts),
    positions: [...state.paper.positions].reverse().map(x => ({ ...x,
      quoteAgeSec: x.lastQuoteAt ? Math.max(0, Math.round((ts - x.lastQuoteAt) / 1000)) : null,
      quoteStale: !x.lastQuoteAt || ts - x.lastQuoteAt > (cfg.paper.quoteStaleSec ?? cfg.paper.monitorSec * 3) * 1000 })),
    queue: [...state.paper.queue].map(x => ({ mint: x.alert.mint,
      symbol: x.alert.symbol, score: x.alert.score?.total ?? null,
      band: x.alert.agent?.band ?? null,
      queuedAt: x.queuedAt, attempts: x.attempts, reason: x.reason })),
    decisions: dedupeDecisions(state.decisions).slice(0, 100),
    bandStats: bandStats(state, cfg),
    orders: [...state.paper.orders].slice(-100).reverse(),
    alerts: [...state.alerts].slice(-100).reverse(),
    poolAlert: state.poolAlert ? { counters: state.poolAlert.counters,
      feed: state.poolAlert.feed,
      alerts: [...state.poolAlert.alerts].slice(-50).reverse() } : null,
    summary: summaryText(state, cfg, ts),
    // Analisis menang vs kalah: baca saja, hipotesis shadow,
    // tidak mengubah definisi/sampel paper-7.
    analysis: winLossAnalysis(state),
    analysisText: analysisText(state, ts),
  };
}
export const MINIAPP_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Early Signal Paper-7</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:radial-gradient(900px 420px at 50% -8%,#243349,#0b0f17 62%);color:#e8edf5;margin:0;padding:18px 14px 44px;max-width:720px;margin-inline:auto;-webkit-font-smoothing:antialiased}
h2{margin:0;font-size:24px;letter-spacing:-.02em}h3{margin:22px 0 10px;font-size:16px;color:#cbd5e1}
.badge{background:#14532d;color:#bbf7d0;padding:3px 11px;border-radius:99px;font-size:12px;font-weight:700}
.warn{background:#713f12;color:#fde68a;padding:3px 11px;border-radius:99px;font-size:12px;font-weight:700}
.head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.head .clock{margin-left:auto;color:#93a4bd;font-size:13px}
.tabs{position:sticky;top:0;z-index:5;display:flex;gap:6px;background:rgba(11,15,23,.92);backdrop-filter:blur(8px);padding:12px 0 10px;margin-top:6px}
.tabs button{flex:1;background:#141b29;color:#93a4bd;border:1px solid #263248;border-radius:12px;padding:11px 6px;font-size:15px;font-weight:600;min-height:46px}
.tabs button.on{background:#e8edf5;color:#0b0f17;border-color:#e8edf5}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}
.card{background:linear-gradient(160deg,rgba(30,41,59,.92),rgba(18,26,41,.92));border:1px solid #2b3a52;border-radius:18px;padding:15px;box-shadow:0 8px 24px rgba(0,0,0,.28)}
.card small{color:#93a4bd;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.card b{font-size:21px;display:block;margin-top:5px;letter-spacing:-.01em}
.card .sub{color:#93a4bd;font-size:13px;margin-top:3px}
.hero{grid-column:1/-1;text-align:center;padding:22px 14px}.hero b{font-size:38px;letter-spacing:-.03em}
.pos{color:#4ade80}.neg{color:#f87171}.note{color:#93a4bd}
button{background:#1d2739;color:#e8edf5;border:1px solid #334155;border-radius:99px;padding:9px 18px;min-height:44px;font-size:15px}
pre{white-space:pre-wrap;background:#121a29;border:1px solid #263248;padding:14px;border-radius:16px;font-size:13px;line-height:1.5}
.row{background:linear-gradient(160deg,rgba(24,34,51,.9),rgba(18,26,41,.9));border:1px solid #2b3a52;border-radius:18px;padding:15px;margin:10px 0;font-size:14px;line-height:1.6;word-break:break-word;box-shadow:0 6px 18px rgba(0,0,0,.22)}
.line{display:flex;justify-content:space-between;gap:10px;padding:11px 14px;background:#121a29;border:1px solid #263248;border-radius:14px;margin:8px 0;font-size:14px}
.line b{white-space:nowrap}input{background:#121a29;color:#fff;border:1px solid #334155;border-radius:10px;padding:10px;font-size:16px}
.caWrap{margin-top:6px}.caText{width:100%;background:#0b0f17;color:#e8edf5;border:1px solid #334155;border-radius:10px;padding:10px;font-size:16px;line-height:1.4;word-break:break-all;user-select:text;-webkit-user-select:text;resize:none}
.copyCaBtn{margin-top:8px}.caMsg{margin-left:8px;font-size:14px}
section{display:none}section.on{display:block}
.subtabs{display:flex;gap:6px;margin:4px 0 6px}
.subtabs button{flex:1;background:#141b29;color:#93a4bd;border:1px solid #263248;border-radius:12px;padding:10px 6px;font-size:14px;font-weight:600;min-height:44px}
.subtabs button.on{background:#334155;color:#fff;border-color:#475569}
.poolTag{background:#164e63;color:#a5f3fc;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700}
.metricGrid{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin:8px 0}
.metricGrid span{color:#93a4bd}.metricGrid b{color:#e8edf5}
</style></head><body>
<div class="head"><h2>Early Signal Paper-7</h2><span class="badge">PAPER</span><span class="warn">BELUM SIAP LIVE</span><span class="clock" id="clock"></span></div>
<nav class="tabs">
<button id="tabBtn-main" class="on" onclick="showTab('main')">Utama</button>
<button id="tabBtn-alert" onclick="showTab('alert')">Alert</button>
<button id="tabBtn-orders" onclick="showTab('orders')">Orders</button>
</nav>
<section id="tab-main" class="on"><div id="main"></div>
<h3>Keterangan ringkas</h3><pre id="sum">memuat…</pre>
<button id="copyBtn" onclick="copySummary(this)">Salin keterangan</button>
<span id="copyMsg" role="status" aria-live="polite" style="margin-left:8px;font-size:14px"></span>
<div id="sumManual" style="display:none;margin-top:10px">
<textarea id="sumText" readonly rows="12" style="width:100%;background:#121a29;color:#e8edf5;border:1px solid #334155;border-radius:14px;padding:12px;font-size:16px;line-height:1.45"></textarea>
<button onclick="selectManual()" style="margin-top:8px">Pilih semua teks</button>
<button onclick="closeManual()" style="margin-top:8px">Tutup kotak salin manual</button></div>
<h3>Reset data</h3><input id="rst" placeholder="ketik RESET"> <button onclick="resetData()">Reset data</button>
<p class="note" style="font-size:13px">update terakhir <span id="upd"></span> · reset hanya menghapus data paper+alert Early Signal; alert pool terpisah dipertahankan</p></section>
<section id="tab-alert"><div class="subtabs">
<button id="subBtn-early" class="on" onclick="showAlertSub('early')">Early Signal</button>
<button id="subBtn-pool" onclick="showAlertSub('pool')">Pool Memecoin</button>
</div><div id="alerts"></div><div id="poolAlerts" style="display:none"></div></section>
<section id="tab-orders"><div id="orders"></div></section>
<script>
let data=null,activeTab='main',alertSub='early';
function showAlertSub(t){alertSub=t;document.getElementById('alerts').style.display=t==='early'?'':'none';document.getElementById('poolAlerts').style.display=t==='pool'?'':'none';document.getElementById('subBtn-early').className=t==='early'?'on':'';document.getElementById('subBtn-pool').className=t==='pool'?'on':''}
const f=(n,d=0)=>n==null?'–':Number(n).toLocaleString('id-ID',{maximumFractionDigits:d,minimumFractionDigits:d});
const sol=(n,d=4)=>n==null?'–':(n>=0?'+':'')+f(n,d)+' SOL';
const pct=n=>n==null?'–':(n>=0?'+':'')+f(n,1)+'%';
const cls=n=>n==null?'':n>=0?'pos':'neg';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function showTab(t){activeTab=t;for(const k of['main','alert','orders']){
 document.getElementById('tab-'+k).className=k===t?'on':'';
 document.getElementById('tabBtn-'+k).className=k===t?'on':''}window.scrollTo(0,0)}
function card(l,v,sub,klass,hero){return '<div class="card'+(hero?' hero':'')+'"><small>'+l+'</small><b class="'+(klass||'')+'">'+v+'</b>'+(sub?'<div class="sub">'+sub+'</div>':'')+'</div>'}
function caBox(mint){return '<div class="caWrap"><textarea class="caText" readonly rows="2" aria-label="Contract address" onfocus="caFocus(this)" onpointerdown="pauseRefresh()" ontouchstart="pauseRefresh()" onselect="pauseRefresh()" onblur="resumeRefreshSoon(1500)">'+esc(mint)+'</textarea><button type="button" class="copyCaBtn" data-ca="'+esc(mint)+'" onclick="copyCa(this)">Salin CA</button><span class="caMsg" role="status" aria-live="polite"></span></div>'}
function render(){if(!data)return;const c=data.counters,p=data.paper||{};
 document.getElementById('main').innerHTML='<div class="grid">'
 +card('Balance paper',f(p.equitySol,4)+' SOL','cash '+f(p.cashSol,4)+' SOL · modal '+f(p.capitalSol,4)+' SOL','',true)
 +card('PnL total',sol(p.totalPnlSol),'realisasi '+sol(p.realizedPnlSol)+' · belum '+sol(p.unrealizedPnlSol),cls(p.totalPnlSol))
 +card('PnL realisasi hari ini',sol(p.pnlTodaySol),'trade dibuka '+(p.openedToday||0)+' · tertutup '+(p.closedToday||0),cls(p.pnlTodaySol))
 +card('Posisi terbuka',(p.openCount||0)+' / '+(p.maxPositions||0),'tertutup '+(p.closedCount||0)+' · antre '+(p.queueCount||0)+' · quote basi '+(p.stalePositionCount||0)+' · WR '+(p.winRatePct==null?'–':f(p.winRatePct,1)+'%'))
 +card('Expectancy',pct(p.expectancyPct),'median '+pct(p.medianReturnPct)+' · tanpa 3 terbaik '+pct(p.expectancyWithout3BestPct),cls(p.expectancyPct))
 +'</div><h3>Posisi terbuka</h3>'
 +((data.positions||[]).map(x=>'<div class="line"><span><b>$'+esc(x.symbol)+'</b> · skor '+(x.score??'–')+' · size '+f(x.sizeSol,4)+' SOL'+(x.quoteStale?' · quote basi '+(x.quoteAgeSec==null?'tidak terukur':x.quoteAgeSec+'dtk'):'')+'</span><b class="'+cls(x.lastReturnPct)+'">'+pct(x.lastReturnPct)+'</b></div>').join('')||'<div class="row note">belum ada posisi paper</div>')
 +'<h3>Hasil per band skor</h3><div class="row">'
 +['45-59','60-64','65-74','>=75'].map(b=>{const x=(data.bandStats||{})[b]||{};return 'band '+b+': alert '+(x.alerts||0)+' (TP '+(x.alertTp||0)+' SL '+(x.alertSl||0)+' selesai '+(x.alertSelesai||0)+' berjalan '+(x.alertBerjalan||0)+' expGross '+pct(x.alertExpectancyGrossPct)+') · paper terbuka '+(x.paperOpen||0)+' antre '+(x.paperQueued||0)+' tertutup '+(x.paperClosed||0)+' WR '+(x.paperWinRatePct==null?'–':f(x.paperWinRatePct,1)+'%')+' exp '+pct(x.paperExpectancyPct)+' PnL '+sol(x.paperPnlSol)}).join('<br>')
 +'<br><span class="note">paper hanya band 60-64 yang lolos bot 20-<35% + vol1h <$100K + prioritas <40 + konfirmasi hidup; band lain alert saja; filter hipotesis 105 trade paper-6, belum edge; denominator alert/order tersimpan</span></div>'
 +'<h3>Status bot</h3><div class="row">siklus '+c.cycles+' · dievaluasi unik '+(c.evaluatedUnique||0)+' (evaluasi '+c.evaluated+') · alert '+c.alerts+' · paper dibuka '+c.paperOpened+' · tertutup '+c.paperClosed
 +'<br>status: '+esc(data.feed.status||'-')
 +'<br><span class="note">tolak: '+esc(Object.entries(c.rejects||{}).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k,v])=>k+'='+v).join(', ')||'-')+'</span>'
 +(data.feed.cooldownSec?'<br><span class="note">cooldown GMGN '+data.feed.cooldownSec+'dtk, nol request</span>':'')
 +(data.feed.lastNotice?'<br><span class="note">catatan: '+esc(data.feed.lastNotice)+'</span>':'')
 +(data.feed.lastError?'<br><span class="neg">error terakhir: '+esc(data.feed.lastError)+'</span>':'')+'</div>';
 document.getElementById('alerts').innerHTML='<h3>Keputusan agent terakhir</h3>'
 +((data.decisions||[]).slice(0,20).map(d=>'<div class="line"><span><b>'+esc(d.action)+'</b> $'+esc(d.symbol)+' · skor '+(d.score??'–')+' · band '+esc(d.band||'–')+' · prioritas '+(d.discoveryPriority==null?'–':f(d.discoveryPriority,1))+(d.repeatCount>1?' · ×'+d.repeatCount:'')+'</span><span class="note">'+esc((d.reasons||[]).join(', '))+'</span></div>').join('')||'<div class="row note">belum ada keputusan agent</div>')
 +'<h3>Alpha Feed · EARLY Signal</h3>'
 +((data.alerts||[]).map(a=>{const m=a.metrics;const age=m.ageMin==null?'tidak terukur':m.ageMin<60?m.ageMin+'m':Math.floor(m.ageMin/60)+'j '+(m.ageMin%60)+'m';const yn=v=>v==null?'tidak terukur':v?'Yes':'No';
  return '<div class="row">🟣 <b>EARLY Signal · SOL</b><br><b>$'+esc(a.symbol)+'&nbsp; '+a.score.total+'/100</b> [Kita]<br>👀 Alpha Feed · '+esc(a.conviction||'')+' · paper '+esc(a.paper&&a.paper.status||'belum dicoba')+(a.paper&&a.paper.reason?' ('+esc(a.paper.reason)+')':'')+'<br>🤖 Agent: '+esc(a.agent&&a.agent.action||'tidak terukur')+' · band '+esc(a.agent&&a.agent.band||'tidak terukur')+' · alasan '+esc(a.agent&&a.agent.reasons?a.agent.reasons.join(', '):'tidak terukur')+' · prioritas discovery '+(m.discoveryPriority==null?'tidak terukur':f(m.discoveryPriority,1))+'<br><br>🎯 First Early Catch<br>💰 MCap $'+f(m.marketCapUsd)+'<br>💵 Price '+(m.priceUsd==null?'tidak terukur':'$'+Number(m.priceUsd).toLocaleString('en-US',{maximumSignificantDigits:6}))+'<br>💧 Liquidity $'+f(m.liquidityUsd)+'<br>🕐 Detected '+new Date(a.at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB<br>⏳ Token age '+age+'<br><br>🧠 Smart Money <span class="note">(GMGN wallet tags)</span><br>Smart wallets '+(m.smartWallets==null&&m.renownedWallets==null?'tidak terukur':f((m.smartWallets||0)+(m.renownedWallets||0)))+'<br>Buy pressure '+(m.buyPressurePct==null?'tidak terukur':f(m.buyPressurePct)+'%')+'<br>Scan volume $'+f(m.scanVolumeUsd)+' (1h)<br><br>🛡️ Risk Analysis<br>Risk '+esc(a.risk&&a.risk.level||'tidak terukur')+' · Snipers '+(a.risk&&a.risk.snipers!=null?f(a.risk.snipers):'tidak terukur')+'<br>Insider '+yn(a.risk&&a.risk.insider)+' · Bundled '+yn(a.risk&&a.risk.bundled)+'<br><span class="note">skor momentum '+a.score.parts.momentum+'/30 · likuiditas '+a.score.parts.likuiditas+'/20 · holder/smart '+a.score.parts.holderSmart+'/20 · safety '+a.score.parts.safety+'/30</span><br>holder '+f(m.holders)+' · bundler '+f(m.bundlerPct,1)+'% · top10 '+f(m.top10Pct,1)+'% · dev '+f(m.devPct,1)+'% · bot '+f(m.botDegenCount)+' ('+f(m.botDegenPct,1)+'%) · wash '+(m.isWashTrading==null?'tidak terukur':m.isWashTrading?'YA':'tidak')+'<br>Jupiter organic '+(a.jupiter?f(a.jupiter.organicScore,1):'tidak terindeks/tidak terukur')+' · devBalance '+(a.jupiter&&a.jupiter.devBalancePct!=null?f(a.jupiter.devBalancePct,1)+'%':'tidak terukur')+' · topHolders '+(a.jupiter&&a.jupiter.topHoldersPct!=null?f(a.jupiter.topHoldersPct,1)+'%':'tidak terukur')+' · organicBuyers1h '+(a.jupiter&&a.jupiter.numOrganicBuyers1h!=null?f(a.jupiter.numOrganicBuyers1h):'tidak terukur')+' · traders1h '+(a.jupiter&&a.jupiter.numTraders1h!=null?f(a.jupiter.numTraders1h):'tidak terukur')+'<br><br>📜 Thesis<br>🟣 '+esc(a.thesis||'Momentum belum terkonfirmasi.')+'<br>hasil alert: '+esc(!a.outcome||a.outcome.status==='tidak_terukur'?'tidak terukur':a.outcome.status+' '+(a.outcome.finalPct==null?'':pct(a.outcome.finalPct)))+'<br><br>CA'+caBox(a.mint)+'</div>'}).join('')
  ||'<div class="row">belum ada alert</div>');
 const pa=data.poolAlert||{counters:{},feed:{},alerts:[]};const pc=pa.counters||{};
 document.getElementById('poolAlerts').innerHTML='<h3>Pool Memecoin DLMM <span class="poolTag">ALERT SAJA</span></h3>'
 +'<div class="row">alert pool '+(pc.alerts||0)+' · siklus '+(pc.cycles||0)+' · lolos gate pool '+(pc.poolPassed||0)+' · GMGN dicek '+(pc.gmgnChecked||0)+' · bin dicek '+(pc.binChecked||0)
 +'<br><span class="note">'+esc(pa.feed&&pa.feed.status||'menunggu siklus pool pertama')+'</span>'
 +'<br><span class="note">tolak: '+esc(Object.entries(pc.rejects||{}).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k,v])=>k+'='+v).join(', ')||'-')+'</span>'
 +(pa.feed&&pa.feed.lastError?'<br><span class="neg">error pool: '+esc(pa.feed.lastError)+'</span>':'')
 +'<br><span class="note">statistik terpisah dari Early Signal/paper; bukan entry/deposit/LP</span></div>'
 +((pa.alerts||[]).map(a=>{const m=a.metrics||{};return '<div class="row">🌊 <b>POOL DLMM</b> <span class="poolTag">ALERT SAJA</span><br><b>$'+esc(a.symbol)+'</b> · '+esc(a.poolName||'')+'<br><span class="note">'+new Date(a.at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB · umur pool '+f(m.poolAgeHours,1)+' jam</span>'
 +'<div class="metricGrid"><span>MC</span><b>$'+f(m.marketCapUsd)+'</b><span>Holder</span><b>'+f(m.holders)+'</b><span>TVL pool</span><b>$'+f(m.tvlUsd)+'</b><span>TVL total/MC</span><b>'+f(m.totalTvlMcPct,1)+'%</b><span>Dominansi</span><b>'+f(m.dominancePct,1)+'%</b><span>Kompetitor aktif</span><b>'+(m.competitors??'–')+'</b><span>Vol 1 jam</span><b>$'+f(m.volume1hUsd)+'</b><span>Fee pace</span><b>'+f(m.feePacePctPerDay,1)+'%/hari</b><span>Bin step / base fee</span><b>'+(m.binStep??'–')+' / '+f(m.baseFeePct,2)+'%</b><span>Bin ±2 / tunggal</span><b>'+f(m.nearBinPct,1)+'% / '+f(m.maxSingleBinPct,1)+'%</b><span>Bundler/dev/bot</span><b>'+f(m.bundlerPct,1)+'% / '+f(m.devPct,1)+'% / '+f(m.botDegenPct,1)+'%</b></div>'
 +esc((a.reasons||[]).join(' · '))+'<br><br>CA'+caBox(a.mint)+'<br>Pool'+caBox(a.pool)+'</div>'}).join('')
  ||'<div class="row note">belum ada alert pool yang lolos semua gate</div>');
 const an=data.analysis||{features:[],proposals:[]};
 document.getElementById('orders').innerHTML='<h3>Analisis menang vs kalah <span class="poolTag">SHADOW SAJA</span></h3>'
 +'<div class="row">tertutup '+(an.closed||0)+' · menang '+(an.wins||0)+' · kalah '+(an.losses||0)+' · WR '+(an.winRatePct==null?'–':f(an.winRatePct,1)+'%')+' · expectancy '+pct(an.expectancyPct)
 +'<br>fitur entry ketemu '+(an.matched||0)+'/'+(an.closed||0)+' order; sisanya tidak terukur, bukan nol.'
 +'<br><span class="note">filter paper-7 adalah hipotesis dari 105 trade paper-6, belum edge; usulan analisis baru tetap shadow. Sampel kecil + banyak fitur = rawan overfit.</span></div>'
 +((an.features||[]).slice(0,8).map(x=>'<div class="line"><span><b>'+esc(x.label)+'</b> · median menang '+(x.medianWin==null?'tidak terukur':f(x.medianWin,1))+esc(x.unit)+' vs kalah '+(x.medianLoss==null?'tidak terukur':f(x.medianLoss,1))+esc(x.unit)+'</span><b>AUC '+(x.auc==null?'–':f(x.auc,2))+'</b></div>').join('')||'<div class="row note">belum ada order tertutup untuk dianalisis</div>')
 +'<div class="row"><b>Usulan filter shadow</b><br>'
 +((an.proposals||[]).map(p=>esc(p.feature)+' '+esc(p.bucket)+': n='+p.n+' WR '+f(p.winRatePct,0)+'% exp '+pct(p.expectancyPct)+' · '+(p.stable?'stabil dua paruh':'tidak stabil dua paruh')).join('<br>')
  ||'tidak ada bucket tetap n>=20 yang layak diusulkan dari sampel ini; jangan paksa filter.')
 +'</div><pre>'+esc(data.analysisText||'')+'</pre>'
 +'<button type="button" onclick="copyAnalysis(this)">Salin analisis</button> <span id="analysisMsg" role="status" aria-live="polite" style="margin-left:8px;font-size:14px"></span>'
 +'<h3>Posisi terbuka</h3>'
 +((data.positions||[]).map(x=> '<div class="row"><b>$'+esc(x.symbol)+'</b> · skor '+(x.score??'–')+' · band '+esc(x.band||'–')+' · '+esc(x.conviction||'')+'<br>alasan agent: '+esc((x.agentReasons||[]).join(', ')||'–')+'<br>size '+f(x.sizeSol,4)+' SOL · biaya entry '+f(x.entryFeeSol,4)+' SOL · sell-probe '+f(x.sellProbeProceedsSol,4)+' SOL<br>return sekarang <b class="'+cls(x.lastReturnPct)+'">'+pct(x.lastReturnPct)+'</b> · nilai keluar bersih '+f(x.lastNetProceedsSol,4)+' SOL<br>dibuka '+new Date(x.openedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB · TP +30% · SL -20% · time-stop 24jam<br>CA'+caBox(x.mint)+'</div>').join('')||'<div class="row note">tidak ada posisi terbuka</div>')
 +'<h3>Antrean paper (prioritas skor)</h3>'
 +((data.queue||[]).map(q=>'<div class="line"><span><b>$'+esc(q.symbol)+'</b> · skor '+(q.score??'–')+' · band '+esc(q.band||'–')+' · percobaan '+q.attempts+'</span><span class="note">'+esc(q.reason||'')+'</span></div>').join('')||'<div class="row note">antrean kosong</div>')
 +'<h3>Order tertutup</h3>'
 +((data.orders||[]).map(o=>'<div class="row"><b>$'+esc(o.symbol)+'</b> · '+esc(o.closeReason)+' · skor '+(o.score??'–')+' · band '+esc(o.band||'–')+'<br>return <b class="'+cls(o.returnPct)+'">'+pct(o.returnPct)+'</b> · PnL <b class="'+cls(o.pnlSol)+'">'+sol(o.pnlSol)+'</b> · size '+f(o.sizeSol,4)+' SOL<br>dibuka '+new Date(o.openedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' · ditutup '+new Date(o.closedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB<br>CA'+caBox(o.mint)+'</div>').join('')||'<div class="row note">belum ada order tertutup</div>');
}
let copyManual=false,copyTimer=null,refreshPaused=false,resumeTimer=null;
function pauseRefresh(){refreshPaused=true;clearTimeout(resumeTimer)}
function resumeRefreshSoon(ms){clearTimeout(resumeTimer);resumeTimer=setTimeout(()=>{refreshPaused=false;load()},ms||3000)}
function caFocus(ta){pauseRefresh();setTimeout(()=>{try{ta.select();ta.setSelectionRange(0,ta.value.length)}catch(e){}},0)}
async function copyCa(btn){pauseRefresh();const text=btn.dataset.ca||'';const wrap=btn.parentNode;
 const msg=wrap?wrap.querySelector('.caMsg'):null;const ta=wrap?wrap.querySelector('.caText'):null;
 const done=()=>{btn.textContent='CA tersalin ✓';if(msg){msg.textContent='CA tersalin, siap ditempel.';msg.style.color='#4ade80'}
  setTimeout(()=>{btn.textContent='Salin CA'},2500);resumeRefreshSoon(3000)};
 if(window.isSecureContext&&navigator.clipboard&&navigator.clipboard.writeText){
  try{await navigator.clipboard.writeText(text);done();return}catch(e){}}
 if(fallbackCopy(text)){done();return}
 if(ta){ta.focus();ta.select();ta.setSelectionRange(0,ta.value.length)}
 if(msg){msg.textContent='Salin otomatis ditolak browser (HTTP). CA terpilih: tekan lama lalu Salin. Refresh dijeda.';msg.style.color='#fbbf24'}
 btn.textContent='Salin CA'}
function setCopyMsg(m,ok){const e=document.getElementById('copyMsg');e.textContent=m;e.style.color=ok?'#4ade80':'#fbbf24'}
function copyDone(b){b.textContent='Tersalin ✓';setCopyMsg('Keterangan tersalin, siap ditempel.',true);
 clearTimeout(copyTimer);copyTimer=setTimeout(()=>{b.textContent='Salin keterangan'},2500)}
function fallbackCopy(text){let ta=null;try{ta=document.createElement('textarea');ta.value=text;
 ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.opacity='0';ta.style.fontSize='16px';
 document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,text.length);
 return !!document.execCommand('copy')}catch(e){return false}
 finally{if(ta&&ta.parentNode)ta.parentNode.removeChild(ta)}}
async function copySummary(btn){if(!data||!data.summary){setCopyMsg('Data belum termuat.',false);return}
 const text=data.summary;
 if(window.isSecureContext&&navigator.clipboard&&navigator.clipboard.writeText){
  try{await navigator.clipboard.writeText(text);copyDone(btn);return}catch(e){}}
 if(fallbackCopy(text)){copyDone(btn);return}
 copyManual=true;document.getElementById('sumManual').style.display='';
 const ta=document.getElementById('sumText');ta.value=text;ta.focus();ta.select();ta.setSelectionRange(0,text.length);
 setCopyMsg('Salin otomatis ditolak browser (HTTP). Teks terpilih: tekan lama lalu Salin. Refresh dijeda.',false)}
async function copyAnalysis(btn){pauseRefresh();const text=data&&data.analysisText||'';
 const msg=document.getElementById('analysisMsg');
 const done=()=>{btn.textContent='Analisis tersalin ✓';if(msg){msg.textContent='Analisis tersalin, siap ditempel.';msg.style.color='#4ade80'}
  setTimeout(()=>{btn.textContent='Salin analisis'},2500);resumeRefreshSoon(3000)};
 if(!text){if(msg)msg.textContent='Data belum termuat.';return}
 if(window.isSecureContext&&navigator.clipboard&&navigator.clipboard.writeText){
  try{await navigator.clipboard.writeText(text);done();return}catch(e){}}
 if(fallbackCopy(text)){done();return}
 if(msg){msg.textContent='Salin otomatis ditolak browser (HTTP). Tekan lama teks analisis di atas lalu Salin. Refresh dijeda.';msg.style.color='#fbbf24'}}
function selectManual(){const ta=document.getElementById('sumText');ta.focus();ta.select();ta.setSelectionRange(0,ta.value.length)}
function closeManual(){copyManual=false;document.getElementById('sumManual').style.display='none';
 setCopyMsg('',true);if(data)document.getElementById('sum').textContent=data.summary;load()}
async function load(){if(refreshPaused||copyManual)return;try{data=await (await fetch('/api/state')).json();render();
 if(!copyManual)document.getElementById('sum').textContent=data.summary}catch(e){}}
async function resetData(){const v=document.getElementById('rst').value;
 const r=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirm:v})});
 if(!r.ok)alert('Reset ditolak: ketik RESET persis');load()}
setInterval(()=>{document.getElementById('clock').textContent=new Date().toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB';
 const u=document.getElementById('upd');if(u&&data)u.textContent=data.feed.lastCycleAt?Math.max(0,Math.round((Date.now()-data.feed.lastCycleAt)/1000))+' detik lalu (siklus terakhir)':'belum ada siklus'},1000);
load();setInterval(load,3000);
</script></body></html>`;

export function startMiniApp(getState, onReset, cfg, log = console.log) {
  const server = createServer(async (req, res) => { try {
    const pathname = new URL(req.url, 'http://miniapp').pathname;
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(MINIAPP_PAGE);
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(publicState(getState(), cfg)));
    }
    if (req.method === 'GET' && pathname === '/api/analysis') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(analysisText(getState()));
    }
    if (req.method === 'POST' && pathname === '/api/reset') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1024) { res.writeHead(413); return res.end('terlalu besar'); } }
      let confirm = null; try { confirm = JSON.parse(body).confirm; } catch {}
      if (confirm !== 'RESET') { res.writeHead(400); return res.end('ketik RESET'); }
      onReset();
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(405); res.end('read-only');
  } catch (e) {
    log(`[miniapp] error request: ${e.message}`);
    if (!res.headersSent) res.writeHead(500);
    res.end('error');
  } });
  server.on('error', (e) => log(`[miniapp] error server (bot lanjut tanpa Mini App): ${e.message}`));
  server.listen(cfg.ops.miniappPort, '0.0.0.0', () => log(`[miniapp] read-only http://0.0.0.0:${cfg.ops.miniappPort}/`));
  return server;
}
