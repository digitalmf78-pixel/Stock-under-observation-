import React, { useEffect, useState } from 'react';
import { Calculator, Search } from 'lucide-react';
import type {
  SignalHorizonBucketStats,
  SignalHorizonKey,
  SignalHorizonOutcome,
  SignalLogEntry,
  SignalSummaryStats,
} from '../types/trading';
import { formatMarketCapCr, getCapBadgeClass, getCapShortLabel } from '../utils/marketCap';
import { formatDeliveryCategoryLabel } from '../utils/screenerDisplay';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';

const HORIZON_OPTIONS: SignalHorizonKey[] = ['5D', '10D', '20D'];

function getSignalHorizonOutcome(
  sig: SignalLogEntry,
  horizon: SignalHorizonKey
): SignalHorizonOutcome {
  if (sig.evalHorizons?.[horizon]) {
    return sig.evalHorizons[horizon];
  }
  const horizonSessions = horizon === '5D' ? 5 : horizon === '10D' ? 10 : 20;
  if (horizon === '5D' && sig.evalReturnPct !== null && sig.evalStatus === 'MATURED') {
    return {
      horizonSessions: 5,
      status: 'MATURED',
      availableSessions: 5,
      returnPct: sig.evalReturnPct,
      mfePct: sig.evalMfePct,
      maePct: sig.evalMaePct,
    };
  }
  return {
    horizonSessions,
    status: 'PENDING',
    availableSessions: 0,
    returnPct: null,
    mfePct: null,
    maePct: null,
  };
}

interface SignalsViewProps {
  onSelectSymbol: (symbol: string) => void;
  onSendToRisk: (signal: SignalLogEntry) => void;
  externalReloadSeq?: number;
}

