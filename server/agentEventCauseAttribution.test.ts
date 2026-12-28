import assert from 'node:assert/strict';
import test from 'node:test';
import { assessAgentEventCause, type AgentCauseAttributionInput, type AgentCauseEventEvidence } from './agentEventCauseAttribution.ts';
import type { AgentEventPriceContext } from './agentPriceContext.ts';

const id = (char: string) => char.repeat(64);
function evidence(overrides: Partial<AgentCauseEventEvidence> = {}): AgentCauseEventEvidence {
  return {
    eventId: id('a'),
    eventTimeUtc: '2026-12-01T03:00:00.000Z',
    eventType: 'CORPORATE_ANNOUNCEMENT',
    source: 'NSE',
    headline: 'Company reports new order',
    sourceVerification: 'OFFICIAL_PRIMARY',
    impactDirection: 'POSITIVE',
    ...overrides,
  };
}
function price(overrides: Partial<AgentEventPriceContext> = {}): AgentEventPriceContext {
  return {
    schemaVersion: 1, eventId: id('a'), symbol: 'ABC',
    sourceEventTimeUtc: '2026-12-01T03:00:00.000Z',
    priceSource: 'EXISTING_NSE_BHAVCOPY_EOD', asOfSessionDate: '2026-12-08',
    eventLocalDate: '2026-12-01', eventLocalTime: '08:30',
    alignment: 'SAME_DATE', eventSessionDate: '2026-12-01',
    baselineSessionDate: '2026-11-30', baselineClose: 100,
    eventSessionClose: 103, eventSessionReturnPct: 3,
    returnAfter1SessionPct: 2, returnAfter3SessionsPct: 3,
    returnAfter5SessionsPct: 4, maxFavorableExcursion5SessionsPct: 5,
    maxAdverseExcursion5SessionsPct: -1, observedSessionCount: 5,
    lastObservedSessionDate: '2026-12-07', quarantinedAtDate: null,
    status: 'READY', timingPrecision: 'DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED',
    windowBasis: 'AVAILABLE_VALID_EQ_BHAVCOPY_BARS', causalStatus: 'NOT_ESTABLISHED',
    ...overrides,
  };
}
function input(overrides: Partial<AgentCauseAttributionInput> = {}): AgentCauseAttributionInput {
  return {
    caseId: id('c'), scopeType: 'SYMBOL', symbol: 'ABC',
    primaryEvent: evidence(), relatedEvidence: [], priceContext: price(),
    ...overrides,
  };
}

test('marks a verified pre-session directionally aligned event as plausible, never confirmed', () => {
  const result = assessAgentEventCause(input());
  assert.equal(result.assessmentStatus, 'PLAUSIBLE_CONTRIBUTOR');
  assert.equal(result.causalStatus, 'NOT_ESTABLISHED');
  assert.equal(result.timingStatus, 'PRE_SESSION');
  assert.equal(result.directionStatus, 'ALIGNED');
  assert.ok(result.limitations.some((item) => item.includes('not proof')));
});

test('same-session intraday event remains correlated only', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ eventTimeUtc: '2026-12-01T05:00:00.000Z' }),
    priceContext: price({ sourceEventTimeUtc: '2026-12-01T05:00:00.000Z', eventLocalTime: '10:30' }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.timingStatus, 'INTRADAY_UNRESOLVED');
});

test('after-close event can be assessed against the next session, not the prior close', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ eventTimeUtc: '2026-12-01T11:00:00.000Z' }),
    priceContext: price({
      sourceEventTimeUtc: '2026-12-01T11:00:00.000Z',
      eventLocalDate: '2026-12-01', eventLocalTime: '16:30',
      alignment: 'AFTER_CLOSE_NEXT_SESSION', eventSessionDate: '2026-12-02',
    }),
  }));
  assert.equal(result.timingStatus, 'AFTER_CLOSE');
  assert.equal(result.assessmentStatus, 'PLAUSIBLE_CONTRIBUTOR');
});

test('unverified source cannot be elevated to plausible contributor', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ sourceVerification: 'UNVERIFIED' }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
});

