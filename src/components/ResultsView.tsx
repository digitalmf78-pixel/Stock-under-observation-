import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe, parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Download,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  LiveStockQuote,
  PreResultSetupBucket,
  PreResultSortBy,
  ResultDateStatus,
  UpcomingResultObservationResponse,
} from '../types/trading';
import { getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { evaluateQuoteFreshness } from '../utils/quoteFreshness';
import { evaluatePriceAlerts } from '../utils/priceAlerts';
import {
  fromPreResultTradePlan,
  type ChartTradePlanOverride,
} from '../utils/bhavcopyChartData';

interface ResultsViewProps {
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride) => void;
  onNavigate?: (tab: 'overview' | 'radar' | 'bot' | 'paper' | 'screener' | 'nochase' | 't2t' | 'ipo' | 'catalysts' | 'stock' | 'ai' | 'advisor' | 'brain' | 'signals' | 'risk' | 'footprint' | 'results') => void;
  externalReloadSeq?: number;
}

export const ResultsView: React.FC<ResultsViewProps> = ({
  onSelectSymbol,
  onNavigate,
  externalReloadSeq = 0,
}) => {
  const [upcomingData, setUpcomingData] = useState<UpcomingResultObservationResponse | null>(null);
  const [upcomingLoading, setUpcomingLoading] = useState(true);
  const [upcomingWindow, setUpcomingWindow] = useState<'ALL' | 'WITHIN_1M' | 'WITHIN_2M' | 'WITHIN_3M' | 'BEYOND_3M'>('ALL');
  const [upcomingPolarity, setUpcomingPolarity] = useState<'ALL' | 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN'>('ALL');
  const [upcomingBucket, setUpcomingBucket] = useState<'ALL' | PreResultSetupBucket>('ALL');
  const [upcomingDateStatus, setUpcomingDateStatus] = useState<'ALL' | ResultDateStatus>('ALL');
  const [upcomingSortBy, setUpcomingSortBy] = useState<PreResultSortBy>('OPPORTUNITY_SCORE');
  const [upcomingSwingOnly, setUpcomingSwingOnly] = useState(false);
  const [upcomingQ, setUpcomingQ] = useState('');

  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveStockQuote>>({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);

  const fetchBatchLiveQuotes = useCallback(
    async (rawSymbols: string[], forceRefresh = false, signal?: AbortSignal) => {
      const symbols = Array.from(new Set(rawSymbols.filter(Boolean))).slice(0, 50);
      if (symbols.length === 0) return;
      setLiveLoading(true);
      setLiveError(null);
      try {
        const { useAdminAuth } = buildAdminRefreshRequest(
          '/api/stocks/live-quotes',
          forceRefresh
        );
        const fetcher = useAdminAuth ? authFetch : fetch;
        const res = await fetcher('/api/stocks/live-quotes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbols, refresh: useAdminAuth }),
          signal,
        });
        const json = await parseJsonResponseSafe<{ quotes?: Record<string, LiveStockQuote> }>(res);
        if (json.quotes && typeof json.quotes === 'object') {
          setLiveQuotes((prev) => ({ ...prev, ...json.quotes }));
          const livePriceSnap: Record<string, number> = {};
          for (const [qSym, qObj] of Object.entries(json.quotes)) {
            if (qObj?.available && typeof qObj.livePrice === 'number' && qObj.livePrice > 0) {
              livePriceSnap[qSym] = qObj.livePrice;
            }
          }
          evaluatePriceAlerts(livePriceSnap);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setLiveError((err as Error).message || 'Live quote fetch failed');
        }
      } finally {
        if (!signal?.aborted) setLiveLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setUpcomingLoading(true);
      try {
        const params = new URLSearchParams({
          window: upcomingWindow,
          polarity: upcomingPolarity,
          bucket: upcomingBucket,
          dateStatus: upcomingDateStatus,
          sortBy: upcomingSortBy,
          limit: '100',
        });
        if (upcomingDateStatus === 'UNAVAILABLE') params.set('includeUnavailable', '1');
        if (upcomingSwingOnly) params.set('swingOnly', '1');
        if (upcomingQ.trim()) params.set('q', upcomingQ.trim());
        const res = await fetch(`/api/upcoming-results?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await parseOptionalJsonSafe<UpcomingResultObservationResponse>(res);
        if (json) setUpcomingData(json);
      } catch {
        // ignore abort
      } finally {
        if (!controller.signal.aborted) setUpcomingLoading(false);
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    upcomingWindow,
    upcomingPolarity,
    upcomingBucket,
    upcomingDateStatus,
    upcomingSortBy,
    upcomingSwingOnly,
    upcomingQ,
    externalReloadSeq,
  ]);

  useEffect(() => {
    if (!upcomingData?.items?.length) return;
    const controller = new AbortController();
    void fetchBatchLiveQuotes(
      upcomingData.items.slice(0, 30).map((i) => i.symbol),
      false,
      controller.signal
    );
    return () => controller.abort();
  }, [upcomingData?.items, fetchBatchLiveQuotes]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-900 via-slate-900 to-blue-950 rounded-2xl p-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 translate-x-8 -translate-y-8 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="p-2 bg-indigo-500/20 border border-indigo-400/30 rounded-xl text-indigo-300">
                <CalendarClock className="w-6 h-6" />
              </span>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                  Upcoming Results &amp; Earnings Observation Watch
                </h1>
                <p className="text-xs sm:text-sm text-indigo-200 mt-0.5">
                  PIT-Safe Board Meeting Dates &middot; Official NSE/BSE Filings Prioritized &middot; Quarantined Symbols Strictly Excluded &middot; Zero Missing-Date Coercion
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {upcomingData && (
              <span className="px-3 py-1 text-xs font-mono font-semibold bg-white/10 border border-white/20 rounded-lg text-indigo-100">
                {upcomingData.totalUpcoming} Scheduled
              </span>
            )}
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('overview')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white text-slate-900 hover:bg-slate-100 rounded-lg transition-colors shadow-sm"
              >
                <span>Back to Overview</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {liveError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium">
          Live Quote Warning: {liveError}
        </div>
      )}

      {/* Main Results Observation Container */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pre-Result Swing Opportunity &amp; Event Risk Radar
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              As of {upcomingData?.asOfDate || 'latest session'} &middot; ≤5d results restricted for new entries &middot; Catalyst verification &amp; confidence caps enforced verbatim
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!upcomingData?.items?.length) return;
                void fetchBatchLiveQuotes(
                  upcomingData.items.slice(0, 50).map((i) => i.symbol),
                  true
                );
              }}
              disabled={liveLoading || !upcomingData?.items?.length}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shadow-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
              {liveLoading ? 'Checking Live...' : 'Refresh Live Price'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!upcomingData?.items?.length) return;
                const headers = [
                  'Symbol',
                  'CompanyName',
                  'Sector',
                  'NextResultDate',
                  'ResultDateStatus',
                  'ResultSource',
                  'DaysLeft',
                  'ResultWindow',
                  'SetupBucket',
                  'OpportunityScore',
                  'DataConfidenceScore',
                  'DataConfidenceLabel',
                  'FourQuarterTrend',
                  'ResultPolarity3M',
                  'RejectionGate',
                  'NewEntryRestricted',
                  'EntryZone',
                  'StopLoss',
                  'Target1',
                  'Target2',
                  'RewardRiskRatio',
                  'ProfitGrowthPct',
                  'RevenueGrowthPct',
                  'SwingTier',
                  'DeliveryCategory',
                  'DeliveryPct',
                  'RVOL',
                  'ScannerEODClose',
                  'LivePrice',
                  'LiveVsEODPct',
                ];
                const lines = [
                  headers.join(','),
                  ...upcomingData.items.map((it) => {
                    const lq = liveQuotes[it.symbol];
                    const lp = lq?.available && lq.livePrice !== null ? lq.livePrice : null;
                    const diff = lp !== null && it.closePrice > 0 ? ((lp - it.closePrice) / it.closePrice) * 100 : null;
                    const entryStr =
                      it.tradePlan?.entryZoneLow != null && it.tradePlan?.entryZoneHigh != null
                        ? `${it.tradePlan.entryZoneLow.toFixed(2)}-${it.tradePlan.entryZoneHigh.toFixed(2)}`
                        : '';
                    return [
                      it.symbol,
                      `"${(it.companyName || '').replace(/"/g, '""')}"`,
                      `"${(it.sector || '').replace(/"/g, '""')}"`,
                      it.nextResultDate || 'UNAVAILABLE',
                      it.resultDateStatus,
                      `"${(it.resultSource || '').replace(/"/g, '""')}"`,
                      it.daysToResult !== null ? it.daysToResult : '',
                      it.resultPriority,
                      it.setupBucket ?? '',
                      it.opportunityScore ?? '',
                      it.dataConfidenceScore ?? '',
                      it.dataConfidenceLabel ?? '',
                      it.businessTrend?.classification ?? '',
                      it.resultPolarity3M,
                      it.rejectionGate,
                      it.tradePlan?.newEntryRestricted ? 'YES' : 'NO',
                      entryStr,
                      it.tradePlan?.stopLoss != null ? it.tradePlan.stopLoss.toFixed(2) : '',
                      it.tradePlan?.target1 != null ? it.tradePlan.target1.toFixed(2) : '',
                      it.tradePlan?.target2 != null ? it.tradePlan.target2.toFixed(2) : '',
                      it.tradePlan?.rewardRiskRatio != null ? it.tradePlan.rewardRiskRatio.toFixed(2) : '',
                      it.profitGrowthPct !== null ? it.profitGrowthPct.toFixed(2) : '',
                      it.revenueGrowthPct !== null ? it.revenueGrowthPct.toFixed(2) : '',
                      it.swingTier,
                      it.deliveryCategory,
                      it.delivPer !== null ? it.delivPer.toFixed(2) : '',
                      it.rvol !== null ? it.rvol.toFixed(2) : '',
                      it.closePrice.toFixed(2),
                      lp !== null ? lp.toFixed(2) : '',
                      diff !== null ? diff.toFixed(2) : '',
                    ].join(',');
                  }),
                ];
                const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `upcoming_result_stocks_${upcomingData.asOfDate || 'latest'}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              disabled={!upcomingData?.items?.length}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shadow-xs"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {/* Setup Bucket Tabs + Window & Risk Filter Controls */}
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 space-y-3">
          {/* Bucket Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'ALL', label: `All Setups (${upcomingData?.totalUpcoming ?? 0})`, activeCls: 'bg-slate-900 text-white border-slate-900' },
                  {
                    key: 'PRE_RESULT_BUYING_SETUP',
                    label: `Pre-Result Buying Setup (${upcomingData?.counts.preResultBuyingSetup ?? 0})`,
                    activeCls: 'bg-emerald-700 text-white border-emerald-700',
                  },
                  {
                    key: 'EARLY_OPPORTUNITY',
                    label: `Early Opportunity (${upcomingData?.counts.earlyOpportunity ?? 0})`,
                    activeCls: 'bg-blue-700 text-white border-blue-700',
                  },
                  {
                    key: 'RESULT_RISK_AVOID',
                    label: `Result Risk / Avoid (${upcomingData?.counts.resultRiskAvoid ?? 0})`,
                    activeCls: 'bg-rose-700 text-white border-rose-700',
                  },
                ] as const
              ).map((b) => (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => setUpcomingBucket(b.key)}
                  className={`px-3 py-1.5 text-xs rounded-lg border font-medium transition-colors shadow-xs ${
                    upcomingBucket === b.key
                      ? `${b.activeCls} font-semibold shadow-xs`
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span className="px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200">
                Official: {upcomingData?.counts.officialDateCount ?? 0}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
                Estimated: {upcomingData?.counts.estimatedDateCount ?? 0}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                Unavailable: {upcomingData?.counts.unavailableDateCount ?? 0}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'ALL', label: `All Window (${upcomingData?.totalUpcoming ?? 0})` },
                  { key: 'WITHIN_1M', label: `<=30d (${upcomingData?.counts.within1m ?? 0})` },
                  { key: 'WITHIN_2M', label: `<=60d (${(upcomingData?.counts.within1m ?? 0) + (upcomingData?.counts.within2m ?? 0)})` },
                  { key: 'WITHIN_3M', label: `<=90d (${(upcomingData?.counts.within1m ?? 0) + (upcomingData?.counts.within2m ?? 0) + (upcomingData?.counts.within3m ?? 0)})` },
                  { key: 'BEYOND_3M', label: `>90d (${upcomingData?.counts.beyond3m ?? 0})` },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => setUpcomingWindow(btn.key)}
                  className={`px-2.5 py-1.5 text-xs rounded-lg border font-mono transition-colors shadow-xs ${
                    upcomingWindow === btn.key
                      ? 'bg-indigo-700 text-white border-indigo-700 font-semibold'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {btn.label}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setUpcomingSwingOnly((prev) => !prev)}
                className={`px-3 py-1.5 text-xs rounded-lg border font-medium transition-colors shadow-xs ${
                  upcomingSwingOnly
                    ? 'bg-emerald-700 text-white border-emerald-700 font-semibold'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Swing / Deliv A/B Only ({upcomingData?.counts.swingOrDelivAb ?? 0})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter Date Status"
                value={upcomingDateStatus}
                onChange={(e) => setUpcomingDateStatus(e.target.value as 'ALL' | ResultDateStatus)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 shadow-xs"
              >
                <option value="ALL">All Date Provenance</option>
                <option value="OFFICIAL">Official BSE/NSE Only</option>
                <option value="ESTIMATED">Estimated (Yahoo) Only</option>
                <option value="UNAVAILABLE">Date Unavailable Only</option>
              </select>

              <select
                aria-label="Filter 3M Result Polarity"
                value={upcomingPolarity}
                onChange={(e) =>
                  setUpcomingPolarity(e.target.value as 'ALL' | 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN')
                }
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 shadow-xs"
              >
                <option value="ALL">All 3M Result Polarity</option>
                <option value="POSITIVE">Positive 3M ({upcomingData?.counts.positive3m ?? 0})</option>
                <option value="NEGATIVE">Negative 3M ({upcomingData?.counts.negative3m ?? 0})</option>
                <option value="UNKNOWN">Pending Verify ({upcomingData?.counts.unknown3m ?? 0})</option>
              </select>

              <select
                aria-label="Sort Upcoming Results"
                value={upcomingSortBy}
                onChange={(e) => setUpcomingSortBy(e.target.value as PreResultSortBy)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 shadow-xs"
              >
                <option value="OPPORTUNITY_SCORE">Sort: Opportunity Score</option>
                <option value="DAYS_TO_RESULT">Sort: Earliest Result Date</option>
                <option value="RR_RATIO">Sort: Highest R:R Ratio</option>
                <option value="RVOL">Sort: Highest RVOL</option>
              </select>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={upcomingQ}
                  onChange={(e) => setUpcomingQ(e.target.value)}
                  placeholder="Search upcoming symbol..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 w-48 shadow-xs"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
              <tr>
                <th className="py-3 px-4">Result Date &amp; Source</th>
                <th className="py-3 px-3">Symbol &amp; Setup</th>
                <th className="py-3 px-3">Catalyst &amp; Cap</th>
                <th className="py-3 px-3">AVWAP &amp; Trend</th>
                <th className="py-3 px-3">Opp vs Conf</th>
                <th className="py-3 px-3">Trade Plan (E / SL / R:R)</th>
                <th className="py-3 px-3 text-right">RVOL / Deliv%</th>
                <th className="py-3 px-3 text-right">EOD &amp; Live</th>
                <th className="py-3 px-4 text-right">30D Deals</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {upcomingLoading ? (
                Array.from({ length: 8 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td colSpan={9} className="py-4 px-4">
                      <div className="h-4 bg-slate-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : !upcomingData || upcomingData.items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500 text-xs">
                    No upcoming result stocks match the selected filter ({upcomingBucket} / {upcomingDateStatus} / {upcomingWindow}).
                  </td>
                </tr>
              ) : (
                upcomingData.items.map((item) => {
                  const lq = liveQuotes[item.symbol];
                  const hasLive = Boolean(lq?.available && lq.livePrice !== null && item.closePrice > 0);
                  const liveDiffPct =
                    hasLive && item.closePrice > 0
                      ? (((lq!.livePrice as number) - item.closePrice) / item.closePrice) * 100
                      : null;

                  const bucketLabel =
                    item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                      ? 'PRE-RESULT BUYING SETUP'
                      : item.setupBucket === 'EARLY_OPPORTUNITY'
                        ? 'EARLY OPPORTUNITY'
                        : 'RESULT RISK / AVOID';
                  const bucketCls =
                    item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                      : item.setupBucket === 'EARLY_OPPORTUNITY'
                        ? 'bg-blue-50 text-blue-800 border-blue-200'
                        : 'bg-rose-50 text-rose-800 border-rose-200';
                  const dateBadgeCls =
                    item.resultDateStatus === 'OFFICIAL'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : item.resultDateStatus === 'ESTIMATED'
                        ? 'bg-slate-100 text-slate-700 border-slate-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200';
                  const confCls =
                    item.dataConfidenceLabel === 'HIGH'
                      ? 'text-emerald-700'
                      : item.dataConfidenceLabel === 'MODERATE'
                        ? 'text-amber-700'
                        : 'text-rose-700';

                  return (
                    <tr
                      key={item.symbol}
                      onClick={() =>
                        onSelectSymbol(
                          item.symbol,
                          item.tradePlan && !item.tradePlan.newEntryRestricted && item.tradePlan.rrValid
                            ? {
                                symbol: item.symbol,
                                sourceLabel: 'Pre-Result 3M Gate',
                                levels: fromPreResultTradePlan(item.tradePlan),
                              }
                            : undefined
                        )
                      }
                      className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 whitespace-nowrap font-mono align-top">
                        <div className="font-semibold text-indigo-900">
                          {item.nextResultDate || 'UNAVAILABLE'}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <span
                            title={`Source: ${item.resultSource || 'Unknown'}${item.resultDateUpdatedUtc ? ` · Updated ${item.resultDateUpdatedUtc}` : ''}`}
                            className={`px-1.5 py-0.5 text-[9px] font-semibold border rounded ${dateBadgeCls}`}
                          >
                            {item.resultDateStatus}
                          </span>
                          {item.daysToResult !== null && (
                            <span className="text-[10px] text-slate-600">in {item.daysToResult}d</span>
                          )}
                        </div>
                        {item.tradePlan?.newEntryRestricted && (
                          <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-semibold bg-rose-100 text-rose-800 border border-rose-300 rounded">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            ≤5d GAP RISK
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-blue-700">{item.symbol}</span>
                          {getCapShortLabel(item.marketCapCategory) && (
                            <span
                              title={item.marketCapCr ? `MCap ₹${item.marketCapCr.toLocaleString('en-IN')} Cr` : undefined}
                              className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                item.marketCapCategory
                              )}`}
                            >
                              {getCapShortLabel(item.marketCapCategory)}
                            </span>
                          )}
                          {item.isIpo && (
                            <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded">
                              IPO
                            </span>
                          )}
                        </div>
                        <div className="mt-1">
                          <span className={`inline-block px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${bucketCls}`}>
                            {bucketLabel}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[180px] mt-1">
                          {item.companyName || item.sector || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top font-mono">
                        <div>
                          <span
                            className={`inline-block px-1.5 py-0.5 text-[9px] font-semibold rounded border ${
                              item.catalystStatus === 'FILING_BACKED'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                : item.catalystStatus === 'UNVERIFIED_SPIKE'
                                  ? 'bg-rose-50 text-rose-800 border-rose-300'
                                  : item.catalystStatus === 'FILINGS_UNAVAILABLE'
                                    ? 'bg-amber-50 text-amber-800 border-amber-300'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {item.catalystStatus || 'NONE'}
                          </span>
                        </div>
                        {item.activeCapTier && (
                          <div className="mt-1">
                            <span
                              className={`inline-block px-1.5 py-0.5 text-[9px] font-semibold rounded border ${
                                item.activeCapTier === 'CAP_50'
                                  ? 'bg-rose-100 text-rose-800 border-rose-300'
                                  : item.activeCapTier === 'CAP_55'
                                    ? 'bg-amber-100 text-amber-800 border-amber-300'
                                    : item.activeCapTier === 'CAP_60'
                                      ? 'bg-blue-100 text-blue-800 border-blue-300'
                                      : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {item.activeCapTier}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top font-mono">
                        {item.avwapProxyState ? (
                          <div>
                            <span
                              className={`inline-block px-1.5 py-0.5 text-[9px] font-semibold rounded border ${
                                item.avwapProxyState === 'RETEST_RECLAIM'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                  : item.avwapProxyState === 'TOUCHING_SUPPORT'
                                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {item.avwapProxyState}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-400">AVWAP: N/A</span>
                        )}
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          <span
                            className={`inline-block px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border ${
                              item.resultPolarity3M === 'POSITIVE'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : item.resultPolarity3M === 'NEGATIVE'
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {item.resultPolarity3M}
                          </span>
                          {item.businessTrend && (
                            <span className="px-1.5 py-0.5 text-[9px] font-mono bg-slate-100 text-slate-700 border border-slate-200 rounded">
                              {item.businessTrend.classification}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          Opp: {item.opportunityScore ?? 0}/100
                        </div>
                        <div className={`text-[10px] font-semibold ${confCls}`}>
                          Conf: {item.dataConfidenceLabel ?? 'LOW'} ({item.dataConfidenceScore ?? 0}%)
                        </div>
                        {item.opportunityBreakdown?.degradedScoring && (
                          <div
                            title={item.opportunityBreakdown.missingEvidenceFlags.join(' · ')}
                            className="text-[9px] text-amber-700 mt-1"
                          >
                            Degraded ({item.opportunityBreakdown.missingEvidenceFlags.length} missing)
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono align-top whitespace-nowrap">
                        {item.tradePlan?.newEntryRestricted ? (
                          <div className="text-[10px] text-rose-700 font-semibold max-w-[160px] whitespace-normal leading-tight">
                            Entry Restricted (≤5d event gap risk)
                          </div>
                        ) : item.tradePlan && item.tradePlan.entryZoneLow !== null && item.tradePlan.stopLoss !== null ? (
                          <>
                            <div className="text-slate-900">
                              E: ₹{item.tradePlan.entryZoneLow.toFixed(1)}–{item.tradePlan.entryZoneHigh?.toFixed(1)}
                            </div>
                            <div className="text-[10px] text-slate-600">
                              SL: ₹{item.tradePlan.stopLoss.toFixed(1)} ({item.tradePlan.stopDistancePct?.toFixed(1)}%)
                            </div>
                            <div className={`text-[10px] font-semibold ${item.tradePlan.rrValid ? 'text-emerald-700' : 'text-rose-700'}`}>
                              T1: ₹{item.tradePlan.target1?.toFixed(1) ?? '—'} · R:R {item.tradePlan.rewardRiskRatio !== null ? `1:${item.tradePlan.rewardRiskRatio.toFixed(2)}` : '—'}
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-400">Plan unavailable</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono align-top">
                        <div className={item.rvol !== null && item.rvol > 1.5 ? 'text-blue-700 font-semibold' : 'text-slate-700'}>
                          {item.rvol !== null ? `${item.rvol.toFixed(2)}x` : '—'}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {item.delivPer !== null ? `${item.delivPer.toFixed(1)}%` : '—'} · {item.deliveryCategory}
                        </div>
                        <div className="text-[9px] text-slate-400 mt-0.5">
                          {item.swingTier}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono whitespace-nowrap align-top">
                        <div className="text-slate-900">₹{item.closePrice.toFixed(2)}</div>
                        {item.changePct !== null && (
                          <div className={`text-[10px] ${item.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {item.changePct >= 0 ? '+' : ''}
                            {item.changePct.toFixed(2)}%
                          </div>
                        )}
                        {hasLive && (() => {
                          const freshness = evaluateQuoteFreshness({
                            lastUpdated: lq!.lastUpdated,
                            marketTimeUnixSec: lq!.marketTimestampSec,
                            marketTimeIst: lq!.marketTimeIst,
                            marketDateIst: lq!.marketDateIst,
                            marketState: lq!.marketState,
                          });
                          return (
                          <div className="mt-1 border-t border-slate-100 pt-1">
                            <div className="font-semibold text-slate-800 inline-flex items-center gap-1 text-[10px]">
                              {freshness.isLive && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                                  title="Live current session quote"
                                />
                              )}
                              <span>Live ₹{(lq!.livePrice as number).toFixed(2)}</span>
                            </div>
                            {liveDiffPct !== null && (
                              <div
                                className={`text-[9px] font-semibold ${
                                  freshness.isStale
                                    ? 'text-slate-500'
                                    : liveDiffPct >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-700'
                                }`}
                              >
                                {liveDiffPct >= 0 ? '+' : ''}
                                {liveDiffPct.toFixed(2)}%
                              </div>
                            )}
                          </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono align-top">
                        {item.bulkBlockDealsCount > 0 ? (
                          <div>
                            <span
                              className={`font-semibold ${
                                item.bulkBlockNetCr >= 0 ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {item.bulkBlockNetCr >= 0 ? '+' : ''}₹{item.bulkBlockNetCr.toFixed(1)}Cr
                            </span>
                            <div className="text-[10px] text-slate-400">
                              {item.bulkBlockDealsCount} deal{item.bulkBlockDealsCount > 1 ? 's' : ''}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards View */}
        <div className="md:hidden divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
          {upcomingLoading ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading upcoming results...</div>
          ) : !upcomingData || upcomingData.items.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-500">
              No upcoming result stocks match the selected filter ({upcomingBucket} / {upcomingDateStatus} / {upcomingWindow}).
            </div>
          ) : (
            upcomingData.items.map((item) => {
              const bucketLabel =
                item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                  ? 'PRE-RESULT BUYING SETUP'
                  : item.setupBucket === 'EARLY_OPPORTUNITY'
                    ? 'EARLY OPPORTUNITY'
                    : 'RESULT RISK / AVOID';
              const bucketCls =
                item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : item.setupBucket === 'EARLY_OPPORTUNITY'
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200';

              return (
                <div
                  key={item.symbol}
                  onClick={() =>
                    onSelectSymbol(
                      item.symbol,
                      item.tradePlan && !item.tradePlan.newEntryRestricted && item.tradePlan.rrValid
                        ? {
                            symbol: item.symbol,
                            sourceLabel: 'Pre-Result 3M Gate',
                            levels: fromPreResultTradePlan(item.tradePlan),
                          }
                        : undefined
                    )
                  }
                  className="p-4 space-y-2.5 hover:bg-slate-50 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-blue-700 text-sm">{item.symbol}</span>
                      <span className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${bucketCls}`}>
                        {bucketLabel}
                      </span>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-xs font-semibold text-slate-900">₹{item.closePrice.toFixed(2)}</div>
                      <div className="text-[10px] text-indigo-700 font-semibold">{item.nextResultDate || 'UNAVAILABLE'}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <div>Opp: {item.opportunityScore ?? 0}/100 &middot; Conf: {item.dataConfidenceLabel ?? 'LOW'}</div>
                    <div>3M Polarity: <span className="font-semibold">{item.resultPolarity3M}</span></div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    {item.catalystStatus && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                        {item.catalystStatus}
                      </span>
                    )}
                    {item.activeCapTier && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                        {item.activeCapTier}
                      </span>
                    )}
                    {item.avwapProxyState && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                        AVWAP: {item.avwapProxyState}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
