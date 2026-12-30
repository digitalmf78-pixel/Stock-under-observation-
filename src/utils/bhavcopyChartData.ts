import type { DailyBhavRow, LiveStockQuote, PreResultTradePlan } from '../types/trading.ts';
import type { InstitutionalFootprintRecord } from '../types/institutionalFootprint.ts';
import type { StockActionPlan } from './stockActionPlan.ts';
import {
  evaluateQuoteFreshness,
  getLastNseTradingSessionDate,
  isNseTradingSessionDate,
  toIstCalendarDate,
  type NseCalendarInput,
} from './quoteFreshness.ts';

export type HistoryBarWithIndicators = DailyBhavRow & {
  sma20?: number | null;
  ema20?: number | null;
  ema21?: number | null;
  ema44?: number | null;
  ema50?: number | null;
  rvol?: number | null;
  rsi14?: number | null;
  isLiveProvisional?: boolean;
  previousEodSessionMissing?: boolean;
};

export interface CandlePoint {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface LinePoint {
  time: string;
  value: number;
}

export interface VolumePoint {
  time: string;
  value: number;
  color: string;
}

export interface ChartSessionMeta {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose?: number | null;
  changePct?: number | null;
  volume: number | null;
  delivPer: number | null;
  turnoverLacs: number | null;
  ema20: number | null;
  ema21: number | null;
  ema44: number | null;
  ema50: number | null;
  rsi14: number | null;
  rvol: number | null;
  isLiveProvisional?: boolean;
}

export interface BhavcopyCandlestickDataset {
  candles: CandlePoint[];
  volume: VolumePoint[];
  ema20: LinePoint[];
  ema21: LinePoint[];
  ema44: LinePoint[];
  ema50: LinePoint[];
  metaByTime: Record<string, ChartSessionMeta>;
  latestMeta: ChartSessionMeta | null;
  skippedBarsCount: number;
}

export interface CandlestickPriceLevels {
  buyZoneLow: number | null;
  buyZoneHigh: number | null;
  maxChaseCap?: number | null;
  stopLoss: number | null;
  target1?: number | null;
  target1RewardRisk?: number | null;
  target2?: number | null;
  target2RewardRisk?: number | null;
  uTurnTarget?: number | null;
  uTurnStopLoss?: number | null;
  sourceLabel?: string | null;
  isReferenceEntryZone?: boolean;
}

export interface NormalizedCandlestickLevels {
  entryLow: number | null;
  entryHigh: number | null;
  hasEntryBand: boolean;
  isReferenceEntryZone: boolean;
  maxChaseCap: number | null;
  stopLoss: number | null;
  target1: number | null;
  target1RewardRisk: number | null;
  target1Label: string;
  target2: number | null;
  target2RewardRisk: number | null;
  target2Label: string;
  uTurnTarget: number | null;
  uTurnStopLoss: number | null;
  sourceLabel: string | null;
  isMapped: boolean;
}

export interface ChartTradePlanOverride {
  symbol: string;
  sourceLabel: string;
  levels: CandlestickPriceLevels;
}

export function resolveChartPlanOverride(symbol: string, planOverride?: ChartTradePlanOverride | null): ChartTradePlanOverride | null {
  const cleanedSymbol = symbol.trim().toUpperCase();
  if (!cleanedSymbol || !planOverride || planOverride.symbol.trim().toUpperCase() !== cleanedSymbol) return null;
  return { ...planOverride, symbol: cleanedSymbol };
}

function isStrictIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function sanitizePositive(val: number | null | undefined): number | null {
  return isPositiveFinite(val) ? Number(val.toFixed(2)) : null;
}

function sanitizePositiveRatio(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0
    ? Number(val.toFixed(2))
    : null;
}

function computeEmaFallback(closes: ReadonlyArray<number>, period: number): Array<number | null> {
  const out = new Array<number | null>(closes.length).fill(null);
  if (closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += closes[i];
  }
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    ema = (closes[i] - ema) * k + ema;
    out[i] = ema;
  }
  return out;
}

