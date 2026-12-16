import type { DailyBhavRow } from '../src/types/trading.ts';
import { buildSeriesDeliveryTimeline, normalizeSeriesCode } from './deliveryClassifier.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export interface SectorDeliveryObservation {
  date: string;
  delivPer: number;
  delivQty: number;
  volume: number;
  turnoverLacs: number;
}

/**
 * Sector delivery trends must use the same verified series and calendar as the
 * stock. Quarantine ambiguous dates rather than selecting a preferred row.
 * Use a complete source observation for all four aggregate fields; a missing
 * quantity or turnover is not a real zero. Do not alter the stock A/B classifier.
 */
export function selectSectorDeliveryObservations(
  history: ReadonlyArray<DailyBhavRow>,
  expectedSeries: string,
  asOfDate: string,
  marketSessionDates: ReadonlySet<string>,
  unavailableSessionDates: ReadonlySet<string>
): SectorDeliveryObservation[] {
  const series = normalizeSeriesCode(expectedSeries);
  if (!['EQ', 'BE', 'BZ'].includes(series) || !isValidIsoCalendarDateFast(asOfDate)) return [];

  const candidates = history.filter(row =>
    isValidIsoCalendarDateFast(row.date) && row.date <= asOfDate &&
    marketSessionDates.has(row.date) && !unavailableSessionDates.has(row.date)
  );
  // Reuse the stock classifier's source-quantity consistency and series conflict checks.
  const timeline = buildSeriesDeliveryTimeline(candidates, series);
  const rawByDate = new Map<string, DailyBhavRow>();
  const conflicts = new Set<string>();
  for (const row of candidates) {
    const prev = rawByDate.get(row.date);
    if (!prev) rawByDate.set(row.date, row);
    else if (
      normalizeSeriesCode(prev.series) !== normalizeSeriesCode(row.series) ||
      prev.volume !== row.volume || prev.trades !== row.trades ||
      prev.delivQty !== row.delivQty || prev.delivPer !== row.delivPer ||
      prev.turnoverLacs !== row.turnoverLacs
    ) conflicts.add(row.date);
  }
  const observations: SectorDeliveryObservation[] = [];
  for (const item of timeline) {
    if (conflicts.has(item.date) || normalizeSeriesCode(item.series) !== series ||
        item.delivPer === null) continue;
    const row = rawByDate.get(item.date);
    if (!row) continue;
    const { volume, delivQty, turnoverLacs } = row;
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume <= 0 ||
        typeof delivQty !== 'number' || !Number.isFinite(delivQty) || delivQty < 0 || delivQty > volume ||
        typeof turnoverLacs !== 'number' || !Number.isFinite(turnoverLacs) || turnoverLacs <= 0) continue;
    observations.push({ date: item.date, delivPer: item.delivPer, delivQty, volume, turnoverLacs });
  }
  return observations;
}
