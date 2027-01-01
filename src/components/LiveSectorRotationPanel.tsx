import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertCircle, Clock, RefreshCw } from 'lucide-react';
import { sectorSnapshotLabel } from '../utils/sectorSnapshot';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import type { LiveSectorRotationResponse, RrgQuadrant } from '../types/trading';

interface LiveSectorRotationPanelProps {
  onSelectSector: (sector: string) => void;
  onSelectSymbol: (symbol: string) => void;
  onDataLoaded?: (data: LiveSectorRotationResponse | null) => void;
}

function formatIstTimeHhMm(utcIso: string | null | undefined): string | null {
  if (!utcIso) return null;
  const parsed = Date.parse(utcIso);
  if (!Number.isFinite(parsed)) return null;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Kolkata',
    }).format(new Date(parsed));
  } catch {
    return null;
  }
}

const RRG_TEXT: Record<RrgQuadrant, string> = {
  LEADING: 'text-emerald-700 font-medium',
  IMPROVING: 'text-blue-700 font-medium',
  WEAKENING: 'text-amber-700 font-medium',
  LAGGING: 'text-rose-700 font-medium',
};

export const LiveSectorRotationPanel: React.FC<LiveSectorRotationPanelProps> = ({
  onSelectSector,
  onSelectSymbol,
  onDataLoaded,
}) => {
  const [data, setData] = useState<LiveSectorRotationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latestRequest = useRef(0);

  const loadLiveRotation = useCallback(async (forceRefresh = false) => {
    const request = ++latestRequest.current;
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading((prev) => prev || !data);
    }
    setError(null);
    try {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        '/api/sector-rotation/live',
        forceRefresh
      );
      const res = useAdminAuth ? await authFetch(url) : await fetch(url);
      const json = await parseJsonResponseSafe<LiveSectorRotationResponse>(res);
      if (request !== latestRequest.current) return;
      setData(json);
      onDataLoaded?.(json);
    } catch (err) {
      if (request !== latestRequest.current) return;
      setData(null);
      onDataLoaded?.(null);
      setError((err as Error).message || 'Unable to load live sectoral feed');
    } finally {
      if (request === latestRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [data, onDataLoaded]);

  useEffect(() => {
    void loadLiveRotation(false);
    return () => { latestRequest.current++; };
    // Initial mount load only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoPoll || !data?.isMarketLive) return;
    const id = window.setInterval(() => {
      void loadLiveRotation(false);
    }, 60_000);
    return () => window.clearInterval(id);
  }, [autoPoll, data?.isMarketLive, loadLiveRotation]);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-700 shrink-0" />
            <span>Live Sectoral Indices &amp; Intraday Pace Rotation</span>
          </h2>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 mt-1">
            {data ? (
              <>
                <span className="font-medium text-slate-700">{data.sessionLabel}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Nifty 50:{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {data.nifty50.lastPrice !== null
                      ? data.nifty50.lastPrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })
                      : 'Unavailable'}
                  </strong>
                  {data.nifty50.changePct !== null && (
                    <span
                      className={`ml-1 font-mono tabular-nums font-semibold ${
                        data.nifty50.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      ({data.nifty50.changePct >= 0 ? '+' : ''}
                      {data.nifty50.changePct.toFixed(2)}%)
                    </span>
                  )}
                </span>
                {data.lastMarketDateIst && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">Ref: {data.lastMarketDateIst}</span>
                  </>
                )}
              </>
            ) : (
              <span>{error ? 'Sector feed unavailable' : 'Fetching NSE and Yahoo sector indices…'}</span>
            )}
          </div>
          {data && Array.isArray(data.items) && data.items.length > 0 && (() => {
            const withChange = data.items.filter((x) => x.available && typeof x.changePct === 'number' && Number.isFinite(x.changePct));
            const sortedByChg = [...withChange].sort((a, b) => (b.changePct ?? -999) - (a.changePct ?? -999));
            const gainer = sortedByChg.find(item => item.changePct! > 0);
            const decliner = sortedByChg.reverse().find(item => item.changePct! < 0);
            const isLiveFeed = Boolean(data.available && data.isMarketLive);
            const hhmmIst = formatIstTimeHhMm(data.fetchedAtUtc);
            return (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums">
                <span className="inline-flex items-center gap-1 font-sans font-semibold text-slate-700">
                  Index moves
                </span>
                {gainer && (
                  <span className="text-emerald-700 font-bold">
                    ▲ {gainer.sector} ({gainer.changePct !== null ? `${gainer.changePct >= 0 ? '+' : ''}${gainer.changePct.toFixed(2)}%` : 'N/A'})
                  </span>
                )}
                {decliner && (
                  <span className="text-rose-700 font-bold">
                    ▼ {decliner.sector} ({decliner.changePct !== null ? `${decliner.changePct >= 0 ? '+' : ''}${decliner.changePct.toFixed(2)}%` : 'N/A'})
                  </span>
                )}
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${isLiveFeed ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}`}>
                  {sectorSnapshotLabel(data)}{isLiveFeed && hhmmIst ? ` · fetched ${hhmmIst} IST` : ''}
                </span>
              </div>
            );
          })()}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {data?.isMarketLive && (
            <button
              type="button"
              onClick={() => setAutoPoll((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                autoPoll
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>{autoPoll ? 'Auto Poll: 60s On' : 'Auto Poll (60s)'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadLiveRotation(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Syncing Live...' : 'Refresh Live Feed'}</span>
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="p-6 space-y-2">
          {[1, 2, 3, 4].map((row) => (
            <div key={row} className="h-9 bg-slate-100 rounded animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-800 bg-rose-50/40">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadLiveRotation(true)}
            className="px-3 py-1.5 font-medium bg-rose-700 text-white rounded-md hover:bg-rose-800 whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500">
          {data?.note || 'Live sectoral feed is currently DATA NOT AVAILABLE from upstream providers.'}
        </div>
      ) : (
        <>
          {data.status !== 'OK' && (
            <div className="px-5 py-2 border-b border-slate-200 bg-amber-50/60 text-xs text-amber-900">
              {data.note}
            </div>
          )}

          {/* Mobile Stacked Cards (md:hidden) */}
          <div className="md:hidden divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
            {data.items.slice(0, 24).map((item) => {
              const hasSample = item.universeSampleCount > 0;
              return (
                <div key={`m-lsr-${item.sector}`} className="p-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectSector(item.sector)}
                        className="text-left text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline truncate block max-w-full"
                      >
                        {item.sector}
                      </button>
                      <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-x-1.5">
                        <span className="truncate">{item.indexName}</span>
                        <span>·</span>
                        {item.rrgQuadrant ? (
                          <span className={RRG_TEXT[item.rrgQuadrant]}>{item.rrgQuadrant}</span>
                        ) : (
                          <span>EOD</span>
                        )}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div
                        className={`text-xs font-bold ${
                          item.changePct === null
                            ? 'text-slate-400'
                            : item.changePct >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {item.changePct !== null
                          ? `${item.changePct >= 0 ? '+' : ''}${item.changePct.toFixed(2)}%`
                          : 'N/A'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        vs N50:{' '}
                        <span
                          className={
                            item.relativeToNiftyPct === null
                              ? 'text-slate-400'
                              : item.relativeToNiftyPct >= 0
                              ? 'text-emerald-700 font-semibold'
                              : 'text-rose-700 font-semibold'
                          }
                        >
                          {item.relativeToNiftyPct !== null
                            ? `${item.relativeToNiftyPct >= 0 ? '+' : ''}${item.relativeToNiftyPct.toFixed(2)}%`
                            : '—'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[10px] font-mono tabular-nums bg-slate-50 border border-slate-100 rounded px-2 py-1.5">
                    <div>
                      <span className="text-slate-400 font-sans block">Leader</span>
                      <span className="font-bold text-slate-900">{item.liveLeaderScore ?? '—'}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 font-sans block">Pace RVOL</span>
                      <span className="font-semibold text-slate-800">
                        {item.universeAvgPaceRvol !== null ? `${item.universeAvgPaceRvol.toFixed(2)}x` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 font-sans block">Breadth</span>
                      <span className="font-semibold text-slate-800">
                        {hasSample ? `${item.universeLiveAdvancers}↑/${item.universeLiveDecliners}↓` : '—'}
                      </span>
                    </div>
                  </div>
                  {item.topLiveMovers.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-mono tabular-nums">
                      <span className="text-slate-400 font-sans">Movers:</span>
                      {item.topLiveMovers.map((m) => (
                        <button
                          key={`m-${item.sector}-${m.symbol}`}
                          type="button"
                          onClick={() => onSelectSymbol(m.symbol)}
                          className="text-blue-700 hover:underline whitespace-nowrap"
                        >
                          <span className="font-semibold">{m.symbol}</span>{' '}
                          <span className={m.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                            {m.changePct >= 0 ? '+' : ''}
                            {m.changePct.toFixed(1)}%
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto max-h-[420px]">
            <table className="w-full text-left border-collapse text-xs min-w-[780px]">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="py-2.5 px-3">Sector</th>
                  <th className="py-2.5 px-3">NSE Benchmark</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Index %</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">vs Nifty</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Live Universe</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Pace RVOL</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Leader Score</th>
                  <th className="py-2.5 px-3">Top Live Movers</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((item) => {
                  const hasSample = item.universeSampleCount > 0;
                  return (
                    <tr key={item.sector} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => onSelectSector(item.sector)}
                          className="text-left font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                        >
                          {item.sector}
                        </button>
                        <div className="text-[11px] text-slate-500">
                          {item.rrgQuadrant ? (
                            <span className={RRG_TEXT[item.rrgQuadrant]}>{item.rrgQuadrant}</span>
                          ) : (
                            'EOD'
                          )}
                          {item.eodRotationScore !== null && (
                            <>
                              <span className="mx-1" aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">EOD {item.eodRotationScore}</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">
                        <div>{item.indexName}</div>
                        <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                          {item.lastPrice !== null
                            ? `${item.lastPrice.toLocaleString('en-IN', { maximumFractionDigits: 1 })} (${item.source === 'NSE_ALL_INDICES' ? 'NSE' : 'Yahoo'})`
                            : 'Index Quote N/A'}
                        </div>
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap font-semibold ${
                          item.changePct === null
                            ? 'text-slate-400'
                            : item.changePct >= 0
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {item.changePct !== null
                          ? `${item.changePct >= 0 ? '+' : ''}${item.changePct.toFixed(2)}%`
                          : 'N/A'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                          item.relativeToNiftyPct === null
                            ? 'text-slate-400'
                            : item.relativeToNiftyPct >= 0
                              ? 'text-emerald-700 font-medium'
                              : 'text-rose-700 font-medium'
                        }`}
                      >
                        {item.relativeToNiftyPct !== null
                          ? `${item.relativeToNiftyPct >= 0 ? '+' : ''}${item.relativeToNiftyPct.toFixed(2)}%`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {hasSample ? (
                          <div>
                            <span
                              className={
                                (item.universeLiveAvgChangePct ?? 0) >= 0
                                  ? 'text-emerald-700 font-medium'
                                  : 'text-rose-700 font-medium'
                              }
                            >
                              {item.universeLiveAvgChangePct !== null
                                ? `${item.universeLiveAvgChangePct >= 0 ? '+' : ''}${item.universeLiveAvgChangePct.toFixed(2)}%`
                                : '—'}
                            </span>
                            {item.heavyweightDivergenceDamped && (
                              <span
                                className="ml-1 inline-flex items-center text-[9px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1"
                                title="Equal-weighted damping active: single heavyweight divergence detected"
                              >
                                Damped
                              </span>
                            )}
                            <div className="text-[10px] text-slate-500">
                              {item.universeLiveAdvancers}↑ / {item.universeLiveDecliners}↓ ({item.universeSampleCount})
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">
                        {item.universeAvgPaceRvol !== null ? `${item.universeAvgPaceRvol.toFixed(2)}x` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap font-bold text-slate-900">
                        {item.liveLeaderScore !== null ? item.liveLeaderScore : '—'}
                      </td>
                      <td className="py-2.5 px-3">
                        {item.topLiveMovers.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            {item.topLiveMovers.map((m) => (
                              <button
                                key={`${item.sector}-${m.symbol}`}
                                type="button"
                                onClick={() => onSelectSymbol(m.symbol)}
                                className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-blue-700 hover:underline whitespace-nowrap"
                              >
                                <span className="font-semibold">{m.symbol}</span>
                                <span className={m.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                                  {m.changePct >= 0 ? '+' : ''}
                                  {m.changePct.toFixed(1)}%
                                </span>
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400">No live movers</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};
