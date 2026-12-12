import fs from 'node:fs';
import path from 'node:path';
import {
  calculateEmaSeries,
  calculateLatestWilderRsi,
  calculateMarketAlignedAvgTurnover20DCr,
  calculateMarketAlignedLatestRvol,
  selectMarketTurnoverRowsForSeries,
  selectMarketVolumeRowsForSeries,
  selectTradedPriceBarsForSeries,
} from '../server/technicalIndicators.ts';
import { classifySwingTier } from '../server/funnelClassifier.ts';
import {
  buildSeriesDeliveryTimeline,
  computeDeliveryCategoryAtSlice,
  computeDeliveryQuantityRatio,
  isTradeToTradeSeries,
  normalizeSeriesCode,
} from '../server/deliveryClassifier.ts';
import { parseBhavDateToIso, parseCsvRecords, toNum } from '../server/csvParser.ts';

interface AuditRow {
  date: string;
  series: string;
  volume: number | null;
  turnoverLacs: number | null;
  trades: number | null;
  close: number | null;
  prevClose: number | null;
  delivQty: number | null;
  delivPer: number | null;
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

const selectedFiles = datedFiles;
const marketSessionDates = selectedFiles.map((item) => item.date);
const asOfDate = marketSessionDates[marketSessionDates.length - 1];
const securityMasterPath = path.resolve(process.cwd(), 'data/inputs/nse_security_master.json');
const securityMaster = JSON.parse(fs.readFileSync(securityMasterPath, 'utf8')) as {
  fetchedAtUtc?: string;
  records?: Array<{ symbol: string; instrumentType: string }>;
};
const mainboardEquitySymbols = new Set(
  (securityMaster.records ?? [])
    .filter((record) => record.instrumentType === 'EQUITY')
    .map((record) => record.symbol.trim().toUpperCase())
    .filter(Boolean),
);
if (mainboardEquitySymbols.size === 0) {
  throw new Error('NSE mainboard equity security-master snapshot is empty or invalid.');
}

const histories = new Map<string, AuditRow[]>();
const latestRows = new Map<string, AuditRow>();

const allowedSeries = new Set(['EQ', 'BE', 'BZ']);
const competingBoardSeries = new Set(['EQ', 'BE', 'BZ', 'SM', 'ST']);
let seriesConflictSymbolDates = 0;

function nonNegative(raw: string | undefined): number | null {
  const value = toNum(raw);
  return value !== null && value >= 0 ? value : null;
}

function positive(raw: string | undefined): number | null {
  const value = toNum(raw);
  return value !== null && value > 0 ? value : null;
}

function deliveryPct(raw: string | undefined): number | null {
  const value = toNum(raw);
  return value !== null && value >= 0 && value <= 100 ? value : null;
}

function eqDuplicateFingerprint(record: Record<string, string>): string {
  return JSON.stringify([
    positive(record.PREV_CLOSE),
    positive(record.OPEN_PRICE),
    positive(record.HIGH_PRICE),
    positive(record.LOW_PRICE),
    positive(record.CLOSE_PRICE),
    positive(record.AVG_PRICE),
    nonNegative(record.TTL_TRD_QNTY),
    nonNegative(record.TURNOVER_LACS),
    nonNegative(record.NO_OF_TRADES),
    nonNegative(record.DELIV_QTY),
    deliveryPct(record.DELIV_PER),
  ]);
}

for (const file of selectedFiles) {
  const content = fs.readFileSync(path.join(deliveryDir, file.name), 'utf8');
  const records = parseCsvRecords(content);
  const rowsBySymbol = new Map<string, Array<{ row: AuditRow; fingerprint: string }>>();
  const boardSeriesBySymbol = new Map<string, Set<string>>();
  const unsupportedSeriesBySymbol = new Map<string, Set<string>>();

  for (const record of records) {
    const symbol = (record.SYMBOL ?? '').trim().toUpperCase();
    if (!symbol) continue;
    const series = normalizeSeriesCode(record.SERIES);
    const boardSet = boardSeriesBySymbol.get(symbol) ?? new Set<string>();
    const unsupportedSet = unsupportedSeriesBySymbol.get(symbol) ?? new Set<string>();
    if (competingBoardSeries.has(series)) boardSet.add(series);
    else unsupportedSet.add(series);
    boardSeriesBySymbol.set(symbol, boardSet);
    unsupportedSeriesBySymbol.set(symbol, unsupportedSet);

    if (!allowedSeries.has(series) && series !== 'UNKNOWN') continue;
    const row: AuditRow = {
      date: parseBhavDateToIso(record.DATE1 ?? ''),
      series,
      volume: nonNegative(record.TTL_TRD_QNTY),
      turnoverLacs: nonNegative(record.TURNOVER_LACS),
      trades: nonNegative(record.NO_OF_TRADES),
      close: positive(record.CLOSE_PRICE),
      prevClose: positive(record.PREV_CLOSE),
      delivQty: nonNegative(record.DELIV_QTY),
      delivPer: deliveryPct(record.DELIV_PER),
    };
    if (!row.date) continue;
    const entries = rowsBySymbol.get(symbol) ?? [];
    entries.push({ row, fingerprint: eqDuplicateFingerprint(record) });
    rowsBySymbol.set(symbol, entries);
  }

  const symbols = new Set([
    ...boardSeriesBySymbol.keys(),
    ...unsupportedSeriesBySymbol.keys(),
    ...rowsBySymbol.keys(),
  ]);
  for (const symbol of symbols) {
    const boardSet = boardSeriesBySymbol.get(symbol);
    const unsupportedSet = unsupportedSeriesBySymbol.get(symbol);
    const hasBoardConflict =
      (boardSet !== undefined && boardSet.size > 1) ||
      (boardSet !== undefined && boardSet.size >= 1 && unsupportedSet !== undefined && unsupportedSet.size > 0);

    let selected: AuditRow | undefined;
    let selectedFingerprint = '';
    let duplicateEqConflict = false;
    for (const entry of rowsBySymbol.get(symbol) ?? []) {
      const row = entry.row;
      if (selected && selected.series === 'EQ' && row.series === 'EQ') {
        if (selectedFingerprint !== entry.fingerprint) duplicateEqConflict = true;
        continue;
      }
      if (selected && selected.series === 'EQ' && row.series !== 'UNKNOWN') continue;
      selected = row;
      selectedFingerprint = entry.fingerprint;
    }

    if (hasBoardConflict || duplicateEqConflict) {
      seriesConflictSymbolDates++;
      selected = {
        date: file.date,
        series: 'CONFLICT',
        volume: null,
        turnoverLacs: null,
        trades: null,
        close: null,
        prevClose: null,
        delivQty: null,
        delivPer: null,
      };
    }
    if (!selected || selected.date !== file.date) continue;

    const history = histories.get(symbol) ?? [];
    history.push(selected);
    histories.set(symbol, history);
    if (file.date === asOfDate) latestRows.set(symbol, selected);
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
let tierReplaySymbols = 0;
let tierReplaySkippedInsufficientHistory = 0;
let tierReplaySkippedInvalidLatestBar = 0;
let tierReplaySkippedIpoSensitive = 0;
let tierChangedSymbols = 0;
const oldTierCounts: Record<string, number> = {
  TIER_1_READY: 0,
  TIER_2_ACCUMULATION: 0,
  TIER_3_RVOL_WATCH: 0,
  NONE: 0,
};
const newTierCounts: Record<string, number> = {
  TIER_1_READY: 0,
  TIER_2_ACCUMULATION: 0,
  TIER_3_RVOL_WATCH: 0,
  NONE: 0,
};
const tierTransitions: Record<string, number> = {};
const tierChangeExamples: Array<Record<string, string | number | null>> = [];
const examples: Array<Record<string, string | number | null>> = [];

for (const [symbol, history] of histories) {
  if (!mainboardEquitySymbols.has(symbol)) continue;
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

  const minHistoryDateForTwentyPriorSessions = marketSessionDates[Math.max(0, marketSessionDates.length - 21)];
  const hasSufficientTierHistory =
    history.length > 0 &&
    history[history.length - 1].date === asOfDate &&
    history[0].date <= minHistoryDateForTwentyPriorSessions;
  if (!hasSufficientTierHistory) {
    tierReplaySkippedInsufficientHistory++;
  } else if (latest.close !== null && latest.close > 0 && latest.volume !== null && latest.volume > 0 &&
      (latest.trades === null || latest.trades > 0)) {
    const tradedHistory = selectTradedPriceBarsForSeries(history, latest.series) ?? [];
    const closes = tradedHistory.map((row) => row.close as number);
    const ema44Series = closes.length >= 44 ? calculateEmaSeries(closes, 44) : [];
    const ema44 = ema44Series.length > 0 ? ema44Series[ema44Series.length - 1] ?? null : null;
    const aboveEma44 = ema44 !== null ? latest.close > ema44 : null;
    const rsi14 = closes.length >= 15 ? calculateLatestWilderRsi(closes, 14) : null;
    const changePct =
      latest.prevClose !== null && latest.prevClose > 0
        ? ((latest.close - latest.prevClose) / latest.prevClose) * 100
        : null;
    const isT2tSeries = isTradeToTradeSeries(latest.series);
    let deliveryCategory: ReturnType<typeof computeDeliveryCategoryAtSlice>['deliveryCategory'] = 'NONE';
    let delivQtyRatio: number | null = null;
    let ipoInputsStable = true;

    if (!isT2tSeries) {
      const deliveryTimeline = buildSeriesDeliveryTimeline(history, latest.series, marketSessionDates);
      const deliveryNonIpo = computeDeliveryCategoryAtSlice(deliveryTimeline, asOfDate, false);
      const deliveryIpo = computeDeliveryCategoryAtSlice(deliveryTimeline, asOfDate, true);
      const ratioNonIpo = computeDeliveryQuantityRatio(history, marketSessionDates, asOfDate, false, 20);
      const ratioIpo = computeDeliveryQuantityRatio(history, marketSessionDates, asOfDate, true, 20);
      ipoInputsStable =
        deliveryNonIpo.deliveryCategory === deliveryIpo.deliveryCategory &&
        ratioNonIpo === ratioIpo;
      deliveryCategory = deliveryNonIpo.deliveryCategory;
      delivQtyRatio = ratioNonIpo;
    }

    if (!ipoInputsStable) {
      tierReplaySkippedIpoSensitive++;
    } else {
      const oldSwingTier = classifySwingTier({
        avgTurnover20DCr: oldTurnover,
        liquidityPass: oldLiquidity,
        deliveryCategory,
        series: latest.series,
        isT2tSeries,
        isIpo: false,
        aboveEma44,
        delivQtyRatio,
        rvol: oldRvol,
        changePct,
        rsi14,
      });
      const newSwingTier = classifySwingTier({
        avgTurnover20DCr: newTurnover,
        liquidityPass: newLiquidity,
        deliveryCategory,
        series: latest.series,
        isT2tSeries,
        isIpo: false,
        aboveEma44,
        delivQtyRatio,
        rvol: newRvol,
        changePct,
        rsi14,
      });
      tierReplaySymbols++;
      oldTierCounts[oldSwingTier] = (oldTierCounts[oldSwingTier] ?? 0) + 1;
      newTierCounts[newSwingTier] = (newTierCounts[newSwingTier] ?? 0) + 1;
      if (oldSwingTier !== newSwingTier) {
        tierChangedSymbols++;
        const transition = `${oldSwingTier}->${newSwingTier}`;
        tierTransitions[transition] = (tierTransitions[transition] ?? 0) + 1;
        if (tierChangeExamples.length < 20) {
          const latestSeriesWindow = marketSessionDates.slice(-21);
          const latestSeriesSessionCount = latestSeriesWindow.filter((date) =>
            history.some((row) => row.date === date && row.series === latest.series),
          ).length;
          const otherSeriesSessionCount = latestSeriesWindow.filter((date) =>
            history.some((row) => row.date === date && row.series !== latest.series),
          ).length;
          tierChangeExamples.push({
            symbol,
            latestSeries: latest.series,
            latestSeriesSessionCount,
            otherSeriesSessionCount,
            missingLatestSeriesSessionCount: latestSeriesWindow.length - latestSeriesSessionCount,
            latestSeriesWindowTimeline: latestSeriesWindow
              .map((date) => history.find((row) => row.date === date)?.series ?? '-')
              .join('/'),
            oldTier: oldSwingTier,
            newTier: newSwingTier,
            oldRvol: oldRvol === null ? null : Number(oldRvol.toFixed(4)),
            newRvol: newRvol === null ? null : Number(newRvol.toFixed(4)),
            oldTurnover20DCr: oldTurnover === null ? null : Number(oldTurnover.toFixed(4)),
            newTurnover20DCr: newTurnover === null ? null : Number(newTurnover.toFixed(4)),
          });
        }
      }
    }
  } else {
    tierReplaySkippedInvalidLatestBar++;
  }

  if ((oldRvolPass !== newRvolPass || oldLiquidity !== newLiquidity || oldCombined !== newCombined) && examples.length < 20) {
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
  scope: 'Same-archive metric/gate comparison plus core classifySwingTier replay. The replay excludes upstream fundamental/sector ranking filters; the combined gate below is the RVOL-trigger route only.',
  selectionRulesOrThresholdsChanged: false,
  sourceDirectory: 'data/cache/delivery',
  archiveFilesAvailable: datedFiles.length,
  securityMasterFetchedAtUtc: securityMaster.fetchedAtUtc ?? null,
  mainboardEquityUniverseCount: mainboardEquitySymbols.size,
  comparisonSessions: marketSessionDates,
  metricWindowSessions: marketSessionDates.slice(-21),
  asOfDate,
  comparedSymbols,
  mixedSeriesSymbols,
  seriesConflictSymbolDates,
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
  coreTierClassifierReplay: {
    scope: 'Exact classifySwingTier replay using full available archive history for EMA21/RSI14 and calendar-aligned delivery/RVOL/turnover. Symbols must have at least 20 prior market sessions; delivery category and delivery-quantity ratio are included only when IPO/non-IPO assumptions produce identical inputs. Excludes upstream fundamental/sector ranking filters.',
    comparedSymbols: tierReplaySymbols,
    skippedInsufficient20PriorSessionHistory: tierReplaySkippedInsufficientHistory,
    skippedInvalidLatestTradeBar: tierReplaySkippedInvalidLatestBar,
    skippedIpoSensitiveInputs: tierReplaySkippedIpoSensitive,
    oldTierCounts,
    newTierCounts,
    changedTierCount: tierChangedSymbols,
    transitions: tierTransitions,
    examples: tierChangeExamples,
  },
  examples,
};

console.log('SERIES_PROVENANCE_IMPACT_REPORT=' + JSON.stringify(report));
