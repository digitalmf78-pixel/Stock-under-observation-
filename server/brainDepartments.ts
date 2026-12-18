import fs from 'node:fs';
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
import { atomicWriteJsonSync } from './filePersistence.ts';
import { isOfficialIndianSourceLabel } from './fundamentalAudit.ts';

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
  footprintTotalAnalyzed: number;
  earlyAccumulationCount: number;
  confirmedSwingCount: number;
  distributionTrapCount: number;
  selectedFinalCount: number;
  officialFundamentalsCount: number;
  secondaryFundamentalsCount: number;
  unverifiedFundamentalsCount: number;
  bulkDealProvenance: string;
  bulkDealCount30d: number;
  latestBulkDealDate: string | null;
  bulkBuyValueCr: number | null;
  bulkSellValueCr: number | null;
  fiiDiiStatus: string;
  fiiNetCr: number | null;
  diiNetCr: number | null;
  anomalies: string[];
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    distributionTrapCount: number;
    confirmedSwingCount: number;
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

export interface SectorWatchDeskSnapshot {
  department: 'sectorWatchDesk';
  lastProcessedSessionDate: string | null;
  lastUpdatedUtc: string;
  sessionsProcessed: number;
  feedSource: 'LIVE_DAMPED' | 'EOD_FALLBACK' | 'UNAVAILABLE';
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
    source: string;
  }>;
  findings: string[];
  rollingHistory: Array<{
    sessionDate: string;
    feedSource: 'LIVE_DAMPED' | 'EOD_FALLBACK' | 'UNAVAILABLE';
    heavyweightDampedCount: number;
    announcementRiskCount: number;
    topSector: string | null;
  }>;
}

export interface BrainDeskInputs {
  sessionDate: string;
  logbook: RadarLogbookResponse;
  footprint: InstitutionalFootprintScanResponse | null;
  fundamentals: Iterable<FundamentalProfile>;
  bulkDeals: ReadonlyArray<BulkBlockDealItem>;
  fiiDiiDaily?: {
    status?: string | null;
    fiiNetCr?: number | null;
    diiNetCr?: number | null;
  } | null;
  liveSectorSnapshot: LiveSectorRotationResponse | null;
  eodSectorSentiment: ReadonlyArray<SectorSentimentItem>;
  announcementsSnapshot: MarketAnnouncementsResponse | null;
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

export function getBrainDeskFilePath(
  fileName: string,
  brainDir: string = DEFAULT_BRAIN_DIR
): string {
  return path.join(brainDir, fileName);
}

function readDeskJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as T;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeDeskJson<T>(filePath: string, data: T): void {
  atomicWriteJsonSync(filePath, data, { pretty: true, preserveBackup: true });
}

export function loadRadarLogbookDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): RadarLogbookDeskSnapshot | null {
  return readDeskJson<RadarLogbookDeskSnapshot>(
    getBrainDeskFilePath('radar_logbook_desk.json', brainDir)
  );
}

export function loadInstitutionalDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): InstitutionalDeskSnapshot | null {
  return readDeskJson<InstitutionalDeskSnapshot>(
    getBrainDeskFilePath('institutional_desk.json', brainDir)
  );
}

export function loadVolatilityBreakoutDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): VolatilityBreakoutDeskSnapshot | null {
  return readDeskJson<VolatilityBreakoutDeskSnapshot>(
    getBrainDeskFilePath('volatility_breakout_desk.json', brainDir)
  );
}

export function loadSectorWatchDesk(
  brainDir: string = DEFAULT_BRAIN_DIR
): SectorWatchDeskSnapshot | null {
  return readDeskJson<SectorWatchDeskSnapshot>(
    getBrainDeskFilePath('sector_watch_desk.json', brainDir)
  );
}

function appendRolling<T extends { sessionDate: string }>(
  prev: ReadonlyArray<T>,
  nextItem: T
): T[] {
  const filtered = prev.filter((item) => item.sessionDate !== nextItem.sessionDate);
  filtered.push(nextItem);
  return filtered.slice(-MAX_ROLLING_HISTORY);
}

