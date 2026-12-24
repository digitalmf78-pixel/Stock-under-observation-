import type { DeliveryCategory } from '../src/types/trading.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export interface DeliverySessionInput {
  readonly date: string;
  readonly series?: string;
  readonly delivPer: number | null;
  /** Optional source-row activity fields; production Bhavcopy rows always supply volume. */
  readonly volume?: number | null;
  readonly trades?: number | null;
  readonly delivQty?: number | null;
  readonly high?: number | null;
  readonly low?: number | null;
}

export function isCircuitLockedDeliveryBar(row: DeliverySessionInput): boolean {
  return (
    typeof row.high === 'number' &&
    typeof row.low === 'number' &&
    Number.isFinite(row.high) &&
    Number.isFinite(row.low) &&
    row.high > 0 &&
    row.low > 0 &&
    row.high === row.low
  );
}

export interface DeliverySliceResult {
  readonly deliveryMean5?: number;
  readonly aStreak21?: number;
  readonly bStreak21?: number;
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
  // A passes when the latest five-session average is >=60%; B passes when
  // every one of those five sessions is >=60%. B is mathematically a subset
  // of A, while A_ONLY is also independently eligible.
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

// NSE DELIV_PER is reported to two decimal places. Allow at most 0.01 percentage
// points for floating-point/rounding differences when checking it against DELIV_QTY / TTL_TRD_QNTY.
const DELIVERY_PERCENT_ROUNDING_TOLERANCE = 0.01;

function hasValidDeliverySourceEvidence(row: DeliverySessionInput): boolean {
  const hasValidTradedVolume =
    row.volume === undefined ||
    (typeof row.volume === 'number' && Number.isFinite(row.volume) && row.volume > 0);
  const hasValidTradeCount =
    row.trades === undefined ||
    (typeof row.trades === 'number' && Number.isFinite(row.trades) && row.trades > 0);
  const hasConsistentDeliveryQuantity =
    row.delivQty === undefined ||
    (typeof row.delivQty === 'number' &&
      Number.isFinite(row.delivQty) &&
      row.delivQty >= 0 &&
      (row.volume === undefined ||
        (typeof row.volume === 'number' &&
          Number.isFinite(row.volume) &&
          row.volume > 0 &&
          row.delivQty <= row.volume)));

  if (!hasValidTradedVolume || !hasValidTradeCount || !hasConsistentDeliveryQuantity) {
    return false;
  }

  // When both raw quantities and a numeric percentage are supplied, the percentage
  // must agree with the source quantities. Optional omitted fields remain supported
  // for synthetic fixtures; production Bhavcopy rows supply these fields explicitly.
  if (
    typeof row.volume === 'number' &&
    typeof row.delivQty === 'number' &&
    isValidDelivPer(row.delivPer)
  ) {
    const derivedDeliveryPercent = (row.delivQty / row.volume) * 100;
    return (
      Number.isFinite(derivedDeliveryPercent) &&
      Math.abs(derivedDeliveryPercent - row.delivPer) <= DELIVERY_PERCENT_ROUNDING_TOLERANCE
    );
  }

  return true;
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
    const previous = byDate.get(row.date);
    if (!previous) {
      byDate.set(row.date, row);
      continue;
    }

    const duplicateEvidenceMatches =
      normalizeSeriesCode(previous.series) === normalizeSeriesCode(row.series) &&
      previous.delivPer === row.delivPer &&
      previous.volume === row.volume &&
      previous.trades === row.trades &&
      previous.delivQty === row.delivQty;
    if (!duplicateEvidenceMatches) {
      byDate.set(row.date, {
        date: row.date,
        series: CONFLICT_SERIES_TOKEN,
        delivPer: null,
      });
    }
  }
  return Array.from(byDate.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );
}

