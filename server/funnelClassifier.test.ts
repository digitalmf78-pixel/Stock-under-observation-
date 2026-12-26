import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySwingTier,
  computeFunnelTierCounts,
  computeSequentialFunnelMetrics,
  isValidatedDeliveryAB,
  isDeliveryABCategory,
  isDelivQtyExpanding,
  partitionFunnelTiers,
  resolveValidatedDeliveryCategory,
  resolveEffectiveSwingTier,
  resolveRvolBandFromEvidence,
  type SequentialFunnelRowInput,
  type SwingTierCriteriaInput,
} from './funnelClassifier.ts';

function baseT1Candidate(
  overrides: Partial<SwingTierCriteriaInput> = {}
): SwingTierCriteriaInput {
  return {
    series: 'EQ',
    avgTurnover20DCr: 12.5,
    liquidityPass: true,
    deliveryCategory: 'A_AND_B',
    maxConsecutiveRolling5dGt60: 5,
    dailyGt60Count: 5,
    valid30dCount: 5,
    aboveEma44: true,
    delivQtyRatio: 1.45,
    rvol: 1.85,
    rvolBand: 'HIGH',
    changePct: 2.4,
    rsi14: 61.5,
    ...overrides,
  };
}

describe('Filter Funnel Tier Classification (strict T1 > T2 > T3 priority & mutual exclusivity)', () => {
  it('keeps quarantined stocks out of every tier and recomputed counts', () => {
    const quarantine = {
      quarantined: true, reason: 'UNADJUSTED_PRICE_DISCONTINUITY', discontinuityDate: '2026-11-06',
      prevDate: '2026-11-05', prevClose: 100, close: 20, pctDrop: -80, volume: 5000,
      adjusted: false, note: 'Unadjusted price discontinuity',
    } as const;
    const row = { ...baseT1Candidate(), symbol: 'TEST', quarantine, swingTier: 'TIER_1_READY' as const };
    assert.equal(classifySwingTier(row), 'NONE');
    assert.equal(resolveEffectiveSwingTier(row), 'NONE');
    assert.equal(computeFunnelTierCounts([row]).tieredWatchlistCount, 0);
    assert.deepEqual(partitionFunnelTiers([row]).none, [row]);
    assert.equal(computeSequentialFunnelMetrics([{
      ...row,
      liquidityTier: 'STRONG',
      rvolBand: 'HIGH',
    } as SequentialFunnelRowInput]).tieredWatchlistCount, 0);
  });

  it('assigns TIER_1_READY when all 6 T1 criteria are satisfied (including exact boundary values)', () => {
    assert.equal(classifySwingTier(baseT1Candidate()), 'TIER_1_READY');

    // Exact inclusive boundaries: Turnover=5, DelivQtyRatio=1.20, RVOL=1.51 (>1.50), Change=0.01 (>0), RSI=45 & 78
    assert.equal(
      classifySwingTier(
        baseT1Candidate({
          avgTurnover20DCr: 5,
          delivQtyRatio: 1.2,
          rvol: 1.51,
          changePct: 0.01,
          rsi14: 45,
        })
      ),
      'TIER_1_READY'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'A_AND_B', rsi14: 78 })),
      'TIER_1_READY'
    );
  });

  it('assigns TIER_2_ACCUMULATION when T1 core gates pass but RVOL or Green Candle fails', () => {
    // Low RVOL (<= 1.50) -> falls out of T1 into T2
    assert.equal(
      classifySwingTier(baseT1Candidate({ rvol: 1.5, rvolBand: 'LOW' })),
      'TIER_2_ACCUMULATION'
    );
    // Non-green candle (changePct <= 0) -> T2
    assert.equal(
      classifySwingTier(baseT1Candidate({ changePct: 0 })),
      'TIER_2_ACCUMULATION'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ changePct: -0.75 })),
      'TIER_2_ACCUMULATION'
    );
    // RSI is informational even when unavailable
    assert.equal(classifySwingTier(baseT1Candidate({ rsi14: 44.9 })), 'TIER_1_READY');
    assert.equal(classifySwingTier(baseT1Candidate({ rsi14: 78.1 })), 'TIER_1_READY');
    assert.equal(classifySwingTier(baseT1Candidate({ rsi14: null })), 'TIER_1_READY');
  });

  it('requires DelivQty Ratio >= 1.20 for T2, while High RVOL + Green falls back to T3 instead of NONE', () => {
    // Meets Delivery A/B + EMA44 + LOW RVOL + DelivQty < 1.20 -> NOT T1, NOT T2, NOT T3 -> NONE
    assert.equal(
      classifySwingTier(baseT1Candidate({ delivQtyRatio: 1.19, rvol: 1.1, rvolBand: 'LOW' })),
      'NONE'
    );
    // Meets Liquidity + Delivery A/B + EMA44 + High RVOL (> 1.50) + Green, with DelivQty < 1.20 -> falls back to T3 RVOL Watch
    assert.equal(
      classifySwingTier(baseT1Candidate({ delivQtyRatio: 1.16, rvol: 1.71, rvolBand: 'HIGH' })),
      'TIER_3_RVOL_WATCH'
    );
  });

  it('assigns TIER_3_RVOL_WATCH when Turnover >= 5Cr + RVOL > 1.50 + Green Candle, and not already T1/T2', () => {
    // Fails Delivery A/B (`NONE`), passes EMA44 + Turnover + RVOL + Green -> T3
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'NONE' })),
      'TIER_3_RVOL_WATCH'
    );
    // Passes Delivery A/B, fails EMA44 (`false` or `null`) + Turnover + RVOL + Green -> T3
    assert.equal(
      classifySwingTier(baseT1Candidate({ aboveEma44: false })),
      'TIER_3_RVOL_WATCH'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ aboveEma44: null })),
      'TIER_3_RVOL_WATCH'
    );
    // A short IPO proxy EMA is not a valid 44-session EMA44 pass.
    assert.equal(
      classifySwingTier(baseT1Candidate({ isIpo: true, aboveEma44: null })),
      'TIER_3_RVOL_WATCH'
    );
    // Fails BOTH Delivery A/B and EMA44, passes Turnover + RVOL + Green -> T3
    assert.equal(
      classifySwingTier(
        baseT1Candidate({ deliveryCategory: 'NONE', aboveEma44: false, delivQtyRatio: 0.8 })
      ),
      'TIER_3_RVOL_WATCH'
    );
  });

  it('fails closed on missing EMA and non-finite numeric tier evidence', () => {
    assert.equal(
      classifySwingTier(baseT1Candidate({ aboveEma44: null, rvol: 1.2, rvolBand: 'LOW' })),
      'NONE',
      'Missing EMA44 cannot qualify T1/T2, and low RVOL cannot fall back to T3'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ avgTurnover20DCr: Number.POSITIVE_INFINITY })),
      'NONE',
      'Non-finite turnover cannot pass liquidity'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ delivQtyRatio: Number.NaN, rvol: 1.2, rvolBand: 'LOW' })),
      'NONE',
      'Non-finite delivery quantity ratio cannot pass T2'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ rsi14: Number.POSITIVE_INFINITY })),
      'TIER_1_READY',
      'Invalid RSI does not change tier'
    );
  });

  it('returns NONE if 20D Turnover < 5 Cr or T3 lacks Green Candle / RVOL > 1.50', () => {
    assert.equal(classifySwingTier(baseT1Candidate({ avgTurnover20DCr: 4.99 })), 'NONE');
    assert.equal(classifySwingTier(baseT1Candidate({ avgTurnover20DCr: null })), 'NONE');
    assert.equal(
      classifySwingTier(baseT1Candidate({ liquidityPass: undefined })),
      'NONE',
      'A numeric turnover alone cannot replace the explicit liquidity integrity/pass flag'
    );
    // Fails Delivery A/B AND is red candle -> cannot be T3
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'NONE', changePct: -1.0 })),
      'NONE'
    );
    // Fails Delivery A/B AND RVOL <= 1.50 -> cannot be T3
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'NONE', rvol: 1.4, rvolBand: 'LOW' })),
      'NONE'
    );
    // An upstream WAIT_FOR_DATA gate must clear the numeric source as well as its band.
    const gatedRvol: number | null = null;
    assert.equal(resolveRvolBandFromEvidence(gatedRvol), 'WAIT_FOR_DATA');
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'NONE', rvol: gatedRvol, rvolBand: 'WAIT_FOR_DATA', changePct: 1.2 })),
      'NONE'
    );
    // Missing technical metrics (null rvol / changePct) must never false-pass into T1, T2, or T3
    assert.equal(
      classifySwingTier(
        baseT1Candidate({ deliveryCategory: 'NONE', rvol: null, rvolBand: 'LOW', changePct: null })
      ),
      'NONE'
    );
    assert.equal(
      classifySwingTier(
        baseT1Candidate({ deliveryCategory: 'NONE', rvol: null, rvolBand: 'HIGH', changePct: 1.2 })
      ),
      'NONE',
      'A stale HIGH band cannot replace missing numeric RVOL evidence'
    );
    assert.equal(
      classifySwingTier(
        baseT1Candidate({ deliveryCategory: 'NONE', rvol: 1.8, rvolBand: 'LOW', changePct: 1.2 })
      ),
      'TIER_3_RVOL_WATCH',
      'Numeric RVOL evidence, not a cached band label, determines T3 eligibility'
    );
    // Invalid Cycle A/B (`NONE`) + null RSI + high RVOL red candle stays NONE
    assert.equal(
      classifySwingTier(
        baseT1Candidate({ deliveryCategory: 'NONE', rvol: 2.0, rvolBand: 'HIGH', changePct: 0, rsi14: null })
      ),
      'NONE'
    );
  });

  it('partitions every stock into strictly one bucket with T1 > T2 > T3 priority', () => {
    const stocks: Array<SwingTierCriteriaInput & { symbol: string }> = [
      { symbol: 'T1_A', ...baseT1Candidate() },
      { symbol: 'T2_A', ...baseT1Candidate({ rvol: 1.1, rvolBand: 'LOW' }) },
      { symbol: 'T2_B', ...baseT1Candidate({ changePct: -0.2, rsi14: 82 }) },
      { symbol: 'T3_A', ...baseT1Candidate({ deliveryCategory: 'NONE' }) },
      { symbol: 'T3_B', ...baseT1Candidate({ aboveEma44: false }) },
      { symbol: 'NONE_A', ...baseT1Candidate({ avgTurnover20DCr: 0.9 }) },
    ];

    const buckets = partitionFunnelTiers(stocks);
    assert.deepEqual(
      buckets.tier1.map((s) => s.symbol),
      ['T1_A']
    );
    assert.deepEqual(
      buckets.tier2.map((s) => s.symbol),
      ['T2_A', 'T2_B']
    );
    assert.deepEqual(
      buckets.tier3.map((s) => s.symbol),
      ['T3_A', 'T3_B']
    );
    assert.deepEqual(
      buckets.none.map((s) => s.symbol),
      ['NONE_A']
    );

    const totalPartitioned =
      buckets.tier1.length + buckets.tier2.length + buckets.tier3.length + buckets.none.length;
    assert.equal(totalPartitioned, stocks.length);

    const counts = computeFunnelTierCounts(
      stocks.map((s) => ({
        symbol: s.symbol,
        series: s.series,
        deliveryCategory: s.deliveryCategory,
        avgTurnover20DCr: s.avgTurnover20DCr,
        liquidityPass: s.liquidityPass,
        aboveEma44: s.aboveEma44,
        delivQtyRatio: s.delivQtyRatio,
        rvol: s.rvol,
        rvolBand: s.rvolBand,
        changePct: s.changePct,
        rsi14: s.rsi14,
        swingTier: classifySwingTier(s),
      }))
    );
    assert.equal(counts.tier1ReadyCount, 1);
    assert.equal(counts.tier2AccumulationCount, 2);
    assert.equal(counts.tier3RvolWatchCount, 2);
    assert.equal(counts.noneCount, 1);
  });
});

