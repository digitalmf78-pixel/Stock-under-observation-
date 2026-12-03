import type { DeliveryCategory } from '../src/types/trading.ts';

export interface DeliverySessionInput {
  readonly date: string;
  readonly series?: string;
  readonly delivPer: number | null;
}

export interface DeliverySliceResult {
  readonly deliveryCategory: DeliveryCategory;
  readonly passA: boolean;
  readonly passB: boolean;
  readonly rolling5dGt60Count: number;
  readonly maxConsecutiveRolling5dGt60: number;
  readonly dailyGt60Count: number;
  readonly valid30dCount: number;
  readonly total30dSessions: number;
}

export interface DynamicStreakResult {
  readonly consecutiveStreak: number;
  readonly totalQualifyingSessions: number;
  readonly firstStreakDate: string;
  readonly deliveryStatus: string;
  readonly latestCategory: DeliveryCategory;
}

export function isDeliveryAB(category: DeliveryCategory): boolean {
  return category === 'A_AND_B' || category === 'A_ONLY' || category === 'B_ONLY';
}

export type SettlementSeriesType =
  | 'EQ_NORMAL'
  | 'T2T_MANDATORY'
  | 'UNKNOWN'
  | 'OTHER';

export const TRADE_TO_TRADE_SERIES = new Set<string>(['BE', 'BZ']);
export const SME_BOARD_SERIES = new Set<string>(['SM', 'ST']);
export const UNKNOWN_SERIES_TOKENS = new Set<string>([
  '',
  '-',
  'NA',
  'N/A',
  'NULL',
  'NONE',
  'UNDEFINED',
  'UNKNOWN',
]);
export const CONFLICT_SERIES_TOKEN = 'CONFLICT';

export function normalizeSeriesCode(series?: string | null): string {
  const norm = String(series ?? '').trim().toUpperCase();
  if (UNKNOWN_SERIES_TOKENS.has(norm)) return 'UNKNOWN';
  return norm;
}

export function isUnknownOrConflictingSeries(series?: string | null): boolean {
  const norm = normalizeSeriesCode(series);
  return norm === 'UNKNOWN' || norm === CONFLICT_SERIES_TOKEN;
}

export function isSmeSeries(series?: string | null): boolean {
  return SME_BOARD_SERIES.has(normalizeSeriesCode(series));
}

export function isTradeToTradeSeries(series?: string | null): boolean {
  const norm = normalizeSeriesCode(series);
  return TRADE_TO_TRADE_SERIES.has(norm);
}

export function classifySettlementSeries(series?: string | null): SettlementSeriesType {
  const norm = normalizeSeriesCode(series);
  if (norm === 'EQ') return 'EQ_NORMAL';
  if (TRADE_TO_TRADE_SERIES.has(norm)) return 'T2T_MANDATORY';
  if (norm === 'UNKNOWN' || norm === CONFLICT_SERIES_TOKEN) return 'UNKNOWN';
  return 'OTHER';
}

export function describeSeriesDeliveryContext(series?: string | null): {
  series: string;
  isT2tSeries: boolean;
  settlementSeriesType: SettlementSeriesType;
  t2tDeliveryNote: string | null;
} {
  const norm = normalizeSeriesCode(series);
  const isT2tSeries = TRADE_TO_TRADE_SERIES.has(norm);
  const settlementSeriesType = classifySettlementSeries(norm);
  const t2tDeliveryNote = isT2tSeries
    ? `Series ${norm} (Trade-to-Trade): NSE mandates 100% gross delivery settlement (no intraday squaring off); high delivery % reflects exchange settlement rules rather than discretionary EQ institutional accumulation.`
    : null;
  return {
    series: norm,
    isT2tSeries,
    settlementSeriesType,
    t2tDeliveryNote,
  };
}

function isValidDelivPer(val: number | null | undefined): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100;
}

/**
 * Normalizes a chronological delivery timeline:
 * - Deduplicates multiple entries on the same `date` (preserving the latest occurrence for that date)
 * - Sorts strictly ascending by ISO date (`YYYY-MM-DD`)
 * - Optionally restricts strictly to `date <= asOfDate`
 */
