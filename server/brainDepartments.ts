import fs from 'node:fs';
import { sectorChange } from '../src/utils/sectorSnapshot.ts';
import path from 'node:path';
import type {
  FundamentalProfile,
  LiveSectorRotationResponse,
  MarketAnnouncementsResponse,
  ObservationSetupType,
  RadarLogbookResponse,
  SectorSentimentItem,
} from '../src/types/trading.ts';
import type { InstitutionalFootprintScanResponse } from '../src/types/institutionalFootprint.ts';
import type { BulkBlockDealItem } from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { isOfficialIndianSourceLabel } from './fundamentalAudit.ts';
import {
  computeNetBulkValueCrAsOfDate,
  computeOhlcRangeRatio10to40,
  type MinimalOhlcBar,
} from './pitAuditHelpers.ts';
import { isPublishedOnOrBeforeAsOfDate } from './shortlistCatalystNormalizer.ts';
import { resolveReadOnlyTickerAlias } from './catalystSidecar.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export const DEFAULT_BRAIN_DIR = path.join(process.cwd(), 'data', 'research', 'brain');
const MAX_ROLLING_HISTORY = 30;
const FAILURE_SPIKE_THRESHOLD_PCT = 45;
const FAILURE_SPIKE_MIN_SAMPLE = 3;

export interface RadarLogbookDeskSnapshot {
  department: 'radarLogbookDesk';
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  windowStartDate: string | null;
  windowEndDate: string | null;
  totalObservations21d: number;
  observingCount: number;
  triggeredCount: number;
  newTransitionsTodayCount: number;
  newTransitionSymbols: string[];
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  missedExpiredCount: number;
  invalidatedCount: number;
  triggeredWinRatePct: number | null;
  avgTriggeredReturnPct: number | null;
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    observingCount: number;
    triggeredCount: number;
    newTransitionsTodayCount: number;
    t1HitCount: number;
    t2HitCount: number;
    slHitCount: number;
    missedExpiredCount: number;
  }>;
}

export interface InstitutionalDeskSnapshot {
  department: 'institutionalDesk';
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  footprintAsOfDate: string | null;
  footprintTotalAnalyzed: number | null;
  earlyAccumulationCount: number | null;
  confirmedSwingCount: number | null;
  distributionTrapCount: number | null;
  selectedFinalCount: number | null;
  officialFundamentalsCount: number;
  secondaryFundamentalsCount: number;
  unverifiedFundamentalsCount: number;
  bulkDealProvenance: string;
  bulkDealCount30d: number;
  bulkDealVerifiedCount30d?: number;
  bulkDealUnverifiedCount30d?: number;
  bulkDealTotal30d?: number;
  bulkDealIsTruncated?: boolean;
  latestBulkDealDate: string | null;
  bulkBuyValueCr: number | null;
  bulkSellValueCr: number | null;
  fiiDiiStatus: string;
  fiiDiiFetchedAtUtc?: string | null;
  fiiNetCr: number | null;
  diiNetCr: number | null;
  anomalies: string[];
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    distributionTrapCount: number | null;
    confirmedSwingCount: number | null;
    bulkSellValueCr: number | null;
    fiiDiiStatus: string;
  }>;
}

export interface SetupBreakoutPattern {
  setupType: ObservationSetupType | string;
  totalObserved: number;
  triggeredCount: number;
  holdingCount: number;
  t1OrT2HitCount: number;
  slHitCount: number;
  invalidatedCount: number;
  openMtmLossCount?: number;
  missedExpiredCount: number;
  holdRatePct: number | null;
  failureRatePct: number | null;
  avgReturnPct: number | null;
  failureSpike: boolean;
}

export interface VolatilityBreakoutDeskSnapshot {
  department: 'volatilityBreakoutDesk';
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  overallHoldRatePct: number | null;
  overallFailureRatePct: number | null;
  openMtmLossCount?: number;
  breakoutFailureSpike: boolean;
  setupPatterns: Record<string, SetupBreakoutPattern>;
  failureWatch: string[];
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    overallHoldRatePct: number | null;
    overallFailureRatePct: number | null;
    breakoutFailureSpike: boolean;
  }>;
}

export interface SectorWatchEntry {
  sector: string;
  primaryChangePct: number | null;
  indexChangePct: number | null;
  universeAvgChangePct: number | null;
  heavyweightDivergenceDamped: boolean;
  breadthPct: number | null;
  avgDeliveryPct: number | null;
  rotationStatus: string;
}

export const SECTOR_WATCH_RANKING_VERSION = 2;

export interface SectorWatchDeskSnapshot {
  rankingVersion?: number;
  department: 'sectorWatchDesk';
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  feedSource: 'LIVE_DAMPED' | 'CLOSING_SNAPSHOT' | 'EOD_FALLBACK' | 'UNAVAILABLE';
  feedAsOf: string | null;
  heavyweightDampedCount: number;
  dampedSectors: string[];
  topSectors: SectorWatchEntry[];
  laggingSectors: SectorWatchEntry[];
  announcementRiskCount: number;
  announcementRedFlags: Array<{
    symbol: string;
    headline: string;
    publishedAtUtc: string | null;
    source: MarketAnnouncementsResponse['items'][number]['source'] | 'UNAVAILABLE';
    verified: boolean;
  }>;
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    feedSource: SectorWatchDeskSnapshot['feedSource'];
    feedAsOf?: string | null;
    heavyweightDampedCount: number;
    announcementRiskCount: number;
    topSector: string | null;
  }>;
}

export type StrategyDiscoveryHypothesisStatus =
  | 'SHADOW_TESTING'
  | 'INSUFFICIENT_DATA'
  | 'CANDIDATE_READY';

export interface OhlcVcpShadowComparison {
  zoneSpreadRuleCount: number;
  zoneSpreadRuleResolved: number;
  zoneSpreadRuleWinRatePct: number | null;
  rangeRatioRuleCount: number;
  rangeRatioRuleResolved: number;
  rangeRatioRuleWinRatePct: number | null;
  rangeRatioNonNullCount: number;
}

export interface ProposedStrategy {
  id:
    | 'HIGH_DELIVERY_ACCUMULATION'
    | 'LOW_BETA_DEFENSIVE_ROTATION'
    | 'VOLATILITY_CONTRACTION_TIGHT_BASE'
    | 'EMA44_PULLBACK_60D_DELIVERY'
    | 'VCP_CONTRACTION_RVOL';
  name: string;
  ruleSummary: string;
  sampleSize: number;
  resolvedSampleSize: number;
  winRatePct: number | null;
  profitFactor?: number | null;
  avgReturnPct?: number | null;
  slHitRatePct?: number | null;
  t2HitCount?: number;
  ohlcVcpComparison?: OhlcVcpShadowComparison;
  status: StrategyDiscoveryHypothesisStatus;
  matchingSymbols: string[];
  rationale: string;
}

export const STRATEGY_DISCOVERY_RULES_VERSION = 2;
export const EXPECTED_STRATEGY_DISCOVERY_IDS = [
  'HIGH_DELIVERY_ACCUMULATION',
  'LOW_BETA_DEFENSIVE_ROTATION',
  'VOLATILITY_CONTRACTION_TIGHT_BASE',
  'EMA44_PULLBACK_60D_DELIVERY',
  'VCP_CONTRACTION_RVOL',
] as const;

export interface StrategyDiscoveryDeskSnapshot {
  department: 'strategyDiscoveryDesk';
  rulesVersion?: number;
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  activated: boolean;
  activationReasons: string[];
  marketRegime: string;
  primarySetupSignalCount: number;
  primaryFailureRatePct: number | null;
  proposedStrategies: ProposedStrategy[];
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    activated: boolean;
    candidateReadyCount: number;
    shadowTestingCount: number;
    insufficientDataCount: number;
  }>;
}

export interface BrainDeskInputs {
  sessionDate: string;
  logbook: RadarLogbookResponse;
  footprint: InstitutionalFootprintScanResponse | null;
  fundamentals: Iterable<FundamentalProfile>;
  bulkDeals: ReadonlyArray<BulkBlockDealItem>;
  bulkDealsTotal?: number;
  fiiDiiDaily?: {
    status?: string | null;
    fiiNetCr?: number | null;
    diiNetCr?: number | null;
  } | null;
  fiiDiiFetchedAtUtc?: string | null;
  liveSectorSnapshot: LiveSectorRotationResponse | null;
  eodSectorSentiment: ReadonlyArray<SectorSentimentItem>;
  announcementsSnapshot: MarketAnnouncementsResponse | null;
  riskWatchAsOfDate?: string;
  historyBySymbol?: ReadonlyMap<string, ReadonlyArray<MinimalOhlcBar>>;
  ipoSummary?: {
    verifiedCount: number;
    liquidDeliveryABCount: number;
    totalDeliveryABCount?: number;
    readOnly?: true;
    affectsScannerScore?: false;
    affectsSlFloor?: false;
  } | null;
}

function round1(val: number): number {
  return Number(val.toFixed(1));
}

function round2(val: number): number {
  return Number(val.toFixed(2));
}

function finiteOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

export function computeSignedBulkDealValueCr(deal: BulkBlockDealItem): number | null {
  const exchange = String(deal.exchange || '').trim().toUpperCase();
  if (deal.verificationStatus !== 'VERIFIED' || (exchange !== 'NSE' && exchange !== 'BSE') || !isValidIsoCalendarDateFast(deal.date)) return null;
  const qty = finiteOrNull(deal.quantity);
  const price = finiteOrNull(deal.tradePrice);
  const computedCr = qty !== null && price !== null ? (qty * price) / 1e7 : null;
  const rawCr = computedCr ?? finiteOrNull(deal.valueCr);
  if (rawCr === null) return null;
  const side = String(deal.buySell || '').trim().toUpperCase();
  if (side === 'BUY') return rawCr;
  if (side === 'SELL') return -rawCr;
  return null;
}

