import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import type { ApiResponse, CompanyData } from 'screener-india';
import { createExpressApp } from '../server.ts';
import { fetchBseOfficialData, fetchScreenerSchedule } from './indianFundamentals.ts';
import {
  looksLikeHtmlPayload,
  normalizeUpstreamJsonError,
  parseJsonResponseSafe,
} from './safeHttpJson.ts';
import { IndianStockDataService } from './services/indianStockDataService.ts';

function makeValidScreenerCompanyResponse(symbol: string): ApiResponse<CompanyData> {
  return {
    status: 'success',
    url: `https://www.screener.in/company/${symbol}/consolidated/`,
    mode: 'consolidated',
    fetchedAt: new Date().toISOString(),
    data: {
      companyName: `${symbol} Ltd`,
      topRatios: [
        { name: 'Market Cap', value: '₹ 1,00,000 Cr.' },
        { name: 'Current Price', value: '₹ 3,500' },
        { name: 'Stock P/E', value: '28.5' },
        { name: 'ROE', value: '24.0%' },
        { name: 'ROCE', value: '30.0%' },
      ],
      pros: [],
      cons: [],
      quarters: {
        headers: ['Mar 2025', 'Mar 2026'],
        rows: [
          { label: 'Sales +', values: ['1000', '1200'] },
          { label: 'Net Profit +', values: ['150', '195'] },
          { label: 'EPS in Rs', values: ['10.0', '13.0'] },
        ],
      },
      profitLoss: {
        headers: ['Mar 2025', 'Mar 2026'],
        rows: [
          { label: 'Sales +', values: ['4000', '4800'] },
          { label: 'Operating Profit', values: ['900', '1100'] },
          { label: 'Interest', values: ['20', '20'] },
          { label: 'Net Profit +', values: ['600', '780'] },
        ],
      },
      balanceSheet: {
        headers: ['Mar 2025', 'Mar 2026'],
        rows: [
          { label: 'Equity Capital', values: ['100', '100'] },
          { label: 'Reserves', values: ['2000', '2500'] },
          { label: 'Borrowings', values: ['100', '100'] },
        ],
      },
      cashFlow: {
        headers: ['Mar 2025', 'Mar 2026'],
        rows: [{ label: 'Cash from Operating Activity +', values: ['700', '850'] }],
      },
      ratios: {
        headers: ['Mar 2025', 'Mar 2026'],
        rows: [],
      },
      shareholding: {
        headers: ['Mar 2026'],
        rows: [{ label: 'Promoters +', values: ['72.0%'] }],
      },
    },
  } as unknown as ApiResponse<CompanyData>;
}

