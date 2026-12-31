import { sectorChange } from '../src/utils/sectorSnapshot.ts';
import { GoogleGenAI } from '@google/genai';
import { buildAgentBrainForecastContext, type AgentBrainForecastContext } from './agentBrainForecastContext.ts';
import { nsePipeline } from './nsePipeline.ts';
import {
  updateMemoryFromLogbook,
  type AgentEpisodicMemory,
} from './agentMemoryStore.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { getCachedStockNewsSync } from './stockNewsFetcher.ts';
import { buildRadarLogbook } from './radarLogbook.ts';
import { syncT1T2DailySnapshots } from './t1T2ReportStore.ts';
import {
  getCachedLiveSectorRotationSnapshot,
  getLiveSectorRotationDashboard,
} from './services/liveSectorFeedService.ts';
import { loadCachedMarketAnnouncementsSnapshot } from './services/marketAnnouncementFeed.ts';
import { computeEventAgeHours } from './shortlistCatalystNormalizer.ts';
import {
  loadOrBuildStockBehaviorLedger,
  resolveAvwapProxyReadOnly,
  type AvwapProxyMetrics,
  type AvwapResolutionSource,
  type ResolvedAvwapProxyResult,
  type StockBehaviorRecord,
  type SupportBehaviorMetrics,
} from './stockBehaviorLedger.ts';
import {
  loadOrBuildSpikeCasebook,
  lookupSpikeAnalogs,
  type SpikeAnalogLookupResult,
  type SpikeCasebookStore,
} from './spikeCasebook.ts';
import { institutionalFootprintStore } from './institutionalFootprintStore.ts';
import type {
  AiGroundingSource,
  DailyBhavRow,
  LiveSectorRotationResponse,
  OverviewData,
  MarketAnnouncementItem,
  MarketAnnouncementsResponse,
  SectorSentimentItem,
} from '../src/types/trading.ts';
import {
  deriveBrainCatalystTag,
  evaluateBrainDiagnostics,
  formatBrainDiagLine,
  formatBrainDiagnosticBriefSnippet,
  normalizeBrainSectorQuadrant,
  normalizeBrainSectorQuadrantWeekly,
  type BrainDiagnosticSignal,
  type BrainShadowCatalystTag,
  type BrainShadowSectorQuadrant,
  type BrainShadowSectorQuadrantWeekly,
  type MarketStructureState,
  type ObservationVerdict,
  type OperatorTrapFlag,
  type RetailEmotionProxy,
} from './brainDiagnostics.ts';
import {
  resolveUniverseMembership,
  type UniverseDisplayLabel,
  type UniversePitStatus,
} from './universeMembership.ts';
import { summarizeShadowVerdictsForAdvisor } from './strategyAblation.ts';

export {
  resolveAvwapProxyReadOnly,
  type AvwapResolutionSource,
  type ResolvedAvwapProxyResult,
};

export type {
  BrainDiagnosticSignal,
  MarketStructureState,
  ObservationVerdict,
  OperatorTrapFlag,
  RetailEmotionProxy,
};

export const ADVISOR_MODEL = 'gemini-3.5-flash-lite';
export const ADVISOR_TIMEOUT_MS = 18_000;
export const ADVISOR_WEB_TIMEOUT_MS = 22_000;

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

export type AdvisorCitationBadge = 'SCANNER_DATA' | 'LOGBOOK_MEMORY' | 'LIVE_WEB';

export interface AdvisorToolRadarPick {
  symbol: string;
  companyName: string;
  sector: string;
  closePrice: number | 'UNAVAILABLE';
  changePct: number | 'UNAVAILABLE';
  ema21: number | 'UNAVAILABLE';
  ema44: number | 'UNAVAILABLE';
  delivPer: number | 'UNAVAILABLE';
  rvol: number | 'UNAVAILABLE';
  roePct: number | 'UNAVAILABLE';
  rocePct: number | 'UNAVAILABLE';
  debtToEquity: number | 'UNAVAILABLE';
  interestCoverage: number | 'UNAVAILABLE';
  buyZoneLow: number | 'UNAVAILABLE';
  buyZoneHigh: number | 'UNAVAILABLE';
  stopLoss: number | 'UNAVAILABLE';
  target1: number | 'UNAVAILABLE';
  target2: number | 'UNAVAILABLE';
  setupType: string;
  actionStance: string;
  fundamentalStatus: string;
  confidenceScore: number | 'UNAVAILABLE';
  filingFlag?: 'FILINGS_UNAVAILABLE' | 'UNVERIFIED_SPIKE' | null;
  verdict?: 'ACT' | 'WAIT_PULLBACK' | 'FADE_RISK' | 'FILINGS_UNAVAILABLE';
  unverifiedSpike?: boolean;
  cappedConfidenceScore?: number | 'UNAVAILABLE';
  supportBehavior?: SupportBehaviorMetrics | null;
  supportBuyGate?: AdvisorSupportBuyAssessment;
  avwapProxy?: AvwapProxyMetrics | null;
  spikeAnalogs?: AdvisorSpikeAnalogSummary;
  brainDiagnostic?: BrainDiagnosticSignal;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  displayLabel?: UniverseDisplayLabel;
  isFno?: boolean | null;
  universePitStatus?: UniversePitStatus;
  ema44Retest?: boolean;
  sectorQuadrant?: BrainShadowSectorQuadrant;
  sectorQuadrantWeekly?: BrainShadowSectorQuadrantWeekly;
  catalystTag?: BrainShadowCatalystTag;
  fomoExtendedAbove6Pct?: boolean;
  history?: ReadonlyArray<DailyBhavRow> | null;
}

export interface AdvisorSpikeAnalogSummary {
  analogCount: number;
  totalSpikeEvents: number;
  sampleFlag: 'LOW_SAMPLE' | 'OK' | 'UNAVAILABLE';
  medianForward5dPct: number | 'UNAVAILABLE';
  medianMaePct: number | 'UNAVAILABLE';
  confidenceCap: number | null;
  note: string;
}

export interface AdvisorSupportBuyAssessment {
  whipsawProne: boolean;
  recommendedEntryRule:
    | 'STANDARD_RECLAIM'
    | 'TWO_BAR_HOLD_WIDER_STOP'
    | 'AVOID_UNTIL_CONFIRMED';
  suggestedStopReview: string | null;
  sampleSize: number | null;
  sampleFlag: 'LOW_SAMPLE' | 'OK' | 'UNAVAILABLE';
  unverifiedSpike: boolean;
  rawConfidence: number | null;
  confidenceCap: number | null;
  effectiveConfidence: number | null;
  flags: string[];
  note: string;
}

export interface AdvisorFilingAssessment {
  filingStatus:
    | 'FILINGS_UNAVAILABLE'
    | 'VERIFIED_FILING'
    | 'NO_CATALYST_CONFIRMED'
    | 'VERIFIED_NEGATIVE_RISK'
    | 'NO_RISK_FOUND';
  filingFlag: 'FILINGS_UNAVAILABLE' | 'UNVERIFIED_SPIKE' | null;
  verdict: 'ACT' | 'WAIT_PULLBACK' | 'FADE_RISK' | 'FILINGS_UNAVAILABLE';
  unverifiedSpike: boolean;
  rawConfidence: number | null;
  confidenceCap: number | null;
  effectiveConfidence: number | null;
  note: string;
}

export interface AdvisorStockSnapshot {
  symbol: string;
  companyName: string;
  sector: string;
  latestDate: string;
  closePrice: number | 'UNAVAILABLE';
  changePct?: number | 'UNAVAILABLE';
  ema21: number | 'UNAVAILABLE';
  ema44: number | 'UNAVAILABLE';
  delivPer: number | 'UNAVAILABLE';
  rvol: number | 'UNAVAILABLE';
  swingTier: string;
  roePct: number | 'UNAVAILABLE';
  rocePct: number | 'UNAVAILABLE';
  debtToEquity: number | 'UNAVAILABLE';
  interestCoverage: number | 'UNAVAILABLE';
  operatingCashFlowInr: number | 'UNAVAILABLE';
  fundamentalSource: string;
  newsRiskAlert: boolean | 'UNAVAILABLE';
  recentHeadlines: string[];
  recentBulkDeals: Array<{
    date: string;
    dealType: string;
    buySell: string;
    clientName: string;
    tradePrice: number | 'UNAVAILABLE';
    quantity: number | 'UNAVAILABLE';
  }>;
  matchedAnnouncements?: Array<{
    headline: string;
    source: string;
    verified: boolean;
    event_age_hours: number | null;
    sentiment: string;
  }>;
  filingAssessment?: AdvisorFilingAssessment;
  supportBehavior?: SupportBehaviorMetrics | null;
  supportBuyGate?: AdvisorSupportBuyAssessment;
  avwapProxy?: AvwapProxyMetrics | null;
  spikeAnalogs?: AdvisorSpikeAnalogSummary;
  brainDiagnostic?: BrainDiagnosticSignal;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  displayLabel?: UniverseDisplayLabel;
  isFno?: boolean | null;
  universePitStatus?: UniversePitStatus;
  ema44Retest?: boolean;
  sectorQuadrant?: BrainShadowSectorQuadrant;
  sectorQuadrantWeekly?: BrainShadowSectorQuadrantWeekly;
  catalystTag?: BrainShadowCatalystTag;
  fomoExtendedAbove6Pct?: boolean;
  history?: ReadonlyArray<DailyBhavRow> | null;
}

export interface AdvisorSectorOverviewItem {
  sector: string;
  indexName: string;
  primaryChangePct: number | 'UNAVAILABLE';
  indexChangePct: number | 'UNAVAILABLE';
  universeAvgChangePct: number | 'UNAVAILABLE';
  heavyweightDivergenceDamped: boolean;
  breadthPct: number | 'UNAVAILABLE';
  avgDeliveryPct: number | 'UNAVAILABLE';
  rotationLabel: string;
}

export interface AdvisorScannerContext {
  forecastContext?: AgentBrainForecastContext;
  latestSessionDate: string;
  marketRegime: string;
  topRadarPicks: AdvisorToolRadarPick[];
  requestedStocks: AdvisorStockSnapshot[];
  sectorRotation: {
    source: 'LIVE_DAMPED' | 'CLOSING_SNAPSHOT' | 'EOD_FALLBACK' | 'UNAVAILABLE';
    asOf: string;
    sectors: AdvisorSectorOverviewItem[];
  };
  announcementsMeta?: {
    nseAnnouncementsStatus: 'OK' | 'UNAVAILABLE' | 'CIRCUIT_OPEN';
    filingsFlag: 'FILINGS_UNAVAILABLE' | 'FILINGS_OK';
    lastFetchedAt: string | 'UNAVAILABLE';
    scope: 'SHORTLIST_ONLY' | 'UNIVERSE' | 'UNAVAILABLE';
    confidenceCapApplied: number | null;
  };
  logbookSummary: {
    windowStartDate: string;
    windowEndDate: string;
    totalObservations21d: number;
    observingCount: number;
    triggeredCount: number;
    missedExpiredCount: number;
    invalidatedCount: number;
    triggeredWinRatePct: number | 'UNAVAILABLE';
    avgTriggeredReturnPct: number | 'UNAVAILABLE';
  };
  episodicMemory: {
    lastUpdatedUtc: string;
    totalLogbookEntriesAnalyzed: number;
    overallWinRatePct: number | 'UNAVAILABLE';
    overallAvgReturnPct: number | 'UNAVAILABLE';
    setupStats: AgentEpisodicMemory['setupStats'];
    topSectors: Array<{
      sector: string;
      evaluatedCount: number;
      winRatePct: number | 'UNAVAILABLE';
      avgReturnPct: number | 'UNAVAILABLE';
    }>;
    newsRedFlags: AgentEpisodicMemory['newsRedFlags'];
    keyLessons: string[];
    recentFailurePatterns: string[];
  };
  recentBulkDeals: Array<{
    symbol: string;
    date: string;
    dealType: string;
    buySell: string;
    clientName: string;
    tradePrice: number | 'UNAVAILABLE';
    quantity: number | 'UNAVAILABLE';
  }>;
  unavailableFields: string[];
}

