import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DailyBhavRow, RadarLogbookEntry, RadarLogbookResponse } from '../src/types/trading.ts';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import * as dbSchema from '../src/db/schema.ts';
import {
  dedupeForecastLedgerEventRows,
  mergeImmutableForecastEvents,
} from '../src/db/aimiStore.ts';
import { canonicalJsonHash, canonicalJsonStringify } from '../src/db/canonicalJson.ts';
import {
  createAgentEventCasebook,
  type AgentEventCaseRecord,
  type AgentCasebookSqlPort,
} from './agentEventCasebook.ts';
import {
  createAgentEventStore,
  type AgentEventInput,
  type AgentEventRecord,
  type AgentEventSqlPort,
} from './agentEventStore.ts';
import {
  createAgentFeedPoller,
  type AgentFeedPollState,
} from './agentFeedPoller.ts';
import {
  createAgentForecastGenerationWorker,
  type AgentForecastGenerationState,
} from './agentForecastGenerationWorker.ts';
import {
  createAgentForecastId,
  createAgentForecastLedger,
  type AgentForecastIssue,
  type AgentForecastLedgerEvent,
  type AgentForecastLedgerSqlPort,
} from './agentForecastLedger.ts';
import {
  createAgentForecastLifecycleWorker,
  type AgentForecastLifecycleState,
} from './agentForecastLifecycleWorker.ts';
import { buildAgentEventPriceContext } from './agentPriceContext.ts';
import {
  createAgentPriceContextRefresher,
  type AgentPriceContextRefreshState,
} from './agentPriceContextRefresh.ts';
import { hydrateAllAimiStoresFromSql } from './aimiSqlHydration.ts';
import {
  getBriefFilePath,
  hydrateBrainBriefFromSql,
  loadCachedBrainBrief,
  runSilentBrainCoordinator,
  type BrainBriefSnapshot,
  type BrainBriefSqlPort,
} from './brainCoordinator.ts';
import type { WorkerCheckpointSqlPort } from './workerCheckpointSql.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEventInput(id: string, symbol = 'RELIANCE'): AgentEventInput {
  return {
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    sourceEventId: id,
    eventTimeUtc: '2026-12-28T09:00:00.000Z',
    observedAtUtc: '2026-12-28T09:01:00.000Z',
    symbols: [symbol],
    sectors: ['Energy'],
    sourceUrl: `https://example.com/${id}`,
    payload: {
      headline: `Test headline ${id}`,
      sourceVerification: 'INDEPENDENT_CORROBORATED',
    },
  };
}

function makeCaseEvent(id: string, symbol = 'ABC', timeOffsetHour = 9): AgentEventRecord {
  const iso = `2026-12-28T${String(timeOffsetHour).padStart(2, '0')}:00:00.000Z`;
  const obsIso = `2026-12-28T${String(timeOffsetHour).padStart(2, '0')}:01:00.000Z`;
  return {
    schemaVersion: 1,
    eventId: crypto.createHash('sha256').update(id).digest('hex'),
    dedupeKey: `GNEWS:${id}`,
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    sourceEventId: id,
    eventTimeUtc: iso,
    observedAtUtc: obsIso,
    ingestedAtUtc: obsIso,
    symbols: [symbol],
    sectors: ['Industrials'],
    sourceUrl: `https://example.com/${id}`,
    payload: { headline: `Expansion notice ${id}` },
    status: 'PROCESSING',
    attemptCount: 1,
    lastError: null,
    processedAtUtc: null,
    leaseOwner: 'worker-1',
    leaseExpiresAtUtc: '2026-12-28T10:30:00.000Z',
    nextAttemptAtUtc: null,
  };
}

function makeValidPriceContext(ev: AgentEventRecord) {
  return buildAgentEventPriceContext(
    { eventId: ev.eventId, eventTimeUtc: ev.eventTimeUtc },
    'ABC',
    [
      makeBar('ABC', '2026-12-24', 100),
      makeBar('ABC', '2026-12-28', 104),
      makeBar('ABC', '2026-12-29', 106),
    ],
    '2026-12-29',
  );
}

function makeForecastIssue(symbol = 'TESTCO', horizon: 1 | 3 | 5 | 10 | 20 = 1): AgentForecastIssue {
  const base = {
    symbol,
    horizon,
    target: 'CLOSE_ABOVE_BASELINE' as const,
    modelId: 'deterministic-analogue',
    modelVersion: 'v1.0.0',
    issuedAtUtc: '2026-12-28T11:00:00.000Z',
    asOfSessionDate: '2026-12-28',
  };
  return {
    forecastId: createAgentForecastId(base),
    ...base,
    pPositivePct: 62,
    confidenceInterval95Pct: { lowerPct: 40, upperPct: 80 },
    effectiveSampleSize: 38,
    probabilityBasis: 'DETERMINISTIC_MODEL',
    baselineClose: 100,
    featureSchemaVersion: 'scanner-feature-v1',
    trainingDataCutoffDate: '2026-12-28',
    trainingDatasetHash: crypto.createHash('sha256').update('dataset-v1').digest('hex'),
    trainingWindowDefinition: 'PREVIOUS_252_VALIDATED_EQ_SESSIONS_ONLY',
    featureSnapshot: { rvol: 1.8, rsi14: 58 },
    evidenceRefs: [],
    sampleCount: 40,
    distinctSymbolCount: 20,
    sampleQuality: 'PROVISIONAL',
    limitations: ['Research-only probability'],
    counterEvidence: ['Market regime headwind'],
    invalidationConditions: ['Unverified split discontinuity'],
  };
}

function makeBar(symbol: string, date: string, close: number): DailyBhavRow {
  return {
    symbol,
    series: 'EQ',
    date,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    prevClose: close - 0.5,
    avgPrice: close,
    volume: 100_000,
    turnoverLacs: 120,
    trades: 900,
    delivQty: 55_000,
    delivPer: 55,
  } as DailyBhavRow;
}

function makeMemoryCheckpointPort<T extends object>(
  initial: T | null = null,
): WorkerCheckpointSqlPort<T> & { getStored(): T | null } {
  let stored: T | null = initial ? JSON.parse(JSON.stringify(initial)) : null;
  return {
    async read() {
      return stored ? (JSON.parse(JSON.stringify(stored)) as T) : null;
    },
    async write(state) {
      stored = JSON.parse(JSON.stringify(state)) as T;
    },
    getStored() {
      return stored;
    },
  };
}

test('SQL database config check requires all Cloud SQL fields and schema exposes brainBriefs table', () => {
  assert.equal(
    isSqlDatabaseConfigured({
      SQL_HOST: '/cloudsql/proj:region:inst',
      SQL_DB_NAME: 'aimi_db',
      SQL_USER: 'aimi_user',
      SQL_PASSWORD: 'secret',
    }),
    true,
  );
  assert.equal(
    isSqlDatabaseConfigured({
      SQL_HOST: '/cloudsql/proj:region:inst',
      SQL_DB_NAME: 'aimi_db',
      SQL_USER: 'aimi_user',
    }),
    false,
  );
  assert.ok(dbSchema.aimiEvents);
  assert.ok(dbSchema.casebookEntries);
  assert.ok(dbSchema.forecastLedger);
  assert.ok(dbSchema.workerCheckpoints);
  assert.ok(dbSchema.brainBriefs);
});

