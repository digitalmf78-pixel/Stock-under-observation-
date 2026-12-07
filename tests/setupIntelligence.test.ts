import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ScreenerRow, StockDetailData } from '../src/types/trading.ts';
import { buildDeterministicSetupIntelligence } from '../src/utils/setupIntelligence.ts';
import { RESEARCH_MODEL, runSwingSetupIntelligence } from '../server/geminiResearch.ts';

function makeScreenerRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'HAL',
    companyName: 'Hindustan Aeronautics Ltd',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 4100,
    prevClose: 4040,
    changePct: 1.49,
    volume: 1500000,
    turnoverCr: 615,
    avgTurnover20DCr: 520,
    delivQty: 960000,
    delivPer: 64.0,
    avgDeliv5D: 61.5,
    delivQtyRatio: 1.45,
    delivValueCr: 393,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'VERIFIED',
    rolling5dGt60Count: 4,
    dailyGt60Count: 6,
    valid30dSessions: 25,
    consecutiveStreak: 3,
    totalQualifyingSessions: 14,
    firstStreakDate: '2026-11-28',
    rvol: 1.65,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 7,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 18,
    fundamentalRemark: 'Verified latest results',
    fundamentalSources: ['NSE_XBRL'],
    latestFilingDate: '2026-11-16',
    lastUpdatedUtc: '2026-12-04T12:00:00Z',
    providerSector: 'Defence',
    isIpo: false,
    listingDate: '2018-03-28',
    sessionsCount: 250,
    sma20: 4030,
    ema21: 4040,
    ema44: 3920,
    ema200: 3650,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 2740000000000,
    marketCapCr: 274000,
    marketCapCategory: 'LARGE_CAP',
    rsi14: 60.4,
    atr14: 85,
    atrPct: 2.07,
    suggestedStopLoss: 3960,
    suggestedStopPct: 3.41,
    distFrom35dHighPct: -1.8,
    upDownVolRatio10d: 1.5,
    swingTier: 'TIER_1_READY',
    qualityTier: 'EARLY_ACCUMULATION',
    clv: 0.78,
    xbrlFilingCount: 4,
    latestSignalSetup: 'Delivery A/B Breakout',
    latestV8Score: 88,
    relativeStrengthNifty: 4.2,
    marketSectorAlignment: 'SUPPORTIVE',
    uTurnPeakPrice: 4450,
    uTurnTarget: 4380,
    uTurnDistPct: 6.8,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    uTurnStopLoss: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    isOverextended: false,
    ...overrides,
  };
}

function makeStockDetail(rowOverrides: Partial<ScreenerRow> = {}): StockDetailData {
  return {
    summary: makeScreenerRow(rowOverrides),
    history: [],
    fundamentals: {
      symbol: 'HAL',
      epsPrev: 18.2,
      epsCurr: 21.5,
      epsCurrPeriod: 'Q2 FY27',
    } as unknown as StockDetailData['fundamentals'],
    signals: [],
    backtestSummary: null,
    trendStrength: null,
    quarterlyResults: [],
  } as unknown as StockDetailData;
}

