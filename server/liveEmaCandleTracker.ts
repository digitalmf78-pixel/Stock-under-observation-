import type {
  DailyBhavRow,
  DeliveryCategory,
  FundamentalProfile,
  LiveBullishSectorSummary,
  LiveSectorFilterMode,
  LiveStockQuote,
  MarketCapCategory,
  RrgQuadrant,
  ScreenerRow,
  SectorSentimentItem,
  StrongFundamentalGateStatus,
} from '../src/types/trading.ts';
import {
  evaluateStrongFundamentalGate,
  getMetricOrSecondary,
  selectLiquidSwingUniverse,
} from './fundamentalVault.ts';
import { radarVolumeBaseline } from './swingRadarEngine.ts';
import { isDeliveryABCategory } from './funnelClassifier.ts';
import { applyLiveQuoteFreshness } from './paperTradeStore.ts';
import {
  computeTimeAdjustedVolumePace,
  getIndianMarketSessionInfo,
  radarQuoteTime,
  type MarketSessionInfo,
  type VolumePaceResult,
} from '../src/utils/swingRadarLivePace.ts';
import { evaluateQuoteFreshness, getLastNseTradingSessionDate } from '../src/utils/quoteFreshness.ts';
import { parseJsonResponseSafe } from './safeHttpJson.ts';
import { getTelegramAlertsMode, sendEntryTriggeredTelegramAlert } from './telegramAlerts.ts';

export type LiveCandlePattern =
  | 'BULLISH_WICK_HAMMER'
  | 'STRONG_EXPANSION'
  | 'DOJI_INDECISION'
  | 'BEARISH_REJECTION'
  | 'NORMAL';

export type LiveEmaTriggerType =
  | 'LIVE_21_EMA_CROSS'
  | 'LIVE_44_EMA_CROSS'
  | 'LIVE_21_EMA_RETEST_BOUNCE'
  | 'LIVE_44_EMA_RETEST_BOUNCE'
  | 'LIVE_IN_PULLBACK_ZONE'
  | 'HOLDING_ABOVE_EMA';

export interface LiveEmaCandleSignal {
  symbol: string;
  companyName: string;
  sector: string;
  series: string;
  marketCapCategory: MarketCapCategory;

  // Zero-Junk Policy Verified
  fundamentalStatus: StrongFundamentalGateStatus;
  isDebtFree: boolean;
  operatingCashFlowInr: number | null;
  avgTurnover20DCr: number | null;
  delivPer: number | null;

  // Static / Daily Baseline Levels
  eodClose: number;
  prevClose: number;
  ema21: number;
  ema44: number | null;

  // Live Provisional Candle Data
  liveQuote: {
    available: boolean;
    livePrice: number | null;
    dayOpen: number | null;
    dayHigh: number | null;
    dayLow: number | null;
    volume: number | null;
    changePct: number | null;
    marketTimeIst: string;
    isLive: boolean;
    isStale: boolean;
    isMarketClosed: boolean;
    source: string;
  };

  // Live Intraday Candle vs EMAs
  distFromEma21Pct: number | null;
  distFromEma44Pct: number | null;

  // Trigger Flags
  livePriceCrossEma21: boolean;
  livePriceCrossEma44: boolean;
  liveEma21RetestBounce: boolean;
  liveEma44RetestBounce: boolean;
  isInPullbackZone: boolean;

  // Primary Classification & Visual Tag
  primaryLiveTrigger: LiveEmaTriggerType;
  liveSignalLabel: string;
  liveSignalDescription: string;
  candlePattern: LiveCandlePattern;

  // Low Stop-Loss & Risk Entry Plan
  suggestedEntry: number;
  suggestedStopLoss: number;
  suggestedRiskPct: number;
  suggestedTarget1: number;
  suggestedTarget2: number;
  rewardRiskRatio: number;

  isLiveMarketActive: boolean;

  // Live RVOL Confirmation & Anti-Fake-Trap Guardrails
  avg20dVolume: number | null;
  eodRvol: number | null;
  liveVolumePace: VolumePaceResult;
  liveClv: number | null;
  rvolConfirmationStatus:
    | 'CONFIRMED_DEMAND'
    | 'CONTROLLED_RETEST'
    | 'LOW_VOL_TRAP'
    | 'DISTRIBUTION_TRAP'
    | 'WAIT_VOLUME';
  rvolConfirmationLabel: string;
  antiTrapScore: number;
  antiTrapMaxScore: number;
  antiTrapVerdict: 'VERIFIED_SAFE' | 'WATCH_CONFIRMATION' | 'HIGH_TRAP_RISK';
  antiTrapSummary: string;
  trapWarnings: string[];
  antiTrapChecks: Array<{
    id: string;
    label: string;
    passed: boolean;
    detail: string;
  }>;

  // Dual EMA Confluence, Sector RRG & Earnings Guardrails
  isDualEmaConfluence: boolean;
  emaConfluenceGapPct: number | null;
  sectorRrgQuadrant: RrgQuadrant | null;
  sectorRankDelta: number | null;
  sectorRegime: SectorSentimentItem['regime'] | null;
  sectorRotationScore: number | null;
  sectorBreadthPct: number | null;
  sectorAvgChangePct: number | null;
  sectorRankCurrent: number | null;
  isBullishSector: boolean;
  upcomingResultDate: string | null;
  upcomingResultDays: number | null;
  isEarningsTrapRisk: boolean;
  isOpeningNoiseActive: boolean;
}

export interface LiveEmaScannerResponse {
  refDateIso: string;
  generatedAtIso: string;
  isOpeningNoiseWindow: boolean;
  openingNoiseWarning: string | null;
  sectorFilterMode: LiveSectorFilterMode;
  selectedSector: string | null;
  bullishSectors: LiveBullishSectorSummary[];
  marketSession: MarketSessionInfo;
  totalCandidatesEvaluated: number;
  totalSignalsFound: number;
  signals: LiveEmaCandleSignal[];
}

function round2(val: number): number {
  return Number(val.toFixed(2));
}

export function classifyLiveCandlePattern(params: {
  open: number;
  high: number;
  low: number;
  close: number;
}): LiveCandlePattern {
  const { open, high, low, close } = params;
  const totalRange = high - low;
  if (totalRange <= 0.05) return 'DOJI_INDECISION';

  const body = Math.abs(close - open);
  const lowerWick = Math.min(close, open) - low;
  const upperWick = high - Math.max(close, open);

  // Bullish hammer / wick rejection: lower shadow is at least 45% of candle range and close in top 45%
  if (lowerWick >= totalRange * 0.45 && close >= open && (close - low) >= totalRange * 0.6) {
    return 'BULLISH_WICK_HAMMER';
  }

  // Strong bullish expansion: large body (>65% of range) closing near high
  if (close > open && body >= totalRange * 0.65 && upperWick <= totalRange * 0.2) {
    return 'STRONG_EXPANSION';
  }

  // Bearish rejection: upper wick heavy with red close
  if (upperWick >= totalRange * 0.45 && close <= open) {
    return 'BEARISH_REJECTION';
  }

  // Doji
  if (body <= totalRange * 0.2) {
    return 'DOJI_INDECISION';
  }

  return 'NORMAL';
}

export function priorEmaVolumeWindow(sessions: readonly string[], quoteDate: string): Set<string> {
  const prior = getLastNseTradingSessionDate(quoteDate);
  const end = sessions.indexOf(prior);
  return new Set(sessions.slice(Math.max(0, end - 19), end + 1));
}

