import type {
  InstitutionalFootprintRecord,
  InstitutionalFootprintScanResponse,
} from '../src/types/institutionalFootprint.ts';
import { evaluateInstitutionalFootprintRecord } from './institutionalFootprintEngine.ts';
import { nsePipeline } from './nsePipeline.ts';
import { isDeliveryABCategory } from './funnelClassifier.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { loadNiftyBenchmarkCache } from './openMacroNewsEngine.ts';
import { getNiftyReturn1mPctForDate } from './niftyRelativeStrength.ts';
import { isOfficialIndianSourceLabel } from './fundamentalAudit.ts';
import { calculateMarketAlignedReturnPct } from './technicalIndicators.ts';
import { resolveVerifiedSectorLabel } from './pitAuditHelpers.ts';
import type { FundamentalProfile, SevenMetricKey } from '../src/types/trading.ts';

type FootprintFundamentalProfile = Pick<
  FundamentalProfile,
  'roePct' | 'rocePct' | 'debtToEquity' | 'interestCoverage' | 'operatingCashFlowInr' |
  'financialPeriodEnd' | 'asOfDate' | 'metricEvidence' | 'checks'
>;

export function extractOfficialFootprintFundamentals(
  profile: FootprintFundamentalProfile | null | undefined,
  asOfDate?: string
): {
  roe: number | null;
  roce: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowPositive: boolean | null;
  reportingPeriod: string | null;
  metricStatuses: Partial<Record<
    'roe' | 'roce' | 'debtToEquity' | 'interestCoverage' | 'operatingCashFlowPositive',
    'PASS' | 'FAIL' | 'BLOCKED' | 'MISSING'
  >>;
} {
  const cutoff = (asOfDate || '').trim();
  const periodCandidate = (profile?.financialPeriodEnd || profile?.asOfDate || '').trim();
  if (
    cutoff &&
    /^\d{4}-\d{2}-\d{2}$/.test(cutoff) &&
    /^\d{4}-\d{2}-\d{2}$/.test(periodCandidate) &&
    periodCandidate > cutoff
  ) {
    return {
      roe: null,
      roce: null,
      debtToEquity: null,
      interestCoverage: null,
      operatingCashFlowPositive: null,
      reportingPeriod: null,
      metricStatuses: {
        roe: 'BLOCKED',
        roce: 'BLOCKED',
        debtToEquity: 'BLOCKED',
        interestCoverage: 'BLOCKED',
        operatingCashFlowPositive: 'BLOCKED',
      },
    };
  }

  const officialMetric = (key: SevenMetricKey, rawValue: number | null) => {
    const evidence = profile?.metricEvidence?.[key];
    const check = profile?.checks?.find((item) => item.key === key);
    const officialSources = isOfficialIndianSourceLabel(evidence?.source ?? '') &&
      isOfficialIndianSourceLabel(check?.source ?? '');
    const validStatus = check?.status === 'PASS' || check?.status === 'FAIL';
    const validValue = typeof rawValue === 'number' && Number.isFinite(rawValue);
    return {
      value: officialSources && validStatus && validValue ? rawValue : null,
      status: officialSources && validStatus ? check.status : (check?.status ?? 'BLOCKED'),
    } as const;
  };
  const roeMetric = officialMetric('roePct', profile?.roePct ?? null);
  const roceMetric = officialMetric('rocePct', profile?.rocePct ?? null);
  const debtMetric = officialMetric('debtToEquity', profile?.debtToEquity ?? null);
  const interestMetric = officialMetric('interestCoverage', profile?.interestCoverage ?? null);
  const cashFlowMetric = officialMetric('operatingCashFlowInr', profile?.operatingCashFlowInr ?? null);
  const cashFlowStatus = cashFlowMetric.value === null
    ? cashFlowMetric.status
    : cashFlowMetric.value > 0
      ? cashFlowMetric.status
      : 'FAIL';
  const hasOfficialEvidence = [
    roeMetric.value,
    roceMetric.value,
    debtMetric.value,
    interestMetric.value,
    cashFlowMetric.value,
  ].some((value) => value !== null);

  return {
    roe: roeMetric.value,
    roce: roceMetric.value,
    debtToEquity: debtMetric.value,
    interestCoverage: interestMetric.value,
    operatingCashFlowPositive: cashFlowMetric.value === null ? null : cashFlowMetric.value > 0,
    reportingPeriod: hasOfficialEvidence
      ? profile?.financialPeriodEnd || profile?.asOfDate || null
      : null,
    metricStatuses: {
      roe: roeMetric.status,
      roce: roceMetric.status,
      debtToEquity: debtMetric.status,
      interestCoverage: interestMetric.status,
      operatingCashFlowPositive: cashFlowStatus,
    },
  };
}

