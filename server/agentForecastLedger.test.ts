import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  createAgentForecastId,
  createAgentForecastLedger,
  type AgentForecastIssue,
} from './agentForecastLedger.ts';

function makeTmpLedger(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-ledger-'));
  return { dir, file: path.join(dir, 'ledger.json') };
}

function makeBar(date: string, close: number, series: 'EQ' | 'BE' = 'EQ'): DailyBhavRow {
  return {
    symbol: 'TESTCO',
    series,
    date,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    prevClose: close - 0.25,
    avgPrice: close,
    volume: 100_000,
    turnoverLacs: 100,
    trades: 1000,
    delivQty: 60_000,
    delivPer: 60,
  } as DailyBhavRow;
}

function makeIssue(horizon: 1 | 3 | 5 | 10 | 20 = 1, pPositivePct = 60): AgentForecastIssue {
  const base = {
    symbol: 'TESTCO',
    horizon,
    target: 'CLOSE_ABOVE_BASELINE' as const,
    modelId: 'deterministic-analogue',
    modelVersion: 'v1.0.0',
    issuedAtUtc: '2026-01-05T11:00:00.000Z',
    asOfSessionDate: '2026-01-05',
  };
  return {
    forecastId: createAgentForecastId(base),
    ...base,
    pPositivePct,
    confidenceInterval95Pct: { lowerPct: 30, upperPct: 80 },
    effectiveSampleSize: 42,
    probabilityBasis: 'DETERMINISTIC_MODEL',
    baselineClose: 100,
    featureSchemaVersion: 'scanner-feature-v1',
    trainingDataCutoffDate: '2026-01-05',
    trainingDatasetHash: crypto.createHash('sha256').update('dataset-v1').digest('hex'),
    trainingWindowDefinition: 'PREVIOUS_252_VALIDATED_EQ_SESSIONS_ONLY',
    featureSnapshot: { rvol: 1.5, rsi14: 55 },
    evidenceRefs: [],
    sampleCount: 50,
    distinctSymbolCount: 25,
    sampleQuality: 'PROVISIONAL',
    limitations: ['Research-only probability'],
    counterEvidence: ['Market benchmark may reverse'],
    invalidationConditions: ['Unverified price discontinuity'],
  };
}

