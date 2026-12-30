import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NSEClient } from 'nse-bse-api';
import type {
  AnnouncementSourceMeta,
  BulkBlockDealItem,
  CorporateAnnouncementItem,
  MarketAnnouncementItem,
  MarketAnnouncementsResponse,
  RadarLogbookEntry,
  ScreenerRow,
  StockNewsItem,
  SwingRadarItem,
} from '../src/types/trading.ts';
import type { InstitutionalFootprintRecord } from '../src/types/institutionalFootprint.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { toIstDateIso } from './liveFetcher.ts';
import { resolveReadOnlyTickerAlias } from './catalystSidecar.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_MAX_SHORTLIST_SYMBOLS = 250;
export const DEFAULT_FETCH_TIMEOUT_MS = 9000;
export const DEFAULT_BREAKER_THRESHOLD = 2;
export const DEFAULT_BREAKER_COOLDOWN_MS = 15 * 60 * 1000;

export const CURATED_RSS_FEEDS = [
  {
    name: 'Economic Times Markets',
    url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms',
  },
  {
    name: 'Business Standard Markets',
    url: 'https://www.business-standard.com/rss/markets-106.rss',
  },
  {
    name: 'LiveMint Markets',
    url: 'https://www.livemint.com/rss/markets',
  },
  {
    name: 'Moneycontrol Market Reports',
    url: 'https://www.moneycontrol.com/rss/marketreports.xml',
  },
  {
    name: 'RBI Press Releases',
    url: 'https://www.rbi.org.in/pressreleases_rss.xml',
  },
] as const;

export type ShortlistCatalystType =
  | 'ORDER_WIN'
  | 'EARNINGS_BEAT'
  | 'DIVIDEND_SPLIT'
  | 'REGULATORY_APPROVAL'
  | 'MACRO_POLICY'
  | 'BULK_BLOCK_DEAL'
  | 'NEGATIVE_RISK'
  | 'GENERAL';

export interface StructuredCatalystItem {
  id: string;
  symbol: string;
  headline: string;
  detail: string;
  catalystType: ShortlistCatalystType;
  polarity: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  eventAgeHours: number | null;
  event_age_hours: number | null;
  verified: boolean;
  source: string;
  sourceTier: 'NSE_ANNOUNCEMENTS' | 'BULK_BLOCK_CACHE' | 'CURATED_RSS' | 'BSE_ANNOUNCEMENTS' | 'STOCK_NEWS';
  publishedAtUtc: string | null;
  attachmentUrl: string | null;
}

export interface ShortlistFallbackChainResult {
  sourceMeta: AnnouncementSourceMeta;
  items: StructuredCatalystItem[];
  nseRawCount: number;
  bulkFallbackCount: number;
  rssFallbackCount: number;
  pitFilteredOutCount: number;
  dedupedOutCount: number;
}

const POSITIVE_KEYWORDS =
  /\b(order\s+win|contract|award|approved|approval|dividend|split|buyback|expansion|revenue\s+jumps|net\s+profit\s+surges|mou|jv|acquisition)\b/i;
const NEGATIVE_KEYWORDS =
  /\b(default|sebi\s+notice|penalty|fraud|cbi|ed\s+raid|insolvency|nclt|adverse|resignation|resign|probe|warning|red[\s-]?flag)\b/i;
const MACRO_KEYWORDS =
  /\b(rbi|repo\s+rate|inflation|cpi|wpi|fiscal\s+deficit|gdp|monetary\s+policy|crr|slr)\b/i;

const OFFICIAL_VERIFIED_SOURCES =
  /^(NSE_FILING|BSE_FILING|NSE_ANNOUNCEMENT|BSE_ANNOUNCEMENT|NSE\s+CORPORATE|BSE\s+CORPORATE|RBI\s+OFFICIAL|BULK_BLOCK_VERIFIED)/i;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function parseCatalystDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? raw : null;
  }
  const s = String(raw).trim();
  if (!s) return null;

  // Date-only YYYY-MM-DD -> treat as EOD 15:30 IST (10:00 UTC) unless timestamp provided
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [yy, mm, dd] = s.split('-').map(Number);
    const utcMs = Date.UTC(yy, mm - 1, dd, 15, 30, 0) - IST_OFFSET_MS;
    const d = new Date(utcMs);
    return Number.isFinite(d.getTime()) ? d : null;
  }

  // Format: "2026-12-22 11:01 IST" or "2026-12-22 11:01:30 +05:30"
  const ymdIstMatch = s.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(?:IST|\+05:?30)$/i
  );
  if (ymdIstMatch) {
    const utcMs =
      Date.UTC(
        Number(ymdIstMatch[1]),
        Number(ymdIstMatch[2]) - 1,
        Number(ymdIstMatch[3]),
        Number(ymdIstMatch[4] ?? 15),
        Number(ymdIstMatch[5] ?? 30),
        Number(ymdIstMatch[6] ?? 0)
      ) - IST_OFFSET_MS;
    const d = new Date(utcMs);
    return Number.isFinite(d.getTime()) ? d : null;
  }

  // Format: "13-Dec-2026 17:45:12" or "13-Dec-2026 17:45" (IST)
  const nseMatch = s.match(
    /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (nseMatch) {
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const mon = months[nseMatch[2].toLowerCase()];
    if (mon !== undefined) {
      const utcMs =
        Date.UTC(
          Number(nseMatch[3]),
          mon,
          Number(nseMatch[1]),
          Number(nseMatch[4] ?? 12),
          Number(nseMatch[5] ?? 0),
          Number(nseMatch[6] ?? 0)
        ) - IST_OFFSET_MS;
      const d = new Date(utcMs);
      return Number.isFinite(d.getTime()) ? d : null;
    }
  }

  const slashMatch = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (slashMatch) {
    const utcMs =
      Date.UTC(
        Number(slashMatch[3]),
        Number(slashMatch[2]) - 1,
        Number(slashMatch[1]),
        Number(slashMatch[4] ?? 12),
        Number(slashMatch[5] ?? 0),
        Number(slashMatch[6] ?? 0)
      ) - IST_OFFSET_MS;
    const d = new Date(utcMs);
    return Number.isFinite(d.getTime()) ? d : null;
  }

  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return new Date(parsed);
  }
  return null;
}

