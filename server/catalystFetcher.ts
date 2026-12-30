import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NSEApi, NSEClient } from 'nse-bse-api';
import { parseJsonResponseSafe } from './safeHttpJson.ts';
import { buildSafeBseAttachmentUrl, resolveSafeBseRedirectUrl } from '../src/utils/safeExternalUrl.ts';
import type {
  BulkBlock30DSummary,
  BulkBlockDealItem,
  CatalystScreenerResponse,
  CorporateAnnouncementItem,
  DailyBhavRow,
  FourQuarterTrendClassification,
  FundamentalProfile,
  PreResultBusinessTrend,
  PreResultOpportunityScoreBreakdown,
  PreResultPriceActionSummary,
  PreResultSetupBucket,
  PreResultSortBy,
  PreResultTradePlan,
  QuarterlyFinancialPoint,
  RejectionGateVerdict,
  ResultDateStatus,
  ResultPriorityTier,
  ScreenerRow,
  StockCatalystProfile,
  StockNewsItem,
  UpcomingResultObservationResponse,
  UpcomingResultStockItem,
} from '../src/types/trading.ts';
import {
  evaluateAccumulationDistribution,
  evaluatePriceStructure,
  evaluateVolumeProfile,
} from './institutionalFootprintEngine.ts';
import {
  atomicWriteJsonSync,
  readJsonSafe,
  withFileLock,
} from './filePersistence.ts';
import {
  loadLiveFundamentalOverrides,
  type LiveFundamentalRecord,
  toIstDateIso,
  upsertAndSaveFundamentalOverrides,
} from './liveFetcher.ts';
import { parseCatalystDate } from './shortlistCatalystNormalizer.ts';
import {
  classifyNewsHeadline,
  deduplicateNewsItems,
} from './newsIntelligence.ts';
import type { HistoricalCatalystEvent } from '../src/utils/noChaseWaveRadar.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { computeAvwapProxyMetrics } from './stockBehaviorLedger.ts';

/**
 * Normalizes announcement date strings (ISO, YYYY-MM-DD, DD-Mon-YYYY [HH:mm:ss], DD/MM/YYYY)
 * to full YYYY-MM-DD in IST without truncating 11-char DD-Mon-YYYY dates into DD-Mon-202.
 */
export function normalizeAnnouncementIsoDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const ymd = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (ymd) {
    const y = Number(ymd[1].slice(0, 4));
    return y >= 1990 && y <= 2100 ? ymd[1] : null;
  }
  const parsed = parseCatalystDate(s);
  if (parsed) {
    const iso = toIstDateIso(parsed);
    const y = Number(iso.slice(0, 4));
    return y >= 1990 && y <= 2100 ? iso : null;
  }
  return null;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let sharedNseHttpClient: NSEApi.HttpClient | null = null;
function getNseHttpClient(): NSEApi.HttpClient {
  if (!sharedNseHttpClient) {
    const cookieDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(cookieDir, { recursive: true });
    sharedNseHttpClient = new NSEApi.HttpClient(cookieDir, true, 15000);
  }
  return sharedNseHttpClient;
}

let sharedNseAnnouncementsClient: NSEClient | null = null;
function getNseAnnouncementsClient(): NSEClient {
  if (!sharedNseAnnouncementsClient) {
    const cookieDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(cookieDir, { recursive: true });
    sharedNseAnnouncementsClient = new NSEClient(cookieDir, {
      server: true,
      timeout: 7000,
    });
  }
  return sharedNseAnnouncementsClient;
}

const CATALYST_NEWS_COVERAGE_VERSION = 3;

export function hasCurrentCatalystNewsCoverage(entry: { newsCoverageVersion?: number } | null | undefined): boolean {
  return entry?.newsCoverageVersion === CATALYST_NEWS_COVERAGE_VERSION;
}

type CatalystNewsSourceStatus =
  | 'SUCCESS_WITH_ITEMS'
  | 'SUCCESS_EMPTY'
  | 'PARTIAL'
  | 'FAILED'
  | 'NOT_APPLICABLE';

export function mergeCatalystNewsCacheState(params: {
  existing?: { news7D?: StockNewsItem[]; announcements?: CorporateAnnouncementItem[] } | null;
  newsStatus: 'SUCCESS' | 'FAILED';
  newsItems: StockNewsItem[];
  bseStatus: CatalystNewsSourceStatus;
  bseItems: CorporateAnnouncementItem[];
  nseStatus: 'SUCCESS_WITH_ITEMS' | 'SUCCESS_EMPTY' | 'FAILED';
  nseItems: CorporateAnnouncementItem[];
}): {
  news7D: StockNewsItem[];
  announcements: CorporateAnnouncementItem[];
  newsCoverageVersion: number | undefined;
  coverageComplete: boolean;
} {
  const bseComplete = ['SUCCESS_WITH_ITEMS', 'SUCCESS_EMPTY', 'NOT_APPLICABLE'].includes(params.bseStatus);
  const nseComplete = params.nseStatus !== 'FAILED';
  const coverageComplete = params.newsStatus === 'SUCCESS' && bseComplete && nseComplete;
  const preserveExisting = !coverageComplete;
  const announcements = [
    ...(preserveExisting ? params.existing?.announcements ?? [] : []),
    ...params.bseItems,
    ...params.nseItems,
  ];
  const seen = new Set<string>();
  const dedupedAnnouncements = announcements.filter((item) => {
    const key = `${String(item.date || '').slice(0, 10)}|${String(item.subject || '').trim().toLowerCase()}`;
    if (!item.subject || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    news7D: params.newsStatus === 'SUCCESS'
      ? params.newsItems
      : params.existing?.news7D ?? [],
    announcements: dedupedAnnouncements,
    newsCoverageVersion: coverageComplete ? CATALYST_NEWS_COVERAGE_VERSION : undefined,
    coverageComplete,
  };
}

interface CachedStockCatalyst {
  symbol: string;
  companyName: string;
  bseScripCode?: string;
  nextResultDate: string;
  isResultEstimate: boolean;
  resultDateStatus?: ResultDateStatus;
  resultSource: string;
  resultDateUpdatedUtc?: string;
  news7D: StockNewsItem[];
  announcements: CorporateAnnouncementItem[];
  newsCoverageVersion?: number;
  fetchedAtUtc: string;
}

interface CatalystCacheFile {
  lastUniverseQuoteSyncUtc: string;
  bySymbol: Record<string, CachedStockCatalyst>;
}

interface BulkBlockStoreFile {
  lastSyncedUtc: string;
  deals: BulkBlockDealItem[];
}

function catalystsCachePath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'catalysts_cache.json');
}

function bulkBlockStorePath(): string {
  return path.join(process.cwd(), 'data', 'research', 'bulk_block_deals_30d.json');
}

function bseScripMapPath(rootDir = process.cwd()): string {
  // The legacy map may contain first-result fallbacks from older resolver
  // versions. Start a clean map and persist only exact-symbol verified codes.
  return path.join(rootDir, 'data', 'research', 'bse_scrip_map_exact_v2.json');
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function loadCatalystCache(
  throwOnCorruptWithoutBackup = false,
  rootDir = process.cwd()
): CatalystCacheFile {
  const file = catalystsCachePath(rootDir);
  const parsed = readJsonSafe<Partial<CatalystCacheFile>>(file, {}, {
    validate: (v): v is Partial<CatalystCacheFile> => isPlainRecord(v),
    throwOnCorruptWithoutBackup,
  });
  return {
    lastUniverseQuoteSyncUtc:
      typeof parsed.lastUniverseQuoteSyncUtc === 'string' ? parsed.lastUniverseQuoteSyncUtc : '',
    bySymbol:
      parsed.bySymbol && isPlainRecord(parsed.bySymbol)
        ? (parsed.bySymbol as Record<string, CachedStockCatalyst>)
        : {},
  };
}

export async function upsertCatalystOfficialDates(
  entries: Array<{ symbol: string; date: string; source: string; companyName?: string; bseScripCode?: string }>,
  _refIso: string,
  rootDir = process.cwd()
): Promise<number> {
  if (entries.length === 0) return 0;
  const file = catalystsCachePath(rootDir);
  const nowIso = new Date().toISOString();
  return withFileLock(file, () => {
    const cache = loadCatalystCache(false, rootDir);
    let updated = 0;
    for (const item of entries) {
      const sym = item.symbol.trim().toUpperCase();
      if (!sym || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)) continue;
      const prev = cache.bySymbol[sym];
      cache.bySymbol[sym] = {
        symbol: sym,
        companyName: prev?.companyName || item.companyName || sym,
        bseScripCode: prev?.bseScripCode || item.bseScripCode,
        nextResultDate: item.date,
        isResultEstimate: false,
        resultDateStatus: 'OFFICIAL',
        resultSource: item.source,
        resultDateUpdatedUtc: nowIso,
        news7D: prev?.news7D ?? [],
        announcements: prev?.announcements ?? [],
        fetchedAtUtc: prev?.fetchedAtUtc || nowIso,
      };
      updated += 1;
    }
    if (updated > 0) {
      atomicWriteJsonSync(file, cache, { pretty: true, preserveBackup: true });
    }
    return updated;
  });
}

export function loadBulkBlockStore(throwOnCorruptWithoutBackup = false): BulkBlockStoreFile {
  const file = bulkBlockStorePath();
  const parsed = readJsonSafe<Partial<BulkBlockStoreFile>>(file, {}, {
    validate: (v): v is Partial<BulkBlockStoreFile> => isPlainRecord(v),
    throwOnCorruptWithoutBackup,
  });
  return {
    lastSyncedUtc: typeof parsed.lastSyncedUtc === 'string' ? parsed.lastSyncedUtc : '',
    deals: Array.isArray(parsed.deals) ? (parsed.deals as BulkBlockDealItem[]) : [],
  };
}

export function loadBseScripMap(throwOnCorruptWithoutBackup = false, rootDir = process.cwd()): Record<string, string> {
  return readJsonSafe<Record<string, string>>(bseScripMapPath(rootDir), {}, {
    validate: (v): v is Record<string, string> => isPlainRecord(v),
    throwOnCorruptWithoutBackup,
  });
}

let yahooCookie = '';
let yahooCrumb = '';
let yahooCrumbExpiry = 0;

async function getYahooQuoteSession(): Promise<{ cookie: string; crumb: string }> {
  if (yahooCookie && yahooCrumb && Date.now() < yahooCrumbExpiry) {
    return { cookie: yahooCookie, crumb: yahooCrumb };
  }
  const r0 = await fetch('https://fc.yahoo.com', {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(8000),
  });
  const setCookies =
    typeof r0.headers.getSetCookie === 'function'
      ? r0.headers.getSetCookie()
      : [r0.headers.get('set-cookie')].filter((x): x is string => Boolean(x));
  const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
  const rc = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': UA, Cookie: cookie },
    signal: AbortSignal.timeout(8000),
  });
  if (!rc.ok) throw new Error(`Yahoo crumb HTTP ${rc.status}`);
  const crumb = (await rc.text()).trim();
  if (!crumb) throw new Error('Yahoo empty crumb');
  yahooCookie = cookie;
  yahooCrumb = crumb;
  yahooCrumbExpiry = Date.now() + 15 * 60 * 1000;
  return { cookie, crumb };
}

function isStrictIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function parseNseDealDateToIso(raw: string): string {
  const clean = String(raw || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toUpperCase();
  if (!clean) return '';

  const months: Record<string, string> = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
  };

  let resolved = '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    resolved = clean;
  } else {
    const named4 = clean.match(/^(\d{1,2})[-/\s]([A-Z]{3})[-/\s](\d{4})$/);
    const named2 = clean.match(/^(\d{1,2})[-/\s]([A-Z]{3})[-/\s](\d{2})$/);
    const numeric = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);

    if (named4 && months[named4[2]]) {
      resolved = `${named4[3]}-${months[named4[2]]}-${named4[1].padStart(2, '0')}`;
    } else if (named2 && months[named2[2]]) {
      resolved = `20${named2[3]}-${months[named2[2]]}-${named2[1].padStart(2, '0')}`;
    } else if (numeric) {
      const day = Number(numeric[1]);
      const month = Number(numeric[2]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        resolved = `${numeric[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }

  return isStrictIsoCalendarDate(resolved) ? resolved : '';
}

function normalizeDealSymbol(raw: string): string {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '')
    .replace(/-EQ$/i, '');
}

function normalizeDealClientName(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !cleaned ||
    cleaned === '-' ||
    /^(NA|N\/A|NULL|UNDEFINED|UNKNOWN|NONE|-)$/i.test(cleaned)
  ) {
    return 'UNKNOWN';
  }
  return cleaned;
}

function formatCompactCrOrLakhs(valCr: number): string {
  const abs = Math.abs(valCr);
  if (abs > 0 && abs < 0.1) {
    return `₹${(valCr * 100).toFixed(1)} L`;
  }
  return `₹${valCr.toFixed(2)} Cr`;
}

function formatIsoToDdmmyyyy(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function resolveActiveRefIso(refIsoDate?: string): string {
  const todayIso = toIstDateIso();
  if (refIsoDate && /^\d{4}-\d{2}-\d{2}$/.test(refIsoDate)) {
    return refIsoDate > todayIso ? refIsoDate : todayIso;
  }
  return todayIso;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function buildBatchTrancheKey(params: {
  exchange: 'NSE' | 'BSE';
  date: string;
  symbol: string;
  clientName: string;
  buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
  quantity: number;
  tradePrice: number;
}): string {
  const priceBucket = Math.round(params.tradePrice * 100);
  return `${params.exchange}|${params.date}|${params.symbol}|${params.clientName.toUpperCase()}|${params.buySell}|${params.quantity}|${priceBucket}`;
}

export function buildReverseBseScripMap(
  scripMap: Record<string, string> = loadBseScripMap()
): Map<string, string> {
  const rev = new Map<string, string>();
  for (const [sym, code] of Object.entries(scripMap)) {
    const cleanCode = String(code || '').trim();
    const cleanSym = normalizeDealSymbol(sym);
    if (cleanCode && cleanSym) {
      rev.set(cleanCode, cleanSym);
    }
  }
  return rev;
}

export function parseNseDealsCsv(
  csvText: string,
  dealType: 'BULK' | 'BLOCK',
  options?: { exchange?: 'NSE' | 'BSE' }
): BulkBlockDealItem[] {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim().toUpperCase());
  const dateIdx = header.findIndex((h) => h.includes('DATE'));
  const symIdx = header.findIndex((h) => h === 'SYMBOL' || h.includes('SYMBOL'));
  const clientIdx = header.findIndex((h) => h.includes('CLIENT'));
  const sideIdx = header.findIndex(
    (h) => h.includes('BUY') || h.includes('SELL') || h === 'SIDE' || h.includes('TRANSACTION') || h === 'DEAL TYPE'
  );
  const qtyIdx = header.findIndex((h) => h.includes('QUANTITY') || h === 'QTY');
  const priceIdx = header.findIndex((h) => h.includes('PRICE') || h.includes('WATP'));
  const remarksIdx = header.findIndex((h) => h.includes('REMARK') || h.includes('DEAL ID') || h.includes('ORDER'));

  if (symIdx < 0 || sideIdx < 0 || qtyIdx < 0) return [];

  const exchange = options?.exchange === 'BSE' ? 'BSE' : 'NSE';
  const batchTrancheCounts = new Map<string, number>();
  const deals: BulkBlockDealItem[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const symbol = normalizeDealSymbol(cols[symIdx] || '');
    const rawSide = (cols[sideIdx] || '').trim().toUpperCase();
    const qty = Number((cols[qtyIdx] || '').replace(/,/g, ''));
    const price = priceIdx >= 0 ? Number((cols[priceIdx] || '').replace(/,/g, '')) : 0;
    const dateIso = dateIdx >= 0 ? parseNseDealDateToIso(cols[dateIdx] || '') : '';
    const rawClient = clientIdx >= 0 ? (cols[clientIdx] || '').replace(/\s+/g, ' ').trim() : '';
    const clientName = normalizeDealClientName(rawClient);
    const remarksRaw = remarksIdx >= 0 ? (cols[remarksIdx] || '').trim() : '';

    if (!symbol || !dateIso || !Number.isFinite(qty) || qty <= 0) continue;
    let buySell: 'BUY' | 'SELL' | 'UNVERIFIED' = 'UNVERIFIED';
    if (rawSide.startsWith('S')) buySell = 'SELL';
    else if (rawSide.startsWith('B') || rawSide === 'P' || rawSide.startsWith('PURCHASE')) buySell = 'BUY';

    const tradePrice = Number.isFinite(price) && price >= 0 ? price : 0;
    const valueCr = Number(((qty * tradePrice) / 1e7).toFixed(4));
    const missingReasons: string[] = [];
    if (buySell === 'UNVERIFIED') missingReasons.push('missing BUY/SELL side');
    if (clientName === 'UNKNOWN') missingReasons.push('missing participant name');
    if (tradePrice <= 0) missingReasons.push('missing trade price');
    const isVerified = missingReasons.length === 0;
    const baseKey = buildBatchTrancheKey({
      exchange,
      date: dateIso,
      symbol,
      clientName,
      buySell,
      quantity: qty,
      tradePrice,
    });
    const trancheSeq = (batchTrancheCounts.get(baseKey) ?? 0) + 1;
    batchTrancheCounts.set(baseKey, trancheSeq);

    deals.push({
      date: dateIso,
      dealType,
      symbol,
      clientName,
      buySell,
      quantity: qty,
      tradePrice,
      valueCr,
      exchange,
      verificationStatus: isVerified ? 'VERIFIED' : 'UNVERIFIED',
      ...(isVerified ? {} : { verificationNote: `NSE disclosure unverified: ${missingReasons.join(', ')}.` }),
      ...(remarksRaw && remarksRaw !== '-' && remarksRaw !== 'NA' ? { dealId: remarksRaw } : {}),
      trancheSeq,
    });
  }
  return deals;
}

export function parseBseDealsCsv(
  csvText: string,
  dealType: 'BULK' | 'BLOCK',
  scripToSymbolMap: Map<string, string> = buildReverseBseScripMap()
): BulkBlockDealItem[] {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim().toUpperCase());

  const dateIdx = header.findIndex((h) => h.includes('DATE'));
  const codeIdx = header.findIndex((h) => h.includes('SCRIP') || h.includes('SECURITY CODE') || h === 'CODE');
  const secNameIdx = header.findIndex((h) => h.includes('SECURITY NAME') || h.includes('COMPANY'));
  const symIdx = header.findIndex((h) => h === 'SYMBOL' || h.includes('SYMBOL'));
  const clientIdx = header.findIndex((h) => h.includes('CLIENT'));
  const sideIdx = header.findIndex(
    (h) => h.includes('DEAL TYPE') || h.includes('BUY') || h.includes('SELL') || h === 'SIDE' || h.includes('TRANSACTION')
  );
  const qtyIdx = header.findIndex((h) => h.includes('QUANTITY') || h === 'QTY');
  const priceIdx = header.findIndex((h) => h.includes('PRICE') || h.includes('RATE'));

  if (qtyIdx < 0 || (codeIdx < 0 && symIdx < 0 && secNameIdx < 0)) return [];

  const batchTrancheCounts = new Map<string, number>();
  const deals: BulkBlockDealItem[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const rawCode = codeIdx >= 0 ? String(cols[codeIdx] || '').trim() : '';
    const mappedSym = rawCode ? scripToSymbolMap.get(rawCode) || '' : '';
    const rawSym = symIdx >= 0 ? normalizeDealSymbol(cols[symIdx] || '') : '';
    const rawSecName = secNameIdx >= 0 ? String(cols[secNameIdx] || '').trim() : '';
    const symbol =
      mappedSym ||
      rawSym ||
      (rawCode ? `BSE:${rawCode}` : normalizeDealSymbol(rawSecName));
    const dateIso = dateIdx >= 0 ? parseNseDealDateToIso(cols[dateIdx] || '') : '';
    const qty = Number((cols[qtyIdx] || '').replace(/,/g, ''));
    const price = priceIdx >= 0 ? Number((cols[priceIdx] || '').replace(/,/g, '')) : 0;
    const rawSide = sideIdx >= 0 ? (cols[sideIdx] || '').trim().toUpperCase() : '';
    const rawClient = clientIdx >= 0 ? (cols[clientIdx] || '').replace(/\s+/g, ' ').trim() : '';
    const clientName = normalizeDealClientName(rawClient);

    if (!symbol || !dateIso || !Number.isFinite(qty) || qty <= 0) continue;

    let buySell: 'BUY' | 'SELL' | 'UNVERIFIED' = 'UNVERIFIED';
    if (rawSide.startsWith('S')) buySell = 'SELL';
    else if (rawSide.startsWith('B') || rawSide === 'P' || rawSide.startsWith('PURCHASE')) buySell = 'BUY';

    const tradePrice = Number.isFinite(price) && price >= 0 ? price : 0;
    const valueCr = Number(((qty * tradePrice) / 1e7).toFixed(4));

    const missingReasons: string[] = [];
    if (buySell === 'UNVERIFIED') missingReasons.push('missing BUY/SELL side');
    if (clientName === 'UNKNOWN') missingReasons.push('missing client attribution');
    if (tradePrice <= 0) missingReasons.push('missing trade price');
    if (!mappedSym && !rawSym) missingReasons.push('unmapped BSE scrip code');

    const verificationStatus: 'VERIFIED' | 'UNVERIFIED' =
      missingReasons.length === 0 ? 'VERIFIED' : 'UNVERIFIED';

    const baseKey = buildBatchTrancheKey({
      exchange: 'BSE',
      date: dateIso,
      symbol,
      clientName,
      buySell,
      quantity: qty,
      tradePrice,
    });
    const trancheSeq = (batchTrancheCounts.get(baseKey) ?? 0) + 1;
    batchTrancheCounts.set(baseKey, trancheSeq);

    deals.push({
      date: dateIso,
      dealType,
      symbol,
      clientName,
      buySell,
      quantity: qty,
      tradePrice,
      valueCr,
      exchange: 'BSE',
      verificationStatus,
      ...(missingReasons.length > 0
        ? { verificationNote: `BSE disclosure unverified: ${missingReasons.join(', ')}` }
        : {}),
      trancheSeq,
    });
  }

  return deals;
}

export function parseBseLiveBlockDealsJson(
  payload: unknown,
  scripToSymbolMap: Map<string, string> = buildReverseBseScripMap()
): BulkBlockDealItem[] {
  if (!isPlainRecord(payload)) return [];
  const rows = [
    ...(Array.isArray(payload.Table1) ? payload.Table1 : []),
    ...(Array.isArray(payload.Table) ? payload.Table : []),
  ];
  const seenRowFingerprint = new Set<string>();
  const batchTrancheCounts = new Map<string, number>();
  const deals: BulkBlockDealItem[] = [];

  for (const r of rows) {
    if (!isPlainRecord(r)) continue;
    const rawCode = String(r.ScripCode ?? r.SCRIPCODE ?? '').trim();
    const secName = String(r.Security_Name ?? '').replace(/\s+/g, ' ').trim();
    const mappedSym = rawCode ? scripToSymbolMap.get(rawCode) || '' : '';
    const symbol = mappedSym || (rawCode ? `BSE:${rawCode}` : normalizeDealSymbol(secName));
    const dateRaw = String(r.TRANDATE ?? r.DT_TM ?? r.InstDttm ?? r.PostGre_TimeStamp ?? '').slice(0, 10);
    const dateIso = parseNseDealDateToIso(dateRaw);
    const qty = Number(String(r.QTY ?? r.volume ?? '0').replace(/,/g, ''));
    const price = Number(String(r.Rate ?? r.price ?? r.CloseVal ?? '0').replace(/,/g, ''));
    const session = String(r.SessionNO ?? r.Session ?? '1').trim();
    const tsKey = String(r.InstDttm ?? r.PostGre_TimeStamp ?? '').trim();

    if (!symbol || !dateIso || !Number.isFinite(qty) || qty <= 0) continue;
    const tradePrice = Number.isFinite(price) && price >= 0 ? price : 0;
    const valueCr = Number(((qty * tradePrice) / 1e7).toFixed(4));

    const printFingerprint = `${rawCode}|${dateIso}|${session}|${qty}|${Math.round(tradePrice * 100)}|${tsKey}`;
    if (seenRowFingerprint.has(printFingerprint)) continue;
    seenRowFingerprint.add(printFingerprint);

    const clientName = 'BSE Block Window (Client/Side Undisclosed)';
    const baseKey = buildBatchTrancheKey({
      exchange: 'BSE',
      date: dateIso,
      symbol,
      clientName,
      buySell: 'UNVERIFIED',
      quantity: qty,
      tradePrice,
    });
    const trancheSeq = (batchTrancheCounts.get(baseKey) ?? 0) + 1;
    batchTrancheCounts.set(baseKey, trancheSeq);

    deals.push({
      date: dateIso,
      dealType: 'BLOCK',
      symbol,
      clientName,
      buySell: 'UNVERIFIED',
      quantity: qty,
      tradePrice,
      valueCr,
      exchange: 'BSE',
      verificationStatus: 'UNVERIFIED',
      verificationNote:
        'BSE intraday block tape reports print size & price without buyer/seller attribution.',
      dealId: tsKey ? `BSE-S${session}-${tsKey}` : undefined,
      trancheSeq,
    });
  }

  return deals;
}

export function filterDealsWithin30Days(
  deals: BulkBlockDealItem[],
  refIsoDate?: string,
  windowDays = 30
): BulkBlockDealItem[] {
  if (refIsoDate && !isStrictIsoCalendarDate(refIsoDate)) return [];
  if (!Number.isFinite(windowDays) || windowDays < 0) return [];

  const activeRefIso = refIsoDate || toIstDateIso();
  if (!isStrictIsoCalendarDate(activeRefIso)) return [];
  const refMs = Date.parse(`${activeRefIso}T00:00:00Z`);
  const cutoffMs = refMs - windowDays * 24 * 60 * 60 * 1000;

  return deals.filter((deal) => {
    if (!deal?.date) return false;
    const normalizedDate = parseNseDealDateToIso(deal.date);
    if (!normalizedDate) return false;
    const dealMs = Date.parse(`${normalizedDate}T00:00:00Z`);
    return Number.isFinite(dealMs) && dealMs >= cutoffMs && dealMs <= refMs;
  });
}

export function mergeAndDeduplicateBulkBlockDeals(
  existingDeals: BulkBlockDealItem[],
  fetchedDeals: BulkBlockDealItem[],
  refIsoDate?: string
): BulkBlockDealItem[] {
  // Collapse exact cross-reported BLOCK + BULK duplicate prints on the same exchange
  // (NSE reports block-window prints exceeding 0.5% equity in both bulk_deals and block_deals),
  // preferring 'BLOCK' attribution and 'VERIFIED' over 'UNVERIFIED', while preserving:
  // - distinct exchange prints (NSE vs BSE)
  // - distinct legitimate tranches (via dealId or trancheSeq)
  const dedup = new Map<string, BulkBlockDealItem>();
  const withinWindow = filterDealsWithin30Days([...existingDeals, ...fetchedDeals], refIsoDate, 30);

  for (const raw of withinWindow) {
    const symbol = normalizeDealSymbol(raw.symbol);
    const date = parseNseDealDateToIso(raw.date);
    const clientName = normalizeDealClientName(raw.clientName);
    const quantity = Number(raw.quantity);
    const tradePrice = Number.isFinite(raw.tradePrice) && raw.tradePrice >= 0 ? raw.tradePrice : 0;
    if (!symbol || !date || !Number.isFinite(quantity) || quantity <= 0) continue;

    const rawSide = String(raw.buySell || '').trim().toUpperCase();
    const buySell: 'BUY' | 'SELL' | 'UNVERIFIED' = rawSide.startsWith('S')
      ? 'SELL'
      : rawSide.startsWith('B')
        ? 'BUY'
        : 'UNVERIFIED';
    const dealType: 'BULK' | 'BLOCK' = raw.dealType === 'BLOCK' ? 'BLOCK' : 'BULK';
    const exchange: 'NSE' | 'BSE' = raw.exchange === 'BSE' ? 'BSE' : 'NSE';
    const isClientUnknown =
      !raw.clientName ||
      clientName === 'UNKNOWN' ||
      clientName === 'Institutional / Client' ||
      clientName === '-';
    const missingReasons: string[] = [];
    const addReason = (reason: string) => {
      const normalized = reason.trim().replace(/[.]+$/, '');
      if (normalized && !missingReasons.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
        missingReasons.push(normalized);
      }
    };
    if (raw.verificationStatus === 'UNVERIFIED') {
      const priorNote = String(raw.verificationNote || '').replace(/^NSE disclosure unverified:\s*/i, '');
      const priorReasons = priorNote.split(';').map((reason) => reason.trim()).filter(Boolean);
      if (priorReasons.length) priorReasons.forEach(addReason);
      else addReason('unverified source disclosure');
    }
    if (buySell === 'UNVERIFIED') {
      addReason('missing BUY/SELL side attribution');
    }
    if (tradePrice <= 0) {
      addReason('missing or non-positive trade price');
    }
    if (symbol.startsWith('BSE:')) {
      addReason('unmapped BSE symbol');
    }
    if (isClientUnknown) {
      addReason('missing or UNKNOWN participant disclosure');
    }

    const verificationStatus: 'VERIFIED' | 'UNVERIFIED' =
      missingReasons.length === 0 ? 'VERIFIED' : 'UNVERIFIED';
    const verificationNote =
      missingReasons.length > 0 ? `NSE disclosure unverified: ${missingReasons.join('; ')}.` : raw.verificationNote;

    const valueCr = Number(((quantity * tradePrice) / 1e7).toFixed(4));
    const trancheSeq =
      typeof raw.trancheSeq === 'number' && Number.isFinite(raw.trancheSeq) && raw.trancheSeq >= 1
        ? Math.floor(raw.trancheSeq)
        : 1;

    const item: BulkBlockDealItem = {
      date,
      dealType,
      symbol,
      clientName,
      buySell,
      quantity,
      tradePrice,
      valueCr,
      exchange,
      verificationStatus,
      ...(verificationNote ? { verificationNote } : {}),
      ...(raw.dealId ? { dealId: raw.dealId } : {}),
      ...(trancheSeq > 1 ? { trancheSeq } : {}),
    };

    const baseKey = buildBatchTrancheKey({
      exchange,
      date,
      symbol,
      clientName,
      buySell,
      quantity,
      tradePrice,
    });
    const contentKey = `${baseKey}|t${trancheSeq}`;
    const idKey = raw.dealId ? `${exchange}|ID:${raw.dealId}|${symbol}` : null;

    let matchedKey: string | null = null;
    if (idKey && dedup.has(idKey)) {
      matchedKey = idKey;
    } else if (dedup.has(contentKey)) {
      matchedKey = contentKey;
    }

    if (!matchedKey) {
      const primaryKey = idKey || contentKey;
      dedup.set(primaryKey, item);
      if (idKey) dedup.set(contentKey, item);
    } else {
      const prev = dedup.get(matchedKey)!;
      const prevVerified = prev.verificationStatus !== 'UNVERIFIED';
      const itemVerified = item.verificationStatus !== 'UNVERIFIED';
      const enriched: BulkBlockDealItem = {
        ...prev,
        ...(itemVerified ? item : {}),
        dealType: prev.dealType === 'BLOCK' || item.dealType === 'BLOCK' ? 'BLOCK' : 'BULK',
        verificationStatus: prevVerified || itemVerified ? 'VERIFIED' : 'UNVERIFIED',
        dealId: item.dealId || prev.dealId,
      };
      dedup.set(matchedKey, enriched);
      if (idKey) dedup.set(idKey, enriched);
      dedup.set(contentKey, enriched);
    }
  }

  const uniqueDeals = Array.from(new Set(dedup.values()));
  return uniqueDeals.sort((a, b) => {
    const dateDiff = b.date.localeCompare(a.date);
    if (dateDiff !== 0) return dateDiff;
    return (b.valueCr || 0) - (a.valueCr || 0);
  });
}

let inFlightBulkSyncPromise: Promise<BulkBlockStoreFile> | null = null;

export async function syncNseBulkBlockDeals(
  refIsoDate?: string,
  options?: { force?: boolean }
): Promise<BulkBlockStoreFile> {
  if (inFlightBulkSyncPromise) {
    return inFlightBulkSyncPromise;
  }

  const run = async (): Promise<BulkBlockStoreFile> => {
    const existing = loadBulkBlockStore();
    const activeRefIso = resolveActiveRefIso(refIsoDate);
    const existingWindowDeals = filterDealsWithin30Days(existing.deals, activeRefIso, 30);
    const existingDatesCount = new Set(existingWindowDeals.map((d) => d.date)).size;
    const lastSyncMs = existing.lastSyncedUtc ? Date.parse(existing.lastSyncedUtc) : 0;
    const ageMs = lastSyncMs ? Date.now() - lastSyncMs : Infinity;

    // Respect short 60s cooldown on force refresh if archive already has >= 10 trading days;
    // otherwise backfill immediately so stale/partial stores recover automatically.
    if (options?.force && existingDatesCount >= 10 && ageMs < 60 * 1000) {
      const normalized = mergeAndDeduplicateBulkBlockDeals(existingWindowDeals, [], activeRefIso);
      return { lastSyncedUtc: existing.lastSyncedUtc, deals: normalized };
    }

    const nseHttp = getNseHttpClient();
    const fetched: BulkBlockDealItem[] = [];

    // 1) Primary 30-day historical archive CSVs via primed NSE HTTP/2 client
    const refMs = Date.parse(`${activeRefIso}T00:00:00Z`);
    const fromIso = new Date(refMs - 32 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const fromStr = formatIsoToDdmmyyyy(fromIso);
    const toStr = formatIsoToDdmmyyyy(activeRefIso);

    for (const [dealType, optionType] of [
      ['BULK', 'bulk_deals'],
      ['BLOCK', 'block_deals'],
    ] as const) {
      try {
        const url = `https://www.nseindia.com/api/historicalOR/bulk-block-short-deals?optionType=${optionType}&from=${fromStr}&to=${toStr}&csv=true`;
        const csvText = await nseHttp.getTextResponse(url);
        if (csvText && !csvText.trimStart().startsWith('<')) {
          fetched.push(...parseNseDealsCsv(csvText, dealType));
        }
      } catch {
        // fallback to latest CSV & snapshot below
      }
    }

    // 2) Latest-session NSE nsearchives CSVs (covers current session if historicalOR lags EOD publish)
    const headers = {
      'User-Agent': UA,
      Referer: 'https://www.nseindia.com/',
      Accept: 'text/csv,text/plain,*/*',
    };
    for (const [type, url] of [
      ['BULK', 'https://nsearchives.nseindia.com/content/equities/bulk.csv'],
      ['BLOCK', 'https://nsearchives.nseindia.com/content/equities/block.csv'],
    ] as const) {
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
        if (res.ok) {
          const text = await res.text();
          if (text && !text.trimStart().startsWith('<')) {
            fetched.push(...parseNseDealsCsv(text, type));
          }
        }
      } catch {
        // non-fatal
      }
    }

    // 3) Live NSE snapshot-capital-market-largedeal JSON via primed NSE client (fallback to fetch)
    interface NseLargeDealSnapshot {
      BULK_DEALS_DATA?: Array<Record<string, unknown>>;
      BLOCK_DEALS_DATA?: Array<Record<string, unknown>>;
    }
    try {
      let snap: NseLargeDealSnapshot | null = null;
      try {
        snap = (await nseHttp.request(
          'https://www.nseindia.com/api/snapshot-capital-market-largedeal'
        )) as NseLargeDealSnapshot;
      } catch {
        const snapRes = await fetch(
          'https://www.nseindia.com/api/snapshot-capital-market-largedeal',
          {
            headers: {
              'User-Agent': UA,
              Referer: 'https://www.nseindia.com/',
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(7000),
          }
        );
        if (snapRes.ok) {
          const parsedSnap = await parseJsonResponseSafe<NseLargeDealSnapshot>(
            snapRes,
            'NSE LargeDeal Snapshot'
          );
          if (parsedSnap.ok && parsedSnap.data) {
            snap = parsedSnap.data;
          }
        }
      }

      if (snap) {
        const ingestSnapshot = (
          arr: Array<Record<string, unknown>> | undefined,
          dealType: 'BULK' | 'BLOCK'
        ) => {
          const snapTrancheCounts = new Map<string, number>();
          for (const r of Array.isArray(arr) ? arr : []) {
            const symbol = normalizeDealSymbol(String(r.symbol || ''));
            const rawSide = String(r.buySell || '').trim().toUpperCase();
            const qty = Number(String(r.qty || '0').replace(/,/g, ''));
            const price = Number(String(r.watp || '0').replace(/,/g, ''));
            const dateIso = parseNseDealDateToIso(String(r.date || ''));
            const rawClient = String(r.clientName || '').replace(/\s+/g, ' ').trim();
            const clientName = normalizeDealClientName(rawClient);
            if (!symbol || !dateIso || !Number.isFinite(qty) || qty <= 0) continue;
            const buySell: 'BUY' | 'SELL' | 'UNVERIFIED' = rawSide.startsWith('S')
              ? 'SELL'
              : rawSide.startsWith('B')
                ? 'BUY'
                : 'UNVERIFIED';
            const tradePrice = Number.isFinite(price) && price >= 0 ? price : 0;
            const valueCr = Number(((qty * tradePrice) / 1e7).toFixed(4));
            const isVerified = buySell !== 'UNVERIFIED' && tradePrice > 0 && clientName !== 'UNKNOWN';
            const baseKey = buildBatchTrancheKey({
              exchange: 'NSE',
              date: dateIso,
              symbol,
              clientName,
              buySell,
              quantity: qty,
              tradePrice,
            });
            const trancheSeq = (snapTrancheCounts.get(baseKey) ?? 0) + 1;
            snapTrancheCounts.set(baseKey, trancheSeq);
            fetched.push({
              date: dateIso,
              dealType,
              symbol,
              clientName,
              buySell,
              quantity: qty,
              tradePrice,
              valueCr,
              exchange: 'NSE',
              verificationStatus: isVerified ? 'VERIFIED' : 'UNVERIFIED',
              ...(isVerified ? {} : { verificationNote: 'Missing side, trade price, or participant name in live snapshot.' }),
              trancheSeq,
            });
          }
        };
        ingestSnapshot(snap.BULK_DEALS_DATA, 'BULK');
        ingestSnapshot(snap.BLOCK_DEALS_DATA, 'BLOCK');
      }
    } catch {
      // non-fatal fallback
    }

    // 4) Live BSE Block Deal Tape disclosure (non-fatal if BSE endpoint is unavailable)
    try {
      const bseRes = await fetch(
        'https://api.bseindia.com/BseIndiaAPI/api/HomeBulkblockDealNew/w?scripcode=',
        {
          headers: {
            'User-Agent': UA,
            Accept: 'application/json,text/plain,*/*',
            Referer: 'https://www.bseindia.com/',
            Origin: 'https://www.bseindia.com',
          },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (bseRes.ok) {
        const parsedBse = await parseJsonResponseSafe<unknown>(bseRes, 'BSE Bulk/Block Deals');
        if (parsedBse.ok && parsedBse.data) {
          fetched.push(...parseBseLiveBlockDealsJson(parsedBse.data));
        }
      }
    } catch {
      // non-fatal BSE fallback
    }

    const merged: BulkBlockStoreFile = await withFileLock(bulkBlockStorePath(), () => {
      const latestExisting = loadBulkBlockStore(true);
      const mergedDeals = mergeAndDeduplicateBulkBlockDeals(
        latestExisting.deals,
        fetched,
        activeRefIso
      );
      const nextStore: BulkBlockStoreFile = {
        lastSyncedUtc: fetched.length > 0 ? new Date().toISOString() : latestExisting.lastSyncedUtc,
        deals: mergedDeals,
      };
      atomicWriteJsonSync(bulkBlockStorePath(), nextStore, { pretty: true, preserveBackup: true });
      return nextStore;
    });
    return merged;
  };

  inFlightBulkSyncPromise = run().finally(() => {
    inFlightBulkSyncPromise = null;
  });
  return inFlightBulkSyncPromise;
}

export function groupBulkBlockDealsBySymbol(
  deals: BulkBlockDealItem[],
  refIsoDate?: string,
  days = 30
): Map<string, BulkBlockDealItem[]> {
  const windowDeals = filterDealsWithin30Days(deals, refIsoDate, days);
  const grouped = new Map<string, BulkBlockDealItem[]>();
  for (const deal of windowDeals) {
    const sym = normalizeDealSymbol(deal.symbol);
    if (!sym) continue;
    let bucket = grouped.get(sym);
    if (!bucket) {
      bucket = [];
      grouped.set(sym, bucket);
    }
    bucket.push(deal);
  }
  return grouped;
}

export function getBulkBlock30DSummaryForSymbol(
  symbol: string,
  store?: BulkBlockStoreFile,
  refIsoDate?: string,
  preGroupedWindowDealsBySymbol?: Map<string, BulkBlockDealItem[]>
): BulkBlock30DSummary {
  const sym = normalizeDealSymbol(symbol);
  const symbolWindowDeals = preGroupedWindowDealsBySymbol
    ? (preGroupedWindowDealsBySymbol.get(sym) ?? [])
    : filterDealsWithin30Days((store ?? loadBulkBlockStore()).deals, refIsoDate, 30).filter(
        (d) => normalizeDealSymbol(d.symbol) === sym
      );
  const deals =
    symbolWindowDeals.length === 0
      ? []
      : mergeAndDeduplicateBulkBlockDeals([], symbolWindowDeals, refIsoDate);

  if (deals.length === 0) {
    return {
      totalDeals: 0,
      buyCount: 0,
      sellCount: 0,
      buyValueCr: 0,
      sellValueCr: 0,
      netValueCr: 0,
      sentiment: 'NONE',
      sentimentLabel: 'No 30D Deals',
      sentimentReason: 'No NSE/BSE Bulk or Block deals recorded for this symbol in the rolling 30D archive.',
      buyPct: 0,
      topBuyClients: [],
      topSellClients: [],
      unverifiedCount: 0,
      unverifiedValueCr: 0,
      twoWayOffsetting: false,
      sameClientTwoWayNames: [],
      exchanges: [],
      neverSoloBuyTrigger: true,
      deals: [],
    };
  }
  let buyCount = 0;
  let sellCount = 0;
  let buyValueCr = 0;
  let sellValueCr = 0;
  let unverifiedCount = 0;
  let unverifiedValueCr = 0;
  const buyerVals = new Map<string, number>();
  const sellerVals = new Map<string, number>();
  const dayFlow = new Map<string, { buyCr: number; sellCr: number }>();
  const distinctBuyDates = new Set<string>();
  const exchangeSet = new Set<'NSE' | 'BSE'>();

  for (const d of deals) {
    exchangeSet.add(d.exchange === 'BSE' ? 'BSE' : 'NSE');
    const client = normalizeDealClientName(d.clientName);
    const valCr = Number.isFinite(d.valueCr) ? d.valueCr : 0;
    const isUnverified =
      d.verificationStatus === 'UNVERIFIED' ||
      client === 'UNKNOWN' ||
      client === 'Institutional / Client' ||
      (d.buySell !== 'BUY' && d.buySell !== 'SELL');
    if (isUnverified) {
      unverifiedCount++;
      unverifiedValueCr += valCr;
      continue;
    }

    const dayCur = dayFlow.get(d.date) ?? { buyCr: 0, sellCr: 0 };
    if (d.buySell === 'BUY') {
      buyCount++;
      buyValueCr += valCr;
      dayCur.buyCr += valCr;
      distinctBuyDates.add(d.date);
      buyerVals.set(client, (buyerVals.get(client) || 0) + valCr);
    } else {
      sellCount++;
      sellValueCr += valCr;
      dayCur.sellCr += valCr;
      sellerVals.set(client, (sellerVals.get(client) || 0) + valCr);
    }
    dayFlow.set(d.date, dayCur);
  }

  const buyCr = Number(buyValueCr.toFixed(2));
  const sellCr = Number(sellValueCr.toFixed(2));
  const netValueCr = Number((buyValueCr - sellValueCr).toFixed(2));
  const unverifiedCr = Number(unverifiedValueCr.toFixed(2));
  const grossCr = buyValueCr + sellValueCr;
  const buyPct = grossCr > 0 ? Number(((buyValueCr / grossCr) * 100).toFixed(1)) : buyCount > 0 ? 100 : 0;
  const exchanges = Array.from(exchangeSet);

  const buyerKeys = new Set(Array.from(buyerVals.keys()).map((n) => n.toUpperCase()));
  const sameClientTwoWayNames = Array.from(sellerVals.keys()).filter((n) =>
    buyerKeys.has(n.toUpperCase())
  );
  const hasSameDayOffsetting = Array.from(dayFlow.values()).some(
    (f) => f.buyCr > 0 && f.sellCr > 0 && Math.min(f.buyCr, f.sellCr) >= 0.25 * Math.max(f.buyCr, f.sellCr)
  );
  const hasWindowOffsetting =
    buyCount > 0 &&
    sellCount > 0 &&
    Math.min(buyValueCr, sellValueCr) >= 0.25 * Math.max(buyValueCr, sellValueCr);
  const twoWayOffsetting =
    sameClientTwoWayNames.length > 0 || hasSameDayOffsetting || hasWindowOffsetting;

  const twoWayReasons: string[] = [];
  if (sameClientTwoWayNames.length > 0) {
    twoWayReasons.push(`same-client two-way activity (${sameClientTwoWayNames.slice(0, 2).join(', ')})`);
  }
  if (hasSameDayOffsetting) {
    twoWayReasons.push('same-day offsetting buy & sell prints');
  } else if (hasWindowOffsetting) {
    twoWayReasons.push('balanced 30D buy/sell turnover');
  }
  const twoWayReason = twoWayReasons.length > 0 ? twoWayReasons.join('; ') : undefined;

  const topBuyClients = Array.from(buyerVals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, val]) => `${name} (${formatCompactCrOrLakhs(val)})`);
  const topSellClients = Array.from(sellerVals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, val]) => `${name} (${formatCompactCrOrLakhs(val)})`);

  let sentiment: BulkBlock30DSummary['sentiment'] =
    netValueCr > 0.25 ? 'POSITIVE' : netValueCr < -0.25 ? 'NEGATIVE' : 'NEUTRAL';

  let sentimentLabel = twoWayOffsetting ? 'Two-Way / Offsetting Flow' : 'Balanced Two-Way Flow';
  let sentimentReason = `Buy ₹${buyCr.toFixed(2)} Cr (${buyCount} deals, ${buyPct}%) vs Sell ₹${sellCr.toFixed(2)} Cr (${sellCount} deals) · Net ${netValueCr >= 0 ? '+' : '-'}₹${Math.abs(netValueCr).toFixed(2)} Cr`;

  if (buyCount === 0 && sellCount === 0 && unverifiedCount > 0) {
    sentiment = 'NEUTRAL';
    sentimentLabel = 'Unverified Disclosures Only';
    sentimentReason = `${unverifiedCount} unverified deal disclosure(s) totaling ₹${unverifiedCr.toFixed(2)} Cr (missing side/client attribution — excluded from directional flow).`;
  } else if (sentiment === 'POSITIVE') {
    const hasMultiSessionBuy = distinctBuyDates.size >= 2;
    sentimentLabel = twoWayOffsetting
      ? 'Net Positive · Two-Way Offsetting Flow'
      : !hasMultiSessionBuy
        ? 'Single-Session Institutional Print (Unconfirmed)'
        : buyPct >= 75
          ? 'Strong Institutional Accumulation'
          : 'Net Institutional Buying';
    sentimentReason = `Buy ₹${buyCr.toFixed(2)} Cr (${buyCount} deals, ${buyPct}% share) vs Sell ₹${sellCr.toFixed(2)} Cr (${sellCount} deals) · Net +₹${netValueCr.toFixed(2)} Cr inflow${
      topBuyClients.length > 0 ? ` · Key buyers: ${topBuyClients.slice(0, 2).join(', ')}` : ''
    }${!hasMultiSessionBuy ? ' · Single-session print only (requires multi-session repeat or delivery/price follow-through)' : ''}`;
  } else if (sentiment === 'NEGATIVE') {
    sentimentLabel = twoWayOffsetting
      ? 'Net Negative · Two-Way Offsetting Flow'
      : buyPct <= 25
        ? 'Heavy Institutional Distribution'
        : 'Net Institutional Selling';
    sentimentReason = `Sell ₹${sellCr.toFixed(2)} Cr (${sellCount} deals) vs Buy ₹${buyCr.toFixed(2)} Cr (${buyCount} deals, ${buyPct}% share) · Net -₹${Math.abs(netValueCr).toFixed(2)} Cr outflow${
      topSellClients.length > 0 ? ` · Key sellers: ${topSellClients.slice(0, 2).join(', ')}` : ''
    }`;
  } else if (topBuyClients.length > 0 || topSellClients.length > 0) {
    sentimentReason += `${topBuyClients.length > 0 ? ` · Buy: ${topBuyClients[0]}` : ''}${
      topSellClients.length > 0 ? ` · Sell: ${topSellClients[0]}` : ''
    }`;
  }

  if (twoWayReason && (buyCount > 0 || sellCount > 0)) {
    sentimentReason += ` · Flagged: ${twoWayReason}`;
  }
  if (unverifiedCount > 0 && (buyCount > 0 || sellCount > 0)) {
    sentimentReason += ` · +${unverifiedCount} unverified print(s) (₹${unverifiedCr.toFixed(2)} Cr) excluded`;
  }

  return {
    totalDeals: deals.length,
    buyCount,
    sellCount,
    buyValueCr: buyCr,
    sellValueCr: sellCr,
    netValueCr,
    sentiment,
    sentimentLabel,
    sentimentReason,
    buyPct,
    topBuyClients,
    topSellClients,
    unverifiedCount,
    unverifiedValueCr: unverifiedCr,
    twoWayOffsetting,
    ...(twoWayReason ? { twoWayReason } : {}),
    sameClientTwoWayNames,
    exchanges,
    neverSoloBuyTrigger: true,
    deals: deals.slice(0, 60),
  };
}

