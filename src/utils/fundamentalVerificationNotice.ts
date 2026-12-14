export interface FundamentalVerificationEvidenceSummary {
  nseXbrlCount?: number;
  nseLatestFilingDate?: string;
  bseFilingVerified?: boolean;
  sources?: string[];
}

/** Build a success notice only from source evidence returned by the API. */
export function buildFundamentalVerificationNotice(
  symbol: string,
  auditEntry: FundamentalVerificationEvidenceSummary | null | undefined,
  totalSavedCount: number | undefined
): string {
  const sources = auditEntry?.sources ?? [];
  const rawCount = auditEntry?.nseXbrlCount;
  const nseCount = typeof rawCount === 'number' && Number.isFinite(rawCount)
    ? Math.max(0, Math.floor(rawCount))
    : 0;
  const nseDate = (auditEntry?.nseLatestFilingDate ?? '').trim();
  const nseStatus = nseCount > 0
    ? `NSE XBRL: ${nseCount} filing(s) indexed${nseDate ? ` (latest ${nseDate})` : ''}`
    : 'NSE XBRL: filing evidence not confirmed';
  const bseStatus = auditEntry?.bseFilingVerified === true
    ? 'BSE Official Filing: verified'
    : 'BSE Official Filing: not verified';
  const screenerStatus = sources.some((source) => /screener\.in/i.test(source))
    ? 'Screener.in Secondary: present'
    : 'Screener.in Secondary: not confirmed';
  const countStatus = typeof totalSavedCount === 'number' && Number.isFinite(totalSavedCount)
    ? `Total cached: ${totalSavedCount}.`
    : 'Total cached count unavailable.';
  return `Saved ${symbol}. Source evidence — ${nseStatus}; ${bseStatus}; ${screenerStatus}. ${countStatus}`;
}
