import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ExternalLink, Newspaper, RefreshCw } from 'lucide-react';
import { authFetch } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { safeOfficialExchangeUrl } from '../utils/safeExternalUrl';
import type {
  AnnouncementMaterialCategory,
  MarketAnnouncementsResponse,
  PricedInStatus,
} from '../types/trading';

interface WeekendCatalystRadarPanelProps {
  onSelectSector: (sector: string) => void;
  onSelectSymbol: (symbol: string) => void;
}

const CATEGORY_LABEL: Record<AnnouncementMaterialCategory, string> = {
  ORDER_WIN: 'Order Win',
  EARNINGS_RESULTS: 'Earnings / Results',
  M_AND_A_CAPEX: 'M&A / Capex',
  REGULATORY_FDA: 'Regulatory / FDA',
  DIVIDEND_BUYBACK: 'Dividend / Buyback',
  POLICY_TARIFF: 'Policy / Tariff',
  RISK_ALERT: 'Risk Alert',
  ROUTINE_COMPLIANCE: 'Routine Compliance',
  GENERAL_CORP: 'Corporate Update',
};

const PRICED_IN_LABEL: Record<PricedInStatus, { text: string; cls: string }> = {
  FRESH_CATALYST: { text: 'Fresh Catalyst', cls: 'text-emerald-700 font-semibold' },
  ALREADY_PRICED_IN: { text: 'Already Priced-In', cls: 'text-amber-700 font-semibold' },
  WATCH_CONFIRMATION: { text: 'Watch Open Confirm', cls: 'text-blue-700 font-medium' },
  NO_PRICE_DATA: { text: 'Unmapped / News Only', cls: 'text-slate-500' },
};

