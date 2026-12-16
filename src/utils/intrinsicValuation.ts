import type { FundamentalProfile } from '../types/trading';

export type IntrinsicValuationStatus =
  | 'UNDERVALUED'
  | 'FAIR_VALUE'
  | 'OVERVALUED'
  | 'UNAVAILABLE';

export interface IntrinsicValuationSnapshot {
  bookValuePerShare: number | null;
  totalDebtInr: number | null;
  operatingCashFlowInr: number | null;
  freeCashFlowInr: number | null;
  evToEbitda: number | null;
  grahamNumber: number | null;
  dcfIntrinsicPerShare: number | null;
  forwardPeFairValue: number | null;
  intrinsicFairValue: number | null;
  marginOfSafetyPct: number | null;
  valuationStatus: IntrinsicValuationStatus;
  modelBasis: string;
}

function finitePositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function finiteNumber(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function computeIntrinsicValuationSnapshot(input: {
  closePrice: number | null | undefined;
  fundamentals: FundamentalProfile | null | undefined;
}): IntrinsicValuationSnapshot {
  const f = input.fundamentals ?? null;
  const price = finitePositive(input.closePrice);
  const yr0 = f?.annualYears?.[0] ?? null;

  const bvpsDirect = finitePositive(f?.bookValuePerShare);
  const pb = finitePositive(f?.priceToBook);
  const bvpsFromEquity =
    yr0 && finitePositive(yr0.equity) && finitePositive(yr0.shares)
      ? yr0.equity! / yr0.shares!
      : null;

  const bookValuePerShare =
    bvpsDirect ??
    (price !== null && pb !== null ? Number((price / pb).toFixed(2)) : null) ??
    (bvpsFromEquity !== null && Number.isFinite(bvpsFromEquity)
      ? Number(bvpsFromEquity.toFixed(2))
      : null);

  const pe = finitePositive(f?.trailingPE);
  const impliedPeEps = pe !== null && price !== null ? price / pe : null;

  const hasTwoQ =
    f?.epsPrev !== null &&
    f?.epsPrev !== undefined &&
    Number.isFinite(f.epsPrev) &&
    f?.epsCurr !== null &&
    f?.epsCurr !== undefined &&
    Number.isFinite(f.epsCurr);
  const twoQAnnualizedEps = hasTwoQ ? (f!.epsPrev! + f!.epsCurr!) * 2 : null;

  let epsTtm =
    finitePositive(f?.epsTtmCurr) ??
    finitePositive(twoQAnnualizedEps) ??
    finitePositive(yr0?.dilutedEps) ??
    impliedPeEps;

  if (
    impliedPeEps !== null &&
    epsTtm !== null &&
    epsTtm > 0 &&
    (epsTtm / impliedPeEps > 2.2 || impliedPeEps / epsTtm > 2.2)
  ) {
    epsTtm = impliedPeEps;
  }

  const grahamNumber =
    epsTtm !== null && epsTtm > 0 && bookValuePerShare !== null && bookValuePerShare > 0
      ? Number(Math.sqrt(22.5 * epsTtm * bookValuePerShare).toFixed(2))
      : null;

  const fcfInr = finiteNumber(f?.freeCashFlowInr) ?? finiteNumber(yr0?.fcf);
  const sharesOut =
    finitePositive(f?.sharesOutstanding) ??
    finitePositive(yr0?.shares) ??
    (finitePositive(f?.marketCapInr) !== null && price !== null
      ? f!.marketCapInr! / price
      : null);

  const epsGrowthYoyPct =
    finitePositive(f?.epsTtmPrev) !== null && finiteNumber(f?.epsTtmCurr) !== null
      ? ((f!.epsTtmCurr! - f!.epsTtmPrev!) / Math.abs(f!.epsTtmPrev!)) * 100
      : finiteNumber(f?.profitGrowthPct);

  let dcfIntrinsicPerShare: number | null = null;
  if (fcfInr !== null && fcfInr > 0 && sharesOut !== null && sharesOut > 0) {
    const rawG = epsGrowthYoyPct !== null ? epsGrowthYoyPct / 100 : 0.1;
    const g = Math.max(0.05, Math.min(0.15, rawG));
    const r = 0.11;
    const tg = 0.03;
    let pv = 0;
    let proj = fcfInr;
    for (let yr = 1; yr <= 5; yr++) {
      proj *= 1 + g;
      pv += proj / (1 + r) ** yr;
    }
    const terminal = (proj * (1 + tg)) / (r - tg);
    pv += terminal / (1 + r) ** 5;
    dcfIntrinsicPerShare = Number((pv / sharesOut).toFixed(2));
  }

  const forwardPeFairValue =
    twoQAnnualizedEps !== null && twoQAnnualizedEps > 0 && pe !== null
      ? Number((twoQAnnualizedEps * pe).toFixed(2))
      : null;

  const primaryModels: number[] = [];
  const primaryLabels: string[] = [];
  if (grahamNumber !== null) {
    primaryModels.push(grahamNumber);
    primaryLabels.push('Graham Number');
  }
  if (dcfIntrinsicPerShare !== null) {
    primaryModels.push(dcfIntrinsicPerShare);
    primaryLabels.push('5Y DCF');
  }

  let intrinsicFairValue: number | null = null;
  let modelBasis = 'UNAVAILABLE';
  if (primaryModels.length > 0) {
    intrinsicFairValue = Number(
      (primaryModels.reduce((acc, v) => acc + v, 0) / primaryModels.length).toFixed(2)
    );
    modelBasis = primaryLabels.join(' + ');
  } else if (forwardPeFairValue !== null) {
    intrinsicFairValue = forwardPeFairValue;
    modelBasis = '2Q Run-Rate × P/E';
  }

  const marginOfSafetyPct =
    intrinsicFairValue !== null && intrinsicFairValue > 0 && price !== null
      ? Number((((intrinsicFairValue - price) / intrinsicFairValue) * 100).toFixed(1))
      : null;

  const valuationStatus: IntrinsicValuationStatus =
    intrinsicFairValue === null || marginOfSafetyPct === null
      ? 'UNAVAILABLE'
      : marginOfSafetyPct >= 20
        ? 'UNDERVALUED'
        : marginOfSafetyPct <= -20
          ? 'OVERVALUED'
          : 'FAIR_VALUE';

  const ocfCheck = f?.checks?.find((c) => c.key === 'operatingCashFlowInr');
  const operatingCashFlowInr =
    finiteNumber(f?.operatingCashFlowInr) ??
    finiteNumber(ocfCheck?.secondaryValue) ??
    finiteNumber(yr0?.ocf);

  return {
    bookValuePerShare,
    totalDebtInr: finiteNumber(yr0?.totalDebt),
    operatingCashFlowInr,
    freeCashFlowInr: fcfInr,
    evToEbitda: finitePositive(f?.evToEbitda),
    grahamNumber,
    dcfIntrinsicPerShare,
    forwardPeFairValue,
    intrinsicFairValue,
    marginOfSafetyPct,
    valuationStatus,
    modelBasis,
  };
}
