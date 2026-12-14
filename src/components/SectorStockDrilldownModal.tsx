import React, { useEffect, useState } from 'react';
import { authFetch } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import type { ScreenerRow, SectorSentimentItem } from '../types/trading';
import { Compass, Download, ExternalLink, Filter, Layers, RefreshCw, X } from 'lucide-react';
import { getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';

interface SectorStockDrilldownModalProps {
  sector: string | null;
  sectorItem?: SectorSentimentItem;
  onClose: () => void;
  onSelectSymbol: (symbol: string) => void;
  onOpenScreener: (sector: string) => void;
}

export const SectorStockDrilldownModal: React.FC<SectorStockDrilldownModalProps> = ({
  sector,
  sectorItem,
  onClose,
  onSelectSymbol,
  onOpenScreener,
}) => {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<ScreenerRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sector) return;
    let isMounted = true;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await authFetch(`/api/screener?sector=${encodeURIComponent(sector)}`);
        const data = await parseJsonResponseSafe<{ rows?: ScreenerRow[] }>(res);
        if (isMounted) {
          setRows(Array.isArray(data?.rows) ? data.rows : []);
        }
      } catch (err) {
        if (isMounted) {
          setError((err as Error).message || 'Failed to load sector stocks');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [sector]);

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const headers = ['Symbol', 'ClosePrice', 'ChangePct', 'DeliveryPct', 'RVOL', 'SwingTier', 'MarketCapCr'];
    const csvRows = [headers.join(',')];
    for (const r of rows) {
      csvRows.push([
        r.symbol,
        r.closePrice,
        r.changePct ?? '',
        r.delivPer ?? '',
        r.rvol ?? '',
        r.swingTier,
        r.marketCapCr ?? '',
      ].join(','));
    }
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sector}_constituents_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!sector) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Compass className="w-5 h-5 text-blue-700" />
              <h2 className="text-lg font-bold text-slate-900">{sector} Drilldown Matrix</h2>
              {sectorItem && (
                <span
                  className={`px-2 py-0.5 text-xs font-mono font-bold rounded border ${
                    sectorItem.regime === 'LEADING'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : sectorItem.regime === 'IMPROVING'
                        ? 'bg-blue-50 text-blue-800 border-blue-200'
                        : sectorItem.regime === 'NEUTRAL'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-rose-50 text-rose-800 border-rose-200'
                  }`}
                >
                  {sectorItem.regime} (Score {sectorItem.rotationScore})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Inner stock constituent analysis: T1/T2 swing setups, delivery accumulation, and RVOL leaders.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          {sectorItem && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-3.5 rounded-lg border border-slate-200/80 font-mono text-xs">
              <div>
                <span className="text-slate-500 block">Total Stocks</span>
                <strong className="text-slate-900 text-sm">{sectorItem.stockCount} ({sectorItem.liquidCount} liquid)</strong>
              </div>
              <div>
                <span className="text-slate-500 block">EOD Breadth</span>
                <strong className="text-emerald-700 text-sm">{sectorItem.breadthPct.toFixed(1)}%</strong>
              </div>
              <div>
                <span className="text-slate-500 block">RS Ratio / Mom</span>
                <strong className="text-blue-700 text-sm">{sectorItem.rsRatio?.toFixed(1) ?? 'N/A'} / {sectorItem.rsMomentum?.toFixed(1) ?? 'N/A'}</strong>
              </div>
              <div>
                <span className="text-slate-500 block">Tier 1 / Tier 2</span>
                <strong className="text-indigo-700 text-sm">{sectorItem.tier1Count} T1 / {sectorItem.tier2Count} T2</strong>
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-16 text-center space-y-2">
              <RefreshCw className="w-6 h-6 animate-spin text-blue-700 mx-auto" />
              <p className="text-xs text-slate-500 font-mono">Loading sector constituent stocks...</p>
            </div>
          ) : error ? (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
              {error}
            </div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 font-mono">
              No matching stocks found for sector: {sector}
            </div>
          ) : (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">Symbol</th>
                      <th className="py-2.5 px-3">Price (₹)</th>
                      <th className="py-2.5 px-3">Change %</th>
                      <th className="py-2.5 px-3">Delivery %</th>
                      <th className="py-2.5 px-3">RVOL</th>
                      <th className="py-2.5 px-3">Swing Tier</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {rows.map((row) => (
                      <tr
                        key={row.symbol}
                        onClick={() => {
                          onClose();
                          onSelectSymbol(row.symbol);
                        }}
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 font-semibold text-blue-700">
                          {row.symbol}
                          {getCapShortLabel(row.marketCapCategory) && (
                            <span className={`ml-1 px-1 py-0.5 text-[9px] border rounded ${getCapBadgeClass(row.marketCapCategory)}`}>
                              {getCapShortLabel(row.marketCapCategory)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-semibold">₹{row.closePrice.toLocaleString('en-IN')}</td>
                        <td className={`py-2.5 px-3 font-semibold ${(row.changePct ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {(row.changePct ?? 0) >= 0 ? '+' : ''}{(row.changePct ?? 0).toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-3">{row.delivPer !== null ? `${row.delivPer.toFixed(1)}%` : 'N/A'}</td>
                        <td className="py-2.5 px-3">{row.rvol !== null ? `${row.rvol.toFixed(1)}x` : 'N/A'}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              row.swingTier === 'TIER_1_READY'
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : row.swingTier === 'TIER_2_ACCUMULATION'
                                  ? 'bg-blue-50 text-blue-800 border border-blue-200'
                                  : row.swingTier === 'TIER_3_RVOL_WATCH'
                                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                    : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {row.swingTier === 'TIER_1_READY'
                              ? 'T1 Ready'
                              : row.swingTier === 'TIER_2_ACCUMULATION'
                                ? 'T2 Accum'
                                : row.swingTier === 'TIER_3_RVOL_WATCH'
                                  ? 'T3 RVOL'
                                  : 'Watchlist'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onClose();
                              onSelectSymbol(row.symbol);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-semibold transition-colors"
                          >
                            <span>Open</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <span className="text-xs text-slate-500 font-mono">
            Showing all constituents for {sector}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 rounded-lg text-xs font-semibold transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenScreener(sector);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Open in Full Screener</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
