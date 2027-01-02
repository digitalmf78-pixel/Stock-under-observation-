import type { LiveStockQuote } from '../types/trading';

// The live quote endpoint accepts at most 50 distinct symbols per request.
export function radarBatches(symbols: string[]): string[][] {
  const unique = [...new Set(symbols)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += 50) batches.push(unique.slice(i, i + 50));
  return batches;
}

// A missing entry records an attempted symbol whose own quote did not arrive.
export async function readRadarQuoteBatches(
  symbols: string[],
  read: (batch: string[]) => Promise<Partial<Record<string, LiveStockQuote>> | undefined>,
  publish: (batch: Record<string, LiveStockQuote | undefined>) => void,
  signal: AbortSignal,
): Promise<string | undefined> {
  let firstError: string | undefined;
  for (const batch of radarBatches(symbols)) {
    if (signal.aborted) break;
    let quotes: Partial<Record<string, LiveStockQuote>> | undefined;
    try {
      quotes = await read(batch);
    } catch (error) {
      firstError ??= error instanceof Error ? error.message : 'Live quote request failed';
    }
    if (signal.aborted) break;
    const results = Object.fromEntries(batch.map(symbol => {
      const quote = quotes?.[symbol];
      return [symbol, quote?.symbol === symbol ? quote : undefined];
    }));
    publish(results);
  }
  return firstError;
}
