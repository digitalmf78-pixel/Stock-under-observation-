import React, { useEffect, useMemo, useState } from 'react';
import { Brain } from 'lucide-react';
import type { BulkBlock30DSummary } from '../types/trading';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';

export interface BrainBriefBadgeData {
  lastProcessedSessionDate: string | null;
  marketRegime?: string | null;
  departments?: {
    radarLogbookDesk?: {
      newTransitionSymbols?: string[];
      lastProcessedSessionDate?: string | null;
    } | null;
    institutionalDesk?: {
      bulkDealProvenance?: string | null;
      latestBulkDealDate?: string | null;
    } | null;
    sectorWatchDesk?: {
      announcementRedFlags?: Array<{
        symbol: string;
        headline: string;
        source?: string;
        verified?: boolean;
      }>;
    } | null;
    strategyDiscoveryDesk?: {
      proposedStrategies?: Array<{
        id: string;
        name: string;
        status: string;
        winRatePct: number | null;
        matchingSymbols?: string[];
      }>;
    } | null;
  } | null;
}

export function buildBrainMemoryLine(params: {
  symbol: string;
  brief: BrainBriefBadgeData | null;
  bulkBlock30D?: BulkBlock30DSummary | null;
}): {
  setupText: string;
  bulkText: string;
  hasRedFlag: boolean;
  hasActiveMatch: boolean;
  sessionDate: string;
} {
  const sym = params.symbol.trim().toUpperCase();
  const brief = params.brief;
  const sessionDate = brief?.lastProcessedSessionDate?.trim() || 'UNAVAILABLE';

  const setupParts: string[] = [];
  let hasActiveMatch = false;
  let hasRedFlag = false;

  if (!brief || !sym) {
    return {
      setupText: '21D Setup: UNAVAILABLE',
      bulkText: '30D Bulk/Block: UNAVAILABLE',
      hasRedFlag: false,
      hasActiveMatch: false,
      sessionDate: 'UNAVAILABLE',
    };
  }

  const transitions = brief.departments?.radarLogbookDesk?.newTransitionSymbols;
  if (Array.isArray(transitions) && transitions.some((s) => s?.trim?.().toUpperCase() === sym)) {
    setupParts.push('New Entry Trigger');
    hasActiveMatch = true;
  }

  const strategies = brief.departments?.strategyDiscoveryDesk?.proposedStrategies;
  if (Array.isArray(strategies)) {
    const matched = strategies.filter(
      (st) =>
        Array.isArray(st.matchingSymbols) &&
        st.matchingSymbols.some((s) => s?.trim?.().toUpperCase() === sym)
    );
    if (matched.length > 0) {
      setupParts.push(`Shadow: ${matched.map((m) => m.name).slice(0, 2).join(', ')}${matched.length > 2 ? ` +${matched.length - 2}` : ''}`);
      hasActiveMatch = true;
    }
  }

  const redFlags = brief.departments?.sectorWatchDesk?.announcementRedFlags;
  const matchedRedFlag = Array.isArray(redFlags)
    ? redFlags.find((rf) => rf?.symbol?.trim().toUpperCase() === sym)
    : null;
  if (matchedRedFlag) {
    const verifiedExchangeFiling =
      matchedRedFlag.verified === true &&
      (matchedRedFlag.source === 'NSE_FILING' || matchedRedFlag.source === 'BSE_FILING');
    const unverifiedNews = matchedRedFlag.source === 'RSS_NEWS';
    setupParts.push(
      verifiedExchangeFiling
        ? 'Verified Filing Red Flag'
        : unverifiedNews
          ? 'News Risk Alert'
          : 'Announcement Risk Alert'
    );
    hasRedFlag = true;
  }

  const setupText =
    setupParts.length > 0
      ? `21D Setup (${sessionDate}): ${setupParts.join(' · ')}`
      : `21D Setup (${sessionDate}): No active trigger/shadow match`;

  const provenance =
    brief.departments?.institutionalDesk?.bulkDealProvenance?.trim() ||
    'T-1 Bulk/Block: UNAVAILABLE';

  let bulkText = provenance;
  if (params.bulkBlock30D && typeof params.bulkBlock30D.totalDeals === 'number' && Number.isFinite(params.bulkBlock30D.totalDeals)) {
    const dealCount = params.bulkBlock30D.totalDeals;
    if (dealCount > 0) {
      const buyVal =
        typeof params.bulkBlock30D.buyValueCr === 'number' && Number.isFinite(params.bulkBlock30D.buyValueCr)
          ? `₹${params.bulkBlock30D.buyValueCr.toFixed(1)}Cr`
          : 'UNAVAILABLE';
      const sellVal =
        typeof params.bulkBlock30D.sellValueCr === 'number' && Number.isFinite(params.bulkBlock30D.sellValueCr)
          ? `₹${params.bulkBlock30D.sellValueCr.toFixed(1)}Cr`
          : 'UNAVAILABLE';
      bulkText = `${provenance} · ${sym}: ${dealCount} deal(s) (B ${buyVal} / S ${sellVal})`;
    } else {
      bulkText = `${provenance} · ${sym}: 0 deals (30D)`;
    }
  }

  return {
    setupText,
    bulkText,
    hasRedFlag,
    hasActiveMatch,
    sessionDate,
  };
}