export function hasCurrentStrategyDiscoveryRules(
  snapshot: Partial<StrategyDiscoveryDeskSnapshot> | null | undefined
): boolean {
  if (!snapshot) return false;
  if (snapshot.rulesVersion !== STRATEGY_DISCOVERY_RULES_VERSION) return false;
  if (!Array.isArray(snapshot.proposedStrategies)) return false;
  const presentIds = new Set(snapshot.proposedStrategies.map((s) => s?.id));
  return EXPECTED_STRATEGY_DISCOVERY_IDS.every((id) => presentIds.has(id));
}

export function getBrainDeskFilePath(
  fileName: string,
  brainDir: string = DEFAULT_BRAIN_DIR
): string {
  return path.join(brainDir, fileName);
}

function isFiniteNumberValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isNullableFiniteNumber(value: unknown): boolean {
  return value === null || isFiniteNumberValue(value);
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
function isValidDeskBase(value: Record<string, unknown>, department: string): boolean {
  return value.department === department &&
    (value.lastProcessedSessionDate === null || isValidIsoCalendarDateFast(value.lastProcessedSessionDate)) &&
    typeof value.lastUpdatedUtc === 'string' && Number.isFinite(Date.parse(value.lastUpdatedUtc)) &&
    Number.isInteger(value.sessionsProcessed) && Number(value.sessionsProcessed) >= 0;
}
function isValidRollingRows(value: unknown, validateRow: (row: Record<string, unknown>) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_ROLLING_HISTORY &&
    value.every((row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) && validateRow(row as Record<string, unknown>));
}
function isRadarDeskSnapshot(value: unknown): value is RadarLogbookDeskSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return isValidDeskBase(v, 'radarLogbookDesk') &&
    ['totalObservations21d','observingCount','triggeredCount','newTransitionsTodayCount','t1HitCount','t2HitCount','slHitCount','missedExpiredCount','invalidatedCount'].every((k) => Number.isInteger(v[k]) && Number(v[k]) >= 0) &&
    (v.windowStartDate === null || isValidIsoCalendarDateFast(v.windowStartDate)) &&
    (v.windowEndDate === null || isValidIsoCalendarDateFast(v.windowEndDate)) &&
    isStringArray(v.newTransitionSymbols) && isStringArray(v.findings) &&
    isNullableFiniteNumber(v.triggeredWinRatePct) && isNullableFiniteNumber(v.avgTriggeredReturnPct) &&
    isValidRollingRows(v.rollingHistory, (r) => isValidIsoCalendarDateFast(r.sessionDate) &&
      ['observingCount','triggeredCount','newTransitionsTodayCount','t1HitCount','t2HitCount','slHitCount','missedExpiredCount'].every((k) => Number.isInteger(r[k]) && Number(r[k]) >= 0));
}
function isInstitutionalDeskSnapshot(value: unknown): value is InstitutionalDeskSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const nonNegative = ['officialFundamentalsCount','secondaryFundamentalsCount','unverifiedFundamentalsCount','bulkDealCount30d'];
  return isValidDeskBase(v, 'institutionalDesk') &&
    (v.footprintAsOfDate === null || isValidIsoCalendarDateFast(v.footprintAsOfDate)) &&
    ['footprintTotalAnalyzed','earlyAccumulationCount','confirmedSwingCount','distributionTrapCount','selectedFinalCount','bulkBuyValueCr','bulkSellValueCr','fiiNetCr','diiNetCr'].every((k) => isNullableFiniteNumber(v[k])) &&
    nonNegative.every((k) => Number.isInteger(v[k]) && Number(v[k]) >= 0) &&
    ['bulkDealProvenance','fiiDiiStatus'].every((k) => typeof v[k] === 'string') &&
    (v.fiiDiiFetchedAtUtc === undefined || v.fiiDiiFetchedAtUtc === null || (typeof v.fiiDiiFetchedAtUtc === 'string' && Number.isFinite(Date.parse(v.fiiDiiFetchedAtUtc)))) &&
    (v.latestBulkDealDate === null || isValidIsoCalendarDateFast(v.latestBulkDealDate)) &&
    isStringArray(v.anomalies) && isStringArray(v.findings) &&
    isValidRollingRows(v.rollingHistory, (r) => isValidIsoCalendarDateFast(r.sessionDate) &&
      isNullableFiniteNumber(r.distributionTrapCount) && isNullableFiniteNumber(r.confirmedSwingCount) &&
      isNullableFiniteNumber(r.bulkSellValueCr) && typeof r.fiiDiiStatus === 'string');
}
function isVolatilityDeskSnapshot(value: unknown): value is VolatilityBreakoutDeskSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (!isValidDeskBase(v, 'volatilityBreakoutDesk') ||
      !isNullableFiniteNumber(v.overallHoldRatePct) || !isNullableFiniteNumber(v.overallFailureRatePct) ||
      !Number.isInteger(v.openMtmLossCount ?? 0) || typeof v.breakoutFailureSpike !== 'boolean' ||
      !isStringArray(v.failureWatch) || !isStringArray(v.findings) || !v.setupPatterns ||
      typeof v.setupPatterns !== 'object' || Array.isArray(v.setupPatterns)) return false;
  for (const pattern of Object.values(v.setupPatterns as Record<string, unknown>)) {
    if (!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) return false;
    const p = pattern as Record<string, unknown>;
    if (typeof p.setupType !== 'string' ||
        !['totalObserved','triggeredCount','holdingCount','t1OrT2HitCount','slHitCount','invalidatedCount','missedExpiredCount'].every((k) => Number.isInteger(p[k]) && Number(p[k]) >= 0) ||
        !isNullableFiniteNumber(p.holdRatePct) || !isNullableFiniteNumber(p.failureRatePct) ||
        !isNullableFiniteNumber(p.avgReturnPct) || typeof p.failureSpike !== 'boolean') return false;
  }
  return isValidRollingRows(v.rollingHistory, (r) => isValidIsoCalendarDateFast(r.sessionDate) &&
    isNullableFiniteNumber(r.overallHoldRatePct) && isNullableFiniteNumber(r.overallFailureRatePct) &&
    typeof r.breakoutFailureSpike === 'boolean');
}
function isSectorWatchDeskSnapshot(value: unknown): value is SectorWatchDeskSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const isSector = (row: unknown): boolean => Boolean(row) && typeof row === 'object' && !Array.isArray(row) &&
    typeof (row as Record<string, unknown>).sector === 'string' &&
    ['primaryChangePct','indexChangePct','universeAvgChangePct','breadthPct','avgDeliveryPct'].every((k) => isNullableFiniteNumber((row as Record<string, unknown>)[k])) &&
    typeof (row as Record<string, unknown>).heavyweightDivergenceDamped === 'boolean' &&
    typeof (row as Record<string, unknown>).rotationStatus === 'string';
  if (!isValidDeskBase(v, 'sectorWatchDesk') ||
      !['LIVE_DAMPED','CLOSING_SNAPSHOT','EOD_FALLBACK','UNAVAILABLE'].includes(String(v.feedSource)) ||
      (v.feedAsOf !== null && typeof v.feedAsOf !== 'string') ||
      !Number.isInteger(v.heavyweightDampedCount) || Number(v.heavyweightDampedCount) < 0 ||
      !isStringArray(v.dampedSectors) || !Array.isArray(v.topSectors) || !v.topSectors.every(isSector) ||
      !Array.isArray(v.laggingSectors) || !v.laggingSectors.every(isSector) ||
      !Number.isInteger(v.announcementRiskCount) || Number(v.announcementRiskCount) < 0 ||
      !Array.isArray(v.announcementRedFlags) || !isStringArray(v.findings)) return false;
  if (!(v.announcementRedFlags as unknown[]).every((row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) &&
      typeof (row as Record<string, unknown>).symbol === 'string' &&
      typeof (row as Record<string, unknown>).headline === 'string' &&
      ((row as Record<string, unknown>).publishedAtUtc === null || typeof (row as Record<string, unknown>).publishedAtUtc === 'string') &&
      typeof (row as Record<string, unknown>).source === 'string' &&
      typeof (row as Record<string, unknown>).verified === 'boolean')) return false;
  return isValidRollingRows(v.rollingHistory, (r) => isValidIsoCalendarDateFast(r.sessionDate) &&
    ['LIVE_DAMPED','CLOSING_SNAPSHOT','EOD_FALLBACK','UNAVAILABLE'].includes(String(r.feedSource)) &&
    (r.feedAsOf === undefined || r.feedAsOf === null || typeof r.feedAsOf === 'string') &&
    Number.isInteger(r.heavyweightDampedCount) && Number(r.heavyweightDampedCount) >= 0 &&
    Number.isInteger(r.announcementRiskCount) && Number(r.announcementRiskCount) >= 0 &&
    (r.topSector === null || typeof r.topSector === 'string'));
}
function isStrategyDiscoveryDeskSnapshot(value: unknown): value is StrategyDiscoveryDeskSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (!isValidDeskBase(v, 'strategyDiscoveryDesk') ||
      (v.rulesVersion !== undefined && (!Number.isInteger(v.rulesVersion) || Number(v.rulesVersion) < 1)) || !Number.isInteger(v.primarySetupSignalCount) ||
      Number(v.primarySetupSignalCount) < 0 || typeof v.activated !== 'boolean' ||
      !isStringArray(v.activationReasons) || typeof v.marketRegime !== 'string' ||
      !isNullableFiniteNumber(v.primaryFailureRatePct) || !isStringArray(v.findings) ||
      !Array.isArray(v.proposedStrategies) || !isValidRollingRows(v.rollingHistory, (r) =>
        isValidIsoCalendarDateFast(r.sessionDate) && typeof r.activated === 'boolean' &&
        ['candidateReadyCount','shadowTestingCount','insufficientDataCount'].every((k) => Number.isInteger(r[k]) && Number(r[k]) >= 0))) return false;
  return v.proposedStrategies.every((item) => Boolean(item) && typeof item === 'object' && !Array.isArray(item) &&
    typeof (item as Record<string, unknown>).id === 'string' &&
    EXPECTED_STRATEGY_DISCOVERY_IDS.includes((item as Record<string, unknown>).id as typeof EXPECTED_STRATEGY_DISCOVERY_IDS[number]) &&
    typeof (item as Record<string, unknown>).name === 'string' &&
    typeof (item as Record<string, unknown>).ruleSummary === 'string' &&
    ['sampleSize','resolvedSampleSize'].every((k) => Number.isInteger((item as Record<string, unknown>)[k]) && Number((item as Record<string, unknown>)[k]) >= 0) &&
    isNullableFiniteNumber((item as Record<string, unknown>).winRatePct) &&
    ['SHADOW_TESTING','INSUFFICIENT_DATA','CANDIDATE_READY'].includes(String((item as Record<string, unknown>).status)) &&
    isStringArray((item as Record<string, unknown>).matchingSymbols) &&
    typeof (item as Record<string, unknown>).rationale === 'string');
}

