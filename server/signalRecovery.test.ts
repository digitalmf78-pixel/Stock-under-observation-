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

function makeOverride(
  symbol: string,
  companyName: string,
  providerSector: string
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
  };
}

function writeBhavcopyFile(
  deliveryDir: string,
  iso: string,
  specs: SyntheticRowSpec[]
): void {
  const bhavDate = isoToBhavDate(iso);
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

function createFixtureRoot(
  tradingDays: string[],
  rowBuilder: (iso: string, dayIdx: number, totalDays: number) => SyntheticRowSpec[],
  symbols: string[]
): { tmpRoot: string; deliveryDir: string; sigDir: string } {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-signal-recov-'));
  const inputsDir = path.join(tmpRoot, 'data', 'inputs');
  const researchDir = path.join(tmpRoot, 'data', 'research');
  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  const sigDir = path.join(tmpRoot, 'data', 'signal_history');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });

  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
    path.join(inputsDir, 'nse_trading_calendar.json')
  );

  const overrides: Record<string, Record<string, unknown>> = {};
  for (const sym of symbols) {
    overrides[sym] = makeOverride(sym, `${sym} Industries Ltd`, 'Capital Goods');
  }
  fs.writeFileSync(
    path.join(researchDir, 'live_fundamental_overrides.json'),
    JSON.stringify(overrides, null, 2),
    'utf-8'
  );

  for (let dayIdx = 0; dayIdx < tradingDays.length; dayIdx++) {
    const iso = tradingDays[dayIdx];
    writeBhavcopyFile(deliveryDir, iso, rowBuilder(iso, dayIdx, tradingDays.length));
  }

  writeNseSecurityMasterTestFixture(tmpRoot);
  return { tmpRoot, deliveryDir, sigDir };
}

function buildDefaultRows(
  symbols: string[],
  dayIdx: number,
  totalDays: number,
  options?: { allZeroSignals?: boolean }
): SyntheticRowSpec[] {
  const isLast = dayIdx === totalDays - 1;
  if (options?.allZeroSignals) {
    return symbols.map((sym) => ({
      symbol: sym,
      prevClose: 100,
      close: 100.5,
      volume: 100000,
      turnoverLacs: 200,
      delivQty: 30000,
      delivPer: 30,
    }));
  }
  return symbols.map((sym, idx) => {
    const prev = 100 + dayIdx * 0.4;
    const close = isLast ? prev * 1.015 : prev + 0.4;
    const isStrongDeliv = idx % 2 === 0;
    return {
      symbol: sym,
      prevClose: prev,
      close,
      volume: isLast && isStrongDeliv ? 450000 : 120000,
      turnoverLacs: isStrongDeliv ? 1200 : 300,
      delivQty: isLast && isStrongDeliv ? 350000 : 85000,
      delivPer: isStrongDeliv ? 74 : 45,
    };
  });
}

