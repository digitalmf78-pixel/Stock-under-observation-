import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  Search,
} from 'lucide-react';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { matchesCatalystDeskSearch } from '../utils/catalystDeskSearch';
import { CatalystDeskCompanyNewsSearch } from './CatalystDeskCompanyNewsSearch';
import { CatalystDeskNewsGroupingPanel } from './CatalystDeskNewsGroupingPanel';

type CatalystDeskType =
  | 'ORDER_WIN'
  | 'BULK_BLOCK_DEAL'
  | 'FII_DII_BUY'
  | 'EARNINGS'
  | 'NEWS_POS'
  | 'NEWS_NEG'
  | 'ANNOUNCEMENT';

type CatalystDeskNewsGroupType = 'BULK_DEAL' | 'BLOCK_DEAL' | 'ANNOUNCEMENT' | 'OTHER_NEWS';

interface CatalystDeskGroupSummary {
  byCompany: Array<{ symbol: string; companyName: string | null; count: number; latestPublishedAt: string }>;
  byDate: Array<{ date: string; count: number }>;
  byNewsType: Array<{ type: CatalystDeskNewsGroupType; count: number }>;
}

type CatalystDeskFilterType =
  | 'ALL'
  | 'ORDER_WIN'
  | 'BULK_BLOCK_DEAL'
  | 'FII_DII_BUY'
  | 'EARNINGS'
  | 'BULLISH_NEWS'
  | 'BEARISH_NEWS';

type CatalystDeskFreshness =
  | 'LIVE'
  | 'MIXED_LIVE_EOD'
  | 'CACHED_BRIDGE'
  | 'MIXED_CACHED'
  | 'EOD_FALLBACK'
  | 'CACHED_STALE'
  | 'NETWORK_BLOCKED_502_CACHED_FALLBACK';

type CatalystDeskSourceVerification =
  | 'EXCHANGE_VERIFIED'
  | 'MEDIA_REPORT'
  | 'STAGING_HASH_VERIFIED'
  | 'BRIDGE_UNVERIFIED'
  | 'DEAL_DATA'
  | 'UNVERIFIED';

const SOURCE_VERIFICATION_DISPLAY: Record<CatalystDeskSourceVerification, { label: string; title: string; cls: string }> = {
  EXCHANGE_VERIFIED: { label: 'EXCHANGE VERIFIED', title: 'Source feed marked this as a verified NSE/BSE exchange filing.', cls: 'text-emerald-700 font-medium' },
  MEDIA_REPORT: { label: 'MEDIA REPORT', title: 'Media/RSS report; not independently verified as an exchange filing.', cls: 'text-amber-700 font-medium' },
  STAGING_HASH_VERIFIED: { label: 'HASH VERIFIED FILE', title: 'Staged file integrity hash passed; this does not independently authenticate the source.', cls: 'text-slate-600 font-medium' },
  BRIDGE_UNVERIFIED: { label: 'BRIDGE UNVERIFIED', title: 'Apps Script bridge row has no independent exchange-verification proof.', cls: 'text-amber-700 font-medium' },
  DEAL_DATA: { label: 'DEAL DATA', title: 'Bulk/block deal dataset; inspect the linked/source record before relying on attribution.', cls: 'text-slate-600 font-medium' },
  UNVERIFIED: { label: 'UNVERIFIED', title: 'No source-verification evidence was supplied.', cls: 'text-amber-700 font-medium' },
};

interface CatalystDeskItem {
  id: string;
  symbol: string;
  companyName: string | null;
  publishedAt: string;
  publishedAtDateTime: string | null;
  similarNews: boolean;
  headline: string;
  detail: string | null;
  source: string;
  sourceKind: string;
  sourceVerification: CatalystDeskSourceVerification;
  exchange: string | null;
  url: string | null;
  catalystType: CatalystDeskType;
  newsType: CatalystDeskNewsGroupType;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  freshness: CatalystDeskFreshness;
  scannerStatus: 'SCANNER_PASS' | 'NOT_IN_SCANNER';
  dealMeta?: {
    dealType: string;
    buySell: string;
    clientName: string;
    valueCr: number | null;
    quantity: number | null;
    tradePrice: number | null;
  } | null;
}

