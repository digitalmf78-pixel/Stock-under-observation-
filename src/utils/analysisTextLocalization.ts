import type { RecommendedStockPick } from '../types/trading';
import type { AppLanguage } from './appLanguage';

export function localizeRecommendedPicksUi(lang: AppLanguage) {
  if (lang === 'hi') {
    return {
      title: 'ऑल-फ़िल्टर पसंदीदा स्टॉक्स और रिसर्च विश्लेषण',
      subtitle:
        'हर सेशन में बेस्ट कॉनफ्लुएंस स्टॉक्स अपने आप चुने जाते हैं — पेपर पोर्टफोलियो में लॉक करने के लिए Paper BUY दबाएँ।',
      rerun: 'दोबारा स्कैन चलाएँ',
      analyzing: 'जांच हो रही है...',
      allPass: 'सभी शर्तें पास (ALL PASS)',
      highWatch: 'मजबूत वॉचलिस्ट (WATCH)',
      fundamentalsLabel: 'फंडामेंटल्स और वैल्यू:',
      technicalLabel: 'टेक्निकल सेटअप:',
      macroLabel: 'मैक्रो और न्यूज़:',
      riskPlanLabel: 'रिस्क प्लान:',
      deepDive: 'पूरा चार्ट/विश्लेषण',
      paperBuy: 'पेपर BUY',
      buying: 'खरीद रहे...',
      noData: 'अभी तक कोई कॉनफ्लुएंस स्टॉक नहीं मिला।',
    };
  }
  if (lang === 'hinglish') {
    return {
      title: 'All-Filter Recommended Stocks & Analysis',
      subtitle:
        'Har session mein strong confluence stocks automatically filter hote hain — Paper Portfolio mein add karne ke liye Paper BUY dabayein.',
      rerun: 'Re-Run Scan',
      analyzing: 'Analyze ho raha hai...',
      allPass: 'ALL FILTERS PASS (Best)',
      highWatch: 'HIGH CONFLUENCE WATCH',
      fundamentalsLabel: 'Fundamentals & Value:',
      technicalLabel: 'Technical Setup:',
      macroLabel: 'Macro & News:',
      riskPlanLabel: 'Risk Plan:',
      deepDive: 'Full Analysis',
      paperBuy: 'Paper BUY',
      buying: 'Kharid rahe...',
      noData: 'Abhi koi confluence recommendation generate nahi hui hai.',
    };
  }
  return {
    title: 'All-Filter Recommended Stocks & Open-Source Research Analysis',
    subtitle:
      'Daily scanner picks refresh dynamically each session — click Paper BUY to lock any stock into your permanent Paper Portfolio below until you explicitly Exit.',
    rerun: 'Re-Run All-Filter Picks',
    analyzing: 'Analyzing Universe...',
    allPass: 'ALL FILTERS PASS',
    highWatch: 'HIGH CONFLUENCE WATCH',
    fundamentalsLabel: 'Fundamentals & Value:',
    technicalLabel: 'Technical Setup:',
    macroLabel: 'Macro & News:',
    riskPlanLabel: 'Risk Plan:',
    deepDive: 'Deep-Dive',
    paperBuy: 'Paper BUY',
    buying: 'Buying...',
    noData: 'No confluence recommendations generated yet.',
  };
}