function normalizeTimeline(
  rows: ReadonlyArray<DeliverySessionInput>,
  asOfDate?: string
): DeliverySessionInput[] {
  const byDate = new Map<string, DeliverySessionInput>();
  for (const row of rows) {
    if (!row.date) continue;
    if (asOfDate && row.date > asOfDate) continue;
    byDate.set(row.date, row);
  }
  return Array.from(byDate.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );
}

function evaluateDeliveryWindowRange(
  sessions: ReadonlyArray<DeliverySessionInput>,
  startIdx: number,
  endIdx: number,
  isIpo: boolean
): DeliverySliceResult {
  const total30dSessions = endIdx >= startIdx ? endIdx - startIdx + 1 : 0;
  if (total30dSessions <= 0) {
    return {
      deliveryCategory: 'WAIT_FOR_DATA',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count: 0,
      valid30dCount: 0,
      total30dSessions: 0,
    };
  }

  // Determine the series at the evaluation endpoint; never default missing/conflicting series to EQ.
  const endpointRawSeries = sessions[endIdx]?.series;
  const endpointSeries =
    endpointRawSeries === undefined && sessions[endIdx]?.delivPer === null
      ? 'GAP'
      : normalizeSeriesCode(endpointRawSeries);

  if (endpointSeries === 'UNKNOWN' || endpointSeries === CONFLICT_SERIES_TOKEN) {
    return {
      deliveryCategory: 'WAIT_FOR_DATA',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count: 0,
      valid30dCount: 0,
      total30dSessions,
    };
  }

  const isValidSessionForDelivery = (row: DeliverySessionInput): boolean => {
    if (!isValidDelivPer(row.delivPer)) return false;
    const ser = normalizeSeriesCode(row.series);
    return ser !== 'UNKNOWN' && ser !== CONFLICT_SERIES_TOKEN;
  };

  let valid30dCount = 0;
  let dailyGt60Count = 0;
  let sumValid = 0;

  for (let i = startIdx; i <= endIdx; i++) {
    const row = sessions[i];
    if (isValidSessionForDelivery(row)) {
      const val = row.delivPer as number;
      valid30dCount++;
      sumValid += val;
      if (val >= 60.0) {
        dailyGt60Count++;
      }
    }
  }

  // Evaluate each rolling 5-trading-session window [i-4..i] independently
  let rolling5dGt60Count = 0;
  let currentConsecutive = 0;
  let maxConsecutiveRolling5dGt60 = 0;

  for (let i = startIdx + 4; i <= endIdx; i++) {
    let windowSum = 0;
    let windowComplete = true;
    for (let j = i - 4; j <= i; j++) {
      const row = sessions[j];
      if (!isValidSessionForDelivery(row)) {
        windowComplete = false;
        break;
      }
      windowSum += row.delivPer as number;
    }

    if (windowComplete) {
      const avg5 = windowSum / 5;
      if (avg5 >= 60.0) {
        rolling5dGt60Count++;
        currentConsecutive++;
        if (currentConsecutive > maxConsecutiveRolling5dGt60) {
          maxConsecutiveRolling5dGt60 = currentConsecutive;
        }
      } else {
        currentConsecutive = 0;
      }
    } else {
      currentConsecutive = 0;
    }
  }

  // Trade-to-Trade (BE/BZ) mandates 100% delivery by exchange settlement rules.
  // Separate T2T from normal EQ delivery: never promote BE/BZ 100% delivery to confirmed accumulation (A/B).
  if (isTradeToTradeSeries(endpointSeries)) {
    return {
      deliveryCategory: valid30dCount < 5 && !isIpo ? 'WAIT_FOR_DATA' : 'NONE',
      passA: false,
      passB: false,
      rolling5dGt60Count,
      maxConsecutiveRolling5dGt60,
      dailyGt60Count,
      valid30dCount,
      total30dSessions,
    };
  }

  // Only normal EQ series can confirm EQ institutional delivery accumulation.
  if (endpointSeries !== 'EQ') {
    return {
      deliveryCategory: valid30dCount === 0 ? 'WAIT_FOR_DATA' : 'NONE',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count: 0,
      valid30dCount,
      total30dSessions,
    };
  }

  let passA = false;
  let passB = false;
  let deliveryCategory: DeliveryCategory = 'NONE';

  if (valid30dCount < 5) {
    if (isIpo && valid30dCount >= 2) {
      const avgDelivShort = sumValid / valid30dCount;
      passA = avgDelivShort >= 60.0;
      passB = dailyGt60Count >= Math.ceil(valid30dCount * 0.6);
      if (passA && passB) deliveryCategory = 'A_AND_B';
      else if (passA) deliveryCategory = 'A_ONLY';
      else if (passB) deliveryCategory = 'B_ONLY';
    } else {
      deliveryCategory = 'WAIT_FOR_DATA';
    }
  } else {
    passA = maxConsecutiveRolling5dGt60 >= 5;
    passB = dailyGt60Count >= 5;
    if (passA && passB) deliveryCategory = 'A_AND_B';
    else if (passA) deliveryCategory = 'A_ONLY';
    else if (passB) deliveryCategory = 'B_ONLY';
  }

  return {
    deliveryCategory,
    passA,
    passB,
    rolling5dGt60Count,
    maxConsecutiveRolling5dGt60,
    dailyGt60Count,
    valid30dCount,
    total30dSessions,
  };
}

