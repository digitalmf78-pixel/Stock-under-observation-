import type { RiskCalculatorPrefill } from './utils/riskCalculatorPrefill';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Bell,
  Bot,
  Brain,
  Calculator,
  CalendarClock,
  ChevronDown,
  Compass,
  Filter,
  History,
  Home,
  Layers,
  Lock,
  Menu,
  Minus,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Sparkles,
  Star,
  Search,
  TrendingDown,
  TrendingUp,
  Unlock,
  Wallet,
  X,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { StockSymbolSearchInput } from './components/StockSymbolSearchInput';
import { OverviewView } from './components/OverviewView';
import { PriceAlertToastContainer } from './components/PriceAlertToastContainer';

const ScreenerView = lazy(() => import('./components/ScreenerView').then((m) => ({ default: m.ScreenerView })));
const NoChaseWaveRadarView = lazy(() => import('./components/NoChaseWaveRadarView').then((m) => ({ default: m.NoChaseWaveRadarView })));
const T2TWatchView = lazy(() => import('./components/T2TWatchView').then((m) => ({ default: m.T2TWatchView })));
const IpoSentimentView = lazy(() => import('./components/IpoSentimentView').then((m) => ({ default: m.IpoSentimentView })));
const CatalystGateView = lazy(() => import('./components/CatalystGateView').then((m) => ({ default: m.CatalystGateView })));
const CatalystsDeskView = lazy(() => import('./components/CatalystsDeskView').then((m) => ({ default: m.CatalystsDeskView })));
const ResultsView = lazy(() => import('./components/ResultsView').then((m) => ({ default: m.ResultsView })));
const StockDetailView = lazy(() => import('./components/StockDetailView').then((m) => ({ default: m.StockDetailView })));
const SignalsView = lazy(() => import('./components/SignalsView').then((m) => ({ default: m.SignalsView })));
const RiskCalculatorView = lazy(() => import('./components/RiskCalculatorView').then((m) => ({ default: m.RiskCalculatorView })));
const BotView = lazy(() => import('./components/BotView').then((m) => ({ default: m.BotView })));
const AiResearchDeskView = lazy(() => import('./components/AiResearchDeskView').then((m) => ({ default: m.AiResearchDeskView })));
const AiAdvisorPanel = lazy(() => import('./components/AiAdvisorPanel').then((m) => ({ default: m.AiAdvisorPanel })));
const BrainDepartmentsPanel = lazy(() => import('./components/BrainDepartmentsPanel').then((m) => ({ default: m.BrainDepartmentsPanel })));
const PaperTradingPanel = lazy(() => import('./components/PaperTradingPanel').then((m) => ({ default: m.PaperTradingPanel })));
const RecommendedPicksPanel = lazy(() => import('./components/RecommendedPicksPanel').then((m) => ({ default: m.RecommendedPicksPanel })));
const SwingRadarView = lazy(() => import('./components/SwingRadarView').then((m) => ({ default: m.SwingRadarView })));
const InstitutionalFootprintDashboard = lazy(() => import('./components/InstitutionalFootprintDashboard').then((m) => ({ default: m.InstitutionalFootprintDashboard })));
import { syncAndLoadPaperPortfolio } from './utils/paperTradeClient';
import { overviewRateLimitDelay, parseJsonResponseSafe, parseOptionalJsonSafe } from './utils/safeJsonFetch';
import { buildScannerReloadNotice, type ScannerReloadNoticePayload } from './utils/scannerReloadNotice';
import {
  authFetch,
  getAuthStateSnapshot,
  hasAdminToken,
  logoutAdmin,
  openAuthModal,
  refreshAuthStatus,
  subscribeAuthState,
  type ClientAuthState,
} from './utils/authClient';
import { AdminAuthModal } from './components/AdminAuthModal';
import { evaluatePriceAlerts } from './utils/priceAlerts';
import { ErrorBoundary } from './components/ErrorBoundary';
import { APP_LANGUAGE_OPTIONS, useAppLanguage } from './utils/appLanguage';
import type { ChartTradePlanOverride } from './utils/bhavcopyChartData';
import type {
  FundamentalFreshness,
  OverviewData,
  ScreenerFilterPatch,
  SignalLogEntry,
  StockDetailData,
  WatchlistResponse,
} from './types/trading';

type TabKey =
  | 'overview'
  | 'radar'
  | 'bot'
  | 'paper'
  | 'screener'
  | 'nochase'
  | 't2t'
  | 'ipo'
  | 'catalysts'
  | 'catalystsDesk'
  | 'stock'
  | 'ai'
  | 'advisor'
  | 'brain'
  | 'signals'
  | 'risk'
  | 'footprint'
  | 'results';
type BotScopeKey = 'LIQUID_TIERS' | 'TOP_SECTORS' | 'DELIV_HIGH' | 'WATCHLIST' | 'IPO';

