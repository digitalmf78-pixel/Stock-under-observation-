import crypto from 'node:crypto';
import { aimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';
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
  totalCycles: number;
  totalForecastsRecorded: number;
  retryQueue?: Array<{ symbol: string; attempts: number; nextRetryAtUtc: string; reason: string }>;
  lastUnavailableReason?: string | null;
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
    ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL', 'UNAVAILABLE', 'SESSION_COMPLETE'].includes(String(v.lastCycleStatus)) &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0 &&
    Number.isInteger(v.totalForecastsRecorded) && Number(v.totalForecastsRecorded) >= 0 &&
    (v.retryQueue === undefined || (Array.isArray(v.retryQueue) && v.retryQueue.length <= 5000 &&
      v.retryQueue.every((item) => Boolean(item && typeof item === 'object' &&
        typeof (item as Record<string, unknown>).symbol === 'string' &&
        /^[A-Z0-9&.-]{1,30}$/.test(String((item as Record<string, unknown>).symbol)) &&
        Number.isInteger((item as Record<string, unknown>).attempts) &&
        Number((item as Record<string, unknown>).attempts) >= 1 &&
        Number((item as Record<string, unknown>).attempts) <= 4 &&
        isIsoUtc((item as Record<string, unknown>).nextRetryAtUtc) &&
        typeof (item as Record<string, unknown>).reason === 'string' &&
        String((item as Record<string, unknown>).reason).length <= 250)))) &&
    (v.lastUnavailableReason === undefined || v.lastUnavailableReason === null ||
      (typeof v.lastUnavailableReason === 'string' && v.lastUnavailableReason.length <= 250));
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
    totalCycles: 0,
    totalForecastsRecorded: 0,
    retryQueue: [],
    lastUnavailableReason: null,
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
    return readJsonSafe(statePath, emptyState(), {
      validate: isState,
      throwOnCorruptWithoutBackup: true,
    });
  }

  function writeState(state: AgentForecastGenerationState): void {
    atomicWriteJsonSync(statePath, state, { pretty: true, preserveBackup: true, validate: isState });
  }

  async function getStatus(): Promise<AgentForecastGenerationState> {
    return withFileLock(statePath, () => readState());
  }

  async function runCycle(): Promise<AgentForecastGenerationCycleResult> {
    if (inFlight) return inFlight;
    // Serialize full cycles across separate worker instances sharing this state file (single process only).
    inFlight = withFileLock(statePath + '.cycle', async () => {
      const startedAtUtc = now().toISOString();
      let state = await withFileLock(statePath, () => {
        const current = readState();
        const next = { ...current, lastCycleStartedAtUtc: startedAtUtc, lastCycleStatus: 'RUNNING' as const };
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
        const result: AgentForecastGenerationCycleResult = {
          status: 'UNAVAILABLE', sessionDate: null, scannerSymbols: 0, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: errors.length ? errors : ['Validated Scanner session is unavailable; generation was not attempted.'],
          completedAtUtc,
        };
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({ ...current, lastCycleCompletedAtUtc: completedAtUtc, lastCycleStatus: 'UNAVAILABLE', totalCycles: current.totalCycles + 1 });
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
        state = { ...state, sessionDate, scannerUniverseHash, lastSymbol: null, completedSessionDate: null, retryQueue: [], lastUnavailableReason: null };
      }
      await withFileLock(statePath, () => {
        const current = readState();
        if (current.sessionDate !== sessionDate || current.scannerUniverseHash !== scannerUniverseHash) {
          writeState({ ...current, sessionDate, scannerUniverseHash, lastSymbol: null, completedSessionDate: null, retryQueue: [], lastUnavailableReason: null });
        }
      });

      if (symbols.length === 0) {
        const completedAtUtc = now().toISOString();
        const result: AgentForecastGenerationCycleResult = {
          status: 'UNAVAILABLE', sessionDate, scannerSymbols: 0, symbolsAttempted: 0,
          forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0,
          errors: ['Scanner snapshot contained no validated EQ symbols for the current session.'],
          completedAtUtc,
        };
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({ ...current, sessionDate, lastCycleCompletedAtUtc: completedAtUtc, lastCycleStatus: 'UNAVAILABLE', totalCycles: current.totalCycles + 1 });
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
          writeState({ ...current, sessionDate, completedSessionDate: sessionDate, lastCycleCompletedAtUtc: completedAtUtc, lastCycleStatus: 'SESSION_COMPLETE', totalCycles: current.totalCycles + 1 });
        });
        return result;
      }

      const nextIndex = state.lastSymbol ? symbols.findIndex(symbol => symbol > state.lastSymbol!) : 0;
      const startIndex = nextIndex < 0 ? symbols.length : nextIndex;
      const retryQueue = [...(state.retryQueue ?? [])];
      const nowMs = now().getTime();
      const dueRetries = retryQueue
        .filter((item) => symbols.includes(item.symbol) && Date.parse(item.nextRetryAtUtc) <= nowMs)
        .map((item) => item.symbol);
      const freshSelected = symbols.slice(startIndex, startIndex + Math.max(0, batchSize - dueRetries.length));
      const selected = [...new Set([...dueRetries, ...freshSelected])].slice(0, batchSize);
      const retrying = new Set(dueRetries);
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
          retryQueue.splice(0, retryQueue.length, ...retryQueue.filter((item) => item.symbol !== symbol));
        } else {
          try {
            const results = await generator.generateForSymbol(symbol, missing);
            if (results.length !== missing.length || new Set(results.map(item => item.forecast.horizon)).size !== missing.length || results.some(item => !missing.includes(item.forecast.horizon))) {
              throw new Error('FORECAST_GENERATOR_RETURNED_INCOMPLETE_HORIZON_SET');
            }
            symbolsAttempted += 1;
            let retryReason: string | null = null;
            for (const item of results) {
              if (item.status === 'RECORDED') {
                forecastsRecorded += 1;
                existing.add(forecastKey(symbol, item.forecast.horizon, sessionDate));
              } else if (item.status === 'DATA_QUALITY_BLOCKED') {
                dataQualityBlocked += 1;
                retryReason = 'DATA_QUALITY_BLOCKED';
              } else if (item.status === 'INSUFFICIENT_HISTORY') {
                insufficient += 1;
                retryReason = 'INSUFFICIENT_HISTORY';
              } else {
                insufficient += 1;
              }
            }
            const priorRetry = retryQueue.find((item) => item.symbol === symbol);
            if (retryReason) {
              const attempts = (priorRetry?.attempts ?? 0) + 1;
              const filtered = retryQueue.filter((item) => item.symbol !== symbol);
              if (attempts <= 4) {
                const delayMs = Math.min(2 * 60 * 60_000, 15 * 60_000 * (2 ** (attempts - 1)));
                filtered.push({
                  symbol, attempts,
                  nextRetryAtUtc: new Date(now().getTime() + delayMs).toISOString(),
                  reason: retryReason,
                });
                retryQueue.splice(0, retryQueue.length, ...filtered);
              } else {
                retryQueue.splice(0, retryQueue.length, ...filtered);
                errors.push(symbol + ': retry limit reached after repeated ' + retryReason);
              }
            } else {
              retryQueue.splice(0, retryQueue.length, ...retryQueue.filter((item) => item.symbol !== symbol));
            }
          } catch (error) {
            errors.push(symbol + ': ' + (error instanceof Error ? error.message : String(error)).slice(0, 250));
            break;
          }
        }
        await withFileLock(statePath, () => {
          const current = readState();
          writeState({
            ...current,
            sessionDate,
            scannerUniverseHash,
            retryQueue,
            lastUnavailableReason: retryQueue.length
              ? retryQueue.map((item) => item.symbol + ':' + item.reason).join(', ').slice(0, 250)
              : current.lastUnavailableReason ?? null,
            lastSymbol: retrying.has(symbol) ? current.lastSymbol : symbol,
            completedSessionDate: null,
          });
        });
        if (errors.length) break;
      }

      const freshReachedEnd = startIndex + freshSelected.length >= symbols.length;
      const pendingRetries = retryQueue.length > 0;
      const waitingForRetry = pendingRetries && !retryQueue.some((item) => Date.parse(item.nextRetryAtUtc) <= now().getTime());
      if (selected.length === 0 && waitingForRetry) {
        errors.push('Retry backoff active for ' + retryQueue.length + ' symbol(s); next retry is scheduled.');
      }
      const reachedEnd = freshReachedEnd && !pendingRetries;
      const completedAtUtc = now().toISOString();
      const status: AgentForecastGenerationCycleResult['status'] =
        errors.length || pendingRetries ? 'PARTIAL' : reachedEnd ? 'SESSION_COMPLETE' : 'SUCCESS';
      const lastUnavailableReason = retryQueue.length
        ? retryQueue.map((item) => item.symbol + ':' + item.reason).join(', ').slice(0, 250)
        : errors.length ? errors[0]!.slice(0, 250) : null;
      await withFileLock(statePath, () => {
        const current = readState();
        writeState({
          ...current,
          sessionDate,
          scannerUniverseHash,
          retryQueue,
          lastUnavailableReason,
          lastSymbol: reachedEnd ? null : current.lastSymbol,
          completedSessionDate: reachedEnd ? sessionDate : null,
          lastCycleCompletedAtUtc: completedAtUtc,
          lastCycleStatus: status,
          totalCycles: current.totalCycles + 1,
          totalForecastsRecorded: current.totalForecastsRecorded + forecastsRecorded,
        });
      });

      return {
        status, sessionDate, scannerSymbols: symbols.length, symbolsAttempted,
        forecastsRecorded, insufficient, dataQualityBlocked, alreadyIssued, errors,
        completedAtUtc,
      };
    }).finally(() => { inFlight = null; });
    return inFlight;
  }

  return { runCycle, getStatus };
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
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-forecast-generation',
        resultStatus: result.status,
        completedAtUtc: result.completedAtUtc,
        lastSessionDate: result.sessionDate,
        metadata: {
          scannerSymbols: result.scannerSymbols,
          symbolsAttempted: result.symbolsAttempted,
          forecastsRecorded: result.forecastsRecorded,
          insufficient: result.insufficient,
          dataQualityBlocked: result.dataQualityBlocked,
          alreadyIssued: result.alreadyIssued,
        },
        errors: result.errors,
      });
      options.onCycle?.(result);
      return result;
    } catch (error) {
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-forecast-generation',
        resultStatus: 'FAILED',
        completedAtUtc: new Date().toISOString(),
        errors: [error instanceof Error ? error.message : String(error)],
      });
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
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (worker === defaultWorker) {
        defaultSchedulerState.enabled = false;
        defaultSchedulerState.running = false;
      }
      if (tickInFlight) await tickInFlight.then(() => undefined, () => undefined);
    },
    runNow: tick,
  };
}

export async function getDefaultAgentForecastGenerationStatus() {
  return { ...(await defaultWorker.getStatus()), scheduler: { ...defaultSchedulerState } };
}