export interface AdvisorChatRequest {
  prompt: string;
  useWebGrounding?: boolean;
  history?: Array<{ role: 'user' | 'model'; text: string }>;
  symbol?: string;
}

export interface AdvisorChatResponse {
  answer: string;
  sourceMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  citations: AdvisorCitationBadge[];
  groundingSources: AiGroundingSource[];
  webSearchQueries: string[];
  scannerDataTimestamp: string;
  hasGeminiKey: boolean;
  webGroundingRequested: boolean;
  webGroundingUsed: boolean;
  fallbackReason: string | null;
  model: string;
  brainDiagnostics?: BrainDiagnosticSignal[];
}

export interface AdvisorInteractionClient {
  interactions: {
    create: (
      params: Record<string, unknown>,
      options?: { timeout_ms?: number; fetchOptions?: { signal?: AbortSignal } }
    ) => Promise<{
      output_text?: string;
      steps?: Array<{
        type?: string;
        content?: Array<{
          type?: string;
          text?: string;
          annotations?: Array<{
            type?: string;
            url?: string;
            title?: string;
          }>;
        }>;
      }>;
    }>;
  };
}

export interface HandleAdvisorChatDeps {
  apiKey?: string | null;
  timeoutMs?: number;
  contextBuilder?: (prompt: string, explicitSymbol?: string) => Promise<AdvisorScannerContext>;
  geminiClientFactory?: (apiKey: string) => AdvisorInteractionClient;
}

export function valOrUnavailable<T extends number | string | boolean>(
  value: T | null | undefined
): T | 'UNAVAILABLE' {
  if (value === null || value === undefined) return 'UNAVAILABLE';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'UNAVAILABLE';
  if (typeof value === 'string' && value.trim() === '') return 'UNAVAILABLE';
  return value;
}

export function numOrUnavailable(value: number | null | undefined): number | 'UNAVAILABLE' {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'UNAVAILABLE';
  return value;
}

function getAdvisorGeminiClient(apiKeyOverride?: string | null): AdvisorInteractionClient | null {
  const apiKey = (apiKeyOverride !== undefined ? apiKeyOverride : process.env.GEMINI_API_KEY)?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  }) as unknown as AdvisorInteractionClient;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function extractInteractionGroundingSources(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{
        type?: string;
        url?: string;
        title?: string;
      }>;
    }>;
  }>;
}): { groundingSources: AiGroundingSource[]; webSearchQueries: string[] } {
  const seenUrls = new Set<string>();
  const groundingSources: AiGroundingSource[] = [];

  for (const step of interaction.steps ?? []) {
    if (step?.type !== 'model_output') continue;
    for (const block of step.content ?? []) {
      if (block?.type !== 'text') continue;
      for (const ann of block.annotations ?? []) {
        if (ann?.type !== 'url_citation' || typeof ann.url !== 'string') continue;
        const rawUri = ann.url.trim();
        if (!rawUri || !isSafeHttpUrl(rawUri) || seenUrls.has(rawUri)) continue;
        seenUrls.add(rawUri);
        const title =
          typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim() : rawUri;
        groundingSources.push({ title, url: rawUri });
      }
    }
  }

  return { groundingSources, webSearchQueries: [] };
}

function extractMentionedSymbols(prompt: string, explicitSymbol?: string): string[] {
  const out = new Set<string>();
  if (explicitSymbol && /^[A-Z0-9&-]{2,20}$/i.test(explicitSymbol.trim())) {
    out.add(explicitSymbol.trim().toUpperCase());
  }
  const stopWords = new Set([
    'NSE', 'BSE', 'EMA', 'RSI', 'ROE', 'ROCE', 'RVOL', 'IST', 'EOD', 'T1', 'T2', 'SL',
    'AI', 'API', 'WEB', 'LIVE', 'BUY', 'SELL', 'HOLD', 'TOP', 'BEST', 'AAJ', 'KE', 'KI',
    'SE', 'OR', 'AND', 'THE', 'FOR', 'NOT', 'WITH', 'DATA', 'PASS', 'FAIL', 'NEWS',
    'IPO', 'FII', 'DII', 'NIFTY', 'BANK', 'IT', 'AUTO', 'FMCG', 'PHARMA', 'METAL',
  ]);
  const tokens = prompt.match(/\b[A-Z][A-Z0-9&-]{1,14}\b/g) ?? [];
  for (const token of tokens) {
    const clean = token.toUpperCase();
    if (!stopWords.has(clean)) {
      out.add(clean);
    }
    if (out.size >= 3) break;
  }
  return Array.from(out);
}

// --- Read-Only Internal Tool Functions ---

export function resolveNseFilingsStatus(
  snapshot: MarketAnnouncementsResponse | null | undefined
): 'OK' | 'UNAVAILABLE' | 'CIRCUIT_OPEN' {
  if (!snapshot) return 'UNAVAILABLE';
  const metaStatus = snapshot.sourceMeta?.nseAnnouncementsStatus;
  if (metaStatus === 'OK' || metaStatus === 'UNAVAILABLE' || metaStatus === 'CIRCUIT_OPEN') {
    return metaStatus;
  }
  const nseSource = Array.isArray(snapshot.sources)
    ? snapshot.sources.find((s) => s.name === 'NSE Corporate Filings')
    : undefined;
  return nseSource?.status === 'OK' ? 'OK' : 'UNAVAILABLE';
}

/**
 * Evaluates catalyst & corporate filing posture without coercing missing feeds into confirmed FADE_RISK.
 * When NSE filings are UNAVAILABLE/CIRCUIT_OPEN and no verified filing exists, emits FILINGS_UNAVAILABLE,
 * flags any price/RVOL spike as unverifiedSpike=true, and caps confidence.
 */
export function evaluateAdvisorFilingSignal(params: {
  symbol: string;
  nseAnnouncementsStatus: 'OK' | 'UNAVAILABLE' | 'CIRCUIT_OPEN';
  changePct?: number | null;
  rvol?: number | null;
  matchedAnnouncements?: ReadonlyArray<{
    verified?: boolean;
    source?: string;
    sentiment?: string;
    category?: string;
  }>;
  newsRiskAlert?: boolean | 'UNAVAILABLE' | null;
  recentHeadlines?: ReadonlyArray<string>;
  recentBulkDeals?: ReadonlyArray<unknown>;
  rawConfidence?: number | null;
  actionStance?: string | null;
}): AdvisorFilingAssessment {
  const nseUnavailable =
    params.nseAnnouncementsStatus === 'UNAVAILABLE' ||
    params.nseAnnouncementsStatus === 'CIRCUIT_OPEN';
  const matched = params.matchedAnnouncements ?? [];
  const verifiedExchangeFilings = matched.filter(
    (a) => a.verified === true && (a.source === 'NSE_FILING' || a.source === 'BSE_FILING')
  );
  const hasVerifiedFiling = verifiedExchangeFilings.length > 0;
  const hasFallbackEvidence =
    matched.length > 0 ||
    (params.recentHeadlines?.length ?? 0) > 0 ||
    (params.recentBulkDeals?.length ?? 0) > 0;

  const isSpike =
    (typeof params.rvol === 'number' && Number.isFinite(params.rvol) && params.rvol >= 1.8) ||
    (typeof params.changePct === 'number' &&
      Number.isFinite(params.changePct) &&
      Math.abs(params.changePct) >= 3.0);

  const hasConfirmedNegativeRisk =
    params.newsRiskAlert === true ||
    matched.some(
      (a) => a.verified === true && (a.sentiment === 'NEGATIVE' || a.category === 'RISK_ALERT')
    );

  const rawConfidence =
    typeof params.rawConfidence === 'number' && Number.isFinite(params.rawConfidence)
      ? params.rawConfidence
      : null;

  if (hasConfirmedNegativeRisk) {
    const confidenceCap = 45;
    return {
      filingStatus: nseUnavailable && !hasVerifiedFiling ? 'FILINGS_UNAVAILABLE' : 'VERIFIED_NEGATIVE_RISK',
      filingFlag: nseUnavailable && !hasVerifiedFiling ? 'FILINGS_UNAVAILABLE' : null,
      verdict: 'FADE_RISK',
      unverifiedSpike: isSpike && !hasVerifiedFiling,
      rawConfidence,
      confidenceCap,
      effectiveConfidence: rawConfidence !== null ? Math.min(rawConfidence, confidenceCap) : null,
      note: 'Verified risk alert or negative filing detected — treat as FADE_RISK until stabilized.',
    };
  }

  if (nseUnavailable && !hasVerifiedFiling) {
    const confidenceCap = hasFallbackEvidence ? 65 : 55;
    return {
      filingStatus: 'FILINGS_UNAVAILABLE',
      filingFlag: 'FILINGS_UNAVAILABLE',
      verdict: 'FILINGS_UNAVAILABLE',
      unverifiedSpike: isSpike,
      rawConfidence,
      confidenceCap,
      effectiveConfidence: rawConfidence !== null ? Math.min(rawConfidence, confidenceCap) : null,
      note: isSpike
        ? `FILINGS_UNAVAILABLE: NSE corporate filings unavailable; unverified spike flagged and confidence capped at ${confidenceCap}% (not treated as confirmed FADE_RISK).`
        : `FILINGS_UNAVAILABLE: NSE corporate filings unavailable; confidence capped at ${confidenceCap}%.`,
    };
  }

  if (params.nseAnnouncementsStatus === 'OK' && isSpike && !hasVerifiedFiling && !hasFallbackEvidence) {
    const confidenceCap = 50;
    return {
      filingStatus: 'NO_CATALYST_CONFIRMED',
      filingFlag: 'UNVERIFIED_SPIKE',
      verdict: 'FADE_RISK',
      unverifiedSpike: true,
      rawConfidence,
      confidenceCap,
      effectiveConfidence: rawConfidence !== null ? Math.min(rawConfidence, confidenceCap) : null,
      note: 'NSE corporate filings checked (OK) with zero confirmed catalyst or bulk deal on spike — elevated FADE_RISK.',
    };
  }

  return {
    filingStatus: hasVerifiedFiling ? 'VERIFIED_FILING' : 'NO_RISK_FOUND',
    filingFlag: null,
    verdict: params.actionStance === 'BUY_IN_ZONE' ? 'ACT' : 'WAIT_PULLBACK',
    unverifiedSpike: false,
    rawConfidence,
    confidenceCap: null,
    effectiveConfidence: rawConfidence,
    note: hasVerifiedFiling
      ? 'Verified corporate filing present for shortlist symbol.'
      : 'Corporate filings feed available; no adverse disclosure detected.',
  };
}

/**
 * Evaluates support-buy execution quality from PIT stock behavior ledger metrics.
 * Flags whipsaw-prone names for 2-bar hold / wider structural stop review instead of blind 1% stops,
 * and caps confidence on LOW_SAMPLE / unavailable ledger or unverified/no-catalyst spikes.
 * Never coerces missing/null confidence to 0.
 */
