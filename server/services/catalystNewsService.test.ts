import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deduplicateFilings,
  getCatalystNewsWithAiSummary,
  normalizeCatalystSentimentBullets,
} from './catalystNewsService.ts';
import {
  classifyNewsHeadline,
  deduplicateNewsItems,
  validateAndNormalizeNewsDate,
} from '../newsIntelligence.ts';
import { classifyMacroHeadline } from '../openMacroNewsEngine.ts';
import {
  assessStockNewsHeadline,
  buildStableNewsItemId,
  deduplicateStockLiveNewsItems,
  ensureUniqueNewsItemIds,
  isRecentWithinDays,
} from '../stockNewsFetcher.ts';
import type {
  CorporateFilingHeadline,
  StockLiveNewsItem,
} from '../../src/types/trading.ts';

test('deduplicateFilings sorts newest-first, removes syndicated duplicates, and prefers NSE/BSE official filings', () => {
  const filings: CorporateFilingHeadline[] = [
    {
      id: '1',
      date: '2026-11-18',
      source: 'BSE Filing',
      category: 'Order / Contract',
      headline: 'Company bags Rs 450 Cr infrastructure order',
      details: '',
      url: 'https://bseindia.com/1.pdf',
    },
    {
      id: '2',
      date: '2026-11-18',
      source: 'NSE Filing',
      category: 'Order / Contract',
      headline: 'Company bags Rs 450 Cr infrastructure order!',
      details: '',
      url: 'https://nseindia.com/1.pdf',
    },
    {
      id: '3',
      date: '2026-11-22',
      source: 'BSE Filing',
      category: 'Results / Board',
      headline: 'Outcome of Board Meeting - Q2 FY27 Results Approved',
      details: '',
      url: 'https://bseindia.com/2.pdf',
    },
  ];

  const deduped = deduplicateFilings(filings, 10);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].date, '2026-11-22');
  assert.equal(deduped[1].date, '2026-11-18');
  assert.equal(deduped[1].source, 'NSE Filing');
});

test('Catalyst AI bullet validator rejects fewer or more than exactly three bullets', () => {
  const valid = [
    { sentiment: 'BULL', topic: 'Order Win', summary: 'A filing disclosed a new order.' },
    { sentiment: 'BEAR', topic: 'Regulatory Risk', summary: 'A filing disclosed a penalty.' },
    { sentiment: 'NEUTRAL', topic: 'Board Meeting', summary: 'A routine meeting was scheduled.' },
  ];
  assert.equal(normalizeCatalystSentimentBullets(valid).length, 3);
  assert.throws(() => normalizeCatalystSentimentBullets(valid.slice(0, 2)), /exactly 3/);
  assert.throws(() => normalizeCatalystSentimentBullets([...valid, valid[2]]), /exactly 3/);
});

test('getCatalystNewsWithAiSummary returns 3-bullet Bull/Bear/Neutral sentiment list with corporate filings', async () => {
  const result = await getCatalystNewsWithAiSummary(
    {
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services Ltd',
      xbrlFilings: [
        {
          symbol: 'TCS',
          financialPeriodEnd: '2026-09-30',
          publicationDate: '2026-10-12',
          publicationDateStatus: 'ON_TIME',
          filingDescription: 'Audited Standalone & Consolidated Financial Results',
          officialFilingUrl: 'https://nsearchives.nseindia.com/tcs.xml',
          officialSource: 'NSE',
          retrievedAtUtc: '2026-10-12T10:00:00Z',
        },
      ],
    },
    {
      fetchBseFilings: async () => [
        {
          id: 'bse-1',
          date: '2026-11-20',
          source: 'BSE Filing',
          category: 'Order / Contract',
          headline: 'TCS signs multi-year European banking modernization deal',
          details: 'Multi-year digital transformation contract',
          url: 'https://bseindia.com/deal.pdf',
        },
        {
          id: 'bse-2',
          date: '2026-11-19',
          source: 'BSE Filing',
          category: 'Regulatory Filing',
          headline: 'Receipt of GST demand notice of Rs 12 Cr under appeal',
          details: 'Tax order contested before appellate authority',
          url: 'https://bseindia.com/gst.pdf',
        },
      ],
      fetchNseFilings: async () => [],
      generateSummary: async ({ filings }) => {
        assert.equal(filings.length, 3);
        return {
          overallSentiment: 'BULL',
          model: 'gemini-4-hydrogen',
          sentimentBullets: [
            {
              sentiment: 'BULL',
              topic: 'European Banking Deal',
              summary: 'Nov 20 filing highlights a new multi-year European banking transformation contract.',
            },
            {
              sentiment: 'BEAR',
              topic: 'GST Demand Notice',
              summary: 'Nov 19 disclosure flags a Rs 12 Cr tax demand currently under appellate contest.',
            },
            {
              sentiment: 'NEUTRAL',
              topic: 'Quarterly XBRL Filing',
              summary: 'Oct 12 on-time consolidated results filing for period ended Sep 2026.',
            },
          ],
        };
      },
    }
  );

  assert.equal(result.symbol, 'TCS');
  assert.equal(result.filings.length, 3);
  assert.equal(result.overallSentiment, 'BULL');
  assert.equal(result.sentimentBullets.length, 3);
  assert.deepEqual(
    result.sentimentBullets.map((b) => b.sentiment),
    ['BULL', 'BEAR', 'NEUTRAL']
  );
  assert.equal(result.aiError, null);
  assert.equal(result.coverageComplete, true);
  assert.deepEqual(result.sourceStatuses.map((source) => source.status), ['SUCCESS_WITH_ITEMS', 'SUCCESS_EMPTY']);
});

