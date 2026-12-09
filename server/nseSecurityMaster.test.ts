import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNseSecurityMasterSnapshot,
  validateNseSecurityMasterSnapshot,
} from './nseSecurityMaster.ts';

const equity = [
  'SYMBOL,NAME OF COMPANY,SERIES,DATE OF LISTING,ISIN NUMBER',
  'ABC,Alpha Bearings Limited,EQ,01-Jan-2000,INE000A01000',
  'XYZ,Xylon Limited,BE,01-Jan-2000,INE000B01000',
].join('\n');
const etf = ['SYMBOL,NAME OF ETF', 'ABCETF,Alpha Index ETF'].join('\n');
const reit = ['SYMBOL,NAME OF REIT', 'REALTYUNIT,Example REIT'].join('\n');
const invit = ['SYMBOL,NAME OF INVIT', 'ROADUNIT,Example InvIT'].join('\n');

describe('NSE security master parsing and freshness', () => {
  it('preserves mainboard series and explicitly classifies ETF, REIT and InvIT symbols', () => {
    const snapshot = buildNseSecurityMasterSnapshot(
      { equity, etf, reit, invit },
      '2026-12-07T12:00:00.000Z'
    );
    assert.equal(snapshot.counts.equity, 2);
    assert.equal(snapshot.records.find((r) => r.symbol === 'ABC')?.series, 'EQ');
    assert.equal(snapshot.records.find((r) => r.symbol === 'XYZ')?.series, 'BE');
    assert.equal(snapshot.records.find((r) => r.symbol === 'ABCETF')?.instrumentType, 'ETF');
    assert.equal(snapshot.records.find((r) => r.symbol === 'REALTYUNIT')?.instrumentType, 'REIT');
    assert.equal(snapshot.records.find((r) => r.symbol === 'ROADUNIT')?.instrumentType, 'INVIT');
  });

  it('rejects duplicate symbols and conflicting series instead of selecting one row', () => {
    assert.throws(
      () => buildNseSecurityMasterSnapshot(
        { equity: equity + '\nABC,Duplicate,EQ,01-Jan-2000,INE000C01000', etf, reit, invit },
        '2026-12-07T12:00:00.000Z'
      ),
      /duplicate symbol/
    );
    assert.throws(
      () => buildNseSecurityMasterSnapshot(
        { equity: equity + '\nABC,Duplicate,BE,01-Jan-2000,INE000C01000', etf, reit, invit },
        '2026-12-07T12:00:00.000Z'
      ),
      /conflicting series/
    );
  });

  it('fails closed for stale or incomplete snapshots', () => {
    const snapshot = buildNseSecurityMasterSnapshot(
      { equity, etf, reit, invit },
      '2026-11-20T12:00:00.000Z'
    );
    assert.deepEqual(
      validateNseSecurityMasterSnapshot(snapshot, '2026-12-07T12:00:00.000Z'),
      { valid: false, reason: 'STALE_SECURITY_MASTER' }
    );
    assert.equal(
      validateNseSecurityMasterSnapshot({
        ...snapshot,
        fetchedAtUtc: new Date().toISOString(),
        counts: { equity: 2, etf: 0, reit: 1, invit: 1 },
      }).reason,
      'INCOMPLETE_SECURITY_MASTER'
    );
  });
  it('rejects persisted snapshots with mismatched category counts or duplicate same-type records', () => {
    const snapshot = buildNseSecurityMasterSnapshot(
      { equity, etf, reit, invit },
      '2026-12-07T12:00:00.000Z'
    );
    const mismatched = {
      ...snapshot,
      records: snapshot.records.map((record, index) =>
        index === 1 ? { ...record, instrumentType: 'REIT' as const } : record
      ),
    };
    assert.deepEqual(
      validateNseSecurityMasterSnapshot(mismatched, '2026-12-07T12:00:00.000Z'),
      { valid: false, reason: 'SECURITY_MASTER_COUNT_MISMATCH' }
    );

    const duplicated = {
      ...snapshot,
      records: [...snapshot.records, { ...snapshot.records[0] }],
      counts: { ...snapshot.counts, equity: snapshot.counts.equity + 1 },
    };
    assert.deepEqual(
      validateNseSecurityMasterSnapshot(duplicated, '2026-12-07T12:00:00.000Z'),
      { valid: false, reason: 'DUPLICATE_SECURITY_MASTER_RECORD' }
    );
  });

  it('rejects malformed persisted records while allowing cross-category overlap', () => {
    const snapshot = buildNseSecurityMasterSnapshot(
      { equity, etf, reit, invit },
      '2026-12-07T12:00:00.000Z'
    );
    const malformed = {
      ...snapshot,
      records: snapshot.records.map((record, index) =>
        index === 0 ? { ...record, symbol: 'bad symbol' } : record
      ),
    };
    assert.deepEqual(
      validateNseSecurityMasterSnapshot(malformed, '2026-12-07T12:00:00.000Z'),
      { valid: false, reason: 'INVALID_SECURITY_MASTER_RECORD' }
    );
    const overlap = {
      ...snapshot,
      records: [...snapshot.records, { ...snapshot.records[0], instrumentType: 'ETF' as const }],
      counts: { ...snapshot.counts, etf: snapshot.counts.etf + 1 },
    };
    assert.deepEqual(
      validateNseSecurityMasterSnapshot(overlap, '2026-12-07T12:00:00.000Z'),
      { valid: false, reason: 'INCOMPLETE_SECURITY_MASTER' }
    );
  });

  it('ignores official REIT/InvIT NOTE footers but rejects other malformed symbols', () => {
    const note = 'NOTE: market lot updated';
    const withFootnote = buildNseSecurityMasterSnapshot(
      { equity, etf, reit: reit + '\\n' + note + ',,,', invit: invit + '\\n' + note + ',,,' },
      '2026-12-07T12:00:00.000Z'
    );
    assert.equal(withFootnote.counts.reit, 1);
    assert.equal(withFootnote.counts.invit, 1);
    assert.equal(withFootnote.records.some((record) => record.symbol.startsWith('NOTE')), false);
    assert.throws(
      () => buildNseSecurityMasterSnapshot(
        { equity, etf, reit: reit + '\\nBAD SYMBOL,Invalid row', invit },
        '2026-12-07T12:00:00.000Z'
      ),
      /malformed symbol/
    );
  });

});
