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
  resolveLatestExpectedEodDate,
} from '../server/liveFetcher.ts';
import { parseCsvLine } from '../server/csvParser.ts';
import { NsePipelineEngine } from '../server/nsePipeline.ts';
import { isEligibleRecommendedPickFreshness } from '../server/fundamentalAudit.ts';
import { writeNseSecurityMasterTestFixture } from './helpers/nseSecurityMasterFixture.ts';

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

describe('Recommended Picks fundamental freshness eligibility', () => {
  it('allows latest and policy-valid older periods', () => {
    assert.equal(isEligibleRecommendedPickFreshness('LATEST'), true);
    assert.equal(isEligibleRecommendedPickFreshness('OLD_3M'), true);
  });

  it('rejects stale and undated fundamental periods', () => {
    assert.equal(isEligibleRecommendedPickFreshness('STALE'), false);
    assert.equal(isEligibleRecommendedPickFreshness('NOT_AVAILABLE'), false);
  });
});

describe('NSE trading calendar date validation', () => {
  it('rejects impossible calendar dates instead of allowing JavaScript date rollover', () => {
    const emptyCalendar = {
      holidaysByYear: new Map<string, Set<string>>(),
      specialSessions: new Set<string>(),
    } as ReturnType<typeof loadNseTradingCalendar>;

    assert.equal(isNseTradingDay('2026-02-31', emptyCalendar), false);
    assert.equal(isNseTradingDay('2026-04-31', emptyCalendar), false);
    assert.equal(isNseTradingDay('2026-13-01', emptyCalendar), false);
    assert.equal(isNseTradingDay('2024-02-29', emptyCalendar), true);
  });
});

describe('NSE expected EOD publication-time boundary', () => {
  const emptyCalendar = {
    holidaysByYear: new Map<string, Set<string>>(),
    specialSessions: new Set<string>(),
  } as ReturnType<typeof loadNseTradingCalendar>;

  it('does not mark the current trading session missing before ~18:00 IST, but expects it after the publication window', () => {
    const noCachedFiles = new Set<string>();
    const beforePublication = resolveLatestExpectedEodDate(emptyCalendar, noCachedFiles, {
      now: new Date('2026-12-08T12:29:00.000Z'), // 17:59 IST
    });
    const afterPublication = resolveLatestExpectedEodDate(emptyCalendar, noCachedFiles, {
      now: new Date('2026-12-08T12:30:00.000Z'), // 18:00 IST
    });

    assert.equal(beforePublication, '2026-12-07');
    assert.equal(afterPublication, '2026-12-08');
  });

  it('includes an already validated current-day Bhavcopy before publication and honors explicit EOD overrides', () => {
    const cachedToday = new Set(['2026-12-08']);
    assert.equal(
      resolveLatestExpectedEodDate(emptyCalendar, cachedToday, {
        now: new Date('2026-12-08T12:00:00.000Z'),
      }),
      '2026-12-08'
    );
    assert.equal(
      resolveLatestExpectedEodDate(emptyCalendar, new Set(), {
        now: new Date('2026-12-08T12:30:00.000Z'),
        asOfEodClosed: false,
      }),
      '2026-12-07'
    );
    assert.equal(
      resolveLatestExpectedEodDate(emptyCalendar, new Set(), {
        now: new Date('2026-12-08T11:00:00.000Z'),
        asOfEodClosed: true,
      }),
      '2026-12-08'
    );
  });
});

describe('Latest T1/T2 snapshot tier evidence', () => {
  it('recomputes the latest snapshot tier instead of trusting a stale cached label', () => {
    const engine = new NsePipelineEngine();
    const state = engine as any;
    state.initialized = true;
    state.latestSessionDate = '2026-10-20';
    state.screenerRows = [{
      symbol: 'SNAPSHOT_STALE_T1',
      companyName: 'Snapshot test',
      providerSector: 'Test',
      isIpo: false,
      listingDate: '2020-01-01',
      sessionsCount: 200,
      swingTier: 'TIER_1_READY',
      series: 'EQ',
      isT2tSeries: false,
      deliveryCategory: 'A_AND_B',
      avgTurnover20DCr: 12,
      liquidityPass: true,
      aboveEma21: false, aboveEma44: true, ema44: 101,
      delivQtyRatio: 1.5,
      rvol: 1.2,
      changePct: 1,
      rsi14: 60,
      closePrice: 110,
      delivPer: 70,
      ema21: 100,
    }];

    const snapshot = engine.getT1T2SnapshotForDate('2026-10-20');
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].swingTier, 'TIER_2_ACCUMULATION');
  });
});