test('forecast ledger validates and persists uncertainty diagnostics', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const issue = makeIssue();
    await ledger.issue(issue);
    const persisted = ledger.read().events[0]?.issue;
    assert.deepEqual(persisted?.confidenceInterval95Pct, { lowerPct: 30, upperPct: 80 });
    assert.equal(persisted?.effectiveSampleSize, 42);
    const invalid = { ...makeIssue(), confidenceInterval95Pct: { lowerPct: 90, upperPct: 10 } };
    await assert.rejects(() => ledger.issue(invalid), /INVALID_FORECAST_ISSUE/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('forecast issue is append-only and duplicate issue is idempotent', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const issue = makeIssue();
    const first = await ledger.issue(issue);
    const second = await ledger.issue(issue);
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(ledger.read().events.length, 1);
    assert.equal(ledger.read().events[0].eventType, 'ISSUED');
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('concurrent issue attempts for the same symbol, horizon, model version and EOD session are atomically deduplicated', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const firstIssue = makeIssue();
    const secondBase = {
      ...firstIssue,
      issuedAtUtc: '2026-01-05T11:05:00.000Z',
      pPositivePct: 63,
    };
    const secondIssue = {
      ...secondBase,
      forecastId: createAgentForecastId({
        symbol: secondBase.symbol,
        horizon: secondBase.horizon,
        target: secondBase.target,
        modelId: secondBase.modelId,
        modelVersion: secondBase.modelVersion,
        issuedAtUtc: secondBase.issuedAtUtc,
        asOfSessionDate: secondBase.asOfSessionDate,
      }),
    };
    const results = await Promise.all([ledger.issue(firstIssue), ledger.issue(secondIssue)]);
    assert.equal(results.filter(result => !result.duplicate).length, 1);
    assert.equal(results.filter(result => result.duplicate).length, 1);
    assert.equal(ledger.read().events.length, 1);
    assert.equal(ledger.read().events[0]?.eventType, 'ISSUED');
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('concurrent conflicting payloads for one forecast ID are rejected rather than deduplicated', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const issue = makeIssue();
    const conflicting = { ...issue, pPositivePct: 61 };
    const results = await Promise.allSettled([ledger.issue(issue), ledger.issue(conflicting)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    const rejected = results.find(result => result.status === 'rejected');
    assert.match(rejected?.status === 'rejected' ? String(rejected.reason) : '', /FORECAST_(?:LEDGER_EVENT|ID)_CONFLICT/);
    assert.equal(ledger.read().events.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('forecast resolves only after exactly N subsequent unique EQ sessions', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-12T12:00:00.000Z') });
    const issue = makeIssue(3);
    await ledger.issue(issue);
    const history = [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
      makeBar('2026-01-07', 99),
      makeBar('2026-01-08', 102),
      makeBar('2026-01-08', 800, 'BE'),
    ];
    const result = await ledger.resolveFromBars(issue.forecastId, history, '2026-01-12');
    assert.equal(result.status, 'RESOLVED');
    if (result.status === 'RESOLVED') {
      assert.equal(result.event.resolution?.forwardSessionCount, 3);
      assert.deepEqual(result.event.resolution?.forwardSessionDates, ['2026-01-06', '2026-01-07', '2026-01-08']);
      assert.equal(result.event.resolution?.outcome, 1);
    }
    assert.equal(ledger.read().events.length, 2);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('forecast remains unresolved when horizon is not mature', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue(5);
    await ledger.issue(issue);
    const result = await ledger.resolveFromBars(issue.forecastId, [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
      makeBar('2026-01-07', 102),
    ], '2026-01-07');
    assert.deepEqual(result, { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 2 });
    assert.equal(ledger.read().events.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('resolution cutoff prevents using future bars beyond the caller as-of date', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue(3);
    await ledger.issue(issue);
    const result = await ledger.resolveFromBars(issue.forecastId, [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
      makeBar('2026-01-07', 102),
      makeBar('2026-01-08', 103),
    ], '2026-01-07');
    assert.deepEqual(result, { status: 'WAITING_FOR_MATURITY', requiredSessions: 3, availableSessions: 2 });
    assert.equal(ledger.read().events.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('duplicate EQ sessions block resolution but BE rows do not enter the horizon', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue(1);
    await ledger.issue(issue);
    const result = await ledger.resolveFromBars(issue.forecastId, [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
      makeBar('2026-01-06', 101.5),
    ], '2026-01-12');
    assert.deepEqual(result, { status: 'DATA_QUALITY_BLOCKED', reason: 'DUPLICATE_EQ_SESSION' });
    assert.equal(ledger.read().events.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('calibration uses Brier score and keeps horizon/model versions isolated', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-12T12:00:00.000Z') });
    const issue1 = makeIssue(1, 60);
    const issue3 = { ...makeIssue(3, 70), issuedAtUtc: '2026-01-05T11:01:00.000Z' };
    issue3.forecastId = createAgentForecastId(issue3);
    await ledger.issue(issue1);
    await ledger.issue(issue3);
    await ledger.resolveFromBars(issue1.forecastId, [makeBar('2026-01-05', 100), makeBar('2026-01-06', 101)], '2026-01-12');
    await ledger.resolveFromBars(issue3.forecastId, [
      makeBar('2026-01-05', 100), makeBar('2026-01-06', 99),
      makeBar('2026-01-07', 99), makeBar('2026-01-08', 98),
    ], '2026-01-12');
    const summaries = ledger.calibrationSummaries();
    assert.equal(summaries.length, 2);
    const one = summaries.find((x) => x.horizon === 1);
    assert.equal(one?.brierScore, 0.16);
    assert.equal(one?.resolvedCount, 1);
    assert.equal(one?.independentResolvedCount, 1);
    assert.equal(one?.overlappingForecastCount, 0);
    assert.equal(one?.expectedCalibrationErrorPct, 40);
    assert.ok((one?.bins.find((bin) => bin.forecastCount === 1)?.observedPositiveRate95Pct?.lowerPct ?? 101) < 100);
    assert.equal(one?.overlappingWindowCorrelationWarning, true);
    assert.equal(summaries.find((x) => x.horizon === 3)?.brierScore, 0.49);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('calibration summaries enforce point-in-time issue and resolution cutoffs', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({
      ledgerPath: tmp.file,
      now: () => new Date('2026-01-12T12:00:00.000Z'),
    });
    const issue = makeIssue(1, 60);
    await ledger.issue(issue);
    await ledger.resolveFromBars(issue.forecastId, [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
    ], '2026-01-12');

    assert.equal(ledger.calibrationSummaries({ asOfCutoffUtc: '2026-01-07T00:00:00.000Z' }).length, 0);
    assert.equal(ledger.calibrationSummaries({ asOfCutoffUtc: '2026-01-12T12:00:00.000Z' }).length, 1);
    assert.equal(ledger.calibrationSummaries({ asOfCutoffUtc: 'not-a-date' }).length, 0);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('corrupt persisted ledger fails closed and is not overwritten', () => {
  const tmp = makeTmpLedger();
  try {
    fs.writeFileSync(tmp.file, '{bad json', 'utf8');
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    assert.throws(() => ledger.read(), /FORECAST_LEDGER_CORRUPT_JSON/);
    assert.equal(fs.readFileSync(tmp.file, 'utf8'), '{bad json');
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('all five approved horizons are accepted as separate forecast contracts', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    for (const horizon of [1, 3, 5, 10, 20] as const) {
      const issue = makeIssue(horizon);
      const result = await ledger.issue(issue);
      assert.equal(result.event.issue?.horizon, horizon);
    }
    assert.equal(ledger.read().events.length, 5);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('concurrent incompatible terminal transitions are serialized and preserve a valid ledger', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const secondInstance = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const prior = makeIssue(1);
    const newerBase = { ...makeIssue(1), modelVersion: 'v1.0.1', issuedAtUtc: '2026-01-05T11:05:00.000Z' };
    const newer = { ...newerBase, forecastId: createAgentForecastId(newerBase) };
    await ledger.issue(prior);
    await ledger.issue(newer);
    const results = await Promise.allSettled([
      ledger.invalidate(prior.forecastId, 'CORPORATE_ACTION_DISCONTINUITY'),
      secondInstance.supersede(prior.forecastId, newer.forecastId),
    ]);
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
    const persisted = secondInstance.read();
    const terminal = persisted.events.filter((item) => item.forecastId === prior.forecastId && item.eventType !== 'ISSUED');
    assert.equal(terminal.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('concurrent resolution and invalidation across ledger instances preserve one terminal state', async () => {
  const tmp = makeTmpLedger();
  try {
    const now = () => new Date('2026-01-12T12:00:00.000Z');
    const first = createAgentForecastLedger({ ledgerPath: tmp.file, now });
    const second = createAgentForecastLedger({ ledgerPath: tmp.file, now });
    const issue = makeIssue(1);
    await first.issue(issue);
    const results = await Promise.allSettled([
      first.resolveFromBars(issue.forecastId, [
        makeBar('2026-01-05', 100),
        makeBar('2026-01-06', 101),
      ], '2026-01-12'),
      second.invalidate(issue.forecastId, 'CORPORATE_ACTION_DISCONTINUITY'),
    ]);
    assert.equal(results.filter((item) => item.status === 'rejected').length <= 1, true);
    const persisted = first.read();
    const terminal = persisted.events.filter((item) => item.forecastId === issue.forecastId && item.eventType !== 'ISSUED');
    assert.equal(terminal.length, 1);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('concurrent identical terminal retries remain idempotent', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    const issue = makeIssue(1);
    await ledger.issue(issue);
    const results = await Promise.all([
      ledger.invalidate(issue.forecastId, 'CORPORATE_ACTION_DISCONTINUITY'),
      ledger.invalidate(issue.forecastId, 'CORPORATE_ACTION_DISCONTINUITY'),
    ]);
    assert.equal(results[0].recordId, results[1].recordId);
    assert.equal(ledger.read().events.filter((item) => item.forecastId === issue.forecastId).length, 2);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('invalidation is append-only and repeated identical invalidation is idempotent', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue(1);
    await ledger.issue(issue);
    const first = await ledger.invalidate(issue.forecastId, 'CORPORATE_ACTION_DISCONTINUITY');
    const second = await ledger.invalidate(issue.forecastId, 'CORPORATE_ACTION_DISCONTINUITY');
    assert.equal(first.recordId, second.recordId);
    assert.equal(ledger.read().events.length, 2);
    assert.equal(ledger.calibrationSummaries().length, 0);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('provisional issue sample quality requires conservative sample counts', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue(1);
    issue.sampleCount = 12;
    issue.distinctSymbolCount = 4;
    await assert.rejects(() => ledger.issue(issue), /INVALID_FORECAST_ISSUE/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('superseded forecasts remain immutable and are excluded from calibration', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const prior = makeIssue(1);
    const newer = { ...makeIssue(1), modelVersion: 'v1.0.1', issuedAtUtc: '2026-01-05T11:05:00.000Z' };
    newer.forecastId = createAgentForecastId(newer);
    await ledger.issue(prior);
    await ledger.issue(newer);
    const event = await ledger.supersede(prior.forecastId, newer.forecastId);
    assert.equal(event.eventType, 'SUPERSEDED');
    assert.equal(ledger.read().events.length, 3);
    assert.equal(ledger.calibrationSummaries().length, 0);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('parseable but schema-invalid persisted ledger fails closed', () => {
  const tmp = makeTmpLedger();
  try {
    fs.writeFileSync(tmp.file, JSON.stringify({
      schemaVersion: 1,
      revision: 1,
      updatedAtUtc: '2026-01-05T12:00:00.000Z',
      events: [{
        schemaVersion: 1,
        recordId: 'a'.repeat(64),
        forecastId: 'b'.repeat(64),
        eventType: 'ISSUED',
        recordedAtUtc: '2026-01-05T12:00:00.000Z',
        issue: null,
      }],
    }), 'utf8');
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    assert.throws(() => ledger.read(), /FORECAST_LEDGER_SCHEMA_INVALID/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('future-observed evidence is rejected by the issue validator', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    const issue = makeIssue();
    issue.evidenceRefs = [{
      refType: 'OTHER',
      refId: 'source-1',
      source: 'TEST_SOURCE',
      sourceEventTimeUtc: null,
      observedAtUtc: '2026-01-05T12:00:00.000Z',
      sourceUrl: null,
      contentHash: null,
      verification: 'UNVERIFIED',
      freshness: 'FRESH',
    }];
    await assert.rejects(() => ledger.issue(issue), /INVALID_FORECAST_ISSUE/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});


test('overlapping same-symbol forecast outcome windows do not inflate independent calibration sample count', async () => {
  const tmp = makeTmpLedger();
  try {
    const ledger = createAgentForecastLedger({
      ledgerPath: tmp.file,
      now: () => new Date('2026-01-12T12:00:00.000Z'),
    });
    const first = makeIssue(3, 60);
    const second = {
      ...makeIssue(3, 60),
      issuedAtUtc: '2026-01-06T11:00:00.000Z',
      asOfSessionDate: '2026-01-06',
      baselineClose: 101,
    };
    second.forecastId = createAgentForecastId(second);
    await ledger.issue(first);
    await ledger.issue(second);
    const history = [
      makeBar('2026-01-05', 100),
      makeBar('2026-01-06', 101),
      makeBar('2026-01-07', 99),
      makeBar('2026-01-08', 102),
      makeBar('2026-01-09', 103),
    ];
    assert.equal((await ledger.resolveFromBars(first.forecastId, history, '2026-01-12')).status, 'RESOLVED');
    assert.equal((await ledger.resolveFromBars(second.forecastId, history, '2026-01-12')).status, 'RESOLVED');
    const summary = ledger.calibrationSummaries().find((item) => item.horizon === 3);
    assert.equal(summary?.resolvedCount, 2);
    assert.equal(summary?.distinctSymbolCount, 1);
    assert.equal(summary?.independentResolvedCount, 1);
    assert.equal(summary?.overlappingForecastCount, 1);
    assert.equal(summary?.sampleQuality, 'LOW_SAMPLE');
    assert.equal(summary?.expectedCalibrationErrorPct, 40);
    const populatedBin = summary?.bins.find((bin) => bin.forecastCount === 2);
    assert.equal(populatedBin?.observedPositiveRatePct, 100);
    assert.ok((populatedBin?.observedPositiveRate95Pct?.lowerPct ?? 0) < 100);
    assert.equal(populatedBin?.observedPositiveRate95Pct?.upperPct, 100);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});


test('forecast ledger recovers a valid .bak when the primary file is corrupt', async () => {
  const tmp = makeTmpLedger();
  try {
    const original = createAgentForecastLedger({ ledgerPath: tmp.file, now: () => new Date('2026-01-05T12:00:00.000Z') });
    await original.issue(makeIssue());
    const validPrimary = fs.readFileSync(tmp.file, 'utf8');
    fs.writeFileSync(tmp.file + '.bak', validPrimary, 'utf8');
    fs.writeFileSync(tmp.file, '{corrupt primary', 'utf8');

    const recovered = createAgentForecastLedger({ ledgerPath: tmp.file });
    assert.equal(recovered.read().events.length, 1);
    assert.equal(recovered.read().events[0]?.eventType, 'ISSUED');

    await recovered.invalidate(recovered.read().events[0]!.forecastId, 'RECOVERY_REGRESSION_TEST');
    assert.equal(recovered.read().events.length, 2);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('forecast ledger fails closed when both primary and backup are corrupt', () => {
  const tmp = makeTmpLedger();
  try {
    fs.writeFileSync(tmp.file, '{bad primary', 'utf8');
    fs.writeFileSync(tmp.file + '.bak', '{bad backup', 'utf8');
    const ledger = createAgentForecastLedger({ ledgerPath: tmp.file });
    assert.throws(() => ledger.read(), /FORECAST_LEDGER_CORRUPT_JSON/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});