export function formatVolumeShares(volume: number | null | undefined): string {
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0) {
    return '—';
  }
  if (volume >= 1e7) return `${(volume / 1e7).toFixed(2)} Cr`;
  if (volume >= 1e5) return `${(volume / 1e5).toFixed(2)} L`;
  if (volume >= 1e3) return `${(volume / 1e3).toFixed(1)} K`;
  return Math.round(volume).toLocaleString('en-IN');
}


function isValidBarVolume(bar: HistoryBarWithIndicators): boolean {
  if (bar.isLiveProvisional) {
    return (
      bar.volume === null ||
      (typeof bar.volume === 'number' && Number.isFinite(bar.volume) && bar.volume >= 0)
    );
  }
  return isPositiveFinite(bar.volume);
}

function stepEmaFromPrevious(
  prevEma: number | null | undefined,
  close: number,
  period: number
): number | null {
  if (!isPositiveFinite(prevEma) || !isPositiveFinite(close)) return null;
  const k = 2 / (period + 1);
  return Number(((close - prevEma) * k + prevEma).toFixed(4));
}

export interface MergeLiveProvisionalCandleResult {
  history: HistoryBarWithIndicators[];
  provisionalBar: HistoryBarWithIndicators | null;
}

/**
 * Strictly non-destructive, in-memory merger that appends today's developing live
 * daily candle ONLY when:
 * 1) Live quote is valid & non-stale,
 * 2) quoteDate matches today's active NSE trading session date (rejects holidays/weekends),
 * 3) quoteDate is strictly newer than the latest EOD Bhavcopy bar (official EOD automatically wins),
 * 4) OHLC values are valid positive numbers with high >= low.
 */
