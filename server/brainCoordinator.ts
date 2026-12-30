import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { agentEventCasebook } from './agentEventCasebook.ts';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { buildAgentBrainForecastContext, type AgentBrainForecastContext } from './agentBrainForecastContext.ts';
import { nsePipeline } from './nsePipeline.ts';
import { buildRadarLogbook } from './radarLogbook.ts';
import { syncT1T2DailySnapshots } from './t1T2ReportStore.ts';
import { institutionalFootprintStore } from './institutionalFootprintStore.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { getOpenMacroAndNewsDashboard, loadMacroDashboardDiskCache, loadNiftyBenchmarkCache } from './openMacroNewsEngine.ts';
import {
  getCachedLiveSectorRotationSnapshot,
  getLiveSectorRotationDashboard,
} from './services/liveSectorFeedService.ts';
import {
  buildMarketAnnouncementScopeFingerprint,
  getMarketAnnouncementsDashboard,
  loadCachedMarketAnnouncementsSnapshot,
} from './services/marketAnnouncementFeed.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { getTelegramAlertsPersistenceStatus, sendBrainDailyDigestTelegramAlert, type TelegramDedupPersistenceStatus } from './telegramAlerts.ts';
import {
  selectTopBrokerCallShadowNoteForSymbol,
  type BrokerCallCandidateInput,
  type BrokerCallShadowNote,
} from './brokerCallExtractor.ts';
import { getCachedStockNewsSync } from './stockNewsFetcher.ts';
import {
  computeObservationSnapshot,
  type ObservationSnapshot,
} from './brainObservationDNA.ts';
import { isPublishedOnOrBeforeAsOfDate } from './shortlistCatalystNormalizer.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import {
  buildShortlistDebatePass,
  MAX_SHORTLIST_DEBATE_ITEMS,
  type ShortlistDebateCandidateInput,
  type ShortlistDebateResult,
} from './shortlistDebatePass.ts';
import {
  buildSlPostMortemReport,
  isValidSlPostMortemReport,
  selectRecentSlPostMortemEvents,
  buildSlPostMortemInputFromHistory,
  type SlPostMortemInput,
  type SlPostMortemReport,
} from './slPostMortemTagger.ts';
import {
  loadUniverseMembershipSnapshot,
  resolveUniverseMembership,
} from './universeMembership.ts';
import {
  evaluateUniverseTrendTemplateReadOnly,
  formatTrendTemplateBriefLine,
  type TrendTemplateReadOnlyTelemetry,
  type UniverseTrendTemplateSummary,
} from './trendTemplateShadow.ts';
import {
  getCachedCatalystSidecar,
  type CatalystSidecarSnapshot,
  type CatalystSidecarFreshness,
} from './catalystSidecar.ts';
import {
  buildSectorRotationSidecarFromSources,
  isValidSectorRotationSidecarReport,
  type SectorRotationSidecarReport,
} from './sectorRotationSidecar.ts';
import {
  evaluateCatalystShadowStrategies,
  type CatalystShadowEvaluationReport,
} from './catalystShadowEvaluator.ts';
import type { MacroNewsItem, ShadowExitAggregateStats, ShadowFilterBucketStats } from '../src/types/trading.ts';
import {
  DEFAULT_BRAIN_DIR,
  getBrainDeskFilePath,
  hasCurrentStrategyDiscoveryRules,
  loadInstitutionalDesk,
  loadRadarLogbookDesk,
  loadSectorWatchDesk,
  loadStrategyDiscoveryDesk,
  loadVolatilityBreakoutDesk,
  runInstitutionalDesk,
  runRadarLogbookDesk,
  runSectorWatchDesk,
  runStrategyDiscoveryDesk,
  runVolatilityBreakoutDesk,
  type BrainDeskInputs,
  type InstitutionalDeskSnapshot,
  type RadarLogbookDeskSnapshot,
  type SectorWatchDeskSnapshot,
  type StrategyDiscoveryDeskSnapshot,
  type VolatilityBreakoutDeskSnapshot,
} from './brainDepartments.ts';

export const BRAIN_MODEL = 'gemini-3.5-flash-lite';
export const BRAIN_TIMEOUT_MS = 15_000;

async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface BrainAnomaly {
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  sourceDesk:
    | 'radarLogbookDesk'
    | 'institutionalDesk'
    | 'volatilityBreakoutDesk'
    | 'sectorWatchDesk'
    | 'strategyDiscoveryDesk'
    | 'coordinator';
  title: string;
  detail: string;
}

export type BrainReportCycleType = 'MORNING' | 'EOD' | 'RISK_REFRESH';

export interface BrainBriefSnapshot {
  cycleType?: BrainReportCycleType;
  reportWindowStartUtc?: string | null;
  reportWindowEndUtc?: string | null;
  lastFullReportUpdatedUtc?: string | null;
  schemaVersion: 1;
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  marketRegime: string;
  previousMarketRegime: string | null;
  regimeShifted: boolean;
  synthesisMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  executiveBrief: string;
  hasGeminiKey: boolean;
  geminiSynthesis?: {
    attempted: boolean;
    status: 'SUCCEEDED' | 'FAILED' | 'EMPTY_RESPONSE' | 'NO_API_KEY' | 'SKIPPED_RISK_WATCH' | 'INPUTS_UNAVAILABLE';
    failureReason: string | null;
  };
  feedHealth?: {
    announcements: { status: 'OK' | 'PARTIAL' | 'UNAVAILABLE'; fetchedAtUtc: string | null; error: string | null };
    macroNews: { status: 'OK' | 'PARTIAL' | 'STALE' | 'UNAVAILABLE'; fetchedAtUtc: string | null; ageMinutes: number | null; error: string | null };
    catalystSidecar: { status: CatalystSidecarFreshness; itemCount: number; warningsCount: number; errors: string[] };
    casebook?: { status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE'; itemCount: number; excludedCount: number };
    sectorRotation?: { status: 'OK' | 'STALE' | 'UNAVAILABLE'; fetchedAtUtc: string | null; error: string | null };
  };
  telegramDigestSent: boolean;
  telegramDedupPersistenceStatus?: TelegramDedupPersistenceStatus;
  lastTelegramDigestSessionDate: string | null;
  anomalies: BrainAnomaly[];
  shortlistDebate?: ShortlistDebateResult | null;
  slPostMortem?: SlPostMortemReport | null;
  trendTemplateSummary?: UniverseTrendTemplateSummary | null;
  catalystSidecar?: {
    version: 'catalyst-bridge-3.1';
    readOnly: true;
    affectsScannerScore: false;
    affectsSlFloor: false;
    freshness: CatalystSidecarFreshness;
    itemsCount: number;
    warningsCount: number;
    feedErrors: string[];
  } | null;
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
  catalystShadowEvaluations?: CatalystShadowEvaluationReport | null;
  catalystShadowEvaluation?: CatalystShadowEvaluationReport | null;
  forecastContext?: AgentBrainForecastContext | null;
  macroNewsEvidence?: Array<{
    evidenceId: string; title: string; source: string; sourceUrl: string | null; publishedAtUtc: string;
    category: string; horizon: string; sentiment: string; freshnessStatus: string;
    positiveSectors: string[]; negativeSectors: string[];
  }>;
  eventCasebookEvidence?: {
    status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE'; asOfCutoffUtc: string; excludedCount: number;
    items: Array<{ eventId: string; eventType: string; source: string; sourceVerification: string; eventTimeUtc: string; observedAtUtc: string; ingestedAtUtc: string | null; casebookLinkedAtUtc: string | null; symbols: string[]; sectors: string[]; headline: string | null; sourceUrl: string | null; impactDirection: string; impactDirectionReason: string | null; verificationReason: string | null; macroFreshnessStatus: string | null }>;
  };
  departments: {
    radarLogbookDesk: RadarLogbookDeskSnapshot | null;
    institutionalDesk: InstitutionalDeskSnapshot | null;
    volatilityBreakoutDesk: VolatilityBreakoutDeskSnapshot | null;
    sectorWatchDesk: SectorWatchDeskSnapshot | null;
    strategyDiscoveryDesk: StrategyDiscoveryDeskSnapshot | null;
  };
}

export interface BrainCoordinatorDeps {
  brainDir?: string;
  now?: () => Date;
  apiKey?: string | null;
  timeoutMs?: number;
  getSessionDate?: () => string | null;
  catalystSidecarSnapshot?: CatalystSidecarSnapshot | null;
  geminiClientFactory?: (apiKey: string) => {
    interactions: {
      create: (
        params: Record<string, unknown>,
        options?: { timeout_ms?: number; fetchOptions?: { signal?: AbortSignal } }
      ) => Promise<{ output_text?: string }>;
    };
  };
  telegramSender?: typeof sendBrainDailyDigestTelegramAlert;
  loadInputs?: () => Promise<BrainDeskInputs & { marketRegime: string }>;
  brokerCallCandidatesBySymbol?: ReadonlyMap<string, ReadonlyArray<BrokerCallCandidateInput>>;
  forecastContextBuilder?: (symbols: ReadonlyArray<string>, options?: { asOfCutoffUtc?: string }) => AgentBrainForecastContext;
  getForecastSymbols?: () => Promise<ReadonlyArray<string> | null>;
}

function getBriefFilePath(brainDir: string = DEFAULT_BRAIN_DIR): string {
  return getBrainDeskFilePath('brain_brief.json', brainDir);
}

function readRawBrainBrief(brainDir: string = DEFAULT_BRAIN_DIR): Partial<BrainBriefSnapshot> | null {
  const filePath = getBriefFilePath(brainDir);
  try {
    return readJsonSafe<Partial<BrainBriefSnapshot> | null>(filePath, null, {
      validate: (parsed: unknown): parsed is Partial<BrainBriefSnapshot> => Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed)),
      throwOnCorruptWithoutBackup: true,
      onBackupRecovered: (primaryPath) => console.warn(`[brainCoordinator] Recovered ${path.basename(primaryPath)} from backup`),
    });
  } catch (err) {
    console.warn(`[brainCoordinator] Failed to read raw brain_brief.json: ${(err as Error)?.message ?? err}`);
    return null;
  }
}

function doesRawBriefMatchDesks(
  rawBrief: Partial<BrainBriefSnapshot> | null,
  sessionDate: string,
  desks: {
    radarLogbookDesk: RadarLogbookDeskSnapshot | null;
    institutionalDesk: InstitutionalDeskSnapshot | null;
    volatilityBreakoutDesk: VolatilityBreakoutDeskSnapshot | null;
    sectorWatchDesk: SectorWatchDeskSnapshot | null;
    strategyDiscoveryDesk: StrategyDiscoveryDeskSnapshot | null;
  }
): boolean {
  if (!rawBrief || !sessionDate) return false;
  const rawDepts = rawBrief.departments;
  if (
    !rawDepts ||
    !desks.radarLogbookDesk ||
    !desks.institutionalDesk ||
    !desks.volatilityBreakoutDesk ||
    !desks.sectorWatchDesk ||
    !desks.strategyDiscoveryDesk
  ) {
    return false;
  }
  return Boolean(
    rawBrief.lastProcessedSessionDate === sessionDate &&
      rawDepts.radarLogbookDesk &&
      rawDepts.radarLogbookDesk.lastProcessedSessionDate === desks.radarLogbookDesk.lastProcessedSessionDate &&
      rawDepts.radarLogbookDesk.lastUpdatedUtc === desks.radarLogbookDesk.lastUpdatedUtc &&
      rawDepts.institutionalDesk &&
      rawDepts.institutionalDesk.lastProcessedSessionDate === desks.institutionalDesk.lastProcessedSessionDate &&
      rawDepts.institutionalDesk.lastUpdatedUtc === desks.institutionalDesk.lastUpdatedUtc &&
      rawDepts.volatilityBreakoutDesk &&
      rawDepts.volatilityBreakoutDesk.lastProcessedSessionDate === desks.volatilityBreakoutDesk.lastProcessedSessionDate &&
      rawDepts.volatilityBreakoutDesk.lastUpdatedUtc === desks.volatilityBreakoutDesk.lastUpdatedUtc &&
      rawDepts.sectorWatchDesk &&
      rawDepts.sectorWatchDesk.lastProcessedSessionDate === desks.sectorWatchDesk.lastProcessedSessionDate &&
      rawDepts.sectorWatchDesk.lastUpdatedUtc === desks.sectorWatchDesk.lastUpdatedUtc &&
      rawDepts.strategyDiscoveryDesk &&
      rawDepts.strategyDiscoveryDesk.lastProcessedSessionDate === desks.strategyDiscoveryDesk.lastProcessedSessionDate &&
      rawDepts.strategyDiscoveryDesk.lastUpdatedUtc === desks.strategyDiscoveryDesk.lastUpdatedUtc &&
      hasCurrentStrategyDiscoveryRules(rawDepts.strategyDiscoveryDesk) &&
      hasCurrentStrategyDiscoveryRules(desks.strategyDiscoveryDesk)
  );
}

function isBrainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidCachedBrainAnomaly(value: unknown): value is BrainAnomaly {
  if (!isBrainRecord(value)) return false;
  return ['HIGH', 'MEDIUM', 'INFO'].includes(String(value.severity)) &&
    ['radarLogbookDesk', 'institutionalDesk', 'volatilityBreakoutDesk', 'sectorWatchDesk', 'strategyDiscoveryDesk', 'coordinator'].includes(String(value.sourceDesk)) &&
    typeof value.title === 'string' && typeof value.detail === 'string';
}

