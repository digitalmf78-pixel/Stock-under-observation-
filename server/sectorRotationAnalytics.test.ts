import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRrgQuadrant,
  enrichSectorSentimentWithRrgAndFlow,
  mapSectorToNseIndex,
  reconcileSectorRegimeWithRrg,
} from './sectorRotationAnalytics.ts';
import type {
  DailyBhavRow,
  ScreenerRow,
  SectorSentimentItem,
} from '../src/types/trading.ts';
import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';

function makeScreenerRow(symbol: string, sector: string): ScreenerRow {
  return {
    symbol,
    series: 'EQ',
    latestDate: '2026-12-11',
    closePrice: 500,
    prevClose: 490,
    changePct: 2.04,
    volume: 100_000,
    turnoverCr: 15,
    avgTurnover20DCr: 12,
    delivQty: 60_000,
    delivPer: 60,
    avgDeliv5D: 58,
    delivQtyRatio: 1.4,
    delivValueCr: 9,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'A+B',
    rolling5dGt60Count: 4,
    dailyGt60Count: 15,
    valid30dSessions: 25,
    consecutiveStreak: 3,
    totalQualifyingSessions: 12,
    firstStreakDate: '2026-12-08',
    rvol: 1.8,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 1,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 10,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['NSE XBRL'],
    latestFilingDate: '2026-11-15',
    lastUpdatedUtc: '2026-12-11T12:30:00Z',
    providerSector: sector,
    isIpo: false,
    listingDate: '2018-01-01',
    sessionsCount: 30,
    sma20: 480,
    ema21: 485,
    ema44: 460,
    aboveSma20: true,
    aboveEma21: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 100_000_000_000,
    marketCapCr: 10_000,
    marketCapCategory: 'MID_CAP',
    rsi14: 62,
    atr14: 12,
    atrPct: 2.4,
    suggestedStopLoss: 470,
    suggestedStopPct: 6,
    distFrom35dHighPct: -1.5,
    upDownVolRatio10d: 1.5,
    swingTier: 'TIER_1_READY',
    clv: 0.8,
    xbrlFilingCount: 4,
    latestSignalSetup: null,
    latestV8Score: null,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
  };
}

function makeHistory(
  symbol: string,
  dates: string[],
  dailyRet: number,
  baseTurnoverLacs: number,
  recentBoostFactor = 1
): DailyBhavRow[] {
  let price = 100;
  return dates.map((date, idx) => {
    const prevClose = price;
    price = Number((price * (1 + dailyRet)).toFixed(2));
    const turnoverLacs =
      idx >= dates.length - 5 ? baseTurnoverLacs * recentBoostFactor : baseTurnoverLacs;
    return {
      date,
      symbol,
      series: 'EQ',
      prevClose,
      open: prevClose,
      high: Number((price * 1.01).toFixed(2)),
      low: Number((prevClose * 0.99).toFixed(2)),
      close: price,
      avgPrice: price,
      volume: 100_000,
      turnoverLacs,
      trades: 1000,
      delivQty: 55_000,
      delivPer: 55,
    };
  });
}

function makeSectorSummary(
  sector: string,
  rotationScore: number,
  prior5dReturnPct: number,
  regime: SectorSentimentItem['regime']
): SectorSentimentItem {
  return {
    sector,
    stockCount: 3,
    liquidCount: 3,
    advancers: 2,
    decliners: 1,
    breadthPct: 66.7,
    avgChangePct: 1.2,
    avg5dReturnPct: 2.5,
    prior5dReturnPct,
    avgDeliveryPct: 56,
    avgRvol: 1.6,
    delivExpandingUp: 2,
    delivExpandingDown: 0,
    aboveEma21Pct: 75,
    tier1Count: 2,
    tier2Count: 1,
    rotationScore,
    regime,
  };
}

test('mapSectorToNseIndex maps NSE sectoral names accurately', () => {
  assert.equal(mapSectorToNseIndex('PSU Banks')?.indexName, 'NIFTY PSU BANK');
  assert.equal(mapSectorToNseIndex('Public Sector Bank')?.indexName, 'NIFTY PSU BANK');
  assert.equal(mapSectorToNseIndex('Public Sector Bank')?.yahooSymbol, '^CNXPSUBANK');
  assert.equal(mapSectorToNseIndex('Private Banks')?.indexName, 'NIFTY BANK');
  assert.equal(mapSectorToNseIndex('Private Sector Bank')?.indexName, 'NIFTY BANK');
  assert.equal(mapSectorToNseIndex('Information Technology')?.indexName, 'NIFTY IT');
  assert.equal(mapSectorToNseIndex('Pharmaceuticals')?.indexName, 'NIFTY PHARMA');
  assert.equal(mapSectorToNseIndex('Unknown Micro Segment'), null);
});

