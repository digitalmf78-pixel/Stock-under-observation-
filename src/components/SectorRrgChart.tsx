import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Cell,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { ArrowDownRight, ArrowUpRight, Compass, Minus } from 'lucide-react';
import type { RrgQuadrant, SectorSentimentItem } from '../types/trading';

interface SectorRrgChartProps {
  sectors: SectorSentimentItem[];
  latestSessionDate: string;
  onSelectSector: (sector: string) => void;
}

type RrgFilterMode = 'ALL' | RrgQuadrant;

const QUADRANT_COLOR: Record<RrgQuadrant, string> = {
  LEADING: '#16a34a',
  IMPROVING: '#2563eb',
  WEAKENING: '#d97706',
  LAGGING: '#dc2626',
};

const QUADRANT_TEXT_CLASS: Record<RrgQuadrant, string> = {
  LEADING: 'text-emerald-700 font-semibold',
  IMPROVING: 'text-blue-700 font-semibold',
  WEAKENING: 'text-amber-700 font-semibold',
  LAGGING: 'text-rose-700 font-semibold',
};

const QUADRANT_LABEL: Record<RrgQuadrant, string> = {
  LEADING: 'Leading',
  IMPROVING: 'Improving',
  WEAKENING: 'Weakening',
  LAGGING: 'Lagging',
};

interface RrgPlotPoint {
  sector: string;
  mappedIndexName: string | null;
  rsRatio: number;
  rsMomentum: number;
  quadrant: RrgQuadrant;
  turnoverSharePct: number | null;
  turnoverShareShiftPp: number | null;
  sectorReturn1mPct: number | null;
  rankCurrent: number | null;
  rankDelta: number | null;
  rotationScore: number;
  tier1Plus2: number;
  trailCount: number;
  zSize: number;
}

