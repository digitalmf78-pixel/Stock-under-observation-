import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe, parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import { buildScannerReloadNotice, type ScannerReloadNoticePayload } from '../utils/scannerReloadNotice';
import { buildFundamentalBatchRefreshNotice, type FundamentalBatchRefreshResult } from '../utils/fundamentalRefreshNotice';
import { formatBhavcopyHealthDisplay } from '../utils/bhavcopyHealthDisplay';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  CalendarClock,
  Compass,
  Database,
  Download,
  Filter,
  Landmark,
  Layers,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  FundamentalCollectionStatus,
  FundamentalFreshness,
  LiveStockQuote,
  MacroNewsDashboardResponse,
  OverviewData,
  PreResultSetupBucket,
  PreResultSortBy,
  ResultDateStatus,
  ScreenerFilterPatch,
  UpcomingResultObservationResponse,
} from '../types/trading';
import { getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { evaluateQuoteFreshness } from '../utils/quoteFreshness';
import { SwingTierSpecPanel } from './SwingTierSpecPanel';
import { T1T2DailyReportModal } from './T1T2DailyReportModal';
import { EmaTrendHeatmap } from './EmaTrendHeatmap';
import { SectorDeliveryTrendChart } from './SectorDeliveryTrendChart';
import { SectorDeliverySparklines } from './SectorDeliverySparklines';
import { SectorRrgChart } from './SectorRrgChart';
import { LiveSectorRotationPanel } from './LiveSectorRotationPanel';
import { WeekendCatalystRadarPanel } from './WeekendCatalystRadarPanel';
import { StockSymbolSearchInput } from './StockSymbolSearchInput';
import {
  fromPreResultTradePlan,
  type ChartTradePlanOverride,
} from '../utils/bhavcopyChartData';
import { evaluatePriceAlerts } from '../utils/priceAlerts';
import { buildMoneyRotationSummary } from '../utils/moneyRotationSummary';
import { SectorLeadershipAlertBanner } from './SectorLeadershipAlertBanner';
import { SectorRsOutperformanceCard } from './SectorRsOutperformanceCard';
import { SectorStockDrilldownModal } from './SectorStockDrilldownModal';

interface OverviewViewProps {
  data: OverviewData;
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride) => void;
  onNavigate: (tab: 'bot' | 'screener' | 'ipo' | 'catalysts' | 'signals' | 'risk' | 'ai') => void;
  onOpenScreener?: (patch: ScreenerFilterPatch) => void;
  onOpenBotIpo?: () => void;
  onFilterBySector: (sector: string) => void;
  onFilterByFreshness: (freshness: FundamentalFreshness | 'ALL') => void;
  onReloadOverview: () => Promise<void>;
  onRefreshAllViews: () => Promise<void>;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  data,
  onSelectSymbol,
  onNavigate,
  onOpenScreener,
  onOpenBotIpo,
  onFilterBySector,
  onFilterByFreshness,
  onReloadOverview,
  onRefreshAllViews,
}) => {
  const { funnel, thresholds, fundamentalAudit } = data;
  const maxCount = Math.max(funnel.universeMainboard, 1);

  const [syncingBhav, setSyncingBhav] = useState(false);
  const [fetchingFund, setFetchingFund] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [collectStatus, setCollectStatus] = useState<FundamentalCollectionStatus | null>(null);
  const [botMacro, setBotMacro] = useState<MacroNewsDashboardResponse | null>(null);
  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveStockQuote>>({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveCheckedAt, setLiveCheckedAt] = useState('');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [t1T2ReportOpen, setT1T2ReportOpen] = useState(false);
  const [heroStockSearch, setHeroStockSearch] = useState('');
  const [toolbarStockSearch, setToolbarStockSearch] = useState('');
  const [drilldownSector, setDrilldownSector] = useState<string | null>(null);

  const [editRulesOpen, setEditRulesOpen] = useState(false);
  const [ruleRevGrowth, setRuleRevGrowth] = useState(thresholds.min_revenue_growth_pct);
  const [ruleProfGrowth, setRuleProfGrowth] = useState(thresholds.min_profit_growth_pct);
  const [ruleRoe, setRuleRoe] = useState(thresholds.min_roe_pct);
  const [ruleRoce, setRuleRoce] = useState(thresholds.min_roce_pct);
  const [ruleDebtEquity, setRuleDebtEquity] = useState(thresholds.max_debt_to_equity);
  const [ruleIntCov, setRuleIntCov] = useState(thresholds.min_interest_coverage);
  const [ruleOcfPos, setRuleOcfPos] = useState(thresholds.require_positive_operating_cash_flow);
  const [ruleMaxDataAgeDays, setRuleMaxDataAgeDays] = useState(thresholds.max_data_age_days);
  const [ruleSaving, setRuleSaving] = useState(false);

  useEffect(() => {
    setRuleRevGrowth(thresholds.min_revenue_growth_pct);
    setRuleProfGrowth(thresholds.min_profit_growth_pct);
    setRuleRoe(thresholds.min_roe_pct);
    setRuleRoce(thresholds.min_roce_pct);
    setRuleDebtEquity(thresholds.max_debt_to_equity);
    setRuleIntCov(thresholds.min_interest_coverage);
    setRuleOcfPos(thresholds.require_positive_operating_cash_flow);
    setRuleMaxDataAgeDays(thresholds.max_data_age_days);
  }, [thresholds]);

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setRuleSaving(true);
    try {
      const res = await authFetch('/api/fundamentals/thresholds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          min_revenue_growth_pct: Number(ruleRevGrowth),
          min_profit_growth_pct: Number(ruleProfGrowth),
          min_roe_pct: Number(ruleRoe),
          min_roce_pct: Number(ruleRoce),
          max_debt_to_equity: Number(ruleDebtEquity),
          min_interest_coverage: Number(ruleIntCov),
          require_positive_operating_cash_flow: Boolean(ruleOcfPos),
          max_data_age_days: Math.max(90, Math.round(Number(ruleMaxDataAgeDays) || 548)),
        }),
      });
      await parseJsonResponseSafe(res);
      setEditRulesOpen(false);
      await onReloadOverview();
      setSyncNotice({ tone: 'ok', text: 'Fundamental filter rules updated successfully!' });
    } catch (err) {
      setSyncNotice({ tone: 'err', text: (err as Error).message });
    } finally {
      setRuleSaving(false);
    }
  };

  // Dedicated Upcoming Result Date Stocks Observation List state
  const [upcomingData, setUpcomingData] = useState<UpcomingResultObservationResponse | null>(null);
  const [upcomingLoading, setUpcomingLoading] = useState(true);
  const [upcomingWindow, setUpcomingWindow] = useState<'ALL' | 'WITHIN_1M' | 'WITHIN_2M' | 'WITHIN_3M' | 'BEYOND_3M'>('ALL');
  const [upcomingPolarity, setUpcomingPolarity] = useState<'ALL' | 'POSITIVE' | 'NEGATIVE' | 'UNKNOWN'>('ALL');
  const [upcomingBucket, setUpcomingBucket] = useState<'ALL' | PreResultSetupBucket>('ALL');
  const [upcomingDateStatus, setUpcomingDateStatus] = useState<'ALL' | ResultDateStatus>('ALL');
  const [upcomingSortBy, setUpcomingSortBy] = useState<PreResultSortBy>('OPPORTUNITY_SCORE');
  const [upcomingSwingOnly, setUpcomingSwingOnly] = useState(false);
  const [upcomingQ, setUpcomingQ] = useState('');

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
          setLiveCheckedAt(new Date().toLocaleTimeString('en-IN', { hour12: false }));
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

  const fetchTopMoversLive = useCallback(
    async (forceRefresh = false, signal?: AbortSignal) => {
      const combined = [
        ...data.topDeliveryMovers.map((r) => r.symbol),
        ...data.recentSignals.map((s) => s.symbol),
      ];
      await fetchBatchLiveQuotes(combined, forceRefresh, signal);
    },
    [data.topDeliveryMovers, data.recentSignals, fetchBatchLiveQuotes]
  );

  useEffect(() => {
    if (data.topDeliveryMovers.length === 0 && data.recentSignals.length === 0) return;
    const controller = new AbortController();
    void fetchTopMoversLive(false, controller.signal);
    return () => controller.abort();
  }, [fetchTopMoversLive, data.topDeliveryMovers.length, data.recentSignals.length]);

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
    data.latestSessionDate,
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

  const topMoversLiveSummary = useMemo(() => {
    let availableCount = 0;
    let upCount = 0;
    let downCount = 0;
    let flatCount = 0;
    let staleCount = 0;
    let liveCount = 0;
    let sumMovePct = 0;

    for (const r of data.topDeliveryMovers) {
      const q = liveQuotes[r.symbol];
      if (!q || !q.available || q.livePrice === null || r.closePrice <= 0) continue;
      availableCount++;
      const freshness = evaluateQuoteFreshness({
        lastUpdated: q.lastUpdated,
        marketTimeUnixSec: q.marketTimestampSec,
        marketTimeIst: q.marketTimeIst,
        marketDateIst: q.marketDateIst,
        marketState: q.marketState,
      });
      if (freshness.isStale) staleCount++;
      if (freshness.isLive) liveCount++;
      const pct = ((q.livePrice - r.closePrice) / r.closePrice) * 100;
      sumMovePct += pct;
      if (pct > 0.05) upCount++;
      else if (pct < -0.05) downCount++;
      else flatCount++;
    }

    return {
      availableCount,
      upCount,
      downCount,
      flatCount,
      staleCount,
      liveCount,
      avgMovePct: availableCount > 0 ? sumMovePct / availableCount : null,
      rightPct: availableCount > 0 ? (upCount / availableCount) * 100 : null,
    };
  }, [data.topDeliveryMovers, liveQuotes]);

  useEffect(() => {
    let active = true;
    fetch('/api/fundamentals/collect-status')
      .then((r) => parseOptionalJsonSafe<FundamentalCollectionStatus>(r))
      .then((s) => {
        if (active && s) setCollectStatus(s);
      })
      .catch(() => {});
    fetch('/api/bot/macro-news')
      .then((r) => parseOptionalJsonSafe<MacroNewsDashboardResponse>(r))
      .then((m) => {
        if (active && m) setBotMacro(m);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!collectStatus?.running) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/fundamentals/collect-status');
        const st = await parseOptionalJsonSafe<FundamentalCollectionStatus>(res);
        if (!st) return;
        setCollectStatus(st);
        if (!st.running) {
          await onRefreshAllViews();
          setSyncNotice({
            tone: 'ok',
            text: `Multi-source collection finished (${st.scope}): ${st.succeeded}/${st.total} updated (NSE XBRL ${st.nseXbrlHits} · Screener.in (Secondary) ${st.yahooNsHits} · BSE Official Filing ${st.bseBoHits}).`,
          });
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [collectStatus?.running, onRefreshAllViews]);

  const refreshOverviewAfterPartialRefreshFailure = () => {
    void onRefreshAllViews();
    void fetch('/api/fundamentals/collect-status')
      .then((res) => parseOptionalJsonSafe<FundamentalCollectionStatus>(res))
      .then((status) => {
        if (status) setCollectStatus(status);
      })
      .catch(() => {
        // Preserve the original refresh error; status polling is best-effort.
      });
  };

  const handleSaveAllNseToCache = async (
    scope: 'LIQUID' | 'MISSING_OR_OLD' | 'NOT_AVAILABLE' | 'ALL'
  ) => {
    setSyncNotice(null);
    try {
      const res = await authFetch('/api/fundamentals/save-to-cache', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ saveAll: true, scope }),
      });
      const json = await parseJsonResponseSafe<
        FundamentalCollectionStatus & { started?: boolean; message?: string }
      >(res);
      setCollectStatus(json);
      setSyncNotice({
        tone: 'ok',
        text: json.started
          ? `Saving ${json.total} Tier 1–3 symbols (${scope}) to disk cache in background...`
          : json.message || 'All Tier 1–3 fundamentals already saved & up to date.',
      });
    } catch (err) {
      refreshOverviewAfterPartialRefreshFailure();
      setSyncNotice({ tone: 'err', text: `Fundamental cache save failed or partially completed: ${(err as Error).message}. Dashboard state refreshed where available.` });
    }
  };

  const handleStartCollection = async (
    scope: 'LIQUID' | 'MISSING_OR_OLD' | 'NOT_AVAILABLE' | 'ALL',
    limit?: number
  ) => {
    setSyncNotice(null);
    try {
      const res = await authFetch('/api/fundamentals/collect-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, limit }),
      });
      const json = await parseJsonResponseSafe<
        FundamentalCollectionStatus & { message?: string }
      >(res);
      setCollectStatus(json);
      if (!json.running && json.message) {
        setSyncNotice({ tone: 'ok', text: json.message });
      }
    } catch (err) {
      refreshOverviewAfterPartialRefreshFailure();
      setSyncNotice({ tone: 'err', text: `Fundamental collection failed or partially completed: ${(err as Error).message}. Dashboard state refreshed where available.` });
    }
  };

  const handleSyncBhavcopy = async () => {
    setSyncingBhav(true);
    setSyncNotice(null);
    try {
      const res = await authFetch('/api/scanner/reload-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await parseJsonResponseSafe<ScannerReloadNoticePayload>(res);
      await onRefreshAllViews();
      setSyncNotice(buildScannerReloadNotice(json));
    } catch (err) {
      refreshOverviewAfterPartialRefreshFailure();
      setSyncNotice({ tone: 'err', text: `Bhavcopy scanner reload failed or partially completed: ${(err as Error).message}. Overview refreshed where available.` });
    } finally {
      setSyncingBhav(false);
    }
  };

  const handleBatchFundamentals = async () => {
    setFetchingFund(true);
    setSyncNotice(null);
    try {
      const res = await authFetch('/api/refresh/fundamentals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchMissing: true, limit: 20 }),
      });
      const json = await parseJsonResponseSafe<FundamentalBatchRefreshResult>(res);
      if ((json.succeeded?.length ?? 0) > 0) {
        await onRefreshAllViews();
      }
      setSyncNotice(buildFundamentalBatchRefreshNotice(json));
    } catch (err) {
      refreshOverviewAfterPartialRefreshFailure();
      setSyncNotice({ tone: 'err', text: `Batch fundamental refresh failed or partially completed: ${(err as Error).message}. Dashboard state refreshed where available.` });
    } finally {
      setFetchingFund(false);
    }
  };

  const openScreenerPreset = (patch: ScreenerFilterPatch) => {
    if (onOpenScreener) {
      onOpenScreener({
        q: '',
        sector: 'ALL',
        delivery: 'ALL',
        swingTier: 'ALL',
        uTurn: 'ALL',
        rvol: 'ALL',
        liquidity: 'ALL',
        fundamental: 'ALL',
        freshness: 'ALL',
        cap: 'ALL',
        emaCross: 'ALL',
        rrgQuadrant: 'ALL',
        weekendCatalystOnly: false,
        watchlistOnly: false,
        upcomingResultsOnly: false,
        sort: 'rvol',
        dir: 'desc',
        ...patch,
      });
    } else {
      onNavigate('screener');
    }
  };

  const openAuditScreener = (freshness: FundamentalFreshness | 'ALL') => {
    if (onOpenScreener) {
      openScreenerPreset({ swingTier: 'ANY_SWING', freshness });
    } else {
      onFilterByFreshness(freshness);
    }
  };

  const universeTieredCount =
    funnel.tier1ReadyCount + funnel.tier2AccumulationCount + funnel.tier3RvolWatchCount;
  const totalWatchlistCount = funnel.sequentialTieredCount;
  const hasTierCountMismatch =
    funnel.tier1ReadyCount !== funnel.sequentialTier1Count ||
    funnel.tier2AccumulationCount !== funnel.sequentialTier2Count ||
    funnel.tier3RvolWatchCount !== funnel.sequentialTier3Count ||
    universeTieredCount !== funnel.sequentialTieredCount;

  const step2FlowCount = funnel.funnelStep2FlowCount ?? funnel.deliveryAorBUnion;
  const nonAbHighRvolCount = funnel.nonAbHighRvolCount ?? Math.max(0, step2FlowCount - funnel.deliveryAorBUnion);
  const step3LiquidityCount = funnel.funnelStep3LiquidityCount ?? funnel.liquidityPassInUnion;
  const step4TriggerCount = funnel.funnelStep4TriggerCount ?? funnel.rvolHighInLiquidUnion;
  const liquidHighRvolTotal = funnel.liquidHighRvolTotalCount ?? funnel.rvolHighInLiquidUnion;
  const liquidDelivExpLowRvol = funnel.liquidDelivExpLowRvolCount ?? Math.max(0, step4TriggerCount - liquidHighRvolTotal);

  const pendingRvolExpansion = Math.max(0, step4TriggerCount - liquidHighRvolTotal - liquidDelivExpLowRvol);

  const stages = [
    {
      step: '01',
      title: 'NSE Mainboard Universe',
      detail: 'Eligible EQ/BE series (SME, ETF, and Debt excluded)',
      count: funnel.universeMainboard,
      pct: 100,
      tone: 'bg-slate-800',
      preset: { delivery: 'ALL', liquidity: 'ALL', swingTier: 'ALL' } as ScreenerFilterPatch,
      chips: [] as Array<{ label: string; preset: ScreenerFilterPatch }>,
    },
    {
      step: '02',
      title: '5-Session Delivery A/B OR High-RVOL (>1.5x) Flow',
      detail: `${funnel.deliveryAAndB} A_AND_B (A+B) · ${funnel.deliveryAOnly} A_ONLY · ${funnel.deliveryBOnly} B_ONLY · ${nonAbHighRvolCount} Non-A/B High-RVOL`,
      count: step2FlowCount,
      pct: (step2FlowCount / maxCount) * 100,
      tone: 'bg-blue-700',
      preset: { delivery: 'UNION_OR_RVOL', liquidity: 'ALL', rvol: 'ALL' } as ScreenerFilterPatch,
      chips: [
        { label: `A+B · ${funnel.deliveryAAndB}`, preset: { delivery: 'A_AND_B', liquidity: 'ALL' } },
        { label: `A only · ${funnel.deliveryAOnly}`, preset: { delivery: 'A_ONLY', liquidity: 'ALL' } },
        { label: `B only · ${funnel.deliveryBOnly}`, preset: { delivery: 'B_ONLY', liquidity: 'ALL' } },
        { label: `Early RVOL>1.5x (${nonAbHighRvolCount})`, preset: { delivery: 'NON_AB_HIGH_RVOL', liquidity: 'ALL' } },
      ],
    },
    {
      step: '03',
      title: '20-Session Liquidity Gate (Avg >= ₹5 Cr)',
      detail: `${step3LiquidityCount} Liquid (${funnel.liquidityPassInUnion} A/B + ${Math.max(0, step3LiquidityCount - funnel.liquidityPassInUnion)} Early RVOL)`,
      count: step3LiquidityCount,
      pct: (step3LiquidityCount / maxCount) * 100,
      tone: 'bg-emerald-600',
      preset: { delivery: 'UNION_OR_RVOL', liquidity: 'PASS', rvol: 'ALL' } as ScreenerFilterPatch,
      chips: [
        { label: `Liquid A/B (${funnel.liquidityPassInUnion})`, preset: { delivery: 'UNION', liquidity: 'PASS' } },
        { label: `All Liquid Flow (${step3LiquidityCount})`, preset: { delivery: 'UNION_OR_RVOL', liquidity: 'PASS' } },
        { label: `A/B BELOW_MIN (${funnel.liquidityBelowMinInUnion})`, preset: { delivery: 'UNION', liquidity: 'BELOW_MIN' } },
      ],
    },
    {
      step: '04',
      title: 'Breakout / Accumulation Trigger (RVOL > 1.5x OR DelivQty >= 1.2x)',
      detail: `${liquidHighRvolTotal} RVOL > 1.5x · ${liquidDelivExpLowRvol} Low-RVOL DelivQty Accum · ${pendingRvolExpansion} Pending RVOL`,
      count: step4TriggerCount,
      pct: (step4TriggerCount / maxCount) * 100,
      tone: 'bg-indigo-600',
      preset: { delivery: 'UNION_OR_RVOL', liquidity: 'PASS', rvol: 'HIGH_OR_DELIV_EXP' } as ScreenerFilterPatch,
      chips: [
        { label: `RVOL > 1.5x (${liquidHighRvolTotal})`, preset: { delivery: 'UNION_OR_RVOL', liquidity: 'PASS', rvol: 'HIGH' } },
        { label: `Pending RVOL (${pendingRvolExpansion})`, preset: { delivery: 'UNION', liquidity: 'PASS', rvol: 'WAIT_DELIV_EXP' } },
        { label: `DelivQty Accum (${liquidDelivExpLowRvol})`, preset: { delivery: 'UNION', liquidity: 'PASS', rvol: 'LOW_DELIV_EXP' } },
      ],
    },
    {
      step: '05',
      title: 'Tiered Swing Watchlist (T1 + T2 + T3)',
      detail: `T1 Ready: ${funnel.sequentialTier1Count} · T2 Accum: ${funnel.sequentialTier2Count} · T3 RVOL: ${funnel.sequentialTier3Count}`,
      count: funnel.sequentialTieredCount,
      pct: (funnel.sequentialTieredCount / maxCount) * 100,
      tone: 'bg-teal-600',
      preset: { delivery: 'ALL', liquidity: 'PASS', swingTier: 'ANY_SWING' } as ScreenerFilterPatch,
      chips: [
        { label: `T1 Ready (${funnel.sequentialTier1Count})`, preset: { delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_1_READY' } },
        { label: `T2 Accum (${funnel.sequentialTier2Count})`, preset: { delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_2_ACCUMULATION' } },
        { label: `T3 RVOL (${funnel.sequentialTier3Count})`, preset: { delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_3_RVOL_WATCH' } },
        { label: `All Watchlist (${totalWatchlistCount})`, preset: { delivery: 'ALL', liquidity: 'PASS', swingTier: 'ANY_SWING' } },
      ],
    },
  ];

  const bhavcopyHealthDisplay = formatBhavcopyHealthDisplay(data.bhavcopyHealth);
  const bhavcopyHealthBadgeClass =
    bhavcopyHealthDisplay.tone === 'ok'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
      : bhavcopyHealthDisplay.tone === 'err'
        ? 'border-rose-200 bg-rose-50 text-rose-700'
        : 'border-amber-200 bg-amber-50 text-amber-700';

  return (
    <div className="space-y-6">
      {/* Primary Desktop-Compatible Stock Search & Quick Suggestions Card */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white rounded-xl p-4 sm:p-5 shadow-sm border border-slate-700/80">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Search className="w-5 h-5 text-indigo-400 shrink-0" />
              <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
                NSE Mainboard Stock Search &amp; Deep-Dive
              </h2>
              <span className="hidden sm:inline-block px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                Full Universe Real-Time Suggestions
              </span>
            </div>
            <p className="text-xs text-slate-300">
              Search any symbol or company name for instant Candlestick charts, Bhavcopy institutional delivery, EMA trend alignment &amp; trade plans.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full lg:w-auto">
            <div className="w-full sm:w-80 lg:w-[380px] text-slate-900">
              <StockSymbolSearchInput
                value={heroStockSearch}
                onChange={setHeroStockSearch}
                onSelectSuggestion={(item) => {
                  setHeroStockSearch('');
                  onSelectSymbol(item.symbol);
                }}
                onEnterSubmit={(raw, topMatch) => {
                  const target = topMatch?.symbol || raw.trim().toUpperCase();
                  if (target) {
                    setHeroStockSearch('');
                    onSelectSymbol(target);
                  }
                }}
                allowEmptySuggestions={true}
                placeholder="Search symbol (e.g. RELIANCE, TATASTEEL)..."
                ariaLabel="Search stock across NSE Mainboard"
                limit={10}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                const target = heroStockSearch.trim().toUpperCase();
                if (target) {
                  setHeroStockSearch('');
                  onSelectSymbol(target);
                }
              }}
              disabled={!heroStockSearch.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:pointer-events-none text-white text-xs font-semibold rounded-md shadow-xs transition-colors shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search &amp; Open</span>
            </button>
          </div>
        </div>

        {/* Quick Popular Picks Pills */}
        <div className="mt-3.5 pt-3 border-t border-slate-700/60 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400 font-medium">Popular NSE Stocks:</span>
          {['RELIANCE', 'TATASTEEL', 'HDFCBANK', 'INFY', 'ICICIBANK', 'LT', 'TITAN', 'SBIN', 'TCS', 'BHARTIARTL'].map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => onSelectSymbol(sym)}
              className="px-2.5 py-0.5 font-mono text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded border border-slate-600/70 transition-colors"
            >
              {sym}
            </button>
          ))}
        </div>
      </div>

      {/* Open-Source v3 Swing Bot Live Macro & Regime Quick Card */}
      <div className="bg-white border border-emerald-200 rounded-lg p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Bot className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="text-sm font-semibold text-slate-900">
              Open-Source v3 Swing Bot (Phases 1–8 · Paper Trading Mode)
            </span>
            {botMacro?.regime && (
              <span
                className={`px-2 py-0.5 text-[11px] font-mono font-bold rounded border ${
                  botMacro.regime.regimeVerdict === 'PROCEED'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : botMacro.regime.regimeVerdict === 'HARD_STOP'
                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {botMacro.regime.regimeVerdict} ({((botMacro.regime.positionSizeMultiplier ?? 0) * 100).toFixed(0)}% Size)
              </span>
            )}
          </div>
          {botMacro?.regime ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-slate-700">
              <span>VIX: {botMacro.regime.indiaVix?.available ? botMacro.regime.indiaVix.value : 'DATA NOT AVAILABLE'}</span>
              <span>DXY: {botMacro.regime.dxy?.available ? botMacro.regime.dxy.value : 'DATA NOT AVAILABLE'} ({botMacro.regime.dxy?.bias ?? 'NEUTRAL'})</span>
              <span>Brent: {botMacro.regime.brentCrude?.available ? `$${botMacro.regime.brentCrude.value}` : 'DATA NOT AVAILABLE'}</span>
              <span>
                Nifty:{' '}
                {botMacro.regime.nifty50?.available && botMacro.regime.nifty50.value !== null
                  ? `${botMacro.regime.nifty50.value.toLocaleString('en-IN')}${
                      botMacro.regime.nifty50.return1wPct !== null
                        ? ` (${botMacro.regime.nifty50.return1wPct >= 0 ? '+' : ''}${botMacro.regime.nifty50.return1wPct.toFixed(2)}% 1W)`
                        : ''
                    }`
                  : 'DATA NOT AVAILABLE'}
              </span>
              <span>FII/DII Daily: {botMacro.regime.fiiDiiDaily?.available ? botMacro.regime.fiiDiiDaily.note : 'DATA NOT AVAILABLE'}</span>
              <span>RSS: {Array.isArray(botMacro.feeds) ? botMacro.feeds.reduce((a, b) => a + (b?.count || 0), 0) : 0} live headlines</span>
            </div>
          ) : (
            <div className="text-xs text-slate-500">
              Loading live Yahoo Finance macro (India VIX, DXY, Brent, Nifty 50) &amp; ET/BS/LiveMint RSS...
            </div>
          )}
        </div>
        <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-stretch sm:items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('ai')}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 lg:py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors text-center sm:whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>AI Research Desk (Search)</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('bot')}
            className="w-full lg:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2.5 lg:py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors text-center sm:whitespace-nowrap shrink-0"
          >
            <span>Open Full v3 Bot, Daily Scan &amp; 3Y Backtest</span>
            <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </div>

      {/* Live Data Sync & Quick Stock Search Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
          <div className="w-full sm:w-72 shrink-0">
            <StockSymbolSearchInput
              value={toolbarStockSearch}
              onChange={setToolbarStockSearch}
              onSelectSuggestion={(item) => {
                setToolbarStockSearch('');
                onSelectSymbol(item.symbol);
              }}
              onEnterSubmit={(raw, topMatch) => {
                const target = topMatch?.symbol || raw.trim().toUpperCase();
                if (target) {
                  setToolbarStockSearch('');
                  onSelectSymbol(target);
                }
              }}
              allowEmptySuggestions={true}
              placeholder="Quick open stock (symbol or company)..."
              ariaLabel="Quick open stock by symbol or company name"
              limit={10}
            />
          </div>
          <div className="text-xs text-slate-600 min-w-0">
            <span className="font-semibold text-slate-900">Live Data Collection</span>
            <span className="mx-1.5 text-slate-300">·</span>
            <span>
              Cached {data.sessionsLoaded} NSE sessions ({data.sessionDateRange.from} to{' '}
              {data.latestSessionDate})
            </span>
            <span
              className={`ml-2 inline-flex flex-wrap items-center px-1.5 py-0.5 rounded border text-[10px] font-mono ${bhavcopyHealthBadgeClass}`}
              title="Bhavcopy archive continuity and validation status"
            >
              {bhavcopyHealthDisplay.label}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
          <button
            onClick={handleSyncBhavcopy}
            disabled={syncingBhav}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingBhav ? 'animate-spin' : ''}`} />
            {syncingBhav ? 'Reloading Scanner...' : 'Sync Bhavcopy'}
          </button>
          <button
            onClick={handleBatchFundamentals}
            disabled={fetchingFund}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 sm:py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${fetchingFund ? 'animate-spin' : ''}`} />
            {fetchingFund ? 'Fetching Screener/BSE...' : 'Fetch Missing (20)'}
          </button>
        </div>
      </div>

      {syncNotice && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs ${
            syncNotice.tone === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : syncNotice.tone === 'err'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          {syncNotice.text}
        </div>
      )}

      {/* Top KPI Summary Strip — All cards & sub-pills clickable to open exact stock lists */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div
          role="button"
          tabIndex={0}
          onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', swingTier: 'ALL' })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', swingTier: 'ALL' });
            }
          }}
          className="bg-white border border-slate-200 hover:border-blue-300 rounded-lg p-4 cursor-pointer transition-colors group"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Mainboard Universe</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700 transition-colors" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold font-mono text-slate-900">
              {funnel.universeMainboard.toLocaleString()}
            </span>
            <span className="text-xs text-slate-500 font-mono">{data.latestSessionDate}</span>
          </div>
          <div className="mt-1.5 text-xs font-mono">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'UNION', liquidity: 'ALL', swingTier: 'ALL' });
              }}
              className="text-blue-700 hover:underline font-medium text-left"
            >
              5-session A/B Union: {funnel.deliveryAorBUnion.toLocaleString()} ({((funnel.deliveryAorBUnion / maxCount) * 100).toFixed(1)}%) →
            </button>
          </div>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'T1_T2' })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'T1_T2' });
            }
          }}
          className="bg-white border border-slate-200 hover:border-blue-300 rounded-lg p-4 cursor-pointer transition-colors group"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tier 1 &amp; 2 Swing Setups</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700 transition-colors" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold font-mono text-blue-700">
              {(funnel.sequentialTier1Count + funnel.sequentialTier2Count).toLocaleString()}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_1_READY' });
              }}
              className="text-xs font-mono text-emerald-700 hover:underline font-semibold"
            >
              {funnel.sequentialTier1Count} T1 Ready →
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 font-mono">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_2_ACCUMULATION' });
              }}
              className="hover:text-blue-700 hover:underline"
            >
              T2 Accum {funnel.sequentialTier2Count}
            </button>
            <span className="text-slate-300">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'TIER_3_RVOL_WATCH' });
              }}
              className="hover:text-amber-700 hover:underline"
            >
              T3 RVOL {funnel.sequentialTier3Count}
            </button>
            <span className="text-slate-300">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', swingTier: 'ANY_SWING' });
              }}
              className="text-teal-700 hover:underline font-medium"
            >
              Watchlist {totalWatchlistCount}
            </button>
          </div>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => openScreenerPreset({ delivery: 'UNION', liquidity: 'PASS', swingTier: 'ALL' })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openScreenerPreset({ delivery: 'UNION', liquidity: 'PASS', swingTier: 'ALL' });
            }
          }}
          className="bg-white border border-slate-200 hover:border-emerald-300 rounded-lg p-4 cursor-pointer transition-colors group"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Liquid A/B Qualified (&gt;= ₹5 Cr)</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-700 transition-colors" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold font-mono text-emerald-700">
              {funnel.liquidityPassInUnion.toLocaleString()}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'UNION', liquidity: 'PASS', rvol: 'HIGH' });
              }}
              className="text-xs font-mono text-slate-700 hover:text-blue-700 hover:underline"
            >
              {funnel.rvolHighInLiquidUnion} High RVOL →
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'UNION', liquidity: 'PASS', fundamental: 'COMPLETE' });
              }}
              className="hover:text-emerald-700 hover:underline"
            >
              {funnel.fundamentalsCompleteInLiquidity} complete
            </button>
            <span className="text-slate-300">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openScreenerPreset({ delivery: 'UNION', liquidity: 'PASS', fundamental: 'PARTIAL_DATA' });
              }}
              className="hover:text-amber-700 hover:underline"
            >
              {funnel.fundamentalsPartialInLiquidity} partial fundamentals
            </button>
          </div>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => onNavigate('signals')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onNavigate('signals');
            }
          }}
          className="bg-white border border-slate-200 hover:border-blue-300 rounded-lg p-4 cursor-pointer transition-colors group"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Official XBRL &amp; Signal Index</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700 transition-colors" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold font-mono text-slate-900">
              {funnel.xbrlFilingsTotalRows.toLocaleString()}
            </span>
            <span className="text-xs font-mono text-blue-700 font-medium">
              {funnel.signalLogTotalRows.toLocaleString()} signals →
            </span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            NSE Integrated Filings &amp; evaluated signal log
          </div>
        </div>
      </div>

      {/* EMA 21/44 Crossover Breadth & Category Shortcuts Strip */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-800">Bullish EMA 21/44 &amp; Cap Cohorts:</span>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', emaCross: 'BULLISH_ALIGNED' })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-mono font-semibold transition-colors"
          >
            EMA 21 &gt; EMA 44 ({data.marketSentiment.aboveEma21And44Pct?.toFixed(1) ?? '—'}%)
            <ArrowUpRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', emaCross: 'RECENT_CROSS' })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-600 bg-emerald-700 hover:bg-emerald-800 text-white font-mono font-semibold transition-colors"
          >
            5D EMA 21×44 Cross ({data.marketSentiment.emaCrossBullishCount ?? 0})
            <ArrowUpRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', emaCross: 'PRICE_CROSS_EMA21' })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-800 font-mono text-[11px] font-semibold transition-colors"
            title="Event 1A: Price crossed above 21 EMA"
          >
            ⚡ Price &gt; 21 EMA
            <ArrowUpRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', emaCross: 'EMA21_RETEST_BOUNCE' })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-mono text-[11px] font-semibold transition-colors"
            title="Event 2A: 21 EMA Pullback Retest Bounce"
          >
            🎯 21 Retest
            <ArrowUpRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', emaCross: 'PRICE_CROSS_EMA44' })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-mono text-[11px] font-semibold transition-colors"
            title="Event 1B: Price crossed above 44 EMA"
          >
            ⚡ Price &gt; 44 EMA
            <ArrowUpRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'ALL', emaCross: 'EMA44_RETEST_BOUNCE' })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-800 font-mono text-[11px] font-semibold transition-colors"
            title="Event 2B: 44 EMA Pullback Retest Bounce"
          >
            🎯 44 Retest
            <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono">
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', cap: 'LARGE_CAP' })}
            className="px-2 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold"
          >
            Large Cap
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', cap: 'MID_CAP' })}
            className="px-2 py-1 rounded border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-700 text-[11px] font-semibold"
          >
            Mid Cap
          </button>
          <button
            type="button"
            onClick={() => openScreenerPreset({ delivery: 'ALL', liquidity: 'PASS', cap: 'SMALL_CAP' })}
            className="px-2 py-1 rounded border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-700 text-[11px] font-semibold"
          >
            Small Cap
          </button>
          <button
            type="button"
            onClick={() => (onOpenBotIpo ? onOpenBotIpo() : onNavigate('ipo'))}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold"
          >
            v3 Bot · IPO (&lt;1Y)
            <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* T1 / T2 / T3 Swing Tier Specification Guide */}
      <SwingTierSpecPanel defaultOpen={true} />

      {/* Multi-Source Fundamental Audit & Freshness Breakdown (Screener.in + BSE Official + NSE XBRL) */}
      {fundamentalAudit && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Database className="w-4 h-4 text-blue-700" />
                Tier 1–3 Fundamental Deep Audit &amp; Freshness Remarks (Screener.in + BSE + NSE XBRL)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Audits {fundamentalAudit.totalStocks.toLocaleString()} Tier 1, Tier 2 &amp; Tier 3 selected stocks (never Mainboard-wide) · Click any status card below to inspect stocks in Screener
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                onClick={() => handleSaveAllNseToCache('MISSING_OR_OLD')}
                disabled={Boolean(collectStatus?.running)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${collectStatus?.running ? 'animate-spin' : ''}`} />
                Audit Tier 1–3 Fundamentals
              </button>
              <button
                onClick={() => handleStartCollection('LIQUID', 150)}
                disabled={Boolean(collectStatus?.running)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                Refresh Tier 1–3 Batch
              </button>
              <button
                onClick={() => handleStartCollection('NOT_AVAILABLE', 250)}
                disabled={Boolean(collectStatus?.running)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                Abhi Mila Nahi (Tier 1–3)
              </button>
            </div>
          </div>

          {collectStatus && (collectStatus.running || collectStatus.processed > 0) && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                <span className="font-semibold text-slate-900">
                  {collectStatus.running
                    ? `Collecting ${collectStatus.scope} (${collectStatus.currentSymbol})...`
                    : `Last Collector Run (${collectStatus.scope}) Complete`}
                </span>
                <span className="text-slate-600 tabular-nums">
                  {collectStatus.processed}/{collectStatus.total} · OK {collectStatus.succeeded} · N/A {collectStatus.failed} · NSE XBRL {collectStatus.nseXbrlHits} · Screener.in (Secondary) {collectStatus.yahooNsHits} · BSE Official Filing {collectStatus.bseBoHits}
                </span>
              </div>
              <div className="h-1.5 w-full bg-slate-200 rounded-sm overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    collectStatus.running ? 'bg-blue-700' : 'bg-emerald-600'
                  }`}
                  style={{
                    width: `${
                      collectStatus.total > 0
                        ? Math.min(100, Math.round((collectStatus.processed / collectStatus.total) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => openAuditScreener('LATEST')}
              className="text-left p-3.5 rounded-md border border-emerald-200 bg-emerald-50/40 hover:bg-emerald-50 transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-medium text-emerald-800">
                <span>Latest (&lt;= 3 Months Old)</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-900">
                {fundamentalAudit.latestCount.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-emerald-700">
                {((fundamentalAudit.latestCount / Math.max(fundamentalAudit.totalStocks, 1)) * 100).toFixed(1)}% · Period &lt;= 90d old
              </div>
            </button>

            <button
              type="button"
              onClick={() => openAuditScreener('OLD_3M')}
              className="text-left p-3.5 rounded-md border border-amber-200 bg-amber-50/40 hover:bg-amber-50 transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-medium text-amber-800">
                <span>3+ Months Old (91–{thresholds.max_data_age_days}d)</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-amber-900">
                {fundamentalAudit.old3mCount.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-amber-700">
                {((fundamentalAudit.old3mCount / Math.max(fundamentalAudit.totalStocks, 1)) * 100).toFixed(1)}% · Within {thresholds.max_data_age_days}d max age
              </div>
            </button>

            <button
              type="button"
              onClick={() => openAuditScreener('STALE')}
              className="text-left p-3.5 rounded-md border border-orange-200 bg-orange-50/40 hover:bg-orange-50 transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-medium text-orange-800">
                <span>Old / Stale (&gt; {thresholds.max_data_age_days}d)</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-orange-900">
                {fundamentalAudit.staleCount.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-orange-700">
                {((fundamentalAudit.staleCount / Math.max(fundamentalAudit.totalStocks, 1)) * 100).toFixed(1)}% · Exceeds {thresholds.max_data_age_days}d limit
              </div>
            </button>

            <button
              type="button"
              onClick={() => openAuditScreener('NOT_AVAILABLE')}
              className="text-left p-3.5 rounded-md border border-rose-200 bg-rose-50/40 hover:bg-rose-50 transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-medium text-rose-800">
                <span>Abhi Mila Nahi (Not Available)</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-rose-900">
                {fundamentalAudit.notAvailableCount.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-rose-700">
                {((fundamentalAudit.notAvailableCount / Math.max(fundamentalAudit.totalStocks, 1)) * 100).toFixed(1)}% · Ratios missing/uncollected
              </div>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px] font-mono text-slate-600">
            <div>
              Sources Active: NSE XBRL Filings ({fundamentalAudit.withXbrlFilingsCount.toLocaleString()} stocks,{' '}
              {fundamentalAudit.recentFiling90dCount.toLocaleString()} &lt;= 90d) · Screener.in (Secondary) ({fundamentalAudit.sourcesBreakdown.yahooNs}) · BSE Official Filing ({fundamentalAudit.sourcesBreakdown.bseBo}) · CSV Baseline ({fundamentalAudit.sourcesBreakdown.csvBaseline})
            </div>
            <button
              type="button"
              onClick={() => openAuditScreener('ALL')}
              className="text-blue-700 hover:underline font-medium"
            >
              View Tier 1–3 Remarks in Screener →
            </button>
          </div>
        </div>
      )}

      {/* Pipeline Funnel + Fundamental Thresholds */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-500" />
                NSE V8 Selection Funnel (Delivery A/B + Swing Tiers)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                30-calendar-day inclusive window ending {data.latestSessionDate} · EMA21, RSI(14), ATR(14) &amp; DelivQty expansion
              </p>
            </div>
            <button
              onClick={() => onNavigate('screener')}
              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Open Full Screener
            </button>
          </div>

          {hasTierCountMismatch && (
            <div role="alert" className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Tier count integrity warning: universe recomputation ({universeTieredCount}) does not match sequential funnel ({funnel.sequentialTieredCount}). Treat tier totals as unverified until the source discrepancy is resolved.
            </div>
          )}
          <div className="space-y-3">
            {stages.map((s) => (
              <div
                key={s.step}
                role="button"
                tabIndex={0}
                onClick={() => openScreenerPreset(s.preset)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openScreenerPreset(s.preset);
                  }
                }}
                className="p-2 -mx-2 rounded-md hover:bg-slate-50 cursor-pointer transition-colors space-y-1 group"
              >
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-slate-400">{s.step}.</span>
                    <span className="font-medium text-slate-800 group-hover:text-blue-700 truncate">
                      {s.title}
                    </span>
                    <ArrowUpRight className="w-3 h-3 text-slate-300 group-hover:text-blue-700 shrink-0" />
                  </div>
                  <span className="font-mono font-semibold text-slate-900 shrink-0 ml-2">
                    {s.count.toLocaleString()}
                  </span>
                </div>
                <div className="h-2 w-full bg-slate-100 rounded-sm overflow-hidden">
                  <div
                    className={`h-full ${s.tone} transition-all duration-300`}
                    style={{ width: `${Math.max(1.5, s.pct)}%` }}
                  />
                </div>
                {s.chips.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] font-mono">
                    {s.chips.map((ch) => (
                      <button
                        key={ch.label}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openScreenerPreset(ch.preset);
                        }}
                        className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 border border-slate-200 hover:border-blue-200 transition-colors"
                      >
                        {ch.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 font-mono">{s.detail}</div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Fundamental Thresholds Reference */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-slate-500" />
                Fundamental Rules
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Active thresholds from fundamental_thresholds.json
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditRulesOpen(true)}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors shadow-sm"
            >
              Edit Rules
            </button>
          </div>

          <dl className="divide-y divide-slate-100 text-xs">
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Min Revenue Growth</dt>
              <dd className="font-mono font-medium text-slate-900">&gt;= {thresholds.min_revenue_growth_pct}%</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Min Profit Growth</dt>
              <dd className="font-mono font-medium text-slate-900">&gt;= {thresholds.min_profit_growth_pct}%</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Min ROE</dt>
              <dd className="font-mono font-medium text-slate-900">&gt;= {thresholds.min_roe_pct}%</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Min ROCE</dt>
              <dd className="font-mono font-medium text-slate-900">&gt;= {thresholds.min_roce_pct}%</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Max Debt / Equity</dt>
              <dd className="font-mono font-medium text-slate-900">&lt;= {thresholds.max_debt_to_equity}</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Min Interest Coverage</dt>
              <dd className="font-mono font-medium text-slate-900">&gt;= {thresholds.min_interest_coverage}x</dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Operating Cash Flow</dt>
              <dd className="font-mono font-medium text-slate-900">
                {thresholds.require_positive_operating_cash_flow ? 'Positive (> 0)' : 'Optional'}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-slate-600">Max Data Age</dt>
              <dd className="font-mono font-medium text-slate-900">{thresholds.max_data_age_days} days</dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Weekly Money Rotation & FII/DII Institutional Flow Briefing */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (() => {
        const rotationBrief = buildMoneyRotationSummary({
          sectors: data.sectorSentiment,
          fiiDiiDaily: botMacro?.regime?.fiiDiiDaily ?? null,
          fiiLongShortRatio: botMacro?.regime?.fiiLongShortRatio ?? null,
        });
        const verdictStyle =
          rotationBrief.fiiDii.verdict === 'BOTH_BUYING'
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
            : rotationBrief.fiiDii.verdict === 'DII_ABSORBING'
              ? 'bg-blue-50 text-blue-800 border-blue-200'
              : rotationBrief.fiiDii.verdict === 'BOTH_SELLING'
                ? 'bg-rose-50 text-rose-800 border-rose-200'
                : rotationBrief.fiiDii.verdict === 'FII_BUY_DII_SELL' || rotationBrief.fiiDii.verdict === 'MIXED'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200';
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-200 bg-gradient-to-r from-slate-900 via-slate-900 to-blue-950 text-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Compass className="w-4 h-4 text-emerald-400 shrink-0" />
                  <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                    Weekly Money Rotation &amp; FII / DII Flow Briefing
                  </h2>
                  <span className="px-2 py-0.5 text-[10px] font-mono rounded bg-white/10 text-slate-200 border border-white/15">
                    As of {data.latestSessionDate}
                  </span>
                </div>
                <span className="text-[11px] font-mono text-emerald-300">
                  Paisa Inflow → Stock Picks &amp; Sector Exit Tracker
                </span>
              </div>

              {/* Weekly Hinglish Caption */}
              <div className="mt-3 p-3 rounded-md bg-white/10 border border-white/15 space-y-1">
                <p className="text-xs sm:text-sm font-medium text-white leading-snug">
                  {rotationBrief.weeklyCaptionHeadline}
                </p>
                {rotationBrief.weeklyCaptionDetail && (
                  <p className="text-[11px] font-mono text-slate-200/90 leading-relaxed">
                    {rotationBrief.weeklyCaptionDetail}
                  </p>
                )}
              </div>
            </div>

            {/* FII / DII Cash, Index Futures & Sector Bulk/Block Institutional Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 bg-slate-50/70 border-b border-slate-200">
              <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1.5">
                    <Landmark className="w-3.5 h-3.5 text-blue-700" />
                    FII / DII Daily Cash Flow
                  </span>
                  <span className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border ${verdictStyle}`}>
                    {rotationBrief.fiiDii.verdict.replace(/_/g, ' ')}
                  </span>
                </div>
                {rotationBrief.fiiDii.dailyAvailable ? (
                  <div className="flex flex-wrap items-center gap-3 font-mono text-xs pt-0.5">
                    <span className={(rotationBrief.fiiDii.fiiNetCr ?? 0) >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                      FII: {rotationBrief.fiiDii.fiiNetCr !== null ? `${rotationBrief.fiiDii.fiiNetCr >= 0 ? '+' : ''}₹${rotationBrief.fiiDii.fiiNetCr.toLocaleString('en-IN')} Cr` : 'N/A'}
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className={(rotationBrief.fiiDii.diiNetCr ?? 0) >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                      DII: {rotationBrief.fiiDii.diiNetCr !== null ? `${rotationBrief.fiiDii.diiNetCr >= 0 ? '+' : ''}₹${rotationBrief.fiiDii.diiNetCr.toLocaleString('en-IN')} Cr` : 'N/A'}
                    </span>
                  </div>
                ) : (
                  <div className="text-xs font-mono text-amber-800 font-medium pt-0.5">
                    NSE Daily Cash FII/DII: UNAVAILABLE
                  </div>
                )}
                <p className="text-[11px] text-slate-600 leading-snug">
                  {rotationBrief.fiiDii.dailyCaption}
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  FII Futures &amp; Derivatives Bias
                </div>
                <div className="text-xs font-mono font-semibold text-slate-900 pt-0.5">
                  {rotationBrief.fiiDii.futuresNote || 'NSE F&O Participant OI: Checking / Unavailable'}
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">
                  {botMacro?.regime?.fiiLongShortRatio?.note ||
                    'FII index futures long % aur cash flow milkar batate hain ki smart money hedge kar raha hai ya aggressive long hai.'}
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  30D Bulk/Block &amp; QoQ FII/DII Breadth
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-xs pt-0.5">
                  <span
                    className={
                      rotationBrief.fiiDii.sectorBulkTotalCr === null
                        ? 'text-slate-600'
                        : rotationBrief.fiiDii.sectorBulkTotalCr >= 0
                          ? 'text-emerald-700 font-bold'
                          : 'text-rose-700 font-bold'
                    }
                  >
                    30D Deals:{' '}
                    {rotationBrief.fiiDii.sectorBulkTotalCr !== null
                      ? `${rotationBrief.fiiDii.sectorBulkTotalCr >= 0 ? '+' : ''}₹${rotationBrief.fiiDii.sectorBulkTotalCr.toLocaleString('en-IN')} Cr (${rotationBrief.fiiDii.sectorBulkDealsTotal})`
                      : '0 Cached'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">
                  <strong className="text-slate-800">{rotationBrief.fiiDii.fiiDiiRisingTotalStocks} stocks</strong> me latest quarter me FII+DII stake badha hai
                  {rotationBrief.fiiDii.topInstitutionalSector ? ` · Lead: ${rotationBrief.fiiDii.topInstitutionalSector}` : ''}.
                </p>
              </div>
            </div>

            {/* 2-Column Side-by-Side: Paisa Aa Raha Hai (Sectors + Stocks) vs Paisa Nikal Raha Hai */}
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              {/* Left: Cash Inflow Sectors & Top Stocks */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-800 flex items-center gap-1.5">
                    <ArrowUpRight className="w-4 h-4 text-emerald-600" />
                    Paisa Aa Raha Hai (Cash Inflow Sectors &amp; Top Stocks)
                  </h3>
                  <span className="text-[10px] font-mono text-slate-500">Click stock for Deep-Dive</span>
                </div>
                <div className="space-y-3">
                  {rotationBrief.inflowSectors.map((sec) => (
                    <div
                      key={`inflow-${sec.sector}`}
                      className="p-3 rounded-md border border-emerald-200 bg-emerald-50/35 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onFilterBySector(sec.sector)}
                            className="text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline text-left"
                          >
                            {sec.sector}
                          </button>
                          <span className="px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                            {sec.flowLabel}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                          <span className="font-bold text-emerald-800">Score {sec.rotationScore}</span>
                          <span className={(sec.avg5dReturnPct ?? 0) >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700'}>
                            {sec.avg5dReturnPct !== null ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct.toFixed(1)}% 5D` : '—'}
                          </span>
                          <span className={sec.deliveryShiftPp >= 0 ? 'text-blue-700 font-semibold' : 'text-amber-700'}>
                            Deliv Δ {sec.deliveryShiftPp >= 0 ? '+' : ''}{sec.deliveryShiftPp.toFixed(1)}pp
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-600">
                        <span>T1/T2: <strong className="text-slate-900">{sec.tier1Plus2Count}</strong></span>
                        <span>·</span>
                        <span>FII/DII↑ Stocks: <strong className="text-slate-900">{sec.fiiDiiRisingStocksCount}</strong></span>
                        {sec.weeklyMomentumShiftPct !== null && (
                          <>
                            <span>·</span>
                            <span>
                              Wk Shift:{' '}
                              <strong className={sec.weeklyMomentumShiftPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                                {sec.weeklyMomentumShiftPct >= 0 ? '+' : ''}{sec.weeklyMomentumShiftPct.toFixed(1)}%
                              </strong>
                            </span>
                          </>
                        )}
                        {sec.bulkNetCr30D !== null && (
                          <>
                            <span>·</span>
                            <span className={sec.bulkNetCr30D >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                              30D Bulk: {sec.bulkNetCr30D >= 0 ? '+' : ''}₹{sec.bulkNetCr30D.toFixed(1)}Cr
                            </span>
                          </>
                        )}
                      </div>

                      {sec.stocks.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {sec.stocks.map((st) => (
                            <button
                              key={`in-st-${sec.sector}-${st.symbol}`}
                              type="button"
                              onClick={() => onSelectSymbol(st.symbol)}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-white hover:bg-emerald-50 border border-emerald-200/90 text-[11px] font-mono transition-colors"
                              title={`${st.companyName} · Close ₹${st.closePrice.toFixed(2)} · RVOL ${st.rvol ?? '—'}x${st.fiiDiiRising ? ' · FII/DII QoQ Rising' : ''}`}
                            >
                              <span className="font-bold text-slate-900">{st.symbol}</span>
                              <span className={(st.ret5dPct ?? st.changePct ?? 0) >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700'}>
                                {st.ret5dPct !== null
                                  ? `${st.ret5dPct >= 0 ? '+' : ''}${st.ret5dPct.toFixed(1)}%`
                                  : st.changePct !== null
                                    ? `${st.changePct >= 0 ? '+' : ''}${st.changePct.toFixed(1)}%`
                                    : ''}
                              </span>
                              {st.delivPer !== null && (
                                <span className="text-blue-700">D:{st.delivPer.toFixed(0)}%</span>
                              )}
                              {st.fiiDiiRising && (
                                <span className="text-[9px] font-sans font-semibold text-emerald-700">FII↑</span>
                              )}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-500">
                          Is sector me liquid inflow stocks filter karne ke liye sector par click karein.
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Cash Outflow / Lagging Sectors */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-rose-800 flex items-center gap-1.5">
                    <ArrowDownRight className="w-4 h-4 text-rose-600" />
                    Paisa Nikal Raha Hai (Outflow / Weak Sectors)
                  </h3>
                  <span className="text-[10px] font-mono text-slate-500">Avoid / Profit Booking Alert</span>
                </div>
                <div className="space-y-3">
                  {rotationBrief.outflowSectors.length > 0 ? (
                    rotationBrief.outflowSectors.map((sec) => (
                      <div
                        key={`outflow-${sec.sector}`}
                        className="p-3 rounded-md border border-rose-200 bg-rose-50/35 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onFilterBySector(sec.sector)}
                              className="text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline text-left"
                            >
                              {sec.sector}
                            </button>
                            <span className="px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded bg-rose-100 text-rose-800 border border-rose-200">
                              {sec.flowLabel}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                            <span className="font-bold text-rose-800">Score {sec.rotationScore}</span>
                            <span className={(sec.avg5dReturnPct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700 font-semibold'}>
                              {sec.avg5dReturnPct !== null ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct.toFixed(1)}% 5D` : '—'}
                            </span>
                            <span className={sec.deliveryShiftPp < 0 ? 'text-rose-700 font-semibold' : 'text-slate-600'}>
                              Deliv Δ {sec.deliveryShiftPp >= 0 ? '+' : ''}{sec.deliveryShiftPp.toFixed(1)}pp
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-600">
                          <span>Regime: <strong className="text-rose-800">{sec.regime}</strong></span>
                          {sec.weeklyMomentumShiftPct !== null && (
                            <>
                              <span>·</span>
                              <span>
                                Wk Shift:{' '}
                                <strong className={sec.weeklyMomentumShiftPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                                  {sec.weeklyMomentumShiftPct >= 0 ? '+' : ''}{sec.weeklyMomentumShiftPct.toFixed(1)}%
                                </strong>
                              </span>
                            </>
                          )}
                          {sec.bulkNetCr30D !== null && (
                            <>
                              <span>·</span>
                              <span className={sec.bulkNetCr30D >= 0 ? 'text-emerald-700' : 'text-rose-700 font-semibold'}>
                                30D Bulk: {sec.bulkNetCr30D >= 0 ? '+' : ''}₹{sec.bulkNetCr30D.toFixed(1)}Cr
                              </span>
                            </>
                          )}
                        </div>

                        {sec.stocks.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {sec.stocks.map((st) => (
                              <button
                                key={`out-st-${sec.sector}-${st.symbol}`}
                                type="button"
                                onClick={() => onSelectSymbol(st.symbol)}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-white hover:bg-rose-50 border border-rose-200/90 text-[11px] font-mono transition-colors"
                                title={`${st.companyName} · Close ₹${st.closePrice.toFixed(2)}`}
                              >
                                <span className="font-bold text-slate-900">{st.symbol}</span>
                                <span className="text-rose-700 font-semibold">
                                  {st.ret5dPct !== null
                                    ? `${st.ret5dPct >= 0 ? '+' : ''}${st.ret5dPct.toFixed(1)}%`
                                    : st.changePct !== null
                                      ? `${st.changePct >= 0 ? '+' : ''}${st.changePct.toFixed(1)}%`
                                      : ''}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="p-4 rounded-md border border-slate-200 bg-slate-50 text-xs text-slate-600 flex items-center gap-2">
                      <TrendingDown className="w-4 h-4 text-slate-400" />
                      <span>Koi major lagging outflow sector detect nahi hua — market broad strength me hai.</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Top 3 Rotating Sectors Progress Bar */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (() => {
        const top3Sectors = [...data.sectorSentiment]
          .sort((a, b) => b.rotationScore - a.rotationScore)
          .slice(0, 3);
        return (
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-4 sm:p-5 text-xs text-slate-100 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-emerald-400 flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-400" />
                Top 3 Rotating Sectors (Momentum Score Leaders)
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                Session: {data.latestSessionDate}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {top3Sectors.map((sec, idx) => (
                <div key={sec.sector} className="bg-slate-900 border border-slate-800 rounded-md p-3 space-y-2">
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-bold text-slate-100 flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-[10px] font-bold">
                        #{idx + 1}
                      </span>
                      {sec.sector}
                    </span>
                    <span className="text-emerald-400 font-bold">{sec.rotationScore}/100</span>
                  </div>
                  <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                    <div
                      className="bg-emerald-400 h-full rounded-full transition-all duration-500"
                      style={{ width: `${Math.min(100, Math.max(0, sec.rotationScore))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span>Breadth: {sec.breadthPct.toFixed(0)}%</span>
                    <span>Avg Ret: {sec.avgChangePct >= 0 ? '+' : ''}{sec.avgChangePct.toFixed(1)}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Smart Money Flow & Leadership Rotation Alert */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (
        <SectorLeadershipAlertBanner
          sectors={data.sectorSentiment}
          onSelectSector={onFilterBySector}
        />
      )}

      {/* Live Sectoral Indices & Weekend/Live Catalyst Radar */}
      <LiveSectorRotationPanel
        onSelectSector={onFilterBySector}
        onSelectSymbol={onSelectSymbol}
      />

      <WeekendCatalystRadarPanel
        onSelectSector={onFilterBySector}
        onSelectSymbol={onSelectSymbol}
      />

      {data.sectorSentiment && data.sectorSentiment.length > 0 && (
        <>
          <SectorRrgChart
            sectors={data.sectorSentiment}
            latestSessionDate={data.latestSessionDate}
            onSelectSector={onFilterBySector}
          />
          <SectorRsOutperformanceCard
            sectors={data.sectorSentiment}
            onSelectSector={onFilterBySector}
          />
        </>
      )}

      {/* EMA 21 / 44 / 200 Sector Trend Heatmap */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (
        <EmaTrendHeatmap
          marketSentiment={data.marketSentiment}
          sectors={data.sectorSentiment}
          latestSessionDate={data.latestSessionDate}
          onSelectSector={onFilterBySector}
          onOpenEmaFilter={openScreenerPreset}
        />
      )}

      {/* 30-Day Cumulative Delivery Volume & RVOL Trend Chart (Top 5 Sectors) */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (
        <SectorDeliveryTrendChart
          sectors={data.sectorSentiment}
          latestSessionDate={data.latestSessionDate}
          onSelectSector={onFilterBySector}
        />
      )}

      {/* 30-Day Sector Delivery % Sparkline Rows (Rotation Shifts) */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (
        <SectorDeliverySparklines
          sectors={data.sectorSentiment}
          latestSessionDate={data.latestSessionDate}
          onSelectSector={onFilterBySector}
        />
      )}

      {/* Sector Sentiment & Rotation Card */}
      {data.sectorSentiment && data.sectorSentiment.length > 0 && (() => {
        const sectors = data.sectorSentiment;
        const leader = sectors[0];
        const laggard = sectors[sectors.length - 1];
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Compass className="w-4 h-4 text-blue-700" />
                  Sector Sentiment &amp; Rotation ({data.latestSessionDate})
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ranks NSE sectors by 5D Momentum, EOD Breadth, EMA21 Participation &amp; Delivery Flow · Click any sector to filter Screener
                </p>
              </div>
              {leader && laggard && (
                <div className="text-xs font-mono flex flex-wrap items-center gap-3 shrink-0">
                  <span className="text-emerald-700 font-medium">
                    Leading: {leader.sector} ({leader.rotationScore})
                  </span>
                  <span className="text-slate-300">|</span>
                  <span className="text-rose-700 font-medium">
                    Lagging: {laggard.sector} ({laggard.rotationScore})
                  </span>
                </div>
              )}
            </div>

            {/* Visual Sector Rotation Heatmap Tiles */}
            <div className="p-4 border-b border-slate-200 bg-slate-50/60">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 font-mono">
                  Sector Rotation Heatmap (Top {Math.min(18, sectors.length)} of {sectors.length} · Click tile to open Screener)
                </span>
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500">
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-emerald-600" /> Leading</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-blue-500" /> Improving</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-amber-400" /> Neutral</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-rose-500" /> Lagging</span>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
                {sectors.slice(0, 18).map((sec) => {
                  const tileStyle =
                    sec.regime === 'LEADING'
                      ? 'bg-emerald-50/90 border-emerald-300 hover:bg-emerald-100/80 text-emerald-950'
                      : sec.regime === 'IMPROVING'
                        ? 'bg-blue-50/80 border-blue-200 hover:bg-blue-100/70 text-blue-950'
                        : sec.regime === 'NEUTRAL'
                          ? 'bg-amber-50/70 border-amber-200 hover:bg-amber-100/70 text-amber-950'
                          : 'bg-rose-50/80 border-rose-200 hover:bg-rose-100/70 text-rose-950';
                  const scoreBadge =
                    sec.regime === 'LEADING'
                      ? 'bg-emerald-600 text-white'
                      : sec.regime === 'IMPROVING'
                        ? 'bg-blue-600 text-white'
                        : sec.regime === 'NEUTRAL'
                          ? 'bg-amber-500 text-white'
                          : 'bg-rose-600 text-white';
                  return (
                    <button
                      key={`heat-${sec.sector}`}
                      type="button"
                      onClick={() => onFilterBySector(sec.sector)}
                      className={`text-left p-2.5 rounded-md border transition-colors ${tileStyle}`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="text-[11px] font-semibold leading-tight line-clamp-1" title={sec.sector}>
                          {sec.sector}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${scoreBadge}`}>
                          {sec.rotationScore}
                        </span>
                      </div>
                      <div className="mt-2 pt-1.5 border-t border-black/5 flex items-center justify-between text-[10px] font-mono">
                        <span className={(sec.avg5dReturnPct ?? 0) >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                          5D {sec.avg5dReturnPct !== null ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct.toFixed(1)}%` : '—'}
                        </span>
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDrilldownSector(sec.sector);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              setDrilldownSector(sec.sector);
                            }
                          }}
                          className="hover:underline font-semibold text-blue-700 bg-white/60 px-1 rounded cursor-pointer"
                          title="Open constituent stocks drilldown matrix"
                        >
                          Matrix ({sec.tier1Count + sec.tier2Count})
                        </span>
                      </div>
                      {typeof sec.deliveryShiftPp === 'number' && Number.isFinite(sec.deliveryShiftPp) && (
                        <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                          Deliv Δ {sec.deliveryShiftPp >= 0 ? '+' : ''}{sec.deliveryShiftPp.toFixed(1)}pp
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="hidden md:block max-h-[520px] overflow-auto">
              <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                    <th className="py-2 px-3">Sector</th>
                    <th className="py-2 px-2">Rotation</th>
                    <th className="py-2 px-2 w-32 xl:w-40">Momentum</th>
                    <th className="py-2 px-2 text-right">5D Ret</th>
                    <th className="py-2 px-2 text-right">EOD Chg</th>
                    <th className="py-2 px-2 text-right">Breadth (A/D)</th>
                    <th className="py-2 px-2 text-right">&gt;EMA21</th>
                    <th className="py-2 px-2 text-right">Avg Deliv (30D)</th>
                    <th className="py-2 px-2 text-right">T1+T2</th>
                    <th className="py-2 px-3 text-right">Screener</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sectors.map((sec) => {
                    const barTone =
                      sec.regime === 'LEADING'
                        ? 'bg-emerald-600'
                        : sec.regime === 'IMPROVING'
                          ? 'bg-blue-600'
                          : sec.regime === 'NEUTRAL'
                            ? 'bg-amber-500'
                            : 'bg-rose-500';
                    const regimeTone =
                      sec.regime === 'LEADING'
                        ? 'text-emerald-700 font-semibold'
                        : sec.regime === 'IMPROVING'
                          ? 'text-blue-700 font-medium'
                          : sec.regime === 'NEUTRAL'
                            ? 'text-amber-700'
                            : 'text-rose-700';

                    return (
                      <tr
                        key={sec.sector}
                        onClick={() => onFilterBySector(sec.sector)}
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-900">{sec.sector}</span>
                            {sec.sector === 'IPO / Recent Listings' && (
                              <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded">
                                IPO
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {sec.stockCount} stocks · {sec.liquidCount} liquid
                          </div>
                        </td>
                        <td className={`py-2 px-2 font-mono ${regimeTone}`}>
                          {sec.regime}
                        </td>
                        <td className="py-2 px-2">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-2 bg-slate-100 rounded-sm overflow-hidden">
                              <div
                                className={`h-full ${barTone} transition-all duration-300`}
                                style={{ width: `${sec.rotationScore}%` }}
                              />
                            </div>
                            <span className="font-mono font-semibold text-slate-800 w-7 text-right">
                              {sec.rotationScore}
                            </span>
                          </div>
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-mono font-medium whitespace-nowrap ${
                            (sec.avg5dReturnPct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {sec.avg5dReturnPct !== null
                            ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct.toFixed(2)}%`
                            : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-mono whitespace-nowrap ${
                            sec.avgChangePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {sec.avgChangePct >= 0 ? '+' : ''}
                          {sec.avgChangePct.toFixed(2)}%
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                          {sec.breadthPct.toFixed(0)}%{' '}
                          <span className="text-slate-400">
                            ({sec.advancers}↑/{sec.decliners}↓)
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-700">
                          {sec.aboveEma21Pct.toFixed(0)}%
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {sec.deliveryTrend30d && sec.deliveryTrend30d.length >= 3 && (() => {
                              const pts = sec.deliveryTrend30d;
                              const vals = pts.map((p) => p.avgDeliveryPct);
                              const minV = Math.min(...vals);
                              const maxV = Math.max(...vals);
                              const rng = Math.max(maxV - minV, 2);
                              const poly = pts
                                .map((p, i) => {
                                  const x = (i / Math.max(pts.length - 1, 1)) * 52;
                                  const y = 14 - ((p.avgDeliveryPct - minV) / rng) * 12;
                                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                                })
                                .join(' ');
                              const shift = sec.deliveryShiftPp ?? 0;
                              const stroke =
                                shift >= 0.8
                                  ? '#059669'
                                  : shift <= -0.8
                                    ? '#E11D48'
                                    : '#2563EB';
                              return (
                                <svg
                                  viewBox="0 0 52 16"
                                  className="w-[44px] xl:w-[52px] h-4 shrink-0"
                                  aria-hidden="true"
                                >
                                  <polyline
                                    fill="none"
                                    stroke={stroke}
                                    strokeWidth="1.5"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    points={poly}
                                  />
                                </svg>
                              );
                            })()}
                            <span>{sec.avgDeliveryPct.toFixed(1)}%</span>
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono whitespace-nowrap">
                          <span className="font-semibold text-blue-700">
                            {sec.tier1Count + sec.tier2Count}
                          </span>
                          <span className="text-slate-400 ml-1">
                            ({sec.tier1Count} T1)
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                            Filter
                            <ArrowUpRight className="w-3 h-3" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards View */}
            <div className="md:hidden divide-y divide-slate-100">
              {sectors.map((sec) => (
                <div
                  key={`m-sec-${sec.sector}`}
                  className="p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-sm text-slate-900">{sec.sector}</span>
                        {sec.sector === 'IPO / Recent Listings' && (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded">
                            IPO
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {sec.stockCount} stocks · {sec.liquidCount} liquid
                      </div>
                    </div>
                    <span className={`shrink-0 px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border ${
                      sec.regime === 'LEADING'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : sec.regime === 'IMPROVING'
                          ? 'bg-blue-50 text-blue-800 border-blue-200'
                          : sec.regime === 'NEUTRAL'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                    }`}>
                      {sec.regime} ({sec.rotationScore})
                    </span>
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-1.5 font-mono text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-slate-500">5D Return:</span>{' '}
                        <span className={(sec.avg5dReturnPct ?? 0) >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                          {sec.avg5dReturnPct !== null
                            ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct.toFixed(2)}%`
                            : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">EOD Chg:</span>{' '}
                        <span className={(sec.avgChangePct ?? 0) >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                          {(sec.avgChangePct ?? 0) >= 0 ? '+' : ''}{(sec.avgChangePct ?? 0).toFixed(2)}%
                        </span>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60">
                      <div>
                        <span className="text-slate-500">Breadth:</span>{' '}
                        <span className="text-slate-800">{sec.advancers}↑/{sec.decliners}↓ ({sec.breadthPct.toFixed(0)}%)</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Avg Deliv:</span>{' '}
                        <span className="text-slate-800">{sec.avgDeliveryPct.toFixed(1)}%</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60">
                      <div>
                        <span className="text-slate-500">&gt;EMA21:</span>{' '}
                        <span className="text-slate-800">{sec.aboveEma21Pct.toFixed(0)}%</span>
                      </div>
                      <div>
                        <span className="text-slate-500">T1+T2:</span>{' '}
                        <span className="text-blue-700 font-semibold">{sec.tier1Count + sec.tier2Count}</span>
                        <span className="text-slate-400"> ({sec.tier1Count} T1)</span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onFilterBySector(sec.sector)}
                    className="w-full min-h-[42px] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                  >
                    <span>Filter Screener by Sector</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Top Swing Candidates */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Top Tiered Swing &amp; Delivery Accumulation Candidates
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Scanner rules stay on EOD Bhavcopy ({data.latestSessionDate}) · Live Price compares current market move vs Scanner EOD
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setT1T2ReportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors whitespace-nowrap"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              T1 &amp; T2 Daily Memory
            </button>
            <a
              href="/api/reports/t1-t2/csv?live=1"
              download={`T1_T2_Daily_Report_${data.latestSessionDate || 'latest'}.csv`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download T1+T2 CSV
            </a>
            <button
              type="button"
              onClick={() => void fetchTopMoversLive(true)}
              disabled={liveLoading || data.topDeliveryMovers.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
              {liveLoading ? 'Checking Live...' : 'Refresh Live Price'}
            </button>
            <button
              onClick={() => onNavigate('screener')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              Open Screener
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {data.topDeliveryMovers.length > 0 && (
          <div className="px-5 py-2 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                <Activity className="w-3.5 h-3.5 text-blue-700" />
                {topMoversLiveSummary.staleCount > 0 && topMoversLiveSummary.liveCount === 0
                  ? `Kal EOD (${data.latestSessionDate}) → Reference Quote:`
                  : `Kal EOD (${data.latestSessionDate}) → Aaj Live:`}
                {topMoversLiveSummary.staleCount > 0 && topMoversLiveSummary.liveCount === 0 && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-rose-600 text-white">
                    STALE DATA
                  </span>
                )}
              </span>
              {liveLoading && topMoversLiveSummary.availableCount === 0 ? (
                <span className="font-mono text-blue-700">Checking Yahoo live prices...</span>
              ) : liveError ? (
                <span className="font-mono text-rose-700">{liveError}</span>
              ) : (
                <>
                  <span className="font-mono font-semibold text-emerald-700">
                    {topMoversLiveSummary.upCount} Up (Right)
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono font-semibold text-rose-700">
                    {topMoversLiveSummary.downCount} Down (Wrong)
                  </span>
                  {topMoversLiveSummary.rightPct !== null && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono font-semibold text-slate-800">
                        {topMoversLiveSummary.rightPct.toFixed(0)}% Holding Above EOD
                      </span>
                    </>
                  )}
                  {topMoversLiveSummary.avgMovePct !== null && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span
                        className={`font-mono font-semibold ${
                          topMoversLiveSummary.avgMovePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        Avg {topMoversLiveSummary.avgMovePct >= 0 ? '+' : ''}
                        {topMoversLiveSummary.avgMovePct.toFixed(2)}% vs EOD
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
            <div className="font-mono text-slate-500">
              Yahoo Live Check{liveCheckedAt ? ` @ ${liveCheckedAt}` : ''}
            </div>
          </div>
        )}

        <div className="hidden md:block max-h-[540px] overflow-auto">
          <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                <th className="py-2 px-3">Symbol</th>
                <th className="py-2 px-2">Swing Tier</th>
                <th className="py-2 px-2 text-right">EOD (₹)</th>
                <th className="py-2 px-2 text-right">EOD Chg</th>
                <th className="py-2 px-2 text-right">Live vs EOD</th>
                <th className="py-2 px-2 text-right">RVOL</th>
                <th className="py-2 px-2 text-right">Deliv Ratio</th>
                <th className="py-2 px-2 text-right">RSI</th>
                <th className="py-2 px-2 text-right">ATR %</th>
                <th className="py-2 px-2 text-right">20D Turn</th>
                <th className="py-2 px-3">Fundamentals</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.topDeliveryMovers.map((row) => (
                <tr
                  key={row.symbol}
                  onClick={() => onSelectSymbol(row.symbol)}
                  className="hover:bg-slate-50 cursor-pointer transition-colors"
                >
                  <td className="py-2 px-3">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="font-mono font-semibold text-blue-700">{row.symbol}</span>
                      {getCapShortLabel(row.marketCapCategory) && (
                        <span
                          title={row.marketCapCr ? `MCap ₹${row.marketCapCr.toLocaleString('en-IN')} Cr` : undefined}
                          className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                            row.marketCapCategory
                          )}`}
                        >
                          {getCapShortLabel(row.marketCapCategory)}
                        </span>
                      )}
                      {row.priceCrossEma21 && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-blue-50 text-blue-700 border border-blue-200 rounded" title="Price crossed above 21 EMA">
                          P&gt;21
                        </span>
                      )}
                      {row.ema21RetestBounce && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 rounded" title="21 EMA Retest Bounce">
                          21 Retest
                        </span>
                      )}
                      {row.priceCrossEma44 && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded" title="Price crossed above 44 EMA">
                          P&gt;44
                        </span>
                      )}
                      {row.ema44RetestBounce && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-teal-50 text-teal-800 border border-teal-300 rounded" title="44 EMA Retest Bounce">
                          44 Retest
                        </span>
                      )}
                      {row.ema21Cross44Bullish && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                          21×44
                        </span>
                      )}
                    </div>
                    {row.providerSector && (
                      <div className="text-[10px] text-slate-500 truncate max-w-[130px] xl:max-w-[155px]">
                        {row.providerSector}
                      </div>
                    )}
                  </td>
                  <td className="py-2 px-2 font-mono">
                    <span
                      className={
                        row.swingTier === 'TIER_1_READY'
                          ? 'text-emerald-700 font-semibold'
                          : row.swingTier === 'TIER_2_ACCUMULATION'
                            ? 'text-blue-700 font-medium'
                            : row.swingTier === 'TIER_3_RVOL_WATCH'
                              ? 'text-amber-700'
                              : 'text-slate-400'
                      }
                    >
                      {row.swingTier}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-900 tabular-nums">
                    {row.closePrice.toFixed(2)}
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-mono font-medium tabular-nums ${
                      (row.changePct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {row.changePct !== null
                      ? `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`
                      : '—'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono whitespace-nowrap tabular-nums">
                    {(() => {
                      const lq = liveQuotes[row.symbol];
                      if (!lq && liveLoading) {
                        return <span className="text-[11px] text-slate-400">Checking...</span>;
                      }
                      if (!lq) return <span className="text-slate-400">—</span>;
                      if (!lq.available || lq.livePrice === null) {
                        return (
                          <span className="text-[10px] font-medium text-amber-700" title={lq.note}>
                            UNAVAIL
                          </span>
                        );
                      }
                      const diffInr = lq.livePrice - row.closePrice;
                      const diffPct = row.closePrice > 0 ? (diffInr / row.closePrice) * 100 : null;
                      const isUp = diffInr >= 0;
                      const freshness = evaluateQuoteFreshness({
                        lastUpdated: lq.lastUpdated,
                        marketTimeUnixSec: lq.marketTimestampSec,
                        marketTimeIst: lq.marketTimeIst,
                        marketDateIst: lq.marketDateIst,
                        marketState: lq.marketState,
                      });
                      return (
                        <div
                          title={`${freshness.isStale ? 'Stale Quote' : freshness.isMarketClosed ? 'Closed Market Quote' : 'Live'} ₹${lq.livePrice.toFixed(2)} vs Scanner EOD ₹${row.closePrice.toFixed(2)}${
                            lq.marketTimeIst ? ` · ${lq.marketTimeIst}` : ''
                          }`}
                        >
                          <div className="font-semibold text-slate-900 inline-flex items-center gap-1">
                            {freshness.isLive && (
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                                title="Live current session quote"
                              />
                            )}
                            <span>₹{lq.livePrice.toFixed(2)}</span>
                            {freshness.badgeLabel && (
                              <span
                                className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase text-white ${
                                  freshness.isStale ? 'bg-rose-600' : 'bg-slate-600'
                                }`}
                              >
                                {freshness.badgeLabel}
                              </span>
                            )}
                          </div>
                          <div
                            className={`text-[10px] font-semibold ${
                              freshness.isStale
                                ? 'text-slate-500'
                                : isUp
                                  ? 'text-emerald-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {diffInr >= 0 ? '+' : ''}
                            {diffInr.toFixed(2)}{' '}
                            {diffPct !== null
                              ? `(${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%)`
                              : ''}
                          </div>
                        </div>
                      );
                    })()}
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-mono font-semibold tabular-nums ${
                      row.rvolBand === 'HIGH' ? 'text-blue-700' : 'text-slate-600'
                    }`}
                  >
                    {row.rvol !== null ? `${row.rvol.toFixed(2)}x` : 'WAIT'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-800 tabular-nums">
                    {row.delivQtyRatio !== null ? `${row.delivQtyRatio.toFixed(2)}x` : '—'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-700 tabular-nums">
                    {row.rsi14 !== null ? row.rsi14.toFixed(1) : '—'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-700 tabular-nums">
                    {row.atrPct !== null ? `${row.atrPct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-700 whitespace-nowrap tabular-nums">
                    {row.avgTurnover20DCr !== null ? `₹${row.avgTurnover20DCr.toFixed(1)}Cr` : '—'}
                  </td>
                  <td className="py-2 px-3 font-mono">
                    <span
                      className={
                        row.fundamentalCoverage === 'COMPLETE'
                          ? 'text-emerald-700 font-medium'
                          : row.fundamentalCoverage === 'PARTIAL_DATA'
                            ? 'text-amber-700'
                            : 'text-slate-400'
                      }
                    >
                      {row.fundamentalCoverage}
                    </span>
                    {row.fundamentalCoverage !== 'MISSING' && (
                      <span className="text-slate-400 ml-1">
                        ({row.fundamentalPassCount}/7)
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards View */}
        <div className="md:hidden divide-y divide-slate-100">
          {data.topDeliveryMovers.map((row) => {
            const lq = liveQuotes[row.symbol];
            const hasLive = Boolean(lq?.available && lq.livePrice !== null);
            const liveDiffPct =
              hasLive && row.closePrice > 0
                ? (((lq!.livePrice as number) - row.closePrice) / row.closePrice) * 100
                : null;
            const freshness = hasLive
              ? evaluateQuoteFreshness({
                  lastUpdated: lq!.lastUpdated,
                  marketTimeUnixSec: lq!.marketTimestampSec,
                  marketTimeIst: lq!.marketTimeIst,
                  marketDateIst: lq!.marketDateIst,
                  marketState: lq!.marketState,
                })
              : null;

            return (
              <div
                key={`m-mover-${row.symbol}`}
                className="p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-bold text-blue-700">{row.symbol}</span>
                      {getCapShortLabel(row.marketCapCategory) && (
                        <span
                          title={row.marketCapCr ? `MCap ₹${row.marketCapCr.toLocaleString('en-IN')} Cr` : undefined}
                          className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                            row.marketCapCategory
                          )}`}
                        >
                          {getCapShortLabel(row.marketCapCategory)}
                        </span>
                      )}
                      {row.ema21Cross44Bullish && (
                        <span className="px-1 py-0.5 text-[9px] font-mono font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded">
                          21×44
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      <span
                        className={
                          row.swingTier === 'TIER_1_READY'
                            ? 'text-emerald-700 font-semibold'
                            : row.swingTier === 'TIER_2_ACCUMULATION'
                              ? 'text-blue-700 font-medium'
                              : row.swingTier === 'TIER_3_RVOL_WATCH'
                                ? 'text-amber-700'
                                : 'text-slate-400'
                        }
                      >
                        {row.swingTier}
                      </span>
                      {' · '}
                      {row.deliveryCategory}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono">
                    <div className="text-slate-900 font-semibold">₹{row.closePrice.toFixed(2)}</div>
                    <div className={`text-[11px] ${(row.changePct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {row.changePct !== null
                        ? `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`
                        : '—'}
                    </div>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-1.5 font-mono text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-slate-500">RVOL:</span>{' '}
                      <span className={row.rvolBand === 'HIGH' ? 'text-blue-700 font-semibold' : 'text-slate-700'}>
                        {row.rvol !== null ? `${row.rvol.toFixed(2)}x` : 'WAIT'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Deliv Ratio:</span>{' '}
                      <span className="text-slate-800">{row.delivQtyRatio !== null ? `${row.delivQtyRatio.toFixed(2)}x` : '—'}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60">
                    <div>
                      <span className="text-slate-500">RSI / ATR:</span>{' '}
                      <span className="text-slate-700">
                        {row.rsi14 !== null ? row.rsi14.toFixed(1) : '—'} / {row.atrPct !== null ? `${row.atrPct.toFixed(1)}%` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Fund:</span>{' '}
                      <span
                        className={
                          row.fundamentalCoverage === 'COMPLETE'
                            ? 'text-emerald-700 font-medium'
                            : row.fundamentalCoverage === 'PARTIAL_DATA'
                              ? 'text-amber-700'
                              : 'text-slate-400'
                        }
                      >
                        {row.fundamentalCoverage}
                        {row.fundamentalCoverage !== 'MISSING' ? ` (${row.fundamentalPassCount}/7)` : ''}
                      </span>
                    </div>
                  </div>
                  {(hasLive || (!lq && liveLoading) || (lq && (!lq.available || lq.livePrice === null))) && (
                    <div className="pt-1 border-t border-slate-200/60 flex items-center justify-between gap-2">
                      <span className="text-slate-500">Live vs EOD:</span>
                      {!lq && liveLoading ? (
                        <span className="text-[11px] text-slate-400">Checking...</span>
                      ) : lq && (!lq.available || lq.livePrice === null) ? (
                        <span className="text-[10px] font-medium text-amber-700">DATA NOT AVAILABLE</span>
                      ) : hasLive && freshness ? (
                        <span className="inline-flex items-center gap-1 font-semibold">
                          {freshness.isLive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
                          <span className="text-slate-900">₹{(lq!.livePrice as number).toFixed(2)}</span>
                          {freshness.badgeLabel && (
                            <span
                              className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase text-white ${
                                freshness.isStale ? 'bg-rose-600' : 'bg-slate-600'
                              }`}
                            >
                              {freshness.badgeLabel}
                            </span>
                          )}
                          {liveDiffPct !== null && (
                            <span
                              className={
                                freshness.isStale
                                  ? 'text-slate-500'
                                  : liveDiffPct >= 0
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                              }
                            >
                              ({liveDiffPct >= 0 ? '+' : ''}{liveDiffPct.toFixed(2)}%)
                            </span>
                          )}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onSelectSymbol(row.symbol)}
                  className="w-full min-h-[42px] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                >
                  <span>Inspect Detail Audit</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Recent Signal History Snapshot */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Latest EOD Signal Log Snapshot
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest Signal EOD: <span className="font-mono font-semibold text-slate-700">{data.latestSessionDate}</span> · Forward returns evaluated on subsequent Bhavcopy sessions (NSE publishes today&apos;s EOD Bhavcopy after ~18:00 IST)
            </p>
          </div>
          <button
            onClick={() => onNavigate('signals')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            Explore all {funnel.signalLogTotalRows.toLocaleString()}
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="hidden md:block max-h-[520px] overflow-auto">
          <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                <th className="py-2 px-3">EOD Date</th>
                <th className="py-2 px-2">Symbol</th>
                <th className="py-2 px-2">Watch</th>
                <th className="py-2 px-2">Setup</th>
                <th className="py-2 px-2 text-right">Score</th>
                <th className="py-2 px-2 text-right">RVOL</th>
                <th className="py-2 px-2 text-right">EOD Close</th>
                <th className="py-2 px-2 text-right">Live vs EOD</th>
                <th className="py-2 px-2 text-right">Fwd Ret</th>
                <th className="py-2 px-3">Notes / Skip Reasons</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.recentSignals.map((sig, i) => {
                const lq = liveQuotes[sig.symbol];
                const hasLive = Boolean(lq?.available && lq.livePrice !== null && sig.closePrice && sig.closePrice > 0);
                const liveDiffPct =
                  hasLive && sig.closePrice
                    ? (((lq!.livePrice as number) - sig.closePrice) / sig.closePrice) * 100
                    : null;
                return (
                  <tr
                    key={`${sig.eodDate}-${sig.symbol}-${i}`}
                    onClick={() => onSelectSymbol(sig.symbol)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {sig.eodDate}
                    </td>
                    <td className="py-2 px-2 font-mono font-semibold text-blue-700">
                      <div>{sig.symbol}</div>
                      <div className="text-[10px] font-normal text-slate-400">
                        {sig.deliveryCategory} · {sig.liquidityTier}
                      </div>
                    </td>
                    <td className="py-2 px-2 font-mono">
                      <span
                        className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                          sig.watchlistStatus === 'WATCH'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {sig.watchlistStatus}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-slate-800">{sig.setupType}</td>
                    <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900">
                      {sig.v8Score ?? '—'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-700">
                      {sig.rvol !== null ? `${sig.rvol.toFixed(2)}x` : '—'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-800 whitespace-nowrap">
                      {sig.closePrice !== null ? `₹${sig.closePrice.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono whitespace-nowrap">
                      {hasLive ? (() => {
                        const freshness = evaluateQuoteFreshness({
                          lastUpdated: lq!.lastUpdated,
                          marketTimeUnixSec: lq!.marketTimestampSec,
                          marketTimeIst: lq!.marketTimeIst,
                          marketDateIst: lq!.marketDateIst,
                          marketState: lq!.marketState,
                        });
                        return (
                        <div>
                          <div className="font-semibold text-slate-900 inline-flex items-center gap-1">
                            {freshness.isLive && (
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                                title="Live current session quote"
                              />
                            )}
                            <span>₹{(lq!.livePrice as number).toFixed(2)}</span>
                            {freshness.badgeLabel && (
                              <span
                                className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase text-white ${
                                  freshness.isStale ? 'bg-rose-600' : 'bg-slate-600'
                                }`}
                              >
                                {freshness.badgeLabel}
                              </span>
                            )}
                          </div>
                          {liveDiffPct !== null && (
                            <div
                              className={`text-[10px] font-semibold ${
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
                      })() : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono font-medium whitespace-nowrap ${
                        sig.evalReturnPct === null
                          ? 'text-slate-400'
                          : sig.evalReturnPct >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                      }`}
                    >
                      {sig.evalReturnPct !== null
                        ? `${sig.evalReturnPct >= 0 ? '+' : ''}${sig.evalReturnPct.toFixed(2)}% (5D)`
                        : `PENDING (${sig.evalHorizons?.['5D']?.availableSessions ?? 0}/5d)`}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 max-w-[240px]">
                      {sig.skipReasons.length > 0 ? sig.skipReasons.join(' · ') : 'All Gates Passed'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards View */}
        <div className="md:hidden divide-y divide-slate-100">
          {data.recentSignals.map((sig, i) => {
            const lq = liveQuotes[sig.symbol];
            const hasLive = Boolean(lq?.available && lq.livePrice !== null && sig.closePrice && sig.closePrice > 0);
            const liveDiffPct =
              hasLive && sig.closePrice
                ? (((lq!.livePrice as number) - sig.closePrice) / sig.closePrice) * 100
                : null;
            return (
              <div
                key={`m-sig-${sig.eodDate}-${sig.symbol}-${i}`}
                className="p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-bold text-blue-700">{sig.symbol}</span>
                      <span
                        className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                          sig.watchlistStatus === 'WATCH'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {sig.watchlistStatus}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">{sig.eodDate}</span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {sig.setupType} · {sig.deliveryCategory} · {sig.liquidityTier}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono">
                    <div className="text-slate-900 font-semibold">₹{sig.closePrice?.toFixed(2) ?? '—'}</div>
                    <div className="text-[11px] text-slate-500">V8 Score {sig.v8Score ?? '—'}</div>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-1.5 font-mono text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-slate-500">RVOL:</span>{' '}
                      <span className="text-slate-700">{sig.rvol !== null ? `${sig.rvol.toFixed(2)}x` : '—'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">5D Return:</span>{' '}
                      <span className={sig.evalReturnPct === null ? 'text-slate-400' : sig.evalReturnPct >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                        {sig.evalReturnPct !== null
                          ? `${sig.evalReturnPct >= 0 ? '+' : ''}${sig.evalReturnPct.toFixed(2)}%`
                          : `PENDING (${sig.evalHorizons?.['5D']?.availableSessions ?? 0}/5d)`}
                      </span>
                    </div>
                  </div>
                  {hasLive && (
                    <div className="pt-1 border-t border-slate-200/60 flex items-center justify-between">
                      <span className="text-slate-500">Live Price:</span>
                      <span className="font-semibold text-slate-900">
                        ₹{(lq!.livePrice as number).toFixed(2)} {liveDiffPct !== null ? `(${liveDiffPct >= 0 ? '+' : ''}${liveDiffPct.toFixed(2)}%)` : ''}
                      </span>
                    </div>
                  )}
                  <div className="pt-1 border-t border-slate-200/60 text-[11px] text-slate-500">
                    {sig.skipReasons.length > 0 ? sig.skipReasons.join(' · ') : 'All Gates Passed'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectSymbol(sig.symbol)}
                  className="w-full min-h-[42px] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                >
                  <span>Inspect Signal Symbol</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Dedicated Upcoming Result Date Stocks Observation List */}
      <div className="bg-white border border-indigo-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-indigo-700" />
              <h2 className="text-base font-semibold text-slate-900">
                Upcoming Result Date Stocks — Observation Watch
              </h2>
              {upcomingData && (
                <span className="px-2 py-0.5 text-[11px] font-mono font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200 rounded">
                  {upcomingData.totalUpcoming} Scheduled
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Pre-Result Swing Opportunity Watch (as of {upcomingData?.asOfDate || data.latestSessionDate}) · Official BSE/NSE dates prioritized over Yahoo estimates · ≤5d results restricted for new entries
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => onNavigate('catalysts')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 whitespace-nowrap"
            >
              3M Catalyst Gate
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Setup Bucket Tabs + Window & Risk Filter Controls */}
        <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 space-y-2.5">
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
                  className={`px-2.5 py-1 text-xs rounded border font-medium transition-colors ${
                    upcomingBucket === b.key
                      ? `${b.activeCls} font-semibold`
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                Official: {upcomingData?.counts.officialDateCount ?? 0}
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                Estimated: {upcomingData?.counts.estimatedDateCount ?? 0}
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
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
                  className={`px-2.5 py-1 text-xs rounded border font-mono transition-colors ${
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
                className={`px-2.5 py-1 text-xs rounded border font-medium transition-colors ${
                  upcomingSwingOnly
                    ? 'bg-emerald-700 text-white border-emerald-700'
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
                className="px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-600"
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
                className="px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-600"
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
                className="px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-600"
              >
                <option value="OPPORTUNITY_SCORE">Sort: Opportunity Score</option>
                <option value="DAYS_TO_RESULT">Sort: Earliest Result Date</option>
                <option value="RR_RATIO">Sort: Highest R:R Ratio</option>
                <option value="RVOL">Sort: Highest RVOL</option>
              </select>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={upcomingQ}
                  onChange={(e) => setUpcomingQ(e.target.value)}
                  placeholder="Search upcoming symbol..."
                  className="pl-8 pr-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-600 w-44"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="hidden md:block max-h-[520px] overflow-auto">
          <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0] border-b border-slate-200 text-slate-600 font-medium leading-tight">
              <tr>
                <th className="py-2 px-2.5 xl:px-3">Result Date &amp; Source</th>
                <th className="py-2 px-2">Symbol &amp; Setup</th>
                <th className="py-2 px-2">Opp vs Conf</th>
                <th className="py-2 px-2">4Q Trend &amp; Polarity</th>
                <th className="py-2 px-2">Trade Plan (E / SL / R:R)</th>
                <th className="py-2 px-2 text-right">RVOL / Deliv%</th>
                <th className="py-2 px-2 text-right">EOD &amp; Live</th>
                <th className="py-2 px-2.5 xl:px-3 text-right">30D Deals</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {upcomingLoading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td colSpan={8} className="py-3 px-4">
                      <div className="h-3.5 bg-slate-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : !upcomingData || upcomingData.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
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
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-4 whitespace-nowrap font-mono align-top">
                        <div className="font-semibold text-indigo-900">
                          {item.nextResultDate || 'UNAVAILABLE'}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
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
                      <td className="py-2.5 px-3 align-top">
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
                        <div className="text-[10px] text-slate-500 truncate max-w-[175px] mt-0.5">
                          {item.companyName || item.sector || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          Opp: {item.opportunityScore ?? 0}/100
                        </div>
                        <div className={`text-[10px] font-semibold ${confCls}`}>
                          Conf: {item.dataConfidenceLabel ?? 'LOW'} ({item.dataConfidenceScore ?? 0}%)
                        </div>
                        {item.opportunityBreakdown?.degradedScoring && (
                          <div
                            title={item.opportunityBreakdown.missingEvidenceFlags.join(' · ')}
                            className="text-[9px] text-amber-700 mt-0.5"
                          >
                            Degraded ({item.opportunityBreakdown.missingEvidenceFlags.length} missing)
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-wrap items-center gap-1">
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
                        <div className="text-[10px] text-slate-500 mt-0.5 truncate max-w-[195px]" title={item.businessTrend?.summary || item.result3MReason}>
                          {item.businessTrend?.quartersAvailable
                            ? `${item.businessTrend.quartersAvailable}Q · ${item.businessTrend.opmDeltaBps !== null ? `OPM ${item.businessTrend.opmDeltaBps >= 0 ? '+' : ''}${item.businessTrend.opmDeltaBps}bps` : item.result3MReason}`
                            : item.result3MReason}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono align-top whitespace-nowrap">
                        {item.tradePlan?.newEntryRestricted ? (
                          <div className="text-[10px] text-rose-700 font-semibold max-w-[155px] whitespace-normal leading-tight">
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
                      <td className="py-2.5 px-3 text-right font-mono align-top">
                        <div className={item.rvol !== null && item.rvol > 1.5 ? 'text-blue-700 font-semibold' : 'text-slate-700'}>
                          {item.rvol !== null ? `${item.rvol.toFixed(2)}x` : '—'}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {item.delivPer !== null ? `${item.delivPer.toFixed(1)}%` : '—'} · {item.deliveryCategory}
                        </div>
                        <div className="text-[9px] text-slate-400">
                          {item.swingTier}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap align-top">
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
                          <div className="mt-0.5 border-t border-slate-100 pt-0.5">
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
                      <td className="py-2.5 px-4 text-right font-mono align-top">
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
        <div className="md:hidden divide-y divide-slate-100 max-h-[500px] overflow-y-auto">
          {upcomingLoading ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading upcoming results...</div>
          ) : !upcomingData || upcomingData.items.length === 0 ? (
            <div className="py-8 px-4 text-center text-xs text-slate-500">
              No upcoming result stocks match the selected filter ({upcomingBucket} / {upcomingDateStatus} / {upcomingWindow}).
            </div>
          ) : (
            upcomingData.items.map((item) => {
              const lq = liveQuotes[item.symbol];
              const hasLive = Boolean(lq?.available && lq.livePrice !== null && item.closePrice > 0);
              const liveDiffPct =
                hasLive && item.closePrice > 0
                  ? (((lq!.livePrice as number) - item.closePrice) / item.closePrice) * 100
                  : null;
              const freshness = hasLive
                ? evaluateQuoteFreshness({
                    lastUpdated: lq!.lastUpdated,
                    marketTimeUnixSec: lq!.marketTimestampSec,
                    marketTimeIst: lq!.marketTimeIst,
                    marketDateIst: lq!.marketDateIst,
                    marketState: lq!.marketState,
                  })
                : null;
              const bucketLabel =
                item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                  ? 'PRE-RESULT BUYING SETUP'
                  : item.setupBucket === 'EARLY_OPPORTUNITY'
                    ? 'EARLY OPPORTUNITY'
                    : 'RESULT RISK / AVOID';

              return (
                <div
                  key={`m-up-${item.symbol}`}
                  className="p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-blue-700">{item.symbol}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[9px] font-mono font-semibold border rounded ${
                            item.setupBucket === 'PRE_RESULT_BUYING_SETUP'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : item.setupBucket === 'EARLY_OPPORTUNITY'
                                ? 'bg-blue-50 text-blue-800 border-blue-200'
                                : 'bg-rose-50 text-rose-800 border-rose-200'
                          }`}
                        >
                          {bucketLabel}
                        </span>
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
                      </div>
                      <div className="text-xs font-mono font-semibold text-indigo-800 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span>{item.nextResultDate || 'Date UNAVAILABLE'}</span>
                        <span className="px-1 py-0.5 text-[9px] border rounded bg-slate-100 text-slate-700 border-slate-200">
                          {item.resultDateStatus}
                        </span>
                        {item.daysToResult !== null && <span>· in {item.daysToResult}d</span>}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 truncate max-w-[220px]">
                        {item.companyName || item.sector}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <div className="text-slate-900 font-semibold">₹{item.closePrice.toFixed(2)}</div>
                      <div className="text-[10px] font-semibold text-slate-800">
                        Opp {item.opportunityScore ?? 0}/100 · {item.dataConfidenceLabel ?? 'LOW'} Conf
                      </div>
                    </div>
                  </div>

                  {item.tradePlan?.newEntryRestricted && (
                    <div className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 rounded text-[11px] font-semibold text-rose-800 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      <span>{item.tradePlan.eventGapWarning || 'Results within 5 calendar days — New entry restricted.'}</span>
                    </div>
                  )}

                  <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-1.5 font-mono text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-slate-500">4Q Trend:</span>{' '}
                        <span className="font-semibold text-slate-800">
                          {item.businessTrend?.classification ?? item.resultPolarity3M}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">RVOL / Deliv%:</span>{' '}
                        <span className={item.rvol !== null && item.rvol > 1.5 ? 'text-blue-700 font-semibold' : 'text-slate-700'}>
                          {item.rvol !== null ? `${item.rvol.toFixed(2)}x` : '—'}
                        </span>
                        <span className="text-slate-500">
                          {' '}· {item.delivPer !== null ? `${item.delivPer.toFixed(1)}%` : '—'}
                        </span>
                      </div>
                    </div>
                    {item.tradePlan && !item.tradePlan.newEntryRestricted && item.tradePlan.rrValid && item.tradePlan.stopLoss !== null && (
                      <div className="pt-1 border-t border-slate-200/60 text-[11px] flex flex-wrap items-center justify-between gap-2">
                        <span className="text-slate-600">
                          Entry ₹{item.tradePlan.entryZoneLow?.toFixed(1)}–{item.tradePlan.entryZoneHigh?.toFixed(1)} · SL ₹{item.tradePlan.stopLoss.toFixed(1)}
                        </span>
                        <span className={item.tradePlan.rrValid ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                          R:R {item.tradePlan.rewardRiskRatio !== null ? `1:${item.tradePlan.rewardRiskRatio.toFixed(2)}` : '—'}
                        </span>
                      </div>
                    )}
                    {item.bulkBlockDealsCount > 0 && (
                      <div className="pt-1 border-t border-slate-200/60 flex items-center justify-between">
                        <span className="text-slate-500">30D Bulk/Block:</span>
                        <span className={item.bulkBlockNetCr >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                          {item.bulkBlockNetCr >= 0 ? '+' : ''}₹{item.bulkBlockNetCr.toFixed(1)}Cr ({item.bulkBlockDealsCount})
                        </span>
                      </div>
                    )}
                    {hasLive && freshness && (
                      <div className="pt-1 border-t border-slate-200/60 flex items-center justify-between gap-2">
                        <span className="text-slate-500">Live Price:</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                          {freshness.isLive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
                          <span>₹{(lq!.livePrice as number).toFixed(2)}</span>
                          {liveDiffPct !== null && (
                            <span className={freshness.isStale ? 'text-slate-500' : liveDiffPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                              ({liveDiffPct >= 0 ? '+' : ''}{liveDiffPct.toFixed(2)}%)
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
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
                    className="w-full min-h-[42px] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                  >
                    <span>Inspect Stock Detail</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      <T1T2DailyReportModal
        open={t1T2ReportOpen}
        onClose={() => setT1T2ReportOpen(false)}
        onSelectSymbol={onSelectSymbol}
      />

      {editRulesOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-6 w-full max-w-lg space-y-4 text-slate-100 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="font-bold text-base text-white flex items-center gap-2">
                <Layers className="w-5 h-5 text-emerald-400" />
                <span>Edit Fundamental Filter Rules</span>
              </div>
              <button
                type="button"
                onClick={() => setEditRulesOpen(false)}
                className="text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-800 text-xs font-mono"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveRules} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Min Revenue Growth (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleRevGrowth}
                  onChange={(e) => setRuleRevGrowth(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Min Profit Growth (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleProfGrowth}
                  onChange={(e) => setRuleProfGrowth(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Min ROE (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleRoe}
                  onChange={(e) => setRuleRoe(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Min ROCE (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleRoce}
                  onChange={(e) => setRuleRoce(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Max Debt / Equity</label>
                <input
                  type="number"
                  step="0.1"
                  value={ruleDebtEquity}
                  onChange={(e) => setRuleDebtEquity(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Min Interest Coverage (x)</label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleIntCov}
                  onChange={(e) => setRuleIntCov(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Max Data Age (Days)</label>
                <input
                  type="number"
                  min={90}
                  step={1}
                  value={ruleMaxDataAgeDays}
                  onChange={(e) => setRuleMaxDataAgeDays(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono"
                />
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="ocfPositive"
                  checked={ruleOcfPos}
                  onChange={(e) => setRuleOcfPos(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950 text-emerald-600 focus:ring-emerald-500 w-4 h-4"
                />
                <label htmlFor="ocfPositive" className="text-slate-300 font-medium cursor-pointer">
                  Require Positive Operating Cash Flow (&gt; 0)
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditRulesOpen(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium rounded-lg text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={ruleSaving}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded-lg text-xs transition-colors disabled:opacity-50"
                >
                  {ruleSaving ? 'Saving...' : 'Save & Recompute Rules'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {drilldownSector && (
        <SectorStockDrilldownModal
          sector={drilldownSector}
          sectorItem={data.sectorSentiment?.find((s) => s.sector === drilldownSector)}
          onClose={() => setDrilldownSector(null)}
          onSelectSymbol={onSelectSymbol}
          onOpenScreener={(sec) => onFilterBySector(sec)}
        />
      )}
    </div>
  );
};
