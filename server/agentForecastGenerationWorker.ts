import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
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

const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_forecast_generation_state.json');
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_INTERVAL_MS = 15 * 60_000;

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
  now?: () => Date;
  batchSize?: number;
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

const VALID_STATUSES = ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL', 'UNAVAILABLE', 'SESSION_COMPLETE'];

function isState(value: unknown): value is AgentForecastGenerationState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    (v.sessionDate === null || isIsoDate(v.sessionDate)) &&
    (v.scannerUniverseHash === null || (typeof v.scannerUniverseHash === 'string' && /^[a-f0-9]{64}$/.test(v.scannerUniverseHash))) &&
    (v.lastSymbol === null || (typeof v.lastSymbol === 'string' && /^[A-Z0-9&.-]{1,30}$/.test(v.lastSymbol))) &&
    (v.completedSessionDate === null || isIsoDate(v.completedSessionDate)) &&
    (v.lastCycleStartedAtUtc === null || isIsoUtc(v.lastCycleStartedAtUtc)) &&
    (v.lastCycleCompletedAtUtc === null || isIsoUtc(v.lastCycleCompletedAtUtc)) &&
    VALID_STATUSES.includes(String(v.lastCycleStatus)) &&
    (v.lastStatus === undefined || VALID_STATUSES.includes(String(v.lastStatus))) &&
    (v.lastError === undefined || v.lastError === null || typeof v.lastError === 'string') &&
    (v.lastAttemptAt === undefined || v.lastAttemptAt === null || isIsoUtc(v.lastAttemptAt)) &&
    (v.retryable === undefined || typeof v.retryable === 'boolean') &&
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
    totalCycles: 0,
    totalForecastsRecorded: 0,
  };
}

function forecastKey(symbol: string, horizon: number, sessionDate: string): string {
  return symbol + '|' + horizon + '|' + sessionDate;
}