describe('Effective tier resolution ignores cached display labels', () => {
  it('recomputes tier filters from current evidence instead of trusting stored swingTier', () => {
    const staleT1 = {
      symbol: 'STALE_T1',
      swingTier: 'TIER_1_READY' as const,
      ...baseT1Candidate({ rvol: 1.2, changePct: 1.0, rsi14: 60 }),
    };
    assert.equal(resolveEffectiveSwingTier(staleT1), 'TIER_2_ACCUMULATION');

    const staleT2 = {
      symbol: 'STALE_T2',
      swingTier: 'TIER_2_ACCUMULATION' as const,
      ...baseT1Candidate({ deliveryCategory: 'NONE', aboveEma44: false, rvol: 1.8, changePct: 1.0 }),
    };
    assert.equal(resolveEffectiveSwingTier(staleT2), 'TIER_3_RVOL_WATCH');

    const staleT3 = {
      symbol: 'STALE_T3',
      swingTier: 'TIER_3_RVOL_WATCH' as const,
      ...baseT1Candidate({ liquidityPass: false }),
    };
    assert.equal(resolveEffectiveSwingTier(staleT3), 'NONE');
  });
});

describe('Sequential Selection Funnel Order (monotonic & includes 100% of eligible T1/T2/T3 stocks)', () => {
  it('applies filters strictly sequentially so every subsequent stage is <= previous and no eligible T1/T2/T3 stock is dropped', () => {
    const rows: SequentialFunnelRowInput[] = [
      // 1. Passes Delivery A/B + Liquidity + RVOL HIGH + DelivQty>=1.2 + T1 Ready
      { symbol: 'SEQ_1', series: 'EQ', deliveryCategory: 'A_AND_B', valid30dCount: 30, maxConsecutiveRolling5dGt60: 5, dailyGt60Count: 5, liquidityPass: true, liquidityTier: 'STRONG', avgTurnover20DCr: 12, aboveEma44: true, rvol: 1.8, rvolBand: 'HIGH', changePct: 1.2, rsi14: 60, delivQtyRatio: 1.5, swingTier: 'TIER_1_READY' },
      // 2. Passes Delivery A/B + Liquidity + RVOL HIGH + DelivQty>=1.2 + T2 Accum (failed RSI/green)
      { symbol: 'SEQ_2', series: 'EQ', deliveryCategory: 'A_AND_B', valid30dCount: 30, maxConsecutiveRolling5dGt60: 5, dailyGt60Count: 5, liquidityPass: true, liquidityTier: 'STRONG', avgTurnover20DCr: 12, aboveEma44: true, rvol: 1.8, rvolBand: 'HIGH', changePct: 0, rsi14: 60, delivQtyRatio: 1.4, swingTier: 'TIER_2_ACCUMULATION' },
      // 3. Passes Delivery A/B + Liquidity + RVOL HIGH + NONE tier (e.g. red candle & below EMA44) -> passes Step 4, excluded from Step 5
      { symbol: 'SEQ_3', series: 'EQ', deliveryCategory: 'NONE', liquidityPass: true, liquidityTier: 'STRONG', avgTurnover20DCr: 12, aboveEma44: false, rvol: 1.8, rvolBand: 'HIGH', changePct: null, delivQtyRatio: 1.0, swingTier: 'NONE' },
      // 4. Passes Delivery A/B + Liquidity + RVOL LOW + DelivQty>=1.2 + T2 Accum -> MUST reach Step 5
      { symbol: 'SEQ_4', series: 'EQ', deliveryCategory: 'A_AND_B', valid30dCount: 30, maxConsecutiveRolling5dGt60: 5, dailyGt60Count: 5, liquidityPass: true, liquidityTier: 'STRONG', avgTurnover20DCr: 12, aboveEma44: true, rvol: 1.1, rvolBand: 'LOW', changePct: 0, rsi14: 50, delivQtyRatio: 1.35, swingTier: 'TIER_2_ACCUMULATION' },
      // 5. Passes Delivery A/B + fails Liquidity + RVOL HIGH -> excluded at Step 3
      { symbol: 'SEQ_5', series: 'EQ', deliveryCategory: 'A_AND_B', valid30dCount: 30, maxConsecutiveRolling5dGt60: 5, dailyGt60Count: 5, liquidityPass: false, liquidityTier: 'BELOW_MIN', avgTurnover20DCr: 12, aboveEma44: true, rvol: 1.8, rvolBand: 'HIGH', changePct: 1, delivQtyRatio: 1.8, swingTier: 'NONE' },
      // 6. Passes Delivery A/B + fails Liquidity + RVOL HIGH -> excluded at Step 3
      { symbol: 'SEQ_6', series: 'EQ', deliveryCategory: 'A_AND_B', valid30dCount: 30, maxConsecutiveRolling5dGt60: 5, dailyGt60Count: 5, liquidityPass: false, liquidityTier: 'BELOW_MIN', avgTurnover20DCr: 12, aboveEma44: true, rvol: 1.8, rvolBand: 'HIGH', changePct: 1, delivQtyRatio: 1.1, swingTier: 'NONE' },
      // 7. Fails Delivery A/B + passes Liquidity + RVOL HIGH + T3 RVOL -> MUST reach Step 2..5
      { symbol: 'SEQ_7', series: 'EQ', deliveryCategory: 'NONE', liquidityPass: true, liquidityTier: 'STRONG', avgTurnover20DCr: 12, aboveEma44: false, rvol: 1.8, rvolBand: 'HIGH', changePct: 1, delivQtyRatio: 1.1, swingTier: 'TIER_3_RVOL_WATCH' },
      // 8. Fails Delivery A/B + fails Liquidity + RVOL LOW -> excluded at Step 2
      { symbol: 'SEQ_8', series: 'EQ', deliveryCategory: 'NONE', liquidityPass: false, liquidityTier: 'BELOW_MIN', avgTurnover20DCr: 0.5, aboveEma44: false, rvol: 1.0, rvolBand: 'LOW', changePct: -1, delivQtyRatio: 0.9, swingTier: 'NONE' },
    ];

    const m = computeSequentialFunnelMetrics(rows);

    assert.equal(m.universeMainboard, 8);
    assert.equal(m.funnelStep2FlowCount, 7); // rows 1..7 pass Delivery A/B OR RVOL HIGH
    assert.equal(m.nonAbHighRvolCount, 2); // row 7
    assert.equal(m.funnelStep3LiquidityCount, 5); // rows 1,2,3,4,7
    assert.equal(m.funnelStep4TriggerCount, 5); // rows 1,2,3,7 (RVOL HIGH) + row 4 (DelivQty>=1.2)
    assert.equal(m.liquidHighRvolTotalCount, 4);
    assert.equal(m.liquidDelivExpLowRvolCount, 1);
    assert.equal(m.deliveryAorBUnion, 5);
    assert.equal(m.liquidityPassInUnion, 3);
    assert.equal(m.rvolHighInLiquidUnion, 2);
    assert.equal(m.sequentialTieredCount, 4);
    assert.equal(m.sequentialTier1Count, 1);
    assert.equal(m.sequentialTier2Count, 2);
    assert.equal(m.sequentialTier3Count, 1);

    // Strictly monotonically non-increasing funnel invariant across all 5 steps
    assert.ok(m.universeMainboard >= m.funnelStep2FlowCount);
    assert.ok(m.funnelStep2FlowCount >= m.funnelStep3LiquidityCount);
    assert.ok(m.funnelStep3LiquidityCount >= m.funnelStep4TriggerCount);
    assert.ok(m.funnelStep4TriggerCount >= m.sequentialTieredCount);

    // Zero eligible Watchlist stocks dropped by sequential funnel
    assert.equal(m.sequentialTieredCount, m.tieredWatchlistCount);
    assert.equal(m.tier1ReadyCount, 1);
    assert.equal(m.tier2AccumulationCount, 2);
    assert.equal(m.tier3RvolWatchCount, 1);
    assert.equal(
      m.tieredWatchlistCount,
      m.tier1ReadyCount + m.tier2AccumulationCount + m.tier3RvolWatchCount
    );
  });

  it('accepts semantically identical duplicate rows even when object property order differs', () => {
    const first = { symbol: 'ORDER_TEST', ...baseT1Candidate() };
    const reordered = Object.fromEntries(Object.entries(first).reverse()) as typeof first;

    const buckets = partitionFunnelTiers([first, reordered]);
    assert.equal(buckets.tier1.length, 1);
    assert.equal(buckets.tier2.length, 0);
    assert.equal(buckets.tier3.length, 0);
    assert.equal(buckets.none.length, 0);
  });

  it('routes conflicting duplicate symbols to NONE and preserves 144 unique tiered symbols (26 + 27 + 91)', () => {
    const stocks: Array<SwingTierCriteriaInput & { symbol: string }> = [];

    for (let i = 0; i < 26; i++) {
      stocks.push({ symbol: `T1_${i}`, ...baseT1Candidate() });
    }
    for (let i = 0; i < 28; i++) {
      // 7 with high RVOL (failing green candle/RSI) + 21 with low RVOL
      stocks.push({
        symbol: `T2_${i}`,
        ...baseT1Candidate(i < 7 ? { changePct: -0.4 } : { rvol: 1.1, rvolBand: 'LOW' }),
      });
    }
    for (let i = 0; i < 91; i++) {
      // 13 passing Delivery A/B but failing EMA44 + 78 failing Delivery A/B
      stocks.push({
        symbol: `T3_${i}`,
        ...baseT1Candidate(i < 13 ? { aboveEma44: false } : { series: 'EQ', deliveryCategory: 'NONE' }),
      });
    }
    // Add duplicate symbol entries and non-qualifying stocks to prove deduplication and strict if/else if partitioning
    stocks.push({ symbol: 'T1_0', ...baseT1Candidate() });
    stocks.push({ symbol: 'T2_0', ...baseT1Candidate({ rvol: 1.1, rvolBand: 'LOW' }) });
    stocks.push({ symbol: 'NONE_0', ...baseT1Candidate({ avgTurnover20DCr: 0.8 }) });

    const buckets = partitionFunnelTiers(stocks);
    assert.equal(buckets.tier1.length, 26);
    assert.equal(buckets.tier2.length, 27, 'Conflicting duplicate T2_0 must not be counted as eligible');
    assert.equal(buckets.tier3.length, 91);
    assert.equal(buckets.none.length, 2, 'Conflicting duplicate T2_0 must be quarantined in NONE');

    const t1Set = new Set(buckets.tier1.map((s) => s.symbol));
    const t2Set = new Set(buckets.tier2.map((s) => s.symbol));
    const t3Set = new Set(buckets.tier3.map((s) => s.symbol));
    assert.ok(buckets.none.some((s) => s.symbol === 'T2_0'), 'Conflicting duplicate symbol must be quarantined, not arbitrarily assigned to T2');

    // Strictly zero intersection between T1, T2, and T3
    for (const sym of t1Set) {
      assert.equal(t2Set.has(sym), false, `${sym} duplicated in T1 and T2`);
      assert.equal(t3Set.has(sym), false, `${sym} duplicated in T1 and T3`);
    }
    for (const sym of t2Set) {
      assert.equal(t3Set.has(sym), false, `${sym} duplicated in T2 and T3`);
    }

    const classifiedRows: SequentialFunnelRowInput[] = stocks.map((s) => ({
      symbol: s.symbol,
      series: 'EQ',
      deliveryCategory: s.deliveryCategory,
      maxConsecutiveRolling5dGt60: s.maxConsecutiveRolling5dGt60,
      dailyGt60Count: s.dailyGt60Count,
      valid30dCount: s.valid30dCount,
      liquidityPass: s.liquidityPass ?? true,
      liquidityTier: 'STRONG',
      avgTurnover20DCr: s.avgTurnover20DCr,
      aboveEma44: s.aboveEma44,
      delivQtyRatio: s.delivQtyRatio,
      rvol: s.rvol,
      rvolBand: s.rvolBand ?? 'HIGH',
      changePct: s.changePct,
      rsi14: s.rsi14,
      swingTier: classifySwingTier(s),
    }));

    const counts = computeFunnelTierCounts(classifiedRows);
    assert.equal(counts.tier1ReadyCount, 26);
    assert.equal(counts.tier2AccumulationCount, 27, 'Conflicting duplicate T2_0 is quarantined');
    assert.equal(counts.tier3RvolWatchCount, 91);
    assert.equal(counts.tieredWatchlistCount, 144);

    const metrics = computeSequentialFunnelMetrics(classifiedRows);
    assert.equal(metrics.tier1ReadyCount, 26);
    assert.equal(metrics.tier2AccumulationCount, 27, 'Conflicting duplicate T2_0 is quarantined');
    assert.equal(metrics.tier3RvolWatchCount, 91);
    assert.equal(metrics.tieredWatchlistCount, 144);
  });
});

