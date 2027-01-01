import type {
  DailyBhavRow,
  FundamentalProfile,
  ObservationSetupType,
  ObservationState,
  RadarLogbookEntry,
  RadarLogbookResponse,
  RadarLogbookSourceBadge,
  RadarLogbookSourceFilter,
  RadarLogbookSummaryStats,
  RadarLogbookTriggeredCohortStats,
  ScreenerRow,
  ShadowEma9ExitReason,
  ShadowEma21ExitReason,
  ShadowEmaTrailExit,
  ShadowExitAggregateStats,
  ShadowExitsComparison,
  ShadowExitSummary,
  ShadowFilterBucketStats,
  ShadowFilterComparison,
  ShadowFilterTags,
  ShadowFixedBaselineExit,
  SwingRadarItem,
} from '../src/types/trading.ts';
import { evaluateStrongFundamentalGate } from './fundamentalVault.ts';
import { buildSwingRadarTradePlan } from './swingRadarEngine.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import { getTelegramAlertsMode, sendEntryTriggeredTelegramAlert } from './telegramAlerts.ts';

export interface StoredT1T2SnapshotEntry {
  symbol: string;
  companyName: string;
  sector: string;
  isIpo: boolean;
  listingDate: string;
  sessionsCount: number;
  swingTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION';
  closePrice: number;
  changePct: number | null;
  rvol: number | null;
  delivPer: number | null;
  delivQtyRatio: number | null;
  rsi14: number | null;
  ema21: number | null;
  ema44?: number | null;
  aboveEma44?: boolean | null;
  deliveryMean5?: number | null;
  aStreak21?: number | null;
  bStreak21?: number | null;
  dailyGt60Count?: number;
  valid30dSessions?: number;
  aboveEma21: boolean | null;
  avgTurnover20DCr: number | null;
}

export interface BuildRadarLogbookParams {
  snapshotsByDate: Record<string, StoredT1T2SnapshotEntry[]>;
  swingRadarItems: ReadonlyArray<SwingRadarItem>;
  historyBySymbol: Map<string, DailyBhavRow[]>;
  screenerBySymbol: Map<string, ScreenerRow>;
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  sessionDates: ReadonlyArray<string>;
  latestDate: string;
  windowDays?: number;
  maxWaitSessions?: number;
  sourceFilter?: RadarLogbookSourceFilter;
  q?: string;
  niftyBars?: ReadonlyArray<{ date: string; close: number }>;
  top3SectorsByDate?: ReadonlyMap<string, ReadonlySet<string>>;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function subtractCalendarDaysIso(dateIso: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return '';
  const ms = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms - Math.max(0, days) * 86_400_000).toISOString().slice(0, 10);
}

function diffCalendarDaysIso(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) return null;
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.max(0, Math.round((toMs - fromMs) / 86_400_000));
}

function selectCleanEqBars(bars: ReadonlyArray<DailyBhavRow> | undefined): DailyBhavRow[] {
  if (!bars || bars.length === 0) return [];
  return bars
    .filter((b) => {
      const ser = (b.series || '').trim().toUpperCase();
      if (ser && ser !== 'EQ') return false;
      return typeof b.close === 'number' && Number.isFinite(b.close) && b.close > 0;
    })
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
}

function computeCleanAtr14(bars: ReadonlyArray<DailyBhavRow>, endIdx: number, period = 14): number | null {
  if (endIdx < period) return null;
  const start = Math.max(1, endIdx - 60);
  const trs: number[] = [];
  for (let i = start; i <= endIdx; i++) {
    const curr = bars[i];
    const prevClose = curr.prevClose ?? bars[i - 1]?.close ?? null;
    const high = curr.high ?? curr.close;
    const low = curr.low ?? curr.close;
    if (
      prevClose === null ||
      high === null ||
      low === null ||
      !Number.isFinite(prevClose) ||
      prevClose <= 0 ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      high < low
    ) {
      continue;
    }
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    if (Number.isFinite(tr) && tr >= 0) trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function computeLocalRvolAtIndex(bars: ReadonlyArray<DailyBhavRow>, idx: number): number | null {
  const currVol = bars[idx]?.volume;
  if (currVol === null || currVol === undefined || !Number.isFinite(currVol) || currVol <= 0) {
    return null;
  }
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, idx - 20); i < idx; i++) {
    const v = bars[i]?.volume;
    if (v !== null && v !== undefined && Number.isFinite(v) && v > 0) {
      sum += v;
      count += 1;
    }
  }
  if (count < 5 || sum <= 0) return null;
  return currVol / (sum / count);
}

function computeLocalAvgTurnover20DCr(bars: ReadonlyArray<DailyBhavRow>, endIdx: number): number | null {
  if (endIdx < 0 || bars.length === 0) return null;
  let sumCr = 0;
  let count = 0;
  for (let i = Math.max(0, endIdx - 19); i <= endIdx; i++) {
    const lacs = bars[i]?.turnoverLacs;
    if (typeof lacs === 'number' && Number.isFinite(lacs) && lacs >= 0) {
      sumCr += lacs / 100;
      count += 1;
    }
  }
  if (count < 5) return null;
  return round2(sumCr / count);
}

function buildFallbackRiskPlan(params: {
  anchorPrice: number;
  zoneLow: number;
  zoneHigh: number;
  atr14: number | null;
  ema44: number | null;
}): { stopLoss: number; target1: number; target2: number } {
  const anchor = Math.max(0.1, params.anchorPrice);
  const safeAtr =
    params.atr14 !== null && Number.isFinite(params.atr14) && params.atr14 > 0
      ? Math.max(anchor * 0.015, Math.min(anchor * 0.06, params.atr14))
      : anchor * 0.025;

  let stopLoss =
    params.ema44 !== null && Number.isFinite(params.ema44) && params.ema44 > 0
      ? round2(Math.min(params.zoneLow - safeAtr, params.ema44 * 0.99))
      : round2(params.zoneLow - 1.3 * safeAtr);

  const minRisk = anchor * 0.025;
  const maxRisk = anchor * 0.08;
  let riskPerShare = anchor - stopLoss;
  if (!Number.isFinite(riskPerShare) || riskPerShare < minRisk) {
    stopLoss = round2(anchor - minRisk);
    riskPerShare = anchor - stopLoss;
  } else if (riskPerShare > maxRisk) {
    stopLoss = round2(anchor - maxRisk);
    riskPerShare = anchor - stopLoss;
  }

  return {
    stopLoss,
    target1: round2(anchor + 2.0 * riskPerShare),
    target2: round2(anchor + 3.0 * riskPerShare),
  };
}

function resolveZoneFillPrice(bar: DailyBhavRow, zoneLow: number, zoneHigh: number): number {
  const low = bar.low ?? bar.close!;
  const high = bar.high ?? bar.close!;
  const open = bar.open ?? bar.close!;
  if (open >= zoneLow && open <= zoneHigh) {
    return round2(open);
  }
  const target = open > zoneHigh ? zoneHigh : zoneLow;
  const clamped = Math.max(low, Math.min(high, target));
  return round2(clamped);
}

function computeCohortTriggeredStats(
  entries: ReadonlyArray<RadarLogbookEntry>
): RadarLogbookTriggeredCohortStats {
  const triggered = entries.filter(
    (e) => e.observationState === 'ENTRY_TRIGGERED' && e.cumulativeReturnPct !== null
  );
  const wins = triggered.filter((e) => (e.cumulativeReturnPct ?? 0) > 0 || e.t1Hit).length;
  const sumRet = triggered.reduce((acc, e) => acc + (e.cumulativeReturnPct ?? 0), 0);

  return {
    triggeredCount: triggered.length,
    t1HitCount: triggered.filter((e) => e.t1Hit).length,
    t2HitCount: triggered.filter((e) => e.t2Hit).length,
    slHitCount: triggered.filter((e) => e.slHit && !e.t1Hit).length,
    triggeredWinRatePct: triggered.length > 0 ? round2((wins / triggered.length) * 100) : null,
    avgTriggeredReturnPct: triggered.length > 0 ? round2(sumRet / triggered.length) : null,
    estPortfolioReturnPct: triggered.length > 0 ? round2(sumRet * 0.25) : null,
  };
}

const SHADOW_MAX_HOLD_SESSIONS = 21;

