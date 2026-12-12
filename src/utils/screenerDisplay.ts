import type {
  DeliveryCategory,
  FundamentalCoverage,
  FundamentalFreshness,
  QualitySetupTier,
  ScreenerFilterPatch,
  ScreenerRow,
  SwingTier,
  TurnaroundTopStatus,
  UTurnStatus,
} from '../types/trading.ts';

/** Current Delivery A/B eligibility. */
export function isCurrentDeliveryABCategory(category: DeliveryCategory | string | null | undefined): boolean {
  return category === 'A_AND_B' || category === 'A_ONLY' || category === 'B_ONLY';
}

/** Returns N/A when liquidity evidence is not ready, even if a partial numeric average exists. */
export function resolveLiquidityGatePass(
  row: Pick<ScreenerRow, 'avgTurnover20DCr' | 'liquidityPass' | 'liquidityTier'>
): boolean | null {
  if (
    row.liquidityTier === 'WAIT_FOR_DATA' ||
    row.avgTurnover20DCr === null ||
    !Number.isFinite(row.avgTurnover20DCr)
  ) {
    return null;
  }
  return row.liquidityPass === true && row.avgTurnover20DCr >= 1.5;
}

export interface HumanLabelInfo {
  label: string;
  shortLabel: string;
  description: string;
  tone: 'emerald' | 'blue' | 'amber' | 'rose' | 'teal' | 'slate';
}

export function deliveryWindowText(row: Partial<Pick<ScreenerRow, 'deliveryCategory' | 'valid30dSessions' | 'dailyGt60Count' | 'avgDeliv30D'>>): string {
  const mean = row.avgDeliv30D;
  const coverage = row.valid30dSessions;
  const days = row.dailyGt60Count;
  if (coverage == null || days == null) return 'WAIT_FOR_DATA';
  const display = row.deliveryCategory !== 'WAIT_FOR_DATA' && coverage >= 5 && mean != null && Number.isFinite(mean)
    ? (mean < 60 && mean.toFixed(2) === '60.00' ? '<60%' : mean.toFixed(2) + '%') : '—';
  return `A ${display} (${coverage}/30 valid) · B ${days}/30`;
}

export function formatDeliveryCategoryLabel(
  category: DeliveryCategory | string | null | undefined
): HumanLabelInfo {
  switch (category) {
    case 'A_AND_B':
      return {
        label: 'High Deliv (A+B)',
        shortLabel: 'Deliv A+B',
        description: 'Mean ≥60% and at least five days ≥60% in the last 30 sessions',
        tone: 'emerald',
      };
    case 'A_ONLY':
      return {
        label: 'Delivery A only',
        shortLabel: 'Deliv A',
        description: 'Mean delivery ≥60% across at least five valid EQ reports in the last 30 sessions',
        tone: 'blue',
      };
    case 'B_ONLY':
      return {
        label: 'Delivery B only',
        shortLabel: 'Deliv B',
        description: 'At least five days ≥60% in 30 sessions, mean below 60%',
        tone: 'slate',
      };
    case 'NONE':
      return {
        label: 'Normal Delivery',
        shortLabel: 'Normal Deliv',
        description: 'Below institutional A/B delivery threshold',
        tone: 'slate',
      };
    case 'WAIT_FOR_DATA':
      return {
        label: 'Delivery Pending',
        shortLabel: 'Pending',
        description: 'Waiting for current EQ evidence and at least five valid reports in 30 sessions',
        tone: 'amber',
      };
    default:
      return {
        label: 'Unavailable',
        shortLabel: '—',
        description: 'Delivery classification unavailable',
        tone: 'slate',
      };
  }
}

export function formatSwingTierLabel(
  tier: SwingTier | string | null | undefined
): HumanLabelInfo {
  switch (tier) {
    case 'TIER_1_READY':
      return {
        label: 'Tier 1 · Breakout Ready',
        shortLabel: 'T1 Ready',
        description:
          'Liquid + Delivery A/B + Above EMA44 + DelivQty >=1.2x + RVOL >1.5x + Green + RSI 45–78',
        tone: 'emerald',
      };
    case 'TIER_2_ACCUMULATION':
      return {
        label: 'Tier 2 · Accumulation',
        shortLabel: 'T2 Accum',
        description:
          'Liquid + Delivery A/B + Above EMA44 + DelivQty >=1.2x (T1 trigger pending: RVOL >1.5x, positive EOD close, and RSI 45–78 are not all satisfied)',
        tone: 'blue',
      };
    case 'TIER_3_RVOL_WATCH':
      return {
        label: 'Tier 3 · Volume Watch',
        shortLabel: 'T3 Vol Watch',
        description: 'Liquid + RVOL >1.5x + Green close (Delivery A/B, EMA44, or delivery-quantity expansion still building)',
        tone: 'amber',
      };
    default:
      return {
        label: 'Watchlist',
        shortLabel: '—',
        description: 'Does not meet Tier 1, Tier 2, or Tier 3 swing criteria',
        tone: 'slate',
      };
  }
}

