import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ingestMacroNewsResponse, ingestMarketAnnouncementsResponse, ingestStockNewsResponse } from './agentEventIngestion.ts';
import { createAgentEventStore } from './agentEventStore.ts';
import type { MarketAnnouncementsResponse, MacroNewsDashboardResponse, StockLiveNewsResponse } from '../src/types/trading.ts';

async function withStore<T>(run: (store: ReturnType<typeof createAgentEventStore>) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-ingestion-'));
  try {
    return await run(createAgentEventStore({ storePath: path.join(dir, 'events.json') }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('stock news ingestion preserves verified timestamps, source provenance and risk metadata', async () => {
  await withStore(async (store) => {
    const response = {
      symbol: 'ABC', companyName: 'ABC Limited', cacheDateIst: '2026-12-28',
      fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'GNews',
      hasRecentAnnouncement: true, recentAnnouncementLabel: 'Order win', hasRiskAlert: true,
      items: [{
        id: 'story-1', headline: 'ABC wins order', source: 'Business News',
        publishedAt: '2026-12-28T09:30:00+05:30', dateIso: '2026-12-28',
        url: 'https://news.example-company.co.in/story', kind: 'ANNOUNCEMENT', isRiskAlert: true,
        dateStatus: 'VERIFIED', verificationStatus: 'SECONDARY_MEDIA',
        classification: 'ORDER_WIN', deduplicatedSources: ['GNews', 'RSS'],
      }],
    } as unknown as StockLiveNewsResponse;
    const result = await ingestStockNewsResponse(response, store);
    assert.equal(result.accepted, 1);
    const pending = await store.listPending();
    assert.equal(pending[0]?.eventType, 'CORPORATE_ANNOUNCEMENT');
    assert.equal(pending[0]?.eventTimeUtc, '2026-12-28T04:00:00.000Z');
    assert.equal(pending[0]?.payload.verificationStatus, 'SECONDARY_MEDIA');
    assert.deepEqual(pending[0]?.payload.deduplicatedSources, ['GNews', 'RSS']);
  });
});

test('stock news ingestion skips undated records and deduplicates stable source IDs', async () => {
  await withStore(async (store) => {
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
});

test('stock news ingestion rejects impossible calendar dates instead of normalizing them', async () => {
  await withStore(async (store) => {
    const response = {
      symbol: 'ABC', companyName: 'ABC', cacheDateIst: '2026-12-28',
      fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'GNews',
      hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
      items: [{ id: 'bad-date', headline: 'Bad date', source: 'RSS', publishedAt: '2026-02-31T09:00:00Z', dateIso: '2026-02-31', url: '', kind: 'NEWS', isRiskAlert: false }],
    } as StockLiveNewsResponse;
    const result = await ingestStockNewsResponse(response, store);
    assert.equal(result.skippedMissingTimestamp, 1);
    assert.equal((await store.getStats()).total, 0);
  });
});

test('market announcement ingestion preserves exchange verification and stale provenance', async () => {
  await withStore(async (store) => {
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
    assert.equal(item?.payload.sourceVerification, 'OFFICIAL_PRIMARY');
    assert.equal(item?.payload.impactDirection, 'UNKNOWN');
    assert.match(String(item?.payload.verificationReason), /verified NSE filing/i);
    assert.equal(item?.payload.stale, true);
    assert.equal(item?.payload.preservedFromUtc, '2026-12-27T08:00:00.000Z');
  });
});

test('macro ingestion maps geopolitical events and preserves sector exposure and observed-at time', async () => {
  await withStore(async (store) => {
    const response = {
      regime: {} as MacroNewsDashboardResponse['regime'],
      feeds: [], geopoliticalAlerts: [], dxyAvoidSectors: [], dxyDefensiveSectors: [],
      newsItems: [{
        title: 'Regional shipping disruption', url: 'https://news.example-company.co.in/geo',
        source: 'Global Wire', publishedAtUtc: '2026-12-28T07:00:00.000Z',
        category: 'GEOPOLITICAL', horizon: 'STRUCTURAL', matchedRule: 'shipping-lanes',
        negativeSectors: ['Logistics'], positiveSectors: ['Defence'], sentiment: 'NEGATIVE',
        classificationProvenance: { schemaVersion: 1, ruleId: 'MIDDLE_EAST_CONFLICT_MATRIX', ruleVersion: '1.0.0', basis: 'EXPLICIT_EVENT_STATE_RULE', rationale: 'Explicit escalation trigger matched.', impactDirection: 'UNKNOWN', exposureMappingStatus: 'UNMAPPED' },
        freshnessStatus: 'FRESH',
      }],
      sectorImpacts: [],
    } as MacroNewsDashboardResponse;
    const result = await ingestMacroNewsResponse(response, '2026-12-28T10:00:00.000Z', store);
    assert.equal(result.accepted, 1);
    const item = (await store.listPending())[0];
    assert.equal(item?.eventType, 'GEOPOLITICAL_EVENT');
    assert.deepEqual(item?.sectors, ['Defence', 'Logistics']);
    assert.equal(item?.observedAtUtc, '2026-12-28T10:00:00.000Z');
    assert.equal(item?.payload.sentiment, 'NEGATIVE');
    assert.equal(item?.payload.sourceVerification, 'UNVERIFIED');
    assert.equal(item?.payload.impactDirection, 'UNKNOWN');
    assert.equal(item?.payload.exposureMappingStatus, 'UNMAPPED');
    assert.equal((item?.payload.classificationProvenance as { ruleId?: string })?.ruleId, 'MIDDLE_EAST_CONFLICT_MATRIX');
    assert.equal(item?.payload.freshnessStatus, 'FRESH');
  });
});

test('macro ingestion does not fabricate an observation timestamp', async () => {
  await withStore(async (store) => {
    const response = {
      regime: {} as MacroNewsDashboardResponse['regime'],
      feeds: [], geopoliticalAlerts: [], dxyAvoidSectors: [], dxyDefensiveSectors: [],
      newsItems: [{
        title: 'Macro story', url: 'https://news.example-company.co.in/macro', source: 'Wire',
        publishedAtUtc: '2026-12-28T07:00:00.000Z', category: 'GENERAL',
        horizon: 'TEMPORARY', matchedRule: 'general', negativeSectors: [],
        positiveSectors: [], sentiment: 'NEUTRAL',
      }],
      sectorImpacts: [],
    } as MacroNewsDashboardResponse;
    const result = await ingestMacroNewsResponse(response, 'unknown', store);
    assert.equal(result.skippedMissingTimestamp, 1);
    assert.equal((await store.getStats()).total, 0);
  });
});

test('macro ingestion keeps distinct same-time stories when source URLs are missing', async () => {
  await withStore(async (store) => {
    const response = {
      regime: {} as MacroNewsDashboardResponse['regime'],
      feeds: [], geopoliticalAlerts: [], dxyAvoidSectors: [], dxyDefensiveSectors: [],
      newsItems: [
        {
          title: 'Port operations disrupted', url: '', source: 'Global Wire',
          publishedAtUtc: '2026-12-28T07:00:00.000Z', category: 'GEOPOLITICAL',
          horizon: 'STRUCTURAL', matchedRule: 'shipping-lanes', negativeSectors: ['Logistics'],
          positiveSectors: [], sentiment: 'NEGATIVE',
        },
        {
          title: 'Regional energy supply agreement', url: '', source: 'Global Wire',
          publishedAtUtc: '2026-12-28T07:00:00.000Z', category: 'GEOPOLITICAL',
          horizon: 'STRUCTURAL', matchedRule: 'energy-supply', negativeSectors: [],
          positiveSectors: ['Energy'], sentiment: 'POSITIVE',
        },
      ],
      sectorImpacts: [],
    } as MacroNewsDashboardResponse;
    const result = await ingestMacroNewsResponse(response, '2026-12-28T10:00:00.000Z', store);
    assert.equal(result.accepted, 2);
    assert.equal((await store.getStats()).total, 2);
  });
});


test('stock news only receives official-primary status with explicit filing metadata and HTTPS exchange URL', async () => {
  await withStore(async (store) => {
    const base = {
      symbol: 'ABC', companyName: 'ABC Limited', cacheDateIst: '2026-12-28',
      fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'Mixed',
      hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
      items: [
        { id: 'official', headline: 'ABC filing', source: 'NSE', publishedAt: '2026-12-28T09:00:00Z', dateIso: '2026-12-28', url: 'https://www.nseindia.com/filings/1', kind: 'ANNOUNCEMENT', isRiskAlert: false, verificationStatus: 'OFFICIAL_FILING' },
        { id: 'spoofed', headline: 'ABC copied filing', source: 'NSE', publishedAt: '2026-12-28T09:01:00Z', dateIso: '2026-12-28', url: 'https://nseindia.com.attacker.co.uk/filings/2', kind: 'ANNOUNCEMENT', isRiskAlert: false, verificationStatus: 'OFFICIAL_FILING' },
        { id: 'secondary', headline: 'ABC media story', source: 'Media', publishedAt: '2026-12-28T09:02:00Z', dateIso: '2026-12-28', url: 'https://news.example-company.co.in/story', kind: 'NEWS', isRiskAlert: false, verificationStatus: 'SECONDARY_MEDIA' },
        { id: 'placeholder', headline: 'ABC placeholder item', source: 'Media', publishedAt: '2026-12-28T09:03:00Z', dateIso: '2026-12-28', url: 'https://example.com/placeholder', kind: 'NEWS', isRiskAlert: false, verificationStatus: 'SECONDARY_MEDIA' },
      ],
    } as unknown as StockLiveNewsResponse;
    const result = await ingestStockNewsResponse(base, store);
    assert.equal(result.rejected, 1, 'reserved lookalike placeholder host is rejected, not stored as evidence');
    const events = await store.listPending();
    assert.equal(events.find((event) => event.sourceEventId.endsWith(':official'))?.payload.sourceVerification, 'OFFICIAL_PRIMARY');
    assert.equal(events.find((event) => event.sourceEventId.endsWith(':spoofed'))?.payload.sourceVerification, 'UNVERIFIED');
    assert.equal(events.find((event) => event.sourceEventId.endsWith(':secondary'))?.payload.sourceVerification, 'UNVERIFIED');
    assert.ok(events.every((event) => event.payload.impactDirection === 'UNKNOWN'));
  });
});

test('macro RSS sentiment is not promoted to verified event-impact direction', async () => {
  await withStore(async (store) => {
    const response = {
      regime: {} as MacroNewsDashboardResponse['regime'], feeds: [], geopoliticalAlerts: [],
      dxyAvoidSectors: [], dxyDefensiveSectors: [],
      newsItems: [{
        title: 'Regional disruption', url: 'https://news.example-company.co.in/geo', source: 'Wire',
        publishedAtUtc: '2026-12-28T07:00:00.000Z', category: 'GEOPOLITICAL',
        horizon: 'STRUCTURAL', matchedRule: 'shipping-lanes', negativeSectors: ['Logistics'],
        positiveSectors: ['Defence'], sentiment: 'NEGATIVE',
        classificationProvenance: { schemaVersion: 1, ruleId: 'MIDDLE_EAST_CONFLICT_MATRIX', ruleVersion: '1.0.0', basis: 'EXPLICIT_EVENT_STATE_RULE', rationale: 'Explicit escalation trigger matched.', impactDirection: 'UNKNOWN', exposureMappingStatus: 'UNMAPPED' },
        freshnessStatus: 'FRESH',
      }],
      sectorImpacts: [],
    } as MacroNewsDashboardResponse;
    await ingestMacroNewsResponse(response, '2026-12-28T10:00:00.000Z', store);
    const [event] = await store.listPending();
    assert.equal(event?.payload.sourceVerification, 'UNVERIFIED');
    assert.equal(event?.payload.impactDirection, 'UNKNOWN');
    assert.equal(event?.payload.sentiment, 'NEGATIVE');
    assert.equal(event?.payload.exposureMappingStatus, 'UNMAPPED');
    assert.equal((event?.payload.classificationProvenance as { ruleId?: string })?.ruleId, 'MIDDLE_EAST_CONFLICT_MATRIX');
    assert.equal(event?.payload.freshnessStatus, 'FRESH');
  });
});


test('stock news ingestion records explicit impact classification and its rationale without using sentiment', async () => {
  await withStore(async (store) => {
    const response = {
      symbol: 'ABC', companyName: 'ABC Limited', cacheDateIst: '2026-12-28',
      fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'GNews',
      hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
      items: [
        { id: 'positive', headline: 'ABC order', source: 'Wire', publishedAt: '2026-12-28T09:00:00Z', dateIso: '2026-12-28', url: 'https://news.example-company.co.in/1', kind: 'NEWS', isRiskAlert: false, classification: 'POSITIVE' },
        { id: 'negated', headline: 'ABC risk cleared', source: 'Wire', publishedAt: '2026-12-28T09:01:00Z', dateIso: '2026-12-28', url: 'https://news.example-company.co.in/2', kind: 'NEWS', isRiskAlert: false, classification: 'NEGATIVE', negatedRiskCleared: true },
        { id: 'neutral', headline: 'ABC neutral', source: 'Wire', publishedAt: '2026-12-28T09:02:00Z', dateIso: '2026-12-28', url: 'https://news.example-company.co.in/3', kind: 'NEWS', isRiskAlert: false, classification: 'NEUTRAL' },
      ],
    } as unknown as StockLiveNewsResponse;
    await ingestStockNewsResponse(response, store);
    const events = await store.listPending();
    const positive = events.find((event) => event.sourceEventId.endsWith(':positive'));
    const negated = events.find((event) => event.sourceEventId.endsWith(':negated'));
    const neutral = events.find((event) => event.sourceEventId.endsWith(':neutral'));
    assert.equal(positive?.payload.impactDirection, 'POSITIVE');
    assert.equal(positive?.payload.impactDirectionBasis, 'EXPLICIT_STOCK_NEWS_CLASSIFICATION');
    assert.match(String(positive?.payload.impactDirectionReason), /not inferred from provider sentiment/i);
    assert.equal(negated?.payload.impactDirection, 'UNKNOWN');
    assert.equal(neutral?.payload.impactDirection, 'UNKNOWN');
  });
});


test('official announcement direction is source-verified, category-specific, and retains its basis', async () => {
  await withStore(async (store) => {
    const common = {
      companyName: 'ABC Ltd', exchange: 'NSE', symbol: 'ABC', detail: 'Official filing details',
      isRoutineCompliance: false, isWeekendOrOffMarket: false,
      publishedIstLabel: '28 Dec', event_age_hours: 1, eventDecayWeight: 1, materialScore: 90,
      pricedInStatus: 'FRESH_CATALYST', pricedInNote: '', fridayClosePrice: null,
      fridayChangePct: null, distFromEma21Pct: null, fridayRvol: null, fridayDelivPer: null,
      swingTier: null, liquidityPass: true, verified: true,
      impactClassificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES',
    };
    const response = {
      available: true, status: 'OK', sessionWindow: 'CLOSED', windowLabel: 'Recent',
      lookbackStartUtc: '2026-12-20T00:00:00.000Z', fetchedAtUtc: '2026-12-28T10:00:00.000Z',
      totalFetched: 3, weekendCount: 0, materialCount: 3, filteredNoiseCount: 0,
      sources: [{ name: 'NSE', status: 'OK', count: 3 }], sectorCatalysts: [], note: 'test',
      items: [
        { ...common, id: 'official-order', source: 'NSE_FILING', headline: 'ABC wins order', category: 'ORDER_WIN', sentiment: 'POSITIVE', publishedAtUtc: '2026-12-28T08:00:00.000Z', attachmentUrl: 'https://www.nseindia.com/filings/order.pdf' },
        { ...common, id: 'official-risk', source: 'BSE_FILING', exchange: 'BSE', headline: 'ABC faces regulatory penalty', category: 'RISK_ALERT', sentiment: 'NEGATIVE', publishedAtUtc: '2026-12-28T08:10:00.000Z', attachmentUrl: 'https://www.bseindia.com/filings/risk.pdf' },
        { ...common, id: 'no-basis', source: 'NSE_FILING', headline: 'ABC order win metadata without classifier basis', category: 'ORDER_WIN', sentiment: 'POSITIVE', impactClassificationBasis: 'UNAVAILABLE', publishedAtUtc: '2026-12-28T08:20:00.000Z', attachmentUrl: 'https://www.nseindia.com/filings/no-basis.pdf' },
      ],
    } as unknown as MarketAnnouncementsResponse;
    const result = await ingestMarketAnnouncementsResponse(response, store);
    assert.equal(result.accepted, 3);
    const saved = await store.listPending();
    const order = saved.find((item) => item.sourceEventId === 'official-order');
    const risk = saved.find((item) => item.sourceEventId === 'official-risk');
    const noBasis = saved.find((item) => item.sourceEventId === 'no-basis');
    assert.equal(order?.payload.impactDirection, 'POSITIVE');
    assert.equal(order?.payload.impactDirectionBasis, 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION');
    assert.equal(risk?.payload.impactDirection, 'NEGATIVE');
    assert.equal(risk?.payload.impactDirectionBasis, 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION');
    assert.equal(noBasis?.payload.impactDirection, 'UNKNOWN');
    assert.equal(noBasis?.payload.impactDirectionBasis, 'UNAVAILABLE');
  });
});


test('rejects explicit test-wire providers and reserved placeholder domains before Event Store ingestion', async () => {
  await withStore(async (store) => {
    const response = {
      regime: {} as MacroNewsDashboardResponse['regime'],
      feeds: [], geopoliticalAlerts: [], dxyAvoidSectors: [], dxyDefensiveSectors: [],
      newsItems: [
        { title: 'Synthetic event', url: 'https://example.com/geo', source: 'Test Wire',
          publishedAtUtc: '2026-12-28T07:00:00.000Z', category: 'GEOPOLITICAL', horizon: 'STRUCTURAL',
          matchedRule: 'test', negativeSectors: ['Logistics'], positiveSectors: ['Defence'], sentiment: 'NEGATIVE' },
        { title: 'Placeholder event', url: 'https://example.org/story', source: 'Global Wire',
          publishedAtUtc: '2026-12-28T07:01:00.000Z', category: 'GENERAL', horizon: 'TEMPORARY',
          matchedRule: 'general', negativeSectors: [], positiveSectors: [], sentiment: 'NEUTRAL' },
      ],
      sectorImpacts: [],
    } as MacroNewsDashboardResponse;
    const result = await ingestMacroNewsResponse(response, '2026-12-28T10:00:00.000Z', store);
    assert.equal(result.received, 2);
    assert.equal(result.rejected, 2);
    assert.equal((await store.getStats()).total, 0);
  });
});

test('recognizes official NSE archive host while rejecting deceptive lookalike hosts', async () => {
  await withStore(async (store) => {
    const response = {
      symbol: 'ABC', companyName: 'ABC Limited', cacheDateIst: '2026-12-28',
      fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'Mixed',
      hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
      items: [
        { id: 'archive-official', headline: 'ABC NSE filing', source: 'NSE',
          publishedAt: '2026-12-28T09:00:00Z', dateIso: '2026-12-28',
          url: 'https://nsearchives.nseindia.in/content/filings/1', kind: 'ANNOUNCEMENT',
          isRiskAlert: false, verificationStatus: 'OFFICIAL_FILING' },
        { id: 'archive-spoof', headline: 'ABC fake filing', source: 'NSE',
          publishedAt: '2026-12-28T09:01:00Z', dateIso: '2026-12-28',
          url: 'https://nsearchives.nseindia.in.attacker.example/filing', kind: 'ANNOUNCEMENT',
          isRiskAlert: false, verificationStatus: 'OFFICIAL_FILING' },
      ],
    } as unknown as StockLiveNewsResponse;
    const result = await ingestStockNewsResponse(response, store);
    assert.equal(result.rejected, 1, 'reserved lookalike placeholder host is rejected');
    const rows = await store.listPending();
    assert.equal(rows.find(x => x.sourceEventId.endsWith(':archive-official'))?.payload.sourceVerification, 'OFFICIAL_PRIMARY');
    assert.equal(rows.some(x => x.sourceEventId.endsWith(':archive-spoof')), false);
  });
});
