import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BSE, NSEClient } from 'nse-bse-api';
import {
  CRORE_IN_INR,
  isOfficialIndianSourceLabel,
  isScreenerSourceLabel,
  isYahooFundamentalSourceLabel,
} from './fundamentalAudit.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import {
  loadBseScripMap,
  loadIndianFundamentalsCache,
  rateLimitedScreenerFetch,
  saveIndianFundamentalsEntry,
  type IndianFundamentalsPayload,
} from './indianFundamentals.ts';
import {
  classifyMarketCap,
  loadLiveFundamentalOverrides,
  toIstDateIso,
  upsertAndSaveFundamentalOverrides,
  type LiveFundamentalRecord,
} from './liveFetcher.ts';
import type {
  NseSecurityMasterRecord,
  NseSecurityMasterSnapshot,
} from './nseSecurityMaster.ts';
import { upsertCatalystOfficialDates } from './catalystFetcher.ts';
import type {
  FundamentalMetricEvidence,
  FundamentalProfile,
  FundamentalVaultEntry,
  FundamentalVaultSummary,
  MarketCapCategory,
  OfficialResultCalendarSyncResult,
  QuarterlyFinancialPoint,
  ResultDateStatus,
  ScreenerBulkScreenRow,
  ScreenerRow,
  SevenMetricKey,
  StrongFundamentalGateResult,
  StrongFundamentalGateStatus,
  StrongFundamentalSectorType,
} from '../src/types/trading.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_LIQUID_MIN_TURNOVER_CR = 3.0;
export const DEFAULT_LIQUID_MIN_CLOSE_PRICE = 20;
export const DEFAULT_SCREENER_BULK_SCREEN_URLS = [
  'https://www.screener.in/screens/357649/all-stocks/',
  'https://www.screener.in/screen/raw/?sort=Market+Capitalization&order=desc&query=Market+Capitalization+%3E+100',
];

export interface LiquidSwingUniverseOptions {
  minAvgTurnoverCr?: number;
  minClosePrice?: number;
  maxSymbols?: number;
  securityMasterBySymbol?: Map<string, NseSecurityMasterRecord>;
}

const EXCLUDED_INSTRUMENT_TYPES = new Set([
  'ETF',
  'REIT',
  'INVIT',
  'DEBT',
  'SGB',
  'BOND',
  'PREFERENCE',
  'WARRANT',
]);