export function localizeRecommendedPickBrief(
  pick: RecommendedStockPick,
  lang: AppLanguage
): {
  headline: string;
  fundamentalVerdict: string;
  technicalSetup: string;
  macroNewsContext: string;
  riskPlan: string;
  dataGaps: string;
} {
  if (lang === 'en') {
    return pick.aiResearchBrief;
  }

  const b = pick.aiResearchBrief;
  const eod = pick.eodClose.toFixed(2);
  const sl = pick.stopLoss.toFixed(2);
  const tgt = pick.target15Pct.toFixed(2);

  if (lang === 'hi') {
    return {
      headline: `${pick.symbol} (${pick.sector}) — स्कोर ${pick.confluenceScore}/100 · बोट ${pick.botScore}/100`,
      fundamentalVerdict: b.fundamentalVerdict
        .replace(/Hard Reject PASS/gi, 'फंडामेंटल हार्ड रिजेक्ट पास')
        .replace(/Hard Reject FAIL/gi, 'फंडामेंटल जांच फेल')
        .replace(/Piotroski/gi, 'पियोट्रोस्की स्कोर')
        .replace(/Debt-Free/gi, 'कर्ज़-मुक्त')
        .replace(/Strong/gi, 'मजबूत'),
      technicalSetup: b.technicalSetup
        .replace(/Above EMA21/gi, 'EMA21 से ऊपर')
        .replace(/Below EMA21/gi, 'EMA21 से नीचे')
        .replace(/Breakout/gi, 'ब्रेकआउट')
        .replace(/Pullback/gi, 'पुलबैक')
        .replace(/Delivery/gi, 'डिलीवरी'),
      macroNewsContext: b.macroNewsContext
        .replace(/Neutral/gi, 'न्यूट्रल / सामान्य')
        .replace(/Tailwind/gi, 'सकारात्मक सहारा')
        .replace(/Headwind/gi, 'दबाव / सावधानी'),
      riskPlan: `एंट्री ₹${eod} के आसपास · स्टॉप-लॉस ₹${sl} · टारगेट ₹${tgt}`,
      dataGaps: b.dataGaps || 'कोई डेटा कमी नहीं',
    };
  }

  return {
    headline: `${pick.symbol} (${pick.sector}) — Confluence ${pick.confluenceScore}/100 · Bot ${pick.botScore}/100`,
    fundamentalVerdict: b.fundamentalVerdict
      .replace(/Hard Reject PASS/gi, 'Fundamental Checks PASS')
      .replace(/Hard Reject FAIL/gi, 'Fundamental Check FAIL'),
    technicalSetup: b.technicalSetup
      .replace(/Above EMA21/gi, 'EMA21 ke upar')
      .replace(/Below EMA21/gi, 'EMA21 ke neeche'),
    macroNewsContext: b.macroNewsContext
      .replace(/Neutral/gi, 'Neutral / Normal')
      .replace(/Tailwind/gi, 'Positive Tailwind')
      .replace(/Headwind/gi, 'Dabav / Savdhani'),
    riskPlan: `Entry ₹${eod} ke paas · Stop-Loss ₹${sl} · Target ₹${tgt}`,
    dataGaps: b.dataGaps || 'Data complete hai',
  };
}

