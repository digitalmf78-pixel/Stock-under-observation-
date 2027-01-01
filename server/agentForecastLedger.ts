import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import { canonicalJsonHash } from '../src/db/canonicalJson.ts';
import {
  listAgentForecastLedgerEvents,
  upsertAgentForecastLedgerEvents,
} from '../src/db/aimiStore.ts';

export const AGENT_FORECAST_LEDGER_PATH = path.join(
  process.cwd(), 'data', 'research', 'agent_forecast_ledger.json'
);
export const AGENT_FORECAST_LEDGER_SCHEMA_VERSION = 1 as const;
export const AGENT_FORECAST_LEDGER_MAX_EVENTS = 50_000;
export const AGENT_FORECAST_LEDGER_MAX_BYTES = 128 * 1024 * 1024;
export const AGENT_FORECAST_MAX_EVIDENCE_REFS = 50;
export const AGENT_FORECAST_MAX_FEATURE_BYTES = 16 * 1024;

export const AGENT_FORECAST_HORIZONS = [1, 3, 5, 10, 20] as const;
export type AgentForecastHorizon = (typeof AGENT_FORECAST_HORIZONS)[number];
export type AgentForecastTarget = 'CLOSE_ABOVE_BASELINE';
export type AgentForecastOutcome = 0 | 1;
export type AgentForecastLifecycle = 'ISSUED' | 'RESOLVED' | 'INVALIDATED' | 'SUPERSEDED';

export interface AgentForecastEvidenceRef {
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
}

export interface AgentForecastIssue {
  forecastId: string;
  symbol: string;
  horizon: AgentForecastHorizon;
  target: AgentForecastTarget;
  pPositivePct: number;
  confidenceInterval95Pct?: { lowerPct: number; upperPct: number };
  effectiveSampleSize?: number;
  modelId: string;
  modelVersion: string;
  probabilityBasis: 'DETERMINISTIC_MODEL';
  issuedAtUtc: string;
  asOfSessionDate: string;
  baselineClose: number;
  featureSchemaVersion: string;
  trainingDataCutoffDate: string;
  trainingDatasetHash: string;
  trainingWindowDefinition: string;
  featureSnapshot: Record<string, unknown>;
  evidenceRefs: AgentForecastEvidenceRef[];
  sampleCount: number;
  distinctSymbolCount: number;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  limitations: string[];
  counterEvidence: string[];
  invalidationConditions: string[];
}

export interface AgentForecastResolvedPayload {
  outcome: AgentForecastOutcome;
  baselineSessionDate: string;
  exitSessionDate: string;
  baselineClose: number;
  exitClose: number;
  forwardSessionCount: number;
  forwardSessionDates: string[];
  priceSource: 'EXISTING_NSE_BHAVCOPY_EOD';
  resolvedAtUtc: string;
}

export interface AgentForecastLedgerEvent {
  schemaVersion: typeof AGENT_FORECAST_LEDGER_SCHEMA_VERSION;
  recordId: string;
  forecastId: string;
  eventType: AgentForecastLifecycle;
  recordedAtUtc: string;
  issue?: AgentForecastIssue;
  resolution?: AgentForecastResolvedPayload;
  reason?: string;
  supersededByForecastId?: string;
}

export interface AgentForecastLedgerDocument {
  schemaVersion: typeof AGENT_FORECAST_LEDGER_SCHEMA_VERSION;
  revision: number;
  updatedAtUtc: string;
  events: AgentForecastLedgerEvent[];
}

export interface AgentForecastLedgerSqlPort {
  listEvents(): Promise<AgentForecastLedgerEvent[]>;
  upsertEvents(events: ReadonlyArray<AgentForecastLedgerEvent>): Promise<number>;
}

export interface AgentForecastLedgerHydrationResult {
  status: 'SQL_HYDRATED' | 'LOCAL_BACKFILLED' | 'IN_SYNC' | 'FALLBACK_LOCAL';
  totalEvents: number;
  sqlWritten: number;
  localUpdated: boolean;
  error?: string;
}

export interface AgentForecastLedgerOptions {
  ledgerPath?: string;
  now?: () => Date;
  maxEvents?: number;
  sqlStore?: AgentForecastLedgerSqlPort | null;
}

function safeSqlErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface AgentForecastCalibrationBin {
  binStartPct: number;
  binEndPct: number;
  forecastCount: number;
  distinctSymbolCount: number;
  meanPredictedPct: number | null;
  observedPositiveRatePct: number | null;
  observedPositiveRate95Pct: { lowerPct: number; upperPct: number } | null;
}

export interface AgentForecastCalibrationSummary {
  horizon: AgentForecastHorizon;
  modelId: string;
  modelVersion: string;
  resolvedCount: number;
  distinctSymbolCount: number;
  independentResolvedCount: number;
  overlappingForecastCount: number;
  expectedCalibrationErrorPct: number | null;
  brierScore: number | null;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  overlappingWindowCorrelationWarning: true;
  bins: AgentForecastCalibrationBin[];
}

export type AgentForecastResolveResult =
  | { status: 'RESOLVED'; event: AgentForecastLedgerEvent }
  | { status: 'WAITING_FOR_MATURITY'; requiredSessions: number; availableSessions: number }
  | { status: 'DATA_QUALITY_BLOCKED'; reason: string }
  | { status: 'ALREADY_TERMINAL'; lifecycle: AgentForecastLifecycle };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = new Date(parsed).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isSafeText(value: unknown, max = 200): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidEqPriceBar(bar: DailyBhavRow): boolean {
  return isPositiveFinite(bar.open) && isPositiveFinite(bar.high) && isPositiveFinite(bar.low) &&
    isPositiveFinite(bar.close) && isPositiveFinite(bar.volume) &&
    (bar.high as number) >= (bar.low as number) &&
    (bar.close as number) >= (bar.low as number) &&
    (bar.close as number) <= (bar.high as number) &&
    (bar.trades === null || (typeof bar.trades === 'number' && Number.isFinite(bar.trades) && bar.trades > 0));
}

