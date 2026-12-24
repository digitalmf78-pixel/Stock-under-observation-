import { isAdjacentEpsQuarter } from './epsProvenance.ts';
import { auditSevenMetricProfile } from './fundamentalAudit.ts';
import { selectOfficialMetricOverrides } from './fundamentalMetricMerge.ts';
import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWriteJsonSync,
  readJsonSafe,
  withFileLock,
} from './filePersistence.ts';
import { parseJsonResponseSafe } from './safeHttpJson.ts';
import { hasUnattemptedNseXbrlFiling, sortNseXbrlFilings } from './fundamentalXbrlCache.ts';
import type {
  EpsFieldProvenance,
  FundamentalMetricEvidence,
  FundamentalPeriodType,
  FundamentalReportingBasis,
  QuarterlyFinancialPoint,
  ResultDateStatus,
  SevenMetricKey,
  XbrlFiling,
} from '../src/types/trading.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface AnnualStatementYear {
  asOfDate: string;
  revenue: number | null;
  grossProfit: number | null;
  netIncome: number | null;
  ebit: number | null;
  ebitda?: number | null;
  interestExpense: number | null;
  totalAssets: number | null;
  currentAssets: number | null;
  currentLiabilities: number | null;
  equity: number | null;
  totalDebt: number | null;
  cash?: number | null;
  ocf: number | null;
  fcf: number | null;
  shares: number | null;
  dilutedEps: number | null;
}

export interface ScreenerShareholdingQuarter {
  period: string;
  promoterPct: number | null;
  fiiPct: number | null;
  diiPct: number | null;
  mfPct?: number | null;
}

export interface IndianFundamentalsPayload {
  symbol: string;
  asOfDate: string;
  source: string;
  sourceUrl: string;
  sources: string[];
  reportingBasis?: FundamentalReportingBasis;
  financialPeriodEnd: string;
  publicationDate?: string;
  officialFilingUrl?: string;
  officialFilingSource?: string;
  bseFilingVerified?: boolean;
  bseQuoteMapped?: boolean;
  bseFilingUrl?: string;
  bseFilingPeriod?: string;
  companyName: string;
  instrumentType?: string;
  providerSector: string;
  bseScripCode?: string;
  nextEarningsDate?: string;
  isEarningsDateEstimate?: boolean;
  resultDateStatus?: ResultDateStatus;
  resultDateSource?: string;
  resultDateUpdatedUtc?: string;
  quarterlyHistory?: QuarterlyFinancialPoint[];
  marketCapInr: number | null;
  freeFloatMcapInr: number | null;
  enterpriseValueInr: number | null;
  currentPrice: number | null;
  trailingPE: number | null;
  bookValuePerShare: number | null;
  priceToBook: number | null;
  dividendYieldPct: number | null;
  roePct: number | null;
  rocePct: number | null;
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  profitGrowthClassification?: string;
  debtToEquity: number | null;
  interestCoverage: number | null;
  interestCoverageStatus?: string;
  operatingCashFlowInr: number | null;
  freeCashFlowInr: number | null;
  sharesOutstanding: number | null;
  evToEbitda: number | null;
  epsCurr: number | null;
  epsPrev: number | null;
  epsCurrPeriod: string;
  epsPrevPeriod: string;
  epsTtmCurr: number | null;
  epsTtmPrev: number | null;
  epsPrevProvenance?: EpsFieldProvenance;
  epsCurrProvenance?: EpsFieldProvenance;
  epsTtmPrevProvenance?: EpsFieldProvenance;
  epsTtmCurrProvenance?: EpsFieldProvenance;
  promoterHoldingPct: number | null;
  fiiHoldingPct: number | null;
  diiHoldingPct: number | null;
  mfHoldingPct?: number | null;
  promoterPledgePct?: number | null;
  isFinancingFormat?: boolean;
  publicHoldingPct: number | null;
  shareholdingQuarters: ScreenerShareholdingQuarter[];
  annualYears: AnnualStatementYear[];
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
  fetchedAtUtc: string;
  /** Latest official NSE XBRL filing URL already attempted for this cache record. */
  bseAttemptedAtUtc?: string;
  bseResultStatus?: 'NO_MAPPING' | 'REQUEST_FAILED' | 'NO_DATED_EPS' | 'DATED_EPS';
  bseProbeStatus?: 'FILING' | 'QUOTE_ONLY' | 'UNAVAILABLE' | 'FAILED';
  xbrlAttemptedFilingUrl?: string;
}

export interface ParsedXbrlMetrics {
  derivedDebtToEquity?: boolean;
  quarter?: { revenue: number | null; profit: number | null; banking?: true };
  revenueComparisonUrl?: string;
  profitComparisonUrl?: string;
  annual?: { derivedRoce?: boolean; rocePct: number | null; operatingCashFlowInr: number | null };
  periodEnd: string;
  basis: FundamentalReportingBasis;
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  epsCurr: number | null;
  epsPrev: number | null;
  epsCurrPeriod: string;
  epsPrevPeriod: string;
}

export type ProfitGrowthClassification =
  | 'COMPARABLE_GROWTH'
  | 'COMPARABLE_DECLINE'
  | 'COMPARABLE_FLAT'
  | 'SWUNG_TO_LOSS'
  | 'TURNAROUND'
  | 'LOSS_REDUCTION'
  | 'LOSS_EXPANSION'
  | 'LOSS_UNCHANGED'
  | 'ZERO_PRIOR'
  | 'MISSING';

export interface ProfitGrowthResult {
  pct: number | null;
  classification: ProfitGrowthClassification;
  comparable: boolean;
  label: string;
}

/**
 * Evaluate YoY Net Profit change across all sign combinations (+/+, -/+, +/-, -/-, 0 prior).
 * Never reports a reduction in losses (-/-) or turnaround (-/+) as a positive YoY percentage.
 */
export function evaluateProfitGrowth(
  curr: number | null,
  prev: number | null
): ProfitGrowthResult {
  if (
    curr === null ||
    prev === null ||
    !Number.isFinite(curr) ||
    !Number.isFinite(prev)
  ) {
    return {
      pct: null,
      classification: 'MISSING',
      comparable: false,
      label: 'Missing profit period data',
    };
  }

  if (prev === 0) {
    return {
      pct: null,
      classification: 'ZERO_PRIOR',
      comparable: false,
      label:
        curr > 0
          ? 'Non-comparable (Zero prior profit to positive profit)'
          : curr < 0
            ? 'Non-comparable (Zero prior profit to loss)'
            : 'Non-comparable (Zero profit in both periods)',
    };
  }

  if (prev < 0) {
    if (curr > 0) {
      return {
        pct: null,
        classification: 'TURNAROUND',
        comparable: false,
        label: 'Turnaround (Loss to Profit)',
      };
    }
    if (curr === 0) {
      return {
        pct: null,
        classification: 'TURNAROUND',
        comparable: false,
        label: 'Break-even from Prior Loss',
      };
    }
    if (curr > prev) {
      return {
        pct: null,
        classification: 'LOSS_REDUCTION',
        comparable: false,
        label: 'Loss Narrowed (Non-comparable)',
      };
    }
    if (curr < prev) {
      return {
        pct: null,
        classification: 'LOSS_EXPANSION',
        comparable: false,
        label: 'Loss Widened (Non-comparable)',
      };
    }
    return {
      pct: null,
      classification: 'LOSS_UNCHANGED',
      comparable: false,
      label: 'Unchanged Loss (Non-comparable)',
    };
  }

  const pct = Number((((curr - prev) / prev) * 100).toFixed(2));
  if (curr < 0) {
    return {
      pct,
      classification: 'SWUNG_TO_LOSS',
      comparable: true,
      label: `Swung to Loss (${pct.toFixed(2)}%)`,
    };
  }
  if (curr > prev) {
    return {
      pct,
      classification: 'COMPARABLE_GROWTH',
      comparable: true,
      label: 'Profit Growth',
    };
  }
  if (curr < prev) {
    return {
      pct,
      classification: 'COMPARABLE_DECLINE',
      comparable: true,
      label: 'Profit Decline',
    };
  }
  return {
    pct: 0,
    classification: 'COMPARABLE_FLAT',
    comparable: true,
    label: 'Flat Profit',
  };
}

/**
 * Compute comparable YoY percentage change.
 * Returns null whenever prior period value is <= 0 (non-comparable / turnaround / loss-reduction)
 * or either input is missing/non-finite.
 */
export function computeYoYPct(curr: number | null, prev: number | null): number | null {
  if (
    curr === null ||
    prev === null ||
    !Number.isFinite(curr) ||
    !Number.isFinite(prev) ||
    prev <= 0
  ) {
    return null;
  }
  return Number((((curr - prev) / prev) * 100).toFixed(2));
}

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
let memoryFundCache: Record<string, IndianFundamentalsPayload> | null = null;
let memoryFundCacheMtimeMs: number | null = null;

function readFileMtimeMs(file: string): number | null {
  try {
    return fs.existsSync(file) ? fs.statSync(file).mtimeMs : null;
  } catch {
    return null;
  }
}

// Screener.in rate limiter & HTTP 429 circuit breaker
const SCREENER_MIN_GAP_MS = 350;
const SCREENER_MAX_CONCURRENT = 2;
let screenerActiveCount = 0;
let screenerLastReqMs = 0;
let screenerCooldownUntilMs = 0;
let screener429Count = 0;
const screenerWaitQueue: Array<() => void> = [];

export function getScreenerRateLimitState(): {
  cooldownActive: boolean;
  cooldownRemainingSec: number;
  activeRequests: number;
  queuedRequests: number;
  rateLimit429Hits: number;
} {
  const remMs = Math.max(0, screenerCooldownUntilMs - Date.now());
  return {
    cooldownActive: remMs > 0,
    cooldownRemainingSec: Math.ceil(remMs / 1000),
    activeRequests: screenerActiveCount,
    queuedRequests: screenerWaitQueue.length,
    rateLimit429Hits: screener429Count,
  };
}

async function acquireScreenerSlot(): Promise<void> {
  while (screenerActiveCount >= SCREENER_MAX_CONCURRENT) {
    await new Promise<void>((resolve) => screenerWaitQueue.push(resolve));
  }
  screenerActiveCount += 1;
  const elapsed = Date.now() - screenerLastReqMs;
  if (elapsed < SCREENER_MIN_GAP_MS) {
    await new Promise((r) => setTimeout(r, SCREENER_MIN_GAP_MS - elapsed));
  }
  screenerLastReqMs = Date.now();
}

function releaseScreenerSlot(): void {
  screenerActiveCount = Math.max(0, screenerActiveCount - 1);
  const next = screenerWaitQueue.shift();
  if (next) next();
}

export async function rateLimitedScreenerFetch(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 8000,
  maxRetries = 1
): Promise<Response | null> {
  if (Date.now() < screenerCooldownUntilMs) {
    return null;
  }
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await acquireScreenerSlot();
    try {
      if (Date.now() < screenerCooldownUntilMs) {
        return null;
      }
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status === 403) {
        screener429Count += 1;
        const retryAfterSec = Number(res.headers.get('retry-after') || '45');
        const cooldownMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(120_000, Math.max(15_000, retryAfterSec * 1000))
            : 45_000;
        screenerCooldownUntilMs = Math.max(screenerCooldownUntilMs, Date.now() + cooldownMs);
        return null;
      }
      if (res.status >= 500 && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return res;
    } catch {
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      return null;
    } finally {
      releaseScreenerSlot();
    }
  }
  return null;
}

function indianCachePath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'indian_fundamentals_cache.json');
}

function bseScripMapPath(): string {
  return path.join(process.cwd(), 'data', 'research', 'bse_scrip_map.json');
}

function screenerCachePath(): string {
  return path.join(process.cwd(), 'data', 'research', 'bot_screener_cache.json');
}

function isPlainObjectRecord<T>(val: unknown): val is Record<string, T> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function loadIndianFundamentalsCache(
  rootDir?: string
): Record<string, IndianFundamentalsPayload> {
  if (rootDir) {
    const isolatedFile = path.join(rootDir, 'data', 'research', 'indian_fundamentals_cache.json');
    return readJsonSafe<Record<string, IndianFundamentalsPayload>>(isolatedFile, {}, {
      validate: isPlainObjectRecord<IndianFundamentalsPayload>,
    });
  }
  const file = indianCachePath();
  const currentMtime = readFileMtimeMs(file);
  if (memoryFundCache && currentMtime !== null && currentMtime === memoryFundCacheMtimeMs) {
    return memoryFundCache;
  }
  memoryFundCache = readJsonSafe<Record<string, IndianFundamentalsPayload>>(file, {}, {
    validate: isPlainObjectRecord<IndianFundamentalsPayload>,
  });
  memoryFundCacheMtimeMs = readFileMtimeMs(file);
  return memoryFundCache;
}

export async function saveIndianFundamentalsEntry(
  entry: IndianFundamentalsPayload,
  rootDir = process.cwd()
): Promise<void> {
  const file = indianCachePath(rootDir);
  await withFileLock(file, () => {
    const currentMtime = rootDir === process.cwd() ? readFileMtimeMs(file) : null;
    const canReuseMemory =
      rootDir === process.cwd() &&
      memoryFundCache !== null &&
      currentMtime !== null &&
      currentMtime === memoryFundCacheMtimeMs;
    const cache = canReuseMemory
      ? memoryFundCache!
      : readJsonSafe<Record<string, IndianFundamentalsPayload>>(file, {}, {
          validate: isPlainObjectRecord<IndianFundamentalsPayload>,
          throwOnCorruptWithoutBackup: true,
        });
    const previous = cache[entry.symbol];
    // Result announcements have their own lifecycle, independent of statement refreshes.
    if (previous?.resultDateStatus === 'OFFICIAL' && previous.nextEarningsDate &&
        previous.nextEarningsDate >= toIstDateIso() && entry.resultDateStatus !== 'OFFICIAL') {
      entry = {
        ...entry, nextEarningsDate: previous.nextEarningsDate, resultDateStatus: 'OFFICIAL',
        isEarningsDateEstimate: false, resultDateSource: previous.resultDateSource,
        resultDateUpdatedUtc: previous.resultDateUpdatedUtc,
      };
    }
    const sameBasis = previous && entry.reportingBasis && entry.reportingBasis !== 'UNKNOWN' &&
      entry.reportingBasis === previous.reportingBasis;
    if (previous?.financialPeriodEnd && previous.financialPeriodEnd > (entry.financialPeriodEnd || '')) {
      if (entry.resultDateStatus === 'OFFICIAL' && entry.nextEarningsDate &&
          entry.nextEarningsDate >= toIstDateIso() &&
          (entry.resultDateUpdatedUtc || '') > (previous.resultDateUpdatedUtc || '')) {
        cache[entry.symbol] = {
          ...previous, nextEarningsDate: entry.nextEarningsDate, resultDateStatus: 'OFFICIAL',
          isEarningsDateEstimate: false, resultDateSource: entry.resultDateSource,
          resultDateUpdatedUtc: entry.resultDateUpdatedUtc,
        };
        atomicWriteJsonSync(file, cache, { preserveBackup: true });
      }
      if (rootDir === process.cwd()) {
        memoryFundCache = cache;
        memoryFundCacheMtimeMs = readFileMtimeMs(file);
      }
      return;
    }
    if (sameBasis && previous.financialPeriodEnd && previous.financialPeriodEnd === entry.financialPeriodEnd &&
        previous.metricEvidence && !previous.sources?.some(source => /yahoo/i.test(source))) {
      const old = selectOfficialMetricOverrides(previous, auditSevenMetricProfile(previous).metricChecks);
      const fresh = selectOfficialMetricOverrides(entry, auditSevenMetricProfile(entry).metricChecks);
      const evidence = { ...entry.metricEvidence };
      entry = { ...entry, metricEvidence: evidence };
      for (const key of Object.keys(old.values) as SevenMetricKey[]) {
        const prior = old.evidence[key];
        if (!prior || prior.basis !== entry.reportingBasis || fresh.evidence[key] ||
            (entry.officialFilingUrl && entry.officialFilingUrl !== prior.sourceUrl)) continue;
        entry[key] = old.values[key]!;
        evidence[key] = prior;
        if (key === 'profitGrowthPct') entry.profitGrowthClassification = previous.profitGrowthClassification;
        if (key === 'interestCoverage') entry.interestCoverageStatus = previous.interestCoverageStatus;
        entry.sources = Array.from(new Set([...entry.sources, prior.source]));
        entry.source = entry.sources.join(' + ');
      }
    }
    const replacedMixedHistory = entry.reportingBasis === 'STANDALONE' && entry.quarterlyHistory?.length &&
      previous?.sourceUrl?.endsWith('/consolidated/') && entry.sourceUrl !== previous.sourceUrl;
    if (sameBasis && previous.quarterlyHistory?.length && !replacedMixedHistory) {
      const history = new Map(previous.quarterlyHistory
        .filter(q => !q.basis || q.basis === entry.reportingBasis)
        .map(q => [q.period, q]));
      for (const q of entry.quarterlyHistory ?? []) history.set(q.period, q);
      entry = { ...entry, quarterlyHistory: [...history.values()].sort((a,b) => a.period.localeCompare(b.period)) };
    }
    cache[entry.symbol] = entry;
    atomicWriteJsonSync(file, cache, { preserveBackup: true });
    if (rootDir === process.cwd()) {
      memoryFundCache = cache;
      memoryFundCacheMtimeMs = readFileMtimeMs(file);
    }
  });
}

