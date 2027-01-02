import type { RadarSizingContext } from '../utils/riskCalculatorPrefill';
import { defaultPaperShares } from '../utils/paperSizing';
import { deliveryWindowText } from '../utils/screenerDisplay';
import { readRadarQuoteBatches } from '../utils/radarBatches';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  ExternalLink,
  Flame,
  Newspaper,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  TrendingDown,
  TrendingUp,
  Wallet,
  Zap,
} from 'lucide-react';
import type {
  LiveStockQuote,
  MarketCapCategory,
  RrgQuadrant,
  SwingRadarActionStance,
  SwingRadarItem,
  SwingRadarSetupType,
  SwingRadarSummary,
} from '../types/trading';
import type { ChartTradePlanOverride } from '../utils/bhavcopyChartData';
import { executePaperBuy } from '../utils/paperTradeClient';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { fetchScannerRead, parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { getLastNseTradingSessionDate } from '../utils/quoteFreshness';
import { evaluatePriceAlerts } from '../utils/priceAlerts';
import { APP_LANGUAGE_OPTIONS, useAppLanguage } from '../utils/appLanguage';
import {
  getSwingRadarUiStrings,
  localizeRegimeBanner,
  localizeSwingRadarItem,
} from '../utils/swingRadarLocalization';
import {
  computeTimeAdjustedVolumePace,
  getIndianMarketSessionInfo,
  radarQuoteTime,
  evaluateLiveSwingRadarAction,
  evaluatePreMarketAndIntradaySetup,
} from '../utils/swingRadarLivePace';
import { addTrackedPullbackItem } from '../utils/pullbackLifecycleStore';
import { PullbackLifecycleTrackerPanel } from './PullbackLifecycleTrackerPanel';

interface SwingRadarViewProps {
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride | null) => void;
  onSendToRisk: (symbol: string, entryPrice: number, stopLoss: number, targetPrice?: number | null, radar?: RadarSizingContext) => void;
  onOpenPaperTab?: () => void;
  watchlistSymbols?: Set<string>;
  onToggleWatchlist?: (symbol: string) => void;
}

