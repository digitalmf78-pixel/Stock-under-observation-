import type { DeliveryCategory, RvolBand, ScreenerRow, SwingTier } from '../src/types/trading.ts';
import {
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
} from './deliveryClassifier.ts';

export interface DeliverySequenceValidationInput {
  readonly deliveryCategory: DeliveryCategory;
  /** NSE Bhavcopy series code when known (EQ, BE, BZ, UNKNOWN, CONFLICT, etc.). */
  readonly series?: string | null;
  /** True when the security settles on a Trade-to-Trade (BE/BZ) series. */
  readonly isT2tSeries?: boolean;
  /** Number of consecutive qualifying rolling five-session A_AND_B windows ending at the latest session. */
  readonly maxConsecutiveRolling5dGt60?: number | null;
  /** Diagnostic count of >=60% delivery sessions in the up-to-30-session lookback; not an eligibility shortcut. */
  readonly dailyGt60Count?: number | null;
  /** Number of valid delivery observations in the up-to-30-session diagnostic lookback. */
  readonly valid30dCount?: number | null;
  readonly valid30dSessions?: number | null;
  readonly isIpo?: boolean;
  /** Legacy rolling-window diagnostic; ignored for eligibility. */
  readonly rolling5dGt60Count?: number | null;
}

export interface SwingTierCriteriaInput extends DeliverySequenceValidationInput {
  readonly avgTurnover20DCr: number | null;
  readonly liquidityPass?: boolean;
  readonly aboveEma21: boolean | null;
  readonly delivQtyRatio: number | null;
  readonly rvol: number | null;
  readonly rvolBand?: RvolBand;
  readonly changePct: number | null;
  readonly rsi14: number | null;
}

export interface FunnelCounts {
  readonly universeMainboard: number;
  readonly tier1ReadyCount: number;
  readonly tier2AccumulationCount: number;
  readonly tier3RvolWatchCount: number;
  readonly tieredWatchlistCount: number;
  readonly noneCount: number;
}

export interface FunnelTierBuckets<T> {
  readonly tier1: T[];
  readonly tier2: T[];
  readonly tier3: T[];
  readonly none: T[];
}

function assertNeverTier(value: never): never {
  throw new Error(`Unhandled SwingTier value: ${String(value)}`);
}

/** Delivery qualification accepts current A_ONLY or A_AND_B categories; legacy B_ONLY is rejected. */
export function isDeliveryABCategory(category: DeliveryCategory): boolean {
  return category === 'A_AND_B' || category === 'A_ONLY';
}

/** Resolve RVOL status from its numeric evidence; a cached HIGH band alone is not proof. */
export function resolveRvolBandFromEvidence(rvol: number | null | undefined): RvolBand {
  if (typeof rvol !== 'number' || !Number.isFinite(rvol) || rvol < 0) {
    return 'WAIT_FOR_DATA';
  }
  return rvol > 1.5 ? 'HIGH' : 'LOW';
}

export function isHighRvolEvidence(row: { readonly rvol?: number | null }): boolean {
  return resolveRvolBandFromEvidence(row.rvol) === 'HIGH';
}

function isSupportedFunnelSeries(row: { readonly series?: string | null; readonly isT2tSeries?: boolean }): boolean {
  const series = typeof row.series === 'string' ? row.series.trim().toUpperCase() : '';
  if (!series || isUnknownOrConflictingSeries(series)) return false;
  const isT2t = isTradeToTradeSeries(series);
  if (row.isT2tSeries !== undefined && row.isT2tSeries !== isT2t) return false;
  return series === 'EQ' || isT2t;
}

/**
 * Validates delivery using the latest five consecutive valid EQ sessions only.
 * A_ONLY qualifies when the five-session average is >=60%; A_AND_B qualifies when
 * both the average and every individual day are >=60%. Legacy B_ONLY labels are rejected
 * because that category is mathematically impossible under the current latest-five definition.
 * The 30-session counts and rolling streak fields are diagnostic only.
 */
export function resolveValidatedDeliveryCategory(
  input: DeliverySequenceValidationInput
): DeliveryCategory {
  const series = typeof input.series === 'string' ? input.series.trim().toUpperCase() : '';
  if (!series || isUnknownOrConflictingSeries(series)) {
    return 'WAIT_FOR_DATA';
  }

  const raw = input.deliveryCategory;
  if (input.isT2tSeries === true || isTradeToTradeSeries(series)) {
    return raw === 'WAIT_FOR_DATA' ? 'WAIT_FOR_DATA' : 'NONE';
  }
  if (series !== 'EQ') {
    return 'NONE';
  }

  if (raw === 'NONE' || raw === 'WAIT_FOR_DATA') {
    return raw;
  }

  // The raw category is calculated only after the latest five consecutive valid EQ
  // sessions are present. Do not add a second 30-session sample-size or rolling-streak gate.
  // B_ONLY cannot be produced by the current five-session definition (if all five days pass,
  // their average necessarily passes too). Treat persisted legacy B_ONLY labels as NONE.
  if (raw === 'B_ONLY') return 'NONE';

  return raw;
}

