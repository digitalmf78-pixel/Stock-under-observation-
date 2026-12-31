import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentCauseAssessmentService } from './agentCauseAssessmentService.ts';
import type { AgentEventCaseRecord } from './agentEventCasebook.ts';
import type { AgentEventPriceContext } from './agentPriceContext.ts';
import type { NiftyBenchmarkSeriesCache } from './niftyRelativeStrength.ts';
import type { AgentBenchmarkSeries } from './agentBenchmarkContext.ts';
import type { AgentSectorBenchmarkMapping } from './agentSectorBenchmarkMapping.ts';
import { agentScannerAdapter, type AgentScannerRow, type AgentScannerSnapshot } from './agentScannerAdapter.ts';

const id = (c: string) => c.repeat(64);
const price: AgentEventPriceContext = {
  schemaVersion: 1, eventId: id('a'), symbol: 'ABC',
  sourceEventTimeUtc: '2026-12-01T03:00:00.000Z',
  priceSource: 'EXISTING_NSE_BHAVCOPY_EOD', asOfSessionDate: '2026-12-08',
  eventLocalDate: '2026-12-01', eventLocalTime: '08:30',
  alignment: 'SAME_DATE', eventSessionDate: '2026-12-01',
  baselineSessionDate: '2026-11-30', baselineClose: 100,
  eventSessionClose: 103, eventSessionReturnPct: 3,
  returnAfter1SessionPct: 2, returnAfter3SessionsPct: 3,
  returnAfter5SessionsPct: 4, maxFavorableExcursion5SessionsPct: 5,
  maxAdverseExcursion5SessionsPct: -1, observedSessionCount: 5,
  lastObservedSessionDate: '2026-12-07', quarantinedAtDate: null,
  status: 'READY', timingPrecision: 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED',
  windowBasis: 'AVAILABLE_VALID_EQ_BHAVCOPY_BARS', causalStatus: 'NOT_ESTABLISHED',
};
const caseRecord: AgentEventCaseRecord = {
  schemaVersion: 1, caseId: id('c'), scopeType: 'SYMBOL', scopeKey: 'ABC',
  symbols: ['ABC'], sectors: [], anchorEventId: id('a'),
  evidence: [{
    eventId: id('a'), eventType: 'CORPORATE_ANNOUNCEMENT', source: 'NSE',
    eventTimeUtc: '2026-12-01T03:00:00.000Z', observedAtUtc: '2026-12-01T03:01:00.000Z',
    sourceUrl: 'https://example.com/notice', headline: 'Company reports new order', priceContext: price,
  }],
  firstEventTimeUtc: '2026-12-01T03:00:00.000Z', lastEventTimeUtc: '2026-12-01T03:00:00.000Z',
  lastObservedAtUtc: '2026-12-01T03:01:00.000Z', updatedAtUtc: '2026-12-08T12:00:00.000Z',
  assessmentStatus: 'EVIDENCE_LINKED', causalStatus: 'NOT_ESTABLISHED',
};

function scannerSnapshot(sector: string, sessionDate = '2026-11-30'): Extract<AgentScannerSnapshot, { status: 'READY' }> {
  const row: AgentScannerRow = {
    symbol: 'ABC',
    companyName: 'ABC Limited',
    sector,
    series: 'EQ',
    asOfSessionDate: sessionDate,
    closePrice: 100,
    changePct: 0,
    volume: 1000,
    turnoverCr: 1,
    avgTurnover20DCr: 1,
    deliveryPct: 60,
    avgDelivery5D: 60,
    rvol: 1,
    ema21: 100,
    ema44: 99,
    rsi14: 50,
    atrPct: 2,
    swingTier: 'TIER_1_READY',
    deliveryCategory: 'A_ONLY',
    liquidityPass: true,
    latestSignalSetup: null,
    latestV8Score: 70,
    sourceUpdatedAtUtc: '2026-11-30T12:00:00.000Z',
  };
  return {
    schemaVersion: 1,
    status: 'READY',
    source: 'EXISTING_NSE_SCANNER',
    readOnly: true,
    latestSessionDate: sessionDate,
    capturedAtUtc: '2026-12-01T12:00:00.000Z',
    freshnessStatus: 'NOT_EVALUATED',
    rowCount: 1,
    rows: [row],
  };
}

