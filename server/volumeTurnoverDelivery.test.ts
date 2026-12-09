import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import {
  calculateEmaSeries,
  calculateLatestWilderRsi,
  calculateMarketAlignedAvgTurnover20DCr,
  calculateMarketAlignedLatestRvol,
  calculateMarketAlignedRvolSeries,
  calculateSma,
} from './technicalIndicators.ts';
import { computeDeliveryQuantityRatio } from './deliveryClassifier.ts';
import { NsePipelineEngine } from './nsePipeline.ts';
import { writeNseSecurityMasterTestFixture } from '../tests/helpers/nseSecurityMasterFixture.ts';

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

function makeOverride(symbol: string, companyName: string, providerSector: string) {
  return {
    symbol,
    asOfDate: '2026-11-27',
    source: 'TestFixture',
    sourceUrl: 'https://example.invalid',
    financialPeriodEnd: '2026-09-30',
    providerSector,
    companyName,
    revenueGrowthPct: 15,
    profitGrowthPct: 18,
    roePct: 16,
    rocePct: 18,
    debtToEquity: 0.2,
    interestCoverage: 6,
    operatingCashFlowInr: 1_000_000_000,
    freeCashFlowInr: 600_000_000,
    earningsQualityStatus: 'GOOD',
    valuationStatus: 'REASONABLE',
    trailingPE: 20,
    priceToBook: 3,
    marketCapInr: 50_000_000_000,
    enterpriseValueInr: 48_000_000_000,
    dividendYieldPct: 1.0,
    promoterHoldingPct: 55,
    fiiHoldingPct: 15,
    diiHoldingPct: 15,
    publicHoldingPct: 15,
    epsPrev: 10,
    epsCurr: 12,
    epsPrevPeriod: '2026-06-30',
    epsCurrPeriod: '2026-09-30',
    epsTtmPrev: 38,
    epsTtmCurr: 44,
    firstTradeDateIso: '2020-01-01',
    instrumentType: 'EQUITY',
  };
}