test('mapSectorToNseIndex resolves all 21 HIGH-confidence buckets without touching MEDIUM or UNMAPPED_SHADOW', () => {
  const expectedHigh: Array<[string, string, string]> = [
    ['Heavy Electrical Equipment', 'NIFTY INFRA', '^CNXINFRA'],
    ['Cables - Electricals', 'NIFTY INFRA', '^CNXINFRA'],
    ['Industrials', 'NIFTY INFRA', '^CNXINFRA'],
    ['Basic Materials', 'NIFTY COMMODITIES', '^CNXCMDT'],
    ['Aerospace & Defense', 'NIFTY INDIA DEFENCE', 'NIFTY_IND_DEFENCE.NS'],
    ['Passenger Cars & Utility Vehicles', 'NIFTY AUTO', '^CNXAUTO'],
    ['2/3 Wheelers', 'NIFTY AUTO', '^CNXAUTO'],
    ['Tyres & Rubber Products', 'NIFTY AUTO', '^CNXAUTO'],
    ['Commodity Chemicals', 'NIFTY CHEMICALS', 'NIFTY_CHEMICALS.NS'],
    ['Specialty Chemicals', 'NIFTY CHEMICALS', 'NIFTY_CHEMICALS.NS'],
    ['Chemicals', 'NIFTY CHEMICALS', 'NIFTY_CHEMICALS.NS'],
    ['Packaged Foods', 'NIFTY FMCG', '^CNXFMCG'],
    ['Fast Moving Consumer Goods', 'NIFTY FMCG', '^CNXFMCG'],
    ['Dairy Products', 'NIFTY FMCG', '^CNXFMCG'],
    ['Residential, Commercial Projects', 'NIFTY REALTY', '^CNXREALTY'],
    ['Hotels & Resorts', 'NIFTY INDIA TOURISM', 'NIFTY_IND_TOURISM.NS'],
    ['Asset Management Company', 'NIFTY FINANCIAL SERVICES', '^CNXFIN'],
    ['Depositories, Clearing Houses and Other Intermediaries', 'NIFTY FINANCIAL SERVICES', '^CNXFIN'],
    ['Stockbroking & Allied', 'NIFTY FINANCIAL SERVICES', '^CNXFIN'],
    ['LPG/CNG/PNG/LNG Supplier', 'NIFTY OIL & GAS', 'NIFTY_OIL_AND_GAS.NS'],
    ['Household Appliances', 'NIFTY CONSUMER DURABLES', 'NIFTY_CONSR_DURBL.NS'],
  ];

  for (const [sector, expectedIndex, expectedYahoo] of expectedHigh) {
    const mapped = mapSectorToNseIndex(sector);
    assert.ok(mapped, `Expected HIGH bucket "${sector}" to map`);
    assert.equal(mapped.indexName, expectedIndex, `Index mismatch for "${sector}"`);
    assert.equal(mapped.yahooSymbol, expectedYahoo, `Yahoo symbol mismatch for "${sector}"`);
    assert.notEqual(mapped.yahooSymbol, '^CNXCONSUM');
    assert.notEqual(mapped.yahooSymbol, 'NIFTY_CAPITAL_MKTS.NS');
  }

  const untouchedMedium = [
    'Castings & Forgings',
    'Consumer Durables',
    'Business Process Outsourcing (BPO)/ Knowledge Process Outsourcing (KPO)',
    'Holding Company',
    'Other Electrical Equipment',
    'Breweries & Distilleries',
    'Compressors, Pumps & Diesel Engines',
  ];
  for (const sector of untouchedMedium) {
    assert.equal(mapSectorToNseIndex(sector), null, `MEDIUM bucket "${sector}" must stay untouched`);
  }

  const unmappedShadow = [
    'Garments & Apparels',
    'Textiles',
    'Other Textile Products',
    'Investment Company',
    'IPO / Recent Listings',
    'Sugar',
    'Electrodes & Refractories',
    'Trading & Distributors',
    'Consumer Services',
    'Services',
    'Diversified Commercial Services',
    'Forest Materials',
  ];
  for (const sector of unmappedShadow) {
    assert.equal(mapSectorToNseIndex(sector), null, `UNMAPPED_SHADOW bucket "${sector}" must stay unmapped`);
  }
});