export function localizeFootprintUi(lang: AppLanguage) {
  if (lang === 'hi') {
    return {
      selectedTitle: 'चुने गए फाइनल स्टॉक्स',
      selectedDesc: 'सभी कड़े नियमों पर खरे — पक्की पोजीशन साइजिंग के साथ',
      earlyTitle: 'शुरुआती एक्यूमुलेशन',
      earlyDesc: 'चुपचाप बड़ी डिलीवरी खरीदारी (ब्रेकआउट से पहले)',
      swingTitle: 'पक्का स्विंग ब्रेकआउट',
      swingDesc: 'रेजिस्टेंस ब्रेकआउट, तेज़ RVOL और रीटेस्ट कन्फर्मेशन',
      trapTitle: 'डिस्ट्रीब्यूशन / ट्रैप',
      trapDesc: 'फेल ब्रेकआउट और ऊँचा जोखिम (बचें)',
      allTitle: 'सभी स्कैन किए स्टॉक्स',
      allDesc: 'पूरे स्कैन यूनिवर्स का रिकॉर्ड',
      entrySlTarget: 'एंट्री / स्टॉप / टारगेट 1 / टारगेट 2',
      breakdownTitle: '100-पॉइंट स्कोर विश्लेषण और ट्रेड प्लान',
      liquidity: 'लिक्विडिटी (तरलता)',
      priceStructure: 'प्राइस स्ट्रक्चर',
      volumeConf: 'वॉल्यूम पुष्टि',
      delivAccum: 'डिलीवरी और जमाव',
      bigPlayer: 'बड़े खिलाड़ियों के निशान',
      relStrength: 'निफ्टी से तुलना (RS)',
      breakoutRetest: 'ब्रेकआउट व रीटेस्ट',
      riskFund: 'रिस्क व फंडामेंटल',
      delivTitle: 'डिलीवरी A/B पात्रता (पिछले 5 NSE सेशन)',
      pass5d: 'A · 5-दिन औसत ≥60%:',
      passEveryDay: 'B · हर दिन ≥60%:',
      avg5d: '5-दिन औसत:',
      evidenceTitle: 'डेटा प्रमाण और स्रोत (Evidence)',
      paperBuy: 'पेपर BUY',
      buying: 'खरीद रहे...',
      chart: 'चार्ट',
    };
  }
  if (lang === 'hinglish') {
    return {
      selectedTitle: 'Selected Final Candidates',
      selectedDesc: 'Sabhi strict checks pass — Ready position size ke sath',
      earlyTitle: 'Early Accumulation (Shuruati Kharidari)',
      earlyDesc: 'Chupchap badi delivery jama ho rahi hai (Breakout se pehle)',
      swingTitle: 'Confirmed Swing Breakout',
      swingDesc: 'Resistance breakout, high RVOL aur retest confirm',
      trapTitle: 'Distribution / Trap (Bachein)',
      trapDesc: 'Failed breakout aur high risk — door rahein',
      allTitle: 'All Scanned Stocks',
      allDesc: 'Poore scan universe ka record',
      entrySlTarget: 'Entry / SL / Target 1 / Target 2',
      breakdownTitle: '100-Point Score Breakdown aur Trade Plan',
      liquidity: 'Liquidity (Turnover)',
      priceStructure: 'Price Structure',
      volumeConf: 'Volume Confirmation',
      delivAccum: 'Delivery & Accumulation',
      bigPlayer: 'Big Player Footprint',
      relStrength: 'Nifty se Taqat (RS)',
      breakoutRetest: 'Breakout & Retest',
      riskFund: 'Risk & Fundamentals',
      delivTitle: 'Delivery A/B Eligibility (Pichle 5 NSE Sessions)',
      pass5d: 'A · 5D Average ≥60%:',
      passEveryDay: 'B · Har Din ≥60%:',
      avg5d: '5D Average:',
      evidenceTitle: 'Data Saboot & Source (Evidence)',
      paperBuy: 'Paper BUY',
      buying: 'Kharid rahe...',
      chart: 'Chart',
    };
  }
  return {
    selectedTitle: 'Selected Final',
    selectedDesc: 'Strict qualifying picks with sized positions',
    earlyTitle: 'Early Accumulation',
    earlyDesc: 'Quiet institutional absorption, high delivery, before breakout.',
    swingTitle: 'Confirmed Swing',
    swingDesc: 'Resistance breakout, strong RVOL, retest confirmation.',
    trapTitle: 'Distribution / Trap',
    trapDesc: 'Failed breakouts, distribution days, high risk.',
    allTitle: 'All Scanned',
    allDesc: 'Complete scan universe records.',
    entrySlTarget: 'Entry / Stop / T1 / T2',
    breakdownTitle: '100-Point Scoring Breakdown & Execution Plan',
    liquidity: 'Liquidity Engine',
    priceStructure: 'Price Structure',
    volumeConf: 'Volume Confirmation',
    delivAccum: 'Delivery & Accumulation',
    bigPlayer: 'Big Player Footprint',
    relStrength: 'Relative Strength',
    breakoutRetest: 'Breakout & Retest',
    riskFund: 'Risk & Fundamentals',
    delivTitle: 'Delivery A/B Eligibility (Latest 5 NSE Sessions)',
    pass5d: 'A · 5D Average ≥60%:',
    passEveryDay: 'B · Every Day ≥60%:',
    avg5d: '5D Average:',
    evidenceTitle: 'Evidence & Data Provenance',
    paperBuy: 'Paper BUY',
    buying: 'Buying...',
    chart: 'Chart',
  };
}

export function localizeBotVerdict(verdict: string, lang: AppLanguage): string {
  if (lang === 'en') return verdict;
  const v = verdict.toUpperCase();
  if (lang === 'hi') {
    if (v.includes('STRONG BUY')) return 'मजबूत खरीद (STRONG BUY)';
    if (v.includes('BUY 75')) return 'खरीदें 75% (BUY)';
    if (v.includes('BUY 50')) return 'खरीदें 50% (BUY)';
    if (v.includes('WATCH')) return 'वॉचलिस्ट (नज़र रखें)';
    if (v.includes('AVOID')) return 'बचें (AVOID)';
    return verdict;
  }
  if (v.includes('STRONG BUY')) return 'STRONG BUY (Mazboot)';
  if (v.includes('BUY 75')) return 'BUY 75% (Acha Setup)';
  if (v.includes('BUY 50')) return 'BUY 50% (Halki Entry)';
  if (v.includes('WATCH')) return 'WATCHLIST (Nazar Rakhein)';
  if (v.includes('AVOID')) return 'AVOID (Door Rahein)';
  return verdict;
}