export function mergeLiveProvisionalCandle(
  history: ReadonlyArray<HistoryBarWithIndicators> | null | undefined,
  liveQuote: LiveStockQuote | null | undefined,
  options?: {
    now?: Date;
    calendar?: NseCalendarInput;
  }
): MergeLiveProvisionalCandleResult {
  const baseHistory = Array.isArray(history) ? history.filter(bar => !bar.isLiveProvisional) : [];
  if (!liveQuote || !liveQuote.available || liveQuote.isStale !== false) {
    return { history: baseHistory, provisionalBar: null };
  }

  const open = liveQuote.dayOpen;
  const high = liveQuote.dayHigh;
  const low = liveQuote.dayLow;
  const close = liveQuote.livePrice;

  if (
    !isPositiveFinite(open) ||
    !isPositiveFinite(high) ||
    !isPositiveFinite(low) ||
    !isPositiveFinite(close) ||
    high < Math.max(open, close) || low > Math.min(open, close)
  ) {
    return { history: baseHistory, provisionalBar: null };
  }

  // A cached quote's systemDateIst and isStale describe the time it was fetched,
  // not the time the chart is rendered. Recheck using the current clock.
  const now = options?.now ?? new Date();
  const todayIst = toIstCalendarDate(now);
  const freshness = evaluateQuoteFreshness({
    lastUpdated: liveQuote.lastUpdated,
    marketTimeUnixSec: liveQuote.marketTimestampSec,
    marketTimeIst: liveQuote.marketTimeIst,
    marketDateIst: liveQuote.marketDateIst,
    marketState: liveQuote.marketState,
    now,
    holidays: options?.calendar?.holidays,
    specialSessions: options?.calendar?.specialSessions,
  });
  const quoteDate = freshness.quoteDateIst;
  if (!quoteDate || !isStrictIsoCalendarDate(quoteDate) ||
      freshness.isStale || !freshness.quoteTimestampIso ||
      freshness.marketSessionStatus === 'PRE_MARKET' ||
      (liveQuote.marketDateIst != null && liveQuote.marketDateIst.trim() !== quoteDate) ||
      quoteDate !== todayIst) {
    return { history: baseHistory, provisionalBar: null };
  }

  if (!isNseTradingSessionDate(quoteDate, options?.calendar)) {
    return { history: baseHistory, provisionalBar: null };
  }

  const officialEodBars = selectLatestTradedSeriesHistory(baseHistory).filter(
    (bar) => !bar.isLiveProvisional
  );
  const lastEodBar =
    officialEodBars.length > 0 ? officialEodBars[officialEodBars.length - 1] : null;
  if (lastEodBar?.symbol && lastEodBar.symbol.trim().toUpperCase() !== liveQuote.symbol?.trim().toUpperCase()) {
    return { history: baseHistory, provisionalBar: null };
  }
  const lastEodDate = lastEodBar ? lastEodBar.date : null;

  // Official EOD Bhavcopy for quoteDate (or newer) automatically supersedes provisional bar
  if (lastEodDate !== null && quoteDate <= lastEodDate) {
    return { history: baseHistory, provisionalBar: null };
  }

  const normalizedOpen = Number(open.toFixed(2));
  const normalizedClose = Number(close.toFixed(2));
  const normalizedHigh = Number(Math.max(high, normalizedOpen, normalizedClose).toFixed(2));
  const normalizedLow = Number(Math.min(low, normalizedOpen, normalizedClose).toFixed(2));

  const volume =
    typeof liveQuote.volume === 'number' &&
    Number.isFinite(liveQuote.volume) &&
    liveQuote.volume >= 0
      ? Math.round(liveQuote.volume)
      : null;

  // Last price times cumulative volume is not reported traded value.
  const turnoverLacs = null;

  const priorSession = getLastNseTradingSessionDate(quoteDate, options?.calendar);
  const priorBar = lastEodBar?.date === priorSession ? lastEodBar : null;
  const prevClose = isPositiveFinite(liveQuote.prevClose) ? liveQuote.prevClose : priorBar?.close ?? null;

  let sma20: number | null = null;
  if (priorBar && officialEodBars.length >= 19) {
    const tail19 = officialEodBars.slice(-19).map((b) => b.close as number);
    if (tail19.every(isPositiveFinite)) {
      const sum = tail19.reduce((acc, v) => acc + v, 0) + normalizedClose;
      sma20 = Number((sum / 20).toFixed(4));
    }
  }

  const provisionalBar: HistoryBarWithIndicators = {
    symbol: (lastEodBar?.symbol || liveQuote.symbol || '').trim().toUpperCase(),
    series: lastEodBar?.series || 'EQ',
    date: quoteDate,
    open: normalizedOpen,
    high: normalizedHigh,
    low: normalizedLow,
    close: normalizedClose,
    prevClose,
    avgPrice: null,
    volume,
    trades: null,
    delivQty: null,
    delivPer: null,
    turnoverLacs,
    sma20,
    ema20: stepEmaFromPrevious(priorBar?.ema20, normalizedClose, 20),
    ema21: stepEmaFromPrevious(priorBar?.ema21, normalizedClose, 21),
    ema44: stepEmaFromPrevious(priorBar?.ema44, normalizedClose, 44),
    ema50: stepEmaFromPrevious(priorBar?.ema50, normalizedClose, 50),
    rvol: null,
    rsi14: null,
    isLiveProvisional: true,
    previousEodSessionMissing: !priorBar,
  };

  return {
    history: [...baseHistory, provisionalBar],
    provisionalBar,
  };
}

/**
 * Select the latest traded NSE series and return its valid daily OHLC bars.
 * Stock Detail overlays must use the same series as the candlestick chart;
 * combining EQ/BE/BZ rows creates false price jumps and volatility readings.
 */