export function formatQualityTierLabel(
  tier: QualitySetupTier | string | null | undefined,
  isOverextended?: boolean
): HumanLabelInfo {
  if (isOverextended || tier === 'OVEREXTENDED_CHASE') {
    return {
      label: 'Extended · Do Not Chase',
      shortLabel: 'Do Not Chase',
      description: 'Price has already run far above EMA21; wait for pullback instead of chasing',
      tone: 'rose',
    };
  }
  switch (tier) {
    case 'CONFIRMED_BREAKOUT':
      return {
        label: 'Confirmed Breakout',
        shortLabel: 'Breakout',
        description: 'Controlled breakout with volume and delivery support',
        tone: 'emerald',
      };
    case 'EARLY_ACCUMULATION':
      return {
        label: 'Early Accumulation',
        shortLabel: 'Early Accum',
        description: 'Quiet institutional accumulation near base before sharp expansion',
        tone: 'blue',
      };
    case 'PULLBACK_SUPPORT':
      return {
        label: 'Pullback Support',
        shortLabel: 'Pullback',
        description: 'Orderly pullback resting near EMA21 support',
        tone: 'teal',
      };
    default:
      return {
        label: 'Unconfirmed',
        shortLabel: 'Unconfirmed',
        description: 'Setup still forming',
        tone: 'slate',
      };
  }
}

export function formatUTurnStatusLabel(
  status: UTurnStatus | string | null | undefined
): HumanLabelInfo {
  switch (status) {
    case 'CONFIRMED_SUPPORT':
      return {
        label: 'Confirmed Support',
        shortLabel: 'Confirmed',
        description: 'Bullish reversal confirmed with follow-through above support',
        tone: 'emerald',
      };
    case 'ACTIVE_TRIGGER':
      return {
        label: 'Active Trigger',
        shortLabel: 'Trigger',
        description: 'Bullish reversal candle inside U-Turn support zone',
        tone: 'blue',
      };
    case 'SUPPORT_HOLD':
    case 'SUPP_HOLD':
      return {
        label: 'Support Hold',
        shortLabel: 'Supp Hold',
        description: 'Holding inside or near U-Turn support zone without breakdown',
        tone: 'teal',
      };
    case 'IN_ZONE':
      return {
        label: 'In Support Zone',
        shortLabel: 'In Zone',
        description: 'Price within ±2% of calculated U-Turn support zone',
        tone: 'amber',
      };
    case 'BROKEN_DOWN':
      return {
        label: 'Support Broken',
        shortLabel: 'Broken',
        description: 'Closed below U-Turn invalidation stop-loss',
        tone: 'rose',
      };
    case 'INSUFFICIENT_DATA':
      return {
        label: 'Limited Data',
        shortLabel: 'Limited',
        description: 'Insufficient historical or EPS/PE data for U-Turn evaluation',
        tone: 'slate',
      };
    case 'ABOVE_ZONE':
      return {
        label: 'Above Zone',
        shortLabel: 'Above Zone',
        description: 'Trading above the U-Turn buy zone',
        tone: 'slate',
      };
    default:
      return {
        label: 'None',
        shortLabel: '—',
        description: 'No active U-Turn status',
        tone: 'slate',
      };
  }
}

export function formatTopTurnStatusLabel(
  status: TurnaroundTopStatus | string | null | undefined
): HumanLabelInfo {
  switch (status) {
    case 'CONFIRMED_TOP':
      return {
        label: 'Confirmed Top',
        shortLabel: 'Top Conf',
        description: 'EPS/PE peak exhaustion confirmed with weak delivery',
        tone: 'rose',
      };
    case 'ACTIVE_TOP_TRIGGER':
      return {
        label: 'Top Warning',
        shortLabel: 'Top Warn',
        description: 'Active exhaustion signal near valuation top zone',
        tone: 'amber',
      };
    case 'TOP_ZONE_WATCH':
      return {
        label: 'Near Top Zone',
        shortLabel: 'Top Zone',
        description: 'Approaching valuation top-turn zone; monitor profit booking',
        tone: 'amber',
      };
    case 'TOP_BREAKOUT':
      return {
        label: 'Top Breakout',
        shortLabel: 'Top Break',
        description: 'Broke cleanly above prior valuation top zone',
        tone: 'emerald',
      };
    case 'INSUFFICIENT_DATA':
      return {
        label: 'Limited Data',
        shortLabel: 'Limited',
        description: 'Insufficient EPS/PE history for top-turn check',
        tone: 'slate',
      };
    default:
      return {
        label: 'Below Top',
        shortLabel: 'Below Top',
        description: 'Trading below projected top-turn zone',
        tone: 'slate',
      };
  }
}

