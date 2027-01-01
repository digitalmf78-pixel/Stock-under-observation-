import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { canonicalJsonHash } from './canonicalJson.ts';
import { db, isTransientDbError, withTransientDbRetry } from './index.ts';
import {
  aimiEvents,
  brainBriefs,
  casebookEntries,
  forecastLedger,
  users,
  workerCheckpoints,
} from './schema.ts';
import type { AgentEventRecord } from '../../server/agentEventStore.ts';
import type { AgentEventCaseRecord } from '../../server/agentEventCasebook.ts';
import type { AgentForecastLedgerEvent } from '../../server/agentForecastLedger.ts';

const DB_ERROR_MESSAGE = 'Database query failed. Please try again later.';

function safeErrorSummary(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown })?.cause;
    const causeMsg =
      cause instanceof Error
        ? cause.message
        : cause && typeof cause === 'object' && 'message' in cause
          ? String((cause as { message: unknown }).message)
          : cause
            ? String(cause)
            : '';
    if (causeMsg && causeMsg.trim().length > 0) {
      return causeMsg.trim().slice(0, 300);
    }
    const firstLine = error.message.split('\n')[0]?.trim();
    if (firstLine && !firstLine.startsWith('Failed query:')) {
      return firstLine.slice(0, 200);
    }
    const code = (error as { code?: string }).code;
    const detail = (error as { detail?: string }).detail;
    if (detail) return `Query failed: ${detail}`.slice(0, 200);
    if (code) return `Database error (code: ${code})`;
    return 'Database query execution failed';
  }
  return 'Unknown database error';
}

function toIstDateFromUtc(utcIso: string | null | undefined): string {
  const parsed = utcIso ? Date.parse(utcIso) : NaN;
  const ms = Number.isFinite(parsed) ? parsed : Date.now();
  return new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
}