export function getAllBulkBlockDeals30D(params?: {
  symbol?: string;
  dealType?: string;
  buySell?: string;
  days?: number;
  limit?: number;
  refIso?: string;
}): {
  lastSyncedUtc: string;
  distinctDatesCount: number;
  oldestDealDate: string;
  latestDealDate: string;
  symbolsWithDeals: number;
  total: number;
  deals: BulkBlockDealItem[];
} {
  const store = loadBulkBlockStore();
  const days = Math.min(30, Math.max(1, params?.days ?? 30));
  const cleanDeals = mergeAndDeduplicateBulkBlockDeals(
    [],
    filterDealsWithin30Days(store.deals, params?.refIso, days),
    params?.refIso
  );

  const dates = Array.from(new Set(cleanDeals.map((d) => d.date))).sort();
  let filtered = cleanDeals;

  const sym = params?.symbol ? normalizeDealSymbol(params.symbol) : '';
  if (sym) {
    filtered = filtered.filter((d) => d.symbol === sym);
  }
  const dt = (params?.dealType || '').trim().toUpperCase();
  if (dt === 'BULK' || dt === 'BLOCK') {
    filtered = filtered.filter((d) => d.dealType === dt);
  }
  const bs = (params?.buySell || '').trim().toUpperCase();
  if (bs === 'BUY' || bs === 'SELL') {
    filtered = filtered.filter((d) => d.buySell === bs);
  }

  const limit = Math.min(10000, Math.max(1, params?.limit ?? 150));
  return {
    lastSyncedUtc: store.lastSyncedUtc,
    distinctDatesCount: dates.length,
    oldestDealDate: dates[0] || '',
    latestDealDate: dates[dates.length - 1] || '',
    symbolsWithDeals: new Set(cleanDeals.map((d) => d.symbol)).size,
    total: filtered.length,
    deals: filtered.slice(0, limit),
  };
}

let universeQuoteScanState = {
  running: false,
  processed: 0,
  total: 0,
  lastSyncedUtc: '',
};

export function getUniverseQuoteScanStatus() {
  return { ...universeQuoteScanState };
}

function pickUpcomingEarningsDate(q: Record<string, unknown>, refIso: string): {
  dateIso: string;
  isEstimate: boolean;
} {
  const startRaw = typeof q.earningsTimestampStart === 'number' ? q.earningsTimestampStart : null;
  const mainRaw = typeof q.earningsTimestamp === 'number' ? q.earningsTimestamp : null;
  const endRaw = typeof q.earningsTimestampEnd === 'number' ? q.earningsTimestampEnd : null;
  const isEst = Boolean(q.isEarningsDateEstimate);

  const candidates: number[] = [];
  for (const ts of [startRaw, mainRaw, endRaw]) {
    if (ts !== null && Number.isFinite(ts) && ts > 1577836800) {
      candidates.push(ts);
    }
  }
  if (candidates.length === 0) return { dateIso: '', isEstimate: isEst };

  const isoList = candidates
    .map((ts) => new Date(ts * 1000).toISOString().slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort((a, b) => a.localeCompare(b));

  const upcoming = isoList.find((d) => d >= refIso);
  if (upcoming) return { dateIso: upcoming, isEstimate: isEst };
  return { dateIso: '', isEstimate: isEst };
}

export async function syncUniverseQuoteCalendarAndIpo(
  symbols: string[],
  refIso: string,
  onFinished?: () => void
): Promise<{
  total: number;
  updatedCount: number;
  upcoming3mCount: number;
  ipoUnder1yCount: number;
}> {
  if (universeQuoteScanState.running) {
    return { total: universeQuoteScanState.total, updatedCount: 0, upcoming3mCount: 0, ipoUnder1yCount: 0 };
  }

  universeQuoteScanState = {
    running: true,
    processed: 0,
    total: symbols.length,
    lastSyncedUtc: universeQuoteScanState.lastSyncedUtc,
  };

  let updatedCount = 0;
  let upcoming3mCount = 0;
  let ipoUnder1yCount = 0;

  try {
    const session = await getYahooQuoteSession();
    const existingOverrides = loadLiveFundamentalOverrides();
    const recordsToUpsert: LiveFundamentalRecord[] = [];
    const CHUNK = 80;
    const todayIso = toIstDateIso();
    const activeRefIso = refIso > todayIso ? refIso : todayIso;
    const refMs = Date.parse(`${activeRefIso}T00:00:00Z`);

    for (let i = 0; i < symbols.length; i += CHUNK) {
      const slice = symbols.slice(i, i + CHUNK);
      const yfTickers = slice.map((s) => `${s}.NS`).join(',');
      try {
        let res = await fetch(
          `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
            yfTickers
          )}&crumb=${encodeURIComponent(session.crumb)}`,
          {
            headers: { 'User-Agent': UA, Cookie: session.cookie },
            signal: AbortSignal.timeout(10000),
          }
        );
        if (res.status === 401) {
          yahooCrumbExpiry = 0;
          const freshSess = await getYahooQuoteSession();
          res = await fetch(
            `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
              yfTickers
            )}&crumb=${encodeURIComponent(freshSess.crumb)}`,
            {
              headers: { 'User-Agent': UA, Cookie: freshSess.cookie },
              signal: AbortSignal.timeout(10000),
            }
          );
        }
        if (res.ok) {
          const parsedQuote = await parseJsonResponseSafe<{
            quoteResponse?: { result?: Array<Record<string, unknown>> };
          }>(res, 'Yahoo Quote Calendar API');
          const json = parsedQuote.ok ? parsedQuote.data : null;
          for (const q of json?.quoteResponse?.result ?? []) {
            const rawSym = typeof q.symbol === 'string' ? q.symbol : '';
            const sym = rawSym.replace(/\.(NS|BO)$/i, '').trim().toUpperCase();
            if (!sym) continue;

            const ftMs = typeof q.firstTradeDateMilliseconds === 'number' ? q.firstTradeDateMilliseconds : null;
            const rawFirstTradeDateIso =
              ftMs && ftMs > 631152000000 ? new Date(ftMs).toISOString().slice(0, 10) : '';
            const firstTradeDateIso =
              rawFirstTradeDateIso && rawFirstTradeDateIso <= activeRefIso
                ? rawFirstTradeDateIso
                : '';
            const { dateIso: nextEarningsDate } = pickUpcomingEarningsDate(q, activeRefIso);
            const companyName =
              (typeof q.longName === 'string' && q.longName.trim()) ||
              (typeof q.shortName === 'string' && q.shortName.trim()) ||
              '';

            if (firstTradeDateIso) {
              const ageDays = Math.round((refMs - Date.parse(`${firstTradeDateIso}T00:00:00Z`)) / 86400000);
              if (ageDays >= 0 && ageDays <= 365) ipoUnder1yCount++;
            }
            if (nextEarningsDate && nextEarningsDate >= activeRefIso) {
              const daysTo = Math.round((Date.parse(`${nextEarningsDate}T00:00:00Z`) - refMs) / 86400000);
              if (daysTo >= 0 && daysTo <= 90) upcoming3mCount++;
            }

            const prev = existingOverrides[sym];
            const prevOfficialFuture = Boolean(
              prev?.nextEarningsDate &&
                /^\d{4}-\d{2}-\d{2}$/.test(prev.nextEarningsDate) &&
                prev.nextEarningsDate >= activeRefIso &&
                (prev.resultDateStatus === 'OFFICIAL' || prev.isEarningsDateEstimate === false)
            );
            const syncNowIso = new Date().toISOString();

            if (firstTradeDateIso || nextEarningsDate || companyName) {
              updatedCount++;
              recordsToUpsert.push({
                symbol: sym,
                asOfDate: prev?.asOfDate || activeRefIso,
                source: prev?.source || 'Listing & Calendar Metadata (.NS)',
                sourceUrl: prev?.sourceUrl || '',
                financialPeriodEnd: prev?.financialPeriodEnd || '',
                sources: prev?.sources || [],
                providerSector: prev?.providerSector || '',
                companyName: companyName || prev?.companyName,
                firstTradeDateIso: firstTradeDateIso || (prev?.firstTradeDateIso && prev.firstTradeDateIso <= activeRefIso ? prev.firstTradeDateIso : undefined),
                nextEarningsDate: prevOfficialFuture
                  ? prev?.nextEarningsDate
                  : nextEarningsDate || prev?.nextEarningsDate,
                isEarningsDateEstimate: prevOfficialFuture
                  ? false
                  : nextEarningsDate
                    ? true
                    : prev?.isEarningsDateEstimate,
                resultDateStatus: prevOfficialFuture
                  ? 'OFFICIAL'
                  : nextEarningsDate
                    ? 'ESTIMATED'
                    : prev?.resultDateStatus,
                resultDateSource: prevOfficialFuture
                  ? prev?.resultDateSource
                  : nextEarningsDate
                    ? 'Yahoo Finance Calendar'
                    : prev?.resultDateSource,
                resultDateUpdatedUtc: prevOfficialFuture
                  ? prev?.resultDateUpdatedUtc
                  : nextEarningsDate
                    ? syncNowIso
                    : prev?.resultDateUpdatedUtc,
                revenueGrowthPct: prev?.revenueGrowthPct ?? null,
                profitGrowthPct: prev?.profitGrowthPct ?? null,
                roePct: prev?.roePct ?? null,
                rocePct: prev?.rocePct ?? null,
                debtToEquity: prev?.debtToEquity ?? null,
                interestCoverage: prev?.interestCoverage ?? null,
                operatingCashFlowInr: prev?.operatingCashFlowInr ?? null,
                freeCashFlowInr: prev?.freeCashFlowInr ?? null,
                trailingPE: prev?.trailingPE ?? null,
                priceToBook: prev?.priceToBook ?? null,
                marketCapInr: prev?.marketCapInr ?? null,
                enterpriseValueInr: prev?.enterpriseValueInr ?? null,
                dividendYieldPct: prev?.dividendYieldPct ?? null,
                promoterHoldingPct: prev?.promoterHoldingPct ?? null,
                epsPrev: prev?.epsPrev ?? null,
                epsCurr: prev?.epsCurr ?? null,
                epsPrevPeriod: prev?.epsPrevPeriod || '',
                epsCurrPeriod: prev?.epsCurrPeriod || '',
                epsTtmPrev: prev?.epsTtmPrev ?? null,
                epsTtmCurr: prev?.epsTtmCurr ?? null,
                fetchedAtUtc: prev?.fetchedAtUtc || syncNowIso,
              });
            }
          }
        }
      } catch {
        // continue to next batch
      }
      universeQuoteScanState.processed = Math.min(symbols.length, i + slice.length);
      if (i + CHUNK < symbols.length) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }

    if (recordsToUpsert.length > 0) {
      const dateCounts = new Map<string, number>();
      for (const rec of recordsToUpsert) {
        const d = rec.firstTradeDateIso;
        if (d) dateCounts.set(d, (dateCounts.get(d) ?? 0) + 1);
      }
      const clusteredDates = new Set<string>();
      for (const [d, count] of dateCounts.entries()) {
        if (count >= 25) clusteredDates.add(d);
      }
      if (clusteredDates.size > 0) {
        for (const rec of recordsToUpsert) {
          if (rec.firstTradeDateIso && clusteredDates.has(rec.firstTradeDateIso)) {
            rec.firstTradeDateIso = undefined;
          }
        }
      }
      await upsertAndSaveFundamentalOverrides(recordsToUpsert);
    }
    const syncTs = new Date().toISOString();
    await withFileLock(catalystsCachePath(), () => {
      const cache = loadCatalystCache(true);
      cache.lastUniverseQuoteSyncUtc = syncTs;
      atomicWriteJsonSync(catalystsCachePath(), cache, { pretty: true, preserveBackup: true });
    });
    universeQuoteScanState.lastSyncedUtc = syncTs;
    if (onFinished) onFinished();
  } finally {
    universeQuoteScanState.running = false;
  }

  return { total: symbols.length, updatedCount, upcoming3mCount, ipoUnder1yCount };
}

function classifyTextSentiment(text: string): 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' {
  return classifyNewsHeadline(text).sentiment;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

// Seven IST calendar dates including the report date. Recheck cached items on read.
export function inNewsWindow(pubMs: number, refIso: string): boolean {
  const start = Date.parse(refIso + 'T00:00:00+05:30');
  return pubMs >= start - 6 * 86400000 && pubMs < start + 86400000;
}

function newsForReport(items: StockNewsItem[], refIso: string): StockNewsItem[] {
  const now = Date.now();
  return items.filter(item => {
    const published = Date.parse(item.publishedAtUtc);
    return published <= now && inNewsWindow(published, refIso);
  });
}

export async function fetch7DayGoogleNews(
  symbol: string,
  companyName?: string
): Promise<StockNewsItem[]> {
  const symUpper = symbol.trim().toUpperCase();
  const cleanName = (companyName || '')
    .replace(/\b(Limited|Ltd\.?|Private|Pvt\.?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const query = cleanName
    ? `("${symUpper}" OR "${cleanName}") (NSE OR BSE OR stock OR share OR results OR order) when:7d`
    : `"${symUpper}" (NSE OR BSE OR stock OR share OR results OR order) when:7d`;

  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    query
  )}&hl=en-IN&gl=IN&ceid=IN:en`;

  const stopWords = new Set([
    'india',
    'limited',
    'ltd',
    'private',
    'pvt',
    'one',
    'group',
    'holdings',
    'holding',
    'financial',
    'services',
    'industries',
    'enterprises',
    'global',
    'solutions',
    'technologies',
    'corporation',
    'company',
  ]);
  const nameTokens = cleanName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !stopWords.has(w));
  const cleanNameLower = cleanName.toLowerCase();

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml,application/xml,text/xml' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`Google News RSS returned HTTP ${res.status}.`);
    }
    const xml = await res.text();
    if (!/<(?:rss|feed)\b/i.test(xml)) {
      throw new Error('Google News returned a non-RSS response.');
    }
    const items: StockNewsItem[] = [];
    const nowMs = Date.now();
    const todayIst = new Date(nowMs + 19800000).toISOString().slice(0, 10);

    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const block = m[1];
      const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
      const descRaw = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '';
      const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
      const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
      const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || 'Google News';

      const title = decodeHtmlEntities(titleRaw.replace(/^<!\[CDATA\[|\]\]>$/g, ''));
      const desc = decodeHtmlEntities(
        descRaw.replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/<[^>]+>/g, ' ')
      );
      const urlClean = linkRaw.trim();
      const source = decodeHtmlEntities(sourceRaw.replace(/^<!\[CDATA\[|\]\]>$/g, ''));
      const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
      if (!title || !urlClean || !Number.isFinite(pubMs)) continue;

      const haystack = `${title} ${desc}`.toLowerCase();
      const matchesSymbol = haystack.includes(symUpper.toLowerCase());
      const matchesFullName = cleanNameLower.length >= 4 && haystack.includes(cleanNameLower);
      const matchesToken =
        nameTokens.length > 0 && nameTokens.some((tok) => haystack.includes(tok));
      if (!matchesSymbol && !matchesFullName && !matchesToken) continue;

      const diffMs = nowMs - pubMs;
      if (diffMs < 0 || !inNewsWindow(pubMs, todayIst)) continue;
      const ageDays = Number((diffMs / 86400000).toFixed(1));

      const assessed = classifyNewsHeadline(title, { source, kind: 'NEWS' });
      items.push({
        title,
        url: urlClean,
        source,
        publishedAtUtc: new Date(pubMs).toISOString(),
        ageDays,
        sentiment: assessed.sentiment,
        classification: assessed.classification,
        verificationStatus: assessed.verificationStatus,
        negatedRiskCleared: assessed.negatedRiskCleared,
      });
    }

    const deduped = deduplicateNewsItems(
      items.map((item) => ({
        ...item,
        headline: item.title,
        dateIso: item.publishedAtUtc.slice(0, 10),
        publishedAt: item.publishedAtUtc,
        kind: 'NEWS' as const,
      })),
      { limit: items.length, maxDateGapDays: 2 }
    );
    return deduped.map(({ headline: _h, dateIso: _d, publishedAt: _p, kind: _k, ...rest }) => rest);
  } catch (err) {
    // Let Promise.allSettled distinguish a provider outage from a valid empty feed.
    throw err instanceof Error ? err : new Error('Google News RSS fetch failed.');
  }
}

export type BseScripLookupStatus = 'FOUND' | 'NOT_FOUND' | 'FAILED';
export interface BseScripLookupResult {
  scripCode: string;
  status: BseScripLookupStatus;
}

export async function resolveBseScripCode(
  symbol: string,
  fetchFn: typeof fetch = fetch
): Promise<BseScripLookupResult> {
  const sym = symbol.trim().toUpperCase();
  const scripMap = loadBseScripMap();
  if (scripMap[sym]) return { scripCode: scripMap[sym], status: 'FOUND' };

  try {
    const res = await fetchFn(
      `https://api.bseindia.com/BseIndiaAPI/api/PeerSmartSearch/w?Type=SS&text=${encodeURIComponent(sym)}`,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json,text/html,*/*',
          Referer: 'https://www.bseindia.com/',
          Origin: 'https://www.bseindia.com',
        },
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!res.ok) return { scripCode: '', status: 'FAILED' };
    const html = await res.text();
    for (const m of html.matchAll(/liclick\('(\d{6})','([^']+)'\)/g)) {
      const code = m[1];
      const idx = m.index ?? 0;
      const windowSlice = html.slice(idx, idx + 350).toUpperCase();
      if (
        windowSlice.includes(`>${sym}<`) ||
        windowSlice.includes(`${sym}&NBSP;`) ||
        windowSlice.includes(`<strong>${sym}</strong>`)
      ) {
        await withFileLock(bseScripMapPath(), () => {
          const latestMap = loadBseScripMap(true);
          if (latestMap[sym] !== code) {
            latestMap[sym] = code;
            atomicWriteJsonSync(bseScripMapPath(), latestMap, { pretty: true, preserveBackup: true });
          }
        });
        return { scripCode: code, status: 'FOUND' };
      }
    }
    // Never bind the first search result to a different symbol. A missing exact
    // match is safer than showing another company's BSE announcements.
    return { scripCode: '', status: 'NOT_FOUND' };
  } catch {
    return { scripCode: '', status: 'FAILED' };
  }
}