describe('5-session Delivery A/B eligibility', () => {
  it('accepts A_ONLY and A_AND_B but rejects unsupported B_ONLY labels', () => {
    const noStreakMetadata = { series: 'EQ', valid30dCount: 5, maxConsecutiveRolling5dGt60: 1 };
    assert.equal(resolveValidatedDeliveryCategory({
      deliveryCategory: 'A_AND_B', ...noStreakMetadata,
    }), 'A_AND_B');
    assert.equal(resolveValidatedDeliveryCategory({
      deliveryCategory: 'B_ONLY' as never, ...noStreakMetadata,
    }), 'NONE');
    assert.equal(isValidatedDeliveryAB({
      deliveryCategory: 'A_AND_B', ...noStreakMetadata,
    }), true);
    assert.equal(isValidatedDeliveryAB({
      deliveryCategory: 'B_ONLY', ...noStreakMetadata,
    }), false);
    assert.equal(isDeliveryABCategory('B_ONLY'), false, 'B_ONLY cannot pass');
    assert.equal(isValidatedDeliveryAB({
      deliveryCategory: 'A_ONLY', ...noStreakMetadata,
    }), true);
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'B_ONLY', rvol: 1.2, rvolBand: 'LOW' })),
      'NONE',
      'A legacy B_ONLY label cannot qualify a current T1/T2 candidate'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ deliveryCategory: 'B_ONLY' })),
      'TIER_3_RVOL_WATCH',
      'High-RVOL green-candle B_ONLY falls back only to T3 Watch, never T1/T2'
    );
  });

  it('requires a known NSE EQ series before any delivery A/B category enters the funnel', () => {
    assert.equal(resolveValidatedDeliveryCategory({
      deliveryCategory: 'A_ONLY',
    }), 'WAIT_FOR_DATA');
    assert.equal(resolveValidatedDeliveryCategory({
      series: 'EQ',
      deliveryCategory: 'A_ONLY',
    }), 'A_ONLY');
    for (const series of ['SM', 'ST', 'ETF']) {
      assert.equal(
        resolveValidatedDeliveryCategory({ series, deliveryCategory: 'A_AND_B' }),
        'NONE',
        `${series} cannot enter the EQ Delivery A/B funnel`
      );
      const metrics = computeSequentialFunnelMetrics([{
        symbol: `${series}_TEST`,
        series,
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        delivQtyRatio: 1.5,
        rvol: 2,
        rvolBand: 'HIGH',
        changePct: 1.5,
        rsi14: 60,
        swingTier: 'TIER_1_READY',
      }]);
      assert.equal(metrics.funnelStep2FlowCount, 0, `${series} cannot enter sequential delivery flow`);
      assert.equal(metrics.deliveryAorBUnion, 0);
    }
    for (const series of ['BE', 'BZ']) {
      assert.equal(
        resolveValidatedDeliveryCategory({ series, deliveryCategory: 'A_AND_B' }),
        'NONE',
        `${series} cannot enter the EQ Delivery A/B funnel`
      );
      const lowRvolMetrics = computeSequentialFunnelMetrics([{
        symbol: `${series}_LOW_TEST`,
        series,
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        delivQtyRatio: 1.5,
        rvol: 1.1,
        rvolBand: 'LOW',
        changePct: 1.5,
        rsi14: 60,
        swingTier: 'TIER_1_READY',
      }]);
      assert.equal(lowRvolMetrics.funnelStep2FlowCount, 0, `${series} without high RVOL cannot enter flow`);
      assert.equal(lowRvolMetrics.deliveryAorBUnion, 0);
      assert.equal(lowRvolMetrics.tier1ReadyCount, 0);
      assert.equal(lowRvolMetrics.tier2AccumulationCount, 0);

      const highRvolMetrics = computeSequentialFunnelMetrics([{
        symbol: `${series}_T3_TEST`,
        series,
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        delivQtyRatio: 1.5,
        rvol: 2,
        rvolBand: 'HIGH',
        changePct: 1.5,
        rsi14: 60,
        swingTier: 'TIER_1_READY',
      }]);
      assert.equal(highRvolMetrics.deliveryAorBUnion, 0, `${series} T2T never enters Delivery A/B union`);
      assert.equal(highRvolMetrics.tier1ReadyCount, 0);
      assert.equal(highRvolMetrics.tier2AccumulationCount, 0);
      assert.equal(highRvolMetrics.tier3RvolWatchCount, 1);
    }
    const missingSeriesMetrics = computeSequentialFunnelMetrics([{
      symbol: 'NO_SERIES',
      deliveryCategory: 'A_AND_B',
      liquidityPass: true,
      liquidityTier: 'STRONG',
      avgTurnover20DCr: 12,
      aboveEma44: true,
      delivQtyRatio: 1.5,
      rvol: 2,
      rvolBand: 'HIGH',
      changePct: 1.5,
      rsi14: 60,
      swingTier: 'TIER_1_READY',
    }]);
    assert.equal(missingSeriesMetrics.funnelStep2FlowCount, 0);
    assert.equal(missingSeriesMetrics.deliveryAorBUnion, 0);
  });

  it('does not require five rolling windows or a 30-session diagnostic count for T1/T2', () => {
    const candidate = baseT1Candidate({
      deliveryCategory: 'A_AND_B',
      maxConsecutiveRolling5dGt60: 1,
      valid30dCount: undefined,
    });
    assert.equal(resolveValidatedDeliveryCategory(candidate), 'A_AND_B');
    assert.equal(isValidatedDeliveryAB(candidate), true);
    assert.equal(classifySwingTier(candidate), 'TIER_1_READY');

    const bOnlyCandidate = baseT1Candidate({
      deliveryCategory: 'B_ONLY',
      rvol: 1.2,
      rvolBand: 'LOW',
      maxConsecutiveRolling5dGt60: 0,
      valid30dCount: undefined,
    });
    assert.equal(classifySwingTier(bOnlyCandidate), 'NONE');
  });

  it('qualifies A_ONLY for T1/T2 and preserves strict T3 fallback for non-qualified delivery', () => {
    assert.equal(resolveValidatedDeliveryCategory({
      series: 'EQ',
      deliveryCategory: 'A_ONLY',
      valid30dCount: 10,
      maxConsecutiveRolling5dGt60: 5,
    }), 'A_ONLY');

    const rejectedToT3 = baseT1Candidate({
      deliveryCategory: 'A_ONLY',
      rvol: 1.9,
      rvolBand: 'HIGH',
      changePct: 2.1,
    });
    assert.equal(classifySwingTier(rejectedToT3), 'TIER_1_READY');

    const noDelivery = baseT1Candidate({
      deliveryCategory: 'NONE', rvol: 1.9, rvolBand: 'HIGH', changePct: 2.1,
    });
    assert.equal(classifySwingTier(noDelivery), 'TIER_3_RVOL_WATCH');
  });
});


