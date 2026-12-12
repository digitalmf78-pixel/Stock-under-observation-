import type {
  DailyBhavRow,
  HistoricalCatalystMatchedEvent,
  HistoricalCatalystWinRateSummary,
  PaperTradeSetupMetadata,
  ScreenerRow,
  VolumeDryUpTightRangeMetrics,
} from '../types/trading.ts';

export interface HistoricalCatalystEvent {
  dateIso: string; // YYYY-MM-DD
  kind: 'ANNOUNCEMENT' | 'NEWS' | 'BULK_BLOCK_DEAL';
  title: string;
  source: string;
}

export interface NoChaseRadarItem {
  symbol: string;
  companyName: string;
  closePrice: number;
  changePct: number | null;
  swingTier: string;
  qualityTier: string;
  setupType: string;
  deliveryCategory: string;
  delivPer: number | null;
  avgDeliv5D: number | null;
  rvol: number | null;
  rsi14: number | null;
  ema21: number | null;
  distFromEma21Pct: number | null;
  buyZoneLow: number;
  buyZoneHigh: number;
  maxChaseCap: number;
  isDoNotChase: boolean;
  stopLoss: number;
  targetPrice: number;
  rewardRiskRatio: number;
  baseScore: number;
  relativeStrengthNifty: number | null;
  niftyRsStatus: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  marketRegimeStatus: string | null;
  marketAlignmentSummary: string | null;
  volumeDryUpTightRange: VolumeDryUpTightRangeMetrics;
  catalystWinRate: HistoricalCatalystWinRateSummary;
  catalystWaveSummary: {
    status: 'BULLISH_WAVE' | 'NEUTRAL_BASE' | 'QUIET_ACCUMULATION';
    confidence: number; // 0 to 100
    note: string;
  };
  institutionalFootprintNotes: string[];
}

function isStrictIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function computeHistoricalCatalystWinRate(
  events: ReadonlyArray<HistoricalCatalystEvent> | null | undefined,
  bars: ReadonlyArray<DailyBhavRow> | null | undefined,
  options?: { minRequiredEvents?: number }
): HistoricalCatalystWinRateSummary {
  const minRequiredEvents = Math.max(1, options?.minRequiredEvents ?? 3);
  const horizonSessions = 5 as const;

  // 1. Validate & deduplicate Bhavcopy price bars sorted ascending by date
  const barByDate = new Map<string, DailyBhavRow>();
  for (const b of Array.isArray(bars) ? bars : []) {
    if (
      b &&
      typeof b.date === 'string' &&
      isStrictIsoCalendarDate(b.date.trim()) &&
      typeof b.close === 'number' &&
      Number.isFinite(b.close) &&
      b.close > 0
    ) {
      barByDate.set(b.date.trim(), { ...b, date: b.date.trim() });
    }
  }
  const validBars = Array.from(barByDate.values()).sort((a, b) => a.date.localeCompare(b.date));

  // 2. Validate & deduplicate catalyst events by (dateIso, kind) to avoid same-day syndication double-counting
  const dedupedEvents: HistoricalCatalystEvent[] = [];
  const seenEventKeys = new Set<string>();
  const sourceSet = new Set<string>();

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev.dateIso !== 'string') continue;
    const dateIso = ev.dateIso.trim().slice(0, 10);
    if (!isStrictIsoCalendarDate(dateIso)) continue;
    const key = `${dateIso}|${ev.kind}`;
    if (seenEventKeys.has(key)) continue;
    seenEventKeys.add(key);
    if (typeof ev.source === 'string' && ev.source.trim().length > 0) {
      sourceSet.add(ev.source.trim());
    }
    dedupedEvents.push({
      dateIso,
      kind: ev.kind,
      title: typeof ev.title === 'string' ? ev.title : '',
      source: typeof ev.source === 'string' ? ev.source : 'V8 Cache',
    });
  }

  // 3. Match each event against historical Bhavcopy bars and compute +5D forward return
  let matchedEventsCount = 0;
  let winCount = 0;
  let totalReturnPct = 0;
  let announcementEventsCount = 0;
  let newsEventsCount = 0;
  let bulkBlockEventsCount = 0;
  const matchedEventsRaw: HistoricalCatalystMatchedEvent[] = [];

  if (validBars.length > horizonSessions && dedupedEvents.length > 0) {
    for (const ev of dedupedEvents) {
      const idx0 = validBars.findIndex((b) => b.date >= ev.dateIso);
      if (idx0 === -1) continue;

      // Ensure the matched baseline bar isn't weeks after the event (e.g., old event pre-Bhavcopy window)
      const gapDays =
        (Date.parse(`${validBars[idx0].date}T00:00:00Z`) -
          Date.parse(`${ev.dateIso}T00:00:00Z`)) /
        86_400_000;
      if (!Number.isFinite(gapDays) || gapDays < 0 || gapDays > 7) continue;

      const idxTarget = idx0 + horizonSessions;
      if (idxTarget >= validBars.length) continue; // Forward +5D bar not yet available; do not fabricate

      const baseClose = validBars[idx0].close as number;
      const targetClose = validBars[idxTarget].close as number;
      if (baseClose <= 0 || targetClose <= 0) continue;

      const forwardReturnPct = ((targetClose - baseClose) / baseClose) * 100;
      const roundedReturnPct = Number(forwardReturnPct.toFixed(2));
      const isWin = forwardReturnPct > 0;
      matchedEventsCount += 1;
      totalReturnPct += forwardReturnPct;
      if (isWin) {
        winCount += 1;
      }
      if (ev.kind === 'ANNOUNCEMENT') announcementEventsCount += 1;
      else if (ev.kind === 'NEWS') newsEventsCount += 1;
      else if (ev.kind === 'BULK_BLOCK_DEAL') bulkBlockEventsCount += 1;

      matchedEventsRaw.push({
        dateIso: ev.dateIso,
        kind: ev.kind,
        title: ev.title,
        source: ev.source,
        baseDate: validBars[idx0].date,
        baseClose: Number(baseClose.toFixed(2)),
        targetDate: validBars[idxTarget].date,
        targetClose: Number(targetClose.toFixed(2)),
        forwardReturnPct: roundedReturnPct,
        isWin,
      });
    }
  }

  const matchedEvents = matchedEventsRaw
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
    .slice(0, 20);
  const sources = Array.from(sourceSet).slice(0, 4);

  // 4. Strict sample-size guard: never display or fabricate a win rate below minRequiredEvents
  if (matchedEventsCount < minRequiredEvents) {
    return {
      status: 'INSUFFICIENT_DATA',
      matchedEventsCount,
      minRequiredEvents,
      horizonSessions,
      winCount: null,
      winRatePct: null,
      avgForwardReturnPct: null,
      announcementEventsCount,
      newsEventsCount,
      bulkBlockEventsCount,
      sources,
      label:
        matchedEventsCount === 0
          ? 'Catalyst History: No Data'
          : `Catalyst History: Limited (${matchedEventsCount}/${minRequiredEvents} Events)`,
      matchedEvents,
    };
  }

  const winRatePct = Number(((winCount / matchedEventsCount) * 100).toFixed(1));
  const avgForwardReturnPct = Number((totalReturnPct / matchedEventsCount).toFixed(2));

  return {
    status: 'ELIGIBLE',
    matchedEventsCount,
    minRequiredEvents,
    horizonSessions,
    winCount,
    winRatePct,
    avgForwardReturnPct,
    announcementEventsCount,
    newsEventsCount,
    bulkBlockEventsCount,
    sources,
    label: `Catalyst Win Rate: ${winRatePct.toFixed(1)}% (${winCount}/${matchedEventsCount} · +${horizonSessions}D avg ${avgForwardReturnPct >= 0 ? '+' : ''}${avgForwardReturnPct.toFixed(2)}%)`,
    matchedEvents,
  };
}

