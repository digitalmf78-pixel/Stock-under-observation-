import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasUnattemptedNseXbrlFiling, sortNseXbrlFilings } from './fundamentalXbrlCache.ts';
import type { XbrlFiling } from '../src/types/trading.ts';

const filing = (overrides: Partial<XbrlFiling> = {}): XbrlFiling => ({
  symbol: 'TEST',
  financialPeriodEnd: '2026-09-30',
  publicationDate: '2026-11-13',
  publicationDateStatus: 'VERIFIED',
  filingDescription: 'Test Limited Original Consolidated Un-Audited',
  officialFilingUrl:
    'https://nsearchives.nseindia.in/corporate/xbrl/INTEGRATED_FILING_INDAS_TEST.xml',
  officialSource: 'NSE Integrated Filing - Financials',
  retrievedAtUtc: '2026-11-14T00:00:00.000Z',
  ...overrides,
});

describe('NSE XBRL cache enrichment boundary', () => {
  it('does not bypass cache when no filing list is supplied', () => {
    assert.equal(hasUnattemptedNseXbrlFiling(undefined, {}), false);
    assert.equal(hasUnattemptedNseXbrlFiling([], {}), false);
  });

  it('bypasses a fresh secondary cache once for an unattempted official filing', () => {
    assert.equal(hasUnattemptedNseXbrlFiling([filing()], {}), true);
  });

  it('does not repeatedly bypass cache after the same filing URL was attempted', () => {
    const latest = filing();
    assert.equal(
      hasUnattemptedNseXbrlFiling([latest], {
        xbrlAttemptedFilingUrl: latest.officialFilingUrl,
      }),
      false
    );
  });

  it('selects the newest filing and ignores older unattempted filing URLs', () => {
    const older = filing({
      publicationDate: '2026-08-12',
      officialFilingUrl:
        'https://nsearchives.nseindia.in/corporate/xbrl/OLDER.xml',
    });
    const latest = filing();
    assert.equal(
      hasUnattemptedNseXbrlFiling([older, latest], {
        xbrlAttemptedFilingUrl: latest.officialFilingUrl,
      }),
      false
    );
  });

  it('ignores non-NSE or malformed filing URLs', () => {
    assert.equal(
      hasUnattemptedNseXbrlFiling(
        [
          filing({
            officialFilingUrl: 'https://example.com/filing.xml',
            officialSource: 'Third-party mirror',
          }),
        ],
        {}
      ),
      false
    );
  });

  it('reopens cache when a newer official filing URL arrives', () => {
    const older = filing({
      publicationDate: '2026-08-12',
      officialFilingUrl:
        'https://nsearchives.nseindia.in/corporate/xbrl/OLDER.xml',
    });
    const latest = filing();
    assert.equal(
      hasUnattemptedNseXbrlFiling([older, latest], {
        xbrlAttemptedFilingUrl: older.officialFilingUrl,
      }),
      true
    );
  });

  it('matches the filing selected for the cached reporting basis', () => {
    const consolidated = filing({
      publicationDate: '2026-10-01',
      filingDescription: 'Test Limited Original Consolidated Un-Audited',
      officialFilingUrl:
        'https://nsearchives.nseindia.in/corporate/xbrl/CONSOLIDATED.xml',
    });
    const standalone = filing({
      publicationDate: '2026-11-13',
      filingDescription: 'Test Limited Original Standalone Un-Audited',
      officialFilingUrl:
        'https://nsearchives.nseindia.in/corporate/xbrl/STANDALONE.xml',
    });
    assert.equal(
      hasUnattemptedNseXbrlFiling([standalone, consolidated], {
        reportingBasis: 'CONSOLIDATED',
        xbrlAttemptedFilingUrl: consolidated.officialFilingUrl,
      }),
      false
    );
    assert.equal(
      hasUnattemptedNseXbrlFiling([standalone, consolidated], {
        reportingBasis: 'STANDALONE',
        xbrlAttemptedFilingUrl: standalone.officialFilingUrl,
      }),
      false
    );
  });
});

describe('NSE XBRL revision precedence', () => {
  it('prefers Revision over Original for the same publication date, period, and basis', () => {
    const original = filing({ filingDescription: 'Test Limited Original Standalone Un-Audited' });
    const revision = filing({ filingDescription: 'Test Limited Revision Standalone Un-Audited' });
    assert.deepEqual(
      sortNseXbrlFilings([original, revision]).map((item) => item.filingDescription),
      [revision.filingDescription, original.filingDescription]
    );
  });

  it('does not let a revision of an older period outrank a newer period', () => {
    const olderRevision = filing({
      financialPeriodEnd: '2026-06-30',
      filingDescription: 'Test Limited Revision Consolidated Un-Audited',
    });
    const newerOriginal = filing({
      financialPeriodEnd: '2026-09-30',
      filingDescription: 'Test Limited Original Consolidated Un-Audited',
    });
    assert.deepEqual(sortNseXbrlFilings([olderRevision, newerOriginal]), [olderRevision, newerOriginal]);
  });

  it('preserves input order for ties across different reporting bases', () => {
    const consolidated = filing({ filingDescription: 'Test Limited Original Consolidated Un-Audited' });
    const standalone = filing({ filingDescription: 'Test Limited Revision Standalone Un-Audited' });
    assert.deepEqual(sortNseXbrlFilings([consolidated, standalone]), [consolidated, standalone]);
  });


  it('preserves input order when one filing has no explicit Original/Revision label', () => {
    const unlabelled = filing({ filingDescription: 'Test Limited Consolidated Un-Audited' });
    const original = filing({ filingDescription: 'Test Limited Original Consolidated Un-Audited' });
    assert.deepEqual(sortNseXbrlFilings([unlabelled, original]), [unlabelled, original]);
  });

  it('keeps a different period in place while prioritizing a same-period revision', () => {
    const original = filing({ filingDescription: 'Test Limited Original Consolidated Un-Audited' });
    const otherPeriod = filing({ financialPeriodEnd: '2026-06-30' });
    const revision = filing({ filingDescription: 'Test Limited Revision Consolidated Un-Audited' });
    assert.deepEqual(sortNseXbrlFilings([original, otherPeriod, revision]), [revision, otherPeriod, original]);
  });

  it('preserves an unlabelled filing slot while prioritizing labelled revisions', () => {
    const original = filing({ filingDescription: 'Test Limited Original Consolidated Un-Audited' });
    const unlabelled = filing({ filingDescription: 'Test Limited Consolidated Un-Audited' });
    const revision = filing({ filingDescription: 'Test Limited Revision Consolidated Un-Audited' });
    assert.deepEqual(sortNseXbrlFilings([original, unlabelled, revision]), [revision, unlabelled, original]);
  });
});
