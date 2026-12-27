import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, Loader2, RefreshCw, Search } from 'lucide-react';
import type { StockLiveNewsItem, StockLiveNewsResponse } from '../types/trading';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { safeExternalHttpsUrl } from '../utils/safeExternalUrl';
import { classifyCachedNewsAndCatalysts } from '../utils/newsCatalystSentiment';
import type { StockSuggestionItem } from '../utils/stockSuggestions';
import { StockSymbolSearchInput } from './StockSymbolSearchInput';
import { filterStockNewsToLastSevenIstDates, countOfficialAnnouncementsInLastSevenIstDates } from '../utils/catalystDeskNewsWindow';

function formatNewsDate(item: StockLiveNewsItem): string {
  if (!item.publishedAt) return item.dateIso || 'Date unavailable';
  // Stock news dates may be date-only. Never let Date('YYYY-MM-DD') invent 05:30 IST.
  if (!/T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/i.test(item.publishedAt)) {
    return `${item.dateIso || item.publishedAt} · time unavailable`;
  }
  const date = new Date(item.publishedAt);
  if (!Number.isFinite(date.getTime())) return item.dateIso || 'Date unavailable';
  return date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatAge(item: StockLiveNewsItem): string {
  if (item.dateStatus !== 'VERIFIED' || typeof item.ageDays !== 'number') return 'DATE UNVERIFIED';
  if (item.ageDays === 0) return 'TODAY';
  return `${item.ageDays}D AGO`;
}

function sentimentLabel(item: StockLiveNewsItem): string {
  if (item.classification === 'POSITIVE') return 'BULLISH';
  if (item.classification === 'NEGATIVE') return 'BEARISH';
  if (item.classification === 'NEUTRAL') return 'NEUTRAL';
  return 'UNVERIFIED';
}

function providerStatusLabel(status: string, itemCount: number, provider: string): string {
  if (status === 'NOT_APPLICABLE' && provider === 'BSE Corporate Announcements') {
    return 'No exact BSE symbol mapping';
  }
  switch (status) {
    case 'SUCCESS_WITH_ITEMS': return `Checked · ${itemCount} matches`;
    case 'SUCCESS_EMPTY': return 'Checked · 0 matches';
    case 'PARTIAL': return `Partial · ${itemCount} matches`;
    case 'NOT_APPLICABLE': return 'Not applicable';
    case 'SKIPPED': return 'Optional / not needed';
    default: return 'Unavailable';
  }
}

function providerStatusClass(status: string): string {
  if (status === 'SUCCESS_WITH_ITEMS' || status === 'SUCCESS_EMPTY') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  }
  if (status === 'NOT_APPLICABLE' || status === 'SKIPPED') {
    return 'border-slate-200 bg-slate-50 text-slate-600';
  }
  if (status === 'PARTIAL') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-rose-200 bg-rose-50 text-rose-800';
}

interface CatalystDeskCompanyNewsSearchProps {
  onSelectSymbol: (symbol: string) => void;
  onSelectionChange?: (symbol: string | null) => void;
  accessory?: React.ReactNode;
}