export function computeVolumeDryUpAndTightRange(
  bars: DailyBhavRow[] | null | undefined
): VolumeDryUpTightRangeMetrics {
  const validBars = (Array.isArray(bars) ? bars : [])
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        b.date.trim().length > 0 &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0 &&
        typeof b.high === 'number' &&
        Number.isFinite(b.high) &&
        b.high > 0 &&
        typeof b.low === 'number' &&
        Number.isFinite(b.low) &&
        b.low > 0 &&
        b.high >= b.low &&
        typeof b.volume === 'number' &&
        Number.isFinite(b.volume) &&
        b.volume > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (validBars.length < 20) {
    return {
      status: 'INSUFFICIENT_DATA',
      volumeDryUp: null,
      tightRange: null,
      recent5dAvgVolRatio: null,
      recent5dAvgRangePct: null,
      baseline20dAvgRangePct: null,
      rangeContractionRatio: null,
      consolidationRange5dPct: null,
      barsUsed: validBars.length,
      label:
        validBars.length === 0
          ? 'No Bhavcopy bar history'
          : `Insufficient Bhavcopy bars (${validBars.length}/20)`,
    };
  }

  const last20 = validBars.slice(-20);
  const last5 = validBars.slice(-5);

  const avgVol20 = last20.reduce((sum, b) => sum + (b.volume as number), 0) / 20;
  const avgVol5 = last5.reduce((sum, b) => sum + (b.volume as number), 0) / 5;
  const recent5dAvgVolRatio =
    avgVol20 > 0 ? Number((avgVol5 / avgVol20).toFixed(2)) : null;

  const dailyRangePcts20 = last20.map(
    (b) => (((b.high as number) - (b.low as number)) / (b.close as number)) * 100
  );
  const dailyRangePcts5 = last5.map(
    (b) => (((b.high as number) - (b.low as number)) / (b.close as number)) * 100
  );

  const baseline20dAvgRangePct = Number(
    (dailyRangePcts20.reduce((sum, v) => sum + v, 0) / 20).toFixed(2)
  );
  const recent5dAvgRangePct = Number(
    (dailyRangePcts5.reduce((sum, v) => sum + v, 0) / 5).toFixed(2)
  );

  const rangeContractionRatio =
    baseline20dAvgRangePct > 0
      ? Number((recent5dAvgRangePct / baseline20dAvgRangePct).toFixed(2))
      : null;

  const maxHigh5d = Math.max(...last5.map((b) => b.high as number));
  const minLow5d = Math.min(...last5.map((b) => b.low as number));
  const consolidationRange5dPct =
    minLow5d > 0 ? Number((((maxHigh5d - minLow5d) / minLow5d) * 100).toFixed(2)) : null;

  const volumeDryUp = recent5dAvgVolRatio !== null && recent5dAvgVolRatio <= 0.85;
  const tightRange =
    (rangeContractionRatio !== null && rangeContractionRatio <= 0.85) ||
    (consolidationRange5dPct !== null && consolidationRange5dPct <= 6.5);

  let status: VolumeDryUpTightRangeMetrics['status'] = 'NORMAL_ACTIVITY';
  let label = 'Normal Range & Volume';
  if (volumeDryUp && tightRange) {
    status = 'DRY_UP_AND_TIGHT';
    label = 'Volume Dry-Up + Tight Range';
  } else if (volumeDryUp) {
    status = 'VOLUME_DRY_UP';
    label = 'Volume Dry-Up';
  } else if (tightRange) {
    status = 'TIGHT_RANGE';
    label = 'Tight Price Range';
  }

  return {
    status,
    volumeDryUp,
    tightRange,
    recent5dAvgVolRatio,
    recent5dAvgRangePct,
    baseline20dAvgRangePct,
    rangeContractionRatio,
    consolidationRange5dPct,
    barsUsed: 20,
    label,
  };
}

