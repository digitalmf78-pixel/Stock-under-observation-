import type { DailyBhavRow, LiveStockQuote, ScreenerRow } from '../../src/types/trading.ts';
import { evaluateQuoteFreshness, getLastNseTradingSessionDate } from '../../src/utils/quoteFreshness.ts';
import { computeTimeAdjustedVolumePace, getIndianMarketSessionInfo, radarQuoteTime } from '../../src/utils/swingRadarLivePace.ts';
import { priorVolumeWindow, radarVolumeBaseline } from '../shareVolumeBaseline.ts';

export interface SectorVolumeHistory {
  getTradingSessionDates(): readonly string[];
  getHistoryForSymbol(symbol: string): ReadonlyArray<Pick<DailyBhavRow, 'date' | 'series' | 'volume'>>;
}

export function sectorConstituentObservation(
  row: Pick<ScreenerRow, 'symbol' | 'series'>,
  quote: LiveStockQuote | undefined,
  now: Date,
  sessions: readonly string[],
  history: SectorVolumeHistory
) {
  const symbol = row.symbol.trim().toUpperCase();
  if (!quote?.available || quote.isStale !== false || quote.symbol !== symbol ||
      quote.livePrice === null || !Number.isFinite(quote.livePrice) || quote.livePrice <= 0) return null;
  const session = getIndianMarketSessionInfo(now);
  let observed = radarQuoteTime(quote, symbol, now);
  if (!session.isOpen && !session.isPreMarket) {
    const freshness = evaluateQuoteFreshness({ ...quote, marketTimeUnixSec: quote.marketTimestampSec, now });
    const expected = session.isPostMarket && !session.isWeekend && !session.isHoliday
      ? session.sessionDateIst : getLastNseTradingSessionDate(session.sessionDateIst);
    if (!quote.isMarketClosed || freshness.isStale || !freshness.quoteTimestampIso ||
        freshness.quoteDateIst !== expected || quote.marketDateIst !== expected) return null;
    observed = new Date(freshness.quoteTimestampIso);
    if (getIndianMarketSessionInfo(observed).timeIst < '15:30') return null;
  }
  if (!observed) return null;
  const date = getIndianMarketSessionInfo(observed).sessionDateIst;
  let paceRvol: number | null = null;
  if (!session.isPreMarket && quote.tickerUsed.toUpperCase() === symbol + '.NS' && quote.volume !== null) {
    const baseline = radarVolumeBaseline(history.getHistoryForSymbol(symbol), row.series, priorVolumeWindow(sessions, date));
    paceRvol = computeTimeAdjustedVolumePace({
      liveVolume: quote.volume, avg20dVolume: baseline, dateOverride: observed,
    }).projectedRvol;
  }
  return { date, livePrice: quote.livePrice, changePct: Number.isFinite(quote.changePct) ? quote.changePct : null, paceRvol };
}
