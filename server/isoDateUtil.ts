const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validIsoCache = new Map<string, boolean>();

/**
 * Pure integer-arithmetic ISO YYYY-MM-DD calendar date validation.
 * Equivalent to `Date.parse(value + 'T00:00:00Z')` + `.toISOString().slice(0, 10) === value`,
 * without per-call string concatenation or `Date` object allocation in hot scanner loops.
 */
export function isValidIsoCalendarDateFast(value: string | undefined | null): value is string {
  if (typeof value !== 'string' || value.length !== 10) return false;
  const cached = validIsoCache.get(value);
  if (cached !== undefined) return cached;
  if (!ISO_DATE_RE.test(value)) {
    if (validIsoCache.size < 8192) validIsoCache.set(value, false);
    return false;
  }
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    if (validIsoCache.size < 8192) validIsoCache.set(value, false);
    return false;
  }
  const maxDay =
    m === 2
      ? (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
        ? 29
        : 28
      : m === 4 || m === 6 || m === 9 || m === 11
        ? 30
        : 31;
  const ok = d <= maxDay;
  if (validIsoCache.size < 8192) validIsoCache.set(value, ok);
  return ok;
}
