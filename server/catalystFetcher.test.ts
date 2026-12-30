import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchBseCorporateAnnouncements,
  hasCurrentCatalystNewsCoverage,
  mergeCatalystNewsCacheState,
  resolveBseScripCode,
  mergeAndDeduplicateBulkBlockDeals,
} from './catalystFetcher.ts';

test('per-stock BSE announcements fetch every page reported by the exchange row count', async () => {
  const requestedPages: number[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const pageNo = Number(url.searchParams.get('pageno'));
    requestedPages.push(pageNo);
    const start = (pageNo - 1) * 20;
    const rows = Array.from({ length: Math.max(0, Math.min(20, 45 - start)) }, (_, offset) => {
      const index = start + offset;
      return {
        NEWSSUB: `Corporate announcement ${index}`,
        HEADLINE: `BSE filing detail ${index}`,
        DT_TM: '2026-12-24T10:00:00',
        ATTACHMENTNAME: `filing-${index}.pdf`,
      };
    });
    return new Response(JSON.stringify({ Table: rows, Table1: [{ ROWCNT: 45 }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await fetchBseCorporateAnnouncements('INFY', {
    fetchFn,
    scripCode: '500209',
    now: new Date('2026-12-26T12:00:00Z'),
  });

  assert.deepEqual(requestedPages, [1, 2, 3]);
  assert.equal(result.scripCode, '500209');
  assert.equal(result.items.length, 45);
  assert.equal(result.items[0].subject, 'Corporate announcement 0');
  assert.equal(result.items[44].subject, 'Corporate announcement 44');
  assert.equal(result.sourceStatus, 'SUCCESS_WITH_ITEMS');
});


test('legacy six-hour catalyst cache is not reusable until full news coverage has been fetched', () => {
  assert.equal(hasCurrentCatalystNewsCoverage(undefined), false);
  assert.equal(hasCurrentCatalystNewsCoverage({ newsCoverageVersion: 1 }), false);
  assert.equal(hasCurrentCatalystNewsCoverage({ newsCoverageVersion: 2 }), false);
  assert.equal(hasCurrentCatalystNewsCoverage({ newsCoverageVersion: 3 }), true);
});


test('BSE pagination cap reports partial coverage when ROWCNT exceeds the 50-page limit', async () => {
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const pageNo = Number(url.searchParams.get('pageno'));
    const start = (pageNo - 1) * 20;
    const rows = Array.from({ length: 20 }, (_, offset) => {
      const index = start + offset;
      return {
        NEWSSUB: `Corporate announcement ${index}`,
        HEADLINE: `BSE filing detail ${index}`,
        DT_TM: '2026-12-24T10:00:00',
      };
    });
    return new Response(JSON.stringify({
      Table: rows,
      Table1: [{ ROWCNT: 1001 }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const result = await fetchBseCorporateAnnouncements('INFY', {
    fetchFn,
    scripCode: '500209',
    now: new Date('2026-12-26T12:00:00Z'),
  });
  assert.equal(result.items.length, 1000);
  assert.equal(result.sourceStatus, 'PARTIAL');
});

test('Catalyst cache preserves last known-good news when Google, BSE, or NSE sources fail', () => {
  const existingNews = [{
    title: 'Previous verified news',
    url: 'https://example.com/old-news',
    source: 'Google News',
    publishedAtUtc: '2026-12-24T10:00:00Z',
  }] as any;
  const existingAnnouncements = [{
    date: '2026-12-24',
    symbol: 'INFY',
    category: 'GENERAL' as const,
    subject: 'Previous exchange announcement',
    details: '',
    attachmentUrl: 'https://bseindia.com/old.pdf',
    sentiment: 'NEUTRAL' as const,
  }];
  const failed = mergeCatalystNewsCacheState({
    existing: { news7D: existingNews, announcements: existingAnnouncements },
    newsStatus: 'FAILED',
    newsItems: [],
    bseStatus: 'FAILED',
    bseItems: [],
    nseStatus: 'FAILED',
    nseItems: [],
  });
  assert.deepEqual(failed.news7D, existingNews);
  assert.deepEqual(failed.announcements, existingAnnouncements);
  assert.equal(failed.coverageComplete, false);
  assert.equal(failed.newsCoverageVersion, undefined);

  const partial = mergeCatalystNewsCacheState({
    existing: { news7D: existingNews, announcements: existingAnnouncements },
    newsStatus: 'SUCCESS',
    newsItems: [],
    bseStatus: 'PARTIAL',
    bseItems: [{
      date: '2026-12-25',
      symbol: 'INFY',
      category: 'GENERAL' as const,
      subject: 'New partial exchange announcement',
      details: '',
      attachmentUrl: 'https://bseindia.com/new.pdf',
      sentiment: 'NEUTRAL' as const,
    }],
    nseStatus: 'SUCCESS_EMPTY',
    nseItems: [],
  });
  assert.equal(partial.news7D.length, 0, 'a successful empty news fetch may replace old same-window news');
  assert.equal(partial.announcements.length, 2, 'partial source rows merge with prior known-good rows');
  assert.equal(partial.coverageComplete, false);
  assert.equal(partial.newsCoverageVersion, undefined);

  const completeEmpty = mergeCatalystNewsCacheState({
    existing: { news7D: existingNews, announcements: existingAnnouncements },
    newsStatus: 'SUCCESS',
    newsItems: [],
    bseStatus: 'SUCCESS_EMPTY',
    bseItems: [],
    nseStatus: 'SUCCESS_EMPTY',
    nseItems: [],
  });
  assert.equal(completeEmpty.coverageComplete, true);
  assert.equal(completeEmpty.newsCoverageVersion, 3);
  assert.equal(completeEmpty.announcements.length, 0);
});

test('BSE lookup never assigns the first non-exact search result to the requested symbol', async () => {
  const result = await resolveBseScripCode(
    'ZZZ_UNMATCHED_SYMBOL',
    (async () => new Response(
      `<a onclick="liclick('500001','Another Company')">Another Company</a>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    )) as typeof fetch
  );
  assert.deepEqual(result, { scripCode: '', status: 'NOT_FOUND' });
});

test('BSE first-page failure is reported as a source failure, not a successful empty result', async () => {
  const result = await fetchBseCorporateAnnouncements('INFY', {
    fetchFn: (async () => new Response('', { status: 503 })) as typeof fetch,
    scripCode: '500209',
  });
  assert.equal(result.items.length, 0);
  assert.equal(result.sourceStatus, 'FAILED');
});

test('BSE later-page failure preserves fetched rows and reports partial coverage', async () => {
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const pageNo = Number(url.searchParams.get('pageno'));
    if (pageNo === 1) {
      const rows = Array.from({ length: 20 }, (_, index) => ({
        NEWSSUB: `Corporate announcement ${index}`,
        HEADLINE: `BSE filing detail ${index}`,
        DT_TM: '2026-12-24T10:00:00',
      }));
      return new Response(JSON.stringify({ Table: rows, Table1: [{ ROWCNT: 45 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 503 });
  }) as typeof fetch;
  const result = await fetchBseCorporateAnnouncements('INFY', {
    fetchFn,
    scripCode: '500209',
    now: new Date('2026-12-26T12:00:00Z'),
  });
  assert.equal(result.items.length, 20);
  assert.equal(result.sourceStatus, 'PARTIAL');
});


test('BSE symbol lookup with no exact match is explicitly not applicable and does not fetch another company', async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls++;
    return new Response(
      `<a onclick="liclick('500001','Another Company')">Another Company</a>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    );
  }) as typeof fetch;
  const result = await fetchBseCorporateAnnouncements('ZZZ_UNMATCHED_FOR_FEED', { fetchFn });
  assert.equal(calls, 1);
  assert.equal(result.scripCode, '');
  assert.equal(result.items.length, 0);
  assert.equal(result.sourceStatus, 'NOT_APPLICABLE');
});


test('bulk/block verification notes remain stable across repeated normalization passes', () => {
  const input = [{
    date: '2026-12-24',
    dealType: 'BULK',
    symbol: 'ABC',
    clientName: 'UNKNOWN',
    buySell: 'UNVERIFIED',
    quantity: 100000,
    tradePrice: 0,
    valueCr: 0,
    exchange: 'NSE',
    verificationStatus: 'UNVERIFIED',
    verificationNote: 'NSE disclosure unverified: missing participant disclosure.',
  }] as any;
  const once = mergeAndDeduplicateBulkBlockDeals([], input, '2026-12-24');
  const twice = mergeAndDeduplicateBulkBlockDeals(once, [], '2026-12-24');
  const thrice = mergeAndDeduplicateBulkBlockDeals(twice, [], '2026-12-24');
  assert.equal(once.length, 1);
  assert.equal(twice.length, 1);
  assert.equal(thrice.length, 1);
  assert.equal(thrice[0]?.verificationStatus, 'UNVERIFIED');
  assert.equal(thrice[0]?.verificationNote, twice[0]?.verificationNote);
  assert.equal(thrice[0]?.verificationNote, once[0]?.verificationNote);
  assert.ok((thrice[0]?.verificationNote?.length ?? 0) < 200);
});