describe('Fail-closed tier count reconciliation', () => {
  it('fails closed when duplicate symbols carry conflicting tier evidence', () => {
    const conflictingRows: SequentialFunnelRowInput[] = [
      {
        symbol: 'DUPLICATE_CONFLICT',
        series: 'EQ',
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        delivQtyRatio: 1.4,
        rvol: 1.8,
        rvolBand: 'HIGH',
        changePct: 1.2,
        rsi14: 60,
        swingTier: 'TIER_1_READY',
      },
      {
        symbol: 'DUPLICATE_CONFLICT',
        series: 'EQ',
        deliveryCategory: 'NONE',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: false,
        delivQtyRatio: 0.8,
        rvol: 1.1,
        rvolBand: 'LOW',
        changePct: -0.5,
        rsi14: 40,
        swingTier: 'NONE',
      },
    ];

    const counts = computeFunnelTierCounts(conflictingRows);
    assert.equal(counts.universeMainboard, 1);
    assert.equal(counts.tieredWatchlistCount, 0);
    assert.equal(counts.noneCount, 1);

    const metrics = computeSequentialFunnelMetrics(conflictingRows);
    assert.equal(metrics.universeMainboard, 1);
    assert.equal(metrics.funnelStep2FlowCount, 0);
    assert.equal(metrics.sequentialTieredCount, 0);
    assert.equal(metrics.tieredWatchlistCount, 0);
  });

  it('does not use cached tier labels or bands when numeric delivery/RVOL evidence is missing', () => {
    assert.equal(
      isDelivQtyExpanding({ delivQtyRatio: undefined, swingTier: 'TIER_2_ACCUMULATION' }),
      false,
      'A cached T2 label cannot substitute for the numeric delivery-quantity ratio'
    );

    const rows: SequentialFunnelRowInput[] = [
      {
        symbol: 'STALE_HIGH_BAND',
        series: 'EQ',
        deliveryCategory: 'NONE',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        rvol: null,
        rvolBand: 'HIGH',
        changePct: 1.2,
        swingTier: 'TIER_3_RVOL_WATCH',
      },
      {
        symbol: 'VALID_T2_WAIT_RVOL',
        series: 'EQ',
        deliveryCategory: 'A_AND_B',
        valid30dSessions: 5,
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        delivQtyRatio: 1.3,
        rvol: null,
        rvolBand: 'HIGH',
        changePct: 0.2,
        swingTier: 'TIER_2_ACCUMULATION',
      },
    ];
    const metrics = computeSequentialFunnelMetrics(rows);
    assert.equal(metrics.funnelStep2FlowCount, 1, 'Only the validated Delivery A/B row may enter Step 2');
    assert.equal(metrics.funnelStep4TriggerCount, 1, 'The T2 row enters Step 4 through explicit delivery expansion');
    assert.equal(metrics.tier3RvolWatchCount, 0, 'A cached HIGH band with null numeric RVOL cannot create T3');
    assert.equal(metrics.tier2AccumulationCount, 1);
    assert.equal(metrics.rvolHighInLiquidUnion, 0);
    assert.equal(metrics.rvolWaitInLiquidUnion, 1);
  });

  it('excludes legacy B_ONLY from current delivery funnel counts', () => {
    const metrics = computeSequentialFunnelMetrics([{
      symbol: 'LEGACY_B_ONLY',
      series: 'EQ',
      deliveryCategory: 'B_ONLY',
      rvolBand: 'LOW',
      liquidityPass: true,
      liquidityTier: 'STRONG',
      avgTurnover20DCr: 12,
      aboveEma44: true,
      delivQtyRatio: 1.3,
      rvol: 1.1,
      changePct: 0.5,
      rsi14: 55,
      swingTier: 'TIER_2_ACCUMULATION',
    }]);

    assert.equal(metrics.deliveryAorBUnion, 0);
    assert.equal(metrics.deliveryBOnly, 0);
    assert.equal(metrics.funnelStep2FlowCount, 0);
    assert.equal(metrics.tier2AccumulationCount, 0);
    assert.equal(metrics.tieredWatchlistCount, 0);
  });

  it('recomputes cached tier labels from explicit data and demotes incomplete T1/T2 to NONE or T3', () => {
    const rows: SequentialFunnelRowInput[] = [
      {
        symbol: 'STALE_T1',
        series: 'EQ',
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        rvolBand: 'HIGH',
        swingTier: 'TIER_1_READY',
      },
      {
        symbol: 'STALE_T2',
        series: 'EQ',
        deliveryCategory: 'A_AND_B',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        aboveEma44: true,
        rvolBand: 'LOW',
        swingTier: 'TIER_2_ACCUMULATION',
      },
      {
        symbol: 'VERIFIED_T3',
        series: 'EQ',
        deliveryCategory: 'WAIT_FOR_DATA',
        liquidityPass: true,
        liquidityTier: 'STRONG',
        avgTurnover20DCr: 12,
        rvol: 1.8,
        rvolBand: 'HIGH',
        changePct: 1.2,
        swingTier: 'TIER_1_READY',
      },
    ];

    const counts = computeFunnelTierCounts(rows);
    assert.equal(counts.tier1ReadyCount, 0);
    assert.equal(counts.tier2AccumulationCount, 0);
    assert.equal(counts.tier3RvolWatchCount, 1);
    assert.equal(counts.noneCount, 2);
  });
});


