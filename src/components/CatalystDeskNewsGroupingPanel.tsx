import React, { useCallback, useRef, useState } from 'react';
import { ExternalLink, Loader2, X } from 'lucide-react';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { safeExternalHttpsUrl } from '../utils/safeExternalUrl';

type NewsGroupType = 'BULK_DEAL' | 'BLOCK_DEAL' | 'ANNOUNCEMENT' | 'OTHER_NEWS';

interface GroupSummary {
  byCompany: Array<{ symbol: string; companyName: string | null; count: number; latestPublishedAt: string }>;
  byDate: Array<{ date: string; count: number }>;
  byNewsType: Array<{ type: NewsGroupType; count: number }>;
}

interface GroupItem {
  id: string;
  symbol: string;
  companyName: string | null;
  publishedAt: string;
  publishedAtDateTime: string | null;
  headline: string;
  detail: string | null;
  source: string;
  sourceKind: string;
  sourceVerification: string;
  url: string | null;
  catalystType: string;
  newsType: NewsGroupType;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  freshness: string;
  similarNews: boolean;
}

interface GroupFeedResponse {
  items: GroupItem[];
  totalMatched: number;
  hasMore: boolean;
}

interface GroupFilter {
  symbol?: string;
  date?: string;
  newsType?: NewsGroupType;
  label: string;
}

interface Props {
  groupSummary?: GroupSummary;
  days: number;
  onSelectSymbol: (symbol: string) => void;
}

function formatGroupItemDate(item: GroupItem): string {
  if (!item.publishedAtDateTime) return `${item.publishedAt} · time unavailable`;
  const raw = item.publishedAtDateTime;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return item.publishedAt;
  return date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: item.publishedAtDateTime ? '2-digit' : undefined,
    minute: item.publishedAtDateTime ? '2-digit' : undefined,
    hour12: true,
  });
}

function groupTypeLabel(type: NewsGroupType): string {
  if (type === 'BULK_DEAL') return 'Bulk Deal';
  if (type === 'BLOCK_DEAL') return 'Block Deal';
  if (type === 'ANNOUNCEMENT') return 'Announcement';
  return 'Other News';
}