test('agentEventStore persists SQL-first, hydrates onto wiped disk, backfills empty SQL, and falls back when SQL fails', async () => {
  const dir1 = makeTempDir('aimi-sql-events-1-');
  const dir2 = makeTempDir('aimi-sql-events-2-');
  const dir3 = makeTempDir('aimi-sql-events-3-');
  try {
    const sqlRows = new Map<string, AgentEventRecord>();
    const sqlStore: AgentEventSqlPort = {
      async listEvents() {
        return Array.from(sqlRows.values()).map((r) => JSON.parse(JSON.stringify(r)) as AgentEventRecord);
      },
      async upsertEvents(records) {
        for (const r of records) {
          sqlRows.set(r.dedupeKey, JSON.parse(JSON.stringify(r)) as AgentEventRecord);
        }
        return records.length;
      },
    };

    const store1 = createAgentEventStore({
      storePath: path.join(dir1, 'events.json'),
      sqlStore,
      now: () => new Date('2026-12-28T09:05:00.000Z'),
    });
    const ingested = await store1.ingest(makeEventInput('ev-1'));
    assert.equal(sqlRows.size, 1);
    const claimed = await store1.claimPending('worker-a', { leaseMs: 60_000, limit: 10 });
    assert.equal(claimed.length, 1);
    await store1.acknowledge(ingested.event.eventId, 'worker-a');
    assert.equal(sqlRows.get('GNEWS:ev-1')?.status, 'PROCESSED');

    // Fresh container with empty local disk hydrates from SQL
    const store2 = createAgentEventStore({
      storePath: path.join(dir2, 'events.json'),
      sqlStore,
      now: () => new Date('2026-12-28T09:06:00.000Z'),
    });
    const hydrated = await store2.hydrateFromSql();
    assert.equal(hydrated.status, 'SQL_HYDRATED');
    assert.equal(hydrated.totalEvents, 1);
    const stats2 = await store2.getStats();
    assert.equal(stats2.total, 1);
    assert.equal(stats2.processed, 1);
    assert.equal(fs.existsSync(path.join(dir1, 'events.json.bak')), true);
    assert.equal(fs.existsSync(path.join(dir2, 'events.json')), true);

    // Existing local disk backfills into empty SQL
    const localOnly = createAgentEventStore({
      storePath: path.join(dir3, 'events.json'),
      sqlStore: null,
      now: () => new Date('2026-12-28T09:07:00.000Z'),
    });
    await localOnly.ingest(makeEventInput('ev-local', 'TCS'));
    const emptySql = new Map<string, AgentEventRecord>();
    const backfiller = createAgentEventStore({
      storePath: path.join(dir3, 'events.json'),
      sqlStore: {
        async listEvents() {
          return Array.from(emptySql.values());
        },
        async upsertEvents(records) {
          for (const r of records) emptySql.set(r.dedupeKey, r);
          return records.length;
        },
      },
    });
    const backfillRes = await backfiller.hydrateFromSql();
    assert.equal(backfillRes.status, 'LOCAL_BACKFILLED');
    assert.equal(emptySql.size, 1);

    // Unreachable SQL falls back cleanly to local JSON + .bak
    const failingSql: AgentEventSqlPort = {
      async listEvents() {
        throw new Error('SQL connection refused');
      },
      async upsertEvents() {
        throw new Error('SQL write timeout');
      },
    };
    const resilient = createAgentEventStore({
      storePath: path.join(dir3, 'events.json'),
      sqlStore: failingSql,
      now: () => new Date('2026-12-28T09:08:00.000Z'),
    });
    const hydFallback = await resilient.hydrateFromSql();
    assert.equal(hydFallback.status, 'FALLBACK_LOCAL');
    const localWrite = await resilient.ingest(makeEventInput('ev-offline', 'INFY'));
    assert.equal(localWrite.accepted, true);
    assert.equal((await resilient.getStats()).total, 2);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
    fs.rmSync(dir3, { recursive: true, force: true });
  }
});

