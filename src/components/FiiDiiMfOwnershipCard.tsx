import React, { useMemo } from 'react';
import {
  Building2,
  HelpCircle,
  Info,
  Minus,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { type DecisionBriefLanguage } from '../utils/buildStockDecisionBrief';
import { useAppLanguage } from '../utils/appLanguage';
import {
  analyzeFiiDiiMfOwnership,
  type FiiDiiMfOwnershipAnalysisResult,
} from '../utils/fiiDiiOwnershipAnalysis';

interface FiiDiiMfOwnershipCardProps {
  symbol: string;
  fundamentals?: any;
  phase5Accumulation?: any;
  catalystData?: any;
  deliveryCategory?: string | null;
  swingTier?: string | null;
  className?: string;
}

const LANGUAGE_OPTIONS: Array<{ id: DecisionBriefLanguage; label: string }> = [
  { id: 'hinglish', label: 'Hinglish' },
  { id: 'hi', label: 'हिंदी' },
  { id: 'en', label: 'English' },
];

export const FiiDiiMfOwnershipCard: React.FC<FiiDiiMfOwnershipCardProps> = ({
  symbol,
  fundamentals,
  phase5Accumulation,
  catalystData,
  deliveryCategory = null,
  swingTier = null,
  className = '',
}) => {
  const [language, setLanguage] = useAppLanguage();

  const handleSelectLanguage = (nextLang: DecisionBriefLanguage) => {
    setLanguage(nextLang);
  };

  const analysis: FiiDiiMfOwnershipAnalysisResult = useMemo(
    () =>
      analyzeFiiDiiMfOwnership({
        fundamentals,
        phase5Accumulation,
        catalystData,
        deliveryCategory,
        swingTier,
        language,
      }),
    [fundamentals, phase5Accumulation, catalystData, deliveryCategory, swingTier, language]
  );

  const cleanSymbol = symbol.trim().toUpperCase();

  const labels = useMemo(() => {
    switch (language) {
      case 'hi':
        return {
          cardTitle: `${cleanSymbol} FII / DII / MF शेयरहोल्डिंग और हालिया गतिविधि जांच`,
          fiiTitle: 'FII / FPI होल्डिंग',
          diiTitle: 'DII होल्डिंग',
          mfTitle: 'म्यूचुअल फंड (MF)',
          mfSubsetTag: 'DII का हिस्सा (डबल-काउंट नहीं)',
          recentTradesTitle: 'संस्थागत ट्रेडिंग सत्यापन',
          noTradesBadge: 'No recent verified FII/DII trade in cache',
          hasTradesBadge: `${analysis.recentDealsCount} सत्यापित सौदे कैश में`,
          disclosedDealsTitle: 'हालिया 30D कैश बल्क / ब्लॉक सौदे',
          tableDate: 'तारीख',
          tableClient: 'प्रतिभागी / फंड',
          tableType: 'प्रकार',
          tableAction: 'कार्रवाई',
          tableValue: 'मूल्य',
        };
      case 'en':
        return {
          cardTitle: `${cleanSymbol} FII / DII / MF Ownership & Recent Activity Check`,
          fiiTitle: 'FII / FPI Holding',
          diiTitle: 'DII Holding',
          mfTitle: 'Mutual Fund (MF)',
          mfSubsetTag: 'Subset of DII (Never Double-Counted)',
          recentTradesTitle: 'Recent Institutional Trading Verification',
          noTradesBadge: 'No recent verified FII/DII trade in cache',
          hasTradesBadge: `${analysis.recentDealsCount} Verified Deal(s) in Cache`,
          disclosedDealsTitle: 'Disclosed 30D Cached Bulk / Block Deals',
          tableDate: 'Date',
          tableClient: 'Disclosed Participant / Fund',
          tableType: 'Type',
          tableAction: 'Action',
          tableValue: 'Value',
        };
      default:
        return {
          cardTitle: `${cleanSymbol} FII / DII / MF Ownership & Institutional Activity Check`,
          fiiTitle: 'FII / FPI Holding',
          diiTitle: 'DII Holding',
          mfTitle: 'Mutual Fund (MF)',
          mfSubsetTag: 'DII ka subset (Alag se add nahi hota)',
          recentTradesTitle: 'Recent Institutional Trading Verification',
          noTradesBadge: 'No recent verified FII/DII trade in cache',
          hasTradesBadge: `${analysis.recentDealsCount} Verified Deal(s) Cache me`,
          disclosedDealsTitle: 'Disclosed 30D Cached Bulk / Block Deals',
          tableDate: 'Date',
          tableClient: 'Disclosed Participant / Fund',
          tableType: 'Type',
          tableAction: 'Action',
          tableValue: 'Value',
        };
    }
  }, [cleanSymbol, language, analysis.recentDealsCount]);

  return (
    <section
      aria-label="FII DII MF Ownership and Recent Activity Check"
      className={`bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4 ${className}`}
    >
      {/* Top Header Row with Segmented Language Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <Building2 className="w-4 h-4 text-blue-700 shrink-0" />
          <h3 className="text-sm font-semibold text-slate-900">{labels.cardTitle}</h3>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Institutional + Delivery Synergy Badge */}
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded border ${
              analysis.synergyStatus === 'INSTITUTIONAL_DELIVERY_MATCH'
                ? 'bg-emerald-600 text-white border-emerald-700'
                : analysis.synergyStatus === 'INSTITUTIONAL_ONLY' || analysis.synergyStatus === 'DELIVERY_ONLY'
                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            {analysis.synergyStatus === 'INSTITUTIONAL_DELIVERY_MATCH' ? (
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <TrendingUp className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{analysis.synergyLabel}</span>
          </span>

          {/* Status Badge */}
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded border ${
              analysis.hasRecentTrade
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            {analysis.hasRecentTrade ? (
              <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-700" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-slate-500" />
            )}
            <span>{analysis.hasRecentTrade ? labels.hasTradesBadge : labels.noTradesBadge}</span>
          </span>

          {/* Language Switcher */}
          <div
            role="group"
            aria-label="Ownership check language switcher"
            className="inline-flex rounded border border-slate-200 bg-slate-50 p-0.5 text-[11px]"
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectLanguage(opt.id)}
                className={`px-2 py-0.5 rounded font-medium transition-colors ${
                  language === opt.id
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 3-Column Ownership Breakdown Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {/* FII / FPI */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">{labels.fiiTitle}</span>
            <span className="font-mono text-[10px] text-slate-400">
              {analysis.fii.periodLabel || 'Period N/A'}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-lg font-bold text-slate-900">
              {analysis.fii.formattedCurrent}
            </span>
            {analysis.fii.qoqChangePct !== null ? (
              <span
                className={`inline-flex items-center gap-0.5 text-xs font-mono font-semibold ${
                  analysis.fii.qoqChangePct > 0
                    ? 'text-emerald-700'
                    : analysis.fii.qoqChangePct < 0
                      ? 'text-rose-700'
                      : 'text-slate-600'
                }`}
              >
                {analysis.fii.qoqChangePct > 0 ? (
                  <TrendingUp className="w-3 h-3" />
                ) : analysis.fii.qoqChangePct < 0 ? (
                  <TrendingDown className="w-3 h-3" />
                ) : (
                  <Minus className="w-3 h-3" />
                )}
                {analysis.fii.formattedQoq}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400 font-mono">QoQ N/A</span>
            )}
          </div>
        </div>

        {/* DII */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">{labels.diiTitle}</span>
            <span className="font-mono text-[10px] text-slate-400">
              {analysis.dii.periodLabel || 'Period N/A'}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-lg font-bold text-slate-900">
              {analysis.dii.formattedCurrent}
            </span>
            {analysis.dii.qoqChangePct !== null ? (
              <span
                className={`inline-flex items-center gap-0.5 text-xs font-mono font-semibold ${
                  analysis.dii.qoqChangePct > 0
                    ? 'text-emerald-700'
                    : analysis.dii.qoqChangePct < 0
                      ? 'text-rose-700'
                      : 'text-slate-600'
                }`}
              >
                {analysis.dii.qoqChangePct > 0 ? (
                  <TrendingUp className="w-3 h-3" />
                ) : analysis.dii.qoqChangePct < 0 ? (
                  <TrendingDown className="w-3 h-3" />
                ) : (
                  <Minus className="w-3 h-3" />
                )}
                {analysis.dii.formattedQoq}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400 font-mono">QoQ N/A</span>
            )}
          </div>
        </div>

        {/* Mutual Fund (MF) */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">{labels.mfTitle}</span>
            <span
              className="text-[10px] font-medium text-blue-700 bg-blue-50 px-1 py-0.5 rounded border border-blue-200"
              title="Mutual Fund holding is a subset of DII disclosures, never added separately to avoid double-counting"
            >
              {labels.mfSubsetTag}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-lg font-bold text-slate-900">
              {analysis.mf.formattedCurrent}
            </span>
            {analysis.mf.qoqChangePct !== null ? (
              <span
                className={`inline-flex items-center gap-0.5 text-xs font-mono font-semibold ${
                  analysis.mf.qoqChangePct > 0
                    ? 'text-emerald-700'
                    : analysis.mf.qoqChangePct < 0
                      ? 'text-rose-700'
                      : 'text-slate-600'
                }`}
              >
                {analysis.mf.qoqChangePct > 0 ? (
                  <TrendingUp className="w-3 h-3" />
                ) : analysis.mf.qoqChangePct < 0 ? (
                  <TrendingDown className="w-3 h-3" />
                ) : (
                  <Minus className="w-3 h-3" />
                )}
                {analysis.mf.formattedQoq}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400 font-mono">QoQ N/A</span>
            )}
          </div>
        </div>
      </div>

      {/* 4-Quarter FII / DII / MF Trend Strip */}
      {analysis.recentQuarters.length >= 2 && (
        <div className="border border-slate-200 rounded-md overflow-hidden">
          <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-700">
            <span>Quarterly Institutional Flow Trajectory ({analysis.recentQuarters.length}Q)</span>
            <span className="font-mono text-[10px] text-slate-500">Oldest → Latest</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="bg-white border-b border-slate-100 text-slate-500 font-sans">
                  <th className="py-1.5 px-3">Quarter</th>
                  {analysis.recentQuarters.map((q) => (
                    <th key={q.period} className="py-1.5 px-3 text-right">{q.period}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-1.5 px-3 font-sans font-semibold text-slate-700">FII / FPI %</td>
                  {analysis.recentQuarters.map((q) => (
                    <td key={`fii-${q.period}`} className="py-1.5 px-3 text-right text-slate-900">
                      {q.fiiPct !== null ? `${q.fiiPct.toFixed(2)}%` : '—'}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-sans font-semibold text-slate-700">DII %</td>
                  {analysis.recentQuarters.map((q) => (
                    <td key={`dii-${q.period}`} className="py-1.5 px-3 text-right text-slate-900">
                      {q.diiPct !== null ? `${q.diiPct.toFixed(2)}%` : '—'}
                    </td>
                  ))}
                </tr>
                {analysis.recentQuarters.some((q) => q.mfPct !== null) && (
                  <tr>
                    <td className="py-1.5 px-3 font-sans font-semibold text-slate-700">Mutual Fund %</td>
                    {analysis.recentQuarters.map((q) => (
                      <td key={`mf-${q.period}`} className="py-1.5 px-3 text-right text-slate-600">
                        {q.mfPct !== null ? `${q.mfPct.toFixed(2)}%` : '—'}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* DII & MF Relationship Clarity Callout */}
      <div className="flex items-center gap-2 px-3 py-2 bg-blue-50/60 border border-blue-100 rounded text-xs text-blue-900">
        <Info className="w-4 h-4 text-blue-700 shrink-0" />
        <span className="text-[11px] sm:text-xs leading-relaxed">{analysis.mfSubsetNote}</span>
      </div>

      {/* Recent Institutional Trading Verification Section */}
      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5 text-xs">
        <div className="flex items-center justify-between font-semibold text-slate-900">
          <div className="flex items-center gap-1.5">
            <span>{labels.recentTradesTitle}</span>
          </div>
          {analysis.hasRecentTrade && (
            <span className="font-mono text-[11px] text-slate-600">
              Net: ₹{analysis.recentDealsNetValueCr.toFixed(2)} Cr
            </span>
          )}
        </div>

        <p className="text-slate-800 leading-snug">{analysis.recentActivitySummary}</p>

        {/* If verified deals exist, display transparent counterparty list */}
        {analysis.verifiedDeals.length > 0 && (
          <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
            <h4 className="text-[11px] font-semibold text-slate-700">
              {labels.disclosedDealsTitle} ({analysis.verifiedDeals.length}):
            </h4>
            <div className="max-h-48 overflow-y-auto border border-slate-200 rounded bg-white">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 border-b border-slate-200 font-medium">
                    <th className="py-1 px-2.5">{labels.tableDate}</th>
                    <th className="py-1 px-2.5">{labels.tableClient}</th>
                    <th className="py-1 px-2.5">{labels.tableType}</th>
                    <th className="py-1 px-2.5">{labels.tableAction}</th>
                    <th className="py-1 px-2.5 text-right">{labels.tableValue}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {analysis.verifiedDeals.map((deal, idx) => (
                    <tr key={`${deal.date}_${deal.clientName}_${idx}`} className="hover:bg-slate-50">
                      <td className="py-1 px-2.5 text-slate-600 whitespace-nowrap">{deal.date}</td>
                      <td className="py-1 px-2.5 text-slate-900 font-sans font-medium truncate max-w-xs">
                        {deal.clientName}
                      </td>
                      <td className="py-1 px-2.5 text-slate-600">{deal.dealType}</td>
                      <td className="py-1 px-2.5">
                        <span
                          className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                            deal.buySell === 'BUY'
                              ? 'bg-emerald-100 text-emerald-800'
                              : deal.buySell === 'SELL'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {deal.buySell}
                        </span>
                      </td>
                      <td className="py-1 px-2.5 text-right text-slate-900 font-semibold whitespace-nowrap">
                        ₹{deal.valueCr.toFixed(2)} Cr
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-slate-200/60 flex items-start gap-1.5 text-[11px] text-slate-500">
          <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
          <span>{analysis.institutionalLimitationNote}</span>
        </div>
      </div>
    </section>
  );
};