describe('Signal Generation Completeness, Session Status Tracking & Crash Recovery', () => {
  const tradingDays = listTradingDaysInRange('2026-10-01', '2026-11-27');
  const latestIso = tradingDays[tradingDays.length - 1];
  const symbols = ['EQ01', 'EQ02', 'EQ03', 'EQ04', 'EQ05', 'EQ06', 'EQ07', 'EQ08'];

  it('tracks completed sessions independently with expectedUniverseSize & processedSymbolCount and skips re-processing on reload', () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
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

      const statusPath = path.join(sigDir, 'signal_session_status.json');
      assert.equal(fs.existsSync(statusPath), true, 'Expected independent signal_session_status.json');
      const statusJson = JSON.parse(fs.readFileSync(statusPath, 'utf-8')) as {
        sessions: Record<string, SignalSessionProcessingRecord>;
      };

      for (const iso of tradingDays) {
        const rec = statusJson.sessions[iso];
        assert.ok(rec, `Missing session status record for ${iso}`);
        assert.equal(rec.status, 'COMPLETED');
        assert.equal(rec.expectedUniverseSize, symbols.length);
        assert.equal(rec.processedSymbolCount, symbols.length);
      }

      const latestRec = engine.getSignalSessionStatus(latestIso);
      assert.ok(latestRec);
      assert.equal(latestRec.status, 'COMPLETED');
      assert.ok(latestRec.generatedSignalCount > 0);
      assert.deepEqual(engine.getMissingSignalSessionDates(), []);

      // Reload via fresh engine instance: 0 symbols should be re-processed
      let reprocessedCalls = 0;
      const reloadEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        onSignalSymbolProcessed: () => {
          reprocessedCalls++;
        },
      });
      reloadEngine.ensureLoaded();
      assert.equal(reprocessedCalls, 0, 'Completed sessions must not re-run on restart');
      assert.deepEqual(reloadEngine.getMissingSignalSessionDates(), []);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('records zero-signal sessions as COMPLETED (generatedSignalCount === 0) without re-running endlessly', () => {
    const { tmpRoot } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) =>
        buildDefaultRows(symbols, dayIdx, total, { allZeroSignals: true }),
      symbols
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

      const zeroDaySignals = engine.querySignals({ date: latestIso, limit: 100 }).rows;
      assert.equal(zeroDaySignals.length, 0, 'Expected zero qualifying signals on zero-signal day');

      const rec = engine.getSignalSessionStatus(latestIso);
      assert.ok(rec);
      assert.equal(rec.status, 'COMPLETED');
      assert.equal(rec.expectedUniverseSize, symbols.length);
      assert.equal(rec.processedSymbolCount, symbols.length);
      assert.equal(rec.generatedSignalCount, 0);
      assert.ok(engine.getSignalSessionStatusReport().zeroSignalSessionCount >= 1);
      assert.deepEqual(engine.getMissingSignalSessionDates(), []);

      // Restart must NOT treat 0-signal session as missing
      let symbolEvalCount = 0;
      const secondEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        onSignalSymbolProcessed: () => {
          symbolEvalCount++;
        },
      });
      secondEngine.ensureLoaded();
      assert.equal(symbolEvalCount, 0, 'Zero-signal COMPLETED session must not re-run');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not rely on maxCsvDate alone and resumes partially processed sessions safely', () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      // First compute baseline signal output for comparison
      const refEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      refEngine.ensureLoaded();
      const expectedLatestCount = refEngine.querySignals({ date: latestIso, limit: 100 }).total;

      // Clear generated status/sessions and write ONLY a single historical row on maxCsvDate (latestIso)
      // plus an explicit partial IN_PROGRESS status on an earlier session (prevIso)
      fs.rmSync(path.join(sigDir, 'signal_session_status.json'), { force: true });
      fs.rmSync(path.join(sigDir, 'sessions'), { recursive: true, force: true });
      const prevIso = tradingDays[tradingDays.length - 2];

      fs.writeFileSync(
        path.join(sigDir, 'signal_log.csv'),
        [
          'EODDate,TckrSymb,EODWatchlistStatus,DeliveryCategory,LiquidityTier,RVOL,SetupType,TrendClassification,RelativeStrengthNifty,V8Score,EntryZoneLow,EntryZoneHigh,StopLoss,Target/RiskReward,StopDistancePct,SectorStrengthStatus,MarketRegimeStatus,ClsPric',
          `${latestIso},EQ01,SKIP,A_AND_B,STRONG,2.1,Breakout,Bullish (Close > EMA21),,80,100,101,96,110 / 2.0R,4.0,PASS,PASS,105`,
        ].join('\n'),
        'utf-8'
      );

      // Mark all dates < prevIso completed, prevIso partial (3/8 processed), and latestIso NOT tracked yet despite being maxCsvDate
      const sessionsMap: Record<string, SignalSessionProcessingRecord> = {};
      for (let i = 0; i < tradingDays.length - 2; i++) {
        const dt = tradingDays[i];
        sessionsMap[dt] = {
          eodDate: dt,
          status: 'COMPLETED',
          expectedUniverseSize: symbols.length,
          processedSymbolCount: symbols.length,
          generatedSignalCount: 0,
          source: 'PIPELINE',
          startedAtUtc: '2026-11-27T10:00:00Z',
          updatedAtUtc: '2026-11-27T10:00:00Z',
          completedAtUtc: '2026-11-27T10:00:00Z',
        };
      }
      sessionsMap[prevIso] = {
        eodDate: prevIso,
        status: 'IN_PROGRESS',
        expectedUniverseSize: symbols.length,
        processedSymbolCount: 3,
        processedSymbols: ['EQ01', 'EQ02', 'EQ03'],
        generatedSignalCount: 0,
        source: 'PIPELINE',
        startedAtUtc: '2026-11-27T10:00:00Z',
        updatedAtUtc: '2026-11-27T10:00:00Z',
      };
      fs.writeFileSync(
        path.join(sigDir, 'signal_session_status.json'),
        JSON.stringify({ version: 1, updatedAtUtc: '2026-11-27T10:00:00Z', sessions: sessionsMap }, null, 2),
        'utf-8'
      );

      const evaluatedByDate = new Map<string, string[]>();
      const resumeEngine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        onSignalSymbolProcessed: ({ eodDate, symbol }) => {
          const list = evaluatedByDate.get(eodDate) ?? [];
          list.push(symbol);
          evaluatedByDate.set(eodDate, list);
        },
      });

      // Verify missing-session detection BEFORE ensureLoaded runs generation:
      // load internals manually or verify via evaluatedByDate after ensureLoaded
      resumeEngine.ensureLoaded();

      // prevIso had EQ01..EQ03 completed -> only EQ04..EQ08 should run!
      assert.deepEqual(evaluatedByDate.get(prevIso), ['EQ04', 'EQ05', 'EQ06', 'EQ07', 'EQ08']);
      // latestIso was NOT completed in status store -> detected even though latestIso === maxCsvDate!
      assert.deepEqual(evaluatedByDate.get(latestIso), symbols);
      assert.equal(resumeEngine.getSignalSessionStatus(prevIso)?.status, 'COMPLETED');
      assert.equal(resumeEngine.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
      assert.equal(resumeEngine.getSignalSessionStatus(latestIso)?.processedSymbolCount, symbols.length);
      assert.equal(
        resumeEngine.querySignals({ date: latestIso, limit: 100 }).total,
        expectedLatestCount
      );
      // Verify preserved historical CSV record (EQ01, latestIso) was NOT overwritten or duplicated
      const eq01Latest = resumeEngine.querySignals({ q: 'EQ01', date: latestIso }).rows;
      assert.equal(eq01Latest.length, 1);
      assert.equal(eq01Latest[0].watchlistStatus, 'SKIP');
      assert.equal(eq01Latest[0].v8Score, 80);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists IN_PROGRESS state on mid-session interruption and recovers cleanly on restart with idempotent deduplication', async () => {
    const { tmpRoot } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      // Uninterrupted reference baseline
      const baselineRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-signal-base-'));
      try {
        fs.cpSync(tmpRoot, baselineRoot, { recursive: true });
        const baselineEngine = new NsePipelineEngine({
          rootDir: baselineRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 5,
          minSessions: tradingDays.length,
        });
        baselineEngine.ensureLoaded();
        const baselineLatestSignals = baselineEngine
          .querySignals({ date: latestIso, limit: 100 })
          .rows.map((r) => `${r.eodDate}::${r.symbol}`)
          .sort();

        // Interrupt after 3 symbols on latestIso (all prior sessions complete normally)
        const crashEngine = new NsePipelineEngine({
          rootDir: tmpRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 5,
          minSessions: tradingDays.length,
          signalCheckpointInterval: 2,
          onSignalSymbolProcessed: ({ eodDate, processedCount }) => {
            if (eodDate === latestIso && processedCount === 3) {
              throw new Error('Simulated mid-session crash');
            }
          },
        });

        assert.throws(() => crashEngine.ensureLoaded(), /Simulated mid-session crash/);

        // Partial status must be persisted immediately on disk
        const partialRec = crashEngine.getSignalSessionStatus(latestIso);
        assert.ok(partialRec);
        assert.equal(partialRec.status, 'IN_PROGRESS');
        assert.equal(partialRec.expectedUniverseSize, symbols.length);
        assert.equal(partialRec.processedSymbolCount, 3);
        assert.deepEqual(partialRec.processedSymbols, ['EQ01', 'EQ02', 'EQ03']);

        // Restart with async recovery engine: must detect ONLY [latestIso] as incomplete and resume remaining 5 symbols
        const resumedSymbols: string[] = [];
        const recoverEngine = new NsePipelineEngine({
          rootDir: tmpRoot,
          referenceIsoDate: latestIso,
          asOfEodClosed: true,
          minRows: 5,
          minSessions: tradingDays.length,
          onSignalSymbolProcessed: ({ eodDate, symbol }) => {
            assert.equal(eodDate, latestIso, `Unexpected re-processing of completed date ${eodDate}`);
            resumedSymbols.push(symbol);
          },
        });
        await recoverEngine.ensureLoadedAsync();

        assert.deepEqual(resumedSymbols, ['EQ04', 'EQ05', 'EQ06', 'EQ07', 'EQ08']);
        assert.equal(recoverEngine.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
        assert.equal(recoverEngine.getSignalSessionStatus(latestIso)?.processedSymbolCount, symbols.length);
        assert.deepEqual(recoverEngine.getMissingSignalSessionDates(), []);

        const recoveredLatestSignals = recoverEngine
          .querySignals({ date: latestIso, limit: 100 })
          .rows.map((r) => `${r.eodDate}::${r.symbol}`)
          .sort();
        assert.deepEqual(recoveredLatestSignals, baselineLatestSignals);

        // Idempotency: reload and verify zero duplicate (symbol, eodDate) records across entire log
        recoverEngine.reload();
        const allSignals = recoverEngine.querySignals({ limit: 300 }).rows;
        const uniqueKeys = new Set(allSignals.map((r) => `${r.eodDate}::${r.symbol}`));
        assert.equal(uniqueKeys.size, allSignals.length, 'Duplicate (symbol, eodDate) detected');
      } finally {
        fs.rmSync(baselineRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('detects and processes backfilled historical sessions (< maxCsvDate) without duplicating or overwriting newer sessions', () => {
    // Pick a historical session older than the 30-calendar-day recent window so Run 1 has complete recent history
    const backfillIdx = 3; // early Oct 2026 (< 30d window relative to 2026-11-27)
    const backfillIso = tradingDays[backfillIdx];
    const initialDays = tradingDays.filter((_, i) => i !== backfillIdx);

    const { tmpRoot, deliveryDir } = createFixtureRoot(
      initialDays,
      (iso, _idx) => {
        const origIdx = tradingDays.indexOf(iso);
        return buildDefaultRows(symbols, origIdx, tradingDays.length);
      },
      symbols
    );

    try {
      const engine1 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: initialDays.length,
      });
      engine1.ensureLoaded();
      assert.equal(engine1.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
      assert.equal(engine1.getSignalSessionStatus(backfillIso), null);
      const countBeforeBackfill = engine1.querySignals({ limit: 300 }).total;

      // Backfill missing historical Bhavcopy file earlier than latestIso
      writeBhavcopyFile(
        deliveryDir,
        backfillIso,
        buildDefaultRows(symbols, backfillIdx, tradingDays.length)
      );

      const processedDuringBackfill: string[] = [];
      const engine2 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: initialDays.length,
        onSignalSymbolProcessed: ({ eodDate }) => {
          processedDuringBackfill.push(eodDate);
        },
      });
      engine2.ensureLoaded();

      // ONLY the backfilled historical date must run (newer completed dates including latestIso stay skipped)
      assert.equal(
        new Set(processedDuringBackfill).size,
        1,
        `Expected only backfilled date ${backfillIso} to run, got ${Array.from(new Set(processedDuringBackfill)).join(', ')}`
      );
      assert.equal(processedDuringBackfill[0], backfillIso);
      assert.equal(engine2.getSignalSessionStatus(backfillIso)?.status, 'COMPLETED');
      assert.equal(engine2.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
      assert.deepEqual(engine2.getMissingSignalSessionDates(), []);
      assert.ok(engine2.querySignals({ limit: 300 }).total >= countBeforeBackfill);

      // No duplicate (symbol, eodDate) records anywhere
      const all = engine2.querySignals({ limit: 300 }).rows;
      const keys = new Set(all.map((r) => `${r.eodDate}::${r.symbol}`));
      assert.equal(keys.size, all.length);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('prevents concurrent write corruption across shared signal-session status and JSON files', async () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      const engineA = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        signalCheckpointInterval: 2,
      });
      const engineB = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        signalCheckpointInterval: 2,
      });

      await Promise.all([engineA.ensureLoadedAsync(), engineB.ensureLoadedAsync()]);

      const statusPath = path.join(sigDir, 'signal_session_status.json');
      const statusJson = JSON.parse(fs.readFileSync(statusPath, 'utf-8')) as {
        sessions: Record<string, SignalSessionProcessingRecord>;
      };

      for (const iso of tradingDays) {
        assert.equal(statusJson.sessions[iso]?.status, 'COMPLETED');
        const sessionPath = path.join(sigDir, 'sessions', `${iso}.json`);
        assert.equal(fs.existsSync(sessionPath), true, `Missing session JSON for ${iso}`);
        const sessionParsed = JSON.parse(fs.readFileSync(sessionPath, 'utf-8')) as {
          eodDate: string;
          signals: unknown[];
        };
        assert.equal(sessionParsed.eodDate, iso);
        assert.ok(Array.isArray(sessionParsed.signals));
        assert.equal(sessionParsed.signals.length, statusJson.sessions[iso].generatedSignalCount);
      }

      const signalsA = engineA.querySignals({ limit: 300 }).rows;
      const signalsB = engineB.querySignals({ limit: 300 }).rows;
      assert.equal(signalsA.length, signalsB.length);
      assert.equal(
        new Set(signalsA.map((r) => `${r.eodDate}::${r.symbol}`)).size,
        signalsA.length
      );
      assert.deepEqual(engineA.getMissingSignalSessionDates(), []);
      assert.deepEqual(engineB.getMissingSignalSessionDates(), []);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('never marks or treats a signal session as COMPLETED unless its session JSON file exists and passes basic validation', () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      // 1. Complete baseline run first
      const engine1 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      engine1.ensureLoaded();
      assert.equal(engine1.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');

      const missingFileIso = tradingDays[tradingDays.length - 3];
      const corruptFileIso = tradingDays[tradingDays.length - 2];

      // Delete one session JSON and corrupt another (and remove its .bak) while status store still says COMPLETED
      fs.rmSync(path.join(sigDir, 'sessions', `${missingFileIso}.json`), { force: true });
      fs.rmSync(path.join(sigDir, 'sessions', `${missingFileIso}.json.bak`), { force: true });
      fs.writeFileSync(path.join(sigDir, 'sessions', `${corruptFileIso}.json`), '{bad-json', 'utf-8');
      fs.rmSync(path.join(sigDir, 'sessions', `${corruptFileIso}.json.bak`), { force: true });

      const reprocessedDates = new Set<string>();
      const engine2 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        onSignalSymbolProcessed: ({ eodDate }) => {
          reprocessedDates.add(eodDate);
        },
      });
      engine2.ensureLoaded();

      // Both sessions with missing/corrupt JSON must NOT be treated as COMPLETED and must be recovered
      assert.equal(reprocessedDates.has(missingFileIso), true);
      assert.equal(reprocessedDates.has(corruptFileIso), true);
      assert.equal(reprocessedDates.has(latestIso), false);
      assert.equal(engine2.getSignalSessionStatus(missingFileIso)?.status, 'COMPLETED');
      assert.equal(engine2.getSignalSessionStatus(corruptFileIso)?.status, 'COMPLETED');
      assert.equal(fs.existsSync(path.join(sigDir, 'sessions', `${missingFileIso}.json`)), true);

      // 2. Simulate an invalid session file write right before finalizing latestIso -> must refuse COMPLETED
      fs.rmSync(path.join(sigDir, 'sessions', `${latestIso}.json`), { force: true });
      fs.rmSync(path.join(sigDir, 'sessions', `${latestIso}.json.bak`), { force: true });
      const engine3 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      (
        engine3 as unknown as {
          persistGeneratedSessionSignals: (eodDate: string) => void;
        }
      ).persistGeneratedSessionSignals = (dt: string) => {
        // Write invalid session JSON (missing signals array & wrong eodDate)
        fs.writeFileSync(
          path.join(sigDir, 'sessions', `${dt}.json`),
          JSON.stringify({ eodDate: '1999-01-01', signals: 'invalid' }),
          'utf-8'
        );
      };

      assert.throws(() => engine3.ensureLoaded(), /Refusing to mark signal session .* as COMPLETED/);
      assert.notEqual(engine3.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
      const persistedStatus = JSON.parse(
        fs.readFileSync(path.join(sigDir, 'signal_session_status.json'), 'utf-8')
      ) as { sessions: Record<string, SignalSessionProcessingRecord> };
      assert.equal(persistedStatus.sessions[latestIso]?.status, 'IN_PROGRESS');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('recovers signal_session_status.json from .bak on schema corruption without overwriting .bak or re-running sessions', () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      const engine1 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      engine1.ensureLoaded();

      const statusPath = path.join(sigDir, 'signal_session_status.json');
      const statusBakPath = `${statusPath}.bak`;
      assert.equal(fs.existsSync(statusBakPath), true, 'Expected .bak for signal_session_status.json');

      // Seed .bak with the full completed snapshot (since .bak holds the pre-latest write state),
      // then overwrite primary with syntactically valid but schema-broken JSON
      const validSnapshotRaw = fs.readFileSync(statusPath, 'utf-8');
      fs.writeFileSync(statusBakPath, validSnapshotRaw, 'utf-8');
      fs.writeFileSync(
        statusPath,
        JSON.stringify({ version: 1, sessions: 'corrupted-string' }),
        'utf-8'
      );

      let reprocessedCalls = 0;
      const engine2 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
        onSignalSymbolProcessed: () => {
          reprocessedCalls++;
        },
      });
      engine2.ensureLoaded();

      // Completed sessions recovered from .bak -> zero symbols reprocessed
      assert.equal(reprocessedCalls, 0);
      assert.equal(engine2.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
      assert.deepEqual(engine2.getMissingSignalSessionDates(), []);
      // .bak must still parse cleanly as valid status store
      const bakAfter = JSON.parse(fs.readFileSync(statusBakPath, 'utf-8')) as {
        sessions?: Record<string, SignalSessionProcessingRecord>;
      };
      assert.equal(typeof bakAfter.sessions, 'object');
      assert.equal(bakAfter.sessions?.[latestIso]?.status, 'COMPLETED');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects COMPLETED when persisted session JSON contains duplicate symbols or count mismatch', () => {
    const { tmpRoot, sigDir } = createFixtureRoot(
      tradingDays,
      (_iso, dayIdx, total) => buildDefaultRows(symbols, dayIdx, total),
      symbols
    );

    try {
      const engine1 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      engine1.ensureLoaded();

      // Force re-run on latestIso and write a session JSON with duplicate symbols + wrong count
      fs.rmSync(path.join(sigDir, 'sessions', `${latestIso}.json`), { force: true });
      fs.rmSync(path.join(sigDir, 'sessions', `${latestIso}.json.bak`), { force: true });

      const engine2 = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
        minRows: 5,
        minSessions: tradingDays.length,
      });
      (
        engine2 as unknown as {
          persistGeneratedSessionSignals: (eodDate: string, signals: unknown[]) => void;
        }
      ).persistGeneratedSessionSignals = (dt: string) => {
        fs.writeFileSync(
          path.join(sigDir, 'sessions', `${dt}.json`),
          JSON.stringify({
            eodDate: dt,
            signals: [
              { eodDate: dt, symbol: 'EQ01' },
              { eodDate: dt, symbol: 'EQ01' },
            ],
          }),
          'utf-8'
        );
      };

      assert.throws(() => engine2.ensureLoaded(), /Refusing to mark signal session .* as COMPLETED/);
      assert.notEqual(engine2.getSignalSessionStatus(latestIso)?.status, 'COMPLETED');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});


