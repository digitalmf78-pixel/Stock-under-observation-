import path from 'node:path';
import { readJsonSafe, withFileLock } from './filePersistence.ts';
import { agentOpsAlert, sanitizeOpsAlertText } from './agentOpsAlert.ts';
import { runSilentBrainCoordinator } from './brainCoordinator.ts';
import {
  reconcileWorkerCheckpointSqlFirst,
  resolveDefaultWorkerCheckpointSqlPort,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlMeta,
  type WorkerCheckpointSqlPort,
  type WorkerHydrationResult,
} from './workerCheckpointSql.ts';

export type ScheduleWindowName = 'MORNING' | 'EOD';
export type ScheduleCatchupTrigger = 'STARTUP' | 'WAKE' | 'ADMIN' | 'AUTO';

export interface AgentScheduleCatchupRunRecord {
  window: ScheduleWindowName;
  sessionDateIst: string;
  trigger: ScheduleCatchupTrigger;
  status: 'SUCCESS' | 'ERROR';
  startedAtUtc: string;
  completedAtUtc: string;
  error: string | null;
}

export interface AgentScheduleCatchupState {
  schemaVersion: 1;
  lastMorningSessionDate: string | null;
  lastEodSessionDate: string | null;
  lastRunAtUtc: string | null;
  lastStatus: 'NEVER_RUN' | 'SUCCESS' | 'PARTIAL' | 'ERROR';
  lastError: string | null;
  runs: AgentScheduleCatchupRunRecord[];
}

export interface IstDateParts {
  dateIso: string;
  dayOfWeek: number;
  hour: number;
  minute: number;
  minutesSinceMidnight: number;
  isWeekday: boolean;
}

export interface ScheduleWindowOutcome {
  window: ScheduleWindowName;
  sessionDateIst: string;
  status: 'RAN' | 'ALREADY_RAN' | 'NOT_DUE' | 'ERROR';
  error?: string;
}

export interface ScheduleCatchupResult {
  sessionDateIst: string;
  isWeekday: boolean;
  trigger: ScheduleCatchupTrigger;
  force: boolean;
  outcomes: ScheduleWindowOutcome[];
  state: AgentScheduleCatchupState;
}

export interface AgentScheduleCatchupDeps {
  statePath?: string;
  sqlStore?: WorkerCheckpointSqlPort<AgentScheduleCatchupState> | null;
  now?: () => Date;
  runWindow?: (params: {
    window: ScheduleWindowName;
    sessionDateIst: string;
    force: boolean;
    trigger: ScheduleCatchupTrigger;
  }) => Promise<unknown>;
  alertEmitter?: Pick<typeof agentOpsAlert, 'emitAlert'>;
  runCoordinator?: typeof runSilentBrainCoordinator;
}

export const AGENT_SCHEDULE_CATCHUP_WORKER_NAME = 'agent_schedule_catchup';
export const DEFAULT_AGENT_SCHEDULE_CATCHUP_STATE_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'agent_schedule_catchup_state.json',
);

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const MORNING_WINDOW_MINUTES_IST = 8 * 60; // 08:00 IST
const EOD_WINDOW_MINUTES_IST = 16 * 60; // 16:00 IST
const MAX_RUN_HISTORY = 24;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_STATUSES = new Set(['NEVER_RUN', 'SUCCESS', 'PARTIAL', 'ERROR']);

export function getIstDateParts(now: Date): IstDateParts {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const dayOfWeek = ist.getUTCDay();
  const hour = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  return {
    dateIso: `${year}-${month}-${day}`,
    dayOfWeek,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
    isWeekday: dayOfWeek >= 1 && dayOfWeek <= 5,
  };
}

function isIsoDateOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && ISO_DATE_RE.test(value));
}

function isIsoUtcOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

function isValidRunRecord(value: unknown): value is AgentScheduleCatchupRunRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    (r.window === 'MORNING' || r.window === 'EOD') &&
    typeof r.sessionDateIst === 'string' &&
    ISO_DATE_RE.test(r.sessionDateIst) &&
    (r.trigger === 'STARTUP' || r.trigger === 'WAKE' || r.trigger === 'ADMIN' || r.trigger === 'AUTO') &&
    (r.status === 'SUCCESS' || r.status === 'ERROR') &&
    typeof r.startedAtUtc === 'string' &&
    Number.isFinite(Date.parse(r.startedAtUtc)) &&
    typeof r.completedAtUtc === 'string' &&
    Number.isFinite(Date.parse(r.completedAtUtc)) &&
    (r.error === null || typeof r.error === 'string')
  );
}