export const DEFAULT_ALLOCATION_CHARGES_BUFFER_RATE = 0.0025; // 0.25% buffer for NSE delivery charges & slippage

export function getFootprintEligibilityReasons(
  r: InstitutionalFootprintRecord
): string[] {
  const reasons: string[] = [];
  if (r.vetoTriggered) {
    reasons.push(r.vetoReason || 'Hard risk veto triggered.');
  }
  if (r.actionableBucket === 'DISTRIBUTION_TRAP' || (r.actionableBucket !== 'EARLY_ACCUMULATION' && r.actionableBucket !== 'CONFIRMED_SWING')) {
    reasons.push(`Footprint bucket is ${r.actionableBucket}; only EARLY_ACCUMULATION or CONFIRMED_SWING qualifies.`);
  }
  if (!isDeliveryABCategory(r.deliveryEligibility.category)) {
    reasons.push(`Delivery A/B failed: ${r.deliveryEligibility.category}.`);
  }
  if (r.riskFundamentals.fundamentalCoverage.value !== 'COMPLETE') {
    reasons.push(`Fundamental coverage is ${r.riskFundamentals.fundamentalCoverage.value}; COMPLETE official coverage is required.`);
  }
  if (r.riskFundamentals.riskFundamentalsScore.value < 8) {
    reasons.push(`Official fundamentals score ${r.riskFundamentals.riskFundamentalsScore.value}/10 is below 8/10.`);
  }
  if (r.total100Score < 65) {
    reasons.push(`Footprint score ${r.total100Score}/100 is below 65.`);
  }
  if (r.riskRewardRatio < 2.0) {
    reasons.push(`Risk/Reward ${r.riskRewardRatio.toFixed(2)}:1 is below 1:2.`);
  }
  if (r.positionQuantity <= 0) {
    reasons.push('Position quantity is zero or unavailable.');
  }
  if (r.estimatedCapitalRequired <= 0) {
    reasons.push('Estimated capital requirement is zero or unavailable.');
  }
  return reasons;
}

export function selectAndAllocateFinalCandidates(
  records: InstitutionalFootprintRecord[],
  totalCapitalInr = 100000,
  maxPositions = 4,
  chargesBufferRate = DEFAULT_ALLOCATION_CHARGES_BUFFER_RATE
): InstitutionalFootprintRecord[] {
  if (!Number.isFinite(totalCapitalInr) || totalCapitalInr <= 0 || !Number.isInteger(maxPositions) || maxPositions <= 0) {
    return [];
  }
  const safeBuffer = Number.isFinite(chargesBufferRate) && chargesBufferRate >= 0 ? chargesBufferRate : 0;
  const maxSlotCapital = totalCapitalInr / maxPositions;
  const eligible = records
    .filter((r) => getFootprintEligibilityReasons(r).length === 0)
    .sort((a, b) => b.total100Score - a.total100Score);

  let remainingCapital = totalCapitalInr;
  const selected: InstitutionalFootprintRecord[] = [];
  for (const candidate of eligible) {
    if (selected.length >= maxPositions) break;
    const entryPrice = candidate.recommendedEntryZone.high;
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) continue;

    const effectiveUnitCost = entryPrice * (1 + safeBuffer);
    const slotBudget = Math.min(remainingCapital, maxSlotCapital);
    const affordableQuantity = Math.floor(slotBudget / effectiveUnitCost);
    const allocatedQuantity = Math.min(candidate.positionQuantity, affordableQuantity);
    if (allocatedQuantity <= 0) continue;

    const allocatedCapital = Number((allocatedQuantity * entryPrice).toFixed(2));
    const reservedCapital = Number((allocatedQuantity * effectiveUnitCost).toFixed(2));
    selected.push({
      ...candidate,
      positionQuantity: allocatedQuantity,
      estimatedCapitalRequired: allocatedCapital,
    });
    remainingCapital = Number((remainingCapital - reservedCapital).toFixed(2));
  }
  return selected;
}

const DEFAULT_MIN20_MEDIAN_CR = 10;
const DEFAULT_MIN60_MEDIAN_CR = 5;
const MAX_THRESHOLD_CACHE_ENTRIES = 2;
const THRESHOLD_CACHE_TTL_MS = 10 * 60_000;

