import crypto from 'node:crypto';
import path from 'node:path';
import { readJsonSafe, withFileLock } from './filePersistence.ts';
import { agentScannerAdapter, type AgentScannerSnapshot } from './agentScannerAdapter.ts';
import {
  agentForecastLedger,
  AGENT_FORECAST_HORIZONS,
  type AgentForecastHorizon,
  type AgentForecastLedgerDocument,
} from './agentForecastLedger.ts';
import {
  agentHistoricalAnalogueService,
  type AgentHistoricalAnalogueGenerationResult,
} from './agentHistoricalAnalogueService.ts';
import {
  reconcileWorkerCheckpointSqlFirst,
  resolveDefaultWorkerCheckpointSqlPort,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlMeta,
  type WorkerCheckpointSqlPort,
  type WorkerHydrationResult,
} from './workerCheckpointSql.ts';

const WORKER_NAME = 'agent_forecast_generation';

const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_forecast_generation_state.json');
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_INTERVAL_MS = 15 * 60_000;
const DEFAULT_MAX_RETRIES = 3;
const MAX_RETRY_BACKOFF_MS = 15 * 60_000;

export interface AgentForecastRetryEntry {
  symbol: string;
  attempts: number;
  lastAttemptAtUtc: string;
  nextRetryAtUtc: string;
  lastError: string;
}

export interface AgentForecastUnresolvedEntry {
  symbol: string;
  attempts: number;
  exhaustedAtUtc: string;
  lastError: string;
  reason: 'RETRY_EXHAUSTED';
}

export interface AgentForecastGenerationState {
  schemaVersion: 1;
  sessionDate: string | null;
  scannerUniverseHash: string | null;
  lastSymbol: string | null;
  completedSessionDate: string | null;
  lastCycleStartedAtUtc: string | null;
  lastCycleCompletedAtUtc: string | null;
  lastCycleStatus: 'NEVER_RUN' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'UNAVAILABLE' | 'SESSION_COMPLETE';
  lastStatus: 'NEVER_RUN' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'UNAVAILABLE' | 'SESSION_COMPLETE';
  lastError: string | null;
  lastAttemptAt: string | null;
  retryable: boolean;
  retryQueue: AgentForecastRetryEntry[];
  unresolvedSymbols: AgentForecastUnresolvedEntry[];
  totalCycles: number;
  totalForecastsRecorded: number;
}

export interface AgentForecastGenerationCycleResult {
  status: 'SUCCESS' | 'PARTIAL' | 'UNAVAILABLE' | 'SESSION_COMPLETE';
  sessionDate: string | null;
  scannerSymbols: number;
  symbolsAttempted: number;
  forecastsRecorded: number;
  insufficient: number;
  dataQualityBlocked: number;
  alreadyIssued: number;
  errors: string[];
  completedAtUtc: string;
}

type ScannerPort = { readSnapshot(): Promise<AgentScannerSnapshot> };
type LedgerPort = { read(): AgentForecastLedgerDocument };
type GenerationPort = {
  generateForSymbol(symbol: string, horizons: ReadonlyArray<AgentForecastHorizon>): Promise<AgentHistoricalAnalogueGenerationResult[]>;
};

export interface AgentForecastGenerationWorkerDependencies {
  scanner?: ScannerPort;
  ledger?: LedgerPort;
  generator?: GenerationPort;
  statePath?: string;
  sqlStore?: WorkerCheckpointSqlPort<AgentForecastGenerationState> | null;
  now?: () => Date;
  batchSize?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isValidSymbol(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z0-9&.-]{1,30}$/.test(value);
}

function isRetryEntry(value: unknown): value is AgentForecastRetryEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return isValidSymbol(v.symbol) &&
    Number.isInteger(v.attempts) && Number(v.attempts) >= 1 &&
    isIsoUtc(v.lastAttemptAtUtc) &&
    isIsoUtc(v.nextRetryAtUtc) &&
    typeof v.lastError === 'string';
}