/**
 * Builds a delivery timeline across all trading dates in `fullHistory` while enforcing
 * series integrity: sessions belonging to a different, missing, or conflicting series
 * stay in the chronological grid with `delivPer = null` so missing/different-series gaps
 * NEVER default to `EQ` and NEVER falsely bridge consecutive 5-trading-session windows or streaks.
 */
export function buildSeriesDeliveryTimeline(
  fullHistory: ReadonlyArray<DeliverySessionInput>,
  targetSeries: string,
  marketSessionDates?: ReadonlyArray<string>
): DeliverySessionInput[] {
  const targetNorm = normalizeSeriesCode(targetSeries);
  const validTarget = targetNorm !== 'UNKNOWN' && targetNorm !== CONFLICT_SERIES_TOKEN;
  const byDate = new Map<string, DeliverySessionInput>();

  for (const row of fullHistory) {
    if (!row.date) continue;
    const rowNorm = normalizeSeriesCode(row.series);
    const isRowUnknownOrConflict =
      rowNorm === 'UNKNOWN' || rowNorm === CONFLICT_SERIES_TOKEN;
    const isTargetSeries = validTarget && !isRowUnknownOrConflict && rowNorm === targetNorm;
    const mapped: DeliverySessionInput = {
      date: row.date,
      series: isRowUnknownOrConflict ? rowNorm : row.series,
      delivPer: isTargetSeries
        ? isValidDelivPer(row.delivPer)
          ? row.delivPer
          : null
        : null,
    };
    const prev = byDate.get(row.date);
    if (!prev) {
      byDate.set(row.date, mapped);
    } else {
      const prevNorm = normalizeSeriesCode(prev.series);
      const prevWasUnknownOrConflict =
        prevNorm === 'UNKNOWN' || prevNorm === CONFLICT_SERIES_TOKEN;
      const prevWasTarget =
        validTarget && !prevWasUnknownOrConflict && prevNorm === targetNorm;
      if (isRowUnknownOrConflict || prevWasUnknownOrConflict) {
        // Never allow valid series assumptions to mask an explicit missing/conflicting row
        byDate.set(row.date, {
          date: row.date,
          series:
            rowNorm === CONFLICT_SERIES_TOKEN || prevNorm === CONFLICT_SERIES_TOKEN
              ? CONFLICT_SERIES_TOKEN
              : 'UNKNOWN',
          delivPer: null,
        });
      } else if (isTargetSeries && !prevWasTarget) {
        byDate.set(row.date, mapped);
      } else if (isTargetSeries === prevWasTarget && isValidDelivPer(mapped.delivPer)) {
        byDate.set(row.date, mapped);
      }
    }
  }

  if (marketSessionDates && marketSessionDates.length > 0 && byDate.size > 0) {
    let minDate = '';
    let maxDate = '';
    for (const dt of byDate.keys()) {
      if (!minDate || dt < minDate) minDate = dt;
      if (!maxDate || dt > maxDate) maxDate = dt;
    }
    for (const sessionDt of marketSessionDates) {
      if (sessionDt >= minDate && sessionDt <= maxDate && !byDate.has(sessionDt)) {
        byDate.set(sessionDt, {
          date: sessionDt,
          series: undefined,
          delivPer: null,
        });
      }
    }
  }

  return Array.from(byDate.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );
}

