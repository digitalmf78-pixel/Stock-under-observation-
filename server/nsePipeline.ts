import fs from 'node:fs';
import { calculateRewardRiskRatio } from './rewardRisk.ts';
import path from 'node:path';
import { parseBhavDateToIso, parseCsvLine, parseCsvRecords, toNum } from './csvParser.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { getCachedCatalystSidecar, type CatalystSidecarItem, type CatalystSidecarFreshness } from './catalystSidecar.ts';
import {
  auditBhavcopyArchiveContinuity,
  auditBhavcopyArchiveContinuityAsync,
  classifyMarketCap,
  isNseTradingDay,
  isYahooOnlyOverrideRecord,
  loadNseTradingCalendar,
  resolveValidatedSessionCloseUtc,
  loadLiveFundamentalOverrides,
  sanitizeInterestCoverageValue,
  toIstDateIso,
  type BhavcopyArchiveAudit,
} from './liveFetcher.ts';
import { loadIndianFundamentalsCache } from './indianFundamentals.ts';
import {
  hasAnyOfficialMetricEvidence,
  mergeSevenMetricsWithOfficialPreservation,
} from './fundamentalMetricMerge.ts';
import { mergeEpsFieldProvenance, mergeQuarterlyEpsPair } from './epsProvenance.ts';
import { sortNseXbrlFilings } from './fundamentalXbrlCache.ts';
import {
  evaluateTurnaroundTopConfirmation,
  hasAutomaticTurnaroundTopEligibility,
  evaluateUTurnConfirmation,
  type TurnaroundTopOptions,
  type UTurnOptions,
} from './uturn.ts';
import {
  calculateMarketBreadth,
  calculateSectorBreadth,
  calculateSectorDeliveryTrendMetrics,
  deduplicateBreadthRows,
} from './breadthCalculator.ts';
import {
  calculateEmaSeries,
  calculateLatestWilderRsi,
  calculateMarketAlignedAvgTurnover20DCr,
  calculateMarketAlignedLatestRvol,
  selectTradedPriceBarsForSeries,
  selectMarketVolumeRowsForSeries,
  selectMarketTurnoverRowsForSeries,
  calculateMarketAlignedRvolSeries,
  calculateUpDownVolumeRatio10D,
  calculateMarketAlignedReturnPct,
  calculateWilderRsiSeries,
  calculatePriceEmaSignals,
  type PriceEmaSignalTag,
  type NumericInput,
} from './technicalIndicators.ts';
import {
  classifySwingTier,
  computeFunnelTierCounts,
  computeSequentialFunnelMetrics,
  isDeliveryABCategory,
  isDelivQtyExpanding,
  isHighRvolEvidence,
  resolveRvolBandFromEvidence,
  isValidatedDeliveryAB,
  resolveValidatedDeliveryCategory,
  resolveEffectiveSwingTier,
} from './funnelClassifier.ts';
import {
  CONFLICT_SERIES_TOKEN,
  buildSeriesDeliveryTimeline,
  computeAverageDelivery5D,
  computeDeliveryCategoryAtSlice,
  computeDeliveryQuantityRatio,
  computeDynamicDeliveryStreak,
  describeSeriesDeliveryContext,
  computeMarketSectorAlignment,
  evaluateAccumulationBreakoutStage,
  evaluateDeliveryQuantityRatio,
  evaluatePostMortemDiagnostics,
  isSmeSeries,
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
  normalizeSeriesCode,
} from './deliveryClassifier.ts';
import {
  auditSevenMetricProfile,
  classifyFundamentalFreshness,
  DEFAULT_MAX_DATA_AGE_DAYS,
  isOfficialIndianSourceLabel,
  isScreenerSourceLabel,
  isYahooFundamentalSourceLabel,
} from './fundamentalAudit.ts';
import {
  computeNiftyRelativeStrengthForHistory,
  getNiftyReturn1mPctForDate,
  type NiftyBenchmarkBar,
} from './niftyRelativeStrength.ts';
import { loadNiftyBenchmarkCache, getOpenMacroAndNewsDashboard } from './openMacroNewsEngine.ts';
import {
  computeSwingRadarSummary,
  type SwingRadarValuationFilter,
} from './swingRadarEngine.ts';
import {
  computeHistoricalCatalystWinRate,
  computeVolumeDryUpAndTightRange,
  type HistoricalCatalystEvent,
} from '../src/utils/noChaseWaveRadar.ts';
import {
  computeCandleClv,
  computeInstShareholdingDelta,
  computeOhlcRangeRatio10to40,
  resolveVerifiedSectorLabel,
  type InstShareholdingDelta,
} from './pitAuditHelpers.ts';
import {
  rankStockSuggestions,
  type StockSuggestionItem,
} from '../src/utils/stockSuggestions.ts';
import {
  getAllBulkBlockDeals30D,
  getBulkBlock30DSummaryForSymbol,
  groupBulkBlockDealsBySymbol,
  loadBulkBlockStore,
  loadCachedCatalystEventsBySymbol,
} from './catalystFetcher.ts';
import {
  fetchStockNews,
  loadCachedStockNewsEventsBySymbol,
  loadCachedStockNewsUrlsBySymbol,
} from './stockNewsFetcher.ts';
import { needsFundamentalRefresh } from './weekdayFundamentals.ts';
import { selectLiquidSwingUniverse, buildFundamentalVaultSummary } from './fundamentalVault.ts';
import {
  validateNseSecurityMasterSnapshot,
  type NseSecurityMasterRecord,
  type NseSecurityMasterSnapshot,
} from './nseSecurityMaster.ts';
import type {
  AuditFreshnessTier,
  BhavcopyHealthReport,
  BulkBlockDealItem,
  CorrelationCellStats,
  CorrelationPeerMeta,
  DailyBhavRow,
  DeliveryCategory,
  FundamentalAuditEntry,
  FundamentalFreshness,
  FundamentalMetricEvidence,
  FundamentalPeriodType,
  FundamentalProfile,
  FundamentalReportingBasis,
  FundamentalSourceTier,
  IpoOverviewData,
  LiquidityTier,
  MarketCapCategory,
  MarketSectorAlignment,
  MarketSentiment,
  OverviewData,
  PeerCorrelationMatrixData,
  QualitySetupTier,
  RvolBand,
  ScreenerRow,
  SectorMoneyFlowStock,
  SectorSentimentItem,
  SevenMetricKey,
  SignalGroupHorizonStats,
  SignalHorizonBucketStats,
  SignalHorizonKey,
  SignalHorizonOutcome,
  SignalLogEntry,
  SignalSessionProcessingRecord,
  SignalSessionStatusSummary,
  SignalSummaryStats,
  StockDetailData,
  SwingTier,
  TurnaroundTopEvaluation,
  UTurnEvaluation,
  UTurnStatus,
  XbrlFiling,
} from '../src/types/trading.ts';

import { enrichSectorSentimentWithRrgAndFlow } from './sectorRotationAnalytics.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { selectSectorDeliveryObservations } from './sectorDeliveryEvidence.ts';
import { loadCachedMarketAnnouncementsSnapshot } from './services/marketAnnouncementFeed.ts';
import type {
  AnnouncementMaterialCategory,
  MacroNewsDashboardResponse,
  RrgQuadrant,
  SwingRadarSummary,
  SwingRadarSetupType,
  SwingRadarActionStance,
} from '../src/types/trading.ts';

function parseNonNegativeBhavNum(raw: string | undefined): number | null {
  const n = toNum(raw);
  return n !== null && Number.isFinite(n) && n >= 0 ? n : null;
}

function parsePositiveBhavPrice(raw: string | undefined): number | null {
  const n = toNum(raw);
  return n !== null && Number.isFinite(n) && n > 0 ? n : null;
}

function parseBhavDeliveryPct(raw: string | undefined): number | null {
  const n = toNum(raw);
  return n !== null && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

function isValidOhlcRange(row: DailyBhavRow): boolean {
  return (
    row.high !== null &&
    row.low !== null &&
    row.close !== null &&
    Number.isFinite(row.high) &&
    Number.isFinite(row.low) &&
    Number.isFinite(row.close) &&
    row.high > 0 &&
    row.low > 0 &&
    row.close > 0 &&
    row.high >= row.low &&
    row.close >= row.low &&
    row.close <= row.high
  );
}
function isTradedPriceBar(row: DailyBhavRow): boolean {
  return (
    row.close !== null &&
    Number.isFinite(row.close) &&
    row.close > 0 &&
    row.volume !== null &&
    Number.isFinite(row.volume) &&
    row.volume > 0 &&
    (row.trades === null || row.trades > 0)
  );
}

function isInvalidTechnicalEvidence(row: DailyBhavRow, expectedSeries: string): boolean {
  if (isUnknownOrConflictingSeries(row.series)) return true;
  if (normalizeSeriesCode(row.series) !== normalizeSeriesCode(expectedSeries)) return false;
  if (
    row.close === null ||
    !Number.isFinite(row.close) ||
    row.close <= 0 ||
    row.volume === null ||
    !Number.isFinite(row.volume) ||
    row.volume < 0
  ) return true;
  if (row.trades !== null && (!Number.isFinite(row.trades) || row.trades < 0)) return true;
  if (row.volume === 0 && row.trades === 0) return false;
  if (row.volume <= 0 || (row.trades !== null && row.trades <= 0)) return true;
  return !isValidOhlcRange(row);
}

const MIN_SECTOR_REGIME_SAMPLES = 3;

export function evaluateSectorStrengthStatus(
  advancers: number,
  decliners: number,
  ret5dSum: number,
  ret5dCount: number,
  minSamples = MIN_SECTOR_REGIME_SAMPLES
): 'PASS' | 'FAIL' | 'UNKNOWN' {
  const validAdCounts =
    Number.isInteger(advancers) &&
    advancers >= 0 &&
    Number.isInteger(decliners) &&
    decliners >= 0;
  const adCount = validAdCounts ? advancers + decliners : 0;
  const breadthPass =
    validAdCounts && adCount >= minSamples
      ? (advancers / adCount) * 100 >= 45
      : null;

  const validReturnStats =
    Number.isFinite(ret5dSum) && Number.isInteger(ret5dCount) && ret5dCount >= 0;
  const returnPass =
    validReturnStats && ret5dCount >= minSamples
      ? ret5dSum / ret5dCount > 0
      : null;

  if (breadthPass === true || returnPass === true) return 'PASS';
  if (breadthPass === false && returnPass === false) return 'FAIL';
  return 'UNKNOWN';
}

function createEmptyHorizonBucket(horizonSessions: 5 | 10 | 20): SignalHorizonBucketStats {
  return {
    horizonSessions,
    totalCount: 0,
    maturedCount: 0,
    pendingCount: 0,
    positiveReturnCount: 0,
    winRatePct: null,
    avgReturnPct: null,
    avgMfePct: null,
    avgMaePct: null,
  };
}

function createEmptySignalGroupStats(): SignalGroupHorizonStats {
  return {
    totalCount: 0,
    horizons: {
      '5D': createEmptyHorizonBucket(5),
      '10D': createEmptyHorizonBucket(10),
      '20D': createEmptyHorizonBucket(20),
    },
  };
}

function createEmptySignalSummaryStats(): SignalSummaryStats {
  return {
    total: 0,
    watchTotal: 0,
    skipTotal: 0,
    waitTotal: 0,
    defaultHorizon: '5D',
    watch: createEmptySignalGroupStats(),
    skip: createEmptySignalGroupStats(),
    evaluatedCount: 0,
    positiveReturnCount: 0,
    winRatePct: null,
    avgReturnPct: null,
    avgMfePct: null,
    avgMaePct: null,
    rejectionBreakdown: [],
  };
}

export interface NsePipelineEngineOptions {
  rootDir?: string;
  referenceIsoDate?: string;
  asOfEodClosed?: boolean;
  minRows?: number;
  minSessions?: number;
  signalCheckpointInterval?: number;
  /** Test-only paired replay switch; production defaults to selected-series history. */
  replaySeriesMode?: 'selected' | 'mixed';
  onSignalSymbolProcessed?: (ctx: {
    eodDate: string;
    symbol: string;
    processedCount: number;
    expectedUniverseSize: number;
  }) => void;
}

interface Thresholds {
  min_revenue_growth_pct: number;
  min_profit_growth_pct: number;
  min_roe_pct: number;
  min_roce_pct: number;
  max_debt_to_equity: number;
  min_interest_coverage: number;
  require_positive_operating_cash_flow: boolean;
  require_positive_free_cash_flow: boolean;
  max_data_age_days: number;
}

export class NsePipelineEngine {
  private readonly engineOptions: NsePipelineEngineOptions;
  private initialized = false;
  private startupStage = 'Waiting for archive sync';
  private startupFailed = false;
  private startupCompleted = 0;
  private startupTotal = 0;

  public getStartupProgress() {
    return {
      stage: this.initialized ? 'Ready' : this.startupStage,
      failed: !this.initialized && this.startupFailed,
      completed: this.startupCompleted,
      total: this.startupTotal,
    };
  }

  private setStartupStage(stage: string, total = 0) {
    this.startupStage = stage;
    this.startupCompleted = 0;
    this.startupTotal = total;
  }
  private latestSessionDate = '';
  private sessionDates: string[] = [];
  private validatedBhavcopySessionDates = new Set<string>();
  private expectedSessionDates: string[] = [];
  private nseTradingCalendar: ReturnType<typeof loadNseTradingCalendar> | null = null;
  private bhavcopyAudit: BhavcopyArchiveAudit | null = null;
  private thresholds: Thresholds = {
    min_revenue_growth_pct: 0,
    min_profit_growth_pct: 0,
    min_roe_pct: 10,
    min_roce_pct: 12,
    max_debt_to_equity: 1,
    min_interest_coverage: 3,
    require_positive_operating_cash_flow: true,
    require_positive_free_cash_flow: false,
    max_data_age_days: DEFAULT_MAX_DATA_AGE_DAYS,
  };
  private historyBySymbol = new Map<string, DailyBhavRow[]>();
  private fundamentalsBySymbol = new Map<string, FundamentalProfile>();
  private fundamentalsRevision = 0;
  private ipoExcludedLeakSymbols = new Set<string>();
  private ipoClusterDatesCache: { revision: number; refIso: string; dates: Set<string> } | null = null;
  private xbrlBySymbol = new Map<string, XbrlFiling[]>();

  public getFundamentalsRevision(): number {
    return this.fundamentalsRevision;
  }
  private xbrlTotalCount = 0;
  private signals: SignalLogEntry[] = [];
  private signalsBySymbol = new Map<string, SignalLogEntry[]>();
  private historicalCsvSignals: SignalLogEntry[] = [];
  private historicalCsvKeys = new Set<string>();
  private generatedSignalsByDate = new Map<string, SignalLogEntry[]>();
  private signalSessionStatuses = new Map<string, SignalSessionProcessingRecord>();
  private signalSummaryStats: SignalSummaryStats = createEmptySignalSummaryStats();
  private static readonly VALID_MAINBOARD_SERIES = new Set(['EQ', 'BE', 'BZ']);
  private static readonly ELIGIBLE_MAINBOARD_SERIES = new Set(['EQ']);
  private static readonly COMPETING_BOARD_SERIES = new Set(['EQ', 'BE', 'BZ', 'SM', 'ST']);
  private static readonly MIN_MARKET_REGIME_SAMPLES = 5;
  private static readonly DEFAULT_SIGNAL_CHECKPOINT_INTERVAL = 500;
  private screenerRows: ScreenerRow[] = [];
  private screenerBySymbol = new Map<string, ScreenerRow>();
  private overviewCache: OverviewData | null = null;
  private multiYearCsvSymbols = new Set<string>();
  private nseSecurityMasterBySymbol = new Map<string, NseSecurityMasterRecord>();
  private bseScripSymbols = new Set<string>();
  private latestBhavcopySeriesBySymbol = new Map<string, { date: string; series: string }>();
  private seriesConflictBySymbol = new Map<string, { date: string; series: string[] }>();
  private niftyBenchmarkBars: NiftyBenchmarkBar[] = [];
  private lastNiftyRsSignature = '';
  private catalystEventsBySymbol = new Map<string, HistoricalCatalystEvent[]>();
  private warmupPromise: Promise<void> | null = null;
  private reloadPromise: Promise<void> | null = null;
  private validatedSessionMetaCache = new Map<
    string,
    { size: number; mtimeMs: number; signalCount: number }
  >();
  private internStringPool = new Map<string, string>();
  private static readonly EMPTY_STR_ARRAY: string[] = [];

  private internStr(value: string): string {
    if (!value) return '';
    const existing = this.internStringPool.get(value);
    if (existing !== undefined) return existing;
    if (this.internStringPool.size < 25000) {
      this.internStringPool.set(value, value);
    }
    return value;
  }

  constructor(options: NsePipelineEngineOptions = {}) {
    this.engineOptions = options;
  }

  private getRootDir(): string {
    return this.engineOptions.rootDir ?? process.cwd();
  }

  private resetState(): void {
    this.initialized = false;
    this.latestSessionDate = '';
    this.sessionDates = [];
    this.validatedBhavcopySessionDates.clear();
    this.expectedSessionDates = [];
    this.nseTradingCalendar = null;
    this.bhavcopyAudit = null;
    this.historyBySymbol.clear();
    this.fundamentalsBySymbol.clear();
    this.xbrlBySymbol.clear();
    this.xbrlTotalCount = 0;
    this.signals = [];
    this.signalsBySymbol.clear();
    this.historicalCsvSignals = [];
    this.historicalCsvKeys.clear();
    this.generatedSignalsByDate.clear();
    this.signalSessionStatuses.clear();
    this.validatedSessionMetaCache.clear();
    this.screenerRows = [];
    this.screenerBySymbol.clear();
    this.overviewCache = null;
    this.multiYearCsvSymbols.clear();
    this.nseSecurityMasterBySymbol.clear();
    this.bseScripSymbols.clear();
    this.latestBhavcopySeriesBySymbol.clear();
    this.seriesConflictBySymbol.clear();
    this.niftyBenchmarkBars = [];
    this.lastNiftyRsSignature = '';
    this.catalystEventsBySymbol.clear();
    this.internStringPool.clear();
    this.signalSummaryStats = createEmptySignalSummaryStats();
  }

  private loadHistoricalCatalystEventsCache(root: string): void {
    this.catalystEventsBySymbol.clear();
    const catMap = loadCachedCatalystEventsBySymbol(root);
    const newsMap = loadCachedStockNewsEventsBySymbol(root);
    for (const [sym, evs] of catMap.entries()) {
      this.catalystEventsBySymbol.set(sym, [...evs]);
    }
    for (const [sym, evs] of newsMap.entries()) {
      const existing = this.catalystEventsBySymbol.get(sym);
      if (existing) existing.push(...evs);
      else this.catalystEventsBySymbol.set(sym, [...evs]);
    }
  }

  private yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  public reload(): void {
    this.resetState();
    this.ensureLoaded();
  }

  private refreshFundamentalsPromise: Promise<void> | null = null;

  public async reloadAsync(): Promise<void> {
    if (this.reloadPromise) return this.reloadPromise;
    const warmupBeforeReload = this.warmupPromise;
    this.reloadPromise = (async () => {
      try {
        if (warmupBeforeReload) {
          await warmupBeforeReload.catch(() => undefined);
        }
        this.resetState();
        const reloadLoadPromise = this.loadPipelineAsync();
        this.warmupPromise = reloadLoadPromise;
        try {
          await reloadLoadPromise;
        } finally {
          this.warmupPromise = null;
        }
      } finally {
        this.reloadPromise = null;
      }
    })();
    return this.reloadPromise;
  }

  public async refreshFundamentalsAndCatalystsAsync(): Promise<void> {
    if (!this.initialized) {
      await this.ensureLoadedAsync();
      return;
    }
    if (this.warmupPromise) {
      await this.warmupPromise;
      return;
    }
    if (this.reloadPromise) {
      await this.reloadPromise;
      return;
    }
    if (this.refreshFundamentalsPromise) return this.refreshFundamentalsPromise;

    this.refreshFundamentalsPromise = (async () => {
      try {
        const root = this.getRootDir();
        this.overviewCache = null;
        this.internStringPool.clear();
        this.fundamentalsBySymbol.clear();
        this.multiYearCsvSymbols.clear();
        this.bseScripSymbols.clear();
        this.xbrlBySymbol.clear();
        this.xbrlTotalCount = 0;

        this.loadThresholds(root);
        this.loadFundamentals(root);
        await this.yieldToEventLoop();
        this.mergeFreeSourceCache(root);
        await this.yieldToEventLoop();
        this.mergeLiveOverrides();
        await this.yieldToEventLoop();
        this.mergeIndianFundamentalsCache();
        await this.yieldToEventLoop();
        this.mergeScreenerShareholding(root);
        this.loadNseSecurityMaster(root);
        this.loadBseScripSymbols(root);
        await this.yieldToEventLoop();
        this.loadXbrlFilings(root);
        await this.yieldToEventLoop();
        this.loadHistoricalCatalystEventsCache(root);
        await this.yieldToEventLoop();

        const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
        this.ipoExcludedLeakSymbols.clear();
        const nextRows: ScreenerRow[] = [];
        const nextBySymbol = new Map<string, ScreenerRow>();
        let lastYield = Date.now();

        for (const [sym, history] of this.historyBySymbol.entries()) {
          const row = this.buildScreenerRowForSymbol(sym, history, ipoCutoffDate);
          if (row) {
            nextRows.push(row);
            nextBySymbol.set(sym, row);
          }
          if (Date.now() - lastYield >= 12) {
            await this.yieldToEventLoop();
            lastYield = Date.now();
          }
        }

        nextRows.sort((a, b) => (b.rvol ?? -1) - (a.rvol ?? -1));
        this.screenerRows = nextRows;
        this.screenerBySymbol = nextBySymbol;
        this.attachLatestSignalsToScreener();
        this.overviewCache = null;
        this.fundamentalsRevision += 1;
        this.trimInactiveBarHistory();
        this.internStringPool.clear();
        const maybeGc = (globalThis as { gc?: () => void }).gc;
        if (typeof maybeGc === 'function') maybeGc();
      } finally {
        this.refreshFundamentalsPromise = null;
      }
    })();

    return this.refreshFundamentalsPromise;
  }

  private loadNseSecurityMaster(root: string): void {
    this.nseSecurityMasterBySymbol.clear();
    const file = path.join(root, 'data', 'inputs', 'nse_security_master.json');
    if (!fs.existsSync(file)) return;
    try {
      const snapshot = JSON.parse(fs.readFileSync(file, 'utf-8')) as NseSecurityMasterSnapshot;
      const validation = validateNseSecurityMasterSnapshot(snapshot);
      if (!validation.valid) {
        console.warn('NSE security master rejected:', validation.reason);
        return;
      }
      const next = new Map<string, NseSecurityMasterRecord>();
      for (const record of snapshot.records) {
        const symbol = String(record?.symbol || '').trim().toUpperCase();
        const instrumentType = record?.instrumentType;
        if (
          !symbol ||
          !['EQUITY', 'ETF', 'REIT', 'INVIT'].includes(instrumentType) ||
          (instrumentType === 'EQUITY' && !String(record.series || '').trim())
        ) {
          throw new Error('Malformed NSE security master record.');
        }
        const normalized = { ...record, symbol };
        const previous = next.get(symbol);
        if (previous) {
          if (previous.instrumentType === 'EQUITY' && instrumentType !== 'EQUITY') {
            next.set(symbol, normalized);
          } else if (previous.instrumentType === 'EQUITY' && instrumentType === 'EQUITY' && previous.series !== normalized.series) {
            throw new Error('Conflicting NSE equity series for ' + symbol);
          } else if (previous.instrumentType !== 'EQUITY' && instrumentType === 'EQUITY') {
            // Explicit ETF/REIT/InvIT exclusion always wins over a broad equity-list overlap.
          } else if (previous.instrumentType !== instrumentType) {
            next.set(symbol, { ...normalized, instrumentType: 'ETF' });
          }
          continue;
        }
        next.set(symbol, normalized);
      }
      if (next.size < 1000) throw new Error('NSE security master has too few unique symbols.');
      this.nseSecurityMasterBySymbol = next;
    } catch (error) {
      this.nseSecurityMasterBySymbol.clear();
      console.warn('NSE security master unavailable; Mainboard universe will fail closed.', error);
    }
  }

  public isLoaded(): boolean {
    return this.initialized;
  }

  public getCachedBhavcopyAudit(): BhavcopyArchiveAudit | null {
    return this.bhavcopyAudit;
  }

  public getCachedSessionCount(): number {
    return this.sessionDates.length;
  }

  public isRecentHistoryComplete(): boolean {
    return this.bhavcopyAudit?.recentHistoryComplete ?? false;
  }

  private getTurnoverSessionEvidence(): {
    marketSessionDates: string[];
    unavailableSessionDates: string[];
  } {
    const audit = this.bhavcopyAudit;
    if (!audit) {
      return {
        marketSessionDates: this.sessionDates,
        unavailableSessionDates: [],
      };
    }
    const validDates = new Set(audit.validDates);
    return {
      marketSessionDates: audit.expectedTradingSessionDates,
      unavailableSessionDates: audit.expectedTradingSessionDates.filter(
        (date) => !validDates.has(date)
      ),
    };
  }

  private getTechnicalTradedHistory(
    history: DailyBhavRow[],
    asOfDate: string,
    expectedSeries: string,
    precomputedUnavailableDates?: ReadonlyArray<string>
  ): DailyBhavRow[] {
    const selectedSeries = normalizeSeriesCode(expectedSeries);
    if (!['EQ', 'BE', 'BZ'].includes(selectedSeries)) return [];

    const unavailableSessionDates =
      precomputedUnavailableDates ?? this.getTurnoverSessionEvidence().unavailableSessionDates;
    let firstObservedDate = asOfDate;
    for (let i = 0; i < history.length; i++) {
      if (history[i].date < firstObservedDate) firstObservedDate = history[i].date;
    }
    let resetAfterDate = '';
    for (let i = 0; i < unavailableSessionDates.length; i++) {
      const date = unavailableSessionDates[i];
      // A missing market archive before this symbol's first observed row is pre-listing
      // history, not a continuity break for the symbol.
      if (date >= firstObservedDate && date <= asOfDate && date > resetAfterDate) {
        resetAfterDate = date;
      }
    }
    for (let i = 0; i < history.length; i++) {
      const row = history[i];
      if (
        row.date <= asOfDate &&
        row.date > resetAfterDate &&
        isInvalidTechnicalEvidence(row, selectedSeries)
      ) {
        resetAfterDate = row.date;
      }
    }

    const contiguousRows: DailyBhavRow[] = [];
    for (let i = 0; i < history.length; i++) {
      const row = history[i];
      if (row.date > resetAfterDate && row.date <= asOfDate) {
        contiguousRows.push(row);
      }
    }
    return this.engineOptions?.replaySeriesMode === 'mixed'
      ? contiguousRows.filter(isTradedPriceBar)
      : selectTradedPriceBarsForSeries(contiguousRows, selectedSeries) ?? [];
  }

  public getBhavcopyHealthReport(): BhavcopyHealthReport {
    this.ensureLoaded();
    const audit =
      this.bhavcopyAudit ??
      auditBhavcopyArchiveContinuity({
        rootDir: this.getRootDir(),
        referenceIsoDate: this.engineOptions.referenceIsoDate,
        replayCutoff: this.engineOptions.replaySeriesMode ? this.engineOptions.referenceIsoDate : undefined,
        asOfEodClosed: this.engineOptions.asOfEodClosed,
        minRows: this.engineOptions.minRows,
        minSessions: this.engineOptions.minSessions,
      });
    return {
      filenameCount: audit.filenameCount,
      validatedFileCount: audit.validatedFileCount,
      expectedTradingSessionCount: audit.expectedTradingSessionCount,
      missingSessionCount: audit.missingSessionCount,
      invalidFileCount: audit.invalidFileCount,
      duplicateFileCount: audit.duplicateFileCount,
      latestValidatedEodDate: audit.latestValidatedEodDate,
      latestExpectedEodDate: audit.latestExpectedEodDate,
      dataContinuityStatus: audit.dataContinuityStatus,
      recentHistoryComplete: audit.recentHistoryComplete,
      missingSessionDates: audit.missingSessionDates,
      recentMissingSessionDates: audit.recentMissingSessionDates,
      invalidFiles: audit.invalidFiles,
      duplicateFiles: audit.duplicateFiles,
    };
  }

  private loadNiftyBenchmarkCache(root: string): void {
    const cache = loadNiftyBenchmarkCache(root, {
      maxDate: this.latestSessionDate || undefined,
    });
    this.niftyBenchmarkBars = cache?.bars ?? [];
  }

  public getNiftyReturn1mPctForDate(eodDate: string): number | null {
    return getNiftyReturn1mPctForDate({
      bars: this.niftyBenchmarkBars,
      targetDate: eodDate,
      marketSessionDates: this.getExpectedMarketSessionDates(),
    });
  }

  public refreshNiftyRelativeStrengthFromCache(persistUpdatedSessions = true): {
    updatedSignals: number;
    updatedScreenerRows: number;
  } {
    const root = this.getRootDir();
    this.loadNiftyBenchmarkCache(root);

    let updatedSignals = 0;
    for (const [eodDate, sessionSignals] of this.generatedSignalsByDate.entries()) {
      const niftyReturn1mPct = this.getNiftyReturn1mPctForDate(eodDate);
      if (niftyReturn1mPct === null) continue;

      let sessionChanged = false;
      for (const sig of sessionSignals) {
        const hist = this.historyBySymbol.get(sig.symbol);
        if (!hist || hist.length === 0) continue;
        const targetBar = hist.find((bar) => bar.date === eodDate);
        if (!targetBar) continue;
        const technicalHistory = this.getTechnicalTradedHistory(hist, eodDate, targetBar.series);
        const niftyRs = computeNiftyRelativeStrengthForHistory({
          stockHistory: technicalHistory,
          marketSessionDates: this.getExpectedMarketSessionDates(),
          targetDate: eodDate,
          niftyReturn1mPct,
        });
        const nextRs = niftyRs.available ? niftyRs.relativeStrength : null;
        const nextStatus = niftyRs.statusLabel;
        if (sig.relativeStrengthNifty !== nextRs || sig.niftyRsStatus !== nextStatus) {
          sig.relativeStrengthNifty = nextRs;
          sig.niftyRsStatus = nextStatus;
          sessionChanged = true;
          updatedSignals++;
        }
      }

      if (sessionChanged && persistUpdatedSessions) {
        this.persistGeneratedSessionSignals(eodDate, sessionSignals, root, true);
      }
    }

    let updatedScreenerRows = 0;
    for (const row of this.screenerRows) {
      const hist = this.historyBySymbol.get(row.symbol);
      if (!hist || hist.length === 0) continue;
      const targetBar = hist.find((bar) => bar.date === row.latestDate);
      if (!targetBar) continue;
      const technicalHistory = this.getTechnicalTradedHistory(hist, row.latestDate, targetBar.series);
      const niftyReturn1mPct = this.getNiftyReturn1mPctForDate(row.latestDate);
      const niftyRs = computeNiftyRelativeStrengthForHistory({
        stockHistory: technicalHistory,
        marketSessionDates: this.getExpectedMarketSessionDates(),
        targetDate: row.latestDate,
        niftyReturn1mPct,
      });
      const nextRs = niftyRs.available ? niftyRs.relativeStrength : null;
      const nextStatus = niftyRs.statusLabel;
      if (row.relativeStrengthNifty !== nextRs || row.niftyRsStatus !== nextStatus) {
        row.relativeStrengthNifty = nextRs;
        row.niftyRsStatus = nextStatus;
        updatedScreenerRows++;
      }
    }

    if (updatedSignals > 0) {
      this.rebuildMergedSignalsFromStores();
      this.attachLatestSignalsToScreener();
      this.evaluateSignalOutcomes();
    } else if (updatedScreenerRows > 0) {
      this.overviewCache = null;
    }

    return { updatedSignals, updatedScreenerRows };
  }

  public async refreshNiftyRelativeStrengthFromCacheAsync(
    persistUpdatedSessions = true,
    force = false
  ): Promise<{
    updatedSignals: number;
    updatedScreenerRows: number;
  }> {
    const root = this.getRootDir();
    this.loadNiftyBenchmarkCache(root);
    const lastBar = this.niftyBenchmarkBars[this.niftyBenchmarkBars.length - 1];
    const signature = `${this.niftyBenchmarkBars.length}:${this.niftyBenchmarkBars[0]?.date ?? ''}:${lastBar?.date ?? ''}:${lastBar?.close ?? 0}:${this.generatedSignalsByDate.size}:${this.screenerRows.length}`;
    if (!force && signature === this.lastNiftyRsSignature) {
      return { updatedSignals: 0, updatedScreenerRows: 0 };
    }
    await this.yieldToEventLoop();

    const marketSessionDates = this.getExpectedMarketSessionDates();
    const unavailableSessionDates = this.getTurnoverSessionEvidence().unavailableSessionDates;
    const niftyReturnByDate = new Map<string, number | null>();
    const getNiftyRet = (dt: string): number | null => {
      if (niftyReturnByDate.has(dt)) return niftyReturnByDate.get(dt) ?? null;
      const val = this.getNiftyReturn1mPctForDate(dt);
      niftyReturnByDate.set(dt, val);
      return val;
    };

    let lastYield = Date.now();
    let updatedSignals = 0;
    for (const [eodDate, sessionSignals] of this.generatedSignalsByDate.entries()) {
      const niftyReturn1mPct = getNiftyRet(eodDate);
      if (niftyReturn1mPct !== null) {
        let sessionChanged = false;
        for (const sig of sessionSignals) {
          const hist = this.historyBySymbol.get(sig.symbol);
          if (!hist || hist.length === 0) continue;
          const targetIdx = this.findDateIndexInSortedHistory(hist, eodDate);
          if (targetIdx < 0) continue;
          const targetBar = hist[targetIdx];
          const technicalHistory = this.getTechnicalTradedHistory(
            hist,
            eodDate,
            targetBar.series,
            unavailableSessionDates
          );
          const niftyRs = computeNiftyRelativeStrengthForHistory({
            stockHistory: technicalHistory,
            marketSessionDates,
            targetDate: eodDate,
            niftyReturn1mPct,
          });
          const nextRs = niftyRs.available ? niftyRs.relativeStrength : null;
          const nextStatus = niftyRs.statusLabel;
          if (sig.relativeStrengthNifty !== nextRs || sig.niftyRsStatus !== nextStatus) {
            sig.relativeStrengthNifty = nextRs;
            sig.niftyRsStatus = nextStatus;
            sessionChanged = true;
            updatedSignals++;
          }
          if (Date.now() - lastYield >= 15) {
            await this.yieldToEventLoop();
            lastYield = Date.now();
          }
        }
        if (sessionChanged && persistUpdatedSessions) {
          this.persistGeneratedSessionSignals(eodDate, sessionSignals, root, true);
        }
      }
      if (Date.now() - lastYield >= 15) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }

    let updatedScreenerRows = 0;
    for (const row of this.screenerRows) {
      const hist = this.historyBySymbol.get(row.symbol);
      if (hist && hist.length > 0) {
        const targetIdx = this.findDateIndexInSortedHistory(hist, row.latestDate);
        if (targetIdx < 0) continue;
        const targetBar = hist[targetIdx];
        const technicalHistory = this.getTechnicalTradedHistory(
          hist,
          row.latestDate,
          targetBar.series,
          unavailableSessionDates
        );
        const niftyReturn1mPct = getNiftyRet(row.latestDate);
        const niftyRs = computeNiftyRelativeStrengthForHistory({
          stockHistory: technicalHistory,
          marketSessionDates,
          targetDate: row.latestDate,
          niftyReturn1mPct,
        });
        const nextRs = niftyRs.available ? niftyRs.relativeStrength : null;
        const nextStatus = niftyRs.statusLabel;
        if (row.relativeStrengthNifty !== nextRs || row.niftyRsStatus !== nextStatus) {
          row.relativeStrengthNifty = nextRs;
          row.niftyRsStatus = nextStatus;
          updatedScreenerRows++;
        }
      }
      if (Date.now() - lastYield >= 15) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }

    if (updatedSignals > 0) {
      this.rebuildMergedSignalsFromStores();
      this.attachLatestSignalsToScreener();
      await this.evaluateSignalOutcomesAsync();
    } else if (updatedScreenerRows > 0) {
      this.overviewCache = null;
    }

    this.lastNiftyRsSignature = signature;
    return { updatedSignals, updatedScreenerRows };
  }

  public ensureLoaded(): void {
    if (this.initialized) return;
    const root = this.getRootDir();
    this.loadThresholds(root);
    this.loadFundamentals(root);
    this.mergeFreeSourceCache(root);
    this.mergeLiveOverrides();
    this.mergeIndianFundamentalsCache();
    this.mergeScreenerShareholding(root);
    this.loadNseSecurityMaster(root);
    this.loadBseScripSymbols(root);
    this.loadNiftyBenchmarkCache(root);
    this.loadXbrlFilings(root);
    this.loadBhavcopiesAndBuildScreener(root);
    this.loadRawSignals(root);
    this.generateSignalsForMissingSessions();
    if (this.niftyBenchmarkBars.length > 0) {
      this.refreshNiftyRelativeStrengthFromCache(true);
    }
    this.attachLatestSignalsToScreener();
    this.evaluateSignalOutcomes();
    this.trimInactiveBarHistory();
    this.internStringPool.clear();
    this.initialized = true;
  }

  private async loadPipelineAsync(): Promise<void> {
    this.startupFailed = false;
    this.setStartupStage('Loading fundamentals');
    try {
      await this.buildPipelineForStartup();
    } catch (error) {
      this.startupFailed = true;
      throw error;
    }
  }

  private async buildPipelineForStartup(): Promise<void> {
    const root = this.getRootDir();
    this.loadThresholds(root);
    await this.yieldToEventLoop();
    this.loadFundamentals(root);
    await this.yieldToEventLoop();
    this.mergeFreeSourceCache(root);
    await this.yieldToEventLoop();
    this.mergeLiveOverrides();
    await this.yieldToEventLoop();
    this.mergeIndianFundamentalsCache();
    await this.yieldToEventLoop();
    this.mergeScreenerShareholding(root);
    this.loadNseSecurityMaster(root);
    this.loadBseScripSymbols(root);
    this.loadNiftyBenchmarkCache(root);
    await this.yieldToEventLoop();
    this.loadXbrlFilings(root);
    await this.yieldToEventLoop();
    this.setStartupStage('Building screener');
    await this.loadBhavcopiesAndBuildScreenerAsync(root);
    this.internStringPool.clear();
    await this.yieldToEventLoop();
    this.setStartupStage('Waiting for signal lock');
    await withFileLock(this.getSignalStatusFilePath(root), async () => {
      this.setStartupStage('Loading signal history');
      await this.loadRawSignalsAsync(root);
      await this.yieldToEventLoop();
      this.setStartupStage('Checking signal coverage');
      await this.generateSignalsForMissingSessionsAsync();
      if (this.niftyBenchmarkBars.length > 0) {
        this.setStartupStage('Updating relative strength');
        await this.refreshNiftyRelativeStrengthFromCacheAsync(true);
      }
    });
    this.attachLatestSignalsToScreener();
    await this.yieldToEventLoop();
    this.setStartupStage('Evaluating outcomes');
    await this.evaluateSignalOutcomesAsync();
    this.trimInactiveBarHistory();
    this.internStringPool.clear();
    this.setStartupStage('Ready');
    this.initialized = true;
  }

  public ensureLoadedAsync(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (this.warmupPromise) return this.warmupPromise;
    if (this.reloadPromise) return this.reloadPromise;

    const warmupPromise = this.loadPipelineAsync();
    this.warmupPromise = warmupPromise.finally(() => {
      this.warmupPromise = null;
    });
    return this.warmupPromise;
  }
  private isValidThresholdsPayload(parsed: unknown): parsed is Thresholds {
    return (
      Boolean(parsed) &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.keys(parsed as Record<string, unknown>).length > 0
    );
  }

  private loadThresholds(root: string): void {
    const file = path.join(root, 'data', 'inputs', 'fundamental_thresholds.json');
    const loaded = readJsonSafe<Thresholds | null>(file, null, {
      validate: (p): p is Thresholds => this.isValidThresholdsPayload(p),
    });
    if (loaded) {
      this.thresholds = loaded;
    }
  }

  public updateThresholds(root: string, newThresholds: Partial<Thresholds>): Thresholds {
    const prevMaxAge = this.thresholds.max_data_age_days;
    this.thresholds = { ...this.thresholds, ...newThresholds };
    const file = path.join(root, 'data', 'inputs', 'fundamental_thresholds.json');
    try {
      atomicWriteJsonSync(file, this.thresholds, {
        pretty: true,
        preserveBackup: true,
        validate: (p) => this.isValidThresholdsPayload(p),
      });
    } catch (err) {
      console.error('Failed to write fundamental_thresholds.json:', err);
    }
    this.overviewCache = null;
    if (
      newThresholds.max_data_age_days !== undefined &&
      newThresholds.max_data_age_days !== prevMaxAge
    ) {
      this.reload();
    }
    return this.thresholds;
  }

  private formatInrCompact(v: number | null): string {
    if (v === null) return 'Missing';
    const abs = Math.abs(v);
    if (abs >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
    if (abs >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
    return `₹${v.toFixed(0)}`;
  }

  private finiteOrNull(val: number | null | undefined): number | null {
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  }

  private hasVerifiedFundamentalSource(profile: FundamentalProfile): boolean {
    const srcs = profile.fundamentalSources || [];
    if (
      srcs.some(
        (s) =>
          isScreenerSourceLabel(s) ||
          isOfficialIndianSourceLabel(s) ||
          s === 'NSE Filing' ||
          s === 'TestFixture'
      )
    ) {
      return true;
    }
    if (profile.bseFilingVerified) return true;
    const raw = (profile.source || '').toLowerCase();
    if (isYahooFundamentalSourceLabel(raw) && !raw.includes('screener')) return false;
    if (raw.includes('bse live quote') && !raw.includes('screener') && !raw.includes('xbrl') && !raw.includes('filing')) {
      return false;
    }
    return (
      raw.includes('screener') ||
      raw.includes('bse official filing') ||
      raw.includes('nse xbrl') ||
      raw.includes('testfixture')
    );
  }

  private recomputeChecks(profile: FundamentalProfile): FundamentalProfile {
    const t = this.thresholds;
    const hasVerifiedSource = this.hasVerifiedFundamentalSource(profile);
    const untrustedFallbackReason =
      isYahooFundamentalSourceLabel(profile.source) ||
      (profile.fundamentalSources || []).some((s) => isYahooFundamentalSourceLabel(s))
        ? 'Unverified (Yahoo Finance — Price Only)'
        : profile.bseQuoteMapped && !profile.bseFilingVerified
          ? 'Unverified (BSE Live Quote Only)'
          : 'Missing Source';

    const forceAllBlockedReason = !hasVerifiedSource
      ? `Blocked: ${untrustedFallbackReason}`
      : undefined;

    const audit = auditSevenMetricProfile({
      revenueGrowthPct: hasVerifiedSource ? this.finiteOrNull(profile.revenueGrowthPct) : null,
      profitGrowthPct: hasVerifiedSource ? this.finiteOrNull(profile.profitGrowthPct) : null,
      roePct: hasVerifiedSource ? this.finiteOrNull(profile.roePct) : null,
      rocePct: hasVerifiedSource ? this.finiteOrNull(profile.rocePct) : null,
      debtToEquity: hasVerifiedSource ? this.finiteOrNull(profile.debtToEquity) : null,
      interestCoverage: hasVerifiedSource ? this.finiteOrNull(profile.interestCoverage) : null,
      operatingCashFlowInr: hasVerifiedSource ? this.finiteOrNull(profile.operatingCashFlowInr) : null,
      metricEvidence: profile.metricEvidence,
      interestCoverageStatus: profile.interestCoverageStatus,
      profitGrowthClassification: profile.profitGrowthClassification,
      thresholds: t,
      untrustedFallbackReason,
      forceAllBlockedReason,
    });

    return {
      ...profile,
      revenueGrowthPct: audit.verifiedValues.revenueGrowthPct,
      profitGrowthPct: audit.verifiedValues.profitGrowthPct,
      roePct: audit.verifiedValues.roePct,
      rocePct: audit.verifiedValues.rocePct,
      debtToEquity: audit.verifiedValues.debtToEquity,
      interestCoverage: audit.verifiedValues.interestCoverage,
      operatingCashFlowInr: audit.verifiedValues.operatingCashFlowInr,
      checks: audit.metricChecks,
      passCount: audit.passCount,
      failCount: audit.failCount,
      missingCount: audit.blockedCount,
      blockedCount: audit.blockedCount,
      coverage: audit.availabilityStatus,
      availabilityStatus: audit.availabilityStatus,
      financialAuditStatus: audit.financialStatus,
    };
  }

  private isValidIsoDate(d: string | undefined | null): d is string {
    return Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d));
  }

  private diffDaysBetween(refIso: string, dateIso: string): number | null {
    if (!this.isValidIsoDate(refIso) || !this.isValidIsoDate(dateIso)) return null;
    const refMs = Date.parse(`${refIso}T00:00:00Z`);
    const dateMs = Date.parse(`${dateIso}T00:00:00Z`);
    if (!Number.isFinite(refMs) || !Number.isFinite(dateMs)) return null;
    return Math.max(0, Math.round((refMs - dateMs) / 86400000));
  }

  private diffDaysSignedBetween(refIso: string, dateIso: string): number | null {
    if (!this.isValidIsoDate(refIso) || !this.isValidIsoDate(dateIso)) return null;
    const refMs = Date.parse(`${refIso}T00:00:00Z`);
    const dateMs = Date.parse(`${dateIso}T00:00:00Z`);
    if (!Number.isFinite(refMs) || !Number.isFinite(dateMs)) return null;
    return Math.round((refMs - dateMs) / 86400000);
  }

  private getSuspiciousIpoClusterDates(refIso: string): Set<string> {
    if (
      this.ipoClusterDatesCache &&
      this.ipoClusterDatesCache.revision === this.fundamentalsRevision &&
      this.ipoClusterDatesCache.refIso === refIso
    ) {
      return this.ipoClusterDatesCache.dates;
    }
    const counts = new Map<string, number>();
    for (const fund of this.fundamentalsBySymbol.values()) {
      const d = fund?.firstTradeDateIso;
      if (!this.isValidIsoDate(d)) continue;
      const age = this.diffDaysSignedBetween(refIso, d);
      if (age !== null && age >= 0 && age <= 365) {
        counts.set(d, (counts.get(d) ?? 0) + 1);
      }
    }
    const clustered = new Set<string>();
    for (const [d, count] of counts.entries()) {
      if (count >= 25) clustered.add(d);
    }
    this.ipoClusterDatesCache = {
      revision: this.fundamentalsRevision,
      refIso,
      dates: clustered,
    };
    return clustered;
  }

  private resolveRecordBseProvenance(rec: {
    source?: string;
    sourceUrl?: string;
    sources?: string[];
    officialFilingSource?: string;
    bseFilingVerified?: boolean;
    bseQuoteMapped?: boolean;
    bseScripCode?: string;
    bseFilingUrl?: string;
    bseFilingPeriod?: string;
  }): { bseFilingVerified: boolean; bseQuoteMapped: boolean } {
    const sources = rec.sources || [];
    if (typeof rec.bseFilingVerified === 'boolean') {
      return {
        bseFilingVerified: rec.bseFilingVerified,
        bseQuoteMapped: Boolean(
          rec.bseQuoteMapped ||
            rec.bseFilingVerified ||
            rec.bseScripCode ||
            sources.some((s) => s === 'BSE Live Quote' || s === 'BSE (.BO)')
        ),
      };
    }
    const bseFilingVerified = Boolean(
      sources.includes('BSE Official Filing') ||
        (rec.officialFilingSource || '').toLowerCase().includes('bse') ||
        this.isValidIsoDate(rec.bseFilingPeriod) ||
        (rec.bseFilingUrl && rec.bseFilingUrl.startsWith('http')) ||
        (sources.includes('BSE Official') &&
          !isYahooFundamentalSourceLabel(rec.source || '') &&
          !(rec.sourceUrl || '').includes('screener.in'))
    );
    const bseQuoteMapped = Boolean(
      bseFilingVerified ||
        rec.bseScripCode ||
        sources.some((s) => s === 'BSE Live Quote' || s === 'BSE Official' || s === 'BSE (.BO)') ||
        (rec.source || '').toLowerCase().includes('bse')
    );
    return { bseFilingVerified, bseQuoteMapped };
  }

  private computeSymbolFreshness(
    sym: string,
    fund: FundamentalProfile | undefined,
    refDateIso: string
  ): {
    fundamentalFreshness: FundamentalFreshness;
    fundamentalAgeDays: number | null;
    fundamentalRemark: string;
    fundamentalSources: string[];
    latestFilingDate: string;
  } {
    const xbrlList = this.xbrlBySymbol.get(sym) ?? [];
    const latestXbrl = xbrlList[0];
    const latestFilingDate =
      (latestXbrl && this.isValidIsoDate(latestXbrl.publicationDate) && latestXbrl.publicationDate) ||
      (latestXbrl && this.isValidIsoDate(latestXbrl.financialPeriodEnd) && latestXbrl.financialPeriodEnd) ||
      (fund && this.isValidIsoDate(fund.publicationDate) && fund.publicationDate) ||
      '';

    const srcSet = new Set<string>();
    if (xbrlList.length > 0) srcSet.add('NSE XBRL');
    if (fund) {
      const hasScreener =
        (fund.fundamentalSources || []).some((s) => isScreenerSourceLabel(s)) ||
        (fund.source || '').toLowerCase().includes('screener');
      const hasBseFiling = Boolean(fund.bseFilingVerified);
      const hasVerifiedFundSrc = this.hasVerifiedFundamentalSource(fund);

      for (const s of fund.fundamentalSources || []) {
        if (!s) continue;
        if (isYahooFundamentalSourceLabel(s)) continue;
        if (s === 'Screener.in' || s === 'Screener.in (Secondary)') {
          srcSet.add('Screener.in (Secondary)');
          continue;
        }
        if (s === 'BSE Official Filing' || (s === 'BSE Official' && hasBseFiling)) {
          srcSet.add('BSE Official Filing');
          continue;
        }
        if (s === 'BSE Official' || s === 'BSE (.BO)' || s === 'BSE Live Quote') {
          srcSet.add('BSE Live Quote');
          continue;
        }
        srcSet.add(s);
      }

      const rawSrc = (fund.source || '').toLowerCase();
      if (hasScreener) srcSet.add('Screener.in (Secondary)');
      if (hasBseFiling) srcSet.add('BSE Official Filing');
      else if (fund.bseQuoteMapped || rawSrc.includes('bse')) srcSet.add('BSE Live Quote');
      if (rawSrc.includes('cache') && hasVerifiedFundSrc) srcSet.add('Free Cache');
      if (rawSrc.includes('nse') && !rawSrc.includes('live quote') && !srcSet.has('NSE XBRL')) {
        srcSet.add('NSE Filing');
      }
    }
    const fundamentalSources = Array.from(srcSet);
    const sourcesLabel = fundamentalSources.length > 0 ? fundamentalSources.join(' + ') : 'None';

    const hasVerifiedRatios = Boolean(
      fund &&
        this.hasVerifiedFundamentalSource(fund) &&
        fund.coverage !== 'MISSING'
    );

    if (!hasVerifiedRatios || !fund) {
      const hasYahooOnly = Boolean(
        fund &&
          (isYahooFundamentalSourceLabel(fund.source) ||
            (fund.fundamentalSources || []).some((s) => isYahooFundamentalSourceLabel(s)))
      );
      if (latestXbrl) {
        const filingPeriod = latestXbrl.financialPeriodEnd || latestFilingDate;
        return {
          fundamentalFreshness: 'NOT_AVAILABLE',
          fundamentalAgeDays: this.diffDaysBetween(refDateIso, filingPeriod),
          fundamentalRemark: hasYahooOnly
            ? `Blocked (Yahoo is price-only · NSE XBRL filing ${latestFilingDate} exists — run Collect)`
            : `Abhi Mila Nahi (Ratios missing · NSE XBRL filing ${latestFilingDate} exists — run Collect)`,
          fundamentalSources,
          latestFilingDate,
        };
      }
      return {
        fundamentalFreshness: 'NOT_AVAILABLE',
        fundamentalAgeDays: null,
        fundamentalRemark: hasYahooOnly
          ? 'Blocked (Yahoo Finance is price-only — run verified Screener/XBRL/BSE Filing collection)'
          : fund?.bseQuoteMapped && !fund?.bseFilingVerified
            ? 'Blocked (BSE Live Quote only — no BSE Official Filing ratios yet)'
            : 'Abhi Mila Nahi (Not available on Screener.in / NSE XBRL / BSE Official Filing yet)',
        fundamentalSources,
        latestFilingDate: '',
      };
    }

    const periodCandidates = [fund.epsCurrPeriod, fund.financialPeriodEnd].filter((d) =>
      this.isValidIsoDate(d)
    );
    periodCandidates.sort((a, b) => b.localeCompare(a));
    const bestPeriod = periodCandidates[0] || '';
    const ageDays = bestPeriod ? this.diffDaysBetween(refDateIso, bestPeriod) : null;

    const newerXbrlNote =
      latestXbrl?.financialPeriodEnd &&
      bestPeriod &&
      latestXbrl.financialPeriodEnd > bestPeriod
        ? ` · Newer NSE XBRL (${latestXbrl.financialPeriodEnd}) available`
        : '';

    const classified = classifyFundamentalFreshness({
      ageDays,
      maxDataAgeDays: this.thresholds.max_data_age_days,
      bestPeriod,
      sourcesLabel,
      newerXbrlNote,
    });

    return {
      fundamentalFreshness: classified.fundamentalFreshness,
      fundamentalAgeDays: classified.fundamentalAgeDays,
      fundamentalRemark: classified.fundamentalRemark,
      fundamentalSources,
      latestFilingDate,
    };
  }

  private emptyFundamentalProfile(symbol: string): FundamentalProfile {
    return {
      symbol,
      asOfDate: '',
      source: '',
      sourceUrl: '',
      reportingBasis: 'UNKNOWN',
      financialPeriodEnd: '',
      publicationDate: '',
      publicationDateStatus: 'UNVERIFIED',
      officialFilingUrl: '',
      officialFilingSource: '',
      bseFilingVerified: false,
      bseQuoteMapped: false,
      periodAlignmentStatus: 'UNVERIFIED',
      providerSector: '',
      revenueGrowthPct: null,
      profitGrowthPct: null,
      roePct: null,
      rocePct: null,
      debtToEquity: null,
      interestCoverage: null,
      operatingCashFlowInr: null,
      freeCashFlowInr: null,
      earningsQualityStatus: '',
      valuationStatus: '',
      trailingPE: null,
      bookValuePerShare: null,
      priceToBook: null,
      marketCapInr: null,
      enterpriseValueInr: null,
      evToEbitda: null,
      sharesOutstanding: null,
      dividendYieldPct: null,
      profitGrowthClassification: undefined,
      interestCoverageStatus: undefined,
      promoterHoldingPct: null,
      fiiHoldingPct: null,
      diiHoldingPct: null,
      mfHoldingPct: null,
      promoterPledgePct: null,
      isFinancingFormat: undefined,
      publicHoldingPct: null,
      epsPrev: null,
      epsCurr: null,
      epsPrevPeriod: '',
      epsCurrPeriod: '',
      epsTtmPrev: null,
      epsTtmCurr: null,
      epsPrevProvenance: undefined,
      epsCurrProvenance: undefined,
      epsTtmPrevProvenance: undefined,
      epsTtmCurrProvenance: undefined,
      quarterlyHistory: undefined,
      annualYears: undefined,
      shareholdingQuarters: undefined,
      isEarningsDateEstimate: undefined,
      resultDateStatus: 'UNAVAILABLE',
      resultDateSource: undefined,
      resultDateUpdatedUtc: undefined,
      coverage: 'MISSING',
      availabilityStatus: 'MISSING',
      financialAuditStatus: 'BLOCKED',
      fundamentalFreshness: 'NOT_AVAILABLE',
      fundamentalAgeDays: null,
      fundamentalRemark: 'Abhi Mila Nahi (Not available on Screener.in / NSE XBRL / BSE Official Filing yet)',
      fundamentalSources: [],
      latestFilingDate: '',
      lastUpdatedUtc: '',
      checks: [],
      passCount: 0,
      failCount: 0,
      missingCount: 7,
      blockedCount: 7,
    };
  }

  private loadFundamentals(root: string): void {
    const file = path.join(root, 'data', 'inputs', 'fundamental_metrics.csv');
    if (!fs.existsSync(file)) return;
    const records = parseCsvRecords(fs.readFileSync(file, 'utf-8'));
    for (const r of records) {
      const sym = (r.TckrSymb || r.Symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const qPeriods = (r.IncomeQuarterPeriodsAvailable || '')
        .split(';')
        .map((p) => p.trim())
        .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p));
      const csvSource = (r.Source || '').trim();
      const csvSourceUrl = (r.SourceURL || '').trim();
      const csvIsYahoo =
        isYahooFundamentalSourceLabel(csvSource) || isYahooFundamentalSourceLabel(csvSourceUrl);
      // Historical-period metadata is filing evidence only when its declared source is an
      // explicitly recognized Indian official filing source. Yahoo/price-provider periods
      // must never establish corporate-filing support or seasoned-company status.
      if (
        !csvIsYahoo &&
        isOfficialIndianSourceLabel(csvSource) &&
        qPeriods.some((p) => p <= '2025-07-01')
      ) {
        this.multiYearCsvSymbols.add(sym);
      }

      const rawDeCsv = toNum(r.DebtToEquity);
      const rawIcCsv = toNum(r.InterestCoverage);
      const rawRoceCsv = toNum(r.ROCEPercent);
      const hasEbitCsv = toNum(r.EBITTTMINR) !== null;
      const csvCompanyName = (r.CompanyName || r.COMPANY_NAME || '').trim();
      const csvInstrumentType = (
        r.InstrumentType ||
        r.INSTRUMENT_TYPE ||
        r.AssetClass ||
        r.Board ||
        ''
      )
        .trim()
        .toUpperCase();
      const csvBasisRaw = (r.ReportingBasis || r.StatementBasis || '').trim().toUpperCase();
      const csvBasis: FundamentalReportingBasis =
        csvBasisRaw.includes('CONSOL')
          ? 'CONSOLIDATED'
          : csvBasisRaw.includes('STAND')
            ? 'STANDALONE'
            : 'UNKNOWN';
      const base: FundamentalProfile = {
        ...this.emptyFundamentalProfile(sym),
        asOfDate: r.AsOfDate || '',
        source: csvIsYahoo ? 'Yahoo Finance (Price Only — Unverified)' : csvSource,
        sourceUrl: csvIsYahoo ? '' : csvSourceUrl,
        reportingBasis: csvBasis,
        financialPeriodEnd: csvIsYahoo ? '' : r.FinancialPeriodEnd || '',
        publicationDate: r.PublicationDate || '',
        publicationDateStatus: r.PublicationDateStatus || '',
        officialFilingUrl: r.OfficialFilingURL || '',
        officialFilingSource: r.OfficialFilingSource || '',
        periodAlignmentStatus: r.MetricPeriodAlignmentStatus || '',
        providerSector: r.ProviderSector || '',
        companyName: csvCompanyName || undefined,
        instrumentType: csvInstrumentType || undefined,
        fundamentalSources:
          !csvIsYahoo && csvSource
            ? [csvSource === 'Screener.in' ? 'Screener.in (Secondary)' : csvSource]
            : [],
        lastUpdatedUtc: csvIsYahoo
          ? ''
          : r.DataRetrievedAtUTC || r.ValuationRetrievedAtUTC || r.AsOfDate || '',
        revenueGrowthPct: csvIsYahoo ? null : toNum(r.RevenueGrowthPct),
        profitGrowthPct: csvIsYahoo ? null : toNum(r.ProfitGrowthPct),
        roePct: csvIsYahoo ? null : toNum(r.ROEPercent),
        rocePct: csvIsYahoo ? null : rawRoceCsv === 0 && !hasEbitCsv ? null : rawRoceCsv,
        debtToEquity: csvIsYahoo ? null : rawDeCsv !== null && rawDeCsv >= 0 ? rawDeCsv : null,
        interestCoverage:
          csvIsYahoo
            ? null
            : rawIcCsv !== null && (rawIcCsv < 0 || rawIcCsv > 0.1)
              ? rawIcCsv
              : null,
        operatingCashFlowInr: csvIsYahoo ? null : toNum(r.OperatingCashFlowINR),
        freeCashFlowInr: csvIsYahoo ? null : toNum(r.FreeCashFlowINR),
        earningsQualityStatus: csvIsYahoo ? '' : r.EarningsQualityStatus || '',
        valuationStatus: csvIsYahoo ? '' : r.ValuationStatus || '',
        trailingPE: csvIsYahoo ? null : toNum(r.TrailingPE),
        priceToBook: csvIsYahoo ? null : toNum(r.PriceToBook),
        marketCapInr: toNum(r.MarketCapitalizationINR),
        enterpriseValueInr: csvIsYahoo ? null : toNum(r.EnterpriseValueINR),
        dividendYieldPct: csvIsYahoo ? null : toNum(r.DividendYieldPct),
        promoterHoldingPct: toNum(r.PromoterHoldingPct),
        fiiHoldingPct: toNum(r.FIIHoldingPct),
        diiHoldingPct: toNum(r.DIIHoldingPct),
        publicHoldingPct: toNum(r.PublicHoldingPct),
      };
      this.fundamentalsBySymbol.set(sym, this.recomputeChecks(base));
    }
  }

  private mergeFreeSourceCache(root: string): void {
    const file = path.join(root, 'data', 'research', 'fundamental_free_source_cache.csv');
    if (!fs.existsSync(file)) return;
    const records = parseCsvRecords(fs.readFileSync(file, 'utf-8'));
    const touched = new Set<string>();

    for (const r of records) {
      const sym = (r.Symbol || '').trim().toUpperCase();
      const metric = (r.Metric || '').trim();
      const val = toNum(r.Value);
      const verificationStatus = (r.VerificationStatus || '').trim();
      const provider = (r.Provider || '').trim();
      const sourceUrl = (r.SourceURL || '').trim();
      if (!sym || !metric || val === null) continue;
      // Reject corrupted unverified Moneycontrol scrapes AND reject Yahoo Finance as a fundamental source
      if (
        verificationStatus === 'UNVERIFIED_PUBLIC_PROVIDER_PERIOD_CAPTURED' ||
        provider === 'Moneycontrol' ||
        sourceUrl === 'https://www.moneycontrol.com/' ||
        isYahooFundamentalSourceLabel(provider) ||
        isYahooFundamentalSourceLabel(sourceUrl)
      ) {
        continue;
      }

      let prof = this.fundamentalsBySymbol.get(sym);
      if (!prof) {
        prof = this.emptyFundamentalProfile(sym);
        prof.source = provider || 'Free Source Cache';
        prof.sourceUrl = sourceUrl;
        prof.financialPeriodEnd = r.FinancialPeriod || '';
        prof.asOfDate = (r.RetrievedAtUTC || '').slice(0, 10);
        prof.lastUpdatedUtc = r.RetrievedAtUTC || '';
      } else if (!prof.lastUpdatedUtc && r.RetrievedAtUTC) {
        prof.lastUpdatedUtc = r.RetrievedAtUTC;
      }

      const evMap: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
        ...(prof.metricEvidence ?? {}),
      };
      const period = (r.FinancialPeriod || '').trim();
      let changed = false;
      const fillRatio = (k: SevenMetricKey, pType: FundamentalPeriodType, units: string, calc: string) => {
        evMap[k] = {
          period,
          periodType: pType,
          source: provider || 'Free Cache',
          sourceUrl,
          units,
          basis: prof!.reportingBasis || 'UNKNOWN',
          calculationBasis: calc,
        };
      };

      if (metric === 'RevenueGrowthPct' && prof.revenueGrowthPct === null) {
        prof.revenueGrowthPct = val;
        fillRatio('revenueGrowthPct', period ? 'QUARTERLY' : 'UNKNOWN', '%', `Cached YoY Revenue Growth (${period})`);
        changed = true;
      } else if (metric === 'ProfitGrowthPct' && prof.profitGrowthPct === null) {
        prof.profitGrowthPct = val;
        fillRatio('profitGrowthPct', period ? 'QUARTERLY' : 'UNKNOWN', '%', `Cached YoY Net Profit Growth (${period})`);
        changed = true;
      } else if (metric === 'ROEPercent' && prof.roePct === null) {
        prof.roePct = val;
        fillRatio('roePct', period ? 'ANNUAL' : 'UNKNOWN', '%', `Cached ROE (${period})`);
        changed = true;
      } else if (metric === 'ROCEPercent' && prof.rocePct === null) {
        prof.rocePct = val;
        fillRatio('rocePct', period ? 'ANNUAL' : 'UNKNOWN', '%', `Cached ROCE (${period})`);
        changed = true;
      } else if (metric === 'DebtToEquity' && prof.debtToEquity === null && val >= 0) {
        prof.debtToEquity = val;
        fillRatio('debtToEquity', period ? 'POINT_IN_TIME' : 'UNKNOWN', 'Ratio', `Cached Debt / Equity (${period})`);
        changed = true;
      } else if (
        metric === 'InterestCoverage' &&
        prof.interestCoverage === null &&
        (val < 0 || val > 0.1)
      ) {
        prof.interestCoverage = val;
        fillRatio('interestCoverage', period ? 'ANNUAL' : 'UNKNOWN', 'x', `Cached Interest Coverage (${period})`);
        changed = true;
      } else if (metric === 'PromoterHoldingPct' && prof.promoterHoldingPct === null) {
        prof.promoterHoldingPct = val;
        changed = true;
      } else if (metric === 'FIIHoldingPct' && prof.fiiHoldingPct === null) {
        prof.fiiHoldingPct = val;
        changed = true;
      } else if (metric === 'DIIHoldingPct' && prof.diiHoldingPct === null) {
        prof.diiHoldingPct = val;
        changed = true;
      } else if (metric === 'PublicHoldingPct' && prof.publicHoldingPct === null) {
        prof.publicHoldingPct = val;
        changed = true;
      }

      if (changed) {
        prof.metricEvidence = evMap;
        if (provider && !prof.fundamentalSources.includes(provider)) {
          prof.fundamentalSources = [...prof.fundamentalSources, provider];
        }
        if (prof.source && !prof.source.includes(provider) && provider) {
          prof.source = `${prof.source} + ${provider}`;
        }
        this.fundamentalsBySymbol.set(sym, prof);
        touched.add(sym);
      }
    }

    for (const sym of touched) {
      const prof = this.fundamentalsBySymbol.get(sym);
      if (prof) {
        this.fundamentalsBySymbol.set(sym, this.recomputeChecks(prof));
      }
    }
  }

  private isVerifiedFundamentalOverride(rec: {
    source?: string;
    sourceUrl?: string;
    sources?: string[];
    bseFilingVerified?: boolean;
    officialFilingSource?: string;
    bseFilingPeriod?: string;
    bseFilingUrl?: string;
  }): boolean {
    const srcs = rec.sources || [];
    const { bseFilingVerified } = this.resolveRecordBseProvenance(rec);
    if (
      srcs.some((s) => isScreenerSourceLabel(s) || s === 'TestFixture') ||
      bseFilingVerified
    ) {
      return true;
    }
    const rawSource = (rec.source || '').toLowerCase();
    const rawUrl = (rec.sourceUrl || '').toLowerCase();
    if (rawSource.includes('testfixture') || rawSource.includes('screener')) return true;
    if (
      srcs.includes('NSE XBRL') &&
      !isYahooFundamentalSourceLabel(rawSource) &&
      !isYahooFundamentalSourceLabel(rawUrl) &&
      !srcs.some((s) => isYahooFundamentalSourceLabel(s))
    ) {
      return true;
    }
    return false;
  }

  private mergeLiveOverrides(): void {
    const overrides = loadLiveFundamentalOverrides(this.engineOptions.rootDir);
    for (const [rawSym, rec] of Object.entries(overrides)) {
      if (!rec || isYahooOnlyOverrideRecord(rec)) continue;
      const sym = rawSym.trim().toUpperCase();
      const existing = this.fundamentalsBySymbol.get(sym) ?? this.emptyFundamentalProfile(sym);
      const recVerified = this.isVerifiedFundamentalOverride(rec);
      const { bseFilingVerified, bseQuoteMapped } = this.resolveRecordBseProvenance(rec);

      const recBasis: FundamentalReportingBasis = rec.reportingBasis || 'UNKNOWN';
      const existingBasis: FundamentalReportingBasis = existing.reportingBasis || 'UNKNOWN';
      const existingHasVerified = this.hasVerifiedFundamentalSource(existing);
      const existingHasOfficial = hasAnyOfficialMetricEvidence(existing.metricEvidence);
      const recHasOfficial = hasAnyOfficialMetricEvidence(rec.metricEvidence);
      const basisCompatible =
        !existingHasVerified ||
        recBasis === 'UNKNOWN' ||
        existingBasis === 'UNKNOWN' ||
        recBasis === existingBasis;
      const baseForMetrics =
        recVerified && !basisCompatible && (!existingHasOfficial || recHasOfficial)
          ? this.emptyFundamentalProfile(sym)
          : existing;

      const normalizedRecSources: string[] = [];
      for (const s of rec.sources || []) {
        if (!s || isYahooFundamentalSourceLabel(s)) continue;
        if (s === 'Screener.in' || s === 'Screener.in (Secondary)') {
          normalizedRecSources.push('Screener.in (Secondary)');
        } else if (s === 'BSE Official Filing' || (s === 'BSE Official' && bseFilingVerified)) {
          normalizedRecSources.push('BSE Official Filing');
        } else if (s === 'BSE Official' || s === 'BSE (.BO)' || s === 'BSE Live Quote') {
          normalizedRecSources.push('BSE Live Quote');
        } else {
          normalizedRecSources.push(s);
        }
      }

      const mergedSources = Array.from(
        new Set([
          ...(baseForMetrics.fundamentalSources || []).filter(
            (s) => !isYahooFundamentalSourceLabel(s) && s !== 'BSE (.BO)'
          ),
          ...normalizedRecSources,
        ])
      );

      if (!recVerified) {
        // Yahoo-only / BSE-quote-only record: preserve non-financial metadata & filing link, NEVER promote Yahoo ratios
        const merged: FundamentalProfile = {
          ...existing,
          providerSector: rec.providerSector || existing.providerSector,
          companyName: rec.companyName || existing.companyName,
          instrumentType:
            (rec.instrumentType || '').trim().toUpperCase() || existing.instrumentType,
          firstTradeDateIso: rec.firstTradeDateIso || existing.firstTradeDateIso,
          nextEarningsDate:
            existing.resultDateStatus === 'OFFICIAL' && existing.nextEarningsDate
              ? existing.nextEarningsDate
              : rec.nextEarningsDate || existing.nextEarningsDate,
          isEarningsDateEstimate:
            existing.resultDateStatus === 'OFFICIAL'
              ? false
              : rec.isEarningsDateEstimate ?? existing.isEarningsDateEstimate,
          resultDateStatus:
            existing.resultDateStatus === 'OFFICIAL'
              ? 'OFFICIAL'
              : rec.resultDateStatus || (rec.nextEarningsDate ? 'ESTIMATED' : existing.resultDateStatus || 'UNAVAILABLE'),
          resultDateSource:
            existing.resultDateStatus === 'OFFICIAL'
              ? existing.resultDateSource
              : rec.resultDateSource || existing.resultDateSource,
          resultDateUpdatedUtc:
            existing.resultDateStatus === 'OFFICIAL'
              ? existing.resultDateUpdatedUtc
              : rec.resultDateUpdatedUtc || existing.resultDateUpdatedUtc,
          marketCapInr: rec.marketCapInr ?? existing.marketCapInr,
          publicationDate: rec.publicationDate || existing.publicationDate,
          officialFilingUrl: rec.officialFilingUrl || existing.officialFilingUrl,
          officialFilingSource: rec.officialFilingSource || existing.officialFilingSource,
          bseFilingVerified: Boolean(existing.bseFilingVerified || bseFilingVerified),
          bseQuoteMapped: Boolean(existing.bseQuoteMapped || bseQuoteMapped),
          bseScripCode: rec.bseScripCode || existing.bseScripCode,
          fundamentalSources: mergedSources,
          source:
            existingHasVerified
              ? existing.source
              : isYahooFundamentalSourceLabel(rec.source || '') ||
                  (rec.sources || []).some((s) => isYahooFundamentalSourceLabel(s))
                ? 'Yahoo Finance (Price Only — Unverified)'
                : bseQuoteMapped
                  ? 'BSE Live Quote (Quote Only — Unverified)'
                  : existing.source,
        };
        this.fundamentalsBySymbol.set(sym, this.recomputeChecks(merged));
        continue;
      }

      const recDe = this.finiteOrNull(rec.debtToEquity);
      const validRecDe =
        recDe !== null && recDe >= 0 ? recDe : baseForMetrics.debtToEquity;
      const sanitizedRecIc = sanitizeInterestCoverageValue({
        interestCoverage: rec.interestCoverage,
        interestCoverageStatus: rec.interestCoverageStatus,
        debtToEquity: validRecDe,
        metricEvidence: rec.metricEvidence,
      });
      const sanitizedBaseIc = sanitizeInterestCoverageValue({
        interestCoverage: baseForMetrics.interestCoverage,
        interestCoverageStatus: baseForMetrics.interestCoverageStatus,
        debtToEquity: validRecDe,
        metricEvidence: baseForMetrics.metricEvidence,
      });
      const validRecIc = sanitizedRecIc !== null ? sanitizedRecIc : sanitizedBaseIc;
      const resolvedIcStatus =
        rec.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE'
          ? 'DEBT_FREE'
          : rec.interestCoverageStatus ?? baseForMetrics.interestCoverageStatus;

      const preservedSeven = mergeSevenMetricsWithOfficialPreservation({
        incomingValues: {
          revenueGrowthPct: this.finiteOrNull(rec.revenueGrowthPct),
          profitGrowthPct: this.finiteOrNull(rec.profitGrowthPct),
          roePct: this.finiteOrNull(rec.roePct),
          rocePct: this.finiteOrNull(rec.rocePct),
          debtToEquity: recDe !== null && recDe >= 0 ? recDe : null,
          interestCoverage: sanitizedRecIc,
          operatingCashFlowInr: this.finiteOrNull(rec.operatingCashFlowInr),
        },
        incomingEvidence: rec.metricEvidence,
        existingValues: {
          revenueGrowthPct: baseForMetrics.revenueGrowthPct,
          profitGrowthPct: baseForMetrics.profitGrowthPct,
          roePct: baseForMetrics.roePct,
          rocePct: baseForMetrics.rocePct,
          debtToEquity: baseForMetrics.debtToEquity,
          interestCoverage: sanitizedBaseIc,
          operatingCashFlowInr: baseForMetrics.operatingCashFlowInr,
        },
        existingEvidence: baseForMetrics.metricEvidence,
      });

      const merged: FundamentalProfile = {
        ...baseForMetrics,
        asOfDate: rec.asOfDate || baseForMetrics.asOfDate,
        source: rec.source || baseForMetrics.source,
        sourceUrl: rec.sourceUrl || baseForMetrics.sourceUrl,
        reportingBasis: recBasis !== 'UNKNOWN' ? recBasis : existingBasis,
        financialPeriodEnd: rec.financialPeriodEnd || baseForMetrics.financialPeriodEnd,
        publicationDate: rec.publicationDate || baseForMetrics.publicationDate,
        officialFilingUrl: rec.officialFilingUrl || baseForMetrics.officialFilingUrl,
        officialFilingSource: rec.officialFilingSource || baseForMetrics.officialFilingSource,
        bseFilingVerified: Boolean(baseForMetrics.bseFilingVerified || bseFilingVerified),
        bseQuoteMapped: Boolean(baseForMetrics.bseQuoteMapped || bseQuoteMapped || bseFilingVerified),
        bseScripCode: rec.bseScripCode || baseForMetrics.bseScripCode,
        bseFilingPeriod: rec.bseFilingPeriod || baseForMetrics.bseFilingPeriod,
        fundamentalSources: mergedSources,
        lastUpdatedUtc: rec.fetchedAtUtc || rec.asOfDate || baseForMetrics.lastUpdatedUtc,
        providerSector: rec.providerSector || existing.providerSector,
        revenueGrowthPct: preservedSeven.values.revenueGrowthPct,
        profitGrowthPct: preservedSeven.values.profitGrowthPct,
        profitGrowthClassification:
          rec.profitGrowthClassification ?? baseForMetrics.profitGrowthClassification,
        roePct: preservedSeven.values.roePct,
        rocePct: preservedSeven.values.rocePct,
        debtToEquity: preservedSeven.values.debtToEquity,
        interestCoverage: preservedSeven.values.interestCoverage,
        interestCoverageStatus:
          preservedSeven.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE'
            ? 'DEBT_FREE'
            : resolvedIcStatus,
        operatingCashFlowInr: preservedSeven.values.operatingCashFlowInr,
        freeCashFlowInr:
          this.finiteOrNull(rec.freeCashFlowInr) ?? baseForMetrics.freeCashFlowInr,
        trailingPE: rec.trailingPE ?? baseForMetrics.trailingPE,
        bookValuePerShare:
          this.finiteOrNull(rec.bookValuePerShare) ?? baseForMetrics.bookValuePerShare ?? null,
        priceToBook: rec.priceToBook ?? baseForMetrics.priceToBook,
        marketCapInr: rec.marketCapInr ?? existing.marketCapInr,
        enterpriseValueInr: rec.enterpriseValueInr ?? baseForMetrics.enterpriseValueInr,
        evToEbitda: this.finiteOrNull(rec.evToEbitda) ?? baseForMetrics.evToEbitda ?? null,
        sharesOutstanding:
          this.finiteOrNull(rec.sharesOutstanding) ?? baseForMetrics.sharesOutstanding ?? null,
        dividendYieldPct: rec.dividendYieldPct ?? baseForMetrics.dividendYieldPct,
        promoterHoldingPct: rec.promoterHoldingPct ?? existing.promoterHoldingPct,
        fiiHoldingPct: rec.fiiHoldingPct ?? existing.fiiHoldingPct,
        diiHoldingPct: rec.diiHoldingPct ?? existing.diiHoldingPct,
        mfHoldingPct: rec.mfHoldingPct ?? existing.mfHoldingPct ?? null,
        promoterPledgePct: rec.promoterPledgePct ?? existing.promoterPledgePct ?? null,
        isFinancingFormat: rec.isFinancingFormat ?? baseForMetrics.isFinancingFormat,
        publicHoldingPct: rec.publicHoldingPct ?? existing.publicHoldingPct,
        shareholdingQuarters:
          Array.isArray(rec.shareholdingQuarters) && rec.shareholdingQuarters.length > 0
            ? rec.shareholdingQuarters
            : existing.shareholdingQuarters,
        ...mergeQuarterlyEpsPair(rec, baseForMetrics),
        epsTtmPrev: rec.epsTtmPrev ?? baseForMetrics.epsTtmPrev,
        epsTtmCurr: rec.epsTtmCurr ?? baseForMetrics.epsTtmCurr,
        epsTtmPrevProvenance: mergeEpsFieldProvenance(
          rec.epsTtmPrev !== null && rec.epsTtmPrev !== undefined,
          rec.epsTtmPrevProvenance,
          baseForMetrics.epsTtmPrev !== null,
          baseForMetrics.epsTtmPrevProvenance,
        ),
        epsTtmCurrProvenance: mergeEpsFieldProvenance(
          rec.epsTtmCurr !== null && rec.epsTtmCurr !== undefined,
          rec.epsTtmCurrProvenance,
          baseForMetrics.epsTtmCurr !== null,
          baseForMetrics.epsTtmCurrProvenance,
        ),
        firstTradeDateIso: rec.firstTradeDateIso || existing.firstTradeDateIso,
        nextEarningsDate:
          rec.resultDateStatus === 'OFFICIAL' && rec.nextEarningsDate
            ? rec.nextEarningsDate
            : existing.resultDateStatus === 'OFFICIAL' && existing.nextEarningsDate
              ? existing.nextEarningsDate
              : rec.nextEarningsDate || existing.nextEarningsDate,
        isEarningsDateEstimate:
          rec.resultDateStatus === 'OFFICIAL' || existing.resultDateStatus === 'OFFICIAL'
            ? false
            : rec.isEarningsDateEstimate ?? existing.isEarningsDateEstimate,
        resultDateStatus:
          rec.resultDateStatus === 'OFFICIAL' || existing.resultDateStatus === 'OFFICIAL'
            ? 'OFFICIAL'
            : rec.resultDateStatus || (rec.nextEarningsDate ? 'ESTIMATED' : existing.resultDateStatus || 'UNAVAILABLE'),
        resultDateSource:
          rec.resultDateStatus === 'OFFICIAL'
            ? rec.resultDateSource || 'BSE/NSE Official Filing'
            : existing.resultDateStatus === 'OFFICIAL'
              ? existing.resultDateSource
              : rec.resultDateSource || existing.resultDateSource,
        resultDateUpdatedUtc:
          rec.resultDateUpdatedUtc || existing.resultDateUpdatedUtc,
        quarterlyHistory:
          rec.quarterlyHistory && rec.quarterlyHistory.length > 0
            ? rec.quarterlyHistory
            : baseForMetrics.quarterlyHistory,
        annualYears:
          Array.isArray(rec.annualYears) && rec.annualYears.length > 0
            ? rec.annualYears
            : baseForMetrics.annualYears,
        companyName: rec.companyName || existing.companyName,
        instrumentType:
          (rec.instrumentType || '').trim().toUpperCase() || existing.instrumentType,
        metricEvidence: preservedSeven.metricEvidence,
      };
      this.fundamentalsBySymbol.set(sym, this.recomputeChecks(merged));
    }
    this.fundamentalsRevision += 1;
  }

  private isIncomingFundamentalOlder(
    rec: { financialPeriodEnd?: string; fetchedAtUtc?: string; asOfDate?: string },
    existing: FundamentalProfile
  ): boolean {
    if (!this.hasVerifiedFundamentalSource(existing)) return false;
    const recPeriod = this.isValidIsoDate(rec.financialPeriodEnd) ? rec.financialPeriodEnd : '';
    const existingPeriod = this.isValidIsoDate(existing.financialPeriodEnd)
      ? existing.financialPeriodEnd
      : '';

    if (recPeriod && existingPeriod) {
      if (recPeriod < existingPeriod) return true;
      if (recPeriod > existingPeriod) return false;
    } else if (!recPeriod && existingPeriod) {
      return true;
    } else if (recPeriod && !existingPeriod) {
      return false;
    }

    const recTs = Date.parse(rec.fetchedAtUtc || rec.asOfDate || '');
    const existingTs = Date.parse(existing.lastUpdatedUtc || existing.asOfDate || '');
    if (Number.isFinite(recTs) && Number.isFinite(existingTs)) {
      return recTs < existingTs;
    }
    return false;
  }

  private mergeIndianFundamentalsCache(): void {
    const cache = loadIndianFundamentalsCache(this.engineOptions.rootDir);
    for (const [rawSym, rec] of Object.entries(cache)) {
      if (!rec) continue;
      const sym = rawSym.trim().toUpperCase();
      const existing = this.fundamentalsBySymbol.get(sym) ?? this.emptyFundamentalProfile(sym);
      const recVerified = this.isVerifiedFundamentalOverride(rec);
      const { bseFilingVerified, bseQuoteMapped } = this.resolveRecordBseProvenance(rec);
      if (!recVerified) continue;

      const recBasis: FundamentalReportingBasis = rec.reportingBasis || 'UNKNOWN';
      const existingBasis: FundamentalReportingBasis = existing.reportingBasis || 'UNKNOWN';
      const existingHasVerified = this.hasVerifiedFundamentalSource(existing);
      const basisCompatible =
        !existingHasVerified ||
        recBasis === 'UNKNOWN' ||
        existingBasis === 'UNKNOWN' ||
        recBasis === existingBasis;

      // P0-1: Guard against older indian_fundamentals_cache entries overwriting newer
      // live_fundamental_overrides data; still safely backfill missing extended fields.
      if (this.isIncomingFundamentalOlder(rec, existing)) {
        const backfilled: FundamentalProfile = {
          ...existing,
          companyName: existing.companyName || rec.companyName,
          providerSector: existing.providerSector || rec.providerSector,
          bseScripCode: existing.bseScripCode || rec.bseScripCode,
          bookValuePerShare:
            existing.bookValuePerShare ?? this.finiteOrNull(rec.bookValuePerShare) ?? null,
          sharesOutstanding:
            existing.sharesOutstanding ?? this.finiteOrNull(rec.sharesOutstanding) ?? null,
          evToEbitda: existing.evToEbitda ?? this.finiteOrNull(rec.evToEbitda) ?? null,
          isFinancingFormat: existing.isFinancingFormat ?? rec.isFinancingFormat,
          freeCashFlowInr:
            existing.freeCashFlowInr ?? this.finiteOrNull(rec.freeCashFlowInr),
          marketCapInr: existing.marketCapInr ?? rec.marketCapInr,
          enterpriseValueInr:
            existing.enterpriseValueInr ?? (basisCompatible ? rec.enterpriseValueInr : null),
          dividendYieldPct:
            existing.dividendYieldPct ?? (basisCompatible ? rec.dividendYieldPct : null),
          promoterHoldingPct: existing.promoterHoldingPct ?? rec.promoterHoldingPct,
          fiiHoldingPct: existing.fiiHoldingPct ?? rec.fiiHoldingPct,
          diiHoldingPct: existing.diiHoldingPct ?? rec.diiHoldingPct,
          mfHoldingPct: existing.mfHoldingPct ?? rec.mfHoldingPct ?? null,
          promoterPledgePct: existing.promoterPledgePct ?? rec.promoterPledgePct ?? null,
          publicHoldingPct: existing.publicHoldingPct ?? rec.publicHoldingPct,
          shareholdingQuarters:
            Array.isArray(existing.shareholdingQuarters) && existing.shareholdingQuarters.length > 0
              ? existing.shareholdingQuarters
              : rec.shareholdingQuarters,
          quarterlyHistory:
            Array.isArray(existing.quarterlyHistory) && existing.quarterlyHistory.length > 0
              ? existing.quarterlyHistory
              : basisCompatible
                ? rec.quarterlyHistory
                : existing.quarterlyHistory,
          annualYears:
            Array.isArray(existing.annualYears) && existing.annualYears.length > 0
              ? existing.annualYears
              : basisCompatible
                ? rec.annualYears
                : existing.annualYears,
        };
        this.fundamentalsBySymbol.set(sym, this.recomputeChecks(backfilled));
        continue;
      }

      const existingHasOfficial = hasAnyOfficialMetricEvidence(existing.metricEvidence);
      const recHasOfficial = hasAnyOfficialMetricEvidence(rec.metricEvidence);
      const baseForMetrics =
        !basisCompatible && (!existingHasOfficial || recHasOfficial)
          ? this.emptyFundamentalProfile(sym)
          : existing;

      const normalizedRecSources: string[] = [];
      for (const s of rec.sources || []) {
        if (!s || isYahooFundamentalSourceLabel(s)) continue;
        if (s === 'Screener.in' || s === 'Screener.in (Secondary)') {
          normalizedRecSources.push('Screener.in (Secondary)');
        } else if (s === 'BSE Official Filing' || (s === 'BSE Official' && bseFilingVerified)) {
          normalizedRecSources.push('BSE Official Filing');
        } else if (s === 'BSE Official' || s === 'BSE (.BO)' || s === 'BSE Live Quote') {
          normalizedRecSources.push('BSE Live Quote');
        } else {
          normalizedRecSources.push(s);
        }
      }
      const mergedSources = Array.from(
        new Set([
          ...(baseForMetrics.fundamentalSources || []).filter(
            (s) => !isYahooFundamentalSourceLabel(s) && s !== 'BSE (.BO)'
          ),
          ...normalizedRecSources,
        ])
      );
      const recDe = this.finiteOrNull(rec.debtToEquity);
      const validRecDe = recDe !== null && recDe >= 0 ? recDe : baseForMetrics.debtToEquity;
      const sanitizedRecIc = sanitizeInterestCoverageValue({
        interestCoverage: rec.interestCoverage,
        interestCoverageStatus: rec.interestCoverageStatus,
        debtToEquity: validRecDe,
        metricEvidence: rec.metricEvidence,
      });
      const sanitizedBaseIc = sanitizeInterestCoverageValue({
        interestCoverage: baseForMetrics.interestCoverage,
        interestCoverageStatus: baseForMetrics.interestCoverageStatus,
        debtToEquity: validRecDe,
        metricEvidence: baseForMetrics.metricEvidence,
      });

      const preservedSeven = mergeSevenMetricsWithOfficialPreservation({
        incomingValues: {
          revenueGrowthPct: this.finiteOrNull(rec.revenueGrowthPct),
          profitGrowthPct: this.finiteOrNull(rec.profitGrowthPct),
          roePct: this.finiteOrNull(rec.roePct),
          rocePct: this.finiteOrNull(rec.rocePct),
          debtToEquity: recDe !== null && recDe >= 0 ? recDe : null,
          interestCoverage: sanitizedRecIc,
          operatingCashFlowInr: this.finiteOrNull(rec.operatingCashFlowInr),
        },
        incomingEvidence: rec.metricEvidence,
        existingValues: {
          revenueGrowthPct: baseForMetrics.revenueGrowthPct,
          profitGrowthPct: baseForMetrics.profitGrowthPct,
          roePct: baseForMetrics.roePct,
          rocePct: baseForMetrics.rocePct,
          debtToEquity: baseForMetrics.debtToEquity,
          interestCoverage: sanitizedBaseIc,
          operatingCashFlowInr: baseForMetrics.operatingCashFlowInr,
        },
        existingEvidence: baseForMetrics.metricEvidence,
      });

      const merged: FundamentalProfile = {
        ...baseForMetrics,
        asOfDate: rec.asOfDate || baseForMetrics.asOfDate,
        source: rec.source || baseForMetrics.source,
        sourceUrl: rec.sourceUrl || baseForMetrics.sourceUrl,
        reportingBasis: recBasis !== 'UNKNOWN' ? recBasis : existingBasis,
        financialPeriodEnd: rec.financialPeriodEnd || baseForMetrics.financialPeriodEnd,
        publicationDate: rec.publicationDate || baseForMetrics.publicationDate,
        officialFilingUrl: rec.officialFilingUrl || baseForMetrics.officialFilingUrl,
        officialFilingSource: rec.officialFilingSource || baseForMetrics.officialFilingSource,
        bseFilingVerified: Boolean(baseForMetrics.bseFilingVerified || bseFilingVerified),
        bseQuoteMapped: Boolean(baseForMetrics.bseQuoteMapped || bseQuoteMapped || bseFilingVerified),
        bseScripCode: rec.bseScripCode || baseForMetrics.bseScripCode,
        bseFilingUrl: rec.bseFilingUrl || baseForMetrics.bseFilingUrl,
        bseFilingPeriod: rec.bseFilingPeriod || baseForMetrics.bseFilingPeriod,
        fundamentalSources: mergedSources,
        lastUpdatedUtc: rec.fetchedAtUtc || baseForMetrics.lastUpdatedUtc,
        companyName: rec.companyName || existing.companyName,
        instrumentType:
          (rec.instrumentType || '').trim().toUpperCase() || existing.instrumentType,
        providerSector: rec.providerSector || existing.providerSector,
        nextEarningsDate:
          rec.resultDateStatus === 'OFFICIAL' && rec.nextEarningsDate
            ? rec.nextEarningsDate
            : existing.resultDateStatus === 'OFFICIAL' && existing.nextEarningsDate
              ? existing.nextEarningsDate
              : rec.nextEarningsDate || existing.nextEarningsDate,
        isEarningsDateEstimate:
          rec.resultDateStatus === 'OFFICIAL' || existing.resultDateStatus === 'OFFICIAL'
            ? false
            : rec.isEarningsDateEstimate ?? existing.isEarningsDateEstimate,
        resultDateStatus:
          rec.resultDateStatus === 'OFFICIAL' || existing.resultDateStatus === 'OFFICIAL'
            ? 'OFFICIAL'
            : rec.resultDateStatus || (rec.nextEarningsDate ? 'ESTIMATED' : existing.resultDateStatus || 'UNAVAILABLE'),
        resultDateSource:
          rec.resultDateStatus === 'OFFICIAL'
            ? rec.resultDateSource || 'BSE Forthcoming Results'
            : existing.resultDateStatus === 'OFFICIAL'
              ? existing.resultDateSource
              : rec.resultDateSource || existing.resultDateSource,
        resultDateUpdatedUtc:
          rec.resultDateUpdatedUtc || existing.resultDateUpdatedUtc,
        quarterlyHistory:
          rec.quarterlyHistory && rec.quarterlyHistory.length > 0
            ? rec.quarterlyHistory
            : baseForMetrics.quarterlyHistory,
        annualYears:
          Array.isArray(rec.annualYears) && rec.annualYears.length > 0
            ? rec.annualYears
            : baseForMetrics.annualYears,
        revenueGrowthPct: preservedSeven.values.revenueGrowthPct,
        profitGrowthPct: preservedSeven.values.profitGrowthPct,
        profitGrowthClassification:
          rec.profitGrowthClassification ?? baseForMetrics.profitGrowthClassification,
        roePct: preservedSeven.values.roePct,
        rocePct: preservedSeven.values.rocePct,
        debtToEquity: preservedSeven.values.debtToEquity,
        interestCoverage: preservedSeven.values.interestCoverage,
        interestCoverageStatus:
          preservedSeven.metricEvidence?.interestCoverage?.statusDetail === 'DEBT_FREE'
            ? 'DEBT_FREE'
            : rec.interestCoverageStatus ?? baseForMetrics.interestCoverageStatus,
        operatingCashFlowInr: preservedSeven.values.operatingCashFlowInr,
        freeCashFlowInr:
          this.finiteOrNull(rec.freeCashFlowInr) ?? baseForMetrics.freeCashFlowInr,
        trailingPE: rec.trailingPE ?? baseForMetrics.trailingPE,
        bookValuePerShare:
          this.finiteOrNull(rec.bookValuePerShare) ?? baseForMetrics.bookValuePerShare ?? null,
        priceToBook: rec.priceToBook ?? baseForMetrics.priceToBook,
        marketCapInr: rec.marketCapInr ?? existing.marketCapInr,
        enterpriseValueInr: rec.enterpriseValueInr ?? baseForMetrics.enterpriseValueInr,
        evToEbitda: this.finiteOrNull(rec.evToEbitda) ?? baseForMetrics.evToEbitda ?? null,
        sharesOutstanding:
          this.finiteOrNull(rec.sharesOutstanding) ?? baseForMetrics.sharesOutstanding ?? null,
        dividendYieldPct: rec.dividendYieldPct ?? baseForMetrics.dividendYieldPct,
        promoterHoldingPct: rec.promoterHoldingPct ?? existing.promoterHoldingPct,
        fiiHoldingPct: rec.fiiHoldingPct ?? existing.fiiHoldingPct,
        diiHoldingPct: rec.diiHoldingPct ?? existing.diiHoldingPct,
        mfHoldingPct: rec.mfHoldingPct ?? existing.mfHoldingPct ?? null,
        promoterPledgePct: rec.promoterPledgePct ?? existing.promoterPledgePct ?? null,
        isFinancingFormat: rec.isFinancingFormat ?? baseForMetrics.isFinancingFormat,
        publicHoldingPct: rec.publicHoldingPct ?? existing.publicHoldingPct,
        shareholdingQuarters:
          Array.isArray(rec.shareholdingQuarters) && rec.shareholdingQuarters.length > 0
            ? rec.shareholdingQuarters
            : existing.shareholdingQuarters,
        ...mergeQuarterlyEpsPair(rec, baseForMetrics),
        epsTtmPrev: rec.epsTtmPrev ?? baseForMetrics.epsTtmPrev,
        epsTtmCurr: rec.epsTtmCurr ?? baseForMetrics.epsTtmCurr,
        epsTtmPrevProvenance: mergeEpsFieldProvenance(
          rec.epsTtmPrev !== null && rec.epsTtmPrev !== undefined,
          rec.epsTtmPrevProvenance,
          baseForMetrics.epsTtmPrev !== null,
          baseForMetrics.epsTtmPrevProvenance,
        ),
        epsTtmCurrProvenance: mergeEpsFieldProvenance(
          rec.epsTtmCurr !== null && rec.epsTtmCurr !== undefined,
          rec.epsTtmCurrProvenance,
          baseForMetrics.epsTtmCurr !== null,
          baseForMetrics.epsTtmCurrProvenance,
        ),
        metricEvidence: preservedSeven.metricEvidence,
      };
      this.fundamentalsBySymbol.set(sym, this.recomputeChecks(merged));
    }
    this.fundamentalsRevision += 1;
  }

  private mergeScreenerShareholding(root: string): void {
    const file = path.join(root, 'data', 'research', 'bot_screener_cache.json');
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<
          string,
          {
            latestPromoterPct?: number | null;
            latestFiiPct?: number | null;
            latestDiiPct?: number | null;
            latestMfPct?: number | null;
            quarters?: FundamentalProfile['shareholdingQuarters'];
          }
        >;
        if (parsed && typeof parsed === 'object') {
          for (const [rawSym, rec] of Object.entries(parsed)) {
            const sym = rawSym.trim().toUpperCase();
            const prof = this.fundamentalsBySymbol.get(sym);
            if (!prof || !rec) continue;
            if (typeof rec.latestFiiPct === 'number' && Number.isFinite(rec.latestFiiPct)) {
              prof.fiiHoldingPct = prof.fiiHoldingPct ?? rec.latestFiiPct;
            }
            if (typeof rec.latestDiiPct === 'number' && Number.isFinite(rec.latestDiiPct)) {
              prof.diiHoldingPct = prof.diiHoldingPct ?? rec.latestDiiPct;
            }
            if (typeof rec.latestMfPct === 'number' && Number.isFinite(rec.latestMfPct)) {
              prof.mfHoldingPct = prof.mfHoldingPct ?? rec.latestMfPct;
            }
            if (
              Array.isArray(rec.quarters) &&
              rec.quarters.length > 0 &&
              (!prof.shareholdingQuarters || prof.shareholdingQuarters.length === 0)
            ) {
              prof.shareholdingQuarters = rec.quarters;
            }
            if (
              typeof rec.latestPromoterPct === 'number' &&
              Number.isFinite(rec.latestPromoterPct)
            ) {
              const sumWithExisting =
                (prof.promoterHoldingPct ?? 0) +
                (prof.fiiHoldingPct ?? 0) +
                (prof.diiHoldingPct ?? 0) +
                (prof.publicHoldingPct ?? 0);
              if (prof.promoterHoldingPct === null || sumWithExisting > 100.5) {
                prof.promoterHoldingPct = rec.latestPromoterPct;
              }
            }
          }
        }
      } catch {
        // non-fatal cache read failure
      }
    }

    // Reconcile total shareholding percentages <= 100%
    for (const prof of this.fundamentalsBySymbol.values()) {
      const prom = prof.promoterHoldingPct ?? 0;
      const fii = prof.fiiHoldingPct ?? 0;
      const dii = prof.diiHoldingPct ?? 0;
      const pub = prof.publicHoldingPct;
      if (pub !== null && prom + fii + dii + pub > 100.5) {
        prof.publicHoldingPct = Number(Math.max(0, 100 - prom - fii - dii).toFixed(2));
      }
    }
  }

  private loadBseScripSymbols(root: string): void {
    const file = path.join(root, 'data', 'research', 'bse_scrip_map.json');
    if (!fs.existsSync(file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [rawSym, code] of Object.entries(parsed)) {
        const sym = rawSym.trim().toUpperCase();
        if (sym && typeof code === 'string' && code.trim().length > 0) {
          this.bseScripSymbols.add(sym);
        }
      }
    } catch {
      // non-fatal optional map read error
    }
  }

  private loadXbrlFilings(root: string): void {
    const file = path.join(root, 'outputs', 'v8_official_financial_results_filings.csv');
    if (!fs.existsSync(file)) return;
    const records = parseCsvRecords(fs.readFileSync(file, 'utf-8'));
    this.xbrlTotalCount = records.length;
    for (const r of records) {
      const sym = (r.TckrSymb || '').trim().toUpperCase();
      if (!sym) continue;
      const item: XbrlFiling = {
        symbol: sym,
        financialPeriodEnd: r.FinancialPeriodEnd || '',
        publicationDate: r.PublicationDate || '',
        publicationDateStatus: r.PublicationDateStatus || '',
        filingDescription: r.FilingDescription || '',
        officialFilingUrl: r.OfficialFilingURL || '',
        officialSource: r.OfficialSource || '',
        retrievedAtUtc: r.RetrievedAtUTC || '',
      };
      const existing = this.xbrlBySymbol.get(sym);
      if (existing) existing.push(item);
      else this.xbrlBySymbol.set(sym, [item]);
    }
    for (const [symbol, list] of this.xbrlBySymbol.entries()) {
      this.xbrlBySymbol.set(symbol, sortNseXbrlFilings(list));
    }
  }

  private signalKey(symbol: string, eodDate: string): string {
    return `${eodDate.trim()}::${symbol.trim().toUpperCase()}`;
  }

  private getSignalStatusFilePath(root = this.getRootDir()): string {
    return path.join(root, 'data', 'signal_history', 'signal_session_status.json');
  }

  private getSignalSessionsDirPath(root = this.getRootDir()): string {
    return path.join(root, 'data', 'signal_history', 'sessions');
  }

  private getSignalSessionFilePath(eodDate: string, root = this.getRootDir()): string {
    return path.join(this.getSignalSessionsDirPath(root), `${eodDate}.json`);
  }

  private isValidSignalStatusStore(parsed: unknown): parsed is {
    version?: number;
    updatedAtUtc?: string;
    sessions: Record<string, SignalSessionProcessingRecord>;
  } {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as { sessions?: unknown };
    return Boolean(obj.sessions && typeof obj.sessions === 'object' && !Array.isArray(obj.sessions));
  }

  private validateSignalSessionPayloadObject(
    parsed: unknown,
    eodDate: string,
    expectedSignalCount?: number
  ): { valid: boolean; reason?: string } {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, reason: 'Session JSON root must be an object' };
    }
    const obj = parsed as { eodDate?: unknown; signals?: unknown };
    if (obj.eodDate !== eodDate) {
      return { valid: false, reason: `Session eodDate mismatch (${String(obj.eodDate)} !== ${eodDate})` };
    }
    if (!Array.isArray(obj.signals)) {
      return { valid: false, reason: 'Session JSON signals field must be an array' };
    }
    if (expectedSignalCount !== undefined && obj.signals.length !== expectedSignalCount) {
      return {
        valid: false,
        reason: `Session signal count mismatch (${obj.signals.length} !== ${expectedSignalCount})`,
      };
    }
    const seenSymbols = new Set<string>();
    for (const item of obj.signals) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { valid: false, reason: 'Session signal entry is not an object' };
      }
      const rec = item as { symbol?: unknown; eodDate?: unknown };
      if (typeof rec.symbol !== 'string' || rec.symbol.trim().length === 0) {
        return { valid: false, reason: 'Session signal entry missing valid symbol' };
      }
      const normSym = rec.symbol.trim().toUpperCase();
      if (seenSymbols.has(normSym)) {
        return { valid: false, reason: `Duplicate symbol entry in session JSON (${normSym})` };
      }
      seenSymbols.add(normSym);
      if (rec.eodDate !== undefined && rec.eodDate !== eodDate) {
        return { valid: false, reason: 'Session signal entry eodDate mismatch' };
      }
    }
    return { valid: true };
  }

  private validatePersistedSessionFile(
    eodDate: string,
    root = this.getRootDir(),
    expectedSignalCount?: number
  ): { valid: boolean; reason?: string } {
    const sessionPath = this.getSignalSessionFilePath(eodDate, root);
    if (!fs.existsSync(sessionPath)) {
      this.validatedSessionMetaCache.delete(eodDate);
      return { valid: false, reason: `Session file missing (${sessionPath})` };
    }
    try {
      const stat = fs.statSync(sessionPath);
      if (!stat.isFile() || stat.size === 0) {
        this.validatedSessionMetaCache.delete(eodDate);
        return { valid: false, reason: `Session file empty or not a regular file (${sessionPath})` };
      }
      const mtimeMs = Math.trunc(stat.mtimeMs);
      const cached = this.validatedSessionMetaCache.get(eodDate);
      if (cached && cached.size === stat.size && cached.mtimeMs === mtimeMs) {
        if (expectedSignalCount !== undefined && cached.signalCount !== expectedSignalCount) {
          return {
            valid: false,
            reason: `Session signal count mismatch (${cached.signalCount} vs ${expectedSignalCount})`,
          };
        }
        return { valid: true };
      }

      const raw = fs.readFileSync(sessionPath, 'utf-8');
      if (raw.trim().length === 0) {
        this.validatedSessionMetaCache.delete(eodDate);
        return { valid: false, reason: `Session file blank (${sessionPath})` };
      }
      const parsed: unknown = JSON.parse(raw);
      const res = this.validateSignalSessionPayloadObject(parsed, eodDate, expectedSignalCount);
      if (res.valid) {
        const len = (parsed as { signals: unknown[] }).signals.length;
        this.validatedSessionMetaCache.set(eodDate, {
          size: stat.size,
          mtimeMs,
          signalCount: len,
        });
      } else {
        this.validatedSessionMetaCache.delete(eodDate);
      }
      return res;
    } catch (err) {
      this.validatedSessionMetaCache.delete(eodDate);
      return {
        valid: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private persistSignalSessionStatusStore(root = this.getRootDir(), preserveBackup = true): void {
    const statusPath = this.getSignalStatusFilePath(root);
    const mergedStatuses = new Map<string, SignalSessionProcessingRecord>();
    const onDisk = readJsonSafe<{
      sessions: Record<string, SignalSessionProcessingRecord>;
    } | null>(statusPath, null, {
      validate: (p): p is { sessions: Record<string, SignalSessionProcessingRecord> } =>
        this.isValidSignalStatusStore(p),
      throwOnCorruptWithoutBackup: true,
    });
    if (onDisk) {
      for (const [dateKey, rawRec] of Object.entries(onDisk.sessions)) {
        if (!rawRec || typeof rawRec !== 'object') continue;
        const dt = (rawRec.eodDate || dateKey || '').trim();
        if (!this.isValidIsoDate(dt)) continue;
        mergedStatuses.set(dt, rawRec);
      }
    }

    for (const [dt, rec] of this.signalSessionStatuses.entries()) {
      const diskRec = mergedStatuses.get(dt);
      if (
        diskRec &&
        diskRec.status === 'COMPLETED' &&
        rec.status !== 'COMPLETED' &&
        diskRec.expectedUniverseSize === rec.expectedUniverseSize &&
        (diskRec.source === 'LEGACY_SIGNAL_LOG_CSV' ||
          this.validatePersistedSessionFile(dt, root, diskRec.generatedSignalCount).valid)
      ) {
        this.signalSessionStatuses.set(dt, diskRec);
        continue;
      }
      if (
        diskRec &&
        rec.status === 'IN_PROGRESS' &&
        diskRec.status === 'IN_PROGRESS' &&
        diskRec.expectedUniverseSize === rec.expectedUniverseSize &&
        diskRec.processedSymbolCount > rec.processedSymbolCount &&
        Array.isArray(diskRec.processedSymbols)
      ) {
        const unionSymbols = Array.from(
          new Set([
            ...(rec.processedSymbols ?? []),
            ...diskRec.processedSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean),
          ])
        ).sort();
        const mergedRec: SignalSessionProcessingRecord = {
          ...rec,
          processedSymbols: unionSymbols,
          processedSymbolCount: Math.max(
            rec.processedSymbolCount,
            diskRec.processedSymbolCount,
            unionSymbols.length
          ),
        };
        mergedStatuses.set(dt, mergedRec);
        continue;
      }
      mergedStatuses.set(dt, rec);
    }

    const orderedSessions: Record<string, SignalSessionProcessingRecord> = {};
    const sortedDates = Array.from(mergedStatuses.keys()).sort((a, b) => a.localeCompare(b));
    for (const dt of sortedDates) {
      const rec = mergedStatuses.get(dt);
      if (rec) orderedSessions[dt] = rec;
    }
    atomicWriteJsonSync(
      statusPath,
      {
        version: 1,
        updatedAtUtc: new Date().toISOString(),
        sessions: orderedSessions,
      },
      {
        pretty: true,
        preserveBackup,
        validate: (p) => this.isValidSignalStatusStore(p),
      }
    );
  }

  private persistGeneratedSessionSignals(
    eodDate: string,
    signals: SignalLogEntry[],
    root = this.getRootDir(),
    preserveBackup = true
  ): void {
    const sessionPath = this.getSignalSessionFilePath(eodDate, root);
    this.validatedSessionMetaCache.delete(eodDate);
    atomicWriteJsonSync(
      sessionPath,
      {
        eodDate,
        updatedAtUtc: new Date().toISOString(),
        signals,
      },
      {
        pretty: false,
        preserveBackup,
        validate: (p) => this.validateSignalSessionPayloadObject(p, eodDate).valid,
      }
    );
    try {
      const stat = fs.statSync(sessionPath);
      this.validatedSessionMetaCache.set(eodDate, {
        size: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs),
        signalCount: signals.length,
      });
    } catch {
      // ignore stat failure
    }
  }

  private loadRawSignals(root: string): void {
    this.historicalCsvSignals = [];
    this.historicalCsvKeys.clear();
    this.generatedSignalsByDate.clear();
    this.signalSessionStatuses.clear();

    const file = path.join(root, 'data', 'signal_history', 'signal_log.csv');
    if (fs.existsSync(file)) {
      const records = parseCsvRecords(fs.readFileSync(file, 'utf-8'));
      for (const r of records) {
        const sym = (r.TckrSymb || '').trim().toUpperCase();
        const eodDate = (r.EODDate || '').trim();
        if (!sym || !eodDate) continue;
        const key = this.signalKey(sym, eodDate);
        if (this.historicalCsvKeys.has(key)) continue;

        const stopDistancePct = toNum(r.StopDistancePct);
        const sectorStrengthStatus =
          (r.SectorStrengthStatus || '').trim().toUpperCase() || 'UNKNOWN';
        const marketRegimeStatus = (r.MarketRegimeStatus || '').trim().toUpperCase() || 'UNKNOWN';
        const trendClassification = r.TrendClassification || '';
        const setupType = r.SetupType || '';
        const v8Score = toNum(r.V8Score);
        const targetRiskReward = r['Target/RiskReward'] || '';
        let watchlistStatus = (r.EODWatchlistStatus || '').trim().toUpperCase();
        if (
          watchlistStatus === 'WATCH' &&
          (sectorStrengthStatus !== 'PASS' || marketRegimeStatus !== 'PASS')
        ) {
          watchlistStatus =
            sectorStrengthStatus === 'WAIT_FOR_DATA' || marketRegimeStatus === 'WAIT_FOR_DATA'
              ? 'WAIT_FOR_DATA'
              : 'SKIP';
        }

        const skipReasons: string[] = [];
        if (watchlistStatus !== 'WATCH') {
          if (sectorStrengthStatus !== 'PASS') skipReasons.push(`Sector ${sectorStrengthStatus}`);
          if (marketRegimeStatus !== 'PASS') skipReasons.push(`Regime ${marketRegimeStatus}`);
          if (stopDistancePct !== null && stopDistancePct > 8) skipReasons.push('Stop > 8%');
          if (trendClassification.includes('Bearish')) skipReasons.push('Bearish Trend');
          if (setupType === 'No Clear Setup') skipReasons.push('No Setup');
          const rrMatch = targetRiskReward.match(/\/\s*([\d.]+)R/);
          if (rrMatch && Number(rrMatch[1]) < 1.5) skipReasons.push('R:R < 1.5');
          if (v8Score !== null && v8Score < 70) skipReasons.push('Score < 70');
          if (watchlistStatus === 'WAIT_FOR_DATA') skipReasons.push('Risk Config WAIT_FOR_DATA');
        }

        const csvRs = toNum(r.RelativeStrengthNifty);
        const csvRsStatus: SignalLogEntry['niftyRsStatus'] =
          csvRs === null
            ? 'NOT AVAILABLE'
            : csvRs > 0.5
              ? 'OUTPERFORMING'
              : csvRs < -0.5
                ? 'UNDERPERFORMING'
                : 'NEUTRAL';

        const marketSectorAlignment = computeMarketSectorAlignment({
          marketRegimeStatus,
          sectorStrengthStatus,
          niftyRsStatus: csvRsStatus,
          relativeStrengthNifty: csvRs,
        });

        const entry: SignalLogEntry = {
          eodDate,
          symbol: sym,
          watchlistStatus,
          deliveryCategory: r.DeliveryCategory || '',
          liquidityTier: r.LiquidityTier || '',
          rvol: toNum(r.RVOL),
          setupType,
          trendClassification,
          relativeStrengthNifty: csvRs,
          niftyRsStatus: csvRsStatus,
          v8Score,
          entryZoneLow: toNum(r.EntryZoneLow),
          entryZoneHigh: toNum(r.EntryZoneHigh),
          stopLoss: toNum(r.StopLoss),
          targetRiskReward,
          stopDistancePct,
          sectorStrengthStatus,
          marketRegimeStatus,
          closePrice: toNum(r.ClsPric),
          evalSessionsAfter: 0,
          evalReturnPct: null,
          evalMfePct: null,
          evalMaePct: null,
          evalStatus: 'PENDING',
          skipReasons,
          marketSectorAlignment,
        };
        this.historicalCsvKeys.add(key);
        this.historicalCsvSignals.push(entry);
      }
    }

    // Load independent session processing statuses
    const statusFile = this.getSignalStatusFilePath(root);
    const parsedStatusStore = readJsonSafe<{
      sessions: Record<string, SignalSessionProcessingRecord>;
    } | null>(statusFile, null, {
      validate: (p): p is { sessions: Record<string, SignalSessionProcessingRecord> } =>
        this.isValidSignalStatusStore(p),
    });
    if (parsedStatusStore) {
      for (const [dateKey, rawRec] of Object.entries(parsedStatusStore.sessions)) {
        if (!rawRec || typeof rawRec !== 'object') continue;
        const eodDate = (rawRec.eodDate || dateKey || '').trim();
        if (!this.isValidIsoDate(eodDate)) continue;
        const status = rawRec.status;
        if (status !== 'PENDING' && status !== 'IN_PROGRESS' && status !== 'COMPLETED') continue;
        const expectedUniverseSize =
          typeof rawRec.expectedUniverseSize === 'number' &&
          Number.isFinite(rawRec.expectedUniverseSize) &&
          rawRec.expectedUniverseSize >= 0
            ? Math.trunc(rawRec.expectedUniverseSize)
            : 0;
        const processedSymbolCount =
          typeof rawRec.processedSymbolCount === 'number' &&
          Number.isFinite(rawRec.processedSymbolCount) &&
          rawRec.processedSymbolCount >= 0
            ? Math.trunc(rawRec.processedSymbolCount)
            : 0;
        const generatedSignalCount =
          typeof rawRec.generatedSignalCount === 'number' &&
          Number.isFinite(rawRec.generatedSignalCount) &&
          rawRec.generatedSignalCount >= 0
            ? Math.trunc(rawRec.generatedSignalCount)
            : 0;
        const processedSymbols = Array.isArray(rawRec.processedSymbols)
          ? Array.from(
              new Set(
                rawRec.processedSymbols
                  .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                  .map((s) => s.trim().toUpperCase())
              )
            ).sort()
          : undefined;

        const source =
          rawRec.source === 'LEGACY_SIGNAL_LOG_CSV' ? 'LEGACY_SIGNAL_LOG_CSV' : 'PIPELINE';
        const effectiveStatus =
          status === 'COMPLETED' &&
          source === 'PIPELINE' &&
          (processedSymbolCount < expectedUniverseSize ||
            !this.validatePersistedSessionFile(eodDate, root, generatedSignalCount).valid)
            ? 'IN_PROGRESS'
            : status;

        this.signalSessionStatuses.set(eodDate, {
          eodDate,
          status: effectiveStatus,
          expectedUniverseSize,
          processedSymbolCount,
          ...(processedSymbols ? { processedSymbols } : {}),
          generatedSignalCount,
          source,
          startedAtUtc: typeof rawRec.startedAtUtc === 'string' ? rawRec.startedAtUtc : '',
          updatedAtUtc: typeof rawRec.updatedAtUtc === 'string' ? rawRec.updatedAtUtc : '',
          ...(effectiveStatus === 'COMPLETED' &&
          typeof rawRec.completedAtUtc === 'string' &&
          rawRec.completedAtUtc
            ? { completedAtUtc: rawRec.completedAtUtc }
            : {}),
        });
      }
    }

    // Load persisted per-session generated signals
    const sessionsDir = this.getSignalSessionsDirPath(root);
    if (fs.existsSync(sessionsDir)) {
      const files = fs
        .readdirSync(sessionsDir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      const rollingFiles = files.length <= 60 ? files : files.slice(-21);
      for (const f of rollingFiles) {
        const fileDate = f.slice(0, 10);
        const parsedSession = readJsonSafe<{
          eodDate: string;
          signals: SignalLogEntry[];
        } | null>(path.join(sessionsDir, f), null, {
          validate: (p): p is { eodDate: string; signals: SignalLogEntry[] } =>
            this.validateSignalSessionPayloadObject(p, fileDate).valid,
        });
        if (!parsedSession || !Array.isArray(parsedSession.signals)) continue;
        const dedupForDate = new Map<string, SignalLogEntry>();
        for (const sig of parsedSession.signals) {
          if (!sig || typeof sig !== 'object') continue;
          const sym = (sig.symbol || '').trim().toUpperCase();
          const eodDate = (sig.eodDate || fileDate).trim();
          if (!sym || eodDate !== fileDate) continue;
          if (!dedupForDate.has(sym)) {
            dedupForDate.set(sym, { ...sig, symbol: sym, eodDate });
          }
        }
        this.generatedSignalsByDate.set(fileDate, Array.from(dedupForDate.values()));
      }
    }

    this.rebuildMergedSignalsFromStores();
  }

  private async loadRawSignalsAsync(root: string): Promise<void> {
    this.historicalCsvSignals = [];
    this.historicalCsvKeys.clear();
    this.generatedSignalsByDate.clear();
    this.signalSessionStatuses.clear();

    const file = path.join(root, 'data', 'signal_history', 'signal_log.csv');
    if (fs.existsSync(file)) {
      const records = parseCsvRecords(fs.readFileSync(file, 'utf-8'));
      await this.yieldToEventLoop();
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        const sym = (r.TckrSymb || '').trim().toUpperCase();
        const eodDate = (r.EODDate || '').trim();
        if (!sym || !eodDate) continue;
        const key = this.signalKey(sym, eodDate);
        if (this.historicalCsvKeys.has(key)) continue;

        const stopDistancePct = toNum(r.StopDistancePct);
        const sectorStrengthStatus =
          (r.SectorStrengthStatus || '').trim().toUpperCase() || 'UNKNOWN';
        const marketRegimeStatus = (r.MarketRegimeStatus || '').trim().toUpperCase() || 'UNKNOWN';
        const trendClassification = r.TrendClassification || '';
        const setupType = r.SetupType || '';
        const v8Score = toNum(r.V8Score);
        const targetRiskReward = r['Target/RiskReward'] || '';
        let watchlistStatus = (r.EODWatchlistStatus || '').trim().toUpperCase();
        if (
          watchlistStatus === 'WATCH' &&
          (sectorStrengthStatus !== 'PASS' || marketRegimeStatus !== 'PASS')
        ) {
          watchlistStatus =
            sectorStrengthStatus === 'WAIT_FOR_DATA' || marketRegimeStatus === 'WAIT_FOR_DATA'
              ? 'WAIT_FOR_DATA'
              : 'SKIP';
        }

        const skipReasons: string[] = [];
        if (watchlistStatus !== 'WATCH') {
          if (sectorStrengthStatus !== 'PASS') skipReasons.push(`Sector ${sectorStrengthStatus}`);
          if (marketRegimeStatus !== 'PASS') skipReasons.push(`Regime ${marketRegimeStatus}`);
          if (stopDistancePct !== null && stopDistancePct > 8) skipReasons.push('Stop > 8%');
          if (trendClassification.includes('Bearish')) skipReasons.push('Bearish Trend');
          if (setupType === 'No Clear Setup') skipReasons.push('No Setup');
          const rrMatch = targetRiskReward.match(/\/\s*([\d.]+)R/);
          if (rrMatch && Number(rrMatch[1]) < 1.5) skipReasons.push('R:R < 1.5');
          if (v8Score !== null && v8Score < 70) skipReasons.push('Score < 70');
          if (watchlistStatus === 'WAIT_FOR_DATA') skipReasons.push('Risk Config WAIT_FOR_DATA');
        }

        const csvRs = toNum(r.RelativeStrengthNifty);
        const csvRsStatus: SignalLogEntry['niftyRsStatus'] =
          csvRs === null
            ? 'NOT AVAILABLE'
            : csvRs > 0.5
              ? 'OUTPERFORMING'
              : csvRs < -0.5
                ? 'UNDERPERFORMING'
                : 'NEUTRAL';

        const marketSectorAlignment = computeMarketSectorAlignment({
          marketRegimeStatus,
          sectorStrengthStatus,
          niftyRsStatus: csvRsStatus,
          relativeStrengthNifty: csvRs,
        });

        const entry: SignalLogEntry = {
          eodDate,
          symbol: sym,
          watchlistStatus,
          deliveryCategory: r.DeliveryCategory || '',
          liquidityTier: r.LiquidityTier || '',
          rvol: toNum(r.RVOL),
          setupType,
          trendClassification,
          relativeStrengthNifty: csvRs,
          niftyRsStatus: csvRsStatus,
          v8Score,
          entryZoneLow: toNum(r.EntryZoneLow),
          entryZoneHigh: toNum(r.EntryZoneHigh),
          stopLoss: toNum(r.StopLoss),
          targetRiskReward,
          stopDistancePct,
          sectorStrengthStatus,
          marketRegimeStatus,
          closePrice: toNum(r.ClsPric),
          evalSessionsAfter: 0,
          evalReturnPct: null,
          evalMfePct: null,
          evalMaePct: null,
          evalStatus: 'PENDING',
          skipReasons,
          marketSectorAlignment,
        };
        this.historicalCsvKeys.add(key);
        this.historicalCsvSignals.push(entry);
        if ((i + 1) % 1000 === 0) {
          await this.yieldToEventLoop();
        }
      }
    }

    this.validatedSessionMetaCache.clear();
    const statusFile = this.getSignalStatusFilePath(root);
    const parsedStatusStore = readJsonSafe<{
      sessions: Record<string, SignalSessionProcessingRecord>;
    } | null>(statusFile, null, {
      validate: (p): p is { sessions: Record<string, SignalSessionProcessingRecord> } =>
        this.isValidSignalStatusStore(p),
    });
    const diskCompletedCounts = new Map<string, number>();
    if (parsedStatusStore) {
      for (const [dateKey, rawRec] of Object.entries(parsedStatusStore.sessions)) {
        if (!rawRec || typeof rawRec !== 'object') continue;
        const eodDate = (rawRec.eodDate || dateKey || '').trim();
        if (!this.isValidIsoDate(eodDate)) continue;
        if (
          rawRec.status === 'COMPLETED' &&
          rawRec.source !== 'LEGACY_SIGNAL_LOG_CSV' &&
          typeof rawRec.processedSymbolCount === 'number' &&
          typeof rawRec.expectedUniverseSize === 'number' &&
          rawRec.processedSymbolCount >= rawRec.expectedUniverseSize &&
          typeof rawRec.generatedSignalCount === 'number' &&
          rawRec.generatedSignalCount >= 0
        ) {
          diskCompletedCounts.set(eodDate, Math.trunc(rawRec.generatedSignalCount));
        }
      }
    }

    const sessionsDir = this.getSignalSessionsDirPath(root);
    let lastYield = Date.now();
    if (fs.existsSync(sessionsDir)) {
      const files = fs
        .readdirSync(sessionsDir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const fileDate = f.slice(0, 10);
        const fullSessionPath = path.join(sessionsDir, f);
        const keepInMemorySession = files.length <= 60 || i >= files.length - 21;
        const completedSignalCount = diskCompletedCounts.get(fileDate);

        if (!keepInMemorySession && completedSignalCount !== undefined) {
          try {
            const stat = fs.statSync(fullSessionPath);
            if (stat.isFile() && stat.size > 0) {
              this.validatedSessionMetaCache.set(fileDate, {
                size: stat.size,
                mtimeMs: Math.trunc(stat.mtimeMs),
                signalCount: completedSignalCount,
              });
              if (Date.now() - lastYield >= 15) {
                await this.yieldToEventLoop();
                lastYield = Date.now();
              }
              continue;
            }
          } catch {
            // Fall back to full validation read if stat fails
          }
        }

        const parsedSession = readJsonSafe<{
          eodDate: string;
          signals: SignalLogEntry[];
        } | null>(fullSessionPath, null, {
          validate: (p): p is { eodDate: string; signals: SignalLogEntry[] } =>
            this.validateSignalSessionPayloadObject(p, fileDate).valid,
        });
        if (parsedSession && Array.isArray(parsedSession.signals)) {
          try {
            const stat = fs.statSync(fullSessionPath);
            this.validatedSessionMetaCache.set(fileDate, {
              size: stat.size,
              mtimeMs: Math.trunc(stat.mtimeMs),
              signalCount: parsedSession.signals.length,
            });
          } catch {
            // ignore stat error
          }
          const retainDetailForSession = files.length <= 25 || i >= files.length - 15;
          const canonFileDate = this.internStr(fileDate);
          const dedupForDate = new Map<string, SignalLogEntry>();
          for (const sig of parsedSession.signals) {
            if (!sig || typeof sig !== 'object') continue;
            const rawSym = (sig.symbol || '').trim().toUpperCase();
            const rawEod = (sig.eodDate || fileDate).trim();
            if (!rawSym || rawEod !== fileDate) continue;
            const sym = this.internStr(rawSym);
            if (!dedupForDate.has(sym)) {
              sig.symbol = sym;
              sig.eodDate = canonFileDate;
              sig.watchlistStatus = this.internStr(sig.watchlistStatus || '');
              sig.deliveryCategory = this.internStr(sig.deliveryCategory || '');
              sig.liquidityTier = this.internStr(sig.liquidityTier || '');
              sig.setupType = this.internStr(sig.setupType || '');
              sig.trendClassification = this.internStr(sig.trendClassification || '');
              sig.sectorStrengthStatus = this.internStr(sig.sectorStrengthStatus || '');
              sig.marketRegimeStatus = this.internStr(sig.marketRegimeStatus || '');
              sig.niftyRsStatus = this.internStr(sig.niftyRsStatus || '') as SignalLogEntry['niftyRsStatus'];
              if (sig.qualityTier) sig.qualityTier = this.internStr(sig.qualityTier) as SignalLogEntry['qualityTier'];
              if (Array.isArray(sig.skipReasons) && sig.skipReasons.length === 0) {
                sig.skipReasons = NsePipelineEngine.EMPTY_STR_ARRAY;
              }
              if (!retainDetailForSession) {
                delete sig.evalHorizons;
                delete sig.postMortemDiagnostics;
              }
              dedupForDate.set(sym, sig);
            }
          }
          this.generatedSignalsByDate.set(canonFileDate, Array.from(dedupForDate.values()));
        }
        if (Date.now() - lastYield >= 15) {
          await this.yieldToEventLoop();
          lastYield = Date.now();
        }
      }
    }

    await this.yieldToEventLoop();
    if (parsedStatusStore) {
      lastYield = Date.now();
      for (const [dateKey, rawRec] of Object.entries(parsedStatusStore.sessions)) {
        if (!rawRec || typeof rawRec !== 'object') continue;
        const eodDate = (rawRec.eodDate || dateKey || '').trim();
        if (!this.isValidIsoDate(eodDate)) continue;
        const status = rawRec.status;
        if (status !== 'PENDING' && status !== 'IN_PROGRESS' && status !== 'COMPLETED') continue;
        const expectedUniverseSize =
          typeof rawRec.expectedUniverseSize === 'number' &&
          Number.isFinite(rawRec.expectedUniverseSize) &&
          rawRec.expectedUniverseSize >= 0
            ? Math.trunc(rawRec.expectedUniverseSize)
            : 0;
        const processedSymbolCount =
          typeof rawRec.processedSymbolCount === 'number' &&
          Number.isFinite(rawRec.processedSymbolCount) &&
          rawRec.processedSymbolCount >= 0
            ? Math.trunc(rawRec.processedSymbolCount)
            : 0;
        const generatedSignalCount =
          typeof rawRec.generatedSignalCount === 'number' &&
          Number.isFinite(rawRec.generatedSignalCount) &&
          rawRec.generatedSignalCount >= 0
            ? Math.trunc(rawRec.generatedSignalCount)
            : 0;
        const processedSymbols = Array.isArray(rawRec.processedSymbols)
          ? Array.from(
              new Set(
                rawRec.processedSymbols
                  .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                  .map((s) => s.trim().toUpperCase())
              )
            ).sort()
          : undefined;

        const source =
          rawRec.source === 'LEGACY_SIGNAL_LOG_CSV' ? 'LEGACY_SIGNAL_LOG_CSV' : 'PIPELINE';
        const effectiveStatus =
          status === 'COMPLETED' &&
          source === 'PIPELINE' &&
          (processedSymbolCount < expectedUniverseSize ||
            !this.validatePersistedSessionFile(eodDate, root, generatedSignalCount).valid)
            ? 'IN_PROGRESS'
            : status;

        this.signalSessionStatuses.set(eodDate, {
          eodDate,
          status: effectiveStatus,
          expectedUniverseSize,
          processedSymbolCount,
          ...(processedSymbols ? { processedSymbols } : {}),
          generatedSignalCount,
          source,
          startedAtUtc: typeof rawRec.startedAtUtc === 'string' ? rawRec.startedAtUtc : '',
          updatedAtUtc: typeof rawRec.updatedAtUtc === 'string' ? rawRec.updatedAtUtc : '',
          ...(effectiveStatus === 'COMPLETED' &&
          typeof rawRec.completedAtUtc === 'string' &&
          rawRec.completedAtUtc
            ? { completedAtUtc: rawRec.completedAtUtc }
            : {}),
        });
        if (Date.now() - lastYield >= 15) {
          await this.yieldToEventLoop();
          lastYield = Date.now();
        }
      }
    }

    this.rebuildMergedSignalsFromStores();
  }

  private isEtfOrFundSymbol(
    sym: string,
    companyName = '',
    fund?: FundamentalProfile
  ): boolean {
    const normalizedSym = (sym || '').trim().toUpperCase();
    const resolvedFund = fund ?? this.fundamentalsBySymbol.get(normalizedSym);
    const masterRecord = this.nseSecurityMasterBySymbol.get(normalizedSym);
    if (masterRecord && masterRecord.instrumentType !== 'EQUITY') return true;
    const instType = (resolvedFund?.instrumentType || '').trim().toUpperCase();
    if (
      instType &&
      /^(ETF|FUND|MUTUAL_FUND|MUTUAL FUND|INDEX|INDEX_FUND|LIQUID_FUND|REIT|INVIT|BOND|DEBT|GSEC|G-SEC|SGB|SME|SME_EQUITY|SME_BOARD|NSE_SME|BSE_SME|SME_IPO|EMERGE|EMERGE_SME|RIGHTS|RIGHTS_ENTITLEMENT|WARRANT|PREF|PREFERENCE|DEBENTURE|NON_EQUITY)$/.test(
        instType
      )
    ) {
      return true;
    }

    if (/-(RE\d*|PP)$/i.test(normalizedSym)) {
      return true;
    }

    const cname = (companyName || resolvedFund?.companyName || '').trim();
    const sector = (resolvedFund?.providerSector || '').trim();
    const descriptor = `${cname} ${sector}`.trim();
    if (
      /\b(etf|exchange traded|mutual fund|index fund|liquid fund|bharat bond|fof|fund of funds|reit|real estate investment trust|invit|infrastructure investment trust|sovereign gold bond|g-sec|gsec|treasury bill|state development loan|nse emerge|sme board|sme ipo)\b/i.test(
        descriptor
      ) ||
      /^(icicipramc|utiamc|dspamc|miraeamc|nipponind|kotakmamc|hdfcamc|sbiamc|motilal|edelweiss|axisamc|tataamc|adityabirla|bajaj|growwamc)\s*[-–]/i.test(
        cname
      )
    ) {
      return true;
    }
    if (
      /(BEES|IETF|LIQID|NIFTYBETA|GOLDETF|SILVERETF|GILT\d+BETA|BHARAT22)$/i.test(normalizedSym) ||
      /^(NV20|SELECTIPO|MOIPO|NETF|SETF|EBBETF|IVZ(GOLD|SILVER|SENSEX|NIFTY)|GROWW(LIQID|GOLD|NIFTY|RAIL|EV|DEF|SLV|GLD)|MOM100|MON100|MONQ50|MAFANG|MASPTOP50|NIF100BEES|MIDCAPETF|MONIFTY)/i.test(
        normalizedSym
      ) ||
      /(GOLD|SILVER|NIFTY|SENSEX|PSUBANK|PVTBANK|IT|BANK|GSEC|SDL)ADD$/i.test(normalizedSym)
    ) {
      return true;
    }
    return false;
  }

  private isVerifiedMainboardEquity(sym: string, series?: string): boolean {
    const normalizedSym = (sym || '').trim().toUpperCase();
    if (!normalizedSym) return false;

    const fund = this.fundamentalsBySymbol.get(normalizedSym);
    const masterRecord = this.nseSecurityMasterBySymbol.get(normalizedSym);
    if (!masterRecord || masterRecord.instrumentType !== 'EQUITY' || masterRecord.series !== 'EQ') {
      return false;
    }
    if (this.isEtfOrFundSymbol(normalizedSym, fund?.companyName || '', fund)) {
      return false;
    }

    const instType = (fund?.instrumentType || '').trim().toUpperCase();
    if (instType === 'UNKNOWN' || instType === 'SME' || instType === 'SME_IPO' || instType === 'SME_EQUITY') {
      return false;
    }

    const hasArgSeries = series !== undefined && String(series).trim() !== '';
    const argSeriesNorm = hasArgSeries ? normalizeSeriesCode(series) : '';
    if (hasArgSeries) {
      if (isSmeSeries(argSeriesNorm)) {
        return false;
      }
    }

    const latestObserved = this.latestBhavcopySeriesBySymbol.get(normalizedSym);
    if (latestObserved && isSmeSeries(latestObserved.series)) {
      return false;
    }

    const effectiveSeries = hasArgSeries ? argSeriesNorm : (latestObserved?.series || '');
    if (effectiveSeries !== masterRecord.series) return false;
    const isAllowedSeries =
      NsePipelineEngine.ELIGIBLE_MAINBOARD_SERIES.has(effectiveSeries);

    if (!isAllowedSeries) {
      return false;
    }

    if (hasArgSeries && latestObserved && latestObserved.series !== argSeriesNorm) {
      return false;
    }

    // NSE's current official security master is the authoritative Mainboard listing evidence.
    // Provider sector, financial coverage, BSE mapping, or filing history cannot substitute for it.
    return true;
  }

  private isVerifiedHistoricalMainboardEquitySignal(sym: string, eodDate: string): boolean {
    const normalizedSym = (sym || '').trim().toUpperCase();
    if (!normalizedSym || !this.isValidIsoDate(eodDate)) return false;

    const history = this.historyBySymbol.get(normalizedSym);
    if (!history) return false;
    const idx = this.findDateIndexInSortedHistory(history, eodDate);
    if (idx < 0 || normalizeSeriesCode(history[idx].series) !== 'EQ') return false;

    const fund = this.fundamentalsBySymbol.get(normalizedSym);
    const masterRecord = this.nseSecurityMasterBySymbol.get(normalizedSym);
    if (!masterRecord || masterRecord.instrumentType !== 'EQUITY' || masterRecord.series !== 'EQ') {
      return false;
    }
    if (this.isEtfOrFundSymbol(normalizedSym, fund?.companyName || '', fund)) return false;

    const instType = (fund?.instrumentType || '').trim().toUpperCase();
    if (instType === 'UNKNOWN' || instType === 'SME' || instType === 'SME_IPO' || instType === 'SME_EQUITY') {
      return false;
    }

    // Historical signal eligibility is based on the series on its own EOD date,
    // not the symbol's latest observed series, which may have changed afterwards.
    return true;
  }

  private pickFutureDate(dateStr: string | undefined, refIso: string): string {
    if (!dateStr || !this.isValidIsoDate(dateStr)) return '';
    return dateStr >= refIso ? dateStr : '';
  }

  private computeDeliveryAtSlice(
    seriesSlice: Array<{ date: string; series?: string; delivPer: number | null }>,
    asOfDate: string,
    isIpo: boolean
  ): {
    deliveryCategory: DeliveryCategory;
    deliveryMean5?: number;
    aStreak21?: number;
    bStreak21?: number;
    rolling5dGt60Count: number;
    maxConsecutiveRolling5dGt60: number;
    dailyGt60Count: number;
    valid30dCount: number;
  } {
    const res = computeDeliveryCategoryAtSlice(seriesSlice, asOfDate, isIpo);
    const streak = computeDynamicDeliveryStreak(seriesSlice, isIpo, asOfDate);
    return {
      deliveryCategory: res.deliveryCategory,
      deliveryMean5: res.deliveryMean5,
      aStreak21: res.aStreak21,
      bStreak21: res.bStreak21,
      rolling5dGt60Count: res.rolling5dGt60Count,
      maxConsecutiveRolling5dGt60: streak.consecutiveStreak,
      dailyGt60Count: res.dailyGt60Count,
      valid30dCount: res.valid30dCount,
    };
  }

  private computeDynamicStreak(
    seriesHistory: Array<{ date: string; series?: string; delivPer: number | null }>,
    isIpoOrResolver: boolean | ((asOfDate: string) => boolean),
    asOfDate?: string
  ): {
    consecutiveStreak: number;
    totalQualifyingSessions: number;
    firstStreakDate: string;
    deliveryStatus: string;
  } {
    const streak = computeDynamicDeliveryStreak(seriesHistory, isIpoOrResolver, asOfDate);
    return {
      consecutiveStreak: streak.consecutiveStreak,
      totalQualifyingSessions: streak.totalQualifyingSessions,
      firstStreakDate: streak.firstStreakDate,
      deliveryStatus: streak.deliveryStatus,
    };
  }

  private findDateIndexInSortedHistory(
    history: ReadonlyArray<DailyBhavRow>,
    targetDate: string
  ): number {
    let lo = 0;
    let hi = history.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const d = history[mid].date;
      if (d === targetDate) return mid;
      if (d < targetDate) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  private upperBoundDateIndex(
    history: ReadonlyArray<DailyBhavRow>,
    targetDate: string
  ): number {
    let lo = 0;
    let hi = history.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (history[mid].date <= targetDate) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private getExpectedSignalUniverseForEodDate(eodDate: string): Array<{
    sym: string;
    idx: number;
    bar: DailyBhavRow;
    fullHistory: DailyBhavRow[];
  }> {
    const out: Array<{
      sym: string;
      idx: number;
      bar: DailyBhavRow;
      fullHistory: DailyBhavRow[];
    }> = [];
    for (const [sym, fullHistory] of this.historyBySymbol.entries()) {
      const idx = this.findDateIndexInSortedHistory(fullHistory, eodDate);
      if (idx < 0) continue;
      const bar = fullHistory[idx];
      if (bar.close === null || bar.close <= 0) continue;
      if (!this.isVerifiedMainboardEquity(sym, bar.series)) continue;
      out.push({ sym, idx, bar, fullHistory });
    }
    out.sort((a, b) => a.sym.localeCompare(b.sym));
    return out;
  }

  private getExpectedUniverseCountsByDate(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const [sym, fullHistory] of this.historyBySymbol.entries()) {
      for (const bar of fullHistory) {
        if (bar.close === null || bar.close <= 0) continue;
        if (!this.isVerifiedMainboardEquity(sym, bar.series)) continue;
        counts.set(bar.date, (counts.get(bar.date) ?? 0) + 1);
      }
    }
    return counts;
  }

  private isSessionCompleteForUniverse(
    eodDate: string,
    expectedUniverseSize?: number
  ): boolean {
    const rec = this.signalSessionStatuses.get(eodDate);
    if (!rec) return false;
    if (rec.status !== 'COMPLETED') return false;
    const expected =
      expectedUniverseSize ?? this.getExpectedSignalUniverseForEodDate(eodDate).length;
    if (rec.expectedUniverseSize !== expected) return false;
    if (rec.processedSymbolCount < expected) return false;
    if (
      Array.isArray(rec.processedSymbols) &&
      rec.processedSymbols.length > 0 &&
      rec.processedSymbols.length < expected
    ) {
      return false;
    }
    if (
      rec.source !== 'LEGACY_SIGNAL_LOG_CSV' &&
      !this.validatePersistedSessionFile(eodDate, this.getRootDir(), rec.generatedSignalCount).valid
    ) {
      return false;
    }
    return true;
  }

  public getSignalSessionStatus(eodDate: string): SignalSessionProcessingRecord | null {
    return this.signalSessionStatuses.get(eodDate) ?? null;
  }

  public getSignalSessionStatuses(): SignalSessionProcessingRecord[] {
    return Array.from(this.signalSessionStatuses.values()).sort((a, b) =>
      a.eodDate.localeCompare(b.eodDate)
    );
  }

  public getSignalSessionStatusReport(): SignalSessionStatusSummary {
    const statuses = this.getSignalSessionStatuses();
    let completedSessionCount = 0;
    let inProgressSessionCount = 0;
    let pendingSessionCount = 0;
    let zeroSignalSessionCount = 0;
    for (const st of statuses) {
      if (st.status === 'COMPLETED') {
        completedSessionCount++;
        if (st.generatedSignalCount === 0) zeroSignalSessionCount++;
      } else if (st.status === 'IN_PROGRESS') {
        inProgressSessionCount++;
      } else {
        pendingSessionCount++;
      }
    }
    return {
      trackedSessionCount: statuses.length,
      completedSessionCount,
      inProgressSessionCount,
      pendingSessionCount,
      zeroSignalSessionCount,
      incompleteSessionDates: this.getMissingSignalSessionDates(),
    };
  }

  public getMissingSignalSessionDates(): string[] {
    if (this.sessionDates.length === 0) return [];
    const expectedCounts = this.getExpectedUniverseCountsByDate();
    const missing: string[] = [];
    for (const eodDate of this.sessionDates) {
      const expected = expectedCounts.get(eodDate) ?? 0;
      if (!this.isSessionCompleteForUniverse(eodDate, expected)) {
        missing.push(eodDate);
      }
    }
    return missing;
  }

  private async getExpectedUniverseCountsByDateAsync(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    let lastYield = Date.now();
    for (const [sym, fullHistory] of this.historyBySymbol.entries()) {
      for (const bar of fullHistory) {
        if (bar.close === null || bar.close <= 0) continue;
        if (!this.isVerifiedMainboardEquity(sym, bar.series)) continue;
        counts.set(bar.date, (counts.get(bar.date) ?? 0) + 1);
      }
      if (Date.now() - lastYield >= 15) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }
    return counts;
  }

  public async getMissingSignalSessionDatesAsync(): Promise<string[]> {
    if (this.sessionDates.length === 0) return [];
    const expectedCounts = await this.getExpectedUniverseCountsByDateAsync();
    const missing: string[] = [];
    let lastYield = Date.now();
    for (const eodDate of this.sessionDates) {
      const expected = expectedCounts.get(eodDate) ?? 0;
      if (!this.isSessionCompleteForUniverse(eodDate, expected)) {
        missing.push(eodDate);
      }
      if (Date.now() - lastYield >= 15) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }
    return missing;
  }

  private generateSignalsForMissingSessions(): void {
    if (!this.isRecentHistoryComplete()) return;
    const missingDates = this.getMissingSignalSessionDates();
    if (missingDates.length === 0) return;

    const generated: SignalLogEntry[] = [];
    for (const eodDate of missingDates) {
      this.generateSignalsForEodDate(eodDate, generated);
    }
    this.finalizeGeneratedSignals(generated);
  }

  private async generateSignalsForMissingSessionsAsync(): Promise<void> {
    if (!this.isRecentHistoryComplete()) return;
    const missingDates = await this.getMissingSignalSessionDatesAsync();
    this.setStartupStage('Rebuilding signal sessions', missingDates.length);
    if (missingDates.length === 0) return;

    const generated: SignalLogEntry[] = [];
    for (const eodDate of missingDates) {
      await this.generateSignalsForEodDateAsync(eodDate, generated);
      this.startupCompleted += 1;
      await this.yieldToEventLoop();
    }
    this.finalizeGeneratedSignals(generated);
  }

  private generateSignalsForEodDate(eodDate: string, generated: SignalLogEntry[]): void {
    const runner = this.createEodSignalSessionRunner(eodDate, generated);
    try {
      for (const item of runner.expectedEntries) {
        runner.processItem(item);
      }
    } catch (err) {
      runner.handleError(err);
    }
    runner.finish();
  }

  private async generateSignalsForEodDateAsync(
    eodDate: string,
    generated: SignalLogEntry[]
  ): Promise<void> {
    const runner = this.createEodSignalSessionRunner(eodDate, generated);
    let lastYield = Date.now();
    try {
      for (const item of runner.expectedEntries) {
        runner.processItem(item);
        if (Date.now() - lastYield >= 15) {
          await this.yieldToEventLoop();
          lastYield = Date.now();
        }
      }
    } catch (err) {
      runner.handleError(err);
    }
    runner.finish();
  }

  private createEodSignalSessionRunner(eodDate: string, generated: SignalLogEntry[]) {
    const root = this.getRootDir();
    const recentHistoryComplete = this.isRecentHistoryComplete();
    const turnoverSessionEvidence = this.getTurnoverSessionEvidence();
    const expectedEntries = this.getExpectedSignalUniverseForEodDate(eodDate);
    const expectedUniverseSize = expectedEntries.length;
    const expectedSymbolSet = new Set(expectedEntries.map((e) => e.sym));

    // Compute market breadth & sector breadth strictly from verified Mainboard Bhavcopy rows on eodDate
    let marketAdv = 0;
    let marketDec = 0;
    const sectorStats = new Map<
      string,
      { adv: number; dec: number; ret5dSum: number; ret5dCount: number }
    >();

    for (const { sym, idx, bar, fullHistory } of expectedEntries) {
      if (!isTradedPriceBar(bar)) {
        continue;
      }
      const fund = this.fundamentalsBySymbol.get(sym);
      const chg =
        bar.prevClose !== null &&
        Number.isFinite(bar.prevClose) &&
        bar.prevClose > 0 &&
        bar.close !== null &&
        Number.isFinite(bar.close)
          ? ((bar.close - bar.prevClose) / bar.prevClose) * 100
          : null;
      if (chg !== null) {
        if (chg > 0.05) marketAdv++;
        else if (chg < -0.05) marketDec++;
      }

      const sec = (fund?.providerSector || '').trim().toUpperCase();
      if (sec) {
        const st = sectorStats.get(sec) || {
          adv: 0,
          dec: 0,
          ret5dSum: 0,
          ret5dCount: 0,
        };
        if (chg !== null) {
          if (chg > 0.05) st.adv++;
          else if (chg < -0.05) st.dec++;
        }
        let priorTradedSteps = 0;
        let base5dClose: number | null = null;
        for (let k = idx - 1; k >= 0; k--) {
          if (isTradedPriceBar(fullHistory[k])) {
            priorTradedSteps++;
            if (priorTradedSteps === 5) {
              base5dClose = fullHistory[k].close;
              break;
            }
          }
        }
        if (
          bar.close !== null &&
          Number.isFinite(bar.close) &&
          base5dClose !== null &&
          Number.isFinite(base5dClose) &&
          base5dClose > 0
        ) {
          const ret5dPct = ((bar.close - base5dClose) / base5dClose) * 100;
          if (Number.isFinite(ret5dPct)) {
            st.ret5dSum += ret5dPct;
            st.ret5dCount++;
          }
        }
        sectorStats.set(sec, st);
      }
    }

    const marketAd = marketAdv + marketDec;
    let marketRegimeStatus: 'PASS' | 'FAIL' | 'UNKNOWN' | 'WAIT_FOR_DATA' = 'UNKNOWN';
    if (!recentHistoryComplete) {
      marketRegimeStatus = 'WAIT_FOR_DATA';
    } else if (marketAd >= NsePipelineEngine.MIN_MARKET_REGIME_SAMPLES) {
      const marketBreadthPct = (marketAdv / marketAd) * 100;
      marketRegimeStatus = marketBreadthPct >= 42 ? 'PASS' : 'FAIL';
    }

    // Prepare resumable & idempotent per-session state
    const existingStatus = this.signalSessionStatuses.get(eodDate);
    const processedSet = new Set<string>();
    if (
      existingStatus &&
      existingStatus.status !== 'COMPLETED' &&
      Array.isArray(existingStatus.processedSymbols)
    ) {
      for (const s of existingStatus.processedSymbols) {
        const norm = s.trim().toUpperCase();
        if (expectedSymbolSet.has(norm)) {
          processedSet.add(norm);
        }
      }
    }

    const sessionSignalMap = new Map<string, SignalLogEntry>();
    for (const prevSig of this.generatedSignalsByDate.get(eodDate) ?? []) {
      const norm = prevSig.symbol.trim().toUpperCase();
      if (!expectedSymbolSet.has(norm)) continue;
      if (this.historicalCsvKeys.has(this.signalKey(norm, eodDate))) continue;
      if (!sessionSignalMap.has(norm)) {
        sessionSignalMap.set(norm, { ...prevSig, symbol: norm, eodDate });
      }
    }

    const startedAtUtc = existingStatus?.startedAtUtc || new Date().toISOString();
    const checkpointInterval = Math.max(
      1,
      Math.trunc(
        this.engineOptions.signalCheckpointInterval ??
          NsePipelineEngine.DEFAULT_SIGNAL_CHECKPOINT_INTERVAL
      )
    );

    const persistSessionProgress = (
      status: 'IN_PROGRESS' | 'COMPLETED',
      preserveBackup: boolean
    ): void => {
      if (status !== 'COMPLETED') {
        const statusPath = this.getSignalStatusFilePath(root);
        const onDisk = readJsonSafe<{
          sessions: Record<string, SignalSessionProcessingRecord>;
        } | null>(statusPath, null, {
          validate: (p): p is { sessions: Record<string, SignalSessionProcessingRecord> } =>
            this.isValidSignalStatusStore(p),
        });
        const diskRec = onDisk?.sessions?.[eodDate];
        if (
          diskRec &&
          diskRec.status === 'COMPLETED' &&
          diskRec.expectedUniverseSize === expectedUniverseSize &&
          (diskRec.source === 'LEGACY_SIGNAL_LOG_CSV' ||
            this.validatePersistedSessionFile(eodDate, root, diskRec.generatedSignalCount).valid)
        ) {
          this.signalSessionStatuses.set(eodDate, diskRec);
          const diskSession = readJsonSafe<{
            eodDate: string;
            signals: SignalLogEntry[];
          } | null>(this.getSignalSessionFilePath(eodDate, root), null, {
            validate: (p): p is { eodDate: string; signals: SignalLogEntry[] } =>
              this.validateSignalSessionPayloadObject(p, eodDate).valid,
          });
          if (diskSession) {
            this.generatedSignalsByDate.set(eodDate, diskSession.signals);
          }
          return;
        }
      }

      const nowIso = new Date().toISOString();
      const orderedSignals = Array.from(sessionSignalMap.values()).sort((a, b) =>
        a.symbol.localeCompare(b.symbol)
      );
      this.generatedSignalsByDate.set(eodDate, orderedSignals);
      this.persistGeneratedSessionSignals(eodDate, orderedSignals, root, preserveBackup);

      let resolvedStatus: 'IN_PROGRESS' | 'COMPLETED' = status;
      let validationFailureReason: string | undefined;
      if (status === 'COMPLETED') {
        if (processedSet.size < expectedUniverseSize) {
          resolvedStatus = 'IN_PROGRESS';
          validationFailureReason = `Processed symbol count ${processedSet.size} < expected ${expectedUniverseSize}`;
        } else {
          const validation = this.validatePersistedSessionFile(eodDate, root, orderedSignals.length);
          if (!validation.valid) {
            resolvedStatus = 'IN_PROGRESS';
            validationFailureReason =
              validation.reason || 'Signal session JSON file failed basic validation';
          }
        }
      }

      const record: SignalSessionProcessingRecord = {
        eodDate,
        status: resolvedStatus,
        expectedUniverseSize,
        processedSymbolCount: processedSet.size,
        ...(resolvedStatus === 'COMPLETED'
          ? {}
          : { processedSymbols: Array.from(processedSet).sort() }),
        generatedSignalCount: orderedSignals.length,
        source: 'PIPELINE',
        startedAtUtc,
        updatedAtUtc: nowIso,
        ...(resolvedStatus === 'COMPLETED' ? { completedAtUtc: nowIso } : {}),
      };
      this.signalSessionStatuses.set(eodDate, record);
      this.persistSignalSessionStatusStore(root, preserveBackup);

      if (validationFailureReason) {
        throw new Error(
          `Refusing to mark signal session ${eodDate} as COMPLETED: ${validationFailureReason}`
        );
      }
    };

    const marketSessions = this.getExpectedMarketSessionDates();
    const eodSessionIdx = marketSessions.indexOf(eodDate);
    const delivSessionWindow =
      eodSessionIdx >= 0
        ? marketSessions.slice(Math.max(0, eodSessionIdx - 44), eodSessionIdx + 1)
        : marketSessions.filter((d) => d <= eodDate).slice(-45);

    persistSessionProgress('IN_PROGRESS', false);

    const processItem = ({
      sym,
      idx,
      bar: latest,
      fullHistory,
    }: {
      sym: string;
      idx: number;
      bar: DailyBhavRow;
      fullHistory: DailyBhavRow[];
    }): void => {
      if (processedSet.has(sym)) {
        return;
      }

        const key = this.signalKey(sym, eodDate);
        if (
          !this.historicalCsvKeys.has(key) &&
          !isUnknownOrConflictingSeries(latest.series) &&
          latest.close !== null &&
          latest.close > 0 &&
          isTradedPriceBar(latest)
        ) {
          const hist = fullHistory.slice(0, idx + 1);
          const fund = this.fundamentalsBySymbol.get(sym);
          const scrRow = this.screenerBySymbol.get(sym);
          const isIpo = scrRow?.isIpo ?? false;
          const listingAnchorDate =
            fund?.firstTradeDateIso && this.isValidIsoDate(fund.firstTradeDateIso)
              ? fund.firstTradeDateIso
              : hist[0]?.date || '';

          const turnoverHistory = selectMarketTurnoverRowsForSeries(hist, latest.series);
          const avgTurnover20DCr = calculateMarketAlignedAvgTurnover20DCr(
            turnoverHistory,
            turnoverSessionEvidence.marketSessionDates,
            eodDate,
            isIpo,
            20,
            listingAnchorDate,
            turnoverSessionEvidence.unavailableSessionDates
          );

          if (avgTurnover20DCr !== null && avgTurnover20DCr >= 5) {
            const isT2tSeries = isTradeToTradeSeries(latest.series);
            const delivHistSlice = hist.length > 45 ? hist.slice(-45) : hist;
            const seriesHistory = buildSeriesDeliveryTimeline(
              delivHistSlice,
              latest.series,
              delivSessionWindow
            );
            const latestValidatedDelivPer =
              seriesHistory.find((session) => session.date === latest.date)?.delivPer ?? null;
            const delivInfo = this.computeDeliveryAtSlice(seriesHistory, eodDate, isIpo);
            const isDeliveryAB =
              !isT2tSeries &&
              isDeliveryABCategory(delivInfo.deliveryCategory);

            const rvolHistory = selectMarketVolumeRowsForSeries(hist, latest.series);
            const rvol = calculateMarketAlignedLatestRvol(
              rvolHistory,
              this.getExpectedMarketSessionDates(),
              eodDate,
              20
            );
            const isHighRvol = rvol !== null && rvol > 1.5;

            if (isDeliveryAB || isHighRvol) {
              const liquidityTier: LiquidityTier =
                avgTurnover20DCr >= 10
                  ? 'STRONG'
                  : avgTurnover20DCr >= 7.5
                    ? 'MODERATE'
                    : 'LOW';

              const delivQtyRatio = computeDeliveryQuantityRatio(
                hist,
                this.getExpectedMarketSessionDates(),
                eodDate,
                isIpo,
                20,
                listingAnchorDate,
                turnoverSessionEvidence.unavailableSessionDates
              );

              const tradedHist = this.getTechnicalTradedHistory(hist, eodDate, latest.series);
              const closes = tradedHist.map((d) => d.close as number);
              // EMA21 is a real 21-traded-session indicator, not a shortened EMA proxy.
              // Insufficient history remains unavailable and cannot qualify a setup.
              const ema21Series = closes.length >= 21 ? this.computeEmaSeries(closes, 21) : [];
              const ema21 = ema21Series.length > 0 ? (ema21Series[ema21Series.length - 1] ?? null) : null;
              const aboveEma21: boolean | null = ema21 !== null ? latest.close > ema21 : null;

              const rsi14 = closes.length >= 15 ? this.computeRsi14(closes, 14) : null;
              const atr14 = tradedHist.length >= 15 ? this.computeAtr14(tradedHist, 14) : null;

              const changePct =
                latest.prevClose && latest.prevClose > 0
                  ? ((latest.close - latest.prevClose) / latest.prevClose) * 100
                  : null;
              const recent35Bars = tradedHist.slice(-35);
              const hasValid35BarWindow =
                recent35Bars.length === 35 && recent35Bars.every(isValidOhlcRange);
              const maxHigh = hasValid35BarWindow
                ? Math.max(...recent35Bars.map((bar) => bar.high!))
                : null;
              const distFromHighPct =
                maxHigh && maxHigh > 0 ? ((latest.close - maxHigh) / maxHigh) * 100 : null;

                const secKey = (fund?.providerSector || '').trim().toUpperCase();
                const secSt = secKey ? sectorStats.get(secKey) : undefined;
                let sectorStrengthStatus: 'PASS' | 'FAIL' | 'UNKNOWN' | 'WAIT_FOR_DATA' =
                  'UNKNOWN';
                if (!recentHistoryComplete) {
                  sectorStrengthStatus = 'WAIT_FOR_DATA';
                } else if (secSt) {
                  sectorStrengthStatus = evaluateSectorStrengthStatus(
                    secSt.adv,
                    secSt.dec,
                    secSt.ret5dSum,
                    secSt.ret5dCount
                  );
                }

                let setupType = 'No Clear Setup';
                if (
                  (changePct ?? 0) > 1.0 &&
                  isHighRvol &&
                  aboveEma21 &&
                  (distFromHighPct ?? -99) >= -3.5
                ) {
                  setupType = 'Breakout';
                } else if (isDeliveryAB && (delivQtyRatio ?? 0) >= 1.2 && aboveEma21) {
                  setupType = 'Delivery Accumulation';
                } else if (
                  aboveEma21 &&
                  (rsi14 ?? 50) >= 45 &&
                  (rsi14 ?? 50) <= 68 &&
                  (changePct ?? 0) >= 0
                ) {
                  setupType = 'Pullback Entry';
                } else if ((changePct ?? 0) < 0 && isHighRvol) {
                  setupType = 'Possible Pullback';
                }

                const trendClassification =
                  ema21 === null
                    ? 'DATA NOT AVAILABLE'
                    : aboveEma21
                      ? 'Bullish (Close > EMA21)'
                      : 'Bearish (Close < EMA21)';

                const entryZoneLow = Number((latest.close * 0.99).toFixed(2));
                const entryZoneHigh = Number((latest.close * 1.005).toFixed(2));
                const stopLoss =
                  atr14 !== null
                    ? Math.max(0.05, Number((latest.close - 1.5 * atr14).toFixed(2)))
                    : Number((latest.close * 0.94).toFixed(2));
                const riskPerShare = Math.max(0.05, latest.close - stopLoss);
                const stopDistancePct = Number(((riskPerShare / latest.close) * 100).toFixed(2));
                const targetPrice = Number((latest.close + 2 * riskPerShare).toFixed(2));
                const targetRiskRewardRatio = calculateRewardRiskRatio(
                  entryZoneHigh,
                  stopLoss,
                  targetPrice
                );
                const targetRiskReward = `${targetPrice.toFixed(2)} / ${targetRiskRewardRatio !== null ? `${targetRiskRewardRatio.toFixed(2)}R` : 'N/A'}`;

                let score = 0;
                if (delivInfo.deliveryCategory === 'A_AND_B') score += 25;
                else if (isDeliveryAB) score += 18;
                if (liquidityTier === 'STRONG') score += 15;
                else if (liquidityTier === 'MODERATE') score += 12;
                else score += 8;
                if (aboveEma21) score += 15;
                if (rsi14 !== null && rsi14 >= 45 && rsi14 <= 78) score += 10;
                if (rvol !== null && rvol > 2.0) score += 15;
                else if (rvol !== null && rvol > 1.5) score += 10;
                if (!isT2tSeries) {
                  if ((delivQtyRatio ?? 0) >= 1.5) score += 10;
                  else if ((delivQtyRatio ?? 0) >= 1.2) score += 6;
                }
                if (sectorStrengthStatus === 'PASS') score += 5;
                if (marketRegimeStatus === 'PASS') score += 5;
                const v8Score = Math.min(100, Math.round(score));

                const ema44Series = closes.length >= 44 ? this.computeEmaSeries(closes, 44) : [];
                const ema44 = ema44Series.length > 0 ? ema44Series[ema44Series.length - 1] : null;
                const aboveEma44 = ema44 !== null ? latest.close > ema44 : null;
                const ema21AboveEma44 = ema21 !== null && ema44 !== null ? ema21 > ema44 : null;

                let gain3dPct: number | null = null;
                if (closes.length >= 4) {
                  const p3 = closes[closes.length - 4];
                  if (typeof p3 === 'number' && p3 > 0) {
                    gain3dPct = ((latest.close - p3) / p3) * 100;
                  }
                }

                const avgDeliv5D = computeAverageDelivery5D(seriesHistory, isIpo, eodDate);
                const accumulationStage = evaluateAccumulationBreakoutStage({
                  symbol: sym,
                  series: latest.series,
                  isT2tSeries,
                  closePrice: latest.close,
                  prevClose: latest.prevClose,
                  changePct,
                  delivPer: latestValidatedDelivPer,
                  avgDeliv5D,
                  delivQtyRatio,
                  deliveryCategory: delivInfo.deliveryCategory,
                  valid30dCount: delivInfo.valid30dCount,
                  dailyGt60Count: delivInfo.dailyGt60Count,
                  maxConsecutiveRolling5dGt60: delivInfo.maxConsecutiveRolling5dGt60,
                  rvol,
                  rvolBand: isHighRvol ? 'HIGH' : 'LOW',
                  avgTurnover20DCr,
                  liquidityPass: avgTurnover20DCr >= 5,
                  ema21,
                  aboveEma21,
                  ema44,
                  aboveEma44,
                  ema21AboveEma44,
                  rsi14,
                  distFromHighPct,
                  stopDistancePct,
                  recentHistoryComplete,
                  gain3dPct,
                });

                const niftyRs = computeNiftyRelativeStrengthForHistory({
                  stockHistory: hist,
                  marketSessionDates: this.getExpectedMarketSessionDates(),
                  targetDate: eodDate,
                  niftyReturn1mPct: this.getNiftyReturn1mPctForDate(eodDate),
                });

                const marketSectorAlignment = computeMarketSectorAlignment({
                  marketRegimeStatus,
                  sectorStrengthStatus,
                  niftyRsStatus: niftyRs.statusLabel,
                  relativeStrengthNifty: niftyRs.available ? niftyRs.relativeStrength : null,
                });

                const skipReasons: string[] = [];
                if (isT2tSeries) {
                  skipReasons.push(`T2T Mandatory Delivery (${latest.series})`);
                }
                if (sectorStrengthStatus !== 'PASS') {
                  skipReasons.push(`Sector ${sectorStrengthStatus}`);
                }
                if (marketRegimeStatus !== 'PASS') {
                  skipReasons.push(`Regime ${marketRegimeStatus}`);
                }
                if (stopDistancePct > 8) skipReasons.push('Stop > 8%');
                if (!aboveEma21) skipReasons.push('Bearish Trend');
                if (setupType === 'No Clear Setup') skipReasons.push('No Setup');
                if (!isDeliveryAB) skipReasons.push('No Deliv A/B');
                if (setupType !== 'Delivery Accumulation' && !isHighRvol) {
                  skipReasons.push('RVOL <= 1.5x');
                }
                if (v8Score < 70) skipReasons.push('Score < 70');
                if (accumulationStage.qualityTier === 'OVEREXTENDED_CHASE') {
                  skipReasons.push(`Overextended Chase (${accumulationStage.overextensionReason ?? 'Extended'})`);
                }

                const watchlistStatus =
                  !recentHistoryComplete ||
                  sectorStrengthStatus === 'WAIT_FOR_DATA' ||
                  marketRegimeStatus === 'WAIT_FOR_DATA'
                    ? 'WAIT_FOR_DATA'
                    : skipReasons.length === 0 &&
                        !isT2tSeries &&
                        sectorStrengthStatus === 'PASS' &&
                        marketRegimeStatus === 'PASS' &&
                        v8Score >= 70 &&
                        isDeliveryAB
                      ? 'WATCH'
                      : 'SKIP';

                const entry: SignalLogEntry = {
                  eodDate,
                  symbol: sym,
                  watchlistStatus,
                  deliveryCategory: delivInfo.deliveryCategory,
                  liquidityTier,
                  rvol: rvol !== null ? Number(rvol.toFixed(2)) : null,
                  setupType,
                  trendClassification,
                  relativeStrengthNifty: niftyRs.available ? niftyRs.relativeStrength : null,
                  niftyRsStatus: niftyRs.statusLabel,
                  v8Score,
                  entryZoneLow,
                  entryZoneHigh,
                  stopLoss,
                  targetRiskReward,
                  stopDistancePct,
                  sectorStrengthStatus,
                  marketRegimeStatus,
                  closePrice: latest.close,
                  evalSessionsAfter: 0,
                  evalReturnPct: null,
                  evalMfePct: null,
                  evalMaePct: null,
                  evalStatus: 'PENDING',
                  skipReasons,
                  accumulationStage,
                  marketSectorAlignment,
                  qualityTier: accumulationStage.qualityTier,
                  isOverextended: accumulationStage.isOverextended,
                  overextensionReason: accumulationStage.overextensionReason,
                  ema21AboveEma44,
                };
                sessionSignalMap.set(sym, entry);
              }
            }
          }

        processedSet.add(sym);
        this.engineOptions.onSignalSymbolProcessed?.({
          eodDate,
          symbol: sym,
          processedCount: processedSet.size,
          expectedUniverseSize,
        });

        if (processedSet.size % checkpointInterval === 0 && processedSet.size < expectedUniverseSize) {
          persistSessionProgress('IN_PROGRESS', false);
        }
    };

    const handleError = (err: unknown): never => {
      persistSessionProgress('IN_PROGRESS', false);
      throw err;
    };

    const finish = (): void => {
      persistSessionProgress('COMPLETED', true);
      for (const entry of sessionSignalMap.values()) {
        generated.push(entry);
      }
    };

    return {
      expectedEntries,
      processItem,
      handleError,
      finish,
    };
  }

  private trimInactiveBarHistory(): void {
    const protectedSymbols = new Set<string>();
    const illiquidAbSymbols = new Set<string>();
    for (const row of this.screenerRows) {
      if (
        (row.avgTurnover20DCr !== null && row.avgTurnover20DCr >= 2) ||
        row.liquidityPass ||
        row.swingTier === 'TIER_1_READY' ||
        row.swingTier === 'TIER_2_ACCUMULATION'
      ) {
        protectedSymbols.add(row.symbol);
      } else if (row.deliveryCategory === 'A_AND_B' || row.deliveryCategory === 'A_ONLY') {
        illiquidAbSymbols.add(row.symbol);
      }
    }

    const snapshotsPath = path.join(this.getRootDir(), 'data', 'research', 't1_t2_daily_snapshots.json');
    if (fs.existsSync(snapshotsPath)) {
      const parsed = readJsonSafe<{ snapshotsByDate?: Record<string, Array<{ symbol?: string }>> } | null>(
        snapshotsPath,
        null
      );
      if (parsed && parsed.snapshotsByDate && typeof parsed.snapshotsByDate === 'object') {
        for (const entries of Object.values(parsed.snapshotsByDate)) {
          if (!Array.isArray(entries)) continue;
          for (const entry of entries) {
            const sym = (entry?.symbol || '').trim().toUpperCase();
            if (sym) protectedSymbols.add(sym);
          }
        }
      }
    }

    for (const [sym, history] of this.historyBySymbol.entries()) {
      if (protectedSymbols.has(sym)) continue;
      // Preserve 45 bars for illiquid A_AND_B/A_ONLY delivery streak visibility, 30 bars otherwise
      const keepBars = illiquidAbSymbols.has(sym) ? 45 : 30;
      if (history.length > keepBars) {
        history.splice(0, history.length - keepBars);
      }
    }
  }

  private rebuildMergedSignalsFromStores(extraGenerated: SignalLogEntry[] = []): void {
    const deduped = new Map<string, SignalLogEntry>();
    const rollingCutoffDate =
      this.sessionDates.length > 60 ? this.sessionDates[this.sessionDates.length - 21] : '';

    if (rollingCutoffDate) {
      for (const dateKey of Array.from(this.generatedSignalsByDate.keys())) {
        if (dateKey < rollingCutoffDate) {
          this.generatedSignalsByDate.delete(dateKey);
        }
      }
    }

    // 1. Preserve completed historical CSV records within the rolling 21-session window
    for (const s of this.historicalCsvSignals) {
      if (rollingCutoffDate && s.eodDate < rollingCutoffDate) continue;
      if (!this.isVerifiedHistoricalMainboardEquitySignal(s.symbol, s.eodDate)) continue;
      const key = this.signalKey(s.symbol, s.eodDate);
      if (!deduped.has(key)) {
        deduped.set(key, s);
      }
    }

    // 2. Merge persisted per-session generated signals idempotently within the rolling 21-session window
    for (const list of this.generatedSignalsByDate.values()) {
      for (const s of list) {
        if (rollingCutoffDate && s.eodDate < rollingCutoffDate) continue;
        if (!this.isVerifiedHistoricalMainboardEquitySignal(s.symbol, s.eodDate)) continue;
        const key = this.signalKey(s.symbol, s.eodDate);
        if (!deduped.has(key)) {
          deduped.set(key, s);
        }
      }
    }

    // 3. Merge newly generated entries without duplicating or overwriting preserved records
    for (const s of extraGenerated) {
      if (rollingCutoffDate && s.eodDate < rollingCutoffDate) continue;
      if (!this.isVerifiedHistoricalMainboardEquitySignal(s.symbol, s.eodDate)) continue;
      const key = this.signalKey(s.symbol, s.eodDate);
      if (!deduped.has(key)) {
        deduped.set(key, s);
      }
    }

    const merged = Array.from(deduped.values());
    merged.sort((a, b) => {
      const d = b.eodDate.localeCompare(a.eodDate);
      if (d !== 0) return d;
      const wDiff = (b.watchlistStatus === 'WATCH' ? 1 : 0) - (a.watchlistStatus === 'WATCH' ? 1 : 0);
      if (wDiff !== 0) return wDiff;
      const sDiff = (b.v8Score ?? -999) - (a.v8Score ?? -999);
      if (sDiff !== 0) return sDiff;
      return a.symbol.localeCompare(b.symbol);
    });
    this.signals = merged;
    this.signalsBySymbol.clear();
    for (const entry of merged) {
      const list = this.signalsBySymbol.get(entry.symbol);
      if (list) list.push(entry);
      else this.signalsBySymbol.set(entry.symbol, [entry]);
    }
    this.overviewCache = null;
  }

  private finalizeGeneratedSignals(generated: SignalLogEntry[]): void {
    this.rebuildMergedSignalsFromStores(generated);
  }

  private attachLatestSignalsToScreener(): void {
    for (const row of this.screenerRows) {
      const latestSignal = this.signalsBySymbol.get(row.symbol)?.[0] ?? null;
      row.latestSignalSetup = latestSignal?.setupType ?? null;
      row.latestV8Score = latestSignal?.v8Score ?? null;
    }
  }

  private async evaluateSignalOutcomesAsync(): Promise<void> {
    const HORIZONS: Array<{ key: SignalHorizonKey; sessions: 5 | 10 | 20 }> = [
      { key: '5D', sessions: 5 },
      { key: '10D', sessions: 10 },
      { key: '20D', sessions: 20 },
    ];

    interface HorizonAccumulator {
      horizonSessions: 5 | 10 | 20;
      totalCount: number;
      maturedCount: number;
      positiveReturnCount: number;
      sumRet: number;
      sumMfe: number;
      sumMae: number;
    }

    const createGroupAccumulator = () => ({
      totalCount: 0,
      horizons: {
        '5D': { horizonSessions: 5 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '10D': { horizonSessions: 10 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '20D': { horizonSessions: 20 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
      } satisfies Record<SignalHorizonKey, HorizonAccumulator>,
    });

    const finalizeBucket = (acc: HorizonAccumulator): SignalHorizonBucketStats => ({
      horizonSessions: acc.horizonSessions,
      totalCount: acc.totalCount,
      maturedCount: acc.maturedCount,
      pendingCount: Math.max(0, acc.totalCount - acc.maturedCount),
      positiveReturnCount: acc.positiveReturnCount,
      winRatePct: acc.maturedCount > 0 ? (acc.positiveReturnCount / acc.maturedCount) * 100 : null,
      avgReturnPct: acc.maturedCount > 0 ? acc.sumRet / acc.maturedCount : null,
      avgMfePct: acc.maturedCount > 0 ? acc.sumMfe / acc.maturedCount : null,
      avgMaePct: acc.maturedCount > 0 ? acc.sumMae / acc.maturedCount : null,
    });

    const watchAcc = createGroupAccumulator();
    const skipAcc = createGroupAccumulator();
    let waitTotal = 0;
    const reasonCounts = new Map<string, number>();
    const diagnosticTagCounts = new Map<string, number>();
    const expectedDatesCache = new Map<string, string[]>();
    const retainDetailDates = new Set(this.sessionDates.slice(-15));
    const retainAllDetail = this.signals.length <= 5000;
    let lastYield = Date.now();

    for (let sIdx = 0; sIdx < this.signals.length; sIdx++) {
      const sig = this.signals[sIdx];
      this.evaluateSingleSignalOutcome(
        sig,
        HORIZONS,
        watchAcc,
        skipAcc,
        reasonCounts,
        diagnosticTagCounts,
        (isWait) => {
          if (isWait) waitTotal++;
        },
        expectedDatesCache,
        retainAllDetail || retainDetailDates.has(sig.eodDate)
      );
      if (Date.now() - lastYield >= 12) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }

    this.finalizeSignalSummaryStats(
      watchAcc,
      skipAcc,
      waitTotal,
      reasonCounts,
      diagnosticTagCounts,
      finalizeBucket
    );
  }

  private evaluateSingleSignalOutcome(
    sig: SignalLogEntry,
    HORIZONS: Array<{ key: SignalHorizonKey; sessions: 5 | 10 | 20 }>,
    watchAcc: {
      totalCount: number;
      horizons: Record<
        SignalHorizonKey,
        {
          horizonSessions: 5 | 10 | 20;
          totalCount: number;
          maturedCount: number;
          positiveReturnCount: number;
          sumRet: number;
          sumMfe: number;
          sumMae: number;
        }
      >;
    },
    skipAcc: {
      totalCount: number;
      horizons: Record<
        SignalHorizonKey,
        {
          horizonSessions: 5 | 10 | 20;
          totalCount: number;
          maturedCount: number;
          positiveReturnCount: number;
          sumRet: number;
          sumMfe: number;
          sumMae: number;
        }
      >;
    },
    reasonCounts: Map<string, number>,
    diagnosticTagCounts: Map<string, number>,
    onWait: (isWait: boolean) => void,
    expectedDatesCache?: Map<string, string[]>,
    retainDetailedOutcomes = true
  ): void {
    if (sig.watchlistStatus === 'SKIP') {
      for (const reason of sig.skipReasons ?? []) {
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      }
    }

    const hist = this.historyBySymbol.get(sig.symbol);
    const baseClose = sig.closePrice;

    let h5Outcome: SignalHorizonOutcome = {
      horizonSessions: 5,
      status: 'PENDING',
      availableSessions: 0,
      returnPct: null,
      mfePct: null,
      maePct: null,
    };
    let h10Outcome: SignalHorizonOutcome = {
      horizonSessions: 10,
      status: 'PENDING',
      availableSessions: 0,
      returnPct: null,
      mfePct: null,
      maePct: null,
    };
    let h20Outcome: SignalHorizonOutcome = {
      horizonSessions: 20,
      status: 'PENDING',
      availableSessions: 0,
      returnPct: null,
      mfePct: null,
      maePct: null,
    };

    if (hist && hist.length > 0 && baseClose !== null && Number.isFinite(baseClose) && baseClose > 0) {
      let expectedDates = expectedDatesCache?.get(sig.eodDate);
      if (!expectedDates) {
        const calendar = (this.nseTradingCalendar ??= loadNseTradingCalendar(this.getRootDir()));
        expectedDates = [];
        const signalDateMs = Date.parse(`${sig.eodDate}T00:00:00Z`);

        if (Number.isFinite(signalDateMs)) {
          for (let ms = signalDateMs + 86_400_000; expectedDates.length < 20; ms += 86_400_000) {
            const isoDate = new Date(ms).toISOString().slice(0, 10);
            // Do not infer official trading sessions for years missing from the checked-in NSE calendar.
            if (!calendar.holidaysByYear.has(isoDate.slice(0, 4))) break;
            if (isNseTradingDay(isoDate, calendar)) expectedDates.push(isoDate);
          }
        }
        expectedDatesCache?.set(sig.eodDate, expectedDates);
      }

      const eqBarsByDate = new Map<string, (typeof hist)[number]>();
      if (expectedDates.length > 0) {
        const startIdx = this.upperBoundDateIndex(hist, sig.eodDate);
        const maxHorizonDate = expectedDates[expectedDates.length - 1];
        for (let hIdx = startIdx; hIdx < hist.length; hIdx++) {
          const bar = hist[hIdx];
          if (bar.date > maxHorizonDate) break;
          if (
            normalizeSeriesCode(bar.series) === 'EQ' &&
            bar.close !== null &&
            Number.isFinite(bar.close) &&
            bar.close > 0
          ) {
            eqBarsByDate.set(bar.date, bar);
          }
        }
      }

      const buildHorizonOutcome = (sessions: 5 | 10 | 20): SignalHorizonOutcome => {
        const dates = expectedDates.slice(0, sessions);
        const horizonBars: Array<(typeof hist)[number]> = [];
        let availableSessions = 0;

        for (const date of dates) {
          const bar = eqBarsByDate.get(date);
          if (!this.validatedBhavcopySessionDates.has(date) || !bar) break;
          horizonBars.push(bar);
          availableSessions++;
        }

        if (
          dates.length !== sessions ||
          horizonBars.length !== sessions
        ) {
          return {
            horizonSessions: sessions,
            status: 'PENDING',
            availableSessions,
            returnPct: null,
            mfePct: null,
            maePct: null,
          };
        }

        let maxHigh = -Infinity;
        let minLow = Infinity;
        for (const bar of horizonBars) {
          const high =
            bar.high !== null && Number.isFinite(bar.high) && bar.high > 0 ? bar.high : bar.close!;
          const low =
            bar.low !== null && Number.isFinite(bar.low) && bar.low > 0 ? bar.low : bar.close!;
          maxHigh = Math.max(maxHigh, high);
          minLow = Math.min(minLow, low);
        }
        const finalClose = horizonBars[sessions - 1].close!;
        return {
          horizonSessions: sessions,
          status: 'MATURED',
          availableSessions: sessions,
          returnPct: ((finalClose - baseClose) / baseClose) * 100,
          mfePct: ((maxHigh - baseClose) / baseClose) * 100,
          maePct: ((minLow - baseClose) / baseClose) * 100,
        };
      };

      h5Outcome = buildHorizonOutcome(5);
      h10Outcome = buildHorizonOutcome(10);
      h20Outcome = buildHorizonOutcome(20);
    }
    const computedHorizons = {
      '5D': h5Outcome,
      '10D': h10Outcome,
      '20D': h20Outcome,
    };
    sig.evalStatus = h5Outcome.status;
    sig.evalSessionsAfter = h5Outcome.status === 'MATURED' ? 5 : 0;
    sig.evalReturnPct = h5Outcome.returnPct;
    sig.evalMfePct = h5Outcome.mfePct;
    sig.evalMaePct = h5Outcome.maePct;

    const computedDiagnostics = evaluatePostMortemDiagnostics({
      returnPct: sig.evalReturnPct,
      maePct: sig.evalMaePct,
      stopDistancePct: sig.stopDistancePct,
      outcome:
        sig.evalMaePct !== null &&
        sig.stopDistancePct !== null &&
        sig.stopDistancePct > 0 &&
        sig.evalMaePct <= -Math.abs(sig.stopDistancePct)
          ? 'STOP_HIT'
          : sig.evalReturnPct !== null && sig.evalReturnPct < 0
            ? 'TIME_EXIT'
            : undefined,
      isOverextended: sig.isOverextended ?? sig.accumulationStage?.isOverextended,
      distFromEma21Pct: sig.accumulationStage?.distFromEma21Pct,
      marketSectorAlignment: sig.marketSectorAlignment,
      marketRegimeStatus: sig.marketRegimeStatus,
      sectorStrengthStatus: sig.sectorStrengthStatus,
      rvol: sig.rvol,
      setupType: sig.setupType,
      hasCorporateActionDiscontinuity: (sig.skipReasons ?? []).some(
        (r) =>
          r.toLowerCase().includes('corporate action') ||
          r.toLowerCase().includes('discontinuity') ||
          r.toLowerCase().includes('quarantine')
      ),
    });

    if (retainDetailedOutcomes) {
      sig.evalHorizons = computedHorizons;
      sig.postMortemDiagnostics = computedDiagnostics;
    } else {
      delete sig.evalHorizons;
      delete sig.postMortemDiagnostics;
    }

    if (computedDiagnostics && computedDiagnostics.length > 0) {
      for (const tag of computedDiagnostics) {
        diagnosticTagCounts.set(tag, (diagnosticTagCounts.get(tag) ?? 0) + 1);
      }
    }

    const targetGroup =
      sig.watchlistStatus === 'WATCH'
        ? watchAcc
        : sig.watchlistStatus === 'SKIP'
          ? skipAcc
          : null;
    if (!targetGroup) {
      onWait(true);
      return;
    }

    targetGroup.totalCount++;
    for (const { key } of HORIZONS) {
      const outcome = computedHorizons[key];
      const bucket = targetGroup.horizons[key];
      bucket.totalCount++;
      if (
        outcome.status === 'MATURED' &&
        outcome.returnPct !== null &&
        outcome.mfePct !== null &&
        outcome.maePct !== null
      ) {
        bucket.maturedCount++;
        if (outcome.returnPct > 0) bucket.positiveReturnCount++;
        bucket.sumRet += outcome.returnPct;
        bucket.sumMfe += outcome.mfePct;
        bucket.sumMae += outcome.maePct;
      }
    }
  }

  private ensureSignalDisplayDetails(sig: SignalLogEntry, expectedDatesCache?: Map<string, string[]>): SignalLogEntry {
    if (sig.evalHorizons && sig.postMortemDiagnostics) return sig;
    const dummyReasons = new Map<string, number>();
    const dummyTags = new Map<string, number>();
    const dummyAcc = {
      totalCount: 0,
      horizons: {
        '5D': { horizonSessions: 5 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '10D': { horizonSessions: 10 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '20D': { horizonSessions: 20 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
      },
    };
    const copy: SignalLogEntry = { ...sig };
    this.evaluateSingleSignalOutcome(
      copy,
      [
        { key: '5D', sessions: 5 },
        { key: '10D', sessions: 10 },
        { key: '20D', sessions: 20 },
      ],
      dummyAcc,
      dummyAcc,
      dummyReasons,
      dummyTags,
      () => undefined,
      expectedDatesCache,
      true
    );
    return copy;
  }

  private finalizeSignalSummaryStats<T>(
    watchAcc: { totalCount: number; horizons: Record<SignalHorizonKey, T> },
    skipAcc: { totalCount: number; horizons: Record<SignalHorizonKey, T> },
    waitTotal: number,
    reasonCounts: Map<string, number>,
    diagnosticTagCounts: Map<string, number>,
    finalizeBucket: (acc: T) => SignalHorizonBucketStats
  ): void {
    const rejectionBreakdown = Array.from(reasonCounts.entries())
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count);

    const postMortemDiagnosticBreakdown = Array.from(diagnosticTagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count);

    const watchStats: SignalGroupHorizonStats = {
      totalCount: watchAcc.totalCount,
      horizons: {
        '5D': finalizeBucket(watchAcc.horizons['5D']),
        '10D': finalizeBucket(watchAcc.horizons['10D']),
        '20D': finalizeBucket(watchAcc.horizons['20D']),
      },
    };
    const skipStats: SignalGroupHorizonStats = {
      totalCount: skipAcc.totalCount,
      horizons: {
        '5D': finalizeBucket(skipAcc.horizons['5D']),
        '10D': finalizeBucket(skipAcc.horizons['10D']),
        '20D': finalizeBucket(skipAcc.horizons['20D']),
      },
    };
    const defaultWatch5D = watchStats.horizons['5D'];

    this.signalSummaryStats = {
      total: this.signals.length,
      watchTotal: watchStats.totalCount,
      skipTotal: skipStats.totalCount,
      waitTotal,
      defaultHorizon: '5D',
      watch: watchStats,
      skip: skipStats,
      evaluatedCount: defaultWatch5D.maturedCount,
      positiveReturnCount: defaultWatch5D.positiveReturnCount,
      winRatePct: defaultWatch5D.winRatePct,
      avgReturnPct: defaultWatch5D.avgReturnPct,
      avgMfePct: defaultWatch5D.avgMfePct,
      avgMaePct: defaultWatch5D.avgMaePct,
      rejectionBreakdown,
      postMortemDiagnosticBreakdown,
    };
  }

  private evaluateSignalOutcomes(): void {
    const HORIZONS: Array<{ key: SignalHorizonKey; sessions: 5 | 10 | 20 }> = [
      { key: '5D', sessions: 5 },
      { key: '10D', sessions: 10 },
      { key: '20D', sessions: 20 },
    ];

    interface HorizonAccumulator {
      horizonSessions: 5 | 10 | 20;
      totalCount: number;
      maturedCount: number;
      positiveReturnCount: number;
      sumRet: number;
      sumMfe: number;
      sumMae: number;
    }

    const createGroupAccumulator = () => ({
      totalCount: 0,
      horizons: {
        '5D': { horizonSessions: 5 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '10D': { horizonSessions: 10 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
        '20D': { horizonSessions: 20 as const, totalCount: 0, maturedCount: 0, positiveReturnCount: 0, sumRet: 0, sumMfe: 0, sumMae: 0 },
      } satisfies Record<SignalHorizonKey, HorizonAccumulator>,
    });

    const finalizeBucket = (acc: HorizonAccumulator): SignalHorizonBucketStats => ({
      horizonSessions: acc.horizonSessions,
      totalCount: acc.totalCount,
      maturedCount: acc.maturedCount,
      pendingCount: Math.max(0, acc.totalCount - acc.maturedCount),
      positiveReturnCount: acc.positiveReturnCount,
      winRatePct: acc.maturedCount > 0 ? (acc.positiveReturnCount / acc.maturedCount) * 100 : null,
      avgReturnPct: acc.maturedCount > 0 ? acc.sumRet / acc.maturedCount : null,
      avgMfePct: acc.maturedCount > 0 ? acc.sumMfe / acc.maturedCount : null,
      avgMaePct: acc.maturedCount > 0 ? acc.sumMae / acc.maturedCount : null,
    });

    const watchAcc = createGroupAccumulator();
    const skipAcc = createGroupAccumulator();
    let waitTotal = 0;
    const reasonCounts = new Map<string, number>();
    const diagnosticTagCounts = new Map<string, number>();
    const expectedDatesCache = new Map<string, string[]>();
    const retainDetailDates = new Set(this.sessionDates.slice(-15));
    const retainAllDetail = this.signals.length <= 5000;

    for (const sig of this.signals) {
      this.evaluateSingleSignalOutcome(
        sig,
        HORIZONS,
        watchAcc,
        skipAcc,
        reasonCounts,
        diagnosticTagCounts,
        (isWait) => {
          if (isWait) waitTotal++;
        },
        expectedDatesCache,
        retainAllDetail || retainDetailDates.has(sig.eodDate)
      );
    }

    this.finalizeSignalSummaryStats(
      watchAcc,
      skipAcc,
      waitTotal,
      reasonCounts,
      diagnosticTagCounts,
      finalizeBucket
    );
  }

  private computeEmaSeries(closes: ReadonlyArray<NumericInput>, period: number): Array<number | null> {
    return calculateEmaSeries(closes, period);
  }

  private computeRsi14(closes: ReadonlyArray<NumericInput>, period = 14): number | null {
    return calculateLatestWilderRsi(closes, period);
  }

  private computeAtr14(history: DailyBhavRow[], period = 14): number | null {
    if (!Number.isInteger(period) || period < 1 || history.length < period + 1) return null;
    const validOhlc = history.every(isValidOhlcRange);
    if (!validOhlc) return null;

    const trs: number[] = [];
    for (let i = 1; i < history.length; i++) {
      const curr = history[i];
      const prevClose = curr.prevClose;
      if (
        prevClose === null ||
        !Number.isFinite(prevClose) ||
        prevClose <= 0
      ) return null;
      const tr = Math.max(
        curr.high! - curr.low!,
        Math.abs(curr.high! - prevClose),
        Math.abs(curr.low! - prevClose)
      );
      if (!Number.isFinite(tr) || tr < 0) return null;
      trs.push(tr);
    }
    if (trs.length !== history.length - 1 || trs.length < period) return null;
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
      atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
  }

  private getBhavcopyFiles(root: string): Array<{ dir: string; f: string; iso: string }> {
    const audit = auditBhavcopyArchiveContinuity({
      rootDir: root,
      referenceIsoDate: this.engineOptions.referenceIsoDate,
      replayCutoff: this.engineOptions.replaySeriesMode ? this.engineOptions.referenceIsoDate : undefined,
      asOfEodClosed: this.engineOptions.asOfEodClosed,
      minRows: this.engineOptions.minRows,
      minSessions: this.engineOptions.minSessions,
      useValidationCache: true,
    });
    this.bhavcopyAudit = audit;

    if (audit.invalidFileCount > 0 || audit.missingSessionCount > 0) {
      console.warn(
        `[BhavcopyAudit] status=${audit.dataContinuityStatus} filenames=${audit.filenameCount} validated=${audit.validatedFileCount} expected=${audit.expectedTradingSessionCount} missing=${audit.missingSessionCount} invalid=${audit.invalidFileCount} latestValidated=${audit.latestValidatedEodDate || 'none'}`
      );
    }

    const files = audit.validFiles.map(({ dir, f, iso }) => ({ dir, f, iso }));
    this.sessionDates = files.map((x) => x.iso);
    this.validatedBhavcopySessionDates = new Set(this.sessionDates);
    this.expectedSessionDates = [...audit.expectedTradingSessionDates];
    this.latestSessionDate = files[files.length - 1]?.iso || '';
    return files;
  }

  private async getBhavcopyFilesAsync(
    root: string
  ): Promise<Array<{ dir: string; f: string; iso: string }>> {
    const audit = await auditBhavcopyArchiveContinuityAsync({
      rootDir: root,
      referenceIsoDate: this.engineOptions.referenceIsoDate,
      replayCutoff: this.engineOptions.replaySeriesMode ? this.engineOptions.referenceIsoDate : undefined,
      asOfEodClosed: this.engineOptions.asOfEodClosed,
      minRows: this.engineOptions.minRows,
      minSessions: this.engineOptions.minSessions,
      useValidationCache: true,
    });
    this.bhavcopyAudit = audit;

    if (audit.invalidFileCount > 0 || audit.missingSessionCount > 0) {
      console.warn(
        `[BhavcopyAudit] status=${audit.dataContinuityStatus} filenames=${audit.filenameCount} validated=${audit.validatedFileCount} expected=${audit.expectedTradingSessionCount} missing=${audit.missingSessionCount} invalid=${audit.invalidFileCount} latestValidated=${audit.latestValidatedEodDate || 'none'}`
      );
    }

    const files = audit.validFiles.map(({ dir, f, iso }) => ({ dir, f, iso }));
    this.sessionDates = files.map((x) => x.iso);
    this.validatedBhavcopySessionDates = new Set(this.sessionDates);
    this.expectedSessionDates = [...audit.expectedTradingSessionDates];
    this.latestSessionDate = files[files.length - 1]?.iso || '';
    return files;
  }

  private parseBhavcopyFileIntoHistory(
    dir: string,
    f: string,
    iso: string,
    allowedSeries: Set<string>
  ): void {
    const content = fs.readFileSync(path.join(dir, f), 'utf-8');
    const lines = content.split(/\r?\n/);
    if (lines.length < 2) return;

    const headerCols = parseCsvLine(lines[0].replace(/^\uFEFF/, '')).map((h) => h.trim());
    const idx = {
      SYMBOL: headerCols.indexOf('SYMBOL'),
      SERIES: headerCols.indexOf('SERIES'),
      DATE1: headerCols.indexOf('DATE1'),
      PREV_CLOSE: headerCols.indexOf('PREV_CLOSE'),
      OPEN_PRICE: headerCols.indexOf('OPEN_PRICE'),
      HIGH_PRICE: headerCols.indexOf('HIGH_PRICE'),
      LOW_PRICE: headerCols.indexOf('LOW_PRICE'),
      CLOSE_PRICE: headerCols.indexOf('CLOSE_PRICE'),
      AVG_PRICE: headerCols.indexOf('AVG_PRICE'),
      TTL_TRD_QNTY: headerCols.indexOf('TTL_TRD_QNTY'),
      TURNOVER_LACS: headerCols.indexOf('TURNOVER_LACS'),
      NO_OF_TRADES: headerCols.indexOf('NO_OF_TRADES'),
      DELIV_QTY: headerCols.indexOf('DELIV_QTY'),
      DELIV_PER: headerCols.indexOf('DELIV_PER'),
    };

    const seenToday = new Map<string, DailyBhavRow>();
    const competingBoardBySym = new Map<string, Set<string>>();
    const unsupportedSeriesBySym = new Map<string, Set<string>>();
    const conflictedToday = new Set<string>();
    const parsedDateCache = new Map<string, string>();

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.trim() === '') continue;
      const cols = parseCsvLine(line);
      const sym = (cols[idx.SYMBOL] || '').trim().toUpperCase();
      if (!sym) continue;
      const rawSeries = (cols[idx.SERIES] || '').trim().toUpperCase();
      const series = normalizeSeriesCode(rawSeries);

      const rawDateCell = idx.DATE1 >= 0 ? (cols[idx.DATE1] || '').trim() : '';
      let rowIso = iso;
      if (rawDateCell) {
        let parsedDate = parsedDateCache.get(rawDateCell);
        if (parsedDate === undefined) {
          parsedDate = parseBhavDateToIso(rawDateCell);
          parsedDateCache.set(rawDateCell, parsedDate);
        }
        if (!parsedDate) continue;
        rowIso = parsedDate;
      }

      if (NsePipelineEngine.COMPETING_BOARD_SERIES.has(series)) {
        let boardSet = competingBoardBySym.get(sym);
        if (!boardSet) {
          boardSet = new Set<string>();
          competingBoardBySym.set(sym, boardSet);
        }
        boardSet.add(series);
      } else {
        // Blank/unknown and any non-empty future or unsupported series (for
        // example N3) are retained as explicit unsupported evidence.
        let unsupportedSet = unsupportedSeriesBySym.get(sym);
        if (!unsupportedSet) {
          unsupportedSet = new Set<string>();
          unsupportedSeriesBySym.set(sym, unsupportedSet);
        }
        unsupportedSet.add(series);
      }

      const boardSet = competingBoardBySym.get(sym);
      const unsupportedSet = unsupportedSeriesBySym.get(sym);
      const hasBoardConflict =
        (boardSet !== undefined && boardSet.size > 1) ||
        (boardSet !== undefined && boardSet.size >= 1 && unsupportedSet !== undefined);

      if (hasBoardConflict) {
        conflictedToday.add(sym);
        const conflictList = Array.from(
          new Set([
            ...(boardSet ? Array.from(boardSet) : []),
            ...(unsupportedSet ? Array.from(unsupportedSet) : []),
          ])
        ).sort();
        this.seriesConflictBySymbol.set(sym, { date: rowIso, series: conflictList });
        this.latestBhavcopySeriesBySymbol.set(sym, {
          date: rowIso,
          series: CONFLICT_SERIES_TOKEN,
        });
        const prev = seenToday.get(sym);
        seenToday.set(sym, {
          date: rowIso,
          symbol: sym,
          series: CONFLICT_SERIES_TOKEN,
          prevClose: prev?.prevClose ?? parsePositiveBhavPrice(cols[idx.PREV_CLOSE]),
          open: prev?.open ?? parsePositiveBhavPrice(cols[idx.OPEN_PRICE]),
          high: prev?.high ?? parsePositiveBhavPrice(cols[idx.HIGH_PRICE]),
          low: prev?.low ?? parsePositiveBhavPrice(cols[idx.LOW_PRICE]),
          close: prev?.close ?? parsePositiveBhavPrice(cols[idx.CLOSE_PRICE]),
          avgPrice: prev?.avgPrice ?? parsePositiveBhavPrice(cols[idx.AVG_PRICE]),
          volume: prev?.volume ?? parseNonNegativeBhavNum(cols[idx.TTL_TRD_QNTY]),
          turnoverLacs: prev?.turnoverLacs ?? parseNonNegativeBhavNum(cols[idx.TURNOVER_LACS]),
          trades: prev?.trades ?? parseNonNegativeBhavNum(cols[idx.NO_OF_TRADES]),
          delivQty: null,
          delivPer: null,
        });
        continue;
      }

      const prevObs = this.latestBhavcopySeriesBySymbol.get(sym);
      if (
        !prevObs ||
        rowIso > prevObs.date ||
        (rowIso === prevObs.date &&
          prevObs.series !== CONFLICT_SERIES_TOKEN &&
          !NsePipelineEngine.VALID_MAINBOARD_SERIES.has(prevObs.series) &&
          NsePipelineEngine.VALID_MAINBOARD_SERIES.has(series)) ||
        (rowIso === prevObs.date &&
          prevObs.series !== CONFLICT_SERIES_TOKEN &&
          series === 'EQ')
      ) {
        this.latestBhavcopySeriesBySymbol.set(sym, { date: rowIso, series });
      }

      const allowRowSeries = allowedSeries.has(series) || series === 'UNKNOWN';
      if (!allowRowSeries || conflictedToday.has(sym)) continue;

      const prev = seenToday.get(sym);
      if (prev && prev.series === CONFLICT_SERIES_TOKEN) continue;

      const canonSym = this.internStr(sym);
      const canonSeries = this.internStr(series);
      const canonDate = this.internStr(rowIso);
      const row: DailyBhavRow = {
        date: canonDate,
        symbol: canonSym,
        series: canonSeries,
        prevClose: parsePositiveBhavPrice(cols[idx.PREV_CLOSE]),
        open: parsePositiveBhavPrice(cols[idx.OPEN_PRICE]),
        high: parsePositiveBhavPrice(cols[idx.HIGH_PRICE]),
        low: parsePositiveBhavPrice(cols[idx.LOW_PRICE]),
        close: parsePositiveBhavPrice(cols[idx.CLOSE_PRICE]),
        avgPrice: parsePositiveBhavPrice(cols[idx.AVG_PRICE]),
        volume: parseNonNegativeBhavNum(cols[idx.TTL_TRD_QNTY]),
        turnoverLacs: parseNonNegativeBhavNum(cols[idx.TURNOVER_LACS]),
        trades: parseNonNegativeBhavNum(cols[idx.NO_OF_TRADES]),
        delivQty: canonSeries === 'UNKNOWN' ? null : parseNonNegativeBhavNum(cols[idx.DELIV_QTY]),
        delivPer: canonSeries === 'UNKNOWN' ? null : parseBhavDeliveryPct(cols[idx.DELIV_PER]),
      };

      if (prev && prev.series === 'EQ' && row.series === 'EQ') {
        const comparedFields: Array<keyof DailyBhavRow> = [
          'date',
          'prevClose',
          'open',
          'high',
          'low',
          'close',
          'avgPrice',
          'volume',
          'turnoverLacs',
          'trades',
          'delivQty',
          'delivPer',
        ];
        const exactDuplicate = comparedFields.every((field) => prev[field] === row[field]);
        if (exactDuplicate) continue;

        // Same symbol/date with materially different EQ values is corrupt evidence:
        // invalidate the entire daily bar instead of silently keeping the first row.
        conflictedToday.add(sym);
        this.seriesConflictBySymbol.set(sym, {
          date: rowIso,
          series: ['EQ_DUPLICATE_CONFLICT'],
        });
        this.latestBhavcopySeriesBySymbol.set(sym, {
          date: rowIso,
          series: CONFLICT_SERIES_TOKEN,
        });
        seenToday.set(sym, {
          date: rowIso,
          symbol: sym,
          series: CONFLICT_SERIES_TOKEN,
          prevClose: null,
          open: null,
          high: null,
          low: null,
          close: null,
          avgPrice: null,
          volume: null,
          turnoverLacs: null,
          trades: null,
          delivQty: null,
          delivPer: null,
        });
        continue;
      }

      if (prev && prev.series === 'EQ' && series !== 'UNKNOWN') continue;
      seenToday.set(sym, row);
    }

    for (const [sym, row] of seenToday.entries()) {
      const list = this.historyBySymbol.get(sym);
      if (list) {
        const last = list[list.length - 1];
        if (last && last.date === row.date) {
          list[list.length - 1] = row;
        } else if (!last || last.date < row.date || !list.some((x) => x.date === row.date)) {
          list.push(row);
        }
      } else {
        this.historyBySymbol.set(sym, [row]);
      }
    }
  }

  private loadBhavcopiesAndBuildScreener(root: string): void {
    this.historyBySymbol.clear();
    this.latestBhavcopySeriesBySymbol.clear();
    this.seriesConflictBySymbol.clear();
    this.screenerBySymbol.clear();
    this.screenerRows = [];

    const files = this.getBhavcopyFiles(root);
    if (files.length === 0) return;

    const allowedSeries = NsePipelineEngine.VALID_MAINBOARD_SERIES;
    for (const { dir, f, iso } of files) {
      this.parseBhavcopyFileIntoHistory(dir, f, iso, allowedSeries);
    }

    const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
    this.ipoExcludedLeakSymbols.clear();
    this.loadHistoricalCatalystEventsCache(root);
    const rows: ScreenerRow[] = [];

    for (const [sym, history] of this.historyBySymbol.entries()) {
      const row = this.buildScreenerRowForSymbol(sym, history, ipoCutoffDate);
      if (row) {
        rows.push(row);
        this.screenerBySymbol.set(sym, row);
      }
    }

    rows.sort((a, b) => (b.rvol ?? -1) - (a.rvol ?? -1));
    this.screenerRows = rows;
    this.trimInactiveBarHistory();
  }

  private async loadBhavcopiesAndBuildScreenerAsync(root: string): Promise<void> {
    this.historyBySymbol.clear();
    this.latestBhavcopySeriesBySymbol.clear();
    this.seriesConflictBySymbol.clear();
    this.screenerBySymbol.clear();
    this.screenerRows = [];

    const files = await this.getBhavcopyFilesAsync(root);
    if (files.length === 0) return;
    await this.yieldToEventLoop();

    const allowedSeries = NsePipelineEngine.VALID_MAINBOARD_SERIES;
    let lastYield = Date.now();
    for (let i = 0; i < files.length; i++) {
      const { dir, f, iso } = files[i];
      this.parseBhavcopyFileIntoHistory(dir, f, iso, allowedSeries);
      if (Date.now() - lastYield >= 12) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }

    const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
    this.ipoExcludedLeakSymbols.clear();
    this.loadHistoricalCatalystEventsCache(root);
    const rows: ScreenerRow[] = [];
    lastYield = Date.now();

    for (const [sym, history] of this.historyBySymbol.entries()) {
      const row = this.buildScreenerRowForSymbol(sym, history, ipoCutoffDate);
      if (row) {
        rows.push(row);
        this.screenerBySymbol.set(sym, row);
      }
      if (Date.now() - lastYield >= 12) {
        await this.yieldToEventLoop();
        lastYield = Date.now();
      }
    }

    rows.sort((a, b) => (b.rvol ?? -1) - (a.rvol ?? -1));
    this.screenerRows = rows;
    this.trimInactiveBarHistory();
  }

  private buildScreenerRowForSymbol(
    sym: string,
    history: DailyBhavRow[],
    ipoCutoffDate: string
  ): ScreenerRow | null {
    {
      const latest = history[history.length - 1];
      if (!latest || latest.date !== this.latestSessionDate || latest.close === null) return null;
      const fundPreCheck = this.fundamentalsBySymbol.get(sym);
      if (!this.isVerifiedMainboardEquity(sym, latest.series)) return null;

      const bhavListingDate = history[0]?.date || '';
      const sessionsCount = history.length;
      const fundPre = fundPreCheck;
      const refIsoForIpo = this.latestSessionDate || toIstDateIso();
      const rawFirstTradeDate =
        fundPre?.firstTradeDateIso && this.isValidIsoDate(fundPre.firstTradeDateIso)
          ? (fundPre.firstTradeDateIso as string)
          : '';
      const hasRawFirstTrade = Boolean(rawFirstTradeDate);
      const suspiciousClusterDates = this.getSuspiciousIpoClusterDates(refIsoForIpo);
      const signedFirstTradeAge = hasRawFirstTrade
        ? this.diffDaysSignedBetween(refIsoForIpo, rawFirstTradeDate)
        : null;
      const isFutureFirstTrade = signedFirstTradeAge !== null && signedFirstTradeAge < 0;
      const isClusteredFirstTrade =
        hasRawFirstTrade && suspiciousClusterDates.has(rawFirstTradeDate);
      const isSessionCountMismatch =
        signedFirstTradeAge !== null &&
        signedFirstTradeAge >= 0 &&
        sessionsCount > signedFirstTradeAge + 5;
      const isBhavBeforeFirstTrade = Boolean(
        hasRawFirstTrade && bhavListingDate && bhavListingDate < rawFirstTradeDate
      );
      const hasKnownFirstTrade =
        hasRawFirstTrade &&
        !isFutureFirstTrade &&
        !isClusteredFirstTrade &&
        !isSessionCountMismatch &&
        !isBhavBeforeFirstTrade;
      const listingDate = hasKnownFirstTrade ? rawFirstTradeDate : bhavListingDate;

      const xbrlListForIpo = this.xbrlBySymbol.get(sym) ?? [];
      let hasOldXbrlHistory = false;
      for (const xf of xbrlListForIpo) {
        const pd = this.isValidIsoDate(xf.financialPeriodEnd)
          ? xf.financialPeriodEnd
          : this.isValidIsoDate(xf.publicationDate)
            ? xf.publicationDate
            : '';
        if (pd) {
          const pdAge = this.diffDaysBetween(refIsoForIpo, pd);
          if (pdAge !== null && pdAge > 450) {
            hasOldXbrlHistory = true;
            break;
          }
        }
      }
      const isSeasonedCompany = hasOldXbrlHistory || this.multiYearCsvSymbols.has(sym);

      if (
        hasRawFirstTrade &&
        !isSeasonedCompany &&
        (isFutureFirstTrade || isClusteredFirstTrade || isSessionCountMismatch || isBhavBeforeFirstTrade)
      ) {
        this.ipoExcludedLeakSymbols.add(sym);
      } else {
        this.ipoExcludedLeakSymbols.delete(sym);
      }

      const knownFirstTradeAge = hasKnownFirstTrade ? signedFirstTradeAge : null;
      const listingDateVerified = Boolean(
        hasKnownFirstTrade &&
          !isSeasonedCompany &&
          knownFirstTradeAge !== null &&
          knownFirstTradeAge >= 0 &&
          knownFirstTradeAge <= 365
      );
      const isRecentBhavIpo = Boolean(
        !sym.endsWith('-RE') &&
          !hasRawFirstTrade &&
          !isSeasonedCompany &&
          ipoCutoffDate &&
          bhavListingDate >= ipoCutoffDate &&
          sessionsCount <= 15
      );
      const ipoAgeDays =
        hasKnownFirstTrade && knownFirstTradeAge !== null && knownFirstTradeAge >= 0
          ? knownFirstTradeAge
          : isRecentBhavIpo
            ? this.diffDaysBetween(refIsoForIpo, bhavListingDate)
            : null;
      const isIpo = Boolean(
        !sym.endsWith('-RE') &&
          !isSeasonedCompany &&
          (listingDateVerified || isRecentBhavIpo)
      );

      // Preserve chronological trading dates while enforcing latest's series integrity (non-matching series days act as null gaps rather than collapsing timeline).
      // For IPO rows, exclude circuit-locked (high === low) bars from delivery metrics.
      const seriesTimeline = buildSeriesDeliveryTimeline(
        history,
        latest.series,
        this.getExpectedMarketSessionDates(),
        isIpo ? { excludeCircuitLocked: true } : undefined
      );
      const latestValidatedDelivPer =
        seriesTimeline.find((session) => session.date === latest.date)?.delivPer ?? null;
      const isIpoAtDate = (dIso: string): boolean => {
        if (sym.endsWith('-RE') || isSeasonedCompany) return false;
        if (hasKnownFirstTrade) {
          const ageAtDate = this.diffDaysSignedBetween(dIso, rawFirstTradeDate);
          return ageAtDate !== null && ageAtDate >= 0 && ageAtDate <= 365;
        }
        return isRecentBhavIpo;
      };

      const hasSeriesIssue = isUnknownOrConflictingSeries(latest.series);
      const isT2tSeries = isTradeToTradeSeries(latest.series);

      const recentHistoryComplete = this.bhavcopyAudit?.recentHistoryComplete ?? false;
      const turnoverSessionEvidence = this.getTurnoverSessionEvidence();

      const delivSlice = this.computeDeliveryAtSlice(
        seriesTimeline,
        this.latestSessionDate,
        isIpo
      );
      const rolling5dGt60Count = hasSeriesIssue ? 0 : delivSlice.rolling5dGt60Count;
      const dailyGt60Count = hasSeriesIssue ? 0 : delivSlice.dailyGt60Count;
      const valid30dCount = hasSeriesIssue ? 0 : delivSlice.valid30dCount;
      // Preserve the archive-wide fail-closed gate: a stock's partial 5–30-session
      // observations are valid only when the underlying recent NSE Bhavcopy archive
      // itself is complete. This is separate from the per-symbol 5-session minimum.
      const deliveryCategory: DeliveryCategory =
        hasSeriesIssue || !recentHistoryComplete
          ? 'WAIT_FOR_DATA'
          : delivSlice.deliveryCategory;

      const dynamicStreak = this.computeDynamicStreak(
        seriesTimeline,
        isIpoAtDate,
        this.latestSessionDate
      );

      const avgDeliv5D = hasSeriesIssue
        ? null
        : computeAverageDelivery5D(
            seriesTimeline,
            isIpo,
            this.latestSessionDate
          );

      // 20-Session RVOL aligned to actual NSE trading sessions (requires >=21 sessions: 20 prior + 1 current)
      const rvolHistory = selectMarketVolumeRowsForSeries(history, latest.series);
      const calculatedRvol = calculateMarketAlignedLatestRvol(
        rvolHistory,
        this.getExpectedMarketSessionDates(),
        this.latestSessionDate,
        20,
        turnoverSessionEvidence.unavailableSessionDates
      );
      // The numeric field is the tier classifier's source of truth. Never retain a
      // computable-looking RVOL while the row is explicitly marked WAIT_FOR_DATA.
      const rvol: number | null =
        hasSeriesIssue || !recentHistoryComplete ? null : calculatedRvol;
      const rvolBand: RvolBand = resolveRvolBandFromEvidence(rvol);

      // 20-Session Delivery Quantity Ratio aligned to prior 20 NSE trading sessions (includes valid 0s, preserves nulls)
      const delivQtyEval = evaluateDeliveryQuantityRatio(
        history,
        turnoverSessionEvidence.marketSessionDates,
        this.latestSessionDate,
        isIpo,
        20,
        listingDate,
        turnoverSessionEvidence.unavailableSessionDates
      );
      const delivQtyRatio = hasSeriesIssue ? null : delivQtyEval.ratio;

      const delivValueCr =
        !hasSeriesIssue && latest.delivQty !== null && latest.close !== null
          ? (latest.delivQty * latest.close) / 1e7
          : null;

      // 20-Session Liquidity Check aligned to actual NSE trading sessions (adaptive >=2 sessions ONLY for verified <365d IPOs)
      const turnoverHistory = selectMarketTurnoverRowsForSeries(history, latest.series);
      const avgTurnover20DCr = calculateMarketAlignedAvgTurnover20DCr(
        turnoverHistory,
        turnoverSessionEvidence.marketSessionDates,
        this.latestSessionDate,
        isIpo,
        20,
        listingDate,
        turnoverSessionEvidence.unavailableSessionDates,
        listingDateVerified
      );
      let liquidityTier: LiquidityTier = 'WAIT_FOR_DATA';
      let liquidityPass = false;
      if (avgTurnover20DCr !== null && recentHistoryComplete && !hasSeriesIssue) {
        if (avgTurnover20DCr >= 10) {
          liquidityTier = 'STRONG';
          liquidityPass = true;
        } else if (avgTurnover20DCr >= 7.5) {
          liquidityTier = 'MODERATE';
          liquidityPass = true;
        } else if (avgTurnover20DCr >= 5) {
          liquidityTier = 'LOW';
          liquidityPass = true;
        } else {
          liquidityTier = 'BELOW_MIN';
          liquidityPass = false;
        }
      }

      // Technical Swing Indicators isolated from zero-volume/no-trade carry-over sessions
      const latestTraded = isTradedPriceBar(latest);
      const tradedHistory = this.getTechnicalTradedHistory(history, latest.date, latest.series);
      const closes = tradedHistory.map((d) => d.close as number);
      const refTradedClose = latestTraded && latest.close !== null ? latest.close : null;

      let sma20: number | null = null;
      let aboveSma20: boolean | null = null;
      if (closes.length >= 20) {
        sma20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
        aboveSma20 = refTradedClose !== null ? refTradedClose > sma20 : null;
      }

      const ema21FullSeries = this.computeEmaSeries(closes, 21);
      const ema21 = ema21FullSeries[ema21FullSeries.length - 1] ?? null;
      const aboveEma21 = closes.length >= 21 && ema21 !== null && refTradedClose !== null
        ? refTradedClose > ema21
        : null;
      const ema44Series = closes.length >= 44 ? this.computeEmaSeries(closes, 44) : [];
      const ema44 = ema44Series.length > 0 ? (ema44Series[ema44Series.length - 1] ?? null) : null;
      const aboveEma44 = ema44 !== null && refTradedClose !== null ? refTradedClose > ema44 : null;
      const ema200Series = closes.length >= 200 ? this.computeEmaSeries(closes, 200) : [];
      const bhavEma200 =
        ema200Series.length > 0 ? (ema200Series[ema200Series.length - 1] ?? null) : null;
      const ema200 = bhavEma200 !== null ? Number(bhavEma200.toFixed(2)) : null;
      const ema200Source = bhavEma200 !== null ? 'NSE_BHAVCOPY' : 'UNAVAILABLE';
      const ema200AsOfDate = bhavEma200 !== null ? this.latestSessionDate : null;
      const aboveEma200 = ema200 !== null && refTradedClose !== null ? refTradedClose > ema200 : null;
      const ema21Strict =
        ema21FullSeries.length > 0 ? (ema21FullSeries[ema21FullSeries.length - 1] ?? null) : null;
      const ema21AboveEma44 =
        ema21Strict !== null && ema44 !== null ? ema21Strict > ema44 : null;
      let ema21Cross44DaysAgo: number | null = null;
      if (ema21AboveEma44 === true && ema21FullSeries.length === closes.length && ema44Series.length === closes.length) {
        const lastI = closes.length - 1;
        for (let offset = 0; offset < 5; offset++) {
          const idx = lastI - offset;
          if (idx < 1) break;
          const p21 = ema21FullSeries[idx - 1];
          const p44 = ema44Series[idx - 1];
          const c21 = ema21FullSeries[idx];
          const c44 = ema44Series[idx];
          if (p21 !== null && p44 !== null && c21 !== null && c44 !== null && p21 <= p44 && c21 > c44) {
            ema21Cross44DaysAgo = offset;
            break;
          }
        }
      }
      const ema21Cross44Bullish = ema21AboveEma44 === true && ema21Cross44DaysAgo !== null;

      const priceEmaEval = calculatePriceEmaSignals(tradedHistory, {
        ema21Series: ema21FullSeries,
        ema44Series,
      });
      const priceCrossEma21 = priceEmaEval.priceCrossEma21;
      const ema21RetestBounce = priceEmaEval.ema21RetestBounce;
      const priceCrossEma44 = priceEmaEval.priceCrossEma44;
      const ema44RetestBounce = priceEmaEval.ema44RetestBounce;
      const priceEmaTags = priceEmaEval.tags;
      const ema21BreakoutDaysAgo = priceEmaEval.ema21BreakoutDaysAgo;
      const ema44BreakoutDaysAgo = priceEmaEval.ema44BreakoutDaysAgo;

      const rsi14 = closes.length >= 15 ? this.computeRsi14(closes, 14) : null;
      const atr14 = tradedHistory.length >= 15 ? this.computeAtr14(tradedHistory, 14) : null;
      const atrPct =
        atr14 !== null && refTradedClose !== null && refTradedClose > 0
          ? (atr14 / refTradedClose) * 100
          : null;
      const suggestedStopLoss =
        atr14 !== null && refTradedClose !== null
          ? Math.max(0.05, Number((refTradedClose - 1.5 * atr14).toFixed(2)))
          : null;
      const suggestedStopPct =
        suggestedStopLoss !== null && refTradedClose !== null && refTradedClose > 0
          ? ((refTradedClose - suggestedStopLoss) / refTradedClose) * 100
          : null;

      const recent35Bars = tradedHistory.slice(-35);
      const hasValid35BarWindow =
        recent35Bars.length === 35 && recent35Bars.every(isValidOhlcRange);
      const max35High = hasValid35BarWindow
        ? Math.max(...recent35Bars.map((bar) => bar.high!))
        : null;
      const distFrom35dHighPct =
        max35High && max35High > 0 && refTradedClose !== null
          ? ((refTradedClose - max35High) / max35High) * 100
          : null;

      const upDownVolRatio10d = calculateUpDownVolumeRatio10D(tradedHistory);

      let clv: number | null = null;
      if (
        latestTraded &&
        isValidOhlcRange(latest) &&
        latest.high! > latest.low!
      ) {
        clv = (latest.close! - latest.low!) / (latest.high! - latest.low!);
      }

      const changePct =
        latestTraded && latest.prevClose && latest.prevClose > 0
          ? ((latest.close - latest.prevClose) / latest.prevClose) * 100
          : null;

      const quarantine = detectUnadjustedDiscontinuityQuarantine(
        history,
        this.latestSessionDate || toIstDateIso()
      );

      const swingTier: SwingTier =
        hasSeriesIssue || !recentHistoryComplete || quarantine !== null
          ? 'NONE'
          : classifySwingTier({
              avgTurnover20DCr,
              liquidityPass,
              deliveryCategory,
              series: latest.series,
              isT2tSeries,
              maxConsecutiveRolling5dGt60: delivSlice.maxConsecutiveRolling5dGt60,
              dailyGt60Count: delivSlice.dailyGt60Count,
              valid30dCount: delivSlice.valid30dCount,
              isIpo,
              rolling5dGt60Count: delivSlice.rolling5dGt60Count,
              aboveEma44,
              delivQtyRatio,
              rvol,
              rvolBand,
              changePct,
              rsi14,
            });

      const fund = this.fundamentalsBySymbol.get(sym);
      const symSignals = this.signalsBySymbol.get(sym);
      const latestSignal = symSignals?.[0] ?? null;
      const hasEpsDrop =
        fund?.epsPrev !== null &&
        fund?.epsPrev !== undefined &&
        fund?.epsCurr !== null &&
        fund?.epsCurr !== undefined &&
        fund.epsPrev > fund.epsCurr &&
        fund.trailingPE !== null &&
        fund.trailingPE > 0;

      const uTurnEval = evaluateUTurnConfirmation(history, {
        symbol: sym,
        correctionMode: hasEpsDrop ? 'EPS_VALUATION' : 'PCT',
        epsPrev: fund?.epsPrev ?? null,
        epsCurr: fund?.epsCurr ?? null,
        epsPrevPeriod: fund?.epsPrevPeriod ?? '',
        epsCurrPeriod: fund?.epsCurrPeriod ?? '',
        avgPeRatio: fund?.trailingPE ?? null,
        correctionPct: 10,
        marketSessionDates: this.getExpectedMarketSessionDates(),
        series: latest.series,
        isT2tSeries,
        liquidityPass,
      });

      const hasEpsJump = hasAutomaticTurnaroundTopEligibility({
        epsQPrev: fund?.epsPrev ?? null,
        epsQCurr: fund?.epsCurr ?? null,
        epsTtmCurr: fund?.epsTtmCurr ?? null,
        liveTrailingPE: fund?.trailingPE ?? null,
      });

      const topTurnEval = hasEpsJump
        ? evaluateTurnaroundTopConfirmation(history, {
            symbol: sym,
            epsQPrev: fund?.epsPrev ?? null,
            epsQCurr: fund?.epsCurr ?? null,
            epsPrevPeriod: fund?.epsPrevPeriod ?? '',
            epsCurrPeriod: fund?.epsCurrPeriod ?? '',
            epsTtmPrev: fund?.epsTtmPrev ?? null,
            epsTtmCurr: fund?.epsTtmCurr ?? null,
            liveTrailingPE: fund?.trailingPE ?? null,
            marketSessionDates: this.getExpectedMarketSessionDates(),
            series: latest.series,
            isT2tSeries,
            liquidityPass,
          })
        : null;

      const refDateIso = this.latestSessionDate || toIstDateIso();
      const freshnessInfo = this.computeSymbolFreshness(sym, fund, refDateIso);
      const hasVerifiedFund = Boolean(
        fund &&
          this.hasVerifiedFundamentalSource(fund) &&
          fund.coverage !== 'MISSING'
      );
      const rowLastUpdatedUtc = hasVerifiedFund && fund
        ? fund.lastUpdatedUtc || (this.isValidIsoDate(fund.asOfDate) ? `${fund.asOfDate}T00:00:00Z` : '')
        : '';

      if (fund) {
        fund.fundamentalFreshness = freshnessInfo.fundamentalFreshness;
        fund.fundamentalAgeDays = freshnessInfo.fundamentalAgeDays;
        fund.fundamentalRemark = freshnessInfo.fundamentalRemark;
        fund.fundamentalSources = freshnessInfo.fundamentalSources;
        fund.latestFilingDate = freshnessInfo.latestFilingDate;
        if (rowLastUpdatedUtc && !fund.lastUpdatedUtc) {
          fund.lastUpdatedUtc = rowLastUpdatedUtc;
        }
      }

      const fundamentalVerified = Boolean(
        fund &&
          this.hasVerifiedFundamentalSource(fund) &&
          fund.blockedCount === 0 &&
          (fund.coverage === 'COMPLETE' || fund.coverage === 'PARTIAL_DATA') &&
          (freshnessInfo.fundamentalFreshness === 'LATEST' ||
            freshnessInfo.fundamentalFreshness === 'OLD_3M') &&
          fund.epsPrev !== null &&
          fund.epsCurr !== null &&
          fund.trailingPE !== null &&
          fund.trailingPE > 0 &&
          freshnessInfo.fundamentalSources.some((s) => isOfficialIndianSourceLabel(s))
      );

      const capInfo = classifyMarketCap(fund?.marketCapInr ?? null);
      const seriesContext = describeSeriesDeliveryContext(latest.series);

      const accumulationStage = evaluateAccumulationBreakoutStage({
        symbol: sym,
        series: latest.series,
        isT2tSeries: seriesContext.isT2tSeries,
        closePrice: latest.close,
        prevClose: latest.prevClose,
        changePct,
        delivPer: latestValidatedDelivPer,
        avgDeliv5D,
        delivQtyRatio,
        deliveryCategory,
        valid30dCount: delivSlice.valid30dCount,
        dailyGt60Count: delivSlice.dailyGt60Count,
        maxConsecutiveRolling5dGt60: delivSlice.maxConsecutiveRolling5dGt60,
        rvol,
        rvolBand,
        avgTurnover20DCr,
        liquidityPass,
        ema21,
        aboveEma21,
        ema44,
        aboveEma44,
        ema21AboveEma44,
        rsi14,
        distFromHighPct: distFrom35dHighPct,
        stopDistancePct: suggestedStopPct,
        recentHistoryComplete: this.isRecentHistoryComplete(),
        gain3dPct:
          closes.length >= 4 && typeof closes[closes.length - 4] === 'number' && (closes[closes.length - 4] as number) > 0
            ? ((latest.close - (closes[closes.length - 4] as number)) / (closes[closes.length - 4] as number)) * 100
            : null,
      });

      const niftyRs = computeNiftyRelativeStrengthForHistory({
        stockHistory: history,
        marketSessionDates: this.getExpectedMarketSessionDates(),
        targetDate: latest.date,
        niftyReturn1mPct: this.getNiftyReturn1mPctForDate(latest.date),
      });

      const marketSectorAlignment =
        latestSignal?.marketSectorAlignment ??
        computeMarketSectorAlignment({
          marketRegimeStatus: latestSignal?.marketRegimeStatus ?? 'WAIT_FOR_DATA',
          sectorStrengthStatus: latestSignal?.sectorStrengthStatus ?? 'WAIT_FOR_DATA',
          niftyRsStatus: niftyRs.statusLabel,
          relativeStrengthNifty: niftyRs.available ? niftyRs.relativeStrength : null,
        });

      const row: ScreenerRow = {
        symbol: sym,
        series: latest.series,
        latestDate: latest.date,
        closePrice: latest.close,
        prevClose: latest.prevClose,
        changePct,
        volume: latest.volume,
        turnoverCr: latest.turnoverLacs !== null ? latest.turnoverLacs / 100 : null,
        avgTurnover20DCr,
        delivQty: latest.delivQty,
        delivPer: latestValidatedDelivPer,
        avgDeliv5D,
        delivQtyRatio,
        delivQtyRatioStatus: delivQtyEval.status,
        delivValueCr,
        deliveryCategory,
        deliveryStatus: hasSeriesIssue
          ? dynamicStreak.deliveryStatus ||
            (latest.series === CONFLICT_SERIES_TOKEN
              ? 'SERIES_CONFLICT_WAIT'
              : 'UNKNOWN_SERIES_WAIT')
          : !this.isRecentHistoryComplete()
            ? (this.bhavcopyAudit?.dataContinuityStatus || 'INCOMPLETE_RECENT_HISTORY')
            : dynamicStreak.deliveryStatus || deliveryCategory,
        rolling5dGt60Count,
        maxConsecutiveRolling5dGt60: hasSeriesIssue ? 0 : delivSlice.maxConsecutiveRolling5dGt60,
        dailyGt60Count,
        valid30dSessions: valid30dCount,
        deliveryMean5: deliveryCategory === 'WAIT_FOR_DATA' ? null : delivSlice.deliveryMean5 ?? null,
        aStreak21: deliveryCategory === 'WAIT_FOR_DATA' ? null : delivSlice.aStreak21 ?? null,
        bStreak21: deliveryCategory === 'WAIT_FOR_DATA' ? null : delivSlice.bStreak21 ?? null,
        consecutiveStreak: dynamicStreak.consecutiveStreak,
        totalQualifyingSessions: dynamicStreak.totalQualifyingSessions,
        firstStreakDate: dynamicStreak.firstStreakDate,
        rvol,
        rvolBand,
        liquidityTier,
        liquidityPass,
        fundamentalCoverage: fund?.coverage ?? 'MISSING',
        fundamentalPassCount: fund?.passCount ?? 0,
        fundamentalFailCount: fund?.failCount ?? 0,
        fundamentalFreshness: freshnessInfo.fundamentalFreshness,
        fundamentalAgeDays: freshnessInfo.fundamentalAgeDays,
        fundamentalRemark: freshnessInfo.fundamentalRemark,
        fundamentalSources: freshnessInfo.fundamentalSources,
        fundamentalVerified,
        bseFilingVerified: Boolean(fund?.bseFilingVerified),
        bseQuoteMapped: Boolean(
          fund?.bseQuoteMapped || fund?.bseFilingVerified || this.bseScripSymbols.has(sym)
        ),
        reportingBasis: fund?.reportingBasis || 'UNKNOWN',
        latestFilingDate: freshnessInfo.latestFilingDate,
        lastUpdatedUtc: rowLastUpdatedUtc,
        providerSector: fund?.providerSector || (isIpo ? 'IPO / Recent Listings' : ''),
        isIpo,
        listingDate,
        ipoAgeDays,
        ipoListingVerified: listingDateVerified,
        companyName: fund?.companyName || '',
        nextEarningsDate: this.pickFutureDate(fund?.nextEarningsDate, refDateIso),
        marketCapInr: fund?.marketCapInr ?? null,
        marketCapCr: capInfo.marketCapCr,
        marketCapCategory: capInfo.marketCapCategory,
        sessionsCount,
        sma20,
        ema21,
        ema44,
        ema200,
        ema200Source,
        ema200AsOfDate,
        aboveSma20,
        aboveEma21,
        aboveEma44,
        aboveEma200,
        ema21AboveEma44,
        ema21Cross44Bullish,
        ema21Cross44DaysAgo,
        priceCrossEma21,
        ema21RetestBounce,
        priceCrossEma44,
        ema44RetestBounce,
        priceEmaTags,
        ema21BreakoutDaysAgo,
        ema44BreakoutDaysAgo,
        rsi14,
        atr14,
        atrPct,
        suggestedStopLoss,
        suggestedStopPct,
        distFrom35dHighPct,
        upDownVolRatio10d,
        swingTier,
        clv,
        xbrlFilingCount: this.xbrlBySymbol.get(sym)?.length ?? 0,
        latestSignalSetup: latestSignal?.setupType ?? null,
        latestV8Score: latestSignal?.v8Score ?? null,
        uTurnPeakPrice: uTurnEval?.peakPrice ?? null,
        uTurnTarget: uTurnEval?.uTurnTarget ?? null,
        uTurnDistPct: uTurnEval?.distFromTargetPct ?? null,
        uTurnStatus: uTurnEval?.status ?? null,
        uTurnSubsequentCount: uTurnEval?.subsequentSessionsCount ?? 0,
        uTurnBasis: uTurnEval
          ? uTurnEval.correctionMode === 'EPS_VALUATION'
            ? 'EPS_PE'
            : 'PCT_10'
          : null,
        uTurnStopLoss: uTurnEval?.stopLoss ?? null,
        topTurnTarget: topTurnEval?.topTargetPrice ?? null,
        topTurnDistPct: topTurnEval?.distFromTopPct ?? null,
        topTurnStatus: topTurnEval?.status ?? null,
        isT2tSeries: seriesContext.isT2tSeries,
        settlementSeriesType: seriesContext.settlementSeriesType,
        t2tDeliveryNote: seriesContext.t2tDeliveryNote,
        accumulationStage,
        relativeStrengthNifty: niftyRs.available ? niftyRs.relativeStrength : null,
        niftyRsStatus: niftyRs.statusLabel,
        marketSectorAlignment,
        qualityTier: accumulationStage.qualityTier,
        isOverextended: accumulationStage.isOverextended,
        baseContraction: computeVolumeDryUpAndTightRange(tradedHistory),
        catalystWinRate: computeHistoricalCatalystWinRate(
          this.catalystEventsBySymbol.get(sym),
          tradedHistory
        ),
        quarantine,
      };

      return row;
    }
  }

  public getXbrlBySymbolMap(): Map<string, XbrlFiling[]> {
    this.ensureLoaded();
    return this.xbrlBySymbol;
  }

  public getXbrlFilingsForSymbol(symbol: string): XbrlFiling[] {
    this.ensureLoaded();
    return this.xbrlBySymbol.get(symbol.trim().toUpperCase()) ?? [];
  }

  private getEffectiveScreenerTier(r: ScreenerRow): SwingTier {
    // Pass the complete row so quarantine/provenance fields survive tier recomputation.
    return resolveEffectiveSwingTier(r);
  }

  private isTieredSwingStock(r: ScreenerRow): boolean {
    const tier = this.getEffectiveScreenerTier(r);
    return tier === 'TIER_1_READY' || tier === 'TIER_2_ACCUMULATION' || tier === 'TIER_3_RVOL_WATCH';
  }

  private isFundamentalCollectionEligibleRow(r: ScreenerRow): boolean {
    return this.isTieredSwingStock(r) || r.liquidityPass;
  }

  public isSymbolEligibleForFundamentalAudit(symbol: string): boolean {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    if (!sym) return false;
    const row = this.screenerBySymbol.get(sym);
    return Boolean(row && this.isFundamentalCollectionEligibleRow(row));
  }

  public isValidCollectableSymbol(symbol: string): boolean {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    if (!sym) return false;
    return (
      this.screenerBySymbol.has(sym) ||
      this.nseSecurityMasterBySymbol.has(sym) ||
      this.bseScripSymbols.has(sym)
    );
  }

  public getEligibleAuditSymbolSet(): Set<string> {
    this.ensureLoaded();
    const eligible = new Set<string>();
    for (const row of this.screenerRows) {
      if (this.isFundamentalCollectionEligibleRow(row)) {
        eligible.add(row.symbol);
      }
    }
    return eligible;
  }

  public getAuditCollectionTargets(
    scope: 'MISSING_OR_OLD' | 'NOT_AVAILABLE' | 'LIQUID' | 'ALL',
    limit?: number
  ): string[] {
    this.ensureLoaded();
    const tierOrder: Record<SwingTier, number> = {
      TIER_1_READY: 0,
      TIER_2_ACCUMULATION: 1,
      TIER_3_RVOL_WATCH: 2,
      NONE: 3,
    };

    // Prioritize Tier 1-3 swing stocks first AND include liquid Swing Radar candidates (liquidityPass).
    let candidates = this.screenerRows.filter((r) => this.isFundamentalCollectionEligibleRow(r));
    const hasMissingQuarterlyHistory = (sym: string): boolean => {
      const qHist = this.fundamentalsBySymbol.get(sym)?.quarterlyHistory;
      return !Array.isArray(qHist) || qHist.length === 0;
    };

    if (scope === 'NOT_AVAILABLE') {
      candidates = candidates.filter(
        (r) =>
          r.fundamentalFreshness === 'NOT_AVAILABLE' ||
          r.fundamentalCoverage === 'MISSING'
      );
    } else if (scope === 'LIQUID') {
      candidates = candidates.filter(
        (r) =>
          r.liquidityPass &&
          (r.fundamentalFreshness !== 'LATEST' ||
            r.fundamentalCoverage !== 'COMPLETE' ||
            hasMissingQuarterlyHistory(r.symbol))
      );
    } else if (scope === 'MISSING_OR_OLD') {
      candidates = candidates.filter(
        (r) =>
          r.fundamentalFreshness !== 'LATEST' ||
          r.fundamentalCoverage !== 'COMPLETE' ||
          hasMissingQuarterlyHistory(r.symbol)
      );
    }

    const sorted = [...candidates].sort((a, b) => {
      const aTier = this.getEffectiveScreenerTier(a);
      const bTier = this.getEffectiveScreenerTier(b);
      const aTiered = aTier !== 'NONE';
      const bTiered = bTier !== 'NONE';
      // Tier 1-3 stocks strictly first, then non-tiered liquid Swing Radar candidates
      if (aTiered !== bTiered) return aTiered ? -1 : 1;
      if (a.liquidityPass !== b.liquidityPass) return a.liquidityPass ? -1 : 1;
      const tDiff = tierOrder[aTier] - tierOrder[bTier];
      if (tDiff !== 0) return tDiff;
      const xDiff = (b.xbrlFilingCount > 0 ? 1 : 0) - (a.xbrlFilingCount > 0 ? 1 : 0);
      if (xDiff !== 0) return xDiff;
      return (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
    });

    const syms = sorted.map((r) => r.symbol);
    return limit && limit > 0 ? syms.slice(0, limit) : syms;
  }

  public getMissingFundamentalCandidates(limit = 25): string[] {
    return this.getAuditCollectionTargets('LIQUID', limit);
  }

  private computeMarketSentiment(unionCount: number): MarketSentiment {
    const rows = this.screenerRows;
    const total = rows.length || 1;

    const breadthMetrics = calculateMarketBreadth(rows);
    let delivSum = 0;
    let delivCount = 0;
    let deliveryExpandingUp = 0;
    let deliveryExpandingDown = 0;
    let highRvolUp = 0;
    let highRvolDown = 0;

    for (const r of rows) {
      const chg = r.changePct ?? 0;
      if (r.delivPer !== null) {
        delivSum += r.delivPer;
        delivCount++;
      }

      if (r.liquidityPass) {
        if (r.delivQtyRatio !== null && r.delivQtyRatio >= 1.2) {
          if (chg > 0) deliveryExpandingUp++;
          else if (chg < 0) deliveryExpandingDown++;
        }
        if (isHighRvolEvidence(r)) {
          if (chg > 0) highRvolUp++;
          else if (chg < 0) highRvolDown++;
        }
      }
    }

    const {
      advancers,
      decliners,
      unchanged,
      breadthPct,
      aboveEma21Count,
      ema21EligibleCount,
      aboveEma21Pct,
      aboveEma44Count,
      ema44EligibleCount,
      aboveEma44Pct,
      aboveEma200Count,
      ema200SampleCount,
      aboveEma200Pct,
      aboveEma21And44Count,
      ema21And44EligibleCount,
      aboveEma21And44Pct,
      emaCrossBullishCount,
    } = breadthMetrics;

    const avgDeliveryPct = delivCount > 0 ? delivSum / delivCount : 0;

    const delivExpTotal = deliveryExpandingUp + deliveryExpandingDown;
    const deliveryAccumPct =
      delivExpTotal > 0 ? (deliveryExpandingUp / delivExpTotal) * 100 : 50;

    const rvolTotal = highRvolUp + highRvolDown;
    const highRvolUpPct = rvolTotal > 0 ? (highRvolUp / rvolTotal) * 100 : 50;
    const unionPct = (unionCount / total) * 100;

    // Weighted composite score (0-100): Delivery Accumulation (35%), High-RVOL Flow (25%), Breadth (20%), EMA21 Trend (20%)
    const rawScore =
      deliveryAccumPct * 0.35 +
      highRvolUpPct * 0.25 +
      breadthPct * 0.2 +
      aboveEma21Pct * 0.2;
    const score = Math.max(0, Math.min(100, Math.round(rawScore)));

    const status: MarketSentiment['status'] =
      score >= 58 ? 'BULLISH' : score <= 42 ? 'BEARISH' : 'NEUTRAL';

    const summary =
      status === 'BULLISH'
        ? `Delivery quantity expansion on up days dominates (${deliveryExpandingUp} up vs ${deliveryExpandingDown} down on >=1.2x DelivQty; Market breadth ${breadthPct.toFixed(1)}%) with ${aboveEma21Pct.toFixed(1)}% (${aboveEma21Count}/${ema21EligibleCount}) eligible stocks above EMA21 (${emaCrossBullishCount} fresh EMA 21/44 crosses).`
        : status === 'BEARISH'
          ? `Down-day delivery quantity expansion exceeds up-day expansion (${deliveryExpandingDown} down vs ${deliveryExpandingUp} up on >=1.2x DelivQty; Market breadth ${breadthPct.toFixed(1)}%; ${aboveEma21Pct.toFixed(1)}% above EMA21 across ${ema21EligibleCount} eligible); keep strict stop & selective Tier 1 discipline.`
          : `Mixed delivery and high-RVOL price/volume activity (${deliveryExpandingUp} up vs ${deliveryExpandingDown} down on >=1.2x DelivQty; Market breadth ${breadthPct.toFixed(1)}%; ${aboveEma21Pct.toFixed(1)}% > EMA21) — stay selective on Tier 1 setups.`;

    return {
      status,
      score,
      asOfDate: this.latestSessionDate,
      advancers,
      decliners,
      unchanged,
      breadthPct,
      avgDeliveryPct: Number(avgDeliveryPct.toFixed(1)),
      deliveryExpandingUp,
      deliveryExpandingDown,
      deliveryAccumPct: Number(deliveryAccumPct.toFixed(1)),
      highRvolUp,
      highRvolDown,
      aboveEma21Pct,
      aboveEma21Count,
      ema21EligibleCount,
      aboveEma44Pct,
      aboveEma44Count,
      ema44EligibleCount,
      aboveEma200Pct,
      aboveEma200Count,
      ema200SampleCount,
      aboveEma21And44Pct,
      aboveEma21And44Count,
      ema21And44EligibleCount,
      emaCrossBullishCount,
      unionPct: Number(unionPct.toFixed(1)),
      summary,
    };
  }

  private buildSectorSentimentItem(
    sector: string,
    rawList: ScreenerRow[],
    bulkDealsBySymbol?: Map<string, BulkBlockDealItem[]>
  ): SectorSentimentItem {
    const list = deduplicateBreadthRows(rawList);
    const secBreadth = calculateSectorBreadth(list);
    let chgSum = 0;
    let chgCount = 0;
    let ret5dSum = 0;
    let ret5dCount = 0;
    let prior5dSum = 0;
    let prior5dCount = 0;
    let delivSum = 0;
    let delivCount = 0;
    let rvolSum = 0;
    let rvolCount = 0;
    let delivExpandingUp = 0;
    let delivExpandingDown = 0;
    let liquidCount = 0;
    let tier1Count = 0;
    let tier2Count = 0;
    let bulkNetCr30DSum = 0;
    let bulkDealsCount30D = 0;
    let fiiDiiRisingStocksCount = 0;

    interface StockFlowCandidate {
      row: ScreenerRow;
      ret5dPct: number | null;
      bulkNetCr30D: number | null;
      fiiDiiRising: boolean;
      inflowScore: number;
      outflowScore: number;
    }
    const flowCandidates: StockFlowCandidate[] = [];

    interface SectorSessionAgg {
      sum: number;
      count: number;
      delivQtySum: number;
      totalVolSum: number;
      delivValCrSum: number;
    }
    const sectorDelivByDate = new Map<string, SectorSessionAgg>();

    const parseQuarterKey = (period: string): number => {
      const m = /^([A-Za-z]{3,4})[\s\-/']+(\d{2,4})$/.exec(period.trim());
      if (!m) return 0;
      const monMap: Record<string, number> = {
        jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
        jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
      };
      const mon = monMap[m[1].toLowerCase()];
      const yrRaw = Number(m[2]);
      const yr = yrRaw < 100 ? 2000 + yrRaw : yrRaw;
      return mon !== undefined && Number.isFinite(yr) ? yr * 12 + mon : 0;
    };

    const unavailableSessionDates = this.getTurnoverSessionEvidence().unavailableSessionDates;
    const unavailableSectorDates = new Set(unavailableSessionDates);
    const sectorMarketDates = new Set(this.getExpectedMarketSessionDates());

    for (const r of list) {
      if (r.liquidityPass) liquidCount++;
      if (r.swingTier === 'TIER_1_READY') tier1Count++;
      else if (r.swingTier === 'TIER_2_ACCUMULATION') tier2Count++;

      const chg = r.changePct ?? 0;
      if (r.changePct !== null) {
        chgSum += chg;
        chgCount++;
      }

      // 5-session return & prior-5D return using clean traded history (excludes CONFLICT / zero-volume bars)
      const hist = this.historyBySymbol.get(r.symbol);
      const tradedHist =
        hist && hist.length > 0
          ? this.getTechnicalTradedHistory(hist, r.latestDate, r.series, unavailableSessionDates)
          : [];
      let stockRet5d: number | null = null;
      if (tradedHist.length >= 6) {
        const base5 = tradedHist[tradedHist.length - 6]?.close;
        if (base5 && base5 > 0) {
          stockRet5d = ((r.closePrice - base5) / base5) * 100;
          ret5dSum += stockRet5d;
          ret5dCount++;
        }
        if (tradedHist.length >= 11) {
          const base10 = tradedHist[tradedHist.length - 11]?.close;
          if (base10 && base10 > 0 && base5 && base5 > 0) {
            prior5dSum += ((base5 - base10) / base10) * 100;
            prior5dCount++;
          }
        }
      }

      // Per-stock 30D bulk/block deal net flow & QoQ FII/DII increase check
      let stockBulkNet: number | null = null;
      if (bulkDealsBySymbol) {
        const bulkSummary = getBulkBlock30DSummaryForSymbol(
          r.symbol,
          undefined,
          this.latestSessionDate,
          bulkDealsBySymbol
        );
        if (bulkSummary.totalDeals > 0) {
          stockBulkNet = bulkSummary.netValueCr;
          bulkNetCr30DSum += bulkSummary.netValueCr;
          bulkDealsCount30D += bulkSummary.totalDeals;
        }
      }

      let fiiDiiRising = false;
      const fund = this.fundamentalsBySymbol.get(r.symbol.toUpperCase());
      if (fund?.shareholdingQuarters && fund.shareholdingQuarters.length >= 2) {
        const sortedQ = [...fund.shareholdingQuarters].sort(
          (a, b) => parseQuarterKey(a.period ?? '') - parseQuarterKey(b.period ?? '')
        );
        const prevQ = sortedQ[sortedQ.length - 2];
        const currQ = sortedQ[sortedQ.length - 1];
        const fiiDelta =
          currQ.fiiPct !== null && currQ.fiiPct !== undefined &&
          prevQ.fiiPct !== null && prevQ.fiiPct !== undefined
            ? currQ.fiiPct - prevQ.fiiPct
            : 0;
        const diiDelta =
          currQ.diiPct !== null && currQ.diiPct !== undefined &&
          prevQ.diiPct !== null && prevQ.diiPct !== undefined
            ? currQ.diiPct - prevQ.diiPct
            : 0;
        if (fiiDelta + diiDelta > 0.05) {
          fiiDiiRising = true;
          fiiDiiRisingStocksCount++;
        }
      }

      if (r.liquidityPass) {
        const tierPts =
          r.swingTier === 'TIER_1_READY' ? 40 : r.swingTier === 'TIER_2_ACCUMULATION' ? 25 : r.swingTier === 'TIER_3_RVOL_WATCH' ? 12 : 0;
        const delivPts = r.deliveryCategory === 'A_AND_B' ? 20 : r.deliveryCategory !== 'NONE' ? 10 : (r.delivPer ?? 0) >= 50 ? 6 : 0;
        const retPts = stockRet5d !== null ? Math.max(-25, Math.min(25, stockRet5d * 2.5)) : chg * 2;
        const rvolPts = r.rvol !== null ? Math.min(15, Math.max(0, (r.rvol - 1) * 6)) : 0;
        const instPts = (fiiDiiRising ? 10 : 0) + (stockBulkNet !== null && stockBulkNet > 0 ? 12 : stockBulkNet !== null && stockBulkNet < 0 ? -10 : 0);
        const inflowScore = tierPts + delivPts + retPts + rvolPts + instPts;

        const negRetPts = stockRet5d !== null && stockRet5d < 0 ? Math.abs(stockRet5d) * 3 : chg < 0 ? Math.abs(chg) * 2 : 0;
        const distPts = r.delivQtyRatio !== null && r.delivQtyRatio >= 1.2 && chg < 0 ? 15 : 0;
        const bulkSellPts = stockBulkNet !== null && stockBulkNet < 0 ? 15 : 0;
        const outflowScore = negRetPts + distPts + bulkSellPts + ((r.rvol ?? 0) >= 1.3 && (stockRet5d ?? chg) < 0 ? 10 : 0);

        flowCandidates.push({
          row: r,
          ret5dPct: stockRet5d !== null ? Number(stockRet5d.toFixed(2)) : null,
          bulkNetCr30D: stockBulkNet,
          fiiDiiRising,
          inflowScore,
          outflowScore,
        });
      }
      if (hist && hist.length > 0) {
        for (const pt of selectSectorDeliveryObservations(
          hist, r.series, r.latestDate, sectorMarketDates, unavailableSectorDates
        )) {
          const delivValCr = (pt.turnoverLacs / 100) * (pt.delivPer / 100);
          const cur = sectorDelivByDate.get(pt.date);
          if (cur) {
            cur.sum += pt.delivPer;
            cur.count += 1;
            cur.delivQtySum += pt.delivQty;
            cur.totalVolSum += pt.volume;
            cur.delivValCrSum += delivValCr;
          } else {
            sectorDelivByDate.set(pt.date, {
              sum: pt.delivPer,
              count: 1,
              delivQtySum: pt.delivQty,
              totalVolSum: pt.volume,
              delivValCrSum: delivValCr,
            });
          }
        }
      }

      if (r.delivPer !== null) {
        delivSum += r.delivPer;
        delivCount++;
      }
      if (r.rvol !== null) {
        rvolSum += r.rvol;
        rvolCount++;
      }
      if (r.delivQtyRatio !== null && r.delivQtyRatio >= 1.2) {
        if (chg > 0) delivExpandingUp++;
        else if (chg < 0) delivExpandingDown++;
      }
    }

    const minDailySamples = Math.max(1, Math.floor(list.length * 0.25));
    const allSectorDates = Array.from(sectorDelivByDate.entries())
      .filter(([, agg]) => agg.count >= minDailySamples)
      .sort((a, b) => a[0].localeCompare(b[0]));

    // Sector RVOL uses the same strict 20-prior-market-session calendar alignment as stock RVOL.
    // Missing/under-covered sector sessions remain null and invalidate windows that cross the gap.
    const sectorRvolMap = calculateMarketAlignedRvolSeries(
      allSectorDates.map(([date, agg]) => ({ date, volume: agg.totalVolSum })),
      this.getExpectedMarketSessionDates(),
      20
    );

    // 30-session delivery trend with cumulative delivery volume and RVOL
    const last30SectorDates = allSectorDates.slice(-30);
    let runningCumDelivLacs = 0;
    let runningCumDelivValCr = 0;
    const deliveryTrend30d = last30SectorDates.map(([date, agg]) => {
      const dailyDelivLacs = Number((agg.delivQtySum / 100000).toFixed(2));
      const dailyDelivValCr = Number(agg.delivValCrSum.toFixed(2));
      runningCumDelivLacs += dailyDelivLacs;
      runningCumDelivValCr += dailyDelivValCr;
      const rvol = sectorRvolMap.get(date) ?? null;

      return {
        date,
        avgDeliveryPct: agg.count > 0 ? Number((agg.sum / agg.count).toFixed(1)) : 0,
        deliveryVolumeLacs: dailyDelivLacs,
        cumulativeDeliveryVolume: Number(runningCumDelivLacs.toFixed(2)),
        deliveryValueCr: dailyDelivValCr,
        cumulativeDeliveryValueCr: Number(runningCumDelivValCr.toFixed(2)),
        rvol,
      };
    });

    const fallbackDelivAvg = delivCount > 0 ? delivSum / delivCount : 0;
    const { delivery30dAvg, delivery5dAvg, deliveryShiftPp } =
      calculateSectorDeliveryTrendMetrics(deliveryTrend30d, fallbackDelivAvg);

    const {
      advancers,
      decliners,
      breadthPct,
      aboveEma21Count,
      ema21EligibleCount,
      aboveEma21Pct,
      aboveEma44Count,
      ema44EligibleCount,
      aboveEma44Pct,
      aboveEma200Count,
      ema200SampleCount,
      aboveEma200Pct,
      ema21Above44Pct,
      emaCrossBullishCount: ema21Cross44Count,
      emaTrendCompositePct,
    } = secBreadth;

    const avgChangePct = chgCount > 0 ? chgSum / chgCount : 0;
    const avg5dReturnPct = ret5dCount > 0 ? ret5dSum / ret5dCount : null;
    const prior5dReturnPct = prior5dCount > 0 ? prior5dSum / prior5dCount : null;
    const weeklyMomentumShiftPct =
      avg5dReturnPct !== null && prior5dReturnPct !== null
        ? Number((avg5dReturnPct - prior5dReturnPct).toFixed(2))
        : null;
    const avgDeliveryPct = delivCount > 0 ? delivSum / delivCount : 0;
    const avgRvol = rvolCount > 0 ? rvolSum / rvolCount : null;

    const delivExpTotal = delivExpandingUp + delivExpandingDown;
    const delivFlowPct =
      delivExpTotal > 0 ? (delivExpandingUp / delivExpTotal) * 100 : breadthPct;

    // Normalize 5D return around 50 (roughly -5% -> 0, 0% -> 50, +5% -> 100)
    const norm5dScore =
      avg5dReturnPct !== null
        ? Math.max(0, Math.min(100, 50 + avg5dReturnPct * 10))
        : breadthPct;

    const rawScore =
      norm5dScore * 0.3 +
      breadthPct * 0.25 +
      aboveEma21Pct * 0.25 +
      delivFlowPct * 0.2;
    const rotationScore = Math.max(0, Math.min(100, Math.round(rawScore)));

    const regime: SectorSentimentItem['regime'] =
      rotationScore >= 60
        ? 'LEADING'
        : rotationScore >= 50
          ? 'IMPROVING'
          : rotationScore >= 42
            ? 'NEUTRAL'
            : 'LAGGING';

    const mapFlowStock = (c: StockFlowCandidate): SectorMoneyFlowStock => ({
      symbol: c.row.symbol,
      companyName: c.row.companyName || c.row.symbol,
      closePrice: c.row.closePrice,
      changePct: c.row.changePct,
      ret5dPct: c.ret5dPct,
      delivPer: c.row.delivPer,
      rvol: c.row.rvol,
      swingTier: c.row.swingTier,
      deliveryCategory: c.row.deliveryCategory,
      bulkNetCr30D: c.bulkNetCr30D,
      fiiDiiRising: c.fiiDiiRising,
    });

    const topInflowStocks = flowCandidates
      .filter((c) => (c.ret5dPct !== null ? c.ret5dPct > 0 : (c.row.changePct ?? 0) > 0) || c.row.swingTier === 'TIER_1_READY' || c.row.swingTier === 'TIER_2_ACCUMULATION')
      .sort((a, b) => b.inflowScore - a.inflowScore)
      .slice(0, 4)
      .map(mapFlowStock);

    const topOutflowStocks = flowCandidates
      .filter((c) => (c.ret5dPct !== null ? c.ret5dPct < 0 : (c.row.changePct ?? 0) < 0) || (c.bulkNetCr30D !== null && c.bulkNetCr30D < 0))
      .sort((a, b) => b.outflowScore - a.outflowScore)
      .slice(0, 3)
      .map(mapFlowStock);

    return {
      sector,
      stockCount: list.length,
      liquidCount,
      advancers,
      decliners,
      breadthPct,
      avgChangePct: Number(avgChangePct.toFixed(2)),
      avg5dReturnPct: avg5dReturnPct !== null ? Number(avg5dReturnPct.toFixed(2)) : null,
      prior5dReturnPct: prior5dReturnPct !== null ? Number(prior5dReturnPct.toFixed(2)) : null,
      weeklyMomentumShiftPct,
      avgDeliveryPct: Number(avgDeliveryPct.toFixed(1)),
      deliveryTrend30d,
      delivery30dAvg,
      delivery5dAvg,
      deliveryShiftPp,
      avgRvol: avgRvol !== null ? Number(avgRvol.toFixed(2)) : null,
      delivExpandingUp,
      delivExpandingDown,
      aboveEma21Pct,
      aboveEma21Count,
      ema21EligibleCount,
      aboveEma44Pct,
      aboveEma44Count,
      ema44EligibleCount,
      aboveEma200Pct,
      aboveEma200Count,
      ema200SampleCount,
      ema21Above44Pct,
      ema21Cross44Count,
      emaTrendCompositePct,
      tier1Count,
      tier2Count,
      rotationScore,
      regime,
      bulkNetCr30D: bulkDealsCount30D > 0 ? Number(bulkNetCr30DSum.toFixed(2)) : null,
      bulkDealsCount30D,
      fiiDiiRisingStocksCount,
      topInflowStocks,
      topOutflowStocks,
    };
  }

  private computeSectorSentiment(): SectorSentimentItem[] {
    const bulkStore = loadBulkBlockStore();
    const bulkDealsBySymbol = groupBulkBlockDealsBySymbol(
      bulkStore.deals,
      this.latestSessionDate,
      30
    );

    const bySector = new Map<string, ScreenerRow[]>();
    const seenBySector = new Map<string, Set<string>>();
    const ipoList: ScreenerRow[] = [];
    const seenIpo = new Set<string>();

    for (const r of this.screenerRows) {
      const symKey = r.symbol.trim().toUpperCase();
      if (!symKey) continue;

      if (r.isIpo && !seenIpo.has(symKey)) {
        seenIpo.add(symKey);
        ipoList.push(r);
      }
      const sec = (r.providerSector || '').trim();
      if (!sec || sec.toUpperCase() === 'IPO / RECENT LISTINGS') continue;
      let seen = seenBySector.get(sec);
      if (!seen) {
        seen = new Set<string>();
        seenBySector.set(sec, seen);
      }
      if (seen.has(symKey)) continue;
      seen.add(symKey);

      const arr = bySector.get(sec);
      if (arr) arr.push(r);
      else bySector.set(sec, [r]);
    }

    const items: SectorSentimentItem[] = [];
    const rowsBySector = new Map<string, ScreenerRow[]>();
    for (const [sector, list] of bySector.entries()) {
      if (list.length < 3) continue;
      items.push(this.buildSectorSentimentItem(sector, list, bulkDealsBySymbol));
      rowsBySector.set(sector, list);
    }

    if (ipoList.length >= 3) {
      items.push(this.buildSectorSentimentItem('IPO / Recent Listings', ipoList, bulkDealsBySymbol));
      rowsBySector.set('IPO / Recent Listings', ipoList);
    }

    seenBySector.clear();
    bySector.clear();
    const enriched = enrichSectorSentimentWithRrgAndFlow({
      sectors: items,
      rowsBySector,
      historyBySymbol: this.historyBySymbol,
      niftyBenchmarkBars: this.niftyBenchmarkBars,
      expectedMarketSessionDates: this.getExpectedMarketSessionDates(),
      asOfDate: this.latestSessionDate || undefined,
    });
    rowsBySector.clear();
    return enriched;
  }

  private buildRotationAndCatalystLookup() {
    const sectorMetaByKey = new Map<
      string,
      { rrgQuadrant?: RrgQuadrant; rankCurrent: number | null; rankDelta: number | null }
    >();
    const overviewSectors = this.getOverview().sectorSentiment;
    for (const s of overviewSectors) {
      sectorMetaByKey.set(s.sector.trim().toUpperCase(), {
        rrgQuadrant: s.rrgQuadrant,
        rankCurrent: s.rankCurrent ?? null,
        rankDelta: s.rankDelta ?? null,
      });
    }

    const catalystBySymbol = new Map<
      string,
      {
        bias: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
        summary: string;
        category: AnnouncementMaterialCategory;
        isWeekend: boolean;
      }
    >();
    const sympathySymbols = new Set<string>();
    const annSnap = loadCachedMarketAnnouncementsSnapshot(this.getRootDir(), {
      asOfDate: this.latestSessionDate || undefined,
    });
    if (annSnap && Array.isArray(annSnap.items)) {
      for (const item of annSnap.items) {
        if (item.isRoutineCompliance || !item.symbol) continue;
        const sym = item.symbol.trim().toUpperCase();
        const existing = catalystBySymbol.get(sym);
        if (!existing || (item.isWeekendOrOffMarket && !existing.isWeekend)) {
          catalystBySymbol.set(sym, {
            bias: item.sentiment,
            summary: item.headline,
            category: item.category,
            isWeekend: existing?.isWeekend || item.isWeekendOrOffMarket,
          });
        }
      }
      for (const secCat of annSnap.sectorCatalysts || []) {
        for (const peer of secCat.sympathyPeers || []) {
          if (peer?.symbol) {
            sympathySymbols.add(peer.symbol.trim().toUpperCase());
          }
        }
      }
    }

    const sidecarSnap = getCachedCatalystSidecar();
    const sidecarBySymbol = sidecarSnap.itemsCount > 0 ? sidecarSnap.bySymbol : {};
    const sidecarFreshness: CatalystSidecarFreshness = sidecarSnap.freshness;

    return { sectorMetaByKey, catalystBySymbol, sympathySymbols, sidecarBySymbol, sidecarFreshness };
  }

  private enrichRowWithRotationAndCatalyst(
    row: ScreenerRow,
    lookup: ReturnType<NsePipelineEngine['buildRotationAndCatalystLookup']>
  ): ScreenerRow {
    const symKey = row.symbol.trim().toUpperCase();
    const secKey = (row.providerSector || '').trim().toUpperCase();
    const secMeta = secKey ? lookup.sectorMetaByKey.get(secKey) : undefined;
    const cat = lookup.catalystBySymbol.get(symKey);
    const isSympathy = lookup.sympathySymbols.has(symKey);
    const sidecarItems: CatalystSidecarItem[] =
      lookup.sidecarBySymbol?.[symKey] ?? [];
    const topSidecar = sidecarItems.length > 0 ? sidecarItems[0] : null;
    const catalystSidecar = topSidecar
      ? {
          freshness: lookup.sidecarFreshness ?? topSidecar.freshness,
          badge: topSidecar.isBearishWarning ? 'BEARISH_WARNING' : topSidecar.category,
          headline: topSidecar.headline,
          sentiment: topSidecar.sentiment,
          isBearishWarning: topSidecar.isBearishWarning,
        }
      : null;
    return {
      ...row,
      sectorRrgQuadrant: secMeta?.rrgQuadrant ?? null,
      sectorRank: secMeta?.rankCurrent ?? null,
      sectorRankDelta: secMeta?.rankDelta ?? null,
      recentCatalystBias: cat?.bias ?? null,
      recentCatalystSummary: cat?.summary ?? null,
      recentCatalystCategory: cat?.category ?? null,
      isWeekendCatalyst: cat?.isWeekend ?? false,
      isSympathyWatch: isSympathy,
      ...(catalystSidecar ? { catalystSidecar } : {}),
    };
  }

  public getOverview(): OverviewData {
    this.ensureLoaded();
    if (this.overviewCache) return this.overviewCache;

    const union = this.screenerRows.filter(
      (r) =>
        isValidatedDeliveryAB(r)
    );
    const liqPassInUnion = union.filter((r) => r.liquidityPass);

    const tierOrder: Record<SwingTier, number> = {
      TIER_1_READY: 0,
      TIER_2_ACCUMULATION: 1,
      TIER_3_RVOL_WATCH: 2,
      NONE: 3,
    };

    const topDeliveryMovers = [...this.screenerRows]
      .filter((r) => r.liquidityPass && (this.isTieredSwingStock(r) || isHighRvolEvidence(r)))
      .sort((a, b) => {
        const tDiff = tierOrder[a.swingTier] - tierOrder[b.swingTier];
        if (tDiff !== 0) return tDiff;
        return (b.rvol ?? 0) - (a.rvol ?? 0);
      })
      .slice(0, 12);

    const marketSentiment = this.computeMarketSentiment(union.length);
    const sectorSentiment = this.computeSectorSentiment();

    const refDateIso = this.latestSessionDate || toIstDateIso();
    const tieredAuditRows = this.screenerRows.filter((r) => this.isTieredSwingStock(r));
    const recentFiling90dCount = tieredAuditRows.filter((r) => {
      const d = this.diffDaysBetween(refDateIso, r.latestFilingDate);
      return d !== null && d <= 90;
    }).length;

    const seqFunnel = computeSequentialFunnelMetrics(this.screenerRows);

    this.overviewCache = {
      latestSessionDate: this.latestSessionDate,
      sessionsLoaded: this.sessionDates.length,
      sessionDateRange: {
        from: this.sessionDates[0] || '',
        to: this.latestSessionDate,
      },
      bhavcopyHealth: this.getBhavcopyHealthReport(),
      marketSentiment,
      sectorSentiment,
      funnel: {
        universeMainboard: seqFunnel.universeMainboard,
        funnelStep2FlowCount: seqFunnel.funnelStep2FlowCount,
        nonAbHighRvolCount: seqFunnel.nonAbHighRvolCount,
        funnelStep3LiquidityCount: seqFunnel.funnelStep3LiquidityCount,
        funnelStep4TriggerCount: seqFunnel.funnelStep4TriggerCount,
        liquidHighRvolTotalCount: seqFunnel.liquidHighRvolTotalCount,
        liquidDelivExpLowRvolCount: seqFunnel.liquidDelivExpLowRvolCount,
        deliveryAorBUnion: seqFunnel.deliveryAorBUnion,
        deliveryAAndB: seqFunnel.deliveryAAndB,
        deliveryAOnly: seqFunnel.deliveryAOnly,
        deliveryBOnly: seqFunnel.deliveryBOnly,
        liquidityPassInUnion: seqFunnel.liquidityPassInUnion,
        liquidityBelowMinInUnion: seqFunnel.liquidityBelowMinInUnion,
        rvolHighInLiquidUnion: seqFunnel.rvolHighInLiquidUnion,
        rvolLowInLiquidUnion: seqFunnel.rvolLowInLiquidUnion,
        rvolWaitInLiquidUnion: seqFunnel.rvolWaitInLiquidUnion,
        rvolHighInUnion: union.filter(isHighRvolEvidence).length,
        rvolLowInUnion: union.filter((r) => resolveRvolBandFromEvidence(r.rvol) === 'LOW').length,
        rvolWaitInUnion: union.filter((r) => resolveRvolBandFromEvidence(r.rvol) === 'WAIT_FOR_DATA').length,
        fundamentalsCompleteInLiquidity: liqPassInUnion.filter(
          (r) => r.fundamentalCoverage === 'COMPLETE'
        ).length,
        fundamentalsPartialInLiquidity: liqPassInUnion.filter(
          (r) => r.fundamentalCoverage === 'PARTIAL_DATA'
        ).length,
        sequentialTieredCount: seqFunnel.sequentialTieredCount,
        sequentialTier1Count: seqFunnel.sequentialTier1Count,
        sequentialTier2Count: seqFunnel.sequentialTier2Count,
        sequentialTier3Count: seqFunnel.sequentialTier3Count,
        tier1ReadyCount: seqFunnel.tier1ReadyCount,
        tier2AccumulationCount: seqFunnel.tier2AccumulationCount,
        tier3RvolWatchCount: seqFunnel.tier3RvolWatchCount,
        tieredWatchlistCount: seqFunnel.tieredWatchlistCount,
        signalLogTotalRows: this.signals.length,
        xbrlFilingsTotalRows: this.xbrlTotalCount,
      },
      thresholds: this.thresholds,
      fundamentalAudit: {
        totalStocks: tieredAuditRows.length,
        latestCount: tieredAuditRows.filter((r) => r.fundamentalFreshness === 'LATEST').length,
        old3mCount: tieredAuditRows.filter((r) => r.fundamentalFreshness === 'OLD_3M').length,
        staleCount: tieredAuditRows.filter((r) => r.fundamentalFreshness === 'STALE').length,
        notAvailableCount: tieredAuditRows.filter(
          (r) => r.fundamentalFreshness === 'NOT_AVAILABLE'
        ).length,
        withXbrlFilingsCount: tieredAuditRows.filter((r) => r.xbrlFilingCount > 0).length,
        recentFiling90dCount,
        sourcesBreakdown: {
          nseXbrl: tieredAuditRows.filter((r) =>
            r.fundamentalSources.some((s) => s === 'NSE XBRL' || s === 'NSE Filing')
          ).length,
          yahooNs: tieredAuditRows.filter((r) =>
            r.fundamentalSources.some((s) => isScreenerSourceLabel(s))
          ).length,
          bseBo: tieredAuditRows.filter((r) => r.bseFilingVerified === true).length,
          csvBaseline: tieredAuditRows.filter((r) =>
            r.fundamentalSources.includes('CSV Baseline')
          ).length,
        },
      },
      topDeliveryMovers,
      recentSignals: [
        ...this.signals.filter((s) => s.eodDate === this.latestSessionDate).slice(0, 6),
        ...this.signals
          .filter((s) => s.eodDate !== this.latestSessionDate && s.evalSessionsAfter > 0)
          .slice(0, 6),
      ]
        .slice(0, 12)
        .map((s) => this.ensureSignalDisplayDetails(s)),
    };

    if (typeof (globalThis as { gc?: () => void }).gc === 'function') {
      try {
        (globalThis as { gc: () => void }).gc();
      } catch {
        // ignore GC invocation failures
      }
    }
    return this.overviewCache;
  }

  public queryScreener(params: {
    q?: string;
    sector?: string;
    delivery?: string;
    rvol?: string;
    liquidity?: string;
    fundamental?: string;
    freshness?: string;
    swingTier?: string;
    uTurn?: string;
    cap?: string;
    emaCross?: string;
    upcomingResults?: boolean;
    rrgQuadrant?: string;
    weekendCatalystOnly?: boolean;
    symbols?: string;
    sort?: string;
    dir?: string;
    limit?: number;
    offset?: number;
  }): { total: number; rows: ScreenerRow[]; latestDate: string } {
    const prepared = this.prepareScreenerQuery(params);
    return {
      total: prepared.total,
      rows: prepared.rowsWindow.map((r) =>
        this.enrichRowWithRotationAndCatalyst(r, prepared.rotationLookup)
      ),
      latestDate: prepared.latestDate,
    };
  }

  public projectScreenerRow(
    row: ScreenerRow,
    rotationLookup: ReturnType<NsePipelineEngine['buildRotationAndCatalystLookup']>,
    slim = false
  ): ScreenerRow | Record<string, unknown> {
    const enriched = this.enrichRowWithRotationAndCatalyst(row, rotationLookup);
    if (!slim) return enriched;
    return {
      symbol: enriched.symbol,
      companyName: enriched.companyName,
      series: enriched.series,
      latestDate: enriched.latestDate,
      closePrice: enriched.closePrice,
      prevClose: enriched.prevClose,
      changePct: enriched.changePct,
      volume: enriched.volume,
      turnoverCr: enriched.turnoverCr,
      avgTurnover20DCr: enriched.avgTurnover20DCr,
      delivQty: enriched.delivQty,
      delivPer: enriched.delivPer,
      avgDeliv5D: enriched.avgDeliv5D,
      delivQtyRatio: enriched.delivQtyRatio,
      deliveryCategory: enriched.deliveryCategory,
      deliveryStatus: enriched.deliveryStatus,
      rvol: enriched.rvol,
      rvolBand: enriched.rvolBand,
      liquidityTier: enriched.liquidityTier,
      liquidityPass: enriched.liquidityPass,
      fundamentalCoverage: enriched.fundamentalCoverage,
      fundamentalPassCount: enriched.fundamentalPassCount,
      fundamentalFailCount: enriched.fundamentalFailCount,
      fundamentalFreshness: enriched.fundamentalFreshness,
      fundamentalVerified: enriched.fundamentalVerified,
      providerSector: enriched.providerSector,
      isIpo: enriched.isIpo,
      swingTier: enriched.swingTier,
      uTurnStatus: enriched.uTurnStatus,
      marketCapCr: enriched.marketCapCr,
      marketCapCategory: enriched.marketCapCategory,
      aboveEma21: enriched.aboveEma21,
      ema21AboveEma44: enriched.ema21AboveEma44,
      sectorRrgQuadrant: enriched.sectorRrgQuadrant,
      sectorRank: enriched.sectorRank,
      sectorRankDelta: enriched.sectorRankDelta,
      recentCatalystBias: enriched.recentCatalystBias,
      isWeekendCatalyst: enriched.isWeekendCatalyst,
      isSympathyWatch: enriched.isSympathyWatch,
      ...(enriched.catalystSidecar ? { catalystSidecar: enriched.catalystSidecar } : {}),
    };
  }

  public prepareScreenerQuery(params: {
    q?: string;
    sector?: string;
    delivery?: string;
    rvol?: string;
    liquidity?: string;
    fundamental?: string;
    freshness?: string;
    swingTier?: string;
    uTurn?: string;
    cap?: string;
    emaCross?: string;
    upcomingResults?: boolean;
    rrgQuadrant?: string;
    weekendCatalystOnly?: boolean;
    symbols?: string;
    sort?: string;
    dir?: string;
    limit?: number;
    offset?: number;
  }): {
    total: number;
    rowsWindow: ScreenerRow[];
    offset: number;
    limit: number;
    latestDate: string;
    rotationLookup: ReturnType<NsePipelineEngine['buildRotationAndCatalystLookup']>;
  } {
    this.ensureLoaded();
    const rotationLookup = this.buildRotationAndCatalystLookup();
    let list = this.screenerRows;

    const rawSymbols = (params.symbols || '').trim();
    if (rawSymbols) {
      const symSet = new Set(
        rawSymbols
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
      if (symSet.size === 0) {
        const safeOffset =
          typeof params.offset === 'number' && Number.isFinite(params.offset)
            ? Math.max(0, Math.floor(params.offset))
            : 0;
        const safeLimit =
          typeof params.limit === 'number' && Number.isFinite(params.limit)
            ? Math.min(5000, Math.max(1, Math.floor(params.limit)))
            : 50;
        return {
          total: 0,
          rowsWindow: [],
          offset: safeOffset,
          limit: safeLimit,
          latestDate: this.latestSessionDate,
          rotationLookup,
        };
      }
      list = list.filter((r) => symSet.has(r.symbol));
    }

    const q = (params.q || '').trim().toUpperCase();
    if (q) {
      const qTokens = q.split(/\s+/).filter(Boolean);
      list = list.filter((r) => {
        const companyUpper = (r.companyName || '').toUpperCase();
        const sectorUpper = r.providerSector.toUpperCase();
        if (
          r.symbol.includes(q) ||
          companyUpper.includes(q) ||
          sectorUpper.includes(q) ||
          (r.isIpo && 'IPO'.includes(q))
        ) {
          return true;
        }
        if (qTokens.length > 1) {
          const combined = `${r.symbol} ${companyUpper} ${sectorUpper}`;
          return qTokens.every((t) => combined.includes(t));
        }
        return false;
      });
    }

    const sector = (params.sector || 'ALL').trim().toUpperCase();
    if (sector === 'TOP_3_SECTORS') {
      const top3 = this.getOverview().sectorSentiment.slice(0, 3);
      const topSet = new Set(top3.map((s) => s.sector.trim().toUpperCase()));
      const includeIpo = topSet.has('IPO / RECENT LISTINGS');
      if (topSet.size > 0) {
        list = list.filter(
          (r) =>
            topSet.has(r.providerSector.trim().toUpperCase()) ||
            (includeIpo && r.isIpo)
        );
      }
    } else if (sector === 'IPO / RECENT LISTINGS' || sector === 'IPO') {
      list = list.filter(
        (r) => r.isIpo || r.providerSector.trim().toUpperCase() === 'IPO / RECENT LISTINGS'
      );
    } else if (sector !== 'ALL') {
      list = list.filter((r) => r.providerSector.trim().toUpperCase() === sector);
    }

    const delivery = (params.delivery || 'ALL').toUpperCase();
    if (delivery === 'UNION') {
      list = list.filter((r) => isValidatedDeliveryAB(r));
    } else if (delivery === 'UNION_OR_RVOL') {
      list = list.filter(
        (r) => isValidatedDeliveryAB(r) || isHighRvolEvidence(r)
      );
    } else if (delivery === 'NON_AB_HIGH_RVOL') {
      list = list.filter(
        (r) => !isValidatedDeliveryAB(r) && isHighRvolEvidence(r)
      );
    } else if (delivery !== 'ALL') {
      list = list.filter((r) => resolveValidatedDeliveryCategory(r) === delivery);
    }

    const rvol = (params.rvol || 'ALL').toUpperCase();
    if (rvol === 'HIGH_OR_DELIV_EXP') {
      list = list.filter(
        (r) =>
          isHighRvolEvidence(r) ||
          (isValidatedDeliveryAB(r) && isDelivQtyExpanding(r))
      );
    } else if (rvol === 'LOW_DELIV_EXP' || rvol === 'WAIT_DELIV_EXP') {
      list = list.filter(
        (r) =>
          resolveRvolBandFromEvidence(r.rvol) === (rvol === 'LOW_DELIV_EXP' ? 'LOW' : 'WAIT_FOR_DATA') &&
          isValidatedDeliveryAB(r) &&
          isDelivQtyExpanding(r)
      );
    } else if (rvol !== 'ALL') {
      list = list.filter((r) => resolveRvolBandFromEvidence(r.rvol) === rvol);
    }

    const liquidity = (params.liquidity || 'ALL').toUpperCase();
    if (liquidity === 'PASS') {
      list = list.filter((r) => r.liquidityPass);
    } else if (liquidity === 'BELOW_MIN') {
      list = list.filter((r) => r.liquidityTier === 'BELOW_MIN');
    }

    const fundamental = (params.fundamental || 'ALL').toUpperCase();
    if (fundamental === 'VERIFIED_MUST') {
      list = list.filter((r) => r.fundamentalVerified === true);
    } else if (fundamental === 'STRONG_PASS') {
      list = list.filter((r) => r.fundamentalPassCount >= 5);
    } else if (fundamental === 'PASS_4') {
      list = list.filter((r) => r.fundamentalPassCount >= 4);
    } else if (fundamental !== 'ALL') {
      list = list.filter((r) => r.fundamentalCoverage === fundamental);
    }

    const freshness = (params.freshness || 'ALL').toUpperCase();
    if (freshness !== 'ALL') {
      list = list.filter((r) => r.fundamentalFreshness === freshness);
    }

    const swingTier = (params.swingTier || 'ALL').toUpperCase();
    if (swingTier === 'ANY_SWING') {
      list = list.filter((r) => this.isTieredSwingStock(r));
    } else if (swingTier === 'T1_T2') {
      list = list.filter(
        (r) => {
          const tier = this.getEffectiveScreenerTier(r);
          return tier === 'TIER_1_READY' || tier === 'TIER_2_ACCUMULATION';
        }
      );
    } else if (swingTier !== 'ALL') {
      list = list.filter((r) => this.getEffectiveScreenerTier(r) === swingTier);
    }

    const uTurn = (params.uTurn || 'ALL').toUpperCase();
    if (uTurn === 'CONFIRMED_OR_TRIGGER') {
      list = list.filter(
        (r) => r.uTurnStatus === 'CONFIRMED_SUPPORT' || r.uTurnStatus === 'ACTIVE_TRIGGER'
      );
    } else if (uTurn === 'TOP_CONFIRMED_OR_TRIGGER') {
      list = list.filter(
        (r) => r.topTurnStatus === 'CONFIRMED_TOP' || r.topTurnStatus === 'ACTIVE_TOP_TRIGGER'
      );
    } else if (
      uTurn === 'CONFIRMED_TOP' ||
      uTurn === 'ACTIVE_TOP_TRIGGER' ||
      uTurn === 'TOP_ZONE_WATCH' ||
      uTurn === 'TOP_BREAKOUT' ||
      uTurn === 'BELOW_TOP_ZONE'
    ) {
      list = list.filter((r) => r.topTurnStatus === uTurn);
    } else if (uTurn !== 'ALL') {
      list = list.filter((r) => r.uTurnStatus === uTurn);
    }

    if (params.upcomingResults) {
      const refIso = this.getAuditRefDateIso();
      list = list.filter((r) => Boolean(r.nextEarningsDate && r.nextEarningsDate >= refIso));
    }

    const cap = (params.cap || 'ALL').toUpperCase();
    if (
      cap === 'LARGE_CAP' ||
      cap === 'MID_CAP' ||
      cap === 'SMALL_CAP' ||
      cap === 'UNKNOWN'
    ) {
      list = list.filter((r) => r.marketCapCategory === cap);
    }

    const emaCross = (params.emaCross || 'ALL').toUpperCase();
    if (emaCross === 'RECENT_CROSS') {
      list = list.filter((r) => r.ema21Cross44Bullish === true);
    } else if (emaCross === 'BULLISH_ALIGNED') {
      list = list.filter((r) => r.ema21AboveEma44 === true);
    } else if (emaCross === 'BELOW') {
      list = list.filter((r) => r.ema21AboveEma44 === false);
    } else if (emaCross === 'PRICE_CROSS_EMA21') {
      list = list.filter((r) => r.priceCrossEma21 === true);
    } else if (emaCross === 'EMA21_RETEST_BOUNCE') {
      list = list.filter((r) => r.ema21RetestBounce === true);
    } else if (emaCross === 'PRICE_CROSS_EMA44') {
      list = list.filter((r) => r.priceCrossEma44 === true);
    } else if (emaCross === 'EMA44_RETEST_BOUNCE') {
      list = list.filter((r) => r.ema44RetestBounce === true);
    } else if (emaCross === 'PRICE_EMA_ANY') {
      list = list.filter(
        (r) =>
          r.priceCrossEma21 === true ||
          r.ema21RetestBounce === true ||
          r.priceCrossEma44 === true ||
          r.ema44RetestBounce === true
      );
    }

    const rrgFilter = (params.rrgQuadrant || 'ALL').trim().toUpperCase();
    if (
      rrgFilter === 'LEADING' ||
      rrgFilter === 'WEAKENING' ||
      rrgFilter === 'LAGGING' ||
      rrgFilter === 'IMPROVING'
    ) {
      list = list.filter((r) => {
        const meta = rotationLookup.sectorMetaByKey.get((r.providerSector || '').trim().toUpperCase());
        return meta?.rrgQuadrant === rrgFilter;
      });
    }

    if (params.weekendCatalystOnly) {
      list = list.filter((r) => {
        const sym = r.symbol.trim().toUpperCase();
        const cat = rotationLookup.catalystBySymbol.get(sym);
        return Boolean(cat?.isWeekend || cat || rotationLookup.sympathySymbols.has(sym));
      });
    }

    const sortKey = params.sort || 'rvol';
    const dirMul = params.dir === 'asc' ? 1 : -1;
    const covRank = { COMPLETE: 2, PARTIAL_DATA: 1, MISSING: 0 } as const;
    const freshRank: Record<FundamentalFreshness, number> = {
      LATEST: 3,
      OLD_3M: 2,
      STALE: 1,
      NOT_AVAILABLE: 0,
    };
    const uTurnRank: Record<UTurnStatus, number> = {
      CONFIRMED_SUPPORT: 5,
      ACTIVE_TRIGGER: 4,
      SUPPORT_HOLD: 3,
      IN_ZONE: 2,
      ABOVE_ZONE: 1,
      BROKEN_DOWN: 0,
      INSUFFICIENT_DATA: -1,
    };
    const sorted = [...list].sort((a, b) => {
      let va: number | null = null;
      let vb: number | null = null;
      switch (sortKey) {
        case 'symbol':
          return dirMul * a.symbol.localeCompare(b.symbol);
        case 'swingTier': {
          const tierRank: Record<string, number> = {
            TIER_1_READY: 3,
            TIER_2_ACCUMULATION: 2,
            TIER_3_RVOL_WATCH: 1,
            NONE: 0,
          };
          va = tierRank[a.swingTier] ?? 0;
          vb = tierRank[b.swingTier] ?? 0;
          break;
        }
        case 'close':
          va = a.closePrice;
          vb = b.closePrice;
          break;
        case 'changePct':
          va = a.changePct;
          vb = b.changePct;
          break;
        case 'delivPer':
          va = a.delivPer;
          vb = b.delivPer;
          break;
        case 'avgDeliv5D':
          va = a.avgDeliv5D;
          vb = b.avgDeliv5D;
          break;
        case 'delivQtyRatio':
          va = a.delivQtyRatio;
          vb = b.delivQtyRatio;
          break;
        case 'rsi14':
          va = a.rsi14;
          vb = b.rsi14;
          break;
        case 'atrPct':
          va = a.atrPct;
          vb = b.atrPct;
          break;
        case 'turnover':
          va = a.avgTurnover20DCr;
          vb = b.avgTurnover20DCr;
          break;
        case 'streak':
          va = a.consecutiveStreak;
          vb = b.consecutiveStreak;
          break;
        case 'fundamental':
          va = a.fundamentalPassCount * 10 + covRank[a.fundamentalCoverage];
          vb = b.fundamentalPassCount * 10 + covRank[b.fundamentalCoverage];
          break;
        case 'freshness':
          va =
            freshRank[a.fundamentalFreshness] * 10000 -
            (a.fundamentalAgeDays ?? 9999);
          vb =
            freshRank[b.fundamentalFreshness] * 10000 -
            (b.fundamentalAgeDays ?? 9999);
          break;
        case 'uTurn':
          va = (a.uTurnStatus ? uTurnRank[a.uTurnStatus] : -1) * 100 + (a.rvol ?? 0);
          vb = (b.uTurnStatus ? uTurnRank[b.uTurnStatus] : -1) * 100 + (b.rvol ?? 0);
          break;
        case 'nextEarningsDate':
          return (
            dirMul *
            (a.nextEarningsDate || '9999-12-31').localeCompare(
              b.nextEarningsDate || '9999-12-31'
            )
          );
        case 'rvol':
        default:
          va = a.rvol;
          vb = b.rvol;
          break;
      }
      // Push null/undefined values to the bottom in both asc and desc sorts
      if (va === null || va === undefined || !Number.isFinite(va)) {
        if (vb === null || vb === undefined || !Number.isFinite(vb)) return 0;
        return 1;
      }
      if (vb === null || vb === undefined || !Number.isFinite(vb)) {
        return -1;
      }
      return dirMul * (va - vb);
    });

    const rawOffset =
      typeof params.offset === 'number' && Number.isFinite(params.offset)
        ? Math.floor(params.offset)
        : 0;
    const rawLimit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.floor(params.limit)
        : 50;
    const offset = Math.max(0, rawOffset);
    const limit = Math.min(5000, Math.max(1, rawLimit));

    return {
      total: sorted.length,
      rowsWindow: sorted.slice(offset, offset + limit),
      offset,
      limit,
      latestDate: this.latestSessionDate,
      rotationLookup,
    };
  }

  public searchStockSuggestions(
    query: string,
    limit = 10,
    options?: { allowEmpty?: boolean; excludeSymbols?: string[] }
  ): StockSuggestionItem[] {
    this.ensureLoaded();
    return rankStockSuggestions(this.screenerRows, query, {
      limit,
      allowEmpty: options?.allowEmpty ?? false,
      excludeSymbols: options?.excludeSymbols,
    });
  }

  public getUTurnEvaluation(symbol: string, options?: UTurnOptions): UTurnEvaluation | null {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    const row = this.screenerBySymbol.get(sym);
    if (!row) return null;
    const rawHistory = this.historyBySymbol.get(sym) ?? [];
    const fund = this.fundamentalsBySymbol.get(sym);
    return evaluateUTurnConfirmation(rawHistory, {
      ...options,
      symbol: sym,
      epsPrev: options?.epsPrev !== undefined ? options.epsPrev : (fund?.epsPrev ?? null),
      epsCurr: options?.epsCurr !== undefined ? options.epsCurr : (fund?.epsCurr ?? null),
      epsPrevPeriod: fund?.epsPrevPeriod ?? '',
      epsCurrPeriod: fund?.epsCurrPeriod ?? '',
      avgPeRatio:
        options?.avgPeRatio !== undefined ? options.avgPeRatio : (fund?.trailingPE ?? null),
      marketSessionDates: this.getExpectedMarketSessionDates(),
      series: row.series,
      isT2tSeries: row.isT2tSeries,
      liquidityPass: row.liquidityPass,
    });
  }

  public getTurnaroundTopEvaluation(
    symbol: string,
    options?: TurnaroundTopOptions
  ): TurnaroundTopEvaluation | null {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    if (!this.screenerBySymbol.has(sym)) return null;
    const rawHistory = this.historyBySymbol.get(sym) ?? [];
    const fund = this.fundamentalsBySymbol.get(sym);
    return evaluateTurnaroundTopConfirmation(rawHistory, {
      ...options,
      symbol: sym,
      epsQPrev: fund?.epsPrev ?? null,
      epsQCurr: fund?.epsCurr ?? null,
      epsPrevPeriod: fund?.epsPrevPeriod ?? '',
      epsCurrPeriod: fund?.epsCurrPeriod ?? '',
      epsTtmPrev: fund?.epsTtmPrev ?? null,
      epsTtmCurr: fund?.epsTtmCurr ?? null,
      liveTrailingPE: fund?.trailingPE ?? null,
      marketSessionDates: this.getExpectedMarketSessionDates(),
    });
  }

  private getAuditRefDateIso(): string {
    const todayIso = toIstDateIso();
    if (this.latestSessionDate && this.latestSessionDate > todayIso) {
      return this.latestSessionDate;
    }
    return todayIso;
  }

  private classifyAgeTier(ageDays: number | null): AuditFreshnessTier {
    if (ageDays === null) return 'UNVERIFIED';
    if (ageDays < 30) return 'UNDER_1M';
    if (ageDays <= 90) return 'ONE_TO_3M';
    return 'OVER_3M';
  }

  private buildAuditEntryForRow(row: ScreenerRow, refDateIso = this.getAuditRefDateIso()): FundamentalAuditEntry {
    const fund = this.fundamentalsBySymbol.get(row.symbol);
    const xbrlList = this.xbrlBySymbol.get(row.symbol) ?? [];

    const verifiedIso =
      row.lastUpdatedUtc && row.lastUpdatedUtc.length >= 10
        ? row.lastUpdatedUtc.slice(0, 10)
        : '';
    const verifiedAgeDays = this.isValidIsoDate(verifiedIso)
      ? this.diffDaysBetween(refDateIso, verifiedIso)
      : null;

    const periodCandidates = fund
      ? [fund.epsCurrPeriod, fund.financialPeriodEnd].filter((d) => this.isValidIsoDate(d))
      : [];
    periodCandidates.sort((a, b) => b.localeCompare(a));
    const financialPeriodEnd = periodCandidates[0] || '';
    const periodAgeDays = financialPeriodEnd
      ? this.diffDaysBetween(refDateIso, financialPeriodEnd)
      : null;

    const freshnessTier = this.classifyAgeTier(verifiedAgeDays);
    const bseFilingVerified = Boolean(fund?.bseFilingVerified);
    const bseQuoteMapped = Boolean(
      fund?.bseQuoteMapped || bseFilingVerified || this.bseScripSymbols.has(row.symbol)
    );
    const bseMapped = bseFilingVerified;
    const hasOfficialFiling =
      xbrlList.length > 0 ||
      bseFilingVerified ||
      row.fundamentalSources.some((s) => isOfficialIndianSourceLabel(s));
    const hasSecondary = row.fundamentalSources.some((s) => isScreenerSourceLabel(s));
    const sourceTier: FundamentalSourceTier = hasOfficialFiling
      ? 'OFFICIAL_FILING'
      : hasSecondary
        ? 'SECONDARY_ONLY'
        : bseQuoteMapped ||
            (fund && isYahooFundamentalSourceLabel(fund.source))
          ? 'UNVERIFIED_PRICE_ONLY'
          : 'NONE';

    return {
      symbol: row.symbol,
      series: row.series,
      sector: row.providerSector || '',
      nseMapped: true,
      nseTicker: `${row.symbol}.NS`,
      nseXbrlCount: xbrlList.length,
      nseLatestFilingDate: row.latestFilingDate,
      bseMapped,
      bseFilingVerified,
      bseQuoteMapped,
      bseTicker: `${row.symbol}.BO`,
      reportingBasis: fund?.reportingBasis || 'UNKNOWN',
      sourceTier,
      financialPeriodEnd,
      lastUpdatedUtc: row.lastUpdatedUtc,
      verifiedAgeDays,
      periodAgeDays,
      freshnessTier,
      coverage: row.fundamentalCoverage,
      financialAuditStatus: fund?.financialAuditStatus ?? 'BLOCKED',
      passCount: row.fundamentalPassCount,
      blockedCount: fund?.blockedCount ?? 7,
      sources: row.fundamentalSources,
    };
  }

  public queryFundamentalAudit(params: {
    q?: string;
    tier?: string;
    exchange?: string;
    basis?: string;
    limit?: number;
    offset?: number;
  }): {
    total: number;
    rows: FundamentalAuditEntry[];
    counts: {
      under1m: number;
      oneTo3m: number;
      over3m: number;
      unverified: number;
      nseMapped: number;
      bseMapped: number;
    };
  } {
    this.ensureLoaded();
    const refDateIso = this.getAuditRefDateIso();
    const usePeriodBasis = (params.basis || '').toUpperCase() === 'PERIOD';

    const tieredRows = this.screenerRows.filter((r) => this.isTieredSwingStock(r));
    const allEntries = tieredRows.map((r) => this.buildAuditEntryForRow(r, refDateIso));

    const effectiveTier = (entry: FundamentalAuditEntry): AuditFreshnessTier =>
      usePeriodBasis ? this.classifyAgeTier(entry.periodAgeDays) : entry.freshnessTier;

    const counts = {
      under1m: 0,
      oneTo3m: 0,
      over3m: 0,
      unverified: 0,
      nseMapped: allEntries.length,
      bseMapped: 0,
    };

    for (const entry of allEntries) {
      if (entry.bseFilingVerified) counts.bseMapped += 1;
      const t = effectiveTier(entry);
      if (t === 'UNDER_1M') counts.under1m += 1;
      else if (t === 'ONE_TO_3M') counts.oneTo3m += 1;
      else if (t === 'OVER_3M') counts.over3m += 1;
      else counts.unverified += 1;
    }

    let list = allEntries;
    const q = (params.q || '').trim().toUpperCase();
    if (q) {
      list = list.filter(
        (e) =>
          e.symbol.includes(q) ||
          e.nseTicker.includes(q) ||
          e.bseTicker.includes(q) ||
          e.sector.toUpperCase().includes(q)
      );
    }

    const tier = (params.tier || 'ALL').toUpperCase();
    if (tier === 'OVER_3M_OR_UNVERIFIED') {
      list = list.filter((e) => {
        const t = effectiveTier(e);
        return t === 'OVER_3M' || t === 'UNVERIFIED';
      });
    } else if (tier !== 'ALL') {
      list = list.filter((e) => effectiveTier(e) === tier);
    }

    const exchange = (params.exchange || 'ALL').toUpperCase();
    if (exchange === 'BSE_VERIFIED' || exchange === 'BOTH') {
      list = list.filter((e) => e.bseFilingVerified);
    } else if (exchange === 'NSE_XBRL') {
      list = list.filter((e) => e.nseXbrlCount > 0);
    } else if (exchange === 'NSE_YAHOO' || exchange === 'SCREENER') {
      list = list.filter((e) => e.sources.some((s) => isScreenerSourceLabel(s)));
    }

    const tierRank: Record<AuditFreshnessTier, number> = {
      UNDER_1M: 0,
      ONE_TO_3M: 1,
      OVER_3M: 2,
      UNVERIFIED: 3,
    };

    const sorted = [...list].sort((a, b) => {
      const ta = effectiveTier(a);
      const tb = effectiveTier(b);
      if (ta !== tb) return tierRank[ta] - tierRank[tb];
      const ageA = usePeriodBasis ? (a.periodAgeDays ?? 99999) : (a.verifiedAgeDays ?? 99999);
      const ageB = usePeriodBasis ? (b.periodAgeDays ?? 99999) : (b.verifiedAgeDays ?? 99999);
      if (ageA !== ageB) return ageA - ageB;
      return b.nseXbrlCount - a.nseXbrlCount || a.symbol.localeCompare(b.symbol);
    });

    const offset = Math.max(0, params.offset ?? 0);
    const limit = Math.min(5000, Math.max(1, params.limit ?? 30));

    return {
      total: sorted.length,
      rows: sorted.slice(offset, offset + limit),
      counts,
    };
  }

  public getStockDetail(symbol: string): StockDetailData | null {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    const summary = this.screenerBySymbol.get(sym);
    if (!summary) return null;

    const rawHistory = this.historyBySymbol.get(sym) ?? [];
    const latestTradedRow = [...rawHistory].reverse().find(isTradedPriceBar);
    const selectedSeriesHistory = latestTradedRow
      ? this.getTechnicalTradedHistory(rawHistory, latestTradedRow.date, latestTradedRow.series)
      : [];
    const selectedSeriesRows = new Set(selectedSeriesHistory);
    const validatedDeliveryTimeline = latestTradedRow
      ? buildSeriesDeliveryTimeline(
          selectedSeriesHistory,
          latestTradedRow.series,
          this.getExpectedMarketSessionDates()
        )
      : [];
    const validatedDeliveryByDate = new Map(
      validatedDeliveryTimeline.map((session) => [session.date, session.delivPer])
    );
    const tradedCloses: number[] = [];
    const tradedPosByRawIdx = new Map<number, number>();
    for (let i = 0; i < rawHistory.length; i++) {
      const row = rawHistory[i];
      if (selectedSeriesRows.has(row) && isTradedPriceBar(row) && row.close !== null) {
        tradedPosByRawIdx.set(i, tradedCloses.length);
        tradedCloses.push(row.close);
      }
    }

    // Keep indicator periods standard for every listing age. IPOs with short history
    // must show unavailable EMA20 / EMA21 / EMA44 / EMA50 / RSI14 rather than a shortened-period proxy.
    const ema20Traded = this.computeEmaSeries(tradedCloses, 20);
    const ema21Traded = this.computeEmaSeries(tradedCloses, 21);
    const ema44Traded = this.computeEmaSeries(tradedCloses, 44);
    const ema50Traded = this.computeEmaSeries(tradedCloses, 50);
    const rsi14Traded = calculateWilderRsiSeries(tradedCloses, 14);
    const detailRvolHistory = latestTradedRow
      ? selectMarketVolumeRowsForSeries(rawHistory, latestTradedRow.series)
      : [];
    const rvolMap = calculateMarketAlignedRvolSeries(
      detailRvolHistory,
      this.getExpectedMarketSessionDates(),
      20
    );

    const historyWithMa = rawHistory.map((row, idx) => {
      const tradedPos = tradedPosByRawIdx.get(idx);
      let sma20: number | null = null;
      let ema20: number | null = null;
      let ema21: number | null = null;
      let ema44: number | null = null;
      let ema50: number | null = null;
      let rsi14: number | null = null;

      if (tradedPos !== undefined) {
        if (tradedPos >= 19) {
          let sum = 0;
          for (let j = tradedPos - 19; j <= tradedPos; j++) {
            sum += tradedCloses[j];
          }
          sma20 = sum / 20;
        }
        ema20 = ema20Traded[tradedPos] ?? null;
        ema21 = ema21Traded[tradedPos] ?? null;
        ema44 = ema44Traded[tradedPos] ?? null;
        ema50 = ema50Traded[tradedPos] ?? null;
        const rawRsi = rsi14Traded[tradedPos] ?? null;
        rsi14 = rawRsi !== null ? Number(rawRsi.toFixed(2)) : null;
      }

      const rawRvol = selectedSeriesRows.has(row) ? rvolMap.get(row.date) ?? null : null;
      const rvol = rawRvol !== null ? Number(rawRvol.toFixed(2)) : null;
      return {
        ...row,
        delivPer: selectedSeriesRows.has(row) ? validatedDeliveryByDate.get(row.date) ?? null : null,
        sma20,
        ema20,
        ema21,
        ema44,
        ema50,
        rvol,
        rsi14,
      };
    });

    const refDateIso = this.getAuditRefDateIso();
    const activeAudit = this.buildAuditEntryForRow(summary, refDateIso);
    const activeSector = summary.providerSector.trim().toUpperCase();

    const tieredPeerPool = this.screenerRows.filter((r) => this.isTieredSwingStock(r));
    const sameSectorPeers = activeSector
      ? tieredPeerPool.filter(
          (r) => r.symbol !== sym && r.providerSector.trim().toUpperCase() === activeSector
        )
      : [];
    const sameSectorSorted = [...sameSectorPeers].sort(
      (a, b) => (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0)
    );

    const selectedPeers: ScreenerRow[] = sameSectorSorted.slice(0, 14);
    const chosenSet = new Set<string>([sym, ...selectedPeers.map((r) => r.symbol)]);

    if (selectedPeers.length < 14) {
      const liquidFallback = [...tieredPeerPool]
        .filter((r) => !chosenSet.has(r.symbol))
        .sort((a, b) => (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0));
      for (const candidate of liquidFallback) {
        if (selectedPeers.length >= 14) break;
        selectedPeers.push(candidate);
        chosenSet.add(candidate.symbol);
      }
    }

    const fundamentalAuditRows: FundamentalAuditEntry[] = [
      activeAudit,
      ...selectedPeers.map((peer) => this.buildAuditEntryForRow(peer, refDateIso)),
    ];

    const seasonalityRes = computeSeasonality(rawHistory);
    const peerCorrelation = this.getPeerCorrelationMatrix(sym, { windowDays: 14 }) ?? undefined;

    let fund = this.fundamentalsBySymbol.get(sym);
    if (!fund || fund.availabilityStatus === 'MISSING') {
      const cache = loadIndianFundamentalsCache(this.engineOptions.rootDir);
      const cachedRec = cache[sym];
      if (cachedRec && this.isVerifiedFundamentalOverride(cachedRec)) {
        const base = {
          ...this.emptyFundamentalProfile(sym),
          ...cachedRec,
          fundamentalSources: cachedRec.sources || [],
        };
        this.fundamentalsBySymbol.set(sym, this.recomputeChecks(base));
        fund = this.fundamentalsBySymbol.get(sym);
      }
    }

    const root = this.getRootDir();
    const freshCatEvents = loadCachedCatalystEventsBySymbol(root).get(sym) ?? [];
    const freshNewsEvents = loadCachedStockNewsEventsBySymbol(root).get(sym) ?? [];
    const combinedCatalystEvents =
      freshCatEvents.length > 0 || freshNewsEvents.length > 0
        ? [...freshCatEvents, ...freshNewsEvents]
        : this.catalystEventsBySymbol.get(sym);
    const liveCatalystWinRate = computeHistoricalCatalystWinRate(
      combinedCatalystEvents,
      selectedSeriesHistory
    );
    const rotationLookup = this.buildRotationAndCatalystLookup();
    const summaryWithCatalyst: ScreenerRow = this.enrichRowWithRotationAndCatalyst(
      {
        ...summary,
        catalystWinRate: liveCatalystWinRate,
      },
      rotationLookup
    );

    return {
      summary: summaryWithCatalyst,
      history: historyWithMa,
      fundamentals: fund ?? this.recomputeChecks(this.emptyFundamentalProfile(sym)),
      xbrlFilings: this.xbrlBySymbol.get(sym) ?? [],
      signals: this.signalsBySymbol.get(sym) ?? [],
      fundamentalAuditRows,
      seasonality: seasonalityRes.seasonalityList,
      currentMonthNegative: seasonalityRes.currentMonthNegative,
      peerCorrelation,
    };
  }

  private getExpectedMarketSessionDates(): string[] {
    return this.expectedSessionDates.length > 0 ? this.expectedSessionDates : this.sessionDates;
  }

  public getTradingSessionDates(): string[] {
    this.ensureLoaded();
    return [...this.getExpectedMarketSessionDates()];
  }

  public getBacktestContext(symbol: string): {
    symbol: string;
    latestDate: string;
    history: DailyBhavRow[];
    signals: SignalLogEntry[];
    marketSessionDates: string[];
    rootDir: string;
    isIpoAtDate: (isoDate: string) => boolean;
  } | null {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    const summary = this.screenerBySymbol.get(sym);
    if (!summary) return null;

    const rawHistory = this.historyBySymbol.get(sym) ?? [];
    const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
    const bhavListingDate = rawHistory[0]?.date || '';
    const sessionsCount = rawHistory.length;
    const fundPre = this.fundamentalsBySymbol.get(sym);
    const refIsoForIpo = this.latestSessionDate || toIstDateIso();
    const hasKnownFirstTrade = Boolean(
      fundPre?.firstTradeDateIso && this.isValidIsoDate(fundPre.firstTradeDateIso)
    );
    const xbrlListForIpo = this.xbrlBySymbol.get(sym) ?? [];
    let hasOldXbrlHistory = false;
    for (const xf of xbrlListForIpo) {
      const pd = this.isValidIsoDate(xf.financialPeriodEnd)
        ? xf.financialPeriodEnd
        : this.isValidIsoDate(xf.publicationDate)
          ? xf.publicationDate
          : '';
      if (pd) {
        const pdAge = this.diffDaysBetween(refIsoForIpo, pd);
        if (pdAge !== null && pdAge > 450) {
          hasOldXbrlHistory = true;
          break;
        }
      }
    }
    const isSeasonedCompany = hasOldXbrlHistory || this.multiYearCsvSymbols.has(sym);
    const isRecentBhavIpo = Boolean(
      !sym.endsWith('-RE') &&
        !hasKnownFirstTrade &&
        !isSeasonedCompany &&
        ipoCutoffDate &&
        bhavListingDate >= ipoCutoffDate &&
        sessionsCount <= 15
    );
    const isIpoAtDate = (dIso: string): boolean => {
      if (sym.endsWith('-RE') || isSeasonedCompany) return false;
      if (hasKnownFirstTrade) {
        const ageAtDate = this.diffDaysBetween(dIso, fundPre!.firstTradeDateIso as string);
        return ageAtDate !== null && ageAtDate >= 0 && ageAtDate <= 365;
      }
      return isRecentBhavIpo;
    };

    return {
      symbol: summary.symbol,
      latestDate: summary.latestDate,
      history: rawHistory,
      signals: this.signalsBySymbol.get(sym) ?? [],
      marketSessionDates: this.getExpectedMarketSessionDates(),
      rootDir: this.getRootDir(),
      isIpoAtDate,
    };
  }

  private computePearsonCorrelation(xs: number[], ys: number[]): number | null {
    const n = Math.min(xs.length, ys.length);
    if (n < 3) return null;
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      sumX += xs[i];
      sumY += ys[i];
    }
    const meanX = sumX / n;
    const meanY = sumY / n;
    let num = 0;
    let denX = 0;
    let denY = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - meanX;
      const dy = ys[i] - meanY;
      num += dx * dy;
      denX += dx * dx;
      denY += dy * dy;
    }
    const denom = Math.sqrt(denX * denY);
    if (!Number.isFinite(denom) || denom <= 1e-12) return null;
    const r = num / denom;
    return Math.max(-1, Math.min(1, Number(r.toFixed(4))));
  }

  public getPeerCorrelationMatrix(
    symbol: string,
    options?: { windowDays?: number; customPeers?: string[] }
  ): PeerCorrelationMatrixData | null {
    this.ensureLoaded();
    const sym = symbol.trim().toUpperCase();
    const summary = this.screenerBySymbol.get(sym);
    if (!summary) return null;

    const rawWindow = options?.windowDays ?? 14;
    const windowDays = Math.min(45, Math.max(5, Math.round(rawWindow)));

    const primaryHist = (this.historyBySymbol.get(sym) ?? []).filter(
      (r) => r.close !== null && Number.isFinite(r.close) && r.close > 0
    );
    if (primaryHist.length < 3) return null;

    const targetSlice = primaryHist.slice(-windowDays);
    const sessionDates = targetSlice.map((d) => d.date);
    if (sessionDates.length < 3) return null;

    const activeSector = summary.providerSector.trim().toUpperCase();
    const sameSectorSorted = (
      activeSector
        ? this.screenerRows.filter(
            (r) =>
              r.symbol !== sym &&
              r.providerSector.trim().toUpperCase() === activeSector &&
              (this.historyBySymbol.get(r.symbol)?.length ?? 0) >= 5
          )
        : []
    ).sort((a, b) => {
      const turnDiff = (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
      if (Math.abs(turnDiff) > 0.01) return turnDiff;
      return (b.marketCapCr ?? 0) - (a.marketCapCr ?? 0);
    });

    const chosenPeers: Array<{ row: ScreenerRow; isSameSector: boolean }> = [];
    const seen = new Set<string>([sym]);

    if (options?.customPeers && options.customPeers.length > 0) {
      for (const rawPeer of options.customPeers) {
        const peerSym = rawPeer.trim().toUpperCase();
        if (!peerSym || seen.has(peerSym)) continue;
        const row = this.screenerBySymbol.get(peerSym);
        if (!row || (this.historyBySymbol.get(peerSym)?.length ?? 0) < 3) continue;
        const isSame =
          Boolean(activeSector) && row.providerSector.trim().toUpperCase() === activeSector;
        chosenPeers.push({ row, isSameSector: isSame });
        seen.add(peerSym);
        if (chosenPeers.length >= 3) break;
      }
    }

    for (const candidate of sameSectorSorted) {
      if (chosenPeers.length >= 3) break;
      if (seen.has(candidate.symbol)) continue;
      chosenPeers.push({ row: candidate, isSameSector: true });
      seen.add(candidate.symbol);
    }

    if (chosenPeers.length < 3) {
      const liquidFallback = [...this.screenerRows]
        .filter(
          (r) => !seen.has(r.symbol) && (this.historyBySymbol.get(r.symbol)?.length ?? 0) >= 5
        )
        .sort((a, b) => (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0));
      for (const candidate of liquidFallback) {
        if (chosenPeers.length >= 3) break;
        chosenPeers.push({ row: candidate, isSameSector: false });
        seen.add(candidate.symbol);
      }
    }

    const participants: Array<{ row: ScreenerRow; isPrimary: boolean; isSameSector: boolean }> = [
      { row: summary, isPrimary: true, isSameSector: true },
      ...chosenPeers.map((p) => ({
        row: p.row,
        isPrimary: false,
        isSameSector: p.isSameSector,
      })),
    ];

    const closeMaps = new Map<string, Map<string, number>>();
    const returnMaps = new Map<string, Map<string, number>>();

    for (const p of participants) {
      const hist = (this.historyBySymbol.get(p.row.symbol) ?? []).filter(
        (r) => r.close !== null && Number.isFinite(r.close) && r.close > 0
      );
      const cMap = new Map<string, number>();
      const rMap = new Map<string, number>();
      for (let i = 0; i < hist.length; i++) {
        const c = hist[i].close as number;
        cMap.set(hist[i].date, c);
        if (i > 0) {
          const prev = hist[i - 1].close as number;
          if (prev > 0) {
            rMap.set(hist[i].date, (c - prev) / prev);
          }
        }
      }
      closeMaps.set(p.row.symbol, cMap);
      returnMaps.set(p.row.symbol, rMap);
    }

    const peers: CorrelationPeerMeta[] = participants.map((p) => {
      const cMap = closeMaps.get(p.row.symbol)!;
      const validCloses = sessionDates
        .map((dt) => cMap.get(dt) ?? null)
        .filter((v): v is number => v !== null && v > 0);
      const returnWindowPct =
        validCloses.length >= 2
          ? Number(
              (
                ((validCloses[validCloses.length - 1] - validCloses[0]) / validCloses[0]) *
                100
              ).toFixed(2)
            )
          : null;
      return {
        symbol: p.row.symbol,
        companyName: p.row.companyName || p.row.symbol,
        sector: p.row.providerSector || 'Unclassified',
        isPrimary: p.isPrimary,
        isSameSector: p.isSameSector,
        closePrice: p.row.closePrice,
        changePct: p.row.changePct,
        returnWindowPct,
        avgTurnover20DCr: p.row.avgTurnover20DCr,
        delivPer: p.row.delivPer,
      };
    });

    const n = participants.length;
    const priceMatrix: CorrelationCellStats[][] = Array.from({ length: n }, () =>
      Array.from({ length: n }, () => ({ r: null, sampleCount: 0 }))
    );
    const returnMatrix: CorrelationCellStats[][] = Array.from({ length: n }, () =>
      Array.from({ length: n }, () => ({ r: null, sampleCount: 0 }))
    );

    for (let i = 0; i < n; i++) {
      const symA = participants[i].row.symbol;
      const cMapA = closeMaps.get(symA)!;
      const rMapA = returnMaps.get(symA)!;

      for (let j = i; j < n; j++) {
        const symB = participants[j].row.symbol;
        const cMapB = closeMaps.get(symB)!;
        const rMapB = returnMaps.get(symB)!;

        if (i === j) {
          const selfPriceCount = sessionDates.filter((dt) => cMapA.has(dt)).length;
          const selfRetCount = sessionDates.filter((dt) => rMapA.has(dt)).length;
          priceMatrix[i][j] = { r: 1, sampleCount: selfPriceCount };
          returnMatrix[i][j] = { r: 1, sampleCount: selfRetCount };
          continue;
        }

        const pxA: number[] = [];
        const pxB: number[] = [];
        const rxA: number[] = [];
        const rxB: number[] = [];

        for (const dt of sessionDates) {
          const ca = cMapA.get(dt);
          const cb = cMapB.get(dt);
          if (ca !== undefined && cb !== undefined) {
            pxA.push(ca);
            pxB.push(cb);
          }
          const ra = rMapA.get(dt);
          const rb = rMapB.get(dt);
          if (ra !== undefined && rb !== undefined) {
            rxA.push(ra);
            rxB.push(rb);
          }
        }

        const priceCell: CorrelationCellStats = {
          r: this.computePearsonCorrelation(pxA, pxB),
          sampleCount: pxA.length,
        };
        const retCell: CorrelationCellStats = {
          r: this.computePearsonCorrelation(rxA, rxB),
          sampleCount: rxA.length,
        };

        priceMatrix[i][j] = priceCell;
        priceMatrix[j][i] = priceCell;
        returnMatrix[i][j] = retCell;
        returnMatrix[j][i] = retCell;
      }
    }

    const normalizedSeries = participants.map((p) => {
      const cMap = closeMaps.get(p.row.symbol)!;
      const rMap = returnMaps.get(p.row.symbol)!;
      let baseClose: number | null = null;
      for (const dt of sessionDates) {
        const c = cMap.get(dt);
        if (c !== undefined && c > 0) {
          baseClose = c;
          break;
        }
      }
      return {
        symbol: p.row.symbol,
        points: sessionDates.map((dt) => {
          const close = cMap.get(dt) ?? null;
          const ret = rMap.get(dt) ?? null;
          return {
            date: dt,
            close,
            normBase100:
              baseClose && close !== null ? Number(((close / baseClose) * 100).toFixed(2)) : null,
            dailyRetPct: ret !== null ? Number((ret * 100).toFixed(2)) : null,
          };
        }),
      };
    });

    const sameSectorPeerCount = chosenPeers.filter((p) => p.isSameSector).length;

    return {
      primarySymbol: sym,
      sector: summary.providerSector || 'Unclassified',
      windowDays: sessionDates.length,
      startDate: sessionDates[0],
      endDate: sessionDates[sessionDates.length - 1],
      sessionDates,
      sameSectorPeerCount,
      peers,
      priceMatrix,
      returnMatrix,
      normalizedSeries,
      availableSectorPeers: sameSectorSorted.slice(0, 12).map((r) => ({
        symbol: r.symbol,
        companyName: r.companyName || r.symbol,
        avgTurnover20DCr: r.avgTurnover20DCr,
      })),
    };
  }

  public querySignals(params: {
    q?: string;
    date?: string;
    setup?: string;
    delivery?: string;
    limit?: number;
  }): {
    total: number;
    dates: string[];
    setups: string[];
    rows: SignalLogEntry[];
    summary: SignalSummaryStats;
  } {
    this.ensureLoaded();
    const dates = Array.from(new Set(this.signals.map((s) => s.eodDate))).sort((a, b) =>
      b.localeCompare(a)
    );
    const setups = Array.from(new Set(this.signals.map((s) => s.setupType).filter(Boolean)));

    let list = this.signals;
    const q = (params.q || '').trim().toUpperCase();
    if (q) {
      list = list.filter((s) => s.symbol.includes(q));
    }
    if (params.date && params.date !== 'ALL') {
      list = list.filter((s) => s.eodDate === params.date);
    }
    if (params.setup && params.setup !== 'ALL') {
      list = list.filter((s) => s.setupType === params.setup);
    }
    if (params.delivery && params.delivery !== 'ALL') {
      const delivFilter = params.delivery.toUpperCase();
      if (delivFilter === 'A') {
        list = list.filter(
          (s) => s.deliveryCategory === 'A_AND_B' || s.deliveryCategory === 'A_ONLY'
        );
      } else if (delivFilter === 'B') {
        list = list.filter((s) => s.deliveryCategory === 'A_AND_B');
      } else if (delivFilter === 'B_ONLY') {
        list = [];
      } else {
        list = list.filter((s) => s.deliveryCategory === delivFilter);
      }
    }

    const limit = Math.min(300, Math.max(1, params.limit ?? 100));
    const displayDatesCache = new Map<string, string[]>();
    const enrichedRows = list.slice(0, limit).map((rawSig) => {
      const s = this.ensureSignalDisplayDetails(rawSig, displayDatesCache);
      const sr = this.screenerBySymbol.get(s.symbol);
      if (!sr) return s;
      return {
        ...s,
        marketCapCr: sr.marketCapCr,
        marketCapCategory: sr.marketCapCategory,
        ema21AboveEma44: sr.ema21AboveEma44,
        ema21Cross44Bullish: sr.ema21Cross44Bullish,
        priceCrossEma21: sr.priceCrossEma21,
        ema21RetestBounce: sr.ema21RetestBounce,
        priceCrossEma44: sr.priceCrossEma44,
        ema44RetestBounce: sr.ema44RetestBounce,
        priceEmaTags: sr.priceEmaTags,
      };
    });
    return {
      total: list.length,
      dates,
      setups,
      rows: enrichedRows,
      summary: this.signalSummaryStats,
    };
  }

  public getT2TExclusionWatch(): {
    latestDate: string;
    total: number;
    rows: Array<{
      symbol: string;
      series: 'BE' | 'BZ';
      lastSeenDate: string;
      close: number | null;
      volume: number | null;
      deliveryQty: number | null;
      deliveryPct: number | null;
      recentSessions: Array<{ date: string; deliveryPct: number | null; close: number | null; volume: number | null }>;
      status: 'EXCLUDED_T2T';
      reason: string;
    }>;
  } {
    this.ensureLoaded();
    const rows: Array<{
      symbol: string;
      series: 'BE' | 'BZ';
      lastSeenDate: string;
      close: number | null;
      volume: number | null;
      deliveryQty: number | null;
      deliveryPct: number | null;
      recentSessions: Array<{ date: string; deliveryPct: number | null; close: number | null; volume: number | null }>;
      status: 'EXCLUDED_T2T';
      reason: string;
    }> = [];

    for (const [symbol, latest] of this.latestBhavcopySeriesBySymbol.entries()) {
      if (latest.series !== 'BE' && latest.series !== 'BZ') continue;
      const history = (this.historyBySymbol.get(symbol) ?? [])
        .filter((bar) => bar.series === latest.series && bar.date <= latest.date)
        .sort((left, right) => right.date.localeCompare(left.date));
      const latestBar = history[0];
      if (!latestBar) continue;
      const validatedDeliveryTimeline = buildSeriesDeliveryTimeline(
        history,
        latest.series,
        this.getExpectedMarketSessionDates()
      );
      const validatedDeliveryByDate = new Map(
        validatedDeliveryTimeline.map((session) => [session.date, session.delivPer])
      );
      rows.push({
        symbol,
        series: latest.series,
        lastSeenDate: latestBar.date,
        close: latestBar.close,
        volume: latestBar.volume,
        deliveryQty: latestBar.delivQty,
        deliveryPct: validatedDeliveryByDate.get(latestBar.date) ?? null,
        recentSessions: history.slice(0, 5).map((bar) => ({
          date: bar.date,
          deliveryPct: validatedDeliveryByDate.get(bar.date) ?? null,
          close: bar.close,
          volume: bar.volume,
        })),
        status: 'EXCLUDED_T2T',
        reason: 'Trade-to-Trade series (BE/BZ) is excluded from the EQ Stock Selection and BUY pipeline.',
      });
    }

    rows.sort((left, right) => right.lastSeenDate.localeCompare(left.lastSeenDate) || left.symbol.localeCompare(right.symbol));
    return { latestDate: this.latestSessionDate, total: rows.length, rows };
  }

  public getAllSymbols(): string[] {
    this.ensureLoaded();
    return this.screenerRows.map((r) => r.symbol);
  }

  public getLatestSessionRefIso(): string {
    this.ensureLoaded();
    return this.getAuditRefDateIso();
  }

  /** Returns the latest completed Bhavcopy session only when its archive passed validation. */
  public getLatestValidatedSessionDate(): string | null {
    this.ensureLoaded();
    return this.latestSessionDate && this.validatedBhavcopySessionDates.has(this.latestSessionDate)
      ? this.latestSessionDate
      : null;
  }

  /**
   * Returns a close cutoff only when the exact validated session is a regular cash session.
   * The calendar's special_scan_times.eod is an EOD scan time, not an exchange close time.
   * Special sessions without an authoritative close-time field fail closed.
   */
  public getValidatedSessionCloseUtc(sessionDate: string): string | null {
    this.ensureLoaded();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
        !this.validatedBhavcopySessionDates.has(sessionDate)) return null;
    const calendar = this.nseTradingCalendar ?? loadNseTradingCalendar(this.getRootDir());
    return resolveValidatedSessionCloseUtc(sessionDate, this.validatedBhavcopySessionDates, calendar);
  }

  public getAllScreenerRows(): ScreenerRow[] {
    this.ensureLoaded();
    return this.screenerRows;
  }

  public getFundamentalsMap(): Map<string, FundamentalProfile> {
    this.ensureLoaded();
    return this.fundamentalsBySymbol;
  }

  public getHistoryForSymbol(symbol: string): DailyBhavRow[] {
    this.ensureLoaded();
    return this.historyBySymbol.get(symbol.trim().toUpperCase()) ?? [];
  }

  /** Read-only enumeration of every symbol observed in the retained validated Bhavcopy archive.
   * Includes historical symbols outside today's Scanner universe; does not change Scanner eligibility.
   */
  public getAllHistoricalPriceHistories(): Array<{ symbol: string; bars: ReadonlyArray<DailyBhavRow> }> {
    this.ensureLoaded();
    return Array.from(this.historyBySymbol.entries(), ([symbol, bars]) => ({ symbol, bars }));
  }

  public getSector1mReturnMap(): Map<string, number> {
    this.ensureLoaded();
    const sums = new Map<string, { sum: number; count: number }>();
    const marketDates = this.getExpectedMarketSessionDates();
    // Use the expected completed EOD session, not today's calendar date.
    // A missing expected archive still fails closed; weekends do not erase returns.
    const refDate = marketDates[marketDates.length - 1] ?? '';
    const unavailableDates = this.getTurnoverSessionEvidence().unavailableSessionDates;
    for (const r of deduplicateBreadthRows(this.screenerRows)) {
      const sec = (r.providerSector || '').trim();
      if (!sec) continue;
      const hist = this.historyBySymbol.get(r.symbol);
      if (!hist || r.latestDate !== refDate) continue;
      const traded = this.getTechnicalTradedHistory(hist, refDate, r.series, unavailableDates);
      const ret1m = calculateMarketAlignedReturnPct(
        traded,
        marketDates,
        refDate,
        20
      );
      // Do not stretch a 20-session return across missing/corrupt stock observations.
      if (ret1m === null) continue;
      const key = sec.toUpperCase();
      const cur = sums.get(key) || { sum: 0, count: 0 };
      cur.sum += ret1m;
      cur.count += 1;
      sums.set(key, cur);
    }
    const out = new Map<string, number>();
    for (const [sec, v] of sums.entries()) {
      if (v.count > 0) {
        out.set(sec, Number((v.sum / v.count).toFixed(2)));
      }
    }
    return out;
  }

  public getIpoOverview(): IpoOverviewData {
    this.ensureLoaded();
    const refDateIso = this.getAuditRefDateIso();
    const rotationLookup = this.buildRotationAndCatalystLookup();
    const unverifiedClusterDates = Array.from(
      this.getSuspiciousIpoClusterDates(refDateIso)
    ).sort();
    const ipoRows = this.screenerRows
      .filter((r) => r.isIpo)
      .map((r) => this.enrichRowWithRotationAndCatalyst(r, rotationLookup))
      .sort((a, b) => {
        const uRank = (s: UTurnStatus | null) =>
          s === 'CONFIRMED_SUPPORT'
            ? 5
            : s === 'ACTIVE_TRIGGER'
              ? 4
              : s === 'SUPPORT_HOLD'
                ? 3
                : s === 'IN_ZONE'
                  ? 2
                  : s === 'ABOVE_ZONE'
                    ? 1
                    : 0;
        const uDiff = uRank(b.uTurnStatus) - uRank(a.uTurnStatus);
        if (uDiff !== 0) return uDiff;
        return (b.rvol ?? -1) - (a.rvol ?? -1);
      });

    let advancers = 0;
    let decliners = 0;
    let unchanged = 0;
    let delivSum = 0;
    let delivCount = 0;
    let deliveryExpandingUp = 0;
    let deliveryExpandingDown = 0;
    let highRvolUp = 0;
    let highRvolDown = 0;
    let withEma = 0;
    let aboveEma = 0;
    let abUnionCount = 0;
    let abUnionLiquidCount = 0;
    let under3mCount = 0;
    let under6mCount = 0;
    let under1yCount = 0;
    let highRvolCount = 0;
    let liquidCount = 0;
    let uTurnReadyCount = 0;
    let topTurnWarnCount = 0;
    let auditUnder1m = 0;
    let audit1To3m = 0;
    let auditOver3m = 0;
    let auditUnverified = 0;
    let auditPeriodFresh = 0;
    let auditPeriodOld3m = 0;
    let auditPeriodStale = 0;
    let auditPeriodMissing = 0;

    for (const r of ipoRows) {
      const chg = r.changePct ?? 0;
      if (chg > 0.05) advancers++;
      else if (chg < -0.05) decliners++;
      else unchanged++;

      if (r.delivPer !== null) {
        delivSum += r.delivPer;
        delivCount++;
      }
      if (r.delivQtyRatio !== null && r.delivQtyRatio >= 1.2) {
        if (chg > 0) deliveryExpandingUp++;
        else if (chg < 0) deliveryExpandingDown++;
      }
      if (isHighRvolEvidence(r)) {
        highRvolCount++;
        if (chg > 0) highRvolUp++;
        else if (chg < 0) highRvolDown++;
      }
      if (r.aboveEma21 !== null) {
        withEma++;
        if (r.aboveEma21) aboveEma++;
      }
      if (isValidatedDeliveryAB(r)) {
        abUnionCount++;
        if (r.liquidityPass) abUnionLiquidCount++;
      }
      if (r.liquidityPass) liquidCount++;
      if (r.uTurnStatus === 'CONFIRMED_SUPPORT' || r.uTurnStatus === 'ACTIVE_TRIGGER') {
        uTurnReadyCount++;
      }
      if (r.topTurnStatus === 'CONFIRMED_TOP' || r.topTurnStatus === 'ACTIVE_TOP_TRIGGER') {
        topTurnWarnCount++;
      }

      const age = r.ipoAgeDays ?? null;
      if (age !== null && age >= 0) {
        if (age <= 90) under3mCount++;
        if (age <= 180) under6mCount++;
        if (age <= 365) under1yCount++;
      }

      const auditEntry = this.buildAuditEntryForRow(r, refDateIso);
      if (auditEntry.freshnessTier === 'UNDER_1M') auditUnder1m++;
      else if (auditEntry.freshnessTier === 'ONE_TO_3M') audit1To3m++;
      else if (auditEntry.freshnessTier === 'OVER_3M') auditOver3m++;
      else auditUnverified++;

      if (r.fundamentalFreshness === 'LATEST') auditPeriodFresh++;
      else if (r.fundamentalFreshness === 'OLD_3M') auditPeriodOld3m++;
      else if (r.fundamentalFreshness === 'STALE') auditPeriodStale++;
      else auditPeriodMissing++;
    }

    const adTotal = advancers + decliners;
    const breadthPct = adTotal > 0 ? (advancers / adTotal) * 100 : 50;
    const avgDeliveryPct = delivCount > 0 ? delivSum / delivCount : 0;
    const delivExpTotal = deliveryExpandingUp + deliveryExpandingDown;
    const deliveryAccumPct =
      delivExpTotal > 0 ? (deliveryExpandingUp / delivExpTotal) * 100 : breadthPct;
    const rvolTotal = highRvolUp + highRvolDown;
    const highRvolUpPct = rvolTotal > 0 ? (highRvolUp / rvolTotal) * 100 : breadthPct;
    const aboveEma21Pct = withEma > 0 ? (aboveEma / withEma) * 100 : 50;
    const unionPct = ipoRows.length > 0 ? (abUnionCount / ipoRows.length) * 100 : 0;

    const rawScore =
      deliveryAccumPct * 0.35 +
      highRvolUpPct * 0.25 +
      breadthPct * 0.2 +
      aboveEma21Pct * 0.2;
    const score = ipoRows.length > 0 ? Math.max(0, Math.min(100, Math.round(rawScore))) : 50;
    const status: MarketSentiment['status'] =
      score >= 58 ? 'BULLISH' : score <= 42 ? 'BEARISH' : 'NEUTRAL';

    const summary =
      ipoRows.length === 0
        ? 'No recent IPOs (<1 year) detected yet; run Quote Calendar & IPO Sync to scan first-trade dates across all NSE symbols.'
        : status === 'BULLISH'
          ? `IPO cohort (<1Y, ${ipoRows.length} stocks) shows delivery quantity expansion on up days (${deliveryExpandingUp} up vs ${deliveryExpandingDown} down on >=1.2x DelivQty; Market breadth ${breadthPct.toFixed(1)}%) with ${uTurnReadyCount} U-Turn Ready setups.`
          : status === 'BEARISH'
            ? `Down-day delivery quantity expansion exceeds up-day expansion across recent IPOs (${deliveryExpandingDown} down vs ${deliveryExpandingUp} up on >=1.2x DelivQty; Market breadth ${breadthPct.toFixed(1)}%); wait for U-Turn zone confirmation.`
            : `Selective IPO activity (${advancers} adv / ${decliners} dec · Avg Deliv ${avgDeliveryPct.toFixed(1)}%) — focus on liquid U-Turn Confirmed/Trigger IPOs.`;

    return {
      asOfDate: this.latestSessionDate,
      cutoffDays: 365,
      sentiment: {
        status,
        score,
        asOfDate: this.latestSessionDate,
        advancers,
        decliners,
        unchanged,
        breadthPct: Number(breadthPct.toFixed(1)),
        avgDeliveryPct: Number(avgDeliveryPct.toFixed(1)),
        deliveryExpandingUp,
        deliveryExpandingDown,
        deliveryAccumPct: Number(deliveryAccumPct.toFixed(1)),
        highRvolUp,
        highRvolDown,
        aboveEma21Pct: Number(aboveEma21Pct.toFixed(1)),
        unionPct: Number(unionPct.toFixed(1)),
        summary,
      },
      stats: {
        totalIpos: ipoRows.length,
        under3mCount,
        under6mCount,
        under1yCount,
        deliveryABCount: abUnionCount,
        deliveryABLiquidCount: abUnionLiquidCount,
        highRvolCount,
        liquidCount,
        uTurnReadyCount,
        topTurnWarnCount,
        auditUnder1m,
        audit1To3m,
        auditOver3m,
        auditUnverified,
        auditPeriodFresh,
        auditPeriodOld3m,
        auditPeriodStale,
        auditPeriodMissing,
        excludedLeakCount: this.ipoExcludedLeakSymbols.size,
        unverifiedClusterDates,
      },
      catalystFreshness: rotationLookup.sidecarFreshness,
      rows: ipoRows,
    };
  }

  public getScreenerSessionMeta(): {
    latestDate: string;
    sessionDates: string[];
    rows: ScreenerRow[];
  } {
    this.ensureLoaded();
    return {
      latestDate: this.latestSessionDate,
      sessionDates: this.getExpectedMarketSessionDates(),
      rows: this.screenerRows,
    };
  }

  public getT1T2SnapshotForDate(targetDate: string): Array<{
    symbol: string;
    companyName: string;
    sector: string;
    isIpo: boolean;
    listingDate: string;
    sessionsCount: number;
    swingTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION';
    closePrice: number;
    changePct: number | null;
    rvol: number | null;
    delivPer: number | null;
    delivQtyRatio: number | null;
    rsi14: number | null;
    ema21: number | null;
    ema44?: number | null;
    aboveEma44?: boolean | null;
    deliveryMean5?: number | null;
    aStreak21?: number | null;
    bStreak21?: number | null;
    dailyGt60Count?: number;
    valid30dSessions?: number;
    aboveEma21: boolean | null;
    avgTurnover20DCr: number | null;
    sectorRs20Pct?: number | null;
    ema21Above44?: boolean | null;
    distFromEma21Pct?: number | null;
    clv?: number | null;
    rangeRatio10to40?: number | null;
    instShareholdingDelta?: InstShareholdingDelta | null;
  }> {
    this.ensureLoaded();
    const turnoverSessionEvidence = this.getTurnoverSessionEvidence();
    if (!targetDate) return [];

    // Compute point-in-time sector 20-session RS vs Nifty strictly <= targetDate (min 3 constituents/sector).
    const computePitSectorRs20Map = (): Map<string, number | null> => {
      const out = new Map<string, number | null>();
      const niftyRet20 = this.getNiftyReturn1mPctForDate(targetDate);
      if (niftyRet20 === null) return out;
      const bySector = new Map<string, number[]>();
      const expectedSessions = this.getExpectedMarketSessionDates();
      for (const [sym, fullHist] of this.historyBySymbol.entries()) {
        const latestRow = this.screenerBySymbol.get(sym);
        const fundRow = this.fundamentalsBySymbol.get(sym);
        const sector = resolveVerifiedSectorLabel({
          screenerSector: latestRow?.providerSector,
          fundamentalSector: fundRow?.providerSector,
          isIpo: latestRow?.isIpo,
        });
        if (!sector || sector === 'IPO / Recent Listings') continue;
        const ret20 = calculateMarketAlignedReturnPct(fullHist, expectedSessions, targetDate, 20);
        if (ret20 === null || !Number.isFinite(ret20)) continue;
        const key = sector.toUpperCase();
        const arr = bySector.get(key) ?? [];
        arr.push(ret20);
        bySector.set(key, arr);
      }
      for (const [key, rets] of bySector.entries()) {
        if (rets.length < 3) {
          out.set(key, null);
          continue;
        }
        const meanRet = rets.reduce((sum, v) => sum + v, 0) / rets.length;
        out.set(key, Number((meanRet - niftyRet20).toFixed(2)));
      }
      return out;
    };

    const pitSectorRs20Map = computePitSectorRs20Map();
    const resolvePitFields = (params: {
      symbol: string;
      sector: string;
      closePrice: number;
      ema21: number | null;
      ema44: number | null | undefined;
    }) => {
      const fullHist = this.historyBySymbol.get(params.symbol) ?? [];
      const pitHist = fullHist.filter((h) => h.date <= targetDate);
      const latestBar = pitHist[pitHist.length - 1] ?? null;
      const fundProfile = this.fundamentalsBySymbol.get(params.symbol);
      const ema21Val = typeof params.ema21 === 'number' && Number.isFinite(params.ema21) ? params.ema21 : null;
      const ema44Val = typeof params.ema44 === 'number' && Number.isFinite(params.ema44) ? params.ema44 : null;
      const secKey = params.sector.trim().toUpperCase();
      return {
        sectorRs20Pct: secKey ? (pitSectorRs20Map.get(secKey) ?? null) : null,
        ema21Above44: ema21Val !== null && ema44Val !== null ? ema21Val > ema44Val : null,
        distFromEma21Pct:
          ema21Val !== null && ema21Val > 0 && Number.isFinite(params.closePrice)
            ? Number((((params.closePrice - ema21Val) / ema21Val) * 100).toFixed(2))
            : null,
        clv: computeCandleClv(latestBar),
        rangeRatio10to40: computeOhlcRangeRatio10to40(pitHist, targetDate),
        instShareholdingDelta: computeInstShareholdingDelta(fundProfile?.shareholdingQuarters),
      };
    };

    if (targetDate === this.latestSessionDate) {
      return this.screenerRows.flatMap((r) => {
        const swingTier = this.getEffectiveScreenerTier(r);
        if (swingTier !== 'TIER_1_READY' && swingTier !== 'TIER_2_ACCUMULATION') {
          return [];
        }
        const fundRow = this.fundamentalsBySymbol.get(r.symbol);
        const resolvedSector =
          resolveVerifiedSectorLabel({
            screenerSector: r.providerSector,
            fundamentalSector: fundRow?.providerSector,
            isIpo: r.isIpo,
          }) ?? '';
        return [{
          symbol: r.symbol,
          companyName: r.companyName || '',
          sector: resolvedSector,
          isIpo: r.isIpo,
          listingDate: r.listingDate,
          sessionsCount: r.sessionsCount,
          swingTier,
          closePrice: r.closePrice,
          changePct: r.changePct,
          rvol: r.rvol,
          delivPer: r.delivPer,
          delivQtyRatio: r.delivQtyRatio,
          rsi14: r.rsi14,
          ema21: r.ema21,
          ema44: r.ema44,
          aboveEma44: r.aboveEma44,
          deliveryMean5: r.deliveryMean5,
          aStreak21: r.aStreak21,
          bStreak21: r.bStreak21,
          dailyGt60Count: r.dailyGt60Count,
          valid30dSessions: r.valid30dSessions,
          aboveEma21: r.aboveEma21,
          avgTurnover20DCr: r.avgTurnover20DCr,
          ...resolvePitFields({
            symbol: r.symbol,
            sector: resolvedSector,
            closePrice: r.closePrice,
            ema21: r.ema21,
            ema44: r.ema44,
          }),
        }];
      });
    }

    const targetMs = Date.parse(`${targetDate}T00:00:00Z`);
    if (!Number.isFinite(targetMs)) return [];
    const cutoff30dMs = targetMs - 29 * 24 * 60 * 60 * 1000;
    const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
    const out: Array<{
      symbol: string;
      companyName: string;
      sector: string;
      isIpo: boolean;
      listingDate: string;
      sessionsCount: number;
      swingTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION';
      closePrice: number;
      changePct: number | null;
      rvol: number | null;
      delivPer: number | null;
      delivQtyRatio: number | null;
      rsi14: number | null;
      ema21: number | null;
      ema44?: number | null;
      aboveEma44?: boolean | null;
      deliveryMean5?: number | null;
      aStreak21?: number | null;
      bStreak21?: number | null;
      dailyGt60Count?: number;
      valid30dSessions?: number;
      aboveEma21: boolean | null;
      avgTurnover20DCr: number | null;
      sectorRs20Pct?: number | null;
      ema21Above44?: boolean | null;
      distFromEma21Pct?: number | null;
      clv?: number | null;
      rangeRatio10to40?: number | null;
      instShareholdingDelta?: InstShareholdingDelta | null;
    }> = [];

    for (const [sym, fullHistory] of this.historyBySymbol.entries()) {
      const history = fullHistory.filter((h) => h.date <= targetDate);
      const latest = history[history.length - 1];
      if (!latest || latest.date !== targetDate || latest.close === null) continue;
      if (!this.isVerifiedMainboardEquity(sym, latest.series)) {
        continue;
      }

      const curRow = this.screenerBySymbol.get(sym);
      const fundPre = this.fundamentalsBySymbol.get(sym);
      const bhavListingDate = history[0]?.date || '';
      const sessionsCount = history.length;
      const rawFirstTradeDate =
        fundPre?.firstTradeDateIso && this.isValidIsoDate(fundPre.firstTradeDateIso)
          ? (fundPre.firstTradeDateIso as string)
          : '';
      const hasRawFirstTrade = Boolean(rawFirstTradeDate);
      const suspiciousClusterDates = this.getSuspiciousIpoClusterDates(targetDate);
      const signedFirstTradeAge = hasRawFirstTrade
        ? this.diffDaysSignedBetween(targetDate, rawFirstTradeDate)
        : null;
      const hasKnownFirstTrade =
        hasRawFirstTrade &&
        signedFirstTradeAge !== null &&
        signedFirstTradeAge >= 0 &&
        !suspiciousClusterDates.has(rawFirstTradeDate) &&
        sessionsCount <= signedFirstTradeAge + 5 &&
        !(bhavListingDate && bhavListingDate < rawFirstTradeDate);
      const listingDate = hasKnownFirstTrade ? rawFirstTradeDate : bhavListingDate;

      const knownFirstTradeAge = hasKnownFirstTrade ? signedFirstTradeAge : null;
      const isRecentBhavIpo = Boolean(
        !sym.endsWith('-RE') &&
          !hasRawFirstTrade &&
          !this.multiYearCsvSymbols.has(sym) &&
          ipoCutoffDate &&
          bhavListingDate >= ipoCutoffDate &&
          sessionsCount <= 15
      );
      const isIpo =
        curRow?.isIpo ??
        Boolean(
          !sym.endsWith('-RE') &&
            !this.multiYearCsvSymbols.has(sym) &&
            ((knownFirstTradeAge !== null && knownFirstTradeAge >= 0 && knownFirstTradeAge <= 365) ||
              isRecentBhavIpo)
        );

      if (isUnknownOrConflictingSeries(latest.series) || isTradeToTradeSeries(latest.series)) {
        continue;
      }
      const seriesTimeline = buildSeriesDeliveryTimeline(history, latest.series, this.getExpectedMarketSessionDates());
      const latestValidatedDelivPer =
        seriesTimeline.find((session) => session.date === targetDate)?.delivPer ?? null;
      const delivSlice = this.computeDeliveryAtSlice(seriesTimeline, targetDate, isIpo);
      if (!isDeliveryABCategory(delivSlice.deliveryCategory)) continue;

      if (!isTradedPriceBar(latest)) continue;
      const turnoverHistory = selectMarketTurnoverRowsForSeries(history, latest.series);
      const avgTurnover20DCr = calculateMarketAlignedAvgTurnover20DCr(
        turnoverHistory,
        turnoverSessionEvidence.marketSessionDates,
        targetDate,
        isIpo,
        20,
        listingDate,
        turnoverSessionEvidence.unavailableSessionDates
      );
      if (avgTurnover20DCr === null || avgTurnover20DCr < 5) continue;

      const rvolHistory = selectMarketVolumeRowsForSeries(history, latest.series);
      const rvol = calculateMarketAlignedLatestRvol(
        rvolHistory,
        this.getExpectedMarketSessionDates(),
        targetDate,
        20
      );
      const rvolBand: RvolBand =
        rvol === null ? 'WAIT_FOR_DATA' : rvol > 1.5 ? 'HIGH' : 'LOW';
      const delivQtyRatio = computeDeliveryQuantityRatio(
        history,
        turnoverSessionEvidence.marketSessionDates,
        targetDate,
        isIpo,
        20,
        listingDate,
        turnoverSessionEvidence.unavailableSessionDates
      );
      if ((delivQtyRatio ?? 0) < 1.2) continue;

      const tradedHistory = this.getTechnicalTradedHistory(history, targetDate, latest.series);
      const closes = tradedHistory.map((d) => d.close as number);
      const ema21Series = closes.length >= 21 ? this.computeEmaSeries(closes, 21) : [];
      const ema21 = ema21Series.length > 0 ? (ema21Series[ema21Series.length - 1] ?? null) : null;
      const aboveEma21 = ema21 !== null ? latest.close > ema21 : null;
      const ema44 = this.computeEmaSeries(closes, 44).at(-1);
      const aboveEma44 = ema44 != null && latest.close > ema44;
      if (!aboveEma44) continue;

      const rsi14 = closes.length >= 15 ? this.computeRsi14(closes, 14) : null;
      const changePct =
        latest.prevClose && latest.prevClose > 0
          ? ((latest.close - latest.prevClose) / latest.prevClose) * 100
          : null;

      const snapshotQuarantine = detectUnadjustedDiscontinuityQuarantine(history, targetDate);
      if (snapshotQuarantine !== null) continue;

      const classified = classifySwingTier({
        avgTurnover20DCr,
        liquidityPass: true,
        deliveryCategory: delivSlice.deliveryCategory,
        series: latest.series,
        isT2tSeries: isTradeToTradeSeries(latest.series),
        maxConsecutiveRolling5dGt60: delivSlice.maxConsecutiveRolling5dGt60,
        dailyGt60Count: delivSlice.dailyGt60Count,
        valid30dCount: delivSlice.valid30dCount,
        isIpo,
        rolling5dGt60Count: delivSlice.rolling5dGt60Count,
        aboveEma44,
        delivQtyRatio,
        rvol,
        rvolBand,
        changePct,
        rsi14,
      });
      if (classified !== 'TIER_1_READY' && classified !== 'TIER_2_ACCUMULATION') continue;
      const swingTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' = classified;

      const resolvedSector =
        resolveVerifiedSectorLabel({
          screenerSector: curRow?.providerSector,
          fundamentalSector: fundPre?.providerSector,
          isIpo,
        }) ?? '';
      out.push({
        symbol: sym,
        companyName: curRow?.companyName || fundPre?.companyName || '',
        sector: resolvedSector,
        isIpo,
        listingDate: curRow?.listingDate || listingDate,
        sessionsCount,
        swingTier,
        closePrice: latest.close,
        changePct,
        rvol,
        delivPer: latestValidatedDelivPer,
        delivQtyRatio,
        rsi14,
        ema21,
        aboveEma21,
        ema44,
        aboveEma44,
        deliveryMean5: delivSlice.deliveryMean5 ?? null,
        aStreak21: delivSlice.aStreak21 ?? null,
        bStreak21: delivSlice.bStreak21 ?? null,
        dailyGt60Count: delivSlice.dailyGt60Count,
        valid30dSessions: delivSlice.valid30dCount,
        avgTurnover20DCr,
        ...resolvePitFields({
          symbol: sym,
          sector: resolvedSector,
          closePrice: latest.close,
          ema21,
          ema44: ema44 ?? null,
        }),
      });
    }

    return out;
  }

  async getSwingRadarSummary(options: {
    macroDashboard?: MacroNewsDashboardResponse;
    capFilter?: MarketCapCategory | 'ALL';
    setupFilter?: SwingRadarSetupType | 'ALL';
    stanceFilter?: SwingRadarActionStance | 'ALL';
    valuationFilter?: SwingRadarValuationFilter;
    rrgQuadrantFilter?: RrgQuadrant | 'ALL';
    weekendCatalystOnly?: boolean;
    segmentFilter?: 'ALL' | 'FNO' | 'N500_CASH';
    nifty500Only?: boolean;
    excludeEventRisk?: boolean;
    searchQuery?: string;
    minTurnoverCr?: number;
    portfolioCapitalInr?: number;
    riskPct?: number;
    maxItems?: number;
    forceRefresh?: boolean;
    enrichNews?: boolean;
    newsFetcher?: (symbol: string, companyName: string, forceRefresh?: boolean) => Promise<unknown>;
  } = {}): Promise<SwingRadarSummary> {
    await this.ensureLoadedAsync();
    const rootDir = this.getRootDir();
    // Always pick up the latest catalysts_cache.json, daily_stock_news_cache.json, and bulk/block deals from disk
    this.loadHistoricalCatalystEventsCache(rootDir);
    const refDateIso = this.latestSessionDate || new Date().toISOString().slice(0, 10);

    const liquidUniverse = selectLiquidSwingUniverse(this.screenerRows, {
      minAvgTurnoverCr: options.minTurnoverCr,
      minClosePrice: 20,
      securityMasterBySymbol: this.nseSecurityMasterBySymbol,
    });
    const eligibleEma21 = liquidUniverse.filter(
      (r) => typeof r.ema21 === 'number' && Number.isFinite(r.ema21) && r.ema21 > 0
    );
    const ema21BreadthPct =
      eligibleEma21.length > 0
        ? Number(
            (
              (eligibleEma21.filter((r) => r.closePrice > (r.ema21 as number)).length /
                eligibleEma21.length) *
              100
            ).toFixed(1)
          )
        : null;
    const overviewSnapshot = this.getOverview();
    const marketSentimentScore = overviewSnapshot.marketSentiment?.score ?? null;
    const weekendAnnouncementsSnapshot = loadCachedMarketAnnouncementsSnapshot(rootDir, {
      asOfDate: refDateIso,
    });
    const bulkFlowBySymbol = new Map<
      string,
      { buyCount: number; sellCount: number; hasMixedChurn: boolean }
    >();
    try {
      const recentDeals = getAllBulkBlockDeals30D({
        days: 7,
        limit: 5000,
        refIso: refDateIso,
      });
      for (const d of recentDeals.deals) {
        if (d.verificationStatus === 'UNVERIFIED') continue;
        const sym = (d.symbol || '').trim().toUpperCase();
        if (!sym) continue;
        const cur = bulkFlowBySymbol.get(sym) ?? {
          buyCount: 0,
          sellCount: 0,
          hasMixedChurn: false,
        };
        if (d.buySell === 'BUY') cur.buyCount += 1;
        else if (d.buySell === 'SELL') cur.sellCount += 1;
        cur.hasMixedChurn = cur.buyCount > 0 && cur.sellCount > 0;
        bulkFlowBySymbol.set(sym, cur);
      }
    } catch {
      // Graceful fallback if bulk deals archive is missing/unreadable
    }

    let macroDashboard =
      options.macroDashboard ??
      (await getOpenMacroAndNewsDashboard({
        allRows: this.screenerRows,
        marketSentimentScore,
        ema21BreadthPct,
        forceRefresh: options.forceRefresh,
      }));

    if (
      !options.macroDashboard &&
      macroDashboard?.regime?.breadth200Dma &&
      macroDashboard.regime.breadth200Dma.ema21BreadthPct === null &&
      ema21BreadthPct !== null
    ) {
      macroDashboard = {
        ...macroDashboard,
        regime: {
          ...macroDashboard.regime,
          breadth200Dma: {
            ...macroDashboard.regime.breadth200Dma,
            ema21BreadthPct,
          },
        },
      };
    }

    const computeWithCurrentCaches = () =>
      computeSwingRadarSummary({
        screenerRows: this.screenerRows,
        fundamentalsBySymbol: this.fundamentalsBySymbol,
        refDateIso,
        macroDashboard,
        options: {
          capFilter: options.capFilter,
          setupFilter: options.setupFilter,
          stanceFilter: options.stanceFilter,
          valuationFilter: options.valuationFilter,
          rrgQuadrantFilter: options.rrgQuadrantFilter,
          weekendCatalystOnly: options.weekendCatalystOnly,
          segmentFilter: options.segmentFilter,
          nifty500Only: options.nifty500Only,
          excludeEventRisk: options.excludeEventRisk,
          searchQuery: options.searchQuery,
          minTurnoverCr: options.minTurnoverCr,
          portfolioCapitalInr: options.portfolioCapitalInr,
          riskPct: options.riskPct,
          maxItems: options.maxItems,
          forceRefresh: options.forceRefresh,
          historyBySymbol: this.historyBySymbol,
          niftyBenchmarkBars: this.niftyBenchmarkBars,
          catalystEventsMap: this.catalystEventsBySymbol,
          newsUrlBySymbol: loadCachedStockNewsUrlsBySymbol(rootDir),
          securityMasterBySymbol: this.nseSecurityMasterBySymbol,
          sectorSentiment: overviewSnapshot.sectorSentiment,
          weekendAnnouncements: weekendAnnouncementsSnapshot,
          bulkFlowBySymbol,
        },
      });

    let summary = computeWithCurrentCaches();

    const shouldEnrichNews =
      options.enrichNews !== false &&
      (!options.macroDashboard || typeof options.newsFetcher === 'function') &&
      (path.resolve(rootDir) === path.resolve(process.cwd()) ||
        typeof options.newsFetcher === 'function');

    if (shouldEnrichNews && summary.items.length > 0) {
      const missingNewsTargets = summary.items
        .filter((item) => (item.catalystsAndAnnouncements?.recentItems?.length ?? 0) === 0)
        .slice(0, 6);

      if (missingNewsTargets.length > 0) {
        const fetcher = options.newsFetcher ?? fetchStockNews;
        const enrichTask = Promise.allSettled(
          missingNewsTargets.map((item) =>
            Promise.race([
              fetcher(item.symbol, item.companyName || item.symbol, false),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
            ])
          )
        ).then(() => {
          this.loadHistoricalCatalystEventsCache(rootDir);
        });

        // Only block the caller on live network news fetches when forceRefresh=true
        // or an explicit test/injected newsFetcher is provided.
        if (options.forceRefresh === true || typeof options.newsFetcher === 'function') {
          await enrichTask;
          summary = computeWithCurrentCaches();
        } else {
          void enrichTask.catch(() => undefined);
        }
      }
    }

    return summary;
  }

  getLiquidSwingUniverse(options: { minAvgTurnoverCr?: number; minClosePrice?: number; maxSymbols?: number; securityMasterBySymbol?: Map<string, NseSecurityMasterRecord>; } = {}) {
    return selectLiquidSwingUniverse(this.screenerRows, {
      securityMasterBySymbol: this.nseSecurityMasterBySymbol,
      ...options,
    });
  }

  isSymbolEligibleForLiquidVault(symbol: string, minTurnoverCr?: number): boolean {
    const sym = (symbol || '').trim().toUpperCase();
    const row = this.screenerBySymbol.get(sym);
    if (!row) return false;
    const liquid = selectLiquidSwingUniverse([row], {
      minAvgTurnoverCr: minTurnoverCr,
      securityMasterBySymbol: this.nseSecurityMasterBySymbol,
    });
    return liquid.length > 0;
  }

  getLiquidSwingVaultTargets(options: { scope?: string; minAvgTurnoverCr?: number; limit?: number; } = {}) {
    const liquid = selectLiquidSwingUniverse(this.screenerRows, {
      minAvgTurnoverCr: options.minAvgTurnoverCr,
      securityMasterBySymbol: this.nseSecurityMasterBySymbol,
    });
    let targets = liquid;
    if (options.scope === 'MISSING_OR_DEEP_PENDING') {
      targets = liquid.filter((row) => {
        const fund = this.fundamentalsBySymbol.get(row.symbol);
        return needsFundamentalRefresh(fund, this.xbrlBySymbol.get(row.symbol) ?? []);
      });
    }
    if (options.limit && options.limit > 0) {
      return targets.slice(0, options.limit).map((r) => r.symbol);
    }
    return targets.map((r) => r.symbol);
  }

  getFundamentalVaultSummary(options: { q?: string; sectorType?: string; status?: string; cap?: string; minTurnoverCr?: number; limit?: number; offset?: number; } = {}) {
    return buildFundamentalVaultSummary({
      rootDir: this.getRootDir(),
      screenerRows: this.screenerRows,
      fundamentalsBySymbol: this.fundamentalsBySymbol,
      refDateIso: this.latestSessionDate || new Date().toISOString().slice(0, 10),
      securityMasterBySymbol: this.nseSecurityMasterBySymbol,
      minAvgTurnoverCr: options.minTurnoverCr,
      sectorTypeFilter: (options.sectorType as any) || 'ALL',
      statusFilter: (options.status as any) || 'ALL',
      capFilter: (options.cap as any) || 'ALL',
      q: options.q,
      limit: options.limit,
      offset: options.offset,
    });
  }

  public getRadarLogbookContext() {
    this.ensureLoaded();
    return {
      historyBySymbol: this.historyBySymbol,
      screenerBySymbol: this.screenerBySymbol,
      fundamentalsBySymbol: this.fundamentalsBySymbol,
      sessionDates: this.sessionDates,
      latestDate: this.latestSessionDate,
    };
  }
}

function computeSeasonality(history: DailyBhavRow[]) {
  const monthReturns: Record<string, number[]> = {
    Jan: [], Feb: [], Mar: [], Apr: [], May: [], Jun: [],
    Jul: [], Aug: [], Sep: [], Oct: [], Nov: [], Dec: [],
  };
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 1; i < history.length; i++) {
    const prev = history[i - 1];
    const curr = history[i];
    if (!curr.date || curr.close === null || prev.close === null || prev.close <= 0) continue;
    const d = new Date(curr.date);
    if (isNaN(d.getTime())) continue;
    const mName = monthNames[d.getMonth()];
    const ret = ((curr.close - prev.close) / prev.close) * 100;
    monthReturns[mName].push(ret);
  }
  const currentMonthName = monthNames[new Date().getMonth()];
  const seasonalityList = monthNames.map((m) => {
    const arr = monthReturns[m];
    const avg = arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    return { month: m, avgReturnPct: Number(avg.toFixed(2)), isPositive: avg >= 0 };
  });
  const currentMonthItem = seasonalityList.find((s) => s.month === currentMonthName);
  const currentMonthNegative = currentMonthItem ? currentMonthItem.avgReturnPct < 0 : false;
  return { seasonalityList, currentMonthNegative };
}

export const nsePipeline = new NsePipelineEngine();

