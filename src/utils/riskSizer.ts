export interface SimpleRiskSizerInput {
  capitalInr: number;
  riskPercent: number;
  entryPrice: number;
  stopLoss: number;
}

export interface SimpleRiskSizerResult {
  available: boolean;
  riskBudgetInr: number | null;
  buyQuantity: number | null;
  positionValueInr: number | null;
}

/** Fail-closed sizing for the BotView quick risk modal; keeps its existing risk-budget formula. */
export function calculateSimpleRiskSizer(input: SimpleRiskSizerInput): SimpleRiskSizerResult {
  const validPositive = (value: number): boolean =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;

  if (
    !validPositive(input.capitalInr) ||
    !validPositive(input.riskPercent) ||
    !validPositive(input.entryPrice) ||
    !validPositive(input.stopLoss) ||
    input.stopLoss >= input.entryPrice
  ) {
    return {
      available: false,
      riskBudgetInr: null,
      buyQuantity: null,
      positionValueInr: null,
    };
  }

  const entryPaise = Math.round(input.entryPrice * 100);
  const stopPaise = Math.round(input.stopLoss * 100);
  const wholePaise =
    Number.isSafeInteger(entryPaise) &&
    entryPaise / 100 === input.entryPrice &&
    Number.isSafeInteger(stopPaise) &&
    stopPaise / 100 === input.stopLoss &&
    entryPaise > stopPaise;

  const riskBudgetInr = input.capitalInr * (input.riskPercent / 100);
  const stopDistanceInr = wholePaise
    ? (entryPaise - stopPaise) / 100
    : input.entryPrice - input.stopLoss;
  if (!Number.isFinite(riskBudgetInr) || riskBudgetInr <= 0 || !Number.isFinite(stopDistanceInr) || stopDistanceInr <= 0) {
    return {
      available: false,
      riskBudgetInr: null,
      buyQuantity: null,
      positionValueInr: null,
    };
  }

  const buyQuantity = wholePaise
    ? Math.floor((input.capitalInr * input.riskPercent) / (entryPaise - stopPaise))
    : Math.floor(riskBudgetInr / stopDistanceInr);
  const positionValueInr = buyQuantity * input.entryPrice;
  if (!Number.isFinite(buyQuantity) || buyQuantity < 0 || !Number.isFinite(positionValueInr)) {
    return {
      available: false,
      riskBudgetInr: null,
      buyQuantity: null,
      positionValueInr: null,
    };
  }

  return {
    available: true,
    riskBudgetInr,
    buyQuantity,
    positionValueInr,
  };
}