export function loadNseSecurityMasterMap(
  rootDir = process.cwd()
): Map<string, NseSecurityMasterRecord> {
  const file = path.join(rootDir, 'data', 'inputs', 'nse_security_master.json');
  const snap = readJsonSafe<NseSecurityMasterSnapshot | null>(file, null);
  const map = new Map<string, NseSecurityMasterRecord>();
  for (const rec of snap?.records ?? []) {
    const sym = (rec.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const prev = map.get(sym);
    if (!prev || rec.instrumentType !== 'EQUITY') {
      map.set(sym, { ...rec, symbol: sym });
    }
  }
  return map;
}

/**
 * Selects real, liquid NSE Equity (`EQ`) swing candidates (`20D Avg Turnover >= ₹3 Cr`)
 * out of the full Bhavcopy universe, reducing ~2,650+ symbols down to ~450–600 actionable stocks.
 */
export function selectLiquidSwingUniverse(
  rows: ReadonlyArray<ScreenerRow>,
  options: LiquidSwingUniverseOptions = {}
): ScreenerRow[] {
  const minTurnoverCr = options.minAvgTurnoverCr ?? DEFAULT_LIQUID_MIN_TURNOVER_CR;
  const minClosePrice = options.minClosePrice ?? DEFAULT_LIQUID_MIN_CLOSE_PRICE;
  const secMaster = options.securityMasterBySymbol;

  const filtered = rows.filter((row) => {
    const sym = (row.symbol || '').trim().toUpperCase();
    if (!sym || sym.endsWith('-RE')) return false;
    if ((row.series || '').trim().toUpperCase() !== 'EQ') return false;
    if (row.isT2tSeries) return false;
    if (!Number.isFinite(row.closePrice) || row.closePrice < minClosePrice) return false;
    if (
      row.avgTurnover20DCr === null ||
      !Number.isFinite(row.avgTurnover20DCr) ||
      row.avgTurnover20DCr < minTurnoverCr
    ) {
      return false;
    }
    const masterEntry = secMaster?.get(sym);
    if (masterEntry) {
      const inst = (masterEntry.instrumentType || '').toUpperCase();
      if (EXCLUDED_INSTRUMENT_TYPES.has(inst)) return false;
      const series = (masterEntry.series || '').trim().toUpperCase();
      if (series && series !== 'EQ') return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const turnDiff = (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
    if (Math.abs(turnDiff) > 0.001) return turnDiff;
    const mcapDiff = (b.marketCapCr ?? 0) - (a.marketCapCr ?? 0);
    if (Math.abs(mcapDiff) > 1) return mcapDiff;
    return a.symbol.localeCompare(b.symbol);
  });

  if (options.maxSymbols && options.maxSymbols > 0) {
    return sorted.slice(0, options.maxSymbols);
  }
  return sorted;
}

const IT_SOFTWARE_EXCLUSION_RE =
  /\b(information technology|it\s*-\s*software|it software|software|computer|it services|digital services)\b/i;

const FINANCIAL_SECTOR_RE =
  /\b(bank|banks|banking|nbfc|non banking finance|housing finance|microfinance|financial services|finance|asset management|mutual fund|insurance|life insurance|general insurance|broking|brokerage|capital markets|credit card|fintech|investment company|leasing|factoring)\b/i;

const KNOWN_FINANCIAL_SYMBOL_HINTS = new Set([
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'KOTAKBANK',
  'AXISBANK',
  'INDUSINDBK',
  'BANKBARODA',
  'PNB',
  'CANBK',
  'UNIONBANK',
  'FEDERALBNK',
  'IDFCFIRSTB',
  'AUBANK',
  'BANDHANBNK',
  'RBLBANK',
  'KARURVYSYA',
  'YESBANK',
  'IOB',
  'UCOBANK',
  'MAHABANK',
  'INDIANB',
  'CENTRALBK',
  'BANKINDIA',
  'CSBBANK',
  'CUB',
  'DCB',
  'SOUTHBANK',
  'J&KBANK',
  'KTKBANK',
  'TMB',
  'BAJFINANCE',
  'BAJAJFINSV',
  'CHOLAFIN',
  'SHRIRAMFIN',
  'MUTHOOTFIN',
  'MANAPPURAM',
  'M&MFIN',
  'LICHSGFIN',
  'PNBHOUSING',
  'CANFINHOME',
  'APTUS',
  'AAVAS',
  'HOMEFIRST',
  'HUDCO',
  'PFC',
  'RECLTD',
  'IRFC',
  'IREDA',
  'JIOFIN',
  'POONAWALLA',
  'LTF',
  'CREDITACC',
  'FIVE-STAR',
  'SBICARD',
  'SBILIFE',
  'HDFCLIFE',
  'ICICIPRULI',
  'ICICIGI',
  'STARHEALTH',
  'NIACL',
  'GICRE',
  'MAXFIN',
  'MFSL',
  'HDFCAMC',
  'NAM-INDIA',
  'UTIAMC',
  'CDSL',
  'BSE',
  'MCX',
  'ANGELONE',
  'MOTILALOFS',
  'IIFL',
  'JMFINANCIL',
  'NUVAMA',
  '360ONE',
  'ABCAPITAL',
  'SUNDARMFIN',
  'CHOLAHLDNG',
  'BAJAJHLDNG',
  'PAYTM',
  'POLICYBZR',
]);

/**
 * Classifies whether a company belongs to Banking / NBFC / Insurance / Financial Services
 * so industrial Debt/Equity and ROCE penalties are properly exempted.
 */
export function isFinancialSectorProfile(params: {
  symbol?: string;
  providerSector?: string;
  companyName?: string;
  isFinancingFormat?: boolean;
}): { isFinancial: boolean; reason: string } {
  if (params.isFinancingFormat) {
    return { isFinancial: true, reason: 'Screener Financing P&L format' };
  }
  const sym = (params.symbol || '').trim().toUpperCase();
  if (sym && KNOWN_FINANCIAL_SYMBOL_HINTS.has(sym)) {
    return { isFinancial: true, reason: `NSE Financial / Bank (${sym})` };
  }

  const sector = (params.providerSector || '').trim();
  const company = (params.companyName || '').trim();

  if (sector) {
    if (IT_SOFTWARE_EXCLUSION_RE.test(sector)) {
      return { isFinancial: false, reason: `IT/Software sector (${sector})` };
    }
    if (FINANCIAL_SECTOR_RE.test(sector)) {
      return { isFinancial: true, reason: `Sector: ${sector}` };
    }
    return { isFinancial: false, reason: `Sector: ${sector}` };
  }

  if (company && !IT_SOFTWARE_EXCLUSION_RE.test(company) && FINANCIAL_SECTOR_RE.test(company)) {
    return { isFinancial: true, reason: `Entity: ${company}` };
  }

  return { isFinancial: false, reason: 'Non-Financial Industrial/Corporate' };
}

export interface StrongFundamentalThresholds {
  minNonFinRoePct: number;
  minNonFinRocePct: number;
  maxDebtToEquity: number;
  idealDebtToEquity: number;
  minInterestCoverage: number;
  minFinancialRoePct: number;
  maxPromoterPledgePct: number;
  maxPeSanity: number;
  maxFinancialPbSanity: number;
  severeProfitDeclinePct: number;
}

export const DEFAULT_STRONG_FUNDAMENTAL_THRESHOLDS: StrongFundamentalThresholds = {
  minNonFinRoePct: 12,
  minNonFinRocePct: 15,
  maxDebtToEquity: 1.0,
  idealDebtToEquity: 0.7,
  minInterestCoverage: 3.0,
  minFinancialRoePct: 12,
  maxPromoterPledgePct: 10,
  maxPeSanity: 80,
  maxFinancialPbSanity: 12,
  severeProfitDeclinePct: -20,
};

function hasVerifiedNonYahooSource(profile: Partial<FundamentalProfile> | undefined): {
  hasValidSource: boolean;
  hasQuarantinedYahooOnly: boolean;
} {
  if (!profile) {
    return { hasValidSource: false, hasQuarantinedYahooOnly: false };
  }

  const srcs = profile.fundamentalSources || [];
  const rawSource = (profile.source || '').trim();

  const nonYahooTrusted =
    srcs.some(
      (s) =>
        isScreenerSourceLabel(s) ||
        isOfficialIndianSourceLabel(s) ||
        s === 'NSE Filing' ||
        s === 'Free Cache' ||
        s === 'TestFixture'
    ) ||
    Boolean(profile.bseFilingVerified) ||
    (!isYahooFundamentalSourceLabel(rawSource) &&
      (rawSource.toLowerCase().includes('screener') ||
        rawSource.toLowerCase().includes('nse xbrl') ||
        rawSource.toLowerCase().includes('bse official filing') ||
        rawSource.toLowerCase().includes('testfixture')));

  const metricEvidences = Object.values(profile.metricEvidence ?? {});
  const evidenceNonYahoo = metricEvidences.some((ev) => {
    const es = (ev?.source || '').trim();
    return Boolean(es && !isYahooFundamentalSourceLabel(es) && !es.toLowerCase().includes('live quote'));
  });

  if (nonYahooTrusted || evidenceNonYahoo) {
    return { hasValidSource: true, hasQuarantinedYahooOnly: false };
  }

  const mentionsYahoo =
    isYahooFundamentalSourceLabel(rawSource) ||
    srcs.some((s) => isYahooFundamentalSourceLabel(s)) ||
    metricEvidences.some((ev) => isYahooFundamentalSourceLabel(ev?.source || ''));

  return { hasValidSource: false, hasQuarantinedYahooOnly: mentionsYahoo };
}

export function getMetricOrSecondary(
  profile: Partial<FundamentalProfile>,
  key: SevenMetricKey
): number | null {
  const direct = profile[key];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const chk = profile.checks?.find((c) => c.key === key);
  if (chk) {
    if (typeof chk.value === 'number' && Number.isFinite(chk.value)) return chk.value;
    if (typeof chk.secondaryValue === 'number' && Number.isFinite(chk.secondaryValue)) {
      return chk.secondaryValue;
    }
  }
  return null;
}

/**
 * Evaluates Sector-Aware Strong Fundamental Quality for the Phase 2/3 Swing Vault.
 * Uses Screener/XBRL/BSE verified metrics (explicitly rejecting Yahoo-only profiles)
 * and exempts Banks / NBFCs / Financial institutions from industrial D/E & ROCE rules.
 */
export function evaluateStrongFundamentalGate(
  input: Partial<FundamentalProfile> & { symbol: string },
  customThresholds?: Partial<StrongFundamentalThresholds>
): StrongFundamentalGateResult {
  const t = { ...DEFAULT_STRONG_FUNDAMENTAL_THRESHOLDS, ...customThresholds };
  const sym = input.symbol.trim().toUpperCase();
  const sectorInfo = isFinancialSectorProfile({
    symbol: sym,
    providerSector: input.providerSector,
    companyName: input.companyName,
    isFinancingFormat: input.isFinancingFormat,
  });
  const sectorType: StrongFundamentalSectorType = sectorInfo.isFinancial
    ? 'FINANCIAL'
    : 'NON_FINANCIAL';

  const { hasValidSource, hasQuarantinedYahooOnly } = hasVerifiedNonYahooSource(input);

  if (!hasValidSource) {
    return {
      symbol: sym,
      sectorType,
      sectorReason: sectorInfo.reason,
      status: 'UNVERIFIED_BLOCKED',
      qualityScore: 0,
      passedRules: [],
      failedRules: [],
      missingRules: ['Verified Indian Fundamentals (Screener/XBRL/BSE)'],
      exemptedRules: [],
      reasons: [
        hasQuarantinedYahooOnly
          ? 'Blocked: Yahoo Finance is price-only/unverified for Indian fundamentals'
          : 'Blocked: No verified Screener.in / NSE XBRL / BSE Official fundamentals',
      ],
      isDebtFree: false,
      hasValidSource: false,
      hasQuarantinedYahooOnly,
      pledgeRiskFlag: false,
      quartersEvaluated: 0,
      profitableQuarters4Q: 0,
      summary: hasQuarantinedYahooOnly
        ? 'Quarantined Yahoo-only record (awaiting Screener/XBRL/BSE sync)'
        : 'Missing verified fundamentals (run Fundamental Vault sync)',
    };
  }

  const roePct = getMetricOrSecondary(input, 'roePct');
  const rocePct = getMetricOrSecondary(input, 'rocePct');
  const debtToEquity = getMetricOrSecondary(input, 'debtToEquity');
  const interestCoverage = getMetricOrSecondary(input, 'interestCoverage');
  const operatingCashFlowInr = getMetricOrSecondary(input, 'operatingCashFlowInr');
  const revenueGrowthPct = getMetricOrSecondary(input, 'revenueGrowthPct');
  const profitGrowthPct = getMetricOrSecondary(input, 'profitGrowthPct');
  const trailingPE =
    typeof input.trailingPE === 'number' && Number.isFinite(input.trailingPE)
      ? input.trailingPE
      : null;
  const priceToBook =
    typeof input.priceToBook === 'number' && Number.isFinite(input.priceToBook)
      ? input.priceToBook
      : null;
  const promoterPledgePct =
    typeof input.promoterPledgePct === 'number' && Number.isFinite(input.promoterPledgePct)
      ? input.promoterPledgePct
      : null;

  const qHistory: QuarterlyFinancialPoint[] = Array.isArray(input.quarterlyHistory)
    ? input.quarterlyHistory.slice(-4)
    : [];
  const quartersEvaluated = qHistory.length;
  const profitableQuarters4Q = qHistory.filter(
    (q) => typeof q.netProfitCr === 'number' && Number.isFinite(q.netProfitCr) && q.netProfitCr > 0
  ).length;

  const passedRules: string[] = [];
  const failedRules: string[] = [];
  const missingRules: string[] = [];
  const exemptedRules: string[] = [];
  const reasons: string[] = [];

  let pledgeRiskFlag = false;
  if (promoterPledgePct !== null) {
    if (promoterPledgePct <= t.maxPromoterPledgePct) {
      passedRules.push(`Promoter Pledge <= ${t.maxPromoterPledgePct}%`);
    } else {
      pledgeRiskFlag = true;
      failedRules.push(`High Promoter Pledge (${promoterPledgePct.toFixed(1)}%)`);
      reasons.push(`High Promoter Pledge ${promoterPledgePct.toFixed(1)}% (> ${t.maxPromoterPledgePct}%)`);
    }
  }

  if (sectorType === 'FINANCIAL') {
    exemptedRules.push(
      'Debt/Equity (Exempt: Bank/NBFC)',
      'ROCE (Exempt: Bank/NBFC)',
      'Interest Coverage (Exempt: Bank/NBFC)',
      'Operating Cash Flow (Exempt: Lending Working Capital)'
    );

    if (roePct === null) {
      missingRules.push(`ROE >= ${t.minFinancialRoePct}%`);
    } else if (roePct >= t.minFinancialRoePct) {
      passedRules.push(`ROE >= ${t.minFinancialRoePct}%`);
    } else {
      failedRules.push(`ROE < ${t.minFinancialRoePct}%`);
      reasons.push(`ROE ${roePct.toFixed(1)}% < ${t.minFinancialRoePct}%`);
    }

    if (profitGrowthPct === null && revenueGrowthPct === null) {
      missingRules.push('YoY Profit/Income Growth');
    } else if (
      (profitGrowthPct !== null && profitGrowthPct > 0) ||
      (revenueGrowthPct !== null && revenueGrowthPct > 0 && (profitGrowthPct === null || profitGrowthPct >= t.severeProfitDeclinePct))
    ) {
      passedRules.push('Positive YoY Growth');
    } else {
      failedRules.push('Negative YoY Profit & Income Growth');
      reasons.push(
        `Weak Growth (Rev: ${revenueGrowthPct !== null ? `${revenueGrowthPct.toFixed(1)}%` : 'N/A'}, PAT: ${profitGrowthPct !== null ? `${profitGrowthPct.toFixed(1)}%` : 'N/A'})`
      );
    }

    if (trailingPE !== null || priceToBook !== null) {
      const peOk = trailingPE === null || (trailingPE > 0 && trailingPE <= t.maxPeSanity);
      const pbOk = priceToBook === null || (priceToBook > 0 && priceToBook <= t.maxFinancialPbSanity);
      if (peOk && pbOk) {
        passedRules.push('Valuation Sanity');
      } else {
        failedRules.push('Extreme Valuation');
        reasons.push(
          `Valuation stretched (P/E: ${trailingPE ?? 'N/A'}, P/B: ${priceToBook ?? 'N/A'})`
        );
      }
    }

    if (quartersEvaluated >= 4) {
      if (profitableQuarters4Q >= 3) {
        passedRules.push('4Q Consistent Profitability');
      } else {
        failedRules.push('Inconsistent 4Q Profits');
        reasons.push(`Only ${profitableQuarters4Q}/${quartersEvaluated} recent quarters profitable`);
      }
    }

    const totalEvaluated = passedRules.length + failedRules.length;
    const rawScore =
      totalEvaluated > 0
        ? Math.round((passedRules.length / Math.max(3, totalEvaluated + missingRules.length)) * 100)
        : 0;
    const qualityScore = Math.max(0, Math.min(100, rawScore));

    let status: StrongFundamentalGateStatus;
    if (pledgeRiskFlag || failedRules.length >= 2 || (roePct !== null && roePct < 8)) {
      status = 'FAIL_WEAK';
    } else if (failedRules.length === 0 && passedRules.length >= 2 && roePct !== null) {
      status = 'STRONG_PASS';
    } else if (failedRules.length === 1 && qualityScore >= 50) {
      status = 'WATCH_PARTIAL';
    } else if (missingRules.length > 0 && failedRules.length === 0) {
      status = 'WATCH_PARTIAL';
    } else {
      status = 'FAIL_WEAK';
    }

    return {
      symbol: sym,
      sectorType,
      sectorReason: sectorInfo.reason,
      status,
      qualityScore,
      passedRules,
      failedRules,
      missingRules,
      exemptedRules,
      reasons,
      isDebtFree: false,
      hasValidSource: true,
      hasQuarantinedYahooOnly: false,
      pledgeRiskFlag,
      quartersEvaluated,
      profitableQuarters4Q,
      summary:
        status === 'STRONG_PASS'
          ? `Bank/NBFC Strong (${passedRules.length} passed, D/E & ROCE exempted)`
          : reasons.length > 0
            ? `Bank/NBFC ${status}: ${reasons.join(' · ')}`
            : `Bank/NBFC Partial (${missingRules.length} metric pending)`,
    };
  }

  // NON_FINANCIAL rules
  if (roePct === null) {
    missingRules.push(`ROE >= ${t.minNonFinRoePct}%`);
  } else if (roePct >= t.minNonFinRoePct) {
    passedRules.push(`ROE >= ${t.minNonFinRoePct}%`);
  } else {
    failedRules.push(`ROE < ${t.minNonFinRoePct}%`);
    reasons.push(`ROE ${roePct.toFixed(1)}% < ${t.minNonFinRoePct}%`);
  }

  if (rocePct === null) {
    missingRules.push(`ROCE >= ${t.minNonFinRocePct}%`);
  } else if (rocePct >= t.minNonFinRocePct) {
    passedRules.push(`ROCE >= ${t.minNonFinRocePct}%`);
  } else {
    failedRules.push(`ROCE < ${t.minNonFinRocePct}%`);
    reasons.push(`ROCE ${rocePct.toFixed(1)}% < ${t.minNonFinRocePct}%`);
  }

  const isDebtFree = debtToEquity !== null && debtToEquity <= 0.1;
  if (debtToEquity === null) {
    missingRules.push(`Debt/Equity <= ${t.maxDebtToEquity}`);
  } else if (debtToEquity <= t.maxDebtToEquity) {
    passedRules.push(
      debtToEquity <= t.idealDebtToEquity
        ? `Low Debt (D/E ${debtToEquity.toFixed(2)})`
        : `Manageable Debt (D/E ${debtToEquity.toFixed(2)})`
    );
  } else {
    failedRules.push(`High Debt (D/E ${debtToEquity.toFixed(2)})`);
    reasons.push(`Debt/Equity ${debtToEquity.toFixed(2)} > ${t.maxDebtToEquity}`);
  }

  const icEvDetail = input.metricEvidence?.interestCoverage?.statusDetail;
  const isDebtFreeIcExemption =
    isDebtFree &&
    (icEvDetail === 'DEBT_FREE' || icEvDetail === 'ZERO_INTEREST' || interestCoverage === null);
  if (isDebtFreeIcExemption) {
    passedRules.push('Interest Coverage (Debt-Free)');
  } else if (interestCoverage === null) {
    missingRules.push(`Interest Coverage >= ${t.minInterestCoverage}x`);
  } else if (interestCoverage >= t.minInterestCoverage) {
    passedRules.push(`Interest Coverage >= ${t.minInterestCoverage}x`);
  } else {
    failedRules.push(`Low Interest Coverage (${interestCoverage.toFixed(2)}x)`);
    reasons.push(`Interest Coverage ${interestCoverage.toFixed(2)}x < ${t.minInterestCoverage}x`);
  }

  if (operatingCashFlowInr === null) {
    missingRules.push('Positive Operating Cash Flow');
  } else if (operatingCashFlowInr > 0) {
    passedRules.push('Positive Operating Cash Flow');
  } else {
    failedRules.push('Negative Operating Cash Flow');
    reasons.push(`Negative OCF (₹${(operatingCashFlowInr / CRORE_IN_INR).toFixed(1)} Cr)`);
  }

  if (revenueGrowthPct === null && profitGrowthPct === null) {
    missingRules.push('YoY Sales / Profit Growth');
  } else if (
    (profitGrowthPct !== null && profitGrowthPct >= 0) ||
    (revenueGrowthPct !== null &&
      revenueGrowthPct >= 0 &&
      (profitGrowthPct === null || profitGrowthPct >= t.severeProfitDeclinePct))
  ) {
    passedRules.push('Positive/Steady Sales & Profit');
  } else {
    failedRules.push('Contracting Sales & Profit');
    reasons.push(
      `Weak YoY Growth (Rev: ${revenueGrowthPct !== null ? `${revenueGrowthPct.toFixed(1)}%` : 'N/A'}, PAT: ${profitGrowthPct !== null ? `${profitGrowthPct.toFixed(1)}%` : 'N/A'})`
    );
  }

  if (quartersEvaluated >= 4) {
    if (profitableQuarters4Q >= 3) {
      passedRules.push('4Q Consistent Profitability');
    } else {
      failedRules.push('Weak 4Q Profit Consistency');
      reasons.push(`Only ${profitableQuarters4Q}/${quartersEvaluated} quarters profitable`);
    }
  }

  const denominator = Math.max(5, passedRules.length + failedRules.length + missingRules.length);
  const qualityScore = Math.max(
    0,
    Math.min(100, Math.round((passedRules.length / denominator) * 100))
  );

  let status: StrongFundamentalGateStatus;
  if (pledgeRiskFlag || failedRules.length >= 2) {
    status = 'FAIL_WEAK';
  } else if (failedRules.length === 0 && passedRules.length >= 4 && roePct !== null && rocePct !== null) {
    status = 'STRONG_PASS';
  } else if (failedRules.length <= 1 && qualityScore >= 55) {
    status = 'WATCH_PARTIAL';
  } else if (failedRules.length === 0 && passedRules.length >= 2) {
    status = 'WATCH_PARTIAL';
  } else {
    status = 'FAIL_WEAK';
  }

  return {
    symbol: sym,
    sectorType,
    sectorReason: sectorInfo.reason,
    status,
    qualityScore,
    passedRules,
    failedRules,
    missingRules,
    exemptedRules,
    reasons,
    isDebtFree,
    hasValidSource: true,
    hasQuarantinedYahooOnly: false,
    pledgeRiskFlag,
    quartersEvaluated,
    profitableQuarters4Q,
    summary:
      status === 'STRONG_PASS'
        ? `Strong Quality (${passedRules.length} rules passed${isDebtFree ? ', Debt-Free' : ''})`
        : reasons.length > 0
          ? `${status}: ${reasons.join(' · ')}`
          : `Partial Coverage (${missingRules.length} deep check pending)`,
  };
}

// ============================================================================
// Source A: Screener.in Bulk Query Screen Seeder & Persistence
// ============================================================================

function screenerBulkSeedPath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'screener_bulk_seed.json');
}

function vaultSyncMetaPath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'vault_sync_meta.json');
}

