import {
  detectBrokerHouse,
  detectBrokerRating,
  extractTargetPrice12m,
  type BrokerCallRating,
} from './brokerCallExtractor.ts';
import { toIstDateIso } from './liveFetcher.ts';
import {
  isPublishedOnOrBeforeAsOfDate,
  parseCatalystDate,
} from './shortlistCatalystNormalizer.ts';
import {
  FNO_EXPIRY_WEEK_FAST_SL_PCT,
  resolveUniverseMembership,
  type CompiledUniverseMembership,
  type UniverseMembershipSnapshotFile,
  type UniversePitStatus,
} from './universeMembership.ts';

export const MAX_BROKER_REPORT_CHARS = 25_000;

export type BrokerReportPitStatus =
  | 'PIT_VALID'
  | 'PIT_FUTURE_OR_UNVERIFIED'
  | 'DATE_UNAVAILABLE';

export interface SwingHorizonReference {
  entryLow: number | null;
  entryHigh: number | null;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  avwapState: string | null;
  closePrice: number | null;
}

export interface AnalyzeBrokerReportInput {
  symbol?: string | null;
  broker?: string | null;
  rating?: string | null;
  targetPrice12m?: number | string | null;
  reportDate?: string | null;
  asOfDate?: string | null;
  reportText: string;
  dryRun?: boolean;
  telegramPreview?: boolean;
  includeTelegramPreview?: boolean;
  swingTradePlan?: SwingHorizonReference | null;
  universeSnapshotOverride?: CompiledUniverseMembership | UniverseMembershipSnapshotFile | null;
}

export interface BrokerReportAnalysisResult {
  ok: true;
  readOnly: true;
  symbol: string | null;
  symbolBadge: '[N500-CASH]' | '[F&O]' | '[PIT_UNVERIFIED]' | null;
  isFno: boolean | null;
  universePitStatus: UniversePitStatus | null;
  pitStatus: BrokerReportPitStatus;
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
    rating: BrokerCallRating | 'UNSPECIFIED';
    targetPrice12m: number | null;
    reportDate: string | null;
    asOfDate: string | null;
  };
  swingHorizon: {
    horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
    overwroteSwingLevels: false;
    referencePlan: SwingHorizonReference;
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

export class BrokerReportValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BrokerReportValidationError';
    this.statusCode = statusCode;
  }
}

const BOILERPLATE_SENTENCE_REGEX =
  /\b(?:sebi|disclaimer|registered\s+research\s+analyst|disclosure|conflict\s+of\s+interest|for\s+private\s+circulation|all\s+rights\s+reserved|past\s+performance\s+(?:is\s+not|does\s+not))\b/i;

const THESIS_DRIVER_RULES: Array<{
  regex: RegExp;
  hinglish: string;
  shortLabel: string;
  isPositiveSignal: boolean;
}> = [
  {
    regex: /\b(?:export|exports|overseas\s+demand|global\s+demand)\b/i,
    hinglish: 'exports stabilize ho rahe hain',
    shortLabel: 'exports stabilize',
    isPositiveSignal: true,
  },
  {
    regex: /\b(?:backward\s+integration|margin\s+(?:expansion|recovery|improvement|tailwind)|ebitda\s+margin\s+(?:expand|improve))\b/i,
    hinglish: 'backward integration se margins sudharne ki ummeed hai',
    shortLabel: 'backward integration se margin support',
    isPositiveSignal: true,
  },
  {
    regex: /\b(?:order\s*(?:book|win|inflow|backlog)|strong\s+pipeline)\b/i,
    hinglish: 'order book aur pipeline visibility strong dikh rahi hai',
    shortLabel: 'order book visibility',
    isPositiveSignal: true,
  },
  {
    regex: /\b(?:capex|capacity\s+expansion|new\s+plant|commissioning|utilization)\b/i,
    hinglish: 'capex expansion aur capacity utilization growth support kar sakte hain',
    shortLabel: 'capex expansion',
    isPositiveSignal: true,
  },
  {
    regex: /\b(?:volume\s+growth|market\s+share|demand\s+(?:recovery|stabilizing|traction))\b/i,
    hinglish: 'volume growth aur demand stabilization medium-term support de rahe hain',
    shortLabel: 'demand stabilization',
    isPositiveSignal: true,
  },
  {
    regex: /\b(?:deleveraging|debt\s+reduction|free\s+cash\s+flow|roce|roe)\b/i,
    hinglish: 'balance-sheet deleveraging aur return ratios (ROCE/FCF) improve ho rahe hain',
    shortLabel: 'FCF / ROCE improvement',
    isPositiveSignal: true,
  },
];

