import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import { evaluateSectorStrengthStatus, NsePipelineEngine } from './nsePipeline.ts';
import { NSE_SECURITY_MASTER_SOURCES } from './nseSecurityMaster.ts';


describe('evaluateSectorStrengthStatus', () => {
  it('requires at least 3 valid observations independently for A/D breadth and 5D return evidence', () => {
    // One valid A/D observation and one valid 5D return must never qualify a sector.
    assert.equal(evaluateSectorStrengthStatus(1, 0, 0.8, 1), 'UNKNOWN');

    // Three valid A/D observations can independently support the existing >=45% breadth rule.
    assert.equal(evaluateSectorStrengthStatus(2, 1, 0, 0), 'PASS');

    // Three valid 5D returns can independently support the existing positive-return rule.
    assert.equal(evaluateSectorStrengthStatus(0, 0, 1.5, 3), 'PASS');

    // A negative result is FAIL only when both evidence branches have enough valid observations.
    assert.equal(evaluateSectorStrengthStatus(1, 2, -1.5, 3), 'FAIL');

    // If only one branch is sufficiently sampled and it is negative, the other branch is unknown.
    assert.equal(evaluateSectorStrengthStatus(1, 2, 0, 1), 'UNKNOWN');
  });

  it('rejects invalid or non-finite evidence instead of treating it as a valid observation', () => {
    assert.equal(evaluateSectorStrengthStatus(Number.NaN, 2, 1, 3), 'PASS');
    assert.equal(evaluateSectorStrengthStatus(2, 1, Number.POSITIVE_INFINITY, 3), 'PASS');
    assert.equal(evaluateSectorStrengthStatus(1, 0, Number.NaN, 1), 'UNKNOWN');
    assert.equal(evaluateSectorStrengthStatus(-1, 4, 1, 3), 'PASS');
    assert.equal(evaluateSectorStrengthStatus(1, 0, 1, 2.5), 'UNKNOWN');
  });
});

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

interface SyntheticRowSpec {
  symbol: string;
  series?: string;
  prevClose: number;
  close: number;
  volume: number;
  turnoverLacs: number;
  delivQty: number;
  delivPer: number;
}

function createTempPipelineRoot(
  tradingDays: string[],
  rowBuilder: (iso: string, dayIdx: number, totalDays: number) => SyntheticRowSpec[],
  overrides: Record<string, Record<string, unknown>>,
  securityMasterExclusions: string[] = []
): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-regime-univ-'));
  const inputsDir = path.join(tmpRoot, 'data', 'inputs');
  const researchDir = path.join(tmpRoot, 'data', 'research');
  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });

  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
    path.join(inputsDir, 'nse_trading_calendar.json')
  );
  fs.writeFileSync(
    path.join(researchDir, 'live_fundamental_overrides.json'),
    JSON.stringify(overrides, null, 2),
    'utf-8'
  );

  const securityRows = new Map<string, { symbol: string; companyName: string; series: string; isin: string; instrumentType: 'EQUITY' | 'ETF' | 'REIT' | 'INVIT' }>();
  for (let dayIdx = 0; dayIdx < tradingDays.length; dayIdx++) {
    for (const spec of rowBuilder(tradingDays[dayIdx], dayIdx, tradingDays.length)) {
      const symbol = spec.symbol.trim().toUpperCase();
      if (securityMasterExclusions.includes(symbol)) continue;
      const override = overrides[symbol] ?? {};
      const rawType = String(override.instrumentType ?? override.InstrumentType ?? 'EQUITY').trim().toUpperCase();
      if (['SME', 'SME_EQUITY', 'SME_IPO', 'UNKNOWN'].includes(rawType)) continue;
      const instrumentType = rawType === 'ETF' ? 'ETF' : rawType === 'REIT' ? 'REIT' : rawType === 'INVIT' ? 'INVIT' : 'EQUITY';
      securityRows.set(symbol, {
        symbol,
        companyName: String(override.companyName ?? symbol),
        series: spec.series ?? 'EQ',
        isin: '',
        instrumentType,
      });
    }
  }
  const masterRecords = Array.from(securityRows.values());
  for (let i = 0; i < 1000; i++) {
    masterRecords.push({ symbol: 'TESTMASTER' + String(i).padStart(4, '0'), companyName: 'Test master fixture', series: 'EQ', isin: '', instrumentType: 'EQUITY' });
  }
  masterRecords.push(
    { symbol: 'TEST_ETF', companyName: 'Test ETF', series: '', isin: '', instrumentType: 'ETF' },
    { symbol: 'TEST_REIT', companyName: 'Test REIT', series: '', isin: '', instrumentType: 'REIT' },
    { symbol: 'TEST_INVIT', companyName: 'Test InvIT', series: '', isin: '', instrumentType: 'INVIT' }
  );
  const counts = {
    equity: masterRecords.filter((r) => r.instrumentType === 'EQUITY').length,
    etf: masterRecords.filter((r) => r.instrumentType === 'ETF').length,
    reit: masterRecords.filter((r) => r.instrumentType === 'REIT').length,
    invit: masterRecords.filter((r) => r.instrumentType === 'INVIT').length,
  };
  fs.writeFileSync(
    path.join(inputsDir, 'nse_security_master.json'),
    JSON.stringify({ schemaVersion: 1, fetchedAtUtc: new Date().toISOString(), sources: NSE_SECURITY_MASTER_SOURCES, counts, records: masterRecords }, null, 2),
    'utf-8'
  );

  for (let dayIdx = 0; dayIdx < tradingDays.length; dayIdx++) {
    const iso = tradingDays[dayIdx];
    const bhavDate = isoToBhavDate(iso);
    const specs = rowBuilder(iso, dayIdx, tradingDays.length);
    const lines = [CSV_HEADER];
    for (const s of specs) {
      const series = s.series ?? 'EQ';
      const high = Math.max(s.prevClose, s.close) * 1.01;
      const low = Math.min(s.prevClose, s.close) * 0.99;
      lines.push(
        `${s.symbol}, ${series}, ${bhavDate}, ${s.prevClose.toFixed(2)}, ${s.prevClose.toFixed(2)}, ${high.toFixed(2)}, ${low.toFixed(2)}, ${s.close.toFixed(2)}, ${s.close.toFixed(2)}, ${s.close.toFixed(2)}, ${Math.round(s.volume)}, ${s.turnoverLacs.toFixed(2)}, 2000, ${Math.round(s.delivQty)}, ${s.delivPer.toFixed(2)}`
      );
    }
    fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');
  }

  return tmpRoot;
}

