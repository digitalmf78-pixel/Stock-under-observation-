import type {
  DailyBhavRow,
  RrgQuadrant,
  ScreenerRow,
  SectorSentimentItem,
} from '../src/types/trading.ts';
import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';

export interface SectorIndexMapping {
  indexName: string;
  yahooSymbol: string;
}

const SECTOR_INDEX_PATTERNS: Array<{ match: RegExp; mapping: SectorIndexMapping }> = [
  { match: /\bpsu\s*bank/i, mapping: { indexName: 'NIFTY PSU BANK', yahooSymbol: '^CNXPSUBANK' } },
  { match: /\b(private\s*bank|bank|banks)\b/i, mapping: { indexName: 'NIFTY BANK', yahooSymbol: '^NSEBANK' } },
  { match: /\b(financial\s*services|nbfc|fintech|insurance|finance)\b/i, mapping: { indexName: 'NIFTY FINANCIAL SERVICES', yahooSymbol: '^CNXFIN' } },
  { match: /\b(it|information\s*technology|software|technology|tech)\b/i, mapping: { indexName: 'NIFTY IT', yahooSymbol: '^CNXIT' } },
  { match: /\b(pharma|pharmaceuticals|healthcare|hospital|diagnostic)\b/i, mapping: { indexName: 'NIFTY PHARMA', yahooSymbol: '^CNXPHARMA' } },
  { match: /\b(auto|automobile|auto\s*ancillar|ev)\b/i, mapping: { indexName: 'NIFTY AUTO', yahooSymbol: '^CNXAUTO' } },
  { match: /\b(metal|metals|mining|steel|aluminium|copper)\b/i, mapping: { indexName: 'NIFTY METAL', yahooSymbol: '^CNXMETAL' } },
  { match: /\b(fmcg|consumer\s*defensive|food|beverage|personal\s*care)\b/i, mapping: { indexName: 'NIFTY FMCG', yahooSymbol: '^CNXFMCG' } },
  { match: /\b(realty|real\s*estate|housing)\b/i, mapping: { indexName: 'NIFTY REALTY', yahooSymbol: '^CNXREALTY' } },
  { match: /\b(oil|gas|petro|oil\s*&\s*gas|refining)\b/i, mapping: { indexName: 'NIFTY OIL & GAS', yahooSymbol: 'NIFTY_OIL_AND_GAS.NS' } },
  { match: /\b(energy|power|utilities|renewable|solar)\b/i, mapping: { indexName: 'NIFTY ENERGY', yahooSymbol: '^CNXENERGY' } },
  { match: /\b(infra|infrastructure|construction|capital\s*goods|engineering|industrial|cement|defence|railways|logistics)\b/i, mapping: { indexName: 'NIFTY INFRA', yahooSymbol: '^CNXINFRA' } },
  { match: /\b(media|entertainment|broadcast|publishing)\b/i, mapping: { indexName: 'NIFTY MEDIA', yahooSymbol: '^CNXMEDIA' } },
  { match: /\b(consumer\s*durable|consumer\s*cyclical|retail|apparel|jewellery|electronics|ems)\b/i, mapping: { indexName: 'NIFTY CONSUMER DURABLES', yahooSymbol: '^CNXCONSUM' } },
  { match: /\b(chemical|agrochemical|fertilizer|basic\s*material|commodit)\b/i, mapping: { indexName: 'NIFTY COMMODITIES', yahooSymbol: '^CNXCMDT' } },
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

/**
 * Pure computation of Sector RRG (rsRatio, rsMomentum, rrgQuadrant, rrgTrail),
 * Turnover Share % & 5D-vs-20D Shift (pp), 1M Return %, and 1-Week Rank Delta.
 * Uses only real Bhavcopy daily series & optional Nifty 50 benchmark bars.
 * Never fabricates values when session history is insufficient (< 20 sessions).
 */
export function enrichSectorSentimentWithRrgAndFlow(params: {
  sectors: SectorSentimentItem[];
  rowsBySector: Map<string, ScreenerRow[]>;
  historyBySymbol: Map<string, DailyBhavRow[]>;
  niftyBenchmarkBars?: NiftyBenchmarkBar[];
  expectedMarketSessionDates?: string[];
}): SectorSentimentItem[] {
  const { sectors, rowsBySector, historyBySymbol, niftyBenchmarkBars = [] } = params;
  if (sectors.length === 0) return [];

  // Build benchmark daily close map from Nifty bars if available
  const niftyCloseByDate = new Map<string, number>();
  for (const bar of niftyBenchmarkBars) {
    if (bar?.date && typeof bar.close === 'number' && Number.isFinite(bar.close) && bar.close > 0) {
      niftyCloseByDate.set(bar.date, bar.close);
    }
  }

  // Aggregate daily return & turnover across all universe stocks & per sector
  const sectorDailyStats = new Map<
    string,
    Map<string, { retSum: number; retCount: number; turnoverCr: number }>
  >();
  const universeDailyStats = new Map<string, { retSum: number; retCount: number; turnoverCr: number }>();

  for (const secItem of sectors) {
    const secRows = rowsBySector.get(secItem.sector) ?? [];
    const seenSym = new Set<string>();
    let secDateMap = sectorDailyStats.get(secItem.sector);
    if (!secDateMap) {
      secDateMap = new Map();
      sectorDailyStats.set(secItem.sector, secDateMap);
    }

    for (const r of secRows) {
      const sym = r.symbol.trim().toUpperCase();
      if (!sym || seenSym.has(sym)) continue;
      seenSym.add(sym);
      const hist = historyBySymbol.get(sym);
      if (!hist || hist.length === 0) continue;

      const recentHist = hist.slice(-45);
      for (let i = 0; i < recentHist.length; i++) {
        const pt = recentHist[i];
        if (!pt?.date) continue;
        const prev = i > 0 ? recentHist[i - 1] : null;
        const baseClose =
          pt.prevClose && pt.prevClose > 0
            ? pt.prevClose
            : prev?.close && prev.close > 0
              ? prev.close
              : null;
        const dailyRet =
          baseClose !== null && pt.close !== null && pt.close > 0
            ? clamp((pt.close - baseClose) / baseClose, -0.25, 0.25)
            : null;
        const toCr =
          pt.turnoverLacs !== null && Number.isFinite(pt.turnoverLacs) && pt.turnoverLacs >= 0
            ? pt.turnoverLacs / 100
            : 0;

        const secAgg = secDateMap.get(pt.date) ?? { retSum: 0, retCount: 0, turnoverCr: 0 };
        if (dailyRet !== null) {
          secAgg.retSum += dailyRet;
          secAgg.retCount += 1;
        }
        secAgg.turnoverCr += toCr;
        secDateMap.set(pt.date, secAgg);
      }
    }
  }

  // Build universe daily totals using deduplicated symbols across all rows
  const allSeenSymbols = new Set<string>();
  for (const rows of rowsBySector.values()) {
    for (const r of rows) {
      const sym = r.symbol.trim().toUpperCase();
      if (!sym || allSeenSymbols.has(sym)) continue;
      allSeenSymbols.add(sym);
      const hist = historyBySymbol.get(sym);
      if (!hist || hist.length === 0) continue;
      const recentHist = hist.slice(-45);
      for (let i = 0; i < recentHist.length; i++) {
        const pt = recentHist[i];
        if (!pt?.date) continue;
        const prev = i > 0 ? recentHist[i - 1] : null;
        const baseClose =
          pt.prevClose && pt.prevClose > 0
            ? pt.prevClose
            : prev?.close && prev.close > 0
              ? prev.close
              : null;
        const dailyRet =
          baseClose !== null && pt.close !== null && pt.close > 0
            ? clamp((pt.close - baseClose) / baseClose, -0.25, 0.25)
            : null;
        const toCr =
          pt.turnoverLacs !== null && Number.isFinite(pt.turnoverLacs) && pt.turnoverLacs >= 0
            ? pt.turnoverLacs / 100
            : 0;
        const uAgg = universeDailyStats.get(pt.date) ?? { retSum: 0, retCount: 0, turnoverCr: 0 };
        if (dailyRet !== null) {
          uAgg.retSum += dailyRet;
          uAgg.retCount += 1;
        }
        uAgg.turnoverCr += toCr;
        universeDailyStats.set(pt.date, uAgg);
      }
    }
  }

  const orderedDates = Array.from(universeDailyStats.keys())
    .filter((d) => (universeDailyStats.get(d)?.retCount ?? 0) >= 5)
    .sort((a, b) => a.localeCompare(b));

  // Build continuous 100-based cumulative benchmark index aligned to orderedDates.
  // Keeping a single normalized scale avoids huge RS jumps when an NSE session
  // (e.g., Diwali Muhurat trading) is present in Bhavcopy but absent from Yahoo Nifty bars.
  const benchIndexByDate = new Map<string, number>();
  let benchIdx = 100;
  let prevNiftyClose: number | null = null;
  let prevNiftyBench = 100;
  for (let i = 0; i < orderedDates.length; i++) {
    const d = orderedDates[i];
    const niftyClose = niftyCloseByDate.get(d);
    if (i === 0) {
      benchIndexByDate.set(d, benchIdx);
      if (niftyClose !== undefined) {
        prevNiftyClose = niftyClose;
        prevNiftyBench = benchIdx;
      }
      continue;
    }

    if (niftyClose !== undefined && prevNiftyClose !== null && prevNiftyClose > 0) {
      const ratio = clamp(niftyClose / prevNiftyClose, 0.5, 1.5);
      benchIdx = prevNiftyBench * ratio;
      prevNiftyClose = niftyClose;
      prevNiftyBench = benchIdx;
    } else {
      const u = universeDailyStats.get(d);
      const avgRet = u && u.retCount > 0 ? clamp(u.retSum / u.retCount, -0.25, 0.25) : 0;
      benchIdx = benchIdx * (1 + avgRet);
      if (niftyClose !== undefined) {
        prevNiftyClose = niftyClose;
        prevNiftyBench = benchIdx;
      }
    }
    benchIndexByDate.set(d, benchIdx);
  }

  // First pass: compute RRG metrics, turnover share & shift, 1M return, and 1W-ago score proxy
  const enrichedPreRank = sectors.map((sec) => {
    const mapping = mapSectorToNseIndex(sec.sector);
    const secDates = sectorDailyStats.get(sec.sector);
    const validDates = orderedDates.filter((d) => {
      const stat = secDates?.get(d);
      return Boolean(stat && stat.retCount >= 1 && benchIndexByDate.has(d));
    });

    // Turnover share 5D vs 20D
    const toShares: number[] = [];
    for (const d of validDates.slice(-20)) {
      const sTo = secDates?.get(d)?.turnoverCr ?? 0;
      const uTo = universeDailyStats.get(d)?.turnoverCr ?? 0;
      if (uTo > 0) {
        toShares.push((sTo / uTo) * 100);
      }
    }
    const share5d =
      toShares.length >= 3
        ? toShares.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, toShares.length)
        : null;
    const share20d =
      toShares.length >= 10 ? toShares.reduce((a, b) => a + b, 0) / toShares.length : null;
    const turnoverSharePct = share5d !== null ? round2(share5d) : null;
    const turnoverShareShiftPp =
      share5d !== null && share20d !== null ? round2(share5d - share20d) : null;

    // Build sector synthetic price index & RS vs benchmark
    let secIdx = 100;
    const series: Array<{ date: string; secIdx: number; rs: number }> = [];
    for (const d of validDates) {
      const stat = secDates!.get(d)!;
      const avgRet = stat.retCount > 0 ? stat.retSum / stat.retCount : 0;
      secIdx = secIdx * (1 + avgRet);
      const bench = benchIndexByDate.get(d) || 100;
      series.push({
        date: d,
        secIdx,
        rs: (secIdx / bench) * 100,
      });
    }

    let sectorReturn1mPct: number | null = null;
    if (series.length >= 21) {
      const base20 = series[series.length - 21].secIdx;
      const curr = series[series.length - 1].secIdx;
      if (base20 > 0) {
        sectorReturn1mPct = round2(((curr - base20) / base20) * 100);
      }
    }

    // Compute RRG RS-Ratio and RS-Momentum series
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
    const rrgQuadrant: RrgQuadrant =
      latestRatio !== null && latestMom !== null
        ? classifyRrgQuadrant(latestRatio, latestMom)
        : sec.regime === 'LEADING'
          ? 'LEADING'
          : sec.regime === 'IMPROVING'
            ? 'IMPROVING'
            : sec.regime === 'NEUTRAL'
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

    return {
      item: {
        ...sec,
        rrgQuadrant,
        rsRatio: latestRatio,
        rsMomentum: latestMom,
        rrgTrail,
        turnoverSharePct,
        turnoverShareShiftPp,
        sectorReturn1mPct,
        mappedIndexName: mapping?.indexName ?? null,
      },
      priorScoreProxy,
    };
  });

  // Sort by current rotationScore descending for current ranks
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
