import React, { useMemo } from 'react';

type TrendingItem = {
  symbol: string;
  companyName: string | null;
  publishedAt: string;
  headline: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  newsType: 'BULK_DEAL' | 'BLOCK_DEAL' | 'ANNOUNCEMENT' | 'OTHER_NEWS';
};

interface CatalystTrendingDeskProps {
  items: TrendingItem[];
  asOfDate: string;
  truncated: boolean;
  totalMatched: number;
  onSelectSymbol: (symbol: string) => void;
}

type CompanyActivity = {
  symbol: string;
  companyName: string | null;
  today: number;
  previousSix: number;
  bullish: number;
  bearish: number;
  bulk: number;
  block: number;
  headlines: string[];
};

const labelFor = (row: CompanyActivity) =>
  row.companyName ? `${row.companyName} (${row.symbol})` : row.symbol;

export const CatalystTrendingDesk: React.FC<CatalystTrendingDeskProps> = ({
  items, asOfDate, truncated, totalMatched, onSelectSymbol,
}) => {
  const sections = useMemo(() => {
    const map = new Map<string, CompanyActivity>();
    for (const item of items) {
      const row = map.get(item.symbol) ?? {
        symbol: item.symbol, companyName: item.companyName, today: 0,
        previousSix: 0, bullish: 0, bearish: 0, bulk: 0, block: 0, headlines: [],
      };
      if (item.publishedAt === asOfDate) {
        row.today += 1;
        if (item.sentiment === 'BULLISH') row.bullish += 1;
        if (item.sentiment === 'BEARISH') row.bearish += 1;
        if (item.newsType === 'BULK_DEAL') row.bulk += 1;
        if (item.newsType === 'BLOCK_DEAL') row.block += 1;
        if (row.headlines.length < 2) row.headlines.push(item.headline);
      } else {
        row.previousSix += 1;
      }
      map.set(item.symbol, row);
    }
    const rows = Array.from(map.values()).filter((row) => row.today > 0);
    const ranked = (pick: (row: CompanyActivity) => number) =>
      rows.filter((row) => pick(row) > 0)
        .sort((a, b) => pick(b) - pick(a) || b.today - a.today || a.symbol.localeCompare(b.symbol))
        .slice(0, 5);
    return {
      bullish: ranked((row) => row.bullish),
      bearish: ranked((row) => row.bearish),
      deals: ranked((row) => row.bulk + row.block),
      activity: ranked((row) => row.today),
      spike: rows.filter((row) => row.today >= 2 && row.today > (row.previousSix / 6) * 1.5)
        .sort((a, b) => (b.today / Math.max(b.previousSix / 6, 0.25)) - (a.today / Math.max(a.previousSix / 6, 0.25)))
        .slice(0, 5),
    };
  }, [items, asOfDate]);

  const renderRows = (title: string, rows: CompanyActivity[], metric: (row: CompanyActivity) => string, tone: string, empty: string) => (
    <section className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">{title}</h4>
      {rows.length === 0 ? <p className="text-xs text-slate-500">{empty}</p> : (
        <ol className="space-y-2">
          {rows.map((row) => (
            <li key={row.symbol} className="flex items-start justify-between gap-3 text-xs">
              <div className="min-w-0">
                <button type="button" onClick={() => onSelectSymbol(row.symbol)} className="font-semibold text-blue-700 hover:underline text-left break-words">
                  {labelFor(row)}
                </button>
                {row.headlines[0] && <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">{row.headlines[0]}</p>}
              </div>
              <span className={`shrink-0 font-semibold tabular-nums ${tone}`}>{metric(row)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  return (
    <section className="space-y-3" aria-label="Today's trending companies">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Aaj konti company Trending aahe?</h3>
          <p className="text-[11px] text-slate-500">Today: {asOfDate} · News sentiment is not a buy/sell signal.</p>
        </div>
        <span className="text-[10px] text-slate-500">Top 5 per category</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
        {renderRows('Bullish News', sections.bullish, (r) => `${r.bullish} bullish`, 'text-emerald-700', 'Aaj bullish news nahi.')}
        {renderRows('Bearish News', sections.bearish, (r) => `${r.bearish} bearish`, 'text-red-700', 'Aaj bearish news nahi.')}
        {renderRows('Bulk / Block Deals', sections.deals, (r) => `${r.bulk} bulk · ${r.block} block`, 'text-slate-800', 'Aaj deal entries nahi.')}
        {renderRows('Most News Today', sections.activity, (r) => `${r.today} news`, 'text-slate-800', 'Aaj news entries nahi.')}
        {renderRows('News Spike vs Previous 6 Days', sections.spike, (r) => `${r.today} today`, 'text-amber-700', 'स्पष्ट news spike आढळला नाही.')}
      </div>
      <p className="text-[10px] text-slate-500">
        {truncated
          ? `Feed मध्ये ${totalMatched} entries आहेत; सध्या परत आलेल्या ${items.length} entries वरून ranking दाखवली आहे. पूर्ण ranking साठी server-side aggregation पुढील टप्प्यात आवश्यक आहे.`
          : `Ranking loaded feed मधील ${items.length} entries वर आधारित आहे. एकाच बातमीच्या duplicate rows वगळण्याचे feed चे नियम लागू आहेत.`}
      </p>
    </section>
  );
};
