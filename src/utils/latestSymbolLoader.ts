interface SymbolLoadHandlers<T> {
  onStart: () => void;
  onSuccess: (value: T) => void;
  onError: (error: unknown) => void;
  onFinish: () => void;
}

/** Isolate independent symbol requests and same-symbol refreshes. */
export function createLatestSymbolLoader<T extends { symbol: string }>() {
  let sequence = 0;
  return {
    invalidate() { sequence++; },
    async load(symbol: string, fetchValue: () => Promise<T>, handlers: SymbolLoadHandlers<T>): Promise<void> {
      const request = ++sequence;
      handlers.onStart();
      try {
        const value = await fetchValue();
        if (request !== sequence) return;
        if (!value || typeof value.symbol !== 'string' ||
            !symbol.trim() || value.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase()) {
          throw new Error('Response missing or symbol mismatch');
        }
        handlers.onSuccess(value);
      } catch (error) {
        if (request === sequence) handlers.onError(error);
      } finally {
        if (request === sequence) handlers.onFinish();
      }
    },
  };
}