const marketCache: NiftyBenchmarkSeriesCache = {
  symbol: '^NSEI', source: 'Yahoo Finance (^NSEI)',
  fetchedAtUtc: '2026-12-08T12:00:00.000Z', latestDate: '2026-12-08',
  bars: [
    { date: '2026-11-30', close: 25000 },
    { date: '2026-12-01', close: 25250 },
    { date: '2026-12-02', close: 25300 },
  ],
};

test('projects price-linked symbol evidence without inventing source verification or impact direction', async () => {
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [caseRecord] },
    loadMarketBenchmarkCache: () => null,
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(assessment.causalStatus, 'NOT_ESTABLISHED');
  assert.equal(assessment.directionStatus, 'NOT_ASSESSABLE');
  assert.equal(assessment.benchmarkContexts[0]?.status, undefined);
  assert.ok(assessment.reasons.some((reason) => reason.includes('direction')));
});

test('uses only persisted official provenance and keeps event direction unknown until explicit metadata exists', async () => {
  const verifiedCase: AgentEventCaseRecord = {
    ...caseRecord,
    evidence: [{
      ...caseRecord.evidence[0]!,
      sourceVerification: 'OFFICIAL_PRIMARY',
      impactDirection: 'UNKNOWN',
      verificationReason: 'Verified NSE filing URL.',
    }],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [verifiedCase] },
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(assessment.directionStatus, 'NOT_ASSESSABLE');
});

test('related corporate-action evidence is supplied as a confounder and blocks plausible attribution', async () => {
  const withControl: AgentEventCaseRecord = {
    ...caseRecord,
    evidence: [
      { ...caseRecord.evidence[0]!, sourceVerification: 'OFFICIAL_PRIMARY', impactDirection: 'POSITIVE' },
      {
        ...caseRecord.evidence[0]!,
        eventId: id('b'),
        eventType: 'CORPORATE_ANNOUNCEMENT',
        eventTimeUtc: '2026-12-01T04:00:00.000Z',
        observedAtUtc: '2026-12-01T04:01:00.000Z',
        headline: 'ABC announces corporate action',
        eventCategory: 'CORPORATE_ACTION',
        sourceVerification: 'OFFICIAL_PRIMARY',
        impactDirection: 'UNKNOWN',
      },
    ],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [withControl] },
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'CORRELATED_ONLY');
  assert.ok(assessment.confounders.some((item) => item.includes('corporate-action')));
});

test('does not create a single-stock attribution for sector/global cases', async () => {
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [{ ...caseRecord, scopeType: 'SECTOR' }] },
  });
  assert.deepEqual(await service.listAssessments(), []);
});

test('stale or source-less primary evidence receives a data-quality control', async () => {
  const stalePrimary: AgentEventCaseRecord = {
    ...caseRecord,
    evidence: [{
      ...caseRecord.evidence[0]!,
      sourceVerification: 'OFFICIAL_PRIMARY',
      impactDirection: 'POSITIVE',
      sourceUrl: null,
      stale: true,
    }],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [stalePrimary] },
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'UNKNOWN_CAUSE');
  assert.ok(assessment.confounders.some((item) => item.includes('Primary event evidence')));
});

test('does not elevate a verified direction before sector benchmark controls are available', async () => {
  const directionKnown: AgentEventCaseRecord = {
    ...caseRecord,
    evidence: [{
      ...caseRecord.evidence[0]!,
      sourceVerification: 'OFFICIAL_PRIMARY',
      impactDirection: 'POSITIVE',
      sourceUrl: 'https://www.nseindia.com/filing',
    }],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [directionKnown] },
    loadMarketBenchmarkCache: () => marketCache,
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(assessment.benchmarkContexts[0]?.status, 'READY');
  assert.equal(assessment.benchmarkContexts[0]?.returnPct, 1);
  assert.equal(assessment.benchmarkContexts[0]?.excessReturnPct, 2);
  assert.ok(!assessment.confounders.some((item) => item.includes('broad-market benchmark')));
  assert.ok(assessment.confounders.some((item) => item.includes('sector benchmark')));
});