export function evaluateSupportBuyGate(params: {
  symbol: string;
  supportBehavior?: SupportBehaviorMetrics | null;
  unverifiedSpike?: boolean;
  rawConfidence?: number | null;
  filingConfidenceCap?: number | null;
}): AdvisorSupportBuyAssessment {
  const sb = params.supportBehavior ?? null;
  const unverifiedSpike = Boolean(params.unverifiedSpike);
  const rawConfidence =
    typeof params.rawConfidence === 'number' && Number.isFinite(params.rawConfidence)
      ? params.rawConfidence
      : null;

  const flags: string[] = [];
  let confidenceCap: number | null =
    typeof params.filingConfidenceCap === 'number' && Number.isFinite(params.filingConfidenceCap)
      ? params.filingConfidenceCap
      : null;
  const applyCap = (cap: number) => {
    confidenceCap = confidenceCap === null ? cap : Math.min(confidenceCap, cap);
  };

  const sampleSize = sb ? sb.sampleSize : null;
  const sampleFlag: AdvisorSupportBuyAssessment['sampleFlag'] = !sb
    ? 'UNAVAILABLE'
    : sb.sampleFlag === 'LOW_SAMPLE' || sb.sampleSize < 5
      ? 'LOW_SAMPLE'
      : 'OK';

  if (sampleFlag === 'UNAVAILABLE') {
    flags.push('SUPPORT_LEDGER_UNAVAILABLE');
    applyCap(60);
  } else if (sampleFlag === 'LOW_SAMPLE') {
    flags.push('LOW_SAMPLE');
    applyCap(60);
  }

  const isWhipsawProne = Boolean(
    sb &&
      sampleFlag === 'OK' &&
      sb.slFailureRatePct !== null &&
      sb.slFailureRatePct >= 55 &&
      sb.whipsawPos21SharePct !== null &&
      sb.whipsawPos21SharePct >= 20
  );

  const isFastSlProne = Boolean(
    sb &&
      sampleFlag === 'OK' &&
      sb.fastSl1to2dSharePct !== null &&
      sb.fastSl1to2dSharePct >= 25
  );

  let suggestedStopReview: string | null = null;
  if (isWhipsawProne && sb) {
    flags.push('WHIPSAW_PRONE');
    applyCap(55);
    const depthRef =
      sb.p75PullbackDepthPct !== null
        ? `${sb.p75PullbackDepthPct}% (p75)`
        : sb.medianPullbackDepthPct !== null
          ? `${sb.medianPullbackDepthPct}% (median)`
          : 'UNAVAILABLE';
    suggestedStopReview = `Require 2-bar close hold above support and wider structural stop beyond pullback depth ${depthRef} instead of blind 1% stop-out (SL fail ${sb.slFailureRatePct}%, T+21 whipsaw recovery ${sb.whipsawPos21SharePct}%).`;
  } else if (isFastSlProne && sb) {
    flags.push('FAST_SL_1_2D');
    suggestedStopReview = `Elevated 1-2D reclaim failures (${sb.fastSl1to2dSharePct}% of SL hits); prefer 2-bar hold confirmation.`;
  }

  if (unverifiedSpike) {
    flags.push('UNVERIFIED_SPIKE');
    applyCap(50);
  }

  let recommendedEntryRule: AdvisorSupportBuyAssessment['recommendedEntryRule'] =
    'STANDARD_RECLAIM';
  if (unverifiedSpike && (isWhipsawProne || sampleFlag !== 'OK')) {
    recommendedEntryRule = 'AVOID_UNTIL_CONFIRMED';
  } else if (isWhipsawProne || isFastSlProne) {
    recommendedEntryRule = 'TWO_BAR_HOLD_WIDER_STOP';
  }

  const effectiveConfidence =
    rawConfidence !== null
      ? confidenceCap !== null
        ? Math.min(rawConfidence, confidenceCap)
        : rawConfidence
      : null;

  const noteParts: string[] = [];
  if (isWhipsawProne && suggestedStopReview) {
    noteParts.push(suggestedStopReview);
  } else if (isFastSlProne && suggestedStopReview) {
    noteParts.push(suggestedStopReview);
  }
  if (sampleFlag === 'LOW_SAMPLE') {
    noteParts.push(`LOW_SAMPLE support history (n=${sampleSize ?? 0} < 5); confidence capped.`);
  } else if (sampleFlag === 'UNAVAILABLE') {
    noteParts.push('Support behavior ledger UNAVAILABLE; confidence capped.');
  }
  if (unverifiedSpike) {
    noteParts.push('Unverified/no-catalyst spike; confidence capped and entry gated.');
  }
  if (noteParts.length === 0) {
    noteParts.push(
      `Support behavior OK (n=${sampleSize ?? 0}, SL fail ${sb?.slFailureRatePct ?? 'UNAVAILABLE'}%).`
    );
  }

  return {
    whipsawProne: isWhipsawProne,
    recommendedEntryRule,
    suggestedStopReview,
    sampleSize,
    sampleFlag,
    unverifiedSpike,
    rawConfidence,
    confidenceCap,
    effectiveConfidence,
    flags,
    note: noteParts.join(' '),
  };
}

/**
 * Summarizes PIT-safe spike analogs without coercing missing outcomes to 0.
 * Flags LOW_SAMPLE and caps confidence whenever matched matured analog count n < 5.
 */
export function evaluateSpikeAnalogSummary(
  lookup: SpikeAnalogLookupResult | null | undefined,
  unverifiedSpike = false
): AdvisorSpikeAnalogSummary {
  if (!lookup) {
    return {
      analogCount: 0,
      totalSpikeEvents: 0,
      sampleFlag: 'UNAVAILABLE',
      medianForward5dPct: 'UNAVAILABLE',
      medianMaePct: 'UNAVAILABLE',
      confidenceCap: unverifiedSpike ? 55 : null,
      note: unverifiedSpike
        ? 'Spike analog casebook UNAVAILABLE on unverified spike; confidence capped at 55%.'
        : 'Spike analog casebook UNAVAILABLE.',
    };
  }

  const median5d = numOrUnavailable(lookup.medianForward5dPct);
  const medianMae = numOrUnavailable(lookup.medianMaePct);
  const isLowSample = lookup.sampleFlag === 'LOW_SAMPLE' || lookup.analogCount < 5;
  const confidenceCap = isLowSample ? (unverifiedSpike ? 50 : 60) : null;
  const med5dLabel = median5d === 'UNAVAILABLE' ? 'UNAVAILABLE' : `${median5d}%`;
  const medMaeLabel = medianMae === 'UNAVAILABLE' ? 'UNAVAILABLE' : `${medianMae}%`;

  const note = isLowSample
    ? `LOW_SAMPLE spike analogs (n=${lookup.analogCount} < 5, total=${lookup.totalSpikeEvents}); Med 5D ${med5dLabel}, Med MAE ${medMaeLabel}; confidence capped at ${confidenceCap}%.`
    : `Spike analogs OK (n=${lookup.analogCount}, total=${lookup.totalSpikeEvents}); Med 5D ${med5dLabel}, Med MAE ${medMaeLabel}.`;

  return {
    analogCount: lookup.analogCount,
    totalSpikeEvents: lookup.totalSpikeEvents,
    sampleFlag: isLowSample ? 'LOW_SAMPLE' : 'OK',
    medianForward5dPct: median5d,
    medianMaePct: medianMae,
    confidenceCap,
    note,
  };
}