export function selectLatestTradedSeriesHistory<T extends HistoryBarWithIndicators>(
  history: ReadonlyArray<T> | null | undefined
): T[] {
  const source = Array.isArray(history) ? history : [];
  const tradedRows = source.filter((bar) =>
    Boolean(
      bar &&
      typeof bar.date === 'string' &&
      isStrictIsoCalendarDate(bar.date.trim()) &&
      typeof bar.series === 'string' &&
      bar.series.trim() &&
      isPositiveFinite(bar.close) &&
      isValidBarVolume(bar) &&
      (bar.trades === null || (
        typeof bar.trades === 'number' &&
        Number.isFinite(bar.trades) &&
        bar.trades > 0
      ))
    )
  );
  let latestDate: string | null = null;
  for (const bar of tradedRows) {
    const date = bar.date.trim();
    if (latestDate === null || date > latestDate) latestDate = date;
  }
  const latestDateRows = latestDate === null
    ? []
    : tradedRows.filter((bar) => bar.date.trim() === latestDate);
  const latestTradedRow =
    latestDateRows.find((bar) => bar.series.trim().toUpperCase() === 'EQ') ??
    latestDateRows[latestDateRows.length - 1] ??
    null;
  const selectedSeries = latestTradedRow?.series.trim().toUpperCase() ?? null;
  if (selectedSeries === null) return [];

  const byDate = new Map<string, T>();
  for (const bar of tradedRows) {
    const date = bar.date.trim();
    if (bar.series.trim().toUpperCase() !== selectedSeries) continue;
    if (
      !isPositiveFinite(bar.open) ||
      !isPositiveFinite(bar.high) ||
      !isPositiveFinite(bar.low) ||
      bar.high < bar.low ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close)
    ) continue;
    const existing = byDate.get(date);
    if (existing && !existing.isLiveProvisional && bar.isLiveProvisional) {
      continue;
    }
    byDate.set(date, { ...bar, date });
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function buildBhavcopyCandlestickDataset(
  history: ReadonlyArray<HistoryBarWithIndicators> | null | undefined
): BhavcopyCandlestickDataset {
  const source = Array.isArray(history) ? history : [];
  let skippedBarsCount = 0;
  const tradedRows = source.filter((bar) =>
    Boolean(
      bar &&
      typeof bar.date === 'string' &&
      isStrictIsoCalendarDate(bar.date.trim()) &&
      typeof bar.series === 'string' &&
      bar.series.trim() &&
      isPositiveFinite(bar.close) &&
      isValidBarVolume(bar) &&
      (bar.trades === null || (
        typeof bar.trades === 'number' &&
        Number.isFinite(bar.trades) &&
        bar.trades > 0
      ))
    )
  );
  let latestDate: string | null = null;
  for (const bar of tradedRows) {
    const date = bar.date.trim();
    if (latestDate === null || date > latestDate) latestDate = date;
  }
  const latestDateRows = latestDate === null
    ? []
    : tradedRows.filter((bar) => bar.date.trim() === latestDate);
  const latestTradedRow =
    latestDateRows.find((bar) => bar.series.trim().toUpperCase() === 'EQ') ??
    latestDateRows[latestDateRows.length - 1] ??
    null;
  const selectedSeries = latestTradedRow?.series.trim().toUpperCase() ?? null;

  const byDate = new Map<string, HistoryBarWithIndicators>();
  for (const bar of source) {
    if (!bar || typeof bar.date !== 'string') {
      skippedBarsCount += 1;
      continue;
    }
    const date = bar.date.trim();
    if (!isStrictIsoCalendarDate(date)) {
      skippedBarsCount += 1;
      continue;
    }
    if (
      selectedSeries === null ||
      typeof bar.series !== 'string' ||
      bar.series.trim().toUpperCase() !== selectedSeries
    ) {
      skippedBarsCount += 1;
      continue;
    }
    if (
      !isPositiveFinite(bar.close) ||
      !isValidBarVolume(bar) ||
      (bar.trades !== null && (
        typeof bar.trades !== 'number' ||
        !Number.isFinite(bar.trades) ||
        bar.trades <= 0
      )) ||
      !isPositiveFinite(bar.open) ||
      !isPositiveFinite(bar.high) ||
      !isPositiveFinite(bar.low) ||
      bar.high < bar.low ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close)
    ) {
      skippedBarsCount += 1;
      continue;
    }
    // Official EOD Bhavcopy always wins over a provisional candle on the same date
    const existing = byDate.get(date);
    if (existing && !existing.isLiveProvisional && bar.isLiveProvisional) {
      continue;
    }
    byDate.set(date, { ...bar, date });
  }

  const sortedBars = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const validCloses = sortedBars.map((b) => b.close as number);
  const hasAnyBackendEma20 = sortedBars.some((b) => isPositiveFinite(b.ema20));
  const hasAnyBackendEma50 = sortedBars.some((b) => isPositiveFinite(b.ema50));
  const computedEma20 = hasAnyBackendEma20 ? null : computeEmaFallback(validCloses, 20);
  const computedEma50 = hasAnyBackendEma50 ? null : computeEmaFallback(validCloses, 50);

  const candles: CandlePoint[] = [];
  const volume: VolumePoint[] = [];
  const ema20: LinePoint[] = [];
  const ema21: LinePoint[] = [];
  const ema44: LinePoint[] = [];
  const ema50: LinePoint[] = [];
  const metaByTime: Record<string, ChartSessionMeta> = {};

  for (let idx = 0; idx < sortedBars.length; idx++) {
    const bar = sortedBars[idx];
    const open = bar.open as number;
    const close = bar.close as number;
    const high = bar.high as number;
    const low = bar.low as number;
    const isLiveProvisional = Boolean(bar.isLiveProvisional);
    candles.push({ time: bar.date, open, high, low, close });
    const isUp = close >= open;
    const hasHighDeliv = !isLiveProvisional && typeof bar.delivPer === 'number' &&
      Number.isFinite(bar.delivPer) && bar.delivPer >= 60 && bar.delivPer <= 100;
    const barVolume =
      typeof bar.volume === 'number' && Number.isFinite(bar.volume) && bar.volume >= 0
        ? bar.volume
        : null;
    if (barVolume !== null) {
      volume.push({
        time: bar.date,
        value: barVolume,
        color: isLiveProvisional
          ? isUp
            ? 'rgba(245, 158, 11, 0.35)'
            : 'rgba(244, 63, 94, 0.32)'
          : isUp
            ? hasHighDeliv
              ? 'rgba(5, 150, 105, 0.42)'
              : 'rgba(16, 185, 129, 0.25)'
            : 'rgba(225, 29, 72, 0.25)',
      });
    }
    const allowFallback = !isLiveProvisional || !bar.previousEodSessionMissing;
    const barEma20 = isPositiveFinite(bar.ema20)
      ? bar.ema20
      : allowFallback && computedEma20 && isPositiveFinite(computedEma20[idx]) ? computedEma20[idx] : null;
    const barEma21 = isPositiveFinite(bar.ema21) ? bar.ema21 : null;
    const barEma44 = isPositiveFinite(bar.ema44) ? bar.ema44 : null;
    const barEma50 = isPositiveFinite(bar.ema50)
      ? bar.ema50
      : allowFallback && computedEma50 && isPositiveFinite(computedEma50[idx]) ? computedEma50[idx] : null;
    if (barEma20 !== null) ema20.push({ time: bar.date, value: barEma20 });
    if (barEma21 !== null) ema21.push({ time: bar.date, value: barEma21 });
    if (barEma44 !== null) ema44.push({ time: bar.date, value: barEma44 });
    if (barEma50 !== null) ema50.push({ time: bar.date, value: barEma50 });
    const prevClose = isPositiveFinite(bar.prevClose) ? bar.prevClose : null;
    const changePct = prevClose !== null ? ((close - prevClose) / prevClose) * 100 : null;
    metaByTime[bar.date] = {
      time: bar.date,
      open,
      high,
      low,
      close,
      prevClose,
      changePct,
      volume: barVolume,
      delivPer: isLiveProvisional
        ? null
        : typeof bar.delivPer === 'number' && Number.isFinite(bar.delivPer) && bar.delivPer >= 0 && bar.delivPer <= 100
          ? bar.delivPer
          : null,
      turnoverLacs: !isLiveProvisional && typeof bar.turnoverLacs === 'number' && Number.isFinite(bar.turnoverLacs) && bar.turnoverLacs >= 0 ? bar.turnoverLacs : null,
      ema20: barEma20,
      ema21: barEma21,
      rvol: !isLiveProvisional && typeof bar.rvol === 'number' && Number.isFinite(bar.rvol) && bar.rvol >= 0
        ? bar.rvol : null,
      rsi14: !isLiveProvisional && typeof bar.rsi14 === 'number' && bar.rsi14 >= 0 && bar.rsi14 <= 100
        ? bar.rsi14 : null,
      ema44: barEma44,
      ema50: barEma50,
      isLiveProvisional,
    };
  }
  const latestCandle = candles[candles.length - 1];
  const latestMeta = latestCandle ? metaByTime[latestCandle.time] ?? null : null;
  return { candles, volume, ema20, ema21, ema44, ema50, metaByTime, latestMeta, skippedBarsCount };
}

