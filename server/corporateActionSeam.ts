import type { DailyBhavRow } from '../src/types/trading.ts';

export type CorporateActionSeamKind =
  | 'BHAVCOPY_EX_DATE'
  | 'YAHOO_BHAVCOPY_OVERLAP'
  | 'YAHOO_TO_BHAVCOPY_SEAM'
  | 'INTRA_SERIES_DISCONTINUITY';

export interface CorporateActionSeamEvent {
  date: string;
  prevDate: string | null;
  kind: CorporateActionSeamKind;
  prevClose: number;
  nextReferencePrice: number;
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

// Common NSE split and bonus factors (ratio = pre-action price / post-action price, or inverse).
const CANONICAL_CA_FACTORS = [
  10,
  5,
  4,
  3,
  2.5,
  2,
  1.6667, // 2:3 bonus (5/3)
  1.5, // 1:2 bonus or 3:2 split
  1.4, // 2:5 bonus
  1.3333, // 1:3 bonus
  1.25, // 1:4 bonus
  1.2, // 1:5 bonus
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
      .map((s) => `${s.date} (${roundTo(s.impliedFactor, 2)}x ${s.kind.toLowerCase().replace(/_/g, ' ')})`)
      .join(', ');
    parts.push(`Normalized ${adjustedSeams.length} corporate-action split/bonus seam(s) onto latest share basis: ${desc}.`);
  }
  if (hasUnadjustedSeamWarning && unadjustedSeams.length > 0) {
    const desc = unadjustedSeams
      .slice(0, 3)
      .map((s) => `${s.date} (${roundTo(s.impliedFactor, 2)}x gap)`)
      .join(', ');
    parts.push(`Unadjusted corporate-action / price discontinuity warning detected at ${desc}; review before trusting cross-seam breakouts or stops.`);
  }
  return parts.join(' ');
}

/**
 * Inspects a standalone OHLCV series (e.g. cached 3Y Yahoo Finance history) for unadjusted
 * split/bonus cliffs so callers can surface explicit warnings without mutating upstream series.
 */
export function inspectIntraSeriesSplitSeams(
  bars: ReadonlyArray<YahooSeamInputBar>
): CorporateActionSeamMetadata {
  const seams: CorporateActionSeamEvent[] = [];
  const sorted = [...bars]
    .filter((b) => Boolean(b.date) && isFinitePositive(b.close))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const refPrice = isFinitePositive(curr.open) ? curr.open : curr.close;
    const rawRatio = prev.close / refPrice;
    const mag = Math.max(rawRatio, 1 / rawRatio);
    const canonical = matchCanonicalFactor(rawRatio);

    if (mag >= 1.85 && canonical !== null) {
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'INTRA_SERIES_DISCONTINUITY',
        prevClose: roundTo(prev.close, 2),
        nextReferencePrice: roundTo(refPrice, 2),
        impliedFactor: roundTo(rawRatio, 4),
        canonicalFactor: roundTo(canonical, 4),
        adjusted: false,
        note: `Unadjusted corporate-action-like step (${roundTo(rawRatio, 2)}x) between ${prev.date} close ${prev.close.toFixed(2)} and ${curr.date} open/close ${refPrice.toFixed(2)}.`,
      });
    }
  }

  const hasUnadjustedSeamWarning = seams.length > 0;
  return {
    seamCount: seams.length,
    adjustedCount: 0,
    hasUnadjustedSeamWarning,
    overlapSampleCount: 0,
    overlapScaleFactorApplied: null,
    seams,
    summaryNote: buildSeamSummaryNote(seams, hasUnadjustedSeamWarning),
  };
}