export const CatalystDeskNewsGroupingPanel: React.FC<Props> = ({
  groupSummary,
  days,
  onSelectSymbol,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'company' | 'date' | 'type'>('company');
  const [activeFilter, setActiveFilter] = useState<GroupFilter | null>(null);
  const [items, setItems] = useState<GroupItem[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailItem, setDetailItem] = useState<GroupItem | null>(null);
  const requestId = useRef(0);

  const loadGroup = useCallback(async (filter: GroupFilter, offset = 0, append = false) => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days: String(days),
        type: 'ALL',
        offset: String(offset),
      });
      if (filter.symbol) params.set('symbol', filter.symbol);
      if (filter.date) params.set('date', filter.date);
      if (filter.newsType) params.set('newsType', filter.newsType);
      const response = await fetch(`/api/catalysts/feed?${params.toString()}`);
      const json = await parseJsonResponseSafe<GroupFeedResponse>(response);
      if (currentRequest !== requestId.current) return;
      setItems((previous) => append ? [...previous, ...json.items] : json.items);
      setTotalMatched(json.totalMatched);
      setHasMore(json.hasMore);
    } catch (err) {
      if (currentRequest === requestId.current) {
        setError((err instanceof Error && err.message) || 'Unable to load grouped news.');
      }
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [days]);

  const openGroup = useCallback((filter: GroupFilter) => {
    setActiveFilter(filter);
    setItems([]);
    setTotalMatched(0);
    setHasMore(false);
    void loadGroup(filter, 0, false);
  }, [loadGroup]);

  const loadMore = useCallback(() => {
    if (activeFilter && hasMore && !loading) {
      void loadGroup(activeFilter, items.length, true);
    }
  }, [activeFilter, hasMore, items.length, loadGroup, loading]);

  const closePanel = useCallback(() => {
    requestId.current++;
    setIsOpen(false);
    setActiveFilter(null);
    setItems([]);
    setTotalMatched(0);
    setHasMore(false);
    setError(null);
    setDetailItem(null);
    setLoading(false);
  }, []);

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Hide news groups' : 'Open news groups'}
        onClick={() => (isOpen ? closePanel() : setIsOpen(true))}
        className="min-h-[38px] whitespace-nowrap rounded-md border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"
      >
        {isOpen ? 'Hide Groups' : 'News Groups'}
      </button>

      {isOpen && (
        <div className="absolute right-0 top-full z-50 mt-2 max-h-[75vh] w-[min(92vw,640px)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">News Grouping Panel</h3>
              <p className="mt-1 text-[11px] text-slate-500">
                Company, IST date आणि news type नुसार group. News/Announcements मागील 7 दिवसांचे आणि Bulk/Block Deals मागील 30 दिवसांचे. Sentiment किंवा scanner score मुळे कोणतीही बातमी लपवली जात नाही.
              </p>
            </div>
            <button type="button" onClick={closePanel} className="rounded-md border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-600">Close</button>
          </div>
          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
            <button type="button" onClick={() => setActiveTab('company')} className={`rounded-md px-3 py-2 text-xs font-semibold ${activeTab === 'company' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Company</button>
            <button type="button" onClick={() => setActiveTab('date')} className={`rounded-md px-3 py-2 text-xs font-semibold ${activeTab === 'date' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Date</button>
            <button type="button" onClick={() => setActiveTab('type')} className={`rounded-md px-3 py-2 text-xs font-semibold ${activeTab === 'type' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>News Type</button>
          </div>

          {!groupSummary && (
            <p className="text-xs text-slate-500">Group summary feed load झाल्यावर उपलब्ध होईल.</p>
          )}

          {groupSummary && activeTab === 'company' && (
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-md border border-slate-200">
              {groupSummary.byCompany.map((group) => {
                const canOpenDeepView = !group.symbol.startsWith('BSE:');
                return (
                  <div key={group.symbol} className="flex items-center justify-between gap-3 px-3 py-2">
                    <button
                      type="button"
                      onClick={() => canOpenDeepView && onSelectSymbol(group.symbol)}
                      disabled={!canOpenDeepView}
                      title={canOpenDeepView ? 'Open Stock Deep View' : 'BSE-only record; no NSE Stock Deep View mapping is available'}
                      className="min-w-0 text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span className={`block truncate text-xs font-semibold ${canOpenDeepView ? 'text-blue-700 hover:underline' : 'text-slate-500'}`}>{group.companyName || group.symbol}</span>
                      <span className="text-[10px] font-mono text-slate-500">{group.symbol} · Latest {group.latestPublishedAt.slice(0, 10)}</span>
                    </button>
                    <button type="button" onClick={() => openGroup({ symbol: group.symbol, label: `${group.companyName || group.symbol} items` })} className="shrink-0 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800">
                      {group.count} items
                    </button>
                  </div>
                );
              })}
              {groupSummary.byCompany.length === 0 && <p className="p-3 text-xs text-slate-500">No company groups in this date window.</p>}
            </div>
          )}

          {groupSummary && activeTab === 'date' && (
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-md border border-slate-200">
              {groupSummary.byDate.map((group) => (
                <div key={group.date} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-xs font-semibold text-slate-800">{group.date} <span className="font-normal text-slate-500">(IST)</span></span>
                  <button type="button" onClick={() => openGroup({ date: group.date, label: `Items on ${group.date}` })} className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800">
                    {group.count} items
                  </button>
                </div>
              ))}
              {groupSummary.byDate.length === 0 && <p className="p-3 text-xs text-slate-500">No date groups in this window.</p>}
            </div>
          )}

          {groupSummary && activeTab === 'type' && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {groupSummary.byNewsType.map((group) => (
                <button
                  key={group.type}
                  type="button"
                  onClick={() => openGroup({ newsType: group.type, label: groupTypeLabel(group.type) })}
                  className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-left hover:bg-blue-50"
                >
                  <span className="text-xs font-semibold text-slate-800">{groupTypeLabel(group.type)}</span>
                  <span className="rounded-md bg-white px-2 py-1 text-xs font-bold tabular-nums text-blue-800">{group.count}</span>
                </button>
              ))}
            </div>
          )}

          {activeFilter && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900">{activeFilter.label}</div>
                  <div className="text-[10px] text-slate-500">{totalMatched} matching items · News 7D / Deals 30D · all sentiments retained</div>
                </div>
                <button type="button" onClick={() => { setActiveFilter(null); setItems([]); setError(null); setLoading(false); requestId.current++; }} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600">Clear group</button>
              </div>

              {loading && items.length === 0 && <div className="flex items-center gap-2 py-4 text-xs text-slate-600"><Loader2 className="h-4 w-4 animate-spin" />Loading group...</div>}
              {error && <div className="rounded-md border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800">{error}</div>}
              {items.length > 0 && (
                <div className="max-h-[520px] overflow-y-auto space-y-2">
                  {items.map((item) => {
                    const safeUrl = safeExternalHttpsUrl(item.url);
                    return (
                      <article key={item.id} className="rounded-md border border-slate-200 bg-white p-3">
                        <div className="flex flex-wrap items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => !item.symbol.startsWith('BSE:') && onSelectSymbol(item.symbol)}
                            disabled={item.symbol.startsWith('BSE:')}
                            title={item.symbol.startsWith('BSE:') ? 'BSE-only record; no NSE Stock Deep View mapping is available' : 'Open Stock Deep View'}
                            className="font-bold text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-500 disabled:no-underline"
                          >
                            {item.companyName || item.symbol} ({item.symbol})
                          </button>
                          <span className="text-slate-500">· {formatGroupItemDate(item)}</span>
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-700">{groupTypeLabel(item.newsType)}</span>
                          <span className={`rounded px-2 py-0.5 font-semibold ${item.sentiment === 'BULLISH' ? 'bg-emerald-50 text-emerald-800' : item.sentiment === 'BEARISH' ? 'bg-rose-50 text-rose-800' : 'bg-slate-100 text-slate-700'}`}>{item.sentiment}</span>
                        </div>
                        <button type="button" onClick={() => setDetailItem(item)} className="mt-2 block text-left text-sm font-semibold leading-snug text-slate-900 hover:text-blue-700 hover:underline">
                          {item.headline}
                        </button>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          <span>{item.source}</span>
                          <span>· {item.sourceVerification.replace(/_/g, ' ')}</span>
                          {safeUrl && <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">Original source <ExternalLink className="h-3 w-3" /></a>}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {items.length === 0 && !loading && !error && <p className="py-3 text-center text-xs text-slate-500">No items returned for this group.</p>}
              {hasMore && (
                <div className="flex justify-center">
                  <button type="button" onClick={loadMore} disabled={loading} className="rounded-md border border-blue-200 bg-white px-4 py-2 text-xs font-semibold text-blue-700 disabled:opacity-50">
                    {loading ? 'Loading...' : `Load more (${Math.max(0, totalMatched - items.length)} remaining)`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {detailItem && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="News item details">
          <div className="w-full max-w-xl rounded-xl bg-white p-4 shadow-xl space-y-3">
            <div className="flex items-start justify-between gap-3">
              <h4 className="text-sm font-bold text-slate-900">{detailItem.headline}</h4>
              <button type="button" onClick={() => setDetailItem(null)} className="rounded-md p-1 text-slate-500 hover:bg-slate-100" aria-label="Close details"><X className="h-4 w-4" /></button>
            </div>
            <div className="text-[11px] text-slate-500">
              {detailItem.companyName || detailItem.symbol} ({detailItem.symbol}) · {formatGroupItemDate(detailItem)} · {detailItem.source}
            </div>
            {detailItem.detail && <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{detailItem.detail}</p>}
            <div className="flex flex-wrap gap-2">
              {!detailItem.symbol.startsWith('BSE:') ? (
                <button type="button" onClick={() => onSelectSymbol(detailItem.symbol)} className="rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white">Open Stock Deep View</button>
              ) : (
                <span className="rounded-md border border-slate-200 px-3 py-2 text-xs text-slate-500" title="No NSE symbol mapping is available for this BSE-only record">
                  Stock Deep View unavailable for BSE-only record
                </span>
              )}
              {safeExternalHttpsUrl(detailItem.url) && (
                <a href={safeExternalHttpsUrl(detailItem.url) || undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">
                  Open original source <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
