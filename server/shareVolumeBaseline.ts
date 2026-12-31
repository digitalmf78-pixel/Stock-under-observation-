import type { DailyBhavRow } from '../src/types/trading.ts';
import { getLastNseTradingSessionDate } from '../src/utils/quoteFreshness.ts';

export function priorVolumeWindow(sessions: readonly string[], quoteDate: string): Set<string> {
  const prior = getLastNseTradingSessionDate(quoteDate);
  const end = sessions.indexOf(prior);
  return new Set(sessions.slice(Math.max(0, end - 19), end + 1));
}

/** Mean traded shares for the exact completed sessions used by the live Radar card. */
export function radarVolumeBaseline(
  bars: ReadonlyArray<Pick<DailyBhavRow, 'date' | 'series' | 'volume'>> | undefined,
  series: string,
  window: ReadonlySet<string>
): number | null {
  if (window.size !== 20 || !bars?.length) return null;
  const volumes = new Map<string, number>();
  for (const bar of bars) {
    if (bar.series !== series || !window.has(bar.date)) continue;
    const v = bar.volume;
    if (v === null || !Number.isFinite(v) || v < 0 ||
        (volumes.has(bar.date) && volumes.get(bar.date) !== v)) return null;
    volumes.set(bar.date, v);
  }
  if (volumes.size !== 20) return null;
  const mean = [...volumes.values()].reduce((sum, v) => sum + v, 0) / 20;
  return mean > 0 ? mean : null;
}