export function runRadarLogbookDesk(params: {
  sessionDate: string;
  logbook: RadarLogbookResponse;
  force?: boolean;
  brainDir?: string;
}): { snapshot: RadarLogbookDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('radar_logbook_desk.json', brainDir);
  const existing = readDeskJson<RadarLogbookDeskSnapshot>(filePath);
  const sessionDate = (params.sessionDate || params.logbook.summary?.windowEndDate || '').trim();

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

  const isNewSession = !existing || existing.lastProcessedSessionDate !== sessionDate;
  const nextSnapshot: RadarLogbookDeskSnapshot = {
    department: 'radarLogbookDesk',
    lastProcessedSessionDate: sessionDate || existing?.lastProcessedSessionDate || null,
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
  fiiDiiDaily?: BrainDeskInputs['fiiDiiDaily'];
  force?: boolean;
  brainDir?: string;
}): { snapshot: InstitutionalDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('institutional_desk.json', brainDir);
  const existing = readDeskJson<InstitutionalDeskSnapshot>(filePath);
  const sessionDate = (params.sessionDate || params.footprint?.asOfDate || '').trim();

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

  let latestBulkDealDate: string | null = null;
  let buySumCr = 0;
  let sellSumCr = 0;
  let sawValue = false;
  for (const deal of params.bulkDeals) {
    if (deal.date && (!latestBulkDealDate || deal.date > latestBulkDealDate)) {
      latestBulkDealDate = deal.date;
    }
    const qty = finiteOrNull(deal.quantity);
    const price = finiteOrNull(deal.tradePrice);
    if (qty !== null && price !== null) {
      const valueCr = (qty * price) / 1e7;
      sawValue = true;
      if (String(deal.buySell || '').toUpperCase() === 'BUY') buySumCr += valueCr;
      else if (String(deal.buySell || '').toUpperCase() === 'SELL') sellSumCr += valueCr;
    }
  }

  const bulkBuyValueCr = sawValue ? round2(buySumCr) : null;
  const bulkSellValueCr = sawValue ? round2(sellSumCr) : null;
  const bulkDealProvenance = latestBulkDealDate
    ? `Bulk Deals: As of T-1 Close (${latestBulkDealDate} EOD Verified)`
    : 'Bulk Deals: As of T-1 Close (UNAVAILABLE)';

  const fiiDiiStatus = params.fiiDiiDaily?.status?.trim() || 'UNAVAILABLE';
  const fiiNetCr = finiteOrNull(params.fiiDiiDaily?.fiiNetCr);
  const diiNetCr = finiteOrNull(params.fiiDiiDaily?.diiNetCr);

  const fp = params.footprint;
  const totalAnalyzed = fp?.totalAnalyzed ?? 0;
  const earlyAcc = fp?.earlyAccumulationCount ?? 0;
  const confirmed = fp?.confirmedSwingCount ?? 0;
  const distTraps = fp?.distributionTrapCount ?? 0;
  const selectedFinal = fp?.selectedFinalCandidates?.length ?? 0;

  const anomalies: string[] = [];
  if (totalAnalyzed > 0 && distTraps >= Math.max(10, Math.ceil(totalAnalyzed * 0.2))) {
    anomalies.push(
      `Elevated distribution traps: ${distTraps}/${totalAnalyzed} analyzed stocks flagged.`
    );
  }
  if (bulkSellValueCr !== null && bulkBuyValueCr !== null && bulkSellValueCr > bulkBuyValueCr * 1.5 && bulkSellValueCr >= 100) {
    anomalies.push(
      `Heavy T-1 bulk/block selling bias: Sell ₹${bulkSellValueCr} Cr vs Buy ₹${bulkBuyValueCr} Cr.`
    );
  }
  if (fiiDiiStatus === 'BOTH_SELLERS_STOP') {
    anomalies.push('FII & DII both net sellers (BOTH_SELLERS_STOP regime signal).');
  }

  const findings: string[] = [
    `Fundamental provenance: ${officialFundamentalsCount} official XBRL/BSE, ${secondaryFundamentalsCount} secondary Screener, ${unverifiedFundamentalsCount} unverified/blocked.`,
    `${bulkDealProvenance} · ${params.bulkDeals.length} deal(s) (Buy ${bulkBuyValueCr === null ? 'UNAVAILABLE' : `₹${bulkBuyValueCr} Cr`} / Sell ${bulkSellValueCr === null ? 'UNAVAILABLE' : `₹${bulkSellValueCr} Cr`}).`,
    `Institutional Footprint (${fp?.asOfDate || 'UNAVAILABLE'}): ${earlyAcc} early accumulation, ${confirmed} confirmed swing, ${distTraps} distribution traps, ${selectedFinal} final allocated.`,
    `FII/DII flow status: ${fiiDiiStatus} (FII ${fiiNetCr === null ? 'UNAVAILABLE' : `₹${fiiNetCr} Cr`} | DII ${diiNetCr === null ? 'UNAVAILABLE' : `₹${diiNetCr} Cr`}).`,
  ];

  const isNewSession = !existing || existing.lastProcessedSessionDate !== sessionDate;
  const nextSnapshot: InstitutionalDeskSnapshot = {
    department: 'institutionalDesk',
    lastProcessedSessionDate: sessionDate || existing?.lastProcessedSessionDate || null,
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
    latestBulkDealDate,
    bulkBuyValueCr,
    bulkSellValueCr,
    fiiDiiStatus,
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
  const existing = readDeskJson<VolatilityBreakoutDeskSnapshot>(filePath);
  const sessionDate = (params.sessionDate || params.logbook.summary?.windowEndDate || '').trim();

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
      missedExpiredCount: 0,
      returnSum: 0,
      returnCount: 0,
    });
  }

  let totalResolved = 0;
  let totalHold = 0;
  let totalFail = 0;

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
      if (row.t1Hit || row.t2Hit) {
        b.t1OrT2HitCount += 1;
        b.holdingCount += 1;
        totalResolved += 1;
        totalHold += 1;
      } else if (row.slHit) {
        b.slHitCount += 1;
        totalResolved += 1;
        totalFail += 1;
      } else if (row.profitLossStatus === 'PROFIT' || (row.cumulativeReturnPct !== null && row.cumulativeReturnPct >= 0)) {
        b.holdingCount += 1;
        totalResolved += 1;
        totalHold += 1;
      } else if (row.profitLossStatus === 'LOSS') {
        totalResolved += 1;
        totalFail += 1;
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
    `Breakout/entry stability across ${totalResolved} resolved setups: Hold rate ${overallHoldRatePct === null ? 'UNAVAILABLE' : `${overallHoldRatePct}%`}, Failure rate ${overallFailureRatePct === null ? 'UNAVAILABLE' : `${overallFailureRatePct}%`}.`,
  ];
  if (failureWatch.length > 0) {
    findings.push(...failureWatch);
  } else if (totalResolved === 0) {
    findings.push('No resolved SL/target/invalidated setups yet — keeping watch without fabricating failure rates.');
  } else {
    findings.push('No setup currently exceeds the 45% breakout-failure spike threshold (n >= 3).');
  }

  const isNewSession = !existing || existing.lastProcessedSessionDate !== sessionDate;
  const nextSnapshot: VolatilityBreakoutDeskSnapshot = {
    department: 'volatilityBreakoutDesk',
    lastProcessedSessionDate: sessionDate || existing?.lastProcessedSessionDate || null,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    overallHoldRatePct,
    overallFailureRatePct,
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
  force?: boolean;
  brainDir?: string;
}): { snapshot: SectorWatchDeskSnapshot; skippedAsDuplicate: boolean } {
  const brainDir = params.brainDir ?? DEFAULT_BRAIN_DIR;
  const filePath = getBrainDeskFilePath('sector_watch_desk.json', brainDir);
  const existing = readDeskJson<SectorWatchDeskSnapshot>(filePath);
  const sessionDate = (params.sessionDate || '').trim();

  if (
    !params.force &&
    existing &&
    sessionDate &&
    existing.lastProcessedSessionDate === sessionDate
  ) {
    return { snapshot: existing, skippedAsDuplicate: true };
  }

  const eodBySector = new Map(params.eodSectorSentiment.map((s) => [s.sector, s] as const));
  let feedSource: SectorWatchDeskSnapshot['feedSource'] = 'UNAVAILABLE';
  let feedAsOf: string | null = null;
  let entries: SectorWatchEntry[] = [];

  if (params.liveSectorSnapshot && params.liveSectorSnapshot.items.length > 0) {
    feedSource = 'LIVE_DAMPED';
    feedAsOf = params.liveSectorSnapshot.fetchedAtUtc || null;
    entries = params.liveSectorSnapshot.items.map((item) => {
      const eod = eodBySector.get(item.sector);
      return {
        sector: item.sector,
        primaryChangePct: finiteOrNull(item.effectiveBlendedChangePct ?? item.changePct),
        indexChangePct: finiteOrNull(item.changePct),
        universeAvgChangePct: finiteOrNull(item.universeLiveAvgChangePct),
        heavyweightDivergenceDamped: Boolean(item.heavyweightDivergenceDamped),
        breadthPct: finiteOrNull(eod?.breadthPct),
        avgDeliveryPct: finiteOrNull(eod?.avgDeliveryPct),
        rotationStatus: item.rrgQuadrant || eod?.regime || 'UNAVAILABLE',
      };
    });
  } else if (params.eodSectorSentiment.length > 0) {
    feedSource = 'EOD_FALLBACK';
    feedAsOf = sessionDate || null;
    entries = params.eodSectorSentiment.map((sec) => ({
      sector: sec.sector,
      primaryChangePct: finiteOrNull(sec.avgChangePct),
      indexChangePct: null,
      universeAvgChangePct: finiteOrNull(sec.avgChangePct),
      heavyweightDivergenceDamped: false,
      breadthPct: finiteOrNull(sec.breadthPct),
      avgDeliveryPct: finiteOrNull(sec.avgDeliveryPct),
      rotationStatus: sec.regime || 'UNAVAILABLE',
    }));
  }

  const sorted = entries
    .slice()
    .sort((a, b) => (b.primaryChangePct ?? -999) - (a.primaryChangePct ?? -999));
  const topSectors = sorted.slice(0, 4);
  const laggingSectors = sorted.slice(-4).reverse();
  const dampedSectors = entries.filter((e) => e.heavyweightDivergenceDamped).map((e) => e.sector);

  const rawAnnouncements = params.announcementsSnapshot?.items ?? [];
  const announcementRedFlags = rawAnnouncements
    .filter((item) => item.category === 'RISK_ALERT' || item.sentiment === 'NEGATIVE')
    .slice(0, 6)
    .map((item) => ({
      symbol: item.symbol || item.companyName || 'MARKET',
      headline: (item.headline || '').slice(0, 140),
      publishedAtUtc: item.publishedAtUtc || null,
      source: item.exchange || 'FILING',
    }));

  const findings: string[] = [
    `Sector rotation feed: ${feedSource} (as of ${feedAsOf || 'UNAVAILABLE'}), covering ${entries.length} sector(s).`,
    dampedSectors.length > 0
      ? `Heavyweight distortion damped (heavyweightDivergenceDamped) on: ${dampedSectors.join(', ')}.`
      : 'No heavyweight index divergence damping triggered in the active sector snapshot.',
    `Announcement red-flag watch: ${announcementRedFlags.length} negative/risk alert filing(s) tracked from cached announcements.`,
  ];

  const isNewSession = !existing || existing.lastProcessedSessionDate !== sessionDate;
  const nextSnapshot: SectorWatchDeskSnapshot = {
    department: 'sectorWatchDesk',
    lastProcessedSessionDate: sessionDate || existing?.lastProcessedSessionDate || null,
    lastUpdatedUtc: new Date().toISOString(),
    sessionsProcessed: (existing?.sessionsProcessed ?? 0) + (isNewSession && sessionDate ? 1 : 0),
    feedSource,
    feedAsOf,
    heavyweightDampedCount: dampedSectors.length,
    dampedSectors,
    topSectors,
    laggingSectors,
    announcementRiskCount: announcementRedFlags.length,
    announcementRedFlags,
    findings,
    rollingHistory: sessionDate
      ? appendRolling(existing?.rollingHistory ?? [], {
          sessionDate,
          feedSource,
          heavyweightDampedCount: dampedSectors.length,
          announcementRiskCount: announcementRedFlags.length,
          topSector: topSectors[0]?.sector ?? null,
        })
      : (existing?.rollingHistory ?? []),
  };

  writeDeskJson(filePath, nextSnapshot);
  return { snapshot: nextSnapshot, skippedAsDuplicate: false };
}
