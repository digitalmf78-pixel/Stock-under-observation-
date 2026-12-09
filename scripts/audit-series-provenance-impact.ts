import fs from 'node:fs';
import path from 'node:path';
import {
  calculateMarketAlignedAvgTurnover20DCr,
  calculateMarketAlignedLatestRvol,
  selectMarketTurnoverRowsForSeries,
  selectMarketVolumeRowsForSeries,
} from '../server/technicalIndicators.ts';
import { parseBhavDateToIso, parseCsvRecords, toNum } from '../server/csvParser.ts';

interface AuditRow {
  date: string;
  series: string;
  volume: number | null;
  turnoverLacs: number | null;
}

function fileDate(fileName: string): string {
  const match = fileName.match(/^sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/);
  if (!match) return '';
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = monthNames[Number(match[2]) - 1];
  if (!month) return '';
  return parseBhavDateToIso(`${match[1]}-${month}-${match[3]}`);
}

const deliveryDir = path.resolve(process.cwd(), 'data/cache/delivery');
const datedFiles = fs.readdirSync(deliveryDir)
  .map((name) => ({ name, date: fileDate(name) }))
  .filter((item) => item.date !== '')
  .sort((a, b) => a.date.localeCompare(b.date));

if (datedFiles.length < 21) {
  throw new Error(`Series-provenance impact audit requires at least 21 dated NSE delivery files; found ${datedFiles.length}.`);
}

const selectedFiles = datedFiles.slice(-21);
const marketSessionDates = selectedFiles.map((item) => item.date);
const asOfDate = marketSessionDates[marketSessionDates.length - 1];
const histories = new Map<string, AuditRow[]>();
const latestRows = new Map<string, AuditRow>();

for (const file of selectedFiles) {
  const content = fs.readFileSync(path.join(deliveryDir, file.name), 'utf8');
  const records = parseCsvRecords(content);
  for (const record of records) {
    const symbol = (record.SYMBOL ?? '').trim().toUpperCase();
    const series = (record.SERIES ?? '').trim().toUpperCase();
    if (!symbol || !series) continue;
    const row: AuditRow = {
      date: parseBhavDateToIso(record.DATE1 ?? ''),
      series,
      volume: toNum(record.TTL_TRD_QNTY),
      turnoverLacs: toNum(record.TURNOVER_LACS),
    };
    if (!row.date) continue;
    const history = histories.get(symbol) ?? [];
    history.push(row);
    histories.set(symbol, history);
    if (row.date === file.date) latestRows.set(symbol, row);
  }
}

let comparedSymbols = 0;
let mixedSeriesSymbols = 0;
let rvolValueChanged = 0;
let turnoverValueChanged = 0;
let rvolGateFlips = 0;
let liquidityGateFlips = 0;
let rvolScoreBandFlips = 0;
let liquidityTierFlips = 0;
let oldRvolNullNewValid = 0;
let oldTurnoverNullNewValid = 0;
let oldRvolGatePass = 0;
let newRvolGatePass = 0;
let oldLiquidityPass = 0;
let newLiquidityPass = 0;
let oldCombinedPass = 0;
let newCombinedPass = 0;
const examples: Array<Record<string, string | number | null>> = [];