function isUnresolvedEntry(value: unknown): value is AgentForecastUnresolvedEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return isValidSymbol(v.symbol) &&
    Number.isInteger(v.attempts) && Number(v.attempts) >= 1 &&
    isIsoUtc(v.exhaustedAtUtc) &&
    typeof v.lastError === 'string' &&
    v.reason === 'RETRY_EXHAUSTED';
}

const VALID_STATUSES = ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL', 'UNAVAILABLE', 'SESSION_COMPLETE'];

function isState(value: unknown): value is AgentForecastGenerationState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    (v.sessionDate === null || isIsoDate(v.sessionDate)) &&
    (v.scannerUniverseHash === null || (typeof v.scannerUniverseHash === 'string' && /^[a-f0-9]{64}$/.test(v.scannerUniverseHash))) &&
    (v.lastSymbol === null || isValidSymbol(v.lastSymbol)) &&
    (v.completedSessionDate === null || isIsoDate(v.completedSessionDate)) &&
    (v.lastCycleStartedAtUtc === null || isIsoUtc(v.lastCycleStartedAtUtc)) &&
    (v.lastCycleCompletedAtUtc === null || isIsoUtc(v.lastCycleCompletedAtUtc)) &&
    VALID_STATUSES.includes(String(v.lastCycleStatus)) &&
    (v.lastStatus === undefined || VALID_STATUSES.includes(String(v.lastStatus))) &&
    (v.lastError === undefined || v.lastError === null || typeof v.lastError === 'string') &&
    (v.lastAttemptAt === undefined || v.lastAttemptAt === null || isIsoUtc(v.lastAttemptAt)) &&
    (v.retryable === undefined || typeof v.retryable === 'boolean') &&
    (v.retryQueue === undefined || (Array.isArray(v.retryQueue) && v.retryQueue.every(isRetryEntry))) &&
    (v.unresolvedSymbols === undefined || (Array.isArray(v.unresolvedSymbols) && v.unresolvedSymbols.every(isUnresolvedEntry))) &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0 &&
    Number.isInteger(v.totalForecastsRecorded) && Number(v.totalForecastsRecorded) >= 0;
}

function emptyState(): AgentForecastGenerationState {
  return {
    schemaVersion: 1,
    sessionDate: null,
    scannerUniverseHash: null,
    lastSymbol: null,
    completedSessionDate: null,
    lastCycleStartedAtUtc: null,
    lastCycleCompletedAtUtc: null,
    lastCycleStatus: 'NEVER_RUN',
    lastStatus: 'NEVER_RUN',
    lastError: null,
    lastAttemptAt: null,
    retryable: false,
    retryQueue: [],
    unresolvedSymbols: [],
    totalCycles: 0,
    totalForecastsRecorded: 0,
  };
}

function forecastKey(symbol: string, horizon: number, sessionDate: string): string {
  return symbol + '|' + horizon + '|' + sessionDate;
}

function computeNextRetryAtUtc(attemptCount: number, nowMs: number, configuredBaseDelayMs?: number): string {
  const delayMs = configuredBaseDelayMs !== undefined
    ? Math.min(MAX_RETRY_BACKOFF_MS, Math.round(configuredBaseDelayMs * Math.pow(2, Math.max(0, attemptCount - 1))))
    : (attemptCount <= 1 ? 0 : Math.min(MAX_RETRY_BACKOFF_MS, 60_000 * Math.pow(2, attemptCount - 2)));
  return new Date(nowMs + delayMs).toISOString();
}

function normalizeGenerationState(raw: AgentForecastGenerationState): AgentForecastGenerationState {
  return {
    ...raw,
    lastStatus: raw.lastStatus ?? raw.lastCycleStatus,
    lastError: raw.lastError ?? null,
    lastAttemptAt: raw.lastAttemptAt ?? raw.lastCycleStartedAtUtc ?? null,
    retryable: typeof raw.retryable === 'boolean' ? raw.retryable : false,
    retryQueue: Array.isArray(raw.retryQueue) ? raw.retryQueue : [],
    unresolvedSymbols: Array.isArray(raw.unresolvedSymbols) ? raw.unresolvedSymbols : [],
  };
}

function parseOptionalDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function extractGenerationMeta(state: AgentForecastGenerationState): WorkerCheckpointSqlMeta {
  return {
    lastSessionDate: state.completedSessionDate ?? state.sessionDate ?? null,
    lastStatus: state.lastStatus ?? state.lastCycleStatus,
    lastError: state.lastError ?? null,
    lastStartedAt: parseOptionalDate(state.lastCycleStartedAtUtc ?? state.lastAttemptAt),
    lastCompletedAt: parseOptionalDate(state.lastCycleCompletedAtUtc),
  };
}

function hasGenerationData(state: AgentForecastGenerationState): boolean {
  return (
    state.totalCycles > 0 ||
    state.totalForecastsRecorded > 0 ||
    state.lastCycleStatus !== 'NEVER_RUN' ||
    state.sessionDate !== null ||
    state.completedSessionDate !== null ||
    state.lastSymbol !== null ||
    state.retryQueue.length > 0 ||
    state.unresolvedSymbols.length > 0
  );
}

function compareGenerationFreshness(a: AgentForecastGenerationState, b: AgentForecastGenerationState): number {
  if (a.totalCycles !== b.totalCycles) return a.totalCycles - b.totalCycles;
  if (a.totalForecastsRecorded !== b.totalForecastsRecorded) {
    return a.totalForecastsRecorded - b.totalForecastsRecorded;
  }
  const tsA = Math.max(
    Date.parse(a.lastCycleCompletedAtUtc ?? '') || 0,
    Date.parse(a.lastAttemptAt ?? '') || 0,
    Date.parse(a.lastCycleStartedAtUtc ?? '') || 0,
  );
  const tsB = Math.max(
    Date.parse(b.lastCycleCompletedAtUtc ?? '') || 0,
    Date.parse(b.lastAttemptAt ?? '') || 0,
    Date.parse(b.lastCycleStartedAtUtc ?? '') || 0,
  );
  return tsA - tsB;
}