/**
 * Evaluates 30-calendar-day Delivery Cycle A and Cycle B as of `asOfDate`.
 *
 * Cycle A:
 * - Evaluates each rolling 5-trading-session window `[i - 4 .. i]` inside the 30-day window
 *   INDEPENDENTLY. All 5 consecutive trading sessions in the window must have valid finite
 *   `delivPer` (gaps with `null` are NOT skipped/collapsed), and the 5-session arithmetic
 *   mean must be >= 60.0%.
 * - Requires at least 5 CONSECUTIVE qualifying rolling 5-trading-session windows
 *   (`maxConsecutiveRolling5dGt60 >= 5`) within the 30-day lookback.
 *
 * Cycle B:
 * - Requires at least 5 individual trading sessions with `delivPer >= 60.0%` within the
 *   30-day lookback.
 *
 * Preserves existing IPO short-window rules (`2 <= valid30dCount < 5` for IPOs).
 */
export function computeDeliveryCategoryAtSlice(
  seriesSlice: ReadonlyArray<DeliverySessionInput>,
  asOfDate: string,
  isIpo: boolean
): DeliverySliceResult {
  const asOfMs = Date.parse(`${asOfDate}T00:00:00Z`);
  if (!Number.isFinite(asOfMs)) {
    return {
      deliveryCategory: 'WAIT_FOR_DATA',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count: 0,
      valid30dCount: 0,
      total30dSessions: 0,
    };
  }

  const cutoff30dMs = asOfMs - 29 * 24 * 60 * 60 * 1000;
  const timeline = normalizeTimeline(seriesSlice, asOfDate);

  // Preserve every trading session in the 30-day inclusive window without dropping nulls
  const sessions30d = timeline.filter((d) => {
    const ms = Date.parse(`${d.date}T00:00:00Z`);
    return Number.isFinite(ms) && ms >= cutoff30dMs && ms <= asOfMs;
  });

  return evaluateDeliveryWindowRange(sessions30d, 0, sessions30d.length - 1, isIpo);
}

/**
 * Computes the latest 5-trading-session delivery average strictly over the most recent
 * 5 contiguous trading sessions (or 2..4 contiguous valid sessions at the tail for recent IPOs).
 * Returns `null` if any session in the 5-session tail lacks valid `delivPer`.
 */
export function computeAverageDelivery5D(
  seriesRows: ReadonlyArray<DeliverySessionInput>,
  isIpo: boolean,
  asOfDate?: string
): number | null {
  const timeline = normalizeTimeline(seriesRows, asOfDate);
  const isValidTailRow = (d: DeliverySessionInput) =>
    isValidDelivPer(d.delivPer) && !isUnknownOrConflictingSeries(d.series);
  if (timeline.length >= 5) {
    const tail5 = timeline.slice(-5);
    if (tail5.every(isValidTailRow)) {
      return tail5.reduce((acc, d) => acc + (d.delivPer as number), 0) / 5;
    }
    return null;
  }

  if (isIpo && timeline.length >= 2) {
    if (timeline.every(isValidTailRow)) {
      return timeline.reduce((acc, d) => acc + (d.delivPer as number), 0) / timeline.length;
    }
  }

  return null;
}

