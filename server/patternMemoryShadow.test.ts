import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PATTERN_MEMORY_DEFAULT_MAX_AS_OF,
  PATTERN_MEMORY_SCHEMA_VERSION,
  PATTERN_MEMORY_SHADOW_CAP_PCT,
  appendPatternMemoryEntries,
  buildResolvedPatternMemoryFromDiskReadOnly,
  classifySampleFlag,
  deriveOverextensionFlag,
  derivePatternFlags,
  loadPatternMemoryStore,
  normalizePatternMemoryEntry,
  resolvePatternMemoryIngestCutoff,
  summarizePatternMemoryClusters,
  type PatternMemoryEntryInput,
} from './patternMemoryShadow.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTmpStorePath(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pattern-mem-test-'));
  return { dir, file: path.join(dir, 'pattern_memory_shadow.json') };
}

test('derivePatternFlags & deriveOverextensionFlag enforce quiet accumulation, climax RVOL, and anti-spoof bias rules', () => {
  assert.deepEqual(
    derivePatternFlags({ rvol: 1.25, delivPer: 68.4, catalystSourceHint: 'NONE', catalystVerified: null }),
    { quietAccumulation: true, climaxRvolFlag: false, catalystCacheBiasFlag: 'UNAVAILABLE' }
  );
  assert.deepEqual(
    derivePatternFlags({ rvol: 2.35, delivPer: 64.0, catalystSourceHint: 'ROLLING_CACHE', catalystVerified: true }),
    { quietAccumulation: false, climaxRvolFlag: true, catalystCacheBiasFlag: 'ROLLING_CACHE_BIASED' }
  );
  // Missing source hint must NOT spoof PIT_VERIFIED
  assert.deepEqual(
    derivePatternFlags({ rvol: 1.1, delivPer: 70, catalystSourceHint: null, catalystVerified: true }),
    { quietAccumulation: true, climaxRvolFlag: false, catalystCacheBiasFlag: 'UNAVAILABLE' }
  );
  assert.deepEqual(
    derivePatternFlags({ rvol: 1.1, delivPer: 70, catalystSourceHint: 'PIT_VERIFIED', catalystVerified: true }),
    { quietAccumulation: true, climaxRvolFlag: false, catalystCacheBiasFlag: 'PIT_VERIFIED' }
  );
  assert.equal(deriveOverextensionFlag(78.3, 4.0), 'OVEREXTENDED_NO_CHASE');
  assert.equal(deriveOverextensionFlag(60, 7.0), 'OVEREXTENDED_NO_CHASE');
  assert.equal(deriveOverextensionFlag(55, 2.1), 'OK');
  assert.equal(deriveOverextensionFlag(null, null), 'UNAVAILABLE');
});