function makeOverride(
  symbol: string,
  companyName: string,
  providerSector: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    symbol,
    asOfDate: '2026-11-27',
    source: 'TestFixture',
    sourceUrl: 'https://example.invalid',
    financialPeriodEnd: '2026-09-30',
    providerSector,
    companyName,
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
    ...extra,
  };
}

describe('Market & Sector Regime Gating, Mainboard Universe Validation & Sentiment Wording', () => {
  const tradingDays = listTradingDaysInRange('2026-10-01', '2026-11-27');
  const latestIso = tradingDays[tradingDays.length - 1];

  it('rejects missing or insufficient sector metadata as UNKNOWN with 0 V8 sector points (never PASS)', () => {
    const overrides: Record<string, Record<string, unknown>> = {
      NOSECTOR_HERO: makeOverride('NOSECTOR_HERO', 'No Sector Hero Ltd', ''),
      TINYSEC_HERO: makeOverride('TINYSEC_HERO', 'Tiny Sector Hero Ltd', 'Specialty Chemicals'),
      TINYSEC_PEER: makeOverride('TINYSEC_PEER', 'Tiny Sector Peer Ltd', 'Specialty Chemicals'),
    };
    for (let i = 1; i <= 10; i++) {
      const sym = `MKT${String(i).padStart(2, '0')}`;
      overrides[sym] = makeOverride(sym, `Market Stock ${i} Ltd`, 'Capital Goods');
    }

    const tmpRoot = createTempPipelineRoot(
      tradingDays,
      (_iso, dayIdx, total) => {
        const isLast = dayIdx === total - 1;
        const rows: SyntheticRowSpec[] = [];
        // Both heroes qualify strictly on Delivery A+B, Liquidity, EMA21, RSI (around 60), RVOL (>2x), DelivQtyRatio (>=1.5x)
        for (const hero of ['NOSECTOR_HERO', 'TINYSEC_HERO']) {
          const prev = 100 + dayIdx * 0.4;
          const close = isLast ? prev * 1.015 : prev + 0.4;
          rows.push({
            symbol: hero,
            prevClose: prev,
            close,
            volume: isLast ? 500000 : 150000,
            turnoverLacs: isLast ? 1500 : 1200,
            delivQty: isLast ? 400000 : 110000,
            delivPer: 75,
          });
        }
        rows.push({
          symbol: 'TINYSEC_PEER',
          prevClose: 100,
          close: 103,
          volume: 150000,
          turnoverLacs: 300,
          delivQty: 80000,
          delivPer: 55,
        });
        for (let i = 1; i <= 10; i++) {
          const sym = `MKT${String(i).padStart(2, '0')}`;
          rows.push({
            symbol: sym,
            prevClose: 100,
            close: 102,
            volume: 120000,
            turnoverLacs: 250,
            delivQty: 50000,
            delivPer: 42,
          });
        }
        return rows;
      },
      overrides
    );

    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 10,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();

      const sigNoSec = engine.querySignals({ q: 'NOSECTOR_HERO', date: latestIso }).rows[0];
      assert.ok(sigNoSec, 'Expected signal entry for NOSECTOR_HERO');
      assert.equal(sigNoSec.marketRegimeStatus, 'PASS');
      assert.equal(sigNoSec.sectorStrengthStatus, 'UNKNOWN');
      assert.equal(sigNoSec.watchlistStatus, 'SKIP');
      assert.ok(sigNoSec.skipReasons.includes('Sector UNKNOWN'));
      // Max score without sector +5 is 95 (25+15+15+10+15+10 + 0 sector + 5 market = 95, never 100)
      assert.ok((sigNoSec.v8Score ?? 0) <= 95, `Expected 0 sector points, got v8Score=${sigNoSec.v8Score}`);

      const sigTinySec = engine.querySignals({ q: 'TINYSEC_HERO', date: latestIso }).rows[0];
      assert.ok(sigTinySec, 'Expected signal entry for TINYSEC_HERO (<3 sector peers)');
      assert.equal(sigTinySec.sectorStrengthStatus, 'UNKNOWN');
      assert.equal(sigTinySec.watchlistStatus, 'SKIP');
      assert.ok(sigTinySec.skipReasons.includes('Sector UNKNOWN'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('sets marketRegimeStatus and sectorStrengthStatus to UNKNOWN on zero advancers/decliners or tiny market sample (never 50/PASS)', () => {
    const overrides: Record<string, Record<string, unknown>> = {};
    for (let i = 1; i <= 6; i++) {
      const sym = `FLAT${i}`;
      overrides[sym] = makeOverride(sym, `Flat Equity ${i} Ltd`, 'Metals & Mining');
    }

    const tmpRoot = createTempPipelineRoot(
      tradingDays,
      (_iso, dayIdx, total) => {
        const isLast = dayIdx === total - 1;
        return Array.from({ length: 6 }, (_, idx) => {
          const sym = `FLAT${idx + 1}`;
          // Zero price change on every session (prevClose === close) -> marketAdv === 0 && marketDec === 0!
          // FLAT1 has strong delivery A+B & high RVOL on the last session
          return {
            symbol: sym,
            prevClose: 100,
            close: 100,
            volume: idx === 0 && isLast ? 450000 : 120000,
            turnoverLacs: idx === 0 ? 1200 : 250,
            delivQty: idx === 0 && isLast ? 340000 : 85000,
            delivPer: idx === 0 ? 75 : 50,
          };
        });
      },
      overrides
    );

    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();

      const flatSig = engine.querySignals({ q: 'FLAT1', date: latestIso }).rows[0];
      assert.ok(flatSig, 'Expected signal for FLAT1');
      assert.equal(flatSig.marketRegimeStatus, 'UNKNOWN');
      assert.equal(flatSig.sectorStrengthStatus, 'UNKNOWN');
      assert.equal(flatSig.watchlistStatus, 'SKIP');
      assert.ok(flatSig.skipReasons.includes('Regime UNKNOWN'));
      assert.ok(flatSig.skipReasons.includes('Sector UNKNOWN'));
      // Neither market (+5) nor sector (+5) may grant points
      assert.ok((flatSig.v8Score ?? 0) <= 90, `Expected 0 regime/sector points, got ${flatSig.v8Score}`);

      // Also test insufficient market sample (< 5 A/D stocks)
      const tinyOverrides: Record<string, Record<string, unknown>> = {
        SOLO1: makeOverride('SOLO1', 'Solo One Ltd', 'IT Services'),
        SOLO2: makeOverride('SOLO2', 'Solo Two Ltd', 'IT Services'),
        SOLO3: makeOverride('SOLO3', 'Solo Three Ltd', 'IT Services'),
      };
      const tinyRoot = createTempPipelineRoot(
        tradingDays,
        (_iso, dayIdx, total) => {
          const isLast = dayIdx === total - 1;
          return ['SOLO1', 'SOLO2', 'SOLO3'].map((sym, idx) => ({
            symbol: sym,
            prevClose: 100 + dayIdx * 0.3,
            close: 100 + dayIdx * 0.3 + (isLast ? 1.5 : 0.3),
            volume: idx === 0 && isLast ? 450000 : 120000,
            turnoverLacs: 1200,
            delivQty: idx === 0 && isLast ? 340000 : 85000,
            delivPer: 74,
          }));
        },
        tinyOverrides
      );
      try {
        const tinyEngine = new NsePipelineEngine({
          rootDir: tinyRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 3,
          minSessions: tradingDays.length,
        });
        tinyEngine.ensureLoaded();
        const soloSig = tinyEngine.querySignals({ q: 'SOLO1', date: latestIso }).rows[0];
        assert.ok(soloSig);
        assert.equal(soloSig.marketRegimeStatus, 'UNKNOWN');
        assert.equal(soloSig.sectorStrengthStatus, 'PASS');
        assert.equal(soloSig.watchlistStatus, 'SKIP');
        assert.ok(soloSig.skipReasons.includes('Regime UNKNOWN'));
      } finally {
        fs.rmSync(tinyRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('passes valid market & sector gates cleanly, qualifies WATCH, and blocks WAIT_FOR_DATA on incomplete history or stale CSV WATCH rows', () => {
    const overrides: Record<string, Record<string, unknown>> = {};
    for (let i = 1; i <= 6; i++) {
      const sym = `GOOD${i}`;
      overrides[sym] = makeOverride(sym, `Good Stock ${i} Ltd`, 'Pharmaceuticals');
    }

    const tmpRoot = createTempPipelineRoot(
      tradingDays,
      (_iso, dayIdx, total) => {
        const isLast = dayIdx === total - 1;
        return Array.from({ length: 6 }, (_, idx) => {
          const sym = `GOOD${idx + 1}`;
          // Keep the long-term trend constructive but include realistic pullbacks.
          // A monotonic +0.4 close every session drives RSI to 100 and invalidates
          // the intended WATCH fixture (RSI must remain inside the 45-78 band).
          const closeAt = (sessionIdx: number) =>
            100 + sessionIdx * 0.35 + Math.sin(sessionIdx * 1.7) * 1.2;
          const prev = dayIdx === 0 ? 100 : closeAt(dayIdx - 1);
          const close = isLast ? prev * 1.015 : closeAt(dayIdx);
          return {
            symbol: sym,
            prevClose: prev,
            close,
            volume: idx === 0 && isLast ? 500000 : 150000,
            turnoverLacs: 1400,
            delivQty: idx === 0 && isLast ? 375000 : 112500,
            delivPer: 75,
          };
        });
      },
      overrides
    );

    try {
      // 1. Valid data -> PASS + PASS -> WATCH (and V8 score includes both +5 gates)
      const validEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      validEngine.ensureLoaded();
      const goodSig = validEngine.querySignals({ q: 'GOOD1', date: latestIso }).rows[0];
      assert.ok(goodSig, 'Expected GOOD1 signal');
      assert.equal(goodSig.marketRegimeStatus, 'PASS');
      assert.equal(goodSig.sectorStrengthStatus, 'PASS');
      assert.equal(goodSig.watchlistStatus, 'WATCH');
      assert.equal(goodSig.skipReasons.length, 0);
      assert.ok((goodSig.v8Score ?? 0) >= 85);

      // 2. Stale CSV row marked WATCH with UNKNOWN gate must be downgraded and rejected by loadRawSignals
      const sigDir = path.join(tmpRoot, 'data', 'signal_history');
      fs.mkdirSync(sigDir, { recursive: true });
      fs.writeFileSync(
        path.join(sigDir, 'signal_log.csv'),
        [
          'EODDate,TckrSymb,EODWatchlistStatus,DeliveryCategory,LiquidityTier,RVOL,SetupType,TrendClassification,RelativeStrengthNifty,V8Score,EntryZoneLow,EntryZoneHigh,StopLoss,Target/RiskReward,StopDistancePct,SectorStrengthStatus,MarketRegimeStatus,ClsPric',
          `${tradingDays[tradingDays.length - 2]},GOOD2,WATCH,A_AND_B,STRONG,2.1,Breakout,Bullish (Close > EMA21),,85,100,101,96,110 / 2.0R,4.0,UNKNOWN,PASS,101`,
        ].join('\n'),
        'utf-8'
      );
      validEngine.reload();
      const coerced = validEngine
        .querySignals({ q: 'GOOD2', date: tradingDays[tradingDays.length - 2] })
        .rows[0];
      assert.ok(coerced);
      assert.equal(coerced.sectorStrengthStatus, 'UNKNOWN');
      assert.equal(coerced.watchlistStatus, 'SKIP');
      assert.ok(coerced.skipReasons.includes('Sector UNKNOWN'));

      // 3. Remove latest Bhavcopy file -> incomplete recent history triggers WAIT_FOR_DATA & blocks silent signals/classifications
      fs.unlinkSync(path.join(tmpRoot, 'data', 'cache', 'delivery', isoToFilename(latestIso)));
      const incompleteEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      incompleteEngine.ensureLoaded();
      assert.equal(incompleteEngine.isRecentHistoryComplete(), false);
      assert.equal(
        incompleteEngine.querySignals({ date: tradingDays[tradingDays.length - 2] }).rows.filter((r) => r.watchlistStatus === 'WATCH').length,
        0
      );
      const incompleteRow = incompleteEngine.getAllScreenerRows().find((r) => r.symbol === 'GOOD1');
      assert.ok(incompleteRow);
      assert.equal(incompleteRow.deliveryCategory, 'WAIT_FOR_DATA');
      assert.equal(incompleteRow.swingTier, 'NONE');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces Mainboard universe validation: preserves valid EQ/BE/BZ equities, rejects ETF/SME/REIT/InvIT/RE and unknown classifications', () => {
    const overrides: Record<string, Record<string, unknown>> = {
      VALID_EQ: makeOverride('VALID_EQ', 'Valid Engineering Ltd', 'Industrials', { instrumentType: 'EQUITY' }),
      VALID_TRUST_CORP: makeOverride('VALID_TRUST_CORP', 'Master Corporate Trust Limited', 'Financial Services'),
      VALID_BE: makeOverride('VALID_BE', 'Valid Trade To Trade Ltd', 'Chemicals'),
      VALID_BZ: makeOverride('VALID_BZ', 'Valid Z Category Ltd', 'Textiles'),
      AUTH_ETF: makeOverride('AUTH_ETF', 'Sample Broad Market Index', 'Financial Services', { instrumentType: 'ETF' }),
      AUTH_SME: makeOverride('AUTH_SME', 'Sample Emerge Small Co Ltd', 'Industrials', { instrumentType: 'SME' }),
      NAME_REIT: makeOverride('NAME_REIT', 'Sample Commercial REIT', 'Real Estate'),
      NAME_INVIT: makeOverride('NAME_INVIT', 'Sample Highway InvIT', 'Infrastructure'),
      INST_UNKNOWN: makeOverride('INST_UNKNOWN', 'Explicit Unknown Ltd', 'Industrials', { instrumentType: 'UNKNOWN' }),
      // NO_META_EQ intentionally omitted from overrides/XBRL/BSE -> unknown classification!
      // UNLISTED_RE3 intentionally omitted + -RE3 rights entitlement suffix
    };

    const tmpRoot = createTempPipelineRoot(
      listTradingDaysInRange('2026-09-01', latestIso),
      (_iso, dayIdx, total) => {
        const isLast = dayIdx === total - 1;
        const baseSpec = (symbol: string, series = 'EQ'): SyntheticRowSpec => ({
          symbol,
          series,
          prevClose: 100 + dayIdx * 0.4,
          close: isLast ? (100 + dayIdx * 0.4) * 1.02 : 100 + dayIdx * 0.4 + 0.4,
          volume: isLast ? 500000 : 140000,
          turnoverLacs: 1400,
          delivQty: isLast ? 370000 : 103600,
          delivPer: 74,
        });
        return [
          baseSpec('VALID_EQ', 'EQ'),
          baseSpec('VALID_TRUST_CORP', 'EQ'),
          baseSpec('VALID_BE', 'BE'),
          baseSpec('VALID_BZ', 'BZ'),
          baseSpec('AUTH_ETF', 'EQ'),
          baseSpec('AUTH_SME', 'EQ'),
          baseSpec('NAME_REIT', 'EQ'),
          baseSpec('NAME_INVIT', 'EQ'),
          baseSpec('INST_UNKNOWN', 'EQ'),
          baseSpec('NO_META_EQ', 'EQ'),
          baseSpec('UNLISTED-RE3', 'BE'),
          baseSpec('SERIES_SM', 'SM'),
          baseSpec('SERIES_RR', 'RR'),
          baseSpec('SERIES_IV', 'IV'),
          baseSpec('SERIES_GS', 'GS'),
        ];
      },
      overrides,
      ['NO_META_EQ']
    );

    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 10,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();

      const screenerSymbols = new Set(engine.getAllScreenerRows().map((r) => r.symbol));
      assert.deepEqual(
        Array.from(screenerSymbols).sort(),
        ['VALID_EQ', 'VALID_TRUST_CORP']
      );

      // Unknown / non-equity symbols must NOT leak into signals or T1/T2 snapshot either
      const signalSymbols = new Set(engine.querySignals({ limit: 500 }).rows.map((r) => r.symbol));
      for (const excluded of [
        'AUTH_ETF',
        'AUTH_SME',
        'NAME_REIT',
        'NAME_INVIT',
        'INST_UNKNOWN',
        'NO_META_EQ',
        'UNLISTED-RE3',
        'SERIES_SM',
        'SERIES_RR',
        'SERIES_IV',
        'SERIES_GS',
      ]) {
        assert.equal(signalSymbols.has(excluded), false, `${excluded} leaked into signals`);
      }

      const snapSymbols = new Set(engine.getT1T2SnapshotForDate(latestIso).map((r) => r.symbol));
      assert.equal(snapSymbols.has('NO_META_EQ'), false);
      assert.equal(snapSymbols.has('AUTH_ETF'), false);
      assert.equal(snapSymbols.has('VALID_EQ'), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when the official NSE security master is missing, stale, or has invalid source provenance', () => {
    for (const mode of ['missing', 'stale', 'invalid-source'] as const) {
      const symbol = 'MASTER_GATE';
      const tmpRoot = createTempPipelineRoot(
        tradingDays,
        (_iso, dayIdx) => [{
          symbol,
          prevClose: 100 + dayIdx * 0.2,
          close: 100 + dayIdx * 0.2 + 0.1,
          volume: 100000,
          turnoverLacs: 300,
          delivQty: 65000,
          delivPer: 65,
        }],
        { [symbol]: makeOverride(symbol, 'Master Gate Equity Ltd', 'Industrials') }
      );
      try {
        const masterPath = path.join(tmpRoot, 'data', 'inputs', 'nse_security_master.json');
        if (mode === 'missing') {
          fs.unlinkSync(masterPath);
        } else {
          const snapshot = JSON.parse(fs.readFileSync(masterPath, 'utf-8')) as {
            fetchedAtUtc: string;
            sources: Record<string, string>;
          };
          if (mode === 'stale') {
            snapshot.fetchedAtUtc = '2026-01-01T00:00:00.000Z';
          } else {
            snapshot.sources.equity = 'https://example.invalid/not-nse.csv';
          }
          fs.writeFileSync(masterPath, JSON.stringify(snapshot), 'utf-8');
        }

        const engine = new NsePipelineEngine({
          rootDir: tmpRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 1,
          minSessions: tradingDays.length,
        });
        engine.ensureLoaded();
        const internal = engine as unknown as {
          isVerifiedMainboardEquity: (symbol: string, series?: string) => boolean;
        };
        assert.equal(
          internal.isVerifiedMainboardEquity(symbol, 'EQ'),
          false,
          `Mainboard eligibility must fail closed for ${mode} security master`
        );
        assert.equal(
          engine.getAllScreenerRows().some((row) => row.symbol === symbol),
          false,
          `Unverified ${symbol} must not enter the screener when master is ${mode}`
        );
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  });

  it('uses factual Market Sentiment and IPO wording without unsupported institutional/smart-money/operator claims', () => {
    const buildScenario = (direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL') => {
      const overrides: Record<string, Record<string, unknown>> = {};
      for (let i = 1; i <= 6; i++) {
        const sym = `SENT${i}`;
        overrides[sym] = makeOverride(sym, `Sentiment Equity ${i} Ltd`, 'Industrials', {
          firstTradeDateIso: '2026-09-01', // Also triggers IPO cohort (<1Y)
        });
      }
      const tmpRoot = createTempPipelineRoot(
        tradingDays,
        (_iso, dayIdx, total) => {
          const isLast = dayIdx === total - 1;
          return Array.from({ length: 6 }, (_, idx) => {
            const sym = `SENT${idx + 1}`;
            const stepSign =
              direction === 'BULLISH' ? 1 : direction === 'BEARISH' ? -1 : idx % 2 === 0 ? 1 : -1;
            const prev = 100 + dayIdx * 0.4 * stepSign;
            const isUp = stepSign > 0;
            const close = isLast
              ? isUp
                ? prev * 1.03
                : prev * 0.97
              : prev + 0.4 * stepSign;
            return {
              symbol: sym,
              prevClose: prev,
              close,
              volume: isLast ? 500000 : 120000,
              turnoverLacs: 1500,
              delivQty: isLast ? 350000 : 90000,
              delivPer: 70,
            };
          });
        },
        overrides
      );
      return tmpRoot;
    };

    for (const dir of ['BULLISH', 'BEARISH', 'NEUTRAL'] as const) {
      const tmpRoot = buildScenario(dir);
      try {
        const engine = new NsePipelineEngine({
          rootDir: tmpRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 5,
          minSessions: tradingDays.length,
        });
        const overview = engine.getOverview();
        const ipoOverview = engine.getIpoOverview();
        assert.equal(overview.marketSentiment.status, dir);

        const forbidden = /\b(institutional|smart[- ]?money|operator)\b/i;
        assert.equal(
          forbidden.test(overview.marketSentiment.summary),
          false,
          `Unsupported wording in MarketSentiment (${dir}): ${overview.marketSentiment.summary}`
        );
        assert.equal(
          forbidden.test(ipoOverview.sentiment.summary),
          false,
          `Unsupported wording in IPO Sentiment (${dir}): ${ipoOverview.sentiment.summary}`
        );
        assert.match(overview.marketSentiment.summary, /Market breadth/i);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  });

  it('keeps BE/BZ history separate from EQ signals, handles missing/conflicting series as UNKNOWN/WAIT, and filters SME without relying on company name', () => {
    const overrides: Record<string, Record<string, unknown>> = {
      EQ_ACCUM: makeOverride('EQ_ACCUM', 'Valid Normal Equity Ltd', 'Industrials', {
        instrumentType: 'EQUITY',
      }),
      T2T_BE_RVOL: makeOverride('T2T_BE_RVOL', 'Surveillance BE Stock Ltd', 'Chemicals', {
        instrumentType: 'EQUITY',
      }),
      T2T_BZ_FLAT: makeOverride('T2T_BZ_FLAT', 'Surveillance BZ Stock Ltd', 'Textiles', {
        instrumentType: 'EQUITY',
      }),
      SER_UNKNOWN: makeOverride('SER_UNKNOWN', 'Missing Series Equity Ltd', 'Industrials', {
        instrumentType: 'EQUITY',
      }),
      SER_CONFLICT: makeOverride('SER_CONFLICT', 'Conflict Series Equity Ltd', 'Industrials', {
        instrumentType: 'EQUITY',
      }),
      // Generic company names WITHOUT "SME" in name, identified strictly via SM/ST series or SME instrumentType
      GENERIC_SM: makeOverride('GENERIC_SM', 'Precision Components India Limited', 'Industrials'),
      GENERIC_ST: makeOverride('GENERIC_ST', 'Apex Precision Castings Limited', 'Industrials'),
      META_SME_EQ: makeOverride('META_SME_EQ', 'Horizon Micro Systems Ltd', 'Industrials', {
        instrumentType: 'SME_EQUITY',
      }),
      MAINBOARD_TRUST: makeOverride('MAINBOARD_TRUST', 'Sovereign Commercial Trust Ltd', 'Financial Services', {
        instrumentType: 'EQUITY',
      }),
    };
    // Add peer stocks in Industrials/Chemicals so sector strength/breadth can pass cleanly
    for (let i = 1; i <= 5; i++) {
      const sym = `INDP${i}`;
      overrides[sym] = makeOverride(sym, `Industrial Peer ${i} Ltd`, 'Industrials', {
        instrumentType: 'EQUITY',
      });
    }

    const tmpRoot = createTempPipelineRoot(
      listTradingDaysInRange('2026-09-01', latestIso),
      (_iso, dayIdx, total) => {
        const isLast = dayIdx === total - 1;
        const basePrev = 100 + (dayIdx % 2 === 0 ? 0.6 : -0.6);
        const baseClose = isLast
          ? basePrev * 1.02
          : 100 + ((dayIdx + 1) % 2 === 0 ? 0.6 : -0.6);
        const trendRow = (symbol: string, series: string, highRvolLast: boolean, delivPer = 75): SyntheticRowSpec => ({
          symbol,
          series,
          prevClose: basePrev,
          close: baseClose,
          volume: highRvolLast && isLast ? 500000 : 140000,
          turnoverLacs: 1400,
          delivQty: highRvolLast && isLast ? Math.round(500000 * (delivPer / 100)) : Math.round(140000 * (delivPer / 100)),
          delivPer,
        });

        const specs: SyntheticRowSpec[] = [
          trendRow('EQ_ACCUM', 'EQ', true, 75),
          trendRow('T2T_BE_RVOL', 'BE', true, 100),
          trendRow('T2T_BZ_FLAT', 'BZ', false, 100),
          // Missing series token '-' (no default to EQ!)
          trendRow('SER_UNKNOWN', '-', true, 85),
          // Conflicting same-day EQ + BE rows on latest session
          trendRow('SER_CONFLICT', 'EQ', true, 85),
          ...(isLast ? [trendRow('SER_CONFLICT', 'BE', true, 100)] : []),
          // SME board stocks with non-SME generic company names
          trendRow('GENERIC_SM', 'SM', true, 80),
          trendRow('GENERIC_ST', 'ST', true, 80),
          trendRow('META_SME_EQ', 'EQ', true, 80),
          // Name-only stock with no overrides/XBRL/BSE security-master support
          trendRow('NAME_ONLY_EQ', 'EQ', true, 80),
          trendRow('MAINBOARD_TRUST', 'EQ', true, 75),
        ];
        for (let i = 1; i <= 5; i++) {
          specs.push(trendRow(`INDP${i}`, 'EQ', true, 72));
        }
        return specs;
      },
      overrides,
      ['NAME_ONLY_EQ']
    );

    // Inject NAME_ONLY_EQ with ONLY companyName (no instrumentType, no sector, no financial coverage)
    const overridesPath = path.join(tmpRoot, 'data', 'research', 'live_fundamental_overrides.json');
    const parsedOverrides = JSON.parse(fs.readFileSync(overridesPath, 'utf-8')) as Record<string, unknown>;
    parsedOverrides.NAME_ONLY_EQ = {
      symbol: 'NAME_ONLY_EQ',
      companyName: 'Alpha Industrial Holdings Ltd',
      asOfDate: '2026-11-27',
    };
    fs.writeFileSync(overridesPath, JSON.stringify(parsedOverrides, null, 2), 'utf-8');

    try {
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 10,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();

      const rows = engine.getAllScreenerRows();
      const bySym = new Map(rows.map((r) => [r.symbol, r]));

      // 1. SME and name-only entries must be strictly excluded
      assert.equal(bySym.has('GENERIC_SM'), false, 'SM series must be excluded even with Mainboard-like name');
      assert.equal(bySym.has('GENERIC_ST'), false, 'ST series must be excluded even with Mainboard-like name');
      assert.equal(bySym.has('META_SME_EQ'), false, 'SME_EQUITY instrumentType must be excluded even with EQ series');
      assert.equal(bySym.has('NAME_ONLY_EQ'), false, 'Company name alone must not verify Mainboard eligibility');
      assert.equal(bySym.has('MAINBOARD_TRUST'), true, 'Verified EQUITY with Trust in name must stay included');

      // 2. Valid EQ passes delivery A_AND_B and T1
      const eqRow = bySym.get('EQ_ACCUM')!;
      assert.equal(eqRow.series, 'EQ');
      assert.equal(eqRow.isT2tSeries, false);
      assert.equal(eqRow.settlementSeriesType, 'EQ_NORMAL');
      assert.equal(eqRow.deliveryCategory, 'A_AND_B');
      assert.equal(eqRow.swingTier, 'TIER_1_READY');

      // 3. BE/BZ history is retained, but neither series enters the final EQ screener.
      for (const [symbol, expectedSeries] of [['T2T_BE_RVOL', 'BE'], ['T2T_BZ_FLAT', 'BZ']] as const) {
        assert.equal(bySym.has(symbol), false, `${symbol} must stay outside final EQ selection`);
        const history = engine.getHistoryForSymbol(symbol);
        assert.ok(history.length > 0, `${symbol} history must remain available for diagnostics`);
        assert.equal(history[history.length - 1].series, expectedSeries);
      }

      // 4. Missing series must fail closed: it is not a verified Mainboard row
      // and must never be defaulted to EQ or enter the eligible screener universe.
      assert.equal(bySym.has('SER_UNKNOWN'), false);

      // 5. Conflicting same-day EQ+BE series must also fail closed. The conflict
      // must not silently resolve to EQ or enter the eligible screener universe.
      assert.equal(bySym.has('SER_CONFLICT'), false);

      // 6. Signals and T1/T2 snapshot: EQ_ACCUM in T1/T2 & WATCH; BE/BZ/UNKNOWN/CONFLICT/SME excluded from WATCH & T1/T2
      const snapSet = new Set(engine.getT1T2SnapshotForDate(latestIso).map((r) => r.symbol));
      assert.equal(snapSet.has('EQ_ACCUM'), true);
      assert.equal(snapSet.has('T2T_BE_RVOL'), false);
      assert.equal(snapSet.has('T2T_BZ_FLAT'), false);
      assert.equal(snapSet.has('SER_UNKNOWN'), false);
      assert.equal(snapSet.has('SER_CONFLICT'), false);

      // BE/BZ histories are retained for a future dedicated T2T diagnostic view,
      // but the current EQ-only signal pipeline must not mix them into EQ signals.
      assert.equal(engine.querySignals({ q: 'T2T_BE_RVOL', date: latestIso }).rows.length, 0);
      assert.equal(engine.querySignals({ q: 'T2T_BZ_FLAT', date: latestIso }).rows.length, 0);
      assert.equal(engine.querySignals({ q: 'SER_UNKNOWN', date: latestIso }).rows.length, 0);
      assert.equal(engine.querySignals({ q: 'SER_CONFLICT', date: latestIso }).rows.length, 0);

      // 7. Direct parse check: blank/unsupported series paired with EQ must conflict, including future tokens such as N3.
      const directFile = path.join(tmpRoot, 'direct_series_test.csv');
      const bhavDt = isoToBhavDate(latestIso);
      fs.writeFileSync(
        directFile,
        [
          CSV_HEADER,
          `BLANK_SER, , ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 80000, 80.00`,
          `BLANK_EQ, EQ, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`,
          `BLANK_EQ, , ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`,
          `ANC_EQ_N3, EQ, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`,
          `ANC_EQ_N3, N3, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 5000, 5, 10, 5000, 100.00`,
          `CONF_EQ_SM, EQ, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`,
          `CONF_EQ_SM, SM, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 20000, 20, 20, 20000, 100.00`,
        ].join('\n'),
        'utf-8'
      );
      const internal = engine as unknown as {
        historyBySymbol: Map<string, Array<{ series: string; delivPer: number | null }>>;
        parseBhavcopyFileIntoHistory: (
          dir: string,
          f: string,
          iso: string,
          allowed: Set<string>
        ) => void;
      };
      internal.parseBhavcopyFileIntoHistory(
        tmpRoot,
        'direct_series_test.csv',
        latestIso,
        new Set(['EQ', 'BE', 'BZ'])
      );
      assert.equal(internal.historyBySymbol.get('BLANK_SER')?.[0]?.series, 'UNKNOWN');
      assert.equal(internal.historyBySymbol.get('BLANK_SER')?.[0]?.delivPer, null);
      assert.equal(internal.historyBySymbol.get('BLANK_EQ')?.[0]?.series, 'CONFLICT');
      assert.equal(internal.historyBySymbol.get('BLANK_EQ')?.[0]?.delivPer, null);
      assert.equal(internal.historyBySymbol.get('ANC_EQ_N3')?.[0]?.series, 'CONFLICT');
      assert.equal(internal.historyBySymbol.get('ANC_EQ_N3')?.[0]?.delivPer, null);
      assert.equal(internal.historyBySymbol.get('CONF_EQ_SM')?.[0]?.series, 'CONFLICT');
      assert.equal(internal.historyBySymbol.get('CONF_EQ_SM')?.[0]?.delivPer, null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not allow Yahoo historical periods to establish corporate-filing support', () => {
    const tmpRoot = createTempPipelineRoot(
      tradingDays,
      (_iso, dayIdx) => {
        const prev = 100 + dayIdx * 0.2;
        const close = prev + 0.1;
        return [
          { symbol: 'YAHOO_PERIOD_ONLY', series: 'EQ', prevClose: prev, close, volume: 100000, turnoverLacs: 100, delivQty: 75000, delivPer: 75 },
          { symbol: 'OFFICIAL_PERIOD_ONLY', series: 'EQ', prevClose: prev, close, volume: 100000, turnoverLacs: 100, delivQty: 75000, delivPer: 75 },
        ];
      },
      {},
      ['YAHOO_PERIOD_ONLY']
    );
    try {
      fs.writeFileSync(
        path.join(tmpRoot, 'data', 'inputs', 'fundamental_metrics.csv'),
        [
          'TckrSymb,IncomeQuarterPeriodsAvailable,Source,SourceURL',
          'YAHOO_PERIOD_ONLY,2024-03-31;2025-03-31,Yahoo Finance,https://finance.yahoo.com/',
          'OFFICIAL_PERIOD_ONLY,2024-03-31;2025-03-31,NSE XBRL,https://www.nseindia.com/',
        ].join('\n') + '\n',
        'utf-8'
      );
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 1,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();
      const internal = engine as unknown as {
        isVerifiedMainboardEquity: (symbol: string, series?: string) => boolean;
        multiYearCsvSymbols: Set<string>;
      };
      assert.equal(
        internal.multiYearCsvSymbols.has('YAHOO_PERIOD_ONLY'),
        false,
        'Yahoo period history must not be recorded as filing support'
      );
      assert.equal(
        internal.multiYearCsvSymbols.has('OFFICIAL_PERIOD_ONLY'),
        true,
        'recognized NSE XBRL period history remains recorded as filing support'
      );
      assert.equal(
        internal.isVerifiedMainboardEquity('YAHOO_PERIOD_ONLY', 'EQ'),
        false,
        'Yahoo period history is not official filing or security-master evidence'
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps exact duplicate EQ rows deterministic but invalidates conflicting same-day EQ rows', () => {
    const tmpRoot = createTempPipelineRoot(
      tradingDays,
      (_iso, dayIdx) => {
        const prev = 100 + dayIdx * 0.2;
        const close = prev + 0.1;
        return [
          { symbol: 'EXACT_DUP_EQ', series: 'EQ', prevClose: prev, close, volume: 100000, turnoverLacs: 100, delivQty: 75000, delivPer: 75 },
          { symbol: 'CONFLICT_DUP_EQ', series: 'EQ', prevClose: prev, close, volume: 100000, turnoverLacs: 100, delivQty: 75000, delivPer: 75 },
        ];
      },
      {}
    );
    try {
      const directFile = path.join(tmpRoot, 'data', 'cache', 'delivery', 'duplicate_eq_test.csv');
      const bhavDt = isoToBhavDate(latestIso);
      const exact = `EXACT_DUP_EQ, EQ, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`;
      const first = `CONFLICT_DUP_EQ, EQ, ${bhavDt}, 100, 100, 102, 99, 101, 101, 101, 100000, 101, 500, 75000, 75.00`;
      const second = `CONFLICT_DUP_EQ, EQ, ${bhavDt}, 100, 100, 103, 99, 102, 102, 102, 120000, 122, 600, 90000, 75.00`;
      fs.writeFileSync(directFile, [CSV_HEADER, exact, exact, first, second].join('\n') + '\n', 'utf-8');

      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 1,
        minSessions: tradingDays.length,
      });
      engine.ensureLoaded();
      const internal = engine as unknown as {
        historyBySymbol: Map<string, Array<{ date: string; series: string; close: number | null; volume: number | null }>>;
        latestBhavcopySeriesBySymbol: Map<string, { date: string; series: string }>;
        seriesConflictBySymbol: Map<string, { date: string; series: string[] }>;
        parseBhavcopyFileIntoHistory: (dir: string, f: string, iso: string, allowed: Set<string>) => void;
      };
      internal.parseBhavcopyFileIntoHistory(
        path.join(tmpRoot, 'data', 'cache', 'delivery'),
        'duplicate_eq_test.csv',
        latestIso,
        new Set(['EQ', 'BE', 'BZ'])
      );

      const exactRow = internal.historyBySymbol.get('EXACT_DUP_EQ')?.at(-1);
      assert.equal(exactRow?.series, 'EQ');
      assert.equal(exactRow?.close, 101);
      assert.equal(exactRow?.volume, 100000);

      const conflictRow = internal.historyBySymbol.get('CONFLICT_DUP_EQ')?.at(-1);
      assert.equal(conflictRow?.series, 'CONFLICT');
      assert.equal(conflictRow?.close, null);
      assert.equal(conflictRow?.volume, null);
      assert.equal(internal.latestBhavcopySeriesBySymbol.get('CONFLICT_DUP_EQ')?.series, 'CONFLICT');
      assert.deepEqual(internal.seriesConflictBySymbol.get('CONFLICT_DUP_EQ')?.series, ['EQ_DUPLICATE_CONFLICT']);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

