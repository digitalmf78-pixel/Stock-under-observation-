import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { areHeadlinesDuplicate, classifyNewsHeadline } from './newsIntelligence.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { validateOfflineAnnouncementsImport } from './offlineAnnouncementsValidator.ts';

export type CatalystDeskType =
  | 'ORDER_WIN'
  | 'BULK_BLOCK_DEAL'
  | 'FII_DII_BUY'
  | 'EARNINGS'
  | 'NEWS_POS'
  | 'NEWS_NEG'
  | 'ANNOUNCEMENT';

export type CatalystDeskFilterType =
  | 'ALL'
  | 'ORDER_WIN'
  | 'BULK_BLOCK_DEAL'
  | 'FII_DII_BUY'
  | 'EARNINGS'
  | 'BULLISH_NEWS'
  | 'BEARISH_NEWS';

export type CatalystDeskSentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type CatalystDeskNewsGroupType = 'BULK_DEAL' | 'BLOCK_DEAL' | 'ANNOUNCEMENT' | 'OTHER_NEWS';

export interface CatalystDeskGroupSummary {
  byCompany: Array<{ symbol: string; companyName: string | null; count: number; latestPublishedAt: string }>;
  byDate: Array<{ date: string; count: number }>;
  byNewsType: Array<{ type: CatalystDeskNewsGroupType; count: number }>;
}

export interface CatalystTrendingCompanySummary {
  symbol: string;
  companyName: string | null;
  today: number;
  previousSix: number;
  newsToday: number;
  previousSixNews: number;
  bullish: number;
  bearish: number;
  bulk: number;
  block: number;
  headlines: string[];
  bullishHeadlines: string[];
  bearishHeadlines: string[];
  bulkHeadlines: string[];
  blockHeadlines: string[];
}

export interface CatalystTrendingSummary {
  asOfDate: string;
  previousSixStartDate: string;
  sourceItemCount: number;
  companies: CatalystTrendingCompanySummary[];
}

export type CatalystDeskFreshness =
  | 'LIVE'
  | 'MIXED_LIVE_EOD'
  | 'CACHED_BRIDGE'
  | 'MIXED_CACHED'
  | 'EOD_FALLBACK'
  | 'CACHED_STALE'
  | 'NETWORK_BLOCKED_502_CACHED_FALLBACK';

export type CatalystDeskScannerStatus = 'SCANNER_PASS' | 'NOT_IN_SCANNER';

export type CatalystDeskSourceKind =
  | 'NEWS_CACHE'
  | 'MARKET_ANNOUNCEMENT'
  | 'OFFLINE_ANNOUNCEMENT'
  | 'BULK_BLOCK_DEAL'
  | 'BRIDGE_FEED';

export type CatalystDeskSourceVerification =
  | 'EXCHANGE_VERIFIED'
  | 'MEDIA_REPORT'
  | 'STAGING_HASH_VERIFIED'
  | 'BRIDGE_UNVERIFIED'
  | 'DEAL_DATA'
  | 'UNVERIFIED';

export interface CatalystDeskItem {
  id: string;
  symbol: string;
  companyName: string | null;
  publishedAt: string; // YYYY-MM-DD
  publishedAtDateTime: string | null; // normalized UTC instant when source supplies a clock time
  similarNews: boolean;
  headline: string;
  detail: string | null;
  source: string;
  sourceKind: CatalystDeskSourceKind;
  sourceVerification: CatalystDeskSourceVerification;
  exchange: string | null;
  url: string | null;
  catalystType: CatalystDeskType;
  newsType: CatalystDeskNewsGroupType;
  sentiment: CatalystDeskSentiment;
  freshness: CatalystDeskFreshness;
  scannerStatus: CatalystDeskScannerStatus;
  dealMeta?: {
    dealType: string;
    buySell: string;
    clientName: string;
    valueCr: number | null;
    quantity: number | null;
    tradePrice: number | null;
  } | null;
}

export interface CatalystDeskResponse {
  readOnly: true;
  zeroTechnicalFilters: true;
  asOfDate: string;
  windowDays: number;
  cutoffDate: string;
  dealWindowDays: number;
  dealCutoffDate: string;
  selectedType: CatalystDeskFilterType;
  freshness: CatalystDeskFreshness;
  freshnessReason: string;
  hinglishNote: string;
  totalBeforeTypeFilter: number;
  totalMatched: number;
  returnedCount: number;
  offset: number;
  hasMore: boolean;
  truncated: boolean;
  dedupedOutCount: number;
  similarNewsCount: number;
  pitExcludedCount: number;
  counts: {
    all: number;
    orderWin: number;
    bulkBlockDeal: number;
    fiiDiiBuy: number;
    earnings: number;
    newsPos: number;
    newsNeg: number;
    announcement: number;
    bullish: number;
    bearish: number;
    neutral: number;
    scannerPass: number;
    notInScanner: number;
  };
  groupSummary: CatalystDeskGroupSummary;
  trendingSummary: CatalystTrendingSummary;
  sources: {
    newsCacheItems: number;
    newsCacheSymbols: number;
    marketAnnouncementItems: number;
    marketCacheSymbols: number;
    marketAnnouncementShortlistCount: number | null;
    marketAnnouncementScope: string;
    marketAnnouncementSourceStatuses: Array<{ name: string; status: string; count: number }>;
    offlineAnnouncementItems: number;
    bulkBlockDealItems: number;
    bulkBlockDealSymbols: number;
    bridgeItems: number;
    bridgeStatus: 'UNCONFIGURED' | 'OK' | 'CACHE_HIT' | 'STALE_PAYLOAD' | 'NETWORK_BLOCKED_502' | 'FETCH_FAILED';
    cacheLatestUtc: string | null;
  };
  items: CatalystDeskItem[];
}

export interface RawCatalystCandidate {
  symbol: string;
  companyName?: string | null;
  publishedAtRaw?: string | null;
  headline: string;
  detail?: string | null;
  source: string;
  sourceKind: CatalystDeskSourceKind;
  sourceVerificationHint?: CatalystDeskSourceVerification;
  exchange?: string | null;
  url?: string | null;
  dealType?: string | null;
  buySell?: string | null;
  clientName?: string | null;
  valueCr?: number | null;
  quantity?: number | null;
  tradePrice?: number | null;
  categoryHint?: string | null;
  newsGroupTypeHint?: CatalystDeskNewsGroupType | null;
  sentimentHint?: string | null;
  classificationHint?: string | null;
  isRiskAlertHint?: boolean;
  negatedRiskClearedHint?: boolean;
  freshnessHint?: CatalystDeskFreshness;
}

export interface BuildCatalystsFeedOptions {
  days?: number;
  type?: string;
  asOfDate?: string | null;
  nowMs?: number;
  rootDir?: string;
  scannerPassSymbols?: ReadonlySet<string>;
  companyNameBySymbol?: ReadonlyMap<string, string>;
  bridgeUrl?: string | null;
  fetchFn?: typeof fetch;
  maxReturnedItems?: number;
  offset?: number;
  symbol?: string;
  date?: string;
  newsType?: string;
  useBridgeCache?: boolean;
}

const VALID_FILTER_TYPES = new Set<CatalystDeskFilterType>([
  'ALL',
  'ORDER_WIN',
  'BULK_BLOCK_DEAL',
  'FII_DII_BUY',
  'EARNINGS',
  'BULLISH_NEWS',
  'BEARISH_NEWS',
]);

const HINGLISH_DESK_NOTE =
  'No technical filters — sirf pure news, announcements, order wins aur bulk/FII deals.';

const BRIDGE_CACHE_TTL_MS = 5 * 60_000;
const BRIDGE_TIMEOUT_MS = 3500;
// Bound untrusted Bridge input before JSON parsing and candidate normalization.
const MAX_BRIDGE_RESPONSE_BYTES = 1_048_576;
const MAX_BRIDGE_RAW_ITEMS = 2_000;
const MAX_LIVE_BRIDGE_PAYLOAD_AGE_MS = 24 * 60 * 60_000;
const MAX_FUTURE_BRIDGE_CLOCK_SKEW_MS = 5 * 60_000;
let cachedBridge: { url: string; fetchedAtMs: number; items: RawCatalystCandidate[] } | null = null;