function mergeConfidenceCaps(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function mapSwingRadarPicks(
  swingRadar: Awaited<ReturnType<typeof nsePipeline.getSwingRadarSummary>>,
  limit = 10,
  announcementsSnapshot?: MarketAnnouncementsResponse | null,
  behaviorLedger?: Readonly<Record<string, StockBehaviorRecord>>,
  spikeCasebook?: SpikeCasebookStore | null,
  cutoffDate?: string,
  historyBySymbol?: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>
): AdvisorToolRadarPick[] {
  const nseStatus = resolveNseFilingsStatus(announcementsSnapshot);
  const annItems = announcementsSnapshot?.items ?? [];

  return (swingRadar.items ?? []).slice(0, limit).map((item) => {
    const cleanSym = item.symbol.trim().toUpperCase();
    const matchedAnns = annItems.filter((a) => (a.symbol || '').toUpperCase() === cleanSym);
    const assessment = evaluateAdvisorFilingSignal({
      symbol: cleanSym,
      nseAnnouncementsStatus: nseStatus,
      changePct: item.changePct,
      rvol: item.rvol,
      matchedAnnouncements: matchedAnns,
      rawConfidence: item.confidenceScore,
      actionStance: item.actionStance,
    });
    const spikeLookup =
      spikeCasebook && cutoffDate
        ? lookupSpikeAnalogs(cleanSym, cutoffDate, spikeCasebook)
        : null;
    const spikeAnalogs = evaluateSpikeAnalogSummary(spikeLookup, assessment.unverifiedSpike);
    const ledgerRec = behaviorLedger?.[cleanSym];
    const supportBehavior = ledgerRec?.supportBehavior ?? null;
    const symHist = historyBySymbol?.get(cleanSym);
    const resolvedAvwap = resolveAvwapProxyReadOnly({
      ledgerRec,
      history: symHist,
      asOfDate: cutoffDate,
    });
    const avwapProxy = resolvedAvwap.avwapProxy;
    const supportBuyGate = evaluateSupportBuyGate({
      symbol: cleanSym,
      supportBehavior,
      unverifiedSpike: assessment.unverifiedSpike,
      rawConfidence: item.confidenceScore,
      filingConfidenceCap: mergeConfidenceCaps(assessment.confidenceCap, spikeAnalogs.confidenceCap),
    });

    const avwapDist = avwapProxy?.primaryDistancePct ?? null;
    const ema21Dist = item.distFromEma21Pct ?? null;
    const computedFomo = Boolean(
      item.fomoExtendedAbove6Pct === true ||
        (avwapDist !== null && avwapDist > 6.0) ||
        (ema21Dist !== null && ema21Dist > 6.0)
    );
    const derivedCatTag =
      item.catalystTag ??
      deriveBrainCatalystTag({
        hasUpcomingResult: Boolean(item.upcomingResult),
        daysToResult: item.upcomingResult?.daysToResult ?? null,
        hasBearNewsRisk:
          item.catalystsAndAnnouncements?.hasRedFlagRisk === true ||
          matchedAnns.some((a) => !a.isRoutineCompliance && a.sentiment === 'NEGATIVE'),
        hasBullNewsCatalyst:
          item.catalystsAndAnnouncements?.hasPositiveOrderWin === true ||
          (item.catalystsAndAnnouncements?.positiveCatalysts?.length ?? 0) > 0 ||
          matchedAnns.some((a) => !a.isRoutineCompliance && a.sentiment === 'POSITIVE'),
        hasNeutralFilingOnly:
          (item.catalystsAndAnnouncements?.recentItems?.length ?? 0) > 0 ||
          matchedAnns.length > 0,
      });

    return {
      symbol: item.symbol,
      companyName: item.companyName || 'UNAVAILABLE',
      sector: item.providerSector || 'UNAVAILABLE',
      closePrice: valOrUnavailable(item.closePrice),
      changePct: valOrUnavailable(item.changePct),
      ema21: valOrUnavailable(item.ema21),
      ema44: valOrUnavailable(item.ema44),
      delivPer: valOrUnavailable(item.delivPer),
      rvol: valOrUnavailable(item.rvol),
      roePct: valOrUnavailable(item.roePct),
      rocePct: valOrUnavailable(item.rocePct),
      debtToEquity: valOrUnavailable(item.debtToEquity),
      interestCoverage: valOrUnavailable(item.interestCoverage),
      buyZoneLow: numOrUnavailable(item.tradePlan?.entryLow),
      buyZoneHigh: numOrUnavailable(item.tradePlan?.entryHigh),
      stopLoss: numOrUnavailable(item.tradePlan?.stopLoss),
      target1: numOrUnavailable(item.tradePlan?.target1),
      target2: numOrUnavailable(item.tradePlan?.target2),
      setupType: valOrUnavailable(item.setupType),
      actionStance: valOrUnavailable(item.actionStance),
      fundamentalStatus: valOrUnavailable(item.fundamentalStatus),
      confidenceScore: numOrUnavailable(item.confidenceScore),
      filingFlag: assessment.filingFlag,
      verdict: assessment.verdict,
      unverifiedSpike: assessment.unverifiedSpike,
      cappedConfidenceScore: numOrUnavailable(supportBuyGate.effectiveConfidence),
      supportBehavior,
      supportBuyGate,
      avwapProxy,
      spikeAnalogs,
      hasUpcomingResult: Boolean(item.upcomingResult),
      daysToResult: item.upcomingResult?.daysToResult ?? null,
      displayLabel: item.displayLabel,
      isFno: item.isFno,
      universePitStatus: item.universePitStatus,
      ema44Retest: item.ema44RetestBounce === true,
      sectorQuadrant: normalizeBrainSectorQuadrant(item.sectorRrgQuadrant),
      sectorQuadrantWeekly: normalizeBrainSectorQuadrantWeekly(item.sectorRrgWeeklyQuadrant),
      catalystTag: derivedCatTag,
      fomoExtendedAbove6Pct: computedFomo,
      history: symHist ?? null,
    };
  });
}

export async function toolGetLogbookStats(
  windowDays = 21,
  preloadedSwingRadar?: Awaited<ReturnType<typeof nsePipeline.getSwingRadarSummary>>
) {
  const swingRadar =
    preloadedSwingRadar ??
    (await nsePipeline.getSwingRadarSummary({
      maxItems: 60,
      enrichNews: false,
    }));
  const snapshotsStore = syncT1T2DailySnapshots();
  const ctx = nsePipeline.getRadarLogbookContext();
  const logbook = buildRadarLogbook({
    snapshotsByDate: snapshotsStore.snapshotsByDate,
    swingRadarItems: swingRadar.items,
    historyBySymbol: ctx.historyBySymbol,
    screenerBySymbol: ctx.screenerBySymbol,
    fundamentalsBySymbol: ctx.fundamentalsBySymbol,
    sessionDates: ctx.sessionDates,
    latestDate: ctx.latestDate,
    windowDays,
    maxWaitSessions: 5,
  });
  return {
    logbook,
    marketRegime: valOrUnavailable(swingRadar.regimeVerdict),
  };
}

export function toolGetStockFundamentalsAndNews(
  symbol: string,
  preloadedBulkSnapshot?: ReturnType<typeof getAllBulkBlockDeals30D>,
  preloadedAnnouncements?: MarketAnnouncementsResponse | null,
  behaviorLedger?: Readonly<Record<string, StockBehaviorRecord>>,
  spikeCasebook?: SpikeCasebookStore | null,
  historyBySymbol?: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>,
  preloadedSectorSentiment?: ReadonlyArray<SectorSentimentItem>
): AdvisorStockSnapshot | null {
  const cleanSym = symbol.trim().toUpperCase();
  if (!cleanSym) return null;
  const detail = nsePipeline.getStockDetail(cleanSym);
  if (!detail) return null;

  const s = detail.summary;
  const f = detail.fundamentals;
  const cachedNews = getCachedStockNewsSync(cleanSym);
  const meta = nsePipeline.getScreenerSessionMeta();
  const refIso = meta?.latestDate || s.latestDate;
  const bulkSnapshot =
    preloadedBulkSnapshot ?? getAllBulkBlockDeals30D({ days: 30, limit: 5000, refIso });
  const allSymDeals = bulkSnapshot.deals.filter((d) => d.symbol.toUpperCase() === cleanSym);
  let bulkBuyCount = 0;
  let bulkSellCount = 0;
  for (const d of allSymDeals) {
    if (d.verificationStatus === 'UNVERIFIED') continue;
    if (d.buySell === 'BUY') bulkBuyCount += 1;
    else if (d.buySell === 'SELL') bulkSellCount += 1;
  }
  const symDeals = allSymDeals
    .slice(0, 5)
    .map((d) => ({
      date: d.date,
      dealType: d.dealType,
      buySell: d.buySell,
      clientName: d.clientName,
      tradePrice: valOrUnavailable(d.tradePrice),
      quantity: valOrUnavailable(d.quantity),
    }));

  const annSnap =
    preloadedAnnouncements !== undefined
      ? preloadedAnnouncements
      : loadCachedMarketAnnouncementsSnapshot(
          process.cwd(),
          refIso && /^\d{4}-\d{2}-\d{2}$/.test(refIso) ? { asOfDate: refIso } : undefined
        );
  const matchedAnnouncements: MarketAnnouncementItem[] = (annSnap?.items ?? []).filter(
    (item) => (item.symbol || '').trim().toUpperCase() === cleanSym
  );
  const nseStatus = resolveNseFilingsStatus(annSnap);
  const recentHeadlines = cachedNews ? cachedNews.items.slice(0, 4).map((n) => n.headline) : [];
  const newsRiskAlert = cachedNews ? Boolean(cachedNews.hasRiskAlert) : ('UNAVAILABLE' as const);
  const filingAssessment = evaluateAdvisorFilingSignal({
    symbol: cleanSym,
    nseAnnouncementsStatus: nseStatus,
    changePct: s.changePct,
    rvol: s.rvol,
    matchedAnnouncements,
    newsRiskAlert,
    recentHeadlines,
    recentBulkDeals: symDeals,
    rawConfidence: null,
    actionStance: null,
  });
  const spikeLookup =
    spikeCasebook && refIso
      ? lookupSpikeAnalogs(cleanSym, refIso, spikeCasebook)
      : null;
  const spikeAnalogs = evaluateSpikeAnalogSummary(spikeLookup, filingAssessment.unverifiedSpike);
  const ledgerRec = behaviorLedger?.[cleanSym];
  const supportBehavior = ledgerRec?.supportBehavior ?? null;
  const symHist = historyBySymbol?.get(cleanSym);
  const resolvedAvwap = resolveAvwapProxyReadOnly({
    ledgerRec,
    history: symHist,
    asOfDate: refIso,
  });
  const avwapProxy = resolvedAvwap.avwapProxy;
  const supportBuyGate = evaluateSupportBuyGate({
    symbol: cleanSym,
    supportBehavior,
    unverifiedSpike: filingAssessment.unverifiedSpike,
    rawConfidence: null,
    filingConfidenceCap: mergeConfidenceCaps(filingAssessment.confidenceCap, spikeAnalogs.confidenceCap),
  });

  const membership = resolveUniverseMembership(cleanSym, refIso);
  let sectorList = preloadedSectorSentiment;
  if (!sectorList) {
    try {
      sectorList = nsePipeline.getOverview().sectorSentiment;
    } catch {
      sectorList = undefined;
    }
  }
  const secKey = (s.providerSector || '').trim().toUpperCase();
  const matchedSector = secKey
    ? sectorList?.find((sec) => sec.sector.trim().toUpperCase() === secKey)
    : undefined;
  const sectorQuadrant = normalizeBrainSectorQuadrant(matchedSector?.rrgQuadrant);
  const sectorQuadrantWeekly = normalizeBrainSectorQuadrantWeekly(
    matchedSector?.rrgWeekly?.rrgQuadrant
  );

  const nextEarnings = (f?.nextEarningsDate || s.nextEarningsDate || '').trim();
  let daysToResult: number | null = null;
  if (
    /^\d{4}-\d{2}-\d{2}$/.test(refIso) &&
    /^\d{4}-\d{2}-\d{2}$/.test(nextEarnings) &&
    nextEarnings >= refIso
  ) {
    const diff = Math.round(
      (Date.parse(`${nextEarnings}T00:00:00Z`) - Date.parse(`${refIso}T00:00:00Z`)) / 86_400_000
    );
    if (Number.isFinite(diff) && diff >= 0 && diff <= 90) {
      daysToResult = diff;
    }
  }
  const hasUpcomingResult = daysToResult !== null && daysToResult >= 0 && daysToResult <= 7;
  const catalystTag = deriveBrainCatalystTag({
    hasUpcomingResult,
    daysToResult,
    hasBearNewsRisk:
      newsRiskAlert === true ||
      matchedAnnouncements.some((a) => !a.isRoutineCompliance && a.sentiment === 'NEGATIVE'),
    hasBullNewsCatalyst: matchedAnnouncements.some(
      (a) => !a.isRoutineCompliance && a.sentiment === 'POSITIVE'
    ),
    hasNeutralFilingOnly: matchedAnnouncements.length > 0 || recentHeadlines.length > 0,
    bulkBuyCount,
    bulkSellCount,
  });
  const closeNum = typeof s.closePrice === 'number' && Number.isFinite(s.closePrice) ? s.closePrice : null;
  const ema21Num = typeof s.ema21 === 'number' && Number.isFinite(s.ema21) && s.ema21 > 0 ? s.ema21 : null;
  const ema21DistPct = closeNum !== null && ema21Num !== null ? ((closeNum - ema21Num) / ema21Num) * 100 : null;
  const fomoExtendedAbove6Pct = Boolean(
    (avwapProxy?.primaryDistancePct !== null &&
      avwapProxy?.primaryDistancePct !== undefined &&
      avwapProxy.primaryDistancePct > 6.0) ||
      (ema21DistPct !== null && ema21DistPct > 6.0)
  );

  return {
    symbol: s.symbol,
    companyName: s.companyName || 'UNAVAILABLE',
    sector: s.providerSector || 'UNAVAILABLE',
    latestDate: s.latestDate || 'UNAVAILABLE',
    closePrice: valOrUnavailable(s.closePrice),
    changePct: valOrUnavailable(s.changePct),
    ema21: valOrUnavailable(s.ema21),
    ema44: valOrUnavailable(s.ema44),
    delivPer: valOrUnavailable(s.delivPer),
    rvol: valOrUnavailable(s.rvol),
    swingTier: valOrUnavailable(s.swingTier),
    roePct: valOrUnavailable(f?.roePct),
    rocePct: valOrUnavailable(f?.rocePct),
    debtToEquity: valOrUnavailable(f?.debtToEquity),
    interestCoverage: valOrUnavailable(f?.interestCoverage),
    operatingCashFlowInr: valOrUnavailable(f?.operatingCashFlowInr),
    fundamentalSource: valOrUnavailable(f?.source),
    newsRiskAlert,
    recentHeadlines,
    recentBulkDeals: symDeals,
    matchedAnnouncements: matchedAnnouncements.slice(0, 5).map((a) => ({
      headline: a.headline,
      source: a.source,
      verified: Boolean(a.verified),
      event_age_hours:
        a.event_age_hours !== undefined
          ? a.event_age_hours
          : computeEventAgeHours(a.publishedAtUtc),
      sentiment: a.sentiment,
    })),
    filingAssessment,
    supportBehavior,
    supportBuyGate,
    avwapProxy,
    spikeAnalogs,
    hasUpcomingResult,
    daysToResult,
    displayLabel: membership.displayLabel,
    isFno: membership.isFno,
    universePitStatus: membership.pitStatus,
    ema44Retest: s.ema44RetestBounce === true,
    sectorQuadrant,
    sectorQuadrantWeekly,
    catalystTag,
    fomoExtendedAbove6Pct,
    history: symHist ?? null,
  };
}

export function resolveAdvisorSectorRotation(
  live: LiveSectorRotationResponse | null,
  overview: Pick<OverviewData, 'sectorSentiment' | 'latestSessionDate'>
): AdvisorScannerContext['sectorRotation'] {
  const eodBySector = new Map(
    (overview.sectorSentiment ?? []).map((s) => [s.sector, s] as const)
  );
  const available = live?.available && live.lastMarketDateIst && live.status !== 'DATA NOT AVAILABLE'
    ? live.items.filter(item => sectorChange(item) !== null) : [];
  if (live && available.length) {
    const sectors: AdvisorSectorOverviewItem[] = available.slice(0, 12).map((sec) => {
      const eod = eodBySector.get(sec.sector);
      const effectiveLabel = eod?.regimeGuardrailFlag
        ? `${eod.regime} [${eod.regimeGuardrailFlag}]`
        : valOrUnavailable(sec.rrgQuadrant ?? eod?.regime);
      return {
        sector: sec.sector,
        indexName: sec.indexName || 'UNAVAILABLE',
        primaryChangePct: numOrUnavailable(sectorChange(sec)),
        indexChangePct: numOrUnavailable(sec.changePct),
        universeAvgChangePct: numOrUnavailable(sec.universeLiveAvgChangePct),
        heavyweightDivergenceDamped: Boolean(sec.heavyweightDivergenceDamped),
        breadthPct: numOrUnavailable(eod?.breadthPct),
        avgDeliveryPct: numOrUnavailable(eod?.avgDeliveryPct),
        rotationLabel: effectiveLabel,
      };
    });
    return {
      source: live.isMarketLive ? 'LIVE_DAMPED' : 'CLOSING_SNAPSHOT',
      asOf: live.lastMarketDateIst,
      sectors,
    };
  }
  const fallbackSectors: AdvisorSectorOverviewItem[] = (overview.latestSessionDate ? overview.sectorSentiment ?? [] : [])
    .filter(sec => Number.isFinite(sec.avgChangePct))
    .slice(0, 12)
    .map((sec) => ({
      sector: sec.sector,
      indexName: 'UNAVAILABLE',
      primaryChangePct: valOrUnavailable(sec.avgChangePct),
      indexChangePct: 'UNAVAILABLE',
      universeAvgChangePct: valOrUnavailable(sec.avgChangePct),
      heavyweightDivergenceDamped: false,
      breadthPct: valOrUnavailable(sec.breadthPct),
      avgDeliveryPct: valOrUnavailable(sec.avgDeliveryPct),
      rotationLabel: sec.regimeGuardrailFlag
        ? `${sec.regime} [${sec.regimeGuardrailFlag}]`
        : valOrUnavailable(sec.regime),
    }));

  return {
    source: fallbackSectors.length > 0 ? 'EOD_FALLBACK' : 'UNAVAILABLE',
    asOf: fallbackSectors.length ? overview.latestSessionDate : 'UNAVAILABLE',
    sectors: fallbackSectors,
  };
}

export async function toolGetSectorRotation(): Promise<AdvisorScannerContext['sectorRotation']> {
  const overview = nsePipeline.getOverview();
  // Serve warm in-memory snapshot immediately so advisor chat never blocks on NSE/Yahoo calls.
  const cached = getCachedLiveSectorRotationSnapshot();
  if (cached) return resolveAdvisorSectorRotation(cached, overview);

  const screenerRows = nsePipeline.getAllScreenerRows();
  try {
    const live: LiveSectorRotationResponse = await withTimeout(
      () =>
        getLiveSectorRotationDashboard({
          volumeHistory: nsePipeline,
          sectorSentiment: overview.sectorSentiment,
          screenerRows,
          forceRefresh: false,
        }),
      1500,
      'Sector rotation'
    );
    return resolveAdvisorSectorRotation(live, overview);
  } catch (err) {
    console.warn(`[aiAdvisorAgent] Sector rotation live fallback to EOD: ${(err as Error)?.message ?? err}`);
    return resolveAdvisorSectorRotation(null, overview);
  }
}

export function buildZeroFabricationContext(params: {
  latestSessionDate: string | null | undefined;
  marketRegime: string | null | undefined;
  radarPicks: AdvisorToolRadarPick[];
  requestedStocks: AdvisorStockSnapshot[];
  sectorRotation: AdvisorScannerContext['sectorRotation'];
  announcementsMeta?: AdvisorScannerContext['announcementsMeta'];
  logbookSummary: {
    windowStartDate: string | null | undefined;
    windowEndDate: string | null | undefined;
    totalObservations21d: number;
    observingCount: number;
    triggeredCount: number;
    missedExpiredCount: number;
    invalidatedCount: number;
    triggeredWinRatePct: number | null | undefined;
    avgTriggeredReturnPct: number | null | undefined;
  };
  memory: AgentEpisodicMemory;
  recentBulkDeals: AdvisorScannerContext['recentBulkDeals'];
  forecastContext?: AgentBrainForecastContext;
}): AdvisorScannerContext {
  const unavailableFields = new Set<string>();

  for (const pick of params.radarPicks) {
    if (pick.closePrice === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.closePrice`);
    if (pick.ema21 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.ema21`);
    if (pick.delivPer === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.delivPer`);
    if (pick.roePct === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.roePct`);
    if (pick.rocePct === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.rocePct`);
    if (pick.target1 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.target1`);
    if (pick.target2 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.target2`);
    if (pick.stopLoss === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.stopLoss`);
  }

  for (const stock of params.requestedStocks) {
    for (const [k, v] of Object.entries(stock)) {
      if (v === 'UNAVAILABLE') unavailableFields.add(`${stock.symbol}.${k}`);
    }
  }

  if (
    params.announcementsMeta &&
    params.announcementsMeta.nseAnnouncementsStatus !== 'OK'
  ) {
    unavailableFields.add('nseCorporateFilings');
  }

  const topSectors = Object.values(params.memory.sectorPerformance)
    .sort((a, b) => b.evaluatedCount - a.evaluatedCount || b.totalObserved - a.totalObserved)
    .slice(0, 6)
    .map((sec) => ({
      sector: sec.sector,
      evaluatedCount: sec.evaluatedCount,
      winRatePct: valOrUnavailable(sec.winRatePct),
      avgReturnPct: valOrUnavailable(sec.avgReturnPct),
    }));

  return {
    forecastContext: params.forecastContext,
    latestSessionDate: valOrUnavailable(params.latestSessionDate),
    marketRegime: valOrUnavailable(params.marketRegime),
    topRadarPicks: params.radarPicks,
    requestedStocks: params.requestedStocks,
    sectorRotation: params.sectorRotation,
    announcementsMeta: params.announcementsMeta,
    logbookSummary: {
      windowStartDate: valOrUnavailable(params.logbookSummary.windowStartDate),
      windowEndDate: valOrUnavailable(params.logbookSummary.windowEndDate),
      totalObservations21d: params.logbookSummary.totalObservations21d,
      observingCount: params.logbookSummary.observingCount,
      triggeredCount: params.logbookSummary.triggeredCount,
      missedExpiredCount: params.logbookSummary.missedExpiredCount,
      invalidatedCount: params.logbookSummary.invalidatedCount,
      triggeredWinRatePct: valOrUnavailable(params.logbookSummary.triggeredWinRatePct),
      avgTriggeredReturnPct: valOrUnavailable(params.logbookSummary.avgTriggeredReturnPct),
    },
    episodicMemory: {
      lastUpdatedUtc: params.memory.lastUpdatedUtc || 'UNAVAILABLE',
      totalLogbookEntriesAnalyzed: params.memory.totalLogbookEntriesAnalyzed,
      overallWinRatePct: valOrUnavailable(params.memory.overallWinRatePct),
      overallAvgReturnPct: valOrUnavailable(params.memory.overallAvgReturnPct),
      setupStats: params.memory.setupStats,
      topSectors,
      newsRedFlags: params.memory.newsRedFlags,
      keyLessons: params.memory.keyLessons,
      recentFailurePatterns: params.memory.recentFailurePatterns,
    },
    recentBulkDeals: params.recentBulkDeals,
    unavailableFields: Array.from(unavailableFields).slice(0, 25),
  };
}

export async function gatherScannerContextPayload(
  prompt = '',
  explicitSymbol?: string
): Promise<AdvisorScannerContext> {
  const meta = nsePipeline.getScreenerSessionMeta();
  const latestDate = meta?.latestDate || 'UNAVAILABLE';
  const announcementsSnapshot = loadCachedMarketAnnouncementsSnapshot(
    process.cwd(),
    latestDate !== 'UNAVAILABLE' ? { asOfDate: latestDate } : undefined
  );
  const overviewSectorSentiment = nsePipeline.getOverview().sectorSentiment;
  const nseFilingsStatus = resolveNseFilingsStatus(announcementsSnapshot);

  const [swingRadar, sectorRotation] = await Promise.all([
    nsePipeline.getSwingRadarSummary({ maxItems: 60, enrichNews: false }),
    toolGetSectorRotation(),
  ]);
  const symbols = extractMentionedSymbols(prompt, explicitSymbol);
  const logbookRes = await toolGetLogbookStats(21, swingRadar);

  // Lazy shortlist-only hydration of PIT stock behavior ledger (never full 2,000+ universe)
  const shortlistForLedger = Array.from(
    new Set([
      ...(swingRadar.items ?? []).slice(0, 15).map((i) => i.symbol.trim().toUpperCase()),
      ...symbols,
      ...logbookRes.logbook.rows.slice(0, 40).map((r) => r.symbol.trim().toUpperCase()),
    ])
  ).filter(Boolean);
  const ctx = nsePipeline.getRadarLogbookContext();
  const behaviorLedger =
    latestDate !== 'UNAVAILABLE' && shortlistForLedger.length > 0
      ? loadOrBuildStockBehaviorLedger(shortlistForLedger, ctx.historyBySymbol, latestDate)
      : {};

  // Lazy shortlist-only hydration of PIT spike_casebook.json (Funnel T1/T2, Swing Radar, 21D Logbook, non-vetoed Footprint)
  const footprintScan = institutionalFootprintStore.runScan(false);
  const footprintShortlistSymbols = footprintScan.records
    .filter(
      (r) =>
        !r.vetoTriggered &&
        (r.actionableBucket === 'CONFIRMED_SWING' || r.actionableBucket === 'EARLY_ACCUMULATION')
    )
    .map((r) => r.symbol.trim().toUpperCase());
  const tierShortlistSymbols = Array.from(ctx.screenerBySymbol.values())
    .filter((r) => r.swingTier === 'TIER_1_READY' || r.swingTier === 'TIER_2_ACCUMULATION')
    .map((r) => r.symbol.trim().toUpperCase());
  const shortlistForCasebook = Array.from(
    new Set([
      ...tierShortlistSymbols,
      ...(swingRadar.items ?? []).map((i) => i.symbol.trim().toUpperCase()),
      ...logbookRes.logbook.rows.map((r) => r.symbol.trim().toUpperCase()),
      ...footprintShortlistSymbols,
      ...symbols,
    ])
  ).filter(Boolean);

  const catalystTagsBySymbol: Record<string, string | null> = {};
  const catalystVerifiedBySymbol: Record<string, boolean> = {};
  if (latestDate !== 'UNAVAILABLE' && announcementsSnapshot?.items) {
    for (const item of announcementsSnapshot.items) {
      const sym = (item.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const pubDate = (item.publishedAtUtc || '').slice(0, 10);
      if (pubDate && pubDate > latestDate) continue;
      const isVerified = item.verified === true;
      if (catalystVerifiedBySymbol[sym] === true && !isVerified) continue;
      catalystTagsBySymbol[sym] = item.category || null;
      catalystVerifiedBySymbol[sym] = isVerified;
    }
  }

  const sectorLabelByName = new Map<string, string>();
  for (const sec of sectorRotation.sectors) {
    if (sec.sector && sec.rotationLabel && sec.rotationLabel !== 'UNAVAILABLE') {
      sectorLabelByName.set(sec.sector.trim().toUpperCase(), sec.rotationLabel);
    }
  }
  const sectorRanksBySymbol: Record<string, string | null> = {};
  for (const sym of shortlistForCasebook) {
    const row = ctx.screenerBySymbol.get(sym);
    const secKey = (row?.providerSector || '').trim().toUpperCase();
    const label = secKey ? sectorLabelByName.get(secKey) ?? null : null;
    if (label) sectorRanksBySymbol[sym] = label;
  }

  const spikeCasebook =
    latestDate !== 'UNAVAILABLE' && shortlistForCasebook.length > 0
      ? loadOrBuildSpikeCasebook(shortlistForCasebook, ctx.historyBySymbol, latestDate, {
          catalystTagsBySymbol,
          catalystVerifiedBySymbol,
          sectorRanksBySymbol,
        })
      : null;

  const radarRes = {
    latestDate,
    marketRegime: valOrUnavailable(swingRadar.regimeVerdict),
    picks: mapSwingRadarPicks(
      swingRadar,
      10,
      announcementsSnapshot,
      behaviorLedger,
      spikeCasebook,
      latestDate === 'UNAVAILABLE' ? undefined : latestDate,
      ctx.historyBySymbol
    ),
  };

  const newsRedFlagsBySymbol: Record<string, string[]> = {};
  for (const row of logbookRes.logbook.rows) {
    const cachedNews = getCachedStockNewsSync(row.symbol);
    if (cachedNews?.hasRiskAlert) {
      newsRedFlagsBySymbol[row.symbol] = cachedNews.items
        .slice(0, 2)
        .map((n) => n.headline)
        .filter(Boolean);
    }
  }

  const memory = updateMemoryFromLogbook(logbookRes.logbook, {
    marketRegime: radarRes.marketRegime === 'UNAVAILABLE' ? null : radarRes.marketRegime,
    newsRedFlagsBySymbol,
  });

  const bulkDeals = getAllBulkBlockDeals30D({
    days: 30,
    limit: 5000,
    refIso: radarRes.latestDate === 'UNAVAILABLE' ? undefined : radarRes.latestDate,
  });

  const requestedStocks = symbols
    .map((sym) =>
      toolGetStockFundamentalsAndNews(
        sym,
        bulkDeals,
        announcementsSnapshot,
        behaviorLedger,
        spikeCasebook,
        ctx.historyBySymbol,
        overviewSectorSentiment
      )
    )
    .filter((snap): snap is AdvisorStockSnapshot => snap !== null);

  const filingsUnavailable = nseFilingsStatus !== 'OK';
  const announcementsMeta: NonNullable<AdvisorScannerContext['announcementsMeta']> = {
    nseAnnouncementsStatus: nseFilingsStatus,
    filingsFlag: filingsUnavailable ? 'FILINGS_UNAVAILABLE' : 'FILINGS_OK',
    lastFetchedAt:
      announcementsSnapshot?.sourceMeta?.lastFetchedAt ||
      announcementsSnapshot?.fetchedAtUtc ||
      'UNAVAILABLE',
    scope: announcementsSnapshot?.sourceMeta?.scope || 'SHORTLIST_ONLY',
    confidenceCapApplied: filingsUnavailable ? 65 : null,
  };

  const forecastSymbols = Array.from(new Set([
    ...symbols,
    ...radarRes.picks.map((pick) => pick.symbol),
    ...requestedStocks.map((stock) => stock.symbol),
  ])).slice(0, 60);
  const forecastContext = buildAgentBrainForecastContext(forecastSymbols);

  return buildZeroFabricationContext({
    forecastContext,
    latestSessionDate: radarRes.latestDate,
    marketRegime: radarRes.marketRegime,
    radarPicks: radarRes.picks,
    requestedStocks,
    sectorRotation,
    announcementsMeta,
    logbookSummary: logbookRes.logbook.summary,
    memory,
    recentBulkDeals: bulkDeals.deals.slice(0, 8).map((d) => ({
      symbol: d.symbol,
      date: d.date,
      dealType: d.dealType,
      buySell: d.buySell,
      clientName: d.clientName,
      tradePrice: valOrUnavailable(d.tradePrice),
      quantity: valOrUnavailable(d.quantity),
    })),
  });
}

function formatMetric(value: number | string, suffix = '', prefix = ''): string {
  if (value === 'UNAVAILABLE') return 'UNAVAILABLE';
  return `${prefix}${value}${suffix}`;
}

export function formatAvwapBriefSnippet(avwap?: AvwapProxyMetrics | null): string {
  if (!avwap) return '';
  if (avwap.status === 'QUARANTINED' || avwap.primaryRetestState === 'QUARANTINED') {
    return ` | AVWAP(${avwap.proxyLabel}): QUARANTINED`;
  }
  if (avwap.status === 'UNAVAILABLE' || avwap.primaryAnchor === null || avwap.primaryAvwap === null) {
    return ` | AVWAP(${avwap.proxyLabel}): UNAVAILABLE`;
  }
  const primary = avwap.anchors[avwap.primaryAnchor];
  const distStr = primary.distancePct === null ? 'UNAVAILABLE' : `${primary.distancePct >= 0 ? '+' : ''}${primary.distancePct}%`;
  const anchorDateStr = primary.anchorDate ?? 'UNAVAILABLE';
  return ` | AVWAP(${avwap.proxyLabel}, ${avwap.primaryAnchor} @ ${anchorDateStr}): ₹${primary.avwap} (${distStr}) [${primary.retestState}]`;
}

export function computeEodAtr14(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string
): number | null {
  const bars = (history ?? [])
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        b.date <= asOfDate &&
        typeof b.high === 'number' &&
        Number.isFinite(b.high) &&
        typeof b.low === 'number' &&
        Number.isFinite(b.low) &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close)
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (bars.length < 15) return null;

  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const h = cur.high as number;
    const l = cur.low as number;
    const pc = prev.close as number;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    if (!Number.isFinite(tr)) return null;
    trs.push(tr);
  }

  if (trs.length < 14) return null;
  const last14 = trs.slice(-14);
  const sum = last14.reduce((acc, val) => acc + val, 0);
  return Number((sum / 14).toFixed(2));
}

