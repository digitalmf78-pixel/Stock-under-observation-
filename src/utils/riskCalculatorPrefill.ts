export interface RiskCalculatorPricePrefill {
  entryPrice: number;
  stopLoss: number;
  targetPrice?: number | null;
}

export interface RiskCalculatorPriceValues {
  entryPrice: number;
  stopLoss: number;
  targetPrice: number | null;
}

const DEFAULT_RISK_CALCULATOR_PRICES: RiskCalculatorPriceValues = {
  entryPrice: 1175,
  stopLoss: 1095,
  targetPrice: 1360,
};

/**
 * Resolve defaults only when no prefill exists.
 * A present-but-invalid/absent prefill price must remain visible to fail-closed validation,
 * rather than being replaced by a plausible-looking demo price or a stale prior target.
 */
export function resolveRiskCalculatorPriceValues(
  prefill?: RiskCalculatorPricePrefill | null
): RiskCalculatorPriceValues {
  if (prefill === null || prefill === undefined) {
    return { ...DEFAULT_RISK_CALCULATOR_PRICES };
  }

  return {
    entryPrice: prefill.entryPrice,
    stopLoss: prefill.stopLoss,
    targetPrice: prefill.targetPrice ?? null,
  };
}

export interface RadarSizingContext {
  capital: number;
  riskPct: number;
  radarShares: number;
}

export interface RiskCalculatorPrefill extends RiskCalculatorPricePrefill {
  symbol: string;
  radar?: RadarSizingContext;
}

export function resolveCalculatorSizing(radar?: RadarSizingContext) {
  return {
    accountEquityInr: radar?.capital ?? 1_000_000,
    riskPerTradePct: radar?.riskPct ?? 1,
  };
}
