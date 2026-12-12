// The live quote endpoint accepts at most 50 distinct symbols per request.
export function radarBatches(symbols: string[]): string[][] {
  const unique = [...new Set(symbols)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += 50) batches.push(unique.slice(i, i + 50));
  return batches;
}
