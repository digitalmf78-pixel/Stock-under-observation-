import type {
  InstitutionalFootprintRecord,
  InstitutionalFootprintScanResponse,
} from '../src/types/institutionalFootprint.ts';
import { evaluateInstitutionalFootprintRecord } from './institutionalFootprintEngine.ts';
import { nsePipeline } from './nsePipeline.ts';
import { isDeliveryAB } from './deliveryClassifier.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { loadNiftyBenchmarkCache } from './openMacroNewsEngine.ts';
import { getNiftyReturn1mPctForDate } from './niftyRelativeStrength.ts';
import { isOfficialIndianSourceLabel } from './fundamentalAudit.ts';
import type { FundamentalProfile, SevenMetricKey } from '../src/types/trading.ts';

type FootprintFundamentalProfile = Pick<
  FundamentalProfile,
  'roePct' | 'rocePct' | 'debtToEquity' | 'interestCoverage' | 'operatingCashFlowInr' |
  'financialPeriodEnd' | 'asOfDate' | 'metricEvidence'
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
} {
  const officialValue = (key: SevenMetricKey, rawValue: number | null): number | null => {
    const source = profile?.metricEvidence?.[key]?.source ?? '';
    return isOfficialIndianSourceLabel(source) &&
      typeof rawValue === 'number' &&
      Number.isFinite(rawValue)
      ? rawValue
      : null;
  };
  const roe = officialValue('roePct', profile?.roePct ?? null);
  const roce = officialValue('rocePct', profile?.rocePct ?? null);
  const debtToEquity = officialValue('debtToEquity', profile?.debtToEquity ?? null);
  const interestCoverage = officialValue('interestCoverage', profile?.interestCoverage ?? null);
  const operatingCashFlow = officialValue('operatingCashFlowInr', profile?.operatingCashFlowInr ?? null);
  const hasOfficialEvidence = [roe, roce, debtToEquity, interestCoverage, operatingCashFlow]
    .some((value) => value !== null);

  return {
    roe,
    roce,
    debtToEquity,
    interestCoverage,
    operatingCashFlowPositive: operatingCashFlow === null ? null : operatingCashFlow > 0,
    reportingPeriod: hasOfficialEvidence
      ? profile?.financialPeriodEnd || profile?.asOfDate || null
      : null,
  };
}

export class InstitutionalFootprintStore {
  private cache = new Map<string, InstitutionalFootprintRecord>();
  private lastScannedDate: string = '';

  constructor() {}