export function isValidAgentScheduleCatchupState(value: unknown): value is AgentScheduleCatchupState {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1 &&
    isIsoDateOrNull(v.lastMorningSessionDate) &&
    isIsoDateOrNull(v.lastEodSessionDate) &&
    isIsoUtcOrNull(v.lastRunAtUtc) &&
    VALID_STATUSES.has(String(v.lastStatus)) &&
    (v.lastError === null || typeof v.lastError === 'string') &&
    Array.isArray(v.runs) &&
    v.runs.every(isValidRunRecord)
  );
}

export function emptyAgentScheduleCatchupState(): AgentScheduleCatchupState {
  return {
    schemaVersion: 1,
    lastMorningSessionDate: null,
    lastEodSessionDate: null,
    lastRunAtUtc: null,
    lastStatus: 'NEVER_RUN',
    lastError: null,
    runs: [],
  };
}

function parseOptionalDate(value: string | null): Date | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function latestIsoDate(a: string | null, b: string | null): string | null {
  if (a && b) return a >= b ? a : b;
  return a ?? b ?? null;
}

function extractMeta(state: AgentScheduleCatchupState): WorkerCheckpointSqlMeta {
  const completedAt = parseOptionalDate(state.lastRunAtUtc);
  return {
    lastSessionDate: latestIsoDate(state.lastMorningSessionDate, state.lastEodSessionDate),
    lastStatus: state.lastStatus,
    lastError: state.lastError,
    lastStartedAt: completedAt,
    lastCompletedAt: completedAt,
  };
}

function hasCatchupData(state: AgentScheduleCatchupState): boolean {
  return (
    state.lastMorningSessionDate !== null ||
    state.lastEodSessionDate !== null ||
    state.lastRunAtUtc !== null ||
    state.runs.length > 0
  );
}

function compareCatchupFreshness(a: AgentScheduleCatchupState, b: AgentScheduleCatchupState): number {
  const aTime = Date.parse(a.lastRunAtUtc ?? '') || 0;
  const bTime = Date.parse(b.lastRunAtUtc ?? '') || 0;
  if (aTime !== bTime) return aTime - bTime;
  const aMorning = a.lastMorningSessionDate ?? '';
  const bMorning = b.lastMorningSessionDate ?? '';
  if (aMorning !== bMorning) return aMorning.localeCompare(bMorning);
  const aEod = a.lastEodSessionDate ?? '';
  const bEod = b.lastEodSessionDate ?? '';
  return aEod.localeCompare(bEod);
}

function isWindowDue(window: ScheduleWindowName, parts: IstDateParts): boolean {
  if (!parts.isWeekday) return false;
  if (window === 'MORNING') return parts.minutesSinceMidnight >= MORNING_WINDOW_MINUTES_IST;
  return parts.minutesSinceMidnight >= EOD_WINDOW_MINUTES_IST;
}

function hasWindowRunForDate(
  state: AgentScheduleCatchupState,
  window: ScheduleWindowName,
  sessionDateIst: string,
): boolean {
  return window === 'MORNING'
    ? state.lastMorningSessionDate === sessionDateIst
    : state.lastEodSessionDate === sessionDateIst;
}

