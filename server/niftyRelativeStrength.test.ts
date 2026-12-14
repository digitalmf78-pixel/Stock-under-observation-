import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import {
  computeNiftyRelativeStrength,
  computeNiftyRelativeStrengthForHistory,
  getNiftyReturn1mPctForDate,
  normalizeNiftyBenchmarkBars,
  type NiftyBenchmarkBar,
} from './niftyRelativeStrength.ts';
import { NsePipelineEngine } from './nsePipeline.ts';
import { writeNseSecurityMasterTestFixture } from '../tests/helpers/nseSecurityMasterFixture.ts';
import {
  fetchNifty50MacroSeries,
  getCachedNifty50Return1mPct,
  loadNiftyBenchmarkCache,
  saveNiftyBenchmarkCache,
  syncNifty50BenchmarkCache,
} from './openMacroNewsEngine.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isoToBhavDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${MONTHS_SHORT[Number(m) - 1]}-${y}`;
}

function isoToFilename(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `sec_bhavdata_full_${d}${m}${y}.csv`;
}

function listTradingDaysInRange(startIso: string, endIso: string): string[] {
  const cal = loadNseTradingCalendar(process.cwd());
  const out: string[] = [];
  for (let ms = Date.parse(`${startIso}T00:00:00Z`); ms <= Date.parse(`${endIso}T00:00:00Z`); ms += 86_400_000) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
  }
  return out;
}

