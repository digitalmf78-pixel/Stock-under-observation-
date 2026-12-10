import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';

interface T2TWatchRow {
  symbol: string;
  series: 'BE' | 'BZ';
  lastSeenDate: string;
  close: number | null;
  volume: number | null;
  deliveryQty: number | null;
  deliveryPct: number | null;
  recentSessions: Array<{ date: string; deliveryPct: number | null; close: number | null; volume: number | null }>;
  status: 'EXCLUDED_T2T';
  reason: string;
}

interface T2TWatchResponse {
  latestDate: string;
  total: number;
  rows: T2TWatchRow[];
}

interface T2TWatchViewProps {
  onSelectSymbol: (symbol: string) => void;
  externalReloadSeq?: number;
}

const fmt = (value: number | null, digits = 2) =>
  value === null || !Number.isFinite(value) ? '—' : value.toLocaleString('en-IN', { maximumFractionDigits: digits });

const PAGE_SIZE = 50;

export const T2TWatchView: React.FC<T2TWatchViewProps> = ({ onSelectSymbol, externalReloadSeq = 0 }) => {
  const [data, setData] = useState<T2TWatchResponse>({ latestDate: '', total: 0, rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [seriesFilter, setSeriesFilter] = useState<'ALL' | 'BE' | 'BZ'>('ALL');
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/t2t-watch');
      setData(await parseJsonResponseSafe<T2TWatchResponse>(response));
    } catch (err) {
      setError((err as Error).message || 'Unable to load T2T watch data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load, externalReloadSeq]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toUpperCase();
    return data.rows.filter((row) => {
      const matchSeries = seriesFilter === 'ALL' || row.series === seriesFilter;
      const matchSearch = !q || row.symbol.toUpperCase().includes(q);
      return matchSeries && matchSearch;
    });
  }, [data.rows, search, seriesFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, seriesFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safePage]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">T2T Exclusion Watch (BE/BZ)</h2>
          <p className="mt-1 text-xs text-slate-600">Separate historical observation only. These securities are not eligible for EQ Stock Selection, Tier 1/2/3 or BUY.</p>
          <p className="mt-1 text-[11px] text-slate-500">Latest NSE EOD archive date: {data.latestDate || 'Not available'} · {data.total} symbols</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>Mandatory T2T settlement risk: BE/BZ rows are shown for transparency and must never be treated as stock-selection recommendations.</span>
      </div>

      {!loading && data.rows.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter BE/BZ symbol..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 font-mono"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-md">
              {(['ALL', 'BE', 'BZ'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSeriesFilter(s)}
                  className={`px-2.5 py-1 rounded text-xs font-mono transition-colors ${
                    seriesFilter === s ? 'bg-white text-slate-900 font-semibold shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              {filteredRows.length} matching
            </span>
          </div>
        </div>
      )}

      {error && <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
      {loading && <div className="text-sm text-slate-500">Loading BE/BZ history…</div>}
      {!loading && !error && data.rows.length === 0 && <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">No BE/BZ securities found in the currently indexed archive.</div>}

      {!loading && data.rows.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-auto max-h-[68vh]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2.5 py-2.5">Symbol</th><th className="px-2.5 py-2.5">Series</th><th className="px-2.5 py-2.5">Last Seen</th><th className="px-2.5 py-2.5 text-right">Close (₹)</th><th className="px-2.5 py-2.5 text-right">Volume</th><th className="px-2.5 py-2.5 text-right">Delivery Qty</th><th className="px-2.5 py-2.5 text-right">Delivery %</th><th className="px-2.5 py-2.5">Recent 5 indexed sessions</th><th className="px-2.5 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedRows.map((row) => (
                  <tr key={row.symbol} className="hover:bg-slate-50">
                    <td className="px-2.5 py-2"><button type="button" onClick={() => onSelectSymbol(row.symbol)} className="font-mono font-semibold text-blue-700 hover:underline">{row.symbol}</button></td>
                    <td className="px-2.5 py-2 font-mono">{row.series}</td>
                    <td className="px-2.5 py-2 whitespace-nowrap font-mono text-slate-600">{row.lastSeenDate}</td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{fmt(row.close)}</td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{fmt(row.volume, 0)}</td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{fmt(row.deliveryQty, 0)}</td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{row.deliveryPct === null ? '—' : `${fmt(row.deliveryPct)}%`}</td>
                    <td className="px-2.5 py-2"><div className="flex flex-wrap gap-1">{row.recentSessions.map((session) => <span key={session.date} title={`Close: ₹${fmt(session.close)} · Volume: ${fmt(session.volume, 0)}`} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono">{session.date.slice(5)}: {session.deliveryPct === null ? '—' : `${fmt(session.deliveryPct)}%`}</span>)}</div></td>
                    <td className="px-2.5 py-2"><span className="whitespace-nowrap rounded bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">EXCLUDED · T2T</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredRows.length)} of {filteredRows.length}
              </span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                <span className="font-mono text-[11px] px-2">{safePage} / {totalPages}</span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
