import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  FundamentalProfile,
  ScreenerRow,
  StockCatalystProfile,
  StockLiveNewsResponse,
} from '../src/types/trading.ts';
import {
  buildStockDecisionBrief,
  type BuildStockDecisionBriefInput,
} from '../src/utils/buildStockDecisionBrief.ts';

function createMockRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'TESTCO',
    companyName: 'TestCo Industries Ltd',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 102.0,
    prevClose: 100.0,
    changePct: 2.0,
    volume: 600000,
    turnoverCr: 6.1,
    avgTurnover20DCr: 4.5,
    delivQty: 390000,
    delivPer: 65.0,
    avgDeliv5D: 58.0,
    delivQtyRatio: 1.45,
    delivValueCr: 3.9,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'PASS',
    rolling5dGt60Count: 4,
    dailyGt60Count: 3,
    valid30dSessions: 22,
    consecutiveStreak: 4,
    totalQualifyingSessions: 6,
    firstStreakDate: '2026-11-18',
    rvol: 1.45,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 20,
    fundamentalRemark: 'Passed 6/7',
    fundamentalSources: ['NSE XBRL'],
    latestFilingDate: '2026-11-10',
    lastUpdatedUtc: '2026-12-04T18:00:00Z',
    providerSector: 'Capital Goods',
    isIpo: false,
    listingDate: '2018-04-01',
    sessionsCount: 500,
    sma20: 100.5,
    ema21: 100.0,
    ema44: 95.0,
    ema200: 88.0,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 50000000000,
    marketCapCr: 5000,
    marketCapCategory: 'MID_CAP',
    rsi14: 59.5,
    atr14: 2.2,
    atrPct: 2.15,
    suggestedStopLoss: 97.0,
    suggestedStopPct: 4.9,
    distFrom35dHighPct: -1.5,
    upDownVolRatio10d: 1.6,
    swingTier: 'TIER_1_READY',
    clv: 0.78,
    xbrlFilingCount: 4,
    latestSignalSetup: 'Delivery Accumulation',
    latestV8Score: 84,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    qualityTier: 'EARLY_ACCUMULATION',
    isOverextended: false,
    relativeStrengthNifty: 5.4,
    niftyRsStatus: 'OUTPERFORMING',
    marketSectorAlignment: 'SUPPORTIVE',
    baseContraction: {
      status: 'DRY_UP_AND_TIGHT',
      volumeDryUp: true,
      tightRange: true,
      recent5dAvgVolRatio: 0.72,
      recent5dAvgRangePct: 1.8,
      baseline20dAvgRangePct: 3.1,
      rangeContractionRatio: 0.58,
      consolidationRange5dPct: 4.2,
      barsUsed: 20,
      label: 'Volume Dry-Up + Tight Range',
    },
    catalystWinRate: {
      status: 'ELIGIBLE',
      matchedEventsCount: 4,
      minRequiredEvents: 3,
      horizonSessions: 5,
      winCount: 3,
      winRatePct: 75.0,
      avgForwardReturnPct: 4.1,
      announcementEventsCount: 2,
      newsEventsCount: 1,
      bulkBlockEventsCount: 1,
      sources: ['BSE Announcements', 'NSE Bulk/Block'],
      label: 'Catalyst Win Rate: 75.0% (3/4 · +5D avg +4.10%)',
    },
    ...overrides,
  };
}

function createMockFundamentals(
  overrides: Partial<FundamentalProfile> = {}
): FundamentalProfile {
  return {
    symbol: 'TESTCO',
    asOfDate: '2026-12-04',
    source: 'NSE XBRL',
    sourceUrl: 'https://www.nseindia.com',
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    publicationDate: '2026-11-10',
    publicationDateStatus: 'VERIFIED',
    officialFilingUrl: 'https://www.nseindia.com',
    officialFilingSource: 'NSE XBRL',
    periodAlignmentStatus: 'ALIGNED',
    providerSector: 'Capital Goods',
    revenueGrowthPct: 22.5,
    profitGrowthPct: 28.4,
    roePct: 19.2,
    rocePct: 23.1,
    debtToEquity: 0.18,
    interestCoverage: 9.4,
    operatingCashFlowInr: 4200000000,
    freeCashFlowInr: 2500000000,
    earningsQualityStatus: 'STRONG',
    valuationStatus: 'REASONABLE',
    trailingPE: 24.5,
    priceToBook: 4.1,
    marketCapInr: 50000000000,
    enterpriseValueInr: 49000000000,
    dividendYieldPct: 0.8,
    promoterHoldingPct: 62.0,
    fiiHoldingPct: 12.0,
    diiHoldingPct: 14.0,
    publicHoldingPct: 12.0,
    epsPrev: 10.2,
    epsCurr: 13.1,
    epsPrevPeriod: 'Q2FY26',
    epsCurrPeriod: 'Q2FY27',
    epsTtmPrev: 38.0,
    epsTtmCurr: 45.0,
    coverage: 'COMPLETE',
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 20,
    fundamentalRemark: 'Strong',
    fundamentalSources: ['NSE XBRL'],
    latestFilingDate: '2026-11-10',
    lastUpdatedUtc: '2026-12-04T18:00:00Z',
    checks: [],
    passCount: 6,
    failCount: 0,
    missingCount: 1,
    blockedCount: 0,
    ...overrides,
  };
}