/**
 * Dynamically computes the unbroken trailing A/B qualifying streak and total qualifying
 * sessions across the chronological timeline with zero hardcoded date overrides.
 */
export function computeDynamicDeliveryStreak(
  seriesRows: ReadonlyArray<DeliverySessionInput>,
  isIpoOrResolver: boolean | ((asOfDate: string) => boolean),
  asOfDate?: string
): DynamicStreakResult {
  const timeline = normalizeTimeline(seriesRows, asOfDate);
  if (timeline.length === 0) {
    return {
      consecutiveStreak: 0,
      totalQualifyingSessions: 0,
      firstStreakDate: '',
      deliveryStatus: 'WAIT_FOR_DATA',
      latestCategory: 'WAIT_FOR_DATA',
    };
  }

  const dateMs = new Float64Array(timeline.length);
  let allDatesFinite = true;
  for (let k = 0; k < timeline.length; k++) {
    const ms = Date.parse(`${timeline[k].date}T00:00:00Z`);
    dateMs[k] = ms;
    if (!Number.isFinite(ms)) allDatesFinite = false;
  }

  let totalQualifyingSessions = 0;
  let consecutiveStreak = 0;
  let firstStreakDate = '';
  let streakOpen = true;
  let latestCategory: DeliveryCategory = 'NONE';
  const latestSeriesNorm = normalizeSeriesCode(timeline[timeline.length - 1]?.series);
  const windowDaysMs = 29 * 24 * 60 * 60 * 1000;
  let startPtr = timeline.length - 1;

  for (let i = timeline.length - 1; i >= 0; i--) {
    const sliceDate = timeline[i].date;
    const isIpoAtDate =
      typeof isIpoOrResolver === 'function' ? isIpoOrResolver(sliceDate) : isIpoOrResolver;

    let res: DeliverySliceResult;
    if (allDatesFinite) {
      const asOfMs = dateMs[i];
      const cutoff30dMs = asOfMs - windowDaysMs;
      if (startPtr > i) startPtr = i;
      while (startPtr > 0 && dateMs[startPtr - 1] >= cutoff30dMs) {
        startPtr--;
      }
      while (startPtr <= i && dateMs[startPtr] < cutoff30dMs) {
        startPtr++;
      }
      res = evaluateDeliveryWindowRange(timeline, startPtr, i, isIpoAtDate);
    } else {
      res = computeDeliveryCategoryAtSlice(timeline.slice(0, i + 1), sliceDate, isIpoAtDate);
    }

    if (i === timeline.length - 1) {
      latestCategory = res.deliveryCategory;
    }

    if (isDeliveryAB(res.deliveryCategory)) {
      totalQualifyingSessions++;
      if (streakOpen) {
        consecutiveStreak++;
        firstStreakDate = sliceDate;
      }
    } else {
      streakOpen = false;
    }
  }

  let deliveryStatus: string;
  if (latestSeriesNorm === CONFLICT_SERIES_TOKEN) {
    deliveryStatus = 'SERIES_CONFLICT_WAIT';
  } else if (latestSeriesNorm === 'UNKNOWN') {
    deliveryStatus = 'UNKNOWN_SERIES_WAIT';
  } else if (isTradeToTradeSeries(latestSeriesNorm)) {
    deliveryStatus =
      latestCategory === 'WAIT_FOR_DATA' ? 'WAIT_FOR_DATA' : 'T2T_MANDATORY_DELIVERY';
  } else {
    deliveryStatus = isDeliveryAB(latestCategory)
      ? consecutiveStreak > 1
        ? `ACTIVE_STREAK_${consecutiveStreak}D`
        : 'NEW_QUALIFIER'
      : latestCategory;
  }

  return {
    consecutiveStreak,
    totalQualifyingSessions,
    firstStreakDate,
    deliveryStatus,
    latestCategory,
  };
}

export interface DeliveryQuantityInput {
  readonly date: string;
  readonly delivQty: number | null;
  readonly volume?: number | null;
  readonly trades?: number | null;
}