export function createAgentForecastGenerationWorker(deps: AgentForecastGenerationWorkerDependencies = {}) {
  const scanner = deps.scanner ?? agentScannerAdapter;
  const ledger = deps.ledger ?? agentForecastLedger;
  const generator = deps.generator ?? agentHistoricalAnalogueService;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const sqlStore = resolveDefaultWorkerCheckpointSqlPort<AgentForecastGenerationState>(
    WORKER_NAME,
    statePath,
    DEFAULT_STATE_PATH,
    deps.sqlStore,
  );
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxRetries = deps.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = deps.retryBaseDelayMs;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error('Forecast generation batch size must be between 1 and 50');
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 10) {
    throw new Error('Forecast generation maxRetries must be between 1 and 10');
  }
  if (retryBaseDelayMs !== undefined && (!Number.isFinite(retryBaseDelayMs) || retryBaseDelayMs < 0 || retryBaseDelayMs > MAX_RETRY_BACKOFF_MS)) {
    throw new Error('Forecast generation retryBaseDelayMs must be between 0 and 900000 ms');
  }

  let inFlight: Promise<AgentForecastGenerationCycleResult> | null = null;
  let sqlHydrated = false;
  let hydratePromise: Promise<WorkerHydrationResult> | null = null;

  function readState(): AgentForecastGenerationState {
    const raw = readJsonSafe(statePath, emptyState(), {
      validate: isState,
      throwOnCorruptWithoutBackup: true,
    });
    return normalizeGenerationState(raw);
  }

  async function writeStateSqlFirst(state: AgentForecastGenerationState): Promise<void> {
    await writeWorkerStateSqlFirst({
      workerLabel: 'agentForecastGenerationWorker',
      statePath,
      state,
      meta: extractGenerationMeta(state),
      validate: isState,
      sqlStore,
    });
  }

  async function hydrateFromSql(): Promise<WorkerHydrationResult> {
    if (hydratePromise) return hydratePromise;
    hydratePromise = reconcileWorkerCheckpointSqlFirst<AgentForecastGenerationState>({
      workerLabel: 'agentForecastGenerationWorker',
      statePath,
      emptyState,
      validate: isState,
      normalize: normalizeGenerationState,
      sqlStore,
      extractMeta: extractGenerationMeta,
      compareFreshness: compareGenerationFreshness,
      hasData: hasGenerationData,
    })
      .then((res) => {
        sqlHydrated = res.hydration.status !== 'FALLBACK_LOCAL';
        return res.hydration;
      })
      .finally(() => {
        hydratePromise = null;
      });
    return hydratePromise;
  }

  async function ensureHydrated(): Promise<void> {
    if (!sqlStore || sqlHydrated) return;
    await hydrateFromSql();
  }

  async function getStatus(): Promise<AgentForecastGenerationState> {
    await ensureHydrated();
    return withFileLock(statePath, () => readState());
  }

  async function runCycle(): Promise<AgentForecastGenerationCycleResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      await ensureHydrated();
      const startedAtUtc = now().toISOString();
      let state = await withFileLock(statePath, async () => {
        const current = readState();
        const next: AgentForecastGenerationState = {
          ...current,
          lastCycleStartedAtUtc: startedAtUtc,
          lastAttemptAt: startedAtUtc,
          lastCycleStatus: 'RUNNING',
          lastStatus: 'RUNNING',
        };
        await writeStateSqlFirst(next);
        return next;
      });
      const errors: string[] = [];
      let snapshot: AgentScannerSnapshot;
      try {
        snapshot = await scanner.readSnapshot();
      } catch (error) {
        errors.push('Scanner snapshot: ' + (error instanceof Error ? error.message : String(error)));
        snapshot = {
          schemaVersion: 1, status: 'UNAVAILABLE', source: 'EXISTING_NSE_SCANNER',
          readOnly: true, latestSessionDate: null, capturedAtUtc: startedAtUtc,
          freshnessStatus: 'NOT_EVALUATED', rowCount: 0, rows: [],
          unavailableReason: 'SCANNER_LOAD_FAILED',
        };
      }

      if (snapshot.status !== 'READY' || !isIsoDate(snapshot.latestSessionDate)) {
        const completedAtUtc = now().toISOString();
        const reason = snapshot.status === 'UNAVAILABLE'
          ? `SCANNER_UNAVAILABLE:${snapshot.unavailableReason}`
          : `INVALID_SCANNER_SESSION_DATE:${String(snapshot.latestSessionDate ?? 'null')}`;
        if (!errors.some((e) => e.includes(reason))) {
          errors.push(reason);
        }
        const lastError = errors.join('; ').slice(0, 2000);
        const result: AgentForecastGenerationCycleResult = {
          status: 'UNAVAILABLE', sessionDate: null, scannerSymbols: 0, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: errors.slice(0, 20),
          completedAtUtc,
        };
        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            ...current,
            lastCycleCompletedAtUtc: completedAtUtc,
            lastAttemptAt: startedAtUtc,
            lastCycleStatus: 'UNAVAILABLE',
            lastStatus: 'UNAVAILABLE',
            lastError,
            retryable: true,
            totalCycles: current.totalCycles + 1,
          });
        });
        return result;
      }

      const sessionDate = snapshot.latestSessionDate;
      const unique = new Set<string>();
      const symbols = snapshot.rows
        .filter(row => row.series.trim().toUpperCase() === 'EQ' && row.asOfSessionDate === sessionDate)
        .map(row => row.symbol.trim().toUpperCase())
        .filter(symbol => isValidSymbol(symbol) && !unique.has(symbol) && Boolean(unique.add(symbol)))
        .sort((a, b) => a.localeCompare(b));
      const scannerUniverseHash = crypto.createHash('sha256').update(symbols.join('|')).digest('hex');

      if (state.sessionDate !== sessionDate || state.scannerUniverseHash !== scannerUniverseHash) {
        state = {
          ...state,
          sessionDate,
          scannerUniverseHash,
          lastSymbol: null,
          completedSessionDate: null,
          retryQueue: [],
          unresolvedSymbols: [],
        };
      }
      await withFileLock(statePath, async () => {
        const current = readState();
        if (current.sessionDate !== sessionDate || current.scannerUniverseHash !== scannerUniverseHash) {
          await writeStateSqlFirst({
            ...current,
            sessionDate,
            scannerUniverseHash,
            lastSymbol: null,
            completedSessionDate: null,
            retryQueue: [],
            unresolvedSymbols: [],
          });
        }
      });

      if (symbols.length === 0) {
        const completedAtUtc = now().toISOString();
        errors.push('NO_VALID_EQ_SCANNER_SYMBOLS');
        const lastError = errors.join('; ').slice(0, 2000);
        const result: AgentForecastGenerationCycleResult = {
          status: 'UNAVAILABLE', sessionDate, scannerSymbols: 0, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: errors.slice(0, 20),
          completedAtUtc,
        };
        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            ...current,
            sessionDate,
            lastCycleCompletedAtUtc: completedAtUtc,
            lastAttemptAt: startedAtUtc,
            lastCycleStatus: 'UNAVAILABLE',
            lastStatus: 'UNAVAILABLE',
            lastError,
            retryable: true,
            totalCycles: current.totalCycles + 1,
          });
        });
        return result;
      }

      if (
        state.completedSessionDate === sessionDate &&
        state.unresolvedSymbols.length === 0 &&
        state.retryQueue.length === 0
      ) {
        const completedAtUtc = now().toISOString();
        const result: AgentForecastGenerationCycleResult = {
          status: 'SESSION_COMPLETE', sessionDate, scannerSymbols: symbols.length, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: [], completedAtUtc,
        };
        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            ...current,
            sessionDate,
            completedSessionDate: sessionDate,
            lastCycleCompletedAtUtc: completedAtUtc,
            lastAttemptAt: startedAtUtc,
            lastCycleStatus: 'SESSION_COMPLETE',
            lastStatus: 'SESSION_COMPLETE',
            lastError: null,
            retryable: false,
            totalCycles: current.totalCycles + 1,
          });
        });
        return result;
      }

      const symbolSet = new Set(symbols);
      const retryMap = new Map<string, AgentForecastRetryEntry>(
        state.retryQueue.filter((r) => symbolSet.has(r.symbol)).map((r) => [r.symbol, r]),
      );
      const unresolvedMap = new Map<string, AgentForecastUnresolvedEntry>(
        state.unresolvedSymbols.filter((u) => symbolSet.has(u.symbol)).map((u) => [u.symbol, u]),
      );
      for (const unresolvedSym of unresolvedMap.keys()) {
        retryMap.delete(unresolvedSym);
      }

      const startedAtMs = Date.parse(startedAtUtc);
      const dueRetries = Array.from(retryMap.values())
        .filter((entry) => Date.parse(entry.nextRetryAtUtc) <= startedAtMs)
        .sort((a, b) => Date.parse(a.nextRetryAtUtc) - Date.parse(b.nextRetryAtUtc) || a.symbol.localeCompare(b.symbol));

      const freshCandidates = symbols.filter(
        (symbol) =>
          (state.lastSymbol === null || symbol > state.lastSymbol) &&
          !retryMap.has(symbol) &&
          !unresolvedMap.has(symbol),
      );
      const selected = [
        ...dueRetries.map((entry) => entry.symbol),
        ...freshCandidates,
      ].slice(0, batchSize);

      const existing = new Set<string>();
      let ledgerReadFailed = false;
      try {
        for (const event of ledger.read().events) {
          if (event.eventType === 'ISSUED' && event.issue) {
            existing.add(forecastKey(event.issue.symbol, event.issue.horizon, event.issue.asOfSessionDate));
          }
        }
      } catch (error) {
        ledgerReadFailed = true;
        errors.push('Forecast ledger: ' + (error instanceof Error ? error.message : String(error)).slice(0, 250));
      }

      let workingLastSymbol = state.lastSymbol;
      let forecastsRecorded = 0;
      let insufficient = 0;
      let dataQualityBlocked = 0;
      let alreadyIssued = 0;
      let symbolsAttempted = 0;

      for (const symbol of ledgerReadFailed ? [] : selected) {
        const missing = AGENT_FORECAST_HORIZONS.filter(horizon => !existing.has(forecastKey(symbol, horizon, sessionDate)));
        alreadyIssued += AGENT_FORECAST_HORIZONS.length - missing.length;
        if (missing.length === 0) {
          symbolsAttempted += 1;
          retryMap.delete(symbol);
          if (workingLastSymbol === null || symbol > workingLastSymbol) {
            workingLastSymbol = symbol;
          }
        } else {
          try {
            const results = await generator.generateForSymbol(symbol, missing);
            if (results.length !== missing.length || new Set(results.map(item => item.forecast.horizon)).size !== missing.length || results.some(item => !missing.includes(item.forecast.horizon))) {
              throw new Error('FORECAST_GENERATOR_RETURNED_INCOMPLETE_HORIZON_SET');
            }
            symbolsAttempted += 1;
            retryMap.delete(symbol);
            if (workingLastSymbol === null || symbol > workingLastSymbol) {
              workingLastSymbol = symbol;
            }
            for (const item of results) {
              if (item.status === 'RECORDED') {
                forecastsRecorded += 1;
                existing.add(forecastKey(symbol, item.forecast.horizon, sessionDate));
              } else if (item.status === 'DATA_QUALITY_BLOCKED') dataQualityBlocked += 1;
              else insufficient += 1;
            }
          } catch (error) {
            const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 250);
            if (errors.length < 20) errors.push(`${symbol}: ${errMsg}`);
            const prevAttempts = retryMap.get(symbol)?.attempts ?? 0;
            const nextAttempts = prevAttempts + 1;
            const failedAtUtc = now().toISOString();
            const failedAtMs = Date.parse(failedAtUtc);
            if (nextAttempts >= maxRetries) {
              retryMap.delete(symbol);
              unresolvedMap.set(symbol, {
                symbol,
                attempts: nextAttempts,
                exhaustedAtUtc: failedAtUtc,
                lastError: errMsg,
                reason: 'RETRY_EXHAUSTED',
              });
              if (workingLastSymbol === null || symbol > workingLastSymbol) {
                workingLastSymbol = symbol;
              }
            } else {
              retryMap.set(symbol, {
                symbol,
                attempts: nextAttempts,
                lastAttemptAtUtc: failedAtUtc,
                nextRetryAtUtc: computeNextRetryAtUtc(nextAttempts, failedAtMs, retryBaseDelayMs),
                lastError: errMsg,
              });
            }
          }
        }
        const persistedRetryQueue = Array.from(retryMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
        const persistedUnresolved = Array.from(unresolvedMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
        const checkpointSymbol = workingLastSymbol;
        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            ...current,
            sessionDate,
            scannerUniverseHash,
            lastSymbol: checkpointSymbol,
            completedSessionDate: null,
            retryQueue: persistedRetryQueue,
            unresolvedSymbols: persistedUnresolved,
          });
        });
      }

      const nextRetryQueue = Array.from(retryMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
      const nextUnresolved = Array.from(unresolvedMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
      const remainingFreshCount = ledgerReadFailed
        ? Math.max(1, freshCandidates.length)
        : symbols.filter(
            (symbol) =>
              (workingLastSymbol === null || symbol > workingLastSymbol) &&
              !retryMap.has(symbol) &&
              !unresolvedMap.has(symbol),
          ).length;

      const sessionComplete =
        !ledgerReadFailed &&
        remainingFreshCount === 0 &&
        nextRetryQueue.length === 0 &&
        nextUnresolved.length === 0 &&
        errors.length === 0;

      const completedAtUtc = now().toISOString();
      const status: AgentForecastGenerationCycleResult['status'] = sessionComplete
        ? 'SESSION_COMPLETE'
        : (ledgerReadFailed || errors.length > 0 || nextRetryQueue.length > 0 || nextUnresolved.length > 0)
          ? 'PARTIAL'
          : 'SUCCESS';

      const summaryErrors = [...errors];
      if (summaryErrors.length === 0 && nextUnresolved.length > 0) {
        for (const entry of nextUnresolved.slice(0, 20)) {
          summaryErrors.push(`${entry.symbol}: RETRY_EXHAUSTED (${entry.attempts} attempts): ${entry.lastError}`);
        }
      }
      if (summaryErrors.length === 0 && nextRetryQueue.length > 0) {
        for (const entry of nextRetryQueue.slice(0, 20)) {
          summaryErrors.push(`${entry.symbol}: RETRY_DEFERRED_UNTIL_${entry.nextRetryAtUtc}: ${entry.lastError}`);
        }
      }

      const lastError = status === 'SUCCESS' || status === 'SESSION_COMPLETE'
        ? null
        : (summaryErrors.length > 0 ? summaryErrors.join('; ').slice(0, 2000) : null);
      const retryable = ledgerReadFailed || nextRetryQueue.length > 0;

      await withFileLock(statePath, async () => {
        const current = readState();
        await writeStateSqlFirst({
          ...current,
          sessionDate,
          scannerUniverseHash,
          lastSymbol: sessionComplete ? null : workingLastSymbol,
          completedSessionDate: sessionComplete ? sessionDate : null,
          lastCycleCompletedAtUtc: completedAtUtc,
          lastAttemptAt: startedAtUtc,
          lastCycleStatus: status,
          lastStatus: status,
          lastError,
          retryable,
          retryQueue: nextRetryQueue,
          unresolvedSymbols: nextUnresolved,
          totalCycles: current.totalCycles + 1,
          totalForecastsRecorded: current.totalForecastsRecorded + forecastsRecorded,
        });
      });

      return {
        status,
        sessionDate,
        scannerSymbols: symbols.length,
        symbolsAttempted,
        forecastsRecorded,
        insufficient,
        dataQualityBlocked,
        alreadyIssued,
        errors: summaryErrors.slice(0, 20),
        completedAtUtc,
      };
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  return { runCycle, getStatus, hydrateFromSql };
}

export interface AgentForecastGenerationScheduler {
  stop(): Promise<void>;
  runNow(): Promise<AgentForecastGenerationCycleResult | null>;
}

const defaultWorker = createAgentForecastGenerationWorker();
const defaultSchedulerState = { enabled: false, running: false, intervalMs: null as number | null };

export function startAgentForecastGenerationScheduler(options: {
  worker?: ReturnType<typeof createAgentForecastGenerationWorker>;
  intervalMs?: number;
  onCycle?: (result: AgentForecastGenerationCycleResult) => void;
  onError?: (error: unknown) => void;
} = {}): AgentForecastGenerationScheduler {
  const worker = options.worker ?? defaultWorker;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 60 * 60_000) {
    throw new Error('Forecast generation interval must be between 1 minute and 1 hour');
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<AgentForecastGenerationCycleResult> | null = null;
  const tick = async (): Promise<AgentForecastGenerationCycleResult | null> => {
    if (stopped || tickInFlight) return tickInFlight ?? null;
    tickInFlight = worker.runCycle();
    try {
      const result = await tickInFlight;
      options.onCycle?.(result);
      return result;
    } catch (error) {
      options.onError?.(error);
      return null;
    } finally {
      tickInFlight = null;
    }
  };
  void tick();
  timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();
  if (worker === defaultWorker) {
    defaultSchedulerState.enabled = true;
    defaultSchedulerState.running = true;
    defaultSchedulerState.intervalMs = intervalMs;
  }
  return {
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      // Prevent new ticks, then drain the currently executing cycle before shutdown.
      await tickInFlight?.catch(() => undefined);
      if (worker === defaultWorker) {
        defaultSchedulerState.enabled = false;
        defaultSchedulerState.running = false;
      }
    },
    runNow: tick,
  };
}

export async function hydrateDefaultAgentForecastGenerationFromSql() {
  return defaultWorker.hydrateFromSql();
}

export async function getDefaultAgentForecastGenerationStatus() {
  return { ...(await defaultWorker.getStatus()), scheduler: { ...defaultSchedulerState } };
}
