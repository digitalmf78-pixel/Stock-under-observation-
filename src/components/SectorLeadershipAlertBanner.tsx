import React from 'react';
import type { SectorSentimentItem } from '../types/trading';
import { Sparkles, TrendingUp, Zap } from 'lucide-react';

interface SectorLeadershipAlertBannerProps {
  sectors: SectorSentimentItem[];
  onSelectSector: (sector: string) => void;
}

export const SectorLeadershipAlertBanner: React.FC<SectorLeadershipAlertBannerProps> = ({
  sectors,
  onSelectSector,
}) => {
  // Find sectors transitioning into LEADING or showing surging turnover shift & rank jump
  const leaders = sectors.filter(
    (s) =>
      s.regime === 'LEADING' &&
      ((s.turnoverShareShiftPp ?? 0) > 0.2 || (s.rankDelta ?? 0) >= 2 || (s.rsMomentum ?? 0) >= 102)
  ).slice(0, 3);

  if (leaders.length === 0) return null;

  return (
    <div className="bg-gradient-to-r from-emerald-900 via-slate-900 to-blue-950 text-white rounded-lg p-4 sm:p-5 shadow-sm border border-emerald-500/30">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-emerald-400 font-bold">
            <Zap className="w-4 h-4 text-emerald-400 fill-emerald-400 shrink-0" />
            <span>Smart Money Flow &amp; Leadership Rotation Alert</span>
          </div>
          <p className="text-xs text-slate-300">
            Leading sectors flagged by turnover-share shift, estimated rank change or relative-strength momentum. These indicators alone do not establish institutional accumulation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {leaders.map((sec) => (
            <button
              key={sec.sector}
              type="button"
              onClick={() => onSelectSector(sec.sector)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/10 hover:bg-white/20 border border-white/20 rounded-md text-xs font-mono transition-colors text-left"
            >
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="font-semibold text-slate-100">{sec.sector}</span>
              <span className="text-[10px] text-emerald-300 bg-emerald-500/20 px-1 py-0.5 rounded">
                Score {sec.rotationScore}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
