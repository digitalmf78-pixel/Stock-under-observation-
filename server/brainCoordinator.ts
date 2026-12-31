import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import {
  AGENT_BRAIN_EVIDENCE_GUARD,
  buildAgentBrainForecastContext,
  resolveBrainEvidenceProvenance,
  type AgentBrainForecastContext,
} from './agentBrainForecastContext.ts';
import { nsePipeline } from './nsePipeline.ts';
import { buildRadarLogbook } from './radarLogbook.ts';
import { syncT1T2DailySnapshots } from './t1T2ReportStore.ts';
import { institutionalFootprintStore } from './institutionalFootprintStore.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { loadMacroDashboardDiskCache, loadNiftyBenchmarkCache, MACRO_CACHE_TTL_MS } from './openMacroNewsEngine.ts';
import {
  getFreshCachedLiveSectorRotationSnapshot,
  getLiveSectorRotationDashboard,
} from './services/liveSectorFeedService.ts';
import {
  getMarketAnnouncementsDashboard,
  isMarketAnnouncementsSnapshotFresh,
  loadCachedMarketAnnouncementsSnapshot,
} from './services/marketAnnouncementFeed.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import { readBrainBriefRecord, upsertBrainBriefRecord } from '../src/db/aimiStore.ts';
import { sendBrainDailyDigestTelegramAlert } from './telegramAlerts.ts';
import { sanitizeOpsAlertText } from './agentOpsAlert.ts';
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
import type { ShadowExitAggregateStats, ShadowFilterBucketStats } from '../src/types/trading.ts';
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

export type BrainCycleType = 'MORNING' | 'EOD' | 'MANUAL';

export interface BrainCycleReportSnapshot {
  sessionDate: string;
  cycleType: BrainCycleType;
  lastUpdatedUtc: string;
  marketRegime: string;
  synthesisMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  executiveBrief: string;
  anomalyCount: number;
  telegramDigestSent: boolean;
}

export interface BrainBriefSnapshot {
  schemaVersion: 1;
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  marketRegime: string;
  previousMarketRegime: string | null;
  regimeShifted: boolean;
  synthesisMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  executiveBrief: string;
  hasGeminiKey: boolean;
  telegramDigestSent: boolean;
  lastTelegramDigestSessionDate: string | null;
  /** Cycle-scoped completion and delivery markers, bounded to 60 recent cycles. */
  completedCycleKeys?: string[];
  telegramDigestCycleKeys?: string[];
  /** Independently retained morning/EOD/manual report snapshots. */
  cycleReports?: BrainCycleReportSnapshot[];
  lastProcessedCycleKey?: string | null;
  lastTelegramDigestCycleKey?: string | null;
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
  departments: {
    radarLogbookDesk: RadarLogbookDeskSnapshot | null;
    institutionalDesk: InstitutionalDeskSnapshot | null;
    volatilityBreakoutDesk: VolatilityBreakoutDeskSnapshot | null;
    sectorWatchDesk: SectorWatchDeskSnapshot | null;
    strategyDiscoveryDesk: StrategyDiscoveryDeskSnapshot | null;
  };
}

export interface BrainBriefSqlPort {
  read(briefKey?: string): Promise<BrainBriefSnapshot | null>;
  write(briefKey: string, brief: BrainBriefSnapshot): Promise<void>;
}

export interface BrainBriefHydrationResult {
  status: 'SQL_HYDRATED' | 'LOCAL_BACKFILLED' | 'IN_SYNC' | 'FALLBACK_LOCAL';
  sessionDate: string | null;
  error?: string;
}

export interface BrainCoordinatorDeps {
  brainDir?: string;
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
  sqlStore?: BrainBriefSqlPort | null;
}

export function getBriefFilePath(brainDir: string = DEFAULT_BRAIN_DIR): string {
  return getBrainDeskFilePath('brain_brief.json', brainDir);
}

const BRAIN_DESK_FILENAMES: ReadonlyArray<{
  key: keyof BrainBriefSnapshot['departments'];
  filename: string;
}> = [
  { key: 'radarLogbookDesk', filename: 'radar_logbook_desk.json' },
  { key: 'institutionalDesk', filename: 'institutional_desk.json' },
  { key: 'volatilityBreakoutDesk', filename: 'volatility_breakout_desk.json' },
  { key: 'sectorWatchDesk', filename: 'sector_watch_desk.json' },
  { key: 'strategyDiscoveryDesk', filename: 'strategy_discovery_desk.json' },
];

function safeSqlErrorMessage(error: unknown): string {
  return sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 220);
}

function resolveDefaultBrainBriefSqlPort(
  brainDir: string,
  provided?: BrainBriefSqlPort | null,
): BrainBriefSqlPort | null {
  if (provided !== undefined) return provided;
  if (path.resolve(brainDir) !== path.resolve(DEFAULT_BRAIN_DIR)) return null;
  if (!isSqlDatabaseConfigured()) return null;
  return {
    read: (briefKey = 'latest') =>
      readBrainBriefRecord(briefKey) as Promise<BrainBriefSnapshot | null>,
    write: (briefKey, brief) =>
      upsertBrainBriefRecord(briefKey, {
        schemaVersion: brief.schemaVersion ?? 1,
        lastProcessedSessionDate: brief.lastProcessedSessionDate ?? null,
        lastUpdatedUtc: brief.lastUpdatedUtc ?? '',
        marketRegime: brief.marketRegime ?? 'UNAVAILABLE',
        synthesisMode: brief.synthesisMode ?? 'DETERMINISTIC_FALLBACK',
        payload: brief as unknown as Record<string, unknown>,
      }),
  };
}

function hasBriefSessionData(brief: Partial<BrainBriefSnapshot> | null | undefined): boolean {
  return Boolean(
    brief &&
      typeof brief.lastProcessedSessionDate === 'string' &&
      isValidIsoCalendarDateFast(brief.lastProcessedSessionDate),
  );
}