/**
 * Enforces Point-In-Time (PIT) safety: publishedAt <= asOfDate.
 * Missing or unparseable timestamps fail closed (return false) when asOfDate is specified.
 */
export function isPublishedOnOrBeforeAsOfDate(
  publishedAt: string | Date | null | undefined,
  asOfDate: string | null | undefined
): boolean {
  const cutoff = (asOfDate || '').trim();
  if (!cutoff) return true;

  const pubDate = parseCatalystDate(publishedAt);
  if (!pubDate) return false;

  if (/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
    const pubIstDate = toIstDateIso(pubDate);
    return pubIstDate <= cutoff;
  }

  const cutoffMs = Date.parse(cutoff);
  if (!Number.isFinite(cutoffMs)) return false;
  return pubDate.getTime() <= cutoffMs;
}

/**
 * Computes event_age_hours without zero/default coercion. Returns null when publishedAt is unavailable.
 */
export function computeEventAgeHours(
  publishedAt: string | Date | null | undefined,
  referenceNow: Date | number = Date.now()
): number | null {
  const pubDate = parseCatalystDate(publishedAt);
  if (!pubDate) return null;
  const refMs = typeof referenceNow === 'number' ? referenceNow : referenceNow.getTime();
  if (!Number.isFinite(refMs)) return null;
  const diffHours = (refMs - pubDate.getTime()) / 3600_000;
  if (!Number.isFinite(diffHours)) return null;
  return Number(Math.max(0, diffHours).toFixed(2));
}