function stableHash(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error('FORECAST_LEDGER_VALUE_NOT_SERIALIZABLE');
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

export function createAgentForecastId(params: {
  symbol: string;
  horizon: AgentForecastHorizon;
  target: AgentForecastTarget;
  modelId: string;
  modelVersion: string;
  issuedAtUtc: string;
  asOfSessionDate: string;
}): string {
  return stableHash({
    symbol: params.symbol.trim().toUpperCase(),
    horizon: params.horizon,
    target: params.target,
    modelId: params.modelId,
    modelVersion: params.modelVersion,
    issuedAtUtc: params.issuedAtUtc,
    asOfSessionDate: params.asOfSessionDate,
  });
}

function isEvidenceRef(value: unknown): value is AgentForecastEvidenceRef {
  if (!isRecord(value)) return false;
  return ['AGENT_EVENT', 'SCANNER_SNAPSHOT', 'MARKET_BENCHMARK', 'CORPORATE_FILING', 'OTHER'].includes(String(value.refType)) &&
    isSafeText(value.refId, 200) && isSafeText(value.source, 100) &&
    (value.sourceEventTimeUtc === null || isIsoUtc(value.sourceEventTimeUtc)) &&
    isIsoUtc(value.observedAtUtc) &&
    (value.ingestedAtUtc === undefined || isIsoUtc(value.ingestedAtUtc)) &&
    (value.casebookLinkedAtUtc === undefined || isIsoUtc(value.casebookLinkedAtUtc)) &&
    (value.sourceUrl === null || (typeof value.sourceUrl === 'string' && value.sourceUrl.length <= 2048 && (() => { try { const u = new URL(value.sourceUrl); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; } })())) &&
    (value.contentHash === null || (typeof value.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(value.contentHash))) &&
    ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED', 'NOT_APPLICABLE'].includes(String(value.verification)) &&
    ['FRESH', 'STALE', 'UNAVAILABLE'].includes(String(value.freshness));
}

function isForecastIssue(value: unknown): value is AgentForecastIssue {
  if (!isRecord(value) || !isRecord(value.featureSnapshot)) return false;
  let featureBytes = 0;
  try { featureBytes = Buffer.byteLength(JSON.stringify(value.featureSnapshot), 'utf8'); } catch { return false; }
  return typeof value.forecastId === 'string' && /^[a-f0-9]{64}$/i.test(value.forecastId) &&
    typeof value.symbol === 'string' && /^[A-Z0-9&.-]{1,30}$/.test(value.symbol) &&
    AGENT_FORECAST_HORIZONS.includes(value.horizon as AgentForecastHorizon) &&
    value.target === 'CLOSE_ABOVE_BASELINE' &&
    typeof value.pPositivePct === 'number' && Number.isFinite(value.pPositivePct) && value.pPositivePct >= 0 && value.pPositivePct <= 100 &&
    isSafeText(value.modelId, 100) && isSafeText(value.modelVersion, 100) &&
    value.probabilityBasis === 'DETERMINISTIC_MODEL' &&
    isIsoUtc(value.issuedAtUtc) && typeof value.asOfSessionDate === 'string' && isValidIsoCalendarDateFast(value.asOfSessionDate) &&
    value.asOfSessionDate <= new Date(Date.parse(value.issuedAtUtc as string) + 330 * 60_000).toISOString().slice(0, 10) &&
    isPositiveFinite(value.baselineClose) && isSafeText(value.featureSchemaVersion, 100) &&
    typeof value.trainingDataCutoffDate === 'string' && isValidIsoCalendarDateFast(value.trainingDataCutoffDate) && value.trainingDataCutoffDate <= value.asOfSessionDate &&
    typeof value.trainingDatasetHash === 'string' && /^[a-f0-9]{64}$/i.test(value.trainingDatasetHash) &&
    isSafeText(value.trainingWindowDefinition, 200) &&
    featureBytes <= AGENT_FORECAST_MAX_FEATURE_BYTES &&
    Array.isArray(value.evidenceRefs) && value.evidenceRefs.length <= AGENT_FORECAST_MAX_EVIDENCE_REFS &&
    value.evidenceRefs.every(isEvidenceRef) &&
    value.evidenceRefs.every((e) => Date.parse(e.observedAtUtc) <= Date.parse(value.issuedAtUtc as string)) &&
    value.evidenceRefs.every((e) => e.ingestedAtUtc === undefined || Date.parse(e.ingestedAtUtc) <= Date.parse(value.issuedAtUtc as string)) &&
    value.evidenceRefs.every((e) => e.casebookLinkedAtUtc === undefined || Date.parse(e.casebookLinkedAtUtc) <= Date.parse(value.issuedAtUtc as string)) &&
    Number.isInteger(value.sampleCount) && Number(value.sampleCount) >= 0 &&
    Number.isInteger(value.distinctSymbolCount) && Number(value.distinctSymbolCount) >= 0 &&
    Number(value.distinctSymbolCount) <= Number(value.sampleCount) &&
    (value.confidenceInterval95Pct === undefined || (
      isRecord(value.confidenceInterval95Pct) &&
      typeof value.confidenceInterval95Pct.lowerPct === 'number' &&
      Number.isFinite(value.confidenceInterval95Pct.lowerPct) &&
      typeof value.confidenceInterval95Pct.upperPct === 'number' &&
      Number.isFinite(value.confidenceInterval95Pct.upperPct) &&
      value.confidenceInterval95Pct.lowerPct >= 0 &&
      value.confidenceInterval95Pct.upperPct <= 100 &&
      value.confidenceInterval95Pct.lowerPct <= value.confidenceInterval95Pct.upperPct
    )) &&
    (value.effectiveSampleSize === undefined || (
      typeof value.effectiveSampleSize === 'number' &&
      Number.isFinite(value.effectiveSampleSize) &&
      value.effectiveSampleSize > 0 &&
      value.effectiveSampleSize <= Number(value.sampleCount)
    )) &&
    ['LOW_SAMPLE', 'PROVISIONAL'].includes(String(value.sampleQuality)) &&
    (value.sampleQuality !== 'PROVISIONAL' || (Number(value.sampleCount) >= 30 && Number(value.distinctSymbolCount) >= 10)) &&
    Array.isArray(value.limitations) && value.limitations.length <= 50 && value.limitations.every((x) => typeof x === 'string' && x.length <= 500) &&
    Array.isArray(value.counterEvidence) && value.counterEvidence.length <= 50 && value.counterEvidence.every((x) => typeof x === 'string' && x.length <= 500) &&
    Array.isArray(value.invalidationConditions) && value.invalidationConditions.length <= 50 && value.invalidationConditions.every((x) => typeof x === 'string' && x.length <= 500);
}

function isResolution(value: unknown): value is AgentForecastResolvedPayload {
  if (!isRecord(value)) return false;
  return (value.outcome === 0 || value.outcome === 1) &&
    typeof value.baselineSessionDate === 'string' && isValidIsoCalendarDateFast(value.baselineSessionDate) &&
    typeof value.exitSessionDate === 'string' && isValidIsoCalendarDateFast(value.exitSessionDate) &&
    isPositiveFinite(value.baselineClose) && isPositiveFinite(value.exitClose) &&
    Number.isInteger(value.forwardSessionCount) && Number(value.forwardSessionCount) > 0 &&
    Array.isArray(value.forwardSessionDates) && value.forwardSessionDates.length === value.forwardSessionCount &&
    value.forwardSessionDates.every((d) => isValidIsoCalendarDateFast(d)) &&
    value.forwardSessionDates.every((d) => d > (value.baselineSessionDate as string)) &&
    value.forwardSessionDates.every((d, i, all) => i === 0 || all[i - 1] < d) &&
    value.forwardSessionDates[value.forwardSessionDates.length - 1] === value.exitSessionDate &&
    value.outcome === ((value.exitClose as number) > (value.baselineClose as number) ? 1 : 0) &&
    value.priceSource === 'EXISTING_NSE_BHAVCOPY_EOD' && isIsoUtc(value.resolvedAtUtc);
}

function isLedgerEvent(value: unknown): value is AgentForecastLedgerEvent {
  if (!isRecord(value) || value.schemaVersion !== AGENT_FORECAST_LEDGER_SCHEMA_VERSION ||
      typeof value.recordId !== 'string' || !/^[a-f0-9]{64}$/i.test(value.recordId) ||
      typeof value.forecastId !== 'string' || !/^[a-f0-9]{64}$/i.test(value.forecastId) ||
      !isIsoUtc(value.recordedAtUtc)) return false;
  if (value.eventType === 'ISSUED') return isForecastIssue(value.issue) &&
    value.recordId === stableHash({ forecastId: value.forecastId, eventType: 'ISSUED' }) && value.issue.forecastId === value.forecastId &&
    value.resolution === undefined && value.reason === undefined && value.supersededByForecastId === undefined;
  if (value.eventType === 'RESOLVED') return value.recordId === stableHash({ forecastId: value.forecastId, eventType: 'RESOLVED' }) && isResolution(value.resolution) &&
    value.issue === undefined && value.reason === undefined && value.supersededByForecastId === undefined;
  if (value.eventType === 'INVALIDATED') return value.recordId === stableHash({ forecastId: value.forecastId, eventType: 'INVALIDATED' }) && isSafeText(value.reason, 500) &&
    value.issue === undefined && value.resolution === undefined && value.supersededByForecastId === undefined;
  if (value.eventType === 'SUPERSEDED') return value.recordId === stableHash({ forecastId: value.forecastId, eventType: 'SUPERSEDED' }) &&
    typeof value.supersededByForecastId === 'string' &&
    /^[a-f0-9]{64}$/i.test(value.supersededByForecastId) &&
    value.issue === undefined && value.resolution === undefined && value.reason === undefined;
  return false;
}

function isLedgerDocument(value: unknown, maxEvents: number): value is AgentForecastLedgerDocument {
  if (!isRecord(value) || value.schemaVersion !== AGENT_FORECAST_LEDGER_SCHEMA_VERSION ||
      !Number.isInteger(value.revision) || Number(value.revision) < 0 ||
      !isIsoUtc(value.updatedAtUtc) || !Array.isArray(value.events) ||
      value.events.length > maxEvents || value.revision !== value.events.length ||
      !value.events.every(isLedgerEvent)) return false;
  const events = value.events as AgentForecastLedgerEvent[];
  if (events.length > 0 && Date.parse(value.updatedAtUtc as string) < Date.parse(events[events.length - 1].recordedAtUtc)) return false;
  for (let i = 1; i < events.length; i += 1) {
    if (Date.parse(events[i].recordedAtUtc) < Date.parse(events[i - 1].recordedAtUtc)) return false;
  }
  const recordIds = new Set<string>();
  const issues = new Map<string, AgentForecastIssue>();
  const terminal = new Set<string>();
  for (const event of events) {
    if (recordIds.has(event.recordId)) return false;
    recordIds.add(event.recordId);
    if (event.eventType === 'ISSUED') {
      if (issues.has(event.forecastId)) return false;
      if (createAgentForecastId(event.issue!) !== event.forecastId ||
          Date.parse(event.recordedAtUtc) < Date.parse(event.issue!.issuedAtUtc)) return false;
      issues.set(event.forecastId, event.issue!);
      continue;
    }
    const issue = issues.get(event.forecastId);
    if (!issue || terminal.has(event.forecastId) || Date.parse(event.recordedAtUtc) < Date.parse(issue.issuedAtUtc)) return false;
    if (event.eventType === 'RESOLVED') {
      const resolution = event.resolution!;
      if (resolution.forwardSessionCount !== issue.horizon ||
          resolution.baselineSessionDate !== issue.asOfSessionDate ||
          Math.abs(resolution.baselineClose - issue.baselineClose) > 0.0001 ||
          resolution.exitSessionDate <= issue.asOfSessionDate ||
          Date.parse(resolution.resolvedAtUtc) < Date.parse(issue.issuedAtUtc) ||
          Date.parse(event.recordedAtUtc) < Date.parse(resolution.resolvedAtUtc)) return false;
    }
    if (event.eventType === 'SUPERSEDED' && !issues.has(event.supersededByForecastId!)) return false;
    terminal.add(event.forecastId);
  }
  return true;
}

function emptyDocument(nowUtc: string): AgentForecastLedgerDocument {
  return { schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION, revision: 0, updatedAtUtc: nowUtc, events: [] };
}

function loadDocument(filePath: string, maxEvents: number, nowUtc: string): AgentForecastLedgerDocument {
  if (!fs.existsSync(filePath)) return emptyDocument(nowUtc);
  if (fs.statSync(filePath).size > AGENT_FORECAST_LEDGER_MAX_BYTES) throw new Error('FORECAST_LEDGER_SIZE_LIMIT_EXCEEDED');
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw new Error('FORECAST_LEDGER_CORRUPT_JSON');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      const recovered = readJsonSafe<unknown>(filePath, emptyDocument(nowUtc), {
        validate: (value: unknown): value is AgentForecastLedgerDocument => isLedgerDocument(value, maxEvents),
        throwOnCorruptWithoutBackup: true,
        onBackupRecovered: (primaryPath) => console.warn(`[agentForecastLedger] Recovered ${path.basename(primaryPath)} from backup`),
      });
      if (!isLedgerDocument(recovered, maxEvents)) throw new Error('FORECAST_LEDGER_SCHEMA_INVALID');
      return recovered as AgentForecastLedgerDocument;
    } catch (err) {
      const msg = (err as Error)?.message ?? '';
      if (msg.includes('Validation failed')) {
        throw new Error('FORECAST_LEDGER_SCHEMA_INVALID');
      }
      throw new Error('FORECAST_LEDGER_CORRUPT_JSON');
    }
  }
  if (!isLedgerDocument(parsed, maxEvents)) throw new Error('FORECAST_LEDGER_SCHEMA_INVALID');
  return parsed as AgentForecastLedgerDocument;
}

