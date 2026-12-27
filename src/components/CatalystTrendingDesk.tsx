import React, { useMemo } from 'react';

type CompanyActivity = {
  symbol: string;
  companyName: string | null;
  today: number;
  previousSix: number;
  newsToday: number;
  previousSixNews: number;
  bullish: number;
  bearish: number;
  bulk: number;
  block: number;
  headlines: string[];
  bullishHeadlines: string[];
  bearishHeadlines: string[];
  bulkHeadlines: string[];
  blockHeadlines: string[];
};

interface CatalystTrendingSummary {
  asOfDate: string;
  previousSixStartDate: string;
  sourceItemCount: number;
  companies: CompanyActivity[];
}

interface CatalystCoverage {
  newsCacheSymbols: number;
  marketCacheSymbols: number;
  marketAnnouncementShortlistCount: number | null;
  marketAnnouncementScope: string;
  bulkBlockDealSymbols: number;
  marketAnnouncementSourceStatuses: Array<{ name: string; status: string; count: number }>;
}

interface CatalystTrendingDeskProps {
  summary: CatalystTrendingSummary;
  coverage: CatalystCoverage;
  onSelectSymbol: (symbol: string) => void;
}

const labelFor = (row: CompanyActivity) =>
  row.companyName ? `${row.companyName} (${row.symbol})` : row.symbol;

export const CatalystTrendingDesk: React.FC<CatalystTrendingDeskProps> = ({
  summary, coverage, onSelectSymbol,
}) => {
  const sections = useMemo(() => {
    const rows = summary.companies;
    const ranked = (pick: (row: CompanyActivity) => number) =>
      rows.filter((row) => pick(row) > 0)
        .sort((a, b) => pick(b) - pick(a) || b.newsToday - a.newsToday || b.today - a.today || a.symbol.localeCompare(b.symbol))
        .slice(0, 5);
    return {
      bullish: ranked((row) => row.bullish),
      bearish: ranked((row) => row.bearish),
      bulk: ranked((row) => row.bulk),
      block: ranked((row) => row.block),
      deals: ranked((row) => row.bulk + row.block),
      activity: ranked((row) => row.newsToday),
      spike: rows.filter((row) => row.newsToday >= 2 && row.previousSixNews >= 2 && row.newsToday > (row.previousSixNews / 6) * 1.5)
        .sort((a, b) => (b.newsToday / Math.max(b.previousSixNews / 6, 0.25)) - (a.newsToday / Math.max(a.previousSixNews / 6, 0.25))
          || b.newsToday - a.newsToday || a.symbol.localeCompare(b.symbol))
        .slice(0, 5),
    };
  }, [summary]);

  const renderRows = (
    title: string,
    rows: CompanyActivity[],
    metric: (row: CompanyActivity) => string,
    tone: string,
    empty: string,
    headlineFor: (row: CompanyActivity) => string | undefined = (row) => row.headlines[0]
  ) => (
    <section className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">{title}</h4>
      {rows.length === 0 ? <p className="text-xs text-slate-500">{empty}</p> : (
        <ol className="space-y-2">
          {rows.map((row) => {
            const canOpenDeepView = !row.symbol.startsWith('BSE:');
            return (
              <li key={row.symbol} className="flex items-start justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => canOpenDeepView && onSelectSymbol(row.symbol)}
                    disabled={!canOpenDeepView}
                    title={canOpenDeepView ? 'Open Stock Deep View' : 'BSE-only record; no NSE Stock Deep View mapping is available'}
                    className={`font-semibold text-left break-words ${canOpenDeepView ? 'text-blue-700 hover:underline' : 'text-slate-500 cursor-not-allowed'}`}
                  >
                    {labelFor(row)}
                  </button>
                  {headlineFor(row) && <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">{headlineFor(row)}</p>}
                </div>
                <span className={`shrink-0 font-semibold tabular-nums ${tone}`}>{metric(row)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );

  return (
    <section className="space-y-3" aria-label="Today's trending companies">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Aaj konti company Trending aahe?</h3>
          <p className="text-[11px] text-slate-500">Today: {summary.asOfDate} · News sentiment is not a buy/sell signal.</p>
          <p className="text-[10px] text-slate-500">Comparison: {summary.previousSixStartDate} to {summary.asOfDate} · observed feed rows only.</p>
        </div>
        <span className="text-[10px] text-slate-500">Top 5 per category</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
        {renderRows('Bullish News', sections.bullish, (r) => `${r.bullish} bullish`, 'text-emerald-700', 'Aaj bullish news nahi.', (r) => r.bullishHeadlines[0])}
        {renderRows('Bearish News', sections.bearish, (r) => `${r.bearish} bearish`, 'text-red-700', 'Aaj bearish news nahi.', (r) => r.bearishHeadlines[0])}
        {renderRows('Bulk Deals', sections.bulk, (r) => `${r.bulk} bulk`, 'text-slate-800', 'Aaj bulk deal entries nahi.', (r) => r.bulkHeadlines[0])}
        {renderRows('Block Deals', sections.block, (r) => `${r.block} block`, 'text-slate-800', 'Aaj block deal entries nahi.', (r) => r.blockHeadlines[0])}
        {renderRows('Bulk / Block Deals', sections.deals, (r) => `${r.bulk} bulk · ${r.block} block`, 'text-slate-800', 'Aaj deal entries nahi.', (r) => r.bulkHeadlines[0] || r.blockHeadlines[0])}
        {renderRows('Most News Today', sections.activity, (r) => `${r.newsToday} news`, 'text-slate-800', 'Aaj news entries nahi.')}
        {renderRows('News Spike vs Observed Previous 6 Days', sections.spike, (r) => `${r.newsToday} today · ${r.previousSixNews} previous`, 'text-amber-700', 'Observed feed मध्ये स्पष्ट news spike आढळला नाही.')}
      </div>
      <p className="text-[10px] text-slate-500">
        Ranking {summary.sourceItemCount} matched feed rows वर आधारित आहे; similar source rows display मधून काढलेले नाहीत. Bullish/Bearish आणि News Spike मोजणीत Bulk/Block Deals धरलेले नाहीत.
      </p>
      <p className="text-[10px] text-slate-500">
        Coverage snapshot: per-stock news cache {coverage.newsCacheSymbols} companies · exchange/RSS cache {coverage.marketCacheSymbols} companies ({coverage.marketAnnouncementScope}; active shortlist {coverage.marketAnnouncementShortlistCount ?? 'unknown'}) · 30D deal archive {coverage.bulkBlockDealSymbols} companies. हा पूर्ण NSE-universe news scan नाही; न शोधलेल्या कंपन्यांची media news cache मध्ये नसू शकते.
      </p>
      {coverage.marketAnnouncementSourceStatuses.length > 0 && (
        <p className="text-[10px] text-slate-500">
          Exchange/RSS sources: {coverage.marketAnnouncementSourceStatuses.map((source) => `${source.name}: ${source.status}`).join(' · ')}
        </p>
      )}
    </section>
  );
};
