import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCriticalAlertDedupKey,
  getTelegramAlertsMode,
  getTelegramSymbolCooldownMinutes,
  partitionAndFormatDailyEodDigest,
  reloadTelegramAlertsStateFromDiskForTesting,
  resetTelegramAlertsDedupForTesting,
  sendBrainDailyDigestTelegramAlert,
  sendCriticalTelegramAlert,
  sendDailyEodDigestTelegramAlert,
  sendEntryTriggeredTelegramAlert,
  setTelegramAlertsStatePathForTesting,
  splitTelegramMessage,
} from './telegramAlerts.ts';
import { buildDailyEodDigestPayload } from '../server.ts';
import type { DailyBhavRow, SwingRadarItem, UpcomingResultStockItem } from '../src/types/trading.ts';

describe('Telegram Alert Noise Controls, Dedup, Cooldown & Mode Gating', () => {
  let tmpDir: string;
  let stateFile: string;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-tg-alerts-'));
    stateFile = path.join(tmpDir, 'telegram_alerts_state.json');
    setTelegramAlertsStatePathForTesting(stateFile);
    resetTelegramAlertsDedupForTesting();
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.TELEGRAM_ALERTS_MODE;
    delete process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES;
    delete process.env.TELEGRAM_ALERTS_STATE_FILE;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setTelegramAlertsStatePathForTesting(null);
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.TELEGRAM_ALERTS_MODE;
    delete process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES;
    delete process.env.TELEGRAM_ALERTS_STATE_FILE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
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

  it('enforces strict symbol + tradingDate + transitionType deduplication across setupType changes and restarts', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';
    process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES = '0';

    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    assert.equal(
      buildCriticalAlertDedupKey('timken', '2026-12-17', 'entry_triggered'),
      'TIMKEN|2026-12-17|ENTRY_TRIGGERED'
    );

    const first = await sendEntryTriggeredTelegramAlert({
      symbol: 'TIMKEN',
      setupType: 'PULLBACK_ENTRY',
      triggerPrice: 3081.1,
      entryZoneLow: 3039.22,
      entryZoneHigh: 3111.91,
      stopLoss: 2962.06,
      target1: 3319.18,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-17',
      radarDetectedDate: '2026-12-17',
      nowMs: Date.parse('2026-12-17T04:30:00Z'),
    });
    assert.equal(first, true);
    assert.equal(callCount, 1);

    // Repeat poll with same symbol, tradingDate, and setupType is suppressed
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
      nowMs: Date.parse('2026-12-17T08:30:00Z'),
    });
    assert.equal(second, false);
    assert.equal(callCount, 1);

    // Different setupType on the same symbol + tradingDate + ENTRY_TRIGGERED MUST still be suppressed
    const diffSetupSameTransition = await sendEntryTriggeredTelegramAlert({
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
      nowMs: Date.parse('2026-12-17T10:30:00Z'),
    });
    assert.equal(diffSetupSameTransition, false);
    assert.equal(callCount, 1);

    // Simulate process restart: reload dedup state strictly from disk
    assert.equal(fs.existsSync(stateFile), true);
    reloadTelegramAlertsStateFromDiskForTesting();

    const afterRestart = await sendEntryTriggeredTelegramAlert({
      symbol: 'TIMKEN',
      setupType: 'PULLBACK_ENTRY',
      triggerPrice: 3085.0,
      entryZoneLow: 3039.22,
      entryZoneHigh: 3111.91,
      stopLoss: 2962.06,
      target1: 3319.18,
      source: 'EOD_BHAVCOPY',
      sessionDate: '2026-12-17',
      nowMs: Date.parse('2026-12-17T12:00:00Z'),
    });
    assert.equal(afterRestart, false);
    assert.equal(callCount, 1);

    // Different high-priority transition on same symbol + session is allowed (cooldown is 0 here)
    const t1Hit = await sendCriticalTelegramAlert({
      symbol: 'TIMKEN',
      transitionType: 'T1_HIT',
      triggerPrice: 3320.0,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-17',
      nowMs: Date.parse('2026-12-17T12:05:00Z'),
    });
    assert.equal(t1Hit, true);
    assert.equal(callCount, 2);

    // Next trading session allows ENTRY_TRIGGERED again
    const nextDay = await sendEntryTriggeredTelegramAlert({
      symbol: 'TIMKEN',
      setupType: 'PULLBACK_ENTRY',
      triggerPrice: 3100.0,
      entryZoneLow: 3050.0,
      entryZoneHigh: 3120.0,
      stopLoss: 2980.0,
      target1: 3350.0,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: Date.parse('2026-12-18T05:00:00Z'),
    });
    assert.equal(nextDay, true);
    assert.equal(callCount, 3);
  });

  it('restricts immediate alerts strictly to ENTRY_TRIGGERED, T1_HIT, T2_HIT, SL_HIT', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';
    process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES = '0';

    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const noisyTransitions = ['OBSERVING', 'WATCH', 'WAIT_PULLBACK', 'BREAKOUT_WATCH', 'INFO', ''];
    for (const transitionType of noisyTransitions) {
      const sent = await sendCriticalTelegramAlert({
        symbol: 'NOISY',
        transitionType,
        triggerPrice: 100,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-18',
      });
      assert.equal(sent, false, `Expected ${transitionType} to be suppressed`);
    }
    assert.equal(callCount, 0);

    const allowedTransitions = ['ENTRY_TRIGGERED', 'T1_HIT', 'T2_HIT', 'SL_HIT'] as const;
    for (let i = 0; i < allowedTransitions.length; i++) {
      const sent = await sendCriticalTelegramAlert({
        symbol: `CRIT${i}`,
        transitionType: allowedTransitions[i],
        triggerPrice: 100 + i,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-18',
      });
      assert.equal(sent, true, `Expected ${allowedTransitions[i]} to be sent`);
    }
    assert.equal(callCount, 4);
  });

  it('enforces configurable per-symbol cooldown (default 120 minutes) including across restarts', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';
    assert.equal(getTelegramSymbolCooldownMinutes(), 120);

    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const t0 = Date.parse('2026-12-18T04:30:00Z');
    const first = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'ENTRY_TRIGGERED',
      triggerPrice: 500,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0,
    });
    assert.equal(first, true);
    assert.equal(callCount, 1);

    // 60 minutes later (< 120m default): even T1_HIT for same symbol is suppressed by cooldown
    const withinCooldown = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'T1_HIT',
      triggerPrice: 540,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0 + 60 * 60_000,
    });
    assert.equal(withinCooldown, false);
    assert.equal(callCount, 1);

    // Reload from disk to confirm cooldown survives restarts
    reloadTelegramAlertsStateFromDiskForTesting();
    const withinCooldownAfterRestart = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'T1_HIT',
      triggerPrice: 542,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0 + 119 * 60_000,
    });
    assert.equal(withinCooldownAfterRestart, false);
    assert.equal(callCount, 1);

    // At 120 minutes: cooldown elapsed, T1_HIT is allowed
    const afterCooldown = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'T1_HIT',
      triggerPrice: 545,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0 + 120 * 60_000,
    });
    assert.equal(afterCooldown, true);
    assert.equal(callCount, 2);

    // Custom shorter cooldown (30m) overrides default dynamically without code changes
    process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES = '30';
    assert.equal(getTelegramSymbolCooldownMinutes(), 30);

    const blockedAt20m = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'T2_HIT',
      triggerPrice: 580,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0 + 140 * 60_000,
    });
    assert.equal(blockedAt20m, false);
    assert.equal(callCount, 2);

    const allowedAt30m = await sendCriticalTelegramAlert({
      symbol: 'COOLDOWNCO',
      transitionType: 'T2_HIT',
      triggerPrice: 585,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: t0 + 150 * 60_000,
    });
    assert.equal(allowedAt30m, true);
    assert.equal(callCount, 3);
  });

  it('gates alerts dynamically with TELEGRAM_ALERTS_MODE (CRITICAL_ONLY default, DIGEST_ONLY, OFF)', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';
    process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES = '0';

    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    // Default & invalid fallback -> CRITICAL_ONLY
    assert.equal(getTelegramAlertsMode(), 'CRITICAL_ONLY');
    process.env.TELEGRAM_ALERTS_MODE = 'INVALID_VALUE';
    assert.equal(getTelegramAlertsMode(), 'CRITICAL_ONLY');

    // OFF blocks both immediate critical alerts and daily digest
    process.env.TELEGRAM_ALERTS_MODE = 'OFF';
    assert.equal(getTelegramAlertsMode(), 'OFF');
    assert.equal(
      await sendCriticalTelegramAlert({
        symbol: 'MODETEST',
        transitionType: 'ENTRY_TRIGGERED',
        triggerPrice: 100,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-18',
      }),
      false
    );
    assert.equal(
      await sendBrainDailyDigestTelegramAlert({
        sessionDate: '2026-12-18',
        marketRegime: 'BULL_FULL',
        summaryText: 'Test digest',
        anomalyCount: 0,
      }),
      false
    );
    assert.equal(callCount, 0);

    // DIGEST_ONLY blocks immediate critical alerts but allows EOD digest
    process.env.TELEGRAM_ALERTS_MODE = 'DIGEST_ONLY';
    assert.equal(getTelegramAlertsMode(), 'DIGEST_ONLY');
    assert.equal(
      await sendCriticalTelegramAlert({
        symbol: 'MODETEST',
        transitionType: 'SL_HIT',
        triggerPrice: 92,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-18',
      }),
      false
    );
    assert.equal(
      await sendBrainDailyDigestTelegramAlert({
        sessionDate: '2026-12-18',
        marketRegime: 'BULL_FULL',
        summaryText: 'Test digest',
        anomalyCount: 0,
      }),
      true
    );
    assert.equal(callCount, 1);

    // Switching to CRITICAL_ONLY dynamically allows critical alerts immediately
    process.env.TELEGRAM_ALERTS_MODE = 'CRITICAL_ONLY';
    assert.equal(
      await sendCriticalTelegramAlert({
        symbol: 'MODETEST',
        transitionType: 'SL_HIT',
        triggerPrice: 92,
        source: 'LIVE_PROVISIONAL',
        sessionDate: '2026-12-18',
      }),
      true
    );
    assert.equal(callCount, 2);
  });

  it('prevents concurrent duplicate sends via in-flight lock and allows retry on failed HTTP response', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';

    let callCount = 0;
    let shouldFail = true;
    globalThis.fetch = async () => {
      callCount++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ ok: !shouldFail }), { status: shouldFail ? 500 : 200 });
    };

    const payload = {
      symbol: 'LOCKTEST',
      transitionType: 'ENTRY_TRIGGERED' as const,
      triggerPrice: 250,
      source: 'LIVE_PROVISIONAL',
      sessionDate: '2026-12-18',
      nowMs: Date.parse('2026-12-18T05:00:00Z'),
    };

    // Concurrent calls during network flight: only 1 request is sent; failed response doesn't poison dedup
    const [r1, r2] = await Promise.all([
      sendCriticalTelegramAlert(payload),
      sendCriticalTelegramAlert({ ...payload, transitionType: 'T1_HIT' }),
    ]);
    assert.equal(r1, false);
    assert.equal(r2, false);
    assert.equal(callCount, 1);

    // Retry after transient 500 succeeds cleanly
    shouldFail = false;
    const retry = await sendCriticalTelegramAlert(payload);
    assert.equal(retry, true);
    assert.equal(callCount, 2);
  });

  it('dispatches EOD logbook transitions strictly from OBSERVING -> ENTRY_TRIGGERED and respects live opening noise guard', async () => {
    const { dispatchRadarLogbookEntryAlerts } = await import('./radarLogbook.ts');
    const { dispatchLiveCandleEntryAlerts } = await import('./liveEmaCandleTracker.ts');

    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';

    const sentTexts: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      sentTexts.push(String(body.text || ''));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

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

    // Blocked in DIGEST_ONLY mode even outside opening noise window
    process.env.TELEGRAM_ALERTS_MODE = 'DIGEST_ONLY';
    const digestModeBlocked = await dispatchLiveCandleEntryAlerts({
      response: {
        refDateIso: '2026-12-18',
        isOpeningNoiseWindow: false,
        signals: [baseSignal as never],
      } as never,
      rowBySymbol,
    });
    assert.equal(digestModeBlocked, 0);

    // Dispatched cleanly once in CRITICAL_ONLY outside opening noise window
    process.env.TELEGRAM_ALERTS_MODE = 'CRITICAL_ONLY';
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
  });

  it('partitions upcoming-results stocks into Event Risk, excludes QUARANTINED symbols from both sections, and preserves null daysToResult without 0 coercion', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test_token';
    process.env.TELEGRAM_CHAT_ID = 'test_chat';
    process.env.TELEGRAM_ALERTS_MODE = 'DIGEST_ONLY';

    const sentTexts: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      sentTexts.push(String(body.text || ''));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const payload = {
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTIOUS_ACCUMULATION',
      sectorSummary: 'Pharma: +1.8% (LEADING) | IT: -0.6% (LAGGING)',
      upcomingResultSymbols: ['SUNPHARMA'],
      quarantinedSymbols: ['SPAL', 'BLSE'],
      items: [
        {
          symbol: 'FORTIS',
          closePrice: 640,
          avwapDistancePct: 1.25,
          anchorType: 'HIGH_RVOL_BRK_2BAR',
          catalystStatus: 'FILING_BACKED' as const,
          capTier: 'UNCAPPED_OR_65',
          riskPlanText: 'RiskPlan: 30/70 split (30% 1-bar reclaim, 70% 2-bar hold) | Invalidation Floor: ₹615',
          avwapProxyState: 'RETEST_RECLAIM',
          hasUpcomingResult: false,
          daysToResult: null,
          status: 'OK',
        },
        {
          // Present in upcomingResultSymbols -> must be moved out of Main Swing Setups into Event Risk without 30/70 sizing
          symbol: 'SUNPHARMA',
          closePrice: 1810,
          avwapDistancePct: 0.9,
          anchorType: 'SWING_LOW20_2BAR',
          catalystStatus: 'FILING_BACKED' as const,
          capTier: 'CAP_55',
          riskPlanText: 'RiskPlan: 30/70 split (30% 1-bar reclaim, 70% 2-bar hold)',
          avwapProxyState: 'RETEST_RECLAIM',
          daysToResult: 4,
          status: 'OK',
        },
        {
          symbol: 'VEDL',
          closePrice: 410,
          avwapDistancePct: 1.1,
          anchorType: 'HIGH_RVOL_BRK_2BAR',
          catalystStatus: 'NONE' as const,
          capTier: 'CAP_55',
          riskPlanText: 'QUARANTINED / UNAVAILABLE — no tranche sizing or analog credit',
          avwapProxyState: 'QUARANTINED',
          status: 'QUARANTINED',
          quarantined: true,
        },
        {
          symbol: 'SPAL',
          closePrice: 310,
          avwapDistancePct: 0.5,
          anchorType: 'HIGH_RVOL_BRK_2BAR',
          catalystStatus: 'NONE' as const,
          capTier: 'CAP_55',
          riskPlanText: 'RiskPlan: 2-bar hold',
          avwapProxyState: 'RETEST_RECLAIM',
        },
      ],
      eventRiskItems: [
        {
          symbol: 'INFY',
          daysToResult: null,
          resultDateStatus: 'UNAVAILABLE',
          catalystStatus: 'FILINGS_UNAVAILABLE' as const,
          avwapProxyState: 'RETEST_RECLAIM',
          activeCapTier: 'CAP_55',
          status: 'OK',
        },
        {
          symbol: 'BLSE',
          daysToResult: 3,
          resultDateStatus: 'OFFICIAL',
          catalystStatus: 'FILING_BACKED' as const,
          avwapProxyState: 'QUARANTINED',
          activeCapTier: 'CAP_55',
          status: 'QUARANTINED',
          quarantined: true,
        },
        {
          symbol: 'GAPCO',
          daysToResult: 5,
          resultDateStatus: 'OFFICIAL',
          catalystStatus: 'UNVERIFIED_SPIKE' as const,
          avwapProxyState: 'QUARANTINED',
          activeCapTier: 'CAP_50',
          quarantined: true,
        },
      ],
    };

    const partitioned = partitionAndFormatDailyEodDigest(payload);
    assert.deepEqual(
      partitioned.mainItems.map((i) => i.symbol),
      ['FORTIS']
    );
    assert.deepEqual(
      partitioned.eventRiskItems.map((i) => i.symbol),
      ['INFY', 'SUNPHARMA']
    );
    assert.deepEqual(
      partitioned.excludedQuarantinedSymbols.sort(),
      ['BLSE', 'GAPCO', 'SPAL', 'VEDL']
    );

    // Main Swing Setups must contain FORTIS (with 30/70) and exclude SUNPHARMA, INFY, SPAL, BLSE, VEDL, GAPCO
    assert.ok(partitioned.mainSectionText.includes('FORTIS'));
    assert.ok(partitioned.mainSectionText.includes('30/70'));
    assert.equal(partitioned.mainSectionText.includes('SUNPHARMA'), false);
    assert.equal(partitioned.mainSectionText.includes('INFY'), false);
    for (const qSym of ['SPAL', 'BLSE', 'VEDL', 'GAPCO']) {
      assert.equal(partitioned.mainSectionText.includes(qSym), false);
      assert.equal(partitioned.eventRiskSectionText.includes(qSym), false);
      assert.equal(partitioned.text.includes(qSym), false);
    }

    // Event Risk formatting checks: ticker, Result days / Date Unavailable, Filing, AVWAP, NO 30/70
    assert.ok(partitioned.eventRiskSectionText.includes('SUNPHARMA: Result 4 din baad'));
    assert.ok(partitioned.eventRiskSectionText.includes('INFY: Result: Date Unavailable'));
    assert.equal(partitioned.eventRiskSectionText.includes('0 din baad'), false);
    assert.ok(partitioned.eventRiskSectionText.includes('Filing: Exchange filing data abhi unavailable'));
    assert.ok(partitioned.eventRiskSectionText.includes('AVWAP: Support Reclaim'));
    assert.equal(partitioned.eventRiskSectionText.includes('30/70'), false);

    // Verify sendDailyEodDigestTelegramAlert obeys dedup and mode gates
    const sent = await sendDailyEodDigestTelegramAlert(payload);
    assert.equal(sent, true);
    assert.equal(sentTexts.length, 1);
    assert.equal(sentTexts[0], partitioned.text);

    // Second send for same sessionDate is dedup-suppressed even across reload
    reloadTelegramAlertsStateFromDiskForTesting();
    const duplicate = await sendDailyEodDigestTelegramAlert(payload);
    assert.equal(duplicate, false);
    assert.equal(sentTexts.length, 1);

    // OFF mode suppresses send for new sessionDate
    process.env.TELEGRAM_ALERTS_MODE = 'OFF';
    const offSuppressed = await sendDailyEodDigestTelegramAlert({
      ...payload,
      sessionDate: '2026-12-19',
    });
    assert.equal(offSuppressed, false);
  });

  it('buildDailyEodDigestPayload isolates upcoming results, detects discontinuity quarantine PIT-safely, and preserves caps', () => {
    const makeBars = (symbol: string, dropAtLast = false): DailyBhavRow[] => {
      const bars: DailyBhavRow[] = [];
      for (let i = 0; i < 25; i++) {
        const day = String(i + 1).padStart(2, '0');
        const date = `2026-11-${day}`;
        const prev = 100 + i * 0.5;
        const close = dropAtLast && i === 24 ? 50 : 102 + i * 0.5;
        bars.push({
          date,
          symbol,
          series: 'EQ',
          open: close - 1,
          high: close + 2,
          low: close - 2,
          close,
          prevClose: prev,
          avgPrice: close,
          volume: i === 18 ? 600_000 : 120_000,
          turnoverLacs: 1500,
          trades: 400,
          delivQty: 70_000,
          delivPer: 58,
        });
      }
      return bars;
    };

    const historyBySymbol = new Map<string, DailyBhavRow[]>([
      ['CLEANCO', makeBars('CLEANCO', false)],
      ['RESCO', makeBars('RESCO', false)],
      ['GAPCO', makeBars('GAPCO', true)],
      ['SPAL', makeBars('SPAL', true)],
    ]);

    const cleanAvwap = {
      proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
      asOfDate: '2026-11-25',
      closePrice: 114,
      sampleFlag: 'OK' as const,
      status: 'OK' as const,
      anchors: {
        HIGH_RVOL_BRK_2BAR: {
          anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
          anchorDate: '2026-11-19',
          avwap: 112.5,
          distancePct: 1.33,
          retestState: 'RETEST_RECLAIM' as const,
          barsSinceAnchor: 6,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
        SWING_LOW20_2BAR: {
          anchorType: 'SWING_LOW20_2BAR' as const,
          anchorDate: '2026-11-05',
          avwap: 109,
          distancePct: 4.59,
          retestState: 'ABOVE' as const,
          barsSinceAnchor: 20,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
      },
      primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
      primaryAvwap: 112.5,
      primaryDistancePct: 1.33,
      primaryRetestState: 'RETEST_RECLAIM' as const,
    };

    const radarBase = {
      companyName: 'Test Co',
      providerSector: 'Pharma',
      closePrice: 114,
      changePct: 1.5,
      ema21: 111,
      ema44: 108,
      delivPer: 58,
      rvol: 1.6,
      confidenceScore: 82,
      actionStance: 'BUY_IN_ZONE',
      swingTier: 'TIER_1_READY',
    } as unknown as SwingRadarItem;

    const upcomingBase = {
      companyName: 'Res Co',
      sector: 'IT',
      isIpo: false,
      nextResultDate: '',
      resultPriority: 'UNKNOWN',
      resultSource: 'UNAVAILABLE',
      isResultEstimate: false,
      resultDateStatus: 'UNAVAILABLE',
      resultPolarity3M: 'UNKNOWN',
      result3MReason: '',
      rejectionGate: 'PASS',
      profitGrowthPct: null,
      revenueGrowthPct: null,
      epsPrev: null,
      epsCurr: null,
      closePrice: 114,
      changePct: 1.2,
      swingTier: 'TIER_1_READY',
      deliveryCategory: 'A_AND_B',
      delivPer: 58,
      rvol: 1.4,
      delivQtyRatio: 1.3,
      uTurnStatus: null,
      fundamentalCoverage: 'FULL',
      fundamentalFreshness: 'FRESH',
      bulkBlockNetCr: 0,
      bulkBlockDealsCount: 0,
      catalystStatus: 'FILINGS_UNAVAILABLE',
      avwapProxyState: 'RETEST_RECLAIM',
      activeCapTier: 'CAP_55',
    } as unknown as UpcomingResultStockItem;

    const built = buildDailyEodDigestPayload({
      sessionDate: '2026-11-25',
      marketRegime: 'ACCUMULATION',
      sectorSummary: 'Pharma: +1.2% (LEADING)',
      swingRadarItems: [
        { ...radarBase, symbol: 'CLEANCO' },
        { ...radarBase, symbol: 'RESCO' },
        { ...radarBase, symbol: 'GAPCO' },
        { ...radarBase, symbol: 'SPAL' },
      ],
      upcomingResultItems: [
        { ...upcomingBase, symbol: 'RESCO', daysToResult: null },
        { ...upcomingBase, symbol: 'GAPCO', daysToResult: 4 },
      ],
      behaviorLedger: {
        CLEANCO: {
          symbol: 'CLEANCO',
          asOfDate: '2026-11-25',
          typicalPullbackDepthPct: 2.1,
          recoverySessionsMedian: 2,
          normalDeliveryBaselinePct: 50,
          spikeDeliveryDeviationPct: 10,
          mfeMaeHistory: {
            t1: { avgMfe: 2, avgMae: -1, sampleSize: 8 },
            t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 8 },
            t5: { avgMfe: 6, avgMae: -2, sampleSize: 8 },
            t21: { avgMfe: 10, avgMae: -3, sampleSize: 8 },
          },
          slFailurePatternRate: 20,
          supportBehavior: {
            medianPullbackDepthPct: 2.1,
            p75PullbackDepthPct: 3.0,
            medianRecoverySessions: 2,
            slFailureRatePct: 20,
            fastSl1to2dSharePct: 10,
            whipsawPos21SharePct: 5,
            sampleSize: 8,
            sampleFlag: 'OK',
          },
          avwapProxy: cleanAvwap,
          lowSample: false,
          status: 'OK',
        },
        RESCO: {
          symbol: 'RESCO',
          asOfDate: '2026-11-25',
          typicalPullbackDepthPct: 2.1,
          recoverySessionsMedian: 2,
          normalDeliveryBaselinePct: 50,
          spikeDeliveryDeviationPct: 10,
          mfeMaeHistory: {
            t1: { avgMfe: 2, avgMae: -1, sampleSize: 8 },
            t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 8 },
            t5: { avgMfe: 6, avgMae: -2, sampleSize: 8 },
            t21: { avgMfe: 10, avgMae: -3, sampleSize: 8 },
          },
          slFailurePatternRate: 20,
          supportBehavior: {
            medianPullbackDepthPct: 2.1,
            p75PullbackDepthPct: 3.0,
            medianRecoverySessions: 2,
            slFailureRatePct: 20,
            fastSl1to2dSharePct: 10,
            whipsawPos21SharePct: 5,
            sampleSize: 8,
            sampleFlag: 'OK',
          },
          avwapProxy: cleanAvwap,
          lowSample: false,
          status: 'OK',
        },
      },
      historyBySymbol,
      announcementsSnapshot: null,
    });

    // CLEANCO stays in main items with FILINGS_UNAVAILABLE cap preserved (55%)
    assert.deepEqual(
      built.items.map((i) => i.symbol),
      ['CLEANCO']
    );
    assert.equal(built.items[0]?.capTier, 'CAP_55');
    // RESCO is isolated in eventRiskItems with null daysToResult preserved
    assert.deepEqual(
      built.eventRiskItems?.map((i) => i.symbol),
      ['RESCO']
    );
    assert.equal(built.eventRiskItems?.[0]?.daysToResult, null);
    // GAPCO and SPAL are excluded from both sections
    assert.ok(built.quarantinedSymbols && Array.from(built.quarantinedSymbols).includes('GAPCO'));
    assert.ok(built.quarantinedSymbols && Array.from(built.quarantinedSymbols).includes('SPAL'));

    const rendered = partitionAndFormatDailyEodDigest(built);
    assert.ok(rendered.mainSectionText.includes('CLEANCO'));
    assert.ok(rendered.eventRiskSectionText.includes('RESCO: Result: Date Unavailable'));
    assert.equal(rendered.eventRiskSectionText.includes('0 din baad'), false);
    assert.equal(rendered.text.includes('GAPCO'), false);
    assert.equal(rendered.text.includes('SPAL'), false);
  });

  it('copies SwingRadar & Event Risk universe labels, FNO_EXPIRY_WEEK_REMINDER (16.57% Day 1-2 fast-SL), SHADOW_UNVERIFIED, and PIT_UNVERIFIED context', () => {
    const makeBars = (symbol: string): DailyBhavRow[] => {
      const bars: DailyBhavRow[] = [];
      for (let i = 0; i < 25; i++) {
        const day = String(i + 1).padStart(2, '0');
        const date = `2026-12-${day}`;
        const close = 102 + i * 0.5;
        bars.push({
          date,
          symbol,
          series: 'EQ',
          open: close - 1,
          high: close + 2,
          low: close - 2,
          close,
          prevClose: close - 0.5,
          avgPrice: close,
          volume: i === 18 ? 600_000 : 120_000,
          turnoverLacs: 1500,
          trades: 400,
          delivQty: 70_000,
          delivPer: 58,
        });
      }
      return bars;
    };

    const cleanAvwap = {
      proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
      asOfDate: '2026-12-21',
      closePrice: 112,
      sampleFlag: 'OK' as const,
      status: 'OK' as const,
      anchors: {
        HIGH_RVOL_BRK_2BAR: {
          anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
          anchorDate: '2026-12-19',
          avwap: 111.0,
          distancePct: 0.9,
          retestState: 'RETEST_RECLAIM' as const,
          barsSinceAnchor: 2,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
        SWING_LOW20_2BAR: {
          anchorType: 'SWING_LOW20_2BAR' as const,
          anchorDate: '2026-12-05',
          avwap: 108,
          distancePct: 3.7,
          retestState: 'ABOVE' as const,
          barsSinceAnchor: 16,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
      },
      primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
      primaryAvwap: 111.0,
      primaryDistancePct: 0.9,
      primaryRetestState: 'RETEST_RECLAIM' as const,
    };

    const makeLedgerRec = (symbol: string) => ({
      symbol,
      asOfDate: '2026-12-21',
      typicalPullbackDepthPct: 2.0,
      recoverySessionsMedian: 2,
      normalDeliveryBaselinePct: 50,
      spikeDeliveryDeviationPct: 10,
      mfeMaeHistory: {
        t1: { avgMfe: 2, avgMae: -1, sampleSize: 8 },
        t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 8 },
        t5: { avgMfe: 6, avgMae: -2, sampleSize: 8 },
        t21: { avgMfe: 10, avgMae: -3, sampleSize: 8 },
      },
      slFailurePatternRate: 18,
      supportBehavior: {
        medianPullbackDepthPct: 2.0,
        p75PullbackDepthPct: 2.8,
        medianRecoverySessions: 2,
        slFailureRatePct: 18,
        fastSl1to2dSharePct: 9,
        whipsawPos21SharePct: 5,
        sampleSize: 8,
        sampleFlag: 'OK' as const,
      },
      avwapProxy: cleanAvwap,
      lowSample: false,
      status: 'OK' as const,
    });

    const radarBase = {
      companyName: 'Test Co',
      providerSector: 'Chemicals',
      closePrice: 112,
      changePct: 1.5,
      ema21: 110,
      ema44: 107,
      delivPer: 58,
      rvol: 1.6,
      confidenceScore: 76,
      actionStance: 'BUY_IN_ZONE',
      swingTier: 'TIER_1_READY',
    } as unknown as SwingRadarItem;

    const upcomingBase = {
      companyName: 'Event Co',
      sector: 'Financial Services',
      isIpo: false,
      nextResultDate: '',
      resultPriority: 'UNKNOWN',
      resultSource: 'UNAVAILABLE',
      isResultEstimate: false,
      resultDateStatus: 'UNAVAILABLE',
      resultPolarity3M: 'UNKNOWN',
      result3MReason: '',
      rejectionGate: 'PASS',
      profitGrowthPct: null,
      revenueGrowthPct: null,
      epsPrev: null,
      epsCurr: null,
      closePrice: 112,
      changePct: 1.1,
      swingTier: 'TIER_1_READY',
      deliveryCategory: 'A_AND_B',
      delivPer: 58,
      rvol: 1.4,
      delivQtyRatio: 1.3,
      uTurnStatus: null,
      fundamentalCoverage: 'FULL',
      fundamentalFreshness: 'FRESH',
      bulkBlockNetCr: 0,
      bulkBlockDealsCount: 0,
      catalystStatus: 'FILINGS_UNAVAILABLE',
      avwapProxyState: 'RETEST_RECLAIM',
      activeCapTier: 'CAP_55',
    } as unknown as UpcomingResultStockItem;

    const built = buildDailyEodDigestPayload({
      sessionDate: '2026-12-21',
      marketRegime: 'ACCUMULATION',
      sectorSummary: 'Chemicals: +1.2% (LEADING)',
      swingRadarItems: [
        {
          ...radarBase,
          symbol: 'PRIVISCL',
          displayLabel: '[N500-CASH]',
          isFno: false,
          universePitStatus: 'PIT_ALIGNED',
          brainDiagnostic: {
            observationVerdict: { status: 'PROVEN_READY' },
            effectiveConfidenceCap: 65,
          },
        } as SwingRadarItem,
        {
          ...radarBase,
          symbol: 'RELIANCE',
          displayLabel: '[F&O]',
          isFno: true,
          universePitStatus: 'PIT_UNVERIFIED',
          brainDiagnostic: {
            observationVerdict: { status: 'SHADOW_UNVERIFIED' },
            effectiveConfidenceCap: 50,
          },
        } as SwingRadarItem,
      ],
      upcomingResultItems: [
        { ...upcomingBase, symbol: 'MARICO', daysToResult: 6 },
        { ...upcomingBase, symbol: 'POONAWALLA', daysToResult: null },
      ],
      behaviorLedger: {
        PRIVISCL: makeLedgerRec('PRIVISCL'),
        RELIANCE: makeLedgerRec('RELIANCE'),
        MARICO: makeLedgerRec('MARICO'),
        POONAWALLA: makeLedgerRec('POONAWALLA'),
      },
      historyBySymbol: new Map<string, DailyBhavRow[]>([
        ['PRIVISCL', makeBars('PRIVISCL')],
        ['RELIANCE', makeBars('RELIANCE')],
        ['MARICO', makeBars('MARICO')],
        ['POONAWALLA', makeBars('POONAWALLA')],
      ]),
      announcementsSnapshot: null,
    });

    const rendered = partitionAndFormatDailyEodDigest(built);
    assert.ok(rendered.text.includes('(Hinglish Brain)'));
    assert.ok(rendered.mainSectionText.includes('PRIVISCL [N500-CASH]:'));
    assert.ok(rendered.mainSectionText.includes('RELIANCE [F&O] [Expiry Week Guard: 16.57% Day 1-2 Fast-SL Risk] [Shadow Testing: Max 50% Limit — Abhi Proof Pending] [PIT Unverified]:'));
    assert.ok(rendered.eventRiskSectionText.includes('MARICO [F&O] [Expiry Week Guard: 16.57% Day 1-2 Fast-SL Risk]: Result 6 din baad'));
    assert.ok(rendered.eventRiskSectionText.includes('POONAWALLA [N500-CASH]: Result: Date Unavailable'));
  });

  it('splits messages cleanly under Telegram 4096-char limit without truncating sections', () => {
    const longLines = Array.from({ length: 120 }, (_, i) => `  - STOCK_${i}: detail line padding for telegram length test ${i}`).join('\n');
    const chunks = splitTelegramMessage(longLines, 1200);
    assert.ok(chunks.length >= 4);
    for (const c of chunks) {
      assert.ok(c.length <= 1250);
      assert.ok(c.length <= 4096);
    }
    assert.ok(chunks[0].startsWith('[Part 1/'));
    assert.ok(chunks.some((c) => c.includes('STOCK_0')));
    assert.ok(chunks.some((c) => c.includes('STOCK_119')));
  });

  it('surfaces PIT-valid 12M BrokerCallShadowNote in EOD Digest without overwriting swing T1/T2 or exceeding 4000-char chunks', () => {
    const makeBars = (symbol: string): DailyBhavRow[] => {
      const bars: DailyBhavRow[] = [];
      for (let i = 0; i < 25; i++) {
        const day = String(i + 1).padStart(2, '0');
        const close = 1000 + i * 2;
        bars.push({
          date: `2026-12-${day}`,
          symbol,
          series: 'EQ',
          open: close - 3,
          high: close + 4,
          low: close - 4,
          close,
          prevClose: close - 2,
          avgPrice: close,
          volume: i === 18 ? 600_000 : 120_000,
          turnoverLacs: 2000,
          trades: 500,
          delivQty: 70_000,
          delivPer: 58,
        });
      }
      return bars;
    };

    const cleanAvwap = {
      proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
      asOfDate: '2026-12-21',
      closePrice: 1040,
      sampleFlag: 'OK' as const,
      status: 'OK' as const,
      anchors: {
        HIGH_RVOL_BRK_2BAR: {
          anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
          anchorDate: '2026-12-19',
          avwap: 1030,
          distancePct: 0.97,
          retestState: 'RETEST_RECLAIM' as const,
          barsSinceAnchor: 2,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
        SWING_LOW20_2BAR: {
          anchorType: 'SWING_LOW20_2BAR' as const,
          anchorDate: '2026-12-05',
          avwap: 1000,
          distancePct: 4.0,
          retestState: 'ABOVE' as const,
          barsSinceAnchor: 16,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
      },
      primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
      primaryAvwap: 1030,
      primaryDistancePct: 0.97,
      primaryRetestState: 'RETEST_RECLAIM' as const,
    };

    const makeLedgerRec = (symbol: string) => ({
      symbol,
      asOfDate: '2026-12-21',
      typicalPullbackDepthPct: 2.0,
      recoverySessionsMedian: 2,
      normalDeliveryBaselinePct: 50,
      spikeDeliveryDeviationPct: 10,
      mfeMaeHistory: {
        t1: { avgMfe: 2, avgMae: -1, sampleSize: 8 },
        t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 8 },
        t5: { avgMfe: 6, avgMae: -2, sampleSize: 8 },
        t21: { avgMfe: 10, avgMae: -3, sampleSize: 8 },
      },
      slFailurePatternRate: 18,
      supportBehavior: {
        medianPullbackDepthPct: 2.0,
        p75PullbackDepthPct: 2.8,
        medianRecoverySessions: 2,
        slFailureRatePct: 18,
        fastSl1to2dSharePct: 9,
        whipsawPos21SharePct: 5,
        sampleSize: 8,
        sampleFlag: 'OK' as const,
      },
      avwapProxy: cleanAvwap,
      lowSample: false,
      status: 'OK' as const,
    });

    const radarItem = {
      symbol: 'TESTCO',
      companyName: 'Test Co Ltd',
      providerSector: 'Chemicals',
      closePrice: 4180,
      changePct: 2.1,
      ema21: 4050,
      ema44: 3920,
      delivPer: 58,
      rvol: 1.7,
      confidenceScore: 80,
      actionStance: 'BUY_IN_ZONE',
      swingTier: 'TIER_1_READY',
      displayLabel: '[N500-CASH]',
      isFno: false,
      universePitStatus: 'PIT_ALIGNED',
      tradePlan: {
        entryLow: 4100,
        entryHigh: 4190,
        stopLoss: 3950,
        target1: 4380,
        target2: 4550,
        riskRewardRatio: 2.1,
      },
      brainDiagnostic: {
        observationVerdict: { status: 'SHADOW_UNVERIFIED' },
        effectiveConfidenceCap: 50,
      },
    } as unknown as SwingRadarItem;

    const futureOnlyItem = {
      ...radarItem,
      symbol: 'FUTURECO',
      companyName: 'Future Co Ltd',
    } as unknown as SwingRadarItem;

    const newsItemsBySymbol = new Map([
      [
        'TESTCO',
        [
          {
            symbol: 'TESTCO',
            headline: 'TESTCO: Buy or sell? Check before Monday',
            source: 'LiveMint',
            dateIso: '2026-12-21',
          },
          {
            symbol: 'TESTCO',
            headline: 'Motilal Oswal initiates Buy on TESTCO with target price at Rs 4,850',
            source: 'Business Standard',
            dateIso: '2026-12-21',
          },
          {
            symbol: 'TESTCO',
            headline: 'Jefferies hikes TESTCO target price to Rs 5,100 with Buy rating',
            source: 'Business Standard',
            dateIso: '2026-12-22', // Future-dated > asOfDate: must be dropped
          },
        ],
      ],
      [
        'FUTURECO',
        [
          {
            symbol: 'FUTURECO',
            headline: 'Kotak Neo upgrades FUTURECO to Buy, target Rs 5,000',
            source: 'Economic Times',
            dateIso: '2026-12-22', // Future-dated > asOfDate: must be dropped
          },
        ],
      ],
    ]);

    const built = buildDailyEodDigestPayload({
      sessionDate: '2026-12-21',
      marketRegime: 'CAUTION_50_PCT',
      sectorSummary: 'Chemicals +1.4% (Weekly: Leading)',
      swingRadarItems: [radarItem, futureOnlyItem],
      upcomingResultItems: [],
      behaviorLedger: {
        TESTCO: makeLedgerRec('TESTCO'),
        FUTURECO: makeLedgerRec('FUTURECO'),
      },
      historyBySymbol: new Map([
        ['TESTCO', makeBars('TESTCO')],
        ['FUTURECO', makeBars('FUTURECO')],
      ]),
      announcementsSnapshot: null,
      newsItemsBySymbol,
    });

    // Horizon separation: swing Entry/T1/T2 must NOT be overwritten by 12M broker target 4850
    const testEntry = built.items.find((i) => i.symbol === 'TESTCO');
    assert.ok(testEntry);
    assert.equal(testEntry.entryLow, 4100);
    assert.equal(testEntry.entryHigh, 4190);
    assert.equal(testEntry.target1, 4380);
    assert.equal(testEntry.target2, 4550);
    assert.equal(testEntry.shadowConfidenceCap, 50);
    assert.equal(testEntry.brokerCallShadow?.brokerTarget12m, 4850);
    assert.equal(testEntry.brokerCallShadow?.verified, false);
    assert.equal(testEntry.brokerCallShadow?.horizon, '12M_INSTITUTIONAL_SHADOW');

    // Future-dated broker note on FUTURECO must be rejected
    const futEntry = built.items.find((i) => i.symbol === 'FUTURECO');
    assert.ok(futEntry);
    assert.equal(futEntry.brokerCallShadow, undefined);

    const rendered = partitionAndFormatDailyEodDigest(built);
    assert.ok(
      rendered.mainSectionText.includes(
        'Broker View (12M Shadow): Motilal Oswal — BUY ₹4,850 (2026-12-21, Swing T1/T2 se alag)'
      )
    );
    assert.equal(rendered.text.includes('5,100'), false);
    assert.equal(rendered.text.includes('5,000'), false);
    assert.ok(rendered.mainSectionText.includes('T1: ₹4,380 | T2: ₹4,550'));

    // Chunking invariant <= 4,000 chars even with repeated shadow lines
    const repeatedText = Array.from({ length: 20 }, () => rendered.text).join('\n');
    const chunks = splitTelegramMessage(repeatedText, 4000);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 4096);
    }
  });

  it('excludes future-dated (> asOfDate) and undated/unparseable filings while retaining <= asOfDate filings in EOD Digest', () => {
    const makeBars = (symbol: string): DailyBhavRow[] => {
      const bars: DailyBhavRow[] = [];
      for (let i = 0; i < 25; i++) {
        const day = String(i + 1).padStart(2, '0');
        const close = 4100 + i * 3;
        bars.push({
          date: `2026-12-${day}`,
          symbol,
          series: 'EQ',
          open: close - 10,
          high: close + 15,
          low: close - 15,
          close,
          prevClose: close - 3,
          avgPrice: close,
          volume: i === 18 ? 500_000 : 100_000,
          turnoverLacs: 2500,
          trades: 500,
          delivQty: 60_000,
          delivPer: 58,
        });
      }
      return bars;
    };

    const cleanAvwap = {
      proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
      asOfDate: '2026-12-21',
      closePrice: 4180,
      sampleFlag: 'OK' as const,
      status: 'OK' as const,
      anchors: {
        HIGH_RVOL_BRK_2BAR: {
          anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
          anchorDate: '2026-12-19',
          avwap: 4120,
          distancePct: 1.46,
          retestState: 'RETEST_RECLAIM' as const,
          barsSinceAnchor: 2,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
        SWING_LOW20_2BAR: {
          anchorType: 'SWING_LOW20_2BAR' as const,
          anchorDate: '2026-12-05',
          avwap: 4050,
          distancePct: 3.21,
          retestState: 'ABOVE' as const,
          barsSinceAnchor: 16,
          holdConfirmed2Bar: true,
          sampleFlag: 'OK' as const,
        },
      },
      primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
      primaryAvwap: 4120,
      primaryDistancePct: 1.46,
      primaryRetestState: 'RETEST_RECLAIM' as const,
    };

    const makeLedgerRec = (symbol: string) => ({
      symbol,
      asOfDate: '2026-12-21',
      typicalPullbackDepthPct: 2.0,
      recoverySessionsMedian: 2,
      normalDeliveryBaselinePct: 50,
      spikeDeliveryDeviationPct: 10,
      mfeMaeHistory: {
        t1: { avgMfe: 2, avgMae: -1, sampleSize: 8 },
        t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 8 },
        t5: { avgMfe: 6, avgMae: -2, sampleSize: 8 },
        t21: { avgMfe: 10, avgMae: -3, sampleSize: 8 },
      },
      slFailurePatternRate: 18,
      supportBehavior: {
        medianPullbackDepthPct: 2.0,
        p75PullbackDepthPct: 2.8,
        medianRecoverySessions: 2,
        slFailureRatePct: 18,
        fastSl1to2dSharePct: 9,
        whipsawPos21SharePct: 5,
        sampleSize: 8,
        sampleFlag: 'OK' as const,
      },
      avwapProxy: cleanAvwap,
      lowSample: false,
      status: 'OK' as const,
    });

    const radarBase = {
      companyName: 'Test Co',
      providerSector: 'Chemicals',
      closePrice: 4181.2,
      changePct: 5.64,
      ema21: 4050,
      ema44: 3920,
      delivPer: 59.8,
      rvol: 4.5,
      confidenceScore: 80,
      actionStance: 'BUY_IN_ZONE',
      swingTier: 'TIER_1_READY',
      displayLabel: '[N500-CASH]',
      isFno: false,
      universePitStatus: 'PIT_ALIGNED',
    } as unknown as SwingRadarItem;

    const upcomingBase = {
      companyName: 'Event Co',
      sector: 'Financial Services',
      isIpo: false,
      nextResultDate: '',
      resultPriority: 'UNKNOWN',
      resultSource: 'UNAVAILABLE',
      isResultEstimate: false,
      resultDateStatus: 'OFFICIAL',
      resultPolarity3M: 'UNKNOWN',
      result3MReason: '',
      rejectionGate: 'PASS',
      profitGrowthPct: null,
      revenueGrowthPct: null,
      epsPrev: null,
      epsCurr: null,
      closePrice: 1200,
      changePct: 1.1,
      swingTier: 'TIER_1_READY',
      deliveryCategory: 'A_AND_B',
      delivPer: 58,
      rvol: 1.4,
      delivQtyRatio: 1.3,
      uTurnStatus: null,
      fundamentalCoverage: 'FULL',
      fundamentalFreshness: 'FRESH',
      bulkBlockNetCr: 0,
      bulkBlockDealsCount: 0,
      catalystStatus: 'NONE',
      avwapProxyState: 'ABOVE',
      activeCapTier: 'CAP_55',
    } as unknown as UpcomingResultStockItem;

    const built = buildDailyEodDigestPayload({
      sessionDate: '2026-12-21',
      marketRegime: 'CAUTION_50_PCT',
      sectorSummary: 'Chemicals +1.4% (Weekly: Leading)',
      swingRadarItems: [
        {
          ...radarBase,
          symbol: 'PRIVISCL',
          // Undated/future fallback items on SwingRadarItem must also fail closed
          catalystsAndAnnouncements: {
            recentItems: [
              {
                dateIso: '2026-12-22',
                kind: 'ANNOUNCEMENT',
                title: 'Leak future radar recentItem 2026-12-22',
                source: 'NSE',
                sentiment: 'NEUTRAL',
              },
            ],
          },
        } as unknown as SwingRadarItem,
        {
          ...radarBase,
          symbol: 'VALIDCO',
        } as unknown as SwingRadarItem,
      ],
      upcomingResultItems: [{ ...upcomingBase, symbol: 'MARICO', daysToResult: 6 }],
      behaviorLedger: {
        PRIVISCL: makeLedgerRec('PRIVISCL'),
        VALIDCO: makeLedgerRec('VALIDCO'),
        MARICO: makeLedgerRec('MARICO'),
      },
      historyBySymbol: new Map([
        ['PRIVISCL', makeBars('PRIVISCL')],
        ['VALIDCO', makeBars('VALIDCO')],
        ['MARICO', makeBars('MARICO')],
      ]),
      announcementsSnapshot: {
        generatedAtUtc: '2026-12-22T06:00:00.000Z',
        sourceMeta: {
          nseAnnouncementsStatus: 'OK',
          lastFetchedAt: '2026-12-22T06:00:00.000Z',
          scope: 'SHORTLIST_ONLY',
          asOfDate: '2026-12-22',
          shortlistCount: 3,
          fallbackChainUsed: ['NSE_ANNOUNCEMENTS'],
          circuitBreakerOpen: false,
          circuitCooldownUntilUtc: null,
          nseLastError: null,
          consecutiveFailures: 0,
        },
        totalFetched: 4,
        sources: [],
        items: [
          {
            id: 'PRIV_FUT',
            source: 'NSE_FILING',
            exchange: 'NSE',
            symbol: 'PRIVISCL',
            companyName: 'Privi Speciality',
            sector: 'Chemicals',
            headline: 'Credit Rating- New (Future Leak)',
            detail: 'Credit Rating- New',
            category: 'GENERAL_CORP',
            sentiment: 'NEUTRAL',
            isRoutineCompliance: false,
            isWeekendOrOffMarket: false,
            publishedAtUtc: '2026-12-22T05:31:00.000Z',
            publishedIstLabel: '2026-12-22 11:01 IST',
            verified: true,
          },
          {
            id: 'MARICO_UNDATED',
            source: 'NSE_FILING',
            exchange: 'NSE',
            symbol: 'MARICO',
            companyName: 'Marico Ltd',
            sector: 'FMCG',
            headline: 'Undated filing must fail closed',
            detail: 'Undated filing',
            category: 'GENERAL_CORP',
            sentiment: 'NEUTRAL',
            isRoutineCompliance: false,
            isWeekendOrOffMarket: false,
            publishedAtUtc: null,
            publishedIstLabel: 'UNAVAILABLE',
            verified: true,
          },
          {
            id: 'VALIDCO_PIT',
            source: 'NSE_FILING',
            exchange: 'NSE',
            symbol: 'VALIDCO',
            companyName: 'Valid Co',
            sector: 'Chemicals',
            headline: 'VALIDCO wins ₹400 Cr export contract',
            detail: 'Order win',
            category: 'ORDER_WIN',
            sentiment: 'POSITIVE',
            isRoutineCompliance: false,
            isWeekendOrOffMarket: false,
            publishedAtUtc: '2026-12-21T09:00:00.000Z',
            publishedIstLabel: '2026-12-21 14:30 IST',
            verified: true,
          },
        ],
      } as unknown as NonNullable<Parameters<typeof buildDailyEodDigestPayload>[0]['announcementsSnapshot']>,
    });

    const privEntry = built.items.find((i) => i.symbol === 'PRIVISCL');
    assert.ok(privEntry);
    assert.equal(privEntry.headline, undefined);
    assert.equal(privEntry.catalystStatus, 'UNVERIFIED_SPIKE');

    const validEntry = built.items.find((i) => i.symbol === 'VALIDCO');
    assert.ok(validEntry);
    assert.equal(validEntry.headline, 'VALIDCO wins ₹400 Cr export contract');
    assert.equal(validEntry.headlineDate, '2026-12-21 14:30 IST');
    assert.equal(validEntry.catalystStatus, 'FILING_BACKED');

    const maricoEv = built.eventRiskItems?.find((i) => i.symbol === 'MARICO');
    assert.ok(maricoEv);
    assert.equal(maricoEv.headline, undefined);

    const rendered = partitionAndFormatDailyEodDigest(built);
    assert.equal(rendered.text.includes('2026-12-22'), false);
    assert.equal(rendered.text.includes('Credit Rating- New'), false);
    assert.equal(rendered.text.includes('Undated filing must fail closed'), false);
    assert.equal(rendered.text.includes('Leak future radar recentItem'), false);
    assert.ok(rendered.mainSectionText.includes('VALIDCO wins ₹400 Cr export contract (2026-12-21 14:30 IST)'));
  });
});
