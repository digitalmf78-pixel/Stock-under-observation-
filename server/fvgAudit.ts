import type { DailyBhavRow } from '../src/types/trading.ts';
import type { BrokerCallShadowNote } from './brokerCallExtractor.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import {
  resolveAvwapProxyReadOnly,
  type AvwapProxyMetrics,
  type AvwapResolutionSource,
  type StockBehaviorRecord,
} from './stockBehaviorLedger.ts';
import { computeStructuralInvalidationFloor } from './aiAdvisorAgent.ts';

export const MAX_FVG_AUDIT_ITEMS = 10 as const;
export const FVG_AUDIT_SHADOW_CAP_PCT = 50 as const;

export type FvgDirection = 'BULL' | 'BEAR';
export type FvgFillState = 'UNFILLED' | 'CE_RETEST' | 'PARTIAL' | 'BREACHED' | 'NONE';

export interface DailyFvgSummary {
  direction: FvgDirection;
  gapLow: number;
  gapHigh: number;
  ceMidpoint: number;
  gapFormedDate: string;
  fillState: FvgFillState;
  latestClose: number;
  barsSinceGap: number;
}

export interface FvgAuditCandidateInput {
  symbol: string;
  displayLabel?: string | null;
  asOfDate?: string | null;
  ledgerRec?: StockBehaviorRecord | null;
  history?: ReadonlyArray<DailyBhavRow> | null;
  quarantined?: boolean;
  isWhipsawProne?: boolean;
  shadowConfidenceCap?: number | null;
  brokerCallShadow?: BrokerCallShadowNote | null;
}

export interface FvgAuditItem {
  symbol: string;
  displayLabel: string | null;
  asOfDate: string | null;
  horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
  avwapSource: AvwapResolutionSource;
  ledgerAsOfDate: string | null;
  staleLedgerBypassed: boolean;
  discontinuityQuarantined: boolean;
  avwapProxy: AvwapProxyMetrics | null;
  latestFvg: DailyFvgSummary | null;
  pakkaSlFloor: number | null;
  floorStatus: 'AVAILABLE' | 'UNAVAILABLE' | 'QUARANTINED';
  floorBreached: boolean | null;
  evidenceStatus: 'COMPLETE' | 'INSUFFICIENT_EVIDENCE';
  abstentionReason: string | null;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: number;
    autoBoostBlocked: true;
  };
  brokerShadowIsolated: {
    brokerHouse: string;
    brokerRating: string;
    brokerTarget12m: number | null;
    reportDate: string;
    horizon: '12M_BROKER_SHADOW';
    verified: false;
    overwroteSwingLevels: false;
  } | null;
}

export interface FvgAuditResult {
  readOnly: true;
  asOfDate: string | null;
  maxItemsCap: typeof MAX_FVG_AUDIT_ITEMS;
  candidatePoolCount: number;
  evaluatedCount: number;
  items: FvgAuditItem[];
}

function finitePositiveOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function filterValidPitBars(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string
): DailyBhavRow[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const filtered: DailyBhavRow[] = [];
  for (const b of history) {
    if (!b || typeof b.date !== 'string') continue;
    const d = b.date.trim();
    if (!isValidIsoCalendarDateFast(d) || d > asOfDate) continue;
    const h = finitePositiveOrNull(b.high);
    const l = finitePositiveOrNull(b.low);
    const c = finitePositiveOrNull(b.close);
    if (h === null || l === null || c === null || h < l) continue;
    filtered.push({ ...b, date: d });
  }
  if (filtered.length <= 1) return filtered;
  filtered.sort((a, b) => a.date.localeCompare(b.date));
  // Deduplicate keeping last valid bar per session date
  const deduped: DailyBhavRow[] = [];
  for (const b of filtered) {
    if (deduped.length > 0 && deduped[deduped.length - 1].date === b.date) {
      deduped[deduped.length - 1] = b;
    } else {
      deduped.push(b);
    }
  }
  return deduped;
}

/**
 * Detects the most recent daily Fair Value Gap (3-candle rule) strictly on bars <= asOfDate.
 * Bullish: Candle 3 Low > Candle 1 High.
 * Bearish: Candle 3 High < Candle 1 Low.
 * Classifies subsequent price action up to asOfDate as UNFILLED / PARTIAL / CE_RETEST / BREACHED.
 */
