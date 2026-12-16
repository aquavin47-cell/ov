// Baca aktivitas wallet AZ1S dari RPC publik: logsSubscribe mentions
// wallet (volume terukur 16 Des 2026: 1 pesan/20dtk saat sepi, hanya
// tx dia sendiri), lalu getTransaction untuk signature itu saja.
// Tidak ada RPC berbayar, tidak ada wallet/private key kita.
import { CONFIG } from './config.js';

// Parse satu tx: delta token milik wallet + delta SOL wallet.
// Buy: token bertambah, SOL keluar. Sell: token berkurang, SOL masuk.
// Harga fill dia = SOL bersih (di luar fee jaringan) / token.
export function parseWalletTx(tx, wallet = CONFIG.wallet) {
  if (!tx?.meta || tx.meta.err) return null;
  const keys = tx.transaction.message.accountKeys.map(k => typeof k === 'string' ? k : k.pubkey);
  const wi = keys.indexOf(wallet);
  if (wi < 0) return null;
  const feeSol = (tx.meta.fee || 0) / 1e9;
  const solDelta = (tx.meta.postBalances[wi] - tx.meta.preBalances[wi]) / 1e9;
  const bal = (list) => {
    const m = new Map();
    for (const b of list || []) if (b.owner === wallet) m.set(b.mint, Number(b.uiTokenAmount.uiAmount || 0));
    return m;
  };
  const pre = bal(tx.meta.preTokenBalances), post = bal(tx.meta.postTokenBalances);
  const events = [];
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    const before = pre.get(mint) || 0, after = post.get(mint) || 0, delta = after - before;
    if (Math.abs(delta) < 1e-9) continue;
    if (delta > 0) {
      const spentSol = -(solDelta + feeSol);
      if (spentSol > 0) events.push({ side: 'buy', mint, tokenDelta: delta, solAmount: spentSol, priceSolPerToken: spentSol / delta, hisBefore: before, hisAfter: after });
    } else {
      const gotSol = solDelta + feeSol;
      if (gotSol > 0) events.push({ side: 'sell', mint, tokenDelta: delta, solAmount: gotSol, priceSolPerToken: gotSol / -delta, hisBefore: before, hisAfter: after, sellFraction: before > 0 ? Math.min(1, -delta / before) : 1 });
    }
  }
  return { signature: tx.transaction.signatures[0], blockTime: tx.blockTime || null, feeSol, events };
}

export async function fetchTx(signature, { rpcHttp = CONFIG.rpcHttp, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(rpcHttp, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${body.error.message || body.error.code}`);
  return body.result;
}

// Stream dengan reconnect + watchdog diam. onSignature(sig, receivedAt).
export function startWalletStream(onSignature, { log = console.log, wsUrl = CONFIG.rpcWs, wallet = CONFIG.wallet } = {}) {
  let ws = null, closed = false, reconnectMs = 2000, lastMsgAt = Date.now(), stats = { messages: 0, bytes: 0, reconnects: 0, connectedAt: null };
  function connect() {
    if (closed) return;
    try { ws = new WebSocket(wsUrl); } catch (e) { log('[stream] gagal buat WebSocket:', e.message); return schedule(); }
    ws.onopen = () => {
      reconnectMs = 2000; lastMsgAt = Date.now(); stats.connectedAt = Date.now();
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [wallet] }, { commitment: 'confirmed' }] }));
      log(`[stream] logsSubscribe mentions AZ1S tersambung ${wsUrl} (RPC publik, hanya tx dia)`);
    };
    ws.onmessage = (e) => {
      lastMsgAt = Date.now(); stats.messages += 1; stats.bytes += String(e.data).length;
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      const v = msg?.params?.result?.value;
      if (v?.signature && !v.err) onSignature(v.signature, Date.now());
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
    ws.onclose = () => { if (!closed) schedule(); };
  }
  function schedule() {
    stats.reconnects += 1;
    setTimeout(connect, reconnectMs);
    reconnectMs = Math.min(60_000, reconnectMs * 2);
  }
  // Watchdog: stream setengah mati (tidak ada pesan sama sekali, termasuk
  // balasan subscribe) >5 menit -> sambung ulang.
  const watchdog = setInterval(() => {
    if (!closed && Date.now() - lastMsgAt > 5 * 60_000 && stats.messages > 0) {
      log('[stream] diam >5 menit, sambung ulang');
      lastMsgAt = Date.now();
      try { ws?.close(); } catch {}
    }
  }, 30_000);
  connect();
  return { stats: () => ({ ...stats, lastMsgAt }), stop() { closed = true; clearInterval(watchdog); try { ws?.close(); } catch {} } };
}
