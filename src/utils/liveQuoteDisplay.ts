import type { LiveStockQuote } from '../types/trading.ts';
import { evaluateQuoteFreshness } from './quoteFreshness.ts';

export type LiveQuoteDisplayStatus =
  | 'LIVE_QUOTE'
  | 'EOD_BHAVCOPY'
  | 'QUOTE_UNAVAILABLE';

export interface StockQuotePresentationInput {
  eodClose: number | null;
  eodChangePct: number | null;
  eodDate: string;
  liveQuote: LiveStockQuote | null;
  liveQuoteError?: string | null;
  lastCheckedIso?: string | null;
  now?: Date;
}

export interface ResolvedStockQuotePresentation {
  status: LiveQuoteDisplayStatus;
  badgeLabel: 'Live Quote' | 'EOD Bhavcopy' | 'Quote Unavailable';
  displayPrice: number | null;
  displayChangePct: number | null;
  livePriceForActionPlan: number | null;
  timestampLabel: string;
  detailNote: string;
  isUsingLivePrice: boolean;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function formatIstHm(isoStr?: string | null): string | null {
  if (!isoStr) return null;
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return null;
  return `${new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 16)} IST`;
}

export function resolveStockQuotePresentation(
  input: StockQuotePresentationInput
): ResolvedStockQuotePresentation {
  const validEodClose =
    typeof input.eodClose === 'number' &&
    Number.isFinite(input.eodClose) &&
    input.eodClose > 0
      ? Number(input.eodClose.toFixed(2))
      : null;

  const validEodChangePct =
    typeof input.eodChangePct === 'number' && Number.isFinite(input.eodChangePct)
      ? Number(input.eodChangePct.toFixed(2))
      : null;

  const eodDateLabel = input.eodDate?.trim() || 'Latest EOD';
  const checkedHm = formatIstHm(input.lastCheckedIso);
  const quote = input.liveQuote;

  const fetchFailed = Boolean(
    input.liveQuoteError && input.liveQuoteError.trim().length > 0
  );
  const quoteExplicitlyUnavailable = Boolean(
    quote !== null &&
      (!quote.available ||
        quote.livePrice === null ||
        !Number.isFinite(quote.livePrice) ||
        quote.livePrice <= 0)
  );

  // Case 1: Quote fetch failed or quote source returned unavailable -> strictly fall back to EOD Bhavcopy
  if (fetchFailed || quoteExplicitlyUnavailable) {
    const reasonText =
      input.liveQuoteError?.trim() ||
      quote?.staleReason ||
      quote?.note ||
      'Free live quote unreachable — falling back to NSE EOD Bhavcopy close.';

    return {
      status: 'QUOTE_UNAVAILABLE',
      badgeLabel: 'Quote Unavailable',
      displayPrice: validEodClose,
      displayChangePct: validEodChangePct,
      livePriceForActionPlan: null,
      timestampLabel: checkedHm
        ? `Checked ${checkedHm} · EOD ${eodDateLabel}`
        : `EOD ${eodDateLabel}`,
      detailNote: reasonText,
      isUsingLivePrice: false,
    };
  }

  // Case 2: Quote present -> check NSE calendar + timestamp freshness strictly
  if (quote && quote.available && quote.livePrice !== null && quote.livePrice > 0) {
    const freshness = evaluateQuoteFreshness({
      lastUpdated: quote.lastUpdated,
      marketTimeUnixSec: quote.marketTimestampSec,
      marketTimeIst: quote.marketTimeIst,
      marketDateIst: quote.marketDateIst,
      marketState: quote.marketState,
      now: input.now,
    });

    if (freshness.isLive) {
      const liveRounded = Number(quote.livePrice.toFixed(2));
      const intradayMovePct =
        validEodClose !== null && validEodClose > 0
          ? Number((((liveRounded - validEodClose) / validEodClose) * 100).toFixed(2))
          : typeof quote.changePct === 'number' && Number.isFinite(quote.changePct)
            ? Number(quote.changePct.toFixed(2))
            : null;
      const quoteHm = formatIstHm(freshness.quoteTimestampIso) || checkedHm;
      const sourceLabel = quote.source?.trim() || 'Yahoo Finance';

      return {
        status: 'LIVE_QUOTE',
        badgeLabel: 'Live Quote',
        displayPrice: liveRounded,
        displayChangePct: intradayMovePct,
        livePriceForActionPlan: liveRounded,
        timestampLabel: quoteHm ? `${quoteHm} · ${sourceLabel}` : sourceLabel,
        detailNote:
          validEodClose !== null
            ? `Active NSE live price (${sourceLabel}) vs EOD ₹${validEodClose.toFixed(2)} (${eodDateLabel}).`
            : `Active NSE live price (${sourceLabel}).`,
        isUsingLivePrice: true,
      };
    }

    // Market closed or stale quote -> fall back cleanly to official NSE EOD Bhavcopy close
    const closedHint = freshness.isHoliday
      ? 'NSE Holiday'
      : freshness.isWeekend
        ? 'Market Closed'
        : freshness.isMarketClosed
          ? 'Market Closed'
          : 'Quote Stale';

    return {
      status: 'EOD_BHAVCOPY',
      badgeLabel: 'EOD Bhavcopy',
      displayPrice: validEodClose,
      displayChangePct: validEodChangePct,
      livePriceForActionPlan: null,
      timestampLabel: checkedHm
        ? `${closedHint} · EOD ${eodDateLabel} · Checked ${checkedHm}`
        : `${closedHint} · EOD ${eodDateLabel}`,
      detailNote:
        freshness.reason ||
        `Market is not in live trading session — displaying EOD Bhavcopy close (${eodDateLabel}).`,
      isUsingLivePrice: false,
    };
  }

  // Case 3: Initial EOD Bhavcopy state before or without live quote
  return {
    status: 'EOD_BHAVCOPY',
    badgeLabel: 'EOD Bhavcopy',
    displayPrice: validEodClose,
    displayChangePct: validEodChangePct,
    livePriceForActionPlan: null,
    timestampLabel: `EOD ${eodDateLabel}`,
    detailNote: `Official NSE EOD Bhavcopy close (${eodDateLabel}). Click Refresh Quote during market hours for live price.`,
    isUsingLivePrice: false,
  };
}
