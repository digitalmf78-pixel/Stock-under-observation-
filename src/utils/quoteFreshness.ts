export type QuoteBadgeLabel = 'STALE DATA' | 'CLOSED' | null;

export type MarketSessionStatus =
  | 'ACTIVE'
  | 'PRE_MARKET'
  | 'POST_CLOSE'
  | 'WEEKEND'
  | 'HOLIDAY'
  | 'CLOSED';

export interface NseCalendarInput {
  readonly holidays?: Iterable<string>;
  readonly specialSessions?: Iterable<string>;
}

export interface QuoteFreshnessInput {
  readonly lastUpdated?: string | number | null;
  readonly marketTimeUnixSec?: number | null;
  readonly marketTimeIst?: string | null;
  readonly marketDateIst?: string | null;
  readonly timestamp?: string | null;
  readonly marketState?: string | null;
  readonly now?: Date;
  readonly isHoliday?: boolean;
  readonly isTradingDay?: boolean;
  readonly maxQuoteAgeMinutes?: number;
  readonly holidays?: Iterable<string>;
  readonly specialSessions?: Iterable<string>;
}

export interface QuoteFreshnessResult {
  readonly isLive: boolean;
  readonly isStale: boolean;
  readonly isPreviousTradingDay: boolean;
  readonly isSameTradingDay: boolean;
  readonly isMarketClosed: boolean;
  readonly isHoliday: boolean;
  readonly isWeekend: boolean;
  readonly quoteDateIst: string | null;
  readonly systemDateIst: string;
  readonly quoteTimestampIso: string | null;
  readonly quoteAgeMinutes: number | null;
  readonly marketSessionStatus: MarketSessionStatus;
  readonly badgeLabel: QuoteBadgeLabel;
  readonly headerLabel: string;
  readonly reason: string | null;
}

export interface ParsedQuoteTimestamp {
  readonly timestampMs: number | null;
  readonly quoteDateIst: string | null;
  readonly quoteMinutesIst: number | null;
  readonly hasTimeComponent: boolean;
}

export const DEFAULT_MAX_QUOTE_AGE_MINUTES = 15;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const NSE_OPEN_MINUTES_IST = 9 * 60 + 15; // 09:15 IST
const NSE_CLOSE_MINUTES_IST = 15 * 60 + 30; // 15:30 IST
const NSE_EOD_CLOSE_WINDOW_START_IST = 15 * 60; // 15:00 IST (allows 15:00-15:30+ closing ticks)

// Synced with data/inputs/nse_trading_calendar.json (Capital Market - Equities)
export const NSE_TRADING_CALENDAR_HOLIDAYS: readonly string[] = [
  // 2025
  '2025-02-26',
  '2025-03-14',
  '2025-03-31',
  '2025-04-10',
  '2025-04-14',
  '2025-04-18',
  '2025-05-01',
  '2025-08-15',
  '2025-08-27',
  '2025-10-02',
  '2025-10-21',
  '2025-10-22',
  '2025-11-05',
  '2025-12-25',
  // 2026
  '2026-01-15',
  '2026-01-26',
  '2026-03-03',
  '2026-03-26',
  '2026-03-31',
  '2026-04-03',
  '2026-04-14',
  '2026-05-01',
  '2026-05-28',
  '2026-06-26',
  '2026-09-14',
  '2026-10-02',
  '2026-10-20',
  '2026-11-08',
  '2026-11-10',
  '2026-11-24',
  '2026-12-25',
];

export const NSE_SPECIAL_SESSIONS: readonly string[] = [
  '2025-10-21',
  '2026-11-08',
];

const DEFAULT_HOLIDAY_SET = new Set<string>(NSE_TRADING_CALENDAR_HOLIDAYS);
const DEFAULT_SPECIAL_SESSION_SET = new Set<string>(NSE_SPECIAL_SESSIONS);

const MONTH_MAP: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