function buildPipelineFixture(options?: { withNiftyCacheUpToIdx?: number }) {
  const allDays = listTradingDaysInRange('2026-10-05', '2026-11-27');
  assert.ok(allDays.length >= 35, `Expected >= 35 trading days, got ${allDays.length}`);
  const days = allDays.slice(allDays.length - 35);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-nifty-rs-'));
  const inputsDir = path.join(tmpRoot, 'data', 'inputs');
  const researchDir = path.join(tmpRoot, 'data', 'research');
  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  const sigDir = path.join(tmpRoot, 'data', 'signal_history');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });
  fs.mkdirSync(sigDir, { recursive: true });

  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
    path.join(inputsDir, 'nse_trading_calendar.json')
  );

  const symbols = ['OUTPERF', 'UNDERPERF', 'FLATCO', 'SHORTIPO', 'EXTRA1', 'EXTRA2'];
  const overrides: Record<string, Record<string, unknown>> = {};
  for (const sym of symbols) {
    overrides[sym] = {
      symbol: sym,
      asOfDate: days[days.length - 1],
      source: 'TestFixture',
      sourceUrl: 'https://example.invalid',
      financialPeriodEnd: '2026-09-30',
      providerSector: 'Capital Goods',
      companyName: `${sym} Industries Ltd`,
      revenueGrowthPct: 15,
      profitGrowthPct: 18,
      roePct: 16,
      rocePct: 18,
      debtToEquity: 0.2,
      interestCoverage: 8,
      operatingCashFlowInr: 1e9,
      freeCashFlowInr: 5e8,
      trailingPE: 20,
      priceToBook: 3,
      marketCapInr: 5e10,
      enterpriseValueInr: 5e10,
      dividendYieldPct: 1,
      fetchedAtUtc: `${days[days.length - 1]}T12:00:00Z`,
      sources: ['Screener.in'],
      ...(sym === 'SHORTIPO' ? { firstTradeDateIso: days[days.length - 10] } : {}),
    };
  }
  fs.writeFileSync(
    path.join(researchDir, 'live_fundamental_overrides.json'),
    JSON.stringify(overrides, null, 2),
    'utf-8'
  );

  // Build 35 daily Bhavcopy files; the latest session has a full 30-session A/B window and five-session streak.
  const baseIdx = days.length - 21;
  // At latest session, 20-session base is `baseIdx`:
  // OUTPERF: close[baseIdx] = 100, latest close = 115 (+15.00%)
  // UNDERPERF: close[baseIdx] = 100, latest close = 98 (-2.00%)
  // FLATCO: close[baseIdx] = 100, latest close = 102 (+2.00%)
  // SHORTIPO: only last 10 sessions (< 15 required -> NOT AVAILABLE)
  for (let idx = 0; idx < days.length; idx++) {
    const iso = days[idx];
    const bhavDate = isoToBhavDate(iso);
    const lines = [CSV_HEADER];

    const addBar = (sym: string, close: number, prevClose: number) => {
      const high = Number((close * 1.01).toFixed(2));
      const low = Number((close * 0.99).toFixed(2));
      lines.push(
        `${sym}, EQ, ${bhavDate}, ${prevClose.toFixed(2)}, ${prevClose.toFixed(2)}, ${high.toFixed(2)}, ${low.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, 600000, ${(close * 6).toFixed(2)}, 2000, 420000, 70.00`
      );
    };

    const outClose = idx <= baseIdx ? 100 : 100 + ((idx - baseIdx) * 15) / 20;
    const outPrev = idx <= baseIdx ? 100 : 100 + ((idx - baseIdx - 1) * 15) / 20;
    addBar('OUTPERF', Number(outClose.toFixed(2)), Number(outPrev.toFixed(2)));

    const undClose = idx <= baseIdx ? 100 : 100 - ((idx - baseIdx) * 2) / 20;
    const undPrev = idx <= baseIdx ? 100 : 100 - ((idx - baseIdx - 1) * 2) / 20;
    addBar('UNDERPERF', Number(undClose.toFixed(2)), Number(undPrev.toFixed(2)));

    const flatClose = idx <= baseIdx ? 100 : 100 + ((idx - baseIdx) * 2) / 20;
    const flatPrev = idx <= baseIdx ? 100 : 100 + ((idx - baseIdx - 1) * 2) / 20;
    addBar('FLATCO', Number(flatClose.toFixed(2)), Number(flatPrev.toFixed(2)));

    if (idx >= days.length - 10) {
      addBar('SHORTIPO', 100 + (idx - (days.length - 10)), 99 + (idx - (days.length - 10)));
    }
    addBar('EXTRA1', 200 + idx * 0.2, 200 + Math.max(0, idx - 1) * 0.2);
    addBar('EXTRA2', 300 - idx * 0.1, 300 - Math.max(0, idx - 1) * 0.1);

    fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');
  }

  // NIFTY bars: 20-session return is +2.00% on the latest date and +1.90% on the previous date.
  const niftyBars: NiftyBenchmarkBar[] = days.map((date, idx) => ({
    date,
    close: idx <= baseIdx ? 25000 : Number((25000 + ((idx - baseIdx) * 500) / 20).toFixed(2)),
  }));

  if (options?.withNiftyCacheUpToIdx !== undefined) {
    const slice = niftyBars.slice(0, options.withNiftyCacheUpToIdx + 1);
    saveNiftyBenchmarkCache(
      {
        symbol: '^NSEI',
        source: 'TestFixture (^NSEI)',
        fetchedAtUtc: `${slice[slice.length - 1].date}T12:00:00Z`,
        latestDate: slice[slice.length - 1].date,
        bars: slice,
      },
      tmpRoot
    );
  }

  writeNseSecurityMasterTestFixture(tmpRoot);
  return {
    tmpRoot,
    days,
    latestDate: days[days.length - 1],
    prevDate: days[days.length - 2],
    niftyBars,
  };
}