export type DeliveryQuantityBaselineStatus =
  | 'OK'
  | 'INSUFFICIENT_DATA'
  | 'NO_TRADE_SESSION'
  | 'CORRUPT_DATA'
  | 'MISSING_LATEST_ROW'
  | 'ZERO_BASELINE';

export interface DeliveryQuantityEvaluation {
  readonly ratio: number | null;
  readonly status: DeliveryQuantityBaselineStatus;
  readonly reason: string | null;
  readonly latestDelivQty: number | null;
  readonly baselineAvgDelivQty: number | null;
  readonly windowSessionCount: number;
  readonly minRequiredCount: number;
  readonly validCount: number;
  readonly activeValidCount: number;
  readonly validZeroCount: number;
  readonly noTradeCount: number;
  readonly missingRowCount: number;
  readonly unknownCount: number;
  readonly corruptCount: number;
}

type ClassifiedDeliveryRow =
  | { readonly kind: 'VALID_POS'; readonly qty: number }
  | { readonly kind: 'VALID_ZERO'; readonly qty: 0 }
  | { readonly kind: 'NO_TRADE_ZERO'; readonly qty: 0 }
  | { readonly kind: 'NO_TRADE_UNKNOWN' }
  | { readonly kind: 'UNKNOWN' }
  | { readonly kind: 'CORRUPT' };

function isInvalidNonNegativeNumber(val: unknown): boolean {
  return typeof val !== 'number' || !Number.isFinite(val) || val < 0;
}

function classifyDeliveryQuantityRow(row: DeliveryQuantityInput): ClassifiedDeliveryRow {
  const hasVol = row.volume !== undefined && row.volume !== null;
  const hasTrades = row.trades !== undefined && row.trades !== null;
  const hasQty = row.delivQty !== undefined && row.delivQty !== null;

  if (hasVol && isInvalidNonNegativeNumber(row.volume)) {
    return { kind: 'CORRUPT' };
  }
  if (hasTrades && isInvalidNonNegativeNumber(row.trades)) {
    return { kind: 'CORRUPT' };
  }
  if (hasQty && isInvalidNonNegativeNumber(row.delivQty)) {
    return { kind: 'CORRUPT' };
  }
  if (
    hasVol &&
    hasQty &&
    (row.delivQty as number) > (row.volume as number)
  ) {
    return { kind: 'CORRUPT' };
  }

  const isNoTrade = row.volume === 0 || (!hasVol && row.trades === 0);
  if (isNoTrade) {
    if (row.delivQty === 0) {
      return { kind: 'NO_TRADE_ZERO', qty: 0 };
    }
    return { kind: 'NO_TRADE_UNKNOWN' };
  }

  if (!hasQty) {
    return { kind: 'UNKNOWN' };
  }

  const qty = row.delivQty as number;
  if (qty === 0) {
    return { kind: 'VALID_ZERO', qty: 0 };
  }
  return { kind: 'VALID_POS', qty };
}

/**
 * Evaluates delivery quantity ratio (`latest.delivQty / avg(prior 20 NSE sessions)`) anchored
 * strictly to the NSE trading session calendar ending immediately before `asOfDate`.
 *
 * Explicitly distinguishes:
 * - Valid zero delivery quantity (`delivQty === 0` on traded or volume-unspecified sessions)
 * - No-trade sessions (`volume === 0`, or `volume` absent and `trades === 0`)
 * - Missing rows (NSE session date absent from `rows`)
 * - Unknown delivery values (`delivQty === null`)
 * - Corrupt records (`delivQty < 0`, `NaN`, `Infinity`, `volume < 0`, or `delivQty > volume`)
 *
 * Unknown/missing rows are NEVER converted to `0` and NEVER stretch the baseline past `lookback`
 * prior NSE sessions; corrupt records or insufficient active baseline coverage return explicit
 * non-trustworthy statuses with `ratio: null`.
 */