function stripVerboseRationales<T>(value: T, depth = 0): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      stripVerboseRationales(value[i], depth + 1);
    }
    return value;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key === 'rationale' && typeof obj[key] === 'string') {
      if (depth <= 1) {
        const trimmed = obj[key].trim();
        obj[key] = trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
      } else {
        obj[key] = '';
      }
    } else if (key === 'calculationRationale' && typeof obj[key] === 'string') {
      obj[key] = '';
    } else if (obj[key] && typeof obj[key] === 'object') {
      stripVerboseRationales(obj[key], depth + 1);
    }
  }
  return value;
}

interface FootprintCacheEntry {
  key: string;
  asOfDate: string;
  fundRevision: number;
  min20: number;
  min60: number;
  createdAtMs: number;
  orderedRecords: InstitutionalFootprintRecord[];
}

export class InstitutionalFootprintStore {
  private thresholdCaches = new Map<string, FootprintCacheEntry>();
  private inFlightScans = new Map<string, Promise<InstitutionalFootprintScanResponse>>();

  constructor() {}

  public static buildCacheKey(
    activeDate: string,
    fundRevision: number,
    min20?: number,
    min60?: number
  ): string {
    const normMin20 = Number((min20 ?? DEFAULT_MIN20_MEDIAN_CR).toFixed(4));
    const normMin60 = Number((min60 ?? DEFAULT_MIN60_MEDIAN_CR).toFixed(4));
    return `${activeDate}:${fundRevision}:${normMin20}:${normMin60}`;
  }

  public clearCache(): void {
    this.thresholdCaches.clear();
    this.inFlightScans.clear();
  }

  private evictExpiredAndStaleEntries(activeDate: string, fundRevision: number, nowMs: number): void {
    for (const [k, entry] of this.thresholdCaches.entries()) {
      const expired = nowMs - entry.createdAtMs > THRESHOLD_CACHE_TTL_MS;
      if (expired || entry.asOfDate !== activeDate || entry.fundRevision !== fundRevision) {
        this.thresholdCaches.delete(k);
      }
    }
  }

  private buildScanResponse(
    activeDate: string,
    records: InstitutionalFootprintRecord[]
  ): InstitutionalFootprintScanResponse {
    const selectedFinalCandidates = selectAndAllocateFinalCandidates(records);
    const selectionStatusMessage =
      selectedFinalCandidates.length > 0
        ? `Selected ${selectedFinalCandidates.length} qualifying swing setup(s) (Max 4 allocated).`
        : 'NO QUALIFYING SETUP – STAY IN CASH';

    return {
      asOfDate: activeDate,
      totalAnalyzed: records.length,
      rejectedCount: records.length - selectedFinalCandidates.length,
      earlyAccumulationCount: records.filter((r) => r.actionableBucket === 'EARLY_ACCUMULATION').length,
      confirmedSwingCount: records.filter((r) => r.actionableBucket === 'CONFIRMED_SWING').length,
      distributionTrapCount: records.filter((r) => r.actionableBucket === 'DISTRIBUTION_TRAP').length,
      selectionStatusMessage,
      selectedFinalCandidates,
      records,
    };
  }

  public runScanAsync(
    forceRefresh = false,
    opts?: { min20?: number; min60?: number }
  ): Promise<InstitutionalFootprintScanResponse> {
    const meta = nsePipeline.getScreenerSessionMeta();
    const activeDate = (meta && meta.latestDate) ? String(meta.latestDate).trim() : '';
    if (!activeDate) {
      return Promise.resolve(this.runScan(forceRefresh, opts));
    }
    const fundRevision =
      typeof (nsePipeline as { getFundamentalsRevision?: () => number }).getFundamentalsRevision === 'function'
        ? nsePipeline.getFundamentalsRevision()
        : 0;
    const effMin20 = opts?.min20 ?? DEFAULT_MIN20_MEDIAN_CR;
    const effMin60 = opts?.min60 ?? DEFAULT_MIN60_MEDIAN_CR;
    const cacheKey = InstitutionalFootprintStore.buildCacheKey(
      activeDate,
      fundRevision,
      effMin20,
      effMin60
    );

    const nowMs = Date.now();
    this.evictExpiredAndStaleEntries(activeDate, fundRevision, nowMs);
    if (!forceRefresh) {
      const cached = this.thresholdCaches.get(cacheKey);
      if (cached && cached.orderedRecords.length > 0) {
        this.thresholdCaches.delete(cacheKey);
        this.thresholdCaches.set(cacheKey, cached);
        return Promise.resolve(this.buildScanResponse(activeDate, cached.orderedRecords));
      }
    }

    const existing = this.inFlightScans.get(cacheKey);
    if (existing) {
      return existing;
    }

    const task = Promise.resolve()
      .then(() => this.runScan(forceRefresh, opts))
      .finally(() => {
        if (this.inFlightScans.get(cacheKey) === task) {
          this.inFlightScans.delete(cacheKey);
        }
      });
    this.inFlightScans.set(cacheKey, task);
    return task;
  }

