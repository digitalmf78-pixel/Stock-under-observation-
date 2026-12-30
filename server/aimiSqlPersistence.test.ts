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