export function createAgentForecastGenerationWorker(deps: AgentForecastGenerationWorkerDependencies = {}) {
  const scanner = deps.scanner ?? agentScannerAdapter;
  const ledger = deps.ledger ?? agentForecastLedger;
  const generator = deps.generator ?? agentHistoricalAnalogueService;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error('Forecast generation batch size must be between 1 and 50');
  }

  let inFlight: Promise<AgentForecastGenerationCycleResult> | null = null;

  function readState(): AgentForecastGenerationState {
    const raw = readJsonSafe(statePath, emptyState(), {
      validate: isState,
      throwOnCorruptWithoutBackup: true,
    });
    return {
      ...raw,
      lastStatus: raw.lastStatus ?? raw.lastCycleStatus,
      lastError: raw.lastError ?? null,
      lastAttemptAt: raw.lastAttemptAt ?? raw.lastCycleStartedAtUtc ?? null,
      retryable: typeof raw.retryable === 'boolean' ? raw.retryable : false,
    };
  }

  function writeState(state: AgentForecastGenerationState): void {
    atomicWriteJsonSync(statePath, state, { pretty: true, preserveBackup: true, validate: isState });
  }

  async function getStatus(): Promise<AgentForecastGenerationState> {
    return withFileLock(statePath, () => readState());
  }

  async function runCycle(): Promise<AgentForecastGenerationCycleResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const startedAtUtc = now().toISOString();
      let state = await withFileLock(statePath, () => {
        const current = readState();
        const next: AgentForecastGenerationState = {
          ...current,
          lastCycleStartedAtUtc: startedAtUtc,
          lastAttemptAt: startedAtUtc,
          lastCycleStatus: 'RUNNING',
          lastStatus: 'RUNNING',
        };
        writeState(next);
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
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({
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
        .filter(symbol => /^[A-Z0-9&.-]{1,30}$/.test(symbol) && !unique.has(symbol) && Boolean(unique.add(symbol)))
        .sort((a, b) => a.localeCompare(b));
      const scannerUniverseHash = crypto.createHash('sha256').update(symbols.join('|')).digest('hex');

      if (state.sessionDate !== sessionDate || state.scannerUniverseHash !== scannerUniverseHash) {
        state = { ...state, sessionDate, scannerUniverseHash, lastSymbol: null, completedSessionDate: null };
      }
      await withFileLock(statePath, () => {
        const current = readState();
        if (current.sessionDate !== sessionDate || current.scannerUniverseHash !== scannerUniverseHash) {
          writeState({ ...current, sessionDate, scannerUniverseHash, lastSymbol: null, completedSessionDate: null });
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
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({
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

      if (state.completedSessionDate === sessionDate) {
        const completedAtUtc = now().toISOString();
        const result: AgentForecastGenerationCycleResult = {
          status: 'SESSION_COMPLETE', sessionDate, scannerSymbols: symbols.length, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: [], completedAtUtc,
        };
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({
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

      const nextIndex = state.lastSymbol ? symbols.findIndex(symbol => symbol > state.lastSymbol!) : 0;
      const startIndex = nextIndex < 0 ? symbols.length : nextIndex;
      const selected = symbols.slice(startIndex, startIndex + batchSize);
      const existing = new Set<string>();
      try {
        for (const event of ledger.read().events) {
          if (event.eventType === 'ISSUED' && event.issue) {
            existing.add(forecastKey(event.issue.symbol, event.issue.horizon, event.issue.asOfSessionDate));
          }
        }
      } catch (error) {
        errors.push('Forecast ledger: ' + (error instanceof Error ? error.message : String(error)).slice(0, 250));
      }

      let forecastsRecorded = 0;
      let insufficient = 0;
      let dataQualityBlocked = 0;
      let alreadyIssued = 0;
      let symbolsAttempted = 0;

      for (const symbol of errors.length === 0 ? selected : []) {
        const missing = AGENT_FORECAST_HORIZONS.filter(horizon => !existing.has(forecastKey(symbol, horizon, sessionDate)));
        alreadyIssued += AGENT_FORECAST_HORIZONS.length - missing.length;
        if (missing.length === 0) {
          symbolsAttempted += 1;
        } else {
          try {
            const results = await generator.generateForSymbol(symbol, missing);
            if (results.length !== missing.length || new Set(results.map(item => item.forecast.horizon)).size !== missing.length || results.some(item => !missing.includes(item.forecast.horizon))) {
              throw new Error('FORECAST_GENERATOR_RETURNED_INCOMPLETE_HORIZON_SET');
            }
            symbolsAttempted += 1;
            for (const item of results) {
              if (item.status === 'RECORDED') {
                forecastsRecorded += 1;
                existing.add(forecastKey(symbol, item.forecast.horizon, sessionDate));
              } else if (item.status === 'DATA_QUALITY_BLOCKED') dataQualityBlocked += 1;
              else insufficient += 1;
            }
          } catch (error) {
            errors.push(symbol + ': ' + (error instanceof Error ? error.message : String(error)).slice(0, 250));
            break;
          }
        }
        const nextSymbol = symbol;
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({ ...current, sessionDate, scannerUniverseHash, lastSymbol: nextSymbol, completedSessionDate: null });
        });
        if (errors.length) break;
      }

      const reachedEnd = startIndex + selected.length >= symbols.length && errors.length === 0;
      const completedAtUtc = now().toISOString();
      const status: AgentForecastGenerationCycleResult['status'] = errors.length ? 'PARTIAL' : reachedEnd ? 'SESSION_COMPLETE' : 'SUCCESS';
      const lastError = errors.length > 0 ? errors.join('; ').slice(0, 2000) : null;
      const retryable = status === 'PARTIAL' || errors.length > 0;
      await withFileLock(statePath, () => {
        const current = readState();
        writeState({
          ...current,
          sessionDate,
          scannerUniverseHash,
          lastSymbol: reachedEnd ? null : current.lastSymbol,
          completedSessionDate: reachedEnd ? sessionDate : null,
          lastCycleCompletedAtUtc: completedAtUtc,
          lastAttemptAt: startedAtUtc,
          lastCycleStatus: status,
          lastStatus: status,
          lastError,
          retryable,
          totalCycles: current.totalCycles + 1,
          totalForecastsRecorded: current.totalForecastsRecorded + forecastsRecorded,
        });
      });

      return {
        status, sessionDate, scannerSymbols: symbols.length, symbolsAttempted,
        forecastsRecorded, insufficient, dataQualityBlocked, alreadyIssued, errors,
        completedAtUtc,
      };
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  return { runCycle, getStatus };
}

export interface AgentForecastGenerationScheduler {
  stop(): void;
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
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (worker === defaultWorker) {
        defaultSchedulerState.enabled = false;
        defaultSchedulerState.running = false;
      }
    },
    runNow: tick,
  };
}

export async function getDefaultAgentForecastGenerationStatus() {
  return { ...(await defaultWorker.getStatus()), scheduler: { ...defaultSchedulerState } };
}
