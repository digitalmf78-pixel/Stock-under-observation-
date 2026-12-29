import type { DailyBhavRow } from '../src/types/trading.ts';
import { aimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import {
  agentForecastLedger,
  type AgentForecastLedgerDocument,
  type AgentForecastResolveResult,
} from './agentForecastLedger.ts';
import { nsePipeline } from './nsePipeline.ts';

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_MAX_PER_CYCLE = 100;
const DEFAULT_CURSOR_PATH = path.join(process.cwd(), 'data', 'research', 'agent_forecast_lifecycle_cursor.json');

interface AgentForecastLifecycleCursor {
  schemaVersion: 1;
  lastProcessedForecastId: string | null;
  updatedAtUtc: string;
}

function isCursor(value: unknown): value is AgentForecastLifecycleCursor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    (v.lastProcessedForecastId === null || (typeof v.lastProcessedForecastId === 'string' && /^[a-f0-9]{64}$/i.test(v.lastProcessedForecastId))) &&
    typeof v.updatedAtUtc === 'string' && Number.isFinite(Date.parse(v.updatedAtUtc)) &&
    new Date(Date.parse(v.updatedAtUtc)).toISOString() === v.updatedAtUtc;
}

function emptyCursor(): AgentForecastLifecycleCursor {
  return { schemaVersion: 1, lastProcessedForecastId: null, updatedAtUtc: new Date(0).toISOString() };
}

type LedgerPort = {
  read(): AgentForecastLedgerDocument;
  resolveFromBars(
    forecastId: string,
    history: ReadonlyArray<DailyBhavRow>,
    resolutionAsOfDate: string,
  ): Promise<AgentForecastResolveResult>;
};

type PriceSourcePort = {
  isLoaded?(): boolean;
  getLatestValidatedSessionDate(): string | null;
  getHistoryForSymbol(symbol: string): DailyBhavRow[];
};

export interface AgentForecastLifecycleCycleResult {
  status: 'SUCCESS' | 'PARTIAL';
  scanned: number;
  resolved: number;
  waitingForMaturity: number;
  dataQualityBlocked: number;
  alreadyTerminal: number;
  errors: string[];
  asOfSessionDate: string;
  completedAtUtc: string;
}

export interface AgentForecastLifecycleWorkerDependencies {
  ledger?: LedgerPort;
  priceSource?: PriceSourcePort;
  maxPerCycle?: number;
  now?: () => Date;
  cursorPath?: string;
}

