import type {
  DailyBhavRow,
  RrgQuadrant,
  ScreenerRow,
  SectorSentimentItem,
} from '../src/types/trading.ts';
import { normalizeNiftyBenchmarkBars, type NiftyBenchmarkBar } from './niftyRelativeStrength.ts';
import { normalizeSeriesCode } from './deliveryClassifier.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export interface SectorIndexMapping {
  indexName: string;
  yahooSymbol: string;
}

const SECTOR_INDEX_PATTERNS: Array<{ match: RegExp; mapping: SectorIndexMapping }> = [
  { match: /\b(public\s*sector\s*bank|psu\s*bank)/i, mapping: { indexName: 'NIFTY PSU BANK', yahooSymbol: '^CNXPSUBANK' } },
  { match: /\b(private\s*bank|bank|banks)\b/i, mapping: { indexName: 'NIFTY BANK', yahooSymbol: '^NSEBANK' } },
  {
    match:
      /\b(financial\s*services|nbfc|fintech|insurance|finance|asset\s*management\s*compan(?:y|ies)|depositories,\s*clearing\s*houses(?:\s+and\s+other\s+intermediaries)?|stockbroking(?:\s*&\s*allied)?)\b/i,
    mapping: { indexName: 'NIFTY FINANCIAL SERVICES', yahooSymbol: '^CNXFIN' },
  },
  { match: /\b(it|information\s*technology|software|technology|tech)\b/i, mapping: { indexName: 'NIFTY IT', yahooSymbol: '^CNXIT' } },
  { match: /\b(pharma|pharmaceuticals|healthcare|hospital|diagnostic)\b/i, mapping: { indexName: 'NIFTY PHARMA', yahooSymbol: '^CNXPHARMA' } },
  {
    match:
      /\b(auto|automobile|auto\s*ancillar\w*|passenger\s*cars?(?:\s*&\s*utility\s*vehicles?)?|2\s*\/\s*3\s*wheelers?|two\s*\/?\s*three\s*wheelers?|tyres?(?:\s*&\s*rubber\s*products?)?|ev)\b/i,
    mapping: { indexName: 'NIFTY AUTO', yahooSymbol: '^CNXAUTO' },
  },
  { match: /\b(metal|metals|mining|steel|aluminium|copper)\b/i, mapping: { indexName: 'NIFTY METAL', yahooSymbol: '^CNXMETAL' } },
  {
    match: /\b(fmcg|fast\s*moving\s*consumer\s*goods|consumer\s*defensive|packaged\s*foods?|dairy\s*products?|food|beverage|personal\s*care)\b/i,
    mapping: { indexName: 'NIFTY FMCG', yahooSymbol: '^CNXFMCG' },
  },
  { match: /\b(realty|real\s*estate|housing|residential,\s*commercial\s*projects?)\b/i, mapping: { indexName: 'NIFTY REALTY', yahooSymbol: '^CNXREALTY' } },
  {
    match: /\b(oil|gas|petro|oil\s*&\s*gas|refining|lpg\s*\/\s*cng\s*\/\s*png\s*\/\s*lng\s*supplier|lpg|cng|png|lng)\b/i,
    mapping: { indexName: 'NIFTY OIL & GAS', yahooSymbol: 'NIFTY_OIL_AND_GAS.NS' },
  },
  { match: /\b(energy|power|utilities|renewable|solar)\b/i, mapping: { indexName: 'NIFTY ENERGY', yahooSymbol: '^CNXENERGY' } },
  { match: /\b(aerospace\s*&\s*defen[cs]e|defen[cs]e)\b/i, mapping: { indexName: 'NIFTY INDIA DEFENCE', yahooSymbol: 'NIFTY_IND_DEFENCE.NS' } },
  { match: /\b(hotels?(?:\s*&\s*resorts?)?|resorts?|tourism)\b/i, mapping: { indexName: 'NIFTY INDIA TOURISM', yahooSymbol: 'NIFTY_IND_TOURISM.NS' } },
  { match: /\b(commodity\s*chemicals?|specialty\s*chemicals?|chemicals?)\b/i, mapping: { indexName: 'NIFTY CHEMICALS', yahooSymbol: 'NIFTY_CHEMICALS.NS' } },
  {
    match:
      /\b(infra|infrastructure|construction|capital\s*goods|engineering|industrials?|heavy\s*electrical\s*equipment|cables?\s*-\s*electricals?|cement|railways|logistics)\b/i,
    mapping: { indexName: 'NIFTY INFRA', yahooSymbol: '^CNXINFRA' },
  },
  { match: /\b(media|entertainment|broadcast|publishing)\b/i, mapping: { indexName: 'NIFTY MEDIA', yahooSymbol: '^CNXMEDIA' } },
  {
    match: /\b(consumer\s*durable|household\s*appliances?|consumer\s*cyclical|retail|apparel|jewellery|electronics|ems)\b/i,
    mapping: { indexName: 'NIFTY CONSUMER DURABLES', yahooSymbol: 'NIFTY_CONSR_DURBL.NS' },
  },
  { match: /\b(agrochemical|fertilizer|basic\s*materials?|commodit)\b/i, mapping: { indexName: 'NIFTY COMMODITIES', yahooSymbol: '^CNXCMDT' } },
  { match: /\b(telecom|telecommunication|communication)\b/i, mapping: { indexName: 'NIFTY INFRA', yahooSymbol: '^CNXINFRA' } },
];

