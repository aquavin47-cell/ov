import { createServer } from 'node:http';
import { CONFIG } from './config.js';
import { stats } from './paper.js';

// Mini App read-only + reset ketik RESET. Badge PAPER, tanpa tombol live.
export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const fmt = (n, d = 4) => n == null ? '–' : Number(n).toFixed(d).replace('.', ',');
const pct = (n) => n == null ? '–' : `${n >= 0 ? '+' : ''}${fmt(n, 2)}%`;

// Format usulan/sinyal wajib [User]: ticker+CA, MC, liquidity, age,
// top10%, dev%, bundlers%, volume15menit, alasan lolos filter+trigger,
// rencana exit TP1+35 jual50 TP2+70 jual30 sisa trailing hard SL-22.
export function exitPlanText() {
  return `TP1 +35% jual 50%, TP2 +70% jual 30%, sisa trailing ${CONFIG.trailPct}% [Kita], hard SL ${CONFIG.stopLossPct}%, time-stop ${CONFIG.maxHoldMin / 60} jam [Kita]`;
}
const ratePct = (v) => v == null ? '–' : `${(v * 100).toFixed(1).replace('.', ',')}%`;
const ageText = (ageMin) => ageMin == null ? '–' : ageMin >= 1440 ? `${(ageMin / 1440).toFixed(1).replace('.', ',')} hari` : ageMin >= 60 ? `${(ageMin / 60).toFixed(1).replace('.', ',')} jam` : `${Math.round(ageMin)} mnt`;
export function formatSignalText(x) {
  const alasan = x.opened
    ? (x.reason || 'lolos filter+trigger')
    : `tidak dibuka: ${(x.reasons || []).join(', ') || '-'}${x.reason ? ` · ${x.reason}` : ''}`;
  return [
    `${x.symbol} ${x.mint}${x.opened ? ` · DIBUKA paper size ${x.sizeSol ?? CONFIG.sizeSol} SOL` : ''}`,
    `MC $${Math.round(x.marketCapUsd || 0)} · liquidity $${Math.round(x.liquidityUsd || 0)} · age ${ageText(x.ageMin)} · top10 ${ratePct(x.top10Rate)} · dev ${ratePct(x.devRate)} · bundlers ${ratePct(x.bundlerRate)} · volume15m ${x.trigger?.volume15mUsd == null ? 'tidak terukur' : '$' + Math.round(x.trigger.volume15mUsd)}`,
    `alasan: ${alasan}`,
    `rencana exit: ${exitPlanText()}`,
  ].join('\n');
}
export function positionSignal(p) {
  return {
    symbol: p.symbol, mint: p.mint, opened: true, sizeSol: p.sizeSol,
    marketCapUsd: p.entry.marketCapUsd, liquidityUsd: p.entry.liquidityUsd,
    ageMin: p.entry.createdAt ? (p.openedAt - p.entry.createdAt) / 60000 : null,
    top10Rate: p.entry.top10Rate, devRate: p.entry.devRate, bundlerRate: p.entry.bundlerRate,
    trigger: p.entry.trigger, reason: p.entry.reason,
  };
}