describe('Backend safeHttpJson & HTML-instead-of-JSON upstream guards', () => {
  it('detects HTML responses even when status is 200 and content-type claims JSON', async () => {
    assert.equal(looksLikeHtmlPayload('<!doctype html><html><body>Wait</body></html>'), true);
    assert.equal(looksLikeHtmlPayload('{"a":1}', 'text/html'), true);
    assert.equal(looksLikeHtmlPayload('{"a":1}', 'application/json'), false);

    const htmlRes = new Response('<!doctype html><html><title>Blocked</title></html>', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const parsed = await parseJsonResponseSafe(htmlRes, 'Screener.in');
    assert.equal(parsed.ok, false);
    assert.equal(parsed.isHtml, true);
    assert.equal(parsed.data, null);
    assert.match(parsed.error || '', /Screener\.in returned HTML instead of JSON/i);
  });

  it('normalizes raw Unexpected token < SyntaxErrors cleanly', () => {
    const rawErr = new SyntaxError(`Unexpected token '<', "<!doctype "... is not valid JSON`);
    assert.equal(
      normalizeUpstreamJsonError(rawErr, 'Screener.in'),
      'Screener.in returned HTML/non-JSON instead of JSON'
    );
  });

  it('fetchScreenerSchedule returns null gracefully when Screener returns <!doctype html>', async () => {
    const htmlFetch: typeof fetch = async () =>
      new Response('<!doctype html><html><body>Rate limited</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });

    const schedule = await fetchScreenerSchedule('12345', 'Borrowings', 'balance-sheet', true, {
      fetchImpl: htmlFetch,
    });
    assert.equal(schedule, null);
  });

  it('fetchBseOfficialData handles HTML payloads without throwing SyntaxError and preserves valid endpoints', async () => {
    const partialHtmlFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('TabResults_New')) {
        return new Response(
          JSON.stringify({
            col2: 'Mar-26',
            col3: 'Mar-25',
            Consolidate: 'Consolidated',
            resultinCr: [{ title: 'EPS', v1: '14.50', v2: '11.20' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // StockTrading & Corpforthresults return HTML maintenance pages
      return new Response('<!doctype html><html><body>BSE Maintenance</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    const data = await fetchBseOfficialData('TCS', '532540', {
      scripCode: '532540',
      fetchImpl: partialHtmlFetch,
    });
    assert.ok(data);
    assert.equal(data.hasFilingEvidence, true);
    assert.equal(data.epsCurr, 14.5);
    assert.equal(data.epsPrev, 11.2);
    assert.equal(data.basis, 'CONSOLIDATED');
  });

  it('IndianStockDataService normalizes upstream HTML SyntaxErrors and serves stale cache when available', async () => {
    let shouldFailWithHtml = false;
    const svc = new IndianStockDataService({
      fundamentalsTtlMs: 5,
      screenerClient: {
        async getCompany(symbol: string) {
          if (shouldFailWithHtml) {
            throw new SyntaxError(`Unexpected token '<', "<!doctype "... is not valid JSON`);
          }
          return makeValidScreenerCompanyResponse(symbol);
        },
      },
      nseClient: {
        async quote() {
          throw new SyntaxError(`Unexpected token '<', "<!doctype "... is not valid JSON`);
        },
        async equityQuote() {
          throw new SyntaxError(`Unexpected token '<', "<!doctype "... is not valid JSON`);
        },
        async fetch_equity_historical_data() {
          throw new SyntaxError(`Unexpected token '<', "<!doctype "... is not valid JSON`);
        },
      },
      bseClient: {
        async getScripCode() {
          return '';
        },
        async quote() {
          throw new Error('BSE unavailable');
        },
      },
    });

    // Uncached HTML SyntaxError fails gracefully with clean message
    shouldFailWithHtml = true;
    const uncachedRes = await svc.getFundamentals('INFY', { forceRefresh: true });
    assert.equal(uncachedRes.ok, false);
    assert.equal(uncachedRes.error, 'Screener.in returned HTML/non-JSON instead of JSON');

    // Warm cache, then simulate upstream HTML failure -> serves stale fallback with clean warning
    shouldFailWithHtml = false;
    const warmed = await svc.getFundamentals('TCS', { forceRefresh: true });
    assert.equal(warmed.ok, true);

    shouldFailWithHtml = true;
    const staleRes = await svc.getFundamentals('TCS', { forceRefresh: true });
    assert.equal(staleRes.ok, true);
    assert.equal(staleRes.cacheMeta.staleFallback, true);
    assert.ok(
      staleRes.warnings.some((w) => w.includes('Screener.in returned HTML/non-JSON instead of JSON'))
    );

    const quoteRes = await svc.getLiveQuote('TCS', { exchange: 'NSE', forceRefresh: true });
    assert.equal(quoteRes.ok, false);
    assert.match(quoteRes.error || '', /NSE India returned HTML\/non-JSON instead of JSON/);
  });
});

describe('Express /api routes always return JSON and never leak SPA <!doctype html>', () => {
  it('returns application/json for unmatched /api/* routes, malformed JSON bodies, auth 401, and health routes', async () => {
    const app = await createExpressApp({ skipPipelineWarmup: true, serveFrontend: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      // 1. Unknown /api/fundamentals route -> 404 JSON, never <!doctype html>
      const missingGet = await fetch(`${base}/api/fundamentals/does-not-exist`);
      assert.equal(missingGet.status, 404);
      assert.match(missingGet.headers.get('content-type') || '', /application\/json/i);
      const missingGetJson = (await missingGet.json()) as { error?: string };
      assert.match(missingGetJson.error || '', /API route not found/i);

      const missingPost = await fetch(`${base}/api/fundamentals/does-not-exist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: 'TCS' }),
      });
      assert.equal(missingPost.status, 404);
      assert.match(missingPost.headers.get('content-type') || '', /application\/json/i);

      // 2. Malformed JSON request body -> 400 JSON, never Express HTML error page
      const badJsonRes = await fetch(`${base}/api/fundamentals/save-to-cache`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJsonRes.status, 400);
      assert.match(badJsonRes.headers.get('content-type') || '', /application\/json/i);
      const badJsonBody = (await badJsonRes.json()) as { error?: string };
      assert.match(badJsonBody.error || '', /Invalid JSON/i);

      // 3. Unauthenticated save-to-cache -> 401 JSON
      const unauthSave = await fetch(`${base}/api/fundamentals/save-to-cache`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: 'TCS' }),
      });
      assert.equal(unauthSave.status, 401);
      assert.match(unauthSave.headers.get('content-type') || '', /application\/json/i);

      // 4. Collection status & service health -> 200 JSON
      const statusRes = await fetch(`${base}/api/fundamentals/collect-status`);
      assert.equal(statusRes.status, 200);
      assert.match(statusRes.headers.get('content-type') || '', /application\/json/i);

      const healthRes = await fetch(`${base}/api/fundamentals/service-health`);
      assert.equal(healthRes.status, 200);
      assert.match(healthRes.headers.get('content-type') || '', /application\/json/i);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