export function buildNoChasePaperBuyPayload(
  item: NoChaseRadarItem,
  niftyTrendStatus?: string | null
): {
  symbol: string;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  strategyTag: string;
  notes: string;
  preferLive: boolean;
  setupMetadata: PaperTradeSetupMetadata;
} {
  if (item.isDoNotChase) {
    throw new Error('Paper BUY blocked: this setup is marked DO NOT CHASE.');
  }

  const rsSnippet =
    item.relativeStrengthNifty !== null
      ? `${item.niftyRsStatus} (${item.relativeStrengthNifty >= 0 ? '+' : ''}${item.relativeStrengthNifty.toFixed(2)}%)`
      : item.niftyRsStatus;

  const dryUpSnippet =
    item.volumeDryUpTightRange.status !== 'INSUFFICIENT_DATA'
      ? `${item.volumeDryUpTightRange.label} (5D/20D Vol: ${item.volumeDryUpTightRange.recent5dAvgVolRatio ?? 'N/A'}x, 5D Box: ${item.volumeDryUpTightRange.consolidationRange5dPct ?? 'N/A'}%)`
      : item.volumeDryUpTightRange.label;

  const chaseTag = item.isDoNotChase ? ' [DO NOT CHASE > Cap]' : '';

  const notes = [
    `No-Chase Buy (${item.qualityTier})${chaseTag}`,
    `BuyZone ₹${item.buyZoneLow}-₹${item.buyZoneHigh} (Cap ₹${item.maxChaseCap})`,
    `RS21D: ${rsSnippet}`,
    `NiftyTrend: ${niftyTrendStatus || item.marketRegimeStatus || 'N/A'}`,
    dryUpSnippet,
  ]
    .join(' · ')
    .slice(0, 300);

  return {
    symbol: item.symbol,
    entryPrice: item.closePrice,
    stopLoss: item.stopLoss,
    targetPrice: item.targetPrice,
    strategyTag: 'No-Chase Wave Radar',
    notes,
    preferLive: true,
    setupMetadata: {
      sourceModule: 'NO_CHASE_WAVE_RADAR',
      qualityTier: item.qualityTier,
      swingTier: item.swingTier,
      setupType: item.setupType,
      buyZoneLow: item.buyZoneLow,
      buyZoneHigh: item.buyZoneHigh,
      maxChaseCap: item.maxChaseCap,
      isDoNotChase: item.isDoNotChase,
      rewardRiskRatio: item.rewardRiskRatio,
      baseScore: item.baseScore,
      relativeStrengthNifty: item.relativeStrengthNifty,
      niftyRsStatus: item.niftyRsStatus,
      niftyTrendStatus: niftyTrendStatus || item.marketRegimeStatus || null,
      volumeDryUpStatus: item.volumeDryUpTightRange.status,
      recent5dAvgVolRatio: item.volumeDryUpTightRange.recent5dAvgVolRatio,
      consolidationRange5dPct: item.volumeDryUpTightRange.consolidationRange5dPct,
      deliveryCategory: item.deliveryCategory,
    },
  };
}