export function computeStructuralInvalidationFloor(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string,
  avwap?: AvwapProxyMetrics | null,
  isWhipsawProne = false
): number | null {
  if (!avwap || avwap.status === 'QUARANTINED' || avwap.status === 'UNAVAILABLE') {
    return null;
  }
  const bars = (history ?? []).filter((b) => b && b.date <= asOfDate && typeof b.close === 'number' && b.close > 0);
  if (bars.length < 20) return null;

  let minLow20 = Infinity;
  const winStart = Math.max(0, bars.length - 20);
  for (let j = winStart; j < bars.length; j++) {
    const l = bars[j].low ?? bars[j].close!;
    if (l < minLow20) minLow20 = l;
  }

  const anchorOrAvwap = avwap.primaryAvwap ?? avwap.closePrice ?? null;
  const atr14 = computeEodAtr14(bars, asOfDate);
  if (anchorOrAvwap === null || !Number.isFinite(minLow20) || atr14 === null) {
    return null;
  }

  const multiplier = isWhipsawProne ? 1.5 : 1.0;
  const baseLevel = Math.min(anchorOrAvwap, minLow20);
  const floor = baseLevel - multiplier * atr14;
  return Number.isFinite(floor) && floor > 0 ? Number(floor.toFixed(2)) : null;
}