  public runScan(forceRefresh = false): InstitutionalFootprintScanResponse {
    const meta = nsePipeline.getScreenerSessionMeta();
    const latestDate = (meta && meta.latestDate) ? String(meta.latestDate) : '';
    const rows = (meta && meta.rows) ? meta.rows : [];
    const activeDate: string = latestDate.trim();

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

    if (!forceRefresh && this.lastScannedDate === activeDate && this.cache.size > 0) {
      const records = Array.from(this.cache.values());
      const selectedFinalCandidates = records
        .filter((r) =>
          !r.vetoTriggered &&
          r.actionableBucket !== 'DISTRIBUTION_TRAP' &&
          (r.actionableBucket === 'EARLY_ACCUMULATION' || r.actionableBucket === 'CONFIRMED_SWING') &&
          isDeliveryAB(r.deliveryEligibility.category) &&
          r.total100Score >= 65 &&
          r.riskRewardRatio >= 2.0 &&
          r.positionQuantity > 0 &&
          r.estimatedCapitalRequired > 0 &&
          r.estimatedCapitalRequired <= 25000
        )
        .sort((a, b) => b.total100Score - a.total100Score)
        .slice(0, 4);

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

    this.cache.clear();
    this.lastScannedDate = activeDate;

    // Resolve evidence from the same loaded EOD snapshot used by the scanner.
    const fundamentalsBySymbol = nsePipeline.getFundamentalsMap();
    const sectorReturns = nsePipeline.getSector1mReturnMap();
    const niftyCache = loadNiftyBenchmarkCache();
    const niftyReturn1m = niftyCache
      ? getNiftyReturn1mPctForDate({ bars: niftyCache.bars, targetDate: activeDate })
      : null;
    const bulkDealSnapshot = getAllBulkBlockDeals30D({ days: 30, limit: 500, refIso: activeDate });
    const verifiedBulkDeals = bulkDealSnapshot.deals
      .filter((deal) => deal.verificationStatus === 'VERIFIED' && deal.exchange === 'NSE')
      .map((deal) => ({
        symbol: deal.symbol,
        clientName: deal.clientName,
        dealType: deal.dealType,
        buySell: deal.buySell,
        quantity: deal.quantity,
        tradedPrice: deal.tradePrice,
      }));

    // Analyze the complete NSE screener universe; an arbitrary 150-row cap can
    // silently omit valid candidates based on screener sort order.
    for (const row of rows) {
      const sym = row.symbol;
      const history = nsePipeline.getHistoryForSymbol(sym);
      if (!history || history.length < 21) continue;

      const fundamental = fundamentalsBySymbol.get(sym);
      const footprintFundamentals = extractOfficialFootprintFundamentals(fundamental);
      const sectorKey = (row.providerSector || '').trim().toUpperCase();
      const sectorReturn = sectorKey ? sectorReturns.get(sectorKey) ?? null : null;
      const historyCloses = history.map((bar) => bar.close).filter((value): value is number =>
        typeof value === 'number' && Number.isFinite(value) && value > 0
      );
      let stockRelativeStrength: number | null = null;
      if (niftyReturn1m !== null && historyCloses.length >= 21) {
        const baseClose = historyCloses[Math.max(0, historyCloses.length - 21)];
        const latestClose = historyCloses[historyCloses.length - 1];
        if (baseClose > 0 && latestClose > 0) {
          const stockReturn = ((latestClose - baseClose) / baseClose) * 100;
          stockRelativeStrength = Number((stockReturn - niftyReturn1m).toFixed(2));
        }
      }
      const sectorRelativeStrength = sectorReturn !== null && niftyReturn1m !== null
        ? Number((sectorReturn - niftyReturn1m).toFixed(2))
        : null;

      const record = evaluateInstitutionalFootprintRecord({
        symbol: sym,
        companyName: row.companyName || sym,
        series: row.series || 'UNKNOWN',
        history,
        fundamentals: footprintFundamentals,
        bulkDeals: verifiedBulkDeals,
        sectorRs: sectorRelativeStrength,
        niftyRs: stockRelativeStrength,
        marketSessionDates: nsePipeline.getTradingSessionDates(),
        asOfDate: activeDate,
      });

      if (record) {
        this.cache.set(sym, record);
      }
    }

    const records = Array.from(this.cache.values());
    records.sort((a, b) => b.total100Score - a.total100Score);

    const selectedFinalCandidates = records
      .filter((r) =>
          !r.vetoTriggered &&
          r.actionableBucket !== 'DISTRIBUTION_TRAP' &&
          (r.actionableBucket === 'EARLY_ACCUMULATION' || r.actionableBucket === 'CONFIRMED_SWING') &&
          isDeliveryAB(r.deliveryEligibility.category) &&
          r.total100Score >= 65 &&
          r.riskRewardRatio >= 2.0 &&
          r.positionQuantity > 0 &&
          r.estimatedCapitalRequired > 0 &&
          r.estimatedCapitalRequired <= 25000
        )
      .sort((a, b) => b.total100Score - a.total100Score)
      .slice(0, 4);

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

  public getRecord(symbol: string): InstitutionalFootprintRecord | null {
    return this.cache.get(symbol.trim().toUpperCase()) || null;
  }
}

export const institutionalFootprintStore = new InstitutionalFootprintStore();