import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  AVWAP_PROXY_LABEL,
  computeAvwapProxyMetrics,
  computeStockBehaviorLedgerRecord,
  computeSupportBehaviorMetrics,
  loadOrBuildStockBehaviorLedger,
  loadPersistedStockBehaviorLedger,
} from './stockBehaviorLedger.ts';

function makeBar(
  date: string,
  open: number,
  high: number,
  low: number,
  close: number,
  delivPer: number | null = 55
): DailyBhavRow {
  return {
    symbol: 'TESTCO',
    date,
    series: 'EQ',
    open,
    high,
    low,
    close,
    prevClose: open,
    avgPrice: close,
    volume: 100_000,
    turnoverLacs: 1000,
    delivQty: 55_000,
    delivPer,
    trades: 2_000,
  };
}

function generateTradingDate(startIso: string, idx: number): string {
  const base = Date.parse(`${startIso}T00:00:00Z`);
  return new Date(base + idx * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Generates synthetic history with repeated clean EMA44/swing-support pullback & reclaim cycles
 * plus configurable whipsaw stop-outs that later recover positive by T+21.
 */
function buildSupportReclaimHistory(totalDays = 180): DailyBhavRow[] {
  const bars: DailyBhavRow[] = [];
  let price = 100;
  for (let i = 0; i < totalDays; i++) {
    const date = generateTradingDate('2026-01-01', i);
    const cyclePos = i % 25;

    let open = price;
    let close = price;
    let high = price * 1.01;
    let low = price * 0.99;

    if (i < 48) {
      // Gentle uptrend so EMA44 rises steadily
      open = price;
      close = price * 1.003;
      high = close * 1.01;
      low = open * 0.995;
    } else if (cyclePos >= 0 && cyclePos <= 5) {
      // Pullback down toward EMA44 / prior 20-bar low
      open = price;
      close = price * 0.988;
      high = open * 1.005;
      low = close * 0.995;
    } else if (cyclePos === 6) {
      // Bullish reclaim bar off support
      open = price * 0.99;
      close = price * 1.032;
      high = close * 1.005;
      low = open * 0.992;
    } else if (cyclePos === 7) {
      // Tight whipsaw dip below 1% under reclaim low before recovering
      open = price;
      close = price * 0.985;
      high = open * 1.005;
      low = price * 0.94;
    } else {
      // Recovery rally to push T+21 positive
      open = price;
      close = price * 1.012;
      high = close * 1.01;
      low = open * 0.996;
    }

    bars.push(makeBar(date, Number(open.toFixed(2)), Number(high.toFixed(2)), Number(low.toFixed(2)), Number(close.toFixed(2)), 58));
    price = close;
  }
  return bars;
}

describe('Stock Behavior Ledger — supportBehavior, PIT, Zero Coercion & Persistence', () => {
  it('enforces strict PIT cutoff (bars > asOfDate cannot alter supportBehavior or legacy fields)', () => {
    const fullHistory = buildSupportReclaimHistory(180);
    const cutoffDate = fullHistory[130].date;

    const pitOnly = computeStockBehaviorLedgerRecord('PITTEST', fullHistory, cutoffDate);

    // Append extreme future crash/rally bars beyond cutoffDate
    const poisonedFuture = [
      ...fullHistory,
      makeBar(generateTradingDate('2026-01-01', 181), 1000, 1500, 1, 10, 99),
      makeBar(generateTradingDate('2026-01-01', 182), 10, 5000, 1, 4500, 5),
    ];
    const withFuture = computeStockBehaviorLedgerRecord('PITTEST', poisonedFuture, cutoffDate);

    assert.deepEqual(withFuture.supportBehavior, pitOnly.supportBehavior);
    assert.equal(withFuture.typicalPullbackDepthPct, pitOnly.typicalPullbackDepthPct);
    assert.equal(withFuture.recoverySessionsMedian, pitOnly.recoverySessionsMedian);
    assert.equal(withFuture.slFailurePatternRate, pitOnly.slFailurePatternRate);
  });

  it('keeps missing metrics strictly null (never coerced to 0) and flags LOW_SAMPLE when n < 5', () => {
    const shortHistory = Array.from({ length: 12 }, (_, i) =>
      makeBar(generateTradingDate('2026-10-01', i), 100, 102, 99, 101, null)
    );
    const shortRec = computeStockBehaviorLedgerRecord('SHORTCO', shortHistory, '2026-10-20');

    assert.equal(shortRec.lowSample, true);
    assert.equal(shortRec.normalDeliveryBaselinePct, null);
    assert.equal(shortRec.spikeDeliveryDeviationPct, null);
    assert.equal(shortRec.slFailurePatternRate, null);
    assert.deepEqual(shortRec.supportBehavior, {
      medianPullbackDepthPct: null,
      p75PullbackDepthPct: null,
      medianRecoverySessions: null,
      slFailureRatePct: null,
      fastSl1to2dSharePct: null,
      whipsawPos21SharePct: null,
      sampleSize: 0,
      sampleFlag: 'LOW_SAMPLE',
    });

    // Sufficient bars with zero pullbacks (flat monotonic drift) still yields null ratios, not 0
    const flatHistory = Array.from({ length: 70 }, (_, i) =>
      makeBar(generateTradingDate('2026-08-01', i), 100 + i, 101 + i, 100 + i, 100.5 + i, 50)
    );
    const flatSupport = computeSupportBehaviorMetrics(flatHistory, flatHistory[flatHistory.length - 1].date);
    assert.equal(flatSupport.sampleSize, 0);
    assert.equal(flatSupport.sampleFlag, 'LOW_SAMPLE');
    assert.equal(flatSupport.slFailureRatePct, null);
    assert.equal(flatSupport.fastSl1to2dSharePct, null);
    assert.equal(flatSupport.whipsawPos21SharePct, null);
    assert.equal(flatSupport.medianPullbackDepthPct, null);
    assert.equal(flatSupport.p75PullbackDepthPct, null);
  });

  it('computes real supportBehavior pullback depths, fast 1-2D SL failures, and T+21 whipsaw recoveries', () => {
    const hist = buildSupportReclaimHistory(180);
    const asOfDate = hist[hist.length - 1].date;
    const sb = computeSupportBehaviorMetrics(hist, asOfDate);

    assert.ok(sb.sampleSize >= 1, `Expected at least 1 support reclaim event, got ${sb.sampleSize}`);
    assert.ok(sb.medianPullbackDepthPct !== null && sb.medianPullbackDepthPct <= 0);
    assert.ok(
      sb.p75PullbackDepthPct !== null &&
        sb.medianPullbackDepthPct !== null &&
        sb.p75PullbackDepthPct <= sb.medianPullbackDepthPct,
      `Expected p75 (${sb.p75PullbackDepthPct}) to be <= median (${sb.medianPullbackDepthPct}) for negative drawdowns`
    );
    assert.ok(sb.slFailureRatePct !== null && sb.slFailureRatePct > 0);
    assert.ok(sb.fastSl1to2dSharePct !== null && sb.fastSl1to2dSharePct > 0);
    assert.ok(sb.whipsawPos21SharePct !== null && sb.whipsawPos21SharePct > 0);
  });

  it('persists shortlist-only records atomically with bounded retention and hydrates cleanly across restarts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-ledger-'));
    const ledgerPath = path.join(tmpDir, 'stock_behavior_ledger.json');
    try {
      const hist = buildSupportReclaimHistory(100);
      const asOfDate = hist[hist.length - 1].date;

      // Seed stale record older than maxAgeDays to confirm bounded retention pruning
      const staleRecord = computeStockBehaviorLedgerRecord('STALECO', hist.slice(0, 30), '2026-01-10');
      fs.writeFileSync(ledgerPath, JSON.stringify({ STALECO: staleRecord }), 'utf-8');

      const map = new Map<string, DailyBhavRow[]>([
        ['ALPHA', hist],
        ['BETA', hist],
        ['GAMMA', hist],
        ['UNLISTED_FULL_UNIVERSE', hist],
      ]);

      const built = loadOrBuildStockBehaviorLedger(
        ['ALPHA', 'BETA', 'GAMMA'],
        map,
        asOfDate,
        { ledgerPath, maxEntries: 2, maxAgeDays: 30 }
      );

      // Strictly shortlist-only and capped at maxEntries=2; STALECO and UNLISTED_FULL_UNIVERSE excluded
      assert.equal(Object.keys(built).length, 2);
      assert.equal('STALECO' in built, false);
      assert.equal('UNLISTED_FULL_UNIVERSE' in built, false);
      assert.ok(fs.existsSync(ledgerPath));

      // Simulate cold restart via read-only loader
      const reloaded = loadPersistedStockBehaviorLedger(ledgerPath);
      assert.deepEqual(Object.keys(reloaded).sort(), ['ALPHA', 'BETA']);
      assert.equal(reloaded.ALPHA.asOfDate, asOfDate);
      assert.ok(reloaded.ALPHA.supportBehavior !== undefined);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces strict PIT cutoff on avwapProxy (future bars cannot alter anchors or levels)', () => {
    const base: DailyBhavRow[] = Array.from({ length: 30 }, (_, i) => {
      const date = generateTradingDate('2026-10-01', i);
      const isBreakout = i === 22;
      const close = isBreakout ? 108 : 100 + (i % 4) * 0.5;
      const open = isBreakout ? 101 : close - 0.5;
      const vol = isBreakout ? 350_000 : 100_000;
      return {
        ...makeBar(date, open, close + 1, open - 1, close, 55),
        volume: vol,
      };
    });
    const cutoffDate = base[base.length - 1].date;
    const pitOnly = computeAvwapProxyMetrics(base, cutoffDate);
    assert.equal(pitOnly.proxyLabel, AVWAP_PROXY_LABEL);
    assert.equal(pitOnly.status, 'OK');
    assert.equal(pitOnly.anchors.HIGH_RVOL_BRK_2BAR.anchorDate, base[22].date);

    const withPoisonedFuture: DailyBhavRow[] = [
      ...base,
      {
        ...makeBar(generateTradingDate('2026-10-01', 31), 108, 250, 107, 240, 80),
        volume: 2_000_000,
      },
      {
        ...makeBar(generateTradingDate('2026-10-01', 32), 240, 242, 60, 65, 20),
        volume: 5_000_000,
      },
    ];
    const pitWithFuture = computeAvwapProxyMetrics(withPoisonedFuture, cutoffDate);
    assert.deepEqual(pitWithFuture, pitOnly);
  });

  it('quarantines discontinuity symbols with null AVWAP levels and zero analog credit', () => {
    const bars: DailyBhavRow[] = Array.from({ length: 30 }, (_, i) => {
      const date = generateTradingDate('2026-11-15', i);
      if (i === 25) {
        return {
          ...makeBar(date, 984, 984, 210, 214.05, 45),
          prevClose: 984,
          volume: 4_253_224,
        };
      }
      const p = i > 25 ? 214 : 984;
      return { ...makeBar(date, p, p + 5, p - 5, p, 50), prevClose: p, volume: 120_000 };
    });
    const asOfDate = bars[bars.length - 1].date;
    const avwap = computeAvwapProxyMetrics(bars, asOfDate);
    assert.equal(avwap.proxyLabel, AVWAP_PROXY_LABEL);
    assert.equal(avwap.status, 'QUARANTINED');
    assert.equal(avwap.sampleFlag, 'QUARANTINED');
    assert.equal(avwap.primaryAnchor, null);
    assert.equal(avwap.primaryAvwap, null);
    assert.equal(avwap.primaryDistancePct, null);
    assert.equal(avwap.primaryRetestState, 'QUARANTINED');
    assert.equal(avwap.anchors.HIGH_RVOL_BRK_2BAR.avwap, null);
    assert.equal(avwap.anchors.HIGH_RVOL_BRK_2BAR.retestState, 'QUARANTINED');
    assert.equal(avwap.anchors.SWING_LOW20_2BAR.avwap, null);
    assert.equal(avwap.anchors.SWING_LOW20_2BAR.retestState, 'QUARANTINED');

    const ledgerRec = computeStockBehaviorLedgerRecord('SPAL', bars, asOfDate);
    assert.equal(ledgerRec.status, 'QUARANTINED');
    assert.equal(ledgerRec.avwapProxy?.status, 'QUARANTINED');
    assert.equal(ledgerRec.avwapProxy?.primaryAvwap, null);
  });

  it('requires 2-bar hold above AVWAP for RETEST_RECLAIM (1-bar reclaim alone stays ABOVE)', () => {
    // Build 25 baseline bars around 100 with vol=100k, breakout on bar 20 (vol=400k, tp=100)
    const makeBase = (): DailyBhavRow[] =>
      Array.from({ length: 21 }, (_, i) => {
        const date = generateTradingDate('2026-10-01', i);
        if (i === 20) {
          return { ...makeBar(date, 98, 102, 98, 100, 60), volume: 400_000 };
        }
        return { ...makeBar(date, 99, 101, 99, 100, 50), volume: 100_000 };
      });

    // 1-bar reclaim only: bar 21 closes BELOW AVWAP (~100), bar 22 retests & closes green above AVWAP
    const oneBarReclaim: DailyBhavRow[] = [
      ...makeBase(),
      { ...makeBar(generateTradingDate('2026-10-01', 21), 99, 99.5, 96, 97, 45), volume: 100_000 },
      { ...makeBar(generateTradingDate('2026-10-01', 22), 99, 104, 98.5, 103, 55), volume: 100_000 },
    ];
    const oneBarRes = computeAvwapProxyMetrics(
      oneBarReclaim,
      oneBarReclaim[oneBarReclaim.length - 1].date
    );
    assert.equal(oneBarRes.anchors.HIGH_RVOL_BRK_2BAR.anchorDate, oneBarReclaim[20].date);
    assert.equal(oneBarRes.anchors.HIGH_RVOL_BRK_2BAR.holdConfirmed2Bar, false);
    assert.equal(oneBarRes.anchors.HIGH_RVOL_BRK_2BAR.retestState, 'ABOVE');

    // 2-bar hold confirmed: bar 23 holds above AVWAP after bar 22's bullish retest reclaim
    const twoBarHold: DailyBhavRow[] = [
      ...oneBarReclaim,
      { ...makeBar(generateTradingDate('2026-10-01', 23), 103, 105, 102.5, 104.5, 60), volume: 100_000 },
    ];
    const twoBarRes = computeAvwapProxyMetrics(
      twoBarHold,
      twoBarHold[twoBarHold.length - 1].date
    );
    assert.equal(twoBarRes.anchors.HIGH_RVOL_BRK_2BAR.holdConfirmed2Bar, true);
    assert.equal(twoBarRes.anchors.HIGH_RVOL_BRK_2BAR.retestState, 'RETEST_RECLAIM');

    // Broken below AVWAP
    const broken: DailyBhavRow[] = [
      ...oneBarReclaim,
      { ...makeBar(generateTradingDate('2026-10-01', 23), 98, 99, 92, 93, 40), volume: 150_000 },
    ];
    const brokenRes = computeAvwapProxyMetrics(broken, broken[broken.length - 1].date);
    assert.equal(brokenRes.anchors.HIGH_RVOL_BRK_2BAR.holdConfirmed2Bar, false);
    assert.equal(brokenRes.anchors.HIGH_RVOL_BRK_2BAR.retestState, 'BROKEN_BELOW');
  });

  it('keeps missing volume strictly null / UNAVAILABLE (never coerced to 0)', () => {
    const missingVolBars: DailyBhavRow[] = Array.from({ length: 28 }, (_, i) => {
      const date = generateTradingDate('2026-10-01', i);
      const isBreakout = i === 22;
      return {
        ...makeBar(date, 99, 103, 98, isBreakout ? 102 : 100, 50),
        volume: i === 25 ? null : isBreakout ? 350_000 : 100_000,
      };
    });
    const res = computeAvwapProxyMetrics(
      missingVolBars,
      missingVolBars[missingVolBars.length - 1].date
    );
    assert.equal(res.proxyLabel, AVWAP_PROXY_LABEL);
    assert.equal(res.status, 'UNAVAILABLE');
    assert.equal(res.primaryAnchor, null);
    assert.equal(res.primaryAvwap, null);
    assert.equal(res.primaryDistancePct, null);
    assert.equal(res.primaryRetestState, 'UNAVAILABLE');
    assert.equal(res.anchors.HIGH_RVOL_BRK_2BAR.avwap, null);
    assert.equal(res.anchors.HIGH_RVOL_BRK_2BAR.retestState, 'UNAVAILABLE');
    assert.equal(res.anchors.SWING_LOW20_2BAR.avwap, null);
    assert.equal(res.anchors.SWING_LOW20_2BAR.retestState, 'UNAVAILABLE');
  });
});
