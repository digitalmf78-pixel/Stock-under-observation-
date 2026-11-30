import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_QUOTE_AGE_MINUTES,
  evaluateQuoteFreshness,
  extractQuoteDateIst,
  getLastNseTradingSessionDate,
  isNseHolidayDate,
  isNseTradingSessionDate,
} from './quoteFreshness.ts';

describe('Live Quote Freshness Safety Check', () => {
  it('treats same-day IST quote during active trading as Live (no stale/closed badge)', () => {
    const now = new Date('2026-11-25T06:00:00Z'); // 2026-11-25 11:30 IST
    const marketTimeUnixSec = Math.floor(new Date('2026-11-25T05:59:00Z').getTime() / 1000);

    const res = evaluateQuoteFreshness({
      marketTimeUnixSec,
      marketTimeIst: '2026-11-25 11:29 IST',
      marketState: 'REGULAR',
      now,
    });

    assert.equal(res.isLive, true);
    assert.equal(res.isStale, false);
    assert.equal(res.isPreviousTradingDay, false);
    assert.equal(res.isSameTradingDay, true);
    assert.equal(res.isMarketClosed, false);
    assert.equal(res.marketSessionStatus, 'ACTIVE');
    assert.equal(res.badgeLabel, null);
    assert.equal(res.headerLabel, 'Current Live Price (vs EOD)');
  });

  it('flags previous-trading-day quote with STALE DATA badge and disables isLive', () => {
    const now = new Date('2026-11-25T04:00:00Z'); // 2026-11-25 09:30 IST
    const prevDayUnixSec = Math.floor(new Date('2026-11-24T09:59:00Z').getTime() / 1000); // 2026-11-24 15:29 IST

    const res = evaluateQuoteFreshness({
      lastUpdated: new Date(prevDayUnixSec * 1000).toISOString(),
      marketTimeUnixSec: prevDayUnixSec,
      marketTimeIst: '2026-11-24 15:29 IST',
      marketState: '',
      now,
    });

    assert.equal(res.isLive, false);
    assert.equal(res.isStale, true);
    assert.equal(res.isPreviousTradingDay, true);
    assert.equal(res.quoteDateIst, '2026-11-24');
    assert.equal(res.systemDateIst, '2026-11-25');
    assert.equal(res.badgeLabel, 'STALE DATA');
    assert.equal(res.headerLabel.toLowerCase().includes('live'), false);
  });

  it('compares API lastUpdated string directly against system date when unix sec is absent', () => {
    const now = new Date('2026-11-25T06:00:00Z'); // 2026-11-25 11:30 IST
    const oldSession = evaluateQuoteFreshness({
      lastUpdated: '2026-11-24T09:59:00Z',
      now,
    });
    assert.equal(oldSession.isLive, false);
    assert.equal(oldSession.isStale, true);
    assert.equal(oldSession.isPreviousTradingDay, true);
    assert.equal(oldSession.badgeLabel, 'STALE DATA');

    const currentSession = evaluateQuoteFreshness({
      lastUpdated: '2026-11-25T05:45:00Z',
      now,
    });
    assert.equal(currentSession.isLive, true);
    assert.equal(currentSession.isStale, false);
    assert.equal(currentSession.badgeLabel, null);
  });

  it('enforces max quote age within same calendar date so stale same-day quotes are not LIVE', () => {
    const now = new Date('2026-11-25T06:00:00Z'); // 2026-11-25 11:30 IST

    // 16 minutes old exceeds DEFAULT_MAX_QUOTE_AGE_MINUTES (15m)
    const stale16m = evaluateQuoteFreshness({
      lastUpdated: '2026-11-25T05:44:00Z',
      marketState: 'REGULAR',
      now,
    });
    assert.equal(DEFAULT_MAX_QUOTE_AGE_MINUTES, 15);
    assert.equal(stale16m.isLive, false);
    assert.equal(stale16m.isStale, true);
    assert.equal(stale16m.isSameTradingDay, true);
    assert.equal(stale16m.quoteAgeMinutes, 16);
    assert.equal(stale16m.badgeLabel, 'STALE DATA');

    // 2 hours old (09:30 IST quote checked at 11:30 IST)
    const stale2h = evaluateQuoteFreshness({
      lastUpdated: '25-Nov-2026 09:30:00',
      now,
    });
    assert.equal(stale2h.isLive, false);
    assert.equal(stale2h.isStale, true);
    assert.equal(stale2h.quoteAgeMinutes, 120);
    assert.equal(stale2h.badgeLabel, 'STALE DATA');

    // Date-only same-day value without time-of-day must NOT be LIVE during active trading
    const dateOnlyActive = evaluateQuoteFreshness({
      lastUpdated: '2026-11-25',
      marketDateIst: '2026-11-25',
      now,
    });
    assert.equal(dateOnlyActive.isLive, false);
    assert.equal(dateOnlyActive.isStale, true);
    assert.equal(dateOnlyActive.badgeLabel, 'STALE DATA');
  });

  it('parses NSE DD-MMM-YYYY timestamps accurately and detects prior trading day', () => {
    const now = new Date('2026-11-25T05:00:00Z'); // 2026-11-25 10:30 IST

    assert.equal(
      extractQuoteDateIst({ timestamp: '24-Nov-2026 15:30:00' }),
      '2026-11-24'
    );

    const res = evaluateQuoteFreshness({
      lastUpdated: '24-Nov-2026 15:30:00',
      now,
    });

    assert.equal(res.isLive, false);
    assert.equal(res.isStale, true);
    assert.equal(res.isPreviousTradingDay, true);
    assert.equal(res.badgeLabel, 'STALE DATA');
  });

  it('distinguishes closed market (pre-market & post-close with or without marketState) from stale quotes', () => {
    // Post-close (16:30 IST) with explicit CLOSED marketState
    const postCloseNow = new Date('2026-11-25T11:00:00Z'); // 2026-11-25 16:30 IST
    const explicitClosed = evaluateQuoteFreshness({
      lastUpdated: '2026-11-25 15:30 IST',
      marketState: 'CLOSED',
      now: postCloseNow,
    });
    assert.equal(explicitClosed.isLive, false);
    assert.equal(explicitClosed.isStale, false);
    assert.equal(explicitClosed.isMarketClosed, true);
    assert.equal(explicitClosed.marketSessionStatus, 'POST_CLOSE');
    assert.equal(explicitClosed.badgeLabel, 'CLOSED');
    assert.equal(explicitClosed.headerLabel.toLowerCase().includes('live'), false);

    // Post-close (16:30 IST) WITHOUT explicit marketState (e.g. NSE API) still detects CLOSED
    const implicitClosed = evaluateQuoteFreshness({
      lastUpdated: '25-Nov-2026 15:29:00',
      now: postCloseNow,
    });
    assert.equal(implicitClosed.isLive, false);
    assert.equal(implicitClosed.isStale, false);
    assert.equal(implicitClosed.isMarketClosed, true);
    assert.equal(implicitClosed.badgeLabel, 'CLOSED');

    // Post-close with stalled intraday quote from 11:15 IST (< 15:00 IST) -> STALE DATA
    const stalledPostClose = evaluateQuoteFreshness({
      lastUpdated: '25-Nov-2026 11:15:00',
      now: postCloseNow,
    });
    assert.equal(stalledPostClose.isLive, false);
    assert.equal(stalledPostClose.isStale, true);
    assert.equal(stalledPostClose.badgeLabel, 'STALE DATA');

    // Pre-market (08:45 IST on 2026-11-25) with last completed session EOD (2026-11-23, since 2026-11-24 was holiday)
    const preMarketNow = new Date('2026-11-25T03:15:00Z'); // 2026-11-25 08:45 IST
    const preMarket = evaluateQuoteFreshness({
      lastUpdated: '23-Nov-2026 15:29:00',
      now: preMarketNow,
    });
    assert.equal(preMarket.isLive, false);
    assert.equal(preMarket.isStale, false);
    assert.equal(preMarket.isMarketClosed, true);
    assert.equal(preMarket.marketSessionStatus, 'PRE_MARKET');
    assert.equal(preMarket.badgeLabel, 'CLOSED');
  });

  it('fails safe with STALE DATA when API lastUpdated/timestamp is missing or unparseable', () => {
    const now = new Date('2026-11-25T06:00:00Z');
    const res = evaluateQuoteFreshness({
      lastUpdated: '',
      marketTimeIst: '',
      timestamp: '',
      marketState: 'CLOSED',
      now,
    });

    assert.equal(res.isLive, false);
    assert.equal(res.isStale, true);
    assert.equal(res.quoteDateIst, null);
    assert.equal(res.badgeLabel, 'STALE DATA');
    assert.equal(res.headerLabel.toLowerCase().includes('live'), false);

    const invalidStr = evaluateQuoteFreshness({
      lastUpdated: 'N/A',
      marketState: 'REGULAR',
      now,
    });
    assert.equal(invalidStr.isLive, false);
    assert.equal(invalidStr.isStale, true);
    assert.equal(invalidStr.badgeLabel, 'STALE DATA');
  });

  it('handles weekends, NSE holidays, and special sessions using the NSE trading calendar', () => {
    assert.equal(isNseHolidayDate('2026-11-24'), true);
    assert.equal(isNseTradingSessionDate('2026-11-24'), false);
    assert.equal(getLastNseTradingSessionDate('2026-11-25'), '2026-11-23');
    // Muhurat Trading special session on Sunday 2026-11-08
    assert.equal(isNseTradingSessionDate('2026-11-08'), true);

    // Sunday 2026-11-29 with Friday 2026-11-27 EOD quote -> CLOSED (not STALE)
    const sundayNow = new Date('2026-11-29T06:00:00Z');
    const sundayFriEod = evaluateQuoteFreshness({
      lastUpdated: '27-Nov-2026 15:29:00',
      now: sundayNow,
    });
    assert.equal(sundayFriEod.isLive, false);
    assert.equal(sundayFriEod.isStale, false);
    assert.equal(sundayFriEod.isWeekend, true);
    assert.equal(sundayFriEod.marketSessionStatus, 'WEEKEND');
    assert.equal(sundayFriEod.badgeLabel, 'CLOSED');

    // Sunday 2026-11-29 with older Thursday 2026-11-26 quote -> STALE DATA
    const sundayStale = evaluateQuoteFreshness({
      lastUpdated: '26-Nov-2026 15:29:00',
      now: sundayNow,
    });
    assert.equal(sundayStale.isLive, false);
    assert.equal(sundayStale.isStale, true);
    assert.equal(sundayStale.badgeLabel, 'STALE DATA');

    // NSE Holiday 2026-11-24 (auto-detected from NSE calendar without needing isHoliday flag)
    const holidayNow = new Date('2026-11-24T06:00:00Z');
    const holidayMonEod = evaluateQuoteFreshness({
      lastUpdated: '23-Nov-2026 15:29:00',
      now: holidayNow,
    });
    assert.equal(holidayMonEod.isLive, false);
    assert.equal(holidayMonEod.isStale, false);
    assert.equal(holidayMonEod.isHoliday, true);
    assert.equal(holidayMonEod.marketSessionStatus, 'HOLIDAY');
    assert.equal(holidayMonEod.badgeLabel, 'CLOSED');

    // NSE Holiday 2026-11-24 with older Friday 2026-11-20 quote -> STALE DATA
    const holidayStale = evaluateQuoteFreshness({
      lastUpdated: '20-Nov-2026 15:29:00',
      now: holidayNow,
    });
    assert.equal(holidayStale.isLive, false);
    assert.equal(holidayStale.isStale, true);
    assert.equal(holidayStale.badgeLabel, 'STALE DATA');
  });
});

