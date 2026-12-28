import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentAnnouncementImpactDirection, resolveAgentEventImpactDirection } from './agentEventImpactDirection.ts';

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


test('official exchange announcement direction requires verified source and local classifier provenance', () => {
  const base = {
    sourceVerification: 'OFFICIAL_PRIMARY' as const,
    classificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES' as const,
  };
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, category: 'ORDER_WIN', sentiment: 'POSITIVE',
  }).impactDirection, 'POSITIVE');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, category: 'RISK_ALERT', sentiment: 'NEGATIVE',
  }).impactDirection, 'NEGATIVE');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, category: 'REGULATORY_FDA', sentiment: 'POSITIVE',
  }).impactDirection, 'POSITIVE');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, category: 'REGULATORY_FDA', sentiment: 'NEGATIVE',
  }).impactDirection, 'NEGATIVE');
});

test('unverified, unprovenanced, neutral, and unsupported announcement combinations fail closed', () => {
  const base = {
    classificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES' as const,
    category: 'ORDER_WIN' as const,
    sentiment: 'POSITIVE' as const,
  };
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, sourceVerification: 'UNVERIFIED',
  }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, sourceVerification: 'OFFICIAL_PRIMARY', classificationBasis: 'UNAVAILABLE',
  }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    ...base, sourceVerification: 'OFFICIAL_PRIMARY', sentiment: 'NEUTRAL',
  }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    sourceVerification: 'OFFICIAL_PRIMARY',
    classificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES',
    category: 'EARNINGS_RESULTS',
    sentiment: 'POSITIVE',
  }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentAnnouncementImpactDirection({
    sourceVerification: 'OFFICIAL_PRIMARY',
    classificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES',
    category: 'RISK_ALERT',
    sentiment: 'POSITIVE',
  }).impactDirection, 'UNKNOWN');
});
