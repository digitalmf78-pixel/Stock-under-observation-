import type {
  FundamentalProfile,
  ScreenerRow,
  SignalLogEntry,
  StockCatalystProfile,
  StockLiveNewsResponse,
} from '../types/trading.ts';
import {
  deriveStockActionPlan,
  type EstimatedHoldingWindow,
} from './stockActionPlan.ts';

export type DecisionBriefLanguage = 'hinglish' | 'hi' | 'en';

export const DECISION_BRIEF_LANG_STORAGE_KEY = 'nse_v8_decision_brief_lang';

export interface BuildStockDecisionBriefInput {
  summary: ScreenerRow;
  fundamentals?: FundamentalProfile | null;
  catalystData?: StockCatalystProfile | null;
  stockNews?: StockLiveNewsResponse | null;
  signals?: SignalLogEntry[];
  livePrice?: number | null;
}

export interface StockDecisionBriefResult {
  symbol: string;
  companyName: string;
  language: DecisionBriefLanguage;
  verdictBadge: 'FAVORABLE_NO_CHASE' | 'WATCH_PULLBACK' | 'HIGH_RISK_AVOID';
  verdictLabel: string;
  whyTakeTitle: string;
  whyTakeParagraph: string;
  whyAvoidTitle: string;
  whyAvoidParagraph: string;
  tradePlanSummary: {
    closePrice: number;
    buyZoneLow: number | null;
    buyZoneHigh: number | null;
    maxChaseCap: number | null;
    isDoNotChase: boolean;
    stopLoss: number | null;
    targetPrice: number | null;
    rewardRiskRatio: number | null;
    target1Price: number | null;
    target1RewardRisk: number | null;
    target2Price: number | null;
    target2RewardRisk: number | null;
    holdingWindow: EstimatedHoldingWindow;
    distFromEma21Pct: number | null;
  };
  dataCompletenessNote: string;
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

function fmtRatio(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(2)}x`;
}

function cleanSkipReason(code: string, lang: DecisionBriefLanguage): string {
  const upper = code.trim().toUpperCase();
  const map: Record<string, Record<DecisionBriefLanguage, string>> = {
    OVEREXTENDED_CHASE: {
      hinglish: 'price short-term average se kaafi door bhaag chuka hai (chase risk)',
      hi: 'कीमत शॉर्ट-टर्म औसत से काफी दूर भाग चुकी है (चेज़ जोखिम)',
      en: 'price has already run too far above its short-term average (chase risk)',
    },
    LIQUIDITY_WAIT_FOR_DATA: {
      hinglish: 'is session ki liquidity verify karne ke liye data adhura hai',
      hi: 'इस सत्र की लिक्विडिटी सत्यापित करने के लिए डेटा अधूरा है',
      en: 'liquidity is unverified for this session',
    },
    BELOW_MIN_LIQUIDITY: {
      hinglish: 'daily trading turnover minimum threshold se kam hai (low liquidity)',
      hi: 'दैनिक ट्रेडिंग टर्नओवर न्यूनतम सीमा से कम है (कम लिक्विडिटी)',
      en: 'daily trading turnover is below the minimum liquidity threshold',
    },
    WEAK_DELIVERY: {
      hinglish: 'institutional delivery buying abhi strong nahi hai',
      hi: 'संस्थागत डिलीवरी खरीद अभी मजबूत नहीं है',
      en: 'institutional delivery buying is not strong yet',
    },
    FUNDAMENTAL_FAIL: {
      hinglish: 'fundamental health checks mein kuch parameters fail hue hain',
      hi: 'फंडामेंटल जांच में कुछ मुख्य पैरामीटर फेल हुए हैं',
      en: 'some fundamental health metrics failed the audit criteria',
    },
    COUNTER_TREND_MARKET: {
      hinglish: 'overall market aur sector trend abhi support nahi kar raha',
      hi: 'व्यापक बाज़ार और सेक्टर ट्रेंड अभी सहारा नहीं दे रहा',
      en: 'the broader market and sector trend are currently counter-trend',
    },
    T2T_MANDATORY: {
      hinglish: 'yeh stock Trade-to-Trade (T2T) segment mein hai jahan 100% delivery zaroori hai',
      hi: 'यह शेयर ट्रेड-टू-ट्रेड (T2T) श्रेणी में है जहाँ 100% डिलीवरी अनिवार्य है',
      en: 'the stock is in the Trade-to-Trade (T2T) segment requiring 100% delivery',
    },
  };
  if (map[upper]) return map[upper][lang];
  return code
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
}

export function buildStockDecisionBrief(
  input: BuildStockDecisionBriefInput,
  language: DecisionBriefLanguage = 'hinglish'
): StockDecisionBriefResult {
  const { summary, fundamentals, catalystData, stockNews, signals, livePrice } = input;
  const symbol = summary.symbol;
  const companyName = summary.companyName || symbol;
  const refPrice =
    typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : summary.closePrice;

  const ema21 = typeof summary.ema21 === 'number' && summary.ema21 > 0 ? summary.ema21 : null;
  const ema44 = typeof summary.ema44 === 'number' && summary.ema44 > 0 ? summary.ema44 : null;
  const ema200 =
    typeof summary.ema200 === 'number' && summary.ema200 > 0 ? summary.ema200 : null;

  const actionPlan = deriveStockActionPlan(
    summary,
    livePrice,
    summary.catalystWinRate ?? null
  );
  const distFromEma21Pct = actionPlan.distFromEma21Pct;
  const buyZoneLow = actionPlan.buyZoneLow;
  const buyZoneHigh = actionPlan.buyZoneHigh;
  const maxChaseCap = actionPlan.maxChaseCap;
  const isOverextended = Boolean(
    summary.isOverextended ||
      summary.qualityTier === 'OVEREXTENDED_CHASE' ||
      (distFromEma21Pct !== null && distFromEma21Pct > 6.0)
  );
  const isDoNotChase = actionPlan.isDoNotChase;
  const stopLoss = actionPlan.stopLoss;
  const targetPrice = actionPlan.targetPrice;
  const rewardRiskRatio = actionPlan.rewardRiskRatio;
  const target1Price = actionPlan.target1Price;
  const target2Price = actionPlan.target2Price;
  const holdingWindow = actionPlan.holdingWindow;

  const latestSignal = signals && signals.length > 0 ? signals[0] : null;
  const skipReasonsRaw = Array.from(
    new Set([
      ...(latestSignal?.skipReasons ?? []).filter(reason => !(summary.liquidityTier === 'WAIT_FOR_DATA' && reason.toUpperCase() === 'BELOW_MIN_LIQUIDITY')),
      ...(summary.isT2tSeries ? ['T2T_MANDATORY'] : []),
      ...(summary.liquidityPass === false ? [summary.liquidityTier === 'WAIT_FOR_DATA' ? 'LIQUIDITY_WAIT_FOR_DATA' : 'BELOW_MIN_LIQUIDITY'] : []),
      ...(isOverextended ? ['OVEREXTENDED_CHASE'] : []),
    ])
  );

  // Delivery classification helpers
  const hasStrongDeliv =
    summary.deliveryCategory === 'A_AND_B' ||
    summary.deliveryCategory === 'A_ONLY' ||
    summary.deliveryCategory === 'B_ONLY';
  const delivMissing = summary.deliveryCategory === 'WAIT_FOR_DATA' || summary.delivPer === null;

  // Momentum & Base Contraction
  const rsi = summary.rsi14;
  const rvol = summary.rvol;
  const baseContraction = summary.baseContraction;

  // Fundamentals breakdown
  const fundMissing =
    !fundamentals || summary.fundamentalCoverage === 'MISSING';
  const revGrowth = fundamentals?.revenueGrowthPct ?? null;
  const profGrowth = fundamentals?.profitGrowthPct ?? null;
  const roe = fundamentals?.roePct ?? null;
  const roce = fundamentals?.rocePct ?? null;
  const debtEq = fundamentals?.debtToEquity ?? null;
  const intCov = fundamentals?.interestCoverage ?? null;
  const ocf = fundamentals?.operatingCashFlowInr ?? null;
  const blockedCount = fundamentals?.blockedCount ?? 0;
  const failCount = fundamentals?.failCount ?? summary.fundamentalFailCount ?? 0;
  const passCount = fundamentals?.passCount ?? summary.fundamentalPassCount ?? 0;

  // Catalyst & News breakdown
  const catWin = summary.catalystWinRate;
  const bulk = catalystData?.bulkBlock30D;
  const annCount = catalystData?.announcements?.length ?? 0;
  const newsCount =
    (stockNews?.items?.length ?? 0) > 0
      ? stockNews!.items.length
      : (catalystData?.news7D?.length ?? 0);
  const hasRiskAlert = Boolean(
    stockNews?.hasRiskAlert ||
      catalystData?.rejectionGate?.startsWith('REJECT_') ||
      catalystData?.announcements?.some((a) => a.isRiskAlert)
  );

  // Verdict badge calculation
  const hasHardAvoid =
    isDoNotChase ||
    hasRiskAlert ||
    summary.liquidityPass === false ||
    failCount >= 3 ||
    summary.aboveEma21 === false;

  const isConstructive =
    !isDoNotChase &&
    summary.aboveEma21 === true &&
    hasStrongDeliv &&
    (summary.swingTier === 'TIER_1_READY' ||
      summary.swingTier === 'TIER_2_ACCUMULATION' ||
      summary.qualityTier === 'EARLY_ACCUMULATION' ||
      summary.qualityTier === 'PULLBACK_SUPPORT');

  const verdictBadge: StockDecisionBriefResult['verdictBadge'] = hasHardAvoid
    ? 'HIGH_RISK_AVOID'
    : isConstructive
      ? 'FAVORABLE_NO_CHASE'
      : 'WATCH_PULLBACK';

  const verdictLabels: Record<
    StockDecisionBriefResult['verdictBadge'],
    Record<DecisionBriefLanguage, string>
  > = {
    FAVORABLE_NO_CHASE: {
      hinglish: 'Constructive Setup (Buy Zone Ready)',
      hi: 'सकारात्मक सेटअप (खरीद ज़ोन के पास)',
      en: 'Constructive Setup (Near Buy Zone)',
    },
    WATCH_PULLBACK: {
      hinglish: 'Watchlist / Confirmation Wait',
      hi: 'वॉचलिस्ट / कन्फर्मेशन की प्रतीक्षा',
      en: 'Watchlist / Wait for Confirmation',
    },
    HIGH_RISK_AVOID: {
      hinglish: isDoNotChase ? 'Do Not Chase / High Risk' : 'Caution / Avoid Right Now',
      hi: isDoNotChase ? 'पीछा न करें (Do Not Chase) / उच्च जोखिम' : 'सावधानी / अभी बचें',
      en: isDoNotChase ? 'Do Not Chase / High Risk' : 'Caution / Avoid For Now',
    },
  };

  const whyTakeParts: string[] = [];
  const whyAvoidParts: string[] = [];

  // =========================================================================
  // 1. PRICE, TREND STACK (EMA21 / EMA44 / EMA200) & DISTANCE FROM EMA21
  // =========================================================================
  if (language === 'hinglish') {
    if (summary.aboveEma21 && ema21 !== null) {
      const distText =
        distFromEma21Pct !== null
          ? ` (EMA21 ${fmtInr(ema21)} se ${fmtPct(distFromEma21Pct, true)} door)`
          : '';
      const stackText =
        summary.ema21AboveEma44 && summary.aboveEma200
          ? 'aur 21, 44 aur 200 EMA teeno bullish order mein aligned hain'
          : summary.ema21AboveEma44
            ? 'aur EMA21, EMA44 ke upar bullish trend dikha raha hai'
            : 'par EMA44/200 alignment abhi poori tarah confirm nahi hai';
      whyTakeParts.push(
        `${symbol} abhi ${fmtInr(refPrice)} par trade kar raha hai${distText}, ${stackText}.`
      );
      if (isDoNotChase) {
        whyAvoidParts.push(
          `Sabse bada risk yeh hai ki price ${fmtInr(refPrice)} apne Max Chase Cap (${fmtInr(maxChaseCap)}) se upar nikal gaya hai (EMA21 se ${fmtPct(distFromEma21Pct, true)} upar), isliye abhi chase karna risky hai aur pullback ka intezar behtar hoga.`
        );
      }
    } else {
      whyAvoidParts.push(
        `Trend abhi kamzor ya sideways hai kyunki price (${fmtInr(refPrice)}) EMA21 (${ema21 !== null ? fmtInr(ema21) : 'missing'}) se neeche hai${ema200 !== null && summary.aboveEma200 === false ? ` aur 200 EMA (${fmtInr(ema200)}) ke bhi neeche trade kar raha hai` : ''}.`
      );
    }

    // 2. MOMENTUM, RVOL & BASE CONTRACTION
    const momBits: string[] = [];
    if (rsi !== null) {
      if (rsi >= 50 && rsi <= 68) {
        momBits.push(`RSI(14) ${rsi.toFixed(1)} par healthy swing zone mein hai`);
      } else if (rsi > 68) {
        whyAvoidParts.push(
          `RSI(14) ${rsi.toFixed(1)} par overbought zone ke kareeb pahunch gaya hai jahan short-term profit booking aa sakti hai.`
        );
      } else {
        whyAvoidParts.push(
          `RSI(14) ${rsi.toFixed(1)} par thoda thanda hai aur strong upward momentum abhi dikh nahi raha.`
        );
      }
    }
    if (rvol !== null) {
      if (rvol >= 1.2) {
        momBits.push(`relative volume (RVOL) ${fmtRatio(rvol)} ke saath strong participation dikha raha hai`);
      } else if (rvol < 0.8) {
        whyAvoidParts.push(`RVOL sirf ${fmtRatio(rvol)} hai, yani breakout ke liye heavy buying volume abhi miss hai.`);
      } else {
        momBits.push(`RVOL ${fmtRatio(rvol)} par balanced hai`);
      }
    }
    if (baseContraction && baseContraction.status !== 'INSUFFICIENT_DATA') {
      if (
        baseContraction.status === 'DRY_UP_AND_TIGHT' ||
        baseContraction.status === 'VOLUME_DRY_UP' ||
        baseContraction.status === 'TIGHT_RANGE'
      ) {
        momBits.push(
          `pichle 5 dino mein base tight raha hai (${baseContraction.label}: 5D/20D volume ${fmtRatio(baseContraction.recent5dAvgVolRatio)}, 5D range ${fmtPct(baseContraction.consolidationRange5dPct)})`
        );
      }
    } else if (baseContraction?.status === 'INSUFFICIENT_DATA') {
      whyAvoidParts.push(
        `Volume dry-up aur tight range check karne ke liye 20 sessions ka poora Bhavcopy history data abhi kam hai (${baseContraction.barsUsed}/20 bars).`
      );
    }
    if (momBits.length > 0) {
      whyTakeParts.push(
        `${momBits.join(', ').replace(/^./, (c) => c.toUpperCase())}.`
      );
    }

    // 3. DELIVERY ACCUMULATION
    if (hasStrongDeliv && summary.delivPer !== null) {
      whyTakeParts.push(
        `Delivery data mein acchi institutional kharidi dikh rahi hai — latest delivery ${summary.delivPer.toFixed(1)}% (5-day avg ${fmtPct(summary.avgDeliv5D)}, qty ratio ${fmtRatio(summary.delivQtyRatio)}) aur 30 dino mein ${summary.dailyGt60Count} baar 60%+ delivery aayi hai.`
      );
    } else if (delivMissing) {
      whyAvoidParts.push(
        `Latest Bhavcopy delivery data abhi wait status mein hai, isliye delivery strength confirm nahi hui.`
      );
    } else {
      whyAvoidParts.push(
        `Delivery buying weak hai (latest delivery ${fmtPct(summary.delivPer)}, 5D avg ${fmtPct(summary.avgDeliv5D)}) aur 5D A/B accumulation criteria pass nahi hua.`
      );
    }
    if (summary.upDownVolRatio10d !== null && summary.upDownVolRatio10d < 1.0) {
      whyAvoidParts.push(
        `Pichle 10 dino ka Up/Down volume ratio ${fmtRatio(summary.upDownVolRatio10d)} hai, jo upar jaane ki bajay thode selling pressure (distribution) ka sanket deta hai.`
      );
    }

    // 4. BULK/BLOCK DEALS, ANNOUNCEMENTS/NEWS & CATALYST WIN-RATE
    const catPositiveBits: string[] = [];
    if (bulk && bulk.totalDeals > 0) {
      if (bulk.sentiment === 'POSITIVE') {
        catPositiveBits.push(
          `30 dino mein ${bulk.buyCount} bulk/block buy deals (net ₹${bulk.netValueCr.toFixed(2)} Cr) hui hain`
        );
      } else if (bulk.sentiment === 'NEGATIVE') {
        whyAvoidParts.push(
          `Bulk/Block tape mein selling heavy hai (${bulk.sellCount} sell deals vs ${bulk.buyCount} buy, net ₹${bulk.netValueCr.toFixed(2)} Cr).`
        );
      }
    } else {
      whyAvoidParts.push(`Pichle 30 dino mein koi NSE/BSE bulk ya block deal record nahi mila.`);
    }
    if (annCount > 0 || newsCount > 0) {
      if (hasRiskAlert) {
        whyAvoidParts.push(
          `News ya corporate announcement mein risk alert / negative rejection gate flag hua hai (${catalystData?.rejectionReasons?.join(', ') || 'news alert'}).`
        );
      } else {
        catPositiveBits.push(
          `${annCount} corporate announcements aur ${newsCount} recent news items track hue hain`
        );
      }
    } else {
      whyAvoidParts.push(`Recent corporate announcements ya verified news records abhi uplabdh nahi hain.`);
    }
    if (catWin && catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null) {
      if (catWin.winRatePct >= 50) {
        catPositiveBits.push(
          `historical catalyst/deal events ke baad +5D win rate ${catWin.winRatePct.toFixed(1)}% (${catWin.winCount}/${catWin.matchedEventsCount} events, avg ${fmtPct(catWin.avgForwardReturnPct, true)}) raha hai`
        );
      } else {
        whyAvoidParts.push(
          `Historical catalyst reaction kamzor raha hai — ${catWin.matchedEventsCount} matched events par sirf ${catWin.winRatePct.toFixed(1)}% +5D win rate (avg ${fmtPct(catWin.avgForwardReturnPct, true)}) mila.`
        );
      }
    } else {
      whyAvoidParts.push(
        `Historical catalyst win-rate calculate karne ke liye kam se kam 3 matched events chahiye (abhi ${catWin?.matchedEventsCount ?? 0}/3 events mile hain), isliye event-based history data adhura hai.`
      );
    }
    if (catPositiveBits.length > 0) {
      whyTakeParts.push(
        `Catalyst side par ${catPositiveBits.join(' aur ')}.`
      );
    }

    // 5. FUNDAMENTAL AUDIT
    if (fundMissing) {
      whyAvoidParts.push(
        `Company ke 7-point fundamental filings (Revenue/Profit growth, ROE, ROCE, Debt/Equity, Interest Coverage, OCF) ka verified data abhi missing hai.`
      );
    } else {
      const fPos: string[] = [];
      if (revGrowth !== null && revGrowth > 10) fPos.push(`revenue growth ${fmtPct(revGrowth, true)}`);
      if (profGrowth !== null && profGrowth > 10) fPos.push(`profit growth ${fmtPct(profGrowth, true)}`);
      if (roe !== null && roe >= 15) fPos.push(`ROE ${fmtPct(roe)}`);
      if (roce !== null && roce >= 15) fPos.push(`ROCE ${fmtPct(roce)}`);
      if (debtEq !== null && debtEq <= 0.5) fPos.push(`kam debt (D/E ${debtEq.toFixed(2)})`);
      if (ocf !== null && ocf > 0) fPos.push(`positive operating cash flow`);
      if (fPos.length > 0) {
        whyTakeParts.push(
          `Fundamentals mein ${passCount} checks pass hain jisme ${fPos.slice(0, 4).join(', ')} shamil hain (${fundamentals?.reportingBasis || 'filing'} basis).`
        );
      }
      if (failCount > 0 || blockedCount > 0 || summary.fundamentalFreshness !== 'LATEST') {
        whyAvoidParts.push(
          `Fundamental audit mein ${failCount} checks fail aur ${blockedCount} blocked/missing hain (freshness: ${summary.fundamentalFreshness === 'LATEST' ? 'latest' : 'purana/stale data'}, D/E ${debtEq !== null ? debtEq.toFixed(2) : 'N/A'}, Interest Cov ${intCov !== null ? intCov.toFixed(1) + 'x' : 'N/A'}).`
        );
      }
    }

    // 6. TRADE PLAN, NIFTY RS & SKIP VETOES
    if (buyZoneLow !== null && buyZoneHigh !== null && stopLoss !== null && targetPrice !== null) {
      const rsText =
        summary.relativeStrengthNifty !== null
          ? `Nifty ke muqable 21D Relative Strength ${summary.niftyRsStatus?.toLowerCase()} (${fmtPct(summary.relativeStrengthNifty, true)}) hai`
          : `Nifty 21D Relative Strength data abhi uplabdh nahi hai`;
      const targetsText =
        target1Price !== null && target2Price !== null
          ? `Target 1 ${fmtInr(target1Price)} aur Target 2 ${fmtInr(target2Price)} (1:${rewardRiskRatio ?? 2.2} R:R, andazan ${holdingWindow.label})`
          : `Target ${fmtInr(targetPrice)} (1:${rewardRiskRatio ?? 2.2} R:R)`;
      whyTakeParts.push(
        `Execution plan ke hisaab se Buy Zone ${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)} ke beech hai (Max Chase Cap ${fmtInr(maxChaseCap)}), Stop-Loss ${fmtInr(stopLoss)} aur ${targetsText} banta hai; ${rsText}.`
      );
    }
    if (skipReasonsRaw.length > 0) {
      whyAvoidParts.push(
        `Engine warnings: ${skipReasonsRaw.map((r) => cleanSkipReason(r, 'hinglish')).join('; ')}.`
      );
    } else if (summary.marketSectorAlignment === 'COUNTER_TREND') {
      whyAvoidParts.push(
        `Market aur sector alignment abhi counter-trend hai, isliye position size control rakhna zaroori hai.`
      );
    }

    if (whyTakeParts.length === 0) {
      whyTakeParts.push(`${symbol} (${fmtInr(refPrice)}) mein abhi koi strong bullish technical ya fundamental trigger confirm nahi hua hai.`);
    }
    if (whyAvoidParts.length === 0) {
      whyAvoidParts.push(`Abhi koi bada hard veto flag nahi hai, lekin Buy Zone (${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)}) ke bahar chase na karein aur Stop-Loss ${fmtInr(stopLoss)} zaroor follow karein.`);
    }
  } else if (language === 'hi') {
    // HINDI (DEVANAGARI)
    if (summary.aboveEma21 && ema21 !== null) {
      const distText =
        distFromEma21Pct !== null
          ? ` (EMA21 ${fmtInr(ema21)} से ${fmtPct(distFromEma21Pct, true)} की दूरी पर)`
          : '';
      const stackText =
        summary.ema21AboveEma44 && summary.aboveEma200
          ? 'और 21, 44 तथा 200 EMA तीनों ऊपर की ओर बुलिश क्रम में हैं'
          : summary.ema21AboveEma44
            ? 'और EMA21, EMA44 के ऊपर सकारात्मक ट्रेंड में है'
            : 'पर EMA44/200 का पूरा समर्थन अभी कन्फर्म नहीं है';
      whyTakeParts.push(
        `${symbol} वर्तमान में ${fmtInr(refPrice)} पर ट्रेड कर रहा है${distText}, ${stackText}।`
      );
      if (isDoNotChase) {
        whyAvoidParts.push(
          `मुख्य जोखिम यह है कि कीमत ${fmtInr(refPrice)} अपने अधिकतम चेज़ कैप (${fmtInr(maxChaseCap)}) से ऊपर निकल गई है (EMA21 से ${fmtPct(distFromEma21Pct, true)} ऊपर), इसलिए अभी पीछा न करें और पुलबैक का इंतज़ार करें।`
        );
      }
    } else {
      whyAvoidParts.push(
        `ट्रेंड अभी कमजोर या साइडवेज़ है क्योंकि कीमत (${fmtInr(refPrice)}) EMA21 (${ema21 !== null ? fmtInr(ema21) : 'अनुपलब्ध'}) के नीचे है${ema200 !== null && summary.aboveEma200 === false ? ` और 200 EMA (${fmtInr(ema200)}) से भी नीचे है` : ''}।`
      );
    }

    const momBits: string[] = [];
    if (rsi !== null) {
      if (rsi >= 50 && rsi <= 68) {
        momBits.push(`RSI(14) ${rsi.toFixed(1)} पर संतुलित स्विंग ज़ोन में है`);
      } else if (rsi > 68) {
        whyAvoidParts.push(`RSI(14) ${rsi.toFixed(1)} पर ओवरबॉट स्तर के पास है, जहाँ मुनाफावसूली आ सकती है।`);
      } else {
        whyAvoidParts.push(`RSI(14) ${rsi.toFixed(1)} पर कमजोर है और तेज़ मोमेंटम अभी नहीं दिख रहा।`);
      }
    }
    if (rvol !== null) {
      if (rvol >= 1.2) {
        momBits.push(`रिलेटिव वॉल्यूम (RVOL) ${fmtRatio(rvol)} पर मजबूत खरीदारी दिखा रहा है`);
      } else if (rvol < 0.8) {
        whyAvoidParts.push(`RVOL केवल ${fmtRatio(rvol)} है, यानी बड़े ब्रेकआउट वॉल्यूम की कमी है।`);
      } else {
        momBits.push(`RVOL ${fmtRatio(rvol)} पर सामान्य है`);
      }
    }
    if (baseContraction && baseContraction.status !== 'INSUFFICIENT_DATA') {
      if (
        baseContraction.status === 'DRY_UP_AND_TIGHT' ||
        baseContraction.status === 'VOLUME_DRY_UP' ||
        baseContraction.status === 'TIGHT_RANGE'
      ) {
        momBits.push(
          `पिछले 5 सत्रों में बेस संकुचित रहा है (5D/20D वॉल्यूम ${fmtRatio(baseContraction.recent5dAvgVolRatio)}, 5D रेंज ${fmtPct(baseContraction.consolidationRange5dPct)})`
        );
      }
    } else if (baseContraction?.status === 'INSUFFICIENT_DATA') {
      whyAvoidParts.push(
        `वॉल्यूम ड्राई-अप और टाइट रेंज जांचने के लिए 20 दिनों का पूरा भावकॉपी डेटा अभी अधूरा है (${baseContraction.barsUsed}/20 सत्र)।`
      );
    }
    if (momBits.length > 0) {
      whyTakeParts.push(`${momBits.join(', ')}।`);
    }

    if (hasStrongDeliv && summary.delivPer !== null) {
      whyTakeParts.push(
        `डिलीवरी डेटा मजबूत संस्थागत खरीद दिखा रहा है — नवीनतम डिलीवरी ${summary.delivPer.toFixed(1)}% (5-दिन औसत ${fmtPct(summary.avgDeliv5D)}, मात्रा अनुपात ${fmtRatio(summary.delivQtyRatio)}) और 30 सत्रों में ${summary.dailyGt60Count} बार 60%+ डिलीवरी रही है।`
      );
    } else if (delivMissing) {
      whyAvoidParts.push(`नवीनतम डिलीवरी डेटा अभी प्रतीक्षा में है, इसलिए संस्थागत जमाव की पुष्टि नहीं हुई है।`);
    } else {
      whyAvoidParts.push(
        `डिलीवरी खरीदारी कमजोर है (नवीनतम ${fmtPct(summary.delivPer)}, 5-दिन औसत ${fmtPct(summary.avgDeliv5D)}) और 5D डिलीवरी A/B नियम पूरा नहीं हुआ है।`
      );
    }
    if (summary.upDownVolRatio10d !== null && summary.upDownVolRatio10d < 1.0) {
      whyAvoidParts.push(
        `पिछले 10 दिनों का अप/डाउन वॉल्यूम अनुपात ${fmtRatio(summary.upDownVolRatio10d)} है, जो हल्के बिकवाली दबाव का संकेत देता है।`
      );
    }

    const catPos: string[] = [];
    if (bulk && bulk.totalDeals > 0) {
      if (bulk.sentiment === 'POSITIVE') {
        catPos.push(`30 दिनों में ${bulk.buyCount} बल्क/ब्लॉक खरीद सौदे (शुद्ध ₹${bulk.netValueCr.toFixed(2)} करोड़) दर्ज हुए हैं`);
      } else if (bulk.sentiment === 'NEGATIVE') {
        whyAvoidParts.push(
          `बल्क/ब्लॉक डील में बिकवाली अधिक रही है (${bulk.sellCount} सेल बनाम ${bulk.buyCount} बाय, शुद्ध ₹${bulk.netValueCr.toFixed(2)} करोड़)।`
        );
      }
    } else {
      whyAvoidParts.push(`पिछले 30 दिनों में कोई NSE/BSE बल्क या ब्लॉक डील रिकॉर्ड उपलब्ध नहीं है।`);
    }
    if (annCount > 0 || newsCount > 0) {
      if (hasRiskAlert) {
        whyAvoidParts.push(`कॉर्पोरेट घोषणाओं या समाचारों में जोखिम चेतावनी दर्ज की गई है।`);
      } else {
        catPos.push(`${annCount} कॉर्पोरेट घोषणाएं और ${newsCount} ताज़ा समाचार ट्रैक किए गए हैं`);
      }
    } else {
      whyAvoidParts.push(`हालिया कॉर्पोरेट घोषणाओं या सत्यापित समाचारों का रिकॉर्ड उपलब्ध नहीं है।`);
    }
    if (catWin && catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null) {
      if (catWin.winRatePct >= 50) {
        catPos.push(
          `ऐतिहासिक कैटलिस्ट/डील के बाद +5D विन रेट ${catWin.winRatePct.toFixed(1)}% (${catWin.winCount}/${catWin.matchedEventsCount} घटनाएं, औसत ${fmtPct(catWin.avgForwardReturnPct, true)}) रहा है`
        );
      } else {
        whyAvoidParts.push(
          `ऐतिहासिक कैटलिस्ट प्रतिक्रिया कमजोर रही है — ${catWin.matchedEventsCount} घटनाओं पर +5D विन रेट ${catWin.winRatePct.toFixed(1)}% रहा।`
        );
      }
    } else {
      whyAvoidParts.push(
        `ऐतिहासिक कैटलिस्ट विन-रेट के लिए न्यूनतम 3 मैच की गई घटनाएं आवश्यक हैं (अभी ${catWin?.matchedEventsCount ?? 0}/3 उपलब्ध), इसलिए कैटलिस्ट इतिहास सीमित है।`
      );
    }
    if (catPos.length > 0) {
      whyTakeParts.push(`कैटलिस्ट स्तर पर ${catPos.join(' और ')}।`);
    }

    if (fundMissing) {
      whyAvoidParts.push(`7-पॉइंट फंडामेंटल जांच (राजस्व/लाभ वृद्धि, ROE, ROCE, ऋण/इक्विटी, ब्याज कवरेज, OCF) का सत्यापित डेटा अभी अनुपलब्ध है।`);
    } else {
      const fPos: string[] = [];
      if (revGrowth !== null && revGrowth > 10) fPos.push(`राजस्व वृद्धि ${fmtPct(revGrowth, true)}`);
      if (profGrowth !== null && profGrowth > 10) fPos.push(`लाभ वृद्धि ${fmtPct(profGrowth, true)}`);
      if (roe !== null && roe >= 15) fPos.push(`ROE ${fmtPct(roe)}`);
      if (roce !== null && roce >= 15) fPos.push(`ROCE ${fmtPct(roce)}`);
      if (debtEq !== null && debtEq <= 0.5) fPos.push(`कम ऋण (D/E ${debtEq.toFixed(2)})`);
      if (ocf !== null && ocf > 0) fPos.push(`सकारात्मक ऑपरेटिंग कैश फ्लो`);
      if (fPos.length > 0) {
        whyTakeParts.push(
          `फंडामेंटल ऑडिट में ${passCount} मानक पास हैं, जिनमें ${fPos.slice(0, 4).join(', ')} शामिल हैं।`
        );
      }
      if (failCount > 0 || blockedCount > 0 || summary.fundamentalFreshness !== 'LATEST') {
        whyAvoidParts.push(
          `फंडामेंटल ऑडिट में ${failCount} मानक फेल और ${blockedCount} अनुपलब्ध/ब्लॉक हैं (डेटा स्थिति: ${summary.fundamentalFreshness})।`
        );
      }
    }

    if (buyZoneLow !== null && buyZoneHigh !== null && stopLoss !== null && targetPrice !== null) {
      const rsText =
        summary.relativeStrengthNifty !== null
          ? `निफ्टी के मुकाबले 21D रिलेटिव स्ट्रेंथ ${fmtPct(summary.relativeStrengthNifty, true)} (${summary.niftyRsStatus}) है`
          : `निफ्टी 21D रिलेटिव स्ट्रेंथ डेटा उपलब्ध नहीं है`;
      const targetsText =
        target1Price !== null && target2Price !== null
          ? `लक्ष्य 1 ${fmtInr(target1Price)} व लक्ष्य 2 ${fmtInr(target2Price)} (1:${rewardRiskRatio ?? 2.2} R:R, अनुमानित अवधि ${holdingWindow.label})`
          : `लक्ष्य ${fmtInr(targetPrice)} (1:${rewardRiskRatio ?? 2.2} R:R)`;
      whyTakeParts.push(
        `ट्रेड प्लान के अनुसार खरीद ज़ोन ${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)} (अधिकतम चेज़ कैप ${fmtInr(maxChaseCap)}), स्टॉप-लॉस ${fmtInr(stopLoss)} और ${targetsText} है; ${rsText}।`
      );
    }
    if (skipReasonsRaw.length > 0) {
      whyAvoidParts.push(
        `सिस्टम चेतावनियाँ: ${skipReasonsRaw.map((r) => cleanSkipReason(r, 'hi')).join('; ')}।`
      );
    }

    if (whyTakeParts.length === 0) {
      whyTakeParts.push(`${symbol} (${fmtInr(refPrice)}) में अभी कोई मजबूत बुलिश तकनीकी या फंडामेंटल संकेत कन्फर्म नहीं हुआ है।`);
    }
    if (whyAvoidParts.length === 0) {
      whyAvoidParts.push(`अभी कोई बड़ा रिस्क वीटो नहीं है, लेकिन खरीद ज़ोन (${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)}) के ऊपर चेज़ न करें और स्टॉप-लॉस ${fmtInr(stopLoss)} का पालन करें।`);
    }
  } else {
    // ENGLISH
    if (summary.aboveEma21 && ema21 !== null) {
      const distText =
        distFromEma21Pct !== null
          ? ` (${fmtPct(distFromEma21Pct, true)} from EMA21 at ${fmtInr(ema21)})`
          : '';
      const stackText =
        summary.ema21AboveEma44 && summary.aboveEma200
          ? 'with EMA21, EMA44, and EMA200 stacked in a full bullish trend'
          : summary.ema21AboveEma44
            ? 'with EMA21 trending above EMA44'
            : 'though longer-term EMA44/EMA200 alignment is not yet confirmed';
      whyTakeParts.push(`${symbol} is trading at ${fmtInr(refPrice)}${distText}, ${stackText}.`);
      if (isDoNotChase) {
        whyAvoidParts.push(
          `The primary risk is extension: price (${fmtInr(refPrice)}) exceeds the Max Chase Cap of ${fmtInr(maxChaseCap)} (${fmtPct(distFromEma21Pct, true)} above EMA21), so chasing here hurts risk-to-reward and waiting for a pullback is safer.`
        );
      }
    } else {
      whyAvoidParts.push(
        `Price structure remains weak or sideways below EMA21 (${ema21 !== null ? fmtInr(ema21) : 'missing'})${ema200 !== null && summary.aboveEma200 === false ? ` and below its 200 EMA (${fmtInr(ema200)})` : ''}.`
      );
    }

    const momBits: string[] = [];
    if (rsi !== null) {
      if (rsi >= 50 && rsi <= 68) {
        momBits.push(`RSI(14) at ${rsi.toFixed(1)} sits in a constructive swing zone`);
      } else if (rsi > 68) {
        whyAvoidParts.push(`RSI(14) is elevated at ${rsi.toFixed(1)}, indicating near-term overbought risk.`);
      } else {
        whyAvoidParts.push(`RSI(14) at ${rsi.toFixed(1)} reflects muted upward momentum.`);
      }
    }
    if (rvol !== null) {
      if (rvol >= 1.2) {
        momBits.push(`relative volume (RVOL) is strong at ${fmtRatio(rvol)}`);
      } else if (rvol < 0.8) {
        whyAvoidParts.push(`RVOL is light at ${fmtRatio(rvol)}, showing limited breakout volume participation.`);
      } else {
        momBits.push(`RVOL is steady at ${fmtRatio(rvol)}`);
      }
    }
    if (baseContraction && baseContraction.status !== 'INSUFFICIENT_DATA') {
      if (
        baseContraction.status === 'DRY_UP_AND_TIGHT' ||
        baseContraction.status === 'VOLUME_DRY_UP' ||
        baseContraction.status === 'TIGHT_RANGE'
      ) {
        momBits.push(
          `recent 5D base shows contraction (${baseContraction.label}: 5D/20D vol ${fmtRatio(baseContraction.recent5dAvgVolRatio)}, 5D range ${fmtPct(baseContraction.consolidationRange5dPct)})`
        );
      }
    } else if (baseContraction?.status === 'INSUFFICIENT_DATA') {
      whyAvoidParts.push(
        `Volume dry-up and tight-range analysis lacks the full 20-session Bhavcopy baseline (${baseContraction.barsUsed}/20 bars available).`
      );
    }
    if (momBits.length > 0) {
      whyTakeParts.push(`${momBits.join(', ').replace(/^./, (c) => c.toUpperCase())}.`);
    }

    if (hasStrongDeliv && summary.delivPer !== null) {
      whyTakeParts.push(
        `Institutional delivery footprint is supportive with ${summary.delivPer.toFixed(1)}% latest delivery (5D avg ${fmtPct(summary.avgDeliv5D)}, qty ratio ${fmtRatio(summary.delivQtyRatio)}) and ${summary.dailyGt60Count} high-delivery (>60%) sessions over 30 days.`
      );
    } else if (delivMissing) {
      whyAvoidParts.push(`Latest Bhavcopy delivery data is pending, leaving accumulation strength unverified.`);
    } else {
      whyAvoidParts.push(
        `Delivery backing is soft (latest ${fmtPct(summary.delivPer)}, 5D avg ${fmtPct(summary.avgDeliv5D)}) and did not qualify for 5D A/B accumulation.`
      );
    }
    if (summary.upDownVolRatio10d !== null && summary.upDownVolRatio10d < 1.0) {
      whyAvoidParts.push(
        `The 10-day Up/Down volume ratio of ${fmtRatio(summary.upDownVolRatio10d)} points to subtle distribution pressure.`
      );
    }

    const catPos: string[] = [];
    if (bulk && bulk.totalDeals > 0) {
      if (bulk.sentiment === 'POSITIVE') {
        catPos.push(`${bulk.buyCount} bulk/block buy deals (net ₹${bulk.netValueCr.toFixed(2)} Cr) in the past 30 days`);
      } else if (bulk.sentiment === 'NEGATIVE') {
        whyAvoidParts.push(
          `Bulk/block deal flow skews negative (${bulk.sellCount} sell vs ${bulk.buyCount} buy deals, net ₹${bulk.netValueCr.toFixed(2)} Cr).`
        );
      }
    } else {
      whyAvoidParts.push(`No NSE/BSE bulk or block deal records were found in the trailing 30-day archive.`);
    }
    if (annCount > 0 || newsCount > 0) {
      if (hasRiskAlert) {
        whyAvoidParts.push(
          `Corporate announcements or news flagged a risk alert (${catalystData?.rejectionReasons?.join(', ') || 'catalyst caution'}).`
        );
      } else {
        catPos.push(`${annCount} corporate announcements and ${newsCount} recent news items tracked`);
      }
    } else {
      whyAvoidParts.push(`No recent corporate announcements or verified news items are currently on record.`);
    }
    if (catWin && catWin.status === 'ELIGIBLE' && catWin.winRatePct !== null) {
      if (catWin.winRatePct >= 50) {
        catPos.push(
          `a ${catWin.winRatePct.toFixed(1)}% +5D win rate across ${catWin.matchedEventsCount} matched catalyst/deal events (avg ${fmtPct(catWin.avgForwardReturnPct, true)})`
        );
      } else {
        whyAvoidParts.push(
          `Historical catalyst reaction has been mixed (${catWin.winRatePct.toFixed(1)}% +5D win rate across ${catWin.matchedEventsCount} matched events, avg ${fmtPct(catWin.avgForwardReturnPct, true)}).`
        );
      }
    } else {
      whyAvoidParts.push(
        `Historical catalyst win-rate cannot be computed reliably yet because matched Bhavcopy events (${catWin?.matchedEventsCount ?? 0}/3) are below the 3-event minimum threshold.`
      );
    }
    if (catPos.length > 0) {
      whyTakeParts.push(`On the catalyst front, the stock shows ${catPos.join(' along with ')}.`);
    }

    if (fundMissing) {
      whyAvoidParts.push(
        `Verified 7-metric fundamental filing data (Revenue/Profit growth, ROE, ROCE, Debt/Equity, Interest Coverage, Operating Cash Flow) is currently missing.`
      );
    } else {
      const fPos: string[] = [];
      if (revGrowth !== null && revGrowth > 10) fPos.push(`revenue growth ${fmtPct(revGrowth, true)}`);
      if (profGrowth !== null && profGrowth > 10) fPos.push(`profit growth ${fmtPct(profGrowth, true)}`);
      if (roe !== null && roe >= 15) fPos.push(`ROE ${fmtPct(roe)}`);
      if (roce !== null && roce >= 15) fPos.push(`ROCE ${fmtPct(roce)}`);
      if (debtEq !== null && debtEq <= 0.5) fPos.push(`low leverage (D/E ${debtEq.toFixed(2)})`);
      if (ocf !== null && ocf > 0) fPos.push(`positive operating cash flow`);
      if (fPos.length > 0) {
        whyTakeParts.push(
          `Fundamentally, ${passCount} audit checks pass (${fPos.slice(0, 4).join(', ')}) on ${fundamentals?.reportingBasis || 'reported'} filings.`
        );
      }
      if (failCount > 0 || blockedCount > 0 || summary.fundamentalFreshness !== 'LATEST') {
        whyAvoidParts.push(
          `The fundamental audit records ${failCount} failed and ${blockedCount} blocked/missing checks (freshness: ${summary.fundamentalFreshness}, D/E ${debtEq !== null ? debtEq.toFixed(2) : 'N/A'}, Interest Cov ${intCov !== null ? intCov.toFixed(1) + 'x' : 'N/A'}).`
        );
      }
    }

    if (buyZoneLow !== null && buyZoneHigh !== null && stopLoss !== null && targetPrice !== null) {
      const rsText =
        summary.relativeStrengthNifty !== null
          ? `21D Relative Strength vs Nifty is ${summary.niftyRsStatus?.toLowerCase()} (${fmtPct(summary.relativeStrengthNifty, true)})`
          : `21D Nifty Relative Strength data is unavailable`;
      const targetsText =
        target1Price !== null && target2Price !== null
          ? `Target 1 at ${fmtInr(target1Price)} and Target 2 at ${fmtInr(target2Price)} (1:${rewardRiskRatio ?? 2.2} R:R, est. hold ${holdingWindow.label})`
          : `Target at ${fmtInr(targetPrice)} (1:${rewardRiskRatio ?? 2.2} R:R)`;
      whyTakeParts.push(
        `For execution, the no-chase Buy Zone sits at ${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)} (Max Chase Cap ${fmtInr(maxChaseCap)}) with Stop-Loss at ${fmtInr(stopLoss)} and ${targetsText}; ${rsText}.`
      );
    }
    if (skipReasonsRaw.length > 0) {
      whyAvoidParts.push(
        `Risk flags to respect: ${skipReasonsRaw.map((r) => cleanSkipReason(r, 'en')).join('; ')}.`
      );
    } else if (summary.marketSectorAlignment === 'COUNTER_TREND') {
      whyAvoidParts.push(`Market and sector alignment is counter-trend, warranting strict risk sizing.`);
    }

    if (whyTakeParts.length === 0) {
      whyTakeParts.push(`No strong technical or fundamental buy trigger is confirmed for ${symbol} at ${fmtInr(refPrice)} yet.`);
    }
    if (whyAvoidParts.length === 0) {
      whyAvoidParts.push(`No hard engine veto is active, though entries should stay inside the Buy Zone (${fmtInr(buyZoneLow)}–${fmtInr(buyZoneHigh)}) with a strict Stop-Loss at ${fmtInr(stopLoss)}.`);
    }
  }

  const titles: Record<DecisionBriefLanguage, { take: string; avoid: string; dataNote: string }> = {
    hinglish: {
      take: 'Kyon Lein (Why Take)',
      avoid: 'Kyon Avoid Karein (Why Avoid)',
      dataNote:
        'Sirf verified NSE Bhavcopy, filing audit, aur available catalyst cache par aadharit — missing data ko assume nahi kiya gaya hai.',
    },
    hi: {
      take: 'क्यों खरीदें (Why Take)',
      avoid: 'क्यों बचें (Why Avoid)',
      dataNote:
        'केवल सत्यापित NSE भावकॉपी, फाइलिंग ऑडिट और उपलब्ध कैटलिस्ट डेटा पर आधारित — अनुपलब्ध डेटा का अनुमान नहीं लगाया गया है।',
    },
    en: {
      take: 'Why Take (Bullish Case & Execution)',
      avoid: 'Why Avoid (Risks & Missing Data)',
      dataNote:
        'Built strictly from verified NSE Bhavcopy, filing audit, and available catalyst records — missing data is never fabricated.',
    },
  };

  return {
    symbol,
    companyName,
    language,
    verdictBadge,
    verdictLabel: verdictLabels[verdictBadge][language],
    whyTakeTitle: titles[language].take,
    whyTakeParagraph: whyTakeParts.join(' '),
    whyAvoidTitle: titles[language].avoid,
    whyAvoidParagraph: whyAvoidParts.join(' '),
    tradePlanSummary: {
      closePrice: refPrice,
      buyZoneLow,
      buyZoneHigh,
      maxChaseCap,
      isDoNotChase,
      stopLoss,
      targetPrice,
      rewardRiskRatio,
      target1Price,
      target1RewardRisk: actionPlan.target1RewardRisk,
      target2Price,
      target2RewardRisk: actionPlan.target2RewardRisk,
      holdingWindow,
      distFromEma21Pct,
    },
    dataCompletenessNote: titles[language].dataNote,
  };
}