export function toIstCalendarDate(date: Date = new Date()): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function getIstMinutesOfDay(date: Date): number {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

function getIstDayOfWeek(date: Date): number {
  return new Date(date.getTime() + IST_OFFSET_MS).getUTCDay();
}

function resolveCalendarSets(calendar?: NseCalendarInput): {
  holidays: Set<string>;
  specialSessions: Set<string>;
} {
  return {
    holidays: calendar?.holidays ? new Set(calendar.holidays) : DEFAULT_HOLIDAY_SET,
    specialSessions: calendar?.specialSessions
      ? new Set(calendar.specialSessions)
      : DEFAULT_SPECIAL_SESSION_SET,
  };
}

export function isNseHolidayDate(isoDate: string, calendar?: NseCalendarInput): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const { holidays, specialSessions } = resolveCalendarSets(calendar);
  if (specialSessions.has(isoDate)) return false;
  return holidays.has(isoDate);
}

export function isNseTradingSessionDate(isoDate: string, calendar?: NseCalendarInput): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const { holidays, specialSessions } = resolveCalendarSets(calendar);
  if (specialSessions.has(isoDate)) return true;
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return false;
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  if (holidays.has(isoDate)) return false;
  return true;
}

export function getLastNseTradingSessionDate(
  isoDate: string,
  calendar?: NseCalendarInput
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const baseMs = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(baseMs)) return isoDate;
  for (let offset = 1; offset <= 20; offset++) {
    const candidate = new Date(baseMs - offset * 86_400_000).toISOString().slice(0, 10);
    if (isNseTradingSessionDate(candidate, calendar)) {
      return candidate;
    }
  }
  return isoDate;
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidHms(hour: number, minute: number, second: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

function parseIstDateTimeComponents(
  yearStr: string,
  monthStr: string,
  dayStr: string,
  hourStr?: string,
  minStr?: string,
  secStr?: string
): ParsedQuoteTimestamp | null {
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (!isValidYmd(year, month, day)) return null;

  const isoDate = `${yearStr.padStart(4, '0')}-${monthStr.padStart(2, '0')}-${dayStr.padStart(2, '0')}`;
  if (hourStr === undefined || minStr === undefined) {
    return {
      timestampMs: null,
      quoteDateIst: isoDate,
      quoteMinutesIst: null,
      hasTimeComponent: false,
    };
  }

  const hour = Number(hourStr);
  const minute = Number(minStr);
  const second = secStr !== undefined ? Number(secStr) : 0;
  if (!isValidHms(hour, minute, second)) return null;

  const isoWithOffset = `${isoDate}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+05:30`;
  const ms = Date.parse(isoWithOffset);
  if (!Number.isFinite(ms)) return null;

  return {
    timestampMs: ms,
    quoteDateIst: isoDate,
    quoteMinutesIst: hour * 60 + minute,
    hasTimeComponent: true,
  };
}

function parseQuoteTimestampString(rawInput: string): ParsedQuoteTimestamp | null {
  const raw = rawInput.trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (
    upper === '-' ||
    upper === '--' ||
    upper === 'N/A' ||
    upper === 'NA' ||
    upper === 'NULL' ||
    upper === 'UNDEFINED' ||
    upper === 'NAN'
  ) {
    return null;
  }

  // 1. Bare ISO date: YYYY-MM-DD
  const bareDateMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (bareDateMatch) {
    return parseIstDateTimeComponents(bareDateMatch[1], bareDateMatch[2], bareDateMatch[3]);
  }

  // 2. ISO date + time without timezone (or explicit IST suffix): YYYY-MM-DD[T ]HH:mm(:ss)?( IST)?
  const istLocalMatch = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*IST)?$/i
  );
  if (istLocalMatch) {
    return parseIstDateTimeComponents(
      istLocalMatch[1],
      istLocalMatch[2],
      istLocalMatch[3],
      istLocalMatch[4],
      istLocalMatch[5],
      istLocalMatch[6]
    );
  }

  // 3. NSE DD-MMM-YYYY( HH:mm(:ss)?)?( IST)? (e.g., "24-Nov-2026 15:30:00")
  const nseMatch = raw.match(
    /^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*IST)?$/i
  );
  if (nseMatch) {
    const month = MONTH_MAP[nseMatch[2].toUpperCase()];
    if (!month) return null;
    return parseIstDateTimeComponents(
      nseMatch[3],
      month,
      nseMatch[1].padStart(2, '0'),
      nseMatch[4],
      nseMatch[5],
      nseMatch[6]
    );
  }

  // 4. DD/MM/YYYY or DD-MM-YYYY (with optional HH:mm(:ss)? IST)
  const dmyNumMatch = raw.match(
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*IST)?$/i
  );
  if (dmyNumMatch) {
    return parseIstDateTimeComponents(
      dmyNumMatch[3],
      dmyNumMatch[2].padStart(2, '0'),
      dmyNumMatch[1].padStart(2, '0'),
      dmyNumMatch[4],
      dmyNumMatch[5],
      dmyNumMatch[6]
    );
  }

  // 5. Explicit timezone / ISO-8601 / RFC-2822 timestamp
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(raw);
  const hasYear = /\b(19\d{2}|20\d{2}|2100)\b/.test(raw);
  if (hasExplicitTz || hasYear) {
    const parsedMs = Date.parse(raw);
    if (Number.isFinite(parsedMs)) {
      const dt = new Date(parsedMs);
      return {
        timestampMs: parsedMs,
        quoteDateIst: toIstCalendarDate(dt),
        quoteMinutesIst: getIstMinutesOfDay(dt),
        hasTimeComponent: true,
      };
    }
  }

  return null;
}

