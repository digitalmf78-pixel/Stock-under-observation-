import assert from 'node:assert/strict';
import test from 'node:test';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  buildAgentEventPriceContext,
  createAgentPriceContextProvider,
  isAgentEventPriceContext,
} from './agentPriceContext.ts';

function bar(date: string, close: number, overrides: Partial<DailyBhavRow> = {}): DailyBhavRow {
  return {
    date,
    symbol: 'ABC',
    series: 'EQ',
    prevClose: close - 1,
    open: close - 0.5,
    high: close + 1,
    low: close - 1,
    close,
    avgPrice: close,
    volume: 100_000,
    turnoverLacs: 100,
    trades: 1000,
    delivQty: null,
    delivPer: null,
    ...overrides,
  };
}

function event(eventTimeUtc: string) {
  return { eventId: 'a'.repeat(64), eventTimeUtc };
}

test('maps pre-open event to same date and computes PIT 1/3/5-session returns and five-session excursions', () => {
  const history = [
    bar('2026-11-30', 100, { high: 101, low: 99 }),
    bar('2026-12-01', 101, { high: 103, low: 100 }),
    bar('2026-12-02', 102, { high: 104, low: 100 }),
    bar('2026-12-03', 103, { high: 110, low: 98 }),
    bar('2026-12-04', 104, { high: 105, low: 97 }),
    bar('2026-12-07', 105, { high: 106, low: 99 }),
    bar('2026-12-08', 106, { high: 107, low: 100 }),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T03:30:00.000Z'), 'abc', history, '2026-12-08');
  assert.equal(result.status, 'READY');
  assert.equal(result.calculationVersion, 2);
  const legacy = { ...result } as Record<string, unknown>;
  delete legacy.calculationVersion;
  assert.equal(isAgentEventPriceContext(legacy), true, 'legacy v1 price contexts remain readable during bounded recomputation');
  assert.equal(result.priceSource, 'EXISTING_NSE_BHAVCOPY_EOD');
  assert.equal(result.asOfSessionDate, '2026-12-08');
  assert.equal(result.eventLocalDate, '2026-12-01');
  assert.equal(result.eventLocalTime, '09:00');
  assert.equal(result.alignment, 'SAME_DATE');
  assert.equal(result.baselineSessionDate, '2026-11-30');
  assert.equal(result.eventSessionDate, '2026-12-01');
  assert.equal(result.eventSessionReturnPct, 1);
  assert.equal(result.returnAfter1SessionPct, 2);
  assert.equal(result.returnAfter3SessionsPct, 4);
  assert.equal(result.returnAfter5SessionsPct, 6);
  assert.equal(result.maxFavorableExcursion5SessionsPct, 10);
  assert.equal(result.maxAdverseExcursion5SessionsPct, -3);
  assert.equal(result.causalStatus, 'NOT_ESTABLISHED');
  assert.equal(result.timingPrecision, 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED');
});


test('keeps an in-session event on the same available date but labels intraday ordering unresolved', () => {
  const history = [
    bar('2026-11-30', 100),
    bar('2026-12-01', 101),
    bar('2026-12-02', 102),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T04:15:00.000Z'), 'ABC', history, '2026-12-02');
  assert.equal(result.eventLocalTime, '09:45');
  assert.equal(result.alignment, 'SAME_DATE');
  assert.equal(result.eventSessionDate, '2026-12-01');
  assert.equal(result.timingPrecision, 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED');
  assert.equal(result.causalStatus, 'NOT_ESTABLISHED');
});

test('maps after-close event to the next available EQ bar and never attributes the event to the prior close', () => {
  const history = [
    bar('2026-12-01', 100),
    bar('2026-12-02', 102),
    bar('2026-12-03', 103),
    bar('2026-12-04', 104),
    bar('2026-12-07', 105),
    bar('2026-12-08', 106),
    bar('2026-12-09', 107),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T10:01:00.000Z'), 'ABC', history, '2026-12-09');
  assert.equal(result.eventLocalTime, '15:31');
  assert.equal(result.alignment, 'AFTER_CLOSE_NEXT_SESSION');
  assert.equal(result.eventSessionDate, '2026-12-02');
  assert.equal(result.baselineSessionDate, '2026-12-01');
  assert.equal(result.eventSessionReturnPct, 2);
  assert.equal(result.returnAfter1SessionPct, 3);
  assert.equal(result.returnAfter3SessionsPct, 5);
  assert.equal(result.returnAfter5SessionsPct, 7);
});

test('maps non-trading calendar date to next available bar without assuming the reason', () => {
  const history = [
    bar('2026-12-04', 100),
    bar('2026-12-07', 101),
    bar('2026-12-08', 102),
    bar('2026-12-09', 103),
    bar('2026-12-10', 104),
    bar('2026-12-11', 105),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-05T04:00:00.000Z'), 'ABC', history, '2026-12-11');
  assert.equal(result.alignment, 'NEXT_AVAILABLE_SESSION');
  assert.equal(result.eventSessionDate, '2026-12-07');
  assert.equal(result.baselineSessionDate, '2026-12-04');
});

test('enforces as-of cutoff and leaves incomplete horizons null', () => {
  const history = [
    bar('2026-12-01', 100),
    bar('2026-12-02', 101),
    bar('2026-12-03', 102),
    bar('2026-12-04', 103),
    bar('2026-12-07', 104),
    bar('2026-12-08', 150),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-02T03:00:00.000Z'), 'ABC', history, '2026-12-04');
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.observedSessionCount, 2);
  assert.equal(result.returnAfter1SessionPct, 2);
  assert.equal(result.returnAfter3SessionsPct, null);
  assert.equal(result.returnAfter5SessionsPct, null);
  assert.equal(result.maxFavorableExcursion5SessionsPct, null);
  assert.equal(result.lastObservedSessionDate, '2026-12-04');
});

test('does not use non-EQ, zero-volume, invalid-OHLC, or future bars', () => {
  const history = [
    bar('2026-11-30', 100),
    bar('2026-12-01', 101, { series: 'BE' }),
    bar('2026-12-02', 102, { volume: 0 }),
    bar('2026-12-03', 103, { high: 90 }),
    bar('2026-12-04', 104),
    bar('2026-12-07', 105),
    bar('2026-12-08', 106),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T03:00:00.000Z'), 'ABC', history, '2026-12-04');
  assert.equal(result.eventSessionDate, '2026-12-04');
  assert.equal(result.baselineSessionDate, '2026-11-30');
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.lastObservedSessionDate, '2026-12-04');
});

test('fails closed for duplicate EQ date rows instead of selecting one arbitrarily', () => {
  const history = [
    bar('2026-11-30', 100),
    bar('2026-12-01', 101),
    bar('2026-12-01', 102, { volume: 200_000 }),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T03:00:00.000Z'), 'ABC', history, '2026-12-01');
  assert.equal(result.status, 'AMBIGUOUS_EQ_BARS');
  assert.equal(result.eventSessionClose, null);
});


test('quarantines an unverified corporate-action-sized price discontinuity instead of reporting a false reaction', () => {
  const history = [
    bar('2026-11-30', 100),
    bar('2026-12-01', 50, { prevClose: 100, open: 50, high: 51, low: 49 }),
    bar('2026-12-02', 51),
    bar('2026-12-03', 52),
    bar('2026-12-04', 53),
    bar('2026-12-07', 54),
  ];
  const result = buildAgentEventPriceContext(event('2026-12-01T03:00:00.000Z'), 'ABC', history, '2026-12-07');
  assert.equal(result.status, 'UNVERIFIED_PRICE_DISCONTINUITY');
  assert.equal(result.quarantinedAtDate, '2026-12-01');
  assert.equal(result.returnAfter1SessionPct, null);
  assert.equal(result.returnAfter5SessionsPct, null);
  assert.equal(result.causalStatus, 'NOT_ESTABLISHED');
});

test('distinguishes awaiting session, insufficient baseline, no EQ bars, and unavailable price source', () => {
  const awaiting = buildAgentEventPriceContext(
    event('2026-12-10T03:00:00.000Z'),
    'ABC',
    [bar('2026-12-09', 100)],
    '2026-12-09'
  );
  assert.equal(awaiting.status, 'AWAITING_PRICE_SESSION');
  assert.equal(awaiting.asOfSessionDate, '2026-12-09');

  const noBaseline = buildAgentEventPriceContext(
    event('2026-12-09T03:00:00.000Z'),
    'ABC',
    [bar('2026-12-09', 100)],
    '2026-12-09'
  );
  assert.equal(noBaseline.status, 'INSUFFICIENT_BASELINE');

  const noEq = buildAgentEventPriceContext(
    event('2026-12-09T03:00:00.000Z'),
    'ABC',
    [bar('2026-12-09', 100, { series: 'BE' })],
    '2026-12-09'
  );
  assert.equal(noEq.status, 'NO_VALID_EQ_BARS');

  const unavailable = buildAgentEventPriceContext(
    event('2026-12-09T03:00:00.000Z'),
    'ABC',
    [],
    ''
  );
  assert.equal(unavailable.status, 'PRICE_SOURCE_UNAVAILABLE');
  assert.equal(unavailable.asOfSessionDate, null);
});

test('rejects impossible event timestamps and invalid as-of dates', () => {
  const invalidTime = buildAgentEventPriceContext(event('2026-02-30T03:00:00.000Z'), 'ABC', [], '2026-12-09');
  assert.equal(invalidTime.status, 'INVALID_EVENT_TIME');

  const invalidAsOf = buildAgentEventPriceContext(event('2026-12-09T03:00:00.000Z'), 'ABC', [], '2026-02-30');
  assert.equal(invalidAsOf.status, 'PRICE_SOURCE_UNAVAILABLE');
});

test('provider uses the validated EOD session rather than a later audit calendar date', () => {
  const calls: string[] = [];
  const source = {
    getLatestValidatedSessionDate() {
      calls.push('validated-session');
      return '2026-12-28';
    },
    getHistoryForSymbol(symbol: string) {
      calls.push(symbol);
      return [bar('2026-12-27', 100), bar('2026-12-28', 101), bar('2026-12-29', 102)];
    },
  };
  const provider = createAgentPriceContextProvider(source);
  assert.equal(provider.isReady(), true);
  const result = provider.evaluateEventSymbol(event('2026-12-28T03:00:00.000Z'), 'ABC');
  assert.deepEqual(calls, ['validated-session', 'validated-session', 'ABC']);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.asOfSessionDate, '2026-12-28');
  assert.equal(result.eventSessionDate, '2026-12-28');
  assert.equal(result.lastObservedSessionDate, '2026-12-28');
});
