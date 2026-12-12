import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
} from 'recharts';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Calendar,
  Layers,
  TrendingUp,
} from 'lucide-react';
import type {
  SectorDeliveryTrendPoint,
  SectorSentimentItem,
} from '../types/trading';

interface SectorDeliveryTrendChartProps {
  sectors: SectorSentimentItem[];
  latestSessionDate: string;
  onSelectSector: (sector: string) => void;
}

type MetricMode = 'CUM_VOL' | 'CUM_VAL' | 'RVOL' | 'DELIV_PCT';

const SECTOR_PALETTE = [
  { stroke: '#2563EB', fill: '#3B82F6', label: 'Blue' },
  { stroke: '#059669', fill: '#10B981', label: 'Emerald' },
  { stroke: '#7C3AED', fill: '#8B5CF6', label: 'Violet' },
  { stroke: '#D97706', fill: '#F59E0B', label: 'Amber' },
  { stroke: '#E11D48', fill: '#F43F5E', label: 'Rose' },
  { stroke: '#0891B2', fill: '#06B6D4', label: 'Cyan' },
  { stroke: '#4F46E5', fill: '#6366F1', label: 'Indigo' },
];

function formatDisplayDate(dateStr: string): string {
  if (!dateStr || dateStr.length < 10) return dateStr;
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mIdx = parseInt(parts[1], 10) - 1;
    const mStr = months[mIdx] || parts[1];
    return `${parts[2]} ${mStr}`;
  }
  return dateStr;
}

