import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { nsePipeline } from './server/nsePipeline.ts';
import { aimiStoreRouter } from './server/routes/aimiStoreRoutes.ts';
import { evaluateRiskControls } from './server/riskControls.ts';
import {
  runEcmsGeminiResearch,
  runSearchGroundedMarketResearch,
  runSwingSetupIntelligence,
} from './server/geminiResearch.ts';
import { handleAdvisorChat } from './server/aiAdvisorAgent.ts';
import { loadAgentMemory, updateMemoryFromLogbook } from './server/agentMemoryStore.ts';
import { loadCachedBrainBrief, runSilentBrainCoordinator } from './server/brainCoordinator.ts';
import { getBriefFilePath, hydrateBrainBriefFromSql } from './server/brainCoordinator.ts';
import { shouldAttemptBrainBriefSqlHydration, BRAIN_BRIEF_SQL_HYDRATION_INTERVAL_MS } from './server/brainBriefSqlHydration.ts';
import { hydrateAllAimiStoresFromSql } from './server/aimiSqlHydration.ts';
import { checkSqlHealth, isSqlDatabaseConfigured, type SqlHealthStatus } from './src/db/index.ts';
import { requireAdminRole, requireAuth } from './src/middleware/auth.ts';
import { agentOpsAlert, sanitizeOpsAlertText } from './server/agentOpsAlert.ts';
import { buildAimiOperationalHealthSummary } from './server/agentHealthSummary.ts';
import {
  hydrateScheduleCatchupFromSql,
  runMissedScheduleCatchup,
} from './server/agentScheduleCatchup.ts';
import { withFileLock } from './server/filePersistence.ts';
import { createGracefulShutdown, stopAllSchedulers } from './server/shutdownLifecycle.ts';
import type { SetupIntelligenceLanguage } from './src/utils/setupIntelligence.ts';
import { fetch5YearDividendHistory } from './server/dividendHistoryService.ts';
import {
  auditBhavcopyArchiveContinuity,
  auditBhavcopyArchiveContinuityAsync,
  backfillNseBhavcopiesToMinSessions,
  ensureLiveFundamentalsForSymbol,
  fetchNseBhavcopyForDate,
  getCollectionJobStatus,
  loadNseTradingCalendar,
  parseBhavcopyFilenameDate,
  resolveLatestExpectedEodDate,
  refreshFundamentalsBatch,
  saveSymbolFundamentalsToCache,
  startFullFundamentalCollection,
  syncLatestBhavcopiesCatchup,
} from './server/liveFetcher.ts';
import {
  buildCatalystScreener,
  fetchAndCacheStockCatalysts,
  getAllBulkBlockDeals30D,
  getUniverseQuoteScanStatus,
  getUpcomingResultObservationList,
  getUpcomingResultObservationListAsync,
  resolveActiveRefIso,
  syncNseBulkBlockDeals,
  syncUniverseQuoteCalendarAndIpo,
  syncUpcomingOfficialAnnouncementsBatch,
} from './server/catalystFetcher.ts';
import { runStockDeliveryBacktest } from './server/backtester.ts';
import {
  createTradeJournalEntry,
  deleteTradeJournalEntry,
  listTradeJournalEntries,
  updateTradeJournalEntry,
} from './server/tradeJournalStore.ts';
import {
  buildWatchlistResponse,
  loadWatchlistSymbols,
  removeWatchlistSymbol,
  toggleWatchlistSymbol,
} from './server/watchlistStore.ts';
import {
  DEFAULT_ALLOCATION_CHARGES_BUFFER_RATE,
  getFootprintEligibilityReasons,
  institutionalFootprintStore,
  selectAndAllocateFinalCandidates,
} from './server/institutionalFootprintStore.ts';
import { selectFundamentalRefreshCandidates } from './server/fundamentalRefreshCandidates.ts';
import { isDeliveryABCategory } from './server/funnelClassifier.ts';
import {
  getOpenMacroAndNewsDashboard,
  loadNiftyBenchmarkCache,
  syncNifty50BenchmarkCache,
} from './server/openMacroNewsEngine.ts';
import {
  analyzeStockWithV3Bot,
  recommendStocksWithOpenAnalysis,
  runBotBacktestFramework,
  runDailyBotScanner,
} from './server/swingBotEngine.ts';
import {
  closePaperSellTrade,
  createPaperBuyTrade,
  deletePaperTrade,
  fetchBatchLiveYahooQuotes,
  fetchLiveStockQuoteWithFallback,
  fetchLiveYahooQuote,
  listPaperPortfolioSummary,
  syncPaperTrades,
} from './server/paperTradeStore.ts';
import {
  buildT1T2DailyReport,
  formatT1T2ReportCsv,
  loadT1T2DailySnapshotsReadOnly,
  syncT1T2DailySnapshots,
} from './server/t1T2ReportStore.ts';
import { buildRadarLogbook, dispatchRadarLogbookEntryAlerts } from './server/radarLogbook.ts';
import type { RadarLogbookSourceFilter } from './src/types/trading.ts';
import { fetchStockNews, getCachedStockNewsSync } from './server/stockNewsFetcher.ts';
import { getDefaultAgentFeedPollerStatus, startAgentFeedScheduler, type AgentFeedScheduler } from './server/agentFeedPoller.ts';
import { getDefaultAgentEventConsumerStatus, startAgentEventConsumerScheduler, type AgentEventConsumerScheduler } from './server/agentEventConsumer.ts';
import { getDefaultAgentPriceContextRefreshStatus, startAgentPriceContextRefreshScheduler, type AgentPriceContextRefreshScheduler } from './server/agentPriceContextRefresh.ts';
import { agentCauseAssessmentService } from './server/agentCauseAssessmentService.ts';
import { agentForecastLedger } from './server/agentForecastLedger.ts';
import { agentHistoricalAnalogueService } from './server/agentHistoricalAnalogueService.ts';
import { getDefaultAgentForecastLifecycleStatus, startAgentForecastLifecycleScheduler, type AgentForecastLifecycleScheduler } from './server/agentForecastLifecycleWorker.ts';
import { getDefaultAgentForecastGenerationStatus, startAgentForecastGenerationScheduler, type AgentForecastGenerationScheduler } from './server/agentForecastGenerationWorker.ts';
import {
  evictFundamentalCache,
  getFundamentalServiceHealth,
  getVerifiedFundamentals,
} from './server/services/fundamentalService.ts';
import {
  auditAndQuarantineYahooOverrides,
  fetchScreenerBulkScreenSeed,
  syncOfficialResultCalendarBatch,
  updateVaultSyncMeta,
} from './server/fundamentalVault.ts';
import { validateOfflineXbrlImport } from './server/offlineXbrlValidator.ts';
import { validateOfflineAnnouncementsImport } from './server/offlineAnnouncementsValidator.ts';
import { buildCatalystsDeskFeed } from './server/catalystsDeskFeed.ts';
import { getOfficialUpcomingEventCalendar } from './server/officialEventCalendar.ts';
import {
  fetchCatalystSidecar,
  getCachedCatalystSidecar,
  getTopCatalystSidecarForSymbol,
} from './server/catalystSidecar.ts';
import { getCatalystNewsWithAiSummary } from './server/services/catalystNewsService.ts';
import { adminAuth, assertProductionSecurityConfig } from './server/adminAuth.ts';
import {
  PATTERN_MEMORY_DEFAULT_MAX_ENTRIES_PER_INGEST,
  appendPatternMemoryEntries,
  buildResolvedPatternMemoryFromDiskReadOnly,
  resolvePatternMemoryIngestCutoff,
  getPatternMemorySummaryReadOnly,
  type PatternMemoryEntryInput,
  type PatternMemoryHorizon,
} from './server/patternMemoryShadow.ts';
import { loadFundamentalDeepAttempts, recordFundamentalDeepAttempts, selectFundamentalDeepTargets } from './server/fundamentalDeepQueue.ts';
import { authRateLimiter } from './server/authRateLimiter.ts';
import { dispatchBhavcopyArchiveWorkflow } from './server/githubBhavcopyArchive.ts';
import { scanLiveSwingRadarEmaSignals } from './server/liveEmaCandleTracker.ts';
import { syncGitHubBhavcopyArchiveToLocal } from './server/githubBhavcopyReader.ts';
import {
  getCachedLiveSectorRotationSnapshot,
  getLiveSectorRotationDashboard,
} from './server/services/liveSectorFeedService.ts';
import {
  getMarketAnnouncementsDashboard,
  loadCachedMarketAnnouncementsSnapshot,
} from './server/services/marketAnnouncementFeed.ts';
import { defaultIndianStockDataService } from './server/services/indianStockDataService.ts';
import { getIndianMarketSessionInfo } from './src/utils/swingRadarLivePace.ts';
import {
  partitionAndFormatDailyEodDigest,
  sendDailyEodDigestTelegramAlert,
  type TelegramEodDigestItem,
  type TelegramEodDigestPayload,
  type TelegramEventRiskDigestItem,
} from './server/telegramAlerts.ts';
import {
  computeAvwapProxyMetrics,
  loadPersistedStockBehaviorLedger,
  type StockBehaviorRecord,
} from './server/stockBehaviorLedger.ts';
import {
  computeStructuralInvalidationFloor,
  evaluateAdvisorFilingSignal,
  evaluateSupportBuyGate,
  formatRiskPlanSnippet,
  resolveNseFilingsStatus,
} from './server/aiAdvisorAgent.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './server/corporateActionSeam.ts';
import {
  loadUniverseMembershipSnapshot,
  resolveUniverseMembership,
} from './server/universeMembership.ts';
import {
  selectTopBrokerCallShadowNoteForSymbol,
  type BrokerCallCandidateInput,
} from './server/brokerCallExtractor.ts';
import { computeObservationSnapshot } from './server/brainObservationDNA.ts';
import {
  analyzeBrokerReportText,
  BrokerReportValidationError,
} from './server/brokerReportAnalyzer.ts';
import { isPublishedOnOrBeforeAsOfDate } from './server/shortlistCatalystNormalizer.ts';
import {
  buildShortlistDebatePass,
  type ShortlistDebateCandidateInput,
} from './server/shortlistDebatePass.ts';
import {
  buildSlPostMortemInputFromHistory,
  buildSlPostMortemReport,
  formatSlPostMortemHinglishBlock,
  selectRecentSlPostMortemEvents,
  type SlPostMortemInput,
} from './server/slPostMortemTagger.ts';
import {
  computeTrendTemplateFromHistory,
  evaluateUniverseTrendTemplateReadOnly,
  formatTrendTemplateBriefLine,
  TREND_TEMPLATE_RS_METHOD,
  type UniverseTrendTemplateSummary,
} from './server/trendTemplateShadow.ts';
import { buildSectorRotationSidecarFromSources } from './server/sectorRotationSidecar.ts';
import {
  evaluateCatalystShadowStrategies,
  type CatalystShadowEvaluationReport,
} from './server/catalystShadowEvaluator.ts';
import type { DailyBhavRow, SwingRadarItem, UpcomingResultStockItem } from './src/types/trading.ts';

let memoizedTtUniverse: {
  key: string;
  summary: UniverseTrendTemplateSummary;
  rsScoreBySymbol: Map<string, number>;
} | null = null;

function getMemoizedTrendTemplateUniverse(
  historyBySymbol: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>,
  asOfDate: string | null | undefined
): { summary: UniverseTrendTemplateSummary; rsScoreBySymbol: Map<string, number> } | null {
  if (!historyBySymbol || historyBySymbol.size === 0) return null;
  const niftyBars = loadNiftyBenchmarkCache()?.bars ?? null;
  const niftyLatest = niftyBars && niftyBars.length > 0 ? niftyBars[niftyBars.length - 1].date : 'NONE';
  const cacheKey = `${asOfDate || 'LATEST'}|${historyBySymbol.size}|${niftyLatest}`;
  if (memoizedTtUniverse && memoizedTtUniverse.key === cacheKey) {
    return {
      summary: memoizedTtUniverse.summary,
      rsScoreBySymbol: memoizedTtUniverse.rsScoreBySymbol,
    };
  }
  const { summary, bySymbol } = evaluateUniverseTrendTemplateReadOnly({
    historyBySymbol,
    niftyBars,
    asOfDate: asOfDate || null,
    freshnessStatus: 'EOD_FALLBACK',
    benchmarkHashPinned: Boolean(niftyBars && niftyBars.length > 0),
  });
  const rsScoreBySymbol = new Map<string, number>();
  for (const [sym, tt] of bySymbol.entries()) {
    if (tt.metrics.rsProxyScore !== null) {
      rsScoreBySymbol.set(sym, tt.metrics.rsProxyScore);
    }
  }
  memoizedTtUniverse = { key: cacheKey, summary, rsScoreBySymbol };
  return { summary, rsScoreBySymbol };
}

let memoizedCatalystShadowEval: {
  key: string;
  report: CatalystShadowEvaluationReport;
} | null = null;

