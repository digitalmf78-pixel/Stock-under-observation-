import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { nsePipeline } from './nsePipeline.ts';
import { buildRadarLogbook } from './radarLogbook.ts';
import { syncT1T2DailySnapshots } from './t1T2ReportStore.ts';
import { institutionalFootprintStore } from './institutionalFootprintStore.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { loadMacroDashboardDiskCache } from './openMacroNewsEngine.ts';
import { getCachedLiveSectorRotationSnapshot } from './services/liveSectorFeedService.ts';
import { loadCachedMarketAnnouncementsSnapshot } from './services/marketAnnouncementFeed.ts';
import { atomicWriteJsonSync } from './filePersistence.ts';
import { sendBrainDailyDigestTelegramAlert } from './telegramAlerts.ts';
import {
  DEFAULT_BRAIN_DIR,
  getBrainDeskFilePath,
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

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)),
          timeoutMs
        );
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
  anomalies: BrainAnomaly[];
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
  apiKey?: string | null;
  timeoutMs?: number;
  geminiClientFactory?: (apiKey: string) => {
    interactions: {
      create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
    };
  };
  telegramSender?: typeof sendBrainDailyDigestTelegramAlert;
  loadInputs?: () => Promise<BrainDeskInputs & { marketRegime: string }>;
}

function getBriefFilePath(brainDir: string = DEFAULT_BRAIN_DIR): string {
  return getBrainDeskFilePath('brain_brief.json', brainDir);
}

function readRawBrainBrief(brainDir: string = DEFAULT_BRAIN_DIR): Partial<BrainBriefSnapshot> | null {
  const filePath = getBriefFilePath(brainDir);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<BrainBriefSnapshot>;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadCachedBrainBrief(brainDir: string = DEFAULT_BRAIN_DIR): BrainBriefSnapshot {
  const filePath = getBriefFilePath(brainDir);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<BrainBriefSnapshot>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          schemaVersion: 1,
          lastProcessedSessionDate: parsed.lastProcessedSessionDate ?? null,
          lastUpdatedUtc: parsed.lastUpdatedUtc ?? '',
          marketRegime: parsed.marketRegime ?? 'UNAVAILABLE',
          previousMarketRegime: parsed.previousMarketRegime ?? null,
          regimeShifted: Boolean(parsed.regimeShifted),
          synthesisMode:
            parsed.synthesisMode === 'GEMINI_AI' ? 'GEMINI_AI' : 'DETERMINISTIC_FALLBACK',
          executiveBrief:
            parsed.executiveBrief ||
            'No Silent Brain run recorded yet. Click "Run EOD Brain Sync" or wait for the next Bhavcopy update.',
          hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
          telegramDigestSent: Boolean(parsed.telegramDigestSent),
          lastTelegramDigestSessionDate: parsed.lastTelegramDigestSessionDate ?? null,
          anomalies: Array.isArray(parsed.anomalies) ? parsed.anomalies : [],
          departments: {
            radarLogbookDesk:
              parsed.departments?.radarLogbookDesk ?? loadRadarLogbookDesk(brainDir),
            institutionalDesk:
              parsed.departments?.institutionalDesk ?? loadInstitutionalDesk(brainDir),
            volatilityBreakoutDesk:
              parsed.departments?.volatilityBreakoutDesk ?? loadVolatilityBreakoutDesk(brainDir),
            sectorWatchDesk:
              parsed.departments?.sectorWatchDesk ?? loadSectorWatchDesk(brainDir),
            strategyDiscoveryDesk:
              parsed.departments?.strategyDiscoveryDesk ?? loadStrategyDiscoveryDesk(brainDir),
          },
        };
      }
    }
  } catch {
    // Fall through to honest empty brief
  }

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
    anomalies: [],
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
  return [
    `Session ${params.sessionDate || 'UNAVAILABLE'} | Regime: ${params.marketRegime}.`,
    `Radar Logbook: ${params.radar.observingCount} observing, ${params.radar.triggeredCount} triggered (${params.radar.newTransitionsTodayCount} new today), win rate ${winTxt}.`,
    `Breakout Stability: failure rate ${failTxt} | Institutional: ${params.institutional.officialFundamentalsCount} official XBRL/BSE, ${params.institutional.distributionTrapCount ?? 'UNAVAILABLE'} traps, ${params.institutional.bulkDealProvenance}.`,
    `Sector Watch (${params.sector.feedSource}): leader ${topSector}, damped sectors ${params.sector.heavyweightDampedCount}, filing red-flags ${params.sector.announcementRiskCount}.`,
    `Strategy Discovery Lab (${params.strategyDiscovery.activated ? 'ACTIVE' : 'PASSIVE'}): ${readyCount} candidate-ready, ${shadowCount} shadow-testing.`,
    params.anomalies.length > 0
      ? `Active alerts (${params.anomalies.length}): ${params.anomalies.slice(0, 3).map((a) => a.title).join('; ')}.`
      : 'No structural anomalies detected on this session.',
  ].join(' ');
}

