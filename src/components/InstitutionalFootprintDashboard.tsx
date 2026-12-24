import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  Filter,
  Info,
  Layers,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Wallet,
} from 'lucide-react';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { authFetch } from '../utils/authClient';
import { canStartFundamentalRefresh } from '../utils/fundamentalRefreshNotice';
import { executePaperBuy } from '../utils/paperTradeClient';
import {
  fromInstitutionalFootprintRecord,
  type ChartTradePlanOverride,
} from '../utils/bhavcopyChartData';
import type { StockDetailData } from '../types/trading';
import { BhavcopyCandlestickChart } from './BhavcopyCandlestickChart';
import type {
  InstitutionalFootprintScanResponse,
  ActionableFootprintBucket,
} from '../types/institutionalFootprint';

interface InstitutionalFootprintDashboardProps {
  onSelectSymbol?: (symbol: string, planOverride?: ChartTradePlanOverride) => void;
  externalReloadSeq?: number;
}

export function InstitutionalFootprintDashboard({
  onSelectSymbol,
  externalReloadSeq = 0,
}: InstitutionalFootprintDashboardProps) {
  const [data, setData] = useState<InstitutionalFootprintScanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'SELECTED' | ActionableFootprintBucket | 'ALL'>('SELECTED');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);

  // Configurable liquidity controls
  const [minTurnover20DCr, setMinTurnover20DCr] = useState<number>(10);
  const [minTurnover60DCr, setMinTurnover60DCr] = useState<number>(5);
  const [appliedMin20, setAppliedMin20] = useState<number>(10);
  const [appliedMin60, setAppliedMin60] = useState<number>(5);
  const [showSettings, setShowSettings] = useState(false);
  const [fundamentalsRefreshing, setFundamentalsRefreshing] = useState(false);
  const [fundamentalsRefreshMessage, setFundamentalsRefreshMessage] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [paperBuyingSymbol, setPaperBuyingSymbol] = useState<string | null>(null);
  const [inlineChartSymbol, setInlineChartSymbol] = useState<string | null>(null);
  const [inlineHistoryBySymbol, setInlineHistoryBySymbol] = useState<
    Record<string, StockDetailData['history']>
  >({});
  const [inlineChartLoadingSymbol, setInlineChartLoadingSymbol] = useState<string | null>(null);
  const [inlineChartError, setInlineChartError] = useState<string | null>(null);
  const inlineChartRequestRef = useRef(0);

  const toggleInlineChart = async (symbol: string) => {
    const sym = symbol.trim().toUpperCase();
    const requestId = ++inlineChartRequestRef.current;
    if (inlineChartSymbol === sym) {
      setInlineChartSymbol(null);
      setInlineChartLoadingSymbol(null);
      setInlineChartError(null);
      return;
    }
    setInlineChartSymbol(sym);
    setInlineChartError(null);
    setInlineChartLoadingSymbol(null);
    if (inlineHistoryBySymbol[sym]) return;
    setInlineChartLoadingSymbol(sym);
    try {
      const res = await fetch(`/api/stock/${encodeURIComponent(sym)}`);
      const detail = await parseJsonResponseSafe<StockDetailData>(res);
      setInlineHistoryBySymbol((prev) => ({
        ...prev,
        [sym]: Array.isArray(detail.history) ? detail.history : [],
      }));
    } catch (err) {
      if (requestId === inlineChartRequestRef.current) {
        setInlineChartError((err as Error).message || `Failed to load OHLC history for ${sym}`);
      }
    } finally {
      if (requestId === inlineChartRequestRef.current) {
        setInlineChartLoadingSymbol((prev) => (prev === sym ? null : prev));
      }
    }
  };

  const fetchScan = async (force = false, min20 = minTurnover20DCr, min60 = minTurnover60DCr) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams();
      if (force) query.set('refresh', '1');
      query.set('min20', String(min20));
      query.set('min60', String(min60));
      const res = await authFetch(`/api/institutional-footprint/scan?${query.toString()}`);
      const json = await parseJsonResponseSafe<InstitutionalFootprintScanResponse>(res);
      setData(json);
      setAppliedMin20(min20);
      setAppliedMin60(min60);
    } catch (err) {
      setError((err as Error).message || 'Failed to load institutional footprint scan.');
    } finally {
      setLoading(false);
    }
  };

  const refreshSelectedFundamentals = async () => {
    setFundamentalsRefreshing(true);
    setFundamentalsRefreshMessage(null);
    setError(null);
    try {
      const res = await authFetch('/api/institutional-footprint/refresh-fundamentals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ min20: minTurnover20DCr, min60: minTurnover60DCr }),
      });
      const json = await parseJsonResponseSafe<{
        scan: InstitutionalFootprintScanResponse;
        refreshResults: Array<{ symbol: string; status: string; reportingPeriod: string; fromCache: boolean; error: string | null; skippedReason?: string }>;
        requestedSymbols: number;
        refreshedSymbols: number;
        note: string;
      }>(res);
      setData(json.scan);
      const summary = json.refreshResults.length
        ? json.refreshResults.map((item) => {
            const details = [
              item.reportingPeriod,
              item.status === 'SKIPPED' ? item.skippedReason : '',
              item.error ? `Error: ${item.error}` : '',
              item.status === 'SECONDARY_ONLY' ? 'Secondary-source data only; not officially verified' : '',
              item.status !== 'SKIPPED' ? (item.fromCache ? 'cached result' : 'provider checked') : '',
            ].filter(Boolean);
            return `${item.symbol}: ${item.status}${details.length ? ` · ${details.join(' · ')}` : ''}`;
          }).join(' | ')
        : json.requestedSymbols === 0
          ? 'No technically qualified T1/T2 candidates were available to refresh.'
          : 'No refresh results were returned for the requested candidates.';
      setFundamentalsRefreshMessage(summary);
    } catch (err) {
      setError((err as Error).message || 'Failed to refresh selected fundamentals.');
    } finally {
      setFundamentalsRefreshing(false);
    }
  };

  const initialScanRef = useRef<number | null>(null);
  useEffect(() => {
    const forceRefresh = initialScanRef.current !== null || externalReloadSeq > 0;
    initialScanRef.current = externalReloadSeq;
    void fetchScan(forceRefresh, minTurnover20DCr, minTurnover60DCr);
  }, [externalReloadSeq]);

  const handlePaperBuyRecord = async (rec: (NonNullable<typeof data>['selectedFinalCandidates'])[number]) => {
    if (paperBuyingSymbol) return;
    setPaperBuyingSymbol(rec.symbol);
    setActionNotice(null);
    try {
      const json = await executePaperBuy({
        symbol: rec.symbol,
        quantity: rec.positionQuantity,
        entryPrice: rec.recommendedEntryZone.high,
        stopLoss: rec.stopLoss,
        targetPrice: rec.target1,
        strategyTag: 'Footprint Engine',
        notes: `Institutional Footprint BUY (${rec.actionableBucket})`,
        preferLive: true,
      });
      setActionNotice(
        `Paper BUY locked in portfolio: ${json.trade.symbol} x ${json.trade.quantity} @ ₹${json.trade.entryPrice.toFixed(2)}`
      );
    } catch (err) {
      setActionNotice(`Paper BUY error: ${(err as Error).message}`);
    } finally {
      setPaperBuyingSymbol(null);
    }
  };

  const baseRecords =
    activeTab === 'SELECTED'
      ? (data?.selectedFinalCandidates || [])
      : (data?.records || []);

  const filteredRecords = baseRecords.filter((rec) => {
    if (activeTab !== 'SELECTED' && activeTab !== 'ALL' && rec.actionableBucket !== activeTab) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toUpperCase();
      const matchSymbol = rec.symbol.includes(q);
      const matchName = rec.companyName.toUpperCase().includes(q);
      if (!matchSymbol && !matchName) return false;
    }
    const t20 = rec.liquidity.medianTurnover20DCr.value ?? 0;
    const t60 = rec.liquidity.medianTurnover60DCr.value ?? 0;
    if (t20 < minTurnover20DCr || t60 < minTurnover60DCr) {
      return false;
    }
    return true;
  });

  const selectedCount = data?.selectedFinalCandidates?.length ?? 0;
  const totalCapitalSnapshot = data?.totalCapitalInr ?? 100000;
  const allocatedCapitalInr =
    typeof data?.allocatedCapitalInr === 'number' && Number.isFinite(data.allocatedCapitalInr)
      ? data.allocatedCapitalInr
      : (data?.selectedFinalCandidates ?? []).reduce(
          (sum, rec) => sum + (Number.isFinite(rec.estimatedCapitalRequired) ? rec.estimatedCapitalRequired : 0),
          0
        );
  const cashRemainingInr =
    typeof data?.cashRemainingInr === 'number' && Number.isFinite(data.cashRemainingInr)
      ? data.cashRemainingInr
      : Math.max(0, totalCapitalSnapshot - allocatedCapitalInr);
  const isFilterPreviewDirty = minTurnover20DCr !== appliedMin20 || minTurnover60DCr !== appliedMin60;
  const earlyCount = data?.earlyAccumulationCount ?? 0;
  const swingCount = data?.confirmedSwingCount ?? 0;
  const trapCount = data?.distributionTrapCount ?? 0;
  const isStayInCash = selectedCount === 0;

  return (
    <div className="space-y-6">
      {/* Top Banner Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 bg-blue-50 text-blue-700 rounded-lg">
              <Layers className="w-5 h-5" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Institutional Footprint Swing Engine
            </h1>
            <span className="px-2 py-0.5 text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-full">
              Capital: ₹1,00,000 · Max 4 Pos
            </span>
          </div>
          <p className="text-xs text-slate-600 mt-1 max-w-2xl">
            100-Point EOD scoring system, hard risk vetoes (R:&ge;1:2), position sizing, and automated cash preservation. Final allocations are proposed; Paper BUY rechecks actual open portfolio capital and position slots.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors"
          >
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <span>Liquidity Controls ({minTurnover20DCr}Cr / {minTurnover60DCr}Cr)</span>
          </button>
          <button
            type="button"
            onClick={() => void fetchScan(true, minTurnover20DCr, minTurnover60DCr)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg shadow-xs transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Run Fresh Scan</span>
          </button>
          <button
            type="button"
            onClick={() => void refreshSelectedFundamentals()}
            disabled={!canStartFundamentalRefresh(loading, fundamentalsRefreshing)}
            title="Refresh fundamentals for up to four technically qualified T1/T2 candidates"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 disabled:opacity-50 rounded-lg transition-colors"
          >
            <Database className={`w-3.5 h-3.5 ${fundamentalsRefreshing ? 'animate-pulse' : ''}`} />
            <span>{fundamentalsRefreshing ? 'Refreshing...' : 'Refresh Fundamentals'}</span>
          </button>
        </div>
      </div>

      {actionNotice && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-mono text-emerald-900 flex items-center justify-between gap-2">
          <span>{actionNotice}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-emerald-700 hover:text-emerald-900 font-bold"
          >
            &times;
          </button>
        </div>
      )}

      {/* Cash Status / Selection Banner */}
      <div className={`p-5 rounded-xl border flex items-center justify-between gap-4 ${
        isStayInCash
          ? 'bg-amber-50 border-amber-300 text-amber-900'
          : 'bg-emerald-50 border-emerald-300 text-emerald-900'
      }`}>
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-lg ${isStayInCash ? 'bg-amber-200 text-amber-800' : 'bg-emerald-200 text-emerald-800'}`}>
            {isStayInCash ? <AlertTriangle className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-sm font-bold tracking-tight">
                {data?.selectionStatusMessage || (isStayInCash ? 'NO QUALIFYING SETUP – STAY IN CASH' : `Selected ${selectedCount} swing setup(s)`)}
              </div>
              {isFilterPreviewDirty && (
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-300 rounded-full">
                  Previewing filter — re-run scan to refresh counts
                </span>
              )}
            </div>
            <div className="text-xs opacity-80 mt-0.5">
              {isStayInCash
                ? `Zero setups met the strict 100-pt score (>=65), R:R (>=1:2), and risk guardrail criteria for this session. Allocated: ₹0 · Cash Remaining: ₹${cashRemainingInr.toLocaleString('en-IN')}.`
                : `Active scan snapshot: Allocated ₹${allocatedCapitalInr.toLocaleString('en-IN')} across ${selectedCount} position(s) (max ₹25,000/slot) · Cash Remaining: ₹${cashRemainingInr.toLocaleString('en-IN')}.`}
            </div>
          </div>
        </div>
        <div className="hidden sm:flex items-center gap-3 font-mono text-xs">
          <div className="text-right">
            <div>As Of EOD: {data?.asOfDate || '—'}</div>
            <div className="opacity-75">Scan snapshot: ≥₹{appliedMin20}Cr / ≥₹{appliedMin60}Cr · Rejected: {data?.rejectedCount ?? 0}</div>
          </div>
        </div>
      </div>

      {/* Liquidity Controls Panel */}
      {showSettings && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs space-y-3">
          <div className="font-semibold text-slate-900 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Info className="w-4 h-4 text-blue-600" />
              <span>Configurable Liquidity Thresholds (Mainboard EQ Series Only)</span>
              {isFilterPreviewDirty && (
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-300 rounded-full">
                  Previewing filter — re-run scan to refresh counts
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void fetchScan(true, minTurnover20DCr, minTurnover60DCr)}
              className="px-2.5 py-1 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded transition-colors"
            >
              Apply &amp; Rescan
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-slate-600 mb-1 font-medium">
                20-Session Median Turnover (Default ≥ ₹10 Cr):
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="5"
                  max="50"
                  step="1"
                  value={minTurnover20DCr}
                  onChange={(e) => setMinTurnover20DCr(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="font-mono font-bold text-slate-900 w-16 text-right">
                  ₹{minTurnover20DCr} Cr
                </span>
              </div>
            </div>
            <div>
              <label className="block text-slate-600 mb-1 font-medium">
                60-Session Median Turnover (Default ≥ ₹5 Cr):
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="5"
                  max="30"
                  step="1"
                  value={minTurnover60DCr}
                  onChange={(e) => setMinTurnover60DCr(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="font-mono font-bold text-slate-900 w-16 text-right">
                  ₹{minTurnover60DCr} Cr
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Navigation Filter Tabs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setActiveTab('SELECTED')}
          className={`p-4 rounded-xl border text-left transition-all ${
            activeTab === 'SELECTED'
              ? 'bg-emerald-50/80 border-emerald-300 shadow-sm ring-1 ring-emerald-300'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-900 uppercase tracking-wider">
              Final Selected (0–4)
            </span>
            <span className="font-mono text-sm font-bold text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded">
              {selectedCount}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 mt-1">
            Qualifying swing candidates meeting all score &amp; risk rules.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('EARLY_ACCUMULATION')}
          className={`p-4 rounded-xl border text-left transition-all ${
            activeTab === 'EARLY_ACCUMULATION'
              ? 'bg-blue-50/80 border-blue-300 shadow-sm ring-1 ring-blue-300'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-blue-900 uppercase tracking-wider">
              Early Accumulation
            </span>
            <span className="font-mono text-sm font-bold text-blue-700 bg-blue-100/80 px-2 py-0.5 rounded">
              {earlyCount}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 mt-1">
            Delivery surge, higher lows, support absorption.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('CONFIRMED_SWING')}
          className={`p-4 rounded-xl border text-left transition-all ${
            activeTab === 'CONFIRMED_SWING'
              ? 'bg-emerald-50/80 border-emerald-300 shadow-sm ring-1 ring-emerald-300'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-900 uppercase tracking-wider">
              Confirmed Swing
            </span>
            <span className="font-mono text-sm font-bold text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded">
              {swingCount}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 mt-1">
            Resistance breakout, strong RVOL, retest confirmation.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('DISTRIBUTION_TRAP')}
          className={`p-4 rounded-xl border text-left transition-all ${
            activeTab === 'DISTRIBUTION_TRAP'
              ? 'bg-rose-50/80 border-rose-300 shadow-sm ring-1 ring-rose-300'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-rose-900 uppercase tracking-wider">
              Distribution / Trap
            </span>
            <span className="font-mono text-sm font-bold text-rose-700 bg-rose-100/80 px-2 py-0.5 rounded">
              {trapCount}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 mt-1">
            Failed breakouts, distribution days, high risk.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('ALL')}
          className={`p-4 rounded-xl border text-left transition-all ${
            activeTab === 'ALL'
              ? 'bg-slate-100 border-slate-300 shadow-sm ring-1 ring-slate-300'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              All Scanned
            </span>
            <span className="font-mono text-sm font-bold text-slate-700 bg-slate-200 px-2 py-0.5 rounded">
              {data?.totalAnalyzed ?? 0}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 mt-1">
            Complete scan universe records.
          </p>
        </button>
      </div>

      {Boolean(data?.tierDiagnostics?.length) && (
        <details className="bg-white border border-amber-200 rounded-xl p-4 shadow-xs">
          <summary className="cursor-pointer text-xs font-bold text-slate-900">
            T1/T2 Final-Gate Audit ({data?.tierDiagnostics?.length ?? 0} candidates) — why each stock passed or was rejected
          </summary>
          <div className="mt-3 space-y-2 max-h-96 overflow-y-auto">
            {data?.tierDiagnostics?.map((item) => (
              <div key={item.symbol} className="border-b border-slate-100 pb-2 last:border-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-slate-900">{item.symbol}</span>
                  <span className="text-slate-500">{item.swingTier === 'TIER_1_READY' ? 'T1 Ready' : 'T2 Accumulation'}</span>
                  {item.score !== null && <span className="font-mono text-slate-600">Score {item.score}/100</span>}
                  {item.riskRewardRatio !== null && <span className="font-mono text-slate-600">R:R 1:{item.riskRewardRatio.toFixed(2)}</span>}
                  {item.bucket && <span className="text-slate-500">{item.bucket}</span>}
                </div>
                <p className="mt-1 text-[11px] text-slate-600">{item.reasons.join(' · ')}</p>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Search & Status Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
        <div className="relative w-full sm:w-80">
          <input
            type="text"
            placeholder="Search symbol or company..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-3 pr-4 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500 font-mono">
          {data && (
            <>
              <span>As of EOD: {data.asOfDate}</span>
              <span>·</span>
              <span>Showing {filteredRecords.length} record(s)</span>
            </>
          )}
        </div>
      </div>

      {fundamentalsRefreshMessage && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-[11px] text-blue-900">
          <span className="font-semibold">Fundamentals refresh:</span> {fundamentalsRefreshMessage}
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 text-xs text-rose-800 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Loading state */}
      {loading && !data && (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-xs text-slate-500">
          <RefreshCw className="w-6 h-6 animate-spin mx-auto text-blue-600 mb-2" />
          Running 100-Point Institutional Footprint Scan &amp; Position Sizing...
        </div>
      )}

      {/* Records List / Table */}
      {!loading && filteredRecords.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-xs text-slate-500 space-y-2">
          <Wallet className="w-8 h-8 mx-auto text-slate-400" />
          <div className="font-semibold text-slate-800">No records match the current view and liquidity filter.</div>
          <div className="text-[11px] text-slate-500">
            {activeTab === 'SELECTED' ? 'Zero candidates met the qualifying criteria. Capital is preserved in cash.' : 'Try adjusting the liquidity sliders or selecting another bucket.'}
          </div>
        </div>
      )}

      {!loading && filteredRecords.length > 0 && (
        <div className="space-y-3">
          {filteredRecords.map((rec) => {
            const isExpanded = expandedSymbol === rec.symbol;
            const bucketTone =
              rec.actionableBucket === 'EARLY_ACCUMULATION'
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : rec.actionableBucket === 'CONFIRMED_SWING'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border-rose-200';

            return (
              <div
                key={rec.symbol}
                className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden transition-all hover:border-slate-300"
              >
                {/* Summary Row Header */}
                <div
                  onClick={() => setExpandedSymbol(isExpanded ? null : rec.symbol)}
                  className="p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 cursor-pointer select-none"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center shrink-0 font-mono font-bold text-xs text-slate-800">
                      {rec.symbol.slice(0, 3)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-sm text-slate-900">
                          {rec.symbol}
                        </span>
                        <span className="text-xs text-slate-500 truncate max-w-[200px]">
                          {rec.companyName}
                        </span>
                        <span className={`px-2 py-0.5 text-[10px] font-mono font-semibold border rounded-full ${bucketTone}`}>
                          {rec.actionableBucket.replace(/_/g, ' ')}
                        </span>
                        {rec.swingTier && rec.swingTier !== 'NONE' && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-semibold bg-violet-50 text-violet-700 border border-violet-200 rounded-full">
                            {rec.swingTier === 'TIER_1_READY' ? 'T1' : rec.swingTier === 'TIER_2_ACCUMULATION' ? 'T2' : 'T3'}
                          </span>
                        )}
                        <span className="px-2 py-0.5 text-[10px] font-mono bg-blue-50 text-blue-700 border border-blue-200 rounded">
                          Score: {rec.total100Score}/100
                        </span>
                        {activeTab === 'SELECTED' && (
                          <span className="px-2 py-0.5 text-[10px] font-mono bg-emerald-100 text-emerald-800 font-bold rounded">
                            Allocated Qty: {rec.positionQuantity} (~₹{rec.estimatedCapitalRequired.toLocaleString('en-IN')})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-[11px] font-mono text-slate-500">
                        <span>20D Med Turn: ₹{(rec.liquidity.medianTurnover20DCr.value ?? 0).toFixed(3)} Cr</span>
                        <span>·</span>
                        <span>R:R 1:{rec.riskRewardRatio.toFixed(2)}</span>
                        <span>·</span>
                        <span>Horizon: {rec.holdingHorizon}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0 justify-between lg:justify-end">
                    <div className="text-right font-mono">
                      <div className="text-[11px] text-slate-500">Entry / Stop / T1 / T2</div>
                      <div className="text-xs font-semibold text-slate-900">
                        ₹{rec.recommendedEntryZone.low.toFixed(1)}–{rec.recommendedEntryZone.high.toFixed(1)} / ₹{rec.stopLoss.toFixed(1)} / ₹{rec.target1.toFixed(1)} / ₹{rec.target2.toFixed(1)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      {onSelectSymbol && (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectSymbol(rec.symbol, {
                              symbol: rec.symbol,
                              sourceLabel: 'Institutional Footprint',
                              levels: fromInstitutionalFootprintRecord(rec),
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors"
                          title="Open full stock detail view with Entry / SL / Target 1 / Target 2 mapped on Candlestick chart"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Chart</span>
                        </button>
                      )}
                      {(() => {
                        const isActionableBucket =
                          rec.actionableBucket === 'EARLY_ACCUMULATION' ||
                          rec.actionableBucket === 'CONFIRMED_SWING';
                        const canPaperBuy =
                          !rec.vetoTriggered &&
                          isActionableBucket &&
                          rec.positionQuantity > 0;
                        const disabledReason = rec.vetoTriggered
                          ? `Blocked: ${rec.vetoReason || 'Hard risk veto triggered.'}`
                          : !isActionableBucket
                            ? `Blocked: ${rec.actionableBucket.replace(/_/g, ' ')} rows are not eligible for Paper BUY.`
                            : rec.positionQuantity <= 0
                              ? 'Blocked: position quantity is 0 under risk/₹25,000 slot caps.'
                              : 'Execute 1-click paper buy for this setup';
                        return (
                          <button
                            type="button"
                            onClick={() => void handlePaperBuyRecord(rec)}
                            disabled={!canPaperBuy || paperBuyingSymbol === rec.symbol}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed rounded-lg transition-colors"
                            title={disabledReason}
                          >
                            <ShoppingCart className="w-3 h-3" />
                            <span>{paperBuyingSymbol === rec.symbol ? 'Buying...' : 'Paper BUY'}</span>
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => setExpandedSymbol(isExpanded ? null : rec.symbol)}
                        aria-label={isExpanded ? `Collapse details for ${rec.symbol}` : `Expand details for ${rec.symbol}`}
                        className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                      >
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Expanded 100-Point Sub-Score Breakdown & Rationale */}
                {isExpanded && (
                  <div className="border-t border-slate-200 bg-slate-50/70 p-5 space-y-4 text-xs">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                      <div className="font-bold text-slate-900 flex items-center gap-1.5">
                        <Database className="w-4 h-4 text-blue-600" />
                        100-Point Scoring Breakdown &amp; Execution Plan ({rec.symbol})
                      </div>
                      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        <button
                          type="button"
                          onClick={() => void toggleInlineChart(rec.symbol)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors"
                        >
                          <span>
                            {inlineChartSymbol === rec.symbol
                              ? 'Hide Candlestick Chart'
                              : 'Inline Candlestick + Levels'}
                          </span>
                        </button>
                        {onSelectSymbol && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectSymbol(rec.symbol, {
                                symbol: rec.symbol,
                                sourceLabel: 'Institutional Footprint',
                                levels: fromInstitutionalFootprintRecord(rec),
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open Stock Detail View</span>
                          </button>
                        )}
                        <div className="text-[11px] font-mono text-slate-500">
                          Updated UTC: {rec.lastUpdatedUtc}
                        </div>
                      </div>
                    </div>

                    {inlineChartSymbol === rec.symbol && (
                      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold text-slate-900">
                            {rec.symbol} Daily Candlesticks · Entry, SL, Target 1 &amp; Target 2
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            EOD NSE Bhavcopy + EMA 20/21/44/50
                          </div>
                        </div>
                        {inlineChartLoadingSymbol === rec.symbol ? (
                          <div className="py-8 text-center text-xs text-slate-500">
                            Loading {rec.symbol} Bhavcopy OHLC history...
                          </div>
                        ) : inlineChartError ? (
                          <div className="p-3 bg-rose-50 border border-rose-200 rounded text-xs text-rose-700">
                            {inlineChartError}
                          </div>
                        ) : (
                          <BhavcopyCandlestickChart
                            symbol={rec.symbol}
                            history={inlineHistoryBySymbol[rec.symbol] ?? []}
                            levels={fromInstitutionalFootprintRecord(rec)}
                            height={320}
                          />
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Liquidity Engine</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.liquidity} / 15</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Price Structure</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.priceStructure} / 15</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Volume Confirmation</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.volumeConfirmation} / 15</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Delivery &amp; Accumulation</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.accumulation} / 15</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Big Player Footprint</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.bigPlayer} / 10</div>
                        <div className="text-[9px] text-blue-700 font-medium mt-0.5">T-1 EOD Verified</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Relative Strength</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.relativeStrength} / 10</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Breakout &amp; Retest</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.breakoutConfirmation} / 10</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="text-[10px] text-slate-500">Risk &amp; Fundamentals</div>
                        <div className="font-mono font-bold text-slate-900 text-sm">{rec.subScores.riskFundamentals} / 10</div>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                      <div className="font-bold text-slate-900">Delivery A/B Eligibility (Latest 5 NSE Sessions)</div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono">
                        <div className={rec.deliveryEligibility.passA ? "text-emerald-700" : "text-rose-700"}>
                          A · 5D Average ≥60%: {rec.deliveryEligibility.passA ? "PASS" : "FAIL"}
                        </div>
                        <div className={rec.deliveryEligibility.passB ? "text-emerald-700" : "text-rose-700"}>
                          B · Every Day ≥60%: {rec.deliveryEligibility.passB ? "PASS" : "FAIL"}
                        </div>
                        <div className="text-slate-700">
                          5D Average: {rec.deliveryEligibility.average5D === null ? "WAIT" : `${rec.deliveryEligibility.average5D.toFixed(2)}%`}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[10px] font-mono text-slate-600">
                        {rec.deliveryEligibility.latestFiveDeliveryPct.map((value, index) => (
                          <span key={index} className="rounded border border-slate-200 px-2 py-1">
                            Session {index + 1}: {value.toFixed(2)}%
                          </span>
                        ))}
                      </div>
                      <div className="text-[10px] text-slate-500">{rec.deliveryEligibility.reason}</div>
                    </div>

                    <div className="bg-white border border-blue-200 rounded-lg p-4 space-y-3">
                      <div className="flex items-center gap-2 font-bold text-slate-900">
                        <Database className="w-4 h-4 text-blue-600" />
                        Evidence &amp; Data Provenance
                      </div>
                      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                        <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                          <div className="font-semibold text-slate-800">Fundamentals</div>
                          <div className="text-[11px] text-slate-600">Coverage: <span className="font-mono font-semibold">{rec.riskFundamentals?.fundamentalCoverage?.value?.replace?.(/_/g, ' ') ?? 'NOT AVAILABLE'}</span></div>
                          <div className="text-[11px] text-slate-600">ROE: {rec.riskFundamentals?.roe?.value == null ? 'NOT AVAILABLE' : `${rec.riskFundamentals.roe.value}%`}</div>
                          <div className="text-[11px] text-slate-600">ROCE: {rec.riskFundamentals?.roce?.value == null ? 'NOT AVAILABLE' : `${rec.riskFundamentals.roce.value}%`}</div>
                          <div className="text-[11px] text-slate-600">Debt / Equity: {rec.riskFundamentals?.debtToEquity?.value == null ? 'NOT AVAILABLE' : rec.riskFundamentals.debtToEquity.value}</div>
                          <div className="text-[11px] text-slate-600">Interest Coverage: {rec.riskFundamentals?.interestCoverage?.value == null ? 'NOT AVAILABLE' : rec.riskFundamentals.interestCoverage.value}</div>
                          <div className="text-[11px] text-slate-600">Operating Cash Flow: {rec.riskFundamentals?.operatingCashFlowPositive?.value == null ? 'NOT AVAILABLE' : rec.riskFundamentals.operatingCashFlowPositive.value ? 'POSITIVE' : 'NEGATIVE'}</div>
                          <div className="text-[10px] text-slate-500">Reporting period: {rec.riskFundamentals?.reportingPeriod?.value || 'NOT AVAILABLE'}</div>
                          <div className="text-[10px] text-slate-500">Veto Triggered: {rec.riskFundamentals?.vetoTriggered?.value ? 'YES' : 'NO'} · Warnings: {rec.riskFundamentals?.activeWarnings?.value?.length ?? 0}</div>
                          {rec.riskFundamentals?.vetoReason?.value && (
                            <div className="text-[10px] font-semibold text-rose-700">Veto reason: {rec.riskFundamentals.vetoReason.value}</div>
                          )}
                          {rec.riskFundamentals?.activeWarnings?.value?.length ? (
                            <div className="rounded-md bg-amber-50 border border-amber-200 p-2 space-y-1">
                              <div className="text-[10px] font-semibold text-amber-800">Risk warnings</div>
                              {rec.riskFundamentals.activeWarnings.value.map((warning, index) => (
                                <div key={`${rec.symbol}-risk-warning-${index}`} className="text-[10px] text-amber-800">{warning}</div>
                              ))}
                            </div>
                          ) : null}
                          {rec.riskFundamentals?.rationale && (
                            <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-100">{rec.riskFundamentals.rationale}</div>
                          )}
                        </div>
                        <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                          <div className="font-semibold text-slate-800">Relative Strength</div>
                          <div className="text-[11px] text-slate-600">Stock vs NIFTY 50: {rec.relativeStrength?.niftyRelativeStrengthPct?.value == null ? 'NOT AVAILABLE' : `${rec.relativeStrength.niftyRelativeStrengthPct.value}%`}</div>
                          <div className="text-[11px] text-slate-600">Sector vs NIFTY 50: {rec.relativeStrength?.sectorRelativeStrengthPct?.value == null ? 'NOT AVAILABLE' : `${rec.relativeStrength.sectorRelativeStrengthPct.value}%`}</div>
                          {rec.relativeStrength?.rationale && (
                            <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-100">{rec.relativeStrength.rationale}</div>
                          )}
                        </div>
                        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                          <div className="flex items-center justify-between gap-1 flex-wrap">
                            <div className="font-semibold text-slate-800">NSE Bulk / Block Disclosures</div>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                              <ShieldCheck className="w-3 h-3" />
                              {rec.bigPlayerEvidence?.provenanceBadge?.value || 'Bulk Deals: As of T-1 Close (EOD Verified)'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600">Verified disclosures: {rec.bigPlayerEvidence?.bulkBlockDealsCount?.value ?? 'NOT AVAILABLE'}</div>
                          <div className="text-[11px] text-slate-600">Net disclosed value: {rec.bigPlayerEvidence?.netDisclosedDealValueCr?.value == null ? 'NOT AVAILABLE' : `₹${rec.bigPlayerEvidence.netDisclosedDealValueCr.value.toFixed(2)} Cr`}</div>
                          <div className="text-[10px] text-slate-500">F&amp;O status: {rec.bigPlayerEvidence?.fnoStatus?.value?.replace?.(/_/g, ' ') ?? 'NOT AVAILABLE'}</div>
                          {rec.bigPlayerEvidence?.rationale && (
                            <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-100">{rec.bigPlayerEvidence.rationale}</div>
                          )}
                          <div className="text-[10px] text-slate-500 italic bg-slate-50 p-1.5 rounded border border-slate-100">
                            Official NSE filings publish post-18:30 IST; intraday live blocks not included.
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                      <div className="font-bold text-slate-900">Execution Plan &amp; Position Sizing</div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px] font-mono text-slate-700">
                        <div>Entry Zone: ₹{rec.recommendedEntryZone.low} – ₹{rec.recommendedEntryZone.high}</div>
                        <div>Stop Loss: ₹{rec.stopLoss}</div>
                        <div>Target 1 (R:R 1:{rec.riskRewardRatio.toFixed(2)}): ₹{rec.target1}</div>
                        <div>Target 2 (R:R 1:3.00): ₹{rec.target2}</div>
                        <div>Position Qty: {rec.positionQuantity} shares</div>
                        <div>Est. Capital: ₹{rec.estimatedCapitalRequired.toLocaleString('en-IN')}</div>
                      </div>
                      {rec.rationaleSummary && (
                        <div className="text-[10px] text-slate-600 bg-slate-50 border border-slate-200 rounded p-2">
                          {rec.rationaleSummary}
                        </div>
                      )}
                      {rec.vetoTriggered && (
                        <div className="mt-2 text-rose-700 font-semibold bg-rose-50 p-2 rounded border border-rose-200">
                          VETOED: {rec.vetoReason}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