function isValidCachedShortlistDebate(value: unknown): value is ShortlistDebateResult {
  if (!isBrainRecord(value) || value.readOnly !== true || value.maxItemsCap !== MAX_SHORTLIST_DEBATE_ITEMS) return false;
  const validDate = (v: unknown) => v === null || (typeof v === 'string' && isValidIsoCalendarDateFast(v));
  if (!validDate(value.asOfDate) || !Number.isInteger(value.candidatePoolCount) || (value.candidatePoolCount as number) < 0 || !Number.isInteger(value.evaluatedCount) || (value.evaluatedCount as number) < 0 || !Array.isArray(value.items) || value.items.length !== value.evaluatedCount || value.items.length > MAX_SHORTLIST_DEBATE_ITEMS) return false;
  return value.items.every((item) => {
    if (!isBrainRecord(item) || typeof item.symbol !== 'string' || !item.symbol.trim() || !(item.displayLabel === null || typeof item.displayLabel === 'string') || !validDate(item.asOfDate)) return false;
    if (item.horizon !== 'T_PLUS_1_TO_T_PLUS_21_SWING' || !['PIT_VALID', 'PIT_FILTERED_PARTIAL', 'DATE_UNAVAILABLE'].includes(String(item.pitStatus)) || !['COMPLETE', 'INSUFFICIENT_EVIDENCE'].includes(String(item.evidenceStatus))) return false;
    if (!(item.abstentionReason === null || typeof item.abstentionReason === 'string') || !['bullCase', 'bearCase', 'invalidatingTrigger'].every((key) => typeof item[key] === 'string')) return false;
    if (!(item.invalidatingPriceFloor === null || (typeof item.invalidatingPriceFloor === 'number' && Number.isFinite(item.invalidatingPriceFloor))) || !['PROCEED_CAUTIOUS', 'SHADOW_ONLY', 'NO_TRADE_WAIT'].includes(String(item.verdict))) return false;
    if (!isBrainRecord(item.shadowGuard) || item.shadowGuard.observationStatus !== 'SHADOW_UNVERIFIED' || item.shadowGuard.autoBoostBlocked !== true || typeof item.shadowGuard.capPct !== 'number' || !Number.isFinite(item.shadowGuard.capPct)) return false;
    if (item.brokerShadowIsolated !== null && !isBrainRecord(item.brokerShadowIsolated)) return false;
    if (item.trendTemplate !== undefined && item.trendTemplate !== null && !isBrainRecord(item.trendTemplate)) return false;
    if (item.catalystSidecar !== undefined && item.catalystSidecar !== null && (!isBrainRecord(item.catalystSidecar) || !Array.isArray(item.catalystSidecar.items))) return false;
    return true;
  });
}

function isValidCachedAgentBrainForecastContext(value: unknown): value is AgentBrainForecastContext {
  const validDate = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const validDateOrNull = (v: unknown) => v === null || validDate(v);
  const strings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string');
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const nonNegativeInt = (v: unknown) => Number.isInteger(v) && Number(v) >= 0;
  if (!isBrainRecord(value) || value.schemaVersion !== 1 ||
      !['AVAILABLE', 'PARTIAL', 'UNAVAILABLE'].includes(String(value.status)) ||
      !validDate(value.generatedAtUtc) || !validDate(value.asOfCutoffUtc) ||
      !Array.isArray(value.requestedSymbols) || !value.requestedSymbols.every((v) => typeof v === 'string') ||
      !Array.isArray(value.forecasts) || !Array.isArray(value.calibration) ||
      typeof value.truncated !== 'boolean' || !strings(value.limitations)) return false;
  const forecastsValid = value.forecasts.every((item) => isBrainRecord(item) &&
    typeof item.forecastId === 'string' && typeof item.symbol === 'string' &&
    [1, 3, 5, 10, 20].includes(Number(item.horizon)) &&
    item.target === 'CLOSE_ABOVE_BASELINE' &&
    finite(item.probabilityPct) && item.probabilityPct >= 0 && item.probabilityPct <= 100 &&
    (item.confidenceInterval95Pct === null || (isBrainRecord(item.confidenceInterval95Pct) &&
      finite(item.confidenceInterval95Pct.lowerPct) && finite(item.confidenceInterval95Pct.upperPct) &&
      item.confidenceInterval95Pct.lowerPct >= 0 && item.confidenceInterval95Pct.upperPct <= 100 &&
      item.confidenceInterval95Pct.lowerPct <= item.confidenceInterval95Pct.upperPct)) &&
    (item.effectiveSampleSize === null || (finite(item.effectiveSampleSize) && item.effectiveSampleSize >= 0)) &&
    nonNegativeInt(item.sampleCount) && nonNegativeInt(item.distinctSymbolCount) &&
    ['LOW_SAMPLE', 'PROVISIONAL'].includes(String(item.sampleQuality)) &&
    typeof item.modelId === 'string' && typeof item.modelVersion === 'string' &&
    validDate(item.issuedAtUtc) && validDate(item.asOfSessionDate) &&
    validDate(item.trainingDataCutoffDate) && typeof item.trainingDatasetHash === 'string' && item.trainingDatasetHash.length > 0 &&
    ['ISSUED', 'RESOLVED', 'INVALIDATED', 'SUPERSEDED'].includes(String(item.lifecycle)) &&
    (item.resolvedOutcome === null || item.resolvedOutcome === 0 || item.resolvedOutcome === 1) &&
    validDateOrNull(item.resolvedAtUtc) && (item.exitSessionDate === null || validDate(item.exitSessionDate)) &&
    Array.isArray(item.evidenceRefs) && item.evidenceRefs.every((ref) => isBrainRecord(ref) &&
      ['AGENT_EVENT', 'SCANNER_SNAPSHOT', 'MARKET_BENCHMARK', 'CORPORATE_FILING', 'OTHER'].includes(String(ref.refType)) &&
      typeof ref.refId === 'string' && typeof ref.source === 'string' &&
      validDateOrNull(ref.sourceEventTimeUtc) && validDate(ref.observedAtUtc) &&
      (ref.ingestedAtUtc === undefined || validDate(ref.ingestedAtUtc)) &&
      (ref.casebookLinkedAtUtc === undefined || validDate(ref.casebookLinkedAtUtc)) &&
      (ref.sourceUrl === null || typeof ref.sourceUrl === 'string') &&
      (ref.contentHash === null || typeof ref.contentHash === 'string') &&
      ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED', 'NOT_APPLICABLE'].includes(String(ref.verification)) &&
      ['FRESH', 'STALE', 'UNAVAILABLE'].includes(String(ref.freshness))) &&
    strings(item.limitations) && strings(item.counterEvidence) && strings(item.invalidationConditions));
  const isValidCalibrationBin = (bin: unknown): boolean => {
    if (!isBrainRecord(bin)) return false;
    const interval = bin.observedPositiveRate95Pct;
    const intervalValid = interval === null || (isBrainRecord(interval) &&
      finite(interval.lowerPct) && finite(interval.upperPct) &&
      interval.lowerPct >= 0 && interval.upperPct <= 100 &&
      interval.lowerPct <= interval.upperPct);
    return finite(bin.binStartPct) && finite(bin.binEndPct) &&
      bin.binStartPct >= 0 && bin.binEndPct <= 100 && bin.binStartPct <= bin.binEndPct &&
      nonNegativeInt(bin.forecastCount) && nonNegativeInt(bin.distinctSymbolCount) &&
      (bin.meanPredictedPct === null || (finite(bin.meanPredictedPct) && bin.meanPredictedPct >= 0 && bin.meanPredictedPct <= 100)) &&
      (bin.observedPositiveRatePct === null || (finite(bin.observedPositiveRatePct) && bin.observedPositiveRatePct >= 0 && bin.observedPositiveRatePct <= 100)) &&
      intervalValid;
  };
  const calibrationValid = value.calibration.every((item) => isBrainRecord(item) &&
    [1, 3, 5, 10, 20].includes(Number(item.horizon)) &&
    typeof item.modelId === 'string' && typeof item.modelVersion === 'string' &&
    nonNegativeInt(item.resolvedCount) && nonNegativeInt(item.independentResolvedCount) &&
    nonNegativeInt(item.overlappingForecastCount) && nonNegativeInt(item.distinctSymbolCount) &&
    (item.brierScore === null || (finite(item.brierScore) && item.brierScore >= 0 && item.brierScore <= 1)) &&
    (item.expectedCalibrationErrorPct === null || (finite(item.expectedCalibrationErrorPct) && item.expectedCalibrationErrorPct >= 0 && item.expectedCalibrationErrorPct <= 100)) &&
    ['LOW_SAMPLE', 'PROVISIONAL'].includes(String(item.sampleQuality)) &&
    item.overlappingWindowCorrelationWarning === true && Array.isArray(item.bins) &&
    item.bins.every(isValidCalibrationBin));
  return forecastsValid && calibrationValid;
}

function isValidCachedDeskSnapshot(value: unknown, department: string): boolean {
  const nullableNumber = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));
  const stringArray = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string');
  if (!isBrainRecord(value) || value.department !== department || typeof value.lastUpdatedUtc !== 'string' || !Number.isFinite(Date.parse(value.lastUpdatedUtc)) || !stringArray(value.findings)) return false;
  const validDate = value.lastProcessedSessionDate === null || (typeof value.lastProcessedSessionDate === 'string' && isValidIsoCalendarDateFast(value.lastProcessedSessionDate));
  if (!validDate || !Number.isInteger(value.sessionsProcessed) || (value.sessionsProcessed as number) < 0) return false;
  if (department === 'radarLogbookDesk') return stringArray(value.newTransitionSymbols) && ['totalObservations21d', 'observingCount', 'triggeredCount', 'newTransitionsTodayCount', 't1HitCount', 't2HitCount', 'slHitCount'].every((k) => typeof value[k] === 'number' && Number.isFinite(value[k]));
  if (department === 'institutionalDesk') return typeof value.bulkDealProvenance === 'string' && typeof value.bulkDealCount30d === 'number' && Number.isFinite(value.bulkDealCount30d) && ['footprintTotalAnalyzed', 'earlyAccumulationCount', 'confirmedSwingCount', 'distributionTrapCount', 'selectedFinalCount', 'bulkBuyValueCr', 'bulkSellValueCr', 'fiiNetCr', 'diiNetCr'].every((k) => nullableNumber(value[k])) && typeof value.fiiDiiStatus === 'string' && (value.fiiDiiFetchedAtUtc === undefined || value.fiiDiiFetchedAtUtc === null || (typeof value.fiiDiiFetchedAtUtc === 'string' && Number.isFinite(Date.parse(value.fiiDiiFetchedAtUtc)) && Date.parse(value.fiiDiiFetchedAtUtc) <= Date.now())) && stringArray(value.anomalies);
  if (department === 'volatilityBreakoutDesk') return isBrainRecord(value.setupPatterns) && Object.values(value.setupPatterns).every((pattern) => isBrainRecord(pattern) && ['totalObserved', 'triggeredCount', 'holdingCount', 't1OrT2HitCount', 'slHitCount', 'invalidatedCount', 'missedExpiredCount'].every((k) => typeof pattern[k] === 'number' && Number.isFinite(pattern[k])) && typeof pattern.failureSpike === 'boolean') && stringArray(value.failureWatch) && nullableNumber(value.overallHoldRatePct) && nullableNumber(value.overallFailureRatePct) && typeof value.breakoutFailureSpike === 'boolean';
  if (department === 'sectorWatchDesk') return Array.isArray(value.topSectors) && value.topSectors.every((entry) => isBrainRecord(entry) && typeof entry.sector === 'string' && nullableNumber(entry.primaryChangePct) && typeof entry.heavyweightDivergenceDamped === 'boolean') && Array.isArray(value.laggingSectors) && value.laggingSectors.every((entry) => isBrainRecord(entry) && typeof entry.sector === 'string') && Array.isArray(value.announcementRedFlags) && value.announcementRedFlags.every((entry) => isBrainRecord(entry) && typeof entry.symbol === 'string' && typeof entry.headline === 'string' && typeof entry.source === 'string' && (entry.verified === undefined || typeof entry.verified === 'boolean')) && ['AVAILABLE', 'PARTIAL', 'UNAVAILABLE'].includes(String(value.announcementCoverageStatus)) && nullableNumber(value.announcementRiskCount);
  if (department === 'strategyDiscoveryDesk') return typeof value.activated === 'boolean' && stringArray(value.activationReasons) && typeof value.marketRegime === 'string' && Array.isArray(value.proposedStrategies) && value.proposedStrategies.every((strategy) => isBrainRecord(strategy) && typeof strategy.id === 'string' && typeof strategy.name === 'string' && ['SHADOW_TESTING', 'INSUFFICIENT_DATA', 'CANDIDATE_READY'].includes(String(strategy.status)) && typeof strategy.sampleSize === 'number' && Number.isFinite(strategy.sampleSize) && nullableNumber(strategy.winRatePct) && Array.isArray(strategy.matchingSymbols) && strategy.matchingSymbols.every((symbol) => typeof symbol === 'string') && typeof strategy.rationale === 'string');
  return false;
}

