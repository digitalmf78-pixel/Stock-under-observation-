import React, { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  Flame,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  LiveSectorIndexItem,
  LiveSectorRotationResponse,
  PaperTradeMarked,
  RrgQuadrant,
} from '../types/trading';

interface ActiveEntriesSectorwisePanelProps {
  openTrades: PaperTradeMarked[];
  liveSectorData: LiveSectorRotationResponse | null;
  liveSectorLoading?: boolean;
  onSelectSymbol?: (symbol: string) => void;
  onQuickSell?: (trade: PaperTradeMarked) => Promise<void> | void;
  busyId?: string | null;
  onRefreshLiveSectors?: () => void;
  currentSymbol?: string;
}

interface SectorTradeGroup {
  sector: string;
  indexName?: string;
  isWeeklyTop3: boolean;
  weeklyRank?: number; // 1, 2, 3
  eodRotationScore: number | null;
  rrgQuadrant: RrgQuadrant | null;
  relativeToNiftyPct: number | null;
  changePct: number | null;
  effectiveBlendedChangePct: number | null;
  liveLeaderScore: number | null;
  trades: PaperTradeMarked[];
  totalInvestedInr: number;
  totalUnrealizedPnlInr: number;
  unrealizedPnlPct: number;
}

export const ActiveEntriesSectorwisePanel: React.FC<ActiveEntriesSectorwisePanelProps> = ({
  openTrades,
  liveSectorData,
  liveSectorLoading = false,
  onSelectSymbol,
  onQuickSell,
  busyId = null,
  onRefreshLiveSectors,
  currentSymbol,
}) => {
  // Collapsed sector groups tracker
  const [collapsedSectors, setCollapsedSectors] = useState<Record<string, boolean>>({});

  const toggleSector = (sectorKey: string) => {
    setCollapsedSectors((prev) => ({
      ...prev,
      [sectorKey]: !prev[sectorKey],
    }));
  };

  // Build sector lookup map from live sectoral feed
  const { sectorMap, weeklyRankedSectors, weeklyTop3Sectors, weeklyTop3Names } = useMemo(() => {
    const map = new Map<string, LiveSectorIndexItem>();
    const items = liveSectorData?.items || [];

    for (const it of items) {
      if (it.sector) {
        map.set(it.sector.trim().toLowerCase(), it);
      }
      if (it.indexName) {
        map.set(it.indexName.trim().toLowerCase(), it);
      }
    }

    // Sort all sectors by Weekly EOD Rotation Score (as in Overview sectorSentiment)
    const ranked = [...items].sort(
      (a, b) => (b.eodRotationScore ?? 0) - (a.eodRotationScore ?? 0)
    );

    const top3 = ranked.slice(0, 3);
    const top3Names = new Set(top3.map((s) => s.sector.trim().toLowerCase()));

    return {
      sectorMap: map,
      weeklyRankedSectors: ranked,
      weeklyTop3Sectors: top3,
      weeklyTop3Names: top3Names,
    };
  }, [liveSectorData]);

  // Group open trades by sector and match against Weekly Top 3 and live metrics
  const { top3Groups, otherGroups, totalTop3Invested, totalTop3Pnl, totalOtherInvested, totalOtherPnl } =
    useMemo(() => {
      const tradeGroupsMap = new Map<string, PaperTradeMarked[]>();

      for (const t of openTrades) {
        const rawSec = t.sector?.trim() || 'Unclassified';
        const key = rawSec.toLowerCase();
        const existing = tradeGroupsMap.get(key);
        if (existing) {
          existing.push(t);
        } else {
          tradeGroupsMap.set(key, [t]);
        }
      }

      // Helper to compute aggregates
      const buildGroup = (
        sectorName: string,
        trades: PaperTradeMarked[],
        isTop3: boolean,
        rank?: number,
        matchedMeta?: LiveSectorIndexItem | null
      ): SectorTradeGroup => {
        let totalInvested = 0;
        let totalPnl = 0;

        for (const tr of trades) {
          const inv = tr.entryPrice * tr.quantity;
          totalInvested += inv;
          totalPnl += tr.unrealizedPnlInr ?? 0;
        }

        const pnlPct = totalInvested > 0 ? (totalPnl / totalInvested) * 100 : 0;

        return {
          sector: matchedMeta?.sector || sectorName,
          indexName: matchedMeta?.indexName || undefined,
          isWeeklyTop3: isTop3,
          weeklyRank: rank,
          eodRotationScore: matchedMeta?.eodRotationScore ?? null,
          rrgQuadrant: matchedMeta?.rrgQuadrant ?? null,
          relativeToNiftyPct: matchedMeta?.relativeToNiftyPct ?? null,
          changePct: matchedMeta?.changePct ?? null,
          effectiveBlendedChangePct: matchedMeta?.effectiveBlendedChangePct ?? null,
          liveLeaderScore: matchedMeta?.liveLeaderScore ?? null,
          trades,
          totalInvestedInr: totalInvested,
          totalUnrealizedPnlInr: totalPnl,
          unrealizedPnlPct: pnlPct,
        };
      };

      // 1. Build Top 3 Groups (Always populate all 3 Top Sectors so the user can plan entries)
      const top3List: SectorTradeGroup[] = [];
      let top3Inv = 0;
      let top3PnlVal = 0;

      weeklyTop3Sectors.forEach((s, idx) => {
        const secLower = s.sector.trim().toLowerCase();
        const trades = tradeGroupsMap.get(secLower) || [];
        const group = buildGroup(s.sector, trades, true, idx + 1, s);
        top3List.push(group);
        top3Inv += group.totalInvestedInr;
        top3PnlVal += group.totalUnrealizedPnlInr;
      });

      // 2. Build Other Groups (All other sectors with open trades)
      const otherList: SectorTradeGroup[] = [];
      let otherInv = 0;
      let otherPnlVal = 0;

      for (const [key, trades] of tradeGroupsMap.entries()) {
        if (!weeklyTop3Names.has(key)) {
          // Find matching metadata
          let meta = sectorMap.get(key) || null;
          if (!meta) {
            // Partial match fallback
            for (const [mk, mObj] of sectorMap.entries()) {
              if (mk.includes(key) || key.includes(mk)) {
                meta = mObj;
                break;
              }
            }
          }

          const secDisplayName = meta?.sector || trades[0]?.sector || 'Other';
          const group = buildGroup(secDisplayName, trades, false, undefined, meta);
          otherList.push(group);
          otherInv += group.totalInvestedInr;
          otherPnlVal += group.totalUnrealizedPnlInr;
        }
      }

      // Sort other groups by weekly score or invested
      otherList.sort((a, b) => (b.eodRotationScore ?? 0) - (a.eodRotationScore ?? 0));

      return {
        top3Groups: top3List,
        otherGroups: otherList,
        totalTop3Invested: top3Inv,
        totalTop3Pnl: top3PnlVal,
        totalOtherInvested: otherInv,
        totalOtherPnl: otherPnlVal,
      };
    }, [openTrades, weeklyTop3Sectors, weeklyTop3Names, sectorMap]);

  // Color helper for RRG Quadrant
  const getQuadrantBadge = (quad: RrgQuadrant | null | undefined) => {
    switch (quad) {
      case 'LEADING':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
            <TrendingUp className="w-3 h-3 text-emerald-700" />
            RRG: LEADING
          </span>
        );
      case 'IMPROVING':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-300">
            <Compass className="w-3 h-3 text-blue-700" />
            RRG: IMPROVING
          </span>
        );
      case 'WEAKENING':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">
            <TrendingDown className="w-3 h-3 text-amber-700" />
            RRG: WEAKENING
          </span>
        );
      case 'LAGGING':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
            <TrendingDown className="w-3 h-3 text-rose-700" />
            RRG: LAGGING
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
            RRG: N/A
          </span>
        );
    }
  };

  // Live Intraday Sector Flow Tag Helper
  const renderLiveFlowTag = (group: SectorTradeGroup) => {
    const isLive = liveSectorData?.isMarketLive ?? false;
    const rel = group.relativeToNiftyPct;
    const chg = group.changePct;

    if (rel === null && chg === null) {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200">
          Flow: EOD Baseline
        </span>
      );
    }

    const isInflow = (rel ?? 0) > 0;
    const isOutflow = (rel ?? 0) < 0;

    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold border ${
            isInflow
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : isOutflow
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : 'bg-slate-50 text-slate-700 border-slate-200'
          }`}
          title="Intraday performance relative to NIFTY 50"
        >
          {isInflow ? (
            <ArrowUpRight className="w-3 h-3 text-emerald-600" />
          ) : isOutflow ? (
            <ArrowDownRight className="w-3 h-3 text-rose-600" />
          ) : null}
          <span>
            {rel !== null ? `${rel > 0 ? '+' : ''}${rel.toFixed(2)}% vs NIFTY` : '—'}
          </span>
          <span className="font-sans font-bold uppercase tracking-wider text-[9px] px-1 rounded bg-white/70 border border-current/20">
            {isInflow ? '▲ INFLOW' : isOutflow ? '▼ OUTFLOW' : 'NEUTRAL'}
          </span>
        </span>

        {chg !== null && (
          <span className="text-[10px] text-slate-500 font-sans hidden sm:inline">
            (Sector: {chg > 0 ? '+' : ''}
            {chg.toFixed(2)}%)
          </span>
        )}

        <span
          className={`text-[9px] px-1.5 py-0.2 rounded font-sans font-semibold ${
            isLive
              ? 'bg-emerald-600 text-white'
              : 'bg-slate-200 text-slate-600'
          }`}
          title={isLive ? 'Real-time live intraday feed' : 'EOD cached baseline fallback'}
        >
          {isLive ? 'LIVE' : 'EOD'}
        </span>
      </div>
    );
  };

  // Chase Guardrail Check Helper
  const renderChaseGuardrailBadge = (t: PaperTradeMarked) => {
    const isDoNotChase = Boolean(
      t.setupMetadata?.isDoNotChase ||
        (t.currentPrice !== null && t.entryPrice > 0 && t.currentPrice >= t.entryPrice * 1.05)
    );

    if (isDoNotChase) {
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200">
          <ShieldAlert className="w-2.5 h-2.5 text-rose-600" />
          OVEREXTENDED_NO_CHASE
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-1 text-[9px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
        <Lock className="w-2.5 h-2.5 text-slate-400" />
        SL_ACTIVE
      </span>
    );
  };

  const totalOpenCount = openTrades.length;
  const top3TradesCount = top3Groups.reduce((acc, g) => acc + g.trades.length, 0);
  const otherTradesCount = otherGroups.reduce((acc, g) => acc + g.trades.length, 0);

  return (
    <div className="space-y-4">
      {/* Grouping Overview Header Strip */}
      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 sm:p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 font-bold text-slate-800">
            <Layers className="w-4 h-4 text-blue-700" />
            <span>Active Entries — Sectorwise Overview</span>
          </div>
          <span className="text-slate-400">·</span>
          <span className="font-semibold text-slate-700 font-mono">
            {totalOpenCount} Position{totalOpenCount === 1 ? '' : 's'} Total
          </span>
          <span className="text-slate-400">|</span>
          <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 font-mono bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
            <Sparkles className="w-3 h-3 text-indigo-600" />
            Weekly Top 3: {top3TradesCount}
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-slate-600 font-mono bg-white px-2 py-0.5 rounded border border-slate-200">
            Other Sectors: {otherTradesCount}
          </span>
        </div>

        <div className="flex items-center gap-2 self-end md:self-auto">
          {onRefreshLiveSectors && (
            <button
              type="button"
              onClick={onRefreshLiveSectors}
              disabled={liveSectorLoading}
              title="Refresh Live Sector Rotation & Flow"
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${liveSectorLoading ? 'animate-spin text-blue-600' : ''}`} />
              <span>{liveSectorLoading ? 'Refreshing Flow...' : 'Refresh Flow'}</span>
            </button>
          )}
          <span className="text-[10px] text-slate-500 font-sans hidden lg:inline">
            Priority: Weekly RRG Top 3 First · Guardrails: OVEREXTENDED_NO_CHASE
          </span>
        </div>
      </div>

      {/* SECTION 1: ⭐ WEEKLY RRG TOP 3 SECTORS (Priority Active Entries) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <span className="p-1 rounded bg-indigo-100 text-indigo-800">
              <Sparkles className="w-3.5 h-3.5" />
            </span>
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wide text-slate-900">
              Weekly RRG Top 3 Sectors (Priority Review)
            </h3>
          </div>
          <span className="text-[11px] font-mono text-indigo-900 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
            Invested: ₹{totalTop3Invested.toLocaleString('en-IN', { maximumFractionDigits: 0 })} · P&amp;L:{' '}
            <span className={totalTop3Pnl >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
              {totalTop3Pnl >= 0 ? '+' : ''}₹{totalTop3Pnl.toFixed(2)}
            </span>
          </span>
        </div>

        {top3Groups.map((group) => {
          const isCollapsed = Boolean(collapsedSectors[`top3-${group.sector}`]);
          const pos = group.totalUnrealizedPnlInr >= 0;

          return (
            <div
              key={`top3-${group.sector}`}
              className="bg-white border-2 border-indigo-200/90 rounded-lg overflow-hidden shadow-xs transition-all"
            >
              {/* Sector Header Strip */}
              <div
                onClick={() => toggleSector(`top3-${group.sector}`)}
                className="px-4 py-3 bg-gradient-to-r from-indigo-50/70 via-white to-slate-50/50 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-2.5 cursor-pointer hover:bg-indigo-50/90 transition-colors"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-label="Toggle group collapse"
                    className="text-indigo-800 p-0.5"
                  >
                    {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-600 text-white shadow-2xs">
                    #{group.weeklyRank ?? '1'} TOP SECTOR
                  </span>
                  <span className="font-bold text-slate-900 text-xs sm:text-sm">
                    {group.sector}
                  </span>
                  {group.indexName && (
                    <span className="text-[11px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                      {group.indexName}
                    </span>
                  )}
                  {getQuadrantBadge(group.rrgQuadrant)}
                  {group.eodRotationScore !== null && (
                    <span className="text-[10px] font-mono font-medium text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                      Score: {group.eodRotationScore}/100
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {renderLiveFlowTag(group)}

                  <div className="text-right font-mono text-xs">
                    <span className="text-[11px] font-medium text-slate-600">
                      {group.trades.length} Active {group.trades.length === 1 ? 'Entry' : 'Entries'}
                    </span>
                    {group.trades.length > 0 && (
                      <span className="ml-2 font-bold">
                        <span className={pos ? 'text-emerald-700' : 'text-rose-700'}>
                          {pos ? '+' : ''}₹{group.totalUnrealizedPnlInr.toFixed(2)} ({pos ? '+' : ''}
                          {group.unrealizedPnlPct.toFixed(2)}%)
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Group Body: Trades List */}
              {!isCollapsed && (
                <div>
                  {group.trades.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500 bg-indigo-50/20">
                      <div className="inline-flex items-center gap-1.5 text-indigo-800 font-medium">
                        <Eye className="w-3.5 h-3.5" />
                        <span>0 Active Entries currently held in #{group.weeklyRank} sector.</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Weekly RRG Leader candidate with active flow. Prime sector to observe for new swing pullbacks / breakout entries.
                      </p>
                    </div>
                  ) : (
                    <div>
                      {/* Desktop Table View */}
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 text-[10px] uppercase font-semibold text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-4">Symbol / Strategy</th>
                              <th className="py-2 px-3 text-right">Qty &amp; Invested</th>
                              <th className="py-2 px-3 text-right">Entry ₹</th>
                              <th className="py-2 px-3 text-right">Current Live ₹</th>
                              <th className="py-2 px-3 text-right">SL / Target</th>
                              <th className="py-2 px-3 text-right">Unrealized P&amp;L</th>
                              <th className="py-2 px-3 text-center">Chase Lock</th>
                              <th className="py-2 px-4 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 font-mono">
                            {group.trades.map((t) => {
                              const posTrade = (t.unrealizedPnlInr ?? 0) >= 0;
                              const isCurrent = Boolean(
                                currentSymbol && t.symbol === currentSymbol.toUpperCase()
                              );

                              return (
                                <tr
                                  key={`top3-tr-${t.id}`}
                                  className={`hover:bg-indigo-50/30 ${
                                    isCurrent ? 'bg-blue-50/60' : ''
                                  }`}
                                >
                                  <td className="py-2.5 px-4 font-sans">
                                    <div className="flex items-center gap-2">
                                      {onSelectSymbol ? (
                                        <button
                                          type="button"
                                          onClick={() => onSelectSymbol(t.symbol)}
                                          className="font-mono font-bold text-blue-700 hover:underline"
                                        >
                                          {t.symbol}
                                        </button>
                                      ) : (
                                        <span className="font-mono font-bold text-slate-900">
                                          {t.symbol}
                                        </span>
                                      )}
                                      {isCurrent && (
                                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 font-semibold font-mono">
                                          Selected
                                        </span>
                                      )}
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                                        {t.strategyTag}
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-400">
                                      {t.entryDate} · {t.entryPriceSource}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono">
                                    <div>{t.quantity} shs</div>
                                    <div className="text-[10px] text-slate-400">
                                      ₹{(t.entryPrice * t.quantity).toFixed(0)}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-right">
                                    ₹{t.entryPrice.toFixed(2)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right">
                                    {t.currentPrice !== null ? (
                                      <div>
                                        <span className="font-semibold">
                                          ₹{t.currentPrice.toFixed(2)}
                                        </span>
                                        <span className="block text-[9px] text-slate-400 font-sans">
                                          {t.currentPriceSource}
                                          {t.currentPriceIsLive ? ' · LIVE' : ''}
                                        </span>
                                      </div>
                                    ) : (
                                      <span className="text-slate-400">DATA N/A</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-right text-[11px] text-slate-600">
                                    <div>SL: {t.stopLoss ? `₹${t.stopLoss}` : '—'}</div>
                                    <div className="text-[10px] text-slate-400">
                                      Tgt: {t.targetPrice ? `₹${t.targetPrice}` : '—'}
                                    </div>
                                  </td>
                                  <td
                                    className={`py-2.5 px-3 text-right font-semibold ${
                                      posTrade ? 'text-emerald-700' : 'text-rose-700'
                                    }`}
                                  >
                                    {t.unrealizedPnlInr !== null ? (
                                      <span className="inline-flex items-center gap-0.5">
                                        {posTrade ? (
                                          <ArrowUpRight className="w-3.5 h-3.5" />
                                        ) : (
                                          <ArrowDownRight className="w-3.5 h-3.5" />
                                        )}
                                        {posTrade ? '+' : ''}₹{t.unrealizedPnlInr.toFixed(2)} (
                                        {posTrade ? '+' : ''}
                                        {t.unrealizedPnlPct?.toFixed(2)}%)
                                      </span>
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-center">
                                    {renderChaseGuardrailBadge(t)}
                                  </td>
                                  <td className="py-2.5 px-4 text-right">
                                    {onQuickSell && (
                                      <button
                                        type="button"
                                        disabled={busyId === t.id}
                                        onClick={() => void onQuickSell(t)}
                                        title="Instant Paper SELL at Live Checking Price"
                                        className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded disabled:opacity-50 transition-colors font-sans"
                                      >
                                        {busyId === t.id ? 'Exiting...' : 'SELL / EXIT'}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile Cards View */}
                      <div className="md:hidden divide-y divide-slate-100">
                        {group.trades.map((t) => {
                          const posTrade = (t.unrealizedPnlInr ?? 0) >= 0;
                          return (
                            <div key={`m-top3-${t.id}`} className="p-3 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="flex items-center gap-1.5 font-bold">
                                    {onSelectSymbol ? (
                                      <button
                                        type="button"
                                        onClick={() => onSelectSymbol(t.symbol)}
                                        className="font-mono text-blue-700 hover:underline"
                                      >
                                        {t.symbol}
                                      </button>
                                    ) : (
                                      <span className="font-mono">{t.symbol}</span>
                                    )}
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                                      {t.strategyTag}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 font-sans">
                                    {t.entryDate} · Qty {t.quantity} · Entry ₹{t.entryPrice.toFixed(2)}
                                  </div>
                                </div>
                                <div
                                  className={`text-right font-mono text-xs font-semibold ${
                                    posTrade ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  {t.unrealizedPnlInr !== null ? (
                                    <>
                                      <div>
                                        {posTrade ? '+' : ''}₹{t.unrealizedPnlInr.toFixed(2)}
                                      </div>
                                      <div className="text-[10px]">
                                        ({posTrade ? '+' : ''}
                                        {t.unrealizedPnlPct?.toFixed(2)}%)
                                      </div>
                                    </>
                                  ) : (
                                    '—'
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 text-xs">
                                <div className="flex items-center gap-2">
                                  {renderChaseGuardrailBadge(t)}
                                  <span className="text-[10px] text-slate-500 font-mono">
                                    SL ₹{t.stopLoss ?? '—'}
                                  </span>
                                </div>
                                {onQuickSell && (
                                  <button
                                    type="button"
                                    disabled={busyId === t.id}
                                    onClick={() => void onQuickSell(t)}
                                    className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded font-sans"
                                  >
                                    {busyId === t.id ? 'Selling...' : 'SELL / EXIT'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* SECTION 2: 🔍 OTHER SECTORS — OBSERVATION & RE-ENTRY PLANNING */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <span className="p-1 rounded bg-slate-100 text-slate-700">
              <Compass className="w-3.5 h-3.5" />
            </span>
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wide text-slate-700">
              Other Sectors — Observation &amp; Re-Entry Planning
            </h3>
          </div>
          {otherGroups.length > 0 && (
            <span className="text-[11px] font-mono text-slate-700 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              Invested: ₹{totalOtherInvested.toLocaleString('en-IN', { maximumFractionDigits: 0 })} · P&amp;L:{' '}
              <span className={totalOtherPnl >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                {totalOtherPnl >= 0 ? '+' : ''}₹{totalOtherPnl.toFixed(2)}
              </span>
            </span>
          )}
        </div>

        {otherGroups.length === 0 ? (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-center text-xs text-slate-500">
            No active positions outside Weekly Top 3 sectors. All active entries are currently concentrated in Weekly RRG Top 3 sectors.
          </div>
        ) : (
          otherGroups.map((group) => {
            const isCollapsed = Boolean(collapsedSectors[`other-${group.sector}`]);
            const pos = group.totalUnrealizedPnlInr >= 0;

            return (
              <div
                key={`other-${group.sector}`}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-2xs"
              >
                {/* Sector Header Strip */}
                <div
                  onClick={() => toggleSector(`other-${group.sector}`)}
                  className="px-4 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 cursor-pointer hover:bg-slate-100/70 transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-label="Toggle group collapse"
                      className="text-slate-500 p-0.5"
                    >
                      {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-slate-200 text-slate-700 font-sans uppercase tracking-wider">
                      OBSERVATION
                    </span>
                    <span className="font-bold text-slate-800 text-xs sm:text-sm">
                      {group.sector}
                    </span>
                    {group.indexName && (
                      <span className="text-[11px] font-mono text-slate-500 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                        {group.indexName}
                      </span>
                    )}
                    {getQuadrantBadge(group.rrgQuadrant)}
                    {group.eodRotationScore !== null && (
                      <span className="text-[10px] font-mono text-slate-500 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                        Score: {group.eodRotationScore}/100
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {renderLiveFlowTag(group)}

                    <div className="text-right font-mono text-xs">
                      <span className="text-[11px] font-medium text-slate-600">
                        {group.trades.length} Active {group.trades.length === 1 ? 'Entry' : 'Entries'}
                      </span>
                      <span className="ml-2 font-bold">
                        <span className={pos ? 'text-emerald-700' : 'text-rose-700'}>
                          {pos ? '+' : ''}₹{group.totalUnrealizedPnlInr.toFixed(2)} ({pos ? '+' : ''}
                          {group.unrealizedPnlPct.toFixed(2)}%)
                        </span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Group Body: Trades List */}
                {!isCollapsed && (
                  <div>
                    {/* Desktop Table View */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-[10px] uppercase font-semibold text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-4">Symbol / Strategy</th>
                            <th className="py-2 px-3 text-right">Qty &amp; Invested</th>
                            <th className="py-2 px-3 text-right">Entry ₹</th>
                            <th className="py-2 px-3 text-right">Current Live ₹</th>
                            <th className="py-2 px-3 text-right">SL / Target</th>
                            <th className="py-2 px-3 text-right">Unrealized P&amp;L</th>
                            <th className="py-2 px-3 text-center">Chase Lock</th>
                            <th className="py-2 px-4 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {group.trades.map((t) => {
                            const posTrade = (t.unrealizedPnlInr ?? 0) >= 0;
                            const isCurrent = Boolean(
                              currentSymbol && t.symbol === currentSymbol.toUpperCase()
                            );

                            return (
                              <tr
                                key={`other-tr-${t.id}`}
                                className={`hover:bg-slate-50/70 ${
                                  isCurrent ? 'bg-blue-50/60' : ''
                                }`}
                              >
                                <td className="py-2.5 px-4 font-sans">
                                  <div className="flex items-center gap-2">
                                    {onSelectSymbol ? (
                                      <button
                                        type="button"
                                        onClick={() => onSelectSymbol(t.symbol)}
                                        className="font-mono font-bold text-blue-700 hover:underline"
                                      >
                                        {t.symbol}
                                      </button>
                                    ) : (
                                      <span className="font-mono font-bold text-slate-900">
                                        {t.symbol}
                                      </span>
                                    )}
                                    {isCurrent && (
                                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 font-semibold font-mono">
                                        Selected
                                      </span>
                                    )}
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                                      {t.strategyTag}
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    {t.entryDate} · {t.entryPriceSource}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">
                                  <div>{t.quantity} shs</div>
                                  <div className="text-[10px] text-slate-400">
                                    ₹{(t.entryPrice * t.quantity).toFixed(0)}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  ₹{t.entryPrice.toFixed(2)}
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  {t.currentPrice !== null ? (
                                    <div>
                                      <span className="font-semibold">
                                        ₹{t.currentPrice.toFixed(2)}
                                      </span>
                                      <span className="block text-[9px] text-slate-400 font-sans">
                                        {t.currentPriceSource}
                                        {t.currentPriceIsLive ? ' · LIVE' : ''}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="text-slate-400">DATA N/A</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right text-[11px] text-slate-600">
                                  <div>SL: {t.stopLoss ? `₹${t.stopLoss}` : '—'}</div>
                                  <div className="text-[10px] text-slate-400">
                                    Tgt: {t.targetPrice ? `₹${t.targetPrice}` : '—'}
                                  </div>
                                </td>
                                <td
                                  className={`py-2.5 px-3 text-right font-semibold ${
                                    posTrade ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  {t.unrealizedPnlInr !== null ? (
                                    <span className="inline-flex items-center gap-0.5">
                                      {posTrade ? (
                                        <ArrowUpRight className="w-3.5 h-3.5" />
                                      ) : (
                                        <ArrowDownRight className="w-3.5 h-3.5" />
                                      )}
                                      {posTrade ? '+' : ''}₹{t.unrealizedPnlInr.toFixed(2)} (
                                      {posTrade ? '+' : ''}
                                      {t.unrealizedPnlPct?.toFixed(2)}%)
                                    </span>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-center">
                                  {renderChaseGuardrailBadge(t)}
                                </td>
                                <td className="py-2.5 px-4 text-right">
                                  {onQuickSell && (
                                    <button
                                      type="button"
                                      disabled={busyId === t.id}
                                      onClick={() => void onQuickSell(t)}
                                      title="Instant Paper SELL at Live Checking Price"
                                      className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded disabled:opacity-50 transition-colors font-sans"
                                    >
                                      {busyId === t.id ? 'Exiting...' : 'SELL / EXIT'}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Cards View */}
                    <div className="md:hidden divide-y divide-slate-100">
                      {group.trades.map((t) => {
                        const posTrade = (t.unrealizedPnlInr ?? 0) >= 0;
                        return (
                          <div key={`m-other-${t.id}`} className="p-3 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-1.5 font-bold">
                                  {onSelectSymbol ? (
                                    <button
                                      type="button"
                                      onClick={() => onSelectSymbol(t.symbol)}
                                      className="font-mono text-blue-700 hover:underline"
                                    >
                                      {t.symbol}
                                    </button>
                                  ) : (
                                    <span className="font-mono">{t.symbol}</span>
                                  )}
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                                    {t.strategyTag}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500 font-sans">
                                  {t.entryDate} · Qty {t.quantity} · Entry ₹{t.entryPrice.toFixed(2)}
                                </div>
                              </div>
                              <div
                                className={`text-right font-mono text-xs font-semibold ${
                                  posTrade ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                {t.unrealizedPnlInr !== null ? (
                                  <>
                                    <div>
                                      {posTrade ? '+' : ''}₹{t.unrealizedPnlInr.toFixed(2)}
                                    </div>
                                    <div className="text-[10px]">
                                      ({posTrade ? '+' : ''}
                                      {t.unrealizedPnlPct?.toFixed(2)}%)
                                    </div>
                                  </>
                                ) : (
                                  '—'
                                )}
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 text-xs">
                              <div className="flex items-center gap-2">
                                {renderChaseGuardrailBadge(t)}
                                <span className="text-[10px] text-slate-500 font-mono">
                                  SL ₹{t.stopLoss ?? '—'}
                                </span>
                              </div>
                              {onQuickSell && (
                                <button
                                  type="button"
                                  disabled={busyId === t.id}
                                  onClick={() => void onQuickSell(t)}
                                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded font-sans"
                                >
                                  {busyId === t.id ? 'Selling...' : 'SELL / EXIT'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
