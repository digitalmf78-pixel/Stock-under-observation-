/**
 * NSE Cash Equity Delivery Transaction Costs & Net Realized P&L Calculation Engine.
 *
 * Accurate, transparent transaction-cost calculation for NSE Cash Delivery paper trades.
 * All charge rules, rates, statutory references, and effective dates are documented below.
 */

export interface NseDeliveryChargesConfig {
  /**
   * Brokerage Model:
   * - 'ZERO_DELIVERY' (default): Standard discount delivery model (Zerodha, Groww, AngelOne)
   *   offering ₹0 brokerage on equity delivery investments.
   * - 'FLAT_PER_ORDER': Fixed rupee fee per executed leg (buy and sell, e.g. ₹20 buy + ₹20 sell).
   * - 'PERCENTAGE': Percentage of turnover (e.g. 0.1% or 0.25% min ₹20).
   */
  brokerageModel: 'ZERO_DELIVERY' | 'FLAT_PER_ORDER' | 'PERCENTAGE';

  /** Rupee brokerage per executed order leg when model is 'FLAT_PER_ORDER'. Default 0. */
  flatBrokeragePerOrderInr: number;

  /** Percentage brokerage rate (as decimal, e.g. 0.001 for 0.1%) when model is 'PERCENTAGE'. Default 0. */
  percentageBrokerageRate: number;

  /**
   * Securities Transaction Tax (STT):
   * Statutory Rate: 0.1% (0.001) on Buy turnover AND 0.1% (0.001) on Sell turnover for Cash Equity Delivery.
   * Statutory Authority: Finance (No. 2) Act 2004, Chapter VII, Section 98.
   * Effective status: Validated post-Budget 2024 (F&O STT increased; Cash Delivery unchanged at 0.10%).
   */
  sttBuyRate: number;
  sttSellRate: number;
  sttRounding: 'EXACT_PAISE' | 'NEAREST_RUPEE';

  /**
   * NSE Transaction Charges:
   * Effective Date: October 1, 2024 (NSE Circular NSE/INSP/63973 / Uniform Flat Rate Structure).
   * Rate: 0.00297% (0.0000297) of turnover (= ₹2.97 per ₹1,00,000 turnover).
   * Levied on: Both Buy and Sell turnover.
   */
  nseTxnRate: number;

  /**
   * SEBI Turnover Charges:
   * Rate: ₹10 per crore of turnover (= 0.0001% = 0.000001 of turnover).
   * Source: SEBI (Regulatory Fee on Stock Exchanges) Regulations.
   * Levied on: Both Buy and Sell turnover.
   */
  sebiTurnoverRate: number;

  /**
   * Stamp Duty (State Stamp Duty - Uniform Nationwide):
   * Rate: 0.015% (0.00015 = ₹1,500 per crore) on BUY side turnover only for Delivery equity.
   * Source: Indian Stamp Act 1899 read with Indian Stamp Rules 2019, effective July 1, 2020.
   * Sell side stamp duty: ₹0 (Exempt).
   */
  stampDutyBuyRate: number;

  /**
   * Goods & Services Tax (GST):
   * Rate: 18% (0.18) (CGST 9% + SGST 9% or IGST 18%).
   * Source: Central Goods and Services Tax Act, 2017.
   * CRITICAL TAX RULE: STT and Stamp Duty are statutory taxes, NOT services, and are exempt from GST.
   * GST is strictly applied ONLY to (Brokerage + NSE Transaction Charges + SEBI Charges).
   */
  gstRate: number;

  /**
   * DP (Depository Participant) Debit Charges:
   * Charged on sell transactions when shares are debited from Demat holding.
   * Standard discount broker rate: ~₹15.93 per company per day (CDSL ₹3.50 + broker DP fee + GST).
   * Optional in paper trading: Default ₹0, configurable if desired.
   */
  dpChargesInr: number;

  /**
   * Slippage assumption (percentage, default 0%):
   * Paper trading assumes execution at official quoted prices (LIVE_YAHOO or NSE_EOD Bhavcopy).
   */
  slippagePct: number;
}

export const DEFAULT_NSE_DELIVERY_CHARGES_CONFIG: NseDeliveryChargesConfig = {
  brokerageModel: 'ZERO_DELIVERY',
  flatBrokeragePerOrderInr: 0,
  percentageBrokerageRate: 0,
  sttBuyRate: 0.001, // 0.1% Buy
  sttSellRate: 0.001, // 0.1% Sell
  sttRounding: 'EXACT_PAISE',
  nseTxnRate: 0.0000297, // 0.00297% (NSE Oct 1, 2024 uniform tariff)
  sebiTurnoverRate: 0.000001, // ₹10 / crore (0.0001%)
  stampDutyBuyRate: 0.00015, // 0.015% on Buy only
  gstRate: 0.18, // 18% on (Brokerage + NSE + SEBI)
  dpChargesInr: 0, // Configurable optional DP exit fee
  slippagePct: 0, // 0% default slippage
};

export interface ChargeLegDetail {
  brokerage: number;
  stt: number;
  exchangeTxnCharges: number;
  sebiCharges: number;
  stampDuty: number;
  gst: number;
  dpCharges: number;
  total: number;
}