async function readBoundedBridgeJson(res: Response): Promise<unknown> {
  const contentLength = Number(res.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_BRIDGE_RESPONSE_BYTES) {
    throw new Error('Bridge payload exceeds the 1 MB limit');
  }
  if (!res.body) throw new Error('Bridge response body is missing');

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BRIDGE_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Bridge payload exceeds the 1 MB limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

const INSTITUTIONAL_BUYER_RE =
  /\b(fii|fpi|foreign|mutual fund|\bmf\b|amc|asset management|nippon|hdfc mf|icici prudential|sbi mutual|kotak mahindra|axis mutual|mirae|goldman sachs|morgan stanley|blackrock|vanguard|fidelity|nomura|ubs|citigroup|citi|societe generale|bofa|bank of america|jpmorgan|jp morgan|bnp paribas|hsbc|barclays|credit suisse|deutsche|sovereign|pension|life insurance|\blic\b|insurance|provident|endowment|norway|norges|gic|temasek|abu dhabi|adia|qia|cppib|capital group|smallcap world|t rowe|invesco|franklin|quant mutual|parag parikh|motilal oswal|dsp|bandhan|edelweiss|tata mutual|aditya birla|uti mutual|canara robeco|sundaram|hsbc mutual|bajaj finserv amc|state bank of india|hdfc bank|icici bank|axis bank|kotak mahindra bank|indusind bank|idfc first bank|federal bank|yes bank|bandhan bank|canara bank|union bank|bank of baroda|punjab national bank|bank of india)\b/i;

const ORDER_WIN_RE =
  /\b(order win|wins? (?:[\w-]+\s+){0,3}(?:order|contract|letter of award|loa)|bagged? (?:an? )?(?:order|contract|letter of award|loa)|bags? (?:an? )?(?:(?:[\w-]+\s+){0,3})(?:order|contract|letter of award|loa)\b(?!\s+book)|secur(?:e|es|ed) (?:an? )?(?:(?:[\w-]+\s+){0,3})?(?:work order|purchase order|letter of award|loa|order|contract)|receiv(?:ed|es) (?:an? )?(?:order|work order|purchase order|letter of award|loa)|awards? (?:an? )?(?:letter of award|loa)|issues? (?:an? )?(?:letter of award|loa)|(?:letter of award|loa)\s+(?:issued|awarded)\s+to|contract win|awarded contract|tender win)\b/i;

const UNCONFIRMED_AWARD_STATUS_RE =
  /\b(?:pending|await(?:s|ing|ed)|expect(?:s|ed)(?:\s+to\s+receive)?|expected|likely\s+to\s+receive|not\s+yet\s+(?:issued|received|awarded)|yet\s+to\s+(?:receive|get|be\s+issued))\b.{0,50}\b(?:letter\s+of\s+award|loa)\b|\b(?:letter\s+of\s+award|loa)\b.{0,50}\b(?:pending|awaited|expected|not\s+yet\s+issued|not\s+yet\s+received)\b/i;

const ORDER_BOOK_STATUS_RE =
  /\b(?:order\s+book|(?:pending|outstanding|unexecuted)\s+(?:(?:purchase|work)\s+)?orders?)\b/i;

const UNCONFIRMED_TENDER_STATUS_RE =
  /\b(?:l\s*-?\s*1|lowest)\s+bidder\b/i;

const CANCELLED_ORDER_OUTCOME_RE =
  /\b(?:order|contract|deal|loa|tender)\b.{0,60}\b(?:cancelled|canceled|cancel(?:s|l?ing|lation)|terminated|scrapped|withdrawn|revoked)\b|\b(?:cancelled|canceled|cancel(?:s|l?ing|lation)|terminated|scrapped|withdrawn|revoked)\b.{0,60}\b(?:order|contract|deal|loa|tender)\b/i;

const NEGATED_ORDER_WIN_RE =
  /\b(?:failed?|fails?|unable)\s+to\s+(?:win|secure|bag|receive|get)\s+(?:an?\s+)?(?:order|contract|tender|loa)\b|\b(?:did|does|do)\s+not\s+(?:win|secure|bag|receive|get)\s+(?:an?\s+)?(?:order|contract|tender|loa)\b|\bno\s+(?:(?:new|major|any|the)\s+)?(?:order|contract|tender|loa)\s+(?:win|award|awarded|secured|received|bagged)\b|\b(?:order|contract|tender|loa)\s+(?:was|is|has been)\s+not\s+(?:awarded|won|secured|received)\b|\b(?:bid|tender)\s+(?:was\s+)?(?:rejected|lost|unsuccessful)\b/i;

function hasCancelledOrderOutcome(text: string): boolean {
  const clauses = String(text || '').split(/[;|.!?,]+|\s+(?:but|however|although|though|while|whereas|despite)\s+/i);
  return clauses.some((clause) => {
    if (!CANCELLED_ORDER_OUTCOME_RE.test(clause)) return false;
    return !/\b(?:not|never|no)\s+(?:yet\s+)?(?:cancelled|canceled|cancel(?:lation)?|terminated|scrapped|withdrawn|revoked)\b/i.test(clause);
  });
}

const EARNINGS_RE =
  /\b(quarterly results?|q[1-4]\s*(?:fy\s*\d{2,4}\s*)?results?|financial results?|unaudited results?|audited results?|earnings|net profit|pat\s+(?:jumps?|jumped|rises?|rose|surges?|surged|falls?|fell|drops?|dropped|slips?|slipped|declines?|declined|decreases?|decreased|contracts?|contracted)|revenue\s+(?:jumps?|jumped|rises?|rose|surges?|surged|falls?|fell|drops?|dropped|slips?|slipped|declines?|declined|decreases?|decreased|contracts?|contracted)|ebitda(?:\s+(?:jumps?|jumped|rises?|rose|surges?|surged|falls?|fell|drops?|dropped|slips?|slipped|declines?|declined|decreases?|decreased|contracts?|contracted))?|eps\s+(?:jumps?|jumped|rises?|rose|surges?|surged|falls?|fell|drops?|dropped|slips?|slipped|declines?|declined|decreases?|decreased|contracts?|contracted)|board meeting.*results?|results? preview)\b/i;

const BEARISH_RE =
  /\b(penalty|fined|fine of|show cause|sebi order|sebi notice|sebi penalty|enforcement directorate|\bed\b\s+search|it raid|summons|fraud|default(?:ed|s)?|downgrad(?:e|ed|es)|plant shutdown|fire at|production halt|worker strike|product recall|auditor resign|cfo resign|ceo resign|md resign|usfda warning|warning letter|import alert|form 483|483 observation|loss widens|net loss|slump(?:s|ed)?|plunge(?:s|ed)?|tank(?:s|ed)?|fall(?:s|ed)? sharply|litigation|arbitration loss|insolvency|\bnclt\b|misses estimate|target cut|stake sale|sells?\s+stake|promoter pledge|pledge increase|weak q[1-4]|profit drops?|profit dropped|profit falls?|profit fell|profit slips?|profit slipped|profit declines?|profit declined|profit decreases?|profit decreased|profit contracts?|profit contracted|revenue drops?|revenue dropped|revenue falls?|revenue fell|revenue slips?|revenue slipped|revenue declines?|revenue declined|revenue decreases?|revenue decreased|revenue contracts?|revenue contracted|eps drops?|eps dropped|eps falls?|eps fell|eps slips?|eps slipped|eps declines?|eps declined|eps decreases?|eps decreased|eps contracts?|eps contracted|ebitda drops?|ebitda dropped|ebitda falls?|ebitda fell|ebitda slips?|ebitda slipped|ebitda declines?|ebitda declined|ebitda decreases?|ebitda decreased|ebitda contracts?|ebitda contracted|pat drops?|pat dropped|pat falls?|pat fell|pat slips?|pat slipped|pat declines?|pat declined|pat decreases?|pat decreased|pat contracts?|pat contracted|margin contraction|regulatory action|banned|suspended)\b/i;

const BULLISH_RE =
  /\b(dividend|buyback|buy-back|bonus issue|stock split|capex|expansion|capacity addition|commissioned|commercial production|usfda approval|gets approval|receives approval|approv(?:al|ed)\s+for|partnership|\bmou\b|joint venture|acquisition|acquires|beats estimate|upgrade(?:d|s)?|rating upgrade|profit surge|profit jumps?|profit rises?|net profit up|strong demand|debt reduction|debt free|launches?|breakthrough|record revenue|record profit|all-time high order|wins?\s+mandate|empanelled)\b/i;

export function normalizeFilterType(raw: unknown): CatalystDeskFilterType {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return VALID_FILTER_TYPES.has(s as CatalystDeskFilterType)
    ? (s as CatalystDeskFilterType)
    : 'ALL';
}

function resolveLocalSnapshotFreshness(
  timestamp: unknown,
  nowMs: number,
  allowSameUtcDayFuture = false
): 'EOD_FALLBACK' | 'CACHED_STALE' {
  if (typeof timestamp !== 'string' || !timestamp.trim()) return 'CACHED_STALE';
  const fetchedMs = Date.parse(timestamp);
  if (!Number.isFinite(fetchedMs)) return 'CACHED_STALE';
  const ageMs = nowMs - fetchedMs;
  const sameUtcDay = new Date(fetchedMs).toISOString().slice(0, 10) === new Date(nowMs).toISOString().slice(0, 10);
  if ((ageMs < -5 * 60_000 && !(allowSameUtcDayFuture && sameUtcDay)) || ageMs > 24 * 3_600_000) {
    return 'CACHED_STALE';
  }
  return 'EOD_FALLBACK';
}

export function normalizeWindowDays(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 7;
  return Math.max(1, Math.min(30, Math.floor(n)));
}

/**
 * Preserves a source publication instant when a clock time is actually present.
 * Returns null for date-only records so the UI never invents a time.
 */
export function extractPublishedAtDateTime(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  // Date-only records have no clock time. Explicit zones are authoritative; local
  // exchange timestamps without a zone are interpreted as IST, never host-local time.
  if (!/[T ]\d{2}:\d{2}/.test(raw)) return null;
  const explicitZone = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(raw);
  const dateTimeMatch = /^(\d{4}-\d{2}-\d{2}|\d{2}[/-]\d{2}[/-]\d{4})[T ](.+)$/.exec(raw);
  let parsed: number;
  if (dateTimeMatch) {
    const datePart = dateTimeMatch[1];
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
    const dmyMatch = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(datePart);
    const isoDate = dateMatch
      ? datePart
      : dmyMatch
        ? `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`
        : '';
    if (!isoDate || !isValidIsoCalendarDateFast(isoDate)) return null;
    const clock = dateTimeMatch[2].trim().replace(/\s+IST$/i, '');
    parsed = Date.parse(`${isoDate}T${clock}${explicitZone ? '' : '+05:30'}`);
  } else {
    if (!explicitZone) return null;
    parsed = Date.parse(raw);
  }
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Extracts a strict YYYY-MM-DD calendar date from a date/ISO timestamp string.
 * Returns null if undated or invalid (fail-closed PIT guard).
 */
function hasExplicitBridgeTimezone(value: string): boolean {
  return /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(value.trim());
}

function extractBridgeDateOnly(value: string): string | null {
  const raw = value.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(raw);
  if (iso && isValidIsoCalendarDateFast(iso[1])) return iso[1];
  const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})(?:$|T|\s)/.exec(raw);
  if (!dmy) return null;
  const normalized = dmy[3] + '-' + dmy[2] + '-' + dmy[1];
  return isValidIsoCalendarDateFast(normalized) ? normalized : null;
}

