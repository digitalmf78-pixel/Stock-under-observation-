import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSeriesDeliveryTimeline,
  computeAverageDelivery5D,
  computeDeliveryCategoryAtSlice,
  computeDynamicDeliveryStreak,
  type DeliverySessionInput,
} from '../server/deliveryClassifier.ts';
import {
  backfillNseBhavcopiesToMinSessions,
  getCachedBhavcopyDates,
  isNseTradingDay,
  loadNseTradingCalendar,
} from '../server/liveFetcher.ts';
import { NsePipelineEngine } from '../server/nsePipeline.ts';

function makeTradingSessions(
  values: Array<number | null>,
  startIso = '2026-10-15',
  series = 'EQ'
): DeliverySessionInput[] {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return values.map((delivPer, idx) => ({
    date: new Date(startMs + idx * 86_400_000).toISOString().slice(0, 10),
    series,
    delivPer,
  }));
}

describe('Phase 2: Cycle A Validation (tests/nsePipeline.test.ts)', () => {
  it('distinguishes 4 vs 5 consecutive qualifying rolling 5-session windows and rejects scattered windows', () => {
    // 8 sessions >= 60% -> 4 rolling 5-session windows -> Cycle B passes, Cycle A MUST FAIL
    const fourWindows = makeTradingSessions([62, 62, 62, 62, 62, 62, 62, 62]);
    const resFour = computeDeliveryCategoryAtSlice(
      fourWindows,
      fourWindows[fourWindows.length - 1].date,
      false
    );
    assert.equal(resFour.rolling5dGt60Count, 4);
    assert.equal(resFour.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resFour.passA, false);
    assert.equal(resFour.passB, true);
    assert.equal(resFour.deliveryCategory, 'B_ONLY');

    // 9 sessions >= 60% -> 5 consecutive rolling 5-session windows -> Cycle A PASSES
    const fiveWindows = makeTradingSessions([60, 60, 60, 60, 60, 60, 60, 60, 60]);
    const resFive = computeDeliveryCategoryAtSlice(
      fiveWindows,
      fiveWindows[fiveWindows.length - 1].date,
      false
    );
    assert.equal(resFive.rolling5dGt60Count, 5);
    assert.equal(resFive.maxConsecutiveRolling5dGt60, 5);
    assert.equal(resFive.passA, true);
    assert.equal(resFive.passB, true);
    assert.equal(resFive.deliveryCategory, 'A_AND_B');

    // 9 sessions where 9th dips to 59.95% -> 5th rolling window averages 59.99% (< 60%) -> Cycle A FAILS
    const boundaryFail = makeTradingSessions([60, 60, 60, 60, 60, 60, 60, 60, 59.95]);
    const resBoundary = computeDeliveryCategoryAtSlice(
      boundaryFail,
      boundaryFail[boundaryFail.length - 1].date,
      false
    );
    assert.equal(resBoundary.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resBoundary.passA, false);

    // Scattered >= 5 qualifying rolling windows (4 + dip + 3 = 7 total, maxConsecutive = 4) -> Cycle A FAILS
    const scattered = makeTradingSessions([
      65, 65, 65, 65, 65, 65, 65, 65, // 4 consecutive qualifying windows
      10, 35, 35, 35, 35, 35,         // resets streak cleanly
      65, 65, 65, 65, 65, 65, 65,     // 3 consecutive qualifying windows
    ]);
    const resScattered = computeDeliveryCategoryAtSlice(
      scattered,
      scattered[scattered.length - 1].date,
      false
    );
    assert.equal(resScattered.rolling5dGt60Count, 7);
    assert.equal(resScattered.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resScattered.passA, false);
    assert.equal(resScattered.deliveryCategory, 'B_ONLY');
  });

  it('resets consecutive streak immediately on failure and handles dynamic dates without static overrides', () => {
    // 10 sessions ending on 2026-11-13: proves no hardcoded override alters dynamic streak
    const unbroken = makeTradingSessions(
      [63, 63, 63, 63, 63, 63, 63, 63, 63, 63],
      '2026-11-04'
    );
    assert.equal(unbroken[unbroken.length - 1].date, '2026-11-13');

    const streakOk = computeDynamicDeliveryStreak(unbroken, false, '2026-11-13');
    assert.equal(streakOk.latestCategory, 'A_AND_B');
    assert.equal(streakOk.consecutiveStreak, 6);
    assert.equal(streakOk.totalQualifyingSessions, 6);
    assert.equal(streakOk.firstStreakDate, '2026-11-08');
    assert.equal(streakOk.deliveryStatus, 'ACTIVE_STREAK_6D');

    // Break qualification with sufficient trailing low-delivery sessions -> consecutiveStreak resets to 0
    const broken = makeTradingSessions([
      65, 65, 65, 65, 65, // idx 4 qualifies (B_ONLY)
      65,                 // idx 5 qualifies (B_ONLY)
      ...new Array<number>(26).fill(15), // exits 30-day lookback -> NONE
    ]);
    const streakReset = computeDynamicDeliveryStreak(broken, false);
    assert.equal(streakReset.latestCategory, 'NONE');
    assert.equal(streakReset.consecutiveStreak, 0);
    assert.equal(streakReset.firstStreakDate, '');
    assert.equal(streakReset.deliveryStatus, 'NONE');
    assert.ok(streakReset.totalQualifyingSessions >= 2);
  });

  it('handles missing delivery values, missed NSE market sessions, series switches, and duplicate dates safely', () => {
    // Null or NaN values inside a rolling 5-session window break contiguity (never skipped/collapsed)
    const withNullGap = makeTradingSessions([
      68, 68, 68, 68, 68, 68, 68, 68, // 4 consecutive windows
      null,
      68, 68, 68, 68, 68, 68, 68, 68, // 4 consecutive windows
    ]);
    const resNullGap = computeDeliveryCategoryAtSlice(
      withNullGap,
      withNullGap[withNullGap.length - 1].date,
      false
    );
    assert.equal(resNullGap.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resNullGap.passA, false);
    assert.equal(computeAverageDelivery5D(makeTradingSessions([70, 70, 70, Number.NaN, 70]), false), null);

    // Missed NSE market session injected via marketSessionDates breaks rolling window contiguity
    const marketSessions = Array.from({ length: 17 }, (_, idx) =>
      new Date(Date.parse('2026-11-01T00:00:00Z') + idx * 86_400_000).toISOString().slice(0, 10)
    );
    const sparseHistory: DeliverySessionInput[] = marketSessions
      .filter((_, idx) => idx !== 8) // missing symbol row on NSE session idx 8
      .map((date) => ({ date, series: 'EQ', delivPer: 72 }));

    // Inject duplicate same-date non-matching series BE row + duplicate EQ row to verify deduplication & EQ preference
    sparseHistory.push({ date: marketSessions[2], series: 'BE', delivPer: 10 });
    sparseHistory.push({ date: marketSessions[10], series: 'EQ', delivPer: 72 });

    const timeline = buildSeriesDeliveryTimeline(sparseHistory, 'EQ', marketSessions);
    assert.equal(timeline.length, 17);
    assert.equal(timeline[2].series, 'EQ');
    assert.equal(timeline[2].delivPer, 72);
    assert.equal(timeline[8].delivPer, null);

    const resMissedSession = computeDeliveryCategoryAtSlice(
      timeline,
      marketSessions[marketSessions.length - 1],
      false
    );
    assert.equal(resMissedSession.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resMissedSession.passA, false);

    // Series switch on session 8 (BE instead of EQ) creates a null gap without marketSessionDates too
    const mixedSeries: DeliverySessionInput[] = marketSessions.map((date, idx) =>
      idx === 8 ? { date, series: 'BE', delivPer: 100 } : { date, series: 'EQ', delivPer: 70 }
    );
    const seriesTimeline = buildSeriesDeliveryTimeline(mixedSeries, 'EQ');
    assert.equal(seriesTimeline[8].delivPer, null);
    const resSeriesSwitch = computeDeliveryCategoryAtSlice(
      seriesTimeline,
      seriesTimeline[seriesTimeline.length - 1].date,
      false
    );
    assert.equal(resSeriesSwitch.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resSeriesSwitch.passA, false);
  });

  it('handles historical backfill cleanly without breaking trailing streaks or Cycle A rules', { timeout: 60000 }, async () => {
    // 1. Prepending backfilled historical sessions updates historical qualification totals without altering trailing Cycle A or current streak
    const recentTail = makeTradingSessions([65, 65, 65, 65, 65, 65, 65, 65, 65], '2026-11-10');
    const priorGapDay = makeTradingSessions([20], '2026-11-09');
    const backfilledHistory = makeTradingSessions(
      [75, 75, 75, 75, 75, 75, 75, 75, 75],
      '2026-10-01'
    );

    const beforeBackfill = computeDynamicDeliveryStreak([...priorGapDay, ...recentTail], false);
    const afterBackfill = computeDynamicDeliveryStreak(
      [...backfilledHistory, ...priorGapDay, ...recentTail],
      false
    );

    assert.equal(beforeBackfill.consecutiveStreak, 5);
    assert.equal(afterBackfill.consecutiveStreak, 5);
    assert.equal(afterBackfill.firstStreakDate, beforeBackfill.firstStreakDate);
    assert.equal(afterBackfill.latestCategory, 'A_AND_B');
    assert.ok(afterBackfill.totalQualifyingSessions > beforeBackfill.totalQualifyingSessions);

    // 2. Local Bhavcopy backfill check preserves existing >=200 historical trading sessions with zero re-downloads
    const cachedDates = getCachedBhavcopyDates();
    assert.ok(cachedDates.length >= 200, `Expected >=200 cached Bhavcopy sessions, got ${cachedDates.length}`);
    const latestCachedIso = cachedDates[cachedDates.length - 1];
    const backfillRes = await backfillNseBhavcopiesToMinSessions({
      minSessions: 200,
      targetSessions: 200,
      referenceIsoDate: latestCachedIso,
      asOfEodClosed: true,
    });
    assert.equal(backfillRes.meetsMinSessions, true);
    assert.deepEqual(backfillRes.downloadedDates, []);
    assert.equal(backfillRes.finalCachedCount, cachedDates.length);

    // 3. Verify live pipeline historical slice evaluation (no future data leak) & Cycle A invariant on real NSE data
    const liveCachedPipeline = new NsePipelineEngine({
      referenceIsoDate: latestCachedIso,
      asOfEodClosed: true,
    });
    liveCachedPipeline.ensureLoaded();
    const meta = liveCachedPipeline.getScreenerSessionMeta();
    assert.ok(meta.sessionDates.length >= 200);

    const midHistoricalDate = meta.sessionDates[Math.max(40, meta.sessionDates.length - 15)];
    const historicalSnapshot = liveCachedPipeline.getT1T2SnapshotForDate(midHistoricalDate);
    assert.ok(historicalSnapshot.length > 0);
    for (const snap of historicalSnapshot.slice(0, 20)) {
      assert.ok(
        snap.swingTier === 'TIER_1_READY' || snap.swingTier === 'TIER_2_ACCUMULATION',
        `Unexpected swingTier ${snap.swingTier} for ${snap.symbol}`
      );
      const hist = liveCachedPipeline.getHistoryForSymbol(snap.symbol);
      const exactRow = hist.find((h) => h.date === midHistoricalDate);
      assert.ok(exactRow, `Missing historical row at ${midHistoricalDate} for ${snap.symbol}`);
      assert.equal(snap.closePrice, exactRow.close);
    }

    const allRows = liveCachedPipeline.getAllScreenerRows();
    const cycleARows = allRows.filter(
      (r) => r.deliveryCategory === 'A_ONLY' || r.deliveryCategory === 'A_AND_B'
    );
    assert.ok(cycleARows.length > 0);
    for (const row of cycleARows) {
      const history = liveCachedPipeline.getHistoryForSymbol(row.symbol);
      assert.ok(history.length > 0, `Missing history for Cycle A stock ${row.symbol}`);
      const seriesTimeline = buildSeriesDeliveryTimeline(
        history,
        row.series,
        meta.sessionDates
      );
      const slice = computeDeliveryCategoryAtSlice(
        seriesTimeline,
        meta.latestDate,
        row.isIpo
      );
      assert.equal(slice.passA, true, `${row.symbol} failed passA on re-evaluation`);
      if (!(row.isIpo && slice.valid30dCount < 5)) {
        assert.ok(
          slice.maxConsecutiveRolling5dGt60 >= 5,
          `${row.symbol} marked ${row.deliveryCategory} but had maxConsecutiveRolling5dGt60=${slice.maxConsecutiveRolling5dGt60}`
        );
      }
    }
  });

  it('reconciles Screener and getStockDetail EMA21/RSI14 for short/IPO histories (< 21 and < 15 sessions)', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipo-indicator-parity-'));
    try {
      const inputsDir = path.join(tmpRoot, 'data', 'inputs');
      const researchDir = path.join(tmpRoot, 'data', 'research');
      const cacheDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
      fs.mkdirSync(inputsDir, { recursive: true });
      fs.mkdirSync(researchDir, { recursive: true });
      fs.mkdirSync(cacheDir, { recursive: true });

      const calPath = path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json');
      if (fs.existsSync(calPath)) {
        fs.copyFileSync(calPath, path.join(inputsDir, 'nse_trading_calendar.json'));
      }

      const cal = loadNseTradingCalendar(process.cwd());
      const sessions: string[] = [];
      let ms = Date.parse('2026-10-01T00:00:00Z');
      while (sessions.length < 25) {
        const iso = new Date(ms).toISOString().slice(0, 10);
        if (isNseTradingDay(iso, cal)) sessions.push(iso);
        ms += 86_400_000;
      }

      const ipoListingDate = sessions[sessions.length - 10]; // 10 traded bars (< 15 & < 21)
      const overrides: Record<string, unknown> = {
        SHORTIPOTEST: {
          symbol: 'SHORTIPOTEST',
          asOfDate: sessions[sessions.length - 1],
          source: 'TestFixture',
          sourceUrl: 'https://example.invalid',
          financialPeriodEnd: '2026-09-30',
          providerSector: 'IT',
          companyName: 'Short IPO Test Ltd',
          firstTradeDateIso: ipoListingDate,
          instrumentType: 'EQUITY',
          checks: [],
          passCount: 0,
          failCount: 0,
          missingCount: 7,
          blockedCount: 7,
          coverage: 'MISSING',
        },
      };
      for (let i = 1; i <= 60; i++) {
        const sym = `FILL${String(i).padStart(3, '0')}`;
        overrides[sym] = {
          symbol: sym,
          asOfDate: sessions[sessions.length - 1],
          source: 'TestFixture',
          sourceUrl: 'https://example.invalid',
          financialPeriodEnd: '2026-09-30',
          providerSector: 'IT',
          companyName: sym,
          firstTradeDateIso: '2019-01-01',
          instrumentType: 'EQUITY',
          checks: [],
          passCount: 0,
          failCount: 0,
          missingCount: 7,
          blockedCount: 7,
          coverage: 'MISSING',
        };
      }
      fs.writeFileSync(
        path.join(researchDir, 'live_fundamental_overrides.json'),
        JSON.stringify(overrides),
        'utf-8'
      );

      const monthsShort = [
        'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
      ];
      const csvHeader =
        'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

      for (let idx = 0; idx < sessions.length; idx++) {
        const iso = sessions[idx];
        const [y, m, d] = iso.split('-');
        const bhavDate = `${d}-${monthsShort[Number(m) - 1]}-${y}`;
        const lines: string[] = [csvHeader];

        if (idx >= sessions.length - 10) {
          const close = 150 + (idx - (sessions.length - 10)) * 3;
          lines.push(
            `SHORTIPOTEST, EQ, ${bhavDate}, ${close - 2}, ${close - 1}, ${close + 1}, ${close - 2}, ${close}, ${close}, ${close}, 250000, ${((close * 250000) / 100000).toFixed(2)}, 1200, 175000, 70.00`
          );
        }
        for (let i = 1; i <= 60; i++) {
          const sym = `FILL${String(i).padStart(3, '0')}`;
          lines.push(
            `${sym}, EQ, ${bhavDate}, 100, 100, 102, 99, 101, 101, 101, 50000, 50.5, 500, 30000, 60.00`
          );
        }
        fs.writeFileSync(
          path.join(cacheDir, `sec_bhavdata_full_${d}${m}${y}.csv`),
          lines.join('\n'),
          'utf-8'
        );
      }

      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: sessions[sessions.length - 1],
        asOfEodClosed: true,
        minRows: 40,
        minSessions: 25,
      });

      const detail = engine.getStockDetail('SHORTIPOTEST');
      assert.ok(detail);
      assert.equal(detail.summary.isIpo, true);
      assert.equal(detail.history.length, 10);
      assert.notEqual(detail.summary.ema21, null);
      assert.notEqual(detail.summary.rsi14, null);

      const latestHist = detail.history[detail.history.length - 1];
      assert.equal(latestHist.ema21, detail.summary.ema21);
      assert.equal(
        latestHist.rsi14,
        Number((detail.summary.rsi14 as number).toFixed(2))
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strictly validates Mainboard equity verification for EQ, BE, BZ, SME, unknown, conflict, and missing series', () => {
    const engine = new NsePipelineEngine();
    const verify = (sym: string, series?: string) => (engine as any).isVerifiedMainboardEquity(sym, series);

    const latestMap = (engine as any).latestBhavcopySeriesBySymbol as Map<string, { date: string; series: string }>;
    const fundMap = (engine as any).fundamentalsBySymbol as Map<string, any>;

    // 1. Verified EQ with valid NSE evidence
    latestMap.set('TESTEQ', { date: '2026-12-01', series: 'EQ' });
    fundMap.set('TESTEQ', { symbol: 'TESTEQ', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTEQ', 'EQ'), true);

    // 2. Verified BE with valid NSE evidence
    latestMap.set('TESTBE', { date: '2026-12-01', series: 'BE' });
    fundMap.set('TESTBE', { symbol: 'TESTBE', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTBE', 'BE'), true);

    // 3. Verified BZ with valid NSE evidence
    latestMap.set('TESTBZ', { date: '2026-12-01', series: 'BZ' });
    fundMap.set('TESTBZ', { symbol: 'TESTBZ', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTBZ', 'BZ'), true);

    // 4. SM and ST exclusion
    latestMap.set('TESTSM', { date: '2026-12-01', series: 'SM' });
    assert.equal(verify('TESTSM', 'SM'), false);
    latestMap.set('TESTST', { date: '2026-12-01', series: 'ST' });
    assert.equal(verify('TESTST', 'ST'), false);

    // 5. UNKNOWN series
    latestMap.set('TESTUNKN', { date: '2026-12-01', series: 'UNKNOWN' });
    assert.equal(verify('TESTUNKN', 'UNKNOWN'), false);

    // 6. CONFLICT series
    latestMap.set('TESTCONF', { date: '2026-12-01', series: 'CONFLICT' });
    assert.equal(verify('TESTCONF', 'CONFLICT'), false);

    // 7. Missing series
    assert.equal(verify('TESTMISSING'), false);

    // 8. Unsupported series
    latestMap.set('TESTUNSUPPORTED', { date: '2026-12-01', series: 'IL' });
    assert.equal(verify('TESTUNSUPPORTED', 'IL'), false);

    // 9. Unverified function argument (passing EQ when bhavcopy has SM)
    latestMap.set('TESTUNVERIFIEDARG', { date: '2026-12-01', series: 'SM' });
    assert.equal(verify('TESTUNVERIFIEDARG', 'EQ'), false);

    // 10. Conflicting argument and Bhavcopy series
    latestMap.set('TESTCONFLICTARG', { date: '2026-12-01', series: 'BE' });
    assert.equal(verify('TESTCONFLICTARG', 'EQ'), false);

    // 11. Sector/market-cap information without NSE Mainboard evidence
    fundMap.set('TESTMETADATAONLY', { symbol: 'TESTMETADATAONLY', providerSector: 'IT', marketCapInr: 5000000000, coverage: 'PARTIAL' });
    assert.equal(verify('TESTMETADATAONLY'), false);

    // 12. BSE listing without NSE Mainboard evidence
    fundMap.set('TESTBSEONLY', { symbol: 'TESTBSEONLY', bseScripCode: '500112', bseQuoteMapped: true, coverage: 'MISSING' });
    assert.equal(verify('TESTBSEONLY'), false);

    // 13. Valid Mainboard stock with missing fundamental data (has verified EQ series)
    latestMap.set('TESTVALIDSRAMMISSINGFUND', { date: '2026-12-01', series: 'EQ' });
    fundMap.set('TESTVALIDSRAMMISSINGFUND', { symbol: 'TESTVALIDSRAMMISSINGFUND', coverage: 'MISSING', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTVALIDSRAMMISSINGFUND', 'EQ'), true);
  });
});