function formatYmdCompact(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

export type BseAnnouncementSourceStatus =
  | 'SUCCESS_WITH_ITEMS'
  | 'SUCCESS_EMPTY'
  | 'PARTIAL'
  | 'FAILED'
  | 'NOT_APPLICABLE';

export interface BseCorporateAnnouncementFetchResult {
  scripCode: string;
  items: CorporateAnnouncementItem[];
  boardResultDate: string;
  sourceStatus: BseAnnouncementSourceStatus;
}

export async function fetchBseCorporateAnnouncements(
  symbol: string,
  deps?: { fetchFn?: typeof fetch; scripCode?: string; now?: Date }
): Promise<BseCorporateAnnouncementFetchResult> {
  const sym = symbol.trim().toUpperCase();
  const suppliedScripCode = typeof deps?.scripCode === 'string' ? deps.scripCode.trim() : null;
  const lookup = suppliedScripCode !== null
    ? { scripCode: suppliedScripCode, status: suppliedScripCode ? 'FOUND' as const : 'NOT_FOUND' as const }
    : await resolveBseScripCode(sym, deps?.fetchFn ?? fetch);
  const scripCode = lookup.scripCode;
  if (!scripCode) {
    return {
      scripCode: '',
      items: [],
      boardResultDate: '',
      sourceStatus: lookup.status === 'FAILED' ? 'FAILED' : 'NOT_APPLICABLE',
    };
  }

  const toDt = deps?.now ?? new Date();
  const fromDt = new Date(toDt.getTime() - 45 * 24 * 60 * 60 * 1000);
  const url = `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=1&strCat=-1&strPrevDate=${formatYmdCompact(
    fromDt
  )}&strScrip=${encodeURIComponent(scripCode)}&strSearch=P&strToDate=${formatYmdCompact(
    toDt
  )}&strType=C&subcategory=-1`;

  try {
    const fetchFn = deps?.fetchFn ?? fetch;
    const requestOptions = (): RequestInit => ({
      headers: {
        'User-Agent': UA,
        Accept: 'application/json,text/plain,*/*',
        Referer: 'https://www.bseindia.com/',
        Origin: 'https://www.bseindia.com',
      },
      signal: AbortSignal.timeout(8000),
    });
    const fetchPage = async (pageNo: number) => {
      const pageUrl = new URL(url);
      pageUrl.searchParams.set('pageno', String(pageNo));
      let res = await fetchFn(pageUrl.toString(), { ...requestOptions(), redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        const safeRedirectUrl = resolveSafeBseRedirectUrl(location, pageUrl.toString());
        if (!safeRedirectUrl) return null;
        res = await fetchFn(safeRedirectUrl, { ...requestOptions(), redirect: 'error' });
      }
      if (!res.ok) return null;
      const parsed = await parseJsonResponseSafe<{
        Table?: Array<Record<string, unknown>>;
        Table1?: Array<Record<string, unknown>>;
      }>(res, 'BSE Corporate Announcements');
      return parsed.ok ? parsed.data : null;
    };
    const firstPage = await fetchPage(1);
    if (!firstPage) return { scripCode, items: [], boardResultDate: '', sourceStatus: 'FAILED' };
    const rows = Array.isArray(firstPage.Table) ? [...firstPage.Table] : [];
    const rowCount = Number((Array.isArray(firstPage.Table1) ? firstPage.Table1[0] : undefined)?.ROWCNT);
    const pageCount = Number.isFinite(rowCount) && rowCount > rows.length && rows.length > 0
      ? Math.min(50, Math.ceil(rowCount / rows.length))
      : 1;
    let laterPageFailed = false;
    for (let pageNo = 2; pageNo <= pageCount && rows.length < rowCount; pageNo += 1) {
      try {
        const page = await fetchPage(pageNo);
        if (!page) {
          laterPageFailed = true;
          break;
        }
        const pageRows = Array.isArray(page.Table) ? page.Table : [];
        if (pageRows.length === 0) {
          laterPageFailed = Number.isFinite(rowCount) && rows.length < rowCount;
          break;
        }
        rows.push(...pageRows);
      } catch {
        // Preserve all rows fetched so far if a later page is unavailable.
        laterPageFailed = true;
        break;
      }
    }

    const items: CorporateAnnouncementItem[] = [];
    let boardResultDate = '';

    for (const r of rows) {
      const subject = String(r.NEWSSUB || r.HEADLINE || '').replace(/\r?\n/g, ' ').trim();
      const details = String(r.HEADLINE || r.SUBCATNAME || r.CATEGORYNAME || '')
        .replace(/\r?\n/g, ' ')
        .trim();
      const dtRaw = normalizeAnnouncementIsoDate(r.DT_TM || r.NEWS_DT);
      const attach = String(r.ATTACHMENTNAME || '').trim();
      const attachmentUrl = buildSafeBseAttachmentUrl(attach, r.NSURL) ?? '';

      const combined = `${subject} ${details}`.toLowerCase();
      let category: CorporateAnnouncementItem['category'] = 'GENERAL';
      if (
        /\b(order|contract|letter of award|loa|work order|bagged|awarded|purchase order|supply agreement)\b/i.test(
          combined
        )
      ) {
        category = 'ORDER_WIN';
      } else if (/\b(board meeting|financial result|unaudited|audited|quarter ended)\b/i.test(combined)) {
        category = 'RESULTS_BOARD_MEETING';
        const todayIso = toIstDateIso(toDt);
        const ymdMatch = combined.match(/(\d{4})-(\d{2})-(\d{2})/);
        const dmyMatch = combined.match(/(\d{2})[/-](\d{2})[/-](\d{4})/);
        let candidateIso = '';
        if (ymdMatch) {
          candidateIso = `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
        } else if (dmyMatch) {
          candidateIso = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
        }
        if (candidateIso && candidateIso >= todayIso && !boardResultDate) {
          boardResultDate = candidateIso;
        }
      } else if (/\b(acquisition|joint venture|capex|expansion|qip|preferential|rights|allotment)\b/i.test(combined)) {
        category = 'EXPANSION_FUNDRAISE';
      } else if (/\b(dividend|bonus|split|buyback|agm|egm|record date)\b/i.test(combined)) {
        category = 'CORPORATE_ACTION';
      }

      if (subject) {
        const assessed = classifyNewsHeadline(`${subject}. ${details}`, {
          source: 'BSE Filing',
          kind: 'ANNOUNCEMENT',
          categoryHint: category,
        });
        items.push({
          date: dtRaw,
          symbol: sym,
          category,
          subject,
          details,
          attachmentUrl,
          sentiment: assessed.sentiment,
          classification: assessed.classification,
          verificationStatus: assessed.verificationStatus,
          negatedRiskCleared: assessed.negatedRiskCleared,
          isRiskAlert: assessed.isRiskAlert,
        });
      }
    }

    return {
      scripCode,
      items,
      boardResultDate,
      // The exchange page cap is 50. If ROWCNT still exceeds fetched rows,
      // the result is partial even when every requested page returned HTTP 200.
      sourceStatus: laterPageFailed || (Number.isFinite(rowCount) && rowCount > rows.length)
        ? 'PARTIAL'
        : items.length > 0 ? 'SUCCESS_WITH_ITEMS' : 'SUCCESS_EMPTY',
    };
  } catch {
    return { scripCode, items: [], boardResultDate: '', sourceStatus: 'FAILED' };
  }
}

export function computeResultPriorityTier(
  nextResultDate: string,
  refIso: string
): { tier: ResultPriorityTier; daysToResult: number | null } {
  if (!nextResultDate || !/^\d{4}-\d{2}-\d{2}$/.test(nextResultDate)) {
    return { tier: 'UNSCHEDULED', daysToResult: null };
  }
  const refMs = Date.parse(`${refIso}T00:00:00Z`);
  const resMs = Date.parse(`${nextResultDate}T00:00:00Z`);
  if (!Number.isFinite(refMs) || !Number.isFinite(resMs)) {
    return { tier: 'UNSCHEDULED', daysToResult: null };
  }
  const days = Math.round((resMs - refMs) / 86400000);
  if (days < 0) return { tier: 'UNSCHEDULED', daysToResult: days };
  if (days <= 30) return { tier: 'WITHIN_1M', daysToResult: days };
  if (days <= 60) return { tier: 'WITHIN_2M', daysToResult: days };
  if (days <= 90) return { tier: 'WITHIN_3M', daysToResult: days };
  return { tier: 'BEYOND_3M', daysToResult: days };
}

export interface ResultDateCandidateInput {
  officialNseBoardDate?: string;
  officialNseSource?: string;
  officialNseUpdatedUtc?: string;
  officialBseBoardDate?: string;
  officialBseSource?: string;
  officialBseUpdatedUtc?: string;
  cachedDate?: string;
  cachedIsEstimate?: boolean;
  cachedSource?: string;
  cachedStatus?: ResultDateStatus;
  cachedUpdatedUtc?: string;
  fundDate?: string;
  fundIsEstimate?: boolean;
  fundSource?: string;
  fundStatus?: ResultDateStatus;
  fundUpdatedUtc?: string;
  rowDate?: string;
  refIso: string;
}

export interface ReconciledResultDate {
  nextResultDate: string;
  daysToResult: number | null;
  resultPriority: ResultPriorityTier;
  resultDateStatus: ResultDateStatus;
  isResultEstimate: boolean;
  resultSource: string;
  resultDateUpdatedUtc: string;
}

function isFutureIsoDate(d: string | undefined, refIso: string): d is string {
  return Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= refIso);
}

function isOfficialSourceLabel(src: string | undefined): boolean {
  const s = (src || '').toLowerCase();
  if (!s || s.includes('yahoo')) return false;
  return (
    s.includes('nse') ||
    s.includes('bse') ||
    s.includes('board meeting') ||
    s.includes('forthcoming') ||
    s.includes('exchange')
  );
}

export function reconcileUpcomingResultDate(
  input: ResultDateCandidateInput
): ReconciledResultDate {
  const { refIso } = input;
  const officialCandidates: Array<{ date: string; source: string; updatedUtc: string; rank: number }> = [];

  if (isFutureIsoDate(input.officialNseBoardDate, refIso)) {
    officialCandidates.push({
      date: input.officialNseBoardDate,
      source: input.officialNseSource || 'NSE Board Meeting Filing',
      updatedUtc: input.officialNseUpdatedUtc || '',
      rank: 0,
    });
  }
  if (isFutureIsoDate(input.officialBseBoardDate, refIso)) {
    officialCandidates.push({
      date: input.officialBseBoardDate,
      source: input.officialBseSource || 'BSE Board Meeting Filing',
      updatedUtc: input.officialBseUpdatedUtc || '',
      rank: 1,
    });
  }
  if (
    isFutureIsoDate(input.fundDate, refIso) &&
    (input.fundStatus === 'OFFICIAL' ||
      (input.fundIsEstimate === false && isOfficialSourceLabel(input.fundSource)))
  ) {
    officialCandidates.push({
      date: input.fundDate,
      source: input.fundSource || 'BSE Forthcoming Results',
      updatedUtc: input.fundUpdatedUtc || '',
      rank: 2,
    });
  }
  if (
    isFutureIsoDate(input.cachedDate, refIso) &&
    (input.cachedStatus === 'OFFICIAL' ||
      (input.cachedIsEstimate === false && isOfficialSourceLabel(input.cachedSource)))
  ) {
    officialCandidates.push({
      date: input.cachedDate,
      source: input.cachedSource || 'BSE/NSE Official Filing',
      updatedUtc: input.cachedUpdatedUtc || '',
      rank: 3,
    });
  }

  if (officialCandidates.length > 0) {
    officialCandidates.sort((a, b) => a.rank - b.rank || a.date.localeCompare(b.date));
    const win = officialCandidates[0];
    const { tier, daysToResult } = computeResultPriorityTier(win.date, refIso);
    return {
      nextResultDate: win.date,
      daysToResult,
      resultPriority: tier,
      resultDateStatus: 'OFFICIAL',
      isResultEstimate: false,
      resultSource: win.source,
      resultDateUpdatedUtc: win.updatedUtc,
    };
  }

  const estimatedCandidates: Array<{ date: string; source: string; updatedUtc: string }> = [];
  if (isFutureIsoDate(input.cachedDate, refIso)) {
    estimatedCandidates.push({
      date: input.cachedDate,
      source:
        input.cachedSource && !isOfficialSourceLabel(input.cachedSource)
          ? input.cachedSource
          : 'Yahoo Finance Calendar',
      updatedUtc: input.cachedUpdatedUtc || '',
    });
  }
  if (isFutureIsoDate(input.fundDate, refIso)) {
    estimatedCandidates.push({
      date: input.fundDate,
      source:
        input.fundSource && !isOfficialSourceLabel(input.fundSource)
          ? input.fundSource
          : 'Yahoo Finance Calendar',
      updatedUtc: input.fundUpdatedUtc || '',
    });
  }
  if (isFutureIsoDate(input.rowDate, refIso)) {
    estimatedCandidates.push({
      date: input.rowDate,
      source: 'Yahoo Finance Calendar',
      updatedUtc: input.fundUpdatedUtc || input.cachedUpdatedUtc || '',
    });
  }

  if (estimatedCandidates.length > 0) {
    estimatedCandidates.sort((a, b) => a.date.localeCompare(b.date));
    const est = estimatedCandidates[0];
    const { tier, daysToResult } = computeResultPriorityTier(est.date, refIso);
    return {
      nextResultDate: est.date,
      daysToResult,
      resultPriority: tier,
      resultDateStatus: 'ESTIMATED',
      isResultEstimate: true,
      resultSource: est.source || 'Yahoo Finance Calendar',
      resultDateUpdatedUtc: est.updatedUtc,
    };
  }

  return {
    nextResultDate: '',
    daysToResult: null,
    resultPriority: 'UNSCHEDULED',
    resultDateStatus: 'UNAVAILABLE',
    isResultEstimate: true,
    resultSource: 'UNAVAILABLE',
    resultDateUpdatedUtc: '',
  };
}

function extractIsoDateFromAnnouncementText(text: string, refIso: string): string {
  const ymdMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (ymdMatch) {
    const iso = `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
    if (iso >= refIso) return iso;
  }
  const dmyMatch = text.match(/\b(\d{2})[/-](\d{2})[/-](\d{4})\b/);
  if (dmyMatch) {
    const iso = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
    if (iso >= refIso) return iso;
  }
  const monthMap: Record<string, string> = {
    JAN: '01', JANUARY: '01', FEB: '02', FEBRUARY: '02', MAR: '03', MARCH: '03',
    APR: '04', APRIL: '04', MAY: '05', JUN: '06', JUNE: '06',
    JUL: '07', JULY: '07', AUG: '08', AUGUST: '08', SEP: '09', SEPTEMBER: '09',
    OCT: '10', OCTOBER: '10', NOV: '11', NOVEMBER: '11', DEC: '12', DECEMBER: '12',
  };
  const namedMatch = text.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan|January|Feb|February|Mar|March|Apr|April|May|Jun|June|Jul|July|Aug|August|Sep|September|Oct|October|Nov|November|Dec|December)[,\s]+(\d{4})\b/i
  );
  if (namedMatch) {
    const mm = monthMap[namedMatch[2].toUpperCase()];
    if (mm) {
      const iso = `${namedMatch[3]}-${mm}-${namedMatch[1].padStart(2, '0')}`;
      if (iso >= refIso) return iso;
    }
  }
  return '';
}

export async function fetchNseBoardMeetingDate(
  symbol: string,
  refIso: string
): Promise<{ boardResultDate: string; items: CorporateAnnouncementItem[] }> {
  const sym = symbol.trim().toUpperCase();
  try {
    const nse = getNseAnnouncementsClient();
    const toDate = new Date();
    const fromDate = new Date(toDate.getTime() - 35 * 86_400_000);
    const raw = await Promise.race([
      nse.announcements({
        index: 'equities',
        symbol: sym,
        from_date: fromDate,
        to_date: toDate,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5500)),
    ]);
    if (raw === null) {
      throw new Error('NSE announcement request timed out.');
    }
    if (!Array.isArray(raw)) {
      throw new Error('NSE returned an invalid announcement payload.');
    }
    const rows = raw;
    const items: CorporateAnnouncementItem[] = [];
    let boardResultDate = '';
    for (const r of rows.slice(0, 15) as Array<Record<string, unknown>>) {
      const subject = String(r.desc ?? '').replace(/\r?\n/g, ' ').trim();
      const details = String(r.attchmntText ?? '').replace(/\r?\n/g, ' ').trim();
      const dtRaw = normalizeAnnouncementIsoDate(r.an_dt ?? r.sort_date);
      const attachmentUrl = String(r.attchmntFile ?? '').trim();
      const combined = `${subject} ${details}`;
      const lower = combined.toLowerCase();
      let category: CorporateAnnouncementItem['category'] = 'GENERAL';
      if (/\b(order|contract|letter of award|loa|work order|bagged|awarded|purchase order|supply agreement)\b/i.test(lower)) {
        category = 'ORDER_WIN';
      } else if (/\b(board meeting|financial result|unaudited|audited|quarter ended)\b/i.test(lower)) {
        category = 'RESULTS_BOARD_MEETING';
        if (!boardResultDate) {
          boardResultDate = extractIsoDateFromAnnouncementText(combined, refIso);
        }
      } else if (/\b(acquisition|joint venture|capex|expansion|qip|preferential|rights|allotment)\b/i.test(lower)) {
        category = 'EXPANSION_FUNDRAISE';
      } else if (/\b(dividend|bonus|split|buyback|agm|egm|record date)\b/i.test(lower)) {
        category = 'CORPORATE_ACTION';
      }
      if (subject) {
        const assessed = classifyNewsHeadline(`${subject}. ${details}`, {
          source: 'NSE Filing',
          kind: 'ANNOUNCEMENT',
          categoryHint: category,
        });
        items.push({
          date: dtRaw,
          symbol: sym,
          category,
          subject,
          details,
          attachmentUrl,
          sentiment: assessed.sentiment,
          classification: assessed.classification,
          verificationStatus: assessed.verificationStatus,
          negatedRiskCleared: assessed.negatedRiskCleared,
          isRiskAlert: assessed.isRiskAlert,
        });
      }
    }
    return { boardResultDate, items };
  } catch (err) {
    // Preserve provider failure as a rejected promise so cache coverage is not marked complete.
    throw err instanceof Error ? err : new Error('NSE announcement fetch failed.');
  }
}

export function evaluate4QuarterBusinessTrend(
  fund: FundamentalProfile | undefined
): PreResultBusinessTrend {
  const rawList = Array.isArray(fund?.quarterlyHistory) ? fund.quarterlyHistory : [];
  const byPeriod = new Map<string, QuarterlyFinancialPoint>();
  for (const q of rawList) {
    if (!q || !/^\d{4}-\d{2}-\d{2}$/.test(q.period)) continue;
    if (q.salesCr === null && q.netProfitCr === null && q.eps === null && q.operatingProfitCr === null) {
      continue;
    }
    byPeriod.set(q.period, q);
  }
  const quarters = Array.from(byPeriod.values()).sort((a, b) => a.period.localeCompare(b.period));
  const quartersAvailable = quarters.length;

  const computeGrowth = (curr: number | null, prev: number | null): number | null => {
    if (curr === null || prev === null || prev <= 0) return null;
    return Number((((curr - prev) / prev) * 100).toFixed(2));
  };

  const deriveOpm = (q: QuarterlyFinancialPoint | undefined): number | null => {
    if (!q) return null;
    if (q.opmPct !== null && Number.isFinite(q.opmPct)) return Number(q.opmPct.toFixed(2));
    if (q.operatingProfitCr !== null && q.salesCr !== null && q.salesCr > 0) {
      return Number(((q.operatingProfitCr / q.salesCr) * 100).toFixed(2));
    }
    return null;
  };

  const findYoYMatch = (q: QuarterlyFinancialPoint): QuarterlyFinancialPoint | undefined => {
    const qMs = Date.parse(`${q.period}T00:00:00Z`);
    if (!Number.isFinite(qMs)) return undefined;
    return quarters.find((cand) => {
      if (cand.period === q.period) return false;
      const diffDays = (qMs - Date.parse(`${cand.period}T00:00:00Z`)) / 86400000;
      return diffDays >= 340 && diffDays <= 390;
    });
  };

  const qCurr = quarters[quarters.length - 1];
  const qPrev1 = quarters.length >= 2 ? quarters[quarters.length - 2] : undefined;
  const qCurrYoY = qCurr ? findYoYMatch(qCurr) : undefined;
  const qPrev1YoY = qPrev1 ? findYoYMatch(qPrev1) : undefined;

  const yoySalesGrowthLatestPct = qCurr && qCurrYoY ? computeGrowth(qCurr.salesCr, qCurrYoY.salesCr) : null;
  const yoySalesGrowthPriorPct = qPrev1 && qPrev1YoY ? computeGrowth(qPrev1.salesCr, qPrev1YoY.salesCr) : null;
  const yoyProfitGrowthLatestPct =
    qCurr && qCurrYoY ? computeGrowth(qCurr.netProfitCr, qCurrYoY.netProfitCr) : null;
  const yoyProfitGrowthPriorPct =
    qPrev1 && qPrev1YoY ? computeGrowth(qPrev1.netProfitCr, qPrev1YoY.netProfitCr) : null;

  const qoqEpsChangePct =
    qCurr && qPrev1 && qCurr.eps !== null && qPrev1.eps !== null && qPrev1.eps > 0
      ? Number((((qCurr.eps - qPrev1.eps) / qPrev1.eps) * 100).toFixed(2))
      : null;

  const latestOpmPct = deriveOpm(qCurr);
  const priorYearOpmPct = deriveOpm(qCurrYoY);
  const opmDeltaBps =
    latestOpmPct !== null && priorYearOpmPct !== null
      ? Math.round((latestOpmPct - priorYearOpmPct) * 100)
      : qCurr && qPrev1 && deriveOpm(qPrev1) !== null && latestOpmPct !== null && !qCurrYoY
        ? Math.round((latestOpmPct - deriveOpm(qPrev1)!) * 100)
        : null;

  const recent4 = quarters.slice(-4);
  const positiveNetProfitQuarters = recent4.filter((q) => q.netProfitCr !== null && q.netProfitCr > 0).length;
  let positiveYoYQuartersCount = 0;
  for (const q of recent4) {
    const match = findYoYMatch(q);
    if (
      match &&
      q.netProfitCr !== null &&
      match.netProfitCr !== null &&
      q.netProfitCr > match.netProfitCr &&
      q.netProfitCr > 0
    ) {
      positiveYoYQuartersCount++;
    }
  }

  const marginExpanding = opmDeltaBps !== null && opmDeltaBps >= 50;
  const revenueProfitAligned = Boolean(
    yoySalesGrowthLatestPct !== null &&
      yoyProfitGrowthLatestPct !== null &&
      yoySalesGrowthLatestPct > 0 &&
      yoyProfitGrowthLatestPct > 0 &&
      (opmDeltaBps === null || opmDeltaBps > -200)
  );

  if (quartersAvailable < 4 || !qCurr) {
    return {
      classification: 'INSUFFICIENT_QUARTERS',
      quartersAvailable,
      yoySalesGrowthLatestPct,
      yoySalesGrowthPriorPct,
      yoyProfitGrowthLatestPct,
      yoyProfitGrowthPriorPct,
      qoqEpsChangePct,
      latestOpmPct,
      priorYearOpmPct,
      opmDeltaBps,
      positiveNetProfitQuarters,
      positiveYoYQuartersCount,
      marginExpanding,
      revenueProfitAligned,
      consensusEstimatesStatus: 'UNAVAILABLE',
      summary:
        quartersAvailable === 0
          ? 'No quarterly financial history cached yet — 4-quarter trend unavailable.'
          : `Only ${quartersAvailable} quarter(s) cached (<4 required for full 4Q business trend verification).`,
    };
  }

  const turnedProfitableYoY = Boolean(
    qCurrYoY &&
      qCurrYoY.netProfitCr !== null &&
      qCurrYoY.netProfitCr <= 0 &&
      qCurr.netProfitCr !== null &&
      qCurr.netProfitCr > 0
  );
  const turnedProfitableSequential = Boolean(
    recent4.some((q) => q.netProfitCr !== null && q.netProfitCr <= 0) &&
      qCurr.netProfitCr !== null &&
      qCurr.netProfitCr > 0 &&
      (qPrev1?.netProfitCr === null || (qPrev1?.netProfitCr ?? 0) <= qCurr.netProfitCr)
  );

  // Sequential trend check if prior-year quarters are not present (e.g., exactly 4 quarters stored)
  let seqProfitUpCount = 0;
  let seqProfitDownCount = 0;
  let seqSalesUpCount = 0;
  for (let i = 1; i < recent4.length; i++) {
    const pPrev = recent4[i - 1].netProfitCr;
    const pNow = recent4[i].netProfitCr;
    if (pPrev !== null && pNow !== null) {
      if (pNow > pPrev) seqProfitUpCount++;
      else if (pNow < pPrev) seqProfitDownCount++;
    }
    const sPrev = recent4[i - 1].salesCr;
    const sNow = recent4[i].salesCr;
    if (sPrev !== null && sNow !== null && sNow > sPrev) {
      seqSalesUpCount++;
    }
  }

  let classification: FourQuarterTrendClassification;
  let summary = '';

  if (turnedProfitableYoY || (turnedProfitableSequential && positiveNetProfitQuarters <= 3 && yoyProfitGrowthLatestPct === null)) {
    classification = 'TURNAROUND';
    summary = `Turnaround: swung to net profit ₹${qCurr.netProfitCr?.toFixed(1) ?? '—'} Cr in ${qCurr.label || qCurr.period}${marginExpanding && opmDeltaBps !== null ? ` (OPM +${opmDeltaBps} bps)` : ''}.`;
  } else if (
    (qCurr.netProfitCr !== null && qCurr.netProfitCr < 0) ||
    (yoyProfitGrowthLatestPct !== null && yoyProfitGrowthLatestPct < 0) ||
    (yoyProfitGrowthLatestPct === null && seqProfitDownCount >= 2 && (qCurr.netProfitCr ?? 0) < (recent4[0]?.netProfitCr ?? 0))
  ) {
    classification = 'WEAK_DECLINING';
    summary =
      qCurr.netProfitCr !== null && qCurr.netProfitCr < 0
        ? `Weak/Declining: latest quarter loss ₹${qCurr.netProfitCr.toFixed(1)} Cr (${qCurr.label || qCurr.period}).`
        : yoyProfitGrowthLatestPct !== null
          ? `Weak/Declining: latest YoY Net Profit ${yoyProfitGrowthLatestPct.toFixed(1)}%${yoySalesGrowthLatestPct !== null ? `, Sales ${yoySalesGrowthLatestPct >= 0 ? '+' : ''}${yoySalesGrowthLatestPct.toFixed(1)}%` : ''}.`
          : `Weak/Declining: ${seqProfitDownCount} of last 3 sequential quarters contracted.`;
  } else if (
    (qCurr.netProfitCr ?? 0) > 0 &&
    ((yoyProfitGrowthLatestPct !== null &&
      yoyProfitGrowthPriorPct !== null &&
      yoyProfitGrowthLatestPct > 0 &&
      yoyProfitGrowthLatestPct > yoyProfitGrowthPriorPct &&
      (yoySalesGrowthLatestPct === null || yoySalesGrowthLatestPct > 0)) ||
      (yoyProfitGrowthLatestPct !== null &&
        yoyProfitGrowthLatestPct >= 20 &&
        (yoySalesGrowthLatestPct ?? 0) >= 10 &&
        marginExpanding) ||
      (yoyProfitGrowthLatestPct === null && seqProfitUpCount === recent4.length - 1 && seqSalesUpCount >= 2))
  ) {
    classification = 'STRONG_ACCELERATING';
    summary =
      yoyProfitGrowthLatestPct !== null
        ? `Strong & Accelerating: YoY Profit +${yoyProfitGrowthLatestPct.toFixed(1)}%${yoyProfitGrowthPriorPct !== null ? ` vs +${yoyProfitGrowthPriorPct.toFixed(1)}% prior Q` : ''}${opmDeltaBps !== null ? `, OPM ${opmDeltaBps >= 0 ? '+' : ''}${opmDeltaBps} bps` : ''}.`
        : `Strong & Accelerating: ${recent4.length} consecutive quarters of sales & profit expansion.`;
  } else if (
    (yoyProfitGrowthLatestPct !== null &&
      yoyProfitGrowthPriorPct !== null &&
      yoyProfitGrowthLatestPct >= 0 &&
      yoyProfitGrowthLatestPct < yoyProfitGrowthPriorPct - 5) ||
    (opmDeltaBps !== null && opmDeltaBps <= -150 && (yoyProfitGrowthLatestPct ?? 0) < 15)
  ) {
    classification = 'DECELERATING';
    summary = `Decelerating momentum: profit growth moderated${yoyProfitGrowthLatestPct !== null && yoyProfitGrowthPriorPct !== null ? ` (+${yoyProfitGrowthLatestPct.toFixed(1)}% vs +${yoyProfitGrowthPriorPct.toFixed(1)}% prior Q)` : ''}${opmDeltaBps !== null && opmDeltaBps < 0 ? `, OPM ${opmDeltaBps} bps` : ''}.`;
  } else if (
    positiveNetProfitQuarters >= 3 &&
    ((yoyProfitGrowthLatestPct !== null && yoyProfitGrowthLatestPct >= 0) ||
      (yoySalesGrowthLatestPct !== null && yoySalesGrowthLatestPct > 0) ||
      seqProfitUpCount >= 2 ||
      (fund?.profitGrowthPct !== null && (fund?.profitGrowthPct ?? 0) > 0))
  ) {
    classification = 'STEADY_GROWTH';
    summary = `Steady Growth: ${positiveNetProfitQuarters}/4 profitable quarters${yoyProfitGrowthLatestPct !== null ? `, YoY Profit +${yoyProfitGrowthLatestPct.toFixed(1)}%` : ''}${opmDeltaBps !== null ? `, OPM ${opmDeltaBps >= 0 ? '+' : ''}${opmDeltaBps} bps` : ''}.`;
  } else {
    classification = 'DECELERATING';
    summary = `Mixed/Modest 4Q progression (${positiveNetProfitQuarters}/4 profitable quarters).`;
  }

  return {
    classification,
    quartersAvailable,
    yoySalesGrowthLatestPct,
    yoySalesGrowthPriorPct,
    yoyProfitGrowthLatestPct,
    yoyProfitGrowthPriorPct,
    qoqEpsChangePct,
    latestOpmPct,
    priorYearOpmPct,
    opmDeltaBps,
    positiveNetProfitQuarters,
    positiveYoYQuartersCount,
    marginExpanding,
    revenueProfitAligned,
    consensusEstimatesStatus: 'UNAVAILABLE',
    summary,
  };
}

export function evaluate3MonthResultPolarity(fund: FundamentalProfile | undefined): {
  polarity: 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN';
  reason: string;
} {
  if (!fund) {
    return { polarity: 'UNKNOWN', reason: '3M earnings/profit data not cached yet' };
  }
  const pg = fund.profitGrowthPct;
  const rg = fund.revenueGrowthPct;
  const epsP = fund.epsPrev;
  const epsC = fund.epsCurr;

  if (pg !== null) {
    if (pg < 0) {
      return {
        polarity: 'NEGATIVE',
        reason: `Negative 3M/YoY Profit Growth (${pg.toFixed(1)}%)`,
      };
    }
    if (epsC !== null && epsC < 0) {
      return {
        polarity: 'NEGATIVE',
        reason: `Negative latest quarterly EPS (₹${epsC.toFixed(2)})`,
      };
    }
    return {
      polarity: 'POSITIVE',
      reason: `Positive Profit Growth (+${pg.toFixed(1)}%${rg !== null ? `, Rev ${rg >= 0 ? '+' : ''}${rg.toFixed(1)}%` : ''})`,
    };
  }

  if (fund.quarterlyHistory && fund.quarterlyHistory.length >= 4) {
    const trend = evaluate4QuarterBusinessTrend(fund);
    if (trend.classification === 'TURNAROUND') {
      return { polarity: 'POSITIVE', reason: trend.summary };
    }
    if (trend.classification === 'WEAK_DECLINING') {
      return { polarity: 'NEGATIVE', reason: trend.summary };
    }
  }

  if (epsC !== null && epsP !== null) {
    if (epsC < 0 || (epsP > 0 && epsC < epsP * 0.9)) {
      return {
        polarity: 'NEGATIVE',
        reason: `Quarterly EPS fell from ₹${epsP.toFixed(2)} to ₹${epsC.toFixed(2)}`,
      };
    }
    if (epsC >= epsP) {
      return {
        polarity: 'POSITIVE',
        reason: `Positive Quarterly EPS momentum (₹${epsP.toFixed(2)} -> ₹${epsC.toFixed(2)})`,
      };
    }
  }

  if (epsC !== null) {
    if (epsC < 0) {
      return { polarity: 'NEGATIVE', reason: `Negative latest EPS (₹${epsC.toFixed(2)})` };
    }
    if (epsC > 0 && rg !== null && rg >= 0) {
      return { polarity: 'POSITIVE', reason: `Positive EPS (₹${epsC.toFixed(2)}) & Rev +${rg.toFixed(1)}%` };
    }
  }

  if (rg !== null) {
    return rg >= 0
      ? { polarity: 'POSITIVE', reason: `Positive Revenue Growth (+${rg.toFixed(1)}%)` }
      : { polarity: 'NEGATIVE', reason: `Negative Revenue Growth (${rg.toFixed(1)}%)` };
  }

  return { polarity: 'UNKNOWN', reason: '3M profit/EPS metrics missing — collect fundamentals' };
}

export function evaluateRejectionGate(params: {
  priority: ResultPriorityTier;
  polarity: 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN';
  polarityReason: string;
  bulkBlock30D: BulkBlock30DSummary;
}): {
  verdict: RejectionGateVerdict;
  reasons: string[];
  observationEligible: boolean;
} {
  const reasons: string[] = [];
  const in3MWindow =
    params.priority === 'WITHIN_1M' ||
    params.priority === 'WITHIN_2M' ||
    params.priority === 'WITHIN_3M';

  if (params.polarity === 'NEGATIVE') {
    reasons.push(params.polarityReason);
  }
  if (params.bulkBlock30D.sentiment === 'NEGATIVE') {
    reasons.push(
      `Net negative 30D bulk/block deals (₹${params.bulkBlock30D.netValueCr.toFixed(2)} Cr)`
    );
  }
  if (!in3MWindow) {
    reasons.push('Next result not within upcoming 3 months (0–90d)');
  }

  if (params.polarity === 'NEGATIVE') {
    return { verdict: 'REJECT_NEGATIVE_RESULT', reasons, observationEligible: false };
  }
  if (params.bulkBlock30D.sentiment === 'NEGATIVE') {
    return { verdict: 'REJECT_NEGATIVE_DEALS', reasons, observationEligible: false };
  }
  if (!in3MWindow) {
    return { verdict: 'REJECT_NO_3M_RESULT', reasons, observationEligible: false };
  }
  if (params.polarity === 'UNKNOWN') {
    return {
      verdict: 'PENDING_VERIFICATION',
      reasons: ['Result within 3M — verify/collect latest profit & EPS to pass gate'],
      observationEligible: false,
    };
  }

  return {
    verdict: 'PASS_OBSERVATION',
    reasons: [params.polarityReason],
    observationEligible: true,
  };
}

export function evaluatePreResultSwingOpportunity(params: {
  row: ScreenerRow;
  fund?: FundamentalProfile;
  history: DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  news7D: StockNewsItem[];
  announcements: CorporateAnnouncementItem[];
  bulkBlock30D: BulkBlock30DSummary;
  reconciledDate: ReconciledResultDate;
  polarity: 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN';
}): {
  businessTrend: PreResultBusinessTrend;
  priceAction: PreResultPriceActionSummary;
  tradePlan: PreResultTradePlan;
  setupBucket: PreResultSetupBucket;
  opportunityScore: number;
  dataConfidenceScore: number;
  dataConfidenceLabel: 'HIGH' | 'MODERATE' | 'LOW';
  opportunityBreakdown: PreResultOpportunityScoreBreakdown;
  sectorRsPct: number | null;
} {
  const { row, fund, history, sector1mReturnMap, news7D, announcements, bulkBlock30D, reconciledDate, polarity } = params;
  const businessTrend = evaluate4QuarterBusinessTrend(fund);

  const validHist = history.filter(
    (h) => h && typeof h.close === 'number' && h.close > 0 && typeof h.high === 'number' && typeof h.low === 'number'
  );
  const latestClose = row.closePrice > 0 ? row.closePrice : validHist[validHist.length - 1]?.close ?? 0;

  let runup10dPct: number | null = null;
  if (validHist.length >= 11 && latestClose > 0) {
    const base10 = validHist[validHist.length - 11].close;
    if (base10 && base10 > 0) {
      runup10dPct = Number((((latestClose - base10) / base10) * 100).toFixed(2));
    }
  }
  let runup20dPct: number | null = null;
  if (validHist.length >= 21 && latestClose > 0) {
    const base20 = validHist[validHist.length - 21].close;
    if (base20 && base20 > 0) {
      runup20dPct = Number((((latestClose - base20) / base20) * 100).toFixed(2));
    }
  }

  let rangeContractionRatio: number | null = null;
  if (validHist.length >= 20) {
    const avgRangePct = (slice: DailyBhavRow[]): number | null => {
      const vals = slice
        .map((b) => (b.close && b.close > 0 && b.high !== null && b.low !== null ? (b.high - b.low) / b.close : null))
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (vals.length === 0) return null;
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    };
    const r5 = avgRangePct(validHist.slice(-5));
    const r20 = avgRangePct(validHist.slice(-20));
    if (r5 !== null && r20 !== null && r20 > 0) {
      rangeContractionRatio = Number((r5 / r20).toFixed(2));
    }
  }

  const accDist = validHist.length >= 10 ? evaluateAccumulationDistribution(validHist) : null;
  const priceStruct = validHist.length >= 50 ? evaluatePriceStructure(validHist) : null;
  const volProfile = validHist.length >= 20 ? evaluateVolumeProfile(validHist, 20) : null;

  const isConsolidatingTightly = Boolean(
    rangeContractionRatio !== null &&
      rangeContractionRatio <= 0.8 &&
      (runup10dPct === null || Math.abs(runup10dPct) <= 10)
  );
  const supportAbsorptionDetected = Boolean(
    (accDist &&
      accDist.supportAbsorptionScore.value >= 65 &&
      accDist.accumulationScore.value >= accDist.distributionScore.value) ||
      ((row.deliveryCategory === 'A_AND_B' || (row.delivQtyRatio ?? 0) >= 1.2) &&
        (row.clv ?? 0) >= 0.55 &&
        row.aboveEma21 === true)
  );
  const higherLowStructure = Boolean(
    accDist?.higherLowStructure.value || priceStruct?.higherHighHigherLow.value
  );
  const nearEma21Pullback = Boolean(
    row.ema21 && row.ema21 > 0 && latestClose >= row.ema21 * 0.96 && latestClose <= row.ema21 * 1.06
  );

  const overextensionReasons: string[] = [];
  if (row.isOverextended) {
    overextensionReasons.push(
      row.accumulationStage?.overextensionReason || 'Screener overextension guard triggered'
    );
  }
  if (runup10dPct !== null && runup10dPct >= 15) {
    overextensionReasons.push(`Sharp 10D pre-result run-up (+${runup10dPct.toFixed(1)}% >= 15%)`);
  }
  if (runup20dPct !== null && runup20dPct >= 25) {
    overextensionReasons.push(`Extended 20D pre-result rally (+${runup20dPct.toFixed(1)}% >= 25%)`);
  }
  if (row.rsi14 !== null && row.rsi14 >= 75) {
    overextensionReasons.push(`Overbought RSI14 (${row.rsi14.toFixed(1)} >= 75)`);
  }
  if (row.ema21 && row.ema21 > 0 && ((latestClose - row.ema21) / row.ema21) * 100 >= 12) {
    const extPct = ((latestClose - row.ema21) / row.ema21) * 100;
    overextensionReasons.push(`Price stretched +${extPct.toFixed(1)}% above EMA21`);
  }
  const isOverextended = overextensionReasons.length > 0;

  const niftyRsPct = row.relativeStrengthNifty ?? null;
  const niftyRsStatus =
    row.niftyRsStatus ??
    (niftyRsPct === null
      ? 'NOT AVAILABLE'
      : niftyRsPct >= 1
        ? 'OUTPERFORMING'
        : niftyRsPct <= -1
          ? 'UNDERPERFORMING'
          : 'NEUTRAL');

  let sectorRsPct: number | null = null;
  const secKey = (row.providerSector || '').trim().toUpperCase();
  if (secKey && sector1mReturnMap && sector1mReturnMap.has(secKey) && runup20dPct !== null) {
    sectorRsPct = Number((runup20dPct - sector1mReturnMap.get(secKey)!).toFixed(2));
  }
  const sectorRsStatus: PreResultPriceActionSummary['sectorRsStatus'] =
    sectorRsPct === null
      ? 'NOT AVAILABLE'
      : sectorRsPct >= 1
        ? 'OUTPERFORMING'
        : sectorRsPct <= -1
          ? 'UNDERPERFORMING'
          : 'NEUTRAL';

  const accumulationStageLabel =
    row.accumulationStage?.category ||
    (accDist
      ? accDist.dominantFootprint.value === 'ACCUMULATION'
        ? 'ACCUMULATION'
        : accDist.dominantFootprint.value === 'DISTRIBUTION'
          ? 'DISTRIBUTION'
          : 'NEUTRAL'
      : 'WAIT / INSUFFICIENT DATA');
  const accumulationScore15 = accDist ? Math.round((accDist.accumulationScore.value / 100) * 15) : null;

  const paNotes: string[] = [];
  if (row.aboveEma21) paNotes.push('Above EMA21');
  else if (row.aboveEma21 === false) paNotes.push('Below EMA21');
  if (isConsolidatingTightly) paNotes.push('Tight range contraction');
  if (supportAbsorptionDetected) paNotes.push('Delivery support absorption');
  if (higherLowStructure) paNotes.push('Higher-low structure');
  if (isOverextended) paNotes.push('OVEREXTENDED');

  const priceAction: PreResultPriceActionSummary = {
    runup10dPct,
    runup20dPct,
    rangeContractionRatio,
    isConsolidatingTightly,
    supportAbsorptionDetected,
    higherLowStructure,
    nearEma21Pullback,
    isOverextended,
    overextensionReasons,
    niftyRsPct,
    niftyRsStatus,
    sectorRsPct,
    sectorRsStatus,
    accumulationStageLabel,
    accumulationScore15,
    summary: paNotes.length > 0 ? paNotes.join(' · ') : 'Insufficient OHLCV history for price structure',
  };

  // Event-gap risk & <=5d default new-entry restriction
  const days = reconciledDate.daysToResult;
  let eventRiskLevel: PreResultTradePlan['eventRiskLevel'] = 'UNSCHEDULED';
  let newEntryRestricted = false;
  let eventGapWarning: string | null = null;
  if (days !== null && days >= 0) {
    if (days <= 5) {
      eventRiskLevel = 'HIGH_IMMINENT';
      newEntryRestricted = true;
      eventGapWarning = `HIGH EVENT-GAP RISK: Result due in ${days} calendar day(s) (${reconciledDate.nextResultDate}). Default new-entry restriction active — do not chase pre-result overnight gap risk.`;
    } else if (days <= 15) {
      eventRiskLevel = 'MODERATE';
      eventGapWarning = `Results due in ${days} days — enforce strict 0.5%–1.0% capital risk cap and avoid chasing.`;
    } else {
      eventRiskLevel = 'LOW';
    }
  }

  // Trade Plan (Entry, SL, T1, T2, R:R)
  const atr = row.atr14 && row.atr14 > 0 ? row.atr14 : null;
  const recent10Lows = validHist
    .slice(-10)
    .map((h) => h.low)
    .filter((v): v is number => v !== null && v > 0);
  const swingLow10 = recent10Lows.length > 0 ? Math.min(...recent10Lows) : null;

  let entryZoneLow: number | null = null;
  let entryZoneHigh: number | null = null;
  let stopLoss: number | null = null;
  let stopDistancePct: number | null = null;
  let target1: number | null = null;
  let target2: number | null = null;
  let rewardRiskRatio: number | null = null;
  let rrValid = false;
  let calculationBasis = 'Insufficient price/ATR/swing-low data for trade plan';

  if (latestClose > 0 && (atr !== null || swingLow10 !== null || (row.suggestedStopLoss !== null && row.suggestedStopLoss > 0 && row.suggestedStopLoss < latestClose))) {
    entryZoneLow =
      row.ema21 && row.ema21 > 0 && row.ema21 <= latestClose && latestClose <= row.ema21 * 1.05
        ? Number(Math.max(row.ema21 * 0.995, latestClose * 0.985).toFixed(2))
        : Number((latestClose * 0.99).toFixed(2));
    entryZoneHigh = Number((latestClose * 1.005).toFixed(2));
    const entryMid = Number(((entryZoneLow + entryZoneHigh) / 2).toFixed(2));

    const atrStop = atr !== null ? latestClose - 1.5 * atr : null;
    const swingStop = swingLow10 !== null ? swingLow10 * 0.99 : null;
    const fallbackStop =
      row.suggestedStopLoss !== null && row.suggestedStopLoss > 0 && row.suggestedStopLoss < entryMid
        ? row.suggestedStopLoss
        : null;

    const validCandidates = [atrStop, swingStop, fallbackStop].filter(
      (s): s is number => s !== null && Number.isFinite(s) && s > 0 && s < entryMid * 0.99
    );
    const chosenStop =
      validCandidates.length > 0
        ? Math.max(...validCandidates)
        : atrStop && atrStop > 0 && atrStop < entryMid
          ? atrStop
          : fallbackStop;

    if (chosenStop !== null && chosenStop > 0 && chosenStop < entryMid) {
      stopLoss = Number(chosenStop.toFixed(2));
      const riskPerShare = entryMid - stopLoss;
      stopDistancePct = Number(((riskPerShare / entryMid) * 100).toFixed(2));

      // Check practical swing target ceiling vs risk: wide stops (>9%) or nearby resistance cap R:R below 2.0
      const vahTarget = volProfile?.vahPrice.value;
      const measuredT1 = entryMid + 2.2 * riskPerShare;
      if (stopDistancePct > 9.0) {
        const cappedT1 = Number((entryMid * 1.16).toFixed(2));
        target1 = cappedT1;
        target2 = Number((entryMid * 1.24).toFixed(2));
      } else {
        target1 = Number(
          Math.max(measuredT1, vahTarget && vahTarget > measuredT1 ? vahTarget : measuredT1).toFixed(2)
        );
        target2 = Number((entryMid + 3.2 * riskPerShare).toFixed(2));
      }

      rewardRiskRatio = riskPerShare > 0 ? Number(((target1 - entryMid) / riskPerShare).toFixed(2)) : null;
      rrValid = rewardRiskRatio !== null && rewardRiskRatio >= 2.0 && stopDistancePct <= 9.0;
      calculationBasis = `Entry near ${nearEma21Pullback ? 'EMA21/Close' : 'Close'}, SL max(1.5×ATR14, 10D swing low), T1 2.2R / T2 3.2R (min R:R 1:2, max SL 9%)`;
    }
  }

  const tradePlan: PreResultTradePlan = {
    entryZoneLow,
    entryZoneHigh,
    stopLoss,
    stopDistancePct,
    target1,
    target2,
    rewardRiskRatio,
    rrValid,
    eventRiskLevel,
    newEntryRestricted,
    eventGapWarning,
    calculationBasis,
  };

  // Separate Data Confidence Score (0-100) vs Opportunity Score (0-100)
  const missingEvidenceFlags: string[] = [];
  if (reconciledDate.resultDateStatus === 'UNAVAILABLE') {
    missingEvidenceFlags.push('Result date unavailable');
  }
  if (businessTrend.quartersAvailable < 4) {
    missingEvidenceFlags.push(`Only ${businessTrend.quartersAvailable}/4 quarterly history periods cached`);
  }
  if (!fund || fund.fundamentalFreshness === 'NOT_AVAILABLE' || (fund.profitGrowthPct === null && businessTrend.quartersAvailable === 0)) {
    missingEvidenceFlags.push('Verified quarterly profit/revenue data missing');
  }
  if (row.delivPer === null || row.delivQtyRatio === null) {
    missingEvidenceFlags.push('Delivery % or baseline ratio missing');
  }
  if (row.rvol === null || row.atr14 === null || validHist.length < 20) {
    missingEvidenceFlags.push('20D OHLCV / RVOL / ATR14 incomplete');
  }
  if (niftyRsStatus === 'NOT AVAILABLE') {
    missingEvidenceFlags.push('Nifty Relative Strength unavailable');
  }
  if (sectorRsStatus === 'NOT AVAILABLE') {
    missingEvidenceFlags.push('Sector Relative Strength unavailable');
  }

  let dataConfidenceScore = 0;
  if (reconciledDate.resultDateStatus === 'OFFICIAL') dataConfidenceScore += 20;
  else if (reconciledDate.resultDateStatus === 'ESTIMATED') dataConfidenceScore += 10;

  if (businessTrend.quartersAvailable >= 6) dataConfidenceScore += 25;
  else if (businessTrend.quartersAvailable >= 4) dataConfidenceScore += 18;
  else if (businessTrend.quartersAvailable >= 1) dataConfidenceScore += 8;

  if (fund?.fundamentalFreshness === 'LATEST') dataConfidenceScore += 20;
  else if (fund?.fundamentalFreshness === 'OLD_3M') dataConfidenceScore += 15;
  else if (fund?.fundamentalFreshness === 'STALE') dataConfidenceScore += 6;

  if (validHist.length >= 20 && row.delivPer !== null && row.rvol !== null && row.atr14 !== null) {
    dataConfidenceScore += 20;
  } else if (validHist.length >= 10 && row.delivPer !== null) {
    dataConfidenceScore += 10;
  }

  if (niftyRsStatus !== 'NOT AVAILABLE') dataConfidenceScore += 8;
  if (sectorRsStatus !== 'NOT AVAILABLE') dataConfidenceScore += 7;
  dataConfidenceScore = Math.max(0, Math.min(100, dataConfidenceScore));
  const dataConfidenceLabel: 'HIGH' | 'MODERATE' | 'LOW' =
    dataConfidenceScore >= 75 ? 'HIGH' : dataConfidenceScore >= 45 ? 'MODERATE' : 'LOW';

  // Opportunity Subscores (missing data ALWAYS scores 0!)
  const rationale: string[] = [];
  let businessTrendScore = 0;
  switch (businessTrend.classification) {
    case 'STRONG_ACCELERATING':
      businessTrendScore = 22 + (businessTrend.marginExpanding && businessTrend.revenueProfitAligned ? 3 : 0);
      rationale.push(`4Q Trend Strong & Accelerating (+${businessTrendScore})`);
      break;
    case 'STEADY_GROWTH':
      businessTrendScore =
        16 + (businessTrend.marginExpanding ? 3 : 0) + (businessTrend.revenueProfitAligned ? 2 : 0);
      rationale.push(`4Q Trend Steady Growth (+${businessTrendScore})`);
      break;
    case 'TURNAROUND':
      businessTrendScore = 14 + (businessTrend.marginExpanding ? 3 : 0);
      rationale.push(`4Q Profit Turnaround (+${businessTrendScore})`);
      break;
    case 'DECELERATING':
      businessTrendScore = 7;
      rationale.push('4Q Trend Decelerating (+7)');
      break;
    case 'WEAK_DECLINING':
      businessTrendScore = 0;
      rationale.push('4Q Trend Weak/Declining (0)');
      break;
    case 'INSUFFICIENT_QUARTERS':
      if (
        fund &&
        fund.fundamentalFreshness !== 'NOT_AVAILABLE' &&
        fund.profitGrowthPct !== null &&
        fund.profitGrowthPct > 0 &&
        (fund.revenueGrowthPct ?? 0) > 0
      ) {
        businessTrendScore = 8;
        rationale.push('Partial verified 3M growth only (+8, <4Q history)');
      } else {
        businessTrendScore = 0;
      }
      break;
  }
  businessTrendScore = Math.min(25, businessTrendScore);

  let institutionalAccumulationScore = 0;
  if (row.deliveryCategory === 'A_AND_B') institutionalAccumulationScore += 9;
  else if (row.deliveryCategory === 'A_ONLY') {
    institutionalAccumulationScore += 4;
  }
  if (row.delivQtyRatio !== null && row.delivQtyRatio >= 1.5) institutionalAccumulationScore += 5;
  else if (row.delivQtyRatio !== null && row.delivQtyRatio >= 1.2) institutionalAccumulationScore += 3;
  if (accDist && accDist.dominantFootprint.value === 'ACCUMULATION') {
    institutionalAccumulationScore += Math.min(7, Math.round(accDist.accumulationScore.value / 14));
  }
  if (bulkBlock30D.sentiment === 'POSITIVE' && !bulkBlock30D.twoWayOffsetting) {
    institutionalAccumulationScore += 4;
  }
  institutionalAccumulationScore = Math.min(25, institutionalAccumulationScore);
  if (institutionalAccumulationScore >= 14) {
    rationale.push(`Strong delivery & accumulation footprint (+${institutionalAccumulationScore}/25)`);
  }

  let priceStructureRsScore = 0;
  if (row.aboveEma21 === true) priceStructureRsScore += 5;
  if (row.aboveEma44 === true && row.ema21AboveEma44 === true) priceStructureRsScore += 4;
  if (higherLowStructure) priceStructureRsScore += 4;
  if (isConsolidatingTightly || supportAbsorptionDetected || nearEma21Pullback) priceStructureRsScore += 4;
  if (niftyRsStatus === 'OUTPERFORMING') priceStructureRsScore += 4;
  else if (niftyRsStatus === 'NEUTRAL') priceStructureRsScore += 2;
  if (sectorRsStatus === 'OUTPERFORMING') priceStructureRsScore += 4;
  else if (sectorRsStatus === 'NEUTRAL') priceStructureRsScore += 2;
  priceStructureRsScore = Math.min(25, priceStructureRsScore);

  let catalystDealScore = 0;
  if (reconciledDate.resultDateStatus === 'OFFICIAL') catalystDealScore += 5;
  else if (reconciledDate.resultDateStatus === 'ESTIMATED') catalystDealScore += 2;
  const orderWinsCount = announcements.filter((a) => a.category === 'ORDER_WIN').length;
  const positiveAnnouncements = announcements.filter((a) => a.sentiment === 'POSITIVE').length;
  if (orderWinsCount > 0) catalystDealScore += 5;
  else if (positiveAnnouncements > 0) catalystDealScore += 2;
  if (bulkBlock30D.sentiment === 'POSITIVE' && !bulkBlock30D.twoWayOffsetting) catalystDealScore += 3;
  const posNewsCount = news7D.filter((n) => n.sentiment === 'POSITIVE').length;
  const negNewsCount = news7D.filter((n) => n.sentiment === 'NEGATIVE').length;
  if (posNewsCount > 0 && negNewsCount === 0) catalystDealScore += 2;
  catalystDealScore = Math.min(15, catalystDealScore);

  let entryTimingDisciplineScore = 0;
  if (days !== null && days > 5 && days <= 45) entryTimingDisciplineScore += 5;
  else if (days !== null && days > 45 && days <= 90) entryTimingDisciplineScore += 3;
  if (rrValid) entryTimingDisciplineScore += 5;
  entryTimingDisciplineScore = Math.min(10, entryTimingDisciplineScore);

  let penaltyPoints = 0;
  if (newEntryRestricted) {
    penaltyPoints += 18;
    rationale.push(`Penalty -18: Results within ${days}d (event-gap risk)`);
  }
  if (isOverextended) {
    penaltyPoints += 15;
    rationale.push(`Penalty -15: Overextended (${overextensionReasons[0]})`);
  }
  if (row.isT2tSeries) {
    penaltyPoints += 20;
    rationale.push('Penalty -20: Mandatory T2T (BE/BZ) settlement restriction');
  }
  if (bulkBlock30D.sentiment === 'NEGATIVE') {
    penaltyPoints += 15;
    rationale.push('Penalty -15: Net negative 30D bulk/block deals');
  }
  if (businessTrend.classification === 'WEAK_DECLINING' || polarity === 'NEGATIVE') {
    penaltyPoints += 20;
    rationale.push('Penalty -20: Negative/declining earnings trajectory');
  }
  if (accDist?.dominantFootprint.value === 'DISTRIBUTION') {
    penaltyPoints += 10;
    rationale.push('Penalty -10: Distribution price/delivery footprint');
  }
  if (!row.liquidityPass) {
    penaltyPoints += 15;
    rationale.push('Penalty -15: Below institutional liquidity threshold');
  }
  if (negNewsCount > 0 || announcements.some((a) => a.isRiskAlert)) {
    penaltyPoints += 8;
    rationale.push('Penalty -8: Recent negative news / risk alert filing');
  }

  const rawSum =
    businessTrendScore +
    institutionalAccumulationScore +
    priceStructureRsScore +
    catalystDealScore +
    entryTimingDisciplineScore;
  const opportunityScore = Math.max(0, Math.min(100, rawSum - penaltyPoints));

  const opportunityBreakdown: PreResultOpportunityScoreBreakdown = {
    totalScore: opportunityScore,
    businessTrendScore,
    institutionalAccumulationScore,
    priceStructureRsScore,
    catalystDealScore,
    entryTimingDisciplineScore,
    penaltyPoints,
    degradedScoring: missingEvidenceFlags.length > 0,
    dataConfidenceScore,
    dataConfidenceLabel,
    missingEvidenceFlags,
    rationale,
  };

  // Setup Bucket Classification (strict discipline)
  const hasHardRiskVeto = Boolean(
    newEntryRestricted ||
      polarity === 'NEGATIVE' ||
      businessTrend.classification === 'WEAK_DECLINING' ||
      bulkBlock30D.sentiment === 'NEGATIVE' ||
      row.isT2tSeries ||
      isOverextended ||
      (accDist?.dominantFootprint.value === 'DISTRIBUTION' && accDist.distributionScore.value >= 60) ||
      (tradePlan.stopLoss !== null && !tradePlan.rrValid) ||
      (!row.liquidityPass && row.liquidityTier === 'BELOW_MIN')
  );

  const hasPositiveBusinessEvidence =
    polarity === 'POSITIVE' ||
    businessTrend.classification === 'STRONG_ACCELERATING' ||
    businessTrend.classification === 'STEADY_GROWTH' ||
    businessTrend.classification === 'TURNAROUND';

  const hasPositiveFlowAndStructure = Boolean(
    (row.deliveryCategory === 'A_AND_B' ||
      row.deliveryCategory === 'A_ONLY' ||
      (accDist?.accumulationScore.value ?? 0) >= 60) &&
      row.aboveEma21 === true
  );

  let setupBucket: PreResultSetupBucket;
  if (hasHardRiskVeto) {
    setupBucket = 'RESULT_RISK_AVOID';
  } else if (
    days !== null &&
    days > 5 &&
    days <= 60 &&
    row.liquidityPass &&
    dataConfidenceLabel !== 'LOW' &&
    hasPositiveBusinessEvidence &&
    hasPositiveFlowAndStructure &&
    tradePlan.rrValid &&
    opportunityScore >= 60
  ) {
    setupBucket = 'PRE_RESULT_BUYING_SETUP';
  } else {
    setupBucket = 'EARLY_OPPORTUNITY';
  }

  return {
    businessTrend,
    priceAction,
    tradePlan,
    setupBucket,
    opportunityScore,
    dataConfidenceScore,
    dataConfidenceLabel,
    opportunityBreakdown,
    sectorRsPct,
  };
}

export function buildStockCatalystProfile(params: {
  row: ScreenerRow;
  fund: FundamentalProfile | undefined;
  history?: DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  cached?: CachedStockCatalyst;
  bulkBlockStore: BulkBlockStoreFile;
  preGroupedDealsBySymbol?: Map<string, BulkBlockDealItem[]>;
  refIso: string;
}): StockCatalystProfile {
  const {
    row,
    fund,
    history = [],
    sector1mReturnMap,
    cached,
    bulkBlockStore,
    preGroupedDealsBySymbol,
    refIso,
  } = params;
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
    refIso,
  });

  const { polarity, reason: polarityReason } = evaluate3MonthResultPolarity(fund);
  const bulkBlock30D = getBulkBlock30DSummaryForSymbol(
    row.symbol,
    bulkBlockStore,
    refIso,
    preGroupedDealsBySymbol
  );
  const gate = evaluateRejectionGate({
    priority: reconciled.resultPriority,
    polarity,
    polarityReason,
    bulkBlock30D,
  });

  const news7D = newsForReport(cached?.news7D ?? [], refIso);
  const announcements = cached?.announcements ?? [];
  const orderWinsCount = announcements.filter((a) => a.category === 'ORDER_WIN').length;

  const opp = evaluatePreResultSwingOpportunity({
    row,
    fund,
    history,
    sector1mReturnMap,
    news7D,
    announcements,
    bulkBlock30D,
    reconciledDate: reconciled,
    polarity,
  });

  return {
    symbol: row.symbol,
    companyName: cached?.companyName || row.companyName || fund?.companyName || row.symbol,
    closePrice: row.closePrice,
    changePct: row.changePct,
    sector: row.providerSector || '',
    nextResultDate: reconciled.nextResultDate,
    daysToResult: reconciled.daysToResult,
    resultPriority: reconciled.resultPriority,
    resultSource: reconciled.resultSource,
    isResultEstimate: reconciled.isResultEstimate,
    resultDateStatus: reconciled.resultDateStatus,
    resultDateUpdatedUtc: reconciled.resultDateUpdatedUtc,
    resultPolarity3M: polarity,
    result3MReason: polarityReason,
    profitGrowthPct: fund?.profitGrowthPct ?? null,
    revenueGrowthPct: fund?.revenueGrowthPct ?? null,
    epsPrev: fund?.epsPrev ?? null,
    epsCurr: fund?.epsCurr ?? null,
    quarterlyHistory: fund?.quarterlyHistory,
    businessTrend: opp.businessTrend,
    priceAction: opp.priceAction,
    tradePlan: opp.tradePlan,
    setupBucket: opp.setupBucket,
    opportunityScore: opp.opportunityScore,
    dataConfidenceScore: opp.dataConfidenceScore,
    dataConfidenceLabel: opp.dataConfidenceLabel,
    opportunityBreakdown: opp.opportunityBreakdown,
    rejectionGate: gate.verdict,
    rejectionReasons: gate.reasons,
    observationEligible: gate.observationEligible,
    news7D,
    announcements,
    orderWinsCount,
    bulkBlock30D,
    swingTier: row.swingTier,
    deliveryCategory: row.deliveryCategory,
    delivPer: row.delivPer,
    delivQtyRatio: row.delivQtyRatio,
    avgTurnover20DCr: row.avgTurnover20DCr,
    isT2tSeries: row.isT2tSeries,
    rvol: row.rvol,
    uTurnStatus: row.uTurnStatus,
    fundamentalCoverage: row.fundamentalCoverage,
    fundamentalFreshness: row.fundamentalFreshness,
    fetchedAtUtc: cached?.fetchedAtUtc || '',
    marketCapCr: row.marketCapCr,
    marketCapCategory: row.marketCapCategory,
    ema21AboveEma44: row.ema21AboveEma44,
    ema21Cross44Bullish: row.ema21Cross44Bullish,
  };
}

export async function fetchAndCacheStockCatalysts(params: {
  row: ScreenerRow;
  fund: FundamentalProfile | undefined;
  history?: DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  refIso: string;
  forceRefresh?: boolean;
}): Promise<StockCatalystProfile> {
  const { row, fund, history = [], sector1mReturnMap, refIso, forceRefresh } = params;
  const sym = row.symbol;
  const cache = loadCatalystCache();
  const existing = cache.bySymbol[sym];
  const ageMs = existing?.fetchedAtUtc ? Date.now() - Date.parse(existing.fetchedAtUtc) : Infinity;

  let bulkStore = loadBulkBlockStore();
  const bulkWindowDeals = filterDealsWithin30Days(bulkStore.deals, refIso, 30);
  const bulkDistinctDates = new Set(bulkWindowDeals.map((d) => d.date)).size;
  const bulkAgeMs = bulkStore.lastSyncedUtc ? Date.now() - Date.parse(bulkStore.lastSyncedUtc) : Infinity;
  if (
    !bulkStore.lastSyncedUtc ||
    bulkDistinctDates < 10 ||
    (forceRefresh ? bulkAgeMs > 60 * 1000 : bulkAgeMs > 2 * 60 * 60 * 1000)
  ) {
    bulkStore = await syncNseBulkBlockDeals(refIso, { force: forceRefresh });
  }

  if (!forceRefresh && existing && hasCurrentCatalystNewsCoverage(existing) && ageMs < 6 * 60 * 60 * 1000) {
    return buildStockCatalystProfile({
      row,
      fund,
      history,
      sector1mReturnMap,
      cached: existing,
      bulkBlockStore: bulkStore,
      refIso,
    });
  }

  const companyName = row.companyName || fund?.companyName || existing?.companyName || '';
  const [newsRes, bseRes, nseRes] = await Promise.allSettled([
    fetch7DayGoogleNews(sym, companyName),
    fetchBseCorporateAnnouncements(sym),
    fetchNseBoardMeetingDate(sym, refIso),
  ]);

  const newsSourceStatus = newsRes.status === 'fulfilled' ? 'SUCCESS' : 'FAILED';
  const bseSourceStatus = bseRes.status === 'fulfilled' ? bseRes.value.sourceStatus : 'FAILED';
  const nseSourceStatus = nseRes.status === 'fulfilled'
    ? nseRes.value.items.length > 0 ? 'SUCCESS_WITH_ITEMS' : 'SUCCESS_EMPTY'
    : 'FAILED';
  const bseItems = bseRes.status === 'fulfilled' ? bseRes.value.items : [];
  const nseItems = nseRes.status === 'fulfilled' ? nseRes.value.items : [];
  const cacheMerge = mergeCatalystNewsCacheState({
    existing,
    newsStatus: newsSourceStatus,
    newsItems: newsRes.status === 'fulfilled' ? newsRes.value : [],
    bseStatus: bseSourceStatus,
    bseItems,
    nseStatus: nseSourceStatus,
    nseItems,
  });
  const news7D = cacheMerge.news7D;
  const mergedAnnouncements = cacheMerge.announcements;
  const bseData =
    bseRes.status === 'fulfilled' && bseRes.value.sourceStatus !== 'FAILED'
      ? bseRes.value
      : { scripCode: existing?.bseScripCode || '', items: [], boardResultDate: '' };
  const nseData =
    nseRes.status === 'fulfilled' ? nseRes.value : { boardResultDate: '', items: [] };

  const nowIso = new Date().toISOString();
  const reconciled = reconcileUpcomingResultDate({
    officialNseBoardDate: nseData.boardResultDate,
    officialNseSource: nseData.boardResultDate ? 'NSE Board Meeting Filing' : undefined,
    officialNseUpdatedUtc: nseData.boardResultDate ? nowIso : undefined,
    officialBseBoardDate: bseData.boardResultDate,
    officialBseSource: bseData.boardResultDate ? 'BSE Board Meeting Filing' : undefined,
    officialBseUpdatedUtc: bseData.boardResultDate ? nowIso : undefined,
    cachedDate: existing?.nextResultDate,
    cachedIsEstimate: existing?.isResultEstimate,
    cachedSource: existing?.resultSource,
    cachedStatus: existing?.resultDateStatus,
    cachedUpdatedUtc: existing?.resultDateUpdatedUtc,
    fundDate: fund?.nextEarningsDate,
    fundIsEstimate: fund?.isEarningsDateEstimate,
    fundSource: fund?.resultDateSource,
    fundStatus: fund?.resultDateStatus,
    fundUpdatedUtc: fund?.resultDateUpdatedUtc || fund?.lastUpdatedUtc,
    rowDate: row.nextEarningsDate,
    refIso,
  });

  const entry: CachedStockCatalyst = {
    symbol: sym,
    companyName: companyName || sym,
    bseScripCode: bseData.scripCode || existing?.bseScripCode,
    nextResultDate: reconciled.nextResultDate,
    isResultEstimate: reconciled.isResultEstimate,
    resultDateStatus: reconciled.resultDateStatus,
    resultSource: reconciled.resultSource,
    resultDateUpdatedUtc: reconciled.resultDateUpdatedUtc || nowIso,
    news7D,
    announcements: mergedAnnouncements,
    newsCoverageVersion: cacheMerge.newsCoverageVersion,
    fetchedAtUtc: nowIso,
  };

  await withFileLock(catalystsCachePath(), () => {
    const latestCache = loadCatalystCache(true);
    latestCache.bySymbol[sym] = entry;
    atomicWriteJsonSync(catalystsCachePath(), latestCache, { pretty: true, preserveBackup: true });
  });

  if (reconciled.resultDateStatus === 'OFFICIAL' && reconciled.nextResultDate) {
    const existingOverrides = loadLiveFundamentalOverrides();
    const prev = existingOverrides[sym];
    if (
      !prev ||
      prev.resultDateStatus !== 'OFFICIAL' ||
      prev.nextEarningsDate !== reconciled.nextResultDate
    ) {
      await upsertAndSaveFundamentalOverrides([
        {
          symbol: sym,
          asOfDate: prev?.asOfDate || refIso,
          source: prev?.source || reconciled.resultSource,
          sourceUrl: prev?.sourceUrl || '',
          financialPeriodEnd: prev?.financialPeriodEnd || '',
          sources: prev?.sources || [],
          providerSector: prev?.providerSector || row.providerSector || '',
          companyName: companyName || prev?.companyName,
          nextEarningsDate: reconciled.nextResultDate,
          isEarningsDateEstimate: false,
          resultDateStatus: 'OFFICIAL',
          resultDateSource: reconciled.resultSource,
          resultDateUpdatedUtc: nowIso,
          revenueGrowthPct: prev?.revenueGrowthPct ?? null,
          profitGrowthPct: prev?.profitGrowthPct ?? null,
          roePct: prev?.roePct ?? null,
          rocePct: prev?.rocePct ?? null,
          debtToEquity: prev?.debtToEquity ?? null,
          interestCoverage: prev?.interestCoverage ?? null,
          operatingCashFlowInr: prev?.operatingCashFlowInr ?? null,
          freeCashFlowInr: prev?.freeCashFlowInr ?? null,
          trailingPE: prev?.trailingPE ?? null,
          priceToBook: prev?.priceToBook ?? null,
          marketCapInr: prev?.marketCapInr ?? null,
          enterpriseValueInr: prev?.enterpriseValueInr ?? null,
          dividendYieldPct: prev?.dividendYieldPct ?? null,
          promoterHoldingPct: prev?.promoterHoldingPct ?? null,
          fetchedAtUtc: prev?.fetchedAtUtc || nowIso,
        },
      ]);
    }
  }

  return buildStockCatalystProfile({
    row,
    fund,
    history,
    sector1mReturnMap,
    cached: entry,
    bulkBlockStore: bulkStore,
    refIso,
  });
}

export async function syncUpcomingOfficialAnnouncementsBatch(params: {
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  refIso: string;
  maxSymbols?: number;
}): Promise<{ checked: number; officialFound: number; orderWinsFound: number }> {
  const maxSymbols = Math.min(30, Math.max(1, params.maxSymbols ?? 20));
  const cache = loadCatalystCache();
  const candidates: Array<{ row: ScreenerRow; fund: FundamentalProfile | undefined; days: number }> = [];

  for (const row of params.rows) {
    const fund = params.fundamentalsBySymbol.get(row.symbol);
    const cached = cache.bySymbol[row.symbol];
    const rec = reconcileUpcomingResultDate({
      cachedDate: cached?.nextResultDate,
      cachedIsEstimate: cached?.isResultEstimate,
      cachedSource: cached?.resultSource,
      cachedStatus: cached?.resultDateStatus,
      fundDate: fund?.nextEarningsDate,
      fundIsEstimate: fund?.isEarningsDateEstimate,
      fundSource: fund?.resultDateSource,
      fundStatus: fund?.resultDateStatus,
      rowDate: row.nextEarningsDate,
      refIso: params.refIso,
    });
    if (rec.daysToResult !== null && rec.daysToResult >= 0 && rec.daysToResult <= 45) {
      const ageMs = cached?.fetchedAtUtc ? Date.now() - Date.parse(cached.fetchedAtUtc) : Infinity;
      if (ageMs > 6 * 60 * 60 * 1000) {
        candidates.push({ row, fund, days: rec.daysToResult });
      }
    }
  }

  candidates.sort((a, b) => a.days - b.days || (b.row.rvol ?? -1) - (a.row.rvol ?? -1));
  let checked = 0;
  let officialFound = 0;
  let orderWinsFound = 0;

  for (const cand of candidates.slice(0, maxSymbols)) {
    try {
      const prof = await fetchAndCacheStockCatalysts({
        row: cand.row,
        fund: cand.fund,
        refIso: params.refIso,
        forceRefresh: true,
      });
      checked++;
      if (prof.resultDateStatus === 'OFFICIAL') officialFound++;
      if (prof.orderWinsCount > 0) orderWinsFound++;
    } catch {
      // non-fatal per symbol
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  return { checked, officialFound, orderWinsFound };
}

export function buildCatalystScreener(params: {
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  getHistory?: (symbol: string) => DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  refIso: string;
  priority?: string;
  gate?: string;
  bucket?: string;
  dateStatus?: string;
  sortBy?: string;
  q?: string;
  onlyWithDeals?: boolean;
  onlyOrderWins?: boolean;
  limit?: number;
  offset?: number;
}): CatalystScreenerResponse {
  const cache = loadCatalystCache();
  const bulkStore = loadBulkBlockStore();
  const preGroupedDealsBySymbol = groupBulkBlockDealsBySymbol(bulkStore.deals, params.refIso, 30);

  const profiles = params.rows.map((row) =>
    buildStockCatalystProfile({
      row,
      fund: params.fundamentalsBySymbol.get(row.symbol),
      history: params.getHistory ? params.getHistory(row.symbol) : [],
      sector1mReturnMap: params.sector1mReturnMap,
      cached: cache.bySymbol[row.symbol],
      bulkBlockStore: bulkStore,
      preGroupedDealsBySymbol,
      refIso: params.refIso,
    })
  );

  const within1m = profiles.filter((p) => p.resultPriority === 'WITHIN_1M').length;
  const within2m = profiles.filter((p) => p.resultPriority === 'WITHIN_2M').length;
  const within3m = profiles.filter((p) => p.resultPriority === 'WITHIN_3M').length;

  const gateCounts = {
    passObservation: profiles.filter((p) => p.rejectionGate === 'PASS_OBSERVATION').length,
    rejectNegativeResult: profiles.filter((p) => p.rejectionGate === 'REJECT_NEGATIVE_RESULT').length,
    rejectNegativeDeals: profiles.filter((p) => p.rejectionGate === 'REJECT_NEGATIVE_DEALS').length,
    rejectNo3mResult: profiles.filter((p) => p.rejectionGate === 'REJECT_NO_3M_RESULT').length,
    pendingVerification: profiles.filter((p) => p.rejectionGate === 'PENDING_VERIFICATION').length,
  };

  const bucketCounts = {
    earlyOpportunity: profiles.filter((p) => p.setupBucket === 'EARLY_OPPORTUNITY').length,
    preResultBuyingSetup: profiles.filter((p) => p.setupBucket === 'PRE_RESULT_BUYING_SETUP').length,
    resultRiskAvoid: profiles.filter((p) => p.setupBucket === 'RESULT_RISK_AVOID').length,
  };

  let filtered = profiles;
  const q = (params.q || '').trim().toUpperCase();
  if (q) {
    filtered = filtered.filter(
      (p) =>
        p.symbol.includes(q) ||
        p.companyName.toUpperCase().includes(q) ||
        p.sector.toUpperCase().includes(q)
    );
  }

  const prio = (params.priority || 'UPCOMING_3M').toUpperCase();
  if (prio === 'UPCOMING_3M') {
    filtered = filtered.filter(
      (p) =>
        p.resultPriority === 'WITHIN_1M' ||
        p.resultPriority === 'WITHIN_2M' ||
        p.resultPriority === 'WITHIN_3M'
    );
  } else if (prio !== 'ALL') {
    filtered = filtered.filter((p) => p.resultPriority === prio);
  }

  const gate = (params.gate || 'ALL').toUpperCase();
  if (gate === 'OBSERVATION') {
    filtered = filtered.filter((p) => p.rejectionGate === 'PASS_OBSERVATION');
  } else if (gate === 'REJECTED') {
    filtered = filtered.filter(
      (p) =>
        p.rejectionGate === 'REJECT_NEGATIVE_RESULT' ||
        p.rejectionGate === 'REJECT_NEGATIVE_DEALS' ||
        p.rejectionGate === 'REJECT_NO_3M_RESULT'
    );
  } else if (gate !== 'ALL') {
    filtered = filtered.filter((p) => p.rejectionGate === gate);
  }

  const bucketFilter = (params.bucket || 'ALL').toUpperCase();
  if (
    bucketFilter === 'EARLY_OPPORTUNITY' ||
    bucketFilter === 'PRE_RESULT_BUYING_SETUP' ||
    bucketFilter === 'RESULT_RISK_AVOID'
  ) {
    filtered = filtered.filter((p) => p.setupBucket === bucketFilter);
  }

  const dateStatusFilter = (params.dateStatus || 'ALL').toUpperCase();
  if (
    dateStatusFilter === 'OFFICIAL' ||
    dateStatusFilter === 'ESTIMATED' ||
    dateStatusFilter === 'UNAVAILABLE'
  ) {
    filtered = filtered.filter((p) => p.resultDateStatus === dateStatusFilter);
  }

  if (params.onlyWithDeals) {
    filtered = filtered.filter((p) => p.bulkBlock30D.totalDeals > 0);
  }
  if (params.onlyOrderWins) {
    filtered = filtered.filter((p) => p.orderWinsCount > 0);
  }

  const sortByRaw = (params.sortBy || 'OPPORTUNITY_SCORE').toUpperCase();
  const sortBy: PreResultSortBy =
    sortByRaw === 'DAYS_TO_RESULT' ||
    sortByRaw === 'RVOL' ||
    sortByRaw === 'RR_RATIO'
      ? (sortByRaw as PreResultSortBy)
      : 'OPPORTUNITY_SCORE';

  const bucketRank: Record<PreResultSetupBucket, number> = {
    PRE_RESULT_BUYING_SETUP: 0,
    EARLY_OPPORTUNITY: 1,
    RESULT_RISK_AVOID: 2,
  };

  const sorted = [...filtered].sort((a, b) => {
    let primaryDiff = 0;
    if (sortBy === 'DAYS_TO_RESULT') {
      primaryDiff = (a.daysToResult ?? 9999) - (b.daysToResult ?? 9999)
        || (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    } else if (sortBy === 'RVOL') {
      primaryDiff = (b.rvol ?? -1) - (a.rvol ?? -1)
        || (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    } else if (sortBy === 'RR_RATIO') {
      const rrA = a.tradePlan?.rewardRiskRatio ?? -1;
      const rrB = b.tradePlan?.rewardRiskRatio ?? -1;
      primaryDiff = rrB - rrA || (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    } else {
      const bucketDiff = bucketRank[a.setupBucket ?? 'EARLY_OPPORTUNITY']
        - bucketRank[b.setupBucket ?? 'EARLY_OPPORTUNITY'];
      primaryDiff = bucketDiff
        || (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0)
        || (a.daysToResult ?? 9999) - (b.daysToResult ?? 9999);
    }
    return primaryDiff || a.symbol.localeCompare(b.symbol);
  });

  const offset = Math.max(0, params.offset ?? 0);
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));

  const cleanWindowDeals = mergeAndDeduplicateBulkBlockDeals(
    [],
    filterDealsWithin30Days(bulkStore.deals, params.refIso, 30),
    params.refIso
  );
  const distinctDates = Array.from(new Set(cleanWindowDeals.map((d) => d.date))).sort();
  const symbolsWithDeals = new Set(cleanWindowDeals.map((d) => d.symbol)).size;
  const oldestDealDate = distinctDates[0] || '';
  const latestDealDate = distinctDates[distinctDates.length - 1] || '';

  return {
    asOfDate: params.refIso,
    priorityCounts: {
      within1m,
      within2m,
      within3m,
      total3m: within1m + within2m + within3m,
    },
    gateCounts,
    bucketCounts,
    sortBy,
    bulkBlockStats: {
      available: cleanWindowDeals.length > 0,
      totalDeals30D: cleanWindowDeals.length,
      symbolsWithDeals,
      distinctDatesCount: distinctDates.length,
      oldestDealDate,
      latestDealDate,
      lastSyncedUtc: bulkStore.lastSyncedUtc,
      note:
        cleanWindowDeals.length > 0
          ? `NSE Bulk & Block rolling 30D archive (${cleanWindowDeals.length} unique deals across ${symbolsWithDeals} stocks · ${distinctDates.length} trading days: ${oldestDealDate} to ${latestDealDate})`
          : 'Click Sync 3M Results & 30D Bulk/Block to load live NSE 30D Bulk & Block archive',
    },
    calendarStats: {
      scheduledUpcomingCount: within1m + within2m + within3m,
      lastSyncedUtc: cache.lastUniverseQuoteSyncUtc || universeQuoteScanState.lastSyncedUtc,
      scanning: universeQuoteScanState.running,
      processed: universeQuoteScanState.processed,
      total: universeQuoteScanState.total,
    },
    rows: sorted.slice(offset, offset + limit),
    total: sorted.length,
  };
}

interface UpcomingResultCacheEntry {
  key: string;
  builtAtMs: number;
  allUpcoming: UpcomingResultStockItem[];
  counts: UpcomingResultObservationResponse['counts'];
}

let upcomingResultCache: UpcomingResultCacheEntry | null = null;
let upcomingResultCacheTimer: NodeJS.Timeout | null = null;
const UPCOMING_RESULT_CACHE_TTL_MS = 45_000;

function setUpcomingResultCache(entry: UpcomingResultCacheEntry): void {
  upcomingResultCache = entry;
  if (upcomingResultCacheTimer) {
    clearTimeout(upcomingResultCacheTimer);
  }
  upcomingResultCacheTimer = setTimeout(() => {
    upcomingResultCache = null;
    upcomingResultCacheTimer = null;
  }, UPCOMING_RESULT_CACHE_TTL_MS);
  upcomingResultCacheTimer.unref?.();
}

function getStatMtimeMsSafe(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).mtimeMs : 0;
  } catch {
    return 0;
  }
}

function buildUpcomingObservationItem(params: {
  row: ScreenerRow;
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  getHistory?: (symbol: string) => DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  cache: CatalystCacheFile;
  bulkStore: BulkBlockStoreFile;
  preGroupedDealsBySymbol: Map<string, BulkBlockDealItem[]>;
  refIso: string;
  includeUnavailable?: boolean;
}): UpcomingResultStockItem | null {
  const {
    row,
    fundamentalsBySymbol,
    getHistory,
    sector1mReturnMap,
    cache,
    bulkStore,
    preGroupedDealsBySymbol,
    refIso,
    includeUnavailable,
  } = params;

  // Strict Quarantine Gate: Exclude all quarantined symbols (e.g. SPAL, BLSE, VEDL, discontinuity >= 0.45)
  if (
    row.quarantine?.quarantined ||
    (row as { swingTier?: string }).swingTier === 'QUARANTINED' ||
    (row as { actionStance?: string }).actionStance === 'QUARANTINED'
  ) {
    return null;
  }
  const history = getHistory ? getHistory(row.symbol) : [];
  if (history && history.length > 0) {
    const q = detectUnadjustedDiscontinuityQuarantine(history, refIso);
    if (q !== null && q.quarantined) {
      return null;
    }
  }

  const fund = fundamentalsBySymbol.get(row.symbol);
  const cached = cache.bySymbol[row.symbol];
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
    refIso,
  });

  if (!includeUnavailable && !reconciled.nextResultDate) return null;
  if (reconciled.daysToResult !== null && reconciled.daysToResult < 0) return null;

  const { polarity, reason } = evaluate3MonthResultPolarity(fund);
  const bulkBlock30D = getBulkBlock30DSummaryForSymbol(
    row.symbol,
    bulkStore,
    refIso,
    preGroupedDealsBySymbol
  );
  const gate = evaluateRejectionGate({
    priority: reconciled.resultPriority,
    polarity,
    polarityReason: reason,
    bulkBlock30D,
  });

  const news7D = newsForReport(cached?.news7D ?? [], refIso);
  const announcements = cached?.announcements ?? [];
  const orderWinsCount = announcements.filter((a) => a.category === 'ORDER_WIN').length;

  const eligibleHistory = history && history.length >= 15 ? history : [];

  const opp = evaluatePreResultSwingOpportunity({
    row,
    fund,
    history: eligibleHistory,
    sector1mReturnMap,
    news7D,
    announcements,
    bulkBlock30D,
    reconciledDate: reconciled,
    polarity,
  });

  let avwapProxyState: string | null = null;
  if (eligibleHistory.length >= 15) {
    try {
      const avwap = computeAvwapProxyMetrics(eligibleHistory, refIso);
      avwapProxyState = avwap.primaryRetestState;
    } catch {
      avwapProxyState = null;
    }
  }

  let catalystStatus: 'FILING_BACKED' | 'UNVERIFIED_SPIKE' | 'FILINGS_UNAVAILABLE' | 'NONE' = 'NONE';
  if (reconciled.resultDateStatus === 'OFFICIAL' || orderWinsCount > 0) {
    catalystStatus = 'FILING_BACKED';
  } else if (reconciled.resultDateStatus === 'UNAVAILABLE' || row.fundamentalCoverage === 'MISSING') {
    catalystStatus = 'FILINGS_UNAVAILABLE';
  } else if (row.rvol !== null && row.rvol >= 2.0 && reconciled.resultDateStatus === 'ESTIMATED') {
    catalystStatus = 'UNVERIFIED_SPIKE';
  }

  let activeCapTier: string = 'UNCAPPED_OR_65';
  if (catalystStatus === 'UNVERIFIED_SPIKE') {
    activeCapTier = 'CAP_50';
  } else if (reconciled.daysToResult !== null && reconciled.daysToResult <= 5) {
    activeCapTier = 'CAP_55';
  } else if (catalystStatus === 'FILINGS_UNAVAILABLE' || row.fundamentalFreshness === 'STALE') {
    activeCapTier = 'CAP_55';
  } else if (!history || history.length < 20) {
    activeCapTier = 'CAP_60';
  }

  return {
    symbol: row.symbol,
    companyName: cached?.companyName || row.companyName || fund?.companyName || row.symbol,
    sector: row.providerSector || (row.isIpo ? 'IPO / Recent Listings' : ''),
    isIpo: row.isIpo,
    marketCapCr: row.marketCapCr,
    marketCapCategory: row.marketCapCategory,
    nextResultDate: reconciled.nextResultDate,
    daysToResult: reconciled.daysToResult,
    resultPriority: reconciled.resultPriority,
    resultSource: reconciled.resultSource,
    isResultEstimate: reconciled.isResultEstimate,
    resultDateStatus: reconciled.resultDateStatus,
    resultDateUpdatedUtc: reconciled.resultDateUpdatedUtc,
    resultPolarity3M: polarity,
    result3MReason: reason,
    rejectionGate: gate.verdict,
    profitGrowthPct: fund?.profitGrowthPct ?? null,
    revenueGrowthPct: fund?.revenueGrowthPct ?? null,
    epsPrev: fund?.epsPrev ?? null,
    epsCurr: fund?.epsCurr ?? null,
    businessTrend: opp.businessTrend,
    priceAction: opp.priceAction,
    tradePlan: opp.tradePlan,
    setupBucket: opp.setupBucket,
    opportunityScore: opp.opportunityScore,
    dataConfidenceScore: opp.dataConfidenceScore,
    dataConfidenceLabel: opp.dataConfidenceLabel,
    opportunityBreakdown: opp.opportunityBreakdown,
    closePrice: row.closePrice,
    changePct: row.changePct,
    swingTier: row.swingTier,
    deliveryCategory: row.deliveryCategory,
    delivPer: row.delivPer,
    rvol: row.rvol,
    delivQtyRatio: row.delivQtyRatio,
    ema21AboveEma44: row.ema21AboveEma44,
    ema21Cross44Bullish: row.ema21Cross44Bullish,
    uTurnStatus: row.uTurnStatus,
    fundamentalCoverage: row.fundamentalCoverage,
    fundamentalFreshness: row.fundamentalFreshness,
    bulkBlockNetCr: bulkBlock30D.netValueCr,
    bulkBlockDealsCount: bulkBlock30D.totalDeals,
    bulkBlockSentiment: bulkBlock30D.sentiment,
    bulkBlockTwoWayOffsetting: bulkBlock30D.twoWayOffsetting,
    orderWinsCount,
    announcementsCount: announcements.length,
    avgTurnover20DCr: row.avgTurnover20DCr,
    liquidityPass: row.liquidityPass,
    isT2tSeries: row.isT2tSeries,
    rsi14: row.rsi14,
    atr14: row.atr14,
    ema21: row.ema21,
    ema44: row.ema44,
    aboveEma21: row.aboveEma21,
    aboveEma44: row.aboveEma44,
    relativeStrengthNifty: row.relativeStrengthNifty,
    sectorRsPct: opp.sectorRsPct,
    catalystStatus,
    avwapProxyState,
    activeCapTier,
  };
}

