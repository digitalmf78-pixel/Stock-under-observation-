import crypto from 'node:crypto';
import path from 'node:path';
import Parser from 'rss-parser';
import { fetchBseCorporateAnnouncements } from './catalystFetcher.ts';
import {
  atomicWriteJsonSync,
  readJsonSafe,
  withFileLock,
} from './filePersistence.ts';
import { toIstDateIso } from './liveFetcher.ts';
import {
  areHeadlinesDuplicate,
  classifyNewsHeadline,
  deduplicateNewsItems,
  validateAndNormalizeNewsDate,
} from './newsIntelligence.ts';
import type {
  BseCorporateAnnouncementFetchResult,
} from './catalystFetcher.ts';
import type {
  CorporateAnnouncementItem,
  StockLiveNewsItem,
  StockLiveNewsResponse,
  StockNewsProviderStatus,
} from '../src/types/trading.ts';
import type { HistoricalCatalystEvent } from '../src/utils/noChaseWaveRadar.ts';
import { safeExternalHttpsUrl } from '../src/utils/safeExternalUrl.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const rssParser = new Parser({
  timeout: 7000,
  headers: {
    'User-Agent': UA,
    Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  },
});

export function assessStockNewsHeadline(
  headline: string,
  options?: { source?: string; kind?: 'NEWS' | 'ANNOUNCEMENT'; details?: string; categoryHint?: string }
) {
  const combined = options?.details ? `${headline}. ${options.details}` : headline;
  return classifyNewsHeadline(combined, {
    source: options?.source,
    kind: options?.kind,
    categoryHint: options?.categoryHint,
  });
}

export const STOCK_NEWS_COVERAGE_VERSION = 4;

export function isStockNewsCacheCurrent(
  entry: Pick<StockLiveNewsResponse, 'cacheDateIst' | 'coverageVersion' | 'coverageComplete'> | null | undefined,
  todayIst: string
): boolean {
  return Boolean(
    entry &&
    entry.cacheDateIst === todayIst &&
    entry.coverageVersion === STOCK_NEWS_COVERAGE_VERSION &&
    entry.coverageComplete === true
  );
}

export function isStockNewsCacheCoolingDown(
  entry: Pick<StockLiveNewsResponse, 'cacheDateIst' | 'coverageComplete' | 'retryAfterUtc'> | null | undefined,
  todayIst: string,
  now = new Date()
): boolean {
  const retryAt = entry?.retryAfterUtc ? Date.parse(entry.retryAfterUtc) : Number.NaN;
  return Boolean(
    entry &&
    entry.cacheDateIst === todayIst &&
    entry.coverageComplete !== true &&
    Number.isFinite(retryAt) &&
    retryAt > now.getTime()
  );
}

export function deduplicateStockLiveNewsItems(
  items: ReadonlyArray<StockLiveNewsItem>,
  limit = items.length
): StockLiveNewsItem[] {
  return deduplicateNewsItems(items, { limit, maxDateGapDays: 2 });
}

export function buildStableNewsItemId(
  prefix: string,
  parts: ReadonlyArray<string | number | undefined | null>
): string {
  const hash = crypto
    .createHash('sha256')
    .update(parts.map((p) => String(p ?? '')).join('|'))
    .digest('hex')
    .slice(0, 16);
  return `${prefix}-${hash}`;
}

export function ensureUniqueNewsItemIds(
  items: ReadonlyArray<StockLiveNewsItem>
): StockLiveNewsItem[] {
  const seenIds = new Set<string>();
  return items.map((item, idx) => {
    const baseId =
      item.id && item.id.trim().length > 0
        ? item.id.trim()
        : buildStableNewsItemId(item.kind === 'ANNOUNCEMENT' ? 'bse' : 'news', [
            item.dateIso,
            item.source,
            item.headline,
            item.url,
            idx,
          ]);
    let uniqueId = baseId;
    if (seenIds.has(uniqueId)) {
      let suffix = 2;
      while (seenIds.has(`${baseId}-${suffix}`)) {
        suffix++;
      }
      uniqueId = `${baseId}-${suffix}`;
    }
    seenIds.add(uniqueId);
    return uniqueId === item.id ? item : { ...item, id: uniqueId };
  });
}

const GENERIC_COMPANY_WORDS = new Set([
  'INDIA',
  'LIMITED',
  'LTD',
  'INDUSTRIES',
  'INDUSTRIAL',
  'CORPORATION',
  'CORP',
  'ENTERPRISES',
  'HOLDINGS',
  'FINANCE',
  'FINANCIAL',
  'SERVICES',
  'SOLUTIONS',
  'SYSTEMS',
  'TECHNOLOGIES',
  'TECHNOLOGY',
  'PHARMA',
  'PHARMACEUTICALS',
  'PRIVATE',
  'PUBLIC',
  'THE',
  'AND',
  'CO',
  'COMPANY',
  'GROUP',
  'GLOBAL',
  'INTERNATIONAL',
  'NATIONAL',
  'INDIAN',
  'BANK',
  'INFRA',
  'INFRASTRUCTURE',
  'POWER',
  'ENERGY',
  'TEXTILES',
  'CHEMICALS',
  'ENGINEERING',
  'MOTORS',
  'AUTO',
  'CEMENT',
  'STEEL',
  'METALS',
  'CAPITAL',
  'VENTURES',
  'HOTELS',
]);