export function createAgentScheduleCatchup(deps: AgentScheduleCatchupDeps = {}) {
  const statePath = deps.statePath ?? DEFAULT_AGENT_SCHEDULE_CATCHUP_STATE_PATH;
  const now = deps.now ?? (() => new Date());
  const alertEmitter = deps.alertEmitter ?? agentOpsAlert;
  const runCoordinator = deps.runCoordinator ?? runSilentBrainCoordinator;
  const runWindow =
    deps.runWindow ??
    (({ window, force }) =>
      runCoordinator({
        force: Boolean(force),
        cycleType: window,
        sendTelegram: window === 'EOD' || Boolean(force),
        refreshRiskWatch: false,
      }));

  const getSqlStore = (): WorkerCheckpointSqlPort<AgentScheduleCatchupState> | null =>
    resolveDefaultWorkerCheckpointSqlPort(
      AGENT_SCHEDULE_CATCHUP_WORKER_NAME,
      statePath,
      DEFAULT_AGENT_SCHEDULE_CATCHUP_STATE_PATH,
      deps.sqlStore,
    );

  // Serialize, rather than coalesce, requests so another window cannot inherit this result.
  let requestQueue: Promise<void> = Promise.resolve();
  // Protect this process after execution succeeds but both checkpoint stores fail.
  // This guard cannot survive restart; that residual risk is reported to operations.
  const checkpointUncertainKeys = new Set<string>();

  function readLocalState(): AgentScheduleCatchupState {
    return readJsonSafe(statePath, emptyAgentScheduleCatchupState(), {
      validate: isValidAgentScheduleCatchupState,
      throwOnCorruptWithoutBackup: true,
    });
  }

  async function hydrateFromSql(): Promise<WorkerHydrationResult> {
    const result = await reconcileWorkerCheckpointSqlFirst({
      workerLabel: AGENT_SCHEDULE_CATCHUP_WORKER_NAME,
      statePath,
      emptyState: emptyAgentScheduleCatchupState,
      validate: isValidAgentScheduleCatchupState,
      sqlStore: getSqlStore(),
      extractMeta,
      compareFreshness: compareCatchupFreshness,
      hasData: hasCatchupData,
    });
    return result.hydration;
  }

  async function runCatchupInternal(options: {
    window?: 'MORNING' | 'EOD' | 'AUTO';
    force?: boolean;
    trigger?: ScheduleCatchupTrigger;
  }): Promise<ScheduleCatchupResult> {
    const requestedWindow = options.window ?? 'AUTO';
    const force = Boolean(options.force);
    const trigger: ScheduleCatchupTrigger = options.trigger ?? 'AUTO';
    const parts = getIstDateParts(now());
    const targetWindows: ScheduleWindowName[] =
      requestedWindow === 'AUTO' ? ['MORNING', 'EOD'] : [requestedWindow];

    const sqlStore = getSqlStore();
    if (sqlStore) {
      await hydrateFromSql();
    }

    return withFileLock(statePath, async () => {
      let currentState = readLocalState();
      const outcomes: ScheduleWindowOutcome[] = [];
      let ranCount = 0;
      let errCount = 0;
      let dirty = false;

      for (const win of targetWindows) {
        if (requestedWindow === 'AUTO' && !force && !isWindowDue(win, parts)) {
          outcomes.push({
            window: win,
            sessionDateIst: parts.dateIso,
            status: 'NOT_DUE',
          });
          continue;
        }

        if (!force && hasWindowRunForDate(currentState, win, parts.dateIso)) {
          outcomes.push({
            window: win,
            sessionDateIst: parts.dateIso,
            status: 'ALREADY_RAN',
          });
          continue;
        }

        const executionKey = `${parts.dateIso}|${win}`;
        if (checkpointUncertainKeys.has(executionKey)) {
          const safeErr = 'Prior execution completed but checkpoint persistence failed; automatic replay is blocked in this process.';
          errCount += 1;
          outcomes.push({ window: win, sessionDateIst: parts.dateIso, status: 'ERROR', error: safeErr });
          continue;
        }

        const startedAtUtc = now().toISOString();
        try {
          await runWindow({
            window: win,
            sessionDateIst: parts.dateIso,
            force,
            trigger,
          });
          const completedAtUtc = now().toISOString();
          ranCount += 1;
          dirty = true;
          const runRecord: AgentScheduleCatchupRunRecord = {
            window: win,
            sessionDateIst: parts.dateIso,
            trigger,
            status: 'SUCCESS',
            startedAtUtc,
            completedAtUtc,
            error: null,
          };
          currentState = {
            ...currentState,
            lastMorningSessionDate:
              win === 'MORNING' ? parts.dateIso : currentState.lastMorningSessionDate,
            lastEodSessionDate:
              win === 'EOD' ? parts.dateIso : currentState.lastEodSessionDate,
            lastRunAtUtc: completedAtUtc,
            lastStatus: errCount > 0 ? 'PARTIAL' : 'SUCCESS',
            lastError: errCount > 0 ? currentState.lastError : null,
            runs: [...currentState.runs, runRecord].slice(-MAX_RUN_HISTORY),
          };
          outcomes.push({
            window: win,
            sessionDateIst: parts.dateIso,
            status: 'RAN',
          });
        } catch (error) {
          const completedAtUtc = now().toISOString();
          const safeErr = sanitizeOpsAlertText(
            error instanceof Error ? error.message : String(error),
            200,
          );
          errCount += 1;
          dirty = true;
          const runRecord: AgentScheduleCatchupRunRecord = {
            window: win,
            sessionDateIst: parts.dateIso,
            trigger,
            status: 'ERROR',
            startedAtUtc,
            completedAtUtc,
            error: safeErr,
          };
          currentState = {
            ...currentState,
            lastRunAtUtc: completedAtUtc,
            lastStatus: ranCount > 0 ? 'PARTIAL' : 'ERROR',
            lastError: safeErr,
            runs: [...currentState.runs, runRecord].slice(-MAX_RUN_HISTORY),
          };
          outcomes.push({
            window: win,
            sessionDateIst: parts.dateIso,
            status: 'ERROR',
            error: safeErr,
          });
          await alertEmitter.emitAlert({
            worker: AGENT_SCHEDULE_CATCHUP_WORKER_NAME,
            kind: 'CATCHUP_FAILURE',
            reasonCode: `${win}_FAILED`,
            summary: `${win} window (${parts.dateIso}) failed: ${safeErr}`,
          });
        }

        try {
          await writeWorkerStateSqlFirst({
            workerLabel: AGENT_SCHEDULE_CATCHUP_WORKER_NAME,
            statePath,
            state: currentState,
            meta: extractMeta(currentState),
            validate: isValidAgentScheduleCatchupState,
            sqlStore,
          });
        } catch (error) {
          const latestOutcome = outcomes[outcomes.length - 1];
          const safeErr = sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 160);
          if (latestOutcome?.window === win && latestOutcome.status === 'RAN') {
            checkpointUncertainKeys.add(`${parts.dateIso}|${win}`);
          }
          await alertEmitter.emitAlert({
            worker: AGENT_SCHEDULE_CATCHUP_WORKER_NAME,
            kind: 'CHECKPOINT_WRITE_FAILURE',
            reasonCode: `${win}_CHECKPOINT_FAILED`,
            summary: `${win} execution/checkpoint state is uncertain after persistence failure (${safeErr}).`,
          });
          throw new Error(`${win} checkpoint persistence failed after execution: ${safeErr}`);
        }
      }

      if (!dirty) {
        return {
          sessionDateIst: parts.dateIso,
          isWeekday: parts.isWeekday,
          trigger,
          force,
          outcomes,
          state: currentState,
        };
      }

      return {
        sessionDateIst: parts.dateIso,
        isWeekday: parts.isWeekday,
        trigger,
        force,
        outcomes,
        state: currentState,
      };
    });
  }

  async function runCatchup(
    options: {
      window?: 'MORNING' | 'EOD' | 'AUTO';
      force?: boolean;
      trigger?: ScheduleCatchupTrigger;
    } = {},
  ): Promise<ScheduleCatchupResult> {
    const scheduled = requestQueue.then(() => runCatchupInternal(options));
    requestQueue = scheduled.then(() => undefined, () => undefined);
    return scheduled;
  }

  function getStatus(): AgentScheduleCatchupState {
    return readLocalState();
  }

  return {
    runCatchup,
    getStatus,
    hydrateFromSql,
  };
}

const defaultScheduleCatchup = createAgentScheduleCatchup();

export const runMissedScheduleCatchup = (options?: {
  window?: 'MORNING' | 'EOD' | 'AUTO';
  force?: boolean;
  trigger?: ScheduleCatchupTrigger;
}) => defaultScheduleCatchup.runCatchup(options);

export const getScheduleCatchupStatus = () => defaultScheduleCatchup.getStatus();
export const hydrateScheduleCatchupFromSql = () => defaultScheduleCatchup.hydrateFromSql();