test('normalizePatternMemoryEntry enforces PIT cutoffs, horizon isolation, and zero-coercion safety', () => {
  // Future sessionDate rejected
  const futureSession = normalizePatternMemoryEntry(
    {
      symbol: 'BEL',
      sessionDate: '2026-12-23',
      horizon: 'T+21',
        forwardSessionCount: 21,
      outcome: 'WIN',
      forwardReturnPct: 5,
      maePct: -1,
      entrySnapshot: {},
    },
    { maxAsOfDate: '2026-12-22' }
  );
  assert.equal(futureSession.ok, false);

  // Future publishedAt > sessionDate rejected
  const futurePub = normalizePatternMemoryEntry({
    symbol: 'BEL',
    sessionDate: '2026-11-10',
    horizon: 'T+21',
        forwardSessionCount: 21,
    outcome: 'WIN',
    forwardReturnPct: 5,
    maePct: -1,
    publishedAt: '2026-11-15',
    entrySnapshot: {},
  });
  assert.equal(futurePub.ok, false);

  // 12M_BROKER_SHADOW horizon strictly rejected
  const brokerHorizon = normalizePatternMemoryEntry({
    symbol: 'BEL',
    sessionDate: '2026-11-10',
    horizon: '12M_BROKER_SHADOW' as never,
    outcome: 'WIN',
    forwardReturnPct: 12,
    maePct: -2,
    entrySnapshot: {},
  });
  assert.equal(brokerHorizon.ok, false);

  // Missing metrics stay null (never coerced to 0)
  const incompleteResolved = normalizePatternMemoryEntry({
    symbol: '360ONE',
    sessionDate: '2026-11-10',
    exitDate: '2026-11-18',
    horizon: 'T+5',
        forwardSessionCount: 5,
    outcome: 'FLAT',
    forwardReturnPct: null,
    maePct: null,
    entrySnapshot: { rvol: null, delivPer: null, rsi14: null, distFromEma21Pct: null },
  });
  assert.equal(incompleteResolved.ok, false);
  if (!incompleteResolved.ok) assert.equal(incompleteResolved.reason, 'INCOMPLETE_RESOLVED_OUTCOME_METRICS');

  const validFlat = normalizePatternMemoryEntry({
    symbol: '360ONE',
    sessionDate: '2026-11-10',
    exitDate: '2026-11-18',
    horizon: 'T+5',
        forwardSessionCount: 5,
    outcome: 'FLAT',
    forwardReturnPct: -1,
    maePct: -2,
    entrySnapshot: { rvol: null, delivPer: null, rsi14: null, distFromEma21Pct: null },
  });
  assert.equal(validFlat.ok, true);
  if (validFlat.ok) {
    assert.equal(validFlat.entry.entrySnapshot.rvol, null);
    assert.equal(validFlat.entry.entrySnapshot.delivPer, null);
    assert.equal(validFlat.entry.entrySnapshot.overextensionFlag, 'UNAVAILABLE');
    assert.equal(validFlat.entry.quietAccumulation, false);
    assert.equal(validFlat.entry.climaxRvolFlag, false);
    assert.equal(validFlat.entry.shadowGuard.autoBoostBlocked, true);
    assert.equal(validFlat.entry.shadowGuard.capPct, 50);
  }

  const wrongMaturityCount = normalizePatternMemoryEntry({
    symbol: '360ONE',
    sessionDate: '2026-11-10',
    exitDate: '2026-11-18',
    horizon: 'T+5',
    forwardSessionCount: 4,
    outcome: 'FLAT',
    forwardReturnPct: -1,
    maePct: -2,
    entrySnapshot: {},
  });
  assert.equal(wrongMaturityCount.ok, false);
  if (!wrongMaturityCount.ok) assert.equal(wrongMaturityCount.reason, 'HORIZON_SESSION_COUNT_MISMATCH');

  const mismatchedWin = normalizePatternMemoryEntry({
    symbol: '360ONE',
    sessionDate: '2026-11-10',
    exitDate: '2026-11-18',
    horizon: 'T+5',
        forwardSessionCount: 5,
    outcome: 'WIN',
    forwardReturnPct: -1,
    maePct: -2,
    entrySnapshot: {},
  });
  assert.equal(mismatchedWin.ok, false);
  if (!mismatchedWin.ok) assert.equal(mismatchedWin.reason, 'OUTCOME_METRICS_MISMATCH');

  const fixedMaeBreach = normalizePatternMemoryEntry({
    symbol: '360ONE',
    sessionDate: '2026-11-10',
    exitDate: '2026-11-18',
    horizon: 'T+5',
        forwardSessionCount: 5,
    outcome: 'SL_HIT',
    forwardReturnPct: 4,
    maePct: -8,
    entrySnapshot: {},
  });
  assert.equal(fixedMaeBreach.ok, true);
  if (fixedMaeBreach.ok) {
    assert.equal(fixedMaeBreach.entry.outcomeBasis, 'FIXED_MAE_7PCT_RESEARCH_THRESHOLD');
  }
});

