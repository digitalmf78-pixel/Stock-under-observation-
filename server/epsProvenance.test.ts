import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeEpsPairProvenance } from './epsProvenance.ts';
import type { EpsPairProvenance } from '../src/types/trading.ts';

const previous: EpsPairProvenance = {
  source: 'BSE Official Filing',
  reportingPeriod: '2026-06-30',
  priorPeriod: '2025-06-30',
  fetchedAtUtc: '2026-07-25T10:00:00.000Z',
  status: 'REFRESHED',
};

const incoming: EpsPairProvenance = {
  source: 'NSE XBRL',
  reportingPeriod: '2026-09-30',
  priorPeriod: '2025-09-30',
  fetchedAtUtc: '2026-10-25T10:00:00.000Z',
  status: 'REFRESHED',
};

describe('EPS pair provenance merge', () => {
  it('uses the incoming source and retrieval time when EPS is refreshed', () => {
    assert.deepEqual(mergeEpsPairProvenance(true, incoming, true, previous), incoming);
  });

  it('keeps the original source and field timestamp when the value is retained', () => {
    assert.deepEqual(mergeEpsPairProvenance(false, undefined, true, previous), {
      ...previous,
      status: 'RETAINED',
    });
  });

  it('does not fabricate provenance when neither incoming nor retained EPS exists', () => {
    assert.equal(mergeEpsPairProvenance(false, undefined, false, undefined), undefined);
  });

  it('does not claim a refresh when incoming provenance is missing', () => {
    assert.deepEqual(mergeEpsPairProvenance(true, undefined, true, previous), {
      ...previous,
      status: 'RETAINED',
    });
  });
});
