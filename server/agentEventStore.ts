import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';

export const AGENT_EVENT_STORE_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'agent_event_store.json'
);
export const AGENT_EVENT_STORE_MAX_EVENTS = 10_000;
export const AGENT_EVENT_STORE_MAX_DEDUPE_TOMBSTONES = 100_000;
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

export interface AgentEventDedupeTombstone {
  eventId: string;
  dedupeKey: string;
  contentHash: string;
  eventType: AgentEventType;
  source: string;
  sourceEventId: string;
  eventTimeUtc: string;
  observedAtUtc: string;
  ingestedAtUtc: string;
  status: 'PROCESSED' | 'FAILED';
  attemptCount: number;
  lastError: string | null;
  processedAtUtc: string | null;
  recordedAtUtc: string;
}

interface AgentEventStoreDocument {
  schemaVersion: 1;
  revision: number;
  updatedAtUtc: string;
  events: AgentEventRecord[];
  dedupeTombstones?: AgentEventDedupeTombstone[];
}

export type AgentEventIngestResult =
  | { accepted: true; duplicate: false; event: AgentEventRecord; revision: number }
  | { accepted: true; duplicate: true; event: AgentEventRecord; revision: number; evictedTombstone?: true };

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

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (isRecord(value)) {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('AGENT_EVENT_CONTENT_NOT_SERIALIZABLE');
  return encoded;
}

function immutableContentHash(value: Pick<AgentEventInput, 'eventType' | 'source' | 'sourceEventId' | 'eventTimeUtc' | 'symbols' | 'sectors' | 'sourceUrl' | 'payload'> | AgentEventRecord): string {
  const content = {
    eventType: value.eventType,
    source: value.source,
    sourceEventId: value.sourceEventId.trim(),
    eventTimeUtc: value.eventTimeUtc,
    symbols: [...(value.symbols ?? [])].map((item) => item.toUpperCase()).sort(),
    sectors: [...(value.sectors ?? [])].map((item) => item.trim().toUpperCase()).sort(),
    sourceUrl: value.sourceUrl ?? null,
    payload: cloneJsonObject(value.payload),
  };
  return crypto.createHash('sha256').update(canonicalJson(content)).digest('hex');
}

function isAgentEventRecord(value: unknown): value is AgentEventRecord {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    typeof value.eventId === 'string' && /^[a-f0-9]{64}$/i.test(value.eventId) &&
    typeof value.dedupeKey === 'string' &&
    isAgentEventType(value.eventType) &&
    typeof value.source === 'string' && /^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(value.source) &&
    typeof value.sourceEventId === 'string' && value.sourceEventId.trim() === value.sourceEventId && value.sourceEventId.length >= 1 && value.sourceEventId.length <= 200 &&
    value.dedupeKey === value.source + ':' + value.sourceEventId &&
    value.eventId === crypto.createHash('sha256').update(value.dedupeKey).digest('hex') &&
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
    (value.status === 'PROCESSING'
      ? value.leaseOwner !== null && value.leaseExpiresAtUtc !== null && value.processedAtUtc === null && value.nextAttemptAtUtc === null && Number(value.attemptCount) > 0
      : value.leaseOwner === null && value.leaseExpiresAtUtc === null) &&
    (value.status === 'PROCESSED'
      ? value.processedAtUtc !== null && value.nextAttemptAtUtc === null && value.lastError === null && Number(value.attemptCount) > 0
      : value.processedAtUtc === null) &&
    (value.status === 'FAILED'
      ? value.nextAttemptAtUtc === null && Number(value.attemptCount) > 0
      : true);
}

