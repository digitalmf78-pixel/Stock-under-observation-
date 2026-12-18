import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert';
import { sendEntryTriggeredTelegramAlert, resetTelegramAlertsDedupForTesting } from './telegramAlerts.ts';

describe('Telegram Entry Triggered Alerts & Deduplication', () => {
  beforeEach(() => {
    resetTelegramAlertsDedupForTesting();
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
  });

  it('skips safely when TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID are unset', async () => {
    const sent = await sendEntryTriggeredTelegramAlert({
      symbol: 'TIMKEN',
      setupType: 'PULLBACK_ENTRY',
      triggerPrice: 3081.1,
      entryZoneLow: 3039.22,
      entryZoneHigh: 3111.91,
      stopLoss: 2962.06,
      target1: 3319.18,
      source: 'LIVE_PROVISIONAL',
      radarDetectedDate: '2026-12-17',
    });
    assert.equal(sent, false);
  });

  it('deduplicates alerts so the same transition fires only once', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';

    // Mock global fetch for Telegram API
    const originalFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    try {
      const first = await sendEntryTriggeredTelegramAlert({
        symbol: 'TIMKEN',
        setupType: 'PULLBACK_ENTRY',
        triggerPrice: 3081.1,
        entryZoneLow: 3039.22,
        entryZoneHigh: 3111.91,
        stopLoss: 2962.06,
        target1: 3319.18,
        source: 'LIVE_PROVISIONAL',
        radarDetectedDate: '2026-12-17',
      });
      assert.equal(first, true);
      assert.equal(callCount, 1);

      // Second call with same symbol, sessionDate and setupType should be deduplicated
      const second = await sendEntryTriggeredTelegramAlert({
        symbol: 'TIMKEN',
        setupType: 'PULLBACK_ENTRY',
        triggerPrice: 3085.0,
        entryZoneLow: 3039.22,
        entryZoneHigh: 3111.91,
        stopLoss: 2962.06,
        target1: 3319.18,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-17',
        radarDetectedDate: '2026-12-17',
      });
      assert.equal(second, false);
      assert.equal(callCount, 1);

      // Different setupType on same session is distinct and fires once
      const third = await sendEntryTriggeredTelegramAlert({
        symbol: 'TIMKEN',
        setupType: 'RETEST_ENTRY',
        triggerPrice: 3085.0,
        entryZoneLow: 3039.22,
        entryZoneHigh: 3111.91,
        stopLoss: 2962.06,
        target1: 3319.18,
        source: 'EOD_BHAVCOPY',
        sessionDate: '2026-12-17',
        radarDetectedDate: '2026-12-10',
      });
      assert.equal(third, true);
      assert.equal(callCount, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('dispatches EOD logbook transitions strictly from OBSERVING -> ENTRY_TRIGGERED and respects live opening noise guard', async () => {
    const { dispatchRadarLogbookEntryAlerts } = await import('./radarLogbook.ts');
    const { dispatchLiveCandleEntryAlerts } = await import('./liveEmaCandleTracker.ts');

    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';

    const originalFetch = globalThis.fetch;
    const sentTexts: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      sentTexts.push(String(body.text || ''));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    try {
      const eodSent = await dispatchRadarLogbookEntryAlerts(
        [
          {
            symbol: 'NEWTRIG',
            observationState: 'ENTRY_TRIGGERED',
            entryTriggerDate: '2026-12-18',
            initialActionLabel: 'WAIT_PULLBACK',
            entrySetupType: 'RETEST_ENTRY',
            entryTriggerPrice: 200,
            latestClosePrice: 201,
            plannedEntryZone: { low: 198, high: 202 },
            stopLoss: 190,
            target1: 215,
            target2: 225,
            radarDetectedDate: '2026-12-16',
          } as never,
          {
            symbol: 'ALREADYBUY',
            observationState: 'ENTRY_TRIGGERED',
            entryTriggerDate: '2026-12-18',
            initialActionLabel: 'BUY_IN_ZONE',
            entrySetupType: 'PULLBACK_ENTRY',
            entryTriggerPrice: 100,
            latestClosePrice: 100,
            plannedEntryZone: { low: 98, high: 101 },
            stopLoss: 94,
            target1: 110,
            target2: 118,
            radarDetectedDate: '2026-12-18',
          } as never,
        ],
        '2026-12-18'
      );
      assert.equal(eodSent, 1);
      assert.ok(sentTexts[0]?.includes('NEWTRIG'));

      const rowBySymbol = new Map([
        ['LIVETRIG', { symbol: 'LIVETRIG', ema21RetestBounce: false, ema44RetestBounce: false } as never],
      ]);
      const baseSignal = {
        symbol: 'LIVETRIG',
        ema21: 500,
        liveQuote: { available: true, livePrice: 502, isLive: true, isStale: false, isMarketClosed: false },
        isLiveMarketActive: true,
        antiTrapVerdict: 'VERIFIED_SAFE',
        liveEma21RetestBounce: true,
        liveEma44RetestBounce: false,
        livePriceCrossEma21: false,
        livePriceCrossEma44: false,
        suggestedEntry: 505,
        suggestedStopLoss: 490,
        suggestedTarget1: 530,
        suggestedTarget2: 550,
      };

      // Blocked during opening noise window (09:15-09:45 IST)
      const suppressed = await dispatchLiveCandleEntryAlerts({
        response: {
          refDateIso: '2026-12-18',
          isOpeningNoiseWindow: true,
          signals: [baseSignal as never],
        } as never,
        rowBySymbol,
      });
      assert.equal(suppressed, 0);

      // Dispatched cleanly once outside opening noise window
      const liveSent = await dispatchLiveCandleEntryAlerts({
        response: {
          refDateIso: '2026-12-18',
          isOpeningNoiseWindow: false,
          signals: [baseSignal as never],
        } as never,
        rowBySymbol,
      });
      assert.equal(liveSent, 1);
      assert.ok(sentTexts[1]?.includes('LIVETRIG'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

