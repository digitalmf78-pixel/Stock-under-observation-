import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  computeAvwapProxyMetrics,
  resolveAvwapProxyReadOnly,
  type StockBehaviorRecord,
} from './stockBehaviorLedger.ts';
import {
  auditSwingFvgAndFloor,
  detectLatestDailyFvg,
  runReadOnlyFvgAudit,
  MAX_FVG_AUDIT_ITEMS,
} from './fvgAudit.ts';

function buildTradingDates(count: number, startDate = '2026-10-01'): string[] {
  const dates: string[] = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (dates.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

function buildHealthyBars(dates: string[], basePrice = 1000): DailyBhavRow[] {
  return dates.map((date, idx) => {
    const isBreakout = idx === dates.length - 6;
    const isPullback = idx === dates.length - 12;
    const drift = idx * 1.5;
    const open = basePrice + drift - (isPullback ? 12 : 0);
    const close = basePrice + drift + (isBreakout ? 28 : isPullback ? -4 : 2.5);
    const high = Math.max(open, close) + (isBreakout ? 10 : 6);
    const low = Math.min(open, close) - (isPullback ? 14 : 6);
    const volume = isBreakout ? 450_000 : 120_000;
    return {
      symbol: 'TESTSYM',
      series: 'EQ',
      date,
      open,
      high,
      low,
      close,
      prevClose: idx > 0 ? basePrice + (idx - 1) * 1.5 + 2.5 : basePrice,
      avgPrice: (high + low + close) / 3,
      turnoverLacs: (volume * close) / 100_000,
      trades: 5000,
      volume,
      delivQty: Math.round(volume * 0.55),
      delivPer: 55,
    };
  });
}

function makeLedgerRecord(
  symbol: string,
  asOfDate: string,
  avwapProxy: StockBehaviorRecord['avwapProxy'],
  status: StockBehaviorRecord['status'] = 'OK'
): StockBehaviorRecord {
  return {
    symbol,
    asOfDate,
    typicalPullbackDepthPct: 3.1,
    recoverySessionsMedian: 5,
    normalDeliveryBaselinePct: 45,
    spikeDeliveryDeviationPct: 12,
    mfeMaeHistory: {
      t1: { avgMfe: 1.5, avgMae: -0.8, sampleSize: 8 },
      t3: { avgMfe: 2.8, avgMae: -1.4, sampleSize: 8 },
      t5: { avgMfe: 4.1, avgMae: -1.9, sampleSize: 8 },
      t21: { avgMfe: 8.5, avgMae: -3.2, sampleSize: 8 },
    },
    slFailurePatternRate: 25,
    status,
    lowSample: false,
    supportBehavior: {
      medianPullbackDepthPct: 3.1,
      p75PullbackDepthPct: 4.5,
      medianRecoverySessions: 5,
      slFailureRatePct: 25,
      fastSl1to2dSharePct: 0,
      whipsawPos21SharePct: 50,
      sampleSize: 8,
      sampleFlag: 'OK',
    },
    avwapProxy,
  };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('resolveAvwapProxyReadOnly returns LEDGER_OK when ledger snapshot matches asOfDate', () => {
  const dates = buildTradingDates(35);
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 3500);
  const freshAvwap = computeAvwapProxyMetrics(bars, asOfDate);
  assert.equal(freshAvwap.status, 'OK');

  const ledgerRec = makeLedgerRecord('PRIVISCL', asOfDate, freshAvwap);
  const res = resolveAvwapProxyReadOnly({
    ledgerRec,
    history: bars,
    asOfDate,
  });

  assert.equal(res.avwapSource, 'LEDGER_OK');
  assert.equal(res.staleLedgerBypassed, false);
  assert.equal(res.discontinuityQuarantined, false);
  assert.equal(res.avwapProxy?.primaryAvwap, freshAvwap.primaryAvwap);
});

test('auditSwingFvgAndFloor activates IN_MEMORY_FALLBACK when ledger entry is missing (MANGLMCEM case)', () => {
  const dates = buildTradingDates(35);
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 900);

  const item = auditSwingFvgAndFloor({
    symbol: 'MANGLMCEM',
    displayLabel: '[NON-500]',
    asOfDate,
    ledgerRec: null,
    history: bars,
  });

  assert.equal(item.avwapSource, 'IN_MEMORY_FALLBACK');
  assert.equal(item.staleLedgerBypassed, false);
  assert.equal(item.discontinuityQuarantined, false);
  assert.equal(item.floorStatus, 'AVAILABLE');
  assert.ok(item.pakkaSlFloor !== null && item.pakkaSlFloor > 0);
  assert.equal(item.evidenceStatus, 'COMPLETE');
  assert.equal(item.shadowGuard.observationStatus, 'SHADOW_UNVERIFIED');
  assert.ok(item.shadowGuard.capPct <= 50);
  assert.equal(item.shadowGuard.autoBoostBlocked, true);
});

test('auditSwingFvgAndFloor activates IN_MEMORY_FALLBACK when ledger snapshot is stale 2026-12-18 with null avwapProxy (ONIXSOLAR/360ONE case)', () => {
  const dates = buildTradingDates(35);
  const staleDate = dates[dates.length - 4];
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 1200);

  const staleLedger = makeLedgerRecord('360ONE', staleDate, null);
  const item = auditSwingFvgAndFloor({
    symbol: '360ONE',
    displayLabel: '[F&O]',
    asOfDate,
    ledgerRec: staleLedger,
    history: bars,
  });

  assert.equal(item.avwapSource, 'IN_MEMORY_FALLBACK');
  assert.equal(item.staleLedgerBypassed, true);
  assert.equal(item.ledgerAsOfDate, staleDate);
  assert.equal(item.floorStatus, 'AVAILABLE');
  assert.ok(item.pakkaSlFloor !== null && item.pakkaSlFloor > 0);
  assert.equal(item.evidenceStatus, 'COMPLETE');
});

