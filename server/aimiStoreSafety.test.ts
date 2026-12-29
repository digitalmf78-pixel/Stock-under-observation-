import assert from 'node:assert/strict';
import test from 'node:test';
import { maskImmatureCasebookOutcomes } from '../src/db/aimiStoreSafety.ts';

const row = {
  caseKey: 'ABC|2026-01-01',
  forwardOutcome5dPct: 4.5,
  maxAdverseExcursionPct: -2.1,
  forwardOutcomeMaturityDate: '2026-01-08',
  sampleFlag: 'OK',
  lowSample: false,
};

test('PIT casebook hides forward outcomes when maturity is after cutoff', () => {
  const result = maskImmatureCasebookOutcomes(row, '2026-01-07');
  assert.equal(result.caseKey, row.caseKey);
  assert.equal(result.forwardOutcome5dPct, null);
  assert.equal(result.maxAdverseExcursionPct, null);
  assert.equal(result.sampleFlag, 'LOW_SAMPLE');
  assert.equal(result.lowSample, true);
});

test('PIT casebook exposes outcomes on or after the maturity date', () => {
  const result = maskImmatureCasebookOutcomes(row, '2026-01-08');
  assert.equal(result.forwardOutcome5dPct, 4.5);
  assert.equal(result.maxAdverseExcursionPct, -2.1);
});

test('PIT casebook fails closed when maturity date is missing or malformed', () => {
  assert.equal(maskImmatureCasebookOutcomes({ ...row, forwardOutcomeMaturityDate: null }, '2026-01-10').forwardOutcome5dPct, null);
  assert.equal(maskImmatureCasebookOutcomes({ ...row, forwardOutcomeMaturityDate: '2026-99-99' }, '2026-01-10').maxAdverseExcursionPct, null);
});

test('PIT casebook fails closed when cutoff is absent', () => {
  const result = maskImmatureCasebookOutcomes(row);
  assert.equal(result.forwardOutcome5dPct, null);
  assert.equal(result.maxAdverseExcursionPct, null);
  assert.equal(result.sampleFlag, 'LOW_SAMPLE');
  assert.equal(result.lowSample, true);
});
