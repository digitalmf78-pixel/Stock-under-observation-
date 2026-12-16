import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateAndNormalizeNewsDate } from '../server/newsIntelligence.ts';

describe('News publication date evidence', () => {
  const ref = '2026-12-16';
  it('rejects impossible calendar dates instead of normalizing them', () => {
    for (const date of ['2026-02-31', '31/02/2026', '2026-02-29T12:00:00Z', '2026-13-01', '2026-12-15 garbage']) {
      const result = validateAndNormalizeNewsDate(date, ref);
      assert.equal(result.dateStatus, 'UNVERIFIED', date);
      assert.equal(result.isFresh, false, date);
    }
    assert.equal(validateAndNormalizeNewsDate('2024-02-29', ref).dateStatus, 'VERIFIED');
    assert.equal(validateAndNormalizeNewsDate('2026-12-15', '2026-02-31').dateStatus, 'UNVERIFIED');
  });
  it('uses day-first exchange dates and IST calendar dates for RSS timestamps', () => {
    for (const date of ['04/12/2026', '04-12-2026', '04/12/2026 23:30:00']) {
      assert.equal(validateAndNormalizeNewsDate(date, ref).dateIso, '2026-12-04', date);
    }
    for (const date of ['2026-12-15T20:00:00Z', 'Tue, 15 Dec 2026 20:00:00 GMT', '2026-12-16 01:30:00 IST']) {
      const result = validateAndNormalizeNewsDate(date, ref);
      assert.equal(result.dateStatus, 'VERIFIED', date);
      assert.equal(result.dateIso, ref, date);
      assert.equal(result.ageDays, 0, date);
    }
  });
  it('does not convert future or missing publication dates into fresh news', () => {
    assert.equal(validateAndNormalizeNewsDate('2026-12-16T20:00:00Z', ref).dateStatus, 'UNVERIFIED');
    assert.equal(validateAndNormalizeNewsDate(undefined, ref).dateStatus, 'UNDATED');
    assert.equal(validateAndNormalizeNewsDate('2026-12-01', ref).isFresh, false);
  });
});