const AMBIGUOUS_SYMBOL_EXCLUSIONS: Record<string, RegExp> = {
  SAFARI:
    /\b(apple\s+safari|safari\s+browser|ios\s+\d+|macos|webkit|gorewada|zoo|wildlife|tiger\s+safari|jungle\s+safari|desert\s+safari|national\s+park|ranthambore|corbett|kaziranga|tatoba|tadoba)\b/i,
  OIL: /\b(cooking\s+oil|olive\s+oil|palm\s+oil|hair\s+oil|sunflower\s+oil)\b/i,
  TIMKEN: /\b(podcast|episode)\b/i,
  RELIANCE: /\b(reliance\s+infra|reliance\s+power|reliance\s+home|reliance\s+comm|rpower|rinfra|rcom)\b/i,
};

const GENERAL_FINANCE_CONTEXT_REGEX =
  /\b(nse|bse|stock|share|shares|equity|market|quarter|q1|q2|q3|q4|profit|revenue|ebitda|dividend|acquisition|order|results|margin|sebi|broker|target|rating|buy|sell|hold|listing|capex|ipo|brokerage|nifty|sensex|earnings|crore|rs\.|₹)\b/i;

function newsCachePath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'daily_stock_news_cache.json');
}

interface DailyNewsCacheFile {
  entries: Record<string, StockLiveNewsResponse>;
}

let memoryDailyCache: DailyNewsCacheFile | null = null;
let memoryDailyCacheRoot: string | null = null;

function isNewsCacheShape(val: unknown): val is Partial<DailyNewsCacheFile> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function loadDailyNewsCache(
  throwOnCorruptWithoutBackup = false,
  rootDir = process.cwd()
): DailyNewsCacheFile {
  if (memoryDailyCache && memoryDailyCacheRoot === rootDir && !throwOnCorruptWithoutBackup) {
    return memoryDailyCache;
  }
  const parsed = readJsonSafe<Partial<DailyNewsCacheFile>>(
    newsCachePath(rootDir),
    { entries: {} },
    {
      validate: isNewsCacheShape,
      throwOnCorruptWithoutBackup,
    }
  );
  const normalized: DailyNewsCacheFile = {
    entries:
      parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)
        ? parsed.entries
        : {},
  };
  memoryDailyCache = normalized;
  memoryDailyCacheRoot = rootDir;
  return normalized;
}

export function sanitizeStockNewsResponseUrls(response: StockLiveNewsResponse): StockLiveNewsResponse {
  return {
    ...response,
    items: (Array.isArray(response.items) ? response.items : []).map((item) => ({
      ...item,
      url: safeExternalHttpsUrl(item?.url) ?? '',
    })),
  };
}

export function getCachedStockNewsSync(
  symbol: string,
  rootDir = process.cwd()
): StockLiveNewsResponse | null {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return null;
  const cache = loadDailyNewsCache(false, rootDir);
  const cached = cache.entries[sym];
  return cached ? sanitizeStockNewsResponseUrls(cached) : null;
}

async function saveDailyNewsEntry(
  entry: StockLiveNewsResponse,
  rootDir = process.cwd()
): Promise<void> {
  const file = newsCachePath(rootDir);
  await withFileLock(file, () => {
    const cache = loadDailyNewsCache(true, rootDir);
    const previous = cache.entries[entry.symbol];
    let nextEntry = entry;
    if (previous?.cacheDateIst === entry.cacheDateIst) {
      const mergedItems = ensureUniqueNewsItemIds(
        deduplicateStockLiveNewsItems([
          ...(Array.isArray(previous.items) ? previous.items : []),
          ...(Array.isArray(entry.items) ? entry.items : []),
        ])
      );
      nextEntry = {
        ...entry,
        items: mergedItems,
        hasRecentAnnouncement: entry.hasRecentAnnouncement || previous.hasRecentAnnouncement,
        recentAnnouncementLabel: entry.recentAnnouncementLabel || previous.recentAnnouncementLabel,
        hasRiskAlert: entry.hasRiskAlert || previous.hasRiskAlert,
      };
    }
    cache.entries[entry.symbol] = nextEntry;
    memoryDailyCache = cache;
    memoryDailyCacheRoot = rootDir;
    atomicWriteJsonSync(file, cache, { preserveBackup: true });
  });
}

export interface SharedRssEntry {
  title: string;
  link: string;
  source: string;
  provider: string;
  publishedAt: string | null;
  dateIso: string;
  dateStatus?: 'VERIFIED' | 'UNDATED' | 'UNVERIFIED';
  ageDays?: number | null;
  isFresh?: boolean;
  fetchedAtUtc?: string;
}

export interface SharedRssFetchResult {
  items: SharedRssEntry[];
  providerStatuses: StockNewsProviderStatus[];
  coverageComplete: boolean;
  fetchedAtUtc: string;
}

export type SharedRssParsedItem = {
  title?: string;
  link?: string;
  isoDate?: string;
  pubDate?: string;
};
export type SharedRssParseUrl = (url: string) => Promise<{ items?: SharedRssParsedItem[] }>;

