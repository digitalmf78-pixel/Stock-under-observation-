import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePreMarketAndIntradaySetup,
  radarQuoteTime,
  computeTimeAdjustedVolumePace,
  getIndianMarketSessionInfo,
} from './swingRadarLivePace.ts';

test('getIndianMarketSessionInfo classifies weekend, holiday, pre-market, open, and post-market windows', () => {
  // Saturday Dec 12 2026 11:00 IST (05:30 UTC)
  const sat = getIndianMarketSessionInfo(new Date('2026-12-12T05:30:00Z'));
  assert.equal(sat.sessionWindow, 'WEEKEND');
  assert.equal(sat.isWeekend, true);
  assert.equal(sat.isOpen, false);

  // Market Holiday: Republic Day 2026-01-26 11:00 IST (05:30 UTC)
  const repDay = getIndianMarketSessionInfo(new Date('2026-01-26T05:30:00Z'));
  assert.equal(repDay.sessionWindow, 'HOLIDAY');
  assert.equal(repDay.isHoliday, true);

  // Monday Dec 14 2026 09:08 IST (03:38 UTC) -> PRE_MARKET
  const preOpen = getIndianMarketSessionInfo(new Date('2026-12-14T03:38:00Z'));
  assert.equal(preOpen.sessionWindow, 'PRE_MARKET');
  assert.equal(preOpen.isPreMarket, true);

  // Monday Dec 14 2026 10:30 IST (05:00 UTC) -> OPEN
  const openSession = getIndianMarketSessionInfo(new Date('2026-12-14T05:00:00Z'));
  assert.equal(openSession.sessionWindow, 'OPEN');
  assert.equal(openSession.isOpen, true);
  assert.equal(openSession.elapsedMinutes, 75);

  // Monday Dec 14 2026 16:00 IST (10:30 UTC) -> POST_MARKET
  const postSession = getIndianMarketSessionInfo(new Date('2026-12-14T10:30:00Z'));
  assert.equal(postSession.sessionWindow, 'POST_MARKET');
  assert.equal(postSession.isPostMarket, true);
});

test('evaluatePreMarketAndIntradaySetup handles Weekend Prep, Positive Catalyst, Negative Risk & Sympathy Watch', () => {
  const sunday = new Date('2026-12-13T05:30:00Z');

  const posCat = evaluatePreMarketAndIntradaySetup({
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    hasWeekendCatalyst: true,
    weekendCatalystSentiment: 'POSITIVE',
    dateOverride: sunday,
  });
  assert.equal(posCat.signal, 'PRE_OPEN_CATALYST_ALIGN');
  assert.equal(posCat.tone, 'emerald');

  const negCat = evaluatePreMarketAndIntradaySetup({
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    hasWeekendCatalyst: true,
    weekendCatalystSentiment: 'NEGATIVE',
    dateOverride: sunday,
  });
  assert.equal(negCat.signal, 'PRICED_IN_RISK');
  assert.equal(negCat.tone, 'rose');

  const sympathy = evaluatePreMarketAndIntradaySetup({
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    isSympathyPeer: true,
    dateOverride: sunday,
  });
  assert.equal(sympathy.signal, 'SYMPATHY_WATCH');
  assert.equal(sympathy.tone, 'blue');

  const prep = evaluatePreMarketAndIntradaySetup({
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    dateOverride: sunday,
  });
  assert.equal(prep.signal, 'WEEKEND_PREP');
});

test('evaluatePreMarketAndIntradaySetup detects Pre-Open Gap Extended vs Aligned via IEP', () => {
  const preOpen = new Date('2026-12-14T03:38:00Z'); // Mon 09:08 IST

  const extended = evaluatePreMarketAndIntradaySetup({
    preOpenIep: 325, // +8.3% above 300 entry (>4.5% chase cap)
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    hasWeekendCatalyst: true,
    weekendCatalystSentiment: 'POSITIVE',
    dateOverride: preOpen,
  });
  assert.equal(extended.signal, 'PRE_OPEN_EXTENDED_WAIT');
  assert.equal(extended.tone, 'amber');

  const aligned = evaluatePreMarketAndIntradaySetup({
    preOpenIep: 305, // +1.67% inside safe envelope
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    hasWeekendCatalyst: true,
    weekendCatalystSentiment: 'POSITIVE',
    dateOverride: preOpen,
  });
  assert.equal(aligned.signal, 'PRE_OPEN_CATALYST_ALIGN');
  assert.equal(aligned.tone, 'emerald');
});

