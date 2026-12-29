import React, { useEffect, useState } from 'react';
import { ShieldAlert, RefreshCw, AlertTriangle, Layers } from 'lucide-react';
import { authFetch } from '../utils/authClient';
import { parseJsonResponseSafe, isValidPatternMemorySummaryResponse } from '../utils/safeJsonFetch';
import { patternMemoryFailureState } from '../utils/brainUiGuards';

export type PatternMemoryHorizon = 'T+5' | 'T+10' | 'T+21';
export type PatternMemoryRegime = 'NORMAL' | 'CAUTION_50_PCT' | 'UNKNOWN';
export type PatternMemoryOverextensionFlag = 'OVEREXTENDED_NO_CHASE' | 'OK' | 'UNAVAILABLE';
export type CatalystCacheBiasFlag = 'ROLLING_CACHE_BIASED' | 'PIT_VERIFIED' | 'UNAVAILABLE';
export type PatternClusterSampleFlag =
  | 'LOW_SAMPLE'
  | 'INSUFFICIENT_FOR_REVIEW'
  | 'READY_FOR_HUMAN_REVIEW';

export interface PatternMemoryClusterRow {
  clusterKey: string;
  horizon: PatternMemoryHorizon;
  regime: PatternMemoryRegime;
  quietAccumulation: boolean;
  climaxRvolFlag: boolean;
  overextensionFlag: PatternMemoryOverextensionFlag;
  catalystCacheBiasFlag: CatalystCacheBiasFlag;
  n: number;
  uniqueSymbolCount: number;
  winCount: number;
  slHitCount: number;
  flatCount: number;
  winRatePct: number | null;
  slHitRatePct: number | null;
  avgReturnPct: number | null;
  medianReturnPct: number | null;
  avgMaePct: number | null;
  sampleFlag: PatternClusterSampleFlag;
  biasWarning: string | null;
  autoPromoteBlocked: true;
  shadowCapPct: 50;
}

export interface PatternMemorySummaryResponse {
  readOnly: true;
  shadowOnly: true;
  autoBoostBlocked: true;
  neverAutoPromote: true;
  capPct: 50;
  horizonFilter: PatternMemoryHorizon | 'ALL';
  totalEntries: number;
  filteredEntries: number;
  lastUpdatedUtc: string | null;
  byHorizon: Record<
    PatternMemoryHorizon,
    {
      n: number;
      uniqueSymbolCount: number;
      winRatePct: number | null;
      slHitRatePct: number | null;
      avgReturnPct: number | null;
      sampleFlag: PatternClusterSampleFlag;
    }
  >;
  clusters: PatternMemoryClusterRow[];
}