function isAgentEventDedupeTombstone(value: unknown): value is AgentEventDedupeTombstone {
  if (!isRecord(value)) return false;
  return typeof value.eventId === 'string' && /^[a-f0-9]{64}$/i.test(value.eventId) &&
    typeof value.dedupeKey === 'string' && value.eventId === crypto.createHash('sha256').update(value.dedupeKey).digest('hex') &&
    typeof value.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(value.contentHash) &&
    isAgentEventType(value.eventType) &&
    typeof value.source === 'string' && /^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(value.source) &&
    typeof value.sourceEventId === 'string' && value.sourceEventId.length >= 1 && value.sourceEventId.length <= 200 &&
    value.dedupeKey === value.source + ':' + value.sourceEventId &&
    typeof value.eventTimeUtc === 'string' && isIsoUtc(value.eventTimeUtc) &&
    typeof value.observedAtUtc === 'string' && isIsoUtc(value.observedAtUtc) &&
    typeof value.ingestedAtUtc === 'string' && isIsoUtc(value.ingestedAtUtc) &&
    (value.status === 'PROCESSED' || value.status === 'FAILED') &&
    Number.isInteger(value.attemptCount) && Number(value.attemptCount) > 0 &&
    (value.lastError === null || typeof value.lastError === 'string') &&
    (value.processedAtUtc === null || (typeof value.processedAtUtc === 'string' && isIsoUtc(value.processedAtUtc))) &&
    (value.status === 'PROCESSED' ? value.processedAtUtc !== null && value.lastError === null : value.processedAtUtc === null) &&
    typeof value.recordedAtUtc === 'string' && isIsoUtc(value.recordedAtUtc);
}

function eventFromDedupeTombstone(tombstone: AgentEventDedupeTombstone): AgentEventRecord {
  return deepFreeze({
    schemaVersion: 1,
    eventId: tombstone.eventId,
    dedupeKey: tombstone.dedupeKey,
    eventType: tombstone.eventType,
    source: tombstone.source,
    sourceEventId: tombstone.sourceEventId,
    eventTimeUtc: tombstone.eventTimeUtc,
    observedAtUtc: tombstone.observedAtUtc,
    ingestedAtUtc: tombstone.ingestedAtUtc,
    symbols: [],
    sectors: [],
    sourceUrl: null,
    payload: {},
    status: tombstone.status,
    attemptCount: tombstone.attemptCount,
    lastError: tombstone.lastError,
    processedAtUtc: tombstone.processedAtUtc,
    leaseOwner: null,
    leaseExpiresAtUtc: null,
    nextAttemptAtUtc: null,
  });
}

function isStoreDocument(value: unknown): value is AgentEventStoreDocument {
  if (!isRecord(value) || !Array.isArray(value.events)) return false;
  const tombstones = value.dedupeTombstones ?? [];
  if (!Array.isArray(tombstones)) return false;
  if (tombstones.length > AGENT_EVENT_STORE_MAX_DEDUPE_TOMBSTONES) return false;
  if (value.events.length > AGENT_EVENT_STORE_MAX_EVENTS) return false;
  if (!value.events.every(isAgentEventRecord) || !tombstones.every(isAgentEventDedupeTombstone)) return false;

  // An event may move from the active queue to the tombstone index, but it
  // must never exist in both places. Check identity across the entire document.
  const allEventIds = [...value.events.map((event) => event.eventId), ...tombstones.map((item) => item.eventId)];
  const allDedupeKeys = [...value.events.map((event) => event.dedupeKey), ...tombstones.map((item) => item.dedupeKey)];
  if (new Set(allEventIds).size !== allEventIds.length) return false;
  if (new Set(allDedupeKeys).size !== allDedupeKeys.length) return false;

  return value.schemaVersion === 1 &&
    Number.isInteger(value.revision) && Number(value.revision) >= 0 &&
    typeof value.updatedAtUtc === 'string' && isIsoUtc(value.updatedAtUtc);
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
  return { schemaVersion: 1, revision: 0, updatedAtUtc: now, events: [], dedupeTombstones: [] };
}

export interface AgentEventStoreOptions {
  storePath?: string;
  now?: () => Date;
  maxEvents?: number;
  maxDedupeTombstones?: number;
}