describe('P0-3: NIFTY Benchmark Cache & Signal Relative Strength Integration', () => {
  it('resolves exact matching-date 20-session NIFTY return and rejects missing, stale, or gapped benchmark dates', () => {
    const days = listTradingDaysInRange('2026-10-05', '2026-11-27').slice(-25);
    const bars: NiftyBenchmarkBar[] = days.map((date, idx) => ({
      date,
      close: idx <= 4 ? 25000 : 25000 + (idx - 4) * 50,
    }));

    // At index 24 (base index 4): 25000 -> 26000 = +4.00%
    const latest = days[24];
    assert.equal(getNiftyReturn1mPctForDate({ bars, targetDate: latest }), 4);

    // Unmatched / stale target date beyond latest bar -> null (never reuse stale latest bar)
    assert.equal(getNiftyReturn1mPctForDate({ bars, targetDate: '2026-12-01' }), null);

    // Insufficient history (< 20 prior bars) -> null
    assert.equal(getNiftyReturn1mPctForDate({ bars, targetDate: days[10] }), null);

    // Gapped / stale >45 calendar day span between baseIdx and idx -> null
    const gappedBars = normalizeNiftyBenchmarkBars([
      ...Array.from({ length: 20 }, (_, i) => ({
        date: `2026-08-${String(i + 1).padStart(2, '0')}`,
        close: 24000,
      })),
      { date: '2026-11-27', close: 25500 },
    ]);
    assert.equal(getNiftyReturn1mPctForDate({ bars: gappedBars, targetDate: '2026-11-27' }), null);

    assert.equal(
      getNiftyReturn1mPctForDate({ bars: [...bars, { ...bars[5] }], targetDate: latest, marketSessionDates: days }),
      4,
      'Exact duplicate benchmark observations are harmless'
    );
    const missingSessionBars = bars.filter((bar) => bar.date !== days[12]);
    assert.equal(
      getNiftyReturn1mPctForDate({ bars: missingSessionBars, targetDate: latest, marketSessionDates: days }),
      null,
      'A missing NIFTY observation inside the 20-session sample must not stretch the return window'
    );
    const conflictingDuplicateBars = [...bars, { ...bars[5], close: bars[5].close + 100 }];
    assert.equal(
      normalizeNiftyBenchmarkBars(conflictingDuplicateBars).some((bar) => bar.date === days[5]),
      false,
      'Conflicting duplicate benchmark dates must be quarantined'
    );
    assert.equal(
      getNiftyReturn1mPctForDate({ bars: conflictingDuplicateBars, targetDate: latest, marketSessionDates: days }),
      null
    );
  });

  it('persists verified NIFTY 50 daily series via syncNifty50BenchmarkCache and enriches NSE allIndices fallback with cached history', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-nifty-cache-'));
    try {
      // Keep the cached series immediately before the NSE fallback's current IST date.
      // A fixed 2026-11-27 fixture becomes stale as CI time advances and correctly fails
      // the production 45-calendar-day continuity guard.
      const fallbackAsOf = new Date(Date.now() + 19_800_000 - 86_400_000)
        .toISOString()
        .slice(0, 10);
      const fallbackStart = new Date(Date.parse(`${fallbackAsOf}T00:00:00Z`) - 75 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const tradingDays = listTradingDaysInRange(fallbackStart, fallbackAsOf).slice(-25);
      assert.equal(tradingDays.length, 25, 'Expected 25 recent NSE trading sessions for fallback cache fixture');
      // Convert YYYY-MM-DD at 10:00 IST (04:30 UTC) to unix seconds
      const timestamps = tradingDays.map((d) => Math.floor(Date.parse(`${d}T04:30:00Z`) / 1000));
      const closes = tradingDays.map((_, i) => (i <= 3 ? 25000 : 25000 + (i - 3) * 25));

      const mockYahooFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { regularMarketPrice: closes[closes.length - 1], previousClose: closes[closes.length - 2] },
                  timestamp: timestamps,
                  indicators: { quote: [{ close: closes }] },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      const synced = await syncNifty50BenchmarkCache({
        rootDir: tmpRoot,
        forceRefresh: true,
        fetchFn: mockYahooFetch,
      });
      assert.ok(synced);
      assert.equal(synced.bars.length, tradingDays.length);
      assert.equal(synced.latestDate, tradingDays[tradingDays.length - 1]);

      const reloaded = loadNiftyBenchmarkCache(tmpRoot);
      assert.ok(reloaded);
      assert.equal(reloaded.bars.length, tradingDays.length);

      const latestReturn = getCachedNifty50Return1mPct(tradingDays[tradingDays.length - 1], tmpRoot);
      const expected = Number(
        (((closes[24] - closes[4]) / closes[4]) * 100).toFixed(2)
      );
      assert.equal(latestReturn, expected);

      // Verify NSE allIndices fallback can still compute 1M return when persistent cache already holds prior history
      const mockNseFallbackFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('finance.yahoo.com')) {
          return new Response('Rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                index: 'NIFTY 50',
                indexSymbol: 'NIFTY 50',
                last: 25600,
                previousClose: closes[closes.length - 1],
                percentChange: 0.25,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const nseRes = await fetchNifty50MacroSeries(mockNseFallbackFetch, {
        persistCache: true,
        rootDir: tmpRoot,
      });
      assert.equal(nseRes.available, true);
      assert.equal(nseRes.latestPrice, 25600);
      assert.ok(nseRes.return1mPct !== null, 'Expected NSE fallback + cached history to resolve 1M return');

      // Without prior cache, NSE allIndices fallback alone must NOT fabricate 1M return
      const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-nifty-empty-'));
      try {
        const isolatedNseRes = await fetchNifty50MacroSeries(mockNseFallbackFetch, {
          persistCache: true,
          rootDir: emptyRoot,
        });
        assert.equal(isolatedNseRes.available, true);
        assert.equal(isolatedNseRes.return1mPct, null);
      } finally {
        fs.rmSync(emptyRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('populates relativeStrengthNifty & niftyRsStatus in NsePipelineEngine signals and screener rows when verified matching-date benchmark cache exists', () => {
    const fixture = buildPipelineFixture({ withNiftyCacheUpToIdx: 34 });
    try {
      const engine = new NsePipelineEngine({
        rootDir: fixture.tmpRoot,
        referenceIsoDate: fixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      engine.ensureLoaded();

      const { rows } = engine.querySignals({ date: fixture.latestDate, limit: 50 });
      const outSignal = rows.find((r) => r.symbol === 'OUTPERF');
      const underSignal = rows.find((r) => r.symbol === 'UNDERPERF');
      const flatSignal = rows.find((r) => r.symbol === 'FLATCO');
      const shortSignal = rows.find((r) => r.symbol === 'SHORTIPO');

      assert.ok(outSignal, 'Expected OUTPERF signal on latestDate');
      assert.equal(outSignal.relativeStrengthNifty, 13.0); // +15.0% stock - +2.0% NIFTY
      assert.equal(outSignal.niftyRsStatus, 'OUTPERFORMING');

      assert.ok(underSignal, 'Expected UNDERPERF signal on latestDate');
      assert.equal(underSignal.relativeStrengthNifty, -4.0); // -2.0% stock - +2.0% NIFTY
      assert.equal(underSignal.niftyRsStatus, 'UNDERPERFORMING');

      assert.ok(flatSignal, 'Expected FLATCO signal on latestDate');
      assert.equal(flatSignal.relativeStrengthNifty, 0); // +2.0% stock - +2.0% NIFTY
      assert.equal(flatSignal.niftyRsStatus, 'NEUTRAL');

      if (shortSignal) {
        assert.equal(shortSignal.relativeStrengthNifty, null);
        assert.equal(shortSignal.niftyRsStatus, 'NOT AVAILABLE');
      }

      const screener = engine.getAllScreenerRows();
      const outScreener = screener.find((r) => r.symbol === 'OUTPERF');
      const shortScreener = screener.find((r) => r.symbol === 'SHORTIPO');
      assert.equal(outScreener?.relativeStrengthNifty, 13.0);
      assert.equal(outScreener?.niftyRsStatus, 'OUTPERFORMING');
      assert.equal(shortScreener?.relativeStrengthNifty, null);
      assert.equal(shortScreener?.niftyRsStatus, 'NOT AVAILABLE');
    } finally {
      fs.rmSync(fixture.tmpRoot, { recursive: true, force: true });
    }
  });

  it('explicitly keeps relativeStrengthNifty = null and NOT AVAILABLE when NIFTY benchmark cache is missing or stale', () => {
    // 1. Completely missing cache
    const missingFixture = buildPipelineFixture();
    try {
      const engine = new NsePipelineEngine({
        rootDir: missingFixture.tmpRoot,
        referenceIsoDate: missingFixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      engine.ensureLoaded();

      const { rows } = engine.querySignals({ date: missingFixture.latestDate, limit: 50 });
      assert.ok(rows.length > 0);
      for (const sig of rows) {
        assert.equal(sig.relativeStrengthNifty, null);
        assert.equal(sig.niftyRsStatus, 'NOT AVAILABLE');
      }
      for (const row of engine.getAllScreenerRows()) {
        assert.equal(row.relativeStrengthNifty, null);
        assert.equal(row.niftyRsStatus, 'NOT AVAILABLE');
      }
    } finally {
      fs.rmSync(missingFixture.tmpRoot, { recursive: true, force: true });
    }

    // 2. Stale cache stops at the previous session (idx 33), missing the latest session (idx 34).
    const staleFixture = buildPipelineFixture({ withNiftyCacheUpToIdx: 33 });
    try {
      const engine = new NsePipelineEngine({
        rootDir: staleFixture.tmpRoot,
        referenceIsoDate: staleFixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      engine.ensureLoaded();

      // prevDate IS verified in cache -> populated
      const prevSignals = engine.querySignals({ date: staleFixture.prevDate, limit: 50 }).rows;
      const prevOut = prevSignals.find((r) => r.symbol === 'OUTPERF');
      assert.ok(prevOut);
      assert.equal(typeof prevOut.relativeStrengthNifty, 'number');
      assert.equal(prevOut.niftyRsStatus, 'OUTPERFORMING');

      // latestDate is STALE/missing in NIFTY cache -> must remain null / NOT AVAILABLE
      const latestSignals = engine.querySignals({ date: staleFixture.latestDate, limit: 50 }).rows;
      const latestOut = latestSignals.find((r) => r.symbol === 'OUTPERF');
      assert.ok(latestOut);
      assert.equal(latestOut.relativeStrengthNifty, null);
      assert.equal(latestOut.niftyRsStatus, 'NOT AVAILABLE');

      const outScreener = engine.getAllScreenerRows().find((r) => r.symbol === 'OUTPERF');
      assert.equal(outScreener?.relativeStrengthNifty, null);
      assert.equal(outScreener?.niftyRsStatus, 'NOT AVAILABLE');
    } finally {
      fs.rmSync(staleFixture.tmpRoot, { recursive: true, force: true });
    }
  });

  it('backfills previously NOT AVAILABLE signals and screener rows cleanly when verified NIFTY benchmark cache is later populated', () => {
    const fixture = buildPipelineFixture();
    try {
      // First startup: no NIFTY benchmark cache yet -> signals saved on disk with null / NOT AVAILABLE
      const firstEngine = new NsePipelineEngine({
        rootDir: fixture.tmpRoot,
        referenceIsoDate: fixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      firstEngine.ensureLoaded();

      const beforeSig = firstEngine
        .querySignals({ date: fixture.latestDate, limit: 50 })
        .rows.find((r) => r.symbol === 'OUTPERF');
      assert.equal(beforeSig?.relativeStrengthNifty, null);
      assert.equal(beforeSig?.niftyRsStatus, 'NOT AVAILABLE');

      // Benchmark cache subsequently arrives
      saveNiftyBenchmarkCache(
        {
          symbol: '^NSEI',
          source: 'Yahoo Finance (^NSEI)',
          fetchedAtUtc: `${fixture.latestDate}T12:00:00Z`,
          latestDate: fixture.latestDate,
          bars: fixture.niftyBars,
        },
        fixture.tmpRoot
      );

      const refreshStats = firstEngine.refreshNiftyRelativeStrengthFromCache(true);
      assert.ok(refreshStats.updatedSignals > 0);
      assert.ok(refreshStats.updatedScreenerRows > 0);

      const afterSig = firstEngine
        .querySignals({ date: fixture.latestDate, limit: 50 })
        .rows.find((r) => r.symbol === 'OUTPERF');
      assert.equal(afterSig?.relativeStrengthNifty, 13.0);
      assert.equal(afterSig?.niftyRsStatus, 'OUTPERFORMING');

      // Fresh engine restart reads persisted updated session JSON & cache identically
      const restartedEngine = new NsePipelineEngine({
        rootDir: fixture.tmpRoot,
        referenceIsoDate: fixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      restartedEngine.ensureLoaded();

      const reloadedSig = restartedEngine
        .querySignals({ date: fixture.latestDate, limit: 50 })
        .rows.find((r) => r.symbol === 'OUTPERF');
      assert.equal(reloadedSig?.relativeStrengthNifty, 13.0);
      assert.equal(reloadedSig?.niftyRsStatus, 'OUTPERFORMING');

      // Sanity check against computeNiftyRelativeStrength pure calculation
      const pureCheck = computeNiftyRelativeStrength({
        stockCloses: [
          ...Array.from({ length: 10 }, () => 100),
          ...Array.from({ length: 20 }, (_, i) => 100 + ((i + 1) * 15) / 20),
        ],
        niftyReturn1mPct: 2.0,
      });
      assert.equal(reloadedSig?.relativeStrengthNifty, pureCheck.relativeStrength);
    } finally {
      fs.rmSync(fixture.tmpRoot, { recursive: true, force: true });
    }
  });
});


describe('Strict 20-session stock relative strength', () => {
  const sessions = Array.from({ length: 25 }, (_, i) =>
    new Date(Date.parse('2026-10-05T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );
  const targetDate = sessions[24];
  const history = sessions.slice(-21).map((date, index) => ({
    date,
    close: 100 + index * 0.5,
  }));

  it('requires 21 uninterrupted closes and rejects a shortened 15-session proxy', () => {
    const short = computeNiftyRelativeStrength({
      stockCloses: Array.from({ length: 20 }, () => 100),
      niftyReturn1mPct: 2,
    });
    assert.equal(short.available, false);
    assert.equal(short.stockReturn1mPct, null);
    assert.equal(short.statusLabel, 'NOT AVAILABLE');
  });

  it('calculates from exact NSE sessions and rejects missing or conflicting stock rows', () => {
    const valid = computeNiftyRelativeStrengthForHistory({
      stockHistory: history,
      marketSessionDates: sessions,
      targetDate,
      niftyReturn1mPct: 2,
    });
    assert.equal(valid.available, true);
    assert.equal(valid.stockReturn1mPct, 10);
    assert.equal(valid.relativeStrength, 8);

    const exactDuplicate = computeNiftyRelativeStrengthForHistory({
      stockHistory: [...history, { ...history[5] }],
      marketSessionDates: sessions,
      targetDate,
      niftyReturn1mPct: 2,
    });
    assert.equal(exactDuplicate.relativeStrength, 8);

    const missing = computeNiftyRelativeStrengthForHistory({
      stockHistory: history.filter((bar) => bar.date !== sessions[12]),
      marketSessionDates: sessions,
      targetDate,
      niftyReturn1mPct: 2,
    });
    assert.equal(missing.available, false);
    assert.equal(missing.relativeStrength, null);

    const conflict = computeNiftyRelativeStrengthForHistory({
      stockHistory: [...history, { ...history[5], close: 999 }],
      marketSessionDates: sessions,
      targetDate,
      niftyReturn1mPct: 2,
    });
    assert.equal(conflict.available, false);
    assert.equal(conflict.relativeStrength, null);
  });
});


describe('Expected NSE session calendar preservation', () => {
  it('keeps missing Bhavcopy dates in the market-session calendar so indicators cannot skip them', () => {
    const fixture = buildPipelineFixture();
    try {
      const missingDate = fixture.days[fixture.days.length - 5];
      const missingPath = path.join(
        fixture.tmpRoot,
        'data',
        'cache',
        'delivery',
        isoToFilename(missingDate)
      );
      fs.unlinkSync(missingPath);

      const engine = new NsePipelineEngine({
        rootDir: fixture.tmpRoot,
        referenceIsoDate: fixture.latestDate,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      engine.ensureLoaded();

      assert.ok(
        engine.getTradingSessionDates().includes(missingDate),
        'Expected session calendar must retain a missing archive date rather than removing it'
      );
    } finally {
      fs.rmSync(fixture.tmpRoot, { recursive: true, force: true });
    }
  });
});
