import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  CheckCircle2,
  Edit3,
  FileText,
  Newspaper,
  Plus,
  Trash2,
} from 'lucide-react';
import type { StockCatalystProfile, StockLiveNewsResponse } from '../types/trading';
import type { StockActionPlan } from '../utils/stockActionPlan';
import {
  classifyCachedNewsAndCatalysts,
  deleteBrokerNoteForSymbol,
  evaluateBrokerNoteVsV8,
  loadBrokerNoteForSymbol,
  saveBrokerNoteForSymbol,
  type BrokerNoteStance,
  type BrokerResearchNote,
  type CachedCatalystBadgeKind,
} from '../utils/newsCatalystSentiment';

interface NewsCatalystAndBrokerBarProps {
  symbol: string;
  stockNews: StockLiveNewsResponse | null;
  stockNewsLoading?: boolean;
  catalystData: StockCatalystProfile | null;
  catalystLoading?: boolean;
  actionPlan: StockActionPlan | null;
}

function getSentimentBadgeClass(kind: CachedCatalystBadgeKind): string {
  switch (kind) {
    case 'BULLISH_CATALYST':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'BEARISH_CAUTION':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'NEUTRAL_FILING':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'NO_RECENT_CATALYST':
      return 'bg-slate-50 text-slate-600 border-slate-200';
  }
}

function getStanceBadgeClass(stance: BrokerNoteStance): string {
  switch (stance) {
    case 'BULLISH':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'BEARISH':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'NEUTRAL':
      return 'bg-slate-100 text-slate-700 border-slate-300';
  }
}

