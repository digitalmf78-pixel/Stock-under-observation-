import { upsertWorkerCheckpoint } from '../src/db/aimiStore.ts';
import {
  buildAimiWorkerCheckpointProjection,
  type AimiWorkerResultStatus,
} from './agentWorkerCheckpoint.ts';

export interface AimiWorkerCheckpointMirrorInput {
  workerName: string;
  resultStatus: AimiWorkerResultStatus;
  completedAtUtc: string;
  lastSessionDate?: string | null;
  metadata?: Record<string, unknown>;
  errors?: readonly string[];
}

export type AimiWorkerCheckpointUpsert = typeof upsertWorkerCheckpoint;

/**
 * SQL checkpoint mirror is opt-in and never awaited by the worker scheduler.
 * JSON worker state remains authoritative. DB errors are swallowed here so a
 * shadow-store outage cannot fail or delay the actual worker cycle.
 */
export function createAimiWorkerCheckpointMirror(options: {
  enabled?: boolean;
  upsert?: AimiWorkerCheckpointUpsert;
  onError?: (error: unknown) => void;
} = {}) {
  const enabled = options.enabled ?? false;
  const upsert = options.upsert ?? upsertWorkerCheckpoint;
  const onError = options.onError ?? (() => undefined);

  async function record(input: AimiWorkerCheckpointMirrorInput): Promise<boolean> {
    if (!enabled) return false;
    const projection = buildAimiWorkerCheckpointProjection({
      resultStatus: input.resultStatus,
      metadata: input.metadata,
      lastSessionDate: input.lastSessionDate,
      errors: input.errors,
    });
    if (!projection) return false;
    try {
      await upsert({
        workerName: input.workerName,
        lastRunId: input.completedAtUtc,
        lastSessionDate: projection.lastSessionDate,
        lastStatus: projection.lastStatus,
        cursorJson: projection.cursorJson,
        lastError: projection.lastError,
        lastCompletedAt: new Date(input.completedAtUtc),
      });
      return true;
    } catch (error) {
      try { onError(error); } catch { /* diagnostics must never escape */ }
      return false;
    }
  }

  return { record };
}

export const aimiWorkerCheckpointMirror = createAimiWorkerCheckpointMirror({
  enabled: (process.env.AIMI_SQL_CHECKPOINT_MIRROR_ENABLED ?? '').trim().toLowerCase() === 'true',
  onError: (error) => {
    console.warn('[AIMI checkpoint mirror] SQL write skipped:', error instanceof Error ? error.message : 'unknown error');
  },
});