test('appendPatternMemoryEntries is strictly append-only and idempotent by symbol|sessionDate|horizon', async () => {
  const { dir, file } = makeTmpStorePath();
  try {
    const firstBatch: PatternMemoryEntryInput[] = [
      {
        symbol: 'MAXHEALTH',
        sessionDate: '2026-11-03',
        exitDate: '2026-12-02',
        horizon: 'T+21',
        forwardSessionCount: 21,
        outcome: 'WIN',
        forwardReturnPct: 23.95,
        maePct: -0.51,
        regime: 'NORMAL',
        entrySnapshot: { rvol: 1.43, delivPer: 62.88, rsi14: 41.49, distFromEma21Pct: 1.4 },
      },
    ];
    const r1 = await appendPatternMemoryEntries(firstBatch, { storePath: file });
    assert.equal(r1.appendedCount, 1);
    assert.equal(r1.totalEntries, 1);

    // Attempt to overwrite same key with conflicting return -> must skip duplicate, preserving original
    const dupBatch: PatternMemoryEntryInput[] = [
      {
        symbol: 'MAXHEALTH',
        sessionDate: '2026-11-03',
        exitDate: '2026-12-02',
        horizon: 'T+21',
        forwardSessionCount: 21,
        outcome: 'SL_HIT',
        forwardReturnPct: -9.9,
        maePct: -10.5,
        regime: 'NORMAL',
        entrySnapshot: { rvol: 3.0, delivPer: 20, rsi14: 80, distFromEma21Pct: 9 },
      },
      {
        symbol: 'SAFARI',
        sessionDate: '2026-11-19',
        exitDate: '2026-12-18',
        horizon: 'T+21',
        forwardSessionCount: 21,
        outcome: 'WIN',
        forwardReturnPct: 24.03,
        maePct: -1.78,
        regime: 'NORMAL',
        catalystSourceHint: 'ROLLING_CACHE',
        entrySnapshot: { rvol: 2.02, delivPer: 86.22, rsi14: 62.3, distFromEma21Pct: 6.9, catalystVerified: true },
      },
    ];
    const r2 = await appendPatternMemoryEntries(dupBatch, { storePath: file });
    assert.equal(r2.appendedCount, 1);
    assert.equal(r2.duplicateSkippedCount, 1);
    assert.equal(r2.totalEntries, 2);

    const store = loadPatternMemoryStore(file);
    const maxH = store.entries.find((e) => e.symbol === 'MAXHEALTH');
    const saf = store.entries.find((e) => e.symbol === 'SAFARI');
    assert.equal(maxH?.outcome, 'WIN');
    assert.equal(maxH?.forwardReturnPct, 23.95);
    assert.equal(maxH?.quietAccumulation, true);
    assert.equal(saf?.catalystCacheBiasFlag, 'ROLLING_CACHE_BIASED');
    assert.equal(saf?.entrySnapshot.catalystVerified, false);
    assert.equal(saf?.climaxRvolFlag, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('summarizePatternMemoryClusters marks n<20 LOW_SAMPLE, 20<=n<30 INSUFFICIENT_FOR_REVIEW, n>=30 READY_FOR_HUMAN_REVIEW', async () => {
  assert.equal(classifySampleFlag(19), 'LOW_SAMPLE');
  assert.equal(classifySampleFlag(20), 'INSUFFICIENT_FOR_REVIEW');
  assert.equal(classifySampleFlag(29), 'INSUFFICIENT_FOR_REVIEW');
  assert.equal(classifySampleFlag(30), 'READY_FOR_HUMAN_REVIEW');

  const { dir, file } = makeTmpStorePath();
  try {
    const inputs: PatternMemoryEntryInput[] = [];
    for (let i = 0; i < 30; i += 1) {
      inputs.push({
        symbol: `QSYM${i}`,
        sessionDate: '2026-11-05',
        exitDate: '2026-12-05',
        horizon: 'T+21',
        forwardSessionCount: 21,
        outcome: i < 18 ? 'WIN' : 'FLAT',
        forwardReturnPct: i < 18 ? 4 : -1,
        maePct: -2,
        regime: 'NORMAL',
        entrySnapshot: { rvol: 1.2, delivPer: 65, rsi14: 52, distFromEma21Pct: 2 },
      });
    }
    for (let i = 0; i < 5; i += 1) {
      inputs.push({
        symbol: `BSYM${i}`,
        sessionDate: '2026-11-05',
        exitDate: '2026-12-05',
        horizon: 'T+21',
        forwardSessionCount: 21,
        outcome: 'WIN',
        forwardReturnPct: 8,
        maePct: -1,
        regime: 'NORMAL',
        catalystSourceHint: 'ROLLING_CACHE',
        entrySnapshot: { rvol: 2.5, delivPer: 65, rsi14: 60, distFromEma21Pct: 3 },
      });
    }
    await appendPatternMemoryEntries(inputs, { storePath: file });
    const store = loadPatternMemoryStore(file);
    const summary = summarizePatternMemoryClusters(store.entries, { horizon: 'T+21' });
    assert.equal(summary.autoBoostBlocked, true);
    assert.equal(summary.neverAutoPromote, true);
    assert.equal(summary.capPct, 50);

    const readyCluster = summary.clusters.find((c) => c.quietAccumulation && c.n === 30);
    assert.equal(readyCluster?.sampleFlag, 'READY_FOR_HUMAN_REVIEW');
    assert.equal(readyCluster?.autoPromoteBlocked, true);
    assert.equal(readyCluster?.winRatePct, 60);

    const biasedCluster = summary.clusters.find((c) => c.catalystCacheBiasFlag === 'ROLLING_CACHE_BIASED');
    assert.equal(biasedCluster?.sampleFlag, 'LOW_SAMPLE');
    assert.ok(biasedCluster?.biasWarning?.includes('ROLLING_CACHE_BIASED'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildResolvedPatternMemoryFromDiskReadOnly keeps protected core ledgers byte-for-byte unchanged', () => {
  const protectedPaths = [
    path.join(process.cwd(), 'data', 'research', 'stock_behavior_ledger.json'),
    path.join(process.cwd(), 'data', 'research', 'spike_casebook.json'),
    path.join(process.cwd(), 'data', 'research', 'strategy_shadow_evaluations.json'),
  ].filter((p) => fs.existsSync(p));

  const before = protectedPaths.map((p) => ({ p, sha: sha256File(p) }));
  const built = buildResolvedPatternMemoryFromDiskReadOnly({
    maxAsOfDate: PATTERN_MEMORY_DEFAULT_MAX_AS_OF,
    maxEntries: 150,
  });
  const after = protectedPaths.map((p) => ({ p, sha: sha256File(p) }));

  assert.deepEqual(after, before);
  assert.ok(built.candidates.length > 0);
  assert.ok(built.candidates.every((c) => c.sessionDate <= PATTERN_MEMORY_DEFAULT_MAX_AS_OF));
});

test('hasCompleteForwardLowCoverage rejects missing, invalid, and incomplete forward lows', async () => {
  const { hasCompleteForwardLowCoverage } = await import('./patternMemoryShadow.ts');
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }, { low: 9 }], 2), true);
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }, { low: null }], 2), false);
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }, { low: 0 }], 2), false);
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }, { low: -2 }], 2), false);
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }, { low: Number.NaN }], 2), false);
  assert.equal(hasCompleteForwardLowCoverage([{ low: 10 }], 2), false);
});