test('resolveAvwapProxyReadOnly bypasses stale ledger even if stale avwapProxy has status OK', () => {
  const dates = buildTradingDates(35);
  const staleDate = dates[dates.length - 3];
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 300);
  const staleAvwap = computeAvwapProxyMetrics(bars.slice(0, -2), staleDate);
  assert.equal(staleAvwap.status, 'OK');

  const staleLedger = makeLedgerRecord('ONIXSOLAR', staleDate, staleAvwap);
  const res = resolveAvwapProxyReadOnly({
    ledgerRec: staleLedger,
    history: bars,
    asOfDate,
  });

  assert.equal(res.avwapSource, 'IN_MEMORY_FALLBACK');
  assert.equal(res.staleLedgerBypassed, true);
  assert.equal(res.avwapProxy?.asOfDate, asOfDate);
});

test('auditSwingFvgAndFloor stays UNAVAILABLE / INSUFFICIENT_EVIDENCE when stale ledger has no live history', () => {
  const staleLedger = makeLedgerRecord('360ONE', '2026-12-18', null);
  const item = auditSwingFvgAndFloor({
    symbol: '360ONE',
    displayLabel: '[F&O]',
    asOfDate: '2026-12-21',
    ledgerRec: staleLedger,
    history: [],
  });

  assert.equal(item.avwapSource, 'UNAVAILABLE');
  assert.equal(item.staleLedgerBypassed, true);
  assert.equal(item.pakkaSlFloor, null);
  assert.equal(item.floorStatus, 'UNAVAILABLE');
  assert.equal(item.evidenceStatus, 'INSUFFICIENT_EVIDENCE');
});

test('auditSwingFvgAndFloor fails closed to QUARANTINED on unadjusted corporate-action discontinuity', () => {
  const dates = buildTradingDates(35);
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 1000);
  // Inject a sharp unadjusted 1:2 split drop on day 25 (triggers detectUnadjustedDiscontinuityQuarantine)
  for (let i = 25; i < bars.length; i++) {
    bars[i] = {
      ...bars[i],
      open: bars[i].open! * 0.45,
      high: bars[i].high! * 0.45,
      low: bars[i].low! * 0.45,
      close: bars[i].close! * 0.45,
      prevClose: i === 25 ? bars[i - 1].close! : bars[i - 1].close! * 0.45,
    };
  }

  const item = auditSwingFvgAndFloor({
    symbol: 'SPLITTEST',
    asOfDate,
    ledgerRec: null,
    history: bars,
  });

  assert.equal(item.avwapSource, 'QUARANTINED');
  assert.equal(item.discontinuityQuarantined, true);
  assert.equal(item.floorStatus, 'QUARANTINED');
  assert.equal(item.pakkaSlFloor, null);
  assert.equal(item.latestFvg, null);
  assert.equal(item.evidenceStatus, 'INSUFFICIENT_EVIDENCE');
});

test('auditSwingFvgAndFloor enforces strict PIT cutoff (future bars > asOfDate ignored)', () => {
  const dates = buildTradingDates(40);
  const asOfDate = dates[34];
  const bars = buildHealthyBars(dates, 500);

  // Poison future bar (> asOfDate) with both a discontinuity crash and massive gap
  const poisonedBars = bars.map((b, idx) =>
    idx > 34
      ? {
          ...b,
          open: b.open! * 0.2,
          high: b.high! * 0.2,
          low: b.low! * 0.2,
          close: b.close! * 0.2,
        }
      : b
  );

  const cleanResult = auditSwingFvgAndFloor({
    symbol: 'PITTEST',
    asOfDate,
    history: bars.slice(0, 35),
  });
  const poisonedResult = auditSwingFvgAndFloor({
    symbol: 'PITTEST',
    asOfDate,
    history: poisonedBars,
  });

  assert.equal(poisonedResult.avwapSource, cleanResult.avwapSource);
  assert.equal(poisonedResult.discontinuityQuarantined, false);
  assert.equal(poisonedResult.pakkaSlFloor, cleanResult.pakkaSlFloor);
  assert.deepEqual(poisonedResult.latestFvg, cleanResult.latestFvg);

  // Invalid/missing asOfDate fails closed
  const badDate = auditSwingFvgAndFloor({
    symbol: 'PITTEST',
    asOfDate: 'not-a-date',
    history: bars,
  });
  assert.equal(badDate.avwapSource, 'UNAVAILABLE');
  assert.equal(badDate.pakkaSlFloor, null);
  assert.equal(badDate.evidenceStatus, 'INSUFFICIENT_EVIDENCE');
});