export interface ScreenerBulkSeedStore {
  updatedAtUtc: string;
  screenUrls: string[];
  pagesFetched: number;
  bySymbol: Record<string, ScreenerBulkScreenRow>;
}

export interface VaultSyncMeta {
  lastBulkSeedAtUtc: string;
  lastCalendarSyncAtUtc: string;
  lastDeepVaultSyncAtUtc: string;
  lastOfficialDatesMatched: number;
  lastSeededCount: number;
}

export function loadScreenerBulkSeed(rootDir = process.cwd()): ScreenerBulkSeedStore {
  return readJsonSafe<ScreenerBulkSeedStore>(
    screenerBulkSeedPath(rootDir),
    {
      updatedAtUtc: '',
      screenUrls: [],
      pagesFetched: 0,
      bySymbol: {},
    },
    {
      validate: (val): val is ScreenerBulkSeedStore =>
        Boolean(val) && typeof val === 'object' && typeof (val as ScreenerBulkSeedStore).bySymbol === 'object',
    }
  );
}

export async function saveScreenerBulkSeed(
  store: ScreenerBulkSeedStore,
  rootDir = process.cwd()
): Promise<void> {
  const file = screenerBulkSeedPath(rootDir);
  await withFileLock(file, () => {
    atomicWriteJsonSync(file, store, { pretty: true, preserveBackup: true });
  });
}