function finalizeUpcomingResultResponse(params: {
  allUpcoming: UpcomingResultStockItem[];
  counts: UpcomingResultObservationResponse['counts'];
  refIso: string;
  window?: string;
  polarity?: string;
  bucket?: string;
  dateStatus?: string;
  sortBy?: string;
  swingOnly?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}): UpcomingResultObservationResponse {
  const sortByRaw = (params.sortBy || 'OPPORTUNITY_SCORE').toUpperCase();
  const sortBy: PreResultSortBy =
    sortByRaw === 'DAYS_TO_RESULT' ||
    sortByRaw === 'RVOL' ||
    sortByRaw === 'RR_RATIO'
      ? (sortByRaw as PreResultSortBy)
      : 'OPPORTUNITY_SCORE';

  const bucketRank: Record<PreResultSetupBucket, number> = {
    PRE_RESULT_BUYING_SETUP: 0,
    EARLY_OPPORTUNITY: 1,
    RESULT_RISK_AVOID: 2,
  };

  const sorted = [...params.allUpcoming].sort((a, b) => {
    if (sortBy === 'DAYS_TO_RESULT') {
      const dA = a.daysToResult ?? 9999;
      const dB = b.daysToResult ?? 9999;
      if (dA !== dB) return dA - dB;
      return (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    }
    if (sortBy === 'RVOL') {
      const rDiff = (b.rvol ?? -1) - (a.rvol ?? -1);
      if (rDiff !== 0) return rDiff;
      return (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    }
    if (sortBy === 'RR_RATIO') {
      const rrA = a.tradePlan?.rewardRiskRatio ?? -1;
      const rrB = b.tradePlan?.rewardRiskRatio ?? -1;
      if (rrA !== rrB) return rrB - rrA;
      return (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    }
    const bDiff =
      bucketRank[a.setupBucket ?? 'EARLY_OPPORTUNITY'] -
      bucketRank[b.setupBucket ?? 'EARLY_OPPORTUNITY'];
    if (bDiff !== 0) return bDiff;
    const sDiff = (b.opportunityScore ?? 0) - (a.opportunityScore ?? 0);
    if (sDiff !== 0) return sDiff;
    return (a.daysToResult ?? 9999) - (b.daysToResult ?? 9999);
  });

  const isSwingOrAB = (item: UpcomingResultStockItem) =>
    item.swingTier !== 'NONE' ||
    item.deliveryCategory === 'A_AND_B' ||
    item.deliveryCategory === 'A_ONLY';

  let filtered = sorted;
  const q = (params.q || '').trim().toUpperCase();
  if (q) {
    filtered = filtered.filter(
      (i) =>
        i.symbol.includes(q) ||
        i.companyName.toUpperCase().includes(q) ||
        i.sector.toUpperCase().includes(q)
    );
  }

  const win = (params.window || 'ALL').toUpperCase();
  if (win === 'WITHIN_1M') {
    filtered = filtered.filter((i) => i.daysToResult !== null && i.daysToResult <= 30);
  } else if (win === 'WITHIN_2M') {
    filtered = filtered.filter((i) => i.daysToResult !== null && i.daysToResult <= 60);
  } else if (win === 'WITHIN_3M' || win === 'UPCOMING_3M') {
    filtered = filtered.filter((i) => i.daysToResult !== null && i.daysToResult <= 90);
  } else if (win === 'BEYOND_3M') {
    filtered = filtered.filter((i) => i.daysToResult !== null && i.daysToResult > 90);
  }

  const pol = (params.polarity || 'ALL').toUpperCase();
  if (pol === 'POSITIVE' || pol === 'NEGATIVE' || pol === 'UNKNOWN') {
    filtered = filtered.filter((i) => i.resultPolarity3M === pol);
  }

  const bucketFilter = (params.bucket || 'ALL').toUpperCase();
  if (
    bucketFilter === 'EARLY_OPPORTUNITY' ||
    bucketFilter === 'PRE_RESULT_BUYING_SETUP' ||
    bucketFilter === 'RESULT_RISK_AVOID'
  ) {
    filtered = filtered.filter((i) => i.setupBucket === bucketFilter);
  }

  const dateStatusFilter = (params.dateStatus || 'ALL').toUpperCase();
  if (
    dateStatusFilter === 'OFFICIAL' ||
    dateStatusFilter === 'ESTIMATED' ||
    dateStatusFilter === 'UNAVAILABLE'
  ) {
    filtered = filtered.filter((i) => i.resultDateStatus === dateStatusFilter);
  }

  if (params.swingOnly) {
    filtered = filtered.filter(isSwingOrAB);
  }

  const offset = Math.max(0, params.offset ?? 0);
  const limit = Math.min(300, Math.max(1, params.limit ?? 100));

  return {
    asOfDate: params.refIso,
    sortBy,
    totalUpcoming: params.allUpcoming.length,
    total: filtered.length,
    counts: params.counts,
    items: filtered.slice(offset, offset + limit),
  };
}

function computeUpcomingCounts(allUpcoming: UpcomingResultStockItem[]): UpcomingResultObservationResponse['counts'] {
  const isSwingOrAB = (item: UpcomingResultStockItem) =>
    item.swingTier !== 'NONE' ||
    item.deliveryCategory === 'A_AND_B' ||
    item.deliveryCategory === 'A_ONLY';
  return {
    within1m: allUpcoming.filter((i) => i.resultPriority === 'WITHIN_1M').length,
    within2m: allUpcoming.filter((i) => i.resultPriority === 'WITHIN_2M').length,
    within3m: allUpcoming.filter((i) => i.resultPriority === 'WITHIN_3M').length,
    beyond3m: allUpcoming.filter((i) => i.resultPriority === 'BEYOND_3M').length,
    positive3m: allUpcoming.filter((i) => i.resultPolarity3M === 'POSITIVE').length,
    negative3m: allUpcoming.filter((i) => i.resultPolarity3M === 'NEGATIVE').length,
    unknown3m: allUpcoming.filter((i) => i.resultPolarity3M === 'UNKNOWN').length,
    swingOrDelivAb: allUpcoming.filter(isSwingOrAB).length,
    earlyOpportunity: allUpcoming.filter((i) => i.setupBucket === 'EARLY_OPPORTUNITY').length,
    preResultBuyingSetup: allUpcoming.filter((i) => i.setupBucket === 'PRE_RESULT_BUYING_SETUP').length,
    resultRiskAvoid: allUpcoming.filter((i) => i.setupBucket === 'RESULT_RISK_AVOID').length,
    officialDateCount: allUpcoming.filter((i) => i.resultDateStatus === 'OFFICIAL').length,
    estimatedDateCount: allUpcoming.filter((i) => i.resultDateStatus === 'ESTIMATED').length,
    unavailableDateCount: allUpcoming.filter((i) => i.resultDateStatus === 'UNAVAILABLE').length,
  };
}

function getUpcomingCacheKey(params: {
  refIso: string;
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  includeUnavailable?: boolean;
}): string {
  const catMtime = getStatMtimeMsSafe(catalystsCachePath());
  const bulkMtime = getStatMtimeMsSafe(bulkBlockStorePath());
  return `${params.refIso}|${params.rows.length}|${params.fundamentalsBySymbol.size}|${params.includeUnavailable ? '1' : '0'}|${catMtime}|${bulkMtime}`;
}

export function getUpcomingResultObservationList(params: {
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  getHistory?: (symbol: string) => DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  refIso: string;
  window?: string;
  polarity?: string;
  bucket?: string;
  dateStatus?: string;
  sortBy?: string;
  swingOnly?: boolean;
  includeUnavailable?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}): UpcomingResultObservationResponse {
  const cache = loadCatalystCache();
  const bulkStore = loadBulkBlockStore();
  const preGroupedDealsBySymbol = groupBulkBlockDealsBySymbol(bulkStore.deals, params.refIso, 30);

  const allUpcoming: UpcomingResultStockItem[] = [];
  for (const row of params.rows) {
    const item = buildUpcomingObservationItem({
      row,
      fundamentalsBySymbol: params.fundamentalsBySymbol,
      getHistory: params.getHistory,
      sector1mReturnMap: params.sector1mReturnMap,
      cache,
      bulkStore,
      preGroupedDealsBySymbol,
      refIso: params.refIso,
      includeUnavailable: params.includeUnavailable,
    });
    if (item) allUpcoming.push(item);
  }

  return finalizeUpcomingResultResponse({
    allUpcoming,
    counts: computeUpcomingCounts(allUpcoming),
    refIso: params.refIso,
    window: params.window,
    polarity: params.polarity,
    bucket: params.bucket,
    dateStatus: params.dateStatus,
    sortBy: params.sortBy,
    swingOnly: params.swingOnly,
    q: params.q,
    limit: params.limit,
    offset: params.offset,
  });
}

export async function getUpcomingResultObservationListAsync(params: {
  rows: ScreenerRow[];
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  getHistory?: (symbol: string) => DailyBhavRow[];
  sector1mReturnMap?: Map<string, number>;
  refIso: string;
  window?: string;
  polarity?: string;
  bucket?: string;
  dateStatus?: string;
  sortBy?: string;
  swingOnly?: boolean;
  includeUnavailable?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<UpcomingResultObservationResponse> {
  const cacheKey = getUpcomingCacheKey(params);
  if (
    upcomingResultCache &&
    upcomingResultCache.key === cacheKey &&
    Date.now() - upcomingResultCache.builtAtMs < UPCOMING_RESULT_CACHE_TTL_MS
  ) {
    return finalizeUpcomingResultResponse({
      allUpcoming: upcomingResultCache.allUpcoming,
      counts: upcomingResultCache.counts,
      refIso: params.refIso,
      window: params.window,
      polarity: params.polarity,
      bucket: params.bucket,
      dateStatus: params.dateStatus,
      sortBy: params.sortBy,
      swingOnly: params.swingOnly,
      q: params.q,
      limit: params.limit,
      offset: params.offset,
    });
  }

  const cache = loadCatalystCache();
  const bulkStore = loadBulkBlockStore();
  const preGroupedDealsBySymbol = groupBulkBlockDealsBySymbol(bulkStore.deals, params.refIso, 30);

  const allUpcoming: UpcomingResultStockItem[] = [];
  let lastYieldMs = Date.now();
  for (const row of params.rows) {
    const item = buildUpcomingObservationItem({
      row,
      fundamentalsBySymbol: params.fundamentalsBySymbol,
      getHistory: params.getHistory,
      sector1mReturnMap: params.sector1mReturnMap,
      cache,
      bulkStore,
      preGroupedDealsBySymbol,
      refIso: params.refIso,
      includeUnavailable: params.includeUnavailable,
    });
    if (item) allUpcoming.push(item);

    if (Date.now() - lastYieldMs >= 15) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      lastYieldMs = Date.now();
    }
  }

  const counts = computeUpcomingCounts(allUpcoming);
  setUpcomingResultCache({
    key: cacheKey,
    builtAtMs: Date.now(),
    allUpcoming,
    counts,
  });

  return finalizeUpcomingResultResponse({
    allUpcoming,
    counts,
    refIso: params.refIso,
    window: params.window,
    polarity: params.polarity,
    bucket: params.bucket,
    dateStatus: params.dateStatus,
    sortBy: params.sortBy,
    swingOnly: params.swingOnly,
    q: params.q,
    limit: params.limit,
    offset: params.offset,
  });
}

export function loadCachedCatalystEventsBySymbol(
  rootDir = process.cwd()
): Map<string, HistoricalCatalystEvent[]> {
  const out = new Map<string, HistoricalCatalystEvent[]>();
  const push = (sym: string, ev: HistoricalCatalystEvent) => {
    const cleanSym = normalizeDealSymbol(sym);
    if (!cleanSym || cleanSym.startsWith('BSE:')) return;
    const list = out.get(cleanSym);
    if (list) list.push(ev);
    else out.set(cleanSym, [ev]);
  };

  // 1. Cached announcements & 7D news from catalysts_cache.json
  const catFile = path.join(rootDir, 'data', 'research', 'catalysts_cache.json');
  const catCache = readJsonSafe<Partial<CatalystCacheFile>>(catFile, {}, {
    validate: (v): v is Partial<CatalystCacheFile> => isPlainRecord(v),
  });
  if (catCache.bySymbol && isPlainRecord(catCache.bySymbol)) {
    for (const [rawSym, entry] of Object.entries(catCache.bySymbol)) {
      const sym = normalizeDealSymbol(entry?.symbol || rawSym);
      if (!sym) continue;
      if (Array.isArray(entry?.announcements)) {
        for (const ann of entry.announcements) {
          const dateIso = parseNseDealDateToIso(ann?.date || '');
          if (!dateIso) continue;
          push(sym, {
            dateIso,
            kind: 'ANNOUNCEMENT',
            title: String(ann.subject || '').trim(),
            source: 'BSE Announcements',
          });
        }
      }
      if (Array.isArray(entry?.news7D)) {
        for (const n of entry.news7D) {
          const dateIso = parseNseDealDateToIso(String(n?.publishedAtUtc || '').slice(0, 10));
          if (!dateIso) continue;
          push(sym, {
            dateIso,
            kind: 'NEWS',
            title: String(n.title || '').trim(),
            source: String(n.source || 'Catalyst News').trim(),
          });
        }
      }
    }
  }

  // 2. Cached Bulk & Block deals from bulk_block_deals_30d.json (resolve BSE:<scrip> via bse_scrip_map)
  const bseMapFile = path.join(rootDir, 'data', 'research', 'bse_scrip_map.json');
  const bseMap = readJsonSafe<Record<string, string>>(bseMapFile, {}, {
    validate: (v): v is Record<string, string> => isPlainRecord(v),
  });
  const reverseBseMap = new Map<string, string>();
  for (const [sym, scrip] of Object.entries(bseMap)) {
    const cleanSym = normalizeDealSymbol(sym);
    const cleanScrip = String(scrip || '').trim();
    if (cleanSym && cleanScrip) reverseBseMap.set(cleanScrip, cleanSym);
  }

  const bulkFile = path.join(rootDir, 'data', 'research', 'bulk_block_deals_30d.json');
  const bulkStore = readJsonSafe<Partial<BulkBlockStoreFile>>(bulkFile, {}, {
    validate: (v): v is Partial<BulkBlockStoreFile> => isPlainRecord(v),
  });
  if (Array.isArray(bulkStore.deals)) {
    for (const deal of bulkStore.deals) {
      if (!deal) continue;
      let sym = normalizeDealSymbol(deal.symbol || '');
      if (sym.startsWith('BSE:')) {
        const mapped = reverseBseMap.get(sym.slice(4).trim());
        if (!mapped) continue;
        sym = mapped;
      }
      if (!sym) continue;
      const dateIso = parseNseDealDateToIso(deal.date || '');
      if (!dateIso) continue;
      push(sym, {
        dateIso,
        kind: 'BULK_BLOCK_DEAL',
        title: `${deal.dealType || 'DEAL'} ${deal.buySell || ''} · ${deal.clientName || ''}`.trim(),
        source: deal.exchange ? `${deal.exchange} Bulk/Block` : 'Bulk/Block Deals',
      });
    }
  }

  return out;
}