export function extractQuoteTimestamp(input: {
  readonly lastUpdated?: string | number | null;
  readonly marketTimeUnixSec?: number | null;
  readonly marketTimeIst?: string | null;
  readonly marketDateIst?: string | null;
  readonly timestamp?: string | null;
}): ParsedQuoteTimestamp {
  if (
    typeof input.marketTimeUnixSec === 'number' &&
    Number.isFinite(input.marketTimeUnixSec) &&
    input.marketTimeUnixSec > 0
  ) {
    const ms = input.marketTimeUnixSec * 1000;
    const dt = new Date(ms);
    return {
      timestampMs: ms,
      quoteDateIst: toIstCalendarDate(dt),
      quoteMinutesIst: getIstMinutesOfDay(dt),
      hasTimeComponent: true,
    };
  }

  if (
    typeof input.lastUpdated === 'number' &&
    Number.isFinite(input.lastUpdated) &&
    input.lastUpdated > 0
  ) {
    const ms = input.lastUpdated >= 1e12 ? input.lastUpdated : input.lastUpdated * 1000;
    const dt = new Date(ms);
    return {
      timestampMs: ms,
      quoteDateIst: toIstCalendarDate(dt),
      quoteMinutesIst: getIstMinutesOfDay(dt),
      hasTimeComponent: true,
    };
  }

  if (typeof input.lastUpdated === 'string' && input.lastUpdated.trim().length > 0) {
    const parsed = parseQuoteTimestampString(input.lastUpdated);
    if (parsed) return parsed;
  }

  if (typeof input.marketTimeIst === 'string' && input.marketTimeIst.trim().length > 0) {
    const parsed = parseQuoteTimestampString(input.marketTimeIst);
    if (parsed) return parsed;
  }

  if (typeof input.timestamp === 'string' && input.timestamp.trim().length > 0) {
    const parsed = parseQuoteTimestampString(input.timestamp);
    if (parsed) return parsed;
  }

  if (
    typeof input.marketDateIst === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.marketDateIst.trim())
  ) {
    const parts = input.marketDateIst.trim().split('-');
    const parsed = parseIstDateTimeComponents(parts[0], parts[1], parts[2]);
    if (parsed) return parsed;
  }

  return {
    timestampMs: null,
    quoteDateIst: null,
    quoteMinutesIst: null,
    hasTimeComponent: false,
  };
}