interface CatalystDeskResponse {
  readOnly: true;
  zeroTechnicalFilters: true;
  asOfDate: string;
  windowDays: number;
  cutoffDate: string;
  selectedType: CatalystDeskFilterType;
  freshness: CatalystDeskFreshness;
  freshnessReason: string;
  hinglishNote: string;
  totalBeforeTypeFilter: number;
  totalMatched: number;
  returnedCount: number;
  offset: number;
  hasMore: boolean;
  truncated: boolean;
  dedupedOutCount: number;
  similarNewsCount: number;
  pitExcludedCount: number;
  counts: {
    all: number;
    orderWin: number;
    bulkBlockDeal: number;
    fiiDiiBuy: number;
    earnings: number;
    newsPos: number;
    newsNeg: number;
    announcement: number;
    bullish: number;
    bearish: number;
    neutral: number;
    scannerPass: number;
    notInScanner: number;
  };
  groupSummary: CatalystDeskGroupSummary;
  sources: {
    newsCacheItems: number;
    marketAnnouncementItems: number;
    offlineAnnouncementItems: number;
    bulkBlockDealItems: number;
    bridgeItems: number;
    bridgeStatus: string;
    cacheLatestUtc: string | null;
  };
  items: CatalystDeskItem[];
}

interface CatalystsDeskViewProps {
  onSelectSymbol: (symbol: string) => void;
  externalReloadSeq?: number;
}

function formatPublishedDateTime(
  item: Pick<CatalystDeskItem, 'publishedAt' | 'publishedAtDateTime'>
): string {
  if (!item.publishedAtDateTime) return `${item.publishedAt} · time unavailable`;
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(item.publishedAtDateTime));
  return `${formatted} IST`;
}

const FRESHNESS_DISPLAY: Record<
  CatalystDeskFreshness,
  { label: string; cls: string }
> = {
  LIVE: {
    label: '[LIVE]',
    cls: 'text-emerald-700 border-emerald-200 bg-emerald-50',
  },
  MIXED_LIVE_EOD: {
    label: '[MIXED · LIVE + EOD CACHE]',
    cls: 'text-blue-800 border-blue-200 bg-blue-50',
  },
  CACHED_BRIDGE: {
    label: '[BRIDGE CACHE · NOT LIVE]',
    cls: 'text-amber-800 border-amber-200 bg-amber-50',
  },
  MIXED_CACHED: {
    label: '[MIXED · CACHED DATA]',
    cls: 'text-amber-800 border-amber-200 bg-amber-50',
  },
  EOD_FALLBACK: {
    label: '[EOD FALLBACK]',
    cls: 'text-blue-700 border-blue-200 bg-blue-50',
  },
  CACHED_STALE: {
    label: '[CACHED_STALE]',
    cls: 'text-amber-800 border-amber-200 bg-amber-50',
  },
  NETWORK_BLOCKED_502_CACHED_FALLBACK: {
    label: '[NETWORK_BLOCKED_502 · CACHED_FALLBACK]',
    cls: 'text-amber-900 border-amber-300 bg-amber-50',
  },
};

const TYPE_LABEL: Record<CatalystDeskType, string> = {
  ORDER_WIN: 'Order Win',
  BULK_BLOCK_DEAL: 'Bulk/Block Deal',
  FII_DII_BUY: 'FII/DII Buy',
  EARNINGS: 'Earnings',
  NEWS_POS: 'Positive News',
  NEWS_NEG: 'Bearish Alert',
  ANNOUNCEMENT: 'Announcement',
};

const SENTIMENT_STYLE: Record<CatalystDeskItem['sentiment'], string> = {
  BULLISH: 'text-emerald-700 font-semibold',
  BEARISH: 'text-red-700 font-semibold',
  NEUTRAL: 'text-slate-600 font-medium',
};

const QUICK_FILTERS: Array<{
  key: CatalystDeskFilterType;
  label: string;
  countKey?: (c: CatalystDeskResponse['counts']) => number;
}> = [
  { key: 'ALL', label: 'All', countKey: (c) => c.all },
  { key: 'ORDER_WIN', label: 'Order Wins', countKey: (c) => c.orderWin },
  {
    key: 'BULK_BLOCK_DEAL',
    label: 'Bulk/FII Deals',
    countKey: (c) => c.bulkBlockDeal + c.fiiDiiBuy,
  },
  { key: 'EARNINGS', label: 'Earnings', countKey: (c) => c.earnings },
  {
    key: 'BEARISH_NEWS',
    label: 'Bearish Alerts',
    countKey: (c) => c.bearish,
  },
];

