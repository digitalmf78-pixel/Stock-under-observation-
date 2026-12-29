import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAgentBrainForecastContextBuilder,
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
      calibrationSummaries: () => [calibration],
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
    issuedAtUtc: '2026-12-28T10:00:00.000Z',
  })));
  const build = createAgentBrainForecastContextBuilder({
    maxLedgerEvents: 500,
    now: () => new Date('2026-12-29T11:00:00.000Z'),
    ledger: {
      list: ({ limit = 500, offset = 0 } = {}) => rows.slice(offset, offset + limit),
      calibrationSummaries: () => [],
    },
  });
  const result = build(['INFY']);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.truncated, true);
});
