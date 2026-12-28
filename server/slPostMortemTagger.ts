import type { DailyBhavRow } from '../src/types/trading.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { mapSectorToNseIndex } from './sectorRotationAnalytics.ts';
import { isPublishedOnOrBeforeAsOfDate } from './shortlistCatalystNormalizer.ts';
import { FNO_EXPIRY_WEEK_FAST_SL_PCT } from './universeMembership.ts';
import {
  computeTrendTemplateFromHistory,
  formatTrendTemplateBriefLine,
  type TrendTemplateReadOnlyTelemetry,
} from './trendTemplateShadow.ts';

export const SL_GAP_DOWN_THRESHOLD_PCT = -2.0 as const;
export const SL_SECTOR_DRAG_DAY_THRESHOLD_PCT = -1.5 as const;
export const SL_SECTOR_DRAG_1M_THRESHOLD_PCT = -3.0 as const;
export const SL_SECTOR_DRAG_RRG_DAY_THRESHOLD_PCT = -0.8 as const;
export const SL_LIQUIDITY_TRAP_RVOL_MAX = 0.85 as const;
export const SL_LIQUIDITY_TRAP_DELIV_MAX_PCT = 30.0 as const;
export const SL_LIQUIDITY_TRAP_SLIPPAGE_MIN_PCT = 1.5 as const;
export const SL_EXPIRY_WICK_RECOVERY_MIN_RATIO = 0.45 as const;
export const SL_POST_MORTEM_SHADOW_CAP_PCT = 50 as const;
export const MAX_SL_POST_MORTEM_ITEMS = 10 as const;

export type SlPostMortemTag =
  | 'GAP_DOWN'
  | 'LIQUIDITY_TRAP'
  | 'SECTOR_DRAG'
  | 'EXPIRY_WHIPSAW'
  | 'UNCLASSIFIED_SL';

export const SL_POST_MORTEM_TAG_PRIORITY: ReadonlyArray<Exclude<SlPostMortemTag, 'UNCLASSIFIED_SL'>> = [
  'GAP_DOWN',
  'EXPIRY_WHIPSAW',
  'SECTOR_DRAG',
  'LIQUIDITY_TRAP',
];

export type SlPostMortemPitStatus =
  | 'PIT_VALID'
  | 'PIT_FUTURE_SL_BLOCKED'
  | 'DATE_UNAVAILABLE';

export interface SlPostMortemBrokerShadowInput {
  brokerHouse?: string | null;
  brokerRating?: string | null;
  reportDate?: string | null;
  verified?: boolean;
  horizon?: string | null;
}

export interface SlPostMortemInput {
  symbol: string;
  slDate: string | null | undefined;
  asOfDate: string | null | undefined;
  stopLossPrice?: number | null;
  invalidatingPriceFloor?: number | null;
  exitPrice?: number | null;
  entryPrice?: number | null;
  prevClose?: number | null;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  closePrice?: number | null;
  rvol?: number | null;
  delivPer?: number | null;
  slippagePct?: number | null;
  providerSector?: string | null;
  mappedSectorIndex?: string | null;
  sectorDayChangePct?: number | null;
  sectorReturn1mPct?: number | null;
  sectorRrgQuadrant?: string | null;
  isFno?: boolean | null;
  isExpiryWindow?: boolean | null;
  daysSinceEntry?: number | null;
  brokerCallShadow?: SlPostMortemBrokerShadowInput | null;
  shadowConfidenceCap?: number | null;
  trendTemplate?: TrendTemplateReadOnlyTelemetry | null;
}

export interface SlPostMortemResult {
  symbol: string;
  slDate: string | null;
  asOfDate: string | null;
  horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
  primaryTag: SlPostMortemTag;
  secondaryTags: SlPostMortemTag[];
  pitStatus: SlPostMortemPitStatus;
  evidenceMissing: string[];
  flags: string[];
  hinglishNote: string;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: number;
    autoBoostBlocked: true;
  };
  brokerShadowIsolated: {
    horizon: '12M_BROKER_SHADOW';
    verified: false;
    overwroteSwingLevels: false;
  } | null;
  metrics: {
    gapPct: number | null;
    slippagePct: number | null;
    wickThroughRecovered: boolean | null;
    mappedSectorIndex: string | null;
    isExpiryWindow: boolean | null;
  };
  trendTemplate?: TrendTemplateReadOnlyTelemetry | null;
}