const RED_FLAG_RULES: Array<{
  regex: RegExp;
  hinglishFlag: string;
  shortTag: string;
}> = [
  {
    regex: /\bworking\s+capital\s+(?:cycle|stretch|days|requirement|intensity|pressure)\b/i,
    hinglishFlag: 'Working capital cycle stretch ho sakta hai',
    shortTag: 'working capital cycle',
  },
  {
    regex: /\b(?:global\s+)?(?:fx|forex|currency)\s+(?:volatility|headwind|risk|fluctuation)\b/i,
    hinglishFlag: 'Global FX volatility se short-term whipsaw aa sakta hai',
    shortTag: 'FX volatility',
  },
  {
    regex: /\b(?:high\s+debt|elevated\s+leverage|net\s+debt|debt[\s/-]+to[\s/-]+equity|pledge|pledged|interest\s+coverage|liquidity\s+crunch|cash\s+burn)\b/i,
    hinglishFlag: 'High debt/leverage ya promoter pledge risk monitor karna zaroori hai',
    shortTag: 'leverage/pledge risk',
  },
  {
    regex: /\b(?:margin\s+(?:compression|pressure|contraction|headwind|erosion)|ebitda\s+margin\s+(?:drop|fell|declined|slip|down)|gross\s+margin\s+(?:drop|fell|declined|contraction)|raw\s+material\s+(?:inflation|spike)|pricing\s+pressure|input\s+cost)\b/i,
    hinglishFlag: 'Input cost spike aur margin compression ka dabav reh sakta hai',
    shortTag: 'margin compression',
  },
  {
    regex: /\b(?:earnings\s+(?:lag|miss|slowdown|weakness|downgrade)|pat\s+(?:decline|fell|drop|down)|revenue\s+(?:decline|slowdown|miss|muted)|guidance\s+(?:cut|lowered|downgraded|trimmed)|demand\s+(?:headwind|slowdown|weak)|inventory\s+buildup)\b/i,
    hinglishFlag: 'Near-term earnings lag ya guidance slowdown ka risk bana hua hai',
    shortTag: 'earnings lag',
  },
  {
    regex: /\b(?:expensive\s+valuation|stretched\s+valuation|richly\s+valued|valuation\s+comfort\s+(?:limited|low)|limited\s+upside|priced\s+to\s+perfection|overvalued)\b/i,
    hinglishFlag: 'Valuation mehenga hai — near-term upside margin of safety kam hai',
    shortTag: 'stretched valuation',
  },
  {
    regex: /\b(?:regulatory\s+(?:risk|action|notice|headwind)|litigation|penalty|auditor|resignation|sebi\s+(?:order|notice)|insolvency|nclt)\b/i,
    hinglishFlag: 'Regulatory, audit ya governance red flag par nazar rakhein',
    shortTag: 'regulatory/governance risk',
  },
];

function normalizeRating(rawRating: string | null | undefined, reportText: string): BrokerCallRating | 'UNSPECIFIED' {
  const clean = (rawRating || '').trim();
  if (clean) {
    const parsedExplicit = detectBrokerRating(clean);
    if (parsedExplicit) return parsedExplicit;
  }
  return detectBrokerRating(reportText) ?? 'UNSPECIFIED';
}

function normalizeTarget12m(rawTarget: number | string | null | undefined, reportText: string): number | null {
  if (typeof rawTarget === 'number') {
    if (Number.isFinite(rawTarget) && rawTarget > 1 && rawTarget < 500_000) {
      return Number(rawTarget.toFixed(2));
    }
    return null;
  }
  if (typeof rawTarget === 'string' && rawTarget.trim()) {
    const cleaned = Number(rawTarget.replace(/[₹,\s]|rs\.?|inr/gi, ''));
    if (Number.isFinite(cleaned) && cleaned > 1 && cleaned < 500_000) {
      return Number(cleaned.toFixed(2));
    }
  }
  return extractTargetPrice12m(reportText);
}