export function formatRiskPlanSnippet(params: {
  avwapProxy?: AvwapProxyMetrics | null;
  supportBuyGate?: AdvisorSupportBuyAssessment | null;
  history?: ReadonlyArray<DailyBhavRow> | null;
  asOfDate?: string;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
}): string {
  const avwap = params.avwapProxy;
  const gate = params.supportBuyGate;
  const history = params.history;
  const asOfDate = params.asOfDate ?? '2026-12-18';

  if (!avwap || avwap.status === 'QUARANTINED' || avwap.status === 'UNAVAILABLE' || avwap.primaryRetestState === 'QUARANTINED') {
    return ' | RiskPlan: QUARANTINED / UNAVAILABLE — no tranche sizing or analog credit';
  }

  const isWhipsaw = Boolean(gate?.whipsawProne);
  const floor = computeStructuralInvalidationFloor(history, asOfDate, avwap, isWhipsaw);
  const floorStr = floor !== null ? `₹${floor}` : 'UNAVAILABLE';

  const daysVal = typeof params.daysToResult === 'number' && Number.isFinite(params.daysToResult) ? params.daysToResult : null;
  if (params.hasUpcomingResult === true || (daysVal !== null && daysVal >= 0 && daysVal <= 7)) {
    const daysLabel = daysVal !== null ? `${daysVal}d` : 'DATE_UNAVAILABLE';
    return ` | RiskPlan: EVENT_RISK (daysToResult=${daysLabel}) — suppress 30/70 clean sizing | Invalidation Floor: ${floorStr}`;
  }

  const cap = gate?.confidenceCap ?? null;
  if (cap !== null || gate?.flags?.length) {
    const flagsLabel = gate?.flags?.join(', ') || 'CAPPED';
    return ` | RiskPlan: 2-bar hold / reduced size (capped: ${flagsLabel}) | Invalidation Floor: ${floorStr} (caps NOT raised)`;
  }

  return ` | RiskPlan: 30/70 split (30% 1-bar reclaim, 70% 2-bar hold) | Invalidation Floor: ${floorStr}`;
}

