import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  Activity,
  Calculator,
  ShoppingCart,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Search,
  Filter,
  Zap,
  RefreshCw,
  BarChart2,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Table2,
  TrendingUp,
  TrendingDown,
} from 'lucide-react';
import type { MarketSentiment, OverviewData, ScreenerRow } from '../types/trading';
import {
  buildNoChasePaperBuyPayload,
  filterNoChaseWaveSetups,
  type NoChaseRadarItem,
} from '../utils/noChaseWaveRadar';
import { executePaperBuy } from '../utils/paperTradeClient';
import { parseJsonResponseSafe, parseOptionalJsonSafe } from '../utils/safeJsonFetch';

interface NoChaseWaveRadarViewProps {
  screenerRows?: ScreenerRow[];
  marketSentiment?: MarketSentiment | null;
  onSelectSymbol: (symbol: string) => void;
  onSendToRisk: (symbol: string, entryPrice: number, stopLoss: number) => void;
  externalReloadSeq?: number;
}

export const NoChaseWaveRadarView: React.FC<NoChaseWaveRadarViewProps> = ({
  screenerRows: initialRows,
  marketSentiment: initialSentiment,
  onSelectSymbol,
  onSendToRisk,
  externalReloadSeq = 0,
}) => {
  const [rows, setRows] = useState<ScreenerRow[]>(initialRows || []);
  const [marketSentiment, setMarketSentiment] = useState<MarketSentiment | null>(
    initialSentiment ?? null
  );
  const [loading, setLoading] = useState(!initialRows || initialRows.length === 0);
  const [error, setError] = useState<string | null>(null);

  const [filterQuery, setFilterQuery] = useState('');
  const [selectedQuality, setSelectedQuality] = useState<
    'ALL' | 'EARLY_ACCUMULATION' | 'PULLBACK_SUPPORT' | 'TIER_1_READY'
  >('ALL');
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [buyingSymbol, setBuyingSymbol] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'TABLE' | 'CARDS'>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024 ? 'TABLE' : 'CARDS'
  );
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useState<'TABLE' | 'CARDS'>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024 ? 'TABLE' : 'CARDS'
  );
  const [page, setPage] = useState(1);

  const fetchScreenerData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [screenerRes, overviewRes] = await Promise.all([
        fetch('/api/screener?limit=500'),
        initialSentiment ? Promise.resolve(null) : fetch('/api/overview'),
      ]);
      const json = await parseJsonResponseSafe<{ rows?: ScreenerRow[] }>(screenerRes);
      if (Array.isArray(json.rows)) {
        setRows(json.rows);
      } else if (Array.isArray(json)) {
        setRows(json as unknown as ScreenerRow[]);
      }
      if (overviewRes) {
        const overviewJson = await parseOptionalJsonSafe<OverviewData>(overviewRes);
        if (overviewJson?.marketSentiment) {
          setMarketSentiment(overviewJson.marketSentiment);
        }
      }
    } catch (err) {
      setError((err as Error).message || 'Failed to load screener data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialSentiment) {
      setMarketSentiment(initialSentiment);
    }
  }, [initialSentiment]);

  useEffect(() => {
    if (!initialRows || initialRows.length === 0) {
      void fetchScreenerData();
    } else {
      setRows(initialRows);
      setLoading(false);
    }
  }, [initialRows]);

  useEffect(() => {
    if (externalReloadSeq > 0) {
      void fetchScreenerData();
    }
  }, [externalReloadSeq]);

  const items = useMemo(() => filterNoChaseWaveSetups(rows), [rows]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const matchQ =
        !filterQuery ||
        item.symbol.toLowerCase().includes(filterQuery.toLowerCase()) ||
        item.companyName.toLowerCase().includes(filterQuery.toLowerCase());
      const matchQuality =
        selectedQuality === 'ALL' ||
        (selectedQuality === 'EARLY_ACCUMULATION' && item.qualityTier === 'EARLY_ACCUMULATION') ||
        (selectedQuality === 'PULLBACK_SUPPORT' && item.qualityTier === 'PULLBACK_SUPPORT') ||
        (selectedQuality === 'TIER_1_READY' && item.swingTier === 'TIER_1_READY');
      return matchQ && matchQuality;
    });
  }, [items, filterQuery, selectedQuality]);

  const pageSize = viewMode === 'TABLE' ? 50 : 24;
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [filterQuery, selectedQuality, viewMode]);

  useEffect(() => {
    setPage(1);
  }, [filterQuery, selectedQuality, viewMode]);

  const pageSize = viewMode === 'TABLE' ? 50 : 24;
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  const stats = useMemo(() => {
    const total = items.length;
    const earlyAccum = items.filter((i) => i.qualityTier === 'EARLY_ACCUMULATION').length;
    const pullback = items.filter((i) => i.qualityTier === 'PULLBACK_SUPPORT').length;
    const dryUpTight = items.filter(
      (i) => i.volumeDryUpTightRange.status === 'DRY_UP_AND_TIGHT'
    ).length;
    const avgRr = total > 0 ? items.reduce((acc, i) => acc + i.rewardRiskRatio, 0) / total : 0;
    return { total, earlyAccum, pullback, dryUpTight, avgRr };
  }, [items]);

  const handlePaperBuy = async (item: NoChaseRadarItem) => {
    if (buyingSymbol || item.isDoNotChase) return;
    setBuyingSymbol(item.symbol);
    setActionNotice(null);
    try {
      const payload = buildNoChasePaperBuyPayload(item, marketSentiment?.status ?? null);
      const res = await executePaperBuy(payload);
      setActionNotice(
        `Paper BUY executed: ${res.trade.symbol} x ${res.trade.quantity} @ ₹${res.trade.entryPrice.toFixed(2)} (Stop: ₹${res.trade.stopLoss !== null && res.trade.stopLoss !== undefined ? res.trade.stopLoss.toFixed(2) : 'N/A'}) · Setup metadata saved (${item.qualityTier}, RS21D: ${item.niftyRsStatus})`
      );
    } catch (err) {
      setActionNotice(`Paper BUY failed for ${item.symbol}: ${(err as Error).message}`);
    } finally {
      setBuyingSymbol(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-xl p-6 border border-indigo-900/50 shadow-lg">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-xs font-mono">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
                <span>Anti-Chase V8 Execution Module</span>
              </div>
              {marketSentiment ? (
                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border ${
                    marketSentiment.status === 'BULLISH'
                      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                      : marketSentiment.status === 'BEARISH'
                        ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                        : 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                  }`}
                >
                  {marketSentiment.status === 'BULLISH' ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : marketSentiment.status === 'BEARISH' ? (
                    <TrendingDown className="w-3.5 h-3.5" />
                  ) : (
                    <Activity className="w-3.5 h-3.5" />
                  )}
                  <span>
                    Nifty / Market Trend: {marketSentiment.status} (Breadth{' '}
                    {marketSentiment.breadthPct.toFixed(0)}% · &gt;EMA21{' '}
                    {marketSentiment.aboveEma21Pct.toFixed(0)}%)
                  </span>
                </div>
              ) : (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 text-slate-300 border border-slate-700 text-xs font-mono">
                  <Activity className="w-3.5 h-3.5 text-slate-400" />
                  <span>Nifty / Market Trend: Unavailable</span>
                </div>
              )}
            </div>
            <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-400 fill-amber-400" />
              <span>No-Chase Setup & Wave Radar</span>
            </h2>
            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
              Strictly filters out extended spikes (`OVEREXTENDED_CHASE`) and highlights orderly
              pre-breakout accumulation bases and EMA21 pullback support zones with Bhavcopy volume
              dry-up, 21-day Nifty relative strength context, and asymmetric risk-reward (≥ 1:2).
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-800/80 p-3 rounded-lg border border-slate-700/80 text-center">
              <div>
                <div className="text-[10px] text-slate-400 uppercase font-mono">Setups</div>
                <div className="text-lg font-bold font-mono text-white">{stats.total}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 uppercase font-mono">Accum.</div>
                <div className="text-lg font-bold font-mono text-emerald-400">
                  {stats.earlyAccum}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 uppercase font-mono">Dry-Up+Tight</div>
                <div className="text-lg font-bold font-mono text-sky-400">{stats.dryUpTight}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 uppercase font-mono">Avg R:R</div>
                <div className="text-lg font-bold font-mono text-amber-400">
                  1:{stats.avgRr.toFixed(1)}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void fetchScreenerData()}
              title="Refresh Radar Data"
              className="p-3 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {actionNotice && (
        <div className="p-3 text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg flex items-center justify-between">
          <span>{actionNotice}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-emerald-600 hover:text-emerald-900 font-bold"
          >
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 text-xs bg-rose-50 border border-rose-200 text-rose-700 rounded-lg">
          {error}
        </div>
      )}

      {/* Filters & Search Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative w-full lg:w-72">
          <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder="Search symbol or company..."
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 w-full lg:w-auto">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-slate-500 flex items-center gap-1 font-mono mr-1">
              <Filter className="w-3 h-3" /> Filter:
            </span>
            {(['ALL', 'EARLY_ACCUMULATION', 'PULLBACK_SUPPORT', 'TIER_1_READY'] as const).map(
              (tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSelectedQuality(tab)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-lg border transition-colors ${
                    selectedQuality === tab
                      ? 'bg-indigo-600 text-white border-indigo-600 font-semibold'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {tab === 'ALL' ? 'All No-Chase' : tab.replace('_', ' ')}
                </button>
              )
            )}
          </div>

          <div
            role="group"
            aria-label="No-Chase view layout"
            className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-lg shrink-0"
          >
            <button
              type="button"
              onClick={() => setViewMode('TABLE')}
              aria-pressed={viewMode === 'TABLE'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                viewMode === 'TABLE'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Table</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('CARDS')}
              aria-pressed={viewMode === 'CARDS'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                viewMode === 'CARDS'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Cards</span>
            </button>
          </div>
        </div>
      </div>

      {/* Setups Display (Table or Paginated Grid) */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-slate-500 text-xs">
          Loading No-Chase Wave Radar setups from V8 pipeline...
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-slate-500 text-xs">
          No qualifying No-Chase setups found matching the current filter. All overextended chase
          candidates are successfully blocked.
        </div>
      ) : viewMode === 'TABLE' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="overflow-auto max-h-[68vh]">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600 font-semibold">
                <tr>
                  <th className="py-2.5 px-3">Symbol / Quality</th>
                  <th className="py-2.5 px-2.5 text-right">Close (₹)</th>
                  <th className="py-2.5 px-2.5 text-right">Buy Zone / Cap</th>
                  <th className="py-2.5 px-2.5 text-right">SL / Target</th>
                  <th className="py-2.5 px-2.5 text-right">R:R</th>
                  <th className="py-2.5 px-2.5">21D Nifty RS</th>
                  <th className="py-2.5 px-2.5">Vol Dry-Up / Tight</th>
                  <th className="py-2.5 px-2.5">Wave &amp; Catalyst</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedItems.map((item) => {
                  const dryUp = item.volumeDryUpTightRange;
                  const catWin = item.catalystWinRate;
                  return (
                    <tr key={item.symbol} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2 px-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(item.symbol)}
                            className="font-mono font-bold text-blue-700 hover:underline"
                          >
                            {item.symbol}
                          </button>
                          <span
                            className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded border ${
                              item.qualityTier === 'EARLY_ACCUMULATION'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : item.qualityTier === 'PULLBACK_SUPPORT'
                                  ? 'bg-sky-50 text-sky-800 border-sky-200'
                                  : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                            }`}
                          >
                            {item.qualityTier.replace('_', ' ')}
                          </span>
                          {item.isDoNotChase && (
                            <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-rose-100 text-rose-800 border border-rose-300">
                              DO NOT CHASE
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[180px]" title={item.companyName}>
                          {item.companyName} · V8 {item.baseScore}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-900">₹{item.closePrice.toFixed(2)}</div>
                        {item.changePct !== null && (
                          <div className={`text-[10px] ${item.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {item.changePct >= 0 ? '+' : ''}
                            {item.changePct.toFixed(2)}%
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono align-top whitespace-nowrap">
                        <div className="text-indigo-700 font-semibold">
                          ₹{item.buyZoneLow}–₹{item.buyZoneHigh}
                        </div>
                        <div className="text-[10px] text-slate-500">Cap ₹{item.maxChaseCap}</div>
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono align-top whitespace-nowrap">
                        <div className="text-rose-700">SL ₹{item.stopLoss}</div>
                        <div className="text-[10px] text-emerald-700 font-semibold">Tgt ₹{item.targetPrice}</div>
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono font-bold text-slate-900 align-top whitespace-nowrap">
                        1:{item.rewardRiskRatio}
                      </td>
                      <td className="py-2 px-2.5 font-mono text-[11px] align-top whitespace-nowrap">
                        <span
                          className={
                            item.niftyRsStatus === 'OUTPERFORMING'
                              ? 'text-emerald-700 font-semibold'
                              : item.niftyRsStatus === 'UNDERPERFORMING'
                                ? 'text-rose-700'
                                : 'text-slate-600'
                          }
                        >
                          {item.niftyRsStatus}
                        </span>
                        {item.relativeStrengthNifty !== null && (
                          <div className="text-[10px] text-slate-500">
                            {item.relativeStrengthNifty >= 0 ? '+' : ''}
                            {item.relativeStrengthNifty.toFixed(1)}%
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 font-mono text-[10px] align-top">
                        <div className="font-semibold text-slate-800 whitespace-nowrap">{dryUp.label}</div>
                        {dryUp.status !== 'INSUFFICIENT_DATA' && (
                          <div className="text-slate-500 whitespace-nowrap">
                            Vol {dryUp.recent5dAvgVolRatio?.toFixed(2) ?? '—'}x · Box{' '}
                            {dryUp.consolidationRange5dPct?.toFixed(1) ?? '—'}%
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-[11px] align-top max-w-[210px]">
                        <div className="font-mono text-[10px] text-indigo-700 font-semibold truncate">
                          {item.catalystWaveSummary.status.replace('_', ' ')} ({item.catalystWaveSummary.confidence}%)
                          {catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null
                            ? ` · Win ${catWin.winRatePct.toFixed(0)}%`
                            : ''}
                        </div>
                        <div className="text-[10px] text-slate-600 truncate" title={item.catalystWaveSummary.note}>
                          {item.catalystWaveSummary.note}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSendToRisk(item.symbol, item.closePrice, item.stopLoss)}
                            className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                          >
                            Risk
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePaperBuy(item)}
                            disabled={buyingSymbol === item.symbol}
                            className="px-2.5 py-1 text-[11px] font-mono font-semibold rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                          >
                            {buyingSymbol === item.symbol ? '...' : 'Paper BUY'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing {(safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, filteredItems.length)} of {filteredItems.length} setups
              </span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                <span className="font-mono text-[11px] px-2">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
          {paginatedItems.map((item) => {
            const dryUp = item.volumeDryUpTightRange;
            const dryUpBadgeClass =
              dryUp.status === 'DRY_UP_AND_TIGHT'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : dryUp.status === 'VOLUME_DRY_UP' || dryUp.status === 'TIGHT_RANGE'
                  ? 'bg-sky-50 text-sky-800 border-sky-200'
                  : dryUp.status === 'INSUFFICIENT_DATA'
                    ? 'bg-slate-100 text-slate-600 border-slate-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200';

            const rsBadgeClass =
              item.niftyRsStatus === 'OUTPERFORMING'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : item.niftyRsStatus === 'UNDERPERFORMING'
                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                  : item.niftyRsStatus === 'NEUTRAL'
                    ? 'bg-slate-100 text-slate-700 border-slate-200'
                    : 'bg-slate-50 text-slate-500 border-slate-200';

            const catWin = item.catalystWinRate;
            const catWinBadgeClass =
              catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null
                ? catWin.winRatePct >= 50
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-slate-100 text-slate-600 border-slate-200';
            const catWinText =
              catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null
                ? `Catalyst Win Rate: ${catWin.winRatePct.toFixed(0)}% (${catWin.winCount}/${catWin.matchedEventsCount} · +5D avg ${(catWin.avgForwardReturnPct ?? 0) >= 0 ? '+' : ''}${(catWin.avgForwardReturnPct ?? 0).toFixed(1)}%)`
                : catWin.matchedEventsCount > 0
                  ? `Catalyst History: Limited / No Data (${catWin.matchedEventsCount}/${catWin.minRequiredEvents})`
                  : 'Catalyst History: No Data';
            const catWinTooltip =
              catWin.status === 'ELIGIBLE'
                ? `Matched ${catWin.matchedEventsCount} Bhavcopy events (Ann: ${catWin.announcementEventsCount}, News: ${catWin.newsEventsCount}, Bulk/Block: ${catWin.bulkBlockEventsCount}). Sources: ${catWin.sources.join(', ') || 'V8 Cache'}`
                : `Requires >= ${catWin.minRequiredEvents} historical announcement, news, or bulk/block deal events matched with +5D Bhavcopy bars (currently ${catWin.matchedEventsCount}).`;

            return (
              <div
                key={item.symbol}
                className={`bg-white border rounded-xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between ${
                  item.isDoNotChase ? 'border-rose-300 ring-1 ring-rose-100' : 'border-slate-200'
                }`}
              >
                <div>
                  {/* Card Top */}
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(item.symbol)}
                          className="text-base font-bold font-mono text-slate-900 hover:text-indigo-600 transition-colors"
                        >
                          {item.symbol}
                        </button>
                        {item.isDoNotChase && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-rose-100 text-rose-800 border border-rose-300">
                            <AlertTriangle className="w-3 h-3 text-rose-600" />
                            DO NOT CHASE
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[11px] font-mono text-slate-500 truncate max-w-[180px]"
                        title={item.companyName}
                      >
                        {item.companyName}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        Close: ₹{item.closePrice.toFixed(2)}{' '}
                        {item.changePct !== null && (
                          <span
                            className={
                              item.changePct >= 0
                                ? 'text-emerald-600 font-semibold'
                                : 'text-rose-600 font-semibold'
                            }
                          >
                            ({item.changePct >= 0 ? '+' : ''}
                            {item.changePct.toFixed(2)}%)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span
                        className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${
                          item.qualityTier === 'EARLY_ACCUMULATION'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : item.qualityTier === 'PULLBACK_SUPPORT'
                              ? 'bg-sky-50 text-sky-800 border-sky-200'
                              : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                        }`}
                      >
                        {item.qualityTier.replace('_', ' ')}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        V8 Score: <strong className="text-slate-700">{item.baseScore}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Context Badges: Nifty 21D Relative Strength + Volume Dry-Up / Tight Range */}
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${rsBadgeClass}`}
                      title={
                        item.marketAlignmentSummary ||
                        '21-day (20-session) Relative Strength vs NIFTY 50 benchmark'
                      }
                    >
                      <TrendingUp className="w-3 h-3" />
                      <span>
                        RS vs Nifty (21D):{' '}
                        {item.relativeStrengthNifty !== null
                          ? `${item.niftyRsStatus} (${item.relativeStrengthNifty >= 0 ? '+' : ''}${item.relativeStrengthNifty.toFixed(2)}%)`
                          : item.niftyRsStatus}
                      </span>
                    </span>

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${dryUpBadgeClass}`}
                      title="Computed from recent 5D vs 20D historical Bhavcopy OHLCV bars"
                    >
                      <BarChart2 className="w-3 h-3" />
                      <span>{dryUp.label}</span>
                    </span>

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${catWinBadgeClass}`}
                      title={catWinTooltip}
                    >
                      <Zap className="w-3 h-3" />
                      <span>{catWinText}</span>
                    </span>
                  </div>

                  {/* Bhavcopy Contraction Metrics Row (only factual values, no fabrication) */}
                  {dryUp.status !== 'INSUFFICIENT_DATA' && (
                    <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 mb-3 text-center">
                      <div>
                        <div className="text-slate-400">5D/20D Vol</div>
                        <div className="font-semibold text-slate-800">
                          {dryUp.recent5dAvgVolRatio !== null
                            ? `${dryUp.recent5dAvgVolRatio.toFixed(2)}x`
                            : 'N/A'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Range Ratio</div>
                        <div className="font-semibold text-slate-800">
                          {dryUp.rangeContractionRatio !== null
                            ? `${dryUp.rangeContractionRatio.toFixed(2)}x`
                            : 'N/A'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">5D Box</div>
                        <div className="font-semibold text-slate-800">
                          {dryUp.consolidationRange5dPct !== null
                            ? `${dryUp.consolidationRange5dPct.toFixed(1)}%`
                            : 'N/A'}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Buy Zone & Risk Calculator Box */}
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200/80 space-y-2 mb-3">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-500">Buy Zone (EMA21 Base):</span>
                      <strong className="text-indigo-700">
                        ₹{item.buyZoneLow} – ₹{item.buyZoneHigh}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-500">Max Chase Cap:</span>
                      <span className="text-slate-800 font-semibold">₹{item.maxChaseCap}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-500">Stop Loss:</span>
                      <span className="text-rose-600 font-semibold">₹{item.stopLoss}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-500">Target (R:R):</span>
                      <span className="text-emerald-700 font-semibold">
                        ₹{item.targetPrice} (1:{item.rewardRiskRatio})
                      </span>
                    </div>
                    {item.isDoNotChase && (
                      <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded text-[10px] font-mono flex items-center gap-1.5 font-semibold">
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600 flex-shrink-0" />
                        <span>
                          DO NOT CHASE: Close ₹{item.closePrice.toFixed(2)} exceeds Max Chase Cap
                          ₹{item.maxChaseCap}. Wait for pullback into Buy Zone.
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Catalyst Wave Summary & Footprint */}
                  <div className="space-y-1.5 mb-3 text-xs">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-700 font-medium">
                      <Activity className="w-3.5 h-3.5 text-indigo-600" />
                      <span>
                        Wave Sentiment: {item.catalystWaveSummary.status.replace('_', ' ')} (
                        {item.catalystWaveSummary.confidence}%)
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed bg-indigo-50/50 p-2 rounded border border-indigo-100/60">
                      {item.catalystWaveSummary.note}
                    </p>
                    {item.institutionalFootprintNotes.map((note, idx) => (
                      <div
                        key={idx}
                        className="text-[10px] font-mono text-slate-500 flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        <span>{note}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Card Actions */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSendToRisk(item.symbol, item.closePrice, item.stopLoss)}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-mono font-medium rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 transition-colors"
                  >
                    <Calculator className="w-3.5 h-3.5 text-slate-500" />
                    <span>Risk Calc</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePaperBuy(item)}
                    disabled={buyingSymbol === item.symbol || item.isDoNotChase}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-mono font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 transition-colors disabled:opacity-50"
                  >
                    <ShoppingCart className="w-3.5 h-3.5" />
                    <span>{item.isDoNotChase ? 'Blocked' : buyingSymbol === item.symbol ? 'Buying...' : 'Paper BUY'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {totalPages > 1 && (
          <div className="px-4 py-2.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between text-xs text-slate-600">
            <span>
              Showing {(safePage - 1) * pageSize + 1}–
              {Math.min(safePage * pageSize, filteredItems.length)} of {filteredItems.length} setups
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </button>
              <span className="font-mono text-[11px] px-2">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-40"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
        </div>
      )}
    </div>
  );
};
