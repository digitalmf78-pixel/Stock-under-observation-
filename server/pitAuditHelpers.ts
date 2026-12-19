import type { BulkBlockDealItem, FundamentalProfile } from '../src/types/trading.ts';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNKNOWN_SECTOR_TOKENS = new Set([
  '',
  'UNKNOWN',
  'UNCLASSIFIED',
  'UNAVAILABLE',
  'N/A',
  'NA',
  'NULL',
  'NONE',
  '-',
]);

export interface MinimalOhlcBar {
  date: string;
  high: number | null | undefined;
  low: number | null | undefined;
  close: number | null | undefined;
}

export interface InstShareholdingDelta {
  period: string | null;
  fiiDeltaPp: number | null;
  diiDeltaPp: number | null;
  mfDeltaPp: number | null;
  combinedFiiDiiDeltaPp: number | null;
}

function finiteOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function round(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function cleanSectorCandidate(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (UNKNOWN_SECTOR_TOKENS.has(trimmed.toUpperCase())) return null;
  return trimmed;
}

/**
 * Resolves a verified sector label strictly from non-empty cached/provider sources.
 * Never fabricates a sector when all sources are missing/unclassified; returns null.
 */
export function resolveVerifiedSectorLabel(sources: {
  screenerSector?: string | null;
  fundamentalSector?: string | null;
  fallbackSector?: string | null;
  isIpo?: boolean;
}): string | null {
  return (
    cleanSectorCandidate(sources.screenerSector) ??
    cleanSectorCandidate(sources.fundamentalSector) ??
    cleanSectorCandidate(sources.fallbackSector) ??
    (sources.isIpo ? 'IPO / Recent Listings' : null)
  );
}

/**
 * Computes Close Location Value (close - low) / (high - low) strictly on non-flat valid bars.
 * Returns null on missing OHLC or zero-range bars (never coerces to 0).
 */
export function computeCandleClv(bar: MinimalOhlcBar | null | undefined): number | null {
  if (!bar) return null;
  const high = finiteOrNull(bar.high);
  const low = finiteOrNull(bar.low);
  const close = finiteOrNull(bar.close);
  if (high === null || low === null || close === null) return null;
  const range = high - low;
  if (range <= 0) return null;
  return round((close - low) / range, 3);
}

/**
 * Computes point-in-time OHLC range contraction ratio (10D avg range% / 40D avg range%)
 * strictly using bars with date <= asOfDate.
 * Requires >= 8 valid bars in the last 10 sessions and >= 30 valid bars in the last 40.
 * Returns null when history is insufficient or denominator is <= 0.
 */
export function computeOhlcRangeRatio10to40(
  bars: ReadonlyArray<MinimalOhlcBar> | null | undefined,
  asOfDate?: string | null
): number | null {
  if (!Array.isArray(bars) || bars.length < 30) return null;
  const hasCutoff = typeof asOfDate === 'string' && ISO_DATE_RE.test(asOfDate.trim());
  const cutoff = hasCutoff ? asOfDate!.trim() : null;

  const eligible: MinimalOhlcBar[] = [];
  for (const bar of bars) {
    if (!bar || typeof bar.date !== 'string' || !ISO_DATE_RE.test(bar.date)) continue;
    if (cutoff && bar.date > cutoff) continue;
    eligible.push(bar);
  }
  if (eligible.length < 30) return null;

  // Sort ascending only if out of order
  let needsSort = false;
  for (let i = 1; i < eligible.length; i++) {
    if (eligible[i].date < eligible[i - 1].date) {
      needsSort = true;
      break;
    }
  }
  const sorted = needsSort
    ? eligible.slice().sort((a, b) => a.date.localeCompare(b.date))
    : eligible;

  const win40 = sorted.slice(-40);
  const win10 = sorted.slice(-10);

  const pctRanges = (slice: ReadonlyArray<MinimalOhlcBar>): number[] => {
    const out: number[] = [];
    for (const b of slice) {
      const high = finiteOrNull(b.high);
      const low = finiteOrNull(b.low);
      const close = finiteOrNull(b.close);
      if (high === null || low === null || close === null || close <= 0 || high < low) continue;
      out.push(((high - low) / close) * 100);
    }
    return out;
  };

  const r10 = pctRanges(win10);
  const r40 = pctRanges(win40);
  if (r10.length < 8 || r40.length < 30) return null;

  const avg10 = r10.reduce((sum, v) => sum + v, 0) / r10.length;
  const avg40 = r40.reduce((sum, v) => sum + v, 0) / r40.length;
  if (avg40 <= 0) return null;

  return round(avg10 / avg40, 2);
}

/**
 * Computes institutional shareholding delta (latest quarter minus prior quarter).
 * Keeps missing fields strictly null (never coerces missing FII/DII/MF to 0).
 */
export function computeInstShareholdingDelta(
  quarters: FundamentalProfile['shareholdingQuarters'] | null | undefined
): InstShareholdingDelta | null {
  if (!Array.isArray(quarters) || quarters.length < 2) return null;
  const prev = quarters[quarters.length - 2];
  const curr = quarters[quarters.length - 1];
  if (!prev || !curr) return null;

  const fiiPrev = finiteOrNull(prev.fiiPct);
  const fiiCurr = finiteOrNull(curr.fiiPct);
  const diiPrev = finiteOrNull(prev.diiPct);
  const diiCurr = finiteOrNull(curr.diiPct);
  const mfPrev = finiteOrNull(prev.mfPct);
  const mfCurr = finiteOrNull(curr.mfPct);

  const fiiDeltaPp = fiiPrev !== null && fiiCurr !== null ? round(fiiCurr - fiiPrev, 2) : null;
  const diiDeltaPp = diiPrev !== null && diiCurr !== null ? round(diiCurr - diiPrev, 2) : null;
  const mfDeltaPp = mfPrev !== null && mfCurr !== null ? round(mfCurr - mfPrev, 2) : null;

  if (fiiDeltaPp === null && diiDeltaPp === null && mfDeltaPp === null) {
    return null;
  }

  const combinedFiiDiiDeltaPp =
    fiiDeltaPp !== null && diiDeltaPp !== null ? round(fiiDeltaPp + diiDeltaPp, 2) : null;

  const prevLabel = typeof prev.period === 'string' && prev.period.trim() ? prev.period.trim() : null;
  const currLabel = typeof curr.period === 'string' && curr.period.trim() ? curr.period.trim() : null;
  const period = prevLabel && currLabel ? `${prevLabel}->${currLabel}` : null;

  return {
    period,
    fiiDeltaPp,
    diiDeltaPp,
    mfDeltaPp,
    combinedFiiDiiDeltaPp,
  };
}

/**
 * Computes net signed bulk/block deal value (Cr) strictly for deals on or before cutoffDate.
 * Excludes future post-entry deals and invalid/missing values.
 * Returns null when no valid qualifying deal exists (never coerces missing data to 0).
 */
export function computeNetBulkValueCrAsOfDate(
  bulkDeals: ReadonlyArray<BulkBlockDealItem>,
  symbol: string,
  cutoffDate: string | null | undefined,
  signedValueFn: (deal: BulkBlockDealItem) => number | null
): number | null {
  const sym = (symbol || '').trim().toUpperCase();
  const cutoff = typeof cutoffDate === 'string' && ISO_DATE_RE.test(cutoffDate.trim())
    ? cutoffDate.trim()
    : null;
  if (!sym || !cutoff) return null;

  let sum = 0;
  let validCount = 0;
  for (const deal of bulkDeals) {
    const dealSym = (deal.symbol || '').trim().toUpperCase();
    if (dealSym !== sym) continue;
    const dealDate = typeof deal.date === 'string' ? deal.date.trim() : '';
    if (!ISO_DATE_RE.test(dealDate) || dealDate > cutoff) continue;
    const signed = signedValueFn(deal);
    if (signed === null || !Number.isFinite(signed) || signed === 0) continue;
    sum += signed;
    validCount += 1;
  }

  return validCount > 0 ? round(sum, 2) : null;
}