describe('Signal History Delivery A/B filters', () => {
  it('matches current A and B categories and rejects legacy B_ONLY', () => {
    const engine = new NsePipelineEngine();
    const state = engine as any;
    state.initialized = true;
    state.signals = [
      { symbol: 'AB_BOTH', eodDate: '2026-12-01', setupType: 'TEST', deliveryCategory: 'A_AND_B' },
      { symbol: 'A_ONLY', eodDate: '2026-12-01', setupType: 'TEST', deliveryCategory: 'A_ONLY' },
      { symbol: 'LEGACY_B_ONLY', eodDate: '2026-12-01', setupType: 'TEST', deliveryCategory: 'B_ONLY' },
      { symbol: 'NO_DELIVERY', eodDate: '2026-12-01', setupType: 'TEST', deliveryCategory: 'NONE' },
    ];

    const aRows = engine.querySignals({ delivery: 'A' }).rows.map((row) => row.symbol);
    const bRows = engine.querySignals({ delivery: 'B' }).rows.map((row) => row.symbol);
    const legacyBOnlyRows = engine.querySignals({ delivery: 'B_ONLY' }).rows;
    assert.deepEqual(aRows, ['AB_BOTH', 'A_ONLY']);
    assert.deepEqual(bRows, ['AB_BOTH']);
    assert.deepEqual(legacyBOnlyRows, []);
  });
});

describe('Delivery A/B latest five consecutive trading-session rules', () => {
  it('qualifies only when the latest five sessions meet both A and B', () => {
    const five = makeTradingSessions(new Array(5).fill(60));
    const fiveRes = computeDeliveryCategoryAtSlice(five, five[4].date, false);
    assert.equal(fiveRes.total30dSessions, 5);
    assert.equal(fiveRes.valid30dCount, 5);
    assert.equal(fiveRes.deliveryCategory, 'A_AND_B');

    const olderFiveOnly = makeTradingSessions([...new Array(5).fill(80), ...new Array(10).fill(40)]);
    const old = computeDeliveryCategoryAtSlice(olderFiveOnly, olderFiveOnly[14].date, false);
    assert.equal(old.passA, false);
    assert.equal(old.passB, false);
    assert.equal(old.deliveryCategory, 'NONE');

    const latestOneBelow = makeTradingSessions([...new Array(4).fill(100), 59]);
    const a = computeDeliveryCategoryAtSlice(latestOneBelow, latestOneBelow[4].date, false);
    assert.equal(a.passA, true);
    assert.equal(a.passB, false);
    assert.equal(a.deliveryCategory, 'A_ONLY');
  });

  it('caps the lookback at the latest 30 trading sessions', () => {
    const history = makeTradingSessions([...new Array(30).fill(70), ...new Array(30).fill(10)]);
    const firstWindow = computeDeliveryCategoryAtSlice(history, history[29].date, false);
    const latestWindow = computeDeliveryCategoryAtSlice(history, history[59].date, false);
    assert.equal(firstWindow.deliveryCategory, 'A_AND_B');
    assert.equal(latestWindow.total30dSessions, 30);
    assert.equal(latestWindow.deliveryCategory, 'NONE');
  });
});

describe('Dynamic consecutive rolling A_AND_B eligibility streak', () => {
  it('requires five consecutive qualifying rolling five-session windows', () => {
    const sessions = makeTradingSessions(new Array(34).fill(63));
    const streak = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(streak.latestCategory, 'A_AND_B');
    assert.equal(streak.consecutiveStreak, 30);
    assert.equal(streak.totalQualifyingSessions, 30);
    assert.equal(streak.firstStreakDate, sessions[4].date);
  });

  it('resets the qualifying streak when a rolling A/B window fails', () => {
    const sessions = makeTradingSessions([
      ...new Array(34).fill(70),
      ...new Array(5).fill(0),
      ...new Array(31).fill(70),
    ]);
    const streak = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(streak.latestCategory, 'A_AND_B');
    assert.equal(streak.consecutiveStreak, 27);
  });
});

