import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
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

export const T2TWatchView: React.FC<T2TWatchViewProps> = ({ onSelectSymbol, externalReloadSeq = 0 }) => {
  const [data, setData] = useState<T2TWatchResponse>({ latestDate: '', total: 0, rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="p-3 sm:p-6 space-y-4 pb-20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">T2T Exclusion Watch (BE/BZ)</h2>
          <p className="mt-1 text-xs text-slate-600">Separate historical observation only. These securities are not eligible for EQ Stock Selection, Tier 1/2/3 or BUY.</p>
          <p className="mt-1 text-[11px] text-slate-500">Latest NSE EOD archive date: {data.latestDate || 'Not available'} · {data.total} symbols</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>Mandatory T2T settlement risk: BE/BZ rows are shown for transparency and must never be treated as stock-selection recommendations.</span>
      </div>

      {error && <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
      {loading && <div className="text-sm text-slate-500">Loading BE/BZ history…</div>}
      {!loading && !error && data.rows.length === 0 && <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">No BE/BZ securities found in the currently indexed archive.</div>}

      {!loading && data.rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-3">Symbol</th><th className="px-3 py-3">Series</th><th className="px-3 py-3">Last Seen</th><th className="px-3 py-3 text-right">Close (₹)</th><th className="px-3 py-3 text-right">Volume</th><th className="px-3 py-3 text-right">Delivery Qty</th><th className="px-3 py-3 text-right">Delivery %</th><th className="px-3 py-3">Recent 5 indexed sessions</th><th className="px-3 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map((row) => (
                <tr key={row.symbol} className="hover:bg-slate-50">
                  <td className="px-3 py-3"><button type="button" onClick={() => onSelectSymbol(row.symbol)} className="font-semibold text-blue-700 hover:underline">{row.symbol}</button></td>
                  <td className="px-3 py-3 font-mono">{row.series}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{row.lastSeenDate}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(row.close)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(row.volume, 0)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(row.deliveryQty, 0)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{row.deliveryPct === null ? '—' : `${fmt(row.deliveryPct)}%`}</td>
                  <td className="px-3 py-3"><div className="flex flex-wrap gap-1">{row.recentSessions.map((session) => <span key={session.date} title={`Close: ₹${fmt(session.close)} · Volume: ${fmt(session.volume, 0)}`} className="rounded bg-slate-100 px-1.5 py-1 text-[10px]">{session.date.slice(5)}: {session.deliveryPct === null ? '—' : `${fmt(session.deliveryPct)}%`}</span>)}</div></td>
                  <td className="px-3 py-3"><span className="whitespace-nowrap rounded bg-amber-100 px-2 py-1 text-[10px] font-semibold text-amber-800">EXCLUDED · T2T</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