test('market benchmark with missing exact event session is retained as unavailable, never nearest-bar substituted', async () => {
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [caseRecord] },
    loadMarketBenchmarkCache: () => ({
      ...marketCache,
      bars: marketCache.bars.filter((bar) => bar.date !== '2026-12-01'),
    }),
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.benchmarkContexts[0]?.status, 'MISSING_EVENT_BAR');
  assert.ok(assessment.confounders.some((item) => item.includes('MISSING_EVENT_BAR')));
});


test('production default reads the existing Scanner adapter instead of silently omitting it', async () => {
  const originalReadSnapshot = agentScannerAdapter.readSnapshot;
  let called = 0;
  agentScannerAdapter.readSnapshot = async () => {
    called += 1;
    return scannerSnapshot('IT Services', '2026-11-30');
  };
  try {
    const service = createAgentCauseAssessmentService({
      casebook: { listCases: async () => [{ ...caseRecord, sectors: ['IT Services'] }] },
      loadMarketBenchmarkCache: () => null,
      sectorBenchmarkStore: {
        async getSeries(mapping: AgentSectorBenchmarkMapping): Promise<AgentBenchmarkSeries> {
          return {
            benchmarkKind: 'SECTOR_MOVE',
            benchmarkName: mapping.indexName,
            symbol: mapping.indexSymbol,
            source: 'NSE_INDICES_BHAVCOPY',
            fetchedAtUtc: '2026-12-08T12:00:00.000Z',
            asOfDate: '2026-12-01',
            bars: [
              { date: '2026-11-30', close: 25000 },
              { date: '2026-12-01', close: 25250 },
            ],
            mappingVerified: true,
            mappingVersion: mapping.mappingVersion,
            mappingSourceUrl: mapping.mappingSourceUrl,
            classificationSnapshotVerified: mapping.classificationSnapshotVerified,
            classificationSource: mapping.classificationSource,
            classificationAsOfDate: mapping.classificationAsOfDate,
            classificationSourceUpdatedAtUtc: mapping.classificationSourceUpdatedAtUtc,
          };
        },
      },
    });
    const [assessment] = await service.listAssessments();
    assert.equal(called, 1);
    assert.equal(assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE')?.status, 'READY');
  } finally {
    agentScannerAdapter.readSnapshot = originalReadSnapshot;
  }
});

test('uses exact verified sector index bars and preserves mapping provenance in the assessment', async () => {
  const sectorCase: AgentEventCaseRecord = {
    ...caseRecord,
    sectors: ['IT Services'],
    evidence: [{
      ...caseRecord.evidence[0]!,
      sourceVerification: 'OFFICIAL_PRIMARY',
      impactDirection: 'POSITIVE',
      sourceUrl: 'https://www.nseindia.com/filing',
    }],
  };
  const requestedMappings: AgentSectorBenchmarkMapping[] = [];
  let requestedDates: ReadonlyArray<string> = [];
  const sectorBenchmarkStore = {
    async getSeries(mapping: AgentSectorBenchmarkMapping, dates: ReadonlyArray<string>): Promise<AgentBenchmarkSeries> {
      requestedMappings.push(mapping);
      requestedDates = dates;
      return {
        benchmarkKind: 'SECTOR_MOVE',
        benchmarkName: mapping.indexName,
        symbol: mapping.indexSymbol,
        source: 'NSE_INDICES_BHAVCOPY',
        fetchedAtUtc: '2026-12-08T12:00:00.000Z',
        asOfDate: '2026-12-01',
        bars: [
          { date: '2026-11-30', close: 25000 },
          { date: '2026-12-01', close: 25250 },
        ],
        mappingVerified: true,
        mappingVersion: mapping.mappingVersion,
        mappingSourceUrl: mapping.mappingSourceUrl,
        classificationSnapshotVerified: mapping.classificationSnapshotVerified,
        classificationSource: mapping.classificationSource,
        classificationAsOfDate: mapping.classificationAsOfDate,
        classificationSourceUpdatedAtUtc: mapping.classificationSourceUpdatedAtUtc,
      };
    },
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [sectorCase] },
    loadMarketBenchmarkCache: () => marketCache,
    sectorBenchmarkStore,
    loadScannerSnapshot: async () => scannerSnapshot('IT Services', '2026-11-30'),
  });
  const [assessment] = await service.listAssessments();
  const sectorContext = assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE');
  assert.equal(requestedMappings[0]?.indexName, 'NIFTY IT');
  assert.deepEqual(requestedDates, ['2026-11-30', '2026-12-01']);
  assert.equal(sectorContext?.status, 'READY');
  assert.equal(sectorContext?.returnPct, 1);
  assert.equal(sectorContext?.excessReturnPct, 2);
  assert.equal(sectorContext?.mappingVersion, 'NSE_SECTOR_MAP_V1');
  assert.equal(sectorContext?.mappingSourceUrl, 'https://www.niftyindices.com/reports/historical-data');
  assert.ok(!assessment.confounders.some((item) => item.includes('sector benchmark')));
});

