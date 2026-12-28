import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  FileText,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import { authFetch } from '../utils/authClient';
import { parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import { resolveBrokerReportAsOfDate } from '../utils/brainUiGuards';

const MAX_REPORT_CHARS = 25_000;

interface BrokerReportAnalysisResponse {
  ok: true;
  readOnly: true;
  symbol: string | null;
  symbolBadge: '[N500-CASH]' | '[F&O]' | '[PIT_UNVERIFIED]' | null;
  isFno: boolean | null;
  universePitStatus: 'PIT_ALIGNED' | 'PIT_UNVERIFIED' | null;
  pitStatus: 'PIT_VALID' | 'PIT_FUTURE_OR_UNVERIFIED' | 'DATE_UNAVAILABLE';
  horizon: '12M_BROKER_SHADOW';
  verified: false;
  overwroteSwingLevels: false;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: 50;
    autoBoostBlocked: true;
    horizonMismatch: true;
  };
  brokerMeta: {
    broker: string;
    rating: string;
    targetPrice12m: number | null;
    reportDate: string | null;
    asOfDate: string | null;
  };
  swingHorizon: {
    horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
    overwroteSwingLevels: false;
    referencePlan: {
      entryLow: number | null;
      entryHigh: number | null;
      stopLoss: number | null;
      target1: number | null;
      target2: number | null;
      avwapState: string | null;
      closePrice: number | null;
    };
  };
  hinglishSummary: {
    keyThesis: string;
    valuationAndHorizonNote: string;
    redFlags: string[];
    swingFit: string;
  };
  telegramPreviewText?: string;
  catalystSidecar?: {
    freshness: 'LIVE' | 'CACHED_STALE' | 'ERROR';
    badge: string;
    headline: string;
    sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    isBearishWarning: boolean;
  } | null;
}

export interface BrokerReportPasteCardProps {
  defaultSymbol?: string;
  defaultAsOfDate?: string | null;
}

