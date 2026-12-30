import type { DailyBhavRow } from '../src/types/trading.ts';
import type { BrokerCallShadowNote } from './brokerCallExtractor.ts';
import type { ObservationSnapshot } from './brainObservationDNA.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { isPublishedOnOrBeforeAsOfDate } from './shortlistCatalystNormalizer.ts';
import { computeStructuralInvalidationFloor } from './aiAdvisorAgent.ts';
import {
  resolveAvwapProxyReadOnly,
} from './stockBehaviorLedger.ts';
import { FNO_EXPIRY_WEEK_FAST_SL_PCT } from './universeMembership.ts';
import {
  computeTrendTemplateFromHistory,
  formatTrendTemplateBriefLine,
  type TrendTemplateReadOnlyTelemetry,
} from './trendTemplateShadow.ts';
import {
  getCatalystSidecarForSymbol,
  type CatalystSidecarItem,
  type CatalystSidecarFreshness,
} from './catalystSidecar.ts';

export const MAX_SHORTLIST_DEBATE_ITEMS = 3 as const;
export const SHORTLIST_DEBATE_SHADOW_CAP_PCT = 50 as const;

export type ShortlistDebateVerdict =
  | 'PROCEED_CAUTIOUS'
  | 'SHADOW_ONLY'
  | 'NO_TRADE_WAIT';

export interface ShortlistDebateFilingInput {
  headline?: string | null;
  publishedAtUtc?: string | null;
  publishedIstLabel?: string | null;
  source?: string | null;
  exchange?: string | null;
  sentiment?: string | null;
  sourceUrl?: string | null;
  sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED' | null;
}

export interface ShortlistDebateCandidateInput {
  symbol: string;
  asOfDate: string | null | undefined;
  closePrice?: number | null;
  changePct?: number | null;
  rvol?: number | null;
  delivPer?: number | null;
  deliveryCategory?: string | null;
  avwapState?: string | null;
  avwapDistancePct?: number | null;
  anchorType?: string | null;
  stopLoss?: number | null;
  invalidationFloor?: number | null;
  entryLow?: number | null;
  entryHigh?: number | null;
  target1?: number | null;
  target2?: number | null;
  displayLabel?: string | null;
  isFno?: boolean | null;
  marketRegime?: string | null;
  sectorName?: string | null;
  sectorRrgQuadrant?: string | null;
  sectorReturn1mPct?: number | null;
  daysToResult?: number | null;
  hasUpcomingResult?: boolean;
  quarantined?: boolean;
  shadowConfidenceCap?: number | null;
  filingDataStatus?:
    | 'VERIFIED_FILING'
    | 'NONE'
    | 'UNVERIFIED_SPIKE'
    | 'FILINGS_UNAVAILABLE'
    | string
    | null;
  verifiedFilings?: ReadonlyArray<ShortlistDebateFilingInput>;
  brokerCallShadow?: BrokerCallShadowNote | null;
  brokerRedFlags?: ReadonlyArray<string>;
  observationDna?: ObservationSnapshot | null;
  history?: ReadonlyArray<DailyBhavRow>;
  trendTemplate?: TrendTemplateReadOnlyTelemetry | null;
  catalystSidecarItems?: ReadonlyArray<CatalystSidecarItem> | null;
}

export interface ShortlistDebateItem {
  symbol: string;
  displayLabel: string | null;
  asOfDate: string | null;
  horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING';
  pitStatus: 'PIT_VALID' | 'PIT_FILTERED_PARTIAL' | 'DATE_UNAVAILABLE';
  evidenceStatus: 'COMPLETE' | 'INSUFFICIENT_EVIDENCE';
  abstentionReason: string | null;
  bullCase: string;
  bearCase: string;
  filingEvidence?: Array<{
    headline: string;
    publishedAtUtc: string | null;
    source: string | null;
    exchange: string | null;
    sourceUrl: string | null;
    sourceVerification: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
  }>;
  invalidatingTrigger: string;
  invalidatingPriceFloor: number | null;
  verdict: ShortlistDebateVerdict;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: number;
    autoBoostBlocked: true;
  };
  brokerShadowIsolated: {
    brokerHouse: string;
    brokerRating: string;
    brokerTarget12m: number | null;
    reportDate: string;
    sourceUrl?: string | null;
    publishedAtUtc?: string | null;
    horizon: '12M_BROKER_SHADOW';
    verified: false;
    overwroteSwingLevels: false;
  } | null;
  trendTemplate?: TrendTemplateReadOnlyTelemetry | null;
  catalystSidecar?: {
    freshness: CatalystSidecarFreshness;
    items: CatalystSidecarItem[];
    hasBearishWarning: boolean;
  } | null;
}

