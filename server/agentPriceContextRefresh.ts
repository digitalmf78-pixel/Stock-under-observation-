import path from 'node:path';
import { readJsonSafe, withFileLock } from './filePersistence.ts';
import {
  agentEventCasebook,
  type AgentEventCaseRecord,
} from './agentEventCasebook.ts';
import {
  agentPriceContextProvider,
  type AgentEventPriceContext,
} from './agentPriceContext.ts';
import {
  reconcileWorkerCheckpointSqlFirst,
  resolveDefaultWorkerCheckpointSqlPort,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlMeta,
  type WorkerCheckpointSqlPort,
  type WorkerHydrationResult,
} from './workerCheckpointSql.ts';

const WORKER_NAME = 'agent_price_context_refresh';
const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_price_context_refresh_state.json');
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_EVALUATIONS = 20;

export interface AgentPriceContextRefreshState {
  schemaVersion: 1;
  nextCaseOffset: number;
  nextEvidenceIndex: number;
  totalCycles: number;
  totalEvaluated: number;
  totalAttached: number;
  lastCycleStartedAtUtc: string | null;
  lastCycleCompletedAtUtc: string | null;
  lastCycleStatus: 'NEVER_RUN' | 'RUNNING' | 'SUCCESS' | 'PARTIAL';
}
type RefreshState = AgentPriceContextRefreshState;

export interface AgentPriceContextRefreshResult {
  status: 'SUCCESS' | 'PARTIAL';
  casesScanned: number;
  evaluated: number;
  attached: number;
  skippedNonSymbolCases: number;
  errors: string[];
  completedAtUtc: string;
}

type CasebookPort = {
  listCases(limit?: number, offset?: number, order?: 'newest' | 'oldest'): Promise<AgentEventCaseRecord[]>;
  attachPriceContext(caseId: string, eventId: string, context: AgentEventPriceContext): Promise<boolean>;
  getStats(): ReturnType<typeof agentEventCasebook.getStats>;
};

type PriceProviderPort = {
  evaluateEventSymbol(
    event: { eventId: string; eventTimeUtc: string },
    symbol: string
  ): AgentEventPriceContext;
};

export interface AgentPriceContextRefresherDependencies {
  casebook?: CasebookPort;
  provider?: PriceProviderPort;
  statePath?: string;
  sqlStore?: WorkerCheckpointSqlPort<AgentPriceContextRefreshState> | null;
  pageSize?: number;
  maxEvaluations?: number;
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

function emptyState(): RefreshState {
  return {
    schemaVersion: 1,
    nextCaseOffset: 0,
    nextEvidenceIndex: 0,
    totalCycles: 0,
    totalEvaluated: 0,
    totalAttached: 0,
    lastCycleStartedAtUtc: null,
    lastCycleCompletedAtUtc: null,
    lastCycleStatus: 'NEVER_RUN',
  };
}

function isRefreshState(value: unknown): value is RefreshState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    Number.isInteger(v.nextCaseOffset) && Number(v.nextCaseOffset) >= 0 &&
    Number.isInteger(v.nextEvidenceIndex) && Number(v.nextEvidenceIndex) >= 0 &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0 &&
    Number.isInteger(v.totalEvaluated) && Number(v.totalEvaluated) >= 0 &&
    Number.isInteger(v.totalAttached) && Number(v.totalAttached) >= 0 &&
    (v.lastCycleStartedAtUtc === null || isIsoUtc(v.lastCycleStartedAtUtc)) &&
    (v.lastCycleCompletedAtUtc === null || isIsoUtc(v.lastCycleCompletedAtUtc)) &&
    ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL'].includes(String(v.lastCycleStatus));
}

function parseOptionalDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function extractRefreshMeta(state: RefreshState): WorkerCheckpointSqlMeta {
  return {
    lastSessionDate: null,
    lastStatus: state.lastCycleStatus,
    lastError: null,
    lastStartedAt: parseOptionalDate(state.lastCycleStartedAtUtc),
    lastCompletedAt: parseOptionalDate(state.lastCycleCompletedAtUtc),
  };
}

function hasRefreshData(state: RefreshState): boolean {
  return (
    state.totalCycles > 0 ||
    state.totalEvaluated > 0 ||
    state.totalAttached > 0 ||
    state.nextCaseOffset > 0 ||
    state.nextEvidenceIndex > 0 ||
    state.lastCycleStatus !== 'NEVER_RUN' ||
    state.lastCycleStartedAtUtc !== null ||
    state.lastCycleCompletedAtUtc !== null
  );
}