export interface SlPostMortemReport {
  readOnly: true;
  asOfDate: string | null;
  maxItemsCap: typeof MAX_SL_POST_MORTEM_ITEMS;
  candidatePoolCount: number;
  evaluatedCount: number;
  countsByTag: Record<SlPostMortemTag, number>;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: number;
    autoBoostBlocked: true;
  };
  items: SlPostMortemResult[];
}

/** Runtime validator for persisted SL Post-Mortem reports before cache/UI consumption. */
export function isValidSlPostMortemReport(value: unknown): value is SlPostMortemReport {
  const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const nullableNumber = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));
  const nullableDate = (v: unknown) => v === null || (typeof v === 'string' && isValidIsoCalendarDateFast(v));
  const validTags = ['GAP_DOWN', 'LIQUIDITY_TRAP', 'SECTOR_DRAG', 'EXPIRY_WHIPSAW', 'UNCLASSIFIED_SL'];
  if (!isRecord(value) || value.readOnly !== true || !nullableDate(value.asOfDate)) return false;
  if (value.maxItemsCap !== MAX_SL_POST_MORTEM_ITEMS || !Number.isInteger(value.candidatePoolCount) || (value.candidatePoolCount as number) < 0 || !Number.isInteger(value.evaluatedCount) || (value.evaluatedCount as number) < 0) return false;
  if (!isRecord(value.countsByTag) || !validTags.every((tag) => Number.isInteger(value.countsByTag[tag]) && (value.countsByTag[tag] as number) >= 0)) return false;
  if (!isRecord(value.shadowGuard) || value.shadowGuard.observationStatus !== 'SHADOW_UNVERIFIED' || value.shadowGuard.autoBoostBlocked !== true || typeof value.shadowGuard.capPct !== 'number' || !Number.isFinite(value.shadowGuard.capPct) || value.shadowGuard.capPct < 0 || value.shadowGuard.capPct > SL_POST_MORTEM_SHADOW_CAP_PCT) return false;
  if (!Array.isArray(value.items) || value.items.length !== value.evaluatedCount || value.items.length > MAX_SL_POST_MORTEM_ITEMS) return false;
  return value.items.every((item) => {
    if (!isRecord(item) || typeof item.symbol !== 'string' || !item.symbol.trim() || !nullableDate(item.slDate) || !nullableDate(item.asOfDate)) return false;
    if (item.horizon !== 'T_PLUS_1_TO_T_PLUS_21_SWING' || !validTags.includes(String(item.primaryTag)) || !Array.isArray(item.secondaryTags) || !item.secondaryTags.every((tag) => validTags.includes(String(tag)))) return false;
    if (!['PIT_VALID', 'PIT_FUTURE_SL_BLOCKED', 'DATE_UNAVAILABLE'].includes(String(item.pitStatus))) return false;
    if (!Array.isArray(item.evidenceMissing) || !item.evidenceMissing.every((v) => typeof v === 'string') || !Array.isArray(item.flags) || !item.flags.every((v) => typeof v === 'string') || typeof item.hinglishNote !== 'string') return false;
    if (!isRecord(item.shadowGuard) || item.shadowGuard.observationStatus !== 'SHADOW_UNVERIFIED' || item.shadowGuard.autoBoostBlocked !== true || typeof item.shadowGuard.capPct !== 'number' || item.shadowGuard.capPct < 0 || item.shadowGuard.capPct > SL_POST_MORTEM_SHADOW_CAP_PCT) return false;
    if (!isRecord(item.metrics) || !['gapPct', 'slippagePct'].every((key) => nullableNumber(item.metrics[key])) || !(item.metrics.wickThroughRecovered === null || typeof item.metrics.wickThroughRecovered === 'boolean') || !nullableNumber(item.metrics.isExpiryWindow as unknown as number | null) && typeof item.metrics.isExpiryWindow !== 'boolean' || !nullableNumber(item.metrics.mappedSectorIndex as unknown as number | null) && typeof item.metrics.mappedSectorIndex !== 'string') return false;
    if (item.brokerShadowIsolated !== null && !isRecord(item.brokerShadowIsolated)) return false;
    if (item.trendTemplate !== undefined && item.trendTemplate !== null && !isRecord(item.trendTemplate)) return false;
    return true;
  });
}