test('unknown or broad sector labels remain unverified and retain the sector control', async () => {
  const unknownSectorCase: AgentEventCaseRecord = { ...caseRecord, sectors: ['Industrials'] };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [unknownSectorCase] },
    loadMarketBenchmarkCache: () => marketCache,
    sectorBenchmarkStore: {
      async getSeries(): Promise<AgentBenchmarkSeries> {
        throw new Error('unmapped sector must not trigger archive fetch');
      },
    },
    loadScannerSnapshot: async () => scannerSnapshot('Industrials', '2026-11-30'),
  });
  const [assessment] = await service.listAssessments();
  const sectorContext = assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE');
  assert.equal(sectorContext?.status, 'UNVERIFIED_SECTOR_MAPPING');
  assert.ok(assessment.confounders.some((item) => item.includes('UNVERIFIED_SECTOR_MAPPING')));
});

test('mapped sector with a missing exact event bar stays unavailable without nearest-session substitution', async () => {
  const mappedSectorCase: AgentEventCaseRecord = { ...caseRecord, sectors: ['IT Services'] };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [mappedSectorCase] },
    loadMarketBenchmarkCache: () => marketCache,
    sectorBenchmarkStore: {
      async getSeries(mapping: AgentSectorBenchmarkMapping): Promise<AgentBenchmarkSeries> {
        return {
          benchmarkKind: 'SECTOR_MOVE',
          benchmarkName: mapping.indexName,
          symbol: mapping.indexSymbol,
          source: 'NSE_INDICES_BHAVCOPY',
          fetchedAtUtc: '2026-12-08T12:00:00.000Z',
          asOfDate: '2026-12-01',
          bars: [{ date: '2026-11-30', close: 25000 }],
          mappingVerified: true,
          mappingVersion: mapping.mappingVersion,
          mappingSourceUrl: mapping.mappingSourceUrl,
          classificationSnapshotVerified: mapping.classificationSnapshotVerified,
          classificationSource: mapping.classificationSource,
          classificationAsOfDate: mapping.classificationAsOfDate,
          classificationSourceUpdatedAtUtc: mapping.classificationSourceUpdatedAtUtc,
        };
      },
    },
    loadScannerSnapshot: async () => scannerSnapshot('IT Services', '2026-11-30'),
  });
  const [assessment] = await service.listAssessments();
  const sectorContext = assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE');
  assert.equal(sectorContext?.status, 'MISSING_EVENT_BAR');
  assert.ok(assessment.confounders.some((item) => item.includes('MISSING_EVENT_BAR')));
});


