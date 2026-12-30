import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  Building2,
  Compass,
  FlaskConical,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe, isValidBrainBriefResponse } from '../utils/safeJsonFetch';
import { canStartBrainSync } from '../utils/brainUiGuards';
import { BrainMemoryBadge } from './BrainMemoryBadge';
import { BrokerReportPasteCard } from './BrokerReportPasteCard';
import { PatternMemoryClusterCard } from './PatternMemoryClusterCard';

interface BrainAnomaly {
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  sourceDesk: string;
  title: string;
  detail: string;
}

interface RadarLogbookDeskSnapshot {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  totalObservations21d: number;
  observingCount: number;
  triggeredCount: number;
  newTransitionsTodayCount: number;
  newTransitionSymbols: string[];
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  missedExpiredCount: number;
  invalidatedCount: number;
  triggeredWinRatePct: number | null;
  avgTriggeredReturnPct: number | null;
  findings: string[];
}

interface InstitutionalDeskSnapshot {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  footprintAsOfDate: string | null;
  footprintTotalAnalyzed: number | null;
  earlyAccumulationCount: number | null;
  confirmedSwingCount: number | null;
  distributionTrapCount: number | null;
  selectedFinalCount: number | null;
  officialFundamentalsCount: number;
  secondaryFundamentalsCount: number;
  unverifiedFundamentalsCount: number;
  bulkDealProvenance: string;
  bulkDealCount30d: number;
  bulkDealVerifiedCount30d?: number;
  bulkDealUnverifiedCount30d?: number;
  bulkDealTotal30d?: number;
  bulkDealIsTruncated?: boolean;
  bulkBuyValueCr: number | null;
  bulkSellValueCr: number | null;
  fiiDiiStatus: string;
  fiiDiiFetchedAtUtc?: string | null;
  fiiNetCr: number | null;
  diiNetCr: number | null;
  anomalies: string[];
  findings: string[];
}

interface SetupBreakoutPattern {
  setupType: string;
  totalObserved: number;
  triggeredCount: number;
  holdingCount: number;
  t1OrT2HitCount: number;
  slHitCount: number;
  invalidatedCount: number;
  openMtmLossCount?: number;
  holdRatePct: number | null;
  failureRatePct: number | null;
  avgReturnPct: number | null;
  failureSpike: boolean;
}

interface VolatilityBreakoutDeskSnapshot {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  overallHoldRatePct: number | null;
  overallFailureRatePct: number | null;
  openMtmLossCount?: number;
  breakoutFailureSpike: boolean;
  setupPatterns: Record<string, SetupBreakoutPattern>;
  failureWatch: string[];
  findings: string[];
}

interface SectorWatchEntry {
  sector: string;
  primaryChangePct: number | null;
  heavyweightDivergenceDamped: boolean;
  breadthPct: number | null;
  rotationStatus: string;
}

interface SectorWatchDeskSnapshot {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  feedSource: 'LIVE_DAMPED' | 'EOD_FALLBACK' | 'UNAVAILABLE';
  feedAsOf: string | null;
  heavyweightDampedCount: number;
  dampedSectors: string[];
  topSectors: SectorWatchEntry[];
  laggingSectors: SectorWatchEntry[];
  announcementCoverageStatus: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';
  announcementRiskCount: number | null;
  announcementRedFlags: Array<{
    symbol: string;
    headline: string;
    publishedAtUtc: string | null;
    source: string;
    sourceUrl?: string | null;
    sourceVerification?: 'OFFICIAL_PRIMARY' | 'UNVERIFIED';
    verified?: boolean;
  }>;
  findings: string[];
}

export type StrategyDiscoveryHypothesisStatus =
  | 'SHADOW_TESTING'
  | 'INSUFFICIENT_DATA'
  | 'CANDIDATE_READY';

interface ProposedStrategy {
  id: string;
  name: string;
  ruleSummary: string;
  sampleSize: number;
  resolvedSampleSize?: number;
  winRatePct: number | null;
  status: StrategyDiscoveryHypothesisStatus;
  matchingSymbols?: string[];
  rationale: string;
}

interface StrategyDiscoveryDeskSnapshot {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  activated: boolean;
  activationReasons: string[];
  marketRegime: string;
  primarySetupSignalCount: number;
  primaryFailureRatePct: number | null;
  proposedStrategies: ProposedStrategy[];
  findings: string[];
}

interface BrainForecastItem {
  forecastId: string;
  symbol: string;
  horizon: 1 | 3 | 5 | 10 | 20;
  target: 'CLOSE_ABOVE_BASELINE';
  probabilityPct: number;
  confidenceInterval95Pct: { lowerPct: number; upperPct: number } | null;
  effectiveSampleSize: number | null;
  sampleCount: number;
  distinctSymbolCount: number;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  modelId: string;
  modelVersion: string;
  issuedAtUtc: string;
  asOfSessionDate: string;
  lifecycle: 'ISSUED' | 'RESOLVED' | 'INVALIDATED' | 'SUPERSEDED';
  resolvedOutcome: 0 | 1 | null;
  resolvedAtUtc: string | null;
  exitSessionDate: string | null;
  evidenceRefs: Array<{
    refType: 'AGENT_EVENT' | 'SCANNER_SNAPSHOT' | 'MARKET_BENCHMARK' | 'CORPORATE_FILING' | 'OTHER';
    refId: string;
    source: string;
    sourceEventTimeUtc: string | null;
    observedAtUtc: string;
    ingestedAtUtc?: string;
    casebookLinkedAtUtc?: string;
    sourceUrl: string | null;
    contentHash: string | null;
    verification: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED' | 'NOT_APPLICABLE';
    freshness: 'FRESH' | 'STALE' | 'UNAVAILABLE';
  }>;
  limitations: string[];
  counterEvidence: string[];
  invalidationConditions: string[];
}

