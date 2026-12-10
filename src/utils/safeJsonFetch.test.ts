import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isHtmlPayloadText,
  parseJsonResponseSafe,
  parseOptionalJsonSafe,
} from './safeJsonFetch.ts';

describe('safeJsonFetch', () => {
  it('detects HTML payloads regardless of capitalization or content-type', () => {
    assert.equal(isHtmlPayloadText('<!doctype html><html><body>hi</body></html>'), true);
    assert.equal(isHtmlPayloadText('  <!DOCTYPE HTML><html></html>'), true);
    assert.equal(isHtmlPayloadText('<html><head></head></html>'), true);
    assert.equal(isHtmlPayloadText('{"ok":true}', 'text/html; charset=utf-8'), true);
    assert.equal(isHtmlPayloadText('{"ok":true}', 'application/json'), false);
  });

  it('rejects HTTP 200 HTML fallback pages with a clear error instead of raw SyntaxError', async () => {
    const res = new Response('<!doctype html><html><title>SPA</title></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    Object.defineProperty(res, 'url', { value: 'https://preview.example/api/scanner/status' });

    await assert.rejects(
      () => parseJsonResponseSafe(res),
      (err: Error) => {
        assert.equal(err.name, 'Error');
        assert.match(err.message, /HTML page instead of JSON/i);
        assert.match(err.message, /HTTP 200/);
        assert.match(err.message, /content-type: text\/html; charset=utf-8/i);
        assert.match(err.message, /https:\/\/preview\.example\/api\/scanner\/status/);
        return true;
      }
    );
  });

  it('rejects HTML even if upstream mislabels content-type as application/json', async () => {
    const res = new Response('<!doctype html><html><body>WAF block</body></html>', {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });

    await assert.rejects(
      () => parseJsonResponseSafe(res),
      (err: Error) => {
        assert.match(err.message, /HTML page instead of JSON \(HTTP 502(?:,|\))/i);
        assert.match(err.message, /content-type: application\/json/i);
        return true;
      }
    );
  });

  it('surfaces structured API error messages for non-OK JSON responses', async () => {
    const res = new Response(JSON.stringify({ error: 'Symbol TCS is not in Tier 1–3' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });

    await assert.rejects(
      () => parseJsonResponseSafe(res),
      /Symbol TCS is not in Tier 1–3/
    );
  });

  it('handles empty bodies cleanly and parses valid JSON', async () => {
    const emptyOk = new Response('', { status: 200 });
    assert.deepEqual(await parseJsonResponseSafe(emptyOk), {});

    const emptyErr = new Response('   ', { status: 500 });
    await assert.rejects(() => parseJsonResponseSafe(emptyErr), /^Error: HTTP 500$|HTTP 500/);

    const valid = new Response(JSON.stringify({ saved: true, totalSavedCount: 42 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    assert.deepEqual(await parseJsonResponseSafe(valid), { saved: true, totalSavedCount: 42 });
  });

  it('parseOptionalJsonSafe returns null on HTML or non-OK responses and data on valid JSON', async () => {
    const htmlRes = new Response('<!doctype html><html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    assert.equal(await parseOptionalJsonSafe(htmlRes), null);

    const errRes = new Response(JSON.stringify({ error: 'nope' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(await parseOptionalJsonSafe(errRes), null);

    const okRes = new Response(JSON.stringify({ running: false, total: 10 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    assert.deepEqual(await parseOptionalJsonSafe(okRes), { running: false, total: 10 });
  });
});