export function evaluateLiveCandleEmaSignal(params: {
  symbol: string;
  companyName: string;
  sector: string;
  series: string;
  marketCapCategory: MarketCapCategory;
  fundamentalStatus: StrongFundamentalGateStatus;
  isDebtFree: boolean;
  operatingCashFlowInr: number | null;
  avgTurnover20DCr: number | null;
  delivPer: number | null;
  deliveryCategory?: DeliveryCategory | null;
  delivQtyRatio?: number | null;
  upDownVolRatio10d?: number | null;
  avg20dVolume?: number | null;
  eodRvol?: number | null;
  eodClose: number;
  prevClose: number;
  ema21: number;
  ema44: number | null;
  quote?: LiveStockQuote | null;
  isLiveMarket?: boolean;
  dateOverride?: Date;
  nextEarningsDate?: string | null;
  sectorRrgQuadrant?: RrgQuadrant | null;
  sectorRankDelta?: number | null;
  sectorRegime?: SectorSentimentItem['regime'] | null;
  sectorRotationScore?: number | null;
  sectorBreadthPct?: number | null;
  sectorAvgChangePct?: number | null;
  sectorRankCurrent?: number | null;
}): LiveEmaCandleSignal | null {
  const {
    symbol,
    companyName,
    sector,
    series,
    marketCapCategory,
    fundamentalStatus,
    isDebtFree,
    operatingCashFlowInr,
    avgTurnover20DCr,
    delivPer,
    deliveryCategory = null,
    delivQtyRatio = null,
    upDownVolRatio10d = null,
    avg20dVolume = null,
    eodRvol = null,
    eodClose,
    prevClose,
    ema21,
    ema44,
    quote,
    isLiveMarket = true,
    dateOverride,
    nextEarningsDate = null,
    sectorRrgQuadrant = null,
    sectorRankDelta = null,
    sectorRegime = null,
    sectorRotationScore = null,
    sectorBreadthPct = null,
    sectorAvgChangePct = null,
    sectorRankCurrent = null,
  } = params;

  if (ema21 <= 0 || !Number.isFinite(ema21)) return null;

  const isBullishSector = sectorRrgQuadrant
    ? sectorRrgQuadrant === 'LEADING' || sectorRrgQuadrant === 'IMPROVING'
    : sectorRegime === 'LEADING' || sectorRegime === 'IMPROVING';

  const sessionInfo = getIndianMarketSessionInfo(dateOverride ?? new Date());
  const isOpeningNoiseActive = sessionInfo.isOpen && sessionInfo.elapsedMinutes < 30;

  let upcomingResultDate: string | null = null;
  let upcomingResultDays: number | null = null;
  let isEarningsTrapRisk = false;
  if (typeof nextEarningsDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nextEarningsDate.trim())) {
    const cleanDate = nextEarningsDate.trim();
    const targetMs = Date.parse(`${cleanDate}T00:00:00Z`);
    const refMs = Date.parse(`${sessionInfo.sessionDateIst}T00:00:00Z`);
    if (Number.isFinite(targetMs) && Number.isFinite(refMs)) {
      const diffDays = Math.round((targetMs - refMs) / 86_400_000);
      if (diffDays >= 0) {
        upcomingResultDate = cleanDate;
        upcomingResultDays = diffDays;
        isEarningsTrapRisk = diffDays <= 5;
      }
    }
  }

  // A live cross/retest must come from an actual, fresh candle, not synthetic
  // OHLC assembled from the last EOD close. A valid closing snapshot is still
  // usable after the session ends, but not as a live quote during an open session.
  const positive = (value: number | null | undefined): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (!quote || quote.available !== true || quote.isStale !== false ||
      quote.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase() ||
      (isLiveMarket && (quote.isLive !== true || quote.isMarketClosed === true)) ||
      !positive(quote.livePrice) || !positive(quote.dayOpen) ||
      !positive(quote.dayHigh) || !positive(quote.dayLow) ||
      quote.dayHigh < Math.max(quote.dayOpen, quote.livePrice, quote.dayLow) ||
      quote.dayLow > Math.min(quote.dayOpen, quote.livePrice)) {
    return null;
  }
  const available = true;
  const livePrice = quote.livePrice;
  const dayOpen = quote.dayOpen;
  const dayHigh = quote.dayHigh;
  const dayLow = quote.dayLow;
  const volume = typeof quote.volume === 'number' && Number.isFinite(quote.volume) && quote.volume >= 0
    ? quote.volume : null;
  const changePct = available && typeof quote?.changePct === 'number' ? quote.changePct : 0;
  const marketTimeIst = quote?.marketTimeIst || '';
  const isStale = Boolean(quote?.isStale);
  const isMarketClosed = Boolean(quote?.isMarketClosed);

  const candlePattern = classifyLiveCandlePattern({
    open: dayOpen,
    high: dayHigh,
    low: dayLow,
    close: livePrice,
  });

  const distFromEma21Pct = round2(((livePrice - ema21) / ema21) * 100);
  const distFromEma44Pct =
    ema44 && ema44 > 0 ? round2(((livePrice - ema44) / ema44) * 100) : null;

  // 1. Live Price Cross 21 EMA:
  // - Previous close was below or at 21 EMA, today's live candle trades above 21 EMA
  // 1. Live Price Cross 21 EMA (Breakout cross):
  // Strictly requires stock was at/below 21 EMA previously, and today's live candle broke out above 21 EMA
  const livePriceCrossEma21 = prevClose <= ema21 && livePrice > ema21;

  // 2. Live Price Cross 44 EMA:
  const livePriceCrossEma44 =
    Boolean(ema44 && ema44 > 0) &&
    prevClose <= (ema44 as number) &&
    livePrice > (ema44 as number);

  // 3. Live 21 EMA Retest Bounce:
  // Stock was already above 21 EMA previously (prevClose >= ema21 * 0.98)
  // Today's candle low tested the 21 EMA support zone: dayLow <= ema21 * 1.015 and dayLow >= ema21 * 0.97
  // Price is bouncing and holding support: livePrice >= ema21 * 0.995 and livePrice > dayLow
  const tested21Zone = dayLow <= ema21 * 1.015 && dayLow >= ema21 * 0.97;
  const liveEma21RetestBounce =
    !livePriceCrossEma21 &&
    prevClose >= ema21 * 0.98 &&
    tested21Zone &&
    livePrice >= ema21 * 0.995 &&
    livePrice > dayLow;

  // 4. Live 44 EMA Retest Bounce:
  const tested44Zone =
    Boolean(ema44 && ema44 > 0) &&
    dayLow <= (ema44 as number) * 1.015 &&
    dayLow >= (ema44 as number) * 0.97;
  const liveEma44RetestBounce =
    Boolean(ema44 && ema44 > 0) &&
    !livePriceCrossEma44 &&
    prevClose >= (ema44 as number) * 0.98 &&
    tested44Zone &&
    livePrice >= (ema44 as number) * 0.995 &&
    livePrice > dayLow;

  // 5. In Calm Pullback Zone (-2.0% to +2.5% from 21 EMA, holding above 44 EMA)
  const isInPullbackZone =
    distFromEma21Pct >= -2.0 &&
    distFromEma21Pct <= 2.5 &&
    (!ema44 || livePrice >= ema44 * 0.98);

  // 6. Dual EMA (21 + 44) Confluence Check (within <= 2.2% gap during pullback/retest/cross)
  const emaConfluenceGapPct =
    ema44 && ema44 > 0 ? round2(Math.abs((ema21 - ema44) / ema44) * 100) : null;
  const isDualEmaConfluence =
    emaConfluenceGapPct !== null &&
    emaConfluenceGapPct <= 2.2 &&
    (liveEma21RetestBounce ||
      liveEma44RetestBounce ||
      livePriceCrossEma21 ||
      livePriceCrossEma44 ||
      isInPullbackZone);

  // Classify primary live trigger
  let primaryLiveTrigger: LiveEmaTriggerType;
  let liveSignalLabel: string;
  let liveSignalDescription: string;

  if (liveEma21RetestBounce) {
    primaryLiveTrigger = 'LIVE_21_EMA_RETEST_BOUNCE';
    liveSignalLabel = '🎯 Live 21 EMA Retest Bounce';
    liveSignalDescription = `Intraday candle tested 21 EMA (Low ₹${dayLow.toFixed(1)}) and bounced to ₹${livePrice.toFixed(1)} holding support with tight risk.`;
  } else if (liveEma44RetestBounce) {
    primaryLiveTrigger = 'LIVE_44_EMA_RETEST_BOUNCE';
    liveSignalLabel = '🎯 Live 44 EMA Retest Bounce';
    liveSignalDescription = `Intraday candle tested 44 EMA (Low ₹${dayLow.toFixed(1)}) and bounced to ₹${livePrice.toFixed(1)} holding primary trendline.`;
  } else if (livePriceCrossEma21) {
    primaryLiveTrigger = 'LIVE_21_EMA_CROSS';
    liveSignalLabel = '⚡ Live 21 EMA Cross Above';
    liveSignalDescription = `Intraday price broke out strictly above 21 EMA (₹${ema21.toFixed(1)}) reaching ₹${livePrice.toFixed(1)}.`;
  } else if (livePriceCrossEma44) {
    primaryLiveTrigger = 'LIVE_44_EMA_CROSS';
    liveSignalLabel = '⚡ Live 44 EMA Cross Above';
    liveSignalDescription = `Intraday price broke out strictly above 44 EMA (₹${(ema44 ?? 0).toFixed(1)}) reaching ₹${livePrice.toFixed(1)}.`;
  } else if (isInPullbackZone) {
    primaryLiveTrigger = 'LIVE_IN_PULLBACK_ZONE';
    liveSignalLabel = '🛡️ In Optimal Pullback Zone';
    liveSignalDescription = `Hovering ${distFromEma21Pct >= 0 ? '+' : ''}${distFromEma21Pct}% from 21 EMA (₹${ema21.toFixed(1)}). Watch for intraday retest confirmation.`;
  } else {
    primaryLiveTrigger = 'HOLDING_ABOVE_EMA';
    liveSignalLabel = '🟢 Holding Above 21/44 EMA';
    liveSignalDescription = `Trading +${distFromEma21Pct}% above 21 EMA. Uptrend intact.`;
  }

  if (isDualEmaConfluence) {
    liveSignalDescription = `[Dual 21+44 EMA Confluence (${emaConfluenceGapPct}% gap)] ${liveSignalDescription}`;
  }

  // Calculate Low Stop Loss & Risk/Reward
  // User Rule: "kam Stop loss ke sath entry lenge aur pullback confirm huvato wahase mai entry lunga"
  let stopLoss: number;
  if (isDualEmaConfluence && ema44 && ema44 > 0) {
    const confluenceFloor = Math.min(ema21, ema44);
    stopLoss = round2(Math.max(dayLow * 0.995, confluenceFloor * 0.99));
  } else if (primaryLiveTrigger === 'LIVE_21_EMA_RETEST_BOUNCE' || primaryLiveTrigger === 'LIVE_IN_PULLBACK_ZONE') {
    // Tight SL just below day's low or EMA support
    stopLoss = round2(Math.max(dayLow * 0.995, ema21 * 0.99));
  } else if (primaryLiveTrigger === 'LIVE_44_EMA_RETEST_BOUNCE') {
    stopLoss = round2(Math.max(dayLow * 0.995, (ema44 ?? ema21) * 0.99));
  } else if (primaryLiveTrigger === 'LIVE_21_EMA_CROSS') {
    stopLoss = round2(Math.max(dayLow * 0.995, ema21 * 0.99));
  } else {
    stopLoss = round2(Math.max(dayLow * 0.99, livePrice * 0.98));
  }

  const suggestedEntry = livePrice;
  const riskAmount = Math.max(0.05, suggestedEntry - stopLoss);
  const suggestedRiskPct = round2((riskAmount / suggestedEntry) * 100);
  const suggestedTarget1 = round2(suggestedEntry + riskAmount * 2.0);
  const suggestedTarget2 = round2(suggestedEntry + riskAmount * 3.5);
  const rewardRiskRatio = round2((suggestedTarget1 - suggestedEntry) / riskAmount);

  // --- LIVE RVOL VOLUME CONFIRMATION & 6-POINT ANTI-FAKE-TRAP VERIFICATION ---
  const now = dateOverride ?? new Date();
  let paceTime = radarQuoteTime(quote, symbol, now);
  if (!isLiveMarket && quote.isMarketClosed) {
    const freshness = evaluateQuoteFreshness({ ...quote, marketTimeUnixSec: quote.marketTimestampSec, now });
    const observed = freshness.quoteTimestampIso ? new Date(freshness.quoteTimestampIso) : null;
    // A partial-session snapshot must not become a full-day total after the market closes.
    if (observed && !freshness.isStale && freshness.quoteDateIst === quote.marketDateIst &&
        getIndianMarketSessionInfo(observed).timeIst >= '15:30') paceTime = observed;
  }
  const liveVolumePace = computeTimeAdjustedVolumePace({
    liveVolume: paceTime ? volume : null,
    avg20dVolume,
    dateOverride: paceTime ?? now,
  });

  const candleRange = dayHigh - dayLow;
  const liveClv =
    candleRange > 0.01 ? round2(Math.max(0, Math.min(1, (livePrice - dayLow) / candleRange))) : null;

  const effectiveRvol = liveVolumePace.projectedRvol;
  const isCrossTrigger =
    primaryLiveTrigger === 'LIVE_21_EMA_CROSS' || primaryLiveTrigger === 'LIVE_44_EMA_CROSS';
  const isRetestOrPullbackTrigger =
    primaryLiveTrigger === 'LIVE_21_EMA_RETEST_BOUNCE' ||
    primaryLiveTrigger === 'LIVE_44_EMA_RETEST_BOUNCE' ||
    primaryLiveTrigger === 'LIVE_IN_PULLBACK_ZONE';
  const targetEma =
    primaryLiveTrigger === 'LIVE_44_EMA_RETEST_BOUNCE' || primaryLiveTrigger === 'LIVE_44_EMA_CROSS'
      ? (ema44 ?? ema21)
      : ema21;

  // Check 1: RVOL Confirmation (Distinguishes Breakout RVOL vs Retest Bounce RVOL vs Distribution Trap)
  let rvolConfirmationStatus: LiveEmaCandleSignal['rvolConfirmationStatus'] = 'WAIT_VOLUME';
  let rvolConfirmationLabel = '⚪ Wait for Volume Confirmation';
  let rvolConfirmPass = false;

  if (effectiveRvol !== null) {
    if (isCrossTrigger) {
      if (effectiveRvol >= 1.2) {
        rvolConfirmationStatus = 'CONFIRMED_DEMAND';
        rvolConfirmationLabel = `🔥 Breakout Volume Confirmed (${effectiveRvol}x RVOL)`;
        rvolConfirmPass = true;
      } else if (effectiveRvol >= 0.85) {
        rvolConfirmationStatus = 'WAIT_VOLUME';
        rvolConfirmationLabel = `⏳ Moderate Cross Volume (${effectiveRvol}x RVOL — want ≥1.2x)`;
        rvolConfirmPass = false;
      } else {
        rvolConfirmationStatus = 'LOW_VOL_TRAP';
        rvolConfirmationLabel = `⚠️ Low-Volume Fake Cross Trap (${effectiveRvol}x RVOL)`;
        rvolConfirmPass = false;
      }
    } else if (isRetestOrPullbackTrigger) {
      const isWeakClose = (liveClv !== null && liveClv < 0.45) || (livePrice < dayOpen && candlePattern !== 'BULLISH_WICK_HAMMER');
      if (effectiveRvol >= 1.4 && isWeakClose) {
        rvolConfirmationStatus = 'DISTRIBUTION_TRAP';
        rvolConfirmationLabel = `🚨 Distribution / Selling Dump (${effectiveRvol}x RVOL on weak candle)`;
        rvolConfirmPass = false;
      } else if (effectiveRvol >= 1.15 && !isWeakClose) {
        rvolConfirmationStatus = 'CONFIRMED_DEMAND';
        rvolConfirmationLabel = `🔥 Retest Demand Bounce (${effectiveRvol}x RVOL)`;
        rvolConfirmPass = true;
      } else if (effectiveRvol >= 0.7 && effectiveRvol <= 1.35) {
        rvolConfirmationStatus = 'CONTROLLED_RETEST';
        rvolConfirmationLabel = `🛡️ Controlled Calm Retest (${effectiveRvol}x RVOL — no panic selling)`;
        rvolConfirmPass = true;
      } else if (effectiveRvol < 0.7) {
        rvolConfirmationStatus = 'WAIT_VOLUME';
        rvolConfirmationLabel = `⏳ Thin Volume (${effectiveRvol}x RVOL — wait for bounce demand)`;
        rvolConfirmPass = false;
      } else {
        // High RVOL >= 1.35 with solid close
        rvolConfirmationStatus = 'CONFIRMED_DEMAND';
        rvolConfirmationLabel = `🔥 Heavy Absorption Bounce (${effectiveRvol}x RVOL)`;
        rvolConfirmPass = true;
      }
    } else {
      rvolConfirmationStatus = effectiveRvol >= 0.9 ? 'CONFIRMED_DEMAND' : 'WAIT_VOLUME';
      rvolConfirmationLabel =
        effectiveRvol >= 0.9
          ? `🟢 Healthy Volume (${effectiveRvol}x RVOL)`
          : `⚪ Quiet Volume (${effectiveRvol}x RVOL)`;
      rvolConfirmPass = effectiveRvol >= 0.9;
    }
  }

  // Check 2: Candle Close Strength (CLV >= 0.50 & Not Bearish Upper-Wick Rejection)
  const clvPass =
    candlePattern !== 'BEARISH_REJECTION' && (liveClv === null || liveClv >= 0.5);
  const clvDetail =
    liveClv !== null
      ? `CLV ${Math.round(liveClv * 100)}% (${clvPass ? 'Close in upper half — buyers in control' : 'Weak close / upper-wick trap'})`
      : 'Range too tight for CLV';

  // Check 3: Intraday Hold & Support Defence (No Gap-Up Fade / Falling Knife)
  const isHammerOrGreen = livePrice >= dayOpen || candlePattern === 'BULLISH_WICK_HAMMER';
  const holdingTargetEma = livePrice >= targetEma * 0.996;
  const greenHoldPass = isHammerOrGreen && holdingTargetEma;
  const greenHoldDetail = greenHoldPass
    ? `CMP ₹${livePrice.toFixed(1)} holding above EMA support & ${candlePattern === 'BULLISH_WICK_HAMMER' ? 'bullish lower wick' : 'intraday open'}`
    : !holdingTargetEma
      ? `Price slipping below EMA ₹${targetEma.toFixed(1)}`
      : `Trading below open ₹${dayOpen.toFixed(1)} (fade risk)`;

  // Check 4: EMA Uptrend Alignment & No Deep Slice-Through (>3.5% below EMA)
  const noDeepSlice = dayLow >= targetEma * 0.965;
  const alignedTrend =
    primaryLiveTrigger === 'LIVE_44_EMA_CROSS' || primaryLiveTrigger === 'LIVE_44_EMA_RETEST_BOUNCE'
      ? true
      : ema44 === null || ema21 >= ema44 * 0.985;
  const structurePass = noDeepSlice && alignedTrend;
  const structureDetail = structurePass
    ? 'Clean EMA support respect (no deep >3.5% undercut)'
    : !noDeepSlice
      ? `Deep undercut Low ₹${dayLow.toFixed(1)} (>3.5% below EMA)`
      : '21 EMA lagging below 44 EMA';

  // Check 5: EOD Institutional Delivery / Accumulation Footprint
  const hasDeliveryAB = deliveryCategory ? isDeliveryABCategory(deliveryCategory) : false;
  const deliveryPass =
    hasDeliveryAB ||
    (delivPer !== null && delivPer >= 50) ||
    (delivQtyRatio !== null && delivQtyRatio >= 1.1) ||
    (upDownVolRatio10d !== null && upDownVolRatio10d >= 1.1);
  const deliveryDetail = hasDeliveryAB
    ? `Delivery ${deliveryCategory} verified (${delivPer !== null ? `${delivPer.toFixed(0)}%` : 'High'})`
    : delivPer !== null
      ? `EOD Delivery ${delivPer.toFixed(0)}%${upDownVolRatio10d ? ` · Up/Down Vol ${upDownVolRatio10d.toFixed(1)}x` : ''}`
      : 'Awaiting delivery footprint';

  // Check 6: Tight Stop-Loss & No-Chase Proximity
  const noChasePass = distFromEma21Pct !== null && distFromEma21Pct <= 4.5 && suggestedRiskPct <= 4.0;
  const noChaseDetail = noChasePass
    ? `Tight SL ${suggestedRiskPct}% risk (${distFromEma21Pct >= 0 ? '+' : ''}${distFromEma21Pct}% vs 21 EMA)`
    : distFromEma21Pct !== null
      ? `Extended (${distFromEma21Pct}% vs 21 EMA / ${suggestedRiskPct}% SL risk)`
      : `Extended (N/A vs 21 EMA / ${suggestedRiskPct}% SL risk)`;

  const antiTrapChecks = [
    {
      id: 'RVOL_CONFIRM',
      label: isCrossTrigger ? 'Breakout RVOL Expansion' : 'Retest RVOL Confirmation',
      passed: rvolConfirmPass,
      detail: rvolConfirmationLabel,
    },
    {
      id: 'CANDLE_CLV',
      label: 'Candle Close Strength (CLV ≥ 50%)',
      passed: clvPass,
      detail: clvDetail,
    },
    {
      id: 'OPEN_HOLD',
      label: 'Intraday Support & Open Hold',
      passed: greenHoldPass,
      detail: greenHoldDetail,
    },
    {
      id: 'EMA_STRUCTURE',
      label: 'Clean EMA Hold (No Deep Slice)',
      passed: structurePass,
      detail: structureDetail,
    },
    {
      id: 'INST_DELIVERY',
      label: 'EOD Delivery Accumulation',
      passed: deliveryPass,
      detail: deliveryDetail,
    },
    {
      id: 'TIGHT_SL',
      label: 'Low Stop-Loss / No-Chase',
      passed: noChasePass,
      detail: noChaseDetail,
    },
  ];

  const antiTrapScore = antiTrapChecks.filter((c) => c.passed).length;
  const antiTrapMaxScore = antiTrapChecks.length;

  const trapWarnings: string[] = [];
  if (rvolConfirmationStatus === 'LOW_VOL_TRAP') {
    trapWarnings.push(`Low Volume Fake Breakout (${effectiveRvol}x RVOL < 0.85x)`);
  }
  if (rvolConfirmationStatus === 'DISTRIBUTION_TRAP') {
    trapWarnings.push(`Heavy Selling Distribution on Retest (${effectiveRvol}x RVOL)`);
  }
  if (candlePattern === 'BEARISH_REJECTION' || (liveClv !== null && liveClv < 0.42)) {
    trapWarnings.push(
      `Upper-Wick Bull Trap (CLV ${liveClv !== null ? `${Math.round(liveClv * 100)}%` : 'UNAVAILABLE'})`
    );
  }
  if (!noDeepSlice) {
    trapWarnings.push('Deep Support Breakdown (>3.5% below EMA)');
  }
  if (!greenHoldPass && livePrice < dayOpen) {
    trapWarnings.push('Intraday Fade Below Open');
  }
  if (isEarningsTrapRisk) {
    trapWarnings.push(
      `Earnings Result in ${upcomingResultDays === 0 ? 'TODAY' : `${upcomingResultDays}d`} (${upcomingResultDate}) — Event Gap Risk`
    );
  }
  if (isOpeningNoiseActive) {
    trapWarnings.push('Opening Noise (<09:45 IST) — Wait for 1st 30m candle stability');
  }

  const hasCriticalTrap =
    rvolConfirmationStatus === 'LOW_VOL_TRAP' ||
    rvolConfirmationStatus === 'DISTRIBUTION_TRAP' ||
    candlePattern === 'BEARISH_REJECTION' ||
    (liveClv !== null && liveClv < 0.4) ||
    !noDeepSlice ||
    isEarningsTrapRisk;

  let antiTrapVerdict: LiveEmaCandleSignal['antiTrapVerdict'];
  let antiTrapSummary: string;

  if (hasCriticalTrap || antiTrapScore <= 2) {
    antiTrapVerdict = 'HIGH_TRAP_RISK';
    antiTrapSummary =
      trapWarnings[0] || `Failed critical trap guards (${antiTrapScore}/${antiTrapMaxScore}) — avoid premature entry`;
  } else if (isOpeningNoiseActive) {
    antiTrapVerdict = 'WATCH_CONFIRMATION';
    antiTrapSummary = `Opening Noise Guard (09:15–09:45 IST): ${antiTrapScore}/${antiTrapMaxScore} checks passed — wait till 09:45 IST for premature volatility to settle`;
  } else if (antiTrapScore >= 5 && rvolConfirmPass && clvPass) {
    antiTrapVerdict = 'VERIFIED_SAFE';
    antiTrapSummary = `All trap guards cleared (${antiTrapScore}/${antiTrapMaxScore}) — genuine institutional support & RVOL confirmed`;
  } else {
    antiTrapVerdict = 'WATCH_CONFIRMATION';
    antiTrapSummary = `Partial confirmation (${antiTrapScore}/${antiTrapMaxScore}) — wait for stronger RVOL or candle hold before entry`;
  }

  return {
    symbol,
    companyName,
    sector,
    series,
    marketCapCategory,
    fundamentalStatus,
    isDebtFree,
    operatingCashFlowInr,
    avgTurnover20DCr,
    delivPer,
    eodClose,
    prevClose,
    ema21,
    ema44,
    liveQuote: {
      available,
      livePrice: available ? livePrice : null,
      dayOpen: available ? dayOpen : null,
      dayHigh: available ? dayHigh : null,
      dayLow: available ? dayLow : null,
      volume,
      changePct,
      marketTimeIst,
      isLive: Boolean(quote?.isLive),
      isStale,
      isMarketClosed,
      source: quote?.source || 'Yahoo Finance',
    },
    distFromEma21Pct,
    distFromEma44Pct,
    livePriceCrossEma21,
    livePriceCrossEma44,
    liveEma21RetestBounce,
    liveEma44RetestBounce,
    isInPullbackZone,
    primaryLiveTrigger,
    liveSignalLabel,
    liveSignalDescription,
    candlePattern,
    suggestedEntry,
    suggestedStopLoss: stopLoss,
    suggestedRiskPct,
    suggestedTarget1,
    suggestedTarget2,
    rewardRiskRatio,
    isLiveMarketActive: isLiveMarket,
    avg20dVolume,
    eodRvol,
    liveVolumePace,
    liveClv,
    rvolConfirmationStatus,
    rvolConfirmationLabel,
    antiTrapScore,
    antiTrapMaxScore,
    antiTrapVerdict,
    antiTrapSummary,
    trapWarnings,
    antiTrapChecks,
    isDualEmaConfluence,
    emaConfluenceGapPct,
    sectorRrgQuadrant,
    sectorRankDelta,
    sectorRegime,
    sectorRotationScore,
    sectorBreadthPct,
    sectorAvgChangePct,
    sectorRankCurrent,
    isBullishSector,
    upcomingResultDate,
    upcomingResultDays,
    isEarningsTrapRisk,
    isOpeningNoiseActive,
  };
}