test('classifyRrgQuadrant assigns all four JdK quadrants around baseline 100', () => {
  assert.equal(classifyRrgQuadrant(102, 101), 'LEADING');
  assert.equal(classifyRrgQuadrant(103, 98.5), 'WEAKENING');
  assert.equal(classifyRrgQuadrant(97, 99), 'LAGGING');
  assert.equal(classifyRrgQuadrant(98.5, 102), 'IMPROVING');
});

test('enrichSectorSentimentWithRrgAndFlow computes RS-Ratio, RS-Momentum, turnover share shift, trail & rankDelta', () => {
  const dates: string[] = [];
  for (let i = 1; i <= 30; i++) {
    const d = new Date(Date.UTC(2026, 10, i));
    dates.push(d.toISOString().slice(0, 10));
  }

  // Nifty flat (+0.1% per session)
  let niftyClose = 24000;
  const niftyBars: NiftyBenchmarkBar[] = dates.map((date) => {
    niftyClose = Number((niftyClose * 1.001).toFixed(2));
    return { date, close: niftyClose };
  });

  const rowsBySector = new Map<string, ScreenerRow[]>([
    ['Capital Goods', [makeScreenerRow('CAP1', 'Capital Goods'), makeScreenerRow('CAP2', 'Capital Goods')]],
    ['IT Services', [makeScreenerRow('IT1', 'IT Services'), makeScreenerRow('IT2', 'IT Services')]],
    ['Media & Entertainment', [makeScreenerRow('MED1', 'Media & Entertainment')]],
  ]);

  const historyBySymbol = new Map<string, DailyBhavRow[]>([
    // Leader outperforming Nifty with rising 5D turnover share
    ['CAP1', makeHistory('CAP1', dates, 0.014, 1000, 2.5)],
    ['CAP2', makeHistory('CAP2', dates, 0.012, 1000, 2.5)],
    // Moderate performer
    ['IT1', makeHistory('IT1', dates, 0.002, 800, 1.0)],
    ['IT2', makeHistory('IT2', dates, 0.002, 800, 1.0)],
    // Lagging underperformer
    ['MED1', makeHistory('MED1', dates, -0.01, 500, 0.7)],
  ]);

  const sectors: SectorSentimentItem[] = [
    makeSectorSummary('Capital Goods', 84, -1.5, 'LEADING'),
    makeSectorSummary('IT Services', 62, 1.8, 'IMPROVING'),
    makeSectorSummary('Media & Entertainment', 31, 0.5, 'LAGGING'),
  ];

  const enriched = enrichSectorSentimentWithRrgAndFlow({
    sectors,
    rowsBySector,
    historyBySymbol,
    niftyBenchmarkBars: niftyBars,
  });

  assert.equal(enriched.length, 3);
  const cap = enriched.find((s) => s.sector === 'Capital Goods')!;
  const media = enriched.find((s) => s.sector === 'Media & Entertainment')!;

  assert.equal(cap.rankCurrent, 1);
  assert.ok((cap.rsRatio ?? 0) > 100);
  assert.equal(cap.rrgQuadrant, 'LEADING');
  assert.ok((cap.turnoverShareShiftPp ?? 0) > 0);
  assert.ok((cap.sectorReturn1mPct ?? 0) > 15);
  assert.ok((cap.rrgTrail?.length ?? 0) >= 2);
  assert.equal(cap.mappedIndexName, 'NIFTY INFRA');
  assert.ok(typeof cap.rankDelta === 'number');

  assert.equal(media.rankCurrent, 3);
  assert.ok((media.rsRatio ?? 200) < 100);
  assert.equal(media.rrgQuadrant, 'LAGGING');
});

