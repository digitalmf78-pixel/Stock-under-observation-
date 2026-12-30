import { and, desc, eq, lte, sql, type SQL } from 'drizzle-orm';
import { db } from './index.ts';
import { createCanonicalContentHash, isLegacyAimiEventReplay, maskImmatureCasebookOutcomes } from './aimiStoreSafety.ts';
import {
  aimiEvents,
  casebookEntries,
  forecastLedger,
  users,
  workerCheckpoints,
} from './schema.ts';

const DB_ERROR_MESSAGE = 'Database query failed. Please try again later.';

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          // Firebase tokens may omit email; never erase an existing profile email with an empty claim.
          email: sql`coalesce(nullif(excluded.email, ''), ${users.email})`,
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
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
    const normalized = {
      eventKey: input.eventKey,
      eventType: input.eventType,
      symbol: input.symbol ? input.symbol.toUpperCase() : null,
      asOfDate: input.asOfDate,
      source: input.source,
      severity: input.severity ?? 'INFO',
      payloadJson: input.payloadJson ?? {},
    };
    const contentHash = createCanonicalContentHash(normalized);
    const rows = await db
      .insert(aimiEvents)
      .values({
        ...normalized,
        contentHash,
        createdByUserId: input.createdByUserId,
      })
      .onConflictDoNothing({ target: aimiEvents.eventKey })
      .returning();
    if (rows[0]) return rows[0];

    const existing = await db
      .select({
        eventKey: aimiEvents.eventKey,
        eventType: aimiEvents.eventType,
        symbol: aimiEvents.symbol,
        asOfDate: aimiEvents.asOfDate,
        source: aimiEvents.source,
        severity: aimiEvents.severity,
        payloadJson: aimiEvents.payloadJson,
        contentHash: aimiEvents.contentHash,
      })
      .from(aimiEvents)
      .where(eq(aimiEvents.eventKey, input.eventKey))
      .limit(1);
    if (!existing[0]) throw new Error('AIMI_EVENT_KEY_CONFLICT');
    const legacyEquivalent = !existing[0].contentHash && isLegacyAimiEventReplay(existing[0], normalized);
    if (existing[0].contentHash !== contentHash && !legacyEquivalent) {
      throw new Error('AIMI_EVENT_KEY_CONFLICT');
    }
    return null;
  } catch (error) {
    console.error('Database aimi_events insert failed:', error);
    throw new Error(error instanceof Error && error.message === 'AIMI_EVENT_KEY_CONFLICT'
      ? 'AIMI_EVENT_KEY_CONFLICT'
      : DB_ERROR_MESSAGE, { cause: error });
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
    console.error('Database aimi_events query failed:', error);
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
    const now = new Date();
    // Omitted fields are enrichment no-ops. Explicit null clears only ordinary
    // optional evidence; matured outcome fields are write-once once populated.
    const insertValues = {
      caseKey,
      symbol,
      spikeDate: input.spikeDate,
      rvol: input.rvol ?? null,
      deliveryPct: input.deliveryPct ?? null,
      sectorRank: input.sectorRank ?? null,
      catalystTag: input.catalystTag ?? null,
      catalystVerified: input.catalystVerified ?? false,
      preSpikeEmaStructure: input.preSpikeEmaStructure ?? null,
      forwardOutcome5dPct: input.forwardOutcome5dPct ?? null,
      maxAdverseExcursionPct: input.maxAdverseExcursionPct ?? null,
      forwardOutcomeMaturityDate: input.forwardOutcomeMaturityDate ?? null,
      sampleFlag: input.sampleFlag ?? 'LOW_SAMPLE',
      lowSample: input.lowSample ?? true,
      metadataJson: input.metadataJson ?? {},
      createdByUserId: input.createdByUserId,
      updatedAt: now,
    };
    const updateValues: Record<string, unknown> = { updatedAt: now };
    if (input.rvol !== undefined) updateValues.rvol = input.rvol;
    if (input.deliveryPct !== undefined) updateValues.deliveryPct = input.deliveryPct;
    if (input.sectorRank !== undefined) updateValues.sectorRank = input.sectorRank;
    if (input.catalystTag !== undefined) updateValues.catalystTag = input.catalystTag;
    if (input.catalystVerified !== undefined) updateValues.catalystVerified = input.catalystVerified;
    if (input.preSpikeEmaStructure !== undefined) updateValues.preSpikeEmaStructure = input.preSpikeEmaStructure;
    if (input.forwardOutcome5dPct !== undefined) {
      updateValues.forwardOutcome5dPct = sql`coalesce(${casebookEntries.forwardOutcome5dPct}, excluded.forward_outcome_5d_pct)`;
    }
    if (input.maxAdverseExcursionPct !== undefined) {
      updateValues.maxAdverseExcursionPct = sql`coalesce(${casebookEntries.maxAdverseExcursionPct}, excluded.max_adverse_excursion_pct)`;
    }
    if (input.forwardOutcomeMaturityDate !== undefined) {
      updateValues.forwardOutcomeMaturityDate = sql`coalesce(${casebookEntries.forwardOutcomeMaturityDate}, excluded.forward_outcome_maturity_date)`;
    }
    if (input.sampleFlag !== undefined) updateValues.sampleFlag = input.sampleFlag;
    if (input.lowSample !== undefined) updateValues.lowSample = input.lowSample;
    if (input.metadataJson !== undefined) {
      updateValues.metadataJson = sql`${casebookEntries.metadataJson} || excluded.metadata_json`;
    }
    const rows = await db
      .insert(casebookEntries)
      .values(insertValues)
      .onConflictDoUpdate({
        target: casebookEntries.caseKey,
        set: updateValues,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database casebook_entries upsert failed:', error);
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

    const rows = await db
      .select()
      .from(casebookEntries)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(casebookEntries.spikeDate), desc(casebookEntries.id))
      .limit(safeLimit);
    return rows.map((row) => maskImmatureCasebookOutcomes(row, params.cutoffDate));
  } catch (error) {
    console.error('Database casebook_entries query failed:', error);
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
    const normalized = {
      forecastKey: input.forecastKey,
      symbol: input.symbol.toUpperCase(),
      asOfDate: input.asOfDate,
      horizonDays: input.horizonDays ?? 5,
      modelVersion: input.modelVersion,
      thesis: input.thesis,
      confidencePct: input.confidencePct ?? null,
      payloadJson: input.payloadJson ?? {},
    };
    const rows = await db
      .insert(forecastLedger)
      .values({
        ...normalized,
        createdByUserId: input.createdByUserId,
        updatedAt: new Date(),
      })
      .onConflictDoNothing({ target: forecastLedger.forecastKey })
      .returning();
    if (rows[0]) return rows[0];

    // A reused key is idempotent only when the immutable forecast content matches.
    const existing = await db
      .select({
        forecastKey: forecastLedger.forecastKey,
        symbol: forecastLedger.symbol,
        asOfDate: forecastLedger.asOfDate,
        horizonDays: forecastLedger.horizonDays,
        modelVersion: forecastLedger.modelVersion,
        thesis: forecastLedger.thesis,
        confidencePct: forecastLedger.confidencePct,
        payloadJson: forecastLedger.payloadJson,
      })
      .from(forecastLedger)
      .where(eq(forecastLedger.forecastKey, input.forecastKey))
      .limit(1);
    if (!existing[0] ||
        createCanonicalContentHash(existing[0]) !== createCanonicalContentHash(normalized)) {
      throw new Error('AIMI_FORECAST_KEY_CONFLICT');
    }
    return null;
  } catch (error) {
    console.error('Database forecast_ledger insert failed:', error);
    throw new Error(error instanceof Error && error.message === 'AIMI_FORECAST_KEY_CONFLICT'
      ? 'AIMI_FORECAST_KEY_CONFLICT'
      : DB_ERROR_MESSAGE, { cause: error });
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
    console.error('Database forecast_ledger query failed:', error);
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function upsertWorkerCheckpoint(input: {
  workerName: string;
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
    const updateValues: Record<string, unknown> = {
      lastStatus: input.lastStatus,
      updatedAt: now,
    };
    if (input.lastRunId !== undefined) updateValues.lastRunId = input.lastRunId;
    if (input.lastSessionDate !== undefined) updateValues.lastSessionDate = input.lastSessionDate;
    if (input.cursorJson !== undefined) updateValues.cursorJson = input.cursorJson;
    if (input.lastError !== undefined) updateValues.lastError = input.lastError;
    if (input.lastStartedAt !== undefined) updateValues.lastStartedAt = input.lastStartedAt;
    if (input.lastCompletedAt !== undefined) updateValues.lastCompletedAt = input.lastCompletedAt;

    const rows = await db
      .insert(workerCheckpoints)
      .values({
        workerName: input.workerName,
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
        set: updateValues,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database worker_checkpoints upsert failed:', error);
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}

export async function listWorkerCheckpoints() {
  try {
    return await db
      .select()
      .from(workerCheckpoints)
      .orderBy(workerCheckpoints.workerName);
  } catch (error) {
    console.error('Database worker_checkpoints query failed:', error);
    throw new Error(DB_ERROR_MESSAGE, { cause: error });
  }
}
