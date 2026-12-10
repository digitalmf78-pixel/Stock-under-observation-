export type PullbackLifecycleStage = 'DISCOVERED' | 'PULLBACK_RETEST' | 'TRIGGERED_BUY' | 'EXPIRED';

export interface TrackedPullbackItem {
  symbol: string;
  companyName: string;
  sector: string;
  setupType: string;
  discoveryDate: string;
  discoveryPrice: number;
  ema21AtDiscovery: number | null;
  ema44AtDiscovery: number | null;
  stage: PullbackLifecycleStage;
  lastCheckedDate: string;
  lastClosePrice: number;
  notes?: string;
}

const STORAGE_KEY = 'nse_v8_pullback_lifecycle_tracker_v1';

export function loadTrackedPullbackItems(): TrackedPullbackItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTrackedPullbackItems(items: TrackedPullbackItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export function addTrackedPullbackItem(item: Omit<TrackedPullbackItem, 'discoveryDate' | 'stage' | 'lastCheckedDate'> & { stage?: PullbackLifecycleStage }): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const symbol = item.symbol.trim().toUpperCase();
  const today = new Date().toISOString().slice(0, 10);
  
  const existingIdx = items.findIndex((i) => i.symbol.trim().toUpperCase() === symbol);
  const newItem: TrackedPullbackItem = {
    ...item,
    symbol,
    discoveryDate: existingIdx >= 0 ? items[existingIdx].discoveryDate : today,
    discoveryPrice: existingIdx >= 0 ? items[existingIdx].discoveryPrice : item.discoveryPrice,
    ema21AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema21AtDiscovery : (item.ema21AtDiscovery ?? null),
    ema44AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema44AtDiscovery : (item.ema44AtDiscovery ?? null),
    stage: item.stage ?? (existingIdx >= 0 ? items[existingIdx].stage : 'DISCOVERED'),
    lastCheckedDate: today,
    lastClosePrice: item.lastClosePrice,
  };

  if (existingIdx >= 0) {
    items[existingIdx] = newItem;
  } else {
    items.unshift(newItem);
  }
  saveTrackedPullbackItems(items);
  return items;
}

export function removeTrackedPullbackItem(symbol: string): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const cleaned = items.filter((i) => i.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase());
  saveTrackedPullbackItems(cleaned);
  return cleaned;
}

export function updatePullbackItemStage(symbol: string, stage: PullbackLifecycleStage, lastClosePrice: number): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const cleanedSymbol = symbol.trim().toUpperCase();
  const today = new Date().toISOString().slice(0, 10);

  const updated = items.map((i) => {
    if (i.symbol.trim().toUpperCase() === cleanedSymbol) {
      return {
        ...i,
        stage,
        lastCheckedDate: today,
        lastClosePrice,
      };
    }
    return i;
  });
  saveTrackedPullbackItems(updated);
  return updated;
}