function assertClose(actual: number | null, expected: number, eps = 1e-6): void {
  assert.notEqual(actual, null, `Expected number near ${expected}, got null`);
  assert.ok(
    Math.abs((actual as number) - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

describe('Market-session-aligned 20D RVOL, Turnover, and Delivery Ratio baselines', () => {
  const sessions27 = listTradingDaysInRange('2026-10-15', '2026-11-27').slice(-27);
  const asOfDate = sessions27[sessions27.length - 1];

  it('prevents missing stock rows from stretching RVOL/turnover/delivQtyRatio past 20 NSE sessions or inflating averages', () => {
    assert.equal(sessions27.length, 27);

    // Stock trades sessions [0..5] (high old turnover = 2000 Lacs = 20 Cr), SKIPS sessions [10, 12]
    // inside the last 20 NSE sessions [7..26], and trades the remaining 18 of the last 20 sessions
    // at 200 Lacs (2 Cr) / 100,000 volume / 1,000 delivQty.
    const rows = sessions27
      .filter((_, idx) => idx !== 10 && idx !== 12)
      .map((date, _i, _arr) => {
        const idx = sessions27.indexOf(date);
        const isOld = idx < 7;
        return {
          date,
          volume: isOld ? 500_000 : idx === 26 ? 250_000 : 100_000,
          turnoverLacs: isOld ? 2000 : 200,
          delivQty: isOld ? 50_000 : idx === 26 ? 2_000 : 1_000,
        };
      });

    // RVOL requires all 20 prior NSE sessions [6..25] to have valid volume; missing sessions [10, 12] must NOT backfill from [0..5].
    assert.equal(calculateMarketAlignedLatestRvol(rows, sessions27, asOfDate, 20), null);

    // 20D Avg Turnover must strictly average over the exact 20 NSE sessions [7..26] (18 traded * 200 Lacs + 2 missing * 0) / 20 / 100 = 1.8 Cr
    // (NOT inflated to 2.0 Cr by dividing by 18, and NOT stretched back to include 20 Cr old days).
    const avgTurn = calculateMarketAlignedAvgTurnover20DCr(rows, sessions27, asOfDate, false, 20);
    assertClose(avgTurn, 1.8);

    // Series RVOL keeps null at missing-gap positions and resumes cleanly after 20 consecutive valid NSE sessions.
    const seriesMap = calculateMarketAlignedRvolSeries(rows, sessions27, 20);
    assert.equal(seriesMap.get(asOfDate), null);

    // Delivery quantity ratio must strictly stay inside the prior 20 NSE sessions [6..25].
    // If only 9 valid delivQty rows exist inside [6..25], having 6 valid rows in [0..5] MUST NOT stretch past 20 NSE sessions to reach minDelivCount=10.
    const sparseDelivRows = rows.map((r) => {
      const idx = sessions27.indexOf(r.date);
      return {
        date: r.date,
        delivQty: idx >= 6 && idx <= 16 ? null : r.delivQty, // leaves only 9 valid rows in [6..25]
      };
    });
    assert.equal(
      computeDeliveryQuantityRatio(sparseDelivRows, sessions27, asOfDate, false, 20),
      null
    );
  });

  it('includes valid zero volume/turnover/delivery in baselines while rejecting corrupted or missing values as null', () => {
    // 20 prior NSE sessions [6..25]: 18 sessions at 100k vol / 200 Lacs / 1,000 delivQty, 2 valid zero sessions (idx 14, 15)
    const validZeroRows = sessions27.map((date, idx) => ({
      date,
      volume: idx === 14 || idx === 15 ? 0 : idx === 26 ? 270_000 : 100_000,
      turnoverLacs: idx === 14 || idx === 15 ? 0 : 200,
      delivQty: idx === 14 || idx === 15 ? 0 : idx === 26 ? 1_800 : 1_000,
    }));

    // RVOL baseline includes the 2 valid zero-volume sessions: (18 * 100k + 2 * 0) / 20 = 90k -> 270k / 90k = 3.0
    const rvol = calculateMarketAlignedLatestRvol(validZeroRows, sessions27, asOfDate, 20);
    assertClose(rvol, 3.0);

    // Turnover baseline includes the 2 valid zero-turnover sessions over 20 sessions: (18 * 200) / 20 / 100 = 1.8 Cr
    const avgTurn = calculateMarketAlignedAvgTurnover20DCr(
      validZeroRows,
      sessions27,
      asOfDate,
      false,
      20
    );
    assertClose(avgTurn, 1.8);

    // DelivQtyRatio baseline includes valid zero delivQty (does NOT filter q > 0): (18 * 1000 + 2 * 0) / 20 = 900 -> 1800 / 900 = 2.0
    const delivRatio = computeDeliveryQuantityRatio(
      validZeroRows,
      sessions27,
      asOfDate,
      false,
      20
    );
    assertClose(delivRatio, 2.0);

    // Now mix unknown/missing delivery (null) on 5 sessions + valid 0 on 2 sessions + 1000 on 13 sessions:
    // Baseline uses 15 known sessions ((13 * 1000 + 2 * 0) / 15 = 866.666...), meeting the existing 75% coverage rule without converting nulls to 0.
    const mixedDelivRows = validZeroRows.map((r, idx) => ({
      date: r.date,
      delivQty: idx >= 6 && idx <= 10 ? null : r.delivQty,
    }));
    const mixedRatio = computeDeliveryQuantityRatio(
      mixedDelivRows,
      sessions27,
      asOfDate,
      false,
      20
    );
    assertClose(mixedRatio, 1_800 / ((13 * 1_000 + 2 * 0) / 15));

    // Unknown latest delivQty (null) must return null (NEVER convert to 0), whereas valid latest 0 returns 0
    const nullLatestDeliv = validZeroRows.map((r, idx) =>
      idx === 26 ? { date: r.date, delivQty: null } : r
    );
    assert.equal(
      computeDeliveryQuantityRatio(nullLatestDeliv, sessions27, asOfDate, false, 20),
      null
    );
    const validZeroLatestDeliv = validZeroRows.map((r, idx) =>
      idx === 26 ? { date: r.date, delivQty: 0 } : r
    );
    assertClose(
      computeDeliveryQuantityRatio(validZeroLatestDeliv, sessions27, asOfDate, false, 20),
      0
    );

    // Corrupted/null volume or turnover on a present row must yield null (not treated as valid 0)
    const corruptVolRows = validZeroRows.map((r, idx) =>
      idx === 14 ? { ...r, volume: null } : r
    );
    assert.equal(calculateMarketAlignedLatestRvol(corruptVolRows, sessions27, asOfDate, 20), null);

    const corruptTurnRows = validZeroRows.map((r, idx) =>
      idx === 14 ? { ...r, turnoverLacs: Number.NaN } : r
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(corruptTurnRows, sessions27, asOfDate, false, 20),
      null
    );

    const zeroVolumePositiveTurnover = validZeroRows.map((r, idx) =>
      idx === 14 ? { ...r, volume: 0, turnoverLacs: 200 } : r
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(zeroVolumePositiveTurnover, sessions27, asOfDate, false, 20),
      null,
      'Positive turnover with zero traded quantity is contradictory evidence and must block liquidity'
    );

    const positiveVolumeZeroTurnover = validZeroRows.map((r, idx) =>
      idx === 14 ? { ...r, volume: 100_000, turnoverLacs: 0 } : r
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(positiveVolumeZeroTurnover, sessions27, asOfDate, false, 20),
      null,
      'Positive traded quantity with zero turnover is contradictory evidence and must block liquidity'
    );

    const missingVolume = validZeroRows.map((r, idx) =>
      idx === 14 ? { ...r, volume: null } : r
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(missingVolume, sessions27, asOfDate, false, 20),
      null,
      'Known turnover without valid traded quantity must not pass the liquidity calculation'
    );

    const conflictingSameDateRows = [
      ...validZeroRows,
      { ...validZeroRows[13], volume: 110_000 },
    ];
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(conflictingSameDateRows, sessions27, asOfDate, false, 20),
      null,
      'Duplicate same-date rows must agree on both volume and turnover'
    );

    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(
        validZeroRows,
        sessions27,
        asOfDate,
        false,
        20,
        undefined,
        [sessions27[14]]
      ),
      null,
      'A missing or invalid Bhavcopy file inside the 20-session window must block the average'
    );
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr(
        validZeroRows,
        sessions27,
        asOfDate,
        false,
        20,
        undefined,
        [sessions27[0]]
      ),
      1.8,
      1e-6
    );

    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(
        validZeroRows,
        sessions27,
        asOfDate,
        true,
        20,
        sessions27[20],
        [sessions27[20]]
      ),
      null,
      'A missing Bhavcopy file inside an IPO listing-anchored window must block the average'
    );

    const recentIpoRows = [
      { date: sessions27[25], volume: 100_000, turnoverLacs: 200 },
      { date: sessions27[26], volume: 100_000, turnoverLacs: 300 },
    ];
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr(
        recentIpoRows,
        sessions27,
        asOfDate,
        true,
        20,
        sessions27[25]
      ),
      0.25,
      1e-6
    );
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr(
        recentIpoRows,
        sessions27,
        asOfDate,
        true,
        20,
        sessions27[25],
        [],
        true
      ),
      2.5,
      1e-6
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(
        recentIpoRows,
        sessions27,
        asOfDate,
        true,
        20,
        undefined,
        [],
        true
      ),
      null,
      'Verified adaptive IPO averaging requires an explicit valid listing date'
    );
  });
});

  it('rejects conflicting duplicate-date turnover rows while accepting exact duplicates', () => {
    const sessions = ['2026-11-25', '2026-11-26', '2026-11-27'];
    const exactDuplicates = [
      { date: sessions[1], turnoverLacs: 100, volume: 1000 },
      { date: sessions[1], turnoverLacs: 100, volume: 1000 },
      { date: sessions[2], turnoverLacs: 200, volume: 2000 },
    ];
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr(exactDuplicates, sessions, sessions[2], false, 2),
      1.5
    );

    const conflictingPrior = [
      { date: sessions[1], turnoverLacs: 100, volume: 1000 },
      { date: sessions[1], turnoverLacs: 900, volume: 9000 },
      { date: sessions[2], turnoverLacs: 200, volume: 2000 },
    ];
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(conflictingPrior, sessions, sessions[2], false, 2),
      null
    );

    const conflictingLatest = [
      { date: sessions[1], turnoverLacs: 100, volume: 1000 },
      { date: sessions[2], turnoverLacs: 200, volume: 2000 },
      { date: sessions[2], turnoverLacs: 300, volume: 3000 },
    ];
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(conflictingLatest, sessions, sessions[2], false, 2),
      null
    );
  });

