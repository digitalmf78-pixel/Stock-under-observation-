import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createExpressApp } from '../server.ts';
import { nsePipeline } from './nsePipeline.ts';
import type { ScreenerRow } from '../src/types/trading.ts';

function makeMockRow(idx: number): ScreenerRow {
  const sym = `TEST${String(idx).padStart(4, '0')}`;
  return {
    symbol: sym,
    companyName: `${sym} Industries Ltd`,
    series: 'EQ',
    latestDate: '2026-12-21',
    closePrice: 500 + idx,
    prevClose: 495 + idx,
    changePct: 1.01,
    volume: 120_000,
    turnoverCr: 12.5,
    avgTurnover20DCr: 11.2,
    delivQty: 72_000,
    delivPer: 60,
    avgDeliv5D: 58,
    delivQtyRatio: 1.25,
    delivValueCr: 7.5,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'A+B',
    rolling5dGt60Count: 4,
    dailyGt60Count: 15,
    valid30dSessions: 25,
    consecutiveStreak: 3,
    totalQualifyingSessions: 12,
    firstStreakDate: '2026-12-08',
    rvol: 1.75,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 1,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 10,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['NSE XBRL'],
    latestFilingDate: '2026-12-10',
    lastUpdatedUtc: '2026-12-21T12:30:00Z',
    providerSector: 'Industrials',
    isIpo: false,
    listingDate: '2018-01-01',
    sessionsCount: 30,
    sma20: 480,
    ema21: 485,
    ema44: 460,
    aboveSma20: true,
    aboveEma21: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 100_000_000_000,
    marketCapCr: 10_000,
    marketCapCategory: 'MID_CAP',
    rsi14: 61,
    atr14: 12,
    atrPct: 2.4,
    suggestedStopLoss: 470,
    suggestedStopPct: 6,
    distFrom35dHighPct: -1.5,
    upDownVolRatio10d: 1.5,
    swingTier: 'TIER_1_READY',
    clv: 0.8,
    xbrlFilingCount: 4,
    latestSignalSetup: null,
    latestV8Score: null,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: 'CONFIRMED_SUPPORT',
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
  };
}

test('GET /api/screener streams multi-chunk JSON, NDJSON, and slim projections without NaN pagination', async () => {
  const mockRows = Array.from({ length: 150 }, (_, i) => makeMockRow(i));
  const origPrepare = nsePipeline.prepareScreenerQuery.bind(nsePipeline);
  const origProject = nsePipeline.projectScreenerRow.bind(nsePipeline);
  const origAudit = nsePipeline.getCachedBhavcopyAudit.bind(nsePipeline);

  const stubLookup = {
    sectorMetaByKey: new Map(),
    catalystBySymbol: new Map(),
    sympathySymbols: new Set<string>(),
  };

  (nsePipeline as unknown as Record<string, unknown>).prepareScreenerQuery = (params: {
    limit?: number;
    offset?: number;
  }) => {
    const offset =
      typeof params.offset === 'number' && Number.isFinite(params.offset)
        ? Math.max(0, Math.floor(params.offset))
        : 0;
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.min(5000, Math.max(1, Math.floor(params.limit)))
        : 50;
    return {
      total: mockRows.length,
      rowsWindow: mockRows.slice(offset, offset + limit),
      offset,
      limit,
      latestDate: '2026-12-21',
      rotationLookup: stubLookup,
    };
  };
  (nsePipeline as unknown as Record<string, unknown>).getCachedBhavcopyAudit = () => ({
    recentHistoryComplete: true,
    recentMissingSessionDates: [],
  });
  (nsePipeline as unknown as Record<string, unknown>).projectScreenerRow = (
    row: ScreenerRow,
    lookup: typeof stubLookup,
    slim = false
  ) => origProject(row, lookup as never, slim);

  const app = await createExpressApp({ skipPipelineWarmup: true, serveFrontend: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Standard streamed JSON across > 64-row chunks + NaN limit sanitization
    const resJson = await fetch(`${baseUrl}/api/screener?limit=150&offset=-10`);
    assert.equal(resJson.status, 200);
    assert.match(resJson.headers.get('content-type') || '', /^application\/json/i);
    assert.match(resJson.headers.get('cache-control') || '', /no-transform/i);
    const parsedJson = (await resJson.json()) as {
      total: number;
      latestDate: string;
      limit: number;
      offset: number;
      slim: boolean;
      recentHistoryComplete: boolean;
      rows: Array<Record<string, unknown>>;
    };
    assert.equal(parsedJson.total, 150);
    assert.equal(parsedJson.limit, 150);
    assert.equal(parsedJson.offset, 0);
    assert.equal(parsedJson.slim, false);
    assert.equal(parsedJson.recentHistoryComplete, true);
    assert.equal(parsedJson.rows.length, 150);
    assert.equal(parsedJson.rows[0].symbol, 'TEST0000');
    assert.equal(parsedJson.rows[149].symbol, 'TEST0149');
    assert.equal(parsedJson.rows[0].suggestedStopLoss, 470);

    // 2. Slim mode omits heavy fields cleanly
    const resSlim = await fetch(`${baseUrl}/api/screener?limit=150&slim=1`);
    assert.equal(resSlim.status, 200);
    const parsedSlim = (await resSlim.json()) as {
      slim: boolean;
      rows: Array<Record<string, unknown>>;
    };
    assert.equal(parsedSlim.slim, true);
    assert.equal(parsedSlim.rows.length, 150);
    assert.equal(parsedSlim.rows[0].symbol, 'TEST0000');
    assert.equal(parsedSlim.rows[0].suggestedStopLoss, undefined);
    assert.equal(parsedSlim.rows[0].fundamentalRemark, undefined);

    // 3. NDJSON streaming format
    const resNdjson = await fetch(`${baseUrl}/api/screener?format=ndjson&limit=150&slim=1`);
    assert.equal(resNdjson.status, 200);
    assert.match(resNdjson.headers.get('content-type') || '', /^application\/x-ndjson/i);
    const lines = (await resNdjson.text()).trim().split('\n');
    assert.equal(lines.length, 151);
    const meta = JSON.parse(lines[0]) as { type: string; total: number; slim: boolean };
    assert.equal(meta.type, 'meta');
    assert.equal(meta.total, 150);
    assert.equal(meta.slim, true);
    const lastRow = JSON.parse(lines[150]) as { symbol: string };
    assert.equal(lastRow.symbol, 'TEST0149');

    // 4. Invalid NaN query defaults safely to limit=50
    const resInvalid = await fetch(`${baseUrl}/api/screener?limit=notanumber`);
    assert.equal(resInvalid.status, 200);
    const parsedInvalid = (await resInvalid.json()) as { limit: number; rows: unknown[] };
    assert.equal(parsedInvalid.limit, 50);
    assert.equal(parsedInvalid.rows.length, 50);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    (nsePipeline as unknown as Record<string, unknown>).prepareScreenerQuery = origPrepare;
    (nsePipeline as unknown as Record<string, unknown>).projectScreenerRow = origProject;
    (nsePipeline as unknown as Record<string, unknown>).getCachedBhavcopyAudit = origAudit;
  }
});