for (const [symbol, history] of histories) {
  const latest = latestRows.get(symbol);
  if (!latest || !['EQ', 'BE', 'BZ'].includes(latest.series)) continue;
  comparedSymbols++;

  const seriesSet = new Set(history.map((row) => row.series));
  if (seriesSet.size > 1) mixedSeriesSymbols++;

  // "Old" reproduces the pre-patch call shape: all series rows enter the same
  // market-calendar calculation. "New" isolates the latest traded NSE series.
  const oldRvol = calculateMarketAlignedLatestRvol(
    history,
    marketSessionDates,
    asOfDate,
    20,
  );
  const newRvol = calculateMarketAlignedLatestRvol(
    selectMarketVolumeRowsForSeries(history, latest.series),
    marketSessionDates,
    asOfDate,
    20,
  );
  const oldTurnover = calculateMarketAlignedAvgTurnover20DCr(
    history,
    marketSessionDates,
    asOfDate,
    false,
    20,
  );
  const newTurnover = calculateMarketAlignedAvgTurnover20DCr(
    selectMarketTurnoverRowsForSeries(history, latest.series),
    marketSessionDates,
    asOfDate,
    false,
    20,
  );

  const rvolChanged = oldRvol !== newRvol;
  const turnoverChanged = oldTurnover !== newTurnover;
  const oldRvolPass = oldRvol !== null && oldRvol > 1.5;
  const newRvolPass = newRvol !== null && newRvol > 1.5;
  const oldLiquidity = oldTurnover !== null && oldTurnover >= 1.5;
  const newLiquidity = newTurnover !== null && newTurnover >= 1.5;
  const oldCombined = oldLiquidity && oldRvolPass;
  const newCombined = newLiquidity && newRvolPass;

  if (rvolChanged) rvolValueChanged++;
  if (turnoverChanged) turnoverValueChanged++;
  if (oldRvol === null && newRvol !== null) oldRvolNullNewValid++;
  if (oldTurnover === null && newTurnover !== null) oldTurnoverNullNewValid++;
  if (oldRvolPass) oldRvolGatePass++;
  if (newRvolPass) newRvolGatePass++;
  if (oldLiquidity) oldLiquidityPass++;
  if (newLiquidity) newLiquidityPass++;
  if (oldRvolPass !== newRvolPass) rvolGateFlips++;
  if (oldLiquidity !== newLiquidity) liquidityGateFlips++;
  if ((oldRvol !== null && oldRvol > 2) !== (newRvol !== null && newRvol > 2)) rvolScoreBandFlips++;
  const oldTier = oldTurnover === null ? 'UNKNOWN' : oldTurnover >= 10 ? 'STRONG' : oldTurnover >= 3 ? 'MODERATE' : 'LOW';
  const newTier = newTurnover === null ? 'UNKNOWN' : newTurnover >= 10 ? 'STRONG' : newTurnover >= 3 ? 'MODERATE' : 'LOW';
  if (oldTier !== newTier) liquidityTierFlips++;
  if (oldCombined) oldCombinedPass++;
  if (newCombined) newCombinedPass++;

  if ((rvolChanged || turnoverChanged) && examples.length < 20) {
    examples.push({
      symbol,
      latestSeries: latest.series,
      oldRvol: oldRvol === null ? null : Number(oldRvol.toFixed(4)),
      newRvol: newRvol === null ? null : Number(newRvol.toFixed(4)),
      oldTurnover20DCr: oldTurnover === null ? null : Number(oldTurnover.toFixed(4)),
      newTurnover20DCr: newTurnover === null ? null : Number(newTurnover.toFixed(4)),
    });
  }
}

const report = {
  diagnosticOnly: true,
  scope: 'Metric and threshold-gate comparison only; not a full Stock Selection candidate-universe replay. The combined gate below is the RVOL-trigger route and excludes Delivery A/B-triggered candidates and downstream filters.',
  selectionRulesOrThresholdsChanged: false,
  sourceDirectory: 'data/cache/delivery',
  archiveFilesAvailable: datedFiles.length,
  comparisonSessions: marketSessionDates,
  asOfDate,
  comparedSymbols,
  mixedSeriesSymbols,
  rvolValueChanged,
  turnoverValueChanged,
  oldRvolNullNewValid,
  oldTurnoverNullNewValid,
  rvolGateFlipsAtGreaterThan1_5x: rvolGateFlips,
  liquidityGateFlipsAtGreaterThanOrEqual1_5Cr: liquidityGateFlips,
  rvolScoreBandFlipsAtGreaterThan2x: rvolScoreBandFlips,
  liquidityTierFlips,
  oldRvolGatePass,
  newRvolGatePass,
  oldLiquidityPass,
  newLiquidityPass,
  oldCombinedRvolAndLiquidityPass: oldCombinedPass,
  newCombinedRvolAndLiquidityPass: newCombinedPass,
  examples,
};

console.log('SERIES_PROVENANCE_IMPACT_REPORT=' + JSON.stringify(report));