describe('NsePipelineEngine CSV parsing, zero-volume/no-trade isolation, and missing/corrupted Bhavcopy resilience', () => {
  it('distinguishes CSV 0 from "-", isolates EMA/SMA/RSI/ATR/changePct from zero-volume sessions, and avoids stretching 20-session baselines', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-vol-deliv-'));
    try {
      const inputsDir = path.join(tmpRoot, 'data', 'inputs');
      const researchDir = path.join(tmpRoot, 'data', 'research');
      const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
      fs.mkdirSync(inputsDir, { recursive: true });
      fs.mkdirSync(researchDir, { recursive: true });
      fs.mkdirSync(deliveryDir, { recursive: true });

      fs.copyFileSync(
        path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
        path.join(inputsDir, 'nse_trading_calendar.json')
      );

      // 29 NSE trading sessions so both 25 active bars AND interleaved zero-trade bars fit cleanly
      const tradingDays = listTradingDaysInRange('2026-10-12', '2026-11-27').slice(-29);
      assert.equal(tradingDays.length, 29);

      // Zero-volume/no-trade day indices for SYMB (4 interleaved days in the middle)
      const zeroIndicesB = new Set([10, 14, 18, 22]);
      const activeDayIndices = tradingDays
        .map((_, i) => i)
        .filter((i) => !zeroIndicesB.has(i)); // 25 active trading days

      // Generate deterministic non-trivial oscillating closes for the 25 active trading days
      const activeCloses = activeDayIndices.map(
        (_, k) => Number((100 + k * 1.4 + (k % 3 === 0 ? -1.8 : 2.1)).toFixed(2))
      );

      const overrides: Record<string, Record<string, unknown>> = {
        CLEAN_REF: makeOverride('CLEAN_REF', 'Clean Reference Ltd', 'IT'),
        ZERO_GAP_PRICE: makeOverride('ZERO_GAP_PRICE', 'Zero Gap Price Ltd', 'IT'),
        ZERO_LATEST: makeOverride('ZERO_LATEST', 'Zero Latest Session Ltd', 'IT'),
        MISSING_SESS: makeOverride('MISSING_SESS', 'Missing Session Stock Ltd', 'IT'),
        ZERO_DELIV: makeOverride('ZERO_DELIV', 'Zero Delivery Baseline Ltd', 'IT'),
      };

      const fillers = Array.from({ length: 50 }, (_, idx) => `FILLER${idx + 1}`);
      for (const f of fillers) {
        overrides[f] = makeOverride(f, `${f} Industries`, 'BANKING');
      }

      fs.writeFileSync(
        path.join(researchDir, 'live_fundamental_overrides.json'),
        JSON.stringify(overrides, null, 2),
        'utf-8'
      );

      const zeroMapByDay = new Map<number, number>();
      activeDayIndices.forEach((dayIdx, activeOrd) => {
        zeroMapByDay.set(dayIdx, activeOrd);
      });

      for (let dayIdx = 0; dayIdx < tradingDays.length; dayIdx++) {
        const iso = tradingDays[dayIdx];
        const bhavDate = isoToBhavDate(iso);
        const lines = [CSV_HEADER];

        // 1) CLEAN_REF: only present on the 25 activeDayIndices? No — we want CLEAN_REF on the LAST 25 sessions
        //    so its ScreenerRow latestDate === tradingDays[28], with the exact same 25 active OHLC bars as ZERO_GAP_PRICE!
        //    Specifically: CLEAN_REF skips the 4 days [0..3] ( Wait: CLEAN_REF has its 25 active bars on days [4..28],
        //    or better: both CLEAN_REF and ZERO_GAP_PRICE exist on all 29 days, wait—if CLEAN_REF only has rows on days
        //    where activeOrd exists, wait: activeDayIndices ends at dayIdx=28! Notice ZERO_GAP_PRICE has 25 active bars
        //    on activeDayIndices + 4 zero-volume bars on zeroIndicesB, whereas CLEAN_REF's 25 active bars can be checked
        //    directly against calculateEmaSeries / WilderRsi / ATR of activeCloses! )
        const ord = zeroMapByDay.get(dayIdx);
        if (ord !== undefined) {
          const close = activeCloses[ord];
          const prevClose = ord > 0 ? activeCloses[ord - 1] : 98.5;
          const high = Number((Math.max(close, prevClose) * 1.015).toFixed(2));
          const low = Number((Math.min(close, prevClose) * 0.985).toFixed(2));
          // ZERO_GAP_PRICE active day
          lines.push(
            `ZERO_GAP_PRICE, EQ, ${bhavDate}, ${prevClose.toFixed(2)}, ${prevClose.toFixed(2)}, ${high.toFixed(2)}, ${low.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, 120000, 350.00, 1500, 75000, 62.50`
          );
        } else {
          // ZERO_GAP_PRICE zero-volume / no-trade day: carries forward last active close into OPEN/HIGH/LOW/CLOSE
          let lastOrd = 0;
          for (const ai of activeDayIndices) {
            if (ai < dayIdx) lastOrd = zeroMapByDay.get(ai)!;
          }
          const carried = activeCloses[lastOrd];
          lines.push(
            `ZERO_GAP_PRICE, EQ, ${bhavDate}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, ${carried.toFixed(2)}, 0, 0.00, 0, 0, -`
          );
        }

        // 2) CLEAN_REF has the exact same 25 active bars on days [4..28] (no interleaved zero-volume rows)
        if (dayIdx >= 4) {
          const k = dayIdx - 4;
          const close = activeCloses[k];
          const prevClose = k > 0 ? activeCloses[k - 1] : 98.5;
          const high = Number((Math.max(close, prevClose) * 1.015).toFixed(2));
          const low = Number((Math.min(close, prevClose) * 0.985).toFixed(2));
          lines.push(
            `CLEAN_REF, EQ, ${bhavDate}, ${prevClose.toFixed(2)}, ${prevClose.toFixed(2)}, ${high.toFixed(2)}, ${low.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, 120000, 350.00, 1500, 75000, 62.50`
          );
        }

        // 3) ZERO_LATEST: normal active days [0..27], valid zero-volume/no-trade session on day 28
        {
          const isLast = dayIdx === 28;
          const close = 150.0;
          const prevClose = isLast ? 150.0 : 148.0;
          lines.push(
            `ZERO_LATEST, EQ, ${bhavDate}, ${prevClose.toFixed(2)}, ${prevClose.toFixed(2)}, 151.00, 147.00, ${close.toFixed(2)}, ${close.toFixed(2)}, ${close.toFixed(2)}, ${isLast ? 0 : 100000}, ${isLast ? '0.00' : '250.00'}, ${isLast ? 0 : 1200}, ${isLast ? 0 : 60000}, ${isLast ? '-' : '60.00'}`
          );
        }

        // 4) MISSING_SESS: huge turnover/volume on days [0..8] (2000 Lacs), SKIPPED on days [12, 13], 200 Lacs on remaining 18 of [9..28]
        if (dayIdx !== 12 && dayIdx !== 13) {
          const isOld = dayIdx < 9;
          lines.push(
            `MISSING_SESS, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, ${isOld ? 800000 : dayIdx === 28 ? 300000 : 100000}, ${isOld ? '2000.00' : '200.00'}, 1500, 50000, 50.00`
          );
        }

        // 6) ZERO_DELIV: 20 prior sessions [8..27] have 2 valid DELIV_QTY=0 (days 15,16), 5 unknown DELIV_QTY='-' (days 8..12), and 13 valid 1000; 15/20 known rows satisfy the unchanged 75% coverage rule; day 28 has 1800
        {
          const isUnknownDeliv = dayIdx >= 8 && dayIdx <= 12;
          const isValidZeroDeliv = dayIdx === 15 || dayIdx === 16;
          const dq = isUnknownDeliv ? '-' : isValidZeroDeliv ? '0' : dayIdx === 28 ? '1800' : '1000';
          const dp = isUnknownDeliv ? '-' : isValidZeroDeliv ? '0.00' : '65.00';
          lines.push(
            `ZERO_DELIV, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, 100000, 250.00, 1000, ${dq}, ${dp}`
          );
        }

        for (const f of fillers) {
          lines.push(
            `${f}, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, 100000, 300.00, 1200, 65000, 65.00`
          );
        }

        fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');
      }

      writeNseSecurityMasterTestFixture(tmpRoot);
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: tradingDays[tradingDays.length - 1],
        asOfEodClosed: true,
        minRows: 50,
        minSessions: 29,
      });

      const screener = engine.queryScreener({ limit: 500 }).rows;
      const bySym = new Map(screener.map((r) => [r.symbol, r]));

      // A) Zero-volume/no-trade isolation: ZERO_GAP_PRICE must match exact activeCloses indicators & CLEAN_REF ATR/changePct!
      const cleanRow = bySym.get('CLEAN_REF')!;
      const zeroGapRow = bySym.get('ZERO_GAP_PRICE')!;
      assert.ok(cleanRow);
      assert.ok(zeroGapRow);
      const expectedEma21Arr = calculateEmaSeries(activeCloses, 21);
      const expectedEma21 = expectedEma21Arr[expectedEma21Arr.length - 1]!;
      const expectedSma20 = calculateSma(activeCloses.slice(-20), 20)!;
      const expectedRsi14 = calculateLatestWilderRsi(activeCloses, 14)!;
      assertClose(zeroGapRow.ema21, expectedEma21, 1e-6);
      assertClose(zeroGapRow.sma20, expectedSma20, 1e-6);
      assertClose(zeroGapRow.rsi14, expectedRsi14, 1e-6);
      assertClose(zeroGapRow.atr14, cleanRow.atr14!, 1e-6);
      assertClose(zeroGapRow.changePct, cleanRow.changePct!, 1e-6);

      // Verify getStockDetail leaves ema21/sma20/rsi14 null on zero-volume days and intact on active days
      const detail = engine.getStockDetail('ZERO_GAP_PRICE')!;
      assert.ok(detail);
      for (let i = 0; i < detail.history.length; i++) {
        const pt = detail.history[i];
        if (zeroIndicesB.has(i)) {
          assert.equal(pt.volume, 0);
          assert.equal(pt.ema21, null);
          assert.equal(pt.sma20, null);
          assert.equal(pt.rsi14, null);
        } else {
          assert.equal(pt.volume, 120000);
        }
      }
      const lastDetailPt = detail.history[detail.history.length - 1];
      assertClose(lastDetailPt.ema21 ?? null, expectedEma21, 1e-6);
      assertClose(lastDetailPt.sma20 ?? null, expectedSma20, 1e-6);
      assertClose(lastDetailPt.rsi14 ?? null, Number(expectedRsi14.toFixed(2)), 1e-6);

      // B) Valid latest 0-volume session preserves volume=0 & turnoverCr=0 (not null), sets changePct=null & rvol=null
      const zeroLatestRow = bySym.get('ZERO_LATEST')!;
      assert.ok(zeroLatestRow);
      assert.equal(zeroLatestRow.volume, 0);
      assert.equal(zeroLatestRow.turnoverCr, 0);
      assert.equal(zeroLatestRow.changePct, null);
      assert.equal(zeroLatestRow.rvol, null);
      assert.equal(zeroLatestRow.rvolBand, 'WAIT_FOR_DATA');

      // C) Missing stock rows inside 20 NSE sessions cannot stretch RVOL or inflate 20D turnover
      const missingRow = bySym.get('MISSING_SESS')!;
      assert.ok(missingRow);
      assert.equal(missingRow.rvol, null);
      assertClose(missingRow.avgTurnover20DCr, 1.8, 1e-6);

      // D) Valid DELIV_QTY=0 included in baseline while unknown '-' stays null and excluded from mean
      const zeroDelivRow = bySym.get('ZERO_DELIV')!;
      assert.ok(zeroDelivRow);
      // 13 sessions @ 1000 + 2 sessions @ 0 = 13000 / 15 = 866.667; unknown rows are excluded, not converted to zero.
      assertClose(zeroDelivRow.delivQtyRatio, 1_800 / ((13 * 1_000 + 2 * 0) / 15), 1e-6);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('preserves null (never masking as 0) when parseBhavcopyFileIntoHistory reads "-", "NaN", or negative volume/turnover/trades/delivQty', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-parse-null-'));
    try {
      const inputsDir = path.join(tmpRoot, 'data', 'inputs');
      const researchDir = path.join(tmpRoot, 'data', 'research');
      const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
      fs.mkdirSync(inputsDir, { recursive: true });
      fs.mkdirSync(researchDir, { recursive: true });
      fs.mkdirSync(deliveryDir, { recursive: true });

      fs.copyFileSync(
        path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
        path.join(inputsDir, 'nse_trading_calendar.json')
      );

      const tradingDays = listTradingDaysInRange('2026-10-12', '2026-11-27').slice(-22);
      const overrides: Record<string, Record<string, unknown>> = {
        CORRUPT_VOL: makeOverride('CORRUPT_VOL', 'Corrupt Vol Ltd', 'IT'),
        VALID_ZERO: makeOverride('VALID_ZERO', 'Valid Zero Ltd', 'IT'),
      };
      const fillers = Array.from({ length: 50 }, (_, idx) => `F${idx + 1}`);
      for (const f of fillers) {
        overrides[f] = makeOverride(f, `${f} Ltd`, 'BANKING');
      }
      fs.writeFileSync(
        path.join(researchDir, 'live_fundamental_overrides.json'),
        JSON.stringify(overrides, null, 2),
        'utf-8'
      );

      for (let i = 0; i < tradingDays.length; i++) {
        const iso = tradingDays[i];
        const bhavDate = isoToBhavDate(iso);
        const lines = [
          CSV_HEADER,
          `CORRUPT_VOL, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, 100000, 250.00, 1200, 60000, 60.00`,
          `VALID_ZERO, EQ, ${bhavDate}, 100.00, 100.00, 100.00, 100.00, 100.00, 100.00, 100.00, 0, 0.00, 0, 0, -`,
          ...fillers.map(
            (f) =>
              `${f}, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, 100000, 300.00, 1200, 65000, 65.00`
          ),
        ];
        fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');
      }

      writeNseSecurityMasterTestFixture(tmpRoot);
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: tradingDays[tradingDays.length - 1],
        asOfEodClosed: true,
        minRows: 50,
        minSessions: 22,
      });

      const lastIso = tradingDays[tradingDays.length - 1];
      const lastFile = isoToFilename(lastIso);
      const bhavDate = isoToBhavDate(lastIso);
      const corruptCsvPath = path.join(deliveryDir, `extra_${lastFile}`);
      fs.writeFileSync(
        corruptCsvPath,
        [
          CSV_HEADER,
          `CORRUPT_VOL, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 101.00, -, NaN, -5, -, 150.00`,
        ].join('\n'),
        'utf-8'
      );

      // Parse directly into an isolated history map check via NsePipelineEngine parser
      const internalEngine = engine as unknown as {
        historyBySymbol: Map<string, Array<{
          date: string;
          volume: number | null;
          turnoverLacs: number | null;
          trades: number | null;
          delivQty: number | null;
          delivPer: number | null;
        }>>;
        parseBhavcopyFileIntoHistory: (
          dir: string,
          f: string,
          iso: string,
          allowedSeries: Set<string>
        ) => void;
      };

      internalEngine.historyBySymbol.delete('CORRUPT_VOL');
      internalEngine.parseBhavcopyFileIntoHistory(
        deliveryDir,
        `extra_${lastFile}`,
        lastIso,
        new Set(['EQ', 'BE', 'BZ'])
      );

      const parsedCorrupt = internalEngine.historyBySymbol.get('CORRUPT_VOL')?.[0];
      assert.ok(parsedCorrupt);
      assert.equal(parsedCorrupt.volume, null);
      assert.equal(parsedCorrupt.turnoverLacs, null);
      assert.equal(parsedCorrupt.trades, null);
      assert.equal(parsedCorrupt.delivQty, null);
      assert.equal(parsedCorrupt.delivPer, null);

      const validZeroDetail = engine.getStockDetail('VALID_ZERO')!;
      assert.equal(validZeroDetail.history[0].volume, 0);
      assert.equal(validZeroDetail.history[0].turnoverLacs, 0);
      assert.equal(validZeroDetail.history[0].trades, 0);
      assert.equal(validZeroDetail.history[0].delivQty, 0);
      assert.equal(validZeroDetail.history[0].delivPer, null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects conflicting duplicate-date volume rows in latest RVOL and RVOL series calculations', () => {
    const sessions = ['2026-11-23', '2026-11-24', '2026-11-25'];
    const exactDuplicates = [
      { date: sessions[0], volume: 100 },
      { date: sessions[0], volume: 100 },
      { date: sessions[1], volume: 100 },
      { date: sessions[2], volume: 200 },
    ];
    assertClose(calculateMarketAlignedLatestRvol(exactDuplicates, sessions, sessions[2], 2), 2);
    assertClose(calculateMarketAlignedRvolSeries(exactDuplicates, sessions, 2).get(sessions[2]) ?? null, 2);

    const conflictingPrior = [
      { date: sessions[0], volume: 100 },
      { date: sessions[0], volume: 900 },
      { date: sessions[1], volume: 100 },
      { date: sessions[2], volume: 200 },
    ];
    assert.equal(calculateMarketAlignedLatestRvol(conflictingPrior, sessions, sessions[2], 2), null);
    assert.equal(calculateMarketAlignedRvolSeries(conflictingPrior, sessions, 2).get(sessions[2]), null);

    const conflictingCurrent = [
      { date: sessions[0], volume: 100 },
      { date: sessions[1], volume: 100 },
      { date: sessions[2], volume: 200 },
      { date: sessions[2], volume: 300 },
    ];
    assert.equal(calculateMarketAlignedLatestRvol(conflictingCurrent, sessions, sessions[2], 2), null);
    assert.equal(calculateMarketAlignedRvolSeries(conflictingCurrent, sessions, 2).get(sessions[2]), null);
  });

});
