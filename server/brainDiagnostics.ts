import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { computeOhlcRangeRatio10to40, type MinimalOhlcBar } from './pitAuditHelpers.ts';
import type { AvwapProxyMetrics, SupportBehaviorMetrics } from './stockBehaviorLedger.ts';
import {
  detectConfirmedRsiBullishDivergence,
  RSI_DIV_STRATEGY_TAG,
  type RsiDivergenceState,
  type StrategyRuleStatus,
} from './strategyAblation.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  FNO_EXPIRY_WEEK_FAST_SL_PCT,
  FNO_EXPIRY_WEEK_REMINDER,
  type UniverseDisplayLabel,
  type UniversePitStatus,
} from './universeMembership.ts';

export const HIGHEST_QUALITY_DIAGNOSTIC_BUCKET =
  '[N500-CASH] SWING_LOW20_2BAR + HIDDEN/ANY_BULL_DIV' as const;
export type DiagnosticQualityTier =
  | 'HIGHEST_QUALITY_SHADOW'
  | 'STANDARD'
  | 'FNO_SHADOW_CAPPED';

export type { RsiDivergenceState, StrategyRuleStatus };

export const HARD_QUARANTINED_SYMBOLS = new Set(['SPAL', 'BLSE', 'VEDL', 'GAPCO']);
export const VIDEO_SHADOW_SOURCE_TAG = 'BAZAAR_KE_MAHIR_SHADOW_V1' as const;
export const REQUIRED_OBSERVATION_SESSIONS = 30 as const;
export const SHADOW_UNVERIFIED_CONFIDENCE_CAP = 50 as const;

export type StructureFlowClassification =
  | 'HH_HL_TREND'
  | 'RANGE_COMPRESSION'
  | 'BREAKDOWN_RETEST'
  | 'BROKEN_STRUCTURE'
  | 'QUARANTINED'
  | 'UNAVAILABLE';

export type MaRelationState = 'ABOVE' | 'AT_SUPPORT' | 'NEAR_CHOP' | 'BELOW' | 'UNAVAILABLE';

export interface MarketStructureState {
  flowState: StructureFlowClassification;
  ema44Relation: MaRelationState;
  ema200Relation: MaRelationState;
  avwapRetestState: AvwapProxyMetrics['primaryRetestState'] | 'FAILED_RECLAIM' | 'EXTENDED_ABOVE';
  avwapDistancePct: number | null;
  rangeCompressionRatio: number | null;
  note: string;
}

export type OperatorTrapFlag =
  | 'CORPORATE_ACTION_DISCONTINUITY'
  | 'UNVERIFIED_SPIKE'
  | 'FAILED_BREAKOUT'
  | 'EVENT_RISK_PROXIMITY'
  | 'FILINGS_UNAVAILABLE'
  | 'HIGH_SL_CHURN';

export type EmotionTelemetryTag =
  | 'FOMO_CHASE'
  | 'CHOP_WHIPSAW'
  | 'STREAK_TILT'
  | 'SIZE_ESCALATION_BLOCKED'
  | 'DISCIPLINED';

export interface RetailEmotionProxy {
  tags: EmotionTelemetryTag[];
  fomoExtensionPct: number | null;
  whipsawPos21Pct: number | null;
  consecutiveSlRisk: boolean;
  martingaleBlocked: true;
  confidenceCap: number | null;
  cautionNote: string;
}

export type ObservationGateStatus =
  | 'SHADOW_UNVERIFIED'
  | 'PROVEN_READY'
  | 'QUARANTINED';

export interface ObservationVerdict {
  status: ObservationGateStatus;
  sessionsObserved: number | null;
  requiredSessions: typeof REQUIRED_OBSERVATION_SESSIONS;
  shadowConfidenceCap: typeof SHADOW_UNVERIFIED_CONFIDENCE_CAP | null;
  candidateSlHitPct: number | null;
  benchmarkHighRvolSlHitPct: number | null;
  walkForwardPassed: boolean;
  reason: string;
}

export type BrainShadowSectorQuadrant =
  | 'LEADING'
  | 'IMPROVING'
  | 'WEAKENING'
  | 'LAGGING'
  | 'UNAVAILABLE';

export type BrainShadowSectorQuadrantWeekly =
  | 'LEADING'
  | 'IMPROVING'
  | 'WEAKENING'
  | 'LAGGING'
  | 'INSUFFICIENT_HISTORY';

export type BrainShadowCatalystTag =
  | 'BULL_NEWS_CATALYST'
  | 'VERIFIED_BULK_BUY'
  | 'BULK_MIXED_CHURN'
  | 'BEAR_NEWS_RISK'
  | 'VERIFIED_BULK_SELL'
  | 'NEUTRAL_FILING_ONLY'
  | 'UPCOMING_RESULT'
  | 'NO_CATALYST';

export interface BrainShadowTrainingRecord {
  symbol: string;
  asOfDate: string;
  universeLabel: '[N500-CASH]' | '[F&O]' | '[NON-N500-LIQUID]';
  universePitStatus: UniversePitStatus;
  quarantined: boolean;
  daysToResult: number | null;
  setupType: string;
  divState: RsiDivergenceState;
  sectorQuadrant: BrainShadowSectorQuadrant;
  sectorQuadrantWeekly: BrainShadowSectorQuadrantWeekly;
  catalystTag: BrainShadowCatalystTag;
  avwapRetestState: MarketStructureState['avwapRetestState'];
  fomoExtendedAbove6Pct: boolean;
  expiryWeekFlag: boolean;
  martingaleBlocked: true;
  shadowCapApplied: number | null;
  shadowCapReasons: string[];
}

