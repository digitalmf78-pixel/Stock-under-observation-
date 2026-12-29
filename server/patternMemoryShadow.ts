import fs from 'node:fs';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { resolveAvwapProxyReadOnly } from './stockBehaviorLedger.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { classifyRrgQuadrant } from './sectorRotationAnalytics.ts';

export const PATTERN_MEMORY_SHADOW_PATH = path.join(
  process.cwd(),
  'data',
  'pattern_memory_shadow.json'
);

export const PATTERN_MEMORY_SCHEMA_VERSION = 1 as const;
export const PATTERN_MEMORY_SHADOW_CAP_PCT = 50 as const;
export const PATTERN_MEMORY_DEFAULT_MAX_ENTRIES_PER_INGEST = 4000;
export const PATTERN_MEMORY_MAX_TOTAL_ENTRIES = 12000;
export const PATTERN_MEMORY_DEFAULT_MAX_AS_OF = '2026-12-22';

export type PatternMemoryHorizon = 'T+5' | 'T+10' | 'T+21';
export type PatternMemoryOutcome = 'WIN' | 'SL_HIT' | 'FLAT';
export type PatternMemoryRegime = 'NORMAL' | 'CAUTION_50_PCT' | 'UNKNOWN';
export type PatternMemoryOverextensionFlag = 'OVEREXTENDED_NO_CHASE' | 'OK' | 'UNAVAILABLE';
export type CatalystCacheBiasFlag = 'ROLLING_CACHE_BIASED' | 'PIT_VERIFIED' | 'UNAVAILABLE';
export type PatternClusterSampleFlag =
  | 'LOW_SAMPLE'
  | 'INSUFFICIENT_FOR_REVIEW'
  | 'READY_FOR_HUMAN_REVIEW';

export interface PatternMemoryEntrySnapshot {
  rvol: number | null;
  delivPer: number | null;
  rsi14: number | null;
  distFromEma21Pct: number | null;
  overextensionFlag: PatternMemoryOverextensionFlag;
  avwapState: string | null;
  weeklyRrgState: string | null;
  catalystVerified: boolean | null;
}

export interface PatternMemoryEntry {
  id: string;
  symbol: string;
  sessionDate: string;
  exitDate: string | null;
  horizon: PatternMemoryHorizon;
  forwardSessionCount?: number;
  outcome: PatternMemoryOutcome;
  outcomeBasis?: 'FIXED_MAE_7PCT_RESEARCH_THRESHOLD' | 'LEGACY_UNSPECIFIED';
  forwardReturnPct: number | null;
  maePct: number | null;
  slTag: string | null;
  regime: PatternMemoryRegime;
  entrySnapshot: PatternMemoryEntrySnapshot;
  quietAccumulation: boolean;
  climaxRvolFlag: boolean;
  catalystCacheBiasFlag: CatalystCacheBiasFlag;
  publishedAt: string | null;
  horizonGuard: 'T_PLUS_1_TO_T_PLUS_21_SWING';
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: typeof PATTERN_MEMORY_SHADOW_CAP_PCT;
    autoBoostBlocked: true;
    neverAutoPromote: true;
  };
  recordedAtUtc: string;
}

export interface PatternMemoryStore {
  schemaVersion: typeof PATTERN_MEMORY_SCHEMA_VERSION;
  shadowOnly: true;
  autoBoostBlocked: true;
  maxConfidenceCapPct: typeof PATTERN_MEMORY_SHADOW_CAP_PCT;
  horizonIsolatedFrom12mBroker: true;
  appendOnly: true;
  lastUpdatedUtc: string | null;
  entries: PatternMemoryEntry[];
}

export interface PatternMemoryEntryInput {
  symbol: string;
  sessionDate: string;
  exitDate?: string | null;
  horizon: PatternMemoryHorizon;
  forwardSessionCount?: number;
  outcome: PatternMemoryOutcome;
  forwardReturnPct: number | null;
  maePct: number | null;
  slTag?: string | null;
  regime?: PatternMemoryRegime;
  entrySnapshot: Partial<PatternMemoryEntrySnapshot>;
  catalystSourceHint?: 'PIT_VERIFIED' | 'ROLLING_CACHE' | 'NONE' | null;
  publishedAt?: string | null;
}

export interface PatternMemoryClusterRow {
  clusterKey: string;
  horizon: PatternMemoryHorizon;
  regime: PatternMemoryRegime;
  quietAccumulation: boolean;
  climaxRvolFlag: boolean;
  overextensionFlag: PatternMemoryOverextensionFlag;
  catalystCacheBiasFlag: CatalystCacheBiasFlag;
  n: number;
  uniqueSymbolCount: number;
  winCount: number;
  slHitCount: number;
  flatCount: number;
  winRatePct: number | null;
  slHitRatePct: number | null;
  avgReturnPct: number | null;
  medianReturnPct: number | null;
  avgMaePct: number | null;
  sampleFlag: PatternClusterSampleFlag;
  biasWarning: string | null;
  autoPromoteBlocked: true;
  shadowCapPct: typeof PATTERN_MEMORY_SHADOW_CAP_PCT;
}

export interface PatternMemorySummary {
  readOnly: true;
  shadowOnly: true;
  autoBoostBlocked: true;
  neverAutoPromote: true;
  capPct: typeof PATTERN_MEMORY_SHADOW_CAP_PCT;
  horizonFilter: PatternMemoryHorizon | 'ALL';
  totalEntries: number;
  filteredEntries: number;
  lastUpdatedUtc: string | null;
  byHorizon: Record<
    PatternMemoryHorizon,
    {
      n: number;
      uniqueSymbolCount: number;
      winRatePct: number | null;
      slHitRatePct: number | null;
      avgReturnPct: number | null;
      sampleFlag: PatternClusterSampleFlag;
    }
  >;
  clusters: PatternMemoryClusterRow[];
  recentEntries: PatternMemoryEntry[];
}

export interface PatternMemoryIngestResult {
  shadowOnly: true;
  appendOnly: true;
  autoBoostBlocked: true;
  capPct: typeof PATTERN_MEMORY_SHADOW_CAP_PCT;
  appendedCount: number;
  duplicateSkippedCount: number;
  rejectedCount: number;
  quarantinedSkippedCount: number;
  totalEntries: number;
  storePath: string;
}