function simulateShadowEmaTrailExit<R extends 'EMA9_CLOSE' | 'EMA21_CLOSE'>(params: {
  bars: ReadonlyArray<DailyBhavRow>;
  emaSeries: ReadonlyArray<number | null>;
  closeExitReason: R;
  triggerIdx: number;
  startEvalIdx: number;
  entryTriggerPrice: number;
  stopLoss: number;
  target1: number;
  target2: number;
}): ShadowEmaTrailExit<R | 'HARD_SL' | 'TIME_EXIT' | 'OPEN' | 'UNAVAILABLE'> {
  const {
    bars,
    emaSeries,
    closeExitReason,
    triggerIdx,
    startEvalIdx,
    entryTriggerPrice,
    stopLoss,
    target1,
    target2,
  } = params;

  const endEvalIdx = Math.min(bars.length - 1, triggerIdx + SHADOW_MAX_HOLD_SESSIONS);
  if (startEvalIdx > endEvalIdx) {
    const entryEma = emaSeries[triggerIdx] ?? null;
    if (entryEma === null || !Number.isFinite(entryEma)) {
      return { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'UNAVAILABLE' };
    }
    return { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'OPEN' };
  }

  let sawValidEma = false;
  for (let k = startEvalIdx; k <= endEvalIdx; k++) {
    const b = bars[k];
    const bLow = b.low ?? (b.close as number);
    const bClose = b.close as number;
    const hitHardSl =
      k === triggerIdx ? bClose <= stopLoss : bLow <= stopLoss || bClose <= stopLoss;
    if (hitHardSl) {
      return {
        returnPct: round2(((stopLoss - entryTriggerPrice) / entryTriggerPrice) * 100),
        exitSessionOffset: k - triggerIdx,
        whipsawExit: false,
        exitReason: 'HARD_SL',
      };
    }

    if (k > triggerIdx) {
      const emaVal = emaSeries[k] ?? null;
      if (emaVal !== null && Number.isFinite(emaVal)) {
        sawValidEma = true;
        if (bClose < emaVal) {
          let whipsawExit = false;
          const lookaheadEnd = Math.min(bars.length - 1, triggerIdx + SHADOW_MAX_HOLD_SESSIONS);
          for (let m = k + 1; m <= lookaheadEnd; m++) {
            const mb = bars[m];
            const mbHigh = mb.high ?? (mb.close as number);
            if (mbHigh >= target1 || mbHigh >= target2) {
              whipsawExit = true;
              break;
            }
          }
          return {
            returnPct: round2(((bClose - entryTriggerPrice) / entryTriggerPrice) * 100),
            exitSessionOffset: k - triggerIdx,
            whipsawExit,
            exitReason: closeExitReason,
          };
        }
      }
    }
  }

  if (!sawValidEma) {
    return { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'UNAVAILABLE' };
  }

  if (triggerIdx + SHADOW_MAX_HOLD_SESSIONS <= bars.length - 1) {
    const timeBar = bars[triggerIdx + SHADOW_MAX_HOLD_SESSIONS];
    return {
      returnPct: round2((((timeBar.close as number) - entryTriggerPrice) / entryTriggerPrice) * 100),
      exitSessionOffset: SHADOW_MAX_HOLD_SESSIONS,
      whipsawExit: false,
      exitReason: 'TIME_EXIT',
    };
  }

  return { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'OPEN' };
}

function emptyShadowExitAggregate(): ShadowExitAggregateStats {
  return {
    sampleSize: null,
    avgReturnPct: null,
    winRatePct: null,
    profitFactor: null,
    avgHoldSessions: null,
    whipsawCount: null,
  };
}

function computeShadowExitAggregate(
  items: ReadonlyArray<{
    returnPct: number | null;
    exitSessionOffset: number | null;
    whipsawExit?: boolean | null;
    isResolved: boolean;
  }>,
  includeWhipsaw: boolean
): ShadowExitAggregateStats {
  const resolved = items.filter(
    (item) =>
      item.isResolved &&
      typeof item.returnPct === 'number' &&
      Number.isFinite(item.returnPct)
  );
  if (resolved.length === 0) return emptyShadowExitAggregate();

  const sampleSize = resolved.length;
  let sumRet = 0;
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let holdSum = 0;
  let holdCount = 0;
  let whipsawCount = 0;

  for (const item of resolved) {
    const ret = item.returnPct as number;
    sumRet += ret;
    if (ret > 0) {
      wins += 1;
      grossProfit += ret;
    } else if (ret < 0) {
      grossLoss += Math.abs(ret);
    }
    if (typeof item.exitSessionOffset === 'number' && Number.isFinite(item.exitSessionOffset)) {
      holdSum += item.exitSessionOffset;
      holdCount += 1;
    }
    if (includeWhipsaw && item.whipsawExit === true) {
      whipsawCount += 1;
    }
  }

  return {
    sampleSize,
    avgReturnPct: round2(sumRet / sampleSize),
    winRatePct: round2((wins / sampleSize) * 100),
    profitFactor: grossLoss > 0 ? round2(grossProfit / grossLoss) : null,
    avgHoldSessions: holdCount > 0 ? round2(holdSum / holdCount) : null,
    whipsawCount: includeWhipsaw ? whipsawCount : null,
  };
}

function computeShadowExitSummary(entries: ReadonlyArray<RadarLogbookEntry>): ShadowExitSummary {
  const triggered = entries.filter(
    (e): e is RadarLogbookEntry & { shadowExits: ShadowExitsComparison } =>
      e.observationState === 'ENTRY_TRIGGERED' && Boolean(e.shadowExits)
  );

  const fixedResolvedReasons = new Set(['T2', 'T1', 'SL', 'TIME_EXIT']);
  const ema9ResolvedReasons = new Set(['HARD_SL', 'EMA9_CLOSE', 'TIME_EXIT']);
  const ema21ResolvedReasons = new Set(['HARD_SL', 'EMA21_CLOSE', 'TIME_EXIT']);

  return {
    fixedBaseline: computeShadowExitAggregate(
      triggered.map((e) => ({
        returnPct: e.shadowExits.fixedBaseline.returnPct,
        exitSessionOffset: e.shadowExits.fixedBaseline.exitSessionOffset,
        isResolved: fixedResolvedReasons.has(e.shadowExits.fixedBaseline.exitReason),
      })),
      false
    ),
    ema9Trail: computeShadowExitAggregate(
      triggered.map((e) => ({
        returnPct: e.shadowExits.ema9Trail.returnPct,
        exitSessionOffset: e.shadowExits.ema9Trail.exitSessionOffset,
        whipsawExit: e.shadowExits.ema9Trail.whipsawExit,
        isResolved: ema9ResolvedReasons.has(e.shadowExits.ema9Trail.exitReason),
      })),
      true
    ),
    ema21Trail: computeShadowExitAggregate(
      triggered.map((e) => ({
        returnPct: e.shadowExits.ema21Trail.returnPct,
        exitSessionOffset: e.shadowExits.ema21Trail.exitSessionOffset,
        whipsawExit: e.shadowExits.ema21Trail.whipsawExit,
        isResolved: ema21ResolvedReasons.has(e.shadowExits.ema21Trail.exitReason),
      })),
      true
    ),
  };
}

const SHADOW_FIXED_RESOLVED_REASONS = new Set(['T2', 'T1', 'SL', 'TIME_EXIT']);
const UNCLASSIFIED_SECTORS = new Set([
  '',
  'UNCLASSIFIED',
  'GENERAL',
  'UNKNOWN',
  'N/A',
  'NA',
  'OTHER',
  'OTHERS',
]);
const SECTOR_RETURN_LOOKBACK_SESSIONS = 20;
const SECTOR_MIN_CONSTITUENTS = 3;

function normalizeSectorKey(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned || UNCLASSIFIED_SECTORS.has(cleaned)) return null;
  return cleaned;
}

function findLatestIdxOnOrBefore(
  bars: ReadonlyArray<{ date: string }>,
  targetDate: string
): number {
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].date <= targetDate) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function buildNiftyEma44Lookup(
  rawBars: ReadonlyArray<{ date: string; close: number }> | undefined
): (entryDate: string) => boolean | null {
  if (!rawBars || rawBars.length < 44) {
    return () => null;
  }
  const byDate = new Map<string, number>();
  for (const b of rawBars) {
    if (
      b &&
      typeof b.date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(b.date) &&
      typeof b.close === 'number' &&
      Number.isFinite(b.close) &&
      b.close > 0
    ) {
      byDate.set(b.date, b.close);
    }
  }
  const sorted = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));
  if (sorted.length < 44) {
    return () => null;
  }
  const ema44Series = calculateEmaSeries(
    sorted.map((b) => b.close),
    44
  );

  return (entryDate: string): boolean | null => {
    if (!entryDate || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return null;
    const idx = findLatestIdxOnOrBefore(sorted, entryDate);
    if (idx < 0) return null;
    const matched = sorted[idx];
    const ageDays = diffCalendarDaysIso(matched.date, entryDate);
    if (ageDays === null || ageDays > 10) return null;
    const ema44 = ema44Series[idx] ?? null;
    if (ema44 === null || !Number.isFinite(ema44) || ema44 <= 0) return null;
    return matched.close > ema44;
  };
}