describe('buildDeterministicSetupIntelligence', () => {
  it('detects upcoming earnings trap, T2T restriction, near-chase headroom, and weak catalyst sample in Hinglish/Hindi/English', () => {
    const nowMs = Date.parse('2026-12-01T09:00:00Z');
    const summary = makeScreenerRow({
      closePrice: 4220, // maxChaseCap = 4040 * 1.05 = 4242 -> +0.5% headroom left
      ema21: 4040,
      isT2tSeries: true,
      nextEarningsDate: '2026-12-06', // 5 days away
      catalystWinRate: {
        status: 'INSUFFICIENT_DATA',
        matchedEventsCount: 1,
        minRequiredEvents: 3,
        horizonSessions: 5,
        winCount: null,
        winRatePct: null,
        avgForwardReturnPct: null,
        announcementEventsCount: 1,
        newsEventsCount: 0,
        bulkBlockEventsCount: 0,
        sources: ['BSE Announcements'],
        label: '1 event',
      },
    });

    const reportEn = buildDeterministicSetupIntelligence(
      { summary },
      'en',
      null,
      nowMs
    );

    assert.equal(reportEn.sourceMode, 'DETERMINISTIC_FALLBACK');
    assert.ok(reportEn.target1Price !== null && reportEn.target2Price !== null);
    assert.ok(reportEn.holdingWindow.label.includes('(est.)'));
    assert.ok(
      reportEn.conflictsAndTraps.some((t) => /Upcoming earnings in 5 day/i.test(t)),
      'Flags upcoming earnings within 14 days'
    );
    assert.ok(
      reportEn.conflictsAndTraps.some((t) => /T2T\/BE series/i.test(t)),
      'Flags T2T restriction'
    );
    assert.ok(
      reportEn.conflictsAndTraps.some((t) => /headroom left below Max Chase Cap/i.test(t)),
      'Flags narrow Max Chase Cap headroom'
    );
    assert.ok(
      reportEn.conflictsAndTraps.some((t) => /under the 3-event threshold/i.test(t)),
      'Flags insufficient catalyst history'
    );

    const reportHi = buildDeterministicSetupIntelligence({ summary }, 'hi', null, nowMs);
    assert.ok(reportHi.standoutSummary.includes('HAL'));
    assert.ok(reportHi.executionPlan.includes('Target 1'));

    const reportHinglish = buildDeterministicSetupIntelligence(
      { summary },
      'hinglish',
      null,
      nowMs
    );
    assert.ok(reportHinglish.executionPlan.includes('guaranteed days nahi'));
  });

  it('withholds targets and holding window cleanly when setup is AVOID / BROKEN_DOWN', () => {
    const broken = makeScreenerRow({
      uTurnStatus: 'BROKEN_DOWN',
      uTurnStopLoss: 3900,
    });
    const report = buildDeterministicSetupIntelligence({ summary: broken }, 'hinglish');
    assert.equal(report.convictionLevel, 'AVOID');
    assert.equal(report.target1Price, null);
    assert.equal(report.target2Price, null);
    assert.equal(report.holdingWindow.available, false);
    assert.equal(report.holdingWindowLabel, 'N/A');
  });
});

describe('runSwingSetupIntelligence', () => {
  it('uses Gemini structured JSON output cleanly when generateContent succeeds without overriding anchored Targets/SL', async () => {
    const stock = makeStockDetail();
    const report = await runSwingSetupIntelligence(
      { stock, language: 'hinglish' },
      {
        generateContent: async (args) => {
          assert.equal(args.model, RESEARCH_MODEL);
          return {
            text: JSON.stringify({
              convictionLevel: 'HIGH',
              priorityTag: 'Top Priority · Buy In Zone',
              standoutSummary:
                'HAL EMA21 (₹4040) ke kareeb strong A+B delivery (64%) aur RVOL 1.65x ke saath khada hai.',
              conflictsAndTraps: [
                'Broader market volatility mein SL ₹3960 strictly follow karein.',
              ],
              executionPlan:
                'Target 1 ₹4310 par partial book karein aur Target 2 ₹4450 ke liye trail karein.',
            }),
          };
        },
      }
    );

    assert.equal(report.sourceMode, 'GEMINI_AI');
    assert.equal(report.model, RESEARCH_MODEL);
    assert.equal(report.convictionLevel, 'HIGH');
    assert.equal(report.target1Price, 4310); // 4100 + 140 * 1.5
    assert.equal(report.target2Price, 4450); // 4100 + 140 * 2.5
    assert.equal(report.fallbackReason, null);
  });

  it('falls back cleanly to deterministic V8 audit if Gemini throws an error (never fabricating AI status)', async () => {
    const stock = makeStockDetail();
    const report = await runSwingSetupIntelligence(
      { stock, language: 'en' },
      {
        generateContent: async () => {
          throw new Error('Upstream model timeout');
        },
      }
    );

    assert.equal(report.sourceMode, 'DETERMINISTIC_FALLBACK');
    assert.equal(report.model, null);
    assert.ok(report.fallbackReason?.includes('Upstream model timeout'));
    assert.equal(report.target1Price, 4310);
    assert.ok(report.standoutSummary.includes('HAL'));
  });
});