export const SectorRrgChart: React.FC<SectorRrgChartProps> = ({
  sectors,
  latestSessionDate,
  onSelectSector,
}) => {
  const [quadrantFilter, setQuadrantFilter] = useState<RrgFilterMode>('ALL');
  const [hoveredSector, setHoveredSector] = useState<string | null>(null);

  const rrgPoints = useMemo<RrgPlotPoint[]>(() => {
    return sectors
      .filter(
        (s) =>
          typeof s.rsRatio === 'number' &&
          Number.isFinite(s.rsRatio) &&
          typeof s.rsMomentum === 'number' &&
          Number.isFinite(s.rsMomentum)
      )
      .map((s) => {
        const rsRatio = Number(s.rsRatio!.toFixed(2));
        const rsMomentum = Number(s.rsMomentum!.toFixed(2));
        const inferredQuad: RrgQuadrant =
          s.rrgQuadrant ??
          (rsRatio >= 100 && rsMomentum >= 100
            ? 'LEADING'
            : rsRatio < 100 && rsMomentum >= 100
              ? 'IMPROVING'
              : rsRatio >= 100 && rsMomentum < 100
                ? 'WEAKENING'
                : 'LAGGING');
        const share = typeof s.turnoverSharePct === 'number' && Number.isFinite(s.turnoverSharePct) ? s.turnoverSharePct : null;
        return {
          sector: s.sector,
          mappedIndexName: s.mappedIndexName ?? null,
          rsRatio,
          rsMomentum,
          quadrant: inferredQuad,
          turnoverSharePct: share,
          turnoverShareShiftPp:
            typeof s.turnoverShareShiftPp === 'number' && Number.isFinite(s.turnoverShareShiftPp)
              ? s.turnoverShareShiftPp
              : null,
          sectorReturn1mPct:
            typeof s.sectorReturn1mPct === 'number' && Number.isFinite(s.sectorReturn1mPct)
              ? s.sectorReturn1mPct
              : null,
          rankCurrent: s.rankCurrent ?? null,
          rankDelta: s.rankDelta ?? null,
          rotationScore: s.rotationScore,
          tier1Plus2: s.tier1Count + s.tier2Count,
          trailCount: s.rrgTrail?.length ?? 0,
          zSize: share === null ? 80 : Math.max(80, Math.min(480, Math.round(share * 22))),
        };
      });
  }, [sectors]);

  const filteredPoints = useMemo(() => {
    if (quadrantFilter === 'ALL') return rrgPoints;
    return rrgPoints.filter((p) => p.quadrant === quadrantFilter);
  }, [rrgPoints, quadrantFilter]);

  const sortedRows = useMemo(() => {
    const base =
      quadrantFilter === 'ALL'
        ? sectors
        : sectors.filter((s) => s.rrgQuadrant === quadrantFilter);
    return [...base].sort((a, b) => {
      const ra = a.rankCurrent ?? 999;
      const rb = b.rankCurrent ?? 999;
      if (ra !== rb) return ra - rb;
      return b.rotationScore - a.rotationScore;
    });
  }, [sectors, quadrantFilter]);

  const axisBounds = useMemo(() => {
    if (rrgPoints.length === 0) {
      return { xMin: 94, xMax: 106, yMin: 94, yMax: 106 };
    }
    const maxDx = Math.max(
      4,
      ...rrgPoints.map((p) => Math.abs(p.rsRatio - 100) + 1.5)
    );
    const maxDy = Math.max(
      4,
      ...rrgPoints.map((p) => Math.abs(p.rsMomentum - 100) + 1.5)
    );
    const dx = Math.ceil(Math.min(20, maxDx));
    const dy = Math.ceil(Math.min(20, maxDy));
    return {
      xMin: 100 - dx,
      xMax: 100 + dx,
      yMin: 100 - dy,
      yMax: 100 + dy,
    };
  }, [rrgPoints]);

  const quadrantCounts = useMemo(() => {
    const counts: Record<RrgQuadrant, number> = {
      LEADING: 0,
      IMPROVING: 0,
      WEAKENING: 0,
      LAGGING: 0,
    };
    for (const p of rrgPoints) {
      counts[p.quadrant] += 1;
    }
    return counts;
  }, [rrgPoints]);

  if (sectors.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-6 text-center text-xs text-slate-500">
        Sector RRG &amp; Capital Flow data is not available yet. Sync Bhavcopy history to compute relative rotation vs Nifty 50.
      </section>
    );
  }

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Compass className="w-4 h-4 text-blue-700 shrink-0" />
            <span>Relative Rotation Graph (RRG vs Nifty 50 · {latestSessionDate})</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Maps JdK-style RS-Ratio (trend vs Nifty 50) against RS-Momentum (rate of leadership change) and 5D vs 20D turnover share shift. The 1W rank change is an estimate, not a recorded historical rank.
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md self-start lg:self-auto">
          {(
            [
              { key: 'ALL', label: `All (${rrgPoints.length})` },
              { key: 'LEADING', label: `Leading (${quadrantCounts.LEADING})` },
              { key: 'IMPROVING', label: `Improving (${quadrantCounts.IMPROVING})` },
              { key: 'WEAKENING', label: `Weakening (${quadrantCounts.WEAKENING})` },
              { key: 'LAGGING', label: `Lagging (${quadrantCounts.LAGGING})` },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setQuadrantFilter(opt.key)}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                quadrantFilter === opt.key
                  ? 'bg-white text-slate-900 font-medium shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
        {/* Left: 4-Quadrant Interactive RRG Scatter Plot */}
        <div className="xl:col-span-5 p-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 mb-2">
            <span>
              <strong className="text-blue-700">Top-Left:</strong> Improving (Early Rotation)
              <span className="mx-1.5" aria-hidden="true">·</span>
              <strong className="text-emerald-700">Top-Right:</strong> Leading
            </span>
            <span>Click any point to filter Screener</span>
          </div>

          <div className="h-[340px] w-full">
            {filteredPoints.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 14, right: 16, bottom: 18, left: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <ReferenceArea
                    x1={100}
                    x2={axisBounds.xMax}
                    y1={100}
                    y2={axisBounds.yMax}
                    fill="#16a34a"
                    fillOpacity={0.04}
                  />
                  <ReferenceArea
                    x1={axisBounds.xMin}
                    x2={100}
                    y1={100}
                    y2={axisBounds.yMax}
                    fill="#2563eb"
                    fillOpacity={0.04}
                  />
                  <ReferenceArea
                    x1={100}
                    x2={axisBounds.xMax}
                    y1={axisBounds.yMin}
                    y2={100}
                    fill="#d97706"
                    fillOpacity={0.04}
                  />
                  <ReferenceArea
                    x1={axisBounds.xMin}
                    x2={100}
                    y1={axisBounds.yMin}
                    y2={100}
                    fill="#dc2626"
                    fillOpacity={0.04}
                  />
                  <XAxis
                    type="number"
                    dataKey="rsRatio"
                    name="RS-Ratio"
                    domain={[axisBounds.xMin, axisBounds.xMax]}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    label={{
                      value: 'RS-Ratio vs Nifty 50 (Baseline 100)',
                      position: 'insideBottom',
                      offset: -10,
                      style: { fontSize: 11, fill: '#475569' },
                    }}
                  />
                  <YAxis
                    type="number"
                    dataKey="rsMomentum"
                    name="RS-Momentum"
                    domain={[axisBounds.yMin, axisBounds.yMax]}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    width={42}
                    label={{
                      value: 'RS-Mom',
                      angle: -90,
                      position: 'insideLeft',
                      style: { fontSize: 11, fill: '#475569' },
                    }}
                  />
                  <ZAxis type="number" dataKey="zSize" range={[80, 420]} />
                  <ReferenceLine x={100} stroke="#64748b" strokeDasharray="4 4" />
                  <ReferenceLine y={100} stroke="#64748b" strokeDasharray="4 4" />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const pt = payload[0].payload as RrgPlotPoint;
                      return (
                        <div className="bg-slate-900 text-white px-3 py-2 rounded-md text-xs space-y-1 max-w-[240px]">
                          <div className="font-semibold flex items-center justify-between gap-2">
                            <span>{pt.sector}</span>
                            <span className="font-mono text-[11px]">{QUADRANT_LABEL[pt.quadrant]}</span>
                          </div>
                          {pt.mappedIndexName && (
                            <div className="text-[11px] text-slate-300">{pt.mappedIndexName}</div>
                          )}
                          <div className="font-mono tabular-nums text-[11px] text-slate-200">
                            RS-Ratio {pt.rsRatio.toFixed(2)} · RS-Mom {pt.rsMomentum.toFixed(2)}
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-300">
                            1M: {pt.sectorReturn1mPct !== null ? `${pt.sectorReturn1mPct >= 0 ? '+' : ''}${pt.sectorReturn1mPct.toFixed(1)}%` : 'N/A'}
                            {' · '}
                            Share: {pt.turnoverSharePct === null ? 'N/A' : `${pt.turnoverSharePct.toFixed(1)}%`}
                            {pt.turnoverShareShiftPp !== null
                              ? ` (${pt.turnoverShareShiftPp >= 0 ? '+' : ''}${pt.turnoverShareShiftPp.toFixed(2)}pp)`
                              : ''}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter
                    data={filteredPoints}
                    onClick={(pointData) => {
                      const pt = (pointData as unknown as { payload?: RrgPlotPoint; sector?: string }) || {};
                      const sectorName = pt.payload?.sector ?? pt.sector;
                      if (sectorName) onSelectSector(sectorName);
                    }}
                    onMouseEnter={(pointData) => {
                      const pt = (pointData as unknown as { payload?: RrgPlotPoint; sector?: string }) || {};
                      const sectorName = pt.payload?.sector ?? pt.sector;
                      if (sectorName) setHoveredSector(sectorName);
                    }}
                    onMouseLeave={() => setHoveredSector(null)}
                    style={{ cursor: 'pointer' }}
                  >
                    {filteredPoints.map((entry) => (
                      <Cell
                        key={entry.sector}
                        fill={QUADRANT_COLOR[entry.quadrant]}
                        fillOpacity={hoveredSector && hoveredSector !== entry.sector ? 0.4 : 0.85}
                        stroke={hoveredSector === entry.sector ? '#0f172a' : '#ffffff'}
                        strokeWidth={hoveredSector === entry.sector ? 2 : 1}
                      />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                {quadrantFilter === 'ALL' ? 'RRG unavailable: insufficient aligned sector and Nifty 50 history.' : `No verified sectors in ${QUADRANT_LABEL[quadrantFilter]} quadrant right now.`}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-2 border-t border-slate-100">
            <span>
              <strong className="text-rose-700">Bottom-Left:</strong> Lagging
              <span className="mx-1.5" aria-hidden="true">·</span>
              <strong className="text-amber-700">Bottom-Right:</strong> Weakening
            </span>
            <span>Bubble size = NSE turnover share % (minimum marker if unavailable)</span>
          </div>
        </div>

        {/* Right: Sector Rank Delta, Turnover Share Shift & RRG Breakdown */}
        <div className="xl:col-span-7 overflow-auto max-h-[430px]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="py-2.5 px-3 whitespace-nowrap">Rank / Est. 1W Δ</th>
                <th className="py-2.5 px-3">Sector</th>
                <th className="py-2.5 px-3 whitespace-nowrap">RRG Phase</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">RS Ratio / Mom</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">1M Ret</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Turnover Share</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">T1 / T2</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedRows.map((sec) => {
                const quad = typeof sec.rsRatio === 'number' && Number.isFinite(sec.rsRatio) &&
                  typeof sec.rsMomentum === 'number' && Number.isFinite(sec.rsMomentum)
                  ? sec.rrgQuadrant : undefined;
                const delta = sec.rankDelta ?? null;
                const shift = sec.turnoverShareShiftPp ?? null;
                const ret1m = sec.sectorReturn1mPct ?? null;
                return (
                  <tr
                    key={`rrg-row-${sec.sector}`}
                    onClick={() => onSelectSector(sec.sector)}
                    onMouseEnter={() => setHoveredSector(sec.sector)}
                    onMouseLeave={() => setHoveredSector(null)}
                    className={`cursor-pointer transition-colors ${
                      hoveredSector === sec.sector ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-slate-900">
                        #{sec.rankCurrent ?? '—'}
                      </span>
                      {delta !== null && (
                        <span
                          className={`ml-1.5 inline-flex items-center text-[11px] font-medium ${
                            delta > 0
                              ? 'text-emerald-700'
                              : delta < 0
                                ? 'text-rose-700'
                                : 'text-slate-400'
                          }`}
                        >
                          {delta > 0 ? (
                            <ArrowUpRight className="w-3 h-3" />
                          ) : delta < 0 ? (
                            <ArrowDownRight className="w-3 h-3" />
                          ) : (
                            <Minus className="w-3 h-3" />
                          )}
                          {delta > 0 ? `+${delta}` : delta}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-900 hover:text-blue-700">
                        {sec.sector}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {sec.mappedIndexName ?? 'Composite NSE Universe'} · Score{' '}
                        <span className="font-mono tabular-nums text-slate-700">{sec.rotationScore}</span>
                      </div>
                    </td>
                    <td className={`py-2 px-3 whitespace-nowrap ${quad ? QUADRANT_TEXT_CLASS[quad] : "text-slate-500"}`}>
                      {quad ? QUADRANT_LABEL[quad] : 'N/A'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">
                      {typeof sec.rsRatio === 'number' ? sec.rsRatio.toFixed(1) : '—'}
                      <span className="text-slate-400"> / </span>
                      {typeof sec.rsMomentum === 'number' ? sec.rsMomentum.toFixed(1) : '—'}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap font-medium ${
                        (ret1m ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {ret1m !== null ? `${ret1m >= 0 ? '+' : ''}${ret1m.toFixed(1)}%` : '—'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="text-slate-900 font-medium">
                        {typeof sec.turnoverSharePct === 'number'
                          ? `${sec.turnoverSharePct.toFixed(1)}%`
                          : '—'}
                      </div>
                      {shift !== null && (
                        <div
                          className={`text-[10px] ${
                            shift >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {shift >= 0 ? '+' : ''}
                          {shift.toFixed(2)}pp (5D/20D)
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">
                      <span className="font-semibold text-slate-900">{sec.tier1Count}</span>
                      <span className="text-slate-400"> / </span>
                      <span>{sec.tier2Count}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