export function mapSectorToNseIndex(sector: string | null | undefined): SectorIndexMapping | null {
  const clean = (sector || '').trim();
  if (!clean) return null;
  for (const rule of SECTOR_INDEX_PATTERNS) {
    if (rule.match.test(clean)) {
      return rule.mapping;
    }
  }
  return null;
}

export function classifyRrgQuadrant(rsRatio: number, rsMomentum: number): RrgQuadrant {
  if (rsRatio >= 100 && rsMomentum >= 100) return 'LEADING';
  if (rsRatio >= 100 && rsMomentum < 100) return 'WEAKENING';
  if (rsRatio < 100 && rsMomentum < 100) return 'LAGGING';
  return 'IMPROVING';
}

/**
 * Reconciles score-based sector `regime` & `rotationScore` with RRG quadrant,
 * `rsRatio`, 1M return, and EMA44 breadth so a sector cannot display LEADING
 * when underlying relative strength or trend breadth contradicts leadership.
 */
export function reconcileSectorRegimeWithRrg(item: SectorSentimentItem): SectorSentimentItem {
  const rawRegime = item.rawRegime ?? item.regime;
  const rawRotationScore = item.rawRotationScore ?? item.rotationScore;
  const quad = item.rrgQuadrant;
  const rsRatio = typeof item.rsRatio === 'number' && Number.isFinite(item.rsRatio) ? item.rsRatio : null;
  const rsMom = typeof item.rsMomentum === 'number' && Number.isFinite(item.rsMomentum) ? item.rsMomentum : null;
  const ret1m = typeof item.sectorReturn1mPct === 'number' && Number.isFinite(item.sectorReturn1mPct) ? item.sectorReturn1mPct : null;
  const ema44Pct = typeof item.aboveEma44Pct === 'number' && Number.isFinite(item.aboveEma44Pct) ? item.aboveEma44Pct : null;

  let regime = rawRegime;
  let rotationScore = rawRotationScore;
  let regimeGuardrailFlag: string | null = null;

  const weak1m = ret1m !== null && ret1m < -5;
  const weakBreadth = ema44Pct !== null && ema44Pct < 40;

  if (quad === 'LAGGING' || (rsRatio !== null && rsRatio < 100 && rsMom !== null && rsMom < 100)) {
    if (regime === 'LEADING' || regime === 'IMPROVING' || weak1m) {
      regime = weak1m || rawRotationScore < 50 ? 'LAGGING' : 'NEUTRAL';
      rotationScore = Math.min(rotationScore, regime === 'LAGGING' ? 41 : 49);
      regimeGuardrailFlag = 'RRG_LAGGING_CAP';
    }
  } else if (quad === 'IMPROVING' || (rsRatio !== null && rsRatio < 100)) {
    if (regime === 'LEADING' || (regime === 'IMPROVING' && weak1m && weakBreadth)) {
      if (weak1m && weakBreadth) {
        regime = 'NEUTRAL';
        rotationScore = Math.min(rotationScore, 49);
        regimeGuardrailFlag = 'RRG_MISMATCH_DEMOTED_IMPROVING_WATCH';
      } else {
        regime = 'IMPROVING';
        rotationScore = Math.min(rotationScore, 59);
        regimeGuardrailFlag = 'RRG_IMPROVING_WATCH_CAP';
      }
    }
  } else if (quad === 'WEAKENING' && regime === 'LEADING') {
    regime = weakBreadth ? 'NEUTRAL' : 'IMPROVING';
    rotationScore = Math.min(rotationScore, weakBreadth ? 49 : 59);
    regimeGuardrailFlag = 'RRG_WEAKENING_CAP';
  } else if (regime === 'LEADING' && (weak1m || (ema44Pct !== null && ema44Pct < 35))) {
    regime = 'NEUTRAL';
    rotationScore = Math.min(rotationScore, 49);
    regimeGuardrailFlag = 'WEAK_BREADTH_1M_CAP';
  }

  if (!regimeGuardrailFlag) {
    return {
      ...item,
      rawRegime,
      rawRotationScore,
      regimeGuardrailFlag: null,
    };
  }

  return {
    ...item,
    regime,
    rotationScore,
    rawRegime,
    rawRotationScore,
    regimeGuardrailFlag,
  };
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function smaAt(values: number[], idx: number, period: number): number | null {
  if (idx + 1 < period) return null;
  let sum = 0;
  for (let i = idx - period + 1; i <= idx; i++) {
    sum += values[i];
  }
  return sum / period;
}

export interface SectorDailySeriesInput {
  sector: string;
  rows: ScreenerRow[];
}

function getIsoWeekKey(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Pure computation of Sector RRG (daily + weekly 4W/10W + monthlyRrgStatus),
 * Turnover Share % & 5D-vs-20D Shift (pp), 1M Return %, and 1-Week Rank Delta.
 * Streams symbol observations directly into compact daily sector aggregates (no retained per-symbol arrays)
 * so peak VmHWM stays flat. PIT-filters Nifty benchmark bars to <= latest expected session.
 * Never fabricates values when history is insufficient (< 20 daily / < 12 weekly / < 12 monthly).
 */
export function enrichSectorSentimentWithRrgAndFlow(params: {
  sectors: SectorSentimentItem[];
  rowsBySector: Map<string, ScreenerRow[]>;
  historyBySymbol: Map<string, DailyBhavRow[]>;
  niftyBenchmarkBars?: NiftyBenchmarkBar[];
  expectedMarketSessionDates?: string[];
  asOfDate?: string;
}): SectorSentimentItem[] {
  const { sectors, rowsBySector, historyBySymbol, niftyBenchmarkBars = [] } = params;
  if (sectors.length === 0) return [];
  const pitCutoff =
    typeof params.asOfDate === 'string' && isValidIsoCalendarDateFast(params.asOfDate.trim())
      ? params.asOfDate.trim()
      : '';

  // Derive bounded calendar without flattening all bars into a huge intermediate string[]
  let calendar: string[];
  if (params.expectedMarketSessionDates && params.expectedMarketSessionDates.length > 0) {
    calendar = Array.from(new Set(params.expectedMarketSessionDates))
      .filter((d) => isValidIsoCalendarDateFast(d) && (!pitCutoff || d <= pitCutoff))
      .sort()
      .slice(-140);
  } else {
    const dateSet = new Set<string>();
    for (const h of historyBySymbol.values()) {
      for (let i = Math.max(0, h.length - 140); i < h.length; i++) {
        const d = h[i].date;
        if (isValidIsoCalendarDateFast(d) && (!pitCutoff || d <= pitCutoff)) dateSet.add(d);
      }
    }
    calendar = Array.from(dateSet).sort().slice(-140);
  }
  const latestCalendarDate = pitCutoff || calendar[calendar.length - 1] || '';
  const calendarSet = new Set(calendar);
  const niftyCloseByDate = new Map(
    normalizeNiftyBenchmarkBars(niftyBenchmarkBars, latestCalendarDate || undefined)
      .filter((bar) => calendarSet.has(bar.date))
      .map((bar) => [bar.date, bar.close])
  );

  // Build week-end & month-end session sets (strictly <= latestCalendarDate)
  const weekEndDateByKey = new Map<string, string>();
  const monthEndDateByKey = new Map<string, string>();
  for (const d of calendar) {
    weekEndDateByKey.set(getIsoWeekKey(d), d);
    monthEndDateByKey.set(d.slice(0, 7), d);
  }
  const weeklyDates = Array.from(weekEndDateByKey.values()).sort();
  const monthlyCount = monthEndDateByKey.size;

  type DailyStats = { retSum: number; retCount: number; turnoverCr: number };
  const sectorDailyStats = new Map<string, Map<string, DailyStats>>();
  const universeDailyStats = new Map<string, DailyStats>();
  const allSeenSymbols = new Set<string>();
  const positive = (n: number | null): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

  // Reuse a single scratch map/set across all symbols to avoid GC churn & heap spikes
  const scratchByDate = new Map<string, DailyBhavRow>();
  const scratchConflicts = new Set<string>();

  function addDaily(map: Map<string, DailyStats>, date: string, dailyRet: number, turnoverCr: number): void {
    const agg = map.get(date);
    if (agg) {
      agg.retSum += dailyRet;
      agg.retCount++;
      agg.turnoverCr += turnoverCr;
    } else {
      map.set(date, { retSum: dailyRet, retCount: 1, turnoverCr });
    }
  }

  // Only keep the most recent 45 sessions for daily RRG + turnover share; track weekly closes via full calendar
  const dailyTailSet = new Set(calendar.slice(-45));
  const weekEndSet = new Set(weeklyDates);

  for (const secItem of sectors) {
    const secDateMap = new Map<string, DailyStats>();
    sectorDailyStats.set(secItem.sector, secDateMap);
    const seen = new Set<string>();
    for (const r of rowsBySector.get(secItem.sector) ?? []) {
      const sym = r.symbol.trim().toUpperCase();
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      const series = normalizeSeriesCode(r.series);
      if (!['EQ', 'BE', 'BZ'].includes(series)) continue;

      const firstUniverse = !allSeenSymbols.has(sym);
      allSeenSymbols.add(sym);

      const hist = historyBySymbol.get(sym);
      if (!hist || hist.length === 0) continue;

      scratchByDate.clear();
      scratchConflicts.clear();
      for (let i = Math.max(0, hist.length - 145); i < hist.length; i++) {
        const row = hist[i];
        if (!calendarSet.has(row.date)) continue;
        const prev = scratchByDate.get(row.date);
        if (!prev) {
          scratchByDate.set(row.date, row);
        } else if (
          normalizeSeriesCode(prev.series) !== normalizeSeriesCode(row.series) ||
          prev.prevClose !== row.prevClose ||
          prev.close !== row.close ||
          prev.volume !== row.volume ||
          prev.trades !== row.trades ||
          prev.turnoverLacs !== row.turnoverLacs
        ) {
          scratchConflicts.add(row.date);
        }
      }

      for (const date of calendar) {
        if (!dailyTailSet.has(date) && !weekEndSet.has(date)) continue;
        const pt = scratchByDate.get(date);
        if (
          !pt ||
          scratchConflicts.has(date) ||
          normalizeSeriesCode(pt.series) !== series ||
          !positive(pt.prevClose) ||
          !positive(pt.close) ||
          !positive(pt.volume) ||
          (pt.trades !== null && !positive(pt.trades)) ||
          !positive(pt.turnoverLacs)
        ) {
          continue;
        }
        const dailyRet = clamp((pt.close - pt.prevClose) / pt.prevClose, -0.25, 0.25);
        const turnoverCr = pt.turnoverLacs / 100;
        addDaily(secDateMap, date, dailyRet, turnoverCr);
        if (firstUniverse && dailyTailSet.has(date)) {
          addDaily(universeDailyStats, date, dailyRet, turnoverCr);
        }
      }
    }
  }
  scratchByDate.clear();
  scratchConflicts.clear();

  const dailyCalendar = calendar.slice(-45);

  // Keep only a contiguous suffix ending on the latest expected market session.
  // Missing sessions must not shorten a 20-session window or turn stale RRG into current RRG.
  function contiguousTail(dates: string[], valid: (date: string) => boolean): string[] {
    let start = dates.length;
    while (start > 0 && valid(dates[start - 1])) start--;
    return dates.slice(start);
  }

  // First pass: compute RRG metrics (daily + weekly 4W/10W + monthly status), turnover share & shift, 1M return, and 1W-ago score proxy
  const enrichedPreRank = sectors.map((sec) => {
    const mapping = mapSectorToNseIndex(sec.sector);
    const secDates = sectorDailyStats.get(sec.sector);
    const validDates = contiguousTail(dailyCalendar, (date) =>
      (universeDailyStats.get(date)?.retCount ?? 0) >= 5 &&
      (secDates?.get(date)?.retCount ?? 0) >= 1
    );
    const validDateSet = new Set(validDates);
    const toShares = validDates.slice(-20).map((date) =>
      secDates!.get(date)!.turnoverCr / universeDailyStats.get(date)!.turnoverCr * 100
    );
    const share5d = toShares.length >= 5
      ? toShares.slice(-5).reduce((a, b) => a + b, 0) / 5 : null;
    const share20d = toShares.length >= 20
      ? toShares.reduce((a, b) => a + b, 0) / 20 : null;
    const turnoverSharePct = share5d !== null ? round2(share5d) : null;
    const turnoverShareShiftPp = share5d !== null && share20d !== null
      ? round2(share5d - share20d) : null;

    // Sector return is independent of benchmark availability.
    let secIdx = 100;
    const sectorSeries = validDates.map((date) => {
      const stat = secDates!.get(date)!;
      secIdx *= 1 + stat.retSum / stat.retCount;
      return { date, secIdx };
    });
    const sectorReturn1mPct = sectorSeries.length >= 21
      ? round2((sectorSeries[sectorSeries.length - 1].secIdx /
          sectorSeries[sectorSeries.length - 21].secIdx - 1) * 100) : null;

    // Use actual Nifty closes only, never a universe proxy or invented missing day.
    // The latest ratio/momentum needs 20/25 consecutive paired observations.
    const benchmarkDates = new Set(contiguousTail(dailyCalendar, (date) =>
      validDateSet.has(date) && niftyCloseByDate.has(date)
    ));
    const series = sectorSeries.filter((pt) => benchmarkDates.has(pt.date)).map((pt) => ({
      ...pt, rs: pt.secIdx / niftyCloseByDate.get(pt.date)! * 100,
    }));

    // Compute Daily RRG RS-Ratio (5D/20D) and RS-Momentum (5D delta) series
    const rsVals = series.map((s) => s.rs);
    const rsRatioSeries: Array<number | null> = rsVals.map((_, idx) => {
      const fast = smaAt(rsVals, idx, 5);
      const slow = smaAt(rsVals, idx, 20);
      if (fast === null || slow === null || slow <= 0) return null;
      return round2(clamp(100 + (fast / slow - 1) * 200, 80, 120));
    });

    const rsMomentumSeries: Array<number | null> = rsRatioSeries.map((rRatio, idx) => {
      if (rRatio === null || idx < 5) return null;
      const prevRatio = rsRatioSeries[idx - 5];
      if (prevRatio === null) return null;
      return round2(clamp(100 + (rRatio - prevRatio) * 1.8, 80, 120));
    });

    const trailIndices = [-15, -10, -5, 0]
      .map((offset) => series.length - 1 + offset)
      .filter((idx) => idx >= 0 && idx < series.length);

    const rrgTrail: Array<{ date: string; rsRatio: number; rsMomentum: number }> = [];
    for (const idx of trailIndices) {
      const rr = rsRatioSeries[idx];
      const rm = rsMomentumSeries[idx];
      if (rr !== null && rm !== null) {
        rrgTrail.push({
          date: series[idx].date,
          rsRatio: rr,
          rsMomentum: rm,
        });
      }
    }

    const latestRatio = rsRatioSeries[rsRatioSeries.length - 1] ?? null;
    const latestMom = rsMomentumSeries[rsMomentumSeries.length - 1] ?? null;
    const rrgQuadrant: RrgQuadrant | undefined =
      latestRatio !== null && latestMom !== null
        ? classifyRrgQuadrant(latestRatio, latestMom)
        : undefined;

    // Compact Weekly RRG (4W/10W SMA RS-Ratio + 2W momentum delta, PIT-filtered to <= latestCalendarDate)
    let rrgWeekly: SectorSentimentItem['rrgWeekly'] = null;
    const pairedWeeklyDates = weeklyDates.filter(
      (d) => (secDates?.get(d)?.retCount ?? 0) >= 1 && niftyCloseByDate.has(d)
    );
    if (pairedWeeklyDates.length >= 12) {
      let wIdx = 100;
      const wRs: number[] = [];
      for (const wd of pairedWeeklyDates) {
        const st = secDates!.get(wd)!;
        wIdx *= 1 + st.retSum / st.retCount;
        wRs.push((wIdx / niftyCloseByDate.get(wd)!) * 100);
      }
      const last = wRs.length - 1;
      const fastNow = smaAt(wRs, last, 4);
      const slowNow = smaAt(wRs, last, 10);
      const fastPrev = smaAt(wRs, last - 2, 4);
      const slowPrev = smaAt(wRs, last - 2, 10);
      if (
        fastNow !== null && slowNow !== null && slowNow > 0 &&
        fastPrev !== null && slowPrev !== null && slowPrev > 0
      ) {
        const wRatio = round2(clamp(100 + (fastNow / slowNow - 1) * 200, 80, 120));
        const wRatioPrev = round2(clamp(100 + (fastPrev / slowPrev - 1) * 200, 80, 120));
        const wMom = round2(clamp(100 + (wRatio - wRatioPrev) * 1.8, 80, 120));
        rrgWeekly = {
          rsRatio: wRatio,
          rsMomentum: wMom,
          rrgQuadrant: classifyRrgQuadrant(wRatio, wMom),
          weekEnding: pairedWeeklyDates[last],
        };
      }
    }

    const monthlyRrgStatus: 'OK' | 'INSUFFICIENT_HISTORY' =
      monthlyCount >= 12 ? 'OK' : 'INSUFFICIENT_HISTORY';

    const sectorRotationState: SectorSentimentItem['sectorRotationState'] = !rrgQuadrant
      ? 'UNAVAILABLE'
      : rrgQuadrant === 'LEADING' &&
          rrgWeekly &&
          (rrgWeekly.rrgQuadrant === 'IMPROVING' || rrgWeekly.rrgQuadrant === 'LEADING') &&
          rrgWeekly.rsMomentum >= 100 &&
          turnoverShareShiftPp !== null &&
          turnoverShareShiftPp > 0
        ? 'IMPROVING_TO_LEADING'
        : rrgQuadrant === 'LEADING'
          ? 'LEADING_HOLD'
          : rrgQuadrant === 'IMPROVING'
            ? 'IMPROVING'
            : rrgQuadrant === 'WEAKENING'
              ? 'WEAKENING'
              : 'LAGGING';

    // 1W-ago score estimate for rankDelta using prior5dReturnPct and prior delivery shift
    const priorNorm5d =
      sec.prior5dReturnPct !== null && sec.prior5dReturnPct !== undefined
        ? clamp(50 + sec.prior5dReturnPct * 10, 0, 100)
        : sec.breadthPct;
    const lagRs =
      rsRatioSeries.length >= 6 ? rsRatioSeries[rsRatioSeries.length - 6] : latestRatio;
    const rsAdj = lagRs !== null ? clamp(50 + (lagRs - 100) * 4, 0, 100) : sec.breadthPct;
    const priorScoreProxy =
      priorNorm5d * 0.4 + sec.breadthPct * 0.25 + sec.aboveEma21Pct * 0.2 + rsAdj * 0.15;

    const rawItem: SectorSentimentItem = {
      ...sec,
      rrgQuadrant,
      rsRatio: latestRatio,
      rsMomentum: latestMom,
      rrgTrail,
      turnoverSharePct,
      turnoverShareShiftPp,
      sectorReturn1mPct,
      mappedIndexName: mapping?.indexName ?? null,
      rrgWeekly,
      monthlyRrgStatus,
      sectorRotationState,
    };

    return {
      item: reconcileSectorRegimeWithRrg(rawItem),
      priorScoreProxy,
    };
  });

  // Explicitly drop intermediate aggregate maps before sorting/returning
  sectorDailyStats.clear();
  universeDailyStats.clear();
  allSeenSymbols.clear();
  calendarSet.clear();
  niftyCloseByDate.clear();

  // Sort by reconciled rotationScore descending for current ranks
  const byCurrent = [...enrichedPreRank].sort(
    (a, b) => b.item.rotationScore - a.item.rotationScore
  );
  const currentRankMap = new Map<string, number>();
  byCurrent.forEach((entry, idx) => {
    currentRankMap.set(entry.item.sector, idx + 1);
  });

  const byPrior = [...enrichedPreRank].sort((a, b) => b.priorScoreProxy - a.priorScoreProxy);
  const priorRankMap = new Map<string, number>();
  byPrior.forEach((entry, idx) => {
    priorRankMap.set(entry.item.sector, idx + 1);
  });

  return byCurrent.map(({ item }) => {
    const rankCurrent = currentRankMap.get(item.sector) ?? null;
    const rank1wAgo = priorRankMap.get(item.sector) ?? null;
    const rankDelta =
      rankCurrent !== null && rank1wAgo !== null ? rank1wAgo - rankCurrent : null;
    return {
      ...item,
      rankCurrent,
      rank1wAgo,
      rankDelta,
    };
  });
}
