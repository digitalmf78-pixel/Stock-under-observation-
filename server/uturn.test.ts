import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  evaluateTurnaroundTopConfirmation,
  hasAutomaticTurnaroundTopEligibility,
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
  it('keeps scanner automatic EPS eligibility aligned with evaluator precedence', () => {
    const base = { epsQPrev: 2, epsQCurr: 3, epsTtmCurr: null, liveTrailingPE: 20 };
    assert.equal(hasAutomaticTurnaroundTopEligibility(base), true);
    assert.equal(hasAutomaticTurnaroundTopEligibility({
      ...base, epsQPrev: -3, epsQCurr: 1, epsTtmCurr: 12,
    }), true);
    assert.equal(hasAutomaticTurnaroundTopEligibility({
      ...base, epsQPrev: -3, epsQCurr: 1,
    }), true);
    assert.equal(hasAutomaticTurnaroundTopEligibility({
      ...base, epsQPrev: 3, epsQCurr: 2,
    }), false);
    assert.equal(hasAutomaticTurnaroundTopEligibility({
      ...base, liveTrailingPE: 0,
    }), false);
    assert.equal(hasAutomaticTurnaroundTopEligibility({
      ...base, epsQPrev: -5, epsQCurr: -2,
    }), false);
  });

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

describe('U-Turn upgraded anti-falling-knife, candle, momentum, and context guards', () => {
  it('rejects heavy red/distribution panic candles inside zone instead of firing ACTIVE_TRIGGER or CONFIRMED_SUPPORT', () => {
    const dates = listTradingDays('2026-09-01', 25);
    // Peak = 202 (idx 0 high=202), EPS drop = 1 * 20 = 20 -> Target = 182 (Zone ~ 178.36..185.64)
    const history = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
      }
      if (idx < dates.length - 2) {
        const c = 199 - idx * 0.5;
        return { open: c + 0.5, high: c + 1, low: c - 0.5, close: c, prevClose: c + 0.5, volume: 100_000, delivPer: 55 };
      }
      if (idx === dates.length - 2) {
        // Heavy red panic candle crashing into zone [178.36..185.64] on high RVOL + 72% delivery
        return {
          open: 187,
          high: 187.5,
          low: 179.5,
          close: 180.0,
          prevClose: 188.5,
          volume: 280_000,
          delivPer: 72,
        };
      }
      // Latest bar also weak/red inside zone
      return {
        open: 181,
        high: 181.5,
        low: 178.8,
        close: 179.2,
        prevClose: 180.0,
        volume: 120_000,
        delivPer: 64,
      };
    });

    const evalRes = evaluateUTurnConfirmation(history, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(evalRes);
    assert.equal(evalRes.gates.bullishCandlePass, false);
    assert.notEqual(evalRes.status, 'ACTIVE_TRIGGER');
    assert.notEqual(evalRes.status, 'CONFIRMED_SUPPORT');
    assert.equal(evalRes.status, 'SUPPORT_HOLD');
    assert.equal(evalRes.triggerDate, null);
    assert.equal(evalRes.subsequentSessions[0]?.guardFailureReason, 'Red/distribution candle rejected');
  });

  it('transitions from ACTIVE_TRIGGER on bullish green candle to CONFIRMED_SUPPORT on higher-low follow-through with explicit stopLoss', () => {
    const dates = listTradingDays('2026-09-01', 26);
    // Peak = 202 (idx 0), EPS drop 1 * PE 20 = 20 -> Target 182 (Zone 178.36 .. 185.64)
    const buildHistory = (includeFollowThrough: boolean) => {
      const sliceDates = includeFollowThrough ? dates : dates.slice(0, dates.length - 1);
      return makeRows(sliceDates, (idx) => {
        if (idx === 0) {
          return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
        }
        if (idx < dates.length - 3) {
          const c = 199 - idx * 0.55;
          return { open: c + 0.4, high: c + 0.9, low: c - 0.5, close: c, prevClose: c + 0.5, volume: 100_000, delivPer: 52 };
        }
        if (idx === dates.length - 3) {
          // Prior red bar near zone top
          return { open: 186.5, high: 187, low: 182, close: 182.5, prevClose: 186.5, volume: 105_000, delivPer: 54 };
        }
        if (idx === dates.length - 2) {
          // Bullish reversal candle inside target zone with Deliv >= 60% and RVOL >= 1.5x
          return {
            open: 180.0,
            high: 185.2,
            low: 179.5,
            close: 184.8,
            prevClose: 182.5,
            volume: 260_000,
            delivPer: 68,
          };
        }
        // Follow-through bar holding above zoneLow and trigger low
        return {
          open: 184.8,
          high: 188.5,
          low: 183.9,
          close: 187.4,
          prevClose: 184.8,
          volume: 160_000,
          delivPer: 63,
        };
      });
    };

    const triggerDayEval = evaluateUTurnConfirmation(buildHistory(false), {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates.slice(0, dates.length - 1),
    });
    assert.ok(triggerDayEval);
    assert.equal(triggerDayEval.status, 'ACTIVE_TRIGGER');
    assert.equal(triggerDayEval.gates.bullishCandlePass, true);
    assert.ok(triggerDayEval.stopLoss !== null && triggerDayEval.stopLoss < triggerDayEval.zoneLow);

    const confirmedEval = evaluateUTurnConfirmation(buildHistory(true), {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(confirmedEval);
    assert.equal(confirmedEval.status, 'CONFIRMED_SUPPORT');
    assert.equal(confirmedEval.reclaimConfirmed, true);
    assert.equal(confirmedEval.gates.structureHigherLowPass, true);
    assert.equal(confirmedEval.uTurnBasis, 'EPS_PE');
    assert.ok(confirmedEval.rsi14Latest !== null);
    assert.ok(confirmedEval.ema21Latest !== null);
  });

  it('downgrades CONFIRMED_SUPPORT when trigger low is breached and blocks instant re-trigger after zone breakdown', () => {
    const dates = listTradingDays('2026-09-01', 25);

    // Case A: Trigger fires, then next bar closes >= zoneLow but BELOW trigger low (weak drift)
    const trigLowBreachedHistory = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
      }
      if (idx < dates.length - 3) {
        const c = 199 - idx * 0.6;
        return { open: c + 0.4, high: c + 0.8, low: c - 0.5, close: c, prevClose: c + 0.5, volume: 100_000, delivPer: 52 };
      }
      if (idx === dates.length - 3) {
        return { open: 185.5, high: 186.0, low: 181.5, close: 182.0, prevClose: 186.0, volume: 105_000, delivPer: 52 };
      }
      if (idx === dates.length - 2) {
        return { open: 181, high: 184.5, low: 180.5, close: 184.0, prevClose: 182.0, volume: 250_000, delivPer: 68 };
      }
      // Next day still >= zoneLow (178.36) at 179.0, but closed below trigger low (180.5)
      return { open: 183.5, high: 183.5, low: 178.6, close: 179.0, prevClose: 184.0, volume: 130_000, delivPer: 50 };
    });

    const trigBreachEval = evaluateUTurnConfirmation(trigLowBreachedHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(trigBreachEval);
    assert.equal(trigBreachEval.gates.structureHigherLowPass, false);
    assert.equal(trigBreachEval.status, 'SUPPORT_HOLD');
    assert.notEqual(trigBreachEval.status, 'CONFIRMED_SUPPORT');

    // Case B: Prior zone breach followed by weak bounce with lower low — must NOT re-fire ACTIVE_TRIGGER
    const brokenBounceHistory = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
      }
      if (idx < dates.length - 3) {
        const c = 199 - idx * 0.65;
        return { open: c + 0.5, high: c + 1, low: c - 0.5, close: c, prevClose: c + 0.5, volume: 100_000, delivPer: 52 };
      }
      if (idx === dates.length - 3) {
        return { open: 184, high: 184.5, low: 180, close: 180.5, prevClose: 184.5, volume: 110_000, delivPer: 55 };
      }
      if (idx === dates.length - 2) {
        // Explicit breakdown below zoneLow (178.36)
        return { open: 180, high: 181, low: 172, close: 173.0, prevClose: 180.5, volume: 160_000, delivPer: 55 };
      }
      // Bounce back into zone making fresh lower low (171 < 172) and below prior high (181)
      return { open: 173.5, high: 180.0, low: 171.0, close: 179.0, prevClose: 173.0, volume: 280_000, delivPer: 70 };
    });

    const brokenBounceEval = evaluateUTurnConfirmation(brokenBounceHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(brokenBounceEval);
    assert.notEqual(brokenBounceEval.status, 'ACTIVE_TRIGGER');
    assert.equal(brokenBounceEval.status, 'IN_ZONE');
  });

  it('caps T2T/non-EQ series and low-liquidity stocks and distinguishes PCT_10 fallback from EPS_PE', () => {
    const dates = listTradingDays('2026-09-01', 26);
    const history = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
      }
      if (idx < dates.length - 2) {
        const c = 199 - idx * 0.55;
        return { open: c + 0.4, high: c + 0.9, low: c - 0.5, close: c, prevClose: c + 0.5, volume: 100_000, delivPer: 52 };
      }
      if (idx === dates.length - 2) {
        return { open: 180.0, high: 185.2, low: 179.5, close: 184.8, prevClose: 182.5, volume: 260_000, delivPer: 68 };
      }
      return { open: 184.8, high: 188.5, low: 183.9, close: 187.4, prevClose: 184.8, volume: 160_000, delivPer: 63 };
    });

    const t2tEval = evaluateUTurnConfirmation(history, {
      symbol: 'UTURNTEST',
      correctionMode: 'PCT',
      correctionPct: 10,
      marketSessionDates: dates,
      series: 'BE',
      isT2tSeries: true,
      liquidityPass: true,
    });
    assert.ok(t2tEval);
    assert.equal(t2tEval.uTurnBasis, 'PCT_10');
    assert.equal(t2tEval.seriesEligible, false);
    assert.equal(t2tEval.gates.seriesLiquidityPass, false);
    assert.equal(t2tEval.status, 'SUPPORT_HOLD');
    assert.notEqual(t2tEval.status, 'CONFIRMED_SUPPORT');
    assert.ok(t2tEval.contextWarning?.includes('Non-EQ/T2T'));
    assert.ok(t2tEval.contextWarning?.includes('10% pullback'));

    const illiquidEval = evaluateUTurnConfirmation(history, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
      series: 'EQ',
      liquidityPass: false,
    });
    assert.ok(illiquidEval);
    assert.equal(illiquidEval.uTurnBasis, 'EPS_PE');
    assert.equal(illiquidEval.liquidityEligible, false);
    assert.equal(illiquidEval.gates.seriesLiquidityPass, false);
    assert.equal(illiquidEval.status, 'SUPPORT_HOLD');
  });

  it('rejects falling/stagnant RSI(14) oversold freefall and classifies closes below stopLoss as BROKEN_DOWN', () => {
    const dates = listTradingDays('2026-09-01', 26);
    // Steady steep decline keeping RSI < 20 and barely ticking up on an intraday-green gap-down bar
    const freefallHistory = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 199, high: 202, low: 198, close: 200, prevClose: 199, volume: 100_000, delivPer: 55 };
      }
      if (idx < dates.length - 1) {
        const c = 199 - idx * 0.75;
        return { open: c + 0.4, high: c + 0.8, low: c - 0.4, close: c, prevClose: c + 0.75, volume: 100_000, delivPer: 52 };
      }
      // Gap down to 180.0, tiny green body to 180.4 (still far below prior close 181.0, RSI stays flat/falling < 25)
      return {
        open: 180.0,
        high: 181.0,
        low: 179.5,
        close: 180.4,
        prevClose: 181.0,
        volume: 260_000,
        delivPer: 68,
      };
    });

    const freefallEval = evaluateUTurnConfirmation(freefallHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(freefallEval);
    assert.equal(freefallEval.gates.momentumRecoveryPass, false);
    assert.notEqual(freefallEval.status, 'ACTIVE_TRIGGER');
    assert.notEqual(freefallEval.status, 'CONFIRMED_SUPPORT');

    // Close below zoneLow / stopLoss -> BROKEN_DOWN
    const brokenHistory = freefallHistory.map((row, idx) =>
      idx === freefallHistory.length - 1
        ? { ...row, open: 178, high: 179, low: 173, close: 174, prevClose: 181 }
        : row
    );
    const brokenEval = evaluateUTurnConfirmation(brokenHistory, {
      symbol: 'UTURNTEST',
      correctionMode: 'EPS_VALUATION',
      epsPrev: 12,
      epsCurr: 11,
      avgPeRatio: 20,
      marketSessionDates: dates,
    });
    assert.ok(brokenEval);
    assert.equal(brokenEval.status, 'BROKEN_DOWN');
    assert.ok(brokenEval.stopLoss !== null && brokenEval.latestClose < brokenEval.stopLoss);
  });

  it('breaks Turnaround Top autoPeakPrice tautology by anchoring Peak P/E to baseline TTM EPS and projecting 2Q run-rate EPS', () => {
    const dates = listTradingDays('2026-09-01', 25);
    const history = makeRows(dates, (idx) => {
      if (idx === 0) {
        return { open: 1490, high: 1511, low: 1480, close: 1500, prevClose: 1485, volume: 100_000, delivPer: 55 };
      }
      const c = 1391.2;
      return { open: c, high: c + 5, low: c - 5, close: c, prevClose: c, volume: 100_000, delivPer: 55 };
    });

    const topEval = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'CDSL',
      epsQPrev: 5.62,
      epsQCurr: 8.32,
      epsTtmCurr: 24.16,
      liveTrailingPE: 59.4,
      marketSessionDates: dates,
    });
    assert.ok(topEval);
    assert.equal(topEval.peakPeRatio, 62.54);
    assert.equal(topEval.effectiveEps, 27.88);
    assert.equal(topEval.topTargetPrice, 1743.62);
    assert.notEqual(topEval.topTargetPrice, 1511);
  });

  it('reports the exact effective EPS basis without changing the valuation precedence', () => {
    const dates = listTradingDays('2026-09-01', 25);
    const history = makeRows(dates, () => ({
      open: 100,
      high: 105,
      low: 95,
      close: 100,
      prevClose: 100,
      volume: 100_000,
      delivPer: 55,
    }));

    const twoQuarter = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: 5.62,
      epsQCurr: 8.32,
      epsTtmCurr: 24.16,
      liveTrailingPE: 20,
      marketSessionDates: dates,
    });
    assert.ok(twoQuarter);
    assert.equal(twoQuarter.effectiveEps, 27.88);
    assert.equal(twoQuarter.effectiveEpsBasis, 'TWO_QUARTER_ANNUALIZED');
    assert.equal(twoQuarter.isManualEffectiveEpsOverride, false);

    const reportedTtm = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: -4,
      epsQCurr: 2,
      epsTtmCurr: 10,
      liveTrailingPE: 20,
      marketSessionDates: dates,
    });
    assert.ok(reportedTtm);
    assert.equal(reportedTtm.effectiveEps, 10);
    assert.equal(reportedTtm.effectiveEpsBasis, 'REPORTED_TTM');

    const latestQuarter = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: -4,
      epsQCurr: 2,
      epsTtmCurr: null,
      liveTrailingPE: 20,
      marketSessionDates: dates,
    });
    assert.ok(latestQuarter);
    assert.equal(latestQuarter.effectiveEps, 8);
    assert.equal(latestQuarter.effectiveEpsBasis, 'LATEST_QUARTER_ANNUALIZED');

    const manual = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: -4,
      epsQCurr: -2,
      liveTrailingPE: 20,
      customEffectiveEps: 15,
      marketSessionDates: dates,
    });
    assert.ok(manual);
    assert.equal(manual.effectiveEps, 15);
    assert.equal(manual.effectiveEpsBasis, 'MANUAL_OVERRIDE');
    assert.equal(manual.isManualEffectiveEpsOverride, true);
    assert.equal(manual.epsJumpGateBypassed, true);
    assert.equal(manual.topTargetPrice, 300);

    const peakPeOnly = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: 5.62,
      epsQCurr: 8.32,
      epsTtmCurr: 24.16,
      customPeakPe: 30,
      marketSessionDates: dates,
    });
    assert.ok(peakPeOnly);
    assert.equal(peakPeOnly.effectiveEpsBasis, 'TWO_QUARTER_ANNUALIZED');
    assert.equal(peakPeOnly.isManualEffectiveEpsOverride, false);
    assert.equal(peakPeOnly.epsJumpGateBypassed, true);
    assert.equal(peakPeOnly.topTargetPrice, 836.4);

    const unavailable = evaluateTurnaroundTopConfirmation(history, {
      symbol: 'EPSBASIS',
      epsQPrev: -4,
      epsQCurr: -2,
      liveTrailingPE: 20,
      marketSessionDates: dates,
    });
    assert.ok(unavailable);
    assert.equal(unavailable.effectiveEps, null);
    assert.equal(unavailable.effectiveEpsBasis, 'UNAVAILABLE');
    assert.equal(unavailable.isManualEffectiveEpsOverride, false);
    assert.equal(unavailable.epsJumpGateBypassed, false);
  });
});


