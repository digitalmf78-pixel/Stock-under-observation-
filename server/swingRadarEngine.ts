import type {
  DailyBhavRow,
  DeliveryCategory,
  FundamentalProfile,
  MacroNewsDashboardResponse,
  MarketAnnouncementsResponse,
  MarketCapCategory,
  MarketRegimeSnapshot,
  RrgQuadrant,
  ScreenerRow,
  SectorSentimentItem,
  StrongFundamentalGateStatus,
  SwingRadarActionStance,
  SwingRadarBacktestMeta,
  SwingRadarCatalystArticle,
  SwingRadarCatalystMeta,
  SwingRadarContractionMeta,
  SwingRadarExitPlaybookStep,
  SwingRadarGeopoliticalImpact,
  SwingRadarItem,
  SwingRadarOwnershipMeta,
  SwingRadarSetupType,
  SwingRadarSummary,
  SwingRadarTradePlan,
  SwingRadarUpcomingResult,
  SwingRadarWeeklyAlignment,
  VolumeDryUpTightRangeMetrics,
} from '../src/types/trading.ts';
import {
  computeVolumeDryUpAndTightRange,
  type HistoricalCatalystEvent,
} from '../src/utils/noChaseWaveRadar.ts';
import type { NseSecurityMasterRecord } from './nseSecurityMaster.ts';
import { isDeliveryABCategory } from './funnelClassifier.ts';
import {
  DEFAULT_LIQUID_MIN_TURNOVER_CR,
  evaluateStrongFundamentalGate,
  getMetricOrSecondary,
  loadNseSecurityMasterMap,
  selectLiquidSwingUniverse,
} from './fundamentalVault.ts';
import {
  getNiftyReturn1mPctForDate,
  normalizeNiftyBenchmarkBars,
  type NiftyBenchmarkBar,
} from './niftyRelativeStrength.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import {
  compileUniverseMembership,
  evaluateMembershipPitStatus,
  isHardQuarantinedSymbol,
  loadUniverseMembershipSnapshot,
  resolveUniverseMembership,
  type CompiledUniverseMembership,
  type SwingRadarSegmentFilter,
  type UniverseMembershipSnapshotFile,
} from './universeMembership.ts';
import {
  deriveBrainCatalystTag,
  evaluateBrainDiagnostics,
  normalizeBrainSectorQuadrant,
  normalizeBrainSectorQuadrantWeekly,
} from './brainDiagnostics.ts';

const GEOPOLITICAL_HEADWIND_SECTORS = [
  'aviation',
  'airline',
  'airlines',
  'paint',
  'paints',
  'tyre',
  'tyres',
  'oil marketing',
  'omc',
  'chemical',
  'chemicals',
  'tourism',
  'hotel',
  'hotels',
  'hospitality',
  'travel',
];

const GEOPOLITICAL_TAILWIND_SECTORS = [
  'defence',
  'defense',
  'oil exploration',
  'upstream',
  'crude oil',
  'energy',
  'it - software',
  'it software',
  'software',
  'pharma',
  'pharmaceuticals',
  'healthcare',
];

const ORDER_WIN_REGEX =
  /\b(order\s+win|award\s+of\s+contract|new\s+order|won\s+order|work\s+order|order\s+worth|bagged|secured\s+(?:an?\s+)?order|awarded|contract\s+win|purchase\s+order|supply\s+agreement|letters?\s+of\s+award|\bloa\b|capacity\s+expansion|commissioned|commercial\s+production|\bcapex\b|export\s+contract|project\s+win)\b/i;

const POSITIVE_CATALYST_REGEX =
  /\b(dividend|bonus|stock\s+split|buyback|acquisition|partnership|joint\s+venture|\bmou\b|fda\s+approval|usfda|product\s+launch|expansion|record\s+revenue|profit\s+jumps|upgrade)\b/i;

const RED_FLAG_REGEX =
  /\b(sebi\s+notice|resignation.*auditor|auditor.*resigned|fraud|cbi|ed\s+raid|insolvency|nclt|adverse|penalty.*sebi|show\s+cause|investigation|pledge.*invok|promoter.*default|default.*payment)\b/i;

function round2(num: number): number {
  return Number(num.toFixed(2));
}

function parseDaysBetweenIso(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    return null;
  }
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / 86_400_000);
}

export interface ShareholdingQuarterSnapshot {
  period?: string;
  promoterPct?: number | null;
  fiiPct?: number | null;
  diiPct?: number | null;
  mfPct?: number | null;
}

export interface ShareholdingTrendEntry {
  latestPromoterPct?: number | null;
  latestFiiPct?: number | null;
  latestDiiPct?: number | null;
  latestMfPct?: number | null;
  quarters?: ShareholdingQuarterSnapshot[];
}