function formatRatioTag(ratio: number | null): string {
  if (ratio === null) return '';
  const text = String(Number(ratio.toFixed(2)));
  return ` (1:${text})`;
}

export function normalizeCandlestickLevels(
  levels: CandlestickPriceLevels | null | undefined
): NormalizedCandlestickLevels {
  if (!levels) return {
    entryLow: null, entryHigh: null, hasEntryBand: false, isReferenceEntryZone: false, maxChaseCap: null,
    stopLoss: null, target1: null, target1RewardRisk: null, target1Label: 'Target 1',
    target2: null, target2RewardRisk: null, target2Label: 'Target 2',
    uTurnTarget: null, uTurnStopLoss: null, sourceLabel: null, isMapped: false,
  };
  const rawLow = sanitizePositive(levels.buyZoneLow);
  const rawHigh = sanitizePositive(levels.buyZoneHigh);
  let entryLow = rawLow;
  let entryHigh = rawHigh;
  if (rawLow !== null && rawHigh !== null) {
    entryLow = Math.min(rawLow, rawHigh);
    entryHigh = Math.max(rawLow, rawHigh);
  } else if (rawLow !== null) entryHigh = rawLow;
  const hasEntryBand = entryLow !== null && entryHigh !== null && Math.abs(entryHigh - entryLow) >= 0.05;
  const isReferenceEntryZone = Boolean(levels.isReferenceEntryZone);
  const entryFloor = entryLow ?? entryHigh;
  const entryCeiling = entryHigh ?? entryLow;
  const rawStopLoss = sanitizePositive(levels.stopLoss);
  const stopLoss = rawStopLoss !== null && entryFloor !== null && rawStopLoss < entryFloor ? rawStopLoss : null;
  const rawTarget1 = sanitizePositive(levels.target1);
  const target1 = rawTarget1 !== null && entryCeiling !== null && rawTarget1 > entryCeiling ? rawTarget1 : null;
  const rawTarget2 = sanitizePositive(levels.target2);
  const target2 = rawTarget2 !== null && target1 !== null && rawTarget2 > target1 ? rawTarget2 : null;
  const rawMaxChaseCap = sanitizePositive(levels.maxChaseCap);
  const maxChaseCap = rawMaxChaseCap !== null && entryCeiling !== null && rawMaxChaseCap >= entryCeiling ? rawMaxChaseCap : null;
  const rawUTurnTarget = sanitizePositive(levels.uTurnTarget);
  const uTurnTarget = rawUTurnTarget !== null && entryCeiling !== null && rawUTurnTarget > entryCeiling ? rawUTurnTarget : null;
  const rawUTurnStopLoss = sanitizePositive(levels.uTurnStopLoss);
  const uTurnStopLoss = rawUTurnStopLoss !== null && entryFloor !== null && rawUTurnStopLoss < entryFloor ? rawUTurnStopLoss : null;
  const target1RewardRisk = target1 !== null ? sanitizePositiveRatio(levels.target1RewardRisk) : null;
  const target2RewardRisk = target2 !== null ? sanitizePositiveRatio(levels.target2RewardRisk) : null;
  const isMapped = Boolean(entryLow !== null || entryHigh !== null || stopLoss !== null || target1 !== null || target2 !== null);
  return {
    entryLow, entryHigh, hasEntryBand, isReferenceEntryZone, maxChaseCap, stopLoss, target1, target1RewardRisk,
    target1Label: `Target 1${formatRatioTag(target1RewardRisk)}`,
    target2, target2RewardRisk, target2Label: `Target 2${formatRatioTag(target2RewardRisk)}`,
    uTurnTarget, uTurnStopLoss, sourceLabel: levels.sourceLabel ?? null, isMapped,
  };
}

