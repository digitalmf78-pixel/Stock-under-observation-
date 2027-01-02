export function matchesStockSymbol(selected: string, actual: unknown): boolean {
  const expected = selected.trim().toUpperCase();
  return expected !== '' && typeof actual === 'string' && actual.trim().toUpperCase() === expected;
}

// Detail and quote arrive independently. Match both before deriving prices, alerts or plans.
export function selectStockDetailInputs<D extends { summary: { symbol: string } }, Q extends { symbol: string }>(
  selected: string,
  detail: D | null,
  quote: Q | null,
) {
  return {
    data: matchesStockSymbol(selected, detail?.summary?.symbol) ? detail : null,
    liveQuote: matchesStockSymbol(selected, quote?.symbol) ? quote : null,
  };
}
