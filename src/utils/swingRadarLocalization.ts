import type {
  SwingRadarActionStance,
  SwingRadarItem,
  SwingRadarSetupType,
  SwingRadarSummary,
} from '../types/trading';
import type { AppLanguage } from './appLanguage';

export function getSwingRadarUiStrings(lang: AppLanguage) {
  if (lang === 'hi') {
    return {
      title: 'मेरा स्विंग रडार (My Swing Radar)',
      subtitle:
        '0 से 10 हाई-कन्विक्शन सेटअप · 2–6 सप्ताह होल्डिंग · सेक्टर और मजबूत फंडामेंटल जांच · रोज़ाना का शोर नहीं',
      refresh: 'रिफ्रेश',
      regimeBannerTitle: 'लाइव मार्केट रेजीम (बाज़ार का माहौल)',
      indiaVix: 'इंडिया VIX (डर सूचकांक)',
      vixHigh: '⚠️ ज़्यादा जोखिम (>20)',
      vixNormal: 'सामान्य / नियंत्रित (≤20)',
      brentCrude: 'ब्रेंट क्रूड ऑयल',
      crudeSevere: '⚠️ गंभीर जोखिम (>105)',
      crudeCaution: 'सावधानी (95–105)',
      crudeManageable: 'नियंत्रित (<95)',
      usdInr: 'USD / INR (रुपया)',
      stable: 'स्थिर',
      dxyIndex: 'DXY (डॉलर इंडेक्स)',
      dxyRisk: 'FII बिकवाली का दबाव',
      dxySupportive: 'सहायक / न्यूट्रल',
      nifty1m: 'NIFTY 50 (1 महीना)',
      aboveEma20: 'EMA20 से ऊपर',
      belowEma20: 'EMA20 से नीचे',
      nseBreadth: 'NSE मार्केट ब्रेड्थ',
      stocksAboveEma21: 'स्टॉक्स > EMA21',
      stocksAbove200Dma: 'स्टॉक्स > 200-DMA',
      geoMatrixTitle: 'ग्लोबल और क्रूड सेक्टर असर:',
      headwindLabel: 'दबाव वाले सेक्टर (कच्चे माल / क्रूड महँगा होने से असर):',
      noActiveHeadwindSectors: 'कोई बड़ा मैक्रो सेक्टर दबाव सक्रिय नहीं',
      tailwindLabel: 'मज़बूत / डिफेंसिव सेक्टर (फायदे में):',
      noActiveTailwindSectors: 'स्टॉक-आधारित चयन (मैक्रो सामान्य)',
      geoAlertActive: 'ग्लोबल अलर्ट सक्रिय:',
      searchPlaceholder: 'स्टॉक नाम, कंपनी या सेक्टर खोजें...',
      portfolioSizeLabel: 'पोर्टफोलियो साइज (1% रिस्क नियम):',
      marketCap: 'मार्केट कैप:',
      allCaps: 'सभी कैप',
      largeCap: 'लार्ज कैप',
      midCap: 'मिड कैप',
      smallCap: 'स्मॉल कैप',
      setupLabel: 'सेटअप प्रकार:',
      allSetups: 'सभी सेटअप',
      pullbackOpt: 'पुलबैक (EMA21)',
      uturnOpt: 'यू-टर्न बॉटम',
      breakoutOpt: 'बेस ब्रेकआउट',
      actionLabel: 'एक्शन स्थिति:',
      allActions: 'सभी',
      buyInZoneOpt: 'बाय ज़ोन में (Buy)',
      waitPullbackOpt: 'पुलबैक का इंतज़ार',
      doNotChaseOpt: 'पीछा न करें (Chase Risk)',
      resultRiskOpt: 'रिज़ल्ट रिस्क (सावधान)',
      liquidUniverse: 'लिक्विड स्टॉक्स:',
      uniqueMatches: 'फ़िल्टर में अलग स्टॉक्स',
      overlapNote: 'एक स्टॉक कई सेटअप में आ सकता है',
      strongFundamentalPass: 'मजबूत फंडामेंटल पास:',
      activeCandidates: 'सक्रिय मौके:',
      preEarningsAvoided: 'रिज़ल्ट के पहले के रिस्क रोके गए',
      loadingTitle: 'लिक्विड स्विंग स्टॉक्स की जांच हो रही है...',
      loadingSub: 'मजबूत फंडामेंटल, पुलबैक, यू-टर्न और कॉर्पोरेट घोषणाओं की जांच जारी',
      unableToLoad: 'स्विंग रडार लोड नहीं हो सका',
      retry: 'फिर से कोशिश करें',
      zeroNoiseTitle: 'कोई शोर नहीं · पूंजी सुरक्षित (Zero Noise)',
      zeroNoiseDesc:
        'अभी कोई भी स्टॉक कड़े फंडामेंटल + सही एंट्री सेटअप शर्तों पर खरा नहीं उतरा है। समझदार ट्रेडर सिर्फ़ पक्के मौके पर ही एंट्री लेता है।',
      clearFilters: 'फ़िल्टर हटाएँ',
      setupLogicLabel: 'सेटअप का कारण:',
      rationaleLabel: 'सलाह:',
      fundamentalsLabel: 'फंडामेंटल्स:',
      exemptBank: 'छूट (बैंक/फाइनेंस)',
      exempt: 'छूट',
      debtFree: 'कर्ज़-मुक्त (Debt-Free)',
      priceVolumeLabel: 'कीमत और वॉल्यूम:',
      delivExpansion: 'डिलीवरी उछाल:',
      distanceEma21: 'EMA21 से दूरी:',
      exactPlanTitle: 'सटीक स्विंग ट्रेड प्लान (1% रिस्क मॉडल —',
      holdingHorizonLabel: 'होल्डिंग समय:',
      holdingWindowValue: '2–6 सप्ताह (शांत स्विंग)',
      entryZone: 'एंट्री ज़ोन',
      ideal: 'सही कीमत:',
      stopLoss: 'स्टॉप-लॉस (SL)',
      riskPerShare: 'रिस्क/शेयर:',
      target1: 'टारगेट 1 (1:2)',
      target2: 'टारगेट 2 (1:3)',
      target3: 'टारगेट 3 (1:4.5)',
      reward2: '+2R मुनाफ़ा',
      reward3: '+3R मुनाफ़ा',
      reward45: '+4.5R बड़ा टारगेट',
      riskQty: '1% रिस्क मात्रा',
      shares: 'शेयर',
      maxRiskNote: '1% अधिकतम रिस्क',
      capitalReq: 'ज़रूरी पूंजी',
      maxPosNote: 'अधिकतम 25% हिस्सा',
      pyramidingLabel: 'पिरामिडिंग / शेयर बढ़ाने का नियम:',
      catalystLabel: 'पॉज़िटिव खबर:',
      positiveNewsLabel: 'मुख्य खबर:',
      alertLabel: 'चेतावनी:',
      adjustRiskSizer: 'रिस्क कैलकुलेटर में सेट करें',
      paperTrade: 'पेपर ट्रेड',
      buying: 'खरीद रहे...',
      viewChart: 'कैंडलस्टिक चार्ट देखें',
      copyPlan: 'ट्रेड प्लान कॉपी करें',
      dismiss: 'बंद करें',
      paperTradeOkPrefix: 'का पेपर ट्रेड पोर्टफोलियो में जुड़ गया!',
      paperTradeErrPrefix: 'पेपर ट्रेड त्रुटि:',
      cashProtectionQtyNote: '0 शेयर (कैश सुरक्षा मोड)',
      regimeScaleTag: 'रेजीम साइज़',
      delivCatAB: 'A+B मजबूत',
      delivCatA: 'कैटेगरी A',
      delivCatB: 'कैटेगरी B',
      delivCatOther: 'सामान्य',
      customCapitalPlaceholder: 'कस्टम ₹ (जैसे 300000)',
      riskPctLabel: 'रिस्क / ट्रेड:',
      exactPlanRiskPrefix: 'रिस्क मॉडल —',
      checkLiveQuotes: 'लाइव भाव जांचें',
      checkingLive: 'लाइव जांच जारी...',
      liveUpdatedLabel: 'भाव की जाँच',
      liveCmpLabel: 'लाइव CMP:',
      stillInBuyZone: 'बाय ज़ोन में है ✅',
      aboveBuyZone: 'बाय ज़ोन से ऊपर ⚠️',
      belowBuyZone: 'एंट्री ज़ोन से नीचे',
      liveUnavailable: 'लाइव भाव उपलब्ध नहीं',
      addWatchlist: 'वॉचलिस्ट में जोड़ें',
      inWatchlist: 'वॉचलिस्ट में जुड़ा है',
      setupStatsTitle: 'पिछला ऐतिहासिक 10-दिन बैकटेस्ट (असली डेटा):',
      samplesShort: 'सैंपल',
      winRateLabel: 'जीत दर (10D):',
      avgRet10dLabel: 'औसत 10D रिटर्न:',
      insufficientData: 'कम डेटा (<3)',
      catalystWinLabel: 'खबर/कैटलिस्ट जीत:',
      weeklyLabel: 'साप्ताहिक चार्ट:',
      weeklyEma20Label: 'वीकली EMA20:',
      sectorRankLabel: 'सेक्टर रैंक:',
      sectorLeaderTag: '🏆 सेक्टर लीडर',
      rs1mShort: '1M vs निफ्टी:',
      rs3mShort: '3M vs निफ्टी:',
      vcpBadgeLabel: '⚡ VCP टाइट बेस',
      insideBarsLabel: 'इनसाइड बार:',
      dualSetupLabel: 'दूसरा सेटअप:',
      ownershipLabel: 'होल्डिंग (QoQ):',
      promoterShort: 'प्रमोटर',
      fiiShort: 'FII',
      diiShort: 'DII',
      mfShort: 'MF',
      exitPlaybookTitle: '3-स्टेज मुनाफ़ा बुकिंग और ट्रेलिंग स्टॉप-लॉस प्लान:',
      stageWord: 'स्टेज',
      sellWord: 'बेचें',
      trailSlToWord: 'SL ऊपर लाएँ →',
      newsAnnouncementsBtn: 'ताज़ा खबरें व BSE सूचनाएँ',
      hideNewsBtn: 'खबरें छिपाएँ',
      noRecentNews: 'हाल की कोई बड़ी खबर या BSE सूचना नहीं मिली।',
      kindAnnouncement: 'BSE सूचना',
      kindNews: 'खबर',
      kindBulkDeal: 'बल्क डील',
      confidenceLabel: 'स्कोर',
      hybridBottomBadge: '⚡ हाइब्रिड बॉटम संचय (वैल्यू + डिलीवरी)',
      hybridTopBadge: '⚠️ फंडामेंटल पीक चेतावनी (महँगा स्टॉक)',
      deepValueBadge: 'डीप वैल्यू सपोर्ट',
      fairValueBadge: 'उचित मूल्य (Fair Value)',
      overvaluedBadge: 'ओवरवैल्यूड पीक (महँगा)',
    };
  }

  if (lang === 'hinglish') {
    return {
      title: 'My Swing Radar (स्विंग रडार)',
      subtitle:
        '0 se 10 High-Conviction Setups · 2–6 Hafte Holding · Strong Fundamentals · Roz-Roz ka Noise Nahi',
      refresh: 'Refresh',
      regimeBannerTitle: 'Live Market Regime (Bazaar ka Mahaul)',
      indiaVix: 'India VIX (Dar Index)',
      vixHigh: '⚠️ High Risk (>20)',
      vixNormal: 'Normal / manageable (≤20)',
      brentCrude: 'Brent Crude Oil',
      crudeSevere: '⚠️ Heavy Risk (>105)',
      crudeCaution: 'Savdhani (95–105)',
      crudeManageable: 'Control Mein (<95)',
      usdInr: 'USD / INR (Rupiya)',
      stable: 'Stable (Sthir)',
      dxyIndex: 'DXY (Dollar Index)',
      dxyRisk: 'FII Bikwali ka Dabav',
      dxySupportive: 'Supportive / Neutral',
      nifty1m: 'NIFTY 50 (1 Mahina)',
      aboveEma20: 'EMA20 se Upar',
      belowEma20: 'EMA20 se Neeche',
      nseBreadth: 'NSE Market Breadth',
      stocksAboveEma21: 'Stocks > EMA21',
      stocksAbove200Dma: 'Stocks > 200-DMA',
      geoMatrixTitle: 'Global & Crude Sector Asar:',
      headwindLabel: 'Dabav Wale Sectors (Crude/Raw Material Asar):',
      noActiveHeadwindSectors: 'Koi active macro headwind sector nahi',
      tailwindLabel: 'Strong / Defensive Sectors (Fayde Mein):',
      noActiveTailwindSectors: 'Stock-specific selection (Macro normal)',
      geoAlertActive: 'Global Alert Active:',
      searchPlaceholder: 'Stock naam, company ya sector search karein...',
      portfolioSizeLabel: 'Portfolio Size (1% Risk Rule):',
      marketCap: 'Market Cap:',
      allCaps: 'Sabhi Caps',
      largeCap: 'Large Cap',
      midCap: 'Mid Cap',
      smallCap: 'Small Cap',
      setupLabel: 'Setup Type:',
      allSetups: 'Sabhi Setups',
      pullbackOpt: 'Pullback (EMA21)',
      uturnOpt: 'U-Turn Bottom',
      breakoutOpt: 'Base Breakout',
      actionLabel: 'Action Stance:',
      allActions: 'Sabhi',
      buyInZoneOpt: 'Buy Zone Mein',
      waitPullbackOpt: 'Pullback ka Wait',
      doNotChaseOpt: 'Chase Na Karein',
      resultRiskOpt: 'Result Risk Wait',
      liquidUniverse: 'Liquid Stocks:',
      uniqueMatches: 'Filtered stocks',
      overlapNote: 'Ek stock multiple setups mein aa sakta hai',
      strongFundamentalPass: 'Strong Fundamental Pass:',
      activeCandidates: 'Active Mauke:',
      preEarningsAvoided: 'Result se pehle ke Traps Roke Gaye',
      loadingTitle: 'Liquid Swing Stocks check ho rahe hain...',
      loadingSub: 'Strong Fundamentals, Pullback, U-Turn aur News/Announcements scan ho rahe hain',
      unableToLoad: 'Swing Radar load nahi ho paya',
      retry: 'Dobara Try Karein',
      zeroNoiseTitle: 'Zero Noise · Capital Surakshit (Cash Safe)',
      zeroNoiseDesc:
        'Abhi koi bhi stock strict Strong Fundamental + Sahi Entry Setup sharton par pass nahi hua hai. Shant trader tabhi entry leta hai jab jeetne ke chances sabse zyada hon.',
      clearFilters: 'Filters Hatayein',
      setupLogicLabel: 'Setup ka Logic:',
      rationaleLabel: 'Action Salah:',
      fundamentalsLabel: 'Fundamentals:',
      exemptBank: 'Exempt (Bank/Finance)',
      exempt: 'Exempt',
      debtFree: 'Karz-Mukt (Debt-Free)',
      priceVolumeLabel: 'Price & Volume:',
      delivExpansion: 'Delivery Badhotri:',
      distanceEma21: 'EMA21 se Doori:',
      exactPlanTitle: 'Sateek Swing Trade Plan (1% Risk Model —',
      holdingHorizonLabel: 'Holding Samay:',
      holdingWindowValue: '2–6 Hafte (Shant Swing)',
      entryZone: 'Entry Zone (Kharidi)',
      ideal: 'Sahi Bhav:',
      stopLoss: 'Stop-Loss (SL)',
      riskPerShare: 'Risk/Share:',
      target1: 'Target 1 (1:2)',
      target2: 'Target 2 (1:3)',
      target3: 'Target 3 (1:4.5)',
      reward2: '+2R Munafa',
      reward3: '+3R Munafa',
      reward45: '+4.5R Bada Target',
      riskQty: '1% Risk Qty',
      shares: 'shares',
      maxRiskNote: '1% Max Risk',
      capitalReq: 'Lagane Wali Poonji',
      maxPosNote: 'Max 25% Hissa',
      pyramidingLabel: 'Pyramiding / Quantity Badhane ka Niyam:',
      catalystLabel: 'Positive Khabar:',
      positiveNewsLabel: 'News Highlight:',
      alertLabel: 'Savdhani Alert:',
      adjustRiskSizer: 'Risk Calculator mein Set Karein',
      paperTrade: 'Paper Trade',
      buying: 'Kharid rahe...',
      viewChart: 'Candlestick Chart Dekhein',
      copyPlan: 'Trade Plan Copy Karein',
      dismiss: 'Band Karein',
      paperTradeOkPrefix: 'ka Paper Trade portfolio mein add ho gaya!',
      paperTradeErrPrefix: 'Paper Trade error:',
      cashProtectionQtyNote: '0 shares (Cash Protection Mode)',
      regimeScaleTag: 'Regime Size',
      delivCatAB: 'A+B Strong',
      delivCatA: 'Category A',
      delivCatB: 'Category B',
      delivCatOther: 'Normal',
      customCapitalPlaceholder: 'Custom ₹ (e.g. 300000)',
      riskPctLabel: 'Risk / Trade:',
      exactPlanRiskPrefix: 'Risk Model —',
      checkLiveQuotes: 'Live Bhav Check',
      checkingLive: 'Live Check ho raha...',
      liveUpdatedLabel: 'Bhav check',
      liveCmpLabel: 'Live CMP:',
      stillInBuyZone: 'Buy Zone mein hai ✅',
      aboveBuyZone: 'Buy Zone se Upar ⚠️',
      belowBuyZone: 'Entry Zone se Neeche',
      liveUnavailable: 'Live Bhav N/A',
      addWatchlist: 'Watchlist mein Jodein',
      inWatchlist: 'Watchlist mein Hai',
      setupStatsTitle: 'Pichla Historical 10-Day Backtest (Asli Data):',
      samplesShort: 'samples',
      winRateLabel: 'Win Rate (10D):',
      avgRet10dLabel: 'Avg 10D Return:',
      insufficientData: 'Kam Data (<3)',
      catalystWinLabel: 'Khabar/Catalyst Win:',
      weeklyLabel: 'Weekly Chart:',
      weeklyEma20Label: 'Weekly EMA20:',
      sectorRankLabel: 'Sector Rank:',
      sectorLeaderTag: '🏆 Sector Leader',
      rs1mShort: '1M vs Nifty:',
      rs3mShort: '3M vs Nifty:',
      vcpBadgeLabel: '⚡ VCP Tight Base',
      insideBarsLabel: 'Inside Bar:',
      dualSetupLabel: 'Doosra Setup:',
      ownershipLabel: 'Holding (QoQ):',
      promoterShort: 'Promoter',
      fiiShort: 'FII',
      diiShort: 'DII',
      mfShort: 'MF',
      exitPlaybookTitle: '3-Stage Profit Booking & Trailing Stop-Loss Plan:',
      stageWord: 'Stage',
      sellWord: 'Beche',
      trailSlToWord: 'SL Trail Karein →',
      newsAnnouncementsBtn: 'Taaza Khabrein & BSE Filings',
      hideNewsBtn: 'Khabrein Chhupayein',
      noRecentNews: 'Abhi koi haal ki khabar ya BSE notice nahi mili.',
      kindAnnouncement: 'BSE Notice',
      kindNews: 'Khabar',
      kindBulkDeal: 'Bulk Deal',
      confidenceLabel: 'Score',
      hybridBottomBadge: '⚡ Hybrid Bottom Accumulation (Value + Delivery)',
      hybridTopBadge: '⚠️ Fundamental Peak Warning (Overvalued)',
      deepValueBadge: 'Deep Value Support',
      fairValueBadge: 'Fair Value (Sahi Bhav)',
      overvaluedBadge: 'Overvalued Peak (Mahanga)',
    };
  }

  return {
    title: 'My Swing Radar',
    subtitle:
      '0 to 10 High-Conviction Setups · 2–6 Week Holding Horizon · Sector-Aware Strong Fundamentals · Zero Daily Noise',
    refresh: 'Refresh',
    regimeBannerTitle: 'Live Market Regime Banner (Top of Radar)',
    indiaVix: 'India VIX',
    vixHigh: '⚠️ High Risk (>20)',
    vixNormal: 'Normal / manageable (≤20)',
    brentCrude: 'Brent Crude',
    crudeSevere: '⚠️ Severe Risk (>105)',
    crudeCaution: 'Caution (95–105)',
    crudeManageable: 'Manageable (<95)',
    usdInr: 'USD / INR',
    stable: 'Stable',
    dxyIndex: 'DXY Index',
    dxyRisk: 'FII Outflow Pressure',
    dxySupportive: 'Supportive / Neutral',
    nifty1m: 'NIFTY 50 (1M)',
    aboveEma20: 'Above EMA20',
    belowEma20: 'Below EMA20',
    nseBreadth: 'NSE Breadth',
    stocksAboveEma21: 'Stocks > EMA21',
    stocksAbove200Dma: 'Stocks > 200-DMA',
    geoMatrixTitle: 'Geopolitical Impact Matrix:',
    headwindLabel: 'Headwind Sectors (Raw material / crude sensitive):',
    noActiveHeadwindSectors: 'None active (Macro calm)',
    tailwindLabel: 'Tailwind / Defensive Sectors:',
    noActiveTailwindSectors: 'Stock-specific selection',
    geoAlertActive: 'Geopolitical Alert Active:',
    searchPlaceholder: 'Search symbol, company, or sector...',
    portfolioSizeLabel: 'Portfolio Size (1% Risk Model):',
    marketCap: 'Market Cap:',
    allCaps: 'All Caps',
    largeCap: 'Large Cap',
    midCap: 'Mid Cap',
    smallCap: 'Small Cap',
    setupLabel: 'Setup:',
    allSetups: 'All Setups',
    pullbackOpt: 'Pullback (EMA21)',
    uturnOpt: 'U-Turn Bottom',
    breakoutOpt: 'Base Breakout',
    actionLabel: 'Action:',
    allActions: 'All',
    buyInZoneOpt: 'Buy In Zone',
    waitPullbackOpt: 'Wait Pullback',
    doNotChaseOpt: 'Do Not Chase',
    resultRiskOpt: 'Result Trap Risk',
    liquidUniverse: 'Liquid Universe:',
      uniqueMatches: 'Unique filtered stocks',
      overlapNote: 'One stock can match several setups',
    strongFundamentalPass: 'Strong Fundamental Pass:',
    activeCandidates: 'Active Candidates:',
    preEarningsAvoided: 'Pre-Earnings Traps Avoided',
    loadingTitle: 'Evaluating Liquid Swing Universe...',
    loadingSub: 'Scanning Strong Fundamentals, Pullback, U-Turn Bottom, and Announcement Guardrails',
    unableToLoad: 'Unable to load Swing Radar',
    retry: 'Retry',
    zeroNoiseTitle: 'Zero Noise · Capital Preservation Active',
    zeroNoiseDesc:
      'No stocks currently meet the strict Strong Fundamental + Actionable Entry Setup criteria. A calm trader enters only when probability is heavily stacked in their favor.',
    clearFilters: 'Clear Filters',
    setupLogicLabel: 'Setup Logic:',
    rationaleLabel: 'Rationale:',
    fundamentalsLabel: 'Fundamentals:',
    exemptBank: 'Exempt (Bank)',
    exempt: 'Exempt',
    debtFree: 'Debt-Free',
    priceVolumeLabel: 'Price & Volume:',
    delivExpansion: 'Deliv Expansion:',
    distanceEma21: 'Distance from EMA21:',
    exactPlanTitle: 'Exact Swing Trade Plan (1% Risk Model on',
    holdingHorizonLabel: 'Holding Horizon:',
    holdingWindowValue: '2–6 Weeks (Calm Swing)',
    entryZone: 'Entry Zone',
    ideal: 'Ideal:',
    stopLoss: 'Stop Loss',
    riskPerShare: 'Risk:',
    target1: 'Target 1 (1:2)',
    target2: 'Target 2 (1:3)',
    target3: 'Target 3 (1:4.5)',
    reward2: '+2R Reward',
    reward3: '+3R Reward',
    reward45: '+4.5R Extended',
    riskQty: '1% Risk Qty',
    shares: 'shares',
    maxRiskNote: '1% max risk',
    capitalReq: 'Capital Req.',
    maxPosNote: 'Max 25% pos',
    pyramidingLabel: 'Pyramiding / Scale-In Rule:',
    catalystLabel: 'Catalyst:',
    positiveNewsLabel: 'News:',
    alertLabel: 'Alert:',
    adjustRiskSizer: 'Adjust Position in Risk Sizer',
    paperTrade: 'Paper Trade',
    buying: 'Buying...',
    viewChart: 'View Candlestick Chart',
    copyPlan: 'Copy Trade Plan',
    dismiss: 'Dismiss',
    paperTradeOkPrefix: 'Paper Trade added to portfolio!',
    paperTradeErrPrefix: 'Paper Trade error:',
    cashProtectionQtyNote: '0 shares (Cash Protection)',
    regimeScaleTag: 'Regime Size',
    delivCatAB: 'A+B Strong',
    delivCatA: 'Category A',
    delivCatB: 'Category B',
    delivCatOther: 'Other',
    customCapitalPlaceholder: 'Custom ₹ (e.g. 300000)',
    riskPctLabel: 'Risk / Trade:',
    exactPlanRiskPrefix: 'Risk Model on',
    checkLiveQuotes: 'Check Live Quotes',
    checkingLive: 'Checking Live...',
    liveUpdatedLabel: 'Quotes checked',
    liveCmpLabel: 'Live CMP:',
    stillInBuyZone: 'Still in Buy Zone ✅',
    aboveBuyZone: 'Above Buy Zone ⚠️',
    belowBuyZone: 'Below Entry Zone',
    liveUnavailable: 'Live Quote N/A',
    addWatchlist: 'Add to Watchlist',
    inWatchlist: 'In Watchlist',
    setupStatsTitle: 'Verified 10-Day Historical Setup Backtest:',
    samplesShort: 'samples',
    winRateLabel: 'Win Rate (10D):',
    avgRet10dLabel: 'Avg 10D Return:',
    insufficientData: 'Insufficient (<3)',
    catalystWinLabel: 'Catalyst Win Rate:',
    weeklyLabel: 'Weekly Trend:',
    weeklyEma20Label: 'Weekly EMA20:',
    sectorRankLabel: 'Sector Rank:',
    sectorLeaderTag: '🏆 Sector Leader',
    rs1mShort: '1M vs Nifty:',
    rs3mShort: '3M vs Nifty:',
    vcpBadgeLabel: '⚡ VCP Tight Base',
    insideBarsLabel: 'Inside Bars:',
    dualSetupLabel: 'Secondary Setup:',
    ownershipLabel: 'Ownership (QoQ):',
    promoterShort: 'Promoter',
    fiiShort: 'FII',
    diiShort: 'DII',
    mfShort: 'MF',
    exitPlaybookTitle: '3-Stage Profit Booking & Trailing Stop-Loss Playbook:',
    stageWord: 'Stage',
    sellWord: 'Sell',
    trailSlToWord: 'Trail SL →',
    newsAnnouncementsBtn: 'Recent News & BSE Filings',
    hideNewsBtn: 'Hide News',
    noRecentNews: 'No recent news headlines or BSE filings archived.',
    kindAnnouncement: 'BSE Filing',
    kindNews: 'News',
    kindBulkDeal: 'Bulk Deal',
    confidenceLabel: 'Score',
    hybridBottomBadge: '⚡ Hybrid Bottom Accumulation (Value + Delivery Spike)',
    hybridTopBadge: '⚠️ Fundamental Peak Warning (Overvalued)',
    deepValueBadge: 'Deep Value Support',
    fairValueBadge: 'Fair Value',
    overvaluedBadge: 'Overvalued Peak',
  };
}

