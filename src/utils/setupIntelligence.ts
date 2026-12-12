import type {
  FundamentalProfile,
  ScreenerRow,
  SignalLogEntry,
  StockCatalystProfile,
  StockLiveNewsResponse,
} from '../types/trading.ts';
import {
  formatDeliveryCategoryLabel,
  formatFundamentalCoverageLabel,
  formatQualityTierLabel,
  formatSwingTierLabel,
  formatUTurnStatusLabel,
} from './screenerDisplay.ts';
import {
  deriveStockActionPlan,
  type EstimatedHoldingWindow,
  type StockActionPlan,
} from './stockActionPlan.ts';

export type SetupIntelligenceLanguage = 'hinglish' | 'hi' | 'en';
export type SetupConvictionLevel = 'HIGH' | 'MODERATE' | 'LOW' | 'AVOID';
export type SetupIntelligenceSourceMode = 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';

export interface SetupIntelligenceInput {
  summary: ScreenerRow;
  fundamentals?: FundamentalProfile | null;
  catalystData?: StockCatalystProfile | null;
  stockNews?: StockLiveNewsResponse | null;
  signals?: SignalLogEntry[];
  livePrice?: number | null;
}

export interface SetupIntelligenceReport {
  symbol: string;
  companyName: string;
  language: SetupIntelligenceLanguage;
  sourceMode: SetupIntelligenceSourceMode;
  model: string | null;
  generatedAtUtc: string;
  convictionLevel: SetupConvictionLevel;
  priorityTag: string;
  standoutSummary: string;
  conflictsAndTraps: string[];
  executionPlan: string;
  target1Price: number | null;
  target1RewardRisk: number | null;
  target2Price: number | null;
  target2RewardRisk: number | null;
  holdingWindow: EstimatedHoldingWindow;
  holdingWindowLabel: string;
  actionPlan: StockActionPlan;
  fallbackReason?: string | null;
}

function fmtInr(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `₹${val.toFixed(2)}`;
}

function fmtPct(val: number | null | undefined, signed = false): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

