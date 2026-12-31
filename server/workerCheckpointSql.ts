import path from 'node:path';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import {
  readWorkerCheckpointState,
  upsertWorkerCheckpoint,
} from '../src/db/aimiStore.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { agentOpsAlert, sanitizeOpsAlertText } from './agentOpsAlert.ts';

export interface WorkerCheckpointSqlMeta {
  lastSessionDate: string | null;
  lastStatus: string;
  lastError: string | null;
  lastStartedAt: Date | null;
  lastCompletedAt: Date | null;
}

export interface WorkerCheckpointSqlPort<T> {
  read(): Promise<T | null>;
  write(state: T, meta: WorkerCheckpointSqlMeta): Promise<void>;
}

export interface WorkerHydrationResult {
  status: 'SQL_HYDRATED' | 'LOCAL_BACKFILLED' | 'IN_SYNC' | 'FALLBACK_LOCAL';
  error?: string;
}

export function safeSqlErrorMessage(error: unknown): string {
  return sanitizeOpsAlertText(error instanceof Error ? error.message : String(error), 220);
}

export function resolveDefaultWorkerCheckpointSqlPort<T extends object>(
  workerName: string,
  statePath: string,
  defaultStatePath: string,
  provided?: WorkerCheckpointSqlPort<T> | null,
): WorkerCheckpointSqlPort<T> | null {
  if (provided !== undefined) return provided;
  if (path.resolve(statePath) !== path.resolve(defaultStatePath)) return null;
  if (!isSqlDatabaseConfigured()) return null;
  return {
    read: () => readWorkerCheckpointState<Record<string, unknown>>(workerName) as Promise<T | null>,
    write: async (state, meta) => {
      await upsertWorkerCheckpoint({
        workerName,
        stateVersion: 1,
        lastSessionDate: meta.lastSessionDate,
        lastStatus: meta.lastStatus,
        cursorJson: state as unknown as Record<string, unknown>,
        lastError: meta.lastError,
        lastStartedAt: meta.lastStartedAt,
        lastCompletedAt: meta.lastCompletedAt,
      });
    },
  };
}

export async function writeWorkerStateSqlFirst<T>(params: {
  workerLabel: string;
  statePath: string;
  state: T;
  meta: WorkerCheckpointSqlMeta;
  validate: (value: unknown) => value is T;
  sqlStore: WorkerCheckpointSqlPort<T> | null;
  writeLocal?: boolean;
}): Promise<void> {
  if (params.sqlStore) {
    try {
      await params.sqlStore.write(params.state, params.meta);
    } catch (error) {
      const safeErr = sanitizeOpsAlertText(safeSqlErrorMessage(error), 180);
      console.warn(
        `[${params.workerLabel}] SQL checkpoint write unavailable; using local JSON fallback: ${safeErr}`,
      );
      void agentOpsAlert.emitAlert({
        worker: params.workerLabel,
        kind: 'SQL_WRITE_FAILURE',
        reasonCode: 'CHECKPOINT_WRITE',
        summary: `SQL checkpoint write fell back to local JSON (${safeErr}).`,
      });
    }
  }
  if (params.writeLocal !== false) {
    atomicWriteJsonSync(params.statePath, params.state, {
      pretty: true,
      preserveBackup: true,
      validate: params.validate,
    });
  }
}

export async function reconcileWorkerCheckpointSqlFirst<T>(params: {
  workerLabel: string;
  statePath: string;
  emptyState: () => T;
  validate: (value: unknown) => value is T;
  normalize?: (value: T) => T;
  sqlStore: WorkerCheckpointSqlPort<T> | null;
  extractMeta: (state: T) => WorkerCheckpointSqlMeta;
  compareFreshness: (a: T, b: T) => number;
  hasData: (state: T) => boolean;
}): Promise<{ state: T; hydration: WorkerHydrationResult }> {
  const norm = params.normalize ?? ((s: T) => s);

  return withFileLock(params.statePath, async () => {
    let localState: T | null = null;
    let localReadErr: unknown = null;
    try {
      localState = norm(
        readJsonSafe(params.statePath, params.emptyState(), {
          validate: params.validate,
          throwOnCorruptWithoutBackup: true,
        }),
      );
    } catch (error) {
      localReadErr = error;
    }

    if (!params.sqlStore) {
      if (localReadErr) throw localReadErr;
      return {
        state: localState ?? params.emptyState(),
        hydration: { status: 'FALLBACK_LOCAL' },
      };
    }

    let sqlState: T | null = null;
    let sqlCorrupt = false;
    try {
      const rawSql = await params.sqlStore.read();
      if (rawSql !== null && rawSql !== undefined) {
        if (params.validate(rawSql)) {
          sqlState = norm(rawSql);
        } else {
          sqlCorrupt = true;
        }
      }
    } catch (error) {
      if (localReadErr) throw localReadErr;
      return {
        state: localState ?? params.emptyState(),
        hydration: {
          status: 'FALLBACK_LOCAL',
          error: safeSqlErrorMessage(error),
        },
      };
    }

    if (sqlCorrupt) {
      if (localReadErr) throw localReadErr;
      return {
        state: localState ?? params.emptyState(),
        hydration: {
          status: 'FALLBACK_LOCAL',
          error: 'CORRUPT_SQL_CHECKPOINT',
        },
      };
    }

    if (localReadErr && !sqlState) {
      throw localReadErr;
    }

    if (sqlState && (!localState || !params.hasData(localState) || params.compareFreshness(sqlState, localState) > 0)) {
      atomicWriteJsonSync(params.statePath, sqlState, {
        pretty: true,
        preserveBackup: true,
        validate: params.validate,
      });
      return {
        state: sqlState,
        hydration: { status: 'SQL_HYDRATED' },
      };
    }

    const baseLocal = localState ?? params.emptyState();
    if (params.hasData(baseLocal) && (!sqlState || params.compareFreshness(baseLocal, sqlState) > 0)) {
      try {
        await params.sqlStore.write(baseLocal, params.extractMeta(baseLocal));
        return {
          state: baseLocal,
          hydration: { status: 'LOCAL_BACKFILLED' },
        };
      } catch (error) {
        console.warn(
          `[${params.workerLabel}] SQL checkpoint backfill failed; retaining local state: ${safeSqlErrorMessage(error)}`,
        );
        return {
          state: baseLocal,
          hydration: {
            status: 'FALLBACK_LOCAL',
            error: safeSqlErrorMessage(error),
          },
        };
      }
    }

    return {
      state: baseLocal,
      hydration: { status: 'IN_SYNC' },
    };
  });
}
