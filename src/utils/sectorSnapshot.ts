import type { LiveSectorIndexItem, LiveSectorRotationResponse } from '../types/trading.ts';

export function sectorChange(item: LiveSectorIndexItem): number | null {
  if (!item.available) return null;
  for (const value of [item.effectiveBlendedChangePct, item.changePct, item.universeLiveAvgChangePct]) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

export function sectorSnapshotLabel(snapshot: LiveSectorRotationResponse): string {
  if (!snapshot.available || !snapshot.lastMarketDateIst || snapshot.status === 'DATA NOT AVAILABLE') return 'Data unavailable';
  const phase = snapshot.sessionWindow === 'PRE_MARKET' ? 'Pre-open' : snapshot.isMarketLive ? 'Live' : 'Last close';
  return snapshot.status === 'PARTIAL' ? phase + ' · partial coverage' : phase;
}

export function rankSectorSnapshot(snapshot: LiveSectorRotationResponse | null) {
  const items = snapshot?.available && snapshot.lastMarketDateIst && snapshot.status !== 'DATA NOT AVAILABLE'
    ? snapshot.items.filter(item => sectorChange(item) !== null) : [];
  const relative = Boolean(snapshot?.nifty50.available && Number.isFinite(snapshot.nifty50.changePct) &&
    items.some(item => Number.isFinite(item.relativeToNiftyPct)));
  const ranked = items.map(item => ({ item, score: relative ? item.relativeToNiftyPct : sectorChange(item) }))
    .filter(entry => typeof entry.score === 'number' && Number.isFinite(entry.score))
    .sort((a, b) => b.score! - a.score!);
  const seen = new Set<string>();
  const distinct = ranked.filter(({ item }) => {
    const key = (item.indexName || item.sector).toUpperCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    hasReturns: ranked.length > 0,
    relative,
    rising: distinct.filter(entry => entry.score! > 0).slice(0, 3).map(entry => entry.item),
    falling: distinct.filter(entry => entry.score! < 0).reverse().slice(0, 3).map(entry => entry.item),
  };
}
