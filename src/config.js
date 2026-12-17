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
    ['play', 'minAgeHours'], ['play', 'minMarketCapUsd'], ['play', 'minVolume24hUsd'],
    ['play', 'candleMinutes'], ['play', 'historyCandles'], ['play', 'cooldownHoursPerMint'],
    ['play', 'ema1Short'], ['play', 'ema1Long'], ['play', 'ema2Short'], ['play', 'ema2Long'],
    ['play', 'nearEmaPct'], ['play', 'slopeCandles'], ['play', 'minSlopeEma25Pct'],
    ['play', 'minReturn24hPct'], ['play', 'maxDrawdownFromHigh24Pct'],
    ['play', 'stochRsiPeriod'], ['play', 'stochPeriod'], ['play', 'stochK'], ['play', 'stochD'],
    ['play', 'stochBottomMax'], ['play', 'stochBottomingKMax'],
    ['sampah', 'maxDevPct'], ['sampah', 'maxBundlerPct'], ['sampah', 'maxTop10Pct'], ['sampah', 'minHolders'],
    ['exit', 'takeProfitPct'], ['exit', 'stopLossPct'], ['exit', 'timeStopHours'],
    ['exit', 'positionPollSec'], ['exit', 'rsiPeakMin'],
    ['trade', 'sizeSolPerTrade'], ['trade', 'maxOpenPositions'], ['trade', 'maxSlippageBps'],
    ['paper', 'capitalSol'], ['paper', 'residualCostPct'],
    ['discovery', 'rankPollSec'], ['discovery', 'shortlistMax'], ['discovery', 'checksPerCycle'],
    ['discovery', 'cycleSec'], ['discovery', 'maxEntryDelayMin'], ['discovery', 'rankLimit'],
    ['discovery', 'gmgnPacingMs'], ['discovery', 'klineCandles'], ['discovery', 'klineChunkCandles'],
    ['ops', 'miniappPort'], ['ops', 'heartbeatSec'], ['ops', 'httpTimeoutMs'],
    ['ops', 'maxEvaluatedKeys'], ['ops', 'maxStoredClosed'], ['ops', 'maxStoredSignals'],
  ];
  for (const [sec, key] of need) {
    if (!cfg?.[sec] || !Number.isFinite(Number(cfg[sec][key]))) throw new Error(`config.json: ${sec}.${key} wajib angka`);
  }
  const intPos = [['play', 'candleMinutes'], ['play', 'historyCandles'], ['play', 'ema1Short'],
    ['play', 'ema1Long'], ['play', 'ema2Short'], ['play', 'ema2Long'], ['play', 'slopeCandles'],
    ['play', 'stochRsiPeriod'], ['play', 'stochPeriod'], ['play', 'stochK'], ['play', 'stochD'],
    ['sampah', 'minHolders'], ['trade', 'maxOpenPositions'],
    ['discovery', 'shortlistMax'], ['discovery', 'checksPerCycle'], ['discovery', 'rankLimit'],
    ['discovery', 'klineCandles'], ['discovery', 'klineChunkCandles'],
    ['ops', 'miniappPort'], ['ops', 'maxEvaluatedKeys'], ['ops', 'maxStoredClosed'], ['ops', 'maxStoredSignals']];
  for (const [sec, key] of intPos) {
    if (!Number.isInteger(Number(cfg[sec][key])) || Number(cfg[sec][key]) <= 0) {
      throw new Error(`config.json: ${sec}.${key} wajib bilangan bulat > 0`);
    }
  }
  if (!(cfg.play.ema1Short < cfg.play.ema1Long && cfg.play.ema1Long <= cfg.play.ema2Short
    && cfg.play.ema2Short < cfg.play.ema2Long)) throw new Error('config.json: urutan EMA wajib short<long');
  if (cfg.play.historyCandles < cfg.play.ema2Long) throw new Error('config.json: historyCandles wajib >= EMA terpanjang');
  if (cfg.discovery.maxEntryDelayMin >= cfg.play.candleMinutes) throw new Error('config.json: maxEntryDelayMin wajib < candleMinutes');
  if (cfg.ops.miniappPort > 65535) throw new Error('config.json: ops.miniappPort wajib <= 65535');
  if (!(cfg.ops.heartbeatSec > 0) || !(cfg.ops.httpTimeoutMs > 0)) throw new Error('config.json: ops.heartbeatSec/httpTimeoutMs wajib > 0');
  if (!(cfg.exit.takeProfitPct > 0) || !(cfg.exit.stopLossPct < 0) || !(cfg.exit.timeStopHours > 0)
    || !(cfg.exit.positionPollSec > 0) || !(cfg.exit.rsiPeakMin > 0 && cfg.exit.rsiPeakMin <= 100)) {
    throw new Error('config.json: exit TP>0, SL<0, time-stop/poll>0, rsiPeakMin 0-100 wajib');
  }
  if (!(cfg.paper.capitalSol > 0) || !(cfg.trade.sizeSolPerTrade > 0)) throw new Error('config.json: modal/size wajib > 0');
  if (!(cfg.paper.residualCostPct >= 0 && cfg.paper.residualCostPct < 100)) throw new Error('config.json: paper.residualCostPct wajib 0-100');
  if (!(cfg.trade.maxSlippageBps >= 0 && cfg.trade.maxSlippageBps <= 10000)) throw new Error('config.json: trade.maxSlippageBps wajib 0-10000');
  for (const k of ['maxDevPct', 'maxBundlerPct', 'maxTop10Pct']) {
    if (!(cfg.sampah[k] >= 0 && cfg.sampah[k] <= 100)) throw new Error(`config.json: sampah.${k} wajib 0-100`);
  }
  if (!(cfg.play.minAgeHours >= 0) || !(cfg.play.minMarketCapUsd > 0)
    || !(cfg.play.minVolume24hUsd >= 0) || !(cfg.play.cooldownHoursPerMint >= 0)
    || !(cfg.play.nearEmaPct > 0)) throw new Error('config.json: umur/MC/vol24/cooldown/dekat EMA tidak sah');
  if (!(cfg.play.slopeCandles <= cfg.play.historyCandles)
    || !(cfg.play.minSlopeEma25Pct >= 0) || !(cfg.play.minReturn24hPct >= 0)
    || !(cfg.play.maxDrawdownFromHigh24Pct >= 0 && cfg.play.maxDrawdownFromHigh24Pct <= 100)
    || !(cfg.play.stochBottomMax > 0 && cfg.play.stochBottomMax <= 100)
    || !(cfg.play.stochBottomingKMax > 0 && cfg.play.stochBottomingKMax <= 100)) {
    throw new Error('config.json: ambang uptrend/StochRSI tidak sah');
  }
  for (const [sec, key] of [['sampah', 'requireRenouncedMint'], ['sampah', 'requireRenouncedFreeze'],
    ['trade', 'onePositionPerMint'], ['trade', 'requireSellProbe']]) {
    if (typeof cfg[sec][key] !== 'boolean') throw new Error(`config.json: ${sec}.${key} wajib boolean`);
  }
  if (!(cfg.discovery.cycleSec > 0) || !(cfg.discovery.rankPollSec > 0)
    || !(cfg.discovery.maxEntryDelayMin > 0)) {
    throw new Error('config.json: discovery cycle/rankPoll/maxEntryDelay wajib > 0');
  }
  if (cfg.discovery.klineCandles < cfg.play.historyCandles + 1) {
    throw new Error('config.json: klineCandles wajib > historyCandles (warmup + candle entry)');
  }
  if (cfg.discovery.klineChunkCandles > 100) {
    throw new Error('config.json: klineChunkCandles wajib <=100 (maks candle GMGN per request terbukti live)');
  }
  // Budget kuota/jendela [Kita]: limit rank maks 100/query (dokumentasi
  // GMGN), pacing >=700ms (bucket Free 5 unit/detik, rank bobot maks 3),
  // budget nominal rank + per kandidat info+security+chunk kline
  // (GMGN maks 100 candle/request) + kline exit RSI maks posisi wajib
  // muat jendela entry.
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
  if (d.gmgnPacingMs < 700) throw new Error('config.json: gmgnPacingMs wajib >=700 (rate bucket Free GMGN 5 unit/detik)');
  if (d.checksPerCycle > d.shortlistMax) throw new Error('config.json: checksPerCycle wajib <= shortlistMax');
  const klineChunks = Math.ceil(d.klineCandles / d.klineChunkCandles);
  const budgetMs = (d.rankQueries.length + d.checksPerCycle * (2 + klineChunks)
    + cfg.trade.maxOpenPositions) * d.gmgnPacingMs;
  if (budgetMs > d.maxEntryDelayMin * 60_000) {
    throw new Error(`config.json: budget pacing discovery ${budgetMs}ms melebihi jendela entry ${d.maxEntryDelayMin} menit`);
  }
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
