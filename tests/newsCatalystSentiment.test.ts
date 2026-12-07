import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type {
  ScreenerRow,
  StockCatalystProfile,
  StockLiveNewsResponse,
} from '../src/types/trading.ts';
import { deriveStockActionPlan } from '../src/utils/stockActionPlan.ts';
import {
  classifyCachedNewsAndCatalysts,
  deleteBrokerNoteForSymbol,
  evaluateBrokerNoteVsV8,
  loadBrokerNoteForSymbol,
  saveBrokerNoteForSymbol,
} from '../src/utils/newsCatalystSentiment.ts';

function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

function makeSummary(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'BEL',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 304,
    prevClose: 300,
    changePct: 1.33,
    volume: 1200000,
    turnoverCr: 36.4,
    avgTurnover20DCr: 32.0,
    delivQty: 780000,
    delivPer: 65.0,
    avgDeliv5D: 62.5,
    delivQtyRatio: 1.4,
    delivValueCr: 23.6,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'VERIFIED',
    rolling5dGt60Count: 4,
    dailyGt60Count: 6,
    valid30dSessions: 25,
    consecutiveStreak: 3,
    totalQualifyingSessions: 12,
    firstStreakDate: '2026-11-28',
    rvol: 1.5,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 20,
    fundamentalRemark: 'Verified latest results',
    fundamentalSources: ['NSE_XBRL'],
    latestFilingDate: '2026-11-12',
    lastUpdatedUtc: '2026-12-04T12:00:00Z',
    providerSector: 'Defence',
    isIpo: false,
    listingDate: '2000-01-01',
    sessionsCount: 250,
    sma20: 298,
    ema21: 300,
    ema44: 290,
    ema200: 265,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 220000000000,
    marketCapCr: 22000,
    marketCapCategory: 'LARGE_CAP',
    rsi14: 58.2,
    atr14: 6.5,
    atrPct: 2.14,
    suggestedStopLoss: 290,
    suggestedStopPct: 4.6,
    distFrom35dHighPct: -2.1,
    upDownVolRatio10d: 1.4,
    swingTier: 'TIER_1_READY',
    clv: 0.72,
    xbrlFilingCount: 4,
    latestSignalSetup: 'Delivery A/B Breakout',
    latestV8Score: 84,
    uTurnPeakPrice: 340,
    uTurnTarget: 335,
    uTurnDistPct: 10.2,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    uTurnStopLoss: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    qualityTier: 'EARLY_ACCUMULATION',
    isOverextended: false,
    ...overrides,
  };
}

describe('classifyCachedNewsAndCatalysts', () => {
  it('returns honest No Recent Catalyst when no verified cached items exist', () => {
    const res = classifyCachedNewsAndCatalysts({ stockNews: null, catalystData: null });
    assert.equal(res.badgeKind, 'NO_RECENT_CATALYST');
    assert.equal(res.badgeLabel, 'No Recent Catalyst');
    assert.equal(res.evidenceCount, 0);
    assert.ok(res.reasonLine.includes('No verified cached news'));
  });

  it('classifies cached order-win filings & positive news into Bullish News/Catalyst and deduplicates identical headlines', () => {
    const stockNews = {
      symbol: 'BEL',
      companyName: 'Bharat Electronics Ltd',
      cacheDateIst: '2026-12-04',
      fetchedAtUtc: '2026-12-04T10:00:00Z',
      providerUsed: 'daily-cache',
      hasRecentAnnouncement: true,
      recentAnnouncementLabel: 'Order Win',
      hasRiskAlert: false,
      items: [
        {
          id: 'n1',
          headline: 'BEL bags ₹1,200 Cr defence electronics work order from MoD',
          source: 'BSE Corporate Announcement',
          publishedAt: '2026-12-04T09:00:00Z',
          dateIso: '2026-12-04',
          url: 'https://www.bseindia.com/example',
          kind: 'ANNOUNCEMENT',
          announcementTag: 'ORDER_WIN',
          isRiskAlert: false,
          classification: 'POSITIVE',
        },
      ],
    } as StockLiveNewsResponse;

    const catalystData = {
      announcements: [
        {
          date: '2026-12-04',
          symbol: 'BEL',
          category: 'ORDER_WIN',
          subject: 'BEL bags ₹1,200 Cr defence electronics work order from MoD',
          details: '',
          attachmentUrl: '',
          sentiment: 'POSITIVE',
        },
      ],
      news7D: [],
    } as unknown as StockCatalystProfile;

    const res = classifyCachedNewsAndCatalysts({ stockNews, catalystData });
    assert.equal(res.badgeKind, 'BULLISH_CATALYST');
    assert.equal(res.badgeLabel, 'Bullish News/Catalyst');
    assert.equal(res.evidenceCount, 1);
    assert.ok(res.reasonLine.includes('₹1,200 Cr defence electronics work order'));
  });

  it('flags Bearish / Caution on active risk alerts and treats negated risk headlines fairly', () => {
    const bearish = classifyCachedNewsAndCatalysts({
      stockNews: {
        symbol: 'XYZ',
        companyName: 'XYZ Ltd',
        cacheDateIst: '2026-12-04',
        fetchedAtUtc: '2026-12-04T10:00:00Z',
        providerUsed: 'daily-cache',
        hasRecentAnnouncement: false,
        recentAnnouncementLabel: '',
        hasRiskAlert: true,
        items: [
          {
            id: 'r1',
            headline: 'SEBI show-cause notice and ₹2 Cr penalty imposed on promoter entity',
            source: 'BSE Corporate Announcement',
            publishedAt: null,
            dateIso: '2026-12-03',
            url: '',
            kind: 'ANNOUNCEMENT',
            isRiskAlert: true,
            classification: 'NEGATIVE',
          },
        ],
      } as StockLiveNewsResponse,
    });
    assert.equal(bearish.badgeKind, 'BEARISH_CAUTION');
    assert.equal(bearish.badgeLabel, 'Bearish / Caution');
    assert.equal(bearish.hasRiskAlert, true);

    const negated = classifyCachedNewsAndCatalysts({
      stockNews: {
        symbol: 'ABC',
        companyName: 'ABC Ltd',
        cacheDateIst: '2026-12-04',
        fetchedAtUtc: '2026-12-04T10:00:00Z',
        providerUsed: 'daily-cache',
        hasRecentAnnouncement: true,
        recentAnnouncementLabel: 'General',
        hasRiskAlert: false,
        items: [
          {
            id: 'c1',
            headline: 'Company gets clean chit; tax demand notice quashed by tribunal',
            source: 'BSE Corporate Announcement',
            publishedAt: null,
            dateIso: '2026-12-03',
            url: '',
            kind: 'ANNOUNCEMENT',
            isRiskAlert: false,
            negatedRiskCleared: true,
          },
        ],
      } as StockLiveNewsResponse,
    });
    assert.equal(negated.badgeKind, 'BULLISH_CATALYST');
    assert.equal(negated.hasRiskAlert, false);
  });

  it('returns Neutral Filing for routine board meeting or general disclosures', () => {
    const neutral = classifyCachedNewsAndCatalysts({
      catalystData: {
        announcements: [
          {
            date: '2026-12-02',
            symbol: 'TCS',
            category: 'RESULTS_BOARD_MEETING',
            subject: 'Intimation of Board Meeting schedule for Q3 review',
            details: '',
            attachmentUrl: '',
            sentiment: 'NEUTRAL',
          },
        ],
        news7D: [],
      } as unknown as StockCatalystProfile,
    });
    assert.equal(neutral.badgeKind, 'NEUTRAL_FILING');
    assert.equal(neutral.badgeLabel, 'Neutral Filing');
    assert.ok(neutral.reasonLine.includes('Board Meeting'));
  });
});

