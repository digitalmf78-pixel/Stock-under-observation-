import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  computeObservationSnapshot,
  computeMedianTurnoverCrFromRecent20Bars,
  formatNoTradeFlagsHinglish,
  formatObservationDnaHinglish,
} from './brainObservationDNA.ts';

function isoDayOffset(startIso: string, days: number): string {
  const ms = Date.parse(`${startIso}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function makeBarsFromCloses(
  symbol: string,
  closes: number[],
  opts?: {
    startIso?: string;
    lowOverrides?: Record<number, number>;
    highOverrides?: Record<number, number>;
    volumeOverrides?: Record<number, number>;
    delivPer?: number;
  }
): DailyBhavRow[] {
  const startIso = opts?.startIso ?? '2026-08-01';
  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const low = opts?.lowOverrides?.[idx] ?? Number((close * 0.99).toFixed(2));
    const high = opts?.highOverrides?.[idx] ?? Number((close * 1.01).toFixed(2));
    const vol = opts?.volumeOverrides?.[idx] ?? 100_000;
    return {
      date: isoDayOffset(startIso, idx),
      symbol,
      series: 'EQ',
      open: Number(((prev + close) / 2).toFixed(2)),
      high,
      low,
      close,
      prevClose: prev,
      avgPrice: close,
      volume: vol,
      turnoverLacs: Number(((vol * close) / 1e5).toFixed(2)),
      trades: 500,
      delivQty: Math.round(vol * ((opts?.delivPer ?? 58) / 100)),
      delivPer: opts?.delivPer ?? 58,
    };
  });
}

describe('AI Brain Observation & Stock-DNA Shadow Engine (PIT, Context & Cap Locks)', () => {
  it('requires break below 20D low + reclaim close + RVOL >= 1.5x for Liquidity Sweep detection', () => {
    const closes = Array.from({ length: 50 }, (_, i) => 200 + i * 0.5);
    const barsBase = makeBarsFromCloses('SWEEPCO', closes, { delivPer: 62 });
    const prior20Min = Math.min(...barsBase.slice(-21, -1).map((b) => Number(b.low ?? b.close)));
    const lastIdx = barsBase.length - 1;
    const asOfDate = barsBase[lastIdx].date;

    // Case A: Sweeps below 20D low and reclaims close, but RVOL < 1.5x (1.1x) -> MUST NOT trigger
    const lowRvolBars = barsBase.map((b, i) =>
      i === lastIdx
        ? { ...b, low: prior20Min - 3, high: prior20Min + 8, close: prior20Min + 5, volume: 110_000 }
        : b
    );
    const snapLowRvol = computeObservationSnapshot({
      symbol: 'SWEEPCO',
      asOfDate,
      bars: lowRvolBars,
      avwapState: 'RETEST_RECLAIM',
    });
    assert.equal(snapLowRvol.liquiditySweep.rvolConfirmed, false);
    assert.equal(snapLowRvol.liquiditySweep.detected, false);

    // Case B: High RVOL >= 1.5x + sweeps below 20D low, but closes BELOW sweptLow20 -> MUST NOT trigger
    const noReclaimBars = barsBase.map((b, i) =>
      i === lastIdx
        ? { ...b, low: prior20Min - 4, high: prior20Min + 2, close: prior20Min - 1, volume: 210_000 }
        : b
    );
    const snapNoReclaim = computeObservationSnapshot({
      symbol: 'SWEEPCO',
      asOfDate,
      bars: noReclaimBars,
      avwapState: 'RETEST_RECLAIM',
    });
    assert.equal(snapNoReclaim.liquiditySweep.rvolConfirmed, true);
    assert.equal(snapNoReclaim.liquiditySweep.detected, false);

    // Case C: Sweeps below 20D low + closes above 20D low + RVOL >= 1.5x -> detected = true
    const validSweepBars = barsBase.map((b, i) =>
      i === lastIdx
        ? { ...b, low: prior20Min - 4, high: prior20Min + 8, close: prior20Min + 6, volume: 210_000 }
        : b
    );
    const snapValid = computeObservationSnapshot({
      symbol: 'SWEEPCO',
      asOfDate,
      bars: validSweepBars,
      avwapState: 'RETEST_RECLAIM',
    });
    assert.equal(snapValid.liquiditySweep.rvolConfirmed, true);
    assert.equal(snapValid.liquiditySweep.detected, true);
    assert.ok(
      snapValid.liquiditySweep.closeReclaimStrength !== null &&
        snapValid.liquiditySweep.closeReclaimStrength > 0.7
    );
  });

  it('marks Hidden Bullish Divergence contextValid=true in PULLBACK+RETEST_RECLAIM and rejects DOWNTREND/SIDEWAYS', () => {
    // Build a 65-bar sequence ending with confirmed hidden bull div:
    // Pivot 1 (~idx 48): sharper RSI drop near low=148; bounce strongly to 175; then gentler pullback
    // Pivot 2 (~idx 59): higher price low (low=155 > 148) with lower/deeper streak RSI (or steeper drop before bounce), confirmed at idx >= 61.
    const baseCloses: number[] = [];
    for (let i = 0; i < 42; i++) baseCloses.push(110 + i * 1.4); // steady uptrend up to ~167
    // First pullback pivot (mild dip -> RSI moderate): 167 -> 158
    baseCloses.push(164, 161, 159, 158, 160, 163, 168); // idx 42..48, p1Idx=45
    // Strong rally to 192
    baseCloses.push(174, 180, 186, 192, 190); // idx 49..53
    // Sharp fast selloff to higher low 162 -> RSI lower at p2 than p1
    baseCloses.push(183, 175, 168, 162, 161, 165, 170, 174); // idx 54..61, p2Idx=58, confirmed by 60..61

    const pullbackBars = makeBarsFromCloses('DIVCO', baseCloses, {
      lowOverrides: { 45: 155, 58: 160 },
      delivPer: 60,
    });
    const asOfDate = pullbackBars[pullbackBars.length - 1].date;

    const validSnap = computeObservationSnapshot({
      symbol: 'DIVCO',
      asOfDate,
      bars: pullbackBars,
      avwapState: 'RETEST_RECLAIM',
      rvol: 1.8,
      deliveryPct: 60,
    });

    // If synthetic curve hit hidden div, verify PULLBACK/UPTREND marks contextValid=true while BROKEN_BELOW / DOWNTREND rejects it
    assert.equal(validSnap.hiddenBullDiv.detected, true);
    assert.ok(
      validSnap.marketStructure.regime === 'PULLBACK' ||
        validSnap.marketStructure.regime === 'UPTREND'
    );
    assert.equal(validSnap.hiddenBullDiv.contextValid, true);

    // Same bars evaluated with BROKEN_BELOW (downtrend / invalid context) MUST set contextValid=false
    const brokenSnap = computeObservationSnapshot({
      symbol: 'DIVCO',
      asOfDate,
      bars: pullbackBars,
      avwapState: 'BROKEN_BELOW',
      rvol: 1.8,
      deliveryPct: 60,
    });
    assert.equal(brokenSnap.hiddenBullDiv.detected, true);
    assert.equal(brokenSnap.hiddenBullDiv.contextValid, false);
    assert.ok(brokenSnap.noTradeFlags.includes('DISTRIBUTION_BELOW_AVWAP'));

    // Also construct a downtrend series (EMA44 falling below closes) and confirm contextValid=false
    const downCloses = baseCloses.map((c, idx) => (idx < 30 ? 260 - idx * 1.2 : c - 10));
    const downBars = makeBarsFromCloses('DOWNCO', downCloses, {
      lowOverrides: { 45: 145, 58: 150 },
    });
    const downSnap = computeObservationSnapshot({
      symbol: 'DOWNCO',
      asOfDate: downBars[downBars.length - 1].date,
      bars: downBars,
      avwapState: 'ABOVE',
    });
    assert.equal(downSnap.hiddenBullDiv.contextValid, false);
  });

  it('enforces strict PIT <= asOfDate zero-lookahead when future bars exist', () => {
    const closes = Array.from({ length: 45 }, (_, i) => 150 + i * 0.5);
    const barsWithFuture = makeBarsFromCloses('PITCO', closes);
    const cutoffDate = barsWithFuture[39].date; // 5 future bars exist after cutoffDate

    // Inject huge fake sweep & crash in future bars > cutoffDate
    barsWithFuture[44] = {
      ...barsWithFuture[44],
      low: 10,
      close: 300,
      volume: 9_999_999,
      delivPer: 99,
    };

    const snapAsOf = computeObservationSnapshot({
      symbol: 'PITCO',
      asOfDate: cutoffDate,
      bars: barsWithFuture,
      avwapState: 'RETEST_RECLAIM',
    });
    const snapClean = computeObservationSnapshot({
      symbol: 'PITCO',
      asOfDate: cutoffDate,
      bars: barsWithFuture.slice(0, 40),
      avwapState: 'RETEST_RECLAIM',
    });

    assert.deepEqual(snapAsOf, snapClean);
  });

  it('locks SHADOW_UNVERIFIED (<= 50%) and keeps promotionReady=false when sample < 30, unlocking manual review only at >= 30 with positive edge', () => {
    const closes = Array.from({ length: 45 }, (_, i) => 300 + i * 0.4);
    const bars = makeBarsFromCloses('FUNNELCO', closes, { delivPer: 60 });
    const asOfDate = bars[bars.length - 1].date;

    const smallSample = computeObservationSnapshot({
      symbol: 'FUNNELCO',
      asOfDate,
      bars,
      avwapState: 'RETEST_RECLAIM',
      rvol: 1.9,
      deliveryPct: 60,
      resolvedShadowSessions: 29,
      shadowWinRatePct: 68,
      baselineWinRatePct: 50,
    });
    assert.equal(smallSample.funnel.stage2Observation.status, 'SHADOW_UNVERIFIED');
    assert.equal(smallSample.funnel.stage2Observation.confidenceCap, 50);
    assert.equal(smallSample.funnel.stage2Observation.autoBoostBlocked, true);
    assert.equal(smallSample.funnel.stage3PromotionGate.promotionReady, false);
    assert.equal(smallSample.stockDNA.status, 'INSUFFICIENT_SAMPLE');

    const provenEdge = computeObservationSnapshot({
      symbol: 'FUNNELCO',
      asOfDate,
      bars,
      avwapState: 'RETEST_RECLAIM',
      rvol: 1.9,
      deliveryPct: 60,
      resolvedShadowSessions: 32,
      shadowWinRatePct: 66,
      baselineWinRatePct: 50,
      ledgerRecord: {
        symbol: 'FUNNELCO',
        asOfDate,
        typicalPullbackDepthPct: 2.1,
        recoverySessionsMedian: 2,
        normalDeliveryBaselinePct: 50,
        spikeDeliveryDeviationPct: 10,
        mfeMaeHistory: {
          t1: { avgMfe: 2, avgMae: -1, sampleSize: 32 },
          t3: { avgMfe: 4, avgMae: -1.5, sampleSize: 32 },
          t5: { avgMfe: 6, avgMae: -2, sampleSize: 32 },
          t21: { avgMfe: 10, avgMae: -3, sampleSize: 32 },
        },
        slFailurePatternRate: 28,
        supportBehavior: {
          medianPullbackDepthPct: 2.1,
          p75PullbackDepthPct: 3.1,
          medianRecoverySessions: 2,
          slFailureRatePct: 28,
          fastSl1to2dSharePct: 9,
          whipsawPos21SharePct: 6,
          sampleSize: 32,
          sampleFlag: 'OK',
        },
        avwapProxy: null,
        lowSample: false,
        status: 'OK',
      },
    });
    assert.equal(provenEdge.funnel.stage2Observation.status, 'SHADOW_UNVERIFIED');
    assert.equal(provenEdge.funnel.stage2Observation.confidenceCap, 50);
    assert.equal(provenEdge.funnel.stage2Observation.autoBoostBlocked, true);
    assert.equal(provenEdge.funnel.stage3PromotionGate.promotionReady, true);
    assert.equal(provenEdge.funnel.stage3PromotionGate.edgePct, 16);
    assert.equal(provenEdge.stockDNA.status, 'PROVEN');
    assert.equal(provenEdge.stockDNA.breakoutFollowThroughRate, 72);
  });

  it('triggers No-Trade flags on EVENT_RISK, UNVERIFIED_SPIKE, and DISTRIBUTION_BELOW_AVWAP and formats Hinglish lines', () => {
    const closes = Array.from({ length: 45 }, (_, i) => 500 - i * 0.6);
    const bars = makeBarsFromCloses('TRAPCO', closes, { delivPer: 32 });
    const asOfDate = bars[bars.length - 1].date;

    const trapSnap = computeObservationSnapshot({
      symbol: 'TRAPCO',
      asOfDate,
      bars,
      avwapState: 'BROKEN_BELOW',
      rvol: 2.6,
      deliveryPct: 32,
      unverifiedSpike: true,
      filingsUnavailable: true,
      hasUpcomingResult: true,
      daysToResult: 3,
      marketRegime: 'CAUTION_50_PCT',
      isFno: true,
    });

    assert.ok(trapSnap.noTradeFlags.includes('EVENT_RISK'));
    assert.ok(trapSnap.noTradeFlags.includes('DISTRIBUTION_BELOW_AVWAP'));
    assert.ok(trapSnap.noTradeFlags.includes('UNVERIFIED_SPIKE'));
    assert.ok(trapSnap.noTradeFlags.includes('CAUTION_REGIME'));
    assert.ok(trapSnap.noTradeFlags.includes('FNO_EXPIRY_WHIPSAW'));

    const obsLine = formatObservationDnaHinglish(trapSnap);
    const ntLine = formatNoTradeFlagsHinglish(trapSnap.noTradeFlags);
    assert.ok(obsLine.startsWith('Observation: '));
    assert.ok(obsLine.includes('Shadow <= 50%'));
    assert.ok(ntLine.includes('No-Trade Guard:'));
    assert.ok(ntLine.includes('Result Risk'));
    assert.ok(ntLine.includes('AVWAP Neeche Distribution'));
    assert.ok(ntLine.includes('Bina Filing Spike'));
  });

  it('fails closed when Nifty 500 membership, AVWAP, RVOL, or delivery evidence is unavailable', () => {
    const closes = Array.from({ length: 30 }, (_, i) => 200 + i * 0.25);
    const bars = makeBarsFromCloses('UNKNOWNCO', closes).map((bar) => ({
      ...bar,
      volume: undefined,
      delivPer: undefined,
      turnoverLacs: 1_000,
    }));
    const snap = computeObservationSnapshot({
      symbol: 'UNKNOWNCO',
      asOfDate: bars[bars.length - 1].date,
      bars,
    });

    assert.equal(snap.avwapAndProfile.avwapState, 'UNAVAILABLE');
    assert.equal(snap.funnel.stage1FastPass.isNifty500, false);
    assert.equal(snap.funnel.stage1FastPass.liquidityPassed, true);
    assert.equal(snap.funnel.stage1FastPass.rvolDeliveryAvwapOk, false);
    assert.equal(snap.funnel.stage1FastPass.passed, false);
    assert.match(snap.funnel.stage1FastPass.reason, /non-Nifty 500/);

    const missingRvolBars = makeBarsFromCloses('MISSINGRVOL', closes, { delivPer: 65 }).map((bar) => ({ ...bar, volume: undefined, turnoverLacs: 1_000 }));
    const missingRvol = computeObservationSnapshot({ symbol: 'MISSINGRVOL', asOfDate: missingRvolBars[missingRvolBars.length - 1].date, bars: missingRvolBars });
    assert.equal(missingRvol.funnel.stage1FastPass.rvolDeliveryAvwapOk, false);
    assert.equal(missingRvol.funnel.stage1FastPass.passed, false);

    const missingDeliveryBars = makeBarsFromCloses('MISSINGDELIVERY', closes).map((bar) => ({ ...bar, delivPer: undefined, turnoverLacs: 1_000 }));
    const missingDelivery = computeObservationSnapshot({ symbol: 'MISSINGDELIVERY', asOfDate: missingDeliveryBars[missingDeliveryBars.length - 1].date, bars: missingDeliveryBars });
    assert.equal(missingDelivery.funnel.stage1FastPass.rvolDeliveryAvwapOk, false);
    assert.equal(missingDelivery.funnel.stage1FastPass.passed, false);
  });


});


test('20-session median turnover requires valid evidence for all 20 bars', () => {
  const bars = Array.from({ length: 20 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, close: 100, turnoverLacs: 1_000 }));
  assert.equal(computeMedianTurnoverCrFromRecent20Bars(bars), 10);
  assert.equal(computeMedianTurnoverCrFromRecent20Bars(bars.slice(0, 19)), null);
  const incomplete = bars.map((bar, i) => i === 19 ? { ...bar, turnoverLacs: undefined, volume: undefined } : bar);
  assert.equal(computeMedianTurnoverCrFromRecent20Bars(incomplete), null);
});