interface BrainMemoryBadgeProps {
  symbol: string;
  brief?: BrainBriefBadgeData | null;
  bulkBlock30D?: BulkBlock30DSummary | null;
}

const BADGE_BRIEF_CACHE_TTL_MS = 45_000;
let cachedBadgeBrief: { data: BrainBriefBadgeData; fetchedAt: number } | null = null;
let inFlightBadgeBrief: Promise<BrainBriefBadgeData> | null = null;

function fetchBadgeBriefCached(): Promise<BrainBriefBadgeData> {
  if (cachedBadgeBrief && Date.now() - cachedBadgeBrief.fetchedAt < BADGE_BRIEF_CACHE_TTL_MS) {
    return Promise.resolve(cachedBadgeBrief.data);
  }
  if (inFlightBadgeBrief) {
    return inFlightBadgeBrief;
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  inFlightBadgeBrief = fetch('/api/brain/brief', { signal: controller.signal })
    .then((res) => parseJsonResponseSafe<BrainBriefBadgeData>(res))
    .then((json) => {
      cachedBadgeBrief = { data: json, fetchedAt: Date.now() };
      return json;
    })
    .finally(() => {
      window.clearTimeout(timer);
      inFlightBadgeBrief = null;
    });
  return inFlightBadgeBrief;
}

export const BrainMemoryBadge: React.FC<BrainMemoryBadgeProps> = ({
  symbol,
  brief: externalBrief,
  bulkBlock30D = null,
}) => {
  const [fetchedBrief, setFetchedBrief] = useState<BrainBriefBadgeData | null>(
    () =>
      cachedBadgeBrief && Date.now() - cachedBadgeBrief.fetchedAt < BADGE_BRIEF_CACHE_TTL_MS
        ? cachedBadgeBrief.data
        : null
  );
  const [fetchFailed, setFetchFailed] = useState(false);

  const shouldFetch = externalBrief === undefined;

  useEffect(() => {
    if (!shouldFetch) return;
    if (cachedBadgeBrief && Date.now() - cachedBadgeBrief.fetchedAt < BADGE_BRIEF_CACHE_TTL_MS) {
      setFetchedBrief(cachedBadgeBrief.data);
      setFetchFailed(false);
      return;
    }

    let cancelled = false;
    fetchBadgeBriefCached()
      .then((json) => {
        if (!cancelled) {
          setFetchedBrief(json);
          setFetchFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedBrief(null);
          setFetchFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shouldFetch, symbol]);

  const activeBrief = externalBrief !== undefined ? externalBrief : fetchFailed ? null : fetchedBrief;

  const line = useMemo(
    () =>
      buildBrainMemoryLine({
        symbol,
        brief: activeBrief,
        bulkBlock30D,
      }),
    [symbol, activeBrief, bulkBlock30D]
  );

  return (
    <div
      data-testid="brain-memory-badge"
      className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border px-3 py-1.5 text-[11px] leading-snug ${
        line.hasRedFlag
          ? 'border-rose-200 bg-rose-50/80 text-rose-900'
          : line.hasActiveMatch
            ? 'border-indigo-200 bg-indigo-50/70 text-indigo-900'
            : 'border-slate-200 bg-slate-50 text-slate-700'
      }`}
    >
      <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-slate-900">
        <Brain className="h-3.5 w-3.5 text-violet-600" />
        Brain Memory ({symbol.trim().toUpperCase() || 'UNAVAILABLE'})
      </span>
      <span className="text-slate-300">|</span>
      <span>{line.setupText}</span>
      <span className="text-slate-300">|</span>
      <span className="text-slate-600">{line.bulkText}</span>
    </div>
  );
};
