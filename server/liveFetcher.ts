import { TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS } from './bhavcopyHistoryRequirements.ts';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseBhavDateToIso, parseCsvLine, toNum } from './csvParser.ts';
import {
  atomicWriteFileSync,
  atomicWriteJsonSync,
  readJsonSafe,
  withFileLock,
} from './filePersistence.ts';
import type { IndianFundamentalsPayload } from './indianFundamentals.ts';
import { mergeEpsFieldProvenance } from './epsProvenance.ts';
import { normalizeUpstreamJsonError, parseJsonResponseSafe } from './safeHttpJson.ts';
import {
  getVerifiedFundamentals,
  getVerifiedFundamentalsBatch,
  isOfficialIndianSourceLabel,
  isScreenerSourceLabel,
  isYahooFundamentalSourceLabel,
} from './services/fundamentalService.ts';
import {
  hasAnyOfficialMetricEvidence,
  mergeSevenMetricsWithOfficialPreservation,
} from './fundamentalMetricMerge.ts';

import type {
  BhavcopyDataContinuityStatus,
  BhavcopyHealthReport,
  BhavcopyInvalidFileEntry,
  FundamentalCollectionStatus,
  EpsFieldProvenance,
  FundamentalMetricEvidence,
  FundamentalReportingBasis,
  MarketCapCategory,
  QuarterlyFinancialPoint,
  ResultDateStatus,
  SevenMetricKey,
  XbrlFiling,
} from '../src/types/trading.ts';

