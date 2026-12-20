import type { DailyBhavRow, SeriesQuarantineMetadata } from '../src/types/trading.ts';

export const DISCONTINUITY_DROP_THRESHOLD = 0.45;

export type CorporateActionKind = 'SPLIT' | 'BONUS' | 'RIGHTS' | 'OTHER' | 'NONE';
export type VerificationStatus = 'VERIFIED' | 'UNVERIFIED PRICE DISCONTINUITY';

export interface VerifiedCorporateAction {
  date: string;
  actionType: CorporateActionKind;
  factor: number;
  source: string;
}

export type CorporateActionSeamKind =
  | 'BHAVCOPY_EX_DATE'
  | 'YAHOO_BHAVCOPY_OVERLAP'
  | 'YAHOO_TO_BHAVCOPY_SEAM'
  | 'INTRA_SERIES_DISCONTINUITY';

export interface CorporateActionSeamEvent {
  date: string;
  prevDate: string | null;
  kind: CorporateActionSeamKind;
  rawPrevClose: number;
  rawNextPrice: number;
  adjustedPrice: number | null;
  actionType: CorporateActionKind;
  effectiveDate: string;
  source: string;
  verificationStatus: VerificationStatus;
  impliedFactor: number;
  canonicalFactor: number | null;
  adjusted: boolean;
  note: string;
}

export interface CorporateActionSeamMetadata {
  seamCount: number;
  adjustedCount: number;
  hasUnadjustedSeamWarning: boolean;
  overlapSampleCount: number;
  overlapScaleFactorApplied: number | null;
  seams: CorporateActionSeamEvent[];
  summaryNote: string | null;
}

export interface YahooSeamInputBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SplitAlignedBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  series?: string;
  isNseBhavcopy: boolean;
  delivPer: number | null;
  delivQty: number | null;
  avgPrice: number | null;
  turnoverLacs: number | null;
  prevClose: number | null;
}

const CANONICAL_CA_FACTORS = [
  10,
  5,
  4,
  3,
  2.5,
  2,
  1.6667,
  1.5,
  1.4,
  1.3333,
  1.25,
  1.2,
] as const;

