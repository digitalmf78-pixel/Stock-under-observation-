import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import { claimAgentEventRecords, listAgentEventRecords, upsertAgentEventRecords } from '../src/db/aimiStore.ts';

export const AGENT_EVENT_STORE_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'agent_event_store.json'
);
export const AGENT_EVENT_STORE_MAX_EVENTS = 10_000;
export const AGENT_EVENT_MAX_PAYLOAD_BYTES = 64 * 1024;

export const AGENT_EVENT_TYPES = [
  'PRICE_VOLUME_SPIKE',
  'CORPORATE_ANNOUNCEMENT',
  'BULK_BLOCK_DEAL',
  'NEWS_ITEM',
  'MACRO_EVENT',
  'GEOPOLITICAL_EVENT',
  'RESULTS_EVENT',
  'FORECAST_INVALIDATION',
  'SCHEDULED_REPORT',
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

export type AgentEventStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';

export interface AgentEventInput {
  eventType: AgentEventType;
  source: string;
  sourceEventId: string;
  eventTimeUtc: string;
  observedAtUtc: string;
  symbols?: string[];
  sectors?: string[];
  sourceUrl?: string | null;
  payload: Record<string, unknown>;
}

export interface AgentEventRecord {
  schemaVersion: 1;
  eventId: string;
  dedupeKey: string;
  eventType: AgentEventType;
  source: string;
  sourceEventId: string;
  eventTimeUtc: string;
  observedAtUtc: string;
  ingestedAtUtc: string;
  symbols: string[];
  sectors: string[];
  sourceUrl: string | null;
  payload: Record<string, unknown>;
  status: AgentEventStatus;
  attemptCount: number;
  lastError: string | null;
  processedAtUtc: string | null;
  leaseOwner: string | null;
  leaseExpiresAtUtc: string | null;
  nextAttemptAtUtc: string | null;
}

interface AgentEventStoreDocument {
  schemaVersion: 1;
  revision: number;
  updatedAtUtc: string;
  events: AgentEventRecord[];
}

export type AgentEventIngestResult =
  | { accepted: true; duplicate: false; event: AgentEventRecord; revision: number }
  | { accepted: true; duplicate: true; event: AgentEventRecord; revision: number };

export interface AgentEventSqlPort {
  listEvents(): Promise<AgentEventRecord[]>;
  upsertEvents(records: ReadonlyArray<AgentEventRecord>): Promise<number>;
  claimEvents?(params: { workerId: string; nowUtc: string; leaseMs: number; limit: number; maxAttempts: number }): Promise<{ claimed: AgentEventRecord[]; updated: AgentEventRecord[] }>;
}

export interface AgentEventHydrationResult {
  status: 'SQL_HYDRATED' | 'LOCAL_BACKFILLED' | 'IN_SYNC' | 'FALLBACK_LOCAL';
  totalEvents: number;
  sqlWritten: number;
  localUpdated: boolean;
  error?: string;
}

function safeSqlErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoUtc(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = new Date(parsed).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_match, fraction: string) => `.${fraction.padEnd(3, '0')}Z`);
  return canonical === normalized || (normalized.endsWith('Z') && !normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username && !url.password && value.length <= 2_048;
  } catch {
    return false;
  }
}

function isAgentEventType(value: unknown): value is AgentEventType {
  return typeof value === 'string' && (AGENT_EVENT_TYPES as readonly string[]).includes(value);
}

