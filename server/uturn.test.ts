import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  evaluateTurnaroundTopConfirmation,
  evaluateUTurnConfirmation,
} from './uturn.ts';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';

function listTradingDays(startIso: string, count: number): string[] {
  const cal = loadNseTradingCalendar(process.cwd());
  const out: string[] = [];
  let ms = Date.parse(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
    ms += 86_400_000;
  }
  return out;
}

function makeRows(
  dates: string[],
  overrides?: (idx: number, date: string) => Partial<DailyBhavRow>
): DailyBhavRow[] {
  return dates.map((date, idx) => {
    const baseClose = 200 - idx;
    const base: DailyBhavRow = {
      symbol: 'UTURNTEST',
      date,
      series: 'EQ',
      prevClose: baseClose + 1,
      open: baseClose + 0.5,
      high: baseClose + 2,
      low: baseClose - 1,
      close: baseClose,
      avgPrice: baseClose,
      volume: 100_000,
      turnoverLacs: Number(((baseClose * 100_000) / 100_000).toFixed(2)),
      trades: 1000,
      delivQty: 65_000,
      delivPer: 65,
    };
    return overrides ? { ...base, ...overrides(idx, date) } : base;
  });
}

describe('P1-A: U-Turn & Turnaround Top status safety and NSE calendar-aligned RVOL', () => {
  it('classifies missing EPS/PE or non-dropping EPS as INSUFFICIENT_DATA instead of ABOVE_ZONE', () => {
    const dates = listTradingDays('2026-09-01', 25);
    const history = makeRows(dates);

    const missingEps = evaluateUTurnConfirmation(history, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: null,
      epsCurr: null,
      avgPeRatio: null,
      marketSessionDates: dates,
    });
    assert.ok(missingEps);
    assert.equal(missingEps.noEpsDropInData, true);
    assert.equal(missingEps.status, 'INSUFFICIENT_DATA');
    assert.notEqual(missingEps.status, 'ABOVE_ZONE');
    assert.equal(missingEps.gates.targetZonePass, false);
    assert.equal(missingEps.inTargetZoneNow, false);
    assert.equal(missingEps.touchedTargetZone, false);

    const noDrop = evaluateUTurnConfirmation(history, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 10,
      epsCurr: 12,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(noDrop);
    assert.equal(noDrop.noEpsDropInData, true);
    assert.equal(noDrop.status, 'INSUFFICIENT_DATA');
    assert.notEqual(noDrop.status, 'ABOVE_ZONE');
    assert.equal(noDrop.gates.targetZonePass, false);
  });

  it('classifies missing EPS/PE or non-jumping EPS in Turnaround Top as INSUFFICIENT_DATA instead of BELOW_TOP_ZONE', () => {
    const dates = listTradingDays('2026-09-01', 25);
    const history = makeRows(dates);

    const missingData = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'UTURNTEST',
      epsQPrev: null,
      epsQCurr: null,
      epsTtmCurr: null,
      liveTrailingPE: null,
      marketSessionDates: dates,
    });
    assert.ok(missingData);
    assert.equal(missingData.noDataOrNoJump, true);
    assert.equal(missingData.status, 'INSUFFICIENT_DATA');
    assert.notEqual(missingData.status, 'BELOW_TOP_ZONE');
    assert.equal(missingData.gates.topZonePass, false);

    const noJump = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'UTURNTEST',
      epsQPrev: 15,
      epsQCurr: 12,
      epsTtmCurr: 50,
      liveTrailingPE: 25,
      marketSessionDates: dates,
    });
    assert.ok(noJump);
    assert.equal(noJump.noDataOrNoJump, true);
    assert.equal(noJump.status, 'INSUFFICIENT_DATA');
    assert.notEqual(noJump.status, 'BELOW_TOP_ZONE');
  });

  it('keeps U-Turn and Turnaround Top RVOL strictly NSE calendar-aligned across missing session gaps', () => {
    // 22 NSE sessions total; omit session[10] from stock rows so only 19 prior sessions exist in the 20-day NSE window
    const marketSessions = listTradingDays('2026-09-01', 22);
    const gappedHistory = makeRows(
      marketSessions.filter((_, idx) => idx !== 10),
      (idx) => ({
        volume: idx === 20 ? 300_000 : 100_000,
      })
    );

    const uTurnGapped = evaluateUTurnConfirmation(gappedHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'PCT',
      correctionPct: 10,
      marketSessionDates: marketSessions,
    });
    assert.ok(uTurnGapped);
    assert.equal(
      uTurnGapped.latestRvol,
      null,
      'Missing NSE session inside 20-session window must yield null RVOL rather than collapsing history'
    );

    const topGapped = evaluateTurnaroundTopConfirmation(gappedHistory, {
      symbol: 'UTURNTEST',
      epsQPrev: 5,
      epsQCurr: 10,
      epsTtmCurr: 40,
      liveTrailingPE: 20,
      marketSessionDates: marketSessions,
    });
    assert.ok(topGapped);
    assert.equal(topGapped.latestRvol, null);

    // Without the calendar gap (all 21 prior NSE sessions present), RVOL = 3.00x
    const fullHistory = makeRows(marketSessions, (idx) => ({
      volume: idx === marketSessions.length - 1 ? 300_000 : 100_000,
    }));
    const uTurnFull = evaluateUTurnConfirmation(fullHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'PCT',
      correctionPct: 10,
      marketSessionDates: marketSessions,
    });
    assert.ok(uTurnFull);
    assert.equal(uTurnFull.latestRvol, 3);
  });
});