function parseOptionalTimestamp(utcIso: string | null | undefined): Date | null {
  if (!utcIso) return null;
  const ms = Date.parse(utcIso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const result = await withTransientDbRetry(() =>
      db
        .insert(users)
        .values({ uid, email, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: users.uid,
          set: { email, updatedAt: new Date() },
        })
        .returning(),
    );
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function appendAimiEvent(input: {
  eventKey: string;
  eventType: string;
  symbol?: string | null;
  asOfDate: string;
  source: string;
  severity?: string;
  payloadJson?: Record<string, unknown>;
  createdByUserId: number;
}) {
  try {
    const rows = await db
      .insert(aimiEvents)
      .values({
        eventKey: input.eventKey,
        eventType: input.eventType,
        symbol: input.symbol ? input.symbol.toUpperCase() : null,
        asOfDate: input.asOfDate,
        source: input.source,
        severity: input.severity ?? 'INFO',
        payloadJson: input.payloadJson ?? {},
        createdByUserId: input.createdByUserId,
        updatedAt: new Date(),
      })
      .onConflictDoNothing({ target: aimiEvents.eventKey })
      .returning();
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database aimi_events insert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listAimiEvents(params: {
  symbol?: string;
  asOfDate?: string;
  limit?: number;
}) {
  try {
    const conditions: SQL[] = [];
    if (params.symbol) conditions.push(eq(aimiEvents.symbol, params.symbol.toUpperCase()));
    if (params.asOfDate) conditions.push(lte(aimiEvents.asOfDate, params.asOfDate));
    const safeLimit = Math.min(200, Math.max(1, params.limit ?? 50));

    return await db
      .select()
      .from(aimiEvents)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(aimiEvents.asOfDate), desc(aimiEvents.id))
      .limit(safeLimit);
  } catch (error) {
    console.error('Database aimi_events query failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertAgentEventRecords(
  records: ReadonlyArray<AgentEventRecord>,
): Promise<number> {
  if (records.length === 0) return 0;
  try {
    const deduped = new Map<string, AgentEventRecord>();
    for (const record of records) {
      deduped.set(record.dedupeKey, record);
    }
    const items = Array.from(deduped.values());
    const now = new Date();
    const CHUNK_SIZE = 100;
    let written = 0;

    const upsertBatch = async (batch: AgentEventRecord[]) => {
      await withTransientDbRetry(() =>
        db
          .insert(aimiEvents)
        .values(
          batch.map((record) => ({
            eventKey: record.dedupeKey,
            eventId: record.eventId,
            eventType: record.eventType,
            symbol: record.symbols[0] ? record.symbols[0].toUpperCase() : null,
            asOfDate: toIstDateFromUtc(record.eventTimeUtc),
            source: record.source,
            sourceEventId: record.sourceEventId,
            eventTimeUtc: record.eventTimeUtc,
            observedAtUtc: record.observedAtUtc,
            ingestedAtUtc: record.ingestedAtUtc,
            symbolsJson: [...record.symbols],
            sectorsJson: [...record.sectors],
            sourceUrl: record.sourceUrl,
            severity:
              typeof record.payload?.severity === 'string'
                ? record.payload.severity.toUpperCase()
                : 'INFO',
            status: record.status,
            attemptCount: record.attemptCount,
            lastError: record.lastError,
            processedAtUtc: record.processedAtUtc,
            leaseOwner: record.leaseOwner,
            leaseExpiresAtUtc: record.leaseExpiresAtUtc,
            nextAttemptAtUtc: record.nextAttemptAtUtc,
            payloadJson: { ...record.payload },
            recordJson: record as unknown as Record<string, unknown>,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: aimiEvents.eventKey,
          set: {
            eventId: sql`excluded.event_id`,
            eventType: sql`excluded.event_type`,
            symbol: sql`excluded.symbol`,
            asOfDate: sql`excluded.as_of_date`,
            source: sql`excluded.source`,
            sourceEventId: sql`excluded.source_event_id`,
            eventTimeUtc: sql`excluded.event_time_utc`,
            observedAtUtc: sql`excluded.observed_at_utc`,
            ingestedAtUtc: sql`excluded.ingested_at_utc`,
            symbolsJson: sql`excluded.symbols_json`,
            sectorsJson: sql`excluded.sectors_json`,
            sourceUrl: sql`excluded.source_url`,
            status: sql`excluded.status`,
            attemptCount: sql`excluded.attempt_count`,
            lastError: sql`excluded.last_error`,
            processedAtUtc: sql`excluded.processed_at_utc`,
            leaseOwner: sql`excluded.lease_owner`,
            leaseExpiresAtUtc: sql`excluded.lease_expires_at_utc`,
            nextAttemptAtUtc: sql`excluded.next_attempt_at_utc`,
            payloadJson: sql`excluded.payload_json`,
            recordJson: sql`excluded.record_json`,
            updatedAt: now,
          },
          setWhere: sql`(
            ${aimiEvents.recordJson} IS NULL
            OR excluded.attempt_count > ${aimiEvents.attemptCount}
            OR (
              excluded.attempt_count = ${aimiEvents.attemptCount}
              AND (
                CASE excluded.status WHEN 'PROCESSED' THEN 3 WHEN 'FAILED' THEN 3 WHEN 'PROCESSING' THEN 2 ELSE 1 END
                > CASE ${aimiEvents.status} WHEN 'PROCESSED' THEN 3 WHEN 'FAILED' THEN 3 WHEN 'PROCESSING' THEN 2 ELSE 1 END
                OR (
                  CASE excluded.status WHEN 'PROCESSED' THEN 3 WHEN 'FAILED' THEN 3 WHEN 'PROCESSING' THEN 2 ELSE 1 END
                  = CASE ${aimiEvents.status} WHEN 'PROCESSED' THEN 3 WHEN 'FAILED' THEN 3 WHEN 'PROCESSING' THEN 2 ELSE 1 END
                  AND COALESCE(excluded.processed_at_utc, '') >= COALESCE(${aimiEvents.processedAtUtc}, '')
                )
              )
            )
          )`,
        }),
      );
    };

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      try {
        await upsertBatch(chunk);
        written += chunk.length;
      } catch (chunkError) {
        if (chunk.length === 1 || isTransientDbError(chunkError)) {
          throw chunkError;
        }
        let chunkItemSuccess = 0;
        let lastItemError: unknown = chunkError;
        for (const item of chunk) {
          try {
            await upsertBatch([item]);
            chunkItemSuccess += 1;
            written += 1;
          } catch (itemErr) {
            lastItemError = itemErr;
            console.warn(`[agentEventStore] Row fallback skipped ${item.dedupeKey}: ${safeErrorSummary(itemErr)}`);
          }
        }
        if (chunkItemSuccess === 0) {
          throw lastItemError;
        }
      }
    }
    return written;
  } catch (error) {
    console.error('Database agent_event_store upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function claimAgentEventRecords(params: {
  workerId: string;
  nowUtc: string;
  leaseMs: number;
  limit: number;
  maxAttempts: number;
}): Promise<{ claimed: AgentEventRecord[]; updated: AgentEventRecord[] }> {
  if (!/^[A-Za-z0-9._-]{2,80}$/.test(params.workerId)) throw new Error('Invalid worker id');
  const nowMs = Date.parse(params.nowUtc);
  if (!Number.isFinite(nowMs) || !Number.isInteger(params.leaseMs) || params.leaseMs < 1_000 ||
      !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100 ||
      !Number.isInteger(params.maxAttempts) || params.maxAttempts < 1 || params.maxAttempts > 20) {
    throw new Error('Invalid atomic event claim parameters');
  }
  const leaseExpiresAtUtc = new Date(nowMs + params.leaseMs).toISOString();
  try {
    return await db.transaction(async (tx) => {
      // PostgreSQL row locks + SKIP LOCKED make the claim exclusive across
      // independent application processes, not merely within one JS process.
      const candidates = await tx
        .select({ id: aimiEvents.id, recordJson: aimiEvents.recordJson })
        .from(aimiEvents)
        .where(and(
          isNotNull(aimiEvents.recordJson),
          or(
          and(
            eq(aimiEvents.status, 'PENDING'),
            or(isNull(aimiEvents.nextAttemptAtUtc), lte(aimiEvents.nextAttemptAtUtc, params.nowUtc)),
          ),
          and(
            eq(aimiEvents.status, 'PROCESSING'),
            lte(aimiEvents.leaseExpiresAtUtc, params.nowUtc),
          ),
          ),
        ))
        .orderBy(asc(aimiEvents.ingestedAtUtc), asc(aimiEvents.id))
        .limit(1000)
        .for('update', { skipLocked: true });

      const claimed: AgentEventRecord[] = [];
      const updated: AgentEventRecord[] = [];
      for (const row of candidates) {
        const raw = row.recordJson;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('Atomic event claim encountered a missing or malformed record snapshot');
        }
        const current = raw as unknown as AgentEventRecord;
        if (current.status === 'PROCESSING' && current.leaseExpiresAtUtc &&
            Date.parse(current.leaseExpiresAtUtc) <= nowMs && current.attemptCount >= params.maxAttempts) {
          const failed: AgentEventRecord = {
            ...current,
            status: 'FAILED',
            lastError: 'Worker lease expired; maximum attempts reached',
            leaseOwner: null,
            leaseExpiresAtUtc: null,
            nextAttemptAtUtc: null,
          };
          await tx.update(aimiEvents).set({
            status: failed.status,
            lastError: failed.lastError,
            leaseOwner: null,
            leaseExpiresAtUtc: null,
            nextAttemptAtUtc: null,
            recordJson: failed as unknown as Record<string, unknown>,
            updatedAt: new Date(nowMs),
          }).where(eq(aimiEvents.id, row.id));
          updated.push(failed);
          continue;
        }
        if (current.status !== 'PENDING' &&
            !(current.status === 'PROCESSING' && current.leaseExpiresAtUtc &&
              Date.parse(current.leaseExpiresAtUtc) <= nowMs)) continue;
        if (claimed.length >= params.limit) break;
        const next: AgentEventRecord = {
          ...current,
          status: 'PROCESSING',
          attemptCount: current.attemptCount + 1,
          leaseOwner: params.workerId,
          leaseExpiresAtUtc,
          nextAttemptAtUtc: null,
          ...(current.status === 'PROCESSING' ? { lastError: 'Worker lease expired; event recovered for retry' } : {}),
        };
        await tx.update(aimiEvents).set({
          status: next.status,
          attemptCount: next.attemptCount,
          lastError: next.lastError,
          leaseOwner: next.leaseOwner,
          leaseExpiresAtUtc: next.leaseExpiresAtUtc,
          nextAttemptAtUtc: null,
          recordJson: next as unknown as Record<string, unknown>,
          updatedAt: new Date(nowMs),
        }).where(eq(aimiEvents.id, row.id));
        claimed.push(next);
        updated.push(next);
      }
      return { claimed, updated };
    });
  } catch (error) {
    console.error('Database atomic agent event claim failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listAgentEventRecords(): Promise<AgentEventRecord[]> {
  try {
    const rows = await withTransientDbRetry(() =>
      db
        .select({ recordJson: aimiEvents.recordJson })
        .from(aimiEvents)
        .where(isNotNull(aimiEvents.recordJson))
        .orderBy(asc(aimiEvents.ingestedAtUtc), asc(aimiEvents.eventId), asc(aimiEvents.id)),
    );
    return rows
      .map((row) => row.recordJson)
      .filter((record): record is Record<string, unknown> => Boolean(record))
      .map((record) => record as unknown as AgentEventRecord);
  } catch (error) {
    console.error('Database agent_event_store list failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertCasebookEntry(input: {
  symbol: string;
  spikeDate: string;
  rvol?: number | null;
  deliveryPct?: number | null;
  sectorRank?: string | null;
  catalystTag?: string | null;
  catalystVerified?: boolean;
  preSpikeEmaStructure?: string | null;
  forwardOutcome5dPct?: number | null;
  maxAdverseExcursionPct?: number | null;
  forwardOutcomeMaturityDate?: string | null;
  sampleFlag?: string;
  lowSample?: boolean;
  metadataJson?: Record<string, unknown>;
  createdByUserId: number;
}) {
  try {
    const symbol = input.symbol.toUpperCase();
    const caseKey = `${symbol}|${input.spikeDate}`;
    const rows = await db
      .insert(casebookEntries)
      .values({
        caseKey,
        symbol,
        spikeDate: input.spikeDate,
        rvol: input.rvol ?? null,
        deliveryPct: input.deliveryPct ?? null,
        sectorRank: input.sectorRank ?? null,
        catalystTag: input.catalystTag ?? null,
        catalystVerified: Boolean(input.catalystVerified),
        preSpikeEmaStructure: input.preSpikeEmaStructure ?? null,
        forwardOutcome5dPct: input.forwardOutcome5dPct ?? null,
        maxAdverseExcursionPct: input.maxAdverseExcursionPct ?? null,
        forwardOutcomeMaturityDate: input.forwardOutcomeMaturityDate ?? null,
        sampleFlag: input.sampleFlag === 'OK' ? 'OK' : 'LOW_SAMPLE',
        lowSample: input.lowSample ?? true,
        metadataJson: input.metadataJson ?? {},
        createdByUserId: input.createdByUserId,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: casebookEntries.caseKey,
        set: {
          rvol: input.rvol ?? null,
          deliveryPct: input.deliveryPct ?? null,
          sectorRank: input.sectorRank ?? null,
          catalystTag: input.catalystTag ?? null,
          catalystVerified: Boolean(input.catalystVerified),
          preSpikeEmaStructure: input.preSpikeEmaStructure ?? null,
          forwardOutcome5dPct: input.forwardOutcome5dPct ?? null,
          maxAdverseExcursionPct: input.maxAdverseExcursionPct ?? null,
          forwardOutcomeMaturityDate: input.forwardOutcomeMaturityDate ?? null,
          sampleFlag: input.sampleFlag === 'OK' ? 'OK' : 'LOW_SAMPLE',
          lowSample: input.lowSample ?? true,
          metadataJson: input.metadataJson ?? {},
          updatedAt: new Date(),
        },
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database casebook_entries upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listCasebookEntries(params: {
  symbol?: string;
  cutoffDate?: string;
  limit?: number;
}) {
  try {
    const conditions: SQL[] = [];
    if (params.symbol) conditions.push(eq(casebookEntries.symbol, params.symbol.toUpperCase()));
    if (params.cutoffDate) conditions.push(lte(casebookEntries.spikeDate, params.cutoffDate));
    const safeLimit = Math.min(400, Math.max(1, params.limit ?? 100));

    return await db
      .select()
      .from(casebookEntries)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(casebookEntries.spikeDate), desc(casebookEntries.id))
      .limit(safeLimit);
  } catch (error) {
    console.error('Database casebook_entries query failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertAgentCaseRecords(
  records: ReadonlyArray<AgentEventCaseRecord>,
): Promise<number> {
  if (records.length === 0) return 0;
  try {
    const deduped = new Map<string, AgentEventCaseRecord>();
    for (const record of records) {
      deduped.set(record.caseId, record);
    }
    const items = Array.from(deduped.values());
    const now = new Date();
    const CHUNK_SIZE = 50;
    let written = 0;

    const upsertBatch = async (batch: AgentEventCaseRecord[]) => {
      await withTransientDbRetry(() =>
        db
          .insert(casebookEntries)
        .values(
          batch.map((record) => ({
            caseKey: record.caseId,
            caseId: record.caseId,
            scopeType: record.scopeType,
            scopeKey: record.scopeKey,
            anchorEventId: record.anchorEventId,
            symbol:
              record.scopeType === 'SYMBOL'
                ? record.scopeKey
                : (record.symbols[0]?.toUpperCase() ?? record.scopeKey),
            spikeDate: toIstDateFromUtc(record.firstEventTimeUtc),
            catalystTag: record.evidence[0]?.eventCategory ?? record.evidence[0]?.eventType ?? null,
            catalystVerified: record.evidence.some(
              (ev) =>
                ev.sourceVerification === 'OFFICIAL_PRIMARY' ||
                ev.sourceVerification === 'INDEPENDENT_CORROBORATED',
            ),
            evidenceCount: record.evidence.length,
            firstEventTimeUtc: record.firstEventTimeUtc,
            lastEventTimeUtc: record.lastEventTimeUtc,
            lastObservedAtUtc: record.lastObservedAtUtc,
            sourceUpdatedAtUtc: record.updatedAtUtc,
            metadataJson: {
              scopeType: record.scopeType,
              scopeKey: record.scopeKey,
              assessmentStatus: record.assessmentStatus,
              causalStatus: record.causalStatus,
            },
            recordJson: record as unknown as Record<string, unknown>,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: casebookEntries.caseKey,
          set: {
            caseId: sql`excluded.case_id`,
            scopeType: sql`excluded.scope_type`,
            scopeKey: sql`excluded.scope_key`,
            anchorEventId: sql`excluded.anchor_event_id`,
            symbol: sql`excluded.symbol`,
            spikeDate: sql`excluded.spike_date`,
            catalystTag: sql`excluded.catalyst_tag`,
            catalystVerified: sql`excluded.catalyst_verified`,
            evidenceCount: sql`excluded.evidence_count`,
            firstEventTimeUtc: sql`excluded.first_event_time_utc`,
            lastEventTimeUtc: sql`excluded.last_event_time_utc`,
            lastObservedAtUtc: sql`excluded.last_observed_at_utc`,
            sourceUpdatedAtUtc: sql`excluded.source_updated_at_utc`,
            metadataJson: sql`excluded.metadata_json`,
            recordJson: sql`excluded.record_json`,
            updatedAt: now,
          },
          setWhere: sql`(
            ${casebookEntries.recordJson} IS NULL
            OR excluded.evidence_count > ${casebookEntries.evidenceCount}
            OR (
              excluded.evidence_count = ${casebookEntries.evidenceCount}
              AND COALESCE(excluded.source_updated_at_utc, '') >= COALESCE(${casebookEntries.sourceUpdatedAtUtc}, '')
            )
          )`,
        }),
      );
    };

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      try {
        await upsertBatch(chunk);
        written += chunk.length;
      } catch (chunkError) {
        if (chunk.length === 1 || isTransientDbError(chunkError)) {
          throw chunkError;
        }
        let chunkItemSuccess = 0;
        let lastItemError: unknown = chunkError;
        for (const item of chunk) {
          try {
            await upsertBatch([item]);
            chunkItemSuccess += 1;
            written += 1;
          } catch (itemErr) {
            lastItemError = itemErr;
            console.warn(`[agentEventCasebook] Row fallback skipped ${item.caseId}: ${safeErrorSummary(itemErr)}`);
          }
        }
        if (chunkItemSuccess === 0) {
          throw lastItemError;
        }
      }
    }
    return written;
  } catch (error) {
    console.error('Database agent_event_casebook upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listAgentCaseRecords(): Promise<AgentEventCaseRecord[]> {
  try {
    const rows = await withTransientDbRetry(() =>
      db
        .select({ recordJson: casebookEntries.recordJson })
        .from(casebookEntries)
        .where(and(isNotNull(casebookEntries.recordJson), isNotNull(casebookEntries.scopeType)))
        .orderBy(
          asc(casebookEntries.firstEventTimeUtc),
          asc(casebookEntries.caseId),
          asc(casebookEntries.id),
        ),
    );
    return rows
      .map((row) => row.recordJson)
      .filter((record): record is Record<string, unknown> => Boolean(record))
      .map((record) => record as unknown as AgentEventCaseRecord);
  } catch (error) {
    console.error('Database agent_event_casebook list failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function recordForecastEntry(input: {
  forecastKey: string;
  symbol: string;
  asOfDate: string;
  horizonDays?: number;
  modelVersion: string;
  thesis: string;
  confidencePct?: number | null;
  payloadJson?: Record<string, unknown>;
  createdByUserId: number;
}) {
  try {
    const rows = await db
      .insert(forecastLedger)
      .values({
        forecastKey: input.forecastKey,
        symbol: input.symbol.toUpperCase(),
        asOfDate: input.asOfDate,
        horizonDays: input.horizonDays ?? 5,
        modelVersion: input.modelVersion,
        thesis: input.thesis,
        confidencePct: input.confidencePct ?? null,
        payloadJson: input.payloadJson ?? {},
        createdByUserId: input.createdByUserId,
        updatedAt: new Date(),
      })
      .onConflictDoNothing({ target: forecastLedger.forecastKey })
      .returning();
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database forecast_ledger insert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listForecastLedgerEntries(params: {
  symbol?: string;
  status?: string;
  limit?: number;
}) {
  try {
    const conditions: SQL[] = [];
    if (params.symbol) conditions.push(eq(forecastLedger.symbol, params.symbol.toUpperCase()));
    if (params.status) conditions.push(eq(forecastLedger.status, params.status.toUpperCase()));
    const safeLimit = Math.min(200, Math.max(1, params.limit ?? 50));

    return await db
      .select()
      .from(forecastLedger)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(forecastLedger.asOfDate), desc(forecastLedger.id))
      .limit(safeLimit);
  } catch (error) {
    console.error('Database forecast_ledger query failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

function stableForecastEventHash(value: unknown): string {
  return canonicalJsonHash(value);
}

function forecastLifecyclePayloadHash(event: AgentForecastLedgerEvent): string {
  if (event.eventType === 'ISSUED') return stableForecastEventHash(event.issue);
  if (event.eventType === 'RESOLVED') {
    const resolution = event.resolution!;
    return stableForecastEventHash({ ...resolution, resolvedAtUtc: null });
  }
  if (event.eventType === 'INVALIDATED') return stableForecastEventHash(event.reason);
  return stableForecastEventHash(event.supersededByForecastId);
}

/**
 * Pure append-only merge for a single forecast's immutable event history.
 * Rejects mutated payloads for an existing recordId and conflicting second terminal events.
 */
export function mergeImmutableForecastEvents(
  existingEvents: ReadonlyArray<AgentForecastLedgerEvent>,
  incomingEvents: ReadonlyArray<AgentForecastLedgerEvent>,
): { merged: AgentForecastLedgerEvent[]; addedCount: number } {
  const mergedMap = new Map<string, AgentForecastLedgerEvent>();
  let existingTerminal: AgentForecastLedgerEvent | null = null;

  for (const prev of existingEvents) {
    if (!prev || typeof prev.recordId !== 'string') continue;
    mergedMap.set(prev.recordId, prev);
    if (prev.eventType !== 'ISSUED') existingTerminal = prev;
  }

  let addedCount = 0;
  for (const next of incomingEvents) {
    if (!next || typeof next.recordId !== 'string') continue;
    const prior = mergedMap.get(next.recordId);
    if (prior) {
      if (forecastLifecyclePayloadHash(prior) !== forecastLifecyclePayloadHash(next)) {
        throw new Error('FORECAST_LEDGER_EVENT_CONFLICT');
      }
      continue;
    }
    if (next.eventType !== 'ISSUED' && existingTerminal && existingTerminal.recordId !== next.recordId) {
      throw new Error('FORECAST_ALREADY_TERMINAL');
    }
    mergedMap.set(next.recordId, next);
    if (next.eventType !== 'ISSUED') existingTerminal = next;
    addedCount += 1;
  }

  const merged = Array.from(mergedMap.values()).sort(
    (a, b) =>
      a.recordedAtUtc.localeCompare(b.recordedAtUtc) ||
      (a.eventType === 'ISSUED' ? -1 : 1) - (b.eventType === 'ISSUED' ? -1 : 1) ||
      a.recordId.localeCompare(b.recordId),
  );
  return { merged, addedCount };
}

export async function upsertAgentForecastLedgerEvents(
  events: ReadonlyArray<AgentForecastLedgerEvent>,
): Promise<number> {
  if (events.length === 0) return 0;
  try {
    const byForecast = new Map<string, AgentForecastLedgerEvent[]>();
    for (const event of events) {
      const list = byForecast.get(event.forecastId) ?? [];
      list.push(event);
      byForecast.set(event.forecastId, list);
    }

    const forecastIds = Array.from(byForecast.keys()).sort();
    const now = new Date();

    return await withTransientDbRetry(() =>
      db.transaction(async (tx) => {
      const existingRows =
        forecastIds.length > 0
          ? await tx
              .select({
                forecastKey: forecastLedger.forecastKey,
                eventsJson: forecastLedger.eventsJson,
              })
              .from(forecastLedger)
              .where(inArray(forecastLedger.forecastKey, forecastIds))
              .for('update')
          : [];
      const existingByForecast = new Map<string, AgentForecastLedgerEvent[]>();
      for (const row of existingRows) {
        if (Array.isArray(row.eventsJson)) {
          existingByForecast.set(
            row.forecastKey,
            row.eventsJson as unknown as AgentForecastLedgerEvent[],
          );
        }
      }

      const rowsToUpsert: Array<typeof forecastLedger.$inferInsert> = [];
      let unchangedCount = 0;
      for (const [forecastId, incomingEvents] of byForecast.entries()) {
        const existingEvents = existingByForecast.get(forecastId) ?? [];
        const { merged, addedCount } = mergeImmutableForecastEvents(existingEvents, incomingEvents);

        const issued = merged.find((ev) => ev.eventType === 'ISSUED' && ev.issue);
        const terminal = merged.find((ev) => ev.eventType !== 'ISSUED');
        if (!issued?.issue) continue;
        if (existingEvents.length > 0 && addedCount === 0) {
          unchangedCount += 1;
          continue;
        }

        const issue = issued.issue;
        const resolution = terminal?.eventType === 'RESOLVED' ? terminal.resolution : undefined;
        const status = terminal?.eventType ?? 'ISSUED';
        rowsToUpsert.push({
          forecastKey: forecastId,
          forecastId,
          symbol: issue.symbol.toUpperCase(),
          asOfDate: issue.asOfSessionDate,
          horizonDays: issue.horizon,
          modelId: issue.modelId,
          modelVersion: issue.modelVersion,
          thesis: `${issue.target} (${issue.modelId} ${issue.modelVersion}, h=${issue.horizon})`,
          confidencePct: issue.pPositivePct,
          status,
          outcomePct: resolution ? resolution.outcome : null,
          maturityDate: resolution ? resolution.exitSessionDate : null,
          evaluatedAt: resolution ? parseOptionalTimestamp(resolution.resolvedAtUtc) : null,
          issuedAtUtc: issue.issuedAtUtc,
          baselineClose: issue.baselineClose,
          sampleQuality: issue.sampleQuality,
          issueRecordId: issued.recordId,
          terminalRecordId: terminal?.recordId ?? null,
          terminalRecordedAtUtc: terminal?.recordedAtUtc ?? null,
          payloadJson: {
            schemaVersion: 1,
            forecastId,
            issue,
            resolution: resolution ?? null,
            reason: terminal?.reason ?? null,
            supersededByForecastId: terminal?.supersededByForecastId ?? null,
          },
          eventsJson: merged as unknown as Record<string, unknown>[],
          updatedAt: now,
        });
      }

      const CHUNK_SIZE = 50;
      let written = 0;
      for (let i = 0; i < rowsToUpsert.length; i += CHUNK_SIZE) {
        const chunk = rowsToUpsert.slice(i, i + CHUNK_SIZE);
        await tx
          .insert(forecastLedger)
          .values(chunk)
          .onConflictDoUpdate({
            target: forecastLedger.forecastKey,
            set: {
              forecastId: sql`excluded.forecast_id`,
              symbol: sql`excluded.symbol`,
              asOfDate: sql`excluded.as_of_date`,
              horizonDays: sql`excluded.horizon_days`,
              modelId: sql`excluded.model_id`,
              modelVersion: sql`excluded.model_version`,
              thesis: sql`excluded.thesis`,
              confidencePct: sql`excluded.confidence_pct`,
              status: sql`excluded.status`,
              outcomePct: sql`excluded.outcome_pct`,
              maturityDate: sql`excluded.maturity_date`,
              evaluatedAt: sql`excluded.evaluated_at`,
              issuedAtUtc: sql`excluded.issued_at_utc`,
              baselineClose: sql`excluded.baseline_close`,
              sampleQuality: sql`excluded.sample_quality`,
              issueRecordId: sql`excluded.issue_record_id`,
              terminalRecordId: sql`excluded.terminal_record_id`,
              terminalRecordedAtUtc: sql`excluded.terminal_recorded_at_utc`,
              payloadJson: sql`excluded.payload_json`,
              eventsJson: sql`excluded.events_json`,
              updatedAt: now,
            },
            setWhere: sql`jsonb_array_length(excluded.events_json) > jsonb_array_length(${forecastLedger.eventsJson})`,
          });
        written += chunk.length;
      }
      return written + unchangedCount;
    }),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'FORECAST_LEDGER_EVENT_CONFLICT' ||
        error.message === 'FORECAST_ALREADY_TERMINAL')
    ) {
      throw error;
    }
    console.error('Database agent_forecast_ledger upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export function dedupeForecastLedgerEventRows(
  rows: ReadonlyArray<{ eventsJson: unknown }>,
): AgentForecastLedgerEvent[] {
  const byRecordId = new Map<string, AgentForecastLedgerEvent>();
  for (const row of rows) {
    if (!Array.isArray(row.eventsJson)) continue;
    for (const rawEvent of row.eventsJson) {
      const event = rawEvent as unknown as AgentForecastLedgerEvent;
      if (!event || typeof event.recordId !== 'string') continue;
      const prior = byRecordId.get(event.recordId);
      if (prior) {
        if (forecastLifecyclePayloadHash(prior) !== forecastLifecyclePayloadHash(event)) {
          throw new Error('FORECAST_LEDGER_EVENT_CONFLICT');
        }
        continue;
      }
      byRecordId.set(event.recordId, event);
    }
  }

  return Array.from(byRecordId.values()).sort(
    (a, b) =>
      a.recordedAtUtc.localeCompare(b.recordedAtUtc) ||
      (a.eventType === 'ISSUED' ? 0 : 1) - (b.eventType === 'ISSUED' ? 0 : 1) ||
      a.recordId.localeCompare(b.recordId),
  );
}

export async function listAgentForecastLedgerEvents(): Promise<AgentForecastLedgerEvent[]> {
  try {
    const rows = await withTransientDbRetry(() =>
      db
        .select({ eventsJson: forecastLedger.eventsJson })
        .from(forecastLedger)
        .where(sql`jsonb_array_length(${forecastLedger.eventsJson}) > 0`),
    );

    return dedupeForecastLedgerEventRows(rows);
  } catch (error) {
    if (error instanceof Error && error.message === 'FORECAST_LEDGER_EVENT_CONFLICT') {
      throw error;
    }
    console.error('Database agent_forecast_ledger list failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertWorkerCheckpoint(input: {
  workerName: string;
  stateVersion?: number;
  lastRunId?: string | null;
  lastSessionDate?: string | null;
  lastStatus: string;
  cursorJson?: Record<string, unknown>;
  lastError?: string | null;
  lastStartedAt?: Date | null;
  lastCompletedAt?: Date | null;
}) {
  try {
    const now = new Date();
    const rows = await withTransientDbRetry(() =>
      db
        .insert(workerCheckpoints)
        .values({
          workerName: input.workerName,
          stateVersion: input.stateVersion ?? 1,
          lastRunId: input.lastRunId ?? null,
          lastSessionDate: input.lastSessionDate ?? null,
          lastStatus: input.lastStatus,
          cursorJson: input.cursorJson ?? {},
          lastError: input.lastError ?? null,
          lastStartedAt: input.lastStartedAt ?? null,
          lastCompletedAt: input.lastCompletedAt ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: workerCheckpoints.workerName,
          set: {
            stateVersion: input.stateVersion ?? 1,
            lastRunId: input.lastRunId ?? null,
            lastSessionDate: input.lastSessionDate ?? null,
            lastStatus: input.lastStatus,
            cursorJson: input.cursorJson ?? {},
            lastError: input.lastError ?? null,
            lastStartedAt: input.lastStartedAt ?? null,
            lastCompletedAt: input.lastCompletedAt ?? null,
            updatedAt: now,
          },
          setWhere: sql`(
          excluded.state_version > ${workerCheckpoints.stateVersion}
          OR (
            excluded.state_version = ${workerCheckpoints.stateVersion}
            AND (
              ${workerCheckpoints.lastCompletedAt} IS NULL
              OR (
                excluded.last_completed_at IS NOT NULL
                AND excluded.last_completed_at >= ${workerCheckpoints.lastCompletedAt}
              )
            )
          )
        )`,
        })
        .returning(),
    );
    return rows[0];
  } catch (error) {
    console.error('Database worker_checkpoints upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function readWorkerCheckpointState<T extends Record<string, unknown>>(
  workerName: string,
): Promise<T | null> {
  try {
    const rows = await withTransientDbRetry(() =>
      db
        .select({ cursorJson: workerCheckpoints.cursorJson })
        .from(workerCheckpoints)
        .where(eq(workerCheckpoints.workerName, workerName))
        .limit(1),
    );
    const cursor = rows[0]?.cursorJson;
    if (!cursor || typeof cursor !== 'object' || Object.keys(cursor).length === 0) {
      return null;
    }
    return cursor as T;
  } catch (error) {
    console.error('Database worker_checkpoints read failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listWorkerCheckpoints() {
  try {
    return await withTransientDbRetry(() =>
      db
        .select()
        .from(workerCheckpoints)
        .orderBy(workerCheckpoints.workerName),
    );
  } catch (error) {
    console.error('Database worker_checkpoints query failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertBrainBriefRecord(
  briefKey: string,
  brief: {
    schemaVersion?: number;
    lastProcessedSessionDate: string | null;
    lastUpdatedUtc: string;
    marketRegime: string;
    synthesisMode: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const now = new Date();
    await withTransientDbRetry(() =>
      db
        .insert(brainBriefs)
        .values({
          briefKey,
          schemaVersion: brief.schemaVersion ?? 1,
          lastProcessedSessionDate: brief.lastProcessedSessionDate,
          lastUpdatedUtc: brief.lastUpdatedUtc,
          marketRegime: brief.marketRegime,
          synthesisMode: brief.synthesisMode,
          payloadJson: brief.payload,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: brainBriefs.briefKey,
          set: {
            schemaVersion: brief.schemaVersion ?? 1,
            lastProcessedSessionDate: brief.lastProcessedSessionDate,
            lastUpdatedUtc: brief.lastUpdatedUtc,
            marketRegime: brief.marketRegime,
            synthesisMode: brief.synthesisMode,
            payloadJson: brief.payload,
            updatedAt: now,
          },
          setWhere: sql`(
          (
            excluded.last_processed_session_date IS NOT NULL
            AND (
              ${brainBriefs.lastProcessedSessionDate} IS NULL
              OR excluded.last_processed_session_date > ${brainBriefs.lastProcessedSessionDate}
            )
          )
          OR (
            COALESCE(excluded.last_processed_session_date, '') = COALESCE(${brainBriefs.lastProcessedSessionDate}, '')
            AND excluded.last_updated_utc >= ${brainBriefs.lastUpdatedUtc}
          )
        )`,
        }),
    );
  } catch (error) {
    console.error('Database brain_briefs upsert failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function readBrainBriefRecord(
  briefKey = 'latest',
): Promise<Record<string, unknown> | null> {
  try {
    const rows = await withTransientDbRetry(() =>
      db
        .select({ payloadJson: brainBriefs.payloadJson })
        .from(brainBriefs)
        .where(eq(brainBriefs.briefKey, briefKey))
        .limit(1),
    );
    const payload = rows[0]?.payloadJson;
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0) {
      return null;
    }
    return payload;
  } catch (error) {
    console.error('Database brain_briefs read failed:', safeErrorSummary(error));
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}