test('getCatalystNewsWithAiSummary preserves fetched filings and exposes explicit aiError if Gemini fails', async () => {
  const result = await getCatalystNewsWithAiSummary(
    { symbol: 'INFY', companyName: 'Infosys Ltd' },
    {
      fetchBseFilings: async () => [
        {
          id: 'bse-infy-1',
          date: '2026-11-21',
          source: 'BSE Filing',
          category: 'Corporate Action',
          headline: 'Intimation of Record Date for Interim Dividend',
          details: '',
          url: 'https://bseindia.com/infy.pdf',
        },
      ],
      fetchNseFilings: async () => [],
      generateSummary: async () => {
        throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
      },
    }
  );

  assert.equal(result.filings.length, 1);
  assert.equal(result.sentimentBullets.length, 0);
  assert.equal(result.coverageComplete, true);
  assert.match(result.aiError ?? '', /GEMINI_API_KEY/);
});

test('Catalyst News exposes provider failures instead of presenting an empty feed as complete', async () => {
  let aiCalled = false;
  const result = await getCatalystNewsWithAiSummary(
    { symbol: 'OUTAGE', companyName: 'Outage Company' },
    {
      fetchBseFilings: async () => ({
        items: [],
        status: 'FAILED',
        error: 'BSE gateway timeout',
      }),
      fetchNseFilings: async () => ({
        items: [],
        status: 'SUCCESS_EMPTY',
      }),
      generateSummary: async () => {
        aiCalled = true;
        throw new Error('AI should not run without filings.');
      },
    }
  );
  assert.equal(aiCalled, false);
  assert.equal(result.filings.length, 0);
  assert.equal(result.coverageComplete, false);
  assert.deepEqual(
    result.sourceStatuses.map((source) => [source.provider, source.status]),
    [['BSE', 'FAILED'], ['NSE', 'SUCCESS_EMPTY']]
  );
  assert.match(result.sourceStatuses[0].error ?? '', /BSE gateway timeout/);
});

test('buildStableNewsItemId and ensureUniqueNewsItemIds prevent duplicate gn-/bse- React keys', () => {
  const gnId1 = buildStableNewsItemId('gn', [
    'Economic Times',
    '2026-11-13T10:00:00Z',
    'Jagran Prakashan Q2 profit rises 18% YoY',
    'https://example.com/1',
  ]);
  const gnId2 = buildStableNewsItemId('gn', [
    'Business Standard',
    '2026-11-13T11:00:00Z',
    'Jagran Prakashan board approves interim dividend',
    'https://example.com/2',
  ]);
  assert.notEqual(gnId1, gnId2);

  const bseId1 = buildStableNewsItemId('bse', [
    '2026-11-13',
    'Outcome of Board Meeting',
    'https://bseindia.com/a.pdf',
  ]);
  const bseId2 = buildStableNewsItemId('bse', [
    '2026-11-13',
    'Press Release - Q2 Financial Results',
    'https://bseindia.com/b.pdf',
  ]);
  assert.notEqual(bseId1, bseId2);

  // Also ensure legacy cached duplicate IDs are disambiguated
  const legacyItems: StockLiveNewsItem[] = [
    {
      id: 'gn-SmFncmFuIFByYW',
      headline: 'Jagran Prakashan Q2 profit rises 18% YoY',
      source: 'ET',
      publishedAt: '2026-11-13T10:00:00Z',
      dateIso: '2026-11-13',
      url: 'https://example.com/1',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: 'gn-SmFncmFuIFByYW',
      headline: 'Jagran Prakashan board approves interim dividend',
      source: 'BS',
      publishedAt: '2026-11-13T11:00:00Z',
      dateIso: '2026-11-13',
      url: 'https://example.com/2',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: 'bse-MjAyNi0xMS0xMy',
      headline: 'Outcome of Board Meeting',
      source: 'BSE Corporate Announcement',
      publishedAt: '2026-11-13',
      dateIso: '2026-11-13',
      url: 'https://bseindia.com/a.pdf',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
    },
    {
      id: 'bse-MjAyNi0xMS0xMy',
      headline: 'Press Release',
      source: 'BSE Corporate Announcement',
      publishedAt: '2026-11-13',
      dateIso: '2026-11-13',
      url: 'https://bseindia.com/b.pdf',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
    },
  ];
  const unique = ensureUniqueNewsItemIds(legacyItems);
  assert.equal(new Set(unique.map((i) => i.id)).size, legacyItems.length);
});