export const CatalystDeskCompanyNewsSearch: React.FC<CatalystDeskCompanyNewsSearchProps> = ({
  onSelectSymbol,
  onSelectionChange,
  accessory,
}) => {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<StockSuggestionItem | null>(null);
  const [data, setData] = useState<StockLiveNewsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const loadNews = useCallback(async (symbol: string, forceRefresh = false) => {
    const normalized = symbol.trim().toUpperCase();
    if (!normalized) return;
    const currentRequest = ++requestId.current;
    setError(null);
    if (forceRefresh) {
      setLoading(false);
      setRefreshing(true);
    } else {
      setRefreshing(false);
      setLoading(true);
    }
    try {
      const { url, useAdminAuth } = buildAdminRefreshRequest(
        `/api/stock/${encodeURIComponent(normalized)}/news`,
        forceRefresh
      );
      const fetcher = useAdminAuth ? authFetch : fetch;
      const json = await parseJsonResponseSafe<StockLiveNewsResponse>(await fetcher(url));
      if (currentRequest !== requestId.current) return;
      setData(json);
    } catch (err) {
      if (currentRequest === requestId.current) {
        setData(null);
        setError((err instanceof Error && err.message) || 'Failed to fetch company news.');
      }
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const selectCompany = useCallback((item: StockSuggestionItem) => {
    setSelected(item);
    onSelectionChange?.(item.symbol);
    setQuery(item.companyName ? `${item.companyName} (${item.symbol})` : item.symbol);
    setData(null);
    setError(null);
    void loadNews(item.symbol, false);
  }, [loadNews, onSelectionChange]);

  const handleQueryChange = useCallback((value: string) => {
    setQuery(value);
    setError(null);
    if (selected) {
      setSelected(null);
      setData(null);
      setError(null);
      setLoading(false);
      setRefreshing(false);
      requestId.current++;
      onSelectionChange?.(null);
    }
  }, [selected, onSelectionChange]);

  const sevenDayItems = useMemo(
    () => data ? filterStockNewsToLastSevenIstDates(data.items, data.cacheDateIst) : [],
    [data]
  );
  const summary = useMemo(
    () => data && sevenDayItems.length > 0 ? classifyCachedNewsAndCatalysts({ stockNews: { ...data, items: sevenDayItems } }) : null,
    [data, sevenDayItems]
  );
  const todayCount = useMemo(
    () => data ? sevenDayItems.filter((item) => item.dateIso === data.cacheDateIst).length : 0,
    [data, sevenDayItems]
  );
  const sevenDayCount = sevenDayItems.length;
  const officialFilingCount = useMemo(
    () => countOfficialAnnouncementsInLastSevenIstDates(sevenDayItems),
    [sevenDayItems]
  );

  return (
    <section className="mt-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-blue-50 p-2 text-blue-700">
          <Search className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">Search Latest News by Company</h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            कंपनी निवडल्यावर तिच्यासाठीच Stock Deep View मध्ये वापरला जाणारा per-stock news fetcher चालेल. संपूर्ण NSE universe चे background fetching होत नाही.
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-start gap-2">
        <div className="min-w-0 flex-1">
        <StockSymbolSearchInput
          value={query}
          onChange={handleQueryChange}
          onSelectSuggestion={selectCompany}
          onEnterSubmit={(_raw, topMatch) => {
            if (topMatch) selectCompany(topMatch);
            else setError('या नावाशी जुळणारा NSE stock सापडला नाही. Company suggestion निवड.');
          }}
          placeholder="Company name किंवा symbol टाका — उदा. Reliance / RELI"
          ariaLabel="Search latest news by company name or symbol"
          limit={8}
          emptyStateMessage="या शोधासाठी NSE stock suggestion सापडली नाही."
        />
        </div>
        {accessory && <div className="shrink-0">{accessory}</div>}
      </div>

      {selected && (
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => onSelectSymbol(selected.symbol)}
                className="block max-w-full truncate text-left text-sm font-bold text-blue-700 hover:underline"
                title="Open existing Stock Deep View"
              >
                {selected.companyName || selected.symbol}
              </button>
              <div className="text-xs font-mono text-slate-500">{selected.symbol}</div>
            </div>
            <button
              type="button"
              onClick={() => void loadNews(selected.symbol, true)}
              disabled={loading || refreshing}
              className="inline-flex min-h-[36px] items-center gap-2 rounded-md border border-blue-200 bg-white px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50"
            >
              {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {refreshing ? 'Fetching latest...' : 'Fetch Latest'}
            </button>
          </div>

          {(loading || refreshing) && (
            <div className="flex items-center gap-2 py-3 text-xs text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              {refreshing ? 'Sources refresh होत आहेत...' : 'Available cache तपासून news fetch होत आहे...'}
            </div>
          )}

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
              {error}
            </div>
          )}

          {data && (
            <>
              {!data.coverageComplete && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>काही news sources उपलब्ध नव्हते किंवा अपूर्ण उत्तर मिळाले. त्यामुळे कमी बातम्या दिसणे म्हणजे त्या कंपनीला बातम्या नाहीत असा निष्कर्ष काढू नकोस.</span>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">Today</div>
                  <div className="text-lg font-bold tabular-nums text-slate-900">{todayCount}</div>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">Last 7 days</div>
                  <div className="text-lg font-bold tabular-nums text-slate-900">{sevenDayCount}</div>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">Official Announcements</div>
                  <div className="text-lg font-bold tabular-nums text-slate-900">{officialFilingCount}</div>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">7D items</div>
                  <div className="text-lg font-bold tabular-nums text-slate-900">{sevenDayItems.length}</div>
                </div>
                <div className="rounded-md border border-slate-200 bg-white p-2">
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">Coverage</div>
                  <div className={`mt-1 text-xs font-bold ${data.coverageComplete ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {data.coverageComplete ? 'COMPLETE' : 'PARTIAL'}
                  </div>
                </div>
              </div>

              {summary && (
                <div className="rounded-md border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800">{summary.badgeLabel}</span>
                    <span className="text-[11px] text-slate-500">{summary.evidenceCount} unique headlines</span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded bg-emerald-50 p-2 text-emerald-800"><b>{summary.positiveCount}</b><div>Bullish</div></div>
                    <div className="rounded bg-rose-50 p-2 text-rose-800"><b>{summary.negativeCount}</b><div>Bearish</div></div>
                    <div className="rounded bg-slate-100 p-2 text-slate-700"><b>{summary.neutralCount}</b><div>Neutral</div></div>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-600">{summary.reasonLine}</p>
                  <p className="mt-1 text-[10px] text-slate-500">
                    Headline sentiment is not a price prediction. A universal Catalyst Strength score and historical trending baseline are not available in this feed.
                  </p>
                </div>
              )}

              {data.providerStatuses && data.providerStatuses.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Source checks</div>
                  <div className="flex flex-wrap gap-2">
                    {data.providerStatuses.map((status, index) => (
                      <span
                        key={`${status.provider}-${index}`}
                        title={status.required ? 'Required source' : 'Optional source'}
                        className={`inline-flex items-center rounded border px-2 py-1 text-[10px] ${providerStatusClass(status.status)}`}
                      >
                        <b className="mr-1">{status.provider}:</b>
                        {providerStatusLabel(status.status, status.itemCount, status.provider)}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="text-[10px] text-slate-500">
                Fetched: {new Date(data.fetchedAtUtc).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
                <span className="mx-1">·</span>
                {data.providerUsed}
              </div>

              {sevenDayItems.length === 0 && (
                <div className="rounded-md border border-slate-200 bg-white p-4 text-center text-xs text-slate-600">
                  {data.coverageComplete
                    ? 'सर्व आवश्यक sources तपासले. सध्या या कंपनीसाठी matching news उपलब्ध नाही.'
                    : 'सध्या matching news मिळाली नाही; पण काही sources unavailable असल्यामुळे हा पूर्ण no-news निष्कर्ष नाही.'}
                </div>
              )}

              {sevenDayItems.length > 0 && (
                <div className="max-h-[620px] overflow-y-auto space-y-2 pr-1">
                  {sevenDayItems.map((item, index) => {
                    const safeUrl = safeExternalHttpsUrl(item.url);
                    const sentiment = sentimentLabel(item);
                    return (
                      <article key={item.id || `${item.headline}-${index}`} className="rounded-md border border-slate-200 bg-white p-3">
                        <div className="flex flex-wrap items-center gap-2 text-[10px]">
                          <span className={`rounded px-2 py-0.5 font-bold ${
                            sentiment === 'BULLISH' ? 'bg-emerald-50 text-emerald-800' :
                            sentiment === 'BEARISH' ? 'bg-rose-50 text-rose-800' :
                            sentiment === 'NEUTRAL' ? 'bg-slate-100 text-slate-700' : 'bg-amber-50 text-amber-800'
                          }`}>{sentiment}</span>
                          {item.kind === 'ANNOUNCEMENT' && (
                            <span className="rounded bg-blue-50 px-2 py-0.5 font-semibold text-blue-800">BSE ANNOUNCEMENT</span>
                          )}
                          {item.verificationStatus === 'OFFICIAL_FILING' && (
                            <span className="rounded bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">OFFICIAL FILING</span>
                          )}
                          {item.verificationStatus === 'SECONDARY_MEDIA' && (
                            <span className="rounded bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">MEDIA REPORT</span>
                          )}
                          {item.verificationStatus === 'UNVERIFIED' && (
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">UNVERIFIED</span>
                          )}
                          {item.isRiskAlert && (
                            <span className="rounded bg-rose-50 px-2 py-0.5 font-bold text-rose-800">RISK ALERT</span>
                          )}
                          <span className="text-slate-500">{formatAge(item)}</span>
                        </div>
                        <div className="mt-2 text-sm font-semibold leading-snug text-slate-900">
                          {safeUrl ? (
                            <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="hover:text-blue-700 hover:underline">
                              {item.headline}
                              <ExternalLink className="ml-1 inline h-3 w-3" />
                            </a>
                          ) : item.headline}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                          <span className="font-medium text-slate-700">{item.source}</span>
                          <span>·</span>
                          <span>{formatNewsDate(item)}</span>
                          {item.deduplicatedSources && item.deduplicatedSources.length > 0 && (
                            <>
                              <span>·</span>
                              <span>Also: {item.deduplicatedSources.join(', ')}</span>
                            </>
                          )}
                          {safeUrl && (
                            <>
                              <span>·</span>
                              <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                                Original source <ExternalLink className="h-3 w-3" />
                              </a>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!selected && (
        <p className="text-[11px] text-slate-500">
          Company निवडल्यावरच Fetch सुरू होईल. Search box मध्ये partial symbol टाकला तरी suggestion मिळू शकते.
        </p>
      )}
    </section>
  );
};