export interface ShortlistDebateResult {
  readOnly: true;
  asOfDate: string | null;
  maxItemsCap: typeof MAX_SHORTLIST_DEBATE_ITEMS;
  candidatePoolCount: number;
  evaluatedCount: number;
  items: ShortlistDebateItem[];
}

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNum(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function fmtInr(val: number | null | undefined): string {
  if (!isFinitePositive(val)) return 'UNAVAILABLE';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function evaluateShortlistDebateCandidate(
  input: ShortlistDebateCandidateInput
): ShortlistDebateItem {
  const symbol = String(input.symbol || '').trim().toUpperCase() || 'UNKNOWN';
  const rawAsOf = typeof input.asOfDate === 'string' ? input.asOfDate.trim() : '';
  const hasValidAsOf = Boolean(rawAsOf && isValidIsoCalendarDateFast(rawAsOf));
  const asOfDate = hasValidAsOf ? rawAsOf : null;

  // Fallback AVWAP resolution from bars strictly <= asOfDate if not supplied
  let avwapState = typeof input.avwapState === 'string' ? input.avwapState.trim() : '';
  let avwapDistPct = isFiniteNum(input.avwapDistancePct) ? input.avwapDistancePct : null;
  let invalidationFloor = isFinitePositive(input.invalidationFloor)
    ? input.invalidationFloor
    : null;

  if (asOfDate && Array.isArray(input.history) && input.history.length > 0) {
    const resolvedAvwap = resolveAvwapProxyReadOnly({
      history: input.history,
      asOfDate,
      quarantined: Boolean(input.quarantined),
    });
    if (resolvedAvwap.avwapSource === 'QUARANTINED') {
      avwapState = 'QUARANTINED';
      avwapDistPct = null;
      invalidationFloor = null;
    } else if (!avwapState || avwapDistPct === null || invalidationFloor === null) {
      const computedAvwap = resolvedAvwap.avwapProxy;
      if (!avwapState && computedAvwap?.primaryRetestState) {
        avwapState = computedAvwap.primaryRetestState;
      }
      if (avwapDistPct === null && isFiniteNum(computedAvwap?.primaryDistancePct)) {
        avwapDistPct = computedAvwap!.primaryDistancePct;
      }
      const computedFloor = computeStructuralInvalidationFloor(
        input.history,
        asOfDate,
        computedAvwap
      );
      if (invalidationFloor === null && isFinitePositive(computedFloor)) {
        invalidationFloor = computedFloor;
      }
    }
  }

  // Strict PIT filtering on filings (publishedAt <= asOfDate; fail closed if undated or > asOfDate)
  let pitFilteredFutureOrUndated = false;
  const rawFilings = Array.isArray(input.verifiedFilings) ? input.verifiedFilings : [];
  const pitFilings = rawFilings.filter((f) => {
    if (!asOfDate) {
      pitFilteredFutureOrUndated = true;
      return false;
    }
    const ts = f?.publishedAtUtc || f?.publishedIstLabel || '';
    const ok = isPublishedOnOrBeforeAsOfDate(ts, asOfDate);
    if (!ok) pitFilteredFutureOrUndated = true;
    return ok;
  });

  // Strict PIT isolation for 12M broker call shadow note (verified: false, never overwrites T+1..T+21)
  let brokerShadowIsolated: ShortlistDebateItem['brokerShadowIsolated'] = null;
  if (input.brokerCallShadow) {
    const note = input.brokerCallShadow;
    if (asOfDate && isPublishedOnOrBeforeAsOfDate(note.reportDate, asOfDate)) {
      brokerShadowIsolated = {
        brokerHouse: note.brokerHouse,
        brokerRating: note.brokerRating,
        brokerTarget12m: note.brokerTarget12m ?? null,
        reportDate: note.reportDate,
        sourceUrl: note.sourceUrl ?? null,
        publishedAtUtc: note.publishedAtUtc ?? null,
        horizon: '12M_BROKER_SHADOW',
        verified: false,
        overwroteSwingLevels: false,
      };
    } else {
      pitFilteredFutureOrUndated = true;
    }
  }

  const pitStatus: ShortlistDebateItem['pitStatus'] = !asOfDate
    ? 'DATE_UNAVAILABLE'
    : pitFilteredFutureOrUndated
      ? 'PIT_FILTERED_PARTIAL'
      : 'PIT_VALID';

  const normalizedAvwapState = avwapState.toUpperCase();
  const avwapAvailable =
    Boolean(normalizedAvwapState) &&
    !['UNAVAILABLE', 'INSUFFICIENT_DATA', 'NONE'].includes(normalizedAvwapState);
  const rvolDelivAvailable = isFiniteNum(input.rvol) && isFiniteNum(input.delivPer);
  const filingStatusUpper = String(input.filingDataStatus || '').trim().toUpperCase();
  const filingsFeedAvailable =
    Boolean(asOfDate) &&
    ((filingStatusUpper === 'NONE' && rawFilings.length === 0 && pitFilings.length === 0) ||
      (filingStatusUpper === 'VERIFIED_FILING' && pitFilings.length > 0));

  const missingParts: string[] = [];
  if (!rvolDelivAvailable) missingParts.push('RVOL/Delivery %');
  if (!avwapAvailable) missingParts.push('AVWAP anchor/distance');
  if (!filingsFeedAvailable) missingParts.push('PIT NSE/BSE filing feed');

  const evidenceStatus: ShortlistDebateItem['evidenceStatus'] =
    missingParts.length === 0 ? 'COMPLETE' : 'INSUFFICIENT_EVIDENCE';

  const tradeStopLoss = isFinitePositive(input.stopLoss) ? input.stopLoss : null;
  let invalidatingPriceFloor: number | null = null;
  if (invalidationFloor !== null && tradeStopLoss !== null) {
    invalidatingPriceFloor = Number(Math.max(invalidationFloor, tradeStopLoss).toFixed(2));
  } else {
    invalidatingPriceFloor = invalidationFloor ?? tradeStopLoss;
  }

  // Build concise Hinglish Bull Case
  const bullSignals: string[] = [];
  if (avwapAvailable) {
    const distLabel =
      avwapDistPct !== null ? `, ${avwapDistPct >= 0 ? '+' : ''}${avwapDistPct.toFixed(2)}%` : '';
    bullSignals.push(`Price ${fmtInr(input.closePrice)} AVWAP (${normalizedAvwapState}${distLabel}) par hold kar rahi hai`);
  }
  if (rvolDelivAvailable) {
    const cat = input.deliveryCategory ? ` [${input.deliveryCategory}]` : '';
    bullSignals.push(`RVOL ${input.rvol!.toFixed(2)}x aur Delivery ${input.delivPer!.toFixed(1)}%${cat} accumulation dikhati hai`);
  }
  if (pitFilings.length > 0) {
    const topF = pitFilings[0];
    const headline = String(topF.headline || '').trim();
    const shortH = headline.length > 75 ? `${headline.slice(0, 72)}...` : headline;
    bullSignals.push(
      `PIT filing (${topF.exchange || topF.source || 'NSE/BSE'}${topF.sentiment ? `/${topF.sentiment}` : ''}): "${shortH}"`
    );
  } else if (filingsFeedAvailable) {
    bullSignals.push('PIT exchange filings checked — koi negative filing nahi');
  }
  if (
    typeof input.sectorRrgQuadrant === 'string' &&
    ['LEADING', 'IMPROVING'].includes(input.sectorRrgQuadrant.toUpperCase())
  ) {
    bullSignals.push(
      `${input.sectorName || 'Sector'} RRG ${input.sectorRrgQuadrant.toUpperCase()} mein hai`
    );
  }

  const bullCase =
    bullSignals.length > 0
      ? bullSignals.join('; ') + '.'
      : 'INSUFFICIENT_EVIDENCE / WAIT: Valid price/AVWAP, RVOL/Delivery, ya PIT filing support abhi missing hai.';

  // Build concise Hinglish Bear Case
  const bearRisks: string[] = [];
  if (input.quarantined || normalizedAvwapState === 'QUARANTINED') {
    bearRisks.push('Corporate-action/data discontinuity quarantine active hai');
  }
  if (input.hasUpcomingResult || (isFiniteNum(input.daysToResult) && input.daysToResult <= 14)) {
    const daysTxt = isFiniteNum(input.daysToResult) ? `${input.daysToResult} din mein` : 'aane wala';
    bearRisks.push(`Result event risk (${daysTxt}) ke kaaran gap/whipsaw khatra`);
  }
  if (input.isFno === true) {
    bearRisks.push(
      `[F&O] expiry-week whipsaw risk (${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 fast SL)`
    );
  }
  if (avwapDistPct !== null && avwapDistPct > 8) {
    bearRisks.push(
      `AVWAP se +${avwapDistPct.toFixed(1)}% extension par profit-booking / overhead supply aa sakti hai`
    );
  }
  if (
    (typeof input.sectorRrgQuadrant === 'string' &&
      ['LAGGING', 'WEAKENING'].includes(input.sectorRrgQuadrant.toUpperCase())) ||
    (isFiniteNum(input.sectorReturn1mPct) && input.sectorReturn1mPct < -2)
  ) {
    bearRisks.push(
      `${input.sectorName || 'Sector'} drag (${input.sectorRrgQuadrant || 'WEAK'}${
        isFiniteNum(input.sectorReturn1mPct) ? `, 1M ${input.sectorReturn1mPct.toFixed(1)}%` : ''
      })`
    );
  }
  if (filingStatusUpper === 'UNVERIFIED_SPIKE' || (pitFilings.length === 0 && isFiniteNum(input.rvol) && input.rvol >= 2)) {
    bearRisks.push('Bina verified NSE/BSE filing ke tezi — proof pending (50% shadow cap)');
  }
  if (Array.isArray(input.brokerRedFlags) && input.brokerRedFlags.length > 0) {
    bearRisks.push(`Broker/fundamental flag: ${input.brokerRedFlags[0]}`);
  }
  if (brokerShadowIsolated) {
    bearRisks.push(
      `12M Broker Shadow (${brokerShadowIsolated.brokerHouse} ${brokerShadowIsolated.brokerRating}${
        brokerShadowIsolated.brokerTarget12m ? ` ₹${brokerShadowIsolated.brokerTarget12m}` : ''
      }, unverified) swing horizon par apply nahi hota`
    );
  }
  if (missingParts.length > 0) {
    bearRisks.push(`Missing evidence (${missingParts.join(', ')}) par conviction banana unsafe hai`);
  }

  const rawSidecar =
    input.catalystSidecarItems !== undefined
      ? input.catalystSidecarItems
      : getCatalystSidecarForSymbol(symbol);
  const sidecarItems = Array.isArray(rawSidecar) ? [...rawSidecar] : [];
  const hasBearishWarning = sidecarItems.some((it) => it.isBearishWarning);

  if (hasBearishWarning) {
    const warningItem = sidecarItems.find((it) => it.isBearishWarning);
    const snip = warningItem?.headline ? warningItem.headline.slice(0, 90) : 'Risk alert detected';
    bearRisks.push(`Catalyst Sidecar 3.1 BEARISH_WARNING: ${snip} [Context Only, SL untouched]`);
  }
  const bullishSidecar = sidecarItems.find((it) => it.sentiment === 'BULLISH' && !it.isBearishWarning);
  if (bullishSidecar) {
    bullSignals.push(`Catalyst Sidecar 3.1: ${bullishSidecar.headline.slice(0, 80)}`);
  }

  const resolvedTrendTemplate: TrendTemplateReadOnlyTelemetry | null =
    input.trendTemplate !== undefined
      ? input.trendTemplate
      : asOfDate && Array.isArray(input.history) && input.history.length > 0
        ? computeTrendTemplateFromHistory({
            symbol,
            asOfDate,
            history: input.history,
          })
        : null;

  if (resolvedTrendTemplate?.overextension.status === 'OVEREXTENDED_NO_CHASE') {
    bearRisks.push(
      `OVEREXTENDED_NO_CHASE active (${resolvedTrendTemplate.overextension.triggeredBy.join(', ')}) — chase skip`
    );
  }

  const bearCase =
    bearRisks.length > 0
      ? bearRisks.join('; ') + '.'
      : '2-bar hold fail hone ya broad market regime Savdhaan/Defensive hone par false breakout risk.';

  // Exact Invalidating Trigger (strictly >= Pakka SL Floor & consistent with tradePlan.stopLoss)
  let invalidatingTrigger: string;
  if (invalidatingPriceFloor !== null) {
    const floorNote =
      invalidationFloor !== null && invalidatingPriceFloor > invalidationFloor
        ? ` (tradePlan SL >= Pakka SL Floor ${fmtInr(invalidationFloor)})`
        : ' (Pakka SL Floor)';
    invalidatingTrigger = `डेली क्लोज़ ${fmtInr(invalidatingPriceFloor)}${floorNote} के नीचे या AVWAP (${normalizedAvwapState || 'anchor'}) सपोर्ट टूटने पर T+1..T+21 सेटअप रद्द।`;
  } else {
    invalidatingTrigger =
      'INSUFFICIENT_EVIDENCE / WAIT: Pakka SL Floor / tradePlan stop-loss price unavailable; exact level ke bina entry cancel.';
  }

  // Verdict & Abstention logic (strictly never auto-boosts confidence above 50% SHADOW_UNVERIFIED)
  let verdict: ShortlistDebateVerdict;
  let abstentionReason: string | null = null;

  if (
    input.quarantined ||
    normalizedAvwapState === 'QUARANTINED' ||
    normalizedAvwapState === 'BROKEN_BELOW' ||
    input.hasUpcomingResult ||
    (isFiniteNum(input.daysToResult) && input.daysToResult <= 7)
  ) {
    verdict = 'NO_TRADE_WAIT';
    abstentionReason = input.quarantined
      ? 'QUARANTINED: Discontinuity/audit lock active.'
      : normalizedAvwapState === 'BROKEN_BELOW'
        ? 'NO_TRADE_WAIT: AVWAP support broken.'
        : 'NO_TRADE_WAIT: Upcoming result proximity.';
  } else if (evidenceStatus === 'INSUFFICIENT_EVIDENCE') {
    verdict = 'NO_TRADE_WAIT';
    abstentionReason = `INSUFFICIENT_EVIDENCE / WAIT: ${missingParts.join(', ')} missing — conviction nahi banayi.`;
  } else if (
    filingStatusUpper === 'UNVERIFIED_SPIKE' ||
    pitFilings.length === 0 ||
    String(input.marketRegime || '').toUpperCase().includes('DEFENSIVE') ||
    input.observationDna?.funnel.stage2Observation.status === 'SHADOW_UNVERIFIED'
  ) {
    verdict = 'SHADOW_ONLY';
  } else {
    verdict = 'PROCEED_CAUTIOUS';
  }

  const boundedCap = isFinitePositive(input.shadowConfidenceCap)
    ? Math.min(SHORTLIST_DEBATE_SHADOW_CAP_PCT, Math.round(input.shadowConfidenceCap))
    : SHORTLIST_DEBATE_SHADOW_CAP_PCT;

  return {
    symbol,
    displayLabel:
      typeof input.displayLabel === 'string' && input.displayLabel.trim()
        ? input.displayLabel.trim()
        : input.isFno === true
          ? '[F&O]'
          : input.isFno === false
            ? '[N500-CASH]'
            : null,
    asOfDate,
    horizon: 'T_PLUS_1_TO_T_PLUS_21_SWING',
    pitStatus,
    evidenceStatus,
    abstentionReason,
    bullCase,
    bearCase,
    filingEvidence: pitFilings.map((filing) => {
      let sourceUrl: string | null = null;
      try {
        const url = new URL(String(filing.sourceUrl ?? ''));
        if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048) sourceUrl = url.toString();
      } catch { /* no clickable link for untrusted or missing source URL */ }
      return {
        headline: String(filing.headline ?? '').slice(0, 180),
        publishedAtUtc: filing.publishedAtUtc ?? null,
        source: filing.source ?? null,
        exchange: filing.exchange ?? null,
        sourceUrl,
        sourceVerification: filing.sourceVerification ?? 'UNVERIFIED',
      };
    }),
    invalidatingTrigger,
    invalidatingPriceFloor,
    verdict,
    shadowGuard: {
      observationStatus: 'SHADOW_UNVERIFIED',
      capPct: boundedCap,
      autoBoostBlocked: true,
    },
    brokerShadowIsolated,
    ...(resolvedTrendTemplate ? { trendTemplate: resolvedTrendTemplate } : {}),
    ...(sidecarItems.length > 0
      ? {
          catalystSidecar: {
            freshness: sidecarItems[0].freshness,
            items: sidecarItems,
            hasBearishWarning,
          },
        }
      : {}),
  };
}

export function buildShortlistDebatePass(
  candidates: ReadonlyArray<ShortlistDebateCandidateInput>,
  options?: { asOfDate?: string | null; maxItems?: number }
): ShortlistDebateResult {
  const cap = Math.min(
    MAX_SHORTLIST_DEBATE_ITEMS,
    Math.max(1, Math.floor(options?.maxItems ?? MAX_SHORTLIST_DEBATE_ITEMS))
  );
  const seen = new Set<string>();
  const topCandidates: ShortlistDebateCandidateInput[] = [];
  for (const c of candidates) {
    if (!c || !c.symbol) continue;
    const sym = c.symbol.trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    topCandidates.push(c);
    if (topCandidates.length >= cap) break;
  }

  const effectiveAsOf =
    typeof options?.asOfDate === 'string' && isValidIsoCalendarDateFast(options.asOfDate.trim())
      ? options.asOfDate.trim()
      : topCandidates.find(
          (c) => typeof c.asOfDate === 'string' && isValidIsoCalendarDateFast(c.asOfDate.trim())
        )?.asOfDate?.trim() ?? null;

  const items = topCandidates.map((c) =>
    evaluateShortlistDebateCandidate({
      ...c,
      asOfDate: c.asOfDate ?? effectiveAsOf,
    })
  );

  return {
    readOnly: true,
    asOfDate: effectiveAsOf,
    maxItemsCap: MAX_SHORTLIST_DEBATE_ITEMS,
    candidatePoolCount: candidates.length,
    evaluatedCount: items.length,
    items,
  };
}

export function formatShortlistDebateHinglishBlock(result: ShortlistDebateResult): string[] {
  if (!result || !Array.isArray(result.items) || result.items.length === 0) {
    return [];
  }
  const lines: string[] = [
    `• Top-${result.items.length} Bull vs Bear Debate (T+1..T+21 | Shadow Max ${SHORTLIST_DEBATE_SHADOW_CAP_PCT}%):`,
  ];
  for (const item of result.items.slice(0, MAX_SHORTLIST_DEBATE_ITEMS)) {
    const tag = item.displayLabel ? ` ${item.displayLabel}` : '';
    const verdictLabel =
      item.evidenceStatus === 'INSUFFICIENT_EVIDENCE'
        ? `${item.verdict} (INSUFFICIENT_EVIDENCE / WAIT)`
        : `${item.verdict} (Cap <= ${item.shadowGuard.capPct}%)`;
    lines.push(`  - ${item.symbol}${tag} [${verdictLabel}]:`);
    lines.push(`    Bull: ${item.bullCase}`);
    lines.push(`    Bear: ${item.bearCase}`);
    if (item.trendTemplate) {
      lines.push(`    ${formatTrendTemplateBriefLine(item.trendTemplate)}`);
    }
    if (item.catalystSidecar && item.catalystSidecar.items.length > 0) {
      const top = item.catalystSidecar.items[0];
      const warnTag = item.catalystSidecar.hasBearishWarning ? ' [BEARISH_WARNING]' : '';
      lines.push(`    Catalyst Sidecar 3.1 [${item.catalystSidecar.freshness}]: ${top.headline.slice(0, 90)}${warnTag} (read-only context)`);
    }
    lines.push(`    Invalidation: ${item.invalidatingTrigger}`);
  }
  return lines;
}