export const SignalsView: React.FC<SignalsViewProps> = ({
  onSelectSymbol,
  onSendToRisk,
  externalReloadSeq = 0,
}) => {
  const [q, setQ] = useState('');
  const [date, setDate] = useState('ALL');
  const [setup, setSetup] = useState('ALL');
  const [delivery, setDelivery] = useState('ALL');
  const [activeHorizon, setActiveHorizon] = useState<SignalHorizonKey>('5D');
  const [rows, setRows] = useState<SignalLogEntry[]>([]);
  const [observationTab, setObservationTab] = useState<'ALL_21D' | 'WAITING_ENTRY' | 'TRIGGERED_PL'>('ALL_21D');
  const [dates, setDates] = useState<string[]>([]);
  const [setups, setSetups] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<SignalSummaryStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q,
          date,
          setup,
          delivery,
          limit: '120',
        });
        const res = await fetch(`/api/signals?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await parseJsonResponseSafe<{
          rows?: SignalLogEntry[];
          total?: number;
          dates?: string[];
          setups?: string[];
          summary?: SignalSummaryStats | null;
        }>(res);
        if (controller.signal.aborted) return;
        setRows(json.rows || []);
        setTotal(json.total || 0);
        setDates(json.dates || []);
        setSetups(json.setups || []);
        setSummary(json.summary || null);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Failed to load signal history log');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, date, setup, delivery, externalReloadSeq]);

  const filteredRows = rows.filter((sig) => {
    const isTriggered = sig.evalReturnPct !== null && sig.evalReturnPct >= 2.0;
    if (observationTab === 'WAITING_ENTRY') {
      return !isTriggered;
    }
    if (observationTab === 'TRIGGERED_PL') {
      return isTriggered;
    }
    return true;
  });

  const watchBucket: SignalHorizonBucketStats | null =
    summary?.watch?.horizons?.[activeHorizon] ?? null;
  const skipBucket: SignalHorizonBucketStats | null =
    summary?.skip?.horizons?.[activeHorizon] ?? null;

  const renderCohortPanel = (
    title: string,
    badgeClass: string,
    bucket: SignalHorizonBucketStats | null
  ) => (
    <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${badgeClass}`}>
          {title}
        </span>
        <span className="font-mono text-[11px] text-slate-600">
          {bucket ? `${bucket.maturedCount} / ${bucket.totalCount} matured` : '0 / 0 matured'}
          {bucket && bucket.pendingCount > 0 ? ` · ${bucket.pendingCount} pending` : ''}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        <div>
          <div className="text-[11px] text-slate-500">{activeHorizon} Win Rate</div>
          <div className="mt-0.5 text-base font-semibold font-mono text-blue-700">
            {bucket && bucket.winRatePct !== null ? `${bucket.winRatePct.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            {bucket ? `${bucket.positiveReturnCount}/${bucket.maturedCount} pos` : '0/0 pos'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Avg Return</div>
          <div
            className={`mt-0.5 text-base font-semibold font-mono ${
              bucket?.avgReturnPct === null || bucket?.avgReturnPct === undefined
                ? 'text-slate-400'
                : bucket.avgReturnPct >= 0
                  ? 'text-emerald-700'
                  : 'text-rose-700'
            }`}
          >
            {bucket && bucket.avgReturnPct !== null
              ? `${bucket.avgReturnPct >= 0 ? '+' : ''}${bucket.avgReturnPct.toFixed(2)}%`
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Avg MFE / MAE</div>
          <div className="mt-0.5 text-xs font-semibold font-mono text-slate-800 whitespace-nowrap">
            {bucket && bucket.avgMfePct !== null ? `+${bucket.avgMfePct.toFixed(1)}%` : '—'} /{' '}
            {bucket && bucket.avgMaePct !== null ? `${bucket.avgMaePct.toFixed(1)}%` : '—'}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {error && (
        <div className="px-4 py-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
          {error}
        </div>
      )}
      {/* Signal Outcome & Rejection Audit Strip */}
      {summary && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  Fixed-Horizon Signal Outcomes ({activeHorizon} Forward Sessions)
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  All-history summary (not affected by the table filters): WATCH ({summary.watchTotal}) and SKIP ({summary.skipTotal}) cohorts
                  {summary.waitTotal > 0 ? ` · ${summary.waitTotal} WAIT_FOR_DATA` : ''}
                </div>
              </div>
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs font-mono">
                {HORIZON_OPTIONS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setActiveHorizon(h)}
                    className={`px-2.5 py-1 rounded transition-colors ${
                      activeHorizon === h
                        ? 'bg-blue-600 text-white font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {h}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {renderCohortPanel(
                'WATCH',
                'bg-emerald-50 text-emerald-800 border-emerald-200',
                watchBucket
              )}
              {renderCohortPanel(
                'SKIP',
                'bg-slate-100 text-slate-700 border-slate-300',
                skipBucket
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-semibold text-slate-900 mb-2">
              All-History SKIP Rejections (not affected by table filters)
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              {summary.rejectionBreakdown.slice(0, 6).map((item) => (
                <div key={item.reason} className="p-2 bg-slate-50 border border-slate-200 rounded">
                  <div className="text-slate-600 truncate">{item.reason}</div>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {item.count.toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Observation Tabs Bar */}
      <div className="flex flex-wrap items-center gap-1.5 p-3 bg-white border border-slate-200 rounded-lg shadow-sm text-xs">
        <span className="font-semibold text-slate-700 mr-1">Observation &amp; Entry Lifecycle:</span>
        <button
          type="button"
          onClick={() => setObservationTab('ALL_21D')}
          className={`px-3 py-1.5 font-semibold rounded-md transition-all ${
            observationTab === 'ALL_21D'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          All Observations (21D) ({rows.length})
        </button>
        <button
          type="button"
          onClick={() => setObservationTab('WAITING_ENTRY')}
          className={`px-3 py-1.5 font-semibold rounded-md transition-all ${
            observationTab === 'WAITING_ENTRY'
              ? 'bg-amber-700 text-white shadow-sm'
              : 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'
          }`}
        >
          Waiting for Entry ({rows.filter(sig => !(sig.evalReturnPct !== null && sig.evalReturnPct >= 2.0)).length})
        </button>
        <button
          type="button"
          onClick={() => setObservationTab('TRIGGERED_PL')}
          className={`px-3 py-1.5 font-semibold rounded-md transition-all ${
            observationTab === 'TRIGGERED_PL'
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
          }`}
        >
          Triggered Entries (P&amp;L) ({rows.filter(sig => sig.evalReturnPct !== null && sig.evalReturnPct >= 2.0).length})
        </button>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5 sm:gap-3">
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5 sm:gap-3 flex-1">
          <div className="relative w-full sm:w-auto sm:min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search symbol..."
              className="w-full min-h-[38px] pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white"
            />
          </div>

          <select
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Dates ({dates.length})</option>
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <select
            value={setup}
            onChange={(e) => setSetup(e.target.value)}
            className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Setup Types</option>
            {setups.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={delivery}
            onChange={(e) => setDelivery(e.target.value)}
            className="w-full sm:w-auto min-h-[38px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Delivery Categories</option>
            <option value="A">Category A</option>
            <option value="B">Category B</option>
            <option value="A_AND_B">A_AND_B (all 5 sessions &gt;=60%)</option>
            <option value="A_ONLY">A_ONLY (5-session average &gt;=60%)</option>
          </select>
        </div>

        <div className="text-xs font-mono text-slate-500">
          Showing {filteredRows.length.toLocaleString()} of {total.toLocaleString()} filtered entries
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Desktop Table View */}
        <div className="hidden md:block max-h-[65vh] overflow-auto">
          <table className="w-full text-left border-collapse text-[11px] xl:text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium leading-tight">
                <th className="py-2 px-3">EOD Date</th>
                <th className="py-2 px-2">Symbol</th>
                <th className="py-2 px-2">Setup &amp; Trend</th>
                <th className="py-2 px-2">Observation Lifecycle</th>
                <th className="py-2 px-2 text-right">Score</th>
                <th className="py-2 px-2 text-right">RVOL</th>
                <th
                  className="py-2 px-2 text-right"
                  title="Existing EOD scanner stop-distance metric; it retains the scanner's risk/share floor and is not the Risk Calculator's exact entry-to-stop percentage."
                >
                  EOD Stop %
                </th>
                <th className="py-2 px-2 text-right">Fwd ({activeHorizon})</th>
                <th className="py-2 px-2 text-right">MFE / MAE ({activeHorizon})</th>
                <th className="py-2 px-2">Gate Rejection Reasons</th>
                <th className="py-2 px-3 text-right">Risk Sizer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td colSpan={11} className="py-3 px-4">
                      <div className="h-3.5 bg-slate-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-slate-500">
                    No signal history records match the active filters.
                  </td>
                </tr>
              ) : (
                filteredRows.map((sig, i) => {
                  const outcome = getSignalHorizonOutcome(sig, activeHorizon);
                  const deliveryLabel = formatDeliveryCategoryLabel(sig.deliveryCategory).shortLabel;
                  const isPending = outcome.status === 'PENDING' || outcome.returnPct === null;
                  const isTriggered = sig.evalReturnPct !== null && sig.evalReturnPct >= 2.0;
                  return (
                  <tr
                    key={`${sig.eodDate}-${sig.symbol}-${i}`}
                    className="hover:bg-slate-50 transition-colors"
                  >
                    <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {sig.eodDate}
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          onClick={() => onSelectSymbol(sig.symbol)}
                          className="font-mono font-semibold text-blue-700 hover:underline"
                        >
                          {sig.symbol}
                        </button>
                        {getCapShortLabel(sig.marketCapCategory) && (
                          <span
                            title={formatMarketCapCr(sig.marketCapCr)}
                            className={`px-1 py-0.5 text-[9px] font-mono font-semibold border rounded ${getCapBadgeClass(
                              sig.marketCapCategory
                            )}`}
                          >
                            {getCapShortLabel(sig.marketCapCategory)}
                          </span>
                        )}
                        {sig.ema21Cross44Bullish ? (
                          <span className="px-1 py-0.5 text-[9px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                            21×44
                          </span>
                        ) : sig.ema21AboveEma44 ? (
                          <span className="px-1 py-0.5 text-[9px] font-mono bg-emerald-50/60 text-emerald-700 border border-emerald-200 rounded">
                            21&gt;44
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        <span
                          className={
                            sig.watchlistStatus === 'WATCH'
                              ? 'font-semibold text-emerald-700'
                              : sig.watchlistStatus === 'SKIP'
                                ? 'text-slate-600'
                                : 'text-amber-700'
                          }
                        >
                          {sig.watchlistStatus}
                        </span>{' '}
                        · {deliveryLabel} · {sig.liquidityTier}
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="font-medium text-slate-900">{sig.setupType}</div>
                      <div className="text-[10px] text-slate-500">{sig.trendClassification}</div>
                    </td>
                    <td className="py-2 px-2">
                      {isTriggered ? (
                        <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                          ⚡ ENTRY_TRIGGERED
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                          🔭 OBSERVING ({sig.watchlistStatus === 'WATCH' ? 'WAIT_PULLBACK' : 'DO_NOT_CHASE'})
                        </span>
                      )}
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        Zone: ₹{sig.entryZoneLow?.toFixed(1) ?? '—'} - ₹{sig.entryZoneHigh?.toFixed(1) ?? '—'}
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900">
                      {sig.v8Score ?? '—'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-700">
                      {sig.rvol !== null ? `${sig.rvol.toFixed(2)}x` : '—'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-700">
                      {sig.stopDistancePct !== null ? `${sig.stopDistancePct.toFixed(1)}%` : '—'}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono font-semibold whitespace-nowrap ${
                        isPending
                          ? 'text-slate-400'
                          : outcome.returnPct! >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                      }`}
                    >
                      {!isPending ? (
                        `${outcome.returnPct! >= 0 ? '+' : ''}${outcome.returnPct!.toFixed(2)}%`
                      ) : (
                        <span className="px-1.5 py-0.5 text-[10px] bg-slate-100 text-slate-600 border border-slate-200 rounded">
                          PENDING ({outcome.availableSessions}/{outcome.horizonSessions}d)
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                      {!isPending && outcome.mfePct !== null && outcome.maePct !== null
                        ? `+${outcome.mfePct.toFixed(1)}% / ${outcome.maePct.toFixed(1)}%`
                        : 'PENDING'}
                    </td>
                    <td className="py-2 px-2 font-mono text-[10px] xl:text-[11px] text-slate-600 max-w-[180px] xl:max-w-[220px]">
                      {sig.skipReasons.length > 0
                        ? sig.skipReasons.join(' · ')
                        : sig.watchlistStatus}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        onClick={() => onSendToRisk(sig)}
                        disabled={sig.entryZoneHigh === null || sig.stopLoss === null}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-40 rounded transition-colors whitespace-nowrap shrink-0"
                      >
                        <Calculator className="w-3 h-3" />
                        Size Trade
                      </button>
                    </td>
                  </tr>
                );
              })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards View */}
        <div className="md:hidden divide-y divide-slate-100">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="p-4 space-y-3 animate-pulse">
                <div className="h-4 bg-slate-100 rounded w-1/3" />
                <div className="h-3 bg-slate-100 rounded w-2/3" />
                <div className="h-8 bg-slate-100 rounded w-full" />
              </div>
            ))
          ) : filteredRows.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-500">
              No signal history records match the active filters.
            </div>
          ) : (
            filteredRows.map((sig, i) => {
              const outcome = getSignalHorizonOutcome(sig, activeHorizon);
              const deliveryLabel = formatDeliveryCategoryLabel(sig.deliveryCategory).shortLabel;
              const isPending = outcome.status === 'PENDING' || outcome.returnPct === null;
              const isTriggered = sig.evalReturnPct !== null && sig.evalReturnPct >= 2.0;
              return (
                <div key={`m-${sig.eodDate}-${sig.symbol}-${i}`} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(sig.symbol)}
                          className="font-mono text-sm font-bold text-blue-700 hover:underline min-h-[36px] flex items-center"
                        >
                          {sig.symbol}
                        </button>
                        {getCapShortLabel(sig.marketCapCategory) && (
                          <span
                            title={formatMarketCapCr(sig.marketCapCr)}
                            className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded ${getCapBadgeClass(
                              sig.marketCapCategory
                            )}`}
                          >
                            {getCapShortLabel(sig.marketCapCategory)}
                          </span>
                        )}
                        {sig.ema21Cross44Bullish ? (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                            21×44
                          </span>
                        ) : sig.ema21AboveEma44 ? (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono bg-emerald-50/60 text-emerald-700 border border-emerald-200 rounded">
                            21&gt;44
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        <span
                          className={
                            sig.watchlistStatus === 'WATCH'
                              ? 'font-semibold text-emerald-700'
                              : sig.watchlistStatus === 'SKIP'
                                ? 'text-slate-600'
                                : 'text-amber-700'
                          }
                        >
                          {sig.watchlistStatus}
                        </span>{' '}
                        · {deliveryLabel} · {sig.liquidityTier}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0">
                      {sig.eodDate}
                    </span>
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-md p-2.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">{sig.setupType}</span>
                      {isTriggered ? (
                        <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                          ⚡ ENTRY_TRIGGERED
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                          🔭 OBSERVING
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-200/60 font-mono text-[11px]">
                      <div>
                        <div className="text-slate-500">Score</div>
                        <div className="font-semibold text-slate-900">{sig.v8Score ?? '—'}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">RVOL</div>
                        <div className="text-slate-700">{sig.rvol !== null ? `${sig.rvol.toFixed(2)}x` : '—'}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Entry Zone</div>
                        <div className="text-slate-700">₹{sig.entryZoneLow?.toFixed(1) ?? '—'}</div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 font-mono text-[11px]">
                      <div>
                        <div className="text-slate-500">Fwd Return ({activeHorizon})</div>
                        <div
                          className={`font-semibold ${
                            isPending
                              ? 'text-slate-400'
                              : outcome.returnPct! >= 0
                                ? 'text-emerald-700'
                                : 'text-rose-700'
                          }`}
                        >
                          {!isPending ? (
                            `${outcome.returnPct! >= 0 ? '+' : ''}${outcome.returnPct!.toFixed(2)}%`
                          ) : (
                            <span className="text-[10px] text-slate-500">
                              PENDING ({outcome.availableSessions}/{outcome.horizonSessions}d)
                            </span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">MFE / MAE</div>
                        <div className="text-slate-700">
                          {!isPending && outcome.mfePct !== null && outcome.maePct !== null
                            ? `+${outcome.mfePct.toFixed(1)}% / ${outcome.maePct.toFixed(1)}%`
                            : 'PENDING'}
                        </div>
                      </div>
                    </div>

                    {sig.skipReasons.length > 0 && (
                      <div className="pt-1 border-t border-slate-200/60 text-[11px] font-mono text-slate-600">
                        <span className="text-slate-400">Gate:</span> {sig.skipReasons.join(' · ')}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onSendToRisk(sig)}
                    disabled={sig.entryZoneHigh === null || sig.stopLoss === null}
                    className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-40 rounded-md border border-blue-200 transition-colors"
                  >
                    <Calculator className="w-3.5 h-3.5" />
                    Size Trade
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
