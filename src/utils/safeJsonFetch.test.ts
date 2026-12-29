import assert from 'node:assert/strict';
import test, { describe, it } from 'node:test';
import {
  isHtmlPayloadText,
  overviewRateLimitDelay,
  parseJsonResponseSafe,
  parseOptionalJsonSafe,
  isValidBrainBriefResponse,
  isValidPatternMemorySummaryResponse,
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

it('overview throttling respects both Retry-After formats and backs off when the header is missing', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const limited = (hint: string) => new Response(null, { status: 429, headers: { 'Retry-After': hint } });
  assert.equal(overviewRateLimitDelay(limited('90'), 0, now), 90_000);
  assert.equal(overviewRateLimitDelay(limited('Tue, 22 Dec 2026 10:02:00 GMT'), 0, now), 120_000);
  assert.equal(overviewRateLimitDelay(limited(''), 1, now), 30_000);
  assert.equal(overviewRateLimitDelay(limited('invalid'), 10, now), 120_000);
  assert.equal(overviewRateLimitDelay(new Response(null, { status: 503 }), 0, now), null);
});

it('retries a warming scanner read, but returns unrelated 503 errors immediately', async t => {
  const { fetchScannerRead } = await import('./safeJsonFetch.ts');
  const replies = [
    Response.json({ warmingUp: true }, { status: 503 }),
    Response.json({ total: 3 }),
    Response.json({ error: 'Unavailable' }, { status: 503 }),
  ];
  const read = t.mock.method(globalThis, 'fetch', async () => replies.shift()!);
  assert.equal((await (await fetchScannerRead('/api/screener')).json()).total, 3);
  assert.equal((await fetchScannerRead('/api/screener')).status, 503);
  assert.equal(read.mock.callCount(), 3);
});

test('Brain Brief and Pattern Memory response validators reject malformed nested payloads', () => {
  assert.equal(isValidBrainBriefResponse({}), false);
  assert.equal(isValidBrainBriefResponse({ departments: [] }), false);
  assert.equal(isValidBrainBriefResponse({ departments: { radarLogbookDesk: [] } }), false);
  assert.equal(isValidBrainBriefResponse({ departments: {} }), false);
  const validBrief = { lastProcessedSessionDate: null, lastUpdatedUtc: '', marketRegime: 'UNAVAILABLE', executiveBrief: 'No brief', synthesisMode: 'DETERMINISTIC_FALLBACK', telegramDigestSent: false, lastTelegramDigestSessionDate: null, anomalies: [], departments: { radarLogbookDesk: null, institutionalDesk: null, volatilityBreakoutDesk: null, sectorWatchDesk: null } };
  assert.equal(isValidBrainBriefResponse(validBrief), true);
  const validForecastContext = {
    schemaVersion: 1,
    status: 'AVAILABLE',
    generatedAtUtc: '2026-12-29T10:00:00.000Z',
    asOfCutoffUtc: '2026-12-29T10:00:00.000Z',
    requestedSymbols: ['INFY'],
    forecasts: [{
      forecastId: 'forecast-1', symbol: 'INFY', horizon: 1, target: 'CLOSE_ABOVE_BASELINE',
      probabilityPct: 62, confidenceInterval95Pct: { lowerPct: 45, upperPct: 75 },
      effectiveSampleSize: 42, sampleCount: 80, distinctSymbolCount: 24,
      sampleQuality: 'PROVISIONAL', modelId: 'analogue', modelVersion: '1',
      issuedAtUtc: '2026-12-29T09:00:00.000Z', asOfSessionDate: '2026-12-29',
      trainingDataCutoffDate: '2026-12-29', trainingDatasetHash: 'hash',
      lifecycle: 'ISSUED', resolvedOutcome: null, resolvedAtUtc: null, exitSessionDate: null,
      evidenceRefs: [], limitations: [], counterEvidence: [], invalidationConditions: [],
    }],
    calibration: [{
      horizon: 1, modelId: 'analogue', modelVersion: '1', resolvedCount: 40,
      independentResolvedCount: 36, overlappingForecastCount: 4, distinctSymbolCount: 20,
      brierScore: 0.2, expectedCalibrationErrorPct: 8.5, sampleQuality: 'PROVISIONAL',
      overlappingWindowCorrelationWarning: true,
      bins: [{ binStartPct: 0, binEndPct: 10, forecastCount: 5, distinctSymbolCount: 5, meanPredictedPct: 5, observedPositiveRatePct: 10, observedPositiveRate95Pct: { lowerPct: 0, upperPct: 40 } }],
    }],
    truncated: false,
    limitations: [],
  };
  assert.equal(isValidBrainBriefResponse({ ...validBrief, forecastContext: validForecastContext }), true);
  assert.equal(isValidBrainBriefResponse({ ...validBrief, forecastContext: { ...validForecastContext, forecasts: [{ ...validForecastContext.forecasts[0], probabilityPct: 120 }] } }), false);
  assert.equal(isValidBrainBriefResponse({ ...validBrief, forecastContext: { ...validForecastContext, calibration: [{ ...validForecastContext.calibration[0], bins: [{ ...validForecastContext.calibration[0].bins[0], binStartPct: -1 }] }] } }), false);
  assert.equal(isValidPatternMemorySummaryResponse({}), false);
  assert.equal(isValidPatternMemorySummaryResponse({ clusters: {}, byHorizon: {} }), false);
  assert.equal(isValidPatternMemorySummaryResponse({ clusters: [{}], byHorizon: { 'T+5': {}, 'T+10': {}, 'T+21': {} } }), false);
  const validHorizon = { n: 0, uniqueSymbolCount: 0, winRatePct: null, slHitRatePct: null, avgReturnPct: null, sampleFlag: 'LOW_SAMPLE' };
  const validPattern = { readOnly: true, shadowOnly: true, autoBoostBlocked: true, neverAutoPromote: true, capPct: 50, horizonFilter: 'ALL', totalEntries: 0, filteredEntries: 0, lastUpdatedUtc: null, recentEntries: [], byHorizon: { 'T+5': validHorizon, 'T+10': validHorizon, 'T+21': validHorizon }, clusters: [] };
  assert.equal(isValidPatternMemorySummaryResponse(validPattern), true);
});