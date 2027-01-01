import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  agentForecastLedger,
  type AgentForecastLedgerDocument,
  type AgentForecastResolveResult,
} from './agentForecastLedger.ts';
import { readJsonSafe, withFileLock } from './filePersistence.ts';
import { nsePipeline } from './nsePipeline.ts';
import {
  reconcileWorkerCheckpointSqlFirst,
  resolveDefaultWorkerCheckpointSqlPort,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlMeta,
  type WorkerCheckpointSqlPort,
  type WorkerHydrationResult,
} from './workerCheckpointSql.ts';

const WORKER_NAME = 'agent_forecast_lifecycle';
const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_forecast_lifecycle_state.json');
const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_MAX_PER_CYCLE = 100;

type LedgerPort = {
  read(): AgentForecastLedgerDocument;
  resolveFromBars(
    forecastId: string,
    history: ReadonlyArray<DailyBhavRow>,
    resolutionAsOfDate: string,
  ): Promise<AgentForecastResolveResult>;
};

type PriceSourcePort = {
  getLatestSessionRefIso(): string;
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

export interface AgentForecastLifecycleState {
  schemaVersion: 1;
  lastProcessedForecastId: string | null;
  totalCycles: number;
  totalResolved: number;
  lastCycleAt: string | null;
  lastError: string | null;
  lastResult: AgentForecastLifecycleCycleResult | null;
}

export interface AgentForecastLifecycleWorkerDependencies {
  ledger?: LedgerPort;
  priceSource?: PriceSourcePort;
  statePath?: string;
  sqlStore?: WorkerCheckpointSqlPort<AgentForecastLifecycleState> | null;
  maxPerCycle?: number;
  now?: () => Date;
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  const canonical = new Date(ms).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isCycleResult(value: unknown): value is AgentForecastLifecycleCycleResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (v.status === 'SUCCESS' || v.status === 'PARTIAL') &&
    Number.isInteger(v.scanned) && Number(v.scanned) >= 0 &&
    Number.isInteger(v.resolved) && Number(v.resolved) >= 0 &&
    Number.isInteger(v.waitingForMaturity) && Number(v.waitingForMaturity) >= 0 &&
    Number.isInteger(v.dataQualityBlocked) && Number(v.dataQualityBlocked) >= 0 &&
    Number.isInteger(v.alreadyTerminal) && Number(v.alreadyTerminal) >= 0 &&
    Array.isArray(v.errors) && v.errors.every((e) => typeof e === 'string') &&
    typeof v.asOfSessionDate === 'string' &&
    isIsoUtc(v.completedAtUtc);
}

function isLifecycleState(value: unknown): value is AgentForecastLifecycleState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    (v.lastProcessedForecastId === null || (typeof v.lastProcessedForecastId === 'string' && v.lastProcessedForecastId.length > 0 && v.lastProcessedForecastId.length <= 128)) &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0 &&
    Number.isInteger(v.totalResolved) && Number(v.totalResolved) >= 0 &&
    (v.lastCycleAt === null || isIsoUtc(v.lastCycleAt)) &&
    (v.lastError === null || typeof v.lastError === 'string') &&
    (v.lastResult === null || isCycleResult(v.lastResult));
}

function emptyState(): AgentForecastLifecycleState {
  return {
    schemaVersion: 1,
    lastProcessedForecastId: null,
    totalCycles: 0,
    totalResolved: 0,
    lastCycleAt: null,
    lastError: null,
    lastResult: null,
  };
}

function extractLifecycleMeta(state: AgentForecastLifecycleState): WorkerCheckpointSqlMeta {
  const completedAt = state.lastCycleAt ? new Date(state.lastCycleAt) : null;
  return {
    lastSessionDate: state.lastResult?.asOfSessionDate ?? null,
    lastStatus: state.lastResult?.status ?? (state.lastError ? 'ERROR' : state.totalCycles > 0 ? 'SUCCESS' : 'NEVER_RUN'),
    lastError: state.lastError,
    lastStartedAt: null,
    lastCompletedAt: completedAt && Number.isFinite(completedAt.getTime()) ? completedAt : null,
  };
}

function hasLifecycleData(state: AgentForecastLifecycleState): boolean {
  return (
    state.totalCycles > 0 ||
    state.totalResolved > 0 ||
    state.lastCycleAt !== null ||
    state.lastProcessedForecastId !== null ||
    state.lastError !== null ||
    state.lastResult !== null
  );
}

function compareLifecycleFreshness(a: AgentForecastLifecycleState, b: AgentForecastLifecycleState): number {
  if (a.totalCycles !== b.totalCycles) return a.totalCycles - b.totalCycles;
  if (a.totalResolved !== b.totalResolved) return a.totalResolved - b.totalResolved;
  const tsA = Date.parse(a.lastCycleAt ?? '') || 0;
  const tsB = Date.parse(b.lastCycleAt ?? '') || 0;
  return tsA - tsB;
}

