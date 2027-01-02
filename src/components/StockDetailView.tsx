import { deliveryWindowText } from '../utils/screenerDisplay';
import { safeExternalHttpsUrl } from '../utils/safeExternalUrl';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Calculator,
  CheckCircle2,
  FileText,
  ExternalLink,
  GitCompareArrows,
  Info,
  Newspaper,
  RefreshCw,
  Search,
  ShoppingCart,
  Sparkles,
  Star,
  TrendingUp,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  BotStockAnalysis,
  GeminiResearchResult,
  LiveStockQuote,
  StockCatalystProfile,
  StockDetailData,
  StockLiveNewsResponse,
} from '../types/trading';
import { classifyBurstPowerProfile } from '../utils/burstPowerProfile';
import { formatMarketCapCr, getCapBadgeClass, getCapLabel } from '../utils/marketCap';
import { resolveStockQuotePresentation } from '../utils/liveQuoteDisplay';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe, parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import { matchesStockSymbol, selectStockDetailInputs } from '../utils/stockDetailSelection';
import { createLatestSymbolLoader } from '../utils/latestSymbolLoader';
import { computeIntrinsicValuationSnapshot } from '../utils/intrinsicValuation';
import { StockBacktestCard } from './StockBacktestCard';
import { InstitutionalFlowChart } from './InstitutionalFlowChart';
import { UTurnStrategyMonitor } from './UTurnStrategyMonitor';
import { FundamentalAuditTable } from './FundamentalAuditTable';
import { SwingTierSpecPanel } from './SwingTierSpecPanel';
import { UpcomingEventsNewsPanel } from './UpcomingEventsNewsPanel';
import { QuarterlyEpsValuationPanel } from './QuarterlyEpsValuationPanel';
import { TrendStrengthCard } from './TrendStrengthCard';
import { TradeJournalPanel } from './TradeJournalPanel';
import { BotStockAuditCard } from './BotStockAuditCard';
import { PaperTradingPanel } from './PaperTradingPanel';
import { StockComparisonPanel } from './StockComparisonPanel';
import { PeerCorrelationMatrixCard } from './PeerCorrelationMatrixCard';
import { DividendHistoryChartCard } from './DividendHistoryChartCard';
import { PriceAlertPanel } from './PriceAlertPanel';
import { CatalystNewsCard } from './CatalystNewsCard';
import { RsiDivergenceCard } from './RsiDivergenceCard';
import { StockDecisionBrief } from './StockDecisionBrief';
import { AiSetupIntelligenceCard } from './AiSetupIntelligenceCard';
import { NewsCatalystAndBrokerBar } from './NewsCatalystAndBrokerBar';
import { FiiDiiMfOwnershipCard } from './FiiDiiMfOwnershipCard';
import { BhavcopyCandlestickChart } from './BhavcopyCandlestickChart';
import { StockSymbolSearchInput } from './StockSymbolSearchInput';
import { BrainMemoryBadge } from './BrainMemoryBadge';
import type { StockSuggestionItem } from '../utils/stockSuggestions';
import { executePaperBuy, getOpenVaultSymbolCounts } from '../utils/paperTradeClient';
import { deriveStockActionPlan, isValidLongRiskPlan } from '../utils/stockActionPlan';
import { deliveryPlotSegments, fromStockActionPlan, mergeLiveProvisionalCandle, selectLatestTradedSeriesHistory, type ChartTradePlanOverride } from '../utils/bhavcopyChartData';
import { deriveStockChartZones, findLocalSwingSupport, findLocalSwingResistance } from '../utils/chartZones';
import { calculateWilderAtrSeries } from '../utils/wilderAtr';
import {
  detectRsiDivergences,
  type RsiDivergenceSignal,
} from '../utils/rsiDivergence';
import {
  evaluatePriceAlerts,
  loadPriceAlerts,
  PRICE_ALERTS_STORAGE_KEY,
  PRICE_ALERTS_UPDATED_EVENT,
} from '../utils/priceAlerts';
import {
  computeQuickPositionSizing,
  loadSavedRiskProfile,
  RISK_PROFILE_STORAGE_KEY,
  RISK_PROFILE_UPDATED_EVENT,
  saveRiskProfile,
} from '../utils/riskCalculatorPrefill';

type DetailSectionTab = 'SETUP' | 'FUNDAMENTALS' | 'NEWS_PEERS' | 'EXECUTION';

interface StockDetailViewProps {
  symbol: string;
  onSelectSymbol: (symbol: string) => void;
  onSendToRisk: (symbol: string, entryPrice: number, stopLoss: number, targetPrice?: number | null) => void;
  chartPlanOverride?: ChartTradePlanOverride | null;
  onAskAiResearch?: (symbol: string) => void;
  isStarred?: boolean;
  onToggleWatchlist?: (symbol: string) => void;
  externalRefreshSeq?: number;
}

