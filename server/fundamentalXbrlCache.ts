import type { FundamentalReportingBasis, XbrlFiling } from '../src/types/trading.ts';

export interface XbrlAttemptCacheState {
  xbrlAttemptedFilingUrl?: string | null;
  reportingBasis?: FundamentalReportingBasis | null;
}

/**
 * Sort filings newest-first. For an identical publication date, financial
 * period, and reporting basis, an explicitly labelled Revision outranks
 * Original. Other ties retain their input order.
 */
export function sortNseXbrlFilings<T extends Pick<XbrlFiling, 'publicationDate' | 'financialPeriodEnd' | 'filingDescription'>>(
  filings: readonly T[]
): T[] {
  const basis = (description: string): string =>
    description.toLowerCase().match(/consolidated|standalone/)?.[0] || '';
  const revisionRank = (description: string): number =>
    /\brevision\b/i.test(description) ? 1 : /\boriginal\b/i.test(description) ? 0 : -1;
  const effectiveDate = (filing: T): string =>
    /^\d{4}-\d{2}-\d{2}$/.test(filing.publicationDate || '')
      ? filing.publicationDate
      : filing.financialPeriodEnd;

  // Keep date ordering independent from revision precedence so the sort
  // comparator remains transitive across different periods and bases.
  const sorted = [...filings].sort((a, b) =>
    effectiveDate(b).localeCompare(effectiveDate(a))
  );

  // Within each matching date/period/basis group, reorder only explicitly
  // labelled Original/Revision entries in their existing slots.
  const groupIndexes = new Map<string, number[]>();
  sorted.forEach((filing, index) => {
    const key = JSON.stringify([
      effectiveDate(filing),
      filing.financialPeriodEnd,
      basis(filing.filingDescription),
    ]);
    const indexes = groupIndexes.get(key);
    if (indexes) indexes.push(index);
    else groupIndexes.set(key, [index]);
  });

  for (const indexes of groupIndexes.values()) {
    const labelledIndexes = indexes.filter((index) =>
      revisionRank(sorted[index].filingDescription) >= 0
    );
    if (labelledIndexes.length < 2) continue;

    const labelled = labelledIndexes
      .map((index) => sorted[index])
      .sort((a, b) =>
        revisionRank(b.filingDescription) - revisionRank(a.filingDescription)
      );
    labelledIndexes.forEach((index, offset) => {
      sorted[index] = labelled[offset];
    });
  }

  return sorted;
}

/**
 * Returns true only when the filing selected for the cached reporting basis
 * has not yet been attempted. The URL marker is persisted with the payload so
 * failed/unsupported filings are not fetched repeatedly.
 */
export function hasUnattemptedNseXbrlFiling(
  filings: readonly XbrlFiling[] | undefined,
  cached: XbrlAttemptCacheState | null | undefined
): boolean {
  if (!Array.isArray(filings) || filings.length === 0) return false;

  const eligible = filings.filter((filing) => {
    const url = (filing.officialFilingUrl || '').trim();
    const source = (filing.officialSource || '').toLowerCase();
    const filingDate = /^\d{4}-\d{2}-\d{2}$/.test(filing.publicationDate || '')
      ? filing.publicationDate
      : filing.financialPeriodEnd;
    return (
      /^https:\/\/(?:www\.)?nsearchives?\.nseindia\.in\/corporate\/xbrl\//i.test(url) &&
      source.includes('nse') &&
      /^\d{4}-\d{2}-\d{2}$/.test(filingDate || '')
    );
  });
  const sorted = sortNseXbrlFilings(eligible);

  const latestConsolidated = sorted.find((filing) =>
    filing.filingDescription.toLowerCase().includes('consolidated')
  );
  const latestStandalone = sorted.find((filing) =>
    filing.filingDescription.toLowerCase().includes('standalone')
  );
  const preferred = latestConsolidated || sorted[0];
  const selected =
    cached?.reportingBasis === 'STANDALONE'
      ? latestStandalone || preferred
      : cached?.reportingBasis === 'CONSOLIDATED'
        ? latestConsolidated || preferred
        : preferred;

  if (!selected) return false;
  return selected.officialFilingUrl.trim() !== (cached?.xbrlAttemptedFilingUrl || '').trim();
}