export function buildDeterministicAdvisorAnswer(
  context: AdvisorScannerContext,
  options: { hasGeminiKey: boolean; fallbackReason?: string | null }
): string {
  const headerNote = options.hasGeminiKey
    ? `Live AI synthesis is temporarily unavailable (${options.fallbackReason || 'upstream error'}). Showing verified deterministic advisor brief.`
    : 'Gemini AI advisor key is not configured on the server. Showing verified deterministic brief grounded in your local scanner data and episodic memory (set GEMINI_API_KEY in server environment secrets to enable conversational AI and optional live web search grounding).';

  const topPicksText =
    context.topRadarPicks.length > 0
      ? context.topRadarPicks
          .slice(0, 5)
          .map((p) => {
            const confText =
              p.cappedConfidenceScore !== undefined &&
              p.cappedConfidenceScore !== 'UNAVAILABLE' &&
              p.filingFlag === 'FILINGS_UNAVAILABLE'
                ? ` | Conf ${p.cappedConfidenceScore}% (capped: FILINGS_UNAVAILABLE)`
                : p.cappedConfidenceScore !== undefined &&
                    p.cappedConfidenceScore !== 'UNAVAILABLE' &&
                    p.supportBuyGate &&
                    p.supportBuyGate.confidenceCap !== null
                  ? ` | Conf ${p.cappedConfidenceScore}% (capped: ${p.supportBuyGate.flags.join(', ')})`
                  : '';
            const spikeFlag = p.unverifiedSpike ? ' | [UNVERIFIED SPIKE]' : '';
            const supportFlag =
              p.supportBuyGate?.whipsawProne
                ? ' | [WHIPSAW_PRONE: 2-bar hold / wider stop]'
                : p.supportBuyGate?.sampleFlag === 'LOW_SAMPLE'
                  ? ` | [LOW_SAMPLE n=${p.supportBuyGate.sampleSize ?? 0}]`
                  : '';
            const sa = p.spikeAnalogs;
            const analogText = sa
              ? ` | Spike Analogs: n=${sa.analogCount}${sa.sampleFlag === 'LOW_SAMPLE' ? ' [LOW_SAMPLE]' : ''}, Med 5D ${formatMetric(sa.medianForward5dPct, '%')}, Med MAE ${formatMetric(sa.medianMaePct, '%')}`
              : '';
            const avwapText = formatAvwapBriefSnippet(p.avwapProxy);
            const riskPlanText = formatRiskPlanSnippet({
              avwapProxy: p.avwapProxy,
              supportBuyGate: p.supportBuyGate,
              history: p.history,
              asOfDate: context.latestSessionDate,
              hasUpcomingResult: p.hasUpcomingResult,
              daysToResult: p.daysToResult,
            });
            const brainDiagText = formatBrainDiagnosticBriefSnippet(p.brainDiagnostic);
            return `- **${p.symbol}** (${p.setupType}, ${p.actionStance}): Close ${formatMetric(p.closePrice, '', '₹')} | EMA21 ${formatMetric(p.ema21, '', '₹')} | Deliv ${formatMetric(p.delivPer, '%')} | RVOL ${formatMetric(p.rvol, 'x')} | ROE ${formatMetric(p.roePct, '%')} | ROCE ${formatMetric(p.rocePct, '%')} | T1 ${formatMetric(p.target1, '', '₹')} | SL ${formatMetric(p.stopLoss, '', '₹')}${confText}${spikeFlag}${supportFlag}${avwapText}${analogText}${riskPlanText}${brainDiagText}`;
          })
          .join('\n')
      : '- No active Swing Radar setups available for this session.';

  const setupLines = Object.values(context.episodicMemory.setupStats)
    .map(
      (s) =>
        `- **${s.setupType}**: Observed ${s.totalObserved}, Triggered ${s.triggeredCount}, Evaluated ${s.evaluatedCount}, Win Rate ${s.winRatePct === null ? 'UNAVAILABLE' : `${s.winRatePct}%`}, Avg Return ${s.avgReturnPct === null ? 'UNAVAILABLE' : `${s.avgReturnPct}%`}`
    )
    .join('\n');

  const sectorLines =
    context.sectorRotation.sectors.length > 0
      ? context.sectorRotation.sectors
          .slice(0, 6)
          .map(
            (sec) =>
              `- **${sec.sector}**: ${formatMetric(sec.primaryChangePct, '%')}${sec.heavyweightDivergenceDamped ? ' (heavyweight-damped)' : ''} | Breadth ${formatMetric(sec.breadthPct, '%')} | Status ${sec.rotationLabel}`
          )
          .join('\n')
      : '- Sector rotation data is currently UNAVAILABLE.';

  const stockLines =
    context.requestedStocks.length > 0
      ? `\n\n### Requested Stock Snapshot [SCANNER DATA]\n` +
        context.requestedStocks
          .map((st) => {
            const fa = st.filingAssessment;
            const filingText = fa
              ? ` | Filing Verdict: ${fa.verdict}${fa.unverifiedSpike ? ' [UNVERIFIED SPIKE]' : ''}${fa.confidenceCap !== null ? ` (Conf Cap ${fa.confidenceCap}%)` : ''}`
              : '';
            const sg = st.supportBuyGate;
            const supportText = sg
              ? ` | Support Gate: ${sg.recommendedEntryRule}${sg.whipsawProne ? ' [WHIPSAW_PRONE]' : ''}${sg.sampleFlag === 'LOW_SAMPLE' ? ` [LOW_SAMPLE n=${sg.sampleSize ?? 0}]` : ''}`
              : '';
            const sa = st.spikeAnalogs;
            const analogText = sa
              ? ` | Spike Analogs: n=${sa.analogCount}${sa.sampleFlag === 'LOW_SAMPLE' ? ' [LOW_SAMPLE]' : ''}, Med 5D ${formatMetric(sa.medianForward5dPct, '%')}, Med MAE ${formatMetric(sa.medianMaePct, '%')}`
              : '';
            const avwapText = formatAvwapBriefSnippet(st.avwapProxy);
            const riskPlanText = formatRiskPlanSnippet({
              avwapProxy: st.avwapProxy,
              supportBuyGate: st.supportBuyGate,
              history: st.history,
              asOfDate: context.latestSessionDate,
              hasUpcomingResult: st.hasUpcomingResult,
              daysToResult: st.daysToResult,
            });
            const brainDiagText = formatBrainDiagnosticBriefSnippet(st.brainDiagnostic);
            return `- **${st.symbol}** (${st.sector}, ${st.latestDate}): Close ${formatMetric(st.closePrice, '', '₹')} | EMA21 ${formatMetric(st.ema21, '', '₹')} | Deliv ${formatMetric(st.delivPer, '%')} | ROE ${formatMetric(st.roePct, '%')} | ROCE ${formatMetric(st.rocePct, '%')} | D/E ${formatMetric(st.debtToEquity)} | News Risk: ${st.newsRiskAlert === 'UNAVAILABLE' ? 'UNAVAILABLE' : st.newsRiskAlert ? 'ALERT' : 'NONE'}${filingText}${supportText}${avwapText}${analogText}${riskPlanText}${brainDiagText}`;
          })
          .join('\n')
      : '';

  const filingsLine =
    context.announcementsMeta && context.announcementsMeta.nseAnnouncementsStatus !== 'OK'
      ? `\n- **Corporate Filings Status**: FILINGS_UNAVAILABLE (NSE: ${context.announcementsMeta.nseAnnouncementsStatus}, Scope: ${context.announcementsMeta.scope}, Confidence Cap: ${context.announcementsMeta.confidenceCapApplied ?? 55}% — missing filings are NOT treated as confirmed FADE_RISK)`
      : context.announcementsMeta
        ? `\n- **Corporate Filings Status**: ${context.announcementsMeta.filingsFlag} (NSE: ${context.announcementsMeta.nseAnnouncementsStatus}, Scope: ${context.announcementsMeta.scope})`
        : '';

  const shadowVerdicts = summarizeShadowVerdictsForAdvisor();
  const shadowVerdictSection =
    shadowVerdicts.length > 0
      ? `\n\n### Strategy Shadow Evaluation Memory [SHADOW GATE]\n` +
        shadowVerdicts
          .map(
            (v) =>
              `- **${v.strategyTag}** (${v.verdictStatus}${v.ruleStatus === 'MISSING_EXACT_RULES' ? ' | MISSING_EXACT_RULES' : ''}): sessions=${v.sessionsObserved}/${v.requiredSessions}, cap=${v.shadowConfidenceCap !== null ? `${v.shadowConfidenceCap}%` : 'NONE'}, win=${v.winRatePct ?? 'UNAVAILABLE'}% (Δ=${v.deltaWinVsBase ?? 'UNAVAILABLE'}pp), SL_HIT=${v.slHitPct ?? 'UNAVAILABLE'}% (Δ=${v.deltaSlVsBase ?? 'UNAVAILABLE'}pp)`
          )
          .join('\n')
      : '';

  const forecastLines = context.forecastContext
    ? context.forecastContext.forecasts.slice(0, 30).map((item) => `- ${item.symbol} ${item.horizon} sessions: ${item.probabilityPct}% P(CLOSE_ABOVE_BASELINE), 95% CI ${item.confidenceInterval95Pct ? `${item.confidenceInterval95Pct.lowerPct}-${item.confidenceInterval95Pct.upperPct}%` : 'UNAVAILABLE'}, ${item.sampleQuality}, lifecycle=${item.lifecycle}, sample n=${item.sampleCount}, symbols=${item.distinctSymbolCount}; resolved outcome=${item.resolvedOutcome ?? 'PENDING'}; evidence=${item.evidenceRefs.slice(0, 3).map((ref) => `${ref.source}/${ref.verification}/${ref.freshness}@${ref.sourceEventTimeUtc ?? 'TIME_UNAVAILABLE'}`).join('; ') || 'UNAVAILABLE'}; counter-evidence=${item.counterEvidence.slice(0, 2).join('; ') || 'UNAVAILABLE'}`).join('\n')
    : 'Forecast context: UNAVAILABLE.';
  const forecastSection = `\n\n### AIMI Forecast Context [DETERMINISTIC LEDGER]\nStatus: ${context.forecastContext?.status ?? 'UNAVAILABLE'}\n${forecastLines}\n${(context.forecastContext?.limitations ?? ['Forecast ledger context unavailable.']).map((item) => `- Limitation: ${item}`).join('\n')}`;

  return `${headerNote}${forecastSection}

### Market Regime & Radar [SCANNER DATA]
- **Latest Session**: ${context.latestSessionDate}
- **Regime Verdict**: ${context.marketRegime}
- **Sector Feed Mode**: ${context.sectorRotation.source} (${context.sectorRotation.asOf})${filingsLine}

### Top Swing Radar Setups [SCANNER DATA]
${topPicksText}${stockLines}

### Sector Rotation (Heavyweight-Damped) [SCANNER DATA]
${sectorLines}

### 21-Session Logbook & Episodic Memory [LOGBOOK MEMORY]
- **Window**: ${context.logbookSummary.windowStartDate} to ${context.logbookSummary.windowEndDate} (${context.logbookSummary.totalObservations21d} observations)
- **Overall Win Rate**: ${formatMetric(context.episodicMemory.overallWinRatePct, '%')} (evaluated n=${context.episodicMemory.totalLogbookEntriesAnalyzed > 0 ? Object.values(context.episodicMemory.setupStats).reduce((acc, s) => acc + s.evaluatedCount, 0) : 0})
${setupLines}${shadowVerdictSection}

### Key Disciplined Lessons [LOGBOOK MEMORY]
${context.episodicMemory.keyLessons.map((l) => `- ${l}`).join('\n')}

*Decision-support research only — no trades are auto-executed.*`;
}

