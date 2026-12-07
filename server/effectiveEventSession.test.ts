import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapPublicationToEffectiveNseSession } from './effectiveEventSession.ts';

const sessions = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-11'];

describe('mapPublicationToEffectiveNseSession', () => {
  it('maps pre-open publication to the same available NSE session', () => {
    const result = mapPublicationToEffectiveNseSession('2026-12-07T03:40:00.000Z', sessions); // 09:10 IST
    assert.equal(result.status, 'MAPPED');
    assert.equal(result.effectiveSessionDate, '2026-12-07');
    assert.equal(result.publicationTimeIst, '09:10');
    assert.equal(result.rule, 'PRE_OPEN_SAME_SESSION');
  });

  it('maps publication after 09:15 IST to the next trading session, not the same candle', () => {
    const result = mapPublicationToEffectiveNseSession('2026-12-07T04:00:00.000Z', sessions); // 09:30 IST
    assert.equal(result.status, 'MAPPED');
    assert.equal(result.effectiveSessionDate, '2026-12-08');
    assert.equal(result.rule, 'NEXT_SESSION');
  });

  it('skips non-session dates for after-market, weekend and holiday publication', () => {
    const afterMarket = mapPublicationToEffectiveNseSession('2026-12-07T11:00:00.000Z', sessions); // 16:30 IST
    assert.equal(afterMarket.effectiveSessionDate, '2026-12-08');

    const weekend = mapPublicationToEffectiveNseSession('2026-12-10T05:00:00.000Z', sessions); // Thu 10:30 IST, next session Friday
    assert.equal(weekend.effectiveSessionDate, '2026-12-11');
  });

  it('rejects timezone-less timestamps and invalid calendar dates', () => {
    assert.equal(mapPublicationToEffectiveNseSession('2026-12-07T09:10:00', sessions).status, 'INVALID_TIMESTAMP');
    assert.equal(mapPublicationToEffectiveNseSession('2026-12-07T03:40:00Z', ['2026-02-30']).status, 'INVALID_CALENDAR');
  });

  it('returns no future session when calendar coverage ends', () => {
    const result = mapPublicationToEffectiveNseSession('2026-12-11T11:00:00Z', sessions);
    assert.equal(result.status, 'NO_FUTURE_SESSION');
    assert.equal(result.effectiveSessionDate, null);
  });
});
