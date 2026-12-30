import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentFeedPoller } from './agentFeedPoller.ts';
import type { MarketAnnouncementsResponse, MacroNewsDashboardResponse, StockLiveNewsResponse } from '../src/types/trading.ts';
import { createAgentEventStore } from './agentEventStore.ts';

function makeResponses(symbol: string): StockLiveNewsResponse {
  return {
    symbol, companyName: symbol, cacheDateIst: '2026-12-28',
    fetchedAtUtc: '2026-12-28T10:00:00.000Z', providerUsed: 'Reuters',
    hasRecentAnnouncement: false, recentAnnouncementLabel: '', hasRiskAlert: false,
    items: [{
      id: 'story-' + symbol, headline: symbol + ' announces expansion', source: 'Reuters',
      publishedAt: '2026-12-28T09:00:00.000Z', dateIso: '2026-12-28',
      url: 'https://www.reuters.com/markets/' + symbol.toLowerCase(), kind: 'NEWS', isRiskAlert: false,
    }],
  } as StockLiveNewsResponse;
}

function announcementResponse(): MarketAnnouncementsResponse {
  return {
    available: true, status: 'OK', sessionWindow: 'POST_MARKET', windowLabel: 'Recent',
    lookbackStartUtc: '2026-12-20T00:00:00.000Z', fetchedAtUtc: '2026-12-28T10:00:00.000Z',
    totalFetched: 0, weekendCount: 0, materialCount: 0, filteredNoiseCount: 0,
    sources: [], items: [], sectorCatalysts: [], note: '',
  } as MarketAnnouncementsResponse;
}

function macroResponse(): MacroNewsDashboardResponse {
  return {
    regime: {} as MacroNewsDashboardResponse['regime'],
    feeds: [], geopoliticalAlerts: [], dxyAvoidSectors: [], dxyDefensiveSectors: [],
    newsItems: [{
      title: 'Regional shipping disruption', url: 'https://www.reuters.com/world/asia-pacific/shipping-disruption',
      source: 'Reuters', publishedAtUtc: '2026-12-28T09:00:00.000Z',
      category: 'GEOPOLITICAL', horizon: 'STRUCTURAL', matchedRule: 'shipping-lanes',
      negativeSectors: ['Logistics'], positiveSectors: ['Defence'], sentiment: 'NEGATIVE',
    }],
    sectorImpacts: [],
  } as MacroNewsDashboardResponse;
}

