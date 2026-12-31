import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BseCorporateAnnouncementFetchResult,
} from './catalystFetcher.ts';
import {
  fetchStockNews,
  getSharedIndianFinancialRss,
  STOCK_NEWS_COVERAGE_VERSION,
  isStockNewsCacheCoolingDown,
  isStockNewsCacheCurrent,
  resetStockNewsFetcherCachesForTests,
  GOOGLE_NEWS_FALLBACK_MAX_AGE_DAYS,
  isEvergreenStockPageHeadline,
  isGoogleNewsFallbackItemEligible,
  type EthosIndiaNewsResult,
  type GoogleNewsFetchResult,
  type SharedRssFetchResult,
  type SharedRssParseUrl,
} from './stockNewsFetcher.ts';
import type { StockLiveNewsItem, StockNewsProviderStatus } from '../src/types/trading.ts';
import { areHeadlinesDuplicate } from './newsIntelligence.ts';

const fixedNow = new Date('2026-12-26T12:00:00.000Z');
const fetchedAtUtc = fixedNow.toISOString();

function makeWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'stock-news-fetch-'));
  mkdirSync(join(root, 'data', 'research'), { recursive: true });
  return root;
}

function makeStatus(provider: string, status: StockNewsProviderStatus['status']): StockNewsProviderStatus {
  return { provider, status, itemCount: 0, required: true, fetchedAtUtc };
}

function makeSuccessfulRss(items: SharedRssFetchResult['items'] = []): SharedRssFetchResult {
  return {
    items,
    providerStatuses: [
      makeStatus('Moneycontrol Latest RSS', 'SUCCESS_EMPTY'),
      makeStatus('Moneycontrol Top News RSS', 'SUCCESS_EMPTY'),
      makeStatus('Economic Times RSS', 'SUCCESS_EMPTY'),
      makeStatus('Business Standard RSS', 'SUCCESS_EMPTY'),
    ],
    coverageComplete: true,
    fetchedAtUtc,
  };
}

function makeFailedRss(): SharedRssFetchResult {
  return {
    items: [],
    providerStatuses: [
      makeStatus('Moneycontrol Latest RSS', 'FAILED'),
      makeStatus('Moneycontrol Top News RSS', 'FAILED'),
      makeStatus('Economic Times RSS', 'FAILED'),
      makeStatus('Business Standard RSS', 'FAILED'),
    ],
    coverageComplete: false,
    fetchedAtUtc,
  };
}

function makeBse(status: BseCorporateAnnouncementFetchResult['sourceStatus'] = 'NOT_APPLICABLE'): BseCorporateAnnouncementFetchResult {
  return { scripCode: '', items: [], boardResultDate: '', sourceStatus: status };
}

const ethosSkipped: EthosIndiaNewsResult = { used: false, items: [], status: 'SKIPPED' };
const googleEmpty: GoogleNewsFetchResult = { items: [], status: 'SUCCESS_EMPTY' };

function makeNewsItem(id: string, headline: string, publishedAt = fetchedAtUtc): StockLiveNewsItem {
  return {
    id,
    headline,
    source: 'Google News India',
    publishedAt,
    dateIso: '2026-12-26',
    fetchedAtUtc,
    dateStatus: 'VERIFIED',
    ageDays: 0,
    isFresh: true,
    url: `https://example.com/${id}`,
    kind: 'NEWS',
    isRiskAlert: false,
    classification: 'NEUTRAL',
    verificationStatus: 'SECONDARY_MEDIA',
    negatedRiskCleared: false,
  } as StockLiveNewsItem;
}

test('all failed public RSS providers are not cached as an empty success', async () => {
  resetStockNewsFetcherCachesForTests();
  let calls = 0;
  const parseUrl: SharedRssParseUrl = async () => {
    calls++;
    throw new Error('provider unavailable');
  };

  try {
    const first = await getSharedIndianFinancialRss(parseUrl);
    assert.equal(first.coverageComplete, false);
    assert.equal(first.items.length, 0);
    assert.equal(first.providerStatuses.length, 4);
    assert.ok(first.providerStatuses.every((status) => status.status === 'FAILED'));

    await getSharedIndianFinancialRss(parseUrl);
    assert.equal(calls, 8, 'all-failed result must be retried rather than held for 30 minutes');
  } finally {
    resetStockNewsFetcherCachesForTests();
  }
});