export function localizeRegimeBanner(summary: SwingRadarSummary, lang: AppLanguage): {
  badgeText: string;
  reasons: string[];
} {
  if (lang === 'en') {
    return { badgeText: summary.regimeBadgeText, reasons: summary.regimeReasons };
  }

  const verdictBadge =
    lang === 'hi'
      ? summary.regimeVerdict === 'DEPLOY'
        ? '🟢 बाज़ार मजबूत (DEPLOY — पक्के सेटअप में निवेश करें)'
        : summary.regimeVerdict === 'CAUTION_50_PCT'
          ? '🟡 सावधान बाज़ार (CAUTION — आधी पोजीशन 50% रखें)'
          : '🔴 सतर्क / कैश सुरक्षित रखें (CASH PROTECTION — नई खरीदारी रोकें)'
      : summary.regimeVerdict === 'DEPLOY'
        ? '🟢 Market Strong (DEPLOY — Ache Setups mein Entry Lein)'
        : summary.regimeVerdict === 'CAUTION_50_PCT'
          ? '🟡 Savdhani Bazaar (CAUTION — Sirf 50% Position Size Rakhein)'
          : '🔴 High Risk / Cash Bachayein (CASH PROTECTION — Nayi Kharidari Rokein)';

  const localizedReasons = summary.regimeReasons.map((r) => {
    if (lang === 'hi') {
      return r
        .replace(/NIFTY 50 above EMA20/i, 'NIFTY 50 EMA20 से ऊपर है')
        .replace(/NIFTY 50 below EMA20/i, 'NIFTY 50 EMA20 से नीचे है')
        .replace(/India VIX/i, 'इंडिया VIX')
        .replace(/Brent Crude/i, 'ब्रेंट क्रूड')
        .replace(/Breadth/i, 'मार्केट ब्रेड्थ')
        .replace(/normal/i, 'सामान्य');
    }
    return r
      .replace(/NIFTY 50 above EMA20/i, 'NIFTY 50 EMA20 se upar hai')
      .replace(/NIFTY 50 below EMA20/i, 'NIFTY 50 EMA20 se neeche hai')
      .replace(/normal/i, 'normal hai');
  });

  return { badgeText: verdictBadge, reasons: localizedReasons };
}