export function isValidatedDeliveryAB(input: DeliverySequenceValidationInput): boolean {
  return isDeliveryABCategory(resolveValidatedDeliveryCategory(input));
}

/**
 * Evaluates the Filter Funnel tier strictly in priority order: T1 -> T2 -> T3 -> NONE.
 * Only a known NSE EQ series can qualify for T1/T2; BE/BZ may appear only in T3 watch,
 * and SME/ETF/unknown/conflicting series are rejected. Mutual exclusivity is guaranteed
 * via `if (isT1) ... else if (isT2) ... else if (isT3)`.
 *
 * 1. T1 (TIER_1_READY):
 *    20D Turnover >= 1.5 Cr AND sequence-validated Delivery A/B AND Price > EMA21
 *    AND DelivQty Ratio >= 1.20 AND RVOL > 1.50 AND EOD Change > 0 AND RSI(14) between 45 and 78.
 * 2. T2 (TIER_2_ACCUMULATION):
 *    Meets all T1 criteria EXCEPT RVOL, Green Candle, and RSI:
 *    20D Turnover >= 1.5 Cr AND sequence-validated Delivery A/B AND Price > EMA21
 *    AND DelivQty Ratio >= 1.20.
 * 3. T3 (TIER_3_RVOL_WATCH):
 *    Meets 20D Turnover >= 1.5 Cr AND RVOL > 1.50 AND Green Candle,
 *    when not already qualified for T1 or T2 (e.g. missing Delivery A/B, EMA21, or DelivQty >= 1.20).
 */
export function classifySwingTier(input: SwingTierCriteriaInput): SwingTier {
  const series = (input.series || '').trim().toUpperCase();
  if (!series || isUnknownOrConflictingSeries(series)) {
    return 'NONE';
  }
  const actualT2tSeries = isTradeToTradeSeries(series);
  if (input.isT2tSeries !== undefined && input.isT2tSeries !== actualT2tSeries) {
    return 'NONE';
  }
  const isT2t = actualT2tSeries;
  if (series !== 'EQ' && !actualT2tSeries) {
    return 'NONE';
  }

  const hasLiquidTurnover =
    typeof input.avgTurnover20DCr === 'number' &&
    Number.isFinite(input.avgTurnover20DCr) &&
    input.avgTurnover20DCr >= 1.5 &&
    input.liquidityPass === true;

  if (!hasLiquidTurnover) {
    return 'NONE';
  }

  const hasDeliveryAB = !isT2t && isValidatedDeliveryAB(input);
  const isAboveEma21 = input.aboveEma21 === true;
  const hasDelivQtyExpansion =
    typeof input.delivQtyRatio === 'number' &&
    Number.isFinite(input.delivQtyRatio) &&
    input.delivQtyRatio >= 1.2;

  const hasHighRvol = isHighRvolEvidence(input);

  const isGreenCandle =
    typeof input.changePct === 'number' &&
    Number.isFinite(input.changePct) &&
    input.changePct > 0;

  const isRsiInZone =
    typeof input.rsi14 === 'number' &&
    Number.isFinite(input.rsi14) &&
    input.rsi14 >= 45 &&
    input.rsi14 <= 78;

  const isT1 =
    hasDeliveryAB &&
    isAboveEma21 &&
    hasDelivQtyExpansion &&
    hasHighRvol &&
    isGreenCandle &&
    isRsiInZone;

  const isT2 = hasDeliveryAB && isAboveEma21 && hasDelivQtyExpansion;

  const isT3 = hasHighRvol && isGreenCandle;

  if (isT1) {
    return 'TIER_1_READY';
  } else if (isT2) {
    return 'TIER_2_ACCUMULATION';
  } else if (isT3) {
    return 'TIER_3_RVOL_WATCH';
  }

  return 'NONE';
}

function stableFingerprint(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'undefined') return 'undefined';
  if (Array.isArray(value)) {
    return `array:[${value.map((item) => stableFingerprint(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableFingerprint(record[key])}`);
    return `object:{${fields.join(',')}}`;
  }
  if (typeof value === 'number') {
    return `number:${Number.isFinite(value) ? String(value) : String(value)}`;
  }
  return `${typeof value}:${JSON.stringify(value)}`;
}

