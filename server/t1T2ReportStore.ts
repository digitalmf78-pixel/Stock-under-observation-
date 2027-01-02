import path from 'node:path';
import type {
  LiveStockQuote,
  T1T2DailyPresenceStatus,
  T1T2DailyReportItem,
  T1T2DailyReportResponse,
} from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { toIstDateIso } from './liveFetcher.ts';
import { nsePipeline } from './nsePipeline.ts';
import { getLastNseTradingSessionDate, isNseTradingSessionDate } from '../src/utils/quoteFreshness.ts';
import { fetchLiveYahooQuote, getNseCalendarSets } from './paperTradeStore.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';
import type { InstShareholdingDelta } from './pitAuditHelpers.ts';

interface StoredSnapshotEntry {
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
  // Point-in-time audit fields persisted on new/latest EOD runs (nullable, never fabricated)
  sectorRs20Pct?: number | null;
  ema21Above44?: boolean | null;
  distFromEma21Pct?: number | null;
  clv?: number | null;
  rangeRatio10to40?: number | null;
  instShareholdingDelta?: InstShareholdingDelta | null;
}

interface T1T2SnapshotsFile {
  quarantineReviewed?: true;
  updatedAtUtc: string;
  snapshotsByDate: Record<string, StoredSnapshotEntry[]>;
}

function snapshotsFilePath(): string {
  return path.join(process.cwd(), 'data', 'research', 't1_t2_daily_snapshots.json');
}

function isT1T2SnapshotsFile(val: unknown): val is Partial<T1T2SnapshotsFile> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const byDate = (val as Partial<T1T2SnapshotsFile>).snapshotsByDate;
  if (!byDate || typeof byDate !== 'object' || Array.isArray(byDate)) return false;
  return Object.entries(byDate).every(([date, rows]) =>
    isValidIsoCalendarDateFast(date) && Array.isArray(rows) && rows.every(isValidStoredSnapshotEntry)
  );
}

function isValidStoredSnapshotEntry(val: unknown): val is StoredSnapshotEntry {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const e = val as Record<string, unknown>;
  const validTier = e.swingTier === 'TIER_1_READY' || e.swingTier === 'TIER_2_ACCUMULATION';
  return (
    typeof e.symbol === 'string' &&
    e.symbol.trim().length > 0 &&
    validTier &&
    typeof e.closePrice === 'number' &&
    Number.isFinite(e.closePrice) &&
    e.closePrice > 0
  );
}

function sanitizeSnapshotsByDate(
  raw: Record<string, unknown>
): Record<string, StoredSnapshotEntry[]> {
  const out: Record<string, StoredSnapshotEntry[]> = {};
  for (const [dt, entries] of Object.entries(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || !Array.isArray(entries)) continue;
    const bySym = new Map<string, StoredSnapshotEntry>();
    for (const item of entries) {
      if (!isValidStoredSnapshotEntry(item)) continue;
      const sym = item.symbol.trim().toUpperCase();
      bySym.set(sym, { ...item, symbol: sym });
    }
    out[dt] = Array.from(bySym.values());
  }
  return out;
}

function loadSnapshotsFile(throwOnCorruptWithoutBackup = false, onBackupRecovered?: () => void): T1T2SnapshotsFile {
  const file = snapshotsFilePath();
  const parsed = readJsonSafe<Partial<T1T2SnapshotsFile>>(
    file,
    { updatedAtUtc: '', snapshotsByDate: {} },
    {
      validate: isT1T2SnapshotsFile,
      throwOnCorruptWithoutBackup,
      onBackupRecovered,
    }
  );
  const rawByDate =
    parsed.snapshotsByDate &&
    typeof parsed.snapshotsByDate === 'object' &&
    !Array.isArray(parsed.snapshotsByDate)
      ? (parsed.snapshotsByDate as Record<string, unknown>)
      : {};
  return {
    quarantineReviewed: parsed.quarantineReviewed === true ? true : undefined,
    updatedAtUtc: typeof parsed.updatedAtUtc === 'string' ? parsed.updatedAtUtc : '',
    snapshotsByDate: sanitizeSnapshotsByDate(rawByDate),
  };
}