function isoWeekKey(dateIso: string): string {
  const m = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateIso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function selectCleanEqTradedBars(
  bars: ReadonlyArray<DailyBhavRow> | undefined
): DailyBhavRow[] {
  if (!bars || bars.length === 0) return [];
  return bars.filter((b) => {
    const ser = (b.series || '').trim().toUpperCase();
    if (ser && ser !== 'EQ') return false;
    if (typeof b.close !== 'number' || !Number.isFinite(b.close) || b.close <= 0) return false;
    if (b.volume !== null && b.volume !== undefined && (!Number.isFinite(b.volume) || b.volume <= 0)) {
      return false;
    }
    return true;
  });
}

export function computeWeeklyAlignment(
  bars: ReadonlyArray<DailyBhavRow> | undefined
): SwingRadarWeeklyAlignment {
  const valid = selectCleanEqTradedBars(bars);
  if (valid.length === 0) {
    return {
      weeklyClose: null,
      weeklyEma20: null,
      aboveWeeklyEma20: null,
      weeklyEma20Rising: null,
      weeklyTrend: 'UNKNOWN',
      weeklyChangePct: null,
      weeksEvaluated: 0,
    };
  }

  const weeklyCloses: number[] = [];
  let currentWeek = '';
  let currentClose = 0;

  for (const bar of valid) {
    const wk = isoWeekKey(bar.date);
    if (wk !== currentWeek) {
      if (currentWeek) weeklyCloses.push(currentClose);
      currentWeek = wk;
    }
    currentClose = bar.close as number;
  }
  if (currentWeek) weeklyCloses.push(currentClose);

  const weeksEvaluated = weeklyCloses.length;
  const weeklyClose = weeksEvaluated > 0 ? round2(weeklyCloses[weeksEvaluated - 1]) : null;
  const prevWeeklyClose = weeksEvaluated >= 2 ? weeklyCloses[weeksEvaluated - 2] : null;
  const weeklyChangePct =
    weeklyClose !== null && prevWeeklyClose !== null && prevWeeklyClose > 0
      ? round2(((weeklyClose - prevWeeklyClose) / prevWeeklyClose) * 100)
      : null;

  if (weeksEvaluated < 20 || weeklyClose === null) {
    return {
      weeklyClose,
      weeklyEma20: null,
      aboveWeeklyEma20: null,
      weeklyEma20Rising: null,
      weeklyTrend: 'UNKNOWN',
      weeklyChangePct,
      weeksEvaluated,
    };
  }

  const emaSeries = calculateEmaSeries(weeklyCloses, 20);
  const latestEma = emaSeries[emaSeries.length - 1];
  const refIdx = Math.max(0, emaSeries.length - 4);
  const prevEma = emaSeries[refIdx];
  const weeklyEma20 = latestEma !== null && Number.isFinite(latestEma) ? round2(latestEma) : null;
  const aboveWeeklyEma20 = weeklyEma20 !== null ? weeklyClose > weeklyEma20 : null;
  const weeklyEma20Rising =
    latestEma !== null && prevEma !== null ? latestEma >= prevEma * 0.999 : null;

  let weeklyTrend: SwingRadarWeeklyAlignment['weeklyTrend'] = 'UNKNOWN';
  if (weeklyEma20 !== null) {
    if (aboveWeeklyEma20 && weeklyEma20Rising !== false) weeklyTrend = 'UPTREND';
    else if (aboveWeeklyEma20) weeklyTrend = 'RECOVERY';
    else weeklyTrend = 'DOWNTREND';
  }

  return {
    weeklyClose,
    weeklyEma20,
    aboveWeeklyEma20,
    weeklyEma20Rising,
    weeklyTrend,
    weeklyChangePct,
    weeksEvaluated,
  };
}

function computeStockLookbackReturn(
  bars: ReadonlyArray<DailyBhavRow> | undefined,
  lookback: number,
  maxCalendarSpanDays: number
): number | null {
  const valid = selectCleanEqTradedBars(bars).filter((b) => typeof b.date === 'string');
  if (valid.length <= lookback) return null;
  const latest = valid[valid.length - 1];
  const base = valid[valid.length - 1 - lookback];
  const spanDays = parseDaysBetweenIso(base.date, latest.date);
  if (spanDays === null || spanDays < lookback || spanDays > maxCalendarSpanDays) {
    return null;
  }
  return round2((((latest.close as number) - (base.close as number)) / (base.close as number)) * 100);
}

function computeNiftyReturnClosest(
  niftyBars: NiftyBenchmarkBar[],
  refDateIso: string,
  lookback: number,
  maxCalendarSpanDays: number
): number | null {
  if (niftyBars.length <= lookback) return null;
  let targetDate = refDateIso;
  const hasExact = niftyBars.some((b) => b.date === targetDate);
  if (!hasExact) {
    // Use nearest preceding Nifty bar within 4 calendar days (handles holiday/Muhurat mismatch)
    let fallback: NiftyBenchmarkBar | null = null;
    for (let i = niftyBars.length - 1; i >= 0; i--) {
      if (niftyBars[i].date <= refDateIso) {
        fallback = niftyBars[i];
        break;
      }
    }
    if (!fallback) return null;
    const gap = parseDaysBetweenIso(fallback.date, refDateIso);
    if (gap === null || gap < 0 || gap > 4) return null;
    targetDate = fallback.date;
  }
  return getNiftyReturn1mPctForDate({
    bars: niftyBars,
    targetDate,
    lookback,
    maxCalendarSpanDays,
  });
}

function computeContractionMeta(
  bars: ReadonlyArray<DailyBhavRow> | undefined,
  existing?: VolumeDryUpTightRangeMetrics | null
): SwingRadarContractionMeta {
  const cleanBars = selectCleanEqTradedBars(bars);
  const base = existing ?? computeVolumeDryUpAndTightRange(cleanBars);
  let insideBarCount5d = 0;
  if (cleanBars.length >= 6) {
    const tail = cleanBars.slice(-6);
    for (let i = 1; i < tail.length; i++) {
      const prev = tail[i - 1];
      const curr = tail[i];
      if (
        prev.high !== null &&
        prev.low !== null &&
        curr.high !== null &&
        curr.low !== null &&
        curr.high <= prev.high &&
        curr.low >= prev.low
      ) {
        insideBarCount5d += 1;
      }
    }
  }
  const isTrueVcp =
    base.status === 'DRY_UP_AND_TIGHT' ||
    (base.rangeContractionRatio !== null && base.rangeContractionRatio <= 0.8) ||
    (base.consolidationRange5dPct !== null && base.consolidationRange5dPct <= 6.0 && insideBarCount5d >= 1);

  return {
    status: base.status,
    recent5dAvgVolRatio: base.recent5dAvgVolRatio,
    rangeContractionRatio: base.rangeContractionRatio,
    consolidationRange5dPct: base.consolidationRange5dPct,
    insideBarCount5d,
    isTrueVcp,
  };
}

function computeStockHistoricalSetupBacktest(params: {
  bars: ReadonlyArray<DailyBhavRow> | undefined;
  setupType: SwingRadarSetupType;
  catalystWinRate?: ScreenerRow['catalystWinRate'];
}): SwingRadarBacktestMeta {
  const catalystWinRatePct =
    typeof params.catalystWinRate?.winRatePct === 'number' &&
    Number.isFinite(params.catalystWinRate.winRatePct)
      ? params.catalystWinRate.winRatePct
      : null;
  const rawCatSamples = params.catalystWinRate?.matchedEventsCount;
  const catalystSamples =
    typeof rawCatSamples === 'number' && Number.isFinite(rawCatSamples) && rawCatSamples > 0
      ? rawCatSamples
      : null;
  const catalystSampleFlag: SwingRadarBacktestMeta['catalystSampleFlag'] =
    catalystWinRatePct === null || catalystSamples === null
      ? 'UNVERIFIED'
      : catalystSamples >= 20
        ? 'OK'
        : 'LOW_SAMPLE';

  const valid = selectCleanEqTradedBars(params.bars);
  if (valid.length < 65) {
    return {
      sampleCount: 0,
      winRatePct: null,
      avgReturn10dPct: null,
      status: 'INSUFFICIENT_DATA',
      sampleFlag: 'UNVERIFIED',
      catalystWinRatePct,
      catalystSamples,
      catalystSampleFlag,
    };
  }

  const closes = valid.map((b) => b.close as number);
  const ema21Arr = calculateEmaSeries(closes, 21);
  const ema44Arr = calculateEmaSeries(closes, 44);

  let sampleCount = 0;
  let winCount = 0;
  let totalRet = 0;

  // Evaluate historical non-overlapping 10D swings across Bhavcopy history
  for (let i = 45; i < valid.length - 10; i++) {
    const close = closes[i];
    const prevClose = closes[i - 1];
    const e21 = ema21Arr[i];
    const e44 = ema44Arr[i];
    if (e21 === null || e44 === null || e21 <= 0 || e44 <= 0) continue;

    const deliv =
      typeof valid[i].delivPer === 'number' && Number.isFinite(valid[i].delivPer)
        ? valid[i].delivPer
        : null;
    let avgVol20 = 0;
    let volCount = 0;
    for (let j = i - 20; j < i; j++) {
      const v = valid[j].volume;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        avgVol20 += v;
        volCount += 1;
      }
    }
    avgVol20 = volCount > 0 ? avgVol20 / volCount : 0;
    const currentVol = valid[i].volume;
    const rvolHere =
      avgVol20 > 0 &&
      typeof currentVol === 'number' &&
      Number.isFinite(currentVol) &&
      currentVol > 0
        ? currentVol / avgVol20
        : null;

    let high35 = 0;
    for (let j = Math.max(0, i - 35); j < i; j++) {
      const h = valid[j].high ?? closes[j];
      if (h > high35) high35 = h;
    }

    let matched = false;
    const distEma21Pct = ((close - e21) / e21) * 100;
    if (params.setupType === 'PULLBACK_IN_UPTREND') {
      matched =
        close > e44 &&
        e21 >= e44 * 0.99 &&
        distEma21Pct >= -3.0 &&
        distEma21Pct <= 2.5 &&
        deliv !== null &&
        deliv >= 50;
    } else if (params.setupType === 'TIGHT_BASE_BREAKOUT') {
      const distHighPct = high35 > 0 ? ((close - high35) / high35) * 100 : -99;
      matched =
        distHighPct >= -4.5 &&
        distHighPct <= 3.5 &&
        rvolHere !== null &&
        rvolHere >= 1.4 &&
        close > prevClose &&
        deliv !== null &&
        deliv >= 45;
    } else {
      const distHighPct = high35 > 0 ? ((close - high35) / high35) * 100 : 0;
      matched =
        distHighPct <= -8.0 && close >= prevClose && deliv !== null && deliv >= 50;
    }

    if (matched) {
      const fwdRetPct = ((closes[i + 10] - close) / close) * 100;
      sampleCount += 1;
      totalRet += fwdRetPct;
      if (fwdRetPct > 0) winCount += 1;
      i += 9; // non-overlapping 10D window
    }
  }

  if (sampleCount < 3) {
    return {
      sampleCount,
      winRatePct: null,
      avgReturn10dPct: null,
      status: 'INSUFFICIENT_DATA',
      sampleFlag: 'UNVERIFIED',
      catalystWinRatePct,
      catalystSamples,
      catalystSampleFlag,
    };
  }

  return {
    sampleCount,
    winRatePct: round2((winCount / sampleCount) * 100),
    avgReturn10dPct: round2(totalRet / sampleCount),
    status: 'VERIFIED',
    sampleFlag: sampleCount >= 20 ? 'OK' : 'LOW_SAMPLE',
    catalystWinRatePct,
    catalystSamples,
    catalystSampleFlag,
  };
}

function quarterIndex(period: string): number {
  const label = /^(Mar|Jun|Sep|Dec) (\d{4})$/.exec(period);
  if (label) return Number(label[2]) * 4 + ['Mar','Jun','Sep','Dec'].indexOf(label[1]);
  const iso = /^(\d{4})-(03-31|06-30|09-30|12-31)$/.exec(period);
  return iso ? Number(iso[1]) * 4 + ['03-31','06-30','09-30','12-31'].indexOf(iso[2]) : NaN;
}

export function buildOwnershipMeta(
  sym: string,
  fund: FundamentalProfile | undefined,
  shareholdingBySymbol?: Map<string, ShareholdingTrendEntry>
): SwingRadarOwnershipMeta | undefined {
  const sh = shareholdingBySymbol?.get(sym);
  const quarters =
    sh?.quarters && sh.quarters.length > 0
      ? sh.quarters
      : (fund?.shareholdingQuarters ?? []);
  // Only compare two uniquely identified, consecutive reporting quarters.
  const rows = quarters.map(row => ({ row, index: quarterIndex(row.period ?? '') }));
  const ordered = rows.every(q => Number.isFinite(q.index))
    ? rows.sort((a, b) => b.index - a.index) : [];
  const [current, prior, third] = ordered;
  const latest = current && current.index !== prior?.index ? current.row : null;
  const prev = latest && prior && current.index - prior.index === 1 && prior.index !== third?.index
    ? prior.row : null;

  const promoterPct = latest ? latest.promoterPct ?? null : fund?.promoterHoldingPct ?? sh?.latestPromoterPct ?? null;
  const fiiPct = latest ? latest.fiiPct ?? null : fund?.fiiHoldingPct ?? sh?.latestFiiPct ?? null;
  const diiPct = latest ? latest.diiPct ?? null : fund?.diiHoldingPct ?? sh?.latestDiiPct ?? null;
  const mfPct = latest ? latest.mfPct ?? null : fund?.mfHoldingPct ?? sh?.latestMfPct ?? null;
  if (promoterPct === null && fiiPct === null && diiPct === null && mfPct === null) {
    return undefined;
  }

  const diffOrNull = (a: number | null | undefined, b: number | null | undefined): number | null =>
    typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b)
      ? round2(a - b)
      : null;

  return {
    promoterPct,
    promoterDeltaPct: latest && prev ? diffOrNull(latest.promoterPct, prev.promoterPct) : null,
    fiiPct,
    fiiDeltaPct: latest && prev ? diffOrNull(latest.fiiPct, prev.fiiPct) : null,
    diiPct,
    diiDeltaPct: latest && prev ? diffOrNull(latest.diiPct, prev.diiPct) : null,
    mfPct,
    mfDeltaPct: latest && prev ? diffOrNull(latest.mfPct, prev.mfPct) : null,
    latestQuarterLabel: latest?.period || null,
  };
}