describe('Missing NSE sessions and series integrity', () => {
  it('fails closed when a delivery value or a market session is missing', () => {
    const withNull = makeTradingSessions([...new Array(29).fill(70), null]);
    const nullResult = computeDeliveryCategoryAtSlice(withNull, withNull[29].date, false);
    assert.equal(nullResult.deliveryCategory, 'WAIT_FOR_DATA');
    assert.equal(nullResult.valid30dCount, 29);
    assert.equal(computeAverageDelivery5D(makeTradingSessions([70, 70, 70, Number.NaN, 70]), false), null);

    const marketSessions = Array.from({ length: 30 }, (_, idx) =>
      new Date(Date.parse('2026-11-01T00:00:00Z') + idx * 86_400_000).toISOString().slice(0, 10)
    );
    const sparseHistory: DeliverySessionInput[] = marketSessions
      .filter((_, idx) => idx !== 8)
      .map((date) => ({ date, series: 'EQ', delivPer: 72 }));
    sparseHistory.push({ date: marketSessions[2], series: 'BE', delivPer: 10 });
    sparseHistory.push({ date: marketSessions[10], series: 'EQ', delivPer: 72 });
    const timeline = buildSeriesDeliveryTimeline(sparseHistory, 'EQ', marketSessions);
    assert.equal(timeline.length, 30);
    assert.equal(timeline[8].delivPer, null);
    assert.equal(timeline[2].series, 'CONFLICT');
    assert.equal(timeline[2].delivPer, null);
    const result = computeDeliveryCategoryAtSlice(timeline, marketSessions[29], false);
    assert.equal(result.deliveryCategory, 'A_AND_B');
    assert.equal(result.valid30dCount, 28);
    assert.ok(computeDynamicDeliveryStreak(timeline, false, marketSessions[29]).consecutiveStreak >= 5);
  });

  it('does not allow BE/BZ sessions to qualify as EQ accumulation', () => {
    for (const series of ['BE', 'BZ']) {
      const sessions = makeTradingSessions(new Array(30).fill(100), '2026-11-01', series);
      const result = computeDeliveryCategoryAtSlice(sessions, sessions[29].date, false);
      assert.equal(result.deliveryCategory, 'NONE');
      assert.equal(result.passA, false);
      assert.equal(result.passB, false);
    }
  });
});