function evaluateDeliveryWindowRange(
  sessions: ReadonlyArray<DeliverySessionInput>,
  startIdx: number,
  endIdx: number,
  _isIpo: boolean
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

  const endpointRawSeries = sessions[endIdx]?.series;
  const endpointSeries =
    endpointRawSeries === undefined && sessions[endIdx]?.delivPer === null
      ? 'GAP'
      : normalizeSeriesCode(endpointRawSeries);

  if (
    endpointSeries === 'UNKNOWN' ||
    endpointSeries === CONFLICT_SERIES_TOKEN ||
    endpointSeries === 'GAP'
  ) {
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

  let valid30dCount = 0;
  let dailyGt60Count = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const row = sessions[i];
    if (!isValidSessionForDelivery(row)) continue;
    const value = row.delivPer as number;
    valid30dCount++;
    if (value >= 60.0) dailyGt60Count++;
  }

  // A and B are evaluated only on the latest five consecutive NSE trading sessions.
  // The 30-session window remains diagnostic context; older qualifying days cannot replace
  // a failing or missing session in the current five-session tail.
  if (isTradeToTradeSeries(endpointSeries)) {
    return {
      deliveryCategory: 'NONE',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count,
      valid30dCount,
      total30dSessions,
    };
  }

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

  const latestFive = sessions.slice(Math.max(startIdx, endIdx - 4), endIdx + 1);
  const hasFiveConsecutiveValidEqSessions =
    latestFive.length === 5 && latestFive.every(isValidSessionForDelivery);

  if (!hasFiveConsecutiveValidEqSessions) {
    return {
      deliveryCategory: 'WAIT_FOR_DATA',
      passA: false,
      passB: false,
      rolling5dGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      dailyGt60Count,
      valid30dCount,
      total30dSessions,
    };
  }

  const latestFiveValues = latestFive.map((row) => row.delivPer as number);
  const rolling5dGt60Count = latestFiveValues.filter((value) => value >= 60.0).length;
  const deliveryMean5 = latestFiveValues.reduce((sum, value) => sum + value, 0) / 5;
  const passA = deliveryMean5 >= 60 - 1e-12;
  const passB = rolling5dGt60Count === 5;
  const deliveryCategory: DeliveryCategory =
    passB ? 'A_AND_B' : passA ? 'A_ONLY' : 'NONE';

  return {
    deliveryCategory,
    deliveryMean5,
    passA,
    passB,
    // Number of >=60% days in the latest five consecutive trading sessions.
    rolling5dGt60Count,
    // The unbroken run of qualifying rolling windows is calculated by computeDynamicDeliveryStreak.
    maxConsecutiveRolling5dGt60: 0,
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
  marketSessionDates?: ReadonlyArray<string>,
  options?: { excludeCircuitLocked?: boolean }
): DeliverySessionInput[] {
  const targetNorm = normalizeSeriesCode(targetSeries);
  const validTarget = targetNorm !== 'UNKNOWN' && targetNorm !== CONFLICT_SERIES_TOKEN;
  const excludeCircuitLocked = Boolean(options?.excludeCircuitLocked);
  const byDate = new Map<string, DeliverySessionInput>();

  for (const row of fullHistory) {
    if (!row.date) continue;
    const rowNorm = normalizeSeriesCode(row.series);
    const isRowUnknownOrConflict =
      rowNorm === 'UNKNOWN' || rowNorm === CONFLICT_SERIES_TOKEN;
    const isTargetSeries = validTarget && !isRowUnknownOrConflict && rowNorm === targetNorm;
    const circuitBlocked = excludeCircuitLocked && isCircuitLockedDeliveryBar(row);
    const mapped: DeliverySessionInput = {
      date: row.date,
      series: isRowUnknownOrConflict ? rowNorm : row.series,
      delivPer:
        isTargetSeries &&
        !circuitBlocked &&
        hasValidDeliverySourceEvidence(row) &&
        isValidDelivPer(row.delivPer)
          ? row.delivPer
          : null,
      // Preserve validated source evidence so duplicate rows can be compared across
      // volume, trade count, and delivery quantity as well as the derived percentage.
      volume: row.volume,
      trades: row.trades,
      delivQty: row.delivQty,
      high: row.high,
      low: row.low,
    };
    const prev = byDate.get(row.date);
    if (!prev) {
      byDate.set(row.date, mapped);
    } else {
      const prevNorm = normalizeSeriesCode(prev.series);
      const prevWasUnknownOrConflict =
        prevNorm === 'UNKNOWN' || prevNorm === CONFLICT_SERIES_TOKEN;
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
      } else if (
        rowNorm !== prevNorm ||
        mapped.delivPer !== prev.delivPer ||
        mapped.volume !== prev.volume ||
        mapped.trades !== prev.trades ||
        mapped.delivQty !== prev.delivQty
      ) {
        // Duplicate same-date source evidence must agree on series, derived percentage,
        // volume, trade count, and delivery quantity. Never prefer the last row.
        byDate.set(row.date, {
          date: row.date,
          series: CONFLICT_SERIES_TOKEN,
          delivPer: null,
        });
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
    // Extend through the latest known market session, not merely the latest stock row.
    // Otherwise a missing current-day Bhavcopy row could let yesterday's five-session
    // delivery PASS be reused as if it were today's confirmed evidence.
    for (const sessionDt of marketSessionDates) {
      if (sessionDt && sessionDt > maxDate) maxDate = sessionDt;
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
 * Evaluates Delivery A and B on the latest five consecutive NSE trading sessions as of `asOfDate`.
 *
 * A: the average Delivery % across exactly the latest five valid EQ trading sessions is >=60%.
 * B: each of those same five consecutive sessions individually has Delivery >=60%.
 * Older observations in the 30-session diagnostic lookback can never substitute for a failed
 * or missing session in the latest-five tail. Unknown/conflicting series still fails closed.
 */
export function computeDeliveryCategoryAtSlice(
  seriesSlice: ReadonlyArray<DeliverySessionInput>,
  asOfDate: string,
  isIpo: boolean
): DeliverySliceResult {
  if (!isValidIsoCalendarDateFast(asOfDate)) {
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

  const timeline = normalizeTimeline(seriesSlice, asOfDate);
  const startIdx = Math.max(0, timeline.length - 30);
  const last = timeline.length - 1;
  const current = evaluateDeliveryWindowRange(timeline, startIdx, last, isIpo);
  if (current.deliveryMean5 == null) return current;

  // Count covered sessions, not windows. The first passing window covers five days.
  let aStreak21 = current.passA ? 5 : 0;
  let bStreak21 = 0;
  for (let i = last; i >= Math.max(0, last - 20); i--) {
    if (!isValidSessionForDelivery(timeline[i]) || (timeline[i].delivPer as number) < 60) break;
    bStreak21++;
  }
  while (aStreak21 > 0 && aStreak21 < 21 && last >= aStreak21) {
    const start = last - aStreak21;
    if (!evaluateDeliveryWindowRange(timeline, start, start + 4, isIpo).passA) break;
    aStreak21++;
  }
  return { ...current, aStreak21, bStreak21 };
}

/**
 * Computes the latest 5-trading-session delivery average strictly over the most recent
 * 5 contiguous valid EQ trading sessions, including for recent IPOs.
 * Returns `null` if fewer than five sessions exist or any session in the 5-session tail
 * lacks valid `delivPer`.
 */
export function computeAverageDelivery5D(
  seriesRows: ReadonlyArray<DeliverySessionInput>,
  _isIpo: boolean,
  asOfDate?: string
): number | null {
  const timeline = normalizeTimeline(seriesRows, asOfDate);
  // Delivery % is comparable for EQ accumulation only. BE/BZ are mandatory
  // T2T settlement series and SME/other series must never leak into this metric.
  const isValidTailRow = (d: DeliverySessionInput) =>
    normalizeSeriesCode(d.series) === 'EQ' &&
    isValidDelivPer(d.delivPer) &&
    hasValidDeliverySourceEvidence(d);
  if (timeline.length >= 5) {
    const tail5 = timeline.slice(-5);
    if (tail5.every(isValidTailRow)) {
      return tail5.reduce((acc, d) => acc + (d.delivPer as number), 0) / 5;
    }
    return null;
  }

  // A value labelled 5D average must always contain five valid EQ sessions.
  // IPO status never shortens the sample or turns a partial mean into a five-day metric.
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

  let totalQualifyingSessions = 0;
  let consecutiveStreak = 0;
  let firstStreakDate = '';
  let latestCategory: DeliveryCategory = 'NONE';
  const latestSeriesNorm = normalizeSeriesCode(timeline[timeline.length - 1]?.series);
  const qualifyingBySession = new Array<boolean>(timeline.length).fill(false);

  // Each point is evaluated against exactly its trailing five trading sessions.
  // The resulting A_AND_B evaluations must then form an unbroken five-window streak.
  for (let i = 0; i < timeline.length; i++) {
    const sliceDate = timeline[i].date;
    const isIpoAtDate =
      typeof isIpoOrResolver === 'function' ? isIpoOrResolver(sliceDate) : isIpoOrResolver;
    const startIdx = Math.max(0, i - 29);
    const res = evaluateDeliveryWindowRange(timeline, startIdx, i, isIpoAtDate);

    if (i === timeline.length - 1) latestCategory = res.deliveryCategory;
    if (res.deliveryCategory === 'A_AND_B') {
      qualifyingBySession[i] = true;
      totalQualifyingSessions++;
    }
  }

  // The current streak is the unbroken run ending on the latest session.
  for (let i = timeline.length - 1; i >= 0 && qualifyingBySession[i]; i--) {
    consecutiveStreak++;
    firstStreakDate = timeline[i].date;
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
    deliveryStatus = latestCategory === 'A_AND_B'
      ? consecutiveStreak >= 5
        ? `ACTIVE_STREAK_${consecutiveStreak}D`
        : consecutiveStreak > 1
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
  /** Production history supplies series; only EQ observations belong in the EQ delivery baseline. */
  readonly series?: string | null;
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

function isValidIsoCalendarDate(value: string): boolean {
  return isValidIsoCalendarDateFast(value);
}

function isInvalidNonNegativeNumber(val: unknown): boolean {
  return typeof val !== 'number' || !Number.isFinite(val) || val < 0;
}

function classifyDeliveryQuantityRow(row: DeliveryQuantityInput): ClassifiedDeliveryRow {
  if (row.series !== undefined) {
    const series = normalizeSeriesCode(row.series);
    if (series === CONFLICT_SERIES_TOKEN) return { kind: 'CORRUPT' };
    // T2T (BE/BZ), SME, and unknown series are not comparable with EQ delivery baselines.
    if (series !== 'EQ') return { kind: 'UNKNOWN' };
  }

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
  if (
    hasVol &&
    hasTrades &&
    ((row.volume as number) === 0 && (row.trades as number) > 0 ||
      (row.volume as number) > 0 && (row.trades as number) === 0)
  ) {
    return { kind: 'CORRUPT' };
  }
  // Production rows carry an explicit series. For EQ, missing total traded quantity
  // means DELIV_QTY cannot be cross-checked against TTL_TRD_QNTY, so it is not evidence.
  if (row.series !== undefined && !hasVol) {
    return { kind: 'UNKNOWN' };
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
  listingDateIso?: string,
  unavailableSessionDates: ReadonlyArray<string> = []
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

  if (!isValidIsoCalendarDate(asOfDate)) {
    return emptyResult('INSUFFICIENT_DATA', 'asOfDate must be a real YYYY-MM-DD calendar date.');
  }
  if (marketSessionDates.length === 0) {
    return emptyResult(
      'CORRUPT_DATA',
      'NSE market-session calendar contains an invalid or duplicate date.'
    );
  }
  const sessionSet = new Set<string>();
  let isAlreadySorted = true;
  let prevSession = '';
  for (let i = 0; i < marketSessionDates.length; i++) {
    const dt = marketSessionDates[i];
    if (!isValidIsoCalendarDate(dt) || sessionSet.has(dt)) {
      return emptyResult(
        'CORRUPT_DATA',
        'NSE market-session calendar contains an invalid or duplicate date.'
      );
    }
    if (prevSession && dt < prevSession) isAlreadySorted = false;
    prevSession = dt;
    sessionSet.add(dt);
  }
  if (isIpo && listingDateIso !== undefined &&
      (!isValidIsoCalendarDate(listingDateIso) || listingDateIso > asOfDate)) {
    return emptyResult(
      'INSUFFICIENT_DATA',
      'IPO listing date is invalid or later than the requested as-of date.'
    );
  }

  const sessions = isAlreadySorted
    ? marketSessionDates
    : [...marketSessionDates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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
  const unavailableSet = new Set<string>();
  for (const date of unavailableSessionDates) {
    if (!isValidIsoCalendarDate(date) || !sessionSet.has(date) || unavailableSet.has(date)) {
      return emptyResult(
        'CORRUPT_DATA',
        'Unavailable Bhavcopy session evidence contains an invalid, duplicate, or off-calendar date.'
      );
    }
    unavailableSet.add(date);
  }
  if (unavailableSet.has(asOfDate)) {
    return emptyResult(
      'CORRUPT_DATA',
      `Bhavcopy archive marks the as-of session ${asOfDate} as unavailable.`
    );
  }
  const byDate = new Map<string, ClassifiedDeliveryRow>();
  const rawByDate = new Map<string, DeliveryQuantityInput>();
  let earliestRowDate = '';
  for (const row of rows) {
    if (!isValidIsoCalendarDate(row.date)) {
      return emptyResult(
        'CORRUPT_DATA',
        'Delivery quantity source contains an invalid session date.'
      );
    }
    if (!sessionSet.has(row.date)) {
      return emptyResult(
        'CORRUPT_DATA',
        `Delivery quantity source date ${row.date} is not present in the NSE market-session calendar.`
      );
    }
    if (row.date > asOfDate) continue;
    if (!earliestRowDate || row.date < earliestRowDate) earliestRowDate = row.date;
    const previous = rawByDate.get(row.date);
    if (previous) {
      const exactDuplicate =
        previous.delivQty === row.delivQty &&
        previous.volume === row.volume &&
        previous.trades === row.trades &&
        normalizeSeriesCode(previous.series) === normalizeSeriesCode(row.series);
      if (!exactDuplicate) {
        byDate.set(row.date, { kind: 'CORRUPT' });
      }
      continue;
    }
    rawByDate.set(row.date, row);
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
  const unavailableInWindow = priorWindowDates.filter((date) => unavailableSet.has(date));
  if (unavailableInWindow.length > 0) {
    return emptyResult(
      'CORRUPT_DATA',
      `Bhavcopy archive is unavailable for baseline session(s): ${unavailableInWindow.join(', ')}.`,
      {
        latestDelivQty: latestQty,
        windowSessionCount: priorWindowDates.length,
        missingRowCount: unavailableInWindow.length,
        corruptCount: unavailableInWindow.length,
      }
    );
  }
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

  const minPresenceCount = Math.max(minRequiredCount, Math.ceil(windowSessionCount * 0.75));
  const presentRowCount = windowSessionCount - missingRowCount;
  if (
    activeValidCount < minRequiredCount ||
    presentRowCount < minPresenceCount ||
    baselineSamples.length < minRequiredCount
  ) {
    return emptyResult(
      'INSUFFICIENT_DATA',
      `Baseline coverage is insufficient: active traded observations=${activeValidCount} (requires >= ${minRequiredCount}); present sessions=${presentRowCount} (requires >= ${minPresenceCount} of ${windowSessionCount}; missing=${missingRowCount}, unknown=${unknownCount}, noTrade=${noTradeCount}).`,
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
  listingDateIso?: string,
  unavailableSessionDates: ReadonlyArray<string> = []
): number | null {
  return evaluateDeliveryQuantityRatio(
    rows,
    marketSessionDates,
    asOfDate,
    isIpo,
    lookback,
    listingDateIso,
    unavailableSessionDates
  ).ratio;
}

export {
  computeMarketSectorAlignment,
  evaluateAccumulationBreakoutStage,
  evaluateOverextensionGuard,
  evaluatePostMortemDiagnostics,
} from './accumulationClassifier.ts';
export type {
  AccumulationClassificationInput,
  AccumulationStageCategory,
  AccumulationStageEvaluation,
  MarketSectorAlignment,
  OverextensionGuardResult,
  PostMortemDiagnosticInput,
  QualitySetupTier,
} from './accumulationClassifier.ts';

const isValidSessionForDelivery = (row: DeliverySessionInput): boolean =>
    normalizeSeriesCode(row.series) === 'EQ' &&
    isValidDelivPer(row.delivPer) &&
    hasValidDeliverySourceEvidence(row);
