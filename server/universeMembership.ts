import fs from 'node:fs';
import path from 'node:path';

export const HARD_QUARANTINED_SYMBOLS = new Set(['SPAL', 'BLSE', 'VEDL', 'GAPCO']);

export const DEFAULT_UNIVERSE_MEMBERSHIP_PATH = path.join(
  process.cwd(),
  'data',
  'inputs',
  'nifty500_fno_membership.json'
);

export const FNO_EXPIRY_WEEK_FAST_SL_PCT = 16.57 as const;
export const FNO_EXPIRY_WEEK_REMINDER =
  'F&O expiry-week whipsaw risk (16.57% Day 1-2 fast SL on [F&O] breakouts): confirm 2-bar hold & avoid tight 1% stops';

export type UniverseTag = 'NIFTY_500' | 'NON_500' | 'UNVERIFIED';
export type UniverseDisplayLabel = '[F&O]' | '[N500-CASH]' | '[NON-500]' | '[UNVERIFIED]';
export type UniversePitStatus = 'PIT_ALIGNED' | 'PIT_UNVERIFIED';
export type SwingRadarSegmentFilter = 'ALL' | 'FNO' | 'N500_CASH';

export interface UniverseMembershipSnapshotFile {
  schemaVersion: number;
  asOfDate: string;
  fetchedAtUtc?: string;
  sources?: {
    nifty500?: string;
    fno?: string;
  };
  fnoExpiryColumn?: string;
  counts?: {
    nifty500?: number;
    fno?: number;
    fnoInNifty500?: number;
  };
  nifty500Symbols: string[];
  fnoSymbols: string[];
}

export interface CompiledUniverseMembership {
  asOfDate: string;
  fnoExpiryColumn: string | null;
  nifty500Set: ReadonlySet<string>;
  fnoSet: ReadonlySet<string>;
}

export interface UniverseMembershipInfo {
  symbol: string;
  universeTag: UniverseTag;
  isFno: boolean | null;
  displayLabel: UniverseDisplayLabel;
  pitStatus: UniversePitStatus;
  membershipAsOfDate: string | null;
  fnoExpiryColumn: string | null;
  expiryWeekReminder: string | null;
}

function parseIsoDayOffset(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    return null;
  }
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / 86_400_000);
}

let cachedPath = '';
let cachedMtimeMs = -1;
let cachedCompiled: CompiledUniverseMembership | null = null;

export function compileUniverseMembership(
  snapshot: UniverseMembershipSnapshotFile | null | undefined
): CompiledUniverseMembership | null {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    typeof snapshot.asOfDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.asOfDate) ||
    !Array.isArray(snapshot.nifty500Symbols) ||
    !Array.isArray(snapshot.fnoSymbols) ||
    snapshot.nifty500Symbols.length === 0
  ) {
    return null;
  }
  const nifty500Set = new Set<string>(
    snapshot.nifty500Symbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
  );
  const fnoSet = new Set<string>(
    snapshot.fnoSymbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
  );
  return {
    asOfDate: snapshot.asOfDate,
    fnoExpiryColumn:
      typeof snapshot.fnoExpiryColumn === 'string' && snapshot.fnoExpiryColumn.trim()
        ? snapshot.fnoExpiryColumn.trim()
        : null,
    nifty500Set,
    fnoSet,
  };
}

/**
 * Loads the official Nifty 500 + F&O membership snapshot from disk, cached by mtimeMs.
 * Never throws or makes network calls; returns null if missing/corrupt so callers fail closed as UNVERIFIED.
 */
export function loadUniverseMembershipSnapshot(
  filePath: string = DEFAULT_UNIVERSE_MEMBERSHIP_PATH
): CompiledUniverseMembership | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (cachedCompiled && cachedPath === filePath && cachedMtimeMs === stat.mtimeMs) {
      return cachedCompiled;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as UniverseMembershipSnapshotFile;
    const compiled = compileUniverseMembership(raw);
    if (!compiled) return null;
    cachedPath = filePath;
    cachedMtimeMs = stat.mtimeMs;
    cachedCompiled = compiled;
    return compiled;
  } catch {
    return null;
  }
}

/**
 * Evaluates PIT alignment of the loaded membership snapshot against `asOfDate`.
 * Never silently stamps today's constituent list onto past historical backtest dates:
 *   - Exact match or within 0..7 calendar days forward => 'PIT_ALIGNED'
 *   - Historical date (< snapshot.asOfDate), missing date, or >7 days stale => 'PIT_UNVERIFIED'
 */
export function evaluateMembershipPitStatus(
  snapshotAsOfDate: string | null | undefined,
  requestedAsOfDate: string | null | undefined
): UniversePitStatus {
  if (!snapshotAsOfDate || !requestedAsOfDate) return 'PIT_UNVERIFIED';
  const offsetDays = parseIsoDayOffset(snapshotAsOfDate, requestedAsOfDate);
  if (offsetDays === null) return 'PIT_UNVERIFIED';
  return offsetDays >= 0 && offsetDays <= 7 ? 'PIT_ALIGNED' : 'PIT_UNVERIFIED';
}

export function isHardQuarantinedSymbol(symbol: string | null | undefined): boolean {
  const sym = (symbol || '').trim().toUpperCase();
  return sym.length > 0 && HARD_QUARANTINED_SYMBOLS.has(sym);
}

/**
 * Deterministic Nifty 500 + F&O membership classifier with strict PIT labeling.
 * Missing/corrupt membership snapshots fail closed as universeTag='UNVERIFIED', isFno=null (never coerced).
 */
export function resolveUniverseMembership(
  symbol: string,
  asOfDate: string | null | undefined,
  snapshotOverride?: CompiledUniverseMembership | UniverseMembershipSnapshotFile | null
): UniverseMembershipInfo {
  const sym = (symbol || '').trim().toUpperCase();
  const compiled =
    snapshotOverride === undefined
      ? loadUniverseMembershipSnapshot()
      : snapshotOverride === null
        ? null
        : 'nifty500Set' in snapshotOverride
          ? snapshotOverride
          : compileUniverseMembership(snapshotOverride);

  if (!compiled || !sym) {
    return {
      symbol: sym || 'UNKNOWN',
      universeTag: 'UNVERIFIED',
      isFno: null,
      displayLabel: '[UNVERIFIED]',
      pitStatus: 'PIT_UNVERIFIED',
      membershipAsOfDate: null,
      fnoExpiryColumn: null,
      expiryWeekReminder: null,
    };
  }

  const pitStatus = evaluateMembershipPitStatus(compiled.asOfDate, asOfDate);
  const inNifty500 = compiled.nifty500Set.has(sym);
  const isFno = compiled.fnoSet.has(sym);

  if (!inNifty500) {
    return {
      symbol: sym,
      universeTag: 'NON_500',
      isFno,
      displayLabel: '[NON-500]',
      pitStatus,
      membershipAsOfDate: compiled.asOfDate,
      fnoExpiryColumn: compiled.fnoExpiryColumn,
      expiryWeekReminder: isFno ? FNO_EXPIRY_WEEK_REMINDER : null,
    };
  }

  return {
    symbol: sym,
    universeTag: 'NIFTY_500',
    isFno,
    displayLabel: isFno ? '[F&O]' : '[N500-CASH]',
    pitStatus,
    membershipAsOfDate: compiled.asOfDate,
    fnoExpiryColumn: compiled.fnoExpiryColumn,
    expiryWeekReminder: isFno ? FNO_EXPIRY_WEEK_REMINDER : null,
  };
}
