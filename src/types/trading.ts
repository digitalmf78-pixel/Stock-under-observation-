export type DeliveryCategory = 'A_AND_B' | 'A_ONLY' | 'B_ONLY' | 'NONE' | 'WAIT_FOR_DATA';
export type RvolBand = 'HIGH' | 'LOW' | 'WAIT_FOR_DATA';
export type LiquidityTier = 'STRONG' | 'MODERATE' | 'LOW' | 'BELOW_MIN' | 'WAIT_FOR_DATA';

export type PriceEmaSignalTag =
  | 'PRICE_CROSS_EMA21'
  | 'EMA21_RETEST_BOUNCE'
  | 'PRICE_CROSS_EMA44'
  | 'EMA44_RETEST_BOUNCE';

export type AccumulationStageCategory =
  | 'EARLY ACCUMULATION'
  | 'BREAKOUT CONFIRMATION'
  | 'WAIT / INSUFFICIENT DATA';

export type QualitySetupTier =
  | 'CONFIRMED_BREAKOUT'
  | 'EARLY_ACCUMULATION'
  | 'PULLBACK_SUPPORT'
  | 'OVEREXTENDED_CHASE'
  | 'UNCONFIRMED';

export type MarketSectorAlignment =
  | 'SUPPORTIVE'
  | 'MIXED'
  | 'COUNTER_TREND'
  | 'WAIT_FOR_DATA';

export interface AccumulationStageEvaluation {
  category: AccumulationStageCategory;
  qualityTier?: QualitySetupTier;
  isOverextended?: boolean;
  overextensionReason?: string | null;
  distFromEma21Pct?: number | null;
  supportingEvidence: string[];
  missingOrContradictingEvidence: string[];
  waitReason: string | null;
  summary: string;
}
export type FundamentalCoverage = 'COMPLETE' | 'PARTIAL_DATA' | 'MISSING';
export type FundamentalFreshness = 'LATEST' | 'OLD_3M' | 'STALE' | 'NOT_AVAILABLE';
export type AuditFreshnessTier = 'UNDER_1M' | 'ONE_TO_3M' | 'OVER_3M' | 'UNVERIFIED';
export type SwingTier =
  | 'TIER_1_READY'
  | 'TIER_2_ACCUMULATION'
  | 'TIER_3_RVOL_WATCH'
  | 'NONE';
export type MarketCapCategory = 'LARGE_CAP' | 'MID_CAP' | 'SMALL_CAP' | 'UNKNOWN';

export interface ScreenerFilterPatch {
  q?: string;
  sector?: string;
  delivery?: string;
  swingTier?: string;
  uTurn?: string;
  rvol?: string;
  liquidity?: string;
  fundamental?: string;
  freshness?: FundamentalFreshness | 'ALL';
  cap?: 'ALL' | MarketCapCategory;
  emaCross?: 'ALL' | 'BULLISH_ALIGNED' | 'RECENT_CROSS' | 'BELOW' | 'PRICE_CROSS_EMA21' | 'EMA21_RETEST_BOUNCE' | 'PRICE_CROSS_EMA44' | 'EMA44_RETEST_BOUNCE';
  rrgQuadrant?: 'ALL' | 'LEADING' | 'WEAKENING' | 'LAGGING' | 'IMPROVING';
  weekendCatalystOnly?: boolean;
  watchlistOnly?: boolean;
  upcomingResultsOnly?: boolean;
  sort?: string;
  dir?: 'asc' | 'desc';
}

export type FundamentalReportingBasis = 'CONSOLIDATED' | 'STANDALONE' | 'UNKNOWN';
export type FundamentalPeriodType =
  | 'ANNUAL'
  | 'QUARTERLY'
  | 'TTM'
  | 'POINT_IN_TIME'
  | 'UNKNOWN';
export type SevenMetricKey =
  | 'revenueGrowthPct'
  | 'profitGrowthPct'
  | 'roePct'
  | 'rocePct'
  | 'debtToEquity'
  | 'interestCoverage'
  | 'operatingCashFlowInr';
export type FundamentalFinancialStatus = 'PASS' | 'FAIL' | 'BLOCKED';
export type FundamentalSourceTier =
  | 'OFFICIAL_FILING'
  | 'SECONDARY_ONLY'
  | 'UNVERIFIED_PRICE_ONLY'
  | 'NONE';

export interface FundamentalMetricEvidence {
  period: string;
  periodType: FundamentalPeriodType;
  source: string;
  sourceUrl: string;
  filingReference?: string;
  units: string;
  basis: FundamentalReportingBasis;
  calculationBasis: string;
  statusDetail?: string;
}

export interface FundamentalAuditEntry {
  symbol: string;
  series: string;
  sector: string;
  nseMapped: boolean;
  nseTicker: string;
  nseXbrlCount: number;
  nseLatestFilingDate: string;
  bseMapped: boolean;
  bseFilingVerified: boolean;
  bseQuoteMapped: boolean;
  bseTicker: string;
  reportingBasis: FundamentalReportingBasis;
  sourceTier: FundamentalSourceTier;
  financialPeriodEnd: string;
  lastUpdatedUtc: string;
  verifiedAgeDays: number | null;
  periodAgeDays: number | null;
  freshnessTier: AuditFreshnessTier;
  coverage: FundamentalCoverage;
  financialAuditStatus: FundamentalFinancialStatus;
  passCount: number;
  blockedCount: number;
  sources: string[];
}

export interface FundamentalCollectionStatus {
  running: boolean;
  scope: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  nseXbrlHits: number;
  yahooNsHits: number;
  bseBoHits: number;
  currentSymbol: string;
  startedAtUtc: string;
  finishedAtUtc: string;
  lastError: string | null;
}

export interface DailyBhavRow {
  date: string; // YYYY-MM-DD
  symbol: string;
  series: string;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  avgPrice: number | null;
  volume: number | null;
  turnoverLacs: number | null;
  trades: number | null;
  delivQty: number | null;
  delivPer: number | null;
}

export interface FundamentalMetricCheck {
  key: SevenMetricKey | string;
  label: string;
  value: number | null;
  formattedValue: string;
  thresholdLabel: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'MISSING';
  auditClassification?: 'PASS' | 'FAIL' | 'SECONDARY_ONLY' | 'BLOCKED' | 'UNAVAILABLE';
  period: string;
  periodType: FundamentalPeriodType;
  source: string;
  sourceUrl: string;
  filingReference?: string;
  units: string;
  basis: FundamentalReportingBasis;
  calculationBasis: string;
  statusDetail?: string;
  secondaryValue?: number | null;
  secondarySource?: string;
}

export interface FundamentalAnnualYearPoint {
  asOfDate: string;
  revenue: number | null;
  grossProfit: number | null;
  netIncome: number | null;
  ebit: number | null;
  ebitda?: number | null;
  interestExpense: number | null;
  totalAssets: number | null;
  currentAssets: number | null;
  currentLiabilities: number | null;
  equity: number | null;
  totalDebt: number | null;
  cash?: number | null;
  ocf: number | null;
  fcf: number | null;
  shares: number | null;
  dilutedEps: number | null;
}

export type EpsProvenanceStatus = 'REFRESHED' | 'RETAINED';

export interface EpsFieldProvenance {
  source: string;
  reportingPeriod: string;
  fetchedAtUtc: string;
  status: EpsProvenanceStatus;
}

export interface FundamentalProfile {
  symbol: string;
  asOfDate: string;
  source: string;
  sourceUrl: string;
  reportingBasis?: FundamentalReportingBasis;
  financialPeriodEnd: string;
  publicationDate: string;
  publicationDateStatus: string;
  officialFilingUrl: string;
  officialFilingSource: string;
  bseFilingVerified?: boolean;
  bseQuoteMapped?: boolean;
  bseScripCode?: string;
  bseFilingUrl?: string;
  bseFilingPeriod?: string;
  periodAlignmentStatus: string;
  providerSector: string;
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  roePct: number | null;
  rocePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowInr: number | null;
  freeCashFlowInr: number | null;
  earningsQualityStatus: string;
  valuationStatus: string;
  trailingPE: number | null;
  bookValuePerShare?: number | null;
  priceToBook: number | null;
  marketCapInr: number | null;
  enterpriseValueInr: number | null;
  evToEbitda?: number | null;
  sharesOutstanding?: number | null;
  dividendYieldPct: number | null;
  profitGrowthClassification?: string;
  interestCoverageStatus?: string;
  promoterHoldingPct: number | null;
  fiiHoldingPct: number | null;
  diiHoldingPct: number | null;
  mfHoldingPct?: number | null;
  promoterPledgePct?: number | null;
  isFinancingFormat?: boolean;
  publicHoldingPct: number | null;
  epsPrev: number | null;
  epsCurr: number | null;
  epsPrevPeriod: string;
  epsCurrPeriod: string;
  epsTtmPrev: number | null;
  epsTtmCurr: number | null;
  epsPrevProvenance?: EpsFieldProvenance;
  epsCurrProvenance?: EpsFieldProvenance;
  epsTtmPrevProvenance?: EpsFieldProvenance;
  epsTtmCurrProvenance?: EpsFieldProvenance;
  coverage: FundamentalCoverage;
  availabilityStatus?: FundamentalCoverage;
  financialAuditStatus?: FundamentalFinancialStatus;
  fundamentalFreshness: FundamentalFreshness;
  fundamentalAgeDays: number | null;
  fundamentalRemark: string;
  fundamentalSources: string[];
  latestFilingDate: string;
  lastUpdatedUtc: string;
  firstTradeDateIso?: string;
  nextEarningsDate?: string;
  isEarningsDateEstimate?: boolean;
  resultDateStatus?: ResultDateStatus;
  resultDateSource?: string;
  resultDateUpdatedUtc?: string;
  quarterlyHistory?: QuarterlyFinancialPoint[];
  annualYears?: FundamentalAnnualYearPoint[];
  shareholdingQuarters?: Array<{
    period?: string;
    promoterPct?: number | null;
    fiiPct?: number | null;
    diiPct?: number | null;
    mfPct?: number | null;
  }>;
  companyName?: string;
  instrumentType?: string;
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
  checks: FundamentalMetricCheck[];
  passCount: number;
  failCount: number;
  missingCount: number;
  blockedCount: number;
}

export interface XbrlFiling {
  symbol: string;
  financialPeriodEnd: string;
  publicationDate: string;
  publicationDateStatus: string;
  filingDescription: string;
  officialFilingUrl: string;
  officialSource: string;
  retrievedAtUtc: string;
}

export type SignalHorizonKey = '5D' | '10D' | '20D';
export type SignalHorizonStatus = 'MATURED' | 'PENDING';

export interface SignalHorizonOutcome {
  horizonSessions: 5 | 10 | 20;
  status: SignalHorizonStatus;
  availableSessions: number;
  returnPct: number | null;
  mfePct: number | null;
  maePct: number | null;
}

export type ObservationState = 'OBSERVING' | 'ENTRY_TRIGGERED' | 'MISSED_EXPIRED' | 'INVALIDATED';
export type ObservationSetupType = 'RETEST_ENTRY' | 'CONSOLIDATION_BREAKOUT' | 'PULLBACK_ENTRY';

export interface SignalLogEntry {
  eodDate: string;
  symbol: string;
  watchlistStatus: string;
  deliveryCategory: string;
  liquidityTier: string;
  rvol: number | null;
  setupType: string;
  trendClassification: string;
  relativeStrengthNifty: number | null;
  niftyRsStatus?: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  v8Score: number | null;
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  stopLoss: number | null;
  targetRiskReward: string;
  stopDistancePct: number | null;
  sectorStrengthStatus: string;
  marketRegimeStatus: string;
  closePrice: number | null;
  evalSessionsAfter: number;
  evalReturnPct: number | null;
  evalMfePct: number | null;
  evalMaePct: number | null;
  evalStatus?: SignalHorizonStatus;
  evalHorizons?: {
    '5D': SignalHorizonOutcome;
    '10D': SignalHorizonOutcome;
    '20D': SignalHorizonOutcome;
  };
  skipReasons: string[];
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  ema21AboveEma44?: boolean | null;
  ema21Cross44Bullish?: boolean | null;
  priceCrossEma21?: boolean | null;
  ema21RetestBounce?: boolean | null;
  priceCrossEma44?: boolean | null;
  ema44RetestBounce?: boolean | null;
  priceEmaTags?: PriceEmaSignalTag[];
  accumulationStage?: AccumulationStageEvaluation;
  marketSectorAlignment?: MarketSectorAlignment;
  qualityTier?: QualitySetupTier;
  isOverextended?: boolean;
  overextensionReason?: string | null;
  postMortemDiagnostics?: string[];
  observationState?: ObservationState;
  radarDetectedDate?: string;
  initialActionLabel?: string;
  plannedEntryZone?: { low: number; high: number };
  entrySetupType?: ObservationSetupType;
  entryTriggerDate?: string | null;
  entryTriggerPrice?: number | null;
  sessionsWaitedForEntry?: number | null;
  dailyReturnPct?: number | null;
  cumulativeReturnPct?: number | null;
  t1Hit?: boolean;
  t2Hit?: boolean;
  slHit?: boolean;
  netMonthlyReturnPct?: number | null;
}

export interface SignalHorizonBucketStats {
  horizonSessions: 5 | 10 | 20;
  totalCount: number;
  maturedCount: number;
  pendingCount: number;
  positiveReturnCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  avgMfePct: number | null;
  avgMaePct: number | null;
}

export interface SignalGroupHorizonStats {
  totalCount: number;
  horizons: {
    '5D': SignalHorizonBucketStats;
    '10D': SignalHorizonBucketStats;
    '20D': SignalHorizonBucketStats;
  };
}

export interface SignalSummaryStats {
  total: number;
  watchTotal: number;
  skipTotal: number;
  waitTotal: number;
  defaultHorizon: SignalHorizonKey;
  watch: SignalGroupHorizonStats;
  skip: SignalGroupHorizonStats;
  evaluatedCount: number;
  positiveReturnCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  avgMfePct: number | null;
  avgMaePct: number | null;
  rejectionBreakdown: Array<{ reason: string; count: number }>;
  postMortemDiagnosticBreakdown?: Array<{ tag: string; count: number }>;
}

export type SignalSessionProcessingState = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

export interface SignalSessionProcessingRecord {
  eodDate: string;
  status: SignalSessionProcessingState;
  expectedUniverseSize: number;
  processedSymbolCount: number;
  processedSymbols?: string[];
  generatedSignalCount: number;
  source: 'PIPELINE' | 'LEGACY_SIGNAL_LOG_CSV';
  startedAtUtc: string;
  updatedAtUtc: string;
  completedAtUtc?: string;
}

export interface SignalSessionStatusSummary {
  trackedSessionCount: number;
  completedSessionCount: number;
  inProgressSessionCount: number;
  pendingSessionCount: number;
  zeroSignalSessionCount: number;
  incompleteSessionDates: string[];
}