export function createAgentForecastLifecycleWorker(
  deps: AgentForecastLifecycleWorkerDependencies = {},
) {
  const ledger = deps.ledger ?? agentForecastLedger;
  const priceSource = deps.priceSource ?? nsePipeline;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const sqlStore = resolveDefaultWorkerCheckpointSqlPort<AgentForecastLifecycleState>(
    WORKER_NAME,
    statePath,
    DEFAULT_STATE_PATH,
    deps.sqlStore,
  );
  const maxPerCycle = deps.maxPerCycle ?? DEFAULT_MAX_PER_CYCLE;
  const now = deps.now ?? (() => new Date());
  if (!Number.isInteger(maxPerCycle) || maxPerCycle < 1 || maxPerCycle > 1000) {
    throw new Error('Forecast lifecycle batch must be between 1 and 1000');
  }

  let inFlight: Promise<AgentForecastLifecycleCycleResult> | null = null;
  let sqlHydrated = false;
  let hydratePromise: Promise<WorkerHydrationResult> | null = null;

  function readState(): AgentForecastLifecycleState {
    return readJsonSafe(statePath, emptyState(), {
      validate: isLifecycleState,
      throwOnCorruptWithoutBackup: true,
      onBackupRecovered: (primaryPath) => {
        console.warn(`[agentForecastLifecycleWorker] Recovered ${path.basename(primaryPath)} from backup`);
      },
    });
  }

  async function writeStateSqlFirst(state: AgentForecastLifecycleState): Promise<void> {
    await writeWorkerStateSqlFirst({
      workerLabel: 'agentForecastLifecycleWorker',
      statePath,
      state,
      meta: extractLifecycleMeta(state),
      validate: isLifecycleState,
      sqlStore,
    });
  }

  async function hydrateFromSql(): Promise<WorkerHydrationResult> {
    if (hydratePromise) return hydratePromise;
    hydratePromise = reconcileWorkerCheckpointSqlFirst<AgentForecastLifecycleState>({
      workerLabel: 'agentForecastLifecycleWorker',
      statePath,
      emptyState,
      validate: isLifecycleState,
      sqlStore,
      extractMeta: extractLifecycleMeta,
      compareFreshness: compareLifecycleFreshness,
      hasData: hasLifecycleData,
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

  async function runCycle(): Promise<AgentForecastLifecycleCycleResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      if (sqlStore && !sqlHydrated) {
        await hydrateFromSql();
      }
      const startedAtUtc = now().toISOString();
      const initialState = await withFileLock(statePath, async () => {
        const current = readState();
        await writeStateSqlFirst({
          ...current,
          lastCycleAt: current.lastCycleAt ?? startedAtUtc,
        });
        return current;
      });

      try {
        const asOfSessionDate = priceSource.getLatestSessionRefIso();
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

        const allIssued = Array.from(issued.entries());
        const previousIssuedIndex = initialState.lastProcessedForecastId
          ? allIssued.findIndex(([forecastId]) => forecastId === initialState.lastProcessedForecastId)
          : -1;
        const rotateStart = previousIssuedIndex >= 0 && allIssued.length > 0
          ? (previousIssuedIndex + 1) % allIssued.length
          : 0;
        const rotatedIssued = allIssued.length === 0
          ? []
          : [...allIssued.slice(rotateStart), ...allIssued.slice(0, rotateStart)];
        const allPending = rotatedIssued.filter(([forecastId]) => !terminal.has(forecastId));
        const pending = allPending.slice(0, maxPerCycle);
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

        const nextProcessedId = pending.length > 0
          ? pending[pending.length - 1]![0]
          : initialState.lastProcessedForecastId;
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
        const cycleError = errors.length ? errors.join('; ').slice(0, 2000) : null;

        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            schemaVersion: 1,
            lastProcessedForecastId: nextProcessedId,
            totalCycles: current.totalCycles + 1,
            totalResolved: current.totalResolved + resolved,
            lastCycleAt: completedAtUtc,
            lastError: cycleError,
            lastResult: result,
          });
        });
        return result;
      } catch (err) {
        const failedAtUtc = now().toISOString();
        const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
        await withFileLock(statePath, async () => {
          const current = readState();
          await writeStateSqlFirst({
            ...current,
            totalCycles: current.totalCycles + 1,
            lastCycleAt: failedAtUtc,
            lastError: errMsg,
          });
        }).catch(() => undefined);
        throw err;
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function getStatus() {
    const state = readState();
    return {
      running: inFlight !== null,
      totalCycles: state.totalCycles,
      totalResolved: state.totalResolved,
      lastCycleAt: state.lastCycleAt,
      lastError: state.lastError,
      lastResult: state.lastResult,
      lastProcessedForecastId: state.lastProcessedForecastId,
      maxPerCycle,
      persistedState: state,
      limitations: [
        'This worker resolves already-issued forecasts only; it does not generate new forecasts.',
        'It runs inside the Node server process and stops when that process stops or sleeps (not 24/7 across Cloud Run scale-to-zero or restarts).',
        'State and ledger persistence are instance-local on disk using a process-local lock; cross-instance durability across Cloud Run containers is not guaranteed.',
        'Only validated NSE EQ Bhavcopy bars can resolve a forecast; incomplete horizons remain pending.',
      ],
    };
  }

  async function getHydratedStatus() {
    if (sqlStore && !sqlHydrated) {
      await hydrateFromSql();
    }
    return getStatus();
  }

  return { runCycle, getStatus, getHydratedStatus, hydrateFromSql };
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

export async function hydrateDefaultAgentForecastLifecycleFromSql() {
  return defaultWorker.hydrateFromSql();
}

export function getDefaultAgentForecastLifecycleStatus() {
  return {
    ...defaultWorker.getStatus(),
    scheduler: { ...defaultSchedulerState },
  };
}

export async function getDefaultAgentForecastLifecycleHydratedStatus() {
  return {
    ...(await defaultWorker.getHydratedStatus()),
    scheduler: { ...defaultSchedulerState },
  };
}
