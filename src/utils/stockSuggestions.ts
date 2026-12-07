import type { ScreenerRow } from '../types/trading';

export interface StockSuggestionItem {
  symbol: string;
  companyName: string;
  providerSector: string;
  closePrice: number;
  changePct: number | null;
  delivPer: number | null;
  swingTier: string;
  isIpo: boolean;
  avgTurnover20DCr: number | null;
}

export interface RankStockSuggestionsOptions {
  limit?: number;
  allowEmpty?: boolean;
  excludeSymbols?: readonly string[];
}

export type StockSuggestionInputRow = Pick<
  ScreenerRow,
  'symbol'
> &
  Partial<
    Pick<
      ScreenerRow,
      | 'companyName'
      | 'providerSector'
      | 'closePrice'
      | 'changePct'
      | 'delivPer'
      | 'swingTier'
      | 'isIpo'
      | 'avgTurnover20DCr'
    >
  >;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function toStockSuggestionItem(
  row: StockSuggestionInputRow
): StockSuggestionItem {
  return {
    symbol: row.symbol.trim().toUpperCase(),
    companyName: (row.companyName || '').trim(),
    providerSector: (row.providerSector || '').trim(),
    closePrice:
      typeof row.closePrice === 'number' && Number.isFinite(row.closePrice)
        ? row.closePrice
        : 0,
    changePct:
      typeof row.changePct === 'number' && Number.isFinite(row.changePct)
        ? row.changePct
        : null,
    delivPer:
      typeof row.delivPer === 'number' && Number.isFinite(row.delivPer)
        ? row.delivPer
        : null,
    swingTier: typeof row.swingTier === 'string' ? row.swingTier : 'NONE',
    isIpo: Boolean(row.isIpo),
    avgTurnover20DCr:
      typeof row.avgTurnover20DCr === 'number' && Number.isFinite(row.avgTurnover20DCr)
        ? row.avgTurnover20DCr
        : null,
  };
}

interface RankedCandidate {
  item: StockSuggestionItem;
  rank: number;
}

function scoreMatchRank(item: StockSuggestionItem, qUpper: string): number | null {
  const sym = item.symbol;
  const company = item.companyName.toUpperCase();
  const sector = item.providerSector.toUpperCase();

  if (sym === qUpper) return 0;
  if (sym.startsWith(qUpper)) return 1;

  if (company) {
    if (company.startsWith(qUpper)) return 2;
    const wordBoundaryRegex = new RegExp(`(?:^|[\\s.&/\\-(])${escapeRegExp(qUpper)}`);
    if (wordBoundaryRegex.test(company)) return 2;
  }

  if (sym.includes(qUpper)) return 3;
  if (company && company.includes(qUpper)) return 4;

  const tokens = qUpper.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const symAndCompany = `${sym} ${company}`.trim();
    if (tokens.every((t) => symAndCompany.includes(t))) {
      return 4;
    }
    const allFields = `${symAndCompany} ${sector}`.trim();
    if (tokens.every((t) => allFields.includes(t))) {
      return 5;
    }
  }

  if (sector && sector.includes(qUpper)) return 5;
  if (item.isIpo && 'IPO'.includes(qUpper)) return 5;

  return null;
}

export function rankStockSuggestions(
  rows: ReadonlyArray<StockSuggestionInputRow>,
  query: string,
  options?: RankStockSuggestionsOptions
): StockSuggestionItem[] {
  const limit = Math.min(25, Math.max(1, Math.floor(options?.limit ?? 10)));
  const allowEmpty = Boolean(options?.allowEmpty);
  const excludeSet = new Set(
    (options?.excludeSymbols || []).map((s) => s.trim().toUpperCase()).filter(Boolean)
  );

  // Deduplicate by symbol, preserving whichever record carries a companyName if duplicate exists
  const bySymbol = new Map<string, StockSuggestionItem>();
  for (const raw of rows) {
    if (!raw?.symbol) continue;
    const item = toStockSuggestionItem(raw);
    if (!item.symbol || excludeSet.has(item.symbol)) continue;
    const prev = bySymbol.get(item.symbol);
    if (!prev || (!prev.companyName && item.companyName)) {
      bySymbol.set(item.symbol, item);
    }
  }

  const qUpper = query.trim().toUpperCase();
  if (!qUpper) {
    if (!allowEmpty) return [];
    return Array.from(bySymbol.values())
      .sort((a, b) => {
        const turnA = a.avgTurnover20DCr ?? -1;
        const turnB = b.avgTurnover20DCr ?? -1;
        if (turnB !== turnA) return turnB - turnA;
        return a.symbol.localeCompare(b.symbol);
      })
      .slice(0, limit);
  }

  const matches: RankedCandidate[] = [];
  for (const item of bySymbol.values()) {
    const rank = scoreMatchRank(item, qUpper);
    if (rank !== null) {
      matches.push({ item, rank });
    }
  }

  matches.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const turnA = a.item.avgTurnover20DCr ?? -1;
    const turnB = b.item.avgTurnover20DCr ?? -1;
    if (turnB !== turnA) return turnB - turnA;
    return a.item.symbol.localeCompare(b.item.symbol);
  });

  return matches.slice(0, limit).map((m) => m.item);
}
