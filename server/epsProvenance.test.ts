import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeEpsFieldProvenance, mergeQuarterlyEpsPair } from './epsProvenance.ts';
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

describe('quarterly EPS cache pair integrity', () => {
  const existing = {
    epsCurr: 8, epsCurrPeriod: '2026-06-30', epsCurrProvenance: previous,
    epsPrev: 5, epsPrevPeriod: '2026-03-31',
    epsPrevProvenance: { ...previous, reportingPeriod: '2026-03-31' },
  };

  it('does not resurrect old prior EPS after a new current quarter rejects its comparison', () => {
    const result = mergeQuarterlyEpsPair({
      epsCurr: 10, epsCurrPeriod: '2026-09-30', epsCurrProvenance: incoming,
      epsPrev: null, epsPrevPeriod: '',
    }, existing);
    assert.equal(result.epsCurr, 10);
    assert.equal(result.epsPrev, null);
    assert.equal(result.epsPrevPeriod, '');
    assert.equal(result.epsPrevProvenance, undefined);
  });

  it('retains a valid existing pair together if the incoming current EPS is unavailable', () => {
    const result = mergeQuarterlyEpsPair({ epsCurr: null, epsPrev: 99 }, existing);
    assert.equal(result.epsCurr, 8);
    assert.equal(result.epsPrev, 5);
    assert.equal(result.epsCurrProvenance?.status, 'RETAINED');
    assert.equal(result.epsPrevProvenance?.status, 'RETAINED');
  });

  it('rejects cached non-adjacent periods and cross-source provenance', () => {
    assert.equal(mergeQuarterlyEpsPair({}, { ...existing, epsPrevPeriod: '2025-06-30' }).epsPrev, null);
    assert.equal(mergeQuarterlyEpsPair({}, {
      ...existing, epsPrevProvenance: { ...existing.epsPrevProvenance, source: 'NSE XBRL' },
    }).epsPrev, null);
  });

  it('keeps a valid incoming pair and its zero or negative values', () => {
    const result = mergeQuarterlyEpsPair({
      epsCurr: 0, epsCurrPeriod: '2026-09-30', epsCurrProvenance: incoming,
      epsPrev: -3, epsPrevPeriod: '2026-06-30',
      epsPrevProvenance: { ...incoming, reportingPeriod: '2026-06-30' },
    }, existing);
    assert.equal(result.epsCurr, 0);
    assert.equal(result.epsPrev, -3);
    assert.equal(result.epsPrevProvenance?.source, 'NSE XBRL');
  });
});