export function evaluateDeliveryQuantityRatio(
  rows: ReadonlyArray<DeliveryQuantityInput>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  isIpo: boolean,
  lookback = 20,
  listingDateIso?: string
): DeliveryQuantityEvaluation {
  if (!Number.isInteger(lookback) || lookback < 1) {
    throw new RangeError(
      `Delivery quantity ratio lookback must be a positive integer, received ${lookback}`
    );
  }
  const minRequiredCount = isIpo ? 2 : 10;
  const emptyResult = (
    status: DeliveryQuantityBaselineStatus,
    reason: string,
    overrides: Partial<DeliveryQuantityEvaluation> = {}
  ): DeliveryQuantityEvaluation => ({
    ratio: null,
    status,
    reason,
    latestDelivQty: null,
    baselineAvgDelivQty: null,
    windowSessionCount: 0,
    minRequiredCount,
    validCount: 0,
    activeValidCount: 0,
    validZeroCount: 0,
    noTradeCount: 0,
    missingRowCount: 0,
    unknownCount: 0,
    corruptCount: 0,
    ...overrides,
  });

  const sessions = Array.from(new Set(marketSessionDates.filter(Boolean))).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  let asOfIdx = -1;
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessions[i] === asOfDate) {
      asOfIdx = i;
      break;
    }
  }
  if (asOfIdx < 1) {
    return emptyResult('INSUFFICIENT_DATA', 'Insufficient NSE session history before asOfDate.');
  }

  const byDate = new Map<string, ClassifiedDeliveryRow>();
  let earliestRowDate = '';
  for (const row of rows) {
    if (!row.date || row.date > asOfDate) continue;
    if (!earliestRowDate || row.date < earliestRowDate) earliestRowDate = row.date;
    byDate.set(row.date, classifyDeliveryQuantityRow(row));
  }

  const latestClassified = byDate.get(asOfDate);
  if (!latestClassified) {
    return emptyResult('MISSING_LATEST_ROW', `Missing Bhavcopy row on ${asOfDate}.`);
  }
  if (latestClassified.kind === 'CORRUPT') {
    return emptyResult(
      'CORRUPT_DATA',
      `Corrupt delivery/volume data on latest session ${asOfDate}.`,
      { corruptCount: 1 }
    );
  }
  if (
    latestClassified.kind === 'NO_TRADE_ZERO' ||
    latestClassified.kind === 'NO_TRADE_UNKNOWN'
  ) {
    return emptyResult(
      'NO_TRADE_SESSION',
      `Latest session ${asOfDate} had zero traded volume (no-trade session).`,
      { noTradeCount: 1 }
    );
  }
  if (latestClassified.kind === 'UNKNOWN') {
    return emptyResult(
      'INSUFFICIENT_DATA',
      `Latest session ${asOfDate} lacks delivery quantity.`,
      { unknownCount: 1 }
    );
  }
  const latestQty = latestClassified.qty;

  let priorStartIdx = asOfIdx - lookback;
  if (isIpo) {
    const anchorDate =
      listingDateIso && listingDateIso <= asOfDate ? listingDateIso : earliestRowDate;
    let firstActiveIdx = 0;
    if (anchorDate) {
      const idx = sessions.findIndex((d) => d >= anchorDate);
      if (idx >= 0) firstActiveIdx = idx;
    }
    priorStartIdx = Math.max(0, asOfIdx - lookback, firstActiveIdx);
    if (asOfIdx - priorStartIdx < 2) {
      return emptyResult(
        'INSUFFICIENT_DATA',
        `IPO history has fewer than 2 prior NSE sessions (${asOfIdx - priorStartIdx}).`,
        { latestDelivQty: latestQty, windowSessionCount: Math.max(0, asOfIdx - priorStartIdx) }
      );
    }
  } else if (priorStartIdx < 0) {
    return emptyResult(
      'INSUFFICIENT_DATA',
      `Fewer than ${lookback} prior NSE sessions available (${asOfIdx}).`,
      { latestDelivQty: latestQty, windowSessionCount: asOfIdx }
    );
  }

  const priorWindowDates = sessions.slice(priorStartIdx, asOfIdx);
  const baselineSamples: number[] = [];
  let validCount = 0;
  let activeValidCount = 0;
  let validZeroCount = 0;
  let noTradeCount = 0;
  let missingRowCount = 0;
  let unknownCount = 0;
  let corruptCount = 0;

  for (const dt of priorWindowDates) {
    const classified = byDate.get(dt);
    if (!classified) {
      missingRowCount++;
      continue;
    }
    switch (classified.kind) {
      case 'CORRUPT':
        corruptCount++;
        break;
      case 'MISSING_LATEST_ROW' as never:
        break;
      case 'NO_TRADE_ZERO':
        noTradeCount++;
        validCount++;
        baselineSamples.push(0);
        break;
      case 'NO_TRADE_UNKNOWN':
        noTradeCount++;
        break;
      case 'UNKNOWN':
        unknownCount++;
        break;
      case 'VALID_ZERO':
        validZeroCount++;
        activeValidCount++;
        validCount++;
        baselineSamples.push(0);
        break;
      case 'VALID_POS':
        activeValidCount++;
        validCount++;
        baselineSamples.push(classified.qty);
        break;
    }
  }

  const windowSessionCount = priorWindowDates.length;
  const countsSnapshot = {
    latestDelivQty: latestQty,
    windowSessionCount,
    minRequiredCount,
    validCount,
    activeValidCount,
    validZeroCount,
    noTradeCount,
    missingRowCount,
    unknownCount,
    corruptCount,
  };

  if (corruptCount > 0) {
    return emptyResult(
      'CORRUPT_DATA',
      `Corrupt delivery or volume record(s) (${corruptCount}) detected inside the ${windowSessionCount}-session baseline window.`,
      countsSnapshot
    );
  }

  if (activeValidCount < minRequiredCount || baselineSamples.length < minRequiredCount) {
    return emptyResult(
      'INSUFFICIENT_DATA',
      `Only ${activeValidCount} active traded delivery observation(s) in the ${windowSessionCount}-session window (requires >= ${minRequiredCount}; missing=${missingRowCount}, unknown=${unknownCount}, noTrade=${noTradeCount}).`,
      countsSnapshot
    );
  }

  const avgDelivQty =
    baselineSamples.reduce((sum, q) => sum + q, 0) / baselineSamples.length;
  if (!Number.isFinite(avgDelivQty) || avgDelivQty <= 0) {
    return emptyResult(
      'ZERO_BASELINE',
      `Baseline average delivery quantity is zero across ${baselineSamples.length} observations.`,
      { ...countsSnapshot, baselineAvgDelivQty: 0 }
    );
  }

  const ratio = latestQty / avgDelivQty;
  if (!Number.isFinite(ratio)) {
    return emptyResult('INSUFFICIENT_DATA', 'Computed non-finite delivery quantity ratio.', {
      ...countsSnapshot,
      baselineAvgDelivQty: avgDelivQty,
    });
  }

  return {
    ratio,
    status: 'OK',
    reason: null,
    baselineAvgDelivQty: avgDelivQty,
    ...countsSnapshot,
  };
}

/**
 * Computes delivery quantity ratio (`latest.delivQty / avg(prior 20 NSE sessions)`) anchored strictly
 * to the NSE trading session calendar ending immediately before `asOfDate`.
 *
 * Returns `null` whenever baseline data is insufficient, missing on `asOfDate`, no-trade on `asOfDate`,
 * corrupt, or has a zero baseline mean.
 */
export function computeDeliveryQuantityRatio(
  rows: ReadonlyArray<DeliveryQuantityInput>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  isIpo: boolean,
  lookback = 20,
  listingDateIso?: string
): number | null {
  return evaluateDeliveryQuantityRatio(
    rows,
    marketSessionDates,
    asOfDate,
    isIpo,
    lookback,
    listingDateIso
  ).ratio;
}

export {
  evaluateAccumulationBreakoutStage,
} from './accumulationClassifier.ts';
export type {
  AccumulationClassificationInput,
  AccumulationStageCategory,
  AccumulationStageEvaluation,
} from './accumulationClassifier.ts';
