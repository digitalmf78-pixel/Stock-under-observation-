import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import {
  agentEventCasebook,
  type AgentEventCaseRecord,
} from './agentEventCasebook.ts';
import {
  agentPriceContextProvider,
  type AgentEventPriceContext,
} from './agentPriceContext.ts';
import { aimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';

const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_price_context_refresh_state.json');
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_EVALUATIONS = 20;

interface RefreshState {
  schemaVersion: 1;
  nextCaseOffset: number;
  nextEvidenceIndex: number;
  lastProcessedCaseId?: string | null;
  lastProcessedEventId?: string | null;
  totalCycles: number;
  totalEvaluated: number;
  totalAttached: number;
  lastCycleStartedAtUtc: string | null;
  lastCycleCompletedAtUtc: string | null;
  lastCycleStatus: 'NEVER_RUN' | 'RUNNING' | 'SUCCESS' | 'PARTIAL';
}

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
  attachPriceContext(
    caseId: string,
    eventId: string,
    context: AgentEventPriceContext,
    correction?: { validatedEodDate: string; reason: 'FUTURE_AS_OF_DATE_CORRECTION' }
  ): Promise<boolean>;
  getStats(): ReturnType<typeof agentEventCasebook.getStats>;
};

type PriceProviderPort = {
  isReady?(): boolean;
  getLatestValidatedSessionDate?(): string | null;
  evaluateEventSymbol(
    event: { eventId: string; eventTimeUtc: string },
    symbol: string
  ): AgentEventPriceContext;
};

export interface AgentPriceContextRefresherDependencies {
  casebook?: CasebookPort;
  provider?: PriceProviderPort;
  statePath?: string;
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
    lastProcessedCaseId: null,
    lastProcessedEventId: null,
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
    (v.lastProcessedCaseId === undefined || v.lastProcessedCaseId === null || (typeof v.lastProcessedCaseId === 'string' && /^[a-f0-9]{64}$/.test(v.lastProcessedCaseId))) &&
    (v.lastProcessedEventId === undefined || v.lastProcessedEventId === null || (typeof v.lastProcessedEventId === 'string' && /^[a-f0-9]{64}$/.test(v.lastProcessedEventId))) &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0 &&
    Number.isInteger(v.totalEvaluated) && Number(v.totalEvaluated) >= 0 &&
    Number.isInteger(v.totalAttached) && Number(v.totalAttached) >= 0 &&
    (v.lastCycleStartedAtUtc === null || isIsoUtc(v.lastCycleStartedAtUtc)) &&
    (v.lastCycleCompletedAtUtc === null || isIsoUtc(v.lastCycleCompletedAtUtc)) &&
    ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL'].includes(String(v.lastCycleStatus));
}

