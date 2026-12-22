import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './env.js';
loadDotEnv();
// Semua angka ada di config.json (akar proyek). Env hanya key/override ops.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export function loadConfig(path = join(ROOT, 'config.json')) {
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  validateConfig(cfg);
  if (process.env.MINIAPP_PORT?.trim()) {
    const port = Number(process.env.MINIAPP_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MINIAPP_PORT tidak valid');
    cfg.ops.miniappPort = port;
  }
  return cfg;
}
export function validateConfig(cfg) {
  const need = [
    ['play', 'minAgeHours'], ['play', 'minMarketCapUsd'], ['play', 'maxMarketCapUsd'],
    ['play', 'minPullbackPct'], ['play', 'maxPullbackPct'], ['play', 'minVolume24hUsd'],
    ['play', 'candleMinutes'], ['play', 'historyCandles'], ['play', 'supportWindowCandles'],
    ['play', 'supportTolerancePct'], ['play', 'supportMinTouches'], ['play', 'supportBouncePct'],
    ['play', 'relvolMin'], ['play', 'relvolMax'], ['play', 'cooldownHoursPerMint'],
    ['shadow', 'expanding2hMinRatio'],
    ['exit', 'takeProfitPct'], ['exit', 'stopLossPct'], ['exit', 'timeStopHours'], ['exit', 'positionPollSec'],
    ['trade', 'sizeSolPerTrade'], ['trade', 'maxOpenPositions'], ['trade', 'maxSlippageBps'],
    ['paper', 'capitalSol'], ['paper', 'residualCostPct'],
    ['discovery', 'rankPollSec'], ['discovery', 'shortlistMax'], ['discovery', 'klineChecksPerCycle'],
    ['discovery', 'cycleSec'], ['discovery', 'maxEntryDelayMin'], ['discovery', 'rankLimit'],
    ['discovery', 'prefilterMcMinUsd'], ['discovery', 'prefilterMcMaxUsd'],
    ['discovery', 'prefilterVolume24hMinUsd'], ['discovery', 'gmgnPacingMs'],
    ['discovery', 'klineCandles'], ['discovery', 'klineChunkCandles'],
    ['play', 'supportTouchGapCandles'], ['play', 'triggerLowTolerancePct'],
    ['play', 'triggerCloseMinPct'], ['play', 'triggerCloseMaxPct'],
    ['ops', 'miniappPort'], ['ops', 'heartbeatSec'], ['ops', 'httpTimeoutMs'],
    ['ops', 'maxEvaluatedKeys'], ['ops', 'maxStoredClosed'], ['ops', 'maxStoredSignals'],
  ];
  for (const [sec, key] of need) {
    if (!cfg?.[sec] || !Number.isFinite(Number(cfg[sec][key]))) throw new Error(`config.json: ${sec}.${key} wajib angka`);
  }
  const pos = [['discovery','cycleSec'],['discovery','rankPollSec'],['discovery','shortlistMax'],
    ['discovery','klineChecksPerCycle'],['play','candleMinutes'],['play','historyCandles'],
    ['trade','sizeSolPerTrade'],['trade','maxOpenPositions'],['paper','capitalSol'],['ops','miniappPort']];
  for (const [sec, key] of pos) if (!(Number(cfg[sec][key]) > 0)) throw new Error(`config.json: ${sec}.${key} wajib > 0`);
  if (cfg.play.minMarketCapUsd >= cfg.play.maxMarketCapUsd) throw new Error('config.json: MC min wajib < MC maks');
  if (cfg.play.relvolMin >= cfg.play.relvolMax) throw new Error('config.json: relvol min wajib < relvol maks');
  if (cfg.play.minPullbackPct >= cfg.play.maxPullbackPct) throw new Error('config.json: pullback min wajib < maks');
  if (cfg.discovery.maxEntryDelayMin >= cfg.play.candleMinutes) throw new Error('config.json: maxEntryDelayMin wajib < candleMinutes');
  // Rentang masuk akal: config korup tidak boleh membuat bot sibuk
  // (interval 0), exit terbalik, atau slice state aneh.
  const intPos = [['play','candleMinutes'],['play','historyCandles'],['play','supportWindowCandles'],
    ['play','supportMinTouches'],['play','supportTouchGapCandles'],['trade','maxOpenPositions'],
    ['discovery','shortlistMax'],['discovery','klineChecksPerCycle'],['discovery','rankLimit'],
    ['discovery','klineCandles'],['discovery','klineChunkCandles'],
    ['ops','miniappPort'],['ops','maxEvaluatedKeys'],['ops','maxStoredClosed'],['ops','maxStoredSignals']];
  for (const [sec, key] of intPos) {
    if (!Number.isInteger(Number(cfg[sec][key])) || Number(cfg[sec][key]) <= 0) {
      throw new Error(`config.json: ${sec}.${key} wajib bilangan bulat > 0`);
    }
  }
  if (cfg.ops.miniappPort > 65535) throw new Error('config.json: ops.miniappPort wajib <= 65535');
  if (!(cfg.ops.heartbeatSec > 0) || !(cfg.ops.httpTimeoutMs > 0)) throw new Error('config.json: ops.heartbeatSec/httpTimeoutMs wajib > 0');
  if (!(cfg.exit.takeProfitPct > 0) || !(cfg.exit.stopLossPct < 0) || !(cfg.exit.timeStopHours > 0)
    || !(cfg.exit.positionPollSec > 0)) throw new Error('config.json: exit TP>0, SL<0, time-stop/poll>0 wajib');
  if (!(cfg.paper.residualCostPct >= 0 && cfg.paper.residualCostPct < 100)) throw new Error('config.json: paper.residualCostPct wajib 0-100');
  if (!(cfg.trade.maxSlippageBps >= 0 && cfg.trade.maxSlippageBps <= 10000)) throw new Error('config.json: trade.maxSlippageBps wajib 0-10000');
  if (cfg.play.historyCandles < cfg.play.supportWindowCandles) throw new Error('config.json: historyCandles wajib >= supportWindowCandles');
  if (!(cfg.play.minAgeHours >= 0) || !(cfg.play.minVolume24hUsd >= 0)
    || !(cfg.play.cooldownHoursPerMint >= 0)) throw new Error('config.json: umur/vol24/cooldown tidak boleh negatif');
  // Discovery [Kita] budget kuota/jendela: limit rank maks 100 per
  // query (dokumentasi resmi GMGN), pacing tidak boleh menembus rate
  // bucket Free 5 unit/detik (rank bobot maks 3 -> jeda >=700ms
  // memberi headroom), semua shortlist harus tercek dalam satu siklus,
  // dan budget pacing nominal rank+kline wajib muat jendela entry.
  const d = cfg.discovery;
  if (!Array.isArray(d.rankQueries) || !d.rankQueries.length) throw new Error('config.json: discovery.rankQueries wajib array tidak kosong');
  for (const q of d.rankQueries) {
    if (!['1m', '5m', '1h', '6h', '24h'].includes(q?.interval)) throw new Error(`config.json: rankQueries interval tidak sah: ${q?.interval}`);
    if (!['volume', 'swaps', 'liquidity', 'marketcap', 'holders', 'holder_count', 'price', 'change', 'change1m', 'change5m', 'change1h', 'renowned_count', 'smart_degen_count', 'creation_timestamp', 'history_highest_market_cap', 'gas_fee'].includes(q?.orderBy || 'volume')) {
      throw new Error(`config.json: rankQueries orderBy tidak sah: ${q?.orderBy}`);
    }
    if (q?.direction && !['asc', 'desc'].includes(q.direction)) throw new Error(`config.json: rankQueries direction tidak sah: ${q.direction}`);
  }
  const queryKeys = d.rankQueries.map(q => `${q.interval}/${q.orderBy || 'volume'}/${q.direction || 'desc'}`);
  if (new Set(queryKeys).size !== queryKeys.length) throw new Error('config.json: rankQueries tidak boleh duplikat (buang kuota GMGN)');
  if (!(d.rankLimit >= 1 && d.rankLimit <= 100)) throw new Error('config.json: rankLimit wajib 1-100 (maks dokumentasi GMGN)');
  if (d.gmgnPacingMs < 700) throw new Error('config.json: gmgnPacingMs wajib >=700 (rate bucket Free GMGN 5 unit/detik, rank bobot maks 3)');
  if (d.shortlistMax > d.klineChecksPerCycle) throw new Error('config.json: shortlistMax wajib <= klineChecksPerCycle supaya semua shortlist tercek satu siklus');
  if (d.klineChunkCandles > 100) throw new Error('config.json: klineChunkCandles wajib <=100 (maks candle GMGN per request terbukti live)');
  if (d.klineCandles < cfg.play.historyCandles + 2) throw new Error('config.json: klineCandles wajib >= historyCandles+2 (riwayat + sinyal + entry)');
  const klineChunks = Math.ceil(d.klineCandles / d.klineChunkCandles);
  const budgetMs = (d.rankQueries.length + d.klineChecksPerCycle * klineChunks) * d.gmgnPacingMs;
  if (budgetMs > d.maxEntryDelayMin * 60_000) {
    throw new Error(`config.json: budget pacing discovery ${budgetMs}ms melebihi jendela entry ${d.maxEntryDelayMin} menit`);
  }
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
