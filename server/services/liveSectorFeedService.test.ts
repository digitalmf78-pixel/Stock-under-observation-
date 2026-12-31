import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDampedSectorChange, isLiveSectorRotationSnapshotFresh } from './liveSectorFeedService.ts';

test('computeDampedSectorChange: damps single-heavyweight distortion when divergence exceeds threshold', () => {
  // Scenario: Mega-cap stock (e.g., Reliance +4.5%) causes market-cap Nifty Energy index to print +2.50%
  // while 8 out of 10 constituent energy stocks average -0.50%.
  // Divergence = |2.50 - (-0.50)| = 3.00% >= 1.00% threshold.
  const result = computeDampedSectorChange(2.50, -0.50, 1.0);

  assert.equal(result.heavyweightDivergenceDamped, true);
  // Blended: 0.40 * 2.50 + 0.60 * (-0.50) = 1.00 - 0.30 = 0.70%
  assert.equal(result.primaryChange, 0.70);
});

test('computeDampedSectorChange: preserves market-cap index when divergence is within threshold', () => {
  // Scenario: Balanced sector movement where index is +1.40% and constituent average is +1.20%.
  // Divergence = 0.20% < 1.00% threshold.
  const result = computeDampedSectorChange(1.40, 1.20, 1.0);

  assert.equal(result.heavyweightDivergenceDamped, false);
  assert.equal(result.primaryChange, 1.40);
});

test('computeDampedSectorChange: negative mega-cap selloff is damped when constituent breadth is positive', () => {
  // Scenario: Mega-cap heavy drag (index -2.20%) while breadth is slightly positive (+0.40%).
  // Divergence = |-2.20 - 0.40| = 2.60% >= 1.00% threshold.
  const result = computeDampedSectorChange(-2.20, 0.40, 1.0);

  assert.equal(result.heavyweightDivergenceDamped, true);
  // Blended: 0.40 * (-2.20) + 0.60 * (0.40) = -0.88 + 0.24 = -0.64%
  assert.equal(result.primaryChange, -0.64);
});

test('computeDampedSectorChange: handles null inputs safely without zero-coercion', () => {
  // Index null: fall back to constituent average without damping flag
  const noIndex = computeDampedSectorChange(null, 1.25);
  assert.equal(noIndex.primaryChange, 1.25);
  assert.equal(noIndex.heavyweightDivergenceDamped, false);

  // Constituent null: fall back to index change without damping flag
  const noConstituents = computeDampedSectorChange(1.80, null);
  assert.equal(noConstituents.primaryChange, 1.80);
  assert.equal(noConstituents.heavyweightDivergenceDamped, false);

  // Both null: returns null
  const bothNull = computeDampedSectorChange(null, null);
  assert.equal(bothNull.primaryChange, null);
  assert.equal(bothNull.heavyweightDivergenceDamped, false);
});


test('live sector cache freshness enforces market-session TTL and rejects future timestamps', () => {
  const openNow = new Date('2026-12-31T04:30:00.000Z'); // 10:00 IST, regular session
  assert.equal(isLiveSectorRotationSnapshotFresh(openNow.getTime() - 89_000, openNow), true);
  assert.equal(isLiveSectorRotationSnapshotFresh(openNow.getTime() - 90_000, openNow), false);
  assert.equal(isLiveSectorRotationSnapshotFresh(openNow.getTime() + 1_000, openNow), false);

  const closedNow = new Date('2026-12-31T14:00:00.000Z'); // 19:30 IST, market closed
  assert.equal(isLiveSectorRotationSnapshotFresh(closedNow.getTime() - 14 * 60_000, closedNow), true);
  assert.equal(isLiveSectorRotationSnapshotFresh(closedNow.getTime() - 15 * 60_000, closedNow), false);
});