const FAST_QUOTE_TTL_MS = 25_000;
const FAST_SCAN_TTL_MS = 25_000;
const fastQuoteCache = new Map<string, { fetchedAt: number; quote: LiveStockQuote }>();
const cachedLiveScans = new Map<string, { fetchedAt: number; response: LiveEmaScannerResponse }>();

const YAHOO_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

function formatIstFromSec(unixSec: number | undefined): string {
  if (!unixSec || !Number.isFinite(unixSec) || unixSec <= 0) return '';
  const d = new Date((unixSec + 19800) * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' IST';
}

async function fetchFastNsQuote(symbol: string, forceRefresh = false): Promise<LiveStockQuote | null> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return null;

  const cached = fastQuoteCache.get(sym);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < FAST_QUOTE_TTL_MS) {
    return applyLiveQuoteFreshness(cached.quote);
  }

  const ticker = `${sym}.NS`;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      ticker
    )}?range=1d&interval=5m`;
    const res = await fetch(url, {
      headers: { 'User-Agent': YAHOO_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;

    const parsed = await parseJsonResponseSafe<{
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            regularMarketOpen?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            regularMarketDayHigh?: number;
            regularMarketDayLow?: number;
            regularMarketVolume?: number;
            regularMarketTime?: number;
            marketState?: string;
          };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
            }>;
          };
        }>;
      };
    }>(res, 'Yahoo Fast Live Quote API');

    const result0 = parsed.ok ? parsed.data?.chart?.result?.[0] : undefined;
    const meta = result0?.meta;
    const price = meta?.regularMarketPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      return null;
    }

    const prev =
      typeof meta?.previousClose === 'number' && meta.previousClose > 0
        ? meta.previousClose
        : typeof meta?.chartPreviousClose === 'number' && meta.chartPreviousClose > 0
          ? meta.chartPreviousClose
          : null;
    const changePct = prev !== null ? Number((((price - prev) / prev) * 100).toFixed(2)) : null;

    const marketTimeSec =
      typeof meta?.regularMarketTime === 'number' &&
      Number.isFinite(meta.regularMarketTime) &&
      meta.regularMarketTime > 0
        ? meta.regularMarketTime
        : null;
    const lastUpdated =
      marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null;
    const marketTimeIst = formatIstFromSec(marketTimeSec ?? undefined);
    const marketState = String(meta?.marketState || '');

    const freshness = evaluateQuoteFreshness({
      lastUpdated,
      marketTimeUnixSec: marketTimeSec,
      marketTimeIst,
      marketState,
    });

    let dayOpen: number | null =
      typeof meta?.regularMarketOpen === 'number' &&
      Number.isFinite(meta.regularMarketOpen) &&
      meta.regularMarketOpen > 0
        ? Number(meta.regularMarketOpen.toFixed(2))
        : null;

    if (dayOpen === null && Array.isArray(result0?.indicators?.quote?.[0]?.open)) {
      const firstOpen = result0.indicators.quote[0].open.find(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
      );
      if (firstOpen) dayOpen = Number(firstOpen.toFixed(2));
    }

    const quote: LiveStockQuote = {
      available: true,
      symbol: sym,
      tickerUsed: ticker,
      livePrice: Number(price.toFixed(2)),
      prevClose: prev !== null ? Number(prev.toFixed(2)) : null,
      changePct,
      dayOpen,
      dayHigh:
        typeof meta?.regularMarketDayHigh === 'number' && Number.isFinite(meta.regularMarketDayHigh)
          ? Number(meta.regularMarketDayHigh.toFixed(2))
          : null,
      dayLow:
        typeof meta?.regularMarketDayLow === 'number' && Number.isFinite(meta.regularMarketDayLow)
          ? Number(meta.regularMarketDayLow.toFixed(2))
          : null,
      volume:
        typeof meta?.regularMarketVolume === 'number' && Number.isFinite(meta.regularMarketVolume)
          ? meta.regularMarketVolume
          : null,
      marketTimeIst,
      marketState,
      lastUpdated,
      marketTimestampSec: marketTimeSec,
      marketDateIst: freshness.quoteDateIst,
      systemDateIst: freshness.systemDateIst,
      isLive: freshness.isLive,
      isStale: freshness.isStale,
      isMarketClosed: freshness.isMarketClosed,
      quoteAgeMinutes: freshness.quoteAgeMinutes,
      staleReason: freshness.reason,
      source: `Yahoo Finance (${ticker})`,
      note: 'Live / Intraday Candle Reference Quote',
    };

    fastQuoteCache.set(sym, { fetchedAt: Date.now(), quote });
    return quote;
  } catch {
    return null;
  }
}

async function fetchBatchFastNsQuotes(
  symbols: string[],
  forceRefresh = false
): Promise<Record<string, LiveStockQuote>> {
  const cleaned = Array.from(new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)));
  const out: Record<string, LiveStockQuote> = {};
  for (let i = 0; i < cleaned.length; i += 15) {
    const chunk = cleaned.slice(i, i + 15);
    const results = await Promise.allSettled(
      chunk.map((sym) => fetchFastNsQuote(sym, forceRefresh))
    );
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled' && res.value) {
        out[chunk[idx]] = res.value;
      }
    });
  }
  return out;
}

function isSectorLeading(meta: { regime: SectorSentimentItem['regime']; rrgQuadrant: RrgQuadrant | null } | undefined): boolean {
  if (!meta) return false;
  if (meta.rrgQuadrant) return meta.rrgQuadrant === 'LEADING';
  return meta.regime === 'LEADING';
}

function isSectorBullish(meta: { regime: SectorSentimentItem['regime']; rrgQuadrant: RrgQuadrant | null } | undefined): boolean {
  if (!meta) return false;
  if (meta.rrgQuadrant) {
    return meta.rrgQuadrant === 'LEADING' || meta.rrgQuadrant === 'IMPROVING';
  }
  return meta.regime === 'LEADING' || meta.regime === 'IMPROVING';
}

export async function scanLiveSwingRadarEmaSignals(params: {
  marketSessionDates: readonly string[];
  historyForSymbol: (symbol: string) => readonly DailyBhavRow[];
  screenerRows: ReadonlyArray<ScreenerRow>;
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  sectorSentiment?: ReadonlyArray<SectorSentimentItem>;
  trackedSymbols?: string[];
  sectorFilterMode?: LiveSectorFilterMode;
  sectorName?: string | null;
  forceRefresh?: boolean;
  maxCandidates?: number;
}): Promise<LiveEmaScannerResponse> {
  const {
    screenerRows,
    fundamentalsBySymbol,
    sectorSentiment = [],
    trackedSymbols = [],
    sectorFilterMode = 'ALL',
    sectorName = null,
    forceRefresh = false,
    maxCandidates = 30,
  } = params;

  const normalizedSectorName = sectorName && sectorName.trim() ? sectorName.trim() : null;
  const normalizedSectorUpper = normalizedSectorName ? normalizedSectorName.toUpperCase() : null;

  const now = new Date();
  const sessionInfo = getIndianMarketSessionInfo(now);
  const todayIso = sessionInfo.sessionDateIst;
  const isOpeningNoiseWindow = sessionInfo.isOpen && sessionInfo.elapsedMinutes < 30;
  const openingNoiseWarning = isOpeningNoiseWindow
    ? `Opening Noise Guard Active (${sessionInfo.timeIst} IST · 09:15–09:45 window) — First 30-min whipsaws filtered; VERIFIED_SAFE entries pause until 09:45 IST.`
    : null;

  const trackedSorted = Array.from(
    new Set(trackedSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
  ).sort();
  const cacheKey = `${todayIso}:${isOpeningNoiseWindow ? 'OPEN_NOISE' : 'STD'}:${sectorFilterMode}:${normalizedSectorUpper ?? 'ANY'}:${sectorSentiment.length}:${maxCandidates}:${trackedSorted.join(',')}`;

  const cachedEntry = cachedLiveScans.get(cacheKey);
  if (!forceRefresh && cachedEntry && Date.now() - cachedEntry.fetchedAt < FAST_SCAN_TTL_MS) {
    return cachedEntry.response;
  }

  const sectorMetaByKey = new Map<
    string,
    {
      sector: string;
      regime: SectorSentimentItem['regime'];
      rrgQuadrant: RrgQuadrant | null;
      rotationScore: number;
      breadthPct: number;
      avgChangePct: number;
      rankCurrent: number | null;
      rankDelta: number | null;
    }
  >();
  for (const s of sectorSentiment) {
    if (!s.sector) continue;
    sectorMetaByKey.set(s.sector.trim().toUpperCase(), {
      sector: s.sector,
      regime: s.regime,
      rrgQuadrant: s.rrgQuadrant ?? null,
      rotationScore: s.rotationScore,
      breadthPct: s.breadthPct,
      avgChangePct: s.avgChangePct,
      rankCurrent: s.rankCurrent ?? null,
      rankDelta: s.rankDelta ?? null,
    });
  }

  // 1. Select Liquid Swing Universe (Zero Junk)
  const liquidRows = selectLiquidSwingUniverse(screenerRows, {
    minAvgTurnoverCr: 5,
    minClosePrice: 20,
  });

  const trackedSet = new Set(trackedSorted);

  // 2. Filter strictly for Strong Fundamentals (Zero-Junk)
  const allQualifyingCandidates: Array<{
    row: ScreenerRow;
    fund: FundamentalProfile | undefined;
    gate: ReturnType<typeof evaluateStrongFundamentalGate>;
    minEmaDistAbs: number;
    isTracked: boolean;
    hasEodSignal: boolean;
    sectorMeta:
      | {
          sector: string;
          regime: SectorSentimentItem['regime'];
          rrgQuadrant: RrgQuadrant | null;
          rotationScore: number;
          breadthPct: number;
          avgChangePct: number;
          rankCurrent: number | null;
          rankDelta: number | null;
        }
      | undefined;
    isLeading: boolean;
    isBullish: boolean;
  }> = [];

  const bullishCandidateCounts = new Map<string, number>();

  for (const row of liquidRows) {
    const sym = row.symbol.trim().toUpperCase();
    const fund = fundamentalsBySymbol.get(sym);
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

    if (gate.status !== 'STRONG_PASS') continue;

    // Must have EMA 21 calculated
    if (typeof row.ema21 !== 'number' || !Number.isFinite(row.ema21) || row.ema21 <= 0) continue;

    const dist21 = ((row.closePrice - row.ema21) / row.ema21) * 100;
    const dist44 =
      typeof row.ema44 === 'number' && Number.isFinite(row.ema44) && row.ema44 > 0
        ? ((row.closePrice - row.ema44) / row.ema44) * 100
        : null;

    const isCloseToEma21 = dist21 >= -6.0 && dist21 <= 8.0;
    const isCloseToEma44 = dist44 !== null && dist44 >= -5.0 && dist44 <= 7.0;
    const hasEodSignal = Boolean(
      row.priceCrossEma21 ||
        row.priceCrossEma44 ||
        row.ema21RetestBounce ||
        row.ema44RetestBounce ||
        row.uTurnStatus === 'CONFIRMED_SUPPORT'
    );
    const isTracked = trackedSet.has(sym);

    if (isTracked || hasEodSignal || isCloseToEma21 || isCloseToEma44) {
      const sectorKey = (row.providerSector || 'General').trim().toUpperCase();
      const sectorMeta = sectorMetaByKey.get(sectorKey);
      const isLeading = isSectorLeading(sectorMeta);
      const isBullish = isSectorBullish(sectorMeta);

      if (isBullish && sectorMeta) {
        bullishCandidateCounts.set(sectorKey, (bullishCandidateCounts.get(sectorKey) ?? 0) + 1);
      }

      const minEmaDistAbs =
        dist44 !== null ? Math.min(Math.abs(dist21), Math.abs(dist44)) : Math.abs(dist21);
      allQualifyingCandidates.push({
        row,
        fund,
        gate,
        minEmaDistAbs,
        isTracked,
        hasEodSignal,
        sectorMeta,
        isLeading,
        isBullish,
      });
    }
  }

  // Build sorted summary of current Bullish / Leading sectors that have Zero-Junk EMA setups
  const bullishSectors: LiveBullishSectorSummary[] = Array.from(sectorMetaByKey.entries())
    .filter(([, meta]) => isSectorBullish(meta))
    .map(([key, meta]) => ({
      sector: meta.sector,
      regime: meta.regime,
      rrgQuadrant: meta.rrgQuadrant,
      rotationScore: meta.rotationScore,
      breadthPct: meta.breadthPct,
      avgChangePct: meta.avgChangePct,
      rankCurrent: meta.rankCurrent,
      rankDelta: meta.rankDelta,
      candidateCount: bullishCandidateCounts.get(key) ?? 0,
    }))
    .filter((item) => item.candidateCount > 0)
    .sort((a, b) => {
      const aLead = a.rrgQuadrant === 'LEADING' || a.regime === 'LEADING' ? 1 : 0;
      const bLead = b.rrgQuadrant === 'LEADING' || b.regime === 'LEADING' ? 1 : 0;
      if (bLead !== aLead) return bLead - aLead;
      if (b.rotationScore !== a.rotationScore) return b.rotationScore - a.rotationScore;
      return b.candidateCount - a.candidateCount;
    });

  // Apply Leading / Bullish Sector Filter BEFORE slicing to maxCandidates (so all 30 live quote slots serve bullish sectors!)
  let candidates = allQualifyingCandidates;
  if (normalizedSectorUpper) {
    candidates = allQualifyingCandidates.filter(
      (c) => (c.row.providerSector || 'General').trim().toUpperCase() === normalizedSectorUpper
    );
  } else if (sectorMetaByKey.size > 0) {
    if (sectorFilterMode === 'LEADING_ONLY') {
      const leadingOnly = allQualifyingCandidates.filter((c) => c.isLeading);
      if (leadingOnly.length > 0) candidates = leadingOnly;
    } else if (sectorFilterMode === 'BULLISH_ONLY') {
      const bullishOnly = allQualifyingCandidates.filter((c) => c.isBullish);
      if (bullishOnly.length > 0) candidates = bullishOnly;
    }
  }

  // Prioritize tracked symbols, Leading/Bullish sectors, EOD EMA signals, then closest proximity to EMA 21 or EMA 44
  candidates.sort((a, b) => {
    if (a.isTracked !== b.isTracked) return a.isTracked ? -1 : 1;
    if (a.isLeading !== b.isLeading) return a.isLeading ? -1 : 1;
    if (a.isBullish !== b.isBullish) return a.isBullish ? -1 : 1;
    if (a.hasEodSignal !== b.hasEodSignal) return a.hasEodSignal ? -1 : 1;
    const scoreA = a.sectorMeta?.rotationScore ?? null;
    const scoreB = b.sectorMeta?.rotationScore ?? null;
    if (scoreA !== scoreB) {
      if (scoreA === null) return 1;
      if (scoreB === null) return -1;
      return scoreB - scoreA;
    }
    return a.minEmaDistAbs - b.minEmaDistAbs;
  });

  const selectedCandidates = candidates.slice(0, maxCandidates);
  const symbolsToQuote = selectedCandidates.map((c) => c.row.symbol);

  // 3. Fetch Live Quotes quickly in parallel chunks
  const liveQuotes = await fetchBatchFastNsQuotes(symbolsToQuote, forceRefresh);

  // 4. Evaluate each candidate's live candle
  const evaluatedSignals: LiveEmaCandleSignal[] = [];

  for (const { row, fund, gate, sectorMeta } of selectedCandidates) {
    const sym = row.symbol.trim().toUpperCase();
    const quote = liveQuotes[sym] || null;
    const resolvedOcf = fund ? getMetricOrSecondary(fund, 'operatingCashFlowInr') : null;
    const sectorLabel = row.providerSector || 'General';

    const signal = evaluateLiveCandleEmaSignal({
      symbol: sym,
      companyName: row.companyName || sym,
      sector: sectorLabel,
      series: row.series,
      marketCapCategory: row.marketCapCategory,
      fundamentalStatus: gate.status,
      isDebtFree: gate.isDebtFree,
      operatingCashFlowInr: resolvedOcf,
      avgTurnover20DCr: row.avgTurnover20DCr,
      delivPer: row.delivPer,
      deliveryCategory: row.deliveryCategory,
      delivQtyRatio: row.delivQtyRatio,
      upDownVolRatio10d: row.upDownVolRatio10d,
      avg20dVolume: quote?.marketDateIst
        ? radarVolumeBaseline(params.historyForSymbol(sym), row.series,
            priorEmaVolumeWindow(params.marketSessionDates, quote.marketDateIst))
        : null,
      eodRvol: row.rvol,
      eodClose: row.closePrice,
      prevClose: row.prevClose ?? row.closePrice,
      ema21: row.ema21 as number,
      ema44: row.ema44 ?? null,
      quote,
      isLiveMarket: sessionInfo.isOpen,
      dateOverride: now,
      nextEarningsDate: row.nextEarningsDate || fund?.nextEarningsDate || null,
      sectorRrgQuadrant: sectorMeta?.rrgQuadrant ?? null,
      sectorRankDelta: sectorMeta?.rankDelta ?? null,
      sectorRegime: sectorMeta?.regime ?? null,
      sectorRotationScore: sectorMeta?.rotationScore ?? null,
      sectorBreadthPct: sectorMeta?.breadthPct ?? null,
      sectorAvgChangePct: sectorMeta?.avgChangePct ?? null,
      sectorRankCurrent: sectorMeta?.rankCurrent ?? null,
    });

    if (signal) {
      evaluatedSignals.push(signal);
    }
  }

  // 5. Rank: Trap-Free Verified signals -> Leading/Bullish sectors -> Dual EMA Confluence -> active retest bounces
  evaluatedSignals.sort((a, b) => {
    const verdictRank = (v: LiveEmaCandleSignal['antiTrapVerdict']) =>
      v === 'VERIFIED_SAFE' ? 1 : v === 'WATCH_CONFIRMATION' ? 2 : 3;
    const vA = verdictRank(a.antiTrapVerdict);
    const vB = verdictRank(b.antiTrapVerdict);
    if (vA !== vB) return vA - vB;

    const sectorRank = (s: LiveEmaCandleSignal) => {
      if (s.sectorRrgQuadrant === 'LEADING' || s.sectorRegime === 'LEADING') return 1;
      if (s.sectorRrgQuadrant === 'IMPROVING' || s.sectorRegime === 'IMPROVING') return 2;
      if (s.sectorRegime === 'NEUTRAL' || s.sectorRrgQuadrant === 'WEAKENING') return 3;
      return 4;
    };
    const srA = sectorRank(a);
    const srB = sectorRank(b);
    if (srA !== srB) return srA - srB;

    if (a.isDualEmaConfluence !== b.isDualEmaConfluence) {
      return a.isDualEmaConfluence ? -1 : 1;
    }

    const priority = (s: LiveEmaCandleSignal) => {
      if (s.primaryLiveTrigger === 'LIVE_21_EMA_RETEST_BOUNCE') return 1;
      if (s.primaryLiveTrigger === 'LIVE_44_EMA_RETEST_BOUNCE') return 2;
      if (s.primaryLiveTrigger === 'LIVE_21_EMA_CROSS') return 3;
      if (s.primaryLiveTrigger === 'LIVE_44_EMA_CROSS') return 4;
      if (s.primaryLiveTrigger === 'LIVE_IN_PULLBACK_ZONE') return 5;
      return 6;
    };
    const pA = priority(a);
    const pB = priority(b);
    if (pA !== pB) return pA - pB;
    const rotA = a.sectorRotationScore ?? null;
    const rotB = b.sectorRotationScore ?? null;
    if (rotA !== rotB) {
      if (rotA === null) return 1;
      if (rotB === null) return -1;
      return rotB - rotA;
    }
    if (b.antiTrapScore !== a.antiTrapScore) return b.antiTrapScore - a.antiTrapScore;
    const distA = a.distFromEma21Pct ?? null;
    const distB = b.distFromEma21Pct ?? null;
    if (distA !== distB) {
      if (distA === null) return 1;
      if (distB === null) return -1;
      return Math.abs(distA) - Math.abs(distB);
    }
    return 0;
  });

  const response: LiveEmaScannerResponse = {
    refDateIso: todayIso,
    generatedAtIso: now.toISOString(),
    isOpeningNoiseWindow,
    openingNoiseWarning,
    sectorFilterMode,
    selectedSector: normalizedSectorName,
    bullishSectors,
    marketSession: sessionInfo,
    totalCandidatesEvaluated: selectedCandidates.length,
    totalSignalsFound: evaluatedSignals.length,
    signals: evaluatedSignals,
  };

  if (cachedLiveScans.size > 20) {
    cachedLiveScans.clear();
  }
  cachedLiveScans.set(cacheKey, {
    fetchedAt: Date.now(),
    response,
  });

  const rowBySymbol = new Map<string, ScreenerRow>();
  for (const { row } of selectedCandidates) {
    rowBySymbol.set(row.symbol.trim().toUpperCase(), row);
  }
  void dispatchLiveCandleEntryAlerts({ response, rowBySymbol });

  return response;
}

/**
 * Fires server-side Telegram alerts for verified live-candle OBSERVING -> ENTRY_TRIGGERED
 * transitions outside the 09:15–09:45 IST opening noise window.
 */
export async function dispatchLiveCandleEntryAlerts(params: {
  response: LiveEmaScannerResponse;
  rowBySymbol: ReadonlyMap<string, ScreenerRow>;
}): Promise<number> {
  const { response, rowBySymbol } = params;
  if (response.isOpeningNoiseWindow) return 0;
  if (getTelegramAlertsMode() !== 'CRITICAL_ONLY') return 0;
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim() || !process.env.TELEGRAM_CHAT_ID?.trim()) {
    return 0;
  }

  const eligible: Array<{ sig: LiveEmaCandleSignal; triggerPrice: number; setupType: string }> = [];
  for (const sig of response.signals) {
    const q = sig.liveQuote;
    const isFreshQuote = Boolean(
      q?.available &&
        q.isStale === false &&
        typeof q.livePrice === 'number' &&
        Number.isFinite(q.livePrice) &&
        q.livePrice > 0 &&
        (!sig.isLiveMarketActive || (q.isLive && !q.isMarketClosed))
    );
    if (!isFreshQuote) continue;
    if (sig.antiTrapVerdict !== 'VERIFIED_SAFE') continue;

    const hasLiveTrigger = Boolean(
      sig.liveEma21RetestBounce ||
        sig.liveEma44RetestBounce ||
        sig.livePriceCrossEma21 ||
        sig.livePriceCrossEma44
    );
    if (!hasLiveTrigger) continue;

    const eodRow = rowBySymbol.get(sig.symbol.trim().toUpperCase());
    if (!eodRow) continue;
    // Strict OBSERVING -> ENTRY_TRIGGERED only: skip symbols already retest-triggered at EOD
    if (eodRow.ema21RetestBounce || eodRow.ema44RetestBounce) continue;

    const setupType =
      sig.liveEma21RetestBounce || sig.liveEma44RetestBounce ? 'RETEST_ENTRY' : 'PULLBACK_ENTRY';
    eligible.push({ sig, triggerPrice: q.livePrice as number, setupType });
  }

  if (eligible.length === 0) return 0;

  const results = await Promise.allSettled(
    eligible.map(({ sig, triggerPrice, setupType }) =>
      sendEntryTriggeredTelegramAlert({
        symbol: sig.symbol,
        setupType,
        triggerPrice,
        entryZoneLow: Number(Math.min(sig.suggestedEntry, sig.ema21).toFixed(2)),
        entryZoneHigh: Number(sig.suggestedEntry.toFixed(2)),
        stopLoss: sig.suggestedStopLoss,
        target1: sig.suggestedTarget1,
        target2: sig.suggestedTarget2,
        source: 'LIVE_PROVISIONAL',
        sessionDate: response.refDateIso,
        radarDetectedDate: response.refDateIso,
      })
    )
  );

  return results.filter((r) => r.status === 'fulfilled' && r.value === true).length;
}