function getMemoizedCatalystShadowEvalReadOnly(params: {
  asOfDate: string | null;
  marketRegime: string;
  sidecarSnapshot: ReturnType<typeof getCachedCatalystSidecar>;
  sectorRotationSidecar: ReturnType<typeof buildSectorRotationSidecarFromSources>;
  announcements: NonNullable<ReturnType<typeof loadCachedMarketAnnouncementsSnapshot>>['items'];
  loaded: boolean;
}): CatalystShadowEvaluationReport {
  const ctx = params.loaded ? nsePipeline.getRadarLogbookContext() : null;
  const snapStore = params.loaded ? loadT1T2DailySnapshotsReadOnly() : null;
  const snapDatesCount = snapStore ? Object.keys(snapStore.snapshotsByDate).length : 0;
  const cacheKey = `${params.asOfDate || 'LATEST'}|${params.marketRegime}|${params.sidecarSnapshot.itemsCount}|${params.sidecarSnapshot.warningsCount}|${params.sectorRotationSidecar.sectors.length}|${snapDatesCount}|${ctx?.historyBySymbol?.size ?? 0}`;
  if (memoizedCatalystShadowEval && memoizedCatalystShadowEval.key === cacheKey) {
    return memoizedCatalystShadowEval.report;
  }

  let logbookRows: ReturnType<typeof buildRadarLogbook>['rows'] = [];
  if (params.loaded && ctx && snapStore) {
    const logbook = buildRadarLogbook({
      snapshotsByDate: snapStore.snapshotsByDate,
      swingRadarItems: [],
      historyBySymbol: ctx.historyBySymbol,
      screenerBySymbol: ctx.screenerBySymbol,
      fundamentalsBySymbol: ctx.fundamentalsBySymbol,
      sessionDates: ctx.sessionDates,
      latestDate: ctx.latestDate,
      niftyBars: loadNiftyBenchmarkCache()?.bars,
      windowDays: 21,
      maxWaitSessions: 5,
    });
    logbookRows = logbook.rows;
  }

  const bulkSnapshot = params.loaded
    ? getAllBulkBlockDeals30D({
        days: 30,
        limit: 5000,
        refIso: params.asOfDate || undefined,
      })
    : { deals: [] };

  const report = evaluateCatalystShadowStrategies({
    asOfDate: params.asOfDate,
    logbookRows,
    historyBySymbol: ctx?.historyBySymbol,
    sidecarSnapshot: params.sidecarSnapshot,
    announcements: params.announcements,
    bulkDeals: bulkSnapshot.deals,
    sectorRotationSidecar: params.sectorRotationSidecar,
    marketRegime: params.marketRegime,
  });

  memoizedCatalystShadowEval = { key: cacheKey, report };
  return report;
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function buildFootprintTierDiagnostics(
  rows: ReturnType<typeof nsePipeline.getAllScreenerRows>,
  records: ReturnType<typeof institutionalFootprintStore.runScan>['records'],
  selected: ReturnType<typeof institutionalFootprintStore.runScan>['records'],
  thresholds?: { min20?: number; min60?: number }
) {
  const effMin20 = typeof thresholds?.min20 === 'number' && Number.isFinite(thresholds.min20) ? thresholds.min20 : 10;
  const effMin60 = typeof thresholds?.min60 === 'number' && Number.isFinite(thresholds.min60) ? thresholds.min60 : 5;
  const recordsBySymbol = new Map(records.map((record) => [record.symbol.trim().toUpperCase(), record]));
  const selectedSymbols = new Set(selected.map((record) => record.symbol.trim().toUpperCase()));
  return rows.filter((row) => row.swingTier === 'TIER_1_READY' || row.swingTier === 'TIER_2_ACCUMULATION').map((row) => {
    const symbol = row.symbol.trim().toUpperCase();
    const record = recordsBySymbol.get(symbol);
    const reasons: string[] = [];
    if (!record) {
      reasons.push(`Footprint analysis unavailable: fewer than 21 valid price bars, or strict Footprint liquidity data did not pass (20D median >= ₹${effMin20} Cr and 60D median >= ₹${effMin60} Cr).`);
    } else {
      reasons.push(...getFootprintEligibilityReasons(record));
      if (reasons.length === 0 && !selectedSymbols.has(symbol)) reasons.push('Passed quality gates but could not fit within the remaining ₹1,00,000 portfolio capital (max ₹25,000/slot) or maximum four positions.');
    }
    return { symbol, companyName: row.companyName || symbol, swingTier: row.swingTier, footprintAnalyzed: Boolean(record), score: record?.total100Score ?? null, riskRewardRatio: record?.riskRewardRatio ?? null, bucket: record?.actionableBucket ?? null, reasons: reasons.length ? reasons : ['QUALIFIED - included in Final Selected.'] };
  });
}

let eodDispatchInFlight: Promise<void> | null = null;
let eodDispatchDirty = false;

async function dispatchLatestEodLogbookAlerts(): Promise<void> {
  if (eodDispatchInFlight) {
    eodDispatchDirty = true;
    return eodDispatchInFlight;
  }
  eodDispatchInFlight = (async () => {
    try {
      do {
        eodDispatchDirty = false;
        const snapshotsStore = syncT1T2DailySnapshots();
        const swingRadar = await nsePipeline.getSwingRadarSummary({
          maxItems: 60,
          enrichNews: false,
        });
        const ctx = nsePipeline.getRadarLogbookContext();
        if (!ctx.latestDate) return;
        const result = buildRadarLogbook({
          snapshotsByDate: snapshotsStore.snapshotsByDate,
          swingRadarItems: swingRadar.items,
          historyBySymbol: ctx.historyBySymbol,
          screenerBySymbol: ctx.screenerBySymbol,
          fundamentalsBySymbol: ctx.fundamentalsBySymbol,
          sessionDates: ctx.sessionDates,
          latestDate: ctx.latestDate,
          windowDays: 21,
          maxWaitSessions: 5,
          niftyBars: loadNiftyBenchmarkCache()?.bars,
        });
        await dispatchRadarLogbookEntryAlerts(result.rows, result.summary.windowEndDate);
        await runSilentBrainCoordinator({ force: true, sendTelegram: true }).catch((error) => {
          console.error('[EOD Dispatch] Silent Brain coordinator failed:', error instanceof Error ? error.message : String(error));
        });
      } while (eodDispatchDirty);
    } finally {
      eodDispatchInFlight = null;
    }
  })();
  return eodDispatchInFlight;
}

export function buildDailyEodDigestPayload(params: {
  sessionDate: string;
  marketRegime: string;
  sectorSummary: string;
  swingRadarItems: ReadonlyArray<SwingRadarItem>;
  upcomingResultItems: ReadonlyArray<UpcomingResultStockItem>;
  behaviorLedger?: Readonly<Record<string, StockBehaviorRecord>>;
  historyBySymbol?: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>;
  announcementsSnapshot?: ReturnType<typeof loadCachedMarketAnnouncementsSnapshot>;
  newsItemsBySymbol?: ReadonlyMap<string, ReadonlyArray<BrokerCallCandidateInput>> | null;
}): TelegramEodDigestPayload {
  const sessionDate = (params.sessionDate || '').trim();
  const annSnap = params.announcementsSnapshot ?? null;
  const nseStatus = resolveNseFilingsStatus(annSnap);
  const rawAnnItems = annSnap?.items ?? [];
  const annItems = sessionDate
    ? rawAnnItems.filter((a) =>
        isPublishedOnOrBeforeAsOfDate(a.publishedAtUtc || a.publishedIstLabel, sessionDate)
      )
    : rawAnnItems;
  const membershipSnap = loadUniverseMembershipSnapshot();

  const quarantinedSet = new Set<string>();
  const upcomingBySymbol = new Map<string, UpcomingResultStockItem>();
  const radarBySymbol = new Map<string, SwingRadarItem>();
  for (const r of params.swingRadarItems) {
    const sym = (r?.symbol || '').trim().toUpperCase();
    if (sym && !radarBySymbol.has(sym)) {
      radarBySymbol.set(sym, r);
    }
  }

  for (const up of params.upcomingResultItems) {
    const sym = (up?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const ledgerRec = params.behaviorLedger?.[sym];
    const hist = params.historyBySymbol?.get(sym);
    const hasDiscontinuity =
      Boolean(hist && hist.length > 0 && sessionDate && detectUnadjustedDiscontinuityQuarantine(hist, sessionDate)?.quarantined);
    if (
      ledgerRec?.status === 'QUARANTINED' ||
      ledgerRec?.avwapProxy?.status === 'QUARANTINED' ||
      String(up.avwapProxyState || '').toUpperCase() === 'QUARANTINED' ||
      hasDiscontinuity
    ) {
      quarantinedSet.add(sym);
      continue;
    }
    upcomingBySymbol.set(sym, up);
  }

  const mainItems: TelegramEodDigestItem[] = [];
  for (const item of params.swingRadarItems) {
    const sym = (item?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const ledgerRec = params.behaviorLedger?.[sym];
    const hist = params.historyBySymbol?.get(sym);
    const hasDiscontinuity =
      Boolean(hist && hist.length > 0 && sessionDate && detectUnadjustedDiscontinuityQuarantine(hist, sessionDate)?.quarantined);
    const avwapProxy =
      ledgerRec?.avwapProxy ??
      (hist && hist.length > 0 && sessionDate
        ? computeAvwapProxyMetrics(hist, sessionDate, {
            quarantined: ledgerRec?.status === 'QUARANTINED' || hasDiscontinuity,
          })
        : null);

    if (
      (item as { swingTier?: string }).swingTier === 'QUARANTINED' ||
      (item as { actionStance?: string }).actionStance === 'QUARANTINED' ||
      ledgerRec?.status === 'QUARANTINED' ||
      avwapProxy?.status === 'QUARANTINED' ||
      avwapProxy?.primaryRetestState === 'QUARANTINED' ||
      hasDiscontinuity
    ) {
      quarantinedSet.add(sym);
      continue;
    }

    if (upcomingBySymbol.has(sym)) {
      // Partitioned exclusively into Event Risk section
      continue;
    }

    if (avwapProxy?.primaryRetestState !== 'RETEST_RECLAIM') {
      continue;
    }

    const matchedAnns = annItems.filter((a) => (a.symbol || '').trim().toUpperCase() === sym);
    const filingAssessment = evaluateAdvisorFilingSignal({
      symbol: sym,
      nseAnnouncementsStatus: nseStatus,
      changePct: item.changePct,
      rvol: item.rvol,
      matchedAnnouncements: matchedAnns,
      rawConfidence: item.confidenceScore,
      actionStance: item.actionStance,
    });
    const supportBuyGate = evaluateSupportBuyGate({
      symbol: sym,
      supportBehavior: ledgerRec?.supportBehavior ?? null,
      unverifiedSpike: filingAssessment.unverifiedSpike,
      rawConfidence: item.confidenceScore,
      filingConfidenceCap: filingAssessment.confidenceCap,
    });

    let catalystStatus: TelegramEodDigestItem['catalystStatus'] = 'NONE';
    if (filingAssessment.filingFlag === 'FILINGS_UNAVAILABLE') {
      catalystStatus = 'FILINGS_UNAVAILABLE';
    } else if (filingAssessment.unverifiedSpike) {
      catalystStatus = 'UNVERIFIED_SPIKE';
    } else if (filingAssessment.filingStatus === 'VERIFIED_FILING') {
      catalystStatus = 'FILING_BACKED';
    }

    const capVal = supportBuyGate.confidenceCap;
    const capTier =
      filingAssessment.unverifiedSpike || capVal === 50
        ? 'CAP_50'
        : capVal === 55
          ? 'CAP_55'
          : capVal === 60
            ? 'CAP_60'
            : capVal === 65
              ? 'CAP_65'
              : 'UNCAPPED_OR_65';

    const riskPlanText = formatRiskPlanSnippet({
      avwapProxy,
      supportBuyGate,
      history: hist,
      asOfDate: sessionDate,
    }).replace(/^\s*\|\s*/, '');

    const uInfo = resolveUniverseMembership(sym, sessionDate || null, membershipSnap);
    const useResolvedUniverse =
      Boolean(item.displayLabel) ||
      item.isFno !== undefined ||
      item.universePitStatus !== undefined ||
      uInfo.universeTag === 'NIFTY_500' ||
      uInfo.isFno === true;

    const pitRecentItems = (item.catalystsAndAnnouncements?.recentItems ?? []).filter((ev) =>
      sessionDate ? isPublishedOnOrBeforeAsOfDate(ev.dateIso, sessionDate) : true
    );

    const matchedHeadline =
      matchedAnns[0]?.headline
        ? {
            headline: matchedAnns[0].headline,
            headlineSource: matchedAnns[0].exchange || matchedAnns[0].source,
            headlineDate:
              matchedAnns[0].publishedIstLabel ||
              (matchedAnns[0].publishedAtUtc ? matchedAnns[0].publishedAtUtc.slice(0, 10) : null),
            headlineSentiment: matchedAnns[0].sentiment || null,
          }
        : pitRecentItems[0]?.title
          ? {
              headline: pitRecentItems[0].title,
              headlineSource: pitRecentItems[0].source || null,
              headlineDate: pitRecentItems[0].dateIso || null,
              headlineSentiment: pitRecentItems[0].sentiment || null,
            }
          : {};

    mainItems.push({
      symbol: sym,
      closePrice:
        typeof item.closePrice === 'number' && Number.isFinite(item.closePrice)
          ? item.closePrice
          : 'UNAVAILABLE',
      avwapDistancePct:
        typeof avwapProxy.primaryDistancePct === 'number' && Number.isFinite(avwapProxy.primaryDistancePct)
          ? avwapProxy.primaryDistancePct
          : 'UNAVAILABLE',
      anchorType: avwapProxy.primaryAnchor ?? 'HIGH_RVOL_BRK_2BAR',
      catalystStatus,
      capTier,
      riskPlanText,
      avwapProxyState: avwapProxy.primaryRetestState,
      status: avwapProxy.status,
      ...(typeof item.rvol === 'number' && Number.isFinite(item.rvol) ? { rvol: item.rvol } : {}),
      ...(typeof item.delivPer === 'number' && Number.isFinite(item.delivPer) ? { delivPer: item.delivPer } : {}),
      ...(item.deliveryCategory ? { deliveryCategory: item.deliveryCategory } : {}),
      ...(item.tradePlan && typeof item.tradePlan.entryLow === 'number'
        ? {
            entryLow: item.tradePlan.entryLow,
            entryHigh: item.tradePlan.entryHigh,
            target1: item.tradePlan.target1,
            target2: item.tradePlan.target2,
            riskRewardRatio: item.tradePlan.riskRewardRatio,
            stopLoss: item.tradePlan.stopLoss,
          }
        : {}),
      ...matchedHeadline,
      ...(() => {
        const brokerCallShadow = sessionDate
          ? selectTopBrokerCallShadowNoteForSymbol({
              symbol: sym,
              companyName: item.companyName,
              asOfDate: sessionDate,
              candidates: [
                ...matchedAnns.filter((a) => a.source === 'RSS_NEWS'),
                ...pitRecentItems.map((ev) => ({
                  ...ev,
                  symbol: sym,
                })),
                ...(params.newsItemsBySymbol?.get(sym) ?? []),
              ],
            })
          : null;
        return brokerCallShadow ? { brokerCallShadow } : {};
      })(),
      ...(useResolvedUniverse
        ? {
            displayLabel: item.displayLabel ?? uInfo.displayLabel,
            isFno: item.isFno !== undefined ? item.isFno : uInfo.isFno,
            universePitStatus: item.universePitStatus ?? uInfo.pitStatus,
            expiryWeekReminder: item.expiryWeekReminder ?? uInfo.expiryWeekReminder,
          }
        : {}),
      ...(() => {
        if (!sessionDate) return {};
        const hasBulkOrBlock =
          matchedAnns.some((a) => a.source === 'BULK_BLOCK_CACHE') ||
          item.catalystTag === 'VERIFIED_BULK_BUY' ||
          item.catalystTag === 'VERIFIED_BULK_SELL' ||
          item.catalystTag === 'BULK_MIXED_CHURN';
        const netBulkBuy = item.catalystTag === 'VERIFIED_BULK_BUY';
        const observationDna = computeObservationSnapshot({
          symbol: sym,
          asOfDate: sessionDate,
          bars: hist,
          avwapProxy,
          avwapState: avwapProxy.primaryRetestState,
          ledgerRecord: ledgerRec ?? null,
          rvol: typeof item.rvol === 'number' ? item.rvol : null,
          deliveryPct: typeof item.delivPer === 'number' ? item.delivPer : null,
          hasBulkOrBlock,
          netBulkBuy,
          unverifiedSpike: filingAssessment.unverifiedSpike,
          filingsUnavailable: filingAssessment.filingFlag === 'FILINGS_UNAVAILABLE',
          hasUpcomingResult: false,
          daysToResult: null,
          marketRegime: params.marketRegime,
          isNifty500:
            item.displayLabel !== '[NON-500]' &&
            item.displayLabel !== '[UNVERIFIED]' &&
            (uInfo.universeTag === 'NIFTY_500' || Boolean(item.displayLabel) || uInfo.isFno === true),
          isFno: item.isFno !== undefined ? item.isFno : uInfo.isFno,
          liquidityPass:
            typeof item.avgTurnover20DCr === 'number' ? item.avgTurnover20DCr >= 5 : true,
        });
        return { observationDna };
      })(),
      ...(item.brainDiagnostic?.observationVerdict?.status
        ? { observationStatus: item.brainDiagnostic.observationVerdict.status }
        : {}),
      ...(typeof item.brainDiagnostic?.effectiveConfidenceCap === 'number'
        ? { shadowConfidenceCap: item.brainDiagnostic.effectiveConfidenceCap }
        : {}),
    });
  }

  const eventRiskItems: TelegramEventRiskDigestItem[] = [];
  for (const [sym, up] of upcomingBySymbol.entries()) {
    if (quarantinedSet.has(sym)) continue;
    const ledgerRec = params.behaviorLedger?.[sym];
    const hist = params.historyBySymbol?.get(sym);
    const avwapProxy =
      ledgerRec?.avwapProxy ??
      (hist && hist.length >= 15 && sessionDate
        ? computeAvwapProxyMetrics(hist, sessionDate, {
            quarantined: ledgerRec?.status === 'QUARANTINED',
          })
        : null);

    if (avwapProxy?.status === 'QUARANTINED' || avwapProxy?.primaryRetestState === 'QUARANTINED') {
      quarantinedSet.add(sym);
      continue;
    }

    const daysToResult =
      typeof up.daysToResult === 'number' && Number.isFinite(up.daysToResult)
        ? up.daysToResult
        : null;
    const avwapProxyState = avwapProxy?.primaryRetestState ?? up.avwapProxyState ?? null;
    const catalystStatus = up.catalystStatus ?? 'NONE';
    const activeCapTier = up.activeCapTier || 'CAP_55';
    const radarMatch = radarBySymbol.get(sym);
    const uInfo = resolveUniverseMembership(sym, sessionDate || null, membershipSnap);
    const useResolvedUniverse =
      Boolean(radarMatch?.displayLabel) ||
      radarMatch?.isFno !== undefined ||
      radarMatch?.universePitStatus !== undefined ||
      uInfo.universeTag === 'NIFTY_500' ||
      uInfo.isFno === true;
    const observationStatus =
      radarMatch?.brainDiagnostic?.observationVerdict?.status ??
      (activeCapTier === 'CAP_50' ? 'SHADOW_UNVERIFIED' : null);
    const shadowConfidenceCap =
      typeof radarMatch?.brainDiagnostic?.effectiveConfidenceCap === 'number'
        ? radarMatch.brainDiagnostic.effectiveConfidenceCap
        : activeCapTier === 'CAP_50'
          ? 50
          : null;

    const matchedEvAnn = annItems.find((a) => (a.symbol || '').trim().toUpperCase() === sym);
    eventRiskItems.push({
      symbol: sym,
      daysToResult,
      resultDateStatus: up.resultDateStatus,
      catalystStatus,
      avwapProxyState,
      activeCapTier,
      status: avwapProxy?.status ?? 'OK',
      ...(matchedEvAnn?.headline
        ? {
            headline: matchedEvAnn.headline,
            headlineSource: matchedEvAnn.exchange || matchedEvAnn.source,
            headlineDate:
              matchedEvAnn.publishedIstLabel ||
              (matchedEvAnn.publishedAtUtc ? matchedEvAnn.publishedAtUtc.slice(0, 10) : null),
            headlineSentiment: matchedEvAnn.sentiment || null,
          }
        : {}),
      ...(() => {
        const evRssAnns = annItems.filter(
          (a) => (a.symbol || '').trim().toUpperCase() === sym && a.source === 'RSS_NEWS'
        );
        const brokerCallShadow = sessionDate
          ? selectTopBrokerCallShadowNoteForSymbol({
              symbol: sym,
              companyName: up.companyName || radarMatch?.companyName,
              asOfDate: sessionDate,
              candidates: [
                ...evRssAnns,
                ...(radarMatch?.catalystsAndAnnouncements?.recentItems ?? [])
                  .filter((ev) => (sessionDate ? isPublishedOnOrBeforeAsOfDate(ev.dateIso, sessionDate) : true))
                  .map((ev) => ({
                    ...ev,
                    symbol: sym,
                  })),
                ...(params.newsItemsBySymbol?.get(sym) ?? []),
              ],
            })
          : null;
        return brokerCallShadow ? { brokerCallShadow } : {};
      })(),
      ...(useResolvedUniverse
        ? {
            displayLabel: radarMatch?.displayLabel ?? uInfo.displayLabel,
            isFno: radarMatch?.isFno !== undefined ? radarMatch.isFno : uInfo.isFno,
            universePitStatus: radarMatch?.universePitStatus ?? uInfo.pitStatus,
            expiryWeekReminder: radarMatch?.expiryWeekReminder ?? uInfo.expiryWeekReminder,
          }
        : {}),
      ...(() => {
        if (!sessionDate) return {};
        const evMatchedBulk = annItems.some(
          (a) => (a.symbol || '').trim().toUpperCase() === sym && a.source === 'BULK_BLOCK_CACHE'
        );
        const observationDna = computeObservationSnapshot({
          symbol: sym,
          asOfDate: sessionDate,
          bars: hist,
          avwapProxy,
          avwapState: avwapProxyState,
          ledgerRecord: ledgerRec ?? null,
          rvol: typeof radarMatch?.rvol === 'number' ? radarMatch.rvol : typeof up.rvol === 'number' ? up.rvol : null,
          deliveryPct:
            typeof radarMatch?.delivPer === 'number'
              ? radarMatch.delivPer
              : typeof up.delivPer === 'number'
                ? up.delivPer
                : null,
          hasBulkOrBlock: evMatchedBulk || (typeof up.bulkBlockDealsCount === 'number' && up.bulkBlockDealsCount > 0),
          netBulkBuy: typeof up.bulkBlockNetCr === 'number' ? up.bulkBlockNetCr > 0 : false,
          unverifiedSpike: catalystStatus === 'UNVERIFIED_SPIKE',
          filingsUnavailable: catalystStatus === 'FILINGS_UNAVAILABLE',
          hasUpcomingResult: true,
          daysToResult,
          marketRegime: params.marketRegime,
          isNifty500:
            radarMatch?.displayLabel !== '[NON-500]' &&
            radarMatch?.displayLabel !== '[UNVERIFIED]' &&
            (uInfo.universeTag === 'NIFTY_500' || Boolean(radarMatch?.displayLabel) || uInfo.isFno === true),
          isFno: radarMatch?.isFno !== undefined ? radarMatch.isFno : uInfo.isFno,
          liquidityPass: up.liquidityPass,
        });
        return { observationDna };
      })(),
      ...(observationStatus ? { observationStatus } : {}),
      ...(shadowConfidenceCap !== null ? { shadowConfidenceCap } : {}),
    });
  }

  const debateCandidates: ShortlistDebateCandidateInput[] = mainItems
    .slice(0, 3)
    .map((m) => {
      const sym = m.symbol.trim().toUpperCase();
      const radarMatch = radarBySymbol.get(sym);
      const ledgerRec = params.behaviorLedger?.[sym];
      const hist = params.historyBySymbol?.get(sym);
      const avwap =
        ledgerRec?.avwapProxy ??
        (hist && hist.length > 0 && sessionDate ? computeAvwapProxyMetrics(hist, sessionDate) : null);
      const computedFloor = sessionDate
        ? computeStructuralInvalidationFloor(hist, sessionDate, avwap)
        : null;
      const matchedAnns = annItems
        .filter((a) => (a.symbol || '').trim().toUpperCase() === sym)
        .slice(0, 5);
      const pitRecentItems = (radarMatch?.catalystsAndAnnouncements?.recentItems ?? [])
        .filter((ev) => (sessionDate ? isPublishedOnOrBeforeAsOfDate(ev.dateIso, sessionDate) : true))
        .slice(0, 5);
      const verifiedFilings = [
        ...matchedAnns.map((a) => ({
          headline: a.headline,
          publishedAtUtc: a.publishedAtUtc,
          publishedIstLabel: a.publishedIstLabel,
          source: a.source,
          exchange: a.exchange,
          sentiment: a.sentiment,
        })),
        ...pitRecentItems.map((ev) => ({
          headline: ev.title,
          publishedAtUtc: ev.dateIso,
          publishedIstLabel: ev.dateIso,
          source: ev.source,
          sentiment: ev.sentiment,
        })),
      ];
      return {
        symbol: sym,
        asOfDate: sessionDate || null,
        closePrice: typeof m.closePrice === 'number' ? m.closePrice : null,
        rvol: typeof m.rvol === 'number' ? m.rvol : null,
        delivPer: typeof m.delivPer === 'number' ? m.delivPer : null,
        deliveryCategory: m.deliveryCategory ?? null,
        avwapState: m.avwapProxyState ?? null,
        avwapDistancePct: typeof m.avwapDistancePct === 'number' ? m.avwapDistancePct : null,
        anchorType: m.anchorType ?? null,
        stopLoss: typeof m.stopLoss === 'number' ? m.stopLoss : null,
        invalidationFloor: computedFloor,
        entryLow: typeof m.entryLow === 'number' ? m.entryLow : null,
        entryHigh: typeof m.entryHigh === 'number' ? m.entryHigh : null,
        target1: typeof m.target1 === 'number' ? m.target1 : null,
        target2: typeof m.target2 === 'number' ? m.target2 : null,
        displayLabel: m.displayLabel ?? null,
        isFno: m.isFno ?? null,
        marketRegime: params.marketRegime,
        sectorName: radarMatch?.providerSector ?? null,
        sectorRrgQuadrant: radarMatch?.sectorRrgQuadrant ?? null,
        sectorReturn1mPct: radarMatch?.sectorAvgReturn1mPct ?? null,
        quarantined: Boolean(m.quarantined || quarantinedSet.has(sym)),
        shadowConfidenceCap:
          typeof m.shadowConfidenceCap === 'number' ? m.shadowConfidenceCap : 50,
        filingDataStatus:
          m.catalystStatus === 'FILING_BACKED'
            ? 'VERIFIED_FILING'
            : m.catalystStatus,
        verifiedFilings,
        brokerCallShadow: m.brokerCallShadow ?? null,
        brokerRedFlags: radarMatch?.catalystsAndAnnouncements?.riskWarnings ?? [],
        observationDna: m.observationDna ?? null,
        history: params.historyBySymbol?.get(sym),
        ...(params.historyBySymbol
          ? (() => {
              const ttUni = getMemoizedTrendTemplateUniverse(params.historyBySymbol, sessionDate || null);
              const rsScore = ttUni?.rsScoreBySymbol.get(sym) ?? null;
              return {
                trendTemplate: computeTrendTemplateFromHistory({
                  symbol: sym,
                  asOfDate: sessionDate || null,
                  history: params.historyBySymbol.get(sym),
                  rsProxyScore: rsScore,
                  rsProxyMethod: rsScore !== null ? TREND_TEMPLATE_RS_METHOD : null,
                  freshnessStatus: 'EOD_FALLBACK',
                  benchmarkHashPinned: Boolean(ttUni?.summary.benchmarkLatestDate),
                }),
              };
            })()
          : {}),
      };
    });

  const debatePass =
    debateCandidates.length > 0
      ? buildShortlistDebatePass(debateCandidates, {
          asOfDate: sessionDate || null,
          maxItems: 3,
        })
      : null;

  return {
    sessionDate,
    marketRegime: params.marketRegime,
    sectorSummary: params.sectorSummary,
    items: mainItems,
    eventRiskItems,
    upcomingResultSymbols: Array.from(upcomingBySymbol.keys()),
    quarantinedSymbols: Array.from(quarantinedSet),
    ...(debatePass ? { debatePass } : {}),
  };
}

async function gatherActiveShortlistForAnnouncements() {
  const screenerRows = nsePipeline.getAllScreenerRows();
  const swingRadar = await nsePipeline.getSwingRadarSummary({
    maxItems: 60,
    enrichNews: false,
  });
  const footprintScan = institutionalFootprintStore.runScan(false);
  const snapshotsStore = loadT1T2DailySnapshotsReadOnly();
  const ctx = nsePipeline.getRadarLogbookContext();
  const logbookRows = ctx.latestDate
    ? buildRadarLogbook({
        snapshotsByDate: snapshotsStore.snapshotsByDate,
        swingRadarItems: swingRadar.items,
        historyBySymbol: ctx.historyBySymbol,
        screenerBySymbol: ctx.screenerBySymbol,
        fundamentalsBySymbol: ctx.fundamentalsBySymbol,
        sessionDates: ctx.sessionDates,
        latestDate: ctx.latestDate,
        windowDays: 21,
        maxWaitSessions: 5,
        niftyBars: loadNiftyBenchmarkCache()?.bars,
      }).rows
    : [];

  return {
    screenerRows,
    swingRadarItems: swingRadar.items,
    logbookRows,
    footprintRecords: footprintScan.records,
    asOfDate: nsePipeline.getLatestSessionRefIso() || undefined,
  };
}

export interface ScannerReloadDependencies {
  syncGitHubBhavcopyArchiveToLocal: typeof syncGitHubBhavcopyArchiveToLocal;
  auditBhavcopyArchiveContinuity: typeof auditBhavcopyArchiveContinuity;
  backfillNseBhavcopiesToMinSessions: typeof backfillNseBhavcopiesToMinSessions;
  syncLatestBhavcopiesCatchup: typeof syncLatestBhavcopiesCatchup;
  pipeline: Pick<typeof nsePipeline, 'reloadAsync' | 'getLatestSessionRefIso' | 'getOverview'>;
  syncT1T2DailySnapshots: typeof syncT1T2DailySnapshots;
  syncNseBulkBlockDeals: typeof syncNseBulkBlockDeals;
  dispatchBhavcopyArchiveWorkflow: typeof dispatchBhavcopyArchiveWorkflow;
}

export interface CreateExpressAppOptions {
  skipPipelineWarmup?: boolean;
  serveFrontend?: boolean;
  rootDir?: string;
  /** Test seam. Defaults preserve the production admin-auth middleware. */
  reloadAdminAuth?: express.RequestHandler;
  /** Test seam. Omitted dependencies retain their existing production implementations. */
  reloadDependencies?: Partial<ScannerReloadDependencies>;
  /** Test seam. Defaults preserve production getDefaultAgentForecastLifecycleStatus. */
  getForecastLifecycleStatus?: () => ReturnType<typeof getDefaultAgentForecastLifecycleStatus>;
  /** Test seam. Defaults preserve production checkSqlHealth. */
  checkSqlHealth?: () => Promise<SqlHealthStatus>;
  /** Test seam. Defaults preserve production getDefaultAgentFeedPollerStatus. */
  getFeedPollerStatus?: () => Promise<{ lastCycleStatus?: string; lastCycleCompletedAtUtc?: string | null; lastCycleStartedAtUtc?: string | null }>;
  /** Test seam. Defaults preserve production getDefaultAgentPriceContextRefreshStatus. */
  getPriceContextStatus?: () => Promise<{ lastCycleStatus?: string; lastCycleCompletedAtUtc?: string | null; lastCycleStartedAtUtc?: string | null }>;
  /** Test seam. Defaults preserve production getDefaultAgentForecastGenerationStatus. */
  getForecastGenerationStatus?: () => Promise<{ lastCycleStatus?: string; lastStatus?: string; lastCycleCompletedAtUtc?: string | null; lastAttemptAt?: string | null }>;
  /** Test seam. Defaults preserve production loadCachedBrainBrief metadata lookup. */
  getBrainBriefMeta?: () => { lastUpdatedUtc?: string | null; lastProcessedSessionDate?: string | null; synthesisMode?: string | null } | null;
  /** Test seam. Defaults to the durable SQL-backed Brain brief hydrator. */
  hydrateBrainBrief?: () => Promise<unknown>;
  /** Test seam. Defaults preserve production [requireAuth, requireAdminRole] middleware. */
  runMorningEodAuth?: express.RequestHandler[];
  /** Test seam. Defaults preserve production runMissedScheduleCatchup. */
  runScheduleCatchup?: typeof runMissedScheduleCatchup;
}

function countLocalBhavcopyCsvFiles(rootDir: string): number {
  const deliveryDir = path.join(rootDir, 'data', 'cache', 'delivery');
  try {
    if (!fs.existsSync(deliveryDir)) return 0;
    const entries = fs.readdirSync(deliveryDir);
    let count = 0;
    for (const f of entries) {
      if (/^sec_bhavdata_full_.*\.csv$/i.test(f)) count++;
    }
    return count;
  } catch {
    return 0;
  }
}

export function hasSufficientLocalBhavcopyCache(rootDir: string, minLocalFiles = 180): boolean {
  const dir = path.join(rootDir, 'data', 'cache', 'delivery');
  if (!fs.existsSync(dir)) return false;
  const dates = new Set(fs.readdirSync(dir).map(parseBhavcopyFilenameDate).filter((d): d is string => d !== null));
  const expected = resolveLatestExpectedEodDate(loadNseTradingCalendar(rootDir), dates);
  return dates.size >= minLocalFiles && dates.has(expected);
}

export async function createExpressApp(
  options: CreateExpressAppOptions = {}
): Promise<express.Express> {
  const app = express();
  let brainBriefSqlHydrationLastAttemptAt = 0;
  let brainBriefSqlHydrationInFlight: Promise<void> | null = null;
  const ensureBrainBriefSqlHydrated = async (localLastUpdatedUtc: string): Promise<void> => {
    if (brainBriefSqlHydrationInFlight) {
      await brainBriefSqlHydrationInFlight;
      return;
    }
    const now = Date.now();
    if (!shouldAttemptBrainBriefSqlHydration({
      sqlConfigured: isSqlDatabaseConfigured(),
      localLastUpdatedUtc,
      lastAttemptAt: brainBriefSqlHydrationLastAttemptAt,
      now,
      intervalMs: BRAIN_BRIEF_SQL_HYDRATION_INTERVAL_MS,
    })) return;
    brainBriefSqlHydrationLastAttemptAt = now;
    const hydrate = options.hydrateBrainBrief ?? hydrateBrainBriefFromSql;
    brainBriefSqlHydrationInFlight = Promise.resolve()
      .then(() => hydrate())
      .then(() => undefined)
      .catch((error) => {
        console.warn(`[brainBrief] SQL hydration failed; retaining local brief: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        brainBriefSqlHydrationInFlight = null;
      });
    await brainBriefSqlHydrationInFlight;
  };
  const reloadDependencies: ScannerReloadDependencies = {
    syncGitHubBhavcopyArchiveToLocal,
    auditBhavcopyArchiveContinuity,
    backfillNseBhavcopiesToMinSessions,
    syncLatestBhavcopiesCatchup,
    pipeline: nsePipeline,
    syncT1T2DailySnapshots,
    syncNseBulkBlockDeals,
    dispatchBhavcopyArchiveWorkflow,
    ...options.reloadDependencies,
  };
  const reloadAdminAuth = options.reloadAdminAuth ?? adminAuth.requireAdminAuth;
  const getForecastLifecycleStatus =
    options.getForecastLifecycleStatus ?? getDefaultAgentForecastLifecycleStatus;
  const runMorningEodAuth = options.runMorningEodAuth ?? [requireAuth, requireAdminRole];
  const runScheduleCatchup = options.runScheduleCatchup ?? runMissedScheduleCatchup;
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    const encoding: 'br' | 'gzip' | null = /\bbr\b/i.test(acceptEncoding)
      ? 'br'
      : /\bgzip\b/i.test(acceptEncoding)
        ? 'gzip'
        : null;
    if (!encoding || req.method === 'HEAD') return next();
    const originalSend = res.send.bind(res);
    res.send = ((body?: unknown) => {
      if (
        res.headersSent ||
        res.getHeader('Content-Encoding') ||
        /no-transform/i.test(String(res.getHeader('Cache-Control') ?? ''))
      ) {
        return originalSend(body);
      }
      const contentType = String(res.getHeader('Content-Type') ?? '');
      const isCompressibleType =
        contentType === '' ||
        /\b(json|text|javascript|xml|svg)\b/i.test(contentType);
      if (!isCompressibleType) return originalSend(body);
      let raw: Buffer | null = null;
      if (Buffer.isBuffer(body)) {
        raw = body;
      } else if (typeof body === 'string') {
        raw = Buffer.from(body, 'utf8');
      } else {
        return originalSend(body);
      }
      if (raw.length < 1024) return originalSend(body);
      try {
        const compressed =
          encoding === 'br'
            ? zlib.brotliCompressSync(raw, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
              })
            : zlib.gzipSync(raw, { level: 6 });
        if (compressed.length >= raw.length) return originalSend(body);
        res.vary('Accept-Encoding');
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Content-Length', String(compressed.length));
        return originalSend(compressed);
      } catch {
        return originalSend(body);
      }
    }) as express.Response['send'];
    next();
  });

  let cachedPreInitAudit: {
    checkedAtMs: number;
    audit: Awaited<ReturnType<typeof auditBhavcopyArchiveContinuityAsync>>;
  } | null = null;
  let inFlightPreInitAudit: Promise<
    Awaited<ReturnType<typeof auditBhavcopyArchiveContinuityAsync>>
  > | null = null;

  const getCachedPreInitAudit = async () => {
    const existing = nsePipeline.getCachedBhavcopyAudit();
    if (existing) return existing;
    if (cachedPreInitAudit && Date.now() - cachedPreInitAudit.checkedAtMs < 45_000) {
      return cachedPreInitAudit.audit;
    }
    if (!inFlightPreInitAudit) {
      inFlightPreInitAudit = auditBhavcopyArchiveContinuityAsync({ useValidationCache: true })
        .then((audit) => {
          cachedPreInitAudit = { checkedAtMs: Date.now(), audit };
          return audit;
        })
        .finally(() => {
          inFlightPreInitAudit = null;
        });
    }
    const raced = await Promise.race([
      inFlightPreInitAudit,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
    ]);
    if (raced) return raced;
    if (cachedPreInitAudit) return cachedPreInitAudit.audit;
    const localCount = countLocalBhavcopyCsvFiles(options.rootDir ?? process.cwd());
    return {
      filenameCount: localCount,
      validatedFileCount: localCount,
      expectedTradingSessionCount: localCount,
      missingSessionCount: 0,
      invalidFileCount: 0,
      duplicateFileCount: 0,
      latestValidatedEodDate: '',
      latestExpectedEodDate: '',
      dataContinuityStatus: 'INCOMPLETE_RECENT_HISTORY' as const,
      recentHistoryComplete: false,
      missingSessionDates: [],
      recentMissingSessionDates: [],
      invalidFiles: [],
      duplicateFiles: [],
    };
  };

  // Health endpoint responds immediately even while initial Bhavcopy warmup runs after bind
  app.get('/api/agent/feed-status', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json(await getDefaultAgentFeedPollerStatus());
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.get('/api/agent/consumer-status', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json(await getDefaultAgentEventConsumerStatus());
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.get('/api/agent/price-context-status', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json(await getDefaultAgentPriceContextRefreshStatus());
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.get('/api/agent/forecast-lifecycle-status', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json(getForecastLifecycleStatus());
    } catch (error) {
      return res.status(503).json({ status: 'UNAVAILABLE', error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/agent/forecast-generation-status', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json(await getDefaultAgentForecastGenerationStatus());
    } catch (error) {
      return res.status(503).json({ status: 'UNAVAILABLE', error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/agent/forecast-ledger', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const rawLimit = req.query.limit;
      const rawOffset = req.query.offset;
      const limit = rawLimit === undefined ? 100 : Number(rawLimit);
      const offset = rawOffset === undefined ? 0 : Number(rawOffset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500 ||
          !Number.isInteger(offset) || offset < 0 || offset > 100_000) {
        return res.status(400).json({ error: 'Invalid pagination; limit must be 1-500 and offset 0-100000.' });
      }
      const document = agentForecastLedger.read();
      const generationStatus = await getDefaultAgentForecastGenerationStatus();
      return res.json({
        status: 'AVAILABLE',
        totalEvents: document.events.length,
        revision: document.revision,
        events: document.events.slice(offset, offset + limit),
        probabilityGeneration: generationStatus.scheduler.enabled ? 'ENABLED_SCHEDULED_AND_ON_DEMAND' : 'ENABLED_ON_DEMAND',
        limitations: [
          'Forecast generation runs in bounded batches from the existing read-only Scanner universe; an admin-authenticated request endpoint remains available.',
          'The historical-analogue estimator is experimental and price-only; no empirically calibrated-probability claim is made.',
          'Forecasts are resolved only after the exact requested number of subsequent validated EQ bars matures.',
          'The scheduler runs inside the Node server process; process sleep/restart can pause generation, and filesystem persistence does not prove cross-host or 24/7 durability.',
        ],
      });
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.get('/api/agent/forecast-calibration', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      return res.json({
        status: 'AVAILABLE',
        summaries: agentForecastLedger.calibrationSummaries(),
        limitations: [
          'Calibration summaries include only resolved, non-invalidated, non-superseded forecasts.',
          'Brier scores, expected calibration error, and reliability-bin Wilson intervals are descriptive research diagnostics, not proof of empirical calibration.',
          'Independent sample counts greedily exclude same-symbol forecasts whose forward outcome windows overlap; all resolved forecasts remain visible in aggregate scoring with an explicit overlap count.',
          'Reliability-bin intervals are binomial descriptive intervals and do not adjust for cross-symbol dependence or common market shocks.',
          'Forecast horizons and model versions are never pooled.',
        ],
      });
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.post('/api/agent/forecast-generate', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const symbol = typeof body?.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      const horizon = body?.horizon;
      if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) ||
          typeof horizon !== 'number' ||
          !Number.isInteger(horizon) ||
          ![1, 3, 5, 10, 20].includes(horizon)) {
        return res.status(400).json({ error: 'Provide a valid symbol and numeric horizon (1, 3, 5, 10, or 20).' });
      }
      const result = await agentHistoricalAnalogueService.generateAndRecord(
        symbol,
        horizon as 1 | 3 | 5 | 10 | 20,
      );
      if (result.status !== 'RECORDED') {
        return res.status(422).json(result);
      }
      return res.json(result);
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.get('/api/agent/cause-assessments', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const rawLimit = req.query.limit;
      const rawOffset = req.query.offset;
      const limit = rawLimit === undefined ? 100 : Number(rawLimit);
      const offset = rawOffset === undefined ? 0 : Number(rawOffset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500 ||
          !Number.isInteger(offset) || offset < 0 || offset > 20_000) {
        return res.status(400).json({ error: 'Invalid pagination; limit must be 1-500 and offset 0-20000.' });
      }
      const assessments = await agentCauseAssessmentService.listAssessments(limit, offset);
      return res.json({
        status: 'AVAILABLE',
        count: assessments.length,
        assessments,
        limitations: [
          'Source verification and event-impact direction are not inferred from headlines.',
          'Assessments cannot be elevated beyond CORRELATED_ONLY until verified metadata and confounder evidence are integrated.',
          'Daily EOD price association does not establish intraday ordering or causation.',
        ],
      });
    } catch (err) {
      return res.status(503).json({ error: (err as Error).message, status: 'UNAVAILABLE' });
    }
  });

  app.post('/api/agent/run-morning-eod', ...runMorningEodAuth, async (req, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body))
        ? (req.body as Record<string, unknown>)
        : {};
      const rawWindow = body.window === undefined ? 'AUTO' : body.window;
      if (rawWindow !== 'MORNING' && rawWindow !== 'EOD' && rawWindow !== 'AUTO') {
        return res.status(400).json({ error: 'Invalid window; expected MORNING, EOD, or AUTO.' });
      }
      if (body.force !== undefined && typeof body.force !== 'boolean') {
        return res.status(400).json({ error: 'Invalid force flag; expected boolean.' });
      }
      const result = await runScheduleCatchup({
        window: rawWindow,
        force: body.force === true,
        trigger: 'ADMIN',
      });
      return res.json({
        status: 'OK',
        sessionDateIst: result.sessionDateIst,
        isWeekday: result.isWeekday,
        trigger: result.trigger,
        force: result.force,
        outcomes: result.outcomes,
      });
    } catch (error) {
      const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 180);
      return res.status(503).json({ status: 'UNAVAILABLE', error: safeErr });
    }
  });

  app.get('/api/health', async (_req, res) => {
    const initialized = nsePipeline.isLoaded();
    const [health, opsSummary] = await Promise.all([
      initialized
        ? Promise.resolve(nsePipeline.getBhavcopyHealthReport())
        : (async () => {
            const audit = await getCachedPreInitAudit();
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
          })(),
      buildAimiOperationalHealthSummary({
        checkSql: options.checkSqlHealth ?? checkSqlHealth,
        getFeedPollerStatus: options.getFeedPollerStatus ?? getDefaultAgentFeedPollerStatus,
        getPriceContextStatus:
          options.getPriceContextStatus ?? getDefaultAgentPriceContextRefreshStatus,
        getForecastLifecycleStatus,
        getForecastGenerationStatus:
          options.getForecastGenerationStatus ?? getDefaultAgentForecastGenerationStatus,
        getBrainBriefMeta:
          options.getBrainBriefMeta ??
          (() => {
            const brief = loadCachedBrainBrief();
            if (!brief) return null;
            return {
              lastUpdatedUtc: brief.lastUpdatedUtc,
              lastProcessedSessionDate: brief.lastProcessedSessionDate,
              synthesisMode: brief.synthesisMode,
            };
          }),
      }),
    ]);
    res.json({
      status: 'ok',
      warmingUp: !initialized,
      startup: nsePipeline.getStartupProgress(),
      sql: opsSummary.sql,
      aimiWorkers: opsSummary.aimiWorkers,
      sessionsLoaded: health.validatedFileCount,
      minRequiredSessions: 200,
      meetsMinSessions: health.validatedFileCount >= 200,
      filenameCount: health.filenameCount,
      validatedFileCount: health.validatedFileCount,
      expectedTradingSessionCount: health.expectedTradingSessionCount,
      missingSessionCount: health.missingSessionCount,
      invalidFileCount: health.invalidFileCount,
      duplicateFileCount: health.duplicateFileCount,
      latestValidatedEodDate: health.latestValidatedEodDate,
      latestExpectedEodDate: health.latestExpectedEodDate,
      dataContinuityStatus: health.dataContinuityStatus,
      recentHistoryComplete: health.recentHistoryComplete,
      missingSessionDates: health.missingSessionDates,
      recentMissingSessionDates: health.recentMissingSessionDates,
      invalidFiles: health.invalidFiles,
      duplicateFiles: health.duplicateFiles,
    });
  });

  // Admin Auth status & passcode unlock endpoints (in-memory Bearer token; never exposes secrets)
  app.get('/api/auth/status', (req, res) => {
    res.json(adminAuth.getStatus(req));
  });

  app.post('/api/auth/setup', authRateLimiter.setupRateLimiter, (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const setupToken =
      typeof req.body?.setupToken === 'string'
        ? req.body.setupToken
        : typeof req.headers['x-admin-setup-token'] === 'string'
          ? req.headers['x-admin-setup-token']
          : undefined;
    const result = adminAuth.claimFirstPasscode(passcode, { setupToken });
    if (!result.ok || !result.token) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(result.statusCode).json({
      token: result.token,
      ...adminAuth.getStatus({ headers: { authorization: `Bearer ${result.token}` } }),
    });
  });

  app.post('/api/auth/login', authRateLimiter.loginRateLimiter, (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const result = adminAuth.loginWithPasscode(passcode);
    const clientIp = authRateLimiter.getClientIp(req);
    if (!result.ok || !result.token) {
      authRateLimiter.recordFailedLogin(clientIp);
      return res.status(result.statusCode).json({ error: result.error });
    }
    authRateLimiter.recordSuccessfulLogin(clientIp);
    return res.status(result.statusCode).json({
      token: result.token,
      ...adminAuth.getStatus({ headers: { authorization: `Bearer ${result.token}` } }),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    adminAuth.revokeToken(req);
    res.json({ ok: true });
  });

  if (!options.skipPipelineWarmup) {
    let sharedWarmupTask: Promise<void> | null = null;
    // Ensure initial requests kick off warmup cleanly once and fail fast with 503 warmingUp
    // instead of hanging browser connections during cold starts.
    app.use('/api', async (req, res, next) => {
      if (req.path === '/health' || req.path.startsWith('/auth/') || (req.method === 'POST' && req.path === '/risk/calculate')) {
        return next();
      }
      if (nsePipeline.isLoaded()) {
        return next();
      }
      try {
        const rootDir = options.rootDir ?? process.cwd();
        if (!sharedWarmupTask) {
          sharedWarmupTask = (async () => {
            // Hydrate from GitHub archive up front only when local Bhavcopy cache is sparse/missing;
            // otherwise load local cache immediately and reconcile GitHub in background sync.
            if (!hasSufficientLocalBhavcopyCache(rootDir)) {
              await syncGitHubBhavcopyArchiveToLocal({ rootDir });
            }
            await nsePipeline.ensureLoadedAsync();
          })().finally(() => {
            sharedWarmupTask = null;
          });
        }
        await Promise.race([
          sharedWarmupTask,
          new Promise<void>((resolve) => setTimeout(resolve, 400)),
        ]);
        if (nsePipeline.isLoaded()) {
          return next();
        }
        return res
          .status(503)
          .set('Retry-After', '2')
          .json({
            error: 'NSE Bhavcopy & V8 pipeline is warming up. Retrying automatically...',
            warmingUp: true,
          });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });
  }

  // V8 Pipeline Overview & Funnel
  app.get('/api/overview', (_req, res) => {
    try {
      res.json(nsePipeline.getOverview());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live Sectoral Indices + Live Universe Breadth & Volume Pace Rotation
  app.get('/api/sector-rotation/live', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      await nsePipeline.ensureLoadedAsync();
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const overview = nsePipeline.getOverview();
      const dashboard = await getLiveSectorRotationDashboard({
        sectorSentiment: overview.sectorSentiment,
        screenerRows: nsePipeline.getAllScreenerRows(),
        forceRefresh,
      });
      res.json(dashboard);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Market-Wide Weekend & Live Announcements Feed (Shortlist-Gated NSE -> Bulk/Block -> Curated RSS Fallback)
  app.get('/api/market-announcements', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      await nsePipeline.ensureLoadedAsync();
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const shortlistContext = await gatherActiveShortlistForAnnouncements();
      const dashboard = await getMarketAnnouncementsDashboard({
        ...shortlistContext,
        forceRefresh,
      });
      res.json(dashboard);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Offline announcements staging validation & diff endpoint (Strictly read-only)
  app.get('/api/announcements/offline-validate', adminAuth.requireAdminAuth, (_req, res) => {
    try {
      const result = validateOfflineAnnouncementsImport();
      const { acceptedRows: _acceptedRows, ...publicResult } = result;
      return res.json(publicResult);
    } catch (err: any) {
      return res.status(500).json({
        status: 'MISSING_OR_INVALID',
        error: err?.message || 'Internal validation error',
      });
    }
  });

  app.post('/api/fundamentals/thresholds', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const updated = nsePipeline.updateThresholds(process.cwd(), req.body);
      res.json({ success: true, thresholds: updated });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // IPO Sentiment & Analysis (<1 Year Cohort)
  app.get('/api/ipo/overview', (_req, res) => {
    try {
      res.json(nsePipeline.getIpoOverview());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Separate diagnostic view for BE/BZ Trade-to-Trade securities; never feeds EQ selection.
  app.get('/api/t2t-watch', (_req, res) => {
    try {
      res.json(nsePipeline.getT2TExclusionWatch());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Delivery A/B, RVOL, Liquidity, Fundamental & Swing Tier Screener (streaming chunked JSON / NDJSON)
  app.get('/api/screener', async (req, res) => {
    let clientClosed = false;
    const onClose = () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    };
    res.on('close', onClose);
    try {
      const parsedLimit =
        typeof req.query.limit === 'string' && req.query.limit.trim() !== ''
          ? Number(req.query.limit)
          : undefined;
      const parsedOffset =
        typeof req.query.offset === 'string' && req.query.offset.trim() !== ''
          ? Number(req.query.offset)
          : undefined;
      const prepared = nsePipeline.prepareScreenerQuery({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        sector: typeof req.query.sector === 'string' ? req.query.sector : undefined,
        delivery: typeof req.query.delivery === 'string' ? req.query.delivery : undefined,
        rvol: typeof req.query.rvol === 'string' ? req.query.rvol : undefined,
        liquidity: typeof req.query.liquidity === 'string' ? req.query.liquidity : undefined,
        fundamental: typeof req.query.fundamental === 'string' ? req.query.fundamental : undefined,
        freshness: typeof req.query.freshness === 'string' ? req.query.freshness : undefined,
        swingTier: typeof req.query.swingTier === 'string' ? req.query.swingTier : undefined,
        uTurn: typeof req.query.uTurn === 'string' ? req.query.uTurn : undefined,
        cap: typeof req.query.cap === 'string' ? req.query.cap : undefined,
        emaCross: typeof req.query.emaCross === 'string' ? req.query.emaCross : undefined,
        upcomingResults:
          req.query.upcomingResults === '1' || req.query.upcomingResults === 'true',
        rrgQuadrant: typeof req.query.rrgQuadrant === 'string' ? req.query.rrgQuadrant : undefined,
        weekendCatalystOnly:
          req.query.weekendCatalystOnly === '1' || req.query.weekendCatalystOnly === 'true',
        symbols:
          req.query.watchlistOnly === '1' || req.query.watchlistOnly === 'true'
            ? loadWatchlistSymbols().join(',') || '__NONE__'
            : typeof req.query.symbols === 'string'
              ? req.query.symbols
              : undefined,
        sort: typeof req.query.sort === 'string' ? req.query.sort : undefined,
        dir: typeof req.query.dir === 'string' ? req.query.dir : undefined,
        limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
        offset: Number.isFinite(parsedOffset) ? parsedOffset : undefined,
      });

      const audit = nsePipeline.getCachedBhavcopyAudit();
      const recentHistoryComplete = audit?.recentHistoryComplete ?? false;
      const recentMissingSessionDates = audit?.recentMissingSessionDates ?? [];
      const slim =
        req.query.slim === '1' ||
        req.query.slim === 'true' ||
        String(req.query.fields || '').toLowerCase() === 'slim';
      const isNdjson =
        String(req.query.format || '').toLowerCase() === 'ndjson' ||
        /\bapplication\/x-ndjson\b/i.test(String(req.headers.accept || ''));

      const writeChunk = async (chunk: string): Promise<boolean> => {
        if (clientClosed || res.destroyed || res.writableEnded) return false;
        const ok = res.write(chunk);
        if (!ok && !clientClosed && !res.destroyed) {
          await new Promise<void>((resolve) => {
            const cleanup = () => {
              res.off('drain', onDrain);
              res.off('close', onDrain);
              resolve();
            };
            const onDrain = () => cleanup();
            res.once('drain', onDrain);
            res.once('close', onDrain);
          });
        }
        return !clientClosed && !res.destroyed;
      };

      res.status(200);
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.setHeader(
        'Content-Type',
        isNdjson ? 'application/x-ndjson; charset=utf-8' : 'application/json; charset=utf-8'
      );

      const CHUNK_SIZE = 64;
      const { total, rowsWindow, offset, limit, latestDate, rotationLookup } = prepared;

      if (isNdjson) {
        const metaLine = JSON.stringify({
          type: 'meta',
          total,
          latestDate,
          limit,
          offset,
          slim,
          recentHistoryComplete,
          recentMissingSessionDates,
        });
        if (!(await writeChunk(metaLine + '\n'))) return;
        for (let i = 0; i < rowsWindow.length; i += CHUNK_SIZE) {
          let chunkStr = '';
          const end = Math.min(rowsWindow.length, i + CHUNK_SIZE);
          for (let j = i; j < end; j++) {
            const projected = nsePipeline.projectScreenerRow(rowsWindow[j], rotationLookup, slim);
            chunkStr += JSON.stringify(projected) + '\n';
          }
          if (!(await writeChunk(chunkStr))) return;
          if (end < rowsWindow.length && rowsWindow.length > 256) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
      } else {
        const headerPrefix =
          `{"total":${total}` +
          `,"latestDate":${JSON.stringify(latestDate)}` +
          `,"limit":${limit}` +
          `,"offset":${offset}` +
          `,"slim":${slim ? 'true' : 'false'}` +
          `,"recentHistoryComplete":${recentHistoryComplete ? 'true' : 'false'}` +
          `,"recentMissingSessionDates":${JSON.stringify(recentMissingSessionDates)}` +
          `,"rows":[`;
        if (!(await writeChunk(headerPrefix))) return;

        for (let i = 0; i < rowsWindow.length; i += CHUNK_SIZE) {
          let chunkStr = '';
          const end = Math.min(rowsWindow.length, i + CHUNK_SIZE);
          for (let j = i; j < end; j++) {
            const projected = nsePipeline.projectScreenerRow(rowsWindow[j], rotationLookup, slim);
            chunkStr += (j === 0 ? '' : ',') + JSON.stringify(projected);
          }
          if (!(await writeChunk(chunkStr))) return;
          if (end < rowsWindow.length && rowsWindow.length > 256) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
        if (!(await writeChunk(']}'))) return;
      }

      if (!clientClosed && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: (err as Error).message });
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      res.off('close', onClose);
    }
  });

  // Fast Stock Symbol + Company Name Autocomplete Suggestions
  app.get('/api/stocks/suggest', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
      const limit = Number.isFinite(rawLimit)
        ? Math.min(25, Math.max(1, Math.floor(rawLimit)))
        : 10;
      const allowEmpty = req.query.allowEmpty === '1' || req.query.allowEmpty === 'true';
      const excludeParam = typeof req.query.exclude === 'string' ? req.query.exclude : '';
      const excludeSymbols = excludeParam
        ? excludeParam
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
        : undefined;
      const suggestions = nsePipeline.searchStockSuggestions(q, limit, {
        allowEmpty,
        excludeSymbols,
      });
      res.json({ query: q, suggestions });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Phase 3: Unified "My Swing Radar" (Market Regime + Geopolitical Matrix + Strong Fundamental Gate + 3 Setups + Trade Plans)
  app.get('/api/swing-radar', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const audit = nsePipeline.getCachedBhavcopyAudit();
      if (!audit?.recentHistoryComplete) {
        const missing = audit?.recentMissingSessionDates.join(', ');
        return res.status(409).json({
          status: 'WAIT_FOR_DATA',
          error: 'WAIT_FOR_DATA · Radar setups are unavailable until recent Bhavcopy history is complete.' +
            (missing ? ' Missing sessions: ' + missing : ''),
        });
      }
      const cap = typeof req.query.cap === 'string' ? req.query.cap.toUpperCase() : 'ALL';
      const setup = typeof req.query.setup === 'string' ? req.query.setup.toUpperCase() : 'ALL';
      const stance = typeof req.query.stance === 'string' ? req.query.stance.toUpperCase() : 'ALL';
      const valuation = typeof req.query.valuation === 'string' ? req.query.valuation.toUpperCase() : 'ALL';
      const searchQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const minTurnoverNum = Number(req.query.minTurnoverCr);
      const minTurnoverCr =
        Number.isFinite(minTurnoverNum) && minTurnoverNum > 0 ? minTurnoverNum : undefined;
      const capitalNum = Number(req.query.capital);
      const portfolioCapitalInr =
        Number.isFinite(capitalNum) && capitalNum > 0 ? capitalNum : undefined;
      const riskPctNum = Number(req.query.riskPct);
      const riskPct =
        Number.isFinite(riskPctNum) && riskPctNum > 0 ? riskPctNum : undefined;
      const limitNum = Number(req.query.limit);
      const maxItems =
        Number.isFinite(limitNum) && limitNum > 0
          ? Math.min(100, Math.max(1, Math.floor(limitNum)))
          : 30;

      const rrgQuadrant =
        typeof req.query.rrgQuadrant === 'string' ? req.query.rrgQuadrant.toUpperCase() : 'ALL';
      const weekendCatalystOnly =
        req.query.weekendCatalystOnly === '1' || req.query.weekendCatalystOnly === 'true';
      const segmentRaw =
        typeof req.query.segment === 'string' ? req.query.segment.toUpperCase() : 'ALL';
      const segmentFilter: 'ALL' | 'FNO' | 'N500_CASH' =
        segmentRaw === 'FNO' || segmentRaw === 'N500_CASH' ? segmentRaw : 'ALL';

      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

      const summary = await nsePipeline.getSwingRadarSummary({
        capFilter: cap === 'LARGE_CAP' || cap === 'MID_CAP' || cap === 'SMALL_CAP' ? cap : 'ALL',
        setupFilter:
          setup === 'U_TURN_BOTTOM' ||
          setup === 'PULLBACK_IN_UPTREND' ||
          setup === 'TIGHT_BASE_BREAKOUT'
            ? setup
            : 'ALL',
        stanceFilter:
          stance === 'BUY_IN_ZONE' ||
          stance === 'WAIT_PULLBACK' ||
          stance === 'DO_NOT_CHASE' ||
          stance === 'AVOID_RESULT_RISK' ||
          stance === 'RED_FLAG_BLOCKED'
            ? stance
            : 'ALL',
        valuationFilter:
          valuation === 'HYBRID_BOTTOM' ||
          valuation === 'DEEP_VALUE' ||
          valuation === 'SAFE_VALUATION'
            ? valuation
            : 'ALL',
        rrgQuadrantFilter:
          rrgQuadrant === 'LEADING' ||
          rrgQuadrant === 'WEAKENING' ||
          rrgQuadrant === 'LAGGING' ||
          rrgQuadrant === 'IMPROVING'
            ? rrgQuadrant
            : 'ALL',
        weekendCatalystOnly,
        segmentFilter,
        searchQuery: searchQuery || undefined,
        minTurnoverCr,
        portfolioCapitalInr,
        riskPct,
        maxItems,
        forceRefresh,
      });

      return res.json(summary);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live EMA 21 & EMA 44 Candle Cross & Retest Tracker (Zero-Junk My Swing Radar Universe Only)
  app.get('/api/swing-radar/live-ema-tracker', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      await nsePipeline.ensureLoadedAsync();
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const trackedParam = typeof req.query.tracked === 'string' ? req.query.tracked : '';
      const trackedSymbols = trackedParam
        ? trackedParam
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
        : [];

      const rawSectorMode = typeof req.query.sectorMode === 'string' ? req.query.sectorMode.trim().toUpperCase() : 'ALL';
      const sectorFilterMode =
        rawSectorMode === 'BULLISH_ONLY' || rawSectorMode === 'LEADING_ONLY' ? rawSectorMode : 'ALL';
      const sectorName = typeof req.query.sector === 'string' && req.query.sector.trim() ? req.query.sector.trim() : null;

      const result = await scanLiveSwingRadarEmaSignals({
        marketSessionDates: nsePipeline.getTradingSessionDates(),
        historyForSymbol: symbol => nsePipeline.getHistoryForSymbol(symbol),
        screenerRows: nsePipeline.getAllScreenerRows(),
        fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
        sectorSentiment: nsePipeline.getOverview().sectorSentiment,
        trackedSymbols,
        sectorFilterMode,
        sectorName,
        forceRefresh,
        maxCandidates: 30,
      });

      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Institutional Footprint Swing Trading Engine Scan
  const requireAdminOnFootprintScanOrCustomThresholds: express.RequestHandler = (req, res, next) => {
    const min20Raw = req.query?.min20;
    const min60Raw = req.query?.min60;
    const hasCustomMin20 = min20Raw !== undefined && Number(min20Raw) !== 10;
    const hasCustomMin60 = min60Raw !== undefined && Number(min60Raw) !== 5;
    if (hasCustomMin20 || hasCustomMin60) {
      adminAuth.requireAdminAuth(req, res, next);
      return;
    }
    adminAuth.requireAdminOnRefresh(req, res, next);
  };

  app.get('/api/institutional-footprint/scan', requireAdminOnFootprintScanOrCustomThresholds, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const min20 = req.query.min20 === undefined ? undefined : Number(req.query.min20);
      const min60 = req.query.min60 === undefined ? undefined : Number(req.query.min60);
      if (min20 !== undefined && (!Number.isFinite(min20) || min20 < 5 || min20 > 50)) {
        res.status(400).json({ error: 'min20 must be a finite value between 5 and 50 Cr.' });
        return;
      }
      if (min60 !== undefined && (!Number.isFinite(min60) || min60 < 5 || min60 > 30)) {
        res.status(400).json({ error: 'min60 must be a finite value between 5 and 30 Cr.' });
        return;
      }
      const detailParam = String(req.query.detail ?? '').trim().toLowerCase();
      const symbolParam = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const rawLimit = req.query.limit === undefined ? undefined : Number(req.query.limit);
      const rawOffset = req.query.offset === undefined ? undefined : Number(req.query.offset);
      if (rawLimit !== undefined && (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 1000)) {
        res.status(400).json({ error: 'limit must be an integer between 1 and 1000.' });
        return;
      }
      if (rawOffset !== undefined && (!Number.isInteger(rawOffset) || rawOffset < 0)) {
        res.status(400).json({ error: 'offset must be a non-negative integer.' });
        return;
      }
      const isAdmin = adminAuth.getStatus(req).authenticated;
      const scanResult = await institutionalFootprintStore.runScanAsync(forceRefresh, { min20, min60 });
      const screenerRows = nsePipeline.getAllScreenerRows();
      const tierBySymbol = new Map(
        screenerRows.map((row) => [row.symbol.trim().toUpperCase(), row.swingTier])
      );
      const attachTier = (record: (typeof scanResult.records)[number]) => ({
        ...record,
        swingTier: tierBySymbol.get(record.symbol.trim().toUpperCase()) ?? 'NONE' as const,
      });
      // Apply every allocation gate (including T1/T2 screener tier, strict A_ONLY/A_AND_B delivery,
      // and COMPLETE >=8/10 official fundamentals) before ranking and capital allocation.
      const eligibleTierRecords = scanResult.records
        .filter((record) => {
          const tier = tierBySymbol.get(record.symbol.trim().toUpperCase());
          return tier === 'TIER_1_READY' || tier === 'TIER_2_ACCUMULATION';
        })
        .map(attachTier);
      const selectedFinalCandidatesFull = selectAndAllocateFinalCandidates(eligibleTierRecords).map(
        attachTier
      );
      const tierDiagnostics = buildFootprintTierDiagnostics(screenerRows, scanResult.records, selectedFinalCandidatesFull, { min20, min60 });
      const compactField = <T,>(field: { value: T; provenance?: string } | undefined) =>
        field === undefined ? undefined : { value: field.value, provenance: field.provenance };
      const compactFootprintRecord = (record: ReturnType<typeof attachTier>) => ({
        symbol: record.symbol,
        companyName: record.companyName,
        sector: record.sector ?? null,
        eodDate: record.eodDate,
        swingTier: record.swingTier,
        actionableBucket: record.actionableBucket,
        total100Score: record.total100Score,
        subScores: record.subScores,
        deliveryEligibility: record.deliveryEligibility,
        liquidity: {
          medianTurnover20DCr: compactField(record.liquidity.medianTurnover20DCr),
          medianTurnover60DCr: compactField(record.liquidity.medianTurnover60DCr),
          liquidityScore: compactField(record.liquidity.liquidityScore),
          rationale: record.liquidity.rationale || '',
        },
        riskFundamentals: {
          fundamentalCoverage: compactField(record.riskFundamentals.fundamentalCoverage),
          roe: compactField(record.riskFundamentals.roe),
          roce: compactField(record.riskFundamentals.roce),
          debtToEquity: compactField(record.riskFundamentals.debtToEquity),
          interestCoverage: compactField(record.riskFundamentals.interestCoverage),
          operatingCashFlowPositive: compactField(record.riskFundamentals.operatingCashFlowPositive),
          reportingPeriod: compactField(record.riskFundamentals.reportingPeriod),
          activeWarnings: compactField(record.riskFundamentals.activeWarnings),
          vetoTriggered: compactField(record.riskFundamentals.vetoTriggered),
          vetoReason: compactField(record.riskFundamentals.vetoReason),
          rationale: record.riskFundamentals.rationale || '',
        },
        relativeStrength: {
          niftyRelativeStrengthPct: compactField(record.relativeStrength.niftyRelativeStrengthPct),
          sectorRelativeStrengthPct: compactField(record.relativeStrength.sectorRelativeStrengthPct),
          rationale: record.relativeStrength.rationale || '',
        },
        bigPlayerEvidence: {
          bulkBlockDealsCount: compactField(record.bigPlayerEvidence.bulkBlockDealsCount),
          netDisclosedDealValueCr: compactField(record.bigPlayerEvidence.netDisclosedDealValueCr),
          fnoStatus: compactField(record.bigPlayerEvidence.fnoStatus),
          provenanceBadge: compactField(record.bigPlayerEvidence.provenanceBadge),
          latestDisclosedDealDate: compactField(record.bigPlayerEvidence.latestDisclosedDealDate),
          dealQualityTag: compactField(record.bigPlayerEvidence.dealQualityTag),
          washPairsExcluded: compactField(record.bigPlayerEvidence.washPairsExcluded),
          rationale: record.bigPlayerEvidence.rationale || '',
        },
        rationaleSummary:
          [
            record.vetoReason ? `Veto: ${record.vetoReason}` : '',
            record.liquidity.rationale,
            record.riskFundamentals.rationale,
            record.relativeStrength.rationale,
          ]
            .filter((part) => typeof part === 'string' && part.trim().length > 0)
            .join(' · '),
        recommendedEntryZone: record.recommendedEntryZone,
        stopLoss: record.stopLoss,
        target1: record.target1,
        target2: record.target2,
        riskRewardRatio: record.riskRewardRatio,
        positionQuantity: record.positionQuantity,
        estimatedCapitalRequired: record.estimatedCapitalRequired,
        holdingHorizon: record.holdingHorizon,
        vetoTriggered: record.vetoTriggered,
        vetoReason: record.vetoReason,
        qualificationFlags: record.qualificationFlags ?? [],
        lastUpdatedUtc: record.lastUpdatedUtc,
      });

      const MAX_PUBLIC_SCAN_LIMIT = 150;
      const MAX_ADMIN_SCAN_LIMIT = 1000;
      const maxAllowedLimit = isAdmin ? MAX_ADMIN_SCAN_LIMIT : MAX_PUBLIC_SCAN_LIMIT;
      const isFullDetail = Boolean(symbolParam) || (isAdmin && detailParam === 'full');
      const basePool = symbolParam
        ? scanResult.records.filter((r) => r.symbol.trim().toUpperCase() === symbolParam)
        : scanResult.records;
      const offset = rawOffset ?? 0;
      const limit = Math.min(rawLimit ?? (isFullDetail ? maxAllowedLimit : 100), maxAllowedLimit);
      const pageRecords = basePool.slice(offset, offset + limit).map(attachTier);
      const slicedRecords = isFullDetail
        ? pageRecords
        : pageRecords.map(compactFootprintRecord);
      const selectedFinalCandidates = isFullDetail
        ? selectedFinalCandidatesFull
        : selectedFinalCandidatesFull.map(compactFootprintRecord);
      const allocatedCapitalInr = Number(
        selectedFinalCandidatesFull
          .reduce((sum, item) => sum + (Number.isFinite(item.estimatedCapitalRequired) ? item.estimatedCapitalRequired : 0), 0)
          .toFixed(2)
      );
      const cashRemainingInr = Number(Math.max(0, 100000 - allocatedCapitalInr).toFixed(2));
      return res.json({
        ...scanResult,
        detail: isFullDetail ? 'full' : 'compact',
        totalRecords: basePool.length,
        offset,
        limit,
        hasMore: offset + slicedRecords.length < basePool.length,
        totalCapitalInr: 100000,
        maxPositions: 4,
        maxSlotCapitalInr: 25000,
        chargesBufferRate: DEFAULT_ALLOCATION_CHARGES_BUFFER_RATE,
        allocatedCapitalInr,
        cashRemainingInr,
        selectedFinalCandidates,
        tierDiagnostics,
        selectionStatusMessage: selectedFinalCandidatesFull.length > 0
          ? `Selected ${selectedFinalCandidatesFull.length} qualifying T1/T2 + Institutional Footprint setup(s) (Max 4 allocated, ₹25,000/slot cap).`
          : 'NO QUALIFYING T1/T2 + FOOTPRINT SETUP – STAY IN CASH',
        rejectedCount: scanResult.records.length - selectedFinalCandidatesFull.length,
        records: slicedRecords,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Refresh verified fundamentals only for the current final Footprint allocations (maximum four).
  // This avoids firing external provider requests for the entire NSE universe.
  app.post('/api/institutional-footprint/refresh-fundamentals', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const min20 = req.body?.min20 === undefined ? undefined : Number(req.body.min20);
      const min60 = req.body?.min60 === undefined ? undefined : Number(req.body.min60);
      if (min20 !== undefined && (!Number.isFinite(min20) || min20 < 5 || min20 > 50)) {
        res.status(400).json({ error: 'min20 must be a finite value between 5 and 50 Cr.' });
        return;
      }
      if (min60 !== undefined && (!Number.isFinite(min60) || min60 < 5 || min60 > 30)) {
        res.status(400).json({ error: 'min60 must be a finite value between 5 and 30 Cr.' });
        return;
      }
      const scanOptions = { min20, min60 };
      const before = institutionalFootprintStore.runScan(true, scanOptions);
      const screenerRowsBySymbol = new Map(
        nsePipeline.getAllScreenerRows().map((row) => [row.symbol.trim().toUpperCase(), row])
      );
      const candidates = selectFundamentalRefreshCandidates(
        before.records,
        (symbol) => {
          const row = screenerRowsBySymbol.get(symbol.trim().toUpperCase());
          return Boolean(
            row &&
            (row.swingTier === 'TIER_1_READY' || row.swingTier === 'TIER_2_ACCUMULATION') &&
            nsePipeline.isSymbolEligibleForFundamentalAudit(symbol)
          );
        },
        4
      );
      const refreshResults: Array<{
        symbol: string;
        status: string;
        reportingPeriod: string;
        fromCache: boolean;
        error: string | null;
        skippedReason?: string;
      }> = [];
      for (const candidate of candidates) {
        const symbol = candidate.symbol.trim().toUpperCase();
        if (!nsePipeline.isSymbolEligibleForFundamentalAudit(symbol)) {
          const row = screenerRowsBySymbol.get(symbol);
          const tier = row?.swingTier ?? 'NOT_IN_CURRENT_SCREENER';
          const deliveryPass = row ? isDeliveryABCategory(row.deliveryCategory) : false;
          const commonLiquidityPass = Boolean(
            row &&
            row.liquidityPass &&
            typeof row.avgTurnover20DCr === 'number' &&
            row.avgTurnover20DCr >= 1.5
          );
          const rvolPass = Boolean(
            row &&
            (typeof row.rvol === 'number' ? row.rvol > 1.5 : row.rvolBand === 'HIGH')
          );
          const greenCandlePass = typeof row?.changePct === 'number' && row.changePct > 0;
          const t1Missing = [
            ...(!commonLiquidityPass ? ['liquidity/turnover ≥ ₹1.5 Cr'] : []),
            ...(!deliveryPass ? ['validated Delivery A/B'] : []),
            ...(row?.aboveEma21 !== true ? ['price above EMA21'] : []),
            ...(!(typeof row?.delivQtyRatio === 'number' && row.delivQtyRatio >= 1.2) ? ['delivery quantity expansion ≥1.2x'] : []),
            ...(!rvolPass ? ['RVOL >1.5x'] : []),
            ...(!greenCandlePass ? ['positive daily candle'] : []),
            ...(!(typeof row?.rsi14 === 'number' && row.rsi14 >= 45 && row.rsi14 <= 78) ? ['RSI 45–78'] : []),
          ];
          const t2Missing = [
            ...(!commonLiquidityPass ? ['liquidity/turnover ≥ ₹1.5 Cr'] : []),
            ...(!deliveryPass ? ['validated Delivery A/B'] : []),
            ...(row?.aboveEma21 !== true ? ['price above EMA21'] : []),
            ...(!(typeof row?.delivQtyRatio === 'number' && row.delivQtyRatio >= 1.2) ? ['delivery quantity expansion ≥1.2x'] : []),
          ];
          const t3Missing = [
            ...(!commonLiquidityPass ? ['liquidity/turnover ≥ ₹1.5 Cr'] : []),
            ...(!rvolPass ? ['RVOL >1.5x'] : []),
            ...(!greenCandlePass ? ['positive daily candle'] : []),
          ];
          const seriesNote = row && row.series !== 'EQ' ? ` Series: ${row.series}.` : '';
          const tierNote = row
            ? `Current screener tier: ${tier}.${seriesNote} T1 missing: ${t1Missing.join(', ') || 'none'}. T2 missing: ${t2Missing.join(', ') || 'none'}. T3 missing: ${t3Missing.join(', ') || 'none'}.`
            : 'Symbol is not present in the current screener snapshot.';
          refreshResults.push({
            symbol,
            status: 'SKIPPED',
            reportingPeriod: '',
            fromCache: false,
            error: null,
            skippedReason: `Fundamental refresh is limited to T1/T2/T3 candidates. ${tierNote}`,
          });
          continue;
        }

        const result = await getVerifiedFundamentals(symbol, {
          xbrlFilings: nsePipeline.getXbrlFilingsForSymbol(symbol),
          forceRefresh: false,
          allowYahooSupplement: false,
        });
        refreshResults.push({
          symbol,
          status: result.verification.status,
          reportingPeriod: result.payload?.financialPeriodEnd || '',
          fromCache: result.cacheMeta.fromCache,
          error: result.error,
        });
      }

      await nsePipeline.refreshFundamentalsAndCatalystsAsync();
      const scanResult = institutionalFootprintStore.runScan(true, scanOptions);
      const tierBySymbol = new Map(
        nsePipeline.getAllScreenerRows().map((row) => [row.symbol.trim().toUpperCase(), row.swingTier])
      );
      const attachTier = (record: (typeof scanResult.records)[number]) => ({
        ...record,
        swingTier: tierBySymbol.get(record.symbol.trim().toUpperCase()) ?? 'NONE' as const,
      });
      const recordsWithTier = scanResult.records.map(attachTier);
      const eligibleTierRecords = recordsWithTier.filter(
        (record) =>
          record.swingTier === 'TIER_1_READY' || record.swingTier === 'TIER_2_ACCUMULATION'
      );
      const selectedFinalCandidates = selectAndAllocateFinalCandidates(eligibleTierRecords).map(
        attachTier
      );
      const tierDiagnostics = buildFootprintTierDiagnostics(nsePipeline.getAllScreenerRows(), recordsWithTier, selectedFinalCandidates, scanOptions);
      const scan = {
        ...scanResult,
        selectedFinalCandidates,
        tierDiagnostics,
        selectionStatusMessage: selectedFinalCandidates.length > 0
          ? `Selected ${selectedFinalCandidates.length} qualifying T1/T2 + Institutional Footprint setup(s) (Max 4 allocated).`
          : 'NO QUALIFYING T1/T2 + FOOTPRINT SETUP – STAY IN CASH',
        rejectedCount: recordsWithTier.length - selectedFinalCandidates.length,
        records: recordsWithTier,
      };
      return res.json({
        scan,
        refreshResults,
        requestedSymbols: candidates.length,
        refreshedSymbols: refreshResults.filter((item) => item.status !== 'SKIPPED').length,
        note: 'Up to four technically qualified T1/T2 candidates were refreshed before final fundamental qualification; final allocation gates remain unchanged and unverified or missing metrics remain NOT AVAILABLE.',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Dedicated Upcoming Quarterly Result Date Stocks Observation List
  app.get('/api/upcoming-results', async (req, res) => {
    try {
      const result = await getUpcomingResultObservationListAsync({
        rows: nsePipeline.getAllScreenerRows(),
        fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
        getHistory: (sym) => nsePipeline.getHistoryForSymbol(sym),
        sector1mReturnMap: nsePipeline.getSector1mReturnMap(),
        refIso: nsePipeline.getLatestSessionRefIso(),
        window: typeof req.query.window === 'string' ? req.query.window : undefined,
        polarity: typeof req.query.polarity === 'string' ? req.query.polarity : undefined,
        bucket: typeof req.query.bucket === 'string' ? req.query.bucket : undefined,
        dateStatus: typeof req.query.dateStatus === 'string' ? req.query.dateStatus : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        swingOnly: req.query.swingOnly === '1' || req.query.swingOnly === 'true',
        includeUnavailable:
          req.query.includeUnavailable === '1' || req.query.includeUnavailable === 'true',
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // 3-Month Results Priority & Rejection Gate Screener
  app.get('/api/catalysts/screener', (req, res) => {
    try {
      const rows = nsePipeline.getAllScreenerRows();
      const fundamentalsBySymbol = nsePipeline.getFundamentalsMap();
      const refIso = nsePipeline.getLatestSessionRefIso();
      const result = buildCatalystScreener({
        rows,
        fundamentalsBySymbol,
        getHistory: (sym) => nsePipeline.getHistoryForSymbol(sym),
        sector1mReturnMap: nsePipeline.getSector1mReturnMap(),
        refIso,
        priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
        gate: typeof req.query.gate === 'string' ? req.query.gate : undefined,
        bucket: typeof req.query.bucket === 'string' ? req.query.bucket : undefined,
        dateStatus: typeof req.query.dateStatus === 'string' ? req.query.dateStatus : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        onlyWithDeals: req.query.onlyWithDeals === '1' || req.query.onlyWithDeals === 'true',
        onlyOrderWins: req.query.onlyOrderWins === '1' || req.query.onlyOrderWins === 'true',
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Strictly Read-Only Catalysts & News Desk Feed (ZERO technical filters; informational scanner tag only)
  app.get('/api/catalysts/feed', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const screenerRows = nsePipeline.getAllScreenerRows();
      const scannerPassSymbols = new Set<string>();
      for (const row of screenerRows) {
        if (row.swingTier === 'TIER_1_READY' || row.swingTier === 'TIER_2_ACCUMULATION') {
          const sym = String(row.symbol || '').trim().toUpperCase();
          if (sym) scannerPassSymbols.add(sym);
        }
      }
      const refreshSources = req.query.refresh === '1' || req.query.refresh === 'true';
      if (refreshSources) {
        // Refresh the two market-wide snapshots used by this desk. Per-stock media
        // news remains explicitly cache-on-search and is reported separately below.
        const refIso = resolveActiveRefIso(nsePipeline.getLatestSessionRefIso());
        await syncNseBulkBlockDeals(refIso, { force: true });
        const shortlistContext = await gatherActiveShortlistForAnnouncements();
        await getMarketAnnouncementsDashboard({
          ...shortlistContext,
          forceRefresh: true,
        });
      }
      const daysParam = typeof req.query.days === 'string' ? Number(req.query.days) : undefined;
      const typeParam = typeof req.query.type === 'string' ? req.query.type : 'ALL';
      const result = await buildCatalystsDeskFeed({
        days: daysParam,
        type: typeParam,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        newsType: typeof req.query.newsType === 'string' ? req.query.newsType : undefined,
        scannerPassSymbols,
        companyNameBySymbol: new Map(
          screenerRows.map((row) => [
            String(row.symbol || '').trim().toUpperCase(),
            String(row.companyName || row.symbol || '').trim(),
          ] as const)
        ),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Read-only Upcoming Announcements calendar shared by News Desk and Stock Deep View.
  app.get('/api/catalysts/upcoming-events', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const symbol = typeof req.query.symbol === 'string'
        ? req.query.symbol.trim().toUpperCase()
        : undefined;
      const result = await getOfficialUpcomingEventCalendar({
        rows: nsePipeline.getAllScreenerRows(),
        fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
        refIso: nsePipeline.getLatestSessionRefIso(),
        symbol,
        forceRefresh,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Strictly read-only catalyst-bridge-3.1 sidecar endpoint (affectsScannerScore: false, affectsSlFloor: false)
  app.get('/api/catalyst-sidecar', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const snap = forceRefresh
        ? await fetchCatalystSidecar({ forceRefresh: true })
        : getCachedCatalystSidecar();
      return res.json(snap);
    } catch (err) {
      return res.status(500).json({
        version: 'catalyst-bridge-3.1',
        readOnly: true,
        affectsScannerScore: false,
        affectsSlFloor: false,
        freshness: 'ERROR',
        feedErrors: [(err as Error).message],
        itemsCount: 0,
        warningsCount: 0,
        bySymbol: {},
        items: [],
      });
    }
  });

  // Direct 30-Day NSE Bulk & Block Deals Explorer (supports symbol, dealType, buySell, days, limit, refresh=1)
  app.get('/api/bulk-block-deals', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const refIso = resolveActiveRefIso(nsePipeline.getLatestSessionRefIso());
      if (req.query.refresh === '1' || req.query.refresh === 'true') {
        await syncNseBulkBlockDeals(refIso, { force: true });
      }
      const result = getAllBulkBlockDeals30D({
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        dealType: typeof req.query.dealType === 'string' ? req.query.dealType : undefined,
        buySell: typeof req.query.buySell === 'string' ? req.query.buySell : undefined,
        days: typeof req.query.days === 'string' ? Number(req.query.days) : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        refIso,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Sync NSE Bulk/Block 30D Deals + Yahoo Quote Calendar & IPO First-Trade Dates across All NSE Symbols
  app.post('/api/catalysts/sync', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const refIso = nsePipeline.getLatestSessionRefIso();
      const bulkStore = await syncNseBulkBlockDeals(refIso, { force: true });
      const background = Boolean(req.body?.background);
      const symbols = nsePipeline.getAllSymbols();
      const distinctDates = Array.from(new Set(bulkStore.deals.map((d) => d.date))).sort();

      if (background) {
        void syncUniverseQuoteCalendarAndIpo(symbols, refIso, () => {
          void syncUpcomingOfficialAnnouncementsBatch({
            rows: nsePipeline.getAllScreenerRows(),
            fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
            refIso,
            maxSymbols: 25,
          }).finally(() => {
            void nsePipeline.refreshFundamentalsAndCatalystsAsync();
          });
        });
        return res.json({
          started: true,
          bulkDeals30D: bulkStore.deals.length,
          bulkDistinctDates: distinctDates.length,
          bulkDateRange: distinctDates.length > 0 ? `${distinctDates[0]} to ${distinctDates[distinctDates.length - 1]}` : '',
          scanStatus: getUniverseQuoteScanStatus(),
        });
      }

      const scan = await syncUniverseQuoteCalendarAndIpo(symbols, refIso, () =>
        nsePipeline.refreshFundamentalsAndCatalystsAsync()
      );
      const officialBatch = await syncUpcomingOfficialAnnouncementsBatch({
        rows: nsePipeline.getAllScreenerRows(),
        fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
        refIso,
        maxSymbols: 20,
      });
      await nsePipeline.refreshFundamentalsAndCatalystsAsync();
      return res.json({
        completed: true,
        bulkDeals30D: bulkStore.deals.length,
        bulkDistinctDates: distinctDates.length,
        bulkDateRange: distinctDates.length > 0 ? `${distinctDates[0]} to ${distinctDates[distinctDates.length - 1]}` : '',
        scan,
        officialBatch,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Per-Stock 7D Google News + BSE Corporate Announcements/Orders + 30D Bulk/Block Deals + Rejection Gate
  app.get('/api/stock/:symbol/catalysts', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${sym} not found in NSE Mainboard dataset.`,
        });
      }
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const profile = await fetchAndCacheStockCatalysts({
        row: detail.summary,
        fund: detail.fundamentals ?? undefined,
        history: nsePipeline.getHistoryForSymbol(sym),
        sector1mReturnMap: nsePipeline.getSector1mReturnMap(),
        refIso: nsePipeline.getLatestSessionRefIso(),
        forceRefresh,
      });
      return res.json(profile);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live Open-Source Stock News & BSE Corporate Announcements (Daily Cached)
  app.get('/api/stock/:symbol/news', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${sym} not found in NSE Mainboard dataset.`,
        });
      }
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const companyName =
        detail.fundamentals?.companyName || detail.summary.companyName || '';
      const news = await fetchStockNews(sym, companyName, forceRefresh);
      return res.json(news);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Catalyst News: Recent Corporate Filings + Gemini 3-Bullet Bull/Bear/Neutral Sentiment Summary
  app.get('/api/stock/:symbol/catalyst-news', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${sym} not found in NSE Mainboard dataset.`,
        });
      }
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const companyName =
        detail.fundamentals?.companyName || detail.summary.companyName || '';
      const result = await getCatalystNewsWithAiSummary({
        symbol: sym,
        companyName,
        xbrlFilings: detail.xbrlFilings,
        forceRefresh,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Individual Stock Deep-Dive (35-Session History + Fundamentals + XBRL + Signals)
  app.get('/api/stock/:symbol', (req, res) => {
    try {
      const detail = nsePipeline.getStockDetail(req.params.symbol);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${req.params.symbol.toUpperCase()} not found in NSE Mainboard dataset.`,
        });
      }
      return res.json(detail);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // 14-Day (or custom window) Price & Return Correlation Matrix vs Top-3 Sector Peers
  app.get('/api/stock/:symbol/correlation', (req, res) => {
    try {
      const windowRaw = typeof req.query.window === 'string' ? Number(req.query.window) : 14;
      const windowDays = Number.isFinite(windowRaw) ? windowRaw : 14;
      const customPeers =
        typeof req.query.peers === 'string' && req.query.peers.trim()
          ? req.query.peers
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter(Boolean)
          : undefined;
      const matrix = nsePipeline.getPeerCorrelationMatrix(req.params.symbol, {
        windowDays,
        customPeers,
      });
      if (!matrix) {
        return res.status(404).json({
          error: `Correlation data unavailable for ${req.params.symbol.toUpperCase()}.`,
        });
      }
      return res.json(matrix);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // 5-Year Dividend Payout Ratio & Long-Term Stock Performance History
  app.get('/api/stock/:symbol/dividends', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      const companyName =
        detail?.fundamentals?.companyName || detail?.summary.companyName || sym;
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const result = await fetch5YearDividendHistory(sym, {
        companyName,
        forceRefresh,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // 6-Month Delivery A/B Breakout Backtester
  app.get('/api/stock/:symbol/backtest', async (req, res) => {
    try {
      const holdDays =
        typeof req.query.holdDays === 'string' ? Number(req.query.holdDays) : undefined;
      const targetR =
        typeof req.query.targetR === 'string' ? Number(req.query.targetR) : undefined;
      const stopMode =
        req.query.stopMode === 'PCT_5' || req.query.stopMode === 'PCT_7'
          ? req.query.stopMode
          : 'ATR_1_5';
      const signalScope =
        req.query.signalScope === 'DELIV_AB_ONLY' ? 'DELIV_AB_ONLY' : 'ALL_6M';

      const result = await runStockDeliveryBacktest(req.params.symbol, {
        holdDays: Number.isFinite(holdDays) ? holdDays : undefined,
        targetR: Number.isFinite(targetR) ? targetR : undefined,
        stopMode,
        signalScope,
      });
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message || 'Backtest failed.';
      const status = msg.includes('not found') ? 404 : 500;
      return res.status(status).json({ error: msg });
    }
  });

  // U-Turn Target & Technical/Subsequent Confirmation Evaluator
  app.get('/api/stock/:symbol/uturn', async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${sym} not found in NSE Mainboard dataset.`,
        });
      }

      const hasManualEps =
        typeof req.query.epsPrev === 'string' && typeof req.query.epsCurr === 'string';
      if (
        !hasManualEps &&
        nsePipeline.isSymbolEligibleForFundamentalAudit(sym) &&
        (detail.fundamentals?.epsPrev === null ||
          detail.fundamentals?.epsPrev === undefined ||
          detail.fundamentals?.epsCurr === null ||
          detail.fundamentals?.epsCurr === undefined)
      ) {
        const fetched = await ensureLiveFundamentalsForSymbol(
          sym,
          nsePipeline.getXbrlFilingsForSymbol(sym),
          { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
        );
        if (fetched && (fetched.epsCurr !== null || fetched.trailingPE !== null)) {
          await nsePipeline.refreshFundamentalsAndCatalystsAsync();
        }
      }

      const peakRaw =
        typeof req.query.peakPrice === 'string' ? Number(req.query.peakPrice) : undefined;
      const corrPctRaw =
        typeof req.query.correctionPct === 'string' ? Number(req.query.correctionPct) : undefined;
      const corrInrRaw =
        typeof req.query.correctionInr === 'string' ? Number(req.query.correctionInr) : undefined;
      const epsPrevRaw =
        typeof req.query.epsPrev === 'string' && req.query.epsPrev.trim() !== ''
          ? Number(req.query.epsPrev)
          : undefined;
      const epsCurrRaw =
        typeof req.query.epsCurr === 'string' && req.query.epsCurr.trim() !== ''
          ? Number(req.query.epsCurr)
          : undefined;
      const avgPeRaw =
        typeof req.query.avgPeRatio === 'string' && req.query.avgPeRatio.trim() !== ''
          ? Number(req.query.avgPeRatio)
          : undefined;
      const zoneTolRaw =
        typeof req.query.zoneTolerancePct === 'string'
          ? Number(req.query.zoneTolerancePct)
          : undefined;

      const rawMode = typeof req.query.correctionMode === 'string' ? req.query.correctionMode : '';
      const correctionMode =
        rawMode === 'EPS_VALUATION' || rawMode === 'INR' || rawMode === 'PCT'
          ? rawMode
          : undefined;

      const evaluation = nsePipeline.getUTurnEvaluation(sym, {
        customPeakPrice:
          peakRaw !== undefined && Number.isFinite(peakRaw) && peakRaw > 0 ? peakRaw : undefined,
        correctionMode,
        epsPrev: epsPrevRaw !== undefined && Number.isFinite(epsPrevRaw) ? epsPrevRaw : undefined,
        epsCurr: epsCurrRaw !== undefined && Number.isFinite(epsCurrRaw) ? epsCurrRaw : undefined,
        avgPeRatio:
          avgPeRaw !== undefined && Number.isFinite(avgPeRaw) && avgPeRaw > 0
            ? avgPeRaw
            : undefined,
        correctionPct:
          corrPctRaw !== undefined && Number.isFinite(corrPctRaw) && corrPctRaw > 0
            ? corrPctRaw
            : undefined,
        correctionInr:
          corrInrRaw !== undefined && Number.isFinite(corrInrRaw) && corrInrRaw > 0
            ? corrInrRaw
            : undefined,
        zoneTolerancePct: zoneTolRaw === 3 ? 3 : 2,
      });

      if (!evaluation) {
        return res.status(404).json({
          error: `U-Turn evaluation unavailable for ${sym} (insufficient history).`,
        });
      }
      return res.json(evaluation);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Turnaround Top Valuation & Exhaustion Evaluator (Effective EPS * Peak PE)
  app.get('/api/stock/:symbol/uturn-top', async (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const detail = nsePipeline.getStockDetail(sym);
      if (!detail) {
        return res.status(404).json({
          error: `Symbol ${sym} not found in NSE Mainboard dataset.`,
        });
      }

      const hasManualOverride =
        (typeof req.query.effectiveEps === 'string' && req.query.effectiveEps.trim() !== '') ||
        (typeof req.query.peakPeRatio === 'string' && req.query.peakPeRatio.trim() !== '');

      if (
        !hasManualOverride &&
        nsePipeline.isSymbolEligibleForFundamentalAudit(sym) &&
        (detail.fundamentals?.epsCurr === null ||
          detail.fundamentals?.epsCurr === undefined ||
          detail.fundamentals?.epsTtmCurr === null ||
          detail.fundamentals?.epsTtmCurr === undefined)
      ) {
        const fetched = await ensureLiveFundamentalsForSymbol(
          sym,
          nsePipeline.getXbrlFilingsForSymbol(sym),
          { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
        );
        if (fetched && (fetched.epsCurr !== null || fetched.epsTtmCurr !== null)) {
          await nsePipeline.refreshFundamentalsAndCatalystsAsync();
        }
      }

      const effEpsRaw =
        typeof req.query.effectiveEps === 'string' && req.query.effectiveEps.trim() !== ''
          ? Number(req.query.effectiveEps)
          : undefined;
      const peakPeRaw =
        typeof req.query.peakPeRatio === 'string' && req.query.peakPeRatio.trim() !== ''
          ? Number(req.query.peakPeRatio)
          : undefined;

      const evaluation = nsePipeline.getTurnaroundTopEvaluation(sym, {
        customEffectiveEps:
          effEpsRaw !== undefined && Number.isFinite(effEpsRaw) && effEpsRaw > 0
            ? effEpsRaw
            : undefined,
        customPeakPe:
          peakPeRaw !== undefined && Number.isFinite(peakPeRaw) && peakPeRaw > 0
            ? peakPeRaw
            : undefined,
      });

      if (!evaluation) {
        return res.status(404).json({
          error: `Turnaround Top evaluation unavailable for ${sym} (insufficient history).`,
        });
      }
      return res.json(evaluation);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Zero-Kachra 21-Session T1/T2 & Swing Radar Observation -> Entry Execution Logbook
  app.get('/api/signals/radar-logbook', async (req, res) => {
    try {
      const windowDays =
        typeof req.query.windowDays === 'string' ? Number(req.query.windowDays) : 21;
      const maxWait =
        typeof req.query.maxWait === 'string' ? Number(req.query.maxWait) : 5;
      const rawSource =
        typeof req.query.source === 'string' ? req.query.source.trim().toUpperCase() : 'ALL';
      const sourceFilter: RadarLogbookSourceFilter =
        rawSource === 'SWING_RADAR' ||
        rawSource === 'T1' ||
        rawSource === 'T2' ||
        rawSource === 'STRONG_PASS'
          ? rawSource
          : 'ALL';
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;

      const snapshotsStore = syncT1T2DailySnapshots();
      const swingRadar = await nsePipeline.getSwingRadarSummary({
        maxItems: 60,
        enrichNews: false,
      });
      const ctx = nsePipeline.getRadarLogbookContext();

      const result = buildRadarLogbook({
        snapshotsByDate: snapshotsStore.snapshotsByDate,
        swingRadarItems: swingRadar.items,
        historyBySymbol: ctx.historyBySymbol,
        screenerBySymbol: ctx.screenerBySymbol,
        fundamentalsBySymbol: ctx.fundamentalsBySymbol,
        sessionDates: ctx.sessionDates,
        latestDate: ctx.latestDate,
        windowDays: Number.isFinite(windowDays) ? windowDays : 21,
        maxWaitSessions: Number.isFinite(maxWait) ? maxWait : 5,
        sourceFilter,
        q,
        niftyBars: loadNiftyBenchmarkCache()?.bars,
      });
      res.json(result);
      void dispatchRadarLogbookEntryAlerts(result.rows, result.summary.windowEndDate).catch(() => undefined);
      if (sourceFilter === 'ALL' && !q?.trim() && (!Number.isFinite(windowDays) || windowDays === 21)) {
        const memoryUpdate = updateMemoryFromLogbook(result, { marketRegime: swingRadar.regimeVerdict });
        if (memoryUpdate.persistenceStatus !== 'PERSISTED') {
          console.warn('[AgentMemory] EOD update was not persisted:', memoryUpdate.persistenceError ?? 'unknown error');
        }
      }
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Free AI Trading Research & Advisor Agent endpoints
  app.post('/api/advisor/chat', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      await nsePipeline.ensureLoadedAsync();
      const { prompt, useWebGrounding, history, symbol } = req.body || {};
      const result = await handleAdvisorChat({
        prompt: typeof prompt === 'string' ? prompt : '',
        useWebGrounding: Boolean(useWebGrounding),
        history: Array.isArray(history) ? history : [],
        symbol: typeof symbol === 'string' ? symbol : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/advisor/memory', adminAuth.requireAdminAuth, async (_req, res) => {
    try {
      const memory = loadAgentMemory();
      res.json({
        ...memory,
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Silent Multi-Department AI Brain endpoints (fast cached read + idempotent EOD sync)
  app.get('/api/brain/brief', async (_req, res) => {
    try {
      let brief = await withFileLock(getBriefFilePath(), () => loadCachedBrainBrief());
      await ensureBrainBriefSqlHydrated(brief.lastUpdatedUtc);
      brief = await withFileLock(getBriefFilePath(), () => loadCachedBrainBrief());
      if (!brief.shortlistDebate && nsePipeline.isLoaded()) {
        try {
          const overview = nsePipeline.getOverview();
          const asOfDate = overview?.latestSessionDate || brief.lastProcessedSessionDate || null;
          const radarSummary = await nsePipeline.getSwingRadarSummary({
            maxItems: 6,
            enrichNews: false,
            excludeEventRisk: true,
          });
          const top3 = (radarSummary?.items ?? []).slice(0, 3);
          if (top3.length > 0) {
            const behaviorLedger = loadPersistedStockBehaviorLedger();
            const annSnap = loadCachedMarketAnnouncementsSnapshot(
              process.cwd(),
              asOfDate ? { asOfDate } : undefined
            );
            const rawAnnItems = annSnap?.items ?? [];
            const pitAnnItems = asOfDate
              ? rawAnnItems.filter((a) =>
                  isPublishedOnOrBeforeAsOfDate(a.publishedAtUtc || a.publishedIstLabel, asOfDate)
                )
              : [];
            const ctx = nsePipeline.getRadarLogbookContext();
            const candidates: ShortlistDebateCandidateInput[] = top3.map((item) => {
              const sym = (item.symbol || '').trim().toUpperCase();
              const ledgerRec = behaviorLedger?.[sym];
              const hist = ctx.historyBySymbol?.get(sym);
              const avwapProxy =
                ledgerRec?.avwapProxy ??
                (hist && hist.length > 0 && asOfDate
                  ? computeAvwapProxyMetrics(hist, asOfDate, {
                      quarantined: ledgerRec?.status === 'QUARANTINED',
                    })
                  : null);
              const matchedAnns = pitAnnItems
                .filter((a) => (a.symbol || '').trim().toUpperCase() === sym)
                .slice(0, 5);
              const pitRecent = (item.catalystsAndAnnouncements?.recentItems ?? [])
                .filter((ev) => Boolean(asOfDate) && isPublishedOnOrBeforeAsOfDate(ev.dateIso, asOfDate as string))
                .slice(0, 5);
              const cachedNews = getCachedStockNewsSync(sym)?.items ?? [];
              const brokerCallShadow = asOfDate
                ? selectTopBrokerCallShadowNoteForSymbol({
                    symbol: sym,
                    companyName: item.companyName,
                    asOfDate,
                    candidates: [
                      ...matchedAnns.filter((a) => a.source === 'RSS_NEWS'),
                      ...pitRecent.map((ev) => ({ ...ev, symbol: sym })),
                      ...cachedNews,
                    ],
                  })
                : null;
              return {
                symbol: sym,
                asOfDate,
                closePrice: typeof item.closePrice === 'number' ? item.closePrice : null,
                changePct: item.changePct,
                rvol: item.rvol,
                delivPer: item.delivPer,
                deliveryCategory: item.deliveryCategory,
                avwapState: avwapProxy?.primaryRetestState ?? null,
                avwapDistancePct: avwapProxy?.primaryDistancePct ?? null,
                anchorType: avwapProxy?.primaryAnchor ?? null,
                stopLoss: item.tradePlan?.stopLoss ?? null,
                invalidationFloor: asOfDate
                  ? computeStructuralInvalidationFloor(hist, asOfDate, avwapProxy)
                  : null,
                entryLow: item.tradePlan?.entryLow ?? null,
                entryHigh: item.tradePlan?.entryHigh ?? null,
                target1: item.tradePlan?.target1 ?? null,
                target2: item.tradePlan?.target2 ?? null,
                displayLabel: item.displayLabel ?? null,
                isFno: item.isFno ?? null,
                marketRegime: brief.marketRegime,
                sectorName: item.providerSector ?? null,
                sectorRrgQuadrant: item.sectorRrgQuadrant ?? null,
                sectorReturn1mPct: item.sectorAvgReturn1mPct ?? null,
                daysToResult: item.upcomingResult?.daysToResult ?? null,
                hasUpcomingResult: Boolean(item.upcomingResult?.isImminentRisk),
                quarantined: ledgerRec?.status === 'QUARANTINED' || avwapProxy?.status === 'QUARANTINED',
                shadowConfidenceCap: item.brainDiagnostic?.effectiveConfidenceCap ?? 50,
                filingDataStatus:
                  matchedAnns.some((a) => a.source === 'NSE_FILING' || a.source === 'BSE_FILING' || a.source === 'BULK_BLOCK_CACHE')
                    ? 'VERIFIED_FILING'
                    : matchedAnns.length > 0
                      ? 'UNVERIFIED_SPIKE'
                      : 'NONE',
                verifiedFilings: [
                  ...matchedAnns.map((a) => ({
                    headline: a.headline,
                    publishedAtUtc: a.publishedAtUtc,
                    publishedIstLabel: a.publishedIstLabel,
                    source: a.source,
                    exchange: a.exchange,
                    sentiment: a.sentiment,
                  })),
                  ...pitRecent.map((ev) => ({
                    headline: ev.title,
                    publishedAtUtc: ev.dateIso,
                    publishedIstLabel: ev.dateIso,
                    source: ev.source,
                    sentiment: ev.sentiment,
                  })),
                ],
                brokerCallShadow,
                brokerRedFlags: item.catalystsAndAnnouncements?.riskWarnings ?? [],
                history: hist,
              };
            });
            const shortlistDebate = buildShortlistDebatePass(candidates, {
              asOfDate,
              maxItems: 3,
            });
            const ttUni = ctx.historyBySymbol
              ? getMemoizedTrendTemplateUniverse(ctx.historyBySymbol, asOfDate)
              : null;
            const enrichedDebate = ttUni
              ? {
                  ...shortlistDebate,
                  items: shortlistDebate.items.map((it) => {
                    const rsScore = ttUni.rsScoreBySymbol.get(it.symbol) ?? null;
                    return {
                      ...it,
                      trendTemplate: computeTrendTemplateFromHistory({
                        symbol: it.symbol,
                        asOfDate: it.asOfDate ?? asOfDate,
                        history: ctx.historyBySymbol.get(it.symbol),
                        rsProxyScore: rsScore,
                        rsProxyMethod: rsScore !== null ? TREND_TEMPLATE_RS_METHOD : null,
                        freshnessStatus: 'EOD_FALLBACK',
                        benchmarkHashPinned: Boolean(ttUni.summary.benchmarkLatestDate),
                      }),
                    };
                  }),
                }
              : shortlistDebate;
            const sectorBySym = new Map<string, string>();
            for (const [sKey, sRow] of ctx.screenerBySymbol ?? []) {
              const sec = (sRow.providerSector || '').trim();
              if (sec) sectorBySym.set(sKey, sec);
            }
            const cachedSidecar = getCachedCatalystSidecar();
            const sidecarCat =
              brief.catalystSidecar ?? {
                version: cachedSidecar.version,
                readOnly: true as const,
                affectsScannerScore: false as const,
                affectsSlFloor: false as const,
                freshness: cachedSidecar.freshness,
                itemsCount: cachedSidecar.itemsCount,
                warningsCount: cachedSidecar.warningsCount,
                feedErrors: cachedSidecar.feedErrors,
              };
            const sidecarRot =
              brief.sectorRotationSidecar ??
              buildSectorRotationSidecarFromSources({
                asOfDate,
                liveSectorSnapshot: getCachedLiveSectorRotationSnapshot(),
                eodSectorSentiment: overview?.sectorSentiment ?? [],
                announcements: pitAnnItems,
                catalystSidecarItems: cachedSidecar.items,
                sectorBySymbol: sectorBySym,
              });
            const shadowEval =
              brief.catalystShadowEvaluations ??
              brief.catalystShadowEvaluation ??
              getMemoizedCatalystShadowEvalReadOnly({
                asOfDate,
                marketRegime: brief.marketRegime,
                sidecarSnapshot: cachedSidecar,
                sectorRotationSidecar: sidecarRot,
                announcements: pitAnnItems,
                loaded: true,
              });
            return res.json({
              ...brief,
              shortlistDebate: enrichedDebate,
              trendTemplateSummary: ttUni?.summary ?? brief.trendTemplateSummary ?? null,
              catalystSidecar: sidecarCat,
              sectorRotationSidecar: sidecarRot,
              catalystShadowEvaluations: shadowEval,
              catalystShadowEvaluation: shadowEval,
            });
          }
        } catch (err) {
          console.warn(
            `[api/brain/brief] Read-only debate enrichment skipped: ${(err as Error)?.message ?? err}`
          );
        }
      }
      if (nsePipeline.isLoaded()) {
        try {
          const ctx = nsePipeline.getRadarLogbookContext();
          const asOfDate =
            brief.lastProcessedSessionDate || ctx.latestDate || null;
          const ttUni = ctx.historyBySymbol
            ? getMemoizedTrendTemplateUniverse(ctx.historyBySymbol, asOfDate)
            : null;
          if (ttUni) {
            const attachTt = (sym: string, dt: string | null) => {
              const rsScore = ttUni.rsScoreBySymbol.get(sym) ?? null;
              return computeTrendTemplateFromHistory({
                symbol: sym,
                asOfDate: dt ?? asOfDate,
                history: ctx.historyBySymbol.get(sym),
                rsProxyScore: rsScore,
                rsProxyMethod: rsScore !== null ? TREND_TEMPLATE_RS_METHOD : null,
                freshnessStatus: 'EOD_FALLBACK',
                benchmarkHashPinned: Boolean(ttUni.summary.benchmarkLatestDate),
              });
            };
            const enrichedDebate = brief.shortlistDebate
              ? {
                  ...brief.shortlistDebate,
                  items: brief.shortlistDebate.items.map((it) => ({
                    ...it,
                    trendTemplate: it.trendTemplate ?? attachTt(it.symbol, it.asOfDate),
                  })),
                }
              : brief.shortlistDebate;
            const enrichedPostMortem = brief.slPostMortem
              ? {
                  ...brief.slPostMortem,
                  items: brief.slPostMortem.items.map((it) => {
                    const tt = it.trendTemplate ?? attachTt(it.symbol, it.slDate ?? it.asOfDate);
                    const ttLine = formatTrendTemplateBriefLine(tt);
                    return {
                      ...it,
                      trendTemplate: tt,
                      hinglishNote: it.hinglishNote.includes('Trend Template (8-Rule Stage 2)')
                        ? it.hinglishNote
                        : `${it.hinglishNote} ${ttLine}`,
                    };
                  }),
                }
              : brief.slPostMortem;
            const overview = nsePipeline.getOverview();
            const annSnap = loadCachedMarketAnnouncementsSnapshot(
              process.cwd(),
              asOfDate ? { asOfDate } : undefined
            );
            const sectorBySym = new Map<string, string>();
            for (const [sKey, sRow] of ctx.screenerBySymbol ?? []) {
              const sec = (sRow.providerSector || '').trim();
              if (sec) sectorBySym.set(sKey, sec);
            }
            const cachedSidecar = getCachedCatalystSidecar();
            const sidecarCat =
              brief.catalystSidecar ?? {
                version: cachedSidecar.version,
                readOnly: true as const,
                affectsScannerScore: false as const,
                affectsSlFloor: false as const,
                freshness: cachedSidecar.freshness,
                itemsCount: cachedSidecar.itemsCount,
                warningsCount: cachedSidecar.warningsCount,
                feedErrors: cachedSidecar.feedErrors,
              };
            const sidecarRot =
              brief.sectorRotationSidecar ??
              buildSectorRotationSidecarFromSources({
                asOfDate,
                liveSectorSnapshot: getCachedLiveSectorRotationSnapshot(),
                eodSectorSentiment: overview?.sectorSentiment ?? [],
                announcements: annSnap?.items ?? [],
                catalystSidecarItems: cachedSidecar.items,
                sectorBySymbol: sectorBySym,
              });
            const shadowEval =
              brief.catalystShadowEvaluations ??
              brief.catalystShadowEvaluation ??
              getMemoizedCatalystShadowEvalReadOnly({
                asOfDate,
                marketRegime: brief.marketRegime,
                sidecarSnapshot: cachedSidecar,
                sectorRotationSidecar: sidecarRot,
                announcements: annSnap?.items ?? [],
                loaded: true,
              });
            return res.json({
              ...brief,
              shortlistDebate: enrichedDebate,
              slPostMortem: enrichedPostMortem,
              trendTemplateSummary: ttUni.summary,
              catalystSidecar: sidecarCat,
              sectorRotationSidecar: sidecarRot,
              catalystShadowEvaluations: shadowEval,
              catalystShadowEvaluation: shadowEval,
            });
          }
        } catch (err) {
          console.warn(
            `[api/brain/brief] Read-only Trend Template enrichment skipped: ${(err as Error)?.message ?? err}`
          );
        }
      }
      const fallbackSidecar = getCachedCatalystSidecar();
      const fallbackRot =
        brief.sectorRotationSidecar ??
        buildSectorRotationSidecarFromSources({
          asOfDate: brief.lastProcessedSessionDate ?? null,
          liveSectorSnapshot: getCachedLiveSectorRotationSnapshot(),
          eodSectorSentiment: [],
          announcements: [],
          catalystSidecarItems: fallbackSidecar.items,
        });
      const fallbackShadowEval =
        brief.catalystShadowEvaluations ??
        brief.catalystShadowEvaluation ??
        getMemoizedCatalystShadowEvalReadOnly({
          asOfDate: brief.lastProcessedSessionDate ?? null,
          marketRegime: brief.marketRegime,
          sidecarSnapshot: fallbackSidecar,
          sectorRotationSidecar: fallbackRot,
          announcements: [],
          loaded: false,
        });
      res.json({
        ...brief,
        catalystSidecar:
          brief.catalystSidecar ?? {
            version: fallbackSidecar.version,
            readOnly: true as const,
            affectsScannerScore: false as const,
            affectsSlFloor: false as const,
            freshness: fallbackSidecar.freshness,
            itemsCount: fallbackSidecar.itemsCount,
            warningsCount: fallbackSidecar.warningsCount,
            feedErrors: fallbackSidecar.feedErrors,
          },
        sectorRotationSidecar: fallbackRot,
        catalystShadowEvaluations: fallbackShadowEval,
        catalystShadowEvaluation: fallbackShadowEval,
      });
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      const isCorrupt = message.includes('Refusing to overwrite corrupted JSON store') || message.includes('CORRUPT');
      res.status(500).json({
        error: message,
        status: isCorrupt ? 'CORRUPT_STORE_WITHOUT_BACKUP' : 'ERROR',
      });
    }
  });

  app.post(
    '/api/brain/run',
    adminAuth.requireAdminAuth,
    async (req, res) => {
      try {
        await nsePipeline.ensureLoadedAsync();
        const force =
          req.query.refresh === '1' ||
          req.query.refresh === 'true' ||
          Boolean(req.body?.force);
        const brief = await runSilentBrainCoordinator({
          force,
          sendTelegram: true,
        });
        res.json(brief);
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/brain/sl-post-mortem',
    adminAuth.requireAdminAuth,
    async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (!options.skipPipelineWarmup && !nsePipeline.isLoaded()) {
          await nsePipeline.ensureLoadedAsync();
        }
        const loaded = nsePipeline.isLoaded();
        const overview = loaded ? nsePipeline.getOverview() : null;
        const effectiveAsOfDate =
          typeof body.asOfDate === 'string' && body.asOfDate.trim()
            ? body.asOfDate.trim()
            : overview?.latestSessionDate || null;
        const maxItems =
          typeof body.maxItems === 'number' && Number.isFinite(body.maxItems)
            ? Math.min(10, Math.max(1, Math.floor(body.maxItems)))
            : 5;

        let inputs: SlPostMortemInput[] = [];
        if (Array.isArray(body.events)) {
          inputs = body.events
            .filter((ev: unknown): ev is SlPostMortemInput => Boolean(ev && typeof ev === 'object' && (ev as SlPostMortemInput).symbol))
            .map((ev: SlPostMortemInput) => ({ ...ev, exitPrice: null, slippagePct: null, asOfDate: ev.asOfDate ?? effectiveAsOfDate }));
        } else if (body.event && typeof body.event === 'object' && body.event.symbol) {
          const event = body.event as SlPostMortemInput;
          inputs = [{ ...event, exitPrice: null, slippagePct: null, asOfDate: event.asOfDate ?? effectiveAsOfDate }];
        } else if (typeof body.symbol === 'string' && body.symbol.trim()) {
          const sym = body.symbol.trim().toUpperCase();
          const ctx = loaded ? nsePipeline.getRadarLogbookContext() : null;
          const hist = ctx?.historyBySymbol?.get(sym) ?? null;
          const membershipSnap = loadUniverseMembershipSnapshot();
          const uInfo = resolveUniverseMembership(sym, body.slDate || effectiveAsOfDate || null, membershipSnap);
          const scr = ctx?.screenerBySymbol?.get(sym) ?? null;
          inputs = [
            buildSlPostMortemInputFromHistory({
              symbol: sym,
              slDate: typeof body.slDate === 'string' ? body.slDate : null,
              asOfDate: effectiveAsOfDate,
              history: hist,
              stopLossPrice: typeof body.stopLossPrice === 'number' ? body.stopLossPrice : null,
              invalidatingPriceFloor:
                typeof body.invalidatingPriceFloor === 'number' ? body.invalidatingPriceFloor : null,
              entryPrice: typeof body.entryPrice === 'number' ? body.entryPrice : null,
              exitPrice: null,
              rvol: typeof body.rvol === 'number' ? body.rvol : null,
              delivPer: typeof body.delivPer === 'number' ? body.delivPer : null,
              providerSector:
                typeof body.providerSector === 'string'
                  ? body.providerSector
                  : scr?.providerSector ?? null,
              sectorDayChangePct:
                typeof body.sectorDayChangePct === 'number' ? body.sectorDayChangePct : null,
              sectorReturn1mPct:
                typeof body.sectorReturn1mPct === 'number' ? body.sectorReturn1mPct : null,
              sectorRrgQuadrant:
                typeof body.sectorRrgQuadrant === 'string' ? body.sectorRrgQuadrant : null,
              isFno: typeof body.isFno === 'boolean' ? body.isFno : uInfo.isFno,
              daysSinceEntry: typeof body.daysSinceEntry === 'number' ? body.daysSinceEntry : null,
            }),
          ];
        } else if (loaded) {
          const snapshotsStore = loadT1T2DailySnapshotsReadOnly();
          const ctx = nsePipeline.getRadarLogbookContext();
          if (ctx.latestDate) {
            const logbook = buildRadarLogbook({
              snapshotsByDate: snapshotsStore.snapshotsByDate,
              swingRadarItems: [],
              historyBySymbol: ctx.historyBySymbol,
              screenerBySymbol: ctx.screenerBySymbol,
              fundamentalsBySymbol: ctx.fundamentalsBySymbol,
              sessionDates: ctx.sessionDates,
              latestDate: ctx.latestDate,
              windowDays: 21,
              maxWaitSessions: 5,
              niftyBars: loadNiftyBenchmarkCache()?.bars,
            });
            const membershipSnap = loadUniverseMembershipSnapshot();
            const slRows = selectRecentSlPostMortemEvents(logbook.rows, effectiveAsOfDate, maxItems);
            inputs = slRows.map((row) => {
              const sym = (row.symbol || '').trim().toUpperCase();
              const uInfo = resolveUniverseMembership(
                sym,
                row.slHitDate || effectiveAsOfDate || null,
                membershipSnap
              );
              return buildSlPostMortemInputFromHistory({
                symbol: sym,
                slDate: row.slHitDate,
                asOfDate: effectiveAsOfDate,
                history: ctx.historyBySymbol.get(sym),
                stopLossPrice: row.stopLoss,
                entryPrice: row.entryTriggerPrice,
                exitPrice: null,
                rvol: row.rvol,
                delivPer: row.delivPer,
                providerSector: row.sector || null,
                isFno: uInfo.isFno,
                daysSinceEntry: row.sessionsSinceTriggered ?? null,
              });
            });
          }
        }

        const report = buildSlPostMortemReport(inputs, {
          asOfDate: effectiveAsOfDate,
          maxItems,
        });
        res.json({
          ok: true,
          ...report,
          hinglishLines: formatSlPostMortemHinglishBlock(report, maxItems),
        });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  // Shadow-only, strictly read-only Pattern Memory cluster summary (zero live rule mutation)
  app.get('/api/brain/pattern-memory', (req, res) => {
    try {
      const rawH = typeof req.query.horizon === 'string' ? req.query.horizon.trim().toUpperCase() : 'ALL';
      const horizon: PatternMemoryHorizon | 'ALL' =
        rawH === 'T+5' || rawH === 'T+10' || rawH === 'T+21' ? rawH : 'ALL';
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 25;
      const recentLimit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(0, rawLimit)) : 25;
      const summary = getPatternMemorySummaryReadOnly({ horizon, recentLimit });
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Admin-auth-guarded append-only shadow ingest endpoint (401 unauthenticated)
  app.post(
    '/api/brain/pattern-memory/ingest',
    adminAuth.requireAdminAuth,
    async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
        const mode = typeof body.mode === 'string' ? body.mode.trim().toUpperCase() : 'FROM_DISK';
        if (!nsePipeline.isLoaded()) {
          try {
            await nsePipeline.ensureLoadedAsync();
          } catch {
            res.status(503).json({ error: 'VALIDATED_SCANNER_SESSION_UNAVAILABLE' });
            return;
          }
        }
        const cutoff = resolvePatternMemoryIngestCutoff(
          nsePipeline.getOverview()?.latestSessionDate,
          body.asOfDate
        );
        if (!cutoff.ok) {
          res.status(cutoff.status).json({ error: cutoff.error });
          return;
        }
        const maxAsOfDate = cutoff.maxAsOfDate;

        if (mode === 'FROM_DISK') {
          const rawMax =
            typeof body.maxEntries === 'number' && Number.isFinite(body.maxEntries)
              ? Math.floor(body.maxEntries)
              : PATTERN_MEMORY_DEFAULT_MAX_ENTRIES_PER_INGEST;
          const maxEntries = Math.min(PATTERN_MEMORY_DEFAULT_MAX_ENTRIES_PER_INGEST, Math.max(1, rawMax));
          const { candidates, quarantinedSkippedCount } = buildResolvedPatternMemoryFromDiskReadOnly({
            maxAsOfDate,
            maxEntries,
          });
          const result = await appendPatternMemoryEntries(candidates, { maxAsOfDate });
          res.json({
            ok: true,
            mode: 'FROM_DISK',
            maxAsOfDate,
            ...result,
            quarantinedSkippedCount,
          });
          return;
        }

        if (mode === 'ENTRIES') {
          if (!Array.isArray(body.entries)) {
            res.status(400).json({ error: 'entries array required when mode=ENTRIES' });
            return;
          }
          if (body.entries.length > 500) {
            res.status(400).json({ error: 'Maximum 500 entries per request' });
            return;
          }
          const sanitized = body.entries.filter(
            (x): x is PatternMemoryEntryInput => Boolean(x && typeof x === 'object')
          );
          const result = await appendPatternMemoryEntries(sanitized, { maxAsOfDate });
          res.json({
            ok: true,
            mode: 'ENTRIES',
            maxAsOfDate,
            ...result,
          });
          return;
        }

        res.status(400).json({ error: 'Unsupported mode; expected FROM_DISK or ENTRIES' });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/brain/analyze-broker-report',
    adminAuth.requireAdminAuth,
    async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (!options.skipPipelineWarmup && !nsePipeline.isLoaded()) {
          await nsePipeline.ensureLoadedAsync();
        }
        const loaded = nsePipeline.isLoaded();
        const overview = loaded ? nsePipeline.getOverview() : null;
        const effectiveAsOfDate =
          typeof body.asOfDate === 'string' && body.asOfDate.trim()
            ? body.asOfDate.trim()
            : overview?.latestSessionDate || null;

        let swingTradePlan = body.swingTradePlan ?? null;
        const requestedSym =
          typeof body.symbol === 'string' && body.symbol.trim()
            ? body.symbol.trim().toUpperCase()
            : null;
        if (!swingTradePlan && requestedSym && loaded) {
          const swingRadar = await nsePipeline.getSwingRadarSummary({
            maxItems: 50,
            enrichNews: false,
            searchQuery: requestedSym,
          });
          const match = swingRadar.items.find(
            (it) => (it.symbol || '').trim().toUpperCase() === requestedSym
          );
          if (match) {
            swingTradePlan = {
              entryLow: match.tradePlan?.entryLow ?? null,
              entryHigh: match.tradePlan?.entryHigh ?? null,
              stopLoss: match.tradePlan?.stopLoss ?? null,
              target1: match.tradePlan?.target1 ?? null,
              target2: match.tradePlan?.target2 ?? null,
              avwapState: null,
              closePrice: typeof match.closePrice === 'number' ? match.closePrice : null,
            };
          }
        }

        const analysis = analyzeBrokerReportText({
          symbol: typeof body.symbol === 'string' ? body.symbol : null,
          broker: typeof body.broker === 'string' ? body.broker : null,
          rating: typeof body.rating === 'string' ? body.rating : null,
          targetPrice12m: body.targetPrice12m ?? null,
          reportDate: typeof body.reportDate === 'string' ? body.reportDate : null,
          asOfDate: effectiveAsOfDate,
          reportText: typeof body.reportText === 'string' ? body.reportText : '',
          dryRun: Boolean(body.dryRun),
          telegramPreview: Boolean(body.telegramPreview || body.includeTelegramPreview),
          includeTelegramPreview: Boolean(body.includeTelegramPreview),
          swingTradePlan,
        });
        const sidecarSnap = getCachedCatalystSidecar();
        const topSidecar = requestedSym ? getTopCatalystSidecarForSymbol(requestedSym) : null;
        const sidecarCtx = topSidecar
          ? {
              freshness: sidecarSnap.freshness,
              badge: topSidecar.isBearishWarning ? 'BEARISH_WARNING' : topSidecar.category,
              headline: topSidecar.headline,
              sentiment: topSidecar.sentiment,
              isBearishWarning: topSidecar.isBearishWarning,
            }
          : null;
        return res.json({
          ...analysis,
          ...(sidecarCtx ? { catalystSidecar: sidecarCtx } : {}),
        });
      } catch (err) {
        if (err instanceof BrokerReportValidationError) {
          return res.status(err.statusCode).json({ error: err.message });
        }
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/telegram/send-eod-digest',
    adminAuth.requireAdminAuth,
    async (req, res) => {
      try {
        await nsePipeline.ensureLoadedAsync();
        const dryRun =
          req.query.dryRun === '1' ||
          req.query.dryRun === 'true' ||
          Boolean(req.body?.dryRun);
        const overview = nsePipeline.getOverview();
        const swingRadar = await nsePipeline.getSwingRadarSummary({
          maxItems: 20,
          enrichNews: false,
        });
        const ctx = nsePipeline.getRadarLogbookContext();
        const sessionDate = ctx.latestDate || overview.latestSessionDate || '';
        const upcomingRes = await getUpcomingResultObservationListAsync({
          rows: nsePipeline.getAllScreenerRows(),
          fundamentalsBySymbol: nsePipeline.getFundamentalsMap(),
          getHistory: (sym) => nsePipeline.getHistoryForSymbol(sym),
          sector1mReturnMap: nsePipeline.getSector1mReturnMap(),
          refIso: sessionDate,
          includeUnavailable: false,
          limit: 20,
        });
        const shortlistSymbols = new Set<string>(
          [
            ...swingRadar.items.map((i) => (i.symbol || '').trim().toUpperCase()),
            ...upcomingRes.items.map((i) => (i.symbol || '').trim().toUpperCase()),
          ].filter(Boolean)
        );
        const persistedLedger = loadPersistedStockBehaviorLedger();
        const behaviorLedger: Record<string, StockBehaviorRecord> = {};
        for (const sym of shortlistSymbols) {
          const rec = persistedLedger[sym];
          if (rec) behaviorLedger[sym] = rec;
        }
        const liveSectorSnap = getCachedLiveSectorRotationSnapshot();
        const eodBySector = new Map((overview.sectorSentiment ?? []).map((s) => [s.sector, s]));
        const toTitleQuad = (raw: string | null | undefined) => {
          const clean = String(raw || '').trim().toLowerCase();
          if (!clean) return 'Unavailable';
          return clean.charAt(0).toUpperCase() + clean.slice(1);
        };
        const sectorEntries: string[] =
          liveSectorSnap && Array.isArray(liveSectorSnap.items) && liveSectorSnap.items.length > 0
            ? [...liveSectorSnap.items]
                .sort(
                  (a, b) =>
                    ((b.effectiveBlendedChangePct ?? b.changePct ?? -999) as number) -
                    ((a.effectiveBlendedChangePct ?? a.changePct ?? -999) as number)
                )
                .slice(0, 3)
                .map((s) => {
                  const chgNum = s.effectiveBlendedChangePct ?? s.changePct;
                  const chgStr =
                    typeof chgNum === 'number' && Number.isFinite(chgNum)
                      ? `${chgNum >= 0 ? '+' : ''}${chgNum}%`
                      : 'N/A';
                  const eod = eodBySector.get(s.sector);
                  const wkQuad = toTitleQuad(eod?.rrgWeekly?.rrgQuadrant ?? s.rrgQuadrant ?? eod?.regime);
                  return `${s.sector} ${chgStr} (Weekly: ${wkQuad})`;
                })
            : (overview.sectorSentiment ?? []).slice(0, 3).map((s) => {
                const chgStr = `${s.avgChangePct >= 0 ? '+' : ''}${s.avgChangePct}%`;
                const wkQuad = toTitleQuad(s.rrgWeekly?.rrgQuadrant ?? s.regime);
                return `${s.sector} ${chgStr} (Weekly: ${wkQuad})`;
              });
        const hasMonthlyInsufficient = (overview.sectorSentiment ?? []).some(
          (s) => s.monthlyRrgStatus === 'INSUFFICIENT_HISTORY'
        );
        const hasMonthlyOk = (overview.sectorSentiment ?? []).some((s) => s.monthlyRrgStatus === 'OK');
        const monthlyRrgText = hasMonthlyInsufficient
          ? 'Monthly RRG: Data kam (Insufficient History)'
          : hasMonthlyOk
            ? 'Monthly RRG: Active'
            : 'Monthly RRG: Unavailable';
        const sectorSummary =
          sectorEntries.length > 0 ? `${sectorEntries.join(' | ')} | ${monthlyRrgText}` : monthlyRrgText;
        const newsItemsBySymbol = new Map<string, ReadonlyArray<BrokerCallCandidateInput>>();
        for (const sym of shortlistSymbols) {
          const cached = getCachedStockNewsSync(sym);
          if (cached?.items && cached.items.length > 0) {
            newsItemsBySymbol.set(sym, cached.items);
          }
        }
        const annSnapForDigest = loadCachedMarketAnnouncementsSnapshot(process.cwd(), {
          asOfDate: sessionDate || undefined,
        });
        const sectorBySymDigest = new Map<string, string>();
        for (const [sKey, sRow] of ctx.screenerBySymbol ?? []) {
          const sec = (sRow.providerSector || '').trim();
          if (sec) sectorBySymDigest.set(sKey, sec);
        }
        const sectorRotationSidecar = buildSectorRotationSidecarFromSources({
          asOfDate: sessionDate || null,
          liveSectorSnapshot: getCachedLiveSectorRotationSnapshot(),
          eodSectorSentiment: overview.sectorSentiment ?? [],
          announcements: annSnapForDigest?.items ?? [],
          catalystSidecarItems: getCachedCatalystSidecar().items,
          sectorBySymbol: sectorBySymDigest,
        });
        const payload = {
          ...buildDailyEodDigestPayload({
            sessionDate,
            marketRegime: swingRadar.regimeVerdict || overview.marketSentiment?.status || 'UNAVAILABLE',
            sectorSummary,
            swingRadarItems: swingRadar.items,
            upcomingResultItems: upcomingRes.items,
            behaviorLedger,
            historyBySymbol: ctx.historyBySymbol,
            announcementsSnapshot: annSnapForDigest,
            newsItemsBySymbol,
          }),
          sectorRotationSidecar,
        };
        const formatted = partitionAndFormatDailyEodDigest(payload);
        const sent = dryRun ? false : await sendDailyEodDigestTelegramAlert(payload);
        return res.json({
          sent,
          dryRun,
          sessionDate,
          mainCount: formatted.mainItems.length,
          eventRiskCount: formatted.eventRiskItems.length,
          excludedQuarantinedCount: formatted.excludedQuarantinedSymbols.length,
          previewText: formatted.text,
          payload,
        });
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  // Historical Signal Log & Evaluated Outcomes
  app.get('/api/signals', (req, res) => {
    try {
      const result = nsePipeline.querySignals({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        setup: typeof req.query.setup === 'string' ? req.query.setup : undefined,
        delivery: typeof req.query.delivery === 'string' ? req.query.delivery : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Portfolio Risk & Position Sizing Calculator
  app.post('/api/risk/calculate', (req, res) => {
    try {
      const result = evaluateRiskControls(req.body);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Isolated Cloud SQL AIMI Store (Event Store, Casebook, Forecast Ledger, Worker Checkpoints)
  app.use('/api/aimi-store', aimiStoreRouter);

  // Automatic & Explicit Fundamental Save-to-Cache (Restricted Strictly to Tier 1-3 Selected Stocks)
  app.post('/api/fundamentals/save-to-cache', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const pauseFundRaw = (process.env.PAUSE_FUNDAMENTALS_SYNC ?? '').trim().toLowerCase();
      const isPaused = pauseFundRaw === 'true' || pauseFundRaw === '1' || pauseFundRaw === 'yes';
      const forceOverride = req.body?.forceSync === true || req.headers['x-force-sync'] === 'true';
      if (isPaused && !forceOverride) {
        return res.status(403).json({
          error: 'Fundamentals synchronization is currently paused (PAUSE_FUNDAMENTALS_SYNC=true). Pass forceSync: true to override.'
        });
      }

      const symbol =
        typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
      const saveAll = Boolean(req.body?.saveAll);

      if (symbol) {
        if (!nsePipeline.isValidCollectableSymbol(symbol)) {
          return res.status(404).json({
            saved: false,
            symbol,
            error: `Symbol ${symbol} is not recognized in the NSE/BSE universe.`,
          });
        }
        const forceBse = req.body?.force !== undefined ? Boolean(req.body.force) : true;
        const result = await saveSymbolFundamentalsToCache(
          symbol,
          nsePipeline.getXbrlFilingsForSymbol(symbol),
          forceBse,
          { isEligible: (s) => nsePipeline.isValidCollectableSymbol(s) }
        );
        if (result.record) {
          await nsePipeline.refreshFundamentalsAndCatalystsAsync();
        }
        const detail = nsePipeline.getStockDetail(symbol);
        return res.json({
          saved: Boolean(result.record),
          symbol,
          totalSavedCount: result.totalSavedCount,
          error: result.error || null,
          summary: detail?.summary ?? null,
          auditEntry: detail?.fundamentalAuditRows?.[0] ?? null,
        });
      }

      if (saveAll) {
        const rawScope =
          typeof req.body?.scope === 'string' ? req.body.scope.toUpperCase() : 'MISSING_OR_OLD';
        const scope: 'MISSING_OR_OLD' | 'NOT_AVAILABLE' | 'LIQUID' | 'ALL' =
          rawScope === 'NOT_AVAILABLE' || rawScope === 'LIQUID' || rawScope === 'ALL'
            ? rawScope
            : 'MISSING_OR_OLD';

        const targets = nsePipeline.getAuditCollectionTargets(scope);
        if (targets.length === 0) {
          return res.json({
            started: false,
            ...getCollectionJobStatus(),
            message: 'All Tier 1–3 and liquid Swing Radar stocks in selected scope are already saved & up to date in cache.',
          });
        }

        const status = startFullFundamentalCollection(
          targets,
          scope,
          nsePipeline.getXbrlBySymbolMap(),
          () => {
            void nsePipeline.refreshFundamentalsAndCatalystsAsync();
          },
          { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
        );
        return res.json({
          started: true,
          ...status,
        });
      }

      return res.status(400).json({
        error: 'Provide either { symbol } or { saveAll: true } in request body.',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live Fundamental Fetcher (Restricted Strictly to Tier 1-3 Selected Stocks)
  app.post('/api/refresh/fundamentals', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const pauseFundRaw = (process.env.PAUSE_FUNDAMENTALS_SYNC ?? '').trim().toLowerCase();
      const isPaused = pauseFundRaw === 'true' || pauseFundRaw === '1' || pauseFundRaw === 'yes';
      const forceOverride = req.body?.forceSync === true || req.headers['x-force-sync'] === 'true';
      if (isPaused && !forceOverride) {
        return res.status(403).json({
          error: 'Fundamentals synchronization is currently paused (PAUSE_FUNDAMENTALS_SYNC=true). Pass forceSync: true to override.'
        });
      }

      const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
      const batchMissing = Boolean(req.body?.batchMissing);
      const limit = Math.min(50, Math.max(1, Number(req.body?.limit ?? 25)));

      let targets: string[] = [];
      let isManualSingleSymbol = false;
      if (symbol) {
        if (!nsePipeline.isValidCollectableSymbol(symbol)) {
          return res.status(404).json({
            error: `Symbol ${symbol} is not recognized in the NSE/BSE universe.`,
          });
        }
        isManualSingleSymbol = true;
        targets = [symbol];
      } else if (batchMissing) {
        targets = nsePipeline.getMissingFundamentalCandidates(limit);
      } else {
        return res.status(400).json({ error: 'Provide either symbol or batchMissing: true.' });
      }

      if (targets.length === 0) {
        return res.json({
          succeeded: [],
          failed: [],
          message: 'All Tier 1–3 and liquid Swing Radar candidates already have complete fundamentals.',
        });
      }

      const forceBse = Boolean(req.body?.forceBse);
      const result = await refreshFundamentalsBatch(targets, nsePipeline.getXbrlBySymbolMap(), forceBse, {
        isEligible: (s) =>
          isManualSingleSymbol
            ? nsePipeline.isValidCollectableSymbol(s)
            : nsePipeline.isSymbolEligibleForFundamentalAudit(s),
      });
      if (result.succeeded.length > 0) {
        await nsePipeline.refreshFundamentalsAndCatalystsAsync();
      }
      return res.json({
        ...result,
        message: `Collected & saved Screener.in + BSE Official + NSE XBRL fundamentals for ${result.succeeded.length}/${targets.length} symbol(s).`,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Fundamental Audit Universe Query (NSE/BSE Mapping & Freshness Tiers)
  app.get('/api/fundamentals/audit', (req, res) => {
    try {
      const result = nsePipeline.queryFundamentalAudit({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        tier: typeof req.query.tier === 'string' ? req.query.tier : undefined,
        exchange: typeof req.query.exchange === 'string' ? req.query.exchange : undefined,
        basis: typeof req.query.basis === 'string' ? req.query.basis : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Tier 1-3 Selected Watchlist Multi-Source Fundamental Collection (NSE XBRL + Screener.in + BSE Official)
  app.post('/api/fundamentals/collect-all', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const rawScope = typeof req.body?.scope === 'string' ? req.body.scope.toUpperCase() : 'MISSING_OR_OLD';
      const scope: 'MISSING_OR_OLD' | 'NOT_AVAILABLE' | 'LIQUID' | 'ALL' =
        rawScope === 'NOT_AVAILABLE' || rawScope === 'LIQUID' || rawScope === 'ALL'
          ? rawScope
          : 'MISSING_OR_OLD';
      const limitNum = Number(req.body?.limit);
      const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(3000, limitNum) : undefined;

      const targets = nsePipeline.getAuditCollectionTargets(scope, limit);
      if (targets.length === 0) {
        return res.json({
          ...getCollectionJobStatus(),
          message: 'All Tier 1–3 and liquid Swing Radar stocks in selected scope already have latest fundamentals.',
        });
      }

      const status = startFullFundamentalCollection(
        targets,
        scope,
        nsePipeline.getXbrlBySymbolMap(),
        () => {
          void nsePipeline.refreshFundamentalsAndCatalystsAsync();
        },
        { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
      );
      return res.json(status);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/fundamentals/collect-status', (_req, res) => {
    res.json(getCollectionJobStatus());
  });

  // Verified Fundamental Data Service (Restricted Strictly to Tier 1-3 Selected Stocks)
  app.get('/api/fundamentals/verified/:symbol', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const sym = String(req.params.symbol || '').trim().toUpperCase();
      if (!sym) {
        return res.status(400).json({ error: 'Symbol is required.' });
      }
      if (!nsePipeline.isValidCollectableSymbol(sym)) {
        return res.status(404).json({
          error: `Symbol ${sym} is not recognized in the NSE/BSE universe.`,
        });
      }
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const forceBseProbe = req.query.bse === '1' || req.query.bse === 'true';
      const allowYahooSupplement = req.query.yahoo !== '0';

      const result = await getVerifiedFundamentals(sym, {
        xbrlFilings: nsePipeline.getXbrlFilingsForSymbol(sym),
        forceRefresh,
        forceBseProbe,
        allowYahooSupplement,
      });

      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/fundamentals/service-health', (_req, res) => {
    try {
      return res.json(getFundamentalServiceHealth());
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/fundamentals/cache/evict', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const symbol =
        typeof req.body?.symbol === 'string' && req.body.symbol.trim()
          ? req.body.symbol.trim().toUpperCase()
          : undefined;
      return res.json(await evictFundamentalCache(symbol));
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Manual / offline XBRL staging validation & diff endpoint (Strictly read-only)
  app.get('/api/fundamentals/offline-xbrl/validate', adminAuth.requireAdminAuth, (_req, res) => {
    try {
      const result = validateOfflineXbrlImport();
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({
        status: 'MISSING_OR_INVALID',
        error: err?.message || 'Internal validation error',
      });
    }
  });

  // Phase 2: Liquid (~500 stocks) Strong Fundamental Vault Query (Bank/NBFC aware)
  app.get('/api/fundamentals/vault', (req, res) => {
    try {
      const minTurnoverNum = Number(req.query.minTurnoverCr);
      const result = nsePipeline.getFundamentalVaultSummary({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        sectorType: typeof req.query.sectorType === 'string' ? req.query.sectorType : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        cap: typeof req.query.cap === 'string' ? req.query.cap : undefined,
        minTurnoverCr:
          Number.isFinite(minTurnoverNum) && minTurnoverNum > 0 ? minTurnoverNum : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Phase 2: Sync Strong Fundamental Vault (Screener Bulk Seed + Official Result Calendar + Deep 4Q/OCF/XBRL Batch + Yahoo Quarantine)
  app.post('/api/fundamentals/sync-vault', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const runBulkSeed = req.body?.runBulkSeed !== false;
      const runCalendarSync = req.body?.runCalendarSync !== false;
      const runDeepBatch = Boolean(req.body?.runDeepBatch);
      const quarantineYahoo = Boolean(req.body?.quarantineYahoo);
      const maxPages =
        Number.isFinite(Number(req.body?.maxPages)) && Number(req.body?.maxPages) > 0
          ? Math.min(40, Number(req.body.maxPages))
          : 15;
      const deepLimit =
        Number.isFinite(Number(req.body?.deepLimit)) && Number(req.body?.deepLimit) > 0
          ? Math.min(250, Number(req.body.deepLimit))
          : 25;
      const minTurnoverNum = Number(req.body?.minTurnoverCr);
      const minAvgTurnoverCr =
        Number.isFinite(minTurnoverNum) && minTurnoverNum > 0 ? minTurnoverNum : undefined;

      const liquidRows = nsePipeline.getLiquidSwingUniverse({ minAvgTurnoverCr });
      const targetSymbols = new Set(liquidRows.map((r) => r.symbol));

      const quarantine = await auditAndQuarantineYahooOverrides({
        applyQuarantine: quarantineYahoo,
      });

      const bulkSeed = runBulkSeed
        ? await fetchScreenerBulkScreenSeed({ maxPages, targetSymbols })
        : null;

      const calendarSync = runCalendarSync
        ? await syncOfficialResultCalendarBatch()
        : null;

      let deepBatch: Record<string, unknown> | null = null;
      if (runDeepBatch) {
        const candidates = nsePipeline.getLiquidSwingVaultTargets({
          scope: 'MISSING_OR_DEEP_PENDING',
          minAvgTurnoverCr,
        });
        const targets = selectFundamentalDeepTargets(
          candidates,
          loadFundamentalDeepAttempts(),
          deepLimit,
        );
        const succeeded: string[] = [];
        const failed: Array<{ symbol: string; error: string }> = [];
        for (let offset = 0; offset < targets.length; offset += 25) {
          const batch = targets.slice(offset, offset + 25);
          const result = await refreshFundamentalsBatch(
            batch,
            nsePipeline.getXbrlBySymbolMap(),
            undefined,
            { isEligible: (s) => nsePipeline.isSymbolEligibleForLiquidVault(s, minAvgTurnoverCr) }
          );
          succeeded.push(...result.succeeded);
          failed.push(...result.failed);
          await recordFundamentalDeepAttempts(batch);
        }
        if (targets.length > 0) {
          await updateVaultSyncMeta({ lastDeepVaultSyncAtUtc: new Date().toISOString() });
        }
        deepBatch = { candidateCount: candidates.length, targetsRequested: targets.length, succeeded, failed };
      }

      await nsePipeline.refreshFundamentalsAndCatalystsAsync();

      return res.json({
        liquidUniverseCount: liquidRows.length,
        quarantine,
        bulkSeed: bulkSeed
          ? {
              pagesFetched: bulkSeed.pagesFetched,
              totalRowsParsed: bulkSeed.totalRowsParsed,
              matchedTargetCount: bulkSeed.matchedTargetCount,
              cacheEnrichedCount: bulkSeed.cacheEnrichedCount,
              warnings: bulkSeed.warnings,
            }
          : null,
        calendarSync,
        deepBatch,
        vaultOverview: nsePipeline.getFundamentalVaultSummary({ minTurnoverCr: minAvgTurnoverCr, limit: 25 }),
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Phase 2: Bulk Official NSE + BSE Forthcoming Result Date Sync
  app.post('/api/results/sync-official-calendar', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const lookaheadNum = Number(req.body?.lookaheadDays);
      const result = await syncOfficialResultCalendarBatch({
        lookaheadDays:
          Number.isFinite(lookaheadNum) && lookaheadNum > 0 ? lookaheadNum : undefined,
      });
      await nsePipeline.refreshFundamentalsAndCatalystsAsync();
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Phase 2: Audit or Quarantine Stale Yahoo-Only Fundamental Overrides
  app.post('/api/fundamentals/quarantine-yahoo', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const applyQuarantine = req.body?.apply === true;
      const result = await auditAndQuarantineYahooOverrides({ applyQuarantine });
      if (applyQuarantine && result.quarantinedUpdatedCount > 0) {
        await nsePipeline.refreshFundamentalsAndCatalystsAsync();
      }
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live NSE Bhavcopy Sync (catches up all missing/invalid sessions across >=30D automatically unless target date given)
  app.post('/api/refresh/bhavcopy', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const targetDate = typeof req.body?.date === 'string' ? req.body.date.trim() : undefined;
      if (targetDate) {
        const result = await fetchNseBhavcopyForDate(targetDate);
        if (result.status === 'DOWNLOADED' || result.status === 'REPAIRED') {
          await nsePipeline.reloadAsync();
          syncT1T2DailySnapshots();
          void dispatchLatestEodLogbookAlerts().catch(() => undefined);
        }
        const archivePersistence = await dispatchBhavcopyArchiveWorkflow();
        return res.json({ ...result, archivePersistence });
      }
      const catchup = await syncLatestBhavcopiesCatchup(30);
      if (catchup.downloadedDates.length > 0 || catchup.repairedDates.length > 0) {
        await nsePipeline.reloadAsync();
        syncT1T2DailySnapshots();
        void dispatchLatestEodLogbookAlerts().catch(() => undefined);
      }
      const overview = nsePipeline.getOverview();
      return res.json({
        status: catchup.downloadedDates.length > 0 ? 'DOWNLOADED' : 'ALREADY_CACHED',
        date: catchup.latestCachedDate,
        downloadedDates: catchup.downloadedDates,
        repairedDates: catchup.repairedDates,
        unavailableDates: catchup.unavailableDates,
        latestSessionDate: overview.latestSessionDate,
        sessionsLoaded: overview.sessionsLoaded,
        bhavcopyHealth: overview.bhavcopyHealth,
        message: catchup.message,
        archivePersistence: await dispatchBhavcopyArchiveWorkflow(),
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // 1-Click Full Scanner Reload: Audit/repair missing & invalid Bhavcopies + Catch up 30D + Sync Bulk/Block + Recompute Pipeline
  app.post('/api/scanner/reload-all', reloadAdminAuth, async (_req, res) => {
    try {
      const archiveRead = await reloadDependencies.syncGitHubBhavcopyArchiveToLocal({ rootDir: options.rootDir ?? process.cwd() });
      const preAudit = reloadDependencies.auditBhavcopyArchiveContinuity({ minSessions: 200, useValidationCache: false });
      let backfilledDates: string[] = [];
      let backfilledRepairedDates: string[] = [];
      let backfilledUnavailableDates: string[] = [];
      let backfillMeetsMinSessions: boolean | null =
        preAudit.validatedFileCount >= 200 && preAudit.missingSessionCount === 0 && preAudit.invalidFileCount === 0;
      if (
        preAudit.validatedFileCount < 200 ||
        preAudit.missingSessionCount > 0 ||
        preAudit.invalidFileCount > 0
      ) {
        const backfill = await reloadDependencies.backfillNseBhavcopiesToMinSessions({
          minSessions: 200,
          targetSessions: 220,
        });
        backfilledDates = backfill.downloadedDates;
        backfilledRepairedDates = backfill.repairedDates;
        backfilledUnavailableDates = backfill.unavailableDates;
        backfillMeetsMinSessions = backfill.meetsMinSessions;
      }
      const catchup = await reloadDependencies.syncLatestBhavcopiesCatchup(30);
      await reloadDependencies.pipeline.reloadAsync();
      reloadDependencies.syncT1T2DailySnapshots();
      void dispatchLatestEodLogbookAlerts().catch(() => undefined);
      const refIso = reloadDependencies.pipeline.getLatestSessionRefIso();
      const bulkStore = await reloadDependencies.syncNseBulkBlockDeals(refIso, { force: true });
      const overview = reloadDependencies.pipeline.getOverview();
      const allRepaired = Array.from(new Set([...backfilledRepairedDates, ...catchup.repairedDates])).sort();
      const allUnavailable = Array.from(new Set([...backfilledUnavailableDates, ...catchup.unavailableDates])).sort();
      const actualBackfillDownloads = backfilledDates.filter((date) => !backfilledRepairedDates.includes(date));
      const allDownloaded = Array.from(new Set([...actualBackfillDownloads, ...catchup.downloadedDates])).sort();
      const backfillUpdatedDates = Array.from(new Set(backfilledDates)).filter(
        (date) => !catchup.downloadedDates.includes(date) && !catchup.repairedDates.includes(date)
      );
      const backfillMessage =
        backfillUpdatedDates.length > 0
          ? `Historical backfill updated ${backfillUpdatedDates.length} date(s).`
          : '';

      return res.json({
        reloaded: true,
        latestSessionDate: overview.latestSessionDate,
        sessionsLoaded: overview.sessionsLoaded,
        totalStocks: overview.funnel.universeMainboard,
        downloadedDates: allDownloaded,
        repairedDates: allRepaired,
        unavailableDates: allUnavailable,
        backfillMeetsMinSessions,
        latestCachedDate: catchup.latestCachedDate,
        todayIstIso: catchup.todayIstIso,
        todayPublishedYet: catchup.todayPublishedYet,
        bhavcopyHealth: overview.bhavcopyHealth,
        bulkDeals30D: bulkStore.deals.length,
        message: [catchup.message, backfillMessage].filter(Boolean).join(' '),
        archiveRead,
        archivePersistence: await reloadDependencies.dispatchBhavcopyArchiveWorkflow(),
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Personal Trade Journal (Persistent Entry/Exit Notes, Sentiment Observations & Lessons Learned)
  app.get('/api/journal', (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
      return res.json({ entries: listTradeJournalEntries(symbol) });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/stock/:symbol/journal', (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      return res.json({ symbol: sym, entries: listTradeJournalEntries(sym) });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/stock/:symbol/journal', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const result = createTradeJournalEntry({
        symbol: sym,
        tradeDate: typeof req.body?.tradeDate === 'string' ? req.body.tradeDate : undefined,
        action: req.body?.action,
        entryPrice: req.body?.entryPrice,
        exitPrice: req.body?.exitPrice,
        stopLoss: req.body?.stopLoss,
        sentiment: req.body?.sentiment,
        setupTag: req.body?.setupTag,
        entryExitNotes: req.body?.entryExitNotes,
        sentimentNotes: req.body?.sentimentNotes,
        lessonsLearned: req.body?.lessonsLearned,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/stock/:symbol/journal/:id', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const id = req.params.id.trim();
      const result = updateTradeJournalEntry(sym, id, req.body || {});
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      return res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/stock/:symbol/journal/:id', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const sym = req.params.symbol.trim().toUpperCase();
      const id = req.params.id.trim();
      const result = deleteTradeJournalEntry(sym, id);
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      return res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // Starred Watchlist & U-Turn Entry Trigger Alerts
  app.get('/api/watchlist', (_req, res) => {
    try {
      return res.json(buildWatchlistResponse(nsePipeline.getAllScreenerRows()));
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/watchlist/toggle', adminAuth.requireAdminAuth, (req, res) => {
    try {
      const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol : '';
      const toggled = toggleWatchlistSymbol(symbol);
      return res.json({
        starred: toggled.starred,
        ...buildWatchlistResponse(nsePipeline.getAllScreenerRows()),
      });
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/watchlist/:symbol', adminAuth.requireAdminAuth, (req, res) => {
    try {
      removeWatchlistSymbol(req.params.symbol);
      return res.json(buildWatchlistResponse(nsePipeline.getAllScreenerRows()));
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
  });

  // Open-Source v3 Swing Trading Bot (Zero API Keys, Zero Fake Data, Paper Trading Default)
  app.get('/api/bot/macro-news', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const overview = nsePipeline.getOverview();
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const data = await getOpenMacroAndNewsDashboard({
        allRows: nsePipeline.getAllScreenerRows(),
        marketSentimentScore: overview.marketSentiment.score,
        ema21BreadthPct: overview.marketSentiment.aboveEma21Pct,
        forceRefresh,
      });
      if (data.regime.nifty50.available) {
        void nsePipeline.refreshNiftyRelativeStrengthFromCacheAsync(false);
      }
      return res.json(data);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/bot/daily-scan', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const rawScope =
        typeof req.query.scope === 'string' ? req.query.scope.toUpperCase() : 'LIQUID_TIERS';
      const scope: 'LIQUID_TIERS' | 'WATCHLIST' | 'DELIV_HIGH' | 'TOP_SECTORS' | 'IPO' =
        rawScope === 'WATCHLIST' ||
        rawScope === 'DELIV_HIGH' ||
        rawScope === 'TOP_SECTORS' ||
        rawScope === 'IPO'
          ? rawScope
          : 'LIQUID_TIERS';
      const limit =
        typeof req.query.limit === 'string' && Number.isFinite(Number(req.query.limit))
          ? Number(req.query.limit)
          : 12;
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const result = await runDailyBotScanner({ scope, q, limit, forceRefresh });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/bot/stock/:symbol', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const analysis = await analyzeStockWithV3Bot(req.params.symbol, { forceRefresh });
      return res.json(analysis);
    } catch (err) {
      const msg = (err as Error).message || 'Bot evaluation failed.';
      return res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  app.get('/api/bot/stock/:symbol/backtest', async (req, res) => {
    try {
      const holdDays =
        typeof req.query.holdDays === 'string' ? Number(req.query.holdDays) : undefined;
      const stopPct =
        typeof req.query.stopPct === 'string' ? Number(req.query.stopPct) : undefined;
      const targetPct =
        typeof req.query.targetPct === 'string' ? Number(req.query.targetPct) : undefined;
      const report = await runBotBacktestFramework(req.params.symbol, {
        holdDays: Number.isFinite(holdDays) ? holdDays : undefined,
        stopPct: Number.isFinite(stopPct) ? stopPct : undefined,
        targetPct: Number.isFinite(targetPct) ? targetPct : undefined,
      });
      return res.json(report);
    } catch (err) {
      const msg = (err as Error).message || 'Bot backtest failed.';
      return res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  // Multi-Filter Confluence Recommended Stocks + Open-Source Research Briefs
  app.get('/api/bot/recommendations', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const limit =
        typeof req.query.limit === 'string' && Number.isFinite(Number(req.query.limit))
          ? Number(req.query.limit)
          : 8;
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const result = await recommendStocksWithOpenAnalysis({ limit, forceRefresh });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live Checking Price Quote (nse-bse-api primary + Yahoo Finance free fallback — DATA NOT AVAILABLE if unreachable)
  app.get('/api/stock/:symbol/live-quote', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const quote = await fetchLiveStockQuoteWithFallback(req.params.symbol, forceRefresh);
      return res.json(quote);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Batch Live Checking Quotes for Screener & Swing Radar Page (max 50 symbols; includes Pre-Market IEP 09:00-09:15 IST)
  app.post('/api/stocks/live-quotes', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols.filter((s: unknown): s is string => typeof s === 'string')
        : [];
      const forceRefresh = req.body?.refresh === true || req.body?.refresh === '1';
      const quotes = await fetchBatchLiveYahooQuotes(symbols, forceRefresh);

      if (getIndianMarketSessionInfo().sessionWindow === 'PRE_MARKET') {
        const preOpenTargets = symbols
          .map((s: string) => s.trim().toUpperCase())
          .filter(Boolean)
          .slice(0, 12);
        await Promise.allSettled(
          preOpenTargets.map(async (sym: string) => {
            const qRes = await defaultIndianStockDataService.getLiveQuote(sym, { forceRefresh });
            if (qRes.ok && qRes.data && qRes.data.preOpenIep) {
              const base = quotes[sym];
              if (base) {
                quotes[sym] = {
                  ...base,
                  preOpenIep: qRes.data.preOpenIep,
                  preOpenChangePct: qRes.data.preOpenChangePct ?? null,
                  preOpenVolume: qRes.data.preOpenVolume ?? null,
                };
              }
            }
          })
        );
      }

      return res.json({
        fetchedAtUtc: new Date().toISOString(),
        quotes,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Daily T1 & T2 Report (All Stocks + IPO Sector + Yesterday/Today Memory + Daily Repeaters)
  app.get('/api/reports/t1-t2', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const includeLive = req.query.live === '1' || req.query.live === 'true';
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const report = await buildT1T2DailyReport({ includeLive, forceRefresh });
      return res.json({ ...report, recentHistoryComplete: nsePipeline.isRecentHistoryComplete() });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/reports/t1-t2/csv', adminAuth.requireAdminOnRefresh, async (req, res) => {
    try {
      const includeLive = req.query.live !== '0';
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const report = await buildT1T2DailyReport({ includeLive, forceRefresh });
      const csv = formatT1T2ReportCsv(report);
      const filename = `T1_T2_Daily_Report_${report.todayDate || 'latest'}.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(csv);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Paper Trading BUY / SELL Journal & Strategy Profit Analytics
  app.get('/api/paper-trades', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
      const fetchLive = req.query.live !== '0';
      const summary = await listPaperPortfolioSummary({ symbol, fetchLive });
      return res.json(summary);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/paper-trades/sync', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const clientTrades = Array.isArray(req.body?.trades) ? req.body.trades : [];
      const deletedIds = Array.isArray(req.body?.deletedIds) ? req.body.deletedIds : [];
      const fetchLive = req.body?.fetchLive !== false;
      const result = await syncPaperTrades({ clientTrades, deletedIds, fetchLive });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/paper-trades/buy', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const result = await createPaperBuyTrade({
        symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : '',
        quantity: req.body?.quantity,
        entryPrice: req.body?.entryPrice,
        stopLoss: req.body?.stopLoss,
        targetPrice: req.body?.targetPrice,
        strategyTag: req.body?.strategyTag,
        notes: req.body?.notes,
        setupMetadata: req.body?.setupMetadata,
        preferLive: req.body?.preferLive !== false,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/paper-trades/:id/sell', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const result = await closePaperSellTrade(req.params.id, {
        exitPrice: req.body?.exitPrice,
        notes: req.body?.notes,
      });
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message || 'Paper sell failed.';
      return res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/paper-trades/:id', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const portfolio = await deletePaperTrade(req.params.id);
      return res.json(portfolio);
    } catch (err) {
      const msg = (err as Error).message || 'Delete failed.';
      return res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // ECMS Gemini Evidence-Aware Research (Untouched ECMS Workflow)
  app.post('/api/ecms/gemini-research', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol : '';
      const useSearchGrounding = Boolean(req.body?.useSearchGrounding);
      if (!symbol.trim()) {
        return res.status(400).json({ error: 'Symbol is required.' });
      }
      const stock = nsePipeline.getStockDetail(symbol);
      if (!stock) {
        return res.status(404).json({ error: `Symbol ${symbol.toUpperCase()} not found.` });
      }
      const report = await runEcmsGeminiResearch(stock, useSearchGrounding);
      return res.json(report);
    } catch (err) {
      const message = (err as Error).message || 'Gemini research failed.';
      const status = message.includes('GEMINI_API_KEY') ? 503 : 500;
      return res.status(status).json({ error: message });
    }
  });

  // Search-Grounded AI Market & Stock Research Desk (gemini-4-hydrogen + Google Search)
  app.post('/api/ai/research-chat', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!query) {
        return res.status(400).json({ error: 'Research question is required.' });
      }
      if (query.length > 2000) {
        return res.status(400).json({ error: 'Research question exceeds 2000 characters.' });
      }

      const rawSymbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
      const attachMarketOverview = Boolean(req.body?.attachMarketOverview);
      const stockContext = rawSymbol ? nsePipeline.getStockDetail(rawSymbol) : null;
      const overviewContext = !stockContext && attachMarketOverview ? nsePipeline.getOverview() : null;
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      const rawLang = typeof req.body?.language === 'string' ? req.body.language.trim() : 'hinglish';
      const language: SetupIntelligenceLanguage =
        rawLang === 'hi' || rawLang === 'en' || rawLang === 'hinglish' ? rawLang : 'hinglish';

      const report = await runSearchGroundedMarketResearch({
        query,
        symbol: rawSymbol || undefined,
        stockContext,
        overviewContext,
        history,
        language,
      });
      return res.json(report);
    } catch (err) {
      const message = (err as Error).message || 'AI Search-Grounded research failed.';
      const status = message.includes('GEMINI_API_KEY')
        ? 503
        : /\b429\b|RESOURCE_EXHAUSTED/i.test(message)
          ? 429
          : 500;
      return res.status(status).json({ error: message });
    }
  });

  // On-Demand AI Swing Setup Intelligence (Strict V8 facts + Gemini or honest deterministic fallback)
  app.post('/api/stock/:symbol/setup-intelligence', adminAuth.requireAdminAuth, async (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!symbol) {
        return res.status(400).json({ error: 'Symbol is required.' });
      }
      const stock = nsePipeline.getStockDetail(symbol);
      if (!stock) {
        return res.status(404).json({ error: `Symbol ${symbol} not found in NSE Mainboard dataset.` });
      }
      const rawLang = typeof req.body?.language === 'string' ? req.body.language.trim() : 'hinglish';
      const language: SetupIntelligenceLanguage =
        rawLang === 'hi' || rawLang === 'en' || rawLang === 'hinglish' ? rawLang : 'hinglish';
      const rawLivePrice = req.body?.livePrice;
      const livePrice =
        typeof rawLivePrice === 'number' && Number.isFinite(rawLivePrice) && rawLivePrice > 0
          ? rawLivePrice
          : null;
      const catalystData =
        req.body?.catalystData && typeof req.body.catalystData === 'object'
          ? req.body.catalystData
          : null;
      const stockNews =
        req.body?.stockNews && typeof req.body.stockNews === 'object'
          ? req.body.stockNews
          : null;

      const report = await runSwingSetupIntelligence({
        stock,
        catalystData,
        stockNews,
        livePrice,
        language,
      });
      return res.json(report);
    } catch (err) {
      const message = (err as Error).message || 'Setup intelligence generation failed.';
      return res.status(500).json({ error: message });
    }
  });

  // Guarantee unmatched /api/* endpoints always return JSON rather than SPA index.html
  app.use('/api', (req, res) => {
    res.status(404).type('application/json').json({
      error: `API route not found: ${req.method} ${req.originalUrl}`,
    });
  });

  // Guarantee /api/* errors (including malformed JSON bodies) return structured JSON instead of HTML
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        return next(err);
      }
      const errObj = err as { status?: number; statusCode?: number; type?: string };
      const isParseError = errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError;
      const rawStatus =
        typeof errObj?.statusCode === 'number'
          ? errObj.statusCode
          : typeof errObj?.status === 'number'
            ? errObj.status
            : 500;
      const status = isParseError
        ? 400
        : rawStatus >= 400 && rawStatus < 600
          ? rawStatus
          : 500;
      const message = isParseError
        ? 'Invalid JSON request payload.'
        : err instanceof Error
          ? err.message
          : 'Internal server error.';
      return res.status(status).type('application/json').json({ error: message });
    }
  );

  let viteInstance: { close: () => Promise<void> } | null = null;
  if (options.serveFrontend !== false) {
    const rootDir = options.rootDir ?? process.cwd();
    const distDir = path.resolve(rootDir, 'dist');
    const distIndexFile = path.join(distDir, 'index.html');
    const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distIndexFile);

    if (isProd) {
      app.use(express.static(distDir));
      app.use(
        (
          err: NodeJS.ErrnoException,
          req: express.Request,
          res: express.Response,
          next: express.NextFunction
        ) => {
          if (err && err.code === 'ENOENT' && !req.path.startsWith('/api/')) {
            if (res.headersSent) return next(err);
            return res
              .status(503)
              .set('Retry-After', '2')
              .type('text/plain')
              .send('Frontend bundle is rebuilding. Retrying shortly.');
          }
          return next(err);
        }
      );
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/assets/')) {
          return res.status(404).type('text/plain').send('Asset not found.');
        }
        if (!fs.existsSync(distIndexFile)) {
          return res
            .status(503)
            .set('Retry-After', '2')
            .type('text/plain')
            .send('Frontend bundle is rebuilding. Retrying shortly.');
        }
        res.sendFile(distIndexFile, (err) => {
          if (!err) return;
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' && !res.headersSent) {
            res
              .status(503)
              .set('Retry-After', '2')
              .type('text/plain')
              .send('Frontend bundle is rebuilding. Retrying shortly.');
            return;
          }
          if (!res.headersSent) next(err);
        });
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const disableHmr = process.env.DISABLE_HMR === 'true';
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true,
          hmr: !disableHmr,
          ws: disableHmr ? false : undefined,
          watch: disableHmr ? null : undefined,
        },
        appType: 'spa',
      });
      viteInstance = vite;
      app.use(vite.middlewares);
    }
  }

  app.locals.__viteInstance = viteInstance;
  return app;
}

export async function startServer() {
  assertProductionSecurityConfig();
  if (!process.listenerCount('unhandledRejection')) {
    process.on('unhandledRejection', (reason) => {
      console.error('Unhandled background promise rejection:', reason instanceof Error ? reason.message : reason);
    });
  }
  const app = await createExpressApp();

  let agentFeedScheduler: AgentFeedScheduler | null = null;
  let agentEventConsumerScheduler: AgentEventConsumerScheduler | null = null;
  let agentPriceContextRefreshScheduler: AgentPriceContextRefreshScheduler | null = null;
  let agentForecastLifecycleScheduler: AgentForecastLifecycleScheduler | null = null;
  let agentForecastGenerationScheduler: AgentForecastGenerationScheduler | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let startupQueuePromise: Promise<void> | null = null;
  let startupShutdownRequested = false;
  let pendingStartupFundRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`NSE V8 & ECMS Research server running at http://${HOST}:${PORT}`);

    // Single sequential background queue after port 3000 binds so heavy tasks never overlap and spike VmHWM
    startupTimer = setTimeout(() => {
      startupTimer = null;
      startupQueuePromise = (async () => {
        const rootDir = process.cwd();
        const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
        let preLoadGithubSyncRan = false;
        try {
          if (!hasSufficientLocalBhavcopyCache(rootDir)) {
            preLoadGithubSyncRan = true;
            await syncGitHubBhavcopyArchiveToLocal({ rootDir });
          }
          await nsePipeline.ensureLoadedAsync();
          syncT1T2DailySnapshots();
        } catch (err) {
          console.error('Startup dataset warmup error:', (err as Error).message);
        }
        if (startupShutdownRequested) return;

        await sleep(3000);
        if (startupShutdownRequested) return;

        // Sequential startup catchup: GitHub archive + NSE Bhavcopy + 30D Bulk/Block + Quote Calendar + Deferred Fundamental Collector
        try {
          const postGithubSync = preLoadGithubSyncRan
            ? { downloadedFiles: 0 }
            : await syncGitHubBhavcopyArchiveToLocal({ rootDir });
          if (postGithubSync.downloadedFiles > 0) {
            await nsePipeline.reloadAsync();
            syncT1T2DailySnapshots();
          }
          const preAudit = await auditBhavcopyArchiveContinuityAsync({
            minSessions: 200,
            useValidationCache: true,
          });
          let backfilledCount = 0;
          if (
            preAudit.validatedFileCount < 200 ||
            !preAudit.recentHistoryComplete ||
            preAudit.invalidFileCount > 0
          ) {
            const backfill = await backfillNseBhavcopiesToMinSessions({
              minSessions: 200,
              targetSessions: 220,
            });
            backfilledCount = backfill.downloadedDates.length;
            if (backfilledCount > 0) {
              console.log(backfill.message);
            }
          }
          const prevNiftyCacheFile = path.join(rootDir, 'data', 'research', 'nifty50_benchmark_cache.json');
          const prevNiftyMtimeMs = fs.existsSync(prevNiftyCacheFile)
            ? fs.statSync(prevNiftyCacheFile).mtimeMs
            : 0;
          const niftySync = await syncNifty50BenchmarkCache({
            referenceIsoDate: nsePipeline.getLatestSessionRefIso(),
          });
          const nextNiftyMtimeMs = fs.existsSync(prevNiftyCacheFile)
            ? fs.statSync(prevNiftyCacheFile).mtimeMs
            : 0;
          if (niftySync && niftySync.bars.length > 0 && nextNiftyMtimeMs !== prevNiftyMtimeMs) {
            await nsePipeline.refreshNiftyRelativeStrengthFromCacheAsync(true);
          }

          const catchup = await syncLatestBhavcopiesCatchup(30);
          const latestRefIso = nsePipeline.getLatestSessionRefIso();
          const hasNewerSessionDownloaded = catchup.downloadedDates.some((d) => d > latestRefIso);
          const needsReload =
            !nsePipeline.isLoaded() ||
            !nsePipeline.isRecentHistoryComplete() ||
            backfilledCount > 0 ||
            hasNewerSessionDownloaded ||
            catchup.repairedDates.length > 0;

          if (needsReload) {
            console.log(
              `Startup Bhavcopy catchup synced: ${
                catchup.downloadedDates.length > 0
                  ? catchup.downloadedDates.join(', ')
                  : postGithubSync.downloadedFiles > 0
                    ? `${postGithubSync.downloadedFiles} GitHub archive file(s)`
                    : `${backfilledCount} historical sessions`
              }`
            );
            await nsePipeline.reloadAsync();
            syncT1T2DailySnapshots();
            await syncNifty50BenchmarkCache({
              referenceIsoDate: nsePipeline.getLatestSessionRefIso(),
              forceRefresh: true,
            });
            await nsePipeline.refreshNiftyRelativeStrengthFromCacheAsync(true);
          }

          // Run shortlist-gated announcements warmup and EOD logbook/brain dispatch ONCE after catchup settles
          try {
            const shortlistContext = await gatherActiveShortlistForAnnouncements();
            await getMarketAnnouncementsDashboard({
              ...shortlistContext,
              rootDir,
            });
          } catch {
            // Non-fatal announcements warmup error
          }
          await sleep(1000);
          await dispatchLatestEodLogbookAlerts().catch(() => undefined);
          await sleep(1000);

          const refIso = nsePipeline.getLatestSessionRefIso();
          await syncNseBulkBlockDeals(refIso);
          if (startupShutdownRequested) return;

          let startupFundRefreshDirty = false;
          const scheduleDeferredFundRefresh = () => {
            if (startupShutdownRequested) return;
            startupFundRefreshDirty = true;
            if (pendingStartupFundRefreshTimer) return;
            const pollAndRun = () => {
              pendingStartupFundRefreshTimer = null;
              if (startupShutdownRequested) return;
              if (getCollectionJobStatus().running) {
                pendingStartupFundRefreshTimer = setTimeout(pollAndRun, 15_000).unref();
                return;
              }
              if (!startupFundRefreshDirty) return;
              startupFundRefreshDirty = false;
              void nsePipeline.refreshFundamentalsAndCatalystsAsync().catch(() => undefined);
            };
            pendingStartupFundRefreshTimer = setTimeout(pollAndRun, 5_000).unref();
          };

          const catalystCacheFile = path.join(
            rootDir,
            'data',
            'research',
            'catalysts_cache.json'
          );
          let lastQuoteSyncMs = 0;
          if (fs.existsSync(catalystCacheFile)) {
            try {
              const raw = JSON.parse(fs.readFileSync(catalystCacheFile, 'utf-8')) as {
                lastUniverseQuoteSyncUtc?: string;
              };
              if (raw?.lastUniverseQuoteSyncUtc) {
                lastQuoteSyncMs = Date.parse(raw.lastUniverseQuoteSyncUtc) || 0;
              }
            } catch {
              lastQuoteSyncMs = 0;
            }
          }

          if (!lastQuoteSyncMs || Date.now() - lastQuoteSyncMs > 6 * 60 * 60 * 1000) {
            await syncUniverseQuoteCalendarAndIpo(
              nsePipeline.getAllSymbols(),
              refIso,
              () => {
                startupFundRefreshDirty = true;
              }
            );
          }
          if (startupShutdownRequested) return;

          const pauseFundRaw = (process.env.PAUSE_FUNDAMENTALS_SYNC ?? '').trim().toLowerCase();
          const startupFundAutoEnabled =
            pauseFundRaw === 'false' ||
            pauseFundRaw === '0' ||
            process.env.ENABLE_STARTUP_FUNDAMENTALS_SYNC === 'true';

          let startedCollection = false;
          if (startupShutdownRequested) return;
          if (startupFundAutoEnabled && !getCollectionJobStatus().running) {
            const missingTargets = nsePipeline.getAuditCollectionTargets('MISSING_OR_OLD', 20);
            if (missingTargets.length > 0) {
              startedCollection = true;
              startFullFundamentalCollection(
                missingTargets,
                'AUTO_MISSING_OR_OLD',
                nsePipeline.getXbrlBySymbolMap(),
                scheduleDeferredFundRefresh,
                { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
              );
            }
          }

          // Only run a single fundamentals/catalysts refresh after the startup batch settles
          if (startupShutdownRequested) return;
          if (startupFundRefreshDirty && !startedCollection && !getCollectionJobStatus().running) {
            startupFundRefreshDirty = false;
            await nsePipeline.refreshFundamentalsAndCatalystsAsync();
          }
        } catch (err) {
          console.error('Startup background sync warning:', (err as Error).message);
        }
        if (startupShutdownRequested) return;

        try {
          const hydration = await hydrateAllAimiStoresFromSql();
          if (hydration.sqlConfigured) {
            console.log(
              `[AIMI SQL hydration] eventStore=${hydration.eventStore?.status ?? 'SKIP'}, casebook=${hydration.casebook?.status ?? 'SKIP'}, forecastLedger=${hydration.forecastLedger?.status ?? 'SKIP'}, brainBrief=${hydration.brainBrief?.status ?? 'SKIP'}`,
            );
            const hydrationEntries: Array<[string, { status?: string; error?: string } | undefined]> = [
              ['eventStore', hydration.eventStore],
              ['casebook', hydration.casebook],
              ['forecastLedger', hydration.forecastLedger],
              ['brainBrief', hydration.brainBrief],
              ['forecastGenerationWorker', hydration.forecastGenerationWorker],
              ['forecastLifecycleWorker', hydration.forecastLifecycleWorker],
              ['feedPoller', hydration.feedPoller],
              ['priceContextRefresh', hydration.priceContextRefresh],
            ];
            for (const [storeName, entry] of hydrationEntries) {
              if (entry?.status === 'ERROR') {
                void agentOpsAlert.emitAlert({
                  worker: storeName,
                  kind: 'SQL_HYDRATION_FAILURE',
                  reasonCode: 'HYDRATION_ERROR',
                  summary: `${storeName} SQL hydration failed (${sanitizeOpsAlertText(entry.error ?? 'error', 140)}).`,
                });
              }
            }
          }
        } catch (error) {
          const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
          console.warn('[AIMI SQL hydration] startup check fell back to local stores:', safeErr);
          void agentOpsAlert.emitAlert({
            worker: 'aimi_sql_hydration',
            kind: 'SQL_HYDRATION_FAILURE',
            reasonCode: 'STARTUP_EXCEPTION',
            summary: `Startup SQL hydration fell back to local stores (${safeErr}).`,
          });
        }
        if (startupShutdownRequested) return;

        try {
          await hydrateScheduleCatchupFromSql();
          const catchup = await runMissedScheduleCatchup({ trigger: 'STARTUP' });
          const summaryText = catchup.outcomes.map((o) => `${o.window}=${o.status}`).join(', ');
          console.log(`[AIMI schedule catchup] ${catchup.sessionDateIst}: ${summaryText}`);
        } catch (error) {
          const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
          console.warn('[AIMI schedule catchup] startup check warning:', safeErr);
          void agentOpsAlert.emitAlert({
            worker: 'agent_schedule_catchup',
            kind: 'CATCHUP_FAILURE',
            reasonCode: 'STARTUP_EXCEPTION',
            summary: `Startup schedule catch-up failed (${safeErr}).`,
          });
        }
        if (startupShutdownRequested) return;

        const schedulerEnabled = (process.env.AIMI_FEED_SCHEDULER_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
        if (schedulerEnabled && !agentFeedScheduler) {
          try {
            const configuredInterval = Number(process.env.AIMI_FEED_POLL_INTERVAL_MS);
            agentFeedScheduler = startAgentFeedScheduler({
              intervalMs: Number.isFinite(configuredInterval) && configuredInterval > 0 ? configuredInterval : undefined,
              onCycle: (result) => {
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'feedPoller',
                  status: result.status,
                  reasonCode: 'CYCLE_UNAVAILABLE',
                });
              },
              onError: (error) => {
                const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
                console.error('[AIMI feed poll] cycle failed:', safeErr);
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'feedPoller',
                  status: 'ERROR',
                  reasonCode: 'CYCLE_ERROR',
                  summary: `feedPoller cycle error (${safeErr}).`,
                });
              },
            });
            console.log('[AIMI feed poll] scheduler started.');
          } catch (error) {
            console.error('[AIMI feed poll] scheduler could not start:', error instanceof Error ? error.message : String(error));
          }
        }

        const consumerEnabled = (process.env.AIMI_EVENT_CONSUMER_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
        if (consumerEnabled && !agentEventConsumerScheduler) {
          try {
            const configuredInterval = Number(process.env.AIMI_EVENT_CONSUMER_INTERVAL_MS);
            agentEventConsumerScheduler = startAgentEventConsumerScheduler({
              intervalMs: Number.isFinite(configuredInterval) && configuredInterval > 0 ? configuredInterval : undefined,
              onError: (error) => {
                const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
                console.error('[AIMI event consumer] cycle failed:', safeErr);
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'eventConsumer',
                  status: 'ERROR',
                  reasonCode: 'CYCLE_ERROR',
                  summary: `eventConsumer cycle error (${safeErr}).`,
                });
              },
            });
            console.log('[AIMI event consumer] scheduler started.');
          } catch (error) {
            console.error('[AIMI event consumer] scheduler could not start:', error instanceof Error ? error.message : String(error));
          }
        }

        const forecastLifecycleEnabled = (process.env.AIMI_FORECAST_LIFECYCLE_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
        if (forecastLifecycleEnabled && !agentForecastLifecycleScheduler) {
          try {
            const configuredInterval = Number(process.env.AIMI_FORECAST_LIFECYCLE_INTERVAL_MS);
            agentForecastLifecycleScheduler = startAgentForecastLifecycleScheduler({
              intervalMs: Number.isFinite(configuredInterval) && configuredInterval > 0 ? configuredInterval : undefined,
              onCycle: (result) => {
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'forecastLifecycle',
                  status: result.status,
                  reasonCode: 'CYCLE_UNAVAILABLE',
                });
              },
              onError: (error) => {
                const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
                console.error('[AIMI forecast lifecycle] cycle failed:', safeErr);
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'forecastLifecycle',
                  status: 'ERROR',
                  reasonCode: 'CYCLE_ERROR',
                  summary: `forecastLifecycle cycle error (${safeErr}).`,
                });
              },
            });
            console.log('[AIMI forecast lifecycle] scheduler started.');
          } catch (error) {
            console.error('[AIMI forecast lifecycle] scheduler could not start:', error instanceof Error ? error.message : String(error));
          }
        }

        const forecastGenerationEnabled = (process.env.AIMI_FORECAST_GENERATION_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
        if (forecastGenerationEnabled && !agentForecastGenerationScheduler) {
          try {
            const configuredInterval = Number(process.env.AIMI_FORECAST_GENERATION_INTERVAL_MS);
            agentForecastGenerationScheduler = startAgentForecastGenerationScheduler({
              intervalMs: Number.isFinite(configuredInterval) && configuredInterval > 0 ? configuredInterval : undefined,
              onCycle: (result) => {
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'forecastGeneration',
                  status: result.status,
                  reasonCode: 'CYCLE_UNAVAILABLE',
                });
              },
              onError: (error) => {
                const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
                console.error('[AIMI forecast generation] cycle failed:', safeErr);
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'forecastGeneration',
                  status: 'ERROR',
                  reasonCode: 'CYCLE_ERROR',
                  summary: `forecastGeneration cycle error (${safeErr}).`,
                });
              },
            });
            console.log('[AIMI forecast generation] scheduler started.');
          } catch (error) {
            console.error('[AIMI forecast generation] scheduler could not start:', error instanceof Error ? error.message : String(error));
          }
        }

        const priceContextEnabled = (process.env.AIMI_PRICE_CONTEXT_REFRESH_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
        if (priceContextEnabled && !agentPriceContextRefreshScheduler) {
          try {
            const configuredInterval = Number(process.env.AIMI_PRICE_CONTEXT_REFRESH_INTERVAL_MS);
            agentPriceContextRefreshScheduler = startAgentPriceContextRefreshScheduler({
              intervalMs: Number.isFinite(configuredInterval) && configuredInterval > 0 ? configuredInterval : undefined,
              onCycle: (result) => {
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'priceContextRefresh',
                  status: result.status,
                  reasonCode: 'CYCLE_UNAVAILABLE',
                });
              },
              onError: (error) => {
                const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
                console.error('[AIMI price context refresh] cycle failed:', safeErr);
                void agentOpsAlert.recordWorkerOutcome({
                  worker: 'priceContextRefresh',
                  status: 'ERROR',
                  reasonCode: 'CYCLE_ERROR',
                  summary: `priceContextRefresh cycle error (${safeErr}).`,
                });
              },
            });
            console.log('[AIMI price context refresh] scheduler started.');
          } catch (error) {
            console.error('[AIMI price context refresh] scheduler could not start:', error instanceof Error ? error.message : String(error));
          }
        }
      })();
      void startupQueuePromise.catch((error) => {
        console.error('Startup queue escaped its guarded stages:', error instanceof Error ? error.message : error);
      });
    }, 150);
  });

  httpServer.on('error', (err) => {
    console.error('HTTP server bind/runtime error:', err);
  });

  const shutdownController = createGracefulShutdown({
    signalSource: process,
    cancelPendingStartup: () => {
      startupShutdownRequested = true;
      if (pendingStartupFundRefreshTimer) {
        clearTimeout(pendingStartupFundRefreshTimer);
        pendingStartupFundRefreshTimer = null;
      }
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
    },
    stopSchedulers: () => {
      const stopErrors = stopAllSchedulers([
        agentFeedScheduler ? () => agentFeedScheduler?.stop() : null,
        agentEventConsumerScheduler ? () => agentEventConsumerScheduler?.stop() : null,
        agentForecastLifecycleScheduler ? () => agentForecastLifecycleScheduler?.stop() : null,
        agentForecastGenerationScheduler ? () => agentForecastGenerationScheduler?.stop() : null,
        agentPriceContextRefreshScheduler ? () => agentPriceContextRefreshScheduler?.stop() : null,
      ]);
      agentFeedScheduler = null;
      agentEventConsumerScheduler = null;
      agentForecastLifecycleScheduler = null;
      agentForecastGenerationScheduler = null;
      agentPriceContextRefreshScheduler = null;
      if (stopErrors.length > 0) {
        throw new Error(`Scheduler shutdown failures: ${stopErrors.map((error) => error instanceof Error ? error.message : String(error)).join('; ')}`);
      }
    },
    getStartupQueue: () => startupQueuePromise,
    closeVite: async () => {
      const vite = app.locals.__viteInstance as { close: () => Promise<void> } | null;
      if (vite) await vite.close();
    },
    closeHttpServer: () => new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve())),
    exit: (code) => process.exit(code),
    onError: (error) => console.error('Graceful shutdown error:', error instanceof Error ? error.message : error),
    startupDrainTimeoutMs: 8_000,
    hardTimeoutMs: 10_000,
  });
  shutdownController.install();
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