function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFinitePos(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function fmtInr(v: number | null | undefined): string {
  if (!isFinitePos(v)) return 'UNAVAILABLE';
  return `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

/**
 * Aligned with brainDiagnostics.ts expiry-week rule:
 * last 7 calendar days of the calendar month in UTC (`lastDay - day <= 6`).
 */
export function isFnoExpiryWeekWindow(dateIso: string | null | undefined): boolean | null {
  const clean = typeof dateIso === 'string' ? dateIso.trim() : '';
  if (!clean || !isValidIsoCalendarDateFast(clean)) return null;
  const [y, m, d] = clean.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return lastDay - d <= 6;
}

function buildShadowGuard(capInput: unknown): SlPostMortemResult['shadowGuard'] {
  const boundedCap = isFinitePos(capInput)
    ? Math.min(SL_POST_MORTEM_SHADOW_CAP_PCT, Math.round(capInput))
    : SL_POST_MORTEM_SHADOW_CAP_PCT;
  return {
    observationStatus: 'SHADOW_UNVERIFIED',
    capPct: boundedCap,
    autoBoostBlocked: true,
  };
}

export function classifySlPostMortem(input: SlPostMortemInput): SlPostMortemResult {
  const symbol = String(input.symbol || '').trim().toUpperCase() || 'UNKNOWN';
  const rawSlDate = typeof input.slDate === 'string' ? input.slDate.trim() : '';
  const rawAsOf = typeof input.asOfDate === 'string' ? input.asOfDate.trim() : '';
  const hasSlDate = Boolean(rawSlDate && isValidIsoCalendarDateFast(rawSlDate));
  const hasAsOfDate = Boolean(rawAsOf && isValidIsoCalendarDateFast(rawAsOf));
  const slDate = hasSlDate ? rawSlDate : null;
  const asOfDate = hasAsOfDate ? rawAsOf : null;
  const shadowGuard = buildShadowGuard(input.shadowConfidenceCap);

  const emptyMetrics: SlPostMortemResult['metrics'] = {
    gapPct: null,
    slippagePct: null,
    wickThroughRecovered: null,
    mappedSectorIndex: null,
    isExpiryWindow: null,
  };

  // Strict PIT fail-closed: missing/invalid dates
  if (!slDate || !asOfDate) {
    const missing: string[] = [];
    if (!slDate) missing.push('valid slDate');
    if (!asOfDate) missing.push('valid asOfDate');
    return {
      symbol,
      slDate,
      asOfDate,
      horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
      primaryTag: 'UNCLASSIFIED_SL',
      secondaryTags: [],
      pitStatus: 'DATE_UNAVAILABLE',
      evidenceMissing: missing,
      flags: ['INSUFFICIENT_EVIDENCE'],
      hinglishNote: `${symbol}: SL post-mortem blocked (DATE_UNAVAILABLE — ${missing.join(', ')} missing). Shadow cap <= ${shadowGuard.capPct}%.`,
      shadowGuard,
      brokerShadowIsolated: null,
      metrics: emptyMetrics,
    };
  }

  // Strict PIT fail-closed: future slDate > asOfDate
  if (slDate > asOfDate) {
    return {
      symbol,
      slDate,
      asOfDate,
      horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
      primaryTag: 'UNCLASSIFIED_SL',
      secondaryTags: [],
      pitStatus: 'PIT_FUTURE_SL_BLOCKED',
      evidenceMissing: [`Future slDate ${slDate} > asOfDate ${asOfDate}`],
      flags: ['PIT_FUTURE_SL_BLOCKED', 'INSUFFICIENT_EVIDENCE'],
      hinglishNote: `${symbol}: PIT guard ne future slDate (${slDate} > ${asOfDate}) ko block kiya — zero lookahead, UNCLASSIFIED_SL.`,
      shadowGuard,
      brokerShadowIsolated: null,
      metrics: emptyMetrics,
    };
  }

  // Keep 12M_BROKER_SHADOW strictly isolated from T+1..T+21 swing SL diagnosis
  let brokerShadowIsolated: SlPostMortemResult['brokerShadowIsolated'] = null;
  if (
    input.brokerCallShadow &&
    input.brokerCallShadow.reportDate &&
    isPublishedOnOrBeforeAsOfDate(input.brokerCallShadow.reportDate, asOfDate)
  ) {
    brokerShadowIsolated = {
      horizon: '12M_BROKER_SHADOW',
      verified: false,
      overwroteSwingLevels: false,
    };
  }

  const evidenceMissing: string[] = [];
  const flags: string[] = [];
  const matchedTags: Exclude<SlPostMortemTag, 'UNCLASSIFIED_SL'>[] = [];
  const reasons: string[] = [];

  const stopLossPrice = isFinitePos(input.stopLossPrice) ? input.stopLossPrice : null;
  const invalidatingFloor = isFinitePos(input.invalidatingPriceFloor)
    ? input.invalidatingPriceFloor
    : null;
  const effectiveFloor =
    stopLossPrice !== null && invalidatingFloor !== null
      ? Math.max(stopLossPrice, invalidatingFloor)
      : (invalidatingFloor ?? stopLossPrice);

  const openPrice = isFinitePos(input.openPrice) ? input.openPrice : null;
  const highPrice = isFinitePos(input.highPrice) ? input.highPrice : null;
  const lowPrice = isFinitePos(input.lowPrice) ? input.lowPrice : null;
  const closePrice = isFinitePos(input.closePrice) ? input.closePrice : null;
  const prevClose = isFinitePos(input.prevClose) ? input.prevClose : null;
  const exitPrice = isFinitePos(input.exitPrice) ? input.exitPrice : null;

  // 1. GAP_DOWN
  const gapPct =
    openPrice !== null && prevClose !== null
      ? round2(((openPrice - prevClose) / prevClose) * 100)
      : null;
  const openedBelowFloor =
    openPrice !== null && effectiveFloor !== null && openPrice < effectiveFloor;
  if (openPrice === null || (prevClose === null && effectiveFloor === null)) {
    evidenceMissing.push('open/prevClose gap data');
  } else if (
    (gapPct !== null && gapPct <= SL_GAP_DOWN_THRESHOLD_PCT) ||
    openedBelowFloor
  ) {
    matchedTags.push('GAP_DOWN');
    const gapParts: string[] = [];
    if (gapPct !== null) gapParts.push(`gap ${gapPct.toFixed(2)}%`);
    if (openedBelowFloor && effectiveFloor !== null) {
      gapParts.push(`open ${fmtInr(openPrice)} < SL floor ${fmtInr(effectiveFloor)}`);
    }
    reasons.push(`GAP_DOWN (${gapParts.join(', ')})`);
  }

  // 2. EXPIRY_WHIPSAW (F&O inside expiry window + intraday reversal / wick-through)
  const isFno = typeof input.isFno === 'boolean' ? input.isFno : null;
  const isExpiryWindow =
    typeof input.isExpiryWindow === 'boolean'
      ? input.isExpiryWindow
      : isFno === true
        ? isFnoExpiryWeekWindow(slDate)
        : isFno === false
          ? false
          : null;

  let wickThroughRecovered: boolean | null = null;
  const stopRef = stopLossPrice ?? effectiveFloor;
  if (lowPrice !== null && closePrice !== null && stopRef !== null) {
    const range = highPrice !== null && highPrice > lowPrice ? highPrice - lowPrice : null;
    const lowerClosePos = range !== null ? (closePrice - lowPrice) / range : null;
    const touchedStop = lowPrice <= stopRef || (exitPrice !== null && exitPrice <= stopRef);
    wickThroughRecovered =
      touchedStop &&
      (closePrice > stopRef ||
        (lowerClosePos !== null && lowerClosePos >= SL_EXPIRY_WICK_RECOVERY_MIN_RATIO));
  }

  if (isFno === null) {
    evidenceMissing.push('F&O membership');
  } else if (isFno === true && isExpiryWindow === true) {
    if (wickThroughRecovered === null) {
      evidenceMissing.push('intraday OHLC wick-through data');
    } else if (wickThroughRecovered) {
      matchedTags.push('EXPIRY_WHIPSAW');
      flags.push('FNO_EXPIRY_WEEK_FAST_SL_16_57');
      const dayNote =
        isFiniteNum(input.daysSinceEntry) && input.daysSinceEntry <= 2
          ? ` Day ${Math.max(1, Math.round(input.daysSinceEntry))} fast-SL`
          : ' expiry-week wick-through';
      reasons.push(
        `EXPIRY_WHIPSAW ([F&O]${dayNote}; ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 fast-SL guard)`
      );
    }
  }

  // 3. SECTOR_DRAG (never force-map unmapped providerSector)
  const rawSector = typeof input.providerSector === 'string' ? input.providerSector.trim() : '';
  const explicitMapped =
    typeof input.mappedSectorIndex === 'string' && input.mappedSectorIndex.trim()
      ? input.mappedSectorIndex.trim()
      : null;
  const resolvedSectorIndex =
    explicitMapped ?? (rawSector ? mapSectorToNseIndex(rawSector)?.indexName ?? null : null);

  if (!resolvedSectorIndex && rawSector) {
    flags.push('UNMAPPED_SECTOR_DRAG');
    evidenceMissing.push(`mapped NSE sector index (${rawSector})`);
  } else if (!resolvedSectorIndex) {
    evidenceMissing.push('sector mapping');
  } else {
    const secDay = isFiniteNum(input.sectorDayChangePct) ? input.sectorDayChangePct : null;
    const sec1m = isFiniteNum(input.sectorReturn1mPct) ? input.sectorReturn1mPct : null;
    const secQuad =
      typeof input.sectorRrgQuadrant === 'string'
        ? input.sectorRrgQuadrant.trim().toUpperCase()
        : '';

    if (secDay === null && sec1m === null) {
      evidenceMissing.push(`sector index move (${resolvedSectorIndex})`);
    } else {
      const sharpDayDrop = secDay !== null && secDay <= SL_SECTOR_DRAG_DAY_THRESHOLD_PCT;
      const sharp1mDrop = sec1m !== null && sec1m <= SL_SECTOR_DRAG_1M_THRESHOLD_PCT;
      const weakRrgDrag =
        (secQuad === 'LAGGING' || secQuad === 'WEAKENING') &&
        secDay !== null &&
        secDay <= SL_SECTOR_DRAG_RRG_DAY_THRESHOLD_PCT;

      if (sharpDayDrop || sharp1mDrop || weakRrgDrag) {
        matchedTags.push('SECTOR_DRAG');
        const secParts: string[] = [resolvedSectorIndex];
        if (secDay !== null) secParts.push(`1D ${secDay.toFixed(2)}%`);
        if (sec1m !== null) secParts.push(`1M ${sec1m.toFixed(2)}%`);
        if (secQuad) secParts.push(`RRG ${secQuad}`);
        reasons.push(`SECTOR_DRAG (${secParts.join(', ')})`);
      }
    }
  }

  // 4. LIQUIDITY_TRAP (fail-closed INSUFFICIENT_EVIDENCE when footprint missing)
  const hasRvol = isFiniteNum(input.rvol);
  const hasDeliv = isFiniteNum(input.delivPer);
  const computedSlippagePct = isFiniteNum(input.slippagePct)
    ? round2(input.slippagePct)
    : stopLossPrice !== null && exitPrice !== null && exitPrice < stopLossPrice
      ? round2(((stopLossPrice - exitPrice) / stopLossPrice) * 100)
      : null;

  if (!hasRvol && !hasDeliv && computedSlippagePct === null) {
    evidenceMissing.push('RVOL/Delivery footprint');
    flags.push('INSUFFICIENT_EVIDENCE');
  } else {
    if (!hasRvol) evidenceMissing.push('RVOL');
    if (!hasDeliv) evidenceMissing.push('Delivery %');

    const weakRvol = hasRvol && input.rvol! <= SL_LIQUIDITY_TRAP_RVOL_MAX;
    const lowDeliv = hasDeliv && input.delivPer! < SL_LIQUIDITY_TRAP_DELIV_MAX_PCT;
    const wideSlippage =
      computedSlippagePct !== null && computedSlippagePct >= SL_LIQUIDITY_TRAP_SLIPPAGE_MIN_PCT;

    if (weakRvol || lowDeliv || wideSlippage) {
      matchedTags.push('LIQUIDITY_TRAP');
      const liqParts: string[] = [];
      if (weakRvol) liqParts.push(`RVOL ${input.rvol!.toFixed(2)}x`);
      if (lowDeliv) liqParts.push(`Delivery ${input.delivPer!.toFixed(1)}%`);
      if (wideSlippage && computedSlippagePct !== null) {
        liqParts.push(`slippage ${computedSlippagePct.toFixed(2)}%`);
      }
      reasons.push(`LIQUIDITY_TRAP (${liqParts.join(', ')})`);
    }
  }

  // Deterministic priority selection
  const ordered: SlPostMortemTag[] = SL_POST_MORTEM_TAG_PRIORITY.filter((tag) =>
    matchedTags.includes(tag)
  );
  const primaryTag: SlPostMortemTag = ordered.length > 0 ? ordered[0] : 'UNCLASSIFIED_SL';
  const secondaryTags: SlPostMortemTag[] = ordered.slice(1);

  if (primaryTag === 'UNCLASSIFIED_SL' && !flags.includes('INSUFFICIENT_EVIDENCE')) {
    if (evidenceMissing.length > 0) flags.push('INSUFFICIENT_EVIDENCE');
  }

  // Hinglish diagnostic note
  let hinglishNote: string;
  if (primaryTag === 'UNCLASSIFIED_SL') {
    const missTxt =
      evidenceMissing.length > 0
        ? `Missing evidence: ${evidenceMissing.join(', ')}.`
        : 'Mixed/borderline stop-out; koi single dominant cause confirm nahi hua.';
    const unmappedNote = flags.includes('UNMAPPED_SECTOR_DRAG')
      ? ' UNMAPPED_SECTOR_DRAG (sector force-map nahi kiya).'
      : '';
    hinglishNote = `${symbol} (${slDate}): UNCLASSIFIED_SL — ${missTxt}${unmappedNote} Shadow cap <= ${shadowGuard.capPct}%.`;
  } else {
    const secTxt =
      secondaryTags.length > 0 ? ` Secondary: ${secondaryTags.join(', ')}.` : '';
    const unmappedNote = flags.includes('UNMAPPED_SECTOR_DRAG')
      ? ' Sector unmapped (UNMAPPED_SECTOR_DRAG).'
      : '';
    const insuffNote =
      flags.includes('INSUFFICIENT_EVIDENCE') && evidenceMissing.length > 0
        ? ` Missing: ${evidenceMissing.join(', ')}.`
        : '';
    const brokerNote = brokerShadowIsolated
      ? ' 12M_BROKER_SHADOW alag rakha gaya (swing SL untouched).'
      : '';
    hinglishNote = `${symbol} (${slDate}): ${reasons.join('; ')}.${secTxt}${unmappedNote}${insuffNote}${brokerNote} Read-only shadow diagnostic (cap <= ${shadowGuard.capPct}%).`;
  }

  const ttNote = input.trendTemplate
    ? ` ${formatTrendTemplateBriefLine(input.trendTemplate)}`
    : '';

  return {
    symbol,
    slDate,
    asOfDate,
    horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
    primaryTag,
    secondaryTags,
    pitStatus: 'PIT_VALID',
    evidenceMissing,
    flags: Array.from(new Set(flags)),
    hinglishNote: `${hinglishNote}${ttNote}`,
    shadowGuard,
    brokerShadowIsolated,
    metrics: {
      gapPct,
      slippagePct: computedSlippagePct,
      wickThroughRecovered,
      mappedSectorIndex: resolvedSectorIndex,
      isExpiryWindow,
    },
    ...(input.trendTemplate ? { trendTemplate: input.trendTemplate } : {}),
  };
}

/**
 * Pure PIT-safe helper extracting exit-bar and prior-close fields from Bhavcopy history
 * strictly up to `min(slDate, asOfDate)`. Zero lookahead; zero mutation.
 */
export function buildSlPostMortemInputFromHistory(params: {
  symbol: string;
  slDate: string | null | undefined;
  asOfDate: string | null | undefined;
  history: ReadonlyArray<DailyBhavRow> | null | undefined;
  stopLossPrice?: number | null;
  invalidatingPriceFloor?: number | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  rvol?: number | null;
  delivPer?: number | null;
  providerSector?: string | null;
  sectorDayChangePct?: number | null;
  sectorReturn1mPct?: number | null;
  sectorRrgQuadrant?: string | null;
  isFno?: boolean | null;
  daysSinceEntry?: number | null;
  brokerCallShadow?: SlPostMortemBrokerShadowInput | null;
}): SlPostMortemInput {
  const slDate = typeof params.slDate === 'string' ? params.slDate.trim() : '';
  const asOfDate = typeof params.asOfDate === 'string' ? params.asOfDate.trim() : '';
  const validPair =
    isValidIsoCalendarDateFast(slDate) &&
    isValidIsoCalendarDateFast(asOfDate) &&
    slDate <= asOfDate;

  let slBar: DailyBhavRow | null = null;
  let prevBar: DailyBhavRow | null = null;
  if (validPair && Array.isArray(params.history) && params.history.length > 0) {
    const pitBars = params.history
      .filter((b) => b && isValidIsoCalendarDateFast(b.date) && b.date <= slDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    const idx = pitBars.findIndex((b) => b.date === slDate);
    if (idx >= 0) {
      slBar = pitBars[idx];
      prevBar = idx > 0 ? pitBars[idx - 1] : null;
    }
  }

  return {
    symbol: params.symbol,
    slDate: params.slDate,
    asOfDate: params.asOfDate,
    stopLossPrice: params.stopLossPrice ?? null,
    invalidatingPriceFloor: params.invalidatingPriceFloor ?? null,
    entryPrice: params.entryPrice ?? null,
    exitPrice: params.exitPrice ?? null,
    prevClose:
      slBar && isFinitePos(slBar.prevClose)
        ? slBar.prevClose
        : prevBar && isFinitePos(prevBar.close)
          ? prevBar.close
          : null,
    openPrice: slBar && isFinitePos(slBar.open) ? slBar.open : null,
    highPrice: slBar && isFinitePos(slBar.high) ? slBar.high : null,
    lowPrice: slBar && isFinitePos(slBar.low) ? slBar.low : null,
    closePrice: slBar && isFinitePos(slBar.close) ? slBar.close : null,
    rvol: params.rvol ?? null,
    delivPer:
      isFiniteNum(params.delivPer)
        ? params.delivPer
        : slBar && isFiniteNum(slBar.delivPer)
          ? slBar.delivPer
          : null,
    providerSector: params.providerSector ?? null,
    sectorDayChangePct: params.sectorDayChangePct ?? null,
    sectorReturn1mPct: params.sectorReturn1mPct ?? null,
    sectorRrgQuadrant: params.sectorRrgQuadrant ?? null,
    isFno: params.isFno ?? null,
    daysSinceEntry: params.daysSinceEntry ?? null,
    brokerCallShadow: params.brokerCallShadow ?? null,
    trendTemplate:
      validPair && Array.isArray(params.history) && params.history.length > 0
        ? computeTrendTemplateFromHistory({
            symbol: params.symbol,
            asOfDate: slDate,
            history: params.history,
          })
        : null,
  };
}

export function buildSlPostMortemReport(
  inputs: ReadonlyArray<SlPostMortemInput>,
  options?: { asOfDate?: string | null; maxItems?: number }
): SlPostMortemReport {
  const cap = Math.min(
    MAX_SL_POST_MORTEM_ITEMS,
    Math.max(1, Math.floor(options?.maxItems ?? 5))
  );
  const effectiveAsOf =
    typeof options?.asOfDate === 'string' && isValidIsoCalendarDateFast(options.asOfDate.trim())
      ? options.asOfDate.trim()
      : inputs.find(
          (c) => typeof c.asOfDate === 'string' && isValidIsoCalendarDateFast(c.asOfDate.trim())
        )?.asOfDate?.trim() ?? null;

  const seen = new Set<string>();
  const deduped: SlPostMortemInput[] = [];
  for (const item of inputs) {
    if (!item || !item.symbol) continue;
    const key = `${item.symbol.trim().toUpperCase()}|${(item.slDate || '').trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
    if (deduped.length >= cap) break;
  }

  const results = deduped.map((item) =>
    classifySlPostMortem({
      ...item,
      asOfDate: item.asOfDate ?? effectiveAsOf,
    })
  );

  const countsByTag: Record<SlPostMortemTag, number> = {
    GAP_DOWN: 0,
    LIQUIDITY_TRAP: 0,
    SECTOR_DRAG: 0,
    EXPIRY_WHIPSAW: 0,
    UNCLASSIFIED_SL: 0,
  };
  for (const r of results) {
    countsByTag[r.primaryTag] += 1;
  }

  return {
    readOnly: true,
    asOfDate: effectiveAsOf,
    maxItemsCap: MAX_SL_POST_MORTEM_ITEMS,
    candidatePoolCount: inputs.length,
    evaluatedCount: results.length,
    countsByTag,
    shadowGuard: {
      observationStatus: 'SHADOW_UNVERIFIED',
      capPct: SL_POST_MORTEM_SHADOW_CAP_PCT,
      autoBoostBlocked: true,
    },
    items: results,
  };
}

export function formatSlPostMortemHinglishBlock(
  report: SlPostMortemReport | null | undefined,
  maxLines: number = 5
): string[] {
  if (!report || !Array.isArray(report.items) || report.items.length === 0) {
    return [];
  }
  const safeMax = Math.max(1, Math.min(MAX_SL_POST_MORTEM_ITEMS, Math.floor(maxLines)));
  const summaryParts = (
    Object.entries(report.countsByTag) as Array<[SlPostMortemTag, number]>
  )
    .filter(([, count]) => count > 0)
    .map(([tag, count]) => `${tag}: ${count}`);

  const lines: string[] = [
    `• SL पोस्ट-मॉर्टम ऑडिट (केवल पठन हेतु | शैडो <= ${SL_POST_MORTEM_SHADOW_CAP_PCT}%)${
      summaryParts.length > 0 ? ` [${summaryParts.join(', ')}]` : ''
    }:`,
  ];
  const visible = report.items.slice(0, safeMax);
  const unclassified = visible.filter((item) => item.primaryTag === 'UNCLASSIFIED_SL');
  const classified = visible.filter((item) => item.primaryTag !== 'UNCLASSIFIED_SL');

  for (const item of classified) {
    lines.push(`  - ${item.hinglishNote}`);
  }
  if (unclassified.length >= 2) {
    const syms = unclassified.map((u) => u.symbol).filter(Boolean).join(', ');
    lines.push(
      `  - SL ऑडिट: ${unclassified.length} अवर्गीकृत (गैप/सेक्टर डेटा उपलब्ध नहीं)${syms ? ` [${syms}]` : ''} — केवल पठन हेतु`
    );
  } else if (unclassified.length === 1) {
    lines.push(`  - ${unclassified[0].hinglishNote}`);
  }
  return lines;
}


/** Select newest valid SL-hit events independently of Radar/UI display ordering. */
export function selectRecentSlPostMortemEvents<T extends { symbol?: string | null; slHit?: boolean; slHitDate?: string | null }>(rows: ReadonlyArray<T>, asOfDate: string | null | undefined, maxItems = 5): T[] {
  const cutoff = typeof asOfDate === 'string' ? asOfDate.trim() : '';
  if (!isValidIsoCalendarDateFast(cutoff)) return [];
  const cap = Math.min(MAX_SL_POST_MORTEM_ITEMS, Math.max(1, Math.floor(maxItems)));
  const seen = new Set<string>();
  return rows.map((row, index) => ({ row, index })).filter(({ row }) => {
    const symbol = typeof row?.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    const date = typeof row?.slHitDate === 'string' ? row.slHitDate.trim() : '';
    if (!row || row.slHit !== true || !symbol || !isValidIsoCalendarDateFast(date) || date > cutoff) return false;
    const key = symbol + '|' + date;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => String(b.row.slHitDate).localeCompare(String(a.row.slHitDate)) || String(a.row.symbol).trim().toUpperCase().localeCompare(String(b.row.symbol).trim().toUpperCase()) || a.index - b.index).slice(0, cap).map(({ row }) => row);
}
