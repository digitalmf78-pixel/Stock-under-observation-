import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import {
  fetchBseMarketAnnouncements,
  fetchNseMarketAnnouncements,
  parseFlexibleDate,
} from './services/marketAnnouncementFeed.ts';
import { loadBseScripMap, loadCatalystCache, reconcileUpcomingResultDate } from './catalystFetcher.ts';
import { parseOfficialCalendarDateIso } from './fundamentalVault.ts';
import { toIstDateIso } from './liveFetcher.ts';
import { buildSafeBseAttachmentUrl, safeOfficialExchangeUrl } from '../src/utils/safeExternalUrl.ts';
import type { FundamentalProfile, ScreenerRow } from '../src/types/trading.ts';
import type {
  OfficialEventCalendarResponse,
  OfficialEventType,
  OfficialUpcomingEvent,
} from '../src/types/officialEventCalendar.ts';

type ExchangeFetchResult = {
  status: 'OK' | 'UNAVAILABLE';
  rawItems: Record<string, unknown>[];
  error?: string | null;
};

type StoredCalendar = {
  schemaVersion: 1;
  asOfDate: string;
  fetchedAtUtc: string;
  status: OfficialEventCalendarResponse['status'];
  sources: OfficialEventCalendarResponse['sources'];
  items: OfficialUpcomingEvent[];
};

export interface OfficialEventCalendarDeps {
  fetchNse?: (fromDate: Date, toDate: Date) => Promise<ExchangeFetchResult>;
  fetchBse?: (fromDate: Date, toDate: Date) => Promise<ExchangeFetchResult>;
  now?: () => Date;
  bseSymbolByScripCode?: Map<string, string>;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const PARTIAL_CACHE_TTL_MS = 2 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const MONTHS: Record<string, string> = {
  JAN: '01', JANUARY: '01', FEB: '02', FEBRUARY: '02', MAR: '03', MARCH: '03',
  APR: '04', APRIL: '04', MAY: '05', JUN: '06', JUNE: '06',
  JUL: '07', JULY: '07', AUG: '08', AUGUST: '08', SEP: '09', SEPTEMBER: '09',
  OCT: '10', OCTOBER: '10', NOV: '11', NOVEMBER: '11', DEC: '12', DECEMBER: '12',
};
const DATE_TOKEN_RE =
  /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s/-]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[,\s/-]+\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s/-]+\d{1,2},?[\s/-]+\d{4})\b/gi;
const EVENT_ANCHOR_RE =
  /\b(board meeting|financial results?|quarterly results?|annual general meeting|agm|extraordinary general meeting|egm|record date|dividend|bonus issue|stock split|sub-?division|buyback)\b/gi;