export function createAgentEventStore(options: AgentEventStoreOptions = {}) {
  const storePath = options.storePath ?? AGENT_EVENT_STORE_PATH;
  const now = options.now ?? (() => new Date());
  const maxEvents = options.maxEvents ?? AGENT_EVENT_STORE_MAX_EVENTS;
  const maxDedupeTombstones = options.maxDedupeTombstones ?? AGENT_EVENT_STORE_MAX_DEDUPE_TOMBSTONES;
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > AGENT_EVENT_STORE_MAX_EVENTS) {
    throw new Error(`maxEvents must be between 1 and ${AGENT_EVENT_STORE_MAX_EVENTS}`);
  }
  if (!Number.isInteger(maxDedupeTombstones) || maxDedupeTombstones < 1 || maxDedupeTombstones > AGENT_EVENT_STORE_MAX_DEDUPE_TOMBSTONES) {
    throw new Error(`maxDedupeTombstones must be between 1 and ${AGENT_EVENT_STORE_MAX_DEDUPE_TOMBSTONES}`);
  }

  function readStore(): AgentEventStoreDocument {
    const fallback = createEmptyStore(now().toISOString());
    const store = readJsonSafe(storePath, fallback, {
      validate: isStoreDocument,
      throwOnCorruptWithoutBackup: true,
    });
    return { ...store, dedupeTombstones: store.dedupeTombstones ?? [] };
  }

  return {
    async ingest(input: AgentEventInput): Promise<AgentEventIngestResult> {
      validateInput(input);
      return withFileLock(storePath, () => {
        const store = readStore();
        const normalizedSourceEventId = input.sourceEventId.trim();
        const dedupeKey = `${input.source}:${normalizedSourceEventId}`;
        const incomingHash = immutableContentHash({
          ...input,
          sourceEventId: normalizedSourceEventId,
          symbols: input.symbols ?? [],
          sectors: input.sectors ?? [],
          sourceUrl: input.sourceUrl ?? null,
        });
        const existing = store.events.find((event) => event.dedupeKey === dedupeKey);
        if (existing) {
          if (immutableContentHash(existing) !== incomingHash) {
            throw new Error('AGENT_EVENT_SOURCE_ID_CONFLICT');
          }
          return { accepted: true as const, duplicate: true as const, event: existing, revision: store.revision };
        }
        const tombstone = store.dedupeTombstones?.find((item) => item.dedupeKey === dedupeKey);
        if (tombstone) {
          if (tombstone.contentHash !== incomingHash) throw new Error('AGENT_EVENT_SOURCE_ID_CONFLICT');
          return { accepted: true as const, duplicate: true as const, event: eventFromDedupeTombstone(tombstone), revision: store.revision, evictedTombstone: true as const };
        }
        if (store.events.length >= maxEvents) {
          const removable = store.events.findIndex((event) => event.status === 'PROCESSED' || event.status === 'FAILED');
          if (removable < 0) throw new Error('Agent event store is full; pending events will not be discarded');
          const evicted = store.events[removable]!;
          if ((store.dedupeTombstones ?? []).length >= maxDedupeTombstones) {
            throw new Error('AGENT_EVENT_DEDUPE_INDEX_FULL; terminal event will not be evicted');
          }
          store.dedupeTombstones ??= [];
          store.dedupeTombstones.push({
            eventId: evicted.eventId,
            dedupeKey: evicted.dedupeKey,
            contentHash: immutableContentHash(evicted),
            eventType: evicted.eventType,
            source: evicted.source,
            sourceEventId: evicted.sourceEventId,
            eventTimeUtc: evicted.eventTimeUtc,
            observedAtUtc: evicted.observedAtUtc,
            ingestedAtUtc: evicted.ingestedAtUtc,
            status: evicted.status as 'PROCESSED' | 'FAILED',
            attemptCount: evicted.attemptCount,
            lastError: evicted.lastError,
            processedAtUtc: evicted.processedAtUtc,
            recordedAtUtc: now().toISOString(),
          });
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
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return { accepted: true as const, duplicate: false as const, event, revision: store.revision };
      });
    },

    async listPending(limit = 100): Promise<AgentEventRecord[]> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Pending event limit must be between 1 and 1000');
      return withFileLock(storePath, () => readStore().events
        .filter((event) => event.status === 'PENDING')
        .slice(0, limit)
        .map((event) => structuredClone(event)));
    },

    async claimPending(
      workerId: string,
      options: { limit?: number; leaseMs?: number; maxAttempts?: number; retryBaseMs?: number } = {}
    ): Promise<AgentEventRecord[]> {
      if (!/^[A-Za-z0-9._-]{2,80}$/.test(workerId)) throw new Error('Invalid worker id');
      const limit = options.limit ?? 20;
      const leaseMs = options.leaseMs ?? 60_000;
      const maxAttempts = options.maxAttempts ?? 5;
      const retryBaseMs = options.retryBaseMs ?? 30_000;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Claim limit must be between 1 and 100');
      if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) throw new Error('Lease duration must be between 1 second and 1 hour');
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new Error('maxAttempts must be between 1 and 20');
      if (!Number.isInteger(retryBaseMs) || retryBaseMs < 1_000 || retryBaseMs > 60 * 60_000) throw new Error('Retry base must be between 1 second and 1 hour');

      return withFileLock(storePath, () => {
        const store = readStore();
        const claimedAt = now();
        const claimedAtUtc = claimedAt.toISOString();
        let changed = false;

        for (const event of store.events) {
          if (event.status === 'PROCESSING' && event.leaseExpiresAtUtc !== null && Date.parse(event.leaseExpiresAtUtc) <= claimedAt.getTime()) {
            event.status = event.attemptCount >= maxAttempts ? 'FAILED' : 'PENDING';
            event.lastError = 'Worker lease expired; event recovered for retry';
            event.leaseOwner = null;
            event.leaseExpiresAtUtc = null;
            const exponent = Math.max(0, Math.min(10, event.attemptCount - 1));
            const retryDelayMs = Math.min(15 * 60_000, retryBaseMs * (2 ** exponent));
            event.nextAttemptAtUtc = event.status === 'PENDING'
              ? new Date(claimedAt.getTime() + retryDelayMs).toISOString()
              : null;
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
          claimed.push(structuredClone(event));
          changed = true;
        }

        if (changed) {
          store.revision += 1;
          store.updatedAtUtc = claimedAtUtc;
          atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        }
        return claimed;
      });
    },

    async renewLease(eventId: string, workerId: string, leaseMs = 60_000): Promise<boolean> {
      if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) {
        throw new Error('Lease duration must be between 1 second and 1 hour');
      }
      return withFileLock(storePath, () => {
        const store = readStore();
        const event = store.events.find((item) => item.eventId === eventId);
        const renewedAt = now();
        if (!event || event.status !== 'PROCESSING' || event.leaseOwner !== workerId ||
          event.leaseExpiresAtUtc === null || Date.parse(event.leaseExpiresAtUtc) <= renewedAt.getTime()) return false;
        event.leaseExpiresAtUtc = new Date(renewedAt.getTime() + leaseMs).toISOString();
        store.revision += 1;
        store.updatedAtUtc = renewedAt.toISOString();
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return true;
      });
    },

    async acknowledge(eventId: string, workerId: string): Promise<boolean> {
      return withFileLock(storePath, () => {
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
      return withFileLock(storePath, () => {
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
        atomicWriteJsonSync(storePath, store, { pretty: true, preserveBackup: true, validate: isStoreDocument });
        return true;
      });
    },

    async getStats(): Promise<{ revision: number; total: number; dedupeTombstones: number; pending: number; processing: number; processed: number; failed: number }> {
      return withFileLock(storePath, () => {
        const store = readStore();
        return {
          revision: store.revision,
          total: store.events.length,
          dedupeTombstones: store.dedupeTombstones?.length ?? 0,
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