export function toIstDateIso(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function classifyMarketCap(marketCapInr: number | null | undefined): {
  marketCapCr: number | null;
  marketCapCategory: MarketCapCategory;
} {
  if (marketCapInr === null || marketCapInr === undefined || !Number.isFinite(marketCapInr) || marketCapInr <= 0) {
    return { marketCapCr: null, marketCapCategory: 'UNKNOWN' };
  }
  const marketCapCr = Math.round(marketCapInr / 1e7);
  if (marketCapCr >= 20000) return { marketCapCr, marketCapCategory: 'LARGE_CAP' };
  if (marketCapCr >= 5000) return { marketCapCr, marketCapCategory: 'MID_CAP' };
  if (marketCapCr > 0) return { marketCapCr, marketCapCategory: 'SMALL_CAP' };
  return { marketCapCr: null, marketCapCategory: 'UNKNOWN' };
}

const fxRateCache = new Map<string, { rate: number; expiresAt: number }>();

export async function getFxRateToInr(currency: string): Promise<number> {
  const curr = (currency || '').trim().toUpperCase();
  if (!curr || curr === 'INR') return 1;

  const cached = fxRateCache.get(curr);
  if (cached && Date.now() < cached.expiresAt && cached.rate > 0) {
    return cached.rate;
  }

  const pair = `${curr}INR=X`;
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(pair)}?range=5d&interval=1d`,
      { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(6000) }
    );
    if (res.ok) {
      const parsed = await parseJsonResponseSafe<{
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number };
            indicators?: { quote?: Array<{ close?: Array<number | null> }> };
          }>;
        };
      }>(res, 'Yahoo FX API');
      const entry = parsed.ok ? parsed.data?.chart?.result?.[0] : undefined;
      const metaPx = entry?.meta?.regularMarketPrice;
      const closes = (entry?.indicators?.quote?.[0]?.close ?? []).filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
      );
      const rate =
        typeof metaPx === 'number' && Number.isFinite(metaPx) && metaPx > 0
          ? metaPx
          : closes[closes.length - 1] ?? null;
      if (rate && rate > 0) {
        fxRateCache.set(curr, { rate, expiresAt: Date.now() + 60 * 60 * 1000 });
        return rate;
      }
    }
  } catch {
    // fallback handled below
  }

  if (cached && cached.rate > 0) return cached.rate;
  // Reasonable last-resort static fallbacks only if Yahoo FX endpoint fails transiently
  if (curr === 'USD') return 84.5;
  if (curr === 'EUR') return 90;
  if (curr === 'GBP') return 107;
  return 1;
}

export interface LiveFundamentalRecord {
  symbol: string;
  asOfDate: string;
  source: string;
  sourceUrl: string;
  reportingBasis?: FundamentalReportingBasis;
  financialPeriodEnd: string;
  publicationDate?: string;
  officialFilingUrl?: string;
  officialFilingSource?: string;
  bseFilingVerified?: boolean;
  bseResultStatus?: IndianFundamentalsPayload['bseResultStatus'];
  bseAttemptedAtUtc?: string;
  bseQuoteMapped?: boolean;
  bseScripCode?: string;
  bseFilingPeriod?: string;
  sources?: string[];
  providerSector: string;
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  roePct: number | null;
  rocePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowInr: number | null;
  freeCashFlowInr: number | null;
  trailingPE: number | null;
  bookValuePerShare?: number | null;
  priceToBook: number | null;
  marketCapInr: number | null;
  enterpriseValueInr: number | null;
  evToEbitda?: number | null;
  sharesOutstanding?: number | null;
  dividendYieldPct: number | null;
  profitGrowthClassification?: string;
  interestCoverageStatus?: string;
  promoterHoldingPct?: number | null;
  fiiHoldingPct?: number | null;
  diiHoldingPct?: number | null;
  mfHoldingPct?: number | null;
  promoterPledgePct?: number | null;
  isFinancingFormat?: boolean;
  publicHoldingPct?: number | null;
  epsPrev?: number | null;
  epsCurr?: number | null;
  epsPrevPeriod?: string;
  epsCurrPeriod?: string;
  epsTtmPrev?: number | null;
  epsTtmCurr?: number | null;
  epsPrevProvenance?: EpsFieldProvenance;
  epsCurrProvenance?: EpsFieldProvenance;
  epsTtmPrevProvenance?: EpsFieldProvenance;
  epsTtmCurrProvenance?: EpsFieldProvenance;
  firstTradeDateIso?: string;
  nextEarningsDate?: string;
  isEarningsDateEstimate?: boolean;
  resultDateStatus?: ResultDateStatus;
  resultDateSource?: string;
  resultDateUpdatedUtc?: string;
  quarterlyHistory?: QuarterlyFinancialPoint[];
  annualYears?: IndianFundamentalsPayload['annualYears'];
  shareholdingQuarters?: IndianFundamentalsPayload['shareholdingQuarters'];
  companyName?: string;
  instrumentType?: string;
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
  fetchedAtUtc: string;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function overridesPath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'live_fundamental_overrides.json');
}

function isPlainRecord(val: unknown): val is Record<string, LiveFundamentalRecord> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function loadLiveFundamentalOverrides(
  rootDir?: string
): Record<string, LiveFundamentalRecord> {
  return readJsonSafe<Record<string, LiveFundamentalRecord>>(
    overridesPath(rootDir),
    {},
    { validate: isPlainRecord }
  );
}

function saveLiveFundamentalOverrides(
  map: Record<string, LiveFundamentalRecord>,
  rootDir = process.cwd()
): void {
  atomicWriteJsonSync(overridesPath(rootDir), map, { pretty: true, preserveBackup: true });
}

const NON_COMPUTABLE_IC_STATUSES = new Set([
  'DEBT_FREE',
  'ZERO_INTEREST',
  'MISSING_EBIT',
  'MISSING_INTEREST',
  'UNAVAILABLE',
]);

export function isYahooOnlyOverrideRecord(
  rec: Pick<LiveFundamentalRecord, 'source' | 'sources' | 'bseFilingVerified'> | Partial<LiveFundamentalRecord>
): boolean {
  const srcs = rec.sources || [];
  const rawSource = rec.source || '';
  const hasIndianSource =
    srcs.some((s) => isScreenerSourceLabel(s) || isOfficialIndianSourceLabel(s) || s === 'TestFixture') ||
    Boolean(rec.bseFilingVerified) ||
    (!isYahooFundamentalSourceLabel(rawSource) &&
      (rawSource.toLowerCase().includes('screener') ||
        rawSource.toLowerCase().includes('nse xbrl') ||
        rawSource.toLowerCase().includes('bse official filing') ||
        rawSource.toLowerCase().includes('official result calendar')));

  if (hasIndianSource) return false;
  return (
    isYahooFundamentalSourceLabel(rawSource) ||
    srcs.some((s) => isYahooFundamentalSourceLabel(s))
  );
}

export function sanitizeInterestCoverageValue(rec: {
  interestCoverage?: number | null;
  interestCoverageStatus?: string;
  debtToEquity?: number | null;
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
}): number | null {
  const raw =
    typeof rec.interestCoverage === 'number' && Number.isFinite(rec.interestCoverage)
      ? rec.interestCoverage
      : null;
  if (raw === null) return null;

  const ev = rec.metricEvidence?.interestCoverage;
  const de =
    typeof rec.debtToEquity === 'number' && Number.isFinite(rec.debtToEquity)
      ? rec.debtToEquity
      : null;

  if (raw === 999 && (de === null || de <= 0.02) && !ev) {
    return null;
  }

  if (raw === 0) {
    const statusUpper = (rec.interestCoverageStatus || '').trim().toUpperCase();
    const evDetailUpper = (ev?.statusDetail || '').trim().toUpperCase();
    const isVerifiedComputed =
      statusUpper === 'COMPUTED' ||
      (Boolean(ev) && !NON_COMPUTABLE_IC_STATUSES.has(evDetailUpper));
    if (!isVerifiedComputed) {
      return null;
    }
  }

  return raw;
}

function isTrustedIndianSourceList(sources: string[] | undefined): boolean {
  if (!sources || sources.length === 0) return false;
  return sources.some(
    (s) => isScreenerSourceLabel(s) || isOfficialIndianSourceLabel(s)
  );
}

export function mergeFundamentalRecords(
  prev: LiveFundamentalRecord | undefined,
  next: LiveFundamentalRecord
): LiveFundamentalRecord {
  const nextCleanIc = sanitizeInterestCoverageValue(next);
  const sanitizedNext: LiveFundamentalRecord =
    nextCleanIc !== next.interestCoverage
      ? {
          ...next,
          interestCoverage: nextCleanIc,
          interestCoverageStatus:
            next.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE'
              ? 'DEBT_FREE'
              : next.interestCoverageStatus,
        }
      : next;
  if (!prev) return sanitizedNext;
  const nextIsTrusted = isTrustedIndianSourceList(sanitizedNext.sources);
  const prevCleanSources = nextIsTrusted
    ? (prev.sources || []).filter(
        (s) => !isYahooFundamentalSourceLabel(s) && s !== 'BSE (.BO)'
      )
    : prev.sources || [];
  const mergedSources = Array.from(new Set([...prevCleanSources, ...(sanitizedNext.sources || [])]));
  const prevBasis: FundamentalReportingBasis = prev.reportingBasis || 'UNKNOWN';
  const nextBasis: FundamentalReportingBasis = sanitizedNext.reportingBasis || 'UNKNOWN';
  const prevHasOfficialEvidence = hasAnyOfficialMetricEvidence(prev.metricEvidence);
  const nextHasOfficialEvidence = hasAnyOfficialMetricEvidence(sanitizedNext.metricEvidence);
  const basisCompatible =
    prevBasis === 'UNKNOWN' || nextBasis === 'UNKNOWN' || prevBasis === nextBasis;
  const effectivePrev =
    nextIsTrusted && !basisCompatible && (!prevHasOfficialEvidence || nextHasOfficialEvidence)
      ? null
      : prev;
  const effectivePrevCleanIc = effectivePrev ? sanitizeInterestCoverageValue(effectivePrev) : null;
  const isIsoDate = (v: string | undefined): boolean => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
  const prevPeriod = effectivePrev?.financialPeriodEnd;
  const bestPeriod =
    isIsoDate(next.financialPeriodEnd) &&
    (!isIsoDate(prevPeriod) || next.financialPeriodEnd >= (prevPeriod || ''))
      ? next.financialPeriodEnd
      : isIsoDate(prevPeriod)
        ? prevPeriod!
        : next.financialPeriodEnd || prevPeriod || '';
  const todayIso = toIstDateIso();
  const prevHasOfficialFutureDate = Boolean(
    prev.nextEarningsDate &&
      isIsoDate(prev.nextEarningsDate) &&
      prev.nextEarningsDate >= todayIso &&
      (prev.resultDateStatus === 'OFFICIAL' || prev.isEarningsDateEstimate === false)
  );
  const nextHasOfficialFutureDate = Boolean(
    next.nextEarningsDate &&
      isIsoDate(next.nextEarningsDate) &&
      next.nextEarningsDate >= todayIso &&
      (next.resultDateStatus === 'OFFICIAL' || next.isEarningsDateEstimate === false)
  );

  let mergedNextDate = next.nextEarningsDate || prev.nextEarningsDate;
  let mergedDateStatus: ResultDateStatus | undefined = next.resultDateStatus || prev.resultDateStatus;
  let mergedIsEst: boolean | undefined = next.isEarningsDateEstimate ?? prev.isEarningsDateEstimate;
  let mergedDateSource = next.resultDateSource || prev.resultDateSource;
  let mergedDateUpdated = next.resultDateUpdatedUtc || prev.resultDateUpdatedUtc;

  if (nextHasOfficialFutureDate) {
    mergedNextDate = next.nextEarningsDate;
    mergedDateStatus = 'OFFICIAL';
    mergedIsEst = false;
    mergedDateSource = next.resultDateSource || 'BSE/NSE Official Filing';
    mergedDateUpdated = next.resultDateUpdatedUtc || next.fetchedAtUtc || new Date().toISOString();
  } else if (prevHasOfficialFutureDate) {
    mergedNextDate = prev.nextEarningsDate;
    mergedDateStatus = 'OFFICIAL';
    mergedIsEst = false;
    mergedDateSource = prev.resultDateSource || 'BSE/NSE Official Filing';
    mergedDateUpdated = prev.resultDateUpdatedUtc || prev.fetchedAtUtc;
  } else if (next.nextEarningsDate && isIsoDate(next.nextEarningsDate)) {
    mergedNextDate = next.nextEarningsDate;
    mergedDateStatus = next.resultDateStatus || 'ESTIMATED';
    mergedIsEst = next.isEarningsDateEstimate ?? true;
    mergedDateSource = next.resultDateSource || 'Yahoo Finance Calendar';
    mergedDateUpdated = next.resultDateUpdatedUtc || next.fetchedAtUtc || new Date().toISOString();
  }

  const preservedSeven = mergeSevenMetricsWithOfficialPreservation({
    incomingValues: {
      revenueGrowthPct: sanitizedNext.revenueGrowthPct ?? null,
      profitGrowthPct: sanitizedNext.profitGrowthPct ?? null,
      roePct: sanitizedNext.roePct ?? null,
      rocePct: sanitizedNext.rocePct ?? null,
      debtToEquity:
        sanitizedNext.debtToEquity !== null &&
        sanitizedNext.debtToEquity !== undefined &&
        sanitizedNext.debtToEquity >= 0
          ? sanitizedNext.debtToEquity
          : null,
      interestCoverage: nextCleanIc,
      operatingCashFlowInr: sanitizedNext.operatingCashFlowInr ?? null,
    },
    incomingEvidence: sanitizedNext.metricEvidence,
    existingValues: {
      revenueGrowthPct: effectivePrev?.revenueGrowthPct ?? null,
      profitGrowthPct: effectivePrev?.profitGrowthPct ?? null,
      roePct: effectivePrev?.roePct ?? null,
      rocePct: effectivePrev?.rocePct ?? null,
      debtToEquity: effectivePrev?.debtToEquity ?? null,
      interestCoverage: effectivePrevCleanIc,
      operatingCashFlowInr: effectivePrev?.operatingCashFlowInr ?? null,
    },
    existingEvidence: effectivePrev?.metricEvidence,
  });

  return {
    ...(effectivePrev || {}),
    ...sanitizedNext,
    asOfDate: next.asOfDate || prev.asOfDate,
    source: next.source || prev.source,
    sourceUrl: next.sourceUrl || prev.sourceUrl,
    reportingBasis: nextBasis !== 'UNKNOWN' ? nextBasis : prevBasis,
    financialPeriodEnd: bestPeriod,
    publicationDate: next.publicationDate || prev.publicationDate,
    officialFilingUrl: next.officialFilingUrl || prev.officialFilingUrl,
    officialFilingSource: next.officialFilingSource || prev.officialFilingSource,
    bseFilingVerified: Boolean(next.bseFilingVerified || effectivePrev?.bseFilingVerified),
    bseQuoteMapped: Boolean(
      next.bseQuoteMapped || prev.bseQuoteMapped || next.bseFilingVerified || effectivePrev?.bseFilingVerified
    ),
    bseScripCode: next.bseScripCode || prev.bseScripCode,
    bseFilingPeriod: next.bseFilingPeriod || effectivePrev?.bseFilingPeriod,
    sources: mergedSources,
    providerSector: next.providerSector || prev.providerSector,
    companyName: next.companyName || prev.companyName,
    firstTradeDateIso: next.firstTradeDateIso || prev.firstTradeDateIso,
    nextEarningsDate: mergedNextDate,
    isEarningsDateEstimate: mergedIsEst,
    resultDateStatus: mergedDateStatus,
    resultDateSource: mergedDateSource,
    resultDateUpdatedUtc: mergedDateUpdated,
    quarterlyHistory:
      next.quarterlyHistory && next.quarterlyHistory.length > 0
        ? next.quarterlyHistory
        : effectivePrev?.quarterlyHistory,
    annualYears:
      next.annualYears && next.annualYears.length > 0
        ? next.annualYears
        : effectivePrev?.annualYears,
    shareholdingQuarters:
      next.shareholdingQuarters && next.shareholdingQuarters.length > 0
        ? next.shareholdingQuarters
        : effectivePrev?.shareholdingQuarters,
    revenueGrowthPct: preservedSeven.values.revenueGrowthPct,
    profitGrowthPct: preservedSeven.values.profitGrowthPct,
    profitGrowthClassification:
      next.profitGrowthClassification ?? effectivePrev?.profitGrowthClassification,
    roePct: preservedSeven.values.roePct,
    rocePct: preservedSeven.values.rocePct,
    debtToEquity: preservedSeven.values.debtToEquity,
    interestCoverage: preservedSeven.values.interestCoverage,
    interestCoverageStatus:
      preservedSeven.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE'
        ? 'DEBT_FREE'
        : sanitizedNext.interestCoverageStatus ?? effectivePrev?.interestCoverageStatus,
    operatingCashFlowInr: preservedSeven.values.operatingCashFlowInr,
    freeCashFlowInr: next.freeCashFlowInr ?? effectivePrev?.freeCashFlowInr ?? null,
    trailingPE: next.trailingPE ?? effectivePrev?.trailingPE ?? null,
    bookValuePerShare: next.bookValuePerShare ?? effectivePrev?.bookValuePerShare ?? null,
    priceToBook: next.priceToBook ?? effectivePrev?.priceToBook ?? null,
    marketCapInr: next.marketCapInr ?? prev.marketCapInr,
    enterpriseValueInr: next.enterpriseValueInr ?? effectivePrev?.enterpriseValueInr ?? null,
    evToEbitda: next.evToEbitda ?? effectivePrev?.evToEbitda ?? null,
    sharesOutstanding: next.sharesOutstanding ?? effectivePrev?.sharesOutstanding ?? null,
    dividendYieldPct: next.dividendYieldPct ?? effectivePrev?.dividendYieldPct ?? null,
    promoterHoldingPct: next.promoterHoldingPct ?? effectivePrev?.promoterHoldingPct ?? null,
    fiiHoldingPct: next.fiiHoldingPct ?? effectivePrev?.fiiHoldingPct ?? null,
    diiHoldingPct: next.diiHoldingPct ?? effectivePrev?.diiHoldingPct ?? null,
    mfHoldingPct: next.mfHoldingPct ?? effectivePrev?.mfHoldingPct ?? null,
    promoterPledgePct: next.promoterPledgePct ?? effectivePrev?.promoterPledgePct ?? null,
    isFinancingFormat: next.isFinancingFormat ?? effectivePrev?.isFinancingFormat,
    publicHoldingPct: next.publicHoldingPct ?? effectivePrev?.publicHoldingPct ?? null,
    epsPrev: next.epsPrev ?? effectivePrev?.epsPrev ?? null,
    epsCurr: next.epsCurr ?? effectivePrev?.epsCurr ?? null,
    epsPrevPeriod: next.epsPrevPeriod || effectivePrev?.epsPrevPeriod || '',
    epsCurrPeriod: next.epsCurrPeriod || effectivePrev?.epsCurrPeriod || '',
    epsTtmPrev: next.epsTtmPrev ?? effectivePrev?.epsTtmPrev ?? null,
    epsTtmCurr: next.epsTtmCurr ?? effectivePrev?.epsTtmCurr ?? null,
    epsPrevProvenance: mergeEpsFieldProvenance(
      next.epsPrev !== null && next.epsPrev !== undefined,
      next.epsPrevProvenance,
      (next.epsPrev ?? effectivePrev?.epsPrev) !== null && (next.epsPrev ?? effectivePrev?.epsPrev) !== undefined,
      effectivePrev?.epsPrevProvenance,
    ),
    epsCurrProvenance: mergeEpsFieldProvenance(
      next.epsCurr !== null && next.epsCurr !== undefined,
      next.epsCurrProvenance,
      (next.epsCurr ?? effectivePrev?.epsCurr) !== null && (next.epsCurr ?? effectivePrev?.epsCurr) !== undefined,
      effectivePrev?.epsCurrProvenance,
    ),
    epsTtmPrevProvenance: mergeEpsFieldProvenance(
      next.epsTtmPrev !== null && next.epsTtmPrev !== undefined,
      next.epsTtmPrevProvenance,
      (next.epsTtmPrev ?? effectivePrev?.epsTtmPrev) !== null && (next.epsTtmPrev ?? effectivePrev?.epsTtmPrev) !== undefined,
      effectivePrev?.epsTtmPrevProvenance,
    ),
    epsTtmCurrProvenance: mergeEpsFieldProvenance(
      next.epsTtmCurr !== null && next.epsTtmCurr !== undefined,
      next.epsTtmCurrProvenance,
      (next.epsTtmCurr ?? effectivePrev?.epsTtmCurr) !== null && (next.epsTtmCurr ?? effectivePrev?.epsTtmCurr) !== undefined,
      effectivePrev?.epsTtmCurrProvenance,
    ),
    metricEvidence: preservedSeven.metricEvidence,
    fetchedAtUtc: next.fetchedAtUtc || new Date().toISOString(),
  };
}

export async function upsertAndSaveFundamentalOverrides(
  records: LiveFundamentalRecord[],
  rootDir = process.cwd()
): Promise<number> {
  if (records.length === 0) return 0;
  const targetPath = overridesPath(rootDir);
  return withFileLock(targetPath, () => {
    const current = readJsonSafe<Record<string, LiveFundamentalRecord>>(
      targetPath,
      {},
      { validate: isPlainRecord, throwOnCorruptWithoutBackup: true }
    );
    for (const rec of records) {
      const sym = rec.symbol.trim().toUpperCase();
      if (!sym) continue;
      current[sym] = mergeFundamentalRecords(current[sym], { ...rec, symbol: sym });
    }
    saveLiveFundamentalOverrides(current, rootDir);
    return Object.keys(current).length;
  });
}

export interface LegacyOverrideSanitizationResult {
  totalOverridesBefore: number;
  totalOverridesAfter: number;
  purgedYahooCount: number;
  strippedMixedYahooSourceCount: number;
  sanitizedZeroIcCount: number;
  sanitizedSynthetic999Count: number;
  preservedValidCount: number;
  indianCacheTotal: number;
  indianCacheZeroIcSanitizedCount: number;
  applied: boolean;
}

export async function sanitizeLegacyFundamentalOverrides(options?: {
  rootDir?: string;
  apply?: boolean;
}): Promise<LegacyOverrideSanitizationResult> {
  const rootDir = options?.rootDir ?? process.cwd();
  const apply = Boolean(options?.apply);
  const ovPath = overridesPath(rootDir);
  const icCachePath = path.join(rootDir, 'data', 'research', 'indian_fundamentals_cache.json');

  const processOverrides = (): Omit<
    LegacyOverrideSanitizationResult,
    'indianCacheTotal' | 'indianCacheZeroIcSanitizedCount' | 'applied'
  > => {
    const current = readJsonSafe<Record<string, LiveFundamentalRecord>>(
      ovPath,
      {},
      { validate: isPlainRecord, throwOnCorruptWithoutBackup: true }
    );
    const totalOverridesBefore = Object.keys(current).length;
    const cleaned: Record<string, LiveFundamentalRecord> = {};
    let purgedYahooCount = 0;
    let strippedMixedYahooSourceCount = 0;
    let sanitizedZeroIcCount = 0;
    let sanitizedSynthetic999Count = 0;
    let preservedValidCount = 0;
    let changed = false;

    for (const [rawSym, rec] of Object.entries(current)) {
      if (!rec) continue;
      if (isYahooOnlyOverrideRecord(rec)) {
        purgedYahooCount += 1;
        changed = true;
        continue;
      }

      preservedValidCount += 1;
      let nextRec: LiveFundamentalRecord = rec;
      const origSources = rec.sources || [];
      const filteredSources = origSources.filter((s) => !isYahooFundamentalSourceLabel(s));
      if (filteredSources.length !== origSources.length) {
        strippedMixedYahooSourceCount += 1;
        nextRec = { ...nextRec, sources: filteredSources };
        changed = true;
      }

      const sanitizedIc = sanitizeInterestCoverageValue(nextRec);
      if (nextRec.interestCoverage !== sanitizedIc) {
        if (nextRec.interestCoverage === 0) sanitizedZeroIcCount += 1;
        else if (nextRec.interestCoverage === 999) sanitizedSynthetic999Count += 1;
        const isDebtFreeEv =
          nextRec.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE';
        nextRec = {
          ...nextRec,
          interestCoverage: sanitizedIc,
          interestCoverageStatus: isDebtFreeEv
            ? 'DEBT_FREE'
            : nextRec.interestCoverageStatus,
        };
        changed = true;
      }

      cleaned[rawSym] = nextRec;
    }

    if (apply && changed) {
      saveLiveFundamentalOverrides(cleaned, rootDir);
    }

    return {
      totalOverridesBefore,
      totalOverridesAfter: Object.keys(cleaned).length,
      purgedYahooCount,
      strippedMixedYahooSourceCount,
      sanitizedZeroIcCount,
      sanitizedSynthetic999Count,
      preservedValidCount,
    };
  };

  const ovStats =
    apply && fs.existsSync(ovPath)
      ? await withFileLock(ovPath, processOverrides)
      : processOverrides();

  const processIndianCache = (): {
    indianCacheTotal: number;
    indianCacheZeroIcSanitizedCount: number;
  } => {
    if (!fs.existsSync(icCachePath)) {
      return { indianCacheTotal: 0, indianCacheZeroIcSanitizedCount: 0 };
    }
    const cache = readJsonSafe<Record<string, LiveFundamentalRecord>>(
      icCachePath,
      {},
      { validate: isPlainRecord, throwOnCorruptWithoutBackup: true }
    );
    const cleanedCache: Record<string, LiveFundamentalRecord> = {};
    let indianCacheZeroIcSanitizedCount = 0;
    let cacheChanged = false;

    for (const [sym, rec] of Object.entries(cache)) {
      if (!rec) continue;
      let nextRec = rec;
      const sanitizedIc = sanitizeInterestCoverageValue(nextRec);
      if (nextRec.interestCoverage !== sanitizedIc) {
        if (nextRec.interestCoverage === 0) indianCacheZeroIcSanitizedCount += 1;
        const isDebtFreeEv =
          nextRec.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE';
        nextRec = {
          ...nextRec,
          interestCoverage: sanitizedIc,
          interestCoverageStatus: isDebtFreeEv
            ? 'DEBT_FREE'
            : nextRec.interestCoverageStatus,
        };
        cacheChanged = true;
      }
      cleanedCache[sym] = nextRec;
    }

    if (apply && cacheChanged) {
      atomicWriteJsonSync(icCachePath, cleanedCache, { pretty: true, preserveBackup: true });
    }

    return {
      indianCacheTotal: Object.keys(cleanedCache).length,
      indianCacheZeroIcSanitizedCount,
    };
  };

  const icStats =
    apply && fs.existsSync(icCachePath)
      ? await withFileLock(icCachePath, processIndianCache)
      : processIndianCache();

  return {
    ...ovStats,
    ...icStats,
    applied: apply,
  };
}

export function toLiveFundamentalRecord(p: IndianFundamentalsPayload): LiveFundamentalRecord {
  return {
    symbol: p.symbol,
    asOfDate: p.asOfDate,
    source: p.source,
    sourceUrl: p.sourceUrl,
    reportingBasis: p.reportingBasis,
    financialPeriodEnd: p.financialPeriodEnd,
    publicationDate: p.publicationDate,
    officialFilingUrl: p.officialFilingUrl,
    officialFilingSource: p.officialFilingSource,
    bseFilingVerified: p.bseFilingVerified,
    bseResultStatus: p.bseResultStatus,
    bseAttemptedAtUtc: p.bseAttemptedAtUtc,
    bseQuoteMapped: p.bseQuoteMapped,
    bseScripCode: p.bseScripCode,
    bseFilingPeriod: p.bseFilingPeriod,
    sources: p.sources,
    providerSector: p.providerSector,
    companyName: p.companyName,
    nextEarningsDate: p.nextEarningsDate,
    isEarningsDateEstimate: p.isEarningsDateEstimate,
    resultDateStatus: p.resultDateStatus,
    resultDateSource: p.resultDateSource,
    resultDateUpdatedUtc: p.resultDateUpdatedUtc,
    quarterlyHistory: p.quarterlyHistory,
    annualYears: p.annualYears,
    shareholdingQuarters: p.shareholdingQuarters,
    revenueGrowthPct: p.revenueGrowthPct,
    profitGrowthPct: p.profitGrowthPct,
    profitGrowthClassification: p.profitGrowthClassification,
    roePct: p.roePct,
    rocePct: p.rocePct,
    debtToEquity: p.debtToEquity,
    interestCoverage: p.interestCoverage,
    interestCoverageStatus: p.interestCoverageStatus,
    operatingCashFlowInr: p.operatingCashFlowInr,
    freeCashFlowInr: p.freeCashFlowInr,
    trailingPE: p.trailingPE,
    bookValuePerShare: p.bookValuePerShare,
    priceToBook: p.priceToBook,
    marketCapInr: p.marketCapInr,
    enterpriseValueInr: p.enterpriseValueInr,
    evToEbitda: p.evToEbitda,
    sharesOutstanding: p.sharesOutstanding,
    dividendYieldPct: p.dividendYieldPct,
    promoterHoldingPct: p.promoterHoldingPct,
    fiiHoldingPct: p.fiiHoldingPct,
    diiHoldingPct: p.diiHoldingPct,
    mfHoldingPct: p.mfHoldingPct,
    promoterPledgePct: p.promoterPledgePct,
    isFinancingFormat: p.isFinancingFormat,
    publicHoldingPct: p.publicHoldingPct,
    epsPrev: p.epsPrev,
    epsCurr: p.epsCurr,
    epsPrevPeriod: p.epsPrevPeriod,
    epsCurrPeriod: p.epsCurrPeriod,
    epsTtmPrev: p.epsTtmPrev,
    epsTtmCurr: p.epsTtmCurr,
    epsPrevProvenance: p.epsPrevProvenance,
    epsCurrProvenance: p.epsCurrProvenance,
    epsTtmPrevProvenance: p.epsTtmPrevProvenance,
    epsTtmCurrProvenance: p.epsTtmCurrProvenance,
    metricEvidence: p.metricEvidence,
    fetchedAtUtc: p.fetchedAtUtc,
  };
}

export async function fetchTrustedFundamentalsForSymbol(
  symbol: string,
  xbrlFilings?: XbrlFiling[],
  forceBseProbe = true,
  forceRefresh = false
): Promise<LiveFundamentalRecord> {
  const verified = await getVerifiedFundamentals(symbol, {
    xbrlFilings,
    forceBseProbe,
    forceRefresh,
    allowYahooSupplement: true,
  });
  if (!verified.payload) {
    throw new Error(verified.error || `No verified fundamentals found for ${symbol}`);
  }
  return toLiveFundamentalRecord(verified.payload);
}

// Backwards-compatible export alias routed through fundamentalService (Screener.in + BSE + NSE XBRL + guarded Yahoo fallback)
export const fetchYahooFundamentalsForSymbol = fetchTrustedFundamentalsForSymbol;

const EPS_ATTEMPT_CACHE = new Map<string, number>();

export async function saveSymbolFundamentalsToCache(
  symbol: string,
  xbrlFilings?: XbrlFiling[],
  forceBseProbe = true,
  options?: { isEligible?: (symbol: string) => boolean }
): Promise<{
  record: LiveFundamentalRecord | null;
  totalSavedCount: number;
  error?: string;
}> {
  const sym = symbol.trim().toUpperCase();
  if (options?.isEligible && !options.isEligible(sym)) {
    const current = loadLiveFundamentalOverrides();
    return {
      record: current[sym] ?? null,
      totalSavedCount: Object.keys(current).length,
      error: `Symbol ${sym} is not eligible for fundamental collection.`,
    };
  }
  try {
    const fresh = await fetchTrustedFundamentalsForSymbol(sym, xbrlFilings, forceBseProbe, true);
    const totalSavedCount = await upsertAndSaveFundamentalOverrides([fresh]);
    return { record: fresh, totalSavedCount };
  } catch (err) {
    const current = loadLiveFundamentalOverrides();
    return {
      record: current[sym] ?? null,
      totalSavedCount: Object.keys(current).length,
      error: normalizeUpstreamJsonError(err, 'Fundamentals API'),
    };
  }
}

export async function ensureLiveFundamentalsForSymbol(
  symbol: string,
  xbrlFilings?: XbrlFiling[],
  options?: { isEligible?: (symbol: string) => boolean }
): Promise<LiveFundamentalRecord | null> {
  const sym = symbol.trim().toUpperCase();
  const overrides = loadLiveFundamentalOverrides();
  const cached = overrides[sym];
  if (
    cached &&
    isTrustedIndianSourceList(cached.sources) &&
    cached.epsPrev !== undefined &&
    cached.epsCurr !== undefined &&
    cached.epsCurr !== null &&
    cached.epsTtmCurr !== undefined
  ) {
    return cached;
  }

  if (options?.isEligible && !options.isEligible(sym)) {
    return cached ?? null;
  }

  const lastTry = EPS_ATTEMPT_CACHE.get(sym) ?? 0;
  if (Date.now() - lastTry < 10 * 60 * 1000) {
    return cached ?? null;
  }
  EPS_ATTEMPT_CACHE.set(sym, Date.now());

  try {
    const fresh = await fetchTrustedFundamentalsForSymbol(sym, xbrlFilings, true, false);
    await upsertAndSaveFundamentalOverrides([fresh]);
    return fresh;
  } catch {
    return cached ?? null;
  }
}

export async function refreshFundamentalsBatch(
  symbols: string[],
  xbrlBySymbol?: Map<string, XbrlFiling[]>,
  forceBseProbe = false,
  options?: { isEligible?: (symbol: string) => boolean }
): Promise<{
  succeeded: string[];
  failed: Array<{ symbol: string; error: string }>;
}> {
  const normalized = symbols.map((s) => s.trim().toUpperCase()).filter(Boolean);
  const failed: Array<{ symbol: string; error: string }> = [];
  const eligibleSymbols: string[] = [];

  for (const sym of normalized) {
    if (options?.isEligible && !options.isEligible(sym)) {
      failed.push({
        symbol: sym,
        error: `Symbol ${sym} is not in Tier 1–3 or liquid Swing Radar universe.`,
      });
    } else {
      eligibleSymbols.push(sym);
    }
  }

  if (eligibleSymbols.length === 0) {
    return { succeeded: [], failed };
  }

  const batch = await getVerifiedFundamentalsBatch(eligibleSymbols, {
    xbrlBySymbol,
    forceBseProbe,
    forceRefresh: true,
    concurrency: 2,
    delayBetweenBatchesMs: 350,
    allowYahooSupplement: true,
  });

  const recordsToSave: LiveFundamentalRecord[] = [];
  for (const sym of batch.succeeded) {
    const payload = batch.results[sym]?.payload;
    if (payload) {
      recordsToSave.push(toLiveFundamentalRecord(payload));
    }
  }

  if (recordsToSave.length > 0) {
    await upsertAndSaveFundamentalOverrides(recordsToSave);
  }

  return { succeeded: batch.succeeded, failed: [...failed, ...batch.failed] };
}

function emptyBseResults() {
  return { NO_MAPPING: 0, REQUEST_FAILED: 0, NO_DATED_EPS: 0, DATED_EPS: 0, NO_CURRENT_PROBE: 0 };
}

let collectionStatus: FundamentalCollectionStatus & { bseResults: ReturnType<typeof emptyBseResults> } = {
  bseResults: emptyBseResults(),
  running: false,
  scope: '',
  total: 0,
  processed: 0,
  succeeded: 0,
  failed: 0,
  nseXbrlHits: 0,
  yahooNsHits: 0,
  bseBoHits: 0,
  currentSymbol: '',
  startedAtUtc: '',
  finishedAtUtc: '',
  lastError: null,
};

export function getCollectionJobStatus(): typeof collectionStatus {
  return { ...collectionStatus, bseResults: { ...collectionStatus.bseResults } };
}

export function startFullFundamentalCollection(
  symbols: string[],
  scope: string,
  xbrlBySymbol: Map<string, XbrlFiling[]>,
  onCheckpointReload: () => void,
  options?: { isEligible?: (symbol: string) => boolean }
): FundamentalCollectionStatus {
  if (collectionStatus.running) {
    return getCollectionJobStatus();
  }

  const targetSymbols = options?.isEligible
    ? symbols.map((s) => s.trim().toUpperCase()).filter((s) => options.isEligible!(s))
    : symbols.map((s) => s.trim().toUpperCase()).filter(Boolean);

  if (targetSymbols.length === 0) {
    return getCollectionJobStatus();
  }

  collectionStatus = {
    running: true,
    bseResults: emptyBseResults(),
    scope,
    total: targetSymbols.length,
    processed: 0,
    succeeded: 0,
    failed: 0,
    nseXbrlHits: 0,
    yahooNsHits: 0,
    bseBoHits: 0,
    currentSymbol: targetSymbols[0] || '',
    startedAtUtc: new Date().toISOString(),
    finishedAtUtc: '',
    lastError: null,
  };

  void (async () => {
    let pendingBuffer: LiveFundamentalRecord[] = [];
    const CHUNK_SIZE = 2;

    try {
      for (let i = 0; i < targetSymbols.length; i += CHUNK_SIZE) {
        const chunk = targetSymbols.slice(i, i + CHUNK_SIZE);
        collectionStatus.currentSymbol = chunk[0] || '';
        const settled = await Promise.allSettled(
          chunk.map((sym) => fetchTrustedFundamentalsForSymbol(sym, xbrlBySymbol.get(sym), true, false))
        );

        settled.forEach((res, idx) => {
          collectionStatus.processed += 1;
          if (res.status === 'fulfilled') {
            const rec = res.value;
            pendingBuffer.push(rec);
            collectionStatus.succeeded += 1;
            // Count only probes from this run. Cached fallback data is not a live BSE hit.
            const outcome = rec.bseAttemptedAtUtc && rec.bseAttemptedAtUtc >= collectionStatus.startedAtUtc
              ? rec.bseResultStatus : undefined;
            collectionStatus.bseResults[outcome ?? 'NO_CURRENT_PROBE'] += 1;
            const srcs = rec.sources || [];
            if (srcs.includes('NSE XBRL')) collectionStatus.nseXbrlHits += 1;
            if (srcs.some((s) => isScreenerSourceLabel(s))) collectionStatus.yahooNsHits += 1;
            if (outcome === 'DATED_EPS' && rec.bseFilingVerified) {
              collectionStatus.bseBoHits += 1;
            }
          } else {
            collectionStatus.failed += 1;
            collectionStatus.lastError = `${chunk[idx]}: ${normalizeUpstreamJsonError(
              res.reason,
              'Fundamentals API'
            )}`;
          }
        });

        if (pendingBuffer.length >= 20) {
          const toFlush = pendingBuffer;
          pendingBuffer = [];
          await upsertAndSaveFundamentalOverrides(toFlush);
          onCheckpointReload();
        }

        if (i + CHUNK_SIZE < targetSymbols.length) {
          await new Promise((r) => setTimeout(r, 500));
        }
      }

      if (pendingBuffer.length > 0) {
        await upsertAndSaveFundamentalOverrides(pendingBuffer);
        pendingBuffer = [];
      }
      onCheckpointReload();
    } catch (err) {
      collectionStatus.lastError = normalizeUpstreamJsonError(err, 'Fundamentals API');
    } finally {
      collectionStatus.running = false;
      collectionStatus.currentSymbol = '';
      collectionStatus.finishedAtUtc = new Date().toISOString();
    }
  })();

  return getCollectionJobStatus();
}

interface NseCalendarYear {
  holidays?: string[];
  special_sessions?: Record<string, string>;
  special_market_close_ist?: Record<string, string>;
}

export interface NseTradingCalendarData {
  holidaysByYear: Map<string, Set<string>>;
  specialSessions: Set<string>;
  specialSessionCloseUtc: Map<string, string>;
}

export function loadNseTradingCalendar(rootDir: string = process.cwd()): NseTradingCalendarData {
  const file = path.join(rootDir, 'data', 'inputs', 'nse_trading_calendar.json');
  const holidaysByYear = new Map<string, Set<string>>();
  const specialSessions = new Set<string>();
  const specialSessionCloseUtc = new Map<string, string>();
  if (!fs.existsSync(file)) {
    return { holidaysByYear, specialSessions, specialSessionCloseUtc };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      years?: Record<string, NseCalendarYear>;
    };
    for (const [year, info] of Object.entries(parsed?.years ?? {})) {
      holidaysByYear.set(
        year,
        new Set((info?.holidays ?? []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
      );
      for (const dt of Object.keys(info?.special_sessions ?? {})) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dt)) {
          specialSessions.add(dt);
          const closeIst = info?.special_market_close_ist?.[dt];
          if (typeof closeIst === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(closeIst)) {
            const closeUtc = new Date(dt + 'T' + closeIst + ':00+05:30');
            if (Number.isFinite(closeUtc.getTime())) specialSessionCloseUtc.set(dt, closeUtc.toISOString());
          }
        }
      }
    }
  } catch {
    // Fallback to weekday-only heuristic when calendar unreadable
  }
  return { holidaysByYear, specialSessions, specialSessionCloseUtc };
}

export function resolveValidatedSessionCloseUtc(
  sessionDate: string,
  validatedSessionDates: ReadonlySet<string>,
  calendar: NseTradingCalendarData
): string | null {
  if (!isValidCalendarIso(sessionDate) || !validatedSessionDates.has(sessionDate)) return null;
  if (calendar.specialSessions.has(sessionDate)) {
    return calendar.specialSessionCloseUtc.get(sessionDate) ?? null;
  }
  return new Date(sessionDate + 'T10:00:00.000Z').toISOString();
}

export function isNseTradingDay(isoDate: string, calendar?: NseTradingCalendarData): boolean {
  if (!isValidCalendarIso(isoDate)) return false;
  const cal = calendar ?? loadNseTradingCalendar();
  if (cal.specialSessions.has(isoDate)) return true;
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return false;
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const yr = isoDate.slice(0, 4);
  const yearHolidays = cal.holidaysByYear.get(yr);
  if (yearHolidays?.has(isoDate)) return false;
  return true;
}

export const REQUIRED_BHAVCOPY_COLUMNS = [
  'SYMBOL',
  'SERIES',
  'DATE1',
  'PREV_CLOSE',
  'OPEN_PRICE',
  'HIGH_PRICE',
  'LOW_PRICE',
  'CLOSE_PRICE',
  'TTL_TRD_QNTY',
  'TURNOVER_LACS',
  'DELIV_QTY',
  'DELIV_PER',
] as const;

export const DEFAULT_MIN_BHAVCOPY_ROWS = 100;
export const MAX_BHAVCOPY_FILE_BYTES = 50 * 1024 * 1024;

async function readResponseTextWithLimit(response: Response, maxBytes = MAX_BHAVCOPY_FILE_BYTES): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`Bhavcopy response exceeds ${maxBytes} byte limit (Content-Length: ${declaredLength})`);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new Error(`Bhavcopy response exceeds ${maxBytes} byte limit`);
    return buffer.toString('utf8');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(`Bhavcopy response exceeds ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), totalBytes).toString('utf8');
}

