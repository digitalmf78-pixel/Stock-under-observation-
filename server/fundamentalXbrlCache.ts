import type { FundamentalReportingBasis, XbrlFiling } from '../src/types/trading.ts';

export interface XbrlAttemptCacheState {
  xbrlAttemptedFilingUrl?: string | null;
  reportingBasis?: FundamentalReportingBasis | null;
}

/**
 * Returns true only when the latest available official NSE filing has not yet
 * been attempted for this cache record. The URL marker is persisted with the
 * fundamental payload so failed/unsupported filings are not fetched repeatedly.
 */
export function hasUnattemptedNseXbrlFiling(
  filings: readonly XbrlFiling[] | undefined,
  cached: XbrlAttemptCacheState | null | undefined
): boolean {
  if (!Array.isArray(filings) || filings.length === 0) return false;

  const sorted = filings
    .filter((filing) => {
      const url = (filing.officialFilingUrl || '').trim();
      const source = (filing.officialSource || '').toLowerCase();
      const filingDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(filing.publicationDate || '')
        ? filing.publicationDate
        : filing.financialPeriodEnd;
      return (
        /^https:\\/\\/(?:www\\.)?nsearchives?\\.nseindia\\.in\\/corporate\\/xbrl\\//i.test(url) &&
        source.includes('nse') &&
        /^\\d{4}-\\d{2}-\\d{2}$/.test(filingDate || '')
      );
    })
    .sort((a, b) => {
      const aDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(a.publicationDate || '') ? a.publicationDate : a.financialPeriodEnd;
      const bDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(b.publicationDate || '') ? b.publicationDate : b.financialPeriodEnd;
      return bDate.localeCompare(aDate);
    });

  const latestConsolidated = sorted.find((filing) =>
    filing.filingDescription.toLowerCase().includes('consolidated')
  );
  const latestStandalone = sorted.find((filing) =>
    filing.filingDescription.toLowerCase().includes('standalone')
  );
  const preferred = latestConsolidated || sorted[0];
  const latest =
    cached?.reportingBasis === 'STANDALONE'
      ? latestStandalone || preferred
      : cached?.reportingBasis === 'CONSOLIDATED'
        ? latestConsolidated || preferred
        : preferred;

  if (!latest) return false;
  return latest.officialFilingUrl.trim() !== (cached?.xbrlAttemptedFilingUrl || '').trim();
}