export type UTurnStatus =
  | 'CONFIRMED_SUPPORT'
  | 'ACTIVE_TRIGGER'
  | 'SUPPORT_HOLD'
  | 'IN_ZONE'
  | 'BROKEN_DOWN'
  | 'ABOVE_ZONE'
  | 'INSUFFICIENT_DATA';

export interface UTurnSessionCheck {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  changePct: number | null;
  delivPer: number | null;
  rvol: number | null;
  vsTargetPct: number;
  inZone: boolean;
  techTriggerMet: boolean;
  isBullishCandle?: boolean;
  clv?: number | null;
  rsi14?: number | null;
  reclaimBar?: boolean;
  guardFailureReason?: string | null;
  action: 'IN_ZONE_TRIGGER' | 'IN_ZONE' | 'HELD_SUPPORT' | 'BOUNCED_ABOVE' | 'BROKE_BELOW';
}

export interface UTurnChartPoint {
  date: string;
  close: number;
  high: number;
  low: number;
  delivPer: number | null;
  rvol: number | null;
  isPeak: boolean;
  isZoneTouch: boolean;
  action: UTurnSessionCheck['action'] | 'PRE_ZONE';
}

export interface UTurnEvaluation {
  symbol: string;
  latestDate: string;
  latestClose: number;
  peakPrice: number;
  peakDate: string;
  isCustomPeak: boolean;
  correctionMode: 'EPS_VALUATION' | 'PCT' | 'INR';
  uTurnBasis?: 'EPS_PE' | 'PCT_10' | 'INR';
  epsPrev: number | null;
  epsCurr: number | null;
  epsPrevPeriod: string;
  epsCurrPeriod: string;
  epsDrop: number | null;
  avgPeRatio: number | null;
  noEpsDropInData: boolean;
  zoneTolerancePct: number;
  expectedCorrectionPct: number;
  expectedCorrectionInr: number;
  uTurnTarget: number;
  zoneLow: number;
  zoneHigh: number;
  stopLoss: number | null;
  invalidationPrice: number | null;
  swingLowAfterPeak: number | null;
  rsi14Latest: number | null;
  ema21Latest: number | null;
  aboveEma21: boolean | null;
  reclaimConfirmed: boolean;
  seriesEligible?: boolean;
  liquidityEligible?: boolean;
  contextWarning?: string | null;
  distFromTargetPct: number;
  inTargetZoneNow: boolean;
  touchedTargetZone: boolean;
  zoneTouchDate: string | null;
  triggerDate: string | null;
  triggerDelivPer: number | null;
  triggerRvol: number | null;
  latestDelivPer: number | null;
  latestRvol: number | null;
  gates: {
    targetZonePass: boolean;
    deliveryPass: boolean;
    rvolPass: boolean;
    subsequentSupportPass: boolean | null;
    bullishCandlePass?: boolean;
    momentumRecoveryPass?: boolean | null;
    structureHigherLowPass?: boolean | null;
    reclaimPass?: boolean;
    seriesLiquidityPass?: boolean;
  };
  subsequentSessionsCount: number;
  heldSessionsCount: number;
  brokeSessionsCount: number;
  lowestCloseAfterZone: number | null;
  highestCloseAfterZone: number | null;
  bounceFromTargetPct: number | null;
  status: UTurnStatus;
  verdictLabel: string;
  verdictDetail: string;
  subsequentSessions: UTurnSessionCheck[];
  chartPoints: UTurnChartPoint[];
}

export type TurnaroundTopStatus =
  | 'CONFIRMED_TOP'
  | 'ACTIVE_TOP_TRIGGER'
  | 'TOP_ZONE_WATCH'
  | 'TOP_BREAKOUT'
  | 'BELOW_TOP_ZONE'
  | 'INSUFFICIENT_DATA';

export interface TurnaroundTopSessionCheck {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  changePct: number | null;
  delivPer: number | null;
  rvol: number | null;
  vsTopPct: number;
  inTopZone: boolean;
  exhaustionTriggerMet: boolean;
  action: 'TOP_TRIGGER' | 'TOP_ZONE' | 'TOP_REJECTION' | 'TOP_BREAKOUT';
}

export interface TurnaroundTopChartPoint {
  date: string;
  close: number;
  high: number;
  low: number;
  delivPer: number | null;
  rvol: number | null;
  action: TurnaroundTopSessionCheck['action'] | 'PRE_TOP';
}

export interface TurnaroundTopEvaluation {
  symbol: string;
  latestDate: string;
  latestClose: number;
  epsQPrev: number | null;
  epsQCurr: number | null;
  epsPrevPeriod: string;
  epsCurrPeriod: string;
  epsJumpPct: number | null;
  epsTtmPrev: number | null;
  epsTtmCurr: number | null;
  effectiveEps: number | null;
  effectiveEpsBasis:
    | 'MANUAL_OVERRIDE'
    | 'TWO_QUARTER_ANNUALIZED'
    | 'REPORTED_TTM'
    | 'LATEST_QUARTER_ANNUALIZED'
    | 'UNAVAILABLE';
  isManualEffectiveEpsOverride: boolean;
  epsJumpGateBypassed: boolean;
  liveTrailingPE: number | null;
  peakPeRatio: number | null;
  topTargetPrice: number | null;
  zoneLow: number | null;
  zoneHigh: number | null;
  distFromTopPct: number | null;
  avgDelivery20D: number | null;
  latestDelivPer: number | null;
  latestRvol: number | null;
  triggerDate: string | null;
  triggerDelivPer: number | null;
  triggerRvol: number | null;
  zoneTouchDate: string | null;
  inTopZoneNow: boolean;
  touchedTopZone: boolean;
  noDataOrNoJump: boolean;
  gates: {
    topZonePass: boolean;
    highRvolPass: boolean;
    lowDeliveryPass: boolean;
    subsequentTopPass: boolean | null;
  };
  subsequentSessionsCount: number;
  rejectedSessionsCount: number;
  breakoutSessionsCount: number;
  status: TurnaroundTopStatus;
  verdictLabel: string;
  verdictDetail: string;
  subsequentSessions: TurnaroundTopSessionCheck[];
  chartPoints: TurnaroundTopChartPoint[];
}

export type DeliveryQuantityBaselineStatus =
  | 'OK'
  | 'INSUFFICIENT_DATA'
  | 'NO_TRADE_SESSION'
  | 'CORRUPT_DATA'
  | 'MISSING_LATEST_ROW'
  | 'ZERO_BASELINE';

export interface SeriesQuarantineMetadata {
  quarantined: true;
  reason: 'UNADJUSTED_PRICE_DISCONTINUITY';
  discontinuityDate: string;
  prevDate: string | null;
  prevClose: number;
  close: number;
  pctDrop: number;
  volume: number | null;
  adjusted: false;
  note: string;
}

export interface ScreenerRow {
  symbol: string;
  series: string;
  latestDate: string;
  closePrice: number;
  prevClose: number | null;
  changePct: number | null;
  volume: number | null;
  turnoverCr: number | null;
  avgTurnover20DCr: number | null;
  delivQty: number | null;
  delivPer: number | null;
  avgDeliv5D: number | null;
  delivQtyRatio: number | null;
  delivQtyRatioStatus?: DeliveryQuantityBaselineStatus;
  delivValueCr: number | null;
  deliveryCategory: DeliveryCategory;
  deliveryStatus: string;
  rolling5dGt60Count: number;
  maxConsecutiveRolling5dGt60?: number;
  dailyGt60Count: number;
  valid30dSessions: number;
  deliveryMean5?: number | null;
  aStreak21?: number | null;
  bStreak21?: number | null;
  consecutiveStreak: number;
  totalQualifyingSessions: number;
  firstStreakDate: string;
  rvol: number | null;
  rvolBand: RvolBand;
  liquidityTier: LiquidityTier;
  liquidityPass: boolean;
  fundamentalCoverage: FundamentalCoverage;
  fundamentalPassCount: number;
  fundamentalFailCount: number;
  fundamentalFreshness: FundamentalFreshness;
  fundamentalAgeDays: number | null;
  fundamentalRemark: string;
  fundamentalSources: string[];
  fundamentalVerified?: boolean;
  bseFilingVerified?: boolean;
  bseQuoteMapped?: boolean;
  reportingBasis?: FundamentalReportingBasis;
  latestFilingDate: string;
  lastUpdatedUtc: string;
  providerSector: string;
  isIpo: boolean;
  listingDate: string;
  ipoAgeDays?: number | null;
  ipoListingVerified?: boolean;
  companyName?: string;
  nextEarningsDate?: string;
  sessionsCount: number;
  sma20: number | null;
  ema21: number | null;
  ema44: number | null;
  ema200?: number | null;
  ema200Source?: 'NSE_BHAVCOPY' | 'YAHOO_CACHE' | 'UNAVAILABLE';
  ema200AsOfDate?: string | null;
  aboveSma20: boolean | null;
  aboveEma21: boolean | null;
  aboveEma44?: boolean | null;
  aboveEma200?: boolean | null;
  ema21AboveEma44: boolean | null;
  ema21Cross44Bullish: boolean | null;
  ema21Cross44DaysAgo: number | null;
  priceCrossEma21?: boolean | null;
  ema21RetestBounce?: boolean | null;
  priceCrossEma44?: boolean | null;
  ema44RetestBounce?: boolean | null;
  priceEmaTags?: PriceEmaSignalTag[];
  ema21BreakoutDaysAgo?: number | null;
  ema44BreakoutDaysAgo?: number | null;
  marketCapInr: number | null;
  marketCapCr: number | null;
  marketCapCategory: MarketCapCategory;
  rsi14: number | null;
  atr14: number | null;
  atrPct: number | null;
  suggestedStopLoss: number | null;
  suggestedStopPct: number | null;
  distFrom35dHighPct: number | null;
  upDownVolRatio10d: number | null;
  swingTier: SwingTier;
  clv: number | null;
  xbrlFilingCount: number;
  latestSignalSetup: string | null;
  latestV8Score: number | null;
  uTurnPeakPrice: number | null;
  uTurnTarget: number | null;
  uTurnDistPct: number | null;
  uTurnStatus: UTurnStatus | null;
  uTurnSubsequentCount: number;
  uTurnBasis: 'EPS_PE' | 'PCT_10' | null;
  uTurnStopLoss?: number | null;
  topTurnTarget: number | null;
  topTurnDistPct: number | null;
  topTurnStatus: TurnaroundTopStatus | null;
  isT2tSeries?: boolean;
  settlementSeriesType?: 'EQ_NORMAL' | 'T2T_MANDATORY' | 'UNKNOWN' | 'OTHER';
  t2tDeliveryNote?: string | null;
  accumulationStage?: AccumulationStageEvaluation;
  relativeStrengthNifty?: number | null;
  niftyRsStatus?: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  marketSectorAlignment?: MarketSectorAlignment;
  qualityTier?: QualitySetupTier;
  isOverextended?: boolean;
  baseContraction?: VolumeDryUpTightRangeMetrics | null;
  catalystWinRate?: HistoricalCatalystWinRateSummary | null;
  sectorRrgQuadrant?: RrgQuadrant | null;
  sectorRank?: number | null;
  sectorRankDelta?: number | null;
  recentCatalystBias?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | null;
  recentCatalystSummary?: string | null;
  recentCatalystCategory?: AnnouncementMaterialCategory | null;
  isWeekendCatalyst?: boolean;
  isSympathyWatch?: boolean;
  catalystSidecar?: {
    freshness: 'LIVE' | 'CACHED_STALE' | 'ERROR';
    badge: string;
    headline: string;
    sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    isBearishWarning: boolean;
  } | null;
  quarantine?: SeriesQuarantineMetadata | null;
}

export interface HistoricalCatalystMatchedEvent {
  dateIso: string;
  kind: 'ANNOUNCEMENT' | 'NEWS' | 'BULK_BLOCK_DEAL';
  title: string;
  source: string;
  baseDate: string;
  baseClose: number;
  targetDate: string;
  targetClose: number;
  forwardReturnPct: number;
  isWin: boolean;
}

export interface HistoricalCatalystWinRateSummary {
  status: 'ELIGIBLE' | 'INSUFFICIENT_DATA';
  matchedEventsCount: number;
  minRequiredEvents: number;
  horizonSessions: 5;
  winCount: number | null;
  winRatePct: number | null;
  avgForwardReturnPct: number | null;
  announcementEventsCount: number;
  newsEventsCount: number;
  bulkBlockEventsCount: number;
  sources: string[];
  label: string;
  matchedEvents?: HistoricalCatalystMatchedEvent[];
}

export interface VolumeDryUpTightRangeMetrics {
  status:
    | 'DRY_UP_AND_TIGHT'
    | 'VOLUME_DRY_UP'
    | 'TIGHT_RANGE'
    | 'NORMAL_ACTIVITY'
    | 'INSUFFICIENT_DATA';
  volumeDryUp: boolean | null;
  tightRange: boolean | null;
  recent5dAvgVolRatio: number | null;
  recent5dAvgRangePct: number | null;
  baseline20dAvgRangePct: number | null;
  rangeContractionRatio: number | null;
  consolidationRange5dPct: number | null;
  barsUsed: number;
  label: string;
}

export interface MarketSentiment {
  status: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
  score: number; // 0 to 100
  asOfDate: string;
  advancers: number;
  decliners: number;
  unchanged: number;
  breadthPct: number;
  avgDeliveryPct: number;
  deliveryExpandingUp: number;
  deliveryExpandingDown: number;
  deliveryAccumPct: number;
  highRvolUp: number;
  highRvolDown: number;
  aboveEma21Pct: number;
  aboveEma21Count?: number;
  ema21EligibleCount?: number;
  aboveEma44Pct?: number;
  aboveEma44Count?: number;
  ema44EligibleCount?: number;
  aboveEma200Pct?: number | null;
  aboveEma200Count?: number;
  ema200SampleCount?: number;
  aboveEma21And44Pct?: number;
  aboveEma21And44Count?: number;
  ema21And44EligibleCount?: number;
  emaCrossBullishCount?: number;
  unionPct: number;
  summary: string;
}

export interface SectorDeliveryTrendPoint {
  date: string;
  avgDeliveryPct: number;
  deliveryVolumeLacs?: number;
  cumulativeDeliveryVolume?: number;
  deliveryValueCr?: number;
  cumulativeDeliveryValueCr?: number;
  rvol?: number | null;
}

export interface SectorMoneyFlowStock {
  symbol: string;
  companyName: string;
  closePrice: number;
  changePct: number | null;
  ret5dPct: number | null;
  delivPer: number | null;
  rvol: number | null;
  swingTier: string;
  deliveryCategory: string;
  bulkNetCr30D: number | null;
  fiiDiiRising: boolean;
}