test('negation-aware news classification does not misclassify denials or dismissed notices as negative risk', () => {
  const deniedFraud = assessStockNewsHeadline('Company denies fraud allegations in media report');
  assert.equal(deniedFraud.isRiskAlert, false);
  assert.equal(deniedFraud.negatedRiskCleared, true);
  assert.notEqual(deniedFraud.classification, 'NEGATIVE');
  assert.notEqual(deniedFraud.sentiment, 'NEGATIVE');

  const quashedPenalty = assessStockNewsHeadline('SEBI penalty notice quashed and dismissed by SAT', {
    source: 'BSE Corporate Announcement',
    kind: 'ANNOUNCEMENT',
  });
  assert.equal(quashedPenalty.isRiskAlert, false);
  assert.equal(quashedPenalty.negatedRiskCleared, true);
  assert.equal(quashedPenalty.classification, 'POSITIVE');
  assert.equal(quashedPenalty.verificationStatus, 'OFFICIAL_FILING');

  const cleanChit = classifyNewsHeadline('Audit finds no irregularity or wrongdoing; clean chit given');
  assert.equal(cleanChit.isRiskAlert, false);
  assert.equal(cleanChit.negatedRiskCleared, true);
  assert.notEqual(cleanChit.classification, 'NEGATIVE');

  // Active un-negated risk still triggers risk alert cleanly
  const activePenalty = assessStockNewsHeadline('Company receives SEBI show-cause notice and Rs 5 Cr penalty');
  assert.equal(activePenalty.isRiskAlert, true);
  assert.equal(activePenalty.negatedRiskCleared, false);
  assert.equal(activePenalty.classification, 'NEGATIVE');

  // Mixed positive + active risk clause classifies cleanly as MIXED
  const mixed = classifyNewsHeadline('Q2 profit surges 28%, but tax penalty notice issued');
  assert.equal(mixed.classification, 'MIXED');
  assert.equal(mixed.isRiskAlert, true);

  // Negated positive catalyst becomes NEGATIVE
  const cancelledOrder = classifyNewsHeadline('Rs 250 Cr railway order cancelled by client');
  assert.equal(cancelledOrder.classification, 'NEGATIVE');
  assert.equal(cancelledOrder.sentiment, 'NEGATIVE');

  // Unconfirmed media speculation stays UNVERIFIED
  const rumor = classifyNewsHeadline('Sources say company may acquire European rival', {
    source: 'Google News',
  });
  assert.equal(rumor.verificationStatus, 'UNVERIFIED');
  assert.equal(rumor.classification, 'UNVERIFIED');
});

