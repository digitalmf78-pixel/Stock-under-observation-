export const HISTORICAL_EVENT_HORIZONS = [1, 3, 5, 10, 20] as const;

export type HistoricalEventHorizon = (typeof HISTORICAL_EVENT_HORIZONS)[number];
export type HistoricalEventKind =
  | 'COMPANY_NEWS'
  | 'CORPORATE_ANNOUNCEMENT'
  | 'BULK_DEAL'
  | 'BLOCK_DEAL'
  | 'EARNINGS'
  | 'GEOPOLITICAL_SECTOR'
  | 'SEASONALITY'
  | 'TECHNICAL_SETUP';
export type HistoricalEventDirection = 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'BUY' | 'SELL' | 'TWO_WAY';
export type HistoricalEventVerification = 'OFFICIAL' | 'VERIFIED' | 'SECONDARY_MEDIA' | 'UNVERIFIED';
export type HistoricalEventOutcomeStatus = 'MATURED' | 'PENDING' | 'INVALID';
export type HistoricalEventConfidence = 'INSUFFICIENT' | 'LOW' | 'MODERATE' | 'HIGH';

export interface HistoricalEventBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
}

export interface HistoricalEventRecord {
  eventId: string;
  symbol: string;
  kind: HistoricalEventKind;
  direction: HistoricalEventDirection;
  /** First NSE session whose trading could reflect the event. Map after-close events to the next session. */
  effectiveSessionDate: string;
  publishedAtUtc: string;
  verification: HistoricalEventVerification;
  source: string;
  sourceUrl: string;
  sectorKey?: string | null;
}

export interface HistoricalEventOutcome {
  eventId: string;
  symbol: string;
  kind: HistoricalEventKind;
  direction: HistoricalEventDirection;
  verification: Exclude<HistoricalEventVerification, 'UNVERIFIED'>;
  effectiveSessionDate: string;
  horizonSessions: HistoricalEventHorizon;
  status: HistoricalEventOutcomeStatus;
  returnPct: number | null;
  benchmarkReturnPct: number | null;
  benchmarkExcessPct: number | null;
  sectorReturnPct: number | null;
  sectorExcessPct: number | null;
  mfePct: number | null;
  maePct: number | null;
}

export interface HistoricalEventGroupSummary {
  kind: HistoricalEventKind;
  direction: HistoricalEventDirection;
  verification: Exclude<HistoricalEventVerification, 'UNVERIFIED'>;
  horizonSessions: HistoricalEventHorizon;
  sampleCount: number;
  winRatePct: number | null;
  averageReturnPct: number | null;
  medianReturnPct: number | null;
  averageBenchmarkExcessPct: number | null;
  averageSectorExcessPct: number | null;
  averageMfePct: number | null;
  averageMaePct: number | null;
  confidence: HistoricalEventConfidence;
}

export interface HistoricalEventStudyInput {
  events: ReadonlyArray<HistoricalEventRecord>;
  barsBySymbol: Readonly<Record<string, ReadonlyArray<HistoricalEventBar>>>;
  benchmarkBars?: ReadonlyArray<HistoricalEventBar>;
  sectorBarsByKey?: Readonly<Record<string, ReadonlyArray<HistoricalEventBar>>>;
}

export interface HistoricalEventStudyResult {
  outcomes: HistoricalEventOutcome[];
  summaries: HistoricalEventGroupSummary[];
  diagnostics: {
    inputEvents: number;
    acceptedEvents: number;
    excludedUnverified: number;
    excludedInvalidMetadata: number;
    excludedMissingPriceHistory: number;
    duplicateEvents: number;
  };
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isTimezoneQualifiedTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

function validBar(bar: HistoricalEventBar): boolean {
  return isIsoDate(bar.date) &&
    [bar.open, bar.high, bar.low, bar.close].every((v) => Number.isFinite(v) && v > 0) &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) &&
    bar.low <= Math.min(bar.open, bar.close, bar.high);
}