function fmtInr(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export const BrokerReportPasteCard: React.FC<BrokerReportPasteCardProps> = ({
  defaultSymbol = '',
  defaultAsOfDate = null,
}) => {
  const [symbol, setSymbol] = useState(defaultSymbol);
  const [symbolTouched, setSymbolTouched] = useState(false);
  const [broker, setBroker] = useState('');
  const [rating, setRating] = useState('');
  const [targetPrice12m, setTargetPrice12m] = useState('');
  const [reportDate, setReportDate] = useState('');
  const [asOfDate, setAsOfDate] = useState(resolveBrokerReportAsOfDate(defaultAsOfDate));
  const [asOfTouched, setAsOfTouched] = useState(false);
  const [includeTelegramPreview, setIncludeTelegramPreview] = useState(true);
  const [reportText, setReportText] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BrokerReportAnalysisResponse | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!symbolTouched && defaultSymbol) {
      setSymbol(defaultSymbol);
    }
  }, [defaultSymbol, symbolTouched]);

  useEffect(() => {
    if (!asOfTouched && defaultAsOfDate) {
      setAsOfDate(resolveBrokerReportAsOfDate(defaultAsOfDate));
    }
  }, [defaultAsOfDate, asOfTouched]);

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setCopied(false);

    if (!reportText.trim()) {
      setErrorMsg('Please paste broker research report text before analyzing (400: empty input).');
      return;
    }
    if (reportText.length > MAX_REPORT_CHARS) {
      setErrorMsg(`Report text exceeds the ${MAX_REPORT_CHARS.toLocaleString('en-IN')} character limit.`);
      return;
    }

    const parsedTarget =
      targetPrice12m.trim() !== '' && Number.isFinite(Number(targetPrice12m))
        ? Number(targetPrice12m)
        : undefined;

    setSubmitting(true);
    try {
      const res = await authFetch('/api/brain/analyze-broker-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          symbol: symbol.trim().toUpperCase() || undefined,
          broker: broker.trim() || undefined,
          rating: rating || undefined,
          targetPrice12m: parsedTarget,
          reportDate: reportDate.trim() || undefined,
          asOfDate: asOfDate.trim() || undefined,
          includeTelegramPreview,
          reportText,
        }),
      });

      const json = await parseOptionalJsonSafe<BrokerReportAnalysisResponse & { error?: string }>(res);
      if (res.status === 401) {
        setErrorMsg('Admin unlock required (401) to run read-only broker report analysis.');
        return;
      }
      if (res.status === 400) {
        setErrorMsg(json?.error || 'Invalid report payload (400). Please verify inputs.');
        return;
      }
      if (!res.ok || !json || json.ok !== true) {
        setErrorMsg(json?.error || `Analysis request failed (HTTP ${res.status}).`);
        return;
      }
      setResult(json);
    } catch (err) {
      setErrorMsg((err as Error).message || 'Failed to analyze broker report.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPreview = async () => {
    if (!result?.telegramPreviewText) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(result.telegramPreviewText);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } else {
        setErrorMsg('Clipboard access unavailable in this browser context — copy manually from the preview box.');
      }
    } catch {
      setErrorMsg('Failed to copy preview to clipboard — select text manually.');
    }
  };

  const charCount = reportText.length;

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200">
            <FileText className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Broker Report Shadow Analyzer (Read-Only)
              </h3>
              <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                12M_BROKER_SHADOW · Cap &lt;= 50%
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              Paste research notes for structured Hinglish thesis, red flags &amp; 12M vs T+1..T+21 swing separation. Never mutates ledgers, caps, or live Telegram state.
            </p>
          </div>
        </div>
        <div className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-600 self-start sm:self-auto">
          <Lock className="h-3 w-3 text-slate-500" />
          <span>autoBoostBlocked: true</span>
        </div>
      </div>

      {/* Form */}
      <form onSubmit={handleAnalyze} className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Symbol
            </label>
            <input
              type="text"
              value={symbol}
              onChange={(e) => {
                setSymbolTouched(true);
                setSymbol(e.target.value.toUpperCase());
              }}
              placeholder="PRIVISCL"
              maxLength={24}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-mono text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Broker
            </label>
            <input
              type="text"
              value={broker}
              onChange={(e) => setBroker(e.target.value)}
              placeholder="Motilal Oswal"
              maxLength={60}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Rating
            </label>
            <select
              value={rating}
              onChange={(e) => setRating(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            >
              <option value="">Auto-detect</option>
              <option value="BUY">BUY</option>
              <option value="HOLD">HOLD</option>
              <option value="SELL">SELL</option>
              <option value="NEUTRAL">NEUTRAL</option>
            </select>
          </div>

          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              12M Target (₹)
            </label>
            <input
              type="number"
              step="0.05"
              min="2"
              value={targetPrice12m}
              onChange={(e) => setTargetPrice12m(e.target.value)}
              placeholder="4850"
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-mono text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Report Date
            </label>
            <input
              type="date"
              value={reportDate}
              onChange={(e) => setReportDate(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              As-Of Date
            </label>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => {
                setAsOfTouched(true);
                setAsOfDate(e.target.value);
              }}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between text-[10px] text-slate-500">
            <label className="font-semibold uppercase tracking-wide">
              Pasted Broker Report Text (Read-Only)
            </label>
            <span className={charCount > MAX_REPORT_CHARS ? 'font-semibold text-rose-600' : ''}>
              {charCount.toLocaleString('en-IN')} / {MAX_REPORT_CHARS.toLocaleString('en-IN')}
            </span>
          </div>
          <textarea
            value={reportText}
            onChange={(e) => setReportText(e.target.value)}
            rows={3}
            maxLength={MAX_REPORT_CHARS + 500}
            placeholder="Paste broker commentary, margin thesis, guidance, and risk notes here..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={includeTelegramPreview}
              onChange={(e) => setIncludeTelegramPreview(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Include copyable Telegram preview (&lt;= 4,000 chars)</span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{submitting ? 'Analyzing...' : 'Analyze (Read-Only)'}</span>
          </button>
        </div>
      </form>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Structured Result */}
      {result && (
        <div className="space-y-3 border-t border-slate-200 pt-3">
          {/* Badges */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {result.symbol && (
              <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono font-bold text-slate-900">
                {result.symbol}
              </span>
            )}
            {result.symbolBadge && (
              <span
                className={`rounded border px-2 py-0.5 font-semibold ${
                  result.symbolBadge === '[F&O]'
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : result.symbolBadge === '[N500-CASH]'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {result.symbolBadge}
              </span>
            )}
            <span
              className={`rounded border px-2 py-0.5 font-semibold ${
                result.pitStatus === 'PIT_VALID'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : result.pitStatus === 'PIT_FUTURE_OR_UNVERIFIED'
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {result.pitStatus}
            </span>
            <span className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-800">
              {result.horizon} · verified: false
            </span>
            <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-900">
              {result.shadowGuard.observationStatus} (Cap &lt;= {result.shadowGuard.capPct}%)
            </span>
            {result.catalystSidecar && (
              <span
                title={`Read-only catalyst-bridge-3.1 (${result.catalystSidecar.freshness}): ${result.catalystSidecar.headline}`}
                className={`rounded border px-2 py-0.5 font-mono font-semibold whitespace-nowrap ${
                  result.catalystSidecar.isBearishWarning
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : result.catalystSidecar.sentiment === 'BULLISH'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                {result.catalystSidecar.badge} · {result.catalystSidecar.freshness}
              </span>
            )}
          </div>

          {/* PIT Alert Banners */}
          {result.pitStatus === 'PIT_FUTURE_OR_UNVERIFIED' && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>
                <strong>PIT_FUTURE_OR_UNVERIFIED:</strong> Report date ({result.brokerMeta.reportDate}) is ahead of As-Of Date ({result.brokerMeta.asOfDate}) — excluded from historical/EOD decision rules.
              </span>
            </div>
          )}
          {result.pitStatus === 'DATE_UNAVAILABLE' && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                <strong>DATE_UNAVAILABLE:</strong> No valid report date was found — treated as strictly PIT-unverified.
              </span>
            </div>
          )}

          {/* Hinglish Summary */}
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div>
              <span className="font-semibold text-slate-900">Key Thesis (Hinglish): </span>
              <span className="text-slate-700">{result.hinglishSummary.keyThesis}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-900">Valuation &amp; Horizon Note: </span>
              <span className="text-slate-700">{result.hinglishSummary.valuationAndHorizonNote}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-900">Swing Fit: </span>
              <span className="text-slate-700">{result.hinglishSummary.swingFit}</span>
            </div>
            <div>
              <div className="mb-1 font-semibold text-rose-900">Red Flags / Monitorables:</div>
              {result.hinglishSummary.redFlags.length > 0 ? (
                <ul className="list-disc space-y-0.5 pl-4 text-rose-800">
                  {result.hinglishSummary.redFlags.map((flag, idx) => (
                    <li key={idx}>{flag}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-slate-600">Koi major structural red flag detect nahi hua.</div>
              )}
            </div>
          </div>

          {/* Horizon Separation Split */}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-xs">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-bold text-indigo-950">12M Broker Shadow</span>
                <span className="text-[10px] font-semibold text-indigo-700">verified: false</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-700">
                <div>
                  <span className="text-slate-500">Broker: </span>
                  <strong className="text-slate-900">{result.brokerMeta.broker}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Rating: </span>
                  <strong className="text-slate-900">{result.brokerMeta.rating}</strong>
                </div>
                <div>
                  <span className="text-slate-500">12M Target: </span>
                  <strong className="font-mono text-slate-900">
                    {fmtInr(result.brokerMeta.targetPrice12m)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Report Date: </span>
                  <strong className="font-mono text-slate-900">
                    {result.brokerMeta.reportDate ?? 'DATE_UNAVAILABLE'}
                  </strong>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                  <ArrowRightLeft className="h-3.5 w-3.5 text-slate-600" />
                  <span>T+1..T+21 Swing Reference</span>
                </span>
                <span className="text-[10px] font-semibold text-emerald-700">
                  overwroteSwingLevels: false
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-700">
                <div>
                  <span className="text-slate-500">Entry Zone: </span>
                  <strong className="font-mono text-slate-900">
                    {result.swingHorizon.referencePlan.entryLow !== null
                      ? `${fmtInr(result.swingHorizon.referencePlan.entryLow)}–${fmtInr(result.swingHorizon.referencePlan.entryHigh)}`
                      : 'N/A'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">SL Floor: </span>
                  <strong className="font-mono text-slate-900">
                    {fmtInr(result.swingHorizon.referencePlan.stopLoss)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">T1: </span>
                  <strong className="font-mono text-slate-900">
                    {fmtInr(result.swingHorizon.referencePlan.target1)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">T2: </span>
                  <strong className="font-mono text-slate-900">
                    {fmtInr(result.swingHorizon.referencePlan.target2)}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Copyable Read-Only Telegram Preview */}
          {result.telegramPreviewText && (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-900 p-3 text-slate-100">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-300">
                  Telegram Preview (Read-Only · {result.telegramPreviewText.length} chars)
                </span>
                <button
                  type="button"
                  onClick={handleCopyPreview}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-100 transition-colors hover:bg-slate-700"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy Preview</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-100">
                {result.telegramPreviewText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