test('detectLatestDailyFvg classifies BULL UNFILLED, CE_RETEST, and BREACHED accurately', () => {
  const dates = ['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16'];
  const makeBar = (
    date: string,
    open: number,
    high: number,
    low: number,
    close: number,
    prevClose: number,
    volume: number
  ): DailyBhavRow => ({
    symbol: 'FVG',
    series: 'EQ',
    date,
    open,
    high,
    low,
    close,
    prevClose,
    avgPrice: (high + low + close) / 3,
    turnoverLacs: (volume * close) / 100_000,
    trades: 100,
    volume,
    delivQty: Math.round(volume * 0.5),
    delivPer: 50,
  });

  const base: DailyBhavRow[] = [
    makeBar(dates[0], 100, 105, 98, 104, 99, 1000),
    makeBar(dates[1], 105, 118, 105, 117, 104, 2000),
    makeBar(dates[2], 117, 125, 115, 124, 117, 1500),
  ];
  // Gap is [105, 115], CE midpoint = 110
  const unfilled = detectLatestDailyFvg(base, dates[2]);
  assert.equal(unfilled?.direction, 'BULL');
  assert.equal(unfilled?.gapLow, 105);
  assert.equal(unfilled?.gapHigh, 115);
  assert.equal(unfilled?.ceMidpoint, 110);
  assert.equal(unfilled?.fillState, 'UNFILLED');

  const ceRetest = detectLatestDailyFvg(
    [...base, makeBar(dates[3], 120, 121, 109, 116, 124, 1200)],
    dates[3]
  );
  assert.equal(ceRetest?.fillState, 'CE_RETEST');

  const breached = detectLatestDailyFvg(
    [...base, makeBar(dates[4], 116, 117, 101, 103, 124, 1800)],
    dates[4]
  );
  assert.equal(breached?.fillState, 'BREACHED');
});

test('runReadOnlyFvgAudit caps batch size, isolates 12M_BROKER_SHADOW, and performs zero disk writes', () => {
  const protectedFiles = [
    path.join(process.cwd(), 'data', 'research', 'stock_behavior_ledger.json'),
    path.join(process.cwd(), 'data', 'research', 'spike_casebook.json'),
    path.join(process.cwd(), 'data', 'research', 'strategy_shadow_evaluations.json'),
    path.join(process.cwd(), 'data', 'research', 'telegram_alerts_state.json'),
  ].filter((f) => fs.existsSync(f));

  const beforeHashes = protectedFiles.map((f) => ({ f, sha: sha256File(f), size: fs.statSync(f).size }));

  const dates = buildTradingDates(35);
  const asOfDate = dates[dates.length - 1];
  const bars = buildHealthyBars(dates, 1000);

  const candidates = Array.from({ length: 15 }, (_, idx) => ({
    symbol: `SYM${idx}`,
    asOfDate,
    history: bars,
    brokerCallShadow:
      idx === 0
        ? {
            symbol: 'SYM0',
            brokerHouse: 'TestBroker',
            brokerRating: 'BUY' as const,
            brokerTarget12m: 2500,
            reportDate: asOfDate,
            headline: 'TestBroker initiates BUY with 12M target 2500',
            source: 'RSS_NEWS',
            horizon: '12M_INSTITUTIONAL_SHADOW' as const,
            observationStatus: 'SHADOW_UNVERIFIED' as const,
            shadowConfidenceCap: 50 as const,
            verified: false as const,
          }
        : null,
  }));

  const res = runReadOnlyFvgAudit(candidates, { asOfDate });
  assert.equal(res.readOnly, true);
  assert.equal(res.evaluatedCount, MAX_FVG_AUDIT_ITEMS);
  assert.equal(res.items[0].brokerShadowIsolated?.horizon, '12M_BROKER_SHADOW');
  assert.equal(res.items[0].brokerShadowIsolated?.verified, false);
  assert.equal(res.items[0].brokerShadowIsolated?.overwroteSwingLevels, false);

  for (const prev of beforeHashes) {
    assert.equal(fs.statSync(prev.f).size, prev.size);
    assert.equal(sha256File(prev.f), prev.sha);
  }
});