function normalizeBars(bars: ReadonlyArray<HistoricalEventBar> | undefined): HistoricalEventBar[] {
  if (!bars) return [];
  const byDate = new Map<string, HistoricalEventBar>();
  for (const bar of bars) {
    if (validBar(bar)) byDate.set(bar.date, bar);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function pct(from: number, to: number): number | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) return null;
  return Number((((to - from) / from) * 100).toFixed(4));
}

function average(values: number[]): number | null {
  return values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(4)) : null;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return Number(value.toFixed(4));
}

function confidenceFor(sampleCount: number): HistoricalEventConfidence {
  if (sampleCount < 5) return 'INSUFFICIENT';
  if (sampleCount < 10) return 'LOW';
  if (sampleCount < 30) return 'MODERATE';
  return 'HIGH';
}

function returnAtHorizon(
  bars: HistoricalEventBar[],
  anchorClose: number,
  eventIndex: number,
  horizon: HistoricalEventHorizon
): Pick<HistoricalEventOutcome, 'status' | 'returnPct' | 'mfePct' | 'maePct'> {
  const endIndex = eventIndex + horizon - 1;
  if (endIndex >= bars.length) {
    return { status: 'PENDING', returnPct: null, mfePct: null, maePct: null };
  }
  const window = bars.slice(eventIndex, endIndex + 1);
  const high = Math.max(...window.map((bar) => bar.high));
  const low = Math.min(...window.map((bar) => bar.low));
  return {
    status: 'MATURED',
    returnPct: pct(anchorClose, bars[endIndex].close),
    mfePct: pct(anchorClose, high),
    maePct: pct(anchorClose, low),
  };
}

function benchmarkReturn(
  bars: HistoricalEventBar[],
  eventDate: string,
  horizon: HistoricalEventHorizon
): number | null {
  const eventIndex = bars.findIndex((bar) => bar.date === eventDate);
  if (eventIndex < 1 || eventIndex + horizon - 1 >= bars.length) return null;
  return pct(bars[eventIndex - 1].close, bars[eventIndex + horizon - 1].close);
}

/**
 * Computes event-window outcomes without allowing an event to enter the live stock-selection
 * pipeline. Event dates must already be mapped to the first tradable NSE session.
 * Unverified rumours and records without provenance are excluded.
 */