/**
 * Bridge timestamps are not guaranteed to be in exchange-local time. Prefer
 * the explicitly UTC field when it carries a zone; otherwise preserve only
 * the calendar date and never invent a clock time.
 */
export function selectBridgePublishedAtRaw(item: Record<string, unknown>): string | null {
  const candidates = [item.publishedAtUtc, item.publishedAt, item.date]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  const explicit = candidates.find(
    (candidate) => hasExplicitBridgeTimezone(candidate) && extractStrictIsoDate(candidate) !== null
  );
  if (explicit) return explicit;
  for (const candidate of candidates) {
    const dateOnly = extractBridgeDateOnly(candidate);
    if (dateOnly) return dateOnly;
  }
  return null;
}

export function extractStrictIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoMatch = /^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(trimmed);
  if (isoMatch) {
    if (!isValidIsoCalendarDateFast(isoMatch[1])) return null;
    const instant = extractPublishedAtDateTime(trimmed);
    if (!instant) return /[T ]\d{2}:\d{2}/.test(trimmed) ? null : isoMatch[1];
    const istCalendarMs = Date.parse(instant) + 330 * 60_000;
    return new Date(istCalendarMs).toISOString().slice(0, 10);
  }
  const instant = extractPublishedAtDateTime(trimmed);
  if (!instant && /[T ]\d{2}:\d{2}/.test(trimmed)) return null;
  const parsedMs = instant ? Date.parse(instant) : Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  const resolvedMs = instant ? parsedMs + 330 * 60_000 : parsedMs;
  const iso = new Date(resolvedMs).toISOString().slice(0, 10);
  return isValidIsoCalendarDateFast(iso) ? iso : null;
}

export function subtractCalendarDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - Math.max(0, days));
  return dt.toISOString().slice(0, 10);
}