export function getUpcomingEarningsDays(
  nextEarningsDate: string | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!nextEarningsDate || typeof nextEarningsDate !== 'string') return null;
  const trimmed = nextEarningsDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const targetMs = Date.parse(`${trimmed}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return null;
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  return Math.round((targetMs - todayMs) / 86_400_000);
}

function deriveConvictionAndPriority(
  summary: ScreenerRow,
  plan: StockActionPlan,
  trapsCount: number,
  lang: SetupIntelligenceLanguage
): { convictionLevel: SetupConvictionLevel; priorityTag: string } {
  if (plan.stance === 'AVOID' || summary.uTurnStatus === 'BROKEN_DOWN' || !summary.liquidityPass) {
    const tag =
      lang === 'hi'
        ? 'बचें / जोखिम अधिक'
        : lang === 'hinglish'
          ? 'Avoid / High Risk'
          : 'Avoid / High Risk';
    return { convictionLevel: 'AVOID', priorityTag: tag };
  }

  if (plan.isDoNotChase || plan.stance === 'DO_NOT_CHASE') {
    const tag =
      lang === 'hi'
        ? 'चेज़ न करें · पुलबैक प्रतीक्षा'
        : lang === 'hinglish'
          ? 'Do Not Chase · Pullback Wait'
          : 'Do Not Chase · Wait Pullback';
    return { convictionLevel: 'MODERATE', priorityTag: tag };
  }

  const strongDelivery =
    summary.deliveryCategory === 'A_AND_B' || summary.deliveryCategory === 'A_ONLY' || summary.deliveryCategory === 'B_ONLY';
  const strongTrend = Boolean(summary.aboveEma21 && summary.aboveEma44);
  const strongTier =
    summary.swingTier === 'TIER_1_READY' ||
    summary.qualityTier === 'CONFIRMED_BREAKOUT' ||
    summary.uTurnStatus === 'CONFIRMED_SUPPORT';

  if (plan.stance === 'BUY_IN_ZONE' && strongDelivery && strongTrend && strongTier && trapsCount <= 2) {
    const tag =
      lang === 'hi'
        ? 'उच्च प्राथमिकता · बाय ज़ोन'
        : lang === 'hinglish'
          ? 'Top Priority · Buy In Zone'
          : 'High Conviction · Buy In Zone';
    return { convictionLevel: 'HIGH', priorityTag: tag };
  }

  if (
    strongDelivery ||
    summary.swingTier === 'TIER_2_ACCUMULATION' ||
    summary.uTurnStatus === 'ACTIVE_TRIGGER' ||
    summary.uTurnStatus === 'CONFIRMED_SUPPORT'
  ) {
    const tag =
      lang === 'hi'
        ? 'निगरानी / स्तर-आधारित सेटअप'
        : lang === 'hinglish'
          ? 'Watchlist · Level-Based Setup'
          : 'Moderate Conviction · Level Setup';
    return { convictionLevel: 'MODERATE', priorityTag: tag };
  }

  const tag =
    lang === 'hi'
      ? 'कम स्पष्टता · पुष्टि बाकी'
      : lang === 'hinglish'
        ? 'Early / Low Conviction'
        : 'Low Conviction · Needs Confirmation';
  return { convictionLevel: 'LOW', priorityTag: tag };
}

function isBaseContracting(summary: ScreenerRow): boolean {
  const status = summary.baseContraction?.status;
  return (
    status === 'DRY_UP_AND_TIGHT' ||
    status === 'VOLUME_DRY_UP' ||
    status === 'TIGHT_RANGE'
  );
}

function formatQuarterlyEpsNote(
  fundamentals: FundamentalProfile | null | undefined,
  lang: SetupIntelligenceLanguage
): string | null {
  if (!fundamentals) return null;
  const { epsPrev, epsCurr, epsCurrPeriod, earningsQualityStatus } = fundamentals;
  if (typeof epsCurr !== 'number' || !Number.isFinite(epsCurr)) {
    return earningsQualityStatus ? `${earningsQualityStatus}` : null;
  }
  const periodNote = epsCurrPeriod ? ` (${epsCurrPeriod})` : '';
  if (typeof epsPrev === 'number' && Number.isFinite(epsPrev) && epsPrev !== 0) {
    const deltaPct = ((epsCurr - epsPrev) / Math.abs(epsPrev)) * 100;
    const sign = deltaPct > 0 ? '+' : '';
    if (lang === 'hi') {
      return `तिमाही EPS${periodNote}: ₹${epsCurr.toFixed(2)} (पिछली ₹${epsPrev.toFixed(2)}, ${sign}${deltaPct.toFixed(1)}%)`;
    }
    if (lang === 'hinglish') {
      return `Quarterly EPS${periodNote}: ₹${epsCurr.toFixed(2)} vs ₹${epsPrev.toFixed(2)} (${sign}${deltaPct.toFixed(1)}%)`;
    }
    return `Quarterly EPS${periodNote}: ₹${epsCurr.toFixed(2)} vs ₹${epsPrev.toFixed(2)} (${sign}${deltaPct.toFixed(1)}%)`;
  }
  return `EPS${periodNote}: ₹${epsCurr.toFixed(2)}`;
}

export function buildDeterministicSetupIntelligence(
  input: SetupIntelligenceInput,
  language: SetupIntelligenceLanguage = 'hinglish',
  fallbackReason?: string | null,
  nowMs: number = Date.now()
): SetupIntelligenceReport {
  const { summary, fundamentals, catalystData, stockNews, signals, livePrice } = input;
  const symbol = summary.symbol;
  const companyName = summary.companyName || symbol;
  const catalystWinRate = summary.catalystWinRate ?? null;
  const actionPlan = deriveStockActionPlan(summary, livePrice ?? null, catalystWinRate);

  const swingTierLabel = formatSwingTierLabel(summary.swingTier).label;
  const qualityTierLabel = formatQualityTierLabel(
    summary.qualityTier,
    actionPlan.isDoNotChase
  ).label;
  const delivLabel = formatDeliveryCategoryLabel(summary.deliveryCategory).label;
  const uTurnLabel = formatUTurnStatusLabel(summary.uTurnStatus).label;
  const fundCovLabel = formatFundamentalCoverageLabel(summary.fundamentalCoverage).label;

  const refPrice = actionPlan.refPrice ?? summary.closePrice;
  const distEma21 = actionPlan.distFromEma21Pct;
  const headroomPct =
    actionPlan.maxChaseCap !== null && refPrice > 0
      ? Number((((actionPlan.maxChaseCap - refPrice) / refPrice) * 100).toFixed(1))
      : null;

  // Detect hidden traps & cross-checks from verified V8 fields only
  const traps: string[] = [];

  const earningsDays = getUpcomingEarningsDays(summary.nextEarningsDate, nowMs);
  if (earningsDays !== null && earningsDays >= 0 && earningsDays <= 14) {
    if (language === 'hi') {
      traps.push(
        `आगामी तिमाही नतीजे ${earningsDays} दिन में (${summary.nextEarningsDate}) निर्धारित हैं — नतीजों से पहले या बाद में तेज गैप जोखिम रहता है।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Upcoming earnings ${earningsDays} din mein (${summary.nextEarningsDate}) schedule hai — result gap/volatility risk dhyan mein rakhein.`
      );
    } else {
      traps.push(
        `Upcoming earnings in ${earningsDays} day(s) (${summary.nextEarningsDate}) introduces gap and event-volatility risk.`
      );
    }
  }

  if (summary.isT2tSeries || summary.series === 'BE') {
    if (language === 'hi') {
      traps.push(
        `यह शेयर T2T/BE सेगमेंट में है (100% डिलीवरी अनिवार्य, इंट्राडे उपलब्ध नहीं)।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Stock T2T/BE series mein hai — 100% delivery mandatory hai aur intraday exit nahi milta.`
      );
    } else {
      traps.push(
        `Stock trades in T2T/BE series — 100% delivery required with no intraday square-off.`
      );
    }
  }

  if (!summary.liquidityPass) {
    if (language === 'hi') {
      traps.push(
        `दैनिक टर्नओवर न्यूनतम लिक्विडिटी मानक से कम है (${summary.turnoverCr?.toFixed(2) ?? 'N/A'} Cr) — स्लिपेज जोखिम अधिक है।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Daily turnover minimum liquidity pass threshold se kam hai (${summary.turnoverCr?.toFixed(2) ?? 'N/A'} Cr) — slippage risk high hai.`
      );
    } else {
      traps.push(
        `Daily turnover fails the minimum liquidity check (${summary.turnoverCr?.toFixed(2) ?? 'N/A'} Cr), raising slippage risk.`
      );
    }
  }

  if (actionPlan.isDoNotChase) {
    if (language === 'hi') {
      traps.push(
        `कीमत Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}) से ऊपर या EMA21 से ${fmtPct(distEma21, true)} दूर निकल चुकी है — अभी चेज़ न करें।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Price Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}) cross kar chuka hai (EMA21 se ${fmtPct(distEma21, true)}) — abhi chase karna risky hai.`
      );
    } else {
      traps.push(
        `Price exceeds Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}, ${fmtPct(distEma21, true)} from EMA21) — avoid chasing here.`
      );
    }
  } else if (headroomPct !== null && headroomPct >= 0 && headroomPct <= 1.5) {
    if (language === 'hi') {
      traps.push(
        `Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}) से केवल ${headroomPct.toFixed(1)}% दूरी बची है — जरा सा उछाल भी ओवरएक्सटेंडेड बना सकता है।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}) se sirf +${headroomPct.toFixed(1)}% headroom bacha hai — upar chase na karein.`
      );
    } else {
      traps.push(
        `Only +${headroomPct.toFixed(1)}% headroom left below Max Chase Cap (${fmtInr(actionPlan.maxChaseCap)}).`
      );
    }
  }

  if (summary.deliveryCategory === 'NONE' || summary.deliveryCategory === 'WAIT_FOR_DATA') {
    if (language === 'hi') {
      traps.push(
        `डिलीवरी श्रेणी "${delivLabel}" (${fmtPct(summary.delivPer)}) है — मजबूत संस्थागत एक्यूमुलेशन की पुष्टि अभी बाकी है।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Delivery status "${delivLabel}" (${fmtPct(summary.delivPer)}) hai — strong institutional accumulation abhi confirm nahi hai.`
      );
    } else {
      traps.push(
        `Delivery status is ${delivLabel} (${fmtPct(summary.delivPer)}) — institutional accumulation is not yet confirmed.`
      );
    }
  }

  if (summary.fundamentalCoverage !== 'COMPLETE' || summary.fundamentalPassCount < 5) {
    if (language === 'hi') {
      traps.push(
        `फंडामेंटल स्थिति: ${fundCovLabel} (${summary.fundamentalPassCount}/7 पास${summary.fundamentalFreshness === 'STALE' ? ', डेटा पुराना' : ''})।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Fundamental audit: ${fundCovLabel} (${summary.fundamentalPassCount}/7 pass${summary.fundamentalFreshness === 'STALE' ? ', stale data' : ''}).`
      );
    } else {
      traps.push(
        `Fundamental coverage is ${fundCovLabel} (${summary.fundamentalPassCount}/7 checks passed${summary.fundamentalFreshness === 'STALE' ? ', stale cache' : ''}).`
      );
    }
  }

  if (summary.marketSectorAlignment === 'COUNTER_TREND') {
    if (language === 'hi') {
      traps.push(
        `बाज़ार/सेक्टर ट्रेंड अभी COUNTER-TREND है — पोज़िशन साइज़ छोटा रखें और सख्त स्टॉप-लॉस अपनाएँ।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Broad market & sector alignment abhi COUNTER-TREND hai — position size light rakhein aur strict SL follow karein.`
      );
    } else {
      traps.push(
        `Market and sector alignment is COUNTER-TREND — size down and keep a tight stop-loss.`
      );
    }
  }

  if (summary.uTurnStatus === 'BROKEN_DOWN') {
    if (language === 'hi') {
      traps.push(`U-Turn सपोर्ट टूट चुका है (BROKEN_DOWN) — जब तक नया रिक्लेम न बने, प्रवेश न करें।`);
    } else if (language === 'hinglish') {
      traps.push(`U-Turn support zone break ho chuka hai (BROKEN_DOWN) — fresh reclaim ke bina entry avoid karein.`);
    } else {
      traps.push(`U-Turn support is BROKEN_DOWN — stay aside until price reclaims support.`);
    }
  }

  if (
    stockNews?.hasRiskAlert ||
    catalystData?.rejectionGate?.startsWith('REJECT_') ||
    catalystData?.announcements?.some((a) => a.isRiskAlert)
  ) {
    if (language === 'hi') {
      traps.push(`हालिया खबरों/घोषणाओं में संभावित रिस्क अलर्ट दिखा है — न्यूज़ पैनल जरूर जांचें।`);
    } else if (language === 'hinglish') {
      traps.push(`Recent stock news/announcements mein risk alert flag hua hai — entry se pehle news check karein.`);
    } else {
      traps.push(`Recent news/corporate filings triggered a risk alert — verify headlines before acting.`);
    }
  }

  if (
    catalystWinRate &&
    (catalystWinRate.status !== 'ELIGIBLE' || catalystWinRate.matchedEventsCount < 3)
  ) {
    if (language === 'hi') {
      traps.push(
        `कैटेलिस्ट +5D विन-रेट केवल ${catalystWinRate.matchedEventsCount} घटनाओं पर आधारित है (<3 होने के कारण इसे सांख्यिकीय प्रमाण न मानें)।`
      );
    } else if (language === 'hinglish') {
      traps.push(
        `Historical +5D catalyst history (${catalystWinRate.matchedEventsCount} events) 3 se kam hai, isliye isse stat confirmation na maanein.`
      );
    } else {
      traps.push(
        `Matched +5D catalyst history (${catalystWinRate.matchedEventsCount} events) is under the 3-event threshold — insufficient sample.`
      );
    }
  }

  if (traps.length === 0) {
    if (language === 'hi') {
      traps.push('मौजूदा V8 डेटा में कोई बड़ा स्ट्रक्चरल ट्रैप नहीं मिला, फिर भी निर्धारित स्टॉप-लॉस का पालन करें।');
    } else if (language === 'hinglish') {
      traps.push('Current V8 parameters mein koi major structural trap nahi dikha; phir bhi Stop-Loss discipline zaroori hai.');
    } else {
      traps.push('No major structural trap flagged in verified V8 data; maintain stop-loss discipline.');
    }
  }

  const { convictionLevel, priorityTag } = deriveConvictionAndPriority(
    summary,
    actionPlan,
    traps.length,
    language
  );

  // Why setup stands out
  const standoutParts: string[] = [];
  const scoreText =
    summary.latestV8Score !== null && Number.isFinite(summary.latestV8Score)
      ? `${summary.latestV8Score}/100`
      : 'N/A';
  const rsNiftyText = fmtPct(summary.relativeStrengthNifty, true);
  const epsNote = formatQuarterlyEpsNote(fundamentals, language);
  const hasContraction = isBaseContracting(summary);
  const hasActiveUTurn =
    summary.uTurnStatus !== null && summary.uTurnStatus !== 'INSUFFICIENT_DATA';

  if (language === 'hi') {
    standoutParts.push(
      `${symbol} (${companyName}) का संदर्भ भाव ${fmtInr(refPrice)} है (${summary.aboveEma21 ? 'EMA21 के ऊपर' : 'EMA21 के नीचे'}, दूरी ${fmtPct(distEma21, true)}; ${summary.aboveEma44 ? 'EMA44 के ऊपर' : 'EMA44 के नीचे'})।`
    );
    standoutParts.push(
      `स्विंग वर्गीकरण "${swingTierLabel}" और सेटअप क्वालिटी "${qualityTierLabel}" है (V8 स्कोर ${scoreText})।`
    );
    standoutParts.push(
      `RSI(14) ${summary.rsi14 !== null ? summary.rsi14.toFixed(1) : 'N/A'}, RVOL ${summary.rvol !== null ? `${summary.rvol.toFixed(2)}x` : 'N/A'}, डिलीवरी "${delivLabel}" (${fmtPct(summary.delivPer)}) और निफ्टी RS ${rsNiftyText} है।`
    );
    if (hasContraction && summary.baseContraction) {
      standoutParts.push(
        `बेस कॉन्ट्रैक्शन सक्रिय है (${summary.baseContraction.label || 'तंग दायरा व कम वॉल्यूम कंसॉलिडेशन'})।`
      );
    }
    if (hasActiveUTurn) {
      standoutParts.push(`U-Turn स्थिति: ${uTurnLabel}।`);
    }
    if (epsNote) {
      standoutParts.push(`${epsNote}।`);
    }
    if (catalystWinRate?.status === 'ELIGIBLE' && catalystWinRate.matchedEventsCount >= 3 && catalystWinRate.winRatePct !== null) {
      standoutParts.push(
        `पिछले ${catalystWinRate.matchedEventsCount} कैटेलिस्ट इवेंट्स में +5D विन-रेट ${catalystWinRate.winRatePct.toFixed(0)}% रहा है।`
      );
    }
    if (signals && signals.length > 0) {
      standoutParts.push(`सिग्नल लॉग में ${signals.length} हालिया ट्रिगर दर्ज हैं।`);
    }
  } else if (language === 'hinglish') {
    standoutParts.push(
      `${symbol} (${companyName}) ka price ${fmtInr(refPrice)} par hai (${summary.aboveEma21 ? 'EMA21 ke upar' : 'EMA21 ke neeche'}, distance ${fmtPct(distEma21, true)}; ${summary.aboveEma44 ? 'EMA44 ke upar' : 'EMA44 ke neeche'}).`
    );
    standoutParts.push(
      `Setup "${swingTierLabel}" aur "${qualityTierLabel}" mein aata hai (V8 Score ${scoreText}).`
    );
    standoutParts.push(
      `RSI(14) ${summary.rsi14 !== null ? summary.rsi14.toFixed(1) : 'N/A'}, RVOL ${summary.rvol !== null ? `${summary.rvol.toFixed(2)}x` : 'N/A'}, Delivery "${delivLabel}" (${fmtPct(summary.delivPer)}) aur Nifty RS ${rsNiftyText} hai.`
    );
    if (hasContraction && summary.baseContraction) {
      standoutParts.push(
        `Tight Base Contraction active hai (${summary.baseContraction.label || 'range & volume dry-up'}).`
      );
    }
    if (hasActiveUTurn) {
      standoutParts.push(`U-Turn status "${uTurnLabel}" par hai.`);
    }
    if (epsNote) {
      standoutParts.push(`${epsNote}.`);
    }
    if (catalystWinRate?.status === 'ELIGIBLE' && catalystWinRate.matchedEventsCount >= 3 && catalystWinRate.winRatePct !== null) {
      standoutParts.push(
        `${catalystWinRate.matchedEventsCount} matched catalysts par +5D win-rate ${catalystWinRate.winRatePct.toFixed(0)}% raha hai.`
      );
    }
    if (signals && signals.length > 0) {
      standoutParts.push(`Signal history mein ${signals.length} recent V8 trigger(s) recorded hain.`);
    }
  } else {
    standoutParts.push(
      `${symbol} (${companyName}) trades at ${fmtInr(refPrice)} (${summary.aboveEma21 ? 'above EMA21' : 'below EMA21'}, ${fmtPct(distEma21, true)} vs EMA21; ${summary.aboveEma44 ? 'above EMA44' : 'below EMA44'}).`
    );
    standoutParts.push(
      `Classified as "${swingTierLabel}" and "${qualityTierLabel}" (V8 Score ${scoreText}).`
    );
    standoutParts.push(
      `RSI(14) is ${summary.rsi14 !== null ? summary.rsi14.toFixed(1) : 'N/A'}, RVOL ${summary.rvol !== null ? `${summary.rvol.toFixed(2)}x` : 'N/A'}, Delivery "${delivLabel}" (${fmtPct(summary.delivPer)}), and Nifty RS ${rsNiftyText}.`
    );
    if (hasContraction && summary.baseContraction) {
      standoutParts.push(
        `Base contraction is active (${summary.baseContraction.label || 'tight range and volume dry-up'}).`
      );
    }
    if (hasActiveUTurn) {
      standoutParts.push(`U-Turn status reads "${uTurnLabel}".`);
    }
    if (epsNote) {
      standoutParts.push(`${epsNote}.`);
    }
    if (catalystWinRate?.status === 'ELIGIBLE' && catalystWinRate.matchedEventsCount >= 3 && catalystWinRate.winRatePct !== null) {
      standoutParts.push(
        `Historical +5D catalyst win-rate is ${catalystWinRate.winRatePct.toFixed(0)}% across ${catalystWinRate.matchedEventsCount} matched events.`
      );
    }
    if (signals && signals.length > 0) {
      standoutParts.push(`${signals.length} recent trigger(s) logged in V8 signal history.`);
    }
  }

  // Practical plan for Target 1, Target 2, Stop-Loss & Holding Window
  let executionPlan = '';
  const hasTargets =
    actionPlan.target1Price !== null &&
    actionPlan.target2Price !== null &&
    actionPlan.stopLoss !== null;

  if (language === 'hi') {
    if (!hasTargets || actionPlan.stance === 'AVOID') {
      executionPlan = `अभी वैध स्टॉप-लॉस या टार्गेट प्लान सक्रिय नहीं है (${actionPlan.stanceLabel})। बाय ज़ोन ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} और क्लोज़िंग रिकवरी की प्रतीक्षा करें; टार्गेट 1, टार्गेट 2 व होल्डिंग विंडो स्पष्ट अमान्यीकरण मिलने के बाद ही मान्य होंगे।`;
    } else {
      executionPlan = `एंट्री के लिए बाय ज़ोन ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} (Max Chase Cap ${fmtInr(actionPlan.maxChaseCap)}) और सख्त स्टॉप-लॉस ${fmtInr(actionPlan.stopLoss)} रखें। Target 1 ${fmtInr(actionPlan.target1Price)} (1:${actionPlan.target1RewardRisk ?? '—'} R) पर आंशिक मुनाफ़ा बुक कर स्टॉप-लॉस लागत पर लाएँ, और शेष हिस्सा Target 2 ${fmtInr(actionPlan.target2Price)} (1:${actionPlan.target2RewardRisk ?? '—'} R) तक ट्रेल करें। अनुमानित होल्डिंग विंडो: ${actionPlan.holdingWindow.label} (ATR-आधारित सांकेतिक अवधि, कोई गारंटी नहीं)।`;
    }
  } else if (language === 'hinglish') {
    if (!hasTargets || actionPlan.stance === 'AVOID') {
      executionPlan = `Abhi valid Stop-Loss aur Target 1/2 plan active nahi hai (${actionPlan.stanceLabel}). Buy Zone ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} mein healthy reclaim aur valid risk control banne tak wait karein; holding window tabhi apply hogi.`;
    } else {
      executionPlan = `Entry ke liye Buy Zone ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} (Max Chase Cap ${fmtInr(actionPlan.maxChaseCap)}) aur strict Stop-Loss ${fmtInr(actionPlan.stopLoss)} rakhein. Target 1 ${fmtInr(actionPlan.target1Price)} (1:${actionPlan.target1RewardRisk ?? '—'} R) par partial profit book karke SL trail karein, aur bacha hua hissa Target 2 ${fmtInr(actionPlan.target2Price)} (1:${actionPlan.target2RewardRisk ?? '—'} R) ke liye hold karein. Estimated hold window: ${actionPlan.holdingWindow.label} (indicative only, guaranteed days nahi).`;
    }
  } else {
    if (!hasTargets || actionPlan.stance === 'AVOID') {
      executionPlan = `Valid Target 1 / Target 2 execution levels are currently withheld (${actionPlan.stanceLabel}). Wait for price stability near Buy Zone ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} with an intact invalidation level before committing capital.`;
    } else {
      executionPlan = `Anchor entries in Buy Zone ${fmtInr(actionPlan.buyZoneLow)}–${fmtInr(actionPlan.buyZoneHigh)} (Max Chase Cap ${fmtInr(actionPlan.maxChaseCap)}) with a hard Stop-Loss at ${fmtInr(actionPlan.stopLoss)}. Book partial gains at Target 1 ${fmtInr(actionPlan.target1Price)} (1:${actionPlan.target1RewardRisk ?? '—'} R) while moving the stop toward breakeven, and trail the remainder toward Target 2 ${fmtInr(actionPlan.target2Price)} (1:${actionPlan.target2RewardRisk ?? '—'} R). Estimated holding window: ${actionPlan.holdingWindow.label} (ATR-based estimate, not a guaranteed timeframe).`;
    }
  }

  return {
    symbol,
    companyName,
    language,
    sourceMode: 'DETERMINISTIC_FALLBACK',
    model: null,
    generatedAtUtc: new Date(nowMs).toISOString(),
    convictionLevel,
    priorityTag,
    standoutSummary: standoutParts.join(' '),
    conflictsAndTraps: traps,
    executionPlan,
    target1Price: actionPlan.target1Price,
    target1RewardRisk: actionPlan.target1RewardRisk,
    target2Price: actionPlan.target2Price,
    target2RewardRisk: actionPlan.target2RewardRisk,
    holdingWindow: actionPlan.holdingWindow,
    holdingWindowLabel: actionPlan.holdingWindow.label,
    actionPlan,
    fallbackReason: fallbackReason ?? null,
  };
}