test('deduplicateStockLiveNewsItems collapses syndicated outlets and keeps official NSE/BSE filings first', () => {
  const items: StockLiveNewsItem[] = [
    {
      id: 'gn-1',
      headline: 'PTI: Acme Corp wins Rs 300 crore railway signaling order - Economic Times',
      source: 'Google News',
      publishedAt: '2026-11-20T12:00:00Z',
      dateIso: '2026-11-20',
      url: 'https://news.google.com/1',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: 'bs-1',
      headline: 'Acme Corp bags Rs 300 Cr railway signaling order',
      source: 'Business Standard',
      publishedAt: '2026-11-20T11:30:00Z',
      dateIso: '2026-11-20',
      url: 'https://business-standard.com/1',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: 'bse-1',
      headline: 'Acme Corp Ltd wins Rs 300 Cr railway signaling order',
      source: 'BSE Corporate Announcement',
      publishedAt: '2026-11-20T09:00:00Z',
      dateIso: '2026-11-20',
      url: 'https://bseindia.com/order.pdf',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
      verificationStatus: 'OFFICIAL_FILING',
    },
    {
      id: 'nse-1',
      headline: 'Acme Corp Limited bags Rs 300 Cr railway signaling order',
      source: 'NSE Filing',
      publishedAt: '2026-11-20T09:05:00Z',
      dateIso: '2026-11-20',
      url: 'https://nseindia.com/order.pdf',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
      verificationStatus: 'OFFICIAL_FILING',
    },
    {
      id: 'bse-2',
      headline: 'Outcome of Board Meeting - Q2 net profit rises 24% YoY',
      source: 'BSE Corporate Announcement',
      publishedAt: '2026-11-19T18:00:00Z',
      dateIso: '2026-11-19',
      url: 'https://bseindia.com/results.pdf',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
    },
  ];

  const deduped = deduplicateStockLiveNewsItems(items, 10);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].source, 'NSE Filing');
  assert.ok(deduped[0].deduplicatedSources?.includes('Google News'));
  assert.ok(deduped[0].deduplicatedSources?.includes('Business Standard'));
  assert.ok(deduped[0].deduplicatedSources?.includes('BSE Corporate Announcement'));
  assert.equal(deduped[1].id, 'bse-2');
});

test('macro headline classifier respects negations like no rate hike and avoids recession', () => {
  const relief = classifyMacroHeadline(
    'RBI keeps repo steady, signals no rate hike and avoids recession risk'
  );
  assert.notEqual(relief.sentiment, 'NEGATIVE');

  const hike = classifyMacroHeadline('RBI hikes repo rate by 25 bps to curb inflation');
  assert.equal(hike.sentiment, 'NEGATIVE');

  const macroDedup = deduplicateNewsItems(
    [
      {
        headline: 'RBI keeps repo rate unchanged at 6.5% - Economic Times',
        source: 'Economic Times',
        dateIso: '2026-11-20',
      },
      {
        headline: 'Reuters: RBI keeps repo rate unchanged at 6.5 pct',
        source: 'Google News',
        dateIso: '2026-11-20',
      },
    ],
    { limit: 10 }
  );
  assert.equal(macroDedup.length, 1);
  assert.equal(macroDedup[0].source, 'Economic Times');
});

test('Phase 3: news publication date validation and deduplication rules', () => {
  const today = '2026-12-02';

  // 1. Fresh verified news (within 7 days)
  const fresh = validateAndNormalizeNewsDate('2026-11-28', today);
  assert.equal(fresh.dateStatus, 'VERIFIED');
  assert.equal(fresh.isFresh, true);
  assert.equal(fresh.dateIso, '2026-11-28');
  assert.equal(fresh.publishedAt, '2026-11-28');

  // 2. Old news (>7 days)
  const oldNews = validateAndNormalizeNewsDate('2026-11-10', today);
  assert.equal(oldNews.dateStatus, 'VERIFIED');
  assert.equal(oldNews.isFresh, false);
  assert.equal(oldNews.dateIso, '2026-11-10');

  // 3. Missing date (UNDATED) - never default to current date or fetch timestamp
  const undated = validateAndNormalizeNewsDate('', today);
  assert.equal(undated.dateStatus, 'UNDATED');
  assert.equal(undated.publishedAt, null);
  assert.equal(undated.dateIso, '');
  assert.equal(undated.isFresh, false);

  // 3b. Any future publication date is unverified, even when only 1-2 days ahead.
  const future = validateAndNormalizeNewsDate('2026-12-03', today);
  assert.equal(future.dateStatus, 'UNVERIFIED');
  assert.equal(future.isFresh, false);
  assert.equal(future.ageDays, -1);

  // 4. Invalid / unparseable date (UNVERIFIED)
  const invalid = validateAndNormalizeNewsDate('some-unknown-date', today);
  assert.equal(invalid.dateStatus, 'UNVERIFIED');
  assert.equal(invalid.publishedAt, 'some-unknown-date');
  assert.equal(invalid.dateIso, '');
  assert.equal(invalid.isFresh, false);

  // 5. Duplicate headlines deduplication across sources with official filing preference
  const items: StockLiveNewsItem[] = [
    {
      id: '1',
      headline: 'Company wins Rs 500 Cr order from railways - Economic Times',
      source: 'Google News',
      publishedAt: '2026-12-01',
      dateIso: '2026-12-01',
      url: 'https://example.com/1',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: '2',
      headline: 'Company wins Rs 500 Cr order from railways',
      source: 'Business Standard',
      publishedAt: '2026-12-01',
      dateIso: '2026-12-01',
      url: 'https://example.com/2',
      kind: 'NEWS',
      isRiskAlert: false,
    },
    {
      id: '3',
      headline: 'Company Ltd wins Rs 500 Cr order from railways',
      source: 'BSE Corporate Announcement',
      publishedAt: '2026-12-01',
      dateIso: '2026-12-01',
      url: 'https://example.com/3',
      kind: 'ANNOUNCEMENT',
      isRiskAlert: false,
    },
  ];
  const deduped = deduplicateStockLiveNewsItems(items);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].source, 'BSE Corporate Announcement');
  assert.ok(deduped[0].deduplicatedSources?.includes('Google News'));
  assert.ok(deduped[0].deduplicatedSources?.includes('Business Standard'));
});





