import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  detectAndAdjustYahooBhavcopyBars,
  detectUnadjustedDiscontinuityQuarantine,
  inspectIntraSeriesSplitSeams,
} from './corporateActionSeam.ts';
import { computeStockBehaviorLedgerRecord } from './stockBehaviorLedger.ts';
import { detectSpikeCasesForSymbol } from './spikeCasebook.ts';
import { evaluateBacktestDeliveryTimeline, runDeliveryBacktestSimulation } from './backtester.ts';

function makeSessions(count: number, startIso = '2026-06-01'): string[] {
  const out: string[] = [];
  let ms = Date.parse(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const dt = new Date(ms);
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) {
      out.push(dt.toISOString().slice(0, 10));
    }
    ms += 86_400_000;
  }
  return out;
}

describe('Corporate-action split/bonus seam detection & normalization', () => {
  it('normalizes an intra-Bhavcopy 5:1 split ex-date onto the latest share basis without fake crashes', () => {
    const sessions = makeSessions(25);
    const bhavHistory: DailyBhavRow[] = sessions.map((date, idx) => {
      if (idx < 20) {
        // Pre-split prices (~500) and pre-split volume (100,000)
        return {
          symbol: 'SPLIT5X',
          date,
          series: 'EQ',
          prevClose: 500,
          open: 500,
          high: 505,
          low: 495,
          close: 500,
          avgPrice: 500,
          volume: 100_000,
          turnoverLacs: 500,
          trades: 1000,
          delivQty: 70_000,
          delivPer: 70,
        };
      }
      // 5:1 split ex-date on idx=20: NSE Bhavcopy sets prevClose=100 (500/5) and post-split volume 5x
      return {
        symbol: 'SPLIT5X',
        date,
        series: 'EQ',
        prevClose: idx === 20 ? 100 : 100,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        avgPrice: 100,
        volume: 500_000,
        turnoverLacs: 500,
        trades: 2500,
        delivQty: 350_000,
        delivPer: 70,
      };
    });

    // Yahoo already retroactively split-adjusted all bars prior to Bhavcopy start (indices 0..19)
    const yahooBars = sessions.slice(0, 10).map((date) => ({
      date,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 500_000,
    }));

    const { bars, seamMeta } = detectAndAdjustYahooBhavcopyBars({
      bhavHistory,
      yahooBars,
      verifiedCorporateActions: [
        {
          date: sessions[20],
          actionType: 'SPLIT',
          factor: 5,
          source: 'NSE Filing',
        },
      ],
    });

    assert.equal(bars.length, 25);
    assert.equal(seamMeta.adjustedCount, 1);
    assert.equal(seamMeta.hasUnadjustedSeamWarning, false);
    assert.equal(seamMeta.seams[0].kind, 'BHAVCOPY_EX_DATE');
    assert.equal(seamMeta.seams[0].date, sessions[20]);
    assert.equal(seamMeta.seams[0].impliedFactor, 5);
    assert.ok(seamMeta.summaryNote?.includes('Normalized 1 verified corporate-action'));

    // Every bar across the seam must share post-split ~100 close & ~500k volume (no 500 -> 100 cliff)
    for (const b of bars) {
      assert.ok(Math.abs(b.close - 100) < 0.01, `Expected ~100 on ${b.date}, got ${b.close}`);
      assert.equal(b.volume, 500_000);
    }
  });

  it('calibrates Yahoo/Bhavcopy overlap scale mismatch after a 1:1 bonus (2x factor) when Yahoo cache is stale', () => {
    const sessions = makeSessions(20);
    // Suppose stale Yahoo has pre-bonus ~200 on sessions 0..14, while Bhavcopy has post-bonus ~100 on sessions 10..19
    const yahooBars = sessions.slice(0, 15).map((date) => ({
      date,
      open: 200,
      high: 202,
      low: 198,
      close: 200,
      volume: 250_000,
    }));

    const bhavHistory: DailyBhavRow[] = sessions.slice(10).map((date) => ({
      symbol: 'BONUS2X',
      date,
      series: 'EQ',
      prevClose: 100,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      avgPrice: 100,
      volume: 500_000,
      turnoverLacs: 500,
      trades: 1500,
      delivQty: 350_000,
      delivPer: 70,
    }));

    const { bars, seamMeta } = detectAndAdjustYahooBhavcopyBars({
      bhavHistory,
      yahooBars,
    });

    assert.equal(bars.length, 20);
    assert.equal(seamMeta.overlapSampleCount, 5);
    assert.equal(seamMeta.overlapScaleFactorApplied, 0.5);
    assert.equal(seamMeta.adjustedCount, 1);
    assert.equal(seamMeta.hasUnadjustedSeamWarning, false);
    // Older Yahoo-only bars 0..9 scaled cleanly to 100 (not spliced 200 -> 100)
    assert.equal(bars[0].close, 100);
    assert.equal(bars[0].volume, 500_000);
    assert.equal(bars[19].close, 100);
  });

  it('flags non-canonical ambiguous source transitions with an unadjusted seam warning rather than silently splicing', () => {
    const sessions = makeSessions(10);
    const yahooBars = sessions.slice(0, 5).map((date) => ({
      date,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 100_000,
    }));
    const bhavHistory: DailyBhavRow[] = sessions.slice(5).map((date) => ({
      symbol: 'WEIRDGAP',
      date,
      series: 'EQ',
      prevClose: 223, // 2.23x non-canonical jump at Yahoo->Bhavcopy seam
      open: 223,
      high: 225,
      low: 220,
      close: 223,
      avgPrice: 223,
      volume: 100_000,
      turnoverLacs: 223,
      trades: 500,
      delivQty: 70_000,
      delivPer: 70,
    }));

    const { seamMeta } = detectAndAdjustYahooBhavcopyBars({
      bhavHistory,
      yahooBars,
    });

    assert.equal(seamMeta.seamCount, 1);
    assert.equal(seamMeta.adjustedCount, 0);
    assert.equal(seamMeta.hasUnadjustedSeamWarning, true);
    assert.equal(seamMeta.seams[0].adjusted, false);
    assert.ok(seamMeta.summaryNote?.includes('Unverified price discontinuity'));
  });

  it('inspects standalone 3Y OHLCV arrays for intra-series split discontinuities', () => {
    const sessions = makeSessions(6);
    const bars = sessions.map((date, idx) => ({
      date,
      open: idx < 3 ? 500 : 100,
      high: idx < 3 ? 505 : 102,
      low: idx < 3 ? 495 : 98,
      close: idx < 3 ? 500 : 100,
      volume: 100_000,
    }));
    const meta = inspectIntraSeriesSplitSeams(bars);
    assert.equal(meta.seamCount, 1);
    assert.equal(meta.hasUnadjustedSeamWarning, true);
    assert.equal(meta.seams[0].kind, 'INTRA_SERIES_DISCONTINUITY');
    assert.equal(meta.seams[0].canonicalFactor, 5);
  });

  it('prevents fake cross-seam breakouts in evaluateBacktestDeliveryTimeline when Yahoo adjusted meets pre-split Bhavcopy', () => {
    const sessions = makeSessions(30);
    // Yahoo has split-adjusted ~100 for sessions 0..24; Bhavcopy covers sessions 15..29 with ex-date 5:1 split on session 25
    const yahooBars = sessions.slice(0, 25).map((date) => ({
      date,
      open: 99,
      high: 101,
      low: 98,
      close: 100,
      volume: 500_000,
    }));
    const bhavHistory: DailyBhavRow[] = sessions.slice(15).map((date, localIdx) => {
      const idx = localIdx + 15;
      const isPostSplit = idx >= 25;
      const px = isPostSplit ? 100 : 500;
      const vol = isPostSplit ? 500_000 : 100_000;
      return {
        symbol: 'SEAMSAFE',
        date,
        series: 'EQ',
        prevClose: px,
        open: px,
        high: px * 1.01,
        low: px * 0.99,
        close: px,
        avgPrice: px,
        volume: vol,
        turnoverLacs: 500,
        trades: 1000,
        delivQty: Math.round(vol * 0.7),
        delivPer: 70,
      };
    });

    const evaluated = evaluateBacktestDeliveryTimeline({
      bhavHistory,
      yahooBars,
      marketSessionDates: sessions,
      isIpo: false,
      verifiedCorporateActions: [
        {
          date: sessions[25],
          actionType: 'SPLIT',
          factor: 5,
          source: 'NSE Filing',
        },
      ],
    });

    assert.equal(evaluated.seamMeta.adjustedCount, 1);
    assert.equal(evaluated.seamMeta.hasUnadjustedSeamWarning, false);
    // Without normalization, bars[15] would jump from 100 (Yahoo) -> 500 (Bhavcopy), creating a 5x fake prior20High!
    for (const bar of evaluated.bars) {
      assert.ok(bar.close >= 98 && bar.close <= 102, `Unexpected unadjusted close ${bar.close} on ${bar.date}`);
      if (bar.prior20High !== null) {
        assert.ok(bar.prior20High <= 102, `Fake prior20High spike detected: ${bar.prior20High}`);
      }
    }
  });

  it('Phase 2: applies historical adjustment ONLY when verified corporate-action evidence exists with complete audit record', () => {
    const sessions = makeSessions(10);
    const bars = sessions.map((date, idx) => ({
      date,
      open: idx < 5 ? 500 : 100,
      high: idx < 5 ? 505 : 102,
      low: idx < 5 ? 495 : 98,
      close: idx < 5 ? 500 : 100,
      volume: 100_000,
    }));
    const verifiedCorporateActions = [
      {
        date: sessions[5],
        actionType: 'SPLIT' as const,
        factor: 5,
        source: 'NSE Official Announcement / Filing',
      },
    ];
    const meta = inspectIntraSeriesSplitSeams(bars, verifiedCorporateActions);
    assert.equal(meta.seamCount, 1);
    assert.equal(meta.adjustedCount, 1);
    assert.equal(meta.seams[0].verificationStatus, 'VERIFIED');
    assert.equal(meta.seams[0].actionType, 'SPLIT');
    assert.equal(meta.seams[0].impliedFactor, 5);
    assert.equal(meta.seams[0].source, 'NSE Official Announcement / Filing');
    assert.equal(meta.seams[0].adjusted, true);
  });

  it('Phase 2: preserves normal price gap without corporate action without misclassification', () => {
    const sessions = makeSessions(10);
    const bars = sessions.map((date, idx) => ({
      date,
      open: idx < 5 ? 115 : 100,
      high: idx < 5 ? 118 : 102,
      low: idx < 5 ? 112 : 98,
      close: idx < 5 ? 115 : 100,
      volume: 100_000,
    }));
    const meta = inspectIntraSeriesSplitSeams(bars);
    assert.equal(meta.seamCount, 0);
    assert.equal(meta.adjustedCount, 0);
    assert.equal(meta.hasUnadjustedSeamWarning, false);
  });

  it('Phase 2: flags unverified price discontinuity without verified proof and preserves raw OHLCV', () => {
    const sessions = makeSessions(10);
    const bars = sessions.map((date, idx) => ({
      date,
      open: idx < 5 ? 300 : 100,
      high: idx < 5 ? 305 : 102,
      low: idx < 5 ? 295 : 98,
      close: idx < 5 ? 300 : 100,
      volume: 100_000,
    }));
    const meta = inspectIntraSeriesSplitSeams(bars, []);
    assert.equal(meta.seamCount, 1);
    assert.equal(meta.adjustedCount, 0);
    assert.equal(meta.hasUnadjustedSeamWarning, true);
    assert.equal(meta.seams[0].verificationStatus, 'UNVERIFIED PRICE DISCONTINUITY');
    assert.equal(meta.seams[0].adjusted, false);
    assert.equal(meta.seams[0].adjustedPrice, null);
    assert.ok(meta.seams[0].note.includes('raw OHLCV preserved untouched'));
  });

  it('P0-2: quarantines backtest signals and marks state as WAIT / UNVERIFIED_DISCONTINUITY when unverified price discontinuity is present, while preserving raw stored bars untouched', () => {
    const sessions = makeSessions(30);
    const yahooBars = sessions.map((date, idx) => ({
      date,
      open: idx < 15 ? 400 : 100,
      high: idx < 15 ? 405 : 102,
      low: idx < 15 ? 395 : 98,
      close: idx < 15 ? 400 : 100,
      volume: 100_000,
    }));
    const bhavHistory: DailyBhavRow[] = sessions.slice(15).map((date) => ({
      symbol: 'QUARANTINETEST',
      date,
      series: 'EQ',
      prevClose: 100,
      open: 100,
      high: 102,
      low: 98,
      close: 100,
      avgPrice: 100,
      volume: 100_000,
      turnoverLacs: 100,
      trades: 500,
      delivQty: 70_000,
      delivPer: 70,
    }));

    const result = runDeliveryBacktestSimulation({
      symbol: 'QUARANTINETEST',
      bhavHistory,
      yahooBars,
      marketSessionDates: sessions,
      isIpo: false,
    });

    assert.equal(result.coverage.corporateActionMeta?.hasUnadjustedSeamWarning, true);
    assert.ok(result.coverage.sourceLabel.includes('WAIT / UNVERIFIED_DISCONTINUITY (Quarantined)'));
    assert.equal(result.metrics.closedTrades, 0);
    assert.equal(result.metrics.totalSignals, 0);
  });

  it('SPAL quarantine gate detects >=45% unadjusted discontinuity PIT-safely, preserves null volume, and gates ledger/casebook', () => {
    const sessions = makeSessions(35, '2026-10-26');
    const bars: DailyBhavRow[] = sessions.map((date, idx) => {
      const preSplit = idx < 25;
      const isJump = idx === 25;
      const close = preSplit ? 984 : isJump ? 214.05 : 220 + (idx - 25) * 3;
      const prevClose = preSplit ? 980 : isJump ? 984 : 217 + (idx - 26) * 3;
      return {
        symbol: 'SPAL',
        date,
        series: 'EQ',
        prevClose,
        open: isJump ? 215 : close,
        high: close * 1.01,
        low: close * 0.99,
        close,
        avgPrice: close,
        volume: isJump ? 4_253_224 : 500_000,
        turnoverLacs: 500,
        trades: 1000,
        delivQty: 250_000,
        delivPer: 50,
      };
    });

    // PIT before discontinuity -> NOT quarantined yet
    assert.equal(detectUnadjustedDiscontinuityQuarantine(bars, sessions[24]), null);

    // On/after discontinuity -> explicit quarantine metadata with adjusted: false
    const q = detectUnadjustedDiscontinuityQuarantine(bars, sessions[34]);
    assert.ok(q);
    assert.equal(q.quarantined, true);
    assert.equal(q.reason, 'UNADJUSTED_PRICE_DISCONTINUITY');
    assert.equal(q.discontinuityDate, sessions[25]);
    assert.equal(q.prevClose, 984);
    assert.equal(q.close, 214.05);
    assert.equal(q.pctDrop, -78.25);
    assert.equal(q.volume, 4_253_224);
    assert.equal(q.adjusted, false);

    // Zero coercion: missing volume on jump bar remains null
    const barsNullVol = bars.map((b, i) => (i === 25 ? { ...b, volume: null } : b));
    assert.equal(detectUnadjustedDiscontinuityQuarantine(barsNullVol, sessions[34])?.volume, null);

    // Behavior ledger returns QUARANTINED with all null metrics
    const ledgerRec = computeStockBehaviorLedgerRecord('SPAL', bars, sessions[34]);
    assert.equal(ledgerRec.status, 'QUARANTINED');
    assert.equal(ledgerRec.quarantine?.discontinuityDate, sessions[25]);
    assert.equal(ledgerRec.typicalPullbackDepthPct, null);
    assert.equal(ledgerRec.normalDeliveryBaselinePct, null);
    assert.equal(ledgerRec.slFailurePatternRate, null);
    assert.equal(ledgerRec.supportBehavior.sampleSize, 0);
    assert.equal(ledgerRec.supportBehavior.sampleFlag, 'LOW_SAMPLE');
    assert.equal(ledgerRec.supportBehavior.slFailureRatePct, null);

    // Spike casebook excludes quarantined series completely
    const spikes = detectSpikeCasesForSymbol('SPAL', bars, sessions[34]);
    assert.deepEqual(spikes, []);
  });
});

