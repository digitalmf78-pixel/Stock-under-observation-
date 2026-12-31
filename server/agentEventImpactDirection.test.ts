import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentAnnouncementImpactDirection, resolveAgentEventImpactDirection } from './agentEventImpactDirection.ts';

test('uses explicit stock-news classifications only when source is verified', () => {
  assert.equal(resolveAgentEventImpactDirection({ classification: 'POSITIVE', sourceVerification: 'OFFICIAL_PRIMARY' }).impactDirection, 'POSITIVE');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'NEGATIVE', sourceVerification: 'OFFICIAL_PRIMARY' }).impactDirection, 'NEGATIVE');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'MIXED', sourceVerification: 'INDEPENDENT_CORROBORATED' }).impactDirection, 'MIXED');
});

test('unverified or missing source verification fails closed even with explicit classification (CB-DATA-05)', () => {
  const unverified = resolveAgentEventImpactDirection({ classification: 'POSITIVE', sourceVerification: 'UNVERIFIED' });
  assert.equal(unverified.impactDirection, 'UNKNOWN');
  assert.equal(unverified.basis, 'UNAVAILABLE');
  assert.match(unverified.reason, /Unverified stock-news source/i);

  const missing = resolveAgentEventImpactDirection({ classification: 'NEGATIVE' });
  assert.equal(missing.impactDirection, 'UNKNOWN');
  assert.equal(missing.basis, 'UNAVAILABLE');
});

test('neutral and unavailable classifications fail closed', () => {
  assert.equal(resolveAgentEventImpactDirection({ classification: 'NEUTRAL', sourceVerification: 'OFFICIAL_PRIMARY' }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentEventImpactDirection({ classification: 'UNVERIFIED', sourceVerification: 'OFFICIAL_PRIMARY' }).impactDirection, 'UNKNOWN');
  assert.equal(resolveAgentEventImpactDirection({ sourceVerification: 'OFFICIAL_PRIMARY' }).impactDirection, 'UNKNOWN');
});

test('a negated or cleared negative risk is not represented as negative impact', () => {
  const result = resolveAgentEventImpactDirection({ classification: 'NEGATIVE', negatedRiskCleared: true, sourceVerification: 'OFFICIAL_PRIMARY' });
  assert.equal(result.impactDirection, 'UNKNOWN');
  assert.match(result.reason, /negated\/cleared risk/i);
});

test('classification provenance is explicit and does not claim sentiment inference', () => {
  const result = resolveAgentEventImpactDirection({ classification: 'POSITIVE', sourceVerification: 'OFFICIAL_PRIMARY' });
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
