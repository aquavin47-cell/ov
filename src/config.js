import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './env.js';
loadDotEnv();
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
    ['discovery', 'cycleSec'], ['discovery', 'gmgnPacingMs'], ['discovery', 'rankLimit'],
    ['discovery', 'trenchesLimit'], ['discovery', 'infoChecksPerCycle'], ['discovery', 'infoCacheMin'],
    ['gate', 'minAgeMin'], ['gate', 'maxAgeHours'], ['gate', 'minMarketCapUsd'], ['gate', 'maxMarketCapUsd'],
    ['gate', 'minLiquidityUsd'], ['gate', 'minHolders'], ['gate', 'minVolume5mUsd'], ['gate', 'minSwaps5m'],
    ['gate', 'minVolume1hUsd'], ['gate', 'minSwaps1h'], ['gate', 'maxDevPct'], ['gate', 'maxBundlerPct'],
    ['gate', 'maxTop10Pct'], ['gate', 'maxSniperPct'], ['gate', 'maxInsiderPct'], ['gate', 'minScore'],
    ['gate', 'alertCooldownHoursPerMint'], ['gate', 'minOrganicScore'],
    ['gate', 'maxJupiterTopHoldersPct'], ['gate', 'maxJupiterDevPct'], ['gate', 'minJupiterLiquidityUsd'],
    ['gate', 'maxBotDegenPct'], ['gate', 'maxEntrapmentPct'], ['gate', 'maxRatTraderPct'],
    ['gate', 'maxFreshWalletPct'], ['gate', 'maxCreatorCreatedCount'],
    ['ops', 'heartbeatSec'], ['ops', 'httpTimeoutMs'], ['ops', 'maxStoredAlerts'],
    ['ops', 'maxEvaluatedKeys'], ['ops', 'miniappPort'], ['ops', 'maxStoredDecisions'],
    ['paper', 'capitalSol'], ['paper', 'sizeSol'], ['paper', 'maxPositions'],
    ['paper', 'minScore'], ['paper', 'confirmMinVolume5mUsd'],
    ['paper', 'confirmMinSwaps5m'], ['paper', 'confirmMinLiquidityUsd'],
    ['paper', 'tpPct'], ['paper', 'slPct'], ['paper', 'timeStopHours'],
    ['paper', 'feePctPerSide'], ['paper', 'slippageBps'], ['paper', 'minSellProbeReturnPct'],
    ['paper', 'maxQueue'], ['paper', 'queueExpiryMin'], ['paper', 'queueMaxAttempts'],
    ['paper', 'queueRetrySec'], ['paper', 'maxEntryAttemptsPerCycle'],
    ['paper', 'monitorSec'], ['paper', 'quoteStaleSec'],
    ['poolAlert', 'cycleSec'], ['poolAlert', 'pageSize'],
    ['poolAlert', 'maxGmgnChecksPerCycle'], ['poolAlert', 'minMarketCapUsd'],
    ['poolAlert', 'maxMarketCapUsd'], ['poolAlert', 'minPoolAgeHours'],
    ['poolAlert', 'minHolders'], ['poolAlert', 'maxBundlerPct'],
    ['poolAlert', 'maxDevPct'], ['poolAlert', 'maxBotDegenPct'],
    ['poolAlert', 'minDominancePct'], ['poolAlert', 'maxActiveCompetitors'],
    ['poolAlert', 'minTotalTvlMcPct'], ['poolAlert', 'maxTotalTvlMcPct'],
    ['poolAlert', 'minPoolTvlUsd'], ['poolAlert', 'minBinStep'],
    ['poolAlert', 'maxBinStep'], ['poolAlert', 'minBaseFeePct'],
    ['poolAlert', 'minFeeVolumePct'], ['poolAlert', 'minVolume1hUsd'],
    ['poolAlert', 'minFeePacePctPerDay'], ['poolAlert', 'minFeePaceRatio'],
    ['poolAlert', 'binWindow'], ['poolAlert', 'maxSingleBinPct'],
    ['poolAlert', 'maxNearBinPct'], ['poolAlert', 'nearBinRadius'],
  ];
  for (const [sec, key] of need) {
    if (!cfg?.[sec] || !Number.isFinite(Number(cfg[sec][key]))) throw new Error(`config.json: ${sec}.${key} wajib angka`);
  }
  const d = cfg.discovery, g = cfg.gate;
  if (!Array.isArray(d.rankQueries) || !d.rankQueries.length) throw new Error('config.json: discovery.rankQueries wajib array tidak kosong');
  for (const q of d.rankQueries) {
    if (!['1m', '5m', '1h', '6h', '24h'].includes(q?.interval)) throw new Error(`config.json: rankQueries interval tidak sah: ${q?.interval}`);
  }
  if (!(d.rankLimit >= 1 && d.rankLimit <= 100)) throw new Error('config.json: rankLimit wajib 1-100 (maks dokumentasi GMGN)');
  if (!(d.trenchesLimit >= 1 && d.trenchesLimit <= 60)) throw new Error('config.json: trenchesLimit wajib 1-60');
  if (d.gmgnPacingMs < 2000) throw new Error('config.json: gmgnPacingMs wajib >=2000 [Kita] sesudah ban berulang 22 Des 2026');
  if (!(d.cycleSec >= 60)) throw new Error('config.json: cycleSec wajib >=60');
  // Budget [Kita]: discovery (trenches+rank) + info/security per kandidat
  // wajib muat pacing dalam satu siklus, supaya siklus tidak tumpang tindih.
  const requestsPerCycle = 1 + d.rankQueries.length + d.infoChecksPerCycle * 2;
  if (requestsPerCycle * d.gmgnPacingMs > d.cycleSec * 1000) {
    throw new Error(`config.json: budget pacing ${requestsPerCycle} request x ${d.gmgnPacingMs}ms melebihi siklus ${d.cycleSec} detik`);
  }
  if (g.minMarketCapUsd >= g.maxMarketCapUsd) throw new Error('config.json: MC min wajib < MC maks');
  if (!(g.minScore >= 0 && g.minScore <= 100)) throw new Error('config.json: minScore wajib 0-100');
  const pp = cfg.paper;
  if (!(pp.capitalSol > 0 && pp.sizeSol > 0 && pp.maxPositions >= 1)) throw new Error('config.json: paper capital/size/maxPositions wajib positif');
  if (pp.sizeSol * pp.maxPositions > pp.capitalSol) throw new Error('config.json: paper size x maks posisi melebihi modal');
  if (!(pp.tpPct > 0 && pp.slPct < 0 && pp.timeStopHours > 0)) throw new Error('config.json: paper TP/SL/time-stop tidak sah');
  if (!(pp.feePctPerSide >= 0 && pp.feePctPerSide < 10)) throw new Error('config.json: paper feePctPerSide wajib 0-<10');
  if (!(pp.monitorSec >= 5 && pp.monitorSec <= 60
    && pp.quoteStaleSec >= pp.monitorSec * 2)) {
    throw new Error('config.json: paper monitorSec/quoteStaleSec tidak sah');
  }
  if (!(pp.maxQueue >= 1 && pp.queueExpiryMin > 0 && pp.queueMaxAttempts >= 1
    && pp.queueRetrySec >= 0 && pp.maxEntryAttemptsPerCycle >= 1)) {
    throw new Error('config.json: paper antrean tidak sah');
  }
  // Agent deterministik [Kita]: ambang paper wajib di atas ambang
  // alert, konfirmasi hidup wajib positif. Skor 45-59 alert saja.
  if (!(pp.minScore > g.minScore && pp.minScore <= 100
    && pp.confirmMinVolume5mUsd > 0 && pp.confirmMinSwaps5m >= 1
    && pp.confirmMinLiquidityUsd > 0)) {
    throw new Error('config.json: paper minScore/konfirmasi hidup tidak sah');
  }
  if (!(cfg.ops.maxStoredDecisions >= 1)) {
    throw new Error('config.json: ops.maxStoredDecisions wajib >=1');
  }
  const pa = cfg.poolAlert;
  if (!(pa.cycleSec >= 300 && pa.pageSize >= 100 && pa.pageSize <= 1000
    && pa.maxGmgnChecksPerCycle >= 1 && pa.maxGmgnChecksPerCycle <= 3
    && pa.minMarketCapUsd < pa.maxMarketCapUsd
    && pa.minTotalTvlMcPct < pa.maxTotalTvlMcPct
    && pa.minBinStep < pa.maxBinStep && pa.binWindow >= 10
    && Array.isArray(pa.rpcUrls) && pa.rpcUrls.length)) {
    throw new Error('config.json: poolAlert tidak sah (siklus>=300dtk, GMGN maks 3/siklus pool)');
  }
  if (cfg.ops.miniappPort > 65535) throw new Error('config.json: ops.miniappPort wajib <= 65535');
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
