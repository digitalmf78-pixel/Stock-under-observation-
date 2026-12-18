import React, { useCallback, useEffect, useState } from 'react';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  ExternalLink,
  Flame,
  Layers,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Volume2,
  VolumeX,
  Wallet,
  XCircle,
} from 'lucide-react';
import { isChimeMuted, setChimeMuted, testEntryTriggerChime } from '../utils/audioChime';
import {
  addTrackedFromLiveSignal,
  loadTrackedPullbackItems,
  removeTrackedPullbackItem,
  syncCandidatesFromSwingRadar,
  syncTrackedItemsFromLiveSignals,
  updatePullbackItemStage,
  type PullbackLifecycleStage,
  type TrackedPullbackItem,
} from '../utils/pullbackLifecycleStore';
import type { ChartTradePlanOverride } from '../utils/bhavcopyChartData';
import type {
  LiveEmaCandleSignal,
  LiveEmaScannerResponse,
  LiveSectorFilterMode,
  SwingRadarItem,
  SwingRadarSummary,
} from '../types/trading';

interface PullbackLifecycleTrackerPanelProps {
  radarItems?: SwingRadarItem[];
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride | null) => void;
  onSendToRisk: (symbol: string, entryPrice: number, stopLoss: number, targetPrice?: number | null) => void;
}

