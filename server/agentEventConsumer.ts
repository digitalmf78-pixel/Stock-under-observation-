import type { AgentEventRecord } from './agentEventStore.ts';
import { aimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';
import { deriveAimiEventConsumerResultStatus } from './agentWorkerCheckpoint.ts';
import { agentEventStore } from './agentEventStore.ts';
import { agentEventCasebook } from './agentEventCasebook.ts';

export interface AgentEventConsumerStorePort {
  claimPending(workerId: string, options?: { limit?: number; leaseMs?: number; maxAttempts?: number; retryBaseMs?: number }): Promise<AgentEventRecord[]>;
  acknowledge(eventId: string, workerId: string): Promise<boolean>;
  renewLease(eventId: string, workerId: string, leaseMs?: number): Promise<boolean>;
  fail(eventId: string, workerId: string, error: string, options?: { retryDelayMs?: number; maxAttempts?: number }): Promise<boolean>;
  getStats(): Promise<{ revision: number; total: number; dedupeTombstones?: number; pending: number; processing: number; processed: number; failed: number }>;
}

export interface AgentEventCasebookPort {
  upsertEvent(event: AgentEventRecord): ReturnType<typeof agentEventCasebook.upsertEvent>;
  getStats(): ReturnType<typeof agentEventCasebook.getStats>;
}

export interface AgentEventConsumerDependencies {
  eventStore?: AgentEventConsumerStorePort;
  casebook?: AgentEventCasebookPort;
  workerId?: string;
  batchSize?: number;
  leaseMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
  now?: () => Date;
}

export interface AgentEventConsumerCycleResult {
  claimed: number;
  processed: number;
  retried: number;
  terminalFailed: number;
  lostLease: number;
  errors: string[];
  completedAtUtc: string;
}

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_MS = 30_000;

function retryDelayFor(attemptCount: number, baseMs: number): number {
  const exponent = Math.max(0, Math.min(10, attemptCount - 1));
  return Math.min(15 * 60_000, baseMs * (2 ** exponent));
}

export function createAgentEventConsumer(deps: AgentEventConsumerDependencies = {}) {
  const eventStore = deps.eventStore ?? agentEventStore;
  const casebook = deps.casebook ?? agentEventCasebook;
  const workerId = deps.workerId ?? `aimi-consumer-${process.pid}`;
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryBaseMs = deps.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const now = deps.now ?? (() => new Date());

  if (!/^[A-Za-z0-9._-]{2,80}$/.test(workerId)) throw new Error('Invalid event consumer worker id');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('Consumer batch size must be between 1 and 100');
  if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) throw new Error('Consumer lease must be between 1 second and 1 hour');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new Error('Consumer max attempts must be between 1 and 20');
  if (!Number.isInteger(retryBaseMs) || retryBaseMs < 1_000 || retryBaseMs > 60 * 60_000) throw new Error('Consumer retry base must be between 1 second and 1 hour');

  let inFlight: Promise<AgentEventConsumerCycleResult> | null = null;

  async function runCycle(): Promise<AgentEventConsumerCycleResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const errors: string[] = [];
      let processed = 0;
      let retried = 0;
      let terminalFailed = 0;
      let lostLease = 0;
      // Claim just-in-time, one event at a time. A batch-wide lease starts
      // expiring before later sequential items begin processing.
      let claimedCount = 0;
      for (let index = 0; index < batchSize; index += 1) {
        const nextClaim = await eventStore.claimPending(workerId, {
          limit: 1,
          leaseMs,
          maxAttempts,
          retryBaseMs,
        });
        const event = nextClaim[0];
        if (!event) break;
        claimedCount += 1;
        const heartbeatState: { leaseLost: boolean; error: string | null } = { leaseLost: false, error: null };
        let heartbeatWork = Promise.resolve();
        const heartbeatTimer = setInterval(() => {
          heartbeatWork = heartbeatWork.then(async () => {
            if (heartbeatState.leaseLost) return;
            const renewed = await eventStore.renewLease(event.eventId, workerId, leaseMs);
            if (!renewed) heartbeatState.leaseLost = true;
          }).catch((error) => {
            heartbeatState.leaseLost = true;
            heartbeatState.error = error instanceof Error ? error.message : String(error);
          });
        }, Math.max(250, Math.floor(leaseMs / 3)));
        heartbeatTimer.unref?.();
        try {
          // Durable, idempotent evidence linking happens before acknowledgement.
          // Heartbeat renews the lease during slow casebook persistence.
          await casebook.upsertEvent(event);
          clearInterval(heartbeatTimer);
          await heartbeatWork;
          if (heartbeatState.leaseLost) {
            lostLease += 1;
            if (heartbeatState.error && errors.length < 20) errors.push(`${event.eventId}: lease heartbeat failed: ${heartbeatState.error.slice(0, 250)}`);
            continue;
          }
          const acknowledged = await eventStore.acknowledge(event.eventId, workerId);
          if (acknowledged) processed += 1;
          else lostLease += 1;
        } catch (error) {
          clearInterval(heartbeatTimer);
          await heartbeatWork;
          const message = error instanceof Error ? error.message : String(error);
          if (heartbeatState.leaseLost) {
            lostLease += 1;
          } else {
            const retryDelayMs = retryDelayFor(event.attemptCount, retryBaseMs);
            const failed = await eventStore.fail(event.eventId, workerId, message, {
              retryDelayMs,
              maxAttempts,
            });
            if (failed) {
              if (event.attemptCount >= maxAttempts) terminalFailed += 1;
              else retried += 1;
            } else {
              lostLease += 1;
            }
          }
          if (errors.length < 20) errors.push(`${event.eventId}: ${message.slice(0, 300)}`);
        }
      }

      return {
        claimed: claimedCount,
        processed,
        retried,
        terminalFailed,
        lostLease,
        errors,
        completedAtUtc: now().toISOString(),
      };
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function getStatus() {
    const [queue, cases] = await Promise.all([eventStore.getStats(), casebook.getStats()]);
    return { workerId, queue, cases };
  }

  return { runCycle, getStatus };
}

