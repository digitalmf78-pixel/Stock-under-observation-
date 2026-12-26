import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyNewsHeadline,
  deduplicateNewsItems,
  getSourceAuthorityRank,
  validateAndNormalizeNewsDate,
} from '../server/newsIntelligence.ts';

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

describe('News source provenance evidence', () => {
  it('does not promote third-party NEWS rows from publisher labels to official filings', () => {
    for (const source of [
      'BSE Corporate Announcement',
      'BSE Filing',
      'NSE Filing',
      'NSE Announcement',
      'NSE XBRL',
    ]) {
      const result = classifyNewsHeadline('Routine company update with no market-moving claim.', {
        source,
        kind: 'NEWS',
      });
      assert.equal(result.verificationStatus, 'SECONDARY_MEDIA', source);
      assert.equal(getSourceAuthorityRank(source, 'NEWS'), 15, source);
    }
  });

  it('retains official provenance only for the audited ANNOUNCEMENT producer path', () => {
    const bse = classifyNewsHeadline('Company submits quarterly results to exchange.', {
      source: 'BSE Corporate Announcement',
      kind: 'ANNOUNCEMENT',
    });
    const nse = classifyNewsHeadline('Company submits XBRL results filing.', {
      source: 'NSE XBRL',
      kind: 'ANNOUNCEMENT',
    });
    assert.equal(bse.verificationStatus, 'OFFICIAL_FILING');
    assert.equal(nse.verificationStatus, 'OFFICIAL_FILING');
    assert.equal(getSourceAuthorityRank('BSE Corporate Announcement', 'ANNOUNCEMENT'), 40);
    assert.equal(getSourceAuthorityRank('NSE XBRL', 'ANNOUNCEMENT'), 50);
  });

  it('does not let a spoofed exchange label outrank genuine secondary media during deduplication', () => {
    const deduped = deduplicateNewsItems([
      {
        headline: 'Company announces routine quarterly board meeting',
        source: 'BSE Corporate Announcement',
        dateIso: '2026-12-16',
        kind: 'NEWS' as const,
      },
      {
        headline: 'Company announces routine quarterly board meeting',
        source: 'Moneycontrol',
        dateIso: '2026-12-16',
        kind: 'NEWS' as const,
      },
    ]) as Array<{ source: string; deduplicatedSources?: string[] }>;
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0].source, 'Moneycontrol');
    assert.deepEqual(deduped[0].deduplicatedSources, [
      'Moneycontrol',
      'BSE Corporate Announcement',
    ]);
  });
});