export function summaryText(state, ts = Date.now()) {
  const s = stats(state);
  const when = new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const f = state.feed || {};
  const funnel = f.lastFunnel;
  const rejects = funnel ? Object.entries(funnel.rejects || {}).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([k,v])=>`${k}=${v}`).join(', ') : '-';
  return [
    `Overlap Filter MC100k PAPER — ${when} WIB`,
    `Saldo paper: ${fmt(state.balanceSol)} SOL · modal paper ${fmt(state.paperCapitalSol)} SOL · PnL total ${fmt(state.realizedPnlSol)} SOL · hari ini ${fmt(state.pnlTodaySol)} SOL (${state.tradesToday} trade)`,
    `Trade tertutup: ${s.closed} (menang ${s.wins} / kalah ${s.losses}) · WR ${s.wr == null ? '–' : fmt(s.wr, 1) + '%'}`,
    `Expectancy: ${pct(s.expectancyPct)}/trade · median ${pct(s.medianPct)}${s.withoutTop3Pct != null ? ` · tanpa 3 terbaik ${pct(s.withoutTop3Pct)}` : ''}`,
    `Posisi terbuka: ${state.open.length} · sinyal hari ini: ${state.signalsToday}`,
    funnel ? `Corong siklus terakhir: discovery ${funnel.discovery} · dievaluasi ${funnel.evaluated} · cek trigger ${funnel.triggerChecked || 0} · lolos ${funnel.passed} · dibuka ${funnel.opened} · tolak terbanyak: ${rejects || '-'}` : 'Corong siklus terakhir: belum ada',
    `GMGN: rank request ${f.gmgn?.rankRequests || 0} · kline trigger ${f.gmgn?.klineRequests || 0} · terlihat ${f.gmgn?.seen || 0} · rate limited ${f.gmgn?.rateLimited || 0}${f.gmgn?.cooldownRemainingSec ? ` · cooldown ${f.gmgn.cooldownRemainingSec}dtk` : ''}${f.lastError ? ` · error terakhir ${f.lastError}` : ''}`,
    ...state.open.map(p => `Usulan/posisi:\n${formatSignalText(positionSignal(p))}`),
    ...(state.signals.length ? [`Sinyal terakhir:\n${[...state.signals].slice(-5).reverse().map(formatSignalText).join('\n---\n')}`] : []),
    `Fill quote Jupiter: ${f.jupiter?.ok || 0} sah, ${f.jupiter?.failed || 0} gagal${f.jupiter?.lastError ? `, error terakhir ${f.jupiter.lastError}` : ''} · PnL dari proceeds quote`,
    `Kesiapan live: BELUM SIAP LIVE (filter baru belum terbukti; approval user wajib sebelum buy/sell live, jalur live tidak dibangun)`,
    `Catatan: dry-run paper filter user MC $100k-1,5M, liquidity >=$50k, age >=30mnt, top10 <=32%, dev <=5%, bundlers <=15%, trigger volume15m >=$6k + harga tidak turun >12%/10mnt + aktivitas beli berjalan (proksi volume terarah 5mnt [Kita]), tidak terukur ditolak, size ${CONFIG.sizeSol} SOL maks ${CONFIG.maxPositions}, TP1 +35% jual 50% + TP2 +70% jual 30% + sisa trailing ${CONFIG.trailPct}% [Kita], SL ${CONFIG.stopLossPct}%, time-stop ${CONFIG.maxHoldMin / 60} jam [Kita], net sesudah biaya sisa ${CONFIG.quoteResidualCostPct}%, bukan uang sungguhan.`,
  ].join('\n');
}
export function publicState(state, ts = Date.now()) {
  return {
    mode: 'PAPER', updatedAt: ts, balanceSol: state.balanceSol,
    paperCapitalSol: state.paperCapitalSol, realizedPnlSol: state.realizedPnlSol,
    pnlTodaySol: state.pnlTodaySol, tradesToday: state.tradesToday, signalsToday: state.signalsToday,
    feed: state.feed, stats: stats(state),
    open: state.open.map(p => ({ ...p, ageSec: Math.round((ts - p.openedAt) / 1000) })),
    closed: [...state.closed].slice(-100).reverse(),
    signals: [...state.signals].slice(-50).reverse(),
    summary: summaryText(state, ts),
  };
}
export const MINIAPP_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Overlap Filter MC100k</title>
<style>body{font-family:system-ui;background:#0b0f17;color:#e8edf5;margin:0;padding:16px}
.badge{background:#14532d;color:#bbf7d0;padding:2px 10px;border-radius:99px;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.card{background:#141b29;border-radius:14px;padding:14px}.card small{color:#93a4bd}
.card b{font-size:22px;display:block;margin-top:4px}
button{background:#1d2739;color:#e8edf5;border:0;border-radius:99px;padding:8px 18px}
button.on{background:#2563eb}pre{white-space:pre-wrap;background:#141b29;padding:14px;border-radius:14px}
.row{background:#141b29;border-radius:12px;padding:10px 14px;margin:8px 0;font-size:14px;word-break:break-all}
.pos{color:#4ade80}.neg{color:#f87171}input{background:#141b29;color:#fff;border:1px solid #334155;border-radius:8px;padding:8px}</style>
</head><body>
<h2 style="display:inline">Overlap Filter MC100k</h2> <span class="badge">PAPER</span>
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
function render(){ if(!data)return; const s=data.stats; const fn=data.feed.lastFunnel;
 document.getElementById('dash').innerHTML='<div class="grid">'
 +card('Saldo paper',f(data.balanceSol)+' SOL')+card('PnL hari ini',f(data.pnlTodaySol)+' SOL')
 +card('Trade tertutup',s.closed+' · WR '+(s.wr==null?'–':f(s.wr,1)+'%'))
 +card('Expectancy',pc(s.expectancyPct)+'/trade')
 +card('Posisi terbuka',data.open.length)+card('Sinyal hari ini',data.signalsToday)+'</div>'
 +'<h3>Corong discovery</h3><div class="row">'+(fn?('discovery '+fn.discovery+' · dievaluasi '+fn.evaluated+' · cek trigger '+(fn.triggerChecked||0)+' · lolos '+fn.passed+' · dibuka '+fn.opened+'<br>tolak: '+esc(Object.entries(fn.rejects||{}).map(([k,v])=>k+'='+v).join(', ')||'-')):'belum ada siklus')
   +'<br>GMGN rank '+data.feed.gmgn.rankRequests+' request · kline trigger '+(data.feed.gmgn.klineRequests||0)
   +(data.feed.lastError?'<br><span class="neg">error terakhir: '+esc(data.feed.lastError)+'</span>':'')+'</div>'
 +'<h3>Posisi terbuka</h3>'+(data.open.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.mint)
   +'<br>MC entry $'+f(p.entry.marketCapUsd,0)+' · liq $'+f(p.entry.liquidityUsd,0)
   +' · top10 '+f(p.entry.top10Rate*100,1)+'% · dev '+f(p.entry.devRate*100,1)+'% · bundler '+f(p.entry.bundlerRate*100,1)+'%'
   +'<br>alasan: '+esc(p.entry.reason||'lolos filter user')+' · size '+p.sizeSol+' SOL'
   +'<br>exit plan TP1 +35% jual 50%, TP2 +70% jual 30%, SL -22%'
   +' · umur posisi '+p.ageSec+'dtk · multiple '+f(p.lastMultiple,2)+'x peak '+f(p.peakMultiple,2)+'x'
   +'<br>TP1 '+(p.tp1Done?'sudah':'belum')+' · TP2 '+(p.tp2Done?'sudah':'belum')+' · sell parsial '+p.sells.length
   +(p.exitPending?'<br><span class="neg">exit pending '+esc(p.exitPending.reason)+': '+esc(p.exitPending.error)+'</span>':'')+'</div>').join('')||'<div class="row">belum ada</div>');
 document.getElementById('orders').innerHTML='<h3>Open</h3>'
 +(data.open.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.mint)
   +'<br>MC $'+f(p.entry.marketCapUsd,0)+' · liq $'+f(p.entry.liquidityUsd,0)
   +' · top10 '+f(p.entry.top10Rate*100,1)+'% · dev '+f(p.entry.devRate*100,1)+'% · bundler '+f(p.entry.bundlerRate*100,1)+'%'
   +' · multiple '+f(p.lastMultiple,2)+'x</div>').join('')||'<div class="row">belum ada</div>')
 +'<h3>Closed</h3>'+(data.closed.map(p=>'<div class="row"><b>'+esc(p.symbol)+'</b> '+esc(p.exitReason)
   +' · <span class="'+cls(p.netPct)+'">'+pc(p.netPct)+'</span> · '+f(p.pnlSol)+' SOL · hold '+p.holdSec+'dtk · peak '+f(p.peakMultiple,2)+'x</div>').join('')||'<div class="row">belum ada</div>')
 +'<h3>Sinyal terakhir</h3>'+data.signals.map(x=>'<div class="row"><b>'+esc(x.symbol)+'</b> '+esc(x.mint)
   +(x.opened?' · DIBUKA paper size '+x.sizeSol+' SOL':'')
   +'<br>MC $'+f(x.marketCapUsd,0)+' · liquidity $'+f(x.liquidityUsd,0)+' · age '+(x.ageMin==null?'–':f(x.ageMin,0)+' mnt')
   +' · top10 '+(x.top10Rate==null?'–':f(x.top10Rate*100,1)+'%')
   +' · dev '+(x.devRate==null?'–':f(x.devRate*100,1)+'%')
   +' · bundlers '+(x.bundlerRate==null?'–':f(x.bundlerRate*100,1)+'%')
   +' · volume15m '+(!x.trigger||x.trigger.volume15mUsd==null?'tidak terukur':'$'+f(x.trigger.volume15mUsd,0))
   +'<br>alasan: '+esc(x.opened?(x.reason||'lolos filter+trigger'):'tidak dibuka: '+((x.reasons||[]).join(', ')||'-'))
   +'<br>rencana exit: TP1 +35% jual 50%, TP2 +70% jual 30%, sisa trailing 20% [Kita], hard SL -22%, time-stop 12 jam [Kita]</div>').join('');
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
  server.listen(cfg.miniappPort, '0.0.0.0', () => log(`[miniapp] read-only http://0.0.0.0:${cfg.miniappPort}/`));
  return server;
}