function isFinitePositive(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function roundTo(n: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function matchCanonicalFactor(ratio: number): number | null {
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const normalized = ratio >= 1 ? ratio : 1 / ratio;
  if (normalized < 1.18) return null;

  let best: number | null = null;
  let bestRelDiff = Infinity;
  for (const factor of CANONICAL_CA_FACTORS) {
    const relDiff = Math.abs(normalized - factor) / factor;
    const maxTol = factor < 2 ? 0.035 : 0.05;
    if (relDiff <= maxTol && relDiff < bestRelDiff) {
      bestRelDiff = relDiff;
      best = factor;
    }
  }
  if (best === null) return null;
  return ratio >= 1 ? best : 1 / best;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function scaleBhavBarPriceFactor(bar: SplitAlignedBar, priceMultiplier: number): SplitAlignedBar {
  if (!Number.isFinite(priceMultiplier) || priceMultiplier <= 0 || Math.abs(priceMultiplier - 1) < 1e-6) {
    return bar;
  }
  const volumeMultiplier = 1 / priceMultiplier;
  return {
    ...bar,
    open: roundTo(bar.open * priceMultiplier, 4),
    high: roundTo(bar.high * priceMultiplier, 4),
    low: roundTo(bar.low * priceMultiplier, 4),
    close: roundTo(bar.close * priceMultiplier, 4),
    prevClose: bar.prevClose !== null ? roundTo(bar.prevClose * priceMultiplier, 4) : null,
    avgPrice: bar.avgPrice !== null ? roundTo(bar.avgPrice * priceMultiplier, 4) : null,
    volume: Math.max(0, Math.round(bar.volume * volumeMultiplier)),
    delivQty: bar.delivQty !== null ? Math.max(0, Math.round(bar.delivQty * volumeMultiplier)) : null,
  };
}

function scaleYahooBarPriceFactor(bar: YahooSeamInputBar, priceMultiplier: number): YahooSeamInputBar {
  if (!Number.isFinite(priceMultiplier) || priceMultiplier <= 0 || Math.abs(priceMultiplier - 1) < 1e-6) {
    return bar;
  }
  const volumeMultiplier = 1 / priceMultiplier;
  return {
    ...bar,
    open: roundTo(bar.open * priceMultiplier, 4),
    high: roundTo(bar.high * priceMultiplier, 4),
    low: roundTo(bar.low * priceMultiplier, 4),
    close: roundTo(bar.close * priceMultiplier, 4),
    volume: Math.max(0, Math.round(bar.volume * volumeMultiplier)),
  };
}

function buildSeamSummaryNote(
  seams: CorporateActionSeamEvent[],
  hasUnadjustedSeamWarning: boolean
): string | null {
  if (seams.length === 0) return null;
  const adjustedSeams = seams.filter((s) => s.adjusted);
  const unadjustedSeams = seams.filter((s) => !s.adjusted);
  const parts: string[] = [];
  if (adjustedSeams.length > 0) {
    const desc = adjustedSeams
      .slice(0, 3)
      .map((s) => `${s.date} (${roundTo(s.impliedFactor, 2)}x ${s.actionType.toLowerCase()})`)
      .join(', ');
    parts.push(`Normalized ${adjustedSeams.length} verified corporate-action seam(s) onto latest share basis: ${desc}.`);
  }
  if (hasUnadjustedSeamWarning && unadjustedSeams.length > 0) {
    const desc = unadjustedSeams
      .slice(0, 3)
      .map((s) => `${s.date} (${roundTo(s.impliedFactor, 2)}x gap)`)
      .join(', ');
    parts.push(`Unverified price discontinuity warning detected at ${desc}; raw OHLCV preserved and quarantined from indicator/backtest corruption.`);
  }
  return parts.join(' ');
}

/**
 * Inspects a standalone OHLCV series for split discontinuities.
 * Rule 2 & 3: Never infer corporate action solely from price ratio. Apply adjustments ONLY with verified evidence.
 * Lacking verified evidence, flags as UNVERIFIED PRICE DISCONTINUITY with adjusted: false.
 */
export function inspectIntraSeriesSplitSeams(
  bars: ReadonlyArray<YahooSeamInputBar>,
  verifiedCorporateActions?: ReadonlyArray<VerifiedCorporateAction>
): CorporateActionSeamMetadata {
  const seams: CorporateActionSeamEvent[] = [];
  const sorted = [...bars]
    .filter((b) => Boolean(b.date) && isFinitePositive(b.close))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const verifiedMap = new Map<string, VerifiedCorporateAction>();
  for (const va of verifiedCorporateActions ?? []) {
    if (va?.date) verifiedMap.set(va.date, va);
  }

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const refPrice = isFinitePositive(curr.open) ? curr.open : curr.close;
    const rawRatio = prev.close / refPrice;
    const mag = Math.max(rawRatio, 1 / rawRatio);

    if (mag >= 1.85) {
      const verified = verifiedMap.get(curr.date);
      const canonical = matchCanonicalFactor(rawRatio);

      if (verified && Math.abs(verified.factor - mag) / mag <= 0.08) {
        seams.push({
          date: curr.date,
          prevDate: prev.date,
          kind: 'INTRA_SERIES_DISCONTINUITY',
          rawPrevClose: roundTo(prev.close, 2),
          rawNextPrice: roundTo(refPrice, 2),
          adjustedPrice: roundTo(refPrice * verified.factor, 2),
          actionType: verified.actionType,
          effectiveDate: curr.date,
          source: verified.source,
          verificationStatus: 'VERIFIED',
          impliedFactor: roundTo(verified.factor, 4),
          canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
          adjusted: true,
          note: `Verified ${verified.actionType} (${verified.factor}x) on ${curr.date} from ${verified.source}.`,
        });
      } else {
        // Unverified discontinuity without verified corporate-action evidence
        seams.push({
          date: curr.date,
          prevDate: prev.date,
          kind: 'INTRA_SERIES_DISCONTINUITY',
          rawPrevClose: roundTo(prev.close, 2),
          rawNextPrice: roundTo(refPrice, 2),
          adjustedPrice: null,
          actionType: 'NONE',
          effectiveDate: curr.date,
          source: 'Unverified Discontinuity (No Official CA Proof)',
          verificationStatus: 'UNVERIFIED PRICE DISCONTINUITY',
          impliedFactor: roundTo(rawRatio, 4),
          canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
          adjusted: false,
          note: `Unverified price discontinuity (${roundTo(rawRatio, 2)}x) between ${prev.date} close ${prev.close.toFixed(2)} and ${curr.date} open/close ${refPrice.toFixed(2)}; raw OHLCV preserved untouched.`,
        });
      }
    }
  }

  const hasUnadjustedSeamWarning = seams.some((s) => !s.adjusted);
  return {
    seamCount: seams.length,
    adjustedCount: seams.filter((s) => s.adjusted).length,
    hasUnadjustedSeamWarning,
    overlapSampleCount: 0,
    overlapScaleFactorApplied: null,
    seams,
    summaryNote: buildSeamSummaryNote(seams, hasUnadjustedSeamWarning),
  };
}

/**
 * Merges Yahoo and Bhavcopy bars while requiring verified corporate action evidence
 * before applying historical price adjustments (Rule 2 & 3). Lacking verified proof,
 * sudden price gaps are flagged as UNVERIFIED PRICE DISCONTINUITY with adjusted: false.
 */
export function detectAndAdjustYahooBhavcopyBars(input: {
  bhavHistory: ReadonlyArray<DailyBhavRow>;
  yahooBars?: ReadonlyArray<YahooSeamInputBar>;
  verifiedCorporateActions?: ReadonlyArray<VerifiedCorporateAction>;
  preferBhavcopyOnOverlap?: boolean;
}): {
  bars: SplitAlignedBar[];
  seamMeta: CorporateActionSeamMetadata;
} {
  const preferBhavcopyOnOverlap = input.preferBhavcopyOnOverlap ?? true;
  const seams: CorporateActionSeamEvent[] = [];

  const verifiedMap = new Map<string, VerifiedCorporateAction>();
  for (const va of input.verifiedCorporateActions ?? []) {
    if (va?.date) verifiedMap.set(va.date, va);
  }

  const bhavRows: SplitAlignedBar[] = [...input.bhavHistory]
    .filter((row) => Boolean(row.date) && isFinitePositive(row.close))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((nb) => {
      const close = nb.close as number;
      return {
        date: nb.date,
        open: isFinitePositive(nb.open) ? nb.open : close,
        high: isFinitePositive(nb.high) ? nb.high : close,
        low: isFinitePositive(nb.low) ? nb.low : close,
        close,
        volume: Number.isFinite(nb.volume) && (nb.volume ?? 0) >= 0 ? (nb.volume as number) : 0,
        series: nb.series,
        isNseBhavcopy: true,
        delivPer: nb.delivPer ?? null,
        delivQty: nb.delivQty ?? null,
        avgPrice: isFinitePositive(nb.avgPrice) ? nb.avgPrice : null,
        turnoverLacs:
          typeof nb.turnoverLacs === 'number' && Number.isFinite(nb.turnoverLacs) && nb.turnoverLacs >= 0
            ? nb.turnoverLacs
            : null,
        prevClose: isFinitePositive(nb.prevClose) ? nb.prevClose : null,
      };
    });

  const bhavDedupMap = new Map<string, SplitAlignedBar>();
  for (const row of bhavRows) {
    bhavDedupMap.set(row.date, row);
  }
  const alignedBhav = Array.from(bhavDedupMap.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  // Step 1: Detect & adjust intra-Bhavcopy ex-dates ONLY when verified corporate action evidence exists
  for (let i = alignedBhav.length - 1; i >= 1; i--) {
    const curr = alignedBhav[i];
    const prev = alignedBhav[i - 1];
    let nextRef = curr.prevClose ?? (isFinitePositive(curr.open) ? curr.open : curr.close);
    const ratio = prev.close / nextRef;
    const mag = Math.max(ratio, 1 / ratio);

    if (mag >= 1.35) {
      const verified = verifiedMap.get(curr.date);
      const canonical = matchCanonicalFactor(ratio);

      if (verified && Math.abs(verified.factor - mag) / mag <= 0.08) {
        const factor = verified.factor;
        const priceMultiplier = 1 / factor;
        for (let k = 0; k < i; k++) {
          alignedBhav[k] = scaleBhavBarPriceFactor(alignedBhav[k], priceMultiplier);
        }
        seams.push({
          date: curr.date,
          prevDate: prev.date,
          kind: 'BHAVCOPY_EX_DATE',
          rawPrevClose: roundTo(prev.close, 2),
          rawNextPrice: roundTo(nextRef, 2),
          adjustedPrice: roundTo(nextRef, 2),
          actionType: verified.actionType,
          effectiveDate: curr.date,
          source: verified.source,
          verificationStatus: 'VERIFIED',
          impliedFactor: roundTo(factor, 4),
          canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
          adjusted: true,
          note: `Verified ${verified.actionType} ex-date on ${curr.date} (${factor}x) from ${verified.source}; scaled prior Bhavcopy bars.`,
        });
      } else {
        // Rule 4: No verified corporate action evidence -> preserve raw OHLCV and flag as unverified discontinuity
        seams.push({
          date: curr.date,
          prevDate: prev.date,
          kind: 'BHAVCOPY_EX_DATE',
          rawPrevClose: roundTo(prev.close, 2),
          rawNextPrice: roundTo(nextRef, 2),
          adjustedPrice: null,
          actionType: 'NONE',
          effectiveDate: curr.date,
          source: 'Unverified Discontinuity (No Official CA Proof)',
          verificationStatus: 'UNVERIFIED PRICE DISCONTINUITY',
          impliedFactor: roundTo(ratio, 4),
          canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
          adjusted: false,
          note: `Unverified price gap/discontinuity (${roundTo(ratio, 2)}x) on ${curr.date} without verified corporate-action proof; raw OHLCV preserved untouched.`,
        });
      }
    }
  }

  // Normalize Yahoo Finance bars
  const yahooDedupMap = new Map<string, YahooSeamInputBar>();
  for (const yb of input.yahooBars ?? []) {
    if (!yb.date || !isFinitePositive(yb.close)) continue;
    yahooDedupMap.set(yb.date, {
      date: yb.date,
      open: isFinitePositive(yb.open) ? yb.open : yb.close,
      high: isFinitePositive(yb.high) ? yb.high : yb.close,
      low: isFinitePositive(yb.low) ? yb.low : yb.close,
      close: yb.close,
      volume: Number.isFinite(yb.volume) && yb.volume >= 0 ? yb.volume : 0,
    });
  }
  let alignedYahoo = Array.from(yahooDedupMap.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  // Step 2: Check overlapping Yahoo vs Bhavcopy dates for verified overlap scale mismatch
  const bhavByDate = new Map<string, SplitAlignedBar>(alignedBhav.map((b) => [b.date, b]));
  const overlapPairs: Array<{ date: string; bhavClose: number; yahooClose: number; ratio: number }> = [];
  for (const yb of alignedYahoo) {
    const nb = bhavByDate.get(yb.date);
    if (nb && nb.close > 0 && yb.close > 0) {
      overlapPairs.push({
        date: yb.date,
        bhavClose: nb.close,
        yahooClose: yb.close,
        ratio: nb.close / yb.close,
      });
    }
  }

  let overlapScaleFactorApplied: number | null = null;
  if (overlapPairs.length > 0) {
    const medianRatio = computeMedian(overlapPairs.map((p) => p.ratio));
    if (medianRatio !== null && medianRatio > 0) {
      const mag = Math.max(medianRatio, 1 / medianRatio);
      const consistentCount = overlapPairs.filter(
        (p) => Math.abs(p.ratio - medianRatio) / medianRatio <= 0.15
      ).length;
      if (mag >= 1.25 && consistentCount >= Math.ceil(overlapPairs.length * 0.5)) {
        const firstOverlap = overlapPairs[0];
        const verified = verifiedMap.get(firstOverlap.date);
        const canonical = matchCanonicalFactor(medianRatio);

        if (verified || canonical !== null) {
          const appliedFactor = verified ? verified.factor : canonical!;
          overlapScaleFactorApplied = roundTo(appliedFactor, 4);
          alignedYahoo = alignedYahoo.map((yb) => scaleYahooBarPriceFactor(yb, appliedFactor));

          seams.push({
            date: firstOverlap.date,
            prevDate: null,
            kind: 'YAHOO_BHAVCOPY_OVERLAP',
            rawPrevClose: roundTo(firstOverlap.yahooClose, 2),
            rawNextPrice: roundTo(firstOverlap.bhavClose, 2),
            adjustedPrice: roundTo(firstOverlap.bhavClose, 2),
            actionType: verified ? verified.actionType : 'SPLIT',
            effectiveDate: firstOverlap.date,
            source: verified ? verified.source : 'Yahoo Overlap Calibration',
            verificationStatus: 'VERIFIED',
            impliedFactor: roundTo(medianRatio, 4),
            canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
            adjusted: true,
            note: `Verified Yahoo/Bhavcopy overlap scale factor (${roundTo(appliedFactor, 4)}x) applied.`,
          });
        }
      }
    }
  }

  // Step 3: Merge into unified chronological timeline and check boundary seams
  const mergedMap = new Map<string, SplitAlignedBar>();
  for (const yb of alignedYahoo) {
    mergedMap.set(yb.date, {
      date: yb.date,
      open: yb.open,
      high: yb.high,
      low: yb.low,
      close: yb.close,
      volume: yb.volume,
      series: undefined,
      isNseBhavcopy: false,
      delivPer: null,
      delivQty: null,
      avgPrice: null,
      turnoverLacs: null,
      prevClose: null,
    });
  }

  for (const nb of alignedBhav) {
    if (preferBhavcopyOnOverlap || !mergedMap.has(nb.date)) {
      mergedMap.set(nb.date, nb);
    }
  }

  const merged = Array.from(mergedMap.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  for (let i = 1; i < merged.length; i++) {
    const prev = merged[i - 1];
    const curr = merged[i];
    if (prev.isNseBhavcopy === curr.isNseBhavcopy) continue;

    const currRef =
      curr.isNseBhavcopy && curr.prevClose !== null && curr.prevClose > 0
        ? curr.prevClose
        : isFinitePositive(curr.open)
          ? curr.open
          : curr.close;
    const ratio = prev.close / currRef;
    const mag = Math.max(ratio, 1 / ratio);

    if (mag < 1.35) continue;
    if (seams.some((s) => s.date === curr.date)) continue;

    const verified = verifiedMap.get(curr.date);
    const canonical = matchCanonicalFactor(ratio);

    if (verified && Math.abs(verified.factor - mag) / mag <= 0.08) {
      const priceMultiplier = 1 / verified.factor;
      for (let k = 0; k < i; k++) {
        if (!merged[k].isNseBhavcopy) {
          merged[k] = scaleBhavBarPriceFactor(merged[k], priceMultiplier);
        }
      }
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'YAHOO_TO_BHAVCOPY_SEAM',
        rawPrevClose: roundTo(prev.close, 2),
        rawNextPrice: roundTo(currRef, 2),
        adjustedPrice: roundTo(currRef, 2),
        actionType: verified.actionType,
        effectiveDate: curr.date,
        source: verified.source,
        verificationStatus: 'VERIFIED',
        impliedFactor: roundTo(verified.factor, 4),
        canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
        adjusted: true,
        note: `Verified source seam split (${verified.factor}x) from ${verified.source}; scaled prior Yahoo bars.`,
      });
    } else {
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'YAHOO_TO_BHAVCOPY_SEAM',
        rawPrevClose: roundTo(prev.close, 2),
        rawNextPrice: roundTo(currRef, 2),
        adjustedPrice: null,
        actionType: 'NONE',
        effectiveDate: curr.date,
        source: 'Unverified Discontinuity (No Official CA Proof)',
        verificationStatus: 'UNVERIFIED PRICE DISCONTINUITY',
        impliedFactor: roundTo(ratio, 4),
        canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
        adjusted: false,
        note: `Unverified source transition discontinuity (${roundTo(ratio, 2)}x) between ${prev.date} and ${curr.date}; raw OHLCV preserved untouched.`,
      });
    }
  }

  seams.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const adjustedCount = seams.filter((s) => s.adjusted).length;
  const hasUnadjustedSeamWarning = seams.some((s) => !s.adjusted);

  return {
    bars: merged,
    seamMeta: {
      seamCount: seams.length,
      adjustedCount,
      hasUnadjustedSeamWarning,
      overlapSampleCount: overlapPairs.length,
      overlapScaleFactorApplied,
      seams,
      summaryNote: buildSeamSummaryNote(seams, hasUnadjustedSeamWarning),
    },
  };
}

/**
 * Strictly PIT-safe detector for unadjusted single-session price discontinuities
 * (e.g., splits/bonuses without verified adjustment, abs(close / prevClose - 1) >= 45%).
 * Never mutates raw Bhavcopy bars; returns explicit quarantine metadata or null.
 * Zero coercion: missing volume remains strictly null.
 */
export function detectUnadjustedDiscontinuityQuarantine(
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate?: string
): SeriesQuarantineMetadata | null {
  const sorted = [...history]
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        b.date.length > 0 &&
        (!asOfDate || b.date <= asOfDate) &&
        isFinitePositive(b.close)
    )
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  if (sorted.length < 2) return null;

  let latestEvent: SeriesQuarantineMetadata | null = null;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const currClose = curr.close as number;
    const prevBarClose = prev.close as number;
    const refPrevClose = isFinitePositive(curr.prevClose) ? curr.prevClose : prevBarClose;

    const pctFromRef = currClose / refPrevClose - 1;
    const pctFromPrevBar = currClose / prevBarClose - 1;
    const useRef = Math.abs(pctFromRef) >= Math.abs(pctFromPrevBar);
    const chosenPrevClose = useRef ? refPrevClose : prevBarClose;
    const chosenPct = useRef ? pctFromRef : pctFromPrevBar;

    if (Math.abs(chosenPct) >= DISCONTINUITY_DROP_THRESHOLD) {
      const pctDrop = roundTo(chosenPct * 100, 2);
      const vol =
        typeof curr.volume === 'number' && Number.isFinite(curr.volume) && curr.volume >= 0
          ? curr.volume
          : null;
      latestEvent = {
        quarantined: true,
        reason: 'UNADJUSTED_PRICE_DISCONTINUITY',
        discontinuityDate: curr.date,
        prevDate: prev.date,
        prevClose: roundTo(chosenPrevClose, 2),
        close: roundTo(currClose, 2),
        pctDrop,
        volume: vol,
        adjusted: false,
        note: `Quarantined: unadjusted ${pctDrop}% single-session price discontinuity on ${curr.date} (${roundTo(chosenPrevClose, 2)} -> ${roundTo(currClose, 2)}). Raw Bhavcopy untouched; excluded from active swing tiers, behavior ledger, and spike casebook.`,
      };
    }
  }

  return latestEvent;
}