// Legacy snapshots predate the tier quarantine. Only remove a row with positive
// evidence on or before its own EOD. Preserve dates and entries without history.
export function reviewSnapshotQuarantines(
  store: T1T2SnapshotsFile,
  getHistory: (symbol: string) => DailyBhavRow[]
): boolean {
  if (store.quarantineReviewed) return false;
  let complete = true;
  let removed = false;
  for (const [date, entries] of Object.entries(store.snapshotsByDate)) {
    const kept = entries.filter(({ symbol }) => {
      const history = getHistory(symbol);
      if (!history.some((bar) => bar.date === date)) {
        complete = false;
        return true;
      }
      return !detectUnadjustedDiscontinuityQuarantine(history, date);
    });
    if (kept.length !== entries.length) {
      store.snapshotsByDate[date] = kept;
      removed = true;
    }
  }
  if (complete) store.quarantineReviewed = true;
  return removed || complete;
}

export function loadT1T2DailySnapshotsReadOnly(): T1T2SnapshotsFile {
  const store = loadSnapshotsFile(false);
  if (nsePipeline.isLoaded() && nsePipeline.isRecentHistoryComplete()) {
    reviewSnapshotQuarantines(store, (symbol) => nsePipeline.getHistoryForSymbol(symbol));
  }
  return store;
}

export function shouldEvaluateT1T2Snapshot(params: {
  recentHistoryComplete: boolean;
  existingSnapshot: StoredSnapshotEntry[] | undefined;
  isLatestDate: boolean;
}): boolean {
  // Never calculate or persist a new historical/latest snapshot from an incomplete
  // Bhavcopy archive. Doing so can turn a missing data day into a false empty report.
  if (!params.recentHistoryComplete) return false;
  return (
    params.existingSnapshot === undefined ||
    params.isLatestDate ||
    params.existingSnapshot.length === 0
  );
}

export function syncT1T2DailySnapshots(): T1T2SnapshotsFile {
  const { latestDate, sessionDates } = nsePipeline.getScreenerSessionMeta();
  let recoveredBackup = false;
  const store = loadSnapshotsFile(true, () => { recoveredBackup = true; });
  const recentComplete = nsePipeline.isRecentHistoryComplete();
  let dirty = recentComplete && reviewSnapshotQuarantines(store, (symbol) => nsePipeline.getHistoryForSymbol(symbol));

  // Backfill recent Bhavcopy sessions if not yet memorized, and refresh latestDate or
  // previously empty recent snapshots when recent history is complete.
  // Never overwrite saved T1/T2 snapshots with empty [] while recent history is incomplete.
  // Historical snapshot dates already persisted are strictly preserved (never deleted).
  const recentDates = sessionDates.slice(-10);
  for (const dt of recentDates) {
    const existing = store.snapshotsByDate[dt];
    const shouldEvaluate = shouldEvaluateT1T2Snapshot({
      recentHistoryComplete: recentComplete,
      existingSnapshot: existing,
      isLatestDate: dt === latestDate,
    });
    if (shouldEvaluate) {
      const snap = nsePipeline.getT1T2SnapshotForDate(dt);
      const prevLen = existing?.length ?? -1;
      const newStr = JSON.stringify(snap);
      const oldStr = existing ? JSON.stringify(existing) : '';
      if (prevLen === -1 || newStr !== oldStr) {
        store.snapshotsByDate[dt] = snap;
        dirty = true;
      }
    }
  }

  if (dirty || recoveredBackup) {
    store.updatedAtUtc = new Date().toISOString();
    atomicWriteJsonSync(snapshotsFilePath(), store, { pretty: true, preserveBackup: true, validate: isT1T2SnapshotsFile });
  }

  return store;
}