function isAgentEventRecord(value: unknown): value is AgentEventRecord {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    typeof value.eventId === 'string' &&
    typeof value.dedupeKey === 'string' &&
    isAgentEventType(value.eventType) &&
    typeof value.source === 'string' &&
    typeof value.sourceEventId === 'string' &&
    typeof value.eventTimeUtc === 'string' && isIsoUtc(value.eventTimeUtc) &&
    typeof value.observedAtUtc === 'string' && isIsoUtc(value.observedAtUtc) &&
    typeof value.ingestedAtUtc === 'string' && isIsoUtc(value.ingestedAtUtc) &&
    Array.isArray(value.symbols) && value.symbols.every((s) => typeof s === 'string') &&
    Array.isArray(value.sectors) && value.sectors.every((s) => typeof s === 'string') &&
    (value.sourceUrl === null || (typeof value.sourceUrl === 'string' && isHttpUrl(value.sourceUrl))) &&
    isRecord(value.payload) &&
    ['PENDING', 'PROCESSING', 'PROCESSED', 'FAILED'].includes(String(value.status)) &&
    Number.isInteger(value.attemptCount) && Number(value.attemptCount) >= 0 &&
    (value.lastError === null || typeof value.lastError === 'string') &&
    (value.processedAtUtc === null || (typeof value.processedAtUtc === 'string' && isIsoUtc(value.processedAtUtc))) &&
    (value.leaseOwner === null || (typeof value.leaseOwner === 'string' && value.leaseOwner.length > 0)) &&
    (value.leaseExpiresAtUtc === null || (typeof value.leaseExpiresAtUtc === 'string' && isIsoUtc(value.leaseExpiresAtUtc))) &&
    (value.nextAttemptAtUtc === null || (typeof value.nextAttemptAtUtc === 'string' && isIsoUtc(value.nextAttemptAtUtc))) &&
    (value.status === 'PROCESSING' ? value.leaseOwner !== null && value.leaseExpiresAtUtc !== null : value.leaseOwner === null && value.leaseExpiresAtUtc === null);
}

function isStoreDocument(value: unknown): value is AgentEventStoreDocument {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    Number.isInteger(value.revision) && Number(value.revision) >= 0 &&
    typeof value.updatedAtUtc === 'string' && isIsoUtc(value.updatedAtUtc) &&
    Array.isArray(value.events) &&
    value.events.length <= AGENT_EVENT_STORE_MAX_EVENTS &&
    value.events.every(isAgentEventRecord);
}