function shiftIsoDate(iso: string, days: number): string {
  const ms = Date.parse(iso + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const ms = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso;
}

function parseDateToken(token: string): string {
  const value = token.trim().replace(/(\d{1,2})(st|nd|rd|th)\b/i, '$1');
  const parsed = parseOfficialCalendarDateIso(value);
  if (isValidIsoDate(parsed)) return parsed;

  const monthFirst = /^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(value);
  if (monthFirst) {
    const month = MONTHS[monthFirst[1].toUpperCase()];
    const day = monthFirst[2].padStart(2, '0');
    const candidate = month ? monthFirst[3] + '-' + month + '-' + day : '';
    return isValidIsoDate(candidate) ? candidate : '';
  }
  const dayFirstFullMonth = /^(\\d{1,2})\\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\\s+(\\d{4})$/i.exec(value);
  if (dayFirstFullMonth) {
    const month = MONTHS[dayFirstFullMonth[2].toUpperCase()];
    const candidate = month ? dayFirstFullMonth[3] + '-' + month + '-' + dayFirstFullMonth[1].padStart(2, '0') : '';
    return isValidIsoDate(candidate) ? candidate : '';
  }
  return '';
}

export function classifyOfficialEventType(text: string): OfficialEventType | null {
  const value = String(text || '').toLowerCase();
  if (/\b(financial results?|quarterly results?|audited results?|unaudited results?|earnings results?)\b/i.test(value)) return 'RESULTS';
  if (/\bannual general meeting\b|\bagm\b/i.test(value)) return 'AGM';
  if (/\bextraordinary general meeting\b|\begm\b/i.test(value)) return 'EGM';
  if (/\brecord date\b/i.test(value)) return 'RECORD_DATE';
  if (/\bboard meeting\b/i.test(value)) return 'BOARD_MEETING';
  if (/\bbuyback\b|\bbuy-back\b/i.test(value)) return 'BUYBACK';
  if (/\bbonus issue\b|\bbonus shares?\b/i.test(value)) return 'BONUS';
  if (/\bstock split\b|\bsub-?division\b|\bface value split\b/i.test(value)) return 'STOCK_SPLIT';
  if (/\bdividend\b/i.test(value)) return 'DIVIDEND';
  return null;
}

export function extractExplicitEventDate(text: string): string {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const anchors = Array.from(value.matchAll(EVENT_ANCHOR_RE));
  const dates = Array.from(value.matchAll(DATE_TOKEN_RE));
  if (anchors.length === 0 || dates.length === 0) return '';

  for (const anchor of anchors) {
    const anchorAt = anchor.index ?? 0;
    const after = dates.find((match) => {
      const at = match.index ?? -1;
      if (at < anchorAt || at - anchorAt > 220) return false;
      const priorContext = value.slice(Math.max(anchorAt, at - 45), at);
      return !/\\b(?:quarter|period|financial year|year)\\s+ended\\b/i.test(priorContext);
    });
    if (after) {
      const parsed = parseDateToken(after[0]);
      if (parsed) return parsed;
    }
    const before = dates
      .filter((match) => {
        const at = match.index ?? -1;
        return at < anchorAt && anchorAt - at <= 70;
      })
      .sort((a, b) => (b.index ?? 0) - (a.index ?? 0))[0];
    if (before) {
      const parsed = parseDateToken(before[0]);
      if (parsed) return parsed;
    }
  }
  return '';
}

function toIstDateFromDate(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function publishedDateIso(raw: unknown): string | null {
  if (typeof raw === 'string' && isValidIsoDate(raw.trim())) return raw.trim();
  const parsed = parseFlexibleDate(raw instanceof Date ? raw : String(raw ?? ''));
  if (!parsed || !Number.isFinite(parsed.getTime())) return null;
  return toIstDateFromDate(parsed);
}

function normalizeCompanyName(value: string): string {
  return value.toUpperCase().replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT)\b/g, '').replace(/[^A-Z0-9]/g, '');
}

