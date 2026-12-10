/**
 * seasonalityAnalysis.ts
 *
 * Strict Multi-Year Seasonality and Technical Chart Overlays:
 * - Computes true calendar monthly win-rates and returns from Bhavcopy history.
 * - Strictly enforces Zero Fabrication: displays "Insufficient Multi-Year History"
 *   when < 3 years of verified Bhavcopy data exists (never inventing fake win %!).
 * - Aggregates Daily Bhavcopy bars into Weekly OHLCV bars with weekly EMAs.
 * - Computes 35D Resistance, Swing Low Support, and Volume Profile POC.
 */

import type { HistoryBarWithIndicators } from './bhavcopyChartData.ts';

export interface MonthlySeasonalityStat {
  month: string;
  monthIndex: number;
  yearsCount: number;
  winYears: number;
  lossYears: number;
  winRatePct: number;
  avgReturnPct: number;
  minReturnPct: number;
  maxReturnPct: number;
}

export interface SeasonalityAnalysisResult {
  hasSufficientHistory: boolean;
  yearsCount: number;
  yearsList: number[];
  statusMessage: string;
  months: MonthlySeasonalityStat[];
  currentMonthIndex: number;
  currentMonthStat: MonthlySeasonalityStat | null;
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export function computeMultiYearSeasonality(
  history: ReadonlyArray<HistoryBarWithIndicators> | null | undefined
): SeasonalityAnalysisResult {
  const currentMonthIndex = new Date().getMonth();

  if (!Array.isArray(history) || history.length < 20) {
    return {
      hasSufficientHistory: false,
      yearsCount: 0,
      yearsList: [],
      statusMessage: 'Insufficient data: No verified trading history available.',
      months: [],
      currentMonthIndex,
      currentMonthStat: null,
    };
  }

  // Group bars by year and month: "YYYY-MM"
  const barsByYearMonth = new Map<string, HistoryBarWithIndicators[]>();
  for (const bar of history) {
    if (!bar || typeof bar.date !== 'string') continue;
    const dateStr = bar.date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
    const ym = dateStr.slice(0, 7); // "YYYY-MM"
    let list = barsByYearMonth.get(ym);
    if (!list) {
      list = [];
      barsByYearMonth.set(ym, list);
    }
    list.push(bar);
  }

  // Sort each month's bars ascending by date
  for (const list of barsByYearMonth.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
  }

  // Calculate return for each completed month
  // Month return = (lastClose - firstOpen) / firstOpen * 100
  const returnsByMonthIndex = new Map<number, number[]>();
  for (let i = 0; i < 12; i++) {
    returnsByMonthIndex.set(i, []);
  }

  const distinctYearsSet = new Set<number>();

  for (const [ym, bars] of barsByYearMonth.entries()) {
    if (bars.length < 2) continue; // Need at least 2 sessions to represent a month
    const firstBar = bars[0];
    const lastBar = bars[bars.length - 1];
    if (typeof firstBar.open !== 'number' || typeof lastBar.close !== 'number' || firstBar.open <= 0) continue;

    const [yearStr, monthStr] = ym.split('-');
    const year = Number(yearStr);
    const mIdx = Number(monthStr) - 1;

    if (mIdx >= 0 && mIdx < 12) {
      distinctYearsSet.add(year);
      const retPct = ((lastBar.close - firstBar.open) / firstBar.open) * 100;
      returnsByMonthIndex.get(mIdx)!.push(Number(retPct.toFixed(2)));
    }
  }

  const yearsList = Array.from(distinctYearsSet).sort((a, b) => a - b);
  const yearsCount = yearsList.length;

  // Strict Zero-Fabrication requirement: Minimum 3 years required for statistical validity
  const hasSufficientHistory = yearsCount >= 3;

  const months: MonthlySeasonalityStat[] = MONTH_NAMES.map((name, idx) => {
    const rets = returnsByMonthIndex.get(idx) ?? [];
    if (rets.length === 0) {
      return {
        month: name,
        monthIndex: idx,
        yearsCount: 0,
        winYears: 0,
        lossYears: 0,
        winRatePct: 0,
        avgReturnPct: 0,
        minReturnPct: 0,
        maxReturnPct: 0,
      };
    }
    const winYears = rets.filter((r) => r > 0).length;
    const lossYears = rets.filter((r) => r <= 0).length;
    const sum = rets.reduce((a, b) => a + b, 0);
    const avg = Number((sum / rets.length).toFixed(2));
    const winRate = Number(((winYears / rets.length) * 100).toFixed(1));
    const min = Math.min(...rets);
    const max = Math.max(...rets);

    return {
      month: name,
      monthIndex: idx,
      yearsCount: rets.length,
      winYears,
      lossYears,
      winRatePct: winRate,
      avgReturnPct: avg,
      minReturnPct: min,
      maxReturnPct: max,
    };
  });

  const currentMonthStat = months[currentMonthIndex] ?? null;

  const statusMessage = hasSufficientHistory
    ? `Verified ${yearsCount}-Year Monthly Seasonality Matrix (${yearsList[0]}–${yearsList[yearsList.length - 1]})`
    : `Insufficient Multi-Year History (${yearsCount} year${yearsCount === 1 ? '' : 's'} available — minimum 3 years required for statistical validity)`;

  return {
    hasSufficientHistory,
    yearsCount,
    yearsList,
    statusMessage,
    months,
    currentMonthIndex,
    currentMonthStat,
  };
}

/**
 * Aggregates daily Bhavcopy bars into Weekly OHLCV bars.
 * Recalculates standard EMAs (EMA20, EMA50, EMA21, EMA44) on the resulting weekly series.
 */
export function aggregateBarsToWeekly(
  dailyBars: ReadonlyArray<HistoryBarWithIndicators> | null | undefined
): HistoryBarWithIndicators[] {
  if (!Array.isArray(dailyBars) || dailyBars.length === 0) {
    return [];
  }

  // Sort ascending by date
  const sorted = [...dailyBars].sort((a, b) => a.date.localeCompare(b.date));

  // Helper to get week key "YYYY-Www"
  function getWeekKey(dateStr: string): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    // Find closest Thursday for ISO week calculation
    const dayNr = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dayNr + 3);
    const firstThursday = d.getTime();
    d.setUTCMonth(0, 1);
    if (d.getUTCDay() !== 4) {
      d.setUTCMonth(0, 1 + ((4 - d.getUTCDay() + 7) % 7));
    }
    const weekNr = 1 + Math.ceil((firstThursday - d.getTime()) / 604800000);
    return `${d.getUTCFullYear()}-W${String(weekNr).padStart(2, '0')}`;
  }

  const weeklyBuckets = new Map<string, HistoryBarWithIndicators[]>();
  for (const bar of sorted) {
    const wk = getWeekKey(bar.date);
    let list = weeklyBuckets.get(wk);
    if (!list) {
      list = [];
      weeklyBuckets.set(wk, list);
    }
    list.push(bar);
  }

  const weeklyBars: HistoryBarWithIndicators[] = [];

  for (const [, bars] of weeklyBuckets.entries()) {
    if (bars.length === 0) continue;
    const firstBar = bars[0];
    const lastBar = bars[bars.length - 1];

    let high = -Infinity;
    let low = Infinity;
    let totalVolume = 0;
    let totalDelivQty = 0;
    let totalTurnoverLacs = 0;

    for (const b of bars) {
      if (typeof b.high === 'number' && b.high > high) high = b.high;
      if (typeof b.low === 'number' && b.low < low) low = b.low;
      if (typeof b.volume === 'number') totalVolume += b.volume;
      if (typeof b.delivQty === 'number') totalDelivQty += b.delivQty;
      if (typeof b.turnoverLacs === 'number') totalTurnoverLacs += b.turnoverLacs;
    }

    const delivPer = totalVolume > 0
      ? Number(((totalDelivQty / totalVolume) * 100).toFixed(2))
      : lastBar.delivPer;

    weeklyBars.push({
      date: lastBar.date, // Represent week by its closing session date
      symbol: lastBar.symbol,
      series: lastBar.series,
      open: typeof firstBar.open === 'number' ? firstBar.open : lastBar.close,
      high: high === -Infinity ? lastBar.close : high,
      low: low === Infinity ? lastBar.close : low,
      close: lastBar.close,
      avgPrice: lastBar.avgPrice,
      prevClose: firstBar.prevClose,
      volume: totalVolume,
      turnoverLacs: totalTurnoverLacs,
      trades: null,
      delivQty: totalDelivQty,
      delivPer,
    });
  }

  // Recalculate Weekly EMAs on weekly closes
  const closes = weeklyBars.map((b) => b.close).filter((c): c is number => typeof c === 'number');
  const ema20w = computeEmaSeries(closes, 20);
  const ema50w = computeEmaSeries(closes, 50);
  const ema21w = computeEmaSeries(closes, 21);
  const ema44w = computeEmaSeries(closes, 44);

  for (let i = 0; i < weeklyBars.length; i++) {
    weeklyBars[i].ema20 = ema20w[i];
    weeklyBars[i].ema50 = ema50w[i];
    weeklyBars[i].ema21 = ema21w[i];
    weeklyBars[i].ema44 = ema44w[i];
  }

  return weeklyBars;
}