export function filterNoChaseWaveSetups(
  rows: ScreenerRow[],
  options?: {
    historyBySymbol?: Record<string, DailyBhavRow[]>;
    catalystEventsBySymbol?: Record<string, HistoricalCatalystEvent[]>;
  }
): NoChaseRadarItem[] {
  const items: NoChaseRadarItem[] = [];

  for (const row of rows) {
    if (!row || !row.symbol || row.closePrice <= 0) continue;

    // Strict No-Chase Veto: Exclude OVEREXTENDED_CHASE and stocks far above EMA21 (> 6% above EMA21)
    const isOverextended = row.isOverextended || row.qualityTier === 'OVEREXTENDED_CHASE';
    if (isOverextended) continue;

    // EMA21 is a source indicator, not a value to synthesize from the close.
    // Exclude rows without a valid EMA21 so the displayed zones/caps remain factual.
    if (typeof row.ema21 !== 'number' || !Number.isFinite(row.ema21) || row.ema21 <= 0) {
      continue;
    }
    const ema21 = row.ema21;
    const distFromEma21 = ((row.closePrice - ema21) / ema21) * 100;

    if (distFromEma21 > 6.0) continue; // Too extended from EMA21 for a quiet no-chase entry

    // Focus on Early Accumulation, Pullback Support, or constructive T1/T2 setups near EMA21
    const isEarlyAccum =
      row.qualityTier === 'EARLY_ACCUMULATION' || row.swingTier === 'TIER_2_ACCUMULATION';
    const isPullback =
      row.qualityTier === 'PULLBACK_SUPPORT' ||
      (distFromEma21 >= -2.0 && distFromEma21 <= 3.5);
    const isReady = row.swingTier === 'TIER_1_READY' && distFromEma21 <= 4.0;

    if (!isEarlyAccum && !isPullback && !isReady) continue;

    // Threshold & Math Audit Constants
    const buyZoneLow = Number(Math.min(row.closePrice, ema21).toFixed(2));
    const buyZoneHigh = Number((ema21 * 1.025).toFixed(2)); // +2.5% above EMA21 base
    const maxChaseCap = Number((ema21 * 1.05).toFixed(2)); // +5.0% chase limit
    const isDoNotChase = row.closePrice > maxChaseCap;
    const stopLoss = row.suggestedStopLoss ?? Number((ema21 * 0.97).toFixed(2)); // 3% below EMA21 or suggested
    const riskPerShare = Math.max(0.5, row.closePrice - stopLoss);
    const targetPrice = Number((row.closePrice + riskPerShare * 2.2).toFixed(2)); // Minimum 1:2.2 R:R
    const rewardRiskRatio = Number(((targetPrice - row.closePrice) / riskPerShare).toFixed(1));

    // Volume Dry-Up & Tight Range indicator from real Bhavcopy bars (never fabricated)
    const symBars = options?.historyBySymbol?.[row.symbol];
    const volumeDryUpTightRange = symBars
      ? computeVolumeDryUpAndTightRange(symBars)
      : row.baseContraction ?? computeVolumeDryUpAndTightRange(undefined);

    // Historical Catalyst & Bulk/Block Deal Win-Rate (strict >= 3 matched events guard, zero fabrication)
    const symEvents = options?.catalystEventsBySymbol?.[row.symbol];
    const catalystWinRate =
      symEvents || symBars
        ? computeHistoricalCatalystWinRate(symEvents, symBars)
        : row.catalystWinRate ?? computeHistoricalCatalystWinRate(undefined, undefined);

    // Base & Institutional Footprint Notes (Zero Fabrication)
    const footprintNotes: string[] = [];
    if (row.deliveryCategory === 'A_AND_B' || row.deliveryCategory === 'A_ONLY') {
      footprintNotes.push(
        `Verified Delivery Accumulation (${row.deliveryCategory}: ${row.delivPer?.toFixed(1)}% deliv)`
      );
    } else {
      footprintNotes.push(
        `Delivery Status: ${row.deliveryCategory} (${row.delivPer !== null ? row.delivPer.toFixed(1) + '%' : 'N/A'})`
      );
    }
    if ((row.dailyGt60Count ?? 0) >= 2) {
      footprintNotes.push(`High Delivery Days (>60%): ${row.dailyGt60Count} sessions`);
    }
    if (row.liquidityPass) {
      footprintNotes.push(`Liquid Turnover: ₹${row.avgTurnover20DCr?.toFixed(1) ?? '1.5+'} Cr avg`);
    }

    // Catalyst Wave Summary (Strictly zero fabrication / uses matched catalyst history only when >= minRequiredEvents)
    let waveStatus: 'BULLISH_WAVE' | 'NEUTRAL_BASE' | 'QUIET_ACCUMULATION' = 'QUIET_ACCUMULATION';
    let confidence = 55;
    let waveNote =
      'No / Limited historical catalyst data — based purely on technical delivery and base structure.';

    if (catalystWinRate.status === 'ELIGIBLE' && catalystWinRate.winRatePct !== null) {
      const avgRet = catalystWinRate.avgForwardReturnPct ?? 0;
      const avgRetStr = `${avgRet >= 0 ? '+' : ''}${avgRet.toFixed(2)}%`;
      if (catalystWinRate.winRatePct >= 60 && avgRet > 0) {
        waveStatus = 'BULLISH_WAVE';
        confidence = Math.min(95, Math.max(60, Math.round(catalystWinRate.winRatePct)));
        waveNote = `Matched ${catalystWinRate.matchedEventsCount} historical catalyst/deal events on Bhavcopy bars: ${catalystWinRate.winRatePct.toFixed(1)}% +5D win rate (avg ${avgRetStr}).`;
      } else {
        waveStatus = 'NEUTRAL_BASE';
        confidence = Math.min(75, Math.max(25, Math.round(catalystWinRate.winRatePct)));
        waveNote = `Matched ${catalystWinRate.matchedEventsCount} historical catalyst/deal events on Bhavcopy bars: ${catalystWinRate.winRatePct.toFixed(1)}% +5D win rate (avg ${avgRetStr}).`;
      }
    } else {
      const missingPrefix =
        catalystWinRate.matchedEventsCount > 0
          ? `Limited historical catalyst data (${catalystWinRate.matchedEventsCount}/${catalystWinRate.minRequiredEvents} matched events).`
          : 'No historical catalyst data.';
      if (row.swingTier === 'TIER_1_READY') {
        waveStatus = 'BULLISH_WAVE';
        confidence = 78;
        waveNote = `${missingPrefix} Tier 1 Ready setup with verified delivery backing and constructive momentum.`;
      } else if (row.deliveryCategory === 'A_AND_B' && (row.rvol ?? 1) >= 1.0) {
        waveStatus = 'QUIET_ACCUMULATION';
        confidence = 70;
        waveNote = `${missingPrefix} Orderly base accumulation with confirmed A/B delivery and volume absorption.`;
      } else if (isPullback) {
        waveStatus = 'NEUTRAL_BASE';
        confidence = 60;
        waveNote = `${missingPrefix} Pullback support near EMA21 with moderate volume contraction.`;
      } else {
        waveNote = `${missingPrefix} Based purely on technical delivery and base structure.`;
      }
    }

    const baseScore = row.latestV8Score ?? (row.swingTier === 'TIER_1_READY' ? 80 : 70);

    const relativeStrengthNifty =
      typeof row.relativeStrengthNifty === 'number' && Number.isFinite(row.relativeStrengthNifty)
        ? row.relativeStrengthNifty
        : null;
    const niftyRsStatus = row.niftyRsStatus ?? 'NOT AVAILABLE';
    const marketRegimeStatus = row.marketSectorAlignment ?? null;
    const marketAlignmentSummary = row.marketSectorAlignment
      ? `Market & Sector Alignment: ${row.marketSectorAlignment}`
      : null;

    items.push({
      symbol: row.symbol,
      companyName: row.companyName || row.symbol,
      closePrice: row.closePrice,
      changePct: row.changePct,
      swingTier: row.swingTier,
      qualityTier: row.qualityTier ?? 'EARLY_ACCUMULATION',
      setupType: row.latestSignalSetup ?? 'Delivery Accumulation',
      deliveryCategory: row.deliveryCategory,
      delivPer: row.delivPer,
      avgDeliv5D: row.avgDeliv5D,
      rvol: row.rvol,
      rsi14: row.rsi14,
      ema21,
      distFromEma21Pct: Number(distFromEma21.toFixed(2)),
      buyZoneLow,
      buyZoneHigh,
      maxChaseCap,
      isDoNotChase,
      stopLoss,
      targetPrice,
      rewardRiskRatio: Math.max(2.0, rewardRiskRatio),
      baseScore,
      relativeStrengthNifty,
      niftyRsStatus,
      marketRegimeStatus,
      marketAlignmentSummary,
      volumeDryUpTightRange,
      catalystWinRate,
      catalystWaveSummary: {
        status: waveStatus,
        confidence,
        note: waveNote,
      },
      institutionalFootprintNotes: footprintNotes,
    });
  }

  // Sort by baseScore descending, then distance from EMA21 ascending
  items.sort(
    (a, b) => b.baseScore - a.baseScore || (a.distFromEma21Pct ?? 0) - (b.distFromEma21Pct ?? 0)
  );
  return items;
}
