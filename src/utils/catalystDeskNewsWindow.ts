import type { StockLiveNewsItem } from '../types/trading.ts';

function isValidIsoDate(value: string): boolean {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Seven IST calendar dates including the report date. Unknown/future dates fail closed. */
export function isWithinLastSevenIstCalendarDates(dateIso: string, asOfDate: string): boolean {
  if (!isValidIsoDate(dateIso) || !isValidIsoDate(asOfDate)) return false;
  const dateMs = Date.parse(`${dateIso}T00:00:00Z`);
  const asOfMs = Date.parse(`${asOfDate}T00:00:00Z`);
  const ageDays = (asOfMs - dateMs) / 86_400_000;
  return ageDays >= 0 && ageDays < 7;
}

export function filterStockNewsToLastSevenIstDates(
  items: ReadonlyArray<StockLiveNewsItem>,
  asOfDate: string
): StockLiveNewsItem[] {
  return items.filter((item) =>
    item.dateStatus === 'VERIFIED' &&
    isWithinLastSevenIstCalendarDates(item.dateIso, asOfDate)
  );
}

export function countOfficialAnnouncementsInLastSevenIstDates(
  items: ReadonlyArray<StockLiveNewsItem>
): number {
  return items.filter((item) =>
    item.kind === 'ANNOUNCEMENT' && item.verificationStatus === 'OFFICIAL_FILING'
  ).length;
}