export async function buildT1T2DailyReport(options?: {
  includeLive?: boolean;
  forceRefresh?: boolean;
}): Promise<T1T2DailyReportResponse> {
  const store = syncT1T2DailySnapshots();
  const { latestDate, rows: allScreenerRows } = nsePipeline.getScreenerSessionMeta();

  const calendar = getNseCalendarSets();
  const cutoff = latestDate || toIstDateIso();
  const memorizedDates = Object.keys(store.snapshotsByDate)
    .filter(date => date <= cutoff && isNseTradingSessionDate(date, calendar)).sort();
  const todayDate = latestDate || memorizedDates.at(-1) || cutoff;
  const yesterdayDate = getLastNseTradingSessionDate(todayDate, calendar);
  const todayEntries = store.snapshotsByDate[todayDate];
  const yesterdayEntries = store.snapshotsByDate[yesterdayDate];
  const comparable = todayEntries !== undefined && yesterdayEntries !== undefined;

  const todayMap = new Map<string, StoredSnapshotEntry>();
  for (const e of todayEntries ?? []) todayMap.set(e.symbol, e);

  const yesterdayMap = new Map<string, StoredSnapshotEntry>();
  for (const e of yesterdayEntries ?? []) yesterdayMap.set(e.symbol, e);

  const screenerBySym = new Map(allScreenerRows.map((r) => [r.symbol, r]));

  // Build symbol -> Set of memorized dates appeared in T1/T2
  const dateSetsBySymbol = new Map<string, Set<string>>();
  for (const dt of memorizedDates) {
    const list = store.snapshotsByDate[dt] || [];
    for (const item of list) {
      let set = dateSetsBySymbol.get(item.symbol);
      if (!set) {
        set = new Set<string>();
        dateSetsBySymbol.set(item.symbol, set);
      }
      set.add(dt);
    }
  }

  const allReportSymbols = Array.from(
    new Set<string>([...todayMap.keys(), ...yesterdayMap.keys()])
  );

  // Optionally fetch Yahoo Finance live quotes in chunks of 8
  const liveMap = new Map<string, LiveStockQuote>();
  if (options?.includeLive) {
    const force = options?.forceRefresh === true;
    for (let i = 0; i < allReportSymbols.length; i += 8) {
      const chunk = allReportSymbols.slice(i, i + 8);
      const quotes = await Promise.all(
        chunk.map((sym) => fetchLiveYahooQuote(sym, force))
      );
      for (let j = 0; j < chunk.length; j++) {
        liveMap.set(chunk[j], quotes[j]);
      }
    }
  }

  const previousSession = new Map(memorizedDates.map(date => [date, getLastNseTradingSessionDate(date, calendar)]));

  const items: T1T2DailyReportItem[] = allReportSymbols.map((sym) => {
    const tEntry = todayMap.get(sym);
    const yEntry = yesterdayMap.get(sym);
    const cur = screenerBySym.get(sym);
    const base = tEntry || yEntry!;

    const todayTier = tEntry?.swingTier ?? (todayEntries ? 'NONE' : 'WAIT_FOR_DATA');
    const yesterdayTier = yEntry?.swingTier ?? (yesterdayEntries ? 'NONE' : 'WAIT_FOR_DATA');

    let presenceStatus: T1T2DailyPresenceStatus = 'WAIT_FOR_DATA';
    if (comparable) {
      if (tEntry && yEntry) presenceStatus = 'DAILY_REPEAT';
      else presenceStatus = tEntry ? 'NEW_TODAY' : 'YESTERDAY_ONLY';
    }

    const seenSet = dateSetsBySymbol.get(sym) || new Set<string>();
    const datesAppeared = Array.from(seenSet).sort((a, b) => b.localeCompare(a));

    let consecutiveDays = 0;
    let cursor: string | undefined = tEntry ? todayDate : yesterdayDate;
    while (cursor && seenSet.has(cursor)) {
      consecutiveDays++;
      cursor = previousSession.get(cursor);
    }

    const scannerEodClose = cur?.closePrice ?? base.closePrice;
    const liveQ = liveMap.get(sym);
    const livePrice = liveQ?.available && liveQ.livePrice !== null ? liveQ.livePrice : null;
    const liveVsScannerEodInr =
      livePrice !== null ? Number((livePrice - scannerEodClose).toFixed(2)) : null;
    const liveVsScannerEodPct =
      livePrice !== null && scannerEodClose > 0
        ? Number((((livePrice - scannerEodClose) / scannerEodClose) * 100).toFixed(2))
        : null;

    const isIpo = cur?.isIpo ?? base.isIpo;
    const sector =
      cur?.providerSector || base.sector || (isIpo ? 'IPO / Recent Listings' : 'Unclassified');

    return {
      symbol: sym,
      companyName: cur?.companyName || base.companyName || '',
      sector,
      isIpo,
      marketCapCr: cur?.marketCapCr ?? null,
      marketCapCategory: cur?.marketCapCategory ?? 'UNKNOWN',
      listingDate: cur?.listingDate || base.listingDate || '',
      sessionsCount: cur?.sessionsCount ?? base.sessionsCount,
      todayTier,
      yesterdayTier,
      presenceStatus,
      consecutiveDays,
      daysSeenInHistory: datesAppeared.length,
      datesAppeared,
      scannerEodClose,
      yesterdayEodClose: yEntry ? yEntry.closePrice : null,
      eodChangePct: cur?.changePct ?? base.changePct,
      rvol: cur?.rvol ?? base.rvol,
      delivPer: cur?.delivPer ?? base.delivPer,
      delivQtyRatio: cur?.delivQtyRatio ?? base.delivQtyRatio,
      rsi14: cur?.rsi14 ?? base.rsi14,
      ema21: cur?.ema21 ?? base.ema21,
      ema44: cur ? cur.ema44 : base.ema44,
      aboveEma44: cur ? cur.aboveEma44 : base.aboveEma44,
      deliveryMean5: cur ? cur.deliveryMean5 : base.deliveryMean5,
      aStreak21: cur ? cur.aStreak21 : base.aStreak21,
      bStreak21: cur ? cur.bStreak21 : base.bStreak21,
      dailyGt60Count: cur ? cur.dailyGt60Count : base.dailyGt60Count,
      valid30dSessions: cur ? cur.valid30dSessions : base.valid30dSessions,
      aboveEma21: cur?.aboveEma21 ?? base.aboveEma21,
      ema21AboveEma44: cur?.ema21AboveEma44 ?? null,
      ema21Cross44Bullish: cur?.ema21Cross44Bullish ?? false,
      avgTurnover20DCr: cur?.avgTurnover20DCr ?? base.avgTurnover20DCr,
      uTurnStatus: cur?.uTurnStatus ?? null,
      fundamentalCoverage: cur?.fundamentalCoverage ?? 'MISSING',
      fundamentalFreshness: cur?.fundamentalFreshness ?? 'NOT_AVAILABLE',
      livePrice,
      liveVsScannerEodPct,
      liveVsScannerEodInr,
      liveLastUpdated: liveQ?.available ? liveQ.lastUpdated ?? null : null,
      liveMarketTimeIst: liveQ?.available ? liveQ.marketTimeIst : '',
      liveMarketDateIst: liveQ?.available ? liveQ.marketDateIst ?? null : null,
      liveMarketState: liveQ?.available ? liveQ.marketState : '',
      liveIsStale: liveQ?.available ? Boolean(liveQ.isStale) : undefined,
      liveSourceNote: liveQ
        ? liveQ.available
          ? liveQ.marketTimeIst || 'Yahoo Finance'
          : 'DATA NOT AVAILABLE'
        : '',
    };
  });

  // Sort: DAILY_REPEAT first, then NEW_TODAY, then YESTERDAY_ONLY; within group T1 before T2, then IPOs/RVOL
  const presenceRank: Record<T1T2DailyPresenceStatus, number> = {
    DAILY_REPEAT: 0,
    NEW_TODAY: 1,
    YESTERDAY_ONLY: 2,
    WAIT_FOR_DATA: 3,
  };
  const tierRank = { TIER_1_READY: 0, TIER_2_ACCUMULATION: 1, NONE: 2, WAIT_FOR_DATA: 3 };

  items.sort((a, b) => {
    const pDiff = presenceRank[a.presenceStatus] - presenceRank[b.presenceStatus];
    if (pDiff !== 0) return pDiff;
    const tDiff = tierRank[a.todayTier] - tierRank[b.todayTier];
    if (tDiff !== 0) return tDiff;
    const cDiff = b.consecutiveDays - a.consecutiveDays;
    if (cDiff !== 0) return cDiff;
    return (b.rvol ?? -1) - (a.rvol ?? -1);
  });

  const todayItems = items.filter((i) => todayMap.has(i.symbol));
  const todayT1 = todayItems.filter((i) => i.todayTier === 'TIER_1_READY').length;
  const todayT2 = todayItems.filter((i) => i.todayTier === 'TIER_2_ACCUMULATION').length;
  const todayIpoCount = todayItems.filter((i) => i.isIpo).length;

  return {
    todayDate,
    yesterdayDate,
    memorizedDates,
    counts: {
      todayTotal: todayEntries ? todayItems.length : null,
      todayT1: todayEntries ? todayT1 : null,
      todayT2: todayEntries ? todayT2 : null,
      todayIpoCount: todayEntries ? todayIpoCount : null,
      yesterdayTotal: yesterdayEntries ? yesterdayMap.size : null,
      dailyRepeatCount: comparable ? items.filter((i) => i.presenceStatus === 'DAILY_REPEAT').length : null,
      newTodayCount: comparable ? items.filter((i) => i.presenceStatus === 'NEW_TODAY').length : null,
      yesterdayOnlyCount: comparable ? items.filter((i) => i.presenceStatus === 'YESTERDAY_ONLY').length : null,
    },
    items,
  };
}

function csvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatT1T2ReportCsv(report: T1T2DailyReportResponse): string {
  const headers = [
    'TodayDate',
    'YesterdayDate',
    'PresenceStatus',
    'DailyRepeaterFlag',
    'ConsecutiveDaysInT1T2',
    'DaysSeenInHistory',
    'DatesAppeared',
    'Symbol',
    'CompanyName',
    'IsIPO',
    'MarketCapCategory',
    'MarketCapCr',
    'Sector',
    'TodayTier',
    'YesterdayTier',
    'ScannerEodCloseINR',
    'YesterdayEodCloseINR',
    'EodChangePct',
    'LivePriceINR',
    'LiveVsScannerEodINR',
    'LiveVsScannerEodPct',
    'RVOL',
    'DelivPct',
    'DelivQtyRatio',
    'RSI14',
    'EMA21',
    'AboveEMA21',
    'EMA44', 'AboveEMA44', 'AvgDelivery5D', 'AStreak21', 'BStreak21',
    'EMA21AboveEMA44',
    'EMA21Cross44Bullish',
    'AvgTurnover20DCr',
    'UTurnStatus',
    'FundamentalCoverage',
    'FundamentalFreshness',
    'ListingDate',
    'SessionsCount',
    'LiveTimestampOrNote',
  ];

  const lines = [headers.join(',')];
  for (const row of report.items) {
    lines.push(
      [
        csvCell(report.todayDate),
        csvCell(report.yesterdayDate || ''),
        csvCell(row.presenceStatus),
        csvCell(row.presenceStatus === 'WAIT_FOR_DATA' ? 'WAIT_FOR_DATA' : row.presenceStatus === 'DAILY_REPEAT' ? 'YES_DAILY_REPEAT' : 'NO'),
        csvCell(row.consecutiveDays),
        csvCell(row.daysSeenInHistory),
        csvCell(row.datesAppeared.join(' | ')),
        csvCell(row.symbol),
        csvCell(row.companyName),
        csvCell(row.isIpo ? 'IPO' : 'MAINBOARD'),
        csvCell(row.marketCapCategory),
        csvCell(row.marketCapCr ?? ''),
        csvCell(row.sector),
        csvCell(row.todayTier),
        csvCell(row.yesterdayTier),
        csvCell(row.scannerEodClose.toFixed(2)),
        csvCell(row.yesterdayEodClose !== null ? row.yesterdayEodClose.toFixed(2) : ''),
        csvCell(row.eodChangePct !== null ? row.eodChangePct.toFixed(2) : ''),
        csvCell(row.livePrice !== null ? row.livePrice.toFixed(2) : 'DATA NOT AVAILABLE'),
        csvCell(row.liveVsScannerEodInr !== null ? row.liveVsScannerEodInr.toFixed(2) : ''),
        csvCell(row.liveVsScannerEodPct !== null ? row.liveVsScannerEodPct.toFixed(2) : ''),
        csvCell(row.rvol !== null ? row.rvol.toFixed(2) : ''),
        csvCell(row.delivPer !== null ? row.delivPer.toFixed(2) : ''),
        csvCell(row.delivQtyRatio !== null ? row.delivQtyRatio.toFixed(2) : ''),
        csvCell(row.rsi14 !== null ? row.rsi14.toFixed(1) : ''),
        csvCell(row.ema21 !== null ? row.ema21.toFixed(2) : ''),
        csvCell(row.aboveEma21 === null ? '' : row.aboveEma21 ? 'YES' : 'NO'),
        csvCell(row.ema44?.toFixed(2) ?? ''),
        csvCell(row.aboveEma44 == null ? '' : row.aboveEma44 ? 'YES' : 'NO'),
        csvCell(row.deliveryMean5?.toFixed(4) ?? ''),
        csvCell(row.aStreak21 ?? ''),
        csvCell(row.bStreak21 ?? ''),
        csvCell(row.ema21AboveEma44 === null ? '' : row.ema21AboveEma44 ? 'YES' : 'NO'),
        csvCell(row.ema21Cross44Bullish ? 'YES' : 'NO'),
        csvCell(row.avgTurnover20DCr !== null ? row.avgTurnover20DCr.toFixed(2) : ''),
        csvCell(row.uTurnStatus ?? ''),
        csvCell(row.fundamentalCoverage),
        csvCell(row.fundamentalFreshness),
        csvCell(row.listingDate),
        csvCell(row.sessionsCount),
        csvCell(row.liveSourceNote),
      ].join(',')
    );
  }
  return lines.join('\n');
}
