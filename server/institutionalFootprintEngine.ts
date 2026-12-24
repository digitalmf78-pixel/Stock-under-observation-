import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  detectUnadjustedDiscontinuityQuarantine,
  inspectIntraSeriesSplitSeams,
} from './corporateActionSeam.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import {
  buildSeriesDeliveryTimeline,
  computeDeliveryCategoryAtSlice,
} from './deliveryClassifier.ts';
import type {
  AccumulationDistributionMetrics,
  ActionableFootprintBucket,
  BigPlayerEvidenceResult,
  BreakoutConfirmationResult,
  InstitutionalFootprintRecord,
  LiquidityEngineResult,
  PriceStructureResult,
  RelativeStrengthResult,
  RiskFundamentalsResult,
  VolumeConfirmationResult,
  VolumeProfileResult,
} from '../src/types/institutionalFootprint.ts';

export function isMainboardEqSeries(series?: string | null): boolean {
  const s = (series || '').trim().toUpperCase();
  return s === 'EQ';
}

export function isExcludedSeries(series?: string | null): boolean {
  const s = (series || '').trim().toUpperCase();
  return s === 'SM' || s === 'ST' || s === 'BE' || s === 'BZ' || s.includes('ETF') || s.includes('DEBT');
}

export function computeMedian(numbers: number[]): number | null {
  const valid = numbers.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
  }
  return Number(sorted[mid].toFixed(2));
}

function computeExactMedian(numbers: number[]): number | null {
  const valid = numbers.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function alignHistoryToSessions(
  history: DailyBhavRow[],
  marketSessionDates: string[] | undefined,
  count: number,
  asOfDate?: string
): Array<DailyBhavRow | null> | null {
  const anchor = asOfDate || history.reduce((latest, bar) => bar.date > latest ? bar.date : latest, '');
  if (!anchor) return null;

  // One NSE session must have one consistent Bhavcopy observation. Exact duplicate
  // rows are harmless; conflicting rows invalidate the date instead of last-row-wins.
  const byDate = new Map<string, DailyBhavRow | null>();
  const sameBhavRow = (a: DailyBhavRow, b: DailyBhavRow): boolean =>
    a.date === b.date &&
    a.symbol === b.symbol &&
    a.series === b.series &&
    a.prevClose === b.prevClose &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.avgPrice === b.avgPrice &&
    a.volume === b.volume &&
    a.turnoverLacs === b.turnoverLacs &&
    a.trades === b.trades &&
    a.delivQty === b.delivQty &&
    a.delivPer === b.delivPer;

  for (const bar of history) {
    if (!bar || !bar.date || bar.date > anchor) continue;
    if (byDate.has(bar.date)) {
      const previous = byDate.get(bar.date);
      if (!previous || !sameBhavRow(previous, bar)) byDate.set(bar.date, null);
    } else {
      byDate.set(bar.date, bar);
    }
  }

  if (!marketSessionDates || marketSessionDates.length === 0) {
    const dates = Array.from(byDate.keys()).sort((a, b) => a.localeCompare(b));
    return dates.length >= count ? dates.slice(-count).map((date) => byDate.get(date) ?? null) : null;
  }
  const sessions = Array.from(new Set(marketSessionDates))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= anchor)
    .sort((a, b) => a.localeCompare(b));
  if (sessions.length < count) return null;
  return sessions.slice(-count).map((date) => byDate.get(date) ?? null);
}

function getConflictingBhavDates(history: DailyBhavRow[], asOfDate?: string): Set<string> {
  const byDate = new Map<string, DailyBhavRow>();
  const conflicts = new Set<string>();
  for (const bar of history) {
    if (!bar || !bar.date || (asOfDate && bar.date > asOfDate)) continue;
    const previous = byDate.get(bar.date);
    if (previous) {
      const exactDuplicate =
        previous.symbol === bar.symbol &&
        previous.series === bar.series &&
        previous.prevClose === bar.prevClose &&
        previous.open === bar.open &&
        previous.high === bar.high &&
        previous.low === bar.low &&
        previous.close === bar.close &&
        previous.avgPrice === bar.avgPrice &&
        previous.volume === bar.volume &&
        previous.turnoverLacs === bar.turnoverLacs &&
        previous.trades === bar.trades &&
        previous.delivQty === bar.delivQty &&
        previous.delivPer === bar.delivPer;
      if (!exactDuplicate) conflicts.add(bar.date);
    } else {
      byDate.set(bar.date, bar);
    }
  }
  return conflicts;
}