  public runScan(
    forceRefresh = false,
    opts?: { min20?: number; min60?: number }
  ): InstitutionalFootprintScanResponse {
    const meta = nsePipeline.getScreenerSessionMeta();
    const latestDate = (meta && meta.latestDate) ? String(meta.latestDate) : '';
    const rows = (meta && meta.rows) ? meta.rows : [];
    const activeDate: string = latestDate.trim();
    const fundRevision =
      typeof (nsePipeline as { getFundamentalsRevision?: () => number }).getFundamentalsRevision === 'function'
        ? nsePipeline.getFundamentalsRevision()
        : 0;

    if (!activeDate) {
      return {
        asOfDate: '',
        totalAnalyzed: 0,
        rejectedCount: 0,
        earlyAccumulationCount: 0,
        confirmedSwingCount: 0,
        distributionTrapCount: 0,
        selectionStatusMessage: 'WAIT_FOR_DATA – latest NSE trading session is unavailable.',
        selectedFinalCandidates: [],
        records: [],
      };
    }

    const effMin20 = opts?.min20 ?? DEFAULT_MIN20_MEDIAN_CR;
    const effMin60 = opts?.min60 ?? DEFAULT_MIN60_MEDIAN_CR;
    const cacheKey = InstitutionalFootprintStore.buildCacheKey(
      activeDate,
      fundRevision,
      effMin20,
      effMin60
    );

    const nowMs = Date.now();
    this.evictExpiredAndStaleEntries(activeDate, fundRevision, nowMs);

    const cached = !forceRefresh ? this.thresholdCaches.get(cacheKey) : undefined;
    if (cached && cached.orderedRecords.length > 0) {
      // Refresh LRU insertion order on hit
      this.thresholdCaches.delete(cacheKey);
      this.thresholdCaches.set(cacheKey, cached);
      return this.buildScanResponse(activeDate, cached.orderedRecords);
    }

    this.thresholdCaches.delete(cacheKey);

    const localCache = new Map<string, InstitutionalFootprintRecord>();

    // Resolve evidence from the same loaded EOD snapshot used by the scanner.
    const fundamentalsBySymbol = nsePipeline.getFundamentalsMap();
    const sectorReturns = nsePipeline.getSector1mReturnMap();
    const niftyCache = loadNiftyBenchmarkCache();
    const archiveAudit = nsePipeline.getCachedBhavcopyAudit();
    const validArchiveSessionDates = nsePipeline.getTradingSessionDates();
    const niftyReturn1m = niftyCache
      ? getNiftyReturn1mPctForDate({
          bars: niftyCache.bars,
          targetDate: activeDate,
          marketSessionDates: validArchiveSessionDates,
        })
      : null;
    const bulkDealSnapshot = getAllBulkBlockDeals30D({ days: 30, limit: 10000, refIso: activeDate });
    const latestBulkDealDate = bulkDealSnapshot.deals.length > 0
      ? bulkDealSnapshot.deals.reduce((max, d) => (d.date > max ? d.date : max), '')
      : null;
    const untrustedArchiveSessionDates = Array.from(new Set([
      ...(archiveAudit?.missingSessionDates ?? []),
      ...(archiveAudit?.invalidFiles ?? [])
        .map((file) => file.fileDate)
        .filter((date): date is string => Boolean(date) && validArchiveSessionDates.includes(date as string)),
    ]));
    const verifiedBulkDealsBySymbol = new Map<string, Array<{
      symbol: string;
      clientName: string;
      dealType: string;
      buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
      quantity: number;
      tradedPrice: number;
      date: string;
    }>>();
    for (const deal of bulkDealSnapshot.deals) {
      if (deal.verificationStatus !== 'VERIFIED' || deal.exchange !== 'NSE') continue;
      const dSym = deal.symbol.trim().toUpperCase();
      const list = verifiedBulkDealsBySymbol.get(dSym) ?? [];
      list.push({
        symbol: dSym,
        clientName: deal.clientName,
        dealType: deal.dealType,
        buySell: deal.buySell,
        quantity: deal.quantity,
        tradedPrice: deal.tradePrice,
        date: deal.date,
      });
      verifiedBulkDealsBySymbol.set(dSym, list);
    }

    // Analyze the complete NSE screener universe; an arbitrary 150-row cap can
    // silently omit valid candidates based on screener sort order.
    for (const row of rows) {
      const sym = row.symbol;
      const history = nsePipeline.getHistoryForSymbol(sym);
      if (!history || history.length < 21) continue;

      const fundamental = fundamentalsBySymbol.get(sym);
      const footprintFundamentals = extractOfficialFootprintFundamentals(fundamental, activeDate);
      const verifiedSector = resolveVerifiedSectorLabel({
        screenerSector: row.providerSector,
        fundamentalSector: fundamental?.providerSector,
        isIpo: row.isIpo,
      });
      const sectorKey = (verifiedSector || '').trim().toUpperCase();
      const sectorReturn = sectorKey ? sectorReturns.get(sectorKey) ?? null : null;
      const stockReturn1m = calculateMarketAlignedReturnPct(
        history,
        validArchiveSessionDates,
        activeDate,
        20
      );
      const stockRelativeStrength = stockReturn1m !== null && niftyReturn1m !== null
        ? Number((stockReturn1m - niftyReturn1m).toFixed(2))
        : null;
      const sectorRelativeStrength = sectorReturn !== null && niftyReturn1m !== null
        ? Number((sectorReturn - niftyReturn1m).toFixed(2))
        : null;
      const symUpper = sym.trim().toUpperCase();

      const record = evaluateInstitutionalFootprintRecord({
        symbol: sym,
        companyName: row.companyName || sym,
        sector: verifiedSector,
        series: row.series || 'UNKNOWN',
        history,
        fundamentals: footprintFundamentals,
        bulkDeals: verifiedBulkDealsBySymbol.get(symUpper) ?? [],
        latestBulkDealDate,
        sectorRs: sectorRelativeStrength,
        niftyRs: stockRelativeStrength,
        marketSessionDates: validArchiveSessionDates,
        untrustedArchiveSessionDates,
        asOfDate: activeDate,
        min20dMedianCr: effMin20,
        min60dMedianCr: effMin60,
      });

      if (record) {
        localCache.set(symUpper, stripVerboseRationales(record));
      }
    }

    const records = Array.from(localCache.values());
    localCache.clear();
    verifiedBulkDealsBySymbol.clear();
    records.sort((a, b) => b.total100Score - a.total100Score);

    while (this.thresholdCaches.size >= MAX_THRESHOLD_CACHE_ENTRIES) {
      const oldestKey = this.thresholdCaches.keys().next().value;
      if (!oldestKey) break;
      this.thresholdCaches.delete(oldestKey);
    }
    this.thresholdCaches.set(cacheKey, {
      key: cacheKey,
      asOfDate: activeDate,
      fundRevision,
      min20: effMin20,
      min60: effMin60,
      createdAtMs: Date.now(),
      orderedRecords: records,
    });

    return this.buildScanResponse(activeDate, records);
  }

  public getRecord(symbol: string): InstitutionalFootprintRecord | null {
    const cleanSym = symbol.trim().toUpperCase();
    const meta = nsePipeline.getScreenerSessionMeta();
    const activeDate = (meta?.latestDate || '').trim();
    const fundRevision =
      typeof (nsePipeline as { getFundamentalsRevision?: () => number }).getFundamentalsRevision === 'function'
        ? nsePipeline.getFundamentalsRevision()
        : 0;
    const defaultKey = InstitutionalFootprintStore.buildCacheKey(
      activeDate,
      fundRevision,
      DEFAULT_MIN20_MEDIAN_CR,
      DEFAULT_MIN60_MEDIAN_CR
    );
    const defaultEntry = this.thresholdCaches.get(defaultKey);
    if (defaultEntry) {
      if (Date.now() - defaultEntry.createdAtMs > THRESHOLD_CACHE_TTL_MS) {
        this.thresholdCaches.delete(defaultKey);
        return null;
      }
      return defaultEntry.orderedRecords.find((r) => r.symbol.trim().toUpperCase() === cleanSym) || null;
    }
    return null;
  }
}

export const institutionalFootprintStore = new InstitutionalFootprintStore();