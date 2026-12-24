export type EpistemologicalProvenance =
  | 'CONFIRMED_FACT'
  | 'DERIVED_METRIC'
  | 'INFERRED_PATTERN';

export type ActionableFootprintBucket =
  | 'EARLY_ACCUMULATION'
  | 'CONFIRMED_SWING'
  | 'DISTRIBUTION_TRAP'
  | 'WAIT_FOR_DATA';

export type VolumeProfileProvenance = 'OHLCV_RANGE_APPROXIMATION';
export type BidAskSpreadStatus = 'UNAVAILABLE';
export type FnoParticipationStatus = 'FNO_ELIGIBLE' | 'NON_FNO' | 'NOT_AVAILABLE';

export interface EpistemologicalField<T> {
  value: T;
  provenance: EpistemologicalProvenance;
  calculationRationale: string;
}

export interface LiquidityEngineResult {
  symbol: EpistemologicalField<string>;
  series: EpistemologicalField<string>;
  isEligibleMainboard: EpistemologicalField<boolean>;
  medianTurnover20DCr: EpistemologicalField<number | null>;
  medianTurnover60DCr: EpistemologicalField<number | null>;
  averageTradedValueCr: EpistemologicalField<number | null>;
  volumeStabilityScore: EpistemologicalField<number | null>; // NOT AVAILABLE until an approved statistical stability method is defined
  bidAskSpreadStatus: EpistemologicalField<BidAskSpreadStatus>;
  liquidityScore: EpistemologicalField<number>; // 0 to 15 weighted pts
  liquidityPass: EpistemologicalField<boolean>;
  rationale: string;
}

export interface PriceStructureResult {
  higherHighHigherLow: EpistemologicalField<boolean | null>;
  higherLowStructure: EpistemologicalField<boolean | null>;
  ema20PriceRelation: EpistemologicalField<'ABOVE_20EMA' | 'BELOW_20EMA' | 'NOT_AVAILABLE'>;
  ema50PriceRelation: EpistemologicalField<'ABOVE_50EMA' | 'BELOW_50EMA' | 'NOT_AVAILABLE'>;
  ema50Slope: EpistemologicalField<'RISING' | 'FLAT' | 'FALLING' | 'NOT_AVAILABLE'>;
  distanceFromResistancePct: EpistemologicalField<number | null>;
  extensionFromMasPct: EpistemologicalField<number | null>;
  priceStructureScore: EpistemologicalField<number | null>; // 0 to 15 weighted pts; null when evidence is incomplete
  rationale: string;
}

export interface VolumeConfirmationResult {
  currentVolVs20Avg: EpistemologicalField<number | null>;
  rvol: EpistemologicalField<number | null>;
  upDayVsDownDayVolBalance: EpistemologicalField<'ACCUMULATION_VOLUME' | 'DISTRIBUTION_VOLUME' | 'NEUTRAL'>;
  breakoutExpansion: EpistemologicalField<boolean>;
  pullbackContraction: EpistemologicalField<boolean>;
  volumeConfirmationScore: EpistemologicalField<number>; // 0 to 15 weighted pts
  rationale: string;
}

export interface VolumeProfileResult {
  sessionWindow: EpistemologicalField<number>; // 20 or 60
  provenance: EpistemologicalField<VolumeProfileProvenance>;
  pocPrice: EpistemologicalField<number | null>; // Point of Control
  vahPrice: EpistemologicalField<number | null>; // Value Area High (70% volume)
  valPrice: EpistemologicalField<number | null>; // Value Area Low (70% volume)
  hvnLevels: EpistemologicalField<number[]>; // High Volume Nodes
  lvnLevels: EpistemologicalField<number[]>; // Low Volume Nodes
  priceLocationVsValue: EpistemologicalField<'ABOVE_VAH' | 'INSIDE_VALUE_AREA' | 'BELOW_VAL'>;
  rationale: string;
}

export interface AccumulationDistributionMetrics {
  deliverySurgeRatio: EpistemologicalField<number | null>; // Delivered Qty vs 50D median
  deliveryTurnoverCr: EpistemologicalField<number | null>;
  persistenceScore: EpistemologicalField<number>; // 0 to 100 over recent sessions
  priceStabilityScore: EpistemologicalField<number>; // 0 to 100
  higherLowStructure: EpistemologicalField<boolean>;
  supportAbsorptionScore: EpistemologicalField<number>; // 0 to 100
  candleClosePositionRatio: EpistemologicalField<number | null>; // (Close - Low) / (High - Low)
  accumulationScore: EpistemologicalField<number>; // 0 to 15 weighted pts
  distributionScore: EpistemologicalField<number>; // 0 to 15 weighted pts
  dominantFootprint: EpistemologicalField<'ACCUMULATION' | 'DISTRIBUTION' | 'NEUTRAL'>;
  rationale: string;
}

export interface BigPlayerEvidenceResult {
  bulkBlockDealsCount: EpistemologicalField<number>;
  disclosedBuyerSellerNames: EpistemologicalField<string[]>;
  netDisclosedDealValueCr: EpistemologicalField<number | null>;
  participantClassificationNote: EpistemologicalField<string>; // Never label unknown as institution
  fnoStatus: EpistemologicalField<FnoParticipationStatus>;
  futuresPriceChangePct: EpistemologicalField<number | null>;
  openInterestChangePct: EpistemologicalField<number | null>;
  bigPlayerConfidenceScore: EpistemologicalField<number>; // 0 to 10 weighted pts
  provenanceBadge?: EpistemologicalField<string>;
  latestDisclosedDealDate?: EpistemologicalField<string | null>;
  dealQualityTag?: EpistemologicalField<'CLEAN_DIRECTIONAL' | 'NON_INSTITUTIONAL_WASH' | 'HUF_OR_PROMOTER' | 'NO_DEALS' | 'SELL_PRESSURE' | 'BELOW_THRESHOLD'>;
  washPairsExcluded?: EpistemologicalField<number>;
  rationale: string;
}