export type BhavcopyValidationErrorCode =
  | 'EMPTY'
  | 'HTML_RESPONSE'
  | 'TOO_FEW_ROWS'
  | 'MISSING_COLUMNS'
  | 'DUPLICATE_HEADER'
  | 'DUPLICATE_ROWS'
  | 'DATE_MISMATCH'
  | 'FILE_TOO_LARGE'
  | 'MALFORMED_ROWS';

export interface BhavcopyValidationResult {
  valid: boolean;
  errorCode?: BhavcopyValidationErrorCode;
  reason?: string;
  rowsCount: number;
  parsedIsoDates: string[];
  columns: string[];
}

export interface ValidatedBhavcopyFileEntry {
  dir: string;
  f: string;
  iso: string;
  rowsCount: number;
}

export interface BhavcopyArchiveAudit extends BhavcopyHealthReport {
  validFiles: ValidatedBhavcopyFileEntry[];
  validDates: string[];
  expectedTradingSessionDates: string[];
  earliestExpectedDate: string;
}

const VALIDATED_FILE_STAT_CACHE = new Map<
  string,
  {
    sig: string;
    result: BhavcopyValidationResult;
  }
>();

function isValidCalendarIso(iso: string): boolean {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === iso;
}

export function parseBhavcopyFilenameDate(filename: string): string | null {
  const m = filename.match(/^sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidCalendarIso(iso) ? iso : null;
}

function isHtmlPayload(text: string): boolean {
  const head = text.trimStart().slice(0, 8192).toLowerCase();
  if (!head) return false;
  if (head.startsWith('<')) return true;
  return (
    head.includes('<!doctype html') ||
    head.includes('<html') ||
    head.includes('<head>') ||
    head.includes('<body') ||
    head.includes('<script') ||
    head.includes('<title>')
  );
}

function isBlankOrDashNumeric(raw: string | undefined): boolean {
  const trimmed = (raw ?? '').trim().toLowerCase();
  return trimmed === '' || trimmed === '-' || trimmed === 'nan' || trimmed === 'none';
}

export function validateBhavcopyCsvText(
  text: string,
  expectedIso?: string,
  options?: { minRows?: number }
): BhavcopyValidationResult {
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);

  if (!text || text.trim().length === 0) {
    return {
      valid: false,
      errorCode: 'EMPTY',
      reason: 'Bhavcopy CSV content is empty',
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  if (isHtmlPayload(text)) {
    return {
      valid: false,
      errorCode: 'HTML_RESPONSE',
      reason: 'HTML document detected instead of NSE Bhavcopy CSV',
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return {
      valid: false,
      errorCode: 'TOO_FEW_ROWS',
      reason: `Bhavcopy CSV has only ${lines.length} non-empty line(s)`,
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  const headerRaw = lines[0].replace(/^\uFEFF/, '');
  const columns = parseCsvLine(headerRaw).map((h) => h.trim().toUpperCase());

  const headerSeen = new Set<string>();
  for (const col of columns) {
    if (!col) {
      return {
        valid: false,
        errorCode: 'MISSING_COLUMNS',
        reason: 'Blank column name in Bhavcopy CSV header',
        rowsCount: 0,
        parsedIsoDates: [],
        columns,
      };
    }
    if (headerSeen.has(col)) {
      return {
        valid: false,
        errorCode: 'DUPLICATE_HEADER',
        reason: `Duplicate column '${col}' in Bhavcopy CSV header`,
        rowsCount: 0,
        parsedIsoDates: [],
        columns,
      };
    }
    headerSeen.add(col);
  }

  const missingCols = REQUIRED_BHAVCOPY_COLUMNS.filter((col) => !headerSeen.has(col));
  if (missingCols.length > 0) {
    return {
      valid: false,
      errorCode: 'MISSING_COLUMNS',
      reason: `Required Bhavcopy columns missing: ${missingCols.join(', ')}`,
      rowsCount: 0,
      parsedIsoDates: [],
      columns,
    };
  }

  const rowsCount = lines.length - 1;
  if (rowsCount < minRows) {
    return {
      valid: false,
      errorCode: 'TOO_FEW_ROWS',
      reason: `Bhavcopy CSV row count ${rowsCount} is below minimum required ${minRows}`,
      rowsCount,
      parsedIsoDates: [],
      columns,
    };
  }

  const symIdx = columns.indexOf('SYMBOL');
  const serIdx = columns.indexOf('SERIES');
  const dateIdx = columns.indexOf('DATE1');
  const prevIdx = columns.indexOf('PREV_CLOSE');
  const openIdx = columns.indexOf('OPEN_PRICE');
  const highIdx = columns.indexOf('HIGH_PRICE');
  const lowIdx = columns.indexOf('LOW_PRICE');
  const closeIdx = columns.indexOf('CLOSE_PRICE');
  const qtyIdx = columns.indexOf('TTL_TRD_QNTY');
  const turnIdx = columns.indexOf('TURNOVER_LACS');
  const delivQtyIdx = columns.indexOf('DELIV_QTY');
  const delivPerIdx = columns.indexOf('DELIV_PER');

  const requiredMaxIdx = Math.max(
    symIdx,
    serIdx,
    dateIdx,
    prevIdx,
    openIdx,
    highIdx,
    lowIdx,
    closeIdx,
    qtyIdx,
    turnIdx,
    delivQtyIdx,
    delivPerIdx
  );

  const distinctDates = new Set<string>();
  const seenSymbolSeries = new Set<string>();
  let malformedCount = 0;
  let validNumericRows = 0;
  let validDeliveryRows = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length <= requiredMaxIdx) {
      malformedCount++;
      if (malformedCount > 5) {
        return {
          valid: false,
          errorCode: 'MALFORMED_ROWS',
          reason: `Malformed/truncated Bhavcopy CSV rows (expected >= ${requiredMaxIdx + 1} columns, got ${cols.length} on line ${i + 1})`,
          rowsCount,
          parsedIsoDates: Array.from(distinctDates).sort(),
          columns,
        };
      }
      continue;
    }

    const sym = (cols[symIdx] || '').trim().toUpperCase();
    const series = (cols[serIdx] || '').trim().toUpperCase();
    if (!sym || !series) {
      malformedCount++;
      if (malformedCount > 5) {
        return {
          valid: false,
          errorCode: 'MALFORMED_ROWS',
          reason: `Missing SYMBOL or SERIES on line ${i + 1}`,
          rowsCount,
          parsedIsoDates: Array.from(distinctDates).sort(),
          columns,
        };
      }
      continue;
    }

    if (sym === 'SYMBOL' && series === 'SERIES') {
      return {
        valid: false,
        errorCode: 'DUPLICATE_HEADER',
        reason: `Duplicate CSV header row encountered on line ${i + 1}`,
        rowsCount,
        parsedIsoDates: Array.from(distinctDates).sort(),
        columns,
      };
    }

    const symSerKey = `${sym}|${series}`;
    if (seenSymbolSeries.has(symSerKey)) {
      return {
        valid: false,
        errorCode: 'DUPLICATE_ROWS',
        reason: `Duplicate (SYMBOL, SERIES) entry '${symSerKey}' on line ${i + 1}`,
        rowsCount,
        parsedIsoDates: Array.from(distinctDates).sort(),
        columns,
      };
    }
    seenSymbolSeries.add(symSerKey);

    const parsedDate = parseBhavDateToIso(cols[dateIdx] || '');
    if (!isValidCalendarIso(parsedDate)) {
      return {
        valid: false,
        errorCode: 'DATE_MISMATCH',
        reason: `Invalid DATE1 '${(cols[dateIdx] || '').trim()}' on line ${i + 1}`,
        rowsCount,
        parsedIsoDates: Array.from(distinctDates).sort(),
        columns,
      };
    }

    if (expectedIso && parsedDate !== expectedIso) {
      return {
        valid: false,
        errorCode: 'DATE_MISMATCH',
        reason: `Internal DATE1 (${parsedDate}) mismatches filename date (${expectedIso}) on line ${i + 1}`,
        rowsCount,
        parsedIsoDates: Array.from(distinctDates).sort(),
        columns,
      };
    }

    distinctDates.add(parsedDate);
    if (distinctDates.size > 1) {
      return {
        valid: false,
        errorCode: 'DATE_MISMATCH',
        reason: `Multiple DATE1 values found inside CSV (${Array.from(distinctDates).join(', ')})`,
        rowsCount,
        parsedIsoDates: Array.from(distinctDates).sort(),
        columns,
      };
    }

    const close = toNum(cols[closeIdx]);
    const qty = toNum(cols[qtyIdx]);
    const turn = toNum(cols[turnIdx]);
    const delivPerRaw = cols[delivPerIdx];
    const delivPer = toNum(delivPerRaw);

    if (close === null || close <= 0 || qty === null || qty < 0 || turn === null || turn < 0) {
      malformedCount++;
      if (malformedCount > 5) {
        return {
          valid: false,
          errorCode: 'MALFORMED_ROWS',
          reason: `Corrupted numeric OHLCV/turnover values in Bhavcopy CSV (line ${i + 1})`,
          rowsCount,
          parsedIsoDates: Array.from(distinctDates).sort(),
          columns,
        };
      }
      continue;
    }

    if (!isBlankOrDashNumeric(delivPerRaw) && (delivPer === null || delivPer < 0 || delivPer > 100)) {
      malformedCount++;
      if (malformedCount > 5) {
        return {
          valid: false,
          errorCode: 'MALFORMED_ROWS',
          reason: `Invalid DELIV_PER '${(delivPerRaw || '').trim()}' on line ${i + 1}`,
          rowsCount,
          parsedIsoDates: Array.from(distinctDates).sort(),
          columns,
        };
      }
      continue;
    }

    validNumericRows++;
    if (delivPer !== null && (series === 'EQ' || series === 'BE' || series === 'BZ')) {
      validDeliveryRows++;
    }
  }

  const parsedIsoDates = Array.from(distinctDates).sort();
  const minValidRequired = Math.min(minRows, Math.max(10, Math.floor(minRows * 0.8)));
  if (malformedCount > 0 || validNumericRows < minValidRequired || validDeliveryRows === 0) {
    return {
      valid: false,
      errorCode: 'MALFORMED_ROWS',
      reason: `Bhavcopy CSV contains ${malformedCount} malformed rows (${validNumericRows} valid numeric rows, ${validDeliveryRows} valid EQ/BE/BZ delivery rows)`,
      rowsCount,
      parsedIsoDates,
      columns,
    };
  }

  return {
    valid: true,
    rowsCount,
    parsedIsoDates,
    columns,
  };
}

export function validateBhavcopyFile(
  filePath: string,
  expectedIso?: string,
  options?: { minRows?: number; useCache?: boolean }
): BhavcopyValidationResult {
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) {
      return {
        valid: false,
        errorCode: 'EMPTY',
        reason: 'Target path is not a regular file',
        rowsCount: 0,
        parsedIsoDates: [],
        columns: [],
      };
    }
  } catch {
    return {
      valid: false,
      errorCode: 'EMPTY',
      reason: 'Bhavcopy file does not exist',
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  if (st.size > MAX_BHAVCOPY_FILE_BYTES) {
    return {
      valid: false,
      errorCode: 'FILE_TOO_LARGE',
      reason: `Bhavcopy file exceeds ${MAX_BHAVCOPY_FILE_BYTES} byte limit (${st.size} bytes)`,
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  if (st.size === 0) {
    return {
      valid: false,
      errorCode: 'EMPTY',
      reason: 'Bhavcopy CSV file is 0 bytes',
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  const cacheKey = `${filePath}|${expectedIso ?? ''}|${minRows}`;
  const sig = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  if (options?.useCache) {
    const cached = VALIDATED_FILE_STAT_CACHE.get(cacheKey);
    if (cached && cached.sig === sig) {
      return cached.result;
    }
  }

  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    return {
      valid: false,
      errorCode: 'EMPTY',
      reason: `Failed to read Bhavcopy file: ${(err as Error).message}`,
      rowsCount: 0,
      parsedIsoDates: [],
      columns: [],
    };
  }

  const result = validateBhavcopyCsvText(content, expectedIso, { minRows });
  if (options?.useCache) {
    VALIDATED_FILE_STAT_CACHE.set(cacheKey, { sig, result });
  }
  return result;
}

function addDaysIso(iso: string, deltaDays: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function resolveLatestExpectedEodDate(
  calendar: NseTradingCalendarData,
  validDatesSet: Set<string>,
  options?: { referenceIsoDate?: string; asOfEodClosed?: boolean; now?: Date }
): string {
  let refIso = options?.referenceIsoDate;
  let includeRefDayIfTrading = options?.asOfEodClosed ?? true;

  if (!refIso || !isValidCalendarIso(refIso)) {
    const nowIst = new Date((options?.now?.getTime() ?? Date.now()) + 5.5 * 60 * 60 * 1000);
    refIso = nowIst.toISOString().slice(0, 10);
    const istMinutes = nowIst.getUTCHours() * 60 + nowIst.getUTCMinutes();
    if (options?.asOfEodClosed === undefined) {
      // NSE's delivery Bhavcopy is generally published after market close (~18:00 IST).
      // Before that window, do not count today's session as missing unless its validated
      // file is already cached. After the publication window, include today's trading session
      // so a genuinely missing EOD file is visible in the continuity audit.
      includeRefDayIfTrading = validDatesSet.has(refIso) || istMinutes >= 18 * 60;
    }
  }

  const startOffset = includeRefDayIfTrading || !isNseTradingDay(refIso, calendar) ? 0 : 1;
  for (let offset = startOffset; offset <= 20; offset++) {
    const candidate = addDaysIso(refIso, -offset);
    if (isNseTradingDay(candidate, calendar)) {
      return candidate;
    }
  }
  return '';
}

function finalizeBhavcopyArchiveAudit(params: {
  calendar: NseTradingCalendarData;
  validFiles: ValidatedBhavcopyFileEntry[];
  invalidFiles: BhavcopyInvalidFileEntry[];
  duplicateFiles: string[];
  canonicalDatesOnDisk: string[];
  filenameCount: number;
  minSessions: number;
  recentLookbackCalendarDays: number;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
}): BhavcopyArchiveAudit {
  const {
    calendar,
    validFiles,
    invalidFiles,
    duplicateFiles,
    canonicalDatesOnDisk,
    filenameCount,
    minSessions,
    recentLookbackCalendarDays,
  } = params;

  validFiles.sort((a, b) => a.iso.localeCompare(b.iso));
  const validDates = validFiles.map((x) => x.iso);
  const validDatesSet = new Set(validDates);
  const latestValidatedEodDate = validDates[validDates.length - 1] || '';

  const latestExpectedEodDate = resolveLatestExpectedEodDate(calendar, validDatesSet, {
    referenceIsoDate: params.referenceIsoDate,
    asOfEodClosed: params.asOfEodClosed,
  });

  const allCandidateDates = [...canonicalDatesOnDisk].sort();
  const earliestCandidate = validDates[0] || allCandidateDates[0] || '';

  const expectedTradingSessionDates: string[] = [];
  if (latestExpectedEodDate) {
    if (earliestCandidate && earliestCandidate <= latestExpectedEodDate) {
      let cur = earliestCandidate;
      while (cur <= latestExpectedEodDate) {
        if (isNseTradingDay(cur, calendar)) {
          expectedTradingSessionDates.push(cur);
        }
        cur = addDaysIso(cur, 1);
      }
    }

    if (expectedTradingSessionDates.length < minSessions) {
      let cursor =
        expectedTradingSessionDates[0]
          ? addDaysIso(expectedTradingSessionDates[0], -1)
          : latestExpectedEodDate;
      let guard = 0;
      while (expectedTradingSessionDates.length < minSessions && guard < minSessions * 3) {
        if (isNseTradingDay(cursor, calendar)) {
          expectedTradingSessionDates.unshift(cursor);
        }
        cursor = addDaysIso(cursor, -1);
        guard++;
      }
    }
  }

  const expectedSet = new Set(expectedTradingSessionDates);
  const missingSessionDates = expectedTradingSessionDates.filter((d) => !validDatesSet.has(d));

  const recentWindowStart = latestExpectedEodDate
    ? addDaysIso(latestExpectedEodDate, -(recentLookbackCalendarDays - 1))
    : '';
  const recentExpectedDates = recentWindowStart
    ? expectedTradingSessionDates.filter((d) => d >= recentWindowStart && d <= latestExpectedEodDate)
    : [];
  const recentMissingSessionDates = recentExpectedDates.filter((d) => !validDatesSet.has(d));
  const invalidRecentFiles = recentWindowStart
    ? invalidFiles.filter(
        (inv) =>
          inv.fileDate !== null &&
          inv.fileDate >= recentWindowStart &&
          inv.fileDate <= latestExpectedEodDate
      )
    : [];

  const unmetInvalidInExpected = invalidFiles.filter(
    (inv) => inv.fileDate !== null && expectedSet.has(inv.fileDate) && !validDatesSet.has(inv.fileDate)
  ).length;
  void unmetInvalidInExpected;

  const latestExpectedMissing =
    Boolean(latestExpectedEodDate) && !validDatesSet.has(latestExpectedEodDate);
  const recentHistoryComplete =
    validFiles.length > 0 &&
    recentExpectedDates.length > 0 &&
    recentMissingSessionDates.length === 0 &&
    invalidRecentFiles.length === 0 &&
    !latestExpectedMissing;

  let dataContinuityStatus: BhavcopyDataContinuityStatus;
  if (!recentHistoryComplete) {
    dataContinuityStatus = 'INCOMPLETE_RECENT_HISTORY';
  } else if (invalidFiles.length > 0) {
    dataContinuityStatus = 'INVALID_FILES_DETECTED';
  } else if (missingSessionDates.length > 0) {
    dataContinuityStatus = 'MISSING_HISTORICAL_SESSIONS';
  } else if (validFiles.length < minSessions) {
    dataContinuityStatus = 'INSUFFICIENT_HISTORY';
  } else {
    dataContinuityStatus = 'COMPLETE';
  }

  return {
    filenameCount,
    validatedFileCount: validFiles.length,
    expectedTradingSessionCount: expectedTradingSessionDates.length,
    missingSessionCount: missingSessionDates.length,
    invalidFileCount: invalidFiles.length,
    duplicateFileCount: duplicateFiles.length,
    latestValidatedEodDate,
    latestExpectedEodDate,
    dataContinuityStatus,
    recentHistoryComplete,
    missingSessionDates,
    recentMissingSessionDates,
    invalidFiles,
    duplicateFiles,
    validFiles,
    validDates,
    expectedTradingSessionDates,
    earliestExpectedDate: expectedTradingSessionDates[0] || earliestCandidate || '',
  };
}

export function auditBhavcopyArchiveContinuity(options?: {
  deliveryDir?: string;
  rootDir?: string;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
  minSessions?: number;
  minRows?: number;
  recentLookbackCalendarDays?: number;
  useValidationCache?: boolean;
  replayCutoff?: string;
}): BhavcopyArchiveAudit {
  const rootDir = options?.rootDir ?? process.cwd();
  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  const minSessions = Math.max(1, options?.minSessions ?? 200);
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);
  const recentLookbackCalendarDays = Math.max(7, options?.recentLookbackCalendarDays ?? 30);
  const useCache = options?.useValidationCache ?? true;

  const calendar = loadNseTradingCalendar(rootDir);
  const validFiles: ValidatedBhavcopyFileEntry[] = [];
  const invalidFiles: BhavcopyInvalidFileEntry[] = [];
  const duplicateFiles: string[] = [];
  const canonicalDatesOnDisk: string[] = [];
  const seenInternalDates = new Map<string, string>();
  let filenameCount = 0;

  if (fs.existsSync(deliveryDir)) {
    const entries = fs.readdirSync(deliveryDir).sort();
    for (const f of entries) {
      // Preserve unrelated operational files such as v8_delivery_scan_streak_state.csv
      if (!/^sec_bhavdata_full_/i.test(f)) continue;
      const fullPath = path.join(deliveryDir, f);
      let isRegularFile = false;
      try {
        isRegularFile = fs.statSync(fullPath).isFile();
      } catch {
        isRegularFile = false;
      }
      if (!isRegularFile) continue;

      const parsedIso = parseBhavcopyFilenameDate(f);
      if (parsedIso && options?.replayCutoff && parsedIso > options.replayCutoff) continue;
      filenameCount++;
      if (!parsedIso) {
        const looksDuplicate = /\(\d+\)|copy|dup|\.bak/i.test(f);
        if (looksDuplicate) {
          duplicateFiles.push(f);
        }
        invalidFiles.push({
          filename: f,
          fileDate: null,
          errorCode: looksDuplicate ? 'DUPLICATE_FILENAME' : 'INVALID_FILENAME_DATE',
          reason: looksDuplicate
            ? `Non-canonical duplicate Bhavcopy filename '${f}'`
            : `Filename '${f}' does not encode a valid DDMMYYYY calendar date`,
        });
        continue;
      }

      canonicalDatesOnDisk.push(parsedIso);
      const check = validateBhavcopyFile(fullPath, parsedIso, { minRows, useCache });
      if (!check.valid) {
        invalidFiles.push({
          filename: f,
          fileDate: parsedIso,
          errorCode: check.errorCode || 'MALFORMED_ROWS',
          reason: check.reason || 'Bhavcopy validation failed',
        });
        continue;
      }

      const internalIso = check.parsedIsoDates[0] || parsedIso;
      if (seenInternalDates.has(internalIso)) {
        duplicateFiles.push(f);
        invalidFiles.push({
          filename: f,
          fileDate: parsedIso,
          errorCode: 'DUPLICATE_DATE',
          reason: `Duplicate Bhavcopy date '${internalIso}' already provided by '${seenInternalDates.get(internalIso)}'`,
        });
        continue;
      }

      seenInternalDates.set(internalIso, f);
      validFiles.push({
        dir: deliveryDir,
        f,
        iso: parsedIso,
        rowsCount: check.rowsCount,
      });
    }
  }

  return finalizeBhavcopyArchiveAudit({
    calendar,
    validFiles,
    invalidFiles,
    duplicateFiles,
    canonicalDatesOnDisk,
    filenameCount,
    minSessions,
    recentLookbackCalendarDays,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
  });
}

export async function auditBhavcopyArchiveContinuityAsync(options?: {
  deliveryDir?: string;
  rootDir?: string;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
  minSessions?: number;
  minRows?: number;
  recentLookbackCalendarDays?: number;
  useValidationCache?: boolean;
  replayCutoff?: string;
}): Promise<BhavcopyArchiveAudit> {
  const rootDir = options?.rootDir ?? process.cwd();
  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  const minSessions = Math.max(1, options?.minSessions ?? 200);
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);
  const recentLookbackCalendarDays = Math.max(7, options?.recentLookbackCalendarDays ?? 30);
  const useCache = options?.useValidationCache ?? true;

  const calendar = loadNseTradingCalendar(rootDir);
  const validFiles: ValidatedBhavcopyFileEntry[] = [];
  const invalidFiles: BhavcopyInvalidFileEntry[] = [];
  const duplicateFiles: string[] = [];
  const canonicalDatesOnDisk: string[] = [];
  const seenInternalDates = new Map<string, string>();
  let filenameCount = 0;

  if (fs.existsSync(deliveryDir)) {
    const entries = fs.readdirSync(deliveryDir).sort();
    for (let idx = 0; idx < entries.length; idx++) {
      const f = entries[idx];
      if (!/^sec_bhavdata_full_/i.test(f)) continue;
      const fullPath = path.join(deliveryDir, f);
      let isRegularFile = false;
      try {
        isRegularFile = fs.statSync(fullPath).isFile();
      } catch {
        isRegularFile = false;
      }
      if (!isRegularFile) continue;

      const parsedIso = parseBhavcopyFilenameDate(f);
      if (parsedIso && options?.replayCutoff && parsedIso > options.replayCutoff) continue;
      filenameCount++;
      if (!parsedIso) {
        const looksDuplicate = /\(\d+\)|copy|dup|\.bak/i.test(f);
        if (looksDuplicate) {
          duplicateFiles.push(f);
        }
        invalidFiles.push({
          filename: f,
          fileDate: null,
          errorCode: looksDuplicate ? 'DUPLICATE_FILENAME' : 'INVALID_FILENAME_DATE',
          reason: looksDuplicate
            ? `Non-canonical duplicate Bhavcopy filename '${f}'`
            : `Filename '${f}' does not encode a valid DDMMYYYY calendar date`,
        });
        continue;
      }

      canonicalDatesOnDisk.push(parsedIso);
      const check = validateBhavcopyFile(fullPath, parsedIso, { minRows, useCache });
      if (!check.valid) {
        invalidFiles.push({
          filename: f,
          fileDate: parsedIso,
          errorCode: check.errorCode || 'MALFORMED_ROWS',
          reason: check.reason || 'Bhavcopy validation failed',
        });
      } else {
        const internalIso = check.parsedIsoDates[0] || parsedIso;
        if (seenInternalDates.has(internalIso)) {
          duplicateFiles.push(f);
          invalidFiles.push({
            filename: f,
            fileDate: parsedIso,
            errorCode: 'DUPLICATE_DATE',
            reason: `Duplicate Bhavcopy date '${internalIso}' already provided by '${seenInternalDates.get(internalIso)}'`,
          });
        } else {
          seenInternalDates.set(internalIso, f);
          validFiles.push({
            dir: deliveryDir,
            f,
            iso: parsedIso,
            rowsCount: check.rowsCount,
          });
        }
      }

      if (filenameCount % 10 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
  }

  return finalizeBhavcopyArchiveAudit({
    calendar,
    validFiles,
    invalidFiles,
    duplicateFiles,
    canonicalDatesOnDisk,
    filenameCount,
    minSessions,
    recentLookbackCalendarDays,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
  });
}

export function pruneBhavcopyArchiveToLatestSessions(options?: {
  deliveryDir?: string;
  rootDir?: string;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
  targetSessions?: number;
  /** Test seam for exercising filesystem deletion failures deterministically. */
  unlinkFile?: (filePath: string) => void;
}): { pruned: boolean; reason: string; retainedSessions: number; removedFiles: string[] } {
  const rootDir = options?.rootDir ?? process.cwd();
  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  const targetSessions = Math.max(1, options?.targetSessions ?? TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS);
  const audit = auditBhavcopyArchiveContinuity({
    rootDir,
    deliveryDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions: targetSessions,
    recentLookbackCalendarDays: 30,
    useValidationCache: false,
  });
  const latestWindow = audit.expectedTradingSessionDates.slice(-targetSessions);
  const validDates = new Set(audit.validDates);
  const windowIsComplete =
    latestWindow.length === targetSessions &&
    latestWindow.every((iso) => validDates.has(iso)) &&
    audit.latestExpectedEodDate === audit.latestValidatedEodDate &&
    audit.recentHistoryComplete;

  if (!windowIsComplete) {
    return {
      pruned: false,
      reason: `Retention skipped: latest ${targetSessions} consecutive validated sessions are not complete (validated=${audit.validatedFileCount}, missing=${audit.missingSessionCount}, recentComplete=${audit.recentHistoryComplete}).`,
      retainedSessions: audit.validatedFileCount,
      removedFiles: [],
    };
  }

  const oldestRetainedDate = latestWindow[0]!;
  const removedFiles: string[] = [];
  const failedFiles: string[] = [];
  const unlinkFile = options?.unlinkFile ?? ((filePath: string) => fs.unlinkSync(filePath));
  if (fs.existsSync(deliveryDir)) {
    for (const filename of fs.readdirSync(deliveryDir)) {
      const fileDate = parseBhavcopyFilenameDate(filename);
      if (!fileDate || fileDate >= oldestRetainedDate) continue;
      const fullPath = path.join(deliveryDir, filename);
      try {
        if (!fs.statSync(fullPath).isFile()) {
          failedFiles.push(filename);
          continue;
        }
        unlinkFile(fullPath);
        removedFiles.push(filename);
      } catch {
        // Ignore a concurrent removal, but never report success while a stale path remains.
        if (fs.existsSync(fullPath)) failedFiles.push(filename);
      }
    }
  }

  const remainingOldFiles = fs.existsSync(deliveryDir)
    ? fs.readdirSync(deliveryDir).filter((filename) => {
        const fileDate = parseBhavcopyFilenameDate(filename);
        return fileDate !== null && fileDate < oldestRetainedDate;
      })
    : [];
  const postAudit = auditBhavcopyArchiveContinuity({
    rootDir,
    deliveryDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions: targetSessions,
    recentLookbackCalendarDays: 30,
    useValidationCache: false,
  });
  const retainedSessions = postAudit.validatedFileCount;
  const retentionComplete =
    failedFiles.length === 0 &&
    remainingOldFiles.length === 0 &&
    retainedSessions === targetSessions &&
    postAudit.recentHistoryComplete;

  if (!retentionComplete) {
    const unresolved = Array.from(new Set([...failedFiles, ...remainingOldFiles])).sort();
    return {
      pruned: false,
      reason: `Retention incomplete after deletion attempt: expected exactly ${targetSessions} validated sessions; retained ${retainedSessions}; unresolved old paths: ${unresolved.slice(0, 10).join(', ') || 'none'}.`,
      retainedSessions,
      removedFiles: removedFiles.sort(),
    };
  }

  return {
    pruned: true,
    reason: `Retained the latest ${targetSessions} consecutive validated NSE sessions from ${oldestRetainedDate} through ${postAudit.latestValidatedEodDate}.`,
    retainedSessions,
    removedFiles: removedFiles.sort(),
  };
}

export function getCachedBhavcopyDates(
  deliveryDir?: string,
  options?: { minRows?: number; useValidationCache?: boolean }
): string[] {
  const dir = deliveryDir ?? path.join(process.cwd(), 'data', 'cache', 'delivery');
  if (!fs.existsSync(dir)) return [];
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);
  const useCache = options?.useValidationCache ?? true;

  const dates: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    const iso = parseBhavcopyFilenameDate(f);
    if (!iso) continue;
    const fullPath = path.join(dir, f);
    const validation = validateBhavcopyFile(fullPath, iso, { minRows, useCache });
    if (validation.valid) {
      dates.push(iso);
    }
  }
  return Array.from(new Set(dates)).sort();
}

export async function downloadAndValidateBhavcopyForDate(
  iso: string,
  deliveryDir: string,
  options?: { minRows?: number; fetchImpl?: typeof fetch }
): Promise<{
  status: 'DOWNLOADED' | 'REPAIRED' | 'ALREADY_CACHED' | 'UNAVAILABLE';
  filePath: string;
  filename: string;
  rowsCount?: number;
  hadInvalidExistingFile?: boolean;
  error?: string;
}> {
  if (!isValidCalendarIso(iso)) {
    return {
      status: 'UNAVAILABLE',
      filePath: path.join(deliveryDir, `sec_bhavdata_full_invalid.csv`),
      filename: '',
      error: `Invalid ISO trading date '${iso}'`,
    };
  }

  const [yyyy, mm, dd] = iso.split('-');
  const token = `${dd}${mm}${yyyy}`;
  const filename = `sec_bhavdata_full_${token}.csv`;
  const filePath = path.join(deliveryDir, filename);
  const minRows = Math.max(1, options?.minRows ?? DEFAULT_MIN_BHAVCOPY_ROWS);

  const existedBefore = fs.existsSync(filePath);
  if (existedBefore) {
    const existingValidation = validateBhavcopyFile(filePath, iso, { minRows, useCache: false });
    if (existingValidation.valid) {
      // Never overwrite or delete already-valid cached historical Bhavcopy files
      return {
        status: 'ALREADY_CACHED',
        filePath,
        filename,
        rowsCount: existingValidation.rowsCount,
      };
    }
  }

  fs.mkdirSync(deliveryDir, { recursive: true });
  const headers = {
    'User-Agent': UA,
    Accept: 'text/csv,text/plain,*/*',
    Referer: 'https://www.nseindia.com/all-reports',
  };
  const failures: string[] = [];
  for (const host of ['nsearchives.nseindia.com', 'archives.nseindia.com']) {
    const url = `https://${host}/products/content/${filename}`;
    try {
      let statusCode = 0;
      let text = '';
      if (options?.fetchImpl) {
        const res = await options.fetchImpl(url, {
          headers,
          signal: AbortSignal.timeout(12000),
        });
        statusCode = res.status;
        if (res.ok) {
          text = await readResponseTextWithLimit(res);
        }
      } else {
        try {
          const ipv4Res = await fetchTextIpv4Http1(url, headers, 12000, MAX_BHAVCOPY_FILE_BYTES);
          statusCode = ipv4Res.status;
          text = ipv4Res.text;
        } catch {
          const res = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(12000),
          });
          statusCode = res.status;
          if (res.ok) {
            text = await readResponseTextWithLimit(res);
          }
        }
      }

      if (statusCode < 200 || statusCode >= 300) {
        failures.push(`${host} HTTP ${statusCode}`);
        continue;
      }
      const validation = validateBhavcopyCsvText(text, iso, { minRows });
      if (!validation.valid) {
        failures.push(`${host} ${validation.errorCode || 'INVALID_CSV'}`);
        continue;
      }
      atomicWriteFileSync(filePath, text);
      return {
        status: existedBefore ? 'REPAIRED' : 'DOWNLOADED',
        filePath, filename, rowsCount: validation.rowsCount, hadInvalidExistingFile: existedBefore,
      };
    } catch (err) {
      failures.push(`${host} ${(err as Error).message}`);
    }
  }
  return {
    status: 'UNAVAILABLE', filePath, filename, hadInvalidExistingFile: existedBefore,
    error: `${iso}: ${failures.join(' | ')}`,
  };
}

function fetchTextIpv4Http1(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 12000,
  maxBytes = MAX_BHAVCOPY_FILE_BYTES
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        family: 4,
        headers: {
          ...headers,
          'Accept-Encoding': 'gzip, deflate',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const declaredLength = Number(res.headers['content-length'] || 0);
        if (declaredLength > maxBytes) {
          res.destroy(new Error(`Bhavcopy response exceeds ${maxBytes} byte limit`));
          reject(new Error(`Bhavcopy response exceeds ${maxBytes} byte limit`));
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            res.destroy(new Error(`Bhavcopy response exceeds ${maxBytes} byte limit`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            let decoded: Buffer = rawBuf;
            if (enc.includes('gzip')) {
              decoded = zlib.gunzipSync(rawBuf, { maxOutputLength: maxBytes });
            } else if (enc.includes('deflate')) {
              decoded = zlib.inflateSync(rawBuf, { maxOutputLength: maxBytes });
            }
            if (decoded.byteLength > maxBytes) {
              reject(new Error(`Bhavcopy response exceeds ${maxBytes} byte limit after decompression`));
              return;
            }
            resolve({
              status: res.statusCode ?? 0,
              text: decoded.toString('utf-8'),
            });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

export async function fetchNseBhavcopyForDate(
  targetIsoDate?: string,
  options?: {
    deliveryDir?: string;
    rootDir?: string;
    minRows?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  status: 'DOWNLOADED' | 'REPAIRED' | 'ALREADY_CACHED' | 'UNAVAILABLE';
  date: string;
  filePath?: string;
  rowsCount?: number;
  message: string;
}> {
  const rootDir = options?.rootDir ?? process.cwd();
  const calendar = loadNseTradingCalendar(rootDir);
  const candidates: string[] = [];
  if (targetIsoDate && isValidCalendarIso(targetIsoDate)) {
    candidates.push(targetIsoDate);
  } else {
    const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    for (let offset = 0; offset < 7; offset++) {
      const d = new Date(nowIst.getTime() - offset * 24 * 60 * 60 * 1000);
      const iso = d.toISOString().slice(0, 10);
      if (!isNseTradingDay(iso, calendar)) continue;
      candidates.push(iso);
    }
  }

  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  fs.mkdirSync(deliveryDir, { recursive: true });

  const errors: string[] = [];

  for (const iso of candidates) {
    const res = await downloadAndValidateBhavcopyForDate(iso, deliveryDir, {
      minRows: options?.minRows,
      fetchImpl: options?.fetchImpl,
    });
    if (res.status === 'ALREADY_CACHED') {
      return {
        status: 'ALREADY_CACHED',
        date: iso,
        filePath: res.filename,
        rowsCount: res.rowsCount,
        message: `Latest available NSE Bhavcopy (${iso}) is validated and cached locally.`,
      };
    }
    if (res.status === 'DOWNLOADED' || res.status === 'REPAIRED') {
      return {
        status: res.status,
        date: iso,
        filePath: res.filename,
        rowsCount: res.rowsCount,
        message:
          res.status === 'REPAIRED'
            ? `Repaired invalid NSE Bhavcopy for ${iso} (${res.rowsCount} rows).`
            : `Downloaded and validated NSE Bhavcopy for ${iso} (${res.rowsCount} rows).`,
      };
    }
    if (res.error) errors.push(res.error);
  }

  return {
    status: 'UNAVAILABLE',
    date: candidates[0] || '',
    message: `No newer NSE Bhavcopy available yet (${errors.join(' | ') || 'no trading days matched'}).`,
  };
}

export async function backfillNseBhavcopiesToMinSessions(options?: {
  minSessions?: number;
  targetSessions?: number;
  maxLookbackCalendarDays?: number;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
  concurrency?: number;
  deliveryDir?: string;
  rootDir?: string;
  minRows?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  initialCachedCount: number;
  finalCachedCount: number;
  downloadedDates: string[];
  repairedDates: string[];
  unavailableDates: string[];
  meetsMinSessions: boolean;
  minSessions: number;
  audit: BhavcopyArchiveAudit;
  message: string;
}> {
  const minSessions = Math.max(1, options?.minSessions ?? TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS);
  const targetSessions = Math.max(minSessions, options?.targetSessions ?? TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS);
  const maxLookback = Math.max(minSessions, options?.maxLookbackCalendarDays ?? 400);
  const concurrency = Math.min(8, Math.max(1, options?.concurrency ?? 5));
  const rootDir = options?.rootDir ?? process.cwd();
  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  fs.mkdirSync(deliveryDir, { recursive: true });

  const initialAudit = await auditBhavcopyArchiveContinuityAsync({
    deliveryDir,
    rootDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions,
    minRows: options?.minRows,
    useValidationCache: false,
  });

  const initialCachedCount = initialAudit.validatedFileCount;
  const calendar = loadNseTradingCalendar(rootDir);

  // Never short-circuit merely on file count > 221: inspect all missing calendar gaps,
  // invalid cached files, and missing recent 30D sessions first.
  const repairAndGapDates = new Set<string>(initialAudit.missingSessionDates);
  for (const inv of initialAudit.invalidFiles) {
    if (inv.fileDate && isNseTradingDay(inv.fileDate, calendar)) {
      repairAndGapDates.add(inv.fileDate);
    }
  }

  const orderedTargets = Array.from(repairAndGapDates).sort((a, b) => b.localeCompare(a));

  if (initialCachedCount < targetSessions) {
    const existingSet = new Set(initialAudit.validDates);
    const refIso =
      initialAudit.latestExpectedEodDate || options?.referenceIsoDate || toIstDateIso();
    const refMs = Date.parse(`${refIso}T00:00:00Z`);
    const neededAdditional = targetSessions - initialCachedCount;
    let queuedHistorical = 0;

    for (let offset = 0; offset <= maxLookback && queuedHistorical < neededAdditional; offset++) {
      const iso = new Date(refMs - offset * 86_400_000).toISOString().slice(0, 10);
      if (!isNseTradingDay(iso, calendar)) continue;
      if (!existingSet.has(iso) && !repairAndGapDates.has(iso)) {
        orderedTargets.push(iso);
        repairAndGapDates.add(iso);
        queuedHistorical++;
      }
    }
  }

  if (orderedTargets.length === 0 && initialCachedCount >= targetSessions) {
    return {
      initialCachedCount,
      finalCachedCount: initialCachedCount,
      downloadedDates: [],
      repairedDates: [],
      unavailableDates: [],
      meetsMinSessions: initialCachedCount >= minSessions,
      minSessions,
      audit: initialAudit,
      message: `Local Bhavcopy archive validated ${initialCachedCount} continuous NSE sessions (>= ${minSessions}).`,
    };
  }

  const downloadedDates: string[] = [];
  const repairedDates: string[] = [];
  const unavailableDates: string[] = [];

  for (let i = 0; i < orderedTargets.length; i += concurrency) {
    const batch = orderedTargets.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map(async (iso) => ({
        iso,
        res: await downloadAndValidateBhavcopyForDate(iso, deliveryDir, {
          minRows: options?.minRows,
          fetchImpl: options?.fetchImpl,
        }),
      }))
    );

    for (const item of settled) {
      if (item.res.status === 'DOWNLOADED') {
        downloadedDates.push(item.iso);
      } else if (item.res.status === 'REPAIRED') {
        downloadedDates.push(item.iso);
        repairedDates.push(item.iso);
      } else if (item.res.status === 'UNAVAILABLE') {
        unavailableDates.push(item.iso);
      }
    }

    if (i + batch.length < orderedTargets.length) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  downloadedDates.sort();
  repairedDates.sort();
  unavailableDates.sort();

  const finalAudit = await auditBhavcopyArchiveContinuityAsync({
    deliveryDir,
    rootDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions,
    minRows: options?.minRows,
    useValidationCache: false,
  });
  const finalCachedCount = finalAudit.validatedFileCount;

  return {
    initialCachedCount,
    finalCachedCount,
    downloadedDates,
    repairedDates,
    unavailableDates,
    meetsMinSessions: finalCachedCount >= minSessions,
    minSessions,
    audit: finalAudit,
    message:
      downloadedDates.length > 0
        ? `Validated/fetched ${downloadedDates.length} NSE Bhavcopy session(s) (${repairedDates.length} repaired, ${unavailableDates.length} unavailable). Validated sessions: ${finalCachedCount}.`
        : `Validated ${finalCachedCount} NSE Bhavcopy sessions (missing=${finalAudit.missingSessionCount}, invalid=${finalAudit.invalidFileCount}).`,
  };
}

export async function syncLatestBhavcopiesCatchup(
  lookbackCalendarDays = 30,
  options?: {
    deliveryDir?: string;
    rootDir?: string;
    referenceIsoDate?: string;
    asOfEodClosed?: boolean;
    minSessions?: number;
    minRows?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  downloadedDates: string[];
  repairedDates: string[];
  unavailableDates: string[];
  downloadErrors?: string[];
  latestCachedDate: string;
  latestExpectedEodDate: string;
  todayIstIso: string;
  todayPublishedYet: boolean;
  checkedDates: string[];
  audit: BhavcopyArchiveAudit;
  message: string;
}> {
  const rootDir = options?.rootDir ?? process.cwd();
  const deliveryDir = options?.deliveryDir ?? path.join(rootDir, 'data', 'cache', 'delivery');
  fs.mkdirSync(deliveryDir, { recursive: true });

  const calendar = loadNseTradingCalendar(rootDir);
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayIstIso =
    options?.referenceIsoDate && isValidCalendarIso(options.referenceIsoDate)
      ? options.referenceIsoDate
      : nowIst.toISOString().slice(0, 10);

  const preAudit = await auditBhavcopyArchiveContinuityAsync({
    deliveryDir,
    rootDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions: options?.minSessions ?? 1,
    minRows: options?.minRows,
    recentLookbackCalendarDays: Math.max(30, lookbackCalendarDays),
    useValidationCache: false,
  });

  // Check trading sessions in the lookback window PLUS any historical missing/invalid dates across the archive
  const effectiveLookback = Math.max(30, lookbackCalendarDays);
  const candidateSet = new Set<string>(preAudit.missingSessionDates);
  for (const inv of preAudit.invalidFiles) {
    if (inv.fileDate && isNseTradingDay(inv.fileDate, calendar)) {
      candidateSet.add(inv.fileDate);
    }
  }
  for (let offset = effectiveLookback; offset >= 0; offset--) {
    const iso = addDaysIso(todayIstIso, -offset);
    if (!isNseTradingDay(iso, calendar)) continue;
    candidateSet.add(iso);
  }
  const candidates = Array.from(candidateSet).sort();

  const downloadedDates: string[] = [];
  const repairedDates: string[] = [];
  const unavailableDates: string[] = [];
  const downloadErrors: string[] = [];
  const checkedDates: string[] = [];
  let todayPublishedYet = false;

  for (const iso of candidates) {
    checkedDates.push(iso);
    const res = await downloadAndValidateBhavcopyForDate(iso, deliveryDir, {
      minRows: options?.minRows,
      fetchImpl: options?.fetchImpl,
    });
    if (res.status === 'ALREADY_CACHED') {
      if (iso === todayIstIso) todayPublishedYet = true;
      continue;
    }
    if (res.status === 'DOWNLOADED') {
      downloadedDates.push(iso);
      if (iso === todayIstIso) todayPublishedYet = true;
    } else if (res.status === 'REPAIRED') {
      downloadedDates.push(iso);
      repairedDates.push(iso);
      if (iso === todayIstIso) todayPublishedYet = true;
    } else if (res.status === 'UNAVAILABLE') {
      unavailableDates.push(iso);
      if (res.error) downloadErrors.push(res.error);
    }
  }

  const postAudit = await auditBhavcopyArchiveContinuityAsync({
    deliveryDir,
    rootDir,
    referenceIsoDate: options?.referenceIsoDate,
    asOfEodClosed: options?.asOfEodClosed,
    minSessions: options?.minSessions ?? 1,
    minRows: options?.minRows,
    recentLookbackCalendarDays: Math.max(30, lookbackCalendarDays),
    useValidationCache: false,
  });

  const latestCachedDate = postAudit.latestValidatedEodDate;
  const isTradingToday = isNseTradingDay(todayIstIso, calendar);
  const pendingNote =
    isTradingToday && !todayPublishedYet && latestCachedDate < todayIstIso
      ? ` (Note: Today's ${todayIstIso} Bhavcopy is published by NSE after market close ~18:00 IST)`
      : '';

  const message =
    downloadedDates.length > 0
      ? `Synced ${downloadedDates.length} Bhavcopy session(s): ${downloadedDates.join(', ')}${
          repairedDates.length > 0 ? ` (${repairedDates.length} repaired)` : ''
        }. Latest validated EOD: ${latestCachedDate}.${pendingNote}`
      : `Scanner synced to latest validated NSE Bhavcopy (${latestCachedDate}). Continuity: ${postAudit.dataContinuityStatus}.${pendingNote}`;

  return {
    downloadedDates,
    repairedDates,
    unavailableDates,
    downloadErrors,
    latestCachedDate,
    latestExpectedEodDate: postAudit.latestExpectedEodDate,
    todayIstIso,
    todayPublishedYet,
    checkedDates,
    audit: postAudit,
    message,
  };
}