test('buildStockDecisionBrief multi-language and zero-fabrication suite', async (t) => {
  await t.test('1. Generates complete Hinglish (default), Hindi, and English paragraphs for a constructive stock', () => {
    const catalystData: StockCatalystProfile = {
      symbol: 'TESTCO',
      companyName: 'TestCo Industries Ltd',
      closePrice: 102.0,
      changePct: 2.0,
      sector: 'Capital Goods',
      nextResultDate: '2027-01-20',
      daysToResult: 45,
      resultPriority: 'WITHIN_2M',
      resultSource: 'NSE',
      isResultEstimate: false,
      resultPolarity3M: 'POSITIVE',
      result3MReason: 'Strong growth',
      profitGrowthPct: 28.4,
      revenueGrowthPct: 22.5,
      epsPrev: 10.2,
      epsCurr: 13.1,
      rejectionGate: 'PASS_OBSERVATION',
      rejectionReasons: [],
      observationEligible: true,
      news7D: [],
      announcements: [
        {
          date: '2026-11-20',
          symbol: 'TESTCO',
          category: 'ORDER_WIN',
          subject: 'Order win Rs 250 Cr',
          details: 'Details',
          attachmentUrl: '',
          sentiment: 'POSITIVE',
        },
      ],
      orderWinsCount: 1,
      bulkBlock30D: {
        totalDeals: 2,
        buyCount: 2,
        sellCount: 0,
        buyValueCr: 18.5,
        sellValueCr: 0,
        netValueCr: 18.5,
        sentiment: 'POSITIVE',
        deals: [],
      },
      swingTier: 'TIER_1_READY',
      deliveryCategory: 'A_AND_B',
      rvol: 1.45,
      uTurnStatus: null,
      fundamentalCoverage: 'COMPLETE',
      fundamentalFreshness: 'LATEST',
      fetchedAtUtc: '2026-12-04T18:00:00Z',
    };

    const stockNews: StockLiveNewsResponse = {
      symbol: 'TESTCO',
      companyName: 'TestCo Industries Ltd',
      cacheDateIst: '2026-12-04',
      fetchedAtUtc: '2026-12-04T18:00:00Z',
      providerUsed: 'BSE + RSS',
      hasRecentAnnouncement: true,
      recentAnnouncementLabel: 'Order Win',
      hasRiskAlert: false,
      items: [
        {
          id: 'n1',
          headline: 'TestCo wins export order',
          source: 'Economic Times',
          publishedAt: '2026-11-21T08:00:00Z',
          dateIso: '2026-11-21',
          url: 'https://example.com',
          kind: 'NEWS',
          isRiskAlert: false,
        },
      ],
    };

    const input: BuildStockDecisionBriefInput = {
      summary: createMockRow(),
      fundamentals: createMockFundamentals(),
      catalystData,
      stockNews,
    };

    const hinglish = buildStockDecisionBrief(input, 'hinglish');
    assert.equal(hinglish.verdictBadge, 'FAVORABLE_NO_CHASE');
    assert.match(hinglish.whyTakeTitle, /Kyon Lein/);
    assert.match(hinglish.whyTakeParagraph, /EMA21/);
    assert.match(hinglish.whyTakeParagraph, /65\.0%/);
    assert.match(hinglish.whyTakeParagraph, /75\.0%/);
    assert.match(hinglish.whyTakeParagraph, /Buy Zone/);
    assert.match(hinglish.whyTakeParagraph, /Stop-Loss/);

    const hindi = buildStockDecisionBrief(input, 'hi');
    assert.equal(hindi.verdictBadge, 'FAVORABLE_NO_CHASE');
    assert.match(hindi.whyTakeTitle, /क्यों खरीदें/);
    assert.match(hindi.whyTakeParagraph, /डिलीवरी डेटा/);
    assert.match(hindi.whyTakeParagraph, /75\.0%/);
    assert.match(hindi.whyTakeParagraph, /खरीद ज़ोन/);

    const english = buildStockDecisionBrief(input, 'en');
    assert.equal(english.verdictBadge, 'FAVORABLE_NO_CHASE');
    assert.match(english.whyTakeTitle, /Why Take/);
    assert.match(english.whyTakeParagraph, /EMA21, EMA44, and EMA200/);
    assert.match(english.whyTakeParagraph, /75\.0% \+5D win rate/);
    assert.match(english.whyTakeParagraph, /Buy Zone/);
  });

  await t.test('2. Reports missing fundamentals, bulk deals, news, and limited catalyst history honestly without fabrication', () => {
    const sparseInput: BuildStockDecisionBriefInput = {
      summary: createMockRow({
        symbol: 'SPARSECO',
        aboveEma21: false,
        closePrice: 92.0,
        ema21: 100.0,
        aboveEma200: false,
        deliveryCategory: 'NONE',
        delivPer: 31.0,
        avgDeliv5D: 33.0,
        fundamentalCoverage: 'MISSING',
        fundamentalPassCount: 0,
        fundamentalFailCount: 0,
        baseContraction: {
          status: 'INSUFFICIENT_DATA',
          volumeDryUp: null,
          tightRange: null,
          recent5dAvgVolRatio: null,
          recent5dAvgRangePct: null,
          baseline20dAvgRangePct: null,
          rangeContractionRatio: null,
          consolidationRange5dPct: null,
          barsUsed: 8,
          label: 'Insufficient Bhavcopy bars (8/20)',
        },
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
          sources: [],
          label: 'Catalyst History: Limited (1/3 Events)',
        },
      }),
      fundamentals: null,
      catalystData: null,
      stockNews: null,
    };

    const hinglish = buildStockDecisionBrief(sparseInput, 'hinglish');
    assert.equal(hinglish.verdictBadge, 'HIGH_RISK_AVOID');
    assert.match(hinglish.whyAvoidParagraph, /8\/20 bars/);
    assert.match(hinglish.whyAvoidParagraph, /1\/3 events/);
    assert.match(hinglish.whyAvoidParagraph, /fundamental filings.*missing/i);
    assert.match(hinglish.whyAvoidParagraph, /bulk ya block deal record nahi mila/i);
    // Must not fabricate a win-rate percentage
    assert.doesNotMatch(hinglish.whyTakeParagraph, /win rate/i);

    const hindi = buildStockDecisionBrief(sparseInput, 'hi');
    assert.match(hindi.whyAvoidParagraph, /1\/3 उपलब्ध/);
    assert.match(hindi.whyAvoidParagraph, /अनुपलब्ध/);

    const english = buildStockDecisionBrief(sparseInput, 'en');
    assert.match(english.whyAvoidParagraph, /below EMA21/);
    assert.match(english.whyAvoidParagraph, /1\/3.*below the 3-event minimum/i);
    assert.match(english.whyAvoidParagraph, /fundamental filing data.*is currently missing/i);
  });

  await t.test('3. Flags OVEREXTENDED_CHASE / >Max Chase Cap and T2T / Liquidity warnings explicitly', () => {
    const chaseRow = createMockRow({
      symbol: 'CHASECO',
      closePrice: 112.0,
      ema21: 100.0, // +12% above EMA21, maxChaseCap = 105.0
      qualityTier: 'OVEREXTENDED_CHASE',
      isOverextended: true,
      isT2tSeries: true,
      liquidityPass: false,
      rsi14: 74.2,
    });

    const brief = buildStockDecisionBrief({ summary: chaseRow }, 'hinglish');
    assert.equal(brief.verdictBadge, 'HIGH_RISK_AVOID');
    assert.equal(brief.tradePlanSummary.isDoNotChase, true);
    assert.equal(brief.tradePlanSummary.maxChaseCap, 105.0);
    assert.match(brief.verdictLabel, /Do Not Chase/i);
    assert.match(brief.whyAvoidParagraph, /Max Chase Cap/);
    assert.match(brief.whyAvoidParagraph, /overbought/i);
    assert.match(brief.whyAvoidParagraph, /Trade-to-Trade \(T2T\)/);
    assert.match(brief.whyAvoidParagraph, /low liquidity/i);
  });
});