function validateInput(input: AgentEventInput): void {
  if (!isAgentEventType(input.eventType)) throw new Error('Unsupported agent event type');
  if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(input.source)) throw new Error('Invalid event source');
  if (typeof input.sourceEventId !== 'string' || input.sourceEventId.trim().length < 1 || input.sourceEventId.length > 200) {
    throw new Error('Invalid source event id');
  }
  if (!isIsoUtc(input.eventTimeUtc) || !isIsoUtc(input.observedAtUtc)) throw new Error('Event timestamps must be valid UTC ISO timestamps');
  if (input.sourceUrl != null && (typeof input.sourceUrl !== 'string' || !isHttpUrl(input.sourceUrl))) {
    throw new Error('Event source URL must use HTTP or HTTPS');
  }
  const symbols = input.symbols ?? [];
  if (!Array.isArray(symbols) || symbols.length > 100 || !symbols.every((s) => typeof s === 'string' && /^[A-Z0-9&.-]{1,30}$/.test(s))) {
    throw new Error('Invalid event symbols');
  }
  const sectors = input.sectors ?? [];
  if (!Array.isArray(sectors) || sectors.length > 50 || !sectors.every((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 100)) {
    throw new Error('Invalid event sectors');
  }
  if (!isRecord(input.payload)) throw new Error('Event payload must be an object');
  const payloadBytes = Buffer.byteLength(JSON.stringify(input.payload), 'utf8');
  if (payloadBytes > AGENT_EVENT_MAX_PAYLOAD_BYTES) throw new Error('Event payload exceeds the 64 KiB limit');
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function cloneJsonObject(value: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') throw new Error('Event payload must be JSON serializable');
  const cloned: unknown = JSON.parse(serialized);
  if (!isRecord(cloned)) throw new Error('Event payload must be a JSON object');
  return cloned;
}

function createEmptyStore(now: string): AgentEventStoreDocument {
  return { schemaVersion: 1, revision: 0, updatedAtUtc: now, events: [] };
}

function statusPriority(status: AgentEventStatus): number {
  if (status === 'PROCESSED' || status === 'FAILED') return 3;
  if (status === 'PROCESSING') return 2;
  return 1;
}

function preferEventRecord(a: AgentEventRecord, b: AgentEventRecord): AgentEventRecord {
  if (b.attemptCount !== a.attemptCount) return b.attemptCount > a.attemptCount ? b : a;
  const rankDiff = statusPriority(b.status) - statusPriority(a.status);
  if (rankDiff !== 0) return rankDiff > 0 ? b : a;
  const aProcessed = a.processedAtUtc ?? '';
  const bProcessed = b.processedAtUtc ?? '';
  if (bProcessed !== aProcessed) return bProcessed > aProcessed ? b : a;
  return a;
}

export interface AgentEventStoreOptions {
  storePath?: string;
  now?: () => Date;
  maxEvents?: number;
  sqlStore?: AgentEventSqlPort | null;
}

function resolveDefaultSqlPort(storePath: string, provided?: AgentEventSqlPort | null): AgentEventSqlPort | null {
  if (provided !== undefined) return provided;
  if (path.resolve(storePath) !== path.resolve(AGENT_EVENT_STORE_PATH)) return null;
  if (!isSqlDatabaseConfigured()) return null;
  return {
    listEvents: () => listAgentEventRecords(),
    upsertEvents: (records) => upsertAgentEventRecords(records),
    claimEvents: (params) => claimAgentEventRecords(params),
  };
}

export function createAgentEventStore(options: AgentEventStoreOptions = {}) {
  const storePath = options.storePath ?? AGENT_EVENT_STORE_PATH;
  const now = options.now ?? (() => new Date());
  const maxEvents = options.maxEvents ?? AGENT_EVENT_STORE_MAX_EVENTS;
  const sqlStore = resolveDefaultSqlPort(storePath, options.sqlStore);
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > AGENT_EVENT_STORE_MAX_EVENTS) {
    throw new Error(`maxEvents must be between 1 and ${AGENT_EVENT_STORE_MAX_EVENTS}`);
  }

  let hydratedOnce = sqlStore === null;
  // A missing Cloud SQL socket should not cause every event operation to retry
  // a known-broken connection. Local JSON remains authoritative during cooldown.
  const SQL_RETRY_COOLDOWN_MS = 60_000;
  let sqlUnavailableUntilMs = 0;

  function sqlIsCoolingDown(): boolean {
    return now().getTime() < sqlUnavailableUntilMs;
  }

  function markSqlUnavailable(error: unknown): void {
    hydratedOnce = false;
    sqlUnavailableUntilMs = now().getTime() + SQL_RETRY_COOLDOWN_MS;
    console.warn(`[agentEventStore] SQL unavailable; using durable local JSON fallback for up to ${SQL_RETRY_COOLDOWN_MS / 1000}s: ${safeSqlErrorMessage(error)}`);
  }

  function readStore(): AgentEventStoreDocument {
    const fallback = createEmptyStore(now().toISOString());
    return readJsonSafe(storePath, fallback, {
      validate: isStoreDocument,
      throwOnCorruptWithoutBackup: true,
    });
  }

  async function tryWriteSql(records: ReadonlyArray<AgentEventRecord>): Promise<void> {
    if (!sqlStore || records.length === 0 || sqlIsCoolingDown()) return;
    try {
      await sqlStore.upsertEvents(records);
    } catch (error) {
      markSqlUnavailable(error);
    }
  }

  async function hydrateLocked(forceSqlRetry = false): Promise<AgentEventHydrationResult> {
    let localStore: AgentEventStoreDocument | null = null;
    let localReadErr: unknown = null;
    try {
      localStore = readStore();
    } catch (error) {
      localReadErr = error;
    }

    if (!sqlStore) {
      if (localReadErr) throw localReadErr;
      hydratedOnce = true;
      return {
        status: 'FALLBACK_LOCAL',
        totalEvents: localStore?.events.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
      };
    }

    if (!forceSqlRetry && sqlIsCoolingDown()) {
      hydratedOnce = false;
      if (localReadErr) throw localReadErr;
      return {
        status: 'FALLBACK_LOCAL',
        totalEvents: localStore?.events.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
        error: 'SQL_CONNECTION_COOLDOWN',
      };
    }

    let sqlEvents: AgentEventRecord[] = [];
    let corruptSqlCount = 0;
    try {
      const rawSqlEvents = await sqlStore.listEvents();
      sqlEvents = rawSqlEvents.filter(isAgentEventRecord);
      corruptSqlCount = rawSqlEvents.length - sqlEvents.length;
    } catch (error) {
      hydratedOnce = false;
      markSqlUnavailable(error);
      if (localReadErr) throw localReadErr;
      return {
        status: 'FALLBACK_LOCAL',
        totalEvents: localStore?.events.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
        error: safeSqlErrorMessage(error),
      };
    }

    if (corruptSqlCount > 0 && sqlEvents.length === 0) {
      hydratedOnce = false;
      if (localReadErr) throw localReadErr;
      return {
        status: 'FALLBACK_LOCAL',
        totalEvents: localStore?.events.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
        error: `CORRUPT_SQL_EVENTS:${corruptSqlCount}`,
      };
    }

    if (localReadErr && sqlEvents.length === 0) {
      throw localReadErr;
    }

    const baseLocal = localStore ?? createEmptyStore(now().toISOString());
    const localMap = new Map<string, AgentEventRecord>();
    for (const ev of baseLocal.events) localMap.set(ev.dedupeKey, ev);
    const sqlMap = new Map<string, AgentEventRecord>();
    for (const ev of sqlEvents) sqlMap.set(ev.dedupeKey, ev);

    const mergedMap = new Map<string, AgentEventRecord>();
    const sqlUpserts: AgentEventRecord[] = [];
    let localUpdated = Boolean(localReadErr);

    for (const [key, ev] of localMap) {
      const sqlEv = sqlMap.get(key);
      if (!sqlEv) {
        mergedMap.set(key, ev);
        sqlUpserts.push(ev);
      } else {
        const chosen = preferEventRecord(ev, sqlEv);
        mergedMap.set(key, chosen);
        if (chosen !== ev && JSON.stringify(chosen) !== JSON.stringify(ev)) {
          localUpdated = true;
        }
        if (chosen !== sqlEv && JSON.stringify(chosen) !== JSON.stringify(sqlEv)) {
          sqlUpserts.push(chosen);
        }
      }
    }
    for (const [key, sqlEv] of sqlMap) {
      if (!localMap.has(key)) {
        mergedMap.set(key, sqlEv);
        localUpdated = true;
      }
    }

    let mergedEvents = Array.from(mergedMap.values()).sort(
      (a, b) => a.ingestedAtUtc.localeCompare(b.ingestedAtUtc) || a.eventId.localeCompare(b.eventId),
    );
    while (mergedEvents.length > maxEvents) {
      const idx = mergedEvents.findIndex((e) => e.status === 'PROCESSED' || e.status === 'FAILED');
      if (idx < 0) {
        mergedEvents = mergedEvents.slice(mergedEvents.length - maxEvents);
        break;
      }
      mergedEvents.splice(idx, 1);
    }

    let sqlWritten = 0;
    let backfillError: string | undefined;
    if (sqlUpserts.length > 0) {
      try {
        sqlWritten = await sqlStore.upsertEvents(sqlUpserts);
        if (sqlWritten < sqlUpserts.length) {
          backfillError = `PARTIAL_SQL_BACKFILL:${sqlWritten}/${sqlUpserts.length}`;
        }
      } catch (error) {
        backfillError = safeSqlErrorMessage(error);
        markSqlUnavailable(error);
      }
    }

    if (localUpdated && mergedEvents.length > 0) {
      const nextStore: AgentEventStoreDocument = {
        schemaVersion: 1,
        revision: Math.max(baseLocal.revision, mergedEvents.length),
        updatedAtUtc: now().toISOString(),
        events: mergedEvents.map((e) => deepFreeze(structuredClone(e))),
      };
      atomicWriteJsonSync(storePath, nextStore, {
        pretty: true,
        preserveBackup: true,
        validate: isStoreDocument,
      });
    }

    const verifiedComplete = !backfillError && corruptSqlCount === 0;
    hydratedOnce = verifiedComplete;
    if (verifiedComplete) sqlUnavailableUntilMs = 0;

    if (!verifiedComplete) {
      return {
        status: 'FALLBACK_LOCAL',
        totalEvents: mergedEvents.length,
        sqlWritten,
        localUpdated,
        error: backfillError ?? `CORRUPT_SQL_EVENTS:${corruptSqlCount}`,
      };
    }

    const status: AgentEventHydrationResult['status'] =
      localUpdated && sqlWritten === 0
        ? 'SQL_HYDRATED'
        : sqlWritten > 0 && !localUpdated
          ? 'LOCAL_BACKFILLED'
          : (localUpdated || sqlWritten > 0)
            ? 'SQL_HYDRATED'
            : 'IN_SYNC';

    return {
      status,
      totalEvents: mergedEvents.length,
      sqlWritten,
      localUpdated,
    };
  }

  async function ensureHydratedLocked(): Promise<void> {
    if (hydratedOnce || !sqlStore) return;
    await hydrateLocked();
  }

  return {
    async hydrateFromSql(): Promise<AgentEventHydrationResult> {
      return withFileLock(storePath, () => hydrateLocked(true));
    },

    async ingest(input: AgentEventInput): Promise<AgentEventIngestResult> {
      validateInput(input);
      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        const store = readStore();
        const normalizedSourceEventId = input.sourceEventId.trim();
        const dedupeKey = `${input.source}:${normalizedSourceEventId}`;
        const existing = store.events.find((event) => event.dedupeKey === dedupeKey);
        if (existing) {
          return { accepted: true as const, duplicate: true as const, event: existing, revision: store.revision };
        }
        if (store.events.length >= maxEvents) {
          const removable = store.events.findIndex((event) => event.status === 'PROCESSED' || event.status === 'FAILED');
          if (removable < 0) throw new Error('Agent event store is full; pending events will not be discarded');
          store.events.splice(removable, 1);
        }

        const ingestedAtUtc = now().toISOString();
        const eventId = crypto.createHash('sha256').update(dedupeKey).digest('hex');
        const event: AgentEventRecord = deepFreeze({
          schemaVersion: 1,
          eventId,
          dedupeKey,
          eventType: input.eventType,
          source: input.source,
          sourceEventId: normalizedSourceEventId,
          eventTimeUtc: input.eventTimeUtc,
          observedAtUtc: input.observedAtUtc,
          ingestedAtUtc,
          symbols: [...(input.symbols ?? [])],
          sectors: [...(input.sectors ?? [])],
          sourceUrl: input.sourceUrl ?? null,
          payload: cloneJsonObject(input.payload),
          status: 'PENDING',
          attemptCount: 0,
          lastError: null,
          processedAtUtc: null,
          leaseOwner: null,
          leaseExpiresAtUtc: null,
          nextAttemptAtUtc: null,
        });
        store.events.push(event);
        store.revision += 1;
        store.updatedAtUtc = ingestedAtUtc;
        await tryWriteSql([event]);
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return { accepted: true as const, duplicate: false as const, event, revision: store.revision };
      });
    },

    async listPending(limit = 100): Promise<AgentEventRecord[]> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Pending event limit must be between 1 and 1000');
      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        return readStore().events
          .filter((event) => event.status === 'PENDING')
          .slice(0, limit)
          .map((event) => structuredClone(event));
      });
    },

    async claimPending(
      workerId: string,
      options: { limit?: number; leaseMs?: number; maxAttempts?: number } = {}
    ): Promise<AgentEventRecord[]> {
      if (!/^[A-Za-z0-9._-]{2,80}$/.test(workerId)) throw new Error('Invalid worker id');
      const limit = options.limit ?? 20;
      const leaseMs = options.leaseMs ?? 60_000;
      const maxAttempts = options.maxAttempts ?? 5;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Claim limit must be between 1 and 100');
      if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) throw new Error('Lease duration must be between 1 second and 1 hour');
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new Error('maxAttempts must be between 1 and 20');

      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        const claimedAt = now();
        const claimedAtUtc = claimedAt.toISOString();

        if (sqlStore) {
          if (sqlIsCoolingDown() || !sqlStore.claimEvents) {
            throw new Error('Atomic SQL event claim unavailable; refusing unsafe multi-instance local claim');
          }
          let sqlResult: { claimed: AgentEventRecord[]; updated: AgentEventRecord[] };
          try {
            sqlResult = await sqlStore.claimEvents({
              workerId,
              nowUtc: claimedAtUtc,
              leaseMs,
              limit,
              maxAttempts,
            });
          } catch (error) {
            markSqlUnavailable(error);
            throw new Error('Atomic SQL event claim failed; refusing unsafe local claim', { cause: error });
          }

          if (sqlResult.updated.length > 0) {
            const store = readStore();
            const byId = new Map(store.events.map((event) => [event.eventId, event]));
            for (const updated of sqlResult.updated) byId.set(updated.eventId, structuredClone(updated));
            store.events = Array.from(byId.values());
            store.revision += 1;
            store.updatedAtUtc = claimedAtUtc;
            atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
          }
          return sqlResult.claimed.map((event) => structuredClone(event));
        }

        // Local-only deployments retain process-local serialization. When SQL is
        // configured, a failed atomic claim never falls back to an unsafe local lease.
        const store = readStore();
        const changedRecords: AgentEventRecord[] = [];
        let changed = false;

        for (const event of store.events) {
          if (event.status === 'PROCESSING' && event.leaseExpiresAtUtc !== null && Date.parse(event.leaseExpiresAtUtc) <= claimedAt.getTime()) {
            event.status = event.attemptCount >= maxAttempts ? 'FAILED' : 'PENDING';
            event.lastError = 'Worker lease expired; event recovered for retry';
            event.leaseOwner = null;
            event.leaseExpiresAtUtc = null;
            event.nextAttemptAtUtc = null;
            changedRecords.push(structuredClone(event));
            changed = true;
          }
        }

        const claimed: AgentEventRecord[] = [];
        for (const event of store.events) {
          if (claimed.length >= limit) break;
          if (event.status !== 'PENDING' || (event.nextAttemptAtUtc !== null && Date.parse(event.nextAttemptAtUtc) > claimedAt.getTime())) continue;
          event.status = 'PROCESSING';
          event.attemptCount += 1;
          event.leaseOwner = workerId;
          event.leaseExpiresAtUtc = new Date(claimedAt.getTime() + leaseMs).toISOString();
          event.nextAttemptAtUtc = null;
          const cloned = structuredClone(event);
          claimed.push(cloned);
          changedRecords.push(cloned);
          changed = true;
        }

        if (changed) {
          store.revision += 1;
          store.updatedAtUtc = claimedAtUtc;
          await tryWriteSql(changedRecords);
          atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        }
        return claimed;
      });;
    },

    async acknowledge(eventId: string, workerId: string): Promise<boolean> {
      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        const store = readStore();
        const event = store.events.find((item) => item.eventId === eventId);
        const completedAt = now();
        if (!event || event.status !== 'PROCESSING' || event.leaseOwner !== workerId ||
          event.leaseExpiresAtUtc === null || Date.parse(event.leaseExpiresAtUtc) <= completedAt.getTime()) return false;
        const completedAtUtc = completedAt.toISOString();
        event.status = 'PROCESSED';
        event.processedAtUtc = completedAtUtc;
        event.leaseOwner = null;
        event.leaseExpiresAtUtc = null;
        event.nextAttemptAtUtc = null;
        event.lastError = null;
        store.revision += 1;
        store.updatedAtUtc = completedAtUtc;
        await tryWriteSql([structuredClone(event)]);
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return true;
      });
    },

    async fail(
      eventId: string,
      workerId: string,
      error: string,
      options: { retryDelayMs?: number; maxAttempts?: number } = {}
    ): Promise<boolean> {
      const retryDelayMs = options.retryDelayMs ?? 30_000;
      const maxAttempts = options.maxAttempts ?? 5;
      if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 86_400_000) throw new Error('Retry delay must be between 0 and 24 hours');
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new Error('maxAttempts must be between 1 and 20');
      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        const store = readStore();
        const event = store.events.find((item) => item.eventId === eventId);
        const failedAt = now();
        if (!event || event.status !== 'PROCESSING' || event.leaseOwner !== workerId ||
          event.leaseExpiresAtUtc === null || Date.parse(event.leaseExpiresAtUtc) <= failedAt.getTime()) return false;
        event.status = event.attemptCount >= maxAttempts ? 'FAILED' : 'PENDING';
        event.lastError = String(error).slice(0, 1_000);
        event.leaseOwner = null;
        event.leaseExpiresAtUtc = null;
        event.processedAtUtc = null;
        event.nextAttemptAtUtc = event.status === 'PENDING'
          ? new Date(failedAt.getTime() + retryDelayMs).toISOString()
          : null;
        store.revision += 1;
        store.updatedAtUtc = failedAt.toISOString();
        await tryWriteSql([structuredClone(event)]);
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return true;
      });
    },

    async getStats(): Promise<{ revision: number; total: number; pending: number; processing: number; processed: number; failed: number }> {
      return withFileLock(storePath, async () => {
        await ensureHydratedLocked();
        const store = readStore();
        return {
          revision: store.revision,
          total: store.events.length,
          pending: store.events.filter((event) => event.status === 'PENDING').length,
          processing: store.events.filter((event) => event.status === 'PROCESSING').length,
          processed: store.events.filter((event) => event.status === 'PROCESSED').length,
          failed: store.events.filter((event) => event.status === 'FAILED').length,
        };
      });
    },
  };
}

export const agentEventStore = createAgentEventStore();
