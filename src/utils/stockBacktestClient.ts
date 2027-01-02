import type { BacktestResult } from '../types/trading';
import { parseJsonResponseSafe } from './safeJsonFetch';
import { matchesStockSymbol } from './stockDetailSelection';

export async function fetchStockBacktest(symbol: string, params: BacktestResult['params'], signal: AbortSignal) {
  const query = new URLSearchParams({
    holdDays: String(params.holdDays), targetR: String(params.targetR),
    stopMode: params.stopMode, signalScope: params.signalScope,
  });
  const response = await fetch(`/api/stock/${encodeURIComponent(symbol)}/backtest?${query}`, { signal });
  const result = await parseJsonResponseSafe<BacktestResult>(response);
  const used = result?.params;
  if (!matchesStockSymbol(symbol, result?.symbol) || !used ||
      used.holdDays !== params.holdDays || used.targetR !== params.targetR ||
      used.stopMode !== params.stopMode || used.signalScope !== params.signalScope) {
    throw new Error('Backtest response does not match the selected stock and settings.');
  }
  return result;
}

export function formatBacktestProfitFactor(metrics: Pick<BacktestResult['metrics'], 'profitFactor' | 'wins'>) {
  if (metrics.profitFactor !== null) return metrics.profitFactor.toFixed(2);
  return metrics.wins > 0 ? 'No gross loss' : '—';
}