export function evaluateLiquidityEngine(params: {
  symbol: string;
  series: string;
  history: DailyBhavRow[];
  marketSessionDates?: string[];
  untrustedArchiveSessionDates?: string[];
  asOfDate?: string;
  min20dMedianCr?: number;
  min60dMedianCr?: number;
}): LiquidityEngineResult {
  const sym = params.symbol.trim().toUpperCase();
  const ser = (params.series || 'EQ').trim().toUpperCase();
  const min20 = params.min20dMedianCr ?? 10.0;
  const min60 = params.min60dMedianCr ?? 5.0;
  if (!Number.isFinite(min20) || min20 <= 0) {
    throw new RangeError(`20D median turnover threshold must be a finite positive number, received ${min20}`);
  }
  if (!Number.isFinite(min60) || min60 <= 0) {
    throw new RangeError(`60D median turnover threshold must be a finite positive number, received ${min60}`);
  }

  const seriesHistory = params.history.filter((h) => h.series.trim().toUpperCase() === ser);
  const anchorDate = params.asOfDate || seriesHistory.reduce((latest, bar) => bar.date > latest ? bar.date : latest, '');
  const conflictDates = getConflictingBhavDates(seriesHistory, anchorDate);
  const missingArchiveDates = new Set(
    (params.untrustedArchiveSessionDates ?? []).filter((date) => date <= anchorDate)
  );
  const suppliedSessionDates = [
    ...(params.marketSessionDates ?? []),
    ...missingArchiveDates,
  ];
  const expectedDates = Array.from(new Set(
    suppliedSessionDates.length
      ? suppliedSessionDates.filter((date) => date <= anchorDate)
      : [
          ...seriesHistory.filter((bar) => bar.date <= anchorDate).map((bar) => bar.date),
          ...missingArchiveDates,
        ]
  )).sort((a, b) => a.localeCompare(b));
  const recent20Dates = expectedDates.slice(-20);
  const recent60Dates = expectedDates.slice(-60);
  const has20Conflict = recent20Dates.some((date) => conflictDates.has(date));
  const has60Conflict = recent60Dates.some((date) => conflictDates.has(date));
  const has20MissingArchiveSession = recent20Dates.some((date) => missingArchiveDates.has(date));
  const has60MissingArchiveSession = recent60Dates.some((date) => missingArchiveDates.has(date));

  const alignmentSessions = expectedDates.length > 0 ? expectedDates : params.marketSessionDates;
  const aligned20 = alignHistoryToSessions(
    params.history.filter((h) => h.series.trim().toUpperCase() === ser),
    alignmentSessions,
    20,
    params.asOfDate
  );
  const aligned60 = alignHistoryToSessions(
    params.history.filter((h) => h.series.trim().toUpperCase() === ser),
    alignmentSessions,
    60,
    params.asOfDate
  );
  const toTurnoverCr = (bar: DailyBhavRow | null): number | null => {
    if (!bar) return 0; // No security row on an NSE session is treated as no traded turnover.
    const value = bar.turnoverLacs;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value / 100 : null;
  };
  const alignedTurnovers20 = aligned20?.map(toTurnoverCr) ?? null;
  const alignedTurnovers60 = aligned60?.map(toTurnoverCr) ?? null;
  const turnovers20 = !has20Conflict && !has20MissingArchiveSession && alignedTurnovers20 && alignedTurnovers20.every((value): value is number => value !== null)
    ? alignedTurnovers20
    : [];
  const turnovers60 = !has60Conflict && !has60MissingArchiveSession && alignedTurnovers60 && alignedTurnovers60.every((value): value is number => value !== null)
    ? alignedTurnovers60
    : [];

  const median20 = turnovers20.length === 20 ? computeExactMedian(turnovers20) : null;
  const median60 = turnovers60.length === 60 ? computeExactMedian(turnovers60) : null;

  const avgTradedValue =
    turnovers20.length === 20
      ? Number((turnovers20.reduce((a, b) => a + b, 0) / turnovers20.length).toFixed(2))
      : null;

  const isEligible = isMainboardEqSeries(ser) && !isExcludedSeries(ser);
  const pass20 = median20 !== null && median20 >= min20;
  const pass60 = median60 !== null && median60 >= min60;
  const liquidityPass = isEligible && pass20 && pass60;

  // 15 Pts Max for Liquidity
  let liqPts = 0;
  if (median20 !== null && median20 >= 30) liqPts += 8;
  else if (median20 !== null && median20 >= 10) liqPts += 6;
  else if (median20 !== null && median20 >= 5) liqPts += 3;

  if (median60 !== null && median60 >= 20) liqPts += 7;
  else if (median60 !== null && median60 >= 5) liqPts += 4;
  liqPts = Math.min(15, Math.max(0, liqPts));

  // No approved statistical definition is configured for a stability score.
  // Mean/median proximity alone is not a valid volatility or stability measure.
  const volumeStabilityScore: number | null = null;

  return {
    symbol: {
      value: sym,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Exact NSE security symbol from Bhavcopy master.',
    },
    series: {
      value: ser,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Exact NSE series tag from Bhavcopy (EQ, BE, etc.).',
    },
    isEligibleMainboard: {
      value: isEligible,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Mainboard EQ series verified (Excluded SME, ETF, BE/BZ).',
    },
    medianTurnover20DCr: {
      value: median20,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Statistical median of turnover in Cr over the last 20 sessions.',
    },
    medianTurnover60DCr: {
      value: median60,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Statistical median of turnover in Cr over the last 60 sessions.',
    },
    averageTradedValueCr: {
      value: avgTradedValue,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Arithmetic mean of traded value over last 20 sessions.',
    },
    volumeStabilityScore: {
      value: volumeStabilityScore,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'NOT AVAILABLE: no approved statistical stability methodology is configured; mean/median proximity alone is not a stability measure.',
    },
    bidAskSpreadStatus: {
      value: 'UNAVAILABLE',
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Order book bid-ask spread is strictly unavailable in EOD-only Bhavcopy archives.',
    },
    liquidityScore: {
      value: liqPts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Liquidity points (${liqPts}/15) use fixed bands: 20D median >= ₹30 Cr = 8, >= ₹10 Cr = 6, >= ₹5 Cr = 3; 60D median >= ₹20 Cr = 7, >= ₹5 Cr = 4. The separate configurable pass filter is 20D >= ₹${min20} Cr and 60D >= ₹${min60} Cr.`,
    },
    liquidityPass: {
      value: liquidityPass,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'Passes if Mainboard EQ and both median turnover thresholds are satisfied.',
    },
    rationale: `Liquidity Score ${liqPts}/15: 20D Median ₹${median20 ?? '—'} Cr, 60D Median ₹${median60 ?? '—'} Cr.`,
  };
}

function uniqueHistoryRows(history: DailyBhavRow[], asOfDate?: string): DailyBhavRow[] {
  const dates = Array.from(new Set(
    history
      .filter((bar) => bar && bar.date && (!asOfDate || bar.date <= asOfDate))
      .map((bar) => bar.date)
  )).sort((a, b) => a.localeCompare(b));
  if (dates.length === 0) return [];
  const aligned = alignHistoryToSessions(history, dates, dates.length, asOfDate);
  return aligned && aligned.every((bar): bar is DailyBhavRow => bar !== null) ? aligned : [];
}

export function evaluatePriceStructure(
  history: DailyBhavRow[],
  marketSessionDates?: string[],
  untrustedArchiveSessionDates?: string[],
  asOfDate?: string
): PriceStructureResult {
  const historyDates = history
    .filter((bar) => bar && bar.date && (!asOfDate || bar.date <= asOfDate))
    .map((bar) => bar.date)
    .sort((a, b) => a.localeCompare(b));
  const anchorDate = asOfDate || historyDates[historyDates.length - 1] || '';
  const firstHistoryDate = historyDates[0] || '';

  const unavailable = (reason: string): PriceStructureResult => ({
    higherHighHigherLow: {
      value: null,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'NOT AVAILABLE: no higher-high pivot confirmation is currently calculated.',
    },
    higherLowStructure: {
      value: null,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: reason,
    },
    ema20PriceRelation: {
      value: 'NOT_AVAILABLE',
      provenance: 'DERIVED_METRIC',
      calculationRationale: reason,
    },
    ema50PriceRelation: {
      value: 'NOT_AVAILABLE',
      provenance: 'DERIVED_METRIC',
      calculationRationale: reason,
    },
    ema50Slope: {
      value: 'NOT_AVAILABLE',
      provenance: 'DERIVED_METRIC',
      calculationRationale: reason,
    },
    distanceFromResistancePct: {
      value: null,
      provenance: 'DERIVED_METRIC',
      calculationRationale: reason,
    },
    extensionFromMasPct: {
      value: null,
      provenance: 'DERIVED_METRIC',
      calculationRationale: reason,
    },
    priceStructureScore: {
      value: null,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: reason,
    },
    rationale: `Price Structure NOT AVAILABLE: ${reason}`,
  });

  if (!anchorDate || !firstHistoryDate) {
    return unavailable('No dated EOD price history is available for the requested as-of session.');
  }

  const untrustedDates = new Set(
    (untrustedArchiveSessionDates ?? []).filter(
      (date) => date >= firstHistoryDate && date <= anchorDate
    )
  );

  const suppliedSessions = marketSessionDates?.length
    ? marketSessionDates
    : historyDates;
  const expectedSessions = Array.from(new Set([
    ...suppliedSessions.filter((date) => date >= firstHistoryDate && date <= anchorDate),
    ...untrustedDates,
  ])).sort((a, b) => a.localeCompare(b));

  if (expectedSessions.length < 50) {
    return unavailable('At least 50 consecutive NSE sessions are required to seed EMA50.');
  }
  const priceSampleSessions = expectedSessions.slice(-Math.min(60, expectedSessions.length));
  if (untrustedDates.has(priceSampleSessions[priceSampleSessions.length - 1]) &&
      priceSampleSessions[priceSampleSessions.length - 1] === anchorDate) {
    return unavailable('The requested as-of date is an untrusted Bhavcopy archive session.');
  }
  if (priceSampleSessions[priceSampleSessions.length - 1] !== anchorDate) {
    return unavailable('The requested as-of date is not backed by a validated NSE session price row.');
  }
  if (priceSampleSessions.some((date) => untrustedDates.has(date))) {
    return unavailable('A missing, invalid, or duplicate Bhavcopy archive session exists inside the 60-session EMA/price-structure sample.');
  }

  const aligned = alignHistoryToSessions(history, priceSampleSessions, priceSampleSessions.length, anchorDate);
  if (!aligned || aligned.length !== priceSampleSessions.length || aligned.some((bar) => bar === null)) {
    return unavailable('One or more NSE sessions are missing a consistent security price row.');
  }

  const valid = aligned.filter((bar): bar is DailyBhavRow => {
    if (!bar) return false;
    const { close, high, low } = bar;
    return (
      typeof close === 'number' && Number.isFinite(close) && close > 0 &&
      typeof high === 'number' && Number.isFinite(high) && high > 0 &&
      typeof low === 'number' && Number.isFinite(low) && low > 0 &&
      high >= low && close >= low && close <= high
    );
  });
  if (valid.length !== priceSampleSessions.length || valid.length < 50) {
    return unavailable('Price rows contain missing, non-finite, non-positive, or inconsistent OHLC values.');
  }

  const closes = valid.map((bar) => bar.close as number);
  const latestClose = closes[closes.length - 1];
  const ema20Series = calculateEmaSeries(closes, 20);
  const ema50Series = calculateEmaSeries(closes, 50);
  const ema20 = ema20Series[ema20Series.length - 1];
  const ema50 = ema50Series[ema50Series.length - 1];
  const prevEma50 = ema50Series.length >= 60 ? ema50Series[ema50Series.length - 11] : null;

  if (
    typeof ema20 !== 'number' || !Number.isFinite(ema20) || ema20 <= 0 ||
    typeof ema50 !== 'number' || !Number.isFinite(ema50) || ema50 <= 0
  ) {
    return unavailable('EMA20 or EMA50 seed is unavailable.');
  }

  const slope: 'RISING' | 'FLAT' | 'FALLING' | 'NOT_AVAILABLE' =
    typeof prevEma50 !== 'number' || !Number.isFinite(prevEma50) || prevEma50 <= 0
      ? 'NOT_AVAILABLE'
      : ema50 > prevEma50 * 1.01
        ? 'RISING'
        : ema50 < prevEma50 * 0.99
          ? 'FALLING'
          : 'FLAT';

  const above20 = latestClose >= ema20;
  const above50 = latestClose >= ema50;

  // Confirmed swing lows require two bars on each side; compare the latest two
  // pivots, not arbitrary first/last lows from a rolling window.
  const swingLows: number[] = [];
  for (let index = 2; index < valid.length - 2; index++) {
    const low = valid[index].low as number;
    const neighbors = [
      valid[index - 2].low as number,
      valid[index - 1].low as number,
      valid[index + 1].low as number,
      valid[index + 2].low as number,
    ];
    if (
      neighbors.every((neighbor) => low <= neighbor) &&
      low < neighbors[0] && low < neighbors[3]
    ) {
      swingLows.push(low);
    }
  }
  const higherLow = swingLows.length >= 2
    ? swingLows[swingLows.length - 1] >= swingLows[swingLows.length - 2] * 0.98
    : null;

  // Resistance is the maximum high of the 25 completed sessions before the latest session.
  const recentHighs = valid.slice(-26, -1).map((bar) => bar.high as number);
  if (recentHighs.length !== 25) {
    return unavailable('A complete 25-session prior resistance window is unavailable.');
  }
  const resistance = Math.max(...recentHighs);
  const distResPct = Number((((resistance - latestClose) / latestClose) * 100).toFixed(2));
  const extensionPct = Number((((latestClose - ema20) / ema20) * 100).toFixed(2));

  // 15 Pts Max for Price Structure. The existing 4-point component is higher-low only;
  // higher-high pivot confirmation remains explicitly unavailable rather than inferred.
  let pts = 0;
  if (higherLow === true) pts += 4;
  if (above20) pts += 4;
  if (above50) pts += 3;
  if (slope === 'RISING') pts += 4;
  pts = Math.min(15, Math.max(0, pts));

  return {
    higherHighHigherLow: {
      value: null,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'NOT AVAILABLE: higher-high pivot confirmation is not implemented; do not interpret higher-low evidence as HHHL.',
    },
    higherLowStructure: {
      value: higherLow,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: swingLows.length >= 2
        ? `The latest two confirmed 5-session pivot lows are ₹${swingLows[swingLows.length - 2]} and ₹${swingLows[swingLows.length - 1]}; the existing 2% tolerance is retained when comparing the latest two confirmed pivot lows.`
        : 'NOT AVAILABLE: fewer than two confirmed swing-low pivots (two bars on each side) exist in the validated sample.',
    },
    ema20PriceRelation: {
      value: above20 ? 'ABOVE_20EMA' : 'BELOW_20EMA',
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Latest close ₹${latestClose} vs SMA-seeded 20 EMA (₹${ema20.toFixed(4)}).`,
    },
    ema50PriceRelation: {
      value: above50 ? 'ABOVE_50EMA' : 'BELOW_50EMA',
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Latest close ₹${latestClose} vs SMA-seeded 50 EMA (₹${ema50.toFixed(4)}).`,
    },
    ema50Slope: {
      value: slope,
      provenance: 'DERIVED_METRIC',
      calculationRationale: slope === 'NOT_AVAILABLE'
        ? 'NOT AVAILABLE: 60 NSE sessions are required for the 10-session EMA50 slope comparison; the 50-session EMA50 seed is available.'
        : `50 EMA trajectory compares the latest value with the value 10 NSE sessions earlier; ±1% is treated as FLAT.`,
    },
    distanceFromResistancePct: {
      value: distResPct,
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Distance to the highest high of the prior 25 completed sessions (₹${resistance}): ${distResPct}%.`,
    },
    extensionFromMasPct: {
      value: extensionPct,
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Price extension above 20 EMA: ${extensionPct}%.`,
    },
    priceStructureScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Price structure score (${pts}/15) uses higher-low (4), above EMA20 (4), above EMA50 (3), and rising EMA50 (4). HH pivot confirmation is not scored.`,
    },
    rationale: `Price Structure Score: ${pts}/15. Higher-low: ${higherLow === null ? 'NOT AVAILABLE (fewer than two confirmed pivots)' : higherLow ? 'Confirmed by two swing-low pivots' : 'Not confirmed'}, 20EMA: ${above20 ? 'Above' : 'Below'}, 50EMA Slope: ${slope}.`,
  };
}

