import type {
  InstitutionalFootprintRecord,
  InstitutionalFootprintScanResponse,
} from '../src/types/institutionalFootprint.ts';
import { evaluateInstitutionalFootprintRecord } from './institutionalFootprintEngine.ts';
import { nsePipeline } from './nsePipeline.ts';
import { isDeliveryAB } from './deliveryClassifier.ts';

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
        .filter((r) => !r.vetoTriggered && isDeliveryAB(r.deliveryEligibility.category) && r.total100Score >= 65 && r.riskRewardRatio >= 2.0)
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

    // Analyze the complete NSE screener universe; an arbitrary 150-row cap can
    // silently omit valid candidates based on screener sort order.
    for (const row of rows) {
      const sym = row.symbol;
      const history = nsePipeline.getHistoryForSymbol(sym);
      if (!history || history.length < 20) continue;

      const record = evaluateInstitutionalFootprintRecord({
        symbol: sym,
        companyName: row.companyName || sym,
        series: row.series || 'UNKNOWN',
        history,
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
      .filter((r) => !r.vetoTriggered && isDeliveryAB(r.deliveryEligibility.category) && r.total100Score >= 65 && r.riskRewardRatio >= 2.0)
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