export function extractQuoteDateIst(input: {
  readonly lastUpdated?: string | number | null;
  readonly marketTimeUnixSec?: number | null;
  readonly marketTimeIst?: string | null;
  readonly marketDateIst?: string | null;
  readonly timestamp?: string | null;
}): string | null {
  return extractQuoteTimestamp(input).quoteDateIst;
}

export function evaluateQuoteFreshness(
  input: QuoteFreshnessInput
): QuoteFreshnessResult {
  const now = input.now ?? new Date();
  const systemDateIst = toIstCalendarDate(now);
  const nowMinutesIst = getIstMinutesOfDay(now);
  const dow = getIstDayOfWeek(now);
  const calendar: NseCalendarInput = {
    holidays: input.holidays,
    specialSessions: input.specialSessions,
  };
  const { holidays, specialSessions } = resolveCalendarSets(calendar);

  const normalizedState = (input.marketState || '').trim().toUpperCase();
  const isSpecialSession =
    specialSessions.has(systemDateIst) &&
    input.isHoliday !== true &&
    input.isTradingDay !== false;
  const isWeekendRaw = dow === 0 || dow === 6;

  const isHoliday =
    input.isHoliday === true ||
    (!isSpecialSession && !isWeekendRaw && holidays.has(systemDateIst));
  const isWeekend =
    input.isHoliday === true
      ? false
      : (isWeekendRaw && !isSpecialSession) || (input.isTradingDay === false && !isHoliday);
  const isTradingSessionDay =
    input.isTradingDay === false
      ? false
      : input.isHoliday === true
        ? false
        : input.isTradingDay === true
          ? true
          : isSpecialSession || (!isWeekendRaw && !isHoliday);

  const explicitClosedState =
    normalizedState === 'CLOSED' ||
    normalizedState === 'POST' ||
    normalizedState === 'POSTPOST' ||
    normalizedState === 'PREPRE';
  const explicitPreState = normalizedState === 'PRE';

  const isBeforeOpen = isTradingSessionDay && nowMinutesIst < NSE_OPEN_MINUTES_IST;
  const isAfterClose = isTradingSessionDay && nowMinutesIst > NSE_CLOSE_MINUTES_IST;

  const marketSessionStatus: MarketSessionStatus = isHoliday
    ? 'HOLIDAY'
    : isWeekend
      ? 'WEEKEND'
      : isBeforeOpen || explicitPreState
        ? 'PRE_MARKET'
        : isAfterClose
          ? 'POST_CLOSE'
          : explicitClosedState
            ? 'CLOSED'
            : 'ACTIVE';

  const isMarketClosed = marketSessionStatus !== 'ACTIVE';

  const parsedQuote = extractQuoteTimestamp(input);
  const quoteDateIst = parsedQuote.quoteDateIst;
  const quoteTimestampIso =
    parsedQuote.timestampMs !== null ? new Date(parsedQuote.timestampMs).toISOString() : null;
  const rawAgeMs =
    parsedQuote.timestampMs !== null ? now.getTime() - parsedQuote.timestampMs : null;
  const quoteAgeMinutes =
    rawAgeMs !== null ? Number((rawAgeMs / 60_000).toFixed(2)) : null;

  if (quoteDateIst === null) {
    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: false,
      isSameTradingDay: false,
      isMarketClosed,
      isHoliday,
      isWeekend,
      quoteDateIst: null,
      systemDateIst,
      quoteTimestampIso: null,
      quoteAgeMinutes: null,
      marketSessionStatus,
      badgeLabel: 'STALE DATA',
      headerLabel: isMarketClosed
        ? 'Closed / Unverified Quote (vs EOD)'
        : 'Reference Quote (vs EOD)',
      reason: 'Missing or invalid quote timestamp from quote API.',
    };
  }

  const isPreviousTradingDay = quoteDateIst < systemDateIst;
  const isSameTradingDay = isTradingSessionDay && quoteDateIst === systemDateIst;

  // Reject future-dated quotes beyond clock skew
  if (quoteDateIst > systemDateIst || (rawAgeMs !== null && rawAgeMs < -MAX_FUTURE_CLOCK_SKEW_MS)) {
    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: false,
      isSameTradingDay: false,
      isMarketClosed,
      isHoliday,
      isWeekend,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso,
      quoteAgeMinutes,
      marketSessionStatus,
      badgeLabel: 'STALE DATA',
      headerLabel: 'Unverified Future Quote (vs EOD)',
      reason: `Quote timestamp (${quoteTimestampIso ?? quoteDateIst}) is ahead of system time.`,
    };
  }

  // Case 1: Weekend or NSE Holiday -> compare against latest completed NSE trading session
  if (!isTradingSessionDay) {
    const lastTradingDay = getLastNseTradingSessionDate(systemDateIst, calendar);
    const isLatestClosedSession =
      quoteDateIst === lastTradingDay || quoteDateIst === systemDateIst;

    if (isLatestClosedSession) {
      return {
        isLive: false,
        isStale: false,
        isPreviousTradingDay,
        isSameTradingDay: false,
        isMarketClosed: true,
        isHoliday,
        isWeekend,
        quoteDateIst,
        systemDateIst,
        quoteTimestampIso,
        quoteAgeMinutes,
        marketSessionStatus,
        badgeLabel: 'CLOSED',
        headerLabel: isHoliday
          ? 'Closed NSE Holiday / EOD Reference'
          : 'Closed Weekend / EOD Reference',
        reason: isHoliday
          ? `Market is closed for NSE Holiday (${systemDateIst}); showing ${quoteDateIst} EOD reference.`
          : `Market is closed for weekend (${systemDateIst}); showing ${quoteDateIst} EOD reference.`,
      };
    }

    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: true,
      isSameTradingDay: false,
      isMarketClosed: true,
      isHoliday,
      isWeekend,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso,
      quoteAgeMinutes,
      marketSessionStatus,
      badgeLabel: 'STALE DATA',
      headerLabel: 'Stale Quote (vs EOD)',
      reason: `Quote from ${quoteDateIst} is older than last NSE trading session (${lastTradingDay}).`,
    };
  }

  // Case 2: Trading day, market currently closed (pre-open, post-close, or explicit CLOSED/POST state)
  if (isMarketClosed) {
    if (marketSessionStatus === 'PRE_MARKET') {
      const lastTradingDay = getLastNseTradingSessionDate(systemDateIst, calendar);
      const isValidRef = quoteDateIst === systemDateIst || quoteDateIst === lastTradingDay;
      return {
        isLive: false,
        isStale: !isValidRef,
        isPreviousTradingDay,
        isSameTradingDay,
        isMarketClosed: true,
        isHoliday: false,
        isWeekend: false,
        quoteDateIst,
        systemDateIst,
        quoteTimestampIso,
        quoteAgeMinutes,
        marketSessionStatus,
        badgeLabel: isValidRef ? 'CLOSED' : 'STALE DATA',
        headerLabel: isValidRef
          ? 'Closed / Pre-Market Reference (vs EOD)'
          : 'Previous Session Price (vs EOD)',
        reason: isValidRef
          ? `Pre-market closed (${systemDateIst}); showing ${quoteDateIst} reference.`
          : `Quote from ${quoteDateIst} is older than last NSE trading session (${lastTradingDay}).`,
      };
    }

    // Post-close or explicit CLOSED/POST state on a trading day
    if (quoteDateIst === systemDateIst) {
      const frozeBeforeClose =
        isAfterClose &&
        parsedQuote.quoteMinutesIst !== null &&
        parsedQuote.quoteMinutesIst < NSE_EOD_CLOSE_WINDOW_START_IST;

      if (frozeBeforeClose) {
        return {
          isLive: false,
          isStale: true,
          isPreviousTradingDay: false,
          isSameTradingDay: true,
          isMarketClosed: true,
          isHoliday: false,
          isWeekend: false,
          quoteDateIst,
          systemDateIst,
          quoteTimestampIso,
          quoteAgeMinutes,
          marketSessionStatus,
          badgeLabel: 'STALE DATA',
          headerLabel: 'Stale Intraday Quote (vs EOD)',
          reason: `Quote timestamp stalled before 15:00 IST on ${quoteDateIst} (market closed at 15:30 IST).`,
        };
      }

      return {
        isLive: false,
        isStale: false,
        isPreviousTradingDay: false,
        isSameTradingDay: true,
        isMarketClosed: true,
        isHoliday: false,
        isWeekend: false,
        quoteDateIst,
        systemDateIst,
        quoteTimestampIso,
        quoteAgeMinutes,
        marketSessionStatus,
        badgeLabel: 'CLOSED',
        headerLabel: 'Closed Session Price (vs EOD)',
        reason: `Market closed (${normalizedState || 'POST_CLOSE'}) for ${quoteDateIst}.`,
      };
    }

    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: true,
      isSameTradingDay: false,
      isMarketClosed: true,
      isHoliday: false,
      isWeekend: false,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso,
      quoteAgeMinutes,
      marketSessionStatus,
      badgeLabel: 'STALE DATA',
      headerLabel: 'Previous Session Price (vs EOD)',
      reason: `Quote lastUpdated is from ${quoteDateIst} (previous session before ${systemDateIst} IST).`,
    };
  }

  // Case 3: Active NSE trading session (09:15 - 15:30 IST on trading day)
  if (isPreviousTradingDay) {
    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: true,
      isSameTradingDay: false,
      isMarketClosed: false,
      isHoliday: false,
      isWeekend: false,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso,
      quoteAgeMinutes,
      marketSessionStatus: 'ACTIVE',
      badgeLabel: 'STALE DATA',
      headerLabel: 'Previous Session Price (vs EOD)',
      reason: `Quote lastUpdated is from ${quoteDateIst} (previous session before ${systemDateIst} IST).`,
    };
  }

  if (!parsedQuote.hasTimeComponent || rawAgeMs === null) {
    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: false,
      isSameTradingDay: true,
      isMarketClosed: false,
      isHoliday: false,
      isWeekend: false,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso: null,
      quoteAgeMinutes: null,
      marketSessionStatus: 'ACTIVE',
      badgeLabel: 'STALE DATA',
      headerLabel: 'Reference Quote (Missing Time)',
      reason: `Quote for ${quoteDateIst} lacks an intraday timestamp during active market hours.`,
    };
  }

  const maxQuoteAgeMinutes =
    typeof input.maxQuoteAgeMinutes === 'number' &&
    Number.isFinite(input.maxQuoteAgeMinutes) &&
    input.maxQuoteAgeMinutes > 0
      ? input.maxQuoteAgeMinutes
      : DEFAULT_MAX_QUOTE_AGE_MINUTES;
  const maxAgeMs = maxQuoteAgeMinutes * 60 * 1000;

  if (rawAgeMs > maxAgeMs) {
    const ageMinsRounded = Math.round(rawAgeMs / 60_000);
    return {
      isLive: false,
      isStale: true,
      isPreviousTradingDay: false,
      isSameTradingDay: true,
      isMarketClosed: false,
      isHoliday: false,
      isWeekend: false,
      quoteDateIst,
      systemDateIst,
      quoteTimestampIso,
      quoteAgeMinutes,
      marketSessionStatus: 'ACTIVE',
      badgeLabel: 'STALE DATA',
      headerLabel: 'Stale Same-Day Quote (vs EOD)',
      reason: `Same-day quote is ${ageMinsRounded}m old (exceeds ${maxQuoteAgeMinutes}m max age for LIVE).`,
    };
  }

  return {
    isLive: true,
    isStale: false,
    isPreviousTradingDay: false,
    isSameTradingDay: true,
    isMarketClosed: false,
    isHoliday: false,
    isWeekend: false,
    quoteDateIst,
    systemDateIst,
    quoteTimestampIso,
    quoteAgeMinutes,
    marketSessionStatus: 'ACTIVE',
    badgeLabel: null,
    headerLabel: 'Current Live Price (vs EOD)',
    reason: null,
  };
}
