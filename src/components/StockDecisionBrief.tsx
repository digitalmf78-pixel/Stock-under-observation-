import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import {
  buildStockDecisionBrief,
  DECISION_BRIEF_LANG_STORAGE_KEY,
  type BuildStockDecisionBriefInput,
  type DecisionBriefLanguage,
} from '../utils/buildStockDecisionBrief';

interface StockDecisionBriefProps {
  input: BuildStockDecisionBriefInput;
  className?: string;
}

const LANGUAGE_OPTIONS: Array<{ id: DecisionBriefLanguage; label: string }> = [
  { id: 'hinglish', label: 'Hinglish' },
  { id: 'hi', label: 'हिंदी' },
  { id: 'en', label: 'English' },
];

function readSavedLanguage(): DecisionBriefLanguage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DECISION_BRIEF_LANG_STORAGE_KEY);
      if (saved === 'hinglish' || saved === 'hi' || saved === 'en') {
        return saved;
      }
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'hinglish';
}

export const StockDecisionBrief: React.FC<StockDecisionBriefProps> = ({
  input,
  className = '',
}) => {
  const [language, setLanguage] = useState<DecisionBriefLanguage>(() => readSavedLanguage());

  const handleSelectLanguage = (nextLang: DecisionBriefLanguage) => {
    setLanguage(nextLang);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DECISION_BRIEF_LANG_STORAGE_KEY, nextLang);
      }
    } catch {
      // ignore storage errors
    }
  };

  const brief = useMemo(
    () => buildStockDecisionBrief(input, language),
    [
      input.summary,
      input.fundamentals,
      input.catalystData,
      input.stockNews,
      input.signals,
      input.livePrice,
      language,
    ]
  );

  const tp = brief.tradePlanSummary;

  const verdictColorClass =
    brief.verdictBadge === 'FAVORABLE_NO_CHASE'
      ? 'text-emerald-700'
      : brief.verdictBadge === 'HIGH_RISK_AVOID'
        ? 'text-rose-700'
        : 'text-amber-700';

  return (
    <section
      aria-label="Plain-Language Stock Decision Brief"
      className={`bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4 ${className}`}
    >
      {/* Header Row: Title + Unboxed Verdict + Segmented Language Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
              {brief.symbol} Decision Brief
            </h3>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${verdictColorClass}`}>
              {brief.verdictBadge === 'FAVORABLE_NO_CHASE' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : brief.verdictBadge === 'HIGH_RISK_AVOID' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Clock className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{brief.verdictLabel}</span>
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5 truncate">
            {brief.companyName}
          </p>
        </div>

        {/* 1-Tap Language Switcher (Hinglish default | हिंदी | English) */}
        <div
          role="group"
          aria-label="Brief Language"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto shrink-0"
        >
          {LANGUAGE_OPTIONS.map((opt) => {
            const active = language === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectLanguage(opt.id)}
                aria-pressed={active}
                className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Two Plain-Language Paragraphs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 lg:gap-6">
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold text-emerald-800 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            <span>{brief.whyTakeTitle}</span>
          </h4>
          <p className="text-sm leading-relaxed text-slate-700">
            {brief.whyTakeParagraph}
          </p>
        </div>

        <div className="space-y-1.5 lg:pl-6 lg:border-l lg:border-slate-100">
          <h4 className="text-xs font-semibold text-rose-800 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-700 shrink-0" />
            <span>{brief.whyAvoidTitle}</span>
          </h4>
          <p className="text-sm leading-relaxed text-slate-700">
            {brief.whyAvoidParagraph}
          </p>
        </div>
      </div>

      {/* Tabular Execution Levels Strip */}
      <div className="pt-3.5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
        <div>
          <div className="text-[11px] text-slate-500">Reference Price</div>
          <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
            ₹{tp.closePrice.toFixed(2)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">EMA21 Distance</div>
          <div
            className={`font-mono tabular-nums font-semibold mt-0.5 ${
              tp.isDoNotChase
                ? 'text-rose-700'
                : (tp.distFromEma21Pct ?? 0) >= 0
                  ? 'text-emerald-700'
                  : 'text-slate-700'
            }`}
          >
            {tp.distFromEma21Pct !== null
              ? `${tp.distFromEma21Pct >= 0 ? '+' : ''}${tp.distFromEma21Pct.toFixed(2)}%`
              : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Buy Zone</div>
          <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
            {tp.buyZoneLow !== null && tp.buyZoneHigh !== null
              ? `₹${tp.buyZoneLow.toFixed(0)}–₹${tp.buyZoneHigh.toFixed(0)}`
              : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Max Chase Cap</div>
          <div
            className={`font-mono tabular-nums font-semibold mt-0.5 ${
              tp.isDoNotChase ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {tp.maxChaseCap !== null ? `₹${tp.maxChaseCap.toFixed(2)}` : 'N/A'}
            {tp.isDoNotChase ? ' · DO NOT CHASE' : ''}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Stop-Loss</div>
          <div className="font-mono tabular-nums font-semibold text-rose-700 mt-0.5">
            {tp.stopLoss !== null ? `₹${tp.stopLoss.toFixed(2)}` : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Target 1</div>
          <div className="font-mono tabular-nums font-semibold text-emerald-700 mt-0.5">
            {tp.target1Price !== null
              ? `₹${tp.target1Price.toFixed(2)}${tp.target1RewardRisk !== null ? ` (${tp.target1RewardRisk}R)` : ''}`
              : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Target 2</div>
          <div className="font-mono tabular-nums font-semibold text-emerald-800 mt-0.5">
            {tp.target2Price !== null
              ? `₹${tp.target2Price.toFixed(2)}${tp.target2RewardRisk !== null ? ` (${tp.target2RewardRisk}R)` : ''}`
              : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Est. Hold</div>
          <div
            title={tp.holdingWindow.basis}
            className="font-mono tabular-nums font-semibold text-slate-800 mt-0.5"
          >
            {tp.holdingWindow.label}
          </div>
        </div>
      </div>

      {/* Zero-Fabrication Grounding Note */}
      <div className="text-[11px] text-slate-500 pt-1">
        {brief.dataCompletenessNote}
      </div>
    </section>
  );
};
