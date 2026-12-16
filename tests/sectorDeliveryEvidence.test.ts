import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { selectSectorDeliveryObservations } from '../server/sectorDeliveryEvidence.ts';

const make = (date: string, patch: Partial<DailyBhavRow> = {}): DailyBhavRow => ({
  date, symbol: 'TEST', series: 'EQ', prevClose: 100, open: 100,
  high: 101, low: 99, close: 100, avgPrice: 100, volume: 1000,
  turnoverLacs: 1, trades: 100, delivQty: 600, delivPer: 60, ...patch,
});
const sessions = new Set(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16']);
const select = (rows: DailyBhavRow[], series = 'EQ', unavailable = new Set<string>()) =>
  selectSectorDeliveryObservations(rows, series, '2026-12-15', sessions, unavailable);

describe('Sector delivery source evidence', () => {
  it('does not mix historical series, future dates, non-market dates or unavailable sessions', () => {
    const rows = [
      make('2026-12-07', { series: 'BE', delivQty: 1000, delivPer: 100 }),
      make('2026-12-08'), make('2026-12-09', { series: 'UNKNOWN' }),
      make('2026-12-10', { series: 'CONFLICT' }),
      make('2026-12-11'), make('2026-12-12'), make('2026-12-14'),
      make('2026-12-15'), make('2026-12-16'),
    ];
    assert.deepEqual(select(rows, 'EQ', new Set(['2026-12-11'])).map(r => r.date),
      ['2026-12-08', '2026-12-14', '2026-12-15']);
    assert.deepEqual(select(rows, 'BE').map(r => r.date), ['2026-12-07']);
    assert.deepEqual(select(rows, 'UNKNOWN'), []);
    assert.deepEqual(select(rows, 'SM'), []);
  });
  it('counts identical duplicates once and quarantines disagreeing source evidence', () => {
    const row = make('2026-12-08');
    assert.deepEqual(select([row, { ...row }]), [{
      date: row.date, delivPer: 60, delivQty: 600, volume: 1000, turnoverLacs: 1,
    }]);
    for (const patch of [
      { turnoverLacs: 2 }, { series: 'BE' }, { series: 'UNKNOWN' },
      { delivQty: 700, delivPer: 70 }, { trades: 101 },
    ]) {
      assert.deepEqual(select([row, { ...row, ...patch }]), [], JSON.stringify(patch));
    }
  });
  it('rejects incomplete or impossible quantities instead of adding fabricated zeros', () => {
    for (const patch of [
      { delivQty: null }, { delivPer: null }, { volume: null },
      { turnoverLacs: null }, { turnoverLacs: -1 }, { trades: 0 },
      { delivQty: 1001 }, { delivPer: 80 }, { volume: 0, delivQty: 0, delivPer: 0 },
    ]) {
      assert.deepEqual(select([make('2026-12-08', patch)]), [], JSON.stringify(patch));
    }
    assert.equal(select([make('2026-12-08', { delivQty: 0, delivPer: 0 })])[0]?.delivPer, 0);
  });
});