export function calculateHistoricalEventStudy(
  input: HistoricalEventStudyInput
): HistoricalEventStudyResult {
  const normalizedBySymbol = new Map<string, HistoricalEventBar[]>();
  for (const [symbol, bars] of Object.entries(input.barsBySymbol)) {
    normalizedBySymbol.set(symbol.trim().toUpperCase(), normalizeBars(bars));
  }
  const benchmark = normalizeBars(input.benchmarkBars);
  const normalizedSectors = new Map<string, HistoricalEventBar[]>();
  for (const [key, bars] of Object.entries(input.sectorBarsByKey ?? {})) {
    normalizedSectors.set(key.trim().toUpperCase(), normalizeBars(bars));
  }

  const seen = new Set<string>();
  const outcomes: HistoricalEventOutcome[] = [];
  let excludedUnverified = 0;
  let excludedInvalidMetadata = 0;
  let excludedMissingPriceHistory = 0;
  let duplicateEvents = 0;
  let acceptedEvents = 0;

  for (const event of input.events) {
    const eventId = String(event.eventId ?? '').trim();
    const symbol = String(event.symbol ?? '').trim().toUpperCase();
    const dedupeKey = eventId || `${symbol}|${event.kind}|${event.direction}|${event.effectiveSessionDate}`;
    if (seen.has(dedupeKey)) {
      duplicateEvents += 1;
      continue;
    }
    seen.add(dedupeKey);

    if (event.verification === 'UNVERIFIED') {
      excludedUnverified += 1;
      continue;
    }
    if (
      !eventId ||
      !symbol ||
      !isIsoDate(event.effectiveSessionDate) ||
      !isTimezoneQualifiedTimestamp(event.publishedAtUtc) ||
      !String(event.source ?? '').trim() ||
      !/^https?:\/\//i.test(String(event.sourceUrl ?? '').trim())
    ) {
      excludedInvalidMetadata += 1;
      continue;
    }

    const bars = normalizedBySymbol.get(symbol) ?? [];
    const eventIndex = bars.findIndex((bar) => bar.date === event.effectiveSessionDate);
    if (eventIndex < 1) {
      excludedMissingPriceHistory += 1;
      continue;
    }

    const anchorClose = bars[eventIndex - 1].close;
    if (!Number.isFinite(anchorClose) || anchorClose <= 0) {
      excludedMissingPriceHistory += 1;
      continue;
    }
    acceptedEvents += 1;

    const sectorBars = event.sectorKey
      ? normalizedSectors.get(event.sectorKey.trim().toUpperCase()) ?? []
      : [];
    for (const horizon of HISTORICAL_EVENT_HORIZONS) {
      const priceOutcome = returnAtHorizon(bars, anchorClose, eventIndex, horizon);
      const benchmarkPct = benchmarkReturn(benchmark, event.effectiveSessionDate, horizon);
      const sectorPct = sectorBars.length
        ? benchmarkReturn(sectorBars, event.effectiveSessionDate, horizon)
        : null;
      outcomes.push({
        eventId,
        symbol,
        kind: event.kind,
        direction: event.direction,
        verification: event.verification,
        effectiveSessionDate: event.effectiveSessionDate,
        horizonSessions: horizon,
        ...priceOutcome,
        benchmarkReturnPct: benchmarkPct,
        benchmarkExcessPct:
          priceOutcome.returnPct !== null && benchmarkPct !== null
            ? Number((priceOutcome.returnPct - benchmarkPct).toFixed(4))
            : null,
        sectorReturnPct: sectorPct,
        sectorExcessPct:
          priceOutcome.returnPct !== null && sectorPct !== null
            ? Number((priceOutcome.returnPct - sectorPct).toFixed(4))
            : null,
      });
    }
  }

  const groups = new Map<string, HistoricalEventOutcome[]>();
  for (const outcome of outcomes) {
    if (outcome.status !== 'MATURED' || outcome.returnPct === null) continue;
    const key = [outcome.kind, outcome.direction, outcome.verification, outcome.horizonSessions].join('|');
    const group = groups.get(key) ?? [];
    group.push(outcome);
    groups.set(key, group);
  }

  const summaries: HistoricalEventGroupSummary[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    const returns = group.map((item) => item.returnPct as number);
    const benchmarkExcess = group.map((item) => item.benchmarkExcessPct).filter((v): v is number => v !== null);
    const sectorExcess = group.map((item) => item.sectorExcessPct).filter((v): v is number => v !== null);
    const mfe = group.map((item) => item.mfePct).filter((v): v is number => v !== null);
    const mae = group.map((item) => item.maePct).filter((v): v is number => v !== null);
    summaries.push({
      kind: first.kind,
      direction: first.direction,
      verification: first.verification,
      horizonSessions: first.horizonSessions,
      sampleCount: returns.length,
      winRatePct: Number(((returns.filter((value) => value > 0).length / returns.length) * 100).toFixed(2)),
      averageReturnPct: average(returns),
      medianReturnPct: median(returns),
      averageBenchmarkExcessPct: average(benchmarkExcess),
      averageSectorExcessPct: average(sectorExcess),
      averageMfePct: average(mfe),
      averageMaePct: average(mae),
      confidence: confidenceFor(returns.length),
    });
  }

  summaries.sort((a, b) =>
    a.kind.localeCompare(b.kind) ||
    a.direction.localeCompare(b.direction) ||
    a.verification.localeCompare(b.verification) ||
    a.horizonSessions - b.horizonSessions
  );

  return {
    outcomes,
    summaries,
    diagnostics: {
      inputEvents: input.events.length,
      acceptedEvents,
      excludedUnverified,
      excludedInvalidMetadata,
      excludedMissingPriceHistory,
      duplicateEvents,
    },
  };
}