const VALID_HORIZONS: ReadonlySet<string> = new Set(['T+5', 'T+10', 'T+21']);
const HORIZON_TO_DAYS: Readonly<Record<PatternMemoryHorizon, number>> = {
  'T+5': 5,
  'T+10': 10,
  'T+21': 21,
};
const VALID_OUTCOMES: ReadonlySet<string> = new Set(['WIN', 'SL_HIT', 'FLAT']);
const VALID_REGIMES: ReadonlySet<string> = new Set(['NORMAL', 'CAUTION_50_PCT', 'UNKNOWN']);

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(4)) : null;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function meanOrNull(vals: number[]): number | null {
  if (vals.length === 0) return null;
  return round2(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function medianOrNull(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return round2(s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

function extractIsoDatePrefix(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m) return null;
  return isValidIsoCalendarDateFast(m[1]) ? m[1] : null;
}

/** Use the first independently valid publication-date candidate, not merely the first non-null field. */
export function firstValidPatternMemoryDate(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    const date = extractIsoDatePrefix(candidate);
    if (date) return date;
  }
  return null;
}

const NSE_BHAV_MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

/** Parse the NSE sec_bhavdata_full DATE1 column (DD-MMM-YYYY) strictly. */
export function parseNseBhavDate1(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().replace(/^"|"$/g, '').match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
  if (!match) return null;
  const month = NSE_BHAV_MONTHS[match[2].toUpperCase()];
  if (!month) return null;
  const iso = `${match[3]}-${month}-${match[1]}`;
  return isValidIsoCalendarDateFast(iso) ? iso : null;
}

export function deriveOverextensionFlag(
  rsi14: number | null,
  distFromEma21Pct: number | null
): PatternMemoryOverextensionFlag {
  if (rsi14 === null && distFromEma21Pct === null) return 'UNAVAILABLE';
  if ((rsi14 !== null && rsi14 > 75) || (distFromEma21Pct !== null && distFromEma21Pct >= 7)) {
    return 'OVEREXTENDED_NO_CHASE';
  }
  return 'OK';
}

export function derivePatternFlags(params: {
  rvol: number | null;
  delivPer: number | null;
  catalystSourceHint?: 'PIT_VERIFIED' | 'ROLLING_CACHE' | 'NONE' | null;
  catalystVerified?: boolean | null;
}): {
  quietAccumulation: boolean;
  climaxRvolFlag: boolean;
  catalystCacheBiasFlag: CatalystCacheBiasFlag;
} {
  const quietAccumulation =
    params.delivPer !== null &&
    params.delivPer >= 60 &&
    params.rvol !== null &&
    params.rvol < 1.5;
  const climaxRvolFlag = params.rvol !== null && params.rvol >= 2.0;

  let catalystCacheBiasFlag: CatalystCacheBiasFlag = 'UNAVAILABLE';
  if (params.catalystSourceHint === 'ROLLING_CACHE') {
    catalystCacheBiasFlag = 'ROLLING_CACHE_BIASED';
  } else if (params.catalystSourceHint === 'PIT_VERIFIED' && params.catalystVerified === true) {
    catalystCacheBiasFlag = 'PIT_VERIFIED';
  }

  return { quietAccumulation, climaxRvolFlag, catalystCacheBiasFlag };
}

export function classifySampleFlag(n: number): PatternClusterSampleFlag {
  if (n < 20) return 'LOW_SAMPLE';
  if (n < 30) return 'INSUFFICIENT_FOR_REVIEW';
  return 'READY_FOR_HUMAN_REVIEW';
}

function makeEmptyStore(): PatternMemoryStore {
  return {
    schemaVersion: PATTERN_MEMORY_SCHEMA_VERSION,
    shadowOnly: true,
    autoBoostBlocked: true,
    maxConfidenceCapPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
    horizonIsolatedFrom12mBroker: true,
    appendOnly: true,
    lastUpdatedUtc: null,
    entries: [],
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isNullableFiniteNumber(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isValidStoredPatternMemoryEntry(value: unknown): value is PatternMemoryEntry {
  if (!isPlainRecord(value) || !isPlainRecord(value.entrySnapshot) || !isPlainRecord(value.shadowGuard)) return false;
  const snapshot = value.entrySnapshot;
  const guard = value.shadowGuard;
  const symbol = typeof value.symbol === 'string' ? value.symbol.trim().toUpperCase() : '';
  const sessionDate = typeof value.sessionDate === 'string' ? value.sessionDate : '';
  const horizon = value.horizon;
  const publishedAt = value.publishedAt;
  const exitDate = value.exitDate;
  return Boolean(
    typeof value.id === 'string' && value.id.trim() && symbol && /^[A-Z0-9._&-]{1,24}$/.test(symbol) &&
    isValidIsoCalendarDateFast(sessionDate) && VALID_HORIZONS.has(String(horizon)) &&
    (value.forwardSessionCount === undefined || (typeof value.forwardSessionCount === 'number' && value.forwardSessionCount === HORIZON_TO_DAYS[horizon as PatternMemoryHorizon])) &&
    VALID_OUTCOMES.has(String(value.outcome)) &&
    (value.outcomeBasis === undefined || value.outcomeBasis === 'FIXED_MAE_7PCT_RESEARCH_THRESHOLD' || value.outcomeBasis === 'LEGACY_UNSPECIFIED') &&
    VALID_REGIMES.has(String(value.regime)) &&
    (exitDate === null || (typeof exitDate === 'string' && isValidIsoCalendarDateFast(exitDate))) &&
    isNullableFiniteNumber(value.forwardReturnPct) && isNullableFiniteNumber(value.maePct) &&
    (value.slTag === null || typeof value.slTag === 'string') &&
    typeof value.quietAccumulation === 'boolean' && typeof value.climaxRvolFlag === 'boolean' &&
    ['ROLLING_CACHE_BIASED', 'PIT_VERIFIED', 'UNAVAILABLE'].includes(String(value.catalystCacheBiasFlag)) &&
    (publishedAt === null || (typeof publishedAt === 'string' && isValidIsoCalendarDateFast(publishedAt) && publishedAt <= sessionDate)) &&
    value.horizonGuard === 'T_PLUS_1_TO_T_PLUS_21_SWING' &&
    guard.observationStatus === 'SHADOW_UNVERIFIED' && guard.autoBoostBlocked === true && guard.neverAutoPromote === true &&
    typeof guard.capPct === 'number' && Number.isFinite(guard.capPct) && guard.capPct >= 0 && guard.capPct <= PATTERN_MEMORY_SHADOW_CAP_PCT &&
    typeof value.recordedAtUtc === 'string' && Number.isFinite(Date.parse(value.recordedAtUtc)) &&
    ['OVEREXTENDED_NO_CHASE', 'OK', 'UNAVAILABLE'].includes(String(snapshot.overextensionFlag)) &&
    isNullableFiniteNumber(snapshot.rvol) && isNullableFiniteNumber(snapshot.delivPer) &&
    isNullableFiniteNumber(snapshot.rsi14) && isNullableFiniteNumber(snapshot.distFromEma21Pct) &&
    (snapshot.avwapState === null || typeof snapshot.avwapState === 'string') &&
    (snapshot.weeklyRrgState === null || typeof snapshot.weeklyRrgState === 'string') &&
    (snapshot.catalystVerified === null || typeof snapshot.catalystVerified === 'boolean')
  );
}

function isValidStore(parsed: unknown): parsed is PatternMemoryStore {
  if (!isPlainRecord(parsed)) return false;
  return (
    parsed.schemaVersion === PATTERN_MEMORY_SCHEMA_VERSION &&
    parsed.shadowOnly === true &&
    parsed.autoBoostBlocked === true &&
    parsed.maxConfidenceCapPct === PATTERN_MEMORY_SHADOW_CAP_PCT &&
    parsed.horizonIsolatedFrom12mBroker === true &&
    parsed.appendOnly === true &&
    (parsed.lastUpdatedUtc === null || (typeof parsed.lastUpdatedUtc === 'string' && Number.isFinite(Date.parse(parsed.lastUpdatedUtc)))) &&
    Array.isArray(parsed.entries) && parsed.entries.every(isValidStoredPatternMemoryEntry)
  );
}

export function loadPatternMemoryStore(
  filePath: string = PATTERN_MEMORY_SHADOW_PATH
): PatternMemoryStore {
  return readJsonSafe<PatternMemoryStore>(filePath, makeEmptyStore(), {
    validate: isValidStore,
    throwOnCorruptWithoutBackup: true,
  });
}

function makeEntryId(symbol: string, sessionDate: string, horizon: PatternMemoryHorizon): string {
  return `${symbol}|${sessionDate}|${horizon}`;
}

export type PatternMemoryIngestCutoffResult =
  | { ok: true; maxAsOfDate: string }
  | { ok: false; status: 400 | 503; error: 'INVALID_AS_OF_DATE' | 'VALIDATED_SCANNER_SESSION_UNAVAILABLE' };

export function resolvePatternMemoryIngestCutoff(
  latestAllowed: unknown,
  requestedAsOf?: unknown
): PatternMemoryIngestCutoffResult {
  if (typeof latestAllowed !== 'string' || !isValidIsoCalendarDateFast(latestAllowed)) {
    return { ok: false, status: 503, error: 'VALIDATED_SCANNER_SESSION_UNAVAILABLE' };
  }
  if (requestedAsOf === undefined || requestedAsOf === null) {
    return { ok: true, maxAsOfDate: latestAllowed };
  }
  if (typeof requestedAsOf !== 'string' || !isValidIsoCalendarDateFast(requestedAsOf.trim())) {
    return { ok: false, status: 400, error: 'INVALID_AS_OF_DATE' };
  }
  const normalizedRequested = requestedAsOf.trim();
  return {
    ok: true,
    maxAsOfDate: normalizedRequested <= latestAllowed ? normalizedRequested : latestAllowed,
  };
}

export function normalizePatternMemoryEntry(
  input: PatternMemoryEntryInput,
  options?: { maxAsOfDate?: string; nowUtc?: string }
): { ok: true; entry: PatternMemoryEntry } | { ok: false; reason: string } {
  const maxAsOfDate =
    options?.maxAsOfDate && isValidIsoCalendarDateFast(options.maxAsOfDate)
      ? options.maxAsOfDate
      : PATTERN_MEMORY_DEFAULT_MAX_AS_OF;

  const symbol = typeof input.symbol === 'string' ? input.symbol.trim().toUpperCase() : '';
  if (!symbol || !/^[A-Z0-9._&-]{1,24}$/.test(symbol)) {
    return { ok: false, reason: 'INVALID_SYMBOL' };
  }
  const sessionDate = extractIsoDatePrefix(input.sessionDate);
  if (!sessionDate) return { ok: false, reason: 'INVALID_SESSION_DATE' };
  if (sessionDate > maxAsOfDate) return { ok: false, reason: 'FUTURE_SESSION_DATE_PIT_BLOCKED' };

  if (!VALID_HORIZONS.has(String(input.horizon))) {
    return { ok: false, reason: 'INVALID_OR_ISOLATED_HORIZON' };
  }
  const horizon = input.horizon;

  if (!VALID_OUTCOMES.has(String(input.outcome))) {
    return { ok: false, reason: 'INVALID_OUTCOME' };
  }
  const outcome = input.outcome;
  const forwardSessionCount = input.forwardSessionCount;
  if (forwardSessionCount !== HORIZON_TO_DAYS[horizon]) {
    return { ok: false, reason: 'HORIZON_SESSION_COUNT_MISMATCH' };
  }

  const rawRegime = input.regime ?? 'UNKNOWN';
  const regime: PatternMemoryRegime = VALID_REGIMES.has(String(rawRegime))
    ? (rawRegime as PatternMemoryRegime)
    : 'UNKNOWN';

  // PIT check on publishedAt if supplied
  let publishedAt: string | null = null;
  if (input.publishedAt !== undefined && input.publishedAt !== null && input.publishedAt !== '') {
    const pubDate = extractIsoDatePrefix(input.publishedAt);
    if (!pubDate || pubDate > sessionDate) {
      return { ok: false, reason: 'FUTURE_OR_INVALID_PUBLISHED_AT_PIT_BLOCKED' };
    }
    publishedAt = pubDate;
  }

  const exitDateRaw = input.exitDate ? extractIsoDatePrefix(input.exitDate) : null;
  if (!exitDateRaw || exitDateRaw <= sessionDate || exitDateRaw > maxAsOfDate) {
    return { ok: false, reason: 'INVALID_OR_IMMATURE_EXIT_DATE' };
  }

  const rawSnap = input.entrySnapshot ?? {};
  const rvol = finiteOrNull(rawSnap.rvol);
  const delivPer = finiteOrNull(rawSnap.delivPer);
  const rsi14 = finiteOrNull(rawSnap.rsi14);
  const distFromEma21Pct = finiteOrNull(rawSnap.distFromEma21Pct);
  const overextensionFlag = deriveOverextensionFlag(rsi14, distFromEma21Pct);
  const avwapState =
    typeof rawSnap.avwapState === 'string' && rawSnap.avwapState.trim()
      ? rawSnap.avwapState.trim().toUpperCase().slice(0, 32)
      : null;
  const weeklyRrgState =
    typeof rawSnap.weeklyRrgState === 'string' && rawSnap.weeklyRrgState.trim()
      ? rawSnap.weeklyRrgState.trim().toUpperCase().slice(0, 32)
      : null;

  // Never coerce rolling-cache matches into verified=true
  const catalystVerified: boolean | null =
    input.catalystSourceHint === 'ROLLING_CACHE'
      ? false
      : typeof rawSnap.catalystVerified === 'boolean'
        ? rawSnap.catalystVerified
        : null;

  const { quietAccumulation, climaxRvolFlag, catalystCacheBiasFlag } = derivePatternFlags({
    rvol,
    delivPer,
    catalystSourceHint: input.catalystSourceHint ?? null,
    catalystVerified,
  });

  const forwardReturnPct = finiteOrNull(input.forwardReturnPct);
  const maePct = finiteOrNull(input.maePct);
  if (forwardReturnPct === null || maePct === null) {
    return { ok: false, reason: 'INCOMPLETE_RESOLVED_OUTCOME_METRICS' };
  }
  const outcomeMetricsConsistent =
    outcome === 'SL_HIT'
      ? maePct <= -7
      : outcome === 'WIN'
        ? forwardReturnPct > 0 && maePct > -7
        : forwardReturnPct <= 0 && maePct > -7;
  if (!outcomeMetricsConsistent) {
    return { ok: false, reason: 'OUTCOME_METRICS_MISMATCH' };
  }
  const slTag =
    typeof input.slTag === 'string' && input.slTag.trim()
      ? input.slTag.trim().toUpperCase().slice(0, 40)
      : null;

  const id = makeEntryId(symbol, sessionDate, horizon);
  return {
    ok: true,
    entry: {
      id,
      symbol,
      sessionDate,
      exitDate: exitDateRaw,
      horizon,
      forwardSessionCount,
      outcome,
      outcomeBasis: 'FIXED_MAE_7PCT_RESEARCH_THRESHOLD',
      forwardReturnPct,
      maePct,
      slTag,
      regime,
      entrySnapshot: {
        rvol,
        delivPer,
        rsi14,
        distFromEma21Pct,
        overextensionFlag,
        avwapState,
        weeklyRrgState,
        catalystVerified,
      },
      quietAccumulation,
      climaxRvolFlag,
      catalystCacheBiasFlag,
      publishedAt,
      horizonGuard: 'T_PLUS_1_TO_T_PLUS_21_SWING',
      shadowGuard: {
        observationStatus: 'SHADOW_UNVERIFIED',
        capPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
        autoBoostBlocked: true,
        neverAutoPromote: true,
      },
      recordedAtUtc: options?.nowUtc ?? new Date().toISOString(),
    },
  };
}

/**
 * Strictly append-only write: never mutates or deletes existing entries,
 * deduplicating by symbol|sessionDate|horizon under canonical file lock.
 */
export async function appendPatternMemoryEntries(
  inputs: ReadonlyArray<PatternMemoryEntryInput>,
  options?: {
    storePath?: string;
    maxAsOfDate?: string;
    maxTotalEntries?: number;
    nowUtc?: string;
  }
): Promise<PatternMemoryIngestResult> {
  const storePath = options?.storePath ?? PATTERN_MEMORY_SHADOW_PATH;
  const maxTotal = options?.maxTotalEntries ?? PATTERN_MEMORY_MAX_TOTAL_ENTRIES;
  const nowUtc = options?.nowUtc ?? new Date().toISOString();

  return withFileLock(storePath, () => {
    const store = loadPatternMemoryStore(storePath);
    const existingIds = new Set(store.entries.map((e) => e.id));
    let appendedCount = 0;
    let duplicateSkippedCount = 0;
    let rejectedCount = 0;

    const toAppend: PatternMemoryEntry[] = [];
    for (const raw of inputs) {
      if (store.entries.length + toAppend.length >= maxTotal) {
        rejectedCount += 1;
        continue;
      }
      const norm = normalizePatternMemoryEntry(raw, {
        maxAsOfDate: options?.maxAsOfDate,
        nowUtc,
      });
      if (!norm.ok) {
        rejectedCount += 1;
        continue;
      }
      if (existingIds.has(norm.entry.id)) {
        duplicateSkippedCount += 1;
        continue;
      }
      existingIds.add(norm.entry.id);
      toAppend.push(norm.entry);
      appendedCount += 1;
    }

    if (toAppend.length > 0) {
      const nextStore: PatternMemoryStore = {
        ...store,
        schemaVersion: PATTERN_MEMORY_SCHEMA_VERSION,
        shadowOnly: true,
        autoBoostBlocked: true,
        maxConfidenceCapPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
        horizonIsolatedFrom12mBroker: true,
        appendOnly: true,
        lastUpdatedUtc: nowUtc,
        entries: [...store.entries, ...toAppend],
      };
      atomicWriteJsonSync(storePath, nextStore, {
        pretty: false,
        preserveBackup: true,
        validate: isValidStore,
      });
      return {
        shadowOnly: true,
        appendOnly: true,
        autoBoostBlocked: true,
        capPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
        appendedCount,
        duplicateSkippedCount,
        rejectedCount,
        quarantinedSkippedCount: 0,
        totalEntries: nextStore.entries.length,
        storePath,
      };
    }

    return {
      shadowOnly: true,
      appendOnly: true,
      autoBoostBlocked: true,
      capPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
      appendedCount: 0,
      duplicateSkippedCount,
      rejectedCount,
      quarantinedSkippedCount: 0,
      totalEntries: store.entries.length,
      storePath,
    };
  });
}

export function summarizePatternMemoryClusters(
  entries: ReadonlyArray<PatternMemoryEntry>,
  options?: {
    horizon?: PatternMemoryHorizon | 'ALL';
    recentLimit?: number;
    lastUpdatedUtc?: string | null;
  }
): PatternMemorySummary {
  const horizonFilter: PatternMemoryHorizon | 'ALL' =
    options?.horizon && options.horizon !== 'ALL' && VALID_HORIZONS.has(options.horizon)
      ? options.horizon
      : 'ALL';
  const recentLimit = Math.min(200, Math.max(0, Math.floor(options?.recentLimit ?? 25)));

  const filtered =
    horizonFilter === 'ALL' ? entries : entries.filter((e) => e.horizon === horizonFilter);

  const byHorizon = {} as PatternMemorySummary['byHorizon'];
  for (const h of ['T+5', 'T+10', 'T+21'] as PatternMemoryHorizon[]) {
    const sub = entries.filter((e) => e.horizon === h);
    const n = sub.length;
    const uniqueSymbolCount = new Set(sub.map((e) => e.symbol)).size;
    const wins = sub.filter((e) => e.outcome === 'WIN').length;
    const sls = sub.filter((e) => e.outcome === 'SL_HIT').length;
    const rets = sub
      .map((e) => e.forwardReturnPct)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    byHorizon[h] = {
      n,
      uniqueSymbolCount,
      winRatePct: n > 0 ? round2((wins * 100) / n) : null,
      slHitRatePct: n > 0 ? round2((sls * 100) / n) : null,
      avgReturnPct: meanOrNull(rets),
      sampleFlag: classifySampleFlag(uniqueSymbolCount),
    };
  }

  const groups = new Map<
    string,
    {
      horizon: PatternMemoryHorizon;
      regime: PatternMemoryRegime;
      quietAccumulation: boolean;
      climaxRvolFlag: boolean;
      overextensionFlag: PatternMemoryOverextensionFlag;
      catalystCacheBiasFlag: CatalystCacheBiasFlag;
      items: PatternMemoryEntry[];
    }
  >();

  for (const e of filtered) {
    const key = [
      e.horizon,
      e.regime,
      e.quietAccumulation ? 'QUIET' : 'NON_QUIET',
      e.climaxRvolFlag ? 'CLIMAX' : 'NORMAL_RVOL',
      e.entrySnapshot.overextensionFlag,
      e.catalystCacheBiasFlag,
    ].join('|');
    let g = groups.get(key);
    if (!g) {
      g = {
        horizon: e.horizon,
        regime: e.regime,
        quietAccumulation: e.quietAccumulation,
        climaxRvolFlag: e.climaxRvolFlag,
        overextensionFlag: e.entrySnapshot.overextensionFlag,
        catalystCacheBiasFlag: e.catalystCacheBiasFlag,
        items: [],
      };
      groups.set(key, g);
    }
    g.items.push(e);
  }

  const clusters: PatternMemoryClusterRow[] = Array.from(groups.entries())
    .map(([clusterKey, g]) => {
      const n = g.items.length;
      const uniqueSymbolCount = new Set(g.items.map((e) => e.symbol)).size;
      const winCount = g.items.filter((e) => e.outcome === 'WIN').length;
      const slHitCount = g.items.filter((e) => e.outcome === 'SL_HIT').length;
      const flatCount = g.items.filter((e) => e.outcome === 'FLAT').length;
      const rets = g.items
        .map((e) => e.forwardReturnPct)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const maes = g.items
        .map((e) => e.maePct)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      return {
        clusterKey,
        horizon: g.horizon,
        regime: g.regime,
        quietAccumulation: g.quietAccumulation,
        climaxRvolFlag: g.climaxRvolFlag,
        overextensionFlag: g.overextensionFlag,
        catalystCacheBiasFlag: g.catalystCacheBiasFlag,
        n,
        uniqueSymbolCount,
        winCount,
        slHitCount,
        flatCount,
        winRatePct: n > 0 ? round2((winCount * 100) / n) : null,
        slHitRatePct: n > 0 ? round2((slHitCount * 100) / n) : null,
        avgReturnPct: meanOrNull(rets),
        medianReturnPct: medianOrNull(rets),
        avgMaePct: meanOrNull(maes),
        sampleFlag: classifySampleFlag(uniqueSymbolCount),
        biasWarning:
          g.catalystCacheBiasFlag === 'ROLLING_CACHE_BIASED'
            ? 'ROLLING_CACHE_BIASED: Do not treat as unbiased historical alpha'
            : null,
        autoPromoteBlocked: true as const,
        shadowCapPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
      };
    })
    .sort((a, b) => b.n - a.n || a.clusterKey.localeCompare(b.clusterKey));

  const recentEntries =
    recentLimit > 0
      ? [...filtered]
          .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate) || a.symbol.localeCompare(b.symbol))
          .slice(0, recentLimit)
      : [];

  return {
    readOnly: true,
    shadowOnly: true,
    autoBoostBlocked: true,
    neverAutoPromote: true,
    capPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
    horizonFilter,
    totalEntries: entries.length,
    filteredEntries: filtered.length,
    lastUpdatedUtc: options?.lastUpdatedUtc ?? null,
    byHorizon,
    clusters,
    recentEntries,
  };
}

export function getPatternMemorySummaryReadOnly(options?: {
  storePath?: string;
  horizon?: PatternMemoryHorizon | 'ALL';
  recentLimit?: number;
}): PatternMemorySummary {
  const store = loadPatternMemoryStore(options?.storePath ?? PATTERN_MEMORY_SHADOW_PATH);
  return summarizePatternMemoryClusters(store.entries, {
    horizon: options?.horizon,
    recentLimit: options?.recentLimit,
    lastUpdatedUtc: store.lastUpdatedUtc,
  });
}

function getIsoWeekKey(iso: string): string {
  const dt = new Date(`${iso}T00:00:00Z`);
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function smaAt(arr: number[], idx: number, win: number): number | null {
  if (idx - win + 1 < 0) return null;
  let sum = 0;
  for (let i = idx - win + 1; i <= idx; i += 1) sum += arr[i];
  return sum / win;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface SnapshotRowRaw {
  symbol?: string;
  sector?: string;
  rvol?: number | null;
  delivPer?: number | null;
  rsi14?: number | null;
  ema21?: number | null;
}

/**
 * Strictly READ-ONLY builder reading existing snapshots, bhav CSVs (one file at a time),
 * NIFTY50 cache, spike_casebook, and rolling catalyst/news caches — NEVER mutating any
 * source file. Flags rolling cache matches explicitly as ROLLING_CACHE_BIASED.
 */
export function buildResolvedPatternMemoryFromDiskReadOnly(options?: {
  rootDir?: string;
  maxAsOfDate?: string;
  maxEntries?: number;
}): { candidates: PatternMemoryEntryInput[]; quarantinedSkippedCount: number } {
  const rootDir = options?.rootDir ?? process.cwd();
  const maxAsOfDate =
    options?.maxAsOfDate && isValidIsoCalendarDateFast(options.maxAsOfDate)
      ? options.maxAsOfDate
      : PATTERN_MEMORY_DEFAULT_MAX_AS_OF;
  const maxEntries = Math.min(
    PATTERN_MEMORY_MAX_TOTAL_ENTRIES,
    Math.max(1, Math.floor(options?.maxEntries ?? PATTERN_MEMORY_DEFAULT_MAX_ENTRIES_PER_INGEST))
  );

  const researchDir = path.join(rootDir, 'data', 'research');
  const delivDir = path.join(rootDir, 'data', 'cache', 'delivery');
  const t12Path = path.join(researchDir, 't1_t2_daily_snapshots.json');
  if (!fs.existsSync(t12Path) || !fs.existsSync(delivDir)) {
    return { candidates: [], quarantinedSkippedCount: 0 };
  }

  const t12Raw = readJsonSafe<{ snapshotsByDate?: Record<string, SnapshotRowRaw[]> }>(t12Path, {});
  const snaps = t12Raw.snapshotsByDate ?? {};
  const snapDates = Object.keys(snaps)
    .filter((d) => isValidIsoCalendarDateFast(d) && d <= maxAsOfDate)
    .sort();
  if (snapDates.length === 0) return { candidates: [], quarantinedSkippedCount: 0 };

  const niftyRaw = readJsonSafe<{ bars?: Array<{ date: string; close: number }> }>(
    path.join(researchDir, 'nifty50_benchmark_cache.json'),
    {}
  );
  const niftyBars = (niftyRaw.bars ?? [])
    .filter((b) => isValidIsoCalendarDateFast(b.date) && b.date <= maxAsOfDate && Number.isFinite(b.close))
    .sort((a, b) => a.date.localeCompare(b.date));
  const niftyCloseByDate = new Map(niftyBars.map((b) => [b.date, b.close]));
  const niftyRegimeByDate = new Map<string, PatternMemoryRegime>();
  for (let i = 0; i < niftyBars.length; i += 1) {
    if (i < 19) {
      niftyRegimeByDate.set(niftyBars[i].date, 'UNKNOWN');
    } else {
      let sum = 0;
      for (let j = i - 19; j <= i; j += 1) sum += niftyBars[j].close;
      niftyRegimeByDate.set(
        niftyBars[i].date,
        niftyBars[i].close >= sum / 20 ? 'NORMAL' : 'CAUTION_50_PCT'
      );
    }
  }

  const spikeRaw = readJsonSafe<{
    cases?: Array<{ symbol?: string; spikeDate?: string; catalystVerified?: boolean }>;
  }>(path.join(researchDir, 'spike_casebook.json'), {});
  const spikeVerifiedBySym = new Map<string, string[]>();
  for (const c of spikeRaw.cases ?? []) {
    if (c.symbol && c.catalystVerified === true && c.spikeDate && isValidIsoCalendarDateFast(c.spikeDate)) {
      const sym = c.symbol.trim().toUpperCase();
      const arr = spikeVerifiedBySym.get(sym) ?? [];
      arr.push(c.spikeDate);
      spikeVerifiedBySym.set(sym, arr);
    }
  }

  // Rolling caches: ONLY read to tag ROLLING_CACHE_BIASED (never treated as unbiased PIT alpha)
  const catRaw = readJsonSafe<{
    bySymbol?: Record<
      string,
      { announcements?: Array<{ date?: string }>; news7D?: Array<{ publishedAtUtc?: string }> }
    >;
  }>(path.join(researchDir, 'catalysts_cache.json'), {});
  const newsRaw = readJsonSafe<{
    entries?: Record<
      string,
      { items?: Array<{ publishedAtUtc?: string; publishedAt?: string; pubDate?: string; date?: string }> }
    >;
  }>(path.join(researchDir, 'daily_stock_news_cache.json'), {});
  const rollingDatesBySym = new Map<string, string[]>();
  for (const [symRaw, val] of Object.entries(catRaw.bySymbol ?? {})) {
    const sym = symRaw.trim().toUpperCase();
    const dates = rollingDatesBySym.get(sym) ?? [];
    for (const a of val.announcements ?? []) {
      const d = extractIsoDatePrefix(a.date);
      if (d) dates.push(d);
    }
    for (const n of val.news7D ?? []) {
      const d = extractIsoDatePrefix(n.publishedAtUtc);
      if (d) dates.push(d);
    }
    if (dates.length > 0) rollingDatesBySym.set(sym, dates);
  }
  for (const [symRaw, val] of Object.entries(newsRaw.entries ?? {})) {
    const sym = symRaw.trim().toUpperCase();
    const dates = rollingDatesBySym.get(sym) ?? [];
    for (const it of val.items ?? []) {
      const d = firstValidPatternMemoryDate(it.publishedAtUtc, it.publishedAt, it.pubDate, it.date);
      if (d) dates.push(d);
    }
    if (dates.length > 0) rollingDatesBySym.set(sym, dates);
  }

  // Collect bhav files <= maxAsOfDate
  const bhavFiles: Array<{ date: string; file: string }> = [];
  for (const fn of fs.readdirSync(delivDir)) {
    const m = fn.match(/^sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/);
    if (!m) continue;
    const iso = `${m[3]}-${m[2]}-${m[1]}`;
    if (iso <= maxAsOfDate) {
      bhavFiles.push({ date: iso, file: path.join(delivDir, fn) });
    }
  }
  bhavFiles.sort((a, b) => a.date.localeCompare(b.date));
  if (bhavFiles.length === 0) return { candidates: [], quarantinedSkippedCount: 0 };

  const bhavDates = bhavFiles.map((x) => x.date);
  const dateToIdx = new Map(bhavDates.map((d, i) => [d, i]));

  // Only keep symbols appearing on snapshot dates with at least T+5 maturity
  const eligibleSnapDates = snapDates.filter((d) => {
    const idx = dateToIdx.get(d);
    return idx !== undefined && idx + 5 < bhavDates.length;
  });
  const trackedSymbols = new Set<string>();
  const sectorBySymbol = new Map<string, string>();
  for (const d of eligibleSnapDates) {
    for (const r of snaps[d] ?? []) {
      const sym = String(r.symbol ?? '').trim().toUpperCase();
      if (!sym) continue;
      trackedSymbols.add(sym);
      if (r.sector && !sectorBySymbol.has(sym)) {
        sectorBySymbol.set(sym, r.sector);
      }
    }
  }
  if (trackedSymbols.size === 0) return { candidates: [], quarantinedSkippedCount: 0 };

  const histBySym = new Map<string, DailyBhavRow[]>();
  const seenEqDatesBySym = new Map<string, Set<string>>();
  const ambiguousEqDatesBySym = new Map<string, Set<string>>();
  const secDaily = new Map<string, Map<string, { sum: number; n: number }>>();

  // Bounded file-by-file parsing to keep peak VmRSS/VmHWM low
  for (const bf of bhavFiles) {
    const raw = fs.readFileSync(bf.file, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      const cols = line.split(',');
      if (cols.length < 15) continue;
      const rowDate = parseNseBhavDate1(cols[2]);
      if (!rowDate || rowDate !== bf.date) continue;
      const sym = cols[0].trim().toUpperCase();
      if (!trackedSymbols.has(sym)) continue;
      const series = cols[1].trim().toUpperCase();
      // Pattern horizons are measured only on canonical EQ trading bars.
      if (series !== 'EQ') continue;
      const seenDates = seenEqDatesBySym.get(sym) ?? new Set<string>();
      if (seenDates.has(bf.date)) {
        const ambiguousDates = ambiguousEqDatesBySym.get(sym) ?? new Set<string>();
        ambiguousDates.add(bf.date);
        ambiguousEqDatesBySym.set(sym, ambiguousDates);
        continue;
      }
      seenDates.add(bf.date);
      seenEqDatesBySym.set(sym, seenDates);
      const prevClose = Number.parseFloat(cols[3]);
      const open = Number.parseFloat(cols[4]);
      const high = Number.parseFloat(cols[5]);
      const low = Number.parseFloat(cols[6]);
      const close = Number.parseFloat(cols[8]);
      const qty = Number.parseFloat(cols[10]);
      const delivQty = Number.parseFloat(cols[13]);
      const delivPer = Number.parseFloat(cols[14]);
      if (!Number.isFinite(close) || close <= 0) continue;

      const sec = sectorBySymbol.get(sym);
      if (sec && Number.isFinite(prevClose) && prevClose > 0) {
        const ret = close / prevClose - 1;
        if (Math.abs(ret) < 0.35) {
          let sm = secDaily.get(sec);
          if (!sm) {
            sm = new Map();
            secDaily.set(sec, sm);
          }
          const st = sm.get(bf.date) ?? { sum: 0, n: 0 };
          st.sum += ret;
          st.n += 1;
          sm.set(bf.date, st);
        }
      }

      const avgPrice = Number.parseFloat(cols[9]);
      const turnoverLacs = Number.parseFloat(cols[11]);
      const trades = Number.parseFloat(cols[12]);

      let arr = histBySym.get(sym);
      if (!arr) {
        arr = [];
        histBySym.set(sym, arr);
      }
      arr.push({
        symbol: sym,
        series,
        date: bf.date,
        open: Number.isFinite(open) ? open : null,
        high: Number.isFinite(high) ? high : null,
        low: Number.isFinite(low) ? low : null,
        close,
        prevClose: Number.isFinite(prevClose) ? prevClose : null,
        avgPrice: Number.isFinite(avgPrice) ? avgPrice : null,
        volume: Number.isFinite(qty) ? qty : null,
        turnoverLacs: Number.isFinite(turnoverLacs) ? turnoverLacs : null,
        trades: Number.isFinite(trades) ? trades : null,
        delivQty: Number.isFinite(delivQty) ? delivQty : null,
        delivPer: Number.isFinite(delivPer) ? delivPer : null,
      });
    }
  }

  const weeklyRrgCache = new Map<string, string>();
  const getWeeklyRrg = (sector: string, asOfDate: string): string | null => {
    if (!sector) return null;
    const key = `${sector}|${asOfDate}`;
    const cached = weeklyRrgCache.get(key);
    if (cached !== undefined) return cached;
    const sm = secDaily.get(sector);
    if (!sm) return null;
    const cal = bhavDates.filter((d) => d <= asOfDate && niftyCloseByDate.has(d));
    const byWeek = new Map<string, string[]>();
    for (const d of cal) {
      const wk = getIsoWeekKey(d);
      const list = byWeek.get(wk) ?? [];
      list.push(d);
      byWeek.set(wk, list);
    }
    let wIdx = 100;
    const wRs: number[] = [];
    for (const wk of Array.from(byWeek.keys()).sort()) {
      const days = byWeek.get(wk)!;
      let wkRet = 1;
      let used = 0;
      for (const d of days) {
        const st = sm.get(d);
        if (st && st.n > 0) {
          wkRet *= 1 + st.sum / st.n;
          used += 1;
        }
      }
      const endDate = days[days.length - 1];
      const niftyClose = niftyCloseByDate.get(endDate);
      if (used > 0 && niftyClose && niftyClose > 0) {
        wIdx *= wkRet;
        wRs.push((wIdx / niftyClose) * 100);
      }
    }
    if (wRs.length < 12) {
      weeklyRrgCache.set(key, 'INSUFFICIENT_HISTORY');
      return 'INSUFFICIENT_HISTORY';
    }
    const last = wRs.length - 1;
    const fN = smaAt(wRs, last, 4);
    const sN = smaAt(wRs, last, 10);
    const fP = smaAt(wRs, last - 2, 4);
    const sP = smaAt(wRs, last - 2, 10);
    if (!fN || !sN || !fP || !sP) {
      weeklyRrgCache.set(key, 'UNAVAILABLE');
      return 'UNAVAILABLE';
    }
    const rNow = round2(clamp(100 + (fN / sN - 1) * 200, 80, 120));
    const rPrev = round2(clamp(100 + (fP / sP - 1) * 200, 80, 120));
    const mNow = round2(clamp(100 + (rNow - rPrev) * 1.8, 80, 120));
    const quad = classifyRrgQuadrant(rNow, mNow);
    weeklyRrgCache.set(key, quad);
    return quad;
  };

  const candidates: PatternMemoryEntryInput[] = [];
  let quarantinedSkippedCount = 0;

  for (const sessionDate of eligibleSnapDates) {
    if (candidates.length >= maxEntries) break;
    const rows = snaps[sessionDate] ?? [];
    const regime: PatternMemoryRegime = niftyRegimeByDate.get(sessionDate) ?? 'UNKNOWN';
    const sessionMs = Date.parse(`${sessionDate}T00:00:00Z`);

    for (const r of rows) {
      if (candidates.length >= maxEntries) break;
      const sym = String(r.symbol ?? '').trim().toUpperCase();
      if (!sym) continue;
      const fullHist = histBySym.get(sym);
      if (!fullHist || fullHist.length === 0) continue;
      const ambiguousDates = ambiguousEqDatesBySym.get(sym);
      if (ambiguousDates?.has(sessionDate)) {
        quarantinedSkippedCount += 1;
        continue;
      }
      const eIdx = fullHist.findIndex((b) => b.date === sessionDate);
      if (eIdx === -1) continue;

      const pitEntryHist = fullHist.slice(0, eIdx + 1);
      if (detectUnadjustedDiscontinuityQuarantine(pitEntryHist)?.quarantined) {
        quarantinedSkippedCount += 1;
        continue;
      }

      const entryClose = fullHist[eIdx].close;
      if (typeof entryClose !== 'number' || !Number.isFinite(entryClose) || entryClose <= 0) {
        continue;
      }
      const rvol = finiteOrNull(r.rvol);
      const delivPer = finiteOrNull(r.delivPer);
      const rsi14 = finiteOrNull(r.rsi14);
      const distFromEma21Pct =
        typeof r.ema21 === 'number' && Number.isFinite(r.ema21) && r.ema21 > 0
          ? round2(((entryClose - r.ema21) / r.ema21) * 100)
          : null;

      const av = resolveAvwapProxyReadOnly({
        history: pitEntryHist,
        asOfDate: sessionDate,
      });
      const avwapState =
        av.avwapSource === 'QUARANTINED'
          ? 'QUARANTINED'
          : av.avwapProxy?.primaryRetestState ?? null;
      const weeklyRrgState = getWeeklyRrg(r.sector ?? '', sessionDate);

      // Strict PIT catalyst check vs rolling cache bias tag
      const spikeDates = (spikeVerifiedBySym.get(sym) ?? []).filter((d) => {
        if (d > sessionDate) return false;
        const ms = Date.parse(`${d}T00:00:00Z`);
        return Number.isFinite(ms) && sessionMs - ms <= 10 * 86_400_000;
      });
      const rollingDates = (rollingDatesBySym.get(sym) ?? []).filter((d) => {
        if (d > sessionDate) return false;
        const ms = Date.parse(`${d}T00:00:00Z`);
        return Number.isFinite(ms) && sessionMs - ms <= 10 * 86_400_000;
      });

      let catalystSourceHint: PatternMemoryEntryInput['catalystSourceHint'] = 'NONE';
      let catalystVerified: boolean | null = null;
      let publishedAt: string | null = null;
      if (spikeDates.length > 0) {
        catalystSourceHint = 'PIT_VERIFIED';
        catalystVerified = true;
        publishedAt = spikeDates.sort().at(-1) ?? null;
      } else if (rollingDates.length > 0) {
        catalystSourceHint = 'ROLLING_CACHE';
        catalystVerified = false;
        publishedAt = rollingDates.sort().at(-1) ?? null;
      }

      for (const horizon of ['T+5', 'T+10', 'T+21'] as PatternMemoryHorizon[]) {
        if (candidates.length >= maxEntries) break;
        const days = HORIZON_TO_DAYS[horizon];
        if (eIdx + days >= fullHist.length) continue;
        const windowHist = fullHist.slice(0, eIdx + days + 1);
        const forwardWindowDates = new Set(windowHist.slice(eIdx).map((bar) => bar.date));
        if (ambiguousDates && Array.from(ambiguousDates).some((date) => forwardWindowDates.has(date))) {
          quarantinedSkippedCount += 1;
          continue;
        }
        if (detectUnadjustedDiscontinuityQuarantine(windowHist)?.quarantined) {
          quarantinedSkippedCount += 1;
          continue;
        }
        const exitBar = fullHist[eIdx + days];
        const exitClose = exitBar.close;
        const fwdBars = fullHist.slice(eIdx + 1, eIdx + days + 1);
        if (
          typeof exitClose !== 'number' ||
          !Number.isFinite(exitClose) ||
          !hasCompleteForwardLowCoverage(fwdBars, days)
        ) {
          continue;
        }
        const minLow = Math.min(...fwdBars.map((b) => b.low as number));
        const forwardReturnPct = round2(((exitClose / entryClose) - 1) * 100);
        const maePct = round2(((minLow / entryClose) - 1) * 100);
        let outcome: PatternMemoryOutcome;
        let slTag: string;
        if (maePct <= -7) {
          outcome = 'SL_HIT';
          slTag = 'MAE_LE_7PCT';
        } else if (forwardReturnPct > 0) {
          outcome = 'WIN';
          slTag = maePct <= -5 ? 'INTRADAY_MAE_5_TO_7' : 'CLEAN_HOLD';
        } else {
          outcome = 'FLAT';
          slTag = forwardReturnPct <= -5 ? 'CLOSE_LE_5PCT' : 'NON_POSITIVE_NO_SL';
        }

        candidates.push({
          symbol: sym,
          sessionDate,
          exitDate: exitBar.date,
          horizon,
          forwardSessionCount: days,
          outcome,
          forwardReturnPct,
          maePct,
          slTag,
          regime,
          entrySnapshot: {
            rvol,
            delivPer,
            rsi14,
            distFromEma21Pct,
            avwapState,
            weeklyRrgState,
            catalystVerified,
          },
          catalystSourceHint,
          publishedAt,
        });
      }
    }
  }

  return { candidates, quarantinedSkippedCount };
}


/** MAE needs a valid Low for every expected forward trading-session bar. */
export function hasCompleteForwardLowCoverage(bars: ReadonlyArray<{ low?: number | null }> | null | undefined, expectedSessions: number): boolean {
  return Number.isInteger(expectedSessions) && expectedSessions > 0 && Array.isArray(bars) && bars.length === expectedSessions && bars.every((bar) => typeof bar?.low === 'number' && Number.isFinite(bar.low) && bar.low > 0);
}
