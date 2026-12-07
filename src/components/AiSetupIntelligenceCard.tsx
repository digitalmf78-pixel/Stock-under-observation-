import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
} from 'lucide-react';
import { authFetch, hasAdminToken } from '../utils/authClient';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { DECISION_BRIEF_LANG_STORAGE_KEY } from '../utils/buildStockDecisionBrief';
import {
  buildDeterministicSetupIntelligence,
  type SetupConvictionLevel,
  type SetupIntelligenceInput,
  type SetupIntelligenceLanguage,
  type SetupIntelligenceReport,
} from '../utils/setupIntelligence';

interface AiSetupIntelligenceCardProps {
  input: SetupIntelligenceInput;
}

const LANGUAGE_OPTIONS: Array<{ id: SetupIntelligenceLanguage; label: string }> = [
  { id: 'hinglish', label: 'Hinglish' },
  { id: 'hi', label: 'हिंदी' },
  { id: 'en', label: 'English' },
];

function readStoredLanguage(): SetupIntelligenceLanguage {
  if (typeof window === 'undefined') return 'hinglish';
  try {
    const raw = window.localStorage.getItem(DECISION_BRIEF_LANG_STORAGE_KEY);
    if (raw === 'hinglish' || raw === 'hi' || raw === 'en') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'hinglish';
}

function getConvictionBadgeStyle(level: SetupConvictionLevel): string {
  switch (level) {
    case 'HIGH':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'MODERATE':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'LOW':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'AVOID':
      return 'bg-rose-50 text-rose-800 border-rose-200';
  }
}

export const AiSetupIntelligenceCard: React.FC<AiSetupIntelligenceCardProps> = ({
  input,
}) => {
  const symbol = input.summary.symbol;
  const [language, setLanguage] = useState<SetupIntelligenceLanguage>(() =>
    readStoredLanguage()
  );
  const [report, setReport] = useState<SetupIntelligenceReport | null>(null);
  const [loading, setLoading] = useState(false);

  // Reset when opened stock changes so previous stock intelligence never bleeds through
  useEffect(() => {
    setReport(null);
    setLoading(false);
  }, [symbol]);

  const runAnalysis = useCallback(
    async (targetLang: SetupIntelligenceLanguage) => {
      setLoading(true);
      if (!hasAdminToken()) {
        const localFallback = buildDeterministicSetupIntelligence(
          input,
          targetLang,
          'Admin session not active — showing instant deterministic V8 cross-check instead of Gemini AI.'
        );
        setReport(localFallback);
        setLoading(false);
        return;
      }

      try {
        const res = await authFetch(
          `/api/stock/${encodeURIComponent(symbol)}/setup-intelligence`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: targetLang,
              livePrice: input.livePrice ?? null,
              catalystData: input.catalystData ?? null,
              stockNews: input.stockNews ?? null,
            }),
          }
        );

        const parsed = await parseJsonResponseSafe<
          SetupIntelligenceReport & { error?: string }
        >(res);

        if (!res.ok || !parsed || !parsed.standoutSummary) {
          const msg =
            (parsed && typeof parsed.error === 'string' && parsed.error) ||
            `Server returned HTTP ${res.status}; showing deterministic V8 audit.`;
          setReport(buildDeterministicSetupIntelligence(input, targetLang, msg));
          return;
        }

        setReport(parsed);
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Network unavailable; showing deterministic V8 audit.';
        setReport(buildDeterministicSetupIntelligence(input, targetLang, msg));
      } finally {
        setLoading(false);
      }
    },
    [input, symbol]
  );

  const handleLanguageChange = (nextLang: SetupIntelligenceLanguage) => {
    setLanguage(nextLang);
    try {
      window.localStorage.setItem(DECISION_BRIEF_LANG_STORAGE_KEY, nextLang);
    } catch {
      // ignore storage failure
    }
    if (report) {
      void runAnalysis(nextLang);
    }
  };

  const sectionLabels =
    language === 'hi'
      ? {
          standout: 'सेटअप की मजबूती और खासियत',
          traps: 'संभावित जाल व विरोधाभास (Hidden Traps)',
          plan: 'Target 1, Target 2 और होल्डिंग धैर्य योजना',
          button: report ? 'दोबारा विश्लेषण करें' : 'AI सेटअप जांच चलाएँ',
          localButton: 'त्वरित V8 ऑडिट',
        }
      : language === 'hinglish'
        ? {
            standout: 'Setup Kyon Stand Out Karta Hai',
            traps: 'Hidden Traps & Conflicts Cross-Check',
            plan: 'Target 1, Target 2 & Holding Patience Plan',
            button: report ? 'Refresh AI Brief' : 'Analyze Setup (AI)',
            localButton: 'Instant V8 Audit',
          }
        : {
            standout: 'Why Setup Stands Out',
            traps: 'Hidden Traps & Conflicts Cross-Check',
            plan: 'Target 1, Target 2 & Holding Patience Plan',
            button: report ? 'Refresh AI Brief' : 'Analyze Setup (AI)',
            localButton: 'Instant V8 Audit',
          };

  return (
    <section
      aria-label="AI Setup Intelligence Brief"
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-700 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              AI Setup Intelligence &amp; Conflict Cross-Check
            </h3>
            {report && (
              <span
                className={`px-2 py-0.5 text-[11px] font-medium border rounded ${getConvictionBadgeStyle(
                  report.convictionLevel
                )}`}
              >
                {report.priorityTag}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            On-demand cross-check of technicals, delivery, RVOL, fundamentals, 3M earnings/catalysts, and chase headroom using verified V8 data only.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Select AI setup intelligence language"
            className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5"
          >
            {LANGUAGE_OPTIONS.map((opt) => {
              const active = language === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleLanguageChange(opt.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-200/70'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setReport(buildDeterministicSetupIntelligence(input, language));
            }}
            disabled={loading}
            className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
          >
            {sectionLabels.localButton}
          </button>

          <button
            type="button"
            onClick={() => {
              void runAnalysis(language);
            }}
            disabled={loading}
            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Analyzing...' : sectionLabels.button}
          </button>
        </div>
      </div>

      {!report ? (
        <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs text-slate-600 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            Tap <strong>{sectionLabels.button}</strong> for Gemini conflict synthesis or{' '}
            <strong>{sectionLabels.localButton}</strong> for an instant rule-based cross-check of{' '}
            <span className="font-mono font-semibold text-slate-800">{symbol}</span>.
          </span>
          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
            Zero fabrication · Verified V8 facts
          </span>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Provenance & Targets / Holding Window Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 font-medium border rounded ${
                  report.sourceMode === 'GEMINI_AI'
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : 'bg-slate-100 text-slate-700 border-slate-300'
                }`}
              >
                {report.sourceMode === 'GEMINI_AI'
                  ? `Gemini AI · ${report.model ?? 'gemini-4-hydrogen'}`
                  : 'Deterministic V8 Audit (Fallback)'}
              </span>
              {report.fallbackReason && (
                <span className="text-slate-500">{report.fallbackReason}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-700">
              <span className="inline-flex items-center gap-1">
                <Target className="w-3 h-3 text-emerald-700" />
                T1:{' '}
                <strong className="text-slate-900">
                  {report.target1Price !== null
                    ? `₹${report.target1Price.toFixed(2)} (1:${report.target1RewardRisk ?? '—'})`
                    : 'N/A'}
                </strong>
              </span>
              <span>
                T2:{' '}
                <strong className="text-slate-900">
                  {report.target2Price !== null
                    ? `₹${report.target2Price.toFixed(2)} (1:${report.target2RewardRisk ?? '—'})`
                    : 'N/A'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-slate-500" />
                Hold: <strong className="text-slate-900">{report.holdingWindowLabel}</strong>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <div className="bg-emerald-50/40 border border-emerald-200/80 rounded-md p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900 mb-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>{sectionLabels.standout}</span>
              </div>
              <p className="text-[13px] leading-relaxed text-slate-800">
                {report.standoutSummary}
              </p>
            </div>

            <div className="bg-amber-50/40 border border-amber-200/80 rounded-md p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 mb-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>{sectionLabels.traps}</span>
              </div>
              <ul className="space-y-1.5 text-[13px] leading-relaxed text-slate-800">
                {report.conflictsAndTraps.map((trap, idx) => (
                  <li key={`${symbol}-trap-${idx}`} className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 mt-1 shrink-0" />
                    <span>{trap}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5">
            <div className="text-xs font-semibold text-slate-900 mb-1">
              {sectionLabels.plan}
            </div>
            <p className="text-[13px] leading-relaxed text-slate-800">
              {report.executionPlan}
            </p>
          </div>
        </div>
      )}
    </section>
  );
};