export const PatternMemoryClusterCard: React.FC = () => {
  const [horizon, setHorizon] = useState<PatternMemoryHorizon>('T+21');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<PatternMemorySummaryResponse | null>(null);

  const loadSummary = async (targetHorizon: PatternMemoryHorizon) => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/brain/pattern-memory?horizon=${encodeURIComponent(targetHorizon)}&limit=10`);
      const data = await parseJsonResponseSafe<PatternMemorySummaryResponse>(res);
      if (!res.ok || !isValidPatternMemorySummaryResponse(data)) {
        throw new Error(`Invalid pattern memory summary response (${res.status})`);
      }
      setSummary(data);
    } catch (err) {
      const failure = patternMemoryFailureState(err instanceof Error ? err.message : String(err));
      setSummary(failure.summary);
      setError(failure.error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary(horizon);
  }, [horizon]);

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white shadow-sm">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Pattern Memory <span className="text-xs font-normal text-slate-500">(Shadow Only · Read-Only)</span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Historical outcome attribution clusters · {summary?.filteredEntries ?? 0} resolved entries
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-mono font-bold text-amber-800 whitespace-nowrap">
            <ShieldAlert className="h-3 w-3 shrink-0" /> [autoBoostBlocked: true]
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-mono font-bold text-rose-800 whitespace-nowrap">
            [autoPromoteBlocked: true]
          </span>
          <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-mono font-semibold text-slate-700 whitespace-nowrap">
            SHADOW_UNVERIFIED &lt;= 50%
          </span>
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            {(['T+5', 'T+10', 'T+21'] as PatternMemoryHorizon[]).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHorizon(h)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  horizon === h
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {h}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void loadSummary(horizon)}
            disabled={loading}
            className="rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50"
            title="Refresh Pattern Memory"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {loading && !summary ? (
        <div className="py-8 text-center text-xs text-slate-500">Loading pattern clusters...</div>
      ) : summary && summary.clusters.length > 0 ? (
        <>
          {/* Mobile Cards (md:hidden) */}
          <div className="md:hidden divide-y divide-slate-100 rounded-lg border border-slate-200 overflow-hidden">
            {summary.clusters.slice(0, 10).map((c) => {
              const isQuietClean =
                c.quietAccumulation && !c.climaxRvolFlag && c.overextensionFlag === 'OK';
              const isExhaustionTrap =
                c.climaxRvolFlag || c.overextensionFlag === 'OVEREXTENDED_NO_CHASE';
              const isBiased = c.catalystCacheBiasFlag === 'ROLLING_CACHE_BIASED';

              const cardBg = isQuietClean
                ? 'bg-emerald-50/40'
                : isExhaustionTrap
                ? 'bg-rose-50/30'
                : 'bg-white';

              return (
                <div key={`m-${c.clusterKey}`} className={`p-3 space-y-2 ${cardBg}`}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] font-semibold text-slate-900 break-all">
                      {c.clusterKey}
                    </span>
                    {c.quietAccumulation && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        QUIET
                      </span>
                    )}
                    {c.climaxRvolFlag && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                        CLIMAX RVOL
                      </span>
                    )}
                    {c.overextensionFlag === 'OVEREXTENDED_NO_CHASE' && (
                      <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                        OVEREXTENDED_NO_CHASE
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-[11px] font-mono tabular-nums bg-white/80 rounded border border-slate-100 px-2 py-1.5">
                    <div>
                      <span className="block font-sans text-[9px] text-slate-400">n</span>
                      <span className="font-semibold text-slate-900">{c.n}</span>
                    </div>
                    <div>
                      <span className="block font-sans text-[9px] text-slate-400">Symbols</span>
                      <span className="font-semibold text-slate-900">{c.uniqueSymbolCount}</span>
                    </div>
                    <div>
                      <span className="block font-sans text-[9px] text-slate-400">Win%</span>
                      <span className="font-bold text-slate-900">
                        {c.winRatePct !== null ? `${c.winRatePct}%` : 'N/A'}
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[9px] text-slate-400">MAE≤-7%</span>
                      <span className="font-semibold text-rose-700">
                        {c.slHitRatePct !== null ? `${c.slHitRatePct}%` : 'N/A'}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="block font-sans text-[9px] text-slate-400">Avg</span>
                      <span className={(c.avgReturnPct ?? 0) >= 0 ? 'font-bold text-emerald-700' : 'font-bold text-rose-700'}>
                        {c.avgReturnPct !== null ? `${c.avgReturnPct >= 0 ? '+' : ''}${c.avgReturnPct}%` : 'N/A'}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isBiased && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                        [LOW_SAMPLE · BIASED]
                      </span>
                    )}
                    {c.uniqueSymbolCount < 20 && !isBiased && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                        [LOW_SAMPLE]
                      </span>
                    )}
                    {c.sampleFlag === 'READY_FOR_HUMAN_REVIEW' && !isBiased && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        READY_FOR_HUMAN_REVIEW
                      </span>
                    )}
                    {c.sampleFlag === 'INSUFFICIENT_FOR_REVIEW' && !isBiased && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                        INSUFFICIENT
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table (hidden md:block) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-600">
                  <th className="px-3 py-2">Cluster Signature</th>
                <th className="px-3 py-2 text-center">n</th>
                <th className="px-3 py-2 text-center">Symbols</th>
                <th className="px-3 py-2 text-center">Win%</th>
                <th className="px-3 py-2 text-center">MAE≤-7%</th>
                <th className="px-3 py-2 text-right">Avg / Med</th>
                <th className="px-3 py-2">Status Flag</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {summary.clusters.slice(0, 10).map((c) => {
                const isQuietClean =
                  c.quietAccumulation && !c.climaxRvolFlag && c.overextensionFlag === 'OK';
                const isExhaustionTrap =
                  c.climaxRvolFlag || c.overextensionFlag === 'OVEREXTENDED_NO_CHASE';
                const isBiased = c.catalystCacheBiasFlag === 'ROLLING_CACHE_BIASED';

                let rowBg = 'hover:bg-slate-50/60';
                if (isQuietClean) {
                  rowBg = 'bg-emerald-50/40 hover:bg-emerald-50/70';
                } else if (isExhaustionTrap) {
                  rowBg = 'bg-rose-50/30 hover:bg-rose-50/60';
                }

                return (
                  <tr key={c.clusterKey} className={`transition-colors ${rowBg}`}>
                    <td className="px-3 py-2.5 font-medium text-slate-900">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px]">{c.clusterKey}</span>
                        {c.quietAccumulation && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            QUIET
                          </span>
                        )}
                        {c.climaxRvolFlag && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            CLIMAX RVOL
                          </span>
                        )}
                        {c.overextensionFlag === 'OVEREXTENDED_NO_CHASE' && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                            OVEREXTENDED
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-center font-semibold">{c.n}</td>
                    <td className="px-3 py-2.5 text-center font-semibold" title="Distinct symbols used for the sample-quality gate">{c.uniqueSymbolCount}</td>
                    <td className="px-3 py-2.5 text-center font-bold text-slate-900">
                      {c.winRatePct !== null ? `${c.winRatePct}%` : 'N/A'}
                    </td>
                    <td className="px-3 py-2.5 text-center font-semibold text-rose-700">
                      {c.slHitRatePct !== null ? `${c.slHitRatePct}%` : 'N/A'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-[11px]">
                      <span className={(c.avgReturnPct ?? 0) >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                        {c.avgReturnPct !== null ? `${c.avgReturnPct >= 0 ? '+' : ''}${c.avgReturnPct}%` : 'N/A'}
                      </span>
                      <span className="text-slate-400"> / </span>
                      <span className={(c.medianReturnPct ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                        {c.medianReturnPct !== null ? `${c.medianReturnPct >= 0 ? '+' : ''}${c.medianReturnPct}%` : 'N/A'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {isBiased && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            [LOW_SAMPLE · BIASED]
                          </span>
                        )}
                        {c.uniqueSymbolCount < 20 && !isBiased && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            [LOW_SAMPLE]
                          </span>
                        )}
                        {c.sampleFlag === 'READY_FOR_HUMAN_REVIEW' && !isBiased && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            READY FOR REVIEW
                          </span>
                        )}
                        {c.sampleFlag === 'INSUFFICIENT_FOR_REVIEW' && !isBiased && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            INSUFFICIENT
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      ) : (
        <div className="py-8 text-center text-xs text-slate-500">
          No pattern memory entries found for {horizon}. Run EOD Brain Sync or ingest pattern memory.
        </div>
      )}
    </div>
  );
};
