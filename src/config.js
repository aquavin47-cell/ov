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
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