export function loadCachedBrainBrief(brainDir: string = DEFAULT_BRAIN_DIR): BrainBriefSnapshot {
  const filePath = getBriefFilePath(brainDir);
  try {
    const parsed = readJsonSafe<Partial<BrainBriefSnapshot> | null>(filePath, null, {
      validate: (value: unknown): value is Partial<BrainBriefSnapshot> => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
      throwOnCorruptWithoutBackup: true,
      onBackupRecovered: (primaryPath) => console.warn(`[brainCoordinator] Recovered ${path.basename(primaryPath)} from backup`),
    });
    if (parsed) {
      const cachedDepartments = (isBrainRecord(parsed.departments) ? parsed.departments : {}) as Partial<BrainBriefSnapshot['departments']>;
      return {
          schemaVersion: 1,
          lastProcessedSessionDate:
            typeof parsed.lastProcessedSessionDate === 'string' && isValidIsoCalendarDateFast(parsed.lastProcessedSessionDate)
              ? parsed.lastProcessedSessionDate
              : null,
          lastUpdatedUtc:
            typeof parsed.lastUpdatedUtc === 'string' && Number.isFinite(Date.parse(parsed.lastUpdatedUtc))
              ? parsed.lastUpdatedUtc
              : '',
          marketRegime:
            typeof parsed.marketRegime === 'string' && parsed.marketRegime.trim()
              ? parsed.marketRegime
              : 'UNAVAILABLE',
          previousMarketRegime:
            parsed.previousMarketRegime === null || typeof parsed.previousMarketRegime === 'string'
              ? parsed.previousMarketRegime
              : null,
          regimeShifted: typeof parsed.regimeShifted === 'boolean' ? parsed.regimeShifted : false,
          synthesisMode:
            parsed.synthesisMode === 'GEMINI_AI' ? 'GEMINI_AI' : 'DETERMINISTIC_FALLBACK',
          executiveBrief:
            typeof parsed.executiveBrief === 'string' && parsed.executiveBrief.trim()
              ? parsed.executiveBrief
              : 'No Silent Brain run recorded yet. Click "Run EOD Brain Sync" or wait for the next Bhavcopy update.',
          hasGeminiKey: typeof parsed.hasGeminiKey === 'boolean' ? parsed.hasGeminiKey : false,
          geminiSynthesis: isBrainRecord(parsed.geminiSynthesis) &&
            typeof parsed.geminiSynthesis.attempted === 'boolean' &&
            ['SUCCEEDED', 'FAILED', 'EMPTY_RESPONSE', 'NO_API_KEY', 'SKIPPED_RISK_WATCH', 'INPUTS_UNAVAILABLE'].includes(String(parsed.geminiSynthesis.status)) &&
            (parsed.geminiSynthesis.failureReason === null || typeof parsed.geminiSynthesis.failureReason === 'string')
              ? parsed.geminiSynthesis as BrainBriefSnapshot['geminiSynthesis']
              : undefined,
          feedHealth: isBrainRecord(parsed.feedHealth) ? parsed.feedHealth as BrainBriefSnapshot['feedHealth'] : undefined,
          telegramDigestSent: typeof parsed.telegramDigestSent === 'boolean' ? parsed.telegramDigestSent : false,
          telegramDedupPersistenceStatus: typeof parsed.telegramDedupPersistenceStatus === 'string' ? parsed.telegramDedupPersistenceStatus as TelegramDedupPersistenceStatus : 'NOT_ATTEMPTED',
          lastTelegramDigestSessionDate:
            typeof parsed.lastTelegramDigestSessionDate === 'string' && isValidIsoCalendarDateFast(parsed.lastTelegramDigestSessionDate)
              ? parsed.lastTelegramDigestSessionDate
              : null,
          anomalies: Array.isArray(parsed.anomalies) ? parsed.anomalies.filter(isValidCachedBrainAnomaly) : [],
          shortlistDebate: isValidCachedShortlistDebate(parsed.shortlistDebate) ? parsed.shortlistDebate : null,
          slPostMortem: isValidSlPostMortemReport(parsed.slPostMortem) ? parsed.slPostMortem : null,
          trendTemplateSummary: parsed.trendTemplateSummary ?? null,
          catalystSidecar: parsed.catalystSidecar ?? null,
          sectorRotationSidecar: isValidSectorRotationSidecarReport(parsed.sectorRotationSidecar) ? parsed.sectorRotationSidecar : null,
          catalystShadowEvaluations:
            parsed.catalystShadowEvaluations ?? parsed.catalystShadowEvaluation ?? null,
          catalystShadowEvaluation:
            parsed.catalystShadowEvaluations ?? parsed.catalystShadowEvaluation ?? null,
          forecastContext: isValidCachedAgentBrainForecastContext(parsed.forecastContext) ? parsed.forecastContext : null,
          cycleType: ['MORNING', 'EOD', 'RISK_REFRESH'].includes(String(parsed.cycleType)) ? parsed.cycleType as BrainReportCycleType : 'EOD',
          reportWindowStartUtc: typeof parsed.reportWindowStartUtc === 'string' ? parsed.reportWindowStartUtc : null,
          reportWindowEndUtc: typeof parsed.reportWindowEndUtc === 'string' ? parsed.reportWindowEndUtc : null,
          lastFullReportUpdatedUtc: typeof parsed.lastFullReportUpdatedUtc === 'string'
            ? parsed.lastFullReportUpdatedUtc
            : parsed.cycleType === undefined && typeof parsed.lastUpdatedUtc === 'string' ? parsed.lastUpdatedUtc : null,
          eventCasebookEvidence: isBrainRecord(parsed.eventCasebookEvidence) && Array.isArray(parsed.eventCasebookEvidence.items)
            ? parsed.eventCasebookEvidence as BrainBriefSnapshot['eventCasebookEvidence'] : undefined,
          macroNewsEvidence: Array.isArray(parsed.macroNewsEvidence) ? parsed.macroNewsEvidence as BrainBriefSnapshot['macroNewsEvidence'] : undefined,
          departments: {
            radarLogbookDesk: isValidCachedDeskSnapshot(cachedDepartments.radarLogbookDesk, 'radarLogbookDesk')
              ? cachedDepartments.radarLogbookDesk as RadarLogbookDeskSnapshot
              : null,
            institutionalDesk: isValidCachedDeskSnapshot(cachedDepartments.institutionalDesk, 'institutionalDesk')
              ? cachedDepartments.institutionalDesk as InstitutionalDeskSnapshot
              : null,
            volatilityBreakoutDesk: isValidCachedDeskSnapshot(cachedDepartments.volatilityBreakoutDesk, 'volatilityBreakoutDesk')
              ? cachedDepartments.volatilityBreakoutDesk as VolatilityBreakoutDeskSnapshot
              : null,
            sectorWatchDesk: isValidCachedDeskSnapshot(cachedDepartments.sectorWatchDesk, 'sectorWatchDesk')
              ? cachedDepartments.sectorWatchDesk as SectorWatchDeskSnapshot
              : null,
            strategyDiscoveryDesk: isValidCachedDeskSnapshot(cachedDepartments.strategyDiscoveryDesk, 'strategyDiscoveryDesk')
              ? cachedDepartments.strategyDiscoveryDesk as StrategyDiscoveryDeskSnapshot
              : null,
          },
        };
    }
  } catch (err) {
    console.error(`[brainCoordinator] Cached Brain Brief is unreadable and recovery failed: ${(err as Error)?.message ?? err}`);
    throw new Error('BRAIN_BRIEF_CACHE_RECOVERY_REQUIRED', { cause: err });
  }

  return {
    schemaVersion: 1,
    cycleType: 'EOD',
    reportWindowStartUtc: null,
    reportWindowEndUtc: null,
    lastFullReportUpdatedUtc: null,
    lastProcessedSessionDate: null,
    lastUpdatedUtc: '',
    marketRegime: 'UNAVAILABLE',
    previousMarketRegime: null,
    regimeShifted: false,
    synthesisMode: 'DETERMINISTIC_FALLBACK',
    executiveBrief:
      'Silent Multi-Department Brain has not processed a session yet. Run EOD Brain Sync to initialize department snapshots.',
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    telegramDigestSent: false,
    lastTelegramDigestSessionDate: null,
    anomalies: [],
    shortlistDebate: null,
    slPostMortem: null,
    trendTemplateSummary: null,
    catalystSidecar: null,
    sectorRotationSidecar: null,
    catalystShadowEvaluations: null,
    catalystShadowEvaluation: null,
    forecastContext: null,
    departments: {
      radarLogbookDesk: loadRadarLogbookDesk(brainDir),
      institutionalDesk: loadInstitutionalDesk(brainDir),
      volatilityBreakoutDesk: loadVolatilityBreakoutDesk(brainDir),
      sectorWatchDesk: loadSectorWatchDesk(brainDir),
      strategyDiscoveryDesk: loadStrategyDiscoveryDesk(brainDir),
    },
  };
}

function detectAnomalies(params: {
  marketRegime: string;
  previousRegime: string | null;
  radar: RadarLogbookDeskSnapshot;
  institutional: InstitutionalDeskSnapshot;
  volatility: VolatilityBreakoutDeskSnapshot;
  sector: SectorWatchDeskSnapshot;
  strategyDiscovery: StrategyDiscoveryDeskSnapshot;
}): { anomalies: BrainAnomaly[]; regimeShifted: boolean } {
  const anomalies: BrainAnomaly[] = [];
  const regimeShifted = Boolean(
    params.previousRegime &&
      params.previousRegime !== 'UNAVAILABLE' &&
      params.marketRegime !== 'UNAVAILABLE' &&
      params.previousRegime !== params.marketRegime
  );

  if (regimeShifted) {
    anomalies.push({
      severity: 'HIGH',
      sourceDesk: 'coordinator',
      title: 'Market Regime Shift',
      detail: `Regime changed from ${params.previousRegime} to ${params.marketRegime}.`,
    });
  }

  if (params.volatility.breakoutFailureSpike) {
    anomalies.push({
      severity: 'HIGH',
      sourceDesk: 'volatilityBreakoutDesk',
      title: 'Breakout Failure Spike',
      detail: `Overall failure rate reached ${params.volatility.overallFailureRatePct}% (threshold >= 45%).`,
    });
  } else if (params.volatility.failureWatch.length > 0) {
    anomalies.push({
      severity: 'MEDIUM',
      sourceDesk: 'volatilityBreakoutDesk',
      title: 'Setup Failure Watch',
      detail: params.volatility.failureWatch[0],
    });
  }

  for (const item of params.institutional.anomalies) {
    anomalies.push({
      severity: 'MEDIUM',
      sourceDesk: 'institutionalDesk',
      title: 'Institutional Flow Anomaly',
      detail: item,
    });
  }

  if (params.sector.heavyweightDampedCount > 0) {
    anomalies.push({
      severity: 'INFO',
      sourceDesk: 'sectorWatchDesk',
      title: 'Heavyweight Sector Distortion Damped',
      detail: `Applied heavyweightDivergenceDamped blending on ${params.sector.dampedSectors.join(', ')}.`,
    });
  }

  if (params.sector.announcementRiskCount != null && params.sector.announcementRiskCount > 0) {
    anomalies.push({
      severity: 'MEDIUM',
      sourceDesk: 'sectorWatchDesk',
      title: 'Announcement Risk Alerts',
      detail: `${params.sector.announcementRiskCount} negative/risk-alert corporate filing(s) in cached announcements.`,
    });
  }

  if (params.radar.newTransitionsTodayCount > 0) {
    anomalies.push({
      severity: 'INFO',
      sourceDesk: 'radarLogbookDesk',
      title: 'New Entry Transitions',
      detail: `${params.radar.newTransitionsTodayCount} OBSERVING -> ENTRY_TRIGGERED transition(s): ${params.radar.newTransitionSymbols.slice(0, 6).join(', ')}.`,
    });
  }

  const readyStrategies = params.strategyDiscovery.proposedStrategies.filter(
    (s) => s.status === 'CANDIDATE_READY'
  );
  if (readyStrategies.length > 0) {
    anomalies.push({
      severity: 'INFO',
      sourceDesk: 'strategyDiscoveryDesk',
      title: 'Shadow Strategy Candidate Ready',
      detail: readyStrategies
        .map((s) => `${s.name} (${s.winRatePct ?? 'UNAVAILABLE'}% over ${s.resolvedSampleSize} resolved)`)
        .join('; '),
    });
  }

  return { anomalies, regimeShifted };
}