test('caps NSE sector archive downloads across the entire assessment request', async () => {
  const dates = [
    ['2026-11-30', '2026-12-01'],
    ['2026-11-30', '2026-12-02'],
    ['2026-11-30', '2026-12-03'],
  ] as const;
  const cases = dates.map(([baselineDate, eventDate], index): AgentEventCaseRecord => {
    const eventId = id(['b', 'd', 'e'][index]!);
    const eventTimeUtc = `${eventDate}T03:00:00.000Z`;
    const eventPrice: AgentEventPriceContext = {
      ...price,
      eventId,
      sourceEventTimeUtc: eventTimeUtc,
      eventLocalDate: eventDate,
      eventSessionDate: eventDate,
      baselineSessionDate: baselineDate,
      asOfSessionDate: eventDate,
    };
    return {
      ...caseRecord,
      caseId: id(['f', 'g', 'h'][index]!),
      sectors: ['IT Services'],
      anchorEventId: eventId,
      evidence: [{
        ...caseRecord.evidence[0]!,
        eventId,
        eventTimeUtc,
        priceContext: eventPrice,
      }],
      firstEventTimeUtc: eventTimeUtc,
      lastEventTimeUtc: eventTimeUtc,
      lastObservedAtUtc: eventTimeUtc,
      updatedAtUtc: eventTimeUtc,
    };
  });
  const requestedBudgets: number[] = [];
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => cases },
    loadMarketBenchmarkCache: () => null,
    sectorBenchmarkStore: {
      async getSeries(mapping: AgentSectorBenchmarkMapping, requested: ReadonlyArray<string>, options?: { maxFetchDates?: number }): Promise<AgentBenchmarkSeries> {
        requestedBudgets.push(options?.maxFetchDates ?? -1);
        return {
          benchmarkKind: 'SECTOR_MOVE',
          benchmarkName: mapping.indexName,
          symbol: mapping.indexSymbol,
          source: 'NSE_INDICES_BHAVCOPY',
          fetchedAtUtc: '2026-12-08T12:00:00.000Z',
          asOfDate: requested[requested.length - 1] ?? '',
          bars: requested.map((date) => ({ date, close: 25000 })),
          mappingVerified: true,
          mappingVersion: mapping.mappingVersion,
          mappingSourceUrl: mapping.mappingSourceUrl,
          classificationSnapshotVerified: mapping.classificationSnapshotVerified,
          classificationSource: mapping.classificationSource,
          classificationAsOfDate: mapping.classificationAsOfDate,
          classificationSourceUpdatedAtUtc: mapping.classificationSourceUpdatedAtUtc,
        };
      },
    },
    loadScannerSnapshot: async () => scannerSnapshot('IT Services'),
  });
  await service.listAssessments();
  assert.deepEqual(requestedBudgets, [2, 1, 1]);
  assert.ok(requestedBudgets.reduce((sum, value) => sum + value, 0) <= 4);
});


test('later Scanner classification is not backdated to an earlier event session', async () => {
  const historicalSectorCase: AgentEventCaseRecord = { ...caseRecord, sectors: ['IT Services'] };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [historicalSectorCase] },
    loadMarketBenchmarkCache: () => marketCache,
    sectorBenchmarkStore: {
      async getSeries(): Promise<AgentBenchmarkSeries> {
        throw new Error('later Scanner classification must not trigger a historical sector fetch');
      },
    },
    loadScannerSnapshot: async () => scannerSnapshot('IT Services', '2026-12-08'),
  });
  const [assessment] = await service.listAssessments();
  const sectorContext = assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE');
  assert.equal(sectorContext?.status, 'UNVERIFIED_SECTOR_MAPPING');
  assert.ok(assessment.confounders.some((item) => item.includes('UNVERIFIED_SECTOR_MAPPING')));
});