test('evaluatePreMarketAndIntradaySetup distinguishes Gap & Go vs Gap & Fade Trap intraday', () => {
  // Monday 10:15 IST = 04:45 UTC (60 mins into session -> 24% of day volume expected)
  const mon1015Ist = new Date('2026-12-14T04:45:00Z');

  const gapAndGo = evaluatePreMarketAndIntradaySetup({
    livePrice: 309, // +3% above 300 entry & prevClose, inside 313.5 chase cap
    dayOpen: 306,
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    liveVolume: 480_000, // projected = 2,000,000 vs avg 1,000,000 => 2.0x pace
    avg20dVolume: 1_000_000,
    dateOverride: mon1015Ist,
  });
  assert.equal(gapAndGo.signal, 'GAP_AND_GO');
  assert.equal(gapAndGo.tone, 'emerald');

  const fadeTrap = evaluatePreMarketAndIntradaySetup({
    livePrice: 304,
    dayOpen: 308, // gapped +2.67% at open
    prevClose: 300,
    idealEntry: 300,
    stopLoss: 285,
    liveVolume: 144_000, // projected = 600,000 => 0.6x weak pace
    avg20dVolume: 1_000_000,
    dateOverride: mon1015Ist,
  });
  assert.equal(fadeTrap.signal, 'GAP_AND_FADE_TRAP');
  assert.equal(fadeTrap.tone, 'rose');
});

test('Radar only accepts fresh ticks for the requested symbol and exchange window', () => {
  const stamp = '2026-12-14T04:45:00Z';
  const q = { available: true, symbol: 'BEL', tickerUsed: 'BEL.NS', livePrice: 100,
    prevClose: 99, changePct: 1, dayHigh: 101, dayLow: 98, volume: 20000, marketTimeIst: '',
    marketState: 'REGULAR', lastUpdated: stamp, isStale: false, source: 'NSE', note: '' };
  const now = new Date('2026-12-14T04:55:00Z');
  assert.equal(radarQuoteTime(q, 'BEL', now)?.getTime(), Date.parse(stamp));
  assert.equal(radarQuoteTime(q, 'BEL', new Date('2026-12-14T05:01:00Z')), null);
  assert.equal(radarQuoteTime({ ...q, isStale: true }, 'BEL', now), null);
  assert.equal(radarQuoteTime({ ...q, lastUpdated: '' }, 'BEL', now), null);
  assert.equal(radarQuoteTime(q, 'OTHER', now), null);
  assert.equal(radarQuoteTime(q, 'BEL', new Date('2026-12-15T04:46:00Z')), null);
  const pre = { ...q, marketState: 'PRE', lastUpdated: '2026-12-14T03:38:00Z' };
  assert.ok(radarQuoteTime(pre, 'BEL', new Date('2026-12-14T03:39:00Z')));
  assert.equal(radarQuoteTime(pre, 'BEL', new Date('2026-12-14T03:46:00Z')), null);
});

test('missing volume and missing baseline have distinct unavailable results while zero remains measured', () => {
  const dateOverride = new Date('2026-12-14T04:45:00Z');
  const pace = (liveVolume: number | null, avg20dVolume: number | null) =>
    computeTimeAdjustedVolumePace({ liveVolume, avg20dVolume, dateOverride });
  assert.equal(pace(null, 1000).statusBadge, 'Volume N/A');
  assert.equal(pace(240, null).volumeStatus, 'BASELINE_UNAVAILABLE');
  assert.equal(pace(240, null).projectedRvol, null);
  assert.equal(pace(0, 1000).projectedRvol, 0);
  assert.equal(pace(240, 1000).projectedRvol, 1);
});
