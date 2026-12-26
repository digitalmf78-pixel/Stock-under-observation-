export interface CatalystDeskSearchItem {
  symbol: string;
  companyName: string | null;
  headline: string;
  detail: string | null;
  source: string;
  dealMeta?: {
    dealType: string;
    buySell: string;
    clientName: string;
    valueCr: number | null;
    quantity: number | null;
    tradePrice: number | null;
  } | null;
}

/**
 * Matches the Catalyst Desk search box against all user-visible identifying
 * text, including bulk/block deal client attribution.
 */
export function matchesCatalystDeskSearch(
  item: CatalystDeskSearchItem,
  rawQuery: string
): boolean {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return true;

  const searchableValues = [
    item.symbol,
    item.companyName,
    item.headline,
    item.detail,
    item.source,
    item.dealMeta?.clientName,
    item.dealMeta?.dealType,
    item.dealMeta?.buySell,
  ];

  return searchableValues.some(
    (value) => typeof value === 'string' && value.toLocaleLowerCase().includes(query)
  );
}
