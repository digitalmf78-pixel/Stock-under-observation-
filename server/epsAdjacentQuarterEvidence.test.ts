import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectLatestEpsSource } from './indianFundamentals.ts';

const bse = {
  source: 'BSE Official Filing' as const,
  period: '2026-09-30',
  epsCurrPeriod: '2026-09-30',
  epsPrevPeriod: '2026-06-30',
  epsCurr: 8,
  epsPrev: 5,
};

test('adjacent-quarter EPS is preserved including zero and negative values', () => {
  for (const epsPrev of [5, 0, -3]) {
    const result = selectLatestEpsSource([{ ...bse, epsPrev }]);
    assert.equal(result?.epsPrev, epsPrev);
    assert.equal(result?.epsPrevPeriod, '2026-06-30');
  }
});

test('YoY, missing, impossible, duplicate, future and non-adjacent prior periods fail closed', () => {
  for (const epsPrevPeriod of ['2025-09-30', '', '2026-06-31', '2026-09-30', '2026-12-31', '2026-03-31']) {
    const result = selectLatestEpsSource([{ ...bse, epsPrevPeriod }]);
    assert.equal(result?.epsCurr, 8, epsPrevPeriod);
    assert.equal(result?.epsPrev, null, epsPrevPeriod);
    assert.equal(result?.epsPrevPeriod, '', epsPrevPeriod);
  }
});

test('missing or nonfinite prior EPS does not retain a comparison period', () => {
  for (const epsPrev of [null, NaN, Infinity]) {
    const result = selectLatestEpsSource([{ ...bse, epsPrev }]);
    assert.equal(result?.epsPrev, null);
    assert.equal(result?.epsPrevPeriod, '');
  }
});

test('source precedence and latest current quarter are unchanged; no cross-source EPS pairing', () => {
  const nse = { ...bse, source: 'NSE XBRL' as const, epsPrev: 4 };
  const result = selectLatestEpsSource([nse, { ...bse, epsPrevPeriod: '2025-09-30' }]);
  assert.equal(result?.source, 'BSE Official Filing');
  assert.equal(result?.epsPrev, null);
  const newer = { ...nse, period: '2026-12-31', epsCurrPeriod: '2026-12-31', epsPrevPeriod: '2026-09-30' };
  assert.equal(selectLatestEpsSource([bse, newer])?.source, 'NSE XBRL');
});