describe('brokerResearchNote persistence and V8 comparison', () => {
  it('saves, loads, and clears per-symbol broker notes in localStorage cleanly', () => {
    installMockLocalStorage();
    const saved = saveBrokerNoteForSymbol({
      symbol: 'bel',
      brokerName: 'ICICI Securities',
      stance: 'BULLISH',
      targetPrice: 360,
      reason: 'Orderbook visibility remains strong into FY27.',
    });
    assert.ok(saved);
    assert.equal(saved.symbol, 'BEL');

    const loaded = loadBrokerNoteForSymbol('BEL');
    assert.equal(loaded?.brokerName, 'ICICI Securities');
    assert.equal(loaded?.targetPrice, 360);

    deleteBrokerNoteForSymbol('BEL');
    assert.equal(loadBrokerNoteForSymbol('BEL'), null);
  });

  it('compares saved broker stance and target cleanly against V8 Buy Zone, Chase Cap, and Stop-Loss', () => {
    const buyPlan = deriveStockActionPlan(makeSummary({ closePrice: 304, ema21: 300 }));
    const aligned = evaluateBrokerNoteVsV8(
      {
        symbol: 'BEL',
        brokerName: 'Motilal Oswal',
        stance: 'BULLISH',
        targetPrice: 365,
        reason: 'Strong defence execution',
        updatedAtIso: '2026-12-04T12:00:00Z',
      },
      buyPlan
    );
    assert.equal(aligned.alignment, 'ALIGNS_WITH_V8');
    assert.equal(aligned.upsidePct, 20.1);

    const chasePlan = deriveStockActionPlan(
      makeSummary({ closePrice: 325, ema21: 300, qualityTier: 'OVEREXTENDED_CHASE', isOverextended: true })
    );
    const conflict = evaluateBrokerNoteVsV8(
      {
        symbol: 'BEL',
        brokerName: 'Motilal Oswal',
        stance: 'BULLISH',
        targetPrice: 365,
        reason: 'Re-rating ahead',
        updatedAtIso: '2026-12-04T12:00:00Z',
      },
      chasePlan
    );
    assert.equal(conflict.alignment, 'CONFLICTS_WITH_V8');
    assert.ok(conflict.summary.includes('DO NOT CHASE'));

    const lowTargetConflict = evaluateBrokerNoteVsV8(
      {
        symbol: 'BEL',
        brokerName: 'Broker X',
        stance: 'BULLISH',
        targetPrice: 295,
        reason: 'Target already met',
        updatedAtIso: '2026-12-04T12:00:00Z',
      },
      buyPlan
    );
    assert.equal(lowTargetConflict.alignment, 'CONFLICTS_WITH_V8');
  });
});