test('agentEventCasebook persists SQL-first, merges evidence cleanly on hydration, and falls back when SQL fails', async () => {
  const dir1 = makeTempDir('aimi-sql-case-1-');
  const dir2 = makeTempDir('aimi-sql-case-2-');
  try {
    const sqlCases = new Map<string, AgentEventCaseRecord>();
    const sqlStore: AgentCasebookSqlPort = {
      async listCases() {
        return Array.from(sqlCases.values()).map((c) => JSON.parse(JSON.stringify(c)) as AgentEventCaseRecord);
      },
      async upsertCases(records) {
        for (const c of records) {
          sqlCases.set(c.caseId, JSON.parse(JSON.stringify(c)) as AgentEventCaseRecord);
        }
        return records.length;
      },
    };

    const cb1 = createAgentEventCasebook({
      casebookPath: path.join(dir1, 'cases.json'),
      sqlStore,
      now: () => new Date('2026-12-28T10:00:00.000Z'),
    });
    const ev1 = makeCaseEvent('case-ev-1', 'ABC', 9);
    await cb1.upsertEvent(ev1);
    const symbolCaseId = Array.from(sqlCases.values()).find((c) => c.scopeType === 'SYMBOL')?.caseId;
    assert.ok(symbolCaseId);
    const attached = await cb1.attachPriceContext(
      symbolCaseId!,
      ev1.eventId,
      makeValidPriceContext(ev1),
    );
    assert.equal(attached, true);
    assert.equal(sqlCases.get(symbolCaseId!)?.evidence[0]?.priceContext?.eventSessionReturnPct, 4.0);

    // Ephemeral disk restore
    const cb2 = createAgentEventCasebook({
      casebookPath: path.join(dir2, 'cases.json'),
      sqlStore,
      now: () => new Date('2026-12-28T10:05:00.000Z'),
    });
    const hyd = await cb2.hydrateFromSql();
    assert.equal(hyd.status, 'SQL_HYDRATED');
    const restoredCases = await cb2.listCases(20);
    const restoredSym = restoredCases.find((c) => c.caseId === symbolCaseId);
    assert.equal(restoredSym?.evidence[0]?.priceContext?.returnAfter1SessionPct, 6.0);

    // Failing SQL falls back to local JSON cleanly
    const cbFailing = createAgentEventCasebook({
      casebookPath: path.join(dir2, 'cases.json'),
      sqlStore: {
        async listCases() {
          throw new Error('SQL down');
        },
        async upsertCases() {
          throw new Error('SQL down');
        },
      },
      now: () => new Date('2026-12-28T10:10:00.000Z'),
    });
    const hydFail = await cbFailing.hydrateFromSql();
    assert.equal(hydFail.status, 'FALLBACK_LOCAL');
    const localInsert = await cbFailing.upsertEvent(makeCaseEvent('case-ev-2', 'XYZ', 11));
    assert.ok(localInsert.createdCases >= 1);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('agentForecastLedger persists ISSUED/RESOLVED SQL-first, hydrates append-only ledger cleanly, and falls back when SQL fails', async () => {
  const dir1 = makeTempDir('aimi-sql-ledger-1-');
  const dir2 = makeTempDir('aimi-sql-ledger-2-');
  try {
    const sqlEvents = new Map<string, AgentForecastLedgerEvent>();
    const sqlStore: AgentForecastLedgerSqlPort = {
      async listEvents() {
        return Array.from(sqlEvents.values()).map((e) => JSON.parse(JSON.stringify(e)) as AgentForecastLedgerEvent);
      },
      async upsertEvents(events) {
        for (const e of events) {
          sqlEvents.set(e.recordId, JSON.parse(JSON.stringify(e)) as AgentForecastLedgerEvent);
        }
        return events.length;
      },
    };

    const ledger1 = createAgentForecastLedger({
      ledgerPath: path.join(dir1, 'ledger.json'),
      sqlStore,
      now: () => new Date('2026-12-29T11:30:00.000Z'),
    });
    const issue = makeForecastIssue('TESTCO', 1);
    await ledger1.issue(issue);
    const bars = [makeBar('TESTCO', '2026-12-28', 100), makeBar('TESTCO', '2026-12-29', 103)];
    const resolved = await ledger1.resolveFromBars(issue.forecastId, bars, '2026-12-29');
    assert.equal(resolved.status, 'RESOLVED');
    assert.equal(sqlEvents.size, 2);

    // Hydrate onto empty disk and verify synchronous read() + calibrationSummaries()
    const ledger2 = createAgentForecastLedger({
      ledgerPath: path.join(dir2, 'ledger.json'),
      sqlStore,
    });
    const hyd = await ledger2.hydrateFromSql();
    assert.equal(hyd.status, 'SQL_HYDRATED');
    assert.equal(hyd.totalEvents, 2);
    const doc = ledger2.read();
    assert.equal(doc.revision, 2);
    assert.equal(doc.events.length, 2);
    assert.equal(ledger2.list({ limit: 10 }).length, 2);
    assert.equal(
      ledger2.calibrationSummaries({ asOfCutoffUtc: '2026-12-30T00:00:00.000Z' }).find((s) => s.horizon === 1)?.resolvedCount,
      1,
    );

    // Unreachable SQL falls back without throwing
    const ledgerFail = createAgentForecastLedger({
      ledgerPath: path.join(dir2, 'ledger.json'),
      sqlStore: {
        async listEvents() {
          throw new Error('SQL offline');
        },
        async upsertEvents() {
          throw new Error('SQL offline');
        },
      },
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });
    const hydFail = await ledgerFail.hydrateFromSql();
    assert.equal(hydFail.status, 'FALLBACK_LOCAL');
    const secondIssue = makeForecastIssue('TESTCO', 3);
    const res2 = await ledgerFail.issue(secondIssue);
    assert.equal(res2.duplicate, false);
    assert.equal(ledgerFail.read().events.length, 3);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('worker SQL checkpoint hydration survives disk wipe for lifecycle, generation, poller, and priceContextRefresh workers', async () => {
  const dir1 = makeTempDir('aimi-sql-workers-1-');
  const dir2 = makeTempDir('aimi-sql-workers-2-');
  try {
    // 1) Lifecycle worker round-trip
    const lifecyclePort = makeMemoryCheckpointPort<AgentForecastLifecycleState>();
    const ledgerDir = path.join(dir1, 'ledger.json');
    const ledger = createAgentForecastLedger({ ledgerPath: ledgerDir, sqlStore: null });
    const f1 = makeForecastIssue('AAA', 1);
    const f2 = makeForecastIssue('BBB', 1);
    await ledger.issue(f1);
    await ledger.issue(f2);

    const w1 = createAgentForecastLifecycleWorker({
      ledger,
      priceSource: {
        getLatestSessionRefIso: () => '2026-12-29',
        getHistoryForSymbol: (sym) => [makeBar(sym, '2026-12-28', 100), makeBar(sym, '2026-12-29', 105)],
      },
      statePath: path.join(dir1, 'lifecycle_state.json'),
      sqlStore: lifecyclePort as unknown as WorkerCheckpointSqlPort<AgentForecastLifecycleState>,
      maxPerCycle: 1,
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });
    const c1 = await w1.runCycle();
    assert.equal(c1.scanned, 1);
    assert.equal(lifecyclePort.getStored()?.lastProcessedForecastId, f1.forecastId);

    const w2 = createAgentForecastLifecycleWorker({
      ledger,
      priceSource: {
        getLatestSessionRefIso: () => '2026-12-29',
        getHistoryForSymbol: (sym) => [makeBar(sym, '2026-12-28', 100), makeBar(sym, '2026-12-29', 105)],
      },
      statePath: path.join(dir2, 'lifecycle_state.json'),
      sqlStore: lifecyclePort as unknown as WorkerCheckpointSqlPort<AgentForecastLifecycleState>,
      maxPerCycle: 1,
      now: () => new Date('2026-12-29T12:05:00.000Z'),
    });
    const lifeHyd = await w2.hydrateFromSql();
    assert.equal(lifeHyd.status, 'SQL_HYDRATED');
    assert.equal(w2.getStatus().lastProcessedForecastId, f1.forecastId);
    const c2 = await w2.runCycle();
    assert.equal(c2.scanned, 1);
    assert.equal(w2.getStatus().lastProcessedForecastId, f2.forecastId);

    // 2) Generation worker round-trip & SQL error fallback
    const genPort = makeMemoryCheckpointPort<AgentForecastGenerationState>();
    const gen1 = createAgentForecastGenerationWorker({
      scanner: {
        async readSnapshot() {
          return {
            schemaVersion: 1,
            status: 'UNAVAILABLE',
            source: 'EXISTING_NSE_SCANNER',
            readOnly: true,
            latestSessionDate: null,
            capturedAtUtc: '2026-12-29T12:00:00.000Z',
            freshnessStatus: 'NOT_EVALUATED',
            rowCount: 0,
            rows: [],
            unavailableReason: 'NO_SCANNER_ROWS' as const,
          };
        },
      },
      ledger,
      statePath: path.join(dir1, 'gen_state.json'),
      sqlStore: genPort as unknown as WorkerCheckpointSqlPort<AgentForecastGenerationState>,
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });
    await gen1.runCycle();
    assert.equal(genPort.getStored()?.lastStatus, 'UNAVAILABLE');
    const gen2 = createAgentForecastGenerationWorker({
      ledger,
      statePath: path.join(dir2, 'gen_state.json'),
      sqlStore: genPort as unknown as WorkerCheckpointSqlPort<AgentForecastGenerationState>,
    });
    assert.equal((await gen2.hydrateFromSql()).status, 'SQL_HYDRATED');
    assert.equal((await gen2.getStatus()).lastStatus, 'UNAVAILABLE');

    // 3) Feed poller round-trip
    const pollerPort = makeMemoryCheckpointPort<AgentFeedPollState>();
    const poller1 = createAgentFeedPoller({
      loadScannerSymbols: async () => [{ symbol: 'AAA', companyName: 'AAA Ltd' }],
      fetchAnnouncements: async () => ({
        fetchedAt: Date.now(),
        sourceStatus: 'UNAVAILABLE',
        items: [],
      } as unknown as Awaited<ReturnType<Parameters<typeof createAgentFeedPoller>[0]['fetchAnnouncements']>>),
      fetchMacroNews: async () => ({
        fetchedAt: Date.now(),
        data: { regime: { fiiDiiDaily: null }, macroItems: [], newsItems: [] },
      } as unknown as Awaited<ReturnType<Parameters<typeof createAgentFeedPoller>[0]['fetchMacroNews']>>),
      fetchStockNews: async () => ({
        symbol: 'AAA',
        fetchedAt: Date.now(),
        items: [],
      } as unknown as Awaited<ReturnType<Parameters<typeof createAgentFeedPoller>[0]['fetchStockNews']>>),
      eventStore: createAgentEventStore({ storePath: path.join(dir1, 'ev_poller.json'), sqlStore: null }),
      statePath: path.join(dir1, 'poll_state.json'),
      sqlStore: pollerPort as unknown as WorkerCheckpointSqlPort<AgentFeedPollState>,
      now: () => new Date('2026-12-29T12:10:00.000Z'),
    });
    await poller1.runCycle();
    assert.equal(pollerPort.getStored()?.totalCycles, 1);
    const poller2 = createAgentFeedPoller({
      loadScannerSymbols: async () => [],
      fetchAnnouncements: poller1.runCycle as never,
      fetchMacroNews: poller1.runCycle as never,
      fetchStockNews: poller1.runCycle as never,
      statePath: path.join(dir2, 'poll_state.json'),
      sqlStore: pollerPort as unknown as WorkerCheckpointSqlPort<AgentFeedPollState>,
    });
    assert.equal((await poller2.hydrateFromSql()).status, 'SQL_HYDRATED');
    assert.equal((await poller2.getStatus()).totalCycles, 1);

    // 4) Price context refresher round-trip
    const refreshPort = makeMemoryCheckpointPort<AgentPriceContextRefreshState>();
    const emptyCb = createAgentEventCasebook({ casebookPath: path.join(dir1, 'cb_empty.json'), sqlStore: null });
    const ref1 = createAgentPriceContextRefresher({
      casebook: emptyCb,
      statePath: path.join(dir1, 'refresh_state.json'),
      sqlStore: refreshPort as unknown as WorkerCheckpointSqlPort<AgentPriceContextRefreshState>,
      now: () => new Date('2026-12-29T12:15:00.000Z'),
    });
    await ref1.runCycle();
    assert.equal(refreshPort.getStored()?.totalCycles, 1);
    const ref2 = createAgentPriceContextRefresher({
      casebook: emptyCb,
      statePath: path.join(dir2, 'refresh_state.json'),
      sqlStore: refreshPort as unknown as WorkerCheckpointSqlPort<AgentPriceContextRefreshState>,
    });
    assert.equal((await ref2.hydrateFromSql()).status, 'SQL_HYDRATED');
    assert.equal((await ref2.getStatus()).totalCycles, 1);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('brainCoordinator persists brief SQL-first and hydrates brief + 5 department snapshots cleanly after disk wipe', async () => {
  const brainDir1 = makeTempDir('aimi-sql-brain-1-');
  const brainDir2 = makeTempDir('aimi-sql-brain-2-');
  try {
    let sqlBrief: BrainBriefSnapshot | null = null;
    const sqlStore: BrainBriefSqlPort = {
      async read() {
        return sqlBrief ? (JSON.parse(JSON.stringify(sqlBrief)) as BrainBriefSnapshot) : null;
      },
      async write(_key, brief) {
        sqlBrief = JSON.parse(JSON.stringify(brief)) as BrainBriefSnapshot;
      },
    };

    const row: RadarLogbookEntry = {
      campaignId: 'cmp-sql-1',
      campaignNumber: 1,
      isLatestCampaign: true,
      symbol: 'INFY',
      companyName: 'Infosys Ltd',
      sector: 'Technology',
      marketCapCr: 650000,
      marketCapCategory: 'LARGE_CAP',
      radarDetectedDate: '2026-12-22',
      latestSeenDate: '2026-12-29',
      daysSeenIn21D: 3,
      datesSeenIn21D: ['2026-12-22', '2026-12-26', '2026-12-29'],
      swingTier: 'TIER_1_READY',
      inSwingRadar: true,
      sourceBadge: 'SWING_RADAR',
      swingRadarStance: 'BUY_IN_ZONE',
      swingRadarConfidence: 82,
      fundamentalStatus: 'STRONG_PASS',
      fundamentalSummary: '7/7 PASS',
      initialActionLabel: 'WAIT_PULLBACK',
      entrySetupType: 'CONSOLIDATION_BREAKOUT',
      setupTitle: 'Consolidation Breakout',
      plannedEntryZone: { low: 1500, high: 1520 },
      detectClosePrice: 1540,
      latestClosePrice: 1515,
      stopLoss: 1460,
      target1: 1620,
      target2: 1700,
      riskRewardRatio: 2.0,
      observationState: 'ENTRY_TRIGGERED',
      waitWindowSessions: 5,
      sessionsElapsedSinceDetect: 4,
      sessionsWaitedForEntry: 2,
      entryTriggerDate: '2026-12-29',
      entryTriggerPrice: 1510,
      dailyReturnPct: 1.2,
      cumulativeReturnPct: 0.3,
      profitLossPerShareInr: 5,
      profitLossStatus: 'PROFIT',
      t1Hit: false,
      t1HitDate: null,
      t2Hit: false,
      t2HitDate: null,
      slHit: false,
      slHitDate: null,
      outcomeBadge: 'ACTIVE_OPEN',
      delivPer: 58,
      rvol: 1.7,
      avgTurnover20DCr: 120,
      ema21: 1505,
      ema44: 1490,
      stateReason: 'Triggered cleanly',
    };
    const emptyCohortStats = {
      triggeredCount: 0,
      t1HitCount: 0,
      t2HitCount: 0,
      slHitCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
      estPortfolioReturnPct: null,
    };
    const logbook: RadarLogbookResponse = {
      summary: {
        windowSessions: 21,
        windowStartDate: '2026-12-01',
        windowEndDate: '2026-12-29',
        maxWaitSessions: 5,
        totalObservations21d: 1,
        uniqueSymbolsCount: 1,
        swingRadarCount: 1,
        t1Count: 1,
        t2Count: 0,
        strongPassCount: 1,
        observingCount: 0,
        triggeredCount: 1,
        missedExpiredCount: 0,
        invalidatedCount: 0,
        t1HitCount: 0,
        t2HitCount: 0,
        slHitCount: 0,
        openTriggeredCount: 1,
        triggeredWinRatePct: null,
        avgTriggeredReturnPct: null,
        sumTriggeredReturnPct: null,
        estPortfolioReturnPct: null,
        strongPassStats: { ...emptyCohortStats, triggeredCount: 1 },
      },
      rows: [row],
    };

    const brief = await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: brainDir1,
        apiKey: null,
        sqlStore,
        loadInputs: async () => ({
          sessionDate: '2026-12-29',
          marketRegime: 'UPTREND_CONFIRMED',
          logbook,
          footprint: null,
          fundamentals: [],
          bulkDeals: [],
          bulkDealsTotal: 0,
          fiiDiiDaily: null,
          fiiDiiFetchedAtUtc: null,
          liveSectorSnapshot: null,
          eodSectorSentiment: [],
          announcementsSnapshot: null,
          historyBySymbol: new Map([['INFY', [makeBar('INFY', '2026-12-29', 1515)]]]),
        }),
      },
    );
    assert.equal(brief.lastProcessedSessionDate, '2026-12-29');
    assert.equal((sqlBrief as BrainBriefSnapshot | null)?.lastProcessedSessionDate, '2026-12-29');

    // Hydrate into a wiped empty directory
    const hydrated = await hydrateBrainBriefFromSql({ brainDir: brainDir2, sqlStore });
    assert.equal(hydrated.status, 'SQL_HYDRATED');
    assert.equal(hydrated.sessionDate, '2026-12-29');
    assert.equal(fs.existsSync(getBriefFilePath(brainDir2)), true);
    assert.equal(fs.existsSync(path.join(brainDir2, 'radar_logbook_desk.json')), true);
    assert.equal(fs.existsSync(path.join(brainDir2, 'strategy_discovery_desk.json')), true);
    const loaded = loadCachedBrainBrief(brainDir2);
    assert.equal(loaded.lastProcessedSessionDate, '2026-12-29');
    assert.equal(loaded.departments.radarLogbookDesk?.triggeredCount, 1);

    // SQL read error falls back cleanly to local cached JSON
    const failHydrate = await hydrateBrainBriefFromSql({
      brainDir: brainDir2,
      sqlStore: {
        async read() {
          throw new Error('SQL brief read failed');
        },
        async write() {
          throw new Error('SQL brief write failed');
        },
      },
    });
    assert.equal(failHydrate.status, 'FALLBACK_LOCAL');
    assert.equal(failHydrate.sessionDate, '2026-12-29');
  } finally {
    fs.rmSync(brainDir1, { recursive: true, force: true });
    fs.rmSync(brainDir2, { recursive: true, force: true });
  }
});

test('hydrateAllAimiStoresFromSql skips when SQL unconfigured and isolates per-store errors', async () => {
  const skipped = await hydrateAllAimiStoresFromSql({
    isSqlConfigured: () => false,
  });
  assert.equal(skipped.sqlConfigured, false);
  assert.equal(skipped.eventStore, undefined);

  const ran = await hydrateAllAimiStoresFromSql({
    isSqlConfigured: () => true,
    hydrateEventStore: async () => ({
      status: 'SQL_HYDRATED',
      totalEvents: 5,
      sqlWritten: 0,
      localUpdated: true,
    }),
    hydrateCasebook: async () => {
      throw new Error('transient casebook glitch');
    },
    hydrateForecastLedger: async () => ({
      status: 'IN_SYNC',
      totalEvents: 4,
      sqlWritten: 0,
      localUpdated: false,
    }),
    hydrateBrainBrief: async () => ({
      status: 'SQL_HYDRATED',
      sessionDate: '2026-12-29',
    }),
    hydrateForecastGeneration: async () => ({ status: 'IN_SYNC' }),
    hydrateForecastLifecycle: async () => ({ status: 'SQL_HYDRATED' }),
    hydrateFeedPoller: async () => ({ status: 'LOCAL_BACKFILLED' }),
    hydratePriceContextRefresh: async () => ({ status: 'IN_SYNC' }),
  });
  assert.equal(ran.sqlConfigured, true);
  assert.equal(ran.eventStore?.status, 'SQL_HYDRATED');
  assert.equal(ran.casebook?.status, 'ERROR');
  assert.equal(ran.forecastLedger?.status, 'IN_SYNC');
  assert.equal(ran.brainBrief?.status, 'SQL_HYDRATED');
  assert.equal(ran.forecastLifecycleWorker?.status, 'SQL_HYDRATED');
});

test('Step 2 audit: schema exports complete column contract for all 5 AIMI tables', () => {
  const colsOf = (table: object) => Object.keys(table);
  for (const col of [
    'eventKey', 'eventId', 'eventType', 'symbol', 'asOfDate', 'source', 'sourceEventId',
    'eventTimeUtc', 'observedAtUtc', 'ingestedAtUtc', 'symbolsJson', 'sectorsJson',
    'sourceUrl', 'severity', 'status', 'attemptCount', 'lastError', 'processedAtUtc',
    'leaseOwner', 'leaseExpiresAtUtc', 'nextAttemptAtUtc', 'payloadJson', 'recordJson',
  ]) {
    assert.ok(colsOf(dbSchema.aimiEvents).includes(col), `aimiEvents missing ${col}`);
  }
  for (const col of [
    'caseKey', 'caseId', 'scopeType', 'scopeKey', 'anchorEventId', 'symbol', 'spikeDate',
    'catalystTag', 'catalystVerified', 'evidenceCount', 'firstEventTimeUtc', 'lastEventTimeUtc',
    'lastObservedAtUtc', 'sourceUpdatedAtUtc', 'metadataJson', 'recordJson',
  ]) {
    assert.ok(colsOf(dbSchema.casebookEntries).includes(col), `casebookEntries missing ${col}`);
  }
  for (const col of [
    'forecastKey', 'forecastId', 'symbol', 'asOfDate', 'horizonDays', 'modelId', 'modelVersion',
    'thesis', 'confidencePct', 'status', 'outcomePct', 'maturityDate', 'evaluatedAt',
    'issuedAtUtc', 'baselineClose', 'sampleQuality', 'issueRecordId', 'terminalRecordId',
    'terminalRecordedAtUtc', 'payloadJson', 'eventsJson',
  ]) {
    assert.ok(colsOf(dbSchema.forecastLedger).includes(col), `forecastLedger missing ${col}`);
  }
  for (const col of [
    'workerName', 'stateVersion', 'lastRunId', 'lastSessionDate', 'lastStatus',
    'cursorJson', 'lastError', 'lastStartedAt', 'lastCompletedAt', 'updatedAt',
  ]) {
    assert.ok(colsOf(dbSchema.workerCheckpoints).includes(col), `workerCheckpoints missing ${col}`);
  }
  for (const col of [
    'briefKey', 'schemaVersion', 'lastProcessedSessionDate', 'lastUpdatedUtc',
    'marketRegime', 'synthesisMode', 'payloadJson', 'updatedAt',
  ]) {
    assert.ok(colsOf(dbSchema.brainBriefs).includes(col), `brainBriefs missing ${col}`);
  }
});

test('Step 2 audit: corrupt SQL, interrupted/partial backfill, and repeated/concurrent hydration fail safe without clobbering local state', async () => {
  const dir = makeTempDir('aimi-sql-audit-events-');
  const cbDir = makeTempDir('aimi-sql-audit-cb-');
  const ledgerDir = makeTempDir('aimi-sql-audit-ledger-');
  const workerDir = makeTempDir('aimi-sql-audit-worker-');
  const brainDir = makeTempDir('aimi-sql-audit-brain-');

  try {
    // 1) agentEventStore: seed valid local event, verify corrupt SQL does not overwrite,
    // verify partial backfill returns FALLBACK_LOCAL, then retry completes backfill & second run is IN_SYNC.
    const eventPath = path.join(dir, 'events.json');
    const localEvStore = createAgentEventStore({ storePath: eventPath, sqlStore: null });
    await localEvStore.ingest(makeEventInput('ev-a', 'TCS'));
    await localEvStore.ingest(makeEventInput('ev-b', 'INFY'));

    const corruptEvStore = createAgentEventStore({
      storePath: eventPath,
      sqlStore: {
        async listEvents() {
          return [{ bad: true } as unknown as AgentEventRecord];
        },
        async upsertEvents() {
          throw new Error('should not be called on corrupt-only SQL');
        },
      },
    });
    const corruptEvRes = await corruptEvStore.hydrateFromSql();
    assert.equal(corruptEvRes.status, 'FALLBACK_LOCAL');
    assert.match(corruptEvRes.error ?? '', /CORRUPT_SQL_EVENTS/);
    assert.equal((await localEvStore.getStats()).total, 2);

    const backedUp = new Map<string, AgentEventRecord>();
    let partialOnce = true;
    const retryEvStore = createAgentEventStore({
      storePath: eventPath,
      sqlStore: {
        async listEvents() {
          return Array.from(backedUp.values());
        },
        async upsertEvents(records) {
          if (partialOnce) {
            partialOnce = false;
            backedUp.set(records[0]!.dedupeKey, records[0]!);
            return 1; // interrupted: only 1 of 2 written
          }
          for (const r of records) backedUp.set(r.dedupeKey, r);
          return records.length;
        },
      },
    });
    const partialRes = await retryEvStore.hydrateFromSql();
    assert.equal(partialRes.status, 'FALLBACK_LOCAL');
    assert.match(partialRes.error ?? '', /PARTIAL_SQL_BACKFILL:1\/2/);

    // Retry concurrently — must complete cleanly with zero duplicates and then IN_SYNC
    const [retry1, retry2] = await Promise.all([
      retryEvStore.hydrateFromSql(),
      retryEvStore.hydrateFromSql(),
    ]);
    assert.ok([retry1.status, retry2.status].includes('LOCAL_BACKFILLED'));
    assert.equal(backedUp.size, 2);
    const inSyncRes = await retryEvStore.hydrateFromSql();
    assert.equal(inSyncRes.status, 'IN_SYNC');
    assert.equal(inSyncRes.sqlWritten, 0);

    // 2) agentEventCasebook: corrupt SQL rejected, partial backfill reported, write-once provenance preserved on merge
    const cbPath = path.join(cbDir, 'cases.json');
    const localCb = createAgentEventCasebook({
      casebookPath: cbPath,
      sqlStore: null,
      now: () => new Date('2026-12-28T09:05:00.000Z'),
    });
    const ev1 = makeCaseEvent('cb-ev-1', 'ABC', 9);
    await localCb.upsertEvent(ev1);

    const corruptCb = createAgentEventCasebook({
      casebookPath: cbPath,
      sqlStore: {
        async listCases() {
          return [{ invalid: true } as unknown as AgentEventCaseRecord];
        },
        async upsertCases() {
          throw new Error('should not be called');
        },
      },
    });
    const corruptCbRes = await corruptCb.hydrateFromSql();
    assert.equal(corruptCbRes.status, 'FALLBACK_LOCAL');
    assert.match(corruptCbRes.error ?? '', /CORRUPT_SQL_CASES/);

    // Write-once provenance merge: SQL has earlier casebookLinkedAtUtc and extra sector; local has newer observedAtUtc
    const existingLocalCase = (await localCb.listCases(10)).find((c) => c.scopeType === 'SYMBOL')!;
    const sqlOlderLinkCase: AgentEventCaseRecord = {
      ...structuredClone(existingLocalCase),
      sectors: ['Manufacturing'],
      evidence: existingLocalCase.evidence.map((e) => ({
        ...e,
        casebookLinkedAtUtc: '2026-12-28T09:01:00.000Z',
        observedAtUtc: '2026-12-28T09:00:30.000Z',
      })),
    };
    const mergedSqlCases = new Map<string, AgentEventCaseRecord>([[sqlOlderLinkCase.caseId, sqlOlderLinkCase]]);
    const mergeCb = createAgentEventCasebook({
      casebookPath: cbPath,
      sqlStore: {
        async listCases() {
          return Array.from(mergedSqlCases.values());
        },
        async upsertCases(records) {
          for (const r of records) mergedSqlCases.set(r.caseId, r);
          return records.length;
        },
      },
    });
    await mergeCb.hydrateFromSql();
    const afterMerge = (await mergeCb.listCases(10)).find((c) => c.caseId === existingLocalCase.caseId)!;
    assert.equal(afterMerge.anchorEventId, existingLocalCase.anchorEventId);
    assert.equal(afterMerge.evidence[0]?.casebookLinkedAtUtc, '2026-12-28T09:01:00.000Z');
    assert.equal(afterMerge.sectors.includes('Industrials'), true);
    assert.equal(afterMerge.sectors.includes('Manufacturing'), true);

    // 3) agentForecastLedger: corrupt SQL rejected; immutable merge rejects mutated recordId and second terminal event
    const ledgerPath = path.join(ledgerDir, 'ledger.json');
    const localLedger = createAgentForecastLedger({
      ledgerPath,
      sqlStore: null,
      now: () => new Date('2026-12-29T11:30:00.000Z'),
    });
    const f1 = makeForecastIssue('MUTCO', 1);
    const issued = (await localLedger.issue(f1)).event;
    const bars = [makeBar('MUTCO', '2026-12-28', 100), makeBar('MUTCO', '2026-12-29', 104)];
    const resolvedRes = await localLedger.resolveFromBars(f1.forecastId, bars, '2026-12-29');
    assert.equal(resolvedRes.status, 'RESOLVED');
    if (resolvedRes.status !== 'RESOLVED') throw new Error('expected RESOLVED');

    // Pure immutable merge helper checks
    const dup = mergeImmutableForecastEvents([issued, resolvedRes.event], [issued]);
    assert.equal(dup.addedCount, 0);
    assert.equal(dup.merged.length, 2);

    const mutatedIssue: AgentForecastLedgerEvent = {
      ...structuredClone(issued),
      issue: { ...structuredClone(issued.issue!), pPositivePct: 99 },
    };
    assert.throws(
      () => mergeImmutableForecastEvents([issued], [mutatedIssue]),
      /FORECAST_LEDGER_EVENT_CONFLICT/,
    );

    const conflictingInvalidation: AgentForecastLedgerEvent = {
      schemaVersion: 1,
      recordId: crypto.createHash('sha256').update(JSON.stringify({ forecastId: f1.forecastId, eventType: 'INVALIDATED' })).digest('hex'),
      forecastId: f1.forecastId,
      eventType: 'INVALIDATED',
      recordedAtUtc: '2026-12-29T12:00:00.000Z',
      reason: 'Conflicting terminal attempt',
    };
    assert.throws(
      () => mergeImmutableForecastEvents([issued, resolvedRes.event], [conflictingInvalidation]),
      /FORECAST_ALREADY_TERMINAL/,
    );

    // Corrupt SQL ledger read must fail safe without touching valid local ledger
    const corruptLedger = createAgentForecastLedger({
      ledgerPath,
      sqlStore: {
        async listEvents() {
          return [{ corrupt: 1 } as unknown as AgentForecastLedgerEvent];
        },
        async upsertEvents() {
          throw new Error('should not be called');
        },
      },
    });
    const corruptLedgerRes = await corruptLedger.hydrateFromSql();
    assert.equal(corruptLedgerRes.status, 'FALLBACK_LOCAL');
    assert.match(corruptLedgerRes.error ?? '', /CORRUPT_SQL_FORECAST_EVENTS/);
    assert.equal(localLedger.read().events.length, 2);

    // 4) Worker checkpoint: corrupt SQL returns FALLBACK_LOCAL and does not latch sqlHydrated=true
    const workerStatePath = path.join(workerDir, 'gen_state.json');
    let serveCorrupt = true;
    const validGenState: AgentForecastGenerationState = {
      schemaVersion: 1,
      totalCycles: 3,
      totalForecastsRecorded: 12,
      scannerUniverseHash: null,
      lastCycleStartedAtUtc: '2026-12-29T10:00:00.000Z',
      lastCycleCompletedAtUtc: '2026-12-29T10:01:00.000Z',
      lastCycleStatus: 'SUCCESS',
      sessionDate: '2026-12-29',
      completedSessionDate: '2026-12-29',
      lastSymbol: null,
      lastStatus: 'SUCCESS',
      lastAttemptAt: '2026-12-29T10:00:00.000Z',
      lastError: null,
      retryable: false,
      retryQueue: [],
      unresolvedSymbols: [],
    };
    const retryingWorker = createAgentForecastGenerationWorker({
      ledger: localLedger,
      statePath: workerStatePath,
      sqlStore: {
        async read() {
          return serveCorrupt
            ? ({ corrupt: true } as unknown as AgentForecastGenerationState)
            : validGenState;
        },
        async write() {
          return undefined;
        },
      },
    });
    const badHyd = await retryingWorker.hydrateFromSql();
    assert.equal(badHyd.status, 'FALLBACK_LOCAL');
    assert.equal(badHyd.error, 'CORRUPT_SQL_CHECKPOINT');

    // Recover once SQL becomes valid: getStatus() calls ensureHydrated() which must retry because sqlHydrated stayed false
    serveCorrupt = false;
    const recoveredStatus = await retryingWorker.getStatus();
    assert.equal(recoveredStatus.totalCycles, 3);
    assert.equal(recoveredStatus.totalForecastsRecorded, 12);

    // 5) Brain Brief: corrupt SQL row must fail safe with CORRUPT_SQL_BRAIN_BRIEF without overwriting valid local file
    const briefPath = getBriefFilePath(brainDir);
    fs.writeFileSync(
      briefPath,
      JSON.stringify({
        schemaVersion: 1,
        lastProcessedSessionDate: '2026-12-29',
        lastUpdatedUtc: '2026-12-29T10:30:00.000Z',
        marketRegime: 'UPTREND_CONFIRMED',
        synthesisMode: 'DETERMINISTIC_FALLBACK',
      }),
      'utf8',
    );
    const corruptBriefRes = await hydrateBrainBriefFromSql({
      brainDir,
      sqlStore: {
        async read() {
          return 'not-an-object' as unknown as BrainBriefSnapshot;
        },
        async write() {
          throw new Error('should not be called');
        },
      },
    });
    assert.equal(corruptBriefRes.status, 'FALLBACK_LOCAL');
    assert.equal(corruptBriefRes.error, 'CORRUPT_SQL_BRAIN_BRIEF');
    assert.equal(corruptBriefRes.sessionDate, '2026-12-29');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cbDir, { recursive: true, force: true });
    fs.rmSync(ledgerDir, { recursive: true, force: true });
    fs.rmSync(workerDir, { recursive: true, force: true });
    fs.rmSync(brainDir, { recursive: true, force: true });
  }
});

function reorderKeysReverse<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => reorderKeysReverse(item)) as unknown as T;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src).reverse()) {
    out[key] = reorderKeysReverse(src[key]);
  }
  return out as T;
}

test('SQL-DUR-01: canonical JSON hashing is immune to jsonb key reordering, preserves array order, rejects cycles, and merges 404 SQL vs 197 local forecasts without false conflicts', async () => {
  // Nested object key reordering produces identical canonical strings & hashes
  const objA = { z: 1, a: { y: true, b: [1, 2, { d: 'x', c: null }] } };
  const objB = { a: { b: [1, 2, { c: null, d: 'x' }], y: true }, z: 1 };
  assert.equal(canonicalJsonStringify(objA), canonicalJsonStringify(objB));
  assert.equal(canonicalJsonHash(objA), canonicalJsonHash(objB));

  // Array order MUST remain significant
  assert.notEqual(canonicalJsonHash([1, 2]), canonicalJsonHash([2, 1]));

  // Equivalent numeric zero normalized; unsupported/cyclic values throw
  assert.equal(canonicalJsonHash(-0), canonicalJsonHash(0));
  assert.throws(() => canonicalJsonStringify(Number.NaN), /FORECAST_LEDGER_VALUE_NOT_SERIALIZABLE/);
  assert.throws(() => canonicalJsonStringify(undefined), /FORECAST_LEDGER_VALUE_NOT_SERIALIZABLE/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJsonStringify(cyclic), /FORECAST_LEDGER_VALUE_NOT_SERIALIZABLE/);

  // Simulate PostgreSQL jsonb key reordering on 404 ISSUED forecasts vs 197 local forecasts (pure offline mock)
  const dir = makeTempDir('aimi-sql-dur-01-');
  try {
    const ledgerPath = path.join(dir, 'ledger.json');
    const localOnly = createAgentForecastLedger({
      ledgerPath,
      sqlStore: null,
      now: () => new Date('2026-12-29T11:30:00.000Z'),
    });
    const all404: AgentForecastLedgerEvent[] = [];
    for (let i = 0; i < 404; i += 1) {
      const sym = `SYM${String(i).padStart(3, '0')}`;
      const issue = makeForecastIssue(sym, 1);
      if (i < 197) {
        all404.push((await localOnly.issue(issue)).event);
      } else {
        all404.push({
          schemaVersion: 1,
          recordId: crypto
            .createHash('sha256')
            .update(JSON.stringify({ forecastId: issue.forecastId, eventType: 'ISSUED' }))
            .digest('hex'),
          forecastId: issue.forecastId,
          eventType: 'ISSUED',
          recordedAtUtc: '2026-12-29T11:30:00.000Z',
          issue,
        });
      }
    }
    assert.equal(localOnly.read().events.length, 197);

    // Every SQL event returned has reversed nested key order (simulating PG jsonb)
    const reorderedSqlEvents = all404.map((ev) => reorderKeysReverse(structuredClone(ev)));

    // mergeImmutableForecastEvents accepts reordered equivalent payload without false conflict
    const mergedDup = mergeImmutableForecastEvents([reorderedSqlEvents[0]!], [all404[0]!]);
    assert.equal(mergedDup.addedCount, 0);
    assert.equal(mergedDup.merged.length, 1);

    // Genuinely different payload still throws FORECAST_LEDGER_EVENT_CONFLICT
    const tampered = structuredClone(all404[0]!);
    tampered.issue = { ...tampered.issue!, pPositivePct: 99 };
    assert.throws(
      () => mergeImmutableForecastEvents([reorderedSqlEvents[0]!], [tampered]),
      /FORECAST_LEDGER_EVENT_CONFLICT/,
    );

    const hydratedLedger = createAgentForecastLedger({
      ledgerPath,
      sqlStore: {
        async listEvents() {
          return reorderedSqlEvents;
        },
        async upsertEvents(events) {
          return events.length;
        },
      },
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });
    const res = await hydratedLedger.hydrateFromSql();
    assert.equal(res.status, 'SQL_HYDRATED');
    assert.equal(res.error, undefined);
    assert.equal(res.totalEvents, 404);
    assert.equal(hydratedLedger.read().events.length, 404);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQL-DUR-02: agentForecastLedger re-throws immutability conflicts without silent local-only write, while ordinary SQL failures fall back', async () => {
  const dir = makeTempDir('aimi-sql-dur-02-');
  try {
    const ledgerPath = path.join(dir, 'ledger.json');
    for (const conflictCode of ['FORECAST_LEDGER_EVENT_CONFLICT', 'FORECAST_ALREADY_TERMINAL'] as const) {
      const ledger = createAgentForecastLedger({
        ledgerPath,
        sqlStore: {
          async listEvents() {
            return [];
          },
          async upsertEvents() {
            throw new Error(conflictCode);
          },
        },
        now: () => new Date('2026-12-29T11:30:00.000Z'),
      });
      await assert.rejects(() => ledger.issue(makeForecastIssue(`ERR${conflictCode.slice(0, 3)}`, 1)), new RegExp(conflictCode));
      assert.equal(ledger.read().events.length, 0, `${conflictCode} must not write silently to local disk`);
    }

    // Ordinary connectivity error still falls back cleanly to local JSON + .bak
    const offlineLedger = createAgentForecastLedger({
      ledgerPath,
      sqlStore: {
        async listEvents() {
          return [];
        },
        async upsertEvents() {
          throw new Error('ECONNREFUSED');
        },
      },
      now: () => new Date('2026-12-29T11:30:00.000Z'),
    });
    const offlineRes = await offlineLedger.issue(makeForecastIssue('OFFLINECO', 1));
    assert.equal(offlineRes.duplicate, false);
    assert.equal(offlineLedger.read().events.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQL-DUR-03: hydrateBrainBriefFromSql enforces strict BrainBriefSnapshot schema validation', async () => {
  const brainDir = makeTempDir('aimi-sql-dur-03-');
  try {
    const briefPath = getBriefFilePath(brainDir);
    const validLocal: BrainBriefSnapshot = {
      schemaVersion: 1,
      lastProcessedSessionDate: '2026-12-29',
      lastUpdatedUtc: '2026-12-29T10:30:00.000Z',
      marketRegime: 'UPTREND_CONFIRMED',
      previousMarketRegime: null,
      regimeShifted: false,
      synthesisMode: 'DETERMINISTIC_FALLBACK',
      executiveBrief: 'Valid local brief',
      hasGeminiKey: false,
      telegramDigestSent: false,
      lastTelegramDigestSessionDate: null,
      anomalies: [],
      departments: {
        radarLogbookDesk: null,
        institutionalDesk: null,
        volatilityBreakoutDesk: null,
        sectorWatchDesk: null,
        strategyDiscoveryDesk: null,
      },
    };
    fs.writeFileSync(briefPath, JSON.stringify(validLocal, null, 2), 'utf8');

    const malformedPayloads: unknown[] = [
      { foo: 'bar' },
      { lastUpdatedUtc: 'bad' },
      { schemaVersion: 1, lastUpdatedUtc: '2026-12-30T10:00:00.000Z' }, // missing required fields
      { ...validLocal, lastUpdatedUtc: '2026-12-30T10:00:00.000Z', departments: { invalid: true } }, // invalid departments
    ];

    for (const bad of malformedPayloads) {
      const res = await hydrateBrainBriefFromSql({
        brainDir,
        sqlStore: {
          async read() {
            return bad as BrainBriefSnapshot;
          },
          async write() {
            throw new Error('should not write on corrupt SQL');
          },
        },
      });
      assert.equal(res.status, 'FALLBACK_LOCAL');
      assert.equal(res.error, 'CORRUPT_SQL_BRAIN_BRIEF');
      assert.equal(loadCachedBrainBrief(brainDir).executiveBrief, 'Valid local brief');
    }

    // Valid newer complete snapshot IS hydrated
    const validNewer: BrainBriefSnapshot = {
      ...validLocal,
      lastProcessedSessionDate: '2026-12-30',
      lastUpdatedUtc: '2026-12-30T10:00:00.000Z',
      executiveBrief: 'Hydrated newer brief',
    };
    const okRes = await hydrateBrainBriefFromSql({
      brainDir,
      sqlStore: {
        async read() {
          return validNewer;
        },
        async write() {
          return undefined;
        },
      },
    });
    assert.equal(okRes.status, 'SQL_HYDRATED');
    assert.equal(loadCachedBrainBrief(brainDir).executiveBrief, 'Hydrated newer brief');
  } finally {
    fs.rmSync(brainDir, { recursive: true, force: true });
  }
});

test('SQL-DUR-04: agentForecastLedger retries lazy hydration on async mutations after outage and lifecycle worker preserves sync getStatus + adds getHydratedStatus', async () => {
  const dir = makeTempDir('aimi-sql-dur-04-');
  const lifeDir = makeTempDir('aimi-sql-dur-04-life-');
  try {
    const ledgerPath = path.join(dir, 'ledger.json');
    const preExistingIssue = makeForecastIssue('PREEXIST', 1);
    const preExistingEv: AgentForecastLedgerEvent = {
      schemaVersion: 1,
      recordId: crypto
        .createHash('sha256')
        .update(JSON.stringify({ forecastId: preExistingIssue.forecastId, eventType: 'ISSUED' }))
        .digest('hex'),
      forecastId: preExistingIssue.forecastId,
      eventType: 'ISSUED',
      recordedAtUtc: '2026-12-29T11:00:00.000Z',
      issue: preExistingIssue,
    };

    const sqlEvents = new Map<string, AgentForecastLedgerEvent>([[preExistingEv.recordId, preExistingEv]]);
    let sqlAvailable = false;
    let listCalls = 0;

    const ledger = createAgentForecastLedger({
      ledgerPath,
      sqlStore: {
        async listEvents() {
          listCalls += 1;
          if (!sqlAvailable) throw new Error('temporary SQL outage');
          return Array.from(sqlEvents.values());
        },
        async upsertEvents(events) {
          for (const ev of events) sqlEvents.set(ev.recordId, ev);
          return events.length;
        },
      },
      now: () => new Date('2026-12-29T12:00:00.000Z'),
    });

    // Initial hydration fails -> must NOT latch hydratedOnce
    const firstHyd = await ledger.hydrateFromSql();
    assert.equal(firstHyd.status, 'FALLBACK_LOCAL');

    // SQL recovers; concurrent async mutations must share single-flight retry hydration and reconcile PREEXIST without dupes
    sqlAvailable = true;
    const newIssue = makeForecastIssue('NEWCO', 1);
    const [r1, r2] = await Promise.all([ledger.issue(newIssue), ledger.issue(newIssue)]);
    assert.equal(listCalls, 2); // 1 failed + 1 single-flight retry
    assert.ok(r1.duplicate || r2.duplicate);
    assert.equal(ledger.read().events.length, 2);
    assert.equal(sqlEvents.size, 2);

    // Lifecycle worker: sync getStatus() preserved + async getHydratedStatus() retries after outage
    let lifeSqlUp = false;
    const remoteState: AgentForecastLifecycleState = {
      schemaVersion: 1,
      lastProcessedForecastId: preExistingIssue.forecastId,
      totalCycles: 7,
      totalResolved: 2,
      lastCycleAt: '2026-12-29T12:00:00.000Z',
      lastError: null,
      lastResult: null,
    };
    const lifeWorker = createAgentForecastLifecycleWorker({
      ledger,
      statePath: path.join(lifeDir, 'life.json'),
      sqlStore: {
        async read() {
          if (!lifeSqlUp) throw new Error('life sql down');
          return remoteState;
        },
        async write() {
          return undefined;
        },
      },
    });
    assert.equal((await lifeWorker.hydrateFromSql()).status, 'FALLBACK_LOCAL');
    assert.equal(lifeWorker.getStatus().totalCycles, 0); // synchronous API unchanged
    lifeSqlUp = true;
    const hydratedStatus = await lifeWorker.getHydratedStatus();
    assert.equal(hydratedStatus.totalCycles, 7);
    assert.equal(hydratedStatus.totalResolved, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(lifeDir, { recursive: true, force: true });
  }
});

test('SQL-DUR-05: dedupeForecastLedgerEventRows accepts identical or key-reordered duplicates and rejects conflicting payloads', () => {
  const issue = makeForecastIssue('DEDUPECO', 1);
  const ev: AgentForecastLedgerEvent = {
    schemaVersion: 1,
    recordId: crypto
      .createHash('sha256')
      .update(JSON.stringify({ forecastId: issue.forecastId, eventType: 'ISSUED' }))
      .digest('hex'),
    forecastId: issue.forecastId,
    eventType: 'ISSUED',
    recordedAtUtc: '2026-12-29T11:30:00.000Z',
    issue,
  };
  const reordered = reorderKeysReverse(structuredClone(ev));

  // Identical payload
  assert.equal(dedupeForecastLedgerEventRows([{ eventsJson: [ev] }, { eventsJson: [ev] }]).length, 1);
  // Key-reordered equivalent jsonb payload
  assert.equal(dedupeForecastLedgerEventRows([{ eventsJson: [ev] }, { eventsJson: [reordered] }]).length, 1);
  // Genuinely conflicting payload throws FORECAST_LEDGER_EVENT_CONFLICT
  const conflict = structuredClone(ev);
  conflict.issue = { ...conflict.issue!, pPositivePct: 12 };
  assert.throws(
    () => dedupeForecastLedgerEventRows([{ eventsJson: [ev] }, { eventsJson: [conflict] }]),
    /FORECAST_LEDGER_EVENT_CONFLICT/,
  );
});