function normalizeHeadline(value: string): string {
  return value.toLowerCase()
    .replace(DATE_TOKEN_RE, ' ')
    .replace(/\b(nse|bse|limited|ltd|company|board meeting|notice is hereby given)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function eventId(parts: string[]): string {
  return 'evt-' + crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 18);
}

function inUpcomingWindow(eventDate: string, asOfDate: string): boolean {
  return isValidIsoDate(eventDate) && eventDate > asOfDate && eventDate <= shiftIsoDate(asOfDate, 7);
}

function inPublishedWindow(date: string | null, asOfDate: string): boolean {
  return Boolean(date && date >= shiftIsoDate(asOfDate, -6) && date <= asOfDate);
}

function makeEvent(input: {
  symbol: string | null;
  companyName: string;
  eventDate: string;
  eventType: OfficialEventType;
  headline: string;
  detail: string | null;
  source: string;
  sourceUrl: string | null;
  publishedDate: string | null;
  verifiedAtUtc?: string | null;
  stale?: boolean;
}): OfficialUpcomingEvent {
  const key = input.symbol || normalizeCompanyName(input.companyName);
  return {
    id: eventId([key, input.eventDate, input.eventType, normalizeHeadline(input.headline)]),
    symbol: input.symbol,
    companyName: input.companyName || input.symbol || 'Unknown company',
    eventDate: input.eventDate,
    eventType: input.eventType,
    headline: input.headline,
    detail: input.detail,
    source: input.source,
    sources: [input.source],
    sourceUrl: input.sourceUrl,
    publishedDate: input.publishedDate,
    verifiedAtUtc: input.verifiedAtUtc ?? null,
    stale: Boolean(input.stale),
  };
}

function dedupeEvents(items: OfficialUpcomingEvent[]): OfficialUpcomingEvent[] {
  const out = new Map<string, OfficialUpcomingEvent>();
  for (const item of items) {
    const key = [
      item.symbol || normalizeCompanyName(item.companyName),
      item.eventDate,
      item.eventType,
    ].join('|');
    const previous = out.get(key);
    if (!previous) {
      out.set(key, item);
      continue;
    }
    const sources = Array.from(new Set([...previous.sources, ...item.sources]));
    out.set(key, {
      ...previous,
      source: sources.join(' + '),
      sources,
      sourceUrl: previous.sourceUrl || item.sourceUrl,
      publishedDate:
        previous.publishedDate && item.publishedDate
          ? (previous.publishedDate < item.publishedDate ? previous.publishedDate : item.publishedDate)
          : previous.publishedDate || item.publishedDate,
      verifiedAtUtc: previous.verifiedAtUtc || item.verifiedAtUtc,
      stale: previous.stale && item.stale,
    });
  }
  return Array.from(out.values()).sort(
    (a, b) => a.eventDate.localeCompare(b.eventDate) ||
      a.companyName.localeCompare(b.companyName) ||
      a.eventType.localeCompare(b.eventType)
  );
}

function buildNameLookup(rows: ScreenerRow[]): Map<string, string> {
  const lookup = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const row of rows) {
    const key = normalizeCompanyName(row.companyName || '');
    if (!key) continue;
    if (lookup.has(key) && lookup.get(key) !== row.symbol) ambiguous.add(key);
    else lookup.set(key, row.symbol);
  }
  for (const key of ambiguous) lookup.delete(key);
  return lookup;
}

function parseNseAnnouncement(
  raw: Record<string, unknown>,
  rowsBySymbol: Map<string, ScreenerRow>,
  asOfDate: string
): OfficialUpcomingEvent | null {
  const symbolRaw = String(raw.symbol ?? raw.SYMBOL ?? raw.bm_symbol ?? '').trim().toUpperCase();
  const symbol = /^[A-Z0-9&._-]+$/.test(symbolRaw) ? symbolRaw : null;
  const row = symbol ? rowsBySymbol.get(symbol) : undefined;
  const headline = String(raw.desc ?? raw.subject ?? raw.announcement ?? '').replace(/\s+/g, ' ').trim();
  const detail = String(raw.attchmntText ?? raw.details ?? raw.description ?? '').replace(/\s+/g, ' ').trim();
  const combined = [headline, detail].filter(Boolean).join(' ');
  const eventType = classifyOfficialEventType(combined);
  if (!headline || !eventType) return null;
  const eventDate = extractExplicitEventDate(combined);
  if (!inUpcomingWindow(eventDate, asOfDate)) return null;
  const publishedDate = publishedDateIso(raw.an_dt ?? raw.sort_date ?? raw.dissem_dt);
  if (!inPublishedWindow(publishedDate, asOfDate)) return null;
  const rawUrl = String(raw.attchmntFile ?? raw.attachmentUrl ?? '').trim();
  return makeEvent({
    symbol,
    companyName: row?.companyName || String(raw.sm_name ?? raw.companyName ?? symbol ?? 'Unknown company').trim(),
    eventDate,
    eventType,
    headline,
    detail: detail || null,
    source: 'NSE Official Filing',
    sourceUrl: safeOfficialExchangeUrl(rawUrl, 'NSE'),
    publishedDate,
  });
}