function latestLifecycle(events: AgentForecastLedgerEvent[], forecastId: string): AgentForecastLedgerEvent | null {
  const rows = events.filter((e) => e.forecastId === forecastId);
  return rows.length > 0 ? rows[rows.length - 1] : null;
}

function getIssuedForecast(events: AgentForecastLedgerEvent[], forecastId: string): AgentForecastIssue | null {
  return events.find((e) => e.forecastId === forecastId && e.eventType === 'ISSUED')?.issue ?? null;
}

function validateIssue(input: AgentForecastIssue): void {
  if (!isForecastIssue(input)) throw new Error('INVALID_FORECAST_ISSUE');
  const expectedId = createAgentForecastId(input);
  if (expectedId !== input.forecastId) throw new Error('FORECAST_ID_MISMATCH');
}

function resolveDefaultSqlPort(
  ledgerPath: string,
  provided?: AgentForecastLedgerSqlPort | null,
): AgentForecastLedgerSqlPort | null {
  if (provided !== undefined) return provided;
  if (path.resolve(ledgerPath) !== path.resolve(AGENT_FORECAST_LEDGER_PATH)) return null;
  if (!isSqlDatabaseConfigured()) return null;
  return {
    listEvents: () => listAgentForecastLedgerEvents(),
    upsertEvents: (events) => upsertAgentForecastLedgerEvents(events),
  };
}