test('enrichSectorSentimentWithRrgAndFlow leaves rsRatio/rsMomentum null when history < 20 sessions', () => {
  const shortDates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
  const rowsBySector = new Map<string, ScreenerRow[]>([
    [
      'Pharmaceuticals',
      [
        makeScreenerRow('PH1', 'Pharmaceuticals'),
        makeScreenerRow('PH2', 'Pharmaceuticals'),
        makeScreenerRow('PH3', 'Pharmaceuticals'),
        makeScreenerRow('PH4', 'Pharmaceuticals'),
        makeScreenerRow('PH5', 'Pharmaceuticals'),
      ],
    ],
  ]);
  const historyBySymbol = new Map<string, DailyBhavRow[]>();
  for (const sym of ['PH1', 'PH2', 'PH3', 'PH4', 'PH5']) {
    historyBySymbol.set(sym, makeHistory(sym, shortDates, 0.01, 500, 1));
  }

  const enriched = enrichSectorSentimentWithRrgAndFlow({
    sectors: [makeSectorSummary('Pharmaceuticals', 70, 1.0, 'LEADING')],
    rowsBySector,
    historyBySymbol,
  });

  assert.equal(enriched[0].rsRatio, null);
  assert.equal(enriched[0].rsMomentum, null);
  assert.equal(enriched[0].sectorReturn1mPct, null);
  assert.equal(enriched[0].mappedIndexName, 'NIFTY PHARMA');
});

test('enrichSectorSentimentWithRrgAndFlow fails closed on missing Nifty sessions without losing independent sector return', () => {
  const dates: string[] = [];
  for (let i = 1; i <= 30; i++) {
    const d = new Date(Date.UTC(2026, 10, i));
    dates.push(d.toISOString().slice(0, 10));
  }

  // Omit index 12 (simulates special NSE Muhurat session missing from Yahoo Nifty bars)
  let niftyClose = 25000;
  const niftyBars: NiftyBenchmarkBar[] = [];
  dates.forEach((date, idx) => {
    niftyClose = Number((niftyClose * 1.002).toFixed(2));
    if (idx !== 12) {
      niftyBars.push({ date, close: niftyClose });
    }
  });

  const rowsBySector = new Map<string, ScreenerRow[]>([
    ['Auto', [makeScreenerRow('AUT1', 'Auto'), makeScreenerRow('AUT2', 'Auto'), makeScreenerRow('AUT3', 'Auto')]],
    ['Pharma', [makeScreenerRow('PHM1', 'Pharma'), makeScreenerRow('PHM2', 'Pharma')]],
  ]);

  const historyBySymbol = new Map<string, DailyBhavRow[]>([
    ['AUT1', makeHistory('AUT1', dates, 0.004, 1000, 1.2)],
    ['AUT2', makeHistory('AUT2', dates, 0.003, 1000, 1.1)],
    ['AUT3', makeHistory('AUT3', dates, 0.0035, 1000, 1.1)],
    ['PHM1', makeHistory('PHM1', dates, 0.0, 900, 0.9)],
    ['PHM2', makeHistory('PHM2', dates, -0.001, 900, 0.9)],
  ]);

  const enriched = enrichSectorSentimentWithRrgAndFlow({
    sectors: [
      makeSectorSummary('Auto', 74, 1.2, 'LEADING'),
      makeSectorSummary('Pharma', 42, -0.5, 'LAGGING'),
    ],
    rowsBySector,
    historyBySymbol,
    niftyBenchmarkBars: niftyBars,
  });

  const auto = enriched.find((s) => s.sector === 'Auto')!;
  const pharma = enriched.find((s) => s.sector === 'Pharma')!;
  for (const item of [auto, pharma]) {
    assert.equal(item.rsRatio, null);
    assert.equal(item.rsMomentum, null);
    assert.equal(item.rrgQuadrant, undefined);
    assert.deepEqual(item.rrgTrail, []);
    assert.equal(typeof item.sectorReturn1mPct, 'number');
    assert.equal(typeof item.turnoverShareShiftPp, 'number');
  }

  const completeBars = dates.map((date, i) => ({ date, close: 25000 * 1.002 ** (i + 1) }));
  const params = {
    sectors: [makeSectorSummary('Auto', 74, 1.2, 'LEADING'), makeSectorSummary('Pharma', 42, -0.5, 'LAGGING')],
    rowsBySector, historyBySymbol, expectedMarketSessionDates: dates,
  };
  const complete = enrichSectorSentimentWithRrgAndFlow({ ...params, niftyBenchmarkBars: completeBars });
  assert.equal(typeof complete[0].rsMomentum, 'number');
  for (const bars of [[], completeBars.slice(0, -1),
    [...completeBars, { ...completeBars[29], close: 1 }]]) {
    const unavailable = enrichSectorSentimentWithRrgAndFlow({ ...params, niftyBenchmarkBars: bars });
    assert.equal(unavailable[0].rrgQuadrant, undefined);
    assert.equal(unavailable[0].rsMomentum, null);
    assert.equal(unavailable[0].sectorReturn1mPct, complete[0].sectorReturn1mPct);
  }

  // A missing latest expected Bhavcopy date cannot silently reuse yesterday's metrics.
  const nextSession = enrichSectorSentimentWithRrgAndFlow({
    ...params, expectedMarketSessionDates: [...dates, '2026-12-01'], niftyBenchmarkBars: completeBars,
  });
  assert.equal(nextSession[0].sectorReturn1mPct, null);
  assert.equal(nextSession[0].turnoverSharePct, null);
  assert.equal(nextSession[0].rrgQuadrant, undefined);

  // Cross-series / duplicate source rows must not inflate money flow or synthetic return.
  const modified = new Map(historyBySymbol);
  const hist = modified.get('AUT1')!;
  modified.set('AUT1', [...hist, { ...hist[29], series: 'BE', turnoverLacs: 999999 }]);
  const conflict = enrichSectorSentimentWithRrgAndFlow({
    ...params, historyBySymbol: modified, niftyBenchmarkBars: completeBars,
  });
  assert.equal(conflict[0].turnoverSharePct, null); // universe coverage falls below five
  assert.equal(conflict[0].rrgQuadrant, undefined);
});