function buildDeterministicExecutiveBrief(params: {
  sessionDate: string;
  marketRegime: string;
  radar: RadarLogbookDeskSnapshot;
  institutional: InstitutionalDeskSnapshot;
  volatility: VolatilityBreakoutDeskSnapshot;
  sector: SectorWatchDeskSnapshot;
  strategyDiscovery: StrategyDiscoveryDeskSnapshot;
  anomalies: BrainAnomaly[];
  trendTemplateSummary?: UniverseTrendTemplateSummary | null;
  catalystSidecarSummary?: CatalystSidecarSnapshot | null;
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
  forecastContext?: AgentBrainForecastContext | null;
}): string {
  const winTxt =
    params.radar.triggeredWinRatePct === null
      ? 'UNAVAILABLE'
      : `${params.radar.triggeredWinRatePct}%`;
  const failTxt =
    params.volatility.overallFailureRatePct === null
      ? 'UNAVAILABLE'
      : `${params.volatility.overallFailureRatePct}%`;
  const topSector = params.sector.topSectors[0]?.sector || 'UNAVAILABLE';
  const readyCount = params.strategyDiscovery.proposedStrategies.filter(
    (s) => s.status === 'CANDIDATE_READY'
  ).length;
  const shadowCount = params.strategyDiscovery.proposedStrategies.filter(
    (s) => s.status === 'SHADOW_TESTING'
  ).length;
  const cleanDealsProvenance = (params.institutional.bulkDealProvenance || '')
    .replace(/^bulk\s+deals\s*:\s*/i, '')
    .trim();
  const lines = [
    `• रडार लॉगबुक: ${params.radar.observingCount} वॉचलिस्ट, ${params.radar.triggeredCount} ट्रिगर (${params.radar.newTransitionsTodayCount} नए आज), विन रेट ${winTxt}`,
    `• ब्रेकआउट स्थिरता: SL/फ़ेलियर दर ${failTxt} | इंस्टिट्यूशनल: ${params.institutional.officialFundamentalsCount} आधिकारिक XBRL/BSE, ${params.institutional.distributionTrapCount ?? 'UNAVAILABLE'} डिस्ट्रीब्यूशन ट्रैप, डील स्रोत: ${cleanDealsProvenance || 'UNAVAILABLE'}`,
    `• सेक्टर वॉच (${params.sector.feedSource}): लीडर ${topSector}, डैम्प्ड ${params.sector.heavyweightDampedCount}, फ़ाइलिंग जोखिम ${params.sector.announcementRiskCount ?? 'UNAVAILABLE'} (${params.sector.announcementCoverageStatus})`,
    `• स्ट्रैटेजी डिस्कवरी (${params.strategyDiscovery.activated ? 'सक्रिय' : 'निष्क्रिय'}): ${readyCount} तैयार, ${shadowCount} शैडो टेस्टिंग`,
    ...(params.trendTemplateSummary ? [`• ट्रेंड टेम्पलेट: ${params.trendTemplateSummary.hinglishOverview}`] : []),
    ...(params.forecastContext
      ? [
          `• AIMI Forecast (${params.forecastContext.status}): ${params.forecastContext.forecasts.length} symbol-horizon estimates; target P(CLOSE_ABOVE_BASELINE) after N validated EQ sessions (not trade profitability or a trade signal).`,
          ...params.forecastContext.forecasts.slice(0, 5).map((f) =>
            `  - ${f.symbol} T+${f.horizon}: ${f.probabilityPct}% [${f.confidenceInterval95Pct ? `${f.confidenceInterval95Pct.lowerPct}-${f.confidenceInterval95Pct.upperPct}%` : 'CI UNAVAILABLE'}], ${f.sampleQuality}, n=${f.sampleCount}/${f.distinctSymbolCount} symbols, ${f.lifecycle}${f.resolvedOutcome === null ? '' : `, outcome=${f.resolvedOutcome}`}`,
          ),
          ...params.forecastContext.calibration.slice(0, 5).map((c) =>
            `  - Calibration T+${c.horizon} ${c.modelId}/${c.modelVersion}: Brier=${c.brierScore ?? 'UNAVAILABLE'}, ECE=${c.expectedCalibrationErrorPct ?? 'UNAVAILABLE'}%, independent=${c.independentResolvedCount}/${c.resolvedCount} (overlap ${c.overlappingForecastCount}), ${c.sampleQuality}; descriptive only, not proof of calibration.`,
          ),
          ...params.forecastContext.limitations.slice(0, 2).map((limitation) => `  - Limitation: ${limitation}`),
        ]
      : ['• AIMI Forecast: UNAVAILABLE; no probability supplied.']),
    ...(params.anomalies.length > 0
      ? params.anomalies.slice(0, 3).map((a) => `  - चेतावनी: ${a.title}`)
      : ['• इस सत्र में कोई बड़ी असंगति नहीं मिली']),
  ];
  return lines.join('\n');
}

export function buildBrainReportWindow(
  cycleType: BrainReportCycleType,
  nowUtc: string,
  previousFullReportUtc: string | null
): { reportWindowStartUtc: string; reportWindowEndUtc: string; lastFullReportUpdatedUtc: string | null } {
  const endMs = Date.parse(nowUtc);
  const end = Number.isFinite(endMs) ? new Date(endMs).toISOString() : new Date().toISOString();
  const priorMs = previousFullReportUtc ? Date.parse(previousFullReportUtc) : NaN;
  const start = Number.isFinite(priorMs) && priorMs < Date.parse(end)
    ? new Date(priorMs).toISOString()
    : new Date(Date.parse(end) - 24 * 60 * 60 * 1000).toISOString();
  return {
    reportWindowStartUtc: start,
    reportWindowEndUtc: end,
    lastFullReportUpdatedUtc: cycleType === 'RISK_REFRESH' ? previousFullReportUtc : end,
  };
}

export function buildMacroNewsEvidence(items: ReadonlyArray<MacroNewsItem>, asOfCutoffUtc: string): NonNullable<BrainBriefSnapshot['macroNewsEvidence']> {
  const cutoffMs = Date.parse(asOfCutoffUtc);
  if (!Number.isFinite(cutoffMs)) return [];
  return items
    .filter((item) => {
      const publishedMs = Date.parse(item.publishedAtUtc);
      return Number.isFinite(publishedMs) && publishedMs <= cutoffMs &&
        publishedMs >= cutoffMs - 7 * 24 * 60 * 60 * 1000;
    })
    .sort((a, b) => b.publishedAtUtc.localeCompare(a.publishedAtUtc))
    .slice(0, 30)
    .map((item) => {
      let sourceUrl: string | null = null;
      try {
        const url = new URL(item.url);
        if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048) sourceUrl = url.toString();
      } catch { /* no clickable link for an unsafe source */ }
      return {
        evidenceId: createHash('sha256').update(`${item.source}|${item.publishedAtUtc}|${sourceUrl ?? ''}|${item.title}`).digest('hex'),
        title: item.title.slice(0, 240), source: item.source, sourceUrl,
        publishedAtUtc: item.publishedAtUtc, category: item.category,
        horizon: item.horizon, sentiment: item.sentiment,
        freshnessStatus: item.freshnessStatus ?? 'UNAVAILABLE',
        positiveSectors: item.positiveSectors.slice(0, 10),
        negativeSectors: item.negativeSectors.slice(0, 10),
      };
    });
}

async function loadPointInTimeCasebookEvidence(asOfCutoffUtc: string): Promise<NonNullable<BrainBriefSnapshot['eventCasebookEvidence']>> {
  const cutoffMs = Date.parse(asOfCutoffUtc);
  if (!Number.isFinite(cutoffMs)) return { status: 'UNAVAILABLE', asOfCutoffUtc, excludedCount: 0, items: [] };
  try {
    const cases = await agentEventCasebook.listCases(1000, 0, 'newest');
    const sinceMs = cutoffMs - 30 * 24 * 60 * 60 * 1000;
    const byEvent = new Map<string, NonNullable<BrainBriefSnapshot['eventCasebookEvidence']>['items'][number]>();
    let excludedCount = 0;
    const safeUrl = (value: string | null): string | null => {
      if (!value) return null;
      try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase();
        if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048 ||
            ['example.com', 'example.org', 'example.net', 'localhost', '127.0.0.1'].includes(host) ||
            host.endsWith('.example.com') || host.endsWith('.example.org') || host.endsWith('.example.net') ||
            host.endsWith('.test') || host.endsWith('.invalid')) return null;
        return url.toString();
      } catch { return null; }
    };
    for (const item of cases) for (const evidence of item.evidence) {
      const eventMs = Date.parse(evidence.eventTimeUtc);
      const observedMs = Date.parse(evidence.observedAtUtc);
      const ingestedMs = evidence.ingestedAtUtc ? Date.parse(evidence.ingestedAtUtc) : NaN;
      const linkedMs = evidence.casebookLinkedAtUtc ? Date.parse(evidence.casebookLinkedAtUtc) : NaN;
      if (!Number.isFinite(eventMs) || !Number.isFinite(observedMs) || !Number.isFinite(ingestedMs) ||
          !Number.isFinite(linkedMs) || eventMs < sinceMs || eventMs > cutoffMs ||
          observedMs > cutoffMs || ingestedMs > cutoffMs || linkedMs > cutoffMs) {
        excludedCount += 1; continue;
      }
      const prior = byEvent.get(evidence.eventId);
      if (prior) {
        prior.symbols = [...new Set([...prior.symbols, ...item.symbols])].sort();
        prior.sectors = [...new Set([...prior.sectors, ...item.sectors])].sort();
        continue;
      }
      byEvent.set(evidence.eventId, {
        eventId: evidence.eventId, eventType: evidence.eventType, source: evidence.source,
        sourceVerification: evidence.sourceVerification ?? 'UNVERIFIED',
        eventTimeUtc: evidence.eventTimeUtc, observedAtUtc: evidence.observedAtUtc,
        ingestedAtUtc: evidence.ingestedAtUtc ?? null, casebookLinkedAtUtc: evidence.casebookLinkedAtUtc ?? null,
        symbols: [...item.symbols], sectors: [...item.sectors], headline: evidence.headline,
        sourceUrl: safeUrl(evidence.sourceUrl), impactDirection: evidence.impactDirection ?? 'UNKNOWN',
        impactDirectionReason: evidence.impactDirectionReason ?? null,
        verificationReason: evidence.verificationReason ?? null,
        macroFreshnessStatus: evidence.macroFreshnessStatus ?? null,
      });
    }
    const items = [...byEvent.values()].sort((a, b) => b.eventTimeUtc.localeCompare(a.eventTimeUtc)).slice(0, 30);
    return { status: excludedCount > 0 ? 'PARTIAL' : 'AVAILABLE', asOfCutoffUtc, excludedCount, items };
  } catch (error) {
    console.warn('[brainCoordinator] Casebook evidence read failed:', (error as Error)?.message ?? 'unknown error');
    return { status: 'UNAVAILABLE', asOfCutoffUtc, excludedCount: 0, items: [] };
  }
}

export function validateGeminiSynthesisNumbers(
  output: string,
  evidence: unknown
): { valid: boolean; unsupportedNumbers: string[]; unsupportedEvidenceRefs: string[]; missingEvidenceCitation: boolean } {
  const normalize = (value: string) => {
    const number = Number(value);
    return Number.isFinite(number) ? String(Number(number.toFixed(6))) : value;
  };
  const evidenceText = JSON.stringify(evidence ?? {}).replace(/"(?:eventId|evidenceId)":"[a-f0-9]{64}"/gi, '');
  const allowed = new Set((evidenceText.match(/(?<![A-Za-z])\d+(?:\.\d+)?(?![A-Za-z])/g) ?? []).map(normalize));
  const numericOutput = output.replace(/\[source:[a-f0-9]{64}\]/gi, '');
  const outputNumbers = numericOutput.match(/(?<![A-Za-z0-9.])\d+(?:\.\d+)?(?![\d.])/g) ?? [];
  const unsupportedNumbers = [...new Set(outputNumbers.map(normalize).filter((value) => !allowed.has(value)))].slice(0, 10);
  const evidenceRecord = evidence && typeof evidence === 'object' ? evidence as { eventCasebookEvidence?: { items?: Array<{ eventId?: string }> }; macroNewsEvidence?: Array<{ evidenceId?: string }> } : {};
  const casebookItems = evidenceRecord.eventCasebookEvidence?.items ?? [];
  const allowedRefs = new Set([
    ...casebookItems.map((item) => item.eventId),
    ...(evidenceRecord.macroNewsEvidence ?? []).map((item) => item.evidenceId),
  ].filter((value): value is string => typeof value === 'string'));
  const citations = [...output.matchAll(/\[source:([a-f0-9]{64})\]/gi)].map((match) => match[1]!.toLowerCase());
  const unsupportedEvidenceRefs = [...new Set(citations.filter((ref) => !allowedRefs.has(ref)))].slice(0, 10);
  const eventClaimSentences = output
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => /\b(filing|announcement|bulk deal|block deal|catalyst|geopolitical|company order|corporate event)\b/i.test(sentence));
  const missingEvidenceCitation = eventClaimSentences.some((sentence) =>
    !/\[source:[a-f0-9]{64}\]/i.test(sentence)
  );
  return {
    valid: unsupportedNumbers.length === 0 && unsupportedEvidenceRefs.length === 0 && !missingEvidenceCitation,
    unsupportedNumbers,
    unsupportedEvidenceRefs,
    missingEvidenceCitation,
  };
}

export function hasCompleteFreshExchangeFilingCoverage(
  snapshot: BrainDeskInputs['announcementsSnapshot'],
  sessionDate: string | null,
  nowUtc: string,
  reportCutoffUtc: string
): boolean {
  const fetchedAtMs = Date.parse(snapshot?.fetchedAtUtc ?? '');
  const nowMs = Date.parse(nowUtc);
  const cutoffMs = Date.parse(reportCutoffUtc);
  const bseFilingSource = snapshot?.sources?.find((source) => source.name === 'BSE Corporate Filings');
  return Boolean(
    sessionDate &&
    Number.isFinite(nowMs) &&
    Number.isFinite(cutoffMs) &&
    snapshot?.status === 'OK' &&
    snapshot.sourceMeta?.nseAnnouncementsStatus === 'OK' &&
    bseFilingSource?.status === 'OK' &&
    snapshot.sourceMeta?.scope === 'UNIVERSE' &&
    Number.isFinite(fetchedAtMs) &&
    fetchedAtMs <= nowMs &&
    fetchedAtMs <= cutoffMs &&
    nowMs - fetchedAtMs <= 24 * 60 * 60 * 1000
  );
}

export function isVerifiedExchangeFilingEvidence(item: {
  source?: string | null;
  verified?: boolean | null;
  attachmentUrl?: string | null;
}): boolean {
  if (item.verified !== true || !['NSE_FILING', 'BSE_FILING'].includes(String(item.source))) return false;
  try {
    const url = new URL(String(item.attachmentUrl ?? ''));
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href.length > 2048) return false;
    const host = url.hostname.toLowerCase();
    return item.source === 'NSE_FILING'
      ? host === 'nseindia.com' || host.endsWith('.nseindia.com') || host === 'nseindia.in' || host.endsWith('.nseindia.in')
      : host === 'bseindia.com' || host.endsWith('.bseindia.com');
  } catch {
    return false;
  }
}