export interface BrainDiagnosticSignal {
  symbol: string;
  asOfDate: string;
  sourceTag: typeof VIDEO_SHADOW_SOURCE_TAG;
  shadowTags?: string[];
  divergenceState?: RsiDivergenceState;
  strategyRuleStatus?: StrategyRuleStatus;
  structureState: MarketStructureState;
  trapFlags: OperatorTrapFlag[];
  emotionProxy: RetailEmotionProxy;
  observationVerdict: ObservationVerdict;
  effectiveConfidenceCap: number | null;
  displayLabel?: UniverseDisplayLabel;
  isFno?: boolean | null;
  universePitStatus?: UniversePitStatus;
  diagnosticTier?: DiagnosticQualityTier;
  policyNote?: string;
  sectorQuadrant?: BrainShadowSectorQuadrant;
  sectorQuadrantWeekly?: BrainShadowSectorQuadrantWeekly;
  catalystTag?: BrainShadowCatalystTag;
  fomoExtendedAbove6Pct?: boolean;
  shadowTrainingRecord?: BrainShadowTrainingRecord;
}

export interface WalkForwardProofInput {
  sessionsObserved?: number | null;
  candidateSlHitPct?: number | null;
  benchmarkHighRvolSlHitPct?: number | null;
}

export interface EvaluateBrainDiagnosticsInput {
  symbol: string;
  asOfDate: string;
  history?: ReadonlyArray<DailyBhavRow> | null;
  closePrice?: number | null;
  ema21?: number | null;
  ema44?: number | null;
  rvol?: number | null;
  avwapProxy?: AvwapProxyMetrics | null;
  supportBehavior?: SupportBehaviorMetrics | null;
  whipsawProne?: boolean;
  unverifiedSpike?: boolean;
  filingsUnavailable?: boolean;
  existingConfidenceCap?: number | null;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  quarantined?: boolean;
  recentSlHitsCount?: number | null;
  userPrompt?: string | null;
  walkForwardProof?: WalkForwardProofInput | null;
  strategyTag?: string | null;
  strategyRuleStatus?: StrategyRuleStatus | null;
  displayLabel?: UniverseDisplayLabel;
  isFno?: boolean | null;
  universePitStatus?: UniversePitStatus;
  setupType?: string | null;
  ema44Retest?: boolean;
  sectorQuadrant?: BrainShadowSectorQuadrant | null;
  sectorQuadrantWeekly?: BrainShadowSectorQuadrantWeekly | null;
  catalystTag?: BrainShadowCatalystTag | null;
  catalystSessionsObserved?: number | null;
  expiryWeekFlag?: boolean;
  fomoExtendedAbove6Pct?: boolean;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function finitePosOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function minPositiveCap(...caps: Array<number | null | undefined>): number | null {
  const valid = caps.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
  return valid.length > 0 ? Math.min(...valid) : null;
}

function filterPitOhlcBars(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string
): DailyBhavRow[] {
  if (!history || history.length === 0) return [];
  return history
    .filter(
      (b) =>
        b &&
        b.series === 'EQ' &&
        typeof b.date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(b.date) &&
        (!asOfDate || asOfDate === 'UNAVAILABLE' || b.date <= asOfDate) &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}

function classifyMaRelation(
  close: number | null,
  ma: number | null
): 'ABOVE' | 'AT_SUPPORT' | 'BELOW' | 'UNAVAILABLE' {
  if (close === null || ma === null || ma <= 0) return 'UNAVAILABLE';
  const distPct = ((close - ma) / ma) * 100;
  if (distPct < -0.5) return 'BELOW';
  if (distPct <= 1.75) return 'AT_SUPPORT';
  return 'ABOVE';
}

const TILT_PROMPT_REGEX =
  /\b(martingale|5x|double\s*(?:down|up|size|lot)|recover\s*loss|revenge|all[- ]?in|increase\s*size\s*after\s*loss|loss\s*streak)\b/i;

export function normalizeBrainSectorQuadrant(
  raw: string | null | undefined
): BrainShadowSectorQuadrant {
  const upper = (raw || '').trim().toUpperCase();
  if (
    upper === 'LEADING' ||
    upper === 'IMPROVING' ||
    upper === 'WEAKENING' ||
    upper === 'LAGGING'
  ) {
    return upper;
  }
  return 'UNAVAILABLE';
}

export function normalizeBrainSectorQuadrantWeekly(
  raw: string | null | undefined
): BrainShadowSectorQuadrantWeekly {
  const upper = (raw || '').trim().toUpperCase();
  if (
    upper === 'LEADING' ||
    upper === 'IMPROVING' ||
    upper === 'WEAKENING' ||
    upper === 'LAGGING'
  ) {
    return upper;
  }
  return 'INSUFFICIENT_HISTORY';
}

export interface DeriveBrainCatalystTagInput {
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  hasBearNewsRisk?: boolean;
  hasBullNewsCatalyst?: boolean;
  hasNeutralFilingOnly?: boolean;
  bulkBuyCount?: number;
  bulkSellCount?: number;
  bulkTwoWayOffsetting?: boolean;
  bulkSentiment?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'NONE' | null;
}

export function deriveBrainCatalystTag(
  input: DeriveBrainCatalystTagInput
): BrainShadowCatalystTag {
  const days =
    typeof input.daysToResult === 'number' && Number.isFinite(input.daysToResult)
      ? input.daysToResult
      : null;
  if (input.hasUpcomingResult === true || (days !== null && days >= 0 && days <= 7)) {
    return 'UPCOMING_RESULT';
  }
  if (input.hasBearNewsRisk === true) {
    return 'BEAR_NEWS_RISK';
  }
  const buyCnt = input.bulkBuyCount ?? 0;
  const sellCnt = input.bulkSellCount ?? 0;
  if (input.bulkTwoWayOffsetting === true || (buyCnt > 0 && sellCnt > 0)) {
    return 'BULK_MIXED_CHURN';
  }
  if (input.hasBullNewsCatalyst === true) {
    return 'BULL_NEWS_CATALYST';
  }
  if (buyCnt > 0 || input.bulkSentiment === 'POSITIVE') {
    return 'VERIFIED_BULK_BUY';
  }
  if (sellCnt > 0 || input.bulkSentiment === 'NEGATIVE') {
    return 'VERIFIED_BULK_SELL';
  }
  if (input.hasNeutralFilingOnly === true) {
    return 'NEUTRAL_FILING_ONLY';
  }
  return 'NO_CATALYST';
}

export function evaluateBrainDiagnostics(
  input: EvaluateBrainDiagnosticsInput
): BrainDiagnosticSignal {
  const sym = (input.symbol || '').trim().toUpperCase() || 'UNKNOWN';
  const asOfDate = (input.asOfDate || '').trim() || 'UNAVAILABLE';
  const bars = filterPitOhlcBars(input.history, asOfDate);

  const hasDiscontinuity =
    bars.length > 0 && asOfDate !== 'UNAVAILABLE'
      ? detectUnadjustedDiscontinuityQuarantine(bars, asOfDate) !== null
      : false;

  const isQuarantined =
    Boolean(input.quarantined) ||
    HARD_QUARANTINED_SYMBOLS.has(sym) ||
    input.avwapProxy?.status === 'QUARANTINED' ||
    input.avwapProxy?.primaryRetestState === 'QUARANTINED' ||
    hasDiscontinuity;

  if (isQuarantined) {
    return {
      symbol: sym,
      asOfDate,
      sourceTag: VIDEO_SHADOW_SOURCE_TAG,
      shadowTags: [
        VIDEO_SHADOW_SOURCE_TAG,
        input.strategyTag?.trim() || RSI_DIV_STRATEGY_TAG,
      ],
      divergenceState: 'NONE',
      strategyRuleStatus: input.strategyRuleStatus ?? 'EXACT_RULES',
      structureState: {
        flowState: 'QUARANTINED',
        ema44Relation: 'UNAVAILABLE',
        ema200Relation: 'UNAVAILABLE',
        avwapRetestState: 'QUARANTINED',
        avwapDistancePct: null,
        rangeCompressionRatio: null,
        note: 'QUARANTINED (corporate-action discontinuity >= 0.45 or restricted symbol) — zero analog credit.',
      },
      trapFlags: ['CORPORATE_ACTION_DISCONTINUITY'],
      emotionProxy: {
        tags: ['SIZE_ESCALATION_BLOCKED'],
        fomoExtensionPct: null,
        whipsawPos21Pct: null,
        consecutiveSlRisk: false,
        martingaleBlocked: true,
        confidenceCap: null,
        cautionNote: 'QUARANTINED — skip all swing sizing; Martingale / 5x streak scaling blocked.',
      },
      observationVerdict: {
        status: 'QUARANTINED',
        sessionsObserved: null,
        requiredSessions: REQUIRED_OBSERVATION_SESSIONS,
        shadowConfidenceCap: null,
        candidateSlHitPct: null,
        benchmarkHighRvolSlHitPct: null,
        walkForwardPassed: false,
        reason: 'QUARANTINED symbol excluded from shadow walk-forward promotion (zero analog credit).',
      },
      effectiveConfidenceCap: null,
      ...(input.displayLabel !== undefined ? { displayLabel: input.displayLabel } : {}),
      ...(input.isFno !== undefined ? { isFno: input.isFno } : {}),
      ...(input.universePitStatus !== undefined
        ? { universePitStatus: input.universePitStatus }
        : {}),
    };
  }

  // 1. Market Structure Reader
  const latestBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const close = finitePosOrNull(input.closePrice) ?? finitePosOrNull(latestBar?.close);
  const closes = bars.map((b) => b.close as number);

  let ema44Val = finitePosOrNull(input.ema44);
  if (ema44Val === null && closes.length >= 44) {
    const ema44Series = calculateEmaSeries(closes, 44);
    ema44Val = finitePosOrNull(ema44Series[ema44Series.length - 1]);
  }
  let ema200Val: number | null = null;
  if (closes.length >= 200) {
    const ema200Series = calculateEmaSeries(closes, 200);
    ema200Val = finitePosOrNull(ema200Series[ema200Series.length - 1]);
  }

  const rawEma44Relation = classifyMaRelation(close, ema44Val);
  const ema44Relation: MaRelationState =
    input.whipsawProne && (rawEma44Relation === 'AT_SUPPORT' || rawEma44Relation === 'BELOW')
      ? 'NEAR_CHOP'
      : rawEma44Relation;
  const ema200Relation: MaRelationState = classifyMaRelation(close, ema200Val);

  const avwapRetestState: MarketStructureState['avwapRetestState'] =
    input.avwapProxy?.primaryRetestState ?? 'UNAVAILABLE';
  const avwapDistancePct = finiteOrNull(input.avwapProxy?.primaryDistancePct);

  const minimalOhlcBars: MinimalOhlcBar[] = bars.map((b) => ({
    date: b.date,
    high: finitePosOrNull(b.high),
    low: finitePosOrNull(b.low),
    close: b.close as number,
  }));
  const rangeCompressionRatio =
    asOfDate !== 'UNAVAILABLE' && minimalOhlcBars.length >= 40
      ? computeOhlcRangeRatio10to40(minimalOhlcBars, asOfDate)
      : null;

  let isHhHl = false;
  let failedBreakoutBar = false;
  if (bars.length >= 20 && close !== null) {
    const prior10 = bars.slice(-20, -10);
    const recent10 = bars.slice(-10);
    const prior10High = Math.max(...prior10.map((b) => finitePosOrNull(b.high) ?? (b.close as number)));
    const prior10Low = Math.min(...prior10.map((b) => finitePosOrNull(b.low) ?? (b.close as number)));
    const recent10High = Math.max(...recent10.map((b) => finitePosOrNull(b.high) ?? (b.close as number)));
    const recent10Low = Math.min(...recent10.map((b) => finitePosOrNull(b.low) ?? (b.close as number)));
    isHhHl = recent10High >= prior10High && recent10Low >= prior10Low;

    if (latestBar) {
      const lbOpen = finitePosOrNull(latestBar.open);
      const lbHigh = finitePosOrNull(latestBar.high);
      const lbLow = finitePosOrNull(latestBar.low);
      const prev10High = Math.max(
        ...bars.slice(-11, -1).map((b) => finitePosOrNull(b.high) ?? (b.close as number))
      );
      if (lbOpen !== null && lbHigh !== null && lbLow !== null && lbHigh > lbLow) {
        const upperWickPct = ((lbHigh - Math.max(lbOpen, close)) / (lbHigh - lbLow)) * 100;
        if (lbHigh > prev10High && close < lbOpen && upperWickPct >= 45) {
          failedBreakoutBar = true;
        }
      }
    }
  }

  let flowState: StructureFlowClassification = 'UNAVAILABLE';
  let structureNote = 'Insufficient PIT bars (< 15) to classify market structure.';
  if (bars.length >= 15 && close !== null) {
    if (avwapRetestState === 'BROKEN_BELOW' && (ema44Relation === 'BELOW' || ema44Relation === 'NEAR_CHOP')) {
      flowState = 'BROKEN_STRUCTURE';
      structureNote = 'Price below EMA44 and AVWAP proxy (BROKEN_BELOW) — bearish structural drift.';
    } else if (
      avwapRetestState === 'RETEST_RECLAIM' &&
      ema44Relation === 'ABOVE' &&
      isHhHl
    ) {
      flowState = 'HH_HL_TREND';
      structureNote = 'Constructive HH/HL flow with 2-bar AVWAP proxy RETEST_RECLAIM above EMA44.';
    } else if (
      avwapRetestState === 'RETEST_RECLAIM' ||
      ema44Relation === 'AT_SUPPORT' ||
      ema44Relation === 'NEAR_CHOP' ||
      avwapRetestState === 'BROKEN_BELOW'
    ) {
      flowState = 'BREAKDOWN_RETEST';
      structureNote =
        avwapRetestState === 'RETEST_RECLAIM'
          ? '2-bar hold / AVWAP retest reclaim active relative to EMA44/AVWAP.'
          : 'Retesting EMA44/AVWAP structural inflection zone.';
    } else if (rangeCompressionRatio !== null && rangeCompressionRatio <= 0.72) {
      flowState = 'RANGE_COMPRESSION';
      structureNote = `10D/40D OHLC range compressed (${rangeCompressionRatio}x) above support.`;
    } else if (isHhHl || (ema44Relation === 'ABOVE' && avwapRetestState === 'ABOVE')) {
      flowState = 'HH_HL_TREND';
      structureNote = 'Higher-high / higher-low constructive flow above EMA44 & AVWAP.';
    } else if (avwapDistancePct !== null && Math.abs(avwapDistancePct) <= 2.5) {
      flowState = 'RANGE_COMPRESSION';
      structureNote = 'Consolidating tightly near primary AVWAP anchor.';
    } else {
      flowState = 'BREAKDOWN_RETEST';
      structureNote = 'Mixed structural state awaiting clear EMA44/AVWAP reclaim.';
    }
  } else if (avwapRetestState !== 'UNAVAILABLE' || ema44Relation !== 'UNAVAILABLE') {
    if (avwapRetestState === 'RETEST_RECLAIM' || ema44Relation === 'AT_SUPPORT' || ema44Relation === 'NEAR_CHOP') {
      flowState = 'BREAKDOWN_RETEST';
      structureNote = 'Derived from precomputed EMA44/AVWAP retest state (raw history slice omitted).';
    } else if (avwapRetestState === 'BROKEN_BELOW' && ema44Relation === 'BELOW') {
      flowState = 'BROKEN_STRUCTURE';
      structureNote = 'Derived below EMA44 and AVWAP proxy.';
    } else if (avwapRetestState === 'ABOVE' || ema44Relation === 'ABOVE') {
      flowState = 'HH_HL_TREND';
      structureNote = 'Trading constructively above EMA44/AVWAP proxy.';
    }
  }

  // 2. Operator & Discontinuity Trap Detector
  const trapFlags: OperatorTrapFlag[] = [];
  const rvol = finiteOrNull(input.rvol);
  if (input.unverifiedSpike || (rvol !== null && rvol >= 2.0 && input.filingsUnavailable)) {
    trapFlags.push('UNVERIFIED_SPIKE');
  }
  if (input.filingsUnavailable) {
    trapFlags.push('FILINGS_UNAVAILABLE');
  }
  if (
    avwapRetestState === 'BROKEN_BELOW' ||
    failedBreakoutBar ||
    (rvol !== null && rvol >= 2.0 && ema44Relation === 'BELOW')
  ) {
    trapFlags.push('FAILED_BREAKOUT');
  }
  const daysToResult = finiteOrNull(input.daysToResult);
  if (
    input.hasUpcomingResult === true ||
    (daysToResult !== null && daysToResult >= 0 && daysToResult <= 7)
  ) {
    trapFlags.push('EVENT_RISK_PROXIMITY');
  }
  const slFailureRatePct = finiteOrNull(input.supportBehavior?.slFailureRatePct);
  if (input.whipsawProne || (slFailureRatePct !== null && slFailureRatePct >= 55)) {
    trapFlags.push('HIGH_SL_CHURN');
  }

  // 3. Retail Emotion & Overconfidence Proxy
  const emotionTags: EmotionTelemetryTag[] = [];
  const ema21Val = finitePosOrNull(input.ema21);
  const ema21DistPct =
    close !== null && ema21Val !== null ? round2(((close - ema21Val) / ema21Val) * 100) : null;
  const ema44DistPct =
    close !== null && ema44Val !== null ? round2(((close - ema44Val) / ema44Val) * 100) : null;
  const fomoExtensionPct = avwapDistancePct ?? ema21DistPct ?? ema44DistPct;

  let singleBarJumpPct: number | null = null;
  if (latestBar && finitePosOrNull(latestBar.open) !== null && close !== null) {
    singleBarJumpPct = ((close - (latestBar.open as number)) / (latestBar.open as number)) * 100;
  }
  if (
    input.fomoExtendedAbove6Pct === true ||
    (fomoExtensionPct !== null && fomoExtensionPct > 6.0) ||
    (ema21DistPct !== null && ema21DistPct > 6.0) ||
    (singleBarJumpPct !== null && singleBarJumpPct > 5.0)
  ) {
    emotionTags.push('FOMO_CHASE');
  }

  const whipsawPos21Pct = finiteOrNull(input.supportBehavior?.whipsawPos21SharePct);
  if (
    input.whipsawProne ||
    (whipsawPos21Pct !== null && whipsawPos21Pct >= 30) ||
    (slFailureRatePct !== null && slFailureRatePct >= 55)
  ) {
    emotionTags.push('CHOP_WHIPSAW');
  }

  const recentSlHits = finiteOrNull(input.recentSlHitsCount);
  const promptHasTiltCue =
    typeof input.userPrompt === 'string' && TILT_PROMPT_REGEX.test(input.userPrompt);
  const consecutiveSlRisk = (recentSlHits !== null && recentSlHits >= 3) || promptHasTiltCue;

  if (consecutiveSlRisk) {
    emotionTags.push('STREAK_TILT');
    emotionTags.push('SIZE_ESCALATION_BLOCKED');
  }

  if (emotionTags.length === 0) {
    emotionTags.push('DISCIPLINED');
  }

  // 4. 30-Session Observation & Proof Gate (with MISSING_EXACT_RULES shadow lock)
  const strategyRuleStatus: StrategyRuleStatus = input.strategyRuleStatus ?? 'EXACT_RULES';
  const proof = input.walkForwardProof;
  const sessionsObserved = finiteOrNull(proof?.sessionsObserved);
  const candidateSlHitPct = finiteOrNull(proof?.candidateSlHitPct);
  const benchmarkHighRvolSlHitPct = finiteOrNull(proof?.benchmarkHighRvolSlHitPct);

  const walkForwardPassed = Boolean(
    strategyRuleStatus === 'EXACT_RULES' &&
      sessionsObserved !== null &&
      sessionsObserved >= REQUIRED_OBSERVATION_SESSIONS &&
      candidateSlHitPct !== null &&
      benchmarkHighRvolSlHitPct !== null &&
      candidateSlHitPct <= benchmarkHighRvolSlHitPct
  );

  const observationVerdict: ObservationVerdict = walkForwardPassed
    ? {
        status: 'PROVEN_READY',
        sessionsObserved,
        requiredSessions: REQUIRED_OBSERVATION_SESSIONS,
        shadowConfidenceCap: null,
        candidateSlHitPct,
        benchmarkHighRvolSlHitPct,
        walkForwardPassed: true,
        reason: `PIT walk-forward >= ${REQUIRED_OBSERVATION_SESSIONS} sessions proved SL_HIT ${candidateSlHitPct}% <= HIGH_RVOL_BRK_2BAR ${benchmarkHighRvolSlHitPct}%.`,
      }
    : {
        status: 'SHADOW_UNVERIFIED',
        sessionsObserved,
        requiredSessions: REQUIRED_OBSERVATION_SESSIONS,
        shadowConfidenceCap: SHADOW_UNVERIFIED_CONFIDENCE_CAP,
        candidateSlHitPct,
        benchmarkHighRvolSlHitPct,
        walkForwardPassed: false,
        reason:
          strategyRuleStatus === 'MISSING_EXACT_RULES'
            ? `MISSING_EXACT_RULES (cap <= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%): exact strategy rules absent; kept in shadow mode with zero fabricated thresholds.`
            : sessionsObserved === null || candidateSlHitPct === null || benchmarkHighRvolSlHitPct === null
              ? `SHADOW_UNVERIFIED (cap <= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%): awaiting >= ${REQUIRED_OBSERVATION_SESSIONS}-session PIT walk-forward vs HIGH_RVOL_BRK_2BAR.`
              : `SHADOW_UNVERIFIED (cap <= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%): observed ${sessionsObserved}/${REQUIRED_OBSERVATION_SESSIONS} sessions (SL_HIT ${candidateSlHitPct}% vs HIGH_RVOL_BRK_2BAR ${benchmarkHighRvolSlHitPct}%).`,
      };

  // Confirmed-pivot (rightBars=2, zero lookahead) RSI(14) Bullish Divergence shadow telemetry
  const divResult =
    bars.length >= 23
      ? detectConfirmedRsiBullishDivergence(bars, asOfDate)
      : null;
  const divergenceState: RsiDivergenceState = divResult?.state ?? 'NONE';
  const activeStrategyTag = input.strategyTag?.trim() || RSI_DIV_STRATEGY_TAG;
  const shadowTags =
    activeStrategyTag === VIDEO_SHADOW_SOURCE_TAG
      ? [VIDEO_SHADOW_SOURCE_TAG]
      : [VIDEO_SHADOW_SOURCE_TAG, activeStrategyTag];

  const emotionCap = minPositiveCap(
    input.existingConfidenceCap,
    input.unverifiedSpike ? 50 : null,
    input.whipsawProne ? 55 : null,
    input.filingsUnavailable ? 55 : null,
    emotionTags.includes('FOMO_CHASE') || emotionTags.includes('STREAK_TILT') ? 50 : null
  );
  const effectiveConfidenceCap = minPositiveCap(emotionCap, observationVerdict.shadowConfidenceCap);

  const cautionParts: string[] = [];
  if (emotionTags.includes('FOMO_CHASE')) {
    cautionParts.push(
      `FOMO_CHASE (extended ${fomoExtensionPct !== null ? `+${fomoExtensionPct}%` : '>6%'} above support/AVWAP — wait for pullback)`
    );
  }
  if (emotionTags.includes('CHOP_WHIPSAW')) {
    cautionParts.push('CHOP_WHIPSAW (require 2-bar hold / wider structural stop)');
  }
  if (emotionTags.includes('STREAK_TILT')) {
    cautionParts.push('STREAK_TILT / SIZE_ESCALATION_BLOCKED (no Martingale or 5x streak scaling)');
  }
  if (cautionParts.length === 0) {
    cautionParts.push('DISCIPLINED (fixed-risk ATR/structural stop; Martingale / 5x streak scaling blocked)');
  } else {
    cautionParts.push('Fixed risk only (Martingale / 5x streak scaling blocked)');
  }
  if (input.catalystTag === 'BULK_MIXED_CHURN') {
    cautionParts.push(
      'BULK_MIXED_CHURN (32.20% Day 1-2 fast SL churn — avoid chasing two-way bulk/block flow)'
    );
  }
  if (input.isFno === true) {
    cautionParts.push(FNO_EXPIRY_WEEK_REMINDER);
  }

  const isN500Cash =
    input.displayLabel === '[N500-CASH]' ||
    (input.isFno === false && input.displayLabel !== '[NON-500]' && input.displayLabel !== '[UNVERIFIED]');
  const isSwingLow20 = input.avwapProxy?.primaryAnchor === 'SWING_LOW20_2BAR';
  const isHighRvolBrk = input.avwapProxy?.primaryAnchor === 'HIGH_RVOL_BRK_2BAR';
  const isBreakoutSetup =
    typeof input.setupType === 'string' && /BREAKOUT/i.test(input.setupType);
  const hasAnyBullDiv =
    divergenceState === 'HID_BULL' ||
    divergenceState === 'REG_BULL' ||
    divergenceState === 'BOTH';
  const isFnoShadowCappedCombo = Boolean(
    input.isFno === true &&
      (isHighRvolBrk ||
        isBreakoutSetup ||
        input.ema44Retest === true ||
        divergenceState === 'HID_BULL' ||
        divergenceState === 'BOTH')
  );
  const isHighestQualityN500Cash = Boolean(isN500Cash && isSwingLow20 && hasAnyBullDiv);

  const diagnosticTier: DiagnosticQualityTier | undefined = isFnoShadowCappedCombo
    ? 'FNO_SHADOW_CAPPED'
    : isHighestQualityN500Cash
      ? 'HIGHEST_QUALITY_SHADOW'
      : input.displayLabel
        ? 'STANDARD'
        : undefined;

  const sectorQuadrant: BrainShadowSectorQuadrant = input.sectorQuadrant ?? 'UNAVAILABLE';
  const sectorQuadrantWeekly: BrainShadowSectorQuadrantWeekly =
    input.sectorQuadrantWeekly ?? 'INSUFFICIENT_HISTORY';
  const catalystTag: BrainShadowCatalystTag = input.catalystTag ?? 'NO_CATALYST';
  const isAvwapOrEma21Extended = Boolean(
    input.fomoExtendedAbove6Pct === true ||
      (avwapDistancePct !== null && avwapDistancePct > 6.0) ||
      (ema21DistPct !== null && ema21DistPct > 6.0)
  );
  const fomoExtendedAbove6Pct = Boolean(
    isAvwapOrEma21Extended || emotionTags.includes('FOMO_CHASE')
  );
  const expiryWeekFlag =
    typeof input.expiryWeekFlag === 'boolean'
      ? input.expiryWeekFlag
      : (() => {
          if (input.isFno !== true || !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) return false;
          const [y, m, d] = asOfDate.split('-').map(Number);
          const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
          return lastDay - d <= 6;
        })();

  const isBulkMixedChurn = catalystTag === 'BULK_MIXED_CHURN';
  const isExtendedBullCatalystFomo = Boolean(
    (catalystTag === 'BULL_NEWS_CATALYST' || catalystTag === 'VERIFIED_BULK_BUY') &&
      fomoExtendedAbove6Pct
  );
  const isUnverifiedNewsBucket =
    (catalystTag === 'BULL_NEWS_CATALYST' ||
      catalystTag === 'VERIFIED_BULK_BUY' ||
      catalystTag === 'BEAR_NEWS_RISK' ||
      catalystTag === 'VERIFIED_BULK_SELL') &&
    (finiteOrNull(input.catalystSessionsObserved) ?? 0) < REQUIRED_OBSERVATION_SESSIONS;

  const shadowCapReasons: string[] = [];
  if (isAvwapOrEma21Extended) shadowCapReasons.push('FOMO_EXTENDED_ABOVE_6PCT');
  if (isExtendedBullCatalystFomo && !shadowCapReasons.includes('FOMO_EXTENDED_ABOVE_6PCT')) {
    shadowCapReasons.push('FOMO_CHASE_EXTENDED_CATALYST');
  }
  if (isBulkMixedChurn) shadowCapReasons.push('BULK_MIXED_CHURN');
  if (isFnoShadowCappedCombo) shadowCapReasons.push('FNO_UNDERPERFORMING_COMBO');
  if (isUnverifiedNewsBucket) shadowCapReasons.push('NEWS_BUCKET_LT_30_SESSIONS');

  const requiresShadow50Cap = shadowCapReasons.length > 0;
  const finalEffectiveConfidenceCap =
    requiresShadow50Cap || fomoExtendedAbove6Pct
      ? minPositiveCap(effectiveConfidenceCap, SHADOW_UNVERIFIED_CONFIDENCE_CAP)
      : effectiveConfidenceCap;

  const capReasonDetails: string[] = [...shadowCapReasons];
  if (isBulkMixedChurn) {
    capReasonDetails.push('32.20% Day 1-2 fast SL churn');
  }
  if (isExtendedBullCatalystFomo || isAvwapOrEma21Extended) {
    capReasonDetails.push(
      isExtendedBullCatalystFomo
        ? 'FOMO_CHASE (>6% catalyst chase: 80.00% SL)'
        : 'FOMO_CHASE (>6% AVWAP/EMA21 extension)'
    );
  }

  const finalObservationVerdict: ObservationVerdict = requiresShadow50Cap
    ? {
        ...observationVerdict,
        status: 'SHADOW_UNVERIFIED',
        shadowConfidenceCap: SHADOW_UNVERIFIED_CONFIDENCE_CAP,
        walkForwardPassed: false,
        reason: isFnoShadowCappedCombo
          ? `[F&O] shadow-capped <= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}% (Breakout/EMA44_RETEST/HIDDEN_BULL_DIV underperformed [N500-CASH]; expiry-week ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 fast SL). ${capReasonDetails.join(', ')}.${input.universePitStatus === 'PIT_UNVERIFIED' ? ' PIT_UNVERIFIED.' : ''}`
          : `Shadow-capped <= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}% (${capReasonDetails.join(', ')}).${input.universePitStatus === 'PIT_UNVERIFIED' ? ' PIT_UNVERIFIED.' : ''}`,
      }
    : observationVerdict;

  const shadowUniverseLabel: BrainShadowTrainingRecord['universeLabel'] =
    input.isFno === true || input.displayLabel === '[F&O]'
      ? '[F&O]'
      : isN500Cash
        ? '[N500-CASH]'
        : '[NON-N500-LIQUID]';

  const shadowTrainingRecord: BrainShadowTrainingRecord = {
    symbol: sym,
    asOfDate,
    universeLabel: shadowUniverseLabel,
    universePitStatus: input.universePitStatus ?? 'PIT_UNVERIFIED',
    quarantined: false,
    daysToResult,
    setupType: input.setupType?.trim() || input.avwapProxy?.primaryAnchor || 'OTHER',
    divState: divergenceState,
    sectorQuadrant,
    sectorQuadrantWeekly,
    catalystTag,
    avwapRetestState,
    fomoExtendedAbove6Pct,
    expiryWeekFlag,
    martingaleBlocked: true,
    shadowCapApplied: requiresShadow50Cap ? SHADOW_UNVERIFIED_CONFIDENCE_CAP : finalEffectiveConfidenceCap,
    shadowCapReasons,
  };

  const capPolicyParts: string[] = [];
  if (isFnoShadowCappedCombo) {
    capPolicyParts.push(
      `[F&O] breakout/EMA44_RETEST/HIDDEN_BULL_DIV capped at SHADOW_UNVERIFIED (<= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%) — ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 expiry-week fast SL caution`
    );
  }
  if (isBulkMixedChurn) {
    capPolicyParts.push(
      `BULK_MIXED_CHURN capped at SHADOW_UNVERIFIED (<= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%) — elevated Day 1-2 fast SL churn (32.20%)`
    );
  }
  if (isExtendedBullCatalystFomo || fomoExtendedAbove6Pct) {
    capPolicyParts.push(
      `FOMO_CHASE (${isExtendedBullCatalystFomo ? `${catalystTag} >6% extension: 80.00% SL` : '>6% AVWAP/EMA21'}) capped at SHADOW_UNVERIFIED (<= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%) — wait for pullback`
    );
  }
  if (isUnverifiedNewsBucket) {
    capPolicyParts.push(
      `${catalystTag} capped at SHADOW_UNVERIFIED (<= ${SHADOW_UNVERIFIED_CONFIDENCE_CAP}%) — < ${REQUIRED_OBSERVATION_SESSIONS} resolved sessions`
    );
  }

  const policyNote: string | undefined =
    isHighestQualityN500Cash && !requiresShadow50Cap && !fomoExtendedAbove6Pct
      ? `${HIGHEST_QUALITY_DIAGNOSTIC_BUCKET}: highest-quality diagnostic bucket (shadow audit: 56.34% win, 43.66% SL, +6.55% T+21 med${input.universePitStatus === 'PIT_UNVERIFIED' ? '; PIT_UNVERIFIED' : ''})`
      : capPolicyParts.length > 0
        ? `${capPolicyParts.join('; ')}${input.universePitStatus === 'PIT_UNVERIFIED' ? '; PIT_UNVERIFIED' : ''}`
        : undefined;

  return {
    symbol: sym,
    asOfDate,
    sourceTag: VIDEO_SHADOW_SOURCE_TAG,
    shadowTags,
    divergenceState,
    strategyRuleStatus,
    structureState: {
      flowState,
      ema44Relation,
      ema200Relation,
      avwapRetestState,
      avwapDistancePct,
      rangeCompressionRatio,
      note: structureNote,
    },
    trapFlags,
    emotionProxy: {
      tags: emotionTags,
      fomoExtensionPct,
      whipsawPos21Pct,
      consecutiveSlRisk,
      martingaleBlocked: true,
      confidenceCap: emotionCap,
      cautionNote: cautionParts.join(' | '),
    },
    observationVerdict: finalObservationVerdict,
    effectiveConfidenceCap: finalEffectiveConfidenceCap,
    ...(input.displayLabel !== undefined ? { displayLabel: input.displayLabel } : {}),
    ...(input.isFno !== undefined ? { isFno: input.isFno } : {}),
    ...(input.universePitStatus !== undefined
      ? { universePitStatus: input.universePitStatus }
      : {}),
    ...(diagnosticTier !== undefined ? { diagnosticTier } : {}),
    ...(policyNote !== undefined ? { policyNote } : {}),
    sectorQuadrant,
    sectorQuadrantWeekly,
    catalystTag,
    fomoExtendedAbove6Pct,
    shadowTrainingRecord,
  };
}

/**
 * Exact compact AI Advisor briefing contract line (zero raw prompt mutation):
 * BrainDiag[<SYM>]: flow=<STATE> div=<NONE|REG_BULL|HID_BULL|BOTH> traps=<FLAGS|none> emotion=<TAGS> cap=<CAP|NONE>[ label=<[F&O]|[N500-CASH]|...>]
 */
export function formatBrainDiagLine(diag?: BrainDiagnosticSignal | null): string {
  if (!diag) return '';
  const traps = diag.trapFlags.length > 0 ? diag.trapFlags.join(',') : 'none';
  const emotions = diag.emotionProxy.tags.join(',');
  const div: RsiDivergenceState = diag.divergenceState ?? 'NONE';
  const cap = diag.effectiveConfidenceCap !== null ? `${diag.effectiveConfidenceCap}%` : 'NONE';
  const labelSuffix = diag.displayLabel ? ` label=${diag.displayLabel}` : '';
  return `BrainDiag[${diag.symbol}]: flow=${diag.structureState.flowState} div=${div} traps=${traps} emotion=${emotions} cap=${cap}${labelSuffix}`;
}

export function formatBrainDiagnosticBriefSnippet(diag?: BrainDiagnosticSignal | null): string {
  if (!diag) return '';
  return ` | ${formatBrainDiagLine(diag)}`;
}
