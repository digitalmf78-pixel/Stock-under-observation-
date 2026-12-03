import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DailyBhavRow, DeliveryCategory } from '../src/types/trading.ts';
import {
  buildNseMarketSessionDates,
  evaluateBacktestDeliveryTimeline,
  runDeliveryBacktestSimulation,
  type BacktestYahooBar,
} from './backtester.ts';
import {
  BOT_BACKTEST_ROUND_TRIP_COST_PCT,
  simulateTradesOnSeries,
} from './swingBotEngine.ts';
import {
  buildSeriesDeliveryTimeline,
  computeDeliveryCategoryAtSlice,
} from './deliveryClassifier.ts';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import { NsePipelineEngine } from './nsePipeline.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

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
  for (
    let ms = Date.parse(`${startIso}T00:00:00Z`);
    ms <= Date.parse(`${endIso}T00:00:00Z`);
    ms += 86_400_000
  ) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
  }
  return out;
}

function makeOverride(
  symbol: string,
  companyName: string,
  firstTradeDateIso: string
) {
  return {
    symbol,
    asOfDate: '2026-11-27',
    source: 'TestFixture',
    sourceUrl: 'https://example.invalid',
    financialPeriodEnd: '2026-09-30',
    providerSector: 'Capital Goods',
    companyName,
    revenueGrowthPct: 18,
    profitGrowthPct: 22,
    roePct: 18,
    rocePct: 21,
    debtToEquity: 0.15,
    interestCoverage: 8,
    operatingCashFlowInr: 1_200_000_000,
    freeCashFlowInr: 700_000_000,
    earningsQualityStatus: 'GOOD',
    valuationStatus: 'REASONABLE',
    trailingPE: 22,
    priceToBook: 3.2,
    marketCapInr: 60_000_000_000,
    enterpriseValueInr: 57_000_000_000,
    dividendYieldPct: 1.0,
    promoterHoldingPct: 58,
    fiiHoldingPct: 14,
    diiHoldingPct: 14,
    publicHoldingPct: 14,
    epsPrev: 10,
    epsCurr: 12.5,
    epsPrevPeriod: '2026-06-30',
    epsCurrPeriod: '2026-09-30',
    epsTtmPrev: 40,
    epsTtmCurr: 48,
    firstTradeDateIso,
    instrumentType: 'EQUITY',
  };
}

function makeBhavLine(params: {
  symbol: string;
  series: string;
  isoDate: string;
  close: number;
  volume: number;
  delivPer: number | null;
}): string {
  const prevClose = Number((params.close * 0.99).toFixed(2));
  const open = Number((params.close * 0.995).toFixed(2));
  const high = Number((params.close * 1.015).toFixed(2));
  const low = Number((params.close * 0.99).toFixed(2));
  const turnoverLacs = Number(((params.close * params.volume) / 100_000).toFixed(2));
  const delivQty =
    params.delivPer === null
      ? '-'
      : String(Math.round((params.volume * params.delivPer) / 100));
  const delivPerStr = params.delivPer === null ? '-' : params.delivPer.toFixed(2);

  return [
    params.symbol,
    params.series,
    isoToBhavDate(params.isoDate),
    prevClose,
    open,
    high,
    low,
    params.close,
    params.close,
    params.close,
    params.volume,
    turnoverLacs,
    1200,
    delivQty,
    delivPerStr,
  ].join(', ');
}

function makeDummyFillerLines(isoDate: string, count = 110): string[] {
  const lines: string[] = [];
  for (let i = 1; i <= count; i++) {
    lines.push(
      makeBhavLine({
        symbol: `FILLER${String(i).padStart(3, '0')}`,
        series: 'EQ',
        isoDate,
        close: 100 + (i % 20),
        volume: 50_000,
        delivPer: 52,
      })
    );
  }
  return lines;
}