export function buildShortlistCatalystId(
  sourceTier: string,
  symbol: string,
  headline: string,
  publishedAtUtc: string | null
): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${sourceTier}|${symbol}|${headline}|${publishedAtUtc ?? 'NONE'}`)
    .digest('hex')
    .slice(0, 16);
  return `${sourceTier}_${hash}`;
}

export function normalizeCatalystItem(
  symbol: string,
  headline: string,
  source: string,
  publishedAtUtc?: string | null,
  options?: {
    verified?: boolean;
    detail?: string;
    attachmentUrl?: string | null;
    referenceNow?: Date | number;
    sourceTier?: StructuredCatalystItem['sourceTier'];
    catalystTypeOverride?: ShortlistCatalystType;
    polarityOverride?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  }
): StructuredCatalystItem {
  const sym = resolveReadOnlyTickerAlias(symbol, headline) ?? symbol.trim().toUpperCase();
  const text = (headline || '').trim();
  const detail = (options?.detail || '').trim();
  const combinedLower = `${text} ${detail}`.toLowerCase();

  let catalystType: ShortlistCatalystType = options?.catalystTypeOverride ?? 'GENERAL';
  let polarity: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' = options?.polarityOverride ?? 'NEUTRAL';

  if (!options?.catalystTypeOverride) {
    if (NEGATIVE_KEYWORDS.test(combinedLower)) {
      catalystType = 'NEGATIVE_RISK';
      polarity = 'NEGATIVE';
    } else if (MACRO_KEYWORDS.test(combinedLower)) {
      catalystType = 'MACRO_POLICY';
      polarity = 'POSITIVE';
    } else if (/\b(order\s+win|contract|award|mou|jv)\b/i.test(combinedLower)) {
      catalystType = 'ORDER_WIN';
      polarity = 'POSITIVE';
    } else if (/\b(approval|approved|fda|usfda)\b/i.test(combinedLower)) {
      catalystType = 'REGULATORY_APPROVAL';
      polarity = 'POSITIVE';
    } else if (/\b(dividend|split|buyback)\b/i.test(combinedLower)) {
      catalystType = 'DIVIDEND_SPLIT';
      polarity = 'POSITIVE';
    } else if (/\b(bulk\s+deal|block\s+deal)\b/i.test(combinedLower)) {
      catalystType = 'BULK_BLOCK_DEAL';
      polarity = /\bsell\b/i.test(combinedLower) && !/\bbuy\b/i.test(combinedLower) ? 'NEGATIVE' : 'POSITIVE';
    } else if (POSITIVE_KEYWORDS.test(combinedLower)) {
      catalystType = 'EARNINGS_BEAT';
      polarity = 'POSITIVE';
    }
  }

  const parsedPub = parseCatalystDate(publishedAtUtc);
  const normalizedPubIso = parsedPub ? parsedPub.toISOString() : null;
  const ageHours = computeEventAgeHours(parsedPub, options?.referenceNow ?? Date.now());
  const cleanSource = source.trim() || 'UNSPECIFIED_SOURCE';

  const sourceTier: StructuredCatalystItem['sourceTier'] =
    options?.sourceTier ??
    (/^NSE/i.test(cleanSource)
      ? 'NSE_ANNOUNCEMENTS'
      : /^BSE/i.test(cleanSource)
        ? 'BSE_ANNOUNCEMENTS'
        : /BULK_BLOCK/i.test(cleanSource)
          ? 'BULK_BLOCK_CACHE'
          : /RSS|ECONOMIC TIMES|BUSINESS STANDARD|LIVEMINT|MONEYCONTROL|GOOGLE NEWS/i.test(cleanSource)
            ? 'CURATED_RSS'
            : 'STOCK_NEWS');

  // Strict verification: only explicit verified=true OR verified official source identifiers (never curated RSS).
  const verified =
    typeof options?.verified === 'boolean'
      ? options.verified
      : sourceTier === 'CURATED_RSS'
        ? false
        : OFFICIAL_VERIFIED_SOURCES.test(cleanSource);

  return {
    id: buildShortlistCatalystId(sourceTier, sym, text, normalizedPubIso),
    symbol: sym,
    headline: text,
    detail,
    catalystType,
    polarity,
    eventAgeHours: ageHours,
    event_age_hours: ageHours,
    verified,
    source: cleanSource,
    sourceTier,
    publishedAtUtc: normalizedPubIso,
    attachmentUrl: options?.attachmentUrl ?? null,
  };
}

/**
 * Collects ONLY active shortlist symbols across Funnel T1/T2, Swing Radar,
 * active 21D Logbook rows, and Footprint active rows (EARLY_ACCUMULATION / CONFIRMED_SWING).
 * Never runs full-universe (2,000+) external fetches.
 */
export function collectActiveShortlistSymbols(params: {
  screenerRows?: ReadonlyArray<Pick<ScreenerRow, 'symbol' | 'swingTier'>>;
  swingRadarItems?: ReadonlyArray<Pick<SwingRadarItem, 'symbol'>>;
  logbookRows?: ReadonlyArray<Pick<RadarLogbookEntry, 'symbol' | 'observationState' | 'inSwingRadar'>>;
  footprintRecords?: ReadonlyArray<Pick<InstitutionalFootprintRecord, 'symbol' | 'actionableBucket' | 'vetoTriggered'>>;
  extraSymbols?: ReadonlyArray<string>;
  maxSymbols?: number;
}): string[] {
  const maxSymbols = Math.max(1, params.maxSymbols ?? DEFAULT_MAX_SHORTLIST_SYMBOLS);
  const out: string[] = [];
  const seen = new Set<string>();

  const push = (rawSym: string | null | undefined) => {
    const sym = (rawSym || '').trim().toUpperCase();
    if (!sym || seen.has(sym) || out.length >= maxSymbols) return;
    seen.add(sym);
    out.push(sym);
  };

  // Priority 1: Funnel Tier 1 & Tier 2
  for (const r of params.screenerRows ?? []) {
    if (r.swingTier === 'TIER_1_READY' || r.swingTier === 'TIER_2_ACCUMULATION') {
      push(r.symbol);
    }
  }
  // Priority 2: Swing Radar candidates
  for (const item of params.swingRadarItems ?? []) {
    push(item.symbol);
  }
  // Priority 3: Footprint active rows (CONFIRMED_SWING / EARLY_ACCUMULATION, non-vetoed)
  for (const rec of params.footprintRecords ?? []) {
    if (
      !rec.vetoTriggered &&
      (rec.actionableBucket === 'CONFIRMED_SWING' || rec.actionableBucket === 'EARLY_ACCUMULATION')
    ) {
      push(rec.symbol);
    }
  }
  // Priority 4: 21D Logbook active rows
  for (const lb of params.logbookRows ?? []) {
    if (
      lb.inSwingRadar ||
      lb.observationState === 'OBSERVING' ||
      lb.observationState === 'ENTRY_TRIGGERED'
    ) {
      push(lb.symbol);
    }
  }
  // Priority 5: Explicit extras (e.g., advisor-requested symbol)
  for (const extra of params.extraSymbols ?? []) {
    push(extra);
  }

  return out;
}

function buildDedupeSignature(item: {
  symbol: string | null;
  headline: string;
  publishedAtUtc: string | null;
}): string {
  const sym =
    resolveReadOnlyTickerAlias(item.symbol, item.headline) ||
    (item.symbol || 'MARKET').trim().toUpperCase();
  const dateIso = item.publishedAtUtc ? toIstDateIso(parseCatalystDate(item.publishedAtUtc) ?? new Date(0)) : 'NODATE';
  const normalizedTitle = (item.headline || '')
    .toUpperCase()
    .replace(/\b(NSE|BSE|LIMITED|LTD|UPDATE|FILING)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  return `${sym}|${dateIso}|${normalizedTitle}`;
}

function sourceCredibilityRank(sourceTier: StructuredCatalystItem['sourceTier']): number {
  switch (sourceTier) {
    case 'NSE_ANNOUNCEMENTS':
      return 5;
    case 'BSE_ANNOUNCEMENTS':
      return 4;
    case 'BULK_BLOCK_CACHE':
      return 3;
    case 'STOCK_NEWS':
      return 2;
    case 'CURATED_RSS':
    default:
      return 1;
  }
}

export function dedupeShortlistCatalysts(items: ReadonlyArray<StructuredCatalystItem>): {
  deduped: StructuredCatalystItem[];
  removedCount: number;
} {
  const byKey = new Map<string, StructuredCatalystItem>();
  let removedCount = 0;

  for (const item of items) {
    const key = buildDedupeSignature(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    removedCount += 1;
    const keepIncoming =
      (item.verified !== existing.verified && item.verified) ||
      (item.verified === existing.verified &&
        sourceCredibilityRank(item.sourceTier) > sourceCredibilityRank(existing.sourceTier)) ||
      (item.verified === existing.verified &&
        sourceCredibilityRank(item.sourceTier) === sourceCredibilityRank(existing.sourceTier) &&
        Date.parse(item.publishedAtUtc || '') > Date.parse(existing.publishedAtUtc || ''));

    if (keepIncoming) {
      byKey.set(key, item);
    }
  }

  return {
    deduped: Array.from(byKey.values()),
    removedCount,
  };
}

export interface CircuitBreakerState {
  open: boolean;
  consecutiveFailures: number;
  cooldownUntilUtc: string | null;
  lastError: string | null;
}

export class AnnouncementCircuitBreaker {
  private consecutiveFailures = 0;
  private openUntilMs = 0;
  private lastError: string | null = null;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(opts?: { failureThreshold?: number; cooldownMs?: number }) {
    this.failureThreshold = opts?.failureThreshold ?? DEFAULT_BREAKER_THRESHOLD;
    this.cooldownMs = opts?.cooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS;
  }

  canAttempt(nowMs = Date.now()): boolean {
    if (this.openUntilMs > 0 && nowMs < this.openUntilMs) {
      return false;
    }
    if (this.openUntilMs > 0 && nowMs >= this.openUntilMs) {
      // Half-open recovery window
      this.openUntilMs = 0;
    }
    return true;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openUntilMs = 0;
    this.lastError = null;
  }

  recordFailure(reason: string, nowMs = Date.now()): void {
    this.consecutiveFailures += 1;
    this.lastError = reason;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openUntilMs = nowMs + this.cooldownMs;
    }
  }

  getState(nowMs = Date.now()): CircuitBreakerState {
    const open = this.openUntilMs > 0 && nowMs < this.openUntilMs;
    return {
      open,
      consecutiveFailures: this.consecutiveFailures,
      cooldownUntilUtc: open ? new Date(this.openUntilMs).toISOString() : null,
      lastError: this.lastError,
    };
  }

  reset(): void {
    this.consecutiveFailures = 0;
    this.openUntilMs = 0;
    this.lastError = null;
  }
}

export const nseAnnouncementsBreaker = new AnnouncementCircuitBreaker();
export const curatedRssBreaker = new AnnouncementCircuitBreaker({
  failureThreshold: 3,
  cooldownMs: 10 * 60 * 1000,
});

let lastNseTransitionStatus: AnnouncementSourceMeta['nseAnnouncementsStatus'] | null = null;

/**
 * Extracts a compact, secret-safe error summary from external feed failures.
 * Strips cookies, auth headers, bearer tokens, and query-string credentials.
 */
export function sanitizeFeedError(err: unknown, maxLen = 220): string | null {
  if (err === null || err === undefined) return null;
  let raw = '';
  if (typeof err === 'string') {
    raw = err;
  } else if (typeof err === 'object') {
    const e = err as {
      message?: unknown;
      code?: unknown;
      name?: unknown;
      response?: { status?: unknown; statusText?: unknown };
    };
    const parts: string[] = [];
    if (e.response && typeof e.response.status === 'number' && Number.isFinite(e.response.status)) {
      const st = typeof e.response.statusText === 'string' && e.response.statusText.trim()
        ? ` ${e.response.statusText.trim()}`
        : '';
      parts.push(`HTTP ${e.response.status}${st}`);
    }
    if (typeof e.code === 'string' && e.code.trim()) {
      parts.push(e.code.trim());
    }
    if (typeof e.message === 'string' && e.message.trim()) {
      parts.push(e.message.trim());
    } else if (typeof e.name === 'string' && e.name.trim()) {
      parts.push(e.name.trim());
    }
    raw = parts.join(' | ');
  } else {
    raw = String(err);
  }

  let cleaned = raw
    .replace(/\r|\n/g, ' ')
    .replace(/\b(set-cookie|cookie|authorization|proxy-authorization|x-api-key|x-auth-token)\s*[:=]\s*[^;|,]+/gi, '$1=[REDACTED]')
    .replace(/\bbearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:token|access_token|api_?key|key|sig|signature|session|sid|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, Math.max(1, maxLen - 3))}...`;
  }
  return cleaned;
}