export function formatFundamentalCoverageLabel(
  coverage: FundamentalCoverage | string | null | undefined
): HumanLabelInfo {
  switch (coverage) {
    case 'COMPLETE':
      return {
        label: 'Complete Audit',
        shortLabel: 'Complete',
        description: 'All 7 fundamental audit checks populated',
        tone: 'emerald',
      };
    case 'PARTIAL_DATA':
      return {
        label: 'Partial Audit',
        shortLabel: 'Partial',
        description: 'Some fundamental fields available; remaining checks unverified',
        tone: 'amber',
      };
    case 'MISSING':
    default:
      return {
        label: 'Not Collected',
        shortLabel: 'Unavailable',
        description: 'No official fundamental filing data collected yet',
        tone: 'slate',
      };
  }
}

export function formatFundamentalFreshnessLabel(
  freshness: FundamentalFreshness | string | null | undefined
): HumanLabelInfo {
  switch (freshness) {
    case 'LATEST':
      return {
        label: 'Fresh (<=90d)',
        shortLabel: 'Fresh <=90d',
        description: 'Filing data is within 90 days',
        tone: 'emerald',
      };
    case 'OLD_3M':
      return {
        label: '3M+ Old',
        shortLabel: '3M+ Old',
        description: 'Filing age is between 91 and 548 days',
        tone: 'amber',
      };
    case 'STALE':
      return {
        label: 'Stale (>548d)',
        shortLabel: 'Stale',
        description: 'Filing is older than 548 days',
        tone: 'rose',
      };
    case 'NOT_AVAILABLE':
    default:
      return {
        label: 'Not Available',
        shortLabel: 'Unavailable',
        description: 'Filing freshness date unavailable',
        tone: 'rose',
      };
  }
}

export type QuickScreenerPresetId =
  | 'ALL_STOCKS'
  | 'READY_NO_CHASE'
  | 'UTURN_READY'
  | 'HIGH_DELIV_BREAKOUT'
  | 'FUND_SWING'
  | 'IPO_WATCH'
  | 'TOP_WARN'
  | 'CLEAR_FILTERS';

export interface ScreenerPresetDefinition {
  id: QuickScreenerPresetId;
  label: string;
  description: string;
  group: 'primary' | 'secondary';
  patch: Required<
    Pick<
      ScreenerFilterPatch,
      | 'q'
      | 'sector'
      | 'delivery'
      | 'swingTier'
      | 'uTurn'
      | 'rvol'
      | 'liquidity'
      | 'fundamental'
      | 'freshness'
      | 'cap'
      | 'emaCross'
      | 'watchlistOnly'
      | 'upcomingResultsOnly'
      | 'sort'
      | 'dir'
    >
  >;
}

const BASE_DEFAULTS: ScreenerPresetDefinition['patch'] = {
  q: '',
  sector: 'ALL',
  delivery: 'UNION',
  swingTier: 'ALL',
  uTurn: 'ALL',
  rvol: 'ALL',
  liquidity: 'PASS',
  fundamental: 'ALL',
  freshness: 'ALL',
  cap: 'ALL',
  emaCross: 'ALL',
  watchlistOnly: false,
  upcomingResultsOnly: false,
  sort: 'rvol',
  dir: 'desc',
};