export interface SectorSentimentItem {
  sector: string;
  stockCount: number;
  liquidCount: number;
  advancers: number;
  decliners: number;
  breadthPct: number;
  avgChangePct: number;
  avg5dReturnPct: number | null;
  prior5dReturnPct?: number | null;
  weeklyMomentumShiftPct?: number | null;
  avgDeliveryPct: number;
  deliveryTrend30d?: SectorDeliveryTrendPoint[];
  delivery30dAvg?: number;
  delivery5dAvg?: number;
  deliveryShiftPp?: number;
  avgRvol: number | null;
  delivExpandingUp: number;
  delivExpandingDown: number;
  aboveEma21Pct: number;
  aboveEma21Count?: number;
  ema21EligibleCount?: number;
  aboveEma44Pct?: number;
  aboveEma44Count?: number;
  ema44EligibleCount?: number;
  aboveEma200Pct?: number | null;
  aboveEma200Count?: number;
  ema200SampleCount?: number;
  ema21Above44Pct?: number;
  ema21And44EligibleCount?: number;
  ema21Cross44Count?: number;
  emaTrendCompositePct?: number | null;
  tier1Count: number;
  tier2Count: number;
  rotationScore: number; // 0 to 100
  regime: 'LEADING' | 'IMPROVING' | 'NEUTRAL' | 'LAGGING';
  bulkNetCr30D?: number | null;
  bulkDealsCount30D?: number;
  fiiDiiRisingStocksCount?: number;
  topInflowStocks?: SectorMoneyFlowStock[];
  topOutflowStocks?: SectorMoneyFlowStock[];
  rrgQuadrant?: RrgQuadrant;
  rsRatio?: number | null;
  rsMomentum?: number | null;
  rrgTrail?: Array<{ date: string; rsRatio: number; rsMomentum: number }>;
  turnoverSharePct?: number | null;
  turnoverShareShiftPp?: number | null;
  rankCurrent?: number | null;
  rank1wAgo?: number | null;
  rankDelta?: number | null;
  sectorReturn1mPct?: number | null;
  mappedIndexName?: string | null;
  rawRotationScore?: number;
  rawRegime?: 'LEADING' | 'IMPROVING' | 'NEUTRAL' | 'LAGGING';
  regimeGuardrailFlag?: string | null;
  rrgWeekly?: {
    rsRatio: number;
    rsMomentum: number;
    rrgQuadrant: RrgQuadrant;
    weekEnding: string;
  } | null;
  monthlyRrgStatus?: 'OK' | 'INSUFFICIENT_HISTORY';
  sectorRotationState?: 'IMPROVING_TO_LEADING' | 'LEADING_HOLD' | 'IMPROVING' | 'WEAKENING' | 'LAGGING' | 'UNAVAILABLE';
}

export type RrgQuadrant = 'LEADING' | 'WEAKENING' | 'LAGGING' | 'IMPROVING';
export type MarketSessionWindow = 'WEEKEND' | 'HOLIDAY' | 'PRE_MARKET' | 'OPEN' | 'POST_MARKET';

export interface LiveSectorIndexItem {
  sector: string;
  indexName: string;
  source: 'NSE_ALL_INDICES' | 'YAHOO_SECTOR_INDEX' | 'UNAVAILABLE';
  available: boolean;
  lastPrice: number | null;
  prevClose: number | null;
  changePct: number | null;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  relativeToNiftyPct: number | null;
  universeLiveAvgChangePct: number | null;
  universeLiveAdvancers: number;
  universeLiveDecliners: number;
  universeSampleCount: number;
  universeAvgPaceRvol: number | null;
  eodRotationScore: number | null;
  rrgQuadrant?: RrgQuadrant | null;
  liveLeaderScore: number | null;
  topLiveMovers: Array<{
    symbol: string;
    livePrice: number;
    changePct: number;
    paceRvol: number | null;
  }>;
  heavyweightDivergenceDamped?: boolean;
  effectiveBlendedChangePct?: number | null;
}

export interface LiveSectorRotationResponse {
  available: boolean;
  status: 'OK' | 'PARTIAL' | 'DATA NOT AVAILABLE';
  sessionWindow: MarketSessionWindow;
  sessionLabel: string;
  isMarketLive: boolean;
  fetchedAtUtc: string;
  lastMarketDateIst: string | null;
  nifty50: {
    available: boolean;
    lastPrice: number | null;
    changePct: number | null;
    source: string;
  };
  items: LiveSectorIndexItem[];
  note: string;
}

export type AnnouncementMaterialCategory =
  | 'ORDER_WIN'
  | 'EARNINGS_RESULTS'
  | 'M_AND_A_CAPEX'
  | 'REGULATORY_FDA'
  | 'DIVIDEND_BUYBACK'
  | 'POLICY_TARIFF'
  | 'RISK_ALERT'
  | 'ROUTINE_COMPLIANCE'
  | 'GENERAL_CORP';

export type PricedInStatus =
  | 'FRESH_CATALYST'
  | 'ALREADY_PRICED_IN'
  | 'WATCH_CONFIRMATION'
  | 'NO_PRICE_DATA';

export interface MarketAnnouncementItem {
  id: string;
  source: 'NSE_FILING' | 'BSE_FILING' | 'BULK_BLOCK_CACHE' | 'RSS_NEWS';
  exchange: 'NSE' | 'BSE' | 'BULK_BLOCK' | 'NEWS';
  symbol: string | null;
  companyName: string;
  sector: string | null;
  headline: string;
  detail: string;
  category: AnnouncementMaterialCategory;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  /** Provenance for the local rule-based classifier; absent/UNAVAILABLE stays non-directional. */
  impactClassificationBasis?: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES' | 'UNAVAILABLE';
  isRoutineCompliance: boolean;
  isWeekendOrOffMarket: boolean;
  publishedAtUtc: string;
  publishedIstLabel: string;
  verified?: boolean;
  event_age_hours?: number | null;
  eventDecayWeight: number;
  materialScore: number;
  pricedInStatus: PricedInStatus;
  pricedInNote: string;
  fridayClosePrice: number | null;
  fridayChangePct: number | null;
  distFromEma21Pct: number | null;
  fridayRvol: number | null;
  fridayDelivPer: number | null;
  swingTier: SwingTier | null;
  liquidityPass: boolean;
  attachmentUrl?: string | null;
  stale?: boolean;
  preservedFromUtc?: string | null;
}

export interface AnnouncementSourceMeta {
  nseAnnouncementsStatus: 'OK' | 'UNAVAILABLE' | 'CIRCUIT_OPEN';
  lastFetchedAt: string | null;
  scope: 'SHORTLIST_ONLY' | 'UNIVERSE';
  asOfDate?: string | null;
  shortlistCount?: number;
  fallbackChainUsed?: Array<'NSE_ANNOUNCEMENTS' | 'BULK_BLOCK_CACHE' | 'CURATED_RSS'>;
  circuitBreakerOpen?: boolean;
  circuitCooldownUntilUtc?: string | null;
  nseLastError?: string | null;
  bseLastError?: string | null;
  consecutiveFailures?: number;
  lastGoodAt?: string | null;
  preservedVerifiedCount?: number;
}

export interface SectorSympathyPeer {
  symbol: string;
  companyName: string;
  closePrice: number;
  changePct: number | null;
  delivPer: number | null;
  rvol: number | null;
  swingTier: SwingTier;
  distFromEma21Pct: number | null;
  reason: string;
}

export interface SectorWeekendCatalystSummary {
  sector: string;
  totalCount: number;
  weekendCount: number;
  materialCount: number;
  positiveCount: number;
  negativeCount: number;
  riskCount: number;
  netWeightedScore: number;
  bias: 'BOOST' | 'HEADWIND' | 'MIXED' | 'NEUTRAL';
  topHeadlines: string[];
  bellwetherSymbols: string[];
  sympathyPeers: SectorSympathyPeer[];
}

export interface MarketAnnouncementsResponse {
  available: boolean;
  status: 'OK' | 'PARTIAL' | 'DATA NOT AVAILABLE';
  sessionWindow: MarketSessionWindow;
  windowLabel: string;
  lookbackStartUtc: string;
  fetchedAtUtc: string;
  totalFetched: number;
  weekendCount: number;
  materialCount: number;
  filteredNoiseCount: number;
  sources: Array<{ name: string; status: 'OK' | 'UNAVAILABLE'; count: number }>;
  sourceMeta?: AnnouncementSourceMeta;
  items: MarketAnnouncementItem[];
  sectorCatalysts: SectorWeekendCatalystSummary[];
  note: string;
}

export type BhavcopyDataContinuityStatus =
  | 'COMPLETE'
  | 'INCOMPLETE_RECENT_HISTORY'
  | 'MISSING_HISTORICAL_SESSIONS'
  | 'INVALID_FILES_DETECTED'
  | 'INSUFFICIENT_HISTORY';

export interface BhavcopyInvalidFileEntry {
  filename: string;
  fileDate: string | null;
  errorCode: string;
  reason: string;
}

export interface BhavcopyHealthReport {
  filenameCount: number;
  validatedFileCount: number;
  expectedTradingSessionCount: number;
  missingSessionCount: number;
  invalidFileCount: number;
  duplicateFileCount: number;
  latestValidatedEodDate: string;
  latestExpectedEodDate: string;
  dataContinuityStatus: BhavcopyDataContinuityStatus;
  recentHistoryComplete: boolean;
  missingSessionDates: string[];
  recentMissingSessionDates: string[];
  invalidFiles: BhavcopyInvalidFileEntry[];
  duplicateFiles: string[];
}

export interface OverviewData {
  latestSessionDate: string;
  sessionsLoaded: number;
  sessionDateRange: { from: string; to: string };
  bhavcopyHealth?: BhavcopyHealthReport;
  marketSentiment: MarketSentiment;
  sectorSentiment: SectorSentimentItem[];
  funnel: {
    universeMainboard: number;
    funnelStep2FlowCount?: number;
    nonAbHighRvolCount?: number;
    funnelStep3LiquidityCount?: number;
    funnelStep4TriggerCount?: number;
    liquidHighRvolTotalCount?: number;
    liquidDelivExpLowRvolCount?: number;
    deliveryAorBUnion: number;
    deliveryAAndB: number;
    deliveryAOnly: number;
    deliveryBOnly: number;
    liquidityPassInUnion: number;
    liquidityBelowMinInUnion: number;
    rvolHighInLiquidUnion: number;
    rvolLowInLiquidUnion: number;
    rvolWaitInLiquidUnion: number;
    rvolHighInUnion: number;
    rvolLowInUnion: number;
    rvolWaitInUnion: number;
    fundamentalsCompleteInLiquidity: number;
    fundamentalsPartialInLiquidity: number;
    sequentialTieredCount: number;
    sequentialTier1Count: number;
    sequentialTier2Count: number;
    sequentialTier3Count: number;
    tier1ReadyCount: number;
    tier2AccumulationCount: number;
    tier3RvolWatchCount: number;
    tieredWatchlistCount: number;
    signalLogTotalRows: number;
    xbrlFilingsTotalRows: number;
  };
  thresholds: {
    min_revenue_growth_pct: number;
    min_profit_growth_pct: number;
    min_roe_pct: number;
    min_roce_pct: number;
    max_debt_to_equity: number;
    min_interest_coverage: number;
    require_positive_operating_cash_flow: boolean;
    require_positive_free_cash_flow: boolean;
    max_data_age_days: number;
  };
  fundamentalAudit: {
    totalStocks: number;
    latestCount: number;
    old3mCount: number;
    staleCount: number;
    notAvailableCount: number;
    withXbrlFilingsCount: number;
    recentFiling90dCount: number;
    sourcesBreakdown: {
      nseXbrl: number;
      yahooNs: number;
      bseBo: number;
      csvBaseline: number;
    };
  };
  topDeliveryMovers: ScreenerRow[];
  recentSignals: SignalLogEntry[];
}

export interface CorrelationPeerMeta {
  symbol: string;
  companyName: string;
  sector: string;
  isPrimary: boolean;
  isSameSector: boolean;
  closePrice: number;
  changePct: number | null;
  returnWindowPct: number | null;
  avgTurnover20DCr: number | null;
  delivPer: number | null;
}

export interface CorrelationCellStats {
  r: number | null;
  sampleCount: number;
}

export interface PeerCorrelationMatrixData {
  primarySymbol: string;
  sector: string;
  windowDays: number;
  startDate: string;
  endDate: string;
  sessionDates: string[];
  sameSectorPeerCount: number;
  peers: CorrelationPeerMeta[];
  priceMatrix: CorrelationCellStats[][];
  returnMatrix: CorrelationCellStats[][];
  normalizedSeries: Array<{
    symbol: string;
    points: Array<{
      date: string;
      close: number | null;
      normBase100: number | null;
      dailyRetPct: number | null;
    }>;
  }>;
  availableSectorPeers: Array<{
    symbol: string;
    companyName: string;
    avgTurnover20DCr: number | null;
  }>;
}

export interface DividendYearPoint {
  fyLabel: string;
  shortLabel: string;
  fyEndIso: string;
  payoutRatioPct: number | null;
  dividendPerShareInr: number | null;
  epsInr: number | null;
  fyEndPriceInr: number | null;
  annualReturnPct: number | null;
  cumulativePerfBase100: number | null;
  totalReturnBase100: number | null;
  dividendYieldOnClosePct: number | null;
  payoutSource: 'Screener.in' | 'Derived (DPS/EPS)' | 'Unavailable';
}

export interface DividendHistoryResponse {
  symbol: string;
  companyName: string;
  years: DividendYearPoint[];
  recentEvents: Array<{
    exDate: string;
    amountInr: number;
  }>;
  summary: {
    avgPayoutRatio5yPct: number | null;
    totalDividends5yInr: number;
    consecutivePayingYears: number;
    priceCagr5yPct: number | null;
    totalReturnCagr5yPct: number | null;
    dividendCagrPct: number | null;
    latestDividendYieldPct: number | null;
    payoutConsistencyLabel: string;
  };
  sources: string[];
  fetchedAtUtc: string;
}

export interface StockDetailData {
  summary: ScreenerRow;
  history: Array<
    DailyBhavRow & {
      sma20: number | null;
      ema20?: number | null;
      ema21: number | null;
      ema44: number | null;
      ema50?: number | null;
      rvol?: number | null;
      rsi14?: number | null;
      isLiveProvisional?: boolean;
    }
  >;
  fundamentals: FundamentalProfile | null;
  xbrlFilings: XbrlFiling[];
  signals: SignalLogEntry[];
  fundamentalAuditRows: FundamentalAuditEntry[];
  seasonality?: Array<{ month: string; avgReturnPct: number; isPositive: boolean }>;
  currentMonthNegative?: boolean;
  peerCorrelation?: PeerCorrelationMatrixData;
  phase5Accumulation?: any;
}

export interface RiskInput {
  symbol?: string;
  accountEquityInr: number;
  riskPerTradePct: number;
  maxSinglePositionPct: number;
  maxSectorExposurePct: number;
  maxTotalExposurePct: number;
  maxStopDistancePct: number;
  currentTotalExposurePct: number;
  currentSectorExposurePct: number;
  maxOpenPositions: number;
  currentOpenPositions: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number | null;
}