export function computeCandlestickAutoscaleRange(
  baseRange: { minValue: number; maxValue: number } | null | undefined,
  candles: ReadonlyArray<CandlePoint>,
  levels: NormalizedCandlestickLevels,
  includeLevels: boolean,
  zones?: {
    supportZone?: { low: number; high: number } | null;
    resistanceZone?: { low: number; high: number } | null;
  }
): { minValue: number; maxValue: number } | null {
  let minValue =
    baseRange && Number.isFinite(baseRange.minValue)
      ? baseRange.minValue
      : Number.POSITIVE_INFINITY;
  let maxValue =
    baseRange && Number.isFinite(baseRange.maxValue)
      ? baseRange.maxValue
      : Number.NEGATIVE_INFINITY;

  let candleMin = Number.POSITIVE_INFINITY;
  let candleMax = Number.NEGATIVE_INFINITY;
  for (const c of candles) {
    if (c.low < candleMin) candleMin = c.low;
    if (c.high > candleMax) candleMax = c.high;
  }

  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    minValue = candleMin;
    maxValue = candleMax;
  }

  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    return null;
  }

  if (includeLevels) {
    const mappedPrices: number[] = [];

    if (levels.isMapped) {
      for (const p of [
        levels.entryLow,
        levels.entryHigh,
        levels.maxChaseCap,
        levels.stopLoss,
        levels.target1,
        levels.target2,
        levels.uTurnTarget,
        levels.uTurnStopLoss,
      ]) {
        if (typeof p === 'number' && Number.isFinite(p) && p > 0) {
          mappedPrices.push(p);
        }
      }
    }

    const minBound = Number.isFinite(candleMin) ? candleMin * 0.35 : 0;
    const maxBound = Number.isFinite(candleMax) ? candleMax * 2.5 : Number.POSITIVE_INFINITY;
    for (const z of [zones?.supportZone, zones?.resistanceZone]) {
      if (!z) continue;
      for (const p of [z.low, z.high]) {
        if (
          typeof p === 'number' &&
          Number.isFinite(p) &&
          p > 0 &&
          p >= minBound &&
          p <= maxBound
        ) {
          mappedPrices.push(p);
        }
      }
    }

    if (mappedPrices.length > 0 && Number.isFinite(candleMin) && Number.isFinite(candleMax)) {
      const midPrice = (candleMin + candleMax) / 2;
      const maxAllowedDistance = midPrice * 0.50;
      for (const p of mappedPrices) {
        if (Math.abs(p - midPrice) <= maxAllowedDistance) {
          if (p < minValue) minValue = p;
          if (p > maxValue) maxValue = p;
        }
      }

      const span = Math.max(0.5, maxValue - minValue);
      const pad = span * 0.08;
      return {
        minValue: Math.max(0.05, Number((minValue - pad).toFixed(2))),
        maxValue: Number((maxValue + pad).toFixed(2)),
      };
    }
  }

  return { minValue, maxValue };
}

