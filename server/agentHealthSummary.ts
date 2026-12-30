import { checkSqlHealth, type SqlHealthStatus } from '../src/db/index.ts';
import { agentOpsAlert } from './agentOpsAlert.ts';

export interface AimiWorkerHealthEntry {
  status: string;
  lastCycleAt: string | null;
  stale: boolean;
}

export interface AimiOperationalHealthSummary {
  sql: SqlHealthStatus;
  aimiWorkers: {
    feedPoller: AimiWorkerHealthEntry;
    priceContextRefresh: AimiWorkerHealthEntry;
    forecastLifecycle: AimiWorkerHealthEntry;
    forecastGeneration: AimiWorkerHealthEntry;
    brainBrief: AimiWorkerHealthEntry;
  };
}

export const AIMI_WORKER_STALE_THRESHOLDS_MS = {
  feedPoller: 45 * 60_000,
  priceContextRefresh: 30 * 60_000,
  forecastLifecycle: 30 * 60_000,
  forecastGeneration: 60 * 60_000,
  brainBrief: 36 * 60 * 60_000,
} as const;

export interface AimiHealthSummaryDeps {
  nowMs?: () => number;
  checkSql?: () => Promise<SqlHealthStatus>;
  getFeedPollerStatus?: () => Promise<{ lastCycleStatus?: string; lastCycleCompletedAtUtc?: string | null; lastCycleStartedAtUtc?: string | null }>;
  getPriceContextStatus?: () => Promise<{ lastCycleStatus?: string; lastCycleCompletedAtUtc?: string | null; lastCycleStartedAtUtc?: string | null }>;
  getForecastLifecycleStatus?: () => { lastCycleAt?: string | null; lastError?: string | null; lastResult?: { status?: string } | null; totalCycles?: number };
  getForecastGenerationStatus?: () => Promise<{ lastCycleStatus?: string; lastStatus?: string; lastCycleCompletedAtUtc?: string | null; lastAttemptAt?: string | null }>;
  getBrainBriefMeta?: () => { lastUpdatedUtc?: string | null; lastProcessedSessionDate?: string | null; synthesisMode?: string | null } | null;
  alertEmitter?: Pick<typeof agentOpsAlert, 'emitAlert'>;
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function isTimestampStale(lastCycleAt: string | null, thresholdMs: number, nowMs: number): boolean {
  if (!lastCycleAt) return true;
  const parsed = Date.parse(lastCycleAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed > thresholdMs;
}

function sanitizeStatusLabel(value: unknown, fallback = 'UNKNOWN'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
  return trimmed.length > 0 ? trimmed.slice(0, 32) : fallback;
}

async function resolveEntry(
  loader: () => Promise<{ status: string; lastCycleAt: string | null }> | { status: string; lastCycleAt: string | null },
  thresholdMs: number,
  nowMs: number,
): Promise<AimiWorkerHealthEntry> {
  try {
    const raw = await loader();
    const lastCycleAt = normalizeIsoTimestamp(raw.lastCycleAt);
    return {
      status: sanitizeStatusLabel(raw.status),
      lastCycleAt,
      stale: isTimestampStale(lastCycleAt, thresholdMs, nowMs),
    };
  } catch {
    return {
      status: 'UNAVAILABLE',
      lastCycleAt: null,
      stale: true,
    };
  }
}

export async function buildAimiOperationalHealthSummary(
  deps: AimiHealthSummaryDeps,
): Promise<AimiOperationalHealthSummary> {
  const nowMs = (deps.nowMs ?? (() => Date.now()))();

  const sql = await (deps.checkSql ?? (() => checkSqlHealth()))().catch((): SqlHealthStatus => ({
    configured: true,
    ok: false,
    status: 'UNAVAILABLE',
  }));

  const [feedPoller, priceContextRefresh, forecastLifecycle, forecastGeneration, brainBrief] =
    await Promise.all([
      resolveEntry(
        async () => {
          const s = await deps.getFeedPollerStatus!();
          return {
            status: s.lastCycleStatus ?? 'NEVER_RUN',
            lastCycleAt: s.lastCycleCompletedAtUtc ?? s.lastCycleStartedAtUtc ?? null,
          };
        },
        AIMI_WORKER_STALE_THRESHOLDS_MS.feedPoller,
        nowMs,
      ),
      resolveEntry(
        async () => {
          const s = await deps.getPriceContextStatus!();
          return {
            status: s.lastCycleStatus ?? 'NEVER_RUN',
            lastCycleAt: s.lastCycleCompletedAtUtc ?? s.lastCycleStartedAtUtc ?? null,
          };
        },
        AIMI_WORKER_STALE_THRESHOLDS_MS.priceContextRefresh,
        nowMs,
      ),
      resolveEntry(
        () => {
          const s = deps.getForecastLifecycleStatus!();
          const status = s.lastError
            ? 'UNAVAILABLE'
            : s.lastResult?.status
              ? s.lastResult.status
              : (s.totalCycles ?? 0) > 0
                ? 'SUCCESS'
                : 'NEVER_RUN';
          return {
            status,
            lastCycleAt: s.lastCycleAt ?? null,
          };
        },
        AIMI_WORKER_STALE_THRESHOLDS_MS.forecastLifecycle,
        nowMs,
      ),
      resolveEntry(
        async () => {
          const s = await deps.getForecastGenerationStatus!();
          return {
            status: s.lastCycleStatus ?? s.lastStatus ?? 'NEVER_RUN',
            lastCycleAt: s.lastCycleCompletedAtUtc ?? s.lastAttemptAt ?? null,
          };
        },
        AIMI_WORKER_STALE_THRESHOLDS_MS.forecastGeneration,
        nowMs,
      ),
      resolveEntry(
        () => {
          const brief = deps.getBrainBriefMeta!();
          if (!brief) return { status: 'NEVER_RUN', lastCycleAt: null };
          return {
            status: brief.synthesisMode ?? 'AVAILABLE',
            lastCycleAt: brief.lastUpdatedUtc ?? null,
          };
        },
        AIMI_WORKER_STALE_THRESHOLDS_MS.brainBrief,
        nowMs,
      ),
    ]);

  return {
    sql,
    aimiWorkers: {
      feedPoller,
      priceContextRefresh,
      forecastLifecycle,
      forecastGeneration,
      brainBrief,
    },
  };
}

export async function emitStaleWorkerOpsAlerts(
  summary: AimiOperationalHealthSummary,
  alertEmitter: Pick<typeof agentOpsAlert, 'emitAlert'> = agentOpsAlert,
): Promise<void> {
  if (summary.sql.configured && !summary.sql.ok) {
    await alertEmitter.emitAlert({
      worker: 'cloud_sql',
      kind: 'SQL_HYDRATION_FAILURE',
      reasonCode: 'SQL_UNAVAILABLE',
      summary: 'Cloud SQL health probe reported UNAVAILABLE.',
    });
  }

  for (const [workerName, entry] of Object.entries(summary.aimiWorkers)) {
    if (entry.stale) {
      await alertEmitter.emitAlert({
        worker: workerName,
        kind: 'MISSED_CYCLE_STALL',
        reasonCode: 'STALE_OR_MISSING',
        summary: `${workerName} status=${entry.status} lastCycleAt=${entry.lastCycleAt ?? 'NONE'} is stale.`,
      });
    }
  }
}