test('firstValidPatternMemoryDate skips malformed earlier fields and preserves valid fallback dates', async () => {
  const { firstValidPatternMemoryDate, parseNseBhavDate1 } = await import('./patternMemoryShadow.ts');
  assert.equal(firstValidPatternMemoryDate('not-a-date', '2026-12-18T09:00:00Z', '2026-12-17'), '2026-12-18');
  assert.equal(firstValidPatternMemoryDate('   ', '2026-12-19'), '2026-12-19');
  assert.equal(firstValidPatternMemoryDate('2026-02-30', 'also-invalid'), null);
  assert.equal(parseNseBhavDate1('18-DEC-2026'), '2026-12-18');
  assert.equal(parseNseBhavDate1('18-Feb-2026'), '2026-02-18');
  assert.equal(parseNseBhavDate1('30-Feb-2026'), null);
  assert.equal(parseNseBhavDate1('2026-12-18'), null);
});

test('Pattern Memory store rejects malformed individual entries and nested entry snapshots', () => {
  const { file } = makeTmpStorePath();
  try {
    const normalized = normalizePatternMemoryEntry({
      symbol: 'INFY', sessionDate: '2026-12-18', exitDate: '2026-12-22', horizon: 'T+5',
        forwardSessionCount: 5, outcome: 'WIN',
      forwardReturnPct: 2, maePct: -1, entrySnapshot: {},
    }, { maxAsOfDate: '2026-12-31', nowUtc: '2026-12-28T00:00:00.000Z' });
    assert.equal(normalized.ok, true);
    if (!normalized.ok) return;
    const store = {
      schemaVersion: PATTERN_MEMORY_SCHEMA_VERSION,
      shadowOnly: true,
      autoBoostBlocked: true,
      maxConfidenceCapPct: PATTERN_MEMORY_SHADOW_CAP_PCT,
      horizonIsolatedFrom12mBroker: true,
      appendOnly: true,
      lastUpdatedUtc: '2026-12-28T00:00:00.000Z',
      entries: [normalized.entry],
    };
    fs.writeFileSync(file, JSON.stringify(store), 'utf-8');
    assert.equal(loadPatternMemoryStore(file).entries.length, 1);
    const malformed = { ...store, entries: [{ ...normalized.entry, entrySnapshot: null }] };
    fs.writeFileSync(file, JSON.stringify(malformed), 'utf-8');
    assert.throws(() => loadPatternMemoryStore(file), /Refusing to overwrite corrupted JSON store/);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('ALL horizon summaries keep T+5/T+10/T+21 clusters separate and use distinct symbols for sample quality', async () => {
  const { dir, file } = makeTmpStorePath();
  try {
    const inputs: PatternMemoryEntryInput[] = [];
    for (let i = 0; i < 30; i += 1) {
      const sessionDate = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      const exitDate = new Date(Date.UTC(2026, 0, 8 + i)).toISOString().slice(0, 10);
      inputs.push({
        symbol: 'REPEAT',
        sessionDate,
        exitDate,
        horizon: 'T+5',
        forwardSessionCount: 5,
        outcome: 'WIN',
        forwardReturnPct: 3,
        maePct: -1,
        regime: 'NORMAL',
        entrySnapshot: { rvol: 1.2, delivPer: 65, rsi14: 52, distFromEma21Pct: 2 },
      });
    }
    for (const [symbol, horizon, exitDate] of [
      ['H5', 'T+5', '2026-06-08'],
      ['H10', 'T+10', '2026-06-15'],
      ['H21', 'T+21', '2026-07-01'],
    ] as const) {
      inputs.push({
        symbol,
        sessionDate: '2026-06-01',
        exitDate,
        horizon,
        forwardSessionCount: horizon === 'T+5' ? 5 : horizon === 'T+10' ? 10 : 21,
        outcome: 'WIN',
        forwardReturnPct: 3,
        maePct: -1,
        regime: 'NORMAL',
        entrySnapshot: { rvol: 1.2, delivPer: 65, rsi14: 52, distFromEma21Pct: 2 },
      });
    }
    const ingested = await appendPatternMemoryEntries(inputs, {
      storePath: file,
      maxAsOfDate: '2026-12-22',
    });
    assert.equal(ingested.appendedCount, 33);

    const summary = summarizePatternMemoryClusters(loadPatternMemoryStore(file).entries, { horizon: 'ALL' });
    assert.equal(summary.clusters.length, 3);
    assert.deepEqual(new Set(summary.clusters.map((row) => row.horizon)), new Set(['T+5', 'T+10', 'T+21']));

    const t5 = summary.clusters.find((row) => row.horizon === 'T+5');
    assert.equal(t5?.n, 31);
    assert.equal(t5?.uniqueSymbolCount, 2);
    assert.equal(t5?.sampleFlag, 'LOW_SAMPLE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


function makePatternBhavRow(symbol: string, series: 'EQ' | 'BE', date: string, close: number): string {
  const [year, month, day] = date.split('-');
  const monthName = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][Number(month) - 1];
  const date1 = `${day}-${monthName}-${year}`;
  const values = [symbol, series, date1, String(close - 1), String(close - 0.5), String(close + 1), String(close - 1), String(close), String(close), String(close), '100000', '1000', '500', '70000', '70'];
  return values.join(',');
}

function createPatternMemoryDiskFixture(rootDir: string, duplicateEqDate: string | null = null): string[] {
  const researchDir = path.join(rootDir, 'data', 'research');
  const deliveryDir = path.join(rootDir, 'data', 'cache', 'delivery');
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12'];
  const snapshotsByDate = {
    '2026-01-05': [{
      symbol: 'EQTEST',
      sector: 'Industrials',
      rvol: 1.2,
      delivPer: 65,
      rsi14: 50,
      ema21: 99,
    }],
  };
  fs.writeFileSync(path.join(researchDir, 't1_t2_daily_snapshots.json'), JSON.stringify({ snapshotsByDate }), 'utf-8');
  fs.writeFileSync(path.join(researchDir, 'nifty50_benchmark_cache.json'), JSON.stringify({ bars: [] }), 'utf-8');
  const header = 'SYMBOL,SERIES,DATE1,PREVCLOSE,OPEN,HIGH,LOW,LAST,CLOSE,AVG_PRICE,TTL_TRD_QNTY,TURNOVER_LACS,NO_OF_TRADES,DELIV_QTY,DELIV_PER';
  dates.forEach((date, i) => {
    const [year, month, day] = date.split('-');
    const filename = `sec_bhavdata_full_${day}${month}${year}.csv`;
    const eq = makePatternBhavRow('EQTEST', 'EQ', date, 100 + i);
    const be = makePatternBhavRow('EQTEST', 'BE', date, 500 + i);
    const rows = [eq, be];
    if (duplicateEqDate === date) rows.push(makePatternBhavRow('EQTEST', 'EQ', date, 900 + i));
    fs.writeFileSync(path.join(deliveryDir, filename), [header, ...rows].join('\n'), 'utf-8');
  });
  return dates;
}

test('resolved Pattern Memory horizons use EQ bars only and ignore same-date BE rows', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pattern-memory-eq-only-'));
  try {
    createPatternMemoryDiskFixture(rootDir);
    const built = buildResolvedPatternMemoryFromDiskReadOnly({
      rootDir,
      maxAsOfDate: '2026-01-12',
      maxEntries: 100,
    });
    const t5 = built.candidates.find((row) => row.symbol === 'EQTEST' && row.horizon === 'T+5');
    assert.ok(t5);
    assert.equal(t5?.exitDate, '2026-01-12');
    assert.equal(t5?.forwardReturnPct, 5);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolved Pattern Memory skips a horizon containing duplicate EQ symbol-session rows', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pattern-memory-duplicate-eq-'));
  try {
    createPatternMemoryDiskFixture(rootDir, '2026-01-08');
    const built = buildResolvedPatternMemoryFromDiskReadOnly({
      rootDir,
      maxAsOfDate: '2026-01-12',
      maxEntries: 100,
    });
    assert.equal(built.candidates.some((row) => row.symbol === 'EQTEST' && row.horizon === 'T+5'), false);
    assert.ok(built.quarantinedSkippedCount > 0);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('Pattern Memory ingest cutoff fails closed on unavailable Scanner session and invalid requested dates', () => {
  assert.deepEqual(
    resolvePatternMemoryIngestCutoff(null),
    { ok: false, status: 503, error: 'VALIDATED_SCANNER_SESSION_UNAVAILABLE' }
  );
  assert.deepEqual(
    resolvePatternMemoryIngestCutoff('2026-12-22', '2026-02-30'),
    { ok: false, status: 400, error: 'INVALID_AS_OF_DATE' }
  );
  assert.deepEqual(
    resolvePatternMemoryIngestCutoff('2026-12-22', '2026-12-29'),
    { ok: true, maxAsOfDate: '2026-12-22' }
  );
  assert.deepEqual(
    resolvePatternMemoryIngestCutoff('2026-12-22'),
    { ok: true, maxAsOfDate: '2026-12-22' }
  );
});
