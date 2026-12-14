import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeEpsFieldProvenance } from './epsProvenance.ts';
import type { EpsFieldProvenance } from '../src/types/trading.ts';

const previous: EpsFieldProvenance = {
  source: 'BSE Official Filing',
  reportingPeriod: '2026-06-30',
  fetchedAtUtc: '2026-07-25T10:00:00.000Z',
  status: 'REFRESHED',
};

const incoming: EpsFieldProvenance = {
  source: 'NSE XBRL',
  reportingPeriod: '2026-09-30',
  fetchedAtUtc: '2026-10-25T10:00:00.000Z',
  status: 'REFRESHED',
};

describe('EPS field provenance merge', () => {
  it('uses the incoming source and retrieval time when EPS is refreshed', () => {
    assert.deepEqual(mergeEpsFieldProvenance(true, incoming, true, previous), incoming);
  });

  it('keeps the original source and field timestamp when the value is retained', () => {
    assert.deepEqual(mergeEpsFieldProvenance(false, undefined, true, previous), {
      ...previous,
      status: 'RETAINED',
    });
  });

  it('preserves an already-retained status across a second merge layer', () => {
    const retained = { ...previous, status: 'RETAINED' as const };
    assert.deepEqual(mergeEpsFieldProvenance(true, retained, true, previous), retained);
  });

  it('does not fabricate provenance when neither incoming nor retained EPS exists', () => {
    assert.equal(mergeEpsFieldProvenance(false, undefined, false, undefined), undefined);
  });

  it('does not misattribute a new value to the previous source when incoming provenance is missing', () => {
    assert.equal(mergeEpsFieldProvenance(true, undefined, true, previous), undefined);
  });
});
