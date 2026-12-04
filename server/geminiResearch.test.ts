import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  extractGroundingMetadata,
  formatGeminiErrorMessage,
  RESEARCH_MODEL,
  runSearchGroundedMarketResearch,
} from './geminiResearch.ts';
import type { OverviewData, StockDetailData } from '../src/types/trading.ts';

test('extractGroundingMetadata deduplicates URLs/queries and rejects non-http schemes', () => {
  const { groundingSources, webSearchQueries } = extractGroundingMetadata({
    candidates: [
      {
        groundingMetadata: {
          webSearchQueries: ['TCS Q3 FY26 results', 'tcs q3 fy26 results', 'TCS guidance'],
          groundingChunks: [
            { web: { title: 'Moneycontrol TCS Q3', uri: 'https://www.moneycontrol.com/tcs-q3' } },
            { web: { title: 'Duplicate URL', uri: 'https://www.moneycontrol.com/tcs-q3' } },
            { web: { title: 'Unsafe JS Link', uri: 'javascript:alert(1)' } },
            { web: { title: 'NSE Filing', uri: 'https://www.nseindia.com/filings/tcs' } },
            { web: { title: '', uri: 'http://example.com/news' } },
          ],
        },
      },
    ],
  });

  assert.deepEqual(webSearchQueries, ['TCS Q3 FY26 results', 'TCS guidance']);
  assert.deepEqual(groundingSources, [
    { title: 'Moneycontrol TCS Q3', url: 'https://www.moneycontrol.com/tcs-q3' },
    { title: 'NSE Filing', url: 'https://www.nseindia.com/filings/tcs' },
    { title: 'http://example.com/news', url: 'http://example.com/news' },
  ]);
});

test('runSearchGroundedMarketResearch uses gemini-4-hydrogen, googleSearch tool, stock context, and multi-turn history', async () => {
  const minimalStock = {
    summary: {
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services Ltd',
      series: 'EQ',
      providerSector: 'IT Services',
      latestDate: '2026-12-01',
      closePrice: 4120.5,
      changePct: 1.45,
      rvol: 1.82,
      rvolBand: 'HIGH',
      delivPer: 64.2,
      avgDeliv5D: 58.1,
      deliveryCategory: 'A_AND_B',
      swingTier: 'TIER_1_READY',
      avgTurnover20DCr: 840.2,
      ema21: 4050,
      ema44: 3980,
      rsi14: 61.5,
      relativeStrengthNifty: 4.2,
      niftyRsStatus: 'OUTPERFORMING',
      uTurnStatus: null,
      uTurnTarget: null,
      marketCapCr: 1490000,
    },
    fundamentals: null,
    xbrlFilings: [],
    history: [],
    signals: [],
    fundamentalAuditRows: [],
  } as unknown as StockDetailData;

  let capturedModel = '';
  let capturedSystem = '';
  let capturedTools: unknown = null;
  let capturedContents: unknown = null;

  const result = await runSearchGroundedMarketResearch(
    {
      query: 'What are the latest contract wins and margin guidance?',
      symbol: 'tcs',
      stockContext: minimalStock,
      history: [
        { role: 'user', text: 'Briefly overview TCS EOD momentum.' },
        { role: 'model', text: 'TCS closed at ₹4120.50 with 1.82x RVOL.' },
      ],
    },
    {
      generateContent: async (args) => {
        capturedModel = args.model;
        capturedSystem = args.config.systemInstruction;
        capturedTools = args.config.tools;
        capturedContents = args.contents;
        return {
          text: 'TCS reported steady BFSI deal momentum with **25% operating margin** band.',
          candidates: [
            {
              groundingMetadata: {
                webSearchQueries: ['TCS latest deal wins margin guidance 2026'],
                groundingChunks: [
                  { web: { title: 'Economic Times TCS', uri: 'https://economictimes.indiatimes.com/tcs' } },
                ],
              },
            },
          ],
        };
      },
    }
  );

  assert.equal(capturedModel, RESEARCH_MODEL);
  assert.equal(capturedModel, 'gemini-4-hydrogen');
  assert.deepEqual(capturedTools, [{ googleSearch: {} }]);
  assert.match(capturedSystem, /VERIFIED LOCAL NSE PIPELINE SNAPSHOT FOR TCS/);
  assert.match(capturedSystem, /4120\.5/);
  assert.equal(Array.isArray(capturedContents), true);
  assert.equal((capturedContents as Array<unknown>).length, 3);

  assert.equal(result.attachedContextType, 'STOCK');
  assert.equal(result.attachedSymbol, 'TCS');
  assert.equal(result.model, 'gemini-4-hydrogen');
  assert.match(result.answer, /operating margin/);
  assert.deepEqual(result.webSearchQueries, ['TCS latest deal wins margin guidance 2026']);
  assert.deepEqual(result.groundingSources, [
    { title: 'Economic Times TCS', url: 'https://economictimes.indiatimes.com/tcs' },
  ]);
});

test('runSearchGroundedMarketResearch attaches market overview context when requested without stock', async () => {
  const minimalOverview = {
    latestSessionDate: '2026-12-01',
    marketSentiment: {
      status: 'BULLISH',
      score: 68,
      asOfDate: '2026-12-01',
    },
    funnel: {
      universeMainboard: 1850,
      deliveryAorBUnion: 210,
      tier1ReadyCount: 18,
      tier2AccumulationCount: 34,
      tier3RvolWatchCount: 22,
    },
    sectorSentiment: [
      {
        sector: 'Financial Services',
        stockCount: 120,
        breadthPct: 62.5,
        avgDeliveryPct: 54.1,
        avgChangePct: 0.9,
      },
    ],
    topDeliveryMovers: [],
  } as unknown as OverviewData;

  let capturedSystem = '';
  const result = await runSearchGroundedMarketResearch(
    {
      query: 'What is driving NIFTY Financial Services today?',
      overviewContext: minimalOverview,
    },
    {
      generateContent: async (args) => {
        capturedSystem = args.config.systemInstruction;
        return {
          text: 'RBI liquidity commentary supported banking stocks.',
          candidates: [],
        };
      },
    }
  );

  assert.equal(result.attachedContextType, 'MARKET_OVERVIEW');
  assert.match(capturedSystem, /VERIFIED LOCAL NSE MARKET OVERVIEW SNAPSHOT/);
  assert.match(capturedSystem, /Financial Services/);
});

test('runSearchGroundedMarketResearch rejects empty queries and propagates missing GEMINI_API_KEY error', async () => {
  await assert.rejects(
    () => runSearchGroundedMarketResearch({ query: '   ' }),
    /Research question is required/
  );

  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(
      () => runSearchGroundedMarketResearch({ query: 'Latest RBI repo rate update' }),
      /GEMINI_API_KEY is not configured/
    );
  } finally {
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
  }
});

test('formatGeminiErrorMessage unwraps structured Gemini error JSON cleanly', () => {
  const msg = formatGeminiErrorMessage(
    new Error(JSON.stringify({ error: { code: 429, message: 'Quota exceeded' } }))
  );
  assert.equal(msg, 'Gemini API (429): Quota exceeded');
});

test('server.ts protects /api/ai/research-chat behind adminAuth.requireAdminAuth', () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf-8');
  assert.equal(
    serverSrc.includes("app.post('/api/ai/research-chat', adminAuth.requireAdminAuth"),
    true
  );
});
