import test from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';
import {
  buildTrendTemplateReadOnlyTelemetry,
  computeEmaSlopeTag,
  computeTrendTemplateFromHistory,
  evaluateOverextensionGuard,
  evaluateUniverseTrendTemplateReadOnly,
  formatTrendTemplateBriefLine,
} from './trendTemplateShadow.ts';
import {
  buildShortlistDebatePass,
  evaluateShortlistDebateCandidate,
  formatShortlistDebateHinglishBlock,
} from './shortlistDebatePass.ts';
import { classifySlPostMortem } from './slPostMortemTagger.ts';

function makeTradingDates(count: number, startYear = 2026): string[] {
  const dates: string[] = [];
  const d = new Date(Date.UTC(startYear, 0, 2));
  while (dates.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

function makeHistory(
  symbol: string,
  dates: string[],
  closeFn: (i: number) => number
): DailyBhavRow[] {
  return dates.map((date, i) => {
    const close = Number(closeFn(i).toFixed(2));
    return {
      symbol,
      series: 'EQ',
      date,
      prevClose: i > 0 ? Number(closeFn(i - 1).toFixed(2)) : close,
      open: close,
      high: Number((close * 1.01).toFixed(2)),
      low: Number((close * 0.99).toFixed(2)),
      last: close,
      close,
      avgPrice: close,
      ttlTrdQnty: 100000,
      volume: 100000,
      turnoverLacs: 500,
      noOfTrades: 1000,
      trades: 1000,
      delivQty: 55000,
      delivPer: 55,
    };
  });
}

test('buildTrendTemplateReadOnlyTelemetry: 8/8 and 7/8 with 0 nulls -> STAGE2_ALIGNED_STUDY', () => {
  const base = {
    symbol: 'abb',
    asOfDate: '2026-12-23',
    close: 160,
    dma50: 145,
    dma150: 130,
    dma200: 120,
    dma200Prev21d: 115,
    low52W: 100, // +60% >= 30%
    high52W: 170, // 5.88% from high <= 25%
    rsProxyScore: 84,
    freshnessStatus: 'EOD_FALLBACK' as const,
    benchmarkHashPinned: true,
  };

  const fullPass = buildTrendTemplateReadOnlyTelemetry(base);
  assert.equal(fullPass.symbol, 'ABB');
  assert.equal(fullPass.label, 'Trend Template (8-Rule Stage 2)');
  assert.equal(fullPass.telemetryMode, 'READ_ONLY_SHADOW_STUDY');
  assert.equal(fullPass.affectsScannerScore, false);
  assert.equal(fullPass.affectsSlFloor, false);
  assert.deepEqual(fullPass.shadowGuard, {
    observationStatus: 'SHADOW_UNVERIFIED',
    capPct: 50,
    autoBoostBlocked: true,
    autoPromoteBlocked: true,
  });
  assert.equal(fullPass.emaSlope.hardGate, false);
  assert.equal(fullPass.summary.passedCount, 8);
  assert.equal(fullPass.summary.evaluatedCount, 8);
  assert.equal(fullPass.summary.failClosedMissingCount, 0);
  assert.equal(fullPass.summary.stage2ShadowTag, 'STAGE2_ALIGNED_STUDY');

  const sevenOfEight = buildTrendTemplateReadOnlyTelemetry({ ...base, rsProxyScore: 65 });
  assert.equal(sevenOfEight.rules.rsProxyGte70, false);
  assert.equal(sevenOfEight.summary.passedCount, 7);
  assert.equal(sevenOfEight.summary.evaluatedCount, 8);
  assert.equal(sevenOfEight.summary.failClosedMissingCount, 0);
  assert.equal(sevenOfEight.summary.stage2ShadowTag, 'STAGE2_ALIGNED_STUDY');
});

test('buildTrendTemplateReadOnlyTelemetry: < 7 with 0 nulls -> NON_STAGE2_STUDY', () => {
  const res = buildTrendTemplateReadOnlyTelemetry({
    symbol: 'WEAK',
    asOfDate: '2026-12-23',
    close: 95,
    dma50: 100,
    dma150: 110,
    dma200: 120,
    dma200Prev21d: 125,
    low52W: 90,
    high52W: 160,
    rsProxyScore: 25,
    freshnessStatus: 'EOD_FALLBACK',
    benchmarkHashPinned: true,
  });

  assert.equal(res.summary.failClosedMissingCount, 0);
  assert.equal(res.summary.passedCount, 0);
  assert.equal(res.summary.stage2ShadowTag, 'NON_STAGE2_STUDY');
});

test('buildTrendTemplateReadOnlyTelemetry: fail-closed INCOMPLETE_DATA on null, NaN, Infinity, zero denominator, or missing RS', () => {
  const cases: Array<Partial<Parameters<typeof buildTrendTemplateReadOnlyTelemetry>[0]>> = [
    { rsProxyScore: null },
    { rsProxyScore: Number.NaN },
    { dma200: Number.POSITIVE_INFINITY },
    { dma200Prev21d: null },
    { low52W: 0 },
    { high52W: 0 },
    { close: null },
  ];

  for (const patch of cases) {
    const res = buildTrendTemplateReadOnlyTelemetry({
      symbol: 'EDGE',
      asOfDate: '2026-12-23',
      close: 160,
      dma50: 145,
      dma150: 130,
      dma200: 120,
      dma200Prev21d: 115,
      low52W: 100,
      high52W: 170,
      rsProxyScore: 82,
      freshnessStatus: 'EOD_FALLBACK',
      benchmarkHashPinned: false,
      ...patch,
    });
    assert.equal(res.summary.stage2ShadowTag, 'INCOMPLETE_DATA');
    assert.ok(res.summary.failClosedMissingCount >= 1);
    assert.equal(res.affectsScannerScore, false);
    assert.equal(res.affectsSlFloor, false);
  }
});

test('computeEmaSlopeTag returns ↗ / → / ↘ / — strictly with fail-closed null handling', () => {
  const short = Array.from({ length: 20 }, (_, i) => 100 + i);
  const nullTag = computeEmaSlopeTag(short, 21);
  assert.equal(nullTag.direction, 'NULL');
  assert.equal(nullTag.arrow, '—');
  assert.equal(nullTag.latest, null);

  const rising = Array.from({ length: 60 }, (_, i) => 100 + i * 2);
  const upTag = computeEmaSlopeTag(rising, 21);
  assert.equal(upTag.direction, 'UP');
  assert.equal(upTag.arrow, '↗');

  const falling = Array.from({ length: 60 }, (_, i) => 220 - i * 2);
  const downTag = computeEmaSlopeTag(falling, 21);
  assert.equal(downTag.direction, 'DOWN');
  assert.equal(downTag.arrow, '↘');

  const flat = Array.from({ length: 60 }, () => 100);
  const flatTag = computeEmaSlopeTag(flat, 21);
  assert.equal(flatTag.direction, 'FLAT');
  assert.equal(flatTag.arrow, '→');
});

test('evaluateOverextensionGuard enforces RSI14 > 75 or EMA21 gap >= +7%', () => {
  assert.equal(evaluateOverextensionGuard(null, null).status, 'INCOMPLETE_DATA');
  assert.equal(evaluateOverextensionGuard(75, 6.99).status, 'OK');

  const rsiHit = evaluateOverextensionGuard(75.1, 2);
  assert.equal(rsiHit.status, 'OVEREXTENDED_NO_CHASE');
  assert.deepEqual(rsiHit.triggeredBy, ['RSI14_GT_75']);

  const gapHit = evaluateOverextensionGuard(62, 7.0);
  assert.equal(gapHit.status, 'OVEREXTENDED_NO_CHASE');
  assert.deepEqual(gapHit.triggeredBy, ['EMA21_GAP_GTE_7PCT']);

  const bothHit = evaluateOverextensionGuard(80, 9.5);
  assert.equal(bothHit.status, 'OVEREXTENDED_NO_CHASE');
  assert.deepEqual(bothHit.triggeredBy, ['RSI14_GT_75', 'EMA21_GAP_GTE_7PCT']);
});

test('evaluateUniverseTrendTemplateReadOnly covers > 170 symbols (no 170-stock cap)', () => {
  const dates = makeTradingDates(225, 2025);
  const asOfDate = dates[dates.length - 1];
  const niftyBars: NiftyBenchmarkBar[] = dates.map((date, i) => ({
    date,
    close: 22000 + i * 5,
  }));

  const historyBySymbol = new Map<string, DailyBhavRow[]>();
  const totalSymbols = 200;
  for (let s = 0; s < totalSymbols; s++) {
    const sym = `SYN${String(s).padStart(3, '0')}`;
    const slope = s < 100 ? 0.5 + s * 0.01 : -0.15;
    historyBySymbol.set(
      sym,
      makeHistory(sym, dates, (i) => Math.max(20, 100 + i * slope))
    );
  }

  const { summary, bySymbol } = evaluateUniverseTrendTemplateReadOnly({
    historyBySymbol,
    niftyBars,
    asOfDate,
    freshnessStatus: 'EOD_FALLBACK',
    benchmarkHashPinned: true,
  });

  assert.equal(summary.universeEvaluatedCount, totalSymbols);
  assert.equal(bySymbol.size, totalSymbols);
  assert.equal(
    summary.stage2AlignedCount + summary.nonStage2Count + summary.incompleteDataCount,
    totalSymbols
  );
  assert.equal(summary.affectsScannerScore, false);
  assert.equal(summary.affectsSlFloor, false);
  assert.equal(summary.shadowGuard.autoBoostBlocked, true);
  assert.equal(summary.shadowGuard.autoPromoteBlocked, true);
  assert.equal(summary.shadowGuard.capPct, 50);
  assert.ok(summary.stage2AlignedCount > 0);
  assert.ok(summary.hinglishOverview.includes('Trend Template (8-Rule Stage 2)'));
  const leader = bySymbol.get('SYN099');
  assert.ok(leader);
  assert.equal(leader.metrics.range52WBasis, 'PROXY_200D_PLUS');
  assert.equal(leader.summary.stage2ShadowTag, 'STAGE2_ALIGNED_STUDY');
});

test('Shortlist Debate Pass and SL Post-Mortem include Trend Template line without mutating verdict/SL/shadowGuard', () => {
  const tt = buildTrendTemplateReadOnlyTelemetry({
    symbol: 'DEMO',
    asOfDate: '2026-12-23',
    close: 165,
    dma50: 145,
    dma150: 130,
    dma200: 120,
    dma200Prev21d: 115,
    low52W: 100,
    high52W: 170,
    rsProxyScore: 88,
    rsi14: 79,
    ema21GapPct: 8.5,
    ema21Slope: { direction: 'UP', arrow: '↗', latest: 152, prev5Bar: 149, delta5BarPct: 2.01 },
    ema44Slope: { direction: 'UP', arrow: '↗', latest: 140, prev5Bar: 138, delta5BarPct: 1.45 },
    freshnessStatus: 'EOD_FALLBACK',
    benchmarkHashPinned: true,
  });

  assert.ok(formatTrendTemplateBriefLine(tt).includes('Trend Template (8-Rule Stage 2)'));
  assert.ok(formatTrendTemplateBriefLine(tt).includes('OVEREXTENDED_NO_CHASE'));

  const baseDebateInput = {
    symbol: 'DEMO',
    asOfDate: '2026-12-23',
    closePrice: 165,
    changePct: 2.4,
    rvol: 1.8,
    delivPer: 58,
    avwapState: 'HOLDING_ABOVE',
    avwapDistancePct: 1.2,
    stopLoss: 150,
    invalidationFloor: 152,
    filingDataStatus: 'NONE' as const,
  };

  const withoutTt = evaluateShortlistDebateCandidate(baseDebateInput);
  const withTt = evaluateShortlistDebateCandidate({ ...baseDebateInput, trendTemplate: tt });
  assert.equal(withTt.verdict, withoutTt.verdict);
  assert.equal(withTt.invalidatingPriceFloor, withoutTt.invalidatingPriceFloor);
  assert.deepEqual(withTt.shadowGuard, withoutTt.shadowGuard);
  assert.ok(withTt.bearCase.includes('OVEREXTENDED_NO_CHASE'));

  const debateBlock = formatShortlistDebateHinglishBlock(
    buildShortlistDebatePass([{ ...baseDebateInput, trendTemplate: tt }], { asOfDate: '2026-12-23' })
  ).join('\n');
  assert.ok(debateBlock.includes('Trend Template (8-Rule Stage 2)'));

  const baseSlInput = {
    symbol: 'DEMO',
    slDate: '2026-12-22',
    asOfDate: '2026-12-23',
    stopLossPrice: 150,
    exitPrice: 144,
    entryPrice: 158,
    prevClose: 156,
    openPrice: 148,
    highPrice: 150,
    lowPrice: 143,
    closePrice: 145,
    rvol: 1.4,
    delivPer: 42,
  };

  const slWithoutTt = classifySlPostMortem(baseSlInput);
  const slWithTt = classifySlPostMortem({ ...baseSlInput, trendTemplate: tt });
  assert.equal(slWithTt.primaryTag, slWithoutTt.primaryTag);
  assert.deepEqual(slWithTt.secondaryTags, slWithoutTt.secondaryTags);
  assert.deepEqual(slWithTt.shadowGuard, slWithoutTt.shadowGuard);
  assert.ok(slWithTt.hinglishNote.includes('Trend Template (8-Rule Stage 2)'));
});


test('Trend Template 200D rising comparison requires 221 validated bars; 220 bars remain incomplete', () => {
  const dates220 = makeTradingDates(220, 2026);
  const dates221 = makeTradingDates(221, 2026);
  const at220 = computeTrendTemplateFromHistory({
    symbol: 'ABC', asOfDate: dates220[dates220.length - 1],
    history: makeHistory('ABC', dates220, (i) => 100 + i * 0.5),
    rsProxyScore: 85, freshnessStatus: 'EOD_FALLBACK', benchmarkHashPinned: true,
  });
  const at221 = computeTrendTemplateFromHistory({
    symbol: 'ABC', asOfDate: dates221[dates221.length - 1],
    history: makeHistory('ABC', dates221, (i) => 100 + i * 0.5),
    rsProxyScore: 85, freshnessStatus: 'EOD_FALLBACK', benchmarkHashPinned: true,
  });
  assert.equal(at220.metrics.dma200Delta21dPct, null);
  assert.notEqual(at221.metrics.dma200Delta21dPct, null);
  assert.equal(at220.rules.dma200Rising1Month, null);
  assert.notEqual(at221.rules.dma200Rising1Month, null);
});
