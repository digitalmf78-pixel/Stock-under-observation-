import type { DailyBhavRow } from '../src/types/trading.ts';
import type { AgentEventRecord } from './agentEventStore.ts';
import { nsePipeline } from './nsePipeline.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';

export type AgentPriceContextStatus =
  | 'READY'
  | 'PARTIAL'
  | 'AWAITING_PRICE_SESSION'
  | 'INSUFFICIENT_BASELINE'
  | 'PRE_ARCHIVE'
  | 'NO_VALID_EQ_BARS'
  | 'AMBIGUOUS_EQ_BARS'
  | 'INVALID_EVENT_TIME'
  | 'PRICE_SOURCE_UNAVAILABLE'
  | 'UNVERIFIED_PRICE_DISCONTINUITY';

export type AgentEventSessionAlignment =
  | 'SAME_DATE'
  | 'NEXT_AVAILABLE_SESSION'
  | 'AFTER_CLOSE_NEXT_SESSION';

export interface AgentEventPriceContext {
  schemaVersion: 1;
  eventId: string;
  symbol: string;
  sourceEventTimeUtc: string;
  priceSource: 'EXISTING_NSE_BHAVCOPY_EOD';
  asOfSessionDate: string | null;
  eventLocalDate: string | null;
  eventLocalTime: string | null;
  alignment: AgentEventSessionAlignment | null;
  eventSessionDate: string | null;
  baselineSessionDate: string | null;
  baselineClose: number | null;
  eventSessionClose: number | null;
  eventSessionReturnPct: number | null;
  returnAfter1SessionPct: number | null;
  returnAfter3SessionsPct: number | null;
  returnAfter5SessionsPct: number | null;
  maxFavorableExcursion5SessionsPct: number | null;
  maxAdverseExcursion5SessionsPct: number | null;
  observedSessionCount: number;
  lastObservedSessionDate: string | null;
  quarantinedAtDate: string | null;
  status: AgentPriceContextStatus;
  timingPrecision: 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED';
  windowBasis: 'AVAILABLE_VALID_EQ_BHAVCOPY_BARS';
  causalStatus: 'NOT_ESTABLISHED';
}

export interface AgentPriceHistorySource {
  getLatestSessionRefIso(): string;
  getHistoryForSymbol(symbol: string): DailyBhavRow[];
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = new Date(parsed).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_match, fraction: string) => `.${fraction.padEnd(3, '0')}Z`);
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

export function isAgentEventPriceContext(value: unknown): value is AgentEventPriceContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const nullableDate = (item: unknown) => item === null || validIsoDate(item);
  const nullableNumber = (item: unknown) => item === null || (typeof item === 'number' && Number.isFinite(item));
  return v.schemaVersion === 1 &&
    typeof v.eventId === 'string' && /^[a-f0-9]{64}$/.test(v.eventId) &&
    typeof v.symbol === 'string' && /^[A-Z0-9&.-]{1,30}$/.test(v.symbol) &&
    validIsoUtc(v.sourceEventTimeUtc) &&
    v.priceSource === 'EXISTING_NSE_BHAVCOPY_EOD' &&
    nullableDate(v.asOfSessionDate) &&
    nullableDate(v.eventLocalDate) &&
    (v.eventLocalTime === null || (typeof v.eventLocalTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.eventLocalTime))) &&
    (v.alignment === null || ['SAME_DATE', 'NEXT_AVAILABLE_SESSION', 'AFTER_CLOSE_NEXT_SESSION'].includes(String(v.alignment))) &&
    nullableDate(v.eventSessionDate) &&
    nullableDate(v.baselineSessionDate) &&
    nullableNumber(v.baselineClose) &&
    nullableNumber(v.eventSessionClose) &&
    nullableNumber(v.eventSessionReturnPct) &&
    nullableNumber(v.returnAfter1SessionPct) &&
    nullableNumber(v.returnAfter3SessionsPct) &&
    nullableNumber(v.returnAfter5SessionsPct) &&
    nullableNumber(v.maxFavorableExcursion5SessionsPct) &&
    nullableNumber(v.maxAdverseExcursion5SessionsPct) &&
    Number.isInteger(v.observedSessionCount) && Number(v.observedSessionCount) >= 0 && Number(v.observedSessionCount) <= 5 &&
    nullableDate(v.lastObservedSessionDate) &&
    nullableDate(v.quarantinedAtDate) &&
    ['READY', 'PARTIAL', 'AWAITING_PRICE_SESSION', 'INSUFFICIENT_BASELINE', 'PRE_ARCHIVE', 'NO_VALID_EQ_BARS', 'AMBIGUOUS_EQ_BARS', 'INVALID_EVENT_TIME', 'PRICE_SOURCE_UNAVAILABLE', 'UNVERIFIED_PRICE_DISCONTINUITY'].includes(String(v.status)) &&
    v.timingPrecision === 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED' &&
    v.windowBasis === 'AVAILABLE_VALID_EQ_BHAVCOPY_BARS' &&
    v.causalStatus === 'NOT_ESTABLISHED';
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function isUsableEqBar(bar: DailyBhavRow, symbol: string, asOfDate: string): boolean {
  return Boolean(
    bar &&
    bar.symbol?.trim().toUpperCase() === symbol &&
    bar.series?.trim().toUpperCase() === 'EQ' &&
    validIsoDate(bar.date) &&
    bar.date <= asOfDate &&
    finitePositive(bar.open) &&
    finitePositive(bar.high) &&
    finitePositive(bar.low) &&
    finitePositive(bar.close) &&
    bar.high! >= bar.low! &&
    bar.close! >= bar.low! &&
    bar.close! <= bar.high! &&
    finitePositive(bar.volume) &&
    (bar.trades === null || (typeof bar.trades === 'number' && Number.isFinite(bar.trades) && bar.trades > 0))
  );
}

