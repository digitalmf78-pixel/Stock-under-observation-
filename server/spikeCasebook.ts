import fs from 'node:fs';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';

export const SPIKE_CASEBOOK_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'spike_casebook.json'
);

export const DEFAULT_MAX_SPIKE_CASES = 400;
export const DEFAULT_MAX_SPIKE_AGE_DAYS = 60;
export const DEFAULT_MAX_CASES_PER_SYMBOL = 10;
export const MIN_ANALOG_SAMPLE_SIZE = 5;

export type SpikeSampleFlag = 'LOW_SAMPLE' | 'OK';

export interface SpikeCaseEntry {
  symbol: string;
  spikeDate: string;
  rvol: number | null;
  deliveryPct: number | null;
  sectorRank: string | null;
  catalystTag: string | null;
  catalystVerified: boolean;
  preSpikeEmaStructure: string | null;
  forwardOutcome5dPct: number | null;
  maxAdverseExcursionPct: number | null;
  forwardOutcomeMaturityDate: string | null;
  lowSample: boolean;
  sampleFlag: SpikeSampleFlag;
}

export interface SpikeCasebookStore {
  lastUpdatedUtc: string;
  cases: SpikeCaseEntry[];
}

export interface LoadSpikeCasebookOptions {
  casebookPath?: string;
  maxCases?: number;
  maxAgeDays?: number;
  maxCasesPerSymbol?: number;
  forceRefresh?: boolean;
  catalystTagsBySymbol?: Readonly<Record<string, string | null | undefined>>;
  catalystVerifiedBySymbol?: Readonly<Record<string, boolean | undefined>>;
  sectorRanksBySymbol?: Readonly<Record<string, string | null | undefined>>;
}

export interface SpikeAnalogFeatures {
  symbol?: string;
  catalystTag?: string | null;
  preSpikeEmaStructure?: string | null;
  sectorRank?: string | null;
  minRvol?: number | null;
  maxRvol?: number | null;
}

export interface SpikeAnalogLookupResult {
  analogCount: number;
  totalSpikeEvents: number;
  avgForward5dPct: number | null;
  medianForward5dPct: number | null;
  medianMaePct: number | null;
  lowSample: boolean;
  sampleFlag: SpikeSampleFlag;
  matchingCases: SpikeCaseEntry[];
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function finiteOrNull(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return round2(sorted[mid]);
  return round2((sorted[mid - 1] + sorted[mid]) / 2);
}

function cleanLabelOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function subtractCalendarDaysIso(isoDate: string, days: number): string | null {
  if (!isIsoDate(isoDate) || !Number.isFinite(days) || days < 0 || days > 36_500) return null;
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const cutoff = new Date(ms - days * 86_400_000);
  if (!Number.isFinite(cutoff.getTime())) return null;
  return cutoff.toISOString().slice(0, 10);
}

function normalizeEntry(raw: Partial<SpikeCaseEntry> | null | undefined): SpikeCaseEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = cleanLabelOrNull(raw.symbol)?.toUpperCase();
  if (!symbol || !isIsoDate(raw.spikeDate)) return null;

  const forwardOutcomeMaturityDate = isIsoDate(raw.forwardOutcomeMaturityDate)
    ? raw.forwardOutcomeMaturityDate
    : null;
  const hasMaturity = forwardOutcomeMaturityDate !== null;
  const fwd = hasMaturity ? finiteOrNull(raw.forwardOutcome5dPct) : finiteOrNull(raw.forwardOutcome5dPct);
  const mae = hasMaturity ? finiteOrNull(raw.maxAdverseExcursionPct) : finiteOrNull(raw.maxAdverseExcursionPct);
  const sampleFlag: SpikeSampleFlag = raw.sampleFlag === 'OK' ? 'OK' : 'LOW_SAMPLE';