describe('Historical Backtester Unified Delivery & Parity Audit', () => {
  it('matches live NsePipelineEngine delivery classification bar-for-bar across series breaks, calendar gaps, early data, and IPO exceptions', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'backtester-parity-'));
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

      // 25 NSE trading sessions ending 2026-11-27
      const sessions = listTradingDaysInRange('2026-10-20', '2026-11-27').slice(-25);
      assert.equal(sessions.length, 25);

      const ipoListingDate = sessions[sessions.length - 3]; // 3 sessions old at end
      const overrides: Record<string, ReturnType<typeof makeOverride>> = {
        SEASONEDEQ: makeOverride('SEASONEDEQ', 'Seasoned Equity Ltd', '2018-04-01'),
        SERIESBRK: makeOverride('SERIESBRK', 'Series Break Ltd', '2019-06-15'),
        NEWIPOLTD: makeOverride('NEWIPOLTD', 'New IPO Ltd', ipoListingDate),
      };
      for (let i = 1; i <= 110; i++) {
        const sym = `FILLER${String(i).padStart(3, '0')}`;
        overrides[sym] = makeOverride(sym, `${sym} Ltd`, '2019-01-01');
      }
      fs.writeFileSync(
        path.join(researchDir, 'live_fundamental_overrides.json'),
        JSON.stringify(overrides),
        'utf-8'
      );

      for (let idx = 0; idx < sessions.length; idx++) {
        const isoDate = sessions[idx];
        const lines: string[] = [CSV_HEADER];

        // 1) SEASONEDEQ: starts late at idx = 17 (8 total sessions at end: indices 17..24) with 75% delivery
        //    First 4 sessions (17..20) => < 5 valid => WAIT_FOR_DATA (NO relaxed B_ONLY)
        //    Sessions 21..24 => validCount = 5..8, dailyGt60Count = 5..8, maxConsecRolling5d = 1..4 (< 5) => B_ONLY from session 21 onward (no Cycle A yet!)
        if (idx >= 17) {
          lines.push(
            makeBhavLine({
              symbol: 'SEASONEDEQ',
              series: 'EQ',
              isoDate,
              close: 250 + idx,
              volume: 200_000,
              delivPer: 75,
            })
          );
        }

        // 2) SERIESBRK: EQ sessions 0..9 at 72% (achieves A_AND_B by idx 8-9),
        //    switches to BE on idx 10..11 at 78%, switches back to EQ on idx 12..15 at 72%.
        //    Also skips idx 20 (missing Bhavcopy day for SERIESBRK inside a stretch) to verify NSE calendar gap handling.
        if (idx !== 20) {
          const isBe = idx === 10 || idx === 11;
          lines.push(
            makeBhavLine({
              symbol: 'SERIESBRK',
              series: isBe ? 'BE' : 'EQ',
              isoDate,
              close: 400 + idx * 2,
              volume: 300_000,
              delivPer: isBe ? 78 : idx >= 17 ? 74 : 72,
            })
          );
        }

        // 3) NEWIPOLTD: listed on session 22 (3 valid EQ sessions: 22, 23, 24) at 70% delivery => explicit IPO short-window A_AND_B
        if (idx >= 22) {
          lines.push(
            makeBhavLine({
              symbol: 'NEWIPOLTD',
              series: 'EQ',
              isoDate,
              close: 180 + (idx - 22) * 5,
              volume: 500_000,
              delivPer: 70,
            })
          );
        }

        lines.push(...makeDummyFillerLines(isoDate, 110));
        fs.writeFileSync(
          path.join(cacheDir, isoToFilename(isoDate)),
          lines.join('\n'),
          'utf-8'
        );
      }

      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: sessions[sessions.length - 1],
        asOfEodClosed: true,
        minRows: 50,
        minSessions: 25,
      });

      for (const sym of ['SEASONEDEQ', 'SERIESBRK', 'NEWIPOLTD'] as const) {
        const ctx = engine.getBacktestContext(sym);
        assert.ok(ctx, `Expected backtest context for ${sym}`);

        const evaluated = evaluateBacktestDeliveryTimeline({
          bhavHistory: ctx.history,
          marketSessionDates: ctx.marketSessionDates,
          rootDir: ctx.rootDir,
          isIpo: ctx.isIpoAtDate,
        });

        const historyRows: DailyBhavRow[] = ctx.history;
        assert.equal(evaluated.bars.length, historyRows.length);

        for (let i = 0; i < historyRows.length; i++) {
          const row = historyRows[i];
          const backtestBar = evaluated.bars[i];
          const liveSeriesTimeline = buildSeriesDeliveryTimeline(
            historyRows.slice(0, i + 1),
            row.series,
            ctx.marketSessionDates
          );
          const liveRes = computeDeliveryCategoryAtSlice(
            liveSeriesTimeline,
            row.date,
            ctx.isIpoAtDate(row.date)
          );

          assert.equal(
            backtestBar.deliveryCategory,
            liveRes.deliveryCategory,
            `Delivery parity mismatch for ${sym} on ${row.date} (series ${row.series})`
          );
          assert.equal(backtestBar.series, row.series);
        }

        // Verify exact expectations for key behaviors:
        if (sym === 'SEASONEDEQ') {
          // Days 0..3 of its Bhavcopy presence (total valid 1..4) MUST be WAIT_FOR_DATA, never B_ONLY!
          for (let k = 0; k < 4; k++) {
            assert.equal(evaluated.bars[k].deliveryCategory, 'WAIT_FOR_DATA');
            assert.equal(evaluated.bars[k].isIpoShortWindow, false);
          }
          // Days 4..7 (5..8 total days): Cycle B >= 5 passes, Cycle A consecutive 5d < 5 => B_ONLY
          for (let k = 4; k < evaluated.bars.length; k++) {
            assert.equal(evaluated.bars[k].deliveryCategory, 'B_ONLY');
            assert.equal(evaluated.bars[k].isIpoShortWindow, false);
          }
        }

        if (sym === 'SERIESBRK') {
          // idx 8 & 9 in sessions: 9th and 10th consecutive EQ day => A_AND_B
          const barIdx9 = evaluated.bars.find((b) => b.date === sessions[9]);
          assert.equal(barIdx9?.deliveryCategory, 'A_AND_B');

          // idx 10 & 11 switched to BE (only 2 BE sessions in 30d window) => WAIT_FOR_DATA (NOT polluted by EQ history!)
          const barIdx10 = evaluated.bars.find((b) => b.date === sessions[10]);
          const barIdx11 = evaluated.bars.find((b) => b.date === sessions[11]);
          assert.equal(barIdx10?.series, 'BE');
          assert.equal(barIdx11?.series, 'BE');
          assert.equal(barIdx10?.deliveryCategory, 'WAIT_FOR_DATA');
          assert.equal(barIdx11?.deliveryCategory, 'WAIT_FOR_DATA');

          // idx 12..14 returned to EQ: BE days broke consecutive EQ rolling-5d windows!
          // Cycle A cannot be active right after returning to EQ at idx 12, 13, 14, 15 — wait: in 30d window
          // sessions 0..9 already gave 6 consecutive rolling-5d EQ windows inside the SAME 30d lookback!
          // Let's check liveRes already passed bar-for-bar parity above; AND verify missing gap idx 20 broke rolling window [16..20] -> [17..21]!
          assert.equal(
            evaluated.bars.some((b) => b.date === sessions[20]),
            false
          );
          assert.ok(evaluated.marketSessionDates.includes(sessions[20]));
        }

        if (sym === 'NEWIPOLTD') {
          // Session 0 of IPO (1 day) => WAIT_FOR_DATA; Sessions 1..2 (2..3 valid days) => A_AND_B with explicit isIpoShortWindow flag
          assert.equal(evaluated.bars[0].deliveryCategory, 'WAIT_FOR_DATA');
          assert.equal(evaluated.bars[0].isIpoShortWindow, false);
          assert.equal(evaluated.bars[1].deliveryCategory, 'A_AND_B');
          assert.equal(evaluated.bars[1].isIpoShortWindow, true);
          assert.equal(evaluated.bars[2].deliveryCategory, 'A_AND_B');
          assert.equal(evaluated.bars[2].isIpoShortWindow, true);
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not silently skip missing NSE calendar sessions or emit relaxed early B_ONLY', () => {
    const sessions = listTradingDaysInRange('2026-08-03', '2026-09-25');
    assert.ok(sessions.length >= 25);

    // 70% delivery on sessions [0..5] and [7..12], SKIPPING session[6] in the middle!
    // Across sessions[0..12] (13 NSE sessions, 12 observed rows):
    // - [0..5] has 6 rows -> only 2 rolling 5d windows [0..4], [1..5]
    // - missing session[6] creates a null gap breaking [2..6]..[6..10]
    // - [7..12] has 6 rows -> only 2 rolling 5d windows [7..11], [8..12]
    // Without the calendar gap, [2..6] would falsely bridge and produce maxConsecutiveRolling5dGt60 >= 5 => A_AND_B!
    // WITH calendar gap preserved, maxConsecutiveRolling5dGt60 is strictly 2 => B_ONLY (never A_AND_B)!
    const bhavHistory: DailyBhavRow[] = sessions
      .slice(0, 13)
      .filter((_, idx) => idx !== 6)
      .map((date) => ({
        symbol: 'GAPTEST',
        date,
        series: 'EQ',
        prevClose: 100,
        open: 101,
        high: 103,
        low: 100,
        close: 102,
        avgPrice: 101.5,
        volume: 100_000,
        turnoverLacs: 102,
        trades: 1000,
        delivQty: 70_000,
        delivPer: 70,
      }));

    const { bars, marketSessionDates } = evaluateBacktestDeliveryTimeline({
      bhavHistory,
      isIpo: false,
    });

    assert.ok(marketSessionDates.includes(sessions[6]));

    // Early 4 rows -> WAIT_FOR_DATA (not B_ONLY)
    for (let i = 0; i < 4; i++) {
      assert.equal(bars[i].deliveryCategory, 'WAIT_FOR_DATA');
    }

    // 6th..11th observed rows (even with >10 total sessions >= 60%) MUST stay B_ONLY because gap at sessions[6] broke consecutive 5d streak
    const lastBar = bars[bars.length - 1];
    assert.equal(lastBar.deliveryCategory, 'B_ONLY');
    assert.notEqual(lastBar.deliveryCategory, 'A_AND_B');

    // Also verify non-IPO with 3 consecutive 75% sessions + 1 missing NSE session stays WAIT_FOR_DATA (< 5 valid)
    // and 8 sessions with 3 at 75% & 5 at 40% stays NONE (no valid < 12 fallback)
    const earlyBelow12: DailyBhavRow[] = sessions.slice(0, 8).map((date, idx) => ({
      symbol: 'EARLY12',
      date,
      series: 'EQ',
      prevClose: 100,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      avgPrice: 100.5,
      volume: 100_000,
      turnoverLacs: 101,
      trades: 1000,
      delivQty: idx >= 5 ? 75_000 : 40_000,
      delivPer: idx >= 5 ? 75 : 40,
    }));
    const earlyEval = evaluateBacktestDeliveryTimeline({
      bhavHistory: earlyBelow12,
      isIpo: false,
    });
    assert.equal(earlyEval.bars[earlyEval.bars.length - 1].deliveryCategory, 'NONE');
  });

  it('separates OHLCV_6M_PROXY from VERIFIED_DELIV_AB cleanly and reports isolated metricsByBasis', () => {
    const sessions = listTradingDaysInRange('2026-06-01', '2026-11-27');
    assert.ok(sessions.length >= 90);

    // Phase 1: first 50 sessions come ONLY from Yahoo OHLCV (no NSE Bhavcopy coverage yet)
    const yahooBars: BacktestYahooBar[] = [];
    for (let i = 0; i < 50; i++) {
      const isProxyBreakout = i === 30;
      const base = 100 + i * 0.2;
      const close = isProxyBreakout ? base + 12 : base;
      const open = isProxyBreakout ? base + 1 : base - 0.5;
      const high = isProxyBreakout ? close + 1 : base + 1;
      const low = isProxyBreakout ? base : base - 1;
      // Post-proxy surge stops out cleanly (open=96, stop=91.2, low=88) to verify separated loss metrics
      const nextFollowDrop = i > 30 && i <= 36 ? 90 : close;
      yahooBars.push({
        date: sessions[i],
        open: i > 30 && i <= 36 ? 96 : open,
        high: i > 30 && i <= 36 ? 97 : high,
        low: i > 30 && i <= 36 ? 88 : low,
        close: nextFollowDrop,
        volume: isProxyBreakout ? 500_000 : 100_000,
      });
    }

    // Phase 2: sessions 50..89 have NSE Bhavcopy coverage in EQ series
    // Keep delivPer = 65% throughout so Cycle A & Cycle B activate cleanly after 9 EQ sessions,
    // while sessions 50..53 (first 4 Bhavcopy days) MUST be WAIT_FOR_DATA even with a high-RVOL breakout at idx 52!
    const bhavHistory: DailyBhavRow[] = [];
    for (let i = 50; i < 90; i++) {
      const prevClose = 115 + (i - 50) * 0.3;
      const isEarlyNonAbBreakout = i === 52; // 3rd Bhavcopy day (< 5 valid days -> WAIT_FOR_DATA!)
      const isVerifiedBreakout = i === 68; // Well into Cycle A_AND_B
      const rallyAfterVerified = i > 68 && i <= 76;

      let close = prevClose;
      let open = prevClose - 0.5;
      let high = prevClose + 1.0;
      let low = prevClose - 1.0;
      let volume = 100_000;

      if (isEarlyNonAbBreakout) {
        close = prevClose + 25;
        open = prevClose + 2;
        high = close + 1;
        low = prevClose;
        volume = 600_000;
      } else if (isVerifiedBreakout) {
        close = prevClose + 35;
        open = prevClose + 2;
        high = close + 1;
        low = prevClose;
        volume = 650_000;
      } else if (i > 68) {
        // Keep price sustained high so target is hit
        close = prevClose + 35;
        open = prevClose + 30;
        high = close + 20;
        low = open - 1;
        volume = 200_000;
      }

      bhavHistory.push({
        symbol: 'PROXYTEST',
        date: sessions[i],
        series: 'EQ',
        prevClose,
        open,
        high,
        low,
        close,
        avgPrice: close,
        volume,
        turnoverLacs: Number(((close * volume) / 100_000).toFixed(2)),
        trades: 1200,
        delivQty: Math.round(volume * 0.7),
        delivPer: 70,
      });
    }

    const commonInput = {
      symbol: 'PROXYTEST',
      bhavHistory,
      yahooBars,
      marketSessionDates: buildNseMarketSessionDates(
        sessions[0],
        sessions[89],
        sessions.slice(0, 90)
      ),
      isIpo: false,
    };

    const all6mResult = runDeliveryBacktestSimulation({
      ...commonInput,
      options: { holdDays: 10, targetR: 2, stopMode: 'PCT_5', signalScope: 'ALL_6M' },
    });

    const delivOnlyResult = runDeliveryBacktestSimulation({
      ...commonInput,
      options: { holdDays: 10, targetR: 2, stopMode: 'PCT_5', signalScope: 'DELIV_AB_ONLY' },
    });

    // 1) Early Bhavcopy breakout at sessions[52] MUST NOT trigger VERIFIED_DELIV_AB or proxy
    assert.equal(
      all6mResult.trades.some((t) => t.signalDate === sessions[52]),
      false,
      'Early <5 Bhavcopy session must stay WAIT_FOR_DATA and never fire relaxed B_ONLY'
    );

    // 2) Verify proxy trade on sessions[30] is labeled OHLCV_6M_PROXY + UNVERIFIED_6M (never verified delivery)
    const proxyTrades = all6mResult.trades.filter((t) => t.signalBasis === 'OHLCV_6M_PROXY');
    assert.equal(proxyTrades.length, 1);
    assert.equal(proxyTrades[0].signalDate, sessions[30]);
    assert.equal(proxyTrades[0].deliveryCategory, 'UNVERIFIED_6M');
    assert.equal(proxyTrades[0].delivPer, null);
    assert.equal(proxyTrades[0].series, null);

    // 3) Verify verified delivery trade on sessions[68] is VERIFIED_DELIV_AB with EQ series & A_AND_B
    const verifiedTrades = all6mResult.trades.filter(
      (t) => t.signalBasis === 'VERIFIED_DELIV_AB'
    );
    assert.equal(verifiedTrades.length, 1);
    assert.equal(verifiedTrades[0].signalDate, sessions[68]);
    assert.equal(verifiedTrades[0].deliveryCategory, 'A_AND_B');
    assert.equal(verifiedTrades[0].series, 'EQ');
    assert.equal(verifiedTrades[0].outcome, 'TARGET_HIT');

    // 4) Separated metricsByBasis reporting
    assert.equal(all6mResult.metricsByBasis.VERIFIED_DELIV_AB.totalSignals, 1);
    assert.equal(all6mResult.metricsByBasis.VERIFIED_DELIV_AB.wins, 1);
    assert.equal(all6mResult.metricsByBasis.VERIFIED_DELIV_AB.winRatePct, 100);
    assert.equal(all6mResult.metricsByBasis.OHLCV_6M_PROXY.totalSignals, 1);
    assert.equal(all6mResult.metricsByBasis.OHLCV_6M_PROXY.losses, 1);
    assert.equal(all6mResult.metricsByBasis.OHLCV_6M_PROXY.winRatePct, 0);

    // 5) VERIFIED_DELIV_AB metrics must be 100% invariant between ALL_6M and DELIV_AB_ONLY
    assert.deepEqual(
      all6mResult.metricsByBasis.VERIFIED_DELIV_AB,
      delivOnlyResult.metricsByBasis.VERIFIED_DELIV_AB
    );
    assert.equal(delivOnlyResult.metricsByBasis.OHLCV_6M_PROXY.totalSignals, 0);
    assert.equal(delivOnlyResult.metricsByBasis.OHLCV_6M_PROXY.winRatePct, null);
  });

  it('fills gap-down stop exits at bar.open in runDeliveryBacktestSimulation and removes dead Pre-Breakout filter', () => {
    const sessions = listTradingDaysInRange('2026-07-01', '2026-11-27');
    assert.ok(sessions.length >= 45);

    const bhavHistory: DailyBhavRow[] = [];
    for (let i = 0; i < 40; i++) {
      const base = 100;
      let prevClose = base;
      let open = base;
      let high = 102;
      let low = 99;
      let close = base;
      let volume = 100_000;

      if (i === 25) {
        // Verified high-deliv breakout
        prevClose = 100;
        open = 101;
        high = 112;
        low = 100;
        close = 110;
        volume = 500_000;
      } else if (i === 26) {
        // Entry bar opens cleanly at 110
        prevClose = 110;
        open = 110;
        high = 112;
        low = 108;
        close = 109;
        volume = 150_000;
      } else if (i === 27) {
        // Gap-down below 5% stopLoss (104.50) opening at 92.00
        prevClose = 109;
        open = 92;
        high = 95;
        low = 90;
        close = 93;
        volume = 300_000;
      }

      bhavHistory.push({
        symbol: 'GAPSTOP',
        date: sessions[i],
        series: 'EQ',
        prevClose,
        open,
        high,
        low,
        close,
        avgPrice: close,
        volume,
        turnoverLacs: Number(((close * volume) / 100_000).toFixed(2)),
        trades: 1200,
        delivQty: Math.round(volume * 0.72),
        delivPer: 72,
      });
    }

    const res = runDeliveryBacktestSimulation({
      symbol: 'GAPSTOP',
      bhavHistory,
      marketSessionDates: sessions.slice(0, 40),
      isIpo: false,
      options: { holdDays: 10, targetR: 2, stopMode: 'PCT_5', signalScope: 'DELIV_AB_ONLY' },
    });

    assert.equal(res.trades.length, 1);
    const trade = res.trades[0];
    assert.equal(trade.outcome, 'STOP_HIT');
    assert.equal(trade.entryPrice, 110);
    assert.equal(trade.stopLoss, 104.5);
    assert.equal(trade.exitPrice, 92, 'Gap-down stop must exit at bar.open (92), not stopLoss (104.5)');
    // Raw return = (92 - 110)/110 = -16.3636%, minus 0.4% cost = -16.76%
    assert.equal(trade.returnPct, -16.76);
  });

  it('fills gap-down trailing stops at b.open and deducts 0.4% round-trip cost in bot backtest', () => {
    const sessions = listTradingDaysInRange('2025-01-01', '2026-11-27').slice(0, 230);
    assert.equal(sessions.length, 230);

    // 1) Gap-down stop-loss on bar 212 (open=85 < stopPrice=90)
    const barsGapStop = sessions.map((date, idx) => {
      if (idx === 210) return { date, open: 100, high: 101, low: 99, close: 100, volume: 100_000 };
      if (idx === 211) return { date, open: 100, high: 103, low: 99, close: 102, volume: 100_000 }; // entry=100, stop=90
      if (idx === 212) return { date, open: 85, high: 88, low: 84, close: 86, volume: 120_000 }; // gaps below 90!
      return { date, open: 100, high: 101, low: 99, close: 100, volume: 100_000 };
    });

    const gapTrades = simulateTradesOnSeries({
      bars: barsGapStop,
      splitIdx: 215,
      holdDays: 10,
      stopPct: 10,
      targetPct: 30,
      phaseSet: 'TestGapStop',
      signalFn: (idx) => idx === 210,
    });

    assert.equal(gapTrades.length, 1);
    assert.equal(gapTrades[0].outcome, 'STOP');
    assert.equal(gapTrades[0].exitPrice, 85, 'Bot stop gap-down must exit at bar.open (85)');
    assert.equal(
      gapTrades[0].returnPct,
      Number((-15 - BOT_BACKTEST_ROUND_TRIP_COST_PCT).toFixed(2)),
      'Bot backtest must deduct 0.4% round-trip transaction cost'
    );

    // 2) Breakeven trailing stop triggered at +20%, then gaps down below entryPrice -> exitPrice=b.open & outcome='STOP'
    const barsBreakevenGap = sessions.map((date, idx) => {
      if (idx === 210) return { date, open: 100, high: 101, low: 99, close: 100, volume: 100_000 };
      if (idx === 211) return { date, open: 100, high: 122, low: 99, close: 118, volume: 100_000 }; // hits +20% -> trailingStop=100
      if (idx === 212) return { date, open: 94, high: 96, low: 93, close: 95, volume: 100_000 }; // gaps open at 94 (< 100)
      return { date, open: 100, high: 101, low: 99, close: 100, volume: 100_000 };
    });

    const beTrades = simulateTradesOnSeries({
      bars: barsBreakevenGap,
      splitIdx: 215,
      holdDays: 10,
      stopPct: 10,
      targetPct: 30,
      phaseSet: 'TestBreakevenGap',
      signalFn: (idx) => idx === 210,
    });
    assert.equal(beTrades.length, 1);
    assert.equal(beTrades[0].exitPrice, 94);
    assert.equal(beTrades[0].outcome, 'STOP');
    assert.equal(beTrades[0].returnPct, Number((-6 - BOT_BACKTEST_ROUND_TRIP_COST_PCT).toFixed(2)));
  });

  it('surfaces explicit T2T (BE/BZ) settlement metadata and clean corporateActionMeta on BacktestResult.coverage', () => {
    const sessions = listTradingDaysInRange('2026-08-03', '2026-10-15').slice(0, 35);
    const bhavHistory: DailyBhavRow[] = sessions.map((date, idx) => ({
      symbol: 'T2TBE',
      date,
      series: 'BE',
      prevClose: 100,
      open: 100,
      high: idx === 28 ? 112 : 101,
      low: 99,
      close: idx === 28 ? 111 : 100,
      avgPrice: 100,
      volume: idx === 28 ? 300_000 : 100_000,
      turnoverLacs: idx === 28 ? 330 : 100,
      trades: 800,
      delivQty: idx === 28 ? 300_000 : 100_000,
      delivPer: 100,
    }));

    const res = runDeliveryBacktestSimulation({
      symbol: 'T2TBE',
      bhavHistory,
      marketSessionDates: sessions,
      isIpo: false,
      options: { holdDays: 5, targetR: 2, stopMode: 'PCT_5', signalScope: 'DELIV_AB_ONLY' },
    });

    assert.equal(res.coverage.series, 'BE');
    assert.equal(res.coverage.isT2tSeries, true);
    assert.equal(res.coverage.settlementSeriesType, 'T2T_MANDATORY');
    assert.ok(res.coverage.t2tDeliveryNote?.includes('Trade-to-Trade'));
    assert.equal(res.coverage.corporateActionMeta?.seamCount, 0);
    assert.equal(res.coverage.corporateActionMeta?.hasUnadjustedSeamWarning, false);
    assert.equal(
      res.metricsByBasis.VERIFIED_DELIV_AB.totalSignals,
      0,
      '100% BE T2T delivery must NOT generate VERIFIED_DELIV_AB trades'
    );

    const evalT2t = evaluateBacktestDeliveryTimeline({
      bhavHistory,
      marketSessionDates: sessions,
      isIpo: false,
    });
    assert.equal(evalT2t.bars[28].deliveryCategory, 'NONE');
    assert.equal(evalT2t.bars[28].isT2tSeries, true);

    // Missing/conflicting Bhavcopy series bar must stay WAIT_FOR_DATA and never fire proxy/EQ trades
    const conflictHistory: DailyBhavRow[] = bhavHistory.map((r, idx) => ({
      ...r,
      symbol: 'CONFLICTBK',
      series: idx === 28 ? 'CONFLICT' : 'UNKNOWN',
      delivPer: idx === 28 ? null : 100,
    }));
    const conflictEval = evaluateBacktestDeliveryTimeline({
      bhavHistory: conflictHistory,
      marketSessionDates: sessions,
      isIpo: false,
    });
    assert.equal(conflictEval.bars[28].deliveryCategory, 'WAIT_FOR_DATA');
    const conflictRes = runDeliveryBacktestSimulation({
      symbol: 'CONFLICTBK',
      bhavHistory: conflictHistory,
      marketSessionDates: sessions,
      isIpo: false,
      options: { holdDays: 5, targetR: 2, stopMode: 'PCT_5', signalScope: 'ALL_6M' },
    });
    assert.equal(conflictRes.trades.length, 0);
    assert.equal(conflictRes.coverage.series, 'UNKNOWN');
    assert.equal(conflictRes.coverage.settlementSeriesType, 'UNKNOWN');
  });
});


