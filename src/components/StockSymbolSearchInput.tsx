import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import {
  rankStockSuggestions,
  type StockSuggestionInputRow,
  type StockSuggestionItem,
} from '../utils/stockSuggestions';

interface StockSymbolSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  onSelectSuggestion: (item: StockSuggestionItem) => void;
  onEnterSubmit?: (rawValue: string, topMatch: StockSuggestionItem | null) => void;
  placeholder?: string;
  ariaLabel?: string;
  localRows?: ReadonlyArray<StockSuggestionInputRow>;
  limit?: number;
  allowEmptySuggestions?: boolean;
  excludeSymbols?: readonly string[];
  containerClassName?: string;
  inputClassName?: string;
  dropdownAlign?: 'left' | 'right';
  clearable?: boolean;
  disabled?: boolean;
  emptyStateMessage?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  shortcutHint?: string;
}

export const StockSymbolSearchInput: React.FC<StockSymbolSearchInputProps> = ({
  value,
  onChange,
  onSelectSuggestion,
  onEnterSubmit,
  placeholder = 'Search symbol or company...',
  ariaLabel = 'Search stock symbol or company name',
  localRows,
  limit = 10,
  allowEmptySuggestions = false,
  excludeSymbols,
  containerClassName = 'relative w-full',
  inputClassName = '',
  dropdownAlign = 'left',
  clearable = true,
  disabled = false,
  emptyStateMessage,
  inputRef: externalInputRef,
  shortcutHint,
}) => {
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const internalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? internalInputRef;

  const [isOpen, setIsOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [remoteState, setRemoteState] = useState<{
    queryKey: string;
    items: StockSuggestionItem[];
  } | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);

  const excludeKey = useMemo(
    () => (excludeSymbols || []).map((s) => s.trim().toUpperCase()).filter(Boolean).join(','),
    [excludeSymbols]
  );

  const trimmedQuery = value.trim();
  const currentQueryKey = `${trimmedQuery.toUpperCase()}|${allowEmptySuggestions ? '1' : '0'}|${excludeKey}|${limit}`;

  const localSuggestions = useMemo(() => {
    if (!localRows || localRows.length === 0) return [];
    return rankStockSuggestions(localRows, value, {
      limit,
      allowEmpty: allowEmptySuggestions,
      excludeSymbols,
    });
  }, [localRows, value, limit, allowEmptySuggestions, excludeSymbols]);

  // Outside click / touch closes dropdown
  useEffect(() => {
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  // Debounced server suggestion fetch across the full NSE universe
  useEffect(() => {
    if (!isOpen) return;
    if (!trimmedQuery && !allowEmptySuggestions) {
      setRemoteState(null);
      setLoadingRemote(false);
      return;
    }

    const controller = new AbortController();
    setLoadingRemote(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: trimmedQuery,
          limit: String(limit),
        });
        if (allowEmptySuggestions) params.set('allowEmpty', '1');
        if (excludeKey) params.set('exclude', excludeKey);

        const res = await fetch(`/api/stocks/suggest?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await parseOptionalJsonSafe<{
          suggestions?: StockSuggestionItem[];
        }>(res);
        if (!controller.signal.aborted && json && Array.isArray(json.suggestions)) {
          setRemoteState({
            queryKey: currentQueryKey,
            items: json.suggestions,
          });
        }
      } catch {
        // Ignore abort / network errors and keep local fallback suggestions
      } finally {
        if (!controller.signal.aborted) {
          setLoadingRemote(false);
        }
      }
    }, 110);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, trimmedQuery, allowEmptySuggestions, limit, excludeKey, currentQueryKey]);

  const suggestions = useMemo(() => {
    if (remoteState && remoteState.queryKey === currentQueryKey) {
      return remoteState.items;
    }
    return localSuggestions;
  }, [remoteState, currentQueryKey, localSuggestions]);

  useEffect(() => {
    setActiveIdx((prev) => {
      if (suggestions.length === 0) return -1;
      if (prev >= suggestions.length) return suggestions.length - 1;
      return prev;
    });
  }, [suggestions.length]);

  const handlePick = useCallback(
    (item: StockSuggestionItem) => {
      setIsOpen(false);
      setActiveIdx(-1);
      onSelectSuggestion(item);
    },
    [onSelectSuggestion]
  );

  const shouldRenderDropdown =
    isOpen &&
    (trimmedQuery.length > 0 || allowEmptySuggestions) &&
    (suggestions.length > 0 || (loadingRemote && trimmedQuery.length > 0) || Boolean(emptyStateMessage && trimmedQuery.length > 0 && !loadingRemote));

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) setIsOpen(true);
      setActiveIdx((prev) =>
        suggestions.length === 0 ? -1 : (prev + 1) % suggestions.length
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) setIsOpen(true);
      setActiveIdx((prev) => {
        if (suggestions.length === 0) return -1;
        return prev <= 0 ? suggestions.length - 1 : prev - 1;
      });
      return;
    }
    if (e.key === 'Escape') {
      if (isOpen) {
        e.preventDefault();
        setIsOpen(false);
        setActiveIdx(-1);
      }
      return;
    }
    if (e.key === 'Enter') {
      if (isOpen && activeIdx >= 0 && suggestions[activeIdx]) {
        e.preventDefault();
        handlePick(suggestions[activeIdx]);
        return;
      }
      if (onEnterSubmit) {
        e.preventDefault();
        setIsOpen(false);
        setActiveIdx(-1);
        onEnterSubmit(value, suggestions[0] ?? null);
        return;
      }
      setIsOpen(false);
      setActiveIdx(-1);
    }
  };

  const baseInputClasses =
    inputClassName ||
    `w-full min-h-[38px] pl-9 ${shortcutHint && !value ? 'pr-14' : 'pr-8'} py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white`;

  return (
    <div ref={containerRef} className={containerClassName}>
      <div className="relative flex items-center">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={shouldRenderDropdown}
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-activedescendant={
            activeIdx >= 0 ? `${listboxId}-option-${activeIdx}` : undefined
          }
          aria-label={ariaLabel}
          disabled={disabled}
          value={value}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setIsOpen(true);
            setActiveIdx(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={baseInputClasses}
        />
        {shortcutHint && value.length === 0 && !disabled && (
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 bg-white border border-slate-200 rounded absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
            {shortcutHint}
          </kbd>
        )}
        {clearable && value.length > 0 && !disabled ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Clear search"
            onMouseDown={(e) => {
              e.preventDefault();
              onChange('');
              setActiveIdx(-1);
              setIsOpen(true);
              inputRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 rounded"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          shortcutHint && !disabled && (
            <kbd className="hidden xl:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-white border border-slate-200 rounded absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
              {shortcutHint}
            </kbd>
          )
        )}
      </div>

      {shouldRenderDropdown && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute top-full mt-1 min-w-[270px] sm:min-w-[340px] w-full max-w-[92vw] bg-white border border-slate-200 rounded-md shadow-lg z-40 max-h-72 overflow-y-auto divide-y divide-slate-100 ${
            dropdownAlign === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {suggestions.length > 0 ? (
            suggestions.map((item, idx) => {
              const active = idx === activeIdx;
              const move = item.changePct;
              const moveClass =
                move === null
                  ? 'text-slate-400'
                  : move > 0
                    ? 'text-emerald-700'
                    : move < 0
                      ? 'text-rose-700'
                      : 'text-slate-500';
              return (
                <button
                  key={item.symbol}
                  id={`${listboxId}-option-${idx}`}
                  role="option"
                  aria-selected={active}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handlePick(item);
                  }}
                  className={`w-full min-h-[42px] px-3 py-2 text-left flex items-center justify-between gap-2.5 transition-colors ${
                    active ? 'bg-blue-50/90' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs font-semibold text-slate-900 shrink-0">
                        {item.symbol}
                      </span>
                      {item.providerSector && (
                        <span className="text-[11px] text-slate-400 truncate">
                          {item.providerSector}
                        </span>
                      )}
                    </div>
                    {item.companyName && (
                      <div className="text-[11px] text-slate-600 truncate mt-0.5">
                        {item.companyName}
                      </div>
                    )}
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div className="text-xs font-medium text-slate-800">
                      {item.closePrice > 0 ? `₹${item.closePrice.toFixed(2)}` : '—'}
                    </div>
                    {move !== null && (
                      <div className={`text-[10px] font-medium ${moveClass}`}>
                        {move > 0 ? `+${move.toFixed(2)}%` : `${move.toFixed(2)}%`}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          ) : loadingRemote ? (
            <div className="px-3 py-2.5 text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              <span>Searching NSE symbols &amp; company names...</span>
            </div>
          ) : (
            <div className="px-3 py-2.5 text-xs text-slate-500">
              {emptyStateMessage || 'No matching NSE stock symbol or company found.'}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
