// Hitung holders aktif on-chain: token account dengan amount > 0.
// Bukan totalHolders RugCheck (termasuk saldo nol) dan bukan
// holder_count GMGN (definisinya tidak terverifikasi balance>0).
// getProgramAccounts berat: hanya finalis lolos gerbang GMGN+volume,
// dicap per cycle di index.js. Data slice amount saja (offset 64,
// 8 byte u64 LE) supaya respons kecil.
import { CONFIG } from './config.js';

async function rpc(method, params, { rpcHttp = CONFIG.rpcHttp, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(rpcHttp, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${body.error.message || body.error.code}`);
  return body.result;
}
export function countActiveFromAccounts(accounts) {
  let active = 0;
  for (const a of accounts || []) {
    const data = a?.account?.data;
    const b64 = Array.isArray(data) ? data[0] : null;
    if (!b64) continue;
    const buf = Buffer.from(b64, 'base64');
    if (buf.length >= 8 && buf.readBigUInt64LE(0) > 0n) active += 1;
  }
  return active;
}
export async function fetchActiveHolders(mint, opts = {}) {
  const info = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }], opts);
  const programId = info?.value?.owner;
  if (!programId) throw new Error('mint tidak ditemukan on-chain');
  const accounts = await rpc('getProgramAccounts', [programId, {
    commitment: 'confirmed',
    encoding: 'base64',
    dataSlice: { offset: 64, length: 8 },
    filters: [{ memcmp: { offset: 0, bytes: mint } }],
  }], opts);
  if (!Array.isArray(accounts)) throw new Error('respons getProgramAccounts bukan array');
  return { activeHolders: countActiveFromAccounts(accounts), tokenAccounts: accounts.length, programId };
}