function compareBriefFreshness(
  a: Partial<BrainBriefSnapshot>,
  b: Partial<BrainBriefSnapshot>,
): number {
  const dateA =
    typeof a.lastProcessedSessionDate === 'string' && isValidIsoCalendarDateFast(a.lastProcessedSessionDate)
      ? a.lastProcessedSessionDate
      : '';
  const dateB =
    typeof b.lastProcessedSessionDate === 'string' && isValidIsoCalendarDateFast(b.lastProcessedSessionDate)
      ? b.lastProcessedSessionDate
      : '';
  if (dateA !== dateB) return dateA.localeCompare(dateB);
  const tsA = typeof a.lastUpdatedUtc === 'string' ? Date.parse(a.lastUpdatedUtc) || 0 : 0;
  const tsB = typeof b.lastUpdatedUtc === 'string' ? Date.parse(b.lastUpdatedUtc) || 0 : 0;
  return tsA - tsB;
}

function restoreBrainBriefToDisk(brief: BrainBriefSnapshot, brainDir: string): void {
  atomicWriteJsonSync(getBriefFilePath(brainDir), brief, {
    pretty: true,
    preserveBackup: true,
  });
  const depts = brief.departments;
  if (depts && typeof depts === 'object') {
    for (const entry of BRAIN_DESK_FILENAMES) {
      const desk = depts[entry.key];
      if (desk && isValidCachedDeskSnapshot(desk, entry.key)) {
        atomicWriteJsonSync(getBrainDeskFilePath(entry.filename, brainDir), desk, {
          pretty: true,
          preserveBackup: true,
        });
      }
    }
  }
}

async function persistBrainBriefSqlFirst(
  brief: BrainBriefSnapshot,
  brainDir: string,
  sqlStore: BrainBriefSqlPort | null,
): Promise<void> {
  if (sqlStore) {
    try {
      await sqlStore.write('latest', brief);
    } catch (error) {
      console.warn(
        `[brainCoordinator] SQL brief write unavailable; using local JSON fallback: ${safeSqlErrorMessage(error)}`,
      );
    }
  }
  atomicWriteJsonSync(getBriefFilePath(brainDir), brief, {
    pretty: true,
    preserveBackup: true,
  });
}

export async function hydrateBrainBriefFromSql(
  options: { brainDir?: string; sqlStore?: BrainBriefSqlPort | null } = {},
): Promise<BrainBriefHydrationResult> {
  const brainDir = options.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBriefFilePath(brainDir);
  const sqlPort = resolveDefaultBrainBriefSqlPort(brainDir, options.sqlStore);

  return withFileLock(filePath, async () => {
    let localRaw: Partial<BrainBriefSnapshot> | null = null;
    let localReadErr: unknown = null;
    try {
      localRaw = readJsonSafe<Partial<BrainBriefSnapshot> | null>(filePath, null, {
        validate: (parsed: unknown): parsed is Partial<BrainBriefSnapshot> =>
          Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed)),
        throwOnCorruptWithoutBackup: true,
      });
    } catch (error) {
      localReadErr = error;
    }

    const localSession =
      localRaw && typeof localRaw.lastProcessedSessionDate === 'string'
        ? localRaw.lastProcessedSessionDate
        : null;

    if (!sqlPort) {
      return {
        status: 'FALLBACK_LOCAL',
        sessionDate: localSession,
      };
    }

    let sqlBrief: BrainBriefSnapshot | null = null;
    let sqlCorrupt = false;
    try {
      const candidate = await sqlPort.read('latest');
      if (candidate !== null && candidate !== undefined) {
        if (isValidBrainBriefSqlPayload(candidate)) {
          sqlBrief = candidate;
        } else {
          sqlCorrupt = true;
        }
      }
    } catch (error) {
      return {
        status: 'FALLBACK_LOCAL',
        sessionDate: localSession,
        error: safeSqlErrorMessage(error),
      };
    }

    if (sqlCorrupt) {
      return {
        status: 'FALLBACK_LOCAL',
        sessionDate: localSession,
        error: 'CORRUPT_SQL_BRAIN_BRIEF',
      };
    }

    const sqlHasData = Boolean(
      sqlBrief &&
        (hasBriefSessionData(sqlBrief) ||
          (typeof sqlBrief.lastUpdatedUtc === 'string' && sqlBrief.lastUpdatedUtc.length > 0)),
    );
    const localHasData = hasBriefSessionData(localRaw);

    if (
      sqlBrief &&
      sqlHasData &&
      (!localRaw || localReadErr || !localHasData || compareBriefFreshness(sqlBrief, localRaw) > 0)
    ) {
      restoreBrainBriefToDisk(sqlBrief, brainDir);
      return {
        status: 'SQL_HYDRATED',
        sessionDate: sqlBrief.lastProcessedSessionDate ?? null,
      };
    }

    if (
      localRaw &&
      localHasData &&
      (!sqlBrief || !sqlHasData || compareBriefFreshness(localRaw, sqlBrief) > 0)
    ) {
      try {
        await sqlPort.write('latest', loadCachedBrainBrief(brainDir));
        return {
          status: 'LOCAL_BACKFILLED',
          sessionDate: localSession,
        };
      } catch (error) {
        console.warn(
          `[brainCoordinator] SQL brief backfill failed; retaining local snapshot: ${safeSqlErrorMessage(error)}`,
        );
        return {
          status: 'FALLBACK_LOCAL',
          sessionDate: localSession,
          error: safeSqlErrorMessage(error),
        };
      }
    }

    return {
      status: 'IN_SYNC',
      sessionDate: localSession,
    };
  });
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
      (ref.sourceVerification === undefined || ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED'].includes(String(ref.sourceVerification))) &&
      (ref.impactDirection === undefined || ['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'].includes(String(ref.impactDirection))) &&
      ['FRESH', 'STALE', 'UNAVAILABLE'].includes(String(ref.freshness))) &&
    strings(item.limitations) && strings(item.counterEvidence) && strings(item.invalidationConditions));
  const guardValid = value.evidenceGuard === undefined || (
    isBrainRecord(value.evidenceGuard) &&
    value.evidenceGuard.readOnly === true &&
    value.evidenceGuard.affectsScannerScore === false &&
    value.evidenceGuard.affectsSlFloor === false &&
    value.evidenceGuard.autoPromoteBlocked === true &&
    finite(value.evidenceGuard.confidenceCapPct) &&
    value.evidenceGuard.confidenceCapPct >= 0 &&
    value.evidenceGuard.confidenceCapPct <= 50
  );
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
  return guardValid && forecastsValid && calibrationValid;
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
  if (department === 'sectorWatchDesk') return Array.isArray(value.topSectors) && value.topSectors.every((entry) => isBrainRecord(entry) && typeof entry.sector === 'string' && nullableNumber(entry.primaryChangePct) && typeof entry.heavyweightDivergenceDamped === 'boolean') && Array.isArray(value.laggingSectors) && value.laggingSectors.every((entry) => isBrainRecord(entry) && typeof entry.sector === 'string') && Array.isArray(value.announcementRedFlags) && value.announcementRedFlags.every((entry) => isBrainRecord(entry) && typeof entry.symbol === 'string' && typeof entry.headline === 'string' && typeof entry.source === 'string' && (entry.verified === undefined || typeof entry.verified === 'boolean')) && typeof value.announcementRiskCount === 'number' && Number.isFinite(value.announcementRiskCount);
  if (department === 'strategyDiscoveryDesk') return typeof value.activated === 'boolean' && stringArray(value.activationReasons) && typeof value.marketRegime === 'string' && Array.isArray(value.proposedStrategies) && value.proposedStrategies.every((strategy) => isBrainRecord(strategy) && typeof strategy.id === 'string' && typeof strategy.name === 'string' && ['SHADOW_TESTING', 'INSUFFICIENT_DATA', 'CANDIDATE_READY'].includes(String(strategy.status)) && typeof strategy.sampleSize === 'number' && Number.isFinite(strategy.sampleSize) && nullableNumber(strategy.winRatePct) && Array.isArray(strategy.matchingSymbols) && strategy.matchingSymbols.every((symbol) => typeof symbol === 'string') && typeof strategy.rationale === 'string');
  return false;
}