function getCurrentIstDateIso(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

async function defaultLoadBrainInputs(options?: { refreshRiskWatch?: boolean }): Promise<BrainDeskInputs & { marketRegime: string }> {
  const snapshotsStore = syncT1T2DailySnapshots();
  const swingRadar = await nsePipeline.getSwingRadarSummary({
    maxItems: 60,
    enrichNews: false,
  });
  const ctx = nsePipeline.getRadarLogbookContext();
  const sessionDate = (ctx.latestDate || swingRadar.refDateIso || '').trim();
  const logbook = buildRadarLogbook({
    snapshotsByDate: snapshotsStore.snapshotsByDate,
    swingRadarItems: swingRadar.items,
    historyBySymbol: ctx.historyBySymbol,
    screenerBySymbol: ctx.screenerBySymbol,
    fundamentalsBySymbol: ctx.fundamentalsBySymbol,
    sessionDates: ctx.sessionDates,
    latestDate: ctx.latestDate,
    niftyBars: loadNiftyBenchmarkCache()?.bars,
    windowDays: 21,
    maxWaitSessions: 5,
  });

  const footprint = institutionalFootprintStore.runScan(false);
  const fundamentals = nsePipeline.getFundamentalsMap().values();
  const bulkSnapshot = getAllBulkBlockDeals30D({
    days: 30,
    limit: 5000,
    refIso: sessionDate || undefined,
  });
  const overview = nsePipeline.getOverview();
  const ipoOverview = nsePipeline.getIpoOverview();
  const screenerRows = nsePipeline.getAllScreenerRows();
  let macroDashboard: Awaited<ReturnType<typeof getOpenMacroAndNewsDashboard>> | null = null;
  let macroRefreshError: string | null = null;
  try {
    macroDashboard = await getOpenMacroAndNewsDashboard({
      allRows: screenerRows,
      marketSentimentScore: null,
      ema21BreadthPct: null,
      forceRefresh: true,
    });
  } catch (error) {
    macroRefreshError = String((error as Error)?.message ?? 'Macro feed refresh failed').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 180);
  }
  const macroCache = loadMacroDashboardDiskCache();
  const macroData = macroDashboard ?? macroCache?.data ?? null;
  const macroFetchedAt = macroDashboard?.regime?.fetchedAtUtc
    ? Date.parse(macroDashboard.regime.fetchedAtUtc)
    : macroCache?.fetchedAt ?? 0;
  const riskWatchAsOfDate = options?.refreshRiskWatch ? getCurrentIstDateIso() : sessionDate;

  let liveSectorSnapshot = getCachedLiveSectorRotationSnapshot();
  let announcementsSnapshot = loadCachedMarketAnnouncementsSnapshot(process.cwd(), {
    asOfDate: riskWatchAsOfDate || undefined,
    scopeFingerprint: buildMarketAnnouncementScopeFingerprint({
      screenerRows,
      swingRadarItems: swingRadar.items,
      logbookRows: logbook.rows,
      footprintRecords: footprint?.records ?? [],
      asOfDate: riskWatchAsOfDate || undefined,
    }),
  });
  let sectorRefreshError: string | null = null;
  let announcementsRefreshError: string | null = null;
  {
    const [sectorResult, announcementsResult] = await Promise.allSettled([
      getLiveSectorRotationDashboard({
        sectorSentiment: overview.sectorSentiment ?? [],
        screenerRows,
        forceRefresh: true,
      }),
      getMarketAnnouncementsDashboard({
        screenerRows,
        swingRadarItems: swingRadar.items,
        logbookRows: logbook.rows,
        footprintRecords: footprint?.records ?? [],
        asOfDate: riskWatchAsOfDate || undefined,
        forceRefresh: true,
      }),
    ]);
    if (sectorResult.status === 'fulfilled') {
      liveSectorSnapshot = sectorResult.value;
    } else {
      sectorRefreshError = String(sectorResult.reason).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 180);
      console.warn('[brainCoordinator] Live sector refresh failed; retaining cached snapshot:', sectorRefreshError);
    }
    if (announcementsResult.status === 'fulfilled') {
      announcementsSnapshot = announcementsResult.value;
    } else {
      announcementsRefreshError = String(announcementsResult.reason).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 180);
      console.warn('[brainCoordinator] Announcement refresh failed; retaining cached snapshot:', announcementsRefreshError);
    }
  }

  return {
    sessionDate,
    marketRegime: swingRadar.regimeVerdict || 'UNAVAILABLE',
    logbook,
    footprint,
    fundamentals,
    bulkDeals: bulkSnapshot.deals,
    bulkDealsTotal: bulkSnapshot.total,
    fiiDiiDaily: macroData?.regime?.fiiDiiDaily ?? null,
    fiiDiiFetchedAtUtc: macroFetchedAt > 0 && macroFetchedAt <= Date.now() ? new Date(macroFetchedAt).toISOString() : null,
    macroNewsItems: macroData?.newsItems ?? [],
    macroNewsFetchedAtUtc: macroFetchedAt > 0 && macroFetchedAt <= Date.now() ? new Date(macroFetchedAt).toISOString() : null,
    liveSectorSnapshot,
    eodSectorSentiment: overview.sectorSentiment ?? [],
    announcementsSnapshot,
    ...(options?.refreshRiskWatch ? { riskWatchAsOfDate } : {}),
    feedHealth: {
      announcements: {
        status: !announcementsSnapshot ? 'UNAVAILABLE' : announcementsRefreshError ? 'PARTIAL' : announcementsSnapshot.status === 'OK' && announcementsSnapshot.sourceMeta?.nseAnnouncementsStatus === 'OK' && announcementsSnapshot.sources?.some((source) => source.name === 'BSE Corporate Filings' && source.status === 'OK') ? 'OK' : announcementsSnapshot.items.length > 0 ? 'PARTIAL' : 'UNAVAILABLE',
        fetchedAtUtc: announcementsSnapshot?.fetchedAtUtc ?? null,
        error: announcementsRefreshError ?? announcementsSnapshot?.sourceMeta?.nseLastError ?? announcementsSnapshot?.sourceMeta?.bseLastError ?? null,
      },
      macroNews: {
        status: !macroData || !macroData.feeds.some((feed) => feed.status === 'OK')
          ? 'UNAVAILABLE'
          : macroRefreshError || macroData.feeds.some((feed) => feed.status !== 'OK') ? 'PARTIAL'
          : macroFetchedAt > 0 && Date.now() - macroFetchedAt > 24 * 60 * 60 * 1000 ? 'STALE' : 'OK',
        fetchedAtUtc: macroFetchedAt > 0 && macroFetchedAt <= Date.now() ? new Date(macroFetchedAt).toISOString() : null,
        ageMinutes: macroFetchedAt > 0 && macroFetchedAt <= Date.now() ? Math.max(0, Math.round((Date.now() - macroFetchedAt) / 60000)) : null,
        error: macroRefreshError ?? (macroData && macroData.feeds.some((feed) => feed.status !== 'OK')
          ? macroData.feeds.filter((feed) => feed.status !== 'OK').map((feed) => feed.name).join(', ') + ' unavailable'
          : null),
      },
      sectorRotation: {
        status: !liveSectorSnapshot ? 'UNAVAILABLE' : sectorRefreshError ? 'STALE' : 'OK',
        fetchedAtUtc: null,
        error: sectorRefreshError,
      },
    },
    historyBySymbol: ctx.historyBySymbol,
    ipoSummary: {
      verifiedCount: ipoOverview.stats.under1yCount ?? ipoOverview.stats.totalIpos,
      liquidDeliveryABCount: ipoOverview.stats.deliveryABLiquidCount ?? ipoOverview.stats.deliveryABCount,
      totalDeliveryABCount: ipoOverview.stats.deliveryABCount,
      readOnly: true,
      affectsScannerScore: false,
      affectsSlFloor: false,
    },
  };
}