function deduplicateBySymbol<T extends { symbol?: string }>(
  rows: ReadonlyArray<T>,
  conflictingSymbols: Set<string>
): T[] {
  const seen = new Map<string, string>();
  const unique: T[] = [];
  for (const row of rows) {
    const key = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    if (!key) {
      unique.push(row);
      continue;
    }
    const fingerprint = stableFingerprint({ ...row, symbol: key });
    const previous = seen.get(key);
    if (previous === undefined) {
      seen.set(key, fingerprint);
      unique.push(row);
    } else if (previous !== fingerprint) {
      // Same symbol with different criteria/data is ambiguous: retain one universe row,
      // but callers must force it to NONE rather than letting input order pick a tier.
      conflictingSymbols.add(key);
    }
  }
  return unique;
}

function hasConflictingSymbol(row: { symbol?: string }, conflicts: ReadonlySet<string>): boolean {
  const key = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
  return Boolean(key && conflicts.has(key));
}


export type TierCountRowInput = Pick<ScreenerRow, 'swingTier'> & {
  readonly symbol?: string;
} & Partial<DeliverySequenceValidationInput> &
  Partial<
    Pick<
      SwingTierCriteriaInput,
      'avgTurnover20DCr' | 'liquidityPass' | 'aboveEma21' | 'delivQtyRatio' | 'rvol' | 'rvolBand' | 'changePct' | 'rsi14'
    >
  >;

export function resolveEffectiveSwingTier(row: TierCountRowInput): SwingTier {
  if (row.series !== undefined && isUnknownOrConflictingSeries(row.series)) {
    return 'NONE';
  }

  // Recompute from explicit criteria. Never trust a cached T1/T2/T3 label when
  // its underlying data fields are missing or stale.
  return classifySwingTier({
    deliveryCategory: row.deliveryCategory ?? 'WAIT_FOR_DATA',
    series: row.series,
    isT2tSeries: row.isT2tSeries,
    maxConsecutiveRolling5dGt60: row.maxConsecutiveRolling5dGt60,
    dailyGt60Count: row.dailyGt60Count,
    valid30dCount: row.valid30dCount,
    valid30dSessions: row.valid30dSessions,
    isIpo: row.isIpo,
    rolling5dGt60Count: row.rolling5dGt60Count,
    avgTurnover20DCr: row.avgTurnover20DCr ?? null,
    liquidityPass: row.liquidityPass,
    aboveEma21: row.aboveEma21 ?? null,
    delivQtyRatio: row.delivQtyRatio ?? null,
    rvol: row.rvol ?? null,
    rvolBand: resolveRvolBandFromEvidence(row.rvol),
    changePct: row.changePct ?? null,
    rsi14: row.rsi14 ?? null,
  });
}

/**
 * Buckets rows into mutually exclusive T1 / T2 / T3 / NONE groups using `classifySwingTier`.
 * If rows carry a `symbol`, duplicates are excluded so no stock can appear in more than one tier.
 */
export function partitionFunnelTiers<T extends SwingTierCriteriaInput & { symbol?: string }>(
  rows: ReadonlyArray<T>
): FunnelTierBuckets<T> {
  const tier1: T[] = [];
  const tier2: T[] = [];
  const tier3: T[] = [];
  const none: T[] = [];

  const conflicts = new Set<string>();
  const uniqueRows = deduplicateBySymbol(rows, conflicts);
  for (const row of uniqueRows) {
    if (!row.symbol?.trim() || hasConflictingSymbol(row, conflicts)) {
      none.push(row);
      continue;
    }
    const tier = classifySwingTier(row);
    if (tier === 'TIER_1_READY') {
      tier1.push(row);
    } else if (tier === 'TIER_2_ACCUMULATION') {
      tier2.push(row);
    } else if (tier === 'TIER_3_RVOL_WATCH') {
      tier3.push(row);
    } else if (tier === 'NONE') {
      none.push(row);
    } else {
      assertNeverTier(tier);
    }
  }

  return { tier1, tier2, tier3, none };
}

/**
 * Computes mutually exclusive Filter Funnel tier counts from classified screener rows.
 * Enforces sequence-validated Cycle A eligibility when delivery metadata is present and
 * guarantees `tieredWatchlistCount === tier1ReadyCount + tier2AccumulationCount + tier3RvolWatchCount`.
 */