function pctFrom(base: number, value: number): number {
  return round2(((value - base) / base) * 100);
}

/**
 * Builds an observed EOD price-reaction window around a source event.
 * This is temporal association only: daily bars cannot establish intraday ordering or causation.
 * A horizon counts available, validated EQ Bhavcopy bars, not calendar days.
 */
export function buildAgentEventPriceContext(
  event: Pick<AgentEventRecord, 'eventId' | 'eventTimeUtc'>,
  symbolInput: string,
  history: ReadonlyArray<DailyBhavRow>,
  asOfSessionDate: string
): AgentEventPriceContext {
  const symbol = symbolInput.trim().toUpperCase();
  const base: AgentEventPriceContext = {
    schemaVersion: 1,
    eventId: event.eventId,
    symbol,
    sourceEventTimeUtc: event.eventTimeUtc,
    priceSource: 'EXISTING_NSE_BHAVCOPY_EOD',
    asOfSessionDate: null,
    eventLocalDate: null,
    eventLocalTime: null,
    alignment: null,
    eventSessionDate: null,
    baselineSessionDate: null,
    baselineClose: null,
    eventSessionClose: null,
    eventSessionReturnPct: null,
    returnAfter1SessionPct: null,
    returnAfter3SessionsPct: null,
    returnAfter5SessionsPct: null,
    maxFavorableExcursion5SessionsPct: null,
    maxAdverseExcursion5SessionsPct: null,
    observedSessionCount: 0,
    lastObservedSessionDate: null,
    quarantinedAtDate: null,
    status: 'INVALID_EVENT_TIME',
    timingPrecision: 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED',
    windowBasis: 'AVAILABLE_VALID_EQ_BHAVCOPY_BARS',
    causalStatus: 'NOT_ESTABLISHED',
  };

  if (!symbol || !validIsoUtc(event.eventTimeUtc)) {
    return { ...base, asOfSessionDate: validIsoDate(asOfSessionDate) ? asOfSessionDate : null };
  }
  if (!validIsoDate(asOfSessionDate)) return { ...base, status: 'PRICE_SOURCE_UNAVAILABLE' };
  const pointInTimeBase = { ...base, asOfSessionDate };

  const eventMs = Date.parse(event.eventTimeUtc);
  const local = new Date(eventMs + 330 * 60_000);
  const eventLocalDate = local.toISOString().slice(0, 10);
  const localMinutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const eventLocalTime = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
  const afterClose = localMinutes >= 15 * 60 + 30;

  const candidateBars = history.filter((bar) =>
    bar && bar.symbol?.trim().toUpperCase() === symbol &&
    bar.series?.trim().toUpperCase() === 'EQ' &&
    validIsoDate(bar.date) && bar.date <= asOfSessionDate
  );
  const seenDates = new Set<string>();
  for (const bar of candidateBars) {
    if (seenDates.has(bar.date)) {
      return { ...pointInTimeBase, eventLocalDate, eventLocalTime, status: 'AMBIGUOUS_EQ_BARS' };
    }
    seenDates.add(bar.date);
  }
  const validBars = candidateBars.filter((bar) => isUsableEqBar(bar, symbol, asOfSessionDate));
  const byDate = new Map<string, DailyBhavRow>();
  for (const bar of validBars) {
    if (byDate.has(bar.date)) {
      return {
        ...pointInTimeBase,
        eventLocalDate,
        eventLocalTime,
        status: 'AMBIGUOUS_EQ_BARS',
      };
    }
    byDate.set(bar.date, bar);
  }
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (bars.length === 0) {
    return { ...pointInTimeBase, eventLocalDate, eventLocalTime, status: 'NO_VALID_EQ_BARS' };
  }

  if (eventLocalDate < bars[0]!.date) {
    return {
      ...pointInTimeBase,
      eventLocalDate,
      eventLocalTime,
      alignment: null,
      eventSessionDate: null,
      baselineSessionDate: null,
      baselineClose: null,
      eventSessionClose: null,
      eventSessionReturnPct: null,
      returnAfter1SessionPct: null,
      returnAfter3SessionsPct: null,
      returnAfter5SessionsPct: null,
      maxFavorableExcursion5SessionsPct: null,
      maxAdverseExcursion5SessionsPct: null,
      observedSessionCount: 0,
      lastObservedSessionDate: null,
      status: 'PRE_ARCHIVE',
    };
  }

  const eventIndex = bars.findIndex((bar) => afterClose ? bar.date > eventLocalDate : bar.date >= eventLocalDate);
  if (eventIndex < 0) {
    return { ...pointInTimeBase, eventLocalDate, eventLocalTime, status: 'AWAITING_PRICE_SESSION' };
  }

  const eventBar = bars[eventIndex];
  const baseline = bars[eventIndex - 1];
  const alignment: AgentEventSessionAlignment = afterClose
    ? 'AFTER_CLOSE_NEXT_SESSION'
    : eventBar.date === eventLocalDate
      ? 'SAME_DATE'
      : 'NEXT_AVAILABLE_SESSION';

  if (!baseline || !finitePositive(baseline.close)) {
    return {
      ...pointInTimeBase,
      eventLocalDate,
      eventLocalTime,
      alignment,
      eventSessionDate: eventBar.date,
      lastObservedSessionDate: eventBar.date,
      observedSessionCount: 1,
      status: 'INSUFFICIENT_BASELINE',
    };
  }

  const postWindow = bars.slice(eventIndex + 1, eventIndex + 6);
  const seamWindow = bars.slice(Math.max(0, eventIndex - 1), eventIndex + 6);
  const discontinuity = detectUnadjustedDiscontinuityQuarantine(seamWindow, asOfSessionDate);
  if (discontinuity) {
    return {
      ...pointInTimeBase,
      eventLocalDate,
      eventLocalTime,
      alignment,
      eventSessionDate: eventBar.date,
      baselineSessionDate: baseline.date,
      baselineClose: baseline.close,
      observedSessionCount: postWindow.length,
      lastObservedSessionDate: postWindow[postWindow.length - 1]?.date ?? eventBar.date,
      quarantinedAtDate: discontinuity.discontinuityDate,
      status: 'UNVERIFIED_PRICE_DISCONTINUITY',
    };
  }
  const baselineClose = baseline.close;
  const eventSessionClose = eventBar.close!;
  const closeReturn = (postIndex: number): number | null => {
    const bar = postWindow[postIndex];
    return bar && finitePositive(bar.close) ? pctFrom(baselineClose, bar.close) : null;
  };

  const completeFive = postWindow.length === 5;
  const excursionBars = [eventBar, ...postWindow];
  const highs = completeFive ? excursionBars.map((bar) => bar.high!).filter(finitePositive) : [];
  const lows = completeFive ? excursionBars.map((bar) => bar.low!).filter(finitePositive) : [];

  return {
    ...pointInTimeBase,
    eventLocalDate,
    eventLocalTime,
    alignment,
    eventSessionDate: eventBar.date,
    baselineSessionDate: baseline.date,
    baselineClose,
    eventSessionClose,
    eventSessionReturnPct: pctFrom(baselineClose, eventSessionClose),
    returnAfter1SessionPct: closeReturn(0),
    returnAfter3SessionsPct: closeReturn(2),
    returnAfter5SessionsPct: closeReturn(4),
    maxFavorableExcursion5SessionsPct: highs.length === excursionBars.length ? pctFrom(baselineClose, Math.max(...highs)) : null,
    maxAdverseExcursion5SessionsPct: lows.length === excursionBars.length ? pctFrom(baselineClose, Math.min(...lows)) : null,
    observedSessionCount: postWindow.length,
    lastObservedSessionDate: postWindow[postWindow.length - 1]?.date ?? eventBar.date,
    status: completeFive ? 'READY' : 'PARTIAL',
  };
}

export function createAgentPriceContextProvider(
  source: AgentPriceHistorySource = nsePipeline
) {
  return {
    evaluateEventSymbol(
      event: Pick<AgentEventRecord, 'eventId' | 'eventTimeUtc'>,
      symbol: string
    ): AgentEventPriceContext {
      const latestSessionDate = source.getLatestSessionRefIso();
      if (!validIsoDate(latestSessionDate)) {
        return buildAgentEventPriceContext(event, symbol, [], '');
      }
      return buildAgentEventPriceContext(
        event,
        symbol,
        source.getHistoryForSymbol(symbol),
        latestSessionDate
      );
    },
  };
}

export const agentPriceContextProvider = createAgentPriceContextProvider();