function compareRefreshFreshness(a: RefreshState, b: RefreshState): number {
  if (a.totalCycles !== b.totalCycles) return a.totalCycles - b.totalCycles;
  if (a.totalEvaluated !== b.totalEvaluated) return a.totalEvaluated - b.totalEvaluated;
  const tsA = Math.max(
    Date.parse(a.lastCycleCompletedAtUtc ?? '') || 0,
    Date.parse(a.lastCycleStartedAtUtc ?? '') || 0,
  );
  const tsB = Math.max(
    Date.parse(b.lastCycleCompletedAtUtc ?? '') || 0,
    Date.parse(b.lastCycleStartedAtUtc ?? '') || 0,
  );
  return tsA - tsB;
}

export function createAgentPriceContextRefresher(deps: AgentPriceContextRefresherDependencies = {}) {
  const casebook = deps.casebook ?? agentEventCasebook;
  const provider = deps.provider ?? agentPriceContextProvider;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const sqlStore = resolveDefaultWorkerCheckpointSqlPort<RefreshState>(
    WORKER_NAME,
    statePath,
    DEFAULT_STATE_PATH,
    deps.sqlStore,
  );
  const pageSize = deps.pageSize ?? DEFAULT_PAGE_SIZE;
  const maxEvaluations = deps.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
  const now = deps.now ?? (() => new Date());

  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('Price-context page size must be between 1 and 1000');
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 1 || maxEvaluations > 100) throw new Error('Price-context evaluation batch must be between 1 and 100');

  let sqlHydrated = false;
  let hydratePromise: Promise<WorkerHydrationResult> | null = null;

  function readState(): RefreshState {
    return readJsonSafe(statePath, emptyState(), {
      validate: isRefreshState,
      throwOnCorruptWithoutBackup: true,
    });
  }

  async function writeStateSqlFirst(state: RefreshState): Promise<void> {
    await writeWorkerStateSqlFirst({
      workerLabel: 'agentPriceContextRefresh',
      statePath,
      state,
      meta: extractRefreshMeta(state),
      validate: isRefreshState,
      sqlStore,
    });
  }

  async function saveState(state: RefreshState): Promise<void> {
    await withFileLock(statePath, () => writeStateSqlFirst(state));
  }

  async function hydrateFromSql(): Promise<WorkerHydrationResult> {
    if (hydratePromise) return hydratePromise;
    hydratePromise = reconcileWorkerCheckpointSqlFirst<RefreshState>({
      workerLabel: 'agentPriceContextRefresh',
      statePath,
      emptyState,
      validate: isRefreshState,
      sqlStore,
      extractMeta: extractRefreshMeta,
      compareFreshness: compareRefreshFreshness,
      hasData: hasRefreshData,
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

  let inFlight: Promise<AgentPriceContextRefreshResult> | null = null;

  async function runCycle(): Promise<AgentPriceContextRefreshResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      await ensureHydrated();
      const startedAtUtc = now().toISOString();
      const state = await withFileLock(statePath, async () => {
        const current = readState();
        const next = { ...current, lastCycleStartedAtUtc: startedAtUtc, lastCycleStatus: 'RUNNING' as const };
        await writeStateSqlFirst(next);
        return next;
      });
      const errors: string[] = [];
      let evaluated = 0;
      let attached = 0;
      let skippedNonSymbolCases = 0;
      let casesScanned = 0;
      let offset = state.nextCaseOffset;
      let evidenceIndex = state.nextEvidenceIndex;

      try {
        const cases = await casebook.listCases(pageSize, offset, 'oldest');
        casesScanned = cases.length;
        if (cases.length === 0) {
          offset = 0;
          evidenceIndex = 0;
        } else {
          const work: Array<{ item: AgentEventCaseRecord; evidence: AgentEventCaseRecord['evidence'][number] }> = [];
          for (const item of cases) {
            if (item.scopeType !== 'SYMBOL') {
              skippedNonSymbolCases += 1;
              continue;
            }
            for (const evidence of item.evidence) work.push({ item, evidence });
          }

          const startIndex = Math.min(evidenceIndex, work.length);
          const evaluatedCache = new Map<string, AgentEventPriceContext>();
          let index = startIndex;
          for (; index < work.length && evaluated < maxEvaluations; index += 1) {
            const current = work[index];
            if (!current) continue;
            try {
              const cacheKey = `${current.item.scopeType}:${current.item.scopeKey}:${current.evidence.eventId}`;
              let context = evaluatedCache.get(cacheKey);
              if (!context) {
                context = provider.evaluateEventSymbol({
                  eventId: current.evidence.eventId,
                  eventTimeUtc: current.evidence.eventTimeUtc,
                }, current.item.scopeKey);
                evaluatedCache.set(cacheKey, context);
              }
              if (await casebook.attachPriceContext(current.item.caseId, current.evidence.eventId, context)) attached += 1;
            } catch (error) {
              if (errors.length < 20) errors.push(
                current.evidence.eventId + ': ' + (error instanceof Error ? error.message : String(error)).slice(0, 250)
              );
            }
            evaluated += 1;
            evidenceIndex = index + 1;
            const checkpoint = {
              ...state,
              nextCaseOffset: offset,
              nextEvidenceIndex: evidenceIndex,
              totalEvaluated: state.totalEvaluated + evaluated,
              totalAttached: state.totalAttached + attached,
              lastCycleStartedAtUtc: startedAtUtc,
              lastCycleCompletedAtUtc: state.lastCycleCompletedAtUtc,
              lastCycleStatus: 'RUNNING' as const,
            };
            await saveState(checkpoint);
          }

          if (evidenceIndex >= work.length) {
            offset += cases.length;
            evidenceIndex = 0;
            if (cases.length < pageSize) offset = 0;
          }
        }
      } catch (error) {
        if (errors.length < 20) errors.push(error instanceof Error ? error.message : String(error));
      }

      const completedAtUtc = now().toISOString();
      const status = errors.length > 0 ? 'PARTIAL' as const : 'SUCCESS' as const;
      const finalState: RefreshState = {
        ...state,
        nextCaseOffset: offset,
        nextEvidenceIndex: evidenceIndex,
        totalCycles: state.totalCycles + 1,
        totalEvaluated: state.totalEvaluated + evaluated,
        totalAttached: state.totalAttached + attached,
        lastCycleStartedAtUtc: startedAtUtc,
        lastCycleCompletedAtUtc: completedAtUtc,
        lastCycleStatus: status,
      };
      await saveState(finalState);
      return {
        status,
        casesScanned,
        evaluated,
        attached,
        skippedNonSymbolCases,
        errors,
        completedAtUtc,
      };
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function getStatus() {
    await ensureHydrated();
    const [state, cases] = await Promise.all([
      withFileLock(statePath, () => readState()),
      casebook.getStats(),
    ]);
    return { ...state, cases };
  }

  return { runCycle, getStatus, hydrateFromSql };
}

export interface AgentPriceContextRefreshScheduler {
  stop(): Promise<void>;
  runNow(): Promise<AgentPriceContextRefreshResult | null>;
}

export function startAgentPriceContextRefreshScheduler(options: {
  refresher?: ReturnType<typeof createAgentPriceContextRefresher>;
  intervalMs?: number;
  onCycle?: (result: AgentPriceContextRefreshResult) => void;
  onError?: (error: unknown) => void;
} = {}): AgentPriceContextRefreshScheduler {
  const refresher = options.refresher ?? createAgentPriceContextRefresher();
  const intervalMs = options.intervalMs ?? 5 * 60_000;
  if (!Number.isInteger(intervalMs) || intervalMs < 10_000 || intervalMs > 60 * 60_000) {
    throw new Error('Price-context refresh interval must be between 10 seconds and 1 hour');
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<AgentPriceContextRefreshResult> | null = null;

  const tick = async (): Promise<AgentPriceContextRefreshResult | null> => {
    if (stopped || tickInFlight) return tickInFlight ?? null;
    tickInFlight = refresher.runCycle();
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
  return {
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      // Prevent new ticks, then drain the currently executing cycle before shutdown.
      await tickInFlight?.catch(() => undefined);
    },
    runNow: tick,
  };
}

const defaultRefresher = createAgentPriceContextRefresher();

export async function hydrateDefaultAgentPriceContextRefreshFromSql() {
  return defaultRefresher.hydrateFromSql();
}

export async function getDefaultAgentPriceContextRefreshStatus() {
  return defaultRefresher.getStatus();
}
