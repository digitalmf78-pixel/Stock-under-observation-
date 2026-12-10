import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Compass,
  ExternalLink,
  Flame,
  Layers,
  RefreshCw,
  ShieldCheck,
  Target,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  loadTrackedPullbackItems,
  removeTrackedPullbackItem,
  updatePullbackItemStage,
  type PullbackLifecycleStage,
  type TrackedPullbackItem,
} from '../utils/pullbackLifecycleStore';
import type { ChartTradePlanOverride } from '../utils/bhavcopyChartData';

interface PullbackLifecycleTrackerPanelProps {
  onSelectSymbol: (symbol: string, planOverride?: ChartTradePlanOverride | null) => void;
  onSendToRisk: (symbol: string, entryPrice: number, stopLoss: number, targetPrice?: number | null) => void;
}

export const PullbackLifecycleTrackerPanel: React.FC<PullbackLifecycleTrackerPanelProps> = ({
  onSelectSymbol,
  onSendToRisk,
}) => {
  const [items, setItems] = useState<TrackedPullbackItem[]>(loadTrackedPullbackItems);
  const [stageFilter, setStageFilter] = useState<'ALL' | PullbackLifecycleStage>('ALL');

  const handleRefreshList = () => {
    setItems(loadTrackedPullbackItems());
  };

  const handleRemove = (symbol: string) => {
    const next = removeTrackedPullbackItem(symbol);
    setItems(next);
  };

  const handleStageChange = (symbol: string, newStage: PullbackLifecycleStage, price: number) => {
    const next = updatePullbackItemStage(symbol, newStage, price);
    setItems(next);
  };

  const filteredItems = items.filter((i) => stageFilter === 'ALL' || i.stage === stageFilter);

  const getStageBadge = (stage: PullbackLifecycleStage) => {
    switch (stage) {
      case 'DISCOVERED':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-medium rounded-full bg-blue-50 text-blue-700 border border-blue-200">
            <Clock className="w-3 h-3" />
            <span>1. Discovered (Crossed EMA)</span>
          </span>
        );
      case 'PULLBACK_RETEST':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-medium rounded-full bg-amber-50 text-amber-800 border border-amber-200">
            <RefreshCw className="w-3 h-3 animate-spin-slow" />
            <span>2. Pullback / Retesting EMA</span>
          </span>
        );
      case 'TRIGGERED_BUY':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-medium rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
            <CheckCircle2 className="w-3 h-3" />
            <span>3. Retest Triggered (Buy Zone)</span>
          </span>
        );
      case 'EXPIRED':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-medium rounded-full bg-slate-100 text-slate-600 border border-slate-200">
            <span>Expired / Slipped</span>
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-white border border-slate-200 rounded-lg shadow-sm">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Compass className="w-4 h-4 text-emerald-600" />
            <span>Pullback &amp; Retest Lifecycle Tracker</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Persistent log of stocks that crossed EMA 21/44 in Swing Radar and are being tracked through their pullback and retest phase without disappearing on refresh.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as any)}
            className="text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-md font-medium text-slate-700"
          >
            <option value="ALL">All Stages ({items.length})</option>
            <option value="DISCOVERED">1. Discovered</option>
            <option value="PULLBACK_RETEST">2. Pullback Retest</option>
            <option value="TRIGGERED_BUY">3. Triggered Buy</option>
            <option value="EXPIRED">Expired</option>
          </select>
          <button
            type="button"
            onClick={handleRefreshList}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Item List */}
      {filteredItems.length === 0 ? (
        <div className="p-12 text-center bg-white border border-slate-200 rounded-lg shadow-sm space-y-3">
          <div className="w-10 h-10 mx-auto rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Compass className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-slate-900">No tracked pullback candidates yet</div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            When browsing the My Swing Radar picks, click the <span className="font-semibold text-slate-700">"Track Retest"</span> button on any setup card to securely save it here for multi-session pullback monitoring.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {filteredItems.map((item) => {
            const pctChangeFromDiscovery =
              item.discoveryPrice > 0
                ? ((item.lastClosePrice - item.discoveryPrice) / item.discoveryPrice) * 100
                : 0;

            return (
              <div
                key={item.symbol}
                className="bg-white border border-slate-200 rounded-lg p-4 shadow-sm hover:border-slate-300 transition-all space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectSymbol(item.symbol)}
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
                    <div className="text-[10px] text-slate-500 font-sans">Discovery Price</div>
                    <div className="font-semibold text-slate-800">₹{item.discoveryPrice.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 font-sans">Latest Close</div>
                    <div className="font-semibold text-slate-800">₹{item.lastClosePrice.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 font-sans">Return from Discovery</div>
                    <div className={`font-semibold ${pctChangeFromDiscovery >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {pctChangeFromDiscovery >= 0 ? '+' : ''}{pctChangeFromDiscovery.toFixed(2)}%
                    </div>
                  </div>
                </div>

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
                      onClick={() => onSelectSymbol(item.symbol)}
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
  );
};