test('poller ingests macro, market announcements, and a bounded rotating stock-news batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-'));
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const calls: string[] = [];
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'),
      eventStore: store,
      now: () => new Date('2026-12-28T10:05:00.000Z'),
      batchSize: 2,
      concurrency: 1,
      async loadScannerSymbols() {
        return ['AAA', 'BBB', 'CCC'].map((symbol) => ({ symbol, companyName: symbol + ' Ltd' }));
      },
      async fetchAnnouncements() { calls.push('announcements'); return announcementResponse(); },
      async fetchMacroNews() { calls.push('macro'); return macroResponse(); },
      async fetchStockNews(symbol, _companyName, forceRefresh) { assert.equal(forceRefresh, true); calls.push(symbol); return makeResponses(symbol); },
    });

    const first = await poller.runCycle();
    assert.equal(first.status, 'SUCCESS');
    assert.equal(first.scannerSymbols, 3);
    assert.equal(first.stockSymbolsAttempted, 2);
    assert.deepEqual(calls.filter((x) => ['AAA', 'BBB', 'CCC'].includes(x)), ['AAA', 'BBB']);
    assert.equal((await store.getStats()).total, 3);
    const state = await poller.getStatus();
    assert.equal(state.nextSymbolIndex, 2);
    assert.equal(state.totalCycles, 1);

    calls.length = 0;
    const second = await poller.runCycle();
    assert.equal(second.stockSymbolsAttempted, 2);
    assert.deepEqual(calls.filter((x) => ['AAA', 'BBB', 'CCC'].includes(x)), ['CCC', 'AAA']);
    // The second cycle revisits AAA, whose source event is already stored; only CCC is new.
    assert.equal(second.stockNews.accepted, 1);
    assert.equal(second.stockNews.duplicates, 1);
    assert.equal((await store.getStats()).total, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('poller reports PARTIAL when Scanner is empty but market-wide feeds succeed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-no-scanner-'));
  try {
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'),
      eventStore: createAgentEventStore({ storePath: path.join(dir, 'events.json') }),
      now: () => new Date('2026-12-28T10:05:00.000Z'),
      async loadScannerSymbols() { return []; },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews() { throw new Error('must not fetch stock news without Scanner symbols'); },
    });
    const result = await poller.runCycle();
    assert.equal(result.scannerSymbols, 0);
    assert.equal(result.stockSymbolsAttempted, 0);
    assert.equal(result.status, 'PARTIAL');
    assert.ok(result.errors.some((error) => error.includes('stock-news polling skipped')));
    assert.equal((await poller.getStatus()).lastCycleStatus, 'PARTIAL');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('poller continues independent feeds when Scanner symbol loading throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-scanner-error-'));
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    let stockCalled = false;
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'), eventStore: store,
      async loadScannerSymbols() { throw new Error('Scanner cache temporarily unavailable'); },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews() { stockCalled = true; throw new Error('must not fetch without Scanner symbols'); },
    });
    const result = await poller.runCycle();
    assert.equal(result.status, 'PARTIAL');
    assert.equal(result.scannerSymbols, 0);
    assert.equal(stockCalled, false);
    assert.ok(result.errors.some((error) => error.includes('Scanner symbols unavailable')));
    assert.notEqual(result.marketAnnouncements, null);
    assert.equal(result.macroNews?.accepted, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('poller persists its round-robin cursor across poller recreation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-restart-'));
  try {
    const statePath = path.join(dir, 'poll-state.json');
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const seen: string[] = [];
    const makePoller = () => createAgentFeedPoller({
      statePath, eventStore: store, batchSize: 1, concurrency: 1,
      now: () => new Date('2026-12-28T10:05:00.000Z'),
      async loadScannerSymbols() { return ['AAA', 'BBB'].map((symbol) => ({ symbol, companyName: symbol })); },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews(symbol) { seen.push(symbol); return makeResponses(symbol); },
    });
    await makePoller().runCycle();
    await makePoller().runCycle();
    assert.deepEqual(seen, ['AAA', 'BBB']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('poller isolates feed failures and reports partial coverage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-partial-'));
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'), eventStore: store,
      async loadScannerSymbols() { return [{ symbol: 'AAA', companyName: 'AAA' }]; },
      async fetchAnnouncements() { throw new Error('announcements offline'); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews() { throw new Error('news offline'); },
    });
    const result = await poller.runCycle();
    assert.equal(result.status, 'PARTIAL');
    assert.equal(result.errors.length, 2);
    assert.equal((await poller.getStatus()).lastCycleStatus, 'PARTIAL');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('poller rejects invalid configuration and refuses corrupt cursor state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-validation-'));
  try {
    assert.throws(() => createAgentFeedPoller({
      statePath: path.join(dir, 'state.json'), batchSize: 0,
      async loadScannerSymbols() { return []; },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews() { return makeResponses('AAA'); },
    }), /batch size/);
    const statePath = path.join(dir, 'state.json');
    fs.writeFileSync(statePath, '{bad json', 'utf8');
    const poller = createAgentFeedPoller({
      statePath,
      async loadScannerSymbols() { return []; },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews() { return makeResponses('AAA'); },
    });
    await assert.rejects(poller.getStatus(), /corrupted JSON store/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


function announcementResponseWithItem(): MarketAnnouncementsResponse {
  return {
    ...announcementResponse(),
    items: [{
      id: 'ann-1', source: 'NSE_FILING', publishedAtUtc: '2026-12-28T08:00:00.000Z',
      symbol: 'AAA', sector: 'Energy', attachmentUrl: 'https://www.nseindia.com/filings/ann',
      headline: 'AAA board meeting notice', verified: true,
    }],
  } as MarketAnnouncementsResponse;
}

test('poller continues macro and stock ingestion when announcement persistence fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-isolation-'));
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    let stockCalled = false;
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'), eventStore: store,
      async loadScannerSymbols() { return [{ symbol: 'AAA', companyName: 'AAA' }]; },
      async fetchAnnouncements() { return announcementResponseWithItem(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews(symbol) { stockCalled = true; return makeResponses(symbol); },
    });
    const original = store.ingest.bind(store);
    (store as unknown as { ingest: typeof store.ingest }).ingest = async (input) => {
      // Fail only the exchange-announcement write; macro and stock writes run concurrently.
      if (input.source === 'NSE_FILING' && input.sourceEventId === 'ann-1') {
        throw new Error('simulated announcement persistence failure');
      }
      return original(input);
    };
    const result = await poller.runCycle();
    assert.equal(result.status, 'PARTIAL');
    assert.equal(stockCalled, true);
    assert.equal(result.marketAnnouncements?.rejected, 1);
    assert.equal(result.marketAnnouncements?.errors.some((item) => item.includes('simulated announcement persistence failure')), true);
    assert.equal(result.macroNews?.accepted, 1);
    assert.equal(result.stockNews.accepted, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('poller exposes unavailable status when Scanner and all market-wide feeds are unavailable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-unavailable-'));
  try {
    const poller = createAgentFeedPoller({
      statePath: path.join(dir, 'poll-state.json'),
      async loadScannerSymbols() { return []; },
      async fetchAnnouncements() { throw new Error('announcements offline'); },
      async fetchMacroNews() { throw new Error('macro feed offline'); },
      async fetchStockNews() { throw new Error('must not fetch stock news without Scanner symbols'); },
    });
    const result = await poller.runCycle();
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal((await poller.getStatus()).lastCycleStatus, 'UNAVAILABLE');
    assert.equal(result.errors.length, 3);
    assert.ok(result.errors.some((error) => error.includes('stock-news polling skipped')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



test('separate feed pollers sharing a cursor serialize concurrent cycles', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-poller-concurrent-'));
  try {
    const statePath = path.join(dir, 'poll-state.json');
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const seen: string[] = [];
    const makePoller = () => createAgentFeedPoller({
      statePath, eventStore: store, batchSize: 1, concurrency: 1,
      async loadScannerSymbols() { return ['AAA', 'BBB', 'CCC'].map(symbol => ({ symbol, companyName: symbol })); },
      async fetchAnnouncements() { return announcementResponse(); },
      async fetchMacroNews() { return macroResponse(); },
      async fetchStockNews(symbol) {
        seen.push(symbol);
        await new Promise(resolve => setTimeout(resolve, 5));
        return makeResponses(symbol);
      },
    });
    await Promise.all([makePoller().runCycle(), makePoller().runCycle()]);
    assert.deepEqual(seen, ['AAA', 'BBB']);
    assert.equal((await makePoller().getStatus()).nextSymbolIndex, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scheduler runs an immediate cycle and stops future ticks cleanly', async () => {
  const result = {
    status: 'SUCCESS' as const,
    scannerSymbols: 1,
    stockSymbolsAttempted: 1,
    marketAnnouncements: null,
    macroNews: null,
    stockNews: { received: 0, accepted: 0, duplicates: 0, skippedMissingTimestamp: 0, rejected: 0, errors: [] },
    errors: [],
    completedAtUtc: '2026-12-28T10:05:00.000Z',
  };
  let calls = 0;
  const poller = {
    async runCycle() { calls += 1; return result; },
    async getStatus() {
      return {
        schemaVersion: 1 as const, nextSymbolIndex: 0, lastCycleStartedAtUtc: null,
        lastCycleCompletedAtUtc: null, lastCycleStatus: 'NEVER_RUN' as const, totalCycles: 0,
      };
    },
  };
  const { startAgentFeedScheduler } = await import('./agentFeedPoller.ts');
  const scheduler = startAgentFeedScheduler({
    poller: poller as unknown as ReturnType<typeof import('./agentFeedPoller.ts').createDefaultAgentFeedPoller>,
    intervalMs: 60_000,
  });
  const first = await scheduler.runNow();
  assert.equal(first?.status, 'SUCCESS');
  assert.equal(calls, 1);
  scheduler.stop();
  assert.equal(await scheduler.runNow(), null);
});

test('scheduler stop awaits its in-flight feed cycle and prevents later ticks', async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const result = {
    status: 'SUCCESS' as const,
    scannerSymbols: 1,
    stockSymbolsAttempted: 0,
    marketAnnouncements: null,
    macroNews: null,
    stockNews: { received: 0, accepted: 0, duplicates: 0, skippedMissingTimestamp: 0, rejected: 0, errors: [] },
    errors: [],
    completedAtUtc: '2026-12-28T10:05:00.000Z',
  };
  const poller = {
    async runCycle() { started?.(); await gate; return result; },
    async getStatus() {
      return {
        schemaVersion: 1 as const, nextSymbolIndex: 0, lastCycleStartedAtUtc: null,
        lastCycleCompletedAtUtc: null, lastCycleStatus: 'NEVER_RUN' as const, totalCycles: 0,
      };
    },
  };
  const { startAgentFeedScheduler } = await import('./agentFeedPoller.ts');
  const scheduler = startAgentFeedScheduler({
    poller: poller as unknown as ReturnType<typeof import('./agentFeedPoller.ts').createDefaultAgentFeedPoller>,
    intervalMs: 60_000,
  });
  await startedPromise;
  let drained = false;
  const stopping = scheduler.stop().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  release?.();
  await stopping;
  assert.equal(drained, true);
  assert.equal(await scheduler.runNow(), null);
});

test('scheduler rejects intervals outside the supported range', async () => {
  const { startAgentFeedScheduler } = await import('./agentFeedPoller.ts');
  assert.throws(() => startAgentFeedScheduler({ intervalMs: 1_000 }), /between 1 minute and 1 hour/);
});