test('reconcileSectorRegimeWithRrg demotes Metals & Mining mismatch and keeps score/regime aligned', () => {
  // Exact Metals & Mining contradiction: score 65 / LEADING vs IMPROVING (rsRatio 99, 1M -6.8%, EMA44 33.3%)
  const metals = reconcileSectorRegimeWithRrg({
    ...makeSectorSummary('Metals & Mining', 65, 1.2, 'LEADING'),
    rrgQuadrant: 'IMPROVING',
    rsRatio: 99,
    rsMomentum: 112.85,
    sectorReturn1mPct: -6.8,
    aboveEma44Pct: 33.3,
  });
  assert.equal(metals.regime, 'NEUTRAL');
  assert.equal(metals.rotationScore, 49);
  assert.equal(metals.rawRegime, 'LEADING');
  assert.equal(metals.rawRotationScore, 65);
  assert.equal(metals.regimeGuardrailFlag, 'RRG_MISMATCH_DEMOTED_IMPROVING_WATCH');

  // IMPROVING with healthy breadth & 1M return -> capped to IMPROVING (<= 59)
  const improvingWatch = reconcileSectorRegimeWithRrg({
    ...makeSectorSummary('Auto', 66, 1.5, 'LEADING'),
    rrgQuadrant: 'IMPROVING',
    rsRatio: 98.5,
    rsMomentum: 104,
    sectorReturn1mPct: 1.4,
    aboveEma44Pct: 60,
  });
  assert.equal(improvingWatch.regime, 'IMPROVING');
  assert.equal(improvingWatch.rotationScore, 59);
  assert.equal(improvingWatch.regimeGuardrailFlag, 'RRG_IMPROVING_WATCH_CAP');

  // LAGGING cannot stay LEADING or IMPROVING
  const laggingCap = reconcileSectorRegimeWithRrg({
    ...makeSectorSummary('Media', 62, 0.2, 'LEADING'),
    rrgQuadrant: 'LAGGING',
    rsRatio: 95,
    rsMomentum: 94,
    sectorReturn1mPct: -7.5,
    aboveEma44Pct: 25,
  });
  assert.equal(laggingCap.regime, 'LAGGING');
  assert.equal(laggingCap.rotationScore, 41);
  assert.equal(laggingCap.regimeGuardrailFlag, 'RRG_LAGGING_CAP');

  // Genuine LEADING sector passes through untouched
  const healthyLeader = reconcileSectorRegimeWithRrg({
    ...makeSectorSummary('Pharma', 74, 2.0, 'LEADING'),
    rrgQuadrant: 'LEADING',
    rsRatio: 103.5,
    rsMomentum: 104.2,
    sectorReturn1mPct: 4.5,
    aboveEma44Pct: 72,
  });
  assert.equal(healthyLeader.regime, 'LEADING');
  assert.equal(healthyLeader.rotationScore, 74);
  assert.equal(healthyLeader.regimeGuardrailFlag, null);
});

