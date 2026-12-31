import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAgentBrainForecastContextBuilder,
  resolveBrainEvidenceProvenance,
} from './agentBrainForecastContext.ts';
import type {
  AgentForecastCalibrationSummary,
  AgentForecastIssue,
  AgentForecastLedgerEvent,
} from './agentForecastLedger.ts';

const HASH = 'a'.repeat(64);

function issue(overrides: Partial<AgentForecastIssue> = {}): AgentForecastIssue {
  return {
    forecastId: HASH,
    symbol: 'INFY',
    horizon: 3,
    target: 'CLOSE_ABOVE_BASELINE',
    pPositivePct: 62,
    confidenceInterval95Pct: { lowerPct: 48, upperPct: 74 },
    effectiveSampleSize: 54,
    modelId: 'price-analogue',
    modelVersion: 'v1',
    probabilityBasis: 'DETERMINISTIC_MODEL',
    issuedAtUtc: '2026-12-28T10:00:00.000Z',
    asOfSessionDate: '2026-12-28',
    baselineClose: 1500,
    featureSchemaVersion: 'v1',
    trainingDataCutoffDate: '2026-12-28',
    trainingDatasetHash: HASH,
    trainingWindowDefinition: 'validated EQ sessions',
    featureSnapshot: { r5: 1.2 },
    evidenceRefs: [{
      refType: 'AGENT_EVENT',
      refId: 'event-1',
      source: 'NSE',
      sourceEventTimeUtc: '2026-12-28T07:00:00.000Z',
      observedAtUtc: '2026-12-28T07:10:00.000Z',
      sourceUrl: 'https://www.nseindia.com/example',
      contentHash: null,
      verification: 'OFFICIAL_PRIMARY',
      freshness: 'FRESH',
    }],
    sampleCount: 120,
    distinctSymbolCount: 30,
    sampleQuality: 'PROVISIONAL',
    limitations: ['price-only outcome'],
    counterEvidence: ['mixed breadth'],
    invalidationConditions: ['new data quality issue'],
    ...overrides,
  };
}

function event(
  eventType: AgentForecastLedgerEvent['eventType'],
  forecastIssue: AgentForecastIssue,
  overrides: Partial<AgentForecastLedgerEvent> = {},
): AgentForecastLedgerEvent {
  return {
    schemaVersion: 1,
    recordId: forecastIssue.forecastId + '-' + eventType,
    forecastId: forecastIssue.forecastId,
    eventType,
    recordedAtUtc: eventType === 'ISSUED' ? forecastIssue.issuedAtUtc : '2026-12-29T10:00:00.000Z',
    ...(eventType === 'ISSUED' ? { issue: forecastIssue } : {}),
    ...(eventType === 'RESOLVED' ? {
      resolution: {
        outcome: 1,
        baselineSessionDate: '2026-12-28',
        exitSessionDate: '2026-12-31',
        baselineClose: 1500,
        exitClose: 1530,
        forwardSessionCount: 3,
        forwardSessionDates: ['2026-12-29', '2026-12-30', '2026-12-31'],
        priceSource: 'EXISTING_NSE_BHAVCOPY_EOD',
        resolvedAtUtc: '2026-12-31T10:00:00.000Z',
      },
    } : {}),
    ...overrides,
  } as AgentForecastLedgerEvent;
}

const calibration: AgentForecastCalibrationSummary = {
  horizon: 3,
  modelId: 'price-analogue',
  modelVersion: 'v1',
  resolvedCount: 40,
  distinctSymbolCount: 20,
  independentResolvedCount: 36,
  overlappingForecastCount: 4,
  expectedCalibrationErrorPct: 8.5,
  brierScore: 0.21,
  sampleQuality: 'PROVISIONAL',
  overlappingWindowCorrelationWarning: true,
  bins: [],
};

test('Brain context includes latest eligible forecast, evidence and calibration without changing probabilities', () => {
  const older = issue({ forecastId: 'b'.repeat(64), issuedAtUtc: '2026-12-27T10:00:00.000Z' });
  const latest = issue({ issuedAtUtc: '2026-12-28T10:00:00.000Z' });
  const events = [event('ISSUED', older), event('ISSUED', latest), event('RESOLVED', latest)];
  let listCalls = 0;
  let calibrationCutoff: string | undefined;
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      list: ({ limit = 500, offset = 0 } = {}) => {
        listCalls += 1;
        return events.slice(offset, offset + limit);
      },
      calibrationSummaries: (options) => {
        calibrationCutoff = options?.asOfCutoffUtc;
        return [calibration];
      },
    },
  });

  const result = build(['infy', 'INFY', 'bad symbol'], { asOfCutoffUtc: '2026-12-29T00:00:00.000Z' });
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.requestedSymbols.length, 1);
  assert.equal(result.forecasts.length, 1);
  assert.equal(result.forecasts[0]?.forecastId, latest.forecastId);
  assert.equal(result.forecasts[0]?.probabilityPct, 62);
  assert.equal(result.forecasts[0]?.lifecycle, 'ISSUED');
  assert.equal(result.forecasts[0]?.resolvedOutcome, null);
  assert.equal(result.forecasts[0]?.evidenceRefs[0]?.refId, 'event-1');
  assert.equal(result.calibration.length, 1);
  assert.equal(result.calibration[0]?.expectedCalibrationErrorPct, 8.5);
  assert.equal(calibrationCutoff, '2026-12-29T00:00:00.000Z');
  assert.ok(result.limitations.some((item) => item.includes('strictly point-in-time descriptive metrics')));
  assert.ok(result.limitations.some((item) => item.includes('does not establish causation')));
  assert.equal(listCalls, 1);
});

