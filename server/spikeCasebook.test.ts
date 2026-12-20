import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  detectSpikeCasesForSymbol,
  loadOrBuildSpikeCasebook,
  loadPersistedSpikeCasebook,
  lookupSpikeAnalogs,
  type SpikeCasebookStore,
} from './spikeCasebook.ts';

function makeBar(overrides: Partial<DailyBhavRow> & { date: string; close: number }): DailyBhavRow {
  return {
    symbol: 'TESTSYM',
    series: 'EQ',
    open: overrides.close,
    high: overrides.close * 1.01,
    low: overrides.close * 0.99,
    avgPrice: overrides.close,
    prevClose: overrides.close,
    turnoverLacs: 100,
    trades: null,
    delivQty: null,
    delivPer: null,
    volume: 100_000,
    ...overrides,
  };
}

function buildIsoDates(startIso: string, count: number): string[] {
  const dates: string[] = [];
  const base = Date.parse(`${startIso}T00:00:00Z`);
  for (let i = 0; i < count; i++) {
    dates.push(new Date(base + i * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}

function makeSpikeHistory(
  symbol: string,
  startIso: string,
  totalDays: number,
  spikeIndices: number[]
): DailyBhavRow[] {
  const dates = buildIsoDates(startIso, totalDays);
  const rows: DailyBhavRow[] = [];
  let price = 100;
  for (let i = 0; i < dates.length; i++) {
    const isSpike = spikeIndices.includes(i);
    const prev = price;
    price = isSpike ? Number((prev * 1.05).toFixed(2)) : Number((prev * 1.002).toFixed(2));
    rows.push(
      makeBar({
        symbol,
        date: dates[i],
        prevClose: prev,
        open: prev,
        high: Number((price * 1.01).toFixed(2)),
        low: Number((prev * (isSpike ? 0.99 : 0.995)).toFixed(2)),
        close: price,
        volume: isSpike ? 350_000 : 100_000,
        delivPer: isSpike ? null : 55,
      })
    );
  }
  return rows;
}

test('detectSpikeCasesForSymbol enforces PIT cutoff and zero coercion on missing fields and unmatured spikes', () => {
  const history = makeSpikeHistory('SPIKEX', '2026-10-01', 30, [22, 27]);
  const asOfDate = history[28].date; // bar 29 excluded; bar 27 has only 1 forward bar (< 5)

  const cases = detectSpikeCasesForSymbol('SPIKEX', history, asOfDate);
  assert.equal(cases.length, 2);

  // Spike at index 22 has 5 complete forward bars (23..27 <= asOfDate)
  const matured = cases[0];
  assert.equal(matured.spikeDate, history[22].date);
  assert.equal(matured.forwardOutcomeMaturityDate, history[27].date);
  assert.equal(typeof matured.forwardOutcome5dPct, 'number');
  assert.equal(typeof matured.maxAdverseExcursionPct, 'number');
  assert.equal(matured.deliveryPct, null);
  assert.equal(matured.catalystTag, null);
  assert.equal(matured.catalystVerified, false);
  assert.equal(matured.sectorRank, null);

  // Spike at index 27 is unmatured (< 5 forward sessions) -> strictly null outcomes
  const unmatured = cases[1];
  assert.equal(unmatured.spikeDate, history[27].date);
  assert.equal(unmatured.forwardOutcome5dPct, null);
  assert.equal(unmatured.maxAdverseExcursionPct, null);
  assert.equal(unmatured.forwardOutcomeMaturityDate, null);

  // Missing volume in lookback must NOT coerce to 0 or fire false spikes
  const sparseVolHistory = makeSpikeHistory('SPARSE', '2026-10-01', 28, [22]);
  sparseVolHistory[10].volume = null;
  const sparseCases = detectSpikeCasesForSymbol('SPARSE', sparseVolHistory, sparseVolHistory[27].date);
  assert.equal(sparseCases.length, 0);
});

test('lookupSpikeAnalogs enforces strict PIT cutoff, masks unmatured forward outcomes, and computes median 5D/MAE with LOW_SAMPLE', () => {
  const casebook: SpikeCasebookStore = {
    lastUpdatedUtc: '2026-12-20T00:00:00.000Z',
    cases: [
      {
        symbol: 'AAA',
        spikeDate: '2026-11-01',
        rvol: 2.5,
        deliveryPct: 60,
        sectorRank: 'LEADING',
        catalystTag: 'EARNINGS',
        catalystVerified: true,
        preSpikeEmaStructure: 'BULLISH_ABOVE_EMA21',
        forwardOutcome5dPct: 6.0,
        maxAdverseExcursionPct: -2.0,
        forwardOutcomeMaturityDate: '2026-11-08',
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      },
      // Duplicate of (AAA, 2026-11-01) with weaker/null fields -> dedupe must keep matured/verified one
      {
        symbol: 'AAA',
        spikeDate: '2026-11-01',
        rvol: 2.5,
        deliveryPct: null,
        sectorRank: null,
        catalystTag: null,
        catalystVerified: false,
        preSpikeEmaStructure: null,
        forwardOutcome5dPct: null,
        maxAdverseExcursionPct: null,
        forwardOutcomeMaturityDate: null,
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      },
      // Spike occurred before cutoff 2026-12-05, BUT forward outcome matured AFTER cutoff (2026-12-10)
      {
        symbol: 'AAA',
        spikeDate: '2026-12-03',
        rvol: 3.1,
        deliveryPct: 52,
        sectorRank: 'LEADING',
        catalystTag: 'EARNINGS',
        catalystVerified: true,
        preSpikeEmaStructure: 'BULLISH_ABOVE_EMA21',
        forwardOutcome5dPct: 14.5,
        maxAdverseExcursionPct: -0.5,
        forwardOutcomeMaturityDate: '2026-12-10',
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      },
      // Legacy record missing forwardOutcomeMaturityDate -> MUST be masked to null (zero leakage)
      {
        symbol: 'AAA',
        spikeDate: '2026-11-15',
        rvol: 2.2,
        deliveryPct: null,
        sectorRank: 'NEUTRAL',
        catalystTag: null,
        catalystVerified: false,
        preSpikeEmaStructure: null,
        forwardOutcome5dPct: 9.9,
        maxAdverseExcursionPct: -1.1,
        forwardOutcomeMaturityDate: null,
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      },
      // Strictly future spike (> cutoffDate 2026-12-05) -> MUST be excluded completely
      {
        symbol: 'AAA',
        spikeDate: '2026-12-12',
        rvol: 4.0,
        deliveryPct: 70,
        sectorRank: 'LEADING',
        catalystTag: 'EARNINGS',
        catalystVerified: true,
        preSpikeEmaStructure: 'BULLISH_ABOVE_EMA21',
        forwardOutcome5dPct: 22.0,
        maxAdverseExcursionPct: -0.2,
        forwardOutcomeMaturityDate: '2026-12-19',
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      },
    ],
  };

  // Query at 2026-12-05: only 2026-11-01 outcome is matured & provable <= 2026-12-05
  const atMid = lookupSpikeAnalogs('AAA', '2026-12-05', casebook);
  assert.equal(atMid.totalSpikeEvents, 3); // 11-01, 11-15, 12-03 (deduped; 12-12 excluded)
  assert.equal(atMid.analogCount, 1);
  assert.equal(atMid.lowSample, true);
  assert.equal(atMid.sampleFlag, 'LOW_SAMPLE');
  assert.equal(atMid.medianForward5dPct, 6.0);
  assert.equal(atMid.medianMaePct, -2.0);
  assert.equal(atMid.matchingCases.find((c) => c.spikeDate === '2026-12-03')?.forwardOutcome5dPct, null);
  assert.equal(atMid.matchingCases.find((c) => c.spikeDate === '2026-11-15')?.forwardOutcome5dPct, null);
  assert.equal(atMid.matchingCases.find((c) => c.spikeDate === '2026-12-12'), undefined);

  // Query at 2026-12-10: 2026-12-03 outcome is now matured and included
  const atDec10 = lookupSpikeAnalogs({ catalystTag: 'EARNINGS', sectorRank: 'LEADING' }, '2026-12-10', casebook);
  assert.equal(atDec10.analogCount, 2);
  assert.equal(atDec10.medianForward5dPct, 10.25);
  assert.equal(atDec10.medianMaePct, -1.25);
  assert.equal(atDec10.sampleFlag, 'LOW_SAMPLE');

  // Verify >= 5 matured analogs clears LOW_SAMPLE to OK
  const fiveCases: SpikeCasebookStore = {
    lastUpdatedUtc: '2026-12-20T00:00:00.000Z',
    cases: [1, 2, 3, 4, 5].map((d) => ({
      symbol: 'OKSYM',
      spikeDate: `2026-11-0${d}`,
      rvol: 2.3,
      deliveryPct: 62,
      sectorRank: 'LEADING',
      catalystTag: 'M_AND_A_CAPEX',
      catalystVerified: true,
      preSpikeEmaStructure: 'BULLISH_ABOVE_EMA21',
      forwardOutcome5dPct: d * 2,
      maxAdverseExcursionPct: -d,
      forwardOutcomeMaturityDate: `2026-11-1${d}`,
      lowSample: false,
      sampleFlag: 'OK',
    })),
  };
  const okLookup = lookupSpikeAnalogs('OKSYM', '2026-11-20', fiveCases);
  assert.equal(okLookup.analogCount, 5);
  assert.equal(okLookup.lowSample, false);
  assert.equal(okLookup.sampleFlag, 'OK');
  assert.equal(okLookup.medianForward5dPct, 6);
  assert.equal(okLookup.medianMaePct, -3);
});

test('loadOrBuildSpikeCasebook persists atomically with bounded retention, dedupe, and cold-restart hydration', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike-casebook-test-'));
  const tmpFile = path.join(tmpDir, 'spike_casebook.json');

  try {
    // Missing file -> read-only loader returns empty store and does NOT create file
    const coldEmpty = loadPersistedSpikeCasebook(tmpFile);
    assert.equal(coldEmpty.cases.length, 0);
    assert.equal(fs.existsSync(tmpFile), false);

    const h1 = makeSpikeHistory('SYM1', '2026-10-01', 70, [22, 30, 40, 50, 60]);
    const h2 = makeSpikeHistory('SYM2', '2026-10-01', 70, [25, 35, 58]);
    const historyMap = new Map<string, DailyBhavRow[]>([
      ['SYM1', h1],
      ['SYM2', h2],
    ]);
    const asOfDate = h1[h1.length - 1].date;

    const first = loadOrBuildSpikeCasebook(['SYM1', 'SYM2', 'SYM1'], historyMap, asOfDate, {
      casebookPath: tmpFile,
      maxCases: 5,
      maxAgeDays: 45,
      catalystTagsBySymbol: { SYM1: 'M_AND_A_CAPEX' },
      catalystVerifiedBySymbol: { SYM1: true },
      sectorRanksBySymbol: { SYM1: 'LEADING' },
    });

    assert.equal(fs.existsSync(tmpFile), true);
    assert.ok(first.cases.length > 0 && first.cases.length <= 5);
    const keys = new Set(first.cases.map((c) => `${c.symbol}|${c.spikeDate}`));
    assert.equal(keys.size, first.cases.length); // strictly deduplicated

    // Cold-restart reload matches persisted data cleanly
    const reloaded = loadPersistedSpikeCasebook(tmpFile);
    assert.equal(reloaded.cases.length, first.cases.length);
    assert.deepEqual(reloaded.cases[0], first.cases[0]);

    // Repeat call with identical inputs does NOT rewrite disk (lastUpdatedUtc unchanged)
    const mtimeBefore = fs.statSync(tmpFile).mtimeMs;
    const second = loadOrBuildSpikeCasebook(['SYM1', 'SYM2'], historyMap, asOfDate, {
      casebookPath: tmpFile,
      maxCases: 5,
      maxAgeDays: 45,
      catalystTagsBySymbol: { SYM1: 'M_AND_A_CAPEX' },
      catalystVerifiedBySymbol: { SYM1: true },
      sectorRanksBySymbol: { SYM1: 'LEADING' },
    });
    assert.equal(second.lastUpdatedUtc, first.lastUpdatedUtc);
    assert.equal(fs.statSync(tmpFile).mtimeMs, mtimeBefore);

    // No temp files left behind after atomic write
    const leftover = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp'));
    assert.equal(leftover.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