export function createAgentPriceContextRefresher(deps: AgentPriceContextRefresherDependencies = {}) {
  const casebook = deps.casebook ?? agentEventCasebook;
  const provider = deps.provider ?? agentPriceContextProvider;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const pageSize = deps.pageSize ?? DEFAULT_PAGE_SIZE;
  const maxEvaluations = deps.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
  const now = deps.now ?? (() => new Date());

  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('Price-context page size must be between 1 and 1000');
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 1 || maxEvaluations > 100) throw new Error('Price-context evaluation batch must be between 1 and 100');

  function readState(): RefreshState {
    return readJsonSafe(statePath, emptyState(), {
      validate: isRefreshState,
      throwOnCorruptWithoutBackup: true,
    });
  }

  async function saveState(state: RefreshState): Promise<void> {
    await withFileLock(statePath, () => {
      atomicWriteJsonSync(statePath, state, { pretty: true, preserveBackup: true, validate: isRefreshState });
    });
  }

  let inFlight: Promise<AgentPriceContextRefreshResult> | null = null;

  async function runCycle(): Promise<AgentPriceContextRefreshResult> {
    if (inFlight) return inFlight;
    if (provider.isReady && !provider.isReady()) {
      return {
        status: 'PARTIAL', casesScanned: 0, evaluated: 0, attached: 0, skippedNonSymbolCases: 0,
        errors: ['Validated NSE EOD history is not ready; price-context refresh deferred.'],
        completedAtUtc: now().toISOString(),
      };
    }
    // Serialize separate refresher instances in this Node process. This is not a distributed lease.
    inFlight = withFileLock(statePath + '.cycle', async () => {
      const startedAtUtc = now().toISOString();
      const state = await withFileLock(statePath, () => {
        const current = readState();
        const next = { ...current, lastCycleStartedAtUtc: startedAtUtc, lastCycleStatus: 'RUNNING' as const };
        atomicWriteJsonSync(statePath, next, { pretty: true, preserveBackup: true, validate: isRefreshState });
        return next;
      });
      const errors: string[] = [];
      let evaluated = 0;
      let attached = 0;
      let skippedNonSymbolCases = 0;
      let casesScanned = 0;
      let offset = state.nextCaseOffset;
      let evidenceIndex = state.nextEvidenceIndex;
      let lastProcessedCaseId = state.lastProcessedCaseId ?? null;
      let lastProcessedEventId = state.lastProcessedEventId ?? null;

      try {
        const cases = await casebook.listCases(pageSize, offset, 'oldest');
        casesScanned = cases.length;
        if (cases.length === 0) {
          offset = 0;
          evidenceIndex = 0;
          lastProcessedCaseId = null;
          lastProcessedEventId = null;
        } else {
          const work: Array<{ item: AgentEventCaseRecord; evidence: AgentEventCaseRecord['evidence'][number] }> = [];
          for (const item of cases) {
            if (item.scopeType !== 'SYMBOL') {
              skippedNonSymbolCases += 1;
              continue;
            }
            for (const evidence of item.evidence) work.push({ item, evidence });
          }

          const hasStableCursor = Boolean(lastProcessedCaseId && lastProcessedEventId);
          const stableCursorIndex = hasStableCursor
            ? work.findIndex((item) => item.item.caseId === lastProcessedCaseId && item.evidence.eventId === lastProcessedEventId)
            : -1;
          // Legacy numeric cursor is used only until the first stable pair is persisted.
          const startIndex = hasStableCursor
            ? (stableCursorIndex >= 0 ? stableCursorIndex + 1 : 0)
            : Math.min(evidenceIndex, work.length);
          let index = startIndex;
          for (; index < work.length && evaluated < maxEvaluations; index += 1) {
            const current = work[index];
            if (!current) continue;
            try {
              const context = provider.evaluateEventSymbol({
                eventId: current.evidence.eventId,
                eventTimeUtc: current.evidence.eventTimeUtc,
              }, current.item.scopeKey);
              const validatedEodDate = provider.getLatestValidatedSessionDate?.() ?? null;
              const correction = context.asOfSessionDate && validatedEodDate === context.asOfSessionDate
                ? { validatedEodDate, reason: 'FUTURE_AS_OF_DATE_CORRECTION' as const }
                : undefined;
              if (await casebook.attachPriceContext(current.item.caseId, current.evidence.eventId, context, correction)) attached += 1;
            } catch (error) {
              if (errors.length < 20) errors.push(
                current.evidence.eventId + ': ' + (error instanceof Error ? error.message : String(error)).slice(0, 250)
              );
            }
            evaluated += 1;
            evidenceIndex = index + 1;
            lastProcessedCaseId = current.item.caseId;
            lastProcessedEventId = current.evidence.eventId;
            const checkpoint = {
              ...state,
              nextCaseOffset: offset,
              nextEvidenceIndex: evidenceIndex,
              lastProcessedCaseId,
              lastProcessedEventId,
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
            lastProcessedCaseId = null;
            lastProcessedEventId = null;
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
        lastProcessedCaseId,
        lastProcessedEventId,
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
    }).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function getStatus() {
    const [state, cases] = await Promise.all([
      withFileLock(statePath, () => readState()),
      casebook.getStats(),
    ]);
    return { ...state, cases };
  }

  return { runCycle, getStatus };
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
  checkpointMirror?: Pick<typeof aimiWorkerCheckpointMirror, 'record'>;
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
      // Optional SQL diagnostics only; JSON cursor state remains authoritative.
      // The mirror is disabled by default and never blocks the refresh cycle.
      void (options.checkpointMirror ?? aimiWorkerCheckpointMirror).record({
        workerName: 'aimi-price-context-refresh',
        resultStatus: result.status,
        completedAtUtc: result.completedAtUtc,
        metadata: {
          casesScanned: result.casesScanned,
          evaluated: result.evaluated,
          attached: result.attached,
          skippedNonSymbolCases: result.skippedNonSymbolCases,
          errors: result.errors,
        },
        errors: result.errors,
      });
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
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (tickInFlight) await tickInFlight.then(() => undefined, () => undefined);
    },
    runNow: tick,
  };
}

const defaultRefresher = createAgentPriceContextRefresher();

export async function getDefaultAgentPriceContextRefreshStatus() {
  return defaultRefresher.getStatus();
}