  return {
    symbol,
    spikeDate: raw.spikeDate,
    rvol: finiteOrNull(raw.rvol),
    deliveryPct: finiteOrNull(raw.deliveryPct),
    sectorRank: cleanLabelOrNull(raw.sectorRank),
    catalystTag: cleanLabelOrNull(raw.catalystTag),
    catalystVerified: raw.catalystVerified === true,
    preSpikeEmaStructure: cleanLabelOrNull(raw.preSpikeEmaStructure),
    forwardOutcome5dPct: fwd,
    maxAdverseExcursionPct: mae,
    forwardOutcomeMaturityDate,
    lowSample: Boolean(raw.lowSample ?? (sampleFlag === 'LOW_SAMPLE')),
    sampleFlag,
  };
}

function pickPreferredDuplicate(a: SpikeCaseEntry, b: SpikeCaseEntry): SpikeCaseEntry {
  const score = (c: SpikeCaseEntry): number =>
    (c.forwardOutcomeMaturityDate !== null ? 8 : 0) +
    (c.forwardOutcome5dPct !== null ? 4 : 0) +
    (c.maxAdverseExcursionPct !== null ? 2 : 0) +
    (c.catalystVerified ? 3 : 0) +
    (c.catalystTag !== null ? 1 : 0) +
    (c.sectorRank !== null ? 1 : 0) +
    (c.deliveryPct !== null ? 1 : 0) +
    (c.preSpikeEmaStructure !== null ? 1 : 0);

  return score(b) > score(a) ? b : a;
}

function dedupeAndPruneSpikeCases(
  rawCases: ReadonlyArray<SpikeCaseEntry>,
  options: {
    asOfDate?: string;
    maxCases?: number;
    maxAgeDays?: number;
    maxCasesPerSymbol?: number;
  } = {}
): SpikeCaseEntry[] {
  const maxCases = Math.max(1, Math.trunc(options.maxCases ?? DEFAULT_MAX_SPIKE_CASES));
  const maxAgeDays = Math.max(1, Math.trunc(options.maxAgeDays ?? DEFAULT_MAX_SPIKE_AGE_DAYS));
  const maxPerSymbol = Math.max(1, Math.trunc(options.maxCasesPerSymbol ?? DEFAULT_MAX_CASES_PER_SYMBOL));
  const minAllowedDate = options.asOfDate ? subtractCalendarDaysIso(options.asOfDate, maxAgeDays) : null;

  const deduped = new Map<string, SpikeCaseEntry>();
  for (const item of rawCases) {
    const entry = normalizeEntry(item);
    if (!entry) continue;
    if (options.asOfDate && isIsoDate(options.asOfDate) && entry.spikeDate > options.asOfDate) continue;
    if (minAllowedDate && entry.spikeDate < minAllowedDate) continue;

    const key = `${entry.symbol}|${entry.spikeDate}`;
    const existing = deduped.get(key);
    deduped.set(key, existing ? pickPreferredDuplicate(existing, entry) : entry);
  }

  // Enforce per-symbol bound first (most recent spikes kept)
  const bySymbol = new Map<string, SpikeCaseEntry[]>();
  for (const entry of deduped.values()) {
    const list = bySymbol.get(entry.symbol) ?? [];
    list.push(entry);
    bySymbol.set(entry.symbol, list);
  }

  const perSymbolTrimmed: SpikeCaseEntry[] = [];
  for (const list of bySymbol.values()) {
    list.sort((a, b) => b.spikeDate.localeCompare(a.spikeDate));
    perSymbolTrimmed.push(...list.slice(0, maxPerSymbol));
  }

  perSymbolTrimmed.sort((a, b) => {
    const d = b.spikeDate.localeCompare(a.spikeDate);
    if (d !== 0) return d;
    return a.symbol.localeCompare(b.symbol);
  });

  return perSymbolTrimmed.slice(0, maxCases);
}

function isValidSpikeCasebookStore(value: unknown): value is SpikeCasebookStore {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.cases);
}

function computeCasebookFingerprint(cases: ReadonlyArray<SpikeCaseEntry>): string {
  return JSON.stringify(cases);
}

/**
 * Detects PIT-safe 1D volume/price spikes (RVOL >= 2.0, return >= 3.5%) on bars <= asOfDate.
 * Missing volume, delivery, catalyst tags, sector rank, or unmatured (< 5 sessions) forward
 * outcomes remain strictly null (zero coercion).
 */