test('Brain context excludes forecasts issued after its point-in-time cutoff', () => {
  const future = issue({ issuedAtUtc: '2026-12-29T10:00:00.000Z' });
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      list: () => [event('ISSUED', future)],
      calibrationSummaries: (options) => options?.asOfCutoffUtc === '2026-12-29T09:00:00.000Z' ? [] : [calibration],
    },
  });
  const result = build(['INFY'], { asOfCutoffUtc: '2026-12-29T09:00:00.000Z' });
  assert.equal(result.forecasts.length, 0);
  assert.equal(result.calibration.length, 0);
  assert.equal(result.status, 'PARTIAL');
});

test('Brain context excludes forecasts ingested into the ledger after the requested cutoff', () => {
  const forecast = issue({ issuedAtUtc: '2026-12-28T10:00:00.000Z' });
  const lateLedgerIssue = event('ISSUED', forecast, { recordedAtUtc: '2026-12-30T10:00:00.000Z' });
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-31T11:00:00.000Z'),
    ledger: {
      list: () => [lateLedgerIssue],
      calibrationSummaries: () => [],
    },
  });
  const result = build(['INFY'], { asOfCutoffUtc: '2026-12-29T00:00:00.000Z' });
  assert.equal(result.forecasts.length, 0);
  assert.equal(result.calibration.length, 0);
  assert.equal(result.status, 'PARTIAL');
});

test('Brain context does not expose lifecycle outcomes recorded after its cutoff', () => {
  const forecast = issue();
  const issued = event('ISSUED', forecast);
  const resolved = event('RESOLVED', forecast, { recordedAtUtc: '2026-12-30T10:00:00.000Z' });
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-31T11:00:00.000Z'),
    ledger: {
      list: () => [issued, resolved],
      calibrationSummaries: () => [],
    },
  });
  const result = build(['INFY'], { asOfCutoffUtc: '2026-12-29T00:00:00.000Z' });
  assert.equal(result.forecasts[0]?.lifecycle, 'ISSUED');
  assert.equal(result.forecasts[0]?.resolvedOutcome, null);
  assert.equal(result.calibration.length, 0);
});

test('Brain context fails closed when ledger read fails', () => {
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      list: () => { throw new Error('corrupt ledger'); },
      calibrationSummaries: () => [],
    },
  });
  const result = build(['INFY']);
  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(result.forecasts.length, 0);
  assert.ok(result.limitations[0]?.includes('could not be read'));
});

test('Brain context marks bounded ledger scan as partial', () => {
  const rows = Array.from({ length: 501 }, (_, i) => event('ISSUED', issue({
    forecastId: i.toString(16).padStart(64, '0'),
    issuedAtUtc: new Date(Date.parse('2026-12-28T10:00:00.000Z') + i * 60_000).toISOString(),
  })));
  let snapshotReads = 0;
  let pagedReads = 0;
  const build = createAgentBrainForecastContextBuilder({
    maxLedgerEvents: 500,
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      read: () => { snapshotReads += 1; return { events: rows }; },
      list: () => { pagedReads += 1; return []; },
      calibrationSummaries: () => [],
    },
  });
  const result = build(['INFY']);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.truncated, true);
  assert.equal(snapshotReads, 1);
  assert.equal(pagedReads, 0);
  assert.equal(result.forecasts[0]?.forecastId, rows[rows.length - 1]?.forecastId);
});