export async function evictIndianFundamentalsCacheStore(symbol?: string): Promise<number> {
  const file = indianCachePath();
  return withFileLock(file, () => {
    const cache = readJsonSafe<Record<string, IndianFundamentalsPayload>>(file, {}, {
      validate: isPlainObjectRecord<IndianFundamentalsPayload>,
      throwOnCorruptWithoutBackup: true,
    });
    if (symbol) {
      const sym = symbol.trim().toUpperCase();
      const existed = sym in cache;
      delete cache[sym];
      if (memoryFundCache) delete memoryFundCache[sym];
      if (existed) {
        atomicWriteJsonSync(file, cache, { preserveBackup: true });
        memoryFundCacheMtimeMs = readFileMtimeMs(file);
      }
      return existed ? 1 : 0;
    }
    const count = Object.keys(cache).length;
    memoryFundCache = {};
    if (count > 0) {
      atomicWriteJsonSync(file, {}, { preserveBackup: true });
      memoryFundCacheMtimeMs = readFileMtimeMs(file);
    }
    return count;
  });
}

async function syncScreenerShareholdingCache(entry: IndianFundamentalsPayload): Promise<void> {
  if (entry.shareholdingQuarters.length === 0) return;
  try {
    const file = screenerCachePath();
    await withFileLock(file, () => {
      const existing = readJsonSafe<Record<string, unknown>>(file, {}, {
        validate: isPlainObjectRecord<unknown>,
        throwOnCorruptWithoutBackup: true,
      });
      existing[entry.symbol] = {
        symbol: entry.symbol,
        fetchedAtUtc: entry.fetchedAtUtc,
        quarters: entry.shareholdingQuarters,
        latestPromoterPct: entry.promoterHoldingPct,
        latestFiiPct: entry.fiiHoldingPct,
        latestDiiPct: entry.diiHoldingPct,
        latestMfPct: entry.mfHoldingPct ?? null,
        latestPledgePct: entry.promoterPledgePct ?? null,
      };
      atomicWriteJsonSync(file, existing, { preserveBackup: true });
    });
  } catch {
    // non-fatal
  }
}

export function loadBseScripMap(): Record<string, string> {
  return readJsonSafe<Record<string, string>>(bseScripMapPath(), {}, {
    validate: isPlainObjectRecord<string>,
  });
}

async function saveBseScripCode(sym: string, code: string): Promise<void> {
  if (!sym || !code) return;
  const file = bseScripMapPath();
  await withFileLock(file, () => {
    const map = readJsonSafe<Record<string, string>>(file, {}, {
      validate: isPlainObjectRecord<string>,
      throwOnCorruptWithoutBackup: true,
    });
    if (map[sym] === code) return;
    map[sym] = code;
    atomicWriteJsonSync(file, map, { pretty: true, preserveBackup: true });
  });
}

function toIstDateIso(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function cleanHtmlText(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#8377;|₹/g, '₹')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIndianNum(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[₹,%Cr,\s]/gi, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—' || cleaned === 'N/A') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function periodHeaderToIso(label: string): string {
  const cleaned = String(label || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
  // Supports annotated headers from Screener such as "Mar 2026 (S)" or "Mar 2009 18m"
  const m = cleaned.match(/^([A-Za-z]{3})[\s-]+(\d{2,4})(?:\s*\([^)]*\)|\s+\d+m|\s+TTM)?$/i)
    ?? cleaned.match(/^([A-Za-z]{3})[\s-]+(\d{2,4})\b/);
  if (!m) return '';
  const monthIdx: Record<string, number> = {
    JAN: 1,
    FEB: 2,
    MAR: 3,
    APR: 4,
    MAY: 5,
    JUN: 6,
    JUL: 7,
    AUG: 8,
    SEP: 9,
    OCT: 10,
    NOV: 11,
    DEC: 12,
  };
  const monthNum = monthIdx[m[1].toUpperCase()];
  if (!monthNum) return '';
  const year = m[2].length === 2 ? Number(`20${m[2]}`) : Number(m[2]);
  if (!Number.isFinite(year) || year < 1990 || year > 2100) return '';
  const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  return `${year}-${String(monthNum).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

interface ParsedScreenerTable {
  headers: string[];
  rows: Map<string, string[]>;
}

function parseScreenerSectionTable(html: string, sectionId: string): ParsedScreenerTable | null {
  const secMatch = html.match(
    new RegExp(`<section[^>]*id=["']${sectionId}["'][\\s\\S]*?<\\/section>`, 'i')
  );
  const tblMatch = secMatch?.[0]?.match(/<table[\s\S]*?<\/table>/i);
  if (!tblMatch) return null;

  const tableHtml = tblMatch[0];
  const theadMatch = tableHtml.match(/<thead[\s\S]*?<\/thead>/i);
  const headerSource = theadMatch ? theadMatch[0] : tableHtml;
  const headers = [...headerSource.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
    cleanHtmlText(m[1])
  );
  if (headers.length < 2) return null;

  const tbodyMatch = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/i);
  const bodySource = tbodyMatch ? tbodyMatch[0] : tableHtml;
  const rows = new Map<string, string[]>();

  for (const tr of bodySource.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((td) => cleanHtmlText(td[1]));
    if (tds.length < 2) continue;
    const rawName = tds[0].replace(/\s*\+\s*$/, '').trim().toLowerCase();
    if (!rawName) continue;
    rows.set(rawName, tds);
  }
  return { headers, rows };
}

function findRow(table: ParsedScreenerTable | null, candidates: string[]): string[] | null {
  if (!table) return null;
  for (const c of candidates) {
    const exact = table.rows.get(c.toLowerCase());
    if (exact) return exact;
  }
  for (const c of candidates) {
    const lc = c.toLowerCase();
    for (const [k, v] of table.rows.entries()) {
      if (k.startsWith(lc) || k.includes(lc)) return v;
    }
  }
  return null;
}

type ScheduleMap = Record<string, Record<string, unknown>>;

