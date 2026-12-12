import type { DecisionBriefLanguage } from './buildStockDecisionBrief';

export interface OwnershipBreakdownItem {
  currentPct: number | null;
  previousPct: number | null;
  qoqChangePct: number | null;
  periodLabel: string | null;
  previousPeriodLabel: string | null;
  formattedCurrent: string;
  formattedQoq: string;
}

export interface VerifiedInstitutionalDeal {
  date: string;
  dealType: string;
  clientName: string;
  buySell: string;
  valueCr: number;
  tradePrice?: number;
}

export type InstitutionalDeliverySynergy =
  | 'INSTITUTIONAL_DELIVERY_MATCH'
  | 'INSTITUTIONAL_ONLY'
  | 'DELIVERY_ONLY'
  | 'NONE';

export interface ShareholdingQuarterRow {
  period: string;
  fiiPct: number | null;
  diiPct: number | null;
  mfPct: number | null;
}

export interface FiiDiiMfOwnershipAnalysisResult {
  fii: OwnershipBreakdownItem;
  dii: OwnershipBreakdownItem;
  mf: OwnershipBreakdownItem;
  mfIsDiiSubset: true;
  mfSubsetNote: string;
  recentActivitySummary: string;
  hasRecentTrade: boolean;
  hasQuarterlyStakeIncrease: boolean;
  deliveryAccumulationActive: boolean;
  synergyStatus: InstitutionalDeliverySynergy;
  synergyLabel: string;
  recentQuarters: ShareholdingQuarterRow[];
  recentDealsCount: number;
  recentDealsNetValueCr: number;
  verifiedDeals: VerifiedInstitutionalDeal[];
  institutionalLimitationNote: string;
  language: DecisionBriefLanguage;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

function parsePeriodSortKey(period: string): number {
  const clean = period.trim();
  const m1 = /^([A-Za-z]{3,4})[\s\-/']+(\d{2,4})$/.exec(clean);
  if (m1) {
    const mon = MONTH_INDEX[m1[1].toLowerCase()];
    const yrRaw = Number(m1[2]);
    const yr = yrRaw < 100 ? 2000 + yrRaw : yrRaw;
    if (mon !== undefined && Number.isFinite(yr)) return yr * 12 + mon;
  }
  const m2 = /^(\d{4})[\s\-/]Q([1-4])$/i.exec(clean);
  if (m2) {
    const yr = Number(m2[1]);
    const q = Number(m2[2]);
    return yr * 12 + (q * 3 - 1);
  }
  const m3 = /^(\d{4})-(\d{2})/.exec(clean);
  if (m3) {
    return Number(m3[1]) * 12 + (Number(m3[2]) - 1);
  }
  return 0;
}

function formatPct(val: number | null): string {
  return val !== null && Number.isFinite(val) ? `${Number(val.toFixed(2))}%` : 'N/A';
}

function formatQoq(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}% QoQ`;
}

export function analyzeFiiDiiMfOwnership(params: {
  fundamentals?: {
    fiiHoldingPct?: number | null;
    diiHoldingPct?: number | null;
    mfHoldingPct?: number | null;
    shareholdingQuarters?: Array<{
      period: string;
      fiiPct?: number | null;
      diiPct?: number | null;
      mfPct?: number | null;
    }>;
  } | null;
  phase5Accumulation?: {
    fiiHoldingPct?: number | null;
    diiHoldingPct?: number | null;
    fiiDiiQuarterSeries?: Array<{
      period: string;
      fiiPct?: number | null;
      diiPct?: number | null;
      mfPct?: number | null;
    }>;
    bulkBlock30D?: {
      totalDeals?: number;
      netValueCr?: number;
      deals?: Array<{
        date: string;
        dealType: string;
        clientName: string;
        buySell: string;
        valueCr: number;
        tradePrice?: number;
      }>;
    };
  } | null;
  catalystData?: {
    bulkBlock30D?: {
      totalDeals?: number;
      netValueCr?: number;
      deals?: Array<{
        date: string;
        dealType: string;
        clientName: string;
        buySell: string;
        valueCr: number;
        tradePrice?: number;
      }>;
    };
  } | null;
  deliveryCategory?: string | null;
  swingTier?: string | null;
  language?: DecisionBriefLanguage;
}): FiiDiiMfOwnershipAnalysisResult {
  const lang: DecisionBriefLanguage = params.language || 'hinglish';

  const quarters =
    params.phase5Accumulation?.fiiDiiQuarterSeries &&
    params.phase5Accumulation.fiiDiiQuarterSeries.length > 0
      ? params.phase5Accumulation.fiiDiiQuarterSeries
      : params.fundamentals?.shareholdingQuarters || [];

  const sortedQuarters = [...quarters]
    .filter((q) => Boolean(q && typeof q.period === 'string' && q.period.trim()))
    .sort((a, b) => parsePeriodSortKey(a.period) - parsePeriodSortKey(b.period));
  const latestQ = sortedQuarters.length > 0 ? sortedQuarters[sortedQuarters.length - 1] : null;
  const prevQ = sortedQuarters.length > 1 ? sortedQuarters[sortedQuarters.length - 2] : null;

  const fiiCurr =
    latestQ?.fiiPct ??
    params.fundamentals?.fiiHoldingPct ??
    params.phase5Accumulation?.fiiHoldingPct ??
    null;
  const fiiPrev = prevQ?.fiiPct ?? null;
  const fiiChange =
    fiiCurr !== null && fiiPrev !== null ? Number((fiiCurr - fiiPrev).toFixed(2)) : null;

  const diiCurr =
    latestQ?.diiPct ??
    params.fundamentals?.diiHoldingPct ??
    params.phase5Accumulation?.diiHoldingPct ??
    null;
  const diiPrev = prevQ?.diiPct ?? null;
  const diiChange =
    diiCurr !== null && diiPrev !== null ? Number((diiCurr - diiPrev).toFixed(2)) : null;

  const mfCurr = (latestQ as any)?.mfPct ?? params.fundamentals?.mfHoldingPct ?? null;
  const mfPrev = (prevQ as any)?.mfPct ?? null;
  const mfChange = mfCurr !== null && mfPrev !== null ? Number((mfCurr - mfPrev).toFixed(2)) : null;

  const dealsMap = new Map<string, VerifiedInstitutionalDeal>();
  const addDeals = (dealsList?: any[]) => {
    if (!Array.isArray(dealsList)) return;
    for (const d of dealsList) {
      if (!d || !d.clientName || !d.date) continue;
      const key = `${d.date}_${d.clientName}_${d.buySell}_${d.valueCr}`;
      if (!dealsMap.has(key)) {
        dealsMap.set(key, {
          date: d.date,
          dealType: d.dealType || 'BULK',
          clientName: d.clientName,
          buySell: d.buySell || 'UNVERIFIED',
          valueCr: typeof d.valueCr === 'number' ? d.valueCr : 0,
          tradePrice: typeof d.tradePrice === 'number' ? d.tradePrice : undefined,
        });
      }
    }
  };

  addDeals(params.phase5Accumulation?.bulkBlock30D?.deals);
  addDeals(params.catalystData?.bulkBlock30D?.deals);

  const bulkDeals = Array.from(dealsMap.values());
  const hasRecentTrade = bulkDeals.length > 0;
  const recentDealsCount = bulkDeals.length;
  const recentDealsNetValueCr =
    hasRecentTrade
      ? Number(
          bulkDeals
            .reduce((sum, d) => sum + (d.buySell === 'BUY' ? d.valueCr : -d.valueCr), 0)
            .toFixed(2)
        )
      : params.phase5Accumulation?.bulkBlock30D?.netValueCr ??
        params.catalystData?.bulkBlock30D?.netValueCr ??
        0;

  const hasQuarterlyStakeIncrease =
    (fiiChange !== null && fiiChange > 0) ||
    (diiChange !== null && diiChange > 0) ||
    (mfChange !== null && mfChange > 0);

  const institutionalAccumulationActive =
    hasQuarterlyStakeIncrease || (hasRecentTrade && recentDealsNetValueCr > 0);

  const deliveryAccumulationActive =
    params.deliveryCategory === 'A_AND_B' ||
    params.deliveryCategory === 'A_ONLY' ||
    params.deliveryCategory === 'B_ONLY' ||
    params.swingTier === 'TIER_1_READY' ||
    params.swingTier === 'TIER_2_ACCUMULATION';

  const synergyStatus: InstitutionalDeliverySynergy =
    institutionalAccumulationActive && deliveryAccumulationActive
      ? 'INSTITUTIONAL_DELIVERY_MATCH'
      : institutionalAccumulationActive
        ? 'INSTITUTIONAL_ONLY'
        : deliveryAccumulationActive
          ? 'DELIVERY_ONLY'
          : 'NONE';

  const synergyLabel =
    synergyStatus === 'INSTITUTIONAL_DELIVERY_MATCH'
      ? lang === 'hi'
        ? 'संस्थागत + डिलीवरी संचय मैच'
        : lang === 'en'
          ? 'Institutional + Delivery Synergy Match'
          : 'Institutional + Delivery Match (High Conviction)'
      : synergyStatus === 'INSTITUTIONAL_ONLY'
        ? lang === 'hi'
          ? 'केवल संस्थागत बढ़त (डिलीवरी प्रतीक्षित)'
          : lang === 'en'
            ? 'Institutional Buying Active (Delivery Pending)'
            : 'Institutional Flow Active (Delivery Wait)'
        : synergyStatus === 'DELIVERY_ONLY'
          ? lang === 'hi'
            ? 'डिलीवरी संचय सक्रिय (संस्थागत डेटा स्थिर/अनुपलब्ध)'
            : lang === 'en'
              ? 'Delivery Accumulation Active (FII/DII Flat/N/A)'
              : 'Delivery Accumulation Active (FII/DII Flat/N/A)'
          : lang === 'hi'
            ? 'कोई सक्रिय संस्थागत/डिलीवरी संचय नहीं'
            : lang === 'en'
              ? 'No Active Institutional / Delivery Match'
              : 'No Active Institutional / Delivery Match';

  const recentQuarters: ShareholdingQuarterRow[] = sortedQuarters.slice(-4).map((q) => ({
    period: q.period,
    fiiPct: typeof q.fiiPct === 'number' && Number.isFinite(q.fiiPct) ? Number(q.fiiPct.toFixed(2)) : null,
    diiPct: typeof q.diiPct === 'number' && Number.isFinite(q.diiPct) ? Number(q.diiPct.toFixed(2)) : null,
    mfPct: typeof (q as { mfPct?: number | null }).mfPct === 'number' && Number.isFinite((q as { mfPct?: number | null }).mfPct)
      ? Number(((q as { mfPct?: number | null }).mfPct as number).toFixed(2))
      : null,
  }));

  let recentActivitySummary: string;
  if (hasRecentTrade) {
    const buyDeals = bulkDeals.filter((d) => d.buySell === 'BUY');
    const sellDeals = bulkDeals.filter((d) => d.buySell === 'SELL');
    if (lang === 'hi') {
      recentActivitySummary = `${recentDealsCount} सत्यापित बल्क/ब्लॉक सौदा(े) कैश में उपलब्ध (शुद्ध ₹${recentDealsNetValueCr.toFixed(2)} करोड़ · ${buyDeals.length} खरीद, ${sellDeals.length} बिक्री)। संस्थागत पहचान केवल सार्वजनिक रूप से घोषित प्रतिभागियों पर आधारित है।`;
    } else if (lang === 'en') {
      recentActivitySummary = `${recentDealsCount} verified bulk/block deal(s) in 30D cache (Net ₹${recentDealsNetValueCr.toFixed(2)} Cr · ${buyDeals.length} Buy, ${sellDeals.length} Sell). Note: Institutional identity is based strictly on disclosed counterparties without inference.`;
    } else {
      recentActivitySummary = `${recentDealsCount} verified bulk/block deal(s) 30D cache me uplabdh (Net ₹${recentDealsNetValueCr.toFixed(2)} Cr · ${buyDeals.length} Buy, ${sellDeals.length} Sell). Institutional identity strictly disclosed counterparties par aadharit hai.`;
    }
  } else {
    // Exact canonical phrase required by prompt
    recentActivitySummary = 'No recent verified FII/DII trade in cache';
  }

  let mfSubsetNote: string;
  if (lang === 'hi') {
    mfSubsetNote =
      'म्यूचुअल फंड (MF) होल्डिंग DII प्रकटीकरण का ही एक विशिष्ट हिस्सा है। दोहराव से बचने के लिए इसे अलग से नहीं जोड़ा गया है।';
  } else if (lang === 'en') {
    mfSubsetNote =
      'Mutual Fund (MF) holding is a distinct subset of DII disclosures, never added on top to avoid double-counting.';
  } else {
    mfSubsetNote =
      'Mutual Fund (MF) holding DII ka hi hissa hai. Isko alag se add karke double-count nahi kiya jata.';
  }

  let institutionalLimitationNote: string;
  if (lang === 'hi') {
    institutionalLimitationNote =
      'संस्थागत डेटा केवल आधिकारिक फाइलिंग और एक्सचेंज बल्क/ब्लॉक कैश पर आधारित है। केवल वॉल्यूम या भाव बढ़ने से कभी संस्थागत खरीद का अनुमान नहीं लगाया जाता।';
  } else if (lang === 'en') {
    institutionalLimitationNote =
      'Institutional ownership relies strictly on official shareholding filings and cached bulk/block deals. Buying is never inferred from volume or price action alone (zero fabrication).';
  } else {
    institutionalLimitationNote =
      'Institutional ownership strictly official shareholding filings aur cached bulk/block deals par aadharit hai. Sirf volume ya price dekh kar buying guess nahi ki jaati (zero fabrication).';
  }

  return {
    fii: {
      currentPct: fiiCurr !== null ? Number(fiiCurr.toFixed(2)) : null,
      previousPct: fiiPrev !== null ? Number(fiiPrev.toFixed(2)) : null,
      qoqChangePct: fiiChange,
      periodLabel: latestQ?.period || null,
      previousPeriodLabel: prevQ?.period || null,
      formattedCurrent: formatPct(fiiCurr),
      formattedQoq: formatQoq(fiiChange),
    },
    dii: {
      currentPct: diiCurr !== null ? Number(diiCurr.toFixed(2)) : null,
      previousPct: diiPrev !== null ? Number(diiPrev.toFixed(2)) : null,
      qoqChangePct: diiChange,
      periodLabel: latestQ?.period || null,
      previousPeriodLabel: prevQ?.period || null,
      formattedCurrent: formatPct(diiCurr),
      formattedQoq: formatQoq(diiChange),
    },
    mf: {
      currentPct: mfCurr !== null ? Number(mfCurr.toFixed(2)) : null,
      previousPct: mfPrev !== null ? Number(mfPrev.toFixed(2)) : null,
      qoqChangePct: mfChange,
      periodLabel: latestQ?.period || null,
      previousPeriodLabel: prevQ?.period || null,
      formattedCurrent: formatPct(mfCurr),
      formattedQoq: formatQoq(mfChange),
    },
    mfIsDiiSubset: true,
    mfSubsetNote,
    recentActivitySummary,
    hasRecentTrade,
    hasQuarterlyStakeIncrease,
    deliveryAccumulationActive,
    synergyStatus,
    synergyLabel,
    recentQuarters,
    recentDealsCount,
    recentDealsNetValueCr,
    verifiedDeals: bulkDeals,
    institutionalLimitationNote,
    language: lang,
  };
}