test('a failed provider response is partial, not a complete same-day empty cache', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  let now = new Date(fixedNow);
  let providerCalls = 0;
  const failedDeps = {
    cacheRootDir: root,
    now: () => now,
    fetchBse: async () => {
      providerCalls++;
      return makeBse('FAILED');
    },
    fetchSharedRss: async () => {
      providerCalls++;
      return makeFailedRss();
    },
    fetchEthos: async () => ethosSkipped,
    fetchGoogleNews: async () => {
      providerCalls++;
      return { items: [], status: 'FAILED' } as GoogleNewsFetchResult;
    },
  };

  try {
    const first = await fetchStockNews('RELIANCE', 'Reliance Industries Ltd', false, failedDeps);
    assert.equal(first.coverageComplete, false);
    assert.equal(first.items.length, 0);
    assert.equal(first.providerUsed, 'No matching headlines from available sources');
    assert.equal(isStockNewsCacheCurrent(first, first.cacheDateIst), false);
    assert.equal(isStockNewsCacheCoolingDown(first, first.cacheDateIst, now), true);

    const second = await fetchStockNews('RELIANCE', 'Reliance Industries Ltd', false, failedDeps);
    assert.equal(second.coverageComplete, false);
    assert.equal(providerCalls, 3, 'partial result is served during retry cooldown');

    now = new Date(now.getTime() + 3 * 60 * 1000);
    const recovered = await fetchStockNews('RELIANCE', 'Reliance Industries Ltd', false, {
      ...failedDeps,
      now: () => now,
      fetchBse: async () => {
        providerCalls++;
        return makeBse('SUCCESS_EMPTY');
      },
      fetchSharedRss: async () => {
        providerCalls++;
        return makeSuccessfulRss();
      },
      fetchGoogleNews: async () => {
        providerCalls++;
        return googleEmpty;
      },
    });
    assert.equal(recovered.coverageComplete, true);
    assert.equal(recovered.items.length, 0);
    assert.equal(isStockNewsCacheCurrent(recovered, recovered.cacheDateIst), true);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('five stale RSS headlines do not suppress the targeted Google News fallback', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  const staleDate = new Date(fixedNow.getTime() - 20 * 24 * 60 * 60 * 1000).toISOString();
  const staleItems = Array.from({ length: 5 }, (_, index) => ({
    title: [
      'Reliance Industries opens a new solar manufacturing plant',
      'Reliance Industries reports quarterly export growth',
      'Reliance Industries announces retail expansion',
      'Reliance Industries signs a long-term gas supply agreement',
      'Reliance Industries launches a telecom network upgrade',
    ][index],
    link: `https://example.com/old-${index}`,
    source: 'Moneycontrol',
    provider: 'Moneycontrol Latest RSS',
    publishedAt: staleDate,
    dateIso: '2026-12-06',
    dateStatus: 'VERIFIED' as const,
    ageDays: 20,
    isFresh: false,
    fetchedAtUtc,
  }));
  let googleCalls = 0;

  try {
    const response = await fetchStockNews('RELIANCE', 'Reliance Industries Ltd', false, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss(staleItems),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => {
        googleCalls++;
        return { items: [makeNewsItem('fresh-google', 'Reliance Industries fresh update')], status: 'SUCCESS_WITH_ITEMS' };
      },
    });
    assert.equal(googleCalls, 1);
    assert.equal(response.coverageComplete, true);
    assert.ok(response.items.some((item) => item.id === 'fresh-google'));
    assert.equal(response.items.length, 6);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('syndicated copies of one recent RSS headline do not suppress Google News fallback', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  const duplicateItems = Array.from({ length: 5 }, (_, index) => ({
    title: 'Reliance Industries announces a new manufacturing expansion',
    link: `https://example.com/syndicated-${index}`,
    source: `Financial Outlet ${index}`,
    provider: `Provider ${index}`,
    publishedAt: fetchedAtUtc,
    dateIso: '2026-12-26',
    dateStatus: 'VERIFIED' as const,
    ageDays: 0,
    isFresh: true,
    fetchedAtUtc,
  }));
  let googleCalls = 0;
  try {
    const response = await fetchStockNews('RELIANCE', 'Reliance Industries Ltd', false, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss(duplicateItems),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => {
        googleCalls += 1;
        return {
          items: [makeNewsItem('fresh-google-unique', 'Reliance Industries fresh analyst update')],
          status: 'SUCCESS_WITH_ITEMS',
        };
      },
    });
    assert.equal(googleCalls, 1, 'five copies of one event count as one unique recent headline');
    assert.ok(response.items.some((item) => item.id === 'fresh-google-unique'));
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent requests for the same symbol share one provider fetch', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  let bseCalls = 0;
  let rssCalls = 0;
  let googleCalls = 0;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 25));

  try {
    const deps = {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => {
        bseCalls++;
        await wait();
        return makeBse('SUCCESS_EMPTY');
      },
      fetchSharedRss: async () => {
        rssCalls++;
        await wait();
        return makeSuccessfulRss();
      },
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => {
        googleCalls++;
        await wait();
        return googleEmpty;
      },
    };
    const [first, second] = await Promise.all([
      fetchStockNews('SBIN', 'State Bank of India', false, deps),
      fetchStockNews('SBIN', 'State Bank of India', false, deps),
    ]);
    assert.deepEqual(first.items, second.items);
    assert.equal(bseCalls, 1);
    assert.equal(rssCalls, 1);
    assert.equal(googleCalls, 1);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('same-day refresh merges previously fetched items instead of dropping them', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();

  try {
    const first = await fetchStockNews('TCS', 'Tata Consultancy Services', false, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss([{
        title: 'Tata Consultancy Services announces new cloud partnership',
        link: 'https://example.com/tcs-one',
        source: 'Economic Times',
        provider: 'Economic Times RSS',
        publishedAt: fetchedAtUtc,
        dateIso: '2026-12-26',
        dateStatus: 'VERIFIED',
        ageDays: 0,
        isFresh: true,
        fetchedAtUtc,
      }]),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    assert.equal(first.items.length, 1);

    const refreshed = await fetchStockNews('TCS', 'Tata Consultancy Services', true, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss([{
        title: 'Tata Consultancy Services expands its data centre investment',
        link: 'https://example.com/tcs-two',
        source: 'Business Standard',
        provider: 'Business Standard RSS',
        publishedAt: fetchedAtUtc,
        dateIso: '2026-12-26',
        dateStatus: 'VERIFIED',
        ageDays: 0,
        isFresh: true,
        fetchedAtUtc,
      }]),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    assert.equal(refreshed.items.length, 2);
    assert.ok(refreshed.items.some((item) => item.url === 'https://example.com/tcs-one'));
    assert.ok(refreshed.items.some((item) => item.url === 'https://example.com/tcs-two'));
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});


test('Divi\'s Laboratories apostrophe spelling is matched from company news feeds', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  const rssItem = {
    title: "Divi's Laboratories announces a new manufacturing update",
    link: 'https://example.com/divislab-2026-12-24',
    source: 'Economic Times',
    provider: 'Economic Times RSS',
    publishedAt: '2026-12-24T09:00:00.000Z',
    dateIso: '2026-12-24',
    dateStatus: 'VERIFIED' as const,
    ageDays: 2,
    isFresh: true,
    fetchedAtUtc,
  };
  try {
    const response = await fetchStockNews('DIVISLAB', "Divi's Laboratories Limited", true, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss([rssItem]),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    assert.equal(response.items.length, 1);
    assert.equal(response.items[0].dateIso, '2026-12-24');
    assert.equal(response.items[0].headline, rssItem.title);
    const economicTimes = response.providerStatuses?.find((item) => item.provider === 'Economic Times RSS');
    assert.equal(economicTimes?.status, 'SUCCESS_WITH_ITEMS');
    assert.equal(economicTimes?.itemCount, 1);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Divis Laboratories spelling without apostrophe is matched to DIVISLAB', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  const rssItem = {
    title: 'Divis Laboratories shares see institutional activity',
    link: 'https://example.com/divislab-no-apostrophe',
    source: 'Moneycontrol',
    provider: 'Moneycontrol Latest RSS',
    publishedAt: '2026-12-24T09:00:00.000Z',
    dateIso: '2026-12-24',
    dateStatus: 'VERIFIED' as const,
    ageDays: 2,
    isFresh: true,
    fetchedAtUtc,
  };
  try {
    const response = await fetchStockNews('DIVISLAB', "Divi's Laboratories Limited", true, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss([rssItem]),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    assert.equal(response.items.length, 1);
    assert.equal(response.items[0].headline, rssItem.title);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('stock news coverage version invalidates same-day caches built before entity matcher fixes', () => {
  assert.equal(STOCK_NEWS_COVERAGE_VERSION, 4);
  assert.equal(
    isStockNewsCacheCurrent({
      cacheDateIst: '2026-12-26',
      coverageVersion: 3,
      coverageComplete: true,
    }, '2026-12-26'),
    false
  );
});

test('headline matcher does not treat a shared long lead-in as proof of the same event', () => {
  const acquisition = 'Reliance Industries announces board approval for a major acquisition of ABC Limited with a cash consideration of 12000 crore';
  const dividend = 'Reliance Industries announces board approval for a major dividend payout to shareholders after record profits';
  assert.equal(areHeadlinesDuplicate(acquisition, dividend, '2026-12-26', '2026-12-26'), false);
});

test('forced stock-news refresh bypasses a normal in-flight request and wins the cache write', async () => {
  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  let releaseNormal!: () => void;
  let markNormalStarted!: () => void;
  const normalGate = new Promise<void>((resolve) => { releaseNormal = resolve; });
  const normalStarted = new Promise<void>((resolve) => { markNormalStarted = resolve; });
  try {
    const normalPromise = fetchStockNews('FORCECO', 'Force Company', false, {
      cacheRootDir: root, now: () => fixedNow,
      fetchBse: async () => { markNormalStarted(); await normalGate; return makeBse('SUCCESS_EMPTY'); },
      fetchSharedRss: async () => makeSuccessfulRss(),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    await normalStarted;
    const forced = await fetchStockNews('FORCECO', 'Force Company', true, {
      cacheRootDir: root, now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss(),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => ({
        items: [makeNewsItem('forced-fresh', 'Force Company announces a new strategic contract')],
        status: 'SUCCESS_WITH_ITEMS',
      }),
    });
    assert.ok(forced.items.some((item) => item.id === 'forced-fresh'));
    releaseNormal();
    await normalPromise;
    const cached = await fetchStockNews('FORCECO', 'Force Company', false, {
      cacheRootDir: root, now: () => fixedNow,
      fetchBse: async () => { throw new Error('fresh cache should skip providers'); },
      fetchSharedRss: async () => makeSuccessfulRss(),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => googleEmpty,
    });
    assert.ok(cached.items.some((item) => item.id === 'forced-fresh'));
  } finally {
    releaseNormal();
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Google News fallback rejects evergreen quote/chart pages and aged items while keeping legitimate recent secondary news (CB-DATA-02)', async () => {
  assert.equal(isEvergreenStockPageHeadline('EDELWEISS Stock Price and Chart — NSE:EDELWEISS'), true);
  assert.equal(isEvergreenStockPageHeadline('Sunil Industries Share Price Today Live NSE'), true);
  assert.equal(isEvergreenStockPageHeadline('ABC Ltd Stock Quote'), true);
  assert.equal(isEvergreenStockPageHeadline('ABC Ltd share price jumps 8% after Q3 profit surge'), false);
  assert.equal(isEvergreenStockPageHeadline('Brigade Hotel mobilises Rs 325 crore from anchor investors'), false);
  assert.equal(isEvergreenStockPageHeadline('ABC Corp', 'https://example.com/stocks/abc/quote'), true);

  assert.equal(isGoogleNewsFallbackItemEligible({
    headline: 'ABC wins Rs 400 crore railway order',
    url: 'https://example.com/news/abc-order',
    dateStatus: 'VERIFIED',
    ageDays: 3,
  }), true);
  assert.equal(isGoogleNewsFallbackItemEligible({
    headline: 'ABC wins Rs 400 crore railway order',
    url: 'https://example.com/news/abc-old-order',
    dateStatus: 'VERIFIED',
    ageDays: GOOGLE_NEWS_FALLBACK_MAX_AGE_DAYS + 1,
  }), false);
  assert.equal(isGoogleNewsFallbackItemEligible({
    headline: 'ABC undated report',
    url: 'https://example.com/news/abc-undated',
    dateStatus: 'UNDATED',
    ageDays: null,
  }), false);
  assert.equal(isGoogleNewsFallbackItemEligible({
    headline: 'ABC Stock Price and Chart — NSE:ABC',
    url: 'https://example.com/news/abc-chart',
    dateStatus: 'VERIFIED',
    ageDays: 0,
  }), false);

  resetStockNewsFetcherCachesForTests();
  const root = makeWorkspace();
  try {
    const response = await fetchStockNews('EDELWEISS', 'Edelweiss Financial Services', true, {
      cacheRootDir: root,
      now: () => fixedNow,
      fetchBse: async () => makeBse('SUCCESS_EMPTY'),
      fetchSharedRss: async () => makeSuccessfulRss(),
      fetchEthos: async () => ethosSkipped,
      fetchGoogleNews: async () => ({
        status: 'SUCCESS_WITH_ITEMS',
        items: [
          makeNewsItem('evergreen', 'EDELWEISS Stock Price and Chart — NSE:EDELWEISS'),
          { ...makeNewsItem('too-old', 'Edelweiss Financial Services Q2 FY20 review'), ageDays: 45, dateIso: '2026-11-11' },
          { ...makeNewsItem('recent-secondary', 'Edelweiss Financial Services share price climbs after debt reduction'), ageDays: 2 },
        ],
      }),
    });
    assert.deepEqual(response.items.map((i) => i.id), ['recent-secondary']);
    const googleStatus = response.providerStatuses?.find((s) => s.provider === 'Google News RSS');
    assert.equal(googleStatus?.itemCount, 1);
  } finally {
    resetStockNewsFetcherCachesForTests();
    rmSync(root, { recursive: true, force: true });
  }
});