export const PullbackLifecycleTrackerPanel: React.FC<PullbackLifecycleTrackerPanelProps> = ({
  radarItems,
  onSelectSymbol,
  onSendToRisk,
}) => {
  const [activeTab, setActiveTab] = useState<'LIVE_SCANNER' | 'PERSISTENT_TRACKER'>('LIVE_SCANNER');
  const [items, setItems] = useState<TrackedPullbackItem[]>(loadTrackedPullbackItems);
  const [stageFilter, setStageFilter] = useState<'ALL' | PullbackLifecycleStage>('ALL');
  const [observationTab, setObservationTab] = useState<'ALL_21D' | 'WAITING_ENTRY' | 'TRIGGERED_PL'>('ALL_21D');
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [chimeMuted, setChimeMutedState] = useState(isChimeMuted);

  // Live Intraday Candle Scanner state
  const [liveScannerData, setLiveScannerData] = useState<LiveEmaScannerResponse | null>(null);
  const [liveScanning, setLiveScanning] = useState(false);
  const [liveWarmingUp, setLiveWarmingUp] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveFilter, setLiveFilter] = useState<
    'ALL' | 'RETEST_21' | 'RETEST_44' | 'CROSS_21' | 'CROSS_44' | 'PULLBACK_ZONE'
  >('ALL');
  const [onlyTrapFree, setOnlyTrapFree] = useState(false);
  const [sectorMode, setSectorMode] = useState<LiveSectorFilterMode>('BULLISH_ONLY');
  const [selectedSector, setSelectedSector] = useState<string | null>(null);
  const [showTrapGuide, setShowTrapGuide] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [justAddedSymbols, setJustAddedSymbols] = useState<Set<string>>(new Set());

  // Load persistent tracked items from Swing Radar on mount
  useEffect(() => {
    let isMounted = true;
    void (async () => {
      if (Array.isArray(radarItems) && radarItems.length > 0) {
        const synced = syncCandidatesFromSwingRadar(radarItems);
        if (isMounted) setItems(synced);
        return;
      }
      setSyncing(true);
      setSyncError(null);
      try {
        const res = await fetch('/api/swing-radar?limit=60');
        const data = await parseJsonResponseSafe<SwingRadarSummary>(res);
        if (isMounted && Array.isArray(data?.items) && data.items.length > 0) {
          const synced = syncCandidatesFromSwingRadar(data.items, data.refDateIso);
          setItems(synced);
        }
      } catch (err) {
        if (isMounted) {
          setSyncError((err as Error).message || 'Failed to sync Swing Radar candidates.');
        }
      } finally {
        if (isMounted) setSyncing(false);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [radarItems]);

  // Fetch Live Intraday Candle EMA Signals
  const fetchLiveSignals = useCallback(async (forceRefresh = false) => {
    setLiveScanning(true);
    setLiveError(null);
    try {
      const currentTracked = loadTrackedPullbackItems().map((i) => i.symbol);
      const trackedParam = currentTracked.length > 0 ? `&tracked=${encodeURIComponent(currentTracked.join(','))}` : '';
      const sectorModeParam = `&sectorMode=${encodeURIComponent(sectorMode)}`;
      const sectorParam = selectedSector ? `&sector=${encodeURIComponent(selectedSector)}` : '';
      const baseUrl = `/api/swing-radar/live-ema-tracker?_t=${Date.now()}${sectorModeParam}${sectorParam}${trackedParam}`;
      const { url, useAdminAuth } = buildAdminRefreshRequest(baseUrl, forceRefresh);
      const fetcher = useAdminAuth ? authFetch : fetch;
      const res = await fetcher(url);
      const data = await parseJsonResponseSafe<LiveEmaScannerResponse>(res);
      if (data && Array.isArray(data.signals)) {
        setLiveScannerData(data);
        setLiveWarmingUp(false);
        const autoProgressed = syncTrackedItemsFromLiveSignals(data.signals, data.refDateIso);
        setItems(autoProgressed);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/warming up|HTTP 503/i.test(msg)) {
        setLiveWarmingUp(true);
      } else {
        setLiveWarmingUp(false);
        setLiveError(msg || 'Failed to scan live intraday candles.');
      }
    } finally {
      setLiveScanning(false);
    }
  }, [sectorMode, selectedSector]);

  // Initial live scan & auto-polling (fast retry every 3.5s while warming up)
  useEffect(() => {
    void fetchLiveSignals(false);
  }, [fetchLiveSignals]);

  useEffect(() => {
    if (!liveWarmingUp) return;
    const timer = setTimeout(() => {
      void fetchLiveSignals(false);
    }, 3500);
    return () => clearTimeout(timer);
  }, [liveWarmingUp, fetchLiveSignals]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      void fetchLiveSignals(false);
    }, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchLiveSignals]);

  const handleRefreshList = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const { url, useAdminAuth } = buildAdminRefreshRequest('/api/swing-radar?limit=60', true);
      const fetcher = useAdminAuth ? authFetch : fetch;
      const res = await fetcher(url);
      const data = await parseJsonResponseSafe<SwingRadarSummary>(res);
      if (Array.isArray(data?.items) && data.items.length > 0) {
        const synced = syncCandidatesFromSwingRadar(data.items, data.refDateIso);
        setItems(synced);
        return;
      }
    } catch (err) {
      setSyncError((err as Error).message || 'Failed to refresh Swing Radar list.');
    } finally {
      setSyncing(false);
    }
    setItems(loadTrackedPullbackItems());
  };

  const handleToggleChimeMute = () => {
    const nextMuted = !chimeMuted;
    setChimeMuted(nextMuted);
    setChimeMutedState(nextMuted);
  };

  const handleRemove = (symbol: string) => {
    const next = removeTrackedPullbackItem(symbol);
    setItems(next);
  };

  const handleStageChange = (symbol: string, newStage: PullbackLifecycleStage, price: number) => {
    const next = updatePullbackItemStage(symbol, newStage, price);
    setItems(next);
  };

  const handleAddLiveSignalToTracker = (signal: LiveEmaCandleSignal) => {
    const next = addTrackedFromLiveSignal(signal);
    setItems(next);
    setJustAddedSymbols((prev) => new Set(prev).add(signal.symbol.toUpperCase()));
    setTimeout(() => {
      setJustAddedSymbols((prev) => {
        const copy = new Set(prev);
        copy.delete(signal.symbol.toUpperCase());
        return copy;
      });
    }, 3000);
  };

  const filteredItems = items.filter((i) => {
    if (stageFilter !== 'ALL' && i.stage !== stageFilter) return false;
    if (observationTab === 'WAITING_ENTRY') {
      return (i.observationState ?? 'OBSERVING') === 'OBSERVING' || i.initialActionLabel === 'WAIT_PULLBACK' || i.initialActionLabel === 'DO_NOT_CHASE';
    }
    if (observationTab === 'TRIGGERED_PL') {
      return i.observationState === 'ENTRY_TRIGGERED';
    }
    return true;
  });

  // Filter Live Signals
  const liveSignals = liveScannerData?.signals ?? [];
  // A single candle can meet several EMA conditions. Keep the engine's
  // primary label (and its volume assessment) separate from the filter match.
  const matchLabels = {
    ALL: '',
    RETEST_21: '🎯 Live 21 EMA Retest Bounce',
    RETEST_44: '🎯 Live 44 EMA Retest Bounce',
    CROSS_21: '⚡ Live 21 EMA Cross Above',
    CROSS_44: '⚡ Live 44 EMA Cross Above',
    PULLBACK_ZONE: '🛡️ In Pullback Zone',
  } as const;
  const filterLabel = matchLabels[liveFilter];

  const filteredLiveSignals = liveSignals.filter((s) => {
    if (onlyTrapFree && s.antiTrapVerdict !== 'VERIFIED_SAFE') return false;
    if (liveFilter === 'ALL') return true;
    if (liveFilter === 'RETEST_21') return s.liveEma21RetestBounce;
    if (liveFilter === 'RETEST_44') return s.liveEma44RetestBounce;
    if (liveFilter === 'CROSS_21') return s.livePriceCrossEma21;
    if (liveFilter === 'CROSS_44') return s.livePriceCrossEma44;
    if (liveFilter === 'PULLBACK_ZONE') return s.isInPullbackZone;
    return true;
  });

  const countRetest21 = liveSignals.filter((s) => s.liveEma21RetestBounce).length;
  const countRetest44 = liveSignals.filter((s) => s.liveEma44RetestBounce).length;
  const countCross21 = liveSignals.filter((s) => s.livePriceCrossEma21).length;
  const countCross44 = liveSignals.filter((s) => s.livePriceCrossEma44).length;
  const countPullbackZone = liveSignals.filter((s) => s.isInPullbackZone).length;
  const countVerifiedSafe = liveSignals.filter((s) => s.antiTrapVerdict === 'VERIFIED_SAFE').length;
  const countTrapRisk = liveSignals.filter((s) => s.antiTrapVerdict === 'HIGH_TRAP_RISK').length;

  const getStageBadge = (stage: PullbackLifecycleStage) => {
    switch (stage) {
      case 'DISCOVERED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
            <Clock className="w-3 h-3" />
            <span>1. Discovered (Crossed EMA)</span>
          </span>
        );
      case 'PULLBACK_RETEST':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md bg-amber-50 text-amber-800 border border-amber-200 whitespace-nowrap">
            <RefreshCw className="w-3 h-3" />
            <span>2. Pullback / Retesting EMA</span>
          </span>
        );
      case 'TRIGGERED_BUY':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap">
            <CheckCircle2 className="w-3 h-3" />
            <span>3. Retest Triggered (Buy Zone)</span>
          </span>
        );
      case 'EXPIRED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">
            <span>Expired / Slipped</span>
          </span>
        );
    }
  };

  const getCandlePatternBadge = (pattern: string) => {
    switch (pattern) {
      case 'BULLISH_WICK_HAMMER':
        return (
          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
            🔨 Bullish Hammer / Support Wick
          </span>
        );
      case 'STRONG_EXPANSION':
        return (
          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-blue-100 text-blue-800 border border-blue-300">
            🚀 Bullish Candle Expansion
          </span>
        );
      case 'DOJI_INDECISION':
        return (
          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-amber-100 text-amber-800 border border-amber-300">
            ⚖️ Doji Support Indecision
          </span>
        );
      case 'BEARISH_REJECTION':
        return (
          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-rose-100 text-rose-800 border border-rose-300">
            ⚠️ Wick Rejection
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-700">
            Candle Active
          </span>
        );
    }
  };

  const isMarketOpen = Boolean(liveScannerData?.marketSession?.isOpen);

  const buildLiveChartPlanOverride = (signal: LiveEmaCandleSignal): ChartTradePlanOverride => {
    const buyZoneLow = Number(Math.min(signal.suggestedEntry, signal.ema21).toFixed(2));
    const buyZoneHigh = Number(signal.suggestedEntry.toFixed(2));
    const maxChaseCap = Number((signal.ema21 * 1.045).toFixed(2));
    return {
      symbol: signal.symbol,
      sourceLabel: `${signal.liveSignalLabel} (SL ₹${signal.suggestedStopLoss.toFixed(1)})`,
      levels: {
        buyZoneLow,
        buyZoneHigh,
        maxChaseCap,
        stopLoss: signal.suggestedStopLoss,
        target1: signal.suggestedTarget1,
        target1RewardRisk: 2.0,
        target2: signal.suggestedTarget2,
        target2RewardRisk: 3.5,
        sourceLabel: signal.liveSignalLabel,
      },
    };
  };

  const buildTrackedChartPlanOverride = (item: TrackedPullbackItem): ChartTradePlanOverride => {
    const matchedLive = liveScannerData?.signals?.find(
      (s) => s.symbol.toUpperCase() === item.symbol.toUpperCase()
    );
    if (matchedLive) {
      return buildLiveChartPlanOverride(matchedLive);
    }
    const entry = item.lastClosePrice;
    const emaBase = item.ema21AtDiscovery ?? entry;
    const stopLoss = Number((Math.min(entry, emaBase) * 0.985).toFixed(2));
    const risk = Math.max(0.05, entry - stopLoss);
    const target1 = Number((entry + risk * 2.0).toFixed(2));
    const target2 = Number((entry + risk * 3.5).toFixed(2));
    return {
      symbol: item.symbol,
      sourceLabel: `${item.setupType} (${item.stage})`,
      levels: {
        buyZoneLow: Number(Math.min(entry, emaBase).toFixed(2)),
        buyZoneHigh: Number(entry.toFixed(2)),
        maxChaseCap: Number((emaBase * 1.045).toFixed(2)),
        stopLoss,
        target1,
        target1RewardRisk: 2.0,
        target2,
        target2RewardRisk: 3.5,
        sourceLabel: item.setupType,
      },
    };
  };

  const getRrgBadge = (quadrant: LiveEmaCandleSignal['sectorRrgQuadrant'], rankDelta: number | null) => {
    if (!quadrant) return null;
    const deltaLabel =
      typeof rankDelta === 'number' && rankDelta !== 0
        ? ` (${rankDelta > 0 ? `+${rankDelta}` : rankDelta})`
        : '';
    const styles =
      quadrant === 'LEADING'
        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
        : quadrant === 'IMPROVING'
          ? 'bg-sky-50 text-sky-800 border-sky-200'
          : quadrant === 'WEAKENING'
            ? 'bg-amber-50 text-amber-800 border-amber-200'
            : 'bg-rose-50 text-rose-800 border-rose-200';
    return (
      <span className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${styles}`}>
        RRG: {quadrant}
        {deltaLabel}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Primary Top View Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-white border border-slate-200 rounded-lg shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700">
              <Compass className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span>Pullback &amp; Retest Engine</span>
                <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                  Zero-Junk Policy Verified
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tracks strictly verified My Swing Radar stocks (&gt; ₹5 Cr liquidity, Strong Fundamentals, Positive OCF, Low Debt) during live candle EMA 21 / 44 cross and retest.
              </p>
            </div>
          </div>
        </div>

        {/* Audio Chime Controls + Tab Buttons */}
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleChimeMute}
              title={chimeMuted ? 'Enable entry trigger audio chime' : 'Mute entry trigger audio chime'}
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold border transition-colors whitespace-nowrap ${
                chimeMuted
                  ? 'bg-slate-100 text-slate-600 border-slate-300 hover:bg-slate-200'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              {chimeMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{chimeMuted ? 'Muted' : 'Sound On'}</span>
            </button>
            <button
              type="button"
              onClick={testEntryTriggerChime}
              title="Unlock browser audio and test the entry trigger chime"
              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-semibold border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Volume2 className="w-3.5 h-3.5 text-indigo-600" />
              <span>Test Chime</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg border border-slate-200 max-w-full">
            <button
              type="button"
              onClick={() => setActiveTab('LIVE_SCANNER')}
              className={`min-h-[34px] flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all whitespace-nowrap ${
                activeTab === 'LIVE_SCANNER'
                  ? 'bg-white text-emerald-700 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Radio className={`w-3.5 h-3.5 ${isMarketOpen ? 'text-rose-500 animate-pulse' : 'text-slate-400'}`} />
              <span>Live Intraday Candle Scanner</span>
              {liveSignals.length > 0 && (
                <span className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-emerald-50 text-emerald-800 font-mono font-bold">
                  {liveSignals.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('PERSISTENT_TRACKER')}
              className={`min-h-[34px] flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all whitespace-nowrap ${
                activeTab === 'PERSISTENT_TRACKER'
                  ? 'bg-white text-emerald-700 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              <span>Retest Lifecycle Tracker</span>
              <span className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-slate-200 text-slate-700 font-mono font-bold">
                {items.length}
              </span>
            </button>
          </div>
        </div>
      </div>

      {syncError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{syncError}</span>
        </div>
      )}

      {/* VIEW 1: LIVE INTRADAY CANDLE SCANNER */}
      {activeTab === 'LIVE_SCANNER' && (
        <div className="space-y-4">
          {/* Live Market Bar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white rounded-lg shadow-sm">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    isMarketOpen ? 'bg-emerald-400 animate-ping' : 'bg-amber-400'
                  }`}
                />
                <span className="font-semibold tracking-wide uppercase">
                  {isMarketOpen ? 'Live Market Active (09:15 - 15:30 IST)' : 'Market Closed / Last Live Candle'}
                </span>
              </div>
              <span className="text-slate-400">|</span>
              <div className="text-slate-300 font-mono">
                IST: <span className="text-white font-bold">{liveScannerData?.marketSession?.timeIst || '--:--'}</span>
              </div>
              <span className="text-slate-400">|</span>
              <div className="text-slate-300">
                Universe Evaluated: <span className="text-emerald-400 font-mono font-bold">{liveScannerData?.totalCandidatesEvaluated ?? 0}</span> Strong Stocks
              </div>
              <span className="text-slate-400">|</span>
              <div className="text-slate-300">
                Active Live Signals: <span className="text-amber-400 font-mono font-bold">{liveSignals.length}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                  className="rounded border-slate-600 text-emerald-500 focus:ring-emerald-400 w-3.5 h-3.5"
                />
                <span>Auto-refresh (30s)</span>
              </label>
              <button
                type="button"
                onClick={() => fetchLiveSignals(true)}
                disabled={liveScanning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-md shadow-sm transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${liveScanning ? 'animate-spin' : ''}`} />
                <span>{liveScanning ? 'Scanning Live...' : 'Scan Live Candle Now'}</span>
              </button>
            </div>
          </div>

          {/* First 30-Min Opening Noise Guard Banner (09:15 - 09:45 IST) */}
          {liveScannerData?.isOpeningNoiseWindow && (
            <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-xs text-amber-950 flex items-center gap-2.5 shadow-sm">
              <Clock className="w-4 h-4 text-amber-700 shrink-0" />
              <div>
                <span className="font-bold">First 30-Min Opening Noise Guard (09:15–09:45 IST): </span>
                <span>
                  {liveScannerData.openingNoiseWarning ||
                    'Morning opening volatility active — VERIFIED_SAFE triggers pause until 09:45 IST candle stability.'}
                </span>
              </div>
            </div>
          )}

          {/* Current Leading / Bullish Sector Filter Bar */}
          <div className="p-3 bg-white border border-slate-200 rounded-lg space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5 mr-1">
                  <Flame className="w-3.5 h-3.5 text-amber-600" />
                  <span>Current Sector Tailwind:</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSectorMode('BULLISH_ONLY');
                    setSelectedSector(null);
                  }}
                  className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                    sectorMode === 'BULLISH_ONLY' && !selectedSector
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  <span>Bullish Sectors (Leading + Improving)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSectorMode('LEADING_ONLY');
                    setSelectedSector(null);
                  }}
                  className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                    sectorMode === 'LEADING_ONLY' && !selectedSector
                      ? 'bg-indigo-700 text-white border-indigo-700'
                      : 'bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100'
                  }`}
                >
                  <span>Top Leading Only</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSectorMode('ALL');
                    setSelectedSector(null);
                  }}
                  className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                    sectorMode === 'ALL' && !selectedSector
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                  }`}
                >
                  <span>All Sectors</span>
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                {selectedSector
                  ? `Showing top 30 Zero-Junk setups in ${selectedSector}`
                  : sectorMode === 'LEADING_ONLY'
                    ? 'Scanning top 30 setups exclusively from Leading sectors'
                    : sectorMode === 'BULLISH_ONLY'
                      ? 'Scanning top 30 setups from Leading & Improving sectors'
                      : 'Scanning top 30 setups across all sectors (Leading ranked first)'}
              </span>
            </div>

            {/* Individual Current Hot Bullish Sector Chips */}
            {Array.isArray(liveScannerData?.bullishSectors) && liveScannerData.bullishSectors.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
                <span className="text-[11px] font-semibold text-slate-500 mr-1">Hot Sectors Right Now:</span>
                {liveScannerData.bullishSectors.slice(0, 12).map((sec) => {
                  const isActive = selectedSector?.toUpperCase() === sec.sector.toUpperCase();
                  const isLead = sec.rrgQuadrant === 'LEADING' || sec.regime === 'LEADING';
                  return (
                    <button
                      key={sec.sector}
                      type="button"
                      onClick={() => setSelectedSector(isActive ? null : sec.sector)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-slate-900 text-white border-slate-900'
                          : isLead
                            ? 'bg-emerald-50/80 text-emerald-900 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-sky-50/80 text-sky-900 border-sky-200 hover:bg-sky-100'
                      }`}
                      title={`Score ${sec.rotationScore}/100 · Breadth ${sec.breadthPct}% · Avg Change ${sec.avgChangePct >= 0 ? '+' : ''}${sec.avgChangePct}%`}
                    >
                      <span className="font-semibold">{sec.sector}</span>
                      <span
                        className={`text-[9px] px-1 py-0.2 rounded font-mono font-bold ${
                          isActive
                            ? 'bg-white/20 text-white'
                            : isLead
                              ? 'bg-emerald-200/80 text-emerald-950'
                              : 'bg-sky-200/80 text-sky-950'
                        }`}
                      >
                        {sec.rrgQuadrant || sec.regime} · {sec.rotationScore}
                      </span>
                      <span className={`text-[10px] font-mono ${isActive ? 'text-slate-300' : 'text-slate-500'}`}>
                        ({sec.candidateCount})
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Signal Filter Controls */}
          <div className="flex flex-wrap items-center gap-2 p-3 bg-white border border-slate-200 rounded-lg">
            <span className="text-xs font-semibold text-slate-600 mr-1">Signal Filter:</span>
            <button
              type="button"
              onClick={() => setLiveFilter('ALL')}
              className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'ALL'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              All Signals ({liveSignals.length})
            </button>
            <button
              type="button"
              onClick={() => setLiveFilter('RETEST_21')}
              className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'RETEST_21'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <span>{matchLabels.RETEST_21}</span>
              <span className="font-mono font-bold">({countRetest21})</span>
            </button>
            <button
              type="button"
              onClick={() => setLiveFilter('RETEST_44')}
              className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'RETEST_44'
                  ? 'bg-teal-700 text-white'
                  : 'bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100'
              }`}
            >
              <span>{matchLabels.RETEST_44}</span>
              <span className="font-mono font-bold">({countRetest44})</span>
            </button>
            <button
              type="button"
              onClick={() => setLiveFilter('CROSS_21')}
              className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'CROSS_21'
                  ? 'bg-blue-700 text-white'
                  : 'bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100'
              }`}
            >
              <span>{matchLabels.CROSS_21}</span>
              <span className="font-mono font-bold">({countCross21})</span>
            </button>
            <button
              type="button"
              onClick={() => setLiveFilter('CROSS_44')}
              className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'CROSS_44'
                  ? 'bg-indigo-700 text-white'
                  : 'bg-indigo-50 text-indigo-800 border border-indigo-200 hover:bg-indigo-100'
              }`}
            >
              <span>{matchLabels.CROSS_44}</span>
              <span className="font-mono font-bold">({countCross44})</span>
            </button>
            <button
              type="button"
              onClick={() => setLiveFilter('PULLBACK_ZONE')}
              className={`min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                liveFilter === 'PULLBACK_ZONE'
                  ? 'bg-amber-700 text-white'
                  : 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'
              }`}
            >
              <span>{matchLabels.PULLBACK_ZONE}</span>
              <span className="font-mono font-bold">({countPullbackZone})</span>
            </button>

            <div className="sm:ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setOnlyTrapFree((prev) => !prev)}
                className={`min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                  onlyTrapFree
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Trap-Free Verified Only ({countVerifiedSafe})</span>
              </button>
              <button
                type="button"
                onClick={() => setShowTrapGuide((prev) => !prev)}
                className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200 whitespace-nowrap"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-indigo-600" />
                <span>{showTrapGuide ? 'Hide Trap Rules' : '6 Anti-Trap Rules'}</span>
              </button>
            </div>
          </div>

          {/* Anti-Trap Methodology Guide Banner */}
          {showTrapGuide && (
            <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-lg text-xs space-y-2">
              <div className="flex items-center justify-between">
                <div className="font-bold text-indigo-950 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>6-Layer Anti-Fake-Trap &amp; RVOL Retest Protection System</span>
                </div>
                {countTrapRisk > 0 && (
                  <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold text-[11px]">
                    {countTrapRisk} Fake Trap Risks Flagged
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-indigo-900">
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">1. Retest vs Breakout RVOL:</span> Crossovers need ≥1.2x RVOL (blocks &lt;0.85x dry fakeouts). Retests allow calm 0.7x–1.35x pullback OR ≥1.15x demand bounce, and block ≥1.4x red selling dumps.
                </div>
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">2. Candle CLV ≥ 50%:</span> Live Close Location Value must stay in the upper half of today&apos;s High-Low range — catches upper-wick bull traps immediately.
                </div>
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">3. Open &amp; EMA Support Hold:</span> Price must defend intraday Open (or show Bullish Hammer lower wick) and hold above EMA support (prevents gap-up fade).
                </div>
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">4. No Deep Slice-Through:</span> Day&apos;s low must not break &gt;3.5% below the retested EMA, and 21 EMA must align with 44 EMA trend structure.
                </div>
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">5. Institutional Delivery A/B:</span> Checks EOD NSE Delivery % (≥50% / Category A or B) &amp; Up/Down volume ratio to prove real accumulation.
                </div>
                <div className="p-2 bg-white rounded border border-indigo-100">
                  <span className="font-bold">6. Tight Stop-Loss No-Chase:</span> Ensures entry stays within +4.5% of 21 EMA with stop-loss risk ≤4% for low-SL pullback execution.
                </div>
              </div>
            </div>
          )}

          {/* Warming-Up or Error Status */}
          {liveWarmingUp && !liveScannerData && (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                <span>
                  NSE Bhavcopy &amp; Strong Fundamental Universe is warming up on server. Auto-retrying live scan...
                </span>
              </div>
            </div>
          )}

          {liveError && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600" />
                <span>{liveError}</span>
              </div>
              <button
                type="button"
                onClick={() => fetchLiveSignals(true)}
                className="px-2.5 py-1 bg-rose-600 text-white rounded font-medium hover:bg-rose-700"
              >
                Retry
              </button>
            </div>
          )}

          {/* Live Signals Grid */}
          {filteredLiveSignals.length === 0 ? (
            <div className="p-12 text-center bg-white border border-slate-200 rounded-lg shadow-sm space-y-3">
              <div className="w-12 h-12 mx-auto rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <ShieldCheck className="w-6 h-6 text-emerald-600" />
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {liveScanning || liveWarmingUp
                  ? 'Scanning live market candles across My Swing Radar universe...'
                  : 'No live candle triggers matching selected filter'}
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Only stocks that pass <span className="font-semibold text-emerald-700">My Swing Radar Strong Fundamental Gate</span> with positive cash flows and low debt are scanned. Click &ldquo;Scan Live Candle Now&rdquo; to fetch fresh ticks.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {filteredLiveSignals.map((signal) => {
                const showFilterMatch = filterLabel && filterLabel !== signal.liveSignalLabel;
                const quote = signal.liveQuote;
                const price = quote.livePrice ?? signal.eodClose;
                const change = quote.changePct ?? 0;
                const isGreen = change >= 0;
                const isTracked = items.some((i) => i.symbol.toUpperCase() === signal.symbol.toUpperCase());
                const isJustAdded = justAddedSymbols.has(signal.symbol.toUpperCase());

                const isTrapRisk = signal.antiTrapVerdict === 'HIGH_TRAP_RISK';
                const isVerifiedSafe = signal.antiTrapVerdict === 'VERIFIED_SAFE';
                const projRvol = signal.liveVolumePace?.projectedRvol ?? signal.eodRvol;

                return (
                  <div
                    key={signal.symbol}
                    className={`bg-white border rounded-xl p-4 shadow-sm transition-all space-y-3 ${
                      isTrapRisk
                        ? 'border-rose-300 bg-rose-50/10'
                        : isVerifiedSafe
                          ? 'border-emerald-300 hover:border-emerald-400'
                          : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(signal.symbol, buildLiveChartPlanOverride(signal))}
                          className="text-left group"
                        >
                          <div className="flex items-center gap-2">
                            <span className="text-base font-bold text-slate-900 group-hover:text-emerald-700 transition-colors">
                              {signal.symbol}
                            </span>
                            <span className="text-xs text-slate-500 font-normal">
                              {signal.companyName}
                            </span>
                            <ExternalLink className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-600" />
                          </div>
                        </button>
                        <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-700">
                          {signal.sector}
                        </span>
                        {getRrgBadge(signal.sectorRrgQuadrant, signal.sectorRankDelta)}
                        {signal.sectorRotationScore !== null && (
                          <span
                            className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${
                              signal.isBullishSector
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-slate-50 text-slate-600 border-slate-200'
                            }`}
                            title={
                              signal.sectorBreadthPct !== null
                                ? `Sector Breadth: ${signal.sectorBreadthPct}% · Avg Change: ${signal.sectorAvgChangePct ?? 0}%`
                                : undefined
                            }
                          >
                            {signal.isBullishSector ? '🔥 Bullish Sector' : 'Sector'} {signal.sectorRotationScore}/100
                          </span>
                        )}
                        <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                          🛡️ Fundamental Pass
                        </span>
                        {signal.isDebtFree && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-blue-50 text-blue-800 border border-blue-200">
                            Debt Free
                          </span>
                        )}
                        {signal.isDualEmaConfluence && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-violet-100 text-violet-900 border border-violet-300">
                            ⚡ Dual 21+44 EMA Confluence ({signal.emaConfluenceGapPct?.toFixed(1)}%)
                          </span>
                        )}
                        {signal.isEarningsTrapRisk ? (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-rose-100 text-rose-900 border border-rose-300">
                            ⚠️ Results {signal.upcomingResultDays === 0 ? 'TODAY' : `in ${signal.upcomingResultDays}d`} ({signal.upcomingResultDate})
                          </span>
                        ) : (
                          signal.upcomingResultDays !== null &&
                          signal.upcomingResultDays <= 15 && (
                            <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                              📅 Results in {signal.upcomingResultDays}d
                            </span>
                          )
                        )}
                        {getCandlePatternBadge(signal.candlePattern)}
                        <span
                          className={`px-2 py-0.5 text-[10px] font-bold rounded border ${
                            isVerifiedSafe
                              ? 'bg-emerald-600 text-white border-emerald-700'
                              : isTrapRisk
                                ? 'bg-rose-600 text-white border-rose-700'
                                : 'bg-amber-100 text-amber-900 border-amber-300'
                          }`}
                        >
                          {isVerifiedSafe
                            ? `🛡️ Trap-Free Safe (${signal.antiTrapScore}/${signal.antiTrapMaxScore})`
                            : isTrapRisk
                              ? `⚠️ Fake Trap Risk (${signal.antiTrapScore}/${signal.antiTrapMaxScore})`
                              : `⏳ Wait Confirm (${signal.antiTrapScore}/${signal.antiTrapMaxScore})`}
                        </span>
                      </div>

                      {/* Live Price & Change Badge */}
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <div className="text-base font-bold font-mono text-slate-900">
                            ₹{price.toFixed(2)}
                          </div>
                          <div
                            className={`text-xs font-mono font-semibold flex items-center justify-end gap-0.5 ${
                              isGreen ? 'text-emerald-600' : 'text-rose-600'
                            }`}
                          >
                            <span>{isGreen ? '+' : ''}{change.toFixed(2)}%</span>
                            {quote.isLive && (
                              <span className="ml-1 w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            )}
                          </div>
                        </div>

                        {/* Add to Retest Tracker Button */}
                        <button
                          type="button"
                          onClick={() => handleAddLiveSignalToTracker(signal)}
                          disabled={isTracked || isJustAdded}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold shadow-sm transition-all ${
                            isTracked || isJustAdded
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-300'
                              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          }`}
                        >
                          {isTracked || isJustAdded ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Tracked</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>+ Track Retest</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Live Candle OHLC, RVOL & EMA Levels Bar */}
                    <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 p-3 bg-slate-50 rounded-lg text-xs font-mono tabular-nums border border-slate-100">
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Live Open / High</div>
                        <div className="font-semibold text-slate-800">
                          ₹{quote.dayOpen?.toFixed(1) ?? '--'} / ₹{quote.dayHigh?.toFixed(1) ?? '--'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Live Low (Anchor)</div>
                        <div className="font-semibold text-slate-800">
                          ₹{quote.dayLow?.toFixed(1) ?? '--'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">21 EMA Level</div>
                        <div className="font-semibold text-slate-800">
                          ₹{signal.ema21.toFixed(1)}
                          <span className={`ml-1 text-[10px] ${typeof signal.distFromEma21Pct === 'number' && signal.distFromEma21Pct >= -1.5 && signal.distFromEma21Pct <= 2.5 ? 'text-emerald-700 font-bold' : 'text-slate-500'}`}>
                            ({signal.distFromEma21Pct !== null ? `${signal.distFromEma21Pct >= 0 ? '+' : ''}${signal.distFromEma21Pct.toFixed(1)}%` : '--'})
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">44 EMA Level</div>
                        <div className="font-semibold text-slate-800">
                          {signal.ema44 ? `₹${signal.ema44.toFixed(1)}` : 'N/A'}
                          {signal.distFromEma44Pct !== null && (
                            <span className="ml-1 text-[10px] text-slate-500">
                              ({signal.distFromEma44Pct >= 0 ? '+' : ''}{signal.distFromEma44Pct.toFixed(1)}%)
                            </span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Live Proj. RVOL / CLV</div>
                        <div className="font-semibold text-slate-800">
                          <span
                            className={
                              signal.rvolConfirmationStatus === 'LOW_VOL_TRAP' ||
                              signal.rvolConfirmationStatus === 'DISTRIBUTION_TRAP'
                                ? 'text-rose-700 font-bold'
                                : signal.rvolConfirmationStatus === 'CONFIRMED_DEMAND' ||
                                    signal.rvolConfirmationStatus === 'CONTROLLED_RETEST'
                                  ? 'text-emerald-700 font-bold'
                                  : 'text-amber-700'
                            }
                          >
                            {projRvol !== null ? `${projRvol}x` : 'N/A'}
                          </span>
                          {' / '}
                          <span
                            className={
                              signal.liveClv !== null && signal.liveClv >= 0.55
                                ? 'text-emerald-700 font-bold'
                                : signal.liveClv !== null && signal.liveClv < 0.45
                                  ? 'text-rose-700 font-bold'
                                  : 'text-slate-700'
                            }
                          >
                            {signal.liveClv !== null ? `${Math.round(signal.liveClv * 100)}%` : '--'}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">EOD Deliv / Quote</div>
                        <div className="font-semibold text-slate-800 truncate" title={quote.marketTimeIst || 'EOD Baseline'}>
                          {signal.delivPer !== null ? `${signal.delivPer.toFixed(0)}%` : '--'}
                          {quote.marketTimeIst ? ` · ${quote.marketTimeIst.slice(11, 16)}` : ''}
                        </div>
                      </div>
                    </div>

                    {/* Trigger & RVOL Confirmation Banner */}
                    <div
                      className={`p-2.5 rounded-lg border text-xs flex flex-col gap-1.5 ${
                        isTrapRisk
                          ? 'bg-rose-50 border-rose-200'
                          : 'bg-emerald-50/70 border-emerald-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {showFilterMatch && (
                            <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-900">
                              Filter match · {filterLabel}
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded font-bold text-[11px] text-white ${
                              isTrapRisk ? 'bg-rose-600' : 'bg-emerald-600'
                            }`}
                          >
                            {showFilterMatch ? 'Primary signal · ' : ''}{signal.liveSignalLabel}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded font-semibold text-[11px] border ${
                              signal.rvolConfirmationStatus === 'CONFIRMED_DEMAND' ||
                              signal.rvolConfirmationStatus === 'CONTROLLED_RETEST'
                                ? 'bg-white text-emerald-800 border-emerald-300'
                                : signal.rvolConfirmationStatus === 'LOW_VOL_TRAP' ||
                                    signal.rvolConfirmationStatus === 'DISTRIBUTION_TRAP'
                                  ? 'bg-rose-100 text-rose-900 border-rose-300'
                                  : 'bg-amber-50 text-amber-900 border-amber-300'
                            }`}
                          >
                            {signal.rvolConfirmationLabel}
                          </span>
                        </div>
                        <span className="text-[11px] font-medium text-slate-600">
                          {signal.liveVolumePace?.note}
                        </span>
                      </div>
                      <div className={isTrapRisk ? 'text-rose-900 font-medium' : 'text-emerald-900 font-medium'}>
                        {signal.liveSignalDescription}
                      </div>
                      {signal.trapWarnings?.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {signal.trapWarnings.map((warn, wIdx) => (
                            <span
                              key={wIdx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-300 text-[10px] font-semibold"
                            >
                              <ShieldAlert className="w-3 h-3" />
                              <span>{warn}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 6-Point Anti-Fake-Trap Checklist */}
                    {Array.isArray(signal.antiTrapChecks) && signal.antiTrapChecks.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 p-2.5 bg-slate-50/80 rounded-lg border border-slate-200/80">
                        {signal.antiTrapChecks.map((chk) => (
                          <div
                            key={chk.id}
                            className={`flex items-start gap-1.5 px-2 py-1.5 rounded text-[11px] border ${
                              chk.passed
                                ? 'bg-white border-emerald-200/70 text-slate-800'
                                : 'bg-rose-50/70 border-rose-200 text-rose-900'
                            }`}
                          >
                            {chk.passed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                            )}
                            <div className="min-w-0">
                              <div className="font-semibold leading-tight">{chk.label}</div>
                              <div className="text-[10px] text-slate-500 truncate" title={chk.detail}>
                                {chk.detail}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Low Stop-Loss Entry & R:R Plan Box */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-gradient-to-r from-emerald-50/40 via-teal-50/30 to-blue-50/30 rounded-lg border border-emerald-100 text-xs font-mono tabular-nums">
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans font-semibold">Suggested Entry (CMP)</div>
                        <div className="text-sm font-bold text-slate-900">₹{signal.suggestedEntry.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-rose-600 font-sans font-semibold flex items-center gap-1">
                          <span>Tight Stop Loss (Low Risk)</span>
                        </div>
                        <div className="text-sm font-bold text-rose-700">
                          ₹{signal.suggestedStopLoss.toFixed(2)}{' '}
                          <span className="text-[10px] font-normal">(-{signal.suggestedRiskPct}%)</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-emerald-700 font-sans font-semibold">Target 1 (2R) / Target 2</div>
                        <div className="text-sm font-bold text-emerald-700">
                          ₹{signal.suggestedTarget1.toFixed(1)} / ₹{signal.suggestedTarget2.toFixed(1)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans font-semibold">Reward : Risk</div>
                        <div className="text-sm font-bold text-indigo-700">
                          1 : {signal.rewardRiskRatio.toFixed(1)} R
                        </div>
                      </div>
                    </div>

                    {/* Footer Actions */}
                    <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          onSendToRisk(
                            signal.symbol,
                            signal.suggestedEntry,
                            signal.suggestedStopLoss,
                            signal.suggestedTarget1
                          )
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium transition-colors"
                      >
                        <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Send to Risk Calculator</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(signal.symbol, buildLiveChartPlanOverride(signal))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800 transition-colors"
                      >
                        <span>Open Chart &amp; Plan</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* VIEW 2: PERSISTENT RETEST LIFECYCLE TRACKER */}
      {activeTab === 'PERSISTENT_TRACKER' && (
        <div className="space-y-4">
          {/* Observation Tabs Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold text-slate-600 mr-1">Observation Log:</span>
              <button
                type="button"
                onClick={() => setObservationTab('ALL_21D')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  observationTab === 'ALL_21D'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                All Observations (21D) ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setObservationTab('WAITING_ENTRY')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  observationTab === 'WAITING_ENTRY'
                    ? 'bg-amber-700 text-white shadow-sm'
                    : 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'
                }`}
              >
                Waiting for Entry ({items.filter(i => (i.observationState ?? 'OBSERVING') === 'OBSERVING').length})
              </button>
              <button
                type="button"
                onClick={() => setObservationTab('TRIGGERED_PL')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  observationTab === 'TRIGGERED_PL'
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                Triggered Entries (P&amp;L) ({items.filter(i => i.observationState === 'ENTRY_TRIGGERED').length})
              </button>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value as any)}
                className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-md font-medium text-slate-700"
              >
                <option value="ALL">All Stages</option>
                <option value="DISCOVERED">1. Discovered</option>
                <option value="PULLBACK_RETEST">2. Pullback Retest</option>
                <option value="TRIGGERED_BUY">3. Triggered Buy</option>
                <option value="EXPIRED">Expired</option>
              </select>
              <button
                type="button"
                onClick={handleRefreshList}
                disabled={syncing}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'Syncing...' : 'Sync'}</span>
              </button>
            </div>
          </div>

          {/* Persistent Item List */}
          {filteredItems.length === 0 ? (
            <div className="p-12 text-center bg-white border border-slate-200 rounded-lg shadow-sm space-y-3">
              <div className="w-10 h-10 mx-auto rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
              </div>
              <div className="text-sm font-semibold text-slate-900">No tracked pullback candidates yet</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Stocks that pass <span className="font-semibold text-emerald-700">My Swing Radar&apos;s Strong Fundamental Gate</span> and cross or retest EMA 21/44 can be tracked here across market days. You can also add stocks directly from the &ldquo;⚡ Live Intraday Candle Scanner&rdquo; above.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {filteredItems.map((item) => {
                return (
                  <div
                    key={item.symbol}
                    className="bg-white border border-slate-200 rounded-lg p-4 shadow-sm hover:border-slate-300 transition-all space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(item.symbol, buildTrackedChartPlanOverride(item))}
                          className="text-left group"
                        >
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-slate-900 group-hover:text-emerald-700 transition-colors">
                              {item.symbol}
                            </span>
                            <span className="text-xs text-slate-500 font-normal">
                              {item.companyName}
                            </span>
                            <ExternalLink className="w-3 h-3 text-slate-400 group-hover:text-emerald-600" />
                          </div>
                        </button>
                        <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-700">
                          {item.sector}
                        </span>
                        <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-indigo-50 text-indigo-700">
                          {item.setupType}
                        </span>
                        <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                          🛡️ Fundamental Pass
                        </span>
                        {item.isDebtFree && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-blue-50 text-blue-800 border border-blue-200">
                            Debt Free
                          </span>
                        )}
                        {item.isOpeningNoiseHold && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-amber-50 text-amber-800 border border-amber-300">
                            ⏳ 09:15–09:45 Noise Hold
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {getStageBadge(item.stage)}
                        <button
                          type="button"
                          onClick={() => handleRemove(item.symbol)}
                          title="Remove from tracker"
                          className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Metrics & Timeline Row */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-slate-50 rounded-md text-xs font-mono tabular-nums">
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Discovery Date</div>
                        <div className="font-semibold text-slate-800">{item.discoveryDate}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">EMA 21 Base</div>
                        <div className="font-semibold text-slate-800">
                          {item.ema21AtDiscovery ? `₹${item.ema21AtDiscovery.toFixed(1)}` : 'N/A'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Latest Close / Price</div>
                        <div className="font-semibold text-slate-800">₹{item.lastClosePrice.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 font-sans">Distance to EMA 21</div>
                        <div
                          className={`font-semibold ${
                            typeof item.distFromEma21Pct === 'number' &&
                            item.distFromEma21Pct >= -2 &&
                            item.distFromEma21Pct <= 2.5
                              ? 'text-emerald-700'
                              : 'text-slate-800'
                          }`}
                        >
                          {typeof item.distFromEma21Pct === 'number'
                            ? `${item.distFromEma21Pct >= 0 ? '+' : ''}${item.distFromEma21Pct.toFixed(1)}%`
                            : 'In Zone'}
                        </div>
                      </div>
                    </div>

                    {item.notes && (
                      <div className="text-[11px] text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded border border-slate-100">
                        {item.notes}
                      </div>
                    )}

                    {/* Stage Action Controls */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 text-xs">
                      <div className="flex items-center gap-1.5 text-slate-600">
                        <span className="font-semibold text-slate-700">Update Lifecycle Stage:</span>
                        <div className="inline-flex rounded-md shadow-sm">
                          <button
                            type="button"
                            onClick={() => handleStageChange(item.symbol, 'DISCOVERED', item.lastClosePrice)}
                            className={`px-2 py-1 text-[11px] font-medium rounded-l-md border ${
                              item.stage === 'DISCOVERED'
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            1. Discovered
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStageChange(item.symbol, 'PULLBACK_RETEST', item.lastClosePrice)}
                            className={`px-2 py-1 text-[11px] font-medium border-t border-b ${
                              item.stage === 'PULLBACK_RETEST'
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            2. Retesting
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStageChange(item.symbol, 'TRIGGERED_BUY', item.lastClosePrice)}
                            className={`px-2 py-1 text-[11px] font-medium rounded-r-md border ${
                              item.stage === 'TRIGGERED_BUY'
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            3. Triggered Buy
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(item.symbol, buildTrackedChartPlanOverride(item))}
                          className="inline-flex items-center gap-1 px-3 py-1 bg-slate-900 text-white rounded-md text-xs font-medium hover:bg-slate-800 transition-colors"
                        >
                          <span>Open Chart &amp; Plan</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