export interface RelativeStrengthResult {
  niftyRelativeStrengthPct: EpistemologicalField<number | null>;
  sectorRelativeStrengthPct: EpistemologicalField<number | null>;
  relativeStrengthScore: EpistemologicalField<number>; // 0 to 10 weighted pts
  rationale: string;
}

export interface BreakoutConfirmationResult {
  resistanceLevel: EpistemologicalField<number | null>;
  closedAboveResistance: EpistemologicalField<boolean | null>;
  rvol: EpistemologicalField<number | null>;
  strongCandleClose: EpistemologicalField<boolean | null>;
  retestConfirmation: EpistemologicalField<boolean | null>;
  confirmationScore: EpistemologicalField<number | null>; // 0 to 10 weighted pts; null when price-session evidence is incomplete
  rationale: string;
}

export interface RiskFundamentalsResult {
  fundamentalCoverage: EpistemologicalField<'COMPLETE' | 'PARTIAL' | 'WAIT_FOR_DATA'>;
  roe: EpistemologicalField<number | null>;
  roce: EpistemologicalField<number | null>;
  debtToEquity: EpistemologicalField<number | null>;
  interestCoverage: EpistemologicalField<number | null>;
  operatingCashFlowPositive: EpistemologicalField<boolean | null>;
  reportingPeriod: EpistemologicalField<string>;
  riskScore: EpistemologicalField<number>; // 0 to 10 weighted pts (lower risk = higher pts)
  riskFundamentalsScore: EpistemologicalField<number>;
  activeWarnings: EpistemologicalField<string[]>;
  vetoTriggered: EpistemologicalField<boolean>;
  vetoReason: EpistemologicalField<string | null>;
  rationale: string;
}

export interface InstitutionalFootprintRecord {
  symbol: string;
  deliveryEligibility: {
    category: import('./trading.ts').DeliveryCategory;
    passA: boolean;
    passB: boolean;
    average5D: number | null;
    latestFiveDeliveryPct: number[];
    reason: string;
  };
  eodDate: string;
  companyName: string;
  /** Verified sector label from provider/fallback sources; null when unavailable. */
  sector?: string | null;
  /** Current NSE screener tier; NONE when the symbol is not currently in T1/T2/T3. */
  swingTier?: import('./trading.ts').SwingTier;
  actionableBucket: ActionableFootprintBucket;
  liquidity: LiquidityEngineResult;
  priceStructure: PriceStructureResult;
  volumeConfirmation: VolumeConfirmationResult;
  volumeProfile20D: VolumeProfileResult;
  volumeProfile60D: VolumeProfileResult;
  accumulationDistribution: AccumulationDistributionMetrics;
  bigPlayerEvidence: BigPlayerEvidenceResult;
  relativeStrength: RelativeStrengthResult;
  breakoutConfirmation: BreakoutConfirmationResult;
  riskFundamentals: RiskFundamentalsResult;
  
  // 100-Point Sub-Scores
  subScores: {
    liquidity: number; // 15
    priceStructure: number; // 15
    volumeConfirmation: number; // 15
    accumulation: number; // 15
    bigPlayer: number; // 10
    relativeStrength: number; // 10
    breakoutConfirmation: number; // 10
    riskFundamentals: number; // 10
  };
  total100Score: number; // 0 to 100
  
  // Trade Sizing & Execution Plan
  recommendedEntryZone: { low: number; high: number };
  stopLoss: number;
  target1: number; // 1:2 R:R
  target2: number; // 1:3 R:R
  riskRewardRatio: number;
  positionQuantity: number;
  estimatedCapitalRequired: number;
  holdingHorizon: string; // '2-4 weeks'
  vetoTriggered: boolean;
  vetoReason: string | null;
  rationaleSummary?: string;
  qualificationFlags?: string[];
  lastUpdatedUtc: string;
}

export interface FootprintTierDiagnostic {
  symbol: string;
  companyName: string;
  swingTier: import('./trading.ts').SwingTier;
  footprintAnalyzed: boolean;
  score: number | null;
  riskRewardRatio: number | null;
  bucket: ActionableFootprintBucket | null;
  reasons: string[];
}

export interface InstitutionalFootprintScanResponse {
  asOfDate: string;
  totalAnalyzed: number;
  rejectedCount: number;
  earlyAccumulationCount: number;
  confirmedSwingCount: number;
  distributionTrapCount: number;
  selectionStatusMessage: string; // "NO QUALIFYING SETUP – STAY IN CASH" or selection summary
  totalCapitalInr?: number;
  maxPositions?: number;
  maxSlotCapitalInr?: number;
  chargesBufferRate?: number;
  allocatedCapitalInr?: number;
  cashRemainingInr?: number;
  selectedFinalCandidates: InstitutionalFootprintRecord[]; // 0 to 4 candidates
  tierDiagnostics?: FootprintTierDiagnostic[]; // every current T1/T2 candidate with exact final-gate rejection reasons
  records: InstitutionalFootprintRecord[];
}