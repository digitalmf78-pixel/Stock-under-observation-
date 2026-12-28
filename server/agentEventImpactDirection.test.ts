import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentImpactDirection, type AgentImpactDirectionInput, type AgentImpactFact } from './agentEventImpactDirection.ts';

const eventId = 'a'.repeat(64);
const base: AgentImpactDirectionInput = {
  eventId,
  eventTimeUtc: '2026-12-28T08:00:00.000Z',
  observedAtUtc: '2026-12-28T08:01:00.000Z',
  asOfUtc: '2026-12-28T09:00:00.000Z',
  sourceUrl: 'https://www.nseindia.com/filing/123',
  sourceVerification: 'OFFICIAL_PRIMARY',
  facts: [],
};
function fact(overrides: Partial<AgentImpactFact> = {}): AgentImpactFact {
  return {
    factId: 'fact-1',
    eventId,
    factType: 'ORDER_WON',
    sourceUrl: 'https://www.nseindia.com/filing/123',
    sourceVerification: 'OFFICIAL_PRIMARY',
    eventTimeUtc: base.eventTimeUtc,
    observedAtUtc: base.observedAtUtc,
    statement: 'Company disclosed a confirmed customer order.',
    ...overrides,
  };
}

test('classifies a verified primary-source order win as positive', () => {
  const result = resolveAgentImpactDirection({ ...base, facts: [fact()] });
  assert.equal(result.direction, 'POSITIVE');
  assert.equal(result.status, 'CLASSIFIED');
  assert.equal(result.basis, 'VERIFIED_STRUCTURED_FACTS');
  assert.deepEqual(result.evidenceFactIds, ['fact-1']);
});

test('classifies a verified adverse fact as negative', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [fact({ factType: 'ORDER_CANCELLED' })],
  });
  assert.equal(result.direction, 'NEGATIVE');
});

test('opposing verified facts produce MIXED rather than choosing a net side', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [fact(), fact({
      factId: 'fact-2',
      factType: 'ORDER_CANCELLED',
    })],
  });
  assert.equal(result.direction, 'MIXED');
});

test('headline or sentiment alone cannot create an impact direction', () => {
  const result = resolveAgentImpactDirection({ ...base, facts: [] });
  assert.equal(result.direction, 'UNKNOWN');
  assert.equal(result.status, 'UNKNOWN');
});

test('unverified event source keeps direction unknown', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    sourceVerification: 'UNVERIFIED',
    facts: [fact()],
  });
  assert.equal(result.direction, 'UNKNOWN');
});

test('official-primary facts must use the same exact official filing URL', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [fact({ sourceUrl: 'https://example.com/copied-filing' })],
  });
  assert.equal(result.direction, 'UNKNOWN');
  assert.equal(result.rejectedFactCount, 1);
});

test('secondary corroboration requires two distinct source domains', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    sourceVerification: 'INDEPENDENT_CORROBORATED',
    sourceUrl: null,
    facts: [
      fact({ sourceUrl: 'https://news-one.example/story', sourceVerification: 'INDEPENDENT_CORROBORATED' }),
      fact({ factId: 'fact-2', sourceUrl: 'https://news-one.example/republished', sourceVerification: 'INDEPENDENT_CORROBORATED' }),
    ],
  });
  assert.equal(result.direction, 'UNKNOWN');
});

test('independent corroboration from two domains can classify structured facts', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    sourceVerification: 'INDEPENDENT_CORROBORATED',
    sourceUrl: null,
    facts: [
      fact({ sourceUrl: 'https://news-one.example/story', sourceVerification: 'INDEPENDENT_CORROBORATED' }),
      fact({ factId: 'fact-2', sourceUrl: 'https://news-two.example/story', sourceVerification: 'INDEPENDENT_CORROBORATED' }),
    ],
  });
  assert.equal(result.direction, 'POSITIVE');
  assert.equal(result.sourceDomains.length, 2);
});

test('future or mismatched event-time facts are rejected', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [fact({ eventTimeUtc: '2026-12-28T08:02:00.000Z' })],
  });
  assert.equal(result.direction, 'UNKNOWN');
  assert.equal(result.rejectedFactCount, 1);
});

test('future observations beyond as-of are rejected', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [fact({ observedAtUtc: '2026-12-28T10:00:00.000Z' })],
  });
  assert.equal(result.direction, 'UNKNOWN');
});

test('duplicate fact identifiers and unsafe URLs fail closed', () => {
  const result = resolveAgentImpactDirection({
    ...base,
    facts: [
      fact(),
      fact({ factType: 'PROFIT_GUIDANCE_RAISED' }),
      fact({ factId: 'fact-3', sourceUrl: 'javascript:alert(1)' }),
    ],
  });
  assert.equal(result.direction, 'POSITIVE');
  assert.equal(result.factCount, 1);
  assert.equal(result.rejectedFactCount, 2);
});

test('invalid event time and oversized fact batches fail closed without throwing', () => {
  assert.equal(resolveAgentImpactDirection({ ...base, eventTimeUtc: '2026-02-30T08:00:00.000Z', facts: [fact()] }).direction, 'UNKNOWN');
  assert.equal(resolveAgentImpactDirection({ ...base, facts: Array.from({ length: 21 }, (_, i) => fact({ factId: 'f' + i })) }).direction, 'UNKNOWN');
});

test('never emits price causality, net valuation impact, or numeric probability', () => {
  const result = resolveAgentImpactDirection({ ...base, facts: [fact()] });
  assert.equal('causalStatus' in result, false);
  assert.equal('probability' in result, false);
  assert.equal('netValuationImpact' in result, false);
});