export const SCREENER_QUICK_PRESETS: ScreenerPresetDefinition[] = [
  {
    id: 'ALL_STOCKS',
    label: 'All Stocks',
    description: 'Show entire NSE EQ universe without delivery or liquidity filtering',
    group: 'primary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'ALL',
      liquidity: 'ALL',
    },
  },
  {
    id: 'READY_NO_CHASE',
    label: 'Ready No-Chase',
    description:
      'Tier 1 & Tier 2 liquid delivery setups with bullish EMA 21 > 44 trend (watch Buy Zone badge)',
    group: 'primary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'UNION',
      liquidity: 'PASS',
      swingTier: 'T1_T2',
      emaCross: 'BULLISH_ALIGNED',
    },
  },
  {
    id: 'UTURN_READY',
    label: 'U-Turn Reversal',
    description: 'Confirmed U-Turn support or active bullish reversal trigger inside buy zone',
    group: 'primary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'ALL',
      liquidity: 'PASS',
      uTurn: 'CONFIRMED_OR_TRIGGER',
      sort: 'uTurn',
    },
  },
  {
    id: 'HIGH_DELIV_BREAKOUT',
    label: 'High-Deliv Breakout',
    description: 'Tier 1 Ready stocks with Delivery A/B, Above EMA44, and RVOL > 1.5x',
    group: 'primary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'UNION',
      liquidity: 'PASS',
      swingTier: 'TIER_1_READY',
      rvol: 'HIGH',
    },
  },
  {
    id: 'FUND_SWING',
    label: 'Strong Fund + Swing',
    description: '>=4/7 Fundamental Gates + Active Swing Tier + Delivery A/B',
    group: 'secondary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'UNION',
      liquidity: 'PASS',
      swingTier: 'ANY_SWING',
      fundamental: 'PASS_4',
    },
  },
  {
    id: 'IPO_WATCH',
    label: 'IPO Watch',
    description: 'Recent NSE listings meeting minimum liquidity sorted by RVOL',
    group: 'secondary',
    patch: {
      ...BASE_DEFAULTS,
      sector: 'IPO / Recent Listings',
      delivery: 'ALL',
      liquidity: 'PASS',
    },
  },
  {
    id: 'TOP_WARN',
    label: 'Top Profit Alert',
    description: 'EPS peak exhaustion / Turnaround Top warning candidates',
    group: 'secondary',
    patch: {
      ...BASE_DEFAULTS,
      delivery: 'ALL',
      liquidity: 'PASS',
      uTurn: 'TOP_CONFIRMED_OR_TRIGGER',
    },
  },
  {
    id: 'CLEAR_FILTERS',
    label: 'Clear Filters',
    description: 'Reset to default V8 swing baseline (Delivery A/B + Liquid >=1.5 Cr)',
    group: 'primary',
    patch: {
      ...BASE_DEFAULTS,
    },
  },
];

export function getScreenerPresetPatch(
  id: QuickScreenerPresetId
): ScreenerPresetDefinition['patch'] {
  const found = SCREENER_QUICK_PRESETS.find((p) => p.id === id);
  return found ? { ...found.patch } : { ...BASE_DEFAULTS };
}

export interface ScreenerFilterStateSnapshot {
  sector: string;
  delivery: string;
  swingTier: string;
  uTurn: string;
  rvol: string;
  liquidity: string;
  fundamental: string;
  freshness: string;
  cap: string;
  emaCross: string;
  watchlistOnly: boolean;
  upcomingResultsOnly: boolean;
}

export function isScreenerPresetActive(
  id: QuickScreenerPresetId,
  state: ScreenerFilterStateSnapshot
): boolean {
  if (id === 'CLEAR_FILTERS') return false;
  if (state.watchlistOnly || state.upcomingResultsOnly) return false;
  if (id === 'ALL_STOCKS') {
    return (
      state.sector === 'ALL' &&
      state.delivery === 'ALL' &&
      state.liquidity === 'ALL' &&
      state.swingTier === 'ALL' &&
      state.uTurn === 'ALL' &&
      state.rvol === 'ALL' &&
      state.fundamental === 'ALL' &&
      state.freshness === 'ALL' &&
      state.cap === 'ALL' &&
      state.emaCross === 'ALL'
    );
  }
  if (id === 'READY_NO_CHASE') {
    return (
      state.sector === 'ALL' &&
      state.delivery === 'UNION' &&
      state.liquidity === 'PASS' &&
      state.swingTier === 'T1_T2' &&
      state.emaCross === 'BULLISH_ALIGNED' &&
      state.uTurn === 'ALL'
    );
  }
  if (id === 'UTURN_READY') {
    return (
      state.sector === 'ALL' &&
      state.liquidity === 'PASS' &&
      state.uTurn === 'CONFIRMED_OR_TRIGGER' &&
      state.swingTier === 'ALL'
    );
  }
  if (id === 'HIGH_DELIV_BREAKOUT') {
    return (
      state.sector === 'ALL' &&
      state.delivery === 'UNION' &&
      state.liquidity === 'PASS' &&
      state.swingTier === 'TIER_1_READY' &&
      state.rvol === 'HIGH' &&
      state.uTurn === 'ALL'
    );
  }
  if (id === 'FUND_SWING') {
    return (
      state.sector === 'ALL' &&
      state.delivery === 'UNION' &&
      state.liquidity === 'PASS' &&
      state.swingTier === 'ANY_SWING' &&
      state.fundamental === 'PASS_4'
    );
  }
  if (id === 'IPO_WATCH') {
    return (
      state.sector === 'IPO / Recent Listings' &&
      state.liquidity === 'PASS' &&
      state.swingTier === 'ALL' &&
      state.uTurn === 'ALL'
    );
  }
  if (id === 'TOP_WARN') {
    return (
      state.sector === 'ALL' &&
      state.liquidity === 'PASS' &&
      state.uTurn === 'TOP_CONFIRMED_OR_TRIGGER'
    );
  }
  return false;
}
