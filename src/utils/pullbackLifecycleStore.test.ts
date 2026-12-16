import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveEmaCandleSignal, SwingRadarItem } from '../types/trading.ts';
import {
  addTrackedFromLiveSignal, addTrackedPullbackItem, loadTrackedPullbackItems,
  syncCandidatesFromSwingRadar, syncTrackedItemsFromLiveSignals, updatePullbackItemStage,
} from './pullbackLifecycleStore.ts';

const radar = (overrides: Partial<SwingRadarItem> = {}): SwingRadarItem => ({
  symbol: 'TEST', companyName: 'Test Ltd', providerSector: 'Industrials',
  fundamentalStatus: 'STRONG_PASS', closePrice: 105, ema21: 100, ema44: 96,
  priceCrossEma21: true, distFromEma21Pct: 5, avgTurnover20DCr: 20,
  delivPer: 62, ...overrides,
} as SwingRadarItem);

const live = (overrides: Partial<LiveEmaCandleSignal> = {}): LiveEmaCandleSignal => ({
  symbol: 'TEST', companyName: 'Test Ltd', sector: 'Industrials',
  fundamentalStatus: 'STRONG_PASS', eodClose: 105, ema21: 100, ema44: 96,
  liveQuote: { available: true, livePrice: 101, isLive: true, isStale: false, isMarketClosed: false },
  isLiveMarketActive: true, distFromEma21Pct: 1, distFromEma44Pct: 5.2,
  liveEma21RetestBounce: true, liveEma44RetestBounce: false,
  isInPullbackZone: true, antiTrapVerdict: 'VERIFIED_SAFE',
  liveSignalLabel: '21 EMA Retest', liveSignalDescription: 'fixture',
  antiTrapScore: 6, antiTrapMaxScore: 6, ...overrides,
} as LiveEmaCandleSignal);

describe('Persistent pullback tracker lifecycle', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    const map = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => map.set(key, value),
      },
    });
  });

  afterEach(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('advances a persisted EOD cross through pullback and retest without resetting discovery', () => {
    const [first] = syncCandidatesFromSwingRadar([radar()]);
    assert.equal(first.stage, 'DISCOVERED');
    const [pullback] = syncCandidatesFromSwingRadar([radar({
      closePrice: 101, priceCrossEma21: false, distFromEma21Pct: 1,
    })]);
    assert.equal(pullback.stage, 'PULLBACK_RETEST');
    const [triggered] = syncCandidatesFromSwingRadar([radar({
      closePrice: 102, priceCrossEma21: false, ema44RetestBounce: true,
    })]);
    assert.equal(triggered.stage, 'TRIGGERED_BUY');
    assert.equal(triggered.setupType, '44 EMA Retest Bounce');
    assert.equal(triggered.discoveryDate, first.discoveryDate);
    assert.equal(triggered.discoveryPrice, first.discoveryPrice);
    assert.equal(triggered.ema21AtDiscovery, first.ema21AtDiscovery);
    assert.equal(syncCandidatesFromSwingRadar([radar()])[0].stage, 'TRIGGERED_BUY');
    assert.equal(loadTrackedPullbackItems().length, 1);
  });

  it('does not reset a triggered milestone or erase fundamental metadata on repeat add', () => {
    syncCandidatesFromSwingRadar([radar({ ema21RetestBounce: true })]);
    const [saved] = addTrackedPullbackItem({
      symbol: 'test', companyName: 'Test Ltd', sector: 'Industrials',
      setupType: 'Price Cross 21 EMA', discoveryPrice: 110,
      ema21AtDiscovery: 106, ema44AtDiscovery: 99,
      stage: 'DISCOVERED', lastClosePrice: 110,
    });
    assert.equal(saved.stage, 'TRIGGERED_BUY');
    assert.equal(saved.setupType, '21 EMA Retest Bounce');
    assert.equal(saved.discoveryPrice, 105);
    assert.equal(saved.fundamentalStatus, 'STRONG_PASS');
    assert.equal(saved.avgTurnover20DCr, 20);
    assert.equal(loadTrackedPullbackItems().length, 1);
    updatePullbackItemStage('TEST', 'EXPIRED', 90);
    assert.equal(syncCandidatesFromSwingRadar([radar({ ema21RetestBounce: true })])[0].stage, 'EXPIRED');
  });

  it('does not promote an unverified manually added live retest to triggered buy', () => {
    const [watch] = addTrackedFromLiveSignal(live({ antiTrapVerdict: 'WATCH_CONFIRMATION' }));
    assert.equal(watch.stage, 'PULLBACK_RETEST');
    const [triggered] = syncTrackedItemsFromLiveSignals([live()]);
    assert.equal(triggered.stage, 'TRIGGERED_BUY');
    assert.equal(triggered.discoveryPrice, watch.discoveryPrice);
  });

  it('ignores stale or unavailable live evidence when adding or updating a tracked symbol', () => {
    const stale = live({ liveQuote: { ...live().liveQuote, isStale: true, livePrice: 80 },
      distFromEma21Pct: -20, distFromEma44Pct: -16 });
    assert.deepEqual(addTrackedFromLiveSignal(stale), []);
    syncCandidatesFromSwingRadar([radar()]);
    // Compare against the persisted representation (JSON omits undefined optional fields).
    const persisted = loadTrackedPullbackItems();
    assert.deepEqual(syncTrackedItemsFromLiveSignals([stale]), persisted);
    const unavailable = live({ liveQuote: { ...live().liveQuote, available: false, livePrice: null } });
    assert.deepEqual(syncTrackedItemsFromLiveSignals([unavailable]), persisted);
    assert.equal(syncTrackedItemsFromLiveSignals([live()])[0].stage, 'TRIGGERED_BUY');
  });
});