function readDeskJson<T>(filePath: string, validate: (parsed: unknown) => parsed is T): T | null {
  // A missing snapshot is a normal first-run condition. Corruption is not:
  // readJsonSafe must be allowed to surface RECOVERY_REQUIRED when neither
  // the primary nor its backup can be trusted, so callers cannot recompute
  // and overwrite historical desk state as if it had never existed.
  return readJsonSafe<T | null>(filePath, null, {
    validate,
    throwOnCorruptWithoutBackup: true,
    onBackupRecovered: (primaryPath) => console.warn(`[brainDepartments] Recovered ${path.basename(primaryPath)} from backup`),
  });
}

function writeDeskJson<T>(filePath: string, data: T): void {
  atomicWriteJsonSync(filePath, data, { pretty: true, preserveBackup: true });
}

export function loadRadarLogbookDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): RadarLogbookDeskSnapshot | null {
  return readDeskJson<RadarLogbookDeskSnapshot>(
    getBrainDeskFilePath('radar_logbook_desk.json', brainDir), isRadarDeskSnapshot
  );
}

export function loadInstitutionalDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): InstitutionalDeskSnapshot | null {
  return readDeskJson<InstitutionalDeskSnapshot>(
    getBrainDeskFilePath('institutional_desk.json', brainDir), isInstitutionalDeskSnapshot
  );
}

export function loadVolatilityBreakoutDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): VolatilityBreakoutDeskSnapshot | null {
  return readDeskJson<VolatilityBreakoutDeskSnapshot>(
    getBrainDeskFilePath('volatility_breakout_desk.json', brainDir), isVolatilityDeskSnapshot
  );
}

export function loadSectorWatchDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): SectorWatchDeskSnapshot | null {
  return readDeskJson<SectorWatchDeskSnapshot>(
    getBrainDeskFilePath('sector_watch_desk.json', brainDir), isSectorWatchDeskSnapshot
  );
}

export function loadStrategyDiscoveryDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): StrategyDiscoveryDeskSnapshot | null {
  return readDeskJson<StrategyDiscoveryDeskSnapshot>(
    getBrainDeskFilePath('strategy_discovery_desk.json', brainDir), isStrategyDiscoveryDeskSnapshot
  );
}

function appendRolling<T extends { sessionDate: string }>(
  prev: ReadonlyArray<T>,
  nextItem: T
): T[] {
  if (!isValidIsoCalendarDateFast(nextItem.sessionDate)) return [...prev]
    .filter((item) => isValidIsoCalendarDateFast(item.sessionDate))
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate))
    .slice(-MAX_ROLLING_HISTORY);
  const filtered = prev.filter((item) =>
    isValidIsoCalendarDateFast(item.sessionDate) && item.sessionDate !== nextItem.sessionDate
  );
  filtered.push(nextItem);
  return filtered.sort((a, b) => a.sessionDate.localeCompare(b.sessionDate)).slice(-MAX_ROLLING_HISTORY);
}