async function runSilentBrainCoordinatorUnlocked(
  options?: { force?: boolean; sendTelegram?: boolean; refreshRiskWatch?: boolean; cycleType?: BrainReportCycleType },
  deps?: BrainCoordinatorDeps
): Promise<BrainBriefSnapshot> {
  const brainDir = deps?.brainDir ?? DEFAULT_BRAIN_DIR;
  const now = deps?.now ?? (() => new Date());
  const force = Boolean(options?.force);
  const refreshRiskWatch = Boolean(options?.refreshRiskWatch);
  const cycleType: BrainReportCycleType = refreshRiskWatch ? 'RISK_REFRESH' : options?.cycleType ?? 'EOD';
  const previousBrief = loadCachedBrainBrief(brainDir);
  const previousFullReportUtc = previousBrief.lastFullReportUpdatedUtc ?? null;
  let reportWindow = buildBrainReportWindow(cycleType, now().toISOString(), previousFullReportUtc);

  // Every report cycle re-reads its evidence sources; a session-date-only fast path
  // can miss same-session Catalyst, announcement, macro and Casebook changes.
  const loadInputs = deps?.loadInputs ?? (() => defaultLoadBrainInputs({ refreshRiskWatch }));
  let inputs: BrainDeskInputs & { marketRegime: string };
  try {
    inputs = await loadInputs();
    reportWindow = buildBrainReportWindow(cycleType, now().toISOString(), previousFullReportUtc);
    inputs.asOfCutoffUtc = reportWindow.reportWindowEndUtc;
  } catch (error) {
    const reason = String((error as Error)?.message ?? 'Core Brain input loading failed')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 180);
    const fallback: BrainBriefSnapshot = {
      ...previousBrief,
      cycleType,
      reportWindowStartUtc: reportWindow.reportWindowStartUtc,
      reportWindowEndUtc: reportWindow.reportWindowEndUtc,
      lastFullReportUpdatedUtc: previousFullReportUtc,
      lastUpdatedUtc: now().toISOString(),
      synthesisMode: 'DETERMINISTIC_FALLBACK',
      executiveBrief: 'PARTIAL REPORT — core input loading failed. No fresh research was generated; prior desk snapshots remain unchanged with their original timestamps.',
      geminiSynthesis: { attempted: false, status: 'INPUTS_UNAVAILABLE', failureReason: reason },
      feedHealth: {
        announcements: { status: 'UNAVAILABLE', fetchedAtUtc: null, error: reason },
        macroNews: { status: 'UNAVAILABLE', fetchedAtUtc: null, ageMinutes: null, error: reason },
        catalystSidecar: { status: 'ERROR', itemCount: 0, warningsCount: 0, errors: [reason] },
        casebook: { status: 'UNAVAILABLE', itemCount: 0, excludedCount: 0 },
        sectorRotation: { status: 'UNAVAILABLE', fetchedAtUtc: null, error: reason },
      },
      anomalies: [...previousBrief.anomalies, { severity: 'HIGH' as const, sourceDesk: 'coordinator' as const, title: 'Core Brain Input Loading Failed', detail: reason }].slice(0, 30),
    };
    try {
      atomicWriteJsonSync(getBriefFilePath(brainDir), fallback, { pretty: true, preserveBackup: true });
    } catch (persistError) {
      console.error('[brainCoordinator] Failed to persist partial fallback brief:', (persistError as Error)?.message ?? 'unknown error');
    }
    return fallback;
  }
  const sessionDate = (inputs.sessionDate || '').trim();
  const casebookCutoffUtc = reportWindow.reportWindowEndUtc;
  const eventCasebookEvidence = await loadPointInTimeCasebookEvidence(casebookCutoffUtc);
  const macroNewsEvidence = buildMacroNewsEvidence(inputs.macroNewsItems ?? [], casebookCutoffUtc);
  const forecastSymbols = Array.from(new Set(
    (inputs.logbook?.rows ?? [])
      .map((row) => (row?.symbol || '').trim().toUpperCase())
      .filter(Boolean),
  ));
  const forecastContext = (deps?.forecastContextBuilder ?? buildAgentBrainForecastContext)(
    forecastSymbols,
    { asOfCutoffUtc: reportWindow.reportWindowEndUtc },
  );

  const radarRes = runRadarLogbookDesk({
    sessionDate,
    logbook: inputs.logbook,
    force: true,
    brainDir,
  });
  const instRes = runInstitutionalDesk({
    sessionDate,
    footprint: inputs.footprint,
    fundamentals: inputs.fundamentals,
    bulkDeals: inputs.bulkDeals,
    bulkDealsTotal: inputs.bulkDealsTotal,
    fiiDiiDaily: inputs.fiiDiiDaily,
    fiiDiiFetchedAtUtc: inputs.fiiDiiFetchedAtUtc,
    force,
    brainDir,
  });
  const volRes = runVolatilityBreakoutDesk({
    sessionDate,
    logbook: inputs.logbook,
    force,
    brainDir,
  });
  const secRes = runSectorWatchDesk({
    sessionDate,
    liveSectorSnapshot: inputs.liveSectorSnapshot,
    eodSectorSentiment: inputs.eodSectorSentiment,
    announcementsSnapshot: inputs.announcementsSnapshot,
    announcementAsOfDate: inputs.riskWatchAsOfDate,
    announcementAsOfCutoffUtc: reportWindow.reportWindowEndUtc,
    force: true,
    brainDir,
  });
  const stratRes = runStrategyDiscoveryDesk({
    sessionDate,
    marketRegime: inputs.marketRegime,
    logbook: inputs.logbook,
    footprint: inputs.footprint,
    bulkDeals: inputs.bulkDeals,
    liveSectorSnapshot: inputs.liveSectorSnapshot,
    eodSectorSentiment: inputs.eodSectorSentiment,
    radar: radarRes.snapshot,
    volatility: volRes.snapshot,
    historyBySymbol: inputs.historyBySymbol,
    force,
    brainDir,
  });

  // Strict coordinator-level idempotency only when raw on-disk brain_brief.json
  // matches all 5 current desk snapshots and strategy rulesVersion.
  const rawBrief = readRawBrainBrief(brainDir);
  const rawBriefMatchesDesks = doesRawBriefMatchDesks(rawBrief, sessionDate, {
    radarLogbookDesk: radarRes.snapshot,
    institutionalDesk: instRes.snapshot,
    volatilityBreakoutDesk: volRes.snapshot,
    sectorWatchDesk: secRes.snapshot,
    strategyDiscoveryDesk: stratRes.snapshot,
  });

  if (
    !force &&
    sessionDate &&
    rawBriefMatchesDesks &&
    radarRes.skippedAsDuplicate &&
    instRes.skippedAsDuplicate &&
    volRes.skippedAsDuplicate &&
    secRes.skippedAsDuplicate &&
    stratRes.skippedAsDuplicate &&
    previousBrief.forecastContext?.status === forecastContext.status &&
    JSON.stringify(previousBrief.forecastContext?.requestedSymbols ?? []) === JSON.stringify(forecastContext.requestedSymbols) &&
    JSON.stringify(previousBrief.forecastContext?.forecasts ?? []) === JSON.stringify(forecastContext.forecasts) &&
    JSON.stringify(previousBrief.forecastContext?.calibration ?? []) === JSON.stringify(forecastContext.calibration) &&
    JSON.stringify(previousBrief.forecastContext?.limitations ?? []) === JSON.stringify(forecastContext.limitations) &&
    previousBrief.forecastContext?.truncated === forecastContext.truncated
  ) {
    return {
      ...previousBrief,
      hasGeminiKey: Boolean((deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY)?.trim()),
    };
  }

  const { anomalies: deskAnomalies, regimeShifted } = detectAnomalies({
    marketRegime: inputs.marketRegime,
    previousRegime: previousBrief.marketRegime,
    radar: radarRes.snapshot,
    institutional: instRes.snapshot,
    volatility: volRes.snapshot,
    sector: secRes.snapshot,
    strategyDiscovery: stratRes.snapshot,
  });

  const reportCutoffMs = Date.parse(reportWindow.reportWindowEndUtc);
  const pitAnnItems = Number.isFinite(reportCutoffMs)
    ? (inputs.announcementsSnapshot?.items ?? []).filter((a) => {
        const publishedMs = Date.parse(a.publishedAtUtc);
        return Number.isFinite(publishedMs) && publishedMs <= reportCutoffMs;
      })
    : [];

  const brokerCallShadowNotes: BrokerCallShadowNote[] = [];
  if (sessionDate) {
    const annItems = pitAnnItems;
    const candidatesBySym = new Map<string, BrokerCallCandidateInput[]>();
    for (const a of annItems) {
      if (a.source !== 'RSS_NEWS') continue;
      const sym = (a.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const list = candidatesBySym.get(sym) ?? [];
      list.push({ ...a, url: a.attachmentUrl ?? null });
      candidatesBySym.set(sym, list);
    }
    const shortlistSymbols = new Set<string>(
      (inputs.logbook?.rows ?? [])
        .slice(0, 20)
        .map((r) => (r.symbol || '').trim().toUpperCase())
        .filter(Boolean)
    );
    for (const sym of candidatesBySym.keys()) {
      shortlistSymbols.add(sym);
    }
    for (const sym of shortlistSymbols) {
      const explicit = deps?.brokerCallCandidatesBySymbol?.get(sym) ?? [];
      const cached =
        !deps?.loadInputs && !deps?.brokerCallCandidatesBySymbol
          ? (getCachedStockNewsSync(sym)?.items ?? [])
          : [];
      const combined = [...(candidatesBySym.get(sym) ?? []), ...explicit, ...cached];
      if (combined.length === 0) continue;
      const note = selectTopBrokerCallShadowNoteForSymbol({
        symbol: sym,
        asOfDate: sessionDate,
        candidates: combined,
      });
      if (note) {
        brokerCallShadowNotes.push(note);
        if (brokerCallShadowNotes.length >= 5) break;
      }
    }
  }

  const observationHighlights: ObservationSnapshot[] = [];
  const membershipSnap = loadUniverseMembershipSnapshot();
  if (sessionDate && inputs.historyBySymbol) {
    const annItems = pitAnnItems;
    for (const row of (inputs.logbook?.rows ?? []).slice(0, 5)) {
      const sym = (row?.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const hist = inputs.historyBySymbol.get(sym);
      const membership = resolveUniverseMembership(sym, sessionDate, membershipSnap);
      const hasBulk =
        inputs.bulkDeals?.some(
          (d) => (d.symbol || '').trim().toUpperCase() === sym && (!d.date || d.date <= sessionDate)
        ) ?? false;
      const hasUnverified = annItems.some(
        (a) => (a.symbol || '').trim().toUpperCase() === sym && a.source === 'RSS_NEWS'
      );
      observationHighlights.push(
        computeObservationSnapshot({
          symbol: sym,
          asOfDate: sessionDate,
          bars: hist,
          rvol: typeof row.rvol === 'number' ? row.rvol : null,
          deliveryPct: typeof row.delivPer === 'number' ? row.delivPer : null,
          hasBulkOrBlock: hasBulk,
          unverifiedSpike: hasUnverified && !hasBulk,
          marketRegime: inputs.marketRegime,
          isNifty500: membership.displayLabel === '[N500-CASH]',
          isFno: membership.isFno,
        })
      );
    }
  }

  const niftyBarsReadOnly = loadNiftyBenchmarkCache()?.bars ?? null;
  const trendTemplateUniverse =
    inputs.historyBySymbol && inputs.historyBySymbol.size > 0
      ? evaluateUniverseTrendTemplateReadOnly({
          historyBySymbol: inputs.historyBySymbol,
          niftyBars: niftyBarsReadOnly,
          asOfDate: sessionDate || null,
          freshnessStatus: 'EOD_FALLBACK',
          benchmarkHashPinned: Boolean(niftyBarsReadOnly && niftyBarsReadOnly.length > 0),
        })
      : null;
  const ttBySym: Map<string, TrendTemplateReadOnlyTelemetry> | null =
    trendTemplateUniverse?.bySymbol ?? null;

  const obsBySym = new Map(observationHighlights.map((o) => [o.symbol, o]));
  const brokerBySym = new Map(brokerCallShadowNotes.map((b) => [b.symbol, b]));
  const sidecarSnap = deps?.catalystSidecarSnapshot ?? getCachedCatalystSidecar();
  const announcementSnapshot = inputs.announcementsSnapshot;
  const completeFreshFilingCoverage = hasCompleteFreshExchangeFilingCoverage(
    announcementSnapshot, sessionDate, now().toISOString(), reportWindow.reportWindowEndUtc
  );
  const feedHealth: {
    announcements: NonNullable<BrainBriefSnapshot['feedHealth']>['announcements'];
    macroNews: NonNullable<BrainBriefSnapshot['feedHealth']>['macroNews'];
    catalystSidecar: NonNullable<BrainBriefSnapshot['feedHealth']>['catalystSidecar'];
    sectorRotation: { status: 'OK' | 'STALE' | 'UNAVAILABLE'; fetchedAtUtc: string | null; error: string | null };
    casebook: { status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE'; itemCount: number; excludedCount: number };
  } = {
    announcements: inputs.feedHealth?.announcements ?? { status: inputs.announcementsSnapshot?.status === 'OK' ? 'OK' : inputs.announcementsSnapshot?.items?.length ? 'PARTIAL' : 'UNAVAILABLE', fetchedAtUtc: inputs.announcementsSnapshot?.fetchedAtUtc ?? null, error: inputs.announcementsSnapshot?.sourceMeta?.nseLastError ?? inputs.announcementsSnapshot?.sourceMeta?.bseLastError ?? null },
    macroNews: inputs.feedHealth?.macroNews ?? { status: 'UNAVAILABLE', fetchedAtUtc: null, ageMinutes: null, error: null },
    catalystSidecar: { status: sidecarSnap.freshness, itemCount: sidecarSnap.itemsCount, warningsCount: sidecarSnap.warningsCount, errors: sidecarSnap.feedErrors.slice(0, 5) },
    sectorRotation: inputs.feedHealth?.sectorRotation ?? { status: 'UNAVAILABLE', fetchedAtUtc: null, error: null },
    casebook: { status: eventCasebookEvidence.status, itemCount: eventCasebookEvidence.items.length, excludedCount: eventCasebookEvidence.excludedCount },
  };
  const anomalies: BrainAnomaly[] = [...deskAnomalies];
  for (const [name, feed] of [['Announcements', feedHealth.announcements], ['Macro News', feedHealth.macroNews], ['Catalyst Sidecar', feedHealth.catalystSidecar], ['Sector Rotation', feedHealth.sectorRotation], ['Event Casebook', feedHealth.casebook]] as const) {
    const status = feed.status;
    if (status !== 'OK' && status !== 'LIVE' && status !== 'AVAILABLE') anomalies.push({ severity: status === 'UNAVAILABLE' || status === 'STALE' || status === 'ERROR' ? 'HIGH' : 'MEDIUM', sourceDesk: 'coordinator', title: name + ' Feed Health', detail: (name + ' feed status is ' + status + '; report evidence coverage may be partial. ' + ('error' in feed ? feed.error ?? '' : '')).slice(0, 250) });
  }
  if (feedHealth.catalystSidecar.errors.length > 0) anomalies.push({ severity: 'MEDIUM', sourceDesk: 'coordinator', title: 'Catalyst Sidecar Feed Errors', detail: feedHealth.catalystSidecar.errors.join('; ').slice(0, 250) });
  const debateCandidateInputs: ShortlistDebateCandidateInput[] = (inputs.logbook?.rows ?? [])
    .slice(0, 3)
    .map((row) => {
      const sym = (row?.symbol || '').trim().toUpperCase();
      const obs = obsBySym.get(sym) ?? null;
      const symFilings = pitAnnItems
        .filter((a) => (a.symbol || '').trim().toUpperCase() === sym)
        .slice(0, 5);
      const hasVerifiedExchangeFiling = symFilings.some(isVerifiedExchangeFilingEvidence);
      return {
        symbol: sym,
        asOfDate: sessionDate || null,
        closePrice: typeof row.latestClosePrice === 'number' ? row.latestClosePrice : null,
        rvol: typeof row.rvol === 'number' ? row.rvol : null,
        delivPer: typeof row.delivPer === 'number' ? row.delivPer : null,
        avwapState: obs?.avwapAndProfile.avwapState ?? null,
        avwapDistancePct: null,
        stopLoss: typeof row.stopLoss === 'number' ? row.stopLoss : null,
        invalidationFloor: null,
        entryLow: typeof row.plannedEntryZone?.low === 'number' ? row.plannedEntryZone.low : null,
        entryHigh: typeof row.plannedEntryZone?.high === 'number' ? row.plannedEntryZone.high : null,
        target1: typeof row.target1 === 'number' ? row.target1 : null,
        target2: typeof row.target2 === 'number' ? row.target2 : null,
        sectorName: row.sector || null,
        marketRegime: inputs.marketRegime,
        shadowConfidenceCap: obs?.funnel.stage2Observation.confidenceCap ?? 50,
        filingDataStatus: symFilings.length === 0
          ? completeFreshFilingCoverage ? 'NONE' : 'FILINGS_UNAVAILABLE'
          : hasVerifiedExchangeFiling ? 'VERIFIED_FILING' : 'UNVERIFIED_SPIKE',
        verifiedFilings: symFilings.map((a) => ({
          headline: a.headline,
          publishedAtUtc: a.publishedAtUtc,
          publishedIstLabel: a.publishedIstLabel,
          source: a.source,
          exchange: a.exchange,
          sentiment: a.sentiment,
          sourceUrl: a.attachmentUrl ?? null,
          sourceVerification: isVerifiedExchangeFilingEvidence(a) ? 'OFFICIAL_PRIMARY' : 'UNVERIFIED',
        })),
        brokerCallShadow: brokerBySym.get(sym) ?? null,
        observationDna: obs,
        trendTemplate: ttBySym?.get(sym) ?? null,
        catalystSidecarItems: sidecarSnap.bySymbol?.[sym] ?? [],
      };
    });
  const shortlistDebate =
    debateCandidateInputs.length > 0
      ? buildShortlistDebatePass(debateCandidateInputs, {
          asOfDate: sessionDate || null,
          maxItems: 3,
        })
      : null;

  const slRows = selectRecentSlPostMortemEvents(inputs.logbook?.rows ?? [], sessionDate, 5);
  const slPostMortemInputs: SlPostMortemInput[] = slRows.map((row) => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const uInfo = resolveUniverseMembership(sym, row.slHitDate || sessionDate || null, membershipSnap);
    // Use the shared PIT-safe builder so exit-bar open/high/low/close and Trend Template
    // are all anchored strictly to the SL date, never to the current EOD snapshot.
    return buildSlPostMortemInputFromHistory({
      symbol: sym,
      slDate: row.slHitDate || null,
      asOfDate: sessionDate || null,
      history: nsePipeline.getHistoryForSymbol(sym),
      stopLossPrice: typeof row.stopLoss === 'number' ? row.stopLoss : null,
      entryPrice: typeof row.entryTriggerPrice === 'number' ? row.entryTriggerPrice : null,
      rvol: typeof row.rvol === 'number' ? row.rvol : null,
      delivPer: typeof row.delivPer === 'number' ? row.delivPer : null,
      providerSector: row.sector || null,
      isFno: uInfo.isFno,
      daysSinceEntry: typeof row.sessionsSinceTriggered === 'number' ? row.sessionsSinceTriggered : null,
      brokerCallShadow: brokerBySym.get(sym) ?? null,
    });
  });
  const slPostMortem =
    slPostMortemInputs.length > 0
      ? buildSlPostMortemReport(slPostMortemInputs, {
          asOfDate: sessionDate || null,
          maxItems: 5,
        })
      : null;

  const sectorBySymbolForSidecar = new Map<string, string>();
  for (const row of inputs.logbook.rows ?? []) {
    const sym = (row.symbol || '').trim().toUpperCase();
    const sec = (row.sector || '').trim();
    if (sym && sec) sectorBySymbolForSidecar.set(sym, sec);
  }
  const sectorRotationSidecar = buildSectorRotationSidecarFromSources({
    asOfDate: sessionDate || null,
    liveSectorSnapshot: inputs.liveSectorSnapshot,
    eodSectorSentiment: inputs.eodSectorSentiment,
    announcements: pitAnnItems,
    catalystSidecarItems: sidecarSnap.items ?? [],
    sectorBySymbol: sectorBySymbolForSidecar,
  });

  // Strictly read-only 4-gate shadow evaluation run AFTER both sidecarSnap and sectorRotationSidecar
  const catalystShadowEvaluation = evaluateCatalystShadowStrategies({
    asOfDate: sessionDate || null,
    logbookRows: inputs.logbook?.rows ?? [],
    historyBySymbol: inputs.historyBySymbol,
    sidecarSnapshot: sidecarSnap,
    announcements: pitAnnItems,
    bulkDeals: inputs.bulkDeals ?? [],
    sectorRotationSidecar,
    marketRegime: inputs.marketRegime,
  });

  let synthesisMode: BrainBriefSnapshot['synthesisMode'] = 'DETERMINISTIC_FALLBACK';
  let executiveBrief = buildDeterministicExecutiveBrief({
    sessionDate,
    marketRegime: inputs.marketRegime,
    radar: radarRes.snapshot,
    institutional: instRes.snapshot,
    volatility: volRes.snapshot,
    sector: secRes.snapshot,
    strategyDiscovery: stratRes.snapshot,
    anomalies,
    trendTemplateSummary: trendTemplateUniverse?.summary ?? null,
    catalystSidecarSummary: sidecarSnap,
    sectorRotationSidecar,
    forecastContext,
  });

  const apiKey = (deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY)?.trim();
  const hasGeminiKey = Boolean(apiKey);
  let geminiSynthesisStatus: NonNullable<BrainBriefSnapshot['geminiSynthesis']>['status'] = !apiKey ? 'NO_API_KEY' : refreshRiskWatch ? 'SKIPPED_RISK_WATCH' : 'EMPTY_RESPONSE';
  let geminiFailureReason: string | null = null;
  const geminiSynthesisAttempted = Boolean(apiKey && !refreshRiskWatch);
  // Six-hour risk-watch refresh is a deterministic data/desk refresh, not a report cycle.
  // Preserve the agreed two deep Gemini synthesis windows (morning and EOD).
  if (apiKey && !refreshRiskWatch) {
    try {
      const ai = deps?.geminiClientFactory
        ? deps.geminiClientFactory(apiKey)
        : (new GoogleGenAI({
            apiKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          }) as unknown as {
            interactions: {
              create: (
                params: Record<string, unknown>,
                options?: { timeout_ms?: number; fetchOptions?: { signal?: AbortSignal } }
              ) => Promise<{ output_text?: string }>;
            };
          });

      // Strictly compact aggregated JSON summary (never raw Bhavcopy dumps)
      const fmtShadowExit = (stats: ShadowExitAggregateStats | undefined) =>
        stats
          ? {
              sampleSize: stats.sampleSize ?? 'UNAVAILABLE',
              avgReturnPct: stats.avgReturnPct ?? 'UNAVAILABLE',
              winRatePct: stats.winRatePct ?? 'UNAVAILABLE',
              profitFactor: stats.profitFactor ?? 'UNAVAILABLE',
              whipsawCount: stats.whipsawCount ?? 'UNAVAILABLE',
            }
          : 'UNAVAILABLE';
      const fmtShadowFilter = (bucket: ShadowFilterBucketStats | undefined) =>
        bucket
          ? {
              sampleSize: bucket.sampleSize ?? 'UNAVAILABLE',
              resolvedCount: bucket.resolvedCount ?? 'UNAVAILABLE',
              winRatePct: bucket.winRatePct ?? 'UNAVAILABLE',
              profitFactor: bucket.profitFactor ?? 'UNAVAILABLE',
              filteredOutCount: bucket.filteredOutCount ?? 'UNAVAILABLE',
            }
          : 'UNAVAILABLE';

      const compactSummary = {
        sessionDate,
        totalMacroNewsEvidenceCount: macroNewsEvidence.filter((item) => item.publishedAtUtc >= reportWindow.reportWindowStartUtc && item.publishedAtUtc <= reportWindow.reportWindowEndUtc).length,
        macroNewsEvidence: macroNewsEvidence.filter((item) => item.publishedAtUtc >= reportWindow.reportWindowStartUtc && item.publishedAtUtc <= reportWindow.reportWindowEndUtc).slice(0, 8),
        cycleType,
        reportWindowStartUtc: reportWindow.reportWindowStartUtc,
        reportWindowEndUtc: reportWindow.reportWindowEndUtc,
        eventCasebookEvidence: {
          status: eventCasebookEvidence.status, asOfCutoffUtc: eventCasebookEvidence.asOfCutoffUtc,
          excludedCount: eventCasebookEvidence.excludedCount,
          totalItemsInWindow: eventCasebookEvidence.items.filter((item) => item.eventTimeUtc >= reportWindow.reportWindowStartUtc && item.eventTimeUtc <= reportWindow.reportWindowEndUtc).length,
          truncated: eventCasebookEvidence.items.filter((item) => item.eventTimeUtc >= reportWindow.reportWindowStartUtc && item.eventTimeUtc <= reportWindow.reportWindowEndUtc).length > 8,
          items: eventCasebookEvidence.items.filter((item) => item.eventTimeUtc >= reportWindow.reportWindowStartUtc && item.eventTimeUtc <= reportWindow.reportWindowEndUtc).slice(0, 8),
        },
        marketRegime: inputs.marketRegime,
        regimeShifted,
        // Keep Gemini's forecast evidence projection bounded; full immutable context stays in the ledger/brief.
        aimiforecast: {
          status: forecastContext.status,
          asOfCutoffUtc: forecastContext.asOfCutoffUtc,
          totalForecastCount: forecastContext.forecasts.length,
          forecasts: forecastContext.forecasts.slice(0, 5).map((f) => ({
            symbol: f.symbol,
            horizonSessions: f.horizon,
            target: f.target,
            probabilityPct: f.probabilityPct,
            confidenceInterval95Pct: f.confidenceInterval95Pct,
            sampleQuality: f.sampleQuality,
            sampleCount: f.sampleCount,
            distinctSymbolCount: f.distinctSymbolCount,
            lifecycle: f.lifecycle,
            resolvedOutcome: f.resolvedOutcome,
            evidenceRefs: f.evidenceRefs.slice(0, 2).map((ref) => ({
              refId: ref.refId,
              source: ref.source,
              verification: ref.verification,
              freshness: ref.freshness,
              sourceEventTimeUtc: ref.sourceEventTimeUtc,
            })),
            counterEvidenceTotalCount: f.counterEvidence.length,
            counterEvidenceTruncated: f.counterEvidence.length > 2,
            counterEvidence: f.counterEvidence.slice(0, 2),
            invalidationConditionsTotalCount: f.invalidationConditions.length,
            invalidationConditionsTruncated: f.invalidationConditions.length > 2,
            invalidationConditions: f.invalidationConditions.slice(0, 2),
            limitationsTotalCount: f.limitations.length,
            limitationsTruncated: f.limitations.length > 2,
            limitations: f.limitations.slice(0, 2),
          })),
          totalCalibrationSummaryCount: forecastContext.calibration.length,
          calibration: forecastContext.calibration.slice(0, 5).map((c) => ({
            horizonSessions: c.horizon,
            modelId: c.modelId,
            modelVersion: c.modelVersion,
            resolvedCount: c.resolvedCount,
            independentResolvedCount: c.independentResolvedCount,
            overlappingForecastCount: c.overlappingForecastCount,
            distinctSymbolCount: c.distinctSymbolCount,
            brierScore: c.brierScore,
            expectedCalibrationErrorPct: c.expectedCalibrationErrorPct,
            sampleQuality: c.sampleQuality,
          })),
          totalLimitationsCount: forecastContext.limitations.length,
          limitationsTruncated: forecastContext.limitations.length > 5,
          limitations: forecastContext.limitations.slice(0, 5),
          instruction: 'Copy numeric probabilities, lifecycle and point-in-time calibration diagnostics exactly. Never create, interpolate, update or infer probabilities or metrics. Calibration is descriptive only, not proof of model skill. Event references are association only, not causality.',
        },
        radarLogbook: {
          observingCount: radarRes.snapshot.observingCount,
          triggeredCount: radarRes.snapshot.triggeredCount,
          newTransitionsTodayCount: radarRes.snapshot.newTransitionsTodayCount,
          t1HitCount: radarRes.snapshot.t1HitCount,
          t2HitCount: radarRes.snapshot.t2HitCount,
          slHitCount: radarRes.snapshot.slHitCount,
          triggeredWinRatePct: radarRes.snapshot.triggeredWinRatePct ?? 'UNAVAILABLE',
          shadowExitSummary: inputs.logbook.shadowExitSummary
            ? {
                fixedBaseline: fmtShadowExit(inputs.logbook.shadowExitSummary.fixedBaseline),
                ema9Trail: fmtShadowExit(inputs.logbook.shadowExitSummary.ema9Trail),
                ema21Trail: fmtShadowExit(inputs.logbook.shadowExitSummary.ema21Trail),
              }
            : 'UNAVAILABLE',
          shadowFilterComparison: inputs.logbook.shadowFilterComparison
            ? {
                allEntries: fmtShadowFilter(inputs.logbook.shadowFilterComparison.allEntries),
                niftyGtEma44Only: fmtShadowFilter(inputs.logbook.shadowFilterComparison.niftyGtEma44Only),
                top3SectorOnly: fmtShadowFilter(inputs.logbook.shadowFilterComparison.top3SectorOnly),
                niftyGtEma44AndTop3Sector: fmtShadowFilter(
                  inputs.logbook.shadowFilterComparison.niftyGtEma44AndTop3Sector
                ),
              }
            : 'UNAVAILABLE',
        },
        institutional: {
          officialFundamentalsCount: instRes.snapshot.officialFundamentalsCount,
          secondaryFundamentalsCount: instRes.snapshot.secondaryFundamentalsCount,
          distributionTrapCount: instRes.snapshot.distributionTrapCount ?? 'UNAVAILABLE',
          bulkDealProvenance: instRes.snapshot.bulkDealProvenance,
          bulkDealIsTruncated: Boolean(instRes.snapshot.bulkDealIsTruncated),
          fiiDiiStatus: instRes.snapshot.fiiDiiStatus,
        },
        volatilityBreakout: {
          overallHoldRatePct: volRes.snapshot.overallHoldRatePct ?? 'UNAVAILABLE',
          overallFailureRatePct: volRes.snapshot.overallFailureRatePct ?? 'UNAVAILABLE',
          breakoutFailureSpike: volRes.snapshot.breakoutFailureSpike,
        },
        sectorWatch: {
          feedSource: secRes.snapshot.feedSource,
          heavyweightDampedCount: secRes.snapshot.heavyweightDampedCount,
          topSectors: secRes.snapshot.topSectors.map((s) => s.sector),
          announcementRiskCount: secRes.snapshot.announcementRiskCount,
          announcementRedFlags: secRes.snapshot.announcementRedFlags.slice(0, 5).map((item) => ({
            symbol: item.symbol, headline: item.headline, publishedAtUtc: item.publishedAtUtc,
            source: item.source, sourceUrl: item.sourceUrl ?? null,
            sourceVerification: item.sourceVerification ?? 'UNVERIFIED', verified: item.verified,
          })),
        },
        strategyDiscovery: {
          activated: stratRes.snapshot.activated,
          proposedStrategies: stratRes.snapshot.proposedStrategies.map((s) => ({
            id: s.id,
            status: s.status,
            sampleSize: s.sampleSize,
            resolvedSampleSize: s.resolvedSampleSize,
            winRatePct: s.winRatePct ?? 'UNAVAILABLE',
            profitFactor: s.profitFactor ?? 'UNAVAILABLE',
            slHitRatePct: s.slHitRatePct ?? 'UNAVAILABLE',
            ...(s.ohlcVcpComparison
              ? {
                  ohlcVcpComparison: {
                    zone: [s.ohlcVcpComparison.zoneSpreadRuleCount, s.ohlcVcpComparison.zoneSpreadRuleResolved, s.ohlcVcpComparison.zoneSpreadRuleWinRatePct ?? 'UNAVAILABLE'],
                    range: [s.ohlcVcpComparison.rangeRatioRuleCount, s.ohlcVcpComparison.rangeRatioRuleResolved, s.ohlcVcpComparison.rangeRatioRuleWinRatePct ?? 'UNAVAILABLE'],
                  },
                }
              : {}),
          })),
        },
        anomalies: anomalies.slice(0, 3).map((a) => ({ severity: a.severity, sourceDesk: a.sourceDesk, title: a.title.slice(0, 90) })),
        brokerCallShadowNotes: brokerCallShadowNotes.slice(0, 2).map((b) => ({
          symbol: b.symbol,
          rating: b.brokerRating,
          reportDate: b.reportDate,
          publishedAtUtc: b.publishedAtUtc ?? null,
          sourceUrl: b.sourceUrl ?? null,
          verified: b.verified,
          status: b.observationStatus,
          cap: b.shadowConfidenceCap,
        })),
        observationShadowSummary: observationHighlights.slice(0, 2).map((o) => ({
          symbol: o.symbol,
          regime: o.marketStructure.regime,
          avwap: o.avwapAndProfile.avwapState,
          dna: o.stockDNA.status,
          funnel: o.funnel.stage2Observation.status,
          cap: o.funnel.stage2Observation.confidenceCap,
          promotionReady: o.funnel.stage3PromotionGate.promotionReady,
          noTrade: o.noTradeFlags.slice(0, 1),
        })),
        ...(shortlistDebate && shortlistDebate.items.length > 0
          ? {
              shortlistDebate: shortlistDebate.items.slice(0, 2).map((d) => ({
                symbol: d.symbol,
                verdict: d.verdict,
                evidence: d.evidenceStatus,
                cap: d.shadowGuard.capPct,
                bullCase: d.bullCase,
                bearCase: d.bearCase,
                abstentionReason: d.abstentionReason,
                invalidatingTrigger: d.invalidatingTrigger,
                filingEvidence: (d.filingEvidence ?? []).slice(0, 5).map((filing) => ({
                  headline: filing.headline, publishedAtUtc: filing.publishedAtUtc,
                  source: filing.source, exchange: filing.exchange,
                  sourceUrl: filing.sourceUrl, sourceVerification: filing.sourceVerification,
                })),
              })),
            }
          : {}),
        ...(trendTemplateUniverse
          ? {
              trendTemplate8RuleStage2Universe: {
                readOnly: true,
                affectsScannerScore: false,
                affectsSlFloor: false,
                n: trendTemplateUniverse.summary.universeEvaluatedCount,
                stage2: trendTemplateUniverse.summary.stage2AlignedCount,
                nonStage2: trendTemplateUniverse.summary.nonStage2Count,
                incomplete: trendTemplateUniverse.summary.incompleteDataCount,
                emaBothUp: trendTemplateUniverse.summary.emaBothUpCount,
                overext: trendTemplateUniverse.summary.overextendedNoChaseCount,
              },
            }
          : {}),
        ...(sidecarSnap && (sidecarSnap.itemsCount > 0 || sidecarSnap.feedErrors.length > 0)
          ? {
              catSC: `${sidecarSnap.freshness} n${sidecarSnap.itemsCount} w${sidecarSnap.warningsCount}`,
            }
          : {}),
        ...(sectorRotationSidecar.sectors.length > 0
          ? {
              secRot: `L${sectorRotationSidecar.summaryCounts.leading}/I${sectorRotationSidecar.summaryCounts.improving}/W${sectorRotationSidecar.summaryCounts.weakening}/Lg${sectorRotationSidecar.summaryCounts.lagging} n${sectorRotationSidecar.sentimentSummary.noiseCount}`,
              topCatalystDrivers: sectorRotationSidecar.sectors.flatMap((sector) =>
                sector.topCatalystDrivers.map((driver) => ({
                  symbol: driver.symbol, sector: sector.sector, category: driver.category,
                  weight: driver.weight, headline: driver.headline, source: driver.source ?? null,
                  sourceUrl: driver.sourceUrl ?? null, publishedAtUtc: driver.publishedAtUtc ?? null,
                  sourceVerification: driver.sourceVerification ?? 'UNVERIFIED',
                }))
              ).slice(0, 5),
            }
          : {}),
        catShadow: `SC${catalystShadowEvaluation.summaryCounts.shadowCandidate}/CX${catalystShadowEvaluation.summaryCounts.contextOnly}/RJ${catalystShadowEvaluation.summaryCounts.shadowRejected}/IN${catalystShadowEvaluation.summaryCounts.insufficientData}`,
        ...(slPostMortem && slPostMortem.items.length > 0
          ? {
              slPostMortem: {
                countsByTag: slPostMortem.countsByTag,
                items: slPostMortem.items.slice(0, 2).map((it) => ({
                  symbol: it.symbol,
                  date: it.slDate,
                  tag: it.primaryTag,
                  pit: it.pitStatus,
                })),
              },
            }
          : {}),
      };

      const timeoutMs = deps?.timeoutMs ?? BRAIN_TIMEOUT_MS;
      const interaction = await withTimeout(
        (signal) =>
          ai.interactions.create(
            {
              model: BRAIN_MODEL,
              input: `Write a crisp 3-4 sentence ${cycleType === 'MORNING' ? 'Morning Intelligence' : cycleType === 'EOD' ? 'Market EOD' : 'Risk Watch'} Multi-Department AI Brain brief strictly grounded in this compact JSON summary and the report window. Preserve UNAVAILABLE for missing values; never fabricate numbers. For every specific filing, announcement, bulk/block deal, catalyst, geopolitical or corporate-event claim, append a citation exactly as [source:<64-character evidenceId>] copied from eventCasebookEvidence.items or macroNewsEvidence. Never invent citations; if no matching evidenceId exists, label the statement as an unverified hypothesis or omit it. Preserve all supplied counterEvidence, invalidationConditions, bull/bear conflicts, filing source URLs, verification labels and UTC timestamps; do not silently drop contrary evidence.\n${JSON.stringify(compactSummary)}`,
              system_instruction:
                'You are an autonomous market-intelligence research coordinator. Zero fabrication. Concise plain English/Hinglish. Preserve provenance tags. AIMI forecast probabilities are immutable deterministic inputs: copy exactly or omit; never calculate, interpolate, or modify them. Event links do not prove causality. Respect the supplied cycle type and UTC report window.',
              generation_config: { thinking_level: 'minimal' },
              store: false,
            },
            { timeout_ms: timeoutMs, fetchOptions: { signal } }
          ),
        timeoutMs,
        'Gemini Brain synthesis'
      );

      const generated = interaction.output_text?.trim();
      if (generated) {
        const validation = validateGeminiSynthesisNumbers(generated, compactSummary);
        if (validation.valid) {
          executiveBrief = generated;
          synthesisMode = 'GEMINI_AI';
          geminiSynthesisStatus = 'SUCCEEDED';
        } else {
          geminiSynthesisStatus = 'FAILED';
          geminiFailureReason = 'Output rejected: unsupported numeric claims (' + validation.unsupportedNumbers.join(', ') + '), unsupported evidence refs (' + validation.unsupportedEvidenceRefs.join(', ') + '), missing required event citation=' + validation.missingEvidenceCitation + '; deterministic brief retained.';
        }
      } else {
        geminiSynthesisStatus = 'EMPTY_RESPONSE';
        geminiFailureReason = 'Gemini returned an empty response; deterministic brief retained.';
      }
    } catch (err) {
      geminiSynthesisStatus = 'FAILED';
      const rawReason = (err as Error)?.message ?? 'Unknown Gemini synthesis error';
      geminiFailureReason = String(rawReason).replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 180);
      console.warn('[brainCoordinator] Gemini synthesis failed; deterministic fallback retained:', geminiFailureReason);
      // Keep deterministic fallback brief safely
    }
  }

  let lastTelegramDigestSessionDate = previousBrief.lastTelegramDigestSessionDate;
  const effectiveSessionDate = sessionDate || previousBrief.lastProcessedSessionDate;
  let telegramDedupPersistenceStatus: TelegramDedupPersistenceStatus = options?.sendTelegram === false || !sessionDate
    ? 'NOT_ATTEMPTED'
    : previousBrief.telegramDedupPersistenceStatus ?? 'NOT_ATTEMPTED';
  let telegramDigestSent = Boolean(
    effectiveSessionDate &&
      lastTelegramDigestSessionDate === effectiveSessionDate &&
      previousBrief.telegramDigestSent
  );
  const shouldSendTelegram =
    options?.sendTelegram !== false &&
    Boolean(sessionDate) &&
    lastTelegramDigestSessionDate !== sessionDate;

  if (shouldSendTelegram) {
    const selectedFinal = inputs.footprint?.selectedFinalCandidates ?? [];
    const allocatedCapitalInr = Number(
      selectedFinal
        .reduce(
          (sum, r) =>
            sum + (Number.isFinite(r.estimatedCapitalRequired) ? r.estimatedCapitalRequired : 0),
          0
        )
        .toFixed(2)
    );
    const footprintSummary = inputs.footprint
      ? {
          selectedCount: selectedFinal.length,
          maxPositions: 4,
          allocatedCapitalInr,
          cashRemainingInr: Math.max(0, Number((100_000 - allocatedCapitalInr).toFixed(2))),
        }
      : null;

    const sender = deps?.telegramSender ?? sendBrainDailyDigestTelegramAlert;
    const sent = await sender({
      sessionDate,
      marketRegime: inputs.marketRegime,
      summaryText: executiveBrief,
      anomalyCount: anomalies.length,
      ...(brokerCallShadowNotes.length > 0 ? { brokerCallShadowNotes } : {}),
      ...(observationHighlights.length > 0 ? { observationHighlights } : {}),
      ...(shortlistDebate ? { debatePass: shortlistDebate } : {}),
      ...(slPostMortem ? { slPostMortem } : {}),
      catalystSidecar: {
        version: sidecarSnap.version,
        freshness: sidecarSnap.freshness,
        itemsCount: sidecarSnap.itemsCount,
        warningsCount: sidecarSnap.warningsCount,
        readOnly: true,
        affectsScannerScore: false,
        affectsSlFloor: false,
      },
      sectorRotationSidecar,
      ...(footprintSummary ? { footprintSummary } : {}),
      ...(inputs.ipoSummary ? { ipoSummary: inputs.ipoSummary } : {}),
    });
    telegramDedupPersistenceStatus = deps?.telegramSender ? 'NOT_ATTEMPTED' : getTelegramAlertsPersistenceStatus();
    if (sent) {
      telegramDigestSent = true;
      lastTelegramDigestSessionDate = sessionDate;
    }
  }

  const nextBrief: BrainBriefSnapshot = {
    schemaVersion: 1,
    cycleType,
    reportWindowStartUtc: reportWindow.reportWindowStartUtc,
    reportWindowEndUtc: reportWindow.reportWindowEndUtc,
    lastFullReportUpdatedUtc: reportWindow.lastFullReportUpdatedUtc,
    lastProcessedSessionDate: sessionDate || previousBrief.lastProcessedSessionDate || null,
    lastUpdatedUtc: now().toISOString(),
    marketRegime: inputs.marketRegime,
    previousMarketRegime: previousBrief.marketRegime !== 'UNAVAILABLE' ? previousBrief.marketRegime : null,
    regimeShifted,
    synthesisMode,
    executiveBrief,
    hasGeminiKey,
    geminiSynthesis: { attempted: geminiSynthesisAttempted, status: geminiSynthesisStatus, failureReason: geminiFailureReason },
    feedHealth,
    telegramDigestSent,
    telegramDedupPersistenceStatus,
    lastTelegramDigestSessionDate,
    anomalies,
    ...(shortlistDebate ? { shortlistDebate } : {}),
    ...(slPostMortem ? { slPostMortem } : {}),
    ...(trendTemplateUniverse ? { trendTemplateSummary: trendTemplateUniverse.summary } : {}),
    catalystSidecar: {
      version: sidecarSnap.version,
      readOnly: true,
      affectsScannerScore: false,
      affectsSlFloor: false,
      freshness: sidecarSnap.freshness,
      itemsCount: sidecarSnap.itemsCount,
      warningsCount: sidecarSnap.warningsCount,
      feedErrors: sidecarSnap.feedErrors.slice(0, 5),
    },
    sectorRotationSidecar,
    catalystShadowEvaluations: catalystShadowEvaluation,
    catalystShadowEvaluation,
    forecastContext,
    eventCasebookEvidence,
    macroNewsEvidence,
    departments: {
      radarLogbookDesk: radarRes.snapshot,
      institutionalDesk: instRes.snapshot,
      volatilityBreakoutDesk: volRes.snapshot,
      sectorWatchDesk: secRes.snapshot,
      strategyDiscoveryDesk: stratRes.snapshot,
    },
  };

  atomicWriteJsonSync(getBriefFilePath(brainDir), nextBrief, {
    pretty: true,
    preserveBackup: true,
  });

  return nextBrief;
}


/** Serialize all coordinator executions for the same Brain Brief store to prevent duplicate sends and snapshot races. */
export function runSilentBrainCoordinator(
  options?: { force?: boolean; sendTelegram?: boolean; refreshRiskWatch?: boolean; cycleType?: BrainReportCycleType },
  deps?: BrainCoordinatorDeps
): Promise<BrainBriefSnapshot> {
  const brainDir = deps?.brainDir ?? DEFAULT_BRAIN_DIR;
  return withFileLock(getBriefFilePath(brainDir), () => runSilentBrainCoordinatorUnlocked(options, deps));
}
