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
  profile: FootprintFundamentalProfile | null | undefined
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

export function selectAndAllocateFinalCandidates(
  records: InstitutionalFootprintRecord[],
  totalCapitalInr = 100000,
  maxPositions = 4
): InstitutionalFootprintRecord[] {
  const eligible = records
    .filter((r) =>
      !r.vetoTriggered &&
      r.actionableBucket !== 'DISTRIBUTION_TRAP' &&
      (r.actionableBucket === 'EARLY_ACCUMULATION' || r.actionableBucket === 'CONFIRMED_SWING') &&
      isDeliveryABCategory(r.deliveryEligibility.category) &&
      r.riskFundamentals.fundamentalCoverage.value === 'COMPLETE' &&
      r.riskFundamentals.riskFundamentalsScore.value >= 8 &&
      r.total100Score >= 65 &&
      r.riskRewardRatio >= 2.0 &&
      r.positionQuantity > 0 &&
      r.estimatedCapitalRequired > 0
    )
    .sort((a, b) => b.total100Score - a.total100Score);

  let remainingCapital = totalCapitalInr;
  const selected: InstitutionalFootprintRecord[] = [];
  for (const candidate of eligible) {
    if (selected.length >= maxPositions) break;
    const entryPrice = candidate.recommendedEntryZone.high;
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) continue;

    const affordableQuantity = Math.floor(remainingCapital / entryPrice);
    const allocatedQuantity = Math.min(candidate.positionQuantity, affordableQuantity);
    if (allocatedQuantity <= 0) continue;

    const allocatedCapital = Number((allocatedQuantity * entryPrice).toFixed(2));
    selected.push({
      ...candidate,
      positionQuantity: allocatedQuantity,
      estimatedCapitalRequired: allocatedCapital,
    });
    remainingCapital = Number((remainingCapital - allocatedCapital).toFixed(2));
  }
  return selected;
}

const DEFAULT_MIN20_MEDIAN_CR = 10;
const DEFAULT_MIN60_MEDIAN_CR = 5;
const MAX_THRESHOLD_CACHE_ENTRIES = 4;

interface FootprintCacheEntry {
  key: string;
  asOfDate: string;
  fundRevision: number;
  min20: number;
  min60: number;
  recordsBySymbol: Map<string, InstitutionalFootprintRecord>;
  orderedRecords: InstitutionalFootprintRecord[];
}

export class InstitutionalFootprintStore {
  private thresholdCaches = new Map<string, FootprintCacheEntry>();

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

    const cached = !forceRefresh ? this.thresholdCaches.get(cacheKey) : undefined;
    if (cached && cached.orderedRecords.length > 0) {
      // Refresh LRU insertion order on hit
      this.thresholdCaches.delete(cacheKey);
      this.thresholdCaches.set(cacheKey, cached);
      return this.buildScanResponse(activeDate, cached.orderedRecords);
    }

    // Evict stale date/revision entries and keep bounded custom threshold caches under 1024MB heap limit
    for (const [k, entry] of this.thresholdCaches.entries()) {
      if (entry.asOfDate !== activeDate || entry.fundRevision !== fundRevision) {
        this.thresholdCaches.delete(k);
      }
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
    const verifiedBulkDeals = bulkDealSnapshot.deals
      .filter((deal) => deal.verificationStatus === 'VERIFIED' && deal.exchange === 'NSE')
      .map((deal) => ({
        symbol: deal.symbol,
        clientName: deal.clientName,
        dealType: deal.dealType,
        buySell: deal.buySell,
        quantity: deal.quantity,
        tradedPrice: deal.tradePrice,
        date: deal.date,
      }));

    // Analyze the complete NSE screener universe; an arbitrary 150-row cap can
    // silently omit valid candidates based on screener sort order.
    for (const row of rows) {
      const sym = row.symbol;
      const history = nsePipeline.getHistoryForSymbol(sym);
      if (!history || history.length < 21) continue;

      const fundamental = fundamentalsBySymbol.get(sym);
      const footprintFundamentals = extractOfficialFootprintFundamentals(fundamental);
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

      const record = evaluateInstitutionalFootprintRecord({
        symbol: sym,
        companyName: row.companyName || sym,
        sector: verifiedSector,
        series: row.series || 'UNKNOWN',
        history,
        fundamentals: footprintFundamentals,
        bulkDeals: verifiedBulkDeals,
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
        localCache.set(sym.trim().toUpperCase(), record);
      }
    }

    const records = Array.from(localCache.values());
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
      recordsBySymbol: localCache,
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
      return defaultEntry.recordsBySymbol.get(cleanSym) || null;
    }
    return null;
  }
}

export const institutionalFootprintStore = new InstitutionalFootprintStore();