export const StockDetailView: React.FC<StockDetailViewProps> = ({
  symbol,
  onSelectSymbol,
  onSendToRisk,
  chartPlanOverride = null,
  onAskAiResearch,
  isStarred = false,
  onToggleWatchlist,
  externalRefreshSeq = 0,
}) => {
  const [searchInput, setSearchInput] = useState(symbol);
  const [detailResponse, setData] = useState<StockDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const [fundFetching, setFundFetching] = useState(false);
  const [fundNotice, setFundNotice] = useState<string | null>(null);

  const [useSearchGrounding, setUseSearchGrounding] = useState(true);
  const [geminiLoading, setGeminiLoading] = useState(false);
  const [geminiError, setGeminiError] = useState<string | null>(null);
  const [researchResponse, setGeminiReport] = useState<GeminiResearchResult | null>(null);

  const geminiReport = matchesStockSymbol(symbol, researchResponse?.symbol) ? researchResponse : null;

  const [catalystResponse, setCatalystData] = useState<StockCatalystProfile | null>(null);
  const catalystData = catalystResponse?.symbol.trim().toUpperCase() === symbol.trim().toUpperCase() ? catalystResponse : null;
  const [catalystLoading, setCatalystLoading] = useState(false);
  const [catalystError, setCatalystError] = useState<string | null>(null);

  const [stockNewsResponse, setStockNews] = useState<StockLiveNewsResponse | null>(null);
  const stockNews = stockNewsResponse?.symbol.trim().toUpperCase() === symbol.trim().toUpperCase() ? stockNewsResponse : null;
  const [stockNewsLoading, setStockNewsLoading] = useState(false);
  const [stockNewsError, setStockNewsError] = useState<string | null>(null);

  const [quoteResponse, setLiveQuote] = useState<LiveStockQuote | null>(null);
  const { data, liveQuote } = selectStockDetailInputs(symbol, detailResponse, quoteResponse);
  const [liveQuoteLoading, setLiveQuoteLoading] = useState(false);
  const [liveQuoteError, setLiveQuoteError] = useState<string | null>(null);
  const [liveQuoteCheckedAtIso, setLiveQuoteCheckedAtIso] = useState<string | null>(null);
  const [paperSeq, setPaperSeq] = useState(0);
  const [paperBuying, setPaperBuying] = useState(false);
  const [paperNotice, setPaperNotice] = useState<string | null>(null);
  const [botResponse, setBotAnalysis] = useState<BotStockAnalysis | null>(null);
  const botAnalysis = matchesStockSymbol(symbol, botResponse?.symbol) ? botResponse : null;
  const [showBurstTooltip, setShowBurstTooltip] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [alertPanelOpen, setAlertPanelOpen] = useState(false);
  const [symbolAlertCount, setSymbolAlertCount] = useState(0);
  const [selectedDivergenceId, setSelectedDivergenceId] = useState<string | null>(null);
  const [activeSectionTab, setActiveSectionTab] = useState<DetailSectionTab>('SETUP');
  const [chartOverlayMode, setChartOverlayMode] = useState<
    'CANDLESTICK' | 'PRICE_DELIV' | 'VOLATILITY_ATR' | 'RSI_DIVERGENCE'
  >('CANDLESTICK');
  const [preferOverridePlan, setPreferOverridePlan] = useState(true);
  const [quickRiskProfile, setQuickRiskProfile] = useState(() => loadSavedRiskProfile());
  const [quickSizingSource, setQuickSizingSource] = useState<'ACTION_PLAN' | 'VALUATION_ZONE'>('ACTION_PLAN');

  useEffect(() => {
    setPreferOverridePlan(true);
  }, [symbol, chartPlanOverride]);

  useEffect(() => {
    const syncProfile = () => setQuickRiskProfile(loadSavedRiskProfile());
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === RISK_PROFILE_STORAGE_KEY) syncProfile();
    };
    window.addEventListener(RISK_PROFILE_UPDATED_EVENT, syncProfile);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(RISK_PROFILE_UPDATED_EVENT, syncProfile);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const chartHistory = useMemo(
    () => (data ? selectLatestTradedSeriesHistory(data.history) : []),
    [data?.history]
  );

  const [expiredChartQuote, setExpiredChartQuote] = useState<LiveStockQuote | null>(null);
  const chartHistoryWithLiveCandle = useMemo(
    () => mergeLiveProvisionalCandle(chartHistory, liveQuote === expiredChartQuote ? null : liveQuote).history,
    [chartHistory, liveQuote, expiredChartQuote]
  );

  // Remove an expired provisional candle even when the user leaves this chart
  // open. This only rechecks local evidence; it does not poll any data provider.
  useEffect(() => {
    if (!liveQuote || liveQuote === expiredChartQuote ||
        !chartHistoryWithLiveCandle.some(bar => bar.isLiveProvisional)) return;
    const check = () => {
      if (!mergeLiveProvisionalCandle(chartHistory, liveQuote).provisionalBar) {
        setExpiredChartQuote(liveQuote);
      }
    };
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [chartHistory, chartHistoryWithLiveCandle, liveQuote, expiredChartQuote]);

  const rsiDivergence = useMemo(
    () => (chartHistory.length > 0 ? detectRsiDivergences(chartHistory) : null),
    [chartHistory]
  );

  const burstProfile = useMemo(
    () => (botAnalysis ? classifyBurstPowerProfile(botAnalysis.phase4Movement) : null),
    [botAnalysis]
  );

  const quotePresentation = useMemo(
    () =>
      data
        ? resolveStockQuotePresentation({
            eodClose: data.summary.closePrice,
            eodChangePct: data.summary.changePct,
            eodDate: data.summary.latestDate,
            liveQuote,
            liveQuoteError,
            lastCheckedIso: liveQuoteCheckedAtIso,
          })
        : null,
    [data, liveQuote, liveQuoteError, liveQuoteCheckedAtIso]
  );

  const activeReferencePrice = useMemo(
    () => quotePresentation?.displayPrice ?? data?.summary.closePrice ?? null,
    [quotePresentation, data]
  );

  const intrinsicValuation = useMemo(
    () =>
      computeIntrinsicValuationSnapshot({
        closePrice: activeReferencePrice ?? data?.summary.closePrice ?? null,
        fundamentals: data?.fundamentals ?? null,
      }),
    [activeReferencePrice, data]
  );

  const actionPlan = useMemo(
    () =>
      data
        ? deriveStockActionPlan(
            data.summary,
            quotePresentation?.livePriceForActionPlan ?? null,
            data.summary.catalystWinRate ?? null
          )
        : null,
    [data, quotePresentation]
  );

  const activeOverride =
    chartPlanOverride &&
    data &&
    chartPlanOverride.symbol.toUpperCase() === data.summary.symbol.toUpperCase()
      ? chartPlanOverride
      : null;

  const chartSR = botAnalysis && data && botAnalysis.symbol === data.summary.symbol &&
    botAnalysis.asOfDate === data.summary.latestDate &&
    (!botAnalysis.series || botAnalysis.series === data.summary.series)
      ? botAnalysis.periodicAnalysis.supportResistance : null;

  const localSR = useMemo(() => {
    if (!data || !chartHistory || chartHistory.length < 5) return null;
    const close = activeReferencePrice ?? data.summary.closePrice;
    if (!close || close <= 0) return null;
    return {
      nearestSupport: findLocalSwingSupport(close, chartHistory),
      nearestResistance: findLocalSwingResistance(close, chartHistory),
    };
  }, [data, chartHistory, activeReferencePrice]);

  const effectiveSupport = chartSR?.nearestSupport ?? localSR?.nearestSupport ?? null;
  const effectiveResistance = chartSR?.nearestResistance ?? localSR?.nearestResistance ?? null;

  const valuationZones = useMemo(() => {
    if (!data) return null;
    return deriveStockChartZones({
      summary: data.summary,
      fundamentals: data.fundamentals,
      history: chartHistory,
      nearestSupport: effectiveSupport,
      nearestResistance: effectiveResistance,
    });
  }, [data, chartHistory, effectiveSupport, effectiveResistance]);

  const candlestickLevels = useMemo(
    () =>
      activeOverride && preferOverridePlan
        ? activeOverride.levels
        : fromStockActionPlan(actionPlan),
    [activeOverride, preferOverridePlan, actionPlan]
  );

  const actionPlanSizingInputs = useMemo(() => {
    if (
      actionPlan &&
      isValidLongRiskPlan(actionPlan) &&
      actionPlan.refPrice !== null &&
      actionPlan.stopLoss !== null &&
      actionPlan.targetPrice !== null
    ) {
      return {
        label: 'Active Trade Plan',
        entryPrice: actionPlan.refPrice,
        stopLoss: actionPlan.stopLoss,
        targetPrice: actionPlan.target1Price ?? actionPlan.targetPrice,
      };
    }
    return null;
  }, [actionPlan]);

  const valuationZoneSizingInputs = useMemo(() => {
    if (!valuationZones || activeReferencePrice === null) return null;
    const entryPrice = Number(activeReferencePrice.toFixed(2));
    const zoneStop =
      entryPrice > valuationZones.supportZone.low
        ? valuationZones.supportZone.low
        : Number((valuationZones.supportZone.low * 0.96).toFixed(2));
    const zoneTarget = valuationZones.resistanceZone.low;
    if (entryPrice <= zoneStop || zoneTarget <= entryPrice) return null;
    return {
      label:
        valuationZones.supportZone.basis === 'TECHNICAL_EOD'
          ? 'EOD Zone (Support→Peak)'
          : 'Valuation Zone (Green→Red)',
      entryPrice,
      stopLoss: zoneStop,
      targetPrice: zoneTarget,
    };
  }, [valuationZones, activeReferencePrice]);

  const resolvedQuickSizingSource =
    quickSizingSource === 'VALUATION_ZONE' && valuationZoneSizingInputs
      ? 'VALUATION_ZONE'
      : actionPlanSizingInputs
        ? 'ACTION_PLAN'
        : valuationZoneSizingInputs
          ? 'VALUATION_ZONE'
          : 'ACTION_PLAN';

  const activeQuickPlan =
    resolvedQuickSizingSource === 'VALUATION_ZONE'
      ? valuationZoneSizingInputs
      : actionPlanSizingInputs;

  const quickSizingResult = useMemo(() => {
    if (!activeQuickPlan) return null;
    return computeQuickPositionSizing({
      capitalInr: quickRiskProfile.capitalInr,
      riskPct: quickRiskProfile.riskPct,
      entryPrice: activeQuickPlan.entryPrice,
      stopLoss: activeQuickPlan.stopLoss,
      targetPrice: activeQuickPlan.targetPrice,
    });
  }, [activeQuickPlan, quickRiskProfile]);

  useEffect(() => {
    const syncAlertCount = () => {
      const upper = symbol.trim().toUpperCase();
      const count = loadPriceAlerts().filter(
        (a) => a.symbol === upper && a.triggeredAt === null
      ).length;
      setSymbolAlertCount(count);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === PRICE_ALERTS_STORAGE_KEY) syncAlertCount();
    };
    syncAlertCount();
    window.addEventListener(PRICE_ALERTS_UPDATED_EVENT, syncAlertCount);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PRICE_ALERTS_UPDATED_EVENT, syncAlertCount);
      window.removeEventListener('storage', onStorage);
    };
  }, [symbol]);

  useEffect(() => {
    if (!data || activeReferencePrice === null) return;
    evaluatePriceAlerts({ [data.summary.symbol]: activeReferencePrice });
  }, [data, activeReferencePrice]);

  const selection = useMemo(() => ({ symbol, initialRefreshSeq: externalRefreshSeq }), [symbol]);
  const activeSelection = useRef<typeof selection | null>(null);
  const researchRequest = useRef(createLatestSymbolLoader<GeminiResearchResult>());
  useLayoutEffect(() => {
    activeSelection.current = selection;
    return () => {
      activeSelection.current = null;
      researchRequest.current.invalidate();
    };
  }, [selection]);

  const quoteRequest = useRef(0);
  const stockRequest = useRef(0);
  const catalystRequest = useRef(createLatestSymbolLoader<StockCatalystProfile>());
  const newsRequest = useRef(createLatestSymbolLoader<StockLiveNewsResponse>());
  const loadLiveQuote = useCallback(async (sym: string, forceRefresh = false) => {
    const request = ++quoteRequest.current;
    setLiveQuoteLoading(true);
    setLiveQuoteError(null);
    try {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        `/api/stock/${encodeURIComponent(sym)}/live-quote`,
        forceRefresh
      );
      const fetcher = useAdminAuth ? authFetch : fetch;
      const res = await fetcher(url);
      if (!res.ok) {
        const errBody = await parseOptionalJsonSafe<{ error?: string }>(res);
        if (request !== quoteRequest.current) return;
        setLiveQuote(null);
        setLiveQuoteError(errBody?.error || `Quote unavailable (HTTP ${res.status})`);
        return;
      }
      const json = await parseOptionalJsonSafe<LiveStockQuote>(res);
      if (request !== quoteRequest.current) return;
      if (!json || !matchesStockSymbol(sym, json.symbol)) {
        setLiveQuote(null);
        setLiveQuoteError('Quote missing or symbol mismatch');
        return;
      }
      setLiveQuote(json);
      if (!json.available || json.livePrice === null || json.livePrice <= 0) {
        setLiveQuoteError(json.staleReason || json.note || 'Free quote unavailable');
      }
    } catch (err) {
      if (request !== quoteRequest.current) return;
      setLiveQuote(null);
      setLiveQuoteError((err as Error).message || 'Free quote fetch failed');
    } finally {
      if (request === quoteRequest.current) {
        setLiveQuoteCheckedAtIso(new Date().toISOString());
        setLiveQuoteLoading(false);
      }
    }
  }, []);

  const loadCatalysts = useCallback(async (sym: string, forceRefresh = false) => {
    await catalystRequest.current.load(sym, async () => {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        `/api/stock/${encodeURIComponent(sym)}/catalysts`,
        forceRefresh
      );
      const fetcher = useAdminAuth ? authFetch : fetch;
      return parseJsonResponseSafe<StockCatalystProfile>(await fetcher(url));
    }, {
      onStart: () => { setCatalystLoading(true); setCatalystError(null); },
      onSuccess: setCatalystData,
      onError: (err) => {
        setCatalystData(null);
        setCatalystError((err instanceof Error && err.message) || 'Failed to load stock catalysts');
      },
      onFinish: () => setCatalystLoading(false),
    });
  }, []);

  const loadStockNews = useCallback(async (sym: string, forceRefresh = false) => {
    await newsRequest.current.load(sym, async () => {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        `/api/stock/${encodeURIComponent(sym)}/news`,
        forceRefresh
      );
      const fetcher = useAdminAuth ? authFetch : fetch;
      return parseJsonResponseSafe<StockLiveNewsResponse>(await fetcher(url));
    }, {
      onStart: () => { setStockNewsLoading(true); setStockNewsError(null); },
      onSuccess: setStockNews,
      onError: (err) => {
        setStockNews(null);
        setStockNewsError((err instanceof Error && err.message) || 'Failed to load live news & announcements');
      },
      onFinish: () => setStockNewsLoading(false),
    });
  }, []);

  const loadStock = useCallback(async (sym: string, signal?: AbortSignal) => {
    if (activeSelection.current !== selection || !matchesStockSymbol(selection.symbol, sym)) return;
    const request = ++stockRequest.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/stock/${encodeURIComponent(sym)}`, { signal });
      const json = await parseJsonResponseSafe<StockDetailData>(res);
      if (signal?.aborted || activeSelection.current !== selection || request !== stockRequest.current) return;
      if (!matchesStockSymbol(sym, json?.summary?.symbol)) throw new Error('Stock detail response missing or symbol mismatch');
      setData(json);
      setHoverIdx(null);
    } catch (err) {
      if (activeSelection.current === selection && request === stockRequest.current && (err as Error).name !== 'AbortError') {
        setError((err as Error).message);
        setData(null);
      }
    } finally {
      if (activeSelection.current === selection && request === stockRequest.current) setLoading(false);
    }
  }, [selection]);

  useEffect(() => {
    setSearchInput(symbol);
    setGeminiReport(null);
    setGeminiLoading(false);
    setGeminiError(null);
    setFundNotice(null);
    setCatalystData(null);
    setStockNews(null);
    setStockNewsError(null);
    setLiveQuote(null);
    setLiveQuoteError(null);
    setLiveQuoteCheckedAtIso(null);
    setPaperNotice(null);
    setBotAnalysis(null);
    setShowBurstTooltip(false);
    setSelectedDivergenceId(null);
    const controller = new AbortController();
    void loadStock(symbol, controller.signal);
    void loadCatalysts(symbol, false);
    void loadStockNews(symbol, false);
    void loadLiveQuote(symbol, false);
    return () => {
      quoteRequest.current++;
      stockRequest.current++;
      catalystRequest.current.invalidate();
      newsRequest.current.invalidate();
      controller.abort();
    };
  }, [symbol, loadStock, loadCatalysts, loadStockNews, loadLiveQuote]);

  const [heldCounts, setHeldCounts] = useState<Record<string, number>>(() =>
    getOpenVaultSymbolCounts()
  );

  useEffect(() => {
    const refreshHeld = () => setHeldCounts(getOpenVaultSymbolCounts());
    window.addEventListener('paper-portfolio-updated', refreshHeld);
    return () => window.removeEventListener('paper-portfolio-updated', refreshHeld);
  }, []);

  const lastRefresh = useRef({ symbol, seq: externalRefreshSeq });
  useEffect(() => {
    const previous = lastRefresh.current;
    lastRefresh.current = { symbol, seq: externalRefreshSeq };
    if (previous.symbol === symbol && externalRefreshSeq > 0 && externalRefreshSeq !== previous.seq) {
      void loadStock(symbol);
      void loadCatalysts(symbol, true);
      void loadStockNews(symbol, true);
      void loadLiveQuote(symbol, true);
    }
  }, [externalRefreshSeq, symbol, loadStock, loadCatalysts, loadStockNews, loadLiveQuote]);

  const handleQuickPaperBuy = async () => {
    if (!data || paperBuying) return;
    const plan = actionPlan;
    if (
      !plan ||
      plan.refPrice === null ||
      plan.stopLoss === null ||
      plan.targetPrice === null ||
      plan.refPrice <= plan.stopLoss ||
      plan.targetPrice <= plan.refPrice
    ) {
      setPaperNotice('Paper BUY blocked: a valid entry, stop below entry, and target above entry are required.');
      return;
    }
    setPaperBuying(true);
    setPaperNotice(null);
    try {
      const refPrice = plan.refPrice;
      const strategyTag =
        data.summary.uTurnStatus === 'ACTIVE_TRIGGER' ||
        data.summary.uTurnStatus === 'CONFIRMED_SUPPORT'
          ? 'U-Turn'
          : data.summary.swingTier === 'TIER_1_READY'
            ? 'Swing Tier 1'
            : data.summary.deliveryCategory !== 'NONE'
              ? 'Delivery A/B'
              : 'v3 Bot';
      const resolvedStopLoss = plan.stopLoss;
      const resolvedTarget = plan.targetPrice;
      const json = await executePaperBuy({
        symbol: data.summary.symbol,
        entryPrice: refPrice,
        stopLoss: resolvedStopLoss,
        targetPrice: resolvedTarget,
        strategyTag,
        notes: `1-Click Paper BUY (${strategyTag})`,
        preferLive: true,
      });
      if (activeSelection.current !== selection) return;
      setPaperSeq((n) => n + 1);
      setPaperNotice(
        `Paper BUY locked in portfolio: ${json.trade.symbol} x ${json.trade.quantity} @ ₹${json.trade.entryPrice.toFixed(2)} (${json.trade.entryPriceSource})`
      );
    } catch (err) {
      if (activeSelection.current !== selection) return;
      setPaperNotice(`Paper BUY error: ${(err as Error).message}`);
    } finally {
      setPaperBuying(false);
    }
  };

  const openResolvedSymbol = useCallback(
    (rawValue: string, topMatch: StockSuggestionItem | null) => {
      const cleaned = rawValue.trim().toUpperCase();
      if (!cleaned) return;
      if (topMatch && (cleaned.includes(' ') || topMatch.symbol === cleaned)) {
        if (topMatch.symbol !== symbol) {
          onSelectSymbol(topMatch.symbol);
        }
        return;
      }
      if (cleaned !== symbol) {
        onSelectSymbol(cleaned);
      }
    },
    [symbol, onSelectSymbol]
  );

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = searchInput.trim().toUpperCase();
    if (!cleaned) return;
    if (cleaned.includes(' ')) {
      try {
        const res = await fetch(
          `/api/stocks/suggest?q=${encodeURIComponent(searchInput.trim())}&limit=1`
        );
        const json = await parseOptionalJsonSafe<{
          suggestions?: StockSuggestionItem[];
        }>(res);
        const top = json?.suggestions?.[0];
        if (top?.symbol && top.symbol !== symbol) {
          onSelectSymbol(top.symbol);
          return;
        }
      } catch {
        // ignore lookup error and fallback to raw value
      }
    }
    if (cleaned !== symbol) {
      onSelectSymbol(cleaned);
    }
  };

  const handleDownloadLogicReport = () => {
    if (!data) return;
    const report = {
      reportType: 'NSE_V8_ENGINE_LOGIC_REPORT',
      symbol: data.summary.symbol,
      generatedAtUtc: new Date().toISOString(),
      scannerRunEvaluation: {
        swingTier: data.summary.swingTier,
        v8Score: data.summary.latestV8Score,
        setupType: data.summary.latestSignalSetup,
        qualityTier: data.summary.qualityTier,
        isOverextended: data.summary.isOverextended,
        accumulationStage: data.summary.accumulationStage,
        marketSectorAlignment: data.summary.marketSectorAlignment,
      },
      engineThresholdsAndValues: {
        closePrice: data.summary.closePrice,
        prevClose: data.summary.prevClose,
        changePct: data.summary.changePct,
        rvol: data.summary.rvol,
        rvolBand: data.summary.rvolBand,
        rsi14: data.summary.rsi14,
        ema21: data.summary.ema21,
        aboveEma21: data.summary.aboveEma21,
        ema44: data.summary.ema44,
        aboveEma44: data.summary.aboveEma44,
        delivPer: data.summary.delivPer,
        avgDeliv5D: data.summary.avgDeliv5D,
        delivQtyRatio: data.summary.delivQtyRatio,
        deliveryCategory: data.summary.deliveryCategory,
        valid30dSessions: data.summary.valid30dSessions,
        dailyGt60Count: data.summary.dailyGt60Count,
        avgTurnover20DCr: data.summary.avgTurnover20DCr,
        liquidityPass: data.summary.liquidityPass,
      },
      fundamentalsSummary: data.fundamentals ? {
        source: data.fundamentals.source,
        freshness: data.fundamentals.fundamentalFreshness,
        revenueGrowthPct: data.fundamentals.revenueGrowthPct,
        profitGrowthPct: data.fundamentals.profitGrowthPct,
        roePct: data.fundamentals.roePct,
        rocePct: data.fundamentals.rocePct,
        debtToEquity: data.fundamentals.debtToEquity,
        interestCoverage: data.fundamentals.interestCoverage,
        operatingCashFlowInr: data.fundamentals.operatingCashFlowInr,
      } : null,
      signalsHistory: data.signals,
    };

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${data.summary.symbol}_logic_report_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFetchLiveFundamentals = async () => {
    if (!data) return;
    setFundFetching(true);
    setFundNotice(null);
    try {
      const res = await authFetch('/api/fundamentals/save-to-cache', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: data.summary.symbol, force: true }),
      });
      const json = await parseJsonResponseSafe<{
        saved?: boolean;
        totalSavedCount?: number;
        error?: string;
      }>(res);
      if (activeSelection.current !== selection) return;
      await loadStock(data.summary.symbol);
      if (activeSelection.current !== selection) return;
      if (json.saved) {
        setFundNotice(
          `Verified & saved fundamentals from Screener.in (Secondary) + BSE Official Filing + NSE XBRL (${json.totalSavedCount} cached).`
        );
      } else {
        const failMsg = json.error || 'No additional metrics returned.';
        setFundNotice(`Verification incomplete: ${failMsg}`);
      }
    } catch (err) {
      if (activeSelection.current !== selection) return;
      setFundNotice(`Verification failed: ${(err as Error).message}`);
    } finally {
      setFundFetching(false);
    }
  };

  const handleRunGeminiResearch = async () => {
    if (!data) return;
    const requestedSymbol = data.summary.symbol;
    await researchRequest.current.load(requestedSymbol, async () => {
      const res = await authFetch('/api/ecms/gemini-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: requestedSymbol, useSearchGrounding }),
      });
      return parseJsonResponseSafe<GeminiResearchResult>(res);
    }, {
      onStart: () => { setGeminiLoading(true); setGeminiError(null); },
      onSuccess: setGeminiReport,
      onError: (err) => {
        setGeminiReport(null);
        setGeminiError((err instanceof Error && err.message) || 'Gemini research failed.');
      },
      onFinish: () => setGeminiLoading(false),
    });
  };

  const chartModel = useMemo(() => {
    if (!data || chartHistory.length === 0) return null;
    const h = chartHistory;
    const width = 880;
    const priceHeight = 200;
    const volHeight = 110;
    const padL = 56;
    const padR = 52;
    const plotW = width - padL - padR;

    // Match scanner ATR(14): 14 true ranges need 15 valid traded bars,
    // with Wilder smoothing and no partial/malformed history fallback.
    const atr14Series = calculateWilderAtrSeries(h, 14);

    const atrPctSeries: Array<number | null> = h.map((d, i) => {
      const atr = atr14Series[i];
      const close = d.close;
      if (atr === null || close === null || close <= 0) return null;
      return (atr / close) * 100;
    });

    const atrPct30MeanSeries: Array<number | null> = h.map((_, i) => {
      const start = Math.max(0, i - 29);
      const slice = atrPctSeries
        .slice(start, i + 1)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (slice.length < 3) return null;
      return slice.reduce((a, b) => a + b, 0) / slice.length;
    });

    const volMetrics = h.map((d, i) => {
      const atr14 = atr14Series[i];
      const atrPct = atrPctSeries[i];
      const atrPct30Mean = atrPct30MeanSeries[i];
      const anchor = d.ema21 ?? d.sma20 ?? d.close;
      const upperEnv =
        atr14 !== null && anchor !== null ? anchor + 1.5 * atr14 : null;
      const lowerEnv =
        atr14 !== null && anchor !== null ? Math.max(0.05, anchor - 1.5 * atr14) : null;
      const compressionRatio =
        atrPct !== null && atrPct30Mean !== null && atrPct30Mean > 0
          ? atrPct / atrPct30Mean
          : null;
      const isSqueeze =
        compressionRatio !== null && compressionRatio <= 0.88;
      return {
        date: d.date,
        atr14,
        atrPct,
        atrPct30Mean,
        upperEnv,
        lowerEnv,
        compressionRatio,
        isSqueeze,
      };
    });

    const closes = h.map((d) => d.close ?? 0).filter((c) => c > 0);
    const smas = h.map((d) => d.sma20).filter((c): c is number => c !== null);
    const emas = h.map((d) => d.ema21).filter((c): c is number => c !== null);
    const ema44s = h.map((d) => d.ema44).filter((c): c is number => c !== null);
    const upperEnvs = volMetrics.map((m) => m.upperEnv).filter((v): v is number => v !== null);
    const lowerEnvs = volMetrics.map((m) => m.lowerEnv).filter((v): v is number => v !== null);

    const allPrices = [...closes, ...smas, ...emas, ...ema44s];
    const minP = Math.min(...allPrices) * 0.985;
    const maxP = Math.max(...allPrices) * 1.015;
    const pRange = Math.max(maxP - minP, 0.01);

    const divPivotPrices = [
      ...(rsiDivergence?.swingHighs.map((p) => p.price) ?? []),
      ...(rsiDivergence?.swingLows.map((p) => p.price) ?? []),
    ];
    const allDivPrices = [...closes, ...emas, ...divPivotPrices];
    const minDivP = (allDivPrices.length > 0 ? Math.min(...allDivPrices) : minP) * 0.985;
    const maxDivP = (allDivPrices.length > 0 ? Math.max(...allDivPrices) : maxP) * 1.015;
    const divPRange = Math.max(maxDivP - minDivP, 0.01);

    const allVolPrices = [...allPrices, ...upperEnvs, ...lowerEnvs];
    const minVolP = Math.min(...allVolPrices) * 0.985;
    const maxVolP = Math.max(...allVolPrices) * 1.015;
    const volPRange = Math.max(maxVolP - minVolP, 0.01);

    const maxVol = Math.max(...h.map((d) => d.volume ?? 0), 1);

    const atrVals = [
      ...volMetrics.map((m) => m.atrPct),
      ...volMetrics.map((m) => m.atrPct30Mean),
    ].filter((v): v is number => v !== null && Number.isFinite(v));
    const atrMinPct = atrVals.length > 0 ? Math.max(0, Math.min(...atrVals) * 0.8) : 0;
    const atrMaxPct = atrVals.length > 0 ? Math.max(...atrVals) * 1.12 : 6;
    const atrRange = Math.max(atrMaxPct - atrMinPct, 0.5);

    const xFor = (i: number) =>
      h.length <= 1 ? padL + plotW / 2 : padL + (i / (h.length - 1)) * plotW;
    const yPriceFor = (p: number) =>
      16 + (1 - (p - minP) / pRange) * (priceHeight - 32);
    const yDivPriceFor = (p: number) =>
      16 + (1 - (p - minDivP) / divPRange) * (priceHeight - 32);
    const yVolPriceFor = (p: number) =>
      16 + (1 - (p - minVolP) / volPRange) * (priceHeight - 32);
    const yDelivFor = (pct: number) =>
      10 + (1 - Math.min(100, Math.max(0, pct)) / 100) * (volHeight - 24);
    const yRsiFor = (rsi: number) =>
      12 + (1 - Math.min(100, Math.max(0, rsi)) / 100) * (volHeight - 24);
    const yAtrFor = (pct: number) =>
      12 + (1 - (pct - atrMinPct) / atrRange) * (volHeight - 24);

    const pricePoints = h
      .map((d, i) => (d.close !== null ? `${xFor(i).toFixed(1)},${yPriceFor(d.close).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const priceVolOverlayPoints = h
      .map((d, i) => (d.close !== null ? `${xFor(i).toFixed(1)},${yVolPriceFor(d.close).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const smaPoints = h
      .map((d, i) => (d.sma20 != null ? `${xFor(i).toFixed(1)},${yPriceFor(d.sma20).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const emaPoints = h
      .map((d, i) => (d.ema21 != null ? `${xFor(i).toFixed(1)},${yPriceFor(d.ema21).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const emaVolOverlayPoints = h
      .map((d, i) => (d.ema21 != null ? `${xFor(i).toFixed(1)},${yVolPriceFor(d.ema21).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const ema44Points = h
      .map((d, i) => (d.ema44 != null ? `${xFor(i).toFixed(1)},${yPriceFor(d.ema44).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const delivPoints = deliveryPlotSegments(h).map(segment =>
      segment.map(({ index, value }) => ({ x: xFor(index), y: yDelivFor(value) }))
    );

    const upperEnvCoords: string[] = [];
    const lowerEnvCoords: string[] = [];
    const upperEnvPairs: Array<{ x: number; y: number }> = [];
    const lowerEnvPairs: Array<{ x: number; y: number }> = [];
    volMetrics.forEach((m, i) => {
      if (m.upperEnv !== null && m.lowerEnv !== null) {
        const x = xFor(i);
        const yu = yVolPriceFor(m.upperEnv);
        const yl = yVolPriceFor(m.lowerEnv);
        upperEnvCoords.push(`${x.toFixed(1)},${yu.toFixed(1)}`);
        lowerEnvCoords.push(`${x.toFixed(1)},${yl.toFixed(1)}`);
        upperEnvPairs.push({ x, y: yu });
        lowerEnvPairs.push({ x, y: yl });
      }
    });

    const atrEnvAreaPath =
      upperEnvPairs.length >= 2
        ? `M ${upperEnvPairs.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L ')} L ${[
            ...lowerEnvPairs,
          ]
            .reverse()
            .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
            .join(' L ')} Z`
        : '';

    const atrPctPoints = volMetrics
      .map((m, i) => (m.atrPct !== null ? `${xFor(i).toFixed(1)},${yAtrFor(m.atrPct).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const atr30MeanPoints = volMetrics
      .map((m, i) =>
        m.atrPct30Mean !== null ? `${xFor(i).toFixed(1)},${yAtrFor(m.atrPct30Mean).toFixed(1)}` : null
      )
      .filter((x): x is string => x !== null)
      .join(' ');

    const priceDivPoints = h
      .map((d, i) => (d.close !== null ? `${xFor(i).toFixed(1)},${yDivPriceFor(d.close).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const emaDivPoints = h
      .map((d, i) => (d.ema21 != null ? `${xFor(i).toFixed(1)},${yDivPriceFor(d.ema21).toFixed(1)}` : null))
      .filter((x): x is string => x !== null)
      .join(' ');

    const rsiSeries = rsiDivergence?.rsiSeries ?? [];
    const rsiPoints = rsiSeries
      .map((val, i) =>
        val !== null && Number.isFinite(val) ? `${xFor(i).toFixed(1)},${yRsiFor(val).toFixed(1)}` : null
      )
      .filter((x): x is string => x !== null)
      .join(' ');

    const squeezeSessionsCount = volMetrics.slice(-30).filter((m) => m.isSqueeze).length;
    const latestVolMetric = volMetrics[volMetrics.length - 1] ?? null;

    return {
      width,
      priceHeight,
      volHeight,
      padL,
      padR,
      plotW,
      minP,
      maxP,
      minDivP,
      maxDivP,
      minVolP,
      maxVolP,
      maxVol,
      atrMinPct,
      atrMaxPct,
      xFor,
      yPriceFor,
      yDivPriceFor,
      yVolPriceFor,
      yDelivFor,
      yRsiFor,
      yAtrFor,
      pricePoints,
      priceDivPoints,
      priceVolOverlayPoints,
      smaPoints,
      emaPoints,
      emaDivPoints,
      emaVolOverlayPoints,
      ema44Points,
      delivPoints,
      rsiSeries,
      rsiPoints,
      upperEnvPoints: upperEnvCoords.join(' '),
      lowerEnvPoints: lowerEnvCoords.join(' '),
      atrEnvAreaPath,
      atrPctPoints,
      atr30MeanPoints,
      volMetrics,
      squeezeSessionsCount,
      latestVolMetric,
      barW: Math.max(4, Math.min(16, plotW / Math.max(h.length, 1) - 3)),
      sliceW: plotW / Math.max(h.length - 1, 1),
    };
  }, [data, chartHistory, rsiDivergence]);

  const activeIdx =
    data && chartHistory.length > 0
      ? hoverIdx !== null && chartHistory[hoverIdx]
        ? hoverIdx
        : chartHistory.length - 1
      : 0;

  const activePoint =
    data && chartHistory.length > 0 ? chartHistory[activeIdx] : null;
  const activeVolMetric =
    chartModel && chartModel.volMetrics[activeIdx] ? chartModel.volMetrics[activeIdx] : null;

  const detectedPeak = useMemo(() => {
    if (!data || chartHistory.length === 0) {
      return { price: data?.summary.closePrice ?? 0, date: data?.summary.latestDate ?? '' };
    }
    let bestPrice = -1;
    let bestDate = '';
    for (const bar of chartHistory) {
      const high = bar.high ?? bar.close ?? 0;
      if (high >= bestPrice) {
        bestPrice = high;
        bestDate = bar.date;
      }
    }
    return {
      price: bestPrice > 0 ? bestPrice : data.summary.closePrice,
      date: bestDate || data.summary.latestDate,
    };
  }, [data]);

  return (
    <div className="space-y-5">
      {/* Stock Summary & Action Plan Card (Scrollable so viewport stays clear) */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4 space-y-3">
        {/* Row 1: Symbol + Live/EOD Price + Action Stance + Quick Controls + Search */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
            {data ? (
              <>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-lg sm:text-xl font-bold font-mono text-slate-900 tracking-tight">
                      {data.summary.symbol}
                    </h2>
                    {actionPlan && (
                      <span
                        title={actionPlan.stanceReason}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-md border whitespace-nowrap shrink-0 ${
                          actionPlan.stance === 'BUY_IN_ZONE'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                            : actionPlan.stance === 'WAIT_PULLBACK'
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : actionPlan.stance === 'DO_NOT_CHASE'
                                ? 'bg-orange-50 text-orange-800 border-orange-300'
                                : 'bg-rose-50 text-rose-800 border-rose-300'
                        }`}
                      >
                        {actionPlan.stance === 'BUY_IN_ZONE' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : actionPlan.stance === 'WAIT_PULLBACK' ? (
                          <Activity className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{actionPlan.stanceLabel}</span>
                      </span>
                    )}
                    <span className="text-xs font-mono text-slate-600">
                      {data.summary.deliveryCategory} · {deliveryWindowText(data.summary)}
                    </span>
                    {quotePresentation && (
                      <div className="inline-flex flex-wrap items-center gap-2 font-mono tabular-nums">
                        <span className="text-base sm:text-lg font-bold text-slate-900">
                          {quotePresentation.displayPrice !== null
                            ? `₹${quotePresentation.displayPrice.toFixed(2)}`
                            : '—'}
                        </span>
                        {quotePresentation.displayChangePct !== null && (
                          <span
                            className={`text-xs font-semibold ${
                              quotePresentation.displayChangePct >= 0
                                ? 'text-emerald-700'
                                : 'text-rose-700'
                            }`}
                          >
                            {quotePresentation.displayChangePct >= 0 ? '+' : ''}
                            {quotePresentation.displayChangePct.toFixed(2)}%
                          </span>
                        )}
                        <span
                          title={quotePresentation.detailNote}
                          className={`inline-flex items-center px-2 py-0.5 text-[11px] font-sans font-semibold rounded border whitespace-nowrap ${
                            quotePresentation.status === 'LIVE_QUOTE'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : quotePresentation.status === 'QUOTE_UNAVAILABLE'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {quotePresentation.badgeLabel}
                        </span>
                        <span
                          title={quotePresentation.detailNote}
                          className="text-[11px] font-sans text-slate-500"
                        >
                          {quotePresentation.timestampLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() => void loadLiveQuote(data.summary.symbol, true)}
                          disabled={liveQuoteLoading}
                          title={quotePresentation.detailNote}
                          className="min-h-[28px] inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-sans font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${liveQuoteLoading ? 'animate-spin' : ''}`}
                          />
                          <span>{liveQuoteLoading ? 'Refreshing...' : 'Refresh Quote'}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Unboxed quiet metadata line */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 mt-0.5">
                    <span>{data.summary.providerSector || 'Sector unmapped'}</span>
                    {getCapLabel(data.summary.marketCapCategory) && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span title={formatMarketCapCr(data.summary.marketCapCr)}>
                          {getCapLabel(data.summary.marketCapCategory)}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{data.summary.series} Series</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{data.summary.swingTier.replace(/_/g, ' ')}</span>
                    {actionPlan && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-600">{actionPlan.stanceReason}</span>
                      </>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="text-sm font-semibold font-mono text-slate-800">{symbol}</div>
            )}
          </div>

          {/* Right side: Quick Execution Controls + Compact Symbol Switcher */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {data && (
              <>
                <button
                  type="button"
                  onClick={() => void handleQuickPaperBuy()}
                  disabled={paperBuying || !isValidLongRiskPlan(actionPlan)}
                  title={
                    !isValidLongRiskPlan(actionPlan)
                      ? 'Paper BUY unavailable: entry, stop-loss, and target levels are not a valid long risk plan'
                      : 'Paper BUY with the displayed entry, stop-loss, and target plan'
                  }
                  className="min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>
                    {paperBuying
                      ? 'Buying...'
                      : (heldCounts[data.summary.symbol.toUpperCase()] || 0) > 0
                        ? `Paper BUY (${heldCounts[data.summary.symbol.toUpperCase()]} Held)`
                        : 'Paper BUY'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const plan = actionPlan;
                    if (
                      !plan ||
                      !isValidLongRiskPlan(plan) ||
                      plan.refPrice === null ||
                      plan.stopLoss === null ||
                      plan.targetPrice === null
                    ) {
                      return;
                    }
                    onSendToRisk(
                      data.summary.symbol,
                      plan.refPrice,
                      plan.stopLoss,
                      plan.targetPrice
                    );
                  }}
                  disabled={!isValidLongRiskPlan(actionPlan)}
                  title={
                    !isValidLongRiskPlan(actionPlan)
                      ? 'Position sizing unavailable: valid entry, stop-loss, and target levels are required'
                      : 'Size position using the displayed entry, stop-loss, and target plan'
                  }
                  className="min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Size Position</span>
                </button>
                {onToggleWatchlist && (
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(data.summary.symbol)}
                    aria-pressed={isStarred}
                    className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                      isStarred
                        ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100/70'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${
                        isStarred ? 'text-amber-500 fill-amber-400' : 'text-slate-400'
                      }`}
                    />
                    <span>{isStarred ? 'Starred' : 'Star'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setAlertPanelOpen((prev) => {
                      const next = !prev;
                      if (next) {
                        window.requestAnimationFrame(() => {
                          document
                            .getElementById('price-alert-section')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        });
                      }
                      return next;
                    });
                  }}
                  aria-pressed={alertPanelOpen}
                  className={`min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    alertPanelOpen
                      ? 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700'
                      : 'text-slate-700 bg-white hover:bg-slate-50 border-slate-200'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Alert{symbolAlertCount > 0 ? ` (${symbolAlertCount})` : ''}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCompareMode((prev) => {
                      const next = !prev;
                      if (next) {
                        window.requestAnimationFrame(() => {
                          document
                            .getElementById('stock-comparison-section')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        });
                      }
                      return next;
                    });
                  }}
                  aria-pressed={compareMode}
                  className={`min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    compareMode
                      ? 'bg-blue-700 text-white border-blue-700 hover:bg-blue-800'
                      : 'text-slate-700 bg-white hover:bg-slate-50 border-slate-200'
                  }`}
                >
                  <GitCompareArrows className="w-3.5 h-3.5" />
                  <span>Compare</span>
                </button>
              </>
            )}

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5 w-full sm:w-auto">
              <div className="flex-1 min-w-[160px] sm:w-52">
                <StockSymbolSearchInput
                  value={searchInput}
                  onChange={setSearchInput}
                  onSelectSuggestion={(item) => {
                    setSearchInput(item.symbol);
                    if (item.symbol !== symbol) {
                      onSelectSymbol(item.symbol);
                    }
                  }}
                  onEnterSubmit={openResolvedSymbol}
                  placeholder="Switch symbol or company..."
                  ariaLabel="Switch stock symbol or company name"
                  dropdownAlign="right"
                  limit={8}
                  inputClassName="w-full min-h-[38px] pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white"
                />
              </div>
              <button
                type="submit"
                className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Load
              </button>
            </form>
          </div>
        </div>

        {/* Row 2: Tabular Action Plan Levels (Buy Zone, Max Chase Cap, Stop-Loss, Target 1, Target 2, Est. Hold, EMA21 Distance) */}
        {data && actionPlan && (
          <div className="pt-2.5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[10px] font-sans text-slate-500">Buy Zone</div>
              <div className="font-semibold text-emerald-800 mt-0.5">
                {actionPlan.buyZoneLow !== null && actionPlan.buyZoneHigh !== null
                  ? `₹${actionPlan.buyZoneLow.toFixed(0)}–₹${actionPlan.buyZoneHigh.toFixed(0)}`
                  : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-slate-500">Max Chase Cap</div>
              <div
                className={`font-semibold mt-0.5 ${
                  actionPlan.isDoNotChase ? 'text-rose-700' : 'text-slate-900'
                }`}
              >
                {actionPlan.maxChaseCap !== null && actionPlan.maxChaseCap !== undefined
                  ? `₹${actionPlan.maxChaseCap.toFixed(2)}`
                  : 'N/A'}
                {actionPlan.isDoNotChase ? ' · Exceeded' : ''}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-slate-500">Stop-Loss</div>
              <div className="font-semibold text-rose-700 mt-0.5">
                {actionPlan.stopLoss !== null && actionPlan.stopLoss !== undefined ? `₹${actionPlan.stopLoss.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-slate-500">Target 1</div>
              <div className="font-semibold text-emerald-800 mt-0.5">
                {actionPlan.target1Price !== null && actionPlan.target1Price !== undefined
                  ? `₹${actionPlan.target1Price.toFixed(2)}${
                      actionPlan.target1RewardRisk !== null && actionPlan.target1RewardRisk !== undefined
                        ? ` (1:${actionPlan.target1RewardRisk})`
                        : ''
                    }`
                  : 'N/A'}
              </div>
            </div>
            <div title="Targets use a ₹0.50 minimum risk/share floor; displayed R:R uses the actual entry-to-stop distance.">
              <div className="text-[10px] font-sans text-slate-500">Target 2</div>
              <div className="font-semibold text-slate-900 mt-0.5">
                {actionPlan.target2Price !== null && actionPlan.target2Price !== undefined
                  ? `₹${actionPlan.target2Price.toFixed(2)}${
                      actionPlan.target2RewardRisk !== null && actionPlan.target2RewardRisk !== undefined
                        ? ` (1:${actionPlan.target2RewardRisk})`
                        : ''
                    }`
                  : 'N/A'}
              </div>
              <div className="text-[9px] font-sans text-slate-500 mt-1">Quick Paper BUY Target</div>
              <div className="text-[11px] font-semibold text-blue-700 mt-0.5">
                {actionPlan.targetPrice !== null && actionPlan.targetPrice !== undefined
                  ? `₹${actionPlan.targetPrice.toFixed(2)}${
                      actionPlan.rewardRiskRatio !== null && actionPlan.rewardRiskRatio !== undefined
                        ? ` · ${actionPlan.rewardRiskRatio}R at reference price`
                        : ''
                    }`
                  : 'N/A'}
              </div>
            </div>
            <div title={actionPlan.holdingWindow.basis}>
              <div className="text-[10px] font-sans text-slate-500">Est. Hold</div>
              <div className="font-semibold text-slate-900 mt-0.5">
                {actionPlan.holdingWindow.label}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-slate-500">EMA21 Distance</div>
              <div
                className={`font-semibold mt-0.5 ${
                  actionPlan.isDoNotChase
                    ? 'text-rose-700'
                    : actionPlan.distFromEma21Pct === null
                      ? 'text-slate-500'
                      : actionPlan.distFromEma21Pct >= 0
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                }`}
              >
                {actionPlan.distFromEma21Pct !== null
                  ? `${actionPlan.distFromEma21Pct >= 0 ? '+' : ''}${actionPlan.distFromEma21Pct.toFixed(2)}%`
                  : 'N/A'}
              </div>
            </div>
          </div>
        )}
      </div>

      {paperNotice && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-mono text-emerald-900 flex flex-wrap items-center justify-between gap-2">
          <span>{paperNotice}</span>
          <button
            type="button"
            onClick={() => {
              setActiveSectionTab('EXECUTION');
              window.setTimeout(() => {
                document
                  .getElementById('paper-trading-section')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }, 60);
            }}
            className="px-2.5 py-1 text-[11px] font-sans font-semibold text-emerald-900 bg-white border border-emerald-300 rounded hover:bg-emerald-100 transition-colors"
          >
            Open Paper Portfolio
          </button>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-500">
          Loading {symbol} Bhavcopy history, swing indicators, fundamentals, and NSE XBRL filings...
        </div>
      ) : error || !data ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-rose-700">
          {error || `Unable to load symbol ${symbol}`}
        </div>
      ) : (
        <>
          {/* Compact Single-Line Sticky Command & Section Navigation Bar (<= 44px) */}
          <div className="sticky top-12 lg:top-14 z-20 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 overflow-x-auto">
            <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-xs">
              <span className="font-bold text-slate-900">{data.summary.symbol}</span>
              {quotePresentation && quotePresentation.displayPrice !== null && (
                <span className="font-semibold text-slate-800">
                  ₹{quotePresentation.displayPrice.toFixed(2)}
                </span>
              )}
              {quotePresentation && quotePresentation.displayChangePct !== null && (
                <span
                  className={`font-semibold ${
                    quotePresentation.displayChangePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {quotePresentation.displayChangePct >= 0 ? '+' : ''}
                  {quotePresentation.displayChangePct.toFixed(2)}%
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  document
                    .getElementById('stock-price-chart')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
                className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors whitespace-nowrap"
              >
                Chart
              </button>
              {(
                [
                  { id: 'SETUP', label: 'Technical & U-Turn' },
                  { id: 'FUNDAMENTALS', label: 'Fundamentals' },
                  { id: 'NEWS_PEERS', label: 'News & Peers' },
                  { id: 'EXECUTION', label: 'Bot & Research' },
                ] as const
              ).map((tab) => {
                const active = activeSectionTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setActiveSectionTab(tab.id);
                      window.requestAnimationFrame(() => {
                        document
                          .getElementById('detail-section-panel')
                          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      });
                    }}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleQuickPaperBuy()}
                disabled={paperBuying || !isValidLongRiskPlan(actionPlan)}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded transition-colors whitespace-nowrap"
              >
                {paperBuying ? 'Buying...' : 'Paper BUY'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const plan = actionPlan;
                  if (
                    !plan ||
                    !isValidLongRiskPlan(plan) ||
                    plan.refPrice === null ||
                    plan.stopLoss === null ||
                    plan.targetPrice === null
                  ) {
                    return;
                  }
                  onSendToRisk(
                    data.summary.symbol,
                    plan.refPrice,
                    plan.stopLoss,
                    plan.targetPrice
                  );
                }}
                disabled={!isValidLongRiskPlan(actionPlan)}
                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded transition-colors whitespace-nowrap"
              >
                Size
              </button>
            </div>
          </div>

          {/* Optional On-Demand Panels (Alerts / Compare) */}
          {alertPanelOpen && activeReferencePrice !== null && (
            <div id="price-alert-section" className="scroll-mt-28">
              <PriceAlertPanel
                symbol={data.summary.symbol}
                currentPrice={activeReferencePrice}
                suggestedStopLoss={actionPlan?.stopLoss ?? data.summary.suggestedStopLoss}
                supportZone={valuationZones?.supportZone}
                resistanceZone={valuationZones?.resistanceZone}
                entryZone={
                  actionPlan
                    ? { low: actionPlan.buyZoneLow, high: actionPlan.buyZoneHigh }
                    : null
                }
                suggestedTarget={actionPlan?.target1Price ?? actionPlan?.targetPrice ?? null}
                onClose={() => setAlertPanelOpen(false)}
              />
            </div>
          )}

          {compareMode && (
            <div id="stock-comparison-section" className="scroll-mt-28">
              <StockComparisonPanel
                primaryData={data}
                onSelectSymbol={onSelectSymbol}
                onClose={() => setCompareMode(false)}
              />
            </div>
          )}

          {/* Compact 1-Line Read-Only AI Brain Memory Badge */}
          <BrainMemoryBadge
            symbol={data.summary.symbol}
            bulkBlock30D={catalystData?.bulkBlock30D ?? null}
          />

          {/* Automatic Cached News/Catalyst Sentiment Badge & Saved Broker/Research Note */}
          <NewsCatalystAndBrokerBar
            symbol={data.summary.symbol}
            stockNews={stockNews}
            stockNewsLoading={stockNewsLoading}
            catalystData={catalystData}
            catalystLoading={catalystLoading}
            actionPlan={actionPlan}
          />

          {/* FII / DII / MF Ownership & Recent Activity Check */}
          <FiiDiiMfOwnershipCard
            symbol={data.summary.symbol}
            fundamentals={data.fundamentals}
            phase5Accumulation={data.phase5Accumulation}
            catalystData={catalystData}
            deliveryCategory={data.summary.deliveryCategory}
            swingTier={data.summary.swingTier}
          />

          {/* Plain-Language Decision Brief (Hinglish default | हिंदी | English) */}
          <StockDecisionBrief
            input={{
              summary: data.summary,
              fundamentals: data.fundamentals,
              catalystData,
              stockNews,
              signals: data.signals,
              livePrice: quotePresentation?.livePriceForActionPlan ?? null,
            }}
          />

          {/* On-Demand AI Setup Intelligence & Conflict Cross-Check */}
          <AiSetupIntelligenceCard
            input={{
              summary: data.summary,
              fundamentals: data.fundamentals,
              catalystData,
              stockNews,
              signals: data.signals,
              livePrice: quotePresentation?.livePriceForActionPlan ?? null,
            }}
          />

          {/* Interactive Candlestick & Quantitative Overlay Chart */}
          {chartHistory.length > 0 && (
            <div id="stock-price-chart" className="scroll-mt-28 bg-white border border-slate-200 rounded-lg p-4 sm:p-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {chartOverlayMode === 'CANDLESTICK'
                        ? `${data.summary.symbol} Bhavcopy Candlestick Chart`
                        : chartOverlayMode === 'VOLATILITY_ATR'
                          ? 'Price + 30-Day Rolling Volatility (1.5× ATR Envelope & Contraction Precursors)'
                          : chartOverlayMode === 'RSI_DIVERGENCE'
                            ? 'Price + Automated Wilder RSI(14) Divergence Detector'
                            : `${chartHistory.length}-Session Bhavcopy Price, EMA21, EMA44, Volume & Delivery %`}
                    </h3>
                    {chartOverlayMode === 'VOLATILITY_ATR' && chartModel && (
                      <span
                        className={`text-[11px] font-mono font-semibold ${
                          chartModel.latestVolMetric?.isSqueeze
                            ? 'text-emerald-700'
                            : 'text-slate-600'
                        }`}
                      >
                        · {chartModel.squeezeSessionsCount} squeeze sessions (30D)
                      </span>
                    )}
                    {chartOverlayMode === 'RSI_DIVERGENCE' && rsiDivergence && (
                      <span className="text-[11px] font-mono font-semibold text-blue-700">
                        · {rsiDivergence.divergences.length} divergence
                        {rsiDivergence.divergences.length === 1 ? '' : 's'} detected
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {chartOverlayMode === 'CANDLESTICK'
                      ? 'Free NSE Bhavcopy Daily OHLCV candlesticks with EMA20/21/44/50, Entry Zone, Stop-Loss, Target 1 & Target 2 levels'
                      : chartOverlayMode === 'VOLATILITY_ATR'
                        ? 'Shaded channel shows EMA21 ± 1.5× ATR(14); green bands mark ATR compression (<0.88× 30D mean) signaling breakout precursors'
                        : chartOverlayMode === 'RSI_DIVERGENCE'
                          ? 'Green trendlines flag Bullish Divergence (Price LL + RSI HL / HL + LL); Red trendlines flag Bearish Divergence (Price HH + RSI LH / LH + HH)'
                          : 'Hover across sessions to inspect OHLC, EMA21, EMA44, Turnover, and Delivery %'}
                  </p>
                  {chartOverlayMode === 'CANDLESTICK' && activeOverride && (
                    <div className="mt-2 inline-flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-slate-600 font-medium">Level Source:</span>
                      <button
                        type="button"
                        onClick={() => setPreferOverridePlan(true)}
                        aria-pressed={preferOverridePlan}
                        className={`px-2 py-0.5 rounded border font-medium transition-colors ${
                          preferOverridePlan
                            ? 'bg-blue-700 text-white border-blue-700'
                            : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
                        }`}
                      >
                        {activeOverride.sourceLabel}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreferOverridePlan(false)}
                        aria-pressed={!preferOverridePlan}
                        className={`px-2 py-0.5 rounded border font-medium transition-colors ${
                          !preferOverridePlan
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
                        }`}
                      >
                        NSE V8 Plan
                      </button>
                    </div>
                  )}
                </div>

                <div
                  role="group"
                  aria-label="Chart overlay mode"
                  className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md text-xs self-start lg:self-auto max-w-full shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setChartOverlayMode('CANDLESTICK')}
                    aria-pressed={chartOverlayMode === 'CANDLESTICK'}
                    className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                      chartOverlayMode === 'CANDLESTICK'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Candlestick + Levels
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartOverlayMode('PRICE_DELIV')}
                    aria-pressed={chartOverlayMode === 'PRICE_DELIV'}
                    className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                      chartOverlayMode === 'PRICE_DELIV'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Price &amp; Delivery %
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartOverlayMode('VOLATILITY_ATR')}
                    aria-pressed={chartOverlayMode === 'VOLATILITY_ATR'}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                      chartOverlayMode === 'VOLATILITY_ATR'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5 text-blue-700" />
                    30D ATR
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartOverlayMode('RSI_DIVERGENCE')}
                    aria-pressed={chartOverlayMode === 'RSI_DIVERGENCE'}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                      chartOverlayMode === 'RSI_DIVERGENCE'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <TrendingUp className="w-3.5 h-3.5 text-emerald-700" />
                    <span>RSI Divergence</span>
                    {rsiDivergence && rsiDivergence.divergences.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-mono text-[10px] font-bold">
                        {rsiDivergence.divergences.length}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {chartOverlayMode === 'CANDLESTICK' ? (
                <>
                {!chartSR && !localSR?.nearestSupport && (
                  <button type="button" className="text-xs text-indigo-700 underline"
                    onClick={() => {
                      setActiveSectionTab('EXECUTION');
                      requestAnimationFrame(() => document.getElementById('v3-bot-audit')?.scrollIntoView({ block: 'start' }));
                    }}>
                    S1 / R1 · Open Bot, Backtest &amp; Research to load EOD levels
                  </button>
                )}
                <BhavcopyCandlestickChart
                  symbol={data.summary.symbol}
                  history={chartHistoryWithLiveCandle}
                  levels={candlestickLevels}
                  support={effectiveSupport}
                  resistance={effectiveResistance}
                  supportZone={valuationZones?.supportZone}
                  resistanceZone={valuationZones?.resistanceZone}
                  onRefreshLiveCandle={() => void loadLiveQuote(data.summary.symbol, true)}
                  liveCandleRefreshing={liveQuoteLoading}
                />
                </>
              ) : chartModel && activePoint ? (
                <>

              {/* Hover Inspection Readout Strip */}
              {chartOverlayMode === 'PRICE_DELIV' ? (
                <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums text-slate-700 mb-3 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-md">
                  <span className="font-semibold text-slate-900">{activePoint.date}</span>
                  <span>O {activePoint.open?.toFixed(2) ?? '—'}</span>
                  <span>H {activePoint.high?.toFixed(2) ?? '—'}</span>
                  <span>L {activePoint.low?.toFixed(2) ?? '—'}</span>
                  <span className="font-semibold text-slate-900">
                    C {activePoint.close?.toFixed(2) ?? '—'}
                  </span>
                  <span className="text-emerald-700">
                    E21 {activePoint.ema21?.toFixed(2) ?? '—'}
                  </span>
                  <span className="text-violet-700">
                    E44 {activePoint.ema44?.toFixed(2) ?? '—'}
                  </span>
                  <span className="text-blue-700">
                    Deliv {activePoint.delivPer !== null && activePoint.delivPer !== undefined ? `${activePoint.delivPer.toFixed(2)}%` : '—'}
                  </span>
                  <span>Vol {activePoint.volume?.toLocaleString('en-IN') ?? '—'}</span>
                  <span>RVOL {activePoint.rvol == null ? '—' : activePoint.rvol.toFixed(2) + 'x'}</span>
                  <span>RSI14 {activePoint.rsi14?.toFixed(2) ?? '—'}</span>
                  <span>Turn {activePoint.turnoverLacs !== null ? `₹${(activePoint.turnoverLacs / 100).toFixed(2)}Cr` : '—'}</span>
                </div>
              ) : chartOverlayMode === 'RSI_DIVERGENCE' ? (
                (() => {
                  const activeRsi = chartModel.rsiSeries[activeIdx] ?? null;
                  const matchingDiv =
                    rsiDivergence?.divergences.find(
                      (d) =>
                        d.id === selectedDivergenceId ||
                        d.to.index === activeIdx ||
                        d.from.index === activeIdx
                    ) ?? rsiDivergence?.latestDivergence ?? null;
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-700 mb-3 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-md">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-semibold text-slate-900">{activePoint.date}</span>
                        <span>H {activePoint.high?.toFixed(2) ?? '—'}</span>
                        <span>L {activePoint.low?.toFixed(2) ?? '—'}</span>
                        <span className="font-semibold text-slate-900">
                          C ₹{activePoint.close?.toFixed(2) ?? '—'}
                        </span>
                        <span
                          className={`font-semibold ${
                            activeRsi !== null && activeRsi >= 70
                              ? 'text-rose-700'
                              : activeRsi !== null && activeRsi <= 30
                                ? 'text-emerald-700'
                                : 'text-blue-700'
                          }`}
                        >
                          RSI(14): {activeRsi !== null ? activeRsi.toFixed(2) : 'Warm-up'}
                        </span>
                      </div>
                      {matchingDiv && (
                        <div
                          className={`text-[11px] font-semibold ${
                            matchingDiv.polarity === 'BULLISH'
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {matchingDiv.label}: {matchingDiv.from.date} → {matchingDiv.to.date} (RSI{' '}
                          {matchingDiv.from.rsi.toFixed(1)}→{matchingDiv.to.rsi.toFixed(1)})
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-700 mb-3 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-md">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-semibold text-slate-900">{activePoint.date}</span>
                    <span>Close ₹{activePoint.close?.toFixed(2) ?? '—'}</span>
                    <span className="text-blue-700">
                      ATR(14):{' '}
                      {activeVolMetric?.atr14 !== null && activeVolMetric?.atr14 !== undefined
                        ? `₹${activeVolMetric.atr14.toFixed(2)}`
                        : '—'}{' '}
                      (
                      {activeVolMetric?.atrPct !== null && activeVolMetric?.atrPct !== undefined
                        ? `${activeVolMetric.atrPct.toFixed(2)}%`
                        : '—'}
                      )
                    </span>
                    <span className="text-slate-600">
                      30D Avg ATR%:{' '}
                      {activeVolMetric?.atrPct30Mean !== null &&
                      activeVolMetric?.atrPct30Mean !== undefined
                        ? `${activeVolMetric.atrPct30Mean.toFixed(2)}%`
                        : '—'}
                    </span>
                    {activeVolMetric?.upperEnv !== null &&
                      activeVolMetric?.upperEnv !== undefined &&
                      activeVolMetric?.lowerEnv !== null &&
                      activeVolMetric?.lowerEnv !== undefined && (
                        <span className="text-slate-500">
                          Band: ₹{activeVolMetric.lowerEnv.toFixed(1)}–₹
                          {activeVolMetric.upperEnv.toFixed(1)}
                        </span>
                      )}
                  </div>
                  <div className="flex items-center gap-2">
                    {activeVolMetric?.compressionRatio !== null &&
                      activeVolMetric?.compressionRatio !== undefined && (
                        <span
                          className={`font-semibold ${
                            activeVolMetric.isSqueeze
                              ? 'text-emerald-700'
                              : activeVolMetric.compressionRatio > 1.15
                                ? 'text-amber-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {activeVolMetric.compressionRatio.toFixed(2)}× 30D Mean ·{' '}
                          {activeVolMetric.isSqueeze
                            ? 'Breakout Precursor (Squeeze)'
                            : activeVolMetric.compressionRatio > 1.15
                              ? 'Volatility Expansion'
                              : 'Normal Volatility'}
                        </span>
                      )}
                  </div>
                </div>
              )}

              <div className="md:hidden text-[10px] font-mono text-slate-400 mb-1">
                Swipe chart horizontally →
              </div>
              <div className="overflow-x-auto touch-pan-x">
                <svg
                  viewBox={`0 0 ${chartModel.width} ${chartModel.priceHeight + chartModel.volHeight + 28}`}
                  className="w-full min-w-[640px] h-auto select-none"
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  {/* Top Price Grid */}
                  {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                    const y = 16 + frac * (chartModel.priceHeight - 32);
                    const minBound =
                      chartOverlayMode === 'VOLATILITY_ATR'
                        ? chartModel.minVolP
                        : chartOverlayMode === 'RSI_DIVERGENCE'
                          ? chartModel.minDivP
                          : chartModel.minP;
                    const maxBound =
                      chartOverlayMode === 'VOLATILITY_ATR'
                        ? chartModel.maxVolP
                        : chartOverlayMode === 'RSI_DIVERGENCE'
                          ? chartModel.maxDivP
                          : chartModel.maxP;
                    const priceVal = maxBound - frac * (maxBound - minBound);
                    return (
                      <g key={frac}>
                        <line
                          x1={chartModel.padL}
                          x2={chartModel.width - chartModel.padR}
                          y1={y}
                          y2={y}
                          stroke="#E2E8F0"
                          strokeWidth="1"
                        />
                        <text
                          x={chartModel.padL - 8}
                          y={y + 3}
                          textAnchor="end"
                          className="fill-slate-400 text-[10px] font-mono"
                        >
                          {priceVal.toFixed(0)}
                        </text>
                      </g>
                    );
                  })}

                  {chartOverlayMode === 'VOLATILITY_ATR' ? (
                    <>
                      {/* Squeeze Precursor Vertical Highlights */}
                      {chartModel.volMetrics.map((m, i) => {
                        if (!m.isSqueeze) return null;
                        const x = Math.max(chartModel.padL, chartModel.xFor(i) - chartModel.sliceW / 2);
                        const w = Math.min(
                          chartModel.sliceW,
                          chartModel.width - chartModel.padR - x
                        );
                        return (
                          <rect
                            key={`sq-top-${m.date}-${i}`}
                            x={x}
                            y={14}
                            width={Math.max(1, w)}
                            height={chartModel.priceHeight - 26}
                            fill="#10B981"
                            fillOpacity="0.10"
                          />
                        );
                      })}

                      {/* Shaded 1.5x ATR Volatility Channel */}
                      {chartModel.atrEnvAreaPath && (
                        <path
                          d={chartModel.atrEnvAreaPath}
                          fill="#2563EB"
                          fillOpacity="0.12"
                        />
                      )}
                      {chartModel.upperEnvPoints && (
                        <polyline
                          fill="none"
                          stroke="#2563EB"
                          strokeWidth="1.25"
                          strokeDasharray="3 3"
                          points={chartModel.upperEnvPoints}
                        />
                      )}
                      {chartModel.lowerEnvPoints && (
                        <polyline
                          fill="none"
                          stroke="#2563EB"
                          strokeWidth="1.25"
                          strokeDasharray="3 3"
                          points={chartModel.lowerEnvPoints}
                        />
                      )}

                      {chartModel.emaVolOverlayPoints && (
                        <polyline
                          fill="none"
                          stroke="#16A34A"
                          strokeWidth="1.5"
                          points={chartModel.emaVolOverlayPoints}
                        />
                      )}
                      <polyline
                        fill="none"
                        stroke="#0F172A"
                        strokeWidth="2.1"
                        points={chartModel.priceVolOverlayPoints}
                      />

                      {/* Bottom Sub-Panel: 30-Day Rolling ATR% Volatility & Compression Precursors */}
                      <g transform={`translate(0, ${chartModel.priceHeight + 8})`}>
                        <text
                          x={chartModel.padL}
                          y={8}
                          className="fill-slate-600 text-[10px] font-semibold uppercase tracking-wide"
                        >
                          ATR(14) % Volatility vs 30-Day Rolling Mean
                        </text>

                        {[0, 0.5, 1].map((frac) => {
                          const y = chartModel.yAtrFor(
                            chartModel.atrMaxPct -
                              frac * (chartModel.atrMaxPct - chartModel.atrMinPct)
                          );
                          const val =
                            chartModel.atrMaxPct -
                            frac * (chartModel.atrMaxPct - chartModel.atrMinPct);
                          return (
                            <g key={`atr-g-${frac}`}>
                              <line
                                x1={chartModel.padL}
                                x2={chartModel.width - chartModel.padR}
                                y1={y}
                                y2={y}
                                stroke="#E2E8F0"
                                strokeWidth="1"
                              />
                              <text
                                x={chartModel.padL - 8}
                                y={y + 3}
                                textAnchor="end"
                                className="fill-slate-400 text-[10px] font-mono"
                              >
                                {val.toFixed(1)}%
                              </text>
                            </g>
                          );
                        })}

                        {/* Squeeze Zones in Sub-Panel */}
                        {chartModel.volMetrics.map((m, i) => {
                          if (!m.isSqueeze) return null;
                          const x = Math.max(
                            chartModel.padL,
                            chartModel.xFor(i) - chartModel.sliceW / 2
                          );
                          const w = Math.min(
                            chartModel.sliceW,
                            chartModel.width - chartModel.padR - x
                          );
                          return (
                            <rect
                              key={`sq-bot-${m.date}-${i}`}
                              x={x}
                              y={10}
                              width={Math.max(1, w)}
                              height={chartModel.volHeight - 20}
                              fill="#10B981"
                              fillOpacity="0.14"
                            />
                          );
                        })}

                        {chartModel.atr30MeanPoints && (
                          <polyline
                            fill="none"
                            stroke="#64748B"
                            strokeWidth="1.4"
                            strokeDasharray="4 3"
                            points={chartModel.atr30MeanPoints}
                          />
                        )}
                        {chartModel.atrPctPoints && (
                          <polyline
                            fill="none"
                            stroke="#EA580C"
                            strokeWidth="2"
                            points={chartModel.atrPctPoints}
                          />
                        )}

                        {/* Squeeze Precursor Markers */}
                        {chartModel.volMetrics.map((m, i) => {
                          if (!m.isSqueeze || m.atrPct === null) return null;
                          return (
                            <circle
                              key={`sq-dot-${m.date}-${i}`}
                              cx={chartModel.xFor(i)}
                              cy={chartModel.yAtrFor(m.atrPct)}
                              r="3"
                              fill="#059669"
                              stroke="#FFFFFF"
                              strokeWidth="1"
                            />
                          );
                        })}
                      </g>
                    </>
                  ) : chartOverlayMode === 'RSI_DIVERGENCE' ? (
                    <>
                      {/* Top Price Pane with Divergence Pivot Markers & Trendlines */}
                      {chartModel.emaDivPoints && (
                        <polyline
                          fill="none"
                          stroke="#16A34A"
                          strokeWidth="1.2"
                          strokeOpacity="0.6"
                          points={chartModel.emaDivPoints}
                        />
                      )}
                      <polyline
                        fill="none"
                        stroke="#0F172A"
                        strokeWidth="2"
                        points={chartModel.priceDivPoints}
                      />

                      {rsiDivergence?.divergences.slice(0, 6).map((sig) => {
                        const isBull = sig.polarity === 'BULLISH';
                        const stroke = isBull ? '#059669' : '#E11D48';
                        const isHighlighted = selectedDivergenceId === sig.id || sig.isRecent;
                        const x1 = chartModel.xFor(sig.from.index);
                        const y1 = chartModel.yDivPriceFor(sig.from.price);
                        const x2 = chartModel.xFor(sig.to.index);
                        const y2 = chartModel.yDivPriceFor(sig.to.price);
                        const labelY = isBull
                          ? Math.min(chartModel.priceHeight - 10, Math.max(y1, y2) + 12)
                          : Math.max(14, Math.min(y1, y2) - 8);
                        return (
                          <g key={`div-top-${sig.id}`}>
                            <line
                              x1={x1}
                              y1={y1}
                              x2={x2}
                              y2={y2}
                              stroke={stroke}
                              strokeWidth={isHighlighted ? 2.2 : 1.5}
                              strokeDasharray={sig.category === 'REGULAR' ? undefined : '4 2'}
                            />
                            <circle
                              cx={x1}
                              cy={y1}
                              r="3.5"
                              fill={stroke}
                              stroke="#FFFFFF"
                              strokeWidth="1"
                            />
                            <circle
                              cx={x2}
                              cy={y2}
                              r="4"
                              fill={stroke}
                              stroke="#FFFFFF"
                              strokeWidth="1.2"
                            />
                            <text
                              x={(x1 + x2) / 2}
                              y={labelY}
                              textAnchor="middle"
                              className="text-[9px] font-mono font-bold"
                              fill={stroke}
                            >
                              {sig.shortLabel}
                            </text>
                          </g>
                        );
                      })}

                      {/* Bottom Sub-Panel: Wilder RSI(14) with 70/30 Bands & Divergence Segments */}
                      <g transform={`translate(0, ${chartModel.priceHeight + 8})`}>
                        <text
                          x={chartModel.padL}
                          y={8}
                          className="fill-slate-600 text-[10px] font-semibold uppercase tracking-wide"
                        >
                          Wilder RSI(14) &amp; Swing Pivot Divergences
                        </text>

                        {/* 30-70 Neutral Zone Shading */}
                        <rect
                          x={chartModel.padL}
                          y={chartModel.yRsiFor(70)}
                          width={chartModel.plotW}
                          height={Math.max(1, chartModel.yRsiFor(30) - chartModel.yRsiFor(70))}
                          fill="#F1F5F9"
                          fillOpacity="0.65"
                        />

                        {[70, 50, 30].map((lvl) => {
                          const y = chartModel.yRsiFor(lvl);
                          const lineStroke =
                            lvl === 70 ? '#FB7185' : lvl === 30 ? '#34D399' : '#CBD5E1';
                          const textFill =
                            lvl === 70 ? '#BE123C' : lvl === 30 ? '#047857' : '#64748B';
                          return (
                            <g key={`rsi-lvl-${lvl}`}>
                              <line
                                x1={chartModel.padL}
                                x2={chartModel.width - chartModel.padR}
                                y1={y}
                                y2={y}
                                stroke={lineStroke}
                                strokeWidth="1"
                                strokeDasharray={lvl === 50 ? '2 3' : '3 3'}
                              />
                              <text
                                x={chartModel.padL - 8}
                                y={y + 3}
                                textAnchor="end"
                                className="text-[10px] font-mono"
                                fill={textFill}
                              >
                                {lvl}
                              </text>
                            </g>
                          );
                        })}

                        {chartModel.rsiPoints && (
                          <polyline
                            fill="none"
                            stroke="#1D4ED8"
                            strokeWidth="2"
                            points={chartModel.rsiPoints}
                          />
                        )}

                        {rsiDivergence?.divergences.slice(0, 6).map((sig) => {
                          const isBull = sig.polarity === 'BULLISH';
                          const stroke = isBull ? '#059669' : '#E11D48';
                          const isHighlighted = selectedDivergenceId === sig.id || sig.isRecent;
                          const x1 = chartModel.xFor(sig.from.index);
                          const y1 = chartModel.yRsiFor(sig.from.rsi);
                          const x2 = chartModel.xFor(sig.to.index);
                          const y2 = chartModel.yRsiFor(sig.to.rsi);
                          return (
                            <g key={`div-bot-${sig.id}`}>
                              <line
                                x1={x1}
                                y1={y1}
                                x2={x2}
                                y2={y2}
                                stroke={stroke}
                                strokeWidth={isHighlighted ? 2.2 : 1.5}
                                strokeDasharray={sig.category === 'REGULAR' ? undefined : '4 2'}
                              />
                              <circle
                                cx={x1}
                                cy={y1}
                                r="3.5"
                                fill={stroke}
                                stroke="#FFFFFF"
                                strokeWidth="1"
                              />
                              <circle
                                cx={x2}
                                cy={y2}
                                r="4"
                                fill={stroke}
                                stroke="#FFFFFF"
                                strokeWidth="1.2"
                              />
                            </g>
                          );
                        })}
                      </g>
                    </>
                  ) : (
                    <>
                      <polyline
                        fill="none"
                        stroke="#0F172A"
                        strokeWidth="2"
                        points={chartModel.pricePoints}
                      />
                      {chartModel.emaPoints && (
                        <polyline
                          fill="none"
                          stroke="#16A34A"
                          strokeWidth="1.5"
                          points={chartModel.emaPoints}
                        />
                      )}
                      {chartModel.ema44Points && (
                        <polyline
                          fill="none"
                          stroke="#7C3AED"
                          strokeWidth="1.4"
                          strokeDasharray="3 2"
                          points={chartModel.ema44Points}
                        />
                      )}
                      {chartModel.smaPoints && (
                        <polyline
                          fill="none"
                          stroke="#D97706"
                          strokeWidth="1.25"
                          strokeDasharray="4 3"
                          points={chartModel.smaPoints}
                        />
                      )}

                      <g transform={`translate(0, ${chartModel.priceHeight + 8})`}>
                        <line
                          x1={chartModel.padL}
                          x2={chartModel.width - chartModel.padR}
                          y1={chartModel.yDelivFor(60)}
                          y2={chartModel.yDelivFor(60)}
                          stroke="#16A34A"
                          strokeWidth="1"
                          strokeDasharray="3 3"
                        />
                        <text
                          x={chartModel.width - chartModel.padR + 6}
                          y={chartModel.yDelivFor(60) + 3}
                          className="fill-emerald-700 text-[10px] font-mono"
                        >
                          60% Del
                        </text>

                        {chartHistory.map((d, i) => {
                          const x = chartModel.xFor(i);
                          const barH = ((d.volume ?? 0) / chartModel.maxVol) * (chartModel.volHeight - 22);
                          const y = chartModel.volHeight - 10 - barH;
                          const isHighDeliv = (d.delivPer ?? 0) >= 60;
                          return (
                            <rect
                              key={`${d.date}-${i}`}
                              x={x - chartModel.barW / 2}
                              y={y}
                              width={chartModel.barW}
                              height={Math.max(1, barH)}
                              fill={isHighDeliv ? '#93C5FD' : '#CBD5E1'}
                              rx="1"
                            />
                          );
                        })}

                        {chartModel.delivPoints.map((segment, idx) => segment.length === 1 ? (
                          <circle key={idx} cx={segment[0].x} cy={segment[0].y} r="2" fill="#1D4ED8" />
                        ) : (
                          <polyline key={idx} fill="none" stroke="#1D4ED8" strokeWidth="1.75"
                            points={segment.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} />
                        ))}
                      </g>
                    </>
                  )}

                  {chartHistory.map((d, i) => {
                    const x = chartModel.xFor(i);
                    const sliceW = chartModel.plotW / Math.max(chartHistory.length - 1, 1);
                    return (
                      <rect
                        key={`hit-${d.date}-${i}`}
                        x={x - sliceW / 2}
                        y={0}
                        width={sliceW}
                        height={chartModel.priceHeight + chartModel.volHeight + 10}
                        fill="transparent"
                        onMouseEnter={() => setHoverIdx(i)}
                      />
                    );
                  })}

                  {hoverIdx !== null && chartHistory[hoverIdx] && (
                    <line
                      x1={chartModel.xFor(hoverIdx)}
                      x2={chartModel.xFor(hoverIdx)}
                      y1={10}
                      y2={chartModel.priceHeight + chartModel.volHeight}
                      stroke="#94A3B8"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                  )}

                  {[0, Math.floor(chartHistory.length / 2), chartHistory.length - 1].map((idx) => {
                    const item = chartHistory[idx];
                    if (!item) return null;
                    return (
                      <text
                        key={`lbl-${idx}`}
                        x={chartModel.xFor(idx)}
                        y={chartModel.priceHeight + chartModel.volHeight + 22}
                        textAnchor="middle"
                        className="fill-slate-400 text-[10px] font-mono"
                      >
                        {item.date}
                      </text>
                    );
                  })}
                </svg>
              </div>
              {chartOverlayMode === 'PRICE_DELIV' ? (
                <div className="mt-2 flex flex-wrap items-center gap-5 text-[11px] text-slate-500">
                  <span>Black: Close Price</span>
                  <span className="text-emerald-700">Green: 21-Session EMA</span>
                  <span className="text-violet-700">Purple dashed: 44-Session EMA</span>
                  <span className="text-amber-700">Amber dashed: 20-Session SMA</span>
                  <span className="text-blue-700">Blue: Delivery % (60% threshold)</span>
                </div>
              ) : chartOverlayMode === 'RSI_DIVERGENCE' ? (
                <div className="mt-2 flex flex-wrap items-center gap-5 text-[11px] text-slate-500">
                  <span>Black: Close Price</span>
                  <span className="text-blue-700">Blue: Wilder RSI(14) (70/30 bands)</span>
                  <span className="text-emerald-700 font-medium">
                    Green solid/dashed: Regular / Hidden Bullish Divergence
                  </span>
                  <span className="text-rose-700 font-medium">
                    Red solid/dashed: Regular / Hidden Bearish Divergence
                  </span>
                </div>
              ) : (
                <div className="mt-2 flex flex-wrap items-center gap-5 text-[11px] text-slate-500">
                  <span>Black: Close Price</span>
                  <span className="text-emerald-700">Green: 21-Session EMA</span>
                  <span className="text-blue-700">Blue shaded / dashed: EMA21 ± 1.5× ATR(14) Channel</span>
                  <span className="text-orange-700">Orange: Daily ATR(14) %</span>
                  <span className="text-slate-600">Slate dashed: 30D Rolling Mean ATR %</span>
                  <span className="text-emerald-700 font-medium">
                    Green Band / Dots: ATR Squeeze Precursor (&le;0.88× 30D Mean)
                  </span>
                </div>
              )}
                </>
              ) : null}

              {/* Inline Automated Risk:Reward & Position Sizing Strip (Synced with Risk Calculator) */}
              <div className="mt-4 pt-3.5 border-t border-slate-200/90 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Calculator className="w-3.5 h-3.5 text-blue-700" />
                      Quick Position Sizer &amp; Risk:Reward
                    </span>
                    {actionPlanSizingInputs && valuationZoneSizingInputs && (
                      <div className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setQuickSizingSource('ACTION_PLAN')}
                          className={`px-2 py-0.5 rounded font-medium transition-colors ${
                            resolvedQuickSizingSource === 'ACTION_PLAN'
                              ? 'bg-slate-900 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Trade Plan
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuickSizingSource('VALUATION_ZONE')}
                          className={`px-2 py-0.5 rounded font-medium transition-colors ${
                            resolvedQuickSizingSource === 'VALUATION_ZONE'
                              ? 'bg-emerald-700 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Green→Red Zone
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                      <span>Capital (₹)</span>
                      <input
                        type="number"
                        min={1000}
                        step={25000}
                        value={quickRiskProfile.capitalInr}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setQuickRiskProfile((prev) => ({
                            ...prev,
                            capitalInr: Number.isFinite(val) ? val : prev.capitalInr,
                          }));
                          if (Number.isFinite(val) && val >= 1000) {
                            saveRiskProfile({ capitalInr: val });
                          }
                        }}
                        className="w-28 px-2 py-1 font-mono text-xs bg-slate-50 border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                      <span>Risk (%)</span>
                      <input
                        type="number"
                        min={0.1}
                        max={25}
                        step={0.25}
                        value={quickRiskProfile.riskPct}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setQuickRiskProfile((prev) => ({
                            ...prev,
                            riskPct: Number.isFinite(val) ? val : prev.riskPct,
                          }));
                          if (Number.isFinite(val) && val > 0 && val <= 25) {
                            saveRiskProfile({ riskPct: val });
                          }
                        }}
                        className="w-16 px-2 py-1 font-mono text-xs bg-slate-50 border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!activeQuickPlan}
                      onClick={() => {
                        if (!activeQuickPlan) return;
                        onSendToRisk(
                          data.summary.symbol,
                          activeQuickPlan.entryPrice,
                          activeQuickPlan.stopLoss,
                          activeQuickPlan.targetPrice
                        );
                      }}
                      className="px-2.5 py-1 text-[11px] font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 border border-blue-200 rounded transition-colors whitespace-nowrap"
                    >
                      Full Risk Calculator →
                    </button>
                  </div>
                </div>

                {activeQuickPlan && quickSizingResult && quickSizingResult.valid ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 px-3 py-2.5 bg-slate-50 border border-slate-200/80 rounded-md text-xs font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Entry / Stop</div>
                      <div className="font-semibold text-slate-900 mt-0.5">
                        ₹{activeQuickPlan.entryPrice.toFixed(2)} /{' '}
                        <span className="text-rose-700">₹{activeQuickPlan.stopLoss.toFixed(2)}</span>
                      </div>
                      <div className="text-[10px] text-rose-700">
                        -{quickSizingResult.stopDistancePct.toFixed(2)}% stop
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Target ({activeQuickPlan.label})</div>
                      <div className="font-semibold text-emerald-800 mt-0.5">
                        {activeQuickPlan.targetPrice !== null
                          ? `₹${activeQuickPlan.targetPrice.toFixed(2)}`
                          : 'N/A'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {quickSizingResult.expectedProfitInr !== null
                          ? `+₹${Math.round(quickSizingResult.expectedProfitInr).toLocaleString('en-IN')} est.`
                          : 'No target set'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Reward : Risk</div>
                      <div
                        className={`font-semibold mt-0.5 ${
                          quickSizingResult.rewardRiskRatio !== null && quickSizingResult.rewardRiskRatio >= 2
                            ? 'text-emerald-700'
                            : quickSizingResult.rewardRiskRatio !== null && quickSizingResult.rewardRiskRatio >= 1.5
                              ? 'text-amber-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {quickSizingResult.rewardRiskRatio !== null
                          ? `1 : ${quickSizingResult.rewardRiskRatio.toFixed(2)}`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Qty (Shares)</div>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {quickSizingResult.shares.toLocaleString('en-IN')}
                      </div>
                      {quickSizingResult.cappedBySinglePosition && (
                        <div className="text-[10px] font-sans text-amber-700">15% cap applied</div>
                      )}
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Allocation</div>
                      <div className="font-semibold text-slate-900 mt-0.5">
                        ₹{Math.round(quickSizingResult.allocationInr).toLocaleString('en-IN')}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {quickSizingResult.allocationPctOfCapital.toFixed(1)}% of capital
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-slate-500">Max Risk (₹)</div>
                      <div className="font-semibold text-rose-700 mt-0.5">
                        ₹{Math.round(quickSizingResult.actualRiskInr).toLocaleString('en-IN')}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Budget ₹{Math.round(quickSizingResult.riskBudgetInr).toLocaleString('en-IN')}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="px-3 py-2 bg-amber-50/70 border border-amber-200 rounded text-[11px] text-amber-900">
                    {quickSizingResult?.reason ||
                      'Position sizing inactive: current setup does not have a valid Entry > Stop-Loss long risk plan.'}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Deep-Dive Sub-Navigation Tabs (Clean Order, Zero Scroll Wall) */}
          <div id="detail-section-panel" className="scroll-mt-28 bg-white border border-slate-200 rounded-lg p-1.5 flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label="Stock analysis sections" className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'SETUP', label: 'Technical & U-Turn' },
                  { id: 'FUNDAMENTALS', label: 'Fundamentals & Filings' },
                  { id: 'NEWS_PEERS', label: 'News, Catalysts & Peers' },
                  { id: 'EXECUTION', label: 'Bot, Backtest & Research' },
                ] as const
              ).map((tab) => {
                const active = activeSectionTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveSectionTab(tab.id)}
                    className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 px-1">
              <button
                type="button"
                onClick={handleDownloadLogicReport}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                <span>Logic JSON</span>
              </button>
              {onAskAiResearch && (
                <button
                  type="button"
                  onClick={() => onAskAiResearch(data.summary.symbol)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Ask AI Desk</span>
                </button>
              )}
            </div>
          </div>

          {activeSectionTab === 'SETUP' && (
            <div className="space-y-6">
              {/* Swing Indicators Strip */}
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Swing Technical &amp; Delivery Summary
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-600">
                    <span>
                      {data.summary.ema21Cross44Bullish
                        ? `EMA 21×44 Cross (${data.summary.ema21Cross44DaysAgo ?? 0}d)`
                        : data.summary.ema21AboveEma44
                          ? 'EMA 21 > EMA 44'
                          : data.summary.ema21AboveEma44 === false
                            ? 'EMA 21 < EMA 44'
                            : 'EMA Stack'}
                    </span>
                    {data.summary.isIpo && (
                      <>
                        <span>·</span>
                        <span>IPO Listed {data.summary.listingDate}</span>
                      </>
                    )}
                    {rsiDivergence?.latestDivergence && (
                      <>
                        <span>·</span>
                        <button
                          type="button"
                          onClick={() => {
                            const div = rsiDivergence.latestDivergence!;
                            setChartOverlayMode('RSI_DIVERGENCE');
                            setSelectedDivergenceId(div.id);
                            setHoverIdx(div.to.index);
                            document
                              .getElementById('stock-price-chart')
                              ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                          }}
                          className={`font-semibold hover:underline ${
                            rsiDivergence.latestDivergence.polarity === 'BULLISH'
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {rsiDivergence.latestDivergence.shortLabel} ({rsiDivergence.latestDivergence.barsSinceEnd}d ago)
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-4 text-xs">
                  <div>
                    <div className="text-slate-500">5-session Delivery A/B</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900">
                      {data.summary.deliveryCategory}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Separate 5D avg: {data.summary.avgDeliv5D !== null && data.summary.avgDeliv5D !== undefined ? `${data.summary.avgDeliv5D.toFixed(1)}%` : 'N/A'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {deliveryWindowText(data.summary)}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Latest 5 days ≥60%: {data.summary.rolling5dGt60Count}/5
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Deliv % &amp; Qty Ratio</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900">
                      {data.summary.delivPer !== null && data.summary.delivPer !== undefined ? `${data.summary.delivPer.toFixed(2)}%` : '—'}{' '}
                      <span className="text-blue-700">
                        ({data.summary.delivQtyRatio !== null && data.summary.delivQtyRatio !== undefined ? `${data.summary.delivQtyRatio.toFixed(2)}x` : '—'})
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Deliv Val: {data.summary.delivValueCr !== null && data.summary.delivValueCr !== undefined ? `₹${data.summary.delivValueCr.toFixed(2)} Cr` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">RVOL &amp; Up/Dn Vol</div>
                    <div
                      className={`mt-0.5 font-mono font-semibold ${
                        data.summary.rvolBand === 'HIGH' ? 'text-blue-700' : 'text-slate-900'
                      }`}
                    >
                      {data.summary.rvol !== null && data.summary.rvol !== undefined ? `${data.summary.rvol.toFixed(2)}x` : 'WAIT'} ({data.summary.rvolBand})
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      10D U/D: {data.summary.upDownVolRatio10d !== null && data.summary.upDownVolRatio10d !== undefined ? `${data.summary.upDownVolRatio10d.toFixed(2)}x` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">EMA 21 / 44 &amp; RSI(14)</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900">
                      {data.summary.ema21 !== null && data.summary.ema21 !== undefined ? `₹${data.summary.ema21.toFixed(2)}` : '—'} /{' '}
                      <span className="text-violet-700">
                        {data.summary.ema44 !== null && data.summary.ema44 !== undefined ? `₹${data.summary.ema44.toFixed(2)}` : '—'}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      RSI: {data.summary.rsi14 !== null && data.summary.rsi14 !== undefined ? data.summary.rsi14.toFixed(2) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">ATR(14) &amp; Stop</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900">
                      {data.summary.atrPct !== null && data.summary.atrPct !== undefined ? `${data.summary.atrPct.toFixed(2)}%` : '—'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      1.5x ATR Stop: {data.summary.suggestedStopLoss !== null ? `₹${data.summary.suggestedStopLoss}` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">20D Turn &amp; High Dist</div>
                    <div
                      className={`mt-0.5 font-mono font-semibold ${
                        data.summary.liquidityPass ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {data.summary.avgTurnover20DCr !== null && data.summary.avgTurnover20DCr !== undefined
                        ? `₹${data.summary.avgTurnover20DCr.toFixed(2)} Cr`
                        : '—'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      35D High: {data.summary.distFrom35dHighPct !== null && data.summary.distFrom35dHighPct !== undefined ? `${data.summary.distFrom35dHighPct.toFixed(1)}%` : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* U-Turn Strategy Monitor */}
              <UTurnStrategyMonitor
                symbol={data.summary.symbol}
                latestDate={data.summary.latestDate}
                currentClose={data.summary.closePrice}
                detectedPeakPrice={detectedPeak.price}
                detectedPeakDate={detectedPeak.date}
                epsPrev={data.fundamentals?.epsPrev ?? null}
                epsCurr={data.fundamentals?.epsCurr ?? null}
                epsPrevPeriod={data.fundamentals?.epsPrevPeriod}
                epsCurrPeriod={data.fundamentals?.epsCurrPeriod}
                epsPrevProvenance={data.fundamentals?.epsPrevProvenance}
                epsCurrProvenance={data.fundamentals?.epsCurrProvenance}
                epsTtmPrevProvenance={data.fundamentals?.epsTtmPrevProvenance}
                epsTtmCurrProvenance={data.fundamentals?.epsTtmCurrProvenance}
                trailingPE={data.fundamentals?.trailingPE ?? null}
                liveDeliveryPct={data.summary.delivPer}
                liveRvol={data.summary.rvol}
                onSelectSymbol={onSelectSymbol}
                onSendToRisk={onSendToRisk}
              />

              {/* Automated RSI(14) Divergence Detection Engine */}
              {rsiDivergence && (
                <RsiDivergenceCard
                  symbol={data.summary.symbol}
                  analysis={rsiDivergence}
                  selectedDivergenceId={selectedDivergenceId}
                  onInspectDivergence={(sig: RsiDivergenceSignal) => {
                    setChartOverlayMode('RSI_DIVERGENCE');
                    setSelectedDivergenceId(sig.id);
                    setHoverIdx(sig.to.index);
                    document
                      .getElementById('stock-price-chart')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                  }}
                />
              )}

              {/* 30-Day Cumulative Institutional Flow */}
              <InstitutionalFlowChart symbol={data.summary.symbol} history={chartHistory} />

              {/* Trend Strength Score */}
              <TrendStrengthCard data={data} />

              {/* T1 / T2 / T3 Specification */}
              <SwingTierSpecPanel
                defaultOpen={false}
                activeStock={data.summary}
                compactToggleLabel={`Swing Tier Spec (${data.summary.symbol}: ${data.summary.swingTier})`}
              />
            </div>
          )}

          {activeSectionTab === 'FUNDAMENTALS' && (
            <div className="space-y-6">
              {/* EPS Drop Active Rejection Banner */}
              {data.fundamentals?.epsPrev !== null &&
                data.fundamentals?.epsPrev !== undefined &&
                data.fundamentals?.epsCurr !== null &&
                data.fundamentals?.epsCurr !== undefined &&
                data.fundamentals.epsCurr < data.fundamentals.epsPrev && (
                  <div className="bg-rose-50 border border-rose-200 rounded-lg p-4 flex items-center gap-3">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-rose-900 uppercase">
                        REJECTED: EPS DROP ACTIVE ({(((data.fundamentals.epsCurr - data.fundamentals.epsPrev) / Math.abs(data.fundamentals.epsPrev)) * 100).toFixed(1)}%)
                      </div>
                      <div className="text-xs text-rose-700 mt-0.5">
                        Quarterly EPS declined from ₹{data.fundamentals.epsPrev.toFixed(2)} to ₹{data.fundamentals.epsCurr.toFixed(2)}. Fundamental Contradiction gate rejects this stock in Deep-Dive.
                      </div>
                    </div>
                  </div>
                )}

              {/* Mandatory Fundamental Verification + 2-Quarterly EPS & Remaining Strength */}
              <QuarterlyEpsValuationPanel
                symbol={data.summary.symbol}
                summary={data.summary}
                fundamentals={data.fundamentals}
                detectedPeakPrice={detectedPeak.price}
                detectedPeakDate={detectedPeak.date}
                verifying={fundFetching}
                onVerifyFundamentals={handleFetchLiveFundamentals}
              />

              {/* Fundamentals Scorecard + Valuation */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    7-Metric Fundamental Scorecard
                  </h3>
                  <p className="text-xs text-slate-500">
                    {data.fundamentals
                      ? `${data.fundamentals.source || 'Unverified / Cached'} · Basis ${data.fundamentals.reportingBasis || 'UNKNOWN'} · Latest Stmt ${data.fundamentals.financialPeriodEnd || '—'} · Pub ${data.fundamentals.publicationDate || data.summary.latestFilingDate || '—'}`
                      : 'No fundamental ratio record cached for this symbol yet'}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {data.fundamentals && (
                    <span className="font-mono text-xs text-slate-700">
                      {data.fundamentals.availabilityStatus || data.fundamentals.coverage} ·{' '}
                      {data.fundamentals.financialAuditStatus ||
                        (data.fundamentals.blockedCount > 0 ? 'BLOCKED' : 'PASS')}{' '}
                      ({data.fundamentals.passCount}/7 Pass)
                    </span>
                  )}
                  <button
                    onClick={handleFetchLiveFundamentals}
                    disabled={fundFetching}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${fundFetching ? 'animate-spin' : ''}`} />
                    {fundFetching ? 'Collecting...' : 'Collect Live (NSE+BSE+Screener)'}
                  </button>
                </div>
              </div>

              <div
                className={`px-5 py-2.5 border-b border-slate-200 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  data.summary.fundamentalFreshness === 'LATEST'
                    ? 'bg-emerald-50/50 text-emerald-900'
                    : data.summary.fundamentalFreshness === 'OLD_3M'
                      ? 'bg-amber-50/50 text-amber-900'
                      : data.summary.fundamentalFreshness === 'STALE'
                        ? 'bg-orange-50/50 text-orange-900'
                        : 'bg-rose-50/50 text-rose-900'
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  <span className="font-mono uppercase font-semibold">
                    {data.summary.fundamentalFreshness === 'LATEST'
                      ? 'Remark: Latest (<=3M)'
                      : data.summary.fundamentalFreshness === 'OLD_3M'
                        ? 'Remark: 3+ Months Old'
                        : data.summary.fundamentalFreshness === 'STALE'
                          ? 'Remark: Old / Stale (>Max Age)'
                          : 'Remark: Abhi Mila Nahi'}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span>{data.summary.fundamentalRemark}</span>
                </div>
                {data.summary.fundamentalSources.length > 0 && (
                  <span className="font-mono text-[11px] text-slate-600">
                    Sources: {data.summary.fundamentalSources.join(' · ')}
                  </span>
                )}
              </div>

              {fundNotice && (
                <div className="px-5 py-2 bg-slate-50 border-b border-slate-200 text-xs text-slate-700">
                  {fundNotice}
                </div>
              )}

              {data.fundamentals ? (
                <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                      <th className="py-2 px-4">Metric</th>
                      <th className="py-2 px-3 text-right">Value</th>
                      <th className="py-2 px-3 text-right">Threshold</th>
                      <th className="py-2 px-4 text-right">Gate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.fundamentals.checks.map((c) => {
                      const hasValidUrl = Boolean(c.sourceUrl && /^https?:\/\//i.test(c.sourceUrl));
                      const isSecondaryOnly =
                        c.auditClassification === 'SECONDARY_ONLY' ||
                        (c.status === 'BLOCKED' &&
                          c.secondaryValue !== null &&
                          c.secondaryValue !== undefined);
                      const isUnavailable =
                        c.auditClassification === 'UNAVAILABLE' ||
                        (c.status === 'BLOCKED' &&
                          (c.statusDetail === 'UNAVAILABLE' || c.formattedValue === 'Unavailable'));
                      return (
                        <tr key={c.key}>
                          <td className="py-2.5 px-4 align-top">
                            <div className="text-slate-800 font-medium">{c.label}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="font-mono">
                                {c.period || 'Period N/A'}
                                {c.periodType && c.periodType !== 'UNKNOWN' ? ` (${c.periodType})` : ''}
                              </span>
                              <span>·</span>
                              <span>{c.basis && c.basis !== 'UNKNOWN' ? c.basis : 'Basis N/A'}</span>
                              <span>·</span>
                              {hasValidUrl ? (
                                <a
                                  href={c.sourceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-blue-700 hover:underline inline-flex items-center gap-0.5"
                                >
                                  {c.source || 'Source'}
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              ) : (
                                <span>{c.source || 'No Verified Source'}</span>
                              )}
                              {c.filingReference && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono">{c.filingReference}</span>
                                </>
                              )}
                              {c.units && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono">{c.units}</span>
                                </>
                              )}
                            </div>
                            {c.calculationBasis && (
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                {c.calculationBasis}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-900 align-top">
                            {isSecondaryOnly ? (
                              <div>
                                <div className="text-blue-900 font-semibold">
                                  {c.formattedValue.replace(/\s*\(Secondary Only\)$/i, '')}
                                </div>
                                <div className="text-[10px] text-blue-700">Screener.in Secondary</div>
                              </div>
                            ) : isUnavailable ? (
                              <span className="text-slate-400">UNAVAILABLE</span>
                            ) : (
                              c.formattedValue
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-500 align-top">
                            {c.thresholdLabel}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono align-top">
                            {c.status === 'PASS' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                PASS
                              </span>
                            ) : c.status === 'FAIL' ? (
                              <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                                <XCircle className="w-3.5 h-3.5" />
                                FAIL
                              </span>
                            ) : isSecondaryOnly ? (
                              <div className="inline-flex flex-col items-end gap-0.5">
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 font-semibold text-[10px]">
                                  SECONDARY (Screener.in)
                                </span>
                                <span className="text-[10px] text-amber-700">Official: BLOCKED</span>
                              </div>
                            ) : isUnavailable ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-medium text-[10px]">
                                UNAVAILABLE
                              </span>
                            ) : c.status === 'BLOCKED' ? (
                              <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                BLOCKED
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                MISSING
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              ) : (
                <div className="p-6 text-xs text-slate-500">
                  Click &ldquo;Verify &amp; Save Fundamentals&rdquo; above to retrieve live Screener.in (Secondary) + BSE Official Filing + NSE XBRL statements and ratios for {data.summary.symbol}.
                </div>
              )}
            </div>

            {/* Valuation & Shareholding */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-3">
                  Valuation &amp; Ownership Snapshot
                </h3>
                {data.fundamentals ? (
                  <dl className="divide-y divide-slate-100 text-xs">
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Trailing P/E</dt>
                      <dd className="font-mono text-slate-900">
                        {data.fundamentals.trailingPE !== null && data.fundamentals.trailingPE !== undefined
                          ? `${data.fundamentals.trailingPE.toFixed(2)}x`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Price / Book</dt>
                      <dd className="font-mono text-slate-900">
                        {data.fundamentals.priceToBook !== null && data.fundamentals.priceToBook !== undefined
                          ? `${data.fundamentals.priceToBook.toFixed(2)}x`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Book Value / Share (BVPS)</dt>
                      <dd className="font-mono text-slate-900">
                        {intrinsicValuation.bookValuePerShare !== null
                          ? `₹${intrinsicValuation.bookValuePerShare.toFixed(2)}`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">EV / EBITDA</dt>
                      <dd className="font-mono text-slate-900">
                        {intrinsicValuation.evToEbitda !== null
                          ? `${intrinsicValuation.evToEbitda.toFixed(2)}x`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Total Debt</dt>
                      <dd className="font-mono text-slate-900">
                        {intrinsicValuation.totalDebtInr !== null
                          ? `₹${(intrinsicValuation.totalDebtInr / 1e7).toFixed(2)} Cr`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Operating Cash Flow (OCF)</dt>
                      <dd className="font-mono text-slate-900">
                        {intrinsicValuation.operatingCashFlowInr !== null
                          ? `₹${(intrinsicValuation.operatingCashFlowInr / 1e7).toFixed(2)} Cr`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Free Cash Flow (FCF)</dt>
                      <dd className="font-mono text-slate-900">
                        {intrinsicValuation.freeCashFlowInr !== null
                          ? `₹${(intrinsicValuation.freeCashFlowInr / 1e7).toFixed(2)} Cr`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Dividend Yield</dt>
                      <dd className="font-mono text-slate-900">
                        {data.fundamentals.dividendYieldPct !== null && data.fundamentals.dividendYieldPct !== undefined
                          ? `${data.fundamentals.dividendYieldPct.toFixed(2)}%`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Promoter / Pledge</dt>
                      <dd className="font-mono text-slate-900">
                        {data.fundamentals.promoterHoldingPct !== null && data.fundamentals.promoterHoldingPct !== undefined
                          ? `${data.fundamentals.promoterHoldingPct.toFixed(2)}%`
                          : 'UNAVAILABLE'}{' '}
                        /{' '}
                        {data.fundamentals.promoterPledgePct !== null && data.fundamentals.promoterPledgePct !== undefined
                          ? `${data.fundamentals.promoterPledgePct.toFixed(2)}%`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">FII / DII / MF Holding</dt>
                      <dd className="font-mono text-slate-900">
                        {data.fundamentals.fiiHoldingPct !== null && data.fundamentals.fiiHoldingPct !== undefined
                          ? `${data.fundamentals.fiiHoldingPct.toFixed(1)}%`
                          : '—'}{' '}
                        /{' '}
                        {data.fundamentals.diiHoldingPct !== null && data.fundamentals.diiHoldingPct !== undefined
                          ? `${data.fundamentals.diiHoldingPct.toFixed(1)}%`
                          : '—'}{' '}
                        /{' '}
                        {data.fundamentals.mfHoldingPct !== null && data.fundamentals.mfHoldingPct !== undefined
                          ? `${data.fundamentals.mfHoldingPct.toFixed(1)}%`
                          : 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Earnings Quality</dt>
                      <dd className="font-mono text-slate-700">
                        {data.fundamentals.earningsQualityStatus || 'UNAVAILABLE'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex justify-between">
                      <dt className="text-slate-500">Period Alignment</dt>
                      <dd className="font-mono text-slate-700">
                        {data.fundamentals.periodAlignmentStatus || 'UNAVAILABLE'}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <div className="text-xs text-slate-500">No valuation snapshot available.</div>
                )}
              </div>

              {/* Intrinsic Fair Value & Margin of Safety Box */}
              <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Intrinsic Fair Value &amp; Margin of Safety
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10px] font-semibold ${
                      intrinsicValuation.valuationStatus === 'UNDERVALUED'
                        ? 'bg-emerald-100 text-emerald-800'
                        : intrinsicValuation.valuationStatus === 'OVERVALUED'
                          ? 'bg-rose-100 text-rose-800'
                          : intrinsicValuation.valuationStatus === 'FAIR_VALUE'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {intrinsicValuation.valuationStatus}
                  </span>
                </div>
                <div className="flex items-baseline justify-between font-mono">
                  <div>
                    <div className="text-[10px] text-slate-500">Composite Fair Value</div>
                    <div className="text-base font-bold text-slate-900">
                      {intrinsicValuation.intrinsicFairValue !== null
                        ? `₹${intrinsicValuation.intrinsicFairValue.toFixed(2)}`
                        : 'UNAVAILABLE'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-slate-500">Margin of Safety</div>
                    <div
                      className={`text-sm font-bold ${
                        intrinsicValuation.marginOfSafetyPct === null
                          ? 'text-slate-400'
                          : intrinsicValuation.marginOfSafetyPct >= 15
                            ? 'text-emerald-700'
                            : intrinsicValuation.marginOfSafetyPct >= 0
                              ? 'text-blue-700'
                              : 'text-rose-700'
                      }`}
                    >
                      {intrinsicValuation.marginOfSafetyPct !== null
                        ? `${intrinsicValuation.marginOfSafetyPct >= 0 ? '+' : ''}${intrinsicValuation.marginOfSafetyPct.toFixed(1)}%`
                        : 'UNAVAILABLE'}
                    </div>
                  </div>
                </div>
                <div className="pt-1.5 border-t border-slate-200/80 grid grid-cols-3 gap-2 font-mono text-[10px] text-slate-600">
                  <div>
                    <div className="text-slate-400">Graham</div>
                    <div className="text-slate-800 font-semibold">
                      {intrinsicValuation.grahamNumber !== null
                        ? `₹${intrinsicValuation.grahamNumber.toFixed(0)}`
                        : 'UNAVAILABLE'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">5Y DCF</div>
                    <div className="text-slate-800 font-semibold">
                      {intrinsicValuation.dcfIntrinsicPerShare !== null
                        ? `₹${intrinsicValuation.dcfIntrinsicPerShare.toFixed(0)}`
                        : 'UNAVAILABLE'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">2Q P/E Fair</div>
                    <div className="text-slate-800 font-semibold">
                      {intrinsicValuation.forwardPeFairValue !== null
                        ? `₹${intrinsicValuation.forwardPeFairValue.toFixed(0)}`
                        : 'UNAVAILABLE'}
                    </div>
                  </div>
                </div>
                <div className="text-[10px] text-slate-500">
                  Basis: {intrinsicValuation.modelBasis}
                </div>
              </div>
            </div>
          </div>

          {/* 4-8 Quarter P&L History + Shareholding QoQ Trend */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* 4-8 Quarter P&L History */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Quarterly Financial History (4–8 Quarters)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Sales, Operating Profit, OPM %, Net Profit, and EPS trajectory
                  </p>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {data.fundamentals?.quarterlyHistory?.length
                    ? `${Math.min(8, data.fundamentals.quarterlyHistory.length)} Quarters`
                    : 'UNAVAILABLE'}
                </span>
              </div>
              {data.fundamentals?.quarterlyHistory && data.fundamentals.quarterlyHistory.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-sans font-medium">
                        <th className="py-2 px-4">Quarter</th>
                        <th className="py-2 px-3 text-right">Sales (Cr)</th>
                        <th className="py-2 px-3 text-right">Op Profit</th>
                        <th className="py-2 px-3 text-right">OPM %</th>
                        <th className="py-2 px-3 text-right">Net Profit</th>
                        <th className="py-2 px-4 text-right">EPS (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.fundamentals.quarterlyHistory.slice(-8).map((q) => (
                        <tr key={q.period} className="hover:bg-slate-50/70">
                          <td className="py-2 px-4 font-sans font-medium text-slate-800 whitespace-nowrap">
                            {q.label || q.period}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-900">
                            {q.salesCr !== null ? `₹${q.salesCr.toFixed(1)}` : 'UNAVAILABLE'}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-900">
                            {q.operatingProfitCr !== null
                              ? `₹${q.operatingProfitCr.toFixed(1)}`
                              : 'UNAVAILABLE'}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-700">
                            {q.opmPct !== null ? `${q.opmPct.toFixed(1)}%` : 'UNAVAILABLE'}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              q.netProfitCr === null
                                ? 'text-slate-400'
                                : q.netProfitCr >= 0
                                  ? 'text-emerald-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {q.netProfitCr !== null ? `₹${q.netProfitCr.toFixed(1)}` : 'UNAVAILABLE'}
                          </td>
                          <td className="py-2 px-4 text-right text-slate-900">
                            {q.eps !== null ? `₹${q.eps.toFixed(2)}` : 'UNAVAILABLE'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-5 text-xs text-slate-500 font-mono">
                  UNAVAILABLE — 4–8 quarter Sales / Operating Profit / OPM% / Net Profit / EPS history has not been populated yet.
                </div>
              )}
            </div>

            {/* Shareholding QoQ Trend */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Shareholding QoQ Trend (Promoter / FII / DII / MF)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Quarterly ownership % and latest quarter-on-quarter shift
                  </p>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {data.fundamentals?.shareholdingQuarters?.length
                    ? `${Math.min(8, data.fundamentals.shareholdingQuarters.length)} Quarters`
                    : 'UNAVAILABLE'}
                </span>
              </div>
              {data.fundamentals?.shareholdingQuarters && data.fundamentals.shareholdingQuarters.length > 0 ? (
                (() => {
                  const quarters = data.fundamentals.shareholdingQuarters.slice(-8);
                  const latestSh = quarters[quarters.length - 1];
                  const prevSh = quarters.length >= 2 ? quarters[quarters.length - 2] : null;
                  const fmtDelta = (curr?: number | null, prev?: number | null) => {
                    if (
                      curr === null ||
                      curr === undefined ||
                      prev === null ||
                      prev === undefined
                    ) {
                      return null;
                    }
                    return Number((curr - prev).toFixed(2));
                  };
                  const qoqSummary = [
                    { label: 'Promoter', delta: fmtDelta(latestSh?.promoterPct, prevSh?.promoterPct) },
                    { label: 'FII', delta: fmtDelta(latestSh?.fiiPct, prevSh?.fiiPct) },
                    { label: 'DII', delta: fmtDelta(latestSh?.diiPct, prevSh?.diiPct) },
                    { label: 'MF', delta: fmtDelta(latestSh?.mfPct, prevSh?.mfPct) },
                  ];
                  return (
                    <div>
                      <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center gap-3 text-[11px] font-mono">
                        <span className="text-slate-500 font-sans font-medium">Latest QoQ Shift:</span>
                        {qoqSummary.map((item) => (
                          <span
                            key={item.label}
                            className={`px-1.5 py-0.5 rounded border ${
                              item.delta === null
                                ? 'bg-slate-100 border-slate-200 text-slate-500'
                                : item.delta > 0
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : item.delta < 0
                                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                                    : 'bg-white border-slate-200 text-slate-600'
                            }`}
                          >
                            {item.label}:{' '}
                            {item.delta === null
                              ? 'UNAVAILABLE'
                              : `${item.delta >= 0 ? '+' : ''}${item.delta.toFixed(2)}pp`}
                          </span>
                        ))}
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-sans font-medium">
                              <th className="py-2 px-4">Quarter</th>
                              <th className="py-2 px-3 text-right">Promoter %</th>
                              <th className="py-2 px-3 text-right">FII %</th>
                              <th className="py-2 px-3 text-right">DII %</th>
                              <th className="py-2 px-4 text-right">MF %</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {quarters.map((q, idx) => (
                              <tr key={`${q.period || idx}`} className="hover:bg-slate-50/70">
                                <td className="py-2 px-4 font-sans font-medium text-slate-800 whitespace-nowrap">
                                  {q.period || `Q${idx + 1}`}
                                </td>
                                <td className="py-2 px-3 text-right text-slate-900">
                                  {q.promoterPct !== null && q.promoterPct !== undefined
                                    ? `${q.promoterPct.toFixed(2)}%`
                                    : 'UNAVAILABLE'}
                                </td>
                                <td className="py-2 px-3 text-right text-slate-900">
                                  {q.fiiPct !== null && q.fiiPct !== undefined
                                    ? `${q.fiiPct.toFixed(2)}%`
                                    : 'UNAVAILABLE'}
                                </td>
                                <td className="py-2 px-3 text-right text-slate-900">
                                  {q.diiPct !== null && q.diiPct !== undefined
                                    ? `${q.diiPct.toFixed(2)}%`
                                    : 'UNAVAILABLE'}
                                </td>
                                <td className="py-2 px-4 text-right text-slate-700">
                                  {q.mfPct !== null && q.mfPct !== undefined
                                    ? `${q.mfPct.toFixed(2)}%`
                                    : 'UNAVAILABLE'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="p-5 text-xs text-slate-500 font-mono">
                  UNAVAILABLE — Quarterly Promoter / FII / DII / MF shareholding trend is not cached yet.
                </div>
              )}
            </div>
          </div>

          {/* Fundamental Audit Table (Symbol -> NSE/BSE Exchange Mapping, Timestamp, Freshness) */}
          <FundamentalAuditTable
            activeSymbol={data.summary.symbol}
            activeSwingTier={data.summary.swingTier}
            initialRows={data.fundamentalAuditRows || []}
            onSelectSymbol={onSelectSymbol}
            onStockRefreshed={async () => {
              await loadStock(data.summary.symbol);
            }}
          />

              {/* 5-Year Dividend Payout History & Long-Term Stock Performance */}
              <DividendHistoryChartCard
                symbol={data.summary.symbol}
                externalRefreshSeq={externalRefreshSeq}
              />

              {/* Official NSE XBRL Filings */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Official NSE Integrated XBRL Financial Filings ({data.xbrlFilings.length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      Direct filing links from outputs/v8_official_financial_results_filings.csv
                    </p>
                  </div>
                </div>
                {data.xbrlFilings.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">
                    No official XBRL filings indexed for {data.summary.symbol}.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                          <th className="py-2 px-4">Period End</th>
                          <th className="py-2 px-3">Publication Date</th>
                          <th className="py-2 px-3">Filing Description</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-4 text-right">Official XBRL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.xbrlFilings.slice(0, 12).map((f, idx) => (
                          <tr key={idx}>
                            <td className="py-2 px-4 font-mono text-slate-700">
                              {f.financialPeriodEnd}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600">
                              {f.publicationDate}
                            </td>
                            <td className="py-2 px-3 text-slate-800">{f.filingDescription}</td>
                            <td className="py-2 px-3 font-mono text-emerald-700">
                              {f.publicationDateStatus}
                            </td>
                            <td className="py-2 px-4 text-right">
                              <a
                                href={f.officialFilingUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                              >
                                View XML
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeSectionTab === 'NEWS_PEERS' && (
            <div className="space-y-6">
              {/* Catalyst News: Recent Corporate Filings + Gemini 3-Bullet Bull/Bear/Neutral Sentiment */}
              <CatalystNewsCard
                symbol={data.summary.symbol}
                externalRefreshSeq={externalRefreshSeq}
              />

              {/* Latest News & Announcements (Free India Financial RSS + BSE Corporate Announcements) */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Newspaper className="w-4 h-4 text-blue-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Latest News &amp; Announcements
                  </h3>
                  {stockNews?.hasRecentAnnouncement && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded">
                      <Bell className="w-3 h-3" />
                      {stockNews.recentAnnouncementLabel || 'Announcement'}
                    </span>
                  )}
                  {stockNews?.hasRiskAlert && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold bg-rose-100 text-rose-800 border border-rose-300 rounded">
                      <AlertTriangle className="w-3 h-3" />
                      Risk Headline Alert
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Latest financial news ({stockNews?.providerUsed || 'No matching headlines yet'}) &amp; BSE corporate announcements · Daily cached ({stockNews?.cacheDateIst || 'Today IST'})
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadStockNews(symbol, true)}
                disabled={stockNewsLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-50 rounded-md transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${stockNewsLoading ? 'animate-spin' : ''}`} />
                {stockNewsLoading ? 'Fetching News...' : 'Refresh News'}
              </button>
            </div>

            {stockNewsLoading && !stockNews ? (
              <div className="p-6 text-xs text-slate-500">
                Fetching latest headlines and BSE corporate announcements for {data.summary.symbol}...
              </div>
            ) : stockNewsError ? (
              <div className="p-6 text-xs text-rose-700 bg-rose-50/50">{stockNewsError}</div>
            ) : !stockNews ? (
              <div className="p-6 text-xs text-slate-500">
                Stock news data has not been loaded for {data.summary.symbol}.
              </div>
            ) : (
              <>
                {!stockNews.coverageComplete && (
                  <div className="mx-5 mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    Some news sources were unavailable or returned partial data. An empty result must not be interpreted as proof that no news exists.
                  </div>
                )}
                {stockNews.items.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">
                    {stockNews.coverageComplete
                      ? `All required sources were checked; no matching stock-specific news or corporate announcements were found for ${data.summary.symbol}.`
                      : `No matching headlines were returned for ${data.summary.symbol}, but source coverage is incomplete.`}
                  </div>
                ) : (
              <div className="divide-y divide-slate-100">
                {stockNews.items.map((item, idx) => (
                  <div
                    key={`${item.id || item.source}-${idx}`}
                    className={`px-5 py-3 transition-colors ${
                      item.isRiskAlert
                        ? 'bg-rose-50/90 border-y border-rose-200'
                        : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        {safeExternalHttpsUrl(item.url) ? (
                          <a
                            href={safeExternalHttpsUrl(item.url) ?? undefined}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`text-xs font-medium inline-flex items-start gap-1.5 hover:underline ${
                              item.isRiskAlert ? 'text-rose-800 font-semibold' : 'text-slate-900 hover:text-blue-700'
                            }`}
                          >
                            <span>{item.headline}</span>
                            <ExternalLink className="w-3 h-3 shrink-0 mt-0.5" />
                          </a>
                        ) : (
                          <div
                            className={`text-xs font-medium ${
                              item.isRiskAlert ? 'text-rose-800 font-semibold' : 'text-slate-900'
                            }`}
                          >
                            {item.headline}
                          </div>
                        )}
                        <div
                          className={`flex flex-wrap items-center gap-2 text-[11px] font-mono ${
                            item.isRiskAlert ? 'text-rose-700' : 'text-slate-500'
                          }`}
                        >
                          <span>Source: {item.source}</span>
                          <span>·</span>
                          <span>{item.dateIso}</span>
                          {item.kind === 'ANNOUNCEMENT' && item.announcementTag && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-50 text-amber-800 border border-amber-200">
                              {item.announcementTag}
                            </span>
                          )}
                          {item.isRiskAlert && (
                            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-rose-100 text-rose-800 border border-rose-300">
                              RED ALERT (Fraud / Penalty / Downgrade)
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
                )}
              </>
            )}
          </div>

          {/* Upcoming Events & News (7D News, Upcoming 3M Result Announcements & 30D Bulk/Block Deals) */}
          <UpcomingEventsNewsPanel
            symbol={data.summary.symbol}
            data={catalystData}
            catalystWinRate={data.summary.catalystWinRate ?? null}
            loading={catalystLoading}
            error={catalystError}
            onRefresh={() => void loadCatalysts(symbol, true)}
          />

          {/* 14-Day Price & Return Correlation Matrix vs Top-3 Sector Peers */}
          <PeerCorrelationMatrixCard
            initialData={data.peerCorrelation}
            symbol={data.summary.symbol}
            onSelectSymbol={onSelectSymbol}
          />

          {/* Seasonality Heatmap (3-Year Monthly Returns) */}
          {data.seasonality && data.seasonality.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">3-Year Seasonality Heatmap</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Historical monthly return averages ({data.summary.symbol}). Current month historically {data.currentMonthNegative ? 'Negative (Applied -5 Score Penalty)' : 'Positive'}.
                  </p>
                </div>
                {data.currentMonthNegative && (
                  <span className="px-2 py-0.5 text-[11px] font-mono font-semibold bg-rose-50 text-rose-800 border border-rose-200 rounded">
                    Current Month Negative (-5 Penalty)
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2 pt-2">
                {data.seasonality.map((s, idx) => (
                  <div
                    key={idx}
                    className={`p-2.5 rounded border text-center ${
                      s.isPositive
                        ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                        : 'bg-rose-50/70 border-rose-200 text-rose-900'
                    }`}
                  >
                    <div className="text-xs font-bold">{s.month}</div>
                    <div className={`text-sm font-mono font-semibold mt-1 ${s.isPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {s.avgReturnPct >= 0 ? '+' : ''}{s.avgReturnPct.toFixed(1)}%
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
            </div>
          )}

          {activeSectionTab === 'EXECUTION' && (
            <div className="space-y-6">
              {/* Burst Power Profile (252D Behavioral Classification) */}
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-1.5">
                      <Zap className="w-4 h-4 text-blue-700" />
                      <h3 className="text-sm font-semibold text-slate-900">
                        Burst Power Profile (252D Lookback Classification)
                      </h3>
                    </div>

                    <div
                      className="relative inline-block"
                      onMouseEnter={() => setShowBurstTooltip(true)}
                      onMouseLeave={() => setShowBurstTooltip(false)}
                    >
                      <button
                        type="button"
                        onFocus={() => setShowBurstTooltip(true)}
                        onBlur={() => setShowBurstTooltip(false)}
                        onClick={() => setShowBurstTooltip((v) => !v)}
                        aria-label="Burst Power Profile methodology"
                        aria-expanded={showBurstTooltip}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded transition-colors"
                      >
                        <Info className="w-3.5 h-3.5 text-blue-700" />
                        <span>Methodology</span>
                      </button>

                      {showBurstTooltip && (
                        <div
                          role="tooltip"
                          className="fixed inset-x-3 top-20 sm:inset-x-auto sm:top-full sm:left-0 sm:mt-2 sm:absolute z-40 w-auto sm:w-96 max-h-[75vh] overflow-y-auto p-3.5 rounded-lg bg-slate-900 text-slate-100 shadow-xl border border-slate-700 text-[11px] leading-relaxed space-y-2"
                        >
                          <div className="font-semibold text-white flex items-center justify-between gap-1.5 border-b border-slate-700 pb-1.5">
                            <span className="flex items-center gap-1.5">
                              <Zap className="w-3.5 h-3.5 text-amber-400" />
                              <span>252D Burst Power Score Explained in %</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowBurstTooltip(false)}
                              className="sm:hidden px-1.5 py-0.5 text-[10px] text-slate-300 bg-slate-800 rounded"
                            >
                              Close
                            </button>
                          </div>
                          <p className="text-slate-300">
                            Measures how often and how strongly a stock jumps <strong className="text-emerald-300">+5% or more (Upward)</strong> vs drops <strong className="text-rose-300">-5% or more (Downward)</strong> in a day over 1 year (252 sessions):
                          </p>
                          <div className="font-mono text-[10px] bg-slate-800/90 border border-slate-700 rounded p-2 space-y-1 text-slate-200">
                            <div>• Burst Split (%): Upward % = Up Moves ÷ Total Big Moves (e.g. Up 80% / Down 20%)</div>
                            <div>• Burst Intensity (0–100%): Up 20% vs Down 20% = equal strength; Up 25% vs Down 5% = strong uptrend</div>
                            <div>• Weights: ±5–10% = 1× · ±10–19% = 2× · ±19%+ = 3×</div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {burstProfile ? (
                    <span
                      className={`px-3 py-1 font-mono text-xs font-bold rounded-md border ${
                        burstProfile.category === 'High-Intensity Accumulation'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                          : burstProfile.category === 'Distribution Trend'
                            ? 'bg-rose-50 text-rose-800 border-rose-300'
                            : burstProfile.category === 'Consolidation Zone'
                              ? 'bg-blue-50 text-blue-800 border-blue-300'
                              : 'bg-amber-50 text-amber-800 border-amber-300'
                      }`}
                    >
                      {burstProfile.category} · {burstProfile.shortTag}
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 font-mono text-[11px] text-slate-500 bg-slate-100 border border-slate-200 rounded-md">
                      Evaluating 252D Profile...
                    </span>
                  )}
                </div>

                {burstProfile ? (
                  <div className="mt-3 space-y-3">
                    <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-900">{burstProfile.headline}</span>{' '}
                        <span className="text-slate-600">{burstProfile.rationale}</span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 shrink-0">
                        Window: {burstProfile.lookbackDays}D
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
                      <div className="bg-emerald-50/40 border border-emerald-200 rounded-md p-2.5">
                        <div className="text-[10px] font-sans text-emerald-800 font-medium">Upward Burst %</div>
                        <div className="text-base font-bold text-emerald-700 mt-0.5 tabular-nums">
                          {burstProfile.upwardNorm !== null && burstProfile.upwardNorm !== undefined && burstProfile.upwardNorm !== undefined ? `Up ${burstProfile.upwardNorm.toFixed(1)}%` : 'N/A'}
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {burstProfile.upwardSharePct !== null
                            ? `${burstProfile.upwardSharePct}% of bursts · ${burstProfile.upDaysTotal}d`
                            : '—'}
                        </div>
                      </div>
                      <div className="bg-rose-50/40 border border-rose-200 rounded-md p-2.5">
                        <div className="text-[10px] font-sans text-rose-800 font-medium">Downward Burst %</div>
                        <div className="text-base font-bold text-rose-700 mt-0.5 tabular-nums">
                          {burstProfile.downwardNorm !== null && burstProfile.downwardNorm !== undefined && burstProfile.downwardNorm !== undefined ? `Down ${burstProfile.downwardNorm.toFixed(1)}%` : 'N/A'}
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {burstProfile.downwardSharePct !== null
                            ? `${burstProfile.downwardSharePct}% of bursts · ${burstProfile.downDaysTotal}d`
                            : '—'}
                        </div>
                      </div>
                      <div className="bg-slate-50/70 border border-slate-200 rounded-md p-2.5">
                        <div className="text-[10px] font-sans text-slate-500">Net Burst %</div>
                        <div
                          className={`text-base font-bold mt-0.5 tabular-nums ${
                            (burstProfile.netNorm ?? 0) > 0
                              ? 'text-emerald-700'
                              : (burstProfile.netNorm ?? 0) < 0
                                ? 'text-rose-700'
                                : 'text-slate-800'
                          }`}
                        >
                          {burstProfile.netNorm !== null && burstProfile.netNorm !== undefined && burstProfile.netNorm !== undefined
                            ? `${burstProfile.netNorm >= 0 ? '+' : ''}${burstProfile.netNorm.toFixed(1)}%`
                            : 'N/A'}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {burstProfile.netEdgePct !== null
                            ? `Split Edge: ${burstProfile.netEdgePct >= 0 ? '+' : ''}${burstProfile.netEdgePct}%`
                            : '—'}
                        </div>
                      </div>
                      <div className="bg-slate-50/70 border border-slate-200 rounded-md p-2.5">
                        <div className="text-[10px] font-sans text-slate-500">Classification</div>
                        <div className="text-xs font-bold text-slate-900 mt-1 leading-snug">
                          {burstProfile.category}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Raw +{burstProfile.upwardRaw ?? '—'} / -{burstProfile.downwardRaw ?? '—'}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 text-xs text-slate-500">
                    Computing 252D Burst Power Profile from Yahoo OHLCV &amp; NSE Bhavcopy sessions...
                  </div>
                )}
              </div>

              {/* Open-Source v3 Swing Bot Phase 1-8 Audit */}
              <div id="v3-bot-audit" className="scroll-mt-28">
                <BotStockAuditCard
                  symbol={data.summary.symbol}
                  externalRefreshSeq={externalRefreshSeq - selection.initialRefreshSeq}
                  onAnalysisLoaded={setBotAnalysis}
                />
              </div>

              {/* 6-Month Delivery A/B Breakout Backtester */}
              <StockBacktestCard symbol={data.summary.symbol} />

              {/* Paper Trading BUY / SELL Journal & Strategy Profit Tracker */}
              <div id="paper-trading-section" className="scroll-mt-28">
                <PaperTradingPanel
                  symbol={data.summary.symbol}
                  currentClose={data.summary.closePrice}
                  livePrice={liveQuote?.available ? liveQuote.livePrice : null}
                  suggestedStopLoss={data.summary.suggestedStopLoss}
                  defaultStrategyTag={
                    data.summary.uTurnStatus === 'ACTIVE_TRIGGER' ||
                    data.summary.uTurnStatus === 'CONFIRMED_SUPPORT'
                      ? 'U-Turn'
                      : data.summary.swingTier === 'TIER_1_READY'
                        ? 'Swing Tier 1'
                        : 'v3 Bot'
                  }
                  onSelectSymbol={onSelectSymbol}
                  externalSeq={paperSeq}
                />
              </div>

              {/* Personal Trade Journal */}
              <TradeJournalPanel
                symbol={data.summary.symbol}
                latestDate={data.summary.latestDate}
                currentClose={data.summary.closePrice}
                suggestedStopLoss={data.summary.suggestedStopLoss}
                defaultSetupTag={
                  data.summary.swingTier !== 'NONE'
                    ? data.summary.swingTier
                    : data.summary.uTurnStatus || ''
                }
                onSelectSymbol={onSelectSymbol}
              />

              {/* ECMS Gemini Research Panel (Untouched ECMS Workflow) */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      ECMS Evidence-Aware Gemini Research (gemini-4-hydrogen)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Replicates tools/ecms_gemini_research.py using verified Bhavcopy, Fundamental &amp; XBRL data. Supplementary research only, not a trade signal.
                    </p>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useSearchGrounding}
                        onChange={(e) => setUseSearchGrounding(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      Google Search Grounding
                    </label>
                    <button
                      onClick={handleRunGeminiResearch}
                      disabled={geminiLoading}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {geminiLoading ? 'Analyzing...' : 'Analyze Stock'}
                    </button>
                  </div>
                </div>

                {geminiError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded text-xs text-rose-800">
                    {geminiError}
                  </div>
                )}

                {geminiReport && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3 font-mono text-xs">
                        <span
                          className={`font-semibold ${
                            geminiReport.research_classification === 'STRONG'
                              ? 'text-emerald-700'
                              : geminiReport.research_classification === 'AVOID' ||
                                  geminiReport.research_classification === 'CAUTION'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }`}
                        >
                          Classification: {geminiReport.research_classification}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-700">Confidence: {geminiReport.confidence}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-500">{geminiReport.research_model}</span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">
                        not_a_trade_signal=true
                      </span>
                    </div>

                    <p className="text-xs leading-relaxed text-slate-800 bg-slate-50 border border-slate-200 rounded p-3.5">
                      {geminiReport.analyst_conclusion}
                    </p>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-2">
                        <div>
                          <div className="font-semibold text-slate-700">Business Quality</div>
                          <p className="text-slate-600 mt-0.5">{geminiReport.business_quality}</p>
                        </div>
                        <div>
                          <div className="font-semibold text-slate-700">Financial Strength</div>
                          <p className="text-slate-600 mt-0.5">{geminiReport.financial_strength}</p>
                        </div>
                        <div>
                          <div className="font-semibold text-slate-700">Growth &amp; Profitability</div>
                          <p className="text-slate-600 mt-0.5">{geminiReport.growth_and_profitability}</p>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div>
                          <div className="font-semibold text-slate-700">Debt &amp; Cashflow</div>
                          <p className="text-slate-600 mt-0.5">{geminiReport.debt_and_cashflow}</p>
                        </div>
                        <div>
                          <div className="font-semibold text-slate-700">Valuation &amp; Sector Context</div>
                          <p className="text-slate-600 mt-0.5">
                            {geminiReport.valuation} — {geminiReport.sector_context}
                          </p>
                        </div>
                        <div>
                          <div className="font-semibold text-slate-700">Latest Results &amp; Filings</div>
                          <p className="text-slate-600 mt-0.5">
                            {geminiReport.latest_results_and_announcements}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 text-xs">
                      <div>
                        <div className="font-semibold text-emerald-700 mb-1">Positive Factors</div>
                        <ul className="space-y-1 text-slate-600 list-disc list-inside">
                          {geminiReport.positive_factors.length > 0 ? (
                            geminiReport.positive_factors.map((f, i) => <li key={i}>{f}</li>)
                          ) : (
                            <li>None identified</li>
                          )}
                        </ul>
                      </div>
                      <div>
                        <div className="font-semibold text-rose-700 mb-1">Negative Factors &amp; Red Flags</div>
                        <ul className="space-y-1 text-slate-600 list-disc list-inside">
                          {[...geminiReport.negative_factors, ...geminiReport.red_flags].length > 0 ? (
                            [...geminiReport.negative_factors, ...geminiReport.red_flags].map((f, i) => (
                              <li key={i}>{f}</li>
                            ))
                          ) : (
                            <li>None flagged</li>
                          )}
                        </ul>
                      </div>
                      <div>
                        <div className="font-semibold text-amber-700 mb-1">Missing / Unverified Data</div>
                        <ul className="space-y-1 text-slate-600 list-disc list-inside">
                          {geminiReport.missing_or_unverified_data.length > 0 ? (
                            geminiReport.missing_or_unverified_data.map((f, i) => <li key={i}>{f}</li>)
                          ) : (
                            <li>None reported</li>
                          )}
                        </ul>
                      </div>
                    </div>

                    {geminiReport.web_search_queries && geminiReport.web_search_queries.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-semibold text-slate-600">Google Search Queries:</span>
                        {geminiReport.web_search_queries.map((q, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 bg-slate-50 border border-slate-200 rounded font-mono text-[10px] text-slate-600"
                          >
                            {q}
                          </span>
                        ))}
                      </div>
                    )}

                    {geminiReport.grounding_sources && geminiReport.grounding_sources.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 text-xs">
                        <div className="font-semibold text-slate-700 mb-1">Google Search Sources</div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                          {geminiReport.grounding_sources.map((src, i) => (
                            <a
                              key={i}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-700 hover:underline inline-flex items-center gap-1"
                            >
                              {src.title}
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