export function computeNormalizedTitleHash(title: string): string {
  let normalized = String(title || '').trim();
  // Remove common wire-service prefixes and publisher suffixes so the same
  // event syndicated by different outlets is not counted as multiple catalysts.
  normalized = normalized
    .replace(/^(?:pti|ani|ians|reuters|bloomberg|cnbc|et\s*now|update|breaking|exclusive|just\s*in)\s*[:\-–|]\s*/i, '')
    .replace(/\s+(?:[-|–])\s+(?:economic\s+times|business\s+standard|moneycontrol|livemint|mint|cnbc|ndtv|reuters|pti|financial\s+express|hindu\s+business\s+line|google\s+news).*$/i, '')
    .replace(/\[(?:updated|watch|video|live|exclusive)\]/gi, ' ')
    .replace(/₹/g, ' rs ')
    .replace(/\b(?:rs\.?|inr)\b/gi, ' rs ')
    .replace(/\b(?:crores?|crs?\.?)\b/gi, ' cr ')
    .replace(/%/g, ' pct ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function buildDedupeKey(symbol: string, publishedAt: string, headline: string): string {
  return `${symbol.trim().toUpperCase()}|${publishedAt}|${computeNormalizedTitleHash(headline)}`;
}

export function isSafeHttpUrl(urlStr: string | null | undefined): string | null {
  if (typeof urlStr !== 'string') return null;
  const trimmed = urlStr.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    // Catalyst Desk links are user-openable source references. Require HTTPS and
    // the canonical authority form: no embedded credentials or non-default ports.
    // URL normalizes the default HTTPS port (443) to an empty u.port.
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Validates optional external CATALYST_BRIDGE_JSON_URL (HTTPS only, blocks private/loopback targets).
 */
export function isSafeExternalBridgeUrl(urlStr: string | null | undefined): boolean {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    // Bridge endpoints must use a DNS hostname, not an IP literal. URL normalizes
    // shorthand/hex IPv4 forms, and isIP also catches IPv6 literals.
    if (isIP(host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host) !== 0 || u.username || u.password) {
      return false;
    }
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Deterministic keyword & deal-side classifier (zero LLM / zero technical indicators).
 */
export function classifyCatalystCandidate(
  candidate: RawCatalystCandidate
): { catalystType: CatalystDeskType; sentiment: CatalystDeskSentiment } {
  if (candidate.sourceKind === 'BULK_BLOCK_DEAL') {
    const side = String(candidate.buySell || '').trim().toUpperCase();
    const client = String(candidate.clientName || '').trim();
    if (side === 'BUY' && INSTITUTIONAL_BUYER_RE.test(client)) {
      return { catalystType: 'FII_DII_BUY', sentiment: 'BULLISH' };
    }
    // Deal direction is transaction metadata, not proof of a positive or negative
    // company catalyst. Only a recognized institutional BUY receives bullish sentiment.
    return { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' };
  }

  const combinedText = `${candidate.headline || ''} ${candidate.detail || ''}`.trim();
  // Bridge category hints are unverified upstream opinions, just like Bridge sentiment hints.
  // Only classify Bridge rows from their own headline/detail evidence.
  const catHint = candidate.sourceKind === 'BRIDGE_FEED'
    ? ''
    : String(candidate.categoryHint || '').trim().toUpperCase();
  // Catalyst Bridge sentiment is an unverified upstream opinion, not evidence.
  // Keep headline-derived sentiment classification, but do not let a bare Bridge
  // sentiment hint create NEWS_POS / NEWS_NEG or tilt an otherwise neutral result.
  const sentHint = candidate.sourceKind === 'BRIDGE_FEED'
    ? ''
    : String(candidate.sentimentHint || '').trim().toUpperCase();

  // A cancelled/terminated order must not be promoted to a bullish win, even
  // when an upstream category hint still says ORDER_WIN.
  if (hasCancelledOrderOutcome(combinedText)) {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }

  // Do not trust an upstream ORDER_WIN hint when the headline says the bid/order was not won.
  if (NEGATED_ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }

  // Stock news already carries the negation-aware classification produced by
  // newsIntelligence.ts. Reuse that evidence instead of reclassifying it with
  // the Catalyst Desk's broader keyword rules (e.g. "no fraud" must not become BEARISH).
  const cachedClassification = candidate.sourceKind === 'NEWS_CACHE'
    ? String(candidate.classificationHint || '').trim().toUpperCase()
    : '';
  if (cachedClassification === 'NEGATIVE') {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }
  if (cachedClassification === 'POSITIVE') {
    if (ORDER_WIN_RE.test(combinedText)) return { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' };
    if (EARNINGS_RE.test(combinedText)) return { catalystType: 'EARNINGS', sentiment: 'BULLISH' };
    return { catalystType: 'NEWS_POS', sentiment: 'BULLISH' };
  }
  if (cachedClassification === 'MIXED') {
    return candidate.isRiskAlertHint
      ? { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
      : { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }
  if (cachedClassification === 'UNVERIFIED' || cachedClassification === 'NEUTRAL') {
    return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }

  // Regulatory/legal orders carrying adverse-risk language are not commercial order wins,
  // even if an upstream classifier incorrectly labels them ORDER_WIN.
  if (/\b(?:order|ordered|orders)\b/i.test(combinedText) && BEARISH_RE.test(combinedText)) {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }

  // An upstream ORDER_WIN label is not enough to establish a confirmed award.
  // Neutralize both category and sentiment hints unless the headline itself
  // contains explicit award-action evidence.
  if (catHint === 'ORDER_WIN' && !ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }

  // A pending/expected/awaited LOA is not a confirmed award, even if an
  // upstream cache incorrectly supplies categoryHint=ORDER_WIN.
  if (UNCONFIRMED_AWARD_STATUS_RE.test(combinedText) && !ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }

  // An order-book or pending-order balance is not itself a newly won order.
  // Do not let a broad upstream ORDER_WIN hint promote an existing backlog snapshot.
  if (ORDER_BOOK_STATUS_RE.test(combinedText) && !ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }

  // L1 / lowest-bidder status is a tender-stage milestone, not a confirmed award.
  // An explicit order/contract award elsewhere in the same headline remains eligible.
  if (UNCONFIRMED_TENDER_STATUS_RE.test(combinedText) && !ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
  }

  if (ORDER_WIN_RE.test(combinedText)) {
    return { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' };
  }

  if (
    catHint === 'EARNINGS_RESULTS' ||
    catHint === 'EARNINGS' ||
    EARNINGS_RE.test(combinedText)
  ) {
    let sentiment: CatalystDeskSentiment = 'NEUTRAL';
    if (BEARISH_RE.test(combinedText) || sentHint === 'NEGATIVE' || sentHint === 'BEARISH') {
      sentiment = 'BEARISH';
    } else if (BULLISH_RE.test(combinedText) || sentHint === 'POSITIVE' || sentHint === 'BULLISH') {
      sentiment = 'BULLISH';
    }
    return { catalystType: 'EARNINGS', sentiment };
  }

  if (catHint === 'RISK_ALERT' || BEARISH_RE.test(combinedText)) {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }

  if (
    catHint === 'DIVIDEND_BUYBACK' ||
    catHint === 'M_AND_A_CAPEX' ||
    catHint === 'REGULATORY_FDA' ||
    BULLISH_RE.test(combinedText)
  ) {
    return { catalystType: 'NEWS_POS', sentiment: 'BULLISH' };
  }

  if (sentHint === 'NEGATIVE' || sentHint === 'BEARISH') {
    return { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' };
  }
  if (sentHint === 'POSITIVE' || sentHint === 'BULLISH') {
    return { catalystType: 'NEWS_POS', sentiment: 'BULLISH' };
  }

  return { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' };
}

function resolveCachedNewsSourceVerification(
  item: Record<string, unknown>
): CatalystDeskSourceVerification | undefined {
  if (String(item.kind || '').toUpperCase() !== 'ANNOUNCEMENT') return undefined;

  const source = String(item.source || '').trim().toUpperCase();
  const status = String(item.verificationStatus || '').trim().toUpperCase();
  // Never upgrade an explicit non-official/unverified status.
  if (status && status !== 'OFFICIAL_FILING') return undefined;

  // The source label, explicit exchange field (when present), and URL host
  // must all identify the same exchange. Do not let one field override another.
  const claimsBse = source.includes('BSE');
  const claimsNse = source.includes('NSE');
  if (claimsBse === claimsNse) return undefined;
  const sourceExchange = claimsBse ? 'BSE' : 'NSE';
  const declaredExchange = String(item.exchange || '').trim().toUpperCase();
  if (declaredExchange && declaredExchange !== sourceExchange) return undefined;

  const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
  if (!rawUrl) return undefined;

  try {
    const parsed = new URL(rawUrl);
    // Exchange verification is only valid for the canonical HTTPS authority:
    // reject userinfo and non-default ports even when the hostname looks official.
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port
    ) return undefined;
    const host = parsed.hostname.toLowerCase();
    const isBseHost = host === 'bseindia.com' || host.endsWith('.bseindia.com');
    const isNseArchiveHost = host === 'nsearchives.nseindia.in';
    const isNseHost = host === 'nseindia.com' || host.endsWith('.nseindia.com') || isNseArchiveHost;
    if (sourceExchange === 'BSE' && isBseHost) return 'EXCHANGE_VERIFIED';
    if (sourceExchange === 'NSE' && isNseHost) return 'EXCHANGE_VERIFIED';
  } catch {
    return undefined;
  }

  return undefined;
}

export function resolveCatalystSourceVerification(
  candidate: Pick<RawCatalystCandidate, 'sourceKind' | 'sourceVerificationHint'>
): CatalystDeskSourceVerification {
  if (candidate.sourceVerificationHint) return candidate.sourceVerificationHint;
  switch (candidate.sourceKind) {
    case 'NEWS_CACHE': return 'MEDIA_REPORT';
    case 'OFFLINE_ANNOUNCEMENT': return 'STAGING_HASH_VERIFIED';
    case 'BULK_BLOCK_DEAL': return 'DEAL_DATA';
    case 'BRIDGE_FEED': return 'BRIDGE_UNVERIFIED';
    default: return 'UNVERIFIED';
  }
}

export function matchesFilterType(
  item: Pick<CatalystDeskItem, 'catalystType' | 'sentiment' | 'newsType'>,
  filterType: CatalystDeskFilterType
): boolean {
  switch (filterType) {
    case 'ALL':
      return true;
    case 'ORDER_WIN':
      return item.catalystType === 'ORDER_WIN';
    case 'BULK_BLOCK_DEAL':
      return item.catalystType === 'BULK_BLOCK_DEAL' || item.catalystType === 'FII_DII_BUY';
    case 'FII_DII_BUY':
      return item.catalystType === 'FII_DII_BUY';
    case 'EARNINGS':
      return item.catalystType === 'EARNINGS';
    case 'BULLISH_NEWS':
      return item.sentiment === 'BULLISH' &&
        item.newsType !== 'BULK_DEAL' &&
        item.newsType !== 'BLOCK_DEAL';
    case 'BEARISH_NEWS':
      return item.newsType !== 'BULK_DEAL' &&
        item.newsType !== 'BLOCK_DEAL' &&
        (item.sentiment === 'BEARISH' || item.catalystType === 'NEWS_NEG');
    default:
      return true;
  }
}

function readJsonSafe(filePath: string): unknown | null {
  // These snapshots are written with atomic backups. If the primary is corrupt,
  // keep the last known-good feed instead of silently dropping the entire source.
  for (const candidatePath of [filePath, `${filePath}.bak`]) {
    try {
      if (!fs.existsSync(candidatePath)) continue;
      return JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
    } catch {
      // Try the backup after a corrupt primary; fail closed only when both fail.
    }
  }
  return null;
}

function pickLatestIso(a: string | null, b: string | null): string | null {
  if (!b) return a;
  if (!a) return b;
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (Number.isFinite(ma) && Number.isFinite(mb)) {
    return mb > ma ? b : a;
  }
  return b > a ? b : a;
}

function fmtInrDealHeadline(deal: {
  dealType?: string;
  buySell?: string;
  clientName?: string;
  valueCr?: number | null;
  quantity?: number | null;
  tradePrice?: number | null;
}): string {
  const dtype = String(deal.dealType || 'BULK').toUpperCase();
  const side = String(deal.buySell || '').toUpperCase() || 'TRADE';
  const client = String(deal.clientName || 'Institutional Client').trim();
  const valTxt =
    typeof deal.valueCr === 'number' && Number.isFinite(deal.valueCr) && deal.valueCr > 0
      ? `Rs ${deal.valueCr.toFixed(2)} Cr`
      : typeof deal.quantity === 'number' && Number.isFinite(deal.quantity)
        ? `${deal.quantity.toLocaleString('en-IN')} sh`
        : 'undisclosed value';
  const pxTxt =
    typeof deal.tradePrice === 'number' && Number.isFinite(deal.tradePrice) && deal.tradePrice > 0
      ? ` @ ₹${deal.tradePrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
      : '';
  return `${dtype} ${side}: ${client} (${valTxt}${pxTxt})`;
}

async function fetchBridgeCandidates(params: {
  bridgeUrl: string | null | undefined;
  fetchFn: typeof fetch;
  nowMs: number;
  useCache: boolean;
}): Promise<{
  status: CatalystDeskResponse['sources']['bridgeStatus'];
  items: RawCatalystCandidate[];
}> {
  const rawUrl = typeof params.bridgeUrl === 'string' ? params.bridgeUrl.trim() : '';
  if (!rawUrl) {
    return { status: 'UNCONFIGURED', items: [] };
  }
  if (!isSafeExternalBridgeUrl(rawUrl)) {
    return { status: 'FETCH_FAILED', items: [] };
  }
  if (
    params.useCache &&
    cachedBridge &&
    cachedBridge.url === rawUrl &&
    params.nowMs - cachedBridge.fetchedAtMs < BRIDGE_CACHE_TTL_MS
  ) {
    return {
      status: 'CACHE_HIT',
      items: cachedBridge.items.map((item) => ({ ...item, freshnessHint: 'CACHED_BRIDGE' })),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
  try {
    const res = await params.fetchFn(rawUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      // Do not follow redirects: a public bridge URL must not redirect the server-side
      // request to a private/loopback destination or an unreviewed host.
      redirect: 'error',
      signal: controller.signal,
    });
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return { status: 'NETWORK_BLOCKED_502', items: [] };
    }
    if (!res.ok) {
      return { status: 'FETCH_FAILED', items: [] };
    }
    const payload = await readBoundedBridgeJson(res);
    const payloadRecord = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : null;
    const rawList = Array.isArray(payload)
      ? payload
      : payloadRecord && Array.isArray(payloadRecord.items)
        ? payloadRecord.items
        : payloadRecord && Array.isArray(payloadRecord.rows)
          ? payloadRecord.rows
          : null;
    if (!rawList || rawList.length > MAX_BRIDGE_RAW_ITEMS) {
      return { status: 'FETCH_FAILED', items: [] };
    }

    // HTTP 200 only proves that the endpoint responded. Treat the payload as LIVE
    // only when the bridge itself declares LIVE and supplies a recent generation time.
    const generatedAtRaw = typeof payloadRecord?.generatedAtUtc === 'string'
      ? payloadRecord.generatedAtUtc
      : '';
    const generatedAtMs = generatedAtRaw ? Date.parse(generatedAtRaw) : Number.NaN;
    const payloadAgeMs = params.nowMs - generatedAtMs;
    const payloadDeclaresLive = String(payloadRecord?.freshness || '').trim().toUpperCase() === 'LIVE';
    const bridgePayloadIsLive = payloadDeclaresLive &&
      Number.isFinite(generatedAtMs) &&
      payloadAgeMs >= -MAX_FUTURE_BRIDGE_CLOCK_SKEW_MS &&
      payloadAgeMs <= MAX_LIVE_BRIDGE_PAYLOAD_AGE_MS;

    const items: RawCatalystCandidate[] = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const symbol = String(e.symbol || '').trim().toUpperCase();
      const headline = String(e.headline || e.title || '').trim();
      if (!symbol || !headline) continue;
      items.push({
        symbol,
        companyName: typeof e.companyName === 'string' ? e.companyName.trim() : null,
        publishedAtRaw: selectBridgePublishedAtRaw(e),
        headline,
        detail: typeof e.detail === 'string' ? e.detail.trim() : null,
        source: typeof e.source === 'string' && e.source.trim() ? e.source.trim() : 'Catalyst Bridge Feed',
        sourceKind: 'BRIDGE_FEED',
        exchange: typeof e.exchange === 'string' ? e.exchange.trim().toUpperCase() : null,
        url: typeof e.url === 'string' ? e.url : typeof e.sourceUrl === 'string' ? e.sourceUrl : null,
        categoryHint: typeof e.category === 'string' ? e.category : null,
        sentimentHint: typeof e.sentiment === 'string' ? e.sentiment : null,
        freshnessHint: bridgePayloadIsLive ? 'LIVE' : 'CACHED_BRIDGE',
      });
    }
    if (params.useCache) {
      cachedBridge = { url: rawUrl, fetchedAtMs: params.nowMs, items };
    }
    return { status: bridgePayloadIsLive ? 'OK' : 'STALE_PAYLOAD', items };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const is502Like = /502|ECONNRESET|ECONNREFUSED|ENOTFOUND|abort|timeout|network/i.test(msg);
    return { status: is502Like ? 'NETWORK_BLOCKED_502' : 'FETCH_FAILED', items: [] };
  } finally {
    clearTimeout(timer);
  }
}

export function clearCatalystBridgeCacheForTests(): void {
  cachedBridge = null;
}

function normalizeNewsGroupType(value: unknown): CatalystDeskNewsGroupType | null {
  const normalized = String(value || '').trim().toUpperCase();
  return normalized === 'BULK_DEAL' ||
    normalized === 'BLOCK_DEAL' ||
    normalized === 'ANNOUNCEMENT' ||
    normalized === 'OTHER_NEWS'
    ? normalized
    : null;
}

function resolveNewsGroupType(candidate: RawCatalystCandidate): CatalystDeskNewsGroupType {
  if (candidate.sourceKind === 'BULK_BLOCK_DEAL') {
    const dealType = String(candidate.dealType || '').trim().toUpperCase();
    if (dealType.includes('BLOCK')) return 'BLOCK_DEAL';
    if (dealType.includes('BULK')) return 'BULK_DEAL';
    return 'OTHER_NEWS';
  }
  if (candidate.sourceKind === 'MARKET_ANNOUNCEMENT' || candidate.sourceKind === 'OFFLINE_ANNOUNCEMENT') {
    return 'ANNOUNCEMENT';
  }
  if (
    candidate.sourceKind === 'NEWS_CACHE' &&
    (candidate.newsGroupTypeHint === 'ANNOUNCEMENT' ||
      candidate.sourceVerificationHint === 'EXCHANGE_VERIFIED')
  ) {
    return 'ANNOUNCEMENT';
  }
  return 'OTHER_NEWS';
}

function clusterCatalystItemsByStory(items: CatalystDeskItem[]): CatalystDeskItem[][] {
  const bySymbol = new Map<string, CatalystDeskItem[]>();
  for (const item of items) {
    const group = bySymbol.get(item.symbol) ?? [];
    group.push(item);
    bySymbol.set(item.symbol, group);
  }
  const clusters: CatalystDeskItem[][] = [];
  for (const symbolItems of bySymbol.values()) {
    const ordered = [...symbolItems].sort((a, b) =>
      a.publishedAt.localeCompare(b.publishedAt) || String(a.id ?? '').localeCompare(String(b.id ?? ''))
    );
    const parent = ordered.map((_, index) => index);
    const find = (value: number): number => {
      let current = value;
      while (parent[current] !== current) {
        parent[current] = parent[parent[current]];
        current = parent[current];
      }
      return current;
    };
    const unite = (left: number, right: number) => {
      const rootLeft = find(left);
      const rootRight = find(right);
      if (rootLeft !== rootRight) parent[rootRight] = rootLeft;
    };
    // Compare only nearby publication dates; union-find preserves transitive A~B~C stories.
    for (let i = 0; i < ordered.length; i++) {
      const leftMs = Date.parse(`${ordered[i].publishedAt}T00:00:00Z`);
      for (let j = i + 1; j < ordered.length; j++) {
        const rightMs = Date.parse(`${ordered[j].publishedAt}T00:00:00Z`);
        if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && rightMs - leftMs > 2 * 86_400_000) break;
        if (areHeadlinesDuplicate(ordered[i].headline, ordered[j].headline, ordered[i].publishedAt, ordered[j].publishedAt, 2)) {
          unite(i, j);
        }
      }
    }
    const grouped = new Map<number, CatalystDeskItem[]>();
    ordered.forEach((item, index) => {
      const root = find(index);
      const cluster = grouped.get(root) ?? [];
      cluster.push(item);
      grouped.set(root, cluster);
    });
    clusters.push(...grouped.values());
  }
  return clusters;
}

function compareTrendingRepresentative(a: CatalystDeskItem, b: CatalystDeskItem): number {
  const verificationRank: Record<CatalystDeskSourceVerification, number> = {
    EXCHANGE_VERIFIED: 5, DEAL_DATA: 4, MEDIA_REPORT: 3,
    STAGING_HASH_VERIFIED: 2, BRIDGE_UNVERIFIED: 1, UNVERIFIED: 0,
  };
  const freshnessRank: Record<CatalystDeskFreshness, number> = {
    LIVE: 6, MIXED_LIVE_EOD: 5, CACHED_BRIDGE: 4, MIXED_CACHED: 3,
    EOD_FALLBACK: 2, NETWORK_BLOCKED_502_CACHED_FALLBACK: 1, CACHED_STALE: 0,
  };
  return verificationRank[b.sourceVerification] - verificationRank[a.sourceVerification]
    || freshnessRank[b.freshness] - freshnessRank[a.freshness]
    || b.publishedAt.localeCompare(a.publishedAt)
    || (b.publishedAtDateTime || '').localeCompare(a.publishedAtDateTime || '')
    || (b.detail?.length ?? 0) - (a.detail?.length ?? 0)
    || String(a.id ?? '').localeCompare(String(b.id ?? ''));
}

function getTrendingRankingItems(items: CatalystDeskItem[]): CatalystDeskItem[] {
  const newsItems = items.filter((item) => item.newsType !== 'BULK_DEAL' && item.newsType !== 'BLOCK_DEAL');
  const dealItems = items.filter((item) => item.newsType === 'BULK_DEAL' || item.newsType === 'BLOCK_DEAL');
  const representatives = clusterCatalystItemsByStory(newsItems).map((cluster) =>
    [...cluster].sort(compareTrendingRepresentative)[0]
  );
  return [...dealItems, ...representatives];
}

export function buildCatalystTrendingSummary(
  items: CatalystDeskItem[],
  asOfDate: string
): CatalystTrendingSummary {
  const previousSixStartDate = subtractCalendarDaysIso(asOfDate, 6);
  const companies = new Map<string, CatalystTrendingCompanySummary>();
  const eligibleItems = items.filter((item) =>
    item.publishedAt >= previousSixStartDate
    && item.publishedAt <= asOfDate
    && item.freshness !== 'CACHED_STALE'
  );
  const sourceItemCount = eligibleItems.length;
  const rankingItems = getTrendingRankingItems(eligibleItems);
  for (const item of rankingItems) {
    const isDeal = item.newsType === 'BULK_DEAL' || item.newsType === 'BLOCK_DEAL';
    const row = companies.get(item.symbol) ?? {
      symbol: item.symbol,
      companyName: item.companyName,
      today: 0,
      previousSix: 0,
      newsToday: 0,
      previousSixNews: 0,
      bullish: 0,
      bearish: 0,
      bulk: 0,
      block: 0,
      headlines: [],
      bullishHeadlines: [],
      bearishHeadlines: [],
      bulkHeadlines: [],
      blockHeadlines: [],
    };
    if (item.companyName && !row.companyName) row.companyName = item.companyName;
    if (item.publishedAt === asOfDate) {
      row.today += 1;
      if (isDeal) {
        if (item.newsType === 'BULK_DEAL') {
          row.bulk += 1;
          if (row.bulkHeadlines.length < 2) row.bulkHeadlines.push(item.headline);
        }
        if (item.newsType === 'BLOCK_DEAL') {
          row.block += 1;
          if (row.blockHeadlines.length < 2) row.blockHeadlines.push(item.headline);
        }
      } else {
        row.newsToday += 1;
        if (row.headlines.length < 2) row.headlines.push(item.headline);
        if (item.sentiment === 'BULLISH') {
          row.bullish += 1;
          if (row.bullishHeadlines.length < 2) row.bullishHeadlines.push(item.headline);
        }
        if (item.sentiment === 'BEARISH') {
          row.bearish += 1;
          if (row.bearishHeadlines.length < 2) row.bearishHeadlines.push(item.headline);
        }
      }
    } else {
      row.previousSix += 1;
      if (!isDeal) row.previousSixNews += 1;
    }
    companies.set(item.symbol, row);
  }
  return {
    asOfDate,
    previousSixStartDate,
    sourceItemCount,
    companies: Array.from(companies.values())
      .filter((row) => row.today > 0)
      .sort((a, b) => b.today - a.today || a.symbol.localeCompare(b.symbol)),
  };
}

function buildCatalystDeskGroupSummary(items: CatalystDeskItem[]): CatalystDeskGroupSummary {
  const companies = new Map<string, CatalystDeskGroupSummary['byCompany'][number]>();
  const dates = new Map<string, number>();
  const types = new Map<CatalystDeskNewsGroupType, number>([
    ['BULK_DEAL', 0],
    ['BLOCK_DEAL', 0],
    ['ANNOUNCEMENT', 0],
    ['OTHER_NEWS', 0],
  ]);
  for (const item of items) {
    const existing = companies.get(item.symbol);
    const latestPublishedAt = existing
      ? (item.publishedAtDateTime || item.publishedAt) > existing.latestPublishedAt
        ? item.publishedAtDateTime || item.publishedAt
        : existing.latestPublishedAt
      : item.publishedAtDateTime || item.publishedAt;
    companies.set(item.symbol, {
      symbol: item.symbol,
      companyName: item.companyName || existing?.companyName || null,
      count: (existing?.count ?? 0) + 1,
      latestPublishedAt,
    });
    dates.set(item.publishedAt, (dates.get(item.publishedAt) ?? 0) + 1);
    types.set(item.newsType, (types.get(item.newsType) ?? 0) + 1);
  }
  return {
    byCompany: Array.from(companies.values()).sort((a, b) =>
      b.count - a.count || b.latestPublishedAt.localeCompare(a.latestPublishedAt) || a.symbol.localeCompare(b.symbol)
    ),
    byDate: Array.from(dates, ([date, count]) => ({ date, count })).sort((a, b) => b.date.localeCompare(a.date)),
    byNewsType: Array.from(types, ([type, count]) => ({ type, count })),
  };
}

export async function buildCatalystsDeskFeed(
  options: BuildCatalystsFeedOptions = {}
): Promise<CatalystDeskResponse> {
  const rootDir = options.rootDir ?? process.cwd();
  const nowMs = options.nowMs ?? Date.now();
  // Fixed mixed windows: 7 IST calendar dates for news/announcements and 30 for bulk/block deals.
  const windowDays = 7;
  const dealWindowDays = 30;
  const selectedType = normalizeFilterType(options.type);
  const maxReturnedItems = Math.max(20, Math.min(1000, Math.floor(options.maxReturnedItems ?? 400)));
  const requestedOffset = Number(options.offset ?? 0);
  const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
  const scannerSet = options.scannerPassSymbols ?? new Set<string>();

  // Catalyst Desk dates follow the Indian exchange calendar, not the UTC calendar.
  // Between 00:00 and 05:29 IST, UTC is still on the previous date.
  const defaultTodayIso = new Date(nowMs + 5.5 * 60 * 60_000).toISOString().slice(0, 10);
  const asOfDate =
    extractStrictIsoDate(options.asOfDate) ??
    (isValidIsoCalendarDateFast(defaultTodayIso) ? defaultTodayIso : defaultTodayIso);
  const cutoffDate = subtractCalendarDaysIso(asOfDate, windowDays - 1);
  const dealCutoffDate = subtractCalendarDaysIso(asOfDate, dealWindowDays - 1);

  const candidates: RawCatalystCandidate[] = [];
  const newsCacheSymbolSet = new Set<string>();
  const marketCacheSymbolSet = new Set<string>();
  const bulkBlockDealSymbolSet = new Set<string>();
  let marketAnnouncementShortlistCount: number | null = null;
  let marketAnnouncementScope = 'UNKNOWN';
  let marketAnnouncementSourceStatuses: Array<{ name: string; status: string; count: number }> = [];
  let newsCacheItems = 0;
  let marketAnnouncementItems = 0;
  let offlineAnnouncementItems = 0;
  let bulkBlockDealItems = 0;
  let cacheLatestUtc: string | null = null;

  // 1. Cached Stock News (daily_stock_news_cache.json)
  const newsJson = readJsonSafe(path.join(rootDir, 'data', 'research', 'daily_stock_news_cache.json'));
  if (newsJson && typeof newsJson === 'object' && (newsJson as { entries?: unknown }).entries) {
    const entries = (newsJson as { entries: Record<string, unknown> }).entries;
    for (const [rawSym, rawEntry] of Object.entries(entries)) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Record<string, unknown>;
      const sym = String(entry.symbol || rawSym || '').trim().toUpperCase();
      if (!sym) continue;
      cacheLatestUtc = pickLatestIso(
        cacheLatestUtc,
        typeof entry.fetchedAtUtc === 'string' ? entry.fetchedAtUtc : null
      );
      const companyName = typeof entry.companyName === 'string' ? entry.companyName.trim() : null;
      newsCacheSymbolSet.add(sym);
      const entryItems = Array.isArray(entry.items) ? entry.items : [];
      for (const ni of entryItems) {
        if (!ni || typeof ni !== 'object') continue;
        const nObj = ni as Record<string, unknown>;
        const headline = String(nObj.headline || '').trim();
        if (!headline) continue;
        const detail = typeof nObj.summary === 'string' ? nObj.summary.trim() : '';
        const source = typeof nObj.source === 'string' && nObj.source.trim()
          ? nObj.source.trim()
          : 'Cached Stock News';
        const cachedAssessment = typeof nObj.classification === 'string'
          ? null
          : classifyNewsHeadline(`${headline} ${detail}`, {
              source,
              kind: String(nObj.kind || '').toUpperCase() === 'ANNOUNCEMENT' ? 'ANNOUNCEMENT' : 'NEWS',
            });
        candidates.push({
          symbol: sym,
          companyName,
          publishedAtRaw:
            typeof nObj.publishedAtUtc === 'string'
              ? nObj.publishedAtUtc
              : typeof nObj.publishedAt === 'string'
                ? nObj.publishedAt
                : typeof nObj.dateIso === 'string'
                  ? nObj.dateIso
                  : null,
          headline,
          detail: detail || null,
          source,
          sourceKind: 'NEWS_CACHE',
          freshnessHint: resolveLocalSnapshotFreshness(
            typeof nObj.fetchedAtUtc === 'string' ? nObj.fetchedAtUtc : entry.fetchedAtUtc,
            nowMs
          ),
          sourceVerificationHint: resolveCachedNewsSourceVerification(nObj),
          classificationHint: typeof nObj.classification === 'string' ? nObj.classification : cachedAssessment?.classification,
          isRiskAlertHint: nObj.isRiskAlert === true || cachedAssessment?.isRiskAlert === true,
          negatedRiskClearedHint: nObj.negatedRiskCleared === true || cachedAssessment?.negatedRiskCleared === true,
          exchange: String(nObj.source || '').toUpperCase().includes('BSE')
            ? 'BSE'
            : String(nObj.source || '').toUpperCase().includes('NSE')
              ? 'NSE'
              : null,
          url: typeof nObj.url === 'string' ? nObj.url : null,
          sentimentHint: typeof nObj.sentiment === 'string' ? nObj.sentiment : null,
        });
        newsCacheItems++;
      }
    }
  }

  // 2. Market Announcements Cache (market_announcements_cache.json)
  const annJson = readJsonSafe(path.join(rootDir, 'data', 'research', 'market_announcements_cache.json'));
  if (annJson && typeof annJson === 'object') {
    const annObj = annJson as Record<string, unknown>;
    const sourceMeta = annObj.sourceMeta && typeof annObj.sourceMeta === 'object'
      ? annObj.sourceMeta as Record<string, unknown>
      : null;
    const rawSourceStatuses = Array.isArray(annObj.sources) ? annObj.sources : [];
    marketAnnouncementSourceStatuses = rawSourceStatuses
      .filter((source): source is Record<string, unknown> => Boolean(source && typeof source === 'object'))
      .map((source) => ({
        name: String(source.name || 'Unknown source'),
        status: String(source.status || 'UNKNOWN'),
        count: Number.isFinite(Number(source.count)) ? Number(source.count) : 0,
      }));
    marketAnnouncementShortlistCount = Number.isFinite(Number(sourceMeta?.shortlistCount))
      ? Number(sourceMeta?.shortlistCount)
      : null;
    marketAnnouncementScope = String(sourceMeta?.scope || 'UNKNOWN');
    cacheLatestUtc = pickLatestIso(
      cacheLatestUtc,
      typeof annObj.fetchedAtUtc === 'string' ? annObj.fetchedAtUtc : null
    );
    const announcementFreshness = resolveLocalSnapshotFreshness(annObj.fetchedAtUtc, nowMs);
    const annItems = Array.isArray(annObj.items) ? annObj.items : [];
    for (const ai of annItems) {
      if (!ai || typeof ai !== 'object') continue;
      const a = ai as Record<string, unknown>;
      const sym = String(a.symbol || '').trim().toUpperCase();
      const headline = String(a.headline || '').trim();
      if (!sym || !headline) continue;
      const rawSource = String(a.source || '').trim().toUpperCase();
      const isBulkBlockCacheRow = rawSource === 'BULK_BLOCK_CACHE';
      const isMediaRssRow = rawSource === 'RSS_NEWS';
      if (!isBulkBlockCacheRow) marketCacheSymbolSet.add(sym);
      const dealSideMatch = /^(?:BULK|BLOCK)\s+(BUY|SELL|UNVERIFIED)\s*:/i.exec(headline);
      const dealTypeMatch = /\b(BULK|BLOCK)\b/i.exec(headline);
      const detail = typeof a.detail === 'string' ? a.detail.trim() : '';
      const mediaAssessment = isMediaRssRow
        ? classifyNewsHeadline(`${headline} ${detail}`, { source: 'Financial RSS', kind: 'NEWS' })
        : null;
      const dealExchangeMatch = /\b(NSE|BSE)\s+(?:BULK|BLOCK)\s+deal\b/i.exec(detail);
      const dealClientMatch = /^(?:BULK|BLOCK)\s+(?:BUY|SELL|UNVERIFIED)\s*:\s*(.*?)\s+₹/i.exec(headline);
      const dealValueMatch = /₹\s*([\d,]+(?:\.\d+)?)\s*Cr\b/i.exec(headline);
      const dealTapeMatch = /\(([\d,]+)\s*@\s*([\d,.]+)\)/.exec(
        typeof a.detail === 'string' ? a.detail : ''
      );
      candidates.push({
        symbol: sym,
        companyName: typeof a.companyName === 'string' ? a.companyName.trim() : null,
        publishedAtRaw:
          typeof a.publishedAtUtc === 'string'
            ? a.publishedAtUtc
            : typeof a.dateIso === 'string'
              ? a.dateIso
              : typeof a.publishedAt === 'string'
                ? a.publishedAt
                : null,
        headline,
        detail: detail || null,
        source: isBulkBlockCacheRow
          ? [dealExchangeMatch?.[1]?.toUpperCase() ?? 'Exchange', dealTypeMatch?.[1]?.toUpperCase() ?? 'BULK', 'Deal'].join(' ')
          : typeof a.source === 'string' && a.source.trim()
            ? a.source.trim()
            : typeof a.exchange === 'string'
              ? a.exchange.toUpperCase() + ' Filing'
              : 'Exchange Filing',
        // Curated RSS rows in this snapshot are media reports, not exchange announcements.
        sourceKind: isBulkBlockCacheRow
          ? 'BULK_BLOCK_DEAL'
          : isMediaRssRow
            ? 'NEWS_CACHE'
            : 'MARKET_ANNOUNCEMENT',
        freshnessHint: announcementFreshness,
        sourceVerificationHint: isBulkBlockCacheRow
          ? 'DEAL_DATA'
          : a.verified === true
            ? resolveCachedNewsSourceVerification({
                kind: 'ANNOUNCEMENT',
                source: typeof a.source === 'string' ? a.source : String(a.exchange || ''),
                exchange: typeof a.exchange === 'string' ? a.exchange : '',
                url: typeof a.url === 'string'
                  ? a.url
                  : typeof a.attachmentUrl === 'string'
                    ? a.attachmentUrl
                    : null,
              }) ?? 'UNVERIFIED'
            : a.verified === false
              ? 'MEDIA_REPORT'
              : 'UNVERIFIED',
        exchange: isBulkBlockCacheRow
          ? dealExchangeMatch?.[1]?.toUpperCase() ?? null
          : typeof a.exchange === 'string' ? a.exchange.trim().toUpperCase() : null,
        url: typeof a.url === 'string' ? a.url : typeof a.attachmentUrl === 'string' ? a.attachmentUrl : null,
        dealType: isBulkBlockCacheRow ? dealTypeMatch?.[1]?.toUpperCase() ?? 'BULK' : null,
        buySell: isBulkBlockCacheRow ? dealSideMatch?.[1]?.toUpperCase() ?? 'UNVERIFIED' : null,
        clientName: isBulkBlockCacheRow ? dealClientMatch?.[1]?.trim() ?? '' : null,
        valueCr: isBulkBlockCacheRow && dealValueMatch
          ? Number(dealValueMatch[1].replace(/,/g, ''))
          : null,
        quantity: isBulkBlockCacheRow && dealTapeMatch
          ? Number(dealTapeMatch[1].replace(/,/g, ''))
          : null,
        tradePrice: isBulkBlockCacheRow && dealTapeMatch
          ? Number(dealTapeMatch[2].replace(/,/g, ''))
          : null,
        categoryHint: isBulkBlockCacheRow || isMediaRssRow ? null : typeof a.category === 'string' ? a.category : null,
        sentimentHint: isBulkBlockCacheRow ? null : typeof a.sentiment === 'string' ? a.sentiment : null,
        classificationHint: mediaAssessment?.classification ?? (typeof a.classification === 'string' ? a.classification : null),
        isRiskAlertHint: mediaAssessment?.isRiskAlert ?? (a.isRiskAlert === true),
        negatedRiskClearedHint: mediaAssessment?.negatedRiskCleared ?? (a.negatedRiskCleared === true),
      });
      marketAnnouncementItems++;
    }
  }

  // 3. Validated offline_announcements_import.json. Consume only the validator's
  // complete accepted set; never re-read rejected rows from the raw staging file.
  const offlinePath = path.join(rootDir, 'data', 'staging', 'offline_announcements_import.json');
  if (fs.existsSync(offlinePath)) {
    const validated = validateOfflineAnnouncementsImport(offlinePath, { nowMs });
    if (validated.status === 'VALID' && validated.sha256Valid === true) {
      const offlineFreshness = resolveLocalSnapshotFreshness(validated.asOfUtc, nowMs, true);
      for (const row of validated.acceptedRows) {
        const filingId = row.filingId;
        const sym = row.symbol;
        const headline = row.headline;
        const pubRaw = row.publishedAtUtc;
        const sourceUrl = row.sourceUrl;
        const exchange = row.exchange;
        candidates.push({
          symbol: sym,
          companyName: null,
          publishedAtRaw: pubRaw,
          headline,
          detail: `${exchange} staged offline filing (${filingId})`,
          source: `${exchange} Offline Staging (SHA-256 Verified)`,
          sourceKind: 'OFFLINE_ANNOUNCEMENT',
          freshnessHint: offlineFreshness,
          exchange,
          url: sourceUrl,
          categoryHint: row.category,
        });
        offlineAnnouncementItems++;
      }
    }
  }

  // 4. 30D Bulk & Block Deals (bulk_block_deals_30d.json)
  const bulkJson = readJsonSafe(path.join(rootDir, 'data', 'research', 'bulk_block_deals_30d.json'));
  if (bulkJson && typeof bulkJson === 'object') {
    const bObj = bulkJson as Record<string, unknown>;
    cacheLatestUtc = pickLatestIso(
      cacheLatestUtc,
      typeof bObj.lastSyncedUtc === 'string' ? bObj.lastSyncedUtc : null
    );
    const dealFreshness = resolveLocalSnapshotFreshness(bObj.lastSyncedUtc, nowMs);
    const deals = Array.isArray(bObj.deals) ? bObj.deals : [];
    for (const d of deals) {
      if (!d || typeof d !== 'object') continue;
      const deal = d as Record<string, unknown>;
      const sym = String(deal.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      bulkBlockDealSymbolSet.add(sym);
      const dealType = typeof deal.dealType === 'string' ? deal.dealType.toUpperCase() : 'BULK';
      const buySell = typeof deal.buySell === 'string' ? deal.buySell.toUpperCase() : '';
      const clientName = typeof deal.clientName === 'string' ? deal.clientName.trim() : 'Unknown Client';
      const valueCr = typeof deal.valueCr === 'number' && Number.isFinite(deal.valueCr) ? deal.valueCr : null;
      const quantity = typeof deal.quantity === 'number' && Number.isFinite(deal.quantity) ? deal.quantity : null;
      const tradePrice =
        typeof deal.tradePrice === 'number' && Number.isFinite(deal.tradePrice) ? deal.tradePrice : null;

      candidates.push({
        symbol: sym,
        companyName: null,
        publishedAtRaw: typeof deal.date === 'string' ? deal.date : null,
        headline: fmtInrDealHeadline({ dealType, buySell, clientName, valueCr, quantity, tradePrice }),
        detail: `${typeof deal.exchange === 'string' ? deal.exchange.toUpperCase() : 'NSE'} ${dealType} deal`,
        source: `${typeof deal.exchange === 'string' ? deal.exchange.toUpperCase() : 'NSE'} ${dealType} Deal`,
        sourceKind: 'BULK_BLOCK_DEAL',
        freshnessHint: dealFreshness,
        exchange: typeof deal.exchange === 'string' ? deal.exchange.trim().toUpperCase() : 'NSE',
        url: null,
        dealType,
        buySell,
        clientName,
        valueCr,
        quantity,
        tradePrice,
      });
      bulkBlockDealItems++;
    }
  }

  // 5. Optional external Bridge JSON URL (CATALYST_BRIDGE_JSON_URL)
  const bridgeUrl =
    options.bridgeUrl !== undefined ? options.bridgeUrl : process.env.CATALYST_BRIDGE_JSON_URL;
  const bridgeResult = await fetchBridgeCandidates({
    bridgeUrl,
    fetchFn: options.fetchFn ?? fetch,
    nowMs,
    useCache: options.useBridgeCache ?? true,
  });
  for (const bi of bridgeResult.items) {
    candidates.push(bi);
  }

  // Determine honest overall freshness (NEVER report stale/cached data as LIVE)
  let overallFreshness: CatalystDeskFreshness;
  let freshnessReason: string;
  const hasLiveBridge = bridgeResult.status === 'OK' && bridgeResult.items.length > 0;
  const hasCachedBridge =
    (bridgeResult.status === 'CACHE_HIT' || bridgeResult.status === 'STALE_PAYLOAD') &&
    bridgeResult.items.length > 0;
  const localCandidateCount = Math.max(0, candidates.length - bridgeResult.items.length);
  const localFreshness: CatalystDeskFreshness = candidates
    .filter((candidate) => candidate.sourceKind !== 'BRIDGE_FEED')
    .some((candidate) => candidate.freshnessHint === 'CACHED_STALE')
      ? 'CACHED_STALE'
      : 'EOD_FALLBACK';

  if (hasLiveBridge && localCandidateCount > 0) {
    // A live bridge response must never make separately cached local rows appear live.
    overallFreshness = 'MIXED_LIVE_EOD';
    freshnessReason =
      `Live bridge active (${bridgeResult.items.length} live rows); ${localCandidateCount} local cached rows are marked ${localFreshness}.`;
  } else if (hasLiveBridge) {
    overallFreshness = 'LIVE';
    freshnessReason = `Live bridge feed active (${bridgeResult.items.length} live rows; no local cached rows merged).`;
  } else if (hasCachedBridge && localCandidateCount > 0) {
    overallFreshness = 'MIXED_CACHED';
    const bridgeDescription = bridgeResult.status === 'STALE_PAYLOAD'
      ? 'Bridge payload freshness metadata is missing, stale, or not LIVE'
      : 'Bridge in-memory cache reused';
    freshnessReason =
      `${bridgeDescription} (${bridgeResult.items.length} cached rows); ${localCandidateCount} local rows are marked ${localFreshness}. No live bridge payload was verified for this response.`;
  } else if (hasCachedBridge) {
    overallFreshness = 'CACHED_BRIDGE';
    freshnessReason = bridgeResult.status === 'STALE_PAYLOAD'
      ? `Bridge responded, but its payload freshness metadata is missing, stale, or not LIVE (${bridgeResult.items.length} rows). Treating it as cached, not LIVE.`
      : `Bridge cache reused (${bridgeResult.items.length} rows). No live bridge request completed for this response.`;
  } else if (bridgeResult.status === 'NETWORK_BLOCKED_502') {
    overallFreshness = 'NETWORK_BLOCKED_502_CACHED_FALLBACK';
    freshnessReason = 'External catalyst bridge unreachable (502/network blocked) — serving PIT-verified local cache.';
  } else if (bridgeResult.status === 'FETCH_FAILED') {
    overallFreshness = 'CACHED_STALE';
    freshnessReason = 'External catalyst bridge returned invalid/failed response — serving cached local fallback.';
  } else if (localFreshness === 'CACHED_STALE') {
    overallFreshness = 'CACHED_STALE';
    freshnessReason = 'At least one local source cache is older than 24 hours or has missing/invalid freshness metadata (no live bridge configured).';
  } else {
    overallFreshness = 'EOD_FALLBACK';
    freshnessReason = cacheLatestUtc
      ? `Serving cached EOD news, exchange filings, and bulk/block deals (synced ${cacheLatestUtc.slice(0, 16).replace('T', ' ')} UTC).`
      : 'Serving local cached EOD catalyst sources (no live bridge configured).';
  }

  // Strict point-in-time guard + date window. Similar rows are retained for display.
  let pitExcludedCount = 0;
  let candidateIndex = 0;
  const allItems: CatalystDeskItem[] = [];

  for (const cand of candidates) {
    const symbol = String(cand.symbol || '').trim().toUpperCase();
    const headline = String(cand.headline || '').trim();
    if (!symbol || !headline) {
      pitExcludedCount++;
      continue;
    }
    const publishedAt = extractStrictIsoDate(cand.publishedAtRaw);
    const publishedAtDateTime = extractPublishedAtDateTime(cand.publishedAtRaw);
    const publishedAtInstantMs = publishedAtDateTime ? Date.parse(publishedAtDateTime) : null;
    if (
      !publishedAt ||
      publishedAt > asOfDate ||
      (publishedAtInstantMs !== null && publishedAtInstantMs > nowMs)
    ) {
      // Fail-closed: exclude undated, future-calendar-date, and future-instant items.
      pitExcludedCount++;
      continue;
    }
    const candidateCutoffDate = cand.sourceKind === 'BULK_BLOCK_DEAL' ? dealCutoffDate : cutoffDate;
    if (publishedAt < candidateCutoffDate) {
      continue;
    }
    const dedupeKey = buildDedupeKey(symbol, publishedAt, headline);
    const uniqueItemId = `${dedupeKey}|${cand.sourceKind}|${candidateIndex++}`;
    const { catalystType, sentiment } = classifyCatalystCandidate(cand);
    const scannerStatus: CatalystDeskScannerStatus = scannerSet.has(symbol)
      ? 'SCANNER_PASS'
      : 'NOT_IN_SCANNER';
    const itemFreshness: CatalystDeskFreshness =
      cand.freshnessHint === 'LIVE'
        ? 'LIVE'
        : cand.freshnessHint === 'CACHED_BRIDGE'
          ? 'CACHED_BRIDGE'
          : cand.freshnessHint === 'CACHED_STALE' || cand.freshnessHint === 'EOD_FALLBACK'
            ? cand.freshnessHint
            : bridgeResult.status === 'NETWORK_BLOCKED_502'
              ? overallFreshness
              : hasLiveBridge || hasCachedBridge
                ? localFreshness
                : overallFreshness;

    allItems.push({
      id: uniqueItemId,
      symbol,
      companyName: cand.companyName ?? options.companyNameBySymbol?.get(symbol) ?? null,
      publishedAt,
      publishedAtDateTime,
      similarNews: false,
      headline,
      detail: cand.detail ?? null,
      source: cand.source,
      sourceKind: cand.sourceKind,
      sourceVerification: resolveCatalystSourceVerification(cand),
      exchange: cand.exchange ?? null,
      url: isSafeHttpUrl(cand.url),
      catalystType,
      newsType: resolveNewsGroupType(cand),
      sentiment,
      freshness: itemFreshness,
      scannerStatus,
      dealMeta:
        cand.sourceKind === 'BULK_BLOCK_DEAL'
          ? {
              dealType: cand.dealType ?? 'BULK',
              buySell: cand.buySell ?? '',
              clientName: cand.clientName ?? '',
              valueCr: cand.valueCr ?? null,
              quantity: cand.quantity ?? null,
              tradePrice: cand.tradePrice ?? null,
            }
          : null,
    });
  }

  // Keep every source row visible. Mark every item in a connected story cluster.
  for (const cluster of clusterCatalystItemsByStory(allItems)) {
    if (cluster.length > 1) cluster.forEach((item) => { item.similarNews = true; });
  }
  const similarNewsCount = allItems.filter((item) => item.similarNews).length;

  // Sort newest-first by IST calendar date and, when supplied, the exact publication instant.
  // Date-only records follow timestamped records for that same day; type priority is the final tie-breaker.
  const typePriority: Record<CatalystDeskType, number> = {
    ORDER_WIN: 1,
    FII_DII_BUY: 2,
    EARNINGS: 3,
    NEWS_NEG: 4,
    BULK_BLOCK_DEAL: 5,
    NEWS_POS: 6,
    ANNOUNCEMENT: 7,
  };
  allItems.sort((a, b) => {
    if (a.publishedAt !== b.publishedAt) return b.publishedAt.localeCompare(a.publishedAt);
    const aTime = a.publishedAtDateTime ? Date.parse(a.publishedAtDateTime) : null;
    const bTime = b.publishedAtDateTime ? Date.parse(b.publishedAtDateTime) : null;
    if (aTime !== null && bTime !== null && aTime !== bTime) return bTime - aTime;
    if (aTime !== null && bTime === null) return -1;
    if (aTime === null && bTime !== null) return 1;
    const pDiff = typePriority[a.catalystType] - typePriority[b.catalystType];
    if (pDiff !== 0) return pDiff;
    const symbolDiff = a.symbol.localeCompare(b.symbol);
    if (symbolDiff !== 0) return symbolDiff;
    // Stable final ordering for same-symbol items sharing the same publication instant/type.
    const headlineDiff = a.headline.localeCompare(b.headline);
    if (headlineDiff !== 0) return headlineDiff;
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });

  const groupSummary = buildCatalystDeskGroupSummary(allItems);
  // Compute discovery rankings from all available PIT-valid feed rows before pagination.
  // Similar rows remain visible and are counted as source rows; they are not silently removed.
  const trendingSummary = buildCatalystTrendingSummary(allItems, asOfDate);

  // Summary counts across the full PIT-valid source-row window (never hides NOT_IN_SCANNER).
  const counts: CatalystDeskResponse['counts'] = {
    all: allItems.length,
    orderWin: 0,
    bulkBlockDeal: 0,
    fiiDiiBuy: 0,
    earnings: 0,
    newsPos: 0,
    newsNeg: 0,
    announcement: 0,
    bullish: 0,
    bearish: 0,
    neutral: 0,
    scannerPass: 0,
    notInScanner: 0,
  };
  for (const it of allItems) {
    if (it.catalystType === 'ORDER_WIN') counts.orderWin++;
    else if (it.catalystType === 'BULK_BLOCK_DEAL') counts.bulkBlockDeal++;
    else if (it.catalystType === 'FII_DII_BUY') counts.fiiDiiBuy++;
    else if (it.catalystType === 'EARNINGS') counts.earnings++;
    else if (it.catalystType === 'NEWS_POS') counts.newsPos++;
    else if (it.catalystType === 'NEWS_NEG') counts.newsNeg++;
    else counts.announcement++;

    const isDealRow = it.newsType === 'BULK_DEAL' || it.newsType === 'BLOCK_DEAL';
    if (!isDealRow) {
      if (it.sentiment === 'BULLISH') counts.bullish++;
      else if (it.sentiment === 'BEARISH') counts.bearish++;
      else counts.neutral++;
    }

    if (it.scannerStatus === 'SCANNER_PASS') counts.scannerPass++;
    else counts.notInScanner++;
  }

  const symbolFilter = String(options.symbol || '').trim().toUpperCase();
  const dateFilter = options.date ? extractStrictIsoDate(options.date) : null;
  const newsTypeFilter = normalizeNewsGroupType(options.newsType);
  const matched = allItems.filter((it) =>
    matchesFilterType(it, selectedType) &&
    (!symbolFilter || it.symbol === symbolFilter) &&
    (!dateFilter || it.publishedAt === dateFilter) &&
    (!newsTypeFilter || it.newsType === newsTypeFilter)
  );
  const returned = matched.slice(offset, offset + maxReturnedItems);

  return {
    readOnly: true,
    zeroTechnicalFilters: true,
    asOfDate,
    windowDays,
    cutoffDate,
    dealWindowDays,
    dealCutoffDate,
    selectedType,
    freshness: overallFreshness,
    freshnessReason,
    hinglishNote: HINGLISH_DESK_NOTE,
    totalBeforeTypeFilter: allItems.length,
    totalMatched: matched.length,
    returnedCount: returned.length,
    offset,
    hasMore: offset + returned.length < matched.length,
    truncated: offset + returned.length < matched.length,
    dedupedOutCount: 0,
    similarNewsCount,
    pitExcludedCount,
    counts,
    groupSummary,
    trendingSummary,
    sources: {
      newsCacheItems,
      newsCacheSymbols: newsCacheSymbolSet.size,
      marketAnnouncementItems,
      marketCacheSymbols: marketCacheSymbolSet.size,
      marketAnnouncementShortlistCount,
      marketAnnouncementScope,
      marketAnnouncementSourceStatuses,
      offlineAnnouncementItems,
      bulkBlockDealItems,
      bulkBlockDealSymbols: bulkBlockDealSymbolSet.size,
      bridgeItems: bridgeResult.items.length,
      bridgeStatus: bridgeResult.status,
      cacheLatestUtc,
    },
    items: returned,
  };
}