/**
 * Merges split-adjusted Yahoo Finance bars with unadjusted NSE Bhavcopy bars while detecting and
 * normalizing split/bonus corporate-action seams onto the latest Bhavcopy share basis:
 *
 * 1. Intra-Bhavcopy ex-dates (`bhav[i].prevClose` diverging from `bhav[i-1].close` by >=1.35x, or
 *    canonical >=1.85x close/open jumps) scale older Bhavcopy bars onto the latest Bhavcopy basis.
 * 2. Overlapping Yahoo vs aligned-Bhavcopy dates calibrate any basis mismatch (`median(bhav/yahoo)`).
 * 3. Non-overlapping stitch boundaries between Yahoo-only and Bhavcopy-only dates detect canonical
 *    corporate-action factors and scale prior bars rather than silently creating fake breakouts/gaps.
 */
export function detectAndAdjustYahooBhavcopyBars(input: {
  bhavHistory: ReadonlyArray<DailyBhavRow>;
  yahooBars?: ReadonlyArray<YahooSeamInputBar>;
  preferBhavcopyOnOverlap?: boolean;
}): {
  bars: SplitAlignedBar[];
  seamMeta: CorporateActionSeamMetadata;
} {
  const preferBhavcopyOnOverlap = input.preferBhavcopyOnOverlap ?? true;
  const seams: CorporateActionSeamEvent[] = [];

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

  // Deduplicate Bhavcopy dates keeping latest entry per date
  const bhavDedupMap = new Map<string, SplitAlignedBar>();
  for (const row of bhavRows) {
    bhavDedupMap.set(row.date, row);
  }
  const alignedBhav = Array.from(bhavDedupMap.values()).sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  // Step 1: Detect & adjust intra-Bhavcopy split/bonus ex-dates backwards so all Bhavcopy bars share latest basis
  for (let i = alignedBhav.length - 1; i >= 1; i--) {
    const curr = alignedBhav[i];
    const prev = alignedBhav[i - 1];
    let detectedFactor: number | null = null;
    let canonicalFactor: number | null = null;
    let nextRef = curr.prevClose ?? curr.open;

    if (curr.prevClose !== null && curr.prevClose > 0) {
      // NSE Bhavcopy sets curr.prevClose to theoretical ex-split/bonus price on ex-date while prev.close is pre-split
      const ratio = prev.close / curr.prevClose;
      const mag = Math.max(ratio, 1 / ratio);
      const currMoveVsPrevClose = Math.abs(curr.close / curr.prevClose - 1);
      if (mag >= 1.35 && currMoveVsPrevClose <= 0.35) {
        canonicalFactor = matchCanonicalFactor(ratio);
        detectedFactor = canonicalFactor ?? ratio;
        nextRef = curr.prevClose;
      }
    }

    if (detectedFactor === null) {
      const refOpenOrClose = isFinitePositive(curr.open) ? curr.open : curr.close;
      const ratio = prev.close / refOpenOrClose;
      const mag = Math.max(ratio, 1 / ratio);
      const canonical = matchCanonicalFactor(ratio);
      if (mag >= 1.85 && canonical !== null) {
        detectedFactor = canonical;
        canonicalFactor = canonical;
        nextRef = refOpenOrClose;
      }
    }

    if (detectedFactor !== null && detectedFactor > 0) {
      const priceMultiplier = 1 / detectedFactor;
      for (let k = 0; k < i; k++) {
        alignedBhav[k] = scaleBhavBarPriceFactor(alignedBhav[k], priceMultiplier);
      }
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'BHAVCOPY_EX_DATE',
        prevClose: roundTo(prev.close, 2),
        nextReferencePrice: roundTo(nextRef, 2),
        impliedFactor: roundTo(detectedFactor, 4),
        canonicalFactor: canonicalFactor !== null ? roundTo(canonicalFactor, 4) : null,
        adjusted: true,
        note: `Bhavcopy ex-date split/bonus detected on ${curr.date} (${roundTo(detectedFactor, 2)}x); scaled prior Bhavcopy bars to current share basis.`,
      });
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

  // Step 2: Check overlapping Yahoo vs Bhavcopy dates for corporate-action scale mismatch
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
      // Confirm consistent scaling factor across overlap (at least half of pairs within 15% of median)
      const consistentCount = overlapPairs.filter(
        (p) => Math.abs(p.ratio - medianRatio) / medianRatio <= 0.15
      ).length;
      if (mag >= 1.25 && consistentCount >= Math.ceil(overlapPairs.length * 0.5)) {
        const canonical = matchCanonicalFactor(medianRatio);
        const appliedFactor = canonical ?? medianRatio;
        overlapScaleFactorApplied = roundTo(appliedFactor, 4);
        alignedYahoo = alignedYahoo.map((yb) => scaleYahooBarPriceFactor(yb, appliedFactor));

        const firstOverlap = overlapPairs[0];
        seams.push({
          date: firstOverlap.date,
          prevDate: null,
          kind: 'YAHOO_BHAVCOPY_OVERLAP',
          prevClose: roundTo(firstOverlap.yahooClose, 2),
          nextReferencePrice: roundTo(firstOverlap.bhavClose, 2),
          impliedFactor: roundTo(medianRatio, 4),
          canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
          adjusted: true,
          note: `Yahoo/Bhavcopy overlap scale mismatch (${roundTo(medianRatio, 2)}x across ${overlapPairs.length} session(s)); aligned Yahoo bars by ${roundTo(appliedFactor, 4)}x to Bhavcopy basis.`,
        });
      }
    }
  }

  // Step 3: Merge into unified chronological timeline and check source-switch boundary seams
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

  // Check boundary transitions where Yahoo-only bars meet Bhavcopy-only bars (or vice versa)
  for (let i = 1; i < merged.length; i++) {
    const prev = merged[i - 1];
    const curr = merged[i];
    if (prev.isNseBhavcopy === curr.isNseBhavcopy) continue;

    // Reference price at curr: prefer curr.prevClose if Bhavcopy & available, else curr.open/curr.close
    const currRef =
      curr.isNseBhavcopy && curr.prevClose !== null && curr.prevClose > 0
        ? curr.prevClose
        : isFinitePositive(curr.open)
          ? curr.open
          : curr.close;
    const ratio = prev.close / currRef;
    const mag = Math.max(ratio, 1 / ratio);

    if (mag < 1.35) continue;

    const canonical = matchCanonicalFactor(ratio);
    const alreadyRecordedAtDate = seams.some((s) => s.date === curr.date);
    if (alreadyRecordedAtDate) continue;

    if (canonical !== null && !prev.isNseBhavcopy && curr.isNseBhavcopy) {
      // Older Yahoo segment has pre- or stale-basis prices relative to newer Bhavcopy segment
      const priceMultiplier = 1 / canonical;
      for (let k = 0; k < i; k++) {
        if (!merged[k].isNseBhavcopy) {
          merged[k] = scaleBhavBarPriceFactor(merged[k], priceMultiplier);
        }
      }
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'YAHOO_TO_BHAVCOPY_SEAM',
        prevClose: roundTo(prev.close, 2),
        nextReferencePrice: roundTo(currRef, 2),
        impliedFactor: roundTo(ratio, 4),
        canonicalFactor: roundTo(canonical, 4),
        adjusted: true,
        note: `Yahoo-to-Bhavcopy seam on ${curr.date} matched canonical ${roundTo(canonical, 2)}x corporate-action factor; scaled prior Yahoo bars to Bhavcopy basis.`,
      });
    } else if (mag >= 1.35) {
      seams.push({
        date: curr.date,
        prevDate: prev.date,
        kind: 'YAHOO_TO_BHAVCOPY_SEAM',
        prevClose: roundTo(prev.close, 2),
        nextReferencePrice: roundTo(currRef, 2),
        impliedFactor: roundTo(ratio, 4),
        canonicalFactor: canonical !== null ? roundTo(canonical, 4) : null,
        adjusted: false,
        note: `Source transition discontinuity (${roundTo(ratio, 2)}x) between ${prev.date} (${prev.isNseBhavcopy ? 'Bhavcopy' : 'Yahoo'}) and ${curr.date} (${curr.isNseBhavcopy ? 'Bhavcopy' : 'Yahoo'}); flagged without blind scaling.`,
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