function buildTop3SectorsLookup(params: {
  historyBySymbol: Map<string, DailyBhavRow[]>;
  screenerBySymbol: Map<string, ScreenerRow>;
  overrideByDate?: ReadonlyMap<string, ReadonlySet<string>>;
}): (entryDate: string) => ReadonlySet<string> | null {
  if (params.overrideByDate) {
    const normalizedMap = new Map<string, Set<string>>();
    for (const [dt, set] of params.overrideByDate.entries()) {
      const normalized = new Set<string>();
      for (const s of set) {
        const key = normalizeSectorKey(s);
        if (key) normalized.add(key);
      }
      normalizedMap.set(dt, normalized);
    }
    return (entryDate: string) => normalizedMap.get(entryDate) ?? null;
  }

  // Lazy point-in-time sector cache computed strictly on or before entryDate from existing EQ history
  const cleanBySector: Array<{ sectorKey: string; bars: DailyBhavRow[] }> = [];
  for (const [symRaw, row] of params.screenerBySymbol.entries()) {
    const sectorKey = normalizeSectorKey(row.providerSector);
    if (!sectorKey) continue;
    const sym = symRaw.trim().toUpperCase();
    const bars = selectCleanEqBars(params.historyBySymbol.get(sym));
    if (bars.length <= SECTOR_RETURN_LOOKBACK_SESSIONS) continue;
    cleanBySector.push({ sectorKey, bars });
  }
  const cacheByDate = new Map<string, ReadonlySet<string> | null>();

  return (entryDate: string): ReadonlySet<string> | null => {
    if (!entryDate || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return null;
    if (cacheByDate.has(entryDate)) {
      return cacheByDate.get(entryDate) ?? null;
    }
    if (cleanBySector.length === 0) {
      cacheByDate.set(entryDate, null);
      return null;
    }

    const aggBySector = new Map<string, { sum: number; count: number }>();
    for (const item of cleanBySector) {
      const idx = findLatestIdxOnOrBefore(item.bars, entryDate);
      if (idx < SECTOR_RETURN_LOOKBACK_SESSIONS) continue;
      const latest = item.bars[idx];
      const ageDays = diffCalendarDaysIso(latest.date, entryDate);
      if (ageDays === null || ageDays > 10) continue;
      const base = item.bars[idx - SECTOR_RETURN_LOOKBACK_SESSIONS];
      const latestClose = latest.close;
      const baseClose = base.close;
      if (
        latestClose === null ||
        baseClose === null ||
        !Number.isFinite(latestClose) ||
        !Number.isFinite(baseClose) ||
        baseClose <= 0
      ) {
        continue;
      }
      const retPct = ((latestClose - baseClose) / baseClose) * 100;
      const prev = aggBySector.get(item.sectorKey) ?? { sum: 0, count: 0 };
      prev.sum += retPct;
      prev.count += 1;
      aggBySector.set(item.sectorKey, prev);
    }

    const ranked: Array<{ sectorKey: string; avgRetPct: number }> = [];
    for (const [sectorKey, stats] of aggBySector.entries()) {
      if (stats.count < SECTOR_MIN_CONSTITUENTS) continue;
      ranked.push({ sectorKey, avgRetPct: stats.sum / stats.count });
    }
    if (ranked.length < 3) {
      cacheByDate.set(entryDate, null);
      return null;
    }
    ranked.sort((a, b) => {
      if (b.avgRetPct !== a.avgRetPct) return b.avgRetPct - a.avgRetPct;
      return a.sectorKey.localeCompare(b.sectorKey);
    });
    const top3 = new Set(ranked.slice(0, 3).map((r) => r.sectorKey));
    cacheByDate.set(entryDate, top3);
    return top3;
  };
}

function emptyShadowFilterBucket(): ShadowFilterBucketStats {
  return {
    sampleSize: null,
    resolvedCount: null,
    winRatePct: null,
    avgReturnPct: null,
    profitFactor: null,
    filteredOutCount: null,
  };
}

function isResolvedFixedEntry(entry: RadarLogbookEntry): boolean {
  const fixed = entry.shadowExits?.fixedBaseline;
  return (
    entry.observationState === 'ENTRY_TRIGGERED' &&
    Boolean(fixed) &&
    SHADOW_FIXED_RESOLVED_REASONS.has(fixed!.exitReason) &&
    typeof fixed!.returnPct === 'number' &&
    Number.isFinite(fixed!.returnPct)
  );
}

function computeShadowFilterBucket(
  resolved: ReadonlyArray<RadarLogbookEntry>,
  predicate: (entry: RadarLogbookEntry) => boolean | null,
  isBaseline = false
): ShadowFilterBucketStats {
  if (resolved.length === 0) return emptyShadowFilterBucket();

  if (isBaseline) {
    let sumRet = 0;
    let wins = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    for (const entry of resolved) {
      const ret = entry.shadowExits!.fixedBaseline.returnPct as number;
      sumRet += ret;
      if (ret > 0) {
        wins += 1;
        grossProfit += ret;
      } else if (ret < 0) {
        grossLoss += Math.abs(ret);
      }
    }
    return {
      sampleSize: resolved.length,
      resolvedCount: resolved.length,
      winRatePct: round2((wins / resolved.length) * 100),
      avgReturnPct: round2(sumRet / resolved.length),
      profitFactor: grossLoss > 0 ? round2(grossProfit / grossLoss) : null,
      filteredOutCount: 0,
    };
  }

  let knownCount = 0;
  let filteredOutCount = 0;
  const passed: RadarLogbookEntry[] = [];
  for (const entry of resolved) {
    const decision = predicate(entry);
    if (decision === null) continue;
    knownCount += 1;
    if (decision === true) passed.push(entry);
    else filteredOutCount += 1;
  }

  if (knownCount === 0) return emptyShadowFilterBucket();
  if (passed.length === 0) {
    return {
      sampleSize: 0,
      resolvedCount: 0,
      winRatePct: null,
      avgReturnPct: null,
      profitFactor: null,
      filteredOutCount,
    };
  }

  let sumRet = 0;
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  for (const entry of passed) {
    const ret = entry.shadowExits!.fixedBaseline.returnPct as number;
    sumRet += ret;
    if (ret > 0) {
      wins += 1;
      grossProfit += ret;
    } else if (ret < 0) {
      grossLoss += Math.abs(ret);
    }
  }

  return {
    sampleSize: passed.length,
    resolvedCount: passed.length,
    winRatePct: round2((wins / passed.length) * 100),
    avgReturnPct: round2(sumRet / passed.length),
    profitFactor: grossLoss > 0 ? round2(grossProfit / grossLoss) : null,
    filteredOutCount,
  };
}

function attachShadowFilterTagsAndBuildComparison(params: {
  entries: RadarLogbookEntry[];
  historyBySymbol: Map<string, DailyBhavRow[]>;
  screenerBySymbol: Map<string, ScreenerRow>;
  niftyBars?: ReadonlyArray<{ date: string; close: number }>;
  top3SectorsByDate?: ReadonlyMap<string, ReadonlySet<string>>;
}): ShadowFilterComparison {
  const getNiftyAboveEma44 = buildNiftyEma44Lookup(params.niftyBars);
  const getTop3Sectors = buildTop3SectorsLookup({
    historyBySymbol: params.historyBySymbol,
    screenerBySymbol: params.screenerBySymbol,
    overrideByDate: params.top3SectorsByDate,
  });

  const resolved: RadarLogbookEntry[] = [];
  for (const entry of params.entries) {
    if (!isResolvedFixedEntry(entry)) continue;
    const entryDate = entry.entryTriggerDate || '';
    const niftyAboveEma44 = getNiftyAboveEma44(entryDate);
    const sectorKey = normalizeSectorKey(entry.sector);
    const top3Set = sectorKey ? getTop3Sectors(entryDate) : null;
    const inTop3Sector =
      sectorKey && top3Set !== null ? top3Set.has(sectorKey) : null;
    const regimeAndSectorPass: boolean | null =
      niftyAboveEma44 === true && inTop3Sector === true
        ? true
        : niftyAboveEma44 === false || inTop3Sector === false
          ? false
          : null;

    const tags: ShadowFilterTags = {
      niftyAboveEma44,
      inTop3Sector,
      regimeAndSectorPass,
    };
    entry.shadowFilterTags = tags;
    resolved.push(entry);
  }

  return {
    allEntries: computeShadowFilterBucket(resolved, () => true, true),
    niftyGtEma44Only: computeShadowFilterBucket(
      resolved,
      (e) => e.shadowFilterTags?.niftyAboveEma44 ?? null
    ),
    top3SectorOnly: computeShadowFilterBucket(
      resolved,
      (e) => e.shadowFilterTags?.inTop3Sector ?? null
    ),
    niftyGtEma44AndTop3Sector: computeShadowFilterBucket(
      resolved,
      (e) => e.shadowFilterTags?.regimeAndSectorPass ?? null
    ),
  };
}

interface CampaignSpec {
  symbol: string;
  campaignNumber: number;
  datesSeen: string[];
  firstSnapshot: StoredT1T2SnapshotEntry | null;
  latestSnapshot: StoredT1T2SnapshotEntry | null;
  bestTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' | 'NONE';
  latestTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' | 'NONE';
  swingRadarItem: SwingRadarItem | null;
}

interface EvaluatedCampaign {
  entry: RadarLogbookEntry;
  resolvedDate: string | null;
  isClosedCampaign: boolean;
}

function evaluateCampaign(params: {
  spec: CampaignSpec;
  bars: DailyBhavRow[];
  screenerRow: ScreenerRow | undefined;
  fund: FundamentalProfile | undefined;
  gate: { status: RadarLogbookEntry['fundamentalStatus']; summary: string };
  windowEndDate: string;
  maxWaitSessions: number;
  symbolSnapshotsByDate?: ReadonlyMap<string, StoredT1T2SnapshotEntry>;
}): EvaluatedCampaign | null {
  const { spec, screenerRow, fund, gate, windowEndDate, maxWaitSessions } = params;
  // Enforce the requested as-of boundary before any lifecycle, P&L or shadow-exit
  // calculation. Future bars must not influence a historical Logbook snapshot.
  const bars = params.bars.filter((bar) => !windowEndDate || bar.date <= windowEndDate);
  if (bars.length === 0) return null;
  const sym = spec.symbol;
  const latestBar = bars[bars.length - 1];
  const radarDetectedDate = spec.datesSeen[0];
  const latestSeenDate = spec.datesSeen[spec.datesSeen.length - 1];

  let detectIdx = bars.findIndex((b) => b.date === radarDetectedDate);
  if (detectIdx < 0) {
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i].date <= radarDetectedDate) {
        detectIdx = i;
        break;
      }
    }
  }
  if (detectIdx < 0) return null;

  const detectBar = bars[detectIdx];
  const detectClose = detectBar.close as number;
  const prevDetectClose = bars[detectIdx - 1]?.close ?? detectBar.prevClose ?? detectClose;
  const detectHigh = detectBar.high ?? detectClose;
  const detectLow = detectBar.low ?? detectClose;

  const closesUpToDetect = bars.slice(0, detectIdx + 1).map((b) => b.close as number);
  const ema21Series = closesUpToDetect.length >= 21 ? calculateEmaSeries(closesUpToDetect, 21) : [];
  const ema44Series = closesUpToDetect.length >= 44 ? calculateEmaSeries(closesUpToDetect, 44) : [];
  const ema21 = ema21Series.at(-1) ?? spec.firstSnapshot?.ema21 ?? spec.swingRadarItem?.ema21 ?? null;
  const ema44 = ema44Series.at(-1) ?? spec.firstSnapshot?.ema44 ?? spec.swingRadarItem?.ema44 ?? null;
  const atr14 = computeCleanAtr14(bars, detectIdx, 14);

  let high35 = 0;
  for (let i = Math.max(0, detectIdx - 35); i < detectIdx; i++) {
    const h = bars[i].high ?? (bars[i].close as number);
    if (h > high35) high35 = h;
  }
  const distFromEma21Pct =
    ema21 !== null && ema21 > 0 ? round2(((detectClose - ema21) / ema21) * 100) : null;
  const distFrom35dHighPct =
    high35 > 0 ? round2(((detectClose - high35) / high35) * 100) : null;

  const srItem = spec.swingRadarItem;
  const snap = spec.firstSnapshot;
  const latestSnap = spec.latestSnapshot;
  const isLatestDaySwingRadar = Boolean(srItem && radarDetectedDate === windowEndDate);

  const touchedEma21Retest =
    ema21 !== null &&
    ema21 > 0 &&
    detectLow <= ema21 * 1.015 &&
    detectClose >= ema21 * 0.99 &&
    (detectClose >= prevDetectClose || (detectBar.open !== null && detectClose > detectBar.open));
  const touchedEma44Retest =
    ema44 !== null &&
    ema44 > 0 &&
    detectLow <= ema44 * 1.015 &&
    detectClose >= ema44 * 0.99 &&
    (detectClose >= prevDetectClose || (detectBar.open !== null && detectClose > detectBar.open));

  const isBreakoutDetect =
    isLatestDaySwingRadar && srItem
      ? srItem.setupType === 'TIGHT_BASE_BREAKOUT'
      : spec.firstSnapshot?.swingTier === 'TIER_1_READY' ||
        (distFrom35dHighPct !== null &&
          distFrom35dHighPct >= -4.5 &&
          (snap?.rvol ?? 0) >= 1.4 &&
          detectClose > prevDetectClose);

  let entrySetupType: ObservationSetupType;
  if (touchedEma21Retest || touchedEma44Retest || srItem?.ema21RetestBounce || srItem?.ema44RetestBounce) {
    entrySetupType = 'RETEST_ENTRY';
  } else if (isBreakoutDetect) {
    entrySetupType = 'CONSOLIDATION_BREAKOUT';
  } else {
    entrySetupType = 'PULLBACK_ENTRY';
  }

  const radarSetupKind =
    isLatestDaySwingRadar && srItem
      ? srItem.setupType
      : isBreakoutDetect
        ? 'TIGHT_BASE_BREAKOUT'
        : 'PULLBACK_IN_UPTREND';

  let initialActionLabel: string;
  if (isLatestDaySwingRadar && srItem) {
    initialActionLabel = srItem.actionStance;
  } else if (
    distFromEma21Pct !== null &&
    ((radarSetupKind !== 'TIGHT_BASE_BREAKOUT' && distFromEma21Pct > 4.5) ||
      (radarSetupKind === 'TIGHT_BASE_BREAKOUT' && distFromEma21Pct > 7.5))
  ) {
    initialActionLabel = 'DO_NOT_CHASE';
  } else if (distFromEma21Pct !== null && distFromEma21Pct > 2.5) {
    initialActionLabel = 'WAIT_PULLBACK';
  } else {
    initialActionLabel = 'BUY_IN_ZONE';
  }

  const setupTitle =
    srItem && isLatestDaySwingRadar
      ? srItem.setupTitle
      : entrySetupType === 'RETEST_ENTRY'
        ? touchedEma44Retest
          ? 'EMA44 Retest Bounce'
          : 'EMA21 Retest Bounce'
        : entrySetupType === 'CONSOLIDATION_BREAKOUT'
          ? 'T1 Consolidation Breakout'
          : 'Pullback to EMA21 Support';

  let plannedEntryZone: { low: number; high: number };
  let stopLoss: number;
  let target1: number;
  let target2: number;

  if (initialActionLabel === 'BUY_IN_ZONE') {
    const plan =
      isLatestDaySwingRadar && srItem?.tradePlan
        ? srItem.tradePlan
        : buildSwingRadarTradePlan({
            closePrice: detectClose,
            setupType: radarSetupKind,
            ema21,
            ema44,
            atr14,
          });
    if (plan) {
      plannedEntryZone = { low: plan.entryLow, high: plan.entryHigh };
      stopLoss = plan.stopLoss;
      target1 = plan.target1;
      target2 = plan.target2;
    } else {
      plannedEntryZone = { low: round2(detectClose * 0.985), high: round2(detectClose * 1.01) };
      const fb = buildFallbackRiskPlan({
        anchorPrice: detectClose,
        zoneLow: plannedEntryZone.low,
        zoneHigh: plannedEntryZone.high,
        atr14,
        ema44,
      });
      stopLoss = fb.stopLoss;
      target1 = fb.target1;
      target2 = fb.target2;
    }
  } else {
    const supportBase =
      ema21 !== null && ema21 > 0 && ema21 < detectClose * 0.995
        ? ema21
        : detectClose * 0.965;
    const zoneLow = round2(supportBase * 0.99);
    const zoneHigh = round2(
      Math.min(detectClose * 0.988, Math.max(zoneLow * 1.01, supportBase * 1.015))
    );
    plannedEntryZone = {
      low: Math.min(zoneLow, zoneHigh),
      high: Math.max(zoneLow, zoneHigh),
    };
    const fb = buildFallbackRiskPlan({
      anchorPrice: plannedEntryZone.high,
      zoneLow: plannedEntryZone.low,
      zoneHigh: plannedEntryZone.high,
      atr14,
      ema44,
    });
    stopLoss = fb.stopLoss;
    target1 = fb.target1;
    target2 = fb.target2;
  }

  const anchorForRR = initialActionLabel === 'BUY_IN_ZONE' ? detectClose : plannedEntryZone.high;
  const riskPerShare = Math.max(0.05, anchorForRR - stopLoss);
  const riskRewardRatio = round2((target1 - anchorForRR) / riskPerShare);

  // Stage 1 -> Stage 2 Lifecycle Walkthrough (Zero Fabrication + Bounce Confirmation)
  let observationState: ObservationState = 'OBSERVING';
  let entryTriggerDate: string | null = null;
  let entryTriggerPrice: number | null = null;
  let triggerIdx: number | null = null;
  let sessionsWaitedForEntry: number | null = null;
  let resolvedDate: string | null = null;
  let stateReason = '';

  const sessionsElapsedSinceDetect = Math.max(0, bars.length - 1 - detectIdx);
  const nextEarningsDate = fund?.nextEarningsDate || screenerRow?.nextEarningsDate || '';

  if (initialActionLabel === 'BUY_IN_ZONE') {
    observationState = 'ENTRY_TRIGGERED';
    entryTriggerDate = detectBar.date;
    entryTriggerPrice = round2(detectClose);
    triggerIdx = detectIdx;
    sessionsWaitedForEntry = 0;
    stateReason = `Entry triggered in scanner zone on ${detectBar.date} at ₹${entryTriggerPrice.toFixed(2)}`;
  } else if (initialActionLabel === 'RED_FLAG_BLOCKED') {
    observationState = 'INVALIDATED';
    resolvedDate = detectBar.date;
    stateReason = 'Blocked by corporate red-flag alert';
  } else {
    const waitEndIdx = Math.min(bars.length - 1, detectIdx + maxWaitSessions);
    for (let j = detectIdx + 1; j <= waitEndIdx; j++) {
      const b = bars[j];
      const bLow = b.low ?? (b.close as number);
      const bHigh = b.high ?? (b.close as number);
      const bClose = b.close as number;
      const bOpen = b.open ?? bClose;
      const prevBarClose = bars[j - 1]?.close ?? b.prevClose ?? bClose;
      const waited = j - detectIdx;

      if (bClose <= stopLoss || (bLow <= stopLoss && bHigh < plannedEntryZone.low)) {
        observationState = 'INVALIDATED';
        sessionsWaitedForEntry = waited;
        resolvedDate = b.date;
        stateReason = `Broke SL ₹${stopLoss.toFixed(2)} on ${b.date} before confirmed entry`;
        break;
      }

      // If waiting because of imminent earnings risk, do not enter until earnings date has passed
      if (
        initialActionLabel === 'AVOID_RESULT_RISK' &&
        nextEarningsDate &&
        b.date <= nextEarningsDate
      ) {
        continue;
      }

      // Consolidation breakout trigger (if waiting and breaks above detection high with volume confirmation)
      if (
        entrySetupType === 'CONSOLIDATION_BREAKOUT' &&
        initialActionLabel === 'WAIT_PULLBACK' &&
        bClose > detectHigh &&
        bClose >= bOpen
      ) {
        const bRvol = computeLocalRvolAtIndex(bars, j);
        if (bRvol === null || bRvol >= 1.25) {
          observationState = 'ENTRY_TRIGGERED';
          entryTriggerDate = b.date;
          entryTriggerPrice = round2(bClose);
          triggerIdx = j;
          sessionsWaitedForEntry = waited;
          // Recalibrate breakout plan risk above breakout level
          const fbBrk = buildFallbackRiskPlan({
            anchorPrice: entryTriggerPrice,
            zoneLow: detectHigh,
            zoneHigh: entryTriggerPrice,
            atr14,
            ema44,
          });
          stopLoss = fbBrk.stopLoss;
          target1 = fbBrk.target1;
          target2 = fbBrk.target2;
          stateReason = `Consolidation breakout > ₹${detectHigh.toFixed(1)} on ${b.date} (${waited}d wait)`;
          break;
        }
      }

      // Pullback / Retest trigger: require price touch AND bullish bounce/close confirmation (no falling knife!)
      const touchedZone = bLow <= plannedEntryZone.high && bHigh >= plannedEntryZone.low;
      if (touchedZone && bClose > stopLoss && bClose >= plannedEntryZone.low * 0.995) {
        const range = bHigh - bLow;
        const bClv = range > 0 ? (bClose - bLow) / range : null;
        const hasBounceConfirm =
          range > 0 &&
          (bClose >= bOpen || (bClv !== null && bClv >= 0.45) || bClose >= prevBarClose);
        if (hasBounceConfirm) {
          observationState = 'ENTRY_TRIGGERED';
          entryTriggerDate = b.date;
          entryTriggerPrice = resolveZoneFillPrice(b, plannedEntryZone.low, plannedEntryZone.high);
          triggerIdx = j;
          sessionsWaitedForEntry = waited;
          stateReason = `Bounce-confirmed pullback in ₹${plannedEntryZone.low.toFixed(1)}–₹${plannedEntryZone.high.toFixed(1)} on ${b.date} (${waited}d wait)`;
          break;
        }
      }
    }

    if (observationState === 'OBSERVING') {
      if (sessionsElapsedSinceDetect >= maxWaitSessions) {
        observationState = 'MISSED_EXPIRED';
        sessionsWaitedForEntry = maxWaitSessions;
        resolvedDate = bars[Math.min(bars.length - 1, detectIdx + maxWaitSessions)].date;
        stateReason = `No confirmed entry within ${maxWaitSessions} sessions — expired (${initialActionLabel})`;
      } else {
        sessionsWaitedForEntry = sessionsElapsedSinceDetect;
        stateReason =
          initialActionLabel === 'AVOID_RESULT_RISK'
            ? `Waiting for earnings (${nextEarningsDate || 'imminent'}) & zone hold (${sessionsElapsedSinceDetect}/${maxWaitSessions}d)`
            : `Waiting for bounce pullback in ₹${plannedEntryZone.low.toFixed(1)}–₹${plannedEntryZone.high.toFixed(1)} (${sessionsElapsedSinceDetect}/${maxWaitSessions}d)`;
      }
    }
  }

  // Symmetric Exit & T1 Trail-to-Cost P&L Simulation (ENTRY_TRIGGERED ONLY)
  let dailyReturnPct: number | null = null;
  let cumulativeReturnPct: number | null = null;
  let profitLossPerShareInr: number | null = null;
  let profitLossStatus: RadarLogbookEntry['profitLossStatus'] = 'EXCLUDED';
  let daysAgoTriggered: number | null = null;
  let sessionsSinceTriggered: number | null = null;
  let rawMtmReturnPct: number | null = null;
  let trailedStopHit = false;
  let t1Hit = false;
  let t1HitDate: string | null = null;
  let t1BarIdx = -1;
  let t2Hit = false;
  let t2HitDate: string | null = null;
  let slHit = false;
  let slHitDate: string | null = null;
  let slBarIdx = -1;
  let t2BarIdx = -1;
  let trailedStopBarIdx = -1;
  let shadowExits: ShadowExitsComparison | undefined;

  const latestClosePrice = round2(latestBar.close as number);

  if (
    observationState === 'ENTRY_TRIGGERED' &&
    triggerIdx !== null &&
    entryTriggerPrice !== null &&
    entryTriggerPrice > 0
  ) {
    daysAgoTriggered = entryTriggerDate
      ? diffCalendarDaysIso(entryTriggerDate, windowEndDate || latestBar.date)
      : null;
    sessionsSinceTriggered = Math.max(0, bars.length - 1 - triggerIdx);

    const latestPrevClose =
      bars.length >= 2 ? (bars[bars.length - 2].close as number) : latestBar.prevClose;
    if (latestPrevClose !== null && Number.isFinite(latestPrevClose) && latestPrevClose > 0) {
      dailyReturnPct = round2(((latestClosePrice - latestPrevClose) / latestPrevClose) * 100);
    }

    const startEvalIdx = triggerIdx === detectIdx ? triggerIdx + 1 : triggerIdx;
    for (let k = startEvalIdx; k < bars.length; k++) {
      const b = bars[k];
      const bLow = b.low ?? (b.close as number);
      const bHigh = b.high ?? (b.close as number);
      const bClose = b.close as number;

      if (!t1Hit) {
        const hitSlHere =
          k === triggerIdx ? bClose <= stopLoss : bLow <= stopLoss || bClose <= stopLoss;
        if (hitSlHere) {
          slHit = true;
          slHitDate = b.date;
          slBarIdx = k;
          resolvedDate = b.date;
          break;
        }
        if (bHigh >= target1) {
          t1Hit = true;
          t1HitDate = b.date;
          t1BarIdx = k;
        }
      }

      if (t1Hit && !t2Hit) {
        if (bHigh >= target2 && k >= t1BarIdx) {
          t2Hit = true;
          t2HitDate = b.date;
          t2BarIdx = k;
          resolvedDate = b.date;
          break;
        }
        // After T1 hit on an earlier session, trailing SL rests at Entry Cost
        if (k > t1BarIdx && bLow <= entryTriggerPrice) {
          trailedStopHit = true;
          trailedStopBarIdx = k;
          resolvedDate = b.date;
          break;
        }
      }
    }

    rawMtmReturnPct = round2(((latestClosePrice - entryTriggerPrice) / entryTriggerPrice) * 100);
    const t1Pct = ((target1 - entryTriggerPrice) / entryTriggerPrice) * 100;
    const t2Pct = ((target2 - entryTriggerPrice) / entryTriggerPrice) * 100;

    if (slHit && !t1Hit) {
      cumulativeReturnPct = round2(((stopLoss - entryTriggerPrice) / entryTriggerPrice) * 100);
      profitLossPerShareInr = round2(stopLoss - entryTriggerPrice);
    } else if (t2Hit) {
      // 50% booked at T1 + 50% booked at T2
      cumulativeReturnPct = round2(0.5 * t1Pct + 0.5 * t2Pct);
      profitLossPerShareInr = round2(
        0.5 * (target1 - entryTriggerPrice) + 0.5 * (target2 - entryTriggerPrice)
      );
    } else if (t1Hit && trailedStopHit) {
      // 50% booked at T1 + remaining 50% trailed cleanly to Entry Cost (0%)
      cumulativeReturnPct = round2(0.5 * t1Pct);
      profitLossPerShareInr = round2(0.5 * (target1 - entryTriggerPrice));
    } else if (t1Hit) {
      // 50% booked at T1 + 50% protected above Entry Cost
      cumulativeReturnPct = round2(0.5 * t1Pct + 0.5 * Math.max(0, rawMtmReturnPct));
      profitLossPerShareInr = round2(
        0.5 * (target1 - entryTriggerPrice) + 0.5 * Math.max(0, latestClosePrice - entryTriggerPrice)
      );
    } else {
      cumulativeReturnPct = rawMtmReturnPct;
      profitLossPerShareInr = round2(latestClosePrice - entryTriggerPrice);
    }

    if (cumulativeReturnPct > 0) profitLossStatus = 'PROFIT';
    else if (cumulativeReturnPct < 0) profitLossStatus = 'LOSS';
    else profitLossStatus = 'BREAKEVEN';

    // Non-blocking Shadow Exit Comparison (Fixed T1/T2 vs 9 EMA Close vs 21 EMA Close)
    let fixedBaseline: ShadowFixedBaselineExit;
    if (slHit && !t1Hit) {
      fixedBaseline = {
        returnPct: cumulativeReturnPct,
        exitSessionOffset: slBarIdx >= triggerIdx ? slBarIdx - triggerIdx : null,
        exitReason: 'SL',
      };
    } else if (t2Hit) {
      fixedBaseline = {
        returnPct: cumulativeReturnPct,
        exitSessionOffset: t2BarIdx >= triggerIdx ? t2BarIdx - triggerIdx : null,
        exitReason: 'T2',
      };
    } else if (t1Hit && trailedStopHit) {
      fixedBaseline = {
        returnPct: cumulativeReturnPct,
        exitSessionOffset: trailedStopBarIdx >= triggerIdx ? trailedStopBarIdx - triggerIdx : null,
        exitReason: 'T1',
      };
    } else if (t1Hit) {
      fixedBaseline = {
        returnPct: cumulativeReturnPct,
        exitSessionOffset: t1BarIdx >= triggerIdx ? t1BarIdx - triggerIdx : null,
        exitReason: 'T1',
      };
    } else if (sessionsSinceTriggered >= SHADOW_MAX_HOLD_SESSIONS) {
      const timeBar = bars[triggerIdx + SHADOW_MAX_HOLD_SESSIONS];
      fixedBaseline = {
        returnPct: round2((((timeBar.close as number) - entryTriggerPrice) / entryTriggerPrice) * 100),
        exitSessionOffset: SHADOW_MAX_HOLD_SESSIONS,
        exitReason: 'TIME_EXIT',
      };
    } else {
      fixedBaseline = {
        returnPct: null,
        exitSessionOffset: null,
        exitReason: 'OPEN',
      };
    }

    const allCloses = bars.map((b) => b.close as number);
    const ema9Series = allCloses.length >= 9 ? calculateEmaSeries(allCloses, 9) : [];
    const ema21FullSeries = allCloses.length >= 21 ? calculateEmaSeries(allCloses, 21) : [];

    const ema9Trail: ShadowEmaTrailExit<ShadowEma9ExitReason> =
      allCloses.length < 9
        ? { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'UNAVAILABLE' }
        : simulateShadowEmaTrailExit({
            bars,
            emaSeries: ema9Series,
            closeExitReason: 'EMA9_CLOSE',
            triggerIdx,
            startEvalIdx,
            entryTriggerPrice,
            stopLoss,
            target1,
            target2,
          });

    const ema21Trail: ShadowEmaTrailExit<ShadowEma21ExitReason> =
      allCloses.length < 21
        ? { returnPct: null, exitSessionOffset: null, whipsawExit: null, exitReason: 'UNAVAILABLE' }
        : simulateShadowEmaTrailExit({
            bars,
            emaSeries: ema21FullSeries,
            closeExitReason: 'EMA21_CLOSE',
            triggerIdx,
            startEvalIdx,
            entryTriggerPrice,
            stopLoss,
            target1,
            target2,
          });

    shadowExits = { fixedBaseline, ema9Trail, ema21Trail };
  }

  let outcomeBadge: RadarLogbookEntry['outcomeBadge'];
  if (observationState === 'ENTRY_TRIGGERED') {
    if (slHit && !t1Hit) outcomeBadge = 'SL_HIT';
    else if (t2Hit) outcomeBadge = 'T2_HIT';
    else if (t1Hit && trailedStopHit) outcomeBadge = 'T1_TRAILED_COST';
    else if (t1Hit) outcomeBadge = 'T1_HIT';
    else outcomeBadge = 'ACTIVE_OPEN';
  } else if (observationState === 'MISSED_EXPIRED') {
    outcomeBadge = 'MISSED_EXPIRED';
  } else if (observationState === 'INVALIDATED') {
    outcomeBadge = 'INVALIDATED';
  } else {
    outcomeBadge = 'OBSERVING';
  }

  const isClosedCampaign =
    observationState === 'MISSED_EXPIRED' ||
    observationState === 'INVALIDATED' ||
    outcomeBadge === 'SL_HIT' ||
    outcomeBadge === 'T2_HIT' ||
    outcomeBadge === 'T1_TRAILED_COST';

  const inSwingRadar = Boolean(srItem);
  const sourceBadge: RadarLogbookSourceBadge = inSwingRadar
    ? 'SWING_RADAR'
    : spec.bestTier === 'TIER_1_READY'
      ? 'T1_READY'
      : 'T2_ACCUMULATION';

  const pitIdx = triggerIdx ?? detectIdx;
  const pitBar = bars[pitIdx];
  const pitDate = pitBar.date;
  const pitSnap =
    params.symbolSnapshotsByDate?.get(pitDate) ??
    (pitDate === detectBar.date ? snap : null);
  const isPitLatestSession = Boolean(windowEndDate && pitDate === windowEndDate);

  const pitDelivPer =
    typeof pitBar.delivPer === 'number' && Number.isFinite(pitBar.delivPer)
      ? round2(pitBar.delivPer)
      : (pitSnap?.delivPer ?? (isPitLatestSession ? (srItem?.delivPer ?? null) : null));
  const localPitRvol = computeLocalRvolAtIndex(bars, pitIdx);
  const pitRvol =
    localPitRvol !== null
      ? round2(localPitRvol)
      : (pitSnap?.rvol ?? (isPitLatestSession ? (srItem?.rvol ?? null) : null));
  const localPitTurnover = computeLocalAvgTurnover20DCr(bars, pitIdx);
  const pitAvgTurnover20DCr =
    localPitTurnover !== null
      ? localPitTurnover
      : (pitSnap?.avgTurnover20DCr ?? (isPitLatestSession ? (srItem?.avgTurnover20DCr ?? null) : null));

  return {
    resolvedDate,
    isClosedCampaign,
    entry: {
      campaignId: `${sym}-${radarDetectedDate}`,
      campaignNumber: spec.campaignNumber,
      isLatestCampaign: true,
      symbol: sym,
      companyName: srItem?.companyName || screenerRow?.companyName || latestSnap?.companyName || sym,
      sector:
        srItem?.providerSector || screenerRow?.providerSector || latestSnap?.sector || 'Unclassified',
      marketCapCr: srItem?.marketCapCr ?? screenerRow?.marketCapCr ?? null,
      marketCapCategory: srItem?.marketCapCategory ?? screenerRow?.marketCapCategory ?? 'UNKNOWN',
      radarDetectedDate,
      latestSeenDate,
      daysSeenIn21D: spec.datesSeen.length,
      datesSeenIn21D: [...spec.datesSeen].sort((a, b) => b.localeCompare(a)),
      swingTier: spec.latestTier !== 'NONE' ? spec.latestTier : spec.bestTier,
      inSwingRadar,
      sourceBadge,
      swingRadarStance: srItem?.actionStance ?? null,
      swingRadarConfidence: srItem?.confidenceScore ?? null,
      fundamentalStatus: gate.status,
      fundamentalSummary: gate.summary,
      initialActionLabel,
      entrySetupType,
      setupTitle,
      plannedEntryZone,
      detectClosePrice: round2(detectClose),
      latestClosePrice,
      stopLoss,
      target1,
      target2,
      riskRewardRatio: Number.isFinite(riskRewardRatio) ? riskRewardRatio : 2.0,
      observationState,
      waitWindowSessions: maxWaitSessions,
      sessionsElapsedSinceDetect,
      sessionsWaitedForEntry,
      entryTriggerDate,
      entryTriggerPrice,
      daysAgoTriggered,
      sessionsSinceTriggered,
      dailyReturnPct,
      cumulativeReturnPct,
      profitLossPerShareInr,
      profitLossStatus,
      rawMtmReturnPct,
      trailedStopHit,
      t1Hit,
      t1HitDate,
      t2Hit,
      t2HitDate,
      slHit,
      slHitDate,
      outcomeBadge,
      delivPer: pitDelivPer,
      rvol: pitRvol,
      avgTurnover20DCr: pitAvgTurnover20DCr,
      ema21: ema21 !== null ? round2(ema21) : null,
      ema44: ema44 !== null ? round2(ema44) : null,
      stateReason,
      ...(shadowExits ? { shadowExits } : {}),
    },
  };
}