export const SwingRadarView: React.FC<SwingRadarViewProps> = ({
  onSelectSymbol,
  onSendToRisk,
  onOpenPaperTab,
  watchlistSymbols,
  onToggleWatchlist,
}) => {
  const [data, setData] = useState<SwingRadarSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copySuccess, setCopySuccess] = useState<string | null>(null);
  const [paperBuyingSymbol, setPaperBuyingSymbol] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const [language, setLanguage] = useAppLanguage();
  const ui = useMemo(() => getSwingRadarUiStrings(language), [language]);
  const regimeBanner = useMemo(
    () => (data ? localizeRegimeBanner(data, language) : null),
    [data, language]
  );

  // Filter & Sizing states
  const [viewMode, setViewMode] = useState<'radar' | 'tracker'>('radar');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [capFilter, setCapFilter] = useState<MarketCapCategory | 'ALL'>('ALL');
  const [setupFilter, setSetupFilter] = useState<SwingRadarSetupType | 'ALL'>('ALL');
  const [stanceFilter, setStanceFilter] = useState<SwingRadarActionStance | 'ALL'>('ALL');
  const [valuationFilter, setValuationFilter] = useState<'ALL' | 'HYBRID_BOTTOM' | 'DEEP_VALUE' | 'SAFE_VALUATION'>('ALL');
  const [rrgQuadrantFilter, setRrgQuadrantFilter] = useState<'ALL' | RrgQuadrant>('ALL');
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | 'FNO' | 'N500_CASH'>('ALL');
  const [weekendCatalystOnly, setWeekendCatalystOnly] = useState<boolean>(false);
  const [portfolioCapital, setPortfolioCapital] = useState<number>(100_000);
  const [customCapitalInput, setCustomCapitalInput] = useState<string>('100000');
  const [riskPct, setRiskPct] = useState<number>(1.0);

  // Live Quotes & Expandable News state
  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveStockQuote | undefined>>({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveCheckedAt, setLiveCheckedAt] = useState<string | null>(null);
  const [, refreshQuoteClock] = React.useReducer(value => value + 1, 0);
  const hasQuotes = Object.keys(liveQuotes).length > 0;
  useEffect(() => {
    if (!hasQuotes) return;
    const timer = window.setInterval(refreshQuoteClock, 30_000);
    document.addEventListener('visibilitychange', refreshQuoteClock);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshQuoteClock);
    };
  }, [hasQuotes]);
  const renderTime = new Date();
  const session = getIndianMarketSessionInfo(renderTime);
  const baselineCurrent = data?.refDateIso === getLastNseTradingSessionDate(session.sessionDateIst);
  const [expandedNewsSymbols, setExpandedNewsSymbols] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const generation = useRef(0);
  const radarRead = useRef<AbortController | null>(null);
  const fetchRadarData = async (forceRefresh = false) => {
    const request = ++generation.current;
    radarRead.current?.abort();
    const controller = new AbortController();
    radarRead.current = controller;
    setLiveLoading(false);
    setLiveQuotes({});
    setLiveCheckedAt(null);
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (capFilter !== 'ALL') params.set('cap', capFilter);
      if (setupFilter !== 'ALL') params.set('setup', setupFilter);
      if (stanceFilter !== 'ALL') params.set('stance', stanceFilter);
      if (valuationFilter !== 'ALL') params.set('valuation', valuationFilter);
      if (rrgQuadrantFilter !== 'ALL') params.set('rrgQuadrant', rrgQuadrantFilter);
      if (segmentFilter !== 'ALL') params.set('segment', segmentFilter);
      if (weekendCatalystOnly) params.set('weekendCatalystOnly', '1');
      if (debouncedSearchQuery) params.set('q', debouncedSearchQuery);
      params.set('capital', String(portfolioCapital));
      params.set('riskPct', String(riskPct));
      params.set('limit', '60');
      const { url, useAdminAuth } = buildAdminRefreshRequest(`/api/swing-radar?${params.toString()}`, forceRefresh);
      const res = useAdminAuth
        ? await authFetch(url, { signal: controller.signal })
        : await fetchScannerRead(url, controller.signal, true);
      const json = await parseJsonResponseSafe<SwingRadarSummary>(res);
      if (request === generation.current) setData(json);
    } catch (err) {
      if (request === generation.current) {
        setData(null);
        setError((err as Error).message || 'Failed to load Swing Radar data');
      }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  useEffect(() => {
    void fetchRadarData();
    return () => { generation.current++; radarRead.current?.abort(); };
  }, [capFilter, setupFilter, stanceFilter, valuationFilter, rrgQuadrantFilter, segmentFilter, weekendCatalystOnly, debouncedSearchQuery, portfolioCapital, riskPct]);

  const applyCustomCapital = () => {
    const parsed = Number(customCapitalInput.replace(/[^\d.]/g, ''));
    if (Number.isFinite(parsed) && parsed >= 25_000) {
      const clamped = Math.min(50_000_000, Math.round(parsed));
      setPortfolioCapital(clamped);
      setCustomCapitalInput(String(clamped));
    } else {
      setCustomCapitalInput(String(portfolioCapital));
    }
  };

  const handleCheckLiveQuotes = async () => {
    const request = generation.current;
    const signal = radarRead.current?.signal;
    if (!signal || signal.aborted || !filteredItems.length) return;
    setLiveLoading(true);
    setLiveCheckedAt(null);
    setLiveQuotes({});
    try {
      const failure = await readRadarQuoteBatches(filteredItems.map(item => item.symbol), async symbols => {
        const res = await authFetch('/api/stocks/live-quotes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbols, refresh: false }),
          signal,
        });
        return (await parseJsonResponseSafe<{ quotes?: Record<string, LiveStockQuote> }>(res)).quotes;
      }, quotes => {
        setLiveQuotes(prev => ({ ...prev, ...quotes }));
        const livePriceSnap: Record<string, number> = {};
        const checkedAt = new Date();
        const marketOpen = getIndianMarketSessionInfo(checkedAt).isOpen;
        for (const [qSym, qObj] of Object.entries(quotes)) {
          if (qObj && marketOpen && radarQuoteTime(qObj, qSym, checkedAt) &&
              typeof qObj.livePrice === 'number' && Number.isFinite(qObj.livePrice) && qObj.livePrice > 0) {
            livePriceSnap[qSym] = qObj.livePrice;
          }
        }
        evaluatePriceAlerts(livePriceSnap);
      }, signal);
      if (signal.aborted || request !== generation.current) return;
      setLiveCheckedAt(new Date().toLocaleTimeString('en-IN', { hour12: false, timeZone: 'Asia/Kolkata' }));
      if (failure) throw new Error(failure);
    } catch (err) {
      if (request !== generation.current) return;
      setActionNotice({ text: (err as Error).message || 'Live quote check failed', isError: true });
      setTimeout(() => setActionNotice(null), 4000);
    } finally {
      if (request === generation.current) setLiveLoading(false);
    }
  };

  const handleCopyTradePlan = (item: SwingRadarItem) => {
    const plan = item.tradePlan;
    if (!plan) return;
    const loc = localizeSwingRadarItem(item, language);
    const text = [
      `🎯 SWING TRADE PLAN: ${item.symbol} (${item.companyName})`,
      `${ui.setupLabel} ${loc.setupTitle} [${item.setupType}]`,
      `${ui.actionLabel} ${loc.stanceLabel} (${loc.actionReason})`,
      `${ui.entryZone}: ₹${plan.entryLow} – ₹${plan.entryHigh} (${ui.ideal} ₹${plan.idealEntry})`,
      `${ui.stopLoss}: ₹${plan.stopLoss} (${ui.riskPerShare} ₹${plan.riskPerShare}/sh)`,
      `${ui.target1}: ₹${plan.target1}`,
      `${ui.target2}: ₹${plan.target2}`,
      `${ui.target3}: ₹${plan.target3}`,
      `${ui.riskQty} (${plan.riskPctUsed ?? riskPct}%): ${plan.suggestedQuantity} ${ui.shares} (~₹${plan.capitalRequired.toLocaleString('en-IN')})`,
      `${ui.pyramidingLabel} ${loc.scaleInNote}`,
      `${ui.holdingHorizonLabel} ${ui.holdingWindowValue}`,
      `${ui.fundamentalsLabel} ${loc.fundamentalSummary}`,
    ].join('\n');

    navigator.clipboard.writeText(text).then(() => {
      setCopySuccess(item.symbol);
      setTimeout(() => setCopySuccess(null), 2500);
    });
  };

  const handlePaperTrade = async (item: SwingRadarItem) => {
    const plan = item.tradePlan;
    if (!plan || plan.suggestedQuantity <= 0) return;
    setPaperBuyingSymbol(item.symbol);
    try {
      const notes = `${item.setupTitle} · Entry ₹${plan.idealEntry} · SL ₹${plan.stopLoss} · T1 ₹${plan.target1}`;
      const res = await executePaperBuy({
        symbol: item.symbol,
        entryPrice: plan.idealEntry,
        stopLoss: plan.stopLoss,
        targetPrice: plan.target1,
        strategyTag: item.setupType,
        notes,
        preferLive: false,
      });

      if (res && res.trade) {
        setActionNotice({ text: `${item.symbol} ${ui.paperTradeOkPrefix}`, isError: false });
        setTimeout(() => setActionNotice(null), 4000);
        if (onOpenPaperTab) {
          onOpenPaperTab();
        }
      }
    } catch (err) {
      setActionNotice({ text: `${ui.paperTradeErrPrefix} ${(err as Error).message}`, isError: true });
      setTimeout(() => setActionNotice(null), 4000);
    } finally {
      setPaperBuyingSymbol(null);
    }
  };

  const filteredItems = useMemo(() => {
    if (!data?.items) return [];
    let list = data.items;
    if (valuationFilter === 'HYBRID_BOTTOM') {
      list = list.filter((i) => i.hybridSignal === 'HYBRID_BOTTOM_ACCUMULATION');
    } else if (valuationFilter === 'DEEP_VALUE') {
      list = list.filter((i) => i.valuationStatus === 'DEEP_VALUE');
    } else if (valuationFilter === 'SAFE_VALUATION') {
      list = list.filter(
        (i) => i.hybridSignal !== 'HYBRID_TOP_DISTRIBUTION' && i.valuationStatus !== 'OVERVALUED_PEAK'
      );
    }
    if (segmentFilter === 'FNO') {
      list = list.filter((i) => i.isFno === true);
    } else if (segmentFilter === 'N500_CASH') {
      list = list.filter((i) => i.universeTag === 'NIFTY_500' && i.isFno === false);
    }
    const q = searchQuery.trim().toUpperCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.symbol.includes(q) ||
        item.companyName.toUpperCase().includes(q) ||
        item.providerSector.toUpperCase().includes(q)
    );
  }, [data?.items, searchQuery, valuationFilter, segmentFilter]);

  return (
    <div className="space-y-6">
      {/* View Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <Compass className="w-6 h-6 text-indigo-600" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              {ui.title}
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {ui.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div
            role="group"
            aria-label="Swing Radar Language"
            className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-md"
          >
            {APP_LANGUAGE_OPTIONS.map((opt) => {
              const active = language === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLanguage(opt.id)}
                  aria-pressed={active}
                  className={`px-2 py-1 text-xs font-medium rounded transition-colors ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {data?.refDateIso && (
            <span className="text-xs font-mono text-slate-500 bg-slate-100 px-2.5 py-1 rounded">
              EOD: {data.refDateIso}
            </span>
          )}
          {data && !loading && !error && searchQuery.trim() === debouncedSearchQuery && (
            <span className="text-xs text-slate-600">
              Showing {filteredItems.length}{data.filteredTotal != null && <> of {data.filteredTotal} matches</>}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleCheckLiveQuotes()}
            disabled={loading || !!error || liveLoading || filteredItems.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 disabled:opacity-50 transition-colors"
          >
            <Activity className={`w-3.5 h-3.5 ${liveLoading ? 'animate-pulse' : ''}`} />
            {liveLoading ? ui.checkingLive : ui.checkLiveQuotes}
          </button>
          <button
            type="button"
            onClick={() => void fetchRadarData(true)}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {ui.refresh}
          </button>
        </div>
      </div>

      {actionNotice && (
        <div
          className={`p-3 border text-xs sm:text-sm rounded-lg flex items-center justify-between ${
            actionNotice.isError
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-indigo-50 border-indigo-200 text-indigo-900'
          }`}
        >
          <span className="flex items-center gap-2">
            {actionNotice.isError ? (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
            )}
            {actionNotice.text}
          </span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className={`text-xs font-medium ${
              actionNotice.isError
                ? 'text-rose-600 hover:text-rose-800'
                : 'text-indigo-600 hover:text-indigo-800'
            }`}
          >
            {ui.dismiss}
          </button>
        </div>
      )}

      {/* Layer 1: Market Regime & Geopolitical Sector Impact Banner */}
      {data && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          {/* Regime Top Bar */}
          <div
            className={`px-5 py-4 border-b flex flex-col md:flex-row md:items-center justify-between gap-3 ${
              data.regimeVerdict === 'DEPLOY'
                ? 'bg-emerald-50/70 border-emerald-100 text-emerald-950'
                : data.regimeVerdict === 'CAUTION_50_PCT'
                  ? 'bg-amber-50/70 border-amber-100 text-amber-950'
                  : 'bg-rose-50/70 border-rose-100 text-rose-950'
            }`}
          >
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                {ui.regimeBannerTitle}
              </div>
              <div className="text-base sm:text-lg font-bold tracking-tight mt-0.5">
                {regimeBanner?.badgeText ?? data.regimeBadgeText}
              </div>
            </div>

            <div className="text-xs text-slate-700 max-w-xl">
              {(regimeBanner?.reasons ?? data.regimeReasons).slice(0, 2).join(' · ')}
            </div>
          </div>

          {/* Macro Telemetry Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 bg-slate-50/50 text-xs">
            {/* India VIX */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.indiaVix}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                {data.marketRegime?.indiaVix?.value !== null && data.marketRegime?.indiaVix?.value !== undefined
                  ? data.marketRegime.indiaVix.value.toFixed(2)
                  : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.marketRegime?.indiaVix?.value === null || data.marketRegime?.indiaVix?.value === undefined
                  ? 'N/A'
                  : data.marketRegime.indiaVix.value > 20
                    ? ui.vixHigh
                    : ui.vixNormal}
              </div>
            </div>

            {/* Brent Crude */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.brentCrude}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                ${data.marketRegime?.brentCrude?.value !== null && data.marketRegime?.brentCrude?.value !== undefined
                  ? data.marketRegime.brentCrude.value.toFixed(2)
                  : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {!data.marketRegime?.brentCrude?.bias || data.marketRegime.brentCrude.bias === 'DATA NOT AVAILABLE'
                  ? 'N/A'
                  : data.marketRegime?.brentCrude?.bias === 'SEVERE_RISK'
                    ? ui.crudeSevere
                    : data.marketRegime?.brentCrude?.bias === 'CAUTION'
                      ? ui.crudeCaution
                      : ui.crudeManageable}
              </div>
            </div>

            {/* USD/INR */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.usdInr}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                ₹{data.marketRegime?.usdInr?.value !== null && data.marketRegime?.usdInr?.value !== undefined
                  ? data.marketRegime.usdInr.value.toFixed(2)
                  : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.marketRegime?.usdInr?.change1mPct !== null && data.marketRegime?.usdInr?.change1mPct !== undefined
                  ? `${data.marketRegime.usdInr.change1mPct >= 0 ? '+' : ''}${data.marketRegime.usdInr.change1mPct.toFixed(2)}% (1m)`
                  : 'N/A'}
              </div>
            </div>

            {/* US Dollar Index DXY */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.dxyIndex}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                {data.marketRegime?.dxy?.value !== null && data.marketRegime?.dxy?.value !== undefined
                  ? data.marketRegime.dxy.value.toFixed(2)
                  : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {!data.marketRegime?.dxy?.bias || data.marketRegime.dxy.bias === 'DATA NOT AVAILABLE'
                  ? 'N/A'
                  : data.marketRegime?.dxy?.bias === 'STRONG_RISK'
                    ? ui.dxyRisk
                    : ui.dxySupportive}
              </div>
            </div>

            {/* NIFTY 50 Trend */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.nifty1m}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                {data.marketRegime?.nifty50?.return1mPct !== null && data.marketRegime?.nifty50?.return1mPct !== undefined
                  ? `${data.marketRegime.nifty50.return1mPct >= 0 ? '+' : ''}${data.marketRegime.nifty50.return1mPct.toFixed(2)}%`
                  : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.marketRegime?.nifty50?.aboveEma20 === null || data.marketRegime?.nifty50?.aboveEma20 === undefined
                  ? 'N/A'
                  : data.marketRegime.nifty50.aboveEma20
                    ? ui.aboveEma20
                    : ui.belowEma20}
              </div>
            </div>

            {/* Liquid Breadth */}
            <div className="p-3">
              <div className="text-slate-500 font-medium">{ui.nseBreadth}</div>
              <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                {data.marketRegime?.breadth200Dma?.ema21BreadthPct !== null &&
                data.marketRegime?.breadth200Dma?.ema21BreadthPct !== undefined
                  ? `${data.marketRegime.breadth200Dma.ema21BreadthPct.toFixed(1)}%`
                  : data.marketRegime?.breadth200Dma?.value !== null &&
                    data.marketRegime?.breadth200Dma?.value !== undefined
                    ? `${data.marketRegime.breadth200Dma.value.toFixed(1)}%`
                    : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.marketRegime?.breadth200Dma?.ema21BreadthPct !== null &&
                data.marketRegime?.breadth200Dma?.ema21BreadthPct !== undefined
                  ? ui.stocksAboveEma21
                  : data.marketRegime?.breadth200Dma?.value !== null &&
                    data.marketRegime?.breadth200Dma?.value !== undefined
                    ? ui.stocksAbove200Dma
                    : ui.stocksAboveEma21}
              </div>
            </div>
          </div>

          {/* Geopolitical Sector Impact Matrix */}
          <div className="p-4 bg-white border-t border-slate-100 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 text-xs">
            <div className="space-y-1">
              <span className="font-semibold text-slate-700">{ui.geoMatrixTitle}</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
                <span className="flex items-center gap-1.5 text-rose-700 font-medium">
                  <TrendingDown className="w-3.5 h-3.5" />
                  {ui.headwindLabel}
                </span>
                <span className={data.headwindSectors.length > 0 ? 'capitalize' : 'text-slate-400'}>
                  {data.headwindSectors.length > 0
                    ? data.headwindSectors.slice(0, 6).join(', ')
                    : ui.noActiveHeadwindSectors}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
                <span className="flex items-center gap-1.5 text-emerald-700 font-medium">
                  <TrendingUp className="w-3.5 h-3.5" />
                  {ui.tailwindLabel}
                </span>
                <span className={data.tailwindSectors.length > 0 ? 'capitalize' : 'text-slate-400'}>
                  {data.tailwindSectors.length > 0
                    ? data.tailwindSectors.slice(0, 6).join(', ')
                    : ui.noActiveTailwindSectors}
                </span>
              </div>
            </div>

            {data.geopoliticalAlerts.length > 0 && (
              <div className="p-2.5 bg-amber-50/80 border border-amber-200/60 rounded-md text-amber-900 text-[11px] max-w-sm">
                <div className="font-semibold flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 text-amber-600" />
                  {ui.geoAlertActive}
                </div>
                <div className="truncate mt-0.5">{data.geopoliticalAlerts[0]}</div>
              </div>
            )}
          </div>

          {data.weekendCatalystSummary &&
            (data.weekendCatalystSummary.materialCount > 0 ||
              data.weekendCatalystSummary.boostSectors.length > 0 ||
              data.weekendCatalystSummary.headwindSectors.length > 0) && (
              <div className="px-4 py-2.5 bg-slate-50/80 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="font-semibold text-slate-900">
                    Weekend / Live Catalyst Window ({data.weekendCatalystSummary.sessionWindow.replace('_', ' ')}):
                  </span>
                  <span className="font-mono tabular-nums">
                    {data.weekendCatalystSummary.materialCount} material ({data.weekendCatalystSummary.weekendCount} off-market)
                  </span>
                  {data.weekendCatalystSummary.boostSectors.length > 0 && (
                    <span className="text-emerald-700 font-medium">
                      Boost: {data.weekendCatalystSummary.boostSectors.slice(0, 4).join(', ')}
                    </span>
                  )}
                  {data.weekendCatalystSummary.headwindSectors.length > 0 && (
                    <span className="text-rose-700 font-medium">
                      Headwind: {data.weekendCatalystSummary.headwindSectors.slice(0, 4).join(', ')}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setWeekendCatalystOnly((v) => !v)}
                  className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    weekendCatalystOnly
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {weekendCatalystOnly ? 'Showing Catalyst / Sympathy Only' : 'Filter Catalyst & Sympathy Picks'}
                </button>
              </div>
            )}
        </div>
      )}

      {/* Interactive Controls & Filters */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Search Box */}
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder={ui.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:bg-white transition-colors"
            />
          </div>

          {/* Portfolio Risk Capital & Risk % Selectors */}
          <div className="flex flex-wrap items-center gap-3 self-start lg:self-auto text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium whitespace-nowrap">{ui.portfolioSizeLabel}</span>
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
                {[
                  { label: '₹1L', value: 100_000 },
                  { label: '₹2.5L', value: 250_000 },
                  { label: '₹5L', value: 500_000 },
                ].map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => {
                      setPortfolioCapital(c.value);
                      setCustomCapitalInput(String(c.value));
                    }}
                    className={`px-2 py-1 text-xs font-medium rounded-md transition-colors ${
                      portfolioCapital === c.value
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={25000}
                step={10000}
                value={customCapitalInput}
                onChange={(e) => setCustomCapitalInput(e.target.value)}
                onBlur={applyCustomCapital}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    applyCustomCapital();
                  }
                }}
                placeholder={ui.customCapitalPlaceholder}
                className="w-28 px-2 py-1 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <span className="font-medium whitespace-nowrap">{ui.riskPctLabel}</span>
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
                {[0.5, 1.0, 1.5, 2.0].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRiskPct(r)}
                    className={`px-2 py-1 text-xs font-mono font-medium rounded-md transition-colors ${
                      riskPct === r
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {r}%
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Filter Segmented Controls */}
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-xs">
          {/* Market Cap Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium">{ui.marketCap}</span>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(['ALL', 'LARGE_CAP', 'MID_CAP', 'SMALL_CAP'] as const).map((cap) => (
                <button
                  key={cap}
                  onClick={() => setCapFilter(cap)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    capFilter === cap
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cap === 'ALL'
                    ? ui.allCaps
                    : cap === 'LARGE_CAP'
                      ? ui.largeCap
                      : cap === 'MID_CAP'
                        ? ui.midCap
                        : ui.smallCap}
                </button>
              ))}
            </div>
          </div>

          {/* Setup Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium">{ui.setupLabel}</span>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(
                ['ALL', 'PULLBACK_IN_UPTREND', 'U_TURN_BOTTOM', 'TIGHT_BASE_BREAKOUT'] as const
              ).map((st) => (
                <button
                  key={st}
                  onClick={() => setSetupFilter(st)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    setupFilter === st
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'ALL'
                    ? ui.allSetups
                    : st === 'PULLBACK_IN_UPTREND'
                      ? ui.pullbackOpt
                      : st === 'U_TURN_BOTTOM'
                        ? ui.uturnOpt
                        : ui.breakoutOpt}
                </button>
              ))}
            </div>
          </div>

          {/* Action Stance Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium">{ui.actionLabel}</span>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(
                ['ALL', 'BUY_IN_ZONE', 'WAIT_PULLBACK', 'DO_NOT_CHASE', 'AVOID_RESULT_RISK'] as const
              ).map((st) => (
                <button
                  key={st}
                  onClick={() => setStanceFilter(st)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    stanceFilter === st
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'ALL'
                    ? ui.allActions
                    : st === 'BUY_IN_ZONE'
                      ? ui.buyInZoneOpt
                      : st === 'WAIT_PULLBACK'
                        ? ui.waitPullbackOpt
                        : st === 'DO_NOT_CHASE'
                          ? ui.doNotChaseOpt
                          : ui.resultRiskOpt}
                </button>
              ))}
            </div>
          </div>

          {/* Valuation Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium">Valuation:</span>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
              {[
                { id: 'ALL', label: language === 'hi' ? 'सभी' : language === 'hinglish' ? 'Sabhi' : 'All' },
                { id: 'HYBRID_BOTTOM', label: '⚡ Hybrid Bottom' },
                { id: 'DEEP_VALUE', label: 'Deep Value' },
                { id: 'SAFE_VALUATION', label: language === 'hi' ? 'सुरक्षित (No Peak)' : language === 'hinglish' ? 'Surakshit (No Peak)' : 'Safe (No Peak)' },
              ].map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setValuationFilter(v.id as typeof valuationFilter)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    valuationFilter === v.id
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>

          {/* Sector RRG Quadrant Filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium">Sector RRG:</span>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'LEADING', label: 'Leading' },
                  { id: 'IMPROVING', label: 'Improving' },
                  { id: 'WEAKENING', label: 'Weakening' },
                  { id: 'LAGGING', label: 'Lagging' },
                ] as const
              ).map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setRrgQuadrantFilter(q.id)}
                  className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    rrgQuadrantFilter === q.id
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-500 font-medium whitespace-nowrap">Universe:</span>
            <div
              role="group"
              aria-label="Nifty 500 Segment Filter"
              className="inline-flex bg-slate-100 p-0.5 rounded-lg"
            >
              {(
                [
                  { id: 'ALL', label: 'All N500' },
                  { id: 'FNO', label: '[F&O] Only' },
                  { id: 'N500_CASH', label: '[N500-CASH] Only' },
                ] as const
              ).map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setSegmentFilter(seg.id)}
                  aria-pressed={segmentFilter === seg.id}
                  className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 font-mono text-[11px] ${
                    segmentFilter === seg.id
                      ? 'bg-white text-slate-900 font-semibold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {seg.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setWeekendCatalystOnly((v) => !v)}
            className={`px-2.5 py-1 rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              weekendCatalystOnly
                ? 'bg-blue-50 border-blue-200 text-blue-800 font-medium'
                : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
          >
            {weekendCatalystOnly ? 'Catalyst / Sympathy: On' : 'Catalyst / Sympathy Only'}
          </button>
        </div>

        {data?.fundamentalDecisions && data.fundamentalDecisions.length > 0 && (
          <details className="text-xs text-slate-700">
            <summary className="cursor-pointer">Fundamental checks ({data.fundamentalDecisions.length} shown · search by symbol)</summary>
            <ul className="mt-2 space-y-1">
              {data.fundamentalDecisions.map(d => (
                <li key={d.symbol}>
                  <strong>{d.symbol}</strong> · {d.status} · {d.measured}/7 measured · {d.passed}/7 passed
                  {d.failedRules.length > 0 && <span> · Failed: {d.failedRules.join(', ')}</span>}
                  {d.missingRules.length > 0 && <span> · Missing: {d.missingRules.join(', ')}</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
        {/* Funnel Counts Line */}
        {data && (
          <div className="space-y-1.5 pt-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
              <span>
                {ui.liquidUniverse} <strong className="text-slate-700">{data.counts.totalLiquidUniverse}</strong> EQ
              </span>
              <span>·</span>
              <span>
                {ui.strongFundamentalPass} <strong className="text-emerald-700">{data.counts.strongFundamentalPass}</strong>
              </span>
              <span>·</span>
              <span>
                {ui.activeCandidates} <strong className="text-indigo-700">{data.counts.activeActionableSetups}</strong>
              </span>
              <span>·</span>
              <span>
                Breakout: {data.counts.breakoutCount} · Pullback: {data.counts.pullbackCount} · U-Turn: {data.counts.uTurnCount}
              </span>
              {typeof data.counts.nifty500Universe === 'number' && (
                <>
                  <span>·</span>
                  <span>
                    Nifty 500 Scope: <strong className="text-slate-700">{data.counts.nifty500Universe}</strong>{' '}
                    (<strong className="text-indigo-700">[F&O]: {data.counts.fnoCount ?? 0}</strong> ·{' '}
                    <strong className="text-slate-700">[N500-CASH]: {data.counts.n500CashCount ?? 0}</strong>)
                  </span>
                </>
              )}
              {data.universeMeta?.pitStatus === 'PIT_UNVERIFIED' && (
                <>
                  <span>·</span>
                  <span className="text-amber-700 font-semibold font-mono text-[10px] bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                    PIT_UNVERIFIED ({data.universeMeta.membershipAsOfDate ?? 'NO_SNAPSHOT'})
                  </span>
                </>
              )}
              <span className="text-slate-400">
                (Broad ₹5 Cr+ T1/T2 Scanner untouched)
              </span>
              {data.filteredCounts && (
                <span className="text-slate-600">
                  {ui.uniqueMatches} {data.filteredCounts.total} · {ui.overlapNote}
                </span>
              )}
              {data.filteredCounts &&
                (capFilter !== 'ALL' ||
                  setupFilter !== 'ALL' ||
                  stanceFilter !== 'ALL' ||
                  valuationFilter !== 'ALL' ||
                  rrgQuadrantFilter !== 'ALL' ||
                  segmentFilter !== 'ALL' ||
                  weekendCatalystOnly ||
                  debouncedSearchQuery !== '') && (
                  <>
                    <span>·</span>
                    <span className="text-indigo-700 font-medium">
                      Filtered: {data.filteredCounts.total} (Breakout: {data.filteredCounts.breakoutCount} · Pullback: {data.filteredCounts.pullbackCount} · U-Turn: {data.filteredCounts.uTurnCount})
                    </span>
                  </>
                )}
              {data.counts.resultRiskBlocked > 0 && (
                <>
                  <span>·</span>
                  <span className="text-amber-700 font-medium">
                    {data.counts.resultRiskBlocked} {ui.preEarningsAvoided}
                  </span>
                </>
              )}
              {liveCheckedAt && (
                <>
                  <span>·</span>
                  <span className="text-slate-600 font-medium">
                    {ui.liveUpdatedLabel} {liveCheckedAt} IST
                  </span>
                </>
              )}
            </div>

            {data.setupWinRates && Object.keys(data.setupWinRates).length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-100">
                <span className="font-semibold text-slate-700">{ui.setupStatsTitle}</span>
                {(['PULLBACK_IN_UPTREND', 'TIGHT_BASE_BREAKOUT', 'U_TURN_BOTTOM'] as const).map((st) => {
                  const stat = data.setupWinRates?.[st];
                  if (!stat) return null;
                  const name =
                    st === 'PULLBACK_IN_UPTREND'
                      ? ui.pullbackOpt
                      : st === 'U_TURN_BOTTOM'
                        ? ui.uturnOpt
                        : ui.breakoutOpt;
                  return (
                    <span key={st} className="font-mono">
                      <span className="font-sans text-slate-600">{name}: </span>
                      {stat.winRatePct !== null ? (
                        <strong
                          className={
                            stat.sampleCount < 20
                              ? 'text-amber-700'
                              : stat.winRatePct >= 55
                                ? 'text-emerald-700'
                                : 'text-slate-900'
                          }
                          title={
                            stat.sampleCount < 20
                              ? 'LOW_SAMPLE (n < 20) — treat as directional context only, not statistical proof'
                              : undefined
                          }
                        >
                          {stat.winRatePct.toFixed(0)}% ({stat.sampleCount} {ui.samplesShort}
                          {stat.avgReturn10dPct !== null ? ` · ${stat.avgReturn10dPct >= 0 ? '+' : ''}${stat.avgReturn10dPct.toFixed(1)}%` : ''})
                          {stat.sampleCount < 20 && (
                            <span className="ml-1 font-sans text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                              [LOW_SAMPLE]
                            </span>
                          )}
                        </strong>
                      ) : (
                        <span className="text-slate-400 font-sans">{ui.insufficientData}</span>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* View Mode Tabs */}
      <div className="flex items-center gap-2 bg-white p-1.5 rounded-lg border border-slate-200 shadow-xs">
        <button
          type="button"
          onClick={() => setViewMode('radar')}
          className={`flex-1 px-4 py-2 text-xs font-semibold rounded-md transition-all ${
            viewMode === 'radar'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'bg-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          My Swing Radar Picks
        </button>
        <button
          type="button"
          onClick={() => setViewMode('tracker')}
          className={`flex-1 px-4 py-2 text-xs font-semibold rounded-md transition-all ${
            viewMode === 'tracker'
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'bg-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Pullback &amp; Retest Lifecycle Tracker
        </button>
      </div>

      {viewMode === 'tracker' ? (
        <PullbackLifecycleTrackerPanel
          radarItems={data?.items}
          onSelectSymbol={onSelectSymbol}
          onSendToRisk={onSendToRisk}
        />
      ) : (
        <>
      {loading && !data ? (
        <div className="p-12 text-center bg-white rounded-xl border border-slate-200">
          <RefreshCw className="w-8 h-8 animate-spin text-indigo-600 mx-auto" />
          <div className="text-sm font-semibold text-slate-800 mt-3">{ui.loadingTitle}</div>
          <div className="text-xs text-slate-500 mt-1">
            {ui.loadingSub}
          </div>
        </div>
      ) : error ? (
        <div className="p-8 text-center bg-white rounded-xl border border-rose-200 text-rose-800 text-sm">
          <AlertCircle className="w-8 h-8 text-rose-500 mx-auto mb-2" />
          <div className="font-semibold">{ui.unableToLoad}</div>
          <div className="text-xs text-rose-600 mt-1">{error}</div>
          <button
            onClick={() => void fetchRadarData()}
            className="mt-4 px-4 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-md hover:bg-rose-700"
          >
            {ui.retry}
          </button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-xl border border-slate-200 space-y-2">
          <ShieldCheck className="w-10 h-10 text-slate-400 mx-auto" />
          <h3 className="text-base font-semibold text-slate-800">{ui.zeroNoiseTitle}</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {ui.zeroNoiseDesc}
          </p>
          <div className="pt-2">
            <button
              onClick={() => {
                setCapFilter('ALL');
                setSetupFilter('ALL');
                setStanceFilter('ALL');
                setValuationFilter('ALL');
                setRrgQuadrantFilter('ALL');
                setWeekendCatalystOnly(false);
                setSearchQuery('');
              }}
              className="px-3 py-1.5 text-xs text-indigo-600 hover:text-indigo-800 font-medium bg-indigo-50 rounded-md"
            >
              {ui.clearFilters}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredItems.map((item) => {
            const loc = localizeSwingRadarItem(item, language);
            const plan = item.tradePlan;
            const isBuyInZone = item.actionStance === 'BUY_IN_ZONE';
            const isWait = item.actionStance === 'WAIT_PULLBACK';
            const isDoNotChase = item.actionStance === 'DO_NOT_CHASE';
            const isResultRisk = item.actionStance === 'AVOID_RESULT_RISK';
            const isRedFlag = item.actionStance === 'RED_FLAG_BLOCKED';
            const isWatched = Boolean(watchlistSymbols?.has(item.symbol));
            const received = liveQuotes[item.symbol];
            const quoteTime = radarQuoteTime(received, item.symbol, renderTime);
            const liveQ = quoteTime ? received : undefined;
            const livePrice = session.isOpen && typeof liveQ?.livePrice === 'number' &&
              Number.isFinite(liveQ.livePrice) && liveQ.livePrice > 0 ? liveQ.livePrice : null;
            const avg20dVolume = baselineCurrent ? item.avg20dVolume ?? null : null;
            const liveEval =
              livePrice !== null && plan
                ? evaluateLiveSwingRadarAction({
                    livePrice,
                    prevClose: liveQ?.prevClose ?? (baselineCurrent ? item.closePrice : null),
                    idealEntry: plan.idealEntry,
                    stopLoss: plan.stopLoss,
                    target1: plan.target1,
                    eodDeliveryPer: item.delivPer,
                    liveVolume: liveQ?.volume ?? null,
                    avg20dVolume,
                    dateOverride: quoteTime ?? renderTime,
                  })
                : null;
            const liveVolumePace =
              liveQ && session.isOpen
                ? computeTimeAdjustedVolumePace({
                    liveVolume: liveQ.volume,
                    avg20dVolume,
                    dateOverride: quoteTime ?? renderTime,
                  })
                : null;
            const sessionSetup = plan && (livePrice !== null || session.isPreMarket || session.isWeekend || session.isHoliday)
              ? evaluatePreMarketAndIntradaySetup({
                  livePrice,
                  preOpenIep: liveQ?.preOpenIep ?? null,
                  dayOpen: liveQ?.dayOpen ?? null,
                  prevClose: liveQ?.prevClose ?? (baselineCurrent ? item.closePrice : null),
                  idealEntry: plan.idealEntry,
                  stopLoss: plan.stopLoss,
                  liveVolume: liveQ?.volume ?? null,
                  avg20dVolume,
                  dateOverride: quoteTime ?? renderTime,
                  hasWeekendCatalyst: (item.weekendCatalystCount ?? 0) > 0,
                  weekendCatalystSentiment: item.weekendCatalystSentiment ?? null,
                  isSympathyPeer: Boolean(item.sympathyWatchReason),
                })
              : null;
            const isActionBlocked = isRedFlag || isResultRisk;
            const isLiveOrderUnsafe =
              isDoNotChase ||
              liveEval?.liveStance === 'STOPPED_OUT' ||
              liveEval?.liveStance === 'DO_NOT_CHASE';
            const recentNews = item.catalystsAndAnnouncements.recentItems ?? [];
            const isNewsExpanded = Boolean(expandedNewsSymbols[item.symbol]);

            const chartPlanOverride: ChartTradePlanOverride | null = plan ? {
              symbol: item.symbol,
              sourceLabel: `Swing Radar · ${loc.setupTitle}`,
              levels: {
                buyZoneLow: plan.entryLow,
                buyZoneHigh: plan.entryHigh,
                maxChaseCap:
                  item.ema21 && item.ema21 > 0
                    ? Number(
                        (
                          item.ema21 *
                          (item.setupType === 'TIGHT_BASE_BREAKOUT' ? 1.075 : 1.045)
                        ).toFixed(2)
                      )
                    : Number((plan.entryHigh * 1.015).toFixed(2)),
                stopLoss: plan.stopLoss,
                target1: plan.target1,
                target1RewardRisk: plan.riskRewardRatio,
                target2: plan.target2,
                target2RewardRisk: plan.target2RewardRisk,
                sourceLabel: `Swing Radar (${item.setupType}) · R:R at ₹${plan.idealEntry.toFixed(2)}`,
              },
            } : null;

            return (
              <div
                key={item.symbol}
                style={{ contentVisibility: 'auto', containIntrinsicSize: '0 280px' }}
                className="bg-white rounded-xl border border-slate-200 shadow-xs hover:border-slate-300 transition-all overflow-hidden"
              >
                {/* Card Header Strip */}
                <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/40">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base sm:text-lg font-bold font-mono text-slate-900">
                        {item.symbol}
                      </span>
                      {item.displayLabel && (
                        <span
                          className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${
                            item.isFno === true
                              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              : item.displayLabel === '[N500-CASH]'
                                ? 'bg-slate-100 text-slate-700 border-slate-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {item.displayLabel}
                        </span>
                      )}
                      {item.universePitStatus === 'PIT_UNVERIFIED' && (
                        <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                          PIT_UNVERIFIED
                        </span>
                      )}
                      <span className="text-xs text-slate-500 font-medium">
                        {item.companyName}
                      </span>
                      <span className="text-[11px] text-slate-400">·</span>
                      <span className="text-[11px] text-slate-600 font-medium">
                        {item.providerSector}
                      </span>
                      <span className="text-[11px] text-slate-400">·</span>
                      <span className="text-[11px] text-slate-500">
                        {item.marketCapCategory === 'LARGE_CAP'
                          ? ui.largeCap
                          : item.marketCapCategory === 'MID_CAP'
                            ? ui.midCap
                            : ui.smallCap}
                      </span>
                      <span className="text-[11px] text-slate-400">·</span>
                      <span className="text-[11px] font-mono font-semibold text-indigo-700">
                        {ui.confidenceLabel}: {item.confidenceScore}/100
                      </span>
                      {item.sectorRrgQuadrant && (
                        <>
                          <span className="text-[11px] text-slate-400">·</span>
                          <span
                            className={`text-[11px] font-medium ${
                              item.sectorRrgQuadrant === 'LEADING'
                                ? 'text-emerald-700'
                                : item.sectorRrgQuadrant === 'IMPROVING'
                                  ? 'text-blue-700'
                                  : item.sectorRrgQuadrant === 'WEAKENING'
                                    ? 'text-amber-700'
                                    : 'text-rose-700'
                            }`}
                          >
                            RRG: {item.sectorRrgQuadrant}
                            {typeof item.sectorRankDelta === 'number' && item.sectorRankDelta !== 0
                              ? ` (${item.sectorRankDelta > 0 ? `+${item.sectorRankDelta}` : item.sectorRankDelta} rank)`
                              : ''}
                          </span>
                        </>
                      )}
                    </div>

                    {item.isFno === true && item.expiryWeekReminder && (
                      <div className="text-[11px] text-amber-800 bg-amber-50/70 border border-amber-200/70 px-2 py-0.5 rounded inline-block">
                        {item.expiryWeekReminder}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {/* Primary Setup Label */}
                      <span className="font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                        {loc.setupTitle}
                      </span>

                      {/* Hybrid Bottom / Top Valuation Badge */}
                      {loc.hybridBottomBadge && (
                        <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded">
                          {loc.hybridBottomBadge}
                        </span>
                      )}
                      {loc.hybridTopBadge && (
                        <span className="text-[11px] font-semibold text-rose-800 bg-rose-100 border border-rose-300 px-2 py-0.5 rounded">
                          {loc.hybridTopBadge}
                        </span>
                      )}

                      {/* Valuation Status Badge */}
                      {item.valuationStatus === 'DEEP_VALUE' && !loc.hybridBottomBadge && (
                        <span className="text-[11px] font-medium text-teal-800 bg-teal-50 px-2 py-0.5 rounded">
                          {loc.valuationStatusLabel}
                        </span>
                      )}

                      {/* Dual-Setup Secondary Badges */}
                      {loc.secondarySetupLabels.map((secLbl) => (
                        <span
                          key={secLbl}
                          className="text-[11px] font-medium text-indigo-700 bg-white border border-indigo-200 px-2 py-0.5 rounded"
                        >
                          + {secLbl}
                        </span>
                      ))}

                      {/* Price-vs-EMA Breakout / Retest Badges */}
                      {item.priceCrossEma21 && (
                        <span className="text-[11px] font-semibold text-blue-800 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded" title="Price crossed above 21 EMA">
                          ⚡ Price &gt; 21 EMA
                        </span>
                      )}
                      {item.ema21RetestBounce && (
                        <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 px-2 py-0.5 rounded" title="21 EMA Retest Bounce entry">
                          🎯 21 EMA Retest
                        </span>
                      )}
                      {item.priceCrossEma44 && (
                        <span className="text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded" title="Price crossed above 44 EMA">
                          ⚡ Price &gt; 44 EMA
                        </span>
                      )}
                      {item.ema44RetestBounce && (
                        <span className="text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-300 px-2 py-0.5 rounded" title="44 EMA Retest Bounce entry">
                          🎯 44 EMA Retest
                        </span>
                      )}

                      {/* Stance Badge */}
                      <span
                        className={`font-semibold px-2 py-0.5 rounded ${
                          isBuyInZone
                            ? 'bg-emerald-100 text-emerald-800'
                            : isWait
                              ? 'bg-amber-100 text-amber-800'
                              : isDoNotChase
                                ? 'bg-purple-100 text-purple-800'
                                : isResultRisk
                                  ? 'bg-orange-100 text-orange-800'
                                  : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {loc.stanceLabel}
                      </span>

                      {/* Weekly Multi-Timeframe Badge */}
                      {item.weeklyAlignment && item.weeklyAlignment.weeklyTrend !== 'UNKNOWN' && (
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                            item.weeklyAlignment.weeklyTrend === 'UPTREND'
                              ? 'bg-emerald-50 text-emerald-800'
                              : item.weeklyAlignment.weeklyTrend === 'RECOVERY'
                                ? 'bg-sky-50 text-sky-800'
                                : 'bg-rose-50 text-rose-800'
                          }`}
                        >
                          {loc.weeklyTrendLabel}
                        </span>
                      )}

                      {/* Sector Leadership Badge */}
                      {item.isSectorLeader && (
                        <span className="text-[11px] font-medium text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded">
                          {ui.sectorLeaderTag}
                        </span>
                      )}

                      {/* VCP or Volume Compression Badge */}
                      {loc.vcpBadgeText ? (
                        <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                          {loc.vcpBadgeText}
                        </span>
                      ) : (
                        item.isVolumeCompressed && (
                          <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                            {loc.compressionDetail}
                          </span>
                        )
                      )}

                      {/* Geopolitical Impact Indicator */}
                      {item.geopoliticalSectorImpact && item.geopoliticalSectorImpact.bias !== 'NEUTRAL' && (
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                            item.geopoliticalSectorImpact.bias === 'BOOST'
                              ? 'bg-teal-50 text-teal-800'
                              : 'bg-rose-50 text-rose-800'
                          }`}
                        >
                          {loc.geoReason}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Price & Action Summary */}
                  <div className="flex flex-wrap sm:items-center gap-3 sm:gap-4 text-right">
                    <div>
                      <div className="text-base sm:text-lg font-bold font-mono text-slate-900">
                        ₹{item.closePrice.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </div>
                      <div
                        className={`text-xs font-semibold font-mono ${
                          typeof item.changePct === 'number' && Number.isFinite(item.changePct)
                            ? item.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {typeof item.changePct === 'number' && Number.isFinite(item.changePct)
                          ? `${item.changePct >= 0 ? '+' : ''}${item.changePct.toFixed(2)}%`
                          : 'N/A'}
                      </div>
                      {Object.hasOwn(liveQuotes, item.symbol) && (!quoteTime || (session.isOpen && livePrice === null)) && (
                        <div className="text-[11px] text-slate-500">Current quote unavailable · EOD shown</div>
                      )}
                      {livePrice !== null && (
                        <div className="text-[11px] font-mono mt-1 space-y-0.5">
                          <div>
                            <span className="text-slate-500">{ui.liveCmpLabel} </span>
                            <strong className="text-slate-900">₹{livePrice.toLocaleString('en-IN')}</strong>
                            {liveEval?.liveChangePct !== null && liveEval?.liveChangePct !== undefined && (
                              <span className={`ml-1 ${liveEval.liveChangePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                ({liveEval.liveChangePct >= 0 ? '+' : ''}{liveEval.liveChangePct.toFixed(2)}%)
                              </span>
                            )}{' '}
                            {liveEval && (
                              <span
                                className={`font-sans font-semibold px-1.5 py-0.5 rounded border text-[10px] ${liveEval.stanceColorClass}`}
                              >
                                {liveEval.stanceLabel}
                              </span>
                            )}
                          </div>
                          {(liveVolumePace?.statusBadge || liveEval?.intradayNewsFlag || liveEval?.warningNote) && (
                            <div className="font-sans text-[10px] text-slate-600 max-w-xs ml-auto">
                              {liveVolumePace?.statusBadge && (
                                <span className="font-medium text-slate-700 mr-1.5">
                                  {liveVolumePace.statusBadge}
                                </span>
                              )}
                              {(liveEval?.intradayNewsFlag || liveEval?.warningNote) && (
                                <span className="text-amber-800">
                                  {liveEval.intradayNewsFlag || liveEval.warningNote}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      {sessionSetup && (
                        <div className="text-[11px] mt-1 max-w-xs ml-auto">
                          <span
                            className={`font-semibold ${
                              sessionSetup.tone === 'emerald'
                                ? 'text-emerald-700'
                                : sessionSetup.tone === 'blue'
                                  ? 'text-blue-700'
                                  : sessionSetup.tone === 'amber'
                                    ? 'text-amber-700'
                                    : sessionSetup.tone === 'rose'
                                      ? 'text-rose-700'
                                      : 'text-slate-600'
                            }`}
                            title={sessionSetup.detail}
                          >
                            {sessionSetup.label}
                          </span>
                          {typeof liveQ?.preOpenIep === 'number' && (
                            <span className="ml-1.5 font-mono text-slate-600">
                              IEP ₹{liveQ.preOpenIep.toFixed(2)}
                              {typeof liveQ.preOpenChangePct === 'number'
                                ? ` (${liveQ.preOpenChangePct >= 0 ? '+' : ''}${liveQ.preOpenChangePct.toFixed(1)}%)`
                                : ''}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {onToggleWatchlist && (
                        <button
                          type="button"
                          onClick={() => onToggleWatchlist(item.symbol)}
                          className={`p-2 border rounded-lg transition-colors ${
                            isWatched
                              ? 'bg-amber-50 border-amber-200 text-amber-500 hover:bg-amber-100'
                              : 'bg-white border-slate-200 text-slate-500 hover:text-amber-500 hover:bg-slate-50'
                          }`}
                          title={isWatched ? ui.inWatchlist : ui.addWatchlist}
                        >
                          <Star className={`w-4 h-4 ${isWatched ? 'fill-amber-400 text-amber-500' : ''}`} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onSelectSymbol(item.symbol, chartPlanOverride)}
                        className="p-2 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                        title={ui.viewChart}
                      >
                        <BarChart3 className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          addTrackedPullbackItem({
                            symbol: item.symbol,
                            companyName: item.companyName,
                            sector: item.providerSector,
                            setupType: item.setupType,
                            discoveryPrice: item.closePrice,
                            ema21AtDiscovery: item.ema21,
                            ema44AtDiscovery: item.ema44,
                            stage: 'DISCOVERED',
                            lastClosePrice: item.closePrice,
                          });
                          setActionNotice({ text: `Added ${item.symbol} to Pullback & Retest Tracker!`, isError: false });
                          setTimeout(() => setActionNotice(null), 3000);
                        }}
                        className="p-2 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors"
                        title="Track cross and pullback retest lifecycle"
                      >
                        <Compass className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleCopyTradePlan(item)}
                        disabled={isActionBlocked || !plan}
                        className="p-2 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                        title={ui.copyPlan}
                      >
                        {copySuccess === item.symbol ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handlePaperTrade(item)}
                        disabled={
                          paperBuyingSymbol === item.symbol ||
                          isActionBlocked ||
                          isLiveOrderUnsafe ||
                          !plan ||
                          plan.suggestedQuantity <= 0
                        }
                        className={`flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
                          isBuyInZone && !isLiveOrderUnsafe
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                            : 'bg-slate-800 text-white hover:bg-slate-900'
                        }`}
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        <span>{paperBuyingSymbol === item.symbol ? ui.buying : ui.paperTrade}</span>
                        {plan && <span className="font-mono">· Auto ₹25k · {defaultPaperShares(plan.idealEntry)} {ui.shares}</span>}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Card Body */}
                <div className="p-4 sm:p-5 space-y-4 text-xs">
                  {/* Setup Context & Action Rationale */}
                  <div className="p-2.5 bg-slate-50 border border-slate-100 rounded-lg text-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <strong className="text-slate-900">{ui.setupLogicLabel}</strong> {loc.setupDescription}
                    </div>
                    <div className="text-slate-500 font-medium shrink-0">
                      {ui.rationaleLabel} <span className="text-slate-900">{loc.actionReason}</span>
                    </div>
                  </div>

                  {/* 1. Fundamental Quality & Institutional Ownership Row */}
                  <div className="space-y-1.5 border-b border-slate-100 pb-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
                      <span className="font-semibold text-slate-800">{ui.fundamentalsLabel}</span>
                      <span>
                        P/E (source):{' '}
                        <strong className="font-mono text-slate-900">
                          {typeof item.trailingPe === 'number' && Number.isFinite(item.trailingPe)
                            ? item.trailingPe.toFixed(2)
                            : 'N/A'}
                        </strong>
                      </span>
                      {typeof item.pegRatio === 'number' && Number.isFinite(item.pegRatio) && (
                        <>
                          <span>·</span>
                          <span>
                            PEG:{' '}
                            <strong className="font-mono text-slate-900">{item.pegRatio.toFixed(2)}</strong>
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span
                        className={`font-semibold ${
                          item.valuationStatus === 'DEEP_VALUE'
                            ? 'text-teal-700'
                            : item.valuationStatus === 'OVERVALUED_PEAK'
                              ? 'text-rose-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {loc.valuationStatusLabel}
                      </span>
                      <span>·</span>
                      {item.fundamentalDetails && (
                        <span>EPS ({item.fundamentalDetails.period || 'quarter'}): {item.fundamentalDetails.eps?.toFixed(2) ?? 'N/A'} · TTM EPS: {item.fundamentalDetails.ttm?.toFixed(2) ?? 'N/A'}</span>
                      )}
                      <span>ROE{item.fundamentalDetails?.roePeriod && ` (${item.fundamentalDetails.roePeriod})`}: <strong className="font-mono text-slate-900">{item.roePct !== null ? `${item.roePct.toFixed(2)}%` : 'N/A'}</strong></span>
                      <span>·</span>
                      <span>ROCE{item.fundamentalDetails?.rocePeriod && ` (${item.fundamentalDetails.rocePeriod})`}: <strong className="font-mono text-slate-900">{typeof item.rocePct === 'number' && Number.isFinite(item.rocePct) ? `${item.rocePct.toFixed(2)}%` : 'N/A'}</strong></span>
                      <span>·</span>
                      <span>D/E: <strong className="font-mono text-slate-900">{typeof item.debtToEquity === 'number' && Number.isFinite(item.debtToEquity) ? item.debtToEquity.toFixed(2) : 'N/A'}</strong></span>
                      {item.isDebtFree && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-700 font-medium">{ui.debtFree}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>Pledge: <strong className="font-mono text-slate-900">{typeof item.promoterPledgePct === 'number' && Number.isFinite(item.promoterPledgePct)
                        ? `${item.promoterPledgePct.toFixed(1)}%`
                        : 'N/A'}</strong></span>
                      <span>·</span>
                      <span className="text-slate-500">{loc.fundamentalSummary}</span>
                    </div>

                    {item.ownership && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-700">
                          {ui.ownershipLabel}
                          {item.ownership.latestQuarterLabel ? ` (${item.ownership.latestQuarterLabel})` : ''}
                        </span>
                        <span>
                          {ui.promoterShort}:{' '}
                          <strong className="font-mono text-slate-900">
                            {item.ownership.promoterPct !== null ? `${item.ownership.promoterPct.toFixed(2)}%` : 'N/A'}
                          </strong>
                          {item.ownership.promoterDeltaPct !== null && (
                            <span className={`font-mono ml-0.5 ${item.ownership.promoterDeltaPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              ({item.ownership.promoterDeltaPct >= 0 ? '+' : ''}{item.ownership.promoterDeltaPct.toFixed(2)} pp)
                            </span>
                          )}
                        </span>
                        <span>·</span>
                        <span>
                          {ui.fiiShort}:{' '}
                          <strong className="font-mono text-slate-900">
                            {item.ownership.fiiPct !== null ? `${item.ownership.fiiPct.toFixed(2)}%` : 'N/A'}
                          </strong>
                          {item.ownership.fiiDeltaPct !== null && (
                            <span className={`font-mono ml-0.5 ${item.ownership.fiiDeltaPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              ({item.ownership.fiiDeltaPct >= 0 ? '+' : ''}{item.ownership.fiiDeltaPct.toFixed(2)} pp)
                            </span>
                          )}
                        </span>
                        <span>·</span>
                        <span>
                          {ui.diiShort}:{' '}
                          <strong className="font-mono text-slate-900">
                            {item.ownership.diiPct !== null ? `${item.ownership.diiPct.toFixed(2)}%` : 'N/A'}
                          </strong>
                          {item.ownership.diiDeltaPct !== null && (
                            <span className={`font-mono ml-0.5 ${item.ownership.diiDeltaPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              ({item.ownership.diiDeltaPct >= 0 ? '+' : ''}{item.ownership.diiDeltaPct.toFixed(2)} pp)
                            </span>
                          )}
                        </span>
                        <span>·</span>
                        <span>
                          {ui.mfShort}:{' '}
                          <strong className="font-mono text-slate-900">
                            {item.ownership.mfPct !== null ? `${item.ownership.mfPct.toFixed(2)}%` : 'N/A'}
                          </strong>
                          {item.ownership.mfDeltaPct !== null && (
                            <span className={`font-mono ml-0.5 ${item.ownership.mfDeltaPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              ({item.ownership.mfDeltaPct >= 0 ? '+' : ''}{item.ownership.mfDeltaPct.toFixed(2)} pp)
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* 2. Technical Action, RS (1M/3M), Sector Rank, Weekly EMA20 & Backtest Indicators */}
                  <div className="space-y-1.5 border-b border-slate-100 pb-3">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
                      <span className="font-semibold text-slate-800">{ui.priceVolumeLabel}</span>
                      <span>RVOL: <strong className="font-mono text-slate-900">{item.rvol !== null ? `${item.rvol.toFixed(2)}x` : 'N/A'}</strong></span>
                      <span>·</span>
                      <span>Delivery: <strong className="font-mono text-slate-900">{item.delivPer !== null ? `${item.delivPer.toFixed(2)}%` : 'N/A'}</strong></span>
                      <span>·</span>
                      <span>
                        Category:{' '}
                        <strong className="text-indigo-700">
                          {item.deliveryCategory === 'A_AND_B'
                            ? ui.delivCatAB
                            : item.deliveryCategory === 'A_ONLY'
                              ? ui.delivCatA
                              : item.deliveryCategory === 'B_ONLY'
                                ? ui.delivCatB
                                : item.deliveryCategory === 'WAIT_FOR_DATA'
                                  ? 'WAIT_FOR_DATA'
                                  : ui.delivCatOther}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>{ui.delivExpansion} <strong className="font-mono text-slate-900">{item.delivQtyRatio !== null ? `${item.delivQtyRatio.toFixed(2)}x` : 'N/A'}</strong></span>
                      <span>·</span>
                      <span>CLV: <strong className="font-mono text-slate-900">{item.clv !== null ? item.clv.toFixed(2) : 'N/A'}</strong></span>
                      <span>·</span>
                      {item.valid30dSessions != null && (
                        <span>{deliveryWindowText(item)}</span>
                      )}
                      <span>EMA44 <strong>{item.ema44?.toFixed(2) ?? '—'}</strong></span>
                      <span>RSI14: <strong className={`font-mono ${typeof item.rsi14 === 'number' && Number.isFinite(item.rsi14) && item.rsi14 > 75 ? 'text-rose-700' : 'text-slate-900'}`}>{item.rsi14 !== null && Number.isFinite(item.rsi14) ? item.rsi14.toFixed(2) : 'N/A'}</strong></span>
                      {item.distFromEma21Pct !== null && Number.isFinite(item.distFromEma21Pct) && (
                        <>
                          <span>·</span>
                          <span>{ui.distanceEma21} <strong className={`font-mono ${item.distFromEma21Pct >= 7 ? 'text-rose-700' : 'text-slate-900'}`}>{item.distFromEma21Pct >= 0 ? '+' : ''}{item.distFromEma21Pct.toFixed(1)}%</strong></span>
                        </>
                      )}
                      {(item.overextensionFlag === 'OVEREXTENDED_NO_CHASE' ||
                        (item.overextensionFlag === undefined &&
                          ((typeof item.rsi14 === 'number' && Number.isFinite(item.rsi14) && item.rsi14 > 75) ||
                            (typeof item.distFromEma21Pct === 'number' && Number.isFinite(item.distFromEma21Pct) && item.distFromEma21Pct >= 7)))) && (
                        <span
                          className="ml-0.5 font-sans text-[10px] font-semibold uppercase tracking-wide text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded"
                          title="Read-only chase-risk warning (RSI14 > 75 ya EMA21 gap >= +7%). confidenceScore aur SL/T1/T2 unchanged."
                        >
                          [OVEREXTENDED · Chase Risk]
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        {ui.rs1mShort}{' '}
                        <strong className={`font-mono ${typeof item.rs1mPct === 'number' && Number.isFinite(item.rs1mPct) ? item.rs1mPct >= 0 ? 'text-emerald-700' : 'text-rose-700' : 'text-slate-500'}`}>
                          {item.rs1mPct !== null && item.rs1mPct !== undefined
                            ? `${item.rs1mPct >= 0 ? '+' : ''}${item.rs1mPct.toFixed(1)}%`
                            : 'N/A'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        {ui.rs3mShort}{' '}
                        <strong className={`font-mono ${typeof item.rs3mPct === 'number' && Number.isFinite(item.rs3mPct) ? item.rs3mPct >= 0 ? 'text-emerald-700' : 'text-rose-700' : 'text-slate-500'}`}>
                          {item.rs3mPct !== null && item.rs3mPct !== undefined
                            ? `${item.rs3mPct >= 0 ? '+' : ''}${item.rs3mPct.toFixed(1)}%`
                            : 'N/A'}
                        </strong>
                      </span>
                      {item.sectorRank !== null && item.sectorRank !== undefined && item.sectorTotal && (
                        <>
                          <span>·</span>
                          <span>
                            {ui.sectorRankLabel}{' '}
                            <strong className="font-mono text-slate-900">
                              #{item.sectorRank}/{item.sectorTotal}
                            </strong>
                          </span>
                        </>
                      )}
                      {item.weeklyAlignment && item.weeklyAlignment.weeklyEma20 !== null && (
                        <>
                          <span>·</span>
                          <span>
                            {ui.weeklyEma20Label}{' '}
                            <strong className="font-mono text-slate-900">
                              ₹{item.weeklyAlignment.weeklyEma20.toLocaleString('en-IN')}
                            </strong>
                          </span>
                        </>
                      )}
                      {item.historicalBacktest && (
                        <>
                          <span>·</span>
                          <span>
                            {ui.winRateLabel}{' '}
                            {item.historicalBacktest.status === 'VERIFIED' && item.historicalBacktest.winRatePct !== null ? (
                              (() => {
                                const btLowSample =
                                  item.historicalBacktest.sampleFlag === 'LOW_SAMPLE' ||
                                  item.historicalBacktest.sampleCount < 20;
                                return (
                                  <strong
                                    className={`font-mono ${btLowSample ? 'text-amber-700' : 'text-emerald-700'}`}
                                    title={
                                      btLowSample
                                        ? 'LOW_SAMPLE (n < 20) — no confidence boost applied'
                                        : undefined
                                    }
                                  >
                                    {item.historicalBacktest.winRatePct.toFixed(0)}% ({item.historicalBacktest.sampleCount} {ui.samplesShort}
                                    {item.historicalBacktest.avgReturn10dPct !== null
                                      ? ` · ${item.historicalBacktest.avgReturn10dPct >= 0 ? '+' : ''}${item.historicalBacktest.avgReturn10dPct.toFixed(1)}%`
                                      : ''})
                                    {btLowSample && (
                                      <span className="ml-1 font-sans text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                                        [LOW_SAMPLE]
                                      </span>
                                    )}
                                  </strong>
                                );
                              })()
                            ) : (
                              <span className="text-slate-400">{ui.insufficientData}</span>
                            )}
                          </span>
                        </>
                      )}
                      {item.historicalBacktest?.catalystWinRatePct !== null &&
                        item.historicalBacktest?.catalystWinRatePct !== undefined && (
                        <>
                          <span>·</span>
                          <span>
                            {ui.catalystWinLabel}{' '}
                            {(() => {
                              const catSamples =
                                typeof item.historicalBacktest.catalystSamples === 'number' &&
                                Number.isFinite(item.historicalBacktest.catalystSamples) &&
                                item.historicalBacktest.catalystSamples > 0
                                  ? item.historicalBacktest.catalystSamples
                                  : null;
                              const catUnverified =
                                item.historicalBacktest.catalystSampleFlag === 'UNVERIFIED' ||
                                catSamples === null;
                              const catLowSample =
                                !catUnverified &&
                                (item.historicalBacktest.catalystSampleFlag === 'LOW_SAMPLE' ||
                                  catSamples < 20);
                              return (
                                <strong
                                  className={`font-mono ${
                                    catUnverified || catLowSample ? 'text-amber-700' : 'text-indigo-700'
                                  }`}
                                  title={
                                    catUnverified
                                      ? 'UNVERIFIED: catalyst sample count missing/unavailable — do not treat as statistical proof'
                                      : catLowSample
                                        ? 'LOW_SAMPLE (n < 20) — no confidence boost applied'
                                        : undefined
                                  }
                                >
                                  {item.historicalBacktest.catalystWinRatePct.toFixed(0)}%
                                  {catSamples !== null ? ` (n=${catSamples})` : ''}
                                  {catUnverified && (
                                    <span className="ml-1 font-sans text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                                      [UNVERIFIED]
                                    </span>
                                  )}
                                  {catLowSample && (
                                    <span className="ml-1 font-sans text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                                      [LOW_SAMPLE]
                                    </span>
                                  )}
                                </strong>
                              );
                            })()}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 3. Layer 5 — Exact Trade Plan Box & 3-Stage Exit Playbook */}
                  <div className="bg-indigo-50/40 border border-indigo-100 rounded-lg p-3.5 space-y-2.5">
                    {plan ? (
                      <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-indigo-950 font-semibold text-xs">
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3.5 h-3.5 text-indigo-600" />
                        {`${plan.riskPctUsed ?? riskPct}% ${ui.exactPlanRiskPrefix} ₹${portfolioCapital.toLocaleString('en-IN')}`}
                      </span>
                      <span className="text-[11px] text-indigo-700 font-normal">
                        {ui.holdingHorizonLabel} <strong className="font-medium text-indigo-900">{ui.holdingWindowValue}</strong>
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 pt-1 font-mono">
                      {/* Entry Zone */}
                      <div className="bg-white p-2.5 rounded border border-indigo-100/80">
                        <div className="text-[10px] font-sans font-medium text-slate-500 uppercase">{ui.entryZone}</div>
                        <div className="text-xs sm:text-sm font-bold text-slate-900 mt-0.5">
                          ₹{plan.entryLow} – ₹{plan.entryHigh}
                        </div>
                        <div className="text-[10px] text-slate-500 font-sans">{ui.ideal} ₹{plan.idealEntry}</div>
                      </div>

                      {/* Stop Loss */}
                      <div className="bg-white p-2.5 rounded border border-rose-100">
                        <div className="text-[10px] font-sans font-medium text-rose-600 uppercase">{ui.stopLoss}</div>
                        <div className="text-xs sm:text-sm font-bold text-rose-700 mt-0.5">
                          ₹{plan.stopLoss}
                        </div>
                        <div className="text-[10px] text-rose-500 font-sans">
                          {ui.riskPerShare} ₹{plan.riskPerShare}/sh
                        </div>
                      </div>

                      {/* Target 1 */}
                      <div className="bg-white p-2.5 rounded border border-emerald-100">
                        <div className="text-[10px] font-sans font-medium text-emerald-700 uppercase">{ui.target1}</div>
                        <div className="text-xs sm:text-sm font-bold text-emerald-700 mt-0.5">
                          ₹{plan.target1}
                        </div>
                        <div className="text-[10px] text-emerald-600 font-sans">{ui.reward2}</div>
                      </div>

                      {/* Target 2 */}
                      <div className="bg-white p-2.5 rounded border border-emerald-100">
                        <div className="text-[10px] font-sans font-medium text-emerald-700 uppercase">{ui.target2}</div>
                        <div className="text-xs sm:text-sm font-bold text-emerald-700 mt-0.5">
                          ₹{plan.target2}
                        </div>
                        <div className="text-[10px] text-emerald-600 font-sans">
                          {Math.abs(plan.target2RewardRisk - 3) < 0.01
                            ? ui.reward3
                            : `1:${plan.target2RewardRisk.toFixed(2)} R:R`}
                        </div>
                      </div>

                      {/* Target 3 (Extended Rally) */}
                      <div className="bg-white p-2.5 rounded border border-emerald-100">
                        <div className="text-[10px] font-sans font-medium text-emerald-700 uppercase">{ui.target3}</div>
                        <div className="text-xs sm:text-sm font-bold text-emerald-700 mt-0.5">
                          ₹{plan.target3}
                        </div>
                        <div className="text-[10px] text-emerald-600 font-sans">{ui.reward45}</div>
                      </div>

                      {/* Position Size */}
                      <div className="bg-white p-2.5 rounded border border-indigo-100/80">
                        <div className="text-[10px] font-sans font-medium text-slate-500 uppercase">
                          {plan.riskPctUsed ?? riskPct}% {ui.riskQty}
                        </div>
                        <div className="text-xs sm:text-sm font-bold text-slate-900 mt-0.5">
                          {plan.suggestedQuantity} {ui.shares}
                        </div>
                        <div className="text-[10px] text-slate-500 font-sans">
                          {plan.maxRiskInr !== undefined
                            ? `Actual Risk ₹${plan.maxRiskInr.toLocaleString('en-IN')}`
                            : ui.maxRiskNote}
                          {plan.positionSizeMultiplier !== undefined &&
                            plan.positionSizeMultiplier <= 0
                            ? ` · ${ui.cashProtectionQtyNote}`
                            : plan.positionSizeMultiplier !== undefined &&
                                plan.positionSizeMultiplier < 1
                              ? ` · ${Math.round(plan.positionSizeMultiplier * 100)}% ${ui.regimeScaleTag} (${plan.baseSuggestedQuantity ?? plan.suggestedQuantity} → ${plan.suggestedQuantity})`
                              : null}
                        </div>
                      </div>

                      {/* Capital Required */}
                      <div className="bg-white p-2.5 rounded border border-indigo-100/80">
                        <div className="text-[10px] font-sans font-medium text-slate-500 uppercase">{ui.capitalReq}</div>
                        <div className="text-xs sm:text-sm font-bold text-slate-900 mt-0.5">
                          ₹{plan.capitalRequired.toLocaleString('en-IN')}
                        </div>
                        <div className="text-[10px] text-slate-500 font-sans">{ui.maxPosNote}</div>
                      </div>
                    </div>

                    {/* 3-Stage Exit & Trailing Stop-Loss Playbook */}
                    {plan.exitPlaybook && plan.exitPlaybook.length > 0 && (
                      <div className="bg-white/85 rounded border border-indigo-100 p-2.5 space-y-1.5 font-sans">
                        <div className="text-[11px] font-semibold text-indigo-950">
                          {ui.exitPlaybookTitle}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          {plan.exitPlaybook.map((step) => (
                            <div
                              key={step.stage}
                              className="text-[11px] bg-slate-50/80 border border-slate-100 rounded px-2.5 py-1.5 flex flex-col gap-0.5"
                            >
                              <div className="flex items-center justify-between font-semibold text-slate-800">
                                <span>
                                  {ui.stageWord} {step.stage} ({step.rewardLabel})
                                </span>
                                <span className="font-mono text-emerald-700">₹{step.triggerPrice}</span>
                              </div>
                              <div className="text-slate-600">
                                {ui.sellWord}: <strong className="text-slate-900">{step.sellPct}%</strong> · {ui.trailSlToWord}{' '}
                                <span className="font-medium text-indigo-800">{step.trailStopTo}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="text-[11px] text-indigo-900 bg-white/70 p-2 rounded border border-indigo-100 flex items-center justify-between font-sans">
                      <span><strong>{ui.pyramidingLabel}</strong> {loc.scaleInNote}</span>
                    </div>
                    </>
                    ) : (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                        Trade plan unavailable: validated ATR(14) or required EMA inputs are missing. No entry, stop-loss, target, or position size is generated.
                      </div>
                    )}
                  </div>

                  {/* 4. Layer 4 Guardrails: Upcoming Result, Announcements & Expandable Clickable News */}
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.upcomingResult && Boolean(loc.upcomingResultNote) && (
                          <div
                            className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 ${
                              item.upcomingResult.isImminentRisk
                                ? 'bg-amber-100 text-amber-900 font-semibold'
                                : item.upcomingResult.isPreResultTailwind
                                  ? 'bg-emerald-50 text-emerald-900'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {item.upcomingResult.isImminentRisk ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                            ) : item.upcomingResult.isPreResultTailwind ? (
                              <Flame className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Calendar className="w-3.5 h-3.5 text-slate-500" />
                            )}
                            <span>{loc.upcomingResultNote}</span>
                          </div>
                        )}

                        {item.catalystsAndAnnouncements.hasPositiveOrderWin && (
                          <div className="px-2.5 py-1 bg-blue-50 text-blue-900 rounded-md flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />
                            <span>{ui.catalystLabel} {item.catalystsAndAnnouncements.orderWins[0]}</span>
                          </div>
                        )}

                        {item.catalystsAndAnnouncements.positiveCatalysts.length > 0 &&
                          item.catalystsAndAnnouncements.positiveCatalysts[0] !==
                            item.catalystsAndAnnouncements.orderWins[0] && (
                          <div className="px-2.5 py-1 bg-sky-50 text-sky-900 rounded-md flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-sky-600" />
                            <span>{ui.positiveNewsLabel} {item.catalystsAndAnnouncements.positiveCatalysts[0]}</span>
                          </div>
                        )}

                        {item.catalystsAndAnnouncements.hasRedFlagRisk && (
                          <div className="px-2.5 py-1 bg-rose-100 text-rose-900 rounded-md flex items-center gap-1.5 font-semibold">
                            <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                            <span>{ui.alertLabel} {item.catalystsAndAnnouncements.riskWarnings[0]}</span>
                          </div>
                        )}

                        {item.weekendCatalystHeadline && (
                          <div className="text-[11px] text-slate-700">
                            <span
                              className={`font-semibold ${
                                item.weekendCatalystSentiment === 'NEGATIVE'
                                  ? 'text-rose-700'
                                  : item.weekendCatalystSentiment === 'POSITIVE'
                                    ? 'text-emerald-700'
                                    : 'text-blue-700'
                              }`}
                            >
                              Weekend/Live Filing ({item.weekendCatalystCount ?? 1}):
                            </span>{' '}
                            {item.weekendCatalystHeadline}
                          </div>
                        )}

                        {item.sympathyWatchReason && (
                          <div className="text-[11px] text-blue-800 font-medium">
                            Monday Sympathy Watch: {item.sympathyWatchReason}
                          </div>
                        )}

                        {recentNews.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedNewsSymbols((prev) => ({
                                ...prev,
                                [item.symbol]: !prev[item.symbol],
                              }))
                            }
                            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md flex items-center gap-1.5 font-medium transition-colors"
                          >
                            <Newspaper className="w-3.5 h-3.5 text-slate-600" />
                            <span>
                              {isNewsExpanded ? ui.hideNewsBtn : `${ui.newsAnnouncementsBtn} (${recentNews.length})`}
                            </span>
                            {isNewsExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-slate-500">
                        <button
                          type="button"
                          onClick={() => {
                            if (isActionBlocked || !plan) return;
                            onSendToRisk(item.symbol, plan.idealEntry, plan.stopLoss, plan.target1, {
                              capital: portfolioCapital,
                              riskPct: plan.riskPctUsed ?? riskPct,
                              radarShares: plan.suggestedQuantity,
                            });
                          }}
                          disabled={loading || isActionBlocked || !plan}
                          className="text-xs text-indigo-600 hover:text-indigo-800 font-medium hover:underline disabled:opacity-45 disabled:cursor-not-allowed disabled:no-underline flex items-center gap-1"
                        >
                          {ui.adjustRiskSizer}
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {isNewsExpanded && (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                        {recentNews.length === 0 ? (
                          <div className="text-[11px] text-slate-500">{ui.noRecentNews}</div>
                        ) : (
                          recentNews.map((art, idx) => (
                            <div
                              key={`${art.dateIso}-${idx}`}
                              className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 pb-1.5 last:pb-0 border-b last:border-b-0 border-slate-200/70 text-[11px]"
                            >
                              <div className="flex items-start gap-2">
                                <span className="font-mono text-slate-500 shrink-0">{art.dateIso}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded font-medium shrink-0 ${
                                    art.kind === 'ANNOUNCEMENT'
                                      ? 'bg-indigo-50 text-indigo-700'
                                      : art.kind === 'BULK_BLOCK_DEAL'
                                        ? 'bg-amber-50 text-amber-800'
                                        : 'bg-sky-50 text-sky-700'
                                  }`}
                                >
                                  {art.kind === 'ANNOUNCEMENT'
                                    ? ui.kindAnnouncement
                                    : art.kind === 'BULK_BLOCK_DEAL'
                                      ? ui.kindBulkDeal
                                      : ui.kindNews}
                                </span>
                                {art.url ? (
                                  <a
                                    href={art.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-slate-800 hover:text-indigo-700 font-medium inline-flex items-center gap-1 hover:underline"
                                  >
                                    <span>{art.title}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                ) : (
                                  <span className="text-slate-800 font-medium">{art.title}</span>
                                )}
                              </div>
                              <span className="text-slate-400 shrink-0">{art.source}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
};