export function localizeSwingRadarItem(item: SwingRadarItem, lang: AppLanguage) {
  const tradePlan = item.tradePlan;
  if (lang === 'en') {
    return {
      setupTitle: item.setupTitle,
      setupDescription: item.setupDescription,
      stanceLabel:
        item.actionStance === 'BUY_IN_ZONE'
          ? 'BUY IN ZONE'
          : item.actionStance === 'WAIT_PULLBACK'
            ? 'WAIT PULLBACK'
            : item.actionStance === 'DO_NOT_CHASE'
              ? 'DO NOT CHASE'
              : item.actionStance === 'AVOID_RESULT_RISK'
                ? 'RESULT RISK WAIT'
                : 'RED FLAG BLOCKED',
      actionReason: item.actionReason,
      geoReason: item.geopoliticalSectorImpact?.reason || '',
      relativeStrengthLabel: item.relativeStrengthLabel,
      compressionDetail: item.compressionDetail,
      fundamentalSummary: item.fundamentalSummary,
      scaleInNote: tradePlan?.scaleInNote || '',
      upcomingResultNote:
        item.upcomingResult &&
        Number.isFinite(item.upcomingResult.daysToResult) &&
        item.upcomingResult.daysToResult >= 0 &&
        item.upcomingResult.daysToResult <= 90
          ? item.upcomingResult.note
          : '',
      weeklyTrendLabel:
        item.weeklyAlignment?.weeklyTrend === 'UPTREND'
          ? 'Weekly Uptrend'
          : item.weeklyAlignment?.weeklyTrend === 'RECOVERY'
            ? 'Weekly Recovery'
            : item.weeklyAlignment?.weeklyTrend === 'DOWNTREND'
              ? 'Weekly Downtrend'
              : 'Weekly N/A',
      vcpBadgeText: item.contraction?.isTrueVcp
        ? `⚡ VCP (${item.contraction.insideBarCount5d} inside)`
        : '',
      secondarySetupLabels: (item.matchedSetups ?? [])
        .filter((s) => s !== item.setupType)
        .map((s) =>
          s === 'PULLBACK_IN_UPTREND'
            ? 'Pullback (EMA21)'
            : s === 'U_TURN_BOTTOM'
              ? 'U-Turn Bottom'
              : 'Base Breakout'
        ),
      hybridBottomBadge:
        item.hybridSignal === 'HYBRID_BOTTOM_ACCUMULATION'
          ? '⚡ Hybrid Bottom Accumulation (Value + Delivery)'
          : '',
      hybridTopBadge:
        item.hybridSignal === 'HYBRID_TOP_DISTRIBUTION'
          ? '⚠️ Fundamental Peak Warning (Overvalued)'
          : '',
      valuationStatusLabel:
        item.valuationStatus === 'DEEP_VALUE'
          ? 'Deep Value Support'
          : item.valuationStatus === 'OVERVALUED_PEAK'
            ? 'Overvalued Peak'
            : item.valuationStatus === 'FAIR_VALUE'
              ? 'Fair Value'
              : 'Valuation N/A',
    };
  }

  const setupMap: Record<SwingRadarSetupType, { hi: string; hinglish: string }> = {
    PULLBACK_IN_UPTREND: {
      hi: 'अपट्रेंड में EMA21 पुलबैक एंट्री',
      hinglish: 'Uptrend mein EMA21 Pullback Entry',
    },
    U_TURN_BOTTOM: {
      hi: 'बॉटम से यू-टर्न रिकवरी (U-Turn)',
      hinglish: 'Bottom se U-Turn Recovery',
    },
    TIGHT_BASE_BREAKOUT: {
      hi: 'टाइट बेस से मजबूत ब्रेकआउट',
      hinglish: 'Tight Base se Strong Breakout',
    },
  };

  const stanceMap: Record<SwingRadarActionStance, { hi: string; hinglish: string }> = {
    BUY_IN_ZONE: { hi: 'बाय ज़ोन में (BUY)', hinglish: 'BUY IN ZONE (Kharidi Zone)' },
    WAIT_PULLBACK: { hi: 'पुलबैक का इंतज़ार करें', hinglish: 'WAIT PULLBACK (Thoda Neeche Aane Dein)' },
    DO_NOT_CHASE: { hi: 'महँगा न खरीदें (Chase न करें)', hinglish: 'DO NOT CHASE (Bhaagte Bhav Mat Pakdein)' },
    AVOID_RESULT_RISK: { hi: 'रिज़ल्ट रिस्क — अभी रुकें', hinglish: 'RESULT RISK WAIT (Natije Aane Tak Rukein)' },
    RED_FLAG_BLOCKED: { hi: 'खतरा — स्टॉक ब्लॉक है', hinglish: 'RED FLAG BLOCKED (Risk Alert)' },
  };

  const setupDescHi =
    item.setupType === 'PULLBACK_IN_UPTREND'
      ? `कीमत 21-Day EMA (₹${item.ema21?.toFixed(2) ?? 'N/A'}) के पास मजबूत सपोर्ट लेकर संस्थागत डिलीवरी (${item.delivPer?.toFixed(1) ?? 'N/A'}%) के साथ रुक रही है।`
      : item.setupType === 'U_TURN_BOTTOM'
        ? `मजबूत गिरावट के बाद नीचे से पलटकर ऊपर आ रहा है (RSI ${item.rsi14?.toFixed(1) ?? 'N/A'}, डिलीवरी ${item.delivPer?.toFixed(1) ?? 'N/A'}%)।`
        : `कम उतार-चढ़ाव के टाइट कंसोलिडेशन के बाद ${item.rvol?.toFixed(1) ?? 'N/A'}x वॉल्यूम और ${item.delivPer?.toFixed(1) ?? 'N/A'}% डिलीवरी से ब्रेकआउट मिला है।`;

  const setupDescHinglish =
    item.setupType === 'PULLBACK_IN_UPTREND'
      ? `Price 21-Day EMA (₹${item.ema21?.toFixed(2) ?? 'N/A'}) ke paas support lekar strong delivery (${item.delivPer?.toFixed(1) ?? 'N/A'}%) ke sath ruk raha hai.`
      : item.setupType === 'U_TURN_BOTTOM'
        ? `Lambey pullback ke baad bottom se U-Turn recovery shuru hui hai (RSI ${item.rsi14?.toFixed(1) ?? 'N/A'}, Delivery ${item.delivPer?.toFixed(1) ?? 'N/A'}%).`
        : `Tight base consolidation ke baad ${item.rvol?.toFixed(1) ?? 'N/A'}x volume aur ${item.delivPer?.toFixed(1) ?? 'N/A'}% delivery ke sath breakout aaya hai.`;

  let actionReason = item.actionReason;
  if (lang === 'hi') {
    if (item.actionStance === 'BUY_IN_ZONE') {
      actionReason = 'कीमत बिल्कुल सही एंट्री ज़ोन और कम रिस्क दायरे में है।';
    } else if (item.actionStance === 'DO_NOT_CHASE') {
      actionReason = 'शेयर शॉर्ट-टर्म औसत (EMA21) से बहुत ऊपर भाग चुका है — वापस आने का इंतज़ार करें।';
    } else if (item.actionStance === 'WAIT_PULLBACK') {
      actionReason = 'सेटअप अच्छा है, लेकिन एंट्री ज़ोन में हल्के पुलबैक का इंतज़ार करें।';
    } else if (item.actionStance === 'AVOID_RESULT_RISK') {
      actionReason = 'कुछ ही दिनों में तिमाही नतीजे आने वाले हैं — गैप-डाउन रिस्क से बचने के लिए रुकें।';
    } else if (item.actionStance === 'RED_FLAG_BLOCKED') {
      actionReason = 'नकारात्मक कॉर्पोरेट खबर या रिस्क अलर्ट के कारण एंट्री रोकी गई है।';
    }
  } else {
    if (item.actionStance === 'BUY_IN_ZONE') {
      actionReason = 'Price abhi sahi Entry Zone mein hai — Risk-Reward shandar hai.';
    } else if (item.actionStance === 'DO_NOT_CHASE') {
      actionReason = 'Price EMA21 se kaafi upar bhaag chuka hai — neeche aane ka wait karein, chase mat karein.';
    } else if (item.actionStance === 'WAIT_PULLBACK') {
      actionReason = 'Setup acha hai, bas Entry Zone tak thode pullback ka intezar karein.';
    } else if (item.actionStance === 'AVOID_RESULT_RISK') {
      actionReason = 'Jald hi Q-Results aane wale hain — gap risk se bachne ke liye abhi wait karein.';
    } else if (item.actionStance === 'RED_FLAG_BLOCKED') {
      actionReason = 'Negative corporate filing ya red-flag alert ke kaaran entry block hai.';
    }
  }

  let rsLabel = item.relativeStrengthLabel;
  const rsDiff = item.relativeStrengthScore;
  if (rsDiff === null || !Number.isFinite(rsDiff)) {
    rsLabel = lang === 'hi' ? 'निफ्टी 1M RS उपलब्ध नहीं' : '1M Nifty RS N/A';
  } else {
    if (lang === 'hi') {
      if (rsDiff >= 3) rsLabel = `निफ्टी 1M से तेज़ (Leader +${rsDiff.toFixed(1)}%)`;
      else if (rsDiff >= -0.5) rsLabel = `निफ्टी 1M के बराबर/आगे (${rsDiff >= 0 ? '+' : ''}${rsDiff.toFixed(1)}%)`;
      else rsLabel = `निफ्टी 1M से धीमा (${rsDiff.toFixed(1)}%)`;
    } else {
      if (rsDiff >= 3) rsLabel = `Nifty 1M se Tej Leader (+${rsDiff.toFixed(1)}%)`;
      else if (rsDiff >= -0.5) rsLabel = `Nifty 1M ke Barabar/Aage (${rsDiff >= 0 ? '+' : ''}${rsDiff.toFixed(1)}%)`;
      else rsLabel = `Nifty 1M se Dheema (${rsDiff.toFixed(1)}%)`;
    }
  }

  let compLabel = item.compressionDetail;
  if (item.isVolumeCompressed) {
    compLabel =
      lang === 'hi'
        ? 'वॉल्यूम सुस्त / टाइट कंसोलिडेशन (बड़े मूव की तैयारी)'
        : 'Volume Dry-Up / Tight Range (Breakout ki Taiyari)';
  }

  const geoImpact = item.geopoliticalSectorImpact;
  let geoReason = geoImpact?.reason || '';
  if (geoImpact && geoImpact.bias !== 'NEUTRAL') {
    if (lang === 'hi') {
      geoReason =
        geoImpact.bias === 'BOOST'
          ? 'सकारात्मक सेक्टर टेलविंड (तेजी को सहारा)'
          : 'क्रूड / कमोडिटी लागत का दबाव (सावधानी)';
    } else {
      geoReason =
        geoImpact.bias === 'BOOST'
          ? 'Sector Tailwind (Tezi ko Sahayata)'
          : 'Crude / Cost Dabav (Savdhani)';
    }
  }

  const roeTxt = item.roePct !== null ? `ROE ${item.roePct.toFixed(2)}%` : 'ROE N/A';
  const roceTxt =
    item.rocePct !== null
      ? `ROCE ${item.rocePct.toFixed(2)}%`
      : lang === 'hi'
        ? 'बैंक/NBFC छूट'
        : 'Bank/NBFC Exempt';
  const deTxt =
    item.isDebtFree
      ? lang === 'hi'
        ? 'कर्ज़-मुक्त'
        : 'Debt-Free'
      : item.debtToEquity !== null
        ? `D/E ${item.debtToEquity.toFixed(2)}`
        : '';

  const fundamentalSummary =
    lang === 'hi'
      ? `मजबूत फंडामेंटल प्रोफाइल (${[roeTxt, roceTxt, deTxt].filter(Boolean).join(', ')})`
      : `Strong Fundamental Profile (${[roeTxt, roceTxt, deTxt].filter(Boolean).join(', ')})`;

  const scaleInNote = !tradePlan
    ? lang === 'hi'
      ? 'सत्यापित ATR(14)/EMA डेटा उपलब्ध नहीं है; ट्रेड प्लान नहीं बनाया गया।'
      : 'Validated ATR(14)/EMA data unavailable; no trade plan generated.'
    : lang === 'hi'
      ? `Target 1 (₹${tradePlan.target1}) आने पर Stop-Loss को खरीद भाव (₹${tradePlan.idealEntry}) पर ले आएँ और Target 2 व 3 के लिए और शेयर जोड़ें (Pyramid)।`
      : `Target 1 (₹${tradePlan.target1}) hit hone par Stop-Loss ko Cost (₹${tradePlan.idealEntry}) par trail karein aur Target 2 & 3 ke liye quantity add (Pyramid) karein.`;

  let upcomingResultNote = '';
  if (
    item.upcomingResult &&
    Number.isFinite(item.upcomingResult.daysToResult) &&
    item.upcomingResult.daysToResult >= 0 &&
    item.upcomingResult.daysToResult <= 90
  ) {
    const d = item.upcomingResult.daysToResult;
    const resDate = item.upcomingResult.date;
    if (lang === 'hi') {
      upcomingResultNote = item.upcomingResult.isImminentRisk
        ? `⚠️ ${d} दिनों में तिमाही नतीजे (${resDate}) — गैप रिस्क से सावधान`
        : item.upcomingResult.isPreResultTailwind
          ? `🔥 ${d} दिनों में नतीजे (${resDate}) — नतीजों से पहले तेज़ी का मौका`
          : `अगले नतीजे: ${resDate} (${d} दिन बाकी)`;
    } else {
      upcomingResultNote = item.upcomingResult.isImminentRisk
        ? `⚠️ ${d} din mein Results (${resDate}) — Gap Risk se bachein`
        : item.upcomingResult.isPreResultTailwind
          ? `🔥 ${d} din mein Results (${resDate}) — Pre-Result Rally Mauka`
          : `Agle Results: ${resDate} (${d} din baki)`;
    }
  }

  const weeklyTrend = item.weeklyAlignment?.weeklyTrend;
  const weeklyTrendLabel =
    lang === 'hi'
      ? weeklyTrend === 'UPTREND'
        ? 'वीकली अपट्रेंड (मज़बूत)'
        : weeklyTrend === 'RECOVERY'
          ? 'वीकली रिकवरी'
          : weeklyTrend === 'DOWNTREND'
            ? 'वीकली कमज़ोर (EMA20 से नीचे)'
            : 'वीकली डेटा कम'
      : weeklyTrend === 'UPTREND'
        ? 'Weekly Uptrend (Strong)'
        : weeklyTrend === 'RECOVERY'
          ? 'Weekly Recovery'
          : weeklyTrend === 'DOWNTREND'
            ? 'Weekly Kamzor (< EMA20)'
            : 'Weekly N/A';

  const vcpBadgeText = item.contraction?.isTrueVcp
    ? lang === 'hi'
      ? `⚡ VCP टाइट बेस (${item.contraction.insideBarCount5d} इनसाइड)`
      : `⚡ VCP Tight Base (${item.contraction.insideBarCount5d} inside)`
    : '';

  const secondarySetupLabels = (item.matchedSetups ?? [])
    .filter((s) => s !== item.setupType)
    .map((s) =>
      lang === 'hi'
        ? s === 'PULLBACK_IN_UPTREND'
          ? 'EMA21 पुलबैक'
          : s === 'U_TURN_BOTTOM'
            ? 'यू-टर्न बॉटम'
            : 'बेस ब्रेकआउट'
        : s === 'PULLBACK_IN_UPTREND'
          ? 'EMA21 Pullback'
          : s === 'U_TURN_BOTTOM'
            ? 'U-Turn Bottom'
            : 'Base Breakout'
    );

  return {
    setupTitle: setupMap[item.setupType][lang === 'hi' ? 'hi' : 'hinglish'],
    setupDescription: lang === 'hi' ? setupDescHi : setupDescHinglish,
    stanceLabel: stanceMap[item.actionStance][lang === 'hi' ? 'hi' : 'hinglish'],
    actionReason,
    geoReason,
    relativeStrengthLabel: rsLabel,
    compressionDetail: compLabel,
    fundamentalSummary,
    scaleInNote,
    upcomingResultNote,
    weeklyTrendLabel,
    vcpBadgeText,
    secondarySetupLabels,
    hybridBottomBadge:
      item.hybridSignal === 'HYBRID_BOTTOM_ACCUMULATION'
        ? lang === 'hi'
          ? '⚡ हाइब्रिड बॉटम संचय (वैल्यू + डिलीवरी)'
          : '⚡ Hybrid Bottom Accumulation (Value + Delivery)'
        : '',
    hybridTopBadge:
      item.hybridSignal === 'HYBRID_TOP_DISTRIBUTION'
        ? lang === 'hi'
          ? '⚠️ फंडामेंटल पीक चेतावनी (महँगा स्टॉक)'
          : '⚠️ Fundamental Peak Warning (Overvalued)'
        : '',
    valuationStatusLabel:
      item.valuationStatus === 'DEEP_VALUE'
        ? lang === 'hi'
          ? 'डीप वैल्यू सपोर्ट'
          : 'Deep Value Support'
        : item.valuationStatus === 'OVERVALUED_PEAK'
          ? lang === 'hi'
            ? 'ओवरवैल्यूड पीक (महँगा)'
            : 'Overvalued Peak (Mahanga)'
          : item.valuationStatus === 'FAIR_VALUE'
            ? lang === 'hi'
              ? 'उचित मूल्य (Fair Value)'
              : 'Fair Value (Sahi Bhav)'
            : lang === 'hi'
              ? 'मूल्यांकन N/A'
              : 'Valuation N/A',
  };
}
