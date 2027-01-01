import fs from 'node:fs';
import path from 'node:path';
import type {
  ObservationSetupType,
  RadarLogbookEntry,
  RadarLogbookResponse,
} from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export const DEFAULT_AGENT_MEMORY_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'agent_memory.json'
);

export const TRACKED_SETUP_TYPES: readonly ObservationSetupType[] = [
  'RETEST_ENTRY',
  'CONSOLIDATION_BREAKOUT',
  'PULLBACK_ENTRY',
];

const NEWS_RED_FLAG_PATTERN =
  /\b(sebi|penalty|fraud|default|pledge|raid|litigation|loss|downgrade|resign|ban|probe|warning|red[\s-]?flag|earnings?\s+miss|news\s+risk)\b/i;

export interface SetupEpisodicStats {
  setupType: ObservationSetupType | string;
  totalObserved: number;
  triggeredCount: number;
  evaluatedCount: number;
  openCount: number;
  missedExpiredCount: number;
  invalidatedCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

export interface SectorEpisodicStats {
  sector: string;
  totalObserved: number;
  triggeredCount: number;
  evaluatedCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

export interface MarketRegimeEpisodicStats {
  regime: string;
  sessionsRecorded: number;
  latestDate: string;
  lastWinRatePct: number | null;
  lastAvgReturnPct: number | null;
}

export interface NewsRedFlagPattern {
  pattern: string;
  count: number;
  examples: string[];
  lastSeenDate: string;
}

export interface AgentEpisodicMemory {
  schemaVersion: 1;
  lastUpdatedUtc: string;
  windowStartDate: string | null;
  windowEndDate: string | null;
  marketRegime: string | null;
  totalLogbookEntriesAnalyzed: number;
  triggeredCount: number;
  evaluatedCount: number;
  overallWinRatePct: number | null;
  overallAvgReturnPct: number | null;
  setupStats: Record<string, SetupEpisodicStats>;
  sectorPerformance: Record<string, SectorEpisodicStats>;
  regimeHistory: Record<string, MarketRegimeEpisodicStats>;
  newsRedFlags: NewsRedFlagPattern[];
  keyLessons: string[];
  recentFailurePatterns: string[];
  persistenceStatus?: 'PERSISTED' | 'NOT_PERSISTED';
  persistenceError?: string | null;
}

export interface UpdateAgentMemoryOptions {
  marketRegime?: string | null;
  newsRedFlagsBySymbol?: Record<string, string[]>;
  memoryPath?: string;
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function createEmptySetupAccumulator() {
  return {
    totalObserved: 0,
    triggeredCount: 0,
    evaluatedCount: 0,
    openCount: 0,
    missedExpiredCount: 0,
    invalidatedCount: 0,
    winCount: 0,
    lossCount: 0,
    breakevenCount: 0,
    t1HitCount: 0,
    t2HitCount: 0,
    slHitCount: 0,
    returnSum: 0,
    returnCount: 0,
  };
}

function createDefaultAgentMemory(): AgentEpisodicMemory {
  return {
    schemaVersion: 1,
    lastUpdatedUtc: '',
    windowStartDate: null,
    windowEndDate: null,
    marketRegime: null,
    totalLogbookEntriesAnalyzed: 0,
    triggeredCount: 0,
    evaluatedCount: 0,
    overallWinRatePct: null,
    overallAvgReturnPct: null,
    setupStats: {},
    sectorPerformance: {},
    regimeHistory: {},
    newsRedFlags: [],
    keyLessons: [
      'Hold live entries and invalidations during the 09:15-09:45 IST opening noise window.',
      'Only trust verified NSE/BSE scanner metrics; treat missing values as UNAVAILABLE.',
      'Run the 21-session radar logbook to populate setup win rates before ranking strategies.',
    ],
    recentFailurePatterns: [],
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isValidDateOrNull(value: unknown): boolean {
  return value === null || (typeof value === 'string' && isValidIsoCalendarDateFast(value));
}

function isValidAgentMemory(value: unknown): value is AgentEpisodicMemory {
  if (!isPlainRecord(value) || value.schemaVersion !== 1) return false;
  if (!(typeof value.lastUpdatedUtc === 'string' && (value.lastUpdatedUtc === '' || Number.isFinite(Date.parse(value.lastUpdatedUtc))))) return false;
  if (!isValidDateOrNull(value.windowStartDate) || !isValidDateOrNull(value.windowEndDate)) return false;
  if (!(value.marketRegime === null || typeof value.marketRegime === 'string')) return false;
  if (!isNonNegativeInteger(value.totalLogbookEntriesAnalyzed) ||
      !isNonNegativeInteger(value.triggeredCount) ||
      !isNonNegativeInteger(value.evaluatedCount) ||
      !isNullableFiniteNumber(value.overallWinRatePct) ||
      !isNullableFiniteNumber(value.overallAvgReturnPct)) return false;

  if (!isPlainRecord(value.setupStats) || !isPlainRecord(value.sectorPerformance) || !isPlainRecord(value.regimeHistory)) return false;
  for (const [key, raw] of Object.entries(value.setupStats)) {
    if (!isPlainRecord(raw) || typeof raw.setupType !== 'string' || raw.setupType !== key) return false;
    for (const field of ['totalObserved', 'triggeredCount', 'evaluatedCount', 'openCount', 'missedExpiredCount', 'invalidatedCount', 'winCount', 'lossCount', 'breakevenCount', 't1HitCount', 't2HitCount', 'slHitCount']) {
      if (!isNonNegativeInteger(raw[field])) return false;
    }
    if (!isNullableFiniteNumber(raw.winRatePct) || !isNullableFiniteNumber(raw.avgReturnPct)) return false;
  }
  for (const [key, raw] of Object.entries(value.sectorPerformance)) {
    if (!isPlainRecord(raw) || typeof raw.sector !== 'string' || raw.sector !== key) return false;
    for (const field of ['totalObserved', 'triggeredCount', 'evaluatedCount', 'winCount', 'lossCount']) {
      if (!isNonNegativeInteger(raw[field])) return false;
    }
    if (!isNullableFiniteNumber(raw.winRatePct) || !isNullableFiniteNumber(raw.avgReturnPct)) return false;
  }
  for (const [key, raw] of Object.entries(value.regimeHistory)) {
    if (!isPlainRecord(raw) || typeof raw.regime !== 'string' || raw.regime !== key ||
        !isNonNegativeInteger(raw.sessionsRecorded) || typeof raw.latestDate !== 'string' || !isValidIsoCalendarDateFast(raw.latestDate) ||
        !isNullableFiniteNumber(raw.lastWinRatePct) || !isNullableFiniteNumber(raw.lastAvgReturnPct)) return false;
  }
  if (!Array.isArray(value.newsRedFlags) || !value.newsRedFlags.every((raw) =>
    isPlainRecord(raw) && typeof raw.pattern === 'string' && isNonNegativeInteger(raw.count) &&
    Array.isArray(raw.examples) && raw.examples.every((item) => typeof item === 'string') &&
    typeof raw.lastSeenDate === 'string' && (raw.lastSeenDate === '' || isValidIsoCalendarDateFast(raw.lastSeenDate))
  )) return false;
  if (!Array.isArray(value.keyLessons) || !value.keyLessons.every((item) => typeof item === 'string')) return false;
  if (!Array.isArray(value.recentFailurePatterns) || !value.recentFailurePatterns.every((item) => typeof item === 'string')) return false;
  return true;
}

function classifyOutcome(entry: RadarLogbookEntry): 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN' | 'NOT_TRIGGERED' {
  if (entry.observationState !== 'ENTRY_TRIGGERED') return 'NOT_TRIGGERED';
  if (entry.t2Hit || entry.t1Hit || entry.outcomeBadge === 'T2_HIT' || entry.outcomeBadge === 'T1_HIT') {
    return 'WIN';
  }
  if (entry.outcomeBadge === 'T1_TRAILED_COST') {
    return 'WIN';
  }
  if (entry.slHit || entry.outcomeBadge === 'SL_HIT') {
    return 'LOSS';
  }
  if (entry.profitLossStatus === 'PROFIT') return 'WIN';
  if (entry.profitLossStatus === 'LOSS') return 'LOSS';
  if (entry.profitLossStatus === 'BREAKEVEN') return 'BREAKEVEN';
  if (typeof entry.cumulativeReturnPct === 'number' && Number.isFinite(entry.cumulativeReturnPct)) {
    if (entry.cumulativeReturnPct > 0) return 'WIN';
    if (entry.cumulativeReturnPct < 0) return 'LOSS';
    return 'BREAKEVEN';
  }
  return 'OPEN';
}

function buildCompactLessons(params: {
  setupStats: Record<string, SetupEpisodicStats>;
  sectorPerformance: Record<string, SectorEpisodicStats>;
  overallWinRatePct: number | null;
  evaluatedCount: number;
  marketRegime: string | null;
  newsRedFlags: NewsRedFlagPattern[];
  recentFailurePatterns: string[];
}): string[] {
  const lessons: string[] = [];

  if (params.evaluatedCount === 0 || params.overallWinRatePct === null) {
    lessons.push(
      'Insufficient closed/triggered 21-session outcomes to compute a reliable overall win rate (UNAVAILABLE).'
    );
  } else {
    lessons.push(
      `Observed ${params.overallWinRatePct}% win rate across ${params.evaluatedCount} triggered/evaluated 21-session entries${params.marketRegime ? ` (regime: ${params.marketRegime})` : ''}.`
    );
  }

  const rankedSetups = Object.values(params.setupStats)
    .filter((s) => s.evaluatedCount >= 5 && s.winRatePct !== null)
    .sort((a, b) => (b.winRatePct ?? -1) - (a.winRatePct ?? -1) || b.evaluatedCount - a.evaluatedCount);

  if (rankedSetups.length > 0) {
    const best = rankedSetups[0];
    lessons.push(
      `Top observed setup: ${best.setupType} (${best.winRatePct}% win rate, n=${best.evaluatedCount}, avg return ${best.avgReturnPct === null ? 'UNAVAILABLE' : `${best.avgReturnPct}%`}).`
    );
  } else {
    const lowSampleSetups = Object.values(params.setupStats)
      .filter((s) => s.evaluatedCount > 0)
      .sort((a, b) => b.evaluatedCount - a.evaluatedCount);
    if (lowSampleSetups.length > 0) {
      const sample = lowSampleSetups[0];
      lessons.push(`Low-sample setup observation only: ${sample.setupType} (n=${sample.evaluatedCount}); no top-setup ranking until n>=5.`);
    }
  }

  const rankedSectors = Object.values(params.sectorPerformance)
    .filter((s) => s.evaluatedCount >= 5 && s.winRatePct !== null)
    .sort((a, b) => (b.winRatePct ?? -1) - (a.winRatePct ?? -1) || b.evaluatedCount - a.evaluatedCount);

  if (rankedSectors.length > 0) {
    const topSec = rankedSectors[0];
    lessons.push(
      `Strongest sector cohort (n>=5): ${topSec.sector} (${topSec.winRatePct}% win rate, n=${topSec.evaluatedCount}).`
    );
  }

  if (params.newsRedFlags.length > 0) {
    lessons.push(
      `Active news/state red-flag patterns tracked: ${params.newsRedFlags.length} (review before taking new entries).`
    );
  }

  if (params.recentFailurePatterns.length > 0) {
    lessons.push(`Primary failure note: ${params.recentFailurePatterns[0]}`);
  }

  lessons.push('Respect the 09:15-09:45 IST opening noise guard and strict stop-loss discipline.');
  return lessons.slice(0, 8);
}

export function loadAgentMemory(memoryPath = DEFAULT_AGENT_MEMORY_PATH): AgentEpisodicMemory {
  const parsed = readJsonSafe<AgentEpisodicMemory | null>(memoryPath, null, {
    validate: (value: unknown): value is AgentEpisodicMemory => isValidAgentMemory(value),
    throwOnCorruptWithoutBackup: true,
    onBackupRecovered: (primaryPath) => console.warn(`[agentMemoryStore] Recovered ${path.basename(primaryPath)} from backup`),
  });
  if (!parsed) return createDefaultAgentMemory();
  return {
    ...createDefaultAgentMemory(),
    ...parsed,
    newsRedFlags: parsed.newsRedFlags.slice(0, 12),
    keyLessons: parsed.keyLessons.slice(0, 10),
    recentFailurePatterns: parsed.recentFailurePatterns.slice(0, 10),
  };
}

export function saveAgentMemory(
  memory: AgentEpisodicMemory,
  memoryPath = DEFAULT_AGENT_MEMORY_PATH
): void {
  const compact: AgentEpisodicMemory = {
    ...memory,
    schemaVersion: 1,
    newsRedFlags: memory.newsRedFlags.slice(0, 12),
    keyLessons: memory.keyLessons.slice(0, 10),
    recentFailurePatterns: memory.recentFailurePatterns.slice(0, 10),
  };
  atomicWriteJsonSync(memoryPath, compact, { pretty: true, preserveBackup: true });
}

export function aggregateMemoryFromLogbook(
  logbook: RadarLogbookResponse,
  previousMemory?: AgentEpisodicMemory | null,
  options?: UpdateAgentMemoryOptions
): AgentEpisodicMemory {
  const rows = Array.isArray(logbook.rows) ? logbook.rows : [];
  const marketRegime = options?.marketRegime?.trim() || previousMemory?.marketRegime || null;
  const windowEndDate = logbook.summary?.windowEndDate || null;
  const windowStartDate = logbook.summary?.windowStartDate || null;

  const setupAccum = new Map<string, ReturnType<typeof createEmptySetupAccumulator>>();
  for (const knownSetup of TRACKED_SETUP_TYPES) {
    setupAccum.set(knownSetup, createEmptySetupAccumulator());
  }

  const sectorAccum = new Map<
    string,
    {
      totalObserved: number;
      triggeredCount: number;
      evaluatedCount: number;
      winCount: number;
      lossCount: number;
      returnSum: number;
      returnCount: number;
    }
  >();

  const redFlagAccum = new Map<string, { count: number; examples: Set<string>; lastSeenDate: string }>();
  const failureCounts = new Map<string, number>();

  let overallTriggered = 0;
  let overallEvaluated = 0;
  let overallWins = 0;
  let overallReturnSum = 0;
  let overallReturnCount = 0;

  const recordRedFlag = (pattern: string, symbol: string, dateIso: string) => {
    const existing = redFlagAccum.get(pattern) ?? {
      count: 0,
      examples: new Set<string>(),
      lastSeenDate: dateIso,
    };
    existing.count += 1;
    if (existing.examples.size < 4) existing.examples.add(symbol);
    if (dateIso && dateIso > existing.lastSeenDate) existing.lastSeenDate = dateIso;
    redFlagAccum.set(pattern, existing);
  };

  for (const row of rows) {
    const setupKey = (row.entrySetupType || 'UNKNOWN').trim();
    const sectorKey = (row.sector || 'UNCLASSIFIED').trim() || 'UNCLASSIFIED';
    const seenDate = row.latestSeenDate || row.radarDetectedDate || windowEndDate || '';

    let s = setupAccum.get(setupKey);
    if (!s) {
      s = createEmptySetupAccumulator();
      setupAccum.set(setupKey, s);
    }
    s.totalObserved += 1;

    let sec = sectorAccum.get(sectorKey);
    if (!sec) {
      sec = {
        totalObserved: 0,
        triggeredCount: 0,
        evaluatedCount: 0,
        winCount: 0,
        lossCount: 0,
        returnSum: 0,
        returnCount: 0,
      };
      sectorAccum.set(sectorKey, sec);
    }
    sec.totalObserved += 1;

    if (row.observationState === 'MISSED_EXPIRED') {
      s.missedExpiredCount += 1;
    } else if (row.observationState === 'INVALIDATED') {
      s.invalidatedCount += 1;
      const reason = `INVALIDATED (${setupKey}): ${(row.stateReason || 'structure broken').slice(0, 80)}`;
      failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
    } else if (row.observationState === 'ENTRY_TRIGGERED') {
      s.triggeredCount += 1;
      sec.triggeredCount += 1;
      overallTriggered += 1;

      if (row.t1Hit) s.t1HitCount += 1;
      if (row.t2Hit) s.t2HitCount += 1;
      if (row.slHit) s.slHitCount += 1;

      if (typeof row.cumulativeReturnPct === 'number' && Number.isFinite(row.cumulativeReturnPct)) {
        s.returnSum += row.cumulativeReturnPct;
        s.returnCount += 1;
        sec.returnSum += row.cumulativeReturnPct;
        sec.returnCount += 1;
        overallReturnSum += row.cumulativeReturnPct;
        overallReturnCount += 1;
      }

      const outcome = classifyOutcome(row);
      if (outcome === 'WIN') {
        s.evaluatedCount += 1;
        s.winCount += 1;
        sec.evaluatedCount += 1;
        sec.winCount += 1;
        overallEvaluated += 1;
        overallWins += 1;
      } else if (outcome === 'LOSS') {
        s.evaluatedCount += 1;
        s.lossCount += 1;
        sec.evaluatedCount += 1;
        sec.lossCount += 1;
        overallEvaluated += 1;
        const reason = row.slHit
          ? `SL_HIT on ${setupKey} (${sectorKey})`
          : `Negative return on triggered ${setupKey} (${sectorKey})`;
        failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
      } else if (outcome === 'BREAKEVEN') {
        s.evaluatedCount += 1;
        s.breakevenCount += 1;
        sec.evaluatedCount += 1;
        overallEvaluated += 1;
      } else {
        s.openCount += 1;
      }
    }

    if (row.stateReason && NEWS_RED_FLAG_PATTERN.test(row.stateReason)) {
      recordRedFlag('STATE_RISK_WARNING', row.symbol, seenDate);
    }

    const extraRedFlags = options?.newsRedFlagsBySymbol?.[row.symbol];
    if (Array.isArray(extraRedFlags) && extraRedFlags.length > 0) {
      for (const headline of extraRedFlags.slice(0, 2)) {
        const cleanHeadline = headline.trim().slice(0, 90);
        if (cleanHeadline) {
          recordRedFlag('NEWS_RED_FLAG', `${row.symbol}: ${cleanHeadline}`, seenDate);
        }
      }
    }
  }

  const setupStats: Record<string, SetupEpisodicStats> = {};
  for (const [setupType, d] of setupAccum.entries()) {
    const winRatePct =
      d.evaluatedCount > 0 ? round1((d.winCount / d.evaluatedCount) * 100) : null;
    const avgReturnPct =
      d.returnCount > 0 ? round2(d.returnSum / d.returnCount) : null;
    setupStats[setupType] = {
      setupType,
      totalObserved: d.totalObserved,
      triggeredCount: d.triggeredCount,
      evaluatedCount: d.evaluatedCount,
      openCount: d.openCount,
      missedExpiredCount: d.missedExpiredCount,
      invalidatedCount: d.invalidatedCount,
      winCount: d.winCount,
      lossCount: d.lossCount,
      breakevenCount: d.breakevenCount,
      t1HitCount: d.t1HitCount,
      t2HitCount: d.t2HitCount,
      slHitCount: d.slHitCount,
      winRatePct,
      avgReturnPct,
    };
  }

  const sectorPerformance: Record<string, SectorEpisodicStats> = {};
  const sortedSectors = Array.from(sectorAccum.entries())
    .sort((a, b) => b[1].totalObserved - a[1].totalObserved)
    .slice(0, 20);
  for (const [sector, d] of sortedSectors) {
    sectorPerformance[sector] = {
      sector,
      totalObserved: d.totalObserved,
      triggeredCount: d.triggeredCount,
      evaluatedCount: d.evaluatedCount,
      winCount: d.winCount,
      lossCount: d.lossCount,
      winRatePct: d.evaluatedCount > 0 ? round1((d.winCount / d.evaluatedCount) * 100) : null,
      avgReturnPct: d.returnCount > 0 ? round2(d.returnSum / d.returnCount) : null,
    };
  }

  const overallWinRatePct =
    overallEvaluated > 0 ? round1((overallWins / overallEvaluated) * 100) : null;
  const overallAvgReturnPct =
    overallReturnCount > 0 ? round2(overallReturnSum / overallReturnCount) : null;

  const regimeHistory: Record<string, MarketRegimeEpisodicStats> = {
    ...(previousMemory?.regimeHistory ?? {}),
  };
  if (marketRegime && windowEndDate) {
    const prevRegime = regimeHistory[marketRegime];
    const isNewDate = !prevRegime || prevRegime.latestDate !== windowEndDate;
    regimeHistory[marketRegime] = {
      regime: marketRegime,
      sessionsRecorded: (prevRegime?.sessionsRecorded ?? 0) + (isNewDate ? 1 : 0),
      latestDate: windowEndDate,
      lastWinRatePct: overallWinRatePct,
      lastAvgReturnPct: overallAvgReturnPct,
    };
  }

  const newsRedFlags: NewsRedFlagPattern[] = Array.from(redFlagAccum.entries())
    .map(([pattern, data]) => ({
      pattern,
      count: data.count,
      examples: Array.from(data.examples),
      lastSeenDate: data.lastSeenDate,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const recentFailurePatterns = Array.from(failureCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([reason, count]) => `${reason} (${count}x)`);

  const keyLessons = buildCompactLessons({
    setupStats,
    sectorPerformance,
    overallWinRatePct,
    evaluatedCount: overallEvaluated,
    marketRegime,
    newsRedFlags,
    recentFailurePatterns,
  });

  return {
    schemaVersion: 1,
    lastUpdatedUtc: new Date().toISOString(),
    windowStartDate,
    windowEndDate,
    marketRegime,
    totalLogbookEntriesAnalyzed: rows.length,
    triggeredCount: overallTriggered,
    evaluatedCount: overallEvaluated,
    overallWinRatePct,
    overallAvgReturnPct,
    setupStats,
    sectorPerformance,
    regimeHistory,
    newsRedFlags,
    keyLessons,
    recentFailurePatterns,
  };
}

export function updateMemoryFromLogbook(
  logbook: RadarLogbookResponse,
  options?: UpdateAgentMemoryOptions
): AgentEpisodicMemory {
  const memoryPath = options?.memoryPath ?? DEFAULT_AGENT_MEMORY_PATH;
  const previous = loadAgentMemory(memoryPath);
  const updated = aggregateMemoryFromLogbook(logbook, previous, options);
  try {
    saveAgentMemory(updated, memoryPath);
    return { ...updated, persistenceStatus: 'PERSISTED', persistenceError: null };
  } catch (error) {
    return {
      ...updated,
      persistenceStatus: 'NOT_PERSISTED',
      persistenceError: error instanceof Error ? error.message.slice(0, 240) : 'Unknown memory persistence failure',
    };
  }
}