export interface AgentEventConsumerScheduler {
  stop(): Promise<void>;
  runNow(): Promise<AgentEventConsumerCycleResult | null>;
}

export function startAgentEventConsumerScheduler(options: {
  consumer?: ReturnType<typeof createAgentEventConsumer>;
  intervalMs?: number;
  onCycle?: (result: AgentEventConsumerCycleResult) => void;
  onError?: (error: unknown) => void;
} = {}): AgentEventConsumerScheduler {
  const consumer = options.consumer ?? createAgentEventConsumer();
  const intervalMs = options.intervalMs ?? 15_000;
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 5 * 60_000) {
    throw new Error('Agent event consumer interval must be between 1 second and 5 minutes');
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<AgentEventConsumerCycleResult> | null = null;

  const tick = async (): Promise<AgentEventConsumerCycleResult | null> => {
    if (stopped || tickInFlight) return tickInFlight ?? null;
    tickInFlight = consumer.runCycle();
    try {
      const result = await tickInFlight;
      const resultStatus = deriveAimiEventConsumerResultStatus(result);
      // An idle 15-second poll is not a meaningful checkpoint mutation.
      if (resultStatus !== 'IDLE') {
        void aimiWorkerCheckpointMirror.record({
          workerName: 'aimi-event-consumer',
          resultStatus,
          completedAtUtc: result.completedAtUtc,
          metadata: {
            claimed: result.claimed,
            processed: result.processed,
            retried: result.retried,
            terminalFailed: result.terminalFailed,
            lostLease: result.lostLease,
          },
          errors: result.errors,
        });
      }
      options.onCycle?.(result);
      return result;
    } catch (error) {
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-event-consumer',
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

const defaultConsumer = createAgentEventConsumer();

export async function getDefaultAgentEventConsumerStatus() {
  return defaultConsumer.getStatus();
}