test('duplicate same-session Scanner rows cannot select an arbitrary sector mapping', async () => {
  const base = scannerSnapshot('IT Services', '2026-11-30');
  const duplicateRow = { ...base.rows[0]!, sector: 'Industrials' };
  const duplicateSnapshot: AgentScannerSnapshot = {
    ...base,
    rowCount: 2,
    rows: [...base.rows, duplicateRow],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [{ ...caseRecord, sectors: ['IT Services'] }] },
    loadMarketBenchmarkCache: () => marketCache,
    sectorBenchmarkStore: {
      async getSeries(): Promise<AgentBenchmarkSeries> {
        throw new Error('duplicate Scanner rows must not trigger sector archive fetch');
      },
    },
    loadScannerSnapshot: async () => duplicateSnapshot,
  });
  const [assessment] = await service.listAssessments();
  const sectorContext = assessment.benchmarkContexts.find((item) => item.benchmarkKind === 'SECTOR_MOVE');
  assert.equal(sectorContext?.status, 'UNVERIFIED_SECTOR_MAPPING');
  assert.ok(assessment.confounders.some((item) => item.includes('UNVERIFIED_SECTOR_MAPPING')));
});

test('legacy STOCK_NEWS aged >7 days without stale=true still receives a DATA_QUALITY control (CB-DATA-01)', async () => {
  const oldEventTime = '2025-07-22T03:00:00.000Z';
  const legacyStaleStockNews: AgentEventCaseRecord = {
    ...caseRecord,
    evidence: [{
      ...caseRecord.evidence[0]!,
      source: 'STOCK_NEWS',
      eventType: 'NEWS_ITEM',
      eventTimeUtc: oldEventTime,
      observedAtUtc: '2026-12-30T13:38:00.000Z',
      sourceVerification: 'OFFICIAL_PRIMARY',
      impactDirection: 'POSITIVE',
      sourceUrl: 'https://www.nseindia.com/filing',
      stale: false,
      priceContext: {
        ...price,
        sourceEventTimeUtc: oldEventTime,
        eventLocalDate: '2025-07-22',
        eventLocalTime: '08:30',
        eventSessionDate: '2025-07-22',
        baselineSessionDate: '2025-07-21',
        lastObservedSessionDate: '2025-07-29',
        asOfSessionDate: '2025-07-30',
      },
    }],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [legacyStaleStockNews] },
    loadMarketBenchmarkCache: () => null,
  });
  const [assessment] = await service.listAssessments();
  assert.equal(assessment.assessmentStatus, 'UNKNOWN_CAUSE');
  assert.ok(assessment.confounders.some((item) => item.includes('Primary event evidence is stale')));
});

test('deduplicates overlapping Casebook links by (scopeType, scopeKey, eventId) preferring the anchor case (CB-DATA-04)', async () => {
  const evA = id('1');
  const evB = id('2');
  const priceA: AgentEventPriceContext = { ...price, eventId: evA };
  const priceB: AgentEventPriceContext = { ...price, eventId: evB };
  const caseA: AgentEventCaseRecord = {
    ...caseRecord,
    caseId: id('a'),
    anchorEventId: evA,
    evidence: [
      { ...caseRecord.evidence[0]!, eventId: evA, priceContext: priceA },
      { ...caseRecord.evidence[0]!, eventId: evB, priceContext: priceB },
    ],
  };
  const caseB: AgentEventCaseRecord = {
    ...caseRecord,
    caseId: id('b'),
    anchorEventId: evB,
    evidence: [
      { ...caseRecord.evidence[0]!, eventId: evA, priceContext: priceA },
      { ...caseRecord.evidence[0]!, eventId: evB, priceContext: priceB },
    ],
  };
  const service = createAgentCauseAssessmentService({
    casebook: { listCases: async () => [caseA, caseB] },
    loadMarketBenchmarkCache: () => null,
  });
  const assessments = await service.listAssessments();
  assert.equal(assessments.length, 2);
  const forA = assessments.find((a) => a.primaryEventId === evA);
  const forB = assessments.find((a) => a.primaryEventId === evB);
  assert.equal(forA?.caseId, caseA.caseId);
  assert.equal(forB?.caseId, caseB.caseId);
});