export interface PaperTradeChargesBreakdown {
  buyTurnover: number;
  sellTurnover: number;
  totalTurnover: number;
  brokerage: number;
  stt: number;
  exchangeTxnCharges: number;
  sebiCharges: number;
  stampDuty: number;
  gst: number;
  dpCharges: number;
  totalCharges: number;
  buySideCharges: number;
  sellSideCharges: number;
  buyLeg: ChargeLegDetail;
  sellLeg: ChargeLegDetail;
  brokerageModel: string;
  assumptionsDisclosed: string[];
}

export interface PaperTradeNetMetrics {
  grossPnlInr: number;
  grossPnlPct: number;
  totalChargesInr: number;
  charges: PaperTradeChargesBreakdown;
  netPnlInr: number;
  netPnlPct: number;
  grossRMultiple: number | null;
  netRMultiple: number | null;
  realizedPnlInr: number;
  realizedPnlPct: number;
  rMultiple: number | null;
}

function roundToPaise(val: number): number {
  return Number(val.toFixed(2));
}

function roundToHighPrecision(val: number): number {
  return Number(val.toFixed(4));
}

/**
 * Calculates itemized NSE Cash Equity Delivery transaction charges for both buy and sell legs.
 */
export function calculateNseDeliveryCharges(
  entryPrice: number,
  exitPrice: number,
  quantity: number,
  customConfig?: Partial<NseDeliveryChargesConfig>
): PaperTradeChargesBreakdown {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(exitPrice) ||
    exitPrice <= 0 ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isInteger(quantity)
  ) {
    throw new Error('Transaction charges require valid positive entry/exit prices and positive whole share quantity.');
  }

  const cfg: NseDeliveryChargesConfig = {
    ...DEFAULT_NSE_DELIVERY_CHARGES_CONFIG,
    ...(customConfig || {}),
  };

  const buyTurnover = roundToPaise(entryPrice * quantity);
  const sellTurnover = roundToPaise(exitPrice * quantity);
  const totalTurnover = roundToPaise(buyTurnover + sellTurnover);

  // 1. Brokerage
  let buyBrokerage = 0;
  let sellBrokerage = 0;
  if (cfg.brokerageModel === 'FLAT_PER_ORDER') {
    buyBrokerage = roundToPaise(cfg.flatBrokeragePerOrderInr);
    sellBrokerage = roundToPaise(cfg.flatBrokeragePerOrderInr);
  } else if (cfg.brokerageModel === 'PERCENTAGE') {
    buyBrokerage = roundToPaise(buyTurnover * cfg.percentageBrokerageRate);
    sellBrokerage = roundToPaise(sellTurnover * cfg.percentageBrokerageRate);
  }
  const totalBrokerage = roundToPaise(buyBrokerage + sellBrokerage);

  // 2. Securities Transaction Tax (STT) - 0.1% Buy & 0.1% Sell
  let buyStt = buyTurnover * cfg.sttBuyRate;
  let sellStt = sellTurnover * cfg.sttSellRate;
  if (cfg.sttRounding === 'NEAREST_RUPEE') {
    buyStt = Math.round(buyStt);
    sellStt = Math.round(sellStt);
  } else {
    buyStt = roundToPaise(buyStt);
    sellStt = roundToPaise(sellStt);
  }
  const totalStt = roundToPaise(buyStt + sellStt);

  // 3. NSE Exchange Transaction Charges (0.00297% uniform Oct 2024)
  const buyNseTxn = roundToPaise(buyTurnover * cfg.nseTxnRate);
  const sellNseTxn = roundToPaise(sellTurnover * cfg.nseTxnRate);
  const totalNseTxn = roundToPaise(buyNseTxn + sellNseTxn);

  // 4. SEBI Turnover Charges (₹10 / Crore = 0.0001%)
  const buySebi = roundToHighPrecision(buyTurnover * cfg.sebiTurnoverRate);
  const sellSebi = roundToHighPrecision(sellTurnover * cfg.sebiTurnoverRate);
  const totalSebi = roundToPaise(buySebi + sellSebi);

  // 5. Stamp Duty (0.015% on BUY side only)
  const buyStampDuty = roundToPaise(buyTurnover * cfg.stampDutyBuyRate);
  const sellStampDuty = 0; // ₹0 on Sell leg as per Indian Stamp Rules
  const totalStampDuty = buyStampDuty;

  // 6. GST (18% on Brokerage + NSE Charges + SEBI Charges)
  // STT and Stamp Duty are statutory taxes, NOT services, and are strictly exempt from GST.
  const buyGstBase = buyBrokerage + buyNseTxn + buySebi;
  const sellGstBase = sellBrokerage + sellNseTxn + sellSebi;
  const buyGst = roundToPaise(buyGstBase * cfg.gstRate);
  const sellGst = roundToPaise(sellGstBase * cfg.gstRate);
  const totalGst = roundToPaise(buyGst + sellGst);

  // 7. DP Charges (Sell leg only, if configured)
  const buyDpCharges = 0;
  const sellDpCharges = roundToPaise(cfg.dpChargesInr);
  const totalDpCharges = sellDpCharges;

  // Leg totals
  const buySideCharges = roundToPaise(
    buyBrokerage + buyStt + buyNseTxn + buySebi + buyStampDuty + buyGst + buyDpCharges
  );
  const sellSideCharges = roundToPaise(
    sellBrokerage + sellStt + sellNseTxn + sellSebi + sellStampDuty + sellGst + sellDpCharges
  );
  const totalCharges = roundToPaise(buySideCharges + sellSideCharges);

  const assumptionsDisclosed: string[] = [
    `Brokerage: ${cfg.brokerageModel === 'ZERO_DELIVERY' ? '₹0 (Discount broker delivery standard, e.g. Zerodha/Groww)' : cfg.brokerageModel === 'FLAT_PER_ORDER' ? `₹${cfg.flatBrokeragePerOrderInr}/order leg` : `${(cfg.percentageBrokerageRate * 100).toFixed(2)}% turnover`}`,
    'STT: 0.1% on Buy & 0.1% on Sell (Finance Act 2004 Cash Delivery rate)',
    'NSE Transaction Charge: 0.00297% (NSE Oct 1, 2024 uniform tariff)',
    'SEBI Charges: ₹10 per crore (0.0001%)',
    'Stamp Duty: 0.015% on Buy only (Indian Stamp Act, July 2020)',
    'GST: 18% on (Brokerage + NSE + SEBI). STT and Stamp Duty are statutory taxes exempt from GST',
  ];

  if (cfg.dpChargesInr > 0) {
    assumptionsDisclosed.push(`DP Debit Charge: ₹${cfg.dpChargesInr.toFixed(2)} on exit`);
  }

  return {
    buyTurnover,
    sellTurnover,
    totalTurnover,
    brokerage: totalBrokerage,
    stt: totalStt,
    exchangeTxnCharges: totalNseTxn,
    sebiCharges: totalSebi,
    stampDuty: totalStampDuty,
    gst: totalGst,
    dpCharges: totalDpCharges,
    totalCharges,
    buySideCharges,
    sellSideCharges,
    buyLeg: {
      brokerage: buyBrokerage,
      stt: buyStt,
      exchangeTxnCharges: buyNseTxn,
      sebiCharges: roundToPaise(buySebi),
      stampDuty: buyStampDuty,
      gst: buyGst,
      dpCharges: buyDpCharges,
      total: buySideCharges,
    },
    sellLeg: {
      brokerage: sellBrokerage,
      stt: sellStt,
      exchangeTxnCharges: sellNseTxn,
      sebiCharges: roundToPaise(sellSebi),
      stampDuty: sellStampDuty,
      gst: sellGst,
      dpCharges: sellDpCharges,
      total: sellSideCharges,
    },
    brokerageModel: cfg.brokerageModel,
    assumptionsDisclosed,
  };
}