describe('Mainboard series gate', () => {
  it('rejects SME, ETF, unknown and conflicting series; permits BE/BZ only as T3 watch', () => {
    assert.equal(classifySwingTier(baseT1Candidate({ series: 'SM' })), 'NONE');
    assert.equal(classifySwingTier(baseT1Candidate({ series: 'ST' })), 'NONE');
    assert.equal(classifySwingTier(baseT1Candidate({ series: 'ETF' })), 'NONE');
    assert.equal(classifySwingTier(baseT1Candidate({ series: 'UNKNOWN' })), 'NONE');
    assert.equal(classifySwingTier(baseT1Candidate({ series: 'EQ', isT2tSeries: true })), 'NONE');

    assert.equal(
      classifySwingTier(baseT1Candidate({ series: 'BE', deliveryCategory: 'A_AND_B' })),
      'TIER_3_RVOL_WATCH'
    );
    assert.equal(
      classifySwingTier(baseT1Candidate({ series: 'BZ', deliveryCategory: 'A_AND_B' })),
      'TIER_3_RVOL_WATCH'
    );
  });
});


describe('Tier identity validation', () => {
  it('routes missing or blank symbols to NONE and excludes them from sequential flow', () => {
    const missingIdentity = { ...baseT1Candidate(), symbol: '   ' };
    const buckets = partitionFunnelTiers([missingIdentity]);
    assert.equal(buckets.tier1.length, 0);
    assert.equal(buckets.tier2.length, 0);
    assert.equal(buckets.tier3.length, 0);
    assert.equal(buckets.none.length, 1);

    const counts = computeFunnelTierCounts([{
      ...missingIdentity,
      swingTier: 'TIER_1_READY',
    }]);
    assert.equal(counts.tieredWatchlistCount, 0);
    assert.equal(counts.noneCount, 1);

    const metrics = computeSequentialFunnelMetrics([{
      ...missingIdentity,
      liquidityTier: 'STRONG',
      swingTier: 'TIER_1_READY',
    } as SequentialFunnelRowInput]);
    assert.equal(metrics.universeMainboard, 1);
    assert.equal(metrics.funnelStep2FlowCount, 0);
    assert.equal(metrics.sequentialTieredCount, 0);
  });
});

describe('5-session tier evidence', () => {
  it('rejects stale B_ONLY and requires EMA44 even if EMA21 passes', () => {
    const row = {...baseT1Candidate({deliveryCategory:'A_ONLY', valid30dCount:30, dailyGt60Count:6}), aboveEma21:false};
    assert.equal(classifySwingTier(row), 'TIER_1_READY');
    assert.equal(classifySwingTier({...row, rvol:1.5}), 'TIER_2_ACCUMULATION');
    const below = {...row, aboveEma21:true, aboveEma44:false};
    assert.equal(classifySwingTier(below), 'TIER_3_RVOL_WATCH');
    assert.equal(classifySwingTier({...below, aboveEma44:null, rvol:1}), 'NONE');
    const metrics = computeSequentialFunnelMetrics([{...row, deliveryCategory:'B_ONLY', symbol:'STALEB', liquidityPass:true, liquidityTier:'STRONG', rvolBand:'HIGH', swingTier:'NONE'}]);
    assert.equal(metrics.deliveryBOnly, 0);
    assert.equal(metrics.deliveryAorBUnion, 0);
    assert.equal(metrics.tier1ReadyCount, 0);
  });
});