export function computeFunnelTierCounts(rows: ReadonlyArray<TierCountRowInput>): FunnelCounts {
  let tier1ReadyCount = 0;
  let tier2AccumulationCount = 0;
  let tier3RvolWatchCount = 0;
  let noneCount = 0;

  const conflicts = new Set<string>();
  const uniqueRows = deduplicateBySymbol(rows, conflicts);

  for (const row of uniqueRows) {
    if (!row.symbol?.trim() || hasConflictingSymbol(row, conflicts)) {
      noneCount++;
      continue;
    }
    const tier: SwingTier = resolveEffectiveSwingTier(row);
    if (tier === 'TIER_1_READY') {
      tier1ReadyCount++;
    } else if (tier === 'TIER_2_ACCUMULATION') {
      tier2AccumulationCount++;
    } else if (tier === 'TIER_3_RVOL_WATCH') {
      tier3RvolWatchCount++;
    } else if (tier === 'NONE') {
      noneCount++;
    } else {
      assertNeverTier(tier);
    }
  }

  const tieredWatchlistCount =
    tier1ReadyCount + tier2AccumulationCount + tier3RvolWatchCount;

  return {
    universeMainboard: uniqueRows.length,
    tier1ReadyCount,
    tier2AccumulationCount,
    tier3RvolWatchCount,
    tieredWatchlistCount,
    noneCount,
  };
}

export type SequentialFunnelRowInput = Pick<
  ScreenerRow,
  'deliveryCategory' | 'liquidityPass' | 'liquidityTier' | 'rvolBand' | 'swingTier'
> & {
  readonly symbol?: string;
  readonly delivQtyRatio?: number | null;
} & Partial<Omit<DeliverySequenceValidationInput, 'deliveryCategory'>> &
  Partial<
    Pick<
      SwingTierCriteriaInput,
      'avgTurnover20DCr' | 'aboveEma21' | 'rvol' | 'changePct' | 'rsi14'
    >
  >;

export interface SequentialFunnelMetrics {
  readonly universeMainboard: number;
  readonly funnelStep2FlowCount: number;
  readonly nonAbHighRvolCount: number;
  readonly funnelStep3LiquidityCount: number;
  readonly funnelStep4TriggerCount: number;
  readonly liquidHighRvolTotalCount: number;
  readonly liquidDelivExpLowRvolCount: number;
  readonly deliveryAorBUnion: number;
  readonly deliveryAAndB: number;
  readonly deliveryAOnly: number;
  readonly deliveryBOnly: number;
  readonly liquidityPassInUnion: number;
  readonly liquidityBelowMinInUnion: number;
  readonly rvolHighInLiquidUnion: number;
  readonly rvolLowInLiquidUnion: number;
  readonly rvolWaitInLiquidUnion: number;
  readonly sequentialTieredCount: number;
  readonly sequentialTier1Count: number;
  readonly sequentialTier2Count: number;
  readonly sequentialTier3Count: number;
  readonly tier1ReadyCount: number;
  readonly tier2AccumulationCount: number;
  readonly tier3RvolWatchCount: number;
  readonly tieredWatchlistCount: number;
}

export function isDelivQtyExpanding(row: {
  readonly delivQtyRatio?: number | null;
  readonly swingTier?: SwingTier;
}): boolean {
  return (
    typeof row.delivQtyRatio === 'number' &&
    Number.isFinite(row.delivQtyRatio) &&
    row.delivQtyRatio >= 1.2
  );
}

/**
 * Evaluates the 5-step Selection Funnel using a strict sequential `.filter()` chain:
 * 1. universe ->
 * 2. .filter(latestFiveSessionValidatedDeliveryAorB || rvol > 1.5x) ->
 * 3. .filter(liquidity >= 1.5Cr) ->
 * 4. .filter(rvol > 1.5x || (validatedDeliveryAorB && delivQty >= 1.2x)) ->
 * 5. .filter(effectiveTierLogic !== 'NONE')
 *
 * Guarantees monotonic subset invariants:
 * step1 >= step2 >= step3 >= step4 >= step5
 * AND guarantees that zero eligible Tier 1 / Tier 2 / Tier 3 stocks are excluded
 * while rejecting any unvalidated Cycle A aggregate-only candidates.
 */