function computeEmaSeries(closes: number[], period: number): Array<number | null> {
  const out = new Array<number | null>(closes.length).fill(null);
  if (closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let ema = sum / period;
  out[period - 1] = Number(ema.toFixed(2));
  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = Number(ema.toFixed(2));
  }
  return out;
}

export interface ChartTechnicalOverlays {
  resistance35d: number | null;
  supportSwingLow: number | null;
  volumePocPrice: number | null;
  ema21Cross44BullishDate: string | null;
  highDelivCount: number;
}

/**
 * Computes 35D Resistance, Swing Low Support, and Volume Profile POC from daily bars.
 */
export function computeChartTechnicalOverlays(
  bars: ReadonlyArray<HistoryBarWithIndicators> | null | undefined
): ChartTechnicalOverlays {
  if (!Array.isArray(bars) || bars.length < 5) {
    return {
      resistance35d: null,
      supportSwingLow: null,
      volumePocPrice: null,
      ema21Cross44BullishDate: null,
      highDelivCount: 0,
    };
  }

  const lookback35 = bars.slice(-35);
  const validHighs = lookback35.map((b) => b.high).filter((h): h is number => typeof h === 'number');
  const validLows = lookback35.map((b) => b.low).filter((l): l is number => typeof l === 'number');

  const resistance35d = validHighs.length > 0 ? Number(Math.max(...validHighs).toFixed(2)) : null;
  const supportSwingLow = validLows.length > 0 ? Number(Math.min(...validLows).toFixed(2)) : null;

  // Compute Volume Profile Point of Control (POC) over full available history or lookback
  const lookbackPoc = bars.slice(-Math.min(bars.length, 60));
  let pocPrice: number | null = null;
  if (lookbackPoc.length >= 10 && resistance35d !== null && supportSwingLow !== null && resistance35d > supportSwingLow) {
    const numBuckets = 16;
    const bucketWidth = (resistance35d - supportSwingLow) / numBuckets;
    const volumeByBucket = new Array<number>(numBuckets).fill(0);

    for (const b of lookbackPoc) {
      const vol = typeof b.volume === 'number' && b.volume > 0 ? b.volume : 0;
      const h = typeof b.high === 'number' ? b.high : resistance35d;
      const l = typeof b.low === 'number' ? b.low : supportSwingLow;
      const c = typeof b.close === 'number' ? b.close : supportSwingLow;
      const typicalPrice = (h + l + c) / 3;
      const bIdx = Math.min(
        numBuckets - 1,
        Math.max(0, Math.floor((typicalPrice - supportSwingLow) / bucketWidth))
      );
      volumeByBucket[bIdx] += vol;
    }

    let maxVol = 0;
    let maxIdx = 0;
    for (let i = 0; i < numBuckets; i++) {
      if (volumeByBucket[i] > maxVol) {
        maxVol = volumeByBucket[i];
        maxIdx = i;
      }
    }
    pocPrice = Number((supportSwingLow + (maxIdx + 0.5) * bucketWidth).toFixed(2));
  }

  // Detect recent EMA21 x EMA44 Bullish Cross
  let ema21Cross44BullishDate: string | null = null;
  for (let i = bars.length - 1; i >= 1; i--) {
    const curr = bars[i];
    const prev = bars[i - 1];
    if (
      curr.ema21 &&
      curr.ema44 &&
      prev.ema21 &&
      prev.ema44 &&
      curr.ema21 > curr.ema44 &&
      prev.ema21 <= prev.ema44
    ) {
      ema21Cross44BullishDate = curr.date;
      break;
    }
  }

  const highDelivCount = bars.slice(-20).filter((b) => (b.delivPer ?? 0) >= 60).length;

  return {
    resistance35d,
    supportSwingLow,
    volumePocPrice: pocPrice,
    ema21Cross44BullishDate,
    highDelivCount,
  };
}