export async function fetchWithTimeout<T>(
  op: (signal: AbortSignal) => Promise<T>,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  label = 'External feed'
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      op(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let sharedNseClient: NSEClient | null = null;
function getDefaultNseClient(): NSEClient {
  if (!sharedNseClient) {
    const cookieDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(cookieDir, { recursive: true });
    sharedNseClient = new NSEClient(cookieDir, {
      server: true,
      timeout: DEFAULT_FETCH_TIMEOUT_MS,
    });
  }
  return sharedNseClient;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchCuratedFinancialRss(params?: {
  timeoutMs?: number;
  breaker?: AnnouncementCircuitBreaker;
}): Promise<{
  status: 'OK' | 'UNAVAILABLE';
  items: Array<{ title: string; url: string; source: string; pubDate: Date | null }>;
}> {
  const breaker = params?.breaker ?? curatedRssBreaker;
  const timeoutMs = params?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const nowMs = Date.now();
  if (!breaker.canAttempt(nowMs)) {
    return { status: 'UNAVAILABLE', items: [] };
  }

  const results = await Promise.allSettled(
    CURATED_RSS_FEEDS.map(async (feed) => {
      const res = await fetchWithTimeout(
        (signal) =>
          fetch(feed.url, {
            headers: {
              'User-Agent': UA,
              Accept: 'application/rss+xml, application/xml, text/xml',
            },
            signal,
          }),
        timeoutMs,
        feed.name
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
      const out: Array<{ title: string; url: string; source: string; pubDate: Date | null }> = [];
      for (const block of blocks.slice(0, 25)) {
        const t = block.match(/<title>([\s\S]*?)<\/title>/i);
        const l = block.match(/<link>([\s\S]*?)<\/link>/i);
        const p =
          block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) ||
          block.match(/<dc:date>([\s\S]*?)<\/dc:date>/i);
        const title = t ? decodeXmlEntities(t[1]) : '';
        const url = l ? decodeXmlEntities(l[1]) : '';
        const pubDate = p ? parseCatalystDate(decodeXmlEntities(p[1])) : null;
        if (title.length >= 12) {
          out.push({ title, url, source: feed.name, pubDate });
        }
      }
      return out;
    })
  );

  const collected: Array<{ title: string; url: string; source: string; pubDate: Date | null }> = [];
  for (const r of results) {
    if (r.status === 'fulfilled') collected.push(...r.value);
  }
  if (collected.length > 0) {
    breaker.recordSuccess();
    return { status: 'OK', items: collected };
  }
  breaker.recordFailure('All curated RSS feeds returned 0 items or failed', nowMs);
  return { status: 'UNAVAILABLE', items: [] };
}

function loadBulkDealsFallbackFromDisk(rootDir = process.cwd()): BulkBlockDealItem[] {
  const filePath = path.join(rootDir, 'data', 'research', 'bulk_block_deals_30d.json');
  const parsed = readJsonSafe<{ deals?: BulkBlockDealItem[] }>(filePath, {});
  return Array.isArray(parsed?.deals) ? parsed.deals : [];
}

function buildEntityMatchers(
  shortlistSet: ReadonlySet<string>,
  screenerRows?: ReadonlyArray<Pick<ScreenerRow, 'symbol' | 'companyName'>>
): Array<{ symbol: string; companyTokens: string }> {
  const companyMap = new Map<string, string>();
  for (const row of screenerRows ?? []) {
    const sym = row.symbol.trim().toUpperCase();
    if (!shortlistSet.has(sym) || companyMap.has(sym)) continue;
    const clean = (row.companyName || '')
      .toUpperCase()
      .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT|INDUSTRIES|CORP|CORPORATION)\b/g, ' ')
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length >= 5) companyMap.set(sym, clean);
  }

  return Array.from(shortlistSet)
    .map((symbol) => ({
      symbol,
      companyTokens: companyMap.get(symbol) ?? '',
    }))
    .sort((a, b) => b.companyTokens.length - a.companyTokens.length);
}

