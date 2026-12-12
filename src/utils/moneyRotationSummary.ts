import type {
  MarketRegimeSnapshot,
  SectorMoneyFlowStock,
  SectorSentimentItem,
} from '../types/trading.ts';

export type FiiDiiFlowVerdict =
  | 'BOTH_BUYING'
  | 'DII_ABSORBING'
  | 'FII_BUY_DII_SELL'
  | 'BOTH_SELLING'
  | 'MIXED'
  | 'UNAVAILABLE';

export interface SectorFlowHighlight {
  sector: string;
  rotationScore: number;
  regime: SectorSentimentItem['regime'];
  avg5dReturnPct: number | null;
  weeklyMomentumShiftPct: number | null;
  deliveryShiftPp: number;
  bulkNetCr30D: number | null;
  fiiDiiRisingStocksCount: number;
  tier1Plus2Count: number;
  flowLabel: string;
  stocks: SectorMoneyFlowStock[];
}

export interface MoneyRotationSummary {
  weeklyLeader: SectorSentimentItem | null;
  freshCashSector: SectorFlowHighlight | null;
  inflowSectors: SectorFlowHighlight[];
  outflowSectors: SectorFlowHighlight[];
  fiiDii: {
    verdict: FiiDiiFlowVerdict;
    dailyAvailable: boolean;
    fiiNetCr: number | null;
    diiNetCr: number | null;
    dailyCaption: string;
    futuresNote: string | null;
    sectorBulkTotalCr: number | null;
    sectorBulkDealsTotal: number;
    fiiDiiRisingTotalStocks: number;
    topInstitutionalSector: string | null;
  };
  weeklyCaptionHeadline: string;
  weeklyCaptionDetail: string;
}

function fmtSignedPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

