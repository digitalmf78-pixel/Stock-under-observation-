import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import { NsePipelineEngine } from './nsePipeline.ts';
import { writeNseSecurityMasterTestFixture } from '../tests/helpers/nseSecurityMasterFixture.ts';
import type { SignalSessionProcessingRecord } from '../src/types/trading.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isoToBhavDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${MONTHS_SHORT[Number(m) - 1]}-${y}`;
}

function isoToFilename(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `sec_bhavdata_full_${d}${m}${y}.csv`;
}

function listTradingDaysInRange(startIso: string, endIso: string): string[] {
  const cal = loadNseTradingCalendar(process.cwd());
  const out: string[] = [];
  for (let ms = Date.parse(`${startIso}T00:00:00Z`); ms <= Date.parse(`${endIso}T00:00:00Z`); ms += 86_400_000) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
  }
  return out;
}

interface BarSpec {
  symbol: string;
  prevClose: number;
  high: number;
  low: number;
  close: number;
}

function makeOverride(symbol: string, sector = 'Capital Goods'): Record<string, unknown> {
  return {
    symbol,
    asOfDate: '2026-11-27',
    source: 'TestFixture',
    sourceUrl: 'https://example.invalid',
    financialPeriodEnd: '2026-09-30',
    providerSector: sector,
    companyName: `${symbol} Industries Ltd`,
    revenueGrowthPct: 15,
    profitGrowthPct: 18,
    roePct: 16,
    rocePct: 18,
    debtToEquity: 0.2,
    interestCoverage: 8,
    operatingCashFlowInr: 1e9,
    freeCashFlowInr: 5e8,
    trailingPE: 20,
    priceToBook: 3,
    marketCapInr: 5e10,
    enterpriseValueInr: 5e10,
    dividendYieldPct: 1,
    fetchedAtUtc: '2026-11-27T12:00:00Z',
    sources: ['Screener.in'],
  };
}

function writeBhavcopyFile(deliveryDir: string, iso: string, bars: BarSpec[]): void {
  const bhavDate = isoToBhavDate(iso);
  const lines = [CSV_HEADER];
  for (const b of bars) {
    lines.push(
      `${b.symbol}, EQ, ${bhavDate}, ${b.prevClose.toFixed(2)}, ${b.prevClose.toFixed(2)}, ${b.high.toFixed(2)}, ${b.low.toFixed(2)}, ${b.close.toFixed(2)}, ${b.close.toFixed(2)}, ${b.close.toFixed(2)}, 300000, 300.00, 2000, 180000, 60.00`
    );
  }
  fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');
}

