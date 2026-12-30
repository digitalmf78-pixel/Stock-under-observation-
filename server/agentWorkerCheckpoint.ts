/**
 * Normalizes AIMI worker result vocabularies to the bounded SQL checkpoint
 * contract. The original result status and worker metrics are retained in
 * cursorJson so PARTIAL / UNAVAILABLE / SESSION_COMPLETE are never collapsed
 * in the diagnostic projection.
 */
export type AimiCheckpointStatus = 'IDLE' | 'RUNNING' | 'OK' | 'FAILED';
export type AimiWorkerResultStatus =
  | 'IDLE'
  | 'RUNNING'
  | 'SUCCESS'
  | 'PARTIAL'
  | 'UNAVAILABLE'
  | 'SESSION_COMPLETE'
  | 'FAILED';

const MAX_CHECKPOINT_METADATA_BYTES = 12 * 1024;
const MAX_CHECKPOINT_METADATA_KEYS = 20;

export interface AimiWorkerCheckpointProjection {
  lastStatus: AimiCheckpointStatus;
  lastSessionDate?: string;
  lastError: string | null;
  cursorJson: Record<string, unknown>;
}

/** Unknown statuses fail closed; callers must not silently treat them as OK. */
export function mapAimiWorkerStatusToCheckpointStatus(
  status: string,
): AimiCheckpointStatus | null {
  switch (status) {
    case 'IDLE': return 'IDLE';
    case 'RUNNING': return 'RUNNING';
    case 'SUCCESS':
    case 'SESSION_COMPLETE': return 'OK';
    case 'PARTIAL':
    case 'UNAVAILABLE':
    case 'FAILED': return 'FAILED';
    default: return null;
  }
}

export function buildAimiWorkerCheckpointProjection(input: {
  resultStatus: string;
  metadata?: Record<string, unknown>;
  lastSessionDate?: string | null;
  errors?: readonly string[];
}): AimiWorkerCheckpointProjection | null {
  const lastStatus = mapAimiWorkerStatusToCheckpointStatus(input.resultStatus);
  if (!lastStatus) return null;
  const errors = (input.errors ?? []).slice(0, 20)
    .map((error) => String(error).slice(0, 300));
  const metadata = input.metadata ?? {};
  let metadataBytes: number | null = null;
  try {
    const serialized = JSON.stringify(metadata);
    if (typeof serialized === 'string') metadataBytes = Buffer.byteLength(serialized, 'utf8');
  } catch {
    // Circular or otherwise non-serializable diagnostics must not block a worker.
  }
  const metadataTruncated = metadataBytes === null || metadataBytes > MAX_CHECKPOINT_METADATA_BYTES;
  const metadataSummary = (): Record<string, unknown> => ({
    metadataTruncated: true,
    metadataOriginalBytes: metadataBytes,
    metadataKeyCount: Object.keys(metadata).length,
    metadataKeys: Object.keys(metadata).slice(0, MAX_CHECKPOINT_METADATA_KEYS).map((key) => key.slice(0, 80)),
  });
  const boundedMetadata: Record<string, unknown> = metadataTruncated ? metadataSummary() : metadata;
  let cursorJson: Record<string, unknown> = {
    ...boundedMetadata,
    schemaVersion: 1,
    resultStatus: input.resultStatus,
    errorCount: errors.length,
  };
  // The size contract applies to the complete persisted envelope, not just the
  // caller-supplied metadata. Reserve space for schema/status/count fields too.
  if (Buffer.byteLength(JSON.stringify(cursorJson), 'utf8') > MAX_CHECKPOINT_METADATA_BYTES) {
    cursorJson = metadataSummary();
    cursorJson.schemaVersion = 1;
    cursorJson.resultStatus = input.resultStatus;
    cursorJson.errorCount = errors.length;
  }
  return {
    lastStatus,
    ...(input.lastSessionDate ? { lastSessionDate: input.lastSessionDate } : {}),
    lastError: errors.length ? errors.join('; ').slice(0, 500) : null,
    cursorJson,
  };
}

/** The event consumer exposes counters rather than a named cycle status. */
export function deriveAimiEventConsumerResultStatus(input: {
  claimed: number;
  retried: number;
  terminalFailed: number;
  lostLease: number;
  errors: readonly string[];
}): 'IDLE' | 'SUCCESS' | 'PARTIAL' {
  if (input.claimed === 0) return 'IDLE';
  if (input.retried > 0 || input.terminalFailed > 0 ||
      input.lostLease > 0 || input.errors.length > 0) return 'PARTIAL';
  return 'SUCCESS';
}