export function detectLatestDailyFvg(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string,
  lookbackBars = 40
): DailyFvgSummary | null {
  if (!isValidIsoCalendarDateFast(asOfDate)) return null;
  const bars = filterValidPitBars(history, asOfDate);
  if (bars.length < 3) return null;

  const latestIdx = bars.length - 1;
  const latestClose = finitePositiveOrNull(bars[latestIdx].close);
  if (latestClose === null) return null;

  const startIdx = Math.max(2, bars.length - Math.max(3, Math.floor(lookbackBars)));
  for (let i = latestIdx; i >= startIdx; i--) {
    const c1 = bars[i - 2];
    const c3 = bars[i];
    const c1High = finitePositiveOrNull(c1.high);
    const c1Low = finitePositiveOrNull(c1.low);
    const c3High = finitePositiveOrNull(c3.high);
    const c3Low = finitePositiveOrNull(c3.low);
    if (c1High === null || c1Low === null || c3High === null || c3Low === null) continue;

    let direction: FvgDirection | null = null;
    let gapLow = 0;
    let gapHigh = 0;

    if (c3Low > c1High) {
      direction = 'BULL';
      gapLow = c1High;
      gapHigh = c3Low;
    } else if (c3High < c1Low) {
      direction = 'BEAR';
      gapLow = c3High;
      gapHigh = c1Low;
    }
    if (!direction) continue;

    const ceMidpoint = (gapLow + gapHigh) / 2;
    let touched = false;
    let touchedCe = false;
    let breached = false;

    for (let j = i + 1; j <= latestIdx; j++) {
      const b = bars[j];
      const bLow = finitePositiveOrNull(b.low);
      const bHigh = finitePositiveOrNull(b.high);
      const bClose = finitePositiveOrNull(b.close);
      if (bLow === null || bHigh === null || bClose === null) continue;

      if (direction === 'BULL') {
        if (bLow < gapHigh) touched = true;
        if (bLow <= ceMidpoint) touchedCe = true;
        if (bClose < gapLow) breached = true;
      } else {
        if (bHigh > gapLow) touched = true;
        if (bHigh >= ceMidpoint) touchedCe = true;
        if (bClose > gapHigh) breached = true;
      }
    }

    const fillState: FvgFillState = breached
      ? 'BREACHED'
      : touchedCe
        ? 'CE_RETEST'
        : touched
          ? 'PARTIAL'
          : 'UNFILLED';

    return {
      direction,
      gapLow: round2(gapLow),
      gapHigh: round2(gapHigh),
      ceMidpoint: round2(ceMidpoint),
      gapFormedDate: c3.date,
      fillState,
      latestClose: round2(latestClose),
      barsSinceGap: latestIdx - i,
    };
  }

  return null;
}

/**
 * Strictly read-only, single-symbol FVG + Pakka SL Floor audit reusing the unified
 * aiAdvisorAgent / stockBehaviorLedger fallback pattern:
 * - LEDGER_OK: fresh ledger avwapProxy matching asOfDate
 * - IN_MEMORY_FALLBACK: computed strictly in memory from PIT bars when ledger is missing/stale
 * - QUARANTINED: fail-closed when explicit quarantine or discontinuity quarantine triggers
 * - UNAVAILABLE: insufficient PIT bars or missing evidence (never coerced to 0)
 */