export function extractCatalystsAndAnnouncements(
  events: ReadonlyArray<HistoricalCatalystEvent> | undefined,
  urlByTitle?: Map<string, string>
): SwingRadarCatalystMeta {
  const orderWins: string[] = [];
  const positiveCatalysts: string[] = [];
  const riskWarnings: string[] = [];
  const recentItems: SwingRadarCatalystArticle[] = [];
  const seenArticleTitles = new Set<string>();

  const sortedEvents = [...(events ?? [])].sort((a, b) =>
    (b.dateIso || '').localeCompare(a.dateIso || '')
  );

  for (const ev of sortedEvents) {
    const title = (ev.title || '').trim();
    if (!title) continue;

    let sentiment: SwingRadarCatalystArticle['sentiment'] = 'NEUTRAL';
    if (RED_FLAG_REGEX.test(title)) {
      sentiment = 'NEGATIVE';
      if (!riskWarnings.includes(title)) riskWarnings.push(title);
    } else if (ORDER_WIN_REGEX.test(title)) {
      sentiment = 'POSITIVE';
      if (!orderWins.includes(title)) orderWins.push(title);
    } else if (ev.kind === 'ANNOUNCEMENT' || ev.kind === 'NEWS') {
      if (POSITIVE_CATALYST_REGEX.test(title)) {
        sentiment = 'POSITIVE';
        if (!positiveCatalysts.includes(title)) positiveCatalysts.push(title);
      }
    }

    const titleKey = title.toLowerCase();
    if (!seenArticleTitles.has(titleKey) && recentItems.length < 4) {
      seenArticleTitles.add(titleKey);
      recentItems.push({
        dateIso: ev.dateIso || '',
        kind: ev.kind,
        title,
        source: ev.source || 'News/Filing',
        url: urlByTitle?.get(titleKey) ?? urlByTitle?.get(title),
        sentiment,
      });
    }
  }

  return {
    orderWins: orderWins.slice(0, 3),
    positiveCatalysts: positiveCatalysts.slice(0, 3),
    riskWarnings: riskWarnings.slice(0, 3),
    hasPositiveOrderWin: orderWins.length > 0,
    hasRedFlagRisk: riskWarnings.length > 0,
    recentItems,
  };
}

export function evaluateGeopoliticalSectorImpact(
  sector: string,
  macroDashboard?: MacroNewsDashboardResponse
): SwingRadarGeopoliticalImpact {
  const norm = (sector || '').toLowerCase().trim();
  if (!norm) return { bias: 'NEUTRAL', reason: 'Neutral macro alignment' };

  // Check sector impacts evaluated by openMacroNewsEngine
  const specificImpact = macroDashboard?.sectorImpacts?.find((s) =>
    norm.includes(s.sector.toLowerCase()) || s.sector.toLowerCase().includes(norm)
  );
  if (specificImpact && specificImpact.bias !== 'NEUTRAL') {
    return {
      bias: specificImpact.bias,
      reason:
        specificImpact.reasons[0] ||
        (specificImpact.bias === 'AVOID' ? 'Macro / Commodity Headwind' : 'Macro Tailwind'),
    };
  }

  const isHeadwind = GEOPOLITICAL_HEADWIND_SECTORS.some((k) => norm.includes(k));
  if (isHeadwind) {
    const hasOilRisk =
      (macroDashboard?.regime?.brentCrude?.value ?? 0) >= 90 ||
      (macroDashboard?.geopoliticalAlerts?.length ?? 0) > 0;
    return {
      bias: hasOilRisk ? 'AVOID' : 'NEUTRAL',
      reason: hasOilRisk
        ? 'Crude / Geopolitical Input Cost Pressure'
        : 'Neutral macro alignment',
    };
  }

  const isTailwind = GEOPOLITICAL_TAILWIND_SECTORS.some((k) => norm.includes(k));
  if (isTailwind) {
    return {
      bias: 'BOOST',
      reason: 'Defensive / FX / Defence Modernization Tailwind',
    };
  }

  return { bias: 'NEUTRAL', reason: 'Neutral macro alignment' };
}

export function buildSwingRadarTradePlan(params: {
  closePrice: number;
  setupType: SwingRadarSetupType;
  ema21: number | null;
  ema44: number | null;
  atr14: number | null;
  uTurnTarget?: number | null;
  portfolioCapitalInr?: number;
  positionSizeMultiplier?: number;
  riskPct?: number;
}): SwingRadarTradePlan | null {
  const atr14 = params.atr14;
  if (
    !Number.isFinite(params.closePrice) ||
    params.closePrice <= 0 ||
    typeof atr14 !== 'number' ||
    !Number.isFinite(atr14) ||
    atr14 <= 0
  ) {
    return null;
  }
  if (
    params.setupType === 'PULLBACK_IN_UPTREND' &&
    (typeof params.ema21 !== 'number' || !Number.isFinite(params.ema21) || params.ema21 <= 0 ||
      typeof params.ema44 !== 'number' || !Number.isFinite(params.ema44) || params.ema44 <= 0)
  ) {
    return null;
  }

  const capital = Math.max(25_000, params.portfolioCapitalInr ?? 100_000);
  const rawRiskPct = params.riskPct;
  const riskPctUsed =
    typeof rawRiskPct === 'number' && Number.isFinite(rawRiskPct)
      ? round2(Math.max(0.25, Math.min(3.0, rawRiskPct)))
      : 1.0;
  const maxRiskBudgetInr = Math.round(capital * (riskPctUsed / 100));
  const maxPositionCapital = Math.round(capital * 0.25); // Max 25% portfolio in 1 swing (4-stock limit)

  const rawMult = params.positionSizeMultiplier;
  const effectiveMultiplier =
    typeof rawMult === 'number' && Number.isFinite(rawMult)
      ? Math.max(0, Math.min(1, rawMult))
      : 1.0;

  const idealEntry = round2(params.closePrice);
  const safeAtr = Math.max(params.closePrice * 0.015, Math.min(params.closePrice * 0.06, atr14));

  let entryLow: number;
  let entryHigh: number;
  let stopLoss: number;

  if (params.setupType === 'PULLBACK_IN_UPTREND') {
    const emaSupport = params.ema21 as number;
    const ema44Support = params.ema44 as number;
    entryLow = round2(Math.min(params.closePrice, emaSupport));
    entryHigh = round2(params.closePrice * 1.01);
    stopLoss = round2(Math.min(entryLow - safeAtr, ema44Support * 0.99));
  } else if (params.setupType === 'U_TURN_BOTTOM') {
    entryLow = round2(params.closePrice * 0.985);
    entryHigh = round2(params.closePrice * 1.015);
    stopLoss = round2(params.closePrice - 1.5 * safeAtr);
  } else {
    // TIGHT_BASE_BREAKOUT
    entryLow = round2(params.closePrice * 0.99);
    entryHigh = round2(params.closePrice * 1.015);
    stopLoss = round2(params.closePrice - 1.4 * safeAtr);
  }

  // Sanity check stop-loss distance (between 2.5% and 8.0%)
  const minSlDistance = idealEntry * 0.025;
  const maxSlDistance = idealEntry * 0.08;
  let riskPerShare = idealEntry - stopLoss;
  if (!Number.isFinite(riskPerShare) || riskPerShare <= 0) return null;
  if (riskPerShare < minSlDistance) {
    stopLoss = round2(idealEntry - minSlDistance);
    riskPerShare = idealEntry - stopLoss;
  } else if (riskPerShare > maxSlDistance) {
    stopLoss = round2(idealEntry - maxSlDistance);
    riskPerShare = idealEntry - stopLoss;
  }

  const riskRewardRatio = 2.0;
  const target1 = round2(idealEntry + 2.0 * riskPerShare);
  const target2 =
    params.uTurnTarget && params.uTurnTarget > target1
      ? round2(params.uTurnTarget)
      : round2(idealEntry + 3.0 * riskPerShare);
  const target2RewardRisk = round2((target2 - idealEntry) / riskPerShare);
  const target3 = round2(idealEntry + 4.5 * riskPerShare);
  const target3RewardRisk = 4.5;
  const scaleInTriggerPrice = target1;
  const scaleInNote = `Hit Target 1 (₹${target1}) -> Trail Stop-Loss to Cost (₹${idealEntry}) & Scale-In (Pyramid) for Target 2 & 3`;

  // Divide whole paise so an exact budget boundary cannot lose a share.
  const entryPaise = Math.round(idealEntry * 100);
  const riskPaise = entryPaise - Math.round(stopLoss * 100);
  if (entryPaise <= 0 || riskPaise <= 0) return null;
  const riskQty = Math.floor((maxRiskBudgetInr * 100) / riskPaise);
  const maxCapQty = Math.floor((maxPositionCapital * 100) / entryPaise);
  const baseSuggestedQuantity = Math.min(riskQty, maxCapQty);
  const suggestedQuantity =
    effectiveMultiplier <= 0
      ? 0
      : Math.floor(baseSuggestedQuantity * effectiveMultiplier);
  const capitalRequired = round2(suggestedQuantity * idealEntry);
  const maxRiskInr = round2(suggestedQuantity * riskPerShare);

  const exitPlaybook: SwingRadarExitPlaybookStep[] = [
    {
      stage: 1,
      triggerPrice: target1,
      rewardLabel: '+2R (1:2)',
      sellPct: 35,
      trailStopTo: `₹${idealEntry} (Entry Cost)`,
    },
    {
      stage: 2,
      triggerPrice: target2,
      rewardLabel: `+${target2RewardRisk}R (1:${target2RewardRisk})`,
      sellPct: 35,
      trailStopTo: `₹${target1} (Target 1 / EMA21)`,
    },
    {
      stage: 3,
      triggerPrice: target3,
      rewardLabel: '+4.5R Rally',
      sellPct: 30,
      trailStopTo: 'Weekly EMA20 / Daily EMA21',
    },
  ];

  return {
    entryLow,
    entryHigh,
    idealEntry,
    stopLoss,
    target1,
    target2,
    target2RewardRisk,
    target3,
    target3RewardRisk,
    scaleInTriggerPrice,
    scaleInNote,
    riskRewardRatio,
    riskPerShare: round2(riskPerShare),
    suggestedQuantity,
    baseSuggestedQuantity,
    positionSizeMultiplier: round2(effectiveMultiplier),
    riskPctUsed,
    maxRiskInr,
    capitalRequired,
    holdingWindow: '2–6 Weeks (Calm Swing)',
    exitPlaybook,
  };
}