function buildEvaluationFixture(options: { omitSessionIndexes?: number[]; omitSymbolSession?: { index: number; symbol: string } } = {}) {
  const allDays = listTradingDaysInRange('2026-10-05', '2026-11-27');
  assert.ok(allDays.length >= 30, `Expected >= 30 trading days, got ${allDays.length}`);
  const days = allDays.slice(allDays.length - 30);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-signal-eval-'));
  const inputsDir = path.join(tmpRoot, 'data', 'inputs');
  const researchDir = path.join(tmpRoot, 'data', 'research');
  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  const sigDir = path.join(tmpRoot, 'data', 'signal_history');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });
  fs.mkdirSync(sigDir, { recursive: true });

  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
    path.join(inputsDir, 'nse_trading_calendar.json')
  );

  const symbols = ['WATCHA', 'WATCHB', 'SKIPA', 'SKIPB', 'WAITA'];
  const overrides: Record<string, Record<string, unknown>> = {};
  for (const sym of symbols) overrides[sym] = makeOverride(sym);
  fs.writeFileSync(
    path.join(researchDir, 'live_fundamental_overrides.json'),
    JSON.stringify(overrides, null, 2),
    'utf-8'
  );

  // Price paths with explicit spikes/crashes immediately after 5D (idx 6), 10D (idx 11), and 20D (idx 21)
  // so any look-ahead leakage across horizons is immediately caught.
  for (let i = 0; i < days.length; i++) {
    const iso = days[i];
    const bars: BarSpec[] = [];

    // WATCHA: base close = 100 on day 0
    // Bars 1..5: high max = 112 (+12%), low min = 97 (-3%), day 5 close = 105 (+5%)
    // Bar 6 (just outside 5D!): high = 180 (+80%), low = 75 (-25%) -> must NOT touch 5D MFE/MAE!
    // Bars 6..10: day 10 close = 110 (+10%)
    // Bar 11 (just outside 10D!): low = 60 (-40%) -> must NOT touch 10D MAE!
    // Bars 11..20: day 20 close = 90 (-10%)
    // Bar 21 (just outside 20D!): high = 300 (+200%) -> must NOT touch 20D MFE!
    let waClose = 100;
    let waHigh = 101;
    let waLow = 99;
    if (i === 2) {
      waClose = 103;
      waHigh = 112;
      waLow = 97;
    } else if (i === 5) {
      waClose = 105;
      waHigh = 106;
      waLow = 101;
    } else if (i === 6) {
      waClose = 115;
      waHigh = 180;
      waLow = 75;
    } else if (i === 10) {
      waClose = 110;
      waHigh = 112;
      waLow = 105;
    } else if (i === 11) {
      waClose = 85;
      waHigh = 95;
      waLow = 60;
    } else if (i === 20) {
      waClose = 90;
      waHigh = 92;
      waLow = 88;
    } else if (i === 21) {
      waClose = 250;
      waHigh = 300;
      waLow = 90;
    } else if (i > 21) {
      // Day 22 signal baseline = 100; bars 23..29 (7 bars): day 27 close = 108 (+8%, 5D matured)
      waClose = i === 22 ? 100 : i === 27 ? 108 : 102;
      waHigh = waClose + 2;
      waLow = waClose - 1;
    }
    bars.push({ symbol: 'WATCHA', prevClose: 100, high: waHigh, low: waLow, close: waClose });

    // WATCHB: Signal on day 17 (12 forward sessions: 5D & 10D matured, 20D pending) + day 27 (2 forward sessions: all pending)
    let wbClose = 200;
    let wbHigh = 202;
    let wbLow = 198;
    if (i === 17) {
      wbClose = 200;
    } else if (i >= 18 && i <= 22) {
      // Bars 1..5 after day 17 -> close 220 (+10%), high max 230 (+15%), low min 190 (-5%)
      wbClose = i === 22 ? 220 : 204;
      wbHigh = i === 19 ? 230 : 206;
      wbLow = i === 20 ? 190 : 198;
    } else if (i >= 23 && i <= 27) {
      // Bars 6..10 after day 17 -> day 27 close = 240 (+20%), low min drops to 180 (-10%)
      wbClose = i === 27 ? 240 : 225;
      wbHigh = i === 27 ? 245 : 228;
      wbLow = i === 25 ? 180 : 220;
    } else if (i > 27) {
      // Bars 11..12 after day 17 (and bars 1..2 after day 27): extreme move must not leak into 10D!
      wbClose = 150;
      wbHigh = 400;
      wbLow = 100;
    }
    bars.push({ symbol: 'WATCHB', prevClose: 200, high: wbHigh, low: wbLow, close: wbClose });

    // SKIPA: base 100 on day 0 -> 5D close 90 (-10%), 10D close 80 (-20%), 20D close 120 (+20%)
    let saClose = 100;
    let saHigh = 102;
    let saLow = 98;
    if (i === 5) saClose = 90;
    else if (i === 10) saClose = 80;
    else if (i === 20) saClose = 120;
    else if (i > 0 && i < 5) saLow = 88;
    else if (i > 5 && i < 10) saLow = 75;
    else if (i > 10 && i < 20) saHigh = 125;
    bars.push({ symbol: 'SKIPA', prevClose: 100, high: saHigh, low: saLow, close: saClose });

    // SKIPB: base 100 on day 0 -> 5D close 95 (-5%), 10D close 130 (+30%), 20D close 140 (+40%)
    let sbClose = 100;
    if (i === 5) sbClose = 95;
    else if (i === 10) sbClose = 130;
    else if (i === 20) sbClose = 140;
    bars.push({ symbol: 'SKIPB', prevClose: 100, high: sbClose + 1, low: sbClose - 2, close: sbClose });

    // WAITA: WAIT_FOR_DATA on day 0 -> should NEVER mix into WATCH or SKIP win rates
    let wtaClose = 100;
    if (i === 5) wtaClose = 50;
    else if (i === 10) wtaClose = 50;
    else if (i === 20) wtaClose = 50;
    bars.push({ symbol: 'WAITA', prevClose: 100, high: 101, low: wtaClose, close: wtaClose });

    if (!options.omitSessionIndexes?.includes(i)) {
      const sessionBars = options.omitSymbolSession?.index === i
        ? bars.filter((bar) => bar.symbol !== options.omitSymbolSession?.symbol)
        : bars;
      writeBhavcopyFile(deliveryDir, iso, sessionBars);
    }
  }

  // Mark all 30 sessions COMPLETED in signal_session_status.json so engine reads our controlled signal_log.csv cleanly
  const sessions: Record<string, SignalSessionProcessingRecord> = {};
  for (const iso of days) {
    sessions[iso] = {
      eodDate: iso,
      status: 'COMPLETED',
      expectedUniverseSize: 5,
      processedSymbolCount: 5,
      generatedSignalCount: 0,
      source: 'LEGACY_SIGNAL_LOG_CSV',
      startedAtUtc: '2026-11-27T12:00:00Z',
      updatedAtUtc: '2026-11-27T12:00:00Z',
      completedAtUtc: '2026-11-27T12:00:00Z',
    };
  }
  fs.writeFileSync(
    path.join(sigDir, 'signal_session_status.json'),
    JSON.stringify({ version: 1, updatedAtUtc: '2026-11-27T12:00:00Z', sessions }, null, 2),
    'utf-8'
  );

  // Build historical signal_log.csv
  const sigHeader =
    'EODDate,TckrSymb,EODWatchlistStatus,DeliveryCategory,LiquidityTier,RVOL,SetupType,TrendClassification,RelativeStrengthNifty,V8Score,EntryZoneLow,EntryZoneHigh,StopLoss,Target/RiskReward,StopDistancePct,SectorStrengthStatus,MarketRegimeStatus,ClsPric';
  const sigRows = [
    // Day 0 (29 forward sessions): all 3 horizons matured
    `${days[0]},WATCHA,WATCH,A_AND_B,Tier 1,2.40,High-Deliv Breakout,Uptrend,1.0,84,99.0,100.5,95.0,115.0 / 3.0R,5.0,PASS,PASS,100.00`,
    // Day 17 (12 forward sessions): 5D & 10D matured, 20D PENDING
    `${days[17]},WATCHB,WATCH,A_ONLY,Tier 1,2.10,21EMA Pullback,Uptrend,1.0,78,198.0,201.0,192.0,224.0 / 3.0R,4.0,PASS,PASS,200.00`,
    // Day 22 (7 forward sessions): 5D matured, 10D & 20D PENDING
    `${days[22]},WATCHA,WATCH,B_ONLY,Tier 2,1.80,High-Deliv Breakout,Uptrend,1.0,74,99.0,100.5,95.0,115.0 / 3.0R,5.0,PASS,PASS,100.00`,
    // Day 27 (2 forward sessions): 5D, 10D, 20D all PENDING
    `${days[27]},WATCHB,WATCH,A_AND_B,Tier 1,2.50,High-Deliv Breakout,Uptrend,1.0,88,198.0,201.0,192.0,224.0 / 3.0R,4.0,PASS,PASS,200.00`,
    // SKIP signals (day 0, 29 forward sessions): both negative at 5D, mixed at 10D, both positive at 20D
    `${days[0]},SKIPA,SKIP,A_ONLY,Tier 2,1.20,No Clear Setup,Bearish,1.0,55,99.0,100.5,90.0,110.0 / 1.0R,10.0,FAIL,PASS,100.00`,
    `${days[0]},SKIPB,SKIP,B_ONLY,Tier 2,1.30,No Clear Setup,Bearish,1.0,62,99.0,100.5,91.0,110.0 / 1.1R,9.0,PASS,FAIL,100.00`,
    // WAIT_FOR_DATA signal (day 0): must not affect WATCH or SKIP win rates
    `${days[0]},WAITA,WAIT_FOR_DATA,A_ONLY,Tier 2,1.50,High-Deliv Breakout,Uptrend,1.0,76,99.0,100.5,95.0,115.0 / 3.0R,5.0,WAIT_FOR_DATA,WAIT_FOR_DATA,100.00`,
  ];
  fs.writeFileSync(
    path.join(sigDir, 'signal_log.csv'),
    `${[sigHeader, ...sigRows].join('\n')}\n`,
    'utf-8'
  );

  writeNseSecurityMasterTestFixture(tmpRoot);
  return { tmpRoot, days };
}