function isValidBrainBriefSqlPayload(value: unknown): value is BrainBriefSnapshot {
  if (!isBrainRecord(value)) return false;
  if (value.schemaVersion !== 1) return false;
  if (
    value.lastProcessedSessionDate !== null &&
    !(
      typeof value.lastProcessedSessionDate === 'string' &&
      isValidIsoCalendarDateFast(value.lastProcessedSessionDate)
    )
  ) {
    return false;
  }
  if (
    typeof value.lastUpdatedUtc !== 'string' ||
    value.lastUpdatedUtc.trim().length === 0 ||
    !Number.isFinite(Date.parse(value.lastUpdatedUtc))
  ) {
    return false;
  }
  if (typeof value.marketRegime !== 'string' || value.marketRegime.trim().length === 0) {
    return false;
  }
  if (value.previousMarketRegime !== null && typeof value.previousMarketRegime !== 'string') {
    return false;
  }
  if (typeof value.regimeShifted !== 'boolean') return false;
  if (value.synthesisMode !== 'GEMINI_AI' && value.synthesisMode !== 'DETERMINISTIC_FALLBACK') {
    return false;
  }
  if (typeof value.executiveBrief !== 'string') return false;
  if (typeof value.hasGeminiKey !== 'boolean') return false;
  if (typeof value.telegramDigestSent !== 'boolean') return false;
  if (
    value.lastTelegramDigestSessionDate !== null &&
    !(
      typeof value.lastTelegramDigestSessionDate === 'string' &&
      isValidIsoCalendarDateFast(value.lastTelegramDigestSessionDate)
    )
  ) {
    return false;
  }
  const validCycleKey = (key: unknown) => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}\|(MORNING|EOD|MANUAL)$/.test(key);
  if (value.completedCycleKeys !== undefined && (!Array.isArray(value.completedCycleKeys) || !value.completedCycleKeys.every(validCycleKey))) return false;
  if (value.telegramDigestCycleKeys !== undefined && (!Array.isArray(value.telegramDigestCycleKeys) || !value.telegramDigestCycleKeys.every(validCycleKey))) return false;
  if (value.lastProcessedCycleKey !== undefined && value.lastProcessedCycleKey !== null && !validCycleKey(value.lastProcessedCycleKey)) return false;
  if (value.lastTelegramDigestCycleKey !== undefined && value.lastTelegramDigestCycleKey !== null && !validCycleKey(value.lastTelegramDigestCycleKey)) return false;
  if (value.cycleReports !== undefined && (!Array.isArray(value.cycleReports) || !value.cycleReports.every((r) => isBrainRecord(r) && typeof r.sessionDate === 'string' && isValidIsoCalendarDateFast(r.sessionDate) && ['MORNING','EOD','MANUAL'].includes(String(r.cycleType)) && typeof r.lastUpdatedUtc === 'string' && Number.isFinite(Date.parse(r.lastUpdatedUtc)) && typeof r.marketRegime === 'string' && ['GEMINI_AI','DETERMINISTIC_FALLBACK'].includes(String(r.synthesisMode)) && typeof r.executiveBrief === 'string' && typeof r.anomalyCount === 'number' && Number.isFinite(r.anomalyCount) && typeof r.telegramDigestSent === 'boolean'))) return false;
  if (!Array.isArray(value.anomalies) || !value.anomalies.every(isValidCachedBrainAnomaly)) {
    return false;
  }
  if (!isBrainRecord(value.departments)) return false;
  for (const entry of BRAIN_DESK_FILENAMES) {
    if (!(entry.key in value.departments)) return false;
    const desk = value.departments[entry.key];
    if (desk !== null && !isValidCachedDeskSnapshot(desk, entry.key)) return false;
  }
  if (
    value.shortlistDebate !== undefined &&
    value.shortlistDebate !== null &&
    !isValidCachedShortlistDebate(value.shortlistDebate)
  ) {
    return false;
  }
  if (
    value.forecastContext !== undefined &&
    value.forecastContext !== null &&
    !isValidCachedAgentBrainForecastContext(value.forecastContext)
  ) {
    return false;
  }
  if (
    value.slPostMortem !== undefined &&
    value.slPostMortem !== null &&
    !isValidSlPostMortemReport(value.slPostMortem)
  ) {
    return false;
  }
  if (
    value.sectorRotationSidecar !== undefined &&
    value.sectorRotationSidecar !== null &&
    !isValidSectorRotationSidecarReport(value.sectorRotationSidecar)
  ) {
    return false;
  }
  return true;
}