export type SwingRadarValuationFilter =
  | 'ALL'
  | 'HYBRID_BOTTOM'
  | 'DEEP_VALUE'
  | 'SAFE_VALUATION';

export interface SwingRadarEngineOptions {
  capFilter?: MarketCapCategory | 'ALL';
  setupFilter?: SwingRadarSetupType | 'ALL';
  stanceFilter?: SwingRadarActionStance | 'ALL';
  valuationFilter?: SwingRadarValuationFilter;
  rrgQuadrantFilter?: RrgQuadrant | 'ALL';
  weekendCatalystOnly?: boolean;
  segmentFilter?: SwingRadarSegmentFilter;
  nifty500Only?: boolean;
  excludeEventRisk?: boolean;
  membershipSnapshot?: CompiledUniverseMembership | UniverseMembershipSnapshotFile | null;
  searchQuery?: string;
  minTurnoverCr?: number;
  maxItems?: number;
  portfolioCapitalInr?: number;
  riskPct?: number;
  catalystEventsMap?: Map<string, HistoricalCatalystEvent[]>;
  newsUrlBySymbol?: Map<string, Map<string, string>>;
  macroDashboard?: MacroNewsDashboardResponse;
  securityMasterBySymbol?: Map<string, NseSecurityMasterRecord>;
  historyBySymbol?: Map<string, DailyBhavRow[]>;
  marketSessionDates?: readonly string[];
  niftyBenchmarkBars?: NiftyBenchmarkBar[];
  shareholdingBySymbol?: Map<string, ShareholdingTrendEntry>;
  sectorSentiment?: ReadonlyArray<SectorSentimentItem>;
  weekendAnnouncements?: MarketAnnouncementsResponse | null;
  bulkFlowBySymbol?: ReadonlyMap<
    string,
    { buyCount: number; sellCount: number; hasMixedChurn?: boolean }
  >;
  forceRefresh?: boolean;
  skipLiveNewsFetch?: boolean;
}

/** Mean traded shares for the exact completed sessions used by the live Radar card. */
export function radarVolumeBaseline(
  bars: ReadonlyArray<Pick<DailyBhavRow, 'date' | 'series' | 'volume'>> | undefined,
  series: string,
  window: ReadonlySet<string>
): number | null {
  if (window.size !== 20 || !bars?.length) return null;
  const volumes = new Map<string, number>();
  for (const bar of bars) {
    if (bar.series !== series || !window.has(bar.date)) continue;
    const v = bar.volume;
    if (v === null || !Number.isFinite(v) || v < 0 ||
        (volumes.has(bar.date) && volumes.get(bar.date) !== v)) return null;
    volumes.set(bar.date, v);
  }
  if (volumes.size !== 20) return null;
  const mean = [...volumes.values()].reduce((sum, v) => sum + v, 0) / 20;
  return mean > 0 ? mean : null;
}

