import type { FundamentalProfile, XbrlFiling } from '../src/types/trading.ts';
import { isAdjacentEpsQuarter } from './epsProvenance.ts';

const REQUIRED_QUARTERLY_VALUES = [
  'salesCr',
  'operatingProfitCr',
  'opmPct',
  'netProfitCr',
  'eps',
] as const;

function hasCompleteQuarterlyValues(
  quarter: NonNullable<FundamentalProfile['quarterlyHistory']>[number],
): boolean {
  return REQUIRED_QUARTERLY_VALUES.every(key =>
    typeof quarter[key] === 'number' && Number.isFinite(quarter[key])
  );
}

export function needsFundamentalRefresh(profile: FundamentalProfile | undefined, filings: XbrlFiling[]) {
  if (!profile || profile.fundamentalFreshness !== 'LATEST' || profile.coverage !== 'COMPLETE') return true;
  const measured = new Set(profile.checks.filter(c => c.status === 'PASS' || c.status === 'FAIL').map(c => c.key));
  if (measured.size !== 7) return true;

  const allHistory = [...(profile.quarterlyHistory ?? [])].sort((a, b) => b.period.localeCompare(a.period));
  // Four complete quarters are preferred. Three are accepted only when that is
  // the complete available history after a successful latest-source refresh.
  if (allHistory.length < 3) return true;
  const requiredDepth = allHistory.length >= 4 ? 4 : 3;
  const history = allHistory.slice(0, requiredDepth);
  if (!profile.reportingBasis || profile.reportingBasis === 'UNKNOWN') return true;
  if (history.some((q, i) => !hasCompleteQuarterlyValues(q) ||
    q.basis !== profile.reportingBasis ||
    (i > 0 && !isAdjacentEpsQuarter(history[i - 1].period, q.period)))) return true;

  return filings.some(f => f.financialPeriodEnd > history[0].period ||
    (f.financialPeriodEnd === history[0].period && f.publicationDate > profile.lastUpdatedUtc.slice(0, 10)));
}

export function selectWeekdayTargets(
  tiers: string[], radar: string[], needsRefresh: (symbol: string) => boolean,
  lastAttempt: Record<string, string>, session: string, limit: number,
): string[] {
  // Stable ties retain tier priority and the Radar universe's turnover ordering.
  return [...new Set([...tiers, ...radar])]
    .filter(sym => lastAttempt[sym] !== session && needsRefresh(sym))
    .sort((a, b) => (lastAttempt[a] ?? '').localeCompare(lastAttempt[b] ?? ''))
    .slice(0, limit);
}