export function fromStockActionPlan(
  plan: StockActionPlan | null | undefined
): CandlestickPriceLevels {
  if (!plan || plan.stance === 'AVOID') {
    const refLow = sanitizePositive(plan?.buyZoneLow);
    const refHigh = sanitizePositive(plan?.buyZoneHigh);
    return {
      buyZoneLow: refLow,
      buyZoneHigh: refHigh,
      maxChaseCap: null,
      stopLoss: null,
      target1: null,
      target1RewardRisk: null,
      target2: null,
      target2RewardRisk: null,
      uTurnTarget: plan?.uTurnTarget ?? null,
      uTurnStopLoss: plan?.uTurnStopLoss ?? null,
      sourceLabel: plan ? 'Ref EMA21 Zone (Avoid)' : 'NSE V8 Plan',
      isReferenceEntryZone: Boolean(plan && (refLow !== null || refHigh !== null)),
    };
  }
  return {
    buyZoneLow: plan.buyZoneLow,
    buyZoneHigh: plan.buyZoneHigh,
    maxChaseCap: plan.maxChaseCap,
    stopLoss: plan.stopLoss,
    target1: plan.target1Price,
    target1RewardRisk: plan.target1RewardRisk,
    target2: plan.target2Price,
    target2RewardRisk: plan.target2RewardRisk,
    uTurnTarget: plan.uTurnTarget,
    uTurnStopLoss: plan.uTurnStopLoss,
    sourceLabel: 'NSE V8 Plan',
    isReferenceEntryZone: false,
  };
}

