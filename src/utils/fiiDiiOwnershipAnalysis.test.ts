import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeFiiDiiMfOwnership } from './fiiDiiOwnershipAnalysis.ts';

test('analyzeFiiDiiMfOwnership sorts quarters chronologically and detects Institutional + Delivery synergy', () => {
  const result = analyzeFiiDiiMfOwnership({
    fundamentals: {
      shareholdingQuarters: [
        { period: 'Dec 2025', fiiPct: 14.5, diiPct: 11.2, mfPct: 8.1 },
        { period: 'Jun 2025', fiiPct: 12.0, diiPct: 10.0, mfPct: 7.0 },
        { period: 'Sep 2025', fiiPct: 13.1, diiPct: 10.5, mfPct: 7.5 },
        { period: 'Mar 2025', fiiPct: 11.5, diiPct: 9.8, mfPct: 6.9 },
      ],
    },
    deliveryCategory: 'A_AND_B',
    swingTier: 'TIER_1_READY',
    language: 'en',
  });

  assert.equal(result.fii.periodLabel, 'Dec 2025');
  assert.equal(result.fii.previousPeriodLabel, 'Sep 2025');
  assert.equal(result.fii.currentPct, 14.5);
  assert.equal(result.fii.qoqChangePct, 1.4);
  assert.deepEqual(
    result.recentQuarters.map((q) => q.period),
    ['Mar 2025', 'Jun 2025', 'Sep 2025', 'Dec 2025']
  );
  assert.equal(result.hasQuarterlyStakeIncrease, true);
  assert.equal(result.deliveryAccumulationActive, true);
  assert.equal(result.synergyStatus, 'INSTITUTIONAL_DELIVERY_MATCH');
});

test('analyzeFiiDiiMfOwnership classifies DELIVERY_ONLY when no institutional buying is cached', () => {
  const result = analyzeFiiDiiMfOwnership({
    fundamentals: {
      shareholdingQuarters: [
        { period: 'Sep 2025', fiiPct: 10.0, diiPct: 5.0 },
        { period: 'Dec 2025', fiiPct: 9.8, diiPct: 5.0 },
      ],
    },
    deliveryCategory: 'A_ONLY',
    language: 'en',
  });

  assert.equal(result.hasQuarterlyStakeIncrease, false);
  assert.equal(result.hasRecentTrade, false);
  assert.equal(result.recentActivitySummary, 'No recent verified FII/DII trade in cache');
  assert.equal(result.synergyStatus, 'DELIVERY_ONLY');
});