describe('Signal Outcome Evaluation Fixed Horizons & WATCH/SKIP Separation', () => {
  it('computes exact 5D, 10D, and 20D windows with identical Return/MFE/MAE boundaries and zero look-ahead leakage', () => {
    const { tmpRoot, days } = buildEvaluationFixture();
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 50 });
      const byKey = new Map(res.rows.map((r) => [`${r.symbol}:${r.eodDate}`, r]));

      // 1) WATCHA on day 0 (29 forward sessions): all three horizons MATURED, with exact isolated boundaries
      const wa0 = byKey.get(`WATCHA:${days[0]}`);
      assert.ok(wa0, 'Expected WATCHA day 0 signal');
      assert.ok(wa0.evalHorizons, 'Expected evalHorizons object');

      // 5D must NOT see Bar 6 spike (+80% / -25%)!
      assert.equal(wa0.evalHorizons['5D'].status, 'MATURED');
      assert.equal(wa0.evalHorizons['5D'].availableSessions, 5);
      assert.ok(Math.abs((wa0.evalHorizons['5D'].returnPct ?? 0) - 5) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['5D'].mfePct ?? 0) - 12) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['5D'].maePct ?? 0) - -3) < 1e-6);

      // 10D sees Bar 6 (+80% / -25%) + Bar 10 (+10%), must NOT see Bar 11 crash (-40%)!
      assert.equal(wa0.evalHorizons['10D'].status, 'MATURED');
      assert.equal(wa0.evalHorizons['10D'].availableSessions, 10);
      assert.ok(Math.abs((wa0.evalHorizons['10D'].returnPct ?? 0) - 10) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['10D'].mfePct ?? 0) - 80) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['10D'].maePct ?? 0) - -25) < 1e-6);

      // 20D sees Bar 11 crash (-40%) + Bar 20 (-10%), must NOT see Bar 21 spike (+200%)!
      assert.equal(wa0.evalHorizons['20D'].status, 'MATURED');
      assert.equal(wa0.evalHorizons['20D'].availableSessions, 20);
      assert.ok(Math.abs((wa0.evalHorizons['20D'].returnPct ?? 0) - -10) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['20D'].mfePct ?? 0) - 80) < 1e-6);
      assert.ok(Math.abs((wa0.evalHorizons['20D'].maePct ?? 0) - -40) < 1e-6);

      // 2) WATCHB on day 17 (12 forward sessions): 5D & 10D MATURED, 20D PENDING, bar 11..12 extreme move ignored by 10D
      const wb17 = byKey.get(`WATCHB:${days[17]}`);
      assert.ok(wb17?.evalHorizons);
      assert.equal(wb17.evalHorizons['5D'].status, 'MATURED');
      assert.ok(Math.abs((wb17.evalHorizons['5D'].returnPct ?? 0) - 10) < 1e-6);
      assert.ok(Math.abs((wb17.evalHorizons['5D'].mfePct ?? 0) - 15) < 1e-6);
      assert.ok(Math.abs((wb17.evalHorizons['5D'].maePct ?? 0) - -5) < 1e-6);

      assert.equal(wb17.evalHorizons['10D'].status, 'MATURED');
      assert.ok(Math.abs((wb17.evalHorizons['10D'].returnPct ?? 0) - 20) < 1e-6);
      assert.ok(Math.abs((wb17.evalHorizons['10D'].mfePct ?? 0) - 22.5) < 1e-6);
      assert.ok(Math.abs((wb17.evalHorizons['10D'].maePct ?? 0) - -10) < 1e-6);

      assert.equal(wb17.evalHorizons['20D'].status, 'PENDING');
      assert.equal(wb17.evalHorizons['20D'].availableSessions, 12);
      assert.equal(wb17.evalHorizons['20D'].returnPct, null);
      assert.equal(wb17.evalHorizons['20D'].mfePct, null);
      assert.equal(wb17.evalHorizons['20D'].maePct, null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps all outcome horizons pending when a market Bhavcopy session is missing inside the measured window', () => {
    const { tmpRoot, days } = buildEvaluationFixture({ omitSessionIndexes: [2] });
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 300 });
      const signal = res.rows.find((row) => row.symbol === 'WATCHA' && row.eodDate === days[0]);
      assert.ok(signal?.evalHorizons, 'Expected WATCHA day 0 signal with horizon outcomes');
      for (const horizon of ['5D', '10D', '20D'] as const) {
        assert.equal(signal.evalHorizons[horizon].status, 'PENDING');
        assert.equal(signal.evalHorizons[horizon].returnPct, null);
        assert.equal(signal.evalHorizons[horizon].mfePct, null);
        assert.equal(signal.evalHorizons[horizon].maePct, null);
      }
      assert.equal(signal.evalHorizons['5D'].availableSessions, 2);
      assert.equal(signal.evalHorizons['10D'].availableSessions, 2);
      assert.equal(signal.evalHorizons['20D'].availableSessions, 2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps outcomes pending when the symbol EQ bar is missing although the market Bhavcopy file exists', () => {
    const { tmpRoot, days } = buildEvaluationFixture({
      omitSymbolSession: { index: 2, symbol: 'WATCHA' },
    });
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 300 });
      const signal = res.rows.find((row) => row.symbol === 'WATCHA' && row.eodDate === days[0]);
      assert.ok(signal?.evalHorizons, 'Expected WATCHA day 0 signal with horizon outcomes');
      for (const horizon of ['5D', '10D', '20D'] as const) {
        assert.equal(signal.evalHorizons[horizon].status, 'PENDING');
        assert.equal(signal.evalHorizons[horizon].returnPct, null);
        assert.equal(signal.evalHorizons[horizon].mfePct, null);
        assert.equal(signal.evalHorizons[horizon].maePct, null);
        assert.equal(signal.evalHorizons[horizon].availableSessions, 2);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('preserves a complete 5D outcome but keeps longer horizons pending when a later market session is missing', () => {
    const { tmpRoot, days } = buildEvaluationFixture({ omitSessionIndexes: [7] });
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 300 });
      const signal = res.rows.find((row) => row.symbol === 'WATCHA' && row.eodDate === days[0]);
      assert.ok(signal?.evalHorizons, 'Expected WATCHA day 0 signal with horizon outcomes');
      assert.equal(signal.evalHorizons['5D'].status, 'MATURED');
      assert.equal(signal.evalHorizons['5D'].returnPct, 5);
      for (const horizon of ['10D', '20D'] as const) {
        assert.equal(signal.evalHorizons[horizon].status, 'PENDING');
        assert.equal(signal.evalHorizons[horizon].returnPct, null);
      }
      assert.equal(signal.evalHorizons['10D'].availableSessions, 7);
      assert.equal(signal.evalHorizons['20D'].availableSessions, 7);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('marks unmatured signals as PENDING across horizons and excludes them from matured statistics', () => {
    const { tmpRoot, days } = buildEvaluationFixture();
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 50 });
      const byKey = new Map(res.rows.map((r) => [`${r.symbol}:${r.eodDate}`, r]));

      // WATCHA on day 22 (7 forward sessions): 5D matured, 10D & 20D PENDING
      const wa22 = byKey.get(`WATCHA:${days[22]}`);
      assert.ok(wa22?.evalHorizons);
      assert.equal(wa22.evalHorizons['5D'].status, 'MATURED');
      assert.ok(Math.abs((wa22.evalHorizons['5D'].returnPct ?? 0) - 8) < 1e-6);
      assert.equal(wa22.evalHorizons['10D'].status, 'PENDING');
      assert.equal(wa22.evalHorizons['10D'].availableSessions, 7);
      assert.equal(wa22.evalHorizons['10D'].returnPct, null);
      assert.equal(wa22.evalHorizons['20D'].status, 'PENDING');
      assert.equal(wa22.evalHorizons['20D'].availableSessions, 7);
      assert.equal(wa22.evalHorizons['20D'].returnPct, null);

      // WATCHB on day 27 (2 forward sessions): all horizons PENDING
      const wb27 = byKey.get(`WATCHB:${days[27]}`);
      assert.ok(wb27?.evalHorizons);
      assert.equal(wb27.evalStatus, 'PENDING');
      assert.equal(wb27.evalSessionsAfter, 0);
      assert.equal(wb27.evalReturnPct, null);
      assert.equal(wb27.evalMfePct, null);
      assert.equal(wb27.evalMaePct, null);
      for (const h of ['5D', '10D', '20D'] as const) {
        assert.equal(wb27.evalHorizons[h].status, 'PENDING');
        assert.equal(wb27.evalHorizons[h].availableSessions, 2);
        assert.equal(wb27.evalHorizons[h].returnPct, null);
        assert.equal(wb27.evalHorizons[h].mfePct, null);
        assert.equal(wb27.evalHorizons[h].maePct, null);
      }

      // Check exact matured vs pending counts in WATCH summary per horizon
      const watch = res.summary.watch;
      assert.equal(watch.totalCount, 4);
      assert.equal(watch.horizons['5D'].maturedCount, 3);
      assert.equal(watch.horizons['5D'].pendingCount, 1);
      assert.equal(watch.horizons['10D'].maturedCount, 2);
      assert.equal(watch.horizons['10D'].pendingCount, 2);
      assert.equal(watch.horizons['20D'].maturedCount, 1);
      assert.equal(watch.horizons['20D'].pendingCount, 3);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strictly separates WATCH vs SKIP win rates and preserves original signal attributes', () => {
    const { tmpRoot, days } = buildEvaluationFixture();
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const res = engine.querySignals({ limit: 50 });
      const { summary, rows } = res;

      assert.equal(summary.total, 7);
      assert.equal(summary.watchTotal, 4);
      assert.equal(summary.skipTotal, 2);
      assert.equal(summary.waitTotal, 1);

      // Filtered table totals and limited rows must not alter the all-history summary.
      const filtered = engine.querySignals({
        q: 'SKIP',
        date: days[0],
        setup: 'No Clear Setup',
        delivery: 'A',
        limit: 1,
      });
      assert.equal(filtered.total, 1);
      assert.equal(filtered.rows.length, 1);
      assert.equal(filtered.rows[0].symbol, 'SKIPA');
      assert.equal(filtered.summary.total, 7);
      assert.equal(filtered.summary.watchTotal, 4);
      assert.equal(filtered.summary.skipTotal, 2);
      assert.equal(filtered.summary.waitTotal, 1);

      // On 5D: WATCH has 3/3 positive (100% win rate); SKIP has 0/2 positive (0% win rate)
      assert.equal(summary.watch.horizons['5D'].maturedCount, 3);
      assert.equal(summary.watch.horizons['5D'].positiveReturnCount, 3);
      assert.ok(Math.abs((summary.watch.horizons['5D'].winRatePct ?? -1) - 100) < 1e-6);
      assert.ok(Math.abs((summary.watch.horizons['5D'].avgReturnPct ?? 0) - (5 + 10 + 8) / 3) < 1e-6);

      assert.equal(summary.skip.horizons['5D'].maturedCount, 2);
      assert.equal(summary.skip.horizons['5D'].positiveReturnCount, 0);
      assert.ok(Math.abs((summary.skip.horizons['5D'].winRatePct ?? -1) - 0) < 1e-6);
      assert.ok(Math.abs((summary.skip.horizons['5D'].avgReturnPct ?? 0) - (-10 + -5) / 2) < 1e-6);

      // Top-level summary fields must reflect WATCH 5D only (100%), NEVER combined WATCH+SKIP (60% or 50%)
      assert.equal(summary.evaluatedCount, 3);
      assert.equal(summary.positiveReturnCount, 3);
      assert.ok(Math.abs((summary.winRatePct ?? -1) - 100) < 1e-6);

      // On 10D: WATCH 2/2 positive (100%), SKIP 1/2 positive (50%)
      assert.ok(Math.abs((summary.watch.horizons['10D'].winRatePct ?? -1) - 100) < 1e-6);
      assert.ok(Math.abs((summary.skip.horizons['10D'].winRatePct ?? -1) - 50) < 1e-6);

      // On 20D: WATCH 0/1 positive (0%), SKIP 2/2 positive (100%)
      assert.equal(summary.watch.horizons['20D'].maturedCount, 1);
      assert.ok(Math.abs((summary.watch.horizons['20D'].winRatePct ?? -1) - 0) < 1e-6);
      assert.equal(summary.skip.horizons['20D'].maturedCount, 2);
      assert.ok(Math.abs((summary.skip.horizons['20D'].winRatePct ?? -1) - 100) < 1e-6);

      // Original signal attributes remain intact
      const watchA0 = rows.find((r) => r.symbol === 'WATCHA' && r.eodDate === days[0]);
      assert.ok(watchA0);
      assert.equal(watchA0.watchlistStatus, 'WATCH');
      assert.equal(watchA0.setupType, 'High-Deliv Breakout');
      assert.equal(watchA0.v8Score, 84);
      assert.equal(watchA0.rvol, 2.4);
      assert.equal(watchA0.closePrice, 100);
      assert.equal(watchA0.entryZoneLow, 99);
      assert.equal(watchA0.entryZoneHigh, 100.5);
      assert.equal(watchA0.stopLoss, 95);
      assert.equal(watchA0.skipReasons.length, 0);

      const skipA0 = rows.find((r) => r.symbol === 'SKIPA' && r.eodDate === days[0]);
      assert.ok(skipA0);
      assert.equal(skipA0.watchlistStatus, 'SKIP');
      assert.ok(skipA0.skipReasons.includes('Sector FAIL'));
      assert.ok(skipA0.skipReasons.includes('Score < 70'));

      const expectedSkipReasonCounts = new Map<string, number>();
      for (const row of rows.filter((item) => item.watchlistStatus === 'SKIP')) {
        for (const reason of row.skipReasons) {
          expectedSkipReasonCounts.set(reason, (expectedSkipReasonCounts.get(reason) ?? 0) + 1);
        }
      }
      const actualSkipReasonCounts = new Map(
        summary.rejectionBreakdown.map((item) => [item.reason, item.count])
      );
      assert.deepEqual(
        [...actualSkipReasonCounts.entries()].sort(([a], [b]) => a.localeCompare(b)),
        [...expectedSkipReasonCounts.entries()].sort(([a], [b]) => a.localeCompare(b))
      );
      assert.ok(
        !summary.rejectionBreakdown.some((item) => item.reason.includes('WAIT_FOR_DATA')),
        'WAIT_FOR_DATA diagnostics must not be counted as SKIP rejections'
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps async pipeline warmup outcome summaries identical to the sync query path', async () => {
    const { tmpRoot, days } = buildEvaluationFixture();
    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      await engine.ensureLoadedAsync();
      const res = engine.querySignals({ limit: 50 });
      assert.equal(res.summary.total, 7);
      assert.equal(res.summary.watchTotal, 4);
      assert.equal(res.summary.skipTotal, 2);
      assert.equal(res.summary.waitTotal, 1);
      const asyncExpectedSkipReasons = new Map<string, number>();
      for (const row of res.rows.filter((item) => item.watchlistStatus === 'SKIP')) {
        for (const reason of row.skipReasons) {
          asyncExpectedSkipReasons.set(reason, (asyncExpectedSkipReasons.get(reason) ?? 0) + 1);
        }
      }
      assert.deepEqual(
        res.summary.rejectionBreakdown.map((item) => [item.reason, item.count]).sort(([a], [b]) => String(a).localeCompare(String(b))),
        [...asyncExpectedSkipReasons.entries()].sort(([a], [b]) => a.localeCompare(b))
      );
      assert.equal(res.summary.watch.horizons['5D'].maturedCount, 3);
      assert.equal(res.summary.watch.horizons['5D'].pendingCount, 1);
      assert.equal(res.summary.skip.horizons['5D'].maturedCount, 2);
      assert.equal(res.summary.skip.horizons['5D'].positiveReturnCount, 0);
      assert.ok(Math.abs((res.summary.watch.horizons['5D'].winRatePct ?? -1) - 100) < 1e-6);
      assert.ok(Math.abs((res.summary.skip.horizons['5D'].winRatePct ?? -1) - 0) < 1e-6);
      const watchA = res.rows.find((row) => row.symbol === 'WATCHA' && row.eodDate === days[0]);
      assert.ok(watchA?.evalHorizons);
      assert.equal(watchA.evalHorizons['5D'].status, 'MATURED');
      assert.ok(Math.abs((watchA.evalHorizons['5D'].returnPct ?? 0) - 5) < 1e-6);
      assert.equal(watchA.evalHorizons['20D'].status, 'MATURED');
      const pending = res.rows.find((row) => row.symbol === 'WATCHB' && row.eodDate === days[27]);
      assert.ok(pending?.evalHorizons);
      assert.equal(pending.evalHorizons['5D'].status, 'PENDING');
      assert.equal(pending.evalHorizons['5D'].returnPct, null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('excludes BE/BZ bars from EQ signal outcome session counts', () => {
    const { tmpRoot, days } = buildEvaluationFixture();
    try {
      // Make every future WATCHA session non-EQ (BE then BZ).
      // No non-EQ bar may mature an EQ-origin signal outcome.
      for (const iso of days.slice(1, 13)) {
        const filePath = path.join(tmpRoot, 'data', 'cache', 'delivery', isoToFilename(iso));
        const csv = fs.readFileSync(filePath, 'utf-8');
        const next = csv.replace(/^WATCHA, EQ,/m, 'WATCHA, BE,');
        assert.notEqual(next, csv, `Expected WATCHA EQ row on ${iso}`);
        fs.writeFileSync(filePath, next, 'utf-8');
      }
      for (const iso of days.slice(13)) {
        const filePath = path.join(tmpRoot, 'data', 'cache', 'delivery', isoToFilename(iso));
        const csv = fs.readFileSync(filePath, 'utf-8');
        const next = csv.replace(/^WATCHA, EQ,/m, 'WATCHA, BZ,');
        assert.notEqual(next, csv, `Expected WATCHA EQ row on ${iso}`);
        fs.writeFileSync(filePath, next, 'utf-8');
      }

      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: days[days.length - 1],
        asOfEodClosed: true,
        minRows: 5,
        minSessions: 30,
      });
      const parsedFutureBars = engine.getHistoryForSymbol('WATCHA').filter((bar) => bar.date > days[0]);
      assert.ok(parsedFutureBars.length > 0, 'Expected parsed future WATCHA history');
      assert.ok(
        parsedFutureBars.every((bar) => bar.series === 'BE' || bar.series === 'BZ'),
        `Expected only BE/BZ future bars, got ${parsedFutureBars.map((bar) => bar.series).join(',')}`
      );
      const res = engine.querySignals({ limit: 300 });
      const signal = res.rows.find((row) => row.symbol === 'WATCHA' && row.eodDate === days[0]);
      assert.ok(signal?.evalHorizons, 'Expected WATCHA day 0 signal with horizon outcomes');
      assert.equal(signal.evalHorizons['5D'].status, 'PENDING');
      assert.equal(signal.evalHorizons['5D'].availableSessions, 0);
      assert.equal(signal.evalHorizons['5D'].returnPct, null);
      assert.equal(signal.evalHorizons['10D'].status, 'PENDING');
      assert.equal(signal.evalHorizons['20D'].status, 'PENDING');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

});