async function defaultLoadBrainInputs(): Promise<BrainDeskInputs & { marketRegime: string }> {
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
  const overview = nsePipeline.getOverview();

  return {
    sessionDate,
    marketRegime: swingRadar.regimeVerdict || 'UNAVAILABLE',
    logbook,
    footprint,
    fundamentals,
    bulkDeals: bulkSnapshot.deals,
    bulkDealsTotal: bulkSnapshot.total,
    fiiDiiDaily: macroCache?.data?.regime?.fiiDiiDaily ?? null,
    liveSectorSnapshot: getCachedLiveSectorRotationSnapshot(),
    eodSectorSentiment: overview.sectorSentiment ?? [],
    announcementsSnapshot: loadCachedMarketAnnouncementsSnapshot(),
  };
}

export async function runSilentBrainCoordinator(
  options?: { force?: boolean; sendTelegram?: boolean },
  deps?: BrainCoordinatorDeps
): Promise<BrainBriefSnapshot> {
  const brainDir = deps?.brainDir ?? DEFAULT_BRAIN_DIR;
  const previousBrief = loadCachedBrainBrief(brainDir);
  const loadInputs = deps?.loadInputs ?? defaultLoadBrainInputs;
  const inputs = await loadInputs();
  const sessionDate = (inputs.sessionDate || '').trim();
  const force = Boolean(options?.force);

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
    force,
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
    force,
    brainDir,
  });

  // Strict coordinator-level idempotency only when raw on-disk brain_brief.json
  // matches all 5 current desk snapshots (sidecar fallback must not mask stale brief JSON).
  const rawBrief = readRawBrainBrief(brainDir);
  const rawDepts = rawBrief?.departments;
  const rawBriefMatchesDesks = Boolean(
    rawBrief &&
      rawBrief.lastProcessedSessionDate === sessionDate &&
      rawDepts?.radarLogbookDesk &&
      rawDepts.radarLogbookDesk.lastProcessedSessionDate === radarRes.snapshot.lastProcessedSessionDate &&
      rawDepts.radarLogbookDesk.lastUpdatedUtc === radarRes.snapshot.lastUpdatedUtc &&
      rawDepts.institutionalDesk &&
      rawDepts.institutionalDesk.lastProcessedSessionDate === instRes.snapshot.lastProcessedSessionDate &&
      rawDepts.institutionalDesk.lastUpdatedUtc === instRes.snapshot.lastUpdatedUtc &&
      rawDepts.volatilityBreakoutDesk &&
      rawDepts.volatilityBreakoutDesk.lastProcessedSessionDate === volRes.snapshot.lastProcessedSessionDate &&
      rawDepts.volatilityBreakoutDesk.lastUpdatedUtc === volRes.snapshot.lastUpdatedUtc &&
      rawDepts.sectorWatchDesk &&
      rawDepts.sectorWatchDesk.lastProcessedSessionDate === secRes.snapshot.lastProcessedSessionDate &&
      rawDepts.sectorWatchDesk.lastUpdatedUtc === secRes.snapshot.lastUpdatedUtc &&
      rawDepts.strategyDiscoveryDesk &&
      rawDepts.strategyDiscoveryDesk.lastProcessedSessionDate === stratRes.snapshot.lastProcessedSessionDate &&
      rawDepts.strategyDiscoveryDesk.lastUpdatedUtc === stratRes.snapshot.lastUpdatedUtc
  );

  if (
    !force &&
    sessionDate &&
    rawBriefMatchesDesks &&
    radarRes.skippedAsDuplicate &&
    instRes.skippedAsDuplicate &&
    volRes.skippedAsDuplicate &&
    secRes.skippedAsDuplicate &&
    stratRes.skippedAsDuplicate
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
  });

  const apiKey = (deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY)?.trim();
  const hasGeminiKey = Boolean(apiKey);
  if (apiKey) {
    try {
      const ai = deps?.geminiClientFactory
        ? deps.geminiClientFactory(apiKey)
        : (new GoogleGenAI({
            apiKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          }) as unknown as {
            interactions: {
              create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
            };
          });

      // Strictly compact aggregated JSON summary (never raw Bhavcopy dumps)
      const compactSummary = {
        sessionDate,
        marketRegime: inputs.marketRegime,
        regimeShifted,
        radarLogbook: {
          observingCount: radarRes.snapshot.observingCount,
          triggeredCount: radarRes.snapshot.triggeredCount,
          newTransitionsTodayCount: radarRes.snapshot.newTransitionsTodayCount,
          t1HitCount: radarRes.snapshot.t1HitCount,
          t2HitCount: radarRes.snapshot.t2HitCount,
          slHitCount: radarRes.snapshot.slHitCount,
          triggeredWinRatePct: radarRes.snapshot.triggeredWinRatePct ?? 'UNAVAILABLE',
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
        },
        strategyDiscovery: {
          activated: stratRes.snapshot.activated,
          proposedStrategies: stratRes.snapshot.proposedStrategies.map((s) => ({
            id: s.id,
            status: s.status,
            sampleSize: s.sampleSize,
            winRatePct: s.winRatePct ?? 'UNAVAILABLE',
          })),
        },
        anomalies,
      };

      const timeoutMs = deps?.timeoutMs ?? BRAIN_TIMEOUT_MS;
      const interaction = await withTimeout(
        ai.interactions.create({
          model: BRAIN_MODEL,
          input: `Write a crisp 3-4 sentence EOD Multi-Department AI Brain brief strictly grounded in this compact JSON summary. Preserve UNAVAILABLE for missing values; never fabricate numbers.\n${JSON.stringify(compactSummary)}`,
          system_instruction:
            'You are an institutional EOD research coordinator. Zero fabrication. Concise plain English/Hinglish. Preserve provenance tags.',
          generation_config: { thinking_level: 'minimal' },
          store: false,
        }),
        timeoutMs,
        'Gemini Brain synthesis'
      );

      const generated = interaction.output_text?.trim();
      if (generated) {
        executiveBrief = generated;
        synthesisMode = 'GEMINI_AI';
      }
    } catch {
      // Keep deterministic fallback brief safely
    }
  }

  let telegramDigestSent = previousBrief.telegramDigestSent;
  let lastTelegramDigestSessionDate = previousBrief.lastTelegramDigestSessionDate;
  const shouldSendTelegram =
    options?.sendTelegram !== false &&
    Boolean(sessionDate) &&
    lastTelegramDigestSessionDate !== sessionDate;

  if (shouldSendTelegram) {
    const sender = deps?.telegramSender ?? sendBrainDailyDigestTelegramAlert;
    const sent = await sender({
      sessionDate,
      marketRegime: inputs.marketRegime,
      summaryText: executiveBrief,
      anomalyCount: anomalies.length,
    });
    if (sent) {
      telegramDigestSent = true;
      lastTelegramDigestSessionDate = sessionDate;
    }
  }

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
    anomalies,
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