export interface RiskResult {
  status:
    | 'PASS'
    | 'REJECT_STOP_TOO_WIDE'
    | 'REJECT_EXPOSURE_LIMIT'
    | 'REJECT_MAX_POSITIONS'
    | 'WAIT_FOR_DATA';
  statusReasons: string[];
  warnings: string[];
  stopDistanceInr: number | null;
  stopDistancePct: number | null;
  riskBudgetInr: number | null;
  rawSharesByRisk: number;
  maxSharesBySingleCap: number;
  maxSharesByTotalExposure: number;
  maxSharesBySectorExposure: number;
  recommendedShares: number;
  positionValueInr: number;
  actualRiskInr: number;
  actualRiskPct: number;
  positionPctOfEquity: number;
  projectedTotalExposurePct: number;
  projectedSectorExposurePct: number;
  rewardRiskRatio: number | null;
  potentialProfitInr: number | null;
}

export interface GeminiResearchResult {
  symbol: string;
  research_classification:
    | 'STRONG'
    | 'WATCH'
    | 'CAUTION'
    | 'AVOID'
    | 'INSUFFICIENT_DATA';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  business_quality: string;
  financial_strength: string;
  growth_and_profitability: string;
  debt_and_cashflow: string;
  valuation: string;
  latest_results_and_announcements: string;
  sector_context: string;
  positive_factors: string[];
  negative_factors: string[];
  red_flags: string[];
  missing_or_unverified_data: string[];
  analyst_conclusion: string;
  not_a_trade_signal: boolean;
  research_model: string;
  research_timestamp_utc: string;
  grounding_sources?: Array<{ title: string; url: string }>;
  web_search_queries?: string[];
}

export type BacktestStopMode = 'ATR_1_5' | 'PCT_5' | 'PCT_7';
export type BacktestSignalScope = 'ALL_6M' | 'DELIV_AB_ONLY';
export type BacktestSignalBasis = 'VERIFIED_DELIV_AB' | 'OHLCV_6M_PROXY';

export interface CorporateActionSeamSummary {
  seamCount: number;
  adjustedCount: number;
  hasUnadjustedSeamWarning: boolean;
  overlapSampleCount: number;
  overlapScaleFactorApplied: number | null;
  seams: Array<{
    date: string;
    prevDate: string | null;
    kind:
      | 'BHAVCOPY_EX_DATE'
      | 'YAHOO_BHAVCOPY_OVERLAP'
      | 'YAHOO_TO_BHAVCOPY_SEAM'
      | 'INTRA_SERIES_DISCONTINUITY';
    rawPrevClose: number;
    rawNextPrice: number;
    adjustedPrice: number | null;
    actionType: 'SPLIT' | 'BONUS' | 'RIGHTS' | 'OTHER' | 'NONE';
    effectiveDate: string;
    source: string;
    verificationStatus: 'VERIFIED' | 'UNVERIFIED PRICE DISCONTINUITY';
    impliedFactor: number;
    canonicalFactor: number | null;
    adjusted: boolean;
    note: string;
  }>;
  summaryNote: string | null;
}

export interface BacktestTrade {
  id: number;
  signalDate: string;
  entryDate: string;
  exitDate: string;
  signalBasis: BacktestSignalBasis;
  series: string | null;
  isT2tSeries?: boolean;
  deliveryCategory: DeliveryCategory | 'UNVERIFIED_6M';
  isIpoShortWindow?: boolean;
  delivPer: number | null;
  rvol: number | null;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  exitPrice: number;
  stopPct: number;
  outcome: 'TARGET_HIT' | 'STOP_HIT' | 'TIME_EXIT' | 'OPEN';
  returnPct: number;
  realizedR: number;
  mfePct: number;
  maePct: number;
  barsHeld: number;
  cumReturnPct: number;
  cumR: number;
  forward5dReturnPct?: number | null;
  forward10dReturnPct?: number | null;
  isOverextended?: boolean;
  diagnosticTags?: string[];
}