export async function handleAdvisorChat(
  req: AdvisorChatRequest,
  deps?: HandleAdvisorChatDeps
): Promise<AdvisorChatResponse> {
  const userPrompt = req.prompt?.trim() || 'Aaj ke top setups aur sector rotation overview dijiye.';
  const contextBuilder = deps?.contextBuilder ?? gatherScannerContextPayload;
  const scannerData = await contextBuilder(userPrompt, req.symbol);

  const recentSlHitsCount = Object.values(scannerData.episodicMemory?.setupStats ?? {}).reduce(
    (acc, s) => acc + (typeof s.slHitCount === 'number' && Number.isFinite(s.slHitCount) ? s.slHitCount : 0),
    0
  );
  const filingsMetaUnavailable =
    scannerData.announcementsMeta?.nseAnnouncementsStatus !== undefined &&
    scannerData.announcementsMeta.nseAnnouncementsStatus !== 'OK';

  const toFiniteNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  for (const p of scannerData.topRadarPicks) {
    p.brainDiagnostic =
      p.brainDiagnostic ??
      evaluateBrainDiagnostics({
        symbol: p.symbol,
        asOfDate: scannerData.latestSessionDate,
        history: p.history,
        closePrice: toFiniteNum(p.closePrice),
        ema21: toFiniteNum(p.ema21),
        ema44: toFiniteNum(p.ema44),
        rvol: toFiniteNum(p.rvol),
        avwapProxy: p.avwapProxy,
        supportBehavior: p.supportBehavior,
        whipsawProne: p.supportBuyGate?.whipsawProne,
        unverifiedSpike: p.unverifiedSpike,
        filingsUnavailable: filingsMetaUnavailable || p.filingFlag === 'FILINGS_UNAVAILABLE',
        existingConfidenceCap: p.supportBuyGate?.confidenceCap ?? null,
        hasUpcomingResult: p.hasUpcomingResult,
        daysToResult: p.daysToResult,
        quarantined: p.actionStance === 'QUARANTINED' || p.avwapProxy?.status === 'QUARANTINED',
        recentSlHitsCount,
        userPrompt,
        displayLabel: p.displayLabel,
        isFno: p.isFno,
        universePitStatus: p.universePitStatus,
        setupType: p.setupType !== 'UNAVAILABLE' ? p.setupType : null,
        ema44Retest: p.ema44Retest,
        sectorQuadrant: p.sectorQuadrant,
        sectorQuadrantWeekly: p.sectorQuadrantWeekly,
        catalystTag: p.catalystTag,
        fomoExtendedAbove6Pct: p.fomoExtendedAbove6Pct,
      });
  }
  for (const st of scannerData.requestedStocks) {
    st.brainDiagnostic =
      st.brainDiagnostic ??
      evaluateBrainDiagnostics({
        symbol: st.symbol,
        asOfDate: scannerData.latestSessionDate,
        history: st.history,
        closePrice: toFiniteNum(st.closePrice),
        ema21: toFiniteNum(st.ema21),
        ema44: toFiniteNum(st.ema44),
        rvol: toFiniteNum(st.rvol),
        avwapProxy: st.avwapProxy,
        supportBehavior: st.supportBehavior,
        whipsawProne: st.supportBuyGate?.whipsawProne,
        unverifiedSpike: st.filingAssessment?.unverifiedSpike,
        filingsUnavailable: filingsMetaUnavailable || st.filingAssessment?.filingFlag === 'FILINGS_UNAVAILABLE',
        existingConfidenceCap: st.supportBuyGate?.confidenceCap ?? st.filingAssessment?.confidenceCap ?? null,
        hasUpcomingResult: st.hasUpcomingResult,
        daysToResult: st.daysToResult,
        quarantined: st.swingTier === 'QUARANTINED' || st.avwapProxy?.status === 'QUARANTINED',
        recentSlHitsCount,
        userPrompt,
        displayLabel: st.displayLabel,
        isFno: st.isFno,
        universePitStatus: st.universePitStatus,
        ema44Retest: st.ema44Retest,
        sectorQuadrant: st.sectorQuadrant,
        sectorQuadrantWeekly: st.sectorQuadrantWeekly,
        catalystTag: st.catalystTag,
        fomoExtendedAbove6Pct: st.fomoExtendedAbove6Pct,
      });
  }
  const brainDiagnostics: BrainDiagnosticSignal[] = [
    ...scannerData.requestedStocks.slice(0, 3).map((s) => s.brainDiagnostic!),
    ...scannerData.topRadarPicks
      .slice(0, 6)
      .filter((p) => !scannerData.requestedStocks.some((r) => r.symbol === p.symbol))
      .map((p) => p.brainDiagnostic!),
  ];

  const rawApiKey = deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY;
  const hasGeminiKey = Boolean(rawApiKey?.trim());
  const ai = deps?.geminiClientFactory
    ? hasGeminiKey
      ? deps.geminiClientFactory(rawApiKey!.trim())
      : null
    : getAdvisorGeminiClient(rawApiKey);

  const baseCitations: AdvisorCitationBadge[] = ['SCANNER_DATA', 'LOGBOOK_MEMORY'];

  if (!ai) {
    return {
      answer: buildDeterministicAdvisorAnswer(scannerData, { hasGeminiKey: false }),
      sourceMode: 'DETERMINISTIC_FALLBACK',
      citations: baseCitations,
      groundingSources: [],
      webSearchQueries: [],
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: false,
      webGroundingRequested: Boolean(req.useWebGrounding),
      webGroundingUsed: false,
      fallbackReason: 'GEMINI_API_KEY is not configured in server environment secrets.',
      model: ADVISOR_MODEL,
      brainDiagnostics,
    };
  }

  const systemInstruction = `You are a disciplined quantitative trading research advisor for Indian equities (NSE/BSE) inside the NSE V8 Swing Radar workstation.
Rules:
1. Ground EVERY number (price, EMA21, EMA44, delivery %, RVOL, ROE, ROCE, D/E, T1, T2, SL, win rates) strictly in the supplied [SCANNER DATA] and [LOGBOOK MEMORY] JSON.
2. ZERO FABRICATION: If a metric is "UNAVAILABLE" or absent, state "UNAVAILABLE" explicitly. Never guess, round into invented targets, or fill missing values.
3. Explicitly tag factual blocks using [SCANNER DATA], [LOGBOOK MEMORY], and (only when live web search returns context) [LIVE WEB].
4. Never auto-execute trades or promise guaranteed returns. Highlight the 09:15-09:45 IST opening noise guard, stop-loss discipline, and news red-flags where relevant.
5. Respond in clear Hinglish or English matching the user's question.
6. When NSE Corporate Filings status is UNAVAILABLE or CIRCUIT_OPEN, explicitly report FILINGS_UNAVAILABLE, apply the supplied confidence cap, and flag high-RVOL/price moves as unverified spikes — NEVER treat missing filings data as a confirmed FADE_RISK.
7. Respect supportBuyGate: for WHIPSAW_PRONE names recommend a 2-bar hold and wider structural stop beyond historical pullback depth instead of blind 1% stop-outs, and cap/downgrade confidence on LOW_SAMPLE or unverified/no-catalyst spikes.
8. When avwapProxy is present, surface it explicitly as EOD_TYPICAL_PRICE_AVWAP_PROXY (never tick/intraday VWAP) for structural context and invalidation anchoring only — NEVER use it to override WHIPSAW_PRONE (55%), LOW_SAMPLE (60%), FILINGS_UNAVAILABLE (55%), or UNVERIFIED_SPIKE (50%) confidence caps. If avwapProxy.status is QUARANTINED, state QUARANTINED with zero analog credit.
9. Adhere strictly to the generated RiskPlan: for clean RETEST_RECLAIM setups apply 30/70 tranche split (30% 1-bar, 70% 2-bar hold) with ATR invalidation floor; for capped setups apply 2-bar hold / reduced size while strictly preserving existing confidence caps (WHIPSAW_PRONE 55%, LOW_SAMPLE 60%, FILINGS_UNAVAILABLE 55%/65%, UNVERIFIED_SPIKE 50%). If QUARANTINED, emit QUARANTINED / UNAVAILABLE — no tranche sizing or analog credit.
10. Forecast figures, horizon, lifecycle, sample quality, confidence intervals and evidence refs MUST be copied exactly from [AIMI FORECAST CONTEXT]. Never calculate, interpolate or invent a probability. LOW_SAMPLE must be explicitly qualified. Forecast target is P(CLOSE_ABOVE_BASELINE) after N validated EQ sessions, NOT a trading return, benchmark outperformance or trade-profit probability. Linked events are associations only and do NOT prove cause. Calibration metrics are descriptive, not proof of calibration. If context status is UNAVAILABLE/PARTIAL, state that limitation.
11. Surface brainDiagnostic telemetry (structureState, divergenceState, trapFlags, emotionProxy, observationVerdict) using one compact line per stock: BrainDiag[<SYM>]: flow=<STATE> div=<NONE|REG_BULL|HID_BULL|BOTH> traps=<FLAGS|none> emotion=<TAGS> cap=<CAP|NONE>. Flag FOMO_CHASE, CHOP_WHIPSAW, and STREAK_TILT; explicitly block Martingale / 5x loss-streak scaling; never invent win-rate boosts for RSI Divergence (cite strategyShadowVerdicts only); mark strategies lacking exact rules MISSING_EXACT_RULES; and treat SHADOW_UNVERIFIED heuristics as <= 50% capped until 30-session PIT walk-forward proof completes.`;

  const priorTurns = Array.isArray(req.history)
    ? req.history
        .filter(
          (t) =>
            t &&
            (t.role === 'user' || t.role === 'model') &&
            typeof t.text === 'string' &&
            t.text.trim().length > 0
        )
        .slice(-6)
        .map((t) => ({
          type: t.role === 'user' ? 'user_input' : 'model_output',
          content: [{ type: 'text', text: t.text.trim().slice(0, 2500) }],
        }))
    : [];

  const compactPromptContext = {
    latestSessionDate: scannerData.latestSessionDate,
    marketRegime: scannerData.marketRegime,
    announcementsMeta: scannerData.announcementsMeta ?? {
      nseAnnouncementsStatus: 'UNAVAILABLE',
      filingsFlag: 'FILINGS_UNAVAILABLE',
      lastFetchedAt: 'UNAVAILABLE',
      scope: 'SHORTLIST_ONLY',
      confidenceCapApplied: 55,
    },
    brainDiagLines: brainDiagnostics.map((d) => formatBrainDiagLine(d)).filter(Boolean),
    strategyShadowVerdicts: summarizeShadowVerdictsForAdvisor(),
    topRadarPicks: scannerData.topRadarPicks.slice(0, 6).map(({ history, ...rest }) => ({
      ...rest,
      riskPlan: formatRiskPlanSnippet({
        avwapProxy: rest.avwapProxy,
        supportBuyGate: rest.supportBuyGate,
        history,
        asOfDate: scannerData.latestSessionDate,
        hasUpcomingResult: rest.hasUpcomingResult,
        daysToResult: rest.daysToResult,
      }).replace(/^ \| /, ''),
    })),
    requestedStocks: scannerData.requestedStocks.slice(0, 3).map(({ history, ...rest }) => ({
      ...rest,
      riskPlan: formatRiskPlanSnippet({
        avwapProxy: rest.avwapProxy,
        supportBuyGate: rest.supportBuyGate,
        history,
        asOfDate: scannerData.latestSessionDate,
        hasUpcomingResult: rest.hasUpcomingResult,
        daysToResult: rest.daysToResult,
      }).replace(/^ \| /, ''),
    })),
    sectorRotation: {
      source: scannerData.sectorRotation.source,
      asOf: scannerData.sectorRotation.asOf,
      sectors: scannerData.sectorRotation.sectors.slice(0, 8),
    },
    logbookSummary: scannerData.logbookSummary,
    episodicMemory: {
      overallWinRatePct: scannerData.episodicMemory.overallWinRatePct,
      overallAvgReturnPct: scannerData.episodicMemory.overallAvgReturnPct,
      setupStats: Object.fromEntries(
        Object.entries(scannerData.episodicMemory.setupStats).map(([k, s]) => [
          k,
          {
            obs: s.totalObserved,
            trig: s.triggeredCount,
            eval: s.evaluatedCount,
            winRatePct: valOrUnavailable(s.winRatePct),
            avgRetPct: valOrUnavailable(s.avgReturnPct),
            t1: s.t1HitCount,
            t2: s.t2HitCount,
            sl: s.slHitCount,
          },
        ])
      ),
      topSectors: scannerData.episodicMemory.topSectors.slice(0, 4),
      newsRedFlags: scannerData.episodicMemory.newsRedFlags.slice(0, 3).map((r) => ({
        pattern: r.pattern,
        count: r.count,
        example: r.examples[0] ?? 'UNAVAILABLE',
      })),
      keyLessons: scannerData.episodicMemory.keyLessons.slice(0, 4),
    },
    recentBulkDeals: scannerData.recentBulkDeals.slice(0, 5),
    unavailableFields: scannerData.unavailableFields.slice(0, 12),
  };

  const contextMessage = `[SCANNER DATA & LOGBOOK MEMORY]:
${JSON.stringify(compactPromptContext)}

[AIMI FORECAST CONTEXT]:
${JSON.stringify(scannerData.forecastContext ?? { status: 'UNAVAILABLE', forecasts: [], calibration: [], limitations: ['Forecast context unavailable.'] })}

User Question: ${userPrompt}`;

  try {
    const useWeb = Boolean(req.useWebGrounding);
    const timeoutMs = deps?.timeoutMs ?? (useWeb ? ADVISOR_WEB_TIMEOUT_MS : ADVISOR_TIMEOUT_MS);
    const interaction = await withTimeout(
      (signal) =>
        ai.interactions.create(
          {
            model: ADVISOR_MODEL,
            input: [
              ...priorTurns,
              {
                type: 'user_input',
                content: [{ type: 'text', text: contextMessage }],
              },
            ],
            system_instruction: systemInstruction,
            generation_config: { thinking_level: 'minimal' },
            tools: useWeb ? [{ type: 'google_search' }] : undefined,
            store: false,
          },
          { timeout_ms: timeoutMs, fetchOptions: { signal } }
        ),
      timeoutMs,
      useWeb ? 'Gemini web-grounded advisor' : 'Gemini advisor'
    );

    const answer = interaction.output_text?.trim();
    if (!answer) {
      throw new Error('Gemini advisor returned an empty response.');
    }

    const { groundingSources, webSearchQueries } = useWeb
      ? extractInteractionGroundingSources(interaction)
      : { groundingSources: [], webSearchQueries: [] };

    const citations: AdvisorCitationBadge[] = [...baseCitations];
    if (useWeb && groundingSources.length > 0) {
      citations.push('LIVE_WEB');
    }

    return {
      answer,
      sourceMode: 'GEMINI_AI',
      citations,
      groundingSources,
      webSearchQueries,
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: true,
      webGroundingRequested: useWeb,
      webGroundingUsed: useWeb && groundingSources.length > 0,
      fallbackReason: null,
      model: ADVISOR_MODEL,
      brainDiagnostics,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      answer: buildDeterministicAdvisorAnswer(scannerData, {
        hasGeminiKey: true,
        fallbackReason: errorMsg,
      }),
      sourceMode: 'DETERMINISTIC_FALLBACK',
      citations: baseCitations,
      groundingSources: [],
      webSearchQueries: [],
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: true,
      webGroundingRequested: Boolean(req.useWebGrounding),
      webGroundingUsed: false,
      fallbackReason: errorMsg,
      model: ADVISOR_MODEL,
      brainDiagnostics,
    };
  }
}
