import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isIsoCalendarDate,
  parseLimit,
  parseOptionalBoolean,
  parseOptionalFiniteNumber,
  parseOptionalPercentage,
  parseOptionalIsoDate,
  parseOptionalRecord,
  parseOptionalIsoUtcTimestamp,
  parseOptionalBoundedString,
  parseOptionalEnum,
} from './routes/aimiStoreValidation.ts';

test('SQL limit parser accepts digits and rejects malformed, unsafe, zero and excessive values', () => {
  assert.equal(parseLimit('1', 200), 1);
  assert.equal(parseLimit('200', 200), 200);
  for (const value of ['abc', '1.5', '-1', '0', '201', '9007199254740992', '\\d']) {
    assert.equal(parseLimit(value, 200), null);
  }
  assert.equal(parseLimit(undefined, 200), undefined);
});

test('optional numeric fields reject strings, NaN and infinities instead of silently coercing', () => {
  assert.deepEqual(parseOptionalFiniteNumber(12.5), { valid: true, value: 12.5 });
  assert.deepEqual(parseOptionalFiniteNumber(undefined), { valid: true, value: null });
  assert.equal(parseOptionalFiniteNumber('12.5').valid, false);
  assert.equal(parseOptionalFiniteNumber(Number.NaN).valid, false);
  assert.equal(parseOptionalFiniteNumber(Number.POSITIVE_INFINITY).valid, false);
});

test('forecast confidence percentage accepts only finite values from 0 through 100', () => {
  assert.deepEqual(parseOptionalPercentage(0), { valid: true, value: 0 });
  assert.deepEqual(parseOptionalPercentage(100), { valid: true, value: 100 });
  assert.deepEqual(parseOptionalPercentage(undefined), { valid: true, value: null });
  for (const value of [-0.01, 100.01, '75', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(parseOptionalPercentage(value).valid, false);
  }
});

test('optional booleans accept only actual booleans', () => {
  assert.deepEqual(parseOptionalBoolean(false), { valid: true, value: false });
  assert.equal(parseOptionalBoolean('false').valid, false);
  assert.equal(parseOptionalBoolean(0).valid, false);
});

test('optional maturity dates require real ISO calendar dates', () => {
  assert.equal(isIsoCalendarDate('2026-12-29'), true);
  assert.equal(isIsoCalendarDate('2026-02-29'), false);
  assert.deepEqual(parseOptionalIsoDate(null), { valid: true, value: null });
  assert.equal(parseOptionalIsoDate('2026-99-99').valid, false);
});

test('optional JSON payloads reject arrays and primitives', () => {
  assert.deepEqual(parseOptionalRecord({ ok: true }), { valid: true, value: { ok: true } });
  assert.equal(parseOptionalRecord([]).valid, false);
  assert.equal(parseOptionalRecord('bad').valid, false);
  assert.equal(parseOptionalRecord({ data: 'x'.repeat(64 * 1024) }).valid, false);
});


test('optional checkpoint timestamps require canonical UTC ISO timestamps', () => {
  assert.equal(parseOptionalIsoUtcTimestamp('2026-12-29T08:00:00.000Z').valid, true);
  assert.equal(parseOptionalIsoUtcTimestamp('2026-12-29 08:00:00').valid, false);
  assert.equal(parseOptionalIsoUtcTimestamp('not-a-date').valid, false);
  assert.deepEqual(parseOptionalIsoUtcTimestamp(undefined), { valid: true, value: null });
});


test('canonical content hashes ignore object key order but detect changed event content', async () => {
  const { createCanonicalContentHash } = await import('../src/db/aimiStoreSafety.ts');
  assert.equal(
    createCanonicalContentHash({ eventKey: 'k', payloadJson: { a: 1, b: 2 } }),
    createCanonicalContentHash({ payloadJson: { b: 2, a: 1 }, eventKey: 'k' }),
  );
  assert.notEqual(
    createCanonicalContentHash({ eventKey: 'k', payloadJson: { a: 1 } }),
    createCanonicalContentHash({ eventKey: 'k', payloadJson: { a: 2 } }),
  );
});


test('forecast content hashes distinguish changed immutable forecast fields', async () => {
  const { createCanonicalContentHash } = await import('../src/db/aimiStoreSafety.ts');
  const base = {
    forecastKey: 'forecast-1',
    symbol: 'RELIANCE',
    asOfDate: '2026-12-28',
    horizonDays: 5,
    modelVersion: 'v1',
    thesis: 'Positive relative strength',
    confidencePct: 72,
    payloadJson: { evidence: ['scanner', 'news'] },
  };
  assert.equal(
    createCanonicalContentHash(base),
    createCanonicalContentHash({ ...base, payloadJson: { evidence: ['scanner', 'news'] } }),
  );
  assert.notEqual(
    createCanonicalContentHash(base),
    createCanonicalContentHash({ ...base, thesis: 'Different thesis' }),
  );
  assert.notEqual(
    createCanonicalContentHash(base),
    createCanonicalContentHash({ ...base, confidencePct: 73 }),
  );
});

test('optional bounded strings reject wrong types, blank values and overlong values', () => {
  assert.deepEqual(parseOptionalBoundedString('  info  ', 32, { uppercase: true }), { valid: true, value: 'INFO' });
  assert.equal(parseOptionalBoundedString('x'.repeat(33), 32).valid, false);
  assert.equal(parseOptionalBoundedString('   ', 32).valid, false);
  assert.equal(parseOptionalBoundedString(7, 32).valid, false);
  assert.deepEqual(parseOptionalBoundedString(undefined, 32), { valid: true, value: undefined });
});

test('optional enum parser rejects unknown values instead of silently downgrading them', () => {
  const allowed = ['OK', 'LOW_SAMPLE'] as const;
  assert.deepEqual(parseOptionalEnum('OK', allowed), { valid: true, value: 'OK' });
  assert.equal(parseOptionalEnum('UNKNOWN', allowed).valid, false);
  assert.deepEqual(parseOptionalEnum(undefined, allowed), { valid: true, value: undefined });
});