describe('Historical backfill and live pipeline integration', () => {
  it('handles historical backfill cleanly without breaking trailing streaks or Cycle A rules', { timeout: 60000 }, async (t) => {
    // 1. Prepending backfilled historical sessions updates historical qualification totals without altering trailing Cycle A or current streak
    const backfilledHistory = makeTradingSessions(new Array(34).fill(75), '2026-08-20');
    // A full 30-session low-delivery reset separates old history from the recent qualifying tail.
    const resetWindow = makeTradingSessions(new Array(30).fill(0), '2026-09-23');
    const recentTail = makeTradingSessions(new Array(33).fill(65), '2026-10-23');

    const beforeBackfill = computeDynamicDeliveryStreak([...resetWindow, ...recentTail], false);
    const afterBackfill = computeDynamicDeliveryStreak(
      [...backfilledHistory, ...resetWindow, ...recentTail],
      false
    );

    // The current streak is diagnostic, not an A/B eligibility gate. Backfilling
    // older sessions must not change the already-established trailing streak.
    assert.ok(beforeBackfill.consecutiveStreak > 0);
    assert.equal(afterBackfill.consecutiveStreak, beforeBackfill.consecutiveStreak);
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

    // 3. Live NSE integration needs a complete, internally consistent archive. GitHub Actions
    // does not guarantee that external NSE source files remain available for historical sessions;
    // deterministic delivery/backfill checks above still run in CI.
    if (process.env.CI === 'true') {
      t.skip('Live historical NSE pipeline integration requires a complete, consistent local archive.');
      return;
    }

    // Verify live pipeline historical slice evaluation (no future data leak) & Cycle A invariant on real NSE data
    const liveCachedPipeline = new NsePipelineEngine({
      referenceIsoDate: latestCachedIso,
      asOfEodClosed: true,
    });
    liveCachedPipeline.ensureLoaded();
    const meta = liveCachedPipeline.getScreenerSessionMeta();
    assert.ok(meta.sessionDates.length >= 200);

    const midHistoricalDate = meta.sessionDates[Math.max(40, meta.sessionDates.length - 15)];
    const historicalSnapshot = liveCachedPipeline.getT1T2SnapshotForDate(midHistoricalDate);
    // With the stricter five-window Cycle A rule, a historical date may correctly have no
    // qualifying stocks. Any returned rows must still be valid T1/T2 candidates from that date.
    assert.ok(Array.isArray(historicalSnapshot));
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

    const t2tWatch = liveCachedPipeline.getT2TExclusionWatch();
    assert.equal(t2tWatch.total, t2tWatch.rows.length);
    for (const row of t2tWatch.rows) {
      assert.ok(row.series === 'BE' || row.series === 'BZ');
      assert.equal(row.status, 'EXCLUDED_T2T');
      assert.ok(row.reason.includes('excluded from the EQ Stock Selection'));
      assert.ok(row.recentSessions.length <= 5);
      const history = liveCachedPipeline.getHistoryForSymbol(row.symbol);
      assert.ok(history.some((bar) => bar.date === row.lastSeenDate && bar.series === row.series));
      assert.ok(!liveCachedPipeline.getAllSymbols().includes(row.symbol), `${row.symbol} leaked into the EQ screener universe`);
    }

    const allRows = liveCachedPipeline.getAllScreenerRows();
    const cycleARows = allRows.filter(
      (r) => r.swingTier === 'TIER_1_READY' || r.swingTier === 'TIER_2_ACCUMULATION'
    );
    for (const row of cycleARows) {
      assert.ok(
        row.deliveryCategory === 'A_AND_B' || row.deliveryCategory === 'A_ONLY',
        `${row.symbol} entered T1/T2 without A-or-B eligibility: ${row.deliveryCategory}`
      );
      assert.ok((row.valid30dSessions ?? 0) >= 5, `${row.symbol} entered T1/T2 with fewer than five valid observations`);
      const history = liveCachedPipeline.getHistoryForSymbol(row.symbol);
      assert.ok(history.length > 0, `Missing history for Cycle A stock ${row.symbol}`);
      const asOfDate = history[history.length - 1].date;
      const seriesTimeline = buildSeriesDeliveryTimeline(
        history,
        row.series,
        meta.sessionDates
      );
      const slice = computeDeliveryCategoryAtSlice(
        seriesTimeline,
        asOfDate,
        row.isIpo
      );
      assert.equal(slice.passA, true, `${row.symbol} failed passA on re-evaluation`);
      assert.equal(
        slice.passB,
        slice.deliveryCategory === 'A_AND_B',
        `${row.symbol} B classification is inconsistent with its five daily values`
      );
      const streak = computeDynamicDeliveryStreak(seriesTimeline, row.isIpo, asOfDate);
      assert.ok(
        streak.latestCategory === 'A_AND_B' || streak.latestCategory === 'A_ONLY',
        `${row.symbol} failed A-or-B re-evaluation`
      );
    }
  });

  it('keeps standard-period technical indicators unavailable for short IPO histories', () => {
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

      const makeYahooBars = (latestDate: string) => {
        const dates: string[] = [];
        let cursor = Date.parse(`${latestDate}T00:00:00Z`);
        while (dates.length < 200) {
          const iso = new Date(cursor).toISOString().slice(0, 10);
          if (isNseTradingDay(iso, cal)) dates.push(iso);
          cursor -= 86_400_000;
        }
        dates.reverse();
        return dates.map((date, index) => ({ date, close: 100 + index / 10 }));
      };
      const freshYahooBars = makeYahooBars(sessions[sessions.length - 1]);
      const staleYahooBars = makeYahooBars(sessions[sessions.length - 2]);
      const duplicateYahooBars = makeYahooBars(sessions[sessions.length - 1]);
      duplicateYahooBars[150].date = duplicateYahooBars[149].date;
      fs.writeFileSync(
        path.join(researchDir, 'bot_yahoo_cache.json'),
        JSON.stringify({
          FILL001: { symbol: 'FILL001', fetchedAtUtc: '2026-11-01T00:00:00.000Z', bars: freshYahooBars },
          FILL002: { symbol: 'FILL002', fetchedAtUtc: '2026-11-01T00:00:00.000Z', bars: staleYahooBars },
          FILL003: { symbol: 'FILL003', fetchedAtUtc: '2026-11-01T00:00:00.000Z', bars: duplicateYahooBars },
          SHORTIPOTEST: { symbol: 'SHORTIPOTEST', fetchedAtUtc: '2026-11-01T00:00:00.000Z', bars: freshYahooBars },
        }),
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
          const deliveryQty = idx === sessions.length - 1 && sym === 'FILL001' ? 1_000 : 30_000;
          lines.push(
            `${sym}, EQ, ${bhavDate}, 100, 100, 102, 99, 101, 101, 101, 50000, 50.5, 500, ${deliveryQty}, 60.00`
          );
        }
        fs.writeFileSync(
          path.join(cacheDir, `sec_bhavdata_full_${d}${m}${y}.csv`),
          lines.join('\n'),
          'utf-8'
        );
      }

      writeNseSecurityMasterTestFixture(tmpRoot);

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
      assert.equal(detail.summary.sma20, null, 'Ten bars must not be labelled as SMA20');
      assert.equal(detail.summary.ema21, null, 'Ten bars must not be labelled as EMA21');
      assert.equal(detail.summary.rsi14, null, 'Ten bars must not be labelled as RSI14');
      assert.equal(detail.summary.atr14, null, 'Ten bars must not be labelled as ATR14');
      assert.equal(detail.summary.ema200, null, 'Yahoo EMA200 must not substitute for NSE Bhavcopy EMA200');
      assert.equal(detail.summary.ema200Source, 'UNAVAILABLE');
      assert.equal(detail.summary.distFrom35dHighPct, null, 'Ten bars must not be labelled as a 35-bar high');

      const screenerRows = (engine as any).screenerBySymbol as Map<string, any>;
      const freshYahooRow = screenerRows.get('FILL001');
      assert.equal(
        freshYahooRow?.delivPer,
        null,
        'Screener must not display raw DELIV_PER when it disagrees with DELIV_QTY / TTL_TRD_QNTY'
      );
      const fillDetail = engine.getStockDetail('FILL001');
      assert.ok(fillDetail, 'Expected Stock Detail fixture for FILL001');
      assert.equal(
        fillDetail.summary.delivPer,
        null,
        'Stock Detail summary must not display an unverified latest delivery percentage'
      );
      const latestFillDetailRow = [...fillDetail.history].reverse().find((bar) => bar.series === 'EQ');
      assert.equal(
        latestFillDetailRow?.delivPer,
        null,
        'Stock Detail history must not display an unverified delivery percentage'
      );
      assert.equal(freshYahooRow?.ema200, null, 'Yahoo EMA200 cannot substitute for a missing NSE Bhavcopy EMA200');
      assert.equal(freshYahooRow?.ema200Source, 'UNAVAILABLE');
      assert.equal(freshYahooRow?.ema200AsOfDate, null);
      assert.equal(
        freshYahooRow?.aboveEma200,
        null,
        'Yahoo EMA200 must not be compared against an NSE close without a verified common adjustment basis'
      );

      const staleYahooRow = screenerRows.get('FILL002');
      assert.equal(staleYahooRow?.ema200, null, 'A Yahoo EMA200 cache ending before the latest NSE session must not be used');
      assert.equal(staleYahooRow?.ema200Source, 'UNAVAILABLE');
      const duplicateYahooRow = screenerRows.get('FILL003');
      assert.equal(duplicateYahooRow?.ema200, null, 'A duplicate-date Yahoo cache must be rejected');
      assert.equal(duplicateYahooRow?.ema200Source, 'UNAVAILABLE');

      const latestHist = detail.history[detail.history.length - 1];
      assert.equal(latestHist.ema20, null);
      assert.equal(latestHist.ema21, null);
      assert.equal(latestHist.ema44, null);
      assert.equal(latestHist.ema50, null);
      assert.equal(latestHist.rsi14, null);
      assert.equal(latestHist.sma20, null);

      // Stock detail indicators must use the latest traded NSE series only.
      // Interleave extreme BE closes with 21 steadily rising EQ closes: EQ EMA21
      // should seed at 110 and RSI14 should be 100, unaffected by the BE series.
      const historyBySymbol = (engine as any).historyBySymbol as Map<string, any[]>;
      const isolatedSeriesHistory: Array<Record<string, unknown>> = [];
      for (let idx = 0; idx < 21; idx++) {
        const date = sessions[idx + 4];
        const base = {
          date,
          symbol: 'SHORTIPOTEST',
          prevClose: null,
          open: 100 + idx,
          high: 101 + idx,
          low: 99 + idx,
          avgPrice: null,
          turnoverLacs: null,
          delivQty: null,
          delivPer: null,
        };
        isolatedSeriesHistory.push({
          ...base,
          series: 'BE',
          close: 1000 - idx * 10,
          volume: 1000,
          trades: 100,
        });
        isolatedSeriesHistory.push({
          ...base,
          series: 'EQ',
          close: 100 + idx,
          volume: 1000,
          trades: 100,
        });
      }
      historyBySymbol.set('SHORTIPOTEST', isolatedSeriesHistory as any);
      const isolatedDetail = engine.getStockDetail('SHORTIPOTEST');
      assert.ok(isolatedDetail);
      const latestEqHistory = isolatedDetail.history[isolatedDetail.history.length - 1];
      const latestBeHistory = isolatedDetail.history[isolatedDetail.history.length - 2];
      assert.equal(latestEqHistory.series, 'EQ');
      assert.equal(latestEqHistory.ema20, 110.5);
      assert.equal(latestEqHistory.ema21, 110);
      assert.equal(latestEqHistory.ema50, null, 'EMA50 must remain unavailable with only 21 selected-series sessions');
      assert.equal(latestEqHistory.rsi14, 100);
      assert.equal(latestBeHistory.series, 'BE');
      assert.equal(latestBeHistory.ema20, null);
      assert.equal(latestBeHistory.ema21, null);
      assert.equal(latestBeHistory.ema50, null);
      assert.equal(latestBeHistory.rsi14, null);
      assert.equal(
        latestEqHistory.rvol,
        1,
        'Stock Detail RVOL must use only the latest selected EQ series volume history'
      );
      assert.equal(
        latestBeHistory.rvol,
        null,
        'A BE history row must not display the EQ series RVOL value'
      );

      const shortIpoSignals = engine.querySignals({
        q: 'SHORTIPOTEST',
        date: sessions[sessions.length - 1],
        limit: 100,
      }).rows;
      if (shortIpoSignals.length > 0) {
        assert.ok(shortIpoSignals.every((signal) => signal.trendClassification === 'DATA NOT AVAILABLE'));
        assert.ok(shortIpoSignals.every((signal) => !['Breakout', 'Delivery Accumulation', 'Pullback Entry'].includes(signal.setupType)));
      }

      const atrEngine = engine as unknown as {
        computeAtr14: (history: Array<Record<string, unknown>>, period?: number) => number | null;
      };
      const atrBars = Array.from({ length: 15 }, (_, idx) => ({
        date: sessions[idx], symbol: 'ATRTEST', series: 'EQ', prevClose: 100, open: 100,
        high: 102, low: 98, close: 100, avgPrice: 100, volume: 1000,
        turnoverLacs: 1, trades: 100, delivQty: 600, delivPct: 60,
      }));
      assert.equal(atrEngine.computeAtr14(atrBars, 14), 4);
      assert.equal(atrEngine.computeAtr14(atrBars.map((bar, idx) => idx === 7 ? { ...bar, high: 97 } : bar), 14), null);
      assert.equal(atrEngine.computeAtr14(atrBars.map((bar, idx) => idx === 7 ? { ...bar, close: 103 } : bar), 14), null);
      assert.equal(atrEngine.computeAtr14(atrBars.map((bar, idx) => idx === 7 ? { ...bar, high: null } : bar), 14), null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strictly validates Mainboard equity verification for EQ, BE, BZ, SME, unknown, conflict, and missing series', () => {
    const engine = new NsePipelineEngine();
    const verify = (sym: string, series?: string) => (engine as any).isVerifiedMainboardEquity(sym, series);

    const latestMap = (engine as any).latestBhavcopySeriesBySymbol as Map<string, { date: string; series: string }>;
    const fundMap = (engine as any).fundamentalsBySymbol as Map<string, any>;
    const masterMap = (engine as any).nseSecurityMasterBySymbol as Map<string, any>;
    masterMap.set('TESTEQ', { symbol: 'TESTEQ', companyName: 'Test Equity', series: 'EQ', isin: 'INE000A01000', instrumentType: 'EQUITY' });
    masterMap.set('TESTVALIDSRAMMISSINGFUND', { symbol: 'TESTVALIDSRAMMISSINGFUND', companyName: 'Test Equity', series: 'EQ', isin: 'INE000B01000', instrumentType: 'EQUITY' });

    // 1. Verified EQ with valid NSE evidence
    latestMap.set('TESTEQ', { date: '2026-12-01', series: 'EQ' });
    fundMap.set('TESTEQ', { symbol: 'TESTEQ', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTEQ', 'EQ'), true);

    // 2. BE/BZ remain recognisable in historical NSE data, but are excluded from final EQ selection.
    latestMap.set('TESTBE', { date: '2026-12-01', series: 'BE' });
    fundMap.set('TESTBE', { symbol: 'TESTBE', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTBE', 'BE'), false);

    latestMap.set('TESTBZ', { date: '2026-12-01', series: 'BZ' });
    fundMap.set('TESTBZ', { symbol: 'TESTBZ', instrumentType: 'EQUITY' });
    assert.equal(verify('TESTBZ', 'BZ'), false);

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

  it('refreshFundamentalsAndCatalystsAsync and reloadAsync never duplicate history dates', { timeout: 15000 }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-reload-test-'));
    try {
      const deliveryDir = path.join(tmpDir, 'data', 'cache', 'delivery');
      const inputsDir = path.join(tmpDir, 'data', 'inputs');
      fs.mkdirSync(deliveryDir, { recursive: true });
      fs.mkdirSync(inputsDir, { recursive: true });

      const header =
        'SYMBOL,SERIES,DATE1,PREV_CLOSE,OPEN_PRICE,HIGH_PRICE,LOW_PRICE,CLOSE_PRICE,AVG_PRICE,TTL_TRD_QNTY,TURNOVER_LACS,NO_OF_TRADES,DELIV_QTY,DELIV_PER';
      fs.writeFileSync(
        path.join(inputsDir, 'fundamental_metrics.csv'),
        'TckrSymb,CompanyName,InstrumentType,Sector\nTESTSTOCK,Test Stock Ltd,EQUITY,IT\n',
        'utf-8'
      );
      const sessions = [
        { file: 'sec_bhavdata_full_01122026.csv', dateStr: '01-Dec-2026', close: 100 },
        { file: 'sec_bhavdata_full_02122026.csv', dateStr: '02-Dec-2026', close: 102 },
        { file: 'sec_bhavdata_full_03122026.csv', dateStr: '03-Dec-2026', close: 105 },
      ];
      for (const s of sessions) {
        const rows = [
          header,
          `TESTSTOCK,EQ,${s.dateStr},${s.close - 1},${s.close},${s.close + 2},${s.close - 2},${s.close},${s.close},100000,1000,500,65000,65.0`,
        ];
        fs.writeFileSync(path.join(deliveryDir, s.file), rows.join('\n'), 'utf-8');
      }

      writeNseSecurityMasterTestFixture(tmpDir);

      const engine = new NsePipelineEngine({
        rootDir: tmpDir,
        minRows: 1,
        minSessions: 3,
      });
      await engine.ensureLoadedAsync();
      assert.equal(engine.isLoaded(), true);
      const initialDetail = engine.getStockDetail('TESTSTOCK');
      assert.ok(initialDetail);
      assert.equal(initialDetail.history.length, 3);

      // Lightweight fundamental refresh stays loaded throughout without duplicating history
      const fundRefreshPromise = engine.refreshFundamentalsAndCatalystsAsync();
      assert.equal(engine.isLoaded(), true);
      await fundRefreshPromise;
      assert.equal(engine.isLoaded(), true);
      assert.equal(engine.getStockDetail('TESTSTOCK')?.history.length, 3);

      // Full reloadAsync awaits cleanly and never duplicates history rows
      const reloadPromise = engine.reloadAsync();
      await Promise.all([reloadPromise, engine.ensureLoadedAsync()]);
      assert.equal(engine.isLoaded(), true);
      const afterDetail = engine.getStockDetail('TESTSTOCK');
      assert.ok(afterDetail);
      assert.equal(afterDetail.history.length, 3);
      assert.equal(new Set(afterDetail.history.map((d) => d.date)).size, 3);

      // Regression: a full reload started while startup warmup is active must wait,
      // reset, and load again without self-awaiting the outer reload promise.
      const concurrentEngine = new NsePipelineEngine({
        rootDir: tmpDir,
        minRows: 1,
        minSessions: 3,
      });
      const startupWarmupPromise = concurrentEngine.ensureLoadedAsync();
      const reloadDuringWarmupPromise = concurrentEngine.reloadAsync();
      await Promise.all([startupWarmupPromise, reloadDuringWarmupPromise]);
      assert.equal(concurrentEngine.isLoaded(), true);
      const concurrentDetail = concurrentEngine.getStockDetail('TESTSTOCK');
      assert.ok(concurrentDetail);
      assert.equal(concurrentDetail.history.length, 3);
      assert.equal(new Set(concurrentDetail.history.map((d) => d.date)).size, 3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parseCsvLine fast-path handles unquoted and quoted CSV rows identically', () => {
    assert.deepEqual(parseCsvLine(' SYMBOL , EQ , 03-Dec-2026 , 125.5 '), [
      'SYMBOL',
      'EQ',
      '03-Dec-2026',
      '125.5',
    ]);
    assert.deepEqual(parseCsvLine('"ACME, Ltd.",EQ,"She said ""Hi""",100'), [
      'ACME, Ltd.',
      'EQ',
      'She said "Hi"',
      '100',
    ]);
  });
});


describe('technical history continuity with selected-series isolation', () => {
  it('resets across unavailable/invalid archive sessions while keeping other valid series out of indicators', () => {
    const engine = Object.create(NsePipelineEngine.prototype) as NsePipelineEngine;
    const internals = engine as unknown as {
      bhavcopyAudit: {
        expectedTradingSessionDates: string[];
        validDates: string[];
      } | null;
      sessionDates: string[];
      getTechnicalTradedHistory: (
        history: Array<Record<string, unknown>>,
        asOfDate: string,
        expectedSeries: string
      ) => Array<Record<string, unknown>>;
    };
    const sessions = Array.from(
      { length: 25 },
      (_, idx) => `2026-01-${String(idx + 1).padStart(2, '0')}`
    );
    const bars = sessions.map((date) => ({
      date,
      symbol: 'TECHTEST',
      series: 'EQ',
      prevClose: 100,
      open: 100,
      high: 102,
      low: 98,
      close: 101,
      avgPrice: 101,
      volume: 1000,
      turnoverLacs: 1.01,
      trades: 10,
      delivQty: 600,
      delivPct: 60,
    }));
    const asOfDate = sessions[sessions.length - 1];

    internals.bhavcopyAudit = {
      expectedTradingSessionDates: sessions,
      validDates: sessions.filter((date) => date !== sessions[10]),
    };
    internals.sessionDates = internals.bhavcopyAudit.validDates;
    const afterMissingFile = internals.getTechnicalTradedHistory(bars, asOfDate, 'EQ');
    assert.equal(afterMissingFile.length, 14);
    assert.equal(afterMissingFile[0].date, sessions[11]);

    internals.bhavcopyAudit = { expectedTradingSessionDates: sessions, validDates: sessions };
    internals.sessionDates = sessions;
    const validNoTradeGap = internals.getTechnicalTradedHistory(
      bars.filter((bar) => bar.date !== sessions[10]),
      asOfDate,
      'EQ'
    );
    assert.equal(validNoTradeGap.length, 24);

    const mixedSeriesHistory = bars.map((bar, idx) =>
      idx === 10 ? { ...bar, series: 'BE' } : bar
    );
    const eqOnlyHistory = internals.getTechnicalTradedHistory(
      mixedSeriesHistory,
      asOfDate,
      'EQ'
    );
    assert.equal(eqOnlyHistory.length, 24);
    assert.ok(eqOnlyHistory.every((bar) => bar.series === 'EQ'));

    const conflictingHistory = bars.map((bar, idx) =>
      idx === 10 ? { ...bar, series: 'UNKNOWN' } : bar
    );
    const afterConflict = internals.getTechnicalTradedHistory(
      conflictingHistory,
      asOfDate,
      'EQ'
    );
    assert.equal(afterConflict.length, 14);
    assert.equal(afterConflict[0].date, sessions[11]);

    const malformedHistory = bars.map((bar, idx) =>
      idx === 10 ? { ...bar, high: 97 } : bar
    );
    const afterMalformedBar = internals.getTechnicalTradedHistory(
      malformedHistory,
      asOfDate,
      'EQ'
    );
    assert.equal(afterMalformedBar.length, 14);
    assert.equal(afterMalformedBar[0].date, sessions[11]);
  });
});

describe('Scanner startup progress', () => {
  it('reports the failing stage, hides internal errors and clears failure on retry', async () => {
    const engine = new NsePipelineEngine();
    assert.equal(engine.getStartupProgress().failed, false);
    Object.assign(engine, {
      loadThresholds() { throw new Error('private fixture path'); },
    });
    await assert.rejects(engine.ensureLoadedAsync(), /private fixture path/);
    assert.deepEqual(engine.getStartupProgress(), {
      stage: 'Loading fundamentals', failed: true, completed: 0, total: 0,
    });
    assert.equal(engine.isLoaded(), false);
    Object.assign(engine, {
      loadThresholds() {},
      loadFundamentals() { throw new Error('second failure'); },
    });
    const retry = engine.ensureLoadedAsync();
    assert.equal(engine.getStartupProgress().failed, false);
    assert.equal(engine.ensureLoadedAsync(), retry);
    await assert.rejects(retry, /second failure/);
    assert.equal(engine.getStartupProgress().failed, true);
  });
});
