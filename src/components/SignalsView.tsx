import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Calculator, ChevronDown, ChevronRight, Download, Search } from 'lucide-react';
import type {
  RadarLogbookEntry,
  RadarLogbookResponse,
  RadarLogbookSourceFilter,
  RadarLogbookSummaryStats,
  ShadowExitSummary,
  ShadowFilterComparison,
  SignalHorizonBucketStats,
  SignalHorizonKey,
  SignalHorizonOutcome,
  SignalLogEntry,
  SignalSummaryStats,
} from '../types/trading';
import { formatMarketCapCr, getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { formatDeliveryCategoryLabel } from '../utils/screenerDisplay';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';

const HORIZON_OPTIONS: SignalHorizonKey[] = ['5D', '10D', '20D'];

type SignalsSubView = 'RADAR_LOGBOOK' | 'RAW_AUDIT';
type ObservationTab = 'ALL_21D' | 'WAITING_ENTRY' | 'TRIGGERED_PL' | 'MISSED_INVALIDATED';
type LogbookSortKey = 'DEFAULT' | 'DETECTED' | 'DELIV' | 'DAILY' | 'RETURN' | 'WAIT' | 'DAYS_AGO';

function getSignalHorizonOutcome(
  sig: SignalLogEntry,
  horizon: SignalHorizonKey
): SignalHorizonOutcome {
  if (sig.evalHorizons?.[horizon]) {
    return sig.evalHorizons[horizon];
  }
  const horizonSessions = horizon === '5D' ? 5 : horizon === '10D' ? 10 : 20;
  if (horizon === '5D' && sig.evalReturnPct !== null && sig.evalStatus === 'MATURED') {
    return {
      horizonSessions: 5,
      status: 'MATURED',
      availableSessions: 5,
      returnPct: sig.evalReturnPct,
      mfePct: sig.evalMfePct,
      maePct: sig.evalMaePct,
    };
  }
  return {
    horizonSessions,
    status: 'PENDING',
    availableSessions: 0,
    returnPct: null,
    mfePct: null,
    maePct: null,
  };
}

function mapLogbookEntryToSignalPrefill(entry: RadarLogbookEntry): SignalLogEntry {
  return {
    eodDate: entry.radarDetectedDate,
    symbol: entry.symbol,
    watchlistStatus: entry.inSwingRadar ? 'WATCH' : entry.swingTier,
    deliveryCategory: 'A_ONLY',
    liquidityTier: 'STRONG',
    rvol: entry.rvol,
    setupType: entry.setupTitle,
    trendClassification: entry.entrySetupType,
    relativeStrengthNifty: null,
    v8Score: entry.swingRadarConfidence,
    entryZoneLow: entry.plannedEntryZone.low,
    entryZoneHigh: entry.entryTriggerPrice ?? entry.plannedEntryZone.high,
    stopLoss: entry.stopLoss,
    targetRiskReward: `${entry.target1.toFixed(2)} (${entry.riskRewardRatio.toFixed(1)}:1 R:R)`,
    stopDistancePct: null,
    sectorStrengthStatus: entry.sector,
    marketRegimeStatus: 'ACTIVE',
    closePrice: entry.latestClosePrice,
    evalSessionsAfter: entry.sessionsElapsedSinceDetect,
    evalReturnPct: entry.cumulativeReturnPct,
    evalMfePct: null,
    evalMaePct: null,
    skipReasons: [],
    marketCapCr: entry.marketCapCr,
    marketCapCategory: entry.marketCapCategory,
  };
}

function getOutcomeBadgeClass(badge: RadarLogbookEntry['outcomeBadge']): string {
  switch (badge) {
    case 'T2_HIT':
      return 'bg-emerald-700 text-white border-emerald-800';
    case 'T1_HIT':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300';
    case 'T1_TRAILED_COST':
      return 'bg-teal-50 text-teal-800 border-teal-300';
    case 'ACTIVE_OPEN':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'SL_HIT':
      return 'bg-rose-100 text-rose-800 border-rose-300';
    case 'OBSERVING':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'MISSED_EXPIRED':
      return 'bg-slate-100 text-slate-600 border-slate-300';
    case 'INVALIDATED':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function formatOutcomeLabel(badge: RadarLogbookEntry['outcomeBadge']): string {
  if (badge === 'T1_TRAILED_COST') return 'T1 + COST TRAIL';
  return badge;
}

function getStateBadgeClass(state: RadarLogbookEntry['observationState']): string {
  switch (state) {
    case 'ENTRY_TRIGGERED':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300';
    case 'OBSERVING':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'MISSED_EXPIRED':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'INVALIDATED':
      return 'bg-rose-50 text-rose-700 border-rose-200';
  }
}

function getSourceBadge(entry: RadarLogbookEntry): { label: string; cls: string } {
  if (entry.inSwingRadar) {
    return {
      label: 'MY SWING RADAR',
      cls: 'bg-blue-700 text-white border-blue-800',
    };
  }
  if (entry.swingTier === 'TIER_1_READY') {
    return {
      label: 'T1 READY',
      cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    };
  }
  return {
    label: 'T2 ACCUM',
    cls: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  };
}

function csvEscape(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadLogbookCsv(rows: RadarLogbookEntry[], windowEndDate: string): void {
  const headers = [
    'CampaignId',
    'CampaignNumber',
    'Symbol',
    'Source',
    'SwingTier',
    'FundamentalStatus',
    'DetectedDate',
    'LatestSeenDate',
    'DaysSeen',
    'InitialAction',
    'EntrySetupType',
    'ZoneLow',
    'ZoneHigh',
    'ObservationState',
    'WaitSessions',
    'TriggerDate',
    'TriggerPrice',
    'CalendarDaysAgoTriggered',
    'TradingSessionsSinceTrigger',
    'LatestClose',
    'DailyReturnPct',
    'TriggeredReturnPct',
    'ProfitLossPerShareInr',
    'ProfitLossStatus',
    'RawMtmReturnPct',
    'OutcomeBadge',
    'StopLoss',
    'Target1',
    'Target2',
    'T1HitDate',
    'T2HitDate',
    'SLHitDate',
    'DelivPct',
    'RVOL',
    'Reason',
  ];
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        csvEscape(r.campaignId),
        csvEscape(r.campaignNumber),
        csvEscape(r.symbol),
        csvEscape(r.inSwingRadar ? 'MY_SWING_RADAR' : r.swingTier),
        csvEscape(r.swingTier),
        csvEscape(r.fundamentalStatus),
        csvEscape(r.radarDetectedDate),
        csvEscape(r.latestSeenDate),
        csvEscape(r.daysSeenIn21D),
        csvEscape(r.initialActionLabel),
        csvEscape(r.entrySetupType),
        csvEscape(r.plannedEntryZone.low),
        csvEscape(r.plannedEntryZone.high),
        csvEscape(r.observationState),
        csvEscape(r.sessionsWaitedForEntry ?? ''),
        csvEscape(r.entryTriggerDate ?? ''),
        csvEscape(r.entryTriggerPrice ?? ''),
        csvEscape(r.daysAgoTriggered ?? ''),
        csvEscape(r.sessionsSinceTriggered ?? ''),
        csvEscape(r.latestClosePrice),
        csvEscape(r.dailyReturnPct ?? ''),
        csvEscape(r.cumulativeReturnPct ?? ''),
        csvEscape(r.profitLossPerShareInr ?? ''),
        csvEscape(r.profitLossStatus ?? 'EXCLUDED'),
        csvEscape(r.rawMtmReturnPct ?? ''),
        csvEscape(r.outcomeBadge),
        csvEscape(r.stopLoss),
        csvEscape(r.target1),
        csvEscape(r.target2),
        csvEscape(r.t1HitDate ?? ''),
        csvEscape(r.t2HitDate ?? ''),
        csvEscape(r.slHitDate ?? ''),
        csvEscape(r.delivPer ?? ''),
        csvEscape(r.rvol ?? ''),
        csvEscape(r.stateReason),
      ].join(',')
    );
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `radar-logbook-${windowEndDate || 'latest'}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

interface SignalsViewProps {
  onSelectSymbol: (symbol: string) => void;
  onSendToRisk: (signal: SignalLogEntry) => void;
  externalReloadSeq?: number;
}

export const SignalsView: React.FC<SignalsViewProps> = ({
  onSelectSymbol,
  onSendToRisk,
  externalReloadSeq = 0,
}) => {
  const [subView, setSubView] = useState<SignalsSubView>('RADAR_LOGBOOK');

  // Primary Zero-Kachra 21D T1/T2 + My Swing Radar Logbook state
  const [logQ, setLogQ] = useState('');
  const [sourceFilter, setSourceFilter] = useState<RadarLogbookSourceFilter>('ALL');
  const [windowDays, setWindowDays] = useState<number>(21);
  const [maxWait, setMaxWait] = useState<number>(5);
  const [observationTab, setObservationTab] = useState<ObservationTab>('ALL_21D');
  const [sortKey, setSortKey] = useState<LogbookSortKey>('DEFAULT');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [expandedCampaignId, setExpandedCampaignId] = useState<string | null>(null);
  const [logRows, setLogRows] = useState<RadarLogbookEntry[]>([]);
  const [logSummary, setLogSummary] = useState<RadarLogbookSummaryStats | null>(null);
  const [shadowExitSummary, setShadowExitSummary] = useState<ShadowExitSummary | null>(null);
  const [shadowFilterComparison, setShadowFilterComparison] =
    useState<ShadowFilterComparison | null>(null);
  const [logLoading, setLogLoading] = useState(true);
  const [logError, setLogError] = useState<string | null>(null);

  // Secondary Raw EOD Signal Audit state
  const [q, setQ] = useState('');
  const [date, setDate] = useState('ALL');
  const [setup, setSetup] = useState('ALL');
  const [delivery, setDelivery] = useState('ALL');
  const [activeHorizon, setActiveHorizon] = useState<SignalHorizonKey>('5D');
  const [rows, setRows] = useState<SignalLogEntry[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const [setups, setSetups] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<SignalSummaryStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (subView !== 'RADAR_LOGBOOK') return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLogLoading(true);
      setLogError(null);
      try {
        const params = new URLSearchParams({
          windowDays: String(windowDays),
          maxWait: String(maxWait),
          source: sourceFilter,
          q: logQ,
        });
        const res = await fetch(`/api/signals/radar-logbook?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await parseJsonResponseSafe<RadarLogbookResponse>(res);
        if (controller.signal.aborted) return;
        setLogRows(json.rows || []);
        setLogSummary(json.summary || null);
        setShadowExitSummary(json.shadowExitSummary || null);
        setShadowFilterComparison(json.shadowFilterComparison || null);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setLogError((err as Error).message || 'Failed to load T1/T2 & Swing Radar logbook');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLogLoading(false);
        }
      }
    }, 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [subView, windowDays, maxWait, sourceFilter, logQ, externalReloadSeq]);

  useEffect(() => {
    if (subView !== 'RAW_AUDIT') return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q,
          date,
          setup,
          delivery,
          limit: '120',
        });
        const res = await fetch(`/api/signals?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await parseJsonResponseSafe<{
          rows?: SignalLogEntry[];
          total?: number;
          dates?: string[];
          setups?: string[];
          summary?: SignalSummaryStats | null;
        }>(res);
        if (controller.signal.aborted) return;
        setRows(json.rows || []);
        setTotal(json.total || 0);
        setDates(json.dates || []);
        setSetups(json.setups || []);
        setSummary(json.summary || null);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Failed to load raw signal audit log');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [subView, q, date, setup, delivery, externalReloadSeq]);

  const waitingCount = logRows.filter((r) => r.observationState === 'OBSERVING').length;
  const triggeredCount = logRows.filter((r) => r.observationState === 'ENTRY_TRIGGERED').length;
  const missedInvalidatedCount = logRows.filter(
    (r) => r.observationState === 'MISSED_EXPIRED' || r.observationState === 'INVALIDATED'
  ).length;

  const filteredLogRows = useMemo(() => {
    const base = logRows.filter((r) => {
      if (observationTab === 'WAITING_ENTRY') return r.observationState === 'OBSERVING';
      if (observationTab === 'TRIGGERED_PL') return r.observationState === 'ENTRY_TRIGGERED';
      if (observationTab === 'MISSED_INVALIDATED') {
        return r.observationState === 'MISSED_EXPIRED' || r.observationState === 'INVALIDATED';
      }
      return true;
    });
    if (sortKey === 'DEFAULT') return base;
    const mul = sortDir === 'asc' ? 1 : -1;
    return [...base].sort((a, b) => {
      if (sortKey === 'DETECTED') {
        return a.radarDetectedDate.localeCompare(b.radarDetectedDate) * mul;
      }
      if (sortKey === 'DELIV') {
        return ((a.delivPer ?? -999) - (b.delivPer ?? -999)) * mul;
      }
      if (sortKey === 'DAILY') {
        return ((a.dailyReturnPct ?? -999) - (b.dailyReturnPct ?? -999)) * mul;
      }
      if (sortKey === 'RETURN') {
        return ((a.cumulativeReturnPct ?? -999) - (b.cumulativeReturnPct ?? -999)) * mul;
      }
      if (sortKey === 'WAIT') {
        return ((a.sessionsWaitedForEntry ?? 999) - (b.sessionsWaitedForEntry ?? 999)) * mul;
      }
      if (sortKey === 'DAYS_AGO') {
        return ((a.daysAgoTriggered ?? 999) - (b.daysAgoTriggered ?? 999)) * mul;
      }
      return 0;
    });
  }, [logRows, observationTab, sortKey, sortDir]);

  const toggleSort = (key: LogbookSortKey) => {
    if (sortKey === key) {
      if (sortDir === 'desc') setSortDir('asc');
      else setSortKey('DEFAULT');
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const renderSortIcon = (key: LogbookSortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="w-3 h-3 text-slate-400 inline ml-1" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-700 inline ml-1" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700 inline ml-1" />
    );
  };

  const watchBucket: SignalHorizonBucketStats | null =
    summary?.watch?.horizons?.[activeHorizon] ?? null;
  const skipBucket: SignalHorizonBucketStats | null =
    summary?.skip?.horizons?.[activeHorizon] ?? null;

  const renderCohortPanel = (
    title: string,
    badgeClass: string,
    bucket: SignalHorizonBucketStats | null
  ) => (
    <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${badgeClass}`}>
          {title}
        </span>
        <span className="font-mono text-[11px] text-slate-600">
          {bucket ? `${bucket.maturedCount} / ${bucket.totalCount} matured` : '0 / 0 matured'}
          {bucket && bucket.pendingCount > 0 ? ` · ${bucket.pendingCount} pending` : ''}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        <div>
          <div className="text-[11px] text-slate-500">{activeHorizon} Win Rate</div>
          <div className="mt-0.5 text-base font-semibold font-mono text-blue-700">
            {bucket && bucket.winRatePct !== null ? `${bucket.winRatePct.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            {bucket ? `${bucket.positiveReturnCount}/${bucket.maturedCount} pos` : '0/0 pos'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Avg Return</div>
          <div
            className={`mt-0.5 text-base font-semibold font-mono ${
              bucket?.avgReturnPct === null || bucket?.avgReturnPct === undefined
                ? 'text-slate-400'
                : bucket.avgReturnPct >= 0
                  ? 'text-emerald-700'
                  : 'text-rose-700'
            }`}
          >
            {bucket && bucket.avgReturnPct !== null
              ? `${bucket.avgReturnPct >= 0 ? '+' : ''}${bucket.avgReturnPct.toFixed(2)}%`
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Avg MFE / MAE</div>
          <div className="mt-0.5 text-xs font-semibold font-mono text-slate-800 whitespace-nowrap">
            {bucket && bucket.avgMfePct !== null ? `+${bucket.avgMfePct.toFixed(1)}%` : '—'} /{' '}
            {bucket && bucket.avgMaePct !== null ? `${bucket.avgMaePct.toFixed(1)}%` : '—'}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Mode Switcher: Zero-Kachra T1/T2 & Swing Radar Logbook vs Raw EOD Signal Audit */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            {subView === 'RADAR_LOGBOOK'
              ? '21-Session T1 / T2 & My Swing Radar Logbook (Zero Kachra)'
              : 'Raw EOD Signal Rejection Audit (WATCH vs SKIP)'}
          </h2>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {subView === 'RADAR_LOGBOOK'
              ? 'Bounce-confirmed Pullback/Retest & Breakout entries with T1 Cost-Trail P&L, active campaign separation, and Strong Quality comparison.'
              : 'Historical rejection log across all NSE stocks (includes SKIP rejections for audit diagnostics).'}
          </p>
        </div>

        <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setSubView('RADAR_LOGBOOK')}
            className={`px-3 py-1.5 rounded font-semibold transition-colors ${
              subView === 'RADAR_LOGBOOK'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            T1/T2 &amp; Swing Radar Logbook
          </button>
          <button
            type="button"
            onClick={() => setSubView('RAW_AUDIT')}
            className={`px-3 py-1.5 rounded font-medium transition-colors ${
              subView === 'RAW_AUDIT'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Raw EOD Rejection Audit
          </button>
        </div>
      </div>

      {subView === 'RADAR_LOGBOOK' ? (
        <>
          {logError && (
            <div className="px-4 py-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
              {logError}
            </div>
          )}

          {/* Triggered-Only P&L & Strong Quality Comparison Strip */}
          {logSummary && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">
                    Strict {logSummary.windowCalendarDays ?? windowDays}D Window ({logSummary.windowSessions} sess)
                  </div>
                  <div className="mt-1 text-lg font-bold font-mono text-slate-900">
                    {logSummary.totalObservations21d}
                    <span className="text-[11px] font-normal text-slate-500 ml-1">
                      ({logSummary.uniqueSymbolsCount} sym)
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    {logSummary.windowStartDate} → {logSummary.windowEndDate}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Radar: {logSummary.swingRadarCount} · T1: {logSummary.t1Count} · T2: {logSummary.t2Count}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Waiting / Non-Entry</div>
                  <div className="mt-1 text-lg font-bold font-mono text-amber-700">
                    {logSummary.observingCount}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    Exp: {logSummary.missedExpiredCount} · Inv: {logSummary.invalidatedCount} (0% P&amp;L)
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Triggered Entries (P&amp;L)</div>
                  <div className="mt-1 text-lg font-bold font-mono text-emerald-700">
                    {logSummary.triggeredCount}
                  </div>
                  <div className="text-[10px] font-mono text-slate-600 mt-0.5">
                    Profit: <span className="text-emerald-700 font-semibold">{logSummary.profitTradesCount ?? 0}</span> · Loss:{' '}
                    <span className="text-rose-700 font-semibold">{logSummary.lossTradesCount ?? 0}</span>
                    {(logSummary.flatTradesCount ?? 0) > 0 ? ` · Flat: ${logSummary.flatTradesCount}` : ''}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    T1: {logSummary.t1HitCount} · T2: {logSummary.t2HitCount} · SL: {logSummary.slHitCount}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Triggered Win Rate</div>
                  <div className="mt-1 text-lg font-bold font-mono text-blue-700">
                    {logSummary.triggeredWinRatePct !== null
                      ? `${logSummary.triggeredWinRatePct.toFixed(1)}%`
                      : '—'}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    Excludes {logSummary.observingCount + logSummary.missedExpiredCount + logSummary.invalidatedCount} non-entries
                  </div>
                </div>

                <div className="col-span-2 lg:col-span-1 bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">
                    Triggered Return (T1 Trail)
                  </div>
                  <div
                    className={`mt-1 text-lg font-bold font-mono ${
                      logSummary.avgTriggeredReturnPct === null
                        ? 'text-slate-400'
                        : logSummary.avgTriggeredReturnPct >= 0
                          ? 'text-emerald-700'
                          : 'text-rose-700'
                    }`}
                  >
                    {logSummary.avgTriggeredReturnPct !== null
                      ? `${logSummary.avgTriggeredReturnPct >= 0 ? '+' : ''}${logSummary.avgTriggeredReturnPct.toFixed(2)}%`
                      : '—'}
                    <span className="text-[11px] font-normal text-slate-500 ml-1">avg</span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    {logSummary.estPortfolioReturnPct !== null
                      ? `Port (25% slot): ${logSummary.estPortfolioReturnPct >= 0 ? '+' : ''}${logSummary.estPortfolioReturnPct.toFixed(2)}%`
                      : 'No triggered trades yet'}
                  </div>
                </div>
              </div>

              {/* Strong Quality vs All T1/T2 Side-by-Side Comparison */}
              {logSummary.strongPassStats && (
                <div className="px-3.5 py-2 bg-emerald-50/70 border border-emerald-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <div className="text-emerald-900 font-semibold">
                    Fundamental Quality Filter (STRONG_PASS Cohort):{' '}
                    <span className="font-normal">
                      {logSummary.strongPassStats.triggeredCount} triggered (T1:{' '}
                      {logSummary.strongPassStats.t1HitCount} · T2:{' '}
                      {logSummary.strongPassStats.t2HitCount} · SL:{' '}
                      {logSummary.strongPassStats.slHitCount})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-emerald-900">
                    <span>
                      Win Rate:{' '}
                      <strong>
                        {logSummary.strongPassStats.triggeredWinRatePct !== null
                          ? `${logSummary.strongPassStats.triggeredWinRatePct.toFixed(1)}%`
                          : '—'}
                      </strong>
                    </span>
                    <span>
                      Avg Trade Return:{' '}
                      <strong>
                        {logSummary.strongPassStats.avgTriggeredReturnPct !== null
                          ? `${logSummary.strongPassStats.avgTriggeredReturnPct >= 0 ? '+' : ''}${logSummary.strongPassStats.avgTriggeredReturnPct.toFixed(2)}%`
                          : '—'}
                      </strong>
                    </span>
                  </div>
                </div>
              )}

              {/* Compact Read-Only Shadow Exit Comparison (Fixed T1/T2 vs 9 EMA vs 21 EMA) */}
              {shadowExitSummary && (
                <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">
                      Shadow Exit Comparison (Read-Only · 21D Resolved Trades)
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      Hard SL active first · Daily close EMA trail · Non-blocking
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-mono border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-[10px] text-slate-500">
                          <th className="py-1 pr-3 font-medium">Exit Model</th>
                          <th className="py-1 px-2 text-right font-medium">Sample</th>
                          <th className="py-1 px-2 text-right font-medium">Avg Return</th>
                          <th className="py-1 px-2 text-right font-medium">Win Rate</th>
                          <th className="py-1 px-2 text-right font-medium">Profit Factor</th>
                          <th className="py-1 px-2 text-right font-medium">Avg Hold</th>
                          <th className="py-1 pl-2 text-right font-medium">Whipsaws</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-[11px] text-slate-800">
                        {(
                          [
                            ['Fixed T1/T2 (Baseline)', shadowExitSummary.fixedBaseline],
                            ['9 EMA Trail (Close)', shadowExitSummary.ema9Trail],
                            ['21 EMA Trail (Close)', shadowExitSummary.ema21Trail],
                          ] as const
                        ).map(([label, stats]) => (
                          <tr key={label}>
                            <td className="py-1 pr-3 font-sans font-medium text-slate-700 whitespace-nowrap">
                              {label}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.sampleSize !== null ? stats.sampleSize : 'UNAVAILABLE'}
                            </td>
                            <td
                              className={`py-1 px-2 text-right whitespace-nowrap ${
                                stats.avgReturnPct === null
                                  ? 'text-slate-400'
                                  : stats.avgReturnPct >= 0
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                              }`}
                            >
                              {stats.avgReturnPct !== null
                                ? `${stats.avgReturnPct >= 0 ? '+' : ''}${stats.avgReturnPct.toFixed(2)}%`
                                : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}%` : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.profitFactor !== null ? stats.profitFactor.toFixed(2) : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.avgHoldSessions !== null ? `${stats.avgHoldSessions.toFixed(1)}d` : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 pl-2 text-right whitespace-nowrap">
                              {stats.whipsawCount !== null ? stats.whipsawCount : 'UNAVAILABLE'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Compact Read-Only Shadow Nifty EMA44 Regime & Top-3 Sector Filter Check */}
              {shadowFilterComparison && (
                <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">
                      Shadow Regime &amp; Sector Filter Check (Read-Only · Point-in-Time)
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      Nifty &gt; 44 EMA &amp; Top-3 sector on/before entry · No lookahead · Non-blocking
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-mono border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-[10px] text-slate-500">
                          <th className="py-1 pr-3 font-medium">Filter Cohort</th>
                          <th className="py-1 px-2 text-right font-medium">Sample</th>
                          <th className="py-1 px-2 text-right font-medium">Resolved</th>
                          <th className="py-1 px-2 text-right font-medium">Win Rate</th>
                          <th className="py-1 px-2 text-right font-medium">Avg Return</th>
                          <th className="py-1 px-2 text-right font-medium">Profit Factor</th>
                          <th className="py-1 pl-2 text-right font-medium">Filtered Out</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-[11px] text-slate-800">
                        {(
                          [
                            ['All Entries (Baseline)', shadowFilterComparison.allEntries],
                            ['Nifty > 44 EMA Only', shadowFilterComparison.niftyGtEma44Only],
                            ['Top-3 Sector Only', shadowFilterComparison.top3SectorOnly],
                            ['Nifty > 44 EMA + Top-3', shadowFilterComparison.niftyGtEma44AndTop3Sector],
                          ] as const
                        ).map(([label, stats]) => (
                          <tr key={label}>
                            <td className="py-1 pr-3 font-sans font-medium text-slate-700 whitespace-nowrap">
                              {label}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.sampleSize !== null ? stats.sampleSize : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.resolvedCount !== null ? stats.resolvedCount : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}%` : 'UNAVAILABLE'}
                            </td>
                            <td
                              className={`py-1 px-2 text-right whitespace-nowrap ${
                                stats.avgReturnPct === null
                                  ? 'text-slate-400'
                                  : stats.avgReturnPct >= 0
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                              }`}
                            >
                              {stats.avgReturnPct !== null
                                ? `${stats.avgReturnPct >= 0 ? '+' : ''}${stats.avgReturnPct.toFixed(2)}%`
                                : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 px-2 text-right whitespace-nowrap">
                              {stats.profitFactor !== null ? stats.profitFactor.toFixed(2) : 'UNAVAILABLE'}
                            </td>
                            <td className="py-1 pl-2 text-right whitespace-nowrap">
                              {stats.filteredOutCount !== null ? stats.filteredOutCount : 'UNAVAILABLE'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Observation Lifecycle Tabs + Source Filter Chips */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-700 mr-1">Lifecycle Tab:</span>
                <button
                  type="button"
                  onClick={() => setObservationTab('ALL_21D')}
                  className={`px-3 py-1.5 font-semibold rounded-md transition-colors ${
                    observationTab === 'ALL_21D'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All Observations ({windowDays}D) ({logRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setObservationTab('WAITING_ENTRY')}
                  className={`px-3 py-1.5 font-semibold rounded-md border transition-colors ${
                    observationTab === 'WAITING_ENTRY'
                      ? 'bg-amber-700 text-white border-amber-800'
                      : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  Waiting for Entry ({waitingCount})
                </button>
                <button
                  type="button"
                  onClick={() => setObservationTab('TRIGGERED_PL')}
                  className={`px-3 py-1.5 font-semibold rounded-md border transition-colors ${
                    observationTab === 'TRIGGERED_PL'
                      ? 'bg-emerald-700 text-white border-emerald-800'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  Triggered Entries (P&amp;L) ({triggeredCount})
                </button>
                <button
                  type="button"
                  onClick={() => setObservationTab('MISSED_INVALIDATED')}
                  className={`px-3 py-1.5 font-semibold rounded-md border transition-colors ${
                    observationTab === 'MISSED_INVALIDATED'
                      ? 'bg-slate-700 text-white border-slate-800'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Expired / Invalidated ({missedInvalidatedCount})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <label className="flex items-center gap-1.5 text-slate-600">
                  <span>Window:</span>
                  <select
                    value={windowDays}
                    onChange={(e) => setWindowDays(Number(e.target.value))}
                    className="px-2 py-1 bg-slate-50 border border-slate-200 rounded text-slate-900"
                  >
                    <option value={5}>5D</option>
                    <option value={10}>10D</option>
                    <option value={21}>21D (1M)</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-slate-600">
                  <span>Max Wait:</span>
                  <select
                    value={maxWait}
                    onChange={(e) => setMaxWait(Number(e.target.value))}
                    className="px-2 py-1 bg-slate-50 border border-slate-200 rounded text-slate-900"
                  >
                    <option value={3}>3 sessions</option>
                    <option value={5}>5 sessions</option>
                    <option value={7}>7 sessions</option>
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() =>
                    downloadLogbookCsv(filteredLogRows, logSummary?.windowEndDate ?? '')
                  }
                  disabled={filteredLogRows.length === 0}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-50 hover:bg-slate-100 disabled:opacity-40 text-slate-700 border border-slate-200 rounded font-sans font-medium transition-colors"
                >
                  <Download className="w-3 h-3" />
                  CSV
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-500 mr-1">Source:</span>
                {(
                  [
                    { key: 'ALL', label: 'All T1/T2 + Radar' },
                    { key: 'SWING_RADAR', label: 'My Swing Radar Only' },
                    { key: 'T1', label: 'T1 Ready' },
                    { key: 'T2', label: 'T2 Accum' },
                    { key: 'STRONG_PASS', label: 'Strong Fundamentals' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setSourceFilter(opt.key)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${
                      sourceFilter === opt.key
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={logQ}
                  onChange={(e) => setLogQ(e.target.value)}
                  placeholder="Filter symbol or sector..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white"
                />
              </div>
            </div>
          </div>

          {/* T1/T2 & Swing Radar Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="hidden md:block max-h-[65vh] overflow-auto">
              <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                    <th className="py-2 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('DETECTED')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Detected{renderSortIcon('DETECTED')}
                      </button>
                    </th>
                    <th className="py-2 px-2">Symbol &amp; Source</th>
                    <th className="py-2 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('DELIV')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Action, Setup &amp; Deliv{renderSortIcon('DELIV')}
                      </button>
                    </th>
                    <th className="py-2 px-2">Planned Zone</th>
                    <th className="py-2 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('WAIT')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Lifecycle &amp; Entry{renderSortIcon('WAIT')}
                      </button>
                    </th>
                    <th className="py-2 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('DAYS_AGO')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Triggered Ago{renderSortIcon('DAYS_AGO')}
                      </button>
                    </th>
                    <th className="py-2 px-2 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('DAILY')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Daily %{renderSortIcon('DAILY')}
                      </button>
                    </th>
                    <th className="py-2 px-2 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('RETURN')}
                        className="font-medium hover:text-slate-900 whitespace-nowrap"
                      >
                        Triggered P&amp;L{renderSortIcon('RETURN')}
                      </button>
                    </th>
                    <th className="py-2 px-2">T1 / T2 / SL</th>
                    <th className="py-2 px-3 text-right">Risk Sizer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logLoading ? (
                    Array.from({ length: 6 }).map((_, i) => (
                      <tr key={i} className="animate-pulse">
                        <td colSpan={10} className="py-3 px-4">
                          <div className="h-4 bg-slate-100 rounded w-full" />
                        </td>
                      </tr>
                    ))
                  ) : filteredLogRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-500">
                        No T1/T2 or My Swing Radar observations found within the strict {windowDays}-day cutoff.
                      </td>
                    </tr>
                  ) : (
                    filteredLogRows.map((entry) => {
                      const src = getSourceBadge(entry);
                      const isTriggered = entry.observationState === 'ENTRY_TRIGGERED';
                      const isExpanded = expandedCampaignId === entry.campaignId;
                      return (
                        <React.Fragment key={entry.campaignId}>
                          <tr className="hover:bg-slate-50 transition-colors">
                            <td className="py-2 px-3 font-mono whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCampaignId(isExpanded ? null : entry.campaignId)
                                  }
                                  title="Toggle campaign timeline details"
                                  className="p-0.5 text-slate-400 hover:text-slate-800 rounded"
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <div>
                                  <div className="text-slate-900 font-medium">
                                    {entry.radarDetectedDate}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    Last: {entry.latestSeenDate} ({entry.daysSeenIn21D}d)
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-2 px-2">
                              <div className="flex flex-wrap items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onSelectSymbol(entry.symbol)}
                                  className="font-mono font-semibold text-blue-700 hover:underline"
                                >
                                  {entry.symbol}
                                </button>
                                {entry.campaignNumber > 1 && (
                                  <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-slate-200 text-slate-800 rounded">
                                    #{entry.campaignNumber}
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${src.cls}`}
                                >
                                  {src.label}
                                </span>
                                {entry.fundamentalStatus === 'STRONG_PASS' && (
                                  <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                                    STRONG
                                  </span>
                                )}
                                {getCapShortLabel(entry.marketCapCategory) && (
                                  <span
                                    title={formatMarketCapCr(entry.marketCapCr)}
                                    className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                      entry.marketCapCategory
                                    )}`}
                                  >
                                    {getCapShortLabel(entry.marketCapCategory)}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate max-w-[190px]">
                                {entry.sector} · ₹{entry.latestClosePrice.toFixed(2)}
                              </div>
                            </td>
                            <td className="py-2 px-2">
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded">
                                  {entry.initialActionLabel}
                                </span>
                                <span className="text-[10px] font-mono text-slate-600">
                                  {entry.entrySetupType}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                {entry.setupTitle}
                                {entry.delivPer !== null
                                  ? ` · Deliv ${entry.delivPer.toFixed(1)}%`
                                  : ''}
                                {entry.rvol !== null ? ` · RVOL ${entry.rvol.toFixed(2)}x` : ''}
                              </div>
                            </td>
                            <td className="py-2 px-2 font-mono whitespace-nowrap">
                              <div className="text-slate-900 font-medium">
                                ₹{entry.plannedEntryZone.low.toFixed(1)} – ₹
                                {entry.plannedEntryZone.high.toFixed(1)}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                Detect ₹{entry.detectClosePrice.toFixed(2)}
                              </div>
                            </td>
                            <td className="py-2 px-2 max-w-[235px]">
                              <div className="flex flex-wrap items-center gap-1">
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${getStateBadgeClass(
                                    entry.observationState
                                  )}`}
                                >
                                  {entry.observationState}
                                </span>
                                {entry.sessionsWaitedForEntry !== null && (
                                  <span className="text-[10px] font-mono text-slate-600">
                                    {entry.sessionsWaitedForEntry}d wait
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-600 mt-0.5">
                                {isTriggered && entry.entryTriggerPrice !== null
                                  ? `Fill ₹${entry.entryTriggerPrice.toFixed(2)} (${entry.entryTriggerDate})`
                                  : entry.stateReason}
                              </div>
                            </td>
                            <td className="py-2 px-2 font-mono whitespace-nowrap">
                              {isTriggered && entry.daysAgoTriggered !== null && entry.daysAgoTriggered !== undefined ? (
                                <div>
                                  <span className="font-semibold text-slate-900">
                                    {entry.daysAgoTriggered === 0
                                      ? 'Today'
                                      : `${entry.daysAgoTriggered}d ago`}
                                  </span>
                                  <div className="text-[10px] text-slate-500">
                                    {entry.sessionsSinceTriggered ?? 0} sess · {entry.entryTriggerDate}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-400">Not triggered</span>
                              )}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono whitespace-nowrap ${
                                !isTriggered || entry.dailyReturnPct === null
                                  ? 'text-slate-400'
                                  : entry.dailyReturnPct >= 0
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-rose-700 font-semibold'
                              }`}
                            >
                              {isTriggered && entry.dailyReturnPct !== null
                                ? `${entry.dailyReturnPct >= 0 ? '+' : ''}${entry.dailyReturnPct.toFixed(2)}%`
                                : '—'}
                            </td>
                            <td className="py-2 px-2 text-right font-mono whitespace-nowrap">
                              {isTriggered && entry.cumulativeReturnPct !== null ? (
                                <div>
                                  <div className="inline-flex items-center justify-end gap-1">
                                    <span
                                      className={`px-1 py-0.5 text-[9px] font-semibold border rounded ${
                                        entry.profitLossStatus === 'PROFIT'
                                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                          : entry.profitLossStatus === 'LOSS'
                                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                                            : 'bg-slate-100 text-slate-700 border-slate-200'
                                      }`}
                                    >
                                      {entry.profitLossStatus ?? (entry.cumulativeReturnPct >= 0 ? 'PROFIT' : 'LOSS')}
                                    </span>
                                    <span
                                      className={`font-semibold ${
                                        entry.cumulativeReturnPct >= 0
                                          ? 'text-emerald-700'
                                          : 'text-rose-700'
                                      }`}
                                    >
                                      {entry.cumulativeReturnPct >= 0 ? '+' : ''}
                                      {entry.cumulativeReturnPct.toFixed(2)}%
                                    </span>
                                  </div>
                                  {entry.profitLossPerShareInr !== null &&
                                    entry.profitLossPerShareInr !== undefined && (
                                      <div
                                        className={`text-[10px] ${
                                          entry.profitLossPerShareInr >= 0
                                            ? 'text-emerald-700'
                                            : 'text-rose-700'
                                        }`}
                                      >
                                        {entry.profitLossPerShareInr >= 0 ? '+' : '-'}₹
                                        {Math.abs(entry.profitLossPerShareInr).toFixed(2)}/sh
                                      </div>
                                    )}
                                  {entry.rawMtmReturnPct !== null &&
                                    entry.rawMtmReturnPct !== undefined &&
                                    entry.t1Hit && (
                                      <div className="text-[9px] text-slate-500">
                                        MTM {entry.rawMtmReturnPct >= 0 ? '+' : ''}
                                        {entry.rawMtmReturnPct.toFixed(1)}%
                                      </div>
                                    )}
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-400">Excluded</span>
                              )}
                            </td>
                            <td className="py-2 px-2 font-mono whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <span
                                  className={`px-1.5 py-0.5 text-[9px] font-semibold border rounded ${getOutcomeBadgeClass(
                                    entry.outcomeBadge
                                  )}`}
                                >
                                  {formatOutcomeLabel(entry.outcomeBadge)}
                                </span>
                                <span className="text-[10px] text-slate-700">
                                  T1 ₹{entry.target1.toFixed(0)} · T2 ₹{entry.target2.toFixed(0)}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                SL ₹{entry.stopLoss.toFixed(1)} (1:{entry.riskRewardRatio.toFixed(1)})
                              </div>
                            </td>
                            <td className="py-2 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => onSendToRisk(mapLogbookEntryToSignalPrefill(entry))}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors whitespace-nowrap"
                              >
                                <Calculator className="w-3 h-3" />
                                Size Trade
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/80 text-[11px] font-mono text-slate-700">
                              <td colSpan={10} className="px-4 py-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <span className="font-semibold text-slate-900">
                                      Campaign #{entry.campaignNumber}:
                                    </span>{' '}
                                    {entry.stateReason} · Fundamental: {entry.fundamentalSummary}
                                  </div>
                                  <div className="text-slate-600">
                                    {entry.t1HitDate ? `T1 Hit: ${entry.t1HitDate}` : 'T1: Pending'}
                                    {' · '}
                                    {entry.t2HitDate ? `T2 Hit: ${entry.t2HitDate}` : 'T2: Pending'}
                                    {' · '}
                                    {entry.slHitDate ? `SL Hit: ${entry.slHitDate}` : 'SL Intact'}
                                  </div>
                                </div>
                                <div className="text-[10px] text-slate-500 mt-1">
                                  Scanner Dates ({entry.daysSeenIn21D}):{' '}
                                  {entry.datesSeenIn21D.join(', ')}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards View */}
            <div className="md:hidden divide-y divide-slate-100">
              {logLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="p-4 space-y-3 animate-pulse">
                    <div className="h-4 bg-slate-100 rounded w-1/3" />
                    <div className="h-3 bg-slate-100 rounded w-2/3" />
                    <div className="h-8 bg-slate-100 rounded w-full" />
                  </div>
                ))
              ) : filteredLogRows.length === 0 ? (
                <div className="py-10 px-4 text-center text-xs text-slate-500">
                  No T1/T2 or My Swing Radar observations match the active tab and source filter.
                </div>
              ) : (
                filteredLogRows.map((entry) => {
                  const src = getSourceBadge(entry);
                  const isTriggered = entry.observationState === 'ENTRY_TRIGGERED';
                  return (
                    <div key={`m-${entry.campaignId}`} className="p-4 space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(entry.symbol)}
                              className="font-mono text-sm font-bold text-blue-700 hover:underline"
                            >
                              {entry.symbol}
                            </button>
                            {entry.campaignNumber > 1 && (
                              <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-slate-200 text-slate-800 rounded">
                                #{entry.campaignNumber}
                              </span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${src.cls}`}
                            >
                              {src.label}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${getStateBadgeClass(
                                entry.observationState
                              )}`}
                            >
                              {entry.observationState}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {entry.setupTitle} · {entry.initialActionLabel}
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0">
                          {entry.radarDetectedDate}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 p-2.5 bg-slate-50 border border-slate-100 rounded-md font-mono text-[11px]">
                        <div>
                          <div className="text-slate-500">Zone</div>
                          <div className="text-slate-900">
                            ₹{entry.plannedEntryZone.low.toFixed(0)}–
                            {entry.plannedEntryZone.high.toFixed(0)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Trigger</div>
                          <div className="text-slate-900">
                            {isTriggered && entry.entryTriggerPrice !== null
                              ? `₹${entry.entryTriggerPrice.toFixed(1)} (${
                                  entry.daysAgoTriggered === 0
                                    ? 'Today'
                                    : `${entry.daysAgoTriggered ?? 0}d ago`
                                })`
                              : `${entry.sessionsWaitedForEntry ?? 0}d wait`}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">P&amp;L</div>
                          <div
                            className={
                              isTriggered && entry.cumulativeReturnPct !== null
                                ? entry.cumulativeReturnPct >= 0
                                  ? 'text-emerald-700 font-semibold'
                                  : 'text-rose-700 font-semibold'
                                : 'text-slate-400'
                            }
                          >
                            {isTriggered && entry.cumulativeReturnPct !== null ? (
                              <>
                                {entry.profitLossStatus ?? ''}{' '}
                                {entry.cumulativeReturnPct >= 0 ? '+' : ''}
                                {entry.cumulativeReturnPct.toFixed(2)}%
                                {entry.profitLossPerShareInr !== null &&
                                entry.profitLossPerShareInr !== undefined
                                  ? ` (${entry.profitLossPerShareInr >= 0 ? '+' : '-'}₹${Math.abs(
                                      entry.profitLossPerShareInr
                                    ).toFixed(1)})`
                                  : ''}
                              </>
                            ) : (
                              'Excluded'
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-600">
                        <span>
                          T1 ₹{entry.target1.toFixed(0)} · T2 ₹{entry.target2.toFixed(0)} · SL ₹
                          {entry.stopLoss.toFixed(0)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSendToRisk(mapLogbookEntryToSignalPrefill(entry))}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded"
                        >
                          <Calculator className="w-3 h-3" />
                          Size Trade
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {error && (
            <div className="px-4 py-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
              {error}
            </div>
          )}

          {/* Raw Signal Outcome & Rejection Audit Strip */}
          {summary && (
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      Fixed-Horizon Signal Outcomes ({activeHorizon} Forward Sessions)
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      All-history summary: WATCH ({summary.watchTotal}) and SKIP ({summary.skipTotal}) cohorts
                      {summary.waitTotal > 0 ? ` · ${summary.waitTotal} WAIT_FOR_DATA` : ''}
                    </div>
                  </div>
                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs font-mono">
                    {HORIZON_OPTIONS.map((h) => (
                      <button
                        key={h}
                        type="button"
                        onClick={() => setActiveHorizon(h)}
                        className={`px-2.5 py-1 rounded transition-colors ${
                          activeHorizon === h
                            ? 'bg-blue-600 text-white font-semibold'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {h}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderCohortPanel(
                    'WATCH',
                    'bg-emerald-50 text-emerald-800 border-emerald-200',
                    watchBucket
                  )}
                  {renderCohortPanel(
                    'SKIP',
                    'bg-slate-100 text-slate-700 border-slate-300',
                    skipBucket
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-semibold text-slate-900 mb-2">
                  All-History SKIP Rejections
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  {summary.rejectionBreakdown.slice(0, 6).map((item) => (
                    <div key={item.reason} className="p-2 bg-slate-50 border border-slate-200 rounded">
                      <div className="text-slate-600 truncate">{item.reason}</div>
                      <div className="font-mono font-semibold text-slate-900 mt-0.5">
                        {item.count.toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Raw Filter Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5 sm:gap-3">
            <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5 sm:gap-3 flex-1">
              <div className="relative w-full sm:w-auto sm:min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search symbol..."
                  className="w-full min-h-[38px] pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white"
                />
              </div>

              <select
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">All Dates ({dates.length})</option>
                {dates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>

              <select
                value={setup}
                onChange={(e) => setSetup(e.target.value)}
                className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">All Setup Types</option>
                {setups.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                value={delivery}
                onChange={(e) => setDelivery(e.target.value)}
                className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">All Delivery Categories</option>
                <option value="A">Category A</option>
                <option value="B">Category B</option>
                <option value="A_AND_B">A_AND_B (all 5 sessions &gt;=60%)</option>
                <option value="A_ONLY">A_ONLY (5-session average &gt;=60%)</option>
              </select>
            </div>

            <div className="text-xs font-mono text-slate-500">
              Showing {rows.length.toLocaleString()} of {total.toLocaleString()} raw rows
            </div>
          </div>

          {/* Raw Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="max-h-[65vh] overflow-auto">
              <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                    <th className="py-2 px-3">EOD Date</th>
                    <th className="py-2 px-2">Symbol</th>
                    <th className="py-2 px-2">Setup &amp; Trend</th>
                    <th className="py-2 px-2 text-right">Score</th>
                    <th className="py-2 px-2 text-right">RVOL</th>
                    <th className="py-2 px-2 text-right">EOD Stop %</th>
                    <th className="py-2 px-2 text-right">Fwd ({activeHorizon})</th>
                    <th className="py-2 px-2 text-right">MFE / MAE ({activeHorizon})</th>
                    <th className="py-2 px-2">Gate Rejection Reasons</th>
                    <th className="py-2 px-3 text-right">Risk Sizer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    Array.from({ length: 8 }).map((_, i) => (
                      <tr key={i} className="animate-pulse">
                        <td colSpan={10} className="py-3 px-4">
                          <div className="h-3.5 bg-slate-100 rounded w-full" />
                        </td>
                      </tr>
                    ))
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-500">
                        No signal history records match the active filters.
                      </td>
                    </tr>
                  ) : (
                    rows.map((sig, i) => {
                      const outcome = getSignalHorizonOutcome(sig, activeHorizon);
                      const deliveryLabel = formatDeliveryCategoryLabel(sig.deliveryCategory).shortLabel;
                      const isPending = outcome.status === 'PENDING' || outcome.returnPct === null;
                      return (
                        <tr
                          key={`${sig.eodDate}-${sig.symbol}-${i}`}
                          className="hover:bg-slate-50 transition-colors"
                        >
                          <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                            {sig.eodDate}
                          </td>
                          <td className="py-2 px-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                onClick={() => onSelectSymbol(sig.symbol)}
                                className="font-mono font-semibold text-blue-700 hover:underline"
                              >
                                {sig.symbol}
                              </button>
                              {getCapShortLabel(sig.marketCapCategory) && (
                                <span
                                  title={formatMarketCapCr(sig.marketCapCr)}
                                  className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                    sig.marketCapCategory
                                  )}`}
                                >
                                  {getCapShortLabel(sig.marketCapCategory)}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              <span
                                className={
                                  sig.watchlistStatus === 'WATCH'
                                    ? 'font-semibold text-emerald-700'
                                    : sig.watchlistStatus === 'SKIP'
                                      ? 'text-slate-600'
                                      : 'text-amber-700'
                                }
                              >
                                {sig.watchlistStatus}
                              </span>{' '}
                              · {deliveryLabel} · {sig.liquidityTier}
                            </div>
                          </td>
                          <td className="py-2 px-2">
                            <div className="font-medium text-slate-900">{sig.setupType}</div>
                            <div className="text-[10px] text-slate-500">{sig.trendClassification}</div>
                          </td>
                          <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900">
                            {sig.v8Score ?? '—'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-slate-700">
                            {sig.rvol !== null ? `${sig.rvol.toFixed(2)}x` : '—'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-slate-700">
                            {sig.stopDistancePct !== null ? `${sig.stopDistancePct.toFixed(1)}%` : '—'}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono font-semibold whitespace-nowrap ${
                              isPending
                                ? 'text-slate-400'
                                : outcome.returnPct! >= 0
                                  ? 'text-emerald-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {!isPending ? (
                              `${outcome.returnPct! >= 0 ? '+' : ''}${outcome.returnPct!.toFixed(2)}%`
                            ) : (
                              <span className="px-1.5 py-0.5 text-[10px] bg-slate-100 text-slate-600 border border-slate-200 rounded">
                                PENDING ({outcome.availableSessions}/{outcome.horizonSessions}d)
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                            {!isPending && outcome.mfePct !== null && outcome.maePct !== null
                              ? `+${outcome.mfePct.toFixed(1)}% / ${outcome.maePct.toFixed(1)}%`
                              : 'PENDING'}
                          </td>
                          <td className="py-2 px-2 font-mono text-[10px] xl:text-[11px] text-slate-600 max-w-[180px] xl:max-w-[220px]">
                            {sig.skipReasons.length > 0
                              ? sig.skipReasons.join(' · ')
                              : sig.watchlistStatus}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              onClick={() => onSendToRisk(sig)}
                              disabled={sig.entryZoneHigh === null || sig.stopLoss === null}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-40 rounded transition-colors whitespace-nowrap shrink-0"
                            >
                              <Calculator className="w-3 h-3" />
                              Size Trade
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
