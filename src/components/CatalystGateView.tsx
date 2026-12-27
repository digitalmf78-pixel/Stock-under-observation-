import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Newspaper,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  CatalystScreenerResponse,
  PreResultSetupBucket,
  PreResultSortBy,
  RejectionGateVerdict,
  ResultDateStatus,
  ResultPriorityTier,
  StockCatalystProfile,
} from '../types/trading';
import { formatMarketCapCr, getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { safeExternalHttpsUrl } from '../utils/safeExternalUrl';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import {
  fromPreResultTradePlan,
  type ChartTradePlanOverride,
} from '../utils/bhavcopyChartData';

interface CatalystGateViewProps {
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride) => void;
  externalReloadSeq?: number;
}

export const CatalystGateView: React.FC<CatalystGateViewProps> = ({
  onSelectSymbol,
  externalReloadSeq = 0,
}) => {
  const [data, setData] = useState<CatalystScreenerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [priorityFilter, setPriorityFilter] = useState<string>('UPCOMING_3M');
  const [gateFilter, setGateFilter] = useState<string>('ALL');
  const [bucketFilter, setBucketFilter] = useState<'ALL' | PreResultSetupBucket>('ALL');
  const [dateStatusFilter, setDateStatusFilter] = useState<'ALL' | ResultDateStatus>('ALL');
  const [sortBy, setSortBy] = useState<PreResultSortBy>('OPPORTUNITY_SCORE');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyWithDeals, setOnlyWithDeals] = useState(false);

  const [inspectingSymbol, setInspectingSymbol] = useState<string | null>(null);
  const [inspectedProfile, setInspectedProfile] = useState<StockCatalystProfile | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const [drawerQ, setDrawerQ] = useState('');
  const [drawerSentiment, setDrawerSentiment] = useState<'ALL' | 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL'>('ALL');
  const [drawerType, setDrawerType] = useState<
    'ALL' | 'NEWS_7D' | 'ORDER_WIN' | 'RESULTS_BOARD_MEETING' | 'EXPANSION_FUNDRAISE' | 'CORPORATE_ACTION'
  >('ALL');

  const fetchScreener = useCallback(async (offset = 0) => {
    if (offset > 0) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('priority', priorityFilter);
      qs.set('gate', gateFilter);
      qs.set('bucket', bucketFilter);
      qs.set('dateStatus', dateStatusFilter);
      qs.set('sortBy', sortBy);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      if (onlyWithDeals) qs.set('onlyWithDeals', '1');
      qs.set('limit', '100');
      qs.set('offset', String(Math.max(0, offset)));

      const res = await fetch(`/api/catalysts/screener?${qs.toString()}`);
      const json = await parseJsonResponseSafe<CatalystScreenerResponse>(res);
      setData((previous) => offset > 0 && previous
        ? { ...json, rows: [...previous.rows, ...json.rows] }
        : json);
    } catch (err) {
      setError((err as Error).message || 'Failed to load 3M Results & Rejection Gate');
    } finally {
      if (offset > 0) setLoadingMore(false);
      else setLoading(false);
    }
  }, [priorityFilter, gateFilter, bucketFilter, dateStatusFilter, sortBy, searchQuery, onlyWithDeals]);

  useEffect(() => {
    void fetchScreener();
  }, [fetchScreener, externalReloadSeq]);

  const handleSyncAllCatalysts = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/catalysts/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ background: false }),
      });
      const json = await parseJsonResponseSafe<{
        bulkDeals30D?: number;
        bulkDistinctDates?: number;
        bulkDateRange?: string;
        scan?: { total?: number; upcoming3mCount?: number };
      }>(res);
      await fetchScreener();
      setNotice(
        `Synced 30D Bulk/Block (${json.bulkDeals30D} unique deals${
          json.bulkDistinctDates ? ` across ${json.bulkDistinctDates} trading days` : ''
        }${json.bulkDateRange ? `: ${json.bulkDateRange}` : ''}) & scanned ${json.scan?.total ?? 0} stocks (${json.scan?.upcoming3mCount ?? 0} results in next 3M).`
      );
    } catch (err) {
      setNotice(`Catalyst sync error: ${(err as Error).message}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleInspectStockCatalysts = async (sym: string, refresh = false) => {
    setInspectingSymbol(sym);
    setDrawerQ('');
    setDrawerSentiment('ALL');
    setDrawerType('ALL');
    setInspectLoading(true);
    try {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        `/api/stock/${encodeURIComponent(sym)}/catalysts`,
        refresh
      );
      const fetcher = useAdminAuth ? authFetch : fetch;
      const res = await fetcher(url);
      const json = await parseJsonResponseSafe<StockCatalystProfile>(res);
      setInspectedProfile(json);
      await fetchScreener();
    } catch (err) {
      setNotice(`Failed to fetch 7D news & orders for ${sym}: ${(err as Error).message}`);
    } finally {
      setInspectLoading(false);
    }
  };

  const filteredDrawerNews = useMemo(() => {
    if (!inspectedProfile) return [];
    if (drawerType !== 'ALL' && drawerType !== 'NEWS_7D') return [];
    const q = drawerQ.trim().toLowerCase();
    return inspectedProfile.news7D.filter((n) => {
      if (drawerSentiment !== 'ALL' && n.sentiment !== drawerSentiment) return false;
      if (q && !`${n.title} ${n.source}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inspectedProfile, drawerQ, drawerSentiment, drawerType]);

  const filteredDrawerAnnouncements = useMemo(() => {
    if (!inspectedProfile) return [];
    if (drawerType === 'NEWS_7D') return [];
    const q = drawerQ.trim().toLowerCase();
    return inspectedProfile.announcements.filter((a) => {
      if (drawerSentiment !== 'ALL' && a.sentiment !== drawerSentiment) return false;
      if (drawerType !== 'ALL' && a.category !== drawerType) return false;
      if (q && !`${a.subject} ${a.details} ${a.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inspectedProfile, drawerQ, drawerSentiment, drawerType]);

  const renderPriorityLabel = (tier: ResultPriorityTier, days: number | null) => {
    const dayStr = days !== null ? ` (${days}d)` : '';
    if (tier === 'WITHIN_1M') {
      return (
        <span className="font-mono font-semibold text-blue-700">
          P1 · Within 1M{dayStr}
        </span>
      );
    }
    if (tier === 'WITHIN_2M') {
      return (
        <span className="font-mono font-medium text-indigo-700">
          P2 · Within 2M{dayStr}
        </span>
      );
    }
    if (tier === 'WITHIN_3M') {
      return (
        <span className="font-mono font-medium text-slate-700">
          P3 · Within 3M{dayStr}
        </span>
      );
    }
    if (tier === 'BEYOND_3M') {
      return <span className="font-mono text-slate-400">&gt; 3M{dayStr}</span>;
    }
    return <span className="font-mono text-slate-400">Unscheduled</span>;
  };

  const renderDateStatusBadge = (p: StockCatalystProfile) => {
    const status: ResultDateStatus =
      p.resultDateStatus ?? (p.nextResultDate ? (p.isResultEstimate ? 'ESTIMATED' : 'OFFICIAL') : 'UNAVAILABLE');
    const cls =
      status === 'OFFICIAL'
        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
        : status === 'ESTIMATED'
          ? 'bg-slate-100 text-slate-700 border-slate-200'
          : 'bg-amber-50 text-amber-800 border-amber-200';
    return (
      <span
        title={`Source: ${p.resultSource || 'Unknown'}${p.resultDateUpdatedUtc ? ` · Updated ${p.resultDateUpdatedUtc}` : ''}`}
        className={`inline-block px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${cls}`}
      >
        {status}
      </span>
    );
  };

  const renderSetupBucketBadge = (bucket?: PreResultSetupBucket) => {
    const label =
      bucket === 'PRE_RESULT_BUYING_SETUP'
        ? 'PRE-RESULT BUYING SETUP'
        : bucket === 'EARLY_OPPORTUNITY'
          ? 'EARLY OPPORTUNITY'
          : 'RESULT RISK / AVOID';
    const cls =
      bucket === 'PRE_RESULT_BUYING_SETUP'
        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
        : bucket === 'EARLY_OPPORTUNITY'
          ? 'bg-blue-50 text-blue-800 border-blue-200'
          : 'bg-rose-50 text-rose-800 border-rose-200';
    return (
      <span className={`inline-block px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${cls}`}>
        {label}
      </span>
    );
  };

  const renderGateVerdict = (verdict: RejectionGateVerdict) => {
    switch (verdict) {
      case 'PASS_OBSERVATION':
        return (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-700">
            <CheckCircle2 className="w-3.5 h-3.5" />
            PASS · Observation
          </span>
        );
      case 'REJECT_NEGATIVE_RESULT':
        return (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-rose-700">
            <ShieldAlert className="w-3.5 h-3.5" />
            REJECT · Neg 3M Result
          </span>
        );
      case 'REJECT_NEGATIVE_DEALS':
        return (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-rose-700">
            <ShieldAlert className="w-3.5 h-3.5" />
            REJECT · Neg 30D Deals
          </span>
        );
      case 'REJECT_NO_3M_RESULT':
        return (
          <span className="font-mono text-slate-500">REJECT · Outside 3M Result</span>
        );
      case 'PENDING_VERIFICATION':
      default:
        return (
          <span className="font-mono font-medium text-amber-700">
            PENDING · Verify 3M EPS
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Rejection Gate Rule Summary */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-blue-700" />
            3-Month Results Priority, 7D News, Orders &amp; 30D Bulk/Block Rejection Gate
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Priority: <span className="font-medium text-slate-700">Within 1M (0–30d)</span> &gt;{' '}
            <span className="font-medium text-slate-700">Within 2M (31–60d)</span> &gt;{' '}
            <span className="font-medium text-slate-700">Within 3M (61–90d)</span> · Hard Rejection
            Gate filters out negative 3M results or negative 30D Bulk/Block deals before observation.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSyncAllCatalysts}
          disabled={syncing}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing NSE Deals & Results...' : 'Sync 3M Results & 30D Bulk/Block'}
        </button>
      </div>

      {notice && (
        <div className="px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-blue-700 hover:underline font-medium shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {data && (
        <>
          {/* Priority & Gate KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
            <button
              type="button"
              onClick={() => {
                setPriorityFilter('WITHIN_1M');
                setGateFilter('ALL');
              }}
              className="text-left bg-white border border-slate-200 hover:border-blue-300 rounded-lg p-4 transition-colors"
            >
              <div className="text-xs font-medium text-slate-500">Priority 1 · Within 1 Month</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-blue-700">
                {data.priorityCounts.within1m}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-500">0–30 days to result</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setPriorityFilter('WITHIN_2M');
                setGateFilter('ALL');
              }}
              className="text-left bg-white border border-slate-200 hover:border-indigo-300 rounded-lg p-4 transition-colors"
            >
              <div className="text-xs font-medium text-slate-500">Priority 2 · Within 2 Months</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-indigo-700">
                {data.priorityCounts.within2m}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-500">31–60 days to result</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setPriorityFilter('WITHIN_3M');
                setGateFilter('ALL');
              }}
              className="text-left bg-white border border-slate-200 hover:border-slate-300 rounded-lg p-4 transition-colors"
            >
              <div className="text-xs font-medium text-slate-500">Priority 3 · Within 3 Months</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {data.priorityCounts.within3m}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-500">61–90 days to result</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setPriorityFilter('UPCOMING_3M');
                setGateFilter('OBSERVATION');
              }}
              className="text-left bg-white border border-emerald-200 hover:border-emerald-400 rounded-lg p-4 transition-colors"
            >
              <div className="text-xs font-medium text-emerald-700 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                Gate Passed (Observation)
              </div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                {data.gateCounts.passObservation}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-500">
                3M +ve Result &amp; Non-Neg Deals
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setPriorityFilter('UPCOMING_3M');
                setGateFilter('REJECTED');
              }}
              className="text-left bg-white border border-rose-200 hover:border-rose-300 rounded-lg p-4 transition-colors"
            >
              <div className="text-xs font-medium text-rose-700">Gate Rejected (3M Neg)</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-rose-700">
                {data.gateCounts.rejectNegativeResult + data.gateCounts.rejectNegativeDeals}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-500">
                Neg Result {data.gateCounts.rejectNegativeResult} · Neg Deals{' '}
                {data.gateCounts.rejectNegativeDeals}
              </div>
            </button>
          </div>

          {/* 30D Bulk & Block Status Line */}
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-2.5 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
            <span>{data.bulkBlockStats.note}</span>
            <span className="font-mono text-[11px] text-slate-500">
              Upcoming 3M Total: {data.priorityCounts.total3m} stocks · Pending Verification:{' '}
              {data.gateCounts.pendingVerification}
            </span>
          </div>

          {/* Setup Bucket Filter Strip + Filter & Table Card */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/70 space-y-2.5">
              {/* Bucket Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {(
                    [
                      { key: 'ALL', label: `All Buckets (${data.total})`, activeCls: 'bg-slate-900 text-white border-slate-900' },
                      {
                        key: 'PRE_RESULT_BUYING_SETUP',
                        label: `Pre-Result Buying Setup (${data.bucketCounts?.preResultBuyingSetup ?? 0})`,
                        activeCls: 'bg-emerald-700 text-white border-emerald-700',
                      },
                      {
                        key: 'EARLY_OPPORTUNITY',
                        label: `Early Opportunity (${data.bucketCounts?.earlyOpportunity ?? 0})`,
                        activeCls: 'bg-blue-700 text-white border-blue-700',
                      },
                      {
                        key: 'RESULT_RISK_AVOID',
                        label: `Result Risk / Avoid (${data.bucketCounts?.resultRiskAvoid ?? 0})`,
                        activeCls: 'bg-rose-700 text-white border-rose-700',
                      },
                    ] as const
                  ).map((b) => (
                    <button
                      key={b.key}
                      type="button"
                      onClick={() => setBucketFilter(b.key)}
                      className={`px-2.5 py-1 text-xs rounded border font-medium transition-colors ${
                        bucketFilter === b.key
                          ? `${b.activeCls} font-semibold`
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] font-mono text-slate-500">
                  ≤5d Imminent Results: Entry Restricted · Consensus Estimates: UNAVAILABLE
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    aria-label="Priority Tier Filter"
                    value={priorityFilter}
                    onChange={(e) => setPriorityFilter(e.target.value)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-700"
                  >
                    <option value="UPCOMING_3M">Upcoming Within 3 Months (All)</option>
                    <option value="WITHIN_1M">Priority 1 · Within 1 Month (0–30d)</option>
                    <option value="WITHIN_2M">Priority 2 · Within 2 Months (31–60d)</option>
                    <option value="WITHIN_3M">Priority 3 · Within 3 Months (61–90d)</option>
                    <option value="ALL">All Mainboard Stocks</option>
                  </select>

                  <select
                    aria-label="Rejection Gate Filter"
                    value={gateFilter}
                    onChange={(e) => setGateFilter(e.target.value)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-700"
                  >
                    <option value="ALL">All Gate Verdicts</option>
                    <option value="OBSERVATION">PASS · Observation Ready</option>
                    <option value="PENDING_VERIFICATION">PENDING · Need 3M Profit/EPS</option>
                    <option value="REJECTED">REJECTED (Negative Result / Deals)</option>
                  </select>

                  <select
                    aria-label="Result Date Status Filter"
                    value={dateStatusFilter}
                    onChange={(e) => setDateStatusFilter(e.target.value as 'ALL' | ResultDateStatus)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-700"
                  >
                    <option value="ALL">All Date Provenance</option>
                    <option value="OFFICIAL">Official BSE/NSE Only</option>
                    <option value="ESTIMATED">Estimated (Yahoo) Only</option>
                    <option value="UNAVAILABLE">Date Unavailable Only</option>
                  </select>

                  <select
                    aria-label="Sort Catalyst Stocks"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as PreResultSortBy)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-700"
                  >
                    <option value="OPPORTUNITY_SCORE">Sort: Opportunity Score</option>
                    <option value="DAYS_TO_RESULT">Sort: Earliest Result Date</option>
                    <option value="RR_RATIO">Sort: Highest R:R Ratio</option>
                    <option value="RVOL">Sort: Highest RVOL</option>
                  </select>

                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={onlyWithDeals}
                      onChange={(e) => setOnlyWithDeals(e.target.checked)}
                      className="rounded border-slate-300 text-blue-700"
                    />
                    Only 30D Bulk/Block Deals
                  </label>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search symbol / sector..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md w-52 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading catalyst gate...</div>
            ) : (
              <>
                {/* Desktop Table View */}
                <div className="hidden md:block max-h-[65vh] overflow-auto">
                  <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                      <th className="py-2 px-3">Symbol &amp; Bucket</th>
                      <th className="py-2 px-2">Date &amp; Source</th>
                      <th className="py-2 px-2">Opp vs Conf</th>
                      <th className="py-2 px-2">4Q Trend &amp; Gate</th>
                      <th className="py-2 px-2">Trade Plan (E / SL / R:R)</th>
                      <th className="py-2 px-2 text-right">30D Deals</th>
                      <th className="py-2 px-2">Deliv / RVOL</th>
                      <th className="py-2 px-3 text-right">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.rows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-500">
                          No stocks match this Bucket, Priority &amp; Gate filter.
                        </td>
                      </tr>
                    ) : (
                      data.rows.map((p) => {
                        const confCls =
                          p.dataConfidenceLabel === 'HIGH'
                            ? 'text-emerald-700'
                            : p.dataConfidenceLabel === 'MODERATE'
                              ? 'text-amber-700'
                              : 'text-rose-700';

                        return (
                        <tr key={p.symbol} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-2 px-3 align-top">
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectSymbol(
                                    p.symbol,
                                    p.tradePlan && !p.tradePlan.newEntryRestricted && p.tradePlan.rrValid
                                      ? {
                                          symbol: p.symbol,
                                          sourceLabel: 'Pre-Result 3M Gate',
                                          levels: fromPreResultTradePlan(p.tradePlan),
                                        }
                                      : undefined
                                  )
                                }
                                className="font-mono font-semibold text-blue-700 hover:underline text-left"
                              >
                                {p.symbol}
                              </button>
                              {getCapShortLabel(p.marketCapCategory) && (
                                <span
                                  title={formatMarketCapCr(p.marketCapCr)}
                                  className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                    p.marketCapCategory
                                  )}`}
                                >
                                  {getCapShortLabel(p.marketCapCategory)}
                                </span>
                              )}
                              {p.ema21Cross44Bullish ? (
                                <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                                  21×44
                                </span>
                              ) : p.ema21AboveEma44 ? (
                                <span className="px-1 py-0.5 text-[9px] font-mono bg-emerald-50/60 text-emerald-700 border border-emerald-200 rounded">
                                  21&gt;44
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1">{renderSetupBucketBadge(p.setupBucket)}</div>
                            <div className="text-[10px] text-slate-500 truncate max-w-[150px] xl:max-w-[175px] mt-0.5">
                              {p.companyName || p.sector}
                            </div>
                          </td>
                          <td className="py-2 px-2 align-top">
                            <div>{renderPriorityLabel(p.resultPriority, p.daysToResult)}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] xl:text-[11px] font-mono text-slate-700">
                              <span>{p.nextResultDate || 'UNAVAILABLE'}</span>
                              {renderDateStatusBadge(p)}
                            </div>
                            {p.tradePlan?.newEntryRestricted && (
                              <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-mono font-semibold bg-rose-100 text-rose-800 border border-rose-300 rounded">
                                <AlertTriangle className="w-2.5 h-2.5" />
                                ≤5d GAP RISK
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2 align-top font-mono whitespace-nowrap">
                            <div className="font-semibold text-slate-900">
                              Opp: {p.opportunityScore ?? 0}/100
                            </div>
                            <div className={`text-[10px] font-semibold ${confCls}`}>
                              Conf: {p.dataConfidenceLabel ?? 'LOW'} ({p.dataConfidenceScore ?? 0}%)
                            </div>
                            {p.opportunityBreakdown?.degradedScoring && (
                              <div
                                title={p.opportunityBreakdown.missingEvidenceFlags.join(' · ')}
                                className="text-[9px] text-amber-700 mt-0.5"
                              >
                                Degraded ({p.opportunityBreakdown.missingEvidenceFlags.length} missing)
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2 align-top">
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`font-mono font-medium ${
                                  p.resultPolarity3M === 'POSITIVE'
                                    ? 'text-emerald-700'
                                    : p.resultPolarity3M === 'NEGATIVE'
                                      ? 'text-rose-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {p.resultPolarity3M}
                              </span>
                              {p.businessTrend && (
                                <span className="px-1 py-0.5 text-[9px] font-mono bg-slate-100 text-slate-700 border border-slate-200 rounded">
                                  {p.businessTrend.classification}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5">{renderGateVerdict(p.rejectionGate)}</div>
                            <div className="text-[10px] text-slate-500 max-w-[165px] xl:max-w-[205px] truncate" title={p.businessTrend?.summary || p.rejectionReasons[0] || p.result3MReason}>
                              {p.rejectionReasons[0] || p.businessTrend?.summary || p.result3MReason}
                            </div>
                          </td>
                          <td className="py-2 px-2 align-top font-mono whitespace-nowrap">
                            {p.tradePlan?.newEntryRestricted ? (
                              <div className="text-[10px] font-semibold text-rose-700 max-w-[135px] whitespace-normal leading-tight">
                                New entry restricted (≤5d event risk)
                              </div>
                            ) : p.tradePlan && p.tradePlan.entryZoneLow !== null && p.tradePlan.stopLoss !== null ? (
                              <>
                                <div className="text-slate-900">
                                  E: ₹{p.tradePlan.entryZoneLow.toFixed(1)}–{p.tradePlan.entryZoneHigh?.toFixed(1)}
                                </div>
                                <div className="text-[10px] text-slate-600">
                                  SL: ₹{p.tradePlan.stopLoss.toFixed(1)} ({p.tradePlan.stopDistancePct?.toFixed(1)}%)
                                </div>
                                <div className={`text-[10px] font-semibold ${p.tradePlan.rrValid ? 'text-emerald-700' : 'text-rose-700'}`}>
                                  T1 ₹{p.tradePlan.target1?.toFixed(1) ?? '—'} · R:R{' '}
                                  {p.tradePlan.rewardRiskRatio !== null ? `1:${p.tradePlan.rewardRiskRatio.toFixed(2)}` : '—'}
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-400">Plan unavailable</span>
                            )}
                          </td>
                          <td className="py-2 px-2 align-top text-right font-mono tabular-nums whitespace-nowrap">
                            {p.bulkBlock30D.totalDeals > 0 ? (
                              <>
                                <div
                                  className={`font-semibold ${
                                    p.bulkBlock30D.sentiment === 'POSITIVE'
                                      ? 'text-emerald-700'
                                      : p.bulkBlock30D.sentiment === 'NEGATIVE'
                                        ? 'text-rose-700'
                                        : 'text-slate-700'
                                  }`}
                                >
                                  {p.bulkBlock30D.netValueCr >= 0 ? '+' : '-'}₹
                                  {Math.abs(p.bulkBlock30D.netValueCr).toFixed(2)} Cr
                                </div>
                                <div className="text-[10px] text-slate-600">
                                  {p.bulkBlock30D.buyCount}B / {p.bulkBlock30D.sellCount}S
                                  {p.bulkBlock30D.buyPct !== undefined ? ` · ${p.bulkBlock30D.buyPct}%` : ''}
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-400">0 deals</span>
                            )}
                          </td>
                          <td className="py-2 px-2 align-top font-mono">
                            <div className="text-slate-800">
                              {p.deliveryCategory} ·{' '}
                              {p.rvol !== null ? `${p.rvol.toFixed(2)}x` : 'WAIT'}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {p.swingTier}
                              {p.uTurnStatus ? ` · ${p.uTurnStatus}` : ''}
                            </div>
                          </td>
                          <td className="py-2 px-3 align-top text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleInspectStockCatalysts(p.symbol, false)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition-colors"
                              >
                                <Newspaper className="w-3 h-3" />
                                Plan &amp; 4Q
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectSymbol(
                                    p.symbol,
                                    p.tradePlan && !p.tradePlan.newEntryRestricted && p.tradePlan.rrValid
                                      ? {
                                          symbol: p.symbol,
                                          sourceLabel: 'Pre-Result 3M Gate',
                                          levels: fromPreResultTradePlan(p.tradePlan),
                                        }
                                      : undefined
                                  )
                                }
                                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-700 hover:text-slate-900"
                              >
                                Detail
                                <ArrowUpRight className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards View */}
              <div className="md:hidden divide-y divide-slate-100">
                {data.rows.length === 0 ? (
                  <div className="py-10 px-4 text-center text-xs text-slate-500">
                    No stocks match this Bucket, Priority &amp; Gate filter.
                  </div>
                ) : (
                  data.rows.map((p) => (
                    <div key={`m-${p.symbol}`} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onSelectSymbol(
                                  p.symbol,
                                  p.tradePlan && !p.tradePlan.newEntryRestricted && p.tradePlan.rrValid
                                    ? {
                                        symbol: p.symbol,
                                        sourceLabel: 'Pre-Result 3M Gate',
                                        levels: fromPreResultTradePlan(p.tradePlan),
                                      }
                                    : undefined
                                )
                              }
                              className="font-mono text-sm font-bold text-blue-700 hover:underline min-h-[36px] flex items-center"
                            >
                              {p.symbol}
                            </button>
                            {renderSetupBucketBadge(p.setupBucket)}
                            {getCapShortLabel(p.marketCapCategory) && (
                              <span
                                title={formatMarketCapCr(p.marketCapCr)}
                                className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                  p.marketCapCategory
                                )}`}
                              >
                                {getCapShortLabel(p.marketCapCategory)}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[240px]">
                            {p.companyName || p.sector}
                          </div>
                        </div>
                        <div className="shrink-0 text-right font-mono">
                          <div className="text-xs font-bold text-slate-900">Opp {p.opportunityScore ?? 0}/100</div>
                          <div className="text-[10px] font-semibold text-slate-600">
                            {p.dataConfidenceLabel ?? 'LOW'} ({p.dataConfidenceScore ?? 0}%)
                          </div>
                        </div>
                      </div>

                      {p.tradePlan?.newEntryRestricted && (
                        <div className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 rounded text-[11px] font-semibold text-rose-800 flex items-center gap-1.5">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                          <span>{p.tradePlan.eventGapWarning || 'Results within 5d — New entry restricted.'}</span>
                        </div>
                      )}

                      <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div>{renderPriorityLabel(p.resultPriority, p.daysToResult)}</div>
                          <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
                            <span>{p.nextResultDate || 'UNAVAILABLE'}</span>
                            {renderDateStatusBadge(p)}
                          </div>
                        </div>

                        <div className="pt-1 border-t border-slate-200/60 space-y-1">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-slate-500">4Q Trend / Polarity:</span>
                            <span className="font-semibold text-slate-800">
                              {p.businessTrend?.classification ?? '—'} · {p.resultPolarity3M}
                            </span>
                          </div>
                          <div>{renderGateVerdict(p.rejectionGate)}</div>
                        </div>

                        {p.tradePlan && !p.tradePlan.newEntryRestricted && p.tradePlan.rrValid && p.tradePlan.stopLoss !== null && (
                          <div className="pt-1 border-t border-slate-200/60 font-mono text-[11px] flex flex-wrap items-center justify-between gap-2">
                            <span className="text-slate-600">
                              E: ₹{p.tradePlan.entryZoneLow?.toFixed(1)}–{p.tradePlan.entryZoneHigh?.toFixed(1)} · SL ₹{p.tradePlan.stopLoss.toFixed(1)}
                            </span>
                            <span className={p.tradePlan.rrValid ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                              R:R {p.tradePlan.rewardRiskRatio !== null ? `1:${p.tradePlan.rewardRiskRatio.toFixed(2)}` : '—'}
                            </span>
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 font-mono text-[11px]">
                          <div>
                            <div className="text-slate-500">30D Bulk/Block</div>
                            {p.bulkBlock30D.totalDeals > 0 ? (
                              <div
                                className={`font-semibold ${
                                  p.bulkBlock30D.sentiment === 'POSITIVE'
                                    ? 'text-emerald-700'
                                    : p.bulkBlock30D.sentiment === 'NEGATIVE'
                                      ? 'text-rose-700'
                                      : 'text-slate-700'
                                }`}
                              >
                                {p.bulkBlock30D.netValueCr >= 0 ? '+' : '-'}₹
                                {Math.abs(p.bulkBlock30D.netValueCr).toFixed(2)} Cr
                              </div>
                            ) : (
                              <div className="text-slate-400">0 deals</div>
                            )}
                          </div>
                          <div>
                            <div className="text-slate-500">Deliv / RVOL</div>
                            <div className="font-semibold text-slate-800">
                              {p.deliveryCategory} · {p.rvol !== null ? `${p.rvol.toFixed(2)}x` : 'WAIT'}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleInspectStockCatalysts(p.symbol, false)}
                          className="flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md border border-blue-200 transition-colors"
                        >
                          <Newspaper className="w-3.5 h-3.5" />
                          Inspect Setup &amp; 4Q History
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onSelectSymbol(
                              p.symbol,
                              p.tradePlan && !p.tradePlan.newEntryRestricted && p.tradePlan.rrValid
                                ? {
                                    symbol: p.symbol,
                                    sourceLabel: 'Pre-Result 3M Gate',
                                    levels: fromPreResultTradePlan(p.tradePlan),
                                  }
                                : undefined
                            )
                          }
                          className="min-h-[42px] px-3.5 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md border border-slate-200 transition-colors inline-flex items-center justify-center gap-1 shrink-0"
                        >
                          Detail
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
            {data.rows.length < data.total && (
              <div className="flex justify-center border-t border-slate-100 p-4">
                <button
                  type="button"
                  onClick={() => void fetchScreener(data.rows.length)}
                  disabled={loadingMore || loading}
                  className="min-h-[40px] rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingMore ? 'Loading more stocks…' : `Load More (${data.rows.length} of ${data.total})`}
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {error && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Inline Catalyst Drawer / Detail Card for Inspected Stock */}
      {inspectingSymbol && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {inspectingSymbol} — Live 7-Day News, Official Announcements/Orders &amp; 30D Deals
              </h3>
              <p className="text-xs text-slate-500">
                {inspectedProfile
                  ? `${inspectedProfile.companyName} · Expected Result: ${inspectedProfile.nextResultDate || 'Unscheduled'} · Gate: ${inspectedProfile.rejectionGate}`
                  : 'Fetching live RSS & BSE corporate filings...'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleInspectStockCatalysts(inspectingSymbol, true)}
                disabled={inspectLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
              >
                <RefreshCw className={`w-3 h-3 ${inspectLoading ? 'animate-spin' : ''}`} />
                Refresh Live
              </button>
              <button
                type="button"
                onClick={() => setInspectingSymbol(null)}
                className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1"
              >
                Close
              </button>
            </div>
          </div>

          {inspectLoading ? (
            <div className="py-6 text-center text-xs text-slate-500">
              Querying Google News (last 7 days), BSE Corporate Announcements &amp; NSE 30D Deals...
            </div>
          ) : inspectedProfile ? (
            <div className="space-y-4 text-xs">
              {/* Pre-Result Swing Setup + Score vs Data Confidence + 4Q Financial History */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Pre-Result Score & Trade Plan */}
                <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderSetupBucketBadge(inspectedProfile.setupBucket)}
                      {renderDateStatusBadge(inspectedProfile)}
                    </div>
                    <div className="font-mono text-[11px] font-semibold text-slate-800">
                      Opp: {inspectedProfile.opportunityScore ?? 0}/100 · Conf:{' '}
                      {inspectedProfile.dataConfidenceLabel ?? 'LOW'} ({inspectedProfile.dataConfidenceScore ?? 0}%)
                    </div>
                  </div>

                  {inspectedProfile.tradePlan?.newEntryRestricted && (
                    <div className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 rounded text-[11px] font-semibold text-rose-800 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {inspectedProfile.tradePlan.eventGapWarning ||
                          'Results within 5 calendar days — New entry restricted due to event-gap risk.'}
                      </span>
                    </div>
                  )}

                  {inspectedProfile.opportunityBreakdown && (
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 font-mono text-[10px]">
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">4Q Trend</div>
                        <div className="font-semibold text-slate-900">
                          {inspectedProfile.opportunityBreakdown.businessTrendScore}/25
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">Accum</div>
                        <div className="font-semibold text-slate-900">
                          {inspectedProfile.opportunityBreakdown.institutionalAccumulationScore}/25
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">Price/RS</div>
                        <div className="font-semibold text-slate-900">
                          {inspectedProfile.opportunityBreakdown.priceStructureRsScore}/25
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">Catalyst</div>
                        <div className="font-semibold text-slate-900">
                          {inspectedProfile.opportunityBreakdown.catalystDealScore}/15
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">Timing</div>
                        <div className="font-semibold text-slate-900">
                          {inspectedProfile.opportunityBreakdown.entryTimingDisciplineScore}/10
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded p-1.5">
                        <div className="text-slate-400">Penalty</div>
                        <div className="font-semibold text-rose-700">
                          -{inspectedProfile.opportunityBreakdown.penaltyPoints}
                        </div>
                      </div>
                    </div>
                  )}

                  {inspectedProfile.tradePlan && (
                    <div className="bg-white border border-slate-200 rounded p-2.5 font-mono text-[11px] space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-slate-600">
                          Entry:{' '}
                          <strong className="text-slate-900">
                            {inspectedProfile.tradePlan.entryZoneLow !== null
                              ? `₹${inspectedProfile.tradePlan.entryZoneLow.toFixed(1)}–₹${inspectedProfile.tradePlan.entryZoneHigh?.toFixed(1)}`
                              : 'UNAVAILABLE'}
                          </strong>
                        </span>
                        <span className="text-slate-600">
                          SL:{' '}
                          <strong className="text-rose-700">
                            {inspectedProfile.tradePlan.stopLoss !== null
                              ? `₹${inspectedProfile.tradePlan.stopLoss.toFixed(1)} (${inspectedProfile.tradePlan.stopDistancePct?.toFixed(1)}%)`
                              : 'UNAVAILABLE'}
                          </strong>
                        </span>
                        <span className="text-slate-600">
                          T1 / T2:{' '}
                          <strong className="text-emerald-700">
                            {inspectedProfile.tradePlan.target1 !== null
                              ? `₹${inspectedProfile.tradePlan.target1.toFixed(1)} / ₹${inspectedProfile.tradePlan.target2?.toFixed(1)}`
                              : 'UNAVAILABLE'}
                          </strong>
                        </span>
                        <span
                          className={`font-semibold ${
                            inspectedProfile.tradePlan.rrValid ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          R:R{' '}
                          {inspectedProfile.tradePlan.rewardRiskRatio !== null
                            ? `1:${inspectedProfile.tradePlan.rewardRiskRatio.toFixed(2)}`
                            : '—'}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {inspectedProfile.tradePlan.calculationBasis}
                      </div>
                    </div>
                  )}

                  {inspectedProfile.opportunityBreakdown?.degradedScoring && (
                    <div className="px-2.5 py-1.5 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900">
                      <strong>Degraded Scoring:</strong> Missing evidence ({inspectedProfile.opportunityBreakdown.missingEvidenceFlags.join(', ')}). Missing data scores 0 and is never treated as positive.
                    </div>
                  )}
                </div>

                {/* 4-Quarter Financial History & Trend */}
                <div className="border border-slate-200 rounded-md p-3.5 bg-white space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900">
                      4Q Business Trend:{' '}
                      <span className="font-mono text-blue-700">
                        {inspectedProfile.businessTrend?.classification ?? 'INSUFFICIENT_QUARTERS'}
                      </span>
                    </div>
                    <span className="px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 text-slate-600 border border-slate-200 rounded">
                      Consensus Estimates: UNAVAILABLE
                    </span>
                  </div>
                  {inspectedProfile.businessTrend?.summary && (
                    <div className="text-[11px] text-slate-600">{inspectedProfile.businessTrend.summary}</div>
                  )}
                  {inspectedProfile.quarterlyHistory && inspectedProfile.quarterlyHistory.length > 0 ? (
                    <div className="overflow-x-auto border border-slate-200 rounded max-h-44 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-[11px] font-mono">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="py-1 px-2">Quarter</th>
                            <th className="py-1 px-2 text-right">Sales Cr</th>
                            <th className="py-1 px-2 text-right">Op Prof</th>
                            <th className="py-1 px-2 text-right">OPM%</th>
                            <th className="py-1 px-2 text-right">Net Prof</th>
                            <th className="py-1 px-2 text-right">EPS</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {[...inspectedProfile.quarterlyHistory].reverse().slice(0, 8).map((q) => (
                            <tr key={q.period}>
                              <td className="py-1 px-2 text-slate-700 whitespace-nowrap">{q.label || q.period}</td>
                              <td className="py-1 px-2 text-right">{q.salesCr !== null ? q.salesCr.toFixed(1) : '—'}</td>
                              <td className="py-1 px-2 text-right">{q.operatingProfitCr !== null ? q.operatingProfitCr.toFixed(1) : '—'}</td>
                              <td className="py-1 px-2 text-right">{q.opmPct !== null ? `${q.opmPct.toFixed(1)}%` : '—'}</td>
                              <td className="py-1 px-2 text-right">{q.netProfitCr !== null ? q.netProfitCr.toFixed(1) : '—'}</td>
                              <td className="py-1 px-2 text-right">{q.eps !== null ? q.eps.toFixed(2) : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-500">
                      Quarterly history unavailable in local Screener cache for {inspectedProfile.symbol}. No quarterly numbers fabricated.
                    </div>
                  )}
                </div>
              </div>

              {/* Open 30D Bulk & Block Sentiment Breakdown */}
              <div
                className={`border rounded-md p-3.5 space-y-2 ${
                  inspectedProfile.bulkBlock30D.sentiment === 'POSITIVE'
                    ? 'bg-emerald-50/40 border-emerald-200'
                    : inspectedProfile.bulkBlock30D.sentiment === 'NEGATIVE'
                      ? 'bg-rose-50/40 border-rose-200'
                      : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900">
                    30D Bulk &amp; Block Deal Sentiment:{' '}
                    <span
                      className={
                        inspectedProfile.bulkBlock30D.sentiment === 'POSITIVE'
                          ? 'text-emerald-700'
                          : inspectedProfile.bulkBlock30D.sentiment === 'NEGATIVE'
                            ? 'text-rose-700'
                            : 'text-slate-700'
                      }
                    >
                      {inspectedProfile.bulkBlock30D.sentimentLabel || inspectedProfile.bulkBlock30D.sentiment}
                    </span>
                  </div>
                  <div className="font-mono text-[11px]">
                    Net:{' '}
                    <strong>
                      {inspectedProfile.bulkBlock30D.netValueCr >= 0 ? '+' : '-'}₹
                      {Math.abs(inspectedProfile.bulkBlock30D.netValueCr).toFixed(2)} Cr
                    </strong>{' '}
                    · Buy ₹{inspectedProfile.bulkBlock30D.buyValueCr.toFixed(2)}Cr ({inspectedProfile.bulkBlock30D.buyCount}) /
                    Sell ₹{inspectedProfile.bulkBlock30D.sellValueCr.toFixed(2)}Cr ({inspectedProfile.bulkBlock30D.sellCount})
                  </div>
                </div>

                {inspectedProfile.bulkBlock30D.totalDeals > 0 &&
                  inspectedProfile.bulkBlock30D.buyPct !== undefined && (
                    <div className="space-y-1">
                      <div className="h-2 w-full rounded-full overflow-hidden bg-slate-200 flex">
                        <div
                          className="bg-emerald-500 h-full"
                          style={{ width: `${inspectedProfile.bulkBlock30D.buyPct}%` }}
                        />
                        <div
                          className="bg-rose-500 h-full"
                          style={{ width: `${100 - inspectedProfile.bulkBlock30D.buyPct}%` }}
                        />
                      </div>
                      <div className="flex justify-between font-mono text-[10px] text-slate-600">
                        <span className="text-emerald-700">Buy Share {inspectedProfile.bulkBlock30D.buyPct}%</span>
                        <span className="text-rose-700">
                          Sell Share {(100 - inspectedProfile.bulkBlock30D.buyPct).toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  )}

                {inspectedProfile.bulkBlock30D.sentimentReason && (
                  <div className="text-[11px] text-slate-700">
                    {inspectedProfile.bulkBlock30D.sentimentReason}
                  </div>
                )}

                {((inspectedProfile.bulkBlock30D.topBuyClients &&
                  inspectedProfile.bulkBlock30D.topBuyClients.length > 0) ||
                  (inspectedProfile.bulkBlock30D.topSellClients &&
                    inspectedProfile.bulkBlock30D.topSellClients.length > 0)) && (
                  <div className="flex flex-wrap gap-3 text-[11px]">
                    {inspectedProfile.bulkBlock30D.topBuyClients &&
                      inspectedProfile.bulkBlock30D.topBuyClients.length > 0 && (
                        <div>
                          <span className="font-semibold text-emerald-800">Top Buyers:</span>{' '}
                          <span className="text-slate-700">
                            {inspectedProfile.bulkBlock30D.topBuyClients.join(', ')}
                          </span>
                        </div>
                      )}
                    {inspectedProfile.bulkBlock30D.topSellClients &&
                      inspectedProfile.bulkBlock30D.topSellClients.length > 0 && (
                        <div>
                          <span className="font-semibold text-rose-800">Top Sellers:</span>{' '}
                          <span className="text-slate-700">
                            {inspectedProfile.bulkBlock30D.topSellClients.join(', ')}
                          </span>
                        </div>
                      )}
                  </div>
                )}

                {inspectedProfile.bulkBlock30D.deals.length > 0 && (
                  <div className="mt-2 bg-white border border-slate-200 rounded overflow-x-auto max-h-56 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-1.5 px-2.5">Date</th>
                          <th className="py-1.5 px-2.5">Type</th>
                          <th className="py-1.5 px-2.5">Client</th>
                          <th className="py-1.5 px-2.5">Side</th>
                          <th className="py-1.5 px-2.5 text-right">Qty</th>
                          <th className="py-1.5 px-2.5 text-right">Price</th>
                          <th className="py-1.5 px-2.5 text-right">Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspectedProfile.bulkBlock30D.deals.slice(0, 15).map((d, idx) => {
                          const isBuy = d.buySell === 'BUY';
                          const isSell = d.buySell === 'SELL';
                          const valLabel =
                            Math.abs(d.valueCr) > 0 && Math.abs(d.valueCr) < 0.01
                              ? `₹${(Math.abs(d.valueCr) * 100).toFixed(2)} L`
                              : `₹${Math.abs(d.valueCr).toFixed(2)} Cr`;
                          return (
                            <tr key={`${d.date}-${d.dealType}-${d.clientName}-${idx}`}>
                              <td className="py-1.5 px-2.5 font-mono text-slate-600 whitespace-nowrap">{d.date}</td>
                              <td className="py-1.5 px-2.5 font-mono text-slate-700">{d.dealType}</td>
                              <td className="py-1.5 px-2.5 text-slate-900 max-w-[220px] truncate" title={d.clientName}>{d.clientName}</td>
                              <td className={`py-1.5 px-2.5 font-mono font-semibold ${isBuy ? 'text-emerald-700' : isSell ? 'text-rose-700' : 'text-amber-700'}`}>{d.buySell}</td>
                              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{d.quantity.toLocaleString()}</td>
                              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">₹{d.tradePrice.toFixed(2)}</td>
                              <td className={`py-1.5 px-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${isBuy ? 'text-emerald-700' : isSell ? 'text-rose-700' : 'text-amber-700'}`}>
                                {isBuy ? '+' : isSell ? '-' : ''}{valLabel}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Filter Bar for 7D News & Corporate Filings */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={drawerQ}
                      onChange={(e) => setDrawerQ(e.target.value)}
                      placeholder="Filter 7D headlines or filings..."
                      className="pl-7 pr-2.5 py-1 bg-white border border-slate-200 rounded text-xs w-52 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                  <select
                    aria-label="Drawer News Sentiment Filter"
                    value={drawerSentiment}
                    onChange={(e) => setDrawerSentiment(e.target.value as typeof drawerSentiment)}
                    className="px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-700"
                  >
                    <option value="ALL">All Sentiments</option>
                    <option value="POSITIVE">Positive</option>
                    <option value="NEGATIVE">Negative</option>
                    <option value="NEUTRAL">Neutral</option>
                  </select>
                  <select
                    aria-label="Drawer Event Type Filter"
                    value={drawerType}
                    onChange={(e) => setDrawerType(e.target.value as typeof drawerType)}
                    className="px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-700"
                  >
                    <option value="ALL">All News &amp; Filings</option>
                    <option value="NEWS_7D">7D News Only</option>
                    <option value="ORDER_WIN">Order Wins</option>
                    <option value="RESULTS_BOARD_MEETING">Results / Board Meeting</option>
                    <option value="EXPANSION_FUNDRAISE">Expansion / Fundraise</option>
                    <option value="CORPORATE_ACTION">Corporate Actions</option>
                  </select>
                </div>

                <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500">
                  <span>
                    News {filteredDrawerNews.length}/{inspectedProfile.news7D.length} · Filings{' '}
                    {filteredDrawerAnnouncements.length}/{inspectedProfile.announcements.length}
                  </span>
                  {(drawerQ || drawerSentiment !== 'ALL' || drawerType !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerQ('');
                        setDrawerSentiment('ALL');
                        setDrawerType('ALL');
                      }}
                      className="px-2 py-0.5 text-[11px] font-sans font-medium text-blue-700 bg-white border border-blue-200 rounded hover:bg-blue-50"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* 7D News */}
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-800">
                    Last 7 Days News ({filteredDrawerNews.length})
                  </div>
                  {filteredDrawerNews.length === 0 ? (
                    <div className="text-slate-500">No matching news headlines within last 7 days.</div>
                  ) : (
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-72 overflow-y-auto">
                      {filteredDrawerNews.map((n, idx) => (
                        <li key={idx} className="p-2.5 hover:bg-slate-50">
                          {safeExternalHttpsUrl(n.url) ? (
                            <a href={safeExternalHttpsUrl(n.url) ?? undefined} target="_blank" rel="noopener noreferrer"
                              className="font-medium text-slate-900 hover:text-blue-700 inline-flex items-start gap-1">
                              <span>{n.title}</span><ExternalLink className="w-3 h-3 shrink-0 mt-0.5 text-slate-400" />
                            </a>
                          ) : <span className="font-medium text-slate-900">{n.title}</span>}
                          <div className="mt-1 flex items-center gap-2 text-[11px] font-mono text-slate-500">
                            <span>{n.source || 'News'}</span>
                            <span>·</span>
                            <span>{n.ageDays}d ago</span>
                            <span>·</span>
                            <span
                              className={
                                n.sentiment === 'POSITIVE'
                                  ? 'text-emerald-700 font-semibold'
                                  : n.sentiment === 'NEGATIVE'
                                    ? 'text-rose-700 font-semibold'
                                    : 'text-slate-500'
                              }
                            >
                              {n.sentiment}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Official Announcements / Order Wins */}
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-800">
                    BSE Corporate Announcements &amp; Order Wins ({filteredDrawerAnnouncements.length})
                  </div>
                  {filteredDrawerAnnouncements.length === 0 ? (
                    <div className="text-slate-500">No matching BSE corporate filings cached in 45D window.</div>
                  ) : (
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-72 overflow-y-auto">
                      {filteredDrawerAnnouncements.map((a, idx) => (
                        <li key={idx} className="p-2.5">
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                            <span
                              className={
                                a.category === 'ORDER_WIN'
                                  ? 'font-semibold text-emerald-700'
                                  : a.category === 'RESULTS_BOARD_MEETING'
                                    ? 'font-semibold text-blue-700'
                                    : 'text-slate-600'
                              }
                            >
                              {a.category}
                            </span>
                            <span className="text-slate-500">{a.date}</span>
                          </div>
                          <div className="mt-0.5 text-slate-900 font-medium">{a.subject}</div>
                          {safeExternalHttpsUrl(a.attachmentUrl) && (
                            <a href={safeExternalHttpsUrl(a.attachmentUrl) ?? undefined} target="_blank" rel="noopener noreferrer"
                              className="mt-1 inline-flex items-center gap-1 text-[11px] text-blue-700 hover:underline"
                            >
                              Filing PDF
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