export function buildRadarLogbook(params: BuildRadarLogbookParams): RadarLogbookResponse {
  const windowDays = Math.min(30, Math.max(5, Math.round(params.windowDays ?? 21)));
  const maxWaitSessions = Math.min(7, Math.max(1, Math.round(params.maxWaitSessions ?? 5)));
  const sourceFilter: RadarLogbookSourceFilter = params.sourceFilter ?? 'ALL';
  const search = (params.q ?? '').trim().toUpperCase();

  const sortedSnapshotDates = Object.keys(params.snapshotsByDate || {}).sort();
  const baseDates =
    params.sessionDates.length > 0 ? [...params.sessionDates].sort() : sortedSnapshotDates;
  const windowEndDate = params.latestDate || baseDates[baseDates.length - 1] || '';
  // Strict calendar-day cutoff (e.g., today minus 21 calendar days — never include older dates)
  const calendarCutoffStart = windowEndDate ? subtractCalendarDaysIso(windowEndDate, windowDays) : '';
  const windowDates = calendarCutoffStart
    ? baseDates.filter((d) => d >= calendarCutoffStart && d <= windowEndDate)
    : baseDates.filter((d) => !windowEndDate || d <= windowEndDate).slice(-windowDays);
  const windowStartDate = calendarCutoffStart || windowDates[0] || windowEndDate;

  interface SymbolAppearances {
    symbol: string;
    appearances: Array<{ date: string; snapshot: StoredT1T2SnapshotEntry }>;
    swingRadarItem: SwingRadarItem | null;
  }

  const bySymbol = new Map<string, SymbolAppearances>();

  for (const dt of sortedSnapshotDates) {
    if (windowStartDate && dt < windowStartDate) continue;
    if (windowEndDate && dt > windowEndDate) continue;
    const entries = params.snapshotsByDate[dt] || [];
    for (const entry of entries) {
      if (entry.swingTier !== 'TIER_1_READY' && entry.swingTier !== 'TIER_2_ACCUMULATION') {
        continue;
      }
      const sym = entry.symbol.trim().toUpperCase();
      let rec = bySymbol.get(sym);
      if (!rec) {
        rec = { symbol: sym, appearances: [], swingRadarItem: null };
        bySymbol.set(sym, rec);
      }
      rec.appearances.push({ date: dt, snapshot: entry });
    }
  }

  const swingRadarBySym = new Map<string, SwingRadarItem>();
  for (const sr of params.swingRadarItems) {
    const sym = sr.symbol.trim().toUpperCase();
    swingRadarBySym.set(sym, sr);
    const rec = bySymbol.get(sym);
    if (rec) {
      rec.swingRadarItem = sr;
    } else if (windowEndDate) {
      bySymbol.set(sym, { symbol: sym, appearances: [], swingRadarItem: sr });
    }
  }

  const allEntries: RadarLogbookEntry[] = [];

  for (const rec of bySymbol.values()) {
    const sym = rec.symbol;
    const bars = selectCleanEqBars(params.historyBySymbol.get(sym));
    if (bars.length === 0) continue;

    const screenerRow = params.screenerBySymbol.get(sym);
    const fund = params.fundamentalsBySymbol.get(sym);
    const srItem = rec.swingRadarItem;
    const firstSnap = rec.appearances[0]?.snapshot;

    const gate = srItem
      ? { status: srItem.fundamentalStatus, summary: srItem.fundamentalSummary }
      : evaluateStrongFundamentalGate({
          symbol: sym,
          providerSector: screenerRow?.providerSector || fund?.providerSector || firstSnap?.sector,
          companyName: screenerRow?.companyName || fund?.companyName || firstSnap?.companyName,
          source: fund?.source,
          fundamentalSources: fund?.fundamentalSources,
          bseFilingVerified: fund?.bseFilingVerified,
          revenueGrowthPct: fund?.revenueGrowthPct,
          profitGrowthPct: fund?.profitGrowthPct,
          roePct: fund?.roePct,
          rocePct: fund?.rocePct,
          debtToEquity: fund?.debtToEquity,
          interestCoverage: fund?.interestCoverage,
          operatingCashFlowInr: fund?.operatingCashFlowInr,
          trailingPE: fund?.trailingPE,
          priceToBook: fund?.priceToBook,
          promoterPledgePct: fund?.promoterPledgePct,
          isFinancingFormat: fund?.isFinancingFormat,
          quarterlyHistory: fund?.quarterlyHistory,
          checks: fund?.checks,
        });

    // Build chronological non-overlapping campaigns per symbol
    const apps = [...rec.appearances].sort((a, b) => a.date.localeCompare(b.date));
    const symbolSnapshotsByDate = new Map(apps.map((a) => [a.date, a.snapshot]));
    const symbolCampaigns: RadarLogbookEntry[] = [];

    if (apps.length === 0 && srItem && windowEndDate) {
      const evaluated = evaluateCampaign({
        spec: {
          symbol: sym,
          campaignNumber: 1,
          datesSeen: [windowEndDate],
          firstSnapshot: null,
          latestSnapshot: null,
          bestTier: 'NONE',
          latestTier: 'NONE',
          swingRadarItem: srItem,
        },
        bars,
        screenerRow,
        fund,
        gate,
        windowEndDate,
        maxWaitSessions,
        symbolSnapshotsByDate,
      });
      if (evaluated) symbolCampaigns.push(evaluated.entry);
    } else if (apps.length > 0) {
      let campaignIdx = 1;
      let startIdx = 0;

      while (startIdx < apps.length) {
        const seed = apps[startIdx];
        // Evaluate provisionally using all remaining appearances to detect resolution date
        const provisionalSpec: CampaignSpec = {
          symbol: sym,
          campaignNumber: campaignIdx,
          datesSeen: [seed.date],
          firstSnapshot: seed.snapshot,
          latestSnapshot: seed.snapshot,
          bestTier: seed.snapshot.swingTier,
          latestTier: seed.snapshot.swingTier,
          swingRadarItem: null,
        };
        const provisional = evaluateCampaign({
          spec: provisionalSpec,
          bars,
          screenerRow,
          fund,
          gate,
          windowEndDate,
          maxWaitSessions,
          symbolSnapshotsByDate,
        });
        if (!provisional) break;

        let nextStartIdx = apps.length;
        const groupedDates = [seed.date];
        let latestSnap = seed.snapshot;
        let bestTier = seed.snapshot.swingTier;
        let latestTier = seed.snapshot.swingTier;

        for (let i = startIdx + 1; i < apps.length; i++) {
          const ap = apps[i];
          const closedBeforeReappearance =
            provisional.isClosedCampaign &&
            provisional.resolvedDate !== null &&
            provisional.resolvedDate < ap.date;

          if (closedBeforeReappearance) {
            nextStartIdx = i;
            break;
          }
          groupedDates.push(ap.date);
          latestSnap = ap.snapshot;
          latestTier = ap.snapshot.swingTier;
          if (ap.snapshot.swingTier === 'TIER_1_READY') bestTier = 'TIER_1_READY';
        }

        const isLastSlice = nextStartIdx >= apps.length;
        // If symbol is active in My Swing Radar TODAY and its previous campaign already closed
        // BEFORE today, spawn a dedicated fresh campaign on windowEndDate instead of attaching to closed history.
        const needFreshTodaySwingRadar =
          isLastSlice &&
          Boolean(srItem) &&
          Boolean(windowEndDate) &&
          provisional.isClosedCampaign &&
          groupedDates[0] !== windowEndDate;

        const finalized = evaluateCampaign({
          spec: {
            symbol: sym,
            campaignNumber: campaignIdx,
            datesSeen: groupedDates,
            firstSnapshot: seed.snapshot,
            latestSnapshot: latestSnap,
            bestTier,
            latestTier,
            swingRadarItem: isLastSlice && !needFreshTodaySwingRadar ? srItem : null,
          },
          bars,
          screenerRow,
          fund,
          gate,
          windowEndDate,
          maxWaitSessions,
          symbolSnapshotsByDate,
        });
        if (finalized) {
          symbolCampaigns.push(finalized.entry);
        }

        if (needFreshTodaySwingRadar && srItem && windowEndDate) {
          campaignIdx += 1;
          const todayApp = apps.find((a) => a.date === windowEndDate);
          const freshToday = evaluateCampaign({
            spec: {
              symbol: sym,
              campaignNumber: campaignIdx,
              datesSeen: [windowEndDate],
              firstSnapshot: todayApp?.snapshot ?? null,
              latestSnapshot: todayApp?.snapshot ?? null,
              bestTier: todayApp?.snapshot.swingTier ?? 'NONE',
              latestTier: todayApp?.snapshot.swingTier ?? 'NONE',
              swingRadarItem: srItem,
            },
            bars,
            screenerRow,
            fund,
            gate,
            windowEndDate,
            maxWaitSessions,
            symbolSnapshotsByDate,
          });
          if (freshToday) symbolCampaigns.push(freshToday.entry);
        }

        campaignIdx += 1;
        startIdx = nextStartIdx;
      }
    }

    for (let idx = 0; idx < symbolCampaigns.length; idx++) {
      symbolCampaigns[idx].isLatestCampaign = idx === symbolCampaigns.length - 1;
      allEntries.push(symbolCampaigns[idx]);
    }
  }

  let filtered = allEntries.filter(
    (e) =>
      (!windowStartDate || e.radarDetectedDate >= windowStartDate) &&
      (!windowEndDate || e.radarDetectedDate <= windowEndDate)
  );
  if (sourceFilter === 'SWING_RADAR') {
    filtered = filtered.filter((e) => e.inSwingRadar);
  } else if (sourceFilter === 'T1') {
    filtered = filtered.filter(
      (e) => e.swingTier === 'TIER_1_READY' || e.sourceBadge === 'T1_READY'
    );
  } else if (sourceFilter === 'T2') {
    filtered = filtered.filter(
      (e) => e.swingTier === 'TIER_2_ACCUMULATION' || e.sourceBadge === 'T2_ACCUMULATION'
    );
  } else if (sourceFilter === 'STRONG_PASS') {
    filtered = filtered.filter((e) => e.fundamentalStatus === 'STRONG_PASS');
  }

  if (search) {
    filtered = filtered.filter(
      (e) =>
        e.symbol.includes(search) ||
        e.companyName.toUpperCase().includes(search) ||
        e.sector.toUpperCase().includes(search)
    );
  }

  const stateRank: Record<ObservationState, number> = {
    ENTRY_TRIGGERED: 0,
    OBSERVING: 1,
    MISSED_EXPIRED: 2,
    INVALIDATED: 3,
  };
  filtered.sort((a, b) => {
    if (a.inSwingRadar !== b.inSwingRadar) return a.inSwingRadar ? -1 : 1;
    const sDiff = stateRank[a.observationState] - stateRank[b.observationState];
    if (sDiff !== 0) return sDiff;
    const dDiff = b.latestSeenDate.localeCompare(a.latestSeenDate);
    if (dDiff !== 0) return dDiff;
    const aT1 = a.swingTier === 'TIER_1_READY' ? 0 : 1;
    const bT1 = b.swingTier === 'TIER_1_READY' ? 0 : 1;
    if (aT1 !== bT1) return aT1 - bT1;
    const aDeliv = a.delivPer;
    const bDeliv = b.delivPer;
    if (aDeliv === null && bDeliv === null) return 0;
    if (aDeliv === null) return 1;
    if (bDeliv === null) return -1;
    return bDeliv - aDeliv;
  });

  const triggeredStats = computeCohortTriggeredStats(filtered);
  const strongPassStats = computeCohortTriggeredStats(
    filtered.filter((e) => e.fundamentalStatus === 'STRONG_PASS')
  );
  const triggeredEntries = filtered.filter(
    (e) => e.observationState === 'ENTRY_TRIGGERED' && e.cumulativeReturnPct !== null
  );
  const sumRet = triggeredEntries.reduce((acc, e) => acc + (e.cumulativeReturnPct ?? 0), 0);
  const profitTradesCount = triggeredEntries.filter((e) => e.profitLossStatus === 'PROFIT').length;
  const lossTradesCount = triggeredEntries.filter((e) => e.profitLossStatus === 'LOSS').length;
  const flatTradesCount = triggeredEntries.filter(
    (e) => e.profitLossStatus === 'BREAKEVEN'
  ).length;

  const summary: RadarLogbookSummaryStats = {
    windowSessions: windowDates.length,
    windowCalendarDays: windowDays,
    windowStartDate,
    windowEndDate,
    maxWaitSessions,
    totalObservations21d: filtered.length,
    uniqueSymbolsCount: new Set(filtered.map((e) => e.symbol)).size,
    swingRadarCount: filtered.filter((e) => e.inSwingRadar).length,
    t1Count: filtered.filter((e) => e.swingTier === 'TIER_1_READY').length,
    t2Count: filtered.filter((e) => e.swingTier === 'TIER_2_ACCUMULATION').length,
    strongPassCount: filtered.filter((e) => e.fundamentalStatus === 'STRONG_PASS').length,
    observingCount: filtered.filter((e) => e.observationState === 'OBSERVING').length,
    triggeredCount: triggeredStats.triggeredCount,
    profitTradesCount,
    lossTradesCount,
    flatTradesCount,
    missedExpiredCount: filtered.filter((e) => e.observationState === 'MISSED_EXPIRED').length,
    invalidatedCount: filtered.filter((e) => e.observationState === 'INVALIDATED').length,
    t1HitCount: triggeredStats.t1HitCount,
    t2HitCount: triggeredStats.t2HitCount,
    slHitCount: triggeredStats.slHitCount,
    openTriggeredCount: filtered.filter(
      (e) => e.observationState === 'ENTRY_TRIGGERED' && !e.t1Hit && !(e.slHit && !e.t1Hit)
    ).length,
    triggeredWinRatePct: triggeredStats.triggeredWinRatePct,
    avgTriggeredReturnPct: triggeredStats.avgTriggeredReturnPct,
    sumTriggeredReturnPct: triggeredStats.triggeredCount > 0 ? round2(sumRet) : null,
    estPortfolioReturnPct: triggeredStats.estPortfolioReturnPct,
    strongPassStats,
  };

  const shadowExitSummary = computeShadowExitSummary(filtered);
  const shadowFilterComparison = attachShadowFilterTagsAndBuildComparison({
    entries: filtered,
    historyBySymbol: params.historyBySymbol,
    screenerBySymbol: params.screenerBySymbol,
    niftyBars: params.niftyBars,
    top3SectorsByDate: params.top3SectorsByDate,
  });

  return {
    summary,
    shadowExitSummary,
    shadowFilterComparison,
    rows: filtered,
  };
}