const DAY_OPTIONS = [7, 14, 30] as const;

export const CatalystsDeskView: React.FC<CatalystsDeskViewProps> = ({
  onSelectSymbol,
  externalReloadSeq = 0,
}) => {
  const [days, setDays] = useState<number>(7);
  const [selectedType, setSelectedType] = useState<CatalystDeskFilterType>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [data, setData] = useState<CatalystDeskResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const loadFeed = useCallback(
    async (targetDays: number, targetType: CatalystDeskFilterType, targetOffset = 0, append = false) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          days: String(targetDays),
          type: targetType,
          offset: String(targetOffset),
        });
        const res = await fetch(`/api/catalysts/feed?${params.toString()}`);
        const json = await parseJsonResponseSafe<CatalystDeskResponse>(res);
        if (requestId !== requestIdRef.current) return;
        if (append) {
          setData((current) => {
            const items = current ? [...current.items, ...json.items] : json.items;
            return { ...json, items, returnedCount: items.length, offset: 0 };
          });
        } else {
          setData(json);
        }
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setError(
          (err as Error).message || 'Unable to load Catalysts & News Desk feed.'
        );
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadFeed(days, selectedType);
    return () => {
      // Invalidate any in-flight request when filters change or the Desk unmounts.
      requestIdRef.current += 1;
    };
  }, [days, selectedType, externalReloadSeq, loadFeed]);

  const visibleItems = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.items;
    return data.items.filter((it) => matchesCatalystDeskSearch(it, q));
  }, [data, searchQuery]);

  const freshnessMeta = data
    ? FRESHNESS_DISPLAY[data.freshness]
    : FRESHNESS_DISPLAY.EOD_FALLBACK;

  return (
    <div className="space-y-4">
      {/* Header & Freshness Banner */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base sm:text-lg font-semibold text-slate-900 tracking-tight">
                Catalysts &amp; News Desk
              </h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 text-[11px] font-mono font-semibold border rounded whitespace-nowrap ${freshnessMeta.cls}`}
              >
                {freshnessMeta.label}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600">
              {data?.hinglishNote ||
                'No technical filters — sirf pure news, announcements, order wins aur bulk/FII deals.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              className="inline-flex items-center bg-slate-100 p-0.5 rounded-md border border-slate-200"
              role="group"
              aria-label="Date window"
            >
              {DAY_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={`min-h-[34px] px-2.5 text-xs font-mono font-medium rounded transition-colors whitespace-nowrap ${
                    days === d
                      ? 'bg-white text-slate-900 border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {d}D
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadFeed(days, selectedType)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Summary Strip (unboxed text metadata separated by typographic middots) */}
        {data && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span>
              Window: <strong className="text-slate-700">{data.cutoffDate}</strong> to{' '}
              <strong className="text-slate-700">{data.asOfDate}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Total: <strong className="text-slate-800">{data.counts.all}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Scanner Pass:{' '}
              <strong className="text-slate-800">{data.counts.scannerPass}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Not In Scanner:{' '}
              <strong className="text-slate-800">{data.counts.notInScanner}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Similar News Rows: <strong className="text-slate-700">{data.similarNewsCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              PIT Excluded:{' '}
              <strong className="text-slate-700">{data.pitExcludedCount}</strong>
            </span>
          </div>
        )}

        {data && (
          <p className="text-[11px] text-slate-500">{data.freshnessReason}</p>
        )}
      </section>

      {/* Catalyst Type Quick-Filter Chips & Text Search (ZERO Technical Filters) */}
      <section className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="Catalyst type filter"
        >
          {QUICK_FILTERS.map((chip) => {
            const active = selectedType === chip.key;
            const count =
              data && chip.countKey ? chip.countKey(data.counts) : null;
            return (
              <button
                key={chip.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedType(chip.key)}
                className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {chip.label}
                {count !== null ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72 shrink-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter loaded rows: symbol, headline, client..."
            aria-label="Filter currently loaded Catalyst Desk rows"
            className="w-full min-h-[38px] pl-8 pr-3 text-xs bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          />
          <p className="mt-1 text-[10px] text-slate-500">
            हा filter सध्या loaded feed rows वर लागू होतो. कोणत्याही NSE कंपनीच्या ताज्या बातम्यांसाठी खालील Company News Search वापर.
          </p>
        </div>
      </section>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 p-4 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadFeed(days, selectedType)}
            className="font-semibold underline whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !data && (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="p-4 animate-pulse flex items-center justify-between gap-4">
              <div className="space-y-2 flex-1">
                <div className="h-3.5 w-32 bg-slate-200 rounded" />
                <div className="h-3 w-3/4 bg-slate-100 rounded" />
              </div>
              <div className="h-3.5 w-20 bg-slate-100 rounded shrink-0" />
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && visibleItems.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
          <p className="text-sm font-medium text-slate-800">
            No matching news, filings, or deals in this window.
          </p>
          <p className="text-xs text-slate-500">
            Try switching to 14D / 30D or clearing the catalyst type filter.
          </p>
          {(selectedType !== 'ALL' || searchQuery.trim()) && (
            <button
              type="button"
              onClick={() => {
                setSelectedType('ALL');
                setSearchQuery('');
              }}
              className="mt-2 inline-flex items-center px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              Show All Catalysts
            </button>
          )}
        </div>
      )}

      {/* Mobile Stacked Cards (360–412px) */}
      {visibleItems.length > 0 && (
        <div className="md:hidden space-y-2.5">
          {visibleItems.map((item) => (
            <article
              key={item.id}
              className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  {item.symbol.startsWith('BSE:') ? (
                    <span
                      className="text-sm font-semibold text-slate-600"
                      title="BSE scrip code is not mapped to an NSE scanner symbol."
                    >
                      {item.symbol}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectSymbol(item.symbol)}
                      className="text-sm font-semibold text-blue-700 hover:underline text-left"
                    >
                      {item.symbol}
                    </button>
                  )}
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {formatPublishedDateTime(item)}
                    {item.exchange ? ` · ${item.exchange}` : ''}
                  </div>
                </div>
                <span
                  className={`text-[11px] uppercase tracking-wide whitespace-nowrap shrink-0 ${SENTIMENT_STYLE[item.sentiment]}`}
                >
                  {item.sentiment}
                </span>
              </div>

              <div className="text-xs text-slate-900 leading-relaxed break-words">
                {item.headline}
              </div>
              {item.similarNews && (
                <span className="inline-flex items-center px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-[10px] font-semibold tracking-wide text-amber-800">
                  SIMILAR NEWS
                </span>
              )}

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                <span className="font-medium text-slate-700">
                  {TYPE_LABEL[item.catalystType]}
                </span>
                <span aria-hidden="true">·</span>
                <span>{item.source}</span>
                <span className={SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].cls} title={SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].title}>
                  {SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].label}
                </span>
                <span
                  className={
                    item.freshness === 'LIVE'
                      ? 'font-mono text-emerald-700 font-medium'
                      : item.freshness === 'CACHED_STALE' ||
                          item.freshness === 'CACHED_BRIDGE' ||
                          item.freshness === 'MIXED_CACHED' ||
                          item.freshness === 'NETWORK_BLOCKED_502_CACHED_FALLBACK'
                        ? 'font-mono text-amber-700 font-medium'
                        : 'font-mono text-slate-500'
                  }
                >
                  {item.freshness === 'LIVE'
                    ? 'LIVE'
                    : item.freshness === 'CACHED_STALE'
                      ? 'STALE CACHE'
                      : item.freshness === 'CACHED_BRIDGE'
                        ? 'BRIDGE CACHE'
                        : item.freshness === 'MIXED_CACHED'
                          ? 'MIXED CACHE'
                          : item.freshness === 'NETWORK_BLOCKED_502_CACHED_FALLBACK'
                        ? 'NETWORK FALLBACK'
                        : 'EOD CACHE'}
                </span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    item.scannerStatus === 'SCANNER_PASS'
                      ? 'font-mono text-emerald-700 font-medium'
                      : 'font-mono text-slate-500'
                  }
                >
                  {item.scannerStatus}
                </span>
                {item.url && (
                  <>
                    <span aria-hidden="true">·</span>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                    >
                      Source
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Desktop 5-Column Table (1280–1440px) */}
      {visibleItems.length > 0 && (
        <div className="hidden md:block bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 uppercase tracking-wide">
                  <th className="py-2.5 px-4 whitespace-nowrap w-40">
                    Symbol &amp; Date
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap w-36">
                    Catalyst Type
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap w-28">
                    Sentiment
                  </th>
                  <th className="py-2.5 px-3">Headline / Deal Summary</th>
                  <th className="py-2.5 px-4 whitespace-nowrap w-44">
                    Scanner Tag (Info Only)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {visibleItems.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/80 transition-colors align-top"
                  >
                    <td className="py-3 px-4 whitespace-nowrap">
                      {item.symbol.startsWith('BSE:') ? (
                        <span
                          className="font-semibold text-slate-600 block"
                          title="BSE scrip code is not mapped to an NSE scanner symbol."
                        >
                          {item.symbol}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(item.symbol)}
                          className="font-semibold text-blue-700 hover:underline block"
                        >
                          {item.symbol}
                        </button>
                      )}
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatPublishedDateTime(item)}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-slate-800 font-medium">
                      {TYPE_LABEL[item.catalystType]}
                    </td>
                    <td
                      className={`py-3 px-3 whitespace-nowrap text-[11px] tracking-wide ${SENTIMENT_STYLE[item.sentiment]}`}
                    >
                      {item.sentiment}
                    </td>
                    <td className="py-3 px-3 text-slate-800">
                      <div className="leading-snug">{item.headline}</div>
                      {item.similarNews && (
                        <span className="mt-1 inline-flex items-center px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-[10px] font-semibold tracking-wide text-amber-800">
                          SIMILAR NEWS
                        </span>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                        <span>{item.source}</span>
                        <span className={SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].cls} title={SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].title}>
                          {SOURCE_VERIFICATION_DISPLAY[item.sourceVerification].label}
                        </span>
                        <span
                          className={
                            item.freshness === 'LIVE'
                              ? 'font-mono text-emerald-700 font-medium'
                              : item.freshness === 'CACHED_STALE' ||
                                  item.freshness === 'CACHED_BRIDGE' ||
                                  item.freshness === 'MIXED_CACHED' ||
                                  item.freshness === 'NETWORK_BLOCKED_502_CACHED_FALLBACK'
                                ? 'font-mono text-amber-700 font-medium'
                                : 'font-mono text-slate-500'
                          }
                        >
                          {item.freshness === 'LIVE'
                            ? 'LIVE'
                            : item.freshness === 'CACHED_STALE'
                              ? 'STALE CACHE'
                              : item.freshness === 'CACHED_BRIDGE'
                                ? 'BRIDGE CACHE'
                                : item.freshness === 'MIXED_CACHED'
                                  ? 'MIXED CACHE'
                                  : item.freshness === 'NETWORK_BLOCKED_502_CACHED_FALLBACK'
                                ? 'NETWORK FALLBACK'
                                : 'EOD CACHE'}
                        </span>
                        {item.exchange && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.exchange}</span>
                          </>
                        )}
                        {item.url && (
                          <>
                            <span aria-hidden="true">·</span>
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                            >
                              Link
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px]">
                      <span
                        className={
                          item.scannerStatus === 'SCANNER_PASS'
                            ? 'text-emerald-700 font-semibold'
                            : 'text-slate-500'
                        }
                      >
                        {item.scannerStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data?.truncated && (
        <p className="text-[11px] text-slate-500 text-right tabular-nums">
          Showing newest {data.returnedCount} of {data.totalMatched} matching items.
        </p>
      )}
      {data?.hasMore && (
        <div className="flex justify-center">
          <button type="button" onClick={() => void loadFeed(days, selectedType, data.items.length, true)} disabled={loading}
            className="min-h-[38px] px-4 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-50">
            {loading ? 'Loading more...' : `Load more (${Math.max(0, data.totalMatched - data.items.length)} remaining)`}
          </button>
        </div>
      )}

      <CatalystDeskNewsGroupingPanel
        groupSummary={data?.groupSummary}
        days={days}
        onSelectSymbol={onSelectSymbol}
      />
      <CatalystDeskCompanyNewsSearch />
    </div>
  );
};