function fmtSignedPp(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '0.0pp';
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)}pp`;
}

function fmtCr(val: number): string {
  const abs = Math.abs(val);
  return `${val >= 0 ? '+' : '-'}₹${abs.toLocaleString('en-IN', { maximumFractionDigits: 1 })} Cr`;
}

export function buildMoneyRotationSummary(params: {
  sectors: SectorSentimentItem[] | null | undefined;
  fiiDiiDaily?: MarketRegimeSnapshot['fiiDiiDaily'] | null;
  fiiLongShortRatio?: MarketRegimeSnapshot['fiiLongShortRatio'] | null;
}): MoneyRotationSummary {
  const sectors = Array.isArray(params.sectors) ? [...params.sectors] : [];
  if (sectors.length === 0) {
    return {
      weeklyLeader: null,
      freshCashSector: null,
      inflowSectors: [],
      outflowSectors: [],
      fiiDii: {
        verdict: 'UNAVAILABLE',
        dailyAvailable: false,
        fiiNetCr: null,
        diiNetCr: null,
        dailyCaption: 'Daily NSE FII/DII data abhi available nahi hai.',
        futuresNote: null,
        sectorBulkTotalCr: null,
        sectorBulkDealsTotal: 0,
        fiiDiiRisingTotalStocks: 0,
        topInstitutionalSector: null,
      },
      weeklyCaptionHeadline: 'Sector rotation data abhi load ho raha hai.',
      weeklyCaptionDetail: 'Bhavcopy sessions load hone ke baad weekly inflow aur outflow summary yahan dikhegi.',
    };
  }

  const byRotationDesc = [...sectors].sort((a, b) => b.rotationScore - a.rotationScore);
  const weeklyLeader = byRotationDesc[0] ?? null;

  // Fresh cash / inflow score emphasizes improving momentum + positive delivery shift + institutional deals
  const inflowScoreFor = (s: SectorSentimentItem): number => {
    const deliv = s.deliveryShiftPp ?? 0;
    const momShift = s.weeklyMomentumShiftPct ?? 0;
    const ret5 = s.avg5dReturnPct ?? 0;
    const bulkBonus = s.bulkNetCr30D && s.bulkNetCr30D > 0 ? 4 : 0;
    const fiiBonus = Math.min(6, (s.fiiDiiRisingStocksCount ?? 0) * 1.5);
    return s.rotationScore + deliv * 2.5 + momShift * 1.5 + ret5 * 1.5 + bulkBonus + fiiBonus;
  };

  const toFlowHighlight = (s: SectorSentimentItem, kind: 'INFLOW' | 'OUTFLOW'): SectorFlowHighlight => {
    const deliv = s.deliveryShiftPp ?? 0;
    const momShift = s.weeklyMomentumShiftPct ?? 0;
    let flowLabel: string;
    if (kind === 'INFLOW') {
      if (s.regime === 'IMPROVING' && (deliv >= 0.5 || momShift >= 1)) {
        flowLabel = 'FRESH CASH ROTATION';
      } else if (s.regime === 'LEADING' && deliv >= 0.5) {
        flowLabel = 'STRONG INSTITUTIONAL LEAD';
      } else if (s.regime === 'LEADING') {
        flowLabel = 'MOMENTUM LEADER';
      } else {
        flowLabel = 'EARLY ACCUMULATION';
      }
    } else {
      if (s.regime === 'LAGGING' && deliv <= -0.5) {
        flowLabel = 'HEAVY OUTFLOW';
      } else if (deliv <= -0.5) {
        flowLabel = 'DELIVERY EXIT';
      } else {
        flowLabel = 'LAGGING / WEAK';
      }
    }

    return {
      sector: s.sector,
      rotationScore: s.rotationScore,
      regime: s.regime,
      avg5dReturnPct: s.avg5dReturnPct,
      weeklyMomentumShiftPct: s.weeklyMomentumShiftPct ?? null,
      deliveryShiftPp: Number(deliv.toFixed(1)),
      bulkNetCr30D: s.bulkNetCr30D ?? null,
      fiiDiiRisingStocksCount: s.fiiDiiRisingStocksCount ?? 0,
      tier1Plus2Count: s.tier1Count + s.tier2Count,
      flowLabel,
      stocks: kind === 'INFLOW' ? (s.topInflowStocks ?? []) : (s.topOutflowStocks ?? []),
    };
  };

  const inflowCandidates = [...sectors]
    .filter(
      (s) =>
        s.regime === 'LEADING' ||
        s.regime === 'IMPROVING' ||
        ((s.deliveryShiftPp ?? 0) > 0 && (s.avg5dReturnPct ?? 0) > 0)
    )
    .sort((a, b) => inflowScoreFor(b) - inflowScoreFor(a));

  const inflowSource =
    inflowCandidates.length > 0 ? inflowCandidates : byRotationDesc.slice(0, 3);
  const inflowSectors = inflowSource.slice(0, 3).map((s) => toFlowHighlight(s, 'INFLOW'));
  const inflowSectorNames = new Set(inflowSectors.map((s) => s.sector));

  // Pick the fresh cash mover (prefer IMPROVING/rising sector distinct from #1 leader if available)
  const freshCashSector =
    inflowSectors.find(
      (s) =>
        s.sector !== weeklyLeader?.sector &&
        (s.regime === 'IMPROVING' || s.deliveryShiftPp > 0 || (s.weeklyMomentumShiftPct ?? 0) > 0)
    ) ??
    inflowSectors[0] ??
    null;

  const outflowScoreFor = (s: SectorSentimentItem): number => {
    const deliv = s.deliveryShiftPp ?? 0;
    const ret5 = s.avg5dReturnPct ?? 0;
    const momShift = s.weeklyMomentumShiftPct ?? 0;
    const bulkPenalty = s.bulkNetCr30D && s.bulkNetCr30D < 0 ? 5 : 0;
    return (100 - s.rotationScore) + Math.max(0, -deliv * 3) + Math.max(0, -ret5 * 2) + Math.max(0, -momShift) + bulkPenalty;
  };

  const outflowCandidates = [...sectors]
    .filter(
      (s) =>
        !inflowSectorNames.has(s.sector) &&
        (s.regime === 'LAGGING' || s.regime === 'NEUTRAL' || (s.avg5dReturnPct ?? 0) < 0 || (s.deliveryShiftPp ?? 0) < 0)
    )
    .sort((a, b) => outflowScoreFor(b) - outflowScoreFor(a));

  const fallbackOutflow = [...sectors]
    .filter((s) => !inflowSectorNames.has(s.sector))
    .sort((a, b) => a.rotationScore - b.rotationScore);

  const outflowSectors = (outflowCandidates.length > 0 ? outflowCandidates : fallbackOutflow)
    .slice(0, 3)
    .map((s) => toFlowHighlight(s, 'OUTFLOW'));

  // Aggregate FII / DII + Sector Bulk/Block institutional context
  const daily = params.fiiDiiDaily;
  const fiiNetCr = daily?.available ? daily.fiiNetCr : null;
  const diiNetCr = daily?.available ? daily.diiNetCr : null;
  const dailyAvailable = Boolean(daily?.available && (fiiNetCr !== null || diiNetCr !== null));

  let verdict: FiiDiiFlowVerdict = 'UNAVAILABLE';
  let dailyCaption = 'Daily NSE FII/DII cash figure abhi unreachable hai — niche 30D Sector Bulk/Block deals aur QoQ FII/DII shareholding se flow track karein.';

  if (dailyAvailable && fiiNetCr !== null && diiNetCr !== null) {
    if (fiiNetCr > 0 && diiNetCr > 0) {
      verdict = 'BOTH_BUYING';
      dailyCaption = `FII (${fmtCr(fiiNetCr)}) aur DII (${fmtCr(diiNetCr)}) dono net buyers hain — market me strong institutional support hai.`;
    } else if (fiiNetCr < 0 && diiNetCr > 0) {
      verdict = 'DII_ABSORBING';
      dailyCaption = `FII selling (${fmtCr(fiiNetCr)}) ko domestic DII buying (${fmtCr(diiNetCr)}) absorb kar rahi hai — sector rotation selective rahega.`;
    } else if (fiiNetCr > 0 && diiNetCr < 0) {
      verdict = 'FII_BUY_DII_SELL';
      dailyCaption = `FII buying (${fmtCr(fiiNetCr)}) active hai jabki DII (${fmtCr(diiNetCr)}) profit booking kar rahe hain.`;
    } else if (fiiNetCr < 0 && diiNetCr < 0) {
      verdict = 'BOTH_SELLING';
      dailyCaption = `Alert: FII (${fmtCr(fiiNetCr)}) aur DII (${fmtCr(diiNetCr)}) dono net sellers hain — defensive sizing rakhein.`;
    } else {
      verdict = 'MIXED';
      dailyCaption = daily?.note || `FII ${fmtCr(fiiNetCr)} · DII ${fmtCr(diiNetCr)}`;
    }
  } else if (dailyAvailable) {
    verdict = 'MIXED';
    dailyCaption = daily?.note || dailyCaption;
  }

  let bulkSum = 0;
  let bulkDealsTotal = 0;
  let fiiDiiRisingTotalStocks = 0;
  let topInstSec: { sector: string; score: number } | null = null;

  for (const s of sectors) {
    if (typeof s.bulkNetCr30D === 'number' && (s.bulkDealsCount30D ?? 0) > 0) {
      bulkSum += s.bulkNetCr30D;
      bulkDealsTotal += s.bulkDealsCount30D ?? 0;
    }
    const rising = s.fiiDiiRisingStocksCount ?? 0;
    fiiDiiRisingTotalStocks += rising;
    const instRank = rising * 10 + (s.bulkNetCr30D && s.bulkNetCr30D > 0 ? Math.min(30, s.bulkNetCr30D / 10) : 0);
    if (instRank > 0 && (!topInstSec || instRank > topInstSec.score)) {
      topInstSec = { sector: s.sector, score: instRank };
    }
  }

  const futuresNote =
    params.fiiLongShortRatio?.available && params.fiiLongShortRatio.value !== null
      ? `FII Index Futures L/S Ratio: ${params.fiiLongShortRatio.value.toFixed(2)}x (${params.fiiLongShortRatio.status})`
      : null;

  // Build crisp Hinglish weekly headline & detail caption
  const topOut = outflowSectors[0] ?? null;
  const topInStocksList = (freshCashSector?.stocks ?? inflowSectors[0]?.stocks ?? [])
    .slice(0, 3)
    .map((st) => st.symbol)
    .join(', ');

  let weeklyCaptionHeadline = '';
  if (weeklyLeader && freshCashSector && freshCashSector.sector !== weeklyLeader.sector) {
    weeklyCaptionHeadline = `Is week ${weeklyLeader.sector} sabse tez chala (${fmtSignedPct(weeklyLeader.avg5dReturnPct)} 5D, Score ${weeklyLeader.rotationScore}/100), aur fresh cash ${freshCashSector.sector} me move ho raha hai (Deliv Δ ${fmtSignedPp(freshCashSector.deliveryShiftPp)}).`;
  } else if (weeklyLeader) {
    weeklyCaptionHeadline = `Is week ${weeklyLeader.sector} market leader hai (${fmtSignedPct(weeklyLeader.avg5dReturnPct)} 5D, Score ${weeklyLeader.rotationScore}/100, Deliv Δ ${fmtSignedPp(weeklyLeader.deliveryShiftPp)}).`;
  }

  const parts: string[] = [];
  if (topInStocksList) {
    parts.push(`Top Cash-Inflow Stocks: ${topInStocksList}`);
  }
  if (topOut) {
    parts.push(
      `Outflow Warning: ${topOut.sector} se paisa nikal raha hai (${fmtSignedPct(topOut.avg5dReturnPct)} 5D, Deliv Δ ${fmtSignedPp(topOut.deliveryShiftPp)}, Score ${topOut.rotationScore})`
    );
  }
  if (topInstSec) {
    parts.push(`FII/DII QoQ Accumulation Lead: ${topInstSec.sector}`);
  }

  return {
    weeklyLeader,
    freshCashSector,
    inflowSectors,
    outflowSectors,
    fiiDii: {
      verdict,
      dailyAvailable,
      fiiNetCr,
      diiNetCr,
      dailyCaption,
      futuresNote,
      sectorBulkTotalCr: bulkDealsTotal > 0 ? Number(bulkSum.toFixed(2)) : null,
      sectorBulkDealsTotal: bulkDealsTotal,
      fiiDiiRisingTotalStocks,
      topInstitutionalSector: topInstSec?.sector ?? null,
    },
    weeklyCaptionHeadline,
    weeklyCaptionDetail: parts.join(' · '),
  };
}