export function computeSequentialFunnelMetrics(
  rows: ReadonlyArray<SequentialFunnelRowInput>
): SequentialFunnelMetrics {
  // Step 1: Mainboard Universe (deduplicated by symbol when provided)
  const conflicts = new Set<string>();
  const uniqueRows = deduplicateBySymbol(rows, conflicts);
  const step1Universe = uniqueRows.map((r) => {
    if (!r.symbol?.trim() || hasConflictingSymbol(r, conflicts)) {
      return {
        ...r,
        deliveryCategory: 'WAIT_FOR_DATA' as const,
        liquidityPass: false,
        rvol: null,
        rvolBand: 'WAIT_FOR_DATA' as const,
        swingTier: 'NONE' as const,
      };
    }
    return {
      ...r,
      deliveryCategory: resolveValidatedDeliveryCategory(r),
      swingTier: resolveEffectiveSwingTier(r),
      rvolBand: resolveRvolBandFromEvidence(r.rvol),
    };
  });

  // Step 2: Latest-five-session validated Delivery A/B Union OR High-RVOL (>1.5x) Flow
  // Retains all validated Delivery A/B candidates (T1/T2) AND early High-RVOL candidates (T3).
  const step2Flow = step1Universe.filter(
    (r) =>
      isSupportedFunnelSeries(r) &&
      (isDeliveryABCategory(r.deliveryCategory) || isHighRvolEvidence(r))
  );

  // Step 3: 20-Session Liquidity Gate (>= 1.5 Cr) strictly within Step 2
  const step3Liquidity = step2Flow.filter((r) => r.liquidityPass === true);

  // Step 4: Breakout / Accumulation Trigger strictly within Step 3
  // RVOL > 1.5x (T1 & T3) OR validated Delivery A/B with DelivQty >= 1.2x expansion (T1 & T2).
  const step4Trigger = step3Liquidity.filter(
    (r) =>
      isHighRvolEvidence(r) ||
      (isDeliveryABCategory(r.deliveryCategory) && isDelivQtyExpanding(r))
  );

  // Step 5: Tiered Watchlist (T1/T2/T3) strictly within Step 4
  const step5Tiered = step4Trigger.filter((r) => r.swingTier !== 'NONE');
  const stage5TierCounts = computeFunnelTierCounts(step5Tiered);

  // Delivery A/B sub-cohort breakdowns (strictly sequence-validated)
  const deliveryAB = step1Universe.filter((r) => isDeliveryABCategory(r.deliveryCategory));
  const liqPassInAB = deliveryAB.filter((r) => r.liquidityPass === true);

  // Overall universe-wide mutually exclusive Watchlist counts (T1 + T2 + T3)
  const universeTierCounts = computeFunnelTierCounts(step1Universe);

  const liquidHighRvolTotalCount = step3Liquidity.filter(isHighRvolEvidence).length;
  const liquidDelivExpLowRvolCount = step4Trigger.filter(
    (r) => resolveRvolBandFromEvidence(r.rvol) === 'LOW'
  ).length;

  return {
    universeMainboard: step1Universe.length,
    funnelStep2FlowCount: step2Flow.length,
    nonAbHighRvolCount: step2Flow.filter(
      (r) => !isDeliveryABCategory(r.deliveryCategory) && isHighRvolEvidence(r)
    ).length,
    funnelStep3LiquidityCount: step3Liquidity.length,
    funnelStep4TriggerCount: step4Trigger.length,
    liquidHighRvolTotalCount,
    liquidDelivExpLowRvolCount,
    deliveryAorBUnion: deliveryAB.length,
    deliveryAAndB: deliveryAB.filter((r) => r.deliveryCategory === 'A_AND_B').length,
    deliveryAOnly: deliveryAB.filter((r) => r.deliveryCategory === 'A_ONLY').length,
    deliveryBOnly: deliveryAB.filter((r) => r.deliveryCategory === 'B_ONLY').length,
    liquidityPassInUnion: liqPassInAB.length,
    liquidityBelowMinInUnion: deliveryAB.filter(
      (r) => r.liquidityTier === 'BELOW_MIN'
    ).length,
    rvolHighInLiquidUnion: liqPassInAB.filter(isHighRvolEvidence).length,
    rvolLowInLiquidUnion: liqPassInAB.filter(
      (r) => resolveRvolBandFromEvidence(r.rvol) === 'LOW'
    ).length,
    rvolWaitInLiquidUnion: liqPassInAB.filter(
      (r) => resolveRvolBandFromEvidence(r.rvol) === 'WAIT_FOR_DATA'
    ).length,
    sequentialTieredCount: stage5TierCounts.tieredWatchlistCount,
    sequentialTier1Count: stage5TierCounts.tier1ReadyCount,
    sequentialTier2Count: stage5TierCounts.tier2AccumulationCount,
    sequentialTier3Count: stage5TierCounts.tier3RvolWatchCount,
    tier1ReadyCount: universeTierCounts.tier1ReadyCount,
    tier2AccumulationCount: universeTierCounts.tier2AccumulationCount,
    tier3RvolWatchCount: universeTierCounts.tier3RvolWatchCount,
    tieredWatchlistCount: universeTierCounts.tieredWatchlistCount,
  };
}
