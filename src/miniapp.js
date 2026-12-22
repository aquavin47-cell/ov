import { createServer } from 'node:http';
// Mini App read-only + reset ketik RESET. Badge ALERT SAJA, tanpa
// entry/posisi/tombol live. Keterangan siap salin fallback HTTP
// (textarea + execCommand, refresh dijeda saat salin manual).
import { outcomeStats } from './outcome.js';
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
    `👀 WATCH ONLY · Alpha Feed · ${a.conviction || ''}`,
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
    `Jupiter organic ${a.jupiter ? fmt(a.jupiter.organicScore, 1) : 'tidak terindeks/tidak terukur'} · organicVol1h ${a.jupiter?.organicVolumeShare1hPct == null ? 'tidak terukur' : fmt(a.jupiter.organicVolumeShare1hPct, 1) + '%'} · organicBuyers1h ${fmt(a.jupiter?.numOrganicBuyers1h)}/${fmt(a.jupiter?.numTraders1h)}`,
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
  const rejects = Object.entries(c.rejects || {}).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([k, v]) => `${k}=${v}`).join(', ');
  const os = outcomeStats(state.alerts, cfg);
  const pct = (v) => v == null ? '–' : (v >= 0 ? '+' : '') + fmt(v, 1) + '%';
  const lines = [
    `Early Signal Alpha Feed — ${when} WIB · WATCH ONLY ALERT SAJA tanpa entry/posisi`,
    `Hasil alert [Kita, kotor sebelum biaya, snapshot siklus, horizon ${cfg.ops.outcomeHorizonHours}jam]: tersimpan ${os.total} · berjalan ${os.berjalan} · selesai ${os.resolved} (TP +${cfg.ops.outcomeTpPct}% dulu ${os.tp}, SL ${cfg.ops.outcomeSlPct}% dulu ${os.sl}, selesai 24jam ${os.selesai}, tutup basi ${os.staleClose}) · tidak terukur ${os.tidakTerukur} · expectancy kotor ${pct(os.expectancyGrossPct)}/alert selesai · median ${pct(os.medianFinalPct)}`,
    `Denominator: siklus ${c.cycles} · discovery terlihat ${c.discoverySeen} · unik ${c.uniqueSeen} · shortlist ${c.shortlisted} · info dicek ${c.infoChecked} (gagal ${c.infoFailed}, cache ${c.infoCached}, dilewati cooldown ${c.infoSkippedCooldown}) · Jupiter dicek ${c.jupiterChecked || 0} (gagal ${c.jupiterFailed || 0}, tidak terindeks ${c.jupiterNotFound || 0}) · dievaluasi ${c.evaluated} · gerbang lolos ${c.gatePassed} · alert ${c.alerts} · alert tertahan cooldown ${c.alertCooldownSkipped} · terlewat cap ${c.capSkipped}`,
    `Status: ${f.status || '-'}`,
    `Tolak terbanyak: ${rejects || '-'}`,
    `Feed: GMGN ${f.gmgnEnabled ? 'aktif' : 'mati (' + (f.gmgnReason || '-') + ')'} · discovery ${f.discoveryRequests} request · info ${f.infoRequests} · security ${f.securityRequests} · 429 ${f.rateLimited}${f.cooldownSec ? ` · cooldown ${f.cooldownSec}dtk (${f.cooldownReason || '-'})` : ''} · Jupiter ${f.jupiterRequests || 0} request batch (${f.jupiterKeyPresent ? 'key ada' : 'keyless'})${f.jupiterCooldownSec ? ` cooldown ${f.jupiterCooldownSec}dtk` : ''}${f.lastError ? ` · error terakhir ${f.lastError}` : ''}${f.lastNotice ? ` · catatan ${f.lastNotice}` : ''}`,
    `Definisi baru [Kita] mengganti total bot narasi: early band umur ${cfg.gate.minAgeMin}mnt-${cfg.gate.maxAgeHours}jam, MC $${fmt(cfg.gate.minMarketCapUsd)}-$${fmt(cfg.gate.maxMarketCapUsd)}, likuiditas>=$${fmt(cfg.gate.minLiquidityUsd)}, holder>=${cfg.gate.minHolders}, volume hidup vol5m>=$${fmt(cfg.gate.minVolume5mUsd)} swaps5m>=${cfg.gate.minSwaps5m} vol1h>=$${fmt(cfg.gate.minVolume1hUsd)} swaps1h>=${cfg.gate.minSwaps1h} buy+sell>0; gerbang fatal honeypot/can_not_sell/blacklist/wash/mint-freeze belum renounced/Jupiter isSus/authority aktif; sampah non-fatal penalti skor+risk flag; skor [Kita] momentum30+likuiditas20+holder/smart20+safety30, alert skor>=${cfg.gate.minScore}, WATCH ONLY semua skor. Bukan skor proprietary/label smart money Degen Hunter.`,
    ...(state.alerts.length
      ? [`Alert terakhir:\n${[...state.alerts].slice(-10).reverse().map(alertLine).join('\n')}`]
      : ['Alert terakhir: belum ada']),
    'Bukan rekomendasi beli. Tidak ada entry, posisi, wallet, signing, atau swap di bot ini.',
  ];
  return lines.join('\n');
}
export function publicState(state, cfg, ts = Date.now()) {
  return {
    mode: 'ALERT', updatedAt: ts, counters: state.counters, feed: state.feed,
    alerts: [...state.alerts].slice(-100).reverse(),
    summary: summaryText(state, cfg, ts),
  };
}
export const MINIAPP_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Early Signal Alpha Feed</title>
<style>body{font-family:system-ui;background:#0b0f17;color:#e8edf5;margin:0;padding:16px}
.badge{background:#14532d;color:#bbf7d0;padding:2px 10px;border-radius:99px;font-size:13px}
.warn{background:#713f12;color:#fde68a;padding:2px 10px;border-radius:99px;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.card{background:#141b29;border-radius:14px;padding:14px}.card small{color:#93a4bd}
.card b{font-size:20px;display:block;margin-top:4px}
button{background:#1d2739;color:#e8edf5;border:0;border-radius:99px;padding:8px 18px}
pre{white-space:pre-wrap;background:#141b29;padding:14px;border-radius:14px}
.row{background:#141b29;border-radius:12px;padding:10px 14px;margin:8px 0;font-size:14px;word-break:break-all}
.note{color:#93a4bd}.neg{color:#f87171}input{background:#141b29;color:#fff;border:1px solid #334155;border-radius:8px;padding:8px}
a{color:#93c5fd}.caWrap{margin-top:6px}.caText{width:100%;box-sizing:border-box;background:#0b0f17;color:#e8edf5;border:1px solid #334155;border-radius:10px;padding:10px;font-size:16px;line-height:1.4;word-break:break-all;user-select:text;-webkit-user-select:text;resize:none}.copyCaBtn{margin-top:8px;min-height:44px;font-size:15px}.caMsg{margin-left:8px;font-size:14px}</style>
</head><body>
<h2 style="display:inline">Early Signal</h2> <span class="badge">WATCH ONLY</span> <span class="warn">ALPHA FEED · TANPA ENTRY</span>
<span id="clock" style="float:right;color:#93a4bd"></span>
<div id="dash"></div>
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
let data=null;
const f=(n,d=0)=>n==null?'–':Number(n).toLocaleString('id-ID',{maximumFractionDigits:d,minimumFractionDigits:d});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function card(l,v){return '<div class="card"><small>'+l+'</small><b>'+v+'</b></div>'}
function render(){ if(!data)return; const c=data.counters;
 document.getElementById('dash').innerHTML='<div class="grid">'
 +card('Alert',c.alerts)+card('Dievaluasi',c.evaluated)
 +card('Discovery unik',c.uniqueSeen)+card('Siklus',c.cycles)+'</div>'
 +'<h3>Denominator</h3><div class="row">discovery terlihat '+c.discoverySeen+' · unik '+c.uniqueSeen
 +' · shortlist '+c.shortlisted+' · info dicek '+c.infoChecked+' (gagal '+c.infoFailed+', cache '+c.infoCached+', cooldown '+c.infoSkippedCooldown+')'
 +' · Jupiter dicek '+(c.jupiterChecked||0)+' (tidak terindeks '+(c.jupiterNotFound||0)+') · dievaluasi '+c.evaluated+' · gerbang lolos '+c.gatePassed+' · alert '+c.alerts
 +' · tertahan cooldown '+c.alertCooldownSkipped+' · terlewat cap '+c.capSkipped
 +'<br>status: '+esc(data.feed.status||'-')
 +'<br>tolak: '+esc(Object.entries(c.rejects||{}).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([k,v])=>k+'='+v).join(', ')||'-')
 +'<br>feed GMGN '+(data.feed.gmgnEnabled?'aktif':'mati')+' · discovery '+data.feed.discoveryRequests+' · info '+data.feed.infoRequests+' · security '+data.feed.securityRequests+' · Jupiter '+(data.feed.jupiterRequests||0)+' request batch ('+(data.feed.jupiterKeyPresent?'key ada':'keyless')+')'
 +(data.feed.cooldownSec?'<br><span class="note">cooldown GMGN '+data.feed.cooldownSec+'dtk ('+esc(data.feed.cooldownReason||'-')+'), nol request</span>':'')
 +(data.feed.lastNotice?'<br><span class="note">catatan: '+esc(data.feed.lastNotice)+'</span>':'')
 +(data.feed.lastError?'<br><span class="neg">error terakhir: '+esc(data.feed.lastError)+'</span>':'')+'</div>'
 +'<h3>Alpha Feed · EARLY Signal</h3>'+(data.alerts.map(a=>{const m=a.metrics;const age=m.ageMin==null?'tidak terukur':m.ageMin<60?m.ageMin+'m':Math.floor(m.ageMin/60)+'j '+(m.ageMin%60)+'m';const yn=v=>v==null?'tidak terukur':v?'Yes':'No';return '<div class="row">🟣 <b>EARLY Signal · SOL</b><br><b>$'+esc(a.symbol)+'&nbsp; '+a.score.total+'/100</b> [Kita]<br>👀 WATCH ONLY · Alpha Feed · '+esc(a.conviction||'')+'<br><br>🎯 First Early Catch<br>💰 MCap $'+f(m.marketCapUsd)+'<br>💵 Price '+(m.priceUsd==null?'tidak terukur':'$'+Number(m.priceUsd).toLocaleString('en-US',{maximumSignificantDigits:6}))+'<br>💧 Liquidity $'+f(m.liquidityUsd)+'<br>🕐 Detected '+new Date(a.at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB<br>⏳ Token age '+age+'<br><br>🧠 Smart Money <span class="note">(GMGN wallet tags)</span><br>Smart wallets '+(m.smartWallets==null&&m.renownedWallets==null?'tidak terukur':f((m.smartWallets||0)+(m.renownedWallets||0)))+'<br>Buy pressure '+(m.buyPressurePct==null?'tidak terukur':f(m.buyPressurePct)+'%')+'<br>Scan volume $'+f(m.scanVolumeUsd)+' (1h)<br><br>🛡️ Risk Analysis<br>Risk '+esc(a.risk&&a.risk.level||'tidak terukur')+' · Snipers '+(a.risk&&a.risk.snipers!=null?f(a.risk.snipers):'tidak terukur')+'<br>Insider '+yn(a.risk&&a.risk.insider)+' · Bundled '+yn(a.risk&&a.risk.bundled)+'<br><span class="note">skor momentum '+a.score.parts.momentum+'/30 · likuiditas '+a.score.parts.likuiditas+'/20 · holder/smart '+a.score.parts.holderSmart+'/20 · safety '+a.score.parts.safety+'/30</span><br>holder '+f(m.holders)+' · bundler '+f(m.bundlerPct,1)+'% · top10 '+f(m.top10Pct,1)+'% · dev '+f(m.devPct,1)+'% · bot '+f(m.botDegenCount)+' ('+f(m.botDegenPct,1)+'%) · wash '+(m.isWashTrading==null?'tidak terukur':m.isWashTrading?'YA':'tidak')+'<br>Jupiter organic '+(a.jupiter?f(a.jupiter.organicScore,1):'tidak terindeks/tidak terukur')+'<br><br>📜 Thesis<br>🟣 '+esc(a.thesis||'Momentum belum terkonfirmasi.')+'<br>hasil: '+esc(!a.outcome||a.outcome.status==='tidak_terukur'?'tidak terukur':a.outcome.status+' '+(a.outcome.finalPct==null?'':(a.outcome.finalPct>=0?'+':'')+f(a.outcome.finalPct,1)+'%'))+'<br><br>CA<br><div class="caWrap"><textarea class="caText" readonly rows="2" aria-label="Contract address" onfocus="caFocus(this)" onpointerdown="pauseRefresh()" ontouchstart="pauseRefresh()" onselect="pauseRefresh()" onblur="resumeRefreshSoon(1500)">'+esc(a.mint)+'</textarea><button type="button" class="copyCaBtn" data-ca="'+esc(a.mint)+'" onclick="copyCa(this)">Salin CA</button><span class="caMsg" role="status" aria-live="polite"></span></div></div>'}).join('')
   ||'<div class="row">belum ada alert</div>');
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