interface BrainForecastCalibration {
  horizon: 1 | 3 | 5 | 10 | 20;
  modelId: string;
  modelVersion: string;
  resolvedCount: number;
  distinctSymbolCount: number;
  independentResolvedCount: number;
  overlappingForecastCount: number;
  expectedCalibrationErrorPct: number | null;
  brierScore: number | null;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  bins: Array<{
    binStartPct: number;
    binEndPct: number;
    forecastCount: number;
    distinctSymbolCount: number;
    meanPredictedPct: number | null;
    observedPositiveRatePct: number | null;
    observedPositiveRate95Pct: { lowerPct: number; upperPct: number } | null;
  }>;
}

interface BrainForecastContext {
  schemaVersion: 1;
  status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';
  generatedAtUtc: string;
  asOfCutoffUtc: string;
  requestedSymbols: string[];
  forecasts: BrainForecastItem[];
  calibration: BrainForecastCalibration[];
  truncated: boolean;
  limitations: string[];
}

interface BrainBriefResponse {
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  marketRegime: string;
  previousMarketRegime: string | null;
  regimeShifted: boolean;
  synthesisMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  executiveBrief: string;
  hasGeminiKey: boolean;
  geminiSynthesis?: { attempted: boolean; status: 'SUCCEEDED' | 'FAILED' | 'EMPTY_RESPONSE' | 'NO_API_KEY' | 'SKIPPED_RISK_WATCH' | 'INPUTS_UNAVAILABLE'; failureReason: string | null };
  feedHealth?: {
    announcements: { status: 'OK' | 'PARTIAL' | 'UNAVAILABLE'; fetchedAtUtc: string | null; error: string | null };
    macroNews: { status: 'OK' | 'PARTIAL' | 'STALE' | 'UNAVAILABLE'; fetchedAtUtc: string | null; ageMinutes: number | null; error: string | null };
    sectorRotation?: { status: 'OK' | 'STALE' | 'UNAVAILABLE'; fetchedAtUtc: string | null; error: string | null };
    casebook?: { status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE'; itemCount: number; excludedCount: number };
    catalystSidecar: { status: string; itemCount: number; warningsCount: number; errors: string[] };
  };
  telegramDigestSent: boolean;
  telegramDedupPersistenceStatus?: string;
  lastTelegramDigestSessionDate: string | null;
  anomalies: BrainAnomaly[];
  forecastContext?: BrainForecastContext | null;
  macroNewsEvidence?: Array<{ evidenceId: string; title: string; source: string; sourceUrl: string | null; publishedAtUtc: string; category: string; horizon: string; sentiment: string; freshnessStatus: string; positiveSectors: string[]; negativeSectors: string[] }>;
  cycleType?: 'MORNING' | 'EOD' | 'RISK_REFRESH';
  reportWindowStartUtc?: string | null;
  reportWindowEndUtc?: string | null;
  lastFullReportUpdatedUtc?: string | null;
  eventCasebookEvidence?: {
    status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE'; asOfCutoffUtc: string; excludedCount: number;
    items: Array<{ eventId: string; eventType: string; source: string; sourceVerification: string; eventTimeUtc: string; observedAtUtc: string; ingestedAtUtc: string | null; casebookLinkedAtUtc: string | null; symbols: string[]; sectors: string[]; headline: string | null; sourceUrl: string | null; impactDirection: string; impactDirectionReason: string | null; verificationReason: string | null; macroFreshnessStatus: string | null }>;
  };
  sectorRotationSidecar?: {
    topCatalystDrivers: Array<{
      symbol: string; sector: string | null; category: string; weight: number; publishedAt: string; headline: string;
      source?: string; sourceUrl?: string | null; publishedAtUtc?: string | null; sourceVerification?: string;
    }>;
  } | null;
  shortlistDebate?: {
    readOnly: true;
    asOfDate: string | null;
    maxItemsCap: number;
    candidatePoolCount: number;
    evaluatedCount: number;
    items: Array<{
      symbol: string;
      displayLabel: string | null;
      asOfDate: string | null;
      horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
      pitStatus: 'PIT_VALID' | 'PIT_FILTERED_PARTIAL' | 'DATE_UNAVAILABLE';
      evidenceStatus: 'COMPLETE' | 'INSUFFICIENT_EVIDENCE';
      abstentionReason: string | null;
      bullCase: string;
      bearCase: string;
      filingEvidence?: Array<{ headline: string; publishedAtUtc: string | null; source: string | null; exchange: string | null; sourceUrl: string | null; sourceVerification: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED' }>;
      invalidatingTrigger: string;
      invalidatingPriceFloor: number | null;
      verdict: 'PROCEED_CAUTIOUS' | 'SHADOW_ONLY' | 'NO_TRADE_WAIT';
      shadowGuard: {
        observationStatus: 'SHADOW_UNVERIFIED';
        capPct: number;
        autoBoostBlocked: true;
      };
      brokerShadowIsolated: {
        brokerHouse: string;
        brokerRating: string;
        brokerTarget12m: number | null;
        reportDate: string;
        sourceUrl?: string | null;
        publishedAtUtc?: string | null;
        horizon: '12M_BROKER_SHADOW';
        verified: false;
        overwroteSwingLevels: false;
      } | null;
    }>;
  } | null;
  departments: {
    radarLogbookDesk: RadarLogbookDeskSnapshot | null;
    institutionalDesk: InstitutionalDeskSnapshot | null;
    volatilityBreakoutDesk: VolatilityBreakoutDeskSnapshot | null;
    sectorWatchDesk: SectorWatchDeskSnapshot | null;
    strategyDiscoveryDesk?: StrategyDiscoveryDeskSnapshot | null;
  };
}

function fmtPct(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value}%` : 'UNAVAILABLE';
}

function fmtCr(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `₹${value} Cr` : 'UNAVAILABLE';
}

export const BrainDepartmentsPanel: React.FC = () => {
  const [brief, setBrief] = useState<BrainBriefResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('');

  const loadBrief = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/brain/brief', {
        signal: AbortSignal.timeout(15000),
      });
      const data: unknown = await parseJsonResponseSafe<unknown>(res);
      if (!res.ok) {
        const code = data && typeof data === 'object' && 'error' in data
          ? String((data as { error?: unknown }).error ?? '')
          : '';
        if (res.status === 503 && code === 'BRAIN_BRIEF_CACHE_RECOVERY_REQUIRED') {
          throw new Error('Brain Brief cache recovery is required. The saved report could not be read; it is not being treated as a new or empty report.');
        }
        throw new Error('Brain Brief could not be loaded (' + res.status + ').');
      }
      if (!isValidBrainBriefResponse(data)) throw new Error('Invalid Brain Brief response: required departments payload is missing or malformed.');
      setBrief(data as BrainBriefResponse);
    } catch (err) {
      setError((err as Error).message || 'Failed to load cached AI Brain brief.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBrief();
  }, []);

  const handleRunSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      const req = buildAdminRefreshRequest('/api/brain/run', true);
      const fetcher = req.useAdminAuth ? authFetch : fetch;
      const res = await fetcher(req.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({ force: true }),
      });
      if (res.status === 401) {
        throw new Error('Admin unlock required to force-refresh the EOD Brain Sync.');
      }
      const data: unknown = await parseJsonResponseSafe<unknown>(res);
      if (!isValidBrainBriefResponse(data)) throw new Error('Invalid Brain Brief response: required departments payload is missing or malformed.');
      setBrief(data as BrainBriefResponse);
    } catch (err) {
      setError((err as Error).message || 'Failed to execute EOD Brain Sync.');
    } finally {
      setSyncing(false);
    }
  };

  const radar = brief?.departments.radarLogbookDesk ?? null;
  const inst = brief?.departments.institutionalDesk ?? null;
  const vol = brief?.departments.volatilityBreakoutDesk ?? null;
  const sec = brief?.departments.sectorWatchDesk ?? null;
  const strat = brief?.departments.strategyDiscoveryDesk ?? null;

  const previewSymbol =
    selectedSymbol ||
    radar?.newTransitionSymbols?.[0] ||
    strat?.proposedStrategies?.find(
      (s) => Array.isArray(s.matchingSymbols) && s.matchingSymbols.length > 0
    )?.matchingSymbols?.[0] ||
    sec?.announcementRedFlags?.[0]?.symbol ||
    '';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Brain className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Silent Multi-Department AI Brain
            </h2>
            <p className="text-xs text-slate-500">
              Idempotent daily desk coordinator observing logbook transitions, institutional provenance, breakout failures, and damped sector rotation.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleRunSync()}
          disabled={!canStartBrainSync(loading, syncing)}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Running Sync...' : 'Run EOD Brain Sync'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {loading && !brief ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 shadow-sm">
          Loading cached AI Brain brief...
        </div>
      ) : (
        <>
          {/* Executive Brief Card */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                  Last Session: {brief?.lastProcessedSessionDate ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                  Regime: {brief?.marketRegime ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                  {brief?.synthesisMode === 'GEMINI_AI'
                    ? 'Gemini Summary'
                    : 'Deterministic Brief'}
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                Telegram Digest (this session): {brief?.telegramDigestSent ? 'SENT' : 'NOT SENT'}
                {brief?.lastTelegramDigestSessionDate ? ` · ${brief.lastTelegramDigestSessionDate}` : ''}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-500">
              <span>Brain updated: {brief?.lastUpdatedUtc || 'UNAVAILABLE'} · Window {brief?.reportWindowStartUtc ?? 'N/A'} → {brief?.reportWindowEndUtc ?? 'N/A'}</span>
              <span>Announcements: {brief?.feedHealth?.announcements.status ?? 'UNAVAILABLE'}</span>
              <span>Macro News: {brief?.feedHealth?.macroNews.status ?? 'UNAVAILABLE'}{brief?.feedHealth?.macroNews.ageMinutes != null ? ' · ' + brief.feedHealth.macroNews.ageMinutes + 'm' : ''}</span>
              <span>Sector Rotation: {brief?.feedHealth?.sectorRotation?.status ?? 'UNAVAILABLE'}</span>
              <span>Event Casebook: {brief?.feedHealth?.casebook?.status ?? brief?.eventCasebookEvidence?.status ?? 'UNAVAILABLE'} · n={brief?.feedHealth?.casebook?.itemCount ?? brief?.eventCasebookEvidence?.items.length ?? 0} · excluded={brief?.feedHealth?.casebook?.excludedCount ?? brief?.eventCasebookEvidence?.excludedCount ?? 0}</span>
              <span>Catalyst: {brief?.feedHealth?.catalystSidecar.status ?? 'UNAVAILABLE'} · n={brief?.feedHealth?.catalystSidecar.itemCount ?? 0}</span>
              <span>Gemini: {brief?.geminiSynthesis?.status ?? 'NOT_RECORDED'}</span>
              <span>Telegram dedup: {brief?.telegramDedupPersistenceStatus ?? 'NOT_ATTEMPTED'}</span>
              {brief?.feedHealth?.announcements.error && <span className="text-amber-700">Announcements warning: {brief.feedHealth.announcements.error}</span>}
              {brief?.feedHealth?.macroNews.error && <span className="text-amber-700">Macro warning: {brief.feedHealth.macroNews.error}</span>}
              {brief?.feedHealth?.sectorRotation?.error && <span className="text-amber-700">Sector warning: {brief.feedHealth.sectorRotation.error}</span>}
              {(brief?.feedHealth?.catalystSidecar.errors ?? []).map((error, idx) => <span key={idx} className="text-amber-700">Catalyst warning: {error}</span>)}
              <span>Radar: {brief?.departments.radarLogbookDesk?.lastUpdatedUtc || 'UNAVAILABLE'}</span>
              <span>Institutional: {brief?.departments.institutionalDesk?.lastUpdatedUtc || 'UNAVAILABLE'}</span>
              <span>Volatility: {brief?.departments.volatilityBreakoutDesk?.lastUpdatedUtc || 'UNAVAILABLE'}</span>
              <span>Sector: {brief?.departments.sectorWatchDesk?.lastUpdatedUtc || 'UNAVAILABLE'}</span>
              <span>Strategy: {brief?.departments.strategyDiscoveryDesk?.lastUpdatedUtc || 'UNAVAILABLE'}</span>
            </div>

            <p className="text-sm leading-relaxed text-slate-800">
              {brief?.executiveBrief || 'UNAVAILABLE'}
            </p>
            {brief?.telegramDedupPersistenceStatus === 'SENT_BUT_DEDUP_UNPERSISTED' && (
              <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-900">Telegram sent, but duplicate-prevention state was not persisted; a restart may resend this digest.</p>
            )}
            {brief?.geminiSynthesis?.failureReason && (
              <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-900">Gemini fallback: {brief.geminiSynthesis.failureReason}</p>
            )}
            {brief?.feedHealth?.catalystSidecar.errors?.length ? (
              <p className="text-[10px] text-amber-800">Catalyst feed warnings: {brief.feedHealth.catalystSidecar.errors.join('; ')}</p>
            ) : null}

            {brief && brief.anomalies.length > 0 && (
              <div className="grid grid-cols-1 gap-2 border-t border-slate-200 pt-3 md:grid-cols-2">
                {brief.anomalies.map((anomaly, idx) => (
                  <div
                    key={`${anomaly.sourceDesk}-${idx}`}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      anomaly.severity === 'HIGH'
                        ? 'border-rose-200 bg-rose-50 text-rose-900'
                        : anomaly.severity === 'MEDIUM'
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-cyan-200 bg-cyan-50 text-cyan-900'
                    }`}
                  >
                    <div className="font-bold">
                      [{anomaly.severity}] {anomaly.title}
                    </div>
                    <div className="mt-0.5 text-[11px]">{anomaly.detail}</div>
                  </div>
                ))}
              </div>
            )}

            {brief && (
              <div className="border-t border-slate-200 pt-3">
                <PatternMemoryClusterCard />
              </div>
            )}

            {brief && (
              <div className="border-t border-slate-200 pt-2.5">
                <BrainMemoryBadge symbol={previewSymbol} brief={brief} />
              </div>
            )}

            {brief?.shortlistDebate && brief.shortlistDebate.items.length > 0 && (
              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                    <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                    <span>
                      Top-{brief.shortlistDebate.items.length} Bull vs Bear Debate (Hinglish | T+1..T+21)
                    </span>
                  </div>
                  <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    READ-ONLY · SHADOW_UNVERIFIED Cap &lt;= 50%
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
                  {brief.shortlistDebate.items.slice(0, 3).map((d) => (
                    <div
                      key={d.symbol}
                      className="flex flex-col justify-between space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px]"
                    >
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {d.symbol}
                            </span>
                            {d.displayLabel && (
                              <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                {d.displayLabel}
                              </span>
                            )}
                          </div>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                              d.verdict === 'PROCEED_CAUTIOUS'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : d.verdict === 'NO_TRADE_WAIT'
                                  ? 'border-rose-200 bg-rose-50 text-rose-800'
                                  : 'border-amber-200 bg-amber-50 text-amber-800'
                            }`}
                          >
                            {d.verdict}
                          </span>
                        </div>

                        {d.abstentionReason && (
                          <div className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-800">
                            {d.abstentionReason}
                          </div>
                        )}

                        <div>
                          <span className="font-semibold text-emerald-800">Bull: </span>
                          <span className="text-slate-700">{d.bullCase}</span>
                        </div>
                        <div>
                          <span className="font-semibold text-rose-800">Bear: </span>
                          <span className="text-slate-700">{d.bearCase}</span>
                        </div>
                        {(d.filingEvidence ?? []).length > 0 && (
                          <div className="rounded border border-slate-200 bg-white px-2 py-1">
                            <div className="font-semibold text-slate-700">PIT filing evidence</div>
                            {(d.filingEvidence ?? []).slice(0, 3).map((e, i) => (
                              <div key={i} className="mt-1 text-[10px] text-slate-600">
                                <span>{e.source ?? 'Source unavailable'} · {e.publishedAtUtc ?? 'Timestamp unavailable'} · {e.sourceVerification}</span>
                                <div>{e.headline}</div>
                                {e.sourceUrl && <a className="underline" href={e.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="rounded border border-amber-200 bg-amber-50/70 px-2 py-1 text-slate-800">
                          <span className="font-semibold text-amber-900">Invalidation: </span>
                          {d.invalidatingTrigger}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-200 pt-1.5 text-[10px] text-slate-500">
                        <span>
                          Shadow Cap &lt;= {d.shadowGuard.capPct}% · {d.pitStatus}
                        </span>
                        {d.brokerShadowIsolated && (
                          <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-800">
                            12M_BROKER_SHADOW ({d.brokerShadowIsolated.brokerHouse}) · {d.brokerShadowIsolated.publishedAtUtc ?? d.brokerShadowIsolated.reportDate}
                            {d.brokerShadowIsolated.sourceUrl && <a className="ml-1 underline" href={d.brokerShadowIsolated.sourceUrl} target="_blank" rel="noreferrer">Source</a>}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-slate-900">Macro & Global News Evidence</h3><span className="text-[10px] text-slate-500">{brief?.feedHealth?.macroNews.status ?? 'UNAVAILABLE'} · {brief?.macroNewsEvidence?.length ?? 0} items · {brief?.feedHealth?.macroNews.fetchedAtUtc ?? 'N/A'}</span></div>
            {(brief?.macroNewsEvidence ?? []).slice(0, 12).map((item, idx) => (
              <div key={idx} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px]">
                <div className="font-semibold text-slate-800">{item.category} · {item.sentiment} · {item.freshnessStatus}</div>
                <div>{item.title}</div>
                <div className="text-slate-500">{item.source} · {item.publishedAtUtc} · {item.horizon}</div>
                <div className="text-slate-500">Positive: {item.positiveSectors.join(', ') || 'N/A'} · Negative: {item.negativeSectors.join(', ') || 'N/A'}</div>
                {item.sourceUrl && <a className="underline" href={item.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}
              </div>
            ))}
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-slate-900">Event Casebook Evidence · {brief?.cycleType ?? 'EOD'}</h3><span className="text-[10px] text-slate-500">{brief?.eventCasebookEvidence?.status ?? 'UNAVAILABLE'} · {brief?.eventCasebookEvidence?.items.length ?? 0} items · excluded {brief?.eventCasebookEvidence?.excludedCount ?? 0} · cutoff {brief?.eventCasebookEvidence?.asOfCutoffUtc ?? 'N/A'}</span></div>
            {(brief?.eventCasebookEvidence?.items ?? []).slice(0, 12).map((item) => (
              <div key={item.eventId} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px]">
                <div className="font-semibold text-slate-800">{item.eventType} · {item.source} · {item.sourceVerification} · {item.impactDirection}</div>
                <div>{item.headline ?? 'Headline unavailable'}</div>
                <div className="text-slate-500">{item.eventTimeUtc} · observed {item.observedAtUtc} · {item.symbols.join(', ') || item.sectors.join(', ') || 'Global'}</div>
                {item.impactDirectionReason && <div className="text-slate-600">Impact basis: {item.impactDirectionReason}</div>}
                {item.verificationReason && <div className="text-slate-600">Verification: {item.verificationReason}</div>}
                {item.macroFreshnessStatus && <div className="text-slate-500">Macro freshness: {item.macroFreshnessStatus}</div>}
                {item.sourceUrl && <a className="underline" href={item.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}
              </div>
            ))}
          </div>

          {/* AIMI Forecast and point-in-time calibration — independent of Gemini prose */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">AIMI Forecast &amp; Calibration</h3>
                <p className="text-[11px] text-slate-500">P(close above baseline after N validated EQ sessions) · Immutable point-in-time estimate · Research only, not a trade signal</p>
              </div>
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700">
                {brief?.forecastContext?.status ?? 'UNAVAILABLE'}
              </span>
            </div>
            {brief?.forecastContext ? (
              <>
                <div className="text-[10px] text-slate-500">
                  As-of cutoff: {brief.forecastContext.asOfCutoffUtc} · Symbols: {brief.forecastContext.requestedSymbols.length}
                  {brief.forecastContext.truncated ? ' · Ledger scan truncated' : ''}
                </div>
                {brief.forecastContext.forecasts.length > 0 ? (
                  <div className="grid max-h-[560px] grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
                    {brief.forecastContext.forecasts.map((forecast) => (
                      <div key={forecast.forecastId} className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-bold text-slate-900">{forecast.symbol} · T+{forecast.horizon}</span>
                          <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">{forecast.lifecycle}</span>
                        </div>
                        <div className="flex items-baseline gap-2">
                          <span className="text-lg font-bold tabular-nums text-slate-900">{forecast.probabilityPct.toFixed(2)}%</span>
                          <span className="text-[10px] text-slate-500">
                            {forecast.confidenceInterval95Pct
                              ? `95% interval ${forecast.confidenceInterval95Pct.lowerPct}-${forecast.confidenceInterval95Pct.upperPct}%`
                              : '95% interval unavailable'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {forecast.sampleQuality} · n={forecast.sampleCount} · {forecast.distinctSymbolCount} symbols · ESS={forecast.effectiveSampleSize ?? 'N/A'}
                          {forecast.resolvedOutcome === null ? '' : ` · outcome ${forecast.resolvedOutcome}`}
                        </div>
                        {forecast.evidenceRefs.length > 0 && (
                          <p className="text-[10px] text-slate-600">
                            Evidence: {forecast.evidenceRefs.slice(0, 2).map((ref) => `${ref.source} · ${ref.verification} · ${ref.freshness}`).join(' | ')}
                          </p>
                        )}
                        {forecast.counterEvidence.length > 0 && (
                          <p className="text-[10px] text-amber-800">Counter-evidence: {forecast.counterEvidence.slice(0, 2).join('; ')}</p>
                        )}
                        {forecast.invalidationConditions.length > 0 && (
                          <p className="text-[10px] text-slate-500">Invalidation: {forecast.invalidationConditions.slice(0, 2).join('; ')}</p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    No eligible forecast estimates for the requested Scanner-derived symbols at this cutoff.
                  </p>
                )}

                {brief.forecastContext.calibration.length > 0 ? (
                  <div className="space-y-2 border-t border-slate-200 pt-3">
                    <div className="text-xs font-bold text-slate-800">Point-in-time calibration diagnostics</div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                      {brief.forecastContext.calibration.map((calibration) => (
                        <div key={`${calibration.modelId}-${calibration.modelVersion}-${calibration.horizon}`} className="rounded-lg border border-slate-200 p-3 text-[11px]">
                          <div className="font-semibold text-slate-900">T+{calibration.horizon} · {calibration.modelId} {calibration.modelVersion}</div>
                          <div className="mt-1 grid grid-cols-2 gap-1 text-slate-600">
                            <span>Brier: {calibration.brierScore ?? 'UNAVAILABLE'}</span>
                            <span>ECE: {calibration.expectedCalibrationErrorPct ?? 'UNAVAILABLE'}%</span>
                            <span>Independent: {calibration.independentResolvedCount}/{calibration.resolvedCount}</span>
                            <span>Overlap: {calibration.overlappingForecastCount}</span>
                            <span>Symbols: {calibration.distinctSymbolCount}</span>
                            <span>{calibration.sampleQuality}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <p className="text-[10px] text-slate-500">Descriptive diagnostics only; they do not prove empirical calibration or remove common-market dependence.</p>
                  </div>
                ) : (
                  <p className="border-t border-slate-200 pt-3 text-[10px] text-slate-500">
                    Calibration unavailable at this cutoff: no eligible resolved forecast outcomes are available yet.
                  </p>
                )}
                {brief.forecastContext.limitations.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-[10px] text-slate-500">
                    {brief.forecastContext.limitations.slice(0, 4).map((limitation, idx) => <li key={idx}>{limitation}</li>)}
                  </ul>
                )}
              </>
            ) : (
              <p className="text-xs text-slate-500">Forecast context is unavailable. No probability is inferred or generated by the UI.</p>
            )}
          </div>

          {/* 4 Departments Grid */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Radar Logbook Desk */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <Compass className="h-4 w-4 text-emerald-600" />
                  Radar Logbook Desk
                </h3>
                <span className="text-[11px] text-slate-500">
                  {radar?.lastProcessedSessionDate ?? 'UNAVAILABLE'} · Runs: {radar?.sessionsProcessed ?? 'UNAVAILABLE'}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="text-[10px] text-slate-500">Observing</div>
                  <div className="font-bold text-slate-900">{radar?.observingCount ?? 'UNAVAILABLE'}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="text-[10px] text-slate-500">Triggered</div>
                  <div className="font-bold text-emerald-700">{radar?.triggeredCount ?? 'UNAVAILABLE'}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="text-[10px] text-slate-500">Win Rate</div>
                  <div className="font-bold text-slate-900">{fmtPct(radar?.triggeredWinRatePct)}</div>
                </div>
              </div>

              <div className="text-[11px] text-slate-600">
                T1: <strong>{radar?.t1HitCount ?? 'UNAVAILABLE'}</strong> · T2:{' '}
                <strong>{radar?.t2HitCount ?? 'UNAVAILABLE'}</strong> · SL:{' '}
                <strong>{radar?.slHitCount ?? 'UNAVAILABLE'}</strong> · Missed/Exp:{' '}
                <strong>{radar?.missedExpiredCount ?? 'UNAVAILABLE'}</strong> · New Today:{' '}
                <strong>{radar?.newTransitionsTodayCount ?? 'UNAVAILABLE'}</strong>
              </div>

              <ul className="space-y-1 text-xs text-slate-700">
                {(radar?.findings ?? ['Not yet processed.']).map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>
            </div>

            {/* Institutional Desk */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <Building2 className="h-4 w-4 text-indigo-600" />
                  Institutional Desk
                </h3>
                <span className="text-[11px] text-slate-500">
                  {inst?.lastProcessedSessionDate ?? 'UNAVAILABLE'} · Runs: {inst?.sessionsProcessed ?? 'UNAVAILABLE'}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                  Official XBRL/BSE: {inst?.officialFundamentalsCount ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  Secondary Screener: {inst?.secondaryFundamentalsCount ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                  {inst?.bulkDealProvenance ?? '30D Bulk/Block: UNAVAILABLE'}
                  {inst?.bulkDealVerifiedCount30d !== undefined ? ` · ${inst.bulkDealVerifiedCount30d} verified / ${inst.bulkDealUnverifiedCount30d ?? '—'} unverified` : ''}
                  {inst?.bulkDealIsTruncated ? ' (Truncated)' : ''}
                </span>
              </div>

              <div className="text-[11px] text-slate-600">
                FII/DII: <strong>{inst?.fiiDiiStatus ?? 'UNAVAILABLE'}</strong> (FII {fmtCr(inst?.fiiNetCr)} · DII {fmtCr(inst?.diiNetCr)}) · Cache: {inst?.fiiDiiFetchedAtUtc ?? 'UNAVAILABLE'} · Traps: <strong>{inst?.distributionTrapCount ?? 'UNAVAILABLE'}</strong>
              </div>

              <ul className="space-y-1 text-xs text-slate-700">
                {(inst?.findings ?? ['Not yet processed.']).map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>
            </div>

            {/* Volatility & Breakout Desk */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <TrendingUp className="h-4 w-4 text-rose-600" />
                  Volatility & Breakout Desk
                </h3>
                <span className="text-[11px] text-slate-500">
                  {vol?.lastProcessedSessionDate ?? 'UNAVAILABLE'} · Runs: {vol?.sessionsProcessed ?? 'UNAVAILABLE'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="text-[10px] text-slate-500">Hold Rate (Hard Resolved)</div>
                  <div className="font-bold text-emerald-700">{fmtPct(vol?.overallHoldRatePct)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="text-[10px] text-slate-500">Failure Rate (SL / Invalidated)</div>
                  <div className="font-bold text-rose-700">{fmtPct(vol?.overallFailureRatePct)}</div>
                </div>
              </div>
              {typeof vol?.openMtmLossCount === 'number' && (
                <div className="text-[11px] text-slate-600">
                  Open MTM Loss (not SL hit): <strong>{vol.openMtmLossCount}</strong>
                </div>
              )}

              {vol?.setupPatterns && Object.keys(vol.setupPatterns).length > 0 && (
                <div className="space-y-1.5">
                  {Object.values(vol.setupPatterns).map((p) => (
                    <div
                      key={p.setupType}
                      className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-semibold text-slate-800">{p.setupType}</span>
                      <span className="text-slate-600">
                        Hold {fmtPct(p.holdRatePct)} · Fail {fmtPct(p.failureRatePct)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {vol && vol.failureWatch.length > 0 && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-900">
                  <strong className="inline-flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5" /> Failure Watch:
                  </strong>{' '}
                  {vol.failureWatch.join(' · ')}
                </div>
              )}
            </div>

            {/* Sector Watch Desk */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <Activity className="h-4 w-4 text-cyan-700" />
                  Sector & Filing Watch Desk
                </h3>
                <span className="text-[11px] text-slate-500">
                  {sec?.lastProcessedSessionDate ?? 'UNAVAILABLE'} · Runs: {sec?.sessionsProcessed ?? 'UNAVAILABLE'}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <span className="rounded border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-[10px] font-semibold text-cyan-800">
                  Feed: {sec?.feedSource ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  heavyweightDivergenceDamped: {sec?.heavyweightDampedCount ?? 'UNAVAILABLE'}
                </span>
                <span className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                  Filing Red Flags: {sec?.announcementRiskCount ?? 'UNAVAILABLE'} ({sec?.announcementCoverageStatus ?? 'UNAVAILABLE'})
                </span>
              </div>

              <ul className="space-y-1 text-xs text-slate-700">
                {(sec?.findings ?? ['Not yet processed.']).map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>

              {brief?.sectorRotationSidecar?.topCatalystDrivers?.length ? (
                <div className="space-y-1 border-t border-slate-200 pt-2">
                  <div className="text-[10px] font-bold uppercase text-slate-700">Catalyst drivers · source lineage</div>
                  {brief.sectorRotationSidecar.topCatalystDrivers.slice(0, 4).map((driver, idx) => (
                    <div key={idx} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px]">
                      <div className="font-semibold text-slate-800">{driver.symbol} · {driver.category} · {driver.weight}</div>
                      <div>{driver.headline}</div>
                      <div className="text-slate-500">{driver.source ?? 'Source unavailable'} · {driver.publishedAtUtc ?? driver.publishedAt} · {driver.sourceVerification ?? 'UNVERIFIED'}</div>
                      {driver.sourceUrl && <a className="underline" href={driver.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}
                    </div>
                  ))}
                </div>
              ) : null}
              {sec && sec.announcementRedFlags.length > 0 && (
                <div className="space-y-1 border-t border-slate-200 pt-2">
                  <div className="text-[10px] font-bold uppercase text-rose-700">
                    Recent Announcement Red Flags
                  </div>
                  {sec.announcementRedFlags.slice(0, 3).map((rf, idx) => (
                    <div
                      key={`${rf.symbol}-${idx}`}
                      className="rounded border border-rose-100 bg-rose-50/70 px-2 py-1 text-[11px] text-rose-900"
                    >
                      <div><strong>{rf.symbol}</strong> ({rf.source}): {rf.headline}</div>
                      <div className="mt-0.5 text-[10px] text-rose-700">{rf.publishedAtUtc ?? 'Timestamp unavailable'} · {rf.sourceVerification}</div>
                      {rf.sourceUrl && <a className="underline" href={rf.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 5th Department: Auto-Discovered Strategy Lab (Shadow Mode) */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <FlaskConical className="h-4 w-4 text-violet-600" />
                  Auto-Discovered Strategy Lab (Shadow Mode)
                </h3>
                <span
                  className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                    strat === null
                      ? 'border-slate-200 bg-slate-50 text-slate-600'
                      : strat.activated
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  {strat === null
                    ? 'UNAVAILABLE'
                    : strat.activated
                      ? 'DISCOVERY ACTIVE'
                      : 'PASSIVE WATCH'}
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                {strat?.lastProcessedSessionDate ?? 'UNAVAILABLE'} · Runs:{' '}
                {strat?.sessionsProcessed ?? 'UNAVAILABLE'}
              </span>
            </div>

            {strat && Array.isArray(strat.activationReasons) && strat.activationReasons.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
                <strong>Trigger Context:</strong> {strat.activationReasons.join(' · ')}
              </div>
            )}

            {strat && Array.isArray(strat.proposedStrategies) && strat.proposedStrategies.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {strat.proposedStrategies.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-bold text-slate-900">{item.name}</div>
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            item.status === 'CANDIDATE_READY'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : item.status === 'SHADOW_TESTING'
                                ? 'border-indigo-200 bg-indigo-50 text-indigo-800'
                                : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600">{item.ruleSummary}</div>
                    </div>

                    <div className="space-y-1.5 border-t border-slate-200 pt-2">
                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div>
                          <span className="text-slate-500">Sample Size: </span>
                          <strong className="text-slate-900">
                            {typeof item.sampleSize === 'number' && Number.isFinite(item.sampleSize)
                              ? item.sampleSize
                              : 'UNAVAILABLE'}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Win Rate: </span>
                          <strong className="text-slate-900">{fmtPct(item.winRatePct)}</strong>
                        </div>
                      </div>
                      {Array.isArray(item.matchingSymbols) && item.matchingSymbols.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-600">
                          <span>Symbols:</span>
                          {item.matchingSymbols.map((sym) => (
                            <button
                              key={`${item.id}-${sym}`}
                              type="button"
                              onClick={() => setSelectedSymbol(sym)}
                              className={`rounded border px-1 py-0.2 font-mono font-semibold transition-colors ${
                                previewSymbol === sym
                                  ? 'border-violet-300 bg-violet-100 text-violet-900'
                                  : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-100'
                              }`}
                            >
                              {sym}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="text-[11px] leading-snug text-slate-700">
                        {item.rationale}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Strategy Discovery Lab snapshot UNAVAILABLE — run EOD Brain Sync to evaluate deterministic shadow hypotheses.
              </div>
            )}
          </div>
        </>
      )}

      {/* Read-Only Broker Report Paste Card */}
      <BrokerReportPasteCard
        defaultSymbol={previewSymbol || ''}
        defaultAsOfDate={brief?.lastProcessedSessionDate || null}
      />
    </div>
  );
};