export function fromInstitutionalFootprintRecord(rec: InstitutionalFootprintRecord): CandlestickPriceLevels {
  const empty: CandlestickPriceLevels = {
    buyZoneLow: null, buyZoneHigh: null, maxChaseCap: null, stopLoss: null,
    target1: null, target1RewardRisk: null, target2: null, target2RewardRisk: null,
    sourceLabel: 'Institutional Footprint',
  };
  if (rec.vetoTriggered || (rec.actionableBucket !== 'EARLY_ACCUMULATION' && rec.actionableBucket !== 'CONFIRMED_SWING')) return empty;
  const entryLow = sanitizePositive(rec.recommendedEntryZone?.low);
  const entryHigh = sanitizePositive(rec.recommendedEntryZone?.high);
  const rawStopLoss = sanitizePositive(rec.stopLoss);
  const rawTarget1 = sanitizePositive(rec.target1);
  const rawTarget2 = sanitizePositive(rec.target2);
  if (entryLow === null || entryHigh === null) return empty;
  const entryFloor = Math.min(entryLow, entryHigh);
  const entryCeiling = Math.max(entryLow, entryHigh);
  const stopLoss = rawStopLoss !== null && rawStopLoss < entryFloor ? rawStopLoss : null;
  const target1 = rawTarget1 !== null && rawTarget1 > entryCeiling ? rawTarget1 : null;
  const target2 = rawTarget2 !== null && target1 !== null && rawTarget2 > target1 ? rawTarget2 : null;
  const risk = stopLoss !== null ? entryCeiling - stopLoss : null;
  const target1RewardRisk = risk !== null && target1 !== null ? Number(((target1 - entryCeiling) / risk).toFixed(1)) : null;
  const target2RewardRisk = risk !== null && target2 !== null ? Number(((target2 - entryCeiling) / risk).toFixed(1)) : null;
  return {
    buyZoneLow: entryFloor, buyZoneHigh: entryCeiling, maxChaseCap: null, stopLoss,
    target1, target1RewardRisk, target2, target2RewardRisk, sourceLabel: 'Institutional Footprint',
  };
}

export function fromPreResultTradePlan(plan: PreResultTradePlan | null | undefined): CandlestickPriceLevels {
  const empty: CandlestickPriceLevels = {
    buyZoneLow: null, buyZoneHigh: null, maxChaseCap: null, stopLoss: null,
    target1: null, target1RewardRisk: null, target2: null, target2RewardRisk: null,
    sourceLabel: 'Pre-Result 3M Gate',
  };
  if (!plan || plan.newEntryRestricted || plan.rrValid !== true) return empty;
  const rawEntryLow = sanitizePositive(plan.entryZoneLow);
  const rawEntryHigh = sanitizePositive(plan.entryZoneHigh);
  const entryLow = rawEntryLow !== null && rawEntryHigh !== null ? Math.min(rawEntryLow, rawEntryHigh) : rawEntryLow;
  const entryHigh = rawEntryLow !== null && rawEntryHigh !== null ? Math.max(rawEntryLow, rawEntryHigh) : rawEntryHigh ?? rawEntryLow;
  const stopLoss = sanitizePositive(plan.stopLoss);
  const rawTarget1 = sanitizePositive(plan.target1);
  const rawTarget2 = sanitizePositive(plan.target2);
  if (entryLow === null || entryHigh === null || stopLoss === null || stopLoss >= entryLow || rawTarget1 === null || rawTarget1 <= entryHigh) return empty;
  const target2 = rawTarget2 !== null && rawTarget2 > rawTarget1 ? rawTarget2 : null;
  const risk = entryHigh - stopLoss;
  const target1RewardRisk = Number(((rawTarget1 - entryHigh) / risk).toFixed(1));
  const target2RewardRisk = target2 !== null ? Number(((target2 - entryHigh) / risk).toFixed(1)) : null;
  return {
    buyZoneLow: entryLow, buyZoneHigh: entryHigh, maxChaseCap: null, stopLoss,
    target1: rawTarget1, target1RewardRisk, target2, target2RewardRisk, sourceLabel: 'Pre-Result 3M Gate',
  };
}

// Each missing observation breaks the SVG line. Preserve the actual session indices.
export function deliveryPlotSegments(history: ReadonlyArray<{ delivPer: number | null }>) {
  const segments: { index: number; value: number }[][] = [];
  let start = true;
  history.forEach(({ delivPer }, index) => {
    if (delivPer == null || !Number.isFinite(delivPer) || delivPer < 0 || delivPer > 100) {
      start = true;
      return;
    }
    if (start) segments.push([]);
    segments[segments.length - 1].push({ index, value: delivPer });
    start = false;
  });
  return segments;
}
