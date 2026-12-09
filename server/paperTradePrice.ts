export interface AutoPaperTradePriceInput {
  quoteAvailable: boolean;
  quotePrice: number | null;
  quoteIsStale: boolean;
  quoteMarketDateIst: string | null;
  eodPrice: number | null;
  eodDate: string | null;
}

export interface AutoPaperTradePrice {
  price: number;
  source: 'LIVE_YAHOO' | 'NSE_EOD';
}

/** Prefer a freshness-validated Yahoo mark; otherwise use EOD only when it is not older than a stale quote. */
export function resolveAutoPaperTradePrice(input: AutoPaperTradePriceInput): AutoPaperTradePrice {
  const validQuote =
    input.quoteAvailable &&
    input.quotePrice !== null &&
    Number.isFinite(input.quotePrice) &&
    input.quotePrice > 0;
  const validEod =
    input.eodPrice !== null &&
    Number.isFinite(input.eodPrice) &&
    input.eodPrice > 0;

  if (validQuote && !input.quoteIsStale) {
    return { price: Number(input.quotePrice!.toFixed(2)), source: 'LIVE_YAHOO' };
  }

  if (
    validQuote &&
    input.quoteIsStale &&
    input.quoteMarketDateIst &&
    input.eodDate &&
    input.quoteMarketDateIst > input.eodDate &&
    validEod
  ) {
    throw new Error(
      'The stale Yahoo quote is newer than the available NSE EOD reference. Enter a manual price or wait for a fresh quote/EOD update.'
    );
  }

  if (validEod) {
    return { price: Number(input.eodPrice!.toFixed(2)), source: 'NSE_EOD' };
  }

  if (validQuote && input.quoteIsStale) {
    throw new Error('The available Yahoo quote is stale and no valid NSE EOD reference is available. Enter a manual price.');
  }

  throw new Error('No valid Yahoo or NSE EOD paper-trade price is available.');
}

/** For stale marks, EOD is preferred when its session date is equal to or newer than the quote date. */
export function isEodAtLeastAsRecentAsStaleQuote(
  quoteMarketDateIst: string | null,
  eodDate: string | null
): boolean {
  if (!quoteMarketDateIst) return true;
  if (!eodDate) return false;
  return quoteMarketDateIst <= eodDate;
}
