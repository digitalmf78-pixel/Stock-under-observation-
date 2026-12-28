import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentEventImpactDirection } from './agentEventImpactDirection.ts';

test('uses explicit stock-news classifications only', () => {
  assert.equal(resolveAgentEventImpactDirection({ classification: 'POSITIVE' }).impactDirection, 'POSITIVE');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'NEGATIVE' }).impactDirection, 'NEGATIVE');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'MIXED' }).impactDirection, 'MIXED');
});

test('neutral and unavailable classifications fail closed', () => {
  assert.equal(resolveAgentEventImpactDirection({ classification: 'NEUTRAL' }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'UNVERIFIED' }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentEventImpactDirection({}).impactDirection, 'UNKNOWN');
});

test('a negated or cleared negative risk is not represented as negative impact', () => {
  const result = resolveAgentEventImpactDirection({ classification: 'NEGATIVE', negatedRiskCleared: true });
  assert.equal(result.impactDirection, 'UNKNOWN');
  assert.match(result.reason, /negated\/cleared risk/i);
});

test('classification provenance is explicit and does not claim sentiment inference', () => {
  const result = resolveAgentEventImpactDirection({ classification: 'POSITIVE' });
  assert.equal(result.basis, 'EXPLICIT_STOCK_NEWS_CLASSIFICATION');
  assert.match(result.reason, /not inferred from provider sentiment/i);
});
