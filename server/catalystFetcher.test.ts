import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchBseCorporateAnnouncements, hasCurrentCatalystNewsCoverage } from './catalystFetcher.ts';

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
});


test('legacy six-hour catalyst cache is not reusable until full news coverage has been fetched', () => {
  assert.equal(hasCurrentCatalystNewsCoverage(undefined), false);
  assert.equal(hasCurrentCatalystNewsCoverage({ newsCoverageVersion: 1 }), false);
  assert.equal(hasCurrentCatalystNewsCoverage({ newsCoverageVersion: 2 }), true);
});