export function computeSwingRadarSummary(params: {
  screenerRows: ReadonlyArray<ScreenerRow>;
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  refDateIso: string;
  macroDashboard: MacroNewsDashboardResponse;
  options?: SwingRadarEngineOptions;
}): SwingRadarSummary {
  const minTurnoverCr = params.options?.minTurnoverCr ?? DEFAULT_LIQUID_MIN_TURNOVER_CR;
  const capFilter = params.options?.capFilter ?? 'ALL';
  const setupFilter = params.options?.setupFilter ?? 'ALL';
  const stanceFilter = params.options?.stanceFilter ?? 'ALL';
  const valuationFilter = params.options?.valuationFilter ?? 'ALL';
  const rrgQuadrantFilter = params.options?.rrgQuadrantFilter ?? 'ALL';
  const weekendCatalystOnly = params.options?.weekendCatalystOnly === true;
  const segmentFilter: SwingRadarSegmentFilter = params.options?.segmentFilter ?? 'ALL';
  const nifty500Only = params.options?.nifty500Only ?? true;
  const excludeEventRisk = params.options?.excludeEventRisk ?? true;
  const rawMembership =
    params.options?.membershipSnapshot === undefined
      ? loadUniverseMembershipSnapshot()
      : params.options.membershipSnapshot;
  const compiledMembership: CompiledUniverseMembership | null =
    rawMembership === null
      ? null
      : 'nifty500Set' in rawMembership
        ? rawMembership
        : compileUniverseMembership(rawMembership);
  const universeMeta: NonNullable<SwingRadarSummary['universeMeta']> = {
    scope: nifty500Only ? 'NIFTY_500' : 'ALL_LIQUID',
    pitStatus: compiledMembership
      ? evaluateMembershipPitStatus(compiledMembership.asOfDate, params.refDateIso)
      : 'PIT_UNVERIFIED',
    membershipAsOfDate: compiledMembership?.asOfDate ?? null,
    fnoExpiryColumn: compiledMembership?.fnoExpiryColumn ?? null,
  };
  const searchQuery = (params.options?.searchQuery ?? '').trim().toUpperCase();
  const maxItems = params.options?.maxItems ?? 30;

  // Build Sector RRG & Weekend/Live Catalyst Lookup Maps
  const sectorRrgMap = new Map<
    string,
    {
      quadrant: RrgQuadrant | null;
      weeklyQuadrant: RrgQuadrant | null;
      rankDelta: number | null;
      turnoverShareShiftPp: number | null;
    }
  >();
  for (const sec of params.options?.sectorSentiment ?? []) {
    sectorRrgMap.set(sec.sector.trim().toUpperCase(), {
      quadrant: sec.rrgQuadrant ?? null,
      weeklyQuadrant: sec.rrgWeekly?.rrgQuadrant ?? null,
      rankDelta: sec.rankDelta ?? null,
      turnoverShareShiftPp: sec.turnoverShareShiftPp ?? null,
    });
  }

  const weekendStockCatalystMap = new Map<
    string,
    { count: number; headline: string; sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL'; hasRisk: boolean }
  >();
  const sympathyReasonBySymbol = new Map<string, string>();
  const annResp = params.options?.weekendAnnouncements;
  if (annResp && Array.isArray(annResp.items)) {
    for (const item of annResp.items) {
      if (item.isRoutineCompliance || !item.symbol) continue;
      const sym = item.symbol.trim().toUpperCase();
      const prev = weekendStockCatalystMap.get(sym);
      const isRisk = item.category === 'RISK_ALERT' || item.sentiment === 'NEGATIVE';
      if (!prev) {
        weekendStockCatalystMap.set(sym, {
          count: 1,
          headline: item.headline,
          sentiment: item.sentiment,
          hasRisk: isRisk,
        });
      } else {
        weekendStockCatalystMap.set(sym, {
          count: prev.count + 1,
          headline: prev.hasRisk ? prev.headline : item.headline,
          sentiment: prev.hasRisk || isRisk ? 'NEGATIVE' : prev.sentiment === 'POSITIVE' ? 'POSITIVE' : item.sentiment,
          hasRisk: prev.hasRisk || isRisk,
        });
      }
    }
    for (const secCat of annResp.sectorCatalysts || []) {
      for (const peer of secCat.sympathyPeers || []) {
        if (peer?.symbol && !sympathyReasonBySymbol.has(peer.symbol.trim().toUpperCase())) {
          sympathyReasonBySymbol.set(peer.symbol.trim().toUpperCase(), peer.reason);
        }
      }
    }
  }

  // 1. Layer 1 — Macro Regime Verdict
  const rawVerdict = params.macroDashboard.regime?.regimeVerdict || 'PROCEED';
  const regimeVerdict: 'DEPLOY' | 'CAUTION_50_PCT' | 'HARD_STOP' =
    rawVerdict === 'HARD_STOP'
      ? 'HARD_STOP'
      : rawVerdict === 'CAUTION_50_PCT'
        ? 'CAUTION_50_PCT'
        : 'DEPLOY';

  const regimeBadgeText =
    regimeVerdict === 'DEPLOY'
      ? '🟢 DEPLOY (100% Size) — Favorable Macro Regime'
      : regimeVerdict === 'CAUTION_50_PCT'
        ? '🟡 CAUTION (50% Size) — Selective Execution Only'
        : '🔴 HARD STOP / STAY IN CASH — Hostile Macro Volatility';

  const geopoliticalAlerts = params.macroDashboard.geopoliticalAlerts || [];
  const hasOilOrGeoRisk =
    (params.macroDashboard.regime?.brentCrude?.value ?? 0) >= 90 ||
    geopoliticalAlerts.length > 0;
  const dxyStrongRisk = params.macroDashboard.regime?.dxy?.bias === 'STRONG_RISK';

  const headwindSectors = Array.from(
    new Set([
      ...(params.macroDashboard.sectorImpacts || [])
        .filter((s) => s.bias === 'AVOID')
        .map((s) => s.sector),
      ...(dxyStrongRisk ? (params.macroDashboard.dxyAvoidSectors || []) : []),
      ...(hasOilOrGeoRisk ? GEOPOLITICAL_HEADWIND_SECTORS : []),
    ])
  );
  const tailwindSectors = Array.from(
    new Set([
      ...(params.macroDashboard.sectorImpacts || [])
        .filter((s) => s.bias === 'BOOST')
        .map((s) => s.sector),
      ...(dxyStrongRisk ? (params.macroDashboard.dxyDefensiveSectors || []) : []),
      ...(hasOilOrGeoRisk ? GEOPOLITICAL_TAILWIND_SECTORS : []),
    ])
  );

  const rawMult = params.macroDashboard.regime?.positionSizeMultiplier;
  const effectivePositionSizeMult =
    regimeVerdict === 'HARD_STOP'
      ? 0
      : regimeVerdict === 'CAUTION_50_PCT'
        ? typeof rawMult === 'number' && Number.isFinite(rawMult) && rawMult > 0 && rawMult < 1
          ? round2(Math.max(0.25, rawMult))
          : 0.5
        : 1.0;

  // 2. Layer 2 — Liquidity Filter + Multi-Horizon Nifty & Sector Benchmarks
  const secMaster = params.options?.securityMasterBySymbol ?? loadNseSecurityMasterMap();
  const liquidRows = selectLiquidSwingUniverse(params.screenerRows, {
    minAvgTurnoverCr: minTurnoverCr,
    minClosePrice: 20,
    securityMasterBySymbol: secMaster,
  });

  const niftyBars = params.options?.niftyBenchmarkBars
    ? normalizeNiftyBenchmarkBars(params.options.niftyBenchmarkBars)
    : [];
  const nifty1mReturn =
    computeNiftyReturnClosest(niftyBars, params.refDateIso, 20, 48) ??
    (typeof params.macroDashboard.regime?.nifty50?.return1mPct === 'number' &&
    Number.isFinite(params.macroDashboard.regime.nifty50.return1mPct)
      ? params.macroDashboard.regime.nifty50.return1mPct
      : null);
  const nifty3mReturn = computeNiftyReturnClosest(niftyBars, params.refDateIso, 60, 125);

  const sessions = params.options?.marketSessionDates ?? [];
  const eodIndex = sessions.indexOf(params.refDateIso);
  const volumeWindow = new Set(sessions.slice(Math.max(0, eodIndex - 19), eodIndex + 1));
  const histMap = params.options?.historyBySymbol;
  const stock1mBySym = new Map<string, number>();
  const stock3mBySym = new Map<string, number>();
  const sectorReturns = new Map<string, Array<{ sym: string; ret1m: number }>>();

  for (const r of liquidRows) {
    const s = r.symbol.trim().toUpperCase();
    const bars = histMap?.get(s);
    let r1m = computeStockLookbackReturn(bars, 20, 48);
    if (
      r1m === null &&
      typeof r.relativeStrengthNifty === 'number' &&
      Number.isFinite(r.relativeStrengthNifty) &&
      nifty1mReturn !== null
    ) {
      r1m = round2(r.relativeStrengthNifty + nifty1mReturn);
    }
    const r3m = computeStockLookbackReturn(bars, 60, 125);
    if (r1m !== null) {
      stock1mBySym.set(s, r1m);
      const sec = (r.providerSector || 'Other').trim();
      const arr = sectorReturns.get(sec);
      if (arr) arr.push({ sym: s, ret1m: r1m });
      else sectorReturns.set(sec, [{ sym: s, ret1m: r1m }]);
    }
    if (r3m !== null) stock3mBySym.set(s, r3m);
  }

  const sectorRankBySym = new Map<
    string,
    { rank: number; total: number; avgRet1m: number; isLeader: boolean }
  >();
  for (const list of sectorReturns.values()) {
    list.sort((a, b) => b.ret1m - a.ret1m);
    const total = list.length;
    const avgRet1m = round2(list.reduce((acc, x) => acc + x.ret1m, 0) / total);
    const leaderCutoff = Math.max(1, Math.ceil(total * 0.25));
    list.forEach((entry, idx) => {
      const rank = idx + 1;
      sectorRankBySym.set(entry.sym, {
        rank,
        total,
        avgRet1m,
        isLeader:
          total >= 2
            ? rank <= leaderCutoff
            : nifty1mReturn !== null && entry.ret1m > nifty1mReturn,
      });
    });
  }

  const items: SwingRadarItem[] = [];
  const fundamentalDecisions: NonNullable<SwingRadarSummary['fundamentalDecisions']> = [];
  let strongFundamentalPass = 0;
  let uTurnCount = 0;
  let pullbackCount = 0;
  let breakoutCount = 0;
  let resultRiskBlocked = 0;
  let redFlagBlocked = 0;
  let nifty500Universe = 0;
  let excludedNonN500 = 0;
  let excludedQuarantined = 0;
  let excludedEventRisk = 0;

  for (const row of liquidRows) {
    const sym = row.symbol.trim().toUpperCase();
    const rowBars = histMap?.get(sym);
    const hasDiscontinuity =
      rowBars && rowBars.length > 0 && params.refDateIso
        ? detectUnadjustedDiscontinuityQuarantine(rowBars, params.refDateIso) !== null
        : false;
    if (
      isHardQuarantinedSymbol(sym) ||
      String((row as { status?: string }).status || '').trim().toUpperCase() === 'QUARANTINED' ||
      hasDiscontinuity
    ) {
      excludedQuarantined += 1;
      continue;
    }

    const membership = resolveUniverseMembership(sym, params.refDateIso, compiledMembership);
    if (membership.universeTag === 'NIFTY_500') {
      nifty500Universe += 1;
    }
    if (nifty500Only && membership.universeTag !== 'NIFTY_500') {
      excludedNonN500 += 1;
      continue;
    }

    const fund = params.fundamentalsBySymbol.get(sym);

    // Evaluate Sector-Aware Strong Fundamental Gate
    const gate = evaluateStrongFundamentalGate({
      symbol: sym,
      providerSector: row.providerSector || fund?.providerSector,
      companyName: row.companyName || fund?.companyName,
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

    const matchesQuery = !searchQuery || [sym, row.companyName, row.providerSector]
      .some(value => value?.toUpperCase().includes(searchQuery));
    if (matchesQuery && fundamentalDecisions.length < 25) {
      const measured = (fund?.checks ?? []).filter(c => c.status === 'PASS' || c.status === 'FAIL');
      fundamentalDecisions.push({ symbol: sym, status: gate.status,
        measured: new Set(measured.map(c => c.key)).size,
        passed: new Set(measured.filter(c => c.status === 'PASS').map(c => c.key)).size,
        failedRules: gate.failedRules, missingRules: gate.missingRules });
    }

    // Zero-Junk Policy: Strictly allow only STRONG_PASS fundamentals in Swing Radar
    if (gate.status !== 'STRONG_PASS') {
      continue;
    }
    strongFundamentalPass += 1;

    const resolvedRoePct = fund ? getMetricOrSecondary(fund, 'roePct') : null;
    const resolvedRocePct = fund ? getMetricOrSecondary(fund, 'rocePct') : null;
    const resolvedDebtToEquity = fund ? getMetricOrSecondary(fund, 'debtToEquity') : null;
    const resolvedInterestCoverage = fund ? getMetricOrSecondary(fund, 'interestCoverage') : null;
    const resolvedOperatingCashFlowInr = fund
      ? getMetricOrSecondary(fund, 'operatingCashFlowInr')
      : null;
    const resolvedProfitGrowthPct = fund ? getMetricOrSecondary(fund, 'profitGrowthPct') : null;

    // Upcoming Result Guardrail
    const nextDate = fund?.nextEarningsDate || row.nextEarningsDate;
    let upcomingResult: SwingRadarUpcomingResult | undefined;
    let isImminentRisk = false;
    let isPreResultTailwind = false;

    if (nextDate && nextDate >= params.refDateIso) {
      const days = parseDaysBetweenIso(params.refDateIso, nextDate);
      if (days !== null && days >= 0 && days <= 90) {
        isImminentRisk = days >= 0 && days <= 5;
        isPreResultTailwind =
          days >= 10 &&
          days <= 45 &&
          (Boolean(resolvedProfitGrowthPct && resolvedProfitGrowthPct > 0) ||
            gate.profitableQuarters4Q >= 3);

        const statusLabel = fund?.resultDateStatus || 'ESTIMATED';
        upcomingResult = {
          date: nextDate,
          daysToResult: days,
          status: statusLabel,
          source: fund?.resultDateSource || 'Result Calendar',
          isImminentRisk,
          isPreResultTailwind,
          note: isImminentRisk
            ? `Earnings in ${days}d (⚠️ Trap Risk — Avoid pre-earnings entry)`
            : isPreResultTailwind
              ? `Earnings in ${days}d (🔥 Tailwind — Strong quarterly profitability)`
              : `Earnings scheduled on ${nextDate} (${days}d remaining)`,
        };
      }
    }

    // Announcement & News Guardrails
    const events = params.options?.catalystEventsMap?.get(sym);
    const urlMap = params.options?.newsUrlBySymbol?.get(sym);
    const catMeta = extractCatalystsAndAnnouncements(events, urlMap);

    // Geopolitical Sector Impact
    const geoImpact = evaluateGeopoliticalSectorImpact(row.providerSector, params.macroDashboard);

    // Technical metrics
    const close = row.closePrice;
    const ema21 = row.ema21 ?? null;
    const ema44 = row.ema44 ?? null;
    const ema200 = row.ema200 ?? null;
    const rsi14 = row.rsi14 ?? null;
    const rvol = row.rvol ?? null;
    const delivPer = row.delivPer ?? null;
    const delivQtyRatio = row.delivQtyRatio ?? null;
    const clv = row.clv ?? null;
    const prevClose = row.prevClose ?? close;
    const distFromEma21Pct = ema21 && ema21 > 0 ? round2(((close - ema21) / ema21) * 100) : null;
    const distFrom35dHighPct = row.distFrom35dHighPct ?? null;

    // Evaluate 3 Swing Entry Setups
    // Setup A: U-Turn Bottom (require target not exceeded, not near 35D peak, & genuine participation)
    const uTurnTargetNotExceeded =
      row.uTurnTarget === null ||
      row.uTurnTarget === undefined ||
      close < row.uTurnTarget * 1.01;
    const notNear35dPeak = distFrom35dHighPct === null || distFrom35dHighPct <= -3.0;
    const hasUTurnParticipation =
      (delivPer !== null &&
        delivPer >= 50 &&
        (rvol === null || rvol >= 0.75) &&
        (delivQtyRatio === null || delivQtyRatio >= 0.85)) ||
      (rvol !== null && rvol >= 1.2);

    const isUTurnSetup =
      (row.uTurnStatus === 'CONFIRMED_SUPPORT' || row.uTurnStatus === 'ACTIVE_TRIGGER') &&
      close >= prevClose &&
      (clv === null || clv >= 0.45) &&
      uTurnTargetNotExceeded &&
      notNear35dPeak &&
      hasUTurnParticipation;

    // Setup B: Pullback in Uptrend
    const hasUptrend = ema44 !== null && close > ema44 && (ema21 === null || ema21 >= ema44 * 0.99);
    const inPullbackZone = distFromEma21Pct !== null && distFromEma21Pct >= -3.0 && distFromEma21Pct <= 2.5;
    const hasDeliveryAccumulation =
      isDeliveryABCategory(row.deliveryCategory) && (delivQtyRatio === null || delivQtyRatio >= 1.15);
    const notOverextended = distFrom35dHighPct === null || distFrom35dHighPct <= 12.0;

    const isPullbackSetup = hasUptrend && inPullbackZone && hasDeliveryAccumulation && notOverextended;

    // Setup C: Tight Base Breakout
    const nearResistance = distFrom35dHighPct !== null && distFrom35dHighPct >= -4.5 && distFrom35dHighPct <= 3.5;
    const hasVolumeBurst = rvol !== null && rvol >= 1.4;
    const hasHighDelivery =
      isDeliveryABCategory(row.deliveryCategory) || (delivPer !== null && delivPer >= 55);
    const hasStrongClosing = (clv !== null && clv >= 0.6) || close > prevClose;

    const isBreakoutSetup = nearResistance && hasVolumeBurst && hasHighDelivery && hasStrongClosing;

    if (!isUTurnSetup && !isPullbackSetup && !isBreakoutSetup) {
      continue;
    }

    // Event Risk isolation: keep upcoming-result setups out of My Swing Radar (isolated in ResultsView / Event Risk)
    if (excludeEventRisk && (Boolean(upcomingResult) || isImminentRisk)) {
      resultRiskBlocked += 1;
      excludedEventRisk += 1;
      continue;
    }

    if (catMeta.hasRedFlagRisk) {
      redFlagBlocked += 1;
    }
    if (isImminentRisk) {
      resultRiskBlocked += 1;
    }

    const matchedSetups: SwingRadarSetupType[] = [];
    if (isUTurnSetup) {
      matchedSetups.push('U_TURN_BOTTOM');
      uTurnCount += 1;
    }
    if (isBreakoutSetup) {
      matchedSetups.push('TIGHT_BASE_BREAKOUT');
      breakoutCount += 1;
    }
    if (isPullbackSetup) {
      matchedSetups.push('PULLBACK_IN_UPTREND');
      pullbackCount += 1;
    }

    const bars = histMap?.get(sym);
    const contraction = computeContractionMeta(bars, row.baseContraction);
    const weeklyAlignment = computeWeeklyAlignment(bars);
    const ownership = buildOwnershipMeta(sym, fund, params.options?.shareholdingBySymbol);

    // Real 1M & 3M Stock vs NIFTY 50 Relative Strength + Sector Leadership Rank
    const stockRet1m = stock1mBySym.get(sym) ?? null;
    const stockRet3m = stock3mBySym.get(sym) ?? null;
    const rs1mPct =
      typeof row.relativeStrengthNifty === 'number' && Number.isFinite(row.relativeStrengthNifty)
        ? round2(row.relativeStrengthNifty)
        : stockRet1m !== null && nifty1mReturn !== null
          ? round2(stockRet1m - nifty1mReturn)
          : null;
    const rs3mPct =
      stockRet3m !== null && nifty3mReturn !== null ? round2(stockRet3m - nifty3mReturn) : null;
    const secRankInfo = sectorRankBySym.get(sym);

    const relativeStrengthScore = rs1mPct;
    const relativeStrengthLabel =
      relativeStrengthScore === null
        ? '⚪ 1M Nifty RS N/A'
        : relativeStrengthScore >= 3.0
          ? '🔥 Outperforming Nifty 1M (Leader)'
          : relativeStrengthScore >= -0.5
            ? '🟢 In-Line / Ahead of Nifty 1M'
            : '⚪ Lagging Nifty 1M';

    // Classify primary setup + calibrated confidence score (45..98 range, avoiding 95 saturation)
    let setupType: SwingRadarSetupType;
    let setupTitle: string;
    let setupDescription: string;
    let confidenceScore = 50;

    if (isUTurnSetup) {
      setupType = 'U_TURN_BOTTOM';
      setupTitle = 'U-Turn Bottom Reversal';
      setupDescription =
        'Confirmed valuation/price support reversal with bullish reclaim candle and heavy delivery absorption.';
      confidenceScore += 8;
      if (row.uTurnStatus === 'ACTIVE_TRIGGER') confidenceScore += 4;
    } else if (isBreakoutSetup) {
      setupType = 'TIGHT_BASE_BREAKOUT';
      setupTitle = contraction.isTrueVcp
        ? 'VCP Tight-Base RVOL Breakout'
        : 'Tight Base RVOL Breakout';
      setupDescription =
        'Consolidation breakout above 35D resistance backed by burst volume (RVOL >= 1.4x) and strong upper close.';
      confidenceScore += 8;
      if (rvol !== null && rvol >= 2.0) confidenceScore += 4;
      if (contraction.isTrueVcp) confidenceScore += 3;
    } else {
      setupType = 'PULLBACK_IN_UPTREND';
      setupTitle = 'Pullback to EMA21 Support';
      setupDescription =
        'Orderly dip into rising EMA21/44 moving average support with institutional delivery accumulation.';
      confidenceScore += 8;
      if (row.deliveryCategory === 'A_AND_B') confidenceScore += 4;
    }

    const historicalBacktest = computeStockHistoricalSetupBacktest({
      bars,
      setupType,
      catalystWinRate: row.catalystWinRate,
    });

    // Quality, relative strength, weekly alignment, sector leadership, VCP & catalyst contributions
    confidenceScore += Math.max(0, Math.min(10, Math.round((gate.qualityScore - 60) * 0.25)));
    if (gate.isDebtFree) confidenceScore += 3;
    if (relativeStrengthScore !== null) {
      if (relativeStrengthScore >= 10) confidenceScore += 7;
      else if (relativeStrengthScore >= 4) confidenceScore += 4;
      else if (relativeStrengthScore >= 0) confidenceScore += 2;
    }
    if (weeklyAlignment.weeklyTrend === 'UPTREND') confidenceScore += 4;
    else if (weeklyAlignment.weeklyTrend === 'DOWNTREND') confidenceScore -= 4;
    if (secRankInfo?.isLeader) confidenceScore += 3;
    if (contraction.isTrueVcp) confidenceScore += 2;
    if (delivPer !== null) {
      if (delivPer >= 60) confidenceScore += 4;
      else if (delivPer >= 50) confidenceScore += 2;
    }
    if (delivQtyRatio !== null) {
      if (delivQtyRatio >= 1.5) confidenceScore += 4;
      else if (delivQtyRatio >= 1.2) confidenceScore += 2;
    }
    if (geoImpact.bias === 'BOOST') confidenceScore += 3;
    else if (geoImpact.bias === 'AVOID') confidenceScore -= 6;
    if (catMeta.hasPositiveOrderWin || catMeta.positiveCatalysts.length > 0) confidenceScore += 4;
    if (isPreResultTailwind) confidenceScore += 2;
    if (isImminentRisk) confidenceScore -= 10;
    if (catMeta.hasRedFlagRisk) confidenceScore -= 20;

    // Sector RRG & Weekend/Live Announcement Calibration
    const rrgMeta = sectorRrgMap.get((row.providerSector || '').trim().toUpperCase());
    if (rrgMeta?.quadrant === 'LEADING') confidenceScore += 3;
    else if (rrgMeta?.quadrant === 'IMPROVING') confidenceScore += 2;
    else if (rrgMeta?.quadrant === 'LAGGING') confidenceScore -= 3;

    const wkCat = weekendStockCatalystMap.get(sym);
    const sympReason = sympathyReasonBySymbol.get(sym) ?? null;
    if (wkCat) {
      if (wkCat.hasRisk || wkCat.sentiment === 'NEGATIVE') confidenceScore -= 10;
      else if (wkCat.sentiment === 'POSITIVE') confidenceScore += 4;
    } else if (sympReason) {
      confidenceScore += 2;
    }

    // Determine Action Stance
    let actionStance: SwingRadarActionStance;
    let actionReason: string;

    if (catMeta.hasRedFlagRisk) {
      actionStance = 'RED_FLAG_BLOCKED';
      actionReason = `Blocked: Severe corporate notice (${catMeta.riskWarnings[0].slice(0, 70)})`;
    } else if (isImminentRisk) {
      actionStance = 'AVOID_RESULT_RISK';
      actionReason = `Earnings in ${upcomingResult?.daysToResult}d (⚠️ Earnings trap risk — hold entry until results pass)`;
    } else if (regimeVerdict === 'HARD_STOP') {
      actionStance = 'WAIT_PULLBACK';
      actionReason = 'Regime Hard Stop (VIX/Macro shock — preserve capital in cash)';
    } else if (
      distFromEma21Pct !== null &&
      ((setupType !== 'TIGHT_BASE_BREAKOUT' && distFromEma21Pct > 4.5) ||
        (setupType === 'TIGHT_BASE_BREAKOUT' && distFromEma21Pct > 7.5))
    ) {
      actionStance = 'DO_NOT_CHASE';
      actionReason = `Extended +${distFromEma21Pct.toFixed(1)}% above EMA21 — wait for calm pullback`;
    } else if (setupType === 'PULLBACK_IN_UPTREND') {
      actionStance = 'BUY_IN_ZONE';
      actionReason = 'In optimal EMA21 accumulation buy zone with tight risk';
    } else if (setupType === 'U_TURN_BOTTOM') {
      actionStance = 'BUY_IN_ZONE';
      actionReason = 'Confirmed bottom support reversal triggering entry';
    } else {
      // Breakout
      actionStance = 'BUY_IN_ZONE';
      actionReason = 'Breakout triggered with verified volume burst';
    }

    // Build Trade Plan (with Regime positionSizeMultiplier & custom riskPct applied!)
    const tradePlan = buildSwingRadarTradePlan({
      closePrice: close,
      setupType,
      ema21,
      ema44,
      atr14: row.atr14 ?? null,
      uTurnTarget: row.uTurnTarget ?? null,
      portfolioCapitalInr: params.options?.portfolioCapitalInr,
      positionSizeMultiplier: effectivePositionSizeMult,
      riskPct: params.options?.riskPct,
    });

    const isVolumeCompressed =
      contraction.isTrueVcp ||
      (rvol !== null && rvol <= 0.9) ||
      (distFrom35dHighPct !== null && distFrom35dHighPct >= -3.0 && distFrom35dHighPct <= 0 && rvol !== null && rvol <= 1.0);
    const compressionDetail = contraction.isTrueVcp
      ? '⚡ VCP Tight Range & Volume Dry-Up: Contraction before breakout'
      : isVolumeCompressed
        ? '⚡ Volume Dry-Up / Compression: Quiet accumulation before expansion'
        : 'Normal volume profile';

      const trailingPe = fund?.trailingPE ?? null;
      const pegRatio =
        trailingPe !== null && resolvedProfitGrowthPct && resolvedProfitGrowthPct > 0
          ? round2(trailingPe / resolvedProfitGrowthPct)
          : null;
      const valuationStatus: 'DEEP_VALUE' | 'FAIR_VALUE' | 'OVERVALUED_PEAK' | 'UNKNOWN' =
        trailingPe !== null && trailingPe > 0
          ? ((trailingPe <= 25 && (pegRatio === null || pegRatio <= 1.4)) || (pegRatio !== null && pegRatio <= 1.0))
            ? 'DEEP_VALUE'
            : trailingPe >= 45 || (pegRatio !== null && pegRatio >= 3.0)
              ? 'OVERVALUED_PEAK'
              : 'FAIR_VALUE'
          : 'UNKNOWN';

      const isDeepValue = valuationStatus === 'DEEP_VALUE';
      const isOvervalued = valuationStatus === 'OVERVALUED_PEAK';
      const isCorrected12Pct = distFrom35dHighPct !== null && distFrom35dHighPct <= -10.0;
      const hasInstDeliv = delivPer !== null && delivPer >= 60;
      const hasRvolSurge = rvol !== null && rvol >= 1.3;

      const hybridSignal: 'HYBRID_BOTTOM_ACCUMULATION' | 'HYBRID_TOP_DISTRIBUTION' | 'NONE' =
        (isDeepValue && (isCorrected12Pct || setupType === 'U_TURN_BOTTOM') && (hasInstDeliv || hasRvolSurge))
          ? 'HYBRID_BOTTOM_ACCUMULATION'
          : (isOvervalued && distFrom35dHighPct !== null && distFrom35dHighPct >= -2.0)
            ? 'HYBRID_TOP_DISTRIBUTION'
            : 'NONE';

      if (hybridSignal === 'HYBRID_BOTTOM_ACCUMULATION') {
        confidenceScore += 12;
      } else if (hybridSignal === 'HYBRID_TOP_DISTRIBUTION') {
        confidenceScore -= 15;
      }

      // Shadow-only N500 policy (PIT_UNVERIFIED on historical membership snapshots):
      // - Highest-quality diagnostic bucket: [N500-CASH] SWING_LOW20_2BAR (+ HIDDEN/ANY_BULL_DIV)
      // - [F&O] breakouts & [F&O] EMA44_RETEST underperformed [N500-CASH] with 16.57% Day 1-2 expiry-week fast SL => cap <= 50%
      const isFnoShadowCapped =
        membership.isFno === true &&
        (setupType === 'TIGHT_BASE_BREAKOUT' || row.ema44RetestBounce === true);
      const maxConfidenceCap = isFnoShadowCapped ? 50 : 98;

    items.push({
      symbol: sym,
      companyName: row.companyName || fund?.companyName || sym,
      series: row.series,
      closePrice: close,
      changePct: row.changePct,
      avgTurnover20DCr: row.avgTurnover20DCr,
      avg20dVolume: radarVolumeBaseline(bars, row.series, volumeWindow),
      marketCapCr: row.marketCapCr,
      marketCapCategory: row.marketCapCategory,
      providerSector: row.providerSector,
      setupType,
      matchedSetups,
      setupTitle,
      setupDescription,
      confidenceScore: Math.max(45, Math.min(maxConfidenceCap, confidenceScore)),
      actionStance,
      actionReason,
      fundamentalStatus: gate.status,
      fundamentalQualityScore: gate.qualityScore,
      fundamentalSummary: gate.summary,
      isDebtFree: gate.isDebtFree,
      fundamentalDetails: fund ? {
        eps: fund.epsCurr, period: fund.epsCurrPeriod, ttm: fund.epsTtmCurr,
        roePeriod: resolvedRoePct != null ? fund.metricEvidence?.roePct?.period : undefined,
        rocePeriod: resolvedRocePct != null ? fund.metricEvidence?.rocePct?.period : undefined,
      } : undefined,
      roePct: resolvedRoePct,
      rocePct: resolvedRocePct,
      debtToEquity: resolvedDebtToEquity,
      interestCoverage: resolvedInterestCoverage,
      operatingCashFlowInr: resolvedOperatingCashFlowInr,
      promoterHoldingPct: ownership?.promoterPct ?? fund?.promoterHoldingPct ?? null,
      fiiHoldingPct: ownership?.fiiPct ?? fund?.fiiHoldingPct ?? null,
      diiHoldingPct: ownership?.diiPct ?? fund?.diiHoldingPct ?? null,
      mfHoldingPct: ownership?.mfPct ?? fund?.mfHoldingPct ?? null,
      promoterPledgePct: fund?.promoterPledgePct ?? null,
      rvol,
      delivPer,
      delivQtyRatio,
      deliveryCategory: row.deliveryCategory,
      deliveryMean5: row.deliveryMean5,
      aStreak21: row.aStreak21,
      bStreak21: row.bStreak21,
      dailyGt60Count: row.dailyGt60Count,
      valid30dSessions: row.valid30dSessions,

      clv,
      rsi14,
      ema21,
      ema44,
      ema200,
      distFromEma21Pct,
      distFrom35dHighPct,
      priceCrossEma21: row.priceCrossEma21,
      ema21RetestBounce: row.ema21RetestBounce,
      priceCrossEma44: row.priceCrossEma44,
      ema44RetestBounce: row.ema44RetestBounce,
      priceEmaTags: row.priceEmaTags,
      uTurnStatus: row.uTurnStatus,
      isVolumeCompressed,
      compressionDetail,
      relativeStrengthScore,
      relativeStrengthLabel,
      rs1mPct,
      rs3mPct,
      stockReturn1mPct: stockRet1m,
      stockReturn3mPct: stockRet3m,
      sectorRank: secRankInfo?.rank ?? null,
      sectorTotal: secRankInfo?.total ?? null,
      sectorAvgReturn1mPct: secRankInfo?.avgRet1m ?? null,
      isSectorLeader: secRankInfo?.isLeader ?? false,
      contraction,
      weeklyAlignment,
      ownership,
      historicalBacktest,
      tradePlan,
      upcomingResult,
      catalystsAndAnnouncements: catMeta,
      geopoliticalSectorImpact: geoImpact,
      valuationStatus,
      trailingPe,
      pegRatio,
      hybridSignal,
      sectorRrgQuadrant: rrgMeta?.quadrant ?? null,
      sectorRrgWeeklyQuadrant: rrgMeta?.weeklyQuadrant ?? null,
      sectorRankDelta: rrgMeta?.rankDelta ?? null,
      sectorTurnoverShareShiftPp: rrgMeta?.turnoverShareShiftPp ?? null,
      catalystTag: (() => {
        const bulkFlow = params.options?.bulkFlowBySymbol?.get(sym);
        return deriveBrainCatalystTag({
          hasUpcomingResult: Boolean(upcomingResult) || isImminentRisk,
          daysToResult: upcomingResult?.daysToResult ?? null,
          hasBearNewsRisk:
            catMeta.hasRedFlagRisk || wkCat?.hasRisk === true || wkCat?.sentiment === 'NEGATIVE',
          hasBullNewsCatalyst:
            catMeta.hasPositiveOrderWin ||
            catMeta.positiveCatalysts.length > 0 ||
            wkCat?.sentiment === 'POSITIVE',
          hasNeutralFilingOnly: (catMeta.recentItems?.length ?? 0) > 0 || Boolean(wkCat),
          bulkBuyCount: bulkFlow?.buyCount ?? 0,
          bulkSellCount: bulkFlow?.sellCount ?? 0,
          bulkTwoWayOffsetting: bulkFlow?.hasMixedChurn ?? false,
        });
      })(),
      fomoExtendedAbove6Pct: distFromEma21Pct !== null && distFromEma21Pct > 6.0,
      overextensionFlag: (() => {
        const hasRsi = typeof rsi14 === 'number' && Number.isFinite(rsi14);
        const hasDist = typeof distFromEma21Pct === 'number' && Number.isFinite(distFromEma21Pct);
        if ((hasRsi && rsi14 > 75) || (hasDist && distFromEma21Pct >= 7)) {
          return 'OVEREXTENDED_NO_CHASE' as const;
        }
        if (!hasRsi && !hasDist) return 'UNAVAILABLE' as const;
        return 'OK' as const;
      })(),
      weekendCatalystCount: wkCat?.count ?? 0,
      weekendCatalystHeadline: wkCat?.headline ?? null,
      weekendCatalystSentiment: wkCat?.sentiment ?? null,
      sympathyWatchReason: sympReason,
      universeTag: membership.universeTag,
      isFno: membership.isFno,
      displayLabel: membership.displayLabel,
      universePitStatus: membership.pitStatus,
      membershipAsOfDate: membership.membershipAsOfDate,
      expiryWeekReminder: membership.expiryWeekReminder,
    });
  }

  // Filter items based on options (including segmentFilter, valuationFilter, RRG, Weekend Catalyst & searchQuery BEFORE maxItems slice)
  let filtered = items;
  if (segmentFilter === 'FNO') {
    filtered = filtered.filter((i) => i.isFno === true);
  } else if (segmentFilter === 'N500_CASH') {
    filtered = filtered.filter((i) => i.universeTag === 'NIFTY_500' && i.isFno === false);
  }
  if (capFilter !== 'ALL') {
    filtered = filtered.filter((i) => i.marketCapCategory === capFilter);
  }
  if (setupFilter !== 'ALL') {
    filtered = filtered.filter(
      (i) => i.setupType === setupFilter || i.matchedSetups?.includes(setupFilter)
    );
  }
  if (stanceFilter !== 'ALL') {
    filtered = filtered.filter((i) => i.actionStance === stanceFilter);
  }
  if (valuationFilter === 'HYBRID_BOTTOM') {
    filtered = filtered.filter((i) => i.hybridSignal === 'HYBRID_BOTTOM_ACCUMULATION');
  } else if (valuationFilter === 'DEEP_VALUE') {
    filtered = filtered.filter((i) => i.valuationStatus === 'DEEP_VALUE');
  } else if (valuationFilter === 'SAFE_VALUATION') {
    filtered = filtered.filter(
      (i) =>
        i.hybridSignal !== 'HYBRID_TOP_DISTRIBUTION' &&
        i.valuationStatus !== 'OVERVALUED_PEAK'
    );
  }
  if (rrgQuadrantFilter !== 'ALL') {
    filtered = filtered.filter((i) => i.sectorRrgQuadrant === rrgQuadrantFilter);
  }
  if (weekendCatalystOnly) {
    filtered = filtered.filter(
      (i) => (i.weekendCatalystCount ?? 0) > 0 || Boolean(i.sympathyWatchReason)
    );
  }
  if (searchQuery) {
    filtered = filtered.filter(
      (i) =>
        i.symbol.toUpperCase().includes(searchQuery) ||
        i.companyName.toUpperCase().includes(searchQuery) ||
        i.providerSector.toUpperCase().includes(searchQuery)
    );
  }

  // Ranking: BUY_IN_ZONE first, then WAIT_PULLBACK, then DO_NOT_CHASE, then AVOID_RESULT_RISK
  const stanceRank: Record<SwingRadarActionStance, number> = {
    BUY_IN_ZONE: 0,
    WAIT_PULLBACK: 1,
    DO_NOT_CHASE: 2,
    AVOID_RESULT_RISK: 3,
    RED_FLAG_BLOCKED: 4,
  };

  filtered.sort((a, b) => {
    const sDiff = stanceRank[a.actionStance] - stanceRank[b.actionStance];
    if (sDiff !== 0) return sDiff;
    const cDiff = b.confidenceScore - a.confidenceScore;
    if (cDiff !== 0) return cDiff;
    return (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
  });

  const activeActionableSetups =
    regimeVerdict === 'HARD_STOP'
      ? 0
      : items.filter(
          (i) =>
            (i.actionStance === 'BUY_IN_ZONE' || i.actionStance === 'WAIT_PULLBACK') &&
            i.tradePlan !== null
        ).length;

  const filteredCounts = {
    total: filtered.length,
    activeActionableSetups:
      regimeVerdict === 'HARD_STOP'
        ? 0
        : filtered.filter(
            (i) =>
              (i.actionStance === 'BUY_IN_ZONE' || i.actionStance === 'WAIT_PULLBACK') &&
              i.tradePlan !== null
          ).length,
    uTurnCount: filtered.filter(
      (i) => i.setupType === 'U_TURN_BOTTOM' || i.matchedSetups?.includes('U_TURN_BOTTOM')
    ).length,
    pullbackCount: filtered.filter(
      (i) =>
        i.setupType === 'PULLBACK_IN_UPTREND' ||
        i.matchedSetups?.includes('PULLBACK_IN_UPTREND')
    ).length,
    breakoutCount: filtered.filter(
      (i) =>
        i.setupType === 'TIGHT_BASE_BREAKOUT' ||
        i.matchedSetups?.includes('TIGHT_BASE_BREAKOUT')
    ).length,
    fnoCount: filtered.filter((i) => i.isFno === true).length,
    n500CashCount: filtered.filter(
      (i) => i.universeTag === 'NIFTY_500' && i.isFno === false
    ).length,
  };

  // Aggregate setup historical backtest win-rates across all matched setups (not just primary setupType)
  const setupWinRates: SwingRadarSummary['setupWinRates'] = {};
  for (const st of ['PULLBACK_IN_UPTREND', 'U_TURN_BOTTOM', 'TIGHT_BASE_BREAKOUT'] as const) {
    const matchedItems = items.filter(
      (i) => i.setupType === st || i.matchedSetups?.includes(st)
    );
    let totalSamples = 0;
    let weightedWin = 0;
    let weightedRet = 0;
    for (const i of matchedItems) {
      const bt =
        i.setupType === st
          ? i.historicalBacktest
          : computeStockHistoricalSetupBacktest({
              bars: histMap?.get(i.symbol),
              setupType: st,
            });
      if (
        bt?.status === 'VERIFIED' &&
        bt.sampleCount > 0 &&
        bt.winRatePct !== null &&
        bt.avgReturn10dPct !== null
      ) {
        totalSamples += bt.sampleCount;
        weightedWin += bt.winRatePct * bt.sampleCount;
        weightedRet += bt.avgReturn10dPct * bt.sampleCount;
      }
    }
    if (totalSamples > 0) {
      setupWinRates[st] = {
        sampleCount: totalSamples,
        winRatePct: round2(weightedWin / totalSamples),
        avgReturn10dPct: round2(weightedRet / totalSamples),
      };
    } else {
      setupWinRates[st] = { sampleCount: 0, winRatePct: null, avgReturn10dPct: null };
    }
  }

  return {
    refDateIso: params.refDateIso,
    regimeVerdict,
    regimeBadgeText,
    regimeReasons: params.macroDashboard.regime?.regimeReasons || [],
    marketRegime: params.macroDashboard.regime,
    geopoliticalAlerts,
    headwindSectors: headwindSectors.slice(0, 8),
    tailwindSectors: tailwindSectors.slice(0, 8),
    counts: {
      totalLiquidUniverse: liquidRows.length,
      strongFundamentalPass,
      activeActionableSetups,
      uTurnCount,
      pullbackCount,
      breakoutCount,
      resultRiskBlocked,
      redFlagBlocked,
      nifty500Universe,
      fnoCount: items.filter((i) => i.isFno === true).length,
      n500CashCount: items.filter(
        (i) => i.universeTag === 'NIFTY_500' && i.isFno === false
      ).length,
      excludedNonN500,
      excludedQuarantined,
      excludedEventRisk,
    },
    universeMeta,
    fundamentalDecisions,
    filteredTotal: filtered.length,
    filteredCounts,
    setupWinRates,
    weekendCatalystSummary: annResp
      ? {
          sessionWindow: annResp.sessionWindow,
          weekendCount: annResp.weekendCount,
          materialCount: annResp.materialCount,
          boostSectors: (annResp.sectorCatalysts || [])
            .filter((s) => s.bias === 'BOOST')
            .slice(0, 5)
            .map((s) => s.sector),
          headwindSectors: (annResp.sectorCatalysts || [])
            .filter((s) => s.bias === 'HEADWIND')
            .slice(0, 5)
            .map((s) => s.sector),
        }
      : undefined,
    items: filtered.slice(0, maxItems).map((item) => {
      const diag = evaluateBrainDiagnostics({
        symbol: item.symbol,
        asOfDate: params.refDateIso,
        history: histMap?.get(item.symbol),
        closePrice: item.closePrice,
        ema21: item.ema21,
        ema44: item.ema44,
        rvol: item.rvol,
        hasUpcomingResult: Boolean(item.upcomingResult),
        daysToResult: item.upcomingResult?.daysToResult ?? null,
        displayLabel: item.displayLabel,
        isFno: item.isFno,
        universePitStatus: item.universePitStatus,
        setupType: item.setupType,
        ema44Retest: item.ema44RetestBounce === true,
        sectorQuadrant: normalizeBrainSectorQuadrant(item.sectorRrgQuadrant),
        sectorQuadrantWeekly: normalizeBrainSectorQuadrantWeekly(item.sectorRrgWeeklyQuadrant),
        catalystTag: item.catalystTag,
        fomoExtendedAbove6Pct: item.fomoExtendedAbove6Pct,
      });
      return {
        ...item,
        fomoExtendedAbove6Pct: diag.fomoExtendedAbove6Pct,
        brainDiagnostic: {
          symbol: diag.symbol,
          asOfDate: diag.asOfDate,
          effectiveConfidenceCap: diag.effectiveConfidenceCap,
          ...(diag.diagnosticTier ? { diagnosticTier: diag.diagnosticTier } : {}),
          ...(diag.policyNote ? { policyNote: diag.policyNote } : {}),
          sectorQuadrant: diag.sectorQuadrant,
          sectorQuadrantWeekly: diag.sectorQuadrantWeekly,
          catalystTag: diag.catalystTag,
          fomoExtendedAbove6Pct: diag.fomoExtendedAbove6Pct,
          trapFlags: diag.trapFlags,
          emotionProxy: {
            tags: diag.emotionProxy.tags,
            martingaleBlocked: diag.emotionProxy.martingaleBlocked,
            cautionNote: diag.emotionProxy.cautionNote,
          },
          observationVerdict: {
            status: diag.observationVerdict.status,
            shadowConfidenceCap: diag.observationVerdict.shadowConfidenceCap,
            reason: diag.observationVerdict.reason,
          },
        },
      };
    }),
    lastUpdatedUtc: new Date().toISOString(),
  };
}
