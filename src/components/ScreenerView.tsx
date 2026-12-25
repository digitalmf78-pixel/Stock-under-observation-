import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Star,
} from 'lucide-react';
import type {
  FundamentalFreshness,
  LiveStockQuote,
  ScreenerFilterPatch,
  ScreenerRow,
  SectorSentimentItem,
} from '../types/trading';
import { getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { evaluateQuoteFreshness } from '../utils/quoteFreshness';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { fetchScannerRead, parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { deriveStockActionPlan } from '../utils/stockActionPlan';
import {
  deliveryWindowText,
  formatDeliveryCategoryLabel,
  formatFundamentalCoverageLabel,
  formatFundamentalFreshnessLabel,
  formatQualityTierLabel,
  formatSwingTierLabel,
  formatTopTurnStatusLabel,
  formatUTurnStatusLabel,
  getScreenerPresetPatch,
  isScreenerPresetActive,
  SCREENER_QUICK_PRESETS,
  type QuickScreenerPresetId,
} from '../utils/screenerDisplay';
import { T1T2DailyReportModal } from './T1T2DailyReportModal';
import { SwingTierSpecPanel } from './SwingTierSpecPanel';
import { StockSymbolSearchInput } from './StockSymbolSearchInput';
import { evaluatePriceAlerts } from '../utils/priceAlerts';

interface ScreenerViewProps {
  onSelectSymbol: (symbol: string) => void;
  sector: string;
  onSectorChange: (sector: string) => void;
  sectorResetSeq?: number;
  freshness: FundamentalFreshness | 'ALL';
  onFreshnessChange: (freshness: FundamentalFreshness | 'ALL') => void;
  freshnessResetSeq?: number;
  screenerPreset?: { seq: number; patch: ScreenerFilterPatch } | null;
  availableSectors: string[];
  topSectors?: SectorSentimentItem[];
  watchlistSymbols?: Set<string>;
  onToggleWatchlist?: (symbol: string) => void;
  externalReloadSeq?: number;
}

export const ScreenerView: React.FC<ScreenerViewProps> = ({
  onSelectSymbol,
  sector,
  onSectorChange,
  sectorResetSeq = 0,
  freshness,
  onFreshnessChange,
  freshnessResetSeq = 0,
  screenerPreset = null,
  availableSectors,
  topSectors = [],
  watchlistSymbols,
  onToggleWatchlist,
  externalReloadSeq = 0,
}) => {
  const [q, setQ] = useState('');
  const [delivery, setDelivery] = useState<string>('UNION');
  const [swingTier, setSwingTier] = useState<string>('ALL');
  const [uTurn, setUTurn] = useState<string>('ALL');
  const [rvol, setRvol] = useState<string>('ALL');
  const [liquidity, setLiquidity] = useState<string>('PASS');
  const [fundamental, setFundamental] = useState<string>('ALL');
  const [cap, setCap] = useState<string>('ALL');
  const [emaCross, setEmaCross] = useState<string>('ALL');
  const [rrgQuadrant, setRrgQuadrant] = useState<string>('ALL');
  const [weekendCatalystOnly, setWeekendCatalystOnly] = useState(false);
  const [watchlistOnly, setWatchlistOnly] = useState(false);
  const [upcomingResultsOnly, setUpcomingResultsOnly] = useState(false);
  const [sort, setSort] = useState<string>('rvol');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [offset, setOffset] = useState(0);
  const limit = 50;

  const [rows, setRows] = useState<ScreenerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [archiveWarning, setArchiveWarning] = useState('');
  const [latestDate, setLatestDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [dataRenderSeq, setDataRenderSeq] = useState(0);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [batchFetching, setBatchFetching] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveStockQuote>>({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveCheckedAt, setLiveCheckedAt] = useState('');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [t1T2ReportOpen, setT1T2ReportOpen] = useState(false);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [expandedCardSymbols, setExpandedCardSymbols] = useState<Record<string, boolean>>({});

  const toggleCardExpand = (sym: string) => {
    setExpandedCardSymbols((prev) => ({
      ...prev,
      [sym]: !prev[sym],
    }));
  };

  // 5-minute periodic auto-refresh state (default 300s = 5 minutes)
  const AUTO_REFRESH_INTERVAL_SEC = 300;
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('screener_auto_refresh_5m') === 'true';
    } catch {
      return false;
    }
  });
  const [countdownSec, setCountdownSec] = useState<number>(AUTO_REFRESH_INTERVAL_SEC);

  useEffect(() => {
    if (freshnessResetSeq > 0) {
      setDelivery('ALL');
      setLiquidity('ALL');
      setSwingTier('ALL');
      setFundamental('ALL');
      setOffset(0);
    }
  }, [freshnessResetSeq]);

  useEffect(() => {
    if (sectorResetSeq > 0) {
      setDelivery('ALL');
      setLiquidity('ALL');
      setSwingTier('ALL');
      setUTurn('ALL');
      setRvol('ALL');
      setOffset(0);
    }
  }, [sectorResetSeq]);

  useEffect(() => {
    if (!screenerPreset) return;
    const p = screenerPreset.patch;
    if (p.q !== undefined) setQ(p.q);
    if (p.sector !== undefined) onSectorChange(p.sector);
    if (p.delivery !== undefined) setDelivery(p.delivery);
    if (p.swingTier !== undefined) setSwingTier(p.swingTier);
    if (p.uTurn !== undefined) setUTurn(p.uTurn);
    if (p.rvol !== undefined) setRvol(p.rvol);
    if (p.liquidity !== undefined) setLiquidity(p.liquidity);
    if (p.fundamental !== undefined) setFundamental(p.fundamental);
    if (p.freshness !== undefined) onFreshnessChange(p.freshness);
    if (p.cap !== undefined) setCap(p.cap);
    if (p.emaCross !== undefined) setEmaCross(p.emaCross);
    if (p.rrgQuadrant !== undefined) setRrgQuadrant(p.rrgQuadrant);
    if (p.weekendCatalystOnly !== undefined) setWeekendCatalystOnly(p.weekendCatalystOnly);
    if (p.watchlistOnly !== undefined) setWatchlistOnly(p.watchlistOnly);
    if (p.upcomingResultsOnly !== undefined) setUpcomingResultsOnly(p.upcomingResultsOnly);
    if (p.sort !== undefined) setSort(p.sort);
    if (p.dir !== undefined) setDir(p.dir);
    setOffset(0);
  }, [screenerPreset?.seq]);

  useEffect(() => {
    const controller = new AbortController();
    let flashTimer: number | undefined;
    const timer = setTimeout(async () => {
      setLoading(true);
      setJustRefreshed(false);
      setError(null);
      try {
        const params = new URLSearchParams({
          q,
          sector,
          delivery,
          swingTier,
          uTurn,
          rvol,
          liquidity,
          fundamental,
          freshness,
          cap,
          emaCross,
          rrgQuadrant,
          sort,
          dir,
          limit: String(limit),
          offset: String(offset),
        });
        if (weekendCatalystOnly) {
          params.set('weekendCatalystOnly', '1');
        }
        if (watchlistOnly) {
          params.set('watchlistOnly', '1');
        }
        if (upcomingResultsOnly) {
          params.set('upcomingResults', '1');
        }
        const res = await fetchScannerRead(`/api/screener?${params.toString()}`, controller.signal);
        const json = await parseJsonResponseSafe<{
          rows?: ScreenerRow[];
          total?: number;
          latestDate?: string;
          recentHistoryComplete?: boolean;
          recentMissingSessionDates?: string[];
        }>(res);
        if (controller.signal.aborted) return;
        if (!Array.isArray(json.rows) || typeof json.total !== 'number' || !Number.isSafeInteger(json.total) || json.total < json.rows.length) {
          throw new Error('Incomplete screener response. Refresh to reload counts.');
        }
        if (offset > 0 && offset >= json.total) {
          setOffset(0);
          return;
        }
        const missing = json.recentMissingSessionDates?.join(', ');
        setArchiveWarning(json.recentHistoryComplete === false
          ? `WAIT_FOR_DATA · Recent Bhavcopy history is incomplete. Delivery and RVOL are unavailable, so tier counts cannot be confirmed.${missing ? ' Missing sessions: ' + missing : ''}`
          : '');
        setRows(json.rows);
        setTotal(json.total);
        setLatestDate(json.latestDate || '');
        setDataRenderSeq((s) => s + 1);
        setLastRefreshedAt(new Date().toLocaleTimeString('en-IN', { hour12: false }));
        setJustRefreshed(true);
        flashTimer = window.setTimeout(() => {
          setJustRefreshed(false);
        }, 1250);
      } catch (err) {
        if (!controller.signal.aborted && (err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Failed to load screener data');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);

    return () => {
      clearTimeout(timer);
      if (flashTimer !== undefined) clearTimeout(flashTimer);
      controller.abort();
    };
  }, [
    q,
    sector,
    delivery,
    swingTier,
    uTurn,
    rvol,
    liquidity,
    fundamental,
    freshness,
    cap,
    emaCross,
    rrgQuadrant,
    weekendCatalystOnly,
    watchlistOnly,
    upcomingResultsOnly,
    sort,
    dir,
    offset,
    refreshTick,
    externalReloadSeq,
  ]);

  const handleBatchEnrich = async () => {
    setBatchFetching(true);
    setBatchNotice(null);
    try {
      const res = await authFetch('/api/refresh/fundamentals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchMissing: true, limit: 25 }),
      });
      const json = await parseJsonResponseSafe<{
        succeeded?: string[];
        message?: string;
      }>(res);
      setBatchNotice(json.message || 'Fundamentals updated.');
      if ((json.succeeded?.length ?? 0) > 0) {
        setRefreshTick((t) => t + 1);
      }
    } catch (err) {
      setBatchNotice(`Batch fetch failed: ${(err as Error).message}`);
    } finally {
      setBatchFetching(false);
    }
  };

  const fetchLiveForRows = useCallback(
    async (targetRows: ScreenerRow[], forceRefresh = false, signal?: AbortSignal) => {
      const symbols = targetRows.slice(0, 50).map((r) => r.symbol);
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

  useEffect(() => {
    if (rows.length === 0) return;
    const controller = new AbortController();
    void fetchLiveForRows(rows, false, controller.signal);
    return () => controller.abort();
  }, [dataRenderSeq, fetchLiveForRows]);

  // 5-minute periodic auto-refresh timer effect
  useEffect(() => {
    try {
      localStorage.setItem('screener_auto_refresh_5m', String(autoRefreshEnabled));
    } catch {
      // ignore storage errors
    }

    if (!autoRefreshEnabled) {
      setCountdownSec(AUTO_REFRESH_INTERVAL_SEC);
      return;
    }

    const interval = window.setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          // Trigger periodic 5-minute refresh of screener data
          setRefreshTick((t) => t + 1);
          return AUTO_REFRESH_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [autoRefreshEnabled, AUTO_REFRESH_INTERVAL_SEC]);

  // When a manual or external refresh occurs, reset countdown to full 5 minutes
  useEffect(() => {
    if (autoRefreshEnabled) {
      setCountdownSec(AUTO_REFRESH_INTERVAL_SEC);
    }
  }, [refreshTick, autoRefreshEnabled, AUTO_REFRESH_INTERVAL_SEC]);

  const liveSummary = useMemo(() => {
    let availableCount = 0;
    let upCount = 0;
    let downCount = 0;
    let flatCount = 0;
    let unavailableCount = 0;
    let staleCount = 0;
    let liveCount = 0;
    let sumMovePct = 0;

    for (const r of rows) {
      const q = liveQuotes[r.symbol];
      if (!q) continue;
      if (!q.available || q.livePrice === null || r.closePrice <= 0) {
        unavailableCount++;
        continue;
      }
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
      unavailableCount,
      staleCount,
      liveCount,
      avgMovePct: availableCount > 0 ? sumMovePct / availableCount : null,
      rightPct: availableCount > 0 ? (upCount / availableCount) * 100 : null,
    };
  }, [rows, liveQuotes]);

  const handleSort = (col: string) => {
    setOffset(0);
    if (sort === col) {
      setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSort(col);
      setDir(col === 'symbol' ? 'asc' : 'desc');
    }
  };

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const headers = [
      'Symbol',
      'MarketCapCr',
      'MarketCapCategory',
      'Date',
      'SwingTier',
      'ScannerEodClose',
      'EodChangePct',
      'LivePrice',
      'LiveVsScannerEODPct',
      'DeliveryCategory', 'AvgDelivery5D', 'AStreak21', 'BStreak21', 'AboveEMA44',
      'DeliveryPct',
      'DelivQtyRatio',
      'RVOL',
      'RSI14',
      'ATRPct',
      'SuggestedStopLoss',
      'EMA21',
      'EMA44',
      'AboveEMA21',
      'PriceCrossEMA21',
      'EMA21RetestBounce',
      'PriceCrossEMA44',
      'EMA44RetestBounce',
      'PriceEMATags',
      'EMA21AboveEMA44',
      'EMA21Cross44Bullish',
      'AvgTurnover20DCr',
      'LiquidityTier',
      'FundamentalCoverage',
      'FundamentalPassCount',
      'FundamentalFreshness',
      'FundamentalAgeDays',
      'LatestFilingDate',
      'FundamentalSources',
      'FundamentalRemark',
      'UTurnStatus',
      'UTurnTarget',
      'UTurnDistPct',
      'TopTurnStatus',
      'TopTurnTarget',
      'TopTurnDistPct',
    ];
    const csvLines = [
      headers.join(','),
      ...rows.map((r) => {
        const lq = liveQuotes[r.symbol];
        const liveP = lq?.available && lq.livePrice !== null ? lq.livePrice : null;
        const liveVsEod =
          liveP !== null && r.closePrice > 0
            ? ((liveP - r.closePrice) / r.closePrice) * 100
            : null;
        return [
          r.symbol,
          r.marketCapCr ?? '',
          r.marketCapCategory ?? '',
          r.latestDate,
          r.swingTier,
          r.closePrice.toFixed(2),
          r.changePct !== null ? r.changePct.toFixed(2) : '',
          liveP !== null ? liveP.toFixed(2) : '',
          liveVsEod !== null ? liveVsEod.toFixed(2) : '',
          r.deliveryCategory, r.deliveryMean5 ?? '', r.aStreak21 ?? '', r.bStreak21 ?? '', r.aboveEma44 ?? '',
          r.delivPer !== null ? r.delivPer.toFixed(2) : '',
          r.delivQtyRatio !== null ? r.delivQtyRatio.toFixed(2) : '',
          r.rvol !== null ? r.rvol.toFixed(2) : '',
          r.rsi14 !== null ? r.rsi14.toFixed(2) : '',
          r.atrPct !== null ? r.atrPct.toFixed(2) : '',
          r.suggestedStopLoss !== null ? r.suggestedStopLoss.toFixed(2) : '',
          r.ema21 !== null ? r.ema21.toFixed(2) : '',
          r.ema44 !== null ? r.ema44.toFixed(2) : '',
          r.aboveEma21 ?? '',
          r.priceCrossEma21 ?? '',
          r.ema21RetestBounce ?? '',
          r.priceCrossEma44 ?? '',
          r.ema44RetestBounce ?? '',
          (r.priceEmaTags || []).join(';'),
          r.ema21AboveEma44 ?? '',
          r.ema21Cross44Bullish ?? '',
          r.avgTurnover20DCr !== null ? r.avgTurnover20DCr.toFixed(2) : '',
          r.liquidityTier,
          r.fundamentalCoverage,
          r.fundamentalPassCount,
          r.fundamentalFreshness,
          r.fundamentalAgeDays ?? '',
          r.latestFilingDate,
          `"${(r.fundamentalSources || []).join(' + ').replace(/"/g, '""')}"`,
          `"${(r.fundamentalRemark || '').replace(/"/g, '""')}"`,
          r.uTurnStatus ?? '',
          r.uTurnTarget !== null ? r.uTurnTarget.toFixed(2) : '',
          r.uTurnDistPct !== null ? r.uTurnDistPct.toFixed(2) : '',
          r.topTurnStatus ?? '',
          r.topTurnTarget !== null ? r.topTurnTarget.toFixed(2) : '',
          r.topTurnDistPct !== null ? r.topTurnDistPct.toFixed(2) : '',
        ].join(',');
      }),
    ];
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nse_v8_swing_screener_${latestDate || 'export'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const SortIcon = ({ col, align = 'right' }: { col: string; align?: 'left' | 'right' }) => {
    const isActive = sort === col;
    return (
      <span
        className={`inline-flex items-center shrink-0 ${align === 'right' ? 'ml-1' : 'ml-1'}`}
        aria-hidden="true"
      >
        {isActive ? (
          dir === 'desc' ? (
            <ArrowDown className="w-3.5 h-3.5 text-blue-700" />
          ) : (
            <ArrowUp className="w-3.5 h-3.5 text-blue-700" />
          )
        ) : (
          <ArrowUpDown className="w-3 h-3 text-slate-400/60 opacity-0 group-hover:opacity-100 transition-opacity" />
        )}
      </span>
    );
  };

  const applyQuickPreset = (presetId: QuickScreenerPresetId) => {
    const patch = getScreenerPresetPatch(presetId);
    setOffset(0);
    setQ(patch.q);
    onSectorChange(patch.sector);
    setDelivery(patch.delivery);
    setSwingTier(patch.swingTier);
    setUTurn(patch.uTurn);
    setRvol(patch.rvol);
    setLiquidity(patch.liquidity);
    setFundamental(patch.fundamental);
    onFreshnessChange(patch.freshness);
    setCap(patch.cap);
    setEmaCross(patch.emaCross);
    setRrgQuadrant(patch.rrgQuadrant);
    setWeekendCatalystOnly(patch.weekendCatalystOnly);
    setWatchlistOnly(patch.watchlistOnly);
    setUpcomingResultsOnly(patch.upcomingResultsOnly);
    setSort(patch.sort);
    setDir(patch.dir);
  };

  const currentFilterState = {
    sector,
    delivery,
    swingTier,
    uTurn,
    rvol,
    liquidity,
    fundamental,
    freshness,
    cap,
    emaCross,
    rrgQuadrant,
    weekendCatalystOnly,
    watchlistOnly,
    upcomingResultsOnly,
  };

  const advancedFilterSummary = useMemo(() => {
    const active: string[] = [];
    if (liquidity !== 'PASS') {
      active.push(liquidity === 'ALL' ? 'Liquidity: All' : 'Liquidity: Below Min');
    }
    if (fundamental !== 'ALL') {
      const fMap: Record<string, string> = {
        VERIFIED_MUST: 'Fund: Verified',
        STRONG_PASS: 'Fund: >=5/7',
        PASS_4: 'Fund: >=4/7',
        COMPLETE: 'Fund: Complete',
        PARTIAL_DATA: 'Fund: Partial',
        MISSING: 'Fund: Unavailable',
      };
      active.push(fMap[fundamental] ?? `Fund: ${fundamental}`);
    }
    if (freshness !== 'ALL') {
      active.push(`Freshness: ${formatFundamentalFreshnessLabel(freshness).shortLabel}`);
    }
    if (uTurn !== 'ALL') {
      active.push(
        uTurn === 'CONFIRMED_OR_TRIGGER'
          ? 'U-Turn: Ready/Trigger'
          : uTurn === 'TOP_CONFIRMED_OR_TRIGGER'
            ? 'Top Alert: Active/Conf'
            : `U-Turn: ${formatUTurnStatusLabel(uTurn).shortLabel}`
      );
    }
    if (cap !== 'ALL') {
      active.push(`Cap: ${cap.replace('_CAP', '').toLowerCase()}`);
    }
    if (emaCross !== 'ALL') {
      const eMap: Record<string, string> = {
        PRICE_CROSS_EMA21: 'Price > 21 EMA',
        EMA21_RETEST_BOUNCE: '21 EMA Retest Bounce',
        PRICE_CROSS_EMA44: 'Price > 44 EMA',
        EMA44_RETEST_BOUNCE: '44 EMA Retest Bounce',
        PRICE_EMA_ANY: 'Any Price-EMA Signal',
        BULLISH_ALIGNED: 'EMA 21>44',
        RECENT_CROSS: 'EMA 5D Cross',
        BELOW: 'EMA 21<44',
      };
      active.push(eMap[emaCross] ?? emaCross);
    }
    if (rrgQuadrant !== 'ALL') {
      active.push(`RRG: ${rrgQuadrant}`);
    }
    if (weekendCatalystOnly) {
      active.push('Weekend/Live Catalyst');
    }
    return active;
  }, [liquidity, fundamental, freshness, uTurn, cap, emaCross, rrgQuadrant, weekendCatalystOnly]);

  const primaryPresets = useMemo(
    () => SCREENER_QUICK_PRESETS.filter((p) => p.group === 'primary' && p.id !== 'CLEAR_FILTERS'),
    []
  );
  const secondaryPresets = useMemo(
    () => SCREENER_QUICK_PRESETS.filter((p) => p.group === 'secondary'),
    []
  );

  const stanceBadgeClasses = (stance: ReturnType<typeof deriveStockActionPlan>['stance']) => {
    if (stance === 'BUY_IN_ZONE') {
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    }
    if (stance === 'WAIT_PULLBACK') {
      return 'bg-amber-50 text-amber-800 border-amber-200';
    }
    if (stance === 'DO_NOT_CHASE') {
      return 'bg-rose-50 text-rose-800 border-rose-200';
    }
    return 'bg-slate-100 text-slate-600 border-slate-200';
  };

  const countAvailable = Boolean(latestDate) && !archiveWarning && !error && !loading;
  const emptyMessage = archiveWarning
    ? 'Refresh after the missing Bhavcopy sessions are restored.'
    : ['T1_T2', 'TIER_1_READY', 'TIER_2_ACCUMULATION'].includes(swingTier)
      ? 'No matches with these filters. T1 and T2 require liquid EQ stocks with Delivery A/B, price above EMA44 and delivery quantity ≥1.2×. T1 also requires RVOL >1.5×, positive change. T2 excludes T1.'
      : 'No stocks match the selected pipeline filters. Try clicking All Stocks or Clear Filters above.';

  return (
    <div className="space-y-4">
      {archiveWarning && !loading && !error && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {archiveWarning}
        </div>
      )}
      {/* Unified Filter & Quick Preset Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-4 space-y-3">
        {/* Search + Match Count + Quick Action Utilities */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1 min-w-0">
            <div className="flex-1 w-full sm:max-w-sm">
              <StockSymbolSearchInput
                value={q}
                onChange={(val) => {
                  setOffset(0);
                  setQ(val);
                }}
                onSelectSuggestion={(item) => {
                  onSelectSymbol(item.symbol);
                }}
                localRows={rows}
                placeholder="Search symbol, company, or sector..."
                ariaLabel="Search stock symbol, company name, or sector"
                limit={10}
              />
            </div>

            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-mono tabular-nums shrink-0 transition-colors ${
                loading
                  ? 'bg-blue-50 border-blue-200 text-blue-700'
                  : justRefreshed
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-600'
              }`}
            >
              <span>
                {countAvailable ? total.toLocaleString() + ' stocks' : 'Stock count pending'} · EOD {latestDate || '—'}
              </span>
              {loading ? (
                <span className="text-blue-700 font-medium">· Syncing</span>
              ) : justRefreshed ? (
                <span className="text-emerald-700 font-semibold">· Updated</span>
              ) : lastRefreshedAt ? (
                <span className="hidden xl:inline text-slate-400">· {lastRefreshedAt}</span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                const next = !watchlistOnly;
                setWatchlistOnly(next);
                if (next) {
                  setDelivery('ALL');
                  setLiquidity('ALL');
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                watchlistOnly
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Star
                className={`w-3.5 h-3.5 ${
                  watchlistOnly ? 'text-amber-500 fill-amber-400' : 'text-slate-400'
                }`}
              />
              Starred ({watchlistSymbols?.size ?? 0})
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                const next = !upcomingResultsOnly;
                setUpcomingResultsOnly(next);
                if (next) {
                  setDelivery('ALL');
                  setLiquidity('ALL');
                  setSort('nextEarningsDate');
                  setDir('asc');
                } else if (sort === 'nextEarningsDate') {
                  setSort('rvol');
                  setDir('desc');
                }
              }}
              title="Filter to stocks with a scheduled upcoming quarterly result date (earliest result date first)"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                upcomingResultsOnly
                  ? 'bg-indigo-700 border-indigo-700 text-white'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              Upcoming Results
            </button>
            <button
              type="button"
              onClick={() => void fetchLiveForRows(rows, true)}
              disabled={liveLoading || rows.length === 0}
              title="Check latest intraday live prices for visible scanner stocks and compare vs Scanner EOD close"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
              {liveLoading ? 'Checking Live...' : 'Refresh Live'}
            </button>
            <button
              type="button"
              onClick={() => setT1T2ReportOpen(true)}
              title="Open Daily T1 & T2 comparison (Today vs Yesterday + Repeaters + IPO sector) and download CSV"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              T1 &amp; T2 Report
            </button>
            <a
              href="/api/reports/t1-t2/csv?live=1"
              download={`T1_T2_Daily_Report_${latestDate || 'latest'}.csv`}
              title="Download full daily T1 & T2 CSV report"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              T1+T2 CSV
            </a>
            <button
              onClick={handleBatchEnrich}
              disabled={batchFetching}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${batchFetching ? 'animate-spin' : ''}`} />
              {batchFetching ? 'Collecting...' : 'Collect Missing (25)'}
            </button>
            <button
              onClick={handleExportCsv}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Page CSV
            </button>
          </div>
        </div>

        {/* Quick 1-Tap Filter Presets */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 mr-1 whitespace-nowrap">
              Quick Presets:
            </span>
            {primaryPresets.map((preset) => {
              const active = isScreenerPresetActive(preset.id, currentFilterState);
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => applyQuickPreset(preset.id)}
                  className={`px-3 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100 hover:border-slate-300'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {secondaryPresets.map((preset) => {
              const active = isScreenerPresetActive(preset.id, currentFilterState);
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => applyQuickPreset(preset.id)}
                  className={`px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowMoreFilters((v) => !v)}
              aria-expanded={showMoreFilters}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                showMoreFilters || advancedFilterSummary.length > 0
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>More Filters</span>
              {advancedFilterSummary.length > 0 && (
                <span className="px-1.5 py-0.2 text-[10px] font-mono font-semibold bg-blue-700 text-white rounded">
                  {advancedFilterSummary.length}
                </span>
              )}
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${showMoreFilters ? 'rotate-180' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={() => applyQuickPreset('CLEAR_FILTERS')}
              title="Reset to default V8 swing filters (Delivery A/B + Liquid >=5 Cr)"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear Filters</span>
            </button>
          </div>
        </div>

        {batchNotice && (
          <div className="px-3 py-2 rounded bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
            {batchNotice}
          </div>
        )}

        {/* Core Everyday Filters (Always Accessible, Clean Spacing) */}
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Sector:</span>
            <select
              value={sector}
              onChange={(e) => {
                const next = e.target.value;
                setOffset(0);
                onSectorChange(next);
                if (next === 'IPO / Recent Listings') {
                  setDelivery('ALL');
                  setLiquidity('ALL');
                }
              }}
              className="flex-1 sm:flex-none min-w-0 max-w-full bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 sm:py-1 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="ALL">All Sectors</option>
              {topSectors.length > 0 && (
                <option value="TOP_3_SECTORS">Top 3 Best-Performing Sectors</option>
              )}
              {availableSectors.map((sec) => (
                <option key={sec} value={sec}>
                  {sec}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 max-w-full">
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Setup Tier:</span>
            <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
              {[
                { key: 'ALL', label: 'All', tip: 'Show all setup tiers' },
                { key: 'ANY_SWING', label: 'Any Swing', tip: 'Tier 1 + Tier 2 + Tier 3 combined' },
                { key: 'T1_T2', label: 'T1+T2 Ready', tip: 'Tier 1 Ready + Tier 2 Accumulation' },
                {
                  key: 'TIER_1_READY',
                  label: 'T1 Breakout',
                  tip: 'Breakout Ready: Liquid + Deliv A/B + EMA44 + DelivQty>=1.2x + RVOL>1.5x + Green',
                },
                {
                  key: 'TIER_2_ACCUMULATION',
                  label: 'T2 Accum',
                  tip: 'Accumulation Watch: Liquid + Deliv A/B + EMA44 + DelivQty>=1.2x',
                },
                {
                  key: 'TIER_3_RVOL_WATCH',
                  label: 'T3 Vol Watch',
                  tip: 'Early Volume Mover: Liquid + RVOL>1.5x + Green close',
                },
              ].map((opt) => (
                <button
                  key={opt.key}
                  title={opt.tip}
                  onClick={() => {
                    setOffset(0);
                    setSwingTier(opt.key);
                  }}
                  className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                    swingTier === opt.key
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 max-w-full">
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap" >Delivery (5 sessions):</span>
            <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
              {[
                { key: 'UNION', label: 'A or B (5 sessions)' },
                { key: 'UNION_OR_RVOL', label: 'A/B or High Vol' },
                { key: 'A_AND_B', label: 'A+B' },
                { key: 'A_ONLY', label: 'A only' },
                { key: 'B_ONLY', label: 'B only' },
                { key: 'ALL', label: 'All' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => {
                    setOffset(0);
                    setDelivery(opt.key);
                  }}
                  className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                    delivery === opt.key
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 max-w-full">
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Volume (RVOL):</span>
            <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'HIGH', label: 'High (>1.5x)' },
                { key: 'HIGH_OR_DELIV_EXP', label: 'RVOL>1.5 / Deliv>=1.2x' },
                { key: 'LOW_DELIV_EXP', label: 'Low RVOL + Deliv ≥1.2x' },
                { key: 'WAIT_DELIV_EXP', label: 'Pending RVOL + Deliv ≥1.2x' },
                { key: 'LOW', label: 'Quiet' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => {
                    setOffset(0);
                    setRvol(opt.key);
                  }}
                  className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                    rvol === opt.key
                      ? 'bg-white text-slate-900 font-medium shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Active Advanced Filter Summary (when More Filters is collapsed) */}
        {!showMoreFilters && advancedFilterSummary.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1.5 text-[11px] text-slate-600">
            <span className="font-medium text-slate-500">Active extra filters:</span>
            <span>{advancedFilterSummary.join(' · ')}</span>
            <button
              type="button"
              onClick={() => setShowMoreFilters(true)}
              className="text-blue-700 hover:underline font-medium"
            >
              Edit
            </button>
          </div>
        )}

        {/* Collapsible Advanced Filters (Liquidity, Fundamentals, Freshness, U-Turn, Cap, EMA) */}
        {showMoreFilters && (
          <div className="flex flex-wrap items-center gap-3 sm:gap-4 pt-2.5 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-1.5 max-w-full">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Liquidity:</span>
              <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'PASS', label: 'Liquid (>=5 Cr)' },
                  { key: 'BELOW_MIN', label: 'Below Min' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => {
                      setOffset(0);
                      setLiquidity(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      liquidity === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 max-w-full">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Fundamentals:</span>
              <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'VERIFIED_MUST', label: 'Verified (2Q EPS+PE)' },
                  { key: 'STRONG_PASS', label: '>=5/7 Pass' },
                  { key: 'PASS_4', label: '>=4/7 Pass' },
                  { key: 'COMPLETE', label: 'Complete' },
                  { key: 'PARTIAL_DATA', label: 'Partial' },
                  { key: 'MISSING', label: 'Unavailable' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => {
                      setOffset(0);
                      setFundamental(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      fundamental === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Freshness:</span>
              <div className="inline-flex flex-wrap p-0.5 bg-slate-100 rounded-md">
                {(
                  [
                    { key: 'ALL', label: 'All' },
                    { key: 'LATEST', label: 'Fresh (<=90d)' },
                    { key: 'OLD_3M', label: '3M+ Old' },
                    { key: 'STALE', label: 'Stale (>548d)' },
                    { key: 'NOT_AVAILABLE', label: 'Unavailable' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => {
                      setOffset(0);
                      onFreshnessChange(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      freshness === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">U-Turn:</span>
              <div className="inline-flex flex-wrap p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'CONFIRMED_OR_TRIGGER', label: 'Ready / Trigger' },
                  { key: 'CONFIRMED_SUPPORT', label: 'Confirmed Support' },
                  { key: 'ACTIVE_TRIGGER', label: 'Active Trigger' },
                  { key: 'SUPPORT_HOLD', label: 'Support Hold' },
                  { key: 'IN_ZONE', label: 'In Zone +/-2%' },
                  { key: 'BROKEN_DOWN', label: 'Broken' },
                  { key: 'TOP_CONFIRMED_OR_TRIGGER', label: 'Top Warning/Conf' },
                  { key: 'CONFIRMED_TOP', label: 'Confirmed Top' },
                  { key: 'TOP_ZONE_WATCH', label: 'Near Top Zone' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => {
                      setOffset(0);
                      setUTurn(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      uTurn === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 max-w-full">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Cap:</span>
              <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'LARGE_CAP', label: 'Large Cap' },
                  { key: 'MID_CAP', label: 'Mid Cap' },
                  { key: 'SMALL_CAP', label: 'Small Cap' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => {
                      setOffset(0);
                      setCap(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      cap === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 max-w-full">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">EMA 21/44:</span>
              <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All', tip: 'Show all EMA trends' },
                  {
                    key: 'PRICE_CROSS_EMA21',
                    label: '⚡ Price > 21 EMA',
                    tip: 'Event 1A: Price crossed above 21 EMA in latest session',
                  },
                  {
                    key: 'EMA21_RETEST_BOUNCE',
                    label: '🎯 21 EMA Retest',
                    tip: 'Event 2A: 21 EMA pullback retest bounce with bullish close',
                  },
                  {
                    key: 'PRICE_CROSS_EMA44',
                    label: '⚡ Price > 44 EMA',
                    tip: 'Event 1B: Price crossed above 44 EMA in latest session',
                  },
                  {
                    key: 'EMA44_RETEST_BOUNCE',
                    label: '🎯 44 EMA Retest',
                    tip: 'Event 2B: 44 EMA pullback retest bounce with bullish close',
                  },
                  {
                    key: 'BULLISH_ALIGNED',
                    label: '21 > 44 Bullish',
                    tip: 'EMA 21 above EMA 44 bullish alignment',
                  },
                  {
                    key: 'RECENT_CROSS',
                    label: '5D 21×44 Cross',
                    tip: 'Fresh bullish EMA 21 crossing above EMA 44 within last 5 sessions',
                  },
                  {
                    key: 'BELOW',
                    label: '21 < 44',
                    tip: 'EMA 21 below EMA 44',
                  },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    title={opt.tip}
                    onClick={() => {
                      setOffset(0);
                      setEmaCross(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      emaCross === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 max-w-full">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Sector RRG:</span>
              <div className="inline-flex flex-wrap max-w-full gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'LEADING', label: 'Leading' },
                  { key: 'IMPROVING', label: 'Improving' },
                  { key: 'WEAKENING', label: 'Weakening' },
                  { key: 'LAGGING', label: 'Lagging' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setOffset(0);
                      setRrgQuadrant(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                      rrgQuadrant === opt.key
                        ? 'bg-white text-slate-900 font-medium shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setOffset(0);
                setWeekendCatalystOnly((v) => !v);
              }}
              className={`px-2.5 py-1.5 text-xs rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                weekendCatalystOnly
                  ? 'bg-blue-50 border-blue-200 text-blue-800 font-medium'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {weekendCatalystOnly ? 'Weekend/Live Catalyst: Active' : 'Weekend / Live Catalyst Only'}
            </button>
          </div>
        )}

        {/* Capital Rotation Focus: Top 3 Best-Performing Sectors Visual Toggle */}
        {topSectors.length > 0 && (() => {
          const isTop3Active = sector === 'TOP_3_SECTORS';
          return (
            <div
              className={`flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 px-3 py-2 rounded-md border transition-colors ${
                isTop3Active
                  ? 'bg-emerald-50/70 border-emerald-300'
                  : 'bg-slate-50/70 border-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={isTop3Active}
                  onClick={() => {
                    setOffset(0);
                    onSectorChange(isTop3Active ? 'ALL' : 'TOP_3_SECTORS');
                  }}
                  className="inline-flex items-center gap-2 text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      isTop3Active ? 'bg-emerald-600' : 'bg-slate-300 group-hover:bg-slate-400'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        isTop3Active ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Compass
                      className={`w-3.5 h-3.5 ${
                        isTop3Active ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    />
                    Top 3 Rotating Sectors
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {topSectors.map((sec, idx) => {
                  const selectedSingle = sector === sec.sector;
                  return (
                    <button
                      key={sec.sector}
                      type="button"
                      onClick={() => {
                        setOffset(0);
                        onSectorChange(selectedSingle ? 'ALL' : sec.sector);
                      }}
                      title={`${sec.sector} · Rotation Score ${sec.rotationScore}/100 · Breadth ${sec.breadthPct}% · 5D Avg ${
                        sec.avg5dReturnPct !== null ? `${sec.avg5dReturnPct >= 0 ? '+' : ''}${sec.avg5dReturnPct}%` : '—'
                      }`}
                      className={`px-2.5 py-1 text-xs rounded border transition-colors whitespace-nowrap font-mono tabular-nums ${
                        selectedSingle
                          ? 'bg-slate-900 text-white border-slate-900 font-medium'
                          : isTop3Active
                            ? 'bg-white text-emerald-900 border-emerald-300 hover:bg-emerald-100/60'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <span className="opacity-70">#{idx + 1}</span> {sec.sector}{' '}
                      <span
                        className={
                          selectedSingle
                            ? 'text-emerald-300'
                            : sec.regime === 'LEADING'
                              ? 'text-emerald-700 font-semibold'
                              : 'text-blue-700 font-semibold'
                        }
                      >
                        ({sec.rotationScore})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </div>

      {/* Collapsible T1 / T2 / T3 Specification Reference */}
      <SwingTierSpecPanel defaultOpen={false} />

      {/* Data Grid */}
      <div
        className={`bg-white border rounded-lg overflow-hidden transition-all duration-300 ${
          justRefreshed
            ? 'border-blue-300 ring-1 ring-blue-100'
            : loading && rows.length > 0
              ? 'border-blue-200'
              : 'border-slate-200'
        }`}
      >
        {/* Top Scan Sweep Progress Indicator */}
        <div
          className={`h-0.5 w-full overflow-hidden transition-opacity duration-200 ${
            loading ? 'bg-slate-100 opacity-100' : 'bg-transparent opacity-0'
          }`}
          aria-hidden={!loading}
        >
          {loading && <div className="h-full w-1/3 bg-blue-600 screener-scan-bar" />}
        </div>

        {/* Intraday Live Check vs Scanner EOD Validation Strip */}
        {rows.length > 0 && !error && (
          <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                <Activity className="w-3.5 h-3.5 text-blue-700" />
                {liveSummary.staleCount > 0 && liveSummary.liveCount === 0
                  ? `Kal EOD (${latestDate || 'Prev EOD'}) → Reference Quote:`
                  : `Kal EOD (${latestDate || 'Prev EOD'}) → Aaj Live:`}
                {liveSummary.staleCount > 0 && liveSummary.liveCount === 0 && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-rose-600 text-white">
                    STALE DATA
                  </span>
                )}
              </span>
              {liveLoading && liveSummary.availableCount === 0 ? (
                <span className="font-mono text-blue-700">
                  Fetching Yahoo live quotes for {rows.length} stocks...
                </span>
              ) : liveError ? (
                <span className="font-mono text-rose-700">{liveError}</span>
              ) : (
                <>
                  <span className="font-mono font-semibold text-emerald-700">
                    {liveSummary.upCount} Up (Right)
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono font-semibold text-rose-700">
                    {liveSummary.downCount} Down (Wrong)
                  </span>
                  {liveSummary.flatCount > 0 && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-slate-600">
                        {liveSummary.flatCount} Flat
                      </span>
                    </>
                  )}
                  {liveSummary.rightPct !== null && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono font-semibold text-slate-800">
                        {liveSummary.rightPct.toFixed(0)}% Holding Above EOD
                      </span>
                    </>
                  )}
                  {liveSummary.avgMovePct !== null && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span
                        className={`font-mono font-semibold ${
                          liveSummary.avgMovePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        Page Avg {liveSummary.avgMovePct >= 0 ? '+' : ''}
                        {liveSummary.avgMovePct.toFixed(2)}% vs EOD
                      </span>
                    </>
                  )}
                  {liveSummary.staleCount > 0 && liveSummary.liveCount > 0 && (
                    <span className="font-mono text-rose-700 font-semibold">
                      · {liveSummary.staleCount} Stale
                    </span>
                  )}
                  {liveSummary.unavailableCount > 0 && (
                    <span className="font-mono text-amber-700">
                      · {liveSummary.unavailableCount} N/A
                    </span>
                  )}
                </>
              )}
            </div>
            <div className="font-mono text-slate-500">
              Scanner rules = EOD Bhavcopy · Live Check = Yahoo Finance
              {liveCheckedAt ? ` @ ${liveCheckedAt}` : ''}
            </div>
          </div>
        )}

        {error ? (
          <div className="p-8 text-center text-xs space-y-3">
            <div className="text-rose-700 font-mono">{error}</div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setRefreshTick((t) => t + 1);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Screener Load
            </button>
          </div>
        ) : (
          <>
          {/* Quick Sort Control Bar (Active Column & Asc/Desc Toggle) */}
          <div className="px-4 py-2 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500 font-medium">Sort by:</span>
              <div
                role="group"
                aria-label="Sort Column Quick Selector"
                className="inline-flex items-center gap-1 p-0.5 bg-slate-200/60 rounded text-xs"
              >
                {[
                  { id: 'rvol', label: 'RVOL' },
                  { id: 'delivPer', label: 'Delivery %' },
                  { id: 'changePct', label: 'Price Change' },
                  { id: 'close', label: 'Price' },
                  { id: 'symbol', label: 'Symbol' },
                  { id: 'turnover', label: 'Turnover' },
                  { id: 'swingTier', label: 'Tier' },
                ].map((col) => {
                  const isActive = sort === col.id;
                  return (
                    <button
                      key={col.id}
                      type="button"
                      onClick={() => handleSort(col.id)}
                      aria-pressed={isActive}
                      className={`px-2 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1 ${
                        isActive
                          ? 'bg-white text-blue-700 shadow-2xs font-semibold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <span>{col.label}</span>
                      {isActive && (
                        dir === 'desc' ? (
                          <ArrowDown className="w-3 h-3 text-blue-700" />
                        ) : (
                          <ArrowUp className="w-3 h-3 text-blue-700" />
                        )
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Explicit Ascending / Descending Toggle Button */}
              <button
                type="button"
                onClick={() => {
                  setOffset(0);
                  setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                }}
                title={`Currently sorted ${dir === 'desc' ? 'Descending (High to Low / Z-A)' : 'Ascending (Low to High / A-Z)'} - click to toggle`}
                className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-slate-100 border border-slate-200 rounded text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {dir === 'desc' ? (
                  <>
                    <ArrowDown className="w-3.5 h-3.5 text-blue-700" />
                    <span>High → Low</span>
                  </>
                ) : (
                  <>
                    <ArrowUp className="w-3.5 h-3.5 text-blue-700" />
                    <span>Low → High</span>
                  </>
                )}
              </button>
            </div>

            <div className="text-[11px] font-mono text-slate-500 hidden sm:block">
              Click table headers or buttons to toggle ascending / descending
            </div>
          </div>

          {/* Mobile Card List (md:hidden) */}
          <div className="md:hidden divide-y divide-slate-100">
            {loading && rows.length === 0 ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="p-3.5 animate-pulse space-y-2">
                  <div className="h-4 bg-slate-100 rounded w-1/3" />
                  <div className="h-3 bg-slate-100 rounded w-2/3" />
                </div>
              ))
            ) : rows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                {emptyMessage}
              </div>
            ) : (
              rows.map((row) => {
                const liveQ = liveQuotes[row.symbol];
                const hasLive = Boolean(liveQ?.available && liveQ.livePrice !== null);
                const livePriceNum =
                  hasLive && liveQ?.livePrice !== null ? liveQ.livePrice : null;
                const livePct =
                  livePriceNum !== null && row.closePrice > 0
                    ? ((livePriceNum - row.closePrice) / row.closePrice) * 100
                    : null;
                const delivInfo = formatDeliveryCategoryLabel(row.deliveryCategory);
                const tierInfo = formatSwingTierLabel(row.swingTier);
                const qualityInfo = formatQualityTierLabel(
                  row.qualityTier,
                  row.isOverextended
                );
                const fundCovInfo = formatFundamentalCoverageLabel(row.fundamentalCoverage);
                const freshInfo = formatFundamentalFreshnessLabel(row.fundamentalFreshness);
                const plan = deriveStockActionPlan(row, livePriceNum);

                return (
                  <div
                    key={`m-${row.symbol}`}
                    onClick={() => onSelectSymbol(row.symbol)}
                    className="p-3.5 active:bg-slate-50 transition-colors space-y-2.5 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {onToggleWatchlist && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleWatchlist(row.symbol);
                              }}
                              aria-label={watchlistSymbols?.has(row.symbol) ? 'Unstar' : 'Star'}
                              className="p-1 -ml-1 rounded"
                            >
                              <Star
                                className={`w-4 h-4 ${
                                  watchlistSymbols?.has(row.symbol)
                                    ? 'text-amber-500 fill-amber-400'
                                    : 'text-slate-300'
                                }`}
                              />
                            </button>
                          )}
                          <span className="font-mono font-bold text-sm text-blue-700">
                            {row.symbol}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded whitespace-nowrap ${stanceBadgeClasses(
                              plan.stance
                            )}`}
                          >
                            {plan.stanceLabel}
                          </span>
                          {getCapShortLabel(row.marketCapCategory) && (
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${getCapBadgeClass(
                                row.marketCapCategory
                              )}`}
                            >
                              {getCapShortLabel(row.marketCapCategory)}
                            </span>
                          )}
                          {row.isIpo && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 rounded">
                              IPO
                            </span>
                          )}
                          {row.catalystSidecar && (
                            <span
                              title={`Read-only catalyst-bridge-3.1 (${row.catalystSidecar.freshness}): ${row.catalystSidecar.headline}`}
                              className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded whitespace-nowrap ${
                                row.catalystSidecar.isBearishWarning
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : row.catalystSidecar.sentiment === 'BULLISH'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-50 text-slate-700 border-slate-200'
                              }`}
                            >
                              {row.catalystSidecar.badge} · {row.catalystSidecar.freshness}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 truncate mt-0.5">
                          <span>{delivInfo.label}<span className="block text-[10px] font-mono">{deliveryWindowText(row)}</span></span>
                          {row.providerSector ? ` · ${row.providerSector}` : ''}
                          {row.sectorRrgQuadrant ? ` · RRG ${row.sectorRrgQuadrant}` : ''}
                          {(row.isWeekendCatalyst || row.isSympathyWatch) && (
                            <span
                              className={`font-medium ${
                                row.recentCatalystBias === 'NEGATIVE' ? 'text-rose-700' : 'text-blue-700'
                              }`}
                            >
                              {row.isWeekendCatalyst ? ' · Weekend Catalyst' : ' · Sympathy Watch'}
                            </span>
                          )}
                          {(row.isOverextended || row.qualityTier === 'OVEREXTENDED_CHASE') && (
                            <span className="text-rose-700 font-medium">
                              {' '}
                              · {qualityInfo.label}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="font-bold text-sm text-slate-900">
                          ₹{row.closePrice.toFixed(2)}
                        </div>
                        {hasLive && livePriceNum !== null ? (() => {
                          const mobileFreshness = evaluateQuoteFreshness({
                            lastUpdated: liveQ.lastUpdated,
                            marketTimeUnixSec: liveQ.marketTimestampSec,
                            marketTimeIst: liveQ.marketTimeIst,
                            marketDateIst: liveQ.marketDateIst,
                            marketState: liveQ.marketState,
                          });
                          return (
                            <div
                              className={`text-[11px] font-semibold inline-flex flex-wrap items-center justify-end gap-1 ${
                                mobileFreshness.isStale
                                  ? 'text-slate-600'
                                  : (livePct ?? 0) >= 0
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                              }`}
                            >
                              {mobileFreshness.isLive && (
                                <span className="inline-flex items-center gap-1">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                  <span>Live</span>
                                </span>
                              )}
                              <span>
                                ₹{livePriceNum.toFixed(2)} ({(livePct ?? 0) >= 0 ? '+' : ''}
                                {livePct?.toFixed(2)}%)
                              </span>
                              {mobileFreshness.badgeLabel && (
                                <span
                                  className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase text-white ${
                                    mobileFreshness.isStale ? 'bg-rose-600' : 'bg-slate-600'
                                  }`}
                                >
                                  {mobileFreshness.badgeLabel}
                                </span>
                              )}
                            </div>
                          );
                        })() : (
                          <div
                            className={`text-[11px] ${
                              (row.changePct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {row.changePct !== null
                              ? `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`
                              : '—'}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Responsive Primary Points Grid (3 Columns) */}
                    <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums bg-slate-50 border border-slate-100 rounded-md p-2.5">
                      <div>
                        <span className="text-slate-500 font-sans block text-[10px]">डिलिव्हरी (Deliv)</span>
                        <span className="font-bold text-slate-900">
                          {row.delivPer !== null ? `${row.delivPer.toFixed(1)}%` : '—'}
                        </span>
                        <span className="block text-[10px] text-slate-500 font-sans truncate">
                          {delivInfo.shortLabel} {row.aStreak21 ? `· ${row.aStreak21}d A-Streak` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-sans block text-[10px]">व्हॉल्यूम (RVOL)</span>
                        <span className="font-bold text-slate-900">
                          {row.rvol !== null ? `${row.rvol.toFixed(1)}x` : '—'}
                        </span>
                        <span className="block text-[10px] text-slate-500 font-sans truncate">
                          {row.rvolBand} · ₹{row.avgTurnover20DCr ? `${row.avgTurnover20DCr.toFixed(1)}Cr` : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-sans block text-[10px]">सेटअप व SL</span>
                        <span
                          className={`font-semibold block ${
                            row.swingTier === 'TIER_1_READY'
                              ? 'text-emerald-700'
                              : row.swingTier === 'TIER_2_ACCUMULATION'
                              ? 'text-blue-700'
                              : row.swingTier === 'TIER_3_RVOL_WATCH'
                              ? 'text-amber-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {tierInfo.shortLabel}
                        </span>
                        <span className="block text-[10px] font-mono text-rose-700 font-semibold">
                          SL ₹{plan.stopLoss !== null ? plan.stopLoss.toFixed(0) : '—'}
                        </span>
                      </div>
                    </div>

                    {/* Levels, Targets & Sector Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-700 bg-white border border-slate-100 rounded px-2.5 py-1.5 font-mono">
                      <div>
                        <span className="text-slate-400 font-sans">Buy Zone: </span>
                        <span className="font-semibold text-slate-900">
                          {plan.buyZoneLow !== null && plan.buyZoneHigh !== null
                            ? `₹${plan.buyZoneLow.toFixed(0)}–${plan.buyZoneHigh.toFixed(0)}`
                            : '—'}
                        </span>
                        <span className="text-slate-300 mx-1.5">|</span>
                        <span className="text-slate-400 font-sans">T1: </span>
                        <span className="font-bold text-emerald-800">
                          {plan.target1Price !== null ? `₹${plan.target1Price.toFixed(0)}` : '—'}
                        </span>
                        <span className="text-slate-300 mx-1">·</span>
                        <span className="text-slate-400 font-sans">T2: </span>
                        <span className="font-bold text-slate-900">
                          {plan.target2Price !== null ? `₹${plan.target2Price.toFixed(0)}` : '—'}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 font-sans truncate">
                        {row.providerSector || 'General'}
                        {row.sectorRrgQuadrant ? ` (RRG: ${row.sectorRrgQuadrant})` : ''}
                      </div>
                    </div>

                    {/* Expand/Collapse Toggle Button for Full Scanner Point Inspection */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleCardExpand(row.symbol);
                      }}
                      className="w-full py-1 px-2.5 text-[10px] font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 border border-slate-200/80 rounded flex items-center justify-between transition-colors font-sans"
                    >
                      <span className="inline-flex items-center gap-1">
                        {expandedCardSymbols[row.symbol] ? (
                          <>
                            <ChevronUp className="w-3 h-3 text-slate-500" />
                            <span>संक्षिप्त करा (Hide Details)</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-3 h-3 text-slate-500" />
                            <span>सर्व स्कॅनर तपशील पहा (EMAs, RSI, Liquidity, U-Turn, Fund)</span>
                          </>
                        )}
                      </span>
                      <span className="font-mono text-[9px] text-slate-400">
                        {expandedCardSymbols[row.symbol] ? 'Less ▲' : 'More ▼'}
                      </span>
                    </button>

                    {/* Expanded Details Panel */}
                    {expandedCardSymbols[row.symbol] && (
                      <div className="p-2.5 bg-slate-50/80 border border-slate-200/90 rounded-md space-y-2 text-[10px] font-mono tabular-nums">
                        {/* EMA Alignment */}
                        <div className="grid grid-cols-3 gap-1.5 border-b border-slate-200/60 pb-1.5">
                          <div>
                            <span className="text-slate-400 font-sans block text-[9px]">EMA 21</span>
                            <span className="font-semibold text-slate-800">
                              ₹{row.ema21 !== null ? row.ema21.toFixed(1) : '—'}
                            </span>
                            <span className={`block text-[9px] font-sans ${row.aboveEma21 ? 'text-emerald-700 font-semibold' : 'text-slate-500'}`}>
                              {row.aboveEma21 ? '▲ वर (Above)' : '▼ खाली'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 font-sans block text-[9px]">EMA 44</span>
                            <span className="font-semibold text-slate-800">
                              ₹{row.ema44 !== null ? row.ema44.toFixed(1) : '—'}
                            </span>
                            <span className={`block text-[9px] font-sans ${row.aboveEma44 ? 'text-emerald-700 font-semibold' : 'text-slate-500'}`}>
                              {row.aboveEma44 ? '▲ वर' : '▼ खाली'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 font-sans block text-[9px]">EMA 200</span>
                            <span className="font-semibold text-slate-800">
                              ₹{row.ema200 != null ? row.ema200.toFixed(1) : '—'}
                            </span>
                            <span className={`block text-[9px] font-sans ${row.aboveEma200 ? 'text-emerald-700 font-semibold' : 'text-slate-500'}`}>
                              {row.aboveEma200 ? '▲ वर' : '▼ खाली'}
                            </span>
                          </div>
                        </div>

                        {/* Momentum & Risk */}
                        <div className="grid grid-cols-2 gap-2 border-b border-slate-200/60 pb-1.5">
                          <div>
                            <span className="text-slate-400 font-sans block text-[9px]">RSI 14 · Momentum</span>
                            <span className="font-bold text-slate-900">
                              {row.rsi14 !== null ? row.rsi14.toFixed(1) : '—'}
                            </span>
                            <span className="text-slate-500 font-sans text-[9px] ml-1">
                              {row.rsi14 !== null ? (row.rsi14 >= 60 ? '(Bullish)' : row.rsi14 <= 40 ? '(Oversold)' : '(Neutral)') : ''}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 font-sans block text-[9px]">ATR 14 · Volatility</span>
                            <span className="font-bold text-slate-900">
                              {row.atrPct !== null ? `${row.atrPct.toFixed(2)}%` : '—'}
                            </span>
                            <span className="text-slate-500 font-sans text-[9px] ml-1">
                              (₹{row.atr14 !== null ? row.atr14.toFixed(1) : '—'})
                            </span>
                          </div>
                        </div>

                        {/* Liquidity, Fund & Guardrails */}
                        <div className="space-y-1 text-slate-600 font-sans text-[10px]">
                          <div className="flex items-center justify-between">
                            <span>लिक्विडिटी (Liquidity):</span>
                            <span className="font-mono font-semibold text-slate-800">
                              {row.liquidityTier} ({row.liquidityPass ? 'PASS' : 'FAIL'}) · 20D: ₹{row.avgTurnover20DCr?.toFixed(1) ?? '—'}Cr
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>फंडामेंटल्स (Fundamentals):</span>
                            <span className="font-mono text-slate-800">
                              {row.fundamentalPassCount}/7 Passed ({fundCovInfo.shortLabel}) · {freshInfo.shortLabel}
                            </span>
                          </div>
                          {row.uTurnStatus && row.uTurnStatus !== 'INSUFFICIENT_DATA' && (
                            <div className="flex items-center justify-between">
                              <span>U-Turn Structure:</span>
                              <span className="font-mono text-slate-800 font-medium">
                                {formatUTurnStatusLabel(row.uTurnStatus).label}
                                {row.uTurnTarget !== null ? ` (Tgt ₹${row.uTurnTarget.toFixed(0)})` : ''}
                              </span>
                            </div>
                          )}
                          <div className="flex items-center justify-between pt-0.5 border-t border-slate-200/50">
                            <span>चेस मर्यादा (Chase Guard):</span>
                            <span className="font-mono font-semibold">
                              {row.isOverextended || row.qualityTier === 'OVEREXTENDED_CHASE' ? (
                                <span className="text-rose-700 bg-rose-50 border border-rose-200 px-1 py-0.2 rounded text-[9px]">
                                  ⚠️ OVEREXTENDED_NO_CHASE
                                </span>
                              ) : (
                                <span className="text-emerald-700">
                                  Safe Cap: ₹{plan.maxChaseCap !== null ? plan.maxChaseCap.toFixed(0) : '—'}
                                </span>
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden md:block max-h-[70vh] overflow-auto">
            <table className="w-full text-left border-collapse text-[11px] xl:text-xs min-w-[1240px]">
              <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium select-none leading-tight">
                  <th
                    onClick={() => handleSort('symbol')}
                    aria-sort={sort === 'symbol' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-2 xl:px-2.5 cursor-pointer transition-colors group ${
                      sort === 'symbol' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Sort by Symbol (A-Z / Z-A) - click to toggle"
                  >
                    <div className="flex items-center gap-1">
                      <span>Symbol</span>
                      <SortIcon col="symbol" align="left" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('swingTier')}
                    aria-sort={sort === 'swingTier' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 cursor-pointer transition-colors group ${
                      sort === 'swingTier' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Sort by Swing Tier (Tier 1 Ready → Tier 2 Accumulation → Watchlist) - click to toggle"
                  >
                    <div className="flex items-center gap-1">
                      <span>Setup Tier</span>
                      <SortIcon col="swingTier" align="left" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('close')}
                    aria-sort={sort === 'close' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'close' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Previous NSE Bhavcopy EOD Close (scanner basis) - click to toggle high/low"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>EOD (₹)</span>
                      <SortIcon col="close" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('changePct')}
                    aria-sort={sort === 'changePct' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'changePct' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="NSE EOD session % change - click to toggle gainers / losers"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>EOD Chg</span>
                      <SortIcon col="changePct" />
                    </div>
                  </th>
                  <th
                    className="py-2 px-1.5 xl:px-2 text-right"
                    title="Current live price & intraday % move vs Scanner EOD Close"
                  >
                    Live vs EOD
                  </th>
                  <th
                    className="py-2 px-1.5 xl:px-2"
                    title="Action Stance, EMA21 Buy Zone, and Stop-Loss reference"
                  >
                    Action &amp; Plan
                  </th>
                  <th
                    onClick={() => handleSort('rvol')}
                    aria-sort={sort === 'rvol' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'rvol' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="20-session Relative Volume ratio - click to toggle highest/lowest volume expansion"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>RVOL</span>
                      <SortIcon col="rvol" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('delivPer')}
                    aria-sort={sort === 'delivPer' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'delivPer' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="NSE delivery percentage of traded volume - click to toggle highest/lowest delivery %"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>Deliv %</span>
                      <SortIcon col="delivPer" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('delivQtyRatio')}
                    aria-sort={sort === 'delivQtyRatio' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'delivQtyRatio' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Delivery quantity expansion ratio vs 10D SMA - click to toggle"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>Deliv Ratio</span>
                      <SortIcon col="delivQtyRatio" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('rsi14')}
                    aria-sort={sort === 'rsi14' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'rsi14' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="14-period Wilder RSI - click to toggle momentum"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>RSI</span>
                      <SortIcon col="rsi14" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('atrPct')}
                    aria-sort={sort === 'atrPct' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'atrPct' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="14-period ATR as % of close - click to toggle volatility"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>ATR %</span>
                      <SortIcon col="atrPct" />
                    </div>
                  </th>
                  <th className="py-2 px-1.5 xl:px-2">EMA 21/44</th>
                  <th
                    onClick={() => handleSort('turnover')}
                    aria-sort={sort === 'turnover' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 text-right cursor-pointer transition-colors group ${
                      sort === 'turnover' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="20-day median turnover in ₹ Crore - click to toggle liquidity"
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span>20D Turn</span>
                      <SortIcon col="turnover" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('uTurn')}
                    aria-sort={sort === 'uTurn' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 cursor-pointer transition-colors group ${
                      sort === 'uTurn' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="U-Turn Support / Top structure status - click to toggle"
                  >
                    <div className="flex items-center gap-1">
                      <span>U-Turn</span>
                      <SortIcon col="uTurn" align="left" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('fundamental')}
                    aria-sort={sort === 'fundamental' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-1.5 xl:px-2 cursor-pointer transition-colors group ${
                      sort === 'fundamental' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Fundamental metric pass count (out of 7) - click to toggle"
                  >
                    <div className="flex items-center gap-1">
                      <span>Fund.</span>
                      <SortIcon col="fundamental" align="left" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('freshness')}
                    aria-sort={sort === 'freshness' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`py-2 px-2 xl:px-2.5 cursor-pointer transition-colors group ${
                      sort === 'freshness' ? 'text-blue-700 font-semibold bg-blue-50/70 border-b-2 border-b-blue-600' : 'hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                    title="Filing freshness and recency - click to toggle"
                  >
                    <div className="flex items-center gap-1">
                      <span>Freshness &amp; Remarks</span>
                      <SortIcon col="freshness" align="left" />
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody
                className={`divide-y divide-slate-100 transition-opacity duration-200 ${
                  loading && rows.length > 0 ? 'opacity-50 pointer-events-none' : 'opacity-100'
                }`}
              >
                {loading && rows.length === 0 ? (
                  Array.from({ length: 10 }).map((_, idx) => (
                    <tr key={idx} className="animate-pulse">
                      <td colSpan={16} className="py-3 px-4">
                        <div className="h-3.5 bg-slate-100 rounded w-full" />
                      </td>
                    </tr>
                  ))
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={16} className="py-10 text-center text-slate-500">
                      {emptyMessage}
                    </td>
                  </tr>
                ) : (
                  rows.map((row, idx) => {
                    const lq = liveQuotes[row.symbol];
                    const livePriceNum =
                      lq?.available && lq.livePrice !== null ? lq.livePrice : null;
                    const delivInfo = formatDeliveryCategoryLabel(row.deliveryCategory);
                    const tierInfo = formatSwingTierLabel(row.swingTier);
                    const qualityInfo = formatQualityTierLabel(
                      row.qualityTier,
                      row.isOverextended
                    );
                    const fundCovInfo = formatFundamentalCoverageLabel(
                      row.fundamentalCoverage
                    );
                    const freshInfo = formatFundamentalFreshnessLabel(
                      row.fundamentalFreshness
                    );
                    const plan = deriveStockActionPlan(row, livePriceNum);

                    return (
                    <tr
                      key={`${dataRenderSeq}-${row.symbol}`}
                      style={{ animationDelay: `${Math.min(idx * 14, 210)}ms`, contentVisibility: 'auto', containIntrinsicSize: '0 45px' }}
                      onClick={() => onSelectSymbol(row.symbol)}
                      className={`hover:bg-slate-50 cursor-pointer transition-colors duration-200 ${
                        justRefreshed ? 'screener-row-flash' : 'screener-row-enter'
                      }`}
                    >
                      <td className="py-2 px-2 xl:px-2.5">
                        <div className="flex items-center gap-1">
                          {onToggleWatchlist && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleWatchlist(row.symbol);
                              }}
                              aria-label={
                                watchlistSymbols?.has(row.symbol)
                                  ? `Unstar ${row.symbol} from Watchlist`
                                  : `Star ${row.symbol} to Watchlist`
                              }
                              title={
                                watchlistSymbols?.has(row.symbol)
                                  ? 'Remove from Watchlist'
                                  : 'Add to Watchlist'
                              }
                              className="p-0.5 rounded hover:bg-slate-100 shrink-0"
                            >
                              <Star
                                className={`w-3.5 h-3.5 transition-colors ${
                                  watchlistSymbols?.has(row.symbol)
                                    ? 'text-amber-500 fill-amber-400'
                                    : 'text-slate-300 hover:text-amber-500'
                                }`}
                              />
                            </button>
                          )}
                          <span className="font-mono font-semibold text-blue-700">{row.symbol}</span>
                          {getCapShortLabel(row.marketCapCategory) && (
                            <span
                              title={
                                row.marketCapCr
                                  ? `Market Cap: ₹${row.marketCapCr.toLocaleString('en-IN')} Cr (${row.marketCapCategory.replace('_', ' ')})`
                                  : row.marketCapCategory
                              }
                              className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded whitespace-nowrap ${getCapBadgeClass(
                                row.marketCapCategory
                              )}`}
                            >
                              {getCapShortLabel(row.marketCapCategory)}
                            </span>
                          )}
                          {row.isIpo && (
                            <span
                              title={`IPO Listed ${row.listingDate} (${row.sessionsCount} sessions)`}
                              className="px-1 py-0.5 text-[9px] font-mono font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 rounded whitespace-nowrap"
                            >
                              IPO · {row.sessionsCount}d
                            </span>
                          )}
                          {row.nextEarningsDate && (
                            <span
                              title={`Upcoming Quarterly Result Date: ${row.nextEarningsDate}`}
                              className="px-1 py-0.5 text-[9px] font-mono font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded whitespace-nowrap"
                            >
                              Res: {row.nextEarningsDate}
                            </span>
                          )}
                          {row.catalystSidecar && (
                            <span
                              title={`Read-only catalyst-bridge-3.1 (${row.catalystSidecar.freshness}): ${row.catalystSidecar.headline}`}
                              className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded whitespace-nowrap ${
                                row.catalystSidecar.isBearishWarning
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : row.catalystSidecar.sentiment === 'BULLISH'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-50 text-slate-700 border-slate-200'
                              }`}
                            >
                              {row.catalystSidecar.badge} · {row.catalystSidecar.freshness}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[10px] text-slate-500 whitespace-normal max-w-[215px]"
                          title={delivInfo.description}
                        >
                          {delivInfo.label}<span className="block text-[10px] font-mono">{deliveryWindowText(row)}</span>
                          {row.providerSector ? ` · ${row.providerSector}` : ''}
                          {row.sectorRrgQuadrant && (
                            <span
                              className={`font-medium ${
                                row.sectorRrgQuadrant === 'LEADING'
                                  ? 'text-emerald-700'
                                  : row.sectorRrgQuadrant === 'IMPROVING'
                                    ? 'text-blue-700'
                                    : row.sectorRrgQuadrant === 'WEAKENING'
                                      ? 'text-amber-700'
                                      : 'text-rose-700'
                              }`}
                            >
                              {' '}· RRG {row.sectorRrgQuadrant}
                              {typeof row.sectorRank === 'number' ? ` #${row.sectorRank}` : ''}
                            </span>
                          )}
                          {(row.isWeekendCatalyst || row.isSympathyWatch) && (
                            <span
                              className={`block text-[10px] font-medium ${
                                row.recentCatalystBias === 'NEGATIVE' ? 'text-rose-700' : 'text-blue-700'
                              }`}
                              title={row.recentCatalystSummary ?? undefined}
                            >
                              {row.isWeekendCatalyst
                                ? `Catalyst: ${row.recentCatalystSummary ?? row.recentCatalystCategory ?? 'Active'}`
                                : 'Monday Sympathy Watch'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 whitespace-nowrap">
                        <div
                          title={tierInfo.description}
                          className={
                            row.swingTier === 'TIER_1_READY'
                              ? 'text-emerald-700 font-semibold'
                              : row.swingTier === 'TIER_2_ACCUMULATION'
                                ? 'text-blue-700 font-medium'
                                : row.swingTier === 'TIER_3_RVOL_WATCH'
                                  ? 'text-amber-700 font-medium'
                                  : 'text-slate-400'
                          }
                        >
                          {tierInfo.shortLabel}
                        </div>
                        {(row.qualityTier || row.isOverextended) && (
                          <div
                            title={qualityInfo.description}
                            className={`text-[10px] ${
                              row.isOverextended || row.qualityTier === 'OVEREXTENDED_CHASE'
                                ? 'text-rose-700 font-semibold'
                                : 'text-slate-500'
                            }`}
                          >
                            {qualityInfo.shortLabel}
                          </div>
                        )}
                      </td>
                      <td className={`py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums ${sort === 'close' ? 'bg-blue-50/30 font-semibold text-blue-900' : 'text-slate-900'}`}>
                        {row.closePrice.toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums font-medium ${sort === 'changePct' ? 'bg-blue-50/30 font-semibold' : ''} ${
                          (row.changePct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {row.changePct !== null
                          ? `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`
                          : '—'}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        {(() => {
                          if (!lq && liveLoading) {
                            return <span className="text-[11px] text-slate-400">Checking...</span>;
                          }
                          if (!lq) {
                            return <span className="text-slate-400">—</span>;
                          }
                          if (!lq.available || lq.livePrice === null) {
                            return (
                              <span
                                className="text-[10px] font-medium text-amber-700"
                                title={lq.note}
                              >
                                Unavailable
                              </span>
                            );
                          }
                          const diffInr = lq.livePrice - row.closePrice;
                          const diffPct =
                            row.closePrice > 0 ? (diffInr / row.closePrice) * 100 : null;
                          const isUp = diffInr >= 0;
                          const freshnessQuote = evaluateQuoteFreshness({
                            lastUpdated: lq.lastUpdated,
                            marketTimeUnixSec: lq.marketTimestampSec,
                            marketTimeIst: lq.marketTimeIst,
                            marketDateIst: lq.marketDateIst,
                            marketState: lq.marketState,
                          });
                          return (
                            <div
                              title={`${freshnessQuote.isStale ? 'Stale Quote' : freshnessQuote.isMarketClosed ? 'Closed Market Quote' : 'Live'} ₹${lq.livePrice.toFixed(2)} vs Scanner EOD ₹${row.closePrice.toFixed(2)}${
                                lq.dayLow !== null && lq.dayHigh !== null
                                  ? ` · Day L/H ₹${lq.dayLow.toFixed(2)}–₹${lq.dayHigh.toFixed(2)}`
                                  : ''
                              }${lq.marketTimeIst ? ` · ${lq.marketTimeIst}` : ''}`}
                            >
                              <div className="font-semibold text-slate-900 inline-flex items-center gap-1">
                                {freshnessQuote.isLive && (
                                  <span
                                    className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                                    title="Live current session quote"
                                  />
                                )}
                                <span>₹{lq.livePrice.toFixed(2)}</span>
                                {freshnessQuote.badgeLabel && (
                                  <span
                                    className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase text-white ${
                                      freshnessQuote.isStale ? 'bg-rose-600' : 'bg-slate-600'
                                    }`}
                                  >
                                    {freshnessQuote.badgeLabel}
                                  </span>
                                )}
                              </div>
                              <div
                                className={`text-[10px] font-semibold ${
                                  freshnessQuote.isStale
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
                      <td className="py-2 px-1.5 xl:px-2 whitespace-nowrap" title={plan.stanceReason}>
                        <div className="flex items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded ${stanceBadgeClasses(
                              plan.stance
                            )}`}
                          >
                            {plan.stanceLabel}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-600 mt-0.5">
                          {plan.buyZoneLow !== null && plan.buyZoneHigh !== null
                            ? `Zone ₹${plan.buyZoneLow.toFixed(0)}–${plan.buyZoneHigh.toFixed(0)}`
                            : 'Zone —'}
                          {' · '}
                          <span className="text-rose-700">
                            SL {plan.stopLoss !== null ? `₹${plan.stopLoss.toFixed(0)}` : '—'}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-600 mt-0.5">
                          {plan.target1Price !== null && plan.target2Price !== null
                            ? `T1 ₹${plan.target1Price.toFixed(0)} · T2 ₹${plan.target2Price.toFixed(0)}`
                            : 'T1/T2 —'}
                          {plan.holdingWindow.available &&
                          plan.holdingWindow.minSessions !== null &&
                          plan.holdingWindow.maxSessions !== null
                            ? ` · ${plan.holdingWindow.minSessions}–${plan.holdingWindow.maxSessions}d`
                            : ''}
                        </div>
                      </td>
                      <td
                        className={`py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums font-semibold ${sort === 'rvol' ? 'bg-blue-50/30' : ''} ${
                          row.rvolBand === 'HIGH' ? 'text-blue-700' : 'text-slate-600'
                        }`}
                      >
                        {row.rvol !== null ? `${row.rvol.toFixed(2)}x` : 'Pending'}
                      </td>
                      <td className={`py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums ${sort === 'delivPer' ? 'bg-blue-50/30 font-semibold text-blue-900' : 'text-slate-900'}`}>
                        {row.delivPer !== null ? `${row.delivPer.toFixed(2)}%` : '—'}
                      </td>
                      <td
                        className={`py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums ${
                          (row.delivQtyRatio ?? 0) >= 1.5
                            ? 'text-emerald-700 font-semibold'
                            : 'text-slate-700'
                        }`}
                      >
                        {row.delivQtyRatio !== null ? `${row.delivQtyRatio.toFixed(2)}x` : '—'}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums text-slate-700">
                        {row.rsi14 !== null ? row.rsi14.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums text-slate-700">
                        {row.atrPct !== null ? `${row.atrPct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          {row.aboveEma44 == null ? (
                            <span className="text-slate-400">—</span>
                          ) : row.aboveEma44 ? (
                            <span className="text-emerald-700 font-medium">Above EMA44</span>
                          ) : (
                            <span className="text-rose-700">At/below EMA44</span>
                          )}
                        </div>

                        {/* Distinct Price-vs-EMA Event Tags (Breakout 1A/1B & Retest Bounce 2A/2B) */}
                        {(row.priceCrossEma21 || row.ema21RetestBounce || row.priceCrossEma44 || row.ema44RetestBounce) && (
                          <div className="flex flex-col gap-0.5 mt-0.5">
                            {row.priceCrossEma21 && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-800 border border-blue-200"
                                title="Event 1A: Price crossed strictly above 21 EMA in latest session"
                              >
                                ⚡ Price &gt; 21 EMA
                              </span>
                            )}
                            {row.ema21RetestBounce && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-300"
                                title={`Event 2A: 21 EMA Retest Bounce (${row.ema21BreakoutDaysAgo ?? 0}d after breakout)`}
                              >
                                🎯 21 EMA Retest
                              </span>
                            )}
                            {row.priceCrossEma44 && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200"
                                title="Event 1B: Price crossed strictly above 44 EMA in latest session"
                              >
                                ⚡ Price &gt; 44 EMA
                              </span>
                            )}
                            {row.ema44RetestBounce && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-teal-800 border border-teal-300"
                                title={`Event 2B: 44 EMA Retest Bounce (${row.ema44BreakoutDaysAgo ?? 0}d after breakout)`}
                              >
                                🎯 44 EMA Retest
                              </span>
                            )}
                          </div>
                        )}

                        {/* Separate EMA-to-EMA Indicator Line Relationship */}
                        {row.ema21Cross44Bullish ? (
                          <div
                            title={`Bullish EMA 21 crossed above EMA 44 (${row.ema21Cross44DaysAgo ?? 0}d ago)`}
                            className="text-[10px] font-semibold text-emerald-700 mt-0.5"
                          >
                            21×44 Cross ({row.ema21Cross44DaysAgo ?? 0}d)
                          </div>
                        ) : row.ema21AboveEma44 === true ? (
                          <div className="text-[10px] text-emerald-600 mt-0.5">21 &gt; 44 Bullish</div>
                        ) : row.ema21AboveEma44 === false ? (
                          <div className="text-[10px] text-slate-400 mt-0.5">21 &lt; 44</div>
                        ) : null}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.avgTurnover20DCr !== null
                          ? `₹${row.avgTurnover20DCr.toFixed(1)}Cr`
                          : '—'}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 whitespace-nowrap">
                        {(() => {
                          const isTopFilter =
                            uTurn === 'TOP_CONFIRMED_OR_TRIGGER' ||
                            uTurn === 'CONFIRMED_TOP' ||
                            uTurn === 'ACTIVE_TOP_TRIGGER' ||
                            uTurn === 'TOP_ZONE_WATCH' ||
                            uTurn === 'TOP_BREAKOUT' ||
                            uTurn === 'BELOW_TOP_ZONE';
                          const showTopPrimary =
                            isTopFilter ||
                            (row.topTurnStatus &&
                              (row.topTurnStatus === 'CONFIRMED_TOP' ||
                                row.topTurnStatus === 'ACTIVE_TOP_TRIGGER' ||
                                row.topTurnStatus === 'TOP_ZONE_WATCH') &&
                              row.uTurnStatus !== 'CONFIRMED_SUPPORT' &&
                              row.uTurnStatus !== 'ACTIVE_TRIGGER');

                          if (showTopPrimary && row.topTurnStatus) {
                            const topInfo = formatTopTurnStatusLabel(row.topTurnStatus);
                            return (
                              <div title={topInfo.description}>
                                <div
                                  className={
                                    row.topTurnStatus === 'CONFIRMED_TOP'
                                      ? 'text-rose-700 font-semibold'
                                      : row.topTurnStatus === 'ACTIVE_TOP_TRIGGER'
                                        ? 'text-amber-700 font-semibold'
                                        : row.topTurnStatus === 'TOP_ZONE_WATCH'
                                          ? 'text-amber-600 font-medium'
                                          : row.topTurnStatus === 'TOP_BREAKOUT'
                                            ? 'text-emerald-700 font-medium'
                                            : 'text-slate-400'
                                  }
                                >
                                  {topInfo.label}
                                </div>
                                {row.topTurnTarget !== null && (
                                  <div className="text-[10px] font-mono tabular-nums text-slate-400">
                                    ₹{row.topTurnTarget.toFixed(0)} (
                                    {row.topTurnDistPct !== null
                                      ? `${row.topTurnDistPct >= 0 ? '+' : ''}${row.topTurnDistPct.toFixed(1)}%`
                                      : '—'}
                                    )
                                  </div>
                                )}
                              </div>
                            );
                          }

                          if (row.uTurnStatus) {
                            const uInfo = formatUTurnStatusLabel(row.uTurnStatus);
                            return (
                              <div title={uInfo.description}>
                                <div
                                  className={
                                    row.uTurnStatus === 'CONFIRMED_SUPPORT'
                                      ? 'text-emerald-700 font-semibold'
                                      : row.uTurnStatus === 'ACTIVE_TRIGGER'
                                        ? 'text-blue-700 font-semibold'
                                        : row.uTurnStatus === 'SUPPORT_HOLD'
                                          ? 'text-teal-700 font-medium'
                                          : row.uTurnStatus === 'IN_ZONE'
                                            ? 'text-amber-700'
                                            : row.uTurnStatus === 'BROKEN_DOWN'
                                              ? 'text-rose-700'
                                              : 'text-slate-400'
                                  }
                                >
                                  {uInfo.label}
                                </div>
                                {row.uTurnTarget !== null && (
                                  <div className="text-[10px] font-mono tabular-nums text-slate-400">
                                    ₹{row.uTurnTarget.toFixed(0)} (
                                    {row.uTurnDistPct !== null
                                      ? `${row.uTurnDistPct >= 0 ? '+' : ''}${row.uTurnDistPct.toFixed(1)}%`
                                      : '—'}
                                    )
                                  </div>
                                )}
                              </div>
                            );
                          }

                          return <span className="text-slate-400">—</span>;
                        })()}
                      </td>
                      <td className="py-2 px-1.5 xl:px-2 whitespace-nowrap" title={fundCovInfo.description}>
                        <div>
                          <span
                            className={
                              row.fundamentalCoverage === 'COMPLETE'
                                ? 'text-emerald-700 font-medium'
                                : row.fundamentalCoverage === 'PARTIAL_DATA'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }
                          >
                            {fundCovInfo.shortLabel}
                          </span>
                          {row.fundamentalCoverage !== 'MISSING' && (
                            <span className="text-slate-500 font-mono tabular-nums ml-1">
                              ({row.fundamentalPassCount}/7)
                            </span>
                          )}
                        </div>
                        <div
                          className={`text-[10px] mt-0.5 ${
                            row.fundamentalVerified
                              ? 'text-emerald-700 font-semibold'
                              : 'text-amber-700'
                          }`}
                        >
                          {row.fundamentalVerified ? 'Verified 2Q' : 'Verify EPS/PE'}
                        </div>
                      </td>
                      <td className="py-2 px-2 xl:px-2.5 min-w-[160px] max-w-[220px]">
                        <div className="flex items-center gap-1.5 text-[10px] xl:text-[11px]">
                          <span
                            className={
                              row.fundamentalFreshness === 'LATEST'
                                ? 'text-emerald-700 font-semibold'
                                : row.fundamentalFreshness === 'OLD_3M'
                                  ? 'text-amber-700 font-semibold'
                                  : row.fundamentalFreshness === 'STALE'
                                    ? 'text-orange-700 font-semibold'
                                    : 'text-rose-700 font-semibold'
                            }
                          >
                            {freshInfo.label}
                          </span>
                          {row.fundamentalAgeDays !== null && (
                            <span className="text-slate-400 font-mono tabular-nums">
                              · {row.fundamentalAgeDays}d
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] xl:text-[11px] text-slate-600 line-clamp-2" title={row.fundamentalRemark}>
                          {row.fundamentalRemark}
                        </div>
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          </div>
          </>
        )}

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          <span className="font-mono">
            {countAvailable ? `Showing ${total === 0 ? 0 : offset + 1}–${Math.min(offset + limit, total)} of ${total.toLocaleString()}` : 'Count unavailable'}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setOffset((o) => Math.max(0, o - limit))}
              disabled={offset === 0}
              className="px-3 py-1 border border-slate-200 rounded bg-white hover:bg-slate-50 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              onClick={() => setOffset((o) => o + limit)}
              disabled={offset + limit >= total}
              className="px-3 py-1 border border-slate-200 rounded bg-white hover:bg-slate-50 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      <T1T2DailyReportModal
        open={t1T2ReportOpen}
        onClose={() => setT1T2ReportOpen(false)}
        onSelectSymbol={onSelectSymbol}
      />
    </div>
  );
};
