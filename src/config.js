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
  if (process.env.MINIAPP_PORT?.trim()) cfg.ops.miniappPort = Number(process.env.MINIAPP_PORT);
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
    ['discovery', 'cycleSec'], ['discovery', 'maxEntryDelayMin'],
    ['ops', 'miniappPort'],
  ];
  for (const [sec, key] of need) {
    if (!cfg?.[sec] || !Number.isFinite(Number(cfg[sec][key]))) throw new Error(`config.json: ${sec}.${key} wajib angka`);
  }
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