export function createAgentForecastLifecycleWorker(
  deps: AgentForecastLifecycleWorkerDependencies = {},
) {
  const ledger = deps.ledger ?? agentForecastLedger;
  const priceSource = deps.priceSource ?? nsePipeline;
  const maxPerCycle = deps.maxPerCycle ?? DEFAULT_MAX_PER_CYCLE;
  const now = deps.now ?? (() => new Date());
  const cursorPath = deps.cursorPath ?? DEFAULT_CURSOR_PATH;
  if (!Number.isInteger(maxPerCycle) || maxPerCycle < 1 || maxPerCycle > 1000) {
    throw new Error('Forecast lifecycle batch must be between 1 and 1000');
  }

  let inFlight: Promise<AgentForecastLifecycleCycleResult> | null = null;
  let lastResult: AgentForecastLifecycleCycleResult | null = null;
  let lastError: string | null = null;
  let totalCycles = 0;
  let totalResolved = 0;
  let lastProcessedForecastId: string | null = null;

  async function runCycle(): Promise<AgentForecastLifecycleCycleResult> {
    if (inFlight) return inFlight;
    if (priceSource.isLoaded && !priceSource.isLoaded()) {
      return {
        status: 'PARTIAL', scanned: 0, resolved: 0, waitingForMaturity: 0, dataQualityBlocked: 0,
        alreadyTerminal: 0, errors: ['Validated NSE EOD history is not ready; forecast lifecycle deferred.'],
        asOfSessionDate: '', completedAtUtc: now().toISOString(),
      };
    }
    const cyclePromise = withFileLock<AgentForecastLifecycleCycleResult>(cursorPath, async (): Promise<AgentForecastLifecycleCycleResult> => {
      const cursor = readJsonSafe(cursorPath, emptyCursor(), { validate: isCursor, throwOnCorruptWithoutBackup: true });
      lastProcessedForecastId = cursor.lastProcessedForecastId;
      const asOfSessionDate = priceSource.getLatestValidatedSessionDate();
      if (!asOfSessionDate || !/^\d{4}-\d{2}-\d{2}$/.test(asOfSessionDate) || !Number.isFinite(Date.parse(asOfSessionDate + 'T00:00:00.000Z')) || new Date(asOfSessionDate + 'T00:00:00.000Z').toISOString().slice(0, 10) !== asOfSessionDate) {
        return {
          status: 'PARTIAL', scanned: 0, resolved: 0, waitingForMaturity: 0, dataQualityBlocked: 0,
          alreadyTerminal: 0, errors: ['Validated NSE EOD session date is unavailable; forecast lifecycle deferred.'],
          asOfSessionDate: '', completedAtUtc: now().toISOString(),
        };
      }
      const doc = ledger.read();
      const issued = new Map<string, { symbol: string }>();
      const terminal = new Set<string>();
      for (const event of doc.events) {
        if (event.eventType === 'ISSUED' && event.issue) {
          issued.set(event.forecastId, { symbol: event.issue.symbol });
        } else if (event.eventType !== 'ISSUED') {
          terminal.add(event.forecastId);
        }
      }

      // Rotate over the append-only ISSUED sequence, not only currently pending
      // forecasts. A resolved cursor ID must remain findable or later pending
      // forecasts can be starved by repeatedly restarting at index zero.
      const allIssued = Array.from(issued.entries());
      const previousIndex = lastProcessedForecastId
        ? allIssued.findIndex(([forecastId]) => forecastId === lastProcessedForecastId)
        : -1;
      const startIndex = previousIndex >= 0 ? (previousIndex + 1) % Math.max(1, allIssued.length) : 0;
      const orderedPending = allIssued.length
        ? Array.from({ length: allIssued.length }, (_unused, index) => allIssued[(startIndex + index) % allIssued.length]!)
          .filter(([forecastId]) => !terminal.has(forecastId))
        : [];
      const pending = orderedPending.slice(0, maxPerCycle);
      let resolved = 0;
      let waitingForMaturity = 0;
      let dataQualityBlocked = 0;
      let alreadyTerminal = 0;
      const errors: string[] = [];

      for (const [forecastId, issue] of pending) {
        try {
          const result = await ledger.resolveFromBars(
            forecastId,
            priceSource.getHistoryForSymbol(issue.symbol),
            asOfSessionDate,
          );
          if (result.status === 'RESOLVED') resolved += 1;
          else if (result.status === 'WAITING_FOR_MATURITY') waitingForMaturity += 1;
          else if (result.status === 'DATA_QUALITY_BLOCKED') dataQualityBlocked += 1;
          else alreadyTerminal += 1;
        } catch (error) {
          if (errors.length < 20) errors.push(
            forecastId + ': ' + (error instanceof Error ? error.message : String(error)).slice(0, 250),
          );
        }
      }

      if (pending.length > 0) {
        lastProcessedForecastId = pending[pending.length - 1]![0];
        atomicWriteJsonSync(cursorPath, {
          schemaVersion: 1,
          lastProcessedForecastId,
          updatedAtUtc: now().toISOString(),
        } satisfies AgentForecastLifecycleCursor, { pretty: true, preserveBackup: true, validate: isCursor });
      }
      const completedAtUtc = now().toISOString();
      const result: AgentForecastLifecycleCycleResult = {
        status: errors.length > 0 ? 'PARTIAL' : 'SUCCESS',
        scanned: pending.length,
        resolved,
        waitingForMaturity,
        dataQualityBlocked,
        alreadyTerminal,
        errors,
        asOfSessionDate,
        completedAtUtc,
      };
      totalCycles += 1;
      totalResolved += resolved;
      lastResult = result;
      lastError = errors.length ? errors.join('; ').slice(0, 2000) : null;
      return result;
    });
    let trackedPromise: Promise<AgentForecastLifecycleCycleResult>;
    trackedPromise = cyclePromise.finally(() => {
      if (inFlight === trackedPromise) inFlight = null;
    });
    inFlight = trackedPromise;
    return trackedPromise;
  }

  function getStatus() {
    return {
      running: inFlight !== null,
      totalCycles,
      totalResolved,
      lastError,
      lastResult,
      lastProcessedForecastId,
      maxPerCycle,
      limitations: [
        'This worker resolves already-issued forecasts only; it does not generate new forecasts.',
        'It runs inside the Node server process and stops when that process stops or sleeps.',
        'Ledger persistence uses the existing process-local filesystem lock; multi-host durability is not established.',
        'Only validated NSE EQ Bhavcopy bars can resolve a forecast; incomplete horizons remain pending.',
      ],
    };
  }

  return { runCycle, getStatus };
}

export interface AgentForecastLifecycleScheduler {
  stop(): Promise<void>;
  runNow(): Promise<AgentForecastLifecycleCycleResult | null>;
}

const defaultWorker = createAgentForecastLifecycleWorker();
const defaultSchedulerState: { enabled: boolean; running: boolean; intervalMs: number | null } = {
  enabled: false,
  running: false,
  intervalMs: null,
};

export function startAgentForecastLifecycleScheduler(options: {
  worker?: ReturnType<typeof createAgentForecastLifecycleWorker>;
  intervalMs?: number;
  onCycle?: (result: AgentForecastLifecycleCycleResult) => void;
  onError?: (error: unknown) => void;
} = {}): AgentForecastLifecycleScheduler {
  const worker = options.worker ?? defaultWorker;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs < 10_000 || intervalMs > 60 * 60_000) {
    throw new Error('Forecast lifecycle interval must be between 10 seconds and 1 hour');
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<AgentForecastLifecycleCycleResult> | null = null;

  const tick = async (): Promise<AgentForecastLifecycleCycleResult | null> => {
    if (stopped || tickInFlight) return tickInFlight ?? null;
    tickInFlight = worker.runCycle();
    try {
      const result = await tickInFlight;
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-forecast-lifecycle',
        resultStatus: result.status,
        completedAtUtc: result.completedAtUtc,
        lastSessionDate: result.asOfSessionDate,
        metadata: {
          scanned: result.scanned,
          resolved: result.resolved,
          waitingForMaturity: result.waitingForMaturity,
          dataQualityBlocked: result.dataQualityBlocked,
          alreadyTerminal: result.alreadyTerminal,
        },
        errors: result.errors,
      });
      options.onCycle?.(result);
      return result;
    } catch (error) {
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-forecast-lifecycle',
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

export function getDefaultAgentForecastLifecycleStatus() {
  return {
    ...defaultWorker.getStatus(),
    scheduler: { ...defaultSchedulerState },
  };
}