export function createAgentForecastLedger(options: AgentForecastLedgerOptions = {}) {
  const ledgerPath = options.ledgerPath ?? AGENT_FORECAST_LEDGER_PATH;
  const now = options.now ?? (() => new Date());
  const requestedMaxEvents = options.maxEvents;
  const maxEvents = typeof requestedMaxEvents === 'number' && Number.isFinite(requestedMaxEvents)
    ? Math.min(AGENT_FORECAST_LEDGER_MAX_EVENTS, Math.max(100, Math.floor(requestedMaxEvents)))
    : AGENT_FORECAST_LEDGER_MAX_EVENTS;
  const sqlStore = resolveDefaultSqlPort(ledgerPath, options.sqlStore);

  const nowUtc = () => now().toISOString();
  let hydratedOnce = sqlStore === null;
  let hydratePromise: Promise<AgentForecastLedgerHydrationResult> | null = null;

  async function tryWriteSql(events: ReadonlyArray<AgentForecastLedgerEvent>): Promise<void> {
    if (!sqlStore || events.length === 0) return;
    try {
      await sqlStore.upsertEvents(events);
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === 'FORECAST_LEDGER_EVENT_CONFLICT' ||
          error.message === 'FORECAST_ALREADY_TERMINAL')
      ) {
        throw error;
      }
      console.warn(`[agentForecastLedger] SQL upsert unavailable; using local JSON fallback: ${safeSqlErrorMessage(error)}`);
    }
  }

  async function hydrateFromSql(): Promise<AgentForecastLedgerHydrationResult> {
    if (hydratePromise) return hydratePromise;
    hydratePromise = hydrateFromSqlInner()
      .then((res) => {
        hydratedOnce = res.status !== 'FALLBACK_LOCAL';
        return res;
      })
      .finally(() => {
        hydratePromise = null;
      });
    return hydratePromise;
  }

  async function ensureHydrated(): Promise<void> {
    if (!sqlStore || hydratedOnce) return;
    await hydrateFromSql();
  }

  async function hydrateFromSqlInner(): Promise<AgentForecastLedgerHydrationResult> {
    return withFileLock(ledgerPath, async () => {
      const stamp = nowUtc();
      let localDoc: AgentForecastLedgerDocument | null = null;
      let localReadErr: unknown = null;
      try {
        localDoc = loadDocument(ledgerPath, maxEvents, stamp);
      } catch (error) {
        localReadErr = error;
      }

      if (!sqlStore) {
        if (localReadErr) throw localReadErr;
        return {
          status: 'FALLBACK_LOCAL',
          totalEvents: localDoc?.events.length ?? 0,
          sqlWritten: 0,
          localUpdated: false,
        };
      }

      let rawSqlEvents: AgentForecastLedgerEvent[] = [];
      try {
        rawSqlEvents = await sqlStore.listEvents();
      } catch (error) {
        if (localReadErr) throw localReadErr;
        return {
          status: 'FALLBACK_LOCAL',
          totalEvents: localDoc?.events.length ?? 0,
          sqlWritten: 0,
          localUpdated: false,
          error: safeSqlErrorMessage(error),
        };
      }

      const validSqlEvents = rawSqlEvents
        .filter(isLedgerEvent)
        .sort(
          (a, b) =>
            a.recordedAtUtc.localeCompare(b.recordedAtUtc) ||
            (a.eventType === 'ISSUED' ? 0 : 1) - (b.eventType === 'ISSUED' ? 0 : 1) ||
            a.recordId.localeCompare(b.recordId),
        );
      const corruptSqlCount = rawSqlEvents.length - validSqlEvents.length;

      if (corruptSqlCount > 0 && validSqlEvents.length === 0) {
        if (localReadErr) throw localReadErr;
        return {
          status: 'FALLBACK_LOCAL',
          totalEvents: localDoc?.events.length ?? 0,
          sqlWritten: 0,
          localUpdated: false,
          error: `CORRUPT_SQL_FORECAST_EVENTS:${corruptSqlCount}`,
        };
      }

      if (localReadErr && validSqlEvents.length === 0) {
        throw localReadErr;
      }

      const baseLocal = localDoc ?? emptyDocument(stamp);
      const localIds = new Set(baseLocal.events.map((e) => e.recordId));
      const sqlIds = new Set(validSqlEvents.map((e) => e.recordId));

      let conflictDetected = false;
      const mergedByRecordId = new Map<string, AgentForecastLedgerEvent>();
      for (const ev of validSqlEvents) mergedByRecordId.set(ev.recordId, ev);
      for (const ev of baseLocal.events) {
        const sqlPrior = mergedByRecordId.get(ev.recordId);
        if (sqlPrior && lifecyclePayloadHash(sqlPrior) !== lifecyclePayloadHash(ev)) {
          conflictDetected = true;
        }
        mergedByRecordId.set(ev.recordId, ev);
      }

      const mergedEvents = Array.from(mergedByRecordId.values()).sort(
        (a, b) =>
          a.recordedAtUtc.localeCompare(b.recordedAtUtc) ||
          (a.eventType === 'ISSUED' ? 0 : 1) - (b.eventType === 'ISSUED' ? 0 : 1) ||
          a.recordId.localeCompare(b.recordId),
      );
      const lastEventUtc = mergedEvents.length > 0 ? mergedEvents[mergedEvents.length - 1]!.recordedAtUtc : stamp;
      const mergedUpdatedAt = Date.parse(stamp) >= Date.parse(lastEventUtc) ? stamp : lastEventUtc;
      const mergedDoc: AgentForecastLedgerDocument = {
        schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
        revision: mergedEvents.length,
        updatedAtUtc: mergedUpdatedAt,
        events: mergedEvents,
      };

      let finalEvents = baseLocal.events;
      let localUpdated = false;
      let sqlUpserts: AgentForecastLedgerEvent[] = [];

      if (!conflictDetected && isLedgerDocument(mergedDoc, maxEvents)) {
        finalEvents = mergedEvents;
        localUpdated = Boolean(localReadErr) || mergedEvents.some((e) => !localIds.has(e.recordId));
        sqlUpserts = mergedEvents.filter((e) => !sqlIds.has(e.recordId));
      } else {
        // If merged conflicts, prefer valid SQL when local was empty/corrupt, else preserve valid local
        const sqlLastUtc = validSqlEvents.length > 0 ? validSqlEvents[validSqlEvents.length - 1]!.recordedAtUtc : stamp;
        const sqlDoc: AgentForecastLedgerDocument = {
          schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
          revision: validSqlEvents.length,
          updatedAtUtc: Date.parse(stamp) >= Date.parse(sqlLastUtc) ? stamp : sqlLastUtc,
          events: validSqlEvents,
        };
        if ((localReadErr || baseLocal.events.length === 0) && validSqlEvents.length > 0 && isLedgerDocument(sqlDoc, maxEvents)) {
          finalEvents = validSqlEvents;
          localUpdated = true;
        } else {
          finalEvents = baseLocal.events;
          sqlUpserts = conflictDetected ? [] : baseLocal.events.filter((e) => !sqlIds.has(e.recordId));
        }
      }

      let sqlWritten = 0;
      let backfillError: string | undefined;
      if (sqlUpserts.length > 0) {
        const upsertForecastIds = new Set(sqlUpserts.map((e) => e.forecastId));
        const completeEventsToBackfill = finalEvents.filter((e) => upsertForecastIds.has(e.forecastId));
        try {
          sqlWritten = await sqlStore.upsertEvents(completeEventsToBackfill);
          if (sqlWritten < upsertForecastIds.size) {
            backfillError = `PARTIAL_SQL_BACKFILL:${sqlWritten}/${upsertForecastIds.size}`;
          }
        } catch (error) {
          backfillError = safeSqlErrorMessage(error);
          console.warn(`[agentForecastLedger] SQL backfill failed; retaining local state: ${backfillError}`);
        }
      }

      if (localUpdated && finalEvents.length > 0) {
        const finalLastUtc = finalEvents[finalEvents.length - 1]!.recordedAtUtc;
        const finalDoc: AgentForecastLedgerDocument = {
          schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
          revision: finalEvents.length,
          updatedAtUtc: Date.parse(stamp) >= Date.parse(finalLastUtc) ? stamp : finalLastUtc,
          events: finalEvents,
        };
        atomicWriteJsonSync(ledgerPath, finalDoc, { pretty: true, preserveBackup: true });
      }

      if (backfillError || corruptSqlCount > 0 || conflictDetected) {
        return {
          status: 'FALLBACK_LOCAL',
          totalEvents: finalEvents.length,
          sqlWritten,
          localUpdated,
          error:
            backfillError ??
            (conflictDetected
              ? 'FORECAST_LEDGER_SQL_CONFLICT'
              : `CORRUPT_SQL_FORECAST_EVENTS:${corruptSqlCount}`),
        };
      }

      const status: AgentForecastLedgerHydrationResult['status'] =
        localUpdated && sqlWritten === 0
          ? 'SQL_HYDRATED'
          : sqlWritten > 0 && !localUpdated
            ? 'LOCAL_BACKFILLED'
            : (localUpdated || sqlWritten > 0)
              ? 'SQL_HYDRATED'
              : 'IN_SYNC';

      return {
        status,
        totalEvents: finalEvents.length,
        sqlWritten,
        localUpdated,
      };
    });
  }

  const lifecyclePayloadHash = (event: AgentForecastLedgerEvent): string => {
    if (event.eventType === 'ISSUED') return canonicalJsonHash(event.issue);
    if (event.eventType === 'RESOLVED') {
      const resolution = event.resolution!;
      return canonicalJsonHash({ ...resolution, resolvedAtUtc: null });
    }
    if (event.eventType === 'INVALIDATED') return canonicalJsonHash(event.reason);
    return canonicalJsonHash(event.supersededByForecastId);
  };

  async function appendEvent(event: AgentForecastLedgerEvent): Promise<{ event: AgentForecastLedgerEvent; duplicate: boolean }> {
    return withFileLock(ledgerPath, async () => {
      const stamp = nowUtc();
      const doc = loadDocument(ledgerPath, maxEvents, stamp);
      const prior = doc.events.find((e) => e.recordId === event.recordId);
      if (prior) {
        if (lifecyclePayloadHash(prior) !== lifecyclePayloadHash(event)) throw new Error('FORECAST_LEDGER_EVENT_CONFLICT');
        return { event: prior, duplicate: true };
      }
      // Terminal state must be rechecked under the same append lock. The
      // caller's earlier read is only advisory and can race another terminal writer.
      if (event.eventType !== 'ISSUED') {
        const terminal = latestLifecycle(doc.events, event.forecastId);
        if (terminal && terminal.eventType !== 'ISSUED') {
          throw new Error('FORECAST_ALREADY_TERMINAL');
        }
      }
      if (event.eventType === 'ISSUED' && event.issue) {
        const sameSessionIssue = doc.events.find((existing) =>
          existing.eventType === 'ISSUED' && existing.issue &&
          existing.issue.symbol === event.issue!.symbol &&
          existing.issue.horizon === event.issue!.horizon &&
          existing.issue.target === event.issue!.target &&
          existing.issue.modelId === event.issue!.modelId &&
          existing.issue.modelVersion === event.issue!.modelVersion &&
          existing.issue.asOfSessionDate === event.issue!.asOfSessionDate
        );
        if (sameSessionIssue) return { event: sameSessionIssue, duplicate: true };
      }
      if (doc.events.length >= maxEvents) throw new Error('FORECAST_LEDGER_CAPACITY_REACHED');
      const next: AgentForecastLedgerDocument = {
        ...doc,
        revision: doc.revision + 1,
        updatedAtUtc: stamp,
        events: [...doc.events, event],
      };
      if (Buffer.byteLength(JSON.stringify(next), 'utf8') > AGENT_FORECAST_LEDGER_MAX_BYTES) {
        throw new Error('FORECAST_LEDGER_SIZE_LIMIT_EXCEEDED');
      }
      const forecastEvents = next.events.filter((e) => e.forecastId === event.forecastId);
      await tryWriteSql(forecastEvents);
      atomicWriteJsonSync(ledgerPath, next, { pretty: true, preserveBackup: true });
      return { event, duplicate: false };
    });
  }

  async function issue(input: AgentForecastIssue): Promise<{ duplicate: boolean; event: AgentForecastLedgerEvent }> {
    validateIssue(input);
    if (Date.parse(input.issuedAtUtc) > Date.parse(nowUtc())) throw new Error('FORECAST_ISSUED_AT_IN_FUTURE');
    await ensureHydrated();
    const existing = read();
    const prior = getIssuedForecast(existing.events, input.forecastId);
    if (prior) {
      if (canonicalJsonHash(prior) !== canonicalJsonHash(input)) throw new Error('FORECAST_ID_CONFLICT');
      return { duplicate: true, event: existing.events.find((e) => e.eventType === 'ISSUED' && e.forecastId === input.forecastId)! };
    }
    const recordedAtUtc = nowUtc();
    const event: AgentForecastLedgerEvent = {
      schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
      recordId: stableHash({ forecastId: input.forecastId, eventType: 'ISSUED' }),
      forecastId: input.forecastId,
      eventType: 'ISSUED',
      recordedAtUtc,
      issue: input,
    };
    const appended = await appendEvent(event);
    return { duplicate: appended.duplicate, event: appended.event };
  }

  async function resolveFromBars(forecastId: string, history: ReadonlyArray<DailyBhavRow>, resolutionAsOfDate: string): Promise<AgentForecastResolveResult> {
    await ensureHydrated();
    const doc = read();
    const issue = getIssuedForecast(doc.events, forecastId);
    if (!issue) throw new Error('FORECAST_NOT_FOUND');
    const terminal = latestLifecycle(doc.events, forecastId);
    if (terminal && terminal.eventType !== 'ISSUED') return { status: 'ALREADY_TERMINAL', lifecycle: terminal.eventType };

    const localToday = new Date(Date.parse(nowUtc()) + 330 * 60_000).toISOString().slice(0, 10);
    if (!isValidIsoCalendarDateFast(resolutionAsOfDate) || resolutionAsOfDate < issue.asOfSessionDate || resolutionAsOfDate > localToday) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'INVALID_RESOLUTION_AS_OF_DATE' };
    }
    const symbolEqRows = history.filter((b) => b && b.symbol?.trim().toUpperCase() === issue.symbol && b.series?.trim().toUpperCase() === 'EQ');
    if (symbolEqRows.some((b) => typeof b.date !== 'string' || !isValidIsoCalendarDateFast(b.date))) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'INVALID_EQ_SESSION_DATE' };
    }
    const eqRows = symbolEqRows.filter((b) => b.date <= resolutionAsOfDate);
    const baselineRows = eqRows.filter((b) => b.date === issue.asOfSessionDate);
    if (baselineRows.length !== 1 || !isValidEqPriceBar(baselineRows[0])) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'BASELINE_EQ_SESSION_MISSING_OR_AMBIGUOUS' };
    }
    if (Math.abs((baselineRows[0].close as number) - issue.baselineClose) > 0.0001) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'BASELINE_CLOSE_MISMATCH' };
    }

    const futureRows = eqRows.filter((b) => b.date > issue.asOfSessionDate).sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < futureRows.length; i += 1) {
      if (futureRows[i - 1].date === futureRows[i].date) {
        return { status: 'DATA_QUALITY_BLOCKED', reason: 'DUPLICATE_EQ_SESSION' };
      }
    }
    const forwardBars = futureRows.slice(0, issue.horizon);
    if (forwardBars.length < issue.horizon) {
      return { status: 'WAITING_FOR_MATURITY', requiredSessions: issue.horizon, availableSessions: forwardBars.length };
    }
    if (forwardBars.some((b) => !isValidEqPriceBar(b))) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'INVALID_FORWARD_EQ_BAR' };
    }
    const exitBar = forwardBars[forwardBars.length - 1];
    const window = [baselineRows[0], ...forwardBars];
    const seam = detectUnadjustedDiscontinuityQuarantine(window, exitBar.date);
    if (seam?.quarantined) {
      return { status: 'DATA_QUALITY_BLOCKED', reason: 'UNVERIFIED_PRICE_DISCONTINUITY' };
    }
    const exitClose = exitBar.close as number;
    const resolution: AgentForecastResolvedPayload = {
      outcome: exitClose > issue.baselineClose ? 1 : 0,
      baselineSessionDate: issue.asOfSessionDate,
      exitSessionDate: exitBar.date,
      baselineClose: issue.baselineClose,
      exitClose,
      forwardSessionCount: issue.horizon,
      forwardSessionDates: forwardBars.map((b) => b.date),
      priceSource: 'EXISTING_NSE_BHAVCOPY_EOD',
      resolvedAtUtc: nowUtc(),
    };
    const event: AgentForecastLedgerEvent = {
      schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
      recordId: stableHash({ forecastId, eventType: 'RESOLVED' }),
      forecastId,
      eventType: 'RESOLVED',
      recordedAtUtc: nowUtc(),
      resolution,
    };
    const appended = await appendEvent(event);
    return { status: 'RESOLVED', event: appended.event };
  }

  async function invalidate(forecastId: string, reason: string): Promise<AgentForecastLedgerEvent> {
    if (!isSafeText(reason, 500)) throw new Error('INVALID_INVALIDATION_REASON');
    await ensureHydrated();
    const doc = read();
    if (!getIssuedForecast(doc.events, forecastId)) throw new Error('FORECAST_NOT_FOUND');
    const terminal = latestLifecycle(doc.events, forecastId);
    if (terminal && terminal.eventType !== 'ISSUED') {
      if (terminal.eventType === 'INVALIDATED' && terminal.reason === reason) return terminal;
      throw new Error('FORECAST_ALREADY_TERMINAL');
    }
    const event: AgentForecastLedgerEvent = {
      schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
      recordId: stableHash({ forecastId, eventType: 'INVALIDATED' }),
      forecastId,
      eventType: 'INVALIDATED',
      recordedAtUtc: nowUtc(),
      reason,
    };
    return (await appendEvent(event)).event;
  }

  async function supersede(forecastId: string, supersededByForecastId: string): Promise<AgentForecastLedgerEvent> {
    if (!/^[a-f0-9]{64}$/i.test(supersededByForecastId) || forecastId === supersededByForecastId) throw new Error('INVALID_SUPERSESSION_TARGET');
    await ensureHydrated();
    const doc = read();
    if (!getIssuedForecast(doc.events, forecastId) || !getIssuedForecast(doc.events, supersededByForecastId)) throw new Error('FORECAST_NOT_FOUND');
    const terminal = latestLifecycle(doc.events, forecastId);
    if (terminal && terminal.eventType !== 'ISSUED') {
      if (terminal.eventType === 'SUPERSEDED' && terminal.supersededByForecastId === supersededByForecastId) return terminal;
      throw new Error('FORECAST_ALREADY_TERMINAL');
    }
    const event: AgentForecastLedgerEvent = {
      schemaVersion: AGENT_FORECAST_LEDGER_SCHEMA_VERSION,
      recordId: stableHash({ forecastId, eventType: 'SUPERSEDED' }),
      forecastId,
      eventType: 'SUPERSEDED',
      recordedAtUtc: nowUtc(),
      supersededByForecastId,
    };
    return (await appendEvent(event)).event;
  }

  function read(): AgentForecastLedgerDocument {
    return loadDocument(ledgerPath, maxEvents, nowUtc());
  }

  function list(options: { limit?: number; offset?: number } = {}): AgentForecastLedgerEvent[] {
    const doc = read();
    const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    return doc.events.slice(offset, offset + limit);
  }

  function calibrationSummaries(options: { asOfCutoffUtc?: string } = {}): AgentForecastCalibrationSummary[] {
    const doc = read();
    const cutoff = options.asOfCutoffUtc;
    if (cutoff !== undefined && !isIsoUtc(cutoff)) return [];
    const eligibleEvents = doc.events.filter((event) =>
      cutoff === undefined || (
        event.recordedAtUtc <= cutoff &&
        (event.eventType !== 'ISSUED' || !event.issue || event.issue.issuedAtUtc <= cutoff) &&
        (event.eventType !== 'RESOLVED' || !event.resolution || event.resolution.resolvedAtUtc <= cutoff)
      ),
    );
    const issued = new Map<string, AgentForecastIssue>();
    const resolved = new Map<string, AgentForecastResolvedPayload>();
    const terminal = new Map<string, AgentForecastLifecycle>();
    for (const event of eligibleEvents) {
      if (event.eventType === 'ISSUED' && event.issue) issued.set(event.forecastId, event.issue);
      if (event.eventType === 'RESOLVED' && event.resolution) resolved.set(event.forecastId, event.resolution);
      if (event.eventType === 'INVALIDATED' || event.eventType === 'SUPERSEDED') terminal.set(event.forecastId, event.eventType);
    }
    const groups = new Map<string, Array<{ issue: AgentForecastIssue; resolution: AgentForecastResolvedPayload; outcome: number }>>();
    for (const [forecastId, resolution] of resolved) {
      if (terminal.has(forecastId)) continue;
      const issue = issued.get(forecastId);
      if (!issue) continue;
      const key = [issue.horizon, issue.modelId, issue.modelVersion].join('|');
      const rows = groups.get(key) ?? [];
      rows.push({ issue, resolution, outcome: resolution.outcome });
      groups.set(key, rows);
    }
    const summaries: AgentForecastCalibrationSummary[] = [];
    const wilsonInterval = (successes: number, count: number) => {
      if (count <= 0) return null;
      const z = 1.959963984540054;
      const p = successes / count;
      const denominator = 1 + (z * z) / count;
      const center = (p + (z * z) / (2 * count)) / denominator;
      const margin = (z * Math.sqrt((p * (1 - p) / count) + (z * z) / (4 * count * count))) / denominator;
      return {
        lowerPct: Number(Math.max(0, (center - margin) * 100).toFixed(2)),
        upperPct: Number(Math.min(100, (center + margin) * 100).toFixed(2)),
      };
    };
    for (const rows of groups.values()) {
      const first = rows[0].issue;
      // Forecast outcomes for the same symbol are statistically dependent when their forward EQ windows overlap.
      // Greedily retain the earliest forecast, then only forecasts whose baseline is after the prior selected exit.
      const bySymbol = new Map<string, typeof rows>();
      for (const row of rows) {
        const symbolRows = bySymbol.get(row.issue.symbol) ?? [];
        symbolRows.push(row);
        bySymbol.set(row.issue.symbol, symbolRows);
      }
      const independentRows: typeof rows = [];
      for (const symbolRows of bySymbol.values()) {
        symbolRows.sort((a, b) =>
          a.issue.asOfSessionDate.localeCompare(b.issue.asOfSessionDate) ||
          a.issue.issuedAtUtc.localeCompare(b.issue.issuedAtUtc) ||
          a.issue.forecastId.localeCompare(b.issue.forecastId));
        let lastSelectedExitDate: string | null = null;
        for (const row of symbolRows) {
          if (lastSelectedExitDate !== null && row.issue.asOfSessionDate <= lastSelectedExitDate) continue;
          independentRows.push(row);
          lastSelectedExitDate = row.resolution.exitSessionDate;
        }
      }
      const brierScore = rows.reduce((sum, row) => sum + Math.pow(row.issue.pPositivePct / 100 - row.outcome, 2), 0) / rows.length;
      const bins = Array.from({ length: 10 }, (_v, i) => {
        const low = i * 10;
        const high = (i + 1) * 10;
        const members = rows.filter((row) => row.issue.pPositivePct >= low && (i === 9 ? row.issue.pPositivePct <= high : row.issue.pPositivePct < high));
        const positiveCount = members.reduce((sum, row) => sum + row.outcome, 0);
        return {
          binStartPct: low,
          binEndPct: high,
          forecastCount: members.length,
          distinctSymbolCount: new Set(members.map((m) => m.issue.symbol)).size,
          meanPredictedPct: members.length ? Number((members.reduce((sum, m) => sum + m.issue.pPositivePct, 0) / members.length).toFixed(2)) : null,
          observedPositiveRatePct: members.length ? Number((positiveCount / members.length * 100).toFixed(2)) : null,
          observedPositiveRate95Pct: wilsonInterval(positiveCount, members.length),
        };
      });
      const uniqueSymbols = new Set(rows.map((row) => row.issue.symbol)).size;
      const expectedCalibrationError = bins.reduce((sum, bin) =>
        sum + (bin.forecastCount / rows.length) *
          Math.abs((bin.meanPredictedPct ?? 0) - (bin.observedPositiveRatePct ?? 0)), 0);
      summaries.push({
        horizon: first.horizon,
        modelId: first.modelId,
        modelVersion: first.modelVersion,
        resolvedCount: rows.length,
        distinctSymbolCount: uniqueSymbols,
        independentResolvedCount: independentRows.length,
        overlappingForecastCount: rows.length - independentRows.length,
        expectedCalibrationErrorPct: Number(expectedCalibrationError.toFixed(2)),
        brierScore: Number(brierScore.toFixed(6)),
        sampleQuality: uniqueSymbols >= 10 && independentRows.length >= 30 ? 'PROVISIONAL' : 'LOW_SAMPLE',
        overlappingWindowCorrelationWarning: true,
        bins,
      });
    }
    return summaries.sort((a, b) => a.horizon - b.horizon || a.modelId.localeCompare(b.modelId) || a.modelVersion.localeCompare(b.modelVersion));
  }

  return { issue, resolveFromBars, invalidate, supersede, read, list, calibrationSummaries, hydrateFromSql };
}


export const agentForecastLedger = createAgentForecastLedger();