export function loadVaultSyncMeta(rootDir = process.cwd()): VaultSyncMeta {
  return readJsonSafe<VaultSyncMeta>(
    vaultSyncMetaPath(rootDir),
    {
      lastBulkSeedAtUtc: '',
      lastCalendarSyncAtUtc: '',
      lastDeepVaultSyncAtUtc: '',
      lastOfficialDatesMatched: 0,
      lastSeededCount: 0,
    },
    {
      validate: (v): v is VaultSyncMeta => Boolean(v) && typeof v === 'object',
    }
  );
}

export async function updateVaultSyncMeta(
  patch: Partial<VaultSyncMeta>,
  rootDir = process.cwd()
): Promise<VaultSyncMeta> {
  const file = vaultSyncMetaPath(rootDir);
  return withFileLock(file, () => {
    const prev = loadVaultSyncMeta(rootDir);
    const next: VaultSyncMeta = { ...prev, ...patch };
    atomicWriteJsonSync(file, next, { pretty: true, preserveBackup: true });
    return next;
  });
}

function stripTagsAndEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#8377;|₹/g, '₹')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCellNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[₹,%Cr,\s]/gi, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—' || cleaned === 'N/A') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function normalizeColHeader(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9/%]+/g, ' ').trim();
}

/**
 * Parses a Screener.in multi-stock screen HTML table (25-50 companies per page)
 * dynamically matching header column labels so custom Screener columns work cleanly.
 */