test('isRecentWithinDays rejects future dates and invalid calendar dates', () => {
  const referenceDate = '2026-12-04';

  assert.equal(isRecentWithinDays('2026-12-04', 14, referenceDate), true);
  assert.equal(isRecentWithinDays('2026-11-19', 14, referenceDate), false);
  assert.equal(isRecentWithinDays('2026-11-20', 14, referenceDate), true);
  assert.equal(isRecentWithinDays('2026-11-21', 14, referenceDate), true);
  assert.equal(isRecentWithinDays('2026-12-05', 14, referenceDate), false);
  assert.equal(isRecentWithinDays('2026-12-06', 14, referenceDate), false);
  assert.equal(isRecentWithinDays('2026-02-30', 14, referenceDate), false);
  assert.equal(isRecentWithinDays('not-a-date', 14, referenceDate), false);
  assert.equal(isRecentWithinDays('2026-12-01', -1, referenceDate), false);
});


test('deduplicateFilings keeps filing headlines visible while disabling unsafe or spoofed exchange URLs', () => {
  const filings: CorporateFilingHeadline[] = [
    { id: 'unsafe-bse', date: '2026-12-24', source: 'BSE Filing', category: 'Regulatory Filing', headline: 'Company submits regulatory filing', details: '', url: 'https://bseindia.com.evil.test/forged.pdf' },
    { id: 'safe-nse', date: '2026-12-23', source: 'NSE Filing', category: 'Regulatory Filing', headline: 'Company announces board meeting', details: '', url: 'https://www.nseindia.com/official.pdf' },
  ];
  const result = deduplicateFilings(filings, 10);
  assert.equal(result.length, 2);
  assert.equal(result.find((item) => item.id === 'unsafe-bse')?.url, '');
  assert.equal(result.find((item) => item.id === 'unsafe-bse')?.headline, filings[0].headline);
  assert.equal(result.find((item) => item.id === 'safe-nse')?.url, 'https://www.nseindia.com/official.pdf');
});


test('Catalyst News retains more than twelve unique XBRL filings in its full filing list', async () => {
  const xbrlFilings = Array.from({ length: 20 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, 1 + index * 3)).toISOString().slice(0, 10);
    return { symbol: 'INFY', financialPeriodEnd: date, publicationDate: date, publicationDateStatus: 'ON_TIME' as const,
      filingDescription: `Distinct quarterly disclosure number ${index}`, officialFilingUrl: `https://nsearchives.nseindia.com/filings/infy-${index}.xml`,
      officialSource: 'NSE' as const, retrievedAtUtc: '2026-12-26T10:00:00Z' };
  });
  const result = await getCatalystNewsWithAiSummary({ symbol: 'INFY', companyName: 'Infosys Ltd', xbrlFilings }, {
    fetchBseFilings: async () => [], fetchNseFilings: async () => [],
    generateSummary: async ({ filings }) => {
      assert.equal(filings.length, 20);
      return { overallSentiment: 'NEUTRAL', model: 'test-model', sentimentBullets: [
        { sentiment: 'NEUTRAL', topic: 'Quarterly filing', summary: 'Filing one.' },
        { sentiment: 'NEUTRAL', topic: 'Quarterly filing', summary: 'Filing two.' },
        { sentiment: 'NEUTRAL', topic: 'Quarterly filing', summary: 'Filing three.' },
      ] };
    },
  });
  assert.equal(result.filings.length, 20);
});