let sharedRssCache: { fetchedAtMs: number; ttlMs: number; result: SharedRssFetchResult } | null = null;
let sharedRssInFlight: Promise<SharedRssFetchResult> | null = null;
const SHARED_RSS_TTL_MS = 30 * 60 * 1000;
const SHARED_RSS_PARTIAL_TTL_MS = 2 * 60 * 1000;

const PUBLIC_RSS_FEEDS: Array<{ url: string; source: string; provider: string }> = [
  { url: 'https://www.moneycontrol.com/rss/latestnews.xml', source: 'Moneycontrol', provider: 'Moneycontrol Latest RSS' },
  { url: 'https://www.moneycontrol.com/rss/MCtopnews.xml', source: 'Moneycontrol', provider: 'Moneycontrol Top News RSS' },
  {
    url: 'https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms',
    source: 'Economic Times',
    provider: 'Economic Times RSS',
  },
  {
    url: 'https://www.business-standard.com/rss/markets-106.rss',
    source: 'Business Standard',
    provider: 'Business Standard RSS',
  },
];

function normalizeDateFields(rawDate?: string) {
  const refDate = toIstDateIso();
  const res = validateAndNormalizeNewsDate(rawDate, refDate);
  return {
    publishedAt: res.publishedAt,
    dateIso: res.dateIso,
    dateStatus: res.dateStatus,
    ageDays: res.ageDays,
    isFresh: res.isFresh,
    fetchedAtUtc: new Date().toISOString(),
  };
}

export async function getSharedIndianFinancialRss(
  parseUrl: SharedRssParseUrl = (url) => rssParser.parseURL(url),
  now: () => number = Date.now
): Promise<SharedRssFetchResult> {
  const currentMs = now();
  if (sharedRssCache && currentMs - sharedRssCache.fetchedAtMs < sharedRssCache.ttlMs) {
    return sharedRssCache.result;
  }
  if (sharedRssInFlight) return sharedRssInFlight;

  const task = (async (): Promise<SharedRssFetchResult> => {
    const fetchedAtUtc = new Date(now()).toISOString();
    const settled = await Promise.allSettled(
      PUBLIC_RSS_FEEDS.map(async (feed) => {
        const parsed = await parseUrl(feed.url);
        const out: SharedRssEntry[] = [];
        for (const item of (parsed.items ?? [])) {
          const title = (item.title || '').replace(/\s+/g, ' ').trim();
          const link = (item.link || '').trim();
          if (!title) continue;
          const norm = normalizeDateFields(item.isoDate || item.pubDate);
          out.push({
            title,
            link,
            source: feed.source,
            provider: feed.provider,
            publishedAt: norm.publishedAt,
            dateIso: norm.dateIso,
            dateStatus: norm.dateStatus,
            ageDays: norm.ageDays,
            isFresh: norm.isFresh,
            fetchedAtUtc: norm.fetchedAtUtc,
          });
        }
        return out;
      })
    );

    const items: SharedRssEntry[] = [];
    const providerStatuses: StockNewsProviderStatus[] = settled.map((result, index) => {
      const provider = PUBLIC_RSS_FEEDS[index].provider;
      if (result.status === 'rejected') {
        return { provider, status: 'FAILED', itemCount: 0, required: true, fetchedAtUtc };
      }
      items.push(...result.value);
      return {
        provider,
        status: result.value.length > 0 ? 'SUCCESS_WITH_ITEMS' : 'SUCCESS_EMPTY',
        itemCount: result.value.length,
        required: true,
        fetchedAtUtc,
      };
    });
    const successfulProviders = providerStatuses.filter((status) => status.status !== 'FAILED').length;
    const result: SharedRssFetchResult = {
      items,
      providerStatuses,
      coverageComplete: successfulProviders === PUBLIC_RSS_FEEDS.length,
      fetchedAtUtc,
    };

    // Do not turn an all-provider outage into a 30-minute empty cache. Partial
    // success is cached briefly to avoid hammering healthy providers.
    if (successfulProviders > 0) {
      sharedRssCache = {
        fetchedAtMs: now(),
        ttlMs: result.coverageComplete ? SHARED_RSS_TTL_MS : SHARED_RSS_PARTIAL_TTL_MS,
        result,
      };
    } else {
      sharedRssCache = null;
    }
    return result;
  })();

  sharedRssInFlight = task;
  try {
    return await task;
  } finally {
    if (sharedRssInFlight === task) sharedRssInFlight = null;
  }
}

export function resetStockNewsFetcherCachesForTests(): void {
  memoryDailyCache = null;
  memoryDailyCacheRoot = null;
  sharedRssCache = null;
  sharedRssInFlight = null;
  stockNewsInFlight.clear();
  stockNewsForceInFlight.clear();
  stockNewsRequestGeneration.clear();
}

