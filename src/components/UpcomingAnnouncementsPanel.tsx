import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { authFetch, buildAdminRefreshRequest } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import type {
  OfficialEventCalendarResponse,
  OfficialEventType,
  OfficialUpcomingEvent,
} from '../types/officialEventCalendar';

interface UpcomingAnnouncementsPanelProps {
  symbol?: string;
  onSelectSymbol?: (symbol: string) => void;
}

const EVENT_LABELS: Record<OfficialEventType, string> = {
  RESULTS: 'Results',
  BOARD_MEETING: 'Board Meeting',
  AGM: 'AGM',
  EGM: 'EGM',
  DIVIDEND: 'Dividend',
  RECORD_DATE: 'Record Date',
  BONUS: 'Bonus',
  STOCK_SPLIT: 'Stock Split',
  BUYBACK: 'Buyback',
};

function formatDate(value: string): string {
  const parts = value.split('-');
  if (parts.length !== 3) return value;
  return parts[2] + ' ' + new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))).toLocaleString('en-IN', {
    month: 'short',
    timeZone: 'UTC',
  }) + ' ' + parts[0];
}

function sourceStatusLabel(data: OfficialEventCalendarResponse): string {
  return data.sources.map((source) => source.name + ': ' + source.status).join(' · ');
}

export const UpcomingAnnouncementsPanel: React.FC<UpcomingAnnouncementsPanelProps> = ({
  symbol,
  onSelectSymbol,
}) => {
  const [data, setData] = useState<OfficialEventCalendarResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [eventType, setEventType] = useState<'ALL' | OfficialEventType>('ALL');
  const requestId = useRef(0);

  const load = useCallback(async (forceRefresh = false) => {
    const current = ++requestId.current;
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (symbol) params.set('symbol', symbol);
      const queryString = params.toString();
      const path = '/api/catalysts/upcoming-events' + (queryString ? '?' + queryString : '');
      const request = buildAdminRefreshRequest(path, forceRefresh);
      const fetcher = request.useAdminAuth ? authFetch : fetch;
      const response = await fetcher(request.url);
      const result = await parseJsonResponseSafe<OfficialEventCalendarResponse>(response);
      if (current !== requestId.current) return;
      setData(result);
    } catch (err) {
      if (current !== requestId.current) return;
      setError((err as Error).message || 'Upcoming announcements unavailable.');
    } finally {
      if (current === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [symbol]);

  useEffect(() => {
    void load(false);
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  const visibleItems = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.items.filter((item) => {
      if (eventType !== 'ALL' && item.eventType !== eventType) return false;
      if (!q) return true;
      return [item.symbol || '', item.companyName, item.headline, item.detail || '', item.source]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [data, query, eventType]);

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-blue-700" />
            Upcoming Announcements · Next 7 Days
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Only dated NSE/BSE official filings and verified result-calendar dates. No estimated event dates.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading || refreshing}
          className="inline-flex items-center gap-1.5 min-h-[34px] px-3 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 disabled:opacity-50"
        >
          <RefreshCw className={'w-3.5 h-3.5 ' + (refreshing ? 'animate-spin' : '')} />
          Refresh
        </button>
      </div>

      {data && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
          <span className="font-mono">{data.windowStartDate} to {data.windowEndDate}</span>
          <span>{sourceStatusLabel(data)}</span>
          <span className={
            data.status === 'OK' ? 'text-emerald-700 font-semibold' :
              data.status === 'DATA NOT AVAILABLE' ? 'text-rose-700 font-semibold' :
                'text-amber-700 font-semibold'
          }>{data.status}</span>
          <span>{data.total} event(s)</span>
        </div>
      )}

      {data && data.items.length > 0 && (
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search company, symbol or announcement..."
              className="w-full min-h-[34px] pl-8 pr-2 text-xs border border-slate-200 rounded-md"
            />
          </div>
          <select
            value={eventType}
            onChange={(event) => setEventType(event.target.value as 'ALL' | OfficialEventType)}
            className="min-h-[34px] px-2 text-xs border border-slate-200 rounded-md bg-white"
          >
            <option value="ALL">All event types</option>
            {Object.entries(EVENT_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
      )}

      {loading && !data ? (
        <p className="text-xs text-slate-500 py-3">Loading official upcoming events...</p>
      ) : error ? (
        <p className="text-xs text-rose-700 py-2">{error}</p>
      ) : visibleItems.length === 0 ? (
        <p className="text-xs text-slate-500 py-3">
          {data?.status === 'DATA NOT AVAILABLE'
            ? 'Exchange announcement sources are currently unavailable. No verified event list can be confirmed.'
            : symbol
              ? 'No verified upcoming announcements found for ' + symbol + ' in this 7-day window.'
              : 'No verified upcoming announcements found in this 7-day window.'}
        </p>
      ) : (
        <div className="divide-y divide-slate-100">
          {visibleItems.map((item: OfficialUpcomingEvent) => (
            <article key={item.id} className="py-3 first:pt-1 last:pb-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-blue-800">{formatDate(item.eventDate)}</span>
                <span className="px-1.5 py-0.5 text-[10px] rounded border border-blue-200 bg-blue-50 text-blue-800">
                  {EVENT_LABELS[item.eventType]}
                </span>
                {item.stale && (
                  <span className="px-1.5 py-0.5 text-[10px] rounded border border-amber-200 bg-amber-50 text-amber-800">
                    Cached · stale
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {item.symbol && onSelectSymbol ? (
                  <button type="button" onClick={() => onSelectSymbol(item.symbol!)} className="font-semibold text-slate-900 hover:text-blue-700 underline-offset-2 hover:underline">
                    {item.companyName} ({item.symbol})
                  </button>
                ) : (
                  <span className="font-semibold text-slate-900">
                    {item.companyName}{item.symbol ? ' (' + item.symbol + ')' : ''}
                  </span>
                )}
                <span className="text-slate-400">·</span>
                <span className="text-slate-700">{item.headline}</span>
              </div>
              {item.detail && <p className="text-[11px] text-slate-500">{item.detail}</p>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
                <span>Source: {item.source}</span>
                <span>Published: {item.publishedDate ? formatDate(item.publishedDate) : 'Date not supplied by source'}</span>
                {item.verifiedAtUtc && <span>Verified: {item.verifiedAtUtc.slice(0, 10)}</span>}
                {item.sourceUrl && (
                  <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                    Open filing <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {data && !data.companyWebsiteSourceAvailable && (
        <p className="text-[10px] text-slate-400">{data.note}</p>
      )}
    </section>
  );
};
