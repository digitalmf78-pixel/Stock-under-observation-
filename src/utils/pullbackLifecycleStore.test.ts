import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveEmaCandleSignal, SwingRadarItem } from '../types/trading.ts';
import {
  addTrackedFromLiveSignal, addTrackedPullbackItem, evaluateObservationState, loadTrackedPullbackItems,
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
  });
  it('maintains OBSERVING state for WAIT_PULLBACK stock and transitions to ENTRY_TRIGGERED when price enters entry zone within wait window', () => {
    const [item] = addTrackedPullbackItem({
      symbol: 'OBSERVE1',
      companyName: 'Observe Ltd',
      sector: 'IT',
      setupType: '21 EMA Retest',
      discoveryPrice: 100,
      lastClosePrice: 105, // above entry zone [98, 101]
      initialActionLabel: 'WAIT_PULLBACK',
      plannedEntryZone: { low: 98, high: 101 },
      stopLoss: 94,
      target1: 108,
      target2: 115,
      observationState: 'OBSERVING',
      waitWindowSessions: 5,
    });

    assert.equal(item.observationState, 'OBSERVING');
    
    // Session 1: price drops into entry zone [98, 101] -> should trigger entry
    const evaluated = evaluateObservationState(item, 100, 1, { now: new Date('2026-12-18T04:45:00.000Z') });
    assert.equal(evaluated.observationState, 'ENTRY_TRIGGERED');
    assert.equal(evaluated.entryTriggerPrice, 100);
    assert.equal(evaluated.sessionsWaitedForEntry, 1);
  });

  it('expires DO_NOT_CHASE stock as MISSED_EXPIRED when wait window expires without pull back', () => {
    const [item] = addTrackedPullbackItem({
      symbol: 'CHASE1',
      companyName: 'Chase Ltd',
      sector: 'Auto',
      setupType: 'Breakout',
      discoveryPrice: 100,
      lastClosePrice: 110, // well above entry zone [98, 101]
      initialActionLabel: 'DO_NOT_CHASE',
      plannedEntryZone: { low: 98, high: 101 },
      stopLoss: 94,
      observationState: 'OBSERVING',
      waitWindowSessions: 3,
    });

    assert.equal(item.observationState, 'OBSERVING');

    // Simulate 3 elapsed sessions without entering zone -> MISSED_EXPIRED
    const expired = evaluateObservationState(item, 112, 3);
    assert.equal(expired.observationState, 'MISSED_EXPIRED');
    assert.equal(expired.netMonthlyReturnPct, 0);
  });

  it('marks stock as INVALIDATED if price breaks stop loss before entry', () => {
    const [item] = addTrackedPullbackItem({
      symbol: 'SL1',
      companyName: 'Stop Ltd',
      sector: 'Metal',
      setupType: 'Retest',
      discoveryPrice: 100,
      lastClosePrice: 99,
      initialActionLabel: 'WAIT_PULLBACK',
      plannedEntryZone: { low: 95, high: 98 },
      stopLoss: 93,
      observationState: 'OBSERVING',
    });

    const invalidated = evaluateObservationState(item, 92, 1, { isOpeningNoiseOverride: false });
    assert.equal(invalidated.observationState, 'INVALIDATED');
    assert.equal(invalidated.netMonthlyReturnPct, 0);
  });

  it('P0 Guardrail: holds OBSERVING during 09:15-09:45 IST opening noise window and does not trigger INVALIDATED or ENTRY_TRIGGERED prematurely', () => {
    const [item] = addTrackedPullbackItem({
      symbol: 'NOISE1',
      companyName: 'Noise Test Ltd',
      sector: 'Energy',
      setupType: 'Retest',
      discoveryPrice: 100,
      lastClosePrice: 102,
      initialActionLabel: 'WAIT_PULLBACK',
      plannedEntryZone: { low: 98, high: 100 },
      stopLoss: 94,
      observationState: 'OBSERVING',
    });

    // 09:25 IST on a weekday (555 + 10 = 565 mins from midnight IST, which is 03:55 UTC)
    const openingNoiseTime = new Date('2026-12-18T03:55:00.000Z');

    // Case 1: Intraday wick dips below Stop-Loss (₹92 < SL ₹94) during opening noise
    const slDipHeld = evaluateObservationState(item, 92, 1, { now: openingNoiseTime });
    assert.equal(slDipHeld.observationState, 'OBSERVING', 'Must hold in OBSERVING during opening noise');
    assert.equal(slDipHeld.isOpeningNoiseHold, true);
    assert.equal(slDipHeld.stateReason, 'Opening Noise Hold (09:15–09:45 IST)');

    // Case 2: Intraday price touches entry zone (₹99 in [98, 100]) during opening noise
    const zoneTouchHeld = evaluateObservationState(item, 99, 1, { now: openingNoiseTime });
    assert.equal(zoneTouchHeld.observationState, 'OBSERVING', 'Must hold in OBSERVING without early chime');
    assert.equal(zoneTouchHeld.isOpeningNoiseHold, true);
    assert.equal(zoneTouchHeld.stateReason, 'Opening Noise Hold (09:15–09:45 IST)');
    assert.equal(zoneTouchHeld.entryTriggerPrice, null);

    // Case 3: After 09:45 IST (e.g., 10:15 IST / 04:45 UTC), zone touch confirms normally
    const postNoiseTime = new Date('2026-12-18T04:45:00.000Z');
    const postNoiseTriggered = evaluateObservationState(item, 99, 1, { now: postNoiseTime });
    assert.equal(postNoiseTriggered.observationState, 'ENTRY_TRIGGERED');
    assert.equal(postNoiseTriggered.entryTriggerPrice, 99);
    assert.equal(postNoiseTriggered.isOpeningNoiseHold, false);

    // Case 4: Completed 5-minute candle confirmation confirms even within opening noise window
    const confirmed5m = evaluateObservationState(item, 99, 1, {
      now: openingNoiseTime,
      hasCompleted5mConfirmation: true,
    });
    assert.equal(confirmed5m.observationState, 'ENTRY_TRIGGERED');
    assert.equal(confirmed5m.entryTriggerPrice, 99);
    assert.equal(confirmed5m.isOpeningNoiseHold, false);
  });

  it('does not increment sessionsWaitedForEntry across intraday polls and returns evaluated items from syncCandidatesFromSwingRadar', () => {
    const [initial] = syncCandidatesFromSwingRadar(
      [
        radar({
          symbol: 'POLLTEST',
          closePrice: 108,
          priceCrossEma21: true,
          actionStance: 'WAIT_PULLBACK',
          tradePlan: { entryLow: 98, entryHigh: 101, stopLoss: 94, target1: 112, target2: 120 } as SwingRadarItem['tradePlan'],
        }),
      ],
      '2026-12-17'
    );
    assert.equal(initial.observationState, 'OBSERVING');
    assert.equal(initial.sessionsWaitedForEntry, 0);
    assert.equal(initial.lastEvaluatedSessionDate, '2026-12-17');

    // Simulate 6 same-session 30s live polls above entry zone — must NOT increment or falsely expire
    for (let i = 0; i < 6; i++) {
      const [polled] = syncTrackedItemsFromLiveSignals(
        [
          live({
            symbol: 'POLLTEST',
            liveQuote: { available: true, livePrice: 107, isLive: true, isStale: false, isMarketClosed: false } as LiveEmaCandleSignal['liveQuote'],
            liveEma21RetestBounce: false,
            isInPullbackZone: false,
            antiTrapVerdict: 'WATCH_CONFIRMATION',
          }),
        ],
        '2026-12-17'
      );
      assert.equal(polled.observationState, 'OBSERVING');
      assert.equal(polled.sessionsWaitedForEntry, 0);
    }

    // Next session live poll increments exactly by 1
    const [nextDayPoll] = syncTrackedItemsFromLiveSignals(
      [
        live({
          symbol: 'POLLTEST',
          liveQuote: { available: true, livePrice: 106, isLive: true, isStale: false, isMarketClosed: false } as LiveEmaCandleSignal['liveQuote'],
          liveEma21RetestBounce: false,
          isInPullbackZone: false,
          antiTrapVerdict: 'WATCH_CONFIRMATION',
        }),
      ],
      '2026-12-18'
    );
    assert.equal(nextDayPoll.sessionsWaitedForEntry, 1);
    assert.equal(nextDayPoll.lastEvaluatedSessionDate, '2026-12-18');

    // Same-day repeat syncCandidatesFromSwingRadar must also keep count and return updated observationState directly
    const RealDate = globalThis.Date;
    globalThis.Date = class extends RealDate {
      constructor(value?: string | number) {
        super(value ?? '2026-12-18T04:45:00.000Z');
      }
    } as DateConstructor;
    let radarTriggered: ReturnType<typeof syncCandidatesFromSwingRadar>[number];
    try {
      [radarTriggered] = syncCandidatesFromSwingRadar(
        [
          radar({
            symbol: 'POLLTEST',
            closePrice: 100,
            ema21RetestBounce: true,
            actionStance: 'BUY_IN_ZONE',
            tradePlan: { entryLow: 98, entryHigh: 101, stopLoss: 94, target1: 112, target2: 120 } as SwingRadarItem['tradePlan'],
          }),
        ],
        '2026-12-18'
      );
    } finally {
      globalThis.Date = RealDate;
    }
    assert.equal(radarTriggered.sessionsWaitedForEntry, 1);
    assert.equal(radarTriggered.observationState, 'ENTRY_TRIGGERED');
    assert.equal(radarTriggered.entryTriggerPrice, 100);
  });
});