function parseBseAnnouncement(
  raw: Record<string, unknown>,
  reverseBseMap: Map<string, string>,
  nameLookup: Map<string, string>,
  rowsBySymbol: Map<string, ScreenerRow>,
  asOfDate: string
): OfficialUpcomingEvent | null {
  const companyName = String(raw.SLONGNAME ?? raw.COMPANYNAME ?? raw.companyname ?? '').trim();
  const scripCode = String(raw.SCRIP_CD ?? raw.SCRIPCODE ?? raw.scripcode ?? '').trim();
  const symbol = reverseBseMap.get(scripCode) || nameLookup.get(normalizeCompanyName(companyName)) || null;
  const row = symbol ? rowsBySymbol.get(symbol) : undefined;
  const headline = String(raw.HEADLINE ?? raw.NEWSSUB ?? raw.headline ?? '').replace(/\s+/g, ' ').trim();
  const detail = String(raw.NEWSSUB ?? raw.MORE ?? raw.SUBCATNAME ?? '').replace(/\s+/g, ' ').trim();
  const combined = [headline, detail].filter(Boolean).join(' ');
  const eventType = classifyOfficialEventType(combined);
  if (!headline || !eventType) return null;
  const eventDate = extractExplicitEventDate(combined);
  if (!inUpcomingWindow(eventDate, asOfDate)) return null;
  const publishedDate = publishedDateIso(raw.DT_TM ?? raw.NEWS_DT ?? raw.DissemDT);
  if (!inPublishedWindow(publishedDate, asOfDate)) return null;
  const sourceUrl = buildSafeBseAttachmentUrl(raw.ATTACHMENTNAME, raw.NSURL);
  return makeEvent({
    symbol,
    companyName: row?.companyName || companyName || symbol || 'Unknown company',
    eventDate,
    eventType,
    headline,
    detail: detail || null,
    source: 'BSE Official Filing',
    sourceUrl,
    publishedDate,
  });
}

function cachePath(rootDir: string): string {
  return path.join(rootDir, 'data', 'research', 'official_event_calendar_cache.json');
}

function loadStoredCalendar(rootDir: string): StoredCalendar | null {
  const parsed = readJsonSafe<StoredCalendar | null>(cachePath(rootDir), null, {
    validate: (value): value is StoredCalendar =>
      Boolean(value) &&
      typeof value === 'object' &&
      (value as StoredCalendar).schemaVersion === 1 &&
      Array.isArray((value as StoredCalendar).items) &&
      typeof (value as StoredCalendar).fetchedAtUtc === 'string',
  });
  return parsed && Array.isArray(parsed.items) ? parsed : null;
}

function filterResponse(
  stored: StoredCalendar,
  symbol?: string
): OfficialEventCalendarResponse {
  const items = stored.items
    .filter((item) => !symbol || item.symbol?.toUpperCase() === symbol.toUpperCase())
    .map((item) => ({
      ...item,
      sourceUrl: item.sourceUrl
        ? (safeOfficialExchangeUrl(item.sourceUrl, 'NSE') || safeOfficialExchangeUrl(item.sourceUrl, 'BSE'))
        : null,
    }));
  return {
    asOfDate: stored.asOfDate,
    windowStartDate: shiftIsoDate(stored.asOfDate, 1),
    windowEndDate: shiftIsoDate(stored.asOfDate, 7),
    fetchedAtUtc: stored.fetchedAtUtc,
    status: stored.status,
    total: items.length,
    sources: stored.sources,
    companyWebsiteSourceAvailable: false,
    note: 'Only verified NSE/BSE exchange announcements and official result dates are included. Company website events are not enabled because no verified company-domain mapping exists in the current repository.',
    items,
  };
}