export function runRadarLogbookDesk(params: {
  sessionDate: string;
  logbook: RadarLogbookResponse;
  force?: boolean;
  brainDir?: string;
}): { snapshot: RadarLogbookDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('radar_logbook_desk.json', brainDir);
  const existing = readDeskJson<RadarLogbookDeskSnapshot>(filePath, isRadarDeskSnapshot);
  const sessionDate = (params.sessionDate || params.logbook.summary?.windowEndDate || '').trim();
  if (!isValidIsoCalendarDateFast(sessionDate)) throw new Error('INVALID_BRAIN_DESK_SESSION_DATE');
  if (existing?.lastProcessedSessionDate && sessionDate < existing.lastProcessedSessionDate && !params.force) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.lastProcessedSessionDate === sessionDate
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  const s = params.logbook.summary;
  const rows = Array.isArray(params.logbook.rows) ? params.logbook.rows : [];
  const newTransitions = rows.filter(
    (r) =>
      r.observationState === 'ENTRY_TRIGGERED' &&
      sessionDate &&
      r.entryTriggerDate === sessionDate &&
      r.initialActionLabel !== 'BUY_IN_ZONE'
  );

  const findings: string[] = [
    `21-session logbook tracks ${s.totalObservations21d} observation(s): ${s.observingCount} observing, ${s.triggeredCount} triggered, ${s.missedExpiredCount} missed/expired, ${s.invalidatedCount} invalidated.`,
    `Outcomes: T1 hit ${s.t1HitCount}, T2 hit ${s.t2HitCount}, SL hit ${s.slHitCount}. Triggered win rate: ${s.triggeredWinRatePct === null ? 'UNAVAILABLE' : `${s.triggeredWinRatePct}%`}.`,
  ];
  if (newTransitions.length > 0) {
    findings.push(
      `New OBSERVING -> ENTRY_TRIGGERED transitions on ${sessionDate}: ${newTransitions.map((r) => r.symbol).slice(0, 8).join(', ')}.`
    );
  } else {
    findings.push(`No new OBSERVING -> ENTRY_TRIGGERED transitions recorded on ${sessionDate || 'UNAVAILABLE'}.`);
  }

  const isNewSession = !existing?.rollingHistory.some((item) => item.sessionDate === sessionDate);
  const nextSnapshot: RadarLogbookDeskSnapshot = {
    department: 'radarLogbookDesk',
    lastProcessedSessionDate: existing?.lastProcessedSessionDate && existing.lastProcessedSessionDate > sessionDate
      ? existing.lastProcessedSessionDate
      : sessionDate,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    windowStartDate: s.windowStartDate || null,
    windowEndDate: s.windowEndDate || null,
    totalObservations21d: s.totalObservations21d,
    observingCount: s.observingCount,
    triggeredCount: s.triggeredCount,
    newTransitionsTodayCount: newTransitions.length,
    newTransitionSymbols: newTransitions.map((r) => r.symbol).slice(0, 15),
    t1HitCount: s.t1HitCount,
    t2HitCount: s.t2HitCount,
    slHitCount: s.slHitCount,
    missedExpiredCount: s.missedExpiredCount,
    invalidatedCount: s.invalidatedCount,
    triggeredWinRatePct: finiteOrNull(s.triggeredWinRatePct),
    avgTriggeredReturnPct: finiteOrNull(s.avgTriggeredReturnPct),
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          observingCount: s.observingCount,
          triggeredCount: s.triggeredCount,
          newTransitionsTodayCount: newTransitions.length,
          t1HitCount: s.t1HitCount,
          t2HitCount: s.t2HitCount,
          slHitCount: s.slHitCount,
          missedExpiredCount: s.missedExpiredCount,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}

export function runInstitutionalDesk(params: {
  sessionDate: string;
  footprint: InstitutionalFootprintScanResponse | null;
  fundamentals: Iterable<FundamentalProfile>;
  bulkDeals: ReadonlyArray<BulkBlockDealItem>;
  bulkDealsTotal?: number;
  fiiDiiDaily?: BrainDeskInputs['fiiDiiDaily'];
  fiiDiiFetchedAtUtc?: string | null;
  force?: boolean;
  brainDir?: string;
}): { snapshot: InstitutionalDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('institutional_desk.json', brainDir);
  const existing = readDeskJson<InstitutionalDeskSnapshot>(filePath, isInstitutionalDeskSnapshot);
  const sessionDate = (params.sessionDate || params.footprint?.asOfDate || '').trim();
  if (!isValidIsoCalendarDateFast(sessionDate)) throw new Error('INVALID_BRAIN_DESK_SESSION_DATE');
  if (existing?.lastProcessedSessionDate && sessionDate < existing.lastProcessedSessionDate && !params.force) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.lastProcessedSessionDate === sessionDate
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  let officialFundamentalsCount = 0;
  let secondaryFundamentalsCount = 0;
  let unverifiedFundamentalsCount = 0;
  for (const profile of params.fundamentals) {
    const src = (profile.source || '').trim();
    if (isOfficialIndianSourceLabel(src)) {
      officialFundamentalsCount += 1;
    } else if (src && /screener|secondary/i.test(src)) {
      secondaryFundamentalsCount += 1;
    } else {
      unverifiedFundamentalsCount += 1;
    }
  }

  const verifiedBulkDeals = params.bulkDeals.filter((deal) =>
    deal.verificationStatus === 'VERIFIED' &&
    (deal.exchange === 'NSE' || deal.exchange === 'BSE') &&
    isValidIsoCalendarDateFast(deal.date) && Boolean(sessionDate) && deal.date <= sessionDate
  );
  const unverifiedBulkDealCount = Math.max(0, params.bulkDeals.length - verifiedBulkDeals.length);
  let latestBulkDealDate: string | null = null;
  let buySumCr = 0;
  let sellSumCr = 0;
  let sawValue = false;
  for (const deal of verifiedBulkDeals) {
    if (!latestBulkDealDate || deal.date > latestBulkDealDate) latestBulkDealDate = deal.date;
    const signedCr = computeSignedBulkDealValueCr(deal);
    if (signedCr !== null) {
      sawValue = true;
      if (signedCr > 0) buySumCr += signedCr;
      else if (signedCr < 0) sellSumCr += Math.abs(signedCr);
    }
  }

  const bulkBuyValueCr = sawValue ? round2(buySumCr) : null;
  const bulkSellValueCr = sawValue ? round2(sellSumCr) : null;
  const bulkDealProvenance = params.bulkDeals.length > 0
    ? `30D Bulk/Block: ${params.bulkDeals.length} fetched; ${verifiedBulkDeals.length} verified; ${unverifiedBulkDealCount} unverified; latest verified date ${latestBulkDealDate ?? 'UNAVAILABLE'}`
    : '30D Bulk/Block: UNAVAILABLE';

  const fiiDiiFetchedAtMs = typeof params.fiiDiiFetchedAtUtc === 'string' ? Date.parse(params.fiiDiiFetchedAtUtc) : Number.NaN;
  const fiiDiiFetchedAtUtc = Number.isFinite(fiiDiiFetchedAtMs) && fiiDiiFetchedAtMs <= Date.now()
    ? new Date(fiiDiiFetchedAtMs).toISOString()
    : null;

  const fiiDiiStatus = params.fiiDiiDaily?.status?.trim() || 'UNAVAILABLE';
  const fiiNetCr = finiteOrNull(params.fiiDiiDaily?.fiiNetCr);
  const diiNetCr = finiteOrNull(params.fiiDiiDaily?.diiNetCr);

  const bulkDealTotal30d =
    typeof params.bulkDealsTotal === 'number' && Number.isFinite(params.bulkDealsTotal)
      ? Math.max(params.bulkDealsTotal, params.bulkDeals.length)
      : params.bulkDeals.length;
  const bulkDealIsTruncated = bulkDealTotal30d > params.bulkDeals.length;

  const fp = params.footprint;
  const totalAnalyzed = fp ? finiteOrNull(fp.totalAnalyzed) : null;
  const earlyAcc = fp ? finiteOrNull(fp.earlyAccumulationCount) : null;
  const confirmed = fp ? finiteOrNull(fp.confirmedSwingCount) : null;
  const distTraps = fp ? finiteOrNull(fp.distributionTrapCount) : null;
  const selectedFinal = fp
    ? Array.isArray(fp.selectedFinalCandidates)
      ? fp.selectedFinalCandidates.length
      : null
    : null;

  const anomalies: string[] = [];
  if (
    totalAnalyzed !== null &&
    totalAnalyzed > 0 &&
    distTraps !== null &&
    distTraps >= Math.max(10, Math.ceil(totalAnalyzed * 0.2))
  ) {
    anomalies.push(
      `Elevated distribution traps: ${distTraps}/${totalAnalyzed} analyzed stocks flagged.`
    );
  }
  if (bulkSellValueCr !== null && bulkBuyValueCr !== null && bulkSellValueCr > bulkBuyValueCr * 1.5 && bulkSellValueCr >= 100) {
    anomalies.push(
      `Heavy 30D verified bulk/block selling bias: Sell ₹${bulkSellValueCr} Cr vs Buy ₹${bulkBuyValueCr} Cr.`
    );
  }
  if (fiiDiiStatus === 'BOTH_SELLERS_STOP') {
    anomalies.push('FII & DII both net sellers (BOTH_SELLERS_STOP regime signal).');
  }

  const bulkCountLabel = bulkDealIsTruncated
    ? `${params.bulkDeals.length}/${bulkDealTotal30d} deal(s) (truncated; verified ${verifiedBulkDeals.length}, unverified ${unverifiedBulkDealCount})`
    : `${params.bulkDeals.length} deal(s) (verified ${verifiedBulkDeals.length}, unverified ${unverifiedBulkDealCount})`;
  const findings: string[] = [
    `Fundamental provenance: ${officialFundamentalsCount} official XBRL/BSE, ${secondaryFundamentalsCount} secondary Screener, ${unverifiedFundamentalsCount} unverified/blocked.`,
    `${bulkDealProvenance} · ${bulkCountLabel} (Buy ${bulkBuyValueCr === null ? 'UNAVAILABLE' : `₹${bulkBuyValueCr} Cr`} / Sell ${bulkSellValueCr === null ? 'UNAVAILABLE' : `₹${bulkSellValueCr} Cr`}).`,
    fp
      ? `Institutional Footprint (${fp.asOfDate || 'UNAVAILABLE'}): ${earlyAcc ?? 'UNAVAILABLE'} early accumulation, ${confirmed ?? 'UNAVAILABLE'} confirmed swing, ${distTraps ?? 'UNAVAILABLE'} distribution traps, ${selectedFinal ?? 'UNAVAILABLE'} final allocated.`
      : 'Institutional Footprint: UNAVAILABLE (no cached scan snapshot).',
    `FII/DII flow status: ${fiiDiiStatus} (FII ${fiiNetCr === null ? 'UNAVAILABLE' : `₹${fiiNetCr} Cr`} | DII ${diiNetCr === null ? 'UNAVAILABLE' : `₹${diiNetCr} Cr`}).`,
  ];

  const isNewSession = !existing?.rollingHistory.some((item) => item.sessionDate === sessionDate);
  const nextSnapshot: InstitutionalDeskSnapshot = {
    department: 'institutionalDesk',
    lastProcessedSessionDate: existing?.lastProcessedSessionDate && existing.lastProcessedSessionDate > sessionDate
      ? existing.lastProcessedSessionDate
      : sessionDate,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    footprintAsOfDate: fp?.asOfDate || null,
    footprintTotalAnalyzed: totalAnalyzed,
    earlyAccumulationCount: earlyAcc,
    confirmedSwingCount: confirmed,
    distributionTrapCount: distTraps,
    selectedFinalCount: selectedFinal,
    officialFundamentalsCount,
    secondaryFundamentalsCount,
    unverifiedFundamentalsCount,
    bulkDealProvenance,
    bulkDealCount30d: params.bulkDeals.length,
    bulkDealVerifiedCount30d: verifiedBulkDeals.length,
    bulkDealUnverifiedCount30d: unverifiedBulkDealCount,
    bulkDealTotal30d,
    bulkDealIsTruncated,
    latestBulkDealDate,
    bulkBuyValueCr,
    bulkSellValueCr,
    fiiDiiStatus,
    fiiDiiFetchedAtUtc,
    fiiNetCr,
    diiNetCr,
    anomalies,
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          distributionTrapCount: distTraps,
          confirmedSwingCount: confirmed,
          bulkSellValueCr,
          fiiDiiStatus,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}

export function runVolatilityBreakoutDesk(params: {
  sessionDate: string;
  logbook: RadarLogbookResponse;
  force?: boolean;
  brainDir?: string;
}): { snapshot: VolatilityBreakoutDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('volatility_breakout_desk.json', brainDir);
  const existing = readDeskJson<VolatilityBreakoutDeskSnapshot>(filePath, isVolatilityDeskSnapshot);
  const sessionDate = (params.sessionDate || params.logbook.summary?.windowEndDate || '').trim();
  if (!isValidIsoCalendarDateFast(sessionDate)) throw new Error('INVALID_BRAIN_DESK_SESSION_DATE');
  if (existing?.lastProcessedSessionDate && sessionDate < existing.lastProcessedSessionDate && !params.force) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.lastProcessedSessionDate === sessionDate
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  const rows = Array.isArray(params.logbook.rows) ? params.logbook.rows : [];
  const buckets = new Map<
    string,
    {
      totalObserved: number;
      triggeredCount: number;
      holdingCount: number;
      t1OrT2HitCount: number;
      slHitCount: number;
      invalidatedCount: number;
      openMtmLossCount: number;
      missedExpiredCount: number;
      returnSum: number;
      returnCount: number;
    }
  >();

  for (const setup of ['RETEST_ENTRY', 'CONSOLIDATION_BREAKOUT', 'PULLBACK_ENTRY'] as const) {
    buckets.set(setup, {
      totalObserved: 0,
      triggeredCount: 0,
      holdingCount: 0,
      t1OrT2HitCount: 0,
      slHitCount: 0,
      invalidatedCount: 0,
      openMtmLossCount: 0,
      missedExpiredCount: 0,
      returnSum: 0,
      returnCount: 0,
    });
  }

  let totalResolved = 0;
  let totalHold = 0;
  let totalFail = 0;
  let totalOpenMtmLoss = 0;

  for (const row of rows) {
    const key = (row.entrySetupType || 'UNKNOWN').trim();
    let b = buckets.get(key);
    if (!b) {
      b = {
        totalObserved: 0,
        triggeredCount: 0,
        holdingCount: 0,
        t1OrT2HitCount: 0,
        slHitCount: 0,
        invalidatedCount: 0,
        openMtmLossCount: 0,
        missedExpiredCount: 0,
        returnSum: 0,
        returnCount: 0,
      };
      buckets.set(key, b);
    }
    b.totalObserved += 1;

    if (row.observationState === 'MISSED_EXPIRED') {
      b.missedExpiredCount += 1;
      continue;
    }
    if (row.observationState === 'INVALIDATED') {
      b.invalidatedCount += 1;
      totalResolved += 1;
      totalFail += 1;
      continue;
    }
    if (row.observationState === 'ENTRY_TRIGGERED') {
      b.triggeredCount += 1;
      if (typeof row.cumulativeReturnPct === 'number' && Number.isFinite(row.cumulativeReturnPct)) {
        b.returnSum += row.cumulativeReturnPct;
        b.returnCount += 1;
      }
      // Count ONLY hard resolved outcomes in hold/failure rates so overall matches sum(setupPatterns).
      // Breakeven (0%) and open MTM profit/loss are tracked separately from hard target/SL resolution.
      if (row.t1Hit || row.t2Hit) {
        b.t1OrT2HitCount += 1;
        b.holdingCount += 1;
        totalResolved += 1;
        totalHold += 1;
      } else if (row.slHit) {
        b.slHitCount += 1;
        totalResolved += 1;
        totalFail += 1;
      } else if (row.profitLossStatus === 'LOSS') {
        b.openMtmLossCount += 1;
        totalOpenMtmLoss += 1;
      }
    }
  }

  const setupPatterns: Record<string, SetupBreakoutPattern> = {};
  const failureWatch: string[] = [];

  for (const [setupType, b] of buckets.entries()) {
    const resolved = b.holdingCount + b.slHitCount + b.invalidatedCount;
    const failed = b.slHitCount + b.invalidatedCount;
    const holdRatePct = resolved > 0 ? round1((b.holdingCount / resolved) * 100) : null;
    const failureRatePct = resolved > 0 ? round1((failed / resolved) * 100) : null;
    const avgReturnPct = b.returnCount > 0 ? round2(b.returnSum / b.returnCount) : null;
    const failureSpike =
      resolved >= FAILURE_SPIKE_MIN_SAMPLE &&
      failureRatePct !== null &&
      failureRatePct >= FAILURE_SPIKE_THRESHOLD_PCT;

    if (failureSpike) {
      failureWatch.push(
        `${setupType}: elevated failure rate ${failureRatePct}% (${failed}/${resolved} SL or invalidated).`
      );
    }

    setupPatterns[setupType] = {
      setupType,
      totalObserved: b.totalObserved,
      triggeredCount: b.triggeredCount,
      holdingCount: b.holdingCount,
      t1OrT2HitCount: b.t1OrT2HitCount,
      slHitCount: b.slHitCount,
      invalidatedCount: b.invalidatedCount,
      openMtmLossCount: b.openMtmLossCount,
      missedExpiredCount: b.missedExpiredCount,
      holdRatePct,
      failureRatePct,
      avgReturnPct,
      failureSpike,
    };
  }

  const overallHoldRatePct = totalResolved > 0 ? round1((totalHold / totalResolved) * 100) : null;
  const overallFailureRatePct = totalResolved > 0 ? round1((totalFail / totalResolved) * 100) : null;
  const breakoutFailureSpike =
    totalResolved >= FAILURE_SPIKE_MIN_SAMPLE &&
    overallFailureRatePct !== null &&
    overallFailureRatePct >= FAILURE_SPIKE_THRESHOLD_PCT;

  const findings: string[] = [
    `Breakout/entry stability across ${totalResolved} hard-resolved setups: Hold rate ${overallHoldRatePct === null ? 'UNAVAILABLE' : `${overallHoldRatePct}%`}, Failure rate ${overallFailureRatePct === null ? 'UNAVAILABLE' : `${overallFailureRatePct}%`} (open MTM loss: ${totalOpenMtmLoss}).`,
  ];
  if (failureWatch.length > 0) {
    findings.push(...failureWatch);
  } else if (totalResolved === 0) {
    findings.push('No resolved SL/target/invalidated setups yet — keeping watch without fabricating failure rates.');
  } else {
    findings.push('No setup currently exceeds the 45% breakout-failure spike threshold (n >= 3).');
  }

  const isNewSession = !existing?.rollingHistory.some((item) => item.sessionDate === sessionDate);
  const nextSnapshot: VolatilityBreakoutDeskSnapshot = {
    department: 'volatilityBreakoutDesk',
    lastProcessedSessionDate: existing?.lastProcessedSessionDate && existing.lastProcessedSessionDate > sessionDate
      ? existing.lastProcessedSessionDate
      : sessionDate,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    overallHoldRatePct,
    overallFailureRatePct,
    openMtmLossCount: totalOpenMtmLoss,
    breakoutFailureSpike,
    setupPatterns,
    failureWatch,
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          overallHoldRatePct,
          overallFailureRatePct,
          breakoutFailureSpike,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}

export function runSectorWatchDesk(params: {
  sessionDate: string;
  liveSectorSnapshot: LiveSectorRotationResponse | null;
  eodSectorSentiment: ReadonlyArray<SectorSentimentItem>;
  announcementsSnapshot: MarketAnnouncementsResponse | null;
  announcementAsOfDate?: string;
  marketAsOfDate?: string;
  force?: boolean;
  brainDir?: string;
}): { snapshot: SectorWatchDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('sector_watch_desk.json', brainDir);
  const existing = readDeskJson<SectorWatchDeskSnapshot>(filePath, isSectorWatchDeskSnapshot);
  const sessionDate = (params.sessionDate || '').trim();
  if (!isValidIsoCalendarDateFast(sessionDate)) throw new Error('INVALID_BRAIN_DESK_SESSION_DATE');
  if (existing?.lastProcessedSessionDate && sessionDate < existing.lastProcessedSessionDate && !params.force) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.rankingVersion === SECTOR_WATCH_RANKING_VERSION &&
    (!existing.feedAsOf || existing.feedAsOf === sessionDate) &&
    existing.lastProcessedSessionDate === sessionDate
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  const eodBySector = new Map(params.eodSectorSentiment.map((s) => [s.sector, s] as const));
  let feedSource: SectorWatchDeskSnapshot['feedSource'] = 'UNAVAILABLE';
  let feedAsOf: string | null = null;
  let entries: SectorWatchEntry[] = [];

  const live = params.liveSectorSnapshot;
  const marketAsOf = params.marketAsOfDate ?? sessionDate;
  const date = live?.lastMarketDateIst;
  if (live?.available && live.status !== 'DATA NOT AVAILABLE' && isValidIsoCalendarDateFast(date) &&
      isValidIsoCalendarDateFast(sessionDate) && isValidIsoCalendarDateFast(marketAsOf) &&
      date >= sessionDate && date <= marketAsOf) {
    for (const item of live.items) {
      const change = sectorChange(item);
      if (change === null) continue;
      const eod = eodBySector.get(item.sector);
      entries.push({
        sector: item.sector,
        primaryChangePct: change,
        indexChangePct: finiteOrNull(item.changePct),
        universeAvgChangePct: finiteOrNull(item.universeLiveAvgChangePct),
        heavyweightDivergenceDamped: Boolean(item.heavyweightDivergenceDamped),
        breadthPct: finiteOrNull(eod?.breadthPct),
        avgDeliveryPct: finiteOrNull(eod?.avgDeliveryPct),
        rotationStatus: item.rrgQuadrant || eod?.regime || 'UNAVAILABLE',
      });
    }
    if (entries.length) {
      feedSource = live.isMarketLive ? 'LIVE_DAMPED' : 'CLOSING_SNAPSHOT';
      feedAsOf = date;
    }
  }
  if (!entries.length && isValidIsoCalendarDateFast(sessionDate)) {
    entries = params.eodSectorSentiment.filter(sec => Number.isFinite(sec.avgChangePct)).map((sec) => ({
      sector: sec.sector,
      primaryChangePct: finiteOrNull(sec.avgChangePct),
      indexChangePct: null,
      universeAvgChangePct: finiteOrNull(sec.avgChangePct),
      heavyweightDivergenceDamped: false,
      breadthPct: finiteOrNull(sec.breadthPct),
      avgDeliveryPct: finiteOrNull(sec.avgDeliveryPct),
      rotationStatus: sec.regime || 'UNAVAILABLE',
    }));
    if (entries.length) {
      feedSource = 'EOD_FALLBACK';
      feedAsOf = sessionDate;
    }
  }

  const sorted = entries
    .slice()
    .sort((a, b) => compareNullableDesc(a.primaryChangePct, b.primaryChangePct));
  const topSectors = sorted.slice(0, 4);
  const laggingSectors = sorted.slice(-4).reverse();
  const dampedSectors = entries.filter((e) => e.heavyweightDivergenceDamped).map((e) => e.sector);

  const announcementAsOfDate = (params.announcementAsOfDate || sessionDate).trim();
  const rawAnnouncements = announcementAsOfDate
    ? (params.announcementsSnapshot?.items ?? []).filter((item) =>
        isPublishedOnOrBeforeAsOfDate(item.publishedAtUtc || item.publishedIstLabel, announcementAsOfDate)
      )
    : [];
  const allRedFlags = rawAnnouncements.filter(
    (item) => item.category === 'RISK_ALERT' || item.sentiment === 'NEGATIVE'
  );
  const announcementRiskCount = allRedFlags.length;
  const announcementRedFlags = allRedFlags
    .slice(0, 6)
    .map((item) => ({
      symbol:
        resolveReadOnlyTickerAlias(item.symbol || item.companyName, item.headline) ||
        item.symbol ||
        item.companyName ||
        'MARKET',
      headline: (item.headline || '').slice(0, 140),
      publishedAtUtc: item.publishedAtUtc || null,
      source: item.source || 'UNAVAILABLE',
      verified: item.verified === true,
    }));

  // Count provenance across the full PIT-filtered risk set, not the six-item UI sample.
  const verifiedExchangeFilingCount = allRedFlags.filter((item) =>
    item.verified === true && (item.source === 'NSE_FILING' || item.source === 'BSE_FILING')
  ).length;
  const rssNewsRiskCount = allRedFlags.filter((item) => item.source === 'RSS_NEWS' && item.verified !== true).length;
  const findings: string[] = [
    `Sector rotation feed: ${feedSource} (as of ${feedAsOf || 'UNAVAILABLE'}), covering ${entries.length} sector(s).`,
    dampedSectors.length > 0
      ? `Heavyweight distortion damped (heavyweightDivergenceDamped) on: ${dampedSectors.join(', ')}.`
      : 'No heavyweight index divergence damping triggered in the active sector snapshot.',
    `Announcement/news risk watch: ${announcementRiskCount} item(s) tracked (${verifiedExchangeFilingCount} verified exchange filings, ${rssNewsRiskCount} unverified RSS/news items).`,
  ];

  const isNewSession = !existing?.rollingHistory.some((item) => item.sessionDate === sessionDate);
  const nextSnapshot: SectorWatchDeskSnapshot = {
    department: 'sectorWatchDesk',
    rankingVersion: SECTOR_WATCH_RANKING_VERSION,
    lastProcessedSessionDate: existing?.lastProcessedSessionDate && existing.lastProcessedSessionDate > sessionDate
      ? existing.lastProcessedSessionDate
      : sessionDate,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    feedSource,
    feedAsOf,
    heavyweightDampedCount: dampedSectors.length,
    dampedSectors,
    topSectors,
    laggingSectors,
    announcementRiskCount,
    announcementRedFlags,
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          feedSource,
          feedAsOf,
          heavyweightDampedCount: dampedSectors.length,
          announcementRiskCount,
          topSector: topSectors[0]?.sector ?? null,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}

const DISCOVERY_MIN_SAMPLE = 3;
const DISCOVERY_READY_MIN_RESOLVED = 5;
const DISCOVERY_READY_MIN_WIN_RATE_PCT = 55;

function normalizeSectorKey(sector: string | null | undefined): string {
  return (sector || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}

const OHLC_VCP_RANGE_RATIO_MAX = 0.85;

export function evaluateHypothesisOutcome(
  matchedRows: ReadonlyArray<RadarLogbookResponse['rows'][number]>,
  extraUnresolvedCount = 0
): {
  sampleSize: number;
  resolvedSampleSize: number;
  winRatePct: number | null;
  profitFactor: number | null;
  avgReturnPct: number | null;
  slHitRatePct: number | null;
  t2HitCount: number;
  status: StrategyDiscoveryHypothesisStatus;
  wins: number;
} {
  const sampleSize = matchedRows.length + extraUnresolvedCount;
  const resolved = matchedRows.filter((r) => r.t1Hit || r.t2Hit || r.slHit);
  const wins = resolved.filter((r) => r.t1Hit || r.t2Hit).length;
  const slHits = resolved.filter((r) => r.slHit && !r.t1Hit).length;
  const t2HitCount = resolved.filter((r) => r.t2Hit).length;
  const resolvedSampleSize = resolved.length;
  const hasMinSample = resolvedSampleSize >= DISCOVERY_MIN_SAMPLE;
  const winRatePct = hasMinSample
    ? round1((wins / resolvedSampleSize) * 100)
    : null;
  const slHitRatePct = hasMinSample
    ? round1((slHits / resolvedSampleSize) * 100)
    : null;

  const returnValues = resolved
    .map((r) => finiteOrNull(r.cumulativeReturnPct))
    .filter((v): v is number => v !== null);
  const avgReturnPct =
    hasMinSample && returnValues.length > 0
      ? round2(returnValues.reduce((sum, v) => sum + v, 0) / returnValues.length)
      : null;
  const grossWin = returnValues.filter((v) => v > 0).reduce((sum, v) => sum + v, 0);
  const grossLoss = Math.abs(
    returnValues.filter((v) => v < 0).reduce((sum, v) => sum + v, 0)
  );
  const profitFactor =
    hasMinSample && returnValues.length > 0 && grossLoss > 0
      ? round2(grossWin / grossLoss)
      : null;

  let status: StrategyDiscoveryHypothesisStatus;
  if (sampleSize < DISCOVERY_MIN_SAMPLE && resolvedSampleSize < DISCOVERY_MIN_SAMPLE) {
    status = 'INSUFFICIENT_DATA';
  } else if (
    resolvedSampleSize >= DISCOVERY_READY_MIN_RESOLVED &&
    winRatePct !== null &&
    winRatePct >= DISCOVERY_READY_MIN_WIN_RATE_PCT &&
    avgReturnPct !== null &&
    avgReturnPct > 0 &&
    returnValues.length === resolvedSampleSize &&
    (profitFactor === null || profitFactor >= 1)
  ) {
    status = 'CANDIDATE_READY';
  } else {
    status = 'SHADOW_TESTING';
  }

  return {
    sampleSize,
    resolvedSampleSize,
    winRatePct,
    profitFactor,
    avgReturnPct,
    slHitRatePct,
    t2HitCount,
    status,
    wins,
  };
}

export function runStrategyDiscoveryDesk(params: {
  sessionDate: string;
  marketRegime: string;
  logbook: RadarLogbookResponse;
  footprint: InstitutionalFootprintScanResponse | null;
  bulkDeals: ReadonlyArray<BulkBlockDealItem>;
  liveSectorSnapshot: LiveSectorRotationResponse | null;
  eodSectorSentiment: ReadonlyArray<SectorSentimentItem>;
  radar: RadarLogbookDeskSnapshot;
  volatility: VolatilityBreakoutDeskSnapshot;
  historyBySymbol?: ReadonlyMap<string, ReadonlyArray<MinimalOhlcBar>>;
  force?: boolean;
  brainDir?: string;
}): { snapshot: StrategyDiscoveryDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('strategy_discovery_desk.json', brainDir);
  const existing = readDeskJson<StrategyDiscoveryDeskSnapshot>(filePath, isStrategyDiscoveryDeskSnapshot);
  const sessionDate = (params.sessionDate || params.logbook.summary?.windowEndDate || '').trim();
  if (!isValidIsoCalendarDateFast(sessionDate)) throw new Error('INVALID_BRAIN_DESK_SESSION_DATE');
  if (existing?.lastProcessedSessionDate && sessionDate < existing.lastProcessedSessionDate && !params.force) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.lastProcessedSessionDate === sessionDate &&
    hasCurrentStrategyDiscoveryRules(existing)
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  const marketRegime = (params.marketRegime || 'UNAVAILABLE').trim() || 'UNAVAILABLE';
  const primarySetupSignalCount = params.radar.observingCount + params.radar.newTransitionsTodayCount;
  const primaryFailureRatePct = params.volatility.overallFailureRatePct;
  const isCautiousRegime = /CAUTION|STOP|BEAR|DEFENSIVE/i.test(marketRegime);

  const activationReasons: string[] = [];
  if (isCautiousRegime) {
    activationReasons.push(`Defensive regime active (${marketRegime}).`);
  }
  if (
    params.volatility.breakoutFailureSpike ||
    (primaryFailureRatePct !== null && primaryFailureRatePct >= FAILURE_SPIKE_THRESHOLD_PCT)
  ) {
    activationReasons.push(
      `Primary setup failure rate elevated (${primaryFailureRatePct === null ? 'UNAVAILABLE' : `${primaryFailureRatePct}%`}).`
    );
  }
  if (primarySetupSignalCount < 5) {
    activationReasons.push(`Low active primary setup count (${primarySetupSignalCount} observing/new).`);
  }
  const activated = activationReasons.length > 0;

  // Build sector rankings strictly from cached live-damped or EOD sector feeds
  const sectorMetrics: Array<{
    sector: string;
    key: string;
    changePct: number | null;
    breadthPct: number | null;
    status: string;
  }> = [];

  if (params.liveSectorSnapshot?.available && params.liveSectorSnapshot.items.length > 0) {
    const breadthByKey = new Map<string, number | null>();
    for (const sec of params.eodSectorSentiment) {
      const k = normalizeSectorKey(sec.sector);
      if (k) breadthByKey.set(k, finiteOrNull(sec.breadthPct));
    }
    for (const item of params.liveSectorSnapshot.items) {
      const key = normalizeSectorKey(item.sector);
      if (!key) continue;
      sectorMetrics.push({
        sector: item.sector,
        key,
        changePct: finiteOrNull(item.effectiveBlendedChangePct ?? item.changePct),
        breadthPct: breadthByKey.get(key) ?? null,
        status: item.rrgQuadrant || 'UNAVAILABLE',
      });
    }
  } else if (params.eodSectorSentiment.length > 0) {
    for (const sec of params.eodSectorSentiment) {
      const key = normalizeSectorKey(sec.sector);
      if (!key) continue;
      sectorMetrics.push({
        sector: sec.sector,
        key,
        changePct: finiteOrNull(sec.avgChangePct),
        breadthPct: finiteOrNull(sec.breadthPct),
        status: sec.regime || 'UNAVAILABLE',
      });
    }
  }

  const rankedSectors = sectorMetrics
    .filter((s) => s.changePct !== null)
    .slice()
    .sort((a, b) => compareNullableDesc(a.changePct, b.changePct));
  const topQuartileCount =
    rankedSectors.length > 0 ? Math.max(1, Math.ceil(rankedSectors.length / 4)) : 0;
  const topQuartileKeys = new Set(
    rankedSectors.slice(0, topQuartileCount).map((s) => s.key)
  );

  const outperformingDefensiveSectors = isCautiousRegime
    ? sectorMetrics.filter((s) => {
        if (rankedSectors.length > 0) {
          if (!topQuartileKeys.has(s.key)) return false;
          if (s.changePct !== null && s.changePct > 0) {
            return s.breadthPct === null || s.breadthPct >= 50;
          }
          return s.status === 'LEADING' && (s.breadthPct === null || s.breadthPct >= 50);
        }
        return s.status === 'LEADING' || s.status === 'IMPROVING';
      })
    : [];
  const outperformingDefensiveKeys = new Set(outperformingDefensiveSectors.map((s) => s.key));

  const footprintAsOfDate = (params.footprint?.asOfDate || sessionDate || '').trim();
  const isSameDaySession = (cutoffDate: string | null): boolean =>
    Boolean(sessionDate && cutoffDate && cutoffDate === sessionDate);
  const isSameDayFootprint = (cutoffDate: string | null): boolean =>
    Boolean(footprintAsOfDate && cutoffDate && cutoffDate === footprintAsOfDate);

  const footprintAccSymbols = new Set<string>();
  const footprintContractionSymbols = new Set<string>();
  const footprintBySymbol = new Map<
    string,
    InstitutionalFootprintScanResponse['records'][number]
  >();
  for (const rec of params.footprint?.records ?? []) {
    const sym = (rec.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    footprintBySymbol.set(sym, rec);
    if (
      rec.actionableBucket === 'EARLY_ACCUMULATION' ||
      rec.actionableBucket === 'CONFIRMED_SWING' ||
      rec.accumulationDistribution?.dominantFootprint?.value === 'ACCUMULATION'
    ) {
      footprintAccSymbols.add(sym);
    }
    const ext = finiteOrNull(rec.priceStructure?.extensionFromMasPct?.value);
    if (
      rec.volumeConfirmation?.pullbackContraction?.value === true &&
      ext !== null &&
      Math.abs(ext) <= 4
    ) {
      footprintContractionSymbols.add(sym);
    }
  }

  const rows = Array.isArray(params.logbook.rows) ? params.logbook.rows : [];

  // Point-in-time rangeRatio10to40 lookup strictly <= row cutoff date (entryTriggerDate ?? radarDetectedDate)
  const rangeRatioByRow = new Map<RadarLogbookResponse['rows'][number], number | null>();
  for (const row of rows) {
    const sym = (row.symbol || '').trim().toUpperCase();
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    const bars = params.historyBySymbol?.get(sym);
    rangeRatioByRow.set(row, computeOhlcRangeRatio10to40(bars, cutoffDate));
  }

  const buildOhlcVcpComparison = (
    zoneRows: ReadonlyArray<RadarLogbookResponse['rows'][number]>,
    rangeRatioRows: ReadonlyArray<RadarLogbookResponse['rows'][number]>,
    candidatePool: ReadonlyArray<RadarLogbookResponse['rows'][number]>
  ): OhlcVcpShadowComparison => {
    const zoneOut = evaluateHypothesisOutcome(zoneRows);
    const rrOut = evaluateHypothesisOutcome(rangeRatioRows);
    const rangeRatioNonNullCount = candidatePool.filter(
      (r) => rangeRatioByRow.get(r) !== null && rangeRatioByRow.get(r) !== undefined
    ).length;
    return {
      zoneSpreadRuleCount: zoneRows.length,
      zoneSpreadRuleResolved: zoneOut.resolvedSampleSize,
      zoneSpreadRuleWinRatePct: zoneOut.winRatePct,
      rangeRatioRuleCount: rangeRatioRows.length,
      rangeRatioRuleResolved: rrOut.resolvedSampleSize,
      rangeRatioRuleWinRatePct: rrOut.winRatePct,
      rangeRatioNonNullCount,
    };
  };

  // Hypothesis A: High-Delivery Accumulation (PIT-only: never backfill historical 21D trades from current-session footprint or sector feeds)
  const highDeliveryRows = rows.filter((row) => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const deliv = finiteOrNull(row.delivPer);
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    const pitNetBulkCr = computeNetBulkValueCrAsOfDate(
      params.bulkDeals,
      sym,
      cutoffDate,
      computeSignedBulkDealValueCr
    );
    const fpSupportsPit = isSameDayFootprint(cutoffDate) && footprintAccSymbols.has(sym);
    const hasInstitutionalSupport =
      (pitNetBulkCr !== null && pitNetBulkCr > 0) || fpSupportsPit;
    const pitInTop3Sector = row.shadowFilterTags?.inTop3Sector ?? null;
    const inTopSector = isSameDaySession(cutoffDate)
      ? topQuartileKeys.has(normalizeSectorKey(row.sector))
      : pitInTop3Sector === true;
    return deliv !== null && deliv >= 65 && hasInstitutionalSupport && inTopSector;
  });
  const highDeliveryOutcome = evaluateHypothesisOutcome(highDeliveryRows);
  const highDeliverySymbols = Array.from(
    new Set(highDeliveryRows.map((r) => r.symbol.trim().toUpperCase()))
  ).slice(0, 8);

  // Hypothesis B: Low-Beta / Defensive Rotation (PIT-only for historical rows; current sector feeds allowed only for active sessionDate)
  const defensiveRows = rows.filter((row) => {
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    if (isSameDaySession(cutoffDate)) {
      return isCautiousRegime && outperformingDefensiveKeys.has(normalizeSectorKey(row.sector));
    }
    const pitNiftyAboveEma44 = row.shadowFilterTags?.niftyAboveEma44 ?? null;
    const pitInTop3Sector = row.shadowFilterTags?.inTop3Sector ?? null;
    return pitNiftyAboveEma44 === false && pitInTop3Sector === true;
  });
  const defensiveOutcome = evaluateHypothesisOutcome(defensiveRows);
  const defensiveSymbols = Array.from(
    new Set(defensiveRows.map((r) => r.symbol.trim().toUpperCase()))
  ).slice(0, 8);

  // Hypothesis C: Volatility Contraction / Tight Base
  const isWaitingOrConsolidatingRow = (row: RadarLogbookResponse['rows'][number]): boolean => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    return (
      row.observationState === 'OBSERVING' ||
      row.entrySetupType === 'CONSOLIDATION_BREAKOUT' ||
      (isSameDayFootprint(cutoffDate) && footprintContractionSymbols.has(sym))
    );
  };
  const tightBaseRows = rows.filter((row) => {
    const low = finiteOrNull(row.plannedEntryZone?.low);
    const high = finiteOrNull(row.plannedEntryZone?.high);
    const zoneSpreadPct =
      low !== null && high !== null && low > 0 ? ((high - low) / low) * 100 : null;
    const isCompressedRange = zoneSpreadPct !== null && zoneSpreadPct > 0 && zoneSpreadPct <= 3.5;
    return isCompressedRange && isWaitingOrConsolidatingRow(row);
  });
  const tightBaseRangeRatioRows = rows.filter((row) => {
    const rr = rangeRatioByRow.get(row);
    return rr !== null && rr !== undefined && rr <= OHLC_VCP_RANGE_RATIO_MAX && isWaitingOrConsolidatingRow(row);
  });
  const tightBasePool = rows.filter(isWaitingOrConsolidatingRow);
  const tightBaseRowSymbols = new Set(tightBaseRows.map((r) => r.symbol.trim().toUpperCase()));
  const extraContractionSymbols =
    !sessionDate || footprintAsOfDate === sessionDate
      ? Array.from(footprintContractionSymbols).filter((sym) => !tightBaseRowSymbols.has(sym))
      : [];
  const tightBaseOutcome = evaluateHypothesisOutcome(
    tightBaseRows,
    extraContractionSymbols.length
  );
  const tightBaseComparison = buildOhlcVcpComparison(
    tightBaseRows,
    tightBaseRangeRatioRows,
    tightBasePool
  );
  const tightBaseSymbols = Array.from(
    new Set([
      ...tightBaseRows.map((r) => r.symbol.trim().toUpperCase()),
      ...extraContractionSymbols,
    ])
  ).slice(0, 8);

  // Hypothesis D: EMA44 Pullback + 5D Delivery Discipline (PIT entryTriggerPrice; fallback detectClosePrice only — NEVER latestClosePrice or historical footprint backfill)
  const ema44PullbackRows = rows.filter((row) => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const refPrice = finiteOrNull(row.entryTriggerPrice) ?? finiteOrNull(row.detectClosePrice);
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim();
    const history = params.historyBySymbol?.get(sym);
    if (!cutoffDate || refPrice === null || refPrice <= 0 || !Array.isArray(history)) return false;
    const pitBars = history
      .filter((bar) => bar && typeof bar.date === 'string' && bar.date <= cutoffDate)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));
    const triggerIndex = pitBars.findIndex((bar) => bar.date === cutoffDate);
    if (triggerIndex < 0) return false;
    const ema44 = finiteOrNull(calculateEmaSeries(pitBars.map((bar) => bar.close), 44)[triggerIndex]);
    if (ema44 === null || ema44 <= 0) return false;
    const nearEma44Support = refPrice >= ema44 * 0.98 && refPrice <= ema44 * 1.06;
    if (!nearEma44Support) return false;
    if (isSameDayFootprint(cutoffDate)) {
      const fp = footprintBySymbol.get(sym);
      if (fp?.deliveryEligibility) {
        const avg5D = finiteOrNull(fp.deliveryEligibility.average5D);
        const has5DHistory =
          Array.isArray(fp.deliveryEligibility.latestFiveDeliveryPct) &&
          fp.deliveryEligibility.latestFiveDeliveryPct.length >= 5;
        return Boolean(
          fp.deliveryEligibility.passA ||
            fp.deliveryEligibility.passB ||
            (has5DHistory && avg5D !== null && avg5D >= 55)
        );
      }
    }

    const deliv = finiteOrNull(row.delivPer);
    return deliv !== null && deliv >= 55;
  });
  const ema44PullbackOutcome = evaluateHypothesisOutcome(ema44PullbackRows);
  const ema44PullbackSymbols = Array.from(
    new Set(ema44PullbackRows.map((r) => r.symbol.trim().toUpperCase()))
  ).slice(0, 8);

  // Hypothesis E: VCP Contraction + RVOL >= 1.5 + Liquidity Context (PIT rvol & turnover; footprint fallback strictly same-day only)
  const passesRvolAndLiquidity = (row: RadarLogbookResponse['rows'][number]): boolean => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    const fp = isSameDayFootprint(cutoffDate) ? footprintBySymbol.get(sym) : undefined;
    const rvol = finiteOrNull(row.rvol) ?? finiteOrNull(fp?.volumeConfirmation?.rvol?.value);
    if (rvol === null || rvol < 1.5) return false;
    const turnover = finiteOrNull(row.avgTurnover20DCr);
    const fpLiquid = fp?.liquidity?.liquidityPass?.value === true;
    return (turnover !== null && turnover >= 10) || fpLiquid;
  };
  const vcpRvolPool = rows.filter(passesRvolAndLiquidity);
  const vcpRvolRows = vcpRvolPool.filter((row) => {
    const sym = (row.symbol || '').trim().toUpperCase();
    const cutoffDate = (row.entryTriggerDate || row.radarDetectedDate || '').trim() || null;
    const low = finiteOrNull(row.plannedEntryZone?.low);
    const high = finiteOrNull(row.plannedEntryZone?.high);
    const zoneSpreadPct =
      low !== null && high !== null && low > 0 ? ((high - low) / low) * 100 : null;
    return (
      (zoneSpreadPct !== null && zoneSpreadPct > 0 && zoneSpreadPct <= 3.5) ||
      (isSameDayFootprint(cutoffDate) && footprintContractionSymbols.has(sym))
    );
  });
  const vcpRvolRangeRatioRows = vcpRvolPool.filter((row) => {
    const rr = rangeRatioByRow.get(row);
    return rr !== null && rr !== undefined && rr <= OHLC_VCP_RANGE_RATIO_MAX;
  });
  const vcpRvolOutcome = evaluateHypothesisOutcome(vcpRvolRows);
  const vcpRvolComparison = buildOhlcVcpComparison(
    vcpRvolRows,
    vcpRvolRangeRatioRows,
    vcpRvolPool
  );
  const vcpRvolSymbols = Array.from(
    new Set(vcpRvolRows.map((r) => r.symbol.trim().toUpperCase()))
  ).slice(0, 8);

  const proposedStrategies: ProposedStrategy[] = [
    {
      id: 'HIGH_DELIVERY_ACCUMULATION',
      name: 'High-Delivery Accumulation',
      ruleSummary: 'deliveryPct >= 65% + PIT net bulk (<= entryDate) / footprint accumulation + top-quartile sector',
      sampleSize: highDeliveryOutcome.sampleSize,
      resolvedSampleSize: highDeliveryOutcome.resolvedSampleSize,
      winRatePct: highDeliveryOutcome.winRatePct,
      profitFactor: highDeliveryOutcome.profitFactor,
      avgReturnPct: highDeliveryOutcome.avgReturnPct,
      slHitRatePct: highDeliveryOutcome.slHitRatePct,
      t2HitCount: highDeliveryOutcome.t2HitCount,
      status: highDeliveryOutcome.status,
      matchingSymbols: highDeliverySymbols,
      rationale:
        highDeliveryOutcome.sampleSize === 0
          ? 'No logbook candidates currently meet >=65% delivery, institutional/bulk accumulation, and top-quartile sector strength.'
          : highDeliveryOutcome.winRatePct === null
            ? `${highDeliveryOutcome.sampleSize} matching sample(s) tracked; ${highDeliveryOutcome.resolvedSampleSize}/${DISCOVERY_MIN_SAMPLE} hard-resolved outcomes available (winRatePct kept null).`
            : `${highDeliveryOutcome.wins}/${highDeliveryOutcome.resolvedSampleSize} hard-resolved wins (${highDeliveryOutcome.winRatePct}%) across ${highDeliveryOutcome.sampleSize} high-delivery accumulation sample(s).`,
    },
    {
      id: 'LOW_BETA_DEFENSIVE_ROTATION',
      name: 'Low-Beta / Defensive Rotation',
      ruleSummary: 'Outperforming/LEADING sectors during cautious/defensive broad market regime',
      sampleSize: defensiveOutcome.sampleSize,
      resolvedSampleSize: defensiveOutcome.resolvedSampleSize,
      winRatePct: defensiveOutcome.winRatePct,
      profitFactor: defensiveOutcome.profitFactor,
      avgReturnPct: defensiveOutcome.avgReturnPct,
      slHitRatePct: defensiveOutcome.slHitRatePct,
      t2HitCount: defensiveOutcome.t2HitCount,
      status: defensiveOutcome.status,
      matchingSymbols: defensiveSymbols,
      rationale: !isCautiousRegime
        ? `Broad regime is ${marketRegime} (not cautious/defensive); defensive rotation hypothesis stays inactive.`
        : outperformingDefensiveSectors.length === 0
          ? `Regime is ${marketRegime}, but no sector currently shows positive/LEADING outperformance in local sector cache.`
          : defensiveOutcome.sampleSize === 0
            ? `${outperformingDefensiveSectors.length} outperforming sector(s) detected (${outperformingDefensiveSectors
                .slice(0, 3)
                .map((s) => s.sector)
                .join(', ')}), with 0 matching logbook rows.`
            : defensiveOutcome.winRatePct === null
              ? `${defensiveOutcome.sampleSize} sample(s) in outperforming defensive sectors; ${defensiveOutcome.resolvedSampleSize}/${DISCOVERY_MIN_SAMPLE} hard-resolved outcomes (winRatePct kept null).`
              : `${defensiveOutcome.wins}/${defensiveOutcome.resolvedSampleSize} hard-resolved wins (${defensiveOutcome.winRatePct}%) across ${outperformingDefensiveSectors.length} outperforming sector(s).`,
    },
    {
      id: 'VOLATILITY_CONTRACTION_TIGHT_BASE',
      name: 'Volatility Contraction / Tight Base',
      ruleSummary: 'Entry zone range <=3.5% or MA-proximal pullback contraction waiting for trigger',
      sampleSize: tightBaseOutcome.sampleSize,
      resolvedSampleSize: tightBaseOutcome.resolvedSampleSize,
      winRatePct: tightBaseOutcome.winRatePct,
      profitFactor: tightBaseOutcome.profitFactor,
      avgReturnPct: tightBaseOutcome.avgReturnPct,
      slHitRatePct: tightBaseOutcome.slHitRatePct,
      t2HitCount: tightBaseOutcome.t2HitCount,
      ohlcVcpComparison: tightBaseComparison,
      status: tightBaseOutcome.status,
      matchingSymbols: tightBaseSymbols,
      rationale:
        tightBaseOutcome.sampleSize === 0
          ? 'No compressed tight-base candidates detected in current 21D logbook or footprint cache.'
          : tightBaseOutcome.winRatePct === null
            ? `${tightBaseOutcome.sampleSize} tight-base candidate(s) in shadow watch; ${tightBaseOutcome.resolvedSampleSize}/${DISCOVERY_MIN_SAMPLE} hard-resolved outcomes (winRatePct kept null).`
            : `${tightBaseOutcome.wins}/${tightBaseOutcome.resolvedSampleSize} hard-resolved wins (${tightBaseOutcome.winRatePct}%) across ${tightBaseOutcome.sampleSize} tight-base setup(s).`,
    },
    {
      id: 'EMA44_PULLBACK_60D_DELIVERY',
      name: 'EMA44 Pullback + 5D Delivery Discipline',
      ruleSummary: 'PIT entryTriggerPrice (fallback detectClosePrice) within -2%/+6% of EMA44 + 5D delivery pass (A/B or >=55%)',
      sampleSize: ema44PullbackOutcome.sampleSize,
      resolvedSampleSize: ema44PullbackOutcome.resolvedSampleSize,
      winRatePct: ema44PullbackOutcome.winRatePct,
      profitFactor: ema44PullbackOutcome.profitFactor,
      avgReturnPct: ema44PullbackOutcome.avgReturnPct,
      slHitRatePct: ema44PullbackOutcome.slHitRatePct,
      t2HitCount: ema44PullbackOutcome.t2HitCount,
      status: ema44PullbackOutcome.status,
      matchingSymbols: ema44PullbackSymbols,
      rationale:
        ema44PullbackOutcome.sampleSize === 0
          ? 'No logbook candidates currently satisfy EMA44 support proximity (-2%/+6%) with verified 5D delivery discipline.'
          : ema44PullbackOutcome.winRatePct === null
            ? `${ema44PullbackOutcome.sampleSize} EMA44 pullback sample(s) tracked; ${ema44PullbackOutcome.resolvedSampleSize}/${DISCOVERY_MIN_SAMPLE} hard-resolved outcomes (winRatePct kept null).`
            : `${ema44PullbackOutcome.wins}/${ema44PullbackOutcome.resolvedSampleSize} hard-resolved wins (${ema44PullbackOutcome.winRatePct}%) across ${ema44PullbackOutcome.sampleSize} EMA44 pullback sample(s).`,
    },
    {
      id: 'VCP_CONTRACTION_RVOL',
      name: 'VCP Contraction + RVOL >= 1.5',
      ruleSummary: 'Compressed range (<=3.5% zone or pullback contraction) + RVOL >= 1.5 + liquidity pass',
      sampleSize: vcpRvolOutcome.sampleSize,
      resolvedSampleSize: vcpRvolOutcome.resolvedSampleSize,
      winRatePct: vcpRvolOutcome.winRatePct,
      profitFactor: vcpRvolOutcome.profitFactor,
      avgReturnPct: vcpRvolOutcome.avgReturnPct,
      slHitRatePct: vcpRvolOutcome.slHitRatePct,
      t2HitCount: vcpRvolOutcome.t2HitCount,
      ohlcVcpComparison: vcpRvolComparison,
      status: vcpRvolOutcome.status,
      matchingSymbols: vcpRvolSymbols,
      rationale:
        vcpRvolOutcome.sampleSize === 0
          ? 'No compressed VCP candidates currently satisfy RVOL >= 1.5 with verified liquidity (>= ₹10 Cr/day or footprint pass).'
          : vcpRvolOutcome.winRatePct === null
            ? `${vcpRvolOutcome.sampleSize} VCP+RVOL sample(s) tracked; ${vcpRvolOutcome.resolvedSampleSize}/${DISCOVERY_MIN_SAMPLE} hard-resolved outcomes (winRatePct kept null).`
            : `${vcpRvolOutcome.wins}/${vcpRvolOutcome.resolvedSampleSize} hard-resolved wins (${vcpRvolOutcome.winRatePct}%) across ${vcpRvolOutcome.sampleSize} VCP+RVOL sample(s).`,
    },
  ];

  const candidateReadyCount = proposedStrategies.filter((s) => s.status === 'CANDIDATE_READY').length;
  const shadowTestingCount = proposedStrategies.filter((s) => s.status === 'SHADOW_TESTING').length;
  const insufficientDataCount = proposedStrategies.filter(
    (s) => s.status === 'INSUFFICIENT_DATA'
  ).length;

  const findings: string[] = [
    activated
      ? `Strategy Discovery Lab ACTIVE (${activationReasons.join(' ')})`
      : `Strategy Discovery Lab in passive shadow mode (${marketRegime}, primary signal count ${primarySetupSignalCount}).`,
    `Evaluated ${proposedStrategies.length} deterministic hypotheses: ${candidateReadyCount} CANDIDATE_READY, ${shadowTestingCount} SHADOW_TESTING, ${insufficientDataCount} INSUFFICIENT_DATA.`,
  ];

  const isNewSession = !existing?.rollingHistory.some((item) => item.sessionDate === sessionDate);
  const nextSnapshot: StrategyDiscoveryDeskSnapshot = {
    department: 'strategyDiscoveryDesk',
    rulesVersion: STRATEGY_DISCOVERY_RULES_VERSION,
    lastProcessedSessionDate: existing?.lastProcessedSessionDate && existing.lastProcessedSessionDate > sessionDate
      ? existing.lastProcessedSessionDate
      : sessionDate,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    activated,
    activationReasons,
    marketRegime,
    primarySetupSignalCount,
    primaryFailureRatePct,
    proposedStrategies,
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          activated,
          candidateReadyCount,
          shadowTestingCount,
          insufficientDataCount,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}