function normalizeEntityText(value: string): string {
  return String(value || '')
    // Apostrophes are removed rather than converted to spaces so Divi's -> DIVIS.
    .replace(/[’‘']/g, '')
    .replace(/&/g, ' AND ')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildEntityMatcher(symbol: string, companyName: string): (headline: string) => boolean {
  const sym = symbol.trim().toUpperCase();
  const normalizedSymbol = normalizeEntityText(sym);
  const cleanName = normalizeEntityText(companyName)
    .replace(/\b(?:LIMITED|LTD|INDUSTRIES|IND|INDIA|CORP|CORPORATION|PRIVATE|PVT)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleanName
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !GENERIC_COMPANY_WORDS.has(w.toUpperCase()));

  const escapedSym = normalizedSymbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symRegex = new RegExp(`\\b${escapedSym}\\b`, 'i');
  const twoWordPhrase = words.length >= 2 ? words.slice(0, 2).join(' ') : '';
  const twoWordRegex = twoWordPhrase
    ? new RegExp(`\\b${twoWordPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
    : null;
  const primaryWordRegex =
    words.length >= 1 && words[0].length >= 5
      ? new RegExp(`\\b${words[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
      : null;

  const exclRegex = AMBIGUOUS_SYMBOL_EXCLUSIONS[sym];

  return (headline: string): boolean => {
    if (!headline) return false;
    if (exclRegex && exclRegex.test(headline)) return false;
    const normalizedHeadline = normalizeEntityText(headline);
    const hitSym = symRegex.test(normalizedHeadline);
    const hitPhrase = twoWordRegex ? twoWordRegex.test(normalizedHeadline) : false;
    const hitPrimary = primaryWordRegex ? primaryWordRegex.test(normalizedHeadline) : false;
    if (!hitSym && !hitPhrase && !hitPrimary) return false;
    // For ambiguous short tickers, require financial context unless the full company phrase matches.
    if (!hitPhrase && sym.length <= 6 && !GENERAL_FINANCE_CONTEXT_REGEX.test(headline)) {
      return false;
    }
    return true;
  };
}

export interface EthosIndiaNewsResult {
  used: boolean;
  items: StockLiveNewsItem[];
  status: StockNewsProviderStatus['status'];
}

async function tryEthosIndiaNewsPackage(
  symbol: string,
  companyName: string
): Promise<EthosIndiaNewsResult> {
  try {
    const mod = (await import('@ethosagent/tools-india-news')) as Record<string, unknown>;
    const factory =
      (typeof mod.createIndiaNewsTools === 'function' ? mod.createIndiaNewsTools : null) ||
      (typeof mod.default === 'function' ? mod.default : null);
    if (!factory) return { used: false, items: [], status: 'FAILED' };

    const tools = (await factory()) as unknown;
    const items: StockLiveNewsItem[] = [];
    const matcher = buildEntityMatcher(symbol, companyName);
    let matchedTools = 0;
    let successfulTools = 0;
    let failedTools = 0;

    if (Array.isArray(tools)) {
      for (const tool of tools) {
        const t = tool as { name?: string; execute?: (args: Record<string, unknown>) => Promise<unknown> };
        if (typeof t?.execute !== 'function' || !/search|news|announcement/i.test(t.name || '')) continue;
        matchedTools++;
        try {
          const raw = (await t.execute({ query: symbol, symbol, limit: 1000 })) as {
            articles?: Array<{ title?: string; url?: string; link?: string; source?: string; publishedAt?: string; date?: string }>;
            items?: Array<{ title?: string; url?: string; link?: string; source?: string; publishedAt?: string; date?: string }>;
          };
          successfulTools++;
          const arr = raw?.articles ?? raw?.items ?? [];
          for (const a of arr) {
            const headline = (a.title || '').trim();
            if (!headline || !matcher(headline)) continue;
            const norm = normalizeDateFields(a.publishedAt || a.date);
            const sourceName = a.source || 'India News';
            const assessed = assessStockNewsHeadline(headline, {
              source: sourceName,
              kind: 'NEWS',
            });
            items.push({
              id: buildStableNewsItemId('ethos', [
                sourceName,
                norm.publishedAt,
                headline,
                a.url || a.link || '',
              ]),
              headline,
              source: sourceName,
              publishedAt: norm.publishedAt,
              dateIso: norm.dateIso,
              fetchedAtUtc: norm.fetchedAtUtc,
              dateStatus: norm.dateStatus,
              ageDays: norm.ageDays,
              isFresh: norm.isFresh,
              url: a.url || a.link || '',
              kind: 'NEWS',
              isRiskAlert: assessed.isRiskAlert,
              classification: assessed.classification,
              verificationStatus: assessed.verificationStatus,
              negatedRiskCleared: assessed.negatedRiskCleared,
            });
          }
        } catch {
          failedTools++;
        }
      }
    }
    if (matchedTools === 0) return { used: false, items: [], status: 'SKIPPED' };
    const status = successfulTools === 0
      ? 'FAILED'
      : failedTools > 0
        ? 'PARTIAL'
        : items.length > 0
          ? 'SUCCESS_WITH_ITEMS'
          : 'SUCCESS_EMPTY';
    return { used: items.length > 0, items, status };
  } catch {
    // Package depends on an optional plugin SDK in some runtimes.
    return { used: false, items: [], status: 'FAILED' };
  }
}

export const GOOGLE_NEWS_FALLBACK_MAX_AGE_DAYS = 14;

const EVERGREEN_STOCK_PAGE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:stock|share)\s+price\s+(?:and|&)\s+chart\b/i,
  /\bprice\s+(?:and|&)\s+chart\b/i,
  /\b(?:stock|share)\s+price\s+today(?:\s+live)?\b/i,
  /\blive\s+(?:stock|share)\s+price\b/i,
  /\b(?:stock|share)\s+price\s+history\b/i,
  /\b(?:stock|share)\s+price\s*[-–—|:]\s*(?:nse|bse)\b/i,
  /\b(?:nse|bse)\s*:\s*[a-z0-9&.-]+(?:\s+stock|\s+share|\s+price|\s+chart|\s*$)/i,
  /\b(?:stock|share)\s+quote\b/i,
  /\bcompany\s+profile\b/i,
  /\bfinancial\s+overview\b/i,
  /\bmarket\s+cap(?:italization)?\s+and\s+p\/?e\b/i,
];

export function isEvergreenStockPageHeadline(headline: string, url = ''): boolean {
  const normalized = headline.replace(/\s+/g, ' ').trim();
  if (!normalized) return true;
  if (EVERGREEN_STOCK_PAGE_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (/^([A-Z0-9&.-]{1,20})\s+(?:stock|share)\s+price$/i.test(normalized)) {
    return true;
  }
  if (url) {
    try {
      const parsed = new URL(url);
      if (/\/(?:quote|chart|stock-price|share-price)\/?$/i.test(parsed.pathname)) {
        return true;
      }
    } catch {
      // Ignore malformed URLs here; URL safety sanitizer handles them separately.
    }
  }
  return false;
}

export function isGoogleNewsFallbackItemEligible(
  input: {
    headline: string;
    url?: string;
    dateStatus?: StockLiveNewsItem['dateStatus'];
    ageDays?: number | null;
  },
  maxAgeDays = GOOGLE_NEWS_FALLBACK_MAX_AGE_DAYS
): boolean {
  if (isEvergreenStockPageHeadline(input.headline, input.url)) return false;
  if (input.dateStatus !== 'VERIFIED') return false;
  if (typeof input.ageDays !== 'number' || !Number.isFinite(input.ageDays)) return false;
  return input.ageDays >= 0 && input.ageDays <= maxAgeDays;
}

export interface GoogleNewsFetchResult {
  items: StockLiveNewsItem[];
  status: StockNewsProviderStatus['status'];
}

async function fetchSymbolGoogleNewsRss(
  symbol: string,
  companyName: string
): Promise<GoogleNewsFetchResult> {
  const sym = symbol.trim().toUpperCase();
  const cleanName = (companyName || '')
    .replace(/\b(limited|ltd\.?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const query =
    cleanName && cleanName.toUpperCase() !== sym
      ? `"${cleanName}" OR "${sym}" NSE stock share`
      : `"${sym}" NSE BSE stock share`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    query
  )}&hl=en-IN&gl=IN&ceid=IN:en`;

  try {
    const feed = await rssParser.parseURL(url);
    const matcher = buildEntityMatcher(sym, companyName);
    const out: StockLiveNewsItem[] = [];
    for (const item of (feed.items ?? [])) {
      const rawTitle = (item.title || '').replace(/\s+/g, ' ').trim();
      if (!rawTitle) continue;
      const dashIdx = rawTitle.lastIndexOf(' - ');
      const headline = dashIdx > 20 ? rawTitle.slice(0, dashIdx).trim() : rawTitle;
      const extractedSource = dashIdx > 20 ? rawTitle.slice(dashIdx + 3).trim() : '';
      if (!matcher(headline)) continue;

      const norm = normalizeDateFields(item.isoDate || item.pubDate);
      if (!isGoogleNewsFallbackItemEligible({
        headline,
        url: item.link || '',
        dateStatus: norm.dateStatus,
        ageDays: norm.ageDays,
      })) {
        continue;
      }
      const sourceName = extractedSource || 'Google News India';
      const assessed = assessStockNewsHeadline(headline, {
        source: sourceName,
        kind: 'NEWS',
      });
      out.push({
        id: buildStableNewsItemId('google', [sourceName, norm.publishedAt, headline, item.link]),
        headline,
        source: sourceName,
        ...norm,
        url: item.link || '',
        kind: 'NEWS',
        isRiskAlert: assessed.isRiskAlert,
        classification: assessed.classification,
        verificationStatus: assessed.verificationStatus,
        negatedRiskCleared: assessed.negatedRiskCleared,
      });
    }
    return { items: out, status: out.length > 0 ? 'SUCCESS_WITH_ITEMS' : 'SUCCESS_EMPTY' };
  } catch {
    return { items: [], status: 'FAILED' };
  }
}

function mapBseAnnouncementTag(ann: CorporateAnnouncementItem): string {
  const combined = `${ann.subject} ${ann.details}`.toLowerCase();
  if (/\b(dividend|interim dividend|final dividend)\b/i.test(combined)) {
    return 'Dividend';
  }
  if (ann.category === 'RESULTS_BOARD_MEETING' || /\b(result|quarter ended|board meeting)\b/i.test(combined)) {
    return 'Results';
  }
  if (/\b(acqui|merger|stake|buyout|joint venture)\b/i.test(combined)) {
    return 'Acquisition';
  }
  if (ann.category === 'ORDER_WIN' || /\b(order|contract|loa|awarded)\b/i.test(combined)) {
    return 'Order Win';
  }
  if (ann.category === 'CORPORATE_ACTION') return 'Corp Action';
  if (ann.category === 'EXPANSION_FUNDRAISE') return 'Expansion';
  return 'Announcement';
}

export function isRecentWithinDays(
  dateIso: string,
  maxDays = 14,
  referenceDateIso = toIstDateIso()
): boolean {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(dateIso) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(referenceDateIso) ||
    !Number.isFinite(maxDays) ||
    maxDays < 0
  ) {
    return false;
  }

  const itemMs = Date.parse(`${dateIso}T00:00:00Z`);
  const referenceMs = Date.parse(`${referenceDateIso}T00:00:00Z`);
  if (
    !Number.isFinite(itemMs) ||
    !Number.isFinite(referenceMs) ||
    new Date(itemMs).toISOString().slice(0, 10) !== dateIso ||
    new Date(referenceMs).toISOString().slice(0, 10) !== referenceDateIso
  ) {
    return false;
  }

  const ageDays = (referenceMs - itemMs) / 86_400_000;
  return ageDays >= 0 && ageDays <= maxDays;
}

export interface StockNewsFetcherDependencies {
  cacheRootDir?: string;
  now?: () => Date;
  fetchBse?: (symbol: string) => Promise<BseCorporateAnnouncementFetchResult>;
  fetchSharedRss?: () => Promise<SharedRssFetchResult>;
  fetchEthos?: (symbol: string, companyName: string) => Promise<EthosIndiaNewsResult>;
  fetchGoogleNews?: (symbol: string, companyName: string) => Promise<GoogleNewsFetchResult>;
}

const stockNewsInFlight = new Map<string, Promise<StockLiveNewsResponse>>();
const stockNewsForceInFlight = new Map<string, Promise<StockLiveNewsResponse>>();
const stockNewsRequestGeneration = new Map<string, number>();

export async function fetchStockNews(
  symbol: string,
  companyName = '',
  forceRefresh = false,
  deps: StockNewsFetcherDependencies = {}
): Promise<StockLiveNewsResponse> {
  const sym = symbol.trim().toUpperCase();
  const forcedFlight = stockNewsForceInFlight.get(sym);
  if (forcedFlight) return forcedFlight;
  if (!forceRefresh) {
    const normalFlight = stockNewsInFlight.get(sym);
    if (normalFlight) return normalFlight;
  }
  const generation = (stockNewsRequestGeneration.get(sym) ?? 0) + 1;
  stockNewsRequestGeneration.set(sym, generation);

  const task = (async (): Promise<StockLiveNewsResponse> => {
    const now = deps.now?.() ?? new Date();
    const todayIst = toIstDateIso(now);
    const rootDir = deps.cacheRootDir ?? process.cwd();
    const cache = loadDailyNewsCache(false, rootDir);
    const existing = cache.entries[sym];

    if (!forceRefresh && isStockNewsCacheCurrent(existing, todayIst)) {
      return sanitizeStockNewsResponseUrls({
        ...existing,
        items: ensureUniqueNewsItemIds(existing.items ?? []),
      });
    }
    if (!forceRefresh && isStockNewsCacheCoolingDown(existing, todayIst, now)) {
      return sanitizeStockNewsResponseUrls({
        ...existing!,
        items: ensureUniqueNewsItemIds(existing!.items ?? []),
      });
    }

    const fetchEthos = deps.fetchEthos ?? tryEthosIndiaNewsPackage;
    const fetchBse = deps.fetchBse ?? fetchBseCorporateAnnouncements;
    const fetchRss = deps.fetchSharedRss ?? getSharedIndianFinancialRss;
    const fetchGoogle = deps.fetchGoogleNews ?? fetchSymbolGoogleNewsRss;

    const [ethosRes, bseRes, sharedRssRes] = await Promise.allSettled([
      fetchEthos(sym, companyName),
      fetchBse(sym),
      fetchRss(),
    ]);

    const providerStatuses: StockNewsProviderStatus[] = [];
    const providers: string[] = [];
    const rawItems: StockLiveNewsItem[] = [];
    const fetchedAtUtc = now.toISOString();

    const ethosValue = ethosRes.status === 'fulfilled'
      ? ethosRes.value
      : { used: false, items: [], status: 'FAILED' as const };
    providerStatuses.push({
      provider: 'India News Tools',
      status: ethosValue.status,
      itemCount: ethosValue.items.length,
      required: false,
      fetchedAtUtc,
    });
    if (ethosValue.used) {
      providers.push('@ethosagent/tools-india-news');
      rawItems.push(...ethosValue.items);
    }

    const bseValue = bseRes.status === 'fulfilled'
      ? bseRes.value
      : { scripCode: '', items: [], boardResultDate: '', sourceStatus: 'FAILED' as const };
    providerStatuses.push({
      provider: 'BSE Corporate Announcements',
      status: bseValue.sourceStatus,
      itemCount: bseValue.items.length,
      required: true,
      fetchedAtUtc,
    });
    for (const item of bseValue.items) {
      const headline = item.subject.trim();
      if (!headline) continue;
      const assessed = assessStockNewsHeadline(headline, {
        source: 'BSE Corporate Announcement',
        kind: 'ANNOUNCEMENT',
        details: item.details,
        categoryHint: item.category,
      });
      const norm = normalizeDateFields(item.date ?? undefined);
      rawItems.push({
        id: buildStableNewsItemId('bse', [sym, item.date, headline, item.attachmentUrl]),
        headline,
        source: 'BSE Corporate Announcement',
        publishedAt: norm.publishedAt,
        dateIso: norm.dateIso,
        fetchedAtUtc: norm.fetchedAtUtc,
        dateStatus: norm.dateStatus,
        ageDays: norm.ageDays,
        isFresh: norm.isFresh,
        url: item.attachmentUrl || '',
        kind: 'ANNOUNCEMENT',
        announcementTag: item.category,
        isRiskAlert: assessed.isRiskAlert,
        classification: assessed.classification,
        verificationStatus: assessed.verificationStatus,
        negatedRiskCleared: assessed.negatedRiskCleared,
      });
    }
    if (bseValue.items.length > 0) providers.push('BSE Corporate Announcements');

    const rssValue = sharedRssRes.status === 'fulfilled'
      ? sharedRssRes.value
      : {
          items: [],
          providerStatuses: [],
          coverageComplete: false,
          fetchedAtUtc,
        };
    const rssMatchedByProvider = new Map<string, number>();
    const recentRssMatchedItems: Array<{ headline: string; dateIso: string }> = [];
    const matcher = buildEntityMatcher(sym, companyName);
    for (const item of rssValue.items) {
      if (!matcher(item.title)) continue;
      rssMatchedByProvider.set(item.provider, (rssMatchedByProvider.get(item.provider) ?? 0) + 1);
      if (item.dateStatus === 'VERIFIED' && typeof item.ageDays === 'number' && item.ageDays >= 0 && item.ageDays <= 7) {
        const isSyndicatedDuplicate = recentRssMatchedItems.some((existing) =>
          areHeadlinesDuplicate(existing.headline, item.title, existing.dateIso, item.dateIso, 2)
        );
        if (!isSyndicatedDuplicate) {
          recentRssMatchedItems.push({ headline: item.title, dateIso: item.dateIso || '' });
        }
      }
      const assessed = assessStockNewsHeadline(item.title, {
        source: item.source,
        kind: 'NEWS',
      });
      const norm = normalizeDateFields(item.publishedAt ?? undefined);
      rawItems.push({
        id: buildStableNewsItemId('rss', [item.source, item.publishedAt, item.title, item.link]),
        headline: item.title,
        source: item.source,
        ...norm,
        url: item.link,
        kind: 'NEWS',
        isRiskAlert: assessed.isRiskAlert,
        classification: assessed.classification,
        verificationStatus: assessed.verificationStatus,
        negatedRiskCleared: assessed.negatedRiskCleared,
      });
    }
    providerStatuses.push(
      ...(sharedRssRes.status === 'rejected'
        ? [{
            provider: 'Public financial RSS feeds',
            status: 'FAILED' as const,
            itemCount: 0,
            required: true,
            fetchedAtUtc,
          }]
        : rssValue.providerStatuses.map((status) => {
          const matchedCount = rssMatchedByProvider.get(status.provider) ?? 0;
          const matchedStatus: StockNewsProviderStatus['status'] = status.status === 'FAILED'
            ? 'FAILED'
            : matchedCount > 0
              ? 'SUCCESS_WITH_ITEMS'
              : 'SUCCESS_EMPTY';
          return {
            ...status,
            status: matchedStatus,
            itemCount: matchedCount,
          };
        })
    ));
    if (rssMatchedByProvider.size > 0) {
      for (const item of rssValue.items) {
        if (rssMatchedByProvider.has(item.provider) && !providers.includes(item.source)) {
          providers.push(item.source);
        }
      }
    }

    // Stale RSS matches must not suppress the targeted Google News fallback.
    let googleStatus: StockNewsProviderStatus;
    if (recentRssMatchedItems.length < 5) {
      let googleRes: GoogleNewsFetchResult;
      try {
        googleRes = await fetchGoogle(sym, companyName);
      } catch {
        googleRes = { items: [], status: 'FAILED' };
      }
      const googleItems = googleRes.items.filter((item) =>
        isGoogleNewsFallbackItemEligible({
          headline: item.headline,
          url: item.url,
          dateStatus: item.dateStatus,
          ageDays: item.ageDays,
        })
      );
      rawItems.push(...googleItems);
      const filteredStatus: StockNewsProviderStatus['status'] =
        googleRes.status === 'SUCCESS_WITH_ITEMS' && googleItems.length === 0
          ? 'SUCCESS_EMPTY'
          : googleRes.status;
      googleStatus = {
        provider: 'Google News RSS',
        status: filteredStatus,
        itemCount: googleItems.length,
        required: true,
        fetchedAtUtc,
      };
      if (googleItems.length > 0 && !providers.includes('Google News RSS')) {
        providers.push('Google News RSS');
      }
    } else {
      googleStatus = {
        provider: 'Google News RSS',
        status: 'SKIPPED',
        itemCount: 0,
        required: false,
        fetchedAtUtc,
      };
    }
    providerStatuses.push(googleStatus);

    const bseComplete = ['SUCCESS_WITH_ITEMS', 'SUCCESS_EMPTY', 'NOT_APPLICABLE'].includes(bseValue.sourceStatus);
    const googleComplete = googleStatus.status !== 'FAILED' && googleStatus.status !== 'PARTIAL';
    const coverageComplete =
      bseRes.status === 'fulfilled' &&
      bseComplete &&
      sharedRssRes.status === 'fulfilled' &&
      rssValue.coverageComplete &&
      googleComplete;

    const priorItems = existing?.cacheDateIst === todayIst ? existing.items ?? [] : [];
    const deduped = deduplicateStockLiveNewsItems([...priorItems, ...rawItems]);

    const recentAnn = deduped.find(
      (item) => item.kind === 'ANNOUNCEMENT' && isRecentWithinDays(item.dateIso, 21)
    );
    const keywordAnn = !recentAnn
      ? deduped.find(
          (item) =>
            isRecentWithinDays(item.dateIso, 14) &&
            /\b(q[1-4]|results|dividend|acqui|order win|contract|bonus|buyback|split)\b/i.test(
              item.headline
            )
        )
      : null;

    const activeAnn = recentAnn || keywordAnn;
    const hasRecentAnnouncement = Boolean(activeAnn);
    const recentAnnouncementLabel = activeAnn
      ? activeAnn.announcementTag || 'News'
      : '';
    const hasRiskAlert = deduped.some((item) => item.isRiskAlert);
    const uniqueItems = ensureUniqueNewsItemIds(deduped);
    const retryAfterUtc = coverageComplete
      ? null
      : new Date(now.getTime() + (providerStatuses.filter((status) => status.required && status.status === 'FAILED').length > 0 ? 2 : 5) * 60 * 1000).toISOString();

    const response: StockLiveNewsResponse = {
      symbol: sym,
      companyName: companyName || sym,
      cacheDateIst: todayIst,
      coverageVersion: STOCK_NEWS_COVERAGE_VERSION,
      coverageComplete,
      retryAfterUtc,
      providerStatuses,
      fetchedAtUtc,
      providerUsed: providers.length > 0
        ? [...new Set(providers)].join(' + ')
        : existing?.cacheDateIst === todayIst && existing.providerUsed
          ? existing.providerUsed
          : 'No matching headlines from available sources',
      hasRecentAnnouncement,
      recentAnnouncementLabel,
      hasRiskAlert,
      items: uniqueItems,
    };

    const safeResponse = sanitizeStockNewsResponseUrls(response);
    // Older in-flight responses may resolve, but must not overwrite a newer refresh.
    if (stockNewsRequestGeneration.get(sym) === generation) {
      await saveDailyNewsEntry(safeResponse, rootDir);
    }
    return safeResponse;
  })();

  const flights = forceRefresh ? stockNewsForceInFlight : stockNewsInFlight;
  flights.set(sym, task);
  try {
    return await task;
  } finally {
    if (flights.get(sym) === task) flights.delete(sym);
    if (!stockNewsInFlight.has(sym) && !stockNewsForceInFlight.has(sym)) {
      stockNewsRequestGeneration.delete(sym);
    }
  }
}

export function loadCachedStockNewsEventsBySymbol(
  rootDir = process.cwd()
): Map<string, HistoricalCatalystEvent[]> {
  const out = new Map<string, HistoricalCatalystEvent[]>();
  const cache = readJsonSafe<Partial<DailyNewsCacheFile>>(
    path.join(rootDir, 'data', 'research', 'daily_stock_news_cache.json'),
    { entries: {} },
    { validate: isNewsCacheShape }
  );
  const entries = cache.entries && typeof cache.entries === 'object' ? cache.entries : {};
  for (const [rawSym, entry] of Object.entries(entries)) {
    const sym = String(entry?.symbol || rawSym).trim().toUpperCase();
    if (!sym || !Array.isArray(entry?.items)) continue;
    const list: HistoricalCatalystEvent[] = [];
    for (const item of entry.items) {
      if (!item || item.dateStatus === 'UNDATED' || item.dateStatus === 'UNVERIFIED') continue;
      const dateIso = typeof item.dateIso === 'string' ? item.dateIso.trim().slice(0, 10) : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) continue;
      list.push({
        dateIso,
        kind: item.kind === 'ANNOUNCEMENT' ? 'ANNOUNCEMENT' : 'NEWS',
        title: String(item.headline || '').trim(),
        source: String(item.source || 'Daily Stock News').trim(),
      });
    }
    if (list.length > 0) out.set(sym, list);
  }
  return out;
}

export function loadCachedStockNewsUrlsBySymbol(
  rootDir = process.cwd()
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const cache = readJsonSafe<Partial<DailyNewsCacheFile>>(
    path.join(rootDir, 'data', 'research', 'daily_stock_news_cache.json'),
    { entries: {} },
    { validate: isNewsCacheShape }
  );
  const entries = cache.entries && typeof cache.entries === 'object' ? cache.entries : {};
  for (const [rawSym, entry] of Object.entries(entries)) {
    const sym = String(entry?.symbol || rawSym).trim().toUpperCase();
    if (!sym || !Array.isArray(entry?.items)) continue;
    const urlMap = new Map<string, string>();
    for (const item of entry.items) {
      const headline = String(item?.headline || '').trim();
      const url = safeExternalHttpsUrl(item?.url) ?? '';
      if (headline && url) {
        urlMap.set(headline.toLowerCase(), url);
        urlMap.set(headline, url);
      }
    }
    if (urlMap.size > 0) out.set(sym, urlMap);
  }
  return out;
}