test('opposite price reaction is recorded as counter-directional evidence', () => {
  const result = assessAgentEventCause(input({
    priceContext: price({ eventSessionReturnPct: -2 }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.directionStatus, 'CONTRADICTED');
});

test('unknown or mixed event impact is not directionally inferred from headline text', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ impactDirection: 'UNKNOWN' }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.directionStatus, 'NOT_ASSESSABLE');
});

test('market, sector, corporate action, or competing news remains an explicit confounder', () => {
  const result = assessAgentEventCause(input({
    controls: [{ kind: 'CORPORATE_ACTION', description: 'Unverified corporate-action adjustment around event session', sourceEventIds: [id('d')] }],
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.confounders.length, 1);
});

test('independent-source related evidence is listed without upgrading to confirmed cause', () => {
  const result = assessAgentEventCause(input({
    relatedEvidence: [evidence({ eventId: id('b'), source: 'BSE' })],
  }));
  assert.deepEqual(result.supportingEvidence, [id('b')]);
  assert.equal(result.causalStatus, 'NOT_ESTABLISHED');
});

test('conflicting related event evidence is retained as counter evidence', () => {
  const result = assessAgentEventCause(input({
    relatedEvidence: [evidence({ eventId: id('b'), source: 'BSE', impactDirection: 'NEGATIVE' })],
  }));
  assert.deepEqual(result.counterEvidence, [id('b')]);
});

test('unavailable or incomplete price context cannot manufacture attribution', () => {
  const result = assessAgentEventCause(input({
    priceContext: price({ status: 'AWAITING_PRICE_SESSION', eventSessionReturnPct: null }),
  }));
  assert.equal(result.assessmentStatus, 'UNKNOWN_CAUSE');
});

test('mismatched event identity or symbol fails closed', () => {
  const result = assessAgentEventCause(input({
    priceContext: price({ eventId: id('d') }),
  }));
  assert.equal(result.assessmentStatus, 'UNKNOWN_CAUSE');
  assert.ok(result.reasons.some((item) => item.includes('provenance')));
});

test('sector/global cases are not assigned single-stock causal attribution', () => {
  const result = assessAgentEventCause(input({ scopeType: 'SECTOR' }));
  assert.equal(result.assessmentStatus, 'UNKNOWN_CAUSE');
});

test('data-quality controls force unknown cause rather than a plausible label', () => {
  const result = assessAgentEventCause(input({
    controls: [{ kind: 'DATA_QUALITY', description: 'Price history has unresolved gaps', sourceEventIds: [] }],
  }));
  assert.equal(result.assessmentStatus, 'UNKNOWN_CAUSE');
});


test('next-available-session alignment does not assume the missing date was a market holiday', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ eventTimeUtc: '2026-12-01T08:00:00.000Z' }),
    priceContext: price({
      sourceEventTimeUtc: '2026-12-01T08:00:00.000Z',
      eventLocalDate: '2026-12-01', eventLocalTime: '13:30',
      alignment: 'NEXT_AVAILABLE_SESSION', eventSessionDate: '2026-12-02',
    }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.timingStatus, 'UNKNOWN');
});

test('conflicting related evidence prevents plausible-contributor classification', () => {
  const result = assessAgentEventCause(input({
    relatedEvidence: [evidence({ eventId: id('b'), source: 'BSE', impactDirection: 'NEGATIVE' })],
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.deepEqual(result.counterEvidence, [id('b')]);
});

 
test('an event exactly at 09:00 IST is not treated as pre-session because NSE pre-open has begun', () => {
  const result = assessAgentEventCause(input({
    primaryEvent: evidence({ eventTimeUtc: '2026-12-01T03:30:00.000Z' }),
    priceContext: price({ sourceEventTimeUtc: '2026-12-01T03:30:00.000Z', eventLocalTime: '09:00' }),
  }));
  assert.equal(result.assessmentStatus, 'CORRELATED_ONLY');
  assert.equal(result.timingStatus, 'INTRADAY_UNRESOLVED');
});