export function loadCachedBrainBrief(brainDir: string = DEFAULT_BRAIN_DIR): BrainBriefSnapshot {
  const filePath = getBriefFilePath(brainDir);
  const parsed = readJsonSafe<Partial<BrainBriefSnapshot> | null>(filePath, null, {
    validate: (value: unknown): value is Partial<BrainBriefSnapshot> => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    throwOnCorruptWithoutBackup: true,
    onBackupRecovered: (primaryPath) => console.warn(`[brainCoordinator] Recovered ${path.basename(primaryPath)} from backup`),
  });
  if (!parsed) {
    return {
      schemaVersion: 1,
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
      completedCycleKeys: [],
      telegramDigestCycleKeys: [],
      cycleReports: [],
      lastProcessedCycleKey: null,
      lastTelegramDigestCycleKey: null,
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
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      telegramDigestSent: typeof parsed.telegramDigestSent === 'boolean' ? parsed.telegramDigestSent : false,
      lastTelegramDigestSessionDate:
        typeof parsed.lastTelegramDigestSessionDate === 'string' && isValidIsoCalendarDateFast(parsed.lastTelegramDigestSessionDate)
          ? parsed.lastTelegramDigestSessionDate
          : null,
      completedCycleKeys: Array.isArray(parsed.completedCycleKeys)
        ? parsed.completedCycleKeys.filter((key): key is string => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}\|(MORNING|EOD|MANUAL)$/.test(key)).slice(-60)
        : [],
      telegramDigestCycleKeys: Array.isArray(parsed.telegramDigestCycleKeys)
        ? parsed.telegramDigestCycleKeys.filter((key): key is string => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}\|(MORNING|EOD|MANUAL)$/.test(key)).slice(-60)
        : [],
      cycleReports: Array.isArray(parsed.cycleReports) ? parsed.cycleReports.filter((r): r is BrainCycleReportSnapshot => isBrainRecord(r) && typeof r.sessionDate === 'string' && isValidIsoCalendarDateFast(r.sessionDate) && ['MORNING','EOD','MANUAL'].includes(String(r.cycleType)) && typeof r.lastUpdatedUtc === 'string' && Number.isFinite(Date.parse(r.lastUpdatedUtc)) && typeof r.marketRegime === 'string' && ['GEMINI_AI','DETERMINISTIC_FALLBACK'].includes(String(r.synthesisMode)) && typeof r.executiveBrief === 'string' && typeof r.anomalyCount === 'number' && Number.isFinite(r.anomalyCount) && typeof r.telegramDigestSent === 'boolean').slice(-60) : [],
      lastProcessedCycleKey: typeof parsed.lastProcessedCycleKey === 'string' && /^\d{4}-\d{2}-\d{2}\|(MORNING|EOD|MANUAL)$/.test(parsed.lastProcessedCycleKey) ? parsed.lastProcessedCycleKey : null,
      lastTelegramDigestCycleKey: typeof parsed.lastTelegramDigestCycleKey === 'string' && /^\d{4}-\d{2}-\d{2}\|(MORNING|EOD|MANUAL)$/.test(parsed.lastTelegramDigestCycleKey) ? parsed.lastTelegramDigestCycleKey : null,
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
      departments: {
        radarLogbookDesk: isValidCachedDeskSnapshot(cachedDepartments.radarLogbookDesk, 'radarLogbookDesk')
          ? cachedDepartments.radarLogbookDesk as RadarLogbookDeskSnapshot
          : (() => { const desk = loadRadarLogbookDesk(brainDir); return isValidCachedDeskSnapshot(desk, 'radarLogbookDesk') ? desk : null; })(),
        institutionalDesk: isValidCachedDeskSnapshot(cachedDepartments.institutionalDesk, 'institutionalDesk')
          ? cachedDepartments.institutionalDesk as InstitutionalDeskSnapshot
          : (() => { const desk = loadInstitutionalDesk(brainDir); return isValidCachedDeskSnapshot(desk, 'institutionalDesk') ? desk : null; })(),
        volatilityBreakoutDesk: isValidCachedDeskSnapshot(cachedDepartments.volatilityBreakoutDesk, 'volatilityBreakoutDesk')
          ? cachedDepartments.volatilityBreakoutDesk as VolatilityBreakoutDeskSnapshot
          : (() => { const desk = loadVolatilityBreakoutDesk(brainDir); return isValidCachedDeskSnapshot(desk, 'volatilityBreakoutDesk') ? desk : null; })(),
        sectorWatchDesk: isValidCachedDeskSnapshot(cachedDepartments.sectorWatchDesk, 'sectorWatchDesk')
          ? cachedDepartments.sectorWatchDesk as SectorWatchDeskSnapshot
          : (() => { const desk = loadSectorWatchDesk(brainDir); return isValidCachedDeskSnapshot(desk, 'sectorWatchDesk') ? desk : null; })(),
        strategyDiscoveryDesk: isValidCachedDeskSnapshot(cachedDepartments.strategyDiscoveryDesk, 'strategyDiscoveryDesk')
          ? cachedDepartments.strategyDiscoveryDesk as StrategyDiscoveryDeskSnapshot
          : (() => { const desk = loadStrategyDiscoveryDesk(brainDir); return isValidCachedDeskSnapshot(desk, 'strategyDiscoveryDesk') ? desk : null; })(),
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

  if (params.sector.announcementRiskCount > 0) {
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
    `• सेक्टर वॉच (${params.sector.feedSource}): लीडर ${topSector}, डैम्प्ड ${params.sector.heavyweightDampedCount}, फ़ाइलिंग जोखिम ${params.sector.announcementRiskCount}`,
    `• स्ट्रैटेजी डिस्कवरी (${params.strategyDiscovery.activated ? 'सक्रिय' : 'निष्क्रिय'}): ${readyCount} तैयार, ${shadowCount} शैडो टेस्टिंग`,
    ...(params.trendTemplateSummary ? [`• ट्रेंड टेम्पलेट: ${params.trendTemplateSummary.hinglishOverview}`] : []),
    ...(params.forecastContext
      ? [
          `• AIMI Forecast (${params.forecastContext.status}): ${params.forecastContext.forecasts.length} symbol-horizon estimates; target P(CLOSE_ABOVE_BASELINE) after N validated EQ sessions (not trade profitability or a trade signal).`,
          ...params.forecastContext.forecasts.slice(0, 5).map((f) => {
            const counterTxt = f.counterEvidence.length > 0 ? `; counterEvidence=[${f.counterEvidence.slice(0, 3).join(' | ')}]` : '';
            const invTxt = f.invalidationConditions.length > 0 ? `; invalidation=[${f.invalidationConditions.slice(0, 3).join(' | ')}]` : '';
            return `  - ${f.symbol} T+${f.horizon}: ${f.probabilityPct}% [${f.confidenceInterval95Pct ? `${f.confidenceInterval95Pct.lowerPct}-${f.confidenceInterval95Pct.upperPct}%` : 'CI UNAVAILABLE'}], ${f.sampleQuality}, n=${f.sampleCount}/${f.distinctSymbolCount} symbols, ${f.lifecycle}${f.resolvedOutcome === null ? '' : `, outcome=${f.resolvedOutcome}`}${counterTxt}${invTxt}`;
          }),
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

function getCurrentIstDateIso(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export function isBrainMacroCacheFresh(
  fetchedAt: unknown,
  now = Date.now(),
  ttlMs = MACRO_CACHE_TTL_MS,
): boolean {
  return typeof fetchedAt === 'number' &&
    Number.isFinite(fetchedAt) &&
    fetchedAt > 0 &&
    Number.isFinite(now) &&
    now >= fetchedAt &&
    now - fetchedAt < ttlMs;
}

export function normalizeBrainForecastSymbols(symbols: ReadonlyArray<string>): string[] {
  return Array.from(new Set(
    symbols.map((symbol) => symbol.trim().toUpperCase()).filter((symbol) => /^[A-Z0-9&.-]{1,30}$/.test(symbol)),
  ));
}

function collectGeminiNumericEvidence(
  value: unknown,
  key: string,
  allValues: Set<string>,
  percentageValues: Set<string>,
): void {
  // Only typed numeric fields with quantitative semantics may ground prose.
  // Never mine arbitrary text, dates, URLs, symbols, or identifiers for numbers.
  const quantitativeKey =
    /(?:count|pct|percent|rate|score|factor|probability|outcome|sampleSize|effectiveSampleSize|horizonSessions|sessions|days|return|price|volume|turnover|rvol|ratio|lowerPct|upperPct|brierScore|expectedCalibrationErrorPct|fiiNetCr|diiNetCr)/i.test(key);
  if (typeof value === 'number' && Number.isFinite(value) && quantitativeKey) {
    const normalized = String(value);
    allValues.add(normalized);
    if (/(?:pct|percent|rate|probability)/i.test(key)) percentageValues.add(normalized);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectGeminiNumericEvidence(item, key, allValues, percentageValues);
    return;
  }
  if (isBrainRecord(value)) {
    for (const [childKey, childValue] of Object.entries(value)) {
      collectGeminiNumericEvidence(childValue, childKey, allValues, percentageValues);
    }
  }
}

/**
 * Gemini is an untrusted prose renderer. Reject unsupported numeric claims and
 * malformed/oversized output; the deterministic brief remains the safe fallback.
 * This is a numeric grounding guard, not a proof of qualitative claim truth.
 */
export function validateGeminiBriefNumericClaims(raw: string, evidence: unknown): string | null {
  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (!normalized || normalized.length > 1_000) return null;
  const sentenceCount = normalized.split(/[.!?]+/).filter((sentence) => sentence.trim()).length;
  if (sentenceCount < 1 || sentenceCount > 5) return null;

  const allValues = new Set<string>();
  const percentageValues = new Set<string>();
  collectGeminiNumericEvidence(evidence, '', allValues, percentageValues);
  const numericTokens = normalized.match(/-?\b\d[\d,]*(?:\.\d+)?(?:%|\s+percent\b)?/gi) ?? [];
  for (const token of numericTokens) {
    const isPercentage = /%|percent/i.test(token);
    const value = token.replace(/%|percent/gi, '').replace(/,/g, '').trim();
    if (!value) continue;
    if (isPercentage ? !percentageValues.has(value) : !allValues.has(value)) return null;
  }
  return normalized;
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
  const macroCache = loadMacroDashboardDiskCache();
  const macroCacheFresh = isBrainMacroCacheFresh(macroCache?.fetchedAt);
  const overview = nsePipeline.getOverview();
  const ipoOverview = nsePipeline.getIpoOverview();
  const screenerRows = nsePipeline.getAllScreenerRows();
  const riskWatchAsOfDate = options?.refreshRiskWatch ? getCurrentIstDateIso() : sessionDate;

  let liveSectorSnapshot = getFreshCachedLiveSectorRotationSnapshot();
  const cachedAnnouncementsSnapshot = loadCachedMarketAnnouncementsSnapshot(process.cwd(), {
    asOfDate: riskWatchAsOfDate || undefined,
  });
  let announcementsSnapshot = isMarketAnnouncementsSnapshotFresh(cachedAnnouncementsSnapshot)
    ? cachedAnnouncementsSnapshot
    : null;
  if (options?.refreshRiskWatch) {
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
      console.warn(`[brainCoordinator] Live sector refresh failed; retaining cached snapshot: ${String(sectorResult.reason)}`);
    }
    if (announcementsResult.status === 'fulfilled') {
      announcementsSnapshot = announcementsResult.value;
    } else {
      console.warn(`[brainCoordinator] Announcement refresh failed; retaining cached snapshot: ${String(announcementsResult.reason)}`);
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
    fiiDiiDaily: macroCacheFresh ? macroCache?.data?.regime?.fiiDiiDaily ?? null : null,
    fiiDiiFetchedAtUtc: macroCacheFresh && macroCache ? new Date(macroCache.fetchedAt).toISOString() : null,
    liveSectorSnapshot,
    eodSectorSentiment: overview.sectorSentiment ?? [],
    announcementsSnapshot,
    ...(options?.refreshRiskWatch ? { riskWatchAsOfDate } : {}),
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

async function loadCurrentBrainForecastSymbols(expectedSessionDate: string): Promise<string[] | null> {
  try {
    const snapshotsStore = syncT1T2DailySnapshots();
    const swingRadar = await nsePipeline.getSwingRadarSummary({
      maxItems: 60,
      enrichNews: false,
    });
    const ctx = nsePipeline.getRadarLogbookContext();
    const sessionDate = (ctx.latestDate || swingRadar.refDateIso || '').trim();
    if (!sessionDate || sessionDate !== expectedSessionDate) return null;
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
    return Array.from(new Set(
      (logbook.rows ?? []).map((row) => (row.symbol || '').trim().toUpperCase()).filter(Boolean),
    ));
  } catch {
    return null;
  }
}

async function runSilentBrainCoordinatorUnlocked(
  options?: { force?: boolean; sendTelegram?: boolean; refreshRiskWatch?: boolean; cycleType?: BrainCycleType },
  deps?: BrainCoordinatorDeps
): Promise<BrainBriefSnapshot> {
  const brainDir = deps?.brainDir ?? DEFAULT_BRAIN_DIR;
  const sqlPort = resolveDefaultBrainBriefSqlPort(brainDir, deps?.sqlStore);
  const force = Boolean(options?.force);
  const refreshRiskWatch = Boolean(options?.refreshRiskWatch);
  const cycleType: BrainCycleType = options?.cycleType ?? 'EOD';
  const previousBrief = loadCachedBrainBrief(brainDir);

  // Fast pre-load idempotency check: avoid heavy defaultLoadBrainInputs() (~7-8s)
  // when cached raw brain_brief.json and all 5 desk sidecars already match the latest
  // session date and strategy rulesVersion.
  if (!force && !refreshRiskWatch && (deps?.getSessionDate || !deps?.loadInputs)) {
    const getDate = deps?.getSessionDate ?? (() => nsePipeline.getScreenerSessionMeta()?.latestDate ?? null);
    const lightweightSessionDate = (getDate() || '').trim();
    if (lightweightSessionDate) {
      const preRawBrief = readRawBrainBrief(brainDir);
      const sidecarDesks = {
        radarLogbookDesk: loadRadarLogbookDesk(brainDir),
        institutionalDesk: loadInstitutionalDesk(brainDir),
        volatilityBreakoutDesk: loadVolatilityBreakoutDesk(brainDir),
        sectorWatchDesk: loadSectorWatchDesk(brainDir),
        strategyDiscoveryDesk: loadStrategyDiscoveryDesk(brainDir),
      };
      const lightweightCycleKey = `${lightweightSessionDate}|${cycleType}`;
      const cycleAlreadyCompleted = (previousBrief.completedCycleKeys ?? []).includes(lightweightCycleKey);
      const cycleDigestAlreadySent = (previousBrief.telegramDigestCycleKeys ?? []).includes(lightweightCycleKey);
      if (cycleAlreadyCompleted && (options?.sendTelegram === false || cycleDigestAlreadySent) &&
          doesRawBriefMatchDesks(preRawBrief, lightweightSessionDate, sidecarDesks)) {
        const liveSymbols = deps?.getForecastSymbols
          ? await deps.getForecastSymbols()
          : deps?.loadInputs
            ? previousBrief.forecastContext?.requestedSymbols ?? null
            : await loadCurrentBrainForecastSymbols(lightweightSessionDate);
        const currentSymbols = liveSymbols
          ? normalizeBrainForecastSymbols(liveSymbols).sort()
          : [];
        const cachedSymbols = [...(previousBrief.forecastContext?.requestedSymbols ?? [])].sort();
        const sameScannerSymbols = currentSymbols.length > 0 &&
          JSON.stringify(currentSymbols) === JSON.stringify(cachedSymbols);
        if (sameScannerSymbols && cachedSymbols.length > 0) {
          const refreshedForecastContext = (deps?.forecastContextBuilder ?? buildAgentBrainForecastContext)(
            currentSymbols,
            { asOfCutoffUtc: new Date().toISOString() },
          );
          const sameForecastContent =
            previousBrief.forecastContext?.status === refreshedForecastContext.status &&
            JSON.stringify(previousBrief.forecastContext?.requestedSymbols ?? []) === JSON.stringify(refreshedForecastContext.requestedSymbols) &&
            JSON.stringify(previousBrief.forecastContext?.forecasts ?? []) === JSON.stringify(refreshedForecastContext.forecasts) &&
            JSON.stringify(previousBrief.forecastContext?.calibration ?? []) === JSON.stringify(refreshedForecastContext.calibration) &&
            JSON.stringify(previousBrief.forecastContext?.limitations ?? []) === JSON.stringify(refreshedForecastContext.limitations) &&
            previousBrief.forecastContext?.truncated === refreshedForecastContext.truncated;
          if (sameForecastContent) {
            const refreshedBrief = {
              ...previousBrief,
              forecastContext: refreshedForecastContext,
              hasGeminiKey: Boolean((deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY)?.trim()),
            };
            await persistBrainBriefSqlFirst(refreshedBrief, brainDir, sqlPort);
            return refreshedBrief;
          }
        }
      }
    }
  }

  const loadInputs = deps?.loadInputs ?? (() => defaultLoadBrainInputs({ refreshRiskWatch }));
  const inputs = await loadInputs();
  const sessionDate = (inputs.sessionDate || '').trim();
  const cycleKey = sessionDate && !refreshRiskWatch ? `${sessionDate}|${cycleType}` : '';
  const completedCycleKeys = [...(previousBrief.completedCycleKeys ?? [])];
  const telegramDigestCycleKeys = [...(previousBrief.telegramDigestCycleKeys ?? [])];
  const forecastSymbols = normalizeBrainForecastSymbols(
    (inputs.logbook?.rows ?? []).map((row) => row?.symbol || ''),
  );
  const forecastContext = (deps?.forecastContextBuilder ?? buildAgentBrainForecastContext)(
    forecastSymbols,
    { asOfCutoffUtc: new Date().toISOString() },
  );

  const radarRes = runRadarLogbookDesk({
    sessionDate,
    logbook: inputs.logbook,
    force,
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
    force: force || refreshRiskWatch,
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
    (previousBrief.completedCycleKeys ?? []).includes(`${sessionDate}|${cycleType}`) &&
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

  const { anomalies, regimeShifted } = detectAnomalies({
    marketRegime: inputs.marketRegime,
    previousRegime: previousBrief.marketRegime,
    radar: radarRes.snapshot,
    institutional: instRes.snapshot,
    volatility: volRes.snapshot,
    sector: secRes.snapshot,
    strategyDiscovery: stratRes.snapshot,
  });

  const pitAnnItems = sessionDate
    ? (inputs.announcementsSnapshot?.items ?? []).filter((a) =>
        isPublishedOnOrBeforeAsOfDate(a.publishedAtUtc || a.publishedIstLabel, sessionDate)
      )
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
      list.push(a);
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
  const debateCandidateInputs: ShortlistDebateCandidateInput[] = (inputs.logbook?.rows ?? [])
    .slice(0, 3)
    .map((row) => {
      const sym = (row?.symbol || '').trim().toUpperCase();
      const obs = obsBySym.get(sym) ?? null;
      const symFilings = pitAnnItems
        .filter((a) => (a.symbol || '').trim().toUpperCase() === sym)
        .slice(0, 5);
      const hasRssOnly = symFilings.length > 0 && symFilings.every((a) => a.source === 'RSS_NEWS');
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
        filingDataStatus: symFilings.length === 0 ? 'NONE' : hasRssOnly ? 'UNVERIFIED_SPIKE' : 'VERIFIED_FILING',
        verifiedFilings: symFilings.map((a) => ({
          headline: a.headline,
          publishedAtUtc: a.publishedAtUtc,
          publishedIstLabel: a.publishedIstLabel,
          source: a.source,
          exchange: a.exchange,
          sentiment: a.sentiment,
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
    const slDate = row.slHitDate || null;
    const bars = inputs.historyBySymbol?.get(sym);
    const pitBars =
      slDate && Array.isArray(bars)
        ? bars
            .filter((b) => b && b.date <= slDate)
            .sort((a, b) => a.date.localeCompare(b.date))
        : [];
    const slIdx = slDate ? pitBars.findIndex((b) => b.date === slDate) : -1;
    const slBar = slIdx >= 0 ? pitBars[slIdx] : null;
    const prevBar = slIdx > 0 ? pitBars[slIdx - 1] : null;
    const uInfo = resolveUniverseMembership(sym, slDate || sessionDate || null, membershipSnap);
    return {
      symbol: sym,
      slDate,
      asOfDate: sessionDate || null,
      stopLossPrice: typeof row.stopLoss === 'number' ? row.stopLoss : null,
      entryPrice: typeof row.entryTriggerPrice === 'number' ? row.entryTriggerPrice : null,
      exitPrice: null,
      prevClose: prevBar && typeof prevBar.close === 'number' ? prevBar.close : null,
      highPrice: slBar && typeof slBar.high === 'number' ? slBar.high : null,
      lowPrice: slBar && typeof slBar.low === 'number' ? slBar.low : null,
      closePrice: slBar && typeof slBar.close === 'number' ? slBar.close : null,
      rvol: typeof row.rvol === 'number' ? row.rvol : null,
      delivPer: typeof row.delivPer === 'number' ? row.delivPer : null,
      providerSector: row.sector || null,
      isFno: uInfo.isFno,
      daysSinceEntry:
        typeof row.sessionsSinceTriggered === 'number' ? row.sessionsSinceTriggered : null,
      brokerCallShadow: brokerBySym.get(sym) ?? null,
      trendTemplate: ttBySym?.get(sym) ?? null,
    };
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
    announcements: inputs.announcementsSnapshot?.items ?? [],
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

  // A lightweight risk refresh updates desk data, not the published daily report.
  // Preserve an existing same-session Gemini brief rather than downgrading it to fallback prose.
  if (
    refreshRiskWatch &&
    previousBrief.lastProcessedSessionDate === sessionDate &&
    previousBrief.synthesisMode === 'GEMINI_AI' &&
    typeof previousBrief.executiveBrief === 'string' &&
    previousBrief.executiveBrief.trim().length > 0
  ) {
    executiveBrief = previousBrief.executiveBrief;
    synthesisMode = 'GEMINI_AI';
  }

  const apiKey = (deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY)?.trim();
  const hasGeminiKey = Boolean(apiKey);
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
        marketRegime: inputs.marketRegime,
        regimeShifted,
        aimiforecast: {
          status: forecastContext.status,
          asOfCutoffUtc: forecastContext.asOfCutoffUtc,
          evidenceGuard: {
            readOnly: true,
            affectsScannerScore: false,
            affectsSlFloor: false,
            autoPromoteBlocked: true,
            confidenceCapPct: Math.min(
              AGENT_BRAIN_EVIDENCE_GUARD.confidenceCapPct,
              forecastContext.evidenceGuard?.confidenceCapPct ?? AGENT_BRAIN_EVIDENCE_GUARD.confidenceCapPct,
            ),
          },
          totalForecastCount: forecastContext.forecasts.length,
          forecasts: forecastContext.forecasts.slice(0, 10).map((f) => ({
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
            evidenceRefs: f.evidenceRefs.slice(0, 2).map((ref) => {
              const provenance = resolveBrainEvidenceProvenance(ref);
              return {
                refId: provenance.refId,
                source: provenance.source,
                sourceUrl: provenance.sourceUrl ? provenance.sourceUrl.slice(0, 160) : null,
                sourceVerification: provenance.sourceVerification,
                impactDirection: provenance.impactDirection,
                freshness: provenance.freshness,
                sourceEventTimeUtc: provenance.sourceEventTimeUtc,
              };
            }),
            counterEvidence: f.counterEvidence.slice(0, 5).map((item) => item.slice(0, 160)),
            invalidationConditions: f.invalidationConditions.slice(0, 5).map((item) => item.slice(0, 140)),
            limitations: f.limitations.slice(0, 1).map((item) => item.slice(0, 100)),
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
          limitations: forecastContext.limitations.slice(0, 2).map((item) => item.slice(0, 120)),
          instruction: 'Copy numeric probabilities, lifecycle and point-in-time calibration diagnostics exactly; preserve UNKNOWN/UNVERIFIED and invalidation triggers.',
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
          fiiNetCr: instRes.snapshot.fiiNetCr ?? 'UNAVAILABLE',
          diiNetCr: instRes.snapshot.diiNetCr ?? 'UNAVAILABLE',
          fiiDiiFetchedAtUtc: instRes.snapshot.fiiDiiFetchedAtUtc ?? 'UNAVAILABLE',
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
          announcementCoverageStatus: secRes.snapshot.announcementCoverageStatus,
          announcementRiskCount: secRes.snapshot.announcementRiskCount,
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
              shortlistDebate: {
                readOnly: true,
                affectsScannerScore: false,
                affectsSlFloor: false,
                autoPromoteBlocked: true,
                confidenceCapPct: Math.min(
                  50,
                  ...shortlistDebate.items.slice(0, 2).map((d) => d.shadowGuard.capPct),
                ),
                items: shortlistDebate.items.slice(0, 2).map((d) => {
                  const verifiedFilingsPresent =
                    d.evidenceStatus === 'COMPLETE' && d.verdict === 'PROCEED_CAUTIOUS';
                  return {
                    symbol: d.symbol,
                    verdict: d.verdict,
                    evidence: d.evidenceStatus,
                    confidenceCapPct: Math.min(50, d.shadowGuard.capPct),
                    sourceVerification: verifiedFilingsPresent ? 'OFFICIAL_PRIMARY' : 'UNVERIFIED',
                    impactDirection: 'UNKNOWN',
                    invalidatingTrigger: d.invalidatingTrigger.slice(0, 140),
                    invalidatingPriceFloor: d.invalidatingPriceFloor,
                  };
                }),
              },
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
              input: `Write a crisp 3-4 sentence EOD Multi-Department AI Brain brief strictly grounded in this compact JSON summary. Preserve UNAVAILABLE for missing values; never fabricate numbers.\n${JSON.stringify(compactSummary)}`,
              system_instruction:
                'You are an institutional EOD research coordinator. Zero fabrication. Concise plain English/Hinglish. Preserve provenance tags, sourceUrl, sourceVerification (keep UNVERIFIED when unverified), impactDirection (keep UNKNOWN when polarity is unverified), counter-evidence, and invalidation triggers. AIMI forecast probabilities are immutable deterministic inputs: copy exactly or omit; never calculate, interpolate, or modify them. Event links do not prove causality. Read-only research never changes scanner scores or SL floors.',
              generation_config: { thinking_level: 'minimal' },
              store: false,
            },
            { timeout_ms: timeoutMs, fetchOptions: { signal } }
          ),
        timeoutMs,
        'Gemini Brain synthesis'
      );

      const generated = interaction.output_text ?? '';
      const grounded = validateGeminiBriefNumericClaims(generated, compactSummary);
      if (grounded) {
        executiveBrief = grounded;
        synthesisMode = 'GEMINI_AI';
      } else if (generated.trim()) {
        console.warn('[brainCoordinator] Gemini output rejected by numeric grounding/format validation; retaining deterministic brief.');
      }
    } catch (err) {
      console.warn(`[brainCoordinator] Gemini synthesis fallback: ${(err as Error)?.message ?? err}`);
      // Keep deterministic fallback brief safely
    }
  }

  let lastTelegramDigestSessionDate = previousBrief.lastTelegramDigestSessionDate;
  let lastTelegramDigestCycleKey = previousBrief.lastTelegramDigestCycleKey ?? null;
  const hasCycleDigestForSession = telegramDigestCycleKeys.some((key) => key.startsWith(`${sessionDate}|`));
  const legacyEodDigestAlreadySent = cycleType === 'EOD' && !hasCycleDigestForSession &&
    lastTelegramDigestSessionDate === sessionDate && previousBrief.telegramDigestSent;
  let telegramDigestSent = refreshRiskWatch
    ? Boolean(sessionDate && lastTelegramDigestSessionDate === sessionDate && previousBrief.telegramDigestSent)
    : Boolean(cycleKey && (telegramDigestCycleKeys.includes(cycleKey) || legacyEodDigestAlreadySent));
  const shouldSendTelegram = !refreshRiskWatch && options?.sendTelegram !== false && Boolean(sessionDate) &&
    !telegramDigestCycleKeys.includes(cycleKey) && !legacyEodDigestAlreadySent;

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
      cycleType,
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
    if (sent) {
      telegramDigestSent = true;
      lastTelegramDigestSessionDate = sessionDate;
      if (!telegramDigestCycleKeys.includes(cycleKey)) telegramDigestCycleKeys.push(cycleKey);
      lastTelegramDigestCycleKey = cycleKey;
    }
  }

  if (cycleKey && !completedCycleKeys.includes(cycleKey)) completedCycleKeys.push(cycleKey);
  const nextBrief: BrainBriefSnapshot = {
    schemaVersion: 1,
    lastProcessedSessionDate: sessionDate || previousBrief.lastProcessedSessionDate || null,
    lastUpdatedUtc: new Date().toISOString(),
    marketRegime: inputs.marketRegime,
    previousMarketRegime: previousBrief.marketRegime !== 'UNAVAILABLE' ? previousBrief.marketRegime : null,
    regimeShifted,
    synthesisMode,
    executiveBrief,
    hasGeminiKey,
    telegramDigestSent,
    lastTelegramDigestSessionDate,
    completedCycleKeys: completedCycleKeys.slice(-60),
    telegramDigestCycleKeys: telegramDigestCycleKeys.slice(-60),
    cycleReports: [...(previousBrief.cycleReports ?? []).filter((report) => `${report.sessionDate}|${report.cycleType}` !== cycleKey), ...(cycleKey ? [{ sessionDate, cycleType, lastUpdatedUtc: new Date().toISOString(), marketRegime: inputs.marketRegime, synthesisMode, executiveBrief, anomalyCount: anomalies.length, telegramDigestSent }] : [])].slice(-60),
    lastProcessedCycleKey: cycleKey || previousBrief.lastProcessedCycleKey || null,
    lastTelegramDigestCycleKey,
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
    departments: {
      radarLogbookDesk: radarRes.snapshot,
      institutionalDesk: instRes.snapshot,
      volatilityBreakoutDesk: volRes.snapshot,
      sectorWatchDesk: secRes.snapshot,
      strategyDiscoveryDesk: stratRes.snapshot,
    },
  };

  await persistBrainBriefSqlFirst(nextBrief, brainDir, sqlPort);

  return nextBrief;
}


/** Serialize all coordinator executions for the same Brain Brief store to prevent duplicate sends and snapshot races. */
export function runSilentBrainCoordinator(
  options?: { force?: boolean; sendTelegram?: boolean; refreshRiskWatch?: boolean; cycleType?: BrainCycleType },
  deps?: BrainCoordinatorDeps
): Promise<BrainBriefSnapshot> {
  const brainDir = deps?.brainDir ?? DEFAULT_BRAIN_DIR;
  return withFileLock(getBriefFilePath(brainDir), () => runSilentBrainCoordinatorUnlocked(options, deps));
}