function extractInlineReportDate(reportText: string): string | null {
  const dateHeaderMatch = reportText.match(
    /(?:report\s+date|dated?|published)\s*[:\-]\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[-\/][A-Za-z]{3}[-\/]\d{4}|\d{1,2}[\/-]\d{1,2}[\/-]\d{4})/i
  );
  if (dateHeaderMatch?.[1]) {
    return dateHeaderMatch[1];
  }
  const isoLineMatch = reportText.match(/\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/);
  if (isoLineMatch?.[1]) {
    return isoLineMatch[1];
  }
  return null;
}

function formatInrCompact(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function buildHinglishThesis(reportText: string): {
  fullThesis: string;
  compactThesis: string;
  supportiveThesis: boolean;
} {
  const cleanSentences = reportText
    .replace(/\r\n/g, '\n')
    .split(/(?:\n+|(?<=[.!?])\s+)/)
    .map((s) => s.replace(/^[\s•*\-–\d.)]+/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 14 && !BOILERPLATE_SENTENCE_REGEX.test(s));

  const matchedDrivers: Array<{ hinglish: string; shortLabel: string }> = [];
  for (const rule of THESIS_DRIVER_RULES) {
    if (rule.regex.test(reportText)) {
      matchedDrivers.push({ hinglish: rule.hinglish, shortLabel: rule.shortLabel });
    }
  }

  if (matchedDrivers.length > 0) {
    const topTwo = matchedDrivers.slice(0, 2);
    const joined =
      topTwo.length === 1
        ? topTwo[0].hinglish
        : `${topTwo[0].hinglish} aur ${topTwo[1].hinglish}`;
    const fullThesis = joined.charAt(0).toUpperCase() + joined.slice(1) + (joined.endsWith('.') ? '' : '.');
    const compactRaw = topTwo.map((d) => d.shortLabel).join(' aur ');
    const hasSupportTail = /\bsupport\b/i.test(compactRaw);
    const compactThesis =
      compactRaw.charAt(0).toUpperCase() +
      compactRaw.slice(1) +
      (hasSupportTail ? '.' : ' se growth/margin support.');
    return { fullThesis, compactThesis, supportiveThesis: true };
  }

  const fallback = (cleanSentences[0] ?? reportText.replace(/\s+/g, ' ').trim()).slice(0, 150);
  const fullThesis = `Report note: ${fallback}${fallback.endsWith('.') ? '' : '.'}`;
  const compactThesis = fallback.length > 90 ? `${fallback.slice(0, 87)}...` : fallback;
  return { fullThesis, compactThesis, supportiveThesis: false };
}

function formatTelegramPreviewText(
  result: Omit<BrokerReportAnalysisResult, 'telegramPreviewText'>,
  compactThesis: string,
  shortRedFlags: string[]
): string {
  const headerSymbol = result.symbol
    ? `${result.symbol}${result.symbolBadge ? ` ${result.symbolBadge}` : ''}`
    : 'BROKER REPORT';
  const targetStr =
    result.brokerMeta.targetPrice12m !== null
      ? formatInrCompact(result.brokerMeta.targetPrice12m)
      : 'Unavailable';
  const dateStr = result.brokerMeta.reportDate ?? 'DATE_UNAVAILABLE';
  const redFlagsCompact =
    shortRedFlags.length > 0 ? shortRedFlags.slice(0, 4).join(', ') : 'Koi bada red flag nahi';
  const pitTail =
    result.pitStatus === 'PIT_FUTURE_OR_UNVERIFIED'
      ? ' | ⚠️ PIT_FUTURE_OR_UNVERIFIED'
      : result.pitStatus === 'DATE_UNAVAILABLE'
        ? ' | ⚠️ DATE_UNAVAILABLE'
        : '';

  const lines = [
    `📄 Broker Report Note (12M Shadow) | ${headerSymbol}`,
    `• Broker: ${result.brokerMeta.broker} — ${result.brokerMeta.rating} | Target (12M): ${targetStr} (${dateStr})${pitTail}`,
    `• Thesis: ${compactThesis}`,
    `• Red Flags: ${redFlagsCompact}.`,
    '• Swing Fit: T+1..T+21 levels se alag — Shadow Testing (Max 50% cap, no auto-boost).',
    'Sirf research ke liye — koi auto-trade execute nahi hua.',
  ];

  const joined = lines.join('\n');
  return joined.length <= 4000 ? joined : `${joined.slice(0, 3997)}...`;
}

export function analyzeBrokerReportText(
  input: AnalyzeBrokerReportInput
): BrokerReportAnalysisResult {
  const rawText = typeof input?.reportText === 'string' ? input.reportText : '';
  const trimmedText = rawText.trim();
  if (!trimmedText) {
    throw new BrokerReportValidationError('reportText is required and cannot be empty.', 400);
  }
  if (rawText.length > MAX_BROKER_REPORT_CHARS) {
    throw new BrokerReportValidationError(
      `reportText exceeds maximum length of ${MAX_BROKER_REPORT_CHARS} characters.`,
      400
    );
  }

  let symbol: string | null = null;
  if (typeof input.symbol === 'string' && input.symbol.trim()) {
    const cleanedSym = input.symbol.trim().toUpperCase();
    if (!/^[A-Z0-9&_-]{1,24}$/.test(cleanedSym)) {
      throw new BrokerReportValidationError('Invalid symbol format.', 400);
    }
    symbol = cleanedSym;
  }

  const cleanAsOfDate =
    typeof input.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate.trim())
      ? input.asOfDate.trim()
      : null;

  const rawReportDate =
    typeof input.reportDate === 'string' && input.reportDate.trim()
      ? input.reportDate.trim()
      : extractInlineReportDate(trimmedText);

  let reportDate: string | null = null;
  let pitStatus: BrokerReportPitStatus = 'DATE_UNAVAILABLE';
  if (rawReportDate) {
    const parsedDate = parseCatalystDate(rawReportDate);
    if (parsedDate) {
      const istIso = toIstDateIso(parsedDate);
      if (/^\d{4}-\d{2}-\d{2}$/.test(istIso)) {
        reportDate = istIso;
        if (cleanAsOfDate) {
          pitStatus = isPublishedOnOrBeforeAsOfDate(rawReportDate, cleanAsOfDate)
            ? 'PIT_VALID'
            : 'PIT_FUTURE_OR_UNVERIFIED';
        } else {
          pitStatus = 'PIT_VALID';
        }
      }
    }
  }

  let symbolBadge: '[N500-CASH]' | '[F&O]' | '[PIT_UNVERIFIED]' | null = null;
  let isFno: boolean | null = null;
  let universePitStatus: UniversePitStatus | null = null;
  if (symbol) {
    const uInfo = resolveUniverseMembership(
      symbol,
      cleanAsOfDate,
      input.universeSnapshotOverride
    );
    isFno = uInfo.isFno;
    universePitStatus = uInfo.pitStatus;
    if (uInfo.displayLabel === '[F&O]' || uInfo.displayLabel === '[N500-CASH]') {
      symbolBadge =
        uInfo.pitStatus === 'PIT_UNVERIFIED' && !cleanAsOfDate
          ? '[PIT_UNVERIFIED]'
          : uInfo.displayLabel;
    } else {
      symbolBadge = '[PIT_UNVERIFIED]';
    }
  }

  const broker =
    (typeof input.broker === 'string' && input.broker.trim()) ||
    detectBrokerHouse(trimmedText) ||
    'Unspecified Broker';
  const rating = normalizeRating(input.rating, trimmedText);
  const targetPrice12m = normalizeTarget12m(input.targetPrice12m, trimmedText);

  const thesisInfo = buildHinglishThesis(trimmedText);
  const redFlags: string[] = [];
  const shortRedFlags: string[] = [];
  for (const rule of RED_FLAG_RULES) {
    if (rule.regex.test(trimmedText)) {
      redFlags.push(rule.hinglishFlag);
      shortRedFlags.push(rule.shortTag);
    }
  }
  if (isFno === true) {
    redFlags.push(
      `F&O expiry-week whipsaw risk (${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 fast SL on [F&O] breakouts)`
    );
    shortRedFlags.push(`F&O ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% fast-SL risk`);
  }
  if (pitStatus === 'PIT_FUTURE_OR_UNVERIFIED') {
    redFlags.push(
      `PIT alert: Report date (${reportDate}) asOfDate (${cleanAsOfDate}) se aage hai — live/EOD trigger mein exclude rakhein`
    );
    shortRedFlags.push('future-dated report (> asOfDate)');
  } else if (pitStatus === 'DATE_UNAVAILABLE') {
    redFlags.push('Report date missing hai (DATE_UNAVAILABLE) — strict PIT verification pending');
    shortRedFlags.push('DATE_UNAVAILABLE');
  }

  const referencePlan: SwingHorizonReference = {
    entryLow:
      typeof input.swingTradePlan?.entryLow === 'number' && Number.isFinite(input.swingTradePlan.entryLow)
        ? input.swingTradePlan.entryLow
        : null,
    entryHigh:
      typeof input.swingTradePlan?.entryHigh === 'number' && Number.isFinite(input.swingTradePlan.entryHigh)
        ? input.swingTradePlan.entryHigh
        : null,
    stopLoss:
      typeof input.swingTradePlan?.stopLoss === 'number' && Number.isFinite(input.swingTradePlan.stopLoss)
        ? input.swingTradePlan.stopLoss
        : null,
    target1:
      typeof input.swingTradePlan?.target1 === 'number' && Number.isFinite(input.swingTradePlan.target1)
        ? input.swingTradePlan.target1
        : null,
    target2:
      typeof input.swingTradePlan?.target2 === 'number' && Number.isFinite(input.swingTradePlan.target2)
        ? input.swingTradePlan.target2
        : null,
    avwapState:
      typeof input.swingTradePlan?.avwapState === 'string' ? input.swingTradePlan.avwapState : null,
    closePrice:
      typeof input.swingTradePlan?.closePrice === 'number' && Number.isFinite(input.swingTradePlan.closePrice)
        ? input.swingTradePlan.closePrice
        : null,
  };

  const targetNotePart =
    targetPrice12m !== null
      ? `12M broker target ${formatInrCompact(targetPrice12m)}`
      : `12M broker view (${rating}, target unavailable)`;
  const pitTailNote =
    pitStatus === 'PIT_FUTURE_OR_UNVERIFIED'
      ? ` [PIT_FUTURE_OR_UNVERIFIED: ${reportDate} > ${cleanAsOfDate}]`
      : pitStatus === 'DATE_UNAVAILABLE'
        ? ' [DATE_UNAVAILABLE]'
        : '';
  const valuationAndHorizonNote = `${targetNotePart} sirf shadow note hai — swing Entry, SL Floor, T1/T2 (T+1..T+21) se alag.${pitTailNote}`;

  let swingFit: string;
  if (pitStatus === 'PIT_FUTURE_OR_UNVERIFIED') {
    swingFit =
      'Shadow-only (Max 50% cap): Report date active session se aage hai (PIT_FUTURE_OR_UNVERIFIED), isliye is EOD/historical swing setup mein use na karein.';
  } else if (rating === 'SELL') {
    swingFit =
      'Shadow-only (Max 50% cap): Broker view negative (SELL) hai — price/AVWAP breakdown risk par high caution rakhein aur size na badhayein.';
  } else if (isFno === true) {
    swingFit = `Shadow-only (Max 50% cap): [F&O] expiry-week ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 fast-SL risk rehta hai; price/AVWAP confirmation aur 2-bar hold ke bina size na badhayein.`;
  } else if (thesisInfo.supportiveThesis || rating === 'BUY') {
    swingFit =
      'Shadow-only (Max 50% cap): Fundamental thesis supportive hai, lekin price/AVWAP confirmation aur 2-bar hold ke bina size na badhayein.';
  } else {
    swingFit =
      'Shadow-only (Max 50% cap): Price/AVWAP confirmation, RVOL/Delivery support aur 2-bar hold ke bina swing size na badhayein.';
  }

  const coreResult: Omit<BrokerReportAnalysisResult, 'telegramPreviewText'> = {
    ok: true,
    readOnly: true,
    symbol,
    symbolBadge,
    isFno,
    universePitStatus,
    pitStatus,
    horizon: '12M_BROKER_SHADOW',
    verified: false,
    overwroteSwingLevels: false,
    shadowGuard: {
      observationStatus: 'SHADOW_UNVERIFIED',
      capPct: 50,
      autoBoostBlocked: true,
      horizonMismatch: true,
    },
    brokerMeta: {
      broker,
      rating,
      targetPrice12m,
      reportDate,
      asOfDate: cleanAsOfDate,
    },
    swingHorizon: {
      horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
      overwroteSwingLevels: false,
      referencePlan,
    },
    hinglishSummary: {
      keyThesis: thesisInfo.fullThesis,
      valuationAndHorizonNote,
      redFlags,
      swingFit,
    },
  };

  if (input.dryRun || input.telegramPreview || input.includeTelegramPreview) {
    return {
      ...coreResult,
      telegramPreviewText: formatTelegramPreviewText(
        coreResult,
        thesisInfo.compactThesis,
        shortRedFlags
      ),
    };
  }
  return coreResult;
}
