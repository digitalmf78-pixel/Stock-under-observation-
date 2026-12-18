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

      // Second call with same symbol and detection date should be deduplicated and skipped
      const second = await sendEntryTriggeredTelegramAlert({
        symbol: 'TIMKEN',
        setupType: 'PULLBACK_ENTRY',
        triggerPrice: 3085.0,
        entryZoneLow: 3039.22,
        entryZoneHigh: 3111.91,
        stopLoss: 2962.06,
        target1: 3319.18,
        source: 'LIVE_PROVISIONAL',
        radarDetectedDate: '2026-12-17',
      });
      assert.equal(second, false);
      assert.equal(callCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