export const WeekendCatalystRadarPanel: React.FC<WeekendCatalystRadarPanelProps> = ({
  onSelectSector,
  onSelectSymbol,
}) => {
  const [data, setData] = useState<MarketAnnouncementsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [weekendOnly, setWeekendOnly] = useState(false);
  const [includeCompliance, setIncludeCompliance] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | AnnouncementMaterialCategory>('ALL');
  const [sentimentFilter, setSentimentFilter] = useState<'ALL' | 'POSITIVE' | 'NEGATIVE'>('ALL');

  const loadAnnouncements = useCallback(
    async (opts?: { forceRefresh?: boolean; routineNoise?: boolean }) => {
      const forceRefresh = Boolean(opts?.forceRefresh);
      const showRoutine = opts?.routineNoise ?? includeCompliance;
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoading((prev) => prev || !data);
      }
      setError(null);
      try {
        const params = new URLSearchParams();
        if (forceRefresh) params.set('refresh', '1');
        if (showRoutine) params.set('includeRoutine', '1');
        const url = `/api/market-announcements?${params.toString()}`;
        const res = forceRefresh ? await authFetch(url) : await fetch(url);
        const json = await parseJsonResponseSafe<MarketAnnouncementsResponse>(res);
        setData(json);
      } catch (err) {
        setError((err as Error).message || 'Unable to load market announcements feed');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [data, includeCompliance]
  );

  useEffect(() => {
    void loadAnnouncements({ forceRefresh: false, routineNoise: includeCompliance });
    // Fetch whenever includeCompliance toggles
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeCompliance]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    return data.items.filter((item) => {
      if (weekendOnly && !item.isWeekendOrOffMarket) return false;
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (sentimentFilter !== 'ALL' && item.sentiment !== sentimentFilter) return false;
      return true;
    });
  }, [data, weekendOnly, categoryFilter, sentimentFilter]);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Newspaper className="w-4 h-4 text-blue-700 shrink-0" />
            <span>Weekend &amp; Live Corporate Announcement Catalyst Radar</span>
          </h2>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 mt-1">
            {data ? (
              <>
                <span className="font-medium text-slate-700">{data.windowLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {data.materialCount} material ({data.weekendCount} weekend/off-market)
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {data.sources.map((s) => `${s.name}: ${s.status === 'OK' ? s.count : 'Unavailable'}`).join(' · ')}
                </span>
              </>
            ) : (
              <span>Scanning NSE filings, BSE notices &amp; financial news feeds...</span>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={loading || refreshing}
          onClick={() => void loadAnnouncements({ forceRefresh: true, routineNoise: includeCompliance })}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 self-start lg:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Scanning Filings...' : 'Refresh Filings'}</span>
        </button>
      </div>

      {data && data.sources.some((s) => s.status !== 'OK') && (
        <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 flex items-center gap-2 text-xs text-amber-900 font-mono">
          <span className="font-semibold px-1.5 py-0.5 bg-amber-200 text-amber-900 rounded">
            [NETWORK_BLOCKED_502 · CACHED_FALLBACK]
          </span>
          <span>BSE/NSE announcements RSS timed out or returned empty payload; displaying {data.materialCount} cached archive filings.</span>
        </div>
      )}

      {/* Interactive Filter Controls */}
      <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center gap-3 text-xs">
        <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-md">
          <button
            type="button"
            onClick={() => setWeekendOnly(false)}
            className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0 ${
              !weekendOnly ? 'bg-white text-slate-900 font-medium shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Window Filings
          </button>
          <button
            type="button"
            onClick={() => setWeekendOnly(true)}
            className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0 ${
              weekendOnly ? 'bg-white text-slate-900 font-medium shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Weekend / Off-Market Only
          </button>
        </div>

        <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-md">
          {(['ALL', 'POSITIVE', 'NEGATIVE'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSentimentFilter(s)}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0 ${
                sentimentFilter === s
                  ? 'bg-white text-slate-900 font-medium shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {s === 'ALL' ? 'All Tone' : s === 'POSITIVE' ? 'Bullish' : 'Risk / Negative'}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter announcement category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | AnnouncementMaterialCategory)}
          className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          <option value="ALL">All Categories</option>
          <option value="ORDER_WIN">Order Wins &amp; Contracts</option>
          <option value="EARNINGS_RESULTS">Earnings &amp; Results</option>
          <option value="M_AND_A_CAPEX">M&amp;A / Capex</option>
          <option value="REGULATORY_FDA">Regulatory / Approvals</option>
          <option value="DIVIDEND_BUYBACK">Dividends &amp; Buybacks</option>
          <option value="POLICY_TARIFF">Policy / Tax / Tariff</option>
          <option value="RISK_ALERT">Risk Alerts</option>
        </select>

        <button
          type="button"
          onClick={() => setIncludeCompliance((v) => !v)}
          className={`px-2.5 py-1.5 rounded-md border transition-colors whitespace-nowrap shrink-0 ${
            includeCompliance
              ? 'bg-blue-50 border-blue-200 text-blue-800 font-medium'
              : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          {includeCompliance
            ? 'Showing Routine Compliance'
            : `+ Routine Compliance (${data?.filteredNoiseCount ?? 0} hidden)`}
        </button>
      </div>

      {loading && !data ? (
        <div className="p-6 space-y-2">
          {[1, 2, 3].map((row) => (
            <div key={row} className="h-12 bg-slate-100 rounded animate-pulse" />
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
            onClick={() => void loadAnnouncements({ forceRefresh: true })}
            className="px-3 py-1.5 font-medium bg-rose-700 text-white rounded-md hover:bg-rose-800 whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      ) : !data ? (
        <div className="p-6 text-center text-xs text-slate-500">
          Market announcements feed returned no payload.
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
          {/* Left: Sector Impact & Monday Sympathy Peers */}
          <div className="xl:col-span-5 p-4 space-y-3 max-h-[460px] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-800">
                Sector Catalyst Impact &amp; Sympathy Peers
              </h3>
              <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                {data.sectorCatalysts.length} sectors
              </span>
            </div>

            {data.sectorCatalysts.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No sector-mapped material announcements in the active lookback window.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.sectorCatalysts.map((sec) => {
                  const biasColor =
                    sec.bias === 'BOOST'
                      ? 'text-emerald-700'
                      : sec.bias === 'HEADWIND'
                        ? 'text-rose-700'
                        : sec.bias === 'MIXED'
                          ? 'text-amber-700'
                          : 'text-slate-600';
                  return (
                    <div key={`cat-sec-${sec.sector}`} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => onSelectSector(sec.sector)}
                          className="font-semibold text-slate-900 hover:text-blue-700 hover:underline text-left"
                        >
                          {sec.sector}
                        </button>
                        <div className="font-mono tabular-nums text-[11px] shrink-0">
                          <span className={`font-semibold ${biasColor}`}>{sec.bias}</span>
                          <span className="text-slate-400 mx-1.5" aria-hidden="true">·</span>
                          <span className="text-slate-700">
                            Score {sec.netWeightedScore >= 0 ? '+' : ''}
                            {sec.netWeightedScore}
                          </span>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {sec.materialCount} material ({sec.weekendCount} weekend)
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        {sec.positiveCount} pos / {sec.negativeCount} neg
                        {sec.bellwetherSymbols.length > 0 && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            Bellwethers:{' '}
                            {sec.bellwetherSymbols.map((sym, idx) => (
                              <React.Fragment key={`${sec.sector}-bw-${sym}`}>
                                {idx > 0 && ', '}
                                <button
                                  type="button"
                                  onClick={() => onSelectSymbol(sym)}
                                  className="text-blue-700 hover:underline font-semibold"
                                >
                                  {sym}
                                </button>
                              </React.Fragment>
                            ))}
                          </>
                        )}
                      </div>

                      {sec.topHeadlines[0] && (
                        <div className="text-[11px] text-slate-600 line-clamp-2">
                          {sec.topHeadlines[0]}
                        </div>
                      )}

                      {sec.sympathyPeers.length > 0 && (
                        <div className="pt-1 space-y-1">
                          <div className="text-[11px] font-medium text-slate-700">
                            Sympathy Peers (calm near EMA21 base):
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            {sec.sympathyPeers.map((peer) => (
                              <button
                                key={`${sec.sector}-peer-${peer.symbol}`}
                                type="button"
                                onClick={() => onSelectSymbol(peer.symbol)}
                                title={peer.reason}
                                className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-blue-700 hover:underline"
                              >
                                <span className="font-semibold">{peer.symbol}</span>
                                <span className="text-slate-500">
                                  ({peer.distFromEma21Pct !== null
                                    ? `${peer.distFromEma21Pct >= 0 ? '+' : ''}${peer.distFromEma21Pct.toFixed(1)}% vs EMA21`
                                    : 'Base'}
                                  {peer.delivPer !== null ? ` · ${peer.delivPer.toFixed(0)}% Deliv` : ''})
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Live & Weekend Material Filings Feed */}
          <div className="xl:col-span-7 max-h-[460px] overflow-y-auto divide-y divide-slate-100">
            {filteredItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                {data.status === 'DATA NOT AVAILABLE'
                  ? data.note
                  : 'No filings match the current filters.'}
              </div>
            ) : (
              filteredItems.map((item, idx) => {
                const priced = PRICED_IN_LABEL[item.pricedInStatus];
                const sentimentColor =
                  item.sentiment === 'POSITIVE'
                    ? 'text-emerald-700 font-semibold'
                    : item.sentiment === 'NEGATIVE'
                      ? 'text-rose-700 font-semibold'
                      : 'text-slate-600';
                return (
                  <div key={`${item.id}-${idx}`} className="p-3.5 hover:bg-slate-50/70 transition-colors space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        {item.symbol ? (
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(item.symbol!)}
                            className="font-mono font-bold text-blue-700 hover:underline"
                          >
                            {item.symbol}
                          </button>
                        ) : (
                          <span className="font-semibold text-slate-700">{item.exchange}</span>
                        )}
                        {item.sector && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => onSelectSector(item.sector!)}
                              className="text-slate-600 hover:text-blue-700 hover:underline"
                            >
                              {item.sector}
                            </button>
                          </>
                        )}
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className={sentimentColor}>{CATEGORY_LABEL[item.category]}</span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className={priced.cls}>{priced.text}</span>
                      </div>

                      <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                        {item.isWeekendOrOffMarket && (
                          <span className="text-blue-700 font-semibold">Weekend/Off-Mkt</span>
                        )}
                        <span>{item.publishedIstLabel}</span>
                      </div>
                    </div>

                    <div className="text-xs font-medium text-slate-900 leading-snug">
                      {item.headline}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                        <span>{item.exchange}</span>
                        {item.fridayClosePrice !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              Ref Close ₹{item.fridayClosePrice.toFixed(1)}
                              {item.fridayChangePct !== null && (
                                <span
                                  className={
                                    item.fridayChangePct >= 0 ? 'text-emerald-700 ml-1' : 'text-rose-700 ml-1'
                                  }
                                >
                                  ({item.fridayChangePct >= 0 ? '+' : ''}
                                  {item.fridayChangePct.toFixed(1)}%)
                                </span>
                              )}
                            </span>
                          </>
                        )}
                        {item.distFromEma21Pct !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              vs EMA21: {item.distFromEma21Pct >= 0 ? '+' : ''}
                              {item.distFromEma21Pct.toFixed(1)}%
                            </span>
                          </>
                        )}
                        {item.pricedInNote && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans text-slate-600">{item.pricedInNote}</span>
                          </>
                        )}
                      </div>

                      {item.attachmentUrl && (item.exchange === 'BSE' || item.exchange === 'NSE') && safeOfficialExchangeUrl(item.attachmentUrl, item.exchange) && (
                        <a href={safeOfficialExchangeUrl(item.attachmentUrl, item.exchange) ?? undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          <span>Filing</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </section>
  );
};
