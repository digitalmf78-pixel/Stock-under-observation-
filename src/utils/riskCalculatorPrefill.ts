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

export const RISK_PROFILE_STORAGE_KEY = 'nse_scanner_risk_profile_v1';
export const RISK_PROFILE_UPDATED_EVENT = 'nse-risk-profile-updated';

export interface SavedRiskProfile {
  capitalInr: number;
  riskPct: number;
}

export const DEFAULT_SAVED_RISK_PROFILE: SavedRiskProfile = {
  capitalInr: 1_000_000,
  riskPct: 1,
};

export function loadSavedRiskProfile(): SavedRiskProfile {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_SAVED_RISK_PROFILE };
  }
  try {
    const raw = window.localStorage.getItem(RISK_PROFILE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SAVED_RISK_PROFILE };
    const parsed = JSON.parse(raw) as Partial<SavedRiskProfile>;
    const capitalInr =
      typeof parsed.capitalInr === 'number' && Number.isFinite(parsed.capitalInr) && parsed.capitalInr >= 1_000
        ? parsed.capitalInr
        : DEFAULT_SAVED_RISK_PROFILE.capitalInr;
    const riskPct =
      typeof parsed.riskPct === 'number' && Number.isFinite(parsed.riskPct) && parsed.riskPct > 0 && parsed.riskPct <= 25
        ? parsed.riskPct
        : DEFAULT_SAVED_RISK_PROFILE.riskPct;
    return { capitalInr, riskPct };
  } catch {
    return { ...DEFAULT_SAVED_RISK_PROFILE };
  }
}

export function saveRiskProfile(next: Partial<SavedRiskProfile>): SavedRiskProfile {
  const current = loadSavedRiskProfile();
  const merged: SavedRiskProfile = {
    capitalInr:
      typeof next.capitalInr === 'number' && Number.isFinite(next.capitalInr) && next.capitalInr >= 1_000
        ? Math.round(next.capitalInr)
        : current.capitalInr,
    riskPct:
      typeof next.riskPct === 'number' && Number.isFinite(next.riskPct) && next.riskPct > 0 && next.riskPct <= 25
        ? Number(next.riskPct.toFixed(2))
        : current.riskPct,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RISK_PROFILE_STORAGE_KEY, JSON.stringify(merged));
      window.dispatchEvent(new CustomEvent(RISK_PROFILE_UPDATED_EVENT, { detail: merged }));
    } catch {
      // Ignore storage quota errors
    }
  }
  return merged;
}

export interface QuickPositionSizingInput {
  capitalInr: number;
  riskPct: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice?: number | null;
  maxSinglePositionPct?: number;
}

export interface QuickPositionSizingResult {
  valid: boolean;
  reason: string | null;
  shares: number;
  rawSharesByRisk: number;
  maxSharesBySingleCap: number;
  cappedBySinglePosition: boolean;
  allocationInr: number;
  allocationPctOfCapital: number;
  riskBudgetInr: number;
  actualRiskInr: number;
  riskPerShare: number;
  stopDistancePct: number;
  rewardPerShare: number | null;
  rewardRiskRatio: number | null;
  expectedProfitInr: number | null;
}