export function evaluateVolumeConfirmation(
  history: DailyBhavRow[],
  marketSessionDates?: string[],
  asOfDate?: string
): VolumeConfirmationResult {
  const aligned = alignHistoryToSessions(history, marketSessionDates, 21, asOfDate);
  const valid = aligned && aligned.every((h) =>
    h !== null &&
    typeof h.volume === 'number' && Number.isFinite(h.volume) && h.volume > 0 &&
    typeof h.close === 'number' && Number.isFinite(h.close) && h.close > 0
  ) ? aligned as DailyBhavRow[] : [];
  if (valid.length !== 21) {
    return {
      currentVolVs20Avg: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient history' },
      rvol: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient history' },
      upDayVsDownDayVolBalance: { value: 'NEUTRAL', provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient history' },
      breakoutExpansion: { value: false, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient history' },
      pullbackContraction: { value: false, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient history' },
      volumeConfirmationScore: { value: 0, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient history' },
      rationale: 'Insufficient history for Volume Confirmation.',
    };
  }

  const latest = valid[valid.length - 1];
  const volumes = valid.map((h) => h.volume as number);
  const avg20Vol = volumes.slice(0, 20).reduce((a, b) => a + b, 0) / 20;
  const currentVol = latest.volume as number;
  const rvol = avg20Vol > 0 ? Number((currentVol / avg20Vol).toFixed(2)) : null;

  const recentBars = valid.slice(-5);
  let upVol = 0;
  let downVol = 0;
  for (let i = 1; i < recentBars.length; i++) {
    const prev = recentBars[i - 1].close as number;
    const curr = recentBars[i].close as number;
    const vol = recentBars[i].volume as number;
    if (curr > prev) upVol += vol;
    else if (curr < prev) downVol += vol;
    // Flat closes are neither up-day nor down-day evidence and must not inflate either side.
  }

  const volBalance = upVol + downVol === 0
    ? 'NEUTRAL'
    : upVol >= downVol * 1.2
      ? 'ACCUMULATION_VOLUME'
      : downVol >= upVol * 1.2
        ? 'DISTRIBUTION_VOLUME'
        : 'NEUTRAL';
  const breakoutExp = rvol !== null && rvol >= 1.5;
  const pullbackContraction =
    currentVol > 0 &&
    volumes[volumes.length - 2] > 0 &&
    volumes[volumes.length - 1] < volumes[volumes.length - 2] &&
    latest.close! >= valid[valid.length - 2].close!;

  // 15 Pts Max for Volume Confirmation; unavailable RVOL contributes no points.
  let pts = 0;
  if (rvol !== null && rvol >= 1.2) pts += 5;
  if (rvol !== null && rvol >= 2.0) pts += 3;
  if (volBalance === 'ACCUMULATION_VOLUME') pts += 4;
  if (breakoutExp || pullbackContraction) pts += 3;
  pts = Math.min(15, Math.max(0, pts));

  return {
    currentVolVs20Avg: {
      value: rvol,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Latest session volume relative to 20-session average volume.',
    },
    rvol: {
      value: rvol,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Relative volume (RVOL) compared to 20-session baseline.',
    },
    upDayVsDownDayVolBalance: {
      value: volBalance,
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Volume weighting on up days vs down days over last 5 sessions: ${volBalance}.`,
    },
    breakoutExpansion: {
      value: breakoutExp,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'Indicates volume expansion on breakout attempts (RVOL >= 1.5x).',
    },
    pullbackContraction: {
      value: pullbackContraction,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'Indicates volume contraction during constructive consolidation or pullbacks.',
    },
    volumeConfirmationScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Volume confirmation score (${pts}/15) based on RVOL and volume balance.`,
    },
    rationale: `Volume Confirmation Score: ${pts}/15. RVOL: ${rvol === null ? 'NOT AVAILABLE' : rvol + 'x'}, Balance: ${volBalance}.`,
  };
}

export function evaluateVolumeProfile(
  history: DailyBhavRow[],
  windowSize = 20,
  marketSessionDates?: string[],
  untrustedArchiveSessionDates?: string[],
  asOfDate?: string
): VolumeProfileResult {
  const unavailable = (rationale: string): VolumeProfileResult => ({
    sessionWindow: { value: windowSize, provenance: 'CONFIRMED_FACT', calculationRationale: `Window ${windowSize}` },
    provenance: { value: 'OHLCV_RANGE_APPROXIMATION', provenance: 'DERIVED_METRIC', calculationRationale: 'OHLCV range approx' },
    pocPrice: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: rationale },
    vahPrice: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: rationale },
    valPrice: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: rationale },
    hvnLevels: { value: [], provenance: 'DERIVED_METRIC', calculationRationale: rationale },
    lvnLevels: { value: [], provenance: 'DERIVED_METRIC', calculationRationale: rationale },
    priceLocationVsValue: { value: 'INSIDE_VALUE_AREA', provenance: 'INFERRED_PATTERN', calculationRationale: 'Default' },
    rationale,
  });

  let alignedWindow: Array<DailyBhavRow | null> | null = null;
  if (marketSessionDates?.length || untrustedArchiveSessionDates?.length || asOfDate) {
    const historyDates = history
      .filter((bar) => bar && bar.date && (!asOfDate || bar.date <= asOfDate))
      .map((bar) => bar.date)
      .sort((a, b) => a.localeCompare(b));
    const anchorDate = asOfDate || historyDates[historyDates.length - 1] || '';
    if (!anchorDate) {
      return unavailable('Insufficient EOD bars for Volume Profile calculation.');
    }
    const untrustedDates = new Set(
      (untrustedArchiveSessionDates ?? []).filter((date) => date <= anchorDate)
    );
    const suppliedSessions = marketSessionDates?.length ? marketSessionDates : historyDates;
    const expectedSessions = Array.from(
      new Set([
        ...suppliedSessions.filter((date) => date <= anchorDate),
        ...untrustedDates,
      ])
    ).sort((a, b) => a.localeCompare(b));
    const profileSessions = expectedSessions.slice(-windowSize);
    if (
      expectedSessions.length < windowSize ||
      profileSessions[profileSessions.length - 1] !== anchorDate ||
      profileSessions.some((date) => untrustedDates.has(date))
    ) {
      return unavailable('Insufficient EOD bars for Volume Profile calculation.');
    }
    alignedWindow = alignHistoryToSessions(history, profileSessions, windowSize, anchorDate);
  } else {
    alignedWindow = alignHistoryToSessions(history, undefined, windowSize);
  }

  const slice = (alignedWindow ?? []).filter((bar): bar is DailyBhavRow => bar !== null);
  const hasCompleteWindow = slice.length === windowSize && slice.every((h) =>
    h &&
    typeof h.high === 'number' && Number.isFinite(h.high) && h.high > 0 &&
    typeof h.low === 'number' && Number.isFinite(h.low) && h.low > 0 &&
    typeof h.close === 'number' && Number.isFinite(h.close) && h.close > 0 &&
    typeof h.volume === 'number' && Number.isFinite(h.volume) && h.volume > 0
  ) && slice.reduce((sum, bar) => sum + (bar.volume as number), 0) > 0;

  if (!hasCompleteWindow) {
    return unavailable('Insufficient EOD bars for Volume Profile calculation.');
  }

  const lows = slice.map((h) => h.low as number);
  const highs = slice.map((h) => h.high as number);
  const minPrice = Math.min(...lows);
  const maxPrice = Math.max(...highs);

  const binCount = 20;
  const step = maxPrice > minPrice ? (maxPrice - minPrice) / binCount : 0;
  const binVolumes: number[] = new Array(binCount).fill(0);
  const binPrices: number[] = [];

  for (let i = 0; i < binCount; i++) {
    binPrices.push(Number((minPrice + (i + 0.5) * step).toFixed(2)));
  }

  for (const bar of slice) {
    const vol = bar.volume as number;
    const barLow = bar.low ?? minPrice;
    const barHigh = bar.high ?? maxPrice;
    const barRange = Math.max(0.01, barHigh - barLow);
    if (barHigh <= barLow) {
      const binIndex = step > 0
        ? Math.max(0, Math.min(binCount - 1, Math.floor((barLow - minPrice) / step)))
        : 0;
      binVolumes[binIndex] += vol;
      continue;
    }

    for (let i = 0; i < binCount; i++) {
      const binBottom = minPrice + i * step;
      const binTop = binBottom + step;
      const overlapStart = Math.max(barLow, binBottom);
      const overlapEnd = Math.min(barHigh, binTop);
      if (overlapEnd > overlapStart) {
        const proportion = (overlapEnd - overlapStart) / barRange;
        binVolumes[i] += vol * proportion;
      }
    }
  }

  let maxVol = -1;
  let pocIdx = 0;
  for (let i = 0; i < binCount; i++) {
    if (binVolumes[i] > maxVol) {
      maxVol = binVolumes[i];
      pocIdx = i;
    }
  }

  const pocPrice = binPrices[pocIdx] ?? null;
  const totalVol = binVolumes.reduce((a, b) => a + b, 0);
  const targetVol = totalVol * 0.7;
  let currentVol = binVolumes[pocIdx];
  let left = pocIdx;
  let right = pocIdx;

  while (currentVol < targetVol && (left > 0 || right < binCount - 1)) {
    const leftVol = left > 0 ? binVolumes[left - 1] : -1;
    const rightVol = right < binCount - 1 ? binVolumes[right + 1] : -1;
    if (leftVol >= rightVol && left > 0) {
      left--;
      currentVol += binVolumes[left];
    } else if (right < binCount - 1) {
      right++;
      currentVol += binVolumes[right];
    } else if (left > 0) {
      left--;
      currentVol += binVolumes[left];
    } else {
      break;
    }
  }

  const valPrice = binPrices[left] ?? minPrice;
  const vahPrice = binPrices[right] ?? maxPrice;
  const hvnLevels: number[] = [];
  const lvnLevels: number[] = [];
  const meanVol = totalVol / binCount;

  for (let i = 0; i < binCount; i++) {
    if (binVolumes[i] >= meanVol * 1.35) hvnLevels.push(binPrices[i]);
    else if (binVolumes[i] <= meanVol * 0.6) lvnLevels.push(binPrices[i]);
  }

  const lastClose = slice[slice.length - 1].close as number;
  let priceLocation: 'ABOVE_VAH' | 'INSIDE_VALUE_AREA' | 'BELOW_VAL' = 'INSIDE_VALUE_AREA';
  if (lastClose > vahPrice) priceLocation = 'ABOVE_VAH';
  else if (lastClose < valPrice) priceLocation = 'BELOW_VAL';

  return {
    sessionWindow: { value: windowSize, provenance: 'CONFIRMED_FACT', calculationRationale: `Evaluated over ${windowSize} EOD sessions.` },
    provenance: { value: 'OHLCV_RANGE_APPROXIMATION', provenance: 'DERIVED_METRIC', calculationRationale: 'Derived by distributing daily volume proportionally across the high-low price range of each EOD candle.' },
    pocPrice: { value: pocPrice, provenance: 'DERIVED_METRIC', calculationRationale: 'Price bin with highest estimated volume.' },
    vahPrice: { value: vahPrice, provenance: 'DERIVED_METRIC', calculationRationale: 'Upper boundary encompassing 70% volume.' },
    valPrice: { value: valPrice, provenance: 'DERIVED_METRIC', calculationRationale: 'Lower boundary encompassing 70% volume.' },
    hvnLevels: { value: hvnLevels.slice(0, 4), provenance: 'DERIVED_METRIC', calculationRationale: 'High Volume Nodes.' },
    lvnLevels: { value: lvnLevels.slice(0, 4), provenance: 'DERIVED_METRIC', calculationRationale: 'Low Volume Nodes.' },
    priceLocationVsValue: { value: priceLocation, provenance: 'INFERRED_PATTERN', calculationRationale: `Latest close ₹${lastClose} vs VAH (₹${vahPrice}) and VAL (₹${valPrice}).` },
    rationale: `Volume Profile (${windowSize}D): POC ₹${pocPrice}, Value Area [₹${valPrice} - ₹${vahPrice}], Location: ${priceLocation}.`,
  };
}

export function evaluateAccumulationDistribution(
  history: DailyBhavRow[],
  marketSessionDates?: string[],
  asOfDate?: string
): AccumulationDistributionMetrics {
  const validatedDeliveryTimeline = buildSeriesDeliveryTimeline(
    history.map((bar) => ({
      date: bar.date,
      series: bar.series,
      delivPer: bar.delivPer,
      volume: bar.volume,
      trades: bar.trades,
      delivQty: bar.delivQty,
    })),
    'EQ',
    marketSessionDates
  );
  const validatedDeliveryByDate = new Map(
    validatedDeliveryTimeline.map((bar) => [bar.date, bar])
  );
  const recentAligned = alignHistoryToSessions(history, marketSessionDates, 10, asOfDate);
  const validRecent = recentAligned && recentAligned.every((h) => {
    if (
      h === null ||
      h.series.trim().toUpperCase() !== 'EQ' ||
      typeof h.close !== 'number' || !Number.isFinite(h.close) || h.close <= 0 ||
      typeof h.high !== 'number' || !Number.isFinite(h.high) || h.high <= 0 ||
      typeof h.low !== 'number' || !Number.isFinite(h.low) || h.low <= 0
    ) return false;
    const validated = validatedDeliveryByDate.get(h.date);
    return validated !== undefined && validated.series?.trim().toUpperCase() === 'EQ' &&
      typeof validated.delivPer === 'number' &&
      Number.isFinite(validated.delivPer) &&
      validated.delivPer >= 0 &&
      validated.delivPer <= 100;
  }) ? recentAligned as DailyBhavRow[] : [];
  if (validRecent.length !== 10) {
    return {
      deliverySurgeRatio: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient data' },
      deliveryTurnoverCr: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient data' },
      persistenceScore: { value: 0, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient data' },
      priceStabilityScore: { value: 0, provenance: 'DERIVED_METRIC', calculationRationale: 'Insufficient data' },
      higherLowStructure: { value: false, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient data' },
      supportAbsorptionScore: { value: 0, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient data' },
      candleClosePositionRatio: { value: null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Insufficient data' },
      accumulationScore: { value: 0, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient data' },
      distributionScore: { value: 0, provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient data' },
      dominantFootprint: { value: 'NEUTRAL', provenance: 'INFERRED_PATTERN', calculationRationale: 'Insufficient data' },
      rationale: 'Insufficient history for Accumulation vs Distribution analysis.',
    };
  }

  const recent = validRecent;
  const latest = recent[recent.length - 1];
  const delivPers = recent.map((h) => h.delivPer as number);
  const priorSessions = marketSessionDates?.filter((date) => date < latest.date);
  const priorAligned = alignHistoryToSessions(
    history.filter((h) => h.series.trim().toUpperCase() === 'EQ' && h.date < latest.date),
    priorSessions,
    50,
    latest.date
  );
  const priorDelivery = priorAligned && priorAligned.every((h) => {
    if (
      h === null ||
      typeof h.delivPer !== 'number' ||
      !Number.isFinite(h.delivPer) ||
      h.delivPer < 0 ||
      h.delivPer > 100
    ) return false;
    const validated = validatedDeliveryByDate.get(h.date);
    return validated !== undefined && validated.series?.trim().toUpperCase() === 'EQ' &&
      validated.delivPer === h.delivPer;
  }) ? priorAligned.map((h) => (h as DailyBhavRow).delivPer as number) : [];
  const medianDeliv = priorDelivery.length === 50 ? computeMedian(priorDelivery) : null;
  const latestDeliv = latest.delivPer as number;
  const deliverySurgeRatio = medianDeliv !== null && medianDeliv > 0
    ? Number((latestDeliv / medianDeliv).toFixed(2))
    : null;

  const turnoverCr = typeof latest.turnoverLacs === 'number' && Number.isFinite(latest.turnoverLacs) && latest.turnoverLacs >= 0
    ? (latest.turnoverLacs / 100) * (latestDeliv / 100)
    : null;
  const highDelivDays = delivPers.filter((d) => d >= 55).length;
  const persistenceScore = Math.min(100, Math.round((highDelivDays / 10) * 100));

  const recentLows = recent.slice(-5).map((h) => h.low as number);
  const higherLowStructure = recentLows[recentLows.length - 1] >= recentLows[0] * 0.98;
  const priceStabilityScore = higherLowStructure ? 75 : 45;

  const high = latest.high as number;
  const low = latest.low as number;
  const close = latest.close as number;
  const candleClosePositionRatio = high > low ? Number(((close - low) / (high - low)).toFixed(2)) : null;

  const supportAbsorptionScore = candleClosePositionRatio === null ? 0 : Math.min(
    100,
    Math.max(
      0,
      Math.round(candleClosePositionRatio * 50 + (latestDeliv >= 60 ? 30 : 15) + (higherLowStructure ? 20 : 0))
    )
  );

  const deliverySurgeBonus = deliverySurgeRatio === null ? 0 : deliverySurgeRatio >= 1.2 ? 20 : 10;
  let rawAccum = Math.round(
    persistenceScore * 0.35 + supportAbsorptionScore * 0.45 + deliverySurgeBonus
  );
  rawAccum = Math.min(100, Math.max(0, rawAccum));

  // 15 Pts Max for Accumulation
  const accumPts = Math.round((rawAccum / 100) * 15);

  let distScore = candleClosePositionRatio === null
    ? 0
    : Math.round(
        (latestDeliv < 35 ? 40 : 10) + (candleClosePositionRatio < 0.3 ? 40 : 10) + (!higherLowStructure ? 20 : 0)
      );
  distScore = Math.min(100, Math.max(0, distScore));

  let dominant: 'ACCUMULATION' | 'DISTRIBUTION' | 'NEUTRAL' = 'NEUTRAL';
  if (rawAccum >= 65 && rawAccum > distScore + 15) dominant = 'ACCUMULATION';
  else if (distScore >= 65 && distScore > rawAccum + 15) dominant = 'DISTRIBUTION';

  return {
    deliverySurgeRatio: {
      value: deliverySurgeRatio,
      provenance: 'DERIVED_METRIC',
      calculationRationale: medianDeliv === null
        ? 'NOT AVAILABLE: 50 prior valid EQ delivery observations are required for a delivery baseline.'
        : `Latest delivery % (${latestDeliv}%) relative to 50D median delivery (${medianDeliv}%).`,
    },
    deliveryTurnoverCr: {
      value: turnoverCr === null ? null : Number(turnoverCr.toFixed(2)),
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Estimated delivered turnover in Cr.',
    },
    persistenceScore: {
      value: persistenceScore,
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Percentage of sessions in last 10 days with delivery >= 55% (${highDelivDays}/10).`,
    },
    priceStabilityScore: {
      value: priceStabilityScore,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'Measures whether price holds constructive higher-low structure.',
    },
    higherLowStructure: {
      value: higherLowStructure,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: 'Evaluates if recent swing lows are non-decreasing.',
    },
    supportAbsorptionScore: {
      value: supportAbsorptionScore,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Evaluates buying absorption via close position ratio (${candleClosePositionRatio}) and delivery %.`,
    },
    candleClosePositionRatio: {
      value: candleClosePositionRatio,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: `Calculated as (Close - Low) / (High - Low) = (${close} - ${low}) / (${high} - ${low}).`,
    },
    accumulationScore: {
      value: accumPts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Accumulation score points (${accumPts}/15) scaled from raw accumulation score (${rawAccum}/100).`,
    },
    distributionScore: {
      value: distScore,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Distribution score (${distScore}/100) indicating selling pressure.`,
    },
    dominantFootprint: {
      value: dominant,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Dominant footprint classification (${dominant}).`,
    },
    rationale: `Accumulation Score: ${accumPts}/15 (Raw ${rawAccum}/100), Distribution: ${distScore}/100. Dominant: ${dominant}.`,
  };
}

export const MIN_BIG_PLAYER_NET_CR = 5.0;
export const MIN_BIG_PLAYER_CONVICTION_RATIO = 0.15;
const HUF_PROMOTER_INTERSE_RE = /\b(HUF|FAMILY\s+TRUST|INTER[\s-]?SE|PROMOTER)\b/i;

export interface SameDayNettedDealsSummary {
  validValueDealsCount: number;
  rawNetValueCr: number;
  rawGrossValueCr: number;
  eligibleNetValueCr: number;
  eligibleGrossValueCr: number;
  washPairsExcluded: number;
  hufOrPromoterExcluded: number;
  dealQualityTag: 'CLEAN_DIRECTIONAL' | 'NON_INSTITUTIONAL_WASH' | 'HUF_OR_PROMOTER' | 'NO_DEALS' | 'SELL_PRESSURE' | 'BELOW_THRESHOLD';
}

/**
 * Nets same-day (date, symbol, clientName) BUY/SELL legs before Big Player scoring.
 * Excludes HFT/prop wash pairs (both sides traded same day with |net|/gross < 0.15)
 * and HUF/promoter/inter-se transfers from institutional accumulation credit.
 */
export function netSameDayClientDeals(
  deals: ReadonlyArray<{
    symbol: string;
    clientName: string;
    dealType: string;
    buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
    quantity: number;
    tradedPrice: number;
    date?: string;
  }>
): SameDayNettedDealsSummary {
  if (deals.length === 0) {
    return {
      validValueDealsCount: 0,
      rawNetValueCr: 0,
      rawGrossValueCr: 0,
      eligibleNetValueCr: 0,
      eligibleGrossValueCr: 0,
      washPairsExcluded: 0,
      hufOrPromoterExcluded: 0,
      dealQualityTag: 'NO_DEALS',
    };
  }

  let validValueDealsCount = 0;
  let rawNetValueCr = 0;
  let rawGrossValueCr = 0;
  let hufOrPromoterExcluded = 0;

  const grouped = new Map<string, { buyCr: number; sellCr: number; isHufPromoter: boolean }>();

  for (const d of deals) {
    if (
      typeof d.quantity !== 'number' ||
      !Number.isFinite(d.quantity) ||
      d.quantity <= 0 ||
      typeof d.tradedPrice !== 'number' ||
      !Number.isFinite(d.tradedPrice) ||
      d.tradedPrice <= 0
    ) {
      continue;
    }
    validValueDealsCount += 1;
    const valueCr = (d.quantity * d.tradedPrice) / 1e7;
    if (d.buySell === 'BUY') {
      rawNetValueCr += valueCr;
      rawGrossValueCr += valueCr;
    } else if (d.buySell === 'SELL') {
      rawNetValueCr -= valueCr;
      rawGrossValueCr += valueCr;
    } else {
      continue;
    }

    const clientUpper = (d.clientName || 'UNKNOWN').trim().toUpperCase();
    const isHufPromoter = HUF_PROMOTER_INTERSE_RE.test(clientUpper);
    if (isHufPromoter) {
      hufOrPromoterExcluded += 1;
    }
    const key = `${d.date || 'UNDATED'}|${d.symbol.toUpperCase()}|${clientUpper}`;
    const acc = grouped.get(key) ?? { buyCr: 0, sellCr: 0, isHufPromoter };
    if (d.buySell === 'BUY') acc.buyCr += valueCr;
    else acc.sellCr += valueCr;
    acc.isHufPromoter = acc.isHufPromoter || isHufPromoter;
    grouped.set(key, acc);
  }

  let eligibleNetValueCr = 0;
  let eligibleGrossValueCr = 0;
  let washPairsExcluded = 0;

  for (const g of grouped.values()) {
    const gross = g.buyCr + g.sellCr;
    const net = g.buyCr - g.sellCr;
    const isWash = g.buyCr > 0 && g.sellCr > 0 && gross > 0 && Math.abs(net) / gross < MIN_BIG_PLAYER_CONVICTION_RATIO;
    if (isWash) {
      washPairsExcluded += 1;
      continue;
    }
    if (g.isHufPromoter) {
      continue;
    }
    eligibleNetValueCr += net;
    eligibleGrossValueCr += gross;
  }

  let dealQualityTag: SameDayNettedDealsSummary['dealQualityTag'] = 'BELOW_THRESHOLD';
  if (validValueDealsCount === 0) {
    dealQualityTag = 'NO_DEALS';
  } else if (washPairsExcluded > 0 && eligibleGrossValueCr === 0) {
    dealQualityTag = 'NON_INSTITUTIONAL_WASH';
  } else if (hufOrPromoterExcluded > 0 && eligibleGrossValueCr === 0) {
    dealQualityTag = 'HUF_OR_PROMOTER';
  } else if (eligibleNetValueCr < 0) {
    dealQualityTag = 'SELL_PRESSURE';
  } else if (
    eligibleGrossValueCr > 0 &&
    eligibleNetValueCr >= MIN_BIG_PLAYER_NET_CR &&
    Math.abs(eligibleNetValueCr) / eligibleGrossValueCr >= MIN_BIG_PLAYER_CONVICTION_RATIO
  ) {
    dealQualityTag = 'CLEAN_DIRECTIONAL';
  }

  return {
    validValueDealsCount,
    rawNetValueCr,
    rawGrossValueCr,
    eligibleNetValueCr,
    eligibleGrossValueCr,
    washPairsExcluded,
    hufOrPromoterExcluded,
    dealQualityTag,
  };
}

export function evaluateBigPlayerEvidence(params: {
  symbol: string;
  bulkDeals?: Array<{ symbol: string; clientName: string; dealType: string; buySell: 'BUY' | 'SELL' | 'UNVERIFIED'; quantity: number; tradedPrice: number; date?: string }>;
  fnoData?: { isEligible: boolean; priceChangePct: number | null; oiChangePct: number | null };
  latestDealDate?: string | null;
  asOfDate?: string;
}): BigPlayerEvidenceResult {
  const symUpper = params.symbol.toUpperCase();
  const deals = (params.bulkDeals || []).filter((d) => {
    if (d.symbol.toUpperCase() !== symUpper) return false;
    if (params.asOfDate && d.date && d.date > params.asOfDate) return false;
    return true;
  });
  const buyerNames = Array.from(new Set(deals.map((d) => d.clientName || 'Disclosed Entity')));
  const netted = netSameDayClientDeals(deals);
  const netValueCr: number | null =
    deals.length === 0 || netted.validValueDealsCount === 0
      ? null
      : Number(netted.eligibleNetValueCr.toFixed(2));

  const fnoEligible = params.fnoData?.isEligible ?? false;
  const fnoStatus = params.fnoData
    ? (fnoEligible ? 'FNO_ELIGIBLE' : 'NON_FNO')
    : 'NOT_AVAILABLE';
  const hasVerifiedDeals = deals.length > 0;
  const hasVerifiedFnoOi = fnoEligible && typeof params.fnoData?.oiChangePct === 'number' && Number.isFinite(params.fnoData.oiChangePct);

  // 10 Pts Max: no baseline points when official evidence is absent.
  // Require clean directional non-wash, non-HUF/promoter net accumulation (>= ₹5 Cr and |net|/gross >= 0.15).
  let pts = 0;
  if (
    hasVerifiedDeals &&
    netted.dealQualityTag === 'CLEAN_DIRECTIONAL' &&
    netValueCr !== null &&
    netValueCr >= MIN_BIG_PLAYER_NET_CR
  ) {
    pts += 8;
  }
  if (hasVerifiedFnoOi && (params.fnoData?.oiChangePct ?? 0) > 5) pts += 2;
  pts = Math.min(10, Math.max(0, pts));

  const resolvedLatestDate = params.latestDealDate ?? (deals.length > 0 ? deals.reduce((max, d) => (d.date && d.date > max ? d.date : max), '') : null);
  const badgeLabel = resolvedLatestDate
    ? `Bulk Deals: As of T-1 Close (${resolvedLatestDate} EOD Verified)`
    : 'Bulk Deals: As of T-1 Close (EOD Verified)';

  const classificationNote = deals.length === 0
    ? 'No disclosed bulk deals; participants classified as UNKNOWN (Never falsely attributed).'
    : netted.dealQualityTag === 'NON_INSTITUTIONAL_WASH'
      ? `NON_INSTITUTIONAL_WASH: ${netted.washPairsExcluded} same-day offsetting client pair(s) excluded (|net|/gross < 15%).`
      : netted.dealQualityTag === 'HUF_OR_PROMOTER'
        ? `HUF_OR_PROMOTER: ${netted.hufOrPromoterExcluded} HUF/promoter/inter-se row(s) excluded from institutional credit.`
        : 'Disclosed counterparties are listed; institutional identity is not inferred from deal disclosure alone.';

  return {
    bulkBlockDealsCount: { value: deals.length, provenance: 'CONFIRMED_FACT', calculationRationale: 'Official NSE disclosed bulk/block deal filings count.' },
    disclosedBuyerSellerNames: { value: buyerNames, provenance: 'CONFIRMED_FACT', calculationRationale: 'Exact client names disclosed in NSE bulk/block deal records.' },
    netDisclosedDealValueCr: { value: netValueCr, provenance: 'DERIVED_METRIC', calculationRationale: 'Net non-wash, non-HUF/promoter transaction value in Cr from disclosed bulk/block trades (null when no deals).' },
    participantClassificationNote: {
      value: classificationNote,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Strict rule: Unknown counterparties, intraday round-trips, and HUF/inter-se transfers are never mislabeled as institutional accumulation.',
    },
    fnoStatus: { value: fnoStatus, provenance: 'CONFIRMED_FACT', calculationRationale: !params.fnoData ? 'WAIT_FOR_DATA: verified NSE F&O eligibility snapshot is unavailable.' : fnoEligible ? 'Stock is active in NSE F&O segment.' : 'Verified stock is not in the NSE F&O segment.' },
    futuresPriceChangePct: { value: params.fnoData?.priceChangePct ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Official F&O futures price change.' },
    openInterestChangePct: { value: params.fnoData?.oiChangePct ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Official F&O open interest change.' },
    bigPlayerConfidenceScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Big player confidence score (${pts}/10) based on clean directional bulk/block deals (>=₹${MIN_BIG_PLAYER_NET_CR} Cr, >=15% net/gross) and F&O derivatives confirmation.`,
    },
    provenanceBadge: {
      value: badgeLabel,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'NSE bulk & block deals are officially filed after 18:30 IST; intraday live trades are never falsely claimed.',
    },
    latestDisclosedDealDate: {
      value: resolvedLatestDate || null,
      provenance: 'CONFIRMED_FACT',
      calculationRationale: 'Latest verified date of disclosed transactions from bulk_block_deals_30d.json',
    },
    dealQualityTag: {
      value: netted.dealQualityTag,
      provenance: 'DERIVED_METRIC',
      calculationRationale: `Same-day client netting tag: ${netted.dealQualityTag}.`,
    },
    washPairsExcluded: {
      value: netted.washPairsExcluded,
      provenance: 'DERIVED_METRIC',
      calculationRationale: 'Count of same-day (date, symbol, clientName) BUY+SELL round-trip pairs excluded for |net|/gross < 15%.',
    },
    rationale: `Big Player Evidence Score: ${pts}/10 (${netted.dealQualityTag}). ${badgeLabel}. Disclosed Bulk Deals: ${deals.length}, eligible net buy value: ${netValueCr === null ? 'UNAVAILABLE' : `₹${netValueCr.toFixed(2)} Cr`}, wash pairs excluded: ${netted.washPairsExcluded}, F&O Status: ${fnoStatus}.`,
  };
}

export function evaluateRelativeStrength(params: {
  sectorRs?: number | null;
  niftyRs?: number | null;
}): RelativeStrengthResult {
  const nifty = typeof params.niftyRs === 'number' && Number.isFinite(params.niftyRs) ? params.niftyRs : null;
  const sector = typeof params.sectorRs === 'number' && Number.isFinite(params.sectorRs) ? params.sectorRs : null;

  // 10 Pts Max; unavailable benchmark inputs contribute no points.
  let pts = 0;
  if (nifty !== null && nifty > 0) pts += 5;
  if (sector !== null && sector > 0) pts += 5;
  pts = Math.min(10, Math.max(0, pts));

  return {
    niftyRelativeStrengthPct: { value: nifty, provenance: 'DERIVED_METRIC', calculationRationale: nifty === null ? 'WAIT_FOR_DATA: verified stock and NIFTY 50 20-session returns are required.' : 'Stock 20-session return minus verified NIFTY 50 20-session return.' },
    sectorRelativeStrengthPct: { value: sector, provenance: 'DERIVED_METRIC', calculationRationale: sector === null ? 'WAIT_FOR_DATA: verified sector and NIFTY 50 returns are required.' : 'Average sector 20-session return minus verified NIFTY 50 20-session return.' },
    relativeStrengthScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Relative strength score (${pts}/10) based on NIFTY and sector outperformance.`,
    },
    rationale: `Relative Strength Score: ${pts}/10. Nifty RS: ${nifty === null ? 'NOT AVAILABLE' : nifty.toFixed(1) + '%'}, Sector RS: ${sector === null ? 'NOT AVAILABLE' : sector.toFixed(1) + '%'}.`,
  };
}

export function evaluateBreakoutConfirmation(params: {
  history: DailyBhavRow[];
  marketSessionDates?: string[];
  untrustedArchiveSessionDates?: string[];
  asOfDate?: string;
}): BreakoutConfirmationResult {
  const unavailable = (reason: string): BreakoutConfirmationResult => ({
    resistanceLevel: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: reason },
    closedAboveResistance: { value: null, provenance: 'INFERRED_PATTERN', calculationRationale: reason },
    rvol: { value: null, provenance: 'DERIVED_METRIC', calculationRationale: reason },
    strongCandleClose: { value: null, provenance: 'INFERRED_PATTERN', calculationRationale: reason },
    retestConfirmation: { value: null, provenance: 'INFERRED_PATTERN', calculationRationale: reason },
    confirmationScore: { value: null, provenance: 'INFERRED_PATTERN', calculationRationale: reason },
    rationale: `Breakout Confirmation NOT AVAILABLE: ${reason}`,
  });

  // Preserve the original 26-session minimum for resistance (25 prior + current).
  const alignedPrice = alignHistoryToSessions(
    params.history,
    params.marketSessionDates,
    26,
    params.asOfDate
  );
  if (!alignedPrice || alignedPrice.length !== 26 || alignedPrice.some((bar) => bar === null)) {
    return unavailable('A complete, conflict-free set of 26 consecutive NSE session price rows is required for resistance.');
  }

  const firstDate = alignedPrice[0]?.date ?? '';
  const latest = alignedPrice[25] as DailyBhavRow;
  if (params.asOfDate && latest.date !== params.asOfDate) {
    return unavailable('The requested as-of date is not backed by a validated NSE session price row.');
  }
  const untrustedDates = params.untrustedArchiveSessionDates ?? [];
  if (untrustedDates.some((date) => date >= firstDate && date <= latest.date)) {
    return unavailable('A missing, invalid, or duplicate Bhavcopy archive session exists inside the 26-session resistance sample.');
  }

  const validPrice = alignedPrice.filter((bar): bar is DailyBhavRow => {
    if (!bar) return false;
    const { close, high, low } = bar;
    return (
      typeof close === 'number' && Number.isFinite(close) && close > 0 &&
      typeof high === 'number' && Number.isFinite(high) && high > 0 &&
      typeof low === 'number' && Number.isFinite(low) && low > 0 &&
      high >= low && close >= low && close <= high
    );
  });
  if (validPrice.length !== 26) {
    return unavailable('One or more resistance price rows contain missing, non-finite, non-positive, or inconsistent OHLC values.');
  }

  const currentResistance = Math.max(...validPrice.slice(0, 25).map((bar) => bar.high as number));

  // The retest needs five extra prior sessions. It is optional: if those sessions
  // are unavailable/untrusted, retest stays NOT AVAILABLE while the 26-session
  // resistance and breakout evidence remain independently usable.
  let retestConfirmed: boolean | null = null;
  let retestResistance: number | null = null;
  const alignedRetest = alignHistoryToSessions(
    params.history,
    params.marketSessionDates,
    31,
    params.asOfDate
  );
  if (
    alignedRetest &&
    alignedRetest.length === 31 &&
    alignedRetest.every((bar) => bar !== null) &&
    alignedRetest[30]?.date === latest.date
  ) {
    const retestFirstDate = alignedRetest[0]?.date ?? '';
    const untrustedRetestOnlyDates = untrustedDates.filter(
      (date) => date >= retestFirstDate && date < firstDate
    );
    const validRetest = alignedRetest.filter((bar): bar is DailyBhavRow => {
      if (!bar) return false;
      const { close, high, low } = bar;
      return (
        typeof close === 'number' && Number.isFinite(close) && close > 0 &&
        typeof high === 'number' && Number.isFinite(high) && high > 0 &&
        typeof low === 'number' && Number.isFinite(low) && low > 0 &&
        high >= low && close >= low && close <= high
      );
    });

    if (untrustedRetestOnlyDates.length === 0 && validRetest.length === 31) {
      retestConfirmed = false;
      const latestIndex = validRetest.length - 1;
      const firstRecentBreakoutIndex = Math.max(25, latestIndex - 5);
      for (let breakoutIndex = firstRecentBreakoutIndex; breakoutIndex < latestIndex; breakoutIndex++) {
        const breakoutBase = validRetest.slice(breakoutIndex - 25, breakoutIndex);
        if (breakoutBase.length !== 25) continue;
        const breakoutLevel = Math.max(...breakoutBase.map((bar) => bar.high as number));
        if ((validRetest[breakoutIndex].close as number) <= breakoutLevel) continue;
        const latestLow = latest.low as number;
        const latestClose = latest.close as number;
        const heldAboveBreakout = validRetest
          .slice(breakoutIndex + 1)
          .every((bar) => (bar.close as number) > breakoutLevel);
        if (
          heldAboveBreakout &&
          latestLow >= breakoutLevel * 0.985 &&
          latestLow <= breakoutLevel * 1.015 &&
          latestClose > breakoutLevel
        ) {
          retestResistance = breakoutLevel;
        }
      }
      retestConfirmed = retestResistance !== null;
    }
  }

  const resistance = retestResistance ?? currentResistance;
  const closedAbove = retestConfirmed === true || (latest.close as number) > currentResistance;
  const alignedVolume = alignHistoryToSessions(params.history, params.marketSessionDates, 21, params.asOfDate);
  const volumeWindowValid = alignedVolume && alignedVolume.every((bar) =>
    bar !== null &&
    typeof bar.volume === 'number' && Number.isFinite(bar.volume) && bar.volume > 0
  );
  const avgVol20 = volumeWindowValid
    ? (alignedVolume as DailyBhavRow[]).slice(0, 20).reduce((sum, bar) => sum + (bar.volume as number), 0) / 20
    : 0;
  const currentVol = volumeWindowValid ? (alignedVolume as DailyBhavRow[])[20].volume as number : null;
  const rvol = currentVol !== null && avgVol20 > 0 ? Number((currentVol / avgVol20).toFixed(2)) : null;

  const highVal = latest.high as number;
  const lowVal = latest.low as number;
  const closeVal = latest.close as number;
  const strongClose = highVal > lowVal && (closeVal - lowVal) / (highVal - lowVal) >= 0.7;

  // Evidence-backed points: breakout (4), strong RVOL (2), strong close (1), confirmed retest (3).
  let pts = 0;
  if (closedAbove) pts += 4;
  if (rvol !== null && rvol >= 1.5) pts += 2;
  if (strongClose) pts += 1;
  if (retestConfirmed === true) pts += 3;
  pts = Math.min(10, Math.max(0, pts));

  return {
    resistanceLevel: { value: Number(resistance.toFixed(2)), provenance: 'DERIVED_METRIC', calculationRationale: 'Highest high across the 25 preceding validated NSE sessions.' },
    closedAboveResistance: { value: closedAbove, provenance: 'CONFIRMED_FACT', calculationRationale: `Latest close ₹${latest.close} vs Resistance ₹${resistance}.` },
    rvol: { value: rvol, provenance: 'DERIVED_METRIC', calculationRationale: rvol === null ? 'WAIT_FOR_DATA: 20 prior and one current valid NSE-session volume observations are required.' : 'Relative volume compared to 20-session average volume.' },
    strongCandleClose: { value: strongClose, provenance: 'INFERRED_PATTERN', calculationRationale: 'Candle closed in upper 30% of its daily range.' },
    retestConfirmation: {
      value: retestConfirmed,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: retestConfirmed === true
        ? `Latest low retested prior breakout resistance ₹${resistance} within ±1.5% and closed above it.`
        : retestConfirmed === false
          ? 'No qualifying prior breakout retest is confirmed in the latest session.'
          : 'NOT AVAILABLE: the 31-session retest window is incomplete or contains an untrusted archive session.',
    },
    confirmationScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Breakout confirmation score (${pts}/10) based on resistance clearance, RVOL, candle close, and any confirmed retest.`,
    },
    rationale: `Breakout Confirmation Score: ${pts}/10. Closed above resistance: ${closedAbove}, Retest: ${retestConfirmed === null ? 'NOT AVAILABLE' : retestConfirmed}, RVOL: ${rvol === null ? 'NOT AVAILABLE' : rvol + 'x'}.`,
  };
}

export function evaluateRiskFundamentals(params: {
  series: string;
  hasCorporateActionGap?: boolean;
  fundamentals?: {
    roe?: number | null;
    roce?: number | null;
    debtToEquity?: number | null;
    interestCoverage?: number | null;
    operatingCashFlowPositive?: boolean | null;
    reportingPeriod?: string | null;
    metricStatuses?: Partial<Record<
      'roe' | 'roce' | 'debtToEquity' | 'interestCoverage' | 'operatingCashFlowPositive',
      'PASS' | 'FAIL' | 'BLOCKED' | 'MISSING'
    >>;
  } | null;
  riskRewardRatio: number;
  isCircuitLocked?: boolean;
}): RiskFundamentalsResult {
  const ser = (params.series || 'EQ').trim().toUpperCase();
  const isT2t = ser === 'BE' || ser === 'BZ';
  const hasGap = params.hasCorporateActionGap ?? false;
  const isCircuitLocked = params.isCircuitLocked === true;
  const fund = params.fundamentals;

  const fundamentalMetrics = [
    { label: 'ROE', value: fund?.roe, status: fund?.metricStatuses?.roe },
    { label: 'ROCE', value: fund?.roce, status: fund?.metricStatuses?.roce },
    { label: 'Debt / Equity', value: fund?.debtToEquity, status: fund?.metricStatuses?.debtToEquity },
    { label: 'Interest Coverage', value: fund?.interestCoverage, status: fund?.metricStatuses?.interestCoverage },
    { label: 'Operating Cash Flow', value: fund?.operatingCashFlowPositive, status: fund?.metricStatuses?.operatingCashFlowPositive },
  ];
  const availableFundMetrics = fundamentalMetrics.filter((metric) =>
    metric.value !== null && metric.value !== undefined &&
    (metric.status === 'PASS' || metric.status === 'FAIL')
  ).length;
  const coverage: 'COMPLETE' | 'PARTIAL' | 'WAIT_FOR_DATA' = availableFundMetrics === 5
    ? 'COMPLETE'
    : availableFundMetrics > 0 ? 'PARTIAL' : 'WAIT_FOR_DATA';

  const warnings: string[] = fundamentalMetrics
    .filter((metric) => metric.value !== null && metric.value !== undefined && metric.status === 'FAIL')
    .map((metric) => `Official filing metric failed: ${metric.label}.`);
  if (params.hasCorporateActionGap === undefined) {
    warnings.push('Corporate-action discontinuity check NOT AVAILABLE; this risk check is not verified.');
  }
  let veto = false;
  let vetoReason: string | null = null;

  if (isT2t) {
    veto = true;
    vetoReason = 'Trade-to-Trade (BE/BZ) series has mandatory gross settlement restrictions.';
    warnings.push(vetoReason);
  }
  if (hasGap) {
    veto = true;
    vetoReason = 'Unverified corporate action gap detected; price discontinuity quarantined.';
    warnings.push(vetoReason);
  }
  if (isCircuitLocked) {
    veto = true;
    vetoReason = 'Latest session is circuit-locked (high equals low); liquidity and execution are impaired.';
    warnings.push(vetoReason);
  }
  if (params.riskRewardRatio < 2.0) {
    veto = true;
    vetoReason = `Risk/Reward ratio (${params.riskRewardRatio.toFixed(1)}:1) is below mandatory 1:2 minimum rule.`;
    warnings.push(vetoReason);
  }

  // 10 Pts Max: two points for each metric whose official filing check is PASS.
  let pts = fundamentalMetrics.filter((metric) =>
    metric.value !== null && metric.value !== undefined && metric.status === 'PASS'
  ).length * 2;
  if (isT2t || hasGap || isCircuitLocked || params.riskRewardRatio < 2.0) pts = 0;

  return {
    fundamentalCoverage: { value: coverage, provenance: 'CONFIRMED_FACT', calculationRationale: `Fundamental coverage status: ${coverage}.` },
    roe: { value: fund?.roe ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Return on Equity.' },
    roce: { value: fund?.roce ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Return on Capital Employed.' },
    debtToEquity: { value: fund?.debtToEquity ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Debt to Equity ratio.' },
    interestCoverage: { value: fund?.interestCoverage ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Interest coverage ratio.' },
    operatingCashFlowPositive: { value: fund?.operatingCashFlowPositive ?? null, provenance: 'CONFIRMED_FACT', calculationRationale: 'Operating cash flow positive indicator.' },
    reportingPeriod: { value: fund?.reportingPeriod || 'NOT AVAILABLE', provenance: 'CONFIRMED_FACT', calculationRationale: fund?.reportingPeriod ? 'Official filing reporting period.' : 'No official filing period is available for these metrics.' },
    riskScore: { value: veto ? 100 : 15, provenance: 'INFERRED_PATTERN', calculationRationale: 'Risk score reflecting T2T status, corporate gaps, and R:R.' },
    riskFundamentalsScore: {
      value: pts,
      provenance: 'INFERRED_PATTERN',
      calculationRationale: `Risk & Fundamentals score (${pts}/10): two points per official metric marked PASS; failed, blocked, and missing metrics earn no points.`,
    },
    activeWarnings: { value: warnings, provenance: 'CONFIRMED_FACT', calculationRationale: 'Active safety warnings and quarantine flags.' },
    vetoTriggered: { value: veto, provenance: 'CONFIRMED_FACT', calculationRationale: veto ? `VETOED: ${vetoReason}` : 'No hard critical risk vetoes triggered.' },
    vetoReason: { value: vetoReason, provenance: 'CONFIRMED_FACT', calculationRationale: vetoReason || 'None' },
    rationale: `Risk & Fundamentals Score: ${pts}/10 from official metric PASS statuses. Veto Triggered: ${veto}. Warnings: ${warnings.length}.`,
  };
}

export function evaluateInstitutionalFootprintRecord(params: {
  symbol: string;
  companyName: string;
  sector?: string | null;
  series: string;
  history: DailyBhavRow[];
  bulkDeals?: Array<{ symbol: string; clientName: string; dealType: string; buySell: 'BUY' | 'SELL' | 'UNVERIFIED'; quantity: number; tradedPrice: number; date?: string }>;
  latestBulkDealDate?: string | null;
  fnoData?: { isEligible: boolean; priceChangePct: number | null; oiChangePct: number | null };
  sectorRs?: number | null;
  niftyRs?: number | null;
  hasCorporateActionGap?: boolean;
  fundamentals?: any;
  marketSessionDates?: string[];
  untrustedArchiveSessionDates?: string[];
  asOfDate?: string;
  min20dMedianCr?: number;
  min60dMedianCr?: number;
}): InstitutionalFootprintRecord | null {
  const normalizedSeries = params.series.trim().toUpperCase();
  const seriesHistory = params.history
    .filter((bar) =>
      bar.series.trim().toUpperCase() === normalizedSeries &&
      (!params.asOfDate || bar.date <= params.asOfDate)
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const liquidity = evaluateLiquidityEngine({
    symbol: params.symbol,
    series: normalizedSeries,
    history: seriesHistory,
    marketSessionDates: params.marketSessionDates,
    untrustedArchiveSessionDates: params.untrustedArchiveSessionDates,
    asOfDate: params.asOfDate,
    min20dMedianCr: params.min20dMedianCr,
    min60dMedianCr: params.min60dMedianCr,
  });
  if (!liquidity.liquidityPass.value) {
    return null;
  }

  const latestHistoryDate = seriesHistory[seriesHistory.length - 1]?.date ?? '';
  const deliveryAsOfDate = params.asOfDate ?? latestHistoryDate;
  const marketSessionsAsOfDate = params.marketSessionDates?.filter((date) => date <= deliveryAsOfDate);
  const deliveryTimeline = buildSeriesDeliveryTimeline(
    seriesHistory.map((bar) => ({
      date: bar.date,
      series: bar.series,
      delivPer: bar.delivPer,
      volume: bar.volume,
      trades: bar.trades,
      delivQty: bar.delivQty,
    })),
    normalizedSeries,
    marketSessionsAsOfDate
  );
  const deliveryResult =
    latestHistoryDate === deliveryAsOfDate && deliveryTimeline.at(-1)?.delivPer != null
      ? computeDeliveryCategoryAtSlice(deliveryTimeline, deliveryAsOfDate, false)
      : {
          deliveryCategory: 'WAIT_FOR_DATA' as const,
          passA: false,
          passB: false,
          rolling5dGt60Count: 0,
          maxConsecutiveRolling5dGt60: 0,
          dailyGt60Count: 0,
          valid30dCount: 0,
          total30dSessions: 0,
        };
  const latestFive = latestHistoryDate === deliveryAsOfDate
    ? deliveryTimeline.slice(-5)
    : [];
  const latestFiveValid = latestFive.length === 5 && latestFive.every((bar) =>
    bar.series?.trim().toUpperCase() === 'EQ' &&
    typeof bar.delivPer === 'number' &&
    Number.isFinite(bar.delivPer) &&
    bar.delivPer >= 0 &&
    bar.delivPer <= 100
  );
  const deliveryAverage5D = latestFiveValid
    ? Number((latestFive.reduce((sum, bar) => sum + (bar.delivPer as number), 0) / 5).toFixed(2))
    : null;
  const deliveryEligibility = {
    category: deliveryResult.deliveryCategory,
    passA: deliveryResult.passA,
    passB: deliveryResult.passB,
    average5D: deliveryAverage5D,
    latestFiveDeliveryPct: latestFiveValid ? latestFive.map((bar) => bar.delivPer as number) : [],
    reason:
      deliveryResult.deliveryCategory === 'A_AND_B'
        ? 'A PASS: latest 5-session average >=60%; B PASS: every one of the latest 5 sessions >=60%.'
        : deliveryResult.deliveryCategory === 'A_ONLY'
          ? 'A PASS: latest 5-session average >=60%; B FAIL: at least one of the latest 5 sessions is below 60%. A is independently eligible.'
          : deliveryResult.deliveryCategory === 'NONE'
            ? 'A and B both fail, or the security is not eligible EQ series.'
            : 'WAIT: latest EOD session or five consecutive valid EQ delivery observations are missing.',
  };
  const priceStruct = evaluatePriceStructure(
    seriesHistory,
    params.marketSessionDates,
    params.untrustedArchiveSessionDates,
    deliveryAsOfDate
  );
  if (
    priceStruct.priceStructureScore.value === null &&
    deliveryEligibility.category !== 'WAIT_FOR_DATA'
  ) return null;
  const volConf = evaluateVolumeConfirmation(seriesHistory, params.marketSessionDates, deliveryAsOfDate);
  const vol20 = evaluateVolumeProfile(
    seriesHistory,
    20,
    params.marketSessionDates,
    params.untrustedArchiveSessionDates,
    deliveryAsOfDate
  );
  const vol60 = evaluateVolumeProfile(
    seriesHistory,
    60,
    params.marketSessionDates,
    params.untrustedArchiveSessionDates,
    deliveryAsOfDate
  );
  const accumDist = evaluateAccumulationDistribution(seriesHistory, params.marketSessionDates, deliveryAsOfDate);
  const bigPlayer = evaluateBigPlayerEvidence({
    symbol: params.symbol,
    bulkDeals: params.bulkDeals,
    fnoData: params.fnoData,
    latestDealDate: params.latestBulkDealDate,
    asOfDate: deliveryAsOfDate,
  });
  const relStr = evaluateRelativeStrength({ sectorRs: params.sectorRs, niftyRs: params.niftyRs });
  const breakout = evaluateBreakoutConfirmation({
    history: seriesHistory,
    marketSessionDates: params.marketSessionDates,
    untrustedArchiveSessionDates: params.untrustedArchiveSessionDates,
    asOfDate: deliveryAsOfDate,
  });
  if (
    breakout.confirmationScore.value === null &&
    deliveryEligibility.category !== 'WAIT_FOR_DATA'
  ) return null;

  const latestBar = seriesHistory[seriesHistory.length - 1];
  const latestClose = latestBar?.close;
  const recentLows = seriesHistory.slice(-10).map((bar) => bar.low);
  if (
    typeof latestClose !== 'number' || !Number.isFinite(latestClose) || latestClose <= 0 ||
    recentLows.length < 5 ||
    recentLows.some((low) => typeof low !== 'number' || !Number.isFinite(low) || low <= 0)
  ) return null;

  const recentLow = Math.min(...(recentLows as number[]));
  // Place the protective stop below the recent 10-session swing low. The previous
  // fixed 5% floor unnecessarily blocked higher-priced shares even when nearby
  // structural support allowed a position within the ₹1,000 per-share risk ceiling.
  const stopLoss = Number((recentLow * 0.98).toFixed(2));
  const entryZone = {
    low: Number((latestClose * 0.99).toFixed(2)),
    high: Number((latestClose * 1.01).toFixed(2)),
  };
  const riskPerShare = entryZone.high - stopLoss;
  if (!Number.isFinite(riskPerShare) || riskPerShare <= 0) return null;
  const twoRiskTarget = Number((Math.ceil((entryZone.high + riskPerShare * 2) * 100) / 100).toFixed(2));
  const resistance = breakout.resistanceLevel.value;
  const overheadResistanceBelowT1 = typeof resistance === 'number' &&
    Number.isFinite(resistance) &&
    resistance > entryZone.high &&
    resistance < twoRiskTarget;
  const target1 = overheadResistanceBelowT1 ? Number(resistance.toFixed(2)) : twoRiskTarget;
  const target2 = Number((Math.ceil((entryZone.high + riskPerShare * 3) * 100) / 100).toFixed(2));
  const riskRewardRatio = Number((((target1 - entryZone.high) / riskPerShare)).toFixed(2));
  const isCircuitLocked =
    typeof latestBar?.high === 'number' &&
    typeof latestBar?.low === 'number' &&
    Number.isFinite(latestBar.high) &&
    Number.isFinite(latestBar.low) &&
    latestBar.high > 0 &&
    latestBar.high === latestBar.low;

  // Run the split/discontinuity detector on the actual NSE EQ history.
  // Without an official action filing, a >=1.85x seam is never auto-adjusted;
  // it is quarantined and hard-vetoed rather than allowed into a swing shortlist.
  const corporateActionSeams = inspectIntraSeriesSplitSeams(
    seriesHistory.map((bar) => ({
      date: bar.date,
      open: typeof bar.open === 'number' && Number.isFinite(bar.open) ? bar.open : (bar.close as number),
      high: typeof bar.high === 'number' && Number.isFinite(bar.high) ? bar.high : (bar.close as number),
      low: typeof bar.low === 'number' && Number.isFinite(bar.low) ? bar.low : (bar.close as number),
      close: bar.close as number,
      volume: typeof bar.volume === 'number' && Number.isFinite(bar.volume) ? bar.volume : 0,
    }))
  );
  const discontinuityQuarantine = detectUnadjustedDiscontinuityQuarantine(
    seriesHistory,
    deliveryAsOfDate
  );
  const hasCorporateActionGap =
    params.hasCorporateActionGap === true ||
    corporateActionSeams.hasUnadjustedSeamWarning ||
    discontinuityQuarantine !== null;

  const riskFund = evaluateRiskFundamentals({
    series: params.series,
    hasCorporateActionGap,
    fundamentals: params.fundamentals,
    riskRewardRatio,
    isCircuitLocked,
  });

  if (overheadResistanceBelowT1) {
    riskFund.activeWarnings.value.push(
      `Target 1 capped at overhead resistance ₹${target1} (below 2R target ₹${twoRiskTarget}); R:R recalculated to ${riskRewardRatio.toFixed(2)}:1.`
    );
  }

  // 100-Point Weighted Sub-Scores
  const subLiquidity = liquidity.liquidityScore.value; // max 15
  // Unavailable price structure is zero-weighted only for an explicit WAIT_FOR_DATA record;
  // such a record is never promoted to an actionable bucket.
  const subPriceStruct = priceStruct.priceStructureScore.value ?? 0; // max 15
  const subVolConf = volConf.volumeConfirmationScore.value; // max 15
  const subAccum = accumDist.accumulationScore.value; // max 15
  const subBigPlayer = bigPlayer.bigPlayerConfidenceScore.value; // max 10
  const subRelStr = relStr.relativeStrengthScore.value; // max 10
  // Missing breakout price evidence contributes no points and cannot be promoted.
  const subBreakout = breakout.confirmationScore.value ?? 0; // max 10
  const subRiskFund = riskFund.riskFundamentalsScore.value; // max 10

  const totalScore = riskFund.vetoTriggered.value
    ? 0
    : subLiquidity + subPriceStruct + subVolConf + subAccum + subBigPlayer + subRelStr + subBreakout + subRiskFund;
  const clampedTotal = Math.min(100, Math.max(0, totalScore));

  let bucket: ActionableFootprintBucket = 'WAIT_FOR_DATA';
  if (
    deliveryEligibility.category === 'WAIT_FOR_DATA' ||
    priceStruct.priceStructureScore.value === null ||
    breakout.confirmationScore.value === null
  ) {
    bucket = 'WAIT_FOR_DATA';
  } else if (riskFund.vetoTriggered.value || accumDist.distributionScore.value >= 65) {
    bucket = 'DISTRIBUTION_TRAP';
  } else if (
    clampedTotal >= 80 &&
    breakout.retestConfirmation.value &&
    breakout.rvol.value !== null &&
    breakout.rvol.value >= 1.5 &&
    breakout.strongCandleClose.value
  ) {
    bucket = 'CONFIRMED_SWING';
  } else if (clampedTotal >= 65) {
    bucket = 'EARLY_ACCUMULATION';
  }

  // Size strictly within both the per-trade risk budget and the ₹25,000 per-slot cap
  // (never force 1 share when a single share breaches risk or slot capital limits).
  const targetRisk = 750; // midpoint of the permitted ₹500 - ₹1,000 risk band
  const maxSlotCapital = 25000;
  const riskBudgetQty = riskPerShare > 0 && riskPerShare <= 1000
    ? Math.floor(targetRisk / riskPerShare)
    : 0;
  const slotCapQty = entryZone.high > 0
    ? Math.floor(maxSlotCapital / entryZone.high)
    : 0;
  const finalQty = Math.min(riskBudgetQty, slotCapQty);
  const estimatedCapital = Number((finalQty * entryZone.high).toFixed(2));

  const qualificationFlags: string[] = [];
  if (deliveryEligibility.category !== 'A_AND_B' && deliveryEligibility.category !== 'A_ONLY') {
    qualificationFlags.push('NON_QUALIFIED_DELIVERY');
  }
  if (riskFund.fundamentalCoverage.value === 'WAIT_FOR_DATA') {
    qualificationFlags.push('WAIT_FOR_DATA');
  } else if (riskFund.fundamentalCoverage.value === 'PARTIAL') {
    qualificationFlags.push('PARTIAL_FUNDAMENTALS');
  }
  if (bigPlayer.dealQualityTag?.value === 'NON_INSTITUTIONAL_WASH') {
    qualificationFlags.push('NON_INSTITUTIONAL_WASH');
  } else if (bigPlayer.dealQualityTag?.value === 'HUF_OR_PROMOTER') {
    qualificationFlags.push('HUF_OR_PROMOTER');
  }
  if (hasCorporateActionGap) {
    qualificationFlags.push('QUARANTINED_DISCONTINUITY');
  }

  return {
    symbol: params.symbol.trim().toUpperCase(),
    deliveryEligibility,
    eodDate: latestBar?.date ?? '',
    companyName: params.companyName || params.symbol,
    sector: params.sector ?? null,
    actionableBucket: bucket,
    liquidity,
    priceStructure: priceStruct,
    volumeConfirmation: volConf,
    volumeProfile20D: vol20,
    volumeProfile60D: vol60,
    accumulationDistribution: accumDist,
    bigPlayerEvidence: bigPlayer,
    relativeStrength: relStr,
    breakoutConfirmation: breakout,
    riskFundamentals: riskFund,
    subScores: {
      liquidity: subLiquidity,
      priceStructure: subPriceStruct,
      volumeConfirmation: subVolConf,
      accumulation: subAccum,
      bigPlayer: subBigPlayer,
      relativeStrength: subRelStr,
      breakoutConfirmation: subBreakout,
      riskFundamentals: subRiskFund,
    },
    total100Score: clampedTotal,
    recommendedEntryZone: entryZone,
    stopLoss,
    target1,
    target2,
    riskRewardRatio,
    positionQuantity: finalQty,
    estimatedCapitalRequired: Number(estimatedCapital.toFixed(2)),
    holdingHorizon: '2-4 weeks',
    vetoTriggered: riskFund.vetoTriggered.value,
    vetoReason: riskFund.vetoReason.value,
    qualificationFlags,
    lastUpdatedUtc: new Date().toISOString(),
  };
}