export async function fetchScreenerSchedule(
  companyId: string,
  parent: string,
  section: string,
  isConsolidated: boolean,
  options?: { fetchImpl?: typeof fetch }
): Promise<ScheduleMap | null> {
  const consParam = isConsolidated ? '&consolidated=' : '';
  const url = `https://www.screener.in/api/company/${encodeURIComponent(
    companyId
  )}/schedules/?parent=${encodeURIComponent(parent)}&section=${encodeURIComponent(
    section
  )}${consParam}`;
  try {
    const reqHeaders = {
      'User-Agent': UA,
      Accept: 'application/json',
      Referer: 'https://www.screener.in/',
    };
    const res = options?.fetchImpl
      ? await options.fetchImpl(url, { headers: reqHeaders, signal: AbortSignal.timeout(5500) })
      : await rateLimitedScreenerFetch(url, reqHeaders, 5500, 1);
    if (!res || !res.ok) return null;
    const parsed = await parseJsonResponseSafe<ScheduleMap>(res, 'Screener.in schedule API');
    if (!parsed.ok || !parsed.data || typeof parsed.data !== 'object') {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function readScheduleNumber(
  schedule: ScheduleMap | null,
  rowCandidates: string[],
  periodHeader: string
): number | null {
  if (!schedule) return null;
  for (const key of Object.keys(schedule)) {
    const kl = key.toLowerCase();
    if (rowCandidates.some((c) => kl.includes(c.toLowerCase()))) {
      const row = schedule[key];
      if (!row || typeof row !== 'object') continue;
      const raw = row[periodHeader];
      if (typeof raw === 'string' || typeof raw === 'number') {
        const parsed = parseIndianNum(String(raw));
        if (parsed !== null) return parsed;
      }
      const tooltips = row.tooltips as Record<string, string> | undefined;
      if (tooltips && typeof tooltips[periodHeader] === 'string') {
        const parsed = parseIndianNum(tooltips[periodHeader]);
        if (parsed !== null) return parsed;
      }
    }
  }
  return null;
}

function sumScheduleAllItems(schedule: ScheduleMap | null, periodHeader: string): number | null {
  if (!schedule) return null;
  let sum = 0;
  let count = 0;
  for (const row of Object.values(schedule)) {
    if (!row || typeof row !== 'object') continue;
    const raw = row[periodHeader];
    if (typeof raw === 'string' || typeof raw === 'number') {
      const v = parseIndianNum(String(raw));
      if (v !== null) {
        sum += v;
        count++;
      }
    }
  }
  return count > 0 ? sum : null;
}

function screenerQuarterRows(qtrTable: ParsedScreenerTable) {
  const qHeaders = qtrTable.headers;
  const qSales = findRow(qtrTable, ['sales', 'revenue']);
  const qOpProfit = findRow(qtrTable, ['operating profit', 'financing profit']);
  const qOpm = findRow(qtrTable, ['opm %', 'financing margin %']);
  const qProfit = findRow(qtrTable, ['net profit']);
  const qEps = findRow(qtrTable, ['eps in rs']);

  const validQCols: Array<{ col: number; iso: string; label: string }> = [];
  for (let c = 1; c < qHeaders.length; c++) {
    const iso = periodHeaderToIso(qHeaders[c]);
    if (iso) validQCols.push({ col: c, iso, label: qHeaders[c] });
  }

  const points = validQCols
    .slice(-8)
    .map((q) => {
      const salesCr = qSales ? parseIndianNum(qSales[q.col]) : null;
      const operatingProfitCr = qOpProfit ? parseIndianNum(qOpProfit[q.col]) : null;
      let opmPct = qOpm ? parseIndianNum(qOpm[q.col]) : null;
      if (opmPct === null && operatingProfitCr !== null && salesCr !== null && salesCr > 0) {
        opmPct = Number(((operatingProfitCr / salesCr) * 100).toFixed(2));
      }
      const netProfitCr = qProfit ? parseIndianNum(qProfit[q.col]) : null;
      const eps = qEps ? parseIndianNum(qEps[q.col]) : null;
      return {
        period: q.iso,
        label: q.label,
        salesCr,
        operatingProfitCr,
        opmPct,
        netProfitCr,
        eps,
      };
    })
    .filter(
      (q) =>
        q.salesCr !== null ||
        q.operatingProfitCr !== null ||
        q.netProfitCr !== null ||
        q.eps !== null
    )
    .sort((a, b) => a.period.localeCompare(b.period));

  return { points, validQCols, qSales, qProfit, qEps };
}

function readScreenerTopRatios(html: string) {
  const topRatios = new Map<string, number>();
  for (const li of html.matchAll(/<li[^>]*class="flex flex-space-between"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const nameMatch = li[1].match(/<span[^>]*class="name"[^>]*>([\s\S]*?)<\/span>/i);
    const valMatch = li[1].match(/<span[^>]*class="nowrap value"[^>]*>([\s\S]*?)<\/span>/i);
    const name = cleanHtmlText(nameMatch?.[1] || '').toLowerCase();
    const val = parseIndianNum(cleanHtmlText(valMatch?.[1] || ''));
    if (name && val !== null) topRatios.set(name, val);
  }
  return topRatios;
}

// Some consolidated company pages include older standalone columns. Read
// the quarterly section independently when the mixed page cannot be used
// as a single-basis statement. Require the exact four dates for each TTM.
export function screenerEpsWindow(html: string, basis: FundamentalReportingBasis, end: string) {
  const section = html.match(/<section\b[^>]*\bid=["']quarters["'][^>]*>[\s\S]*?<\/section>/i)?.[0];
  if (!section || !/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(end)) return null;
  const heading = cleanHtmlText(section.split(/<table\b/i)[0]);
  const pageBasis = heading.match(/\b(Consolidated|Standalone)\s+Figures\s+in\s+Rs\.?\s+Crores/i)?.[1]?.toUpperCase();
  if (!pageBasis || pageBasis !== basis) return null;
  const table = parseScreenerSectionTable(section, 'quarters');
  if (!table) return null;
  const { points } = screenerQuarterRows(table);
  const byDate = new Map<string, QuarterlyFinancialPoint>();
  for (const q of points) {
    if (q.period > end || !/^[A-Za-z]{3}\s+\d{4}(?:\s*\([CS]\))?$/i.test(q.label)) continue;
    const tag = q.label.match(/\(([CS])\)/i)?.[1].toUpperCase();
    if ((tag === 'S' && basis !== 'STANDALONE') || (tag === 'C' && basis !== 'CONSOLIDATED')) continue;
    if (byDate.has(q.period)) return null;
    byDate.set(q.period, { ...q, basis, source: 'Screener.in (Secondary)' });
  }
  const date = new Date(end + 'T00:00:00Z');
  const quarterEnd = (offset: number) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1 - offset * 3, 0)).toISOString().slice(0, 10);
  const ttm = (offset: number) => {
    const eps = Array.from({ length: 4 }, (_, i) => byDate.get(quarterEnd(offset + i))?.eps);
    return eps.every((v): v is number => v != null) ? Number(eps.reduce((a, b) => a + b, 0).toFixed(2)) : null;
  };
  const current = ttm(0);
  if (current === null) return null;
  // The displayed Stock P/E applies to the latest statement on this page.
  const latestQuarter = points.at(-1)?.period;
  const ratiosSection = html.match(/<ul\b[^>]*\bid=["']top-ratios["'][^>]*>[\s\S]*?<\/ul>/i)?.[0];
  const pe = latestQuarter === end && ratiosSection ? readScreenerTopRatios(ratiosSection).get('stock p/e') : null;
  const trailingPE = pe != null && pe > 0 ? pe : null;
  return { history: [...byDate.values()], current, prior: ttm(4), priorEnd: quarterEnd(4), trailingPE };
}

export async function fetchScreenerFullData(symbol: string, standaloneOnly = false): Promise<Partial<IndianFundamentalsPayload> | null> {
  const sym = symbol.trim().toUpperCase();
  const attempts: Array<{ url: string; consolidated: boolean }> = [
    { url: `https://www.screener.in/company/${encodeURIComponent(sym)}/consolidated/`, consolidated: true },
    { url: `https://www.screener.in/company/${encodeURIComponent(sym)}/`, consolidated: false },
  ];

  let html = '';
  let usedUrl = '';
  let isConsolidated = true;
  let plTable: ParsedScreenerTable | null = null;
  let qtrTable: ParsedScreenerTable | null = null;

  for (const att of attempts) {
    if (standaloneOnly && att.consolidated) continue;
    try {
      const res = await rateLimitedScreenerFetch(
        att.url,
        {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml',
        },
        8000,
        1
      );
      if (!res || !res.ok) continue;
      const resolvedUrl = (res.url || att.url).toLowerCase();
      if (resolvedUrl.includes('/login') || resolvedUrl.includes('/register')) continue;
      const body = await res.text();
      if (body.includes('/accounts/login') && !body.includes('id="top-ratios"')) continue;
      if (standaloneOnly) {
        const section = body.match(/<section\b[^>]*\bid=["']quarters["'][^>]*>[\s\S]*?<\/section>/i)?.[0] ?? '';
        const heading = cleanHtmlText(section.split(/<table\b/i)[0]);
        if (resolvedUrl !== att.url.toLowerCase() || !/\bStandalone\s+Figures\s+in\s+Rs\.?\s+Crores/i.test(heading)) continue;
      }
      const testPl = parseScreenerSectionTable(body, 'profit-loss');
      const testQtr = parseScreenerSectionTable(body, 'quarters');
      const hasPlData = Boolean(
        testPl && (findRow(testPl, ['sales', 'revenue']) || findRow(testPl, ['net profit']))
      );
      const hasQtrData = Boolean(
        testQtr && (findRow(testQtr, ['sales', 'revenue']) || findRow(testQtr, ['net profit']))
      );
      if (hasPlData || hasQtrData) {
        html = body;
        usedUrl = res.url || att.url;
        isConsolidated = att.consolidated && usedUrl.includes('/consolidated');
        plTable = testPl;
        qtrTable = testQtr;
        break;
      }
      if (!html && body.includes('id="top-ratios"')) {
        html = body;
        usedUrl = res.url || att.url;
        isConsolidated = att.consolidated && usedUrl.includes('/consolidated');
        plTable = testPl;
        qtrTable = testQtr;
      }
    } catch {
      // try next URL
    }
  }

  if (!html) return null;

  const companyName = cleanHtmlText(
    html.match(/<h1[^>]*class="[^"]*h2[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      ''
  );
  const companyId = html.match(/data-company-id="(\d+)"/)?.[1] || '';
  const bseScripCode =
    html.match(/bseindia\.com\/stock-share-price\/[^"]+\/(\d{6})\//i)?.[1] || '';

  const sectorLinks = [...html.matchAll(/<a[^>]*href="\/market\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)].map(
    (m) => cleanHtmlText(m[1])
  );
  const providerSector = sectorLinks[1] || sectorLinks[0] || '';

  const topRatios = readScreenerTopRatios(html);

  const mcapCr = topRatios.get('market cap') ?? null;
  const currentPrice = topRatios.get('current price') ?? null;
  const trailingPE = topRatios.get('stock p/e') ?? null;
  const bookValuePerShare = topRatios.get('book value') ?? null;
  const dividendYieldPct = topRatios.get('dividend yield') ?? null;
  const rocePct = topRatios.get('roce') ?? null;
  const roePct = topRatios.get('roe') ?? null;
  const topDebtToEquity = topRatios.get('debt to equity') ?? null;
  const faceValue = topRatios.get('face value') ?? null;

  const marketCapInr = mcapCr !== null && mcapCr > 0 ? Math.round(mcapCr * 1e7) : null;
  const priceToBook =
    currentPrice !== null && currentPrice > 0 && bookValuePerShare !== null && bookValuePerShare > 0
      ? Number((currentPrice / bookValuePerShare).toFixed(2))
      : null;

  const bsTable = parseScreenerSectionTable(html, 'balance-sheet');
  const cfTable = parseScreenerSectionTable(html, 'cash-flow');
  const shTable = parseScreenerSectionTable(html, 'shareholding');

  // Fetch Screener Schedules in parallel if companyId is present for exact Cash, Current Assets/Liab, Gross Profit, Capex
  const cfFcfRowDirect = findRow(cfTable, ['free cash flow']);
  const [otherAssetsSch, otherLiabSch, expensesSch, investingSch] = companyId
    ? await Promise.all([
        fetchScreenerSchedule(companyId, 'Other Assets', 'balance-sheet', isConsolidated),
        fetchScreenerSchedule(companyId, 'Other Liabilities', 'balance-sheet', isConsolidated),
        fetchScreenerSchedule(companyId, 'Expenses', 'profit-loss', isConsolidated),
        !cfFcfRowDirect
          ? fetchScreenerSchedule(
              companyId,
              'Cash from Investing Activity',
              'cash-flow',
              isConsolidated
            )
          : Promise.resolve(null),
      ])
    : [null, null, null, null];

  // Parse Quarterly Results for epsCurr, epsPrev, TTM EPS, YoY Revenue & Profit Growth
  let epsCurr: number | null = null;
  let epsPrev: number | null = null;
  let epsCurrPeriod = '';
  let epsPrevPeriod = '';
  let epsTtmCurr: number | null = null;
  let epsTtmPrev: number | null = null;
  let revenueGrowthPct: number | null = null;
  let profitGrowthPct: number | null = null;
  let profitGrowthClassification: ProfitGrowthClassification = 'MISSING';
  let hasQtrRevPair = false;
  let hasQtrProfitPair = false;

  let growthPeriod = '';
  let growthPeriodType: FundamentalPeriodType = 'UNKNOWN';
  let growthPriorPeriod = '';
  let profGrowthPeriod = '';
  let profGrowthType: FundamentalPeriodType = 'UNKNOWN';
  let profPriorPeriod = '';

  let quarterlyHistoryRaw: Array<Omit<QuarterlyFinancialPoint, 'source' | 'basis'>> = [];

  if (qtrTable) {
    const { points, validQCols, qSales, qProfit, qEps } = screenerQuarterRows(qtrTable);
    quarterlyHistoryRaw = points;

    if (validQCols.length >= 1 && qEps) {
      const last = validQCols[validQCols.length - 1];
      epsCurr = parseIndianNum(qEps[last.col]);
      epsCurrPeriod = last.iso;
    }
    if (validQCols.length >= 2 && qEps) {
      const prev = validQCols[validQCols.length - 2];
      epsPrev = parseIndianNum(qEps[prev.col]);
      epsPrevPeriod = prev.iso;
    }
    if (validQCols.length >= 4 && qEps) {
      const last4 = validQCols.slice(-4).map((q) => parseIndianNum(qEps[q.col]));
      if (last4.every((v): v is number => v !== null)) {
        epsTtmCurr = Number(last4.reduce((a, b) => a + b, 0).toFixed(2));
      }
    }
    if (validQCols.length >= 8 && qEps) {
      const prev4 = validQCols.slice(-8, -4).map((q) => parseIndianNum(qEps[q.col]));
      if (prev4.every((v): v is number => v !== null)) {
        epsTtmPrev = Number(prev4.reduce((a, b) => a + b, 0).toFixed(2));
      }
    }
    // YoY Revenue & Net Profit Growth: match prior-year quarter 340..390 days earlier by ISO period date
    if (validQCols.length >= 2) {
      const latestQCol = validQCols[validQCols.length - 1];
      const latestQMs = Date.parse(`${latestQCol.iso}T00:00:00Z`);
      const yoyQCol = Number.isFinite(latestQMs)
        ? validQCols.find((q) => {
            if (q.col === latestQCol.col) return false;
            const diffDays = (latestQMs - Date.parse(`${q.iso}T00:00:00Z`)) / 86400000;
            return diffDays >= 340 && diffDays <= 390;
          })
        : undefined;
      if (yoyQCol) {
        const cIdx = latestQCol.col;
        const yIdx = yoyQCol.col;
        const sCurr = qSales ? parseIndianNum(qSales[cIdx]) : null;
        const sPrev = qSales ? parseIndianNum(qSales[yIdx]) : null;
        if (sCurr !== null && sPrev !== null) {
          hasQtrRevPair = true;
          revenueGrowthPct = computeYoYPct(sCurr, sPrev);
          growthPeriod = latestQCol.iso;
          growthPeriodType = 'QUARTERLY';
          growthPriorPeriod = yoyQCol.iso;
        }
        const pCurr = qProfit ? parseIndianNum(qProfit[cIdx]) : null;
        const pPrev = qProfit ? parseIndianNum(qProfit[yIdx]) : null;
        if (pCurr !== null && pPrev !== null) {
          hasQtrProfitPair = true;
          const profEval = evaluateProfitGrowth(pCurr, pPrev);
          profitGrowthPct = profEval.pct;
          profitGrowthClassification = profEval.classification;
          profGrowthPeriod = latestQCol.iso;
          profGrowthType = 'QUARTERLY';
          profPriorPeriod = yoyQCol.iso;
        }
      }
    }
  }

  // Parse Annual Statements (recent up to 5 FY columns, excluding TTM for annualYears)
  const annualYears: AnnualStatementYear[] = [];
  const plSalesRow = findRow(plTable, ['sales', 'revenue']);
  const plOpProfitRow = findRow(plTable, ['operating profit', 'financing profit']);
  const plInterestRow = findRow(plTable, ['interest']);
  const plDepRow = findRow(plTable, ['depreciation']);
  const plPbtRow = findRow(plTable, ['profit before tax']);
  const plPatRow = findRow(plTable, ['net profit']);
  const plEpsRow = findRow(plTable, ['eps in rs']);

  const bsEqCapRow = findRow(bsTable, ['equity capital']);
  const bsResRow = findRow(bsTable, ['reserves']);
  const bsBorrowRow = findRow(bsTable, ['borrowings', 'borrowing']);
  const bsOtherLiabRow = findRow(bsTable, ['other liabilities']);
  const bsTotalAssetsRow = findRow(bsTable, ['total assets']);
  const bsOtherAssetsRow = findRow(bsTable, ['other assets']);

  const cfOcfRow = findRow(cfTable, ['cash from operating activity']);

  // Build maps by period header label (e.g. "Mar 2026")
  const fyHeaders = (plTable?.headers || [])
    .slice(1)
    .filter((h) => Boolean(periodHeaderToIso(h)))
    .slice(-5)
    .reverse(); // newest first

  const bsColMap = new Map<string, number>();
  if (bsTable) {
    bsTable.headers.forEach((h, i) => {
      if (i > 0 && h) bsColMap.set(h, i);
    });
  }
  const cfColMap = new Map<string, number>();
  if (cfTable) {
    cfTable.headers.forEach((h, i) => {
      if (i > 0 && h) cfColMap.set(h, i);
    });
  }
  const plColMap = new Map<string, number>();
  if (plTable) {
    plTable.headers.forEach((h, i) => {
      if (i > 0 && h) plColMap.set(h, i);
    });
  }

  const sharesFromMcap =
    marketCapInr !== null && currentPrice !== null && currentPrice > 0
      ? Math.round(marketCapInr / currentPrice)
      : null;

  for (const label of fyHeaders) {
    const iso = periodHeaderToIso(label);
    if (!iso) continue;
    const pCol = plColMap.get(label);
    const bCol = bsColMap.get(label);
    const cCol = cfColMap.get(label);

    const salesCr = pCol !== undefined && plSalesRow ? parseIndianNum(plSalesRow[pCol]) : null;
    const opProfCr =
      pCol !== undefined && plOpProfitRow ? parseIndianNum(plOpProfitRow[pCol]) : null;
    const intCr = pCol !== undefined && plInterestRow ? parseIndianNum(plInterestRow[pCol]) : null;
    const depCr = pCol !== undefined && plDepRow ? parseIndianNum(plDepRow[pCol]) : null;
    const pbtCr = pCol !== undefined && plPbtRow ? parseIndianNum(plPbtRow[pCol]) : null;
    const patCr = pCol !== undefined && plPatRow ? parseIndianNum(plPatRow[pCol]) : null;
    const epsFy = pCol !== undefined && plEpsRow ? parseIndianNum(plEpsRow[pCol]) : null;

    const isFinFormat = Array.from(plTable?.rows.keys() ?? []).some((k) =>
      k.includes('financing profit')
    );
    const ebitdaCr = isFinFormat && pbtCr !== null && intCr !== null ? pbtCr + intCr + (depCr ?? 0) : opProfCr;
    const ebitCr =
      isFinFormat && pbtCr !== null && intCr !== null
        ? pbtCr + intCr
        : opProfCr !== null && depCr !== null
          ? opProfCr - depCr
          : pbtCr !== null && intCr !== null
            ? pbtCr + intCr
            : opProfCr;

    // Material cost from Expenses schedule -> Gross Profit = Sales - Material Cost
    let matCostCr = readScheduleNumber(expensesSch, ['material cost'], label);
    if (matCostCr !== null && salesCr !== null && expensesSch) {
      // Check if schedule raw string was percentage vs rupee tooltip; tooltips always have ₹ value
      const matRow = Object.entries(expensesSch).find(([k]) =>
        k.toLowerCase().includes('material cost')
      )?.[1];
      const rawCell = matRow && typeof matRow[label] === 'string' ? (matRow[label] as string) : '';
      const tipCell =
        matRow?.tooltips && typeof (matRow.tooltips as Record<string, string>)[label] === 'string'
          ? (matRow.tooltips as Record<string, string>)[label]
          : '';
      if (tipCell) {
        const tipVal = parseIndianNum(tipCell);
        if (tipVal !== null) matCostCr = tipVal;
      } else if (rawCell.includes('%') && salesCr > 0) {
        matCostCr = (salesCr * matCostCr) / 100;
      }
    }
    const grossProfitCr =
      salesCr !== null && matCostCr !== null ? salesCr - matCostCr : null;

    const eqCapCr = bCol !== undefined && bsEqCapRow ? parseIndianNum(bsEqCapRow[bCol]) : null;
    const resCr = bCol !== undefined && bsResRow ? parseIndianNum(bsResRow[bCol]) : null;
    const equityCr = eqCapCr !== null && resCr !== null ? eqCapCr + resCr : null;
    const debtCr = bCol !== undefined && bsBorrowRow ? parseIndianNum(bsBorrowRow[bCol]) : null;
    const totalAssetsCr =
      bCol !== undefined && bsTotalAssetsRow ? parseIndianNum(bsTotalAssetsRow[bCol]) : null;
    const otherAssetsCr =
      bCol !== undefined && bsOtherAssetsRow ? parseIndianNum(bsOtherAssetsRow[bCol]) : null;
    const otherLiabCr =
      bCol !== undefined && bsOtherLiabRow ? parseIndianNum(bsOtherLiabRow[bCol]) : null;

    const schCurAssetsCr = sumScheduleAllItems(otherAssetsSch, label);
    const currentAssetsCr = schCurAssetsCr ?? otherAssetsCr;
    const cashCr = readScheduleNumber(otherAssetsSch, ['cash equivalent', 'cash'], label);
    const schCurLiabCr = sumScheduleAllItems(otherLiabSch, label);
    const currentLiabilitiesCr = schCurLiabCr ?? otherLiabCr;

    const ocfCr = cCol !== undefined && cfOcfRow ? parseIndianNum(cfOcfRow[cCol]) : null;
    let fcfCr =
      cCol !== undefined && cfFcfRowDirect ? parseIndianNum(cfFcfRowDirect[cCol]) : null;
    if (fcfCr === null && ocfCr !== null) {
      const capexCr = readScheduleNumber(investingSch, ['fixed assets purchased'], label);
      if (capexCr !== null) {
        fcfCr = ocfCr - Math.abs(capexCr);
      }
    }

    let shares: number | null = null;
    if (eqCapCr !== null && faceValue !== null && faceValue > 0) {
      shares = Math.round((eqCapCr * 1e7) / faceValue);
    } else if (patCr !== null && epsFy !== null && Math.abs(epsFy) > 0.05) {
      shares = Math.round((patCr * 1e7) / epsFy);
    } else {
      shares = sharesFromMcap;
    }

    const toInr = (cr: number | null) => (cr !== null ? Math.round(cr * 1e7) : null);

    annualYears.push({
      asOfDate: iso,
      revenue: toInr(salesCr),
      grossProfit: toInr(grossProfitCr),
      netIncome: toInr(patCr),
      ebit: toInr(ebitCr),
      ebitda: toInr(ebitdaCr),
      interestExpense: toInr(intCr),
      totalAssets: toInr(totalAssetsCr),
      currentAssets: toInr(currentAssetsCr),
      currentLiabilities: toInr(currentLiabilitiesCr),
      equity: toInr(equityCr),
      totalDebt: toInr(debtCr),
      cash: toInr(cashCr),
      ocf: toInr(ocfCr),
      fcf: toInr(fcfCr),
      shares,
      dilutedEps: epsFy,
    });
  }

  let revGrowthPeriod = growthPeriod;
  let revGrowthType: FundamentalPeriodType = growthPeriodType;
  let revPriorPeriod = growthPriorPeriod;

  // Fallback annual revenue/profit growth only when comparable quarterly period pair is unavailable
  if (!hasQtrRevPair && annualYears.length >= 2) {
    const r0 = annualYears[0].revenue;
    const r1 = annualYears[1].revenue;
    if (r0 !== null && r1 !== null) {
      revenueGrowthPct = computeYoYPct(r0, r1);
      revGrowthPeriod = annualYears[0].asOfDate;
      revGrowthType = 'ANNUAL';
      revPriorPeriod = annualYears[1].asOfDate;
    }
  }
  if (!hasQtrProfitPair && annualYears.length >= 2) {
    const p0 = annualYears[0].netIncome;
    const p1 = annualYears[1].netIncome;
    if (p0 !== null && p1 !== null) {
      const annProfEval = evaluateProfitGrowth(p0, p1);
      profitGrowthPct = annProfEval.pct;
      profitGrowthClassification = annProfEval.classification;
      profGrowthPeriod = annualYears[0].asOfDate;
      profGrowthType = 'ANNUAL';
      profPriorPeriod = annualYears[1].asOfDate;
    }
  }
  if (epsTtmCurr === null) {
    const ttmCol = plColMap.get('TTM');
    if (ttmCol !== undefined && plEpsRow) {
      epsTtmCurr = parseIndianNum(plEpsRow[ttmCol]);
    } else if (annualYears[0]?.dilutedEps !== null) {
      epsTtmCurr = annualYears[0]?.dilutedEps ?? null;
    }
  }
  if (epsTtmPrev === null && annualYears.length >= 2) {
    epsTtmPrev = annualYears[1].dilutedEps ?? null;
  }

  if (standaloneOnly) {
    const window = screenerEpsWindow(html, 'STANDALONE', epsCurrPeriod);
    epsTtmCurr = window?.current ?? null;
    epsTtmPrev = window?.prior ?? null;
  }

  // Latest Balance Sheet D/E (prefer Sep/latest BS column if newer than Mar; treat all-blank cells as null)
  const latestBsCol = bsTable && bsTable.headers.length > 1 ? bsTable.headers.length - 1 : -1;
  const latestBsHeader = latestBsCol > 0 && bsTable ? bsTable.headers[latestBsCol] : '';
  const latestBsIso = latestBsHeader ? periodHeaderToIso(latestBsHeader) : '';
  const bsEqVal = latestBsCol > 0 && bsEqCapRow ? parseIndianNum(bsEqCapRow[latestBsCol]) : null;
  const bsResVal = latestBsCol > 0 && bsResRow ? parseIndianNum(bsResRow[latestBsCol]) : null;
  let latestEquityCr: number | null =
    bsEqVal !== null || bsResVal !== null ? (bsEqVal ?? 0) + (bsResVal ?? 0) : null;
  let latestDebtCr =
    latestBsCol > 0 && bsBorrowRow ? parseIndianNum(bsBorrowRow[latestBsCol]) : null;
  let dePeriodIso = latestBsIso;
  if (latestEquityCr === null && annualYears[0]?.equity !== null && annualYears[0]?.equity !== undefined) {
    latestEquityCr = annualYears[0].equity / 1e7;
    dePeriodIso = dePeriodIso || annualYears[0].asOfDate;
  }
  if (latestDebtCr === null && annualYears[0]?.totalDebt !== null && annualYears[0]?.totalDebt !== undefined) {
    latestDebtCr = annualYears[0].totalDebt / 1e7;
    dePeriodIso = dePeriodIso || annualYears[0].asOfDate;
  }
  const debtToEquity =
    latestDebtCr !== null && latestEquityCr !== null && latestEquityCr > 0
      ? Number((latestDebtCr / latestEquityCr).toFixed(2))
      : topDebtToEquity !== null && topDebtToEquity >= 0
        ? topDebtToEquity
        : null;

  // Interest coverage from TTM or latest FY (NEVER fabricate synthetic 999 when interest is near zero)
  let interestCoverage: number | null = null;
  let icPeriodType: FundamentalPeriodType = 'UNKNOWN';
  let icPeriod = '';
  const ttmCol = plColMap.get('TTM');
  const ttmOp = ttmCol !== undefined && plOpProfitRow ? parseIndianNum(plOpProfitRow[ttmCol]) : null;
  const ttmDep = ttmCol !== undefined && plDepRow ? parseIndianNum(plDepRow[ttmCol]) : null;
  const ttmInt = ttmCol !== undefined && plInterestRow ? parseIndianNum(plInterestRow[ttmCol]) : null;
  const ttmPbt = ttmCol !== undefined && plPbtRow ? parseIndianNum(plPbtRow[ttmCol]) : null;
  const isFinFormatGlobal = Array.from(plTable?.rows.keys() ?? []).some((k) =>
    k.includes('financing profit')
  );
  const ttmEbit =
    isFinFormatGlobal && ttmPbt !== null && ttmInt !== null
      ? ttmPbt + ttmInt
      : ttmOp !== null && ttmDep !== null
        ? ttmOp - ttmDep
        : ttmPbt !== null && ttmInt !== null
          ? ttmPbt + ttmInt
          : annualYears[0]?.ebit !== null && annualYears[0]?.ebit !== undefined
            ? annualYears[0].ebit / 1e7
            : null;
  const usedTtmForIc =
    ttmInt !== null &&
    ((isFinFormatGlobal && ttmPbt !== null) ||
      (ttmOp !== null && ttmDep !== null) ||
      (ttmPbt !== null && ttmInt !== null));
  const effInt =
    ttmInt !== null
      ? ttmInt
      : annualYears[0]?.interestExpense !== null && annualYears[0]?.interestExpense !== undefined
        ? annualYears[0].interestExpense / 1e7
        : null;
  if (ttmEbit !== null && effInt !== null && effInt > 0.05) {
    interestCoverage = Number((ttmEbit / effInt).toFixed(2));
    icPeriodType = usedTtmForIc ? 'TTM' : 'ANNUAL';
    icPeriod = usedTtmForIc ? epsCurrPeriod || annualYears[0]?.asOfDate || '' : annualYears[0]?.asOfDate || '';
  }

  const yr0 = annualYears[0] ?? null;
  const operatingCashFlowInr = yr0?.ocf ?? null;
  const freeCashFlowInr = yr0?.fcf ?? null;
  const sharesOutstanding = yr0?.shares ?? sharesFromMcap;

  const latestCashInr =
    latestBsCol > 0 && bsTable?.headers[latestBsCol]
      ? (() => {
          const c = readScheduleNumber(
            otherAssetsSch,
            ['cash equivalent', 'cash'],
            bsTable.headers[latestBsCol]
          );
          return c !== null ? c * 1e7 : yr0?.cash ?? null;
        })()
      : yr0?.cash ?? null;
  const latestDebtInr = latestDebtCr !== null ? latestDebtCr * 1e7 : yr0?.totalDebt ?? null;
  const enterpriseValueInr =
    marketCapInr !== null &&
    marketCapInr > 0 &&
    latestDebtInr !== null &&
    latestCashInr !== null
      ? Math.max(0, Math.round(marketCapInr + latestDebtInr - latestCashInr))
      : null;

  const ttmEbitdaInr = ttmOp !== null && ttmOp > 0 ? ttmOp * 1e7 : yr0?.ebitda ?? null;
  const evToEbitda =
    enterpriseValueInr !== null && ttmEbitdaInr !== null && ttmEbitdaInr > 0
      ? Number((enterpriseValueInr / ttmEbitdaInr).toFixed(2))
      : null;

  // Shareholding
  const shareholdingQuarters: ScreenerShareholdingQuarter[] = [];
  if (shTable) {
    const promRow = findRow(shTable, ['promoters', 'promoter']);
    const fiiRow = findRow(shTable, ['fiis', 'fii']);
    const diiRow = findRow(shTable, ['diis', 'dii']);
    const mfRow = findRow(shTable, ['mutual funds', 'mutual fund', 'mf']);
    for (let c = 1; c < shTable.headers.length; c++) {
      const period = shTable.headers[c];
      if (!period || !/[A-Za-z]{3}\s+\d{4}/.test(period)) continue;
      const p = promRow ? parseIndianNum(promRow[c]) : null;
      const f = fiiRow ? parseIndianNum(fiiRow[c]) : null;
      const d = diiRow ? parseIndianNum(diiRow[c]) : null;
      const m = mfRow ? parseIndianNum(mfRow[c]) : null;
      if (p === null && f === null && d === null && m === null) continue;
      shareholdingQuarters.push({ period, promoterPct: p, fiiPct: f, diiPct: d, mfPct: m });
    }
  }
  const trimmedSh = shareholdingQuarters.slice(-8);
  const lastPromRaw = [...trimmedSh].reverse().find((q) => q.promoterPct !== null)?.promoterPct ?? null;
  const lastProm = lastPromRaw;
  const lastFii = [...trimmedSh].reverse().find((q) => q.fiiPct !== null)?.fiiPct ?? null;
  const lastDii = [...trimmedSh].reverse().find((q) => q.diiPct !== null)?.diiPct ?? null;
  const lastMf = [...trimmedSh].reverse().find((q) => q.mfPct !== null)?.mfPct ?? null;
  const pledgeRow = findRow(shTable, ['pledged percentage', 'pledged %', 'pledged', 'promoter pledge']);
  let promoterPledgePct: number | null = topRatios.get('pledged percentage') ?? topRatios.get('pledged %') ?? null;
  if (promoterPledgePct === null && pledgeRow && shTable) {
    for (let c = shTable.headers.length - 1; c >= 1; c--) {
      const val = parseIndianNum(pledgeRow[c]);
      if (val !== null && val >= 0 && val <= 100) {
        promoterPledgePct = val;
        break;
      }
    }
  }
  const pubRow = findRow(shTable, ['public']);
  const lastPub =
    pubRow && shTable && shTable.headers.length > 1
      ? parseIndianNum(pubRow[shTable.headers.length - 1])
      : null;

  const periodCandidates = [epsCurrPeriod, yr0?.asOfDate || ''].filter((d) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d)
  );
  periodCandidates.sort((a, b) => b.localeCompare(a));
  const financialPeriodEnd = periodCandidates[0] || '';

  const hasStandaloneHeaderTag =
    (qtrTable?.headers.some((h) => /\(\s*S\s*\)/i.test(h)) ?? false) ||
    (plTable?.headers.some((h) => /\(\s*S\s*\)/i.test(h)) ?? false);
  const reportingBasis: FundamentalReportingBasis =
    isConsolidated && !hasStandaloneHeaderTag ? 'CONSOLIDATED' : 'STANDALONE';
  const scrSourceLabel = 'Screener.in (Secondary)';
  const annualIso = yr0?.asOfDate || '';

  const metricEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
    revenueGrowthPct: {
      period: revGrowthPeriod,
      periodType: revGrowthType,
      source: revenueGrowthPct !== null ? scrSourceLabel : '',
      sourceUrl: revenueGrowthPct !== null ? usedUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        revGrowthType === 'QUARTERLY'
          ? `YoY Quarterly Sales Growth (${revGrowthPeriod} vs ${revPriorPeriod})`
          : revGrowthType === 'ANNUAL'
            ? `YoY Annual Sales Growth (${revGrowthPeriod} vs ${revPriorPeriod})`
            : 'Unavailable on Screener statements',
    },
    profitGrowthPct: {
      period: profGrowthPeriod,
      periodType: profGrowthType,
      source:
        profitGrowthPct !== null || profitGrowthClassification !== 'MISSING'
          ? scrSourceLabel
          : '',
      sourceUrl:
        profitGrowthPct !== null || profitGrowthClassification !== 'MISSING'
          ? usedUrl
          : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        profGrowthType === 'UNKNOWN'
          ? 'Unavailable on Screener statements'
          : profitGrowthPct !== null
            ? profGrowthType === 'QUARTERLY'
              ? `YoY Quarterly Net Profit Growth (${profGrowthPeriod} vs ${profPriorPeriod})`
              : `YoY Annual Net Profit Growth (${profGrowthPeriod} vs ${profPriorPeriod})`
            : `${profitGrowthClassification} (${profGrowthPeriod} vs ${profPriorPeriod})`,
      statusDetail: profitGrowthClassification,
    },
    roePct: {
      period: annualIso,
      periodType: roePct !== null && annualIso ? 'ANNUAL' : 'UNKNOWN',
      source: roePct !== null ? scrSourceLabel : '',
      sourceUrl: roePct !== null ? usedUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        roePct !== null
          ? `Screener ROE Ratio (${annualIso ? `FY ${annualIso}` : 'Latest Financial Year'})`
          : 'Unavailable on Screener',
    },
    rocePct: {
      period: annualIso,
      periodType: rocePct !== null && annualIso ? 'ANNUAL' : 'UNKNOWN',
      source: rocePct !== null ? scrSourceLabel : '',
      sourceUrl: rocePct !== null ? usedUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        rocePct !== null
          ? `Screener ROCE Ratio (${annualIso ? `FY ${annualIso}` : 'Latest Financial Year'})`
          : 'Unavailable on Screener',
    },
    debtToEquity: {
      period: dePeriodIso || annualIso,
      periodType: debtToEquity !== null && (dePeriodIso || annualIso) ? 'POINT_IN_TIME' : 'UNKNOWN',
      source: debtToEquity !== null ? scrSourceLabel : '',
      sourceUrl: debtToEquity !== null ? usedUrl : '',
      units: 'Ratio',
      basis: reportingBasis,
      calculationBasis:
        debtToEquity !== null
          ? `Balance Sheet Borrowings / Equity (${dePeriodIso || annualIso || 'Latest BS'})`
          : 'Unavailable on Screener Balance Sheet',
    },
    interestCoverage: {
      period: icPeriod,
      periodType: icPeriodType,
      source: interestCoverage !== null ? scrSourceLabel : '',
      sourceUrl: interestCoverage !== null ? usedUrl : '',
      units: 'x',
      basis: reportingBasis,
      calculationBasis:
        interestCoverage !== null
          ? `${icPeriodType === 'TTM' ? 'TTM' : 'FY'} EBIT / Finance Costs (${icPeriod || 'Latest'})`
          : effInt !== null && effInt <= 0.05
            ? 'Not computed: zero, negative, or immaterial finance cost (no synthetic cap)'
            : 'Unavailable on Screener P&L',
    },
    operatingCashFlowInr: {
      period: annualIso,
      periodType: operatingCashFlowInr !== null && annualIso ? 'ANNUAL' : 'UNKNOWN',
      source: operatingCashFlowInr !== null ? scrSourceLabel : '',
      sourceUrl: operatingCashFlowInr !== null ? usedUrl : '',
      units: 'INR',
      basis: reportingBasis,
      calculationBasis:
        operatingCashFlowInr !== null
          ? `Annual Cash from Operating Activities (${annualIso || 'Latest FY'})`
          : 'Unavailable on Screener Cash Flow',
    },
  };

  const quarterlyHistory: QuarterlyFinancialPoint[] | undefined =
    quarterlyHistoryRaw.length > 0
      ? quarterlyHistoryRaw.map((q) => ({
          ...q,
          source: scrSourceLabel,
          basis: reportingBasis,
        }))
      : undefined;

  return {
    symbol: sym,
    asOfDate: toIstDateIso(),
    source: scrSourceLabel,
    sourceUrl: usedUrl,
    sources: [scrSourceLabel],
    reportingBasis,
    financialPeriodEnd,
    companyName,
    providerSector,
    bseScripCode,
    quarterlyHistory,
    marketCapInr,
    enterpriseValueInr,
    currentPrice,
    trailingPE,
    bookValuePerShare,
    priceToBook,
    dividendYieldPct,
    roePct,
    rocePct,
    revenueGrowthPct,
    profitGrowthPct,
    profitGrowthClassification,
    debtToEquity,
    interestCoverage,
    operatingCashFlowInr,
    freeCashFlowInr,
    sharesOutstanding,
    evToEbitda,
    epsCurr,
    epsPrev,
    epsCurrPeriod,
    epsPrevPeriod,
    epsTtmCurr,
    epsTtmPrev,
    promoterHoldingPct: lastProm,
    fiiHoldingPct: lastFii,
    diiHoldingPct: lastDii,
    mfHoldingPct: lastMf,
    promoterPledgePct,
    isFinancingFormat: isFinFormatGlobal,
    publicHoldingPct: lastPub,
    shareholdingQuarters: trimmedSh,
    annualYears,
    metricEvidence,
  };
}

async function resolveBseScripCode(sym: string, hintCode?: string): Promise<string> {
  if (hintCode && /^\d{6}$/.test(hintCode)) {
    void saveBseScripCode(sym, hintCode);
    return hintCode;
  }
  const map = loadBseScripMap();
  if (map[sym]) return map[sym];

  try {
    const res = await fetch(
      `https://api.bseindia.com/BseIndiaAPI/api/PeerSmartSearch/w?Type=SS&text=${encodeURIComponent(
        sym
      )}`,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json,text/html,*/*',
          Referer: 'https://www.bseindia.com/',
          Origin: 'https://www.bseindia.com',
        },
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!res.ok) return '';
    const html = await res.text();
    for (const m of html.matchAll(/liclick\('(\d{6})','([^']+)'\)/g)) {
      const code = m[1];
      const idx = m.index ?? 0;
      const slice = html.slice(idx, idx + 350).toUpperCase();
      if (
        slice.includes(`>${sym}<`) ||
        slice.includes(`${sym}&NBSP;`) ||
        slice.includes(`<strong>${sym}</strong>`)
      ) {
        await saveBseScripCode(sym, code);
        return code;
      }
    }
    const first = html.match(/liclick\('(\d{6})'/);
    if (first?.[1]) {
      await saveBseScripCode(sym, first[1]);
      return first[1];
    }
  } catch {
    // non-fatal
  }
  return '';
}

interface BseOfficialData {
  scripCode: string;
  hasFilingEvidence: boolean;
  hasQuoteEvidence: boolean;
  basis: FundamentalReportingBasis;
  filingReference: string;
  mktCapFullInr: number | null;
  mktCapFfInr: number | null;
  epsCurr: number | null;
  epsPrev: number | null;
  epsCurrPeriod: string;
  epsPrevPeriod: string;
  nextEarningsDate: string;
}

function parseBseShortPeriod(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : '';
  }
  if (!/^[a-z]{3}[\s-]+(?:\d{2}|\d{4})$/i.test(value)) return '';
  return periodHeaderToIso(value);
}

function bseNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^\(([\d,.]+)\)$/, '-$1');
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.\d+)?$/.test(value)) return null;
  return parseIndianNum(value);
}

export async function fetchBseOfficialData(
  sym: string,
  hintCode?: string,
  options?: {
    fetchImpl?: typeof fetch;
    scripCode?: string;
    onResult?: (status: NonNullable<IndianFundamentalsPayload['bseResultStatus']>) => void;
  }
): Promise<BseOfficialData | null> {
  const scripCode = options?.scripCode || (await resolveBseScripCode(sym, hintCode));
  if (!scripCode) {
    options?.onResult?.('NO_MAPPING');
    return null;
  }
  const fetchFn = options?.fetchImpl ?? fetch;

  const headers = {
    'User-Agent': UA,
    Accept: 'application/json,text/plain,*/*',
    Referer: 'https://www.bseindia.com/',
    Origin: 'https://www.bseindia.com',
  };

  const readBseJson = async (url: string, label: string): Promise<unknown> => {
    const r = await fetchFn(url, { headers, signal: AbortSignal.timeout(5500) });
    if (!r.ok) return null;
    const parsed = await parseJsonResponseSafe<unknown>(r, label);
    return parsed.ok ? parsed.data : null;
  };

  const [tabRes, tradeRes, forthRes] = await Promise.allSettled([
    readBseJson(
      `https://api.bseindia.com/BseIndiaAPI/api/TabResults_New/w?scripcode=${encodeURIComponent(
        scripCode
      )}&tabtype=RESULTS`,
      'BSE TabResults_New'
    ),
    readBseJson(
      `https://api.bseindia.com/BseIndiaAPI/api/StockTrading/w?flag=&quotetype=EQ&scripcode=${encodeURIComponent(
        scripCode
      )}`,
      'BSE StockTrading'
    ),
    readBseJson(
      `https://api.bseindia.com/BseIndiaAPI/api/Corpforthresults/w?scripcode=${encodeURIComponent(
        scripCode
      )}`,
      'BSE Corpforthresults'
    ),
  ]);

  let epsCurr: number | null = null;
  let epsPrev: number | null = null;
  let epsCurrPeriod = '';
  let epsPrevPeriod = '';
  let basis: FundamentalReportingBasis = 'UNKNOWN';

  if (tabRes.status === 'fulfilled' && tabRes.value) {
    const payload = tabRes.value;
    const table = Array.isArray(payload) && payload.length === 1 ? payload[0] : payload;
    const t = (table && typeof table === 'object' ? table : {}) as Record<string, unknown>;
    const nature = [t.Consolidate, t.resultType].map(x => String(x ?? '')).join(' ').toUpperCase();
    if (nature.includes('CONSOL') !== nature.includes('STAND')) {
      basis = nature.includes('CONSOL') ? 'CONSOLIDATED' : 'STANDALONE';
    }
    epsCurrPeriod = parseBseShortPeriod(t.col2);
    epsPrevPeriod = parseBseShortPeriod(t.col3);
    const rows = Array.isArray(t.resultinCr) ? t.resultinCr : [];
    const matches = rows.filter(row => row && typeof row.title === 'string' &&
      /^(?:EPS|Earnings Per Share)(?:\s*\((?:Rs\.?|₹|INR)\))?$/i.test(row.title.trim()));
    if (matches.length === 1) {
      epsCurr = bseNumber(matches[0].v1);
      epsPrev = bseNumber(matches[0].v2);
    }
  }

  let mktCapFullInr: number | null = null;
  let mktCapFfInr: number | null = null;
  if (tradeRes.status === 'fulfilled' && tradeRes.value) {
    const tr = tradeRes.value as { MktCapFull?: string; MktCapFF?: string };
    const fullCr = bseNumber(tr.MktCapFull);
    const ffCr = bseNumber(tr.MktCapFF);
    if (fullCr !== null && fullCr > 0) mktCapFullInr = Math.round(fullCr * 1e7);
    if (ffCr !== null && ffCr > 0) mktCapFfInr = Math.round(ffCr * 1e7);
  }

  let nextEarningsDate = '';
  if (forthRes.status === 'fulfilled' && Array.isArray(forthRes.value)) {
    const todayIso = toIstDateIso();
    for (const item of forthRes.value as Array<Record<string, unknown>>) {
      const rawDt = String(item.meetingdate || item.MEETING_DATE || '').trim();
      const dmy = rawDt.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
      if (dmy) {
        const monNum: Record<string, string> = {
          JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
          JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
        };
        const mm = monNum[dmy[2].toUpperCase()];
        if (mm) {
          const iso = `${dmy[3]}-${mm}-${dmy[1].padStart(2, '0')}`;
          if (iso >= todayIso) {
            nextEarningsDate = iso;
            break;
          }
        }
      }
    }
  }

  const hasFilingEvidence = epsCurr !== null && Boolean(epsCurrPeriod) && epsCurrPeriod <= toIstDateIso();
  options?.onResult?.(hasFilingEvidence ? 'DATED_EPS' :
    tabRes.status === 'rejected' || tabRes.value == null ? 'REQUEST_FAILED' : 'NO_DATED_EPS');
  const hasQuoteEvidence = Boolean(
    mktCapFullInr !== null || mktCapFfInr !== null || Boolean(nextEarningsDate)
  );

  if (!hasFilingEvidence && !hasQuoteEvidence) {
    return null;
  }

  return {
    scripCode,
    hasFilingEvidence,
    hasQuoteEvidence,
    basis,
    filingReference: hasFilingEvidence
      ? `BSE TabResults_New · Scrip ${scripCode}${epsCurrPeriod ? ` · ${epsCurrPeriod}` : ''}`
      : '',
    mktCapFullInr,
    mktCapFfInr,
    epsCurr,
    epsPrev,
    epsCurrPeriod,
    epsPrevPeriod,
    nextEarningsDate,
  };
}

export function parseXbrlFactValue(attrs: string, rawText: string): number | null {
  const nilMatch = attrs.match(/\b(?:xsi:)?nil\s*=\s*["']([^"']*)["']/i);
  if (nilMatch) {
    const nilVal = nilMatch[1].trim().toLowerCase();
    if (nilVal !== 'false' && nilVal !== '0') return null;
  } else if (/\b(?:xsi:)?nil\s*=/i.test(attrs)) {
    return null;
  }

  const trimmed = rawText.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  let num = Number(trimmed);
  if (!Number.isFinite(num)) return null;

  const signMatch = attrs.match(/\bsign\s*=\s*["']([^"']*)["']/i);
  if (signMatch) {
    const signVal = signMatch[1].trim();
    if (signVal === '-') {
      num = -Math.abs(num);
    } else if (signVal !== '+') {
      return null;
    }
  } else if (/\bsign\s*=/i.test(attrs)) {
    return null;
  }

  const scaleMatch = attrs.match(/\bscale\s*=\s*["']([^"']*)["']/i);
  if (scaleMatch) {
    const scaleStr = scaleMatch[1].trim();
    if (!/^[+-]?\d+$/.test(scaleStr)) return null;
    const exp = Number(scaleStr);
    if (!Number.isInteger(exp) || exp < -12 || exp > 12) return null;
    num = Number((num * Math.pow(10, exp)).toPrecision(15));
    if (!Number.isFinite(num)) return null;
  } else if (/\bscale\s*=/i.test(attrs)) {
    return null;
  }

  return Object.is(num, -0) ? 0 : num;
}

// In the integrated Ind AS filing, lease notes under "Other liabilities"
// are separate from borrowings. An undisclosed lease amount is unknown.
function debtRatioFromBalanceSheet(
  xml: string, periodEnd: string, quarterId: string, units: Map<string, string>
): number | null {
  const issuerByContext = new Map<string, string>();
  const totals: string[] = [];
  const schedules = new Map<string, string>();
  for (const [, id, body] of xml.matchAll(/<xbrli:context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/xbrli:context>/g)) {
    const issuer = body.match(/<xbrli:identifier\s+scheme="([^"]+)">([^<]+)<\/xbrli:identifier>/);
    if (!issuer) continue;
    issuerByContext.set(id, JSON.stringify([issuer[1], issuer[2]]));
    if (!body.includes(`<xbrli:instant>${periodEnd}</xbrli:instant>`)) continue;
    if (!/<(?:[\w.-]+:)?(?:segment|scenario)\b/.test(body)) {
      totals.push(id);
      continue;
    }
    // Only one typed axis for the liability schedule, with no segment.
    const scenario = body.match(/<xbrli:scenario>\s*<xbrldi:typedMember dimension="in-capmkt:(Other(?:Noncurrent|Current)(?:Financial)?Liabilities)Axis">\s*<in-capmkt:\1Domain>[^<]+<\/in-capmkt:\1Domain>\s*<\/xbrldi:typedMember>\s*<\/xbrli:scenario>/);
    if (scenario && !/<xbrli:segment\b/.test(body) && body.split('<xbrli:scenario>').length === 2) {
      schedules.set(id, scenario[1]);
    }
  }
  const issuer = issuerByContext.get(quarterId);
  const balanceContexts = totals.filter(id => issuer && issuerByContext.get(id) === issuer);
  if (balanceContexts.length !== 1) return null;
  const balanceId = balanceContexts[0];
  const facts = (name: string, id: string) => {
    const tag = new RegExp(`<in-capmkt:${name}(?=\\s)([^>]*?)(?:\\s*\\/>|>([^<]*)<\\/in-capmkt:${name}>)`, 'g');
    return Array.from(xml.matchAll(tag)).filter(([, attrs]) =>
      attrs.match(/\bcontextRef=["']([^"']+)["']/)?.[1] === id);
  };
  const amount = (name: string, id: string): number | null => {
    const values = new Set<number>();
    for (const [, attrs, raw] of facts(name, id)) {
      const unit = attrs.match(/\bunitRef=["']([^"']+)["']/)?.[1];
      const value = parseXbrlFactValue(attrs, raw ?? '');
      if (!unit || units.get(unit) !== 'iso4217:INR' || value === null || value < 0) return null;
      values.add(value);
    }
    return values.size === 1 ? [...values][0] : null;
  };
  const lease = (term: 'Current' | 'Noncurrent'): number | null => {
    const rows: (number | null)[] = [];
    for (const [id, name] of schedules) {
      if (issuerByContext.get(id) !== issuer || !name.startsWith(`Other${term}`)) continue;
      const labels = facts(`DescriptionOf${name}`, id).map(([, , raw]) => raw?.trim().toLowerCase());
      if (labels.includes('lease liabilities')) {
        rows.push(labels.every(label => label === 'lease liabilities') ? amount(name, id) : null);
      }
    }
    return rows.length === 1 ? rows[0] : null;
  };
  const equity = amount('Equity', balanceId);
  const current = amount('BorrowingsCurrent', balanceId);
  const noncurrent = amount('BorrowingsNoncurrent', balanceId);
  const currentLease = lease('Current');
  const noncurrentLease = lease('Noncurrent');
  if (!equity || current === null || noncurrent === null || currentLease === null || noncurrentLease === null) return null;
  const ratio = (current + noncurrent + currentLease + noncurrentLease) / equity;
  return Number.isFinite(ratio) ? ratio : null;
}

export async function fetchAndParseNseXbrl(filing: XbrlFiling): Promise<ParsedXbrlMetrics | null> {
  if (!filing.officialFilingUrl || !filing.officialFilingUrl.startsWith('http')) return null;

  const res = await fetch(filing.officialFilingUrl, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/xml,text/xml,*/*',
      Referer: 'https://www.nseindia.com/',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return null;
  const xml = (await res.text()).replace(/<!--[\s\S]*?-->/g, '');
  if (!xml || xml.length < 300 || !xml.includes('xbrli:')) return null;

  interface CtxSpan {
    id: string;
    start?: string;
    end?: string;
    instant?: string;
    days: number;
  }
  const contexts = new Map<string, CtxSpan>();
  for (const m of xml.matchAll(/<xbrli:context[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/xbrli:context>/g)) {
    const id = m[1];
    const body = m[2];
    if (/<(?:\w+:)?(?:segment|scenario)\b/i.test(body)) continue;
    const start = body.match(/<xbrli:startDate>(\d{4}-\d{2}-\d{2})<\/xbrli:startDate>/)?.[1];
    const end = body.match(/<xbrli:endDate>(\d{4}-\d{2}-\d{2})<\/xbrli:endDate>/)?.[1];
    const instant = body.match(/<xbrli:instant>(\d{4}-\d{2}-\d{2})<\/xbrli:instant>/)?.[1];
    let days = 0;
    if (start && end) {
      days =
        Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) +
        1;
    }
    contexts.set(id, { id, start, end, instant, days });
  }

  const readTagByCtx = (tagRegex: RegExp): Map<string, number> => {
    const out = new Map<string, number>();
    for (const m of xml.matchAll(tagRegex)) {
      const attrs = m[1];
      const ctx = attrs.match(/\bcontextRef=["']([^"']+)["']/)?.[1] || '';
      const val = parseXbrlFactValue(attrs, m[2]);
      if (contexts.has(ctx) && val !== null && !out.has(ctx)) {
        out.set(ctx, val);
      }
    }
    return out;
  };

  const epsMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):(?:DilutedEarningsLossPerShareFromContinuingAndDiscontinuedOperations|DilutedEarningsLossPerShareFromContinuingOperations|BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations|BasicEarningsLossPerShareFromContinuingOperations)(?=\s)([^>]*)>([^<]*)</gi
  );
  const revMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):RevenueFromOperations(?=\s)([^>]*)>([^<]*)</gi
  );
  const patMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):ProfitLossForPeriod(?=\s)([^>]*)>([^<]*)</gi
  );
  const pbtMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):ProfitBeforeTax(?=\s)([^>]*)>([^<]*)</gi
  );
  const finCostMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):FinanceCosts(?=\s)([^>]*)>([^<]*)</gi
  );
  const deMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):DebtEquityRatio(?=\s)([^>]*)>([^<]*)</gi
  );
  const icMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):InterestServiceCoverageRatio(?=\s)([^>]*)>([^<]*)</gi
  );
  const equityCapMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):PaidUpValueOfEquityShareCapital(?=\s)([^>]*)>([^<]*)</gi
  );
  const otherEqMap = readTagByCtx(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):OtherEquity(?=\s)([^>]*)>([^<]*)</gi
  );

  const qtrCtxs = Array.from(contexts.values())
    .filter((c) => c.start && c.end && c.days >= 75 && c.days <= 105 && (revMap.has(c.id) || patMap.has(c.id) || epsMap.has(c.id)))
    .sort((a, b) => (b.end || '').localeCompare(a.end || ''));

  const currQtr = filing.financialPeriodEnd
    ? qtrCtxs.find(c => c.end === filing.financialPeriodEnd)
    : qtrCtxs[0];
  const periodEnd = currQtr?.end || filing.financialPeriodEnd || '';

  const halfYearCtx = Array.from(contexts.values()).find(
    (c) => c.end === periodEnd && c.days >= 170 && c.days <= 195 && (epsMap.has(c.id) || patMap.has(c.id))
  );

  let epsCurr: number | null = currQtr ? (epsMap.get(currQtr.id) ?? null) : null;
  let epsPrev: number | null = null;
  let epsPrevPeriod = '';

  if (currQtr?.end) {
    const currMs = Date.parse(`${currQtr.end}T00:00:00Z`);
    const prevQtr = qtrCtxs.find((c) => {
      if (!c.end || c.id === currQtr.id) return false;
      const diff = (currMs - Date.parse(`${c.end}T00:00:00Z`)) / 86400000;
      return diff >= 80 && diff <= 115 && epsMap.has(c.id);
    });
    if (prevQtr) {
      epsPrev = epsMap.get(prevQtr.id) ?? null;
      epsPrevPeriod = prevQtr.end || '';
    } else if (epsCurr !== null && halfYearCtx && epsMap.has(halfYearCtx.id)) {
      epsPrev = Number(((epsMap.get(halfYearCtx.id) as number) - epsCurr).toFixed(2));
      const [y, m] = currQtr.end.split('-').map(Number);
      const prevDate = new Date(Date.UTC(y, m - 1 - 3, 0));
      epsPrevPeriod = prevDate.toISOString().slice(0, 10);
    }
  }

  let revenueGrowthPct: number | null = null;
  let profitGrowthPct: number | null = null;
  if (currQtr?.end) {
    const currMs = Date.parse(`${currQtr.end}T00:00:00Z`);
    const yoyCtx = qtrCtxs.find((c) => {
      if (!c.end) return false;
      const diff = (currMs - Date.parse(`${c.end}T00:00:00Z`)) / 86400000;
      return diff >= 340 && diff <= 390;
    });
    if (yoyCtx) {
      const revC = revMap.get(currQtr.id);
      const revP = revMap.get(yoyCtx.id);
      if (revC !== undefined && revP !== undefined) {
        revenueGrowthPct = computeYoYPct(revC, revP);
      }
      const patC = patMap.get(currQtr.id);
      const patP = patMap.get(yoyCtx.id);
      if (patC !== undefined && patP !== undefined) {
        profitGrowthPct = evaluateProfitGrowth(patC, patP).pct;
      }
    }
  }

  const instantForEnd = (m: Map<string, number>): number | null => {
    if (periodEnd) {
      for (const [ctxId, v] of m.entries()) {
        const ctx = contexts.get(ctxId);
        if (ctx?.instant === periodEnd || ctx?.end === periodEnd) return v;
      }
    }
    return null;
  };

  const rawDe = currQtr && deMap.has(currQtr.id) ? deMap.get(currQtr.id)! : instantForEnd(deMap);
  // A reported zero can be a rounded ratio or a placeholder. Require both
  // borrowing balances at this reporting instant before accepting zero.
  const confirmedZeroBalance = (tag: RegExp): boolean => {
    let found = false;
    for (const match of xml.matchAll(tag)) {
      const attrs = match[1];
      const ctxId = attrs.match(/\bcontextRef=["']([^"']+)["']/)?.[1] || '';
      if (!periodEnd || contexts.get(ctxId)?.instant !== periodEnd) continue;
      const parsed = parseXbrlFactValue(attrs, match[2]);
      if (parsed !== 0) return false;
      found = true;
    }
    return found;
  };
  let debtToEquity = rawDe !== null && rawDe >= 0 ? rawDe : null;
  if (debtToEquity === 0 && !(
    confirmedZeroBalance(/<(?:in-capmkt|in-bse-fin|in-ind-as):BorrowingsCurrent(?=\s)([^>]*)>([^<]*)</g) &&
    confirmedZeroBalance(/<(?:in-capmkt|in-bse-fin|in-ind-as):BorrowingsNoncurrent(?=\s)([^>]*)>([^<]*)</g)
  )) debtToEquity = null;

  let interestCoverage =
    currQtr && icMap.has(currQtr.id) ? icMap.get(currQtr.id)! : instantForEnd(icMap);
  if (interestCoverage === null || interestCoverage <= 0.1) {
    let computedIc: number | null = null;
    if (currQtr) {
      const pbt = pbtMap.get(currQtr.id);
      const fc = finCostMap.get(currQtr.id);
      if (pbt !== undefined && fc !== undefined && fc > 0) {
        computedIc = Number(((pbt + fc) / fc).toFixed(2));
      }
    }
    interestCoverage = computedIc !== null && Number.isFinite(computedIc) ? computedIc : null;
  }

  let roePct: number | null = null;
  const patCurr = currQtr ? patMap.get(currQtr.id) : undefined;
  const eqCap = instantForEnd(equityCapMap);
  const othEq = instantForEnd(otherEqMap);
  if (patCurr !== undefined && eqCap !== null && othEq !== null && eqCap + othEq > 0) {
    roePct = Number((((patCurr * 4) / (eqCap + othEq)) * 100).toFixed(2));
  }

  // Require explicit units and a full year ending on the filing date.
  // A pure ratio is ambiguous (fraction versus percentage points).
  const units = new Map<string, string>();
  for (const match of xml.matchAll(/<xbrli:unit\b[^>]*\bid="([^"]+)"[^>]*>\s*<xbrli:measure>\s*([^<]+?)\s*<\/xbrli:measure>\s*<\/xbrli:unit>/gi)) {
    units.set(match[1], match[2]);
  }
  const annualValue = (facts: RegExp, expectedUnit: RegExp, instant = false): number | null => {
    const values = new Set<number>();
    for (const match of xml.matchAll(facts)) {
      const attrs = match[1];
      const ctx = contexts.get(attrs.match(/\bcontextRef=["']([^"']+)["']/)?.[1] || '');
      const unit = units.get(attrs.match(/\bunitRef=["']([^"']+)["']/)?.[1] || '');
      if (!ctx || !periodEnd || (instant ? ctx.instant !== periodEnd :
          !(ctx.end === periodEnd && ctx.days >= 365 && ctx.days <= 366)) ||
          !unit || !expectedUnit.test(unit)) continue;
      const value = parseXbrlFactValue(attrs, match[2]);
      if (value !== null) values.add(value);
    }
    return values.size === 1 ? [...values][0] : null;
  };
  const annual: NonNullable<ParsedXbrlMetrics['annual']> = {
    rocePct: annualValue(
      /<(?:in-capmkt|in-bse-fin|in-ind-as):ReturnOnCapitalEmployed(?:Ratio)?(?=\s)([^>]*)>([^<]*)</gi,
      /^(?:[\w.-]+:)?(?:percent|percentage)$/i
    ),
    operatingCashFlowInr: annualValue(
      /<(?:in-capmkt|in-bse-fin|in-ind-as):(?:CashFlowsFromUsedInOperatingActivities|NetCashFlowsFromUsedInOperatingActivities|NetCashFromUsedInOperatingActivities)(?=\s)([^>]*)>([^<]*)</gi,
      /^iso4217:INR$/
    ),
  };

  // Separate filings can use different units. Only pair explicit INR facts
  // belonging to this symbol and the exact reporting quarter.
  const symbol = xml.match(/<(?:in-capmkt|in-bse-fin|in-ind-as):Symbol\s[^>]*>\s*([^<]+?)\s*</i)?.[1];
  if (symbol && symbol.toUpperCase() !== filing.symbol.trim().toUpperCase()) return null;
  const quarterValue = (tag: string, contextId = currQtr?.id): number | null => {
    if (!contextId) return null;
    const facts = new RegExp(`<(?:in-capmkt|in-bse-fin|in-ind-as):${tag}(?=\\s)([^>]*?)(?:\\s*\\/>|>([^<]*)<\\/(?:in-capmkt|in-bse-fin|in-ind-as):${tag}>)`, 'g');
    const values = new Set<number>();
    for (const [, attrs, raw] of xml.matchAll(facts)) {
      if (attrs.match(/\bcontextRef=["']([^"']+)["']/)?.[1] !== contextId) continue;
      const unit = units.get(attrs.match(/\bunitRef=["']([^"']+)["']/)?.[1] ?? '');
      if (unit !== 'iso4217:INR') return null;
      const value = parseXbrlFactValue(attrs, raw ?? '');
      if (value === null) return null;
      values.add(value);
    }
    return values.size === 1 ? [...values][0] : null;
  };
  let quarter: ParsedXbrlMetrics['quarter'] = currQtr && symbol && currQtr.end === filing.financialPeriodEnd ? {
    revenue: quarterValue('RevenueFromOperations'),
    profit: quarterValue('ProfitLossForPeriod'),
  } : undefined;

  const natureMatch = xml.match(
    /<(?:in-capmkt|in-bse-fin|in-ind-as):NatureOfReportStandaloneConsolidated[^>]*>([^<]+)</i
  )?.[1]?.toLowerCase();
  if (symbol && natureMatch?.trim() === 'consolidated' && /^\d{4}-(03-31|06-30|09-30|12-31)$/.test(filing.financialPeriodEnd) &&
      /\/INTEGRATED_FILING_BANKING_/i.test(filing.officialFilingUrl) && verifiedArchive(filing, toIstDateIso())) {
    const end = new Date(filing.financialPeriodEnd + 'T00:00:00Z');
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
    const spans = [...contexts.values()].filter(c => c.start === start && c.end === filing.financialPeriodEnd);
    if (spans.length === 1) {
      const id = spans[0].id;
      const interest = quarterValue('InterestEarned', id);
      const other = quarterValue('OtherIncome', id);
      const total = quarterValue('Income', id);
      quarter = {
        // Bank revenue in the quarterly scanner series is interest earned.
        revenue: interest !== null && other !== null && total !== null && interest + other === total ? interest : null,
        profit: quarterValue('ProfitLossAfterTaxesMinorityInterestAndShareOfProfitLossOfAssociates', id),
        banking: true,
      };
    }
  }
  // Insurance Ind AS reports disclose share capital and other equity alongside
  // quarterly PAT. Use the existing annualized ROE formula only when both
  // components reconcile to the same quarter's reported shareholder equity.
  if (roePct === null && quarter?.profit != null && /^(consolidated|standalone)$/i.test(natureMatch?.trim() ?? '') &&
      verifiedArchive(filing, toIstDateIso())) {
    const capital = quarterValue('EquityShareCapitalFinancialResults');
    const other = quarterValue('OtherEquityFinancialResults');
    const equity = quarterValue('EquityFinancialResults');
    if (capital !== null && capital > 0 && other !== null && equity !== null && equity > 0 && capital + other === equity) {
      roePct = Number((quarter.profit * 400 / equity).toFixed(2));
    }
  }
  let derivedDebtToEquity = false;
  if ((rawDe === null || rawDe === 0) && symbol && /^(consolidated|standalone)$/i.test(natureMatch?.trim() ?? '') &&
      currQtr && periodEnd === filing.financialPeriodEnd && verifiedArchive(filing, toIstDateIso())) {
    const ratio = debtRatioFromBalanceSheet(xml, periodEnd, currQtr.id, units);
    if (ratio !== null && ratio !== debtToEquity) {
      debtToEquity = ratio;
      derivedDebtToEquity = true;
    }
  }
  // A reported ratio takes priority. Never annualize an interim income statement.
  if (annual.rocePct === null && symbol && natureMatch && periodEnd.endsWith('-03-31')) {
    const inr = /^iso4217:INR$/;
    const pbt = annualValue(/<(?:in-capmkt|in-bse-fin|in-ind-as):ProfitBeforeTax(?=\s)([^>]*)>([^<]*)</g, inr);
    const costs = annualValue(/<(?:in-capmkt|in-bse-fin|in-ind-as):FinanceCosts(?=\s)([^>]*)>([^<]*)</g, inr);
    const assets = annualValue(/<(?:in-capmkt|in-bse-fin|in-ind-as):Assets(?=\s)([^>]*)>([^<]*)</g, inr, true);
    const current = annualValue(/<(?:in-capmkt|in-bse-fin|in-ind-as):CurrentLiabilities(?=\s)([^>]*)>([^<]*)</g, inr, true);
    if (pbt !== null && costs !== null && costs >= 0 && assets !== null &&
        current !== null && current >= 0 && assets > current) {
      annual.rocePct = Number((100 * (pbt + costs) / (assets - current)).toFixed(2));
      annual.derivedRoce = true;
    }
  }
  if (
    quarter?.revenue == null && quarter?.profit == null &&
    annual.rocePct === null && annual.operatingCashFlowInr === null &&
    epsCurr === null &&
    debtToEquity === null &&
    interestCoverage === null &&
    revenueGrowthPct === null &&
    profitGrowthPct === null &&
    roePct === null
  ) {
    return null;
  }

  const descLower = (filing.filingDescription || '').toLowerCase();
  const basis: FundamentalReportingBasis =
    natureMatch?.includes('consol') || descLower.includes('consolidated')
      ? 'CONSOLIDATED'
      : natureMatch?.includes('stand') || descLower.includes('standalone')
        ? 'STANDALONE'
        : 'UNKNOWN';

  if ((natureMatch?.includes('stand') && descLower.includes('consolidated')) ||
      (natureMatch?.includes('consol') && descLower.includes('standalone'))) return null;
  return {
    annual,
    derivedDebtToEquity,
    quarter: natureMatch ? quarter : undefined,
    periodEnd,
    basis,
    revenueGrowthPct,
    profitGrowthPct,
    roePct,
    debtToEquity,
    interestCoverage,
    epsCurr,
    epsPrev,
    epsCurrPeriod: currQtr?.end || periodEnd,
    epsPrevPeriod,
  };
}

function verifiedArchive(f: XbrlFiling, cutoff: string): boolean {
  return /^https:\/\/(?:www\.)?nsearchives?\.nseindia\.(?:in|com)\/corporate\/xbrl\/[\w.-]+\.xml$/i.test(f.officialFilingUrl) &&
    f.publicationDateStatus === 'VERIFIED' && /NSE/i.test(f.officialSource) &&
    /^\d{4}-\d{2}-\d{2}$/.test(f.publicationDate) &&
    f.publicationDate >= f.financialPeriodEnd && f.publicationDate <= cutoff;
}

export async function withPriorYearQuarter(
  current: ParsedXbrlMetrics, filing: XbrlFiling, index: XbrlFiling[], cutoff: string
): Promise<ParsedXbrlMetrics> {
  if (!current.quarter || current.basis === 'UNKNOWN' ||
      !verifiedArchive(filing, cutoff) || current.periodEnd !== filing.financialPeriodEnd ||
      !/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(current.periodEnd) ||
      (current.revenueGrowthPct !== null && current.profitGrowthPct !== null)) return current;
  const priorEnd = String(Number(current.periodEnd.slice(0, 4)) - 1) + current.periodEnd.slice(4);
  const prior = sortNseXbrlFilings(index.filter(f =>
    f.symbol.trim().toUpperCase() === filing.symbol.trim().toUpperCase() &&
    f.financialPeriodEnd === priorEnd && verifiedArchive(f, cutoff) &&
    f.filingDescription.toUpperCase().includes(current.basis) &&
    f.officialFilingUrl !== filing.officialFilingUrl
  ))[0];
  if (!prior) return current;
  const prev = await fetchAndParseNseXbrl(prior).catch(() => null);
  if (!prev?.quarter || prev.periodEnd !== priorEnd || prev.basis !== current.basis ||
      prev.quarter.banking !== current.quarter.banking) return current;
  const result = { ...current };
  if (result.revenueGrowthPct === null && prev.quarter.revenue !== null && prev.quarter.revenue > 0) {
    result.revenueGrowthPct = computeYoYPct(current.quarter.revenue, prev.quarter.revenue);
    if (result.revenueGrowthPct !== null) result.revenueComparisonUrl = prior.officialFilingUrl;
  }
  if (result.profitGrowthPct === null && current.quarter.profit !== null && prev.quarter.profit !== null) {
    result.profitGrowthPct = evaluateProfitGrowth(current.quarter.profit, prev.quarter.profit).pct;
    if (result.profitGrowthPct !== null) result.profitComparisonUrl = prior.officialFilingUrl;
  }
  return result;
}

export interface EpsSourceSnapshot {
  source: 'Screener.in' | 'BSE Official Filing' | 'NSE XBRL';
  period: string;
  epsCurr: number | null;
  epsPrev: number | null;
  epsCurrPeriod: string;
  epsPrevPeriod: string;
}

/**
 * Select current and prior EPS as one source/period pair.
 * Prefer the newest valid reporting period. For the same period prefer
 * BSE filings, then NSE XBRL, then secondary Screener data.
 */
export function selectLatestEpsSource(
  candidates: ReadonlyArray<EpsSourceSnapshot>
): EpsSourceSnapshot | null {
  const sourcePriority: Record<EpsSourceSnapshot['source'], number> = {
    'BSE Official Filing': 0,
    'NSE XBRL': 1,
    'Screener.in': 2,
  };

  const valid = candidates.filter((candidate) => {
    const period = candidate.epsCurrPeriod || candidate.period;
    if (
      candidate.epsCurr === null ||
      !Number.isFinite(candidate.epsCurr) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(period)
    ) {
      return false;
    }
    const periodMs = Date.parse(`${period}T00:00:00Z`);
    return Number.isFinite(periodMs) && new Date(periodMs).toISOString().slice(0, 10) === period;
  });

  valid.sort((a, b) => {
    const aPeriod = a.epsCurrPeriod || a.period;
    const bPeriod = b.epsCurrPeriod || b.period;
    return bPeriod.localeCompare(aPeriod) || sourcePriority[a.source] - sourcePriority[b.source];
  });

  const selected = valid[0];
  if (!selected) return null;
  const currentPeriod = selected.epsCurrPeriod || selected.period;
  const previousPeriod = selected.epsPrevPeriod;
  // EPS valuation and turnaround compare Q to Q-1, not the YoY quarter.
  const validPrevious = isAdjacentEpsQuarter(currentPeriod, previousPeriod) &&
    selected.epsPrev !== null && Number.isFinite(selected.epsPrev);
  return {
    ...selected,
    epsPrev: validPrevious ? selected.epsPrev : null,
    epsCurrPeriod: currentPeriod,
    epsPrevPeriod: validPrevious ? previousPeriod : '',
  };
}

export function canReuseBseProbe(
  record: Pick<IndianFundamentalsPayload, 'bseAttemptedAtUtc' | 'bseProbeStatus'>,
  forced = false,
  now = Date.now()
): boolean {
  const age = now - Date.parse(record.bseAttemptedAtUtc || '');
  return !forced && !!record.bseProbeStatus && record.bseProbeStatus !== 'FAILED' &&
    age >= 0 && age < CACHE_TTL_MS;
}

export async function fetchTrustedIndianFundamentals(
  symbol: string,
  xbrlFilings?: XbrlFiling[],
  options?: {
    forceRefresh?: boolean;
    forceBseProbe?: boolean;
    loadSecondary?: () => Promise<IndianFundamentalsPayload | null>;
  }
): Promise<IndianFundamentalsPayload> {
  const sym = symbol.trim().toUpperCase();
  const forceRefresh = Boolean(options?.forceRefresh);
  const cache = loadIndianFundamentalsCache();
  const existing = cache[sym];

  if (
    !forceRefresh &&
    existing &&
    Date.now() - Date.parse(existing.fetchedAtUtc) < CACHE_TTL_MS &&
    existing.sources.some((s) => s === 'Screener.in' || s === 'Screener.in (Secondary)') &&
    canReuseBseProbe(existing, options?.forceBseProbe) &&
    !hasUnattemptedNseXbrlFiling(xbrlFilings, existing)
  ) {
    return existing;
  }

  const orderedXbrlFilings = sortNseXbrlFilings((xbrlFilings || []).filter(
    filing => !filing.symbol || filing.symbol.trim().toUpperCase() === sym
  ));
  const latestConsolidatedXbrl =
    orderedXbrlFilings.find((f) => f.filingDescription.toLowerCase().includes('consolidated')) ?? null;
  const latestStandaloneXbrl =
    orderedXbrlFilings.find((f) => f.filingDescription.toLowerCase().includes('standalone')) ?? null;
  const preferredFiling = latestConsolidatedXbrl || orderedXbrlFilings[0] || null;

  // Use the exchange mapping independently of secondary provider hints.
  const bseAttemptedAtUtc = new Date().toISOString();
  let failed = false;
  let bseResultStatus: IndianFundamentalsPayload['bseResultStatus'] = 'REQUEST_FAILED';
  const bse = await fetchBseOfficialData(sym, undefined, {
    onResult: status => { bseResultStatus = status; },
  }).catch(() => {
    failed = true;
    return null;
  });
  const bseProbeStatus: NonNullable<IndianFundamentalsPayload['bseProbeStatus']> =
    failed ? 'FAILED' : bse?.hasFilingEvidence ? 'FILING' :
    bse?.hasQuoteEvidence ? 'QUOTE_ONLY' : 'UNAVAILABLE';
  const officialBasis = bse?.hasFilingEvidence ? bse.basis : 'UNKNOWN';
  const chosenFiling = officialBasis === 'STANDALONE'
    ? latestStandaloneXbrl || preferredFiling : preferredFiling;
  // BSE currently lacks the full quarterly statement, so supplement missing fields.
  const parsed = chosenFiling ? await fetchAndParseNseXbrl(chosenFiling).catch(() => null) : null;
  const xbrl = parsed && chosenFiling
    ? await withPriorYearQuarter(parsed, chosenFiling, orderedXbrlFilings, toIstDateIso())
    : parsed;
  const mapped = await options?.loadSecondary?.().catch(() => null);
  const secondary = mapped && mapped.symbol.trim().toUpperCase() === sym
    ? mapped : await fetchScreenerFullData(sym).catch(() => null);
  const desiredBasis: FundamentalReportingBasis = officialBasis !== 'UNKNOWN'
    ? officialBasis : xbrl?.basis || 'UNKNOWN';
  let scr = desiredBasis === 'UNKNOWN' || secondary?.reportingBasis === desiredBasis
    ? secondary : null;
  // Older (S) columns on a consolidated page can label the whole payload standalone.
  // Resolve that ambiguity by loading the company's actual standalone statement.
  if (scr?.reportingBasis === 'STANDALONE' && scr.sourceUrl?.endsWith('/consolidated/')) {
    scr = await fetchScreenerFullData(sym, true).catch(() => null);
  }

  if (!scr && !xbrl && !bse) {
    if (existing) {
      const attemptedRecord = {
        ...existing,
        bseAttemptedAtUtc,
        bseResultStatus,
        bseProbeStatus,
        xbrlAttemptedFilingUrl:
          chosenFiling?.officialFilingUrl || existing.xbrlAttemptedFilingUrl,
      };
      await saveIndianFundamentalsEntry(attemptedRecord);
      return loadIndianFundamentalsCache()[sym] ?? attemptedRecord;
    }
    throw new Error(`Unavailable on Screener.in, BSE Official Filing, and NSE XBRL for ${sym}`);
  }

  const xbrlBasisMatches = desiredBasis !== 'UNKNOWN' && xbrl?.basis === desiredBasis;
  const bseBasisMatches = desiredBasis !== 'UNKNOWN' && bse?.hasFilingEvidence &&
    bse.basis === desiredBasis;

  const primaryBasis: FundamentalReportingBasis =
    desiredBasis !== 'UNKNOWN' ? desiredBasis : scr?.reportingBasis || 'UNKNOWN';

  const sources: string[] = [];
  if (scr) sources.push('Screener.in (Secondary)');
  if (bse?.hasFilingEvidence) sources.push('BSE Official Filing');
  else if (bse?.hasQuoteEvidence) sources.push('BSE Live Quote');
  if (xbrl && chosenFiling) sources.push('NSE XBRL');

  const sourceUrl =
    scr?.sourceUrl ||
    chosenFiling?.officialFilingUrl ||
    '';

  const scrPeriod = scr?.financialPeriodEnd || '';
  const xbrlPeriod = xbrl?.periodEnd || chosenFiling?.financialPeriodEnd || '';
  const bsePeriod = bse?.hasFilingEvidence ? bse.epsCurrPeriod || '' : '';
  const allPeriods = [
    scrPeriod,
    xbrlBasisMatches ? xbrlPeriod : '',
    bseBasisMatches ? bsePeriod : '',
  ].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  allPeriods.sort((a, b) => b.localeCompare(a));
  const financialPeriodEnd = allPeriods[0] || '';

  const xbrlIsNewerOrEq = Boolean(
    xbrl && xbrlBasisMatches && xbrlPeriod && (!scrPeriod || xbrlPeriod >= scrPeriod)
  );


  const selectedEps = selectLatestEpsSource([
    ...(scr
      ? [{
          source: 'Screener.in' as const,
          period: scrPeriod,
          epsCurr: scr.epsCurr ?? null,
          epsPrev: scr.epsPrev ?? null,
          epsCurrPeriod: scr.epsCurrPeriod || '',
          epsPrevPeriod: scr.epsPrevPeriod || '',
        }]
      : []),
    ...(bseBasisMatches && bse
      ? [{
          source: 'BSE Official Filing' as const,
          period: bsePeriod,
          epsCurr: bse.epsCurr ?? null,
          epsPrev: bse.epsPrev ?? null,
          epsCurrPeriod: bse.epsCurrPeriod,
          epsPrevPeriod: bse.epsPrevPeriod,
        }]
      : []),
    ...(xbrlBasisMatches && xbrl
      ? [{
          source: 'NSE XBRL' as const,
          period: xbrlPeriod,
          epsCurr: xbrl.epsCurr ?? null,
          epsPrev: xbrl.epsPrev ?? null,
          epsCurrPeriod: xbrl.epsCurrPeriod,
          epsPrevPeriod: xbrl.epsPrevPeriod,
        }]
      : []),
  ]);

  const epsCurr = selectedEps?.epsCurr ?? null;
  const epsPrev = selectedEps?.epsPrev ?? null;
  const epsCurrPeriod = selectedEps?.epsCurrPeriod ?? '';
  const epsPrevPeriod = selectedEps?.epsPrevPeriod ?? '';
  const epsFetchedAtUtc = new Date().toISOString();
  const makeEpsProvenance = (
    source: string,
    reportingPeriod: string,
    value: number | null | undefined,
  ): EpsFieldProvenance | undefined =>
    value !== null && value !== undefined
      ? { source, reportingPeriod, fetchedAtUtc: epsFetchedAtUtc, status: 'REFRESHED' }
      : undefined;
  const epsCurrProvenance = selectedEps
    ? makeEpsProvenance(selectedEps.source, selectedEps.epsCurrPeriod || selectedEps.period, epsCurr)
    : undefined;
  const epsPrevProvenance = selectedEps
    ? makeEpsProvenance(selectedEps.source, selectedEps.epsPrevPeriod, epsPrev)
    : undefined;
  let quarterWindow: ReturnType<typeof screenerEpsWindow> = null;
  if (!scr && secondary && xbrlBasisMatches && financialPeriodEnd && primaryBasis !== 'UNKNOWN') {
    const path = primaryBasis === 'CONSOLIDATED' ? 'consolidated/' : '';
    const url = `https://www.screener.in/company/${encodeURIComponent(sym)}/${path}`;
    const res = await rateLimitedScreenerFetch(url, { 'User-Agent': UA, Accept: 'text/html' }, 8000, 0).catch(() => null);
    if (res?.ok && (!res.url || res.url === url)) {
      quarterWindow = screenerEpsWindow(await res.text().catch(() => ''), primaryBasis, financialPeriodEnd);
      if (quarterWindow) sources.push('Screener.in (Secondary)');
    }
  }
  const epsTtmCurr = quarterWindow?.current ?? scr?.epsTtmCurr ?? null;
  const epsTtmPrev = quarterWindow?.prior ?? scr?.epsTtmPrev ?? null;
  const epsTtmCurrProvenance = makeEpsProvenance('Screener.in', quarterWindow ? financialPeriodEnd : '', epsTtmCurr);
  const epsTtmPrevProvenance = makeEpsProvenance('Screener.in', quarterWindow?.priorEnd ?? '', epsTtmPrev);

  const eligibleXbrl = Boolean(xbrlIsNewerOrEq && (!bseBasisMatches || xbrlPeriod >= bsePeriod));
  const useXbrlDe = eligibleXbrl && xbrl?.debtToEquity != null;
  const debtToEquity = useXbrlDe ? xbrl!.debtToEquity : scr?.debtToEquity ?? null;
  const useXbrlIc = eligibleXbrl && xbrl?.interestCoverage != null;
  const interestCoverage = useXbrlIc ? xbrl!.interestCoverage : scr?.interestCoverage ?? null;
  const useXbrlRev = Boolean(
    xbrl && eligibleXbrl && xbrl.revenueGrowthPct !== null
  );
  const useXbrlProf = Boolean(
    xbrl && eligibleXbrl && xbrl.profitGrowthPct !== null
  );
  const useXbrlRoe = eligibleXbrl && xbrl?.roePct != null;
  // A quarterly filing normally cannot establish full-year ROCE or operating cash flow.
  // Use only the preceding March year-end for an Indian interim quarter, retaining
  // that filing's own URL and period. Never substitute a quarterly or YTD amount.
  let annual = eligibleXbrl ? xbrl?.annual : undefined;
  const annualKeys = ['rocePct', 'operatingCashFlowInr'] as const;
  const annualFilings = { rocePct: chosenFiling, operatingCashFlowInr: chosenFiling };
  if (eligibleXbrl && chosenFiling && xbrl &&
      /^(\d{4})-(06-30|09-30|12-31)$/.test(xbrlPeriod) &&
      annualKeys.some(key => annual?.[key] == null)) {
    const yearEnd = xbrlPeriod.slice(0, 4) + '-03-31';
    const prior = orderedXbrlFilings.find(f =>
      f.symbol?.trim().toUpperCase() === sym && f.financialPeriodEnd === yearEnd &&
      f.filingDescription.toUpperCase().includes(desiredBasis) &&
      (verifiedArchive(f, toIstDateIso()) ||
        (f.publicationDateStatus === 'KNOWN' && /NSE/i.test(f.officialSource) &&
          /^https:\/\/(?:www\.)?nsearchives?\.nseindia\.(?:in|com)\/(?:corporate\/xbrl\/)?[\w.-]+\.xml$/i.test(f.officialFilingUrl))) &&
      f.officialFilingUrl !== chosenFiling.officialFilingUrl &&
      /^\d{4}-\d{2}-\d{2}$/.test(f.publicationDate) &&
      f.publicationDate >= yearEnd && f.publicationDate <= toIstDateIso()
    );
    if (prior) {
      const report = await fetchAndParseNseXbrl(prior).catch(() => null);
      if (report?.periodEnd === yearEnd && report.basis === desiredBasis && report.annual) {
        // Fill only missing metrics; retain the original value and its evidence.
        annual = { derivedRoce: annual?.derivedRoce, rocePct: annual?.rocePct ?? null, operatingCashFlowInr: annual?.operatingCashFlowInr ?? null };
        for (const key of annualKeys) {
          if (annual[key] == null && report.annual[key] != null) {
            annual[key] = report.annual[key];
            if (key === 'rocePct') annual.derivedRoce = report.annual.derivedRoce;
            annualFilings[key] = prior;
          }
        }
      }
    }
  }

  const marketCapInr = scr?.marketCapInr ?? bse?.mktCapFullInr ?? null;
  const freeFloatMcapInr = bse?.mktCapFfInr ?? null;

  const metricEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
    ...(scr?.metricEvidence ?? {}),
  };

  if (annual && xbrl) {
    for (const key of annualKeys) {
      const annualFiling = annualFilings[key];
      if (annual[key] == null || !annualFiling) continue;
      metricEvidence[key] = {
        period: annualFiling.financialPeriodEnd || xbrlPeriod, periodType: 'ANNUAL', source: 'NSE XBRL',
        sourceUrl: annualFiling.officialFilingUrl,
        filingReference: annualFiling.filingDescription || annualFiling.officialSource,
        units: key === 'rocePct' ? '%' : 'INR', basis: xbrl.basis,
        calculationBasis: key === 'rocePct' ? (annual.derivedRoce
          ? 'Calculated annual ROCE = 100 × (PBT + finance costs) / (year-end assets − current liabilities)'
          : 'Reported annual return on capital employed (%)')
          : 'Reported annual net cash flow from operating activities (INR)',
      };
    }
  }
  if (useXbrlRev && xbrl && chosenFiling) {
    metricEvidence.revenueGrowthPct = {
      period: xbrlPeriod,
      periodType: 'QUARTERLY',
      source: 'NSE XBRL',
      sourceUrl: chosenFiling.officialFilingUrl,
      filingReference: chosenFiling.filingDescription || chosenFiling.officialSource,
      units: '%',
      basis: xbrl.basis,
      calculationBasis: `NSE XBRL YoY Quarterly ${xbrl.quarter?.banking ? 'Interest Earned' : 'Revenue'} Growth (${xbrlPeriod})` +
        (xbrl.revenueComparisonUrl ? ` vs ${xbrl.revenueComparisonUrl}` : ''),
    };
  }
  if (useXbrlProf && xbrl && chosenFiling) {
    metricEvidence.profitGrowthPct = {
      period: xbrlPeriod,
      periodType: 'QUARTERLY',
      source: 'NSE XBRL',
      sourceUrl: chosenFiling.officialFilingUrl,
      filingReference: chosenFiling.filingDescription || chosenFiling.officialSource,
      units: '%',
      basis: xbrl.basis,
      calculationBasis: `NSE XBRL YoY Quarterly Net Profit Growth (${xbrlPeriod})` +
        (xbrl.profitComparisonUrl ? ` vs ${xbrl.profitComparisonUrl}` : ''),
    };
  }
  if (useXbrlRoe && xbrl && chosenFiling) {
    metricEvidence.roePct = {
      period: xbrlPeriod,
      periodType: 'QUARTERLY',
      source: 'NSE XBRL',
      sourceUrl: chosenFiling.officialFilingUrl,
      filingReference: chosenFiling.filingDescription || chosenFiling.officialSource,
      units: '%',
      basis: xbrl.basis,
      calculationBasis: `NSE XBRL Annualized Quarterly ROE (${xbrlPeriod})`,
    };
  }
  if (useXbrlDe && xbrl && chosenFiling) {
    metricEvidence.debtToEquity = {
      period: xbrlPeriod,
      periodType: 'POINT_IN_TIME',
      source: 'NSE XBRL',
      sourceUrl: chosenFiling.officialFilingUrl,
      filingReference: chosenFiling.filingDescription || chosenFiling.officialSource,
      units: 'Ratio',
      basis: xbrl.basis,
      calculationBasis: xbrl.derivedDebtToEquity
        ? `NSE XBRL (current and noncurrent borrowings + separately disclosed lease liabilities) / total equity (${xbrlPeriod})`
        : `NSE XBRL Debt / Equity Ratio (${xbrlPeriod})`,
    };
  }
  if (useXbrlIc && xbrl && chosenFiling) {
    metricEvidence.interestCoverage = {
      period: xbrlPeriod,
      periodType: 'QUARTERLY',
      source: 'NSE XBRL',
      sourceUrl: chosenFiling.officialFilingUrl,
      filingReference: chosenFiling.filingDescription || chosenFiling.officialSource,
      units: 'x',
      basis: xbrl.basis,
      calculationBasis: `NSE XBRL Interest Service Coverage (${xbrlPeriod})`,
    };
  }

  const payload: IndianFundamentalsPayload = {
    symbol: sym,
    asOfDate: toIstDateIso(),
    source: sources.join(' + '),
    sourceUrl,
    sources,
    reportingBasis: primaryBasis,
    financialPeriodEnd,
    publicationDate: chosenFiling?.publicationDate || undefined,
    officialFilingUrl: chosenFiling?.officialFilingUrl || undefined,
    officialFilingSource: chosenFiling?.officialSource || undefined,
    bseAttemptedAtUtc,
    bseResultStatus,
    bseProbeStatus,
    bseFilingVerified: Boolean(bse?.hasFilingEvidence),
    bseQuoteMapped: Boolean(bse?.hasQuoteEvidence || bse?.hasFilingEvidence || scr?.bseQuoteMapped),
    bseFilingPeriod: bse?.hasFilingEvidence ? bse.epsCurrPeriod || '' : undefined,
    companyName: scr?.companyName || '',
    providerSector: scr?.providerSector || '',
    bseScripCode: bse?.scripCode || scr?.bseScripCode || '',
    nextEarningsDate: bse?.nextEarningsDate || undefined,
    isEarningsDateEstimate: bse?.nextEarningsDate ? false : undefined,
    resultDateStatus: bse?.nextEarningsDate ? 'OFFICIAL' : undefined,
    resultDateSource: bse?.nextEarningsDate ? 'BSE Forthcoming Results' : undefined,
    resultDateUpdatedUtc: bse?.nextEarningsDate ? new Date().toISOString() : undefined,
    quarterlyHistory:
      quarterWindow?.history ?? scr?.quarterlyHistory ??
      (existing && primaryBasis !== 'UNKNOWN' && existing.reportingBasis === primaryBasis
        ? existing.quarterlyHistory
        : undefined),
    marketCapInr,
    freeFloatMcapInr,
    enterpriseValueInr: scr?.enterpriseValueInr ?? null,
    currentPrice: scr?.currentPrice ?? null,
    trailingPE: scr?.trailingPE ?? quarterWindow?.trailingPE ?? null,
    bookValuePerShare: scr?.bookValuePerShare ?? null,
    priceToBook: scr?.priceToBook ?? null,
    dividendYieldPct: scr?.dividendYieldPct ?? null,
    roePct: useXbrlRoe ? xbrl!.roePct : scr?.roePct ?? null,
    rocePct: annual?.rocePct ?? scr?.rocePct ?? null,
    revenueGrowthPct: useXbrlRev ? xbrl!.revenueGrowthPct : scr?.revenueGrowthPct ?? null,
    profitGrowthPct: useXbrlProf ? xbrl!.profitGrowthPct : scr?.profitGrowthPct ?? null,
    profitGrowthClassification: useXbrlProf ? undefined : scr?.profitGrowthClassification,
    debtToEquity,
    interestCoverage,
    interestCoverageStatus: useXbrlIc ? undefined : scr?.interestCoverageStatus,
    operatingCashFlowInr: annual?.operatingCashFlowInr ?? scr?.operatingCashFlowInr ?? null,
    freeCashFlowInr: scr?.freeCashFlowInr ?? null,
    sharesOutstanding: scr?.sharesOutstanding ?? null,
    evToEbitda: scr?.evToEbitda ?? null,
    epsCurr,
    epsPrev,
    epsCurrPeriod,
    epsPrevPeriod,
    epsTtmCurr,
    epsTtmPrev,
    epsPrevProvenance,
    epsCurrProvenance,
    epsTtmPrevProvenance,
    epsTtmCurrProvenance,
    promoterHoldingPct: scr?.promoterHoldingPct ?? null,
    fiiHoldingPct: scr?.fiiHoldingPct ?? null,
    diiHoldingPct: scr?.diiHoldingPct ?? null,
    mfHoldingPct: scr?.mfHoldingPct ?? null,
    promoterPledgePct: scr?.promoterPledgePct ?? null,
    isFinancingFormat: scr?.isFinancingFormat ?? undefined,
    publicHoldingPct: scr?.publicHoldingPct ?? null,
    shareholdingQuarters: scr?.shareholdingQuarters ?? [],
    annualYears: scr?.annualYears ?? [],
    metricEvidence,
    fetchedAtUtc: epsFetchedAtUtc,
    xbrlAttemptedFilingUrl: chosenFiling?.officialFilingUrl || existing?.xbrlAttemptedFilingUrl,
  };

  await saveIndianFundamentalsEntry(payload);
  const saved = loadIndianFundamentalsCache()[sym] ?? payload;
  await syncScreenerShareholdingCache(saved);
  return saved;
}