interface NavRouteEntry {
  tab: TabKey;
  symbol: string;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [paperTabSeq, setPaperTabSeq] = useState(0);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('360ONE');
  const [chartPlanOverride, setChartPlanOverride] = useState<ChartTradePlanOverride | null>(null);
  const [aiResearchSymbol, setAiResearchSymbol] = useState<string>('');
  const [navHistory, setNavHistory] = useState<NavRouteEntry[]>([
    { tab: 'overview', symbol: '360ONE' },
  ]);
  const [navIndex, setNavIndex] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewWarmupNote, setOverviewWarmupNote] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewRetryTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const [riskPrefill, setRiskPrefill] = useState<RiskCalculatorPrefill | null>(null);
  const [screenerSector, setScreenerSector] = useState<string>('ALL');
  const [sectorResetSeq, setSectorResetSeq] = useState(0);
  const [screenerFreshness, setScreenerFreshness] = useState<FundamentalFreshness | 'ALL'>('ALL');
  const [freshnessResetSeq, setFreshnessResetSeq] = useState(0);
  const [screenerPreset, setScreenerPreset] = useState<{
    seq: number;
    patch: ScreenerFilterPatch;
  } | null>(null);
  const [botScopePreset, setBotScopePreset] = useState<{
    seq: number;
    scope: BotScopeKey;
  } | null>(null);
  const [sentimentOpen, setSentimentOpen] = useState(false);
  const sentimentRef = useRef<HTMLDivElement | null>(null);
  const [headerStockSearch, setHeaderStockSearch] = useState('');
  const [mobileHeaderSearchOpen, setMobileHeaderSearchOpen] = useState(false);
  const desktopSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('app_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('app_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  // Starred Watchlist & U-Turn Entry Trigger notification state
  const [watchlistData, setWatchlistData] = useState<WatchlistResponse>({
    symbols: [],
    items: [],
    triggered: [],
    triggeredCount: 0,
  });
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const watchlistRef = useRef<HTMLDivElement | null>(null);
  const watchlistSet = useMemo(
    () => new Set(watchlistData.symbols),
    [watchlistData.symbols]
  );

  // Periodic background monitor state for selectedSymbol stale/unverified auto save-to-cache
  const [stockRefreshSeq, setStockRefreshSeq] = useState(0);
  const [cacheSyncNotice, setCacheSyncNotice] = useState<string | null>(null);
  const syncInFlightRef = useRef<boolean>(false);
  const lastSyncAttemptRef = useRef<Map<string, number>>(new Map());

  // 1-click Full Scanner Reload state
  const [scannerReloading, setScannerReloading] = useState(false);
  const [scannerReloadSeq, setScannerReloadSeq] = useState(0);
  const [scannerNotice, setScannerNotice] = useState<{ tone: 'ok' | 'err' | 'warn'; text: string } | null>(
    null
  );
  const [authState, setAuthState] = useState<ClientAuthState>(() => getAuthStateSnapshot());
  const [appLanguage, setAppLanguage] = useAppLanguage();
  const [showScrollTop, setShowScrollTop] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setShowScrollTop(window.scrollY > 500);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (sentimentRef.current && !sentimentRef.current.contains(e.target as Node)) {
        setSentimentOpen(false);
      }
      if (watchlistRef.current && !watchlistRef.current.contains(e.target as Node)) {
        setWatchlistOpen(false);
      }
    };
    const handleKeyShortcuts = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSentimentOpen(false);
        setWatchlistOpen(false);
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (desktopSearchInputRef.current && window.innerWidth >= 1024) {
          desktopSearchInputRef.current.focus();
          desktopSearchInputRef.current.select();
        } else {
          setMobileHeaderSearchOpen(true);
        }
        return;
      }

      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/') {
        if (desktopSearchInputRef.current && window.innerWidth >= 1024) {
          e.preventDefault();
          desktopSearchInputRef.current.focus();
        }
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyShortcuts);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyShortcuts);
    };
  }, []);

  const clearOverviewRetryTimer = () => {
    if (overviewRetryTimerRef.current !== null) {
      window.clearTimeout(overviewRetryTimerRef.current);
      overviewRetryTimerRef.current = null;
    }
  };

  const overviewRequestId = useRef(0);
  const fetchOverview = async (isInitial = false, retryAttempt = 0, startedAt = Date.now()) => {
    const requestId = ++overviewRequestId.current;
    clearOverviewRetryTimer();
    if (isInitial) setOverviewLoading(true);
    setOverviewError(null);
    let scheduledRetry = false;
    const pauseIfThrottled = (res: Response) => {
      const delay = overviewRateLimitDelay(res, retryAttempt);
      if (delay === null) return false;
      if (!isMountedRef.current || requestId !== overviewRequestId.current) return true;
      if (Date.now() + delay > startedAt + 15 * 60_000) {
        setOverviewWarmupNote(null);
        setOverviewError('Scanner rate limit reached. Automatic checks paused. Try again later.');
        return true;
      }
      scheduledRetry = true;
      setOverviewLoading(true);
      setOverviewWarmupNote(`Scanner rate limit reached. Retrying in ${Math.ceil(delay / 1000)} seconds.`);
      overviewRetryTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current && requestId === overviewRequestId.current) {
          void fetchOverview(isInitial, retryAttempt + 1, startedAt);
        }
      }, delay);
      return true;
    };
    try {
      const res = await fetch('/api/overview');
      if (pauseIfThrottled(res)) return;
      const json = await parseJsonResponseSafe<OverviewData>(res);
      if (!isMountedRef.current || requestId !== overviewRequestId.current) return;
      setOverview(json);
      setOverviewWarmupNote(null);
      const priceSnapshot: Record<string, number> = {};
      for (const row of json.topDeliveryMovers || []) {
        if (row.symbol && typeof row.closePrice === 'number' && row.closePrice > 0) {
          priceSnapshot[row.symbol] = row.closePrice;
        }
      }
      evaluatePriceAlerts(priceSnapshot);
      if (isInitial && json.topDeliveryMovers?.[0]?.symbol) {
        setSelectedSymbol(json.topDeliveryMovers[0].symbol);
      }
      if (isInitial && retryAttempt > 0) {
        void fetchWatchlist();
        void syncAndLoadPaperPortfolio({ live: false }).catch(() => undefined);
      }
    } catch (err) {
      if (!isMountedRef.current || requestId !== overviewRequestId.current) return;
      const errMsg = (err as Error).message || 'Failed to load pipeline overview';
      if (Date.now() - startedAt < 15 * 60_000 && (isInitial || /warming up|HTTP 503/i.test(errMsg))) {
        let warmingUp = false;
        let sessionsInfo = '';
        try {
          const healthRes = await fetch('/api/health');
          if (pauseIfThrottled(healthRes)) return;
          const health = await parseOptionalJsonSafe<{
            warmingUp?: boolean;
            startup?: { stage: string; completed: number; total: number; failed: boolean };
            sessionsLoaded?: number;
            minRequiredSessions?: number;
          }>(healthRes);
          if (requestId !== overviewRequestId.current || !isMountedRef.current) return;
          if (health?.warmingUp && health.startup?.failed) {
            setOverviewWarmupNote(null);
            setOverviewError('Scanner startup failed at: ' + health.startup.stage);
            return;
          }
          if (health?.warmingUp) {
            warmingUp = true;
            if (typeof health.sessionsLoaded === 'number') {
              sessionsInfo = ` (${health.sessionsLoaded} files validated, minimum ${health.minRequiredSessions ?? 200})`;
            }
            if (health.startup) {
              const { stage, completed, total } = health.startup;
              sessionsInfo += ' · ' + stage + (total > 0 ? ' ' + completed + '/' + total : '');
            }
          }
        } catch {
          if (requestId !== overviewRequestId.current || !isMountedRef.current) return;
          warmingUp = false;
        }
        const canRetryNonWarmup = retryAttempt < 12;
        const isTransient =
          warmingUp ||
          (canRetryNonWarmup &&
            /HTML page|HTTP 50[234]|Failed to fetch|NetworkError|Load failed|warming up/i.test(
              errMsg
            ));
        if (isTransient && isMountedRef.current) {
          scheduledRetry = true;
          const delayMs = warmingUp ? Math.min(10000, 1500 + retryAttempt * 500) : Math.min(3500, 1000 + retryAttempt * 400);
          setOverviewWarmupNote(
            `NSE Bhavcopy & V8 pipeline load ho raha hai${sessionsInfo} — auto-retry (${retryAttempt + 1})...`
          );
          overviewRetryTimerRef.current = window.setTimeout(() => {
            if (isMountedRef.current) {
              void fetchOverview(isInitial, retryAttempt + 1, startedAt);
            }
          }, delayMs);
          return;
        }
      }
      setOverviewWarmupNote(null);
      setOverviewError(Date.now() - startedAt >= 15 * 60_000
        ? 'Scanner still unavailable after 15 minutes. Automatic checks paused. Use Retry.'
        : errMsg);
    } finally {
      if (!scheduledRetry && isMountedRef.current && requestId === overviewRequestId.current) {
        setOverviewLoading(false);
      }
    }
  };

  const fetchWatchlist = async () => {
    try {
      const res = await fetch('/api/watchlist');
      const json = await parseOptionalJsonSafe<WatchlistResponse>(res);
      if (json) setWatchlistData(json);
    } catch {
      // ignore transient network errors
    }
  };

  const handleToggleWatchlist = async (sym: string) => {
    const cleaned = sym.trim().toUpperCase();
    if (!cleaned) return;
    try {
      const res = await authFetch('/api/watchlist/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: cleaned }),
      });
      const json = await parseOptionalJsonSafe<WatchlistResponse>(res);
      if (!json) return;
      setWatchlistData({
        symbols: json.symbols || [],
        items: json.items || [],
        triggered: json.triggered || [],
        triggeredCount: json.triggeredCount || 0,
      });
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    const unsub = subscribeAuthState(setAuthState);
    void refreshAuthStatus();
    void fetchOverview(true);
    void fetchWatchlist();
    void syncAndLoadPaperPortfolio({ live: false }).catch(() => undefined);
    return () => {
      isMountedRef.current = false;
      clearOverviewRetryTimer();
      unsub();
    };
  }, []);

  useEffect(() => {
    if (authState.authenticated) {
      void syncAndLoadPaperPortfolio({ live: false }).catch(() => undefined);
    }
  }, [authState.authenticated]);

  useEffect(() => {
    if (scannerReloadSeq > 0 || stockRefreshSeq > 0) {
      void fetchWatchlist();
    }
  }, [scannerReloadSeq, stockRefreshSeq]);

  const handleReloadFullScanner = async () => {
    if (scannerReloading) return;
    setScannerReloading(true);
    setScannerNotice(null);
    try {
      const res = await authFetch('/api/scanner/reload-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await parseJsonResponseSafe<ScannerReloadNoticePayload>(res);
      await fetchOverview(false);
      setScannerReloadSeq((n) => n + 1);
      setStockRefreshSeq((n) => n + 1);
      setScannerNotice(buildScannerReloadNotice(json));
    } catch (err) {
      setScannerNotice({
        tone: 'err',
        text: `Full scanner reload failed: ${(err as Error).message}`,
      });
    } finally {
      setScannerReloading(false);
    }
  };

  const handleGlobalRetry = async () => {
    setOverviewError(null);
    setScannerNotice(null);
    setCacheSyncNotice(null);
    syncInFlightRef.current = false;
    lastSyncAttemptRef.current.clear();

    setScreenerSector('ALL');
    setScreenerFreshness('ALL');

    setScannerReloadSeq((n) => n + 1);
    setStockRefreshSeq((n) => n + 1);
    setPaperTabSeq((n) => n + 1);

    await Promise.all([fetchOverview(true), fetchWatchlist()]);
  };

  // Periodic background monitor: checks selectedSymbol fundamental state & triggers save-to-cache when stale or unverified
  useEffect(() => {
    if (!selectedSymbol || !overview) return;
    let cancelled = false;

    const verifyAndAutoCacheSelectedSymbol = async () => {
      const sym = selectedSymbol.trim().toUpperCase();
      if (!sym || syncInFlightRef.current) return;

      const lastTry = lastSyncAttemptRef.current.get(sym) ?? 0;
      if (Date.now() - lastTry < 5 * 60 * 1000) return;

      try {
        const res = await fetch(`/api/stock/${encodeURIComponent(sym)}`);
        if (cancelled) return;
        const detail = await parseOptionalJsonSafe<StockDetailData>(res);
        if (!detail || cancelled) return;

        const swingTier = detail.summary?.swingTier;
        if (!swingTier || swingTier === 'NONE' || cancelled) return;

        const auditTier = detail.fundamentalAuditRows?.[0]?.freshnessTier;
        const freshness = detail.summary?.fundamentalFreshness;
        const isStaleOrUnverified =
          auditTier === 'UNVERIFIED' ||
          auditTier === 'OVER_3M' ||
          freshness === 'NOT_AVAILABLE' ||
          freshness === 'STALE';

        if (!isStaleOrUnverified || cancelled || !hasAdminToken()) return;

        syncInFlightRef.current = true;
        lastSyncAttemptRef.current.set(sym, Date.now());
        setCacheSyncNotice(`Auto-saving ${sym} fundamentals...`);

        const saveRes = await authFetch('/api/fundamentals/save-to-cache', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: sym }),
        });

        const saveJson = await parseOptionalJsonSafe<{ saved?: boolean; totalSavedCount?: number }>(saveRes);
        if (saveJson && !cancelled) {
          if (saveJson.saved) {
            setStockRefreshSeq((n) => n + 1);
            setCacheSyncNotice(`Cached ${sym} (${saveJson.totalSavedCount ?? ''} total)`);
            void fetchOverview(false);
            window.setTimeout(() => {
              if (!cancelled) setCacheSyncNotice(null);
            }, 6000);
          } else {
            setCacheSyncNotice(null);
          }
        }
      } catch {
        // Ignore transient network errors during background monitor tick
      } finally {
        syncInFlightRef.current = false;
      }
    };

    const initialTimer = window.setTimeout(() => {
      void verifyAndAutoCacheSelectedSymbol();
    }, 1200);

    const intervalId = window.setInterval(() => {
      void verifyAndAutoCacheSelectedSymbol();
    }, 30_000);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [selectedSymbol]);

  const navigateTo = (nextTab: TabKey, nextSymbol?: string) => {
    const cleanedSymbol = nextSymbol ? nextSymbol.toUpperCase() : selectedSymbol;
    if (nextSymbol) {
      setSelectedSymbol(cleanedSymbol);
    }
    setActiveTab(nextTab);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });

    setNavHistory((prev) => {
      const sliced = prev.slice(0, navIndex + 1);
      const current = sliced[sliced.length - 1];
      if (current && current.tab === nextTab && current.symbol === cleanedSymbol) {
        return sliced;
      }
      const next = [...sliced, { tab: nextTab, symbol: cleanedSymbol }].slice(-40);
      setNavIndex(next.length - 1);
      return next;
    });
  };

  const handleGoBack = () => {
    if (navIndex <= 0) return;
    const targetIdx = navIndex - 1;
    const target = navHistory[targetIdx];
    if (!target) return;
    setNavIndex(targetIdx);
    setSelectedSymbol(target.symbol);
    setActiveTab(target.tab);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleGoHome = () => {
    navigateTo('overview');
  };

  const openScreenerWithPreset = (patch: ScreenerFilterPatch) => {
    if (patch.sector !== undefined) {
      setScreenerSector(patch.sector);
    }
    if (patch.freshness !== undefined) {
      setScreenerFreshness(patch.freshness);
    }
    setScreenerPreset((prev) => ({
      seq: (prev?.seq ?? 0) + 1,
      patch,
    }));
    navigateTo('screener');
  };

  const openBotWithScope = (scope: BotScopeKey) => {
    setBotScopePreset((prev) => ({
      seq: (prev?.seq ?? 0) + 1,
      scope,
    }));
    navigateTo('bot');
  };

  const handleSelectSymbol = (
    symbol: string,
    planOverride?: ChartTradePlanOverride | null
  ) => {
    const cleaned = symbol.trim().toUpperCase();
    if (!cleaned) return;
    if (planOverride && planOverride.symbol.trim().toUpperCase() === cleaned) {
      setChartPlanOverride({ ...planOverride, symbol: cleaned });
    } else {
      setChartPlanOverride((prev) => (prev && prev.symbol === cleaned ? prev : null));
    }
    navigateTo('stock', cleaned);
  };

  const handleSendSignalToRisk = (sig: SignalLogEntry) => {
    const entry = sig.entryZoneHigh ?? sig.closePrice ?? 0;
    const stop = sig.stopLoss ?? entry * 0.93;
    const targetMatch = sig.targetRiskReward.match(/^([\d.]+)/);
    const target = targetMatch ? Number(targetMatch[1]) : null;
    setRiskPrefill({
      symbol: sig.symbol,
      entryPrice: Number(entry.toFixed(2)),
      stopLoss: Number(stop.toFixed(2)),
      targetPrice: Number.isFinite(target) ? target : null,
    });
    navigateTo('risk');
  };

  const handleSendStockToRisk = (symbol: string, entryPrice: number, stopLoss: number) => {
    setRiskPrefill({
      symbol,
      entryPrice,
      stopLoss,
      targetPrice: Number((entryPrice * 1.15).toFixed(2)),
    });
    navigateTo('risk');
  };

  const navGroups: Array<{
    group: string;
    items: Array<{ key: TabKey; label: string; icon: typeof Activity }>;
  }> = [
    {
      group: 'Core Scanners',
      items: [
        { key: 'overview', label: 'Pipeline Overview', icon: BarChart3 },
        { key: 'results', label: 'Upcoming Results & Earnings', icon: CalendarClock },
        { key: 'radar', label: 'My Swing Radar', icon: Compass },
        { key: 'screener', label: 'Delivery & RVOL Screener', icon: Filter },
        { key: 'nochase', label: 'No-Chase Wave Radar', icon: Zap },
        { key: 'catalysts', label: '3M Results & Catalyst Gate', icon: CalendarClock },
        { key: 'catalystsDesk', label: 'Catalysts Desk', icon: Newspaper },
      ],
    },
    {
      group: 'Deep Research & AI',
      items: [
        { key: 'stock', label: 'Stock Deep-Dive & ECMS', icon: Activity },
        { key: 'ai', label: 'AI Research Desk', icon: Sparkles },
        { key: 'advisor', label: 'AI Trading Advisor', icon: Bot },
        { key: 'brain', label: 'AI Brain Brief', icon: Brain },
        { key: 'footprint', label: 'Institutional Footprint', icon: ShieldCheck },
        { key: 'ipo', label: 'IPO Sentiment & Analysis', icon: Layers },
      ],
    },
    {
      group: 'Execution & Risk',
      items: [
        { key: 'bot', label: 'Open-Source Bot (v3)', icon: Bot },
        { key: 'paper', label: 'Paper Trading & Picks', icon: Wallet },
        { key: 'risk', label: 'Risk & Position Sizer', icon: Calculator },
        { key: 'signals', label: 'Signal History Log', icon: History },
        { key: 't2t', label: 'T2T Exclusion Watch (BE/BZ)', icon: ShieldCheck },
      ],
    },
  ];

  const navItems = navGroups.flatMap((g) => g.items);

  const tabTitles: Record<TabKey, string> = {
    overview: 'Pipeline Overview',
    results: 'Upcoming Results & Earnings Observation Watch',
    radar: 'My Swing Radar (Calm High-Conviction Setups)',
    bot: 'Open-Source v3 Swing Trading Bot',
    paper: 'Paper Trading Journal, Strategy P&L & All-Filter Picks',
    screener: 'Delivery A/B & RVOL Screener',
    nochase: 'No-Chase Setup & Wave Radar',
    t2t: 'T2T Exclusion Watch (BE/BZ)',
    ipo: 'IPO Sentiment & Analysis (<1Y)',
    catalysts: '3M Results Priority & Rejection Gate',
    catalystsDesk: 'Catalysts & News Desk (Pure Feed)',
    footprint: 'Institutional Footprint Swing Engine',
    stock: `Stock Deep-Dive / ${selectedSymbol}`,
    ai: 'AI Research Desk (Google Search Grounded)',
    advisor: 'AI Trading Advisor (Scanner + Episodic Memory)',
    brain: 'Silent Multi-Department AI Brain Brief',
    signals: 'Signal History & Watchlist',
    risk: 'Portfolio Risk & Position Sizer',
  };

  const mobileShortTitles: Record<TabKey, string> = {
    overview: 'Overview',
    results: 'Results',
    radar: 'Swing Radar',
    bot: 'v3 Swing Bot',
    paper: 'Paper & Picks',
    screener: 'Screener',
    nochase: 'No-Chase',
    t2t: 'T2T Watch',
    ipo: 'IPO Analysis',
    catalysts: '3M Catalysts',
    catalystsDesk: 'Catalysts Desk',
    footprint: 'Footprint',
    stock: selectedSymbol,
    ai: 'AI Research',
    advisor: 'AI Advisor',
    brain: 'AI Brain',
    signals: 'Signals',
    risk: 'Risk Sizer',
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex overflow-x-clip">
      {/* Desktop Sidebar (Collapsible rail for laptop screens) */}
      <aside
        className={`hidden lg:flex lg:flex-col lg:sticky lg:top-0 lg:h-screen bg-white border-r border-slate-200 shrink-0 transition-[width] duration-200 ${
          sidebarCollapsed ? 'lg:w-16' : 'lg:w-60'
        }`}
      >
        <div
          className={`h-14 flex items-center border-b border-slate-200 shrink-0 ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!sidebarCollapsed && (
            <span className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap truncate">
              NSE V8 &amp; ECMS
            </span>
          )}
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors shrink-0"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-3">
          {navGroups.map((group, gIdx) => (
            <div key={group.group} className="space-y-0.5">
              {!sidebarCollapsed ? (
                <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {group.group}
                </div>
              ) : (
                gIdx > 0 && <div className="my-1.5 border-t border-slate-100" />
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => navigateTo(item.key)}
                    title={item.label}
                    aria-label={item.label}
                    className={`w-full flex items-center rounded-md transition-colors text-xs font-medium whitespace-nowrap ${
                      sidebarCollapsed
                        ? 'justify-center px-0 py-2.5'
                        : 'gap-2.5 px-2.5 py-2 text-left'
                    } ${
                      active
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div
          className={`border-t border-slate-200 text-[11px] text-slate-500 shrink-0 ${
            sidebarCollapsed ? 'p-2.5 text-center' : 'p-3.5 space-y-1'
          }`}
        >
          {sidebarCollapsed ? (
            <div
              className="font-mono text-[10px] text-slate-500"
              title={
                overview
                  ? `Research & Shadow Only · Latest EOD: ${overview.latestSessionDate}`
                  : 'Research & Shadow Only'
              }
            >
              EOD
            </div>
          ) : (
            <>
              <div className="font-medium text-slate-700">Research &amp; Shadow Only</div>
              <div>No automated broker orders</div>
              {overview && (
                <div className="font-mono pt-0.5 text-slate-400">
                  Latest EOD: {overview.latestSessionDate}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] h-full bg-white border-r border-slate-200 flex flex-col overflow-y-auto">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 shrink-0">
              <span className="text-sm font-bold text-slate-900">NSE V8 &amp; ECMS</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      navigateTo(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-md text-left transition-colors ${
                      active
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 space-y-2 bg-slate-50/70">
              {/* Language Switcher for mobile */}
              <div className="flex items-center justify-between gap-2 pb-1">
                <span className="text-[11px] font-medium text-slate-600">Analysis Bhasha:</span>
                <div
                  role="group"
                  aria-label="Global Analysis Language Mobile"
                  className="inline-flex items-center gap-0.5 p-0.5 bg-slate-200/80 rounded-md"
                >
                  {APP_LANGUAGE_OPTIONS.map((opt) => {
                    const active = appLanguage === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAppLanguage(opt.id)}
                        aria-pressed={active}
                        className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
                          active
                            ? 'bg-white text-slate-900 shadow-xs font-semibold'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
              {/* Admin Lock / Unlock button for mobile */}
              {authState.authenticated ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    void logoutAdmin();
                  }}
                  className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors"
                >
                  <Unlock className="w-4 h-4 text-emerald-700" />
                  <span>Admin Session Unlocked (Tap to Lock)</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    openAuthModal();
                  }}
                  className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-md transition-colors"
                >
                  <Lock className="w-4 h-4 text-slate-600" />
                  <span>{authState.needsSetup ? 'Set Admin Passcode' : 'Unlock Admin Controls'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  void handleReloadFullScanner();
                }}
                disabled={scannerReloading}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scannerReloading ? 'animate-spin' : ''}`} />
                <span>{scannerReloading ? 'Reloading Scanner...' : 'Reload Full Scanner'}</span>
              </button>
              {overview && (
                <div className="text-[11px] font-mono text-slate-500 text-center">
                  Latest EOD: {overview.latestSessionDate} · Research Only
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Compact mobile bar (48px), full desktop bar (56px) */}
        <header className="sticky top-0 z-30 h-12 lg:h-14 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-3 shrink-0">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden min-w-[38px] min-h-[38px] flex items-center justify-center text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-md shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="inline-flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleGoBack}
                disabled={navIndex <= 0}
                title="Go Back"
                aria-label="Go Back"
                className="inline-flex items-center justify-center gap-1 min-w-[38px] min-h-[38px] sm:min-w-0 sm:min-h-0 px-2 py-1.5 sm:px-2 sm:py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:pointer-events-none border border-slate-200 rounded-md transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Back</span>
              </button>
              <button
                type="button"
                onClick={handleGoHome}
                disabled={activeTab === 'overview'}
                title="Go to Pipeline Overview Home"
                aria-label="Home"
                className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:pointer-events-none border border-slate-200 rounded-md transition-colors"
              >
                <Home className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Home</span>
              </button>
            </div>
            <div className="text-xs text-slate-500 truncate min-w-0 flex-1">
              <span className="xl:hidden font-semibold text-slate-900 truncate block">
                {mobileShortTitles[activeTab]}
              </span>
              <span className="hidden xl:inline truncate">
                <button
                  type="button"
                  onClick={handleGoHome}
                  className="hidden 2xl:inline hover:text-slate-900 hover:underline transition-colors"
                >
                  NSE V8 &amp; ECMS
                </button>
                <span className="hidden 2xl:inline mx-1.5 text-slate-300">/</span>
                <span className="font-medium text-slate-900">{tabTitles[activeTab]}</span>
              </span>
              {cacheSyncNotice && (
                <span className="hidden 2xl:inline">
                  <span className="mx-2 text-slate-300">·</span>
                  <span className="font-mono text-[11px] text-blue-700">{cacheSyncNotice}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 xl:gap-2 shrink-0">
            {/* Desktop Quick Stock Search Bar */}
            <div className="hidden lg:block w-44 xl:w-48 2xl:w-60 text-slate-900">
              <StockSymbolSearchInput
                inputRef={desktopSearchInputRef}
                shortcutHint="Ctrl+K"
                value={headerStockSearch}
                onChange={setHeaderStockSearch}
                onSelectSuggestion={(item) => {
                  setHeaderStockSearch('');
                  handleSelectSymbol(item.symbol);
                }}
                onEnterSubmit={(raw, topMatch) => {
                  const target = topMatch?.symbol || raw.trim().toUpperCase();
                  if (target) {
                    setHeaderStockSearch('');
                    handleSelectSymbol(target);
                  }
                }}
                allowEmptySuggestions={true}
                placeholder="Search stock..."
                ariaLabel="Search stock across NSE Mainboard"
                limit={8}
              />
            </div>

            {/* Mobile/Tablet Search Toggle Button */}
            <button
              type="button"
              onClick={() => setMobileHeaderSearchOpen((v) => !v)}
              title="Search NSE Stocks"
              aria-label="Search NSE Stocks"
              className="lg:hidden inline-flex items-center justify-center p-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors"
            >
              <Search className="w-4 h-4" />
            </button>
            {/* Global Analysis Language Switcher (Hinglish | हिंदी | EN) */}
            <div
              role="group"
              aria-label="Global Analysis Language"
              title="Analysis Language (Hinglish / हिंदी / English)"
              className="hidden sm:inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-md shrink-0"
            >
              {APP_LANGUAGE_OPTIONS.map((opt) => {
                const active = appLanguage === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAppLanguage(opt.id)}
                    aria-pressed={active}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                );
              })}
            </div>

            {overview?.marketSentiment && (() => {
              const ms = overview.marketSentiment;
              const isBull = ms.status === 'BULLISH';
              const isBear = ms.status === 'BEARISH';
              const toneBox = isBull
                ? 'border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 text-emerald-900'
                : isBear
                  ? 'border-rose-200 bg-rose-50/60 hover:bg-rose-50 text-rose-900'
                  : 'border-amber-200 bg-amber-50/60 hover:bg-amber-50 text-amber-900';
              const toneLabel = isBull
                ? 'text-emerald-700'
                : isBear
                  ? 'text-rose-700'
                  : 'text-amber-700';
              const barColor = isBull
                ? 'bg-emerald-600'
                : isBear
                  ? 'bg-rose-600'
                  : 'bg-amber-500';
              const StatusIcon = isBull ? TrendingUp : isBear ? TrendingDown : Minus;

              return (
                <div ref={sentimentRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setSentimentOpen((v) => !v)}
                    aria-expanded={sentimentOpen}
                    aria-label="Market Sentiment EOD breakdown"
                    className={`flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 min-h-[36px] sm:min-h-0 border rounded-md text-[11px] sm:text-xs transition-colors whitespace-nowrap shrink-0 ${toneBox}`}
                  >
                    <StatusIcon className={`w-3.5 h-3.5 shrink-0 ${toneLabel}`} />
                    <span className="hidden 2xl:inline text-[11px] font-medium text-slate-600">
                      Market Sentiment:
                    </span>
                    <span className={`font-semibold tracking-tight ${toneLabel}`}>
                      {ms.status}
                    </span>
                    <div
                      className="hidden sm:flex items-center gap-1.5 pl-1 border-l border-slate-200/80"
                      title={`EOD Score ${ms.score}/100`}
                    >
                      <div className="w-10 2xl:w-12 h-1.5 bg-slate-200/80 rounded-sm overflow-hidden">
                        <div
                          className={`h-full ${barColor} transition-all duration-300`}
                          style={{ width: `${ms.score}%` }}
                        />
                      </div>
                      <span className="font-mono text-[11px] font-semibold text-slate-800">
                        {ms.score}
                      </span>
                    </div>
                    <span className="hidden 2xl:inline font-mono text-[11px] text-slate-500 pl-1 border-l border-slate-200/80">
                      Deliv {ms.deliveryAccumPct.toFixed(0)}%
                    </span>
                    <ChevronDown
                      className={`w-3 h-3 text-slate-400 transition-transform ${
                        sentimentOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {sentimentOpen && (
                    <div className="fixed inset-x-3 top-14 sm:inset-x-auto sm:top-auto sm:absolute sm:right-0 sm:mt-2 w-auto sm:w-96 max-h-[78vh] overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl z-50 p-4 text-xs">
                      <div className="flex items-start justify-between pb-2.5 border-b border-slate-100 gap-2">
                        <div>
                          <div className="text-[11px] font-medium text-slate-500">
                            NSE Mainboard Market Sentiment
                          </div>
                          <div className="mt-0.5 flex items-center gap-2">
                            <span className={`text-sm font-bold ${toneLabel}`}>{ms.status}</span>
                            <span className="font-mono text-xs font-semibold text-slate-800">
                              {ms.score}/100
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono text-[11px] text-slate-400">
                            EOD {ms.asOfDate}
                          </span>
                          <button
                            type="button"
                            onClick={() => setSentimentOpen(false)}
                            aria-label="Close Market Sentiment details"
                            className="min-w-[44px] min-h-[44px] -mr-2 -mt-1 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2.5">
                        <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5">
                          <div className="text-[11px] text-slate-500">Delivery Flow (&gt;=1.2x)</div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900">
                            {ms.deliveryExpandingUp} Up / {ms.deliveryExpandingDown} Down
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {ms.deliveryAccumPct.toFixed(1)}% accumulation
                          </div>
                        </div>

                        <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5">
                          <div className="text-[11px] text-slate-500">High-RVOL (&gt;1.5x)</div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900">
                            {ms.highRvolUp} Up / {ms.highRvolDown} Down
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            Institutional participation
                          </div>
                        </div>

                        <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5">
                          <div className="text-[11px] text-slate-500">EOD Breadth (A/D)</div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900">
                            {ms.advancers} / {ms.decliners}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {ms.breadthPct.toFixed(1)}% advancing
                          </div>
                        </div>

                        <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5">
                          <div className="text-[11px] text-slate-500">Above EMA21 / EMA44</div>
                          <div className="mt-0.5 font-mono font-semibold text-slate-900">
                            {ms.aboveEma21Pct.toFixed(1)}% EMA21 · {(ms.aboveEma44Pct ?? 0).toFixed(1)}% EMA44
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {ms.ema21EligibleCount
                              ? `${ms.aboveEma21Count ?? 0}/${ms.ema21EligibleCount} eligible`
                              : `Avg Deliv ${ms.avgDeliveryPct.toFixed(1)}%`}{' '}
                            · A/B {ms.unionPct.toFixed(1)}%
                          </div>
                        </div>
                      </div>

                      <div className="mt-2.5 bg-emerald-50/50 border border-emerald-200 rounded-md p-2.5 flex items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-medium text-emerald-900">
                            EMA 21 / EMA 44 Bullish Trend
                          </div>
                          <div className="font-mono text-[11px] text-emerald-700">
                            {ms.aboveEma21And44Pct !== undefined
                              ? `${ms.aboveEma21And44Pct.toFixed(1)}%${
                                  ms.ema21And44EligibleCount
                                    ? ` (${ms.aboveEma21And44Count ?? 0}/${ms.ema21And44EligibleCount})`
                                    : ''
                                } EMA21 > EMA44`
                              : 'EMA 21/44 Breadth'}{' '}
                            · {ms.emaCrossBullishCount ?? 0} fresh 5D crosses
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSentimentOpen(false);
                              openScreenerWithPreset({
                                delivery: 'ALL',
                                liquidity: 'PASS',
                                emaCross: 'BULLISH_ALIGNED',
                                sort: 'rvol',
                                dir: 'desc',
                              });
                            }}
                            className="min-h-[32px] sm:min-h-0 px-2.5 py-1.5 sm:px-2 sm:py-1 text-[11px] sm:text-[10px] font-mono font-semibold bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded transition-colors"
                          >
                            21&gt;44
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSentimentOpen(false);
                              openScreenerWithPreset({
                                delivery: 'ALL',
                                liquidity: 'ALL',
                                emaCross: 'RECENT_CROSS',
                                sort: 'rvol',
                                dir: 'desc',
                              });
                            }}
                            className="min-h-[32px] sm:min-h-0 px-2.5 py-1.5 sm:px-2 sm:py-1 text-[11px] sm:text-[10px] font-mono font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded transition-colors"
                          >
                            5D Cross
                          </button>
                        </div>
                      </div>

                      <p className="mt-3 text-[11px] leading-relaxed text-slate-600">
                        {ms.summary}
                      </p>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Watchlist & U-Turn Entry Trigger Notification Badge */}
            <div ref={watchlistRef} className="relative">
              <button
                type="button"
                onClick={() => setWatchlistOpen((v) => !v)}
                aria-expanded={watchlistOpen}
                aria-label={`Watchlist notifications: ${watchlistData.triggeredCount} U-Turn entry triggers`}
                className={`relative inline-flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 min-h-[36px] sm:min-h-0 border rounded-md text-xs transition-colors whitespace-nowrap shrink-0 ${
                  watchlistData.triggeredCount > 0
                    ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100/70 text-emerald-900'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <Bell
                  className={`w-3.5 h-3.5 ${
                    watchlistData.triggeredCount > 0 ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                />
                <span className="hidden sm:inline font-medium">
                  <span className="hidden 2xl:inline">Watchlist </span>({watchlistData.symbols.length})
                </span>
                {watchlistData.triggeredCount > 0 && (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono font-bold text-white bg-emerald-600 rounded-full tabular-nums"
                    title={`${watchlistData.triggeredCount} starred stock(s) meet U-Turn Entry Trigger criteria`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    <span>{watchlistData.triggeredCount}</span>
                    <span className="hidden sm:inline">U-Turn</span>
                  </span>
                )}
              </button>

              {watchlistOpen && (
                <div className="fixed inset-x-3 top-14 sm:inset-x-auto sm:top-auto sm:absolute sm:right-0 sm:mt-2 w-auto sm:w-96 max-h-[78vh] overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl z-50 text-xs">
                  <div className="px-4 py-3 border-b border-slate-100 flex items-start justify-between gap-2 bg-slate-50/70">
                    <div>
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-400" />
                        Starred Watchlist &amp; U-Turn Alerts
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {watchlistData.triggeredCount > 0
                          ? `${watchlistData.triggeredCount} stock(s) meeting U-Turn Entry Trigger`
                          : 'No active U-Turn entry triggers among starred stocks'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWatchlistOpen(false)}
                      aria-label="Close Watchlist"
                      className="min-w-[44px] min-h-[44px] -mr-2 -mt-1.5 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-md transition-colors shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {watchlistData.triggered.length > 0 && (
                    <div className="p-3 bg-emerald-50/50 border-b border-emerald-100 space-y-1.5">
                      <div className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wide">
                        U-Turn Entry Triggers Met
                      </div>
                      {watchlistData.triggered.map((item) => (
                        <div
                          key={`trig-${item.symbol}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-2 bg-white border border-emerald-200 rounded hover:border-emerald-400 transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setWatchlistOpen(false);
                              handleSelectSymbol(item.symbol);
                            }}
                            className="flex-1 text-left min-w-0"
                          >
                            <div className="flex items-center gap-2 font-mono">
                              <span className="font-bold text-slate-900">{item.symbol}</span>
                              <span className="text-emerald-700 font-semibold">
                                {item.uTurnStatus === 'ACTIVE_TRIGGER'
                                  ? 'ACTIVE ENTRY TRIGGER'
                                  : 'CONFIRMED SUPPORT'}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                              Close ₹{item.closePrice.toFixed(2)} · Target{' '}
                              {item.uTurnTarget !== null ? `₹${item.uTurnTarget.toFixed(2)}` : '—'} · Deliv{' '}
                              {item.delivPer !== null ? `${item.delivPer.toFixed(1)}%` : '—'} · RVOL{' '}
                              {item.rvol !== null ? `${item.rvol.toFixed(2)}x` : '—'}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleWatchlist(item.symbol)}
                            title="Remove from Watchlist"
                            aria-label={`Remove ${item.symbol} from Watchlist`}
                            className="min-w-[44px] min-h-[44px] -mr-1 flex items-center justify-center text-amber-500 hover:text-slate-500 hover:bg-emerald-100/60 rounded-md transition-colors shrink-0"
                          >
                            <Star className="w-3.5 h-3.5 fill-amber-400" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                    {watchlistData.items.length === 0 ? (
                      <div className="p-4 text-slate-500">
                        Click the star icon next to any stock in the Screener or Deep-Dive view to monitor it for U-Turn Entry Triggers.
                      </div>
                    ) : (
                      watchlistData.items.map((item) => {
                        const isTrig =
                          item.uTurnStatus === 'ACTIVE_TRIGGER' ||
                          item.uTurnStatus === 'CONFIRMED_SUPPORT';
                        return (
                          <div
                            key={item.symbol}
                            className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setWatchlistOpen(false);
                                handleSelectSymbol(item.symbol);
                              }}
                              className="flex-1 text-left min-w-0"
                            >
                              <div className="flex items-center gap-2 font-mono">
                                <span className="font-semibold text-blue-700">{item.symbol}</span>
                                <span className="text-slate-700">₹{item.closePrice.toFixed(2)}</span>
                                <span
                                  className={`text-[11px] ${
                                    isTrig
                                      ? 'text-emerald-700 font-semibold'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {item.uTurnStatus || 'MONITORING'}
                                </span>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleWatchlist(item.symbol)}
                              title="Unstar from Watchlist"
                              aria-label={`Unstar ${item.symbol} from Watchlist`}
                              className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center text-amber-500 hover:text-slate-500 hover:bg-slate-100 rounded-md transition-colors shrink-0"
                            >
                              <Star className="w-3.5 h-3.5 fill-amber-400" />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleReloadFullScanner}
              disabled={scannerReloading}
              title={
                overview
                  ? `Download missing NSE Bhavcopies, sync 30D deals & reload full scanner (Latest EOD: ${overview.latestSessionDate})`
                  : 'Download missing NSE Bhavcopies & reload full scanner'
              }
              aria-label="Reload Full Scanner"
              className="hidden md:inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scannerReloading ? 'animate-spin' : ''}`} />
              <span className="hidden 2xl:inline">{scannerReloading ? 'Reloading...' : 'Reload Scanner'}</span>
              <span className="2xl:hidden">{scannerReloading ? 'Sync...' : 'Sync'}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo('paper')}
              title="Paper Trading Journal & All-Filter Picks"
              className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 2xl:px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'paper'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Wallet className="w-3.5 h-3.5 text-emerald-700" />
              <span className="2xl:hidden">Paper</span>
              <span className="hidden 2xl:inline">Paper &amp; Picks</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo('bot')}
              title="Open-Source v3 Swing Trading Bot"
              className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 2xl:px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'bot'
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span className="2xl:hidden">Bot v3</span>
              <span className="hidden 2xl:inline">v3 Swing Bot</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo('screener')}
              title="Delivery & RVOL Screener"
              className={`hidden xl:inline-flex px-2.5 2xl:px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'screener'
                  ? 'bg-blue-800 text-white'
                  : 'bg-blue-700 hover:bg-blue-800 text-white'
              }`}
            >
              <span className="2xl:hidden">Screener</span>
              <span className="hidden 2xl:inline">Screen Mainboard</span>
            </button>

            {authState.authenticated ? (
              <button
                type="button"
                onClick={() => void logoutAdmin()}
                title="Admin controls unlocked — click to lock session"
                aria-label="Admin session unlocked"
                className="hidden md:inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Unlocked</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openAuthModal}
                title={
                  authState.needsSetup
                    ? 'Set admin passcode to unlock write controls'
                    : 'Unlock admin write controls'
                }
                aria-label={authState.needsSetup ? 'Set Passcode' : 'Unlock Admin Controls'}
                className="hidden md:inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">
                  {authState.needsSetup ? 'Set Passcode' : 'Unlock'}
                </span>
              </button>
            )}
          </div>
        </header>

        {mobileHeaderSearchOpen && (
          <div className="lg:hidden px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
            <div className="flex-1 text-slate-900">
              <StockSymbolSearchInput
                value={headerStockSearch}
                onChange={setHeaderStockSearch}
                onSelectSuggestion={(item) => {
                  setHeaderStockSearch('');
                  setMobileHeaderSearchOpen(false);
                  handleSelectSymbol(item.symbol);
                }}
                onEnterSubmit={(raw, topMatch) => {
                  const target = topMatch?.symbol || raw.trim().toUpperCase();
                  if (target) {
                    setHeaderStockSearch('');
                    setMobileHeaderSearchOpen(false);
                    handleSelectSymbol(target);
                  }
                }}
                allowEmptySuggestions={true}
                placeholder="Search symbol or company..."
                ariaLabel="Search stock"
                limit={8}
              />
            </div>
            <button
              type="button"
              onClick={() => setMobileHeaderSearchOpen(false)}
              className="p-2 text-slate-500 hover:text-slate-800"
              aria-label="Close search"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <main className="flex-1 min-w-0 px-3 sm:px-6 xl:px-8 pt-3 sm:pt-5 lg:pt-6 pb-20 lg:pb-8 max-w-[1720px] w-full mx-auto">
          <ErrorBoundary
            resetKeys={[activeTab, selectedSymbol]}
            contextLabel={tabTitles[activeTab]}
            externalError={
              activeTab === 'overview' && !overviewLoading && (overviewError || !overview)
                ? overviewError || 'Failed to load pipeline overview.'
                : null
            }
            onRetry={handleGlobalRetry}
            onNavigateHome={
              activeTab !== 'overview'
                ? () => {
                    setActiveTab('overview');
                    void handleGlobalRetry();
                  }
                : undefined
            }
          >
            {scannerNotice && (
              <div
                className={`mb-4 px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                  scannerNotice.tone === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : scannerNotice.tone === 'warn'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <span className="font-mono leading-relaxed">{scannerNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setScannerNotice(null)}
                  className="p-0.5 text-slate-500 hover:text-slate-900 shrink-0"
                  aria-label="Dismiss reload notice"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {activeTab === 'overview' && (
              <>
                {overviewLoading ? (
                  <div className="bg-white border border-slate-200 rounded-xl p-8 sm:p-12 text-center space-y-4 shadow-xs">
                    <div className="mx-auto w-10 h-10 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center">
                      <RefreshCw className="w-5 h-5 text-blue-700 animate-spin" />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-sm font-semibold text-slate-900">
                        NSE Bhavcopy &amp; V8 Research Pipeline Loading...
                      </div>
                      <p className="text-xs text-slate-500 max-w-md mx-auto">
                        {overviewWarmupNote || '220 trading sessions, delivery metrics aur swing radar initialize ho raha hai — kuch hi seconds me screen ready ho jayegi.'}
                      </p>
                    </div>
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => void handleGlobalRetry()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Check Now</span>
                      </button>
                    </div>
                  </div>
                ) : overview ? (
                  <OverviewView
                    data={overview}
                    onSelectSymbol={handleSelectSymbol}
                    onNavigate={(t) => navigateTo(t)}
                    onOpenScreener={openScreenerWithPreset}
                    onOpenBotIpo={() => openBotWithScope('IPO')}
                    onFilterBySector={(sector) => {
                      setScreenerSector(sector);
                      setSectorResetSeq((s) => s + 1);
                      navigateTo('screener');
                    }}
                    onFilterByFreshness={(f) => {
                      setScreenerFreshness(f);
                      setFreshnessResetSeq((s) => s + 1);
                      navigateTo('screener');
                    }}
                    onReloadOverview={() => fetchOverview(false)}
                    onRefreshAllViews={() => fetchOverview(true)}
                  />
                ) : null}
              </>
            )}

            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center space-y-3 shadow-xs">
                  <div className="mx-auto w-9 h-9 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center">
                    <RefreshCw className="w-4 h-4 text-blue-700 animate-spin" />
                  </div>
                  <div className="text-sm font-medium text-slate-800">Loading view...</div>
                  <p className="text-xs text-slate-500">Module load ho raha hai, bas ek second.</p>
                </div>
              }
            >
            {activeTab === 'radar' && (
              <SwingRadarView
                onSelectSymbol={handleSelectSymbol}
                watchlistSymbols={watchlistSet}
                onToggleWatchlist={handleToggleWatchlist}
                onSendToRisk={(sym, entry, sl, tgt, radar) => {
                  setRiskPrefill({
                    symbol: sym,
                    entryPrice: entry,
                    stopLoss: sl,
                    targetPrice: tgt ?? (radar ? null : Number((entry * 1.15).toFixed(2))),
                    radar,
                  });
                  navigateTo('risk');
                }}
                onOpenPaperTab={() => navigateTo('paper')}
              />
            )}

            {activeTab === 'bot' && (
              <BotView
                onSelectSymbol={handleSelectSymbol}
                externalReloadSeq={scannerReloadSeq}
                externalScopePreset={botScopePreset}
              />
            )}

            {activeTab === 'paper' && (
              <div className="space-y-6">
                <RecommendedPicksPanel
                  onSelectSymbol={handleSelectSymbol}
                  onPaperBought={() => setPaperTabSeq((n) => n + 1)}
                />
                <PaperTradingPanel
                  onSelectSymbol={handleSelectSymbol}
                  externalSeq={paperTabSeq + scannerReloadSeq}
                />
              </div>
            )}

            {activeTab === 'screener' && (
              <ScreenerView
                onSelectSymbol={handleSelectSymbol}
                sector={screenerSector}
                onSectorChange={setScreenerSector}
                sectorResetSeq={sectorResetSeq}
                freshness={screenerFreshness}
                onFreshnessChange={setScreenerFreshness}
                freshnessResetSeq={freshnessResetSeq}
                screenerPreset={screenerPreset}
                availableSectors={(overview?.sectorSentiment || []).map((s) => s.sector)}
                topSectors={(overview?.sectorSentiment || []).slice(0, 3)}
                watchlistSymbols={watchlistSet}
                onToggleWatchlist={handleToggleWatchlist}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'nochase' && (
              <NoChaseWaveRadarView
                marketSentiment={overview?.marketSentiment ?? null}
                onSelectSymbol={handleSelectSymbol}
                onSendToRisk={handleSendStockToRisk}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 't2t' && (
              <T2TWatchView
                onSelectSymbol={handleSelectSymbol}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'ipo' && (
              <IpoSentimentView
                onSelectSymbol={handleSelectSymbol}
                onReloadOverview={() => fetchOverview(false)}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'results' && (
              <ResultsView
                onSelectSymbol={handleSelectSymbol}
                onNavigate={navigateTo}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'catalysts' && (
              <CatalystGateView
                onSelectSymbol={handleSelectSymbol}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'catalystsDesk' && (
              <CatalystsDeskView
                onSelectSymbol={handleSelectSymbol}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'stock' && (
              <StockDetailView
                symbol={selectedSymbol}
                onSelectSymbol={handleSelectSymbol}
                onSendToRisk={handleSendStockToRisk}
                chartPlanOverride={
                  chartPlanOverride?.symbol === selectedSymbol ? chartPlanOverride : null
                }
                onAskAiResearch={(sym) => {
                  setAiResearchSymbol(sym);
                  navigateTo('ai');
                }}
                isStarred={watchlistSet.has(selectedSymbol)}
                onToggleWatchlist={handleToggleWatchlist}
                externalRefreshSeq={stockRefreshSeq}
              />
            )}

            {activeTab === 'ai' && (
              <AiResearchDeskView
                initialSymbol={aiResearchSymbol || selectedSymbol}
                overview={overview}
                onSelectSymbol={handleSelectSymbol}
              />
            )}

            {activeTab === 'advisor' && (
              <AiAdvisorPanel selectedSymbol={selectedSymbol} />
            )}

            {activeTab === 'brain' && <BrainDepartmentsPanel />}

            {activeTab === 'signals' && (
              <SignalsView
                onSelectSymbol={handleSelectSymbol}
                onSendToRisk={handleSendSignalToRisk}
                externalReloadSeq={scannerReloadSeq}
              />
            )}

            {activeTab === 'risk' && <RiskCalculatorView prefill={riskPrefill} />}
            {activeTab === 'footprint' && (
              <InstitutionalFootprintDashboard onSelectSymbol={handleSelectSymbol} />
            )}
            </Suspense>
          </ErrorBoundary>
        </main>

        {/* Mobile Thumb-Zone Bottom Navigation Bar (5 core views, compact h-14) */}
        <nav
          aria-label="Mobile quick navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-6 h-14 items-center">
            {(
              [
                { key: 'overview', label: 'Overview', icon: Home },
                { key: 'bot', label: 'Bot v3', icon: Bot },
                { key: 'paper', label: 'Paper', icon: Wallet },
                { key: 'screener', label: 'Screener', icon: Filter },
                { key: 'catalystsDesk', label: 'Catalysts', icon: Newspaper },
                {
                  key: 'stock',
                  label: selectedSymbol.length > 7 ? `${selectedSymbol.slice(0, 6)}…` : selectedSymbol,
                  icon: Activity,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateTo(item.key)}
                  className={`flex flex-col items-center justify-center min-h-[44px] h-full px-1 transition-colors ${
                    isActive
                      ? 'text-blue-700 font-semibold'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="text-[10px] tracking-tight mt-0.5 truncate max-w-full">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {showScrollTop && (
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            title="Scroll back to top"
            aria-label="Scroll back to top"
            className="fixed bottom-16 lg:bottom-5 right-4 z-30 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-900/90 hover:bg-slate-900 text-white border border-slate-700 rounded-md shadow-md backdrop-blur-xs transition-colors"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            <span>Top</span>
          </button>
        )}

        <PriceAlertToastContainer onSelectSymbol={handleSelectSymbol} />
        <AdminAuthModal authState={authState} />
      </div>
    </div>
  );
}