export interface BacktestHorizonMetrics {
  evaluatedCount: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

export interface BacktestBasisMetrics {
  signalBasis: BacktestSignalBasis;
  totalSignals: number;
  closedTrades: number;
  openTrades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  avgWinPct: number | null;
  avgLossPct: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  avgRiskRewardRatio: number | null;
  expectancyR: number | null;
  profitFactor: number | null;
  compoundedReturnPct: number | null;
  maxDrawdownPct: number | null;
  avgHoldDays: number | null;
  ipoShortWindowSignals: number;
}

export interface BacktestResult {
  symbol: string;
  params: {
    holdDays: number;
    targetR: number;
    stopMode: BacktestStopMode;
    signalScope: BacktestSignalScope;
  };
  coverage: {
    fromDate: string;
    toDate: string;
    totalTradingSessions: number;
    nseDeliverySessions: number;
    sourceLabel: string;
    series?: string | null;
    isT2tSeries?: boolean;
    settlementSeriesType?: 'EQ_NORMAL' | 'T2T_MANDATORY' | 'UNKNOWN' | 'OTHER';
    t2tDeliveryNote?: string | null;
    corporateActionMeta?: CorporateActionSeamSummary;
  };
  metrics: {
    totalSignals: number;
    closedTrades: number;
    openTrades: number;
    wins: number;
    losses: number;
    winRatePct: number | null;
    avgWinPct: number | null;
    avgLossPct: number | null;
    avgWinR: number | null;
    avgLossR: number | null;
    avgRiskRewardRatio: number | null;
    expectancyR: number | null;
    profitFactor: number | null;
    compoundedReturnPct: number | null;
    maxDrawdownPct: number | null;
    avgHoldDays: number | null;
    verifiedDelivSignals: number;
    proxySignals: number;
    ipoShortWindowSignals: number;
    horizon5d?: BacktestHorizonMetrics;
    horizon10d?: BacktestHorizonMetrics;
    postMortemTagCounts?: Record<string, number>;
  };
  metricsByBasis: {
    VERIFIED_DELIV_AB: BacktestBasisMetrics;
    OHLCV_6M_PROXY: BacktestBasisMetrics;
  };
  trades: BacktestTrade[];
}

export interface IpoOverviewData {
  asOfDate: string;
  cutoffDays: number;
  sentiment: MarketSentiment;
  stats: {
    totalIpos: number;
    under3mCount: number;
    under6mCount: number;
    under1yCount: number;
    deliveryABCount: number;
    deliveryABLiquidCount?: number;
    highRvolCount: number;
    liquidCount: number;
    uTurnReadyCount: number;
    topTurnWarnCount: number;
    auditUnder1m: number;
    audit1To3m: number;
    auditOver3m: number;
    auditUnverified: number;
    auditPeriodFresh?: number;
    auditPeriodOld3m?: number;
    auditPeriodStale?: number;
    auditPeriodMissing?: number;
    excludedLeakCount?: number;
    unverifiedClusterDates?: string[];
  };
  catalystFreshness?: 'LIVE' | 'CACHED_STALE' | 'ERROR';
  rows: ScreenerRow[];
}

export type ResultPriorityTier =
  | 'WITHIN_1M'
  | 'WITHIN_2M'
  | 'WITHIN_3M'
  | 'BEYOND_3M'
  | 'UNSCHEDULED';

export type ResultDateStatus = 'OFFICIAL' | 'ESTIMATED' | 'UNAVAILABLE';

export interface QuarterlyFinancialPoint {
  period: string; // YYYY-MM-DD quarter end
  label?: string; // e.g. Sep 2026
  salesCr: number | null;
  operatingProfitCr: number | null;
  opmPct: number | null;
  netProfitCr: number | null;
  eps: number | null;
  source?: string;
  basis?: FundamentalReportingBasis;
}

export type PreResultSetupBucket =
  | 'EARLY_OPPORTUNITY'
  | 'PRE_RESULT_BUYING_SETUP'
  | 'RESULT_RISK_AVOID';

export type PreResultSortBy =
  | 'OPPORTUNITY_SCORE'
  | 'DAYS_TO_RESULT'
  | 'RVOL'
  | 'RR_RATIO';

export type FourQuarterTrendClassification =
  | 'STRONG_ACCELERATING'
  | 'STEADY_GROWTH'
  | 'TURNAROUND'
  | 'DECELERATING'
  | 'WEAK_DECLINING'
  | 'INSUFFICIENT_QUARTERS';

export interface PreResultBusinessTrend {
  classification: FourQuarterTrendClassification;
  quartersAvailable: number;
  yoySalesGrowthLatestPct: number | null;
  yoySalesGrowthPriorPct: number | null;
  yoyProfitGrowthLatestPct: number | null;
  yoyProfitGrowthPriorPct: number | null;
  qoqEpsChangePct: number | null;
  latestOpmPct: number | null;
  priorYearOpmPct: number | null;
  opmDeltaBps: number | null;
  positiveNetProfitQuarters: number;
  positiveYoYQuartersCount: number;
  marginExpanding: boolean;
  revenueProfitAligned: boolean;
  consensusEstimatesStatus: 'UNAVAILABLE';
  summary: string;
}

export interface PreResultPriceActionSummary {
  runup10dPct: number | null;
  runup20dPct: number | null;
  rangeContractionRatio: number | null;
  isConsolidatingTightly: boolean;
  supportAbsorptionDetected: boolean;
  higherLowStructure: boolean;
  nearEma21Pullback: boolean;
  isOverextended: boolean;
  overextensionReasons: string[];
  niftyRsPct: number | null;
  niftyRsStatus: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  sectorRsPct: number | null;
  sectorRsStatus: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  accumulationStageLabel: string;
  accumulationScore15: number | null;
  summary: string;
}

export interface PreResultTradePlan {
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  stopLoss: number | null;
  stopDistancePct: number | null;
  target1: number | null;
  target2: number | null;
  rewardRiskRatio: number | null;
  rrValid: boolean;
  eventRiskLevel: 'HIGH_IMMINENT' | 'MODERATE' | 'LOW' | 'UNSCHEDULED';
  newEntryRestricted: boolean;
  eventGapWarning: string | null;
  calculationBasis: string;
}

export interface PreResultOpportunityScoreBreakdown {
  totalScore: number;
  businessTrendScore: number;
  institutionalAccumulationScore: number;
  priceStructureRsScore: number;
  catalystDealScore: number;
  entryTimingDisciplineScore: number;
  penaltyPoints: number;
  degradedScoring: boolean;
  dataConfidenceScore: number;
  dataConfidenceLabel: 'HIGH' | 'MODERATE' | 'LOW';
  missingEvidenceFlags: string[];
  rationale: string[];
}

export type RejectionGateVerdict =
  | 'PASS_OBSERVATION'
  | 'REJECT_NEGATIVE_RESULT'
  | 'REJECT_NO_3M_RESULT'
  | 'REJECT_NEGATIVE_DEALS'
  | 'PENDING_VERIFICATION';

export type NewsClassificationLabel =
  | 'POSITIVE'
  | 'NEGATIVE'
  | 'NEUTRAL'
  | 'MIXED'
  | 'UNVERIFIED';

export type NewsVerificationStatus =
  | 'OFFICIAL_FILING'
  | 'SECONDARY_MEDIA'
  | 'UNVERIFIED';

export interface StockNewsItem {
  title: string;
  url: string;
  source: string;
  publishedAtUtc: string;
  ageDays: number;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  classification?: NewsClassificationLabel;
  verificationStatus?: NewsVerificationStatus;
  negatedRiskCleared?: boolean;
  deduplicatedSources?: string[];
}

export interface CorporateAnnouncementItem {
  date: string | null;
  symbol: string;
  category:
    | 'ORDER_WIN'
    | 'RESULTS_BOARD_MEETING'
    | 'CORPORATE_ACTION'
    | 'EXPANSION_FUNDRAISE'
    | 'GENERAL';
  subject: string;
  details: string;
  attachmentUrl: string;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  classification?: NewsClassificationLabel;
  verificationStatus?: NewsVerificationStatus;
  negatedRiskCleared?: boolean;
  isRiskAlert?: boolean;
}

export interface BulkBlockDealItem {
  date: string;
  dealType: 'BULK' | 'BLOCK';
  symbol: string;
  clientName: string;
  buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
  quantity: number;
  tradePrice: number;
  valueCr: number;
  exchange?: 'NSE' | 'BSE';
  verificationStatus?: 'VERIFIED' | 'UNVERIFIED';
  verificationNote?: string;
  dealId?: string;
  trancheSeq?: number;
}

export interface BulkBlock30DSummary {
  totalDeals: number;
  buyCount: number;
  sellCount: number;
  buyValueCr: number;
  sellValueCr: number;
  netValueCr: number;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'NONE';
  sentimentLabel?: string;
  sentimentReason?: string;
  buyPct?: number;
  topBuyClients?: string[];
  topSellClients?: string[];
  unverifiedCount?: number;
  unverifiedValueCr?: number;
  twoWayOffsetting?: boolean;
  twoWayReason?: string;
  sameClientTwoWayNames?: string[];
  exchanges?: Array<'NSE' | 'BSE'>;
  neverSoloBuyTrigger?: boolean;
  deals: BulkBlockDealItem[];
}

export interface StockCatalystProfile {
  symbol: string;
  companyName: string;
  closePrice: number;
  changePct: number | null;
  sector: string;
  nextResultDate: string;
  daysToResult: number | null;
  resultPriority: ResultPriorityTier;
  resultSource: string;
  isResultEstimate: boolean;
  resultPolarity3M: 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN';
  result3MReason: string;
  profitGrowthPct: number | null;
  revenueGrowthPct: number | null;
  epsPrev: number | null;
  epsCurr: number | null;
  rejectionGate: RejectionGateVerdict;
  rejectionReasons: string[];
  observationEligible: boolean;
  news7D: StockNewsItem[];
  announcements: CorporateAnnouncementItem[];
  orderWinsCount: number;
  bulkBlock30D: BulkBlock30DSummary;
  swingTier: SwingTier;
  deliveryCategory: DeliveryCategory;
  rvol: number | null;
  uTurnStatus: UTurnStatus | null;
  fundamentalCoverage: FundamentalCoverage;
  fundamentalFreshness: FundamentalFreshness;
  fetchedAtUtc: string;
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  ema21AboveEma44?: boolean | null;
  ema21Cross44Bullish?: boolean | null;
  resultDateStatus?: ResultDateStatus;
  resultDateUpdatedUtc?: string;
  quarterlyHistory?: QuarterlyFinancialPoint[];
  businessTrend?: PreResultBusinessTrend;
  priceAction?: PreResultPriceActionSummary;
  tradePlan?: PreResultTradePlan;
  setupBucket?: PreResultSetupBucket;
  opportunityScore?: number;
  dataConfidenceScore?: number;
  dataConfidenceLabel?: 'HIGH' | 'MODERATE' | 'LOW';
  opportunityBreakdown?: PreResultOpportunityScoreBreakdown;
  delivPer?: number | null;
  delivQtyRatio?: number | null;
  avgTurnover20DCr?: number | null;
  isT2tSeries?: boolean;
}

export interface CatalystScreenerResponse {
  asOfDate: string;
  priorityCounts: {
    within1m: number;
    within2m: number;
    within3m: number;
    total3m: number;
  };
  gateCounts: {
    passObservation: number;
    rejectNegativeResult: number;
    rejectNegativeDeals: number;
    rejectNo3mResult: number;
    pendingVerification: number;
  };
  bucketCounts?: {
    earlyOpportunity: number;
    preResultBuyingSetup: number;
    resultRiskAvoid: number;
  };
  sortBy?: PreResultSortBy;
  bulkBlockStats: {
    available: boolean;
    totalDeals30D: number;
    symbolsWithDeals: number;
    distinctDatesCount?: number;
    oldestDealDate?: string;
    latestDealDate?: string;
    lastSyncedUtc: string;
    note: string;
  };
  calendarStats: {
    scheduledUpcomingCount: number;
    lastSyncedUtc: string;
    scanning: boolean;
    processed: number;
    total: number;
  };
  rows: StockCatalystProfile[];
  total: number;
}

export interface UpcomingResultStockItem {
  symbol: string;
  companyName: string;
  sector: string;
  isIpo: boolean;
  nextResultDate: string;
  daysToResult: number | null;
  resultPriority: ResultPriorityTier;
  resultSource: string;
  isResultEstimate: boolean;
  resultDateStatus: ResultDateStatus;
  resultDateUpdatedUtc?: string;
  resultPolarity3M: 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN';
  result3MReason: string;
  rejectionGate: RejectionGateVerdict;
  profitGrowthPct: number | null;
  revenueGrowthPct: number | null;
  epsPrev: number | null;
  epsCurr: number | null;
  quarterlyHistory?: QuarterlyFinancialPoint[];
  businessTrend?: PreResultBusinessTrend;
  priceAction?: PreResultPriceActionSummary;
  tradePlan?: PreResultTradePlan;
  setupBucket?: PreResultSetupBucket;
  opportunityScore?: number;
  dataConfidenceScore?: number;
  dataConfidenceLabel?: 'HIGH' | 'MODERATE' | 'LOW';
  opportunityBreakdown?: PreResultOpportunityScoreBreakdown;
  closePrice: number;
  changePct: number | null;
  swingTier: SwingTier;
  deliveryCategory: DeliveryCategory;
  delivPer: number | null;
  rvol: number | null;
  delivQtyRatio: number | null;
  uTurnStatus: UTurnStatus | null;
  fundamentalCoverage: FundamentalCoverage;
  fundamentalFreshness: FundamentalFreshness;
  bulkBlockNetCr: number;
  bulkBlockDealsCount: number;
  bulkBlockSentiment?: BulkBlock30DSummary['sentiment'];
  bulkBlockTwoWayOffsetting?: boolean;
  orderWinsCount?: number;
  announcementsCount?: number;
  avgTurnover20DCr?: number | null;
  liquidityPass?: boolean;
  isT2tSeries?: boolean;
  rsi14?: number | null;
  atr14?: number | null;
  ema21?: number | null;
  ema44?: number | null;
  aboveEma21?: boolean | null;
  aboveEma44?: boolean | null;
  relativeStrengthNifty?: number | null;
  sectorRsPct?: number | null;
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  ema21AboveEma44?: boolean | null;
  ema21Cross44Bullish?: boolean | null;
  catalystStatus?: 'FILING_BACKED' | 'UNVERIFIED_SPIKE' | 'FILINGS_UNAVAILABLE' | 'NONE';
  avwapProxyState?: string | null;
  activeCapTier?: string | null;
}

export interface UpcomingResultObservationResponse {
  asOfDate: string;
  sortBy?: PreResultSortBy;
  totalUpcoming: number;
  total: number;
  counts: {
    within1m: number;
    within2m: number;
    within3m: number;
    beyond3m: number;
    positive3m: number;
    negative3m: number;
    unknown3m: number;
    swingOrDelivAb: number;
    earlyOpportunity?: number;
    preResultBuyingSetup?: number;
    resultRiskAvoid?: number;
    officialDateCount?: number;
    estimatedDateCount?: number;
    unavailableDateCount?: number;
  };
  items: UpcomingResultStockItem[];
}

export type TradeJournalSentiment = 'BULLISH' | 'NEUTRAL' | 'BEARISH';
export type TradeJournalAction = 'WATCHING' | 'ENTERED' | 'EXITED' | 'SKIPPED';

export interface TradeJournalEntry {
  id: string;
  symbol: string;
  tradeDate: string;
  action: TradeJournalAction;
  entryPrice: number | null;
  exitPrice: number | null;
  stopLoss: number | null;
  sentiment: TradeJournalSentiment;
  setupTag: string;
  entryExitNotes: string;
  sentimentNotes: string;
  lessonsLearned: string;
  pnlPct: number | null;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface WatchlistResponse {
  symbols: string[];
  items: ScreenerRow[];
  triggered: ScreenerRow[];
  triggeredCount: number;
}

export type MacroAvailability<T> = {
  available: boolean;
  value: T | null;
  statusLabel: string;
  detail: string;
  source: string;
  asOfDate: string;
};

export interface MarketRegimeSnapshot {
  fetchedAtUtc: string;
  regimeVerdict: 'PROCEED' | 'CAUTION_50_PCT' | 'HARD_STOP';
  positionSizeMultiplier: number; // 1.0 | 0.5 | 0
  regimeReasons: string[];
  indiaVix: MacroAvailability<number> & { changePct: number | null };
  dxy: MacroAvailability<number> & { change1mPct: number | null; bias: 'STRONG_RISK' | 'NEUTRAL' | 'WEAK_SUPPORTIVE' | 'DATA NOT AVAILABLE' };
  brentCrude: MacroAvailability<number> & { change1mPct: number | null; bias: 'SEVERE_RISK' | 'CAUTION' | 'NEUTRAL' | 'PROCEED' | 'DATA NOT AVAILABLE' };
  nifty50: MacroAvailability<number> & { return1mPct: number | null; return1wPct: number | null; aboveEma20: boolean | null };
  usdInr: MacroAvailability<number> & { change1mPct: number | null };
  mmiProxy: MacroAvailability<number> & { zone: string; isProxy: boolean };
  breadth200Dma: MacroAvailability<number> & { ema21BreadthPct: number | null };
  fiiDiiDaily: {
    available: boolean;
    fiiNetCr: number | null;
    diiNetCr: number | null;
    status: 'BOTH_SELLERS_STOP' | 'OK' | 'DATA NOT AVAILABLE';
    source: string;
    note: string;
  };
  fiiLongShortRatio: {
    available: boolean;
    value: number | null;
    status: 'FALLING_REDUCE' | 'OK' | 'DATA NOT AVAILABLE';
    source: string;
    note: string;
  };
}

export type NewsImpactCategory =
  | 'RBI_POLICY'
  | 'GEOPOLITICAL'
  | 'COMMODITY'
  | 'CURRENCY'
  | 'CORPORATE'
  | 'GLOBAL_MACRO'
  | 'GENERAL';

export type MacroClassificationBasis = 'EXPLICIT_EVENT_STATE_RULE' | 'KEYWORD_FALLBACK' | 'UNAVAILABLE';
export type MacroFreshnessStatus = 'FRESH' | 'STALE' | 'UNDATED' | 'FUTURE' | 'UNAVAILABLE';
export interface MacroClassificationProvenance {
  schemaVersion: 1;
  ruleId: string | null;
  ruleVersion: string;
  basis: MacroClassificationBasis;
  rationale: string;
  impactDirection: 'UNKNOWN';
  exposureMappingStatus: 'UNMAPPED';
}

export interface MacroNewsItem {
  title: string;
  url: string;
  source: string;
  publishedAtUtc: string;
  category: NewsImpactCategory;
  horizon: 'TEMPORARY' | 'STRUCTURAL';
  matchedRule: string;
  negativeSectors: string[];
  positiveSectors: string[];
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  classificationProvenance?: MacroClassificationProvenance;
  freshnessStatus?: MacroFreshnessStatus;
}

export interface SectorNewsImpactSummary {
  sector: string;
  positiveHits: number;
  negativeHits: number;
  netScore: number;
  bias: 'BOOST' | 'AVOID' | 'NEUTRAL';
  reasons: string[];
}

export interface MacroNewsDashboardResponse {
  regime: MarketRegimeSnapshot;
  feeds: Array<{ name: string; status: 'OK' | 'UNAVAILABLE'; count: number }>;
  geopoliticalAlerts: string[];
  dxyAvoidSectors: string[];
  dxyDefensiveSectors: string[];
  newsItems: MacroNewsItem[];
  sectorImpacts: SectorNewsImpactSummary[];
}

export type CheckGateStatus = 'PASS' | 'FAIL' | 'DATA NOT AVAILABLE';

export interface PiotroskiCheckItem {
  key: string;
  label: string;
  status: CheckGateStatus;
  detail: string;
}

export interface BotValuationSnapshot {
  epsTtm: number | null;
  bookValuePerShare: number | null;
  grahamNumber: number | null;
  grahamRatio: number | null;
  grahamZone: 'DEEP_VALUE' | 'FAIR_VALUE' | 'OVERVALUED' | 'DATA NOT AVAILABLE';
  fcfInr: number | null;
  sharesOutstanding: number | null;
  dcfIntrinsicPerShare: number | null;
  dcfZone: 'MARGIN_OF_SAFETY' | 'FAIR_OR_FULL' | 'DATA NOT AVAILABLE';
  evToEbitda: number | null;
  evToEbitda5YrAvg: number | null;
  evToEbitdaZone: string;
  evToEbitdaHistLabel?: string;
}

export interface BotStockAnalysis {
  symbol: string;
  companyName: string;
  sector: string;
  asOfDate: string;
  closePrice: number;
  isIpo?: boolean;
  series?: string;
  isT2tSeries?: boolean;
  settlementSeriesType?: 'EQ_NORMAL' | 'T2T_MANDATORY' | 'UNKNOWN' | 'OTHER';
  t2tDeliveryNote?: string | null;
  swingTier?: string;
  delivPer?: number | null;
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  paperTradingMode: boolean;
  dataCoverageNotes: string[];
  corporateActionSeam?: CorporateActionSeamSummary;
  phase1Regime: {
    verdict: MarketRegimeSnapshot['regimeVerdict'];
    reasons: string[];
  };
  phase2SectorMacroNews: {
    sector1mReturnPct: number | null;
    nifty1mReturnPct: number | null;
    sectorOutperformsNifty: boolean | null;
    newsBias: 'BOOST' | 'AVOID' | 'NEUTRAL';
    dxySectorFlag: 'AVOID' | 'DEFENSIVE_BUY' | 'NEUTRAL';
    brentFlag: MarketRegimeSnapshot['brentCrude']['bias'];
    flags: string[];
  };
  phase3Fundamentals: {
    hardRejectPass: boolean;
    hardRejectAvailableCount: number;
    hardRejectPassCount: number;
    hardRejectFailCount: number;
    hardRejectReasons: string[];
    piotroskiScore: number | null;
    piotroskiAvailable: number;
    piotroskiChecks: PiotroskiCheckItem[];
    roe3YrAvgPct: number | null;
    debtToEquity: number | null;
    interestCoverage: number | null;
    earningsQualityOcfNi: number | null;
    epsGrowthYoyPct: number | null;
    freeFloatMcapCr: number | null;
    gates: Array<{ label: string; valueText: string; threshold: string; status: CheckGateStatus }>;
    valuation: BotValuationSnapshot;
  };
  phase4Movement: {
    lookbackDays: number;
    days5To10Pct: number;
    days10To19Pct: number;
    days19PlusPct: number;
    downDays5To10Pct: number;
    downDays10To19Pct: number;
    downDays19PlusPct: number;
    burstPowerRaw: number | null;
    burstPowerNormalized: number | null;
    downwardBurstRaw: number | null;
    downwardBurstNormalized: number | null;
    netBurstRaw: number | null;
    netBurstNormalized: number | null;
    upwardBurstSharePct?: number | null;
    downwardBurstSharePct?: number | null;
    upwardBurstDaysPct?: number | null;
    downwardBurstDaysPct?: number | null;
    burstBias: 'UPWARD_DOMINANT' | 'BALANCED' | 'DOWNWARD_RISK' | 'DATA NOT AVAILABLE';
    burstPass: boolean | null;
    high52W: number | null;
    distFrom52wHighPct: number | null;
    within25PctOf52wHigh: boolean | null;
    relativeStrengthPctRank: number | null;
    rsPass: boolean | null;
    relativeStrengthNifty?: number | null;
    niftyRsStatus?: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  };
  periodicAnalysis: {
    supportResistance: {
      nearestSupport: number | null;
      nearestSupportLabel: string;
      supportDistPct: number | null;
      secondarySupport: number | null;
      secondarySupportLabel: string;
      nearestResistance: number | null;
      nearestResistanceLabel: string;
      resistanceDistPct: number | null;
      secondaryResistance: number | null;
      secondaryResistanceLabel: string;
      pivot: number | null;
      pivotS1: number | null;
      pivotR1: number | null;
      riskRewardToR1: number | null;
      low52W: number | null;
      high52W: number | null;
      positionStatus:
        | 'NEAR_SUPPORT'
        | 'BREAKOUT_ABOVE_R1'
        | 'NEAR_RESISTANCE'
        | 'MID_RANGE'
        | 'BELOW_SUPPORT'
        | 'DATA NOT AVAILABLE'
        | 'WAIT / UNVERIFIED_DISCONTINUITY';
      swingSupports: Array<{ price: number; date: string; label: string }>;
      swingResistances: Array<{ price: number; date: string; label: string }>;
    };
    sentiment: {
      daily: {
        timeframe: 'DAILY';
        status: 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'DATA NOT AVAILABLE';
        score: number | null;
        candlesCount: number;
        returnPct: number | null;
        returnLabel: string;
        emaShort: number | null;
        emaLong: number | null;
        emaShortLabel: string;
        emaLongLabel: string;
        aboveEmaShort: boolean | null;
        aboveEmaLong: boolean | null;
        rsi: number | null;
        reasons: string[];
      };
      weekly: {
        timeframe: 'WEEKLY';
        status: 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'DATA NOT AVAILABLE';
        score: number | null;
        candlesCount: number;
        returnPct: number | null;
        returnLabel: string;
        emaShort: number | null;
        emaLong: number | null;
        emaShortLabel: string;
        emaLongLabel: string;
        aboveEmaShort: boolean | null;
        aboveEmaLong: boolean | null;
        rsi: number | null;
        reasons: string[];
      };
      monthly: {
        timeframe: 'MONTHLY';
        status: 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'DATA NOT AVAILABLE';
        score: number | null;
        candlesCount: number;
        returnPct: number | null;
        returnLabel: string;
        emaShort: number | null;
        emaLong: number | null;
        emaShortLabel: string;
        emaLongLabel: string;
        aboveEmaShort: boolean | null;
        aboveEmaLong: boolean | null;
        rsi: number | null;
        reasons: string[];
      };
      bullishTimeframesCount: number;
      availableTimeframesCount: number;
      mtfAlignment: string;
    };
    periodicScore: {
      score: number | null;
      grade: 'STRONG_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'WEAK' | 'DATA NOT AVAILABLE';
      formulaText: string;
      definitionSummary: string;
      thresholdGuide: string;
      breakdown: Array<{
        label: string;
        weightPct: number;
        rawScore: number | null;
        weightedPoints: number | null;
        detail: string;
      }>;
    };
  };
  phase5Accumulation: {
    wyckoffSellingClimax: boolean | null;
    wyckoffSecondaryTest: boolean | null;
    wyckoffSpring: boolean | null;
    wyckoffSos: boolean | null;
    vcpDetected: boolean | null;
    vcpDetail: string;
    deliveryDailyPct: number | null;
    delivery5dAvgPct: number | null;
    rvol: number | null;
    aboveVwap: boolean | null;
    singleDayAvgPrice?: number | null;
    rollingVwap5D?: number | null;
    rollingVwap20D?: number | null;
    anchoredVwap20D?: number | null;
    aboveRollingVwap20D?: boolean | null;
    obvLatest?: number | null;
    obvChange20D?: number | null;
    obvTrend20D?: 'RISING' | 'FALLING' | 'FLAT' | 'DATA NOT AVAILABLE';
    isT2tSeries?: boolean;
    settlementSeriesType?: 'EQ_NORMAL' | 'T2T_MANDATORY' | 'UNKNOWN' | 'OTHER';
    t2tDeliveryNote?: string | null;
    bulkDealRepeatedPrints: number;
    bulkBlockConfirmation: {
      totalDeals30d: number;
      bulkBuyCount: number;
      bulkSellCount: number;
      blockBuyCount: number;
      blockSellCount: number;
      netValueCr: number;
      largestBuyDealCr: number | null;
      avgTurnover20DCr: number | null;
      sizeVsAdvPct: number | null;
      largePrintFlag: boolean;
      repeatedBuyClientName: string | null;
      repeatedBuyPrints: number;
      avgBuyDealPrice: number | null;
      recentRange20dHigh: number | null;
      priceContext: 'ABOVE_RANGE' | 'INSIDE_RANGE' | 'BELOW_RANGE' | 'NO_BUY_DEALS';
      confirmationStatus: 'CONFIRMED' | 'ACTIVE_WATCH' | 'SELL_PRESSURE' | 'NO_30D_DEALS';
      confirmationReason: string;
      totalBuyCr?: number;
      totalSellCr?: number;
      buyPct?: number;
      topBuyClients?: string[];
      topSellClients?: string[];
      unverifiedCount?: number;
      twoWayOffsetting?: boolean;
      twoWayReason?: string;
      sameClientTwoWayNames?: string[];
      exchanges?: Array<'NSE' | 'BSE'>;
      neverSoloBuyTrigger?: boolean;
      recentDeals: Array<{
        date: string;
        dealType: string;
        clientName: string;
        buySell: string;
        tradePrice: number;
        valueCr: number;
        exchange?: 'NSE' | 'BSE';
        verificationStatus?: 'VERIFIED' | 'UNVERIFIED';
      }>;
    };
    promoterHoldingPct: number | null;
    fiiHoldingPct: number | null;
    diiHoldingPct: number | null;
    smartMoneyTotalPct: number | null;
    fiiDiiMultiQuarterTrend: 'INCREASING' | 'DECREASING' | 'FLAT / MIXED' | 'DATA NOT AVAILABLE';
    fiiDiiTrendDetail?: string;
    fiiDiiQuarterSeries?: Array<{
      period: string;
      promoterPct: number | null;
      fiiPct: number | null;
      diiPct: number | null;
      mfPct?: number | null;
    }>;
    promoterPledgePct: number | null;
    asOfQuarter?: string | null;
    shareholdingStale?: boolean | null;
    institutionalLimitationNote: string;
  };
  phase6EntryTriggers: {
    ema9: number | null;
    ema20: number | null;
    ema21: number | null;
    ema44: number | null;
    ema50: number | null;
    ema200: number | null;
    ema21AboveEma44?: boolean | null;
    ema21Cross44Bullish?: boolean | null;
    ema21Cross44DaysAgo?: number | null;
    rsi14: number | null;
    macdHistogram: number | null;
    bbLower: number | null;
    trendAligned20_50_200: boolean | null;
    fastSignalsTriggered: string[];
    anyFastEntryTriggered: boolean;
    gapUpPct: number | null;
    gapUpSkip: boolean;
  };
  phase7Risk: {
    entryPrice: number;
    stopLoss: number;
    stopPct: number;
    target15Pct: number;
    target25Pct: number;
    suggestedPositionSizePct: number;
    trailingBreakevenTriggerPrice: number;
  };
  phase8TopWarnings: {
    fundamentalOvervalued: boolean;
    technicalOverheated: boolean;
    distributionFlatHighDeliv: boolean;
    warnings: string[];
  };
  scoring: {
    totalScore: number;
    verdict: 'STRONG BUY' | 'BUY (75% SIZE)' | 'BUY (50% SIZE)' | 'WATCHLIST' | 'HARD REJECT' | 'WAIT';
    baseScore: number;
    breakdown: Array<{ label: string; points: number; active: boolean; note: string }>;
  };
  newsBadge?: {
    hasAnnouncement: boolean;
    label: string;
    headlineCount: number;
    hasRiskAlert: boolean;
  };
}

export type NewsDateStatus = 'VERIFIED' | 'UNDATED' | 'UNVERIFIED';

export interface StockLiveNewsItem {
  id: string;
  headline: string;
  source: string;
  publishedAt: string | null;
  dateIso: string;
  fetchedAtUtc?: string;
  dateStatus?: NewsDateStatus;
  ageDays?: number | null;
  isFresh?: boolean;
  url: string;
  kind: 'NEWS' | 'ANNOUNCEMENT';
  announcementTag?: string;
  isRiskAlert: boolean;
  classification?: NewsClassificationLabel;
  verificationStatus?: NewsVerificationStatus;
  negatedRiskCleared?: boolean;
  deduplicatedSources?: string[];
}

export type StockNewsProviderStatusCode =
  | 'SUCCESS_WITH_ITEMS'
  | 'SUCCESS_EMPTY'
  | 'PARTIAL'
  | 'FAILED'
  | 'NOT_APPLICABLE'
  | 'SKIPPED';

export interface StockNewsProviderStatus {
  provider: string;
  status: StockNewsProviderStatusCode;
  itemCount: number;
  required: boolean;
  fetchedAtUtc: string;
}

export interface StockLiveNewsResponse {
  symbol: string;
  companyName: string;
  cacheDateIst: string;
  coverageVersion?: number;
  coverageComplete?: boolean;
  retryAfterUtc?: string | null;
  providerStatuses?: StockNewsProviderStatus[];
  fetchedAtUtc: string;
  providerUsed: string;
  hasRecentAnnouncement: boolean;
  recentAnnouncementLabel: string;
  hasRiskAlert: boolean;
  items: StockLiveNewsItem[];
}

export interface BotBacktestTrade {
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  returnPct: number;
  outcome: 'TARGET' | 'STOP' | 'TIME_EXIT';
  phaseSet: string;
  inSample: boolean;
}

export interface BotBacktestPhaseMetrics {
  label: string;
  trades: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  profitFactor: number | null;
  maxDrawdownPct: number | null;
  sharpeRatio: number | null;
  compoundedReturnPct: number | null;
}

export interface BotBacktestReport {
  symbol: string;
  paperTradingMode: boolean;
  dataSource: string;
  fromDate: string;
  toDate: string;
  totalSessions: number;
  splitDate: string;
  params: {
    holdDays: number;
    stopPct: number;
    targetPct: number;
  };
  overall: BotBacktestPhaseMetrics;
  inSample: BotBacktestPhaseMetrics;
  outOfSample: BotBacktestPhaseMetrics;
  phaseAblation: BotBacktestPhaseMetrics[];
  recentTrades: BotBacktestTrade[];
  corporateActionSeam?: CorporateActionSeamSummary;
}

export interface LiveStockQuote {
  available: boolean;
  symbol: string;
  tickerUsed: string;
  livePrice: number | null;
  prevClose: number | null;
  changePct: number | null;
  dayOpen?: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  marketTimeIst: string;
  marketState: string;
  lastUpdated?: string | null;
  marketTimestampSec?: number | null;
  marketDateIst?: string | null;
  systemDateIst?: string;
  isLive?: boolean;
  isStale?: boolean;
  isMarketClosed?: boolean;
  quoteAgeMinutes?: number | null;
  staleReason?: string | null;
  source: string;
  note: string;
  preOpenIep?: number | null;
  preOpenChangePct?: number | null;
  preOpenVolume?: number | null;
}

export type PaperTradeStatus = 'OPEN' | 'CLOSED';

export interface PaperTradeChargesBreakdown {
  buyTurnover: number;
  sellTurnover: number;
  totalTurnover: number;
  brokerage: number;
  stt: number;
  exchangeTxnCharges: number;
  sebiCharges: number;
  stampDuty: number;
  gst: number;
  dpCharges: number;
  totalCharges: number;
  buySideCharges?: number;
  sellSideCharges?: number;
  buyLeg?: {
    brokerage: number;
    stt: number;
    exchangeTxnCharges: number;
    sebiCharges: number;
    stampDuty: number;
    gst: number;
    dpCharges: number;
    total: number;
  };
  sellLeg?: {
    brokerage: number;
    stt: number;
    exchangeTxnCharges: number;
    sebiCharges: number;
    stampDuty: number;
    gst: number;
    dpCharges: number;
    total: number;
  };
  brokerageModel?: string;
  assumptionsDisclosed?: string[];
}

export interface PaperTrade {
  id: string;
  symbol: string;
  sector: string;
  strategyTag: string;
  status: PaperTradeStatus;
  quantity: number;
  entryDate: string;
  entryPrice: number;
  entryPriceSource: 'LIVE_YAHOO' | 'NSE_EOD' | 'MANUAL';
  stopLoss: number | null;
  targetPrice: number | null;
  exitDate: string | null;
  exitPrice: number | null;
  exitPriceSource: 'LIVE_YAHOO' | 'NSE_EOD' | 'MANUAL' | null;
  /** Gross price difference: (exitPrice - entryPrice) * quantity */
  grossPnlInr?: number | null;
  grossPnlPct?: number | null;
  /** Total transaction costs & statutory taxes */
  totalChargesInr?: number | null;
  charges?: PaperTradeChargesBreakdown | null;
  /** Net P&L = Gross P&L - totalCharges */
  netPnlInr?: number | null;
  netPnlPct?: number | null;
  grossRMultiple?: number | null;
  netRMultiple?: number | null;
  /** Realized P&L: set to Net P&L for closed positions */
  realizedPnlInr: number | null;
  realizedPnlPct: number | null;
  rMultiple: number | null;
  notes: string;
  setupMetadata?: PaperTradeSetupMetadata | null;
  createdAtUtc: string;
  closedAtUtc: string | null;
}

export interface PaperTradeSetupMetadata {
  sourceModule: 'NO_CHASE_WAVE_RADAR' | 'V8_SCREENER' | 'OTHER';
  qualityTier?: string | null;
  swingTier?: string | null;
  setupType?: string | null;
  buyZoneLow?: number | null;
  buyZoneHigh?: number | null;
  maxChaseCap?: number | null;
  isDoNotChase?: boolean;
  rewardRiskRatio?: number | null;
  baseScore?: number | null;
  relativeStrengthNifty?: number | null;
  niftyRsStatus?: string | null;
  niftyTrendStatus?: string | null;
  volumeDryUpStatus?: string | null;
  recent5dAvgVolRatio?: number | null;
  consolidationRange5dPct?: number | null;
  deliveryCategory?: string | null;
}

export interface PaperTradeMarked extends PaperTrade {
  currentPrice: number | null;
  currentPriceSource: 'LIVE_YAHOO' | 'NSE_EOD' | 'MANUAL' | 'DATA NOT AVAILABLE';
  currentPriceTimestamp?: string | null;
  currentPriceIsStale?: boolean;
  currentPriceIsLive?: boolean;
  currentPriceIsMarketClosed?: boolean;
  unrealizedPnlInr: number | null;
  unrealizedPnlPct: number | null;
}

export interface PaperStrategyStat {
  strategyTag: string;
  totalTrades: number;
  openTrades: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  capitalDeployedInr: number;
  closedCapitalInr: number;
  totalGrossPnlInr?: number;
  totalChargesInr?: number;
  netRealizedPnlInr?: number;
  realizedPnlInr: number;
  unrealizedPnlInr: number;
  netPnlInr: number;
  roiPct: number | null;
  avgReturnPct: number | null;
  avgRMultiple: number | null;
  profitFactor: number | null;
  profitFactorIsInfinite: boolean;
  openMtmComplete: boolean;
}

export interface PaperPortfolioSummary {
  trades: PaperTradeMarked[];
  stats: {
    totalTrades: number;
    openCount: number;
    closedCount: number;
    wins: number;
    losses: number;
    winRatePct: number | null;
    totalGrossPnlInr?: number;
    totalChargesInr?: number;
    netRealizedPnlInr?: number;
    totalRealizedPnlInr: number;
    totalUnrealizedPnlInr: number;
    netPnlInr: number;
    avgReturnPct: number | null;
    avgWinPct: number | null;
    avgLossPct: number | null;
    avgRMultiple: number | null;
    profitFactor: number | null;
    profitFactorIsInfinite: boolean;
    openCapitalInr: number;
    closedInvestedCapitalInr: number;
    totalInvestedCapitalInr: number;
    realizedRoiPct: number | null;
    totalRoiPct: number | null;
    openMtmComplete: boolean;
  };
  byStrategy: PaperStrategyStat[];
}

export interface RecommendedStockPick {
  symbol: string;
  companyName: string;
  sector: string;
  eodClose: number;
  livePrice: number | null;
  liveChangePct: number | null;
  liveLastUpdated?: string | null;
  liveMarketTimeIst?: string;
  liveMarketDateIst?: string | null;
  liveMarketState?: string;
  liveIsStale?: boolean;
  botScore: number;
  botVerdict: BotStockAnalysis['scoring']['verdict'];
  confluenceScore: number;
  tier: 'ALL_FILTER_PASS' | 'HIGH_CONFLUENCE_WATCH';
  filtersPassed: string[];
  filtersFailedOrMissing: string[];
  entryPrice: number;
  stopLoss: number;
  target15Pct: number;
  target25Pct: number;
  suggestedSizePct: number;
  delivPer: number | null;
  avgDeliv5D: number | null;
  rvol: number | null;
  uTurnStatus: string | null;
  swingTier: string;
  isIpo?: boolean;
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  ema21AboveEma44?: boolean | null;
  ema21Cross44Bullish?: boolean | null;
  aiResearchBrief: {
    headline: string;
    fundamentalVerdict: string;
    technicalSetup: string;
    macroNewsContext: string;
    riskPlan: string;
    dataGaps: string;
  };
}

export interface RecommendedStocksResponse {
  generatedAtUtc: string;
  /** Top pre-score candidate count submitted for bot analysis (up to 20). */
  scannedUniverseCount: number;
  /** Number of candidate bot analyses that completed successfully. */
  successfullyAnalyzedCount: number;
  /** ALL_FILTER_PASS count among the returned/displayed picks only. */
  strictPassCount: number;
  regimeVerdict: string;
  picks: RecommendedStockPick[];
}

export type T1T2DailyPresenceStatus = 'DAILY_REPEAT' | 'NEW_TODAY' | 'YESTERDAY_ONLY' | 'WAIT_FOR_DATA';

export interface T1T2DailyReportItem {
  symbol: string;
  companyName: string;
  sector: string;
  isIpo: boolean;
  listingDate: string;
  sessionsCount: number;
  todayTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' | 'NONE' | 'WAIT_FOR_DATA';
  yesterdayTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' | 'NONE' | 'WAIT_FOR_DATA';
  presenceStatus: T1T2DailyPresenceStatus;
  consecutiveDays: number;
  daysSeenInHistory: number;
  datesAppeared: string[];
  scannerEodClose: number;
  yesterdayEodClose: number | null;
  eodChangePct: number | null;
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
  uTurnStatus: UTurnStatus | null;
  fundamentalCoverage: FundamentalCoverage;
  fundamentalFreshness: FundamentalFreshness;
  livePrice: number | null;
  liveVsScannerEodPct: number | null;
  liveVsScannerEodInr: number | null;
  liveLastUpdated?: string | null;
  liveMarketTimeIst?: string;
  liveMarketDateIst?: string | null;
  liveMarketState?: string;
  liveIsStale?: boolean;
  liveSourceNote: string;
  marketCapCr?: number | null;
  marketCapCategory?: MarketCapCategory;
  ema21AboveEma44?: boolean | null;
  ema21Cross44Bullish?: boolean | null;
}

export interface T1T2DailyReportResponse {
  recentHistoryComplete?: boolean;
  todayDate: string;
  yesterdayDate: string | null;
  memorizedDates: string[];
  counts: {
    todayTotal: number | null;
    todayT1: number | null;
    todayT2: number | null;
    todayIpoCount: number | null;
    yesterdayTotal: number | null;
    dailyRepeatCount: number | null;
    newTodayCount: number | null;
    yesterdayOnlyCount: number | null;
  };
  items: T1T2DailyReportItem[];
}

export interface StrategyAdvisorParams {
  zoneTolerancePct: 2 | 3;
  minDeliveryPct: number;
  minRvol: number;
  minUpwardBurst: number;
  blockDistributionTrend: boolean;
}

export interface StrategyAdvisorParameterCheck {
  parameter: string;
  userRule: string;
  actualValue: string;
  status: 'PASS' | 'FAIL' | 'WATCH' | 'MISSING';
}

export interface AiStrategyAdvisorResult {
  symbol: string;
  recommendation: 'BUY' | 'HOLD' | 'AVOID';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  uTurnViability:
    | 'HIGH_VIABILITY'
    | 'MODERATE_VIABILITY'
    | 'LOW_VIABILITY'
    | 'NO_EPS_DROP_SETUP';
  executiveSummary: string;
  livePriceVsUTurnAnalysis: string;
  epsDropAssessment: string;
  burstProfileAssessment: string;
  actionPlan: string;
  keyRisks: string[];
  parameterAlignment: StrategyAdvisorParameterCheck[];
  snapshotMetrics: {
    eodDate: string;
    eodClose: number;
    livePrice: number | null;
    liveVsEodPct: number | null;
    uTurnTarget: number | null;
    zoneLow: number | null;
    zoneHigh: number | null;
    uTurnStatus: string;
    epsPrev: number | null;
    epsCurr: number | null;
    epsDrop: number | null;
    epsDropPct: number | null;
    avgPeRatio: number | null;
    burstProfileCategory: string;
    upwardBurstNorm: number | null;
    downwardBurstNorm: number | null;
    netBurstNorm: number | null;
    delivPer: number | null;
    rvol: number | null;
    periodicScore: number | null;
    periodicGrade: string;
    nearestSupport: number | null;
    nearestResistance: number | null;
  };
  model: string;
  generatedAtUtc: string;
}

export type CatalystSentimentLabel = 'BULL' | 'BEAR' | 'NEUTRAL';

export interface CorporateFilingHeadline {
  id: string;
  date: string;
  publishedAt?: string | null;
  dateStatus?: NewsDateStatus;
  ageDays?: number | null;
  isFresh?: boolean;
  source: 'BSE Filing' | 'NSE Filing' | 'NSE XBRL';
  category: string;
  headline: string;
  details: string;
  url: string;
  classification?: NewsClassificationLabel;
  isRiskAlert?: boolean;
  negatedRiskCleared?: boolean;
  deduplicatedSources?: string[];
}

export interface CatalystSentimentBullet {
  sentiment: CatalystSentimentLabel;
  topic: string;
  summary: string;
}

export interface CatalystNewsResponse {
  symbol: string;
  companyName: string;
  fetchedAtUtc: string;
  fromCache: boolean;
  filings: CorporateFilingHeadline[];
  overallSentiment: CatalystSentimentLabel | null;
  sentimentBullets: CatalystSentimentBullet[];
  aiModel: string | null;
  aiError: string | null;
}

export interface AiGroundingSource {
  title: string;
  url: string;
}

export interface AiResearchChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface AiResearchQueryResponse {
  answer: string;
  model: string;
  generatedAtUtc: string;
  attachedSymbol: string | null;
  attachedContextType: 'STOCK' | 'MARKET_OVERVIEW' | 'NONE';
  webSearchQueries: string[];
  groundingSources: AiGroundingSource[];
}

export type StrongFundamentalSectorType = 'FINANCIAL' | 'NON_FINANCIAL';

export type StrongFundamentalGateStatus =
  | 'STRONG_PASS'
  | 'WATCH_PARTIAL'
  | 'FAIL_WEAK'
  | 'UNVERIFIED_BLOCKED';

export interface StrongFundamentalGateResult {
  symbol: string;
  sectorType: StrongFundamentalSectorType;
  sectorReason: string;
  status: StrongFundamentalGateStatus;
  qualityScore: number;
  passedRules: string[];
  failedRules: string[];
  missingRules: string[];
  exemptedRules: string[];
  reasons: string[];
  isDebtFree: boolean;
  hasValidSource: boolean;
  hasQuarantinedYahooOnly: boolean;
  pledgeRiskFlag: boolean;
  quartersEvaluated: number;
  profitableQuarters4Q: number;
  summary: string;
}

export interface ScreenerBulkScreenRow {
  symbol: string;
  screenerCompanyId: string;
  companyName: string;
  screenerUrl: string;
  currentPrice: number | null;
  trailingPE: number | null;
  marketCapCr: number | null;
  dividendYieldPct: number | null;
  netProfitQtrCr: number | null;
  profitGrowthPct: number | null;
  salesQtrCr: number | null;
  revenueGrowthPct: number | null;
  rocePct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  promoterHoldingPct: number | null;
  promoterPledgePct: number | null;
  fetchedAtUtc: string;
}

export interface FundamentalVaultEntry {
  symbol: string;
  companyName: string;
  series: string;
  closePrice: number;
  avgTurnover20DCr: number | null;
  marketCapCr: number | null;
  marketCapCategory: MarketCapCategory;
  providerSector: string;
  sectorType: StrongFundamentalSectorType;
  strongStatus: StrongFundamentalGateStatus;
  qualityScore: number;
  roePct: number | null;
  rocePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowInr: number | null;
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  trailingPE: number | null;
  promoterHoldingPct: number | null;
  fiiHoldingPct: number | null;
  diiHoldingPct: number | null;
  mfHoldingPct: number | null;
  promoterPledgePct: number | null;
  nextEarningsDate: string;
  resultDateStatus: ResultDateStatus;
  resultDateSource: string;
  fundamentalSources: string[];
  hasDeep4Q: boolean;
  isQuarantinedYahoo: boolean;
  passedRules: string[];
  failedRules: string[];
  missingRules: string[];
  exemptedRules: string[];
  summary: string;
}

export interface FundamentalVaultSummary {
  refDateIso: string;
  minAvgTurnoverCr: number;
  liquidUniverseCount: number;
  seededCount: number;
  deepVerifiedCount: number;
  missingVerifiedCount: number;
  quarantinedYahooOnlyCount: number;
  strongPassCount: number;
  watchPartialCount: number;
  failWeakCount: number;
  unverifiedBlockedCount: number;
  financialCount: number;
  nonFinancialCount: number;
  officialResultDatesCount: number;
  estimatedResultDatesCount: number;
  lastBulkSeedAtUtc: string;
  lastCalendarSyncAtUtc: string;
  rows: FundamentalVaultEntry[];
  total: number;
}

export interface OfficialResultCalendarSyncResult {
  refDateIso: string;
  syncedAtUtc: string;
  nseBoardMeetingsFetched: number;
  bseCalendarFetched: number;
  officialDatesMatched: number;
  updatedOverridesCount: number;
  updatedCatalystCacheCount: number;
  matchedSymbolsSample: Array<{
    symbol: string;
    date: string;
    source: string;
  }>;
  warnings: string[];
}

// ============================================================================
// Phase 3: Unified "My Swing Radar" Engine Types
// ============================================================================

export type SwingRadarSetupType =
  | 'U_TURN_BOTTOM'
  | 'PULLBACK_IN_UPTREND'
  | 'TIGHT_BASE_BREAKOUT';

export type SwingRadarActionStance =
  | 'BUY_IN_ZONE'
  | 'WAIT_PULLBACK'
  | 'DO_NOT_CHASE'
  | 'AVOID_RESULT_RISK'
  | 'RED_FLAG_BLOCKED';

export interface SwingRadarExitPlaybookStep {
  stage: 1 | 2 | 3;
  triggerPrice: number;
  rewardLabel: string;
  sellPct: number;
  trailStopTo: string;
}

export interface SwingRadarTradePlan {
  entryLow: number;
  entryHigh: number;
  idealEntry: number;
  stopLoss: number;
  target1: number;
  target2: number;
  target2RewardRisk: number;
  target3: number;
  target3RewardRisk: number;
  scaleInTriggerPrice: number;
  scaleInNote: string;
  riskRewardRatio: number;
  riskPerShare: number;
  suggestedQuantity: number;
  baseSuggestedQuantity?: number;
  positionSizeMultiplier?: number;
  riskPctUsed?: number;
  maxRiskInr?: number;
  capitalRequired: number;
  holdingWindow: string;
  exitPlaybook?: SwingRadarExitPlaybookStep[];
}

export interface SwingRadarUpcomingResult {
  date: string;
  daysToResult: number;
  status: ResultDateStatus;
  source: string;
  isImminentRisk: boolean;
  isPreResultTailwind: boolean;
  note: string;
}

export interface SwingRadarCatalystArticle {
  dateIso: string;
  kind: 'ANNOUNCEMENT' | 'NEWS' | 'BULK_BLOCK_DEAL';
  title: string;
  source: string;
  url?: string;
  sentiment?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
}

export interface SwingRadarCatalystMeta {
  orderWins: string[];
  positiveCatalysts: string[];
  riskWarnings: string[];
  hasPositiveOrderWin: boolean;
  hasRedFlagRisk: boolean;
  recentItems?: SwingRadarCatalystArticle[];
}

export interface SwingRadarGeopoliticalImpact {
  bias: 'BOOST' | 'AVOID' | 'NEUTRAL';
  reason: string;
}

export interface SwingRadarWeeklyAlignment {
  weeklyClose: number | null;
  weeklyEma20: number | null;
  aboveWeeklyEma20: boolean | null;
  weeklyEma20Rising: boolean | null;
  weeklyTrend: 'UPTREND' | 'RECOVERY' | 'DOWNTREND' | 'UNKNOWN';
  weeklyChangePct: number | null;
  weeksEvaluated: number;
}

export interface SwingRadarContractionMeta {
  status: 'DRY_UP_AND_TIGHT' | 'VOLUME_DRY_UP' | 'TIGHT_RANGE' | 'NORMAL_ACTIVITY' | 'INSUFFICIENT_DATA';
  recent5dAvgVolRatio: number | null;
  rangeContractionRatio: number | null;
  consolidationRange5dPct: number | null;
  insideBarCount5d: number;
  isTrueVcp: boolean;
}

export interface SwingRadarOwnershipMeta {
  promoterPct: number | null;
  promoterDeltaPct: number | null;
  fiiPct: number | null;
  fiiDeltaPct: number | null;
  diiPct: number | null;
  diiDeltaPct: number | null;
  mfPct: number | null;
  mfDeltaPct: number | null;
  latestQuarterLabel: string | null;
}

export interface SwingRadarBacktestMeta {
  sampleCount: number;
  winRatePct: number | null;
  avgReturn10dPct: number | null;
  status: 'VERIFIED' | 'INSUFFICIENT_DATA';
  sampleFlag?: 'OK' | 'LOW_SAMPLE' | 'UNVERIFIED';
  catalystWinRatePct: number | null;
  catalystSamples: number | null;
  catalystSampleFlag?: 'OK' | 'LOW_SAMPLE' | 'UNVERIFIED';
}

export interface SwingRadarItem {
  fundamentalDetails?: {
    eps: number | null;
    period: string;
    ttm: number | null;
    roePeriod?: string;
    rocePeriod?: string;
  };
  symbol: string;
  companyName: string;
  series: string;
  closePrice: number;
  changePct: number | null;
  avg20dVolume?: number | null;
  avgTurnover20DCr: number | null;
  marketCapCr: number | null;
  marketCapCategory: MarketCapCategory;
  providerSector: string;
  setupType: SwingRadarSetupType;
  matchedSetups?: SwingRadarSetupType[];
  setupTitle: string;
  setupDescription: string;
  confidenceScore: number;
  actionStance: SwingRadarActionStance;
  actionReason: string;
  fundamentalStatus: StrongFundamentalGateStatus;
  fundamentalQualityScore: number;
  fundamentalSummary: string;
  isDebtFree: boolean;
  roePct: number | null;
  rocePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowInr: number | null;
  promoterHoldingPct: number | null;
  fiiHoldingPct?: number | null;
  diiHoldingPct?: number | null;
  mfHoldingPct?: number | null;
  promoterPledgePct: number | null;
  rvol: number | null;
  delivPer: number | null;
  delivQtyRatio: number | null;
  deliveryMean5?: number | null;
  aStreak21?: number | null;
  bStreak21?: number | null;
  dailyGt60Count?: number;
  valid30dSessions?: number;
  deliveryCategory: DeliveryCategory;
  clv: number | null;
  rsi14: number | null;
  ema21: number | null;
  ema44: number | null;
  ema200?: number | null;
  distFromEma21Pct: number | null;
  distFrom35dHighPct: number | null;
  priceCrossEma21?: boolean | null;
  ema21RetestBounce?: boolean | null;
  priceCrossEma44?: boolean | null;
  ema44RetestBounce?: boolean | null;
  priceEmaTags?: PriceEmaSignalTag[];
  uTurnStatus?: UTurnStatus | null;
  isVolumeCompressed: boolean;
  compressionDetail: string;
  relativeStrengthScore: number | null;
  relativeStrengthLabel: string;
  rs1mPct?: number | null;
  rs3mPct?: number | null;
  stockReturn1mPct?: number | null;
  stockReturn3mPct?: number | null;
  sectorRank?: number | null;
  sectorTotal?: number | null;
  sectorAvgReturn1mPct?: number | null;
  isSectorLeader?: boolean;
  contraction?: SwingRadarContractionMeta;
  weeklyAlignment?: SwingRadarWeeklyAlignment;
  ownership?: SwingRadarOwnershipMeta;
  historicalBacktest?: SwingRadarBacktestMeta;
  tradePlan: SwingRadarTradePlan | null;
  upcomingResult?: SwingRadarUpcomingResult;
  catalystsAndAnnouncements: SwingRadarCatalystMeta;
  geopoliticalSectorImpact?: SwingRadarGeopoliticalImpact;
  valuationStatus?: 'DEEP_VALUE' | 'FAIR_VALUE' | 'OVERVALUED_PEAK' | 'UNKNOWN';
  trailingPe?: number | null;
  pegRatio?: number | null;
  hybridSignal?: 'HYBRID_BOTTOM_ACCUMULATION' | 'HYBRID_TOP_DISTRIBUTION' | 'NONE';
  sectorRrgQuadrant?: RrgQuadrant | null;
  sectorRrgWeeklyQuadrant?: RrgQuadrant | 'INSUFFICIENT_HISTORY' | null;
  sectorRankDelta?: number | null;
  sectorTurnoverShareShiftPp?: number | null;
  catalystTag?:
    | 'BULL_NEWS_CATALYST'
    | 'VERIFIED_BULK_BUY'
    | 'BULK_MIXED_CHURN'
    | 'BEAR_NEWS_RISK'
    | 'VERIFIED_BULK_SELL'
    | 'NEUTRAL_FILING_ONLY'
    | 'UPCOMING_RESULT'
    | 'NO_CATALYST';
  fomoExtendedAbove6Pct?: boolean;
  overextensionFlag?: 'OVEREXTENDED_NO_CHASE' | 'OK' | 'UNAVAILABLE';
  brainDiagnostic?: {
    symbol: string;
    asOfDate: string;
    effectiveConfidenceCap: number | null;
    diagnosticTier?: 'HIGHEST_QUALITY_SHADOW' | 'FNO_SHADOW_CAPPED' | 'STANDARD';
    policyNote?: string;
    sectorQuadrant?: 'LEADING' | 'IMPROVING' | 'WEAKENING' | 'LAGGING' | 'UNAVAILABLE';
    sectorQuadrantWeekly?: 'LEADING' | 'IMPROVING' | 'WEAKENING' | 'LAGGING' | 'INSUFFICIENT_HISTORY';
    catalystTag?:
      | 'BULL_NEWS_CATALYST'
      | 'VERIFIED_BULK_BUY'
      | 'BULK_MIXED_CHURN'
      | 'BEAR_NEWS_RISK'
      | 'VERIFIED_BULK_SELL'
      | 'NEUTRAL_FILING_ONLY'
      | 'UPCOMING_RESULT'
      | 'NO_CATALYST';
    fomoExtendedAbove6Pct?: boolean;
    trapFlags?: string[];
    emotionProxy?: {
      tags: string[];
      martingaleBlocked: true;
      cautionNote: string;
    };
    observationVerdict: {
      status: 'SHADOW_UNVERIFIED' | 'PROVEN_READY' | 'QUARANTINED';
      shadowConfidenceCap: number | null;
      reason: string;
    };
  };
  weekendCatalystCount?: number;
  weekendCatalystHeadline?: string | null;
  weekendCatalystSentiment?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | null;
  sympathyWatchReason?: string | null;
  universeTag?: 'NIFTY_500' | 'NON_500' | 'UNVERIFIED';
  isFno?: boolean | null;
  displayLabel?: '[F&O]' | '[N500-CASH]' | '[NON-500]' | '[UNVERIFIED]';
  universePitStatus?: 'PIT_ALIGNED' | 'PIT_UNVERIFIED';
  membershipAsOfDate?: string | null;
  expiryWeekReminder?: string | null;
}

export interface SwingRadarSummary {
  fundamentalDecisions?: {
    symbol: string;
    status: StrongFundamentalGateStatus;
    measured: number;
    passed: number;
    failedRules: string[];
    missingRules: string[];
  }[];
  refDateIso: string;
  regimeVerdict: 'DEPLOY' | 'CAUTION_50_PCT' | 'HARD_STOP';
  regimeBadgeText: string;
  regimeReasons: string[];
  marketRegime: MarketRegimeSnapshot;
  geopoliticalAlerts: string[];
  headwindSectors: string[];
  tailwindSectors: string[];
  counts: {
    totalLiquidUniverse: number;
    strongFundamentalPass: number;
    activeActionableSetups: number;
    uTurnCount: number;
    pullbackCount: number;
    breakoutCount: number;
    resultRiskBlocked: number;
    redFlagBlocked: number;
    nifty500Universe?: number;
    fnoCount?: number;
    n500CashCount?: number;
    excludedNonN500?: number;
    excludedQuarantined?: number;
    excludedEventRisk?: number;
  };
  universeMeta?: {
    scope: 'NIFTY_500' | 'ALL_LIQUID';
    pitStatus: 'PIT_ALIGNED' | 'PIT_UNVERIFIED';
    membershipAsOfDate: string | null;
    fnoExpiryColumn: string | null;
  };
  filteredTotal?: number;
  filteredCounts?: {
    total: number;
    activeActionableSetups: number;
    uTurnCount: number;
    pullbackCount: number;
    breakoutCount: number;
    fnoCount?: number;
    n500CashCount?: number;
  };
  setupWinRates?: Partial<
    Record<
      SwingRadarSetupType,
      { sampleCount: number; winRatePct: number | null; avgReturn10dPct: number | null }
    >
  >;
  weekendCatalystSummary?: {
    sessionWindow: MarketSessionWindow;
    weekendCount: number;
    materialCount: number;
    boostSectors: string[];
    headwindSectors: string[];
  };
  items: SwingRadarItem[];
  lastUpdatedUtc: string;
}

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
  fundamentalStatus: StrongFundamentalGateStatus;
  isDebtFree: boolean;
  operatingCashFlowInr: number | null;
  avgTurnover20DCr: number | null;
  delivPer: number | null;
  eodClose: number;
  prevClose: number;
  ema21: number;
  ema44: number | null;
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
  distFromEma21Pct: number | null;
  distFromEma44Pct: number | null;
  livePriceCrossEma21: boolean;
  livePriceCrossEma44: boolean;
  liveEma21RetestBounce: boolean;
  liveEma44RetestBounce: boolean;
  isInPullbackZone: boolean;
  primaryLiveTrigger: LiveEmaTriggerType;
  liveSignalLabel: string;
  liveSignalDescription: string;
  candlePattern: LiveCandlePattern;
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
  liveVolumePace: {
    projectedDayVolume: number | null;
    projectedRvol: number | null;
    pacingFactor: number | null;
    volumeStatus: 'SURGING' | 'ABOVE_AVERAGE' | 'NORMAL' | 'QUIET' | 'BASELINE_UNAVAILABLE' | 'MARKET_CLOSED' | 'WAIT_FOR_MARKET';
    statusBadge: string;
    note: string;
  };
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
  sectorRegime: 'LEADING' | 'IMPROVING' | 'NEUTRAL' | 'LAGGING' | null;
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

export type LiveSectorFilterMode = 'ALL' | 'BULLISH_ONLY' | 'LEADING_ONLY';

export interface LiveBullishSectorSummary {
  sector: string;
  regime: 'LEADING' | 'IMPROVING' | 'NEUTRAL' | 'LAGGING';
  rrgQuadrant: RrgQuadrant | null;
  rotationScore: number;
  breadthPct: number;
  avgChangePct: number;
  rankCurrent: number | null;
  rankDelta: number | null;
  candidateCount: number;
}

export interface LiveEmaScannerResponse {
  refDateIso: string;
  generatedAtIso: string;
  isOpeningNoiseWindow: boolean;
  openingNoiseWarning: string | null;
  sectorFilterMode: LiveSectorFilterMode;
  selectedSector: string | null;
  bullishSectors: LiveBullishSectorSummary[];
  marketSession: {
    isOpen: boolean;
    isPreMarket: boolean;
    isPostMarket: boolean;
    isWeekend: boolean;
    isHoliday: boolean;
    sessionWindow: MarketSessionWindow;
    elapsedMinutes: number;
    totalSessionMinutes: number;
    sessionDateIst: string;
    timeIst: string;
  };
  totalCandidatesEvaluated: number;
  totalSignalsFound: number;
  signals: LiveEmaCandleSignal[];
}

export type RadarLogbookSourceFilter = 'ALL' | 'SWING_RADAR' | 'T1' | 'T2' | 'STRONG_PASS';

export type RadarLogbookSourceBadge =
  | 'SWING_RADAR'
  | 'T1_READY'
  | 'T2_ACCUMULATION';

export type ShadowFixedExitReason = 'T2' | 'T1' | 'SL' | 'TIME_EXIT' | 'OPEN' | 'UNAVAILABLE';
export type ShadowEma9ExitReason = 'HARD_SL' | 'EMA9_CLOSE' | 'TIME_EXIT' | 'OPEN' | 'UNAVAILABLE';
export type ShadowEma21ExitReason = 'HARD_SL' | 'EMA21_CLOSE' | 'TIME_EXIT' | 'OPEN' | 'UNAVAILABLE';

export interface ShadowFixedBaselineExit {
  returnPct: number | null;
  exitSessionOffset: number | null;
  exitReason: ShadowFixedExitReason;
}

export interface ShadowEmaTrailExit<R extends string> {
  returnPct: number | null;
  exitSessionOffset: number | null;
  whipsawExit: boolean | null;
  exitReason: R;
}

export interface ShadowExitsComparison {
  fixedBaseline: ShadowFixedBaselineExit;
  ema9Trail: ShadowEmaTrailExit<ShadowEma9ExitReason>;
  ema21Trail: ShadowEmaTrailExit<ShadowEma21ExitReason>;
}

export interface ShadowExitAggregateStats {
  sampleSize: number | null;
  avgReturnPct: number | null;
  winRatePct: number | null;
  profitFactor: number | null;
  avgHoldSessions: number | null;
  whipsawCount: number | null;
}

export interface ShadowExitSummary {
  fixedBaseline: ShadowExitAggregateStats;
  ema9Trail: ShadowExitAggregateStats;
  ema21Trail: ShadowExitAggregateStats;
}

export interface ShadowFilterTags {
  niftyAboveEma44: boolean | null;
  inTop3Sector: boolean | null;
  regimeAndSectorPass: boolean | null;
}

export interface ShadowFilterBucketStats {
  sampleSize: number | null;
  resolvedCount: number | null;
  winRatePct: number | null;
  avgReturnPct: number | null;
  profitFactor: number | null;
  filteredOutCount: number | null;
}

export interface ShadowFilterComparison {
  allEntries: ShadowFilterBucketStats;
  niftyGtEma44Only: ShadowFilterBucketStats;
  top3SectorOnly: ShadowFilterBucketStats;
  niftyGtEma44AndTop3Sector: ShadowFilterBucketStats;
}

export interface RadarLogbookEntry {
  campaignId: string;
  campaignNumber: number;
  isLatestCampaign: boolean;
  symbol: string;
  companyName: string;
  sector: string;
  marketCapCr: number | null;
  marketCapCategory: MarketCapCategory;
  radarDetectedDate: string;
  latestSeenDate: string;
  daysSeenIn21D: number;
  datesSeenIn21D: string[];
  swingTier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION' | 'NONE';
  inSwingRadar: boolean;
  sourceBadge: RadarLogbookSourceBadge;
  swingRadarStance: SwingRadarActionStance | null;
  swingRadarConfidence: number | null;
  fundamentalStatus: StrongFundamentalGateStatus;
  fundamentalSummary: string;
  initialActionLabel: string;
  entrySetupType: ObservationSetupType;
  setupTitle: string;
  plannedEntryZone: { low: number; high: number };
  detectClosePrice: number;
  latestClosePrice: number;
  stopLoss: number;
  target1: number;
  target2: number;
  riskRewardRatio: number;
  observationState: ObservationState;
  waitWindowSessions: number;
  sessionsElapsedSinceDetect: number;
  sessionsWaitedForEntry: number | null;
  entryTriggerDate: string | null;
  entryTriggerPrice: number | null;
  daysAgoTriggered?: number | null;
  sessionsSinceTriggered?: number | null;
  dailyReturnPct: number | null;
  cumulativeReturnPct: number | null;
  profitLossPerShareInr?: number | null;
  profitLossStatus?: 'PROFIT' | 'LOSS' | 'BREAKEVEN' | 'EXCLUDED';
  rawMtmReturnPct?: number | null;
  trailedStopHit?: boolean;
  t1Hit: boolean;
  t1HitDate: string | null;
  t2Hit: boolean;
  t2HitDate: string | null;
  slHit: boolean;
  slHitDate: string | null;
  outcomeBadge: 'T2_HIT' | 'T1_HIT' | 'T1_TRAILED_COST' | 'SL_HIT' | 'ACTIVE_OPEN' | 'OBSERVING' | 'MISSED_EXPIRED' | 'INVALIDATED';
  delivPer: number | null;
  rvol: number | null;
  avgTurnover20DCr: number | null;
  ema21: number | null;
  ema44: number | null;
  stateReason: string;
  shadowExits?: ShadowExitsComparison;
  shadowFilterTags?: ShadowFilterTags;
}

export interface RadarLogbookTriggeredCohortStats {
  triggeredCount: number;
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  triggeredWinRatePct: number | null;
  avgTriggeredReturnPct: number | null;
  estPortfolioReturnPct: number | null;
}

export interface RadarLogbookSummaryStats {
  windowSessions: number;
  windowCalendarDays?: number;
  windowStartDate: string;
  windowEndDate: string;
  maxWaitSessions: number;
  totalObservations21d: number;
  uniqueSymbolsCount: number;
  swingRadarCount: number;
  t1Count: number;
  t2Count: number;
  strongPassCount: number;
  observingCount: number;
  triggeredCount: number;
  profitTradesCount?: number;
  lossTradesCount?: number;
  flatTradesCount?: number;
  missedExpiredCount: number;
  invalidatedCount: number;
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  openTriggeredCount: number;
  triggeredWinRatePct: number | null;
  avgTriggeredReturnPct: number | null;
  sumTriggeredReturnPct: number | null;
  estPortfolioReturnPct: number | null;
  strongPassStats: RadarLogbookTriggeredCohortStats;
}

export interface RadarLogbookResponse {
  summary: RadarLogbookSummaryStats;
  shadowExitSummary?: ShadowExitSummary;
  shadowFilterComparison?: ShadowFilterComparison;
  rows: RadarLogbookEntry[];
}