export function detectSpikeCasesForSymbol(
  symbol: string,
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate: string,
  sectorRank: string | null = null,
  catalystTag: string | null = null,
  options?: {
    catalystVerified?: boolean;
    maxCasesPerSymbol?: number;
  }
): SpikeCaseEntry[] {
  const sym = symbol.trim().toUpperCase();
  if (!sym || !isIsoDate(asOfDate)) return [];

  const bars = history
    .filter(
      (b) =>
        b &&
        isIsoDate(b.date) &&
        b.date <= asOfDate &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (bars.length < 22) return [];
  if (detectUnadjustedDiscontinuityQuarantine(bars, asOfDate) !== null) return [];

  const closes = bars.map((b) => b.close as number);
  const ema21Series = calculateEmaSeries(closes, 21);
  const normalizedSectorRank = cleanLabelOrNull(sectorRank);
  const normalizedCatalystTag = cleanLabelOrNull(catalystTag);
  const catalystVerified = options?.catalystVerified === true && normalizedCatalystTag !== null;
  const maxPerSymbol = Math.max(1, Math.trunc(options?.maxCasesPerSymbol ?? DEFAULT_MAX_CASES_PER_SYMBOL));

  const cases: SpikeCaseEntry[] = [];
  for (let i = 20; i < bars.length; i++) {
    const bar = bars[i];
    const vol = finiteOrNull(bar.volume);
    if (vol === null || vol <= 0) continue;

    const prev20Vols: number[] = [];
    let allPrevVolValid = true;
    for (let j = i - 20; j < i; j++) {
      const v = finiteOrNull(bars[j]?.volume);
      if (v === null || v < 0) {
        allPrevVolValid = false;
        break;
      }
      prev20Vols.push(v);
    }
    if (!allPrevVolValid || prev20Vols.length !== 20) continue;

    const avgVol = prev20Vols.reduce((acc, v) => acc + v, 0) / 20;
    if (avgVol <= 0) continue;

    const rvol = round2(vol / avgVol);
    const closeVal = bar.close as number;
    const prevCloseVal = finiteOrNull(bars[i - 1]?.close);
    if (prevCloseVal === null || prevCloseVal <= 0) continue;
    const changePct = ((closeVal - prevCloseVal) / prevCloseVal) * 100;

    if (rvol >= 2.0 && changePct >= 3.5) {
      // Forward 5D outcome is recorded ONLY when a complete 5-session window exists <= asOfDate.
      const future5 = bars.slice(i + 1, i + 6);
      let fwdRet: number | null = null;
      let mae: number | null = null;
      let maturityDate: string | null = null;

      if (future5.length === 5 && future5[4].date <= asOfDate) {
        const lastClose = finiteOrNull(future5[4].close);
        if (lastClose !== null) {
          fwdRet = round2(((lastClose - closeVal) / closeVal) * 100);
          const lows = future5
            .map((f) => finiteOrNull(f.low) ?? finiteOrNull(f.close))
            .filter((v): v is number => v !== null && v > 0);
          if (lows.length === 5) {
            mae = round2(((Math.min(...lows) - closeVal) / closeVal) * 100);
          }
          maturityDate = future5[4].date;
        }
      }

      const ema21 = ema21Series[i];
      const preSpikeEmaStructure =
        ema21 === null || !Number.isFinite(ema21)
          ? null
          : closeVal > ema21
            ? 'BULLISH_ABOVE_EMA21'
            : 'NEUTRAL_OR_BELOW';

      cases.push({
        symbol: sym,
        spikeDate: bar.date,
        rvol,
        deliveryPct: finiteOrNull(bar.delivPer),
        sectorRank: normalizedSectorRank,
        catalystTag: normalizedCatalystTag,
        catalystVerified,
        preSpikeEmaStructure,
        forwardOutcome5dPct: fwdRet,
        maxAdverseExcursionPct: mae,
        forwardOutcomeMaturityDate: maturityDate,
        lowSample: true,
        sampleFlag: 'LOW_SAMPLE',
      });
    }
  }

  return cases.slice(-maxPerSymbol);
}

/**
 * Lazy read-only loader for cold restarts. Never computes or writes to disk.
 */
export function loadPersistedSpikeCasebook(
  casebookPath = SPIKE_CASEBOOK_PATH
): SpikeCasebookStore {
  if (!fs.existsSync(casebookPath)) {
    return { lastUpdatedUtc: '', cases: [] };
  }
  const raw = readJsonSafe<SpikeCasebookStore>(
    casebookPath,
    { lastUpdatedUtc: '', cases: [] },
    { validate: isValidSpikeCasebookStore }
  );
  if (!raw || !Array.isArray(raw.cases)) {
    return { lastUpdatedUtc: '', cases: [] };
  }
  const normalized = dedupeAndPruneSpikeCases(raw.cases, {
    maxCases: Number.MAX_SAFE_INTEGER,
    maxAgeDays: Number.MAX_SAFE_INTEGER,
    maxCasesPerSymbol: Number.MAX_SAFE_INTEGER,
  });
  return {
    lastUpdatedUtc: typeof raw.lastUpdatedUtc === 'string' ? raw.lastUpdatedUtc : '',
    cases: normalized,
  };
}

/**
 * Lazily hydrates and atomically persists shortlist-only spike cases with bounded retention
 * (default maxCases = 400, maxAgeDays = 60) and deduplication by (symbol, spikeDate).
 * Performs zero disk writes when persisted content is unchanged.
 */
export function loadOrBuildSpikeCasebook(
  shortlistSymbols: ReadonlyArray<string>,
  historyMap: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>,
  asOfDate: string,
  forceRefreshOrOptions: boolean | LoadSpikeCasebookOptions = false
): SpikeCasebookStore {
  const opts: LoadSpikeCasebookOptions =
    typeof forceRefreshOrOptions === 'boolean'
      ? { forceRefresh: forceRefreshOrOptions }
      : forceRefreshOrOptions;

  const casebookPath = opts.casebookPath ?? SPIKE_CASEBOOK_PATH;
  const maxCases = Math.max(1, Math.trunc(opts.maxCases ?? DEFAULT_MAX_SPIKE_CASES));
  const maxAgeDays = Math.max(1, Math.trunc(opts.maxAgeDays ?? DEFAULT_MAX_SPIKE_AGE_DAYS));
  const maxCasesPerSymbol = Math.max(
    1,
    Math.trunc(opts.maxCasesPerSymbol ?? DEFAULT_MAX_CASES_PER_SYMBOL)
  );
  const forceRefresh = Boolean(opts.forceRefresh);

  const existing = loadPersistedSpikeCasebook(casebookPath);
  const beforeFingerprint = computeCasebookFingerprint(existing.cases);

  const existingBySymbol = new Map<string, SpikeCaseEntry[]>();
  for (const c of existing.cases) {
    const list = existingBySymbol.get(c.symbol) ?? [];
    list.push(c);
    existingBySymbol.set(c.symbol, list);
  }

  // Deduplicate and bound shortlist scope strictly (never full-universe writes)
  const cleanShortlist: string[] = [];
  const seenSymbols = new Set<string>();
  for (const rawSym of shortlistSymbols) {
    const cleanSym = (rawSym || '').trim().toUpperCase();
    if (!cleanSym || seenSymbols.has(cleanSym)) continue;
    seenSymbols.add(cleanSym);
    cleanShortlist.push(cleanSym);
    if (cleanShortlist.length >= maxCases) break;
  }

  const quarantinedSymbols = new Set<string>();
  for (const cleanSym of cleanShortlist) {
    const history = historyMap.get(cleanSym);
    if (history && history.length > 0 && detectUnadjustedDiscontinuityQuarantine(history, asOfDate) !== null) {
      quarantinedSymbols.add(cleanSym);
    }
  }

  const candidateCases: SpikeCaseEntry[] = existing.cases.filter(
    (c) => !quarantinedSymbols.has(c.symbol)
  );
  const minAllowedDate = isIsoDate(asOfDate) ? subtractCalendarDaysIso(asOfDate, maxAgeDays) : null;

  for (const cleanSym of cleanShortlist) {
    if (quarantinedSymbols.has(cleanSym)) continue;
    const history = historyMap.get(cleanSym);
    if (!history || history.length === 0) continue;

    const existingList = existingBySymbol.get(cleanSym) ?? [];
    const hasUnmatured = existingList.some((c) => c.forwardOutcomeMaturityDate === null);
    const hasNewCatalyst =
      opts.catalystTagsBySymbol?.[cleanSym] !== undefined ||
      opts.catalystVerifiedBySymbol?.[cleanSym] !== undefined;
    const hasNewSector = opts.sectorRanksBySymbol?.[cleanSym] !== undefined;
    const latestExistingDate = existingList.reduce(
      (max, c) => (c.spikeDate > max ? c.spikeDate : max),
      ''
    );

    const needsDetect =
      forceRefresh ||
      existingList.length === 0 ||
      hasUnmatured ||
      hasNewCatalyst ||
      hasNewSector ||
      (isIsoDate(asOfDate) && (!latestExistingDate || latestExistingDate < asOfDate));

    if (!needsDetect) continue;

    const detected = detectSpikeCasesForSymbol(
      cleanSym,
      history,
      asOfDate,
      opts.sectorRanksBySymbol?.[cleanSym] ?? null,
      opts.catalystTagsBySymbol?.[cleanSym] ?? null,
      {
        catalystVerified: opts.catalystVerifiedBySymbol?.[cleanSym] === true,
        maxCasesPerSymbol,
      }
    ).filter((c) => !minAllowedDate || c.spikeDate >= minAllowedDate);

    if (detected.length > 0) {
      candidateCases.push(...detected);
    }
  }

  const prunedCases = dedupeAndPruneSpikeCases(candidateCases, {
    asOfDate: isIsoDate(asOfDate) ? asOfDate : undefined,
    maxCases,
    maxAgeDays,
    maxCasesPerSymbol,
  });

  // Update per-symbol sampleFlag honestly based on matured count <= asOfDate
  const maturedCountBySymbol = new Map<string, number>();
  for (const c of prunedCases) {
    if (
      c.forwardOutcome5dPct !== null &&
      c.forwardOutcomeMaturityDate !== null &&
      (!isIsoDate(asOfDate) || c.forwardOutcomeMaturityDate <= asOfDate)
    ) {
      maturedCountBySymbol.set(c.symbol, (maturedCountBySymbol.get(c.symbol) ?? 0) + 1);
    }
  }

  const finalCases: SpikeCaseEntry[] = prunedCases.map((c) => {
    const n = maturedCountBySymbol.get(c.symbol) ?? 0;
    const sampleFlag: SpikeSampleFlag = n < MIN_ANALOG_SAMPLE_SIZE ? 'LOW_SAMPLE' : 'OK';
    return {
      ...c,
      lowSample: sampleFlag === 'LOW_SAMPLE',
      sampleFlag,
    };
  });

  const afterFingerprint = computeCasebookFingerprint(finalCases);
  const changed = afterFingerprint !== beforeFingerprint;

  const store: SpikeCasebookStore = {
    lastUpdatedUtc: changed ? new Date().toISOString() : existing.lastUpdatedUtc,
    cases: finalCases,
  };

  if (changed) {
    try {
      atomicWriteJsonSync(casebookPath, store, { pretty: true, preserveBackup: false });
    } catch {
      // ignore write errors in read-only environments
    }
  }

  return store;
}

/**
 * Strictly point-in-time spike analog lookup:
 * - Excludes every spike record with spikeDate > cutoffDate.
 * - Masks (nulls) forward 5D return & MAE whenever forwardOutcomeMaturityDate is missing or > cutoffDate.
 * - Flags sampleFlag: 'LOW_SAMPLE' whenever matured analog count n < 5.
 * - Zero coercion: missing metrics stay strictly null.
 */
export function lookupSpikeAnalogs(
  symbolOrFeatures: string | SpikeAnalogFeatures,
  cutoffDate: string,
  casebook: SpikeCasebookStore
): SpikeAnalogLookupResult {
  if (!isIsoDate(cutoffDate) || !casebook || !Array.isArray(casebook.cases)) {
    return {
      analogCount: 0,
      totalSpikeEvents: 0,
      avgForward5dPct: null,
      medianForward5dPct: null,
      medianMaePct: null,
      lowSample: true,
      sampleFlag: 'LOW_SAMPLE',
      matchingCases: [],
    };
  }

  const features: SpikeAnalogFeatures =
    typeof symbolOrFeatures === 'string'
      ? { symbol: symbolOrFeatures }
      : symbolOrFeatures;

  const targetSym = cleanLabelOrNull(features.symbol)?.toUpperCase() ?? null;
  const targetCatalyst = cleanLabelOrNull(features.catalystTag);
  const targetEma = cleanLabelOrNull(features.preSpikeEmaStructure);
  const targetSectorRank = cleanLabelOrNull(features.sectorRank);
  const minRvol = finiteOrNull(features.minRvol);
  const maxRvol = finiteOrNull(features.maxRvol);

  // Deduplicate defensively and enforce spikeDate <= cutoffDate
  const pitCases = dedupeAndPruneSpikeCases(casebook.cases, {
    asOfDate: cutoffDate,
    maxCases: Number.MAX_SAFE_INTEGER,
    maxAgeDays: Number.MAX_SAFE_INTEGER,
    maxCasesPerSymbol: Number.MAX_SAFE_INTEGER,
  });

  const matchingRaw = pitCases.filter((c) => {
    if (c.spikeDate > cutoffDate) return false;
    if (targetSym && c.symbol !== targetSym) return false;
    if (targetCatalyst && c.catalystTag !== targetCatalyst) return false;
    if (targetEma && c.preSpikeEmaStructure !== targetEma) return false;
    if (targetSectorRank && c.sectorRank !== targetSectorRank) return false;
    if (minRvol !== null && (c.rvol === null || c.rvol < minRvol)) return false;
    if (maxRvol !== null && (c.rvol === null || c.rvol > maxRvol)) return false;
    return true;
  });

  // Mask forward outcomes whose maturity date cannot be proven <= cutoffDate
  const masked: SpikeCaseEntry[] = matchingRaw.map((c) => {
    const outcomeMatured =
      c.forwardOutcomeMaturityDate !== null && c.forwardOutcomeMaturityDate <= cutoffDate;
    return {
      ...c,
      forwardOutcome5dPct: outcomeMatured ? finiteOrNull(c.forwardOutcome5dPct) : null,
      maxAdverseExcursionPct: outcomeMatured ? finiteOrNull(c.maxAdverseExcursionPct) : null,
      forwardOutcomeMaturityDate: outcomeMatured ? c.forwardOutcomeMaturityDate : null,
    };
  });

  const fwdValues = masked
    .map((c) => c.forwardOutcome5dPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const maeValues = masked
    .map((c) => c.maxAdverseExcursionPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const analogCount = fwdValues.length;
  const lowSample = analogCount < MIN_ANALOG_SAMPLE_SIZE;
  const sampleFlag: SpikeSampleFlag = lowSample ? 'LOW_SAMPLE' : 'OK';

  const avgForward5dPct =
    analogCount > 0 ? round2(fwdValues.reduce((acc, v) => acc + v, 0) / analogCount) : null;
  const medianForward5dPct = median(fwdValues);
  const medianMaePct = median(maeValues);

  const matchingCases = masked.map((c) => ({
    ...c,
    lowSample,
    sampleFlag,
  }));

  return {
    analogCount,
    totalSpikeEvents: matchingCases.length,
    avgForward5dPct,
    medianForward5dPct,
    medianMaePct,
    lowSample,
    sampleFlag,
    matchingCases,
  };
}