export const SectorDeliveryTrendChart: React.FC<SectorDeliveryTrendChartProps> = ({
  sectors,
  latestSessionDate,
  onSelectSector,
}) => {
  const [metricMode, setMetricMode] = useState<MetricMode>('CUM_VOL');

  // Filter sectors that have at least 5 trend points
  const validSectors = useMemo(() => {
    return sectors.filter((s) => (s.deliveryTrend30d?.length ?? 0) >= 5);
  }, [sectors]);

  // Rank sectors by 30D cumulative delivery volume or turnover to identify Top 5
  const rankedSectors = useMemo(() => {
    return [...validSectors].sort((a, b) => {
      const aPts = a.deliveryTrend30d ?? [];
      const bPts = b.deliveryTrend30d ?? [];
      const aLast = aPts[aPts.length - 1];
      const bLast = bPts[bPts.length - 1];

      const aCum = aLast?.cumulativeDeliveryVolume ?? (a.stockCount * a.avgDeliveryPct * 10);
      const bCum = bLast?.cumulativeDeliveryVolume ?? (b.stockCount * b.avgDeliveryPct * 10);
      return bCum - aCum;
    });
  }, [validSectors]);

  // Default to the top 5 sectors
  const top5Sectors = useMemo(() => {
    return rankedSectors.slice(0, 5);
  }, [rankedSectors]);

  // Selected sectors state for user toggles (defaults to top 5)
  const [selectedSectorNames, setSelectedSectorNames] = useState<string[]>(() =>
    top5Sectors.map((s) => s.sector)
  );

  // Sync if top5 changes across data reloads
  React.useEffect(() => {
    const validTop5 = new Set(top5Sectors.map((s) => s.sector));
    setSelectedSectorNames((prev) => {
      const kept = prev.filter((name) => validTop5.has(name));
      if (kept.length > 0 && kept.length === prev.length) return prev;
      if (kept.length > 0) return kept;
      return top5Sectors.map((s) => s.sector);
    });
  }, [top5Sectors]);

  const toggleSector = (sectorName: string) => {
    setSelectedSectorNames((prev) => {
      if (prev.includes(sectorName)) {
        if (prev.length === 1) return prev; // Keep at least 1
        return prev.filter((s) => s !== sectorName);
      } else {
        return [...prev, sectorName];
      }
    });
  };

  const selectOnlySector = (sectorName: string) => {
    setSelectedSectorNames([sectorName]);
  };

  const selectAllTop5 = () => {
    setSelectedSectorNames(top5Sectors.map((s) => s.sector));
  };

  // Determine active sectors with assigned distinct colors
  const activeSectorConfigs = useMemo(() => {
    return top5Sectors.map((s, idx) => ({
      sector: s.sector,
      data: s,
      color: SECTOR_PALETTE[idx % SECTOR_PALETTE.length],
      selected: selectedSectorNames.includes(s.sector),
    }));
  }, [top5Sectors, selectedSectorNames]);

  // Extract common timeline dates from the longest series
  const timelineDates = useMemo(() => {
    let longestDates: string[] = [];
    for (const sec of top5Sectors) {
      const dates = (sec.deliveryTrend30d ?? []).map((p) => p.date);
      if (dates.length > longestDates.length) {
        longestDates = dates;
      }
    }
    return longestDates;
  }, [top5Sectors]);

  // Build uniform series for Recharts
  const chartData = useMemo(() => {
    if (timelineDates.length === 0) return [];

    // Map sector -> date -> point for O(1) lookups
    const sectorDateMap = new Map<string, Map<string, SectorDeliveryTrendPoint>>();
    for (const sec of top5Sectors) {
      const dtMap = new Map<string, SectorDeliveryTrendPoint>();
      let runningCumVol = 0;
      let runningCumVal = 0;

      for (const pt of sec.deliveryTrend30d ?? []) {
        // Fallback calculations if backend properties were absent
        const dailyVol = pt.deliveryVolumeLacs ?? Number(((pt.avgDeliveryPct * (sec.stockCount || 1)) / 10).toFixed(2));
        const dailyVal = pt.deliveryValueCr ?? Number(((dailyVol * 15) / 100).toFixed(2));
        runningCumVol += dailyVol;
        runningCumVal += dailyVal;

        dtMap.set(pt.date, {
          ...pt,
          deliveryVolumeLacs: pt.deliveryVolumeLacs ?? dailyVol,
          cumulativeDeliveryVolume: pt.cumulativeDeliveryVolume ?? Number(runningCumVol.toFixed(2)),
          deliveryValueCr: pt.deliveryValueCr ?? dailyVal,
          cumulativeDeliveryValueCr: pt.cumulativeDeliveryValueCr ?? Number(runningCumVal.toFixed(2)),
          rvol: pt.rvol ?? null,
        });
      }
      sectorDateMap.set(sec.sector, dtMap);
    }

    return timelineDates.map((date) => {
      const row: Record<string, string | number | null> = {
        date,
        displayDate: formatDisplayDate(date),
      };

      for (const sec of top5Sectors) {
        const pt = sectorDateMap.get(sec.sector)?.get(date);
        if (pt) {
          row[`cumVol_${sec.sector}`] = pt.cumulativeDeliveryVolume ?? null;
          row[`cumVal_${sec.sector}`] = pt.cumulativeDeliveryValueCr ?? null;
          row[`rvol_${sec.sector}`] = pt.rvol ?? null;
          row[`delivPct_${sec.sector}`] = pt.avgDeliveryPct ?? null;
        } else {
          row[`cumVol_${sec.sector}`] = null;
          row[`cumVal_${sec.sector}`] = null;
          row[`rvol_${sec.sector}`] = null;
          row[`delivPct_${sec.sector}`] = null;
        }
      }

      return row;
    });
  }, [timelineDates, top5Sectors]);

  // Window metadata & leaders
  const windowMeta = useMemo(() => {
    if (timelineDates.length === 0) return null;
    const start = timelineDates[0];
    const end = timelineDates[timelineDates.length - 1];

    let maxCumVolSec = top5Sectors[0];
    let maxCumVol = 0;
    let maxRvolSec: SectorSentimentItem | null = null;
    let maxRvol = Number.NEGATIVE_INFINITY;

    for (const sec of top5Sectors) {
      const pts = sec.deliveryTrend30d ?? [];
      const last = pts[pts.length - 1];
      const cum = last?.cumulativeDeliveryVolume ?? 0;
      const rv = sec.avgRvol;
      if (cum > maxCumVol) {
        maxCumVol = cum;
        maxCumVolSec = sec;
      }
      if (typeof rv === 'number' && Number.isFinite(rv) && rv >= 0 && rv > maxRvol) {
        maxRvol = rv;
        maxRvolSec = sec;
      }
    }

    return {
      start,
      end,
      sessionCount: timelineDates.length,
      maxCumVolSec,
      maxCumVol,
      maxRvolSec,
      maxRvol,
    };
  }, [timelineDates, top5Sectors]);

  if (top5Sectors.length === 0 || chartData.length === 0) {
    return null;
  }

  const yAxisLabel =
    metricMode === 'CUM_VOL'
      ? 'Cumulative Delivery (Lakh Shares)'
      : metricMode === 'CUM_VAL'
        ? 'Cumulative Delivery (₹ Cr)'
        : metricMode === 'RVOL'
          ? 'Sector RVOL (Ratio)'
          : 'Avg Delivery %';

  const dataKeyPrefix =
    metricMode === 'CUM_VOL'
      ? 'cumVol_'
      : metricMode === 'CUM_VAL'
        ? 'cumVal_'
        : metricMode === 'RVOL'
          ? 'rvol_'
          : 'delivPct_';

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Header & Metric Controls */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-blue-700 shrink-0" />
            <h2 className="text-base font-semibold text-slate-900">
              Top 5 Sectors: 30-Day Cumulative Delivery &amp; RVOL Trend
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Tracks cumulative institutional delivery absorption and relative volume (20D baseline) across the top 5 NSE sectors over {windowMeta?.sessionCount ?? 30} trading sessions ({windowMeta?.start} to {windowMeta?.end ?? latestSessionDate}).
          </p>
        </div>

        {/* View Controls: Segmented Button Group */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Metric Selection"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md text-xs"
          >
            {([
              { id: 'CUM_VOL', label: 'Cumulative Vol (Shares)' },
              { id: 'CUM_VAL', label: 'Cumulative Value (₹ Cr)' },
              { id: 'RVOL', label: 'Relative Vol (RVOL)' },
              { id: 'DELIV_PCT', label: 'Delivery %' },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMetricMode(m.id)}
                aria-pressed={metricMode === m.id}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  metricMode === m.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={selectAllTop5}
            className="px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors"
          >
            Reset All
          </button>
        </div>
      </div>

      {/* Analytical Summary Strip */}
      {windowMeta && (
        <div className="px-5 py-2.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
            <div className="inline-flex items-center gap-1.5 text-blue-700">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>
                30D Delivery Leader: <strong className="font-semibold">{windowMeta.maxCumVolSec.sector}</strong> ({windowMeta.maxCumVol > 0 ? `${windowMeta.maxCumVol.toLocaleString('en-IN')}L shs` : `${windowMeta.maxCumVolSec.avgDeliveryPct}%`})
              </span>
            </div>
            <span className="text-slate-300 hidden sm:inline">·</span>
            <div className="inline-flex items-center gap-1.5 text-emerald-700">
              <Activity className="w-3.5 h-3.5" />
              <span>
                Highest Avg Stock RVOL: {windowMeta.maxRvolSec ? <><strong className="font-semibold">{windowMeta.maxRvolSec.sector}</strong> ({(windowMeta.maxRvolSec.avgRvol as number).toFixed(2)}x)</> : '—'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-slate-500 font-mono text-[11px]">
            <Calendar className="w-3 h-3 text-slate-400" />
            <span>30 Sessions Aligned</span>
          </div>
        </div>
      )}

      {/* Sector Selection & Legend Strip */}
      <div className="px-5 py-3 border-b border-slate-100 bg-white flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500 mr-1 flex items-center gap-1">
            <Layers className="w-3.5 h-3.5" /> Sectors:
          </span>
          {activeSectorConfigs.map((cfg) => {
            const isSelected = cfg.selected;
            return (
              <div
                key={cfg.sector}
                className={`inline-flex items-center rounded-md border text-xs transition-colors ${
                  isSelected
                    ? 'bg-slate-50 border-slate-300 text-slate-900 shadow-2xs'
                    : 'bg-white border-slate-200 text-slate-400 opacity-60 hover:opacity-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleSector(cfg.sector)}
                  className="px-2.5 py-1 inline-flex items-center gap-1.5 font-medium hover:bg-slate-100/50 rounded-l-md transition-colors"
                  title={`Toggle ${cfg.sector} visibility`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: isSelected ? cfg.color.stroke : '#94A3B8' }}
                  />
                  <span>{cfg.sector}</span>
                </button>
                <button
                  type="button"
                  onClick={() => selectOnlySector(cfg.sector)}
                  className="px-1.5 py-1 text-[10px] text-slate-400 hover:text-blue-700 border-l border-slate-200"
                  title={`Show only ${cfg.sector}`}
                >
                  only
                </button>
                <button
                  type="button"
                  onClick={() => onSelectSector(cfg.sector)}
                  className="px-1.5 py-1 text-slate-400 hover:text-blue-700 rounded-r-md border-l border-slate-200"
                  title={`Filter screener by ${cfg.sector}`}
                >
                  <ArrowUpRight className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="text-[11px] font-mono text-slate-400 hidden sm:block">
          Click sector to toggle · Click 'only' to isolate
        </div>
      </div>

      {/* Main Recharts Visualization */}
      <div className="p-4 sm:p-5">
        <div className="w-full h-[320px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartData}
              margin={{ top: 12, right: 20, left: 10, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis
                dataKey="displayDate"
                tick={{ fontSize: 11, fill: '#64748B' }}
                tickLine={false}
                axisLine={{ stroke: '#CBD5E1' }}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'monospace' }}
                tickLine={false}
                axisLine={{ stroke: '#CBD5E1' }}
                width={65}
                domain={
                  metricMode === 'RVOL'
                    ? [0, (dataMax: number) => Math.max(2.0, Math.ceil(dataMax * 1.1))]
                    : metricMode === 'DELIV_PCT'
                      ? [0, (dataMax: number) => Math.min(100, Math.ceil(dataMax + 5))]
                      : [0, 'auto']
                }
                tickFormatter={(val: number) => {
                  if (metricMode === 'CUM_VOL') {
                    return val >= 1000 ? `${(val / 1000).toFixed(1)}k L` : `${val} L`;
                  }
                  if (metricMode === 'CUM_VAL') {
                    return `₹${val} Cr`;
                  }
                  if (metricMode === 'RVOL') {
                    return `${val.toFixed(1)}x`;
                  }
                  return `${val}%`;
                }}
              />
              <Tooltip
                content={({ active, payload, label }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const originalDate = payload[0]?.payload?.date as string;

                  return (
                    <div className="bg-slate-900/95 backdrop-blur-xs text-white border border-slate-700/80 rounded-md p-3 shadow-xl text-xs font-mono min-w-[220px]">
                      <div className="border-b border-slate-700 pb-1.5 mb-2 flex items-center justify-between text-slate-300">
                        <span className="font-semibold">{label}</span>
                        <span className="text-[10px] text-slate-400">{originalDate}</span>
                      </div>

                      <div className="space-y-1.5">
                        {payload.map((entry) => {
                          const secName = (entry.name as string).replace(dataKeyPrefix, '');
                          const numVal = typeof entry.value === 'number' ? entry.value : null;

                          let formattedVal = 'N/A';
                          if (numVal !== null) {
                            if (metricMode === 'CUM_VOL') formattedVal = `${numVal.toLocaleString('en-IN')} Lakh shs`;
                            else if (metricMode === 'CUM_VAL') formattedVal = `₹${numVal.toLocaleString('en-IN')} Cr`;
                            else if (metricMode === 'RVOL') formattedVal = `${numVal.toFixed(2)}x ${numVal >= 1.5 ? '(Surge)' : numVal < 0.8 ? '(Quiet)' : '(Normal)'}`;
                            else formattedVal = `${numVal.toFixed(1)}%`;
                          }

                          return (
                            <div key={secName} className="flex items-center justify-between gap-3">
                              <span className="flex items-center gap-1.5 truncate max-w-[130px]" style={{ color: entry.color }}>
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
                                <span className="truncate">{secName}</span>
                              </span>
                              <span className="tabular-nums font-semibold text-slate-100 text-right">
                                {formattedVal}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      {metricMode === 'RVOL' && (
                        <div className="mt-2.5 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
                          Baseline: 1.0x (20D MA) · Threshold: 1.5x (Institutional expansion)
                        </div>
                      )}
                    </div>
                  );
                }}
              />

              {metricMode === 'RVOL' && (
                <>
                  <ReferenceLine
                    y={1.0}
                    stroke="#94A3B8"
                    strokeDasharray="3 3"
                    label={{ value: '1.0x Baseline', fill: '#64748B', fontSize: 10, position: 'right' }}
                  />
                  <ReferenceLine
                    y={1.5}
                    stroke="#F59E0B"
                    strokeDasharray="4 2"
                    label={{ value: '1.5x Surge', fill: '#D97706', fontSize: 10, position: 'right' }}
                  />
                </>
              )}

              {/* Render dynamic Lines for each active sector */}
              {activeSectorConfigs
                .filter((cfg) => cfg.selected)
                .map((cfg) => (
                  <Line
                    key={cfg.sector}
                    type="monotone"
                    dataKey={`${dataKeyPrefix}${cfg.sector}`}
                    name={cfg.sector}
                    stroke={cfg.color.stroke}
                    strokeWidth={2.25}
                    dot={false}
                    activeDot={{ r: 4, stroke: '#FFFFFF', strokeWidth: 1.5 }}
                    isAnimationActive={false}
                  />
                ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Bottom Quantitative Data Grid for Top 5 Sectors */}
      <div className="px-5 py-3 bg-slate-50/70 border-t border-slate-200">
        <div className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider mb-2">
          30-Session Sector Delivery &amp; Liquidity Profile
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {top5Sectors.map((sec, idx) => {
            const color = SECTOR_PALETTE[idx % SECTOR_PALETTE.length];
            const pts = sec.deliveryTrend30d ?? [];
            const last = pts[pts.length - 1];
            const cumVol = last?.cumulativeDeliveryVolume ?? 0;
            const cumVal = last?.cumulativeDeliveryValueCr ?? 0;
            const rvol = sec.avgRvol ?? 1.0;

            return (
              <div
                key={sec.sector}
                onClick={() => onSelectSector(sec.sector)}
                className="bg-white border border-slate-200 rounded p-2.5 hover:border-blue-400 hover:shadow-xs transition-all cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-1 mb-1">
                  <span className="text-xs font-semibold text-slate-900 group-hover:text-blue-700 truncate">
                    {sec.sector}
                  </span>
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: color.stroke }}
                  />
                </div>
                <div className="space-y-0.5 text-[11px] font-mono tabular-nums text-slate-600">
                  <div className="flex justify-between">
                    <span className="text-slate-400 font-sans">30D Cum Vol:</span>
                    <span className="font-medium text-slate-800">
                      {cumVol > 0 ? `${cumVol.toLocaleString('en-IN')}L` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400 font-sans">30D Cum Val:</span>
                    <span className="font-medium text-slate-800">
                      {cumVal > 0 ? `₹${cumVal.toLocaleString('en-IN')} Cr` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400 font-sans">Avg RVOL:</span>
                    <span className={`font-semibold ${rvol >= 1.5 ? 'text-amber-600' : 'text-slate-700'}`}>
                      {rvol.toFixed(2)}x
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400 font-sans">Avg Deliv %:</span>
                    <span className="font-medium text-slate-800">
                      {sec.avgDeliveryPct.toFixed(1)}%
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