function matchHeadlineToShortlistSymbol(
  headline: string,
  shortlistSet: ReadonlySet<string>,
  matchers: ReadonlyArray<{ symbol: string; companyTokens: string }>
): string | null {
  const upper = headline.toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ');
  for (const m of matchers) {
    if (m.companyTokens.length >= 6 && upper.includes(m.companyTokens)) {
      return m.symbol;
    }
  }
  for (const tok of upper.split(' ')) {
    if (tok.length >= 4 && shortlistSet.has(tok)) {
      return tok;
    }
  }
  const aliasCanonical = resolveReadOnlyTickerAlias(null, headline);
  if (aliasCanonical && shortlistSet.has(aliasCanonical)) {
    return aliasCanonical;
  }
  return null;
}

export interface ShortlistFallbackChainDeps {
  fetchNseAnnouncements?: (params: {
    fromDate: Date;
    toDate: Date;
    signal: AbortSignal;
  }) => Promise<Record<string, unknown>[]>;
  loadBulkDeals?: () => BulkBlockDealItem[];
  fetchCuratedRss?: () => Promise<{
    status: 'OK' | 'UNAVAILABLE';
    items: Array<{ title: string; url: string; source: string; pubDate: Date | null }>;
  }>;
  nseBreaker?: AnnouncementCircuitBreaker;
  rssBreaker?: AnnouncementCircuitBreaker;
}

const NSE_OFFICIAL_RSS_URL =
  'https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml';
const EXCHANGE_JSON_COOLDOWN_MS = 15 * 60 * 1000;
let nseJsonCooldownUntilMs = 0;

/**
 * Parses the official NSE Online_announcements.xml RSS feed into the row shape
 * consumed by runShortlistAnnouncementFallbackChain (preserving exact IST pubDate and PDF URL).
 */
export function parseNseOfficialAnnouncementsRssXml(xml: string): Record<string, unknown>[] {
  if (!xml || !/<rss[\s>]|<item[\s>]/i.test(xml)) return [];
  const rows: Record<string, unknown>[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    if (rows.length >= 400) break;
    const block = m[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? '';
    const descRaw = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '';
    const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ?? '';

    const companyName = decodeXmlEntities(titleRaw);
    const fullDesc = decodeXmlEntities(descRaw);
    const link = decodeXmlEntities(linkRaw);
    const pubText = decodeXmlEntities(pubRaw);
    if (!companyName && !fullDesc) continue;

    const subjectMatch = fullDesc.match(/\|\s*SUBJECT:\s*([\s\S]+)$/i);
    const subject = subjectMatch ? subjectMatch[1].trim() : '';
    const bodyText = subjectMatch ? fullDesc.slice(0, subjectMatch.index).trim() : fullDesc;
    const desc = subject || bodyText || companyName;
    const parsedPub = parseCatalystDate(pubText);
    const attachmentUrl = link && /^https?:\/\//i.test(link) ? link : null;

    rows.push({
      symbol: '',
      sm_name: companyName,
      desc,
      subject: desc,
      attchmntText: bodyText || desc,
      attchmntFile: attachmentUrl,
      an_dt: parsedPub ? parsedPub.toISOString() : pubText || null,
    });
  }
  return rows;
}

const NSE_RSS_RETRYABLE_STATUSES = new Set([403, 429, 502, 503, 504]);

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error('Aborted'));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchNseOfficialAnnouncementsRss(
  signal?: AbortSignal
): Promise<Record<string, unknown>[]> {
  const maxAttempts = 2;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(NSE_OFFICIAL_RSS_URL, {
        headers: {
          'User-Agent': UA,
          Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://www.nseindia.com/',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
        signal,
      });
      if (res.ok) {
        const xml = await res.text();
        if (!/<rss[\s>]/i.test(xml)) {
          throw new Error('NSE official RSS returned non-RSS payload');
        }
        return parseNseOfficialAnnouncementsRssXml(xml);
      }
      lastErr = new Error(`NSE official RSS HTTP ${res.status}`);
      if (attempt < maxAttempts && NSE_RSS_RETRYABLE_STATUSES.has(res.status)) {
        await sleepWithAbort(250, signal);
        continue;
      }
      throw lastErr;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && !signal?.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/non-RSS payload|HTTP (?!403|429|502|503|504)\d{3}/i.test(msg)) {
          await sleepWithAbort(250, signal);
          continue;
        }
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('NSE official RSS failed');
}

/**
 * Bounded, free, PIT-safe shortlist catalyst fallback chain:
 *   1. NSE Corporate Filings (verified: true)
 *   2. Bulk/Block Cache (verified: deal.verificationStatus === 'VERIFIED')
 *   3. Curated Financial RSS (verified: false)
 * Enforces shortlist-only scoping and publishedAt <= asOfDate.
 */