export async function getOfficialUpcomingEventCalendar(params: {
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  refIso?: string;
  symbol?: string;
  forceRefresh?: boolean;
  rootDir?: string;
  deps?: OfficialEventCalendarDeps;
}): Promise<OfficialEventCalendarResponse> {
  const rootDir = params.rootDir ?? process.cwd();
  const now = params.deps?.now?.() ?? new Date();
  const asOfDate = toIstDateIso(now);
  const fromDate = new Date(Date.parse(shiftIsoDate(asOfDate, -6) + 'T00:00:00Z') - IST_OFFSET_MS);
  const toDate = new Date(now.getTime());
  const previous = loadStoredCalendar(rootDir);
  const previousAge = previous ? now.getTime() - Date.parse(previous.fetchedAtUtc) : Infinity;
  if (
    !params.forceRefresh &&
    previous &&
    previous.asOfDate === asOfDate &&
    Number.isFinite(previousAge) &&
    previousAge >= 0 &&
    previousAge < (previous.status === 'OK' ? CACHE_TTL_MS : PARTIAL_CACHE_TTL_MS)
  ) {
    return filterResponse(previous, params.symbol);
  }

  const fetchNse = params.deps?.fetchNse ?? fetchNseMarketAnnouncements;
  const fetchBse = params.deps?.fetchBse ?? fetchBseMarketAnnouncements;
  const [nseSettled, bseSettled] = await Promise.allSettled([
    fetchNse(fromDate, toDate),
    fetchBse(fromDate, toDate),
  ]);
  const nseResult: ExchangeFetchResult =
    nseSettled.status === 'fulfilled'
      ? nseSettled.value
      : { status: 'UNAVAILABLE', rawItems: [], error: String(nseSettled.reason ?? 'NSE unavailable') };
  const bseResult: ExchangeFetchResult =
    bseSettled.status === 'fulfilled'
      ? bseSettled.value
      : { status: 'UNAVAILABLE', rawItems: [], error: String(bseSettled.reason ?? 'BSE unavailable') };

  const rowsBySymbol = new Map(params.rows.map((row) => [row.symbol.toUpperCase(), row]));
  const nameLookup = buildNameLookup(params.rows);
  const reverseBseMap = new Map<string, string>();
  if (params.deps?.bseSymbolByScripCode) {
    for (const [code, symbol] of params.deps.bseSymbolByScripCode.entries()) {
      if (code && symbol && !reverseBseMap.has(code)) reverseBseMap.set(code, symbol.toUpperCase());
    }
  } else {
    const scripMap = loadBseScripMap(false, rootDir);
    for (const [symbol, code] of Object.entries(scripMap)) {
      if (code && !reverseBseMap.has(String(code))) reverseBseMap.set(String(code), symbol.toUpperCase());
    }
  }

  const fetchedItems: OfficialUpcomingEvent[] = [];
  if (nseResult.status === 'OK') {
    for (const raw of nseResult.rawItems) {
      const item = parseNseAnnouncement(raw, rowsBySymbol, asOfDate);
      if (item) fetchedItems.push(item);
    }
  }
  if (bseResult.status === 'OK') {
    for (const raw of bseResult.rawItems) {
      const item = parseBseAnnouncement(raw, reverseBseMap, nameLookup, rowsBySymbol, asOfDate);
      if (item) fetchedItems.push(item);
    }
  }

  // Reuse the scanner's existing official-date reconciliation as a read-only source.
  // No scanner scores, eligibility gates, or trade decisions are changed here.
  const catalystCache = loadCatalystCache(false, rootDir);
  const resultEvents: OfficialUpcomingEvent[] = [];
  for (const row of params.rows) {
    const cached = catalystCache.bySymbol[row.symbol];
    const fund = params.fundamentalsBySymbol.get(row.symbol);
    const reconciled = reconcileUpcomingResultDate({
      cachedDate: cached?.nextResultDate,
      cachedIsEstimate: cached?.isResultEstimate,
      cachedSource: cached?.resultSource,
      cachedStatus: cached?.resultDateStatus,
      cachedUpdatedUtc: cached?.resultDateUpdatedUtc,
      fundDate: fund?.nextEarningsDate,
      fundIsEstimate: fund?.isEarningsDateEstimate,
      fundSource: fund?.resultDateSource,
      fundStatus: fund?.resultDateStatus,
      fundUpdatedUtc: fund?.resultDateUpdatedUtc || fund?.lastUpdatedUtc,
      rowDate: row.nextEarningsDate,
      refIso: asOfDate,
    });
    if (reconciled.resultDateStatus !== 'OFFICIAL' || !inUpcomingWindow(reconciled.nextResultDate, asOfDate)) continue;
    const announcement = (cached?.announcements ?? []).find((item) =>
      item.category === 'RESULTS_BOARD_MEETING' &&
      extractExplicitEventDate([item.subject, item.details].join(' ')) === reconciled.nextResultDate
    );
    const publishedDate = announcement ? publishedDateIso(announcement.date) : null;
    resultEvents.push(makeEvent({
      symbol: row.symbol,
      companyName: cached?.companyName || row.companyName || fund?.companyName || row.symbol,
      eventDate: reconciled.nextResultDate,
      eventType: 'RESULTS',
      headline: announcement?.subject || 'Official quarterly / financial results date',
      detail: announcement?.details || null,
      source: reconciled.resultSource || 'NSE/BSE Official Result Calendar',
      sourceUrl: announcement?.attachmentUrl
        ? (safeOfficialExchangeUrl(announcement.attachmentUrl, 'NSE') || safeOfficialExchangeUrl(announcement.attachmentUrl, 'BSE'))
        : null,
      publishedDate,
      verifiedAtUtc: reconciled.resultDateUpdatedUtc || null,
    }));
  }

  const previousItems = previous?.items ?? [];
  const retainedStale = previousItems
    .filter((item) => {
      const sourceNames = Array.isArray(item.sources) && item.sources.length > 0
        ? item.sources
        : [item.source];
      return sourceNames.some((source) =>
        (source.startsWith('NSE') && nseResult.status !== 'OK') ||
        (source.startsWith('BSE') && bseResult.status !== 'OK')
      );
    })
    .filter((item) => inUpcomingWindow(item.eventDate, asOfDate))
    .map((item) => ({ ...item, stale: true }));

  const currentExchangeItems = fetchedItems.filter((item) =>
    (item.source.startsWith('NSE') && nseResult.status === 'OK') ||
    (item.source.startsWith('BSE') && bseResult.status === 'OK')
  );
  const allItems = dedupeEvents([...currentExchangeItems, ...retainedStale, ...resultEvents]);
  const sourceStatus: OfficialEventCalendarResponse['status'] =
    nseResult.status === 'OK' && bseResult.status === 'OK'
      ? 'OK'
      : nseResult.status === 'OK' || bseResult.status === 'OK'
        ? 'PARTIAL'
        : allItems.length > 0
          ? 'STALE'
          : 'DATA NOT AVAILABLE';

  const stored: StoredCalendar = {
    schemaVersion: 1,
    asOfDate,
    fetchedAtUtc: now.toISOString(),
    status: sourceStatus,
    sources: [
      { name: 'NSE', status: nseResult.status, itemCount: currentExchangeItems.filter((item) => item.source.startsWith('NSE')).length },
      { name: 'BSE', status: bseResult.status, itemCount: currentExchangeItems.filter((item) => item.source.startsWith('BSE')).length },
      { name: 'RESULT_DATE_CACHE', status: 'CACHE', itemCount: resultEvents.length },
    ],
    items: allItems,
  };
  atomicWriteJsonSync(cachePath(rootDir), stored, { pretty: true, preserveBackup: true });
  return filterResponse(stored, params.symbol);
}