/**
 * Calculates complete gross and net realized metrics for a closed paper trade.
 *
 * Net P&L = Gross P&L - Total applicable charges.
 * Net ROI % = (Net P&L / Buy Capital) * 100.
 */
export function calculatePaperTradeNetMetrics(
  entryPrice: number,
  quantity: number,
  exitPrice: number,
  stopLoss: number | null,
  customConfig?: Partial<NseDeliveryChargesConfig>
): PaperTradeNetMetrics {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isInteger(quantity) ||
    !Number.isFinite(exitPrice) ||
    exitPrice <= 0
  ) {
    throw new Error('Paper trade metrics require valid positive prices and whole-share quantity.');
  }

  const buyCapital = roundToPaise(entryPrice * quantity);
  const grossPnlInr = roundToPaise((exitPrice - entryPrice) * quantity);
  const grossPnlPct = roundToPaise(((exitPrice - entryPrice) / entryPrice) * 100);

  const charges = calculateNseDeliveryCharges(entryPrice, exitPrice, quantity, customConfig);
  const totalChargesInr = charges.totalCharges;

  const netPnlInr = roundToPaise(grossPnlInr - totalChargesInr);
  const netPnlPct = roundToPaise((netPnlInr / buyCapital) * 100);

  const riskPerShare =
    stopLoss !== null && Number.isFinite(stopLoss) && stopLoss > 0 && entryPrice > stopLoss
      ? entryPrice - stopLoss
      : null;
  const totalRiskInr = riskPerShare !== null && riskPerShare > 0 ? riskPerShare * quantity : null;

  const grossRMultiple =
    riskPerShare !== null && riskPerShare > 0
      ? roundToPaise((exitPrice - entryPrice) / riskPerShare)
      : null;

  const netRMultiple =
    totalRiskInr !== null && totalRiskInr > 0
      ? roundToPaise(netPnlInr / totalRiskInr)
      : null;

  return {
    grossPnlInr,
    grossPnlPct,
    totalChargesInr,
    charges,
    netPnlInr,
    netPnlPct,
    grossRMultiple,
    netRMultiple,
    // Realized metrics: net P&L is primary to prevent treating gross as net
    realizedPnlInr: netPnlInr,
    realizedPnlPct: netPnlPct,
    rMultiple: netRMultiple,
  };
}