export async function runShortlistAnnouncementFallbackChain(params: {
  shortlistSymbols: ReadonlyArray<string>;
  screenerRows?: ReadonlyArray<Pick<ScreenerRow, 'symbol' | 'companyName'>>;
  asOfDate: string;
  now?: Date;
  lookbackDays?: number;
  timeoutMs?: number;
  rootDir?: string;
  maxItems?: number;
  deps?: ShortlistFallbackChainDeps;
}): Promise<ShortlistFallbackChainResult> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const asOfDate = params.asOfDate.trim() || toIstDateIso(now);
  const timeoutMs = params.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const lookbackDays = Math.max(1, params.lookbackDays ?? 14);
  const maxItems = Math.max(1, params.maxItems ?? 120);
  const rootDir = params.rootDir ?? process.cwd();

  const shortlistSet = new Set(
    params.shortlistSymbols
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
      .slice(0, DEFAULT_MAX_SHORTLIST_SYMBOLS)
  );
  const matchers = buildEntityMatchers(shortlistSet, params.screenerRows);

  const fallbackChainUsed: NonNullable<AnnouncementSourceMeta['fallbackChainUsed']> = [];
  const rawNormalized: StructuredCatalystItem[] = [];
  let pitFilteredOutCount = 0;

  const nseBreaker = params.deps?.nseBreaker ?? nseAnnouncementsBreaker;
  let nseStatus: AnnouncementSourceMeta['nseAnnouncementsStatus'] = 'UNAVAILABLE';
  let nseRawCount = 0;

  const toDate = parseCatalystDate(asOfDate) ?? now;
  const fromDate = new Date(toDate.getTime() - lookbackDays * 86_400_000);

  // Tier 1: NSE Corporate Filings (shortlist-only, bounded timeout & circuit breaker)
  fallbackChainUsed.push('NSE_ANNOUNCEMENTS');
  if (shortlistSet.size > 0 && nseBreaker.canAttempt(nowMs)) {
    try {
      const nseFetcher =
        params.deps?.fetchNseAnnouncements ??
        (async ({ fromDate: fd, toDate: td, signal }) => {
          // Try official NSE RSS first so we don't burn timeout budget or trigger Akamai WAF
          // via the datacenter-blocked JSON endpoint before hitting the RSS feed.
          let rssErr: unknown = null;
          try {
            return await fetchNseOfficialAnnouncementsRss(signal);
          } catch (err) {
            rssErr = err;
          }

          const attemptNowMs = Date.now();
          if (attemptNowMs >= nseJsonCooldownUntilMs && !signal?.aborted) {
            try {
              const nse = getDefaultNseClient();
              const res = await Promise.race([
                nse.announcements({ index: 'equities', from_date: fd, to_date: td }),
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('NSE JSON API timed out')), 3000)
                ),
              ]);
              if (Array.isArray(res)) {
                return res as Record<string, unknown>[];
              }
              nseJsonCooldownUntilMs = attemptNowMs + EXCHANGE_JSON_COOLDOWN_MS;
            } catch {
              nseJsonCooldownUntilMs = attemptNowMs + EXCHANGE_JSON_COOLDOWN_MS;
            }
          }

          throw rssErr ?? new Error('NSE announcements unavailable');
        });

      const nseRows = await fetchWithTimeout(
        (signal) => nseFetcher({ fromDate, toDate, signal }),
        timeoutMs,
        'NSE Corporate Announcements'
      );
      if (!Array.isArray(nseRows)) {
        throw new Error('NSE announcements returned non-array payload');
      }
      nseBreaker.recordSuccess();
      nseStatus = 'OK';

      let nseMatchedCount = 0;
      for (const row of nseRows) {
        if (nseMatchedCount >= 200) break;
        const rawSym = String(row.symbol || '').trim().toUpperCase();
        const headline = String(row.desc || row.subject || row.attchmntText || '').trim();
        const detail = String(row.attchmntText || row.desc || '').trim();
        const matchedSym =
          (rawSym && shortlistSet.has(rawSym) ? rawSym : null) ??
          matchHeadlineToShortlistSymbol(
            `${String(row.sm_name || '')} ${headline}`,
            shortlistSet,
            matchers
          );
        if (!matchedSym || !headline) continue;

        const pubRaw = row.an_dt ?? row.exchdisstime ?? row.sort_date ?? row.dt;
        if (!isPublishedOnOrBeforeAsOfDate(pubRaw as string | Date | null, asOfDate)) {
          pitFilteredOutCount += 1;
          continue;
        }
        const pubDate = parseCatalystDate(pubRaw);
        nseRawCount += 1;
        nseMatchedCount += 1;
        rawNormalized.push(
          normalizeCatalystItem(matchedSym, headline, 'NSE_FILING', pubDate?.toISOString() ?? null, {
            verified: true,
            detail,
            attachmentUrl: row.attchmntFile ? String(row.attchmntFile) : null,
            referenceNow: now,
            sourceTier: 'NSE_ANNOUNCEMENTS',
          })
        );
      }
    } catch (err) {
      const sanitizedErr = sanitizeFeedError(err) ?? 'Unknown NSE fetch failure';
      nseBreaker.recordFailure(sanitizedErr, nowMs);
      nseStatus = nseBreaker.getState(nowMs).open ? 'CIRCUIT_OPEN' : 'UNAVAILABLE';
    }
  } else if (shortlistSet.size > 0) {
    nseStatus = 'CIRCUIT_OPEN';
  }

  // Tier 2: Existing Bulk/Block Cache fallback (shortlist-only, PIT-filtered <= asOfDate)
  let bulkFallbackCount = 0;
  if (shortlistSet.size > 0) {
    fallbackChainUsed.push('BULK_BLOCK_CACHE');
    const deals = params.deps?.loadBulkDeals
      ? params.deps.loadBulkDeals()
      : loadBulkDealsFallbackFromDisk(rootDir);

    const asOfMs = parseCatalystDate(asOfDate)?.getTime() ?? nowMs;
    const minDealMs = asOfMs - lookbackDays * 86_400_000;

    const recentShortlistDeals = deals
      .filter((d) => {
        const sym = (d.symbol || '').trim().toUpperCase();
        if (!sym || !shortlistSet.has(sym)) return false;
        if (!isPublishedOnOrBeforeAsOfDate(d.date, asOfDate)) {
          pitFilteredOutCount += 1;
          return false;
        }
        const dealDate = parseCatalystDate(d.date);
        return dealDate ? dealDate.getTime() >= minDealMs : false;
      })
      .sort((a, b) => (b.valueCr ?? 0) - (a.valueCr ?? 0))
      .slice(0, 60);

    for (const deal of recentShortlistDeals) {
      const sym = deal.symbol.trim().toUpperCase();
      const dealDate = parseCatalystDate(deal.date);
      const valStr = typeof deal.valueCr === 'number' && Number.isFinite(deal.valueCr)
        ? ` ₹${deal.valueCr.toFixed(1)} Cr`
        : '';
      const headline = `${deal.dealType} ${deal.buySell}: ${deal.clientName}${valStr}`;
      bulkFallbackCount += 1;
      rawNormalized.push(
        normalizeCatalystItem(sym, headline, 'BULK_BLOCK_CACHE', dealDate?.toISOString() ?? null, {
          verified: deal.verificationStatus === 'VERIFIED',
          detail: `${deal.exchange} ${deal.dealType} deal (${deal.quantity} @ ${deal.tradePrice})`,
          referenceNow: now,
          sourceTier: 'BULK_BLOCK_CACHE',
          catalystTypeOverride: 'BULK_BLOCK_DEAL',
          polarityOverride:
            deal.buySell === 'BUY' ? 'POSITIVE' : deal.buySell === 'SELL' ? 'NEGATIVE' : 'NEUTRAL',
        })
      );
    }
  }

  // Tier 3: Curated RSS fallback (shortlist-only, PIT-filtered, strictly verified: false)
  let rssFallbackCount = 0;
  if (shortlistSet.size > 0) {
    fallbackChainUsed.push('CURATED_RSS');
    const rssRes = params.deps?.fetchCuratedRss
      ? await params.deps.fetchCuratedRss()
      : await fetchCuratedFinancialRss({ timeoutMs, breaker: params.deps?.rssBreaker });

    if (rssRes.status === 'OK') {
      for (const item of rssRes.items) {
        const matchedSym = matchHeadlineToShortlistSymbol(item.title, shortlistSet, matchers);
        if (!matchedSym) continue;
        if (!isPublishedOnOrBeforeAsOfDate(item.pubDate, asOfDate)) {
          pitFilteredOutCount += 1;
          continue;
        }
        rssFallbackCount += 1;
        rawNormalized.push(
          normalizeCatalystItem(
            matchedSym,
            item.title,
            item.source,
            item.pubDate?.toISOString() ?? null,
            {
              verified: false, // Curated RSS is strictly unverified
              detail: `${item.source} (unverified RSS fallback)`,
              attachmentUrl: item.url || null,
              referenceNow: now,
              sourceTier: 'CURATED_RSS',
            }
          )
        );
      }
    }
  }

  const { deduped, removedCount } = dedupeShortlistCatalysts(rawNormalized);
  deduped.sort((a, b) => {
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    const tA = a.publishedAtUtc ? Date.parse(a.publishedAtUtc) : 0;
    const tB = b.publishedAtUtc ? Date.parse(b.publishedAtUtc) : 0;
    return tB - tA;
  });

  const breakerState = nseBreaker.getState(nowMs);
  const resolvedNseStatus: AnnouncementSourceMeta['nseAnnouncementsStatus'] =
    nseStatus === 'OK' ? 'OK' : breakerState.open ? 'CIRCUIT_OPEN' : 'UNAVAILABLE';
  const nseLastError =
    resolvedNseStatus === 'OK' ? null : sanitizeFeedError(breakerState.lastError);

  if (!params.deps?.nseBreaker && lastNseTransitionStatus !== resolvedNseStatus) {
    if (resolvedNseStatus === 'UNAVAILABLE' || resolvedNseStatus === 'CIRCUIT_OPEN') {
      console.info(
        `[market-announcements] NSE transition: ${lastNseTransitionStatus ?? 'INIT'} -> ${resolvedNseStatus} (fallback active) | failures=${breakerState.consecutiveFailures} | reason=${nseLastError ?? 'UNAVAILABLE'}`
      );
    } else if (
      lastNseTransitionStatus === 'UNAVAILABLE' ||
      lastNseTransitionStatus === 'CIRCUIT_OPEN'
    ) {
      console.info(
        `[market-announcements] NSE transition: ${lastNseTransitionStatus} -> OK (recovered)`
      );
    }
    lastNseTransitionStatus = resolvedNseStatus;
  }

  const sourceMeta: AnnouncementSourceMeta = {
    nseAnnouncementsStatus: resolvedNseStatus,
    lastFetchedAt: now.toISOString(),
    scope: 'SHORTLIST_ONLY',
    asOfDate,
    shortlistCount: shortlistSet.size,
    fallbackChainUsed,
    circuitBreakerOpen: breakerState.open,
    circuitCooldownUntilUtc: breakerState.cooldownUntilUtc,
    nseLastError,
    consecutiveFailures: breakerState.consecutiveFailures,
  };

  return {
    sourceMeta,
    items: deduped.slice(0, maxItems),
    nseRawCount,
    bulkFallbackCount,
    rssFallbackCount,
    pitFilteredOutCount,
    dedupedOutCount: removedCount,
  };
}