test('Brain context preserves full counterEvidence, invalidationConditions, sourceUrl, fail-closed UNKNOWN/UNVERIFIED provenance, and read-only guard', () => {
  const richIssue = issue({
    counterEvidence: ['mixed breadth', 'benchmark weakness', 'sector outflow'],
    invalidationConditions: ['new data quality issue', 'corporate action discontinuity'],
    evidenceRefs: [
      {
        refType: 'AGENT_EVENT',
        refId: 'event-unverified',
        source: 'RSS_NEWS',
        sourceEventTimeUtc: '2026-12-28T07:00:00.000Z',
        observedAtUtc: '2026-12-28T07:10:00.000Z',
        sourceUrl: 'https://news.example.com/item-1',
        contentHash: null,
        verification: 'UNVERIFIED',
        freshness: 'FRESH',
      },
      {
        refType: 'MARKET_BENCHMARK',
        refId: 'bench-1',
        source: 'NSE_BHAVCOPY',
        sourceEventTimeUtc: '2026-12-28T09:30:00.000Z',
        observedAtUtc: '2026-12-28T10:00:00.000Z',
        sourceUrl: null,
        contentHash: null,
        verification: 'NOT_APPLICABLE',
        freshness: 'FRESH',
      },
      {
        refType: 'CORPORATE_FILING',
        refId: 'filing-1',
        source: 'NSE_FILING',
        sourceEventTimeUtc: '2026-12-28T08:00:00.000Z',
        observedAtUtc: '2026-12-28T08:05:00.000Z',
        sourceUrl: 'https://www.nseindia.com/filing-1',
        contentHash: null,
        verification: 'OFFICIAL_PRIMARY',
        freshness: 'FRESH',
      },
      {
        refType: 'CORPORATE_FILING',
        refId: 'filing-no-url',
        source: 'NSE_FILING',
        sourceEventTimeUtc: '2026-12-28T08:10:00.000Z',
        observedAtUtc: '2026-12-28T08:15:00.000Z',
        sourceUrl: null,
        contentHash: null,
        verification: 'OFFICIAL_PRIMARY',
        freshness: 'FRESH',
      },
    ],
  });
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      read: () => ({ events: [event('ISSUED', richIssue)] }),
      list: () => [event('ISSUED', richIssue)],
      calibrationSummaries: () => [calibration],
    },
  });
  const result = build(['INFY'], { asOfCutoffUtc: '2026-12-29T00:00:00.000Z' });
  const forecast = result.forecasts[0];
  assert.ok(forecast);
  assert.deepEqual(forecast.counterEvidence, ['mixed breadth', 'benchmark weakness', 'sector outflow']);
  assert.deepEqual(forecast.invalidationConditions, ['new data quality issue', 'corporate action discontinuity']);
  assert.equal(forecast.evidenceRefs[0]?.sourceUrl, 'https://news.example.com/item-1');
  assert.equal(forecast.evidenceRefs[0]?.sourceVerification, 'UNVERIFIED');
  assert.equal(forecast.evidenceRefs[0]?.impactDirection, 'UNKNOWN');
  assert.equal(forecast.evidenceRefs[1]?.sourceVerification, 'UNVERIFIED');
  assert.equal(forecast.evidenceRefs[1]?.impactDirection, 'UNKNOWN');
  assert.equal(forecast.evidenceRefs[2]?.sourceVerification, 'OFFICIAL_PRIMARY');
  assert.equal(forecast.evidenceRefs[2]?.impactDirection, 'UNKNOWN');
  assert.equal(forecast.evidenceRefs[3]?.sourceUrl, null);
  assert.equal(forecast.evidenceRefs[3]?.sourceVerification, 'UNVERIFIED');
  assert.equal(forecast.evidenceRefs[3]?.impactDirection, 'UNKNOWN');
  assert.deepEqual(result.evidenceGuard, {
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    autoPromoteBlocked: true,
    confidenceCapPct: 50,
  });
});



test('Brain context marks symbol truncation as PARTIAL instead of silently omitting Scanner symbols', () => {
  const symbols = Array.from({ length: 61 }, (_, index) => `SYM${String(index + 1).padStart(2, '0')}`);
  const build = createAgentBrainForecastContextBuilder({
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      read: () => ({ events: [] }),
      list: () => [],
      calibrationSummaries: () => [],
    },
  });
  const result = build(symbols);
  assert.equal(result.requestedSymbols.length, 60);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.truncated, true);
  assert.ok(result.limitations.some((item) => item.includes('61 valid symbols')));
});


test('Brain evidence provenance rejects malformed, credential-bearing, and non-HTTPS source URLs', () => {
  const base = {
    refType: 'CORPORATE_FILING' as const,
    refId: 'filing-url-check',
    source: 'NSE_FILING',
    sourceEventTimeUtc: '2026-12-28T08:00:00.000Z',
    observedAtUtc: '2026-12-28T08:05:00.000Z',
    contentHash: null,
    verification: 'OFFICIAL_PRIMARY' as const,
    freshness: 'FRESH' as const,
    impactDirection: 'POSITIVE' as const,
  };
  for (const sourceUrl of [
    'not-a-url',
    'http://www.nseindia.com/filing',
    'https://user:secret@nseindia.com/filing',
    'https://',
    `https://nseindia.com/${'x'.repeat(2050)}`,
  ]) {
    const result = resolveBrainEvidenceProvenance({ ...base, sourceUrl });
    assert.equal(result.sourceUrl, null);
    assert.equal(result.sourceVerification, 'UNVERIFIED');
    assert.equal(result.impactDirection, 'UNKNOWN');
  }
});
