import assert from 'node:assert/strict';
import test from 'node:test';
import { ingestMacroNewsResponse, ingestMarketAnnouncementsResponse, ingestStockNewsResponse } from './agentEventIngestion.ts';
import { createAgentEventStore } from './agentEventStore.ts';
import type { MarketAnnouncementsResponse, MacroNewsDashboardResponse, StockLiveNewsResponse } from '../src/types/trading.ts';

function setup() {
  const store = createAgentEventStore({ storePath: `:memory-aimi-${Math.random()}.json` });
  return store;
}

test('stock news ingestion preserves verified timestamps, source provenance and risk metadata', async () => {
  const store = setup();
  const response = {
    symbol: 'ABC',
    companyName: 'ABC Limited',
    cacheDateIst: '2026-12-28',
    fetchedAtUtc: '2026-12-28T10:00:00.000Z',
    providerUsed: 'GNews',
    hasRecentAnnouncement: true,
    recentAnnouncementLabel: 'Order win',
    hasRiskAlert: true,
    items: [{
      id: 'story-1', headline: 'ABC wins order', source: 'Business News',
      publishedAt: '2026-12-28T09:30:00+05:30', dateIso: '2026-12-28',
      url: 'https://example.com/story', kind: 'ANNOUNCEMENT', isRiskAlert: true,
      dateStatus: 'VERIFIED', verificationStatus: 'SECONDARY_MEDIA',
      classification: 'ORDER_WIN', deduplicatedSources: ['GNews', 'RSS'],
    }],
  } as StockLiveNewsResponse;
  const result = await ingestStockNewsResponse(response, store);
  assert.equal(result.accepted, 1);
  const pending = await store.listPending();
  assert.equal(pending[0]?.eventType, 'CORPORATE_ANNOUNCEMENT');
  assert.equal(pending[0]?.eventTimeUtc, '2026-12-28T04:00:00.000Z');
  assert.equal(pending[0]?.payload.verificationStatus, 'SECONDARY_MEDIA');
  assert.deepEqual(pending[0]?.payload.deduplicatedSources, ['GNews', 'RSS']);
});

test('stock news ingestion skips undated records and deduplicates stable source IDs', async () => {
  const store = setup();
  const response = {
    symbol: 'ABC', companyName: 'ABC', cacheDateIst: '2026-12-28',
    fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'GNews',
    hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
    items: [
      { id: 'undated', headline: 'Undated story', source: 'RSS', publishedAt: null, dateIso: '', url: '', kind: 'NEWS', isRiskAlert: false },
      { id: 'story-2', headline: 'Story', source: 'RSS', publishedAt: '2026-12-28T09:00:00Z', dateIso: '2026-12-28', url: 'javascript:alert(1)', kind: 'NEWS', isRiskAlert: false },
    ],
  } as StockLiveNewsResponse;
  const first = await ingestStockNewsResponse(response, store);
  const second = await ingestStockNewsResponse(response, store);
  assert.equal(first.skippedMissingTimestamp, 1);
  assert.equal(first.accepted, 1);
  assert.equal(second.duplicates, 1);
  assert.equal((await store.listPending())[0]?.sourceUrl, null);
});

test('market announcement ingestion preserves exchange verification and stale provenance', async () => {
  const store = setup();
  const response = {
    available: true, status: 'PARTIAL', sessionWindow: 'CLOSED', windowLabel: 'Recent',
    lookbackStartUtc: '2026-12-20T00:00:00.000Z', fetchedAtUtc: '2026-12-28T10:00:00.000Z',
    totalFetched: 1, weekendCount: 0, materialCount: 1, filteredNoiseCount: 0,
    sources: [{ name: 'NSE', status: 'OK', count: 1 }], items: [{
      id: 'filing-1', source: 'NSE_FILING', exchange: 'NSE', symbol: 'ABC', companyName: 'ABC Ltd',
      sector: 'Industrials', headline: 'Board meeting', detail: 'Board meeting notice',
      category: 'RESULTS_BOARD_MEETING', sentiment: 'NEUTRAL', isRoutineCompliance: false,
      isWeekendOrOffMarket: false, publishedAtUtc: '2026-12-28T08:00:00.000Z',
      publishedIstLabel: '28 Dec', verified: true, eventDecayWeight: 1, materialScore: 5,
      pricedInStatus: 'NOT_PRICED_IN', pricedInNote: '', fridayClosePrice: null,
      fridayChangePct: null, distFromEma21Pct: null, fridayRvol: null, fridayDelivPer: null,
      swingTier: null, liquidityPass: true, stale: true, preservedFromUtc: '2026-12-27T08:00:00.000Z',
      attachmentUrl: 'https://nseindia.com/filing',
    }],
    sectorCatalysts: [], note: 'partial',
  } as unknown as MarketAnnouncementsResponse;
  const result = await ingestMarketAnnouncementsResponse(response, store);
  assert.equal(result.accepted, 1);
  const item = (await store.listPending())[0];
  assert.equal(item?.eventType, 'CORPORATE_ANNOUNCEMENT');
  assert.equal(item?.payload.verified, true);
  assert.equal(item?.payload.stale, true);
  assert.equal(item?.payload.preservedFromUtc, '2026-12-27T08:00:00.000Z');
});

test('macro ingestion maps geopolitical events and preserves sector exposure', async () => {
  const store = setup();
  const response = {
    regime: {} as MacroNewsDashboardResponse['regime'],
    feeds: [],
    geopoliticalAlerts: [],
    dxyAvoidSectors: [],
    dxyDefensiveSectors: [],
    newsItems: [{
      title: 'Regional shipping disruption', url: 'https://example.com/geo',
      source: 'Global Wire', publishedAtUtc: '2026-12-28T07:00:00.000Z',
      category: 'GEOPOLITICAL', horizon: 'STRUCTURAL', matchedRule: 'shipping-lanes',
      negativeSectors: ['Logistics'], positiveSectors: ['Defence'], sentiment: 'NEGATIVE',
    }],
    sectorImpacts: [],
  } as MacroNewsDashboardResponse;
  const result = await ingestMacroNewsResponse(response, store);
  assert.equal(result.accepted, 1);
  const item = (await store.listPending())[0];
  assert.equal(item?.eventType, 'GEOPOLITICAL_EVENT');
  assert.deepEqual(item?.sectors, ['Defence', 'Logistics']);
  assert.equal(item?.payload.sentiment, 'NEGATIVE');
});