/**
 * Legacy-compatible pure normalizer for pre-fetched rawNewsMap & rawAnnouncementsMap,
 * now enforcing PIT cutoff (<= asOfDate), strict source verification, event_age_hours, and dedupe.
 */
export function enrichShortlistCatalysts(
  shortlistSymbols: ReadonlyArray<string>,
  rawNewsMap: ReadonlyMap<string, ReadonlyArray<StockNewsItem>>,
  rawAnnouncementsMap: ReadonlyMap<string, ReadonlyArray<CorporateAnnouncementItem>>,
  options?: { asOfDate?: string | null; referenceNow?: Date | number }
): Map<string, StructuredCatalystItem[]> {
  const enrichedMap = new Map<string, StructuredCatalystItem[]>();
  const symSet = new Set(shortlistSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean));
  const asOfDate = options?.asOfDate ?? null;

  for (const sym of symSet) {
    const list: StructuredCatalystItem[] = [];
    const newsItems = rawNewsMap.get(sym) ?? [];
    for (const n of newsItems) {
      if (!n || !n.title) continue;
      if (asOfDate && !isPublishedOnOrBeforeAsOfDate(n.publishedAtUtc, asOfDate)) continue;
      list.push(
        normalizeCatalystItem(sym, n.title, n.source || 'STOCK_NEWS', n.publishedAtUtc, {
          verified: false,
          sourceTier: 'CURATED_RSS',
          referenceNow: options?.referenceNow,
        })
      );
    }
    const anns = rawAnnouncementsMap.get(sym) ?? [];
    for (const a of anns) {
      const rec = a as unknown as {
        headline?: string;
        title?: string;
        subject?: string;
        summary?: string;
        details?: string;
        source?: string;
        publishedAtUtc?: string;
        date?: string;
        attachmentUrl?: string;
      };
      const headline = rec.headline || rec.title || rec.subject || rec.summary || '';
      const source = rec.source || 'NSE_ANNOUNCEMENT';
      const pubDate = rec.publishedAtUtc || rec.date || null;
      if (!headline) continue;
      if (asOfDate && !isPublishedOnOrBeforeAsOfDate(pubDate, asOfDate)) continue;
      list.push(
        normalizeCatalystItem(sym, headline, source, pubDate, {
          detail: rec.details,
          attachmentUrl: rec.attachmentUrl ?? null,
          referenceNow: options?.referenceNow,
        })
      );
    }
    const { deduped } = dedupeShortlistCatalysts(list);
    enrichedMap.set(sym, deduped);
  }

  return enrichedMap;
}

