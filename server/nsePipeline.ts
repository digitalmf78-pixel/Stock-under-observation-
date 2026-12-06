import fs from 'node:fs';
import path from 'node:path';
import { parseBhavDateToIso, parseCsvLine, parseCsvRecords, toNum } from './csvParser.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import {
  auditBhavcopyArchiveContinuity,
  auditBhavcopyArchiveContinuityAsync,
  classifyMarketCap,
  loadLiveFundamentalOverrides,
  toIstDateIso,
  type BhavcopyArchiveAudit,
} from './liveFetcher.ts';
import { loadIndianFundamentalsCache } from './indianFundamentals.ts';
import {
  evaluateTurnaroundTopConfirmation,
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
  calculateMarketAlignedRvolSeries,
  calculateWilderRsiSeries,
  type NumericInput,
} from './technicalIndicators.ts';
import {
  classifySwingTier,
  computeFunnelTierCounts,
  computeSequentialFunnelMetrics,
  isDeliveryABCategory,
  isDelivQtyExpanding,
  isValidatedDeliveryAB,
  resolveValidatedDeliveryCategory,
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
  computeNiftyRelativeStrength,
  getNiftyReturn1mPctForDate,
  type NiftyBenchmarkBar,
} from './niftyRelativeStrength.ts';
import { loadNiftyBenchmarkCache } from './openMacroNewsEngine.ts';
import type {
  AuditFreshnessTier,
  BhavcopyHealthReport,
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
  private latestSessionDate = '';
  private sessionDates: string[] = [];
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
  private xbrlBySymbol = new Map<string, XbrlFiling[]>();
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
  private static readonly MIN_SECTOR_REGIME_SAMPLES = 3;
  private static readonly DEFAULT_SIGNAL_CHECKPOINT_INTERVAL = 500;
  private screenerRows: ScreenerRow[] = [];
  private screenerBySymbol = new Map<string, ScreenerRow>();
  private overviewCache: OverviewData | null = null;
  private multiYearCsvSymbols = new Set<string>();
  private bseScripSymbols = new Set<string>();
  private latestBhavcopySeriesBySymbol = new Map<string, { date: string; series: string }>();
  private seriesConflictBySymbol = new Map<string, { date: string; series: string[] }>();
  private yahooEma200BySymbol = new Map<string, number>();
  private niftyBenchmarkBars: NiftyBenchmarkBar[] = [];
  private warmupPromise: Promise<void> | null = null;
  private reloadPromise: Promise<void> | null = null;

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
    this.screenerRows = [];
    this.screenerBySymbol.clear();
    this.overviewCache = null;
    this.multiYearCsvSymbols.clear();
    this.bseScripSymbols.clear();
    this.latestBhavcopySeriesBySymbol.clear();
    this.seriesConflictBySymbol.clear();
    this.yahooEma200BySymbol.clear();
    this.niftyBenchmarkBars = [];
    this.signalSummaryStats = createEmptySignalSummaryStats();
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
    this.reloadPromise = (async () => {
      try {
        if (this.warmupPromise) {
          await this.warmupPromise.catch(() => undefined);
        }
        this.resetState();
        await this.ensureLoadedAsync();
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
    if (this.reloadPromise) {
      await this.reloadPromise;
      return;
    }
    if (this.refreshFundamentalsPromise) return this.refreshFundamentalsPromise;

    this.refreshFundamentalsPromise = (async () => {
      try {
        const root = this.getRootDir();
        this.fundamentalsBySymbol.clear();
        this.multiYearCsvSymbols.clear();
        this.bseScripSymbols.clear();
        this.xbrlBySymbol.clear();
        this.xbrlTotalCount = 0;

        this.loadThresholds(root);
        this.loadFundamentals(root);
        this.mergeFreeSourceCache(root);
        this.mergeLiveOverrides();
        this.mergeIndianFundamentalsCache();
        this.mergeScreenerShareholding(root);
        this.loadBseScripSymbols(root);
        this.loadXbrlFilings(root);
        await this.yieldToEventLoop();

        const ipoCutoffDate = this.sessionDates.length > 3 ? this.sessionDates[3] : '';
        const nextRows: ScreenerRow[] = [];
        const nextBySymbol = new Map<string, ScreenerRow>();
        let processed = 0;

        for (const [sym, history] of this.historyBySymbol.entries()) {
          const row = this.buildScreenerRowForSymbol(sym, history, ipoCutoffDate);
          if (row) {
            nextRows.push(row);
            nextBySymbol.set(sym, row);
          }
          processed++;
          if (processed % 40 === 0) {
            await this.yieldToEventLoop();
          }
        }

        nextRows.sort((a, b) => (b.rvol ?? -1) - (a.rvol ?? -1));
        this.screenerRows = nextRows;
        this.screenerBySymbol = nextBySymbol;
        this.attachLatestSignalsToScreener();
        this.overviewCache = null;
      } finally {
        this.refreshFundamentalsPromise = null;
      }
    })();

    return this.refreshFundamentalsPromise;
  }

  private loadYahooEma200Cache(root: string): void {
    const file = path.join(root, 'data', 'research', 'bot_yahoo_cache.json');
    if (!fs.existsSync(file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<
        string,
        { bars?: Array<{ close?: number }> }
      >;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [sym, entry] of Object.entries(parsed)) {
        const bars = Array.isArray(entry?.bars) ? entry.bars : [];
        const closes = bars
          .map((b) => (typeof b?.close === 'number' && b.close > 0 ? b.close : null))
          .filter((v): v is number => v !== null);
        if (closes.length >= 200) {
          const ema200Series = this.computeEmaSeries(closes, 200);
          const lastVal = ema200Series[ema200Series.length - 1] ?? null;
          if (lastVal !== null && Number.isFinite(lastVal)) {
            this.yahooEma200BySymbol.set(sym.trim().toUpperCase(), Number(lastVal.toFixed(2)));
          }
        }
      }
    } catch {
      // ignore optional cache read errors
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

  /** Returns the validated NSE trading-session calendar used by delivery-window checks. */
  public getTradingSessionDates(): string[] {
    return [...this.sessionDates];
  }

  public isRecentHistoryComplete(): boolean {
    return this.bhavcopyAudit?.recentHistoryComplete ?? false;
  }

  public getBhavcopyHealthReport(): BhavcopyHealthReport {
    this.ensureLoaded();
    const audit =
      this.bhavcopyAudit ??
      auditBhavcopyArchiveContinuity({
        rootDir: this.getRootDir(),
        referenceIsoDate: this.engineOptions.referenceIsoDate,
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
    const cache = loadNiftyBenchmarkCache(root);
    this.niftyBenchmarkBars = cache?.bars ?? [];
  }

  public getNiftyReturn1mPctForDate(eodDate: string): number | null {
    return getNiftyReturn1mPctForDate({
      bars: this.niftyBenchmarkBars,
      targetDate: eodDate,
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
        const closes = hist
          .filter((b) => b.date <= eodDate && isTradedPriceBar(b))
          .map((b) => b.close as number);
        const niftyRs = computeNiftyRelativeStrength({
          stockCloses: closes,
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
      const closes = hist.filter(isTradedPriceBar).map((d) => d.close as number);
      const niftyReturn1mPct = this.getNiftyReturn1mPctForDate(row.latestDate);
      const niftyRs = computeNiftyRelativeStrength({
        stockCloses: closes,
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

  public async refreshNiftyRelativeStrengthFromCacheAsync(persistUpdatedSessions = true): Promise<{
    updatedSignals: number;
    updatedScreenerRows: number;
  }> {
    const root = this.getRootDir();
    this.loadNiftyBenchmarkCache(root);
    await this.yieldToEventLoop();

    let updatedSignals = 0;
    let dateCount = 0;
    for (const [eodDate, sessionSignals] of this.generatedSignalsByDate.entries()) {
      const niftyReturn1mPct = this.getNiftyReturn1mPctForDate(eodDate);
      if (niftyReturn1mPct !== null) {
        let sessionChanged = false;
        for (const sig of sessionSignals) {
          const hist = this.historyBySymbol.get(sig.symbol);
          if (!hist || hist.length === 0) continue;
          const closes = hist
            .filter((b) => b.date <= eodDate && isTradedPriceBar(b))
            .map((b) => b.close as number);
          const niftyRs = computeNiftyRelativeStrength({
            stockCloses: closes,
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
      dateCount++;
      if (dateCount % 15 === 0) {
        await this.yieldToEventLoop();
      }
    }

    let updatedScreenerRows = 0;
    let rowCount = 0;
    for (const row of this.screenerRows) {
      const hist = this.historyBySymbol.get(row.symbol);
      if (hist && hist.length > 0) {
        const closes = hist.filter(isTradedPriceBar).map((d) => d.close as number);
        const niftyReturn1mPct = this.getNiftyReturn1mPctForDate(row.latestDate);
        const niftyRs = computeNiftyRelativeStrength({
          stockCloses: closes,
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
      rowCount++;
      if (rowCount % 150 === 0) {
        await this.yieldToEventLoop();
      }
    }

    if (updatedSignals > 0) {
      this.rebuildMergedSignalsFromStores();
      this.attachLatestSignalsToScreener();
      await this.evaluateSignalOutcomesAsync();
    } else if (updatedScreenerRows > 0) {
      this.overviewCache = null;
    }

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
    this.loadBseScripSymbols(root);
    this.loadYahooEma200Cache(root);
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
    this.initialized = true;
  }

  public async ensureLoadedAsync(): Promise<void> {
    if (this.initialized) return;
    if (this.warmupPromise) return this.warmupPromise;
    if (this.reloadPromise && !this.warmupPromise) {
      return this.reloadPromise;
    }

    this.warmupPromise = (async () => {
      try {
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
        this.loadBseScripSymbols(root);
        this.loadYahooEma200Cache(root);
        this.loadNiftyBenchmarkCache(root);
        await this.yieldToEventLoop();
        this.loadXbrlFilings(root);
        await this.yieldToEventLoop();
        await this.loadBhavcopiesAndBuildScreenerAsync(root);
        await this.yieldToEventLoop();
        await withFileLock(this.getSignalStatusFilePath(root), async () => {
          await this.loadRawSignalsAsync(root);
          await this.yieldToEventLoop();
          await this.generateSignalsForMissingSessionsAsync();
          if (this.niftyBenchmarkBars.length > 0) {
            await this.refreshNiftyRelativeStrengthFromCacheAsync(true);
          }
        });
        this.attachLatestSignalsToScreener();
        await this.yieldToEventLoop();
        await this.evaluateSignalOutcomesAsync();
        this.initialized = true;
      } finally {
        this.warmupPromise = null;
      }
    })();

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
        (fund.coverage !== 'MISSING' || fund.epsCurr !== null || fund.trailingPE !== null)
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
      priceToBook: null,
      marketCapInr: null,
      enterpriseValueInr: null,
      dividendYieldPct: null,
      promoterHoldingPct: null,
      fiiHoldingPct: null,
      diiHoldingPct: null,
      publicHoldingPct: null,
      epsPrev: null,
      epsCurr: null,
      epsPrevPeriod: '',
      epsCurrPeriod: '',
      epsTtmPrev: null,
      epsTtmCurr: null,
      quarterlyHistory: undefined,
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
      const sym = (r.TckrSymb || '').trim().toUpperCase();
      if (!sym) continue;
      const qPeriods = (r.IncomeQuarterPeriodsAvailable || '')
        .split(';')
        .map((p) => p.trim())
        .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p));
      if (qPeriods.some((p) => p <= '2025-07-01')) {
        this.multiYearCsvSymbols.add(sym);
      }
      const csvSource = (r.Source || '').trim();
      const csvSourceUrl = (r.SourceURL || '').trim();
      const csvIsYahoo =
        isYahooFundamentalSourceLabel(csvSource) || isYahooFundamentalSourceLabel(csvSourceUrl);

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
      const sym = rawSym.trim().toUpperCase();
      const existing = this.fundamentalsBySymbol.get(sym) ?? this.emptyFundamentalProfile(sym);
      const recVerified = this.isVerifiedFundamentalOverride(rec);
      const { bseFilingVerified, bseQuoteMapped } = this.resolveRecordBseProvenance(rec);

      const recBasis: FundamentalReportingBasis = rec.reportingBasis || 'UNKNOWN';
      const existingBasis: FundamentalReportingBasis = existing.reportingBasis || 'UNKNOWN';
      const existingHasVerified = this.hasVerifiedFundamentalSource(existing);
      const basisCompatible =
        !existingHasVerified ||
        recBasis === 'UNKNOWN' ||
        existingBasis === 'UNKNOWN' ||
        recBasis === existingBasis;
      const baseForMetrics = recVerified && !basisCompatible ? this.emptyFundamentalProfile(sym) : existing;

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
      const recIcRaw = this.finiteOrNull(rec.interestCoverage);
      const isSynthetic999 =
        recIcRaw === 999 &&
        validRecDe !== null &&
        validRecDe <= 0.02 &&
        !rec.metricEvidence?.interestCoverage;
      const validRecIc =
        recIcRaw !== null && !isSynthetic999
          ? recIcRaw
          : baseForMetrics.interestCoverage;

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
        revenueGrowthPct:
          this.finiteOrNull(rec.revenueGrowthPct) ?? baseForMetrics.revenueGrowthPct,
        profitGrowthPct:
          this.finiteOrNull(rec.profitGrowthPct) ?? baseForMetrics.profitGrowthPct,
        roePct: this.finiteOrNull(rec.roePct) ?? baseForMetrics.roePct,
        rocePct: this.finiteOrNull(rec.rocePct) ?? baseForMetrics.rocePct,
        debtToEquity: validRecDe !== null && validRecDe >= 0 ? validRecDe : null,
        interestCoverage: validRecIc,
        operatingCashFlowInr:
          this.finiteOrNull(rec.operatingCashFlowInr) ?? baseForMetrics.operatingCashFlowInr,
        freeCashFlowInr:
          this.finiteOrNull(rec.freeCashFlowInr) ?? baseForMetrics.freeCashFlowInr,
        trailingPE: rec.trailingPE ?? baseForMetrics.trailingPE,
        priceToBook: rec.priceToBook ?? baseForMetrics.priceToBook,
        marketCapInr: rec.marketCapInr ?? existing.marketCapInr,
        enterpriseValueInr: rec.enterpriseValueInr ?? baseForMetrics.enterpriseValueInr,
        dividendYieldPct: rec.dividendYieldPct ?? baseForMetrics.dividendYieldPct,
        promoterHoldingPct: rec.promoterHoldingPct ?? existing.promoterHoldingPct,
        epsPrev: rec.epsPrev ?? baseForMetrics.epsPrev,
        epsCurr: rec.epsCurr ?? baseForMetrics.epsCurr,
        epsPrevPeriod: rec.epsPrevPeriod || baseForMetrics.epsPrevPeriod,
        epsCurrPeriod: rec.epsCurrPeriod || baseForMetrics.epsCurrPeriod,
        epsTtmPrev: rec.epsTtmPrev ?? baseForMetrics.epsTtmPrev,
        epsTtmCurr: rec.epsTtmCurr ?? baseForMetrics.epsTtmCurr,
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
        companyName: rec.companyName || existing.companyName,
        instrumentType:
          (rec.instrumentType || '').trim().toUpperCase() || existing.instrumentType,
        metricEvidence:
          rec.metricEvidence || baseForMetrics.metricEvidence
            ? { ...(baseForMetrics.metricEvidence ?? {}), ...(rec.metricEvidence ?? {}) }
            : undefined,
      };
      this.fundamentalsBySymbol.set(sym, this.recomputeChecks(merged));
    }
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
      const baseForMetrics = !basisCompatible ? this.emptyFundamentalProfile(sym) : existing;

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
      const recIcRaw = this.finiteOrNull(rec.interestCoverage);
      const isSynthetic999 =
        recIcRaw === 999 &&
        validRecDe !== null &&
        validRecDe <= 0.02 &&
        !rec.metricEvidence?.interestCoverage;
      const validRecIc =
        recIcRaw !== null && !isSynthetic999
          ? recIcRaw
          : baseForMetrics.interestCoverage;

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
        revenueGrowthPct:
          this.finiteOrNull(rec.revenueGrowthPct) ?? baseForMetrics.revenueGrowthPct,
        profitGrowthPct:
          this.finiteOrNull(rec.profitGrowthPct) ?? baseForMetrics.profitGrowthPct,
        roePct: this.finiteOrNull(rec.roePct) ?? baseForMetrics.roePct,
        rocePct: this.finiteOrNull(rec.rocePct) ?? baseForMetrics.rocePct,
        debtToEquity: validRecDe,
        interestCoverage: validRecIc,
        operatingCashFlowInr:
          this.finiteOrNull(rec.operatingCashFlowInr) ?? baseForMetrics.operatingCashFlowInr,
        freeCashFlowInr:
          this.finiteOrNull(rec.freeCashFlowInr) ?? baseForMetrics.freeCashFlowInr,
        trailingPE: rec.trailingPE ?? baseForMetrics.trailingPE,
        priceToBook: rec.priceToBook ?? baseForMetrics.priceToBook,
        marketCapInr: rec.marketCapInr ?? existing.marketCapInr,
        enterpriseValueInr: rec.enterpriseValueInr ?? baseForMetrics.enterpriseValueInr,
        dividendYieldPct: rec.dividendYieldPct ?? baseForMetrics.dividendYieldPct,
        promoterHoldingPct: rec.promoterHoldingPct ?? existing.promoterHoldingPct,
        fiiHoldingPct: rec.fiiHoldingPct ?? existing.fiiHoldingPct,
        diiHoldingPct: rec.diiHoldingPct ?? existing.diiHoldingPct,
        publicHoldingPct: rec.publicHoldingPct ?? existing.publicHoldingPct,
        epsPrev: rec.epsPrev ?? baseForMetrics.epsPrev,
        epsCurr: rec.epsCurr ?? baseForMetrics.epsCurr,
        epsPrevPeriod: rec.epsPrevPeriod || baseForMetrics.epsPrevPeriod,
        epsCurrPeriod: rec.epsCurrPeriod || baseForMetrics.epsCurrPeriod,
        epsTtmPrev: rec.epsTtmPrev ?? baseForMetrics.epsTtmPrev,
        epsTtmCurr: rec.epsTtmCurr ?? baseForMetrics.epsTtmCurr,
        metricEvidence:
          rec.metricEvidence || baseForMetrics.metricEvidence
            ? { ...(baseForMetrics.metricEvidence ?? {}), ...(rec.metricEvidence ?? {}) }
            : undefined,
      };
      this.fundamentalsBySymbol.set(sym, this.recomputeChecks(merged));
    }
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
    for (const list of this.xbrlBySymbol.values()) {
      list.sort((a, b) => b.publicationDate.localeCompare(a.publicationDate));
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
      return { valid: false, reason: `Session file missing (${sessionPath})` };
    }
    try {
      const stat = fs.statSync(sessionPath);
      if (!stat.isFile() || stat.size === 0) {
        return { valid: false, reason: `Session file empty or not a regular file (${sessionPath})` };
      }
      const raw = fs.readFileSync(sessionPath, 'utf-8');
      if (raw.trim().length === 0) {
        return { valid: false, reason: `Session file blank (${sessionPath})` };
      }
      const parsed: unknown = JSON.parse(raw);
      return this.validateSignalSessionPayloadObject(parsed, eodDate, expectedSignalCount);
    } catch (err) {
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
    atomicWriteJsonSync(
      this.getSignalSessionFilePath(eodDate, root),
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
      for (const f of files) {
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

    await this.yieldToEventLoop();
    const statusFile = this.getSignalStatusFilePath(root);
    const parsedStatusStore = readJsonSafe<{
      sessions: Record<string, SignalSessionProcessingRecord>;
    } | null>(statusFile, null, {
      validate: (p): p is { sessions: Record<string, SignalSessionProcessingRecord> } =>
        this.isValidSignalStatusStore(p),
    });
    if (parsedStatusStore) {
      let statusCount = 0;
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
        statusCount++;
        if (statusCount % 25 === 0) {
          await this.yieldToEventLoop();
        }
      }
    }

    const sessionsDir = this.getSignalSessionsDirPath(root);
    if (fs.existsSync(sessionsDir)) {
      const files = fs
        .readdirSync(sessionsDir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const fileDate = f.slice(0, 10);
        const parsedSession = readJsonSafe<{
          eodDate: string;
          signals: SignalLogEntry[];
        } | null>(path.join(sessionsDir, f), null, {
          validate: (p): p is { eodDate: string; signals: SignalLogEntry[] } =>
            this.validateSignalSessionPayloadObject(p, fileDate).valid,
        });
        if (parsedSession && Array.isArray(parsedSession.signals)) {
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
        if ((i + 1) % 15 === 0) {
          await this.yieldToEventLoop();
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
    if (this.isEtfOrFundSymbol(normalizedSym, fund?.companyName || '', fund)) {
      return false;
    }

    const instType = (fund?.instrumentType || '').trim().toUpperCase();
    if (instType === 'UNKNOWN' || instType === 'SME' || instType === 'SME_IPO' || instType === 'SME_EQUITY') {
      return false;
    }