/**
 * Dispatches Telegram alerts strictly for EOD transitions OBSERVING -> ENTRY_TRIGGERED
 * occurring on the active sessionDate (excluding rows that were already BUY_IN_ZONE at detection).
 */
export async function dispatchRadarLogbookEntryAlerts(
  entries: readonly RadarLogbookEntry[],
  sessionDate: string
): Promise<number> {
  const cleanSessionDate = (sessionDate || '').trim();
  if (!cleanSessionDate) return 0;
  if (getTelegramAlertsMode() !== 'CRITICAL_ONLY') return 0;
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim() || !process.env.TELEGRAM_CHAT_ID?.trim()) {
    return 0;
  }

  const eligible = entries.filter(
    (entry) =>
      entry.observationState === 'ENTRY_TRIGGERED' &&
      entry.entryTriggerDate === cleanSessionDate &&
      entry.initialActionLabel !== 'BUY_IN_ZONE'
  );
  if (eligible.length === 0) return 0;

  const results = await Promise.allSettled(
    eligible.map((entry) =>
      sendEntryTriggeredTelegramAlert({
        symbol: entry.symbol,
        setupType: entry.entrySetupType,
        triggerPrice: entry.entryTriggerPrice ?? entry.latestClosePrice,
        entryZoneLow: entry.plannedEntryZone.low,
        entryZoneHigh: entry.plannedEntryZone.high,
        stopLoss: entry.stopLoss,
        target1: entry.target1,
        target2: entry.target2,
        source: 'EOD_BHAVCOPY',
        sessionDate: cleanSessionDate,
        radarDetectedDate: entry.radarDetectedDate,
      })
    )
  );

  return results.filter((r) => r.status === 'fulfilled' && r.value === true).length;
}