export function persistMarketAnnouncementsAtomic(
  payload: MarketAnnouncementsResponse,
  rootDir = process.cwd()
): string {
  const filePath = path.join(rootDir, 'data', 'research', 'market_announcements_cache.json');
  atomicWriteJsonSync(filePath, payload, { pretty: true, preserveBackup: false });
  return filePath;
}

export function structuredCatalystToMarketAnnouncementItem(
  item: StructuredCatalystItem,
  screenerRow?: ScreenerRow
): MarketAnnouncementItem {
  const pubDate = parseCatalystDate(item.publishedAtUtc);
  const istLabel = pubDate
    ? (() => {
        const ist = new Date(pubDate.getTime() + IST_OFFSET_MS);
        const y = ist.getUTCFullYear();
        const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
        const d = String(ist.getUTCDate()).padStart(2, '0');
        const hh = String(ist.getUTCHours()).padStart(2, '0');
        const mm = String(ist.getUTCMinutes()).padStart(2, '0');
        return `${y}-${m}-${d} ${hh}:${mm} IST`;
      })()
    : 'UNAVAILABLE';

  const source: MarketAnnouncementItem['source'] =
    item.sourceTier === 'NSE_ANNOUNCEMENTS'
      ? 'NSE_FILING'
      : item.sourceTier === 'BSE_ANNOUNCEMENTS'
        ? 'BSE_FILING'
        : item.sourceTier === 'BULK_BLOCK_CACHE'
          ? 'BULK_BLOCK_CACHE'
          : 'RSS_NEWS';

  const exchange: MarketAnnouncementItem['exchange'] =
    source === 'NSE_FILING'
      ? 'NSE'
      : source === 'BSE_FILING'
        ? 'BSE'
        : source === 'BULK_BLOCK_CACHE'
          ? 'BULK_BLOCK'
          : 'NEWS';

  const category: MarketAnnouncementItem['category'] =
    item.catalystType === 'ORDER_WIN'
      ? 'ORDER_WIN'
      : item.catalystType === 'EARNINGS_BEAT'
        ? 'EARNINGS_RESULTS'
        : item.catalystType === 'REGULATORY_APPROVAL'
          ? 'REGULATORY_FDA'
          : item.catalystType === 'DIVIDEND_SPLIT'
            ? 'DIVIDEND_BUYBACK'
            : item.catalystType === 'MACRO_POLICY'
              ? 'POLICY_TARIFF'
              : item.catalystType === 'NEGATIVE_RISK'
                ? 'RISK_ALERT'
                : item.catalystType === 'BULK_BLOCK_DEAL'
                  ? 'M_AND_A_CAPEX'
                  : 'GENERAL_CORP';

  return {
    id: item.id,
    source,
    exchange,
    symbol: item.symbol,
    companyName: screenerRow?.companyName || item.symbol,
    sector: screenerRow?.providerSector || null,
    headline: item.headline.slice(0, 220),
    detail: item.detail.slice(0, 360),
    category,
    sentiment: item.polarity,
    isRoutineCompliance: false,
    isWeekendOrOffMarket: pubDate
      ? (() => {
          const ist = new Date(pubDate.getTime() + IST_OFFSET_MS);
          const dow = ist.getUTCDay();
          const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
          return dow === 0 || dow === 6 || mins < 9 * 60 + 15 || mins >= 15 * 60 + 30;
        })()
      : false,
    publishedAtUtc: item.publishedAtUtc ?? '',
    publishedIstLabel: istLabel,
    verified: item.verified,
    event_age_hours: item.event_age_hours,
    eventDecayWeight: item.verified ? 1.0 : 0.75,
    materialScore: item.verified ? 82 : 58,
    pricedInStatus: screenerRow ? 'WATCH_CONFIRMATION' : 'NO_PRICE_DATA',
    pricedInNote: item.verified
      ? 'Verified shortlist disclosure'
      : 'Unverified fallback headline — confirm against official exchange filing',
    fridayClosePrice: screenerRow?.closePrice ?? null,
    fridayChangePct: screenerRow?.changePct ?? null,
    distFromEma21Pct:
      screenerRow?.ema21 && screenerRow.ema21 > 0
        ? Number((((screenerRow.closePrice - screenerRow.ema21) / screenerRow.ema21) * 100).toFixed(2))
        : null,
    fridayRvol: screenerRow?.rvol ?? null,
    fridayDelivPer: screenerRow?.delivPer ?? null,
    swingTier: screenerRow?.swingTier ?? null,
    liquidityPass: Boolean(screenerRow?.liquidityPass),
    attachmentUrl: item.attachmentUrl,
  };
}