export function computeQuickPositionSizing(
  input: QuickPositionSizingInput
): QuickPositionSizingResult {
  const maxSinglePositionPct = input.maxSinglePositionPct ?? 15;
  const empty = (reason: string): QuickPositionSizingResult => ({
    valid: false,
    reason,
    shares: 0,
    rawSharesByRisk: 0,
    maxSharesBySingleCap: 0,
    cappedBySinglePosition: false,
    allocationInr: 0,
    allocationPctOfCapital: 0,
    riskBudgetInr: 0,
    actualRiskInr: 0,
    riskPerShare: 0,
    stopDistancePct: 0,
    rewardPerShare: null,
    rewardRiskRatio: null,
    expectedProfitInr: null,
  });

  if (!Number.isFinite(input.capitalInr) || input.capitalInr <= 0) {
    return empty('Enter capital above ₹0.');
  }
  if (!Number.isFinite(input.riskPct) || input.riskPct <= 0 || input.riskPct > 25) {
    return empty('Risk % must be between 0.1% and 25%.');
  }
  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0) {
    return empty('Valid entry price required.');
  }
  if (!Number.isFinite(input.stopLoss) || input.stopLoss <= 0) {
    return empty('Valid stop-loss required.');
  }
  if (input.entryPrice <= input.stopLoss) {
    return empty('Long setup requires Entry Price > Stop-Loss.');
  }

  const entryPaise = Math.round(input.entryPrice * 100);
  const stopPaise = Math.round(input.stopLoss * 100);
  const wholePaise =
    Number.isSafeInteger(entryPaise) &&
    entryPaise / 100 === input.entryPrice &&
    Number.isSafeInteger(stopPaise) &&
    stopPaise / 100 === input.stopLoss &&
    entryPaise > stopPaise;

  const riskPerShare = wholePaise
    ? (entryPaise - stopPaise) / 100
    : input.entryPrice - input.stopLoss;
  const stopDistancePct = (riskPerShare / input.entryPrice) * 100;
  const riskBudgetInr = (input.capitalInr * input.riskPct) / 100;
  const rawSharesByRisk = wholePaise
    ? Math.floor((input.capitalInr * input.riskPct) / (entryPaise - stopPaise))
    : Math.floor(riskBudgetInr / riskPerShare);
  const maxCapInr = (input.capitalInr * maxSinglePositionPct) / 100;
  const wholeEntryPaise =
    Number.isSafeInteger(entryPaise) && entryPaise / 100 === input.entryPrice && entryPaise > 0;
  const maxSharesBySingleCap = wholeEntryPaise
    ? Math.floor((input.capitalInr * maxSinglePositionPct) / entryPaise)
    : Math.floor(maxCapInr / input.entryPrice);
  const shares = Math.max(0, Math.min(rawSharesByRisk, maxSharesBySingleCap));
  const cappedBySinglePosition = rawSharesByRisk > maxSharesBySingleCap;
  const allocationInr = shares * input.entryPrice;
  const allocationPctOfCapital = (allocationInr / input.capitalInr) * 100;
  const actualRiskInr = shares * riskPerShare;

  const hasValidTarget =
    input.targetPrice !== null &&
    input.targetPrice !== undefined &&
    Number.isFinite(input.targetPrice) &&
    input.targetPrice > input.entryPrice;
  const targetPaise = hasValidTarget ? Math.round((input.targetPrice as number) * 100) : 0;
  const wholeTargetPaise =
    hasValidTarget &&
    wholePaise &&
    Number.isSafeInteger(targetPaise) &&
    targetPaise / 100 === input.targetPrice &&
    targetPaise > entryPaise;
  const rewardPerShare = hasValidTarget
    ? wholeTargetPaise
      ? (targetPaise - entryPaise) / 100
      : (input.targetPrice as number) - input.entryPrice
    : null;
  const rewardRiskRatio =
    rewardPerShare !== null
      ? wholeTargetPaise
        ? Number(((targetPaise - entryPaise) / (entryPaise - stopPaise)).toFixed(2))
        : Number((rewardPerShare / riskPerShare).toFixed(2))
      : null;
  const expectedProfitInr = rewardPerShare !== null ? shares * rewardPerShare : null;

  return {
    valid: true,
    reason: null,
    shares,
    rawSharesByRisk,
    maxSharesBySingleCap,
    cappedBySinglePosition,
    allocationInr,
    allocationPctOfCapital,
    riskBudgetInr,
    actualRiskInr,
    riskPerShare,
    stopDistancePct,
    rewardPerShare,
    rewardRiskRatio,
    expectedProfitInr,
  };
}