export const NewsCatalystAndBrokerBar: React.FC<NewsCatalystAndBrokerBarProps> = ({
  symbol,
  stockNews,
  stockNewsLoading = false,
  catalystData,
  catalystLoading = false,
  actionPlan,
}) => {
  const cleanSymbol = symbol.trim().toUpperCase();

  const sentiment = useMemo(
    () => classifyCachedNewsAndCatalysts({ stockNews, catalystData }),
    [stockNews, catalystData]
  );

  const [savedNote, setSavedNote] = useState<BrokerResearchNote | null>(() =>
    loadBrokerNoteForSymbol(cleanSymbol)
  );
  const [editing, setEditing] = useState(false);
  const [brokerName, setBrokerName] = useState('');
  const [stance, setStance] = useState<BrokerNoteStance>('BULLISH');
  const [targetInput, setTargetInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const loaded = loadBrokerNoteForSymbol(cleanSymbol);
    setSavedNote(loaded);
    setEditing(false);
    setFormError(null);
    if (loaded) {
      setBrokerName(loaded.brokerName);
      setStance(loaded.stance);
      setTargetInput(loaded.targetPrice !== null ? String(loaded.targetPrice) : '');
      setReasonInput(loaded.reason);
    } else {
      setBrokerName('');
      setStance('BULLISH');
      setTargetInput('');
      setReasonInput('');
    }
  }, [cleanSymbol]);

  const comparison = useMemo(
    () => (savedNote ? evaluateBrokerNoteVsV8(savedNote, actionPlan) : null),
    [savedNote, actionPlan]
  );

  const handleOpenEditor = () => {
    if (savedNote) {
      setBrokerName(savedNote.brokerName);
      setStance(savedNote.stance);
      setTargetInput(savedNote.targetPrice !== null ? String(savedNote.targetPrice) : '');
      setReasonInput(savedNote.reason);
    } else {
      setBrokerName('');
      setStance('BULLISH');
      setTargetInput('');
      setReasonInput('');
    }
    setFormError(null);
    setEditing(true);
  };

  const handleSaveNote = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTarget = targetInput.trim();
    let parsedTarget: number | null = null;
    if (trimmedTarget) {
      const numeric = Number(trimmedTarget);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setFormError('Enter a valid positive target price or leave blank.');
        return;
      }
      parsedTarget = numeric;
    }

    if (!brokerName.trim() && !reasonInput.trim() && parsedTarget === null) {
      setFormError('Enter at least a broker/source name, target price, or 1-line note.');
      return;
    }

    const saved = saveBrokerNoteForSymbol({
      symbol: cleanSymbol,
      brokerName,
      stance,
      targetPrice: parsedTarget,
      reason: reasonInput,
    });
    setSavedNote(saved);
    setEditing(false);
    setFormError(null);
  };

  const handleDeleteNote = () => {
    deleteBrokerNoteForSymbol(cleanSymbol);
    setSavedNote(null);
    setEditing(false);
    setBrokerName('');
    setStance('BULLISH');
    setTargetInput('');
    setReasonInput('');
    setFormError(null);
  };

  const isLoadingFeeds = (stockNewsLoading || catalystLoading) && sentiment.evidenceCount === 0;

  return (
    <section
      aria-label="Cached News Sentiment and Saved Research Note"
      className="grid grid-cols-1 lg:grid-cols-2 gap-3.5"
    >
      {/* Left: Automatic Cached News & Catalyst Sentiment Badge */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900">
            <Newspaper className="w-4 h-4 text-slate-600 shrink-0" />
            <span>Cached News &amp; Catalyst Sentiment</span>
            <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded">
              [CACHED_STALE · 2026-12-23 14:28 UTC]
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded ${getSentimentBadgeClass(
              sentiment.badgeKind
            )}`}
          >
            {sentiment.badgeKind === 'BULLISH_CATALYST' && (
              <CheckCircle2 className="w-3 h-3 shrink-0" />
            )}
            {sentiment.badgeKind === 'BEARISH_CAUTION' && (
              <AlertTriangle className="w-3 h-3 shrink-0" />
            )}
            {sentiment.badgeKind === 'NEUTRAL_FILING' && (
              <FileText className="w-3 h-3 shrink-0" />
            )}
            {isLoadingFeeds ? 'Checking Cached Filings...' : sentiment.badgeLabel}
          </span>
        </div>

        <p className="text-[13px] leading-snug text-slate-800">
          {isLoadingFeeds
            ? `Checking verified cached news & BSE announcements for ${cleanSymbol}...`
            : sentiment.reasonLine}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
          <span>
            {sentiment.sourceLabel
              ? sentiment.sourceLabel
              : 'Source: daily_stock_news & catalysts cache'}
          </span>
          {sentiment.evidenceCount > 0 && (
            <span className="font-mono tabular-nums text-slate-600">
              {sentiment.evidenceCount} item{sentiment.evidenceCount === 1 ? '' : 's'} · +
              {sentiment.positiveCount} / -{sentiment.negativeCount} / ~
              {sentiment.neutralCount}
            </span>
          )}
        </div>
      </div>

      {/* Right: Optional Saved Broker / Research Note per Stock */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <BookmarkCheck className="w-4 h-4 text-blue-700 shrink-0" />
            <span>Saved Broker / Research Note</span>
          </div>

          <div className="flex items-center gap-1.5">
            {savedNote && !editing && (
              <>
                <button
                  type="button"
                  onClick={handleOpenEditor}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors"
                >
                  <Edit3 className="w-3 h-3" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={handleDeleteNote}
                  aria-label="Clear saved broker note"
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 rounded transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              </>
            )}
            {!savedNote && !editing && (
              <button
                type="button"
                onClick={handleOpenEditor}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors"
              >
                <Plus className="w-3 h-3" />
                Add Note
              </button>
            )}
          </div>
        </div>

        {editing ? (
          <form onSubmit={handleSaveNote} className="space-y-2 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={brokerName}
                onChange={(e) => setBrokerName(e.target.value)}
                placeholder="Broker / Source (e.g. ICICI Sec)"
                maxLength={60}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <select
                value={stance}
                onChange={(e) => setStance(e.target.value as BrokerNoteStance)}
                aria-label="Broker stance"
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="BULLISH">Bullish</option>
                <option value="NEUTRAL">Neutral</option>
                <option value="BEARISH">Bearish</option>
              </select>
              <input
                type="number"
                step="0.05"
                min="0"
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder="Target ₹ (optional)"
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <input
              type="text"
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder="1-line takeaway pasted from report (e.g. Q2 orderbook upgrade)"
              maxLength={240}
              className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />

            {formError && <p className="text-[11px] text-rose-700">{formError}</p>}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setFormError(null);
                }}
                className="px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded"
              >
                Save Note
              </button>
            </div>
          </form>
        ) : savedNote && comparison ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-900">{savedNote.brokerName}</span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded ${getStanceBadgeClass(
                  savedNote.stance
                )}`}
              >
                {savedNote.stance}
              </span>
              {savedNote.targetPrice !== null && (
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  Target ₹{savedNote.targetPrice.toFixed(0)}
                  {comparison.upsidePct !== null
                    ? ` (${comparison.upsidePct >= 0 ? '+' : ''}${comparison.upsidePct.toFixed(1)}%)`
                    : ''}
                </span>
              )}
              <span
                className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded ${
                  comparison.alignment === 'ALIGNS_WITH_V8'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : comparison.alignment === 'CONFLICTS_WITH_V8'
                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {comparison.alignmentLabel}
              </span>
            </div>

            {savedNote.reason && (
              <p className="text-[13px] leading-snug text-slate-800">{savedNote.reason}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px] text-slate-600">
              <span>{comparison.summary}</span>
            </div>
          </>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs text-slate-500">
              Paste your own broker target &amp; 1-line takeaway for{' '}
              <span className="font-mono font-semibold text-slate-700">{cleanSymbol}</span> to check alignment with V8 levels (saved locally in browser).
            </p>
            {actionPlan && (
              <div className="pt-2 border-t border-slate-100 text-[11px] font-mono tabular-nums text-slate-600 flex flex-wrap items-center gap-3">
                <span>
                  V8 Buy Zone:{' '}
                  <strong className="text-emerald-800">
                    {actionPlan.buyZoneLow !== null && actionPlan.buyZoneHigh !== null
                      ? `₹${actionPlan.buyZoneLow.toFixed(0)}–₹${actionPlan.buyZoneHigh.toFixed(0)}`
                      : 'N/A'}
                  </strong>
                </span>
                <span>
                  Chase Cap:{' '}
                  <strong className="text-slate-900">
                    {actionPlan.maxChaseCap !== null
                      ? `₹${actionPlan.maxChaseCap.toFixed(0)}`
                      : 'N/A'}
                  </strong>
                </span>
                <span>
                  SL:{' '}
                  <strong className="text-rose-700">
                    {actionPlan.stopLoss !== null
                      ? `₹${actionPlan.stopLoss.toFixed(0)}`
                      : 'N/A'}
                  </strong>
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
