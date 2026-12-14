import React from 'react';
import type { SectorSentimentItem } from '../types/trading';
import { Compass, ShieldCheck, TrendingUp } from 'lucide-react';

interface SectorRsOutperformanceCardProps {
  sectors: SectorSentimentItem[];
  onSelectSector: (sector: string) => void;
}

export const SectorRsOutperformanceCard: React.FC<SectorRsOutperformanceCardProps> = ({
  sectors,
  onSelectSector,
}) => {
  // Filter outperformers with RS Ratio > 100, RS Momentum >= 100, and positive 1M return
  const outperformers = sectors.filter(
    (s) =>
      typeof s.rsRatio === 'number' &&
      s.rsRatio >= 100 &&
      typeof s.rsMomentum === 'number' &&
      s.rsMomentum >= 100 &&
      (s.sectorReturn1mPct ?? 0) > 0
  ).slice(0, 6);

  if (outperformers.length === 0) return null;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 shadow-sm space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-700" />
            Sector Relative Strength (RS) Outperformance Scanner
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Sectors outperforming the Nifty benchmark with RS Ratio &gt;= 100 and positive 1-month return.
          </p>
        </div>
        <span className="text-[11px] font-mono font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
          {outperformers.length} Outperforming Sectors
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {outperformers.map((sec) => (
          <div
            key={sec.sector}
            onClick={() => onSelectSector(sec.sector)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectSector(sec.sector);
              }
            }}
            className="bg-slate-50 hover:bg-blue-50/60 border border-slate-200 hover:border-blue-300 rounded-md p-3 cursor-pointer transition-colors space-y-2 group"
          >
            <div className="flex items-center justify-between font-mono">
              <span className="font-semibold text-slate-900 group-hover:text-blue-700 truncate pr-2">
                {sec.sector}
              </span>
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                +{sec.sectorReturn1mPct?.toFixed(1)}% 1M
              </span>
            </div>
            <div className="flex items-center justify-between text-xs font-mono text-slate-600">
              <span>RS Ratio: <strong className="text-slate-900">{sec.rsRatio?.toFixed(1)}</strong></span>
              <span>RS Mom: <strong className="text-slate-900">{sec.rsMomentum?.toFixed(1)}</strong></span>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1 border-t border-slate-200/80">
              <span>Breadth: {sec.breadthPct.toFixed(0)}%</span>
              <span className="text-blue-700 group-hover:underline">Filter Screener →</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