export function auditSwingFvgAndFloor(
  input: FvgAuditCandidateInput,
  fallbackAsOfDate?: string | null
): FvgAuditItem {
  const symbol = String(input.symbol || '').trim().toUpperCase() || 'UNKNOWN';
  const rawAsOf = typeof input.asOfDate === 'string' && input.asOfDate.trim()
    ? input.asOfDate.trim()
    : typeof fallbackAsOfDate === 'string'
      ? fallbackAsOfDate.trim()
      : '';
  const asOfDate = isValidIsoCalendarDateFast(rawAsOf) ? rawAsOf : null;

  const boundedCap =
    typeof input.shadowConfidenceCap === 'number' &&
    Number.isFinite(input.shadowConfidenceCap) &&
    input.shadowConfidenceCap > 0
      ? Math.min(FVG_AUDIT_SHADOW_CAP_PCT, Math.round(input.shadowConfidenceCap))
      : FVG_AUDIT_SHADOW_CAP_PCT;

  const brokerShadowIsolated: FvgAuditItem['brokerShadowIsolated'] =
    input.brokerCallShadow &&
    asOfDate &&
    typeof input.brokerCallShadow.reportDate === 'string' &&
    isValidIsoCalendarDateFast(input.brokerCallShadow.reportDate.trim()) &&
    input.brokerCallShadow.reportDate.trim() <= asOfDate
      ? {
          brokerHouse: input.brokerCallShadow.brokerHouse,
          brokerRating: input.brokerCallShadow.brokerRating,
          brokerTarget12m: input.brokerCallShadow.brokerTarget12m ?? null,
          reportDate: input.brokerCallShadow.reportDate.trim(),
          horizon: '12M_BROKER_SHADOW',
          verified: false,
          overwroteSwingLevels: false,
        }
      : null;

  const baseShadowGuard: FvgAuditItem['shadowGuard'] = {
    observationStatus: 'SHADOW_UNVERIFIED',
    capPct: boundedCap,
    autoBoostBlocked: true,
  };

  if (!asOfDate) {
    return {
      symbol,
      displayLabel: input.displayLabel ?? null,
      asOfDate: null,
      horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
      avwapSource: 'UNAVAILABLE',
      ledgerAsOfDate: input.ledgerRec?.asOfDate ?? null,
      staleLedgerBypassed: false,
      discontinuityQuarantined: false,
      avwapProxy: null,
      latestFvg: null,
      pakkaSlFloor: null,
      floorStatus: 'UNAVAILABLE',
      floorBreached: null,
      evidenceStatus: 'INSUFFICIENT_EVIDENCE',
      abstentionReason: 'DATE_UNAVAILABLE: Valid ISO asOfDate required (fail-closed).',
      shadowGuard: baseShadowGuard,
      brokerShadowIsolated,
    };
  }

  const pitBars = filterValidPitBars(input.history, asOfDate);
  const resolved = resolveAvwapProxyReadOnly({
    ledgerRec: input.ledgerRec,
    history: pitBars,
    asOfDate,
    quarantined: Boolean(input.quarantined),
  });

  const latestFvg =
    resolved.avwapSource === 'QUARANTINED' ? null : detectLatestDailyFvg(pitBars, asOfDate);

  let pakkaSlFloor: number | null = null;
  let floorStatus: FvgAuditItem['floorStatus'] = 'UNAVAILABLE';
  let floorBreached: boolean | null = null;
  let evidenceStatus: FvgAuditItem['evidenceStatus'] = 'INSUFFICIENT_EVIDENCE';
  let abstentionReason: string | null = null;

  if (resolved.avwapSource === 'QUARANTINED') {
    floorStatus = 'QUARANTINED';
    abstentionReason = resolved.discontinuityQuarantined
      ? 'QUARANTINED: Unadjusted discontinuity detected; floor abstained (no coercion to 0).'
      : 'QUARANTINED: Symbol quarantined; floor abstained.';
  } else if (resolved.avwapProxy && resolved.avwapProxy.status === 'OK') {
    const inferredWhipsaw =
      typeof input.isWhipsawProne === 'boolean'
        ? input.isWhipsawProne
        : Boolean(
            typeof input.ledgerRec?.supportBehavior?.whipsawPos21SharePct === 'number' &&
              input.ledgerRec.supportBehavior.whipsawPos21SharePct <= 40
          );
    const computedFloor = computeStructuralInvalidationFloor(
      pitBars,
      asOfDate,
      resolved.avwapProxy,
      inferredWhipsaw
    );
    if (computedFloor !== null && Number.isFinite(computedFloor) && computedFloor > 0) {
      pakkaSlFloor = computedFloor;
      floorStatus = 'AVAILABLE';
      const latestClose =
        pitBars.length > 0 ? finitePositiveOrNull(pitBars[pitBars.length - 1].close) : null;
      floorBreached = latestClose !== null ? latestClose < pakkaSlFloor : null;
      evidenceStatus = 'COMPLETE';
    } else {
      abstentionReason =
        'INSUFFICIENT_EVIDENCE: Complete PIT OHLCV (>= 20 bars, ATR14) unavailable for Pakka SL Floor.';
    }
  } else {
    abstentionReason =
      'INSUFFICIENT_EVIDENCE: Ledger AVWAP missing/stale and insufficient PIT bars for in-memory fallback.';
  }

  return {
    symbol,
    displayLabel: input.displayLabel ?? null,
    asOfDate,
    horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
    avwapSource: resolved.avwapSource,
    ledgerAsOfDate: resolved.ledgerAsOfDate,
    staleLedgerBypassed: resolved.staleLedgerBypassed,
    discontinuityQuarantined: resolved.discontinuityQuarantined,
    avwapProxy: resolved.avwapProxy,
    latestFvg,
    pakkaSlFloor,
    floorStatus,
    floorBreached,
    evidenceStatus,
    abstentionReason,
    shadowGuard: baseShadowGuard,
    brokerShadowIsolated,
  };
}

/**
 * Runs a bounded, strictly read-only FVG + Pakka SL Floor audit (never writes to disk or caches).
 */
export function runReadOnlyFvgAudit(
  candidates: ReadonlyArray<FvgAuditCandidateInput>,
  options?: { asOfDate?: string | null; maxItems?: number }
): FvgAuditResult {
  const cap = Math.min(
    MAX_FVG_AUDIT_ITEMS,
    Math.max(1, Math.floor(options?.maxItems ?? MAX_FVG_AUDIT_ITEMS))
  );
  const seen = new Set<string>();
  const bounded: FvgAuditCandidateInput[] = [];
  for (const c of candidates) {
    if (!c || !c.symbol) continue;
    const sym = c.symbol.trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    bounded.push(c);
    if (bounded.length >= cap) break;
  }

  const effectiveAsOf =
    typeof options?.asOfDate === 'string' && isValidIsoCalendarDateFast(options.asOfDate.trim())
      ? options.asOfDate.trim()
      : bounded.find(
          (c) => typeof c.asOfDate === 'string' && isValidIsoCalendarDateFast(c.asOfDate.trim())
        )?.asOfDate?.trim() ?? null;

  const items = bounded.map((c) => auditSwingFvgAndFloor(c, effectiveAsOf));

  return {
    readOnly: true,
    asOfDate: effectiveAsOf,
    maxItemsCap: MAX_FVG_AUDIT_ITEMS,
    candidatePoolCount: candidates.length,
    evaluatedCount: items.length,
    items,
  };
}