export function parseScreenerScreenHtml(
  html: string,
  options?: {
    fetchedAtUtc?: string;
    bseCodeToNse?: Map<string, string>;
  }
): {
  rows: ScreenerBulkScreenRow[];
  hasNextPage: boolean;
  totalPagesDetected: number;
} {
  const fetchedAtUtc = options?.fetchedAtUtc || new Date().toISOString();
  const tableMatch =
    html.match(/<table[^>]*class="[^"]*data-table[^"]*"[^>]*>[\s\S]*?<\/table>/i) ??
    html.match(/<table[\s\S]*?<\/table>/i);
  if (!tableMatch) {
    return { rows: [], hasNextPage: false, totalPagesDetected: 0 };
  }

  const tableHtml = tableMatch[0];
  const theadMatch = tableHtml.match(/<thead[\s\S]*?<\/thead>/i);
  const thSource = theadMatch ? theadMatch[0] : tableHtml;
  const headers = [...thSource.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
    normalizeColHeader(stripTagsAndEntities(m[1]))
  );
  if (headers.length < 3) {
    return { rows: [], hasNextPage: false, totalPagesDetected: 0 };
  }

  const colIdx = (matchers: string[]): number => {
    for (const matcher of matchers) {
      const idx = headers.findIndex((h) => h === matcher || h.includes(matcher));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const nameIdx = colIdx(['name']);
  const cmpIdx = colIdx(['cmp']);
  const peIdx = colIdx(['p/e', 'pe ']);
  const mcapIdx = colIdx(['mar cap', 'market cap']);
  const divIdx = colIdx(['div yld', 'dividend yield']);
  const npQtrIdx = colIdx(['np qtr']);
  const qtrProfVarIdx = colIdx(['qtr profit var', 'profit var']);
  const salesQtrIdx = colIdx(['sales qtr']);
  const qtrSalesVarIdx = colIdx(['qtr sales var', 'sales var']);
  const roceIdx = colIdx(['roce']);
  const roeIdx = colIdx(['roe', 'return on equity']);
  const deIdx = colIdx(['debt / eq', 'debt to equity']);
  const promIdx = colIdx(['promoter hold']);
  const pledgeIdx = colIdx(['pledged']);

  const tbodyMatch = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/i);
  const bodySource = tbodyMatch ? tbodyMatch[0] : tableHtml;
  const rows: ScreenerBulkScreenRow[] = [];

  for (const trMatch of bodySource.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const trAttrs = trMatch[1] || '';
    const trBody = trMatch[2] || '';
    if (trBody.includes('<th')) continue;

    const tdsRaw = [...trBody.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tdsRaw.length < 3) continue;

    const nameCell = nameIdx >= 0 ? tdsRaw[nameIdx] ?? '' : tdsRaw[1] ?? '';
    const hrefMatch = nameCell.match(/href=["']([^"']*\/company\/([^/'"]+)[^"']*)["']/i);
    if (!hrefMatch) continue;

    const relHref = hrefMatch[1];
    const slug = hrefMatch[2].trim().toUpperCase();
    const symbol =
      /^\d{6}$/.test(slug) && options?.bseCodeToNse?.has(slug)
        ? (options.bseCodeToNse.get(slug) as string)
        : slug;

    if (!symbol || /^\d{6}$/.test(symbol)) {
      // Unmapped numeric BSE code without NSE ticker
      continue;
    }

    const companyIdMatch = trAttrs.match(/data-row-company-id=["'](\d+)["']/i);
    const companyName = stripTagsAndEntities(nameCell);
    const cellText = (idx: number): string | undefined =>
      idx >= 0 && idx < tdsRaw.length ? stripTagsAndEntities(tdsRaw[idx]) : undefined;

    rows.push({
      symbol,
      screenerCompanyId: companyIdMatch?.[1] || '',
      companyName: companyName || symbol,
      screenerUrl: relHref.startsWith('http') ? relHref : `https://www.screener.in${relHref}`,
      currentPrice: parseCellNumber(cellText(cmpIdx)),
      trailingPE: parseCellNumber(cellText(peIdx)),
      marketCapCr: parseCellNumber(cellText(mcapIdx)),
      dividendYieldPct: parseCellNumber(cellText(divIdx)),
      netProfitQtrCr: parseCellNumber(cellText(npQtrIdx)),
      profitGrowthPct: parseCellNumber(cellText(qtrProfVarIdx)),
      salesQtrCr: parseCellNumber(cellText(salesQtrIdx)),
      revenueGrowthPct: parseCellNumber(cellText(qtrSalesVarIdx)),
      rocePct: parseCellNumber(cellText(roceIdx)),
      roePct: parseCellNumber(cellText(roeIdx)),
      debtToEquity: parseCellNumber(cellText(deIdx)),
      promoterHoldingPct: parseCellNumber(cellText(promIdx)),
      promoterPledgePct: parseCellNumber(cellText(pledgeIdx)),
      fetchedAtUtc,
    });
  }

  const pageNumbers = [...html.matchAll(/[?&]page=(\d+)/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n > 0);
  const totalPagesDetected = pageNumbers.length > 0 ? Math.max(...pageNumbers) : rows.length > 0 ? 1 : 0;
  const hasNextPage =
    /rel=["']next["']|aria-label=["']Next["']|>Next\s*(?:&gt;|›|»)?<\/a>/i.test(html) ||
    rows.length >= 25;

  return { rows, hasNextPage, totalPagesDetected };
}

function appendPageParam(baseUrl: string, page: number): string {
  if (page <= 1) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}page=${page}`;
}

export async function fetchScreenerBulkScreenSeed(options?: {
  screenUrls?: string[];
  maxPages?: number;
  targetSymbols?: Set<string>;
  fetchImpl?: typeof fetch;
  rootDir?: string;
  persistToCache?: boolean;
}): Promise<{
  pagesFetched: number;
  totalRowsParsed: number;
  matchedTargetCount: number;
  cacheEnrichedCount: number;
  screenUrlsUsed: string[];
  rowsBySymbol: Record<string, ScreenerBulkScreenRow>;
  warnings: string[];
}> {
  const rootDir = options?.rootDir ?? process.cwd();
  const screenUrls =
    options?.screenUrls && options.screenUrls.length > 0
      ? options.screenUrls
      : DEFAULT_SCREENER_BULK_SCREEN_URLS;
  const maxPages = Math.max(1, Math.min(40, options?.maxPages ?? 20));
  const targetSymbols = options?.targetSymbols;
  const persistToCache = options?.persistToCache ?? true;

  const bseMap = loadBseScripMap();
  const bseCodeToNse = new Map<string, string>();
  for (const [nseSym, bseCode] of Object.entries(bseMap)) {
    if (bseCode && !bseCodeToNse.has(bseCode)) {
      bseCodeToNse.set(bseCode, nseSym);
    }
  }

  const warnings: string[] = [];
  const rowsBySymbol: Record<string, ScreenerBulkScreenRow> = {};
  const screenUrlsUsed: string[] = [];
  let pagesFetched = 0;

  for (const baseUrl of screenUrls) {
    let seenBeforeOnUrl = 0;
    let urlSuccessPages = 0;

    for (let page = 1; page <= maxPages; page++) {
      const url = appendPageParam(baseUrl, page);
      let res: Response | null = null;
      try {
        const headers = {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml',
          Referer: 'https://www.screener.in/',
        };
        res = options?.fetchImpl
          ? await options.fetchImpl(url, { headers, signal: AbortSignal.timeout(10000) })
          : await rateLimitedScreenerFetch(url, headers, 10000, 1);
      } catch (err) {
        warnings.push(`Bulk screen fetch failed (${url}): ${(err as Error).message}`);
        break;
      }

      if (!res || !res.ok) {
        if (page === 1) {
          warnings.push(`Screen endpoint unavailable (${url} -> HTTP ${res?.status ?? 'ERR'})`);
        }
        break;
      }

      const finalUrl = (res.url || url).toLowerCase();
      if (finalUrl.includes('/login') || finalUrl.includes('/register')) {
        warnings.push(`Screener login redirect on ${url}`);
        break;
      }

      const html = await res.text();
      if (html.includes('/accounts/login') && !html.includes('data-row-company-id')) {
        warnings.push(`Screener login wall encountered on ${url}`);
        break;
      }

      const parsed = parseScreenerScreenHtml(html, { bseCodeToNse });
      if (parsed.rows.length === 0) break;

      pagesFetched += 1;
      urlSuccessPages += 1;
      if (!screenUrlsUsed.includes(baseUrl)) screenUrlsUsed.push(baseUrl);

      let newRowsThisPage = 0;
      for (const row of parsed.rows) {
        if (!rowsBySymbol[row.symbol]) {
          newRowsThisPage += 1;
        }
        rowsBySymbol[row.symbol] = row;
      }

      if (newRowsThisPage === 0) {
        seenBeforeOnUrl += 1;
        if (seenBeforeOnUrl >= 1) break;
      }
      if (!parsed.hasNextPage) break;
    }

    if (urlSuccessPages > 0 && Object.keys(rowsBySymbol).length >= 500) {
      break;
    }
  }

  const nowIso = new Date().toISOString();
  const todayIso = toIstDateIso();
  const allRows = Object.values(rowsBySymbol);
  const matchedRows = targetSymbols
    ? allRows.filter((r) => targetSymbols.has(r.symbol))
    : allRows;

  let cacheEnrichedCount = 0;
  if (persistToCache && allRows.length > 0) {
    const prevSeed = loadScreenerBulkSeed(rootDir);
    await saveScreenerBulkSeed(
      {
        updatedAtUtc: nowIso,
        screenUrls: screenUrlsUsed,
        pagesFetched,
        bySymbol: {
          ...prevSeed.bySymbol,
          ...rowsBySymbol,
        },
      },
      rootDir
    );

    // Enrich indian_fundamentals_cache.json ONLY where deep Screener/XBRL record is missing or lacks values
    const existingCache = loadIndianFundamentalsCache(rootDir);
    const cacheTargetRows = targetSymbols ? matchedRows : allRows;
    for (const row of cacheTargetRows) {
      const existing = existingCache[row.symbol];
      const hasDeepRecord = Boolean(
        existing &&
          (existing.quarterlyHistory?.length || existing.annualYears?.length) &&
          (existing.roePct !== null || existing.rocePct !== null)
      );
      if (hasDeepRecord) continue;

      const scrUrl = row.screenerUrl;
      const scrLabel = 'Screener.in (Secondary)';
      const makeEv = (
        key: SevenMetricKey,
        val: number | null,
        units: string,
        calc: string
      ): FundamentalMetricEvidence | undefined =>
        val === null
          ? undefined
          : {
              period: '',
              periodType: key === 'debtToEquity' ? 'POINT_IN_TIME' : 'QUARTERLY',
              source: scrLabel,
              sourceUrl: scrUrl,
              units,
              basis: 'UNKNOWN',
              calculationBasis: `Screener.in Bulk Screen Seed (${calc})`,
            };

      const mcapInr =
        row.marketCapCr !== null && row.marketCapCr > 0
          ? Math.round(row.marketCapCr * CRORE_IN_INR)
          : null;

      const evidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
        ...(existing?.metricEvidence ?? {}),
      };
      if (row.revenueGrowthPct !== null && !evidence.revenueGrowthPct) {
        evidence.revenueGrowthPct = makeEv('revenueGrowthPct', row.revenueGrowthPct, '%', 'Qtr Sales Var %');
      }
      if (row.profitGrowthPct !== null && !evidence.profitGrowthPct) {
        evidence.profitGrowthPct = makeEv('profitGrowthPct', row.profitGrowthPct, '%', 'Qtr Profit Var %');
      }
      if (row.roePct !== null && !evidence.roePct) {
        evidence.roePct = makeEv('roePct', row.roePct, '%', 'ROE %');
      }
      if (row.rocePct !== null && !evidence.rocePct) {
        evidence.rocePct = makeEv('rocePct', row.rocePct, '%', 'ROCE %');
      }
      if (row.debtToEquity !== null && row.debtToEquity >= 0 && !evidence.debtToEquity) {
        evidence.debtToEquity = makeEv('debtToEquity', row.debtToEquity, 'Ratio', 'Debt/Equity');
      }

      const payload: IndianFundamentalsPayload = {
        symbol: row.symbol,
        asOfDate: todayIso,
        source: scrLabel,
        sourceUrl: scrUrl,
        sources: Array.from(new Set([...(existing?.sources ?? []).filter((s) => !isYahooFundamentalSourceLabel(s)), scrLabel])),
        reportingBasis: existing?.reportingBasis || 'UNKNOWN',
        financialPeriodEnd: existing?.financialPeriodEnd || '',
        companyName: existing?.companyName || row.companyName,
        providerSector: existing?.providerSector || '',
        bseScripCode: existing?.bseScripCode || '',
        marketCapInr: existing?.marketCapInr ?? mcapInr,
        freeFloatMcapInr: existing?.freeFloatMcapInr ?? null,
        enterpriseValueInr: existing?.enterpriseValueInr ?? null,
        currentPrice: row.currentPrice ?? existing?.currentPrice ?? null,
        trailingPE: existing?.trailingPE ?? row.trailingPE,
        bookValuePerShare: existing?.bookValuePerShare ?? null,
        priceToBook: existing?.priceToBook ?? null,
        dividendYieldPct: existing?.dividendYieldPct ?? row.dividendYieldPct,
        roePct: existing?.roePct ?? row.roePct,
        rocePct: existing?.rocePct ?? row.rocePct,
        revenueGrowthPct: existing?.revenueGrowthPct ?? row.revenueGrowthPct,
        profitGrowthPct: existing?.profitGrowthPct ?? row.profitGrowthPct,
        debtToEquity:
          existing?.debtToEquity ??
          (row.debtToEquity !== null && row.debtToEquity >= 0 ? row.debtToEquity : null),
        interestCoverage: existing?.interestCoverage ?? null,
        operatingCashFlowInr: existing?.operatingCashFlowInr ?? null,
        freeCashFlowInr: existing?.freeCashFlowInr ?? null,
        sharesOutstanding: existing?.sharesOutstanding ?? null,
        evToEbitda: existing?.evToEbitda ?? null,
        epsCurr: existing?.epsCurr ?? null,
        epsPrev: existing?.epsPrev ?? null,
        epsCurrPeriod: existing?.epsCurrPeriod || '',
        epsPrevPeriod: existing?.epsPrevPeriod || '',
        epsTtmCurr: existing?.epsTtmCurr ?? null,
        epsTtmPrev: existing?.epsTtmPrev ?? null,
        promoterHoldingPct: existing?.promoterHoldingPct ?? row.promoterHoldingPct,
        fiiHoldingPct: existing?.fiiHoldingPct ?? null,
        diiHoldingPct: existing?.diiHoldingPct ?? null,
        mfHoldingPct: existing?.mfHoldingPct ?? null,
        promoterPledgePct: existing?.promoterPledgePct ?? row.promoterPledgePct,
        publicHoldingPct: existing?.publicHoldingPct ?? null,
        shareholdingQuarters: existing?.shareholdingQuarters ?? [],
        annualYears: existing?.annualYears ?? [],
        metricEvidence: evidence,
        fetchedAtUtc: nowIso,
      };

      await saveIndianFundamentalsEntry(payload, rootDir);
      cacheEnrichedCount += 1;
    }

    await updateVaultSyncMeta(
      {
        lastBulkSeedAtUtc: nowIso,
        lastSeededCount: allRows.length,
      },
      rootDir
    );
  }

  return {
    pagesFetched,
    totalRowsParsed: allRows.length,
    matchedTargetCount: matchedRows.length,
    cacheEnrichedCount,
    screenUrlsUsed,
    rowsBySymbol,
    warnings,
  };
}

// ============================================================================
// Source C: Bulk Official NSE + BSE Result Calendar Sync (`nse-bse-api`)
// ============================================================================

const MONTH_MAP: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

export function parseOfficialCalendarDateIso(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';

  const ymd = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;

  // "24-Jan-2026" or "24 Jan 2026"
  const dmyAlpha = str.match(/^(\d{1,2})[\s-/]+([A-Za-z]{3})[\s-/]+(\d{4})/);
  if (dmyAlpha) {
    const mm = MONTH_MAP[dmyAlpha[2].toUpperCase()];
    if (mm) return `${dmyAlpha[3]}-${mm}-${dmyAlpha[1].padStart(2, '0')}`;
  }

  // "24/01/2026" or "24-01-2026"
  const dmyNum = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmyNum) {
    return `${dmyNum[3]}-${dmyNum[2].padStart(2, '0')}-${dmyNum[1].padStart(2, '0')}`;
  }

  // "24 Jan 26" or "Jan-26" skipped unless exact day present
  const dmyShortYear = str.match(/^(\d{1,2})[\s-/]+([A-Za-z]{3})[\s-/]+(\d{2})$/);
  if (dmyShortYear) {
    const mm = MONTH_MAP[dmyShortYear[2].toUpperCase()];
    if (mm) return `20${dmyShortYear[3]}-${mm}-${dmyShortYear[1].padStart(2, '0')}`;
  }

  return '';
}

function isResultBoardPurpose(purposeRaw: unknown): boolean {
  const txt = String(purposeRaw ?? '').toLowerCase();
  if (!txt) return true; // BSE resultCalendar entries are inherently financial result dates
  return /\b(financial\s+result|unaudited|audited|quarterly\s+result|half\s+yearly|annual\s+result|results)\b/i.test(
    txt
  );
}

function normalizeCompanyNameKey(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT)\b/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

export interface OfficialCalendarClientDeps {
  nseBoardMeetings?: (params: { index?: string; from_date: Date; to_date: Date }) => Promise<unknown[]>;
  bseResultCalendar?: (params: { fromDate: Date; toDate: Date }) => Promise<unknown[]>;
}

/**
 * Pulls verified upcoming Financial Result Board Meeting dates across NSE & BSE in 1-2 bulk requests
 * via `nse-bse-api`, upgrading `live_fundamental_overrides.json` + `catalyst_events_cache.json` to `OFFICIAL`
 * so stocks are no longer dependent solely on Yahoo Finance `ESTIMATED` calendar dates.
 */
export async function syncOfficialResultCalendarBatch(options?: {
  refIso?: string;
  lookaheadDays?: number;
  rootDir?: string;
  clients?: OfficialCalendarClientDeps;
  persist?: boolean;
}): Promise<OfficialResultCalendarSyncResult> {
  const rootDir = options?.rootDir ?? process.cwd();
  const refIso = options?.refIso || toIstDateIso();
  const lookaheadDays = Math.max(7, Math.min(120, options?.lookaheadDays ?? 60));
  const syncedAtUtc = new Date().toISOString();
  const warnings: string[] = [];

  const fromDate = new Date(`${refIso}T00:00:00Z`);
  const toDate = new Date(fromDate.getTime() + lookaheadDays * 86_400_000);

  const bseDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
  fs.mkdirSync(bseDir, { recursive: true });

  let nseBoardRows: unknown[] = [];
  let bseCalendarRows: unknown[] = [];

  try {
    if (options?.clients?.nseBoardMeetings) {
      nseBoardRows = await options.clients.nseBoardMeetings({
        index: 'equities',
        from_date: fromDate,
        to_date: toDate,
      });
    } else {
      const nse = new NSEClient(bseDir, { server: true, timeout: 12_000 });
      try {
        const res = await nse.boardMeetings({
          index: 'equities',
          from_date: fromDate,
          to_date: toDate,
        });
        nseBoardRows = Array.isArray(res) ? res : [];
      } finally {
        nse.exit();
      }
    }
  } catch (err) {
    warnings.push(`NSE Board Meetings sync error: ${(err as Error).message}`);
  }

  try {
    if (options?.clients?.bseResultCalendar) {
      bseCalendarRows = await options.clients.bseResultCalendar({ fromDate, toDate });
    } else {
      const bse = new BSE({ downloadFolder: bseDir, timeout: 12_000 });
      try {
        const res = await bse.resultCalendar({ fromDate, toDate });
        bseCalendarRows = Array.isArray(res) ? res : [];
      } finally {
        bse.close();
      }
    }
  } catch (err) {
    warnings.push(`BSE Result Calendar sync error: ${(err as Error).message}`);
  }

  const secMaster = loadNseSecurityMasterMap(rootDir);
  const bseMap = loadBseScripMap();
  const bseCodeToNse = new Map<string, string>();
  const companyToNse = new Map<string, string>();

  for (const [sym, code] of Object.entries(bseMap)) {
    if (code && !bseCodeToNse.has(code)) {
      bseCodeToNse.set(code, sym.trim().toUpperCase());
    }
  }
  for (const [sym, entry] of secMaster.entries()) {
    if (entry.companyName) {
      const norm = normalizeCompanyNameKey(entry.companyName);
      if (norm && !companyToNse.has(norm)) {
        companyToNse.set(norm, sym);
      }
    }
  }

  const officialBySymbol = new Map<
    string,
    { date: string; source: string; companyName?: string; bseScripCode?: string }
  >();

  // 1. NSE Board Meetings (highest priority — exact NSE symbol match)
  for (const raw of nseBoardRows) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const sym = String(rec.bm_symbol ?? rec.symbol ?? '').trim().toUpperCase();
    if (!sym || !isResultBoardPurpose(rec.bm_purpose ?? rec.purpose)) continue;

    const dt = parseOfficialCalendarDateIso(rec.bm_date ?? rec.meeting_date ?? rec.date);
    if (!dt || dt < refIso) continue;

    const existing = officialBySymbol.get(sym);
    if (!existing || dt < existing.date) {
      officialBySymbol.set(sym, {
        date: dt,
        source: 'NSE Board Meeting Calendar',
        companyName: String(rec.sm_name ?? rec.companyName ?? '').trim() || undefined,
      });
    }
  }

  // 2. BSE Result Calendar (mapped via bse_scrip_map.json or Security Master company name)
  for (const raw of bseCalendarRows) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const scripCode = String(rec.scripcode ?? rec.SCRIP_CD ?? rec.Scrip_Code ?? '').trim();
    const companyName = String(
      rec.companyname ?? rec.LONG_NAME ?? rec.Company_Name ?? ''
    ).trim();
    const dt = parseOfficialCalendarDateIso(
      rec.resultdate ?? rec.meeting_date ?? rec.MEETING_DATE ?? rec.Meeting_Date
    );
    if (!dt || dt < refIso) continue;

    const sym =
      (scripCode ? bseCodeToNse.get(scripCode) : undefined) ||
      (companyName ? companyToNse.get(normalizeCompanyNameKey(companyName)) : undefined);
    if (!sym) continue;

    const existing = officialBySymbol.get(sym);
    if (!existing) {
      officialBySymbol.set(sym, {
        date: dt,
        source: 'BSE Result Calendar',
        companyName: companyName || undefined,
        bseScripCode: scripCode || undefined,
      });
    }
  }

  let updatedOverridesCount = 0;
  let updatedCatalystCacheCount = 0;

  if (options?.persist !== false && officialBySymbol.size > 0) {
    const existingOverrides = loadLiveFundamentalOverrides(rootDir);
    const recordsToUpsert: LiveFundamentalRecord[] = [];

    for (const [sym, info] of officialBySymbol.entries()) {
      const prev = existingOverrides[sym];
      recordsToUpsert.push({
        symbol: sym,
        asOfDate: prev?.asOfDate || refIso,
        source: prev?.source || 'NSE/BSE Official Result Calendar',
        sourceUrl: prev?.sourceUrl || '',
        reportingBasis: prev?.reportingBasis,
        financialPeriodEnd: prev?.financialPeriodEnd || '',
        sources: prev?.sources || [],
        providerSector: prev?.providerSector || '',
        companyName: prev?.companyName || info.companyName,
        bseScripCode: prev?.bseScripCode || info.bseScripCode,
        nextEarningsDate: info.date,
        isEarningsDateEstimate: false,
        resultDateStatus: 'OFFICIAL',
        resultDateSource: info.source,
        resultDateUpdatedUtc: syncedAtUtc,
        revenueGrowthPct: prev?.revenueGrowthPct ?? null,
        profitGrowthPct: prev?.profitGrowthPct ?? null,
        roePct: prev?.roePct ?? null,
        rocePct: prev?.rocePct ?? null,
        debtToEquity: prev?.debtToEquity ?? null,
        interestCoverage: prev?.interestCoverage ?? null,
        operatingCashFlowInr: prev?.operatingCashFlowInr ?? null,
        freeCashFlowInr: prev?.freeCashFlowInr ?? null,
        trailingPE: prev?.trailingPE ?? null,
        priceToBook: prev?.priceToBook ?? null,
        marketCapInr: prev?.marketCapInr ?? null,
        enterpriseValueInr: prev?.enterpriseValueInr ?? null,
        dividendYieldPct: prev?.dividendYieldPct ?? null,
        promoterHoldingPct: prev?.promoterHoldingPct ?? null,
        epsPrev: prev?.epsPrev ?? null,
        epsCurr: prev?.epsCurr ?? null,
        epsPrevPeriod: prev?.epsPrevPeriod || '',
        epsCurrPeriod: prev?.epsCurrPeriod || '',
        epsTtmPrev: prev?.epsTtmPrev ?? null,
        epsTtmCurr: prev?.epsTtmCurr ?? null,
        fetchedAtUtc: prev?.fetchedAtUtc || syncedAtUtc,
      });
    }

    await upsertAndSaveFundamentalOverrides(recordsToUpsert, rootDir);
    updatedOverridesCount = recordsToUpsert.length;

    updatedCatalystCacheCount = await upsertCatalystOfficialDates(
      Array.from(officialBySymbol.entries()).map(([symbol, info]) => ({
        symbol,
        date: info.date,
        source: info.source,
        companyName: info.companyName,
        bseScripCode: info.bseScripCode,
      })),
      refIso,
      rootDir
    );

    await updateVaultSyncMeta(
      {
        lastCalendarSyncAtUtc: syncedAtUtc,
        lastOfficialDatesMatched: officialBySymbol.size,
      },
      rootDir
    );
  }

  const matchedSymbolsSample = Array.from(officialBySymbol.entries())
    .slice(0, 25)
    .map(([symbol, info]) => ({
      symbol,
      date: info.date,
      source: info.source,
    }));

  return {
    refDateIso: refIso,
    syncedAtUtc,
    nseBoardMeetingsFetched: nseBoardRows.length,
    bseCalendarFetched: bseCalendarRows.length,
    officialDatesMatched: officialBySymbol.size,
    updatedOverridesCount,
    updatedCatalystCacheCount,
    matchedSymbolsSample,
    warnings,
  };
}

// ============================================================================
// Yahoo-Only Override Quarantine & Vault Summary Builder
// ============================================================================

export function isYahooOnlyOverrideRecord(rec: LiveFundamentalRecord): boolean {
  const srcs = rec.sources || [];
  const hasIndianSource =
    srcs.some((s) => isScreenerSourceLabel(s) || isOfficialIndianSourceLabel(s) || s === 'TestFixture') ||
    Boolean(rec.bseFilingVerified) ||
    (!isYahooFundamentalSourceLabel(rec.source || '') &&
      ((rec.source || '').toLowerCase().includes('screener') ||
        (rec.source || '').toLowerCase().includes('nse xbrl') ||
        (rec.source || '').toLowerCase().includes('bse official filing') ||
        (rec.source || '').toLowerCase().includes('official result calendar')));

  if (hasIndianSource) return false;
  return (
    isYahooFundamentalSourceLabel(rec.source || '') ||
    srcs.some((s) => isYahooFundamentalSourceLabel(s))
  );
}

/**
 * Inspects (and optionally strips leaked numeric fundamental ratios from) Yahoo-only overrides
 * in `live_fundamental_overrides.json` so stale Yahoo metrics never pose as verified Indian filings.
 */
export async function auditAndQuarantineYahooOverrides(options?: {
  applyQuarantine?: boolean;
  rootDir?: string;
}): Promise<{
  totalOverrides: number;
  verifiedIndianCount: number;
  yahooOnlyCount: number;
  quarantinedUpdatedCount: number;
  officialDatesCount: number;
  estimatedDatesCount: number;
}> {
  const rootDir = options?.rootDir ?? process.cwd();
  const overridesPath = path.join(rootDir, 'data', 'research', 'live_fundamental_overrides.json');
  const overrides = loadLiveFundamentalOverrides(rootDir);

  let verifiedIndianCount = 0;
  let yahooOnlyCount = 0;
  let quarantinedUpdatedCount = 0;
  let officialDatesCount = 0;
  let estimatedDatesCount = 0;

  const updated: Record<string, LiveFundamentalRecord> = { ...overrides };

  for (const [sym, rec] of Object.entries(overrides)) {
    if (rec.resultDateStatus === 'OFFICIAL' && rec.nextEarningsDate) {
      officialDatesCount += 1;
    } else if (rec.nextEarningsDate) {
      estimatedDatesCount += 1;
    }

    if (isYahooOnlyOverrideRecord(rec)) {
      yahooOnlyCount += 1;
      if (options?.applyQuarantine) {
        const hadLeakedRatios =
          rec.roePct !== null ||
          rec.rocePct !== null ||
          rec.debtToEquity !== null ||
          rec.interestCoverage !== null ||
          rec.operatingCashFlowInr !== null ||
          rec.revenueGrowthPct !== null ||
          rec.profitGrowthPct !== null;

        if (hadLeakedRatios || !rec.source.includes('Quarantined')) {
          quarantinedUpdatedCount += 1;
          updated[sym] = {
            ...rec,
            source: 'Yahoo Finance (Price Only — Quarantined)',
            sourceUrl: '',
            sources: [],
            revenueGrowthPct: null,
            profitGrowthPct: null,
            roePct: null,
            rocePct: null,
            debtToEquity: null,
            interestCoverage: null,
            operatingCashFlowInr: null,
            freeCashFlowInr: null,
            trailingPE: null,
            priceToBook: null,
            enterpriseValueInr: null,
            dividendYieldPct: null,
            epsCurr: null,
            epsPrev: null,
            epsTtmCurr: null,
            epsTtmPrev: null,
            metricEvidence: undefined,
            isEarningsDateEstimate:
              rec.resultDateStatus === 'OFFICIAL' ? false : Boolean(rec.nextEarningsDate),
            resultDateStatus:
              rec.resultDateStatus === 'OFFICIAL'
                ? 'OFFICIAL'
                : rec.nextEarningsDate
                  ? 'ESTIMATED'
                  : 'UNAVAILABLE',
          };
        }
      }
    } else if (rec.sources?.some((s) => isScreenerSourceLabel(s) || isOfficialIndianSourceLabel(s))) {
      verifiedIndianCount += 1;
    }
  }

  if (options?.applyQuarantine && quarantinedUpdatedCount > 0) {
    await withFileLock(overridesPath, () => {
      atomicWriteJsonSync(overridesPath, updated, { pretty: true, preserveBackup: true });
    });
  }

  return {
    totalOverrides: Object.keys(overrides).length,
    verifiedIndianCount,
    yahooOnlyCount,
    quarantinedUpdatedCount,
    officialDatesCount,
    estimatedDatesCount,
  };
}

export function buildFundamentalVaultSummary(params: {
  screenerRows: ReadonlyArray<ScreenerRow>;
  fundamentalsBySymbol: Map<string, FundamentalProfile>;
  refDateIso: string;
  rootDir?: string;
  minAvgTurnoverCr?: number;
  minClosePrice?: number;
  sectorTypeFilter?: 'ALL' | StrongFundamentalSectorType;
  statusFilter?: 'ALL' | StrongFundamentalGateStatus;
  capFilter?: 'ALL' | MarketCapCategory;
  q?: string;
  limit?: number;
  offset?: number;
  securityMasterBySymbol?: Map<string, NseSecurityMasterRecord>;
}): FundamentalVaultSummary {
  const rootDir = params.rootDir ?? process.cwd();
  const minTurnoverCr = params.minAvgTurnoverCr ?? DEFAULT_LIQUID_MIN_TURNOVER_CR;
  const minClosePrice = params.minClosePrice ?? DEFAULT_LIQUID_MIN_CLOSE_PRICE;
  const liquidRows = selectLiquidSwingUniverse(params.screenerRows, {
    minAvgTurnoverCr: minTurnoverCr,
    minClosePrice,
    securityMasterBySymbol: params.securityMasterBySymbol,
  });

  const seedStore = loadScreenerBulkSeed(rootDir);
  const meta = loadVaultSyncMeta(rootDir);

  let seededCount = 0;
  let deepVerifiedCount = 0;
  let missingVerifiedCount = 0;
  let quarantinedYahooOnlyCount = 0;
  let strongPassCount = 0;
  let watchPartialCount = 0;
  let failWeakCount = 0;
  let unverifiedBlockedCount = 0;
  let financialCount = 0;
  let nonFinancialCount = 0;
  let officialResultDatesCount = 0;
  let estimatedResultDatesCount = 0;

  const entries: FundamentalVaultEntry[] = [];

  for (const row of liquidRows) {
    const fund = params.fundamentalsBySymbol.get(row.symbol);
    const seededRow = seedStore.bySymbol[row.symbol];
    if (seededRow) seededCount += 1;

    const gate = evaluateStrongFundamentalGate({
      ...(fund ?? {}),
      symbol: row.symbol,
      providerSector: fund?.providerSector || row.providerSector,
      companyName: fund?.companyName || row.companyName || seededRow?.companyName,
    });

    const hasDeep4Q = Boolean(fund?.quarterlyHistory && fund.quarterlyHistory.length >= 4);
    if (gate.hasValidSource && hasDeep4Q) deepVerifiedCount += 1;
    if (!gate.hasValidSource) missingVerifiedCount += 1;
    if (gate.hasQuarantinedYahooOnly) quarantinedYahooOnlyCount += 1;

    if (gate.sectorType === 'FINANCIAL') financialCount += 1;
    else nonFinancialCount += 1;

    if (gate.status === 'STRONG_PASS') strongPassCount += 1;
    else if (gate.status === 'WATCH_PARTIAL') watchPartialCount += 1;
    else if (gate.status === 'FAIL_WEAK') failWeakCount += 1;
    else unverifiedBlockedCount += 1;

    const nextDate =
      fund?.nextEarningsDate && fund.nextEarningsDate >= params.refDateIso
        ? fund.nextEarningsDate
        : row.nextEarningsDate && row.nextEarningsDate >= params.refDateIso
          ? row.nextEarningsDate
          : '';
    const dateStatus: ResultDateStatus = nextDate
      ? fund?.resultDateStatus === 'OFFICIAL'
        ? 'OFFICIAL'
        : 'ESTIMATED'
      : 'UNAVAILABLE';
    if (dateStatus === 'OFFICIAL') officialResultDatesCount += 1;
    else if (dateStatus === 'ESTIMATED') estimatedResultDatesCount += 1;

    const mcapInr =
      fund?.marketCapInr ??
      row.marketCapInr ??
      (seededRow?.marketCapCr ? Math.round(seededRow.marketCapCr * CRORE_IN_INR) : null);
    const capInfo = classifyMarketCap(mcapInr);

    entries.push({
      symbol: row.symbol,
      companyName: fund?.companyName || row.companyName || seededRow?.companyName || row.symbol,
      series: row.series,
      closePrice: row.closePrice,
      avgTurnover20DCr: row.avgTurnover20DCr,
      marketCapCr: capInfo.marketCapCr ?? row.marketCapCr,
      marketCapCategory:
        capInfo.marketCapCategory !== 'UNKNOWN' ? capInfo.marketCapCategory : row.marketCapCategory,
      providerSector: fund?.providerSector || row.providerSector || '',
      sectorType: gate.sectorType,
      strongStatus: gate.status,
      qualityScore: gate.qualityScore,
      roePct: fund ? getMetricOrSecondary(fund, 'roePct') : null,
      rocePct: fund ? getMetricOrSecondary(fund, 'rocePct') : null,
      debtToEquity: fund ? getMetricOrSecondary(fund, 'debtToEquity') : null,
      interestCoverage: fund ? getMetricOrSecondary(fund, 'interestCoverage') : null,
      operatingCashFlowInr: fund ? getMetricOrSecondary(fund, 'operatingCashFlowInr') : null,
      revenueGrowthPct: fund ? getMetricOrSecondary(fund, 'revenueGrowthPct') : null,
      profitGrowthPct: fund ? getMetricOrSecondary(fund, 'profitGrowthPct') : null,
      trailingPE: fund?.trailingPE ?? seededRow?.trailingPE ?? null,
      promoterHoldingPct: fund?.promoterHoldingPct ?? seededRow?.promoterHoldingPct ?? null,
      fiiHoldingPct: fund?.fiiHoldingPct ?? null,
      diiHoldingPct: fund?.diiHoldingPct ?? null,
      mfHoldingPct: fund?.mfHoldingPct ?? null,
      promoterPledgePct: fund?.promoterPledgePct ?? seededRow?.promoterPledgePct ?? null,
      nextEarningsDate: nextDate,
      resultDateStatus: dateStatus,
      resultDateSource: nextDate ? fund?.resultDateSource || 'Yahoo Finance Calendar' : '',
      fundamentalSources: row.fundamentalSources,
      hasDeep4Q,
      isQuarantinedYahoo: gate.hasQuarantinedYahooOnly,
      passedRules: gate.passedRules,
      failedRules: gate.failedRules,
      missingRules: gate.missingRules,
      exemptedRules: gate.exemptedRules,
      summary: gate.summary,
    });
  }

  let filtered = entries;
  if (params.sectorTypeFilter && params.sectorTypeFilter !== 'ALL') {
    filtered = filtered.filter((e) => e.sectorType === params.sectorTypeFilter);
  }
  if (params.statusFilter && params.statusFilter !== 'ALL') {
    filtered = filtered.filter((e) => e.strongStatus === params.statusFilter);
  }
  if (params.capFilter && params.capFilter !== 'ALL') {
    filtered = filtered.filter((e) => e.marketCapCategory === params.capFilter);
  }
  const q = (params.q || '').trim().toUpperCase();
  if (q) {
    filtered = filtered.filter(
      (e) =>
        e.symbol.includes(q) ||
        e.companyName.toUpperCase().includes(q) ||
        e.providerSector.toUpperCase().includes(q)
    );
  }

  const statusRank: Record<StrongFundamentalGateStatus, number> = {
    STRONG_PASS: 0,
    WATCH_PARTIAL: 1,
    FAIL_WEAK: 2,
    UNVERIFIED_BLOCKED: 3,
  };
  filtered.sort((a, b) => {
    const rDiff = statusRank[a.strongStatus] - statusRank[b.strongStatus];
    if (rDiff !== 0) return rDiff;
    const sDiff = b.qualityScore - a.qualityScore;
    if (sDiff !== 0) return sDiff;
    return (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
  });

  const offset = Math.max(0, params.offset ?? 0);
  const limit = Math.min(1000, Math.max(1, params.limit ?? 100));

  return {
    refDateIso: params.refDateIso,
    minAvgTurnoverCr: minTurnoverCr,
    liquidUniverseCount: liquidRows.length,
    seededCount,
    deepVerifiedCount,
    missingVerifiedCount,
    quarantinedYahooOnlyCount,
    strongPassCount,
    watchPartialCount,
    failWeakCount,
    unverifiedBlockedCount,
    financialCount,
    nonFinancialCount,
    officialResultDatesCount,
    estimatedResultDatesCount,
    lastBulkSeedAtUtc: meta.lastBulkSeedAtUtc,
    lastCalendarSyncAtUtc: meta.lastCalendarSyncAtUtc,
    rows: filtered.slice(offset, offset + limit),
    total: filtered.length,
  };
}
