import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ExternalLink,
  Globe,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type {
  AiGroundingSource,
  AiResearchChatTurn,
  AiResearchQueryResponse,
  OverviewData,
  ScreenerRow,
} from '../types/trading';
import { authFetch } from '../utils/authClient';
import { parseJsonResponseSafe, parseOptionalJsonSafe } from '../utils/safeJsonFetch';
import type { StockSuggestionItem } from '../utils/stockSuggestions';
import { APP_LANGUAGE_OPTIONS, useAppLanguage } from '../utils/appLanguage';

interface AiResearchDeskViewProps {
  initialSymbol?: string;
  overview: OverviewData | null;
  onSelectSymbol: (symbol: string) => void;
}

type ContextMode = 'STOCK' | 'MARKET_OVERVIEW' | 'NONE';

interface ChatMessageItem {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestampUtc: string;
  model?: string;
  attachedSymbol?: string | null;
  attachedContextType?: AiResearchQueryResponse['attachedContextType'];
  webSearchQueries?: string[];
  groundingSources?: AiGroundingSource[];
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 bg-slate-100 border border-slate-200 rounded font-mono text-[11px] text-slate-800"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function StructuredAnswerBody({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: Array<{ ordered: boolean; content: string }> = [];

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    const isOrdered = listItems[0].ordered;
    const Tag = isOrdered ? 'ol' : 'ul';
    blocks.push(
      <Tag
        key={`${keyPrefix}-list`}
        className={`space-y-1.5 pl-4 text-xs leading-relaxed text-slate-700 ${
          isOrdered ? 'list-decimal' : 'list-disc'
        }`}
      >
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInlineMarkdown(item.content)}</li>
        ))}
      </Tag>
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(`b-${idx}`);
      return;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList(`h-${idx}`);
      blocks.push(
        <h4 key={`h-${idx}`} className="text-xs font-semibold text-slate-900 pt-1.5">
          {renderInlineMarkdown(headingMatch[2])}
        </h4>
      );
      return;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listItems.length > 0 && listItems[0].ordered) {
        flushList(`ul-${idx}`);
      }
      listItems.push({ ordered: false, content: ulMatch[1] });
      return;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listItems.length > 0 && !listItems[0].ordered) {
        flushList(`ol-${idx}`);
      }
      listItems.push({ ordered: true, content: olMatch[1] });
      return;
    }

    flushList(`p-${idx}`);
    blocks.push(
      <p key={`p-${idx}`} className="text-xs leading-relaxed text-slate-700">
        {renderInlineMarkdown(line)}
      </p>
    );
  });

  flushList('end');
  return <div className="space-y-2">{blocks}</div>;
}

function formatSourceDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const AiResearchDeskView: React.FC<AiResearchDeskViewProps> = ({
  initialSymbol = '',
  overview,
  onSelectSymbol,
}) => {
  const cleanedInitial = initialSymbol.trim().toUpperCase();
  const [contextMode, setContextMode] = useState<ContextMode>(
    cleanedInitial ? 'STOCK' : 'MARKET_OVERVIEW'
  );
  const [symbolInput, setSymbolInput] = useState<string>(cleanedInitial);
  const [attachedSymbol, setAttachedSymbol] = useState<string>(cleanedInitial);
  const [symbolMatches, setSymbolMatches] = useState<StockSuggestionItem[]>([]);
  const [attachedSnapshot, setAttachedSnapshot] = useState<ScreenerRow | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const [queryInput, setQueryInput] = useState('');
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useAppLanguage();
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const nextSym = initialSymbol.trim().toUpperCase();
    if (nextSym && nextSym !== attachedSymbol && messages.length === 0) {
      setSymbolInput(nextSym);
      setAttachedSymbol(nextSym);
      setContextMode('STOCK');
    }
  }, [initialSymbol, attachedSymbol, messages.length]);

  useEffect(() => {
    if (contextMode !== 'STOCK' || !attachedSymbol) {
      setAttachedSnapshot(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/screener?q=${encodeURIComponent(attachedSymbol)}&limit=5`, {
      signal: controller.signal,
    })
      .then((r) => parseOptionalJsonSafe<{ rows?: ScreenerRow[] }>(r))
      .then((json) => {
        if (controller.signal.aborted || !json?.rows) return;
        const exact = json.rows.find((row) => row.symbol === attachedSymbol) ?? null;
        setAttachedSnapshot(exact);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAttachedSnapshot(null);
      });
    return () => {
      controller.abort();
    };
  }, [contextMode, attachedSymbol]);

  useEffect(() => {
    if (contextMode !== 'STOCK' || !dropdownOpen) return;
    const q = symbolInput.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(
        `/api/stocks/suggest?q=${encodeURIComponent(q)}&limit=8&allowEmpty=1`,
        { signal: controller.signal }
      )
        .then((r) => parseOptionalJsonSafe<{ suggestions?: StockSuggestionItem[] }>(r))
        .then((json) => {
          if (!controller.signal.aborted && json?.suggestions) {
            setSymbolMatches(json.suggestions);
          }
        })
        .catch(() => {});
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [contextMode, symbolInput, dropdownOpen]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, loading]);

  const quickPrompts = useMemo(() => {
    if (contextMode === 'STOCK' && attachedSymbol) {
      if (language === 'hi') {
        return [
          `${attachedSymbol} के ताज़ा तिमाही नतीजे (Q-Results), मुनाफा मार्जिन और आगे का बिज़नेस आउटलुक क्या है?`,
          `${attachedSymbol} की हालिया NSE/BSE कॉर्पोरेट घोषणाएं, ऑर्डर विन, बल्क डील्स और रिस्क क्या हैं?`,
          `${attachedSymbol} का हमारे EOD डिलीवरी/RVOL डेटा और सेक्टर न्यूज़ के साथ पूरा स्विंग विश्लेषण बताएं।`,
        ];
      }
      if (language === 'hinglish') {
        return [
          `${attachedSymbol} ke latest quarterly results, profit margin aur aage ka business outlook kya hai?`,
          `${attachedSymbol} ki haal ki NSE/BSE corporate announcements, order wins, bulk deals aur risks kya hain?`,
          `${attachedSymbol} ka hamare EOD delivery/RVOL setup aur current sector news ke sath complete analysis batayein.`,
        ];
      }
      return [
        `What are the latest quarterly financial results, guidance, and margin trends for ${attachedSymbol}?`,
        `Summarize recent NSE/BSE corporate announcements, order wins, bulk deals, and regulatory risks for ${attachedSymbol}.`,
        `Evaluate ${attachedSymbol} combining our local EOD delivery/RVOL setup with current sector news and peer valuation.`,
      ];
    }
    if (language === 'hi') {
      return [
        'अभी भारतीय शेयर बाज़ार (NIFTY 50, RBI नीति, FII/DII फ्लो और सेक्टर रोटेशन) के मुख्य कारण क्या हैं?',
        'ताज़ा आर्थिक खबरों के हिसाब से इस हफ्ते किन भारतीय सेक्टर्स में बड़ा फायदा या कैपएक्स ग्रोथ है?',
        'मिड-कैप और स्मॉल-कैप स्टॉक्स पर असर डालने वाली हालिया SEBI या RBI घोषणाएं संक्षेप में बताएं।',
      ];
    }
    if (language === 'hinglish') {
      return [
        'Abhi Indian stock market (NIFTY 50, RBI policy, FII/DII flow aur sector rotation) ke main drivers kya hain?',
        'Taaza financial news ke hisab se is hafte kin Indian sectors mein naye policy, capex ya earnings catalysts hain?',
        'Mid-cap aur small-cap stocks par asar daalne wali recent SEBI, RBI ya macro news short mein samjhayein.',
      ];
    }
    return [
      'What are the key drivers for Indian equities (NIFTY 50, RBI policy, FII/DII flows, and sector rotation) right now?',
      'Which Indian equity sectors have fresh policy, capex, or earnings catalysts this week according to current financial news?',
      'Summarize recent SEBI, RBI, or macro developments affecting Indian mid-cap and small-cap stocks.',
    ];
  }, [contextMode, attachedSymbol, language]);

  const handleSelectStockMatch = (sym: string) => {
    const cleaned = sym.trim().toUpperCase();
    setSymbolInput(cleaned);
    setAttachedSymbol(cleaned);
    setContextMode('STOCK');
    setDropdownOpen(false);
  };

  const handleSubmitQuery = async (overrideQuery?: string) => {
    const text = (overrideQuery ?? queryInput).trim();
    if (!text || loading) return;

    const targetSym =
      contextMode === 'STOCK'
        ? (symbolInput.trim() || attachedSymbol).toUpperCase()
        : undefined;

    if (contextMode === 'STOCK' && targetSym && targetSym !== attachedSymbol) {
      setAttachedSymbol(targetSym);
    }

    const userMessage: ChatMessageItem = {
      id: `user-${Date.now()}`,
      role: 'user',
      text,
      timestampUtc: new Date().toISOString(),
      attachedSymbol: targetSym || null,
      attachedContextType: contextMode,
    };

    const historyPayload: AiResearchChatTurn[] = messages.slice(-8).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    setMessages((prev) => [...prev, userMessage]);
    if (!overrideQuery) setQueryInput('');
    setLoading(true);
    setError(null);

    try {
      const res = await authFetch('/api/ai/research-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: text,
          symbol: targetSym,
          attachMarketOverview: contextMode === 'MARKET_OVERVIEW',
          history: historyPayload,
          language,
        }),
      });
      const data = await parseJsonResponseSafe<AiResearchQueryResponse>(res);
      const modelMessage: ChatMessageItem = {
        id: `model-${Date.now()}`,
        role: 'model',
        text: data.answer,
        timestampUtc: data.generatedAtUtc,
        model: data.model,
        attachedSymbol: data.attachedSymbol,
        attachedContextType: data.attachedContextType,
        webSearchQueries: data.webSearchQueries,
        groundingSources: data.groundingSources,
      };
      setMessages((prev) => [...prev, modelMessage]);
    } catch (err) {
      setError((err as Error).message || 'Failed to run search-grounded AI research.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetThread = () => {
    setMessages([]);
    setError(null);
  };

  return (
    <div className="space-y-5">
      {/* Header & Grounding Context Controls */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-700 shrink-0" />
              <h2 className="text-base font-bold text-slate-900">
                AI Market &amp; Stock Research Desk
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-medium bg-blue-50 text-blue-700 border border-blue-200 rounded">
                <Globe className="w-3 h-3" />
                Google Search Grounded
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Ask live market, earnings, filing, or macro questions powered by{' '}
              <span className="font-mono text-slate-700">gemini-4-hydrogen</span> with real-time
              Google Search citations and optional NSE pipeline context.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            <div
              role="group"
              aria-label="AI Research Language"
              className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-md"
            >
              {APP_LANGUAGE_OPTIONS.map((opt) => {
                const active = language === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLanguage(opt.id)}
                    aria-pressed={active}
                    className={`px-2 py-1 text-xs font-medium rounded transition-colors ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={handleResetThread}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{language === 'hi' ? 'नई चैट' : language === 'hinglish' ? 'Nayi Chat' : 'New Thread'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Context Selector Bar */}
        <div className="pt-3 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-500 mr-1">
              Pipeline Context:
            </span>
            {(
              [
                { key: 'STOCK', label: 'NSE Stock + Search' },
                { key: 'MARKET_OVERVIEW', label: 'Market Overview + Search' },
                { key: 'NONE', label: 'Web Search Only' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setContextMode(opt.key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                  contextMode === opt.key
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {contextMode === 'STOCK' && (
            <div className="relative flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={symbolInput}
                  onFocus={() => setDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setDropdownOpen(false), 160)}
                  onChange={(e) => {
                    const v = e.target.value.toUpperCase();
                    setSymbolInput(v);
                    setAttachedSymbol(v.trim());
                    setDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const cleaned = symbolInput.trim().toUpperCase();
                      const exactMatch = symbolMatches.find((m) => m.symbol === cleaned);
                      const resolved =
                        exactMatch?.symbol ||
                        (cleaned.includes(' ') && symbolMatches[0]?.symbol) ||
                        cleaned;
                      handleSelectStockMatch(resolved);
                    }
                  }}
                  placeholder="Symbol or company (e.g. TCS)"
                  aria-label="NSE Symbol or company name for AI context"
                  className="w-56 pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                {dropdownOpen && symbolMatches.length > 0 && (
                  <div className="absolute left-0 mt-1 w-80 max-w-[90vw] max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg z-30 divide-y divide-slate-100">
                    {symbolMatches.map((row) => (
                      <button
                        key={row.symbol}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectStockMatch(row.symbol);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono font-semibold text-slate-900 shrink-0">
                              {row.symbol}
                            </span>
                            {row.providerSector && (
                              <span className="text-[11px] text-slate-400 truncate">
                                {row.providerSector}
                              </span>
                            )}
                          </div>
                          {row.companyName && (
                            <div className="text-[11px] text-slate-600 truncate mt-0.5">
                              {row.companyName}
                            </div>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-slate-600 tabular-nums shrink-0">
                          ₹{row.closePrice.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {attachedSnapshot ? (
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1 text-slate-700 tabular-nums">
                  <span className="font-semibold text-slate-900">
                    ₹{attachedSnapshot.closePrice.toFixed(2)}
                  </span>
                  <span>
                    Deliv{' '}
                    {attachedSnapshot.delivPer !== null
                      ? `${attachedSnapshot.delivPer.toFixed(1)}%`
                      : '—'}
                  </span>
                  <span>
                    RVOL{' '}
                    {attachedSnapshot.rvol !== null
                      ? `${attachedSnapshot.rvol.toFixed(2)}x`
                      : '—'}
                  </span>
                  <span className="text-blue-700">{attachedSnapshot.swingTier}</span>
                  <button
                    type="button"
                    onClick={() => onSelectSymbol(attachedSnapshot.symbol)}
                    className="inline-flex items-center gap-0.5 text-blue-700 hover:underline font-sans font-medium"
                  >
                    <Activity className="w-3 h-3" />
                    Deep-Dive
                  </button>
                </div>
              ) : attachedSymbol ? (
                <span className="text-[11px] text-slate-500">
                  Will search web for <span className="font-mono font-semibold">{attachedSymbol}</span>
                </span>
              ) : null}
            </div>
          )}

          {contextMode === 'MARKET_OVERVIEW' && overview && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1 text-slate-700 tabular-nums">
              <TrendingUp className="w-3.5 h-3.5 text-blue-700" />
              <span>EOD {overview.latestSessionDate}</span>
              <span>· {overview.marketSentiment.status} ({overview.marketSentiment.score}/100)</span>
              <span>· T1 Ready: {overview.funnel.tier1ReadyCount}</span>
            </div>
          )}
        </div>
      </section>

      {/* Conversation Container */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
        <div className="p-5 space-y-4 min-h-[340px] max-h-[64vh] overflow-y-auto">
          {messages.length === 0 ? (
            <div className="py-4 space-y-4">
              <div className="text-xs text-slate-600 max-w-2xl leading-relaxed">
                {language === 'hi'
                  ? 'किसी भी NSE स्टॉक, तिमाही नतीजों, कॉर्पोरेट घोषणाओं, SEBI/RBI न्यूज़ या सेक्टर के बारे में सवाल पूछें। जवाब Google Search के लाइव डेटा और हमारे लोकल पाइपलाइन से मिलकर हिंदी में मिलेगा।'
                  : language === 'hinglish'
                    ? 'Kisi bhi NSE stock, quarterly results, corporate filings, SEBI/RBI news ya sector ke baare mein sawal poochein. Jawab live Google Search aur hamare local pipeline data ko milakar Hinglish mein milega.'
                    : 'Ask any question about NSE stocks, quarterly earnings, corporate filings, SEBI/RBI announcements, or sector catalysts. Responses automatically invoke live Google Search grounding and cite external source links.'}
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  {language === 'hi'
                    ? 'तैयार सवाल (क्लिक करें)'
                    : language === 'hinglish'
                      ? 'Ready Questions (Click Karein)'
                      : 'Suggested Research Prompts'}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {quickPrompts.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={loading}
                      onClick={() => void handleSubmitQuery(prompt)}
                      className="text-left p-3 rounded-md border border-slate-200 bg-slate-50/70 hover:bg-blue-50/50 hover:border-blue-300 text-xs text-slate-800 leading-relaxed transition-colors disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg p-4 border ${
                  msg.role === 'user'
                    ? 'bg-slate-900 text-white border-slate-900 ml-auto max-w-3xl'
                    : 'bg-slate-50/60 text-slate-900 border-slate-200'
                }`}
              >
                {msg.role === 'user' ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-300">
                      <span>YOUR RESEARCH QUERY</span>
                      {msg.attachedSymbol && <span>Context: {msg.attachedSymbol}</span>}
                    </div>
                    <p className="text-xs leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/80 text-[11px] font-mono text-slate-500">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                          <Sparkles className="w-3 h-3" />
                          {msg.model || 'gemini-4-hydrogen'}
                        </span>
                        <span>· Google Search Grounded</span>
                        {msg.attachedContextType === 'STOCK' && msg.attachedSymbol && (
                          <span className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-slate-700">
                            NSE Pipeline: {msg.attachedSymbol}
                          </span>
                        )}
                        {msg.attachedContextType === 'MARKET_OVERVIEW' && (
                          <span className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-slate-700">
                            NSE Market Overview
                          </span>
                        )}
                      </div>
                      <span>{new Date(msg.timestampUtc).toLocaleTimeString()}</span>
                    </div>

                    <StructuredAnswerBody text={msg.text} />

                    {msg.webSearchQueries && msg.webSearchQueries.length > 0 && (
                      <div className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-500 font-medium">Search queries:</span>
                        {msg.webSearchQueries.map((q, qIdx) => (
                          <span
                            key={qIdx}
                            className="px-2 py-0.5 bg-white border border-slate-200 rounded font-mono text-[10px] text-slate-600"
                          >
                            {q}
                          </span>
                        ))}
                      </div>
                    )}

                    {msg.groundingSources && msg.groundingSources.length > 0 && (
                      <div className="pt-2 border-t border-slate-200/70 space-y-1.5 text-xs">
                        <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
                          <Globe className="w-3 h-3 text-blue-700" />
                          <span>Google Search Sources ({msg.groundingSources.length})</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {msg.groundingSources.map((src, sIdx) => (
                            <a
                              key={`${src.url}-${sIdx}`}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-slate-200 hover:border-blue-400 hover:text-blue-700 rounded text-[11px] text-slate-700 transition-colors max-w-full"
                            >
                              <span className="truncate max-w-[260px]">{src.title}</span>
                              <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                ({formatSourceDomain(src.url)})
                              </span>
                              <ExternalLink className="w-3 h-3 shrink-0 text-blue-700" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}

          {loading && (
            <div className="p-4 rounded-lg border border-blue-200 bg-blue-50/40 text-xs text-blue-800 flex items-center gap-2">
              <Sparkles className="w-4 h-4 animate-pulse shrink-0" />
              <span>Searching Google &amp; synthesizing grounded NSE research...</span>
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-700" />
              <div>
                <div className="font-semibold">AI Research Request Failed</div>
                <div className="mt-0.5">{error}</div>
              </div>
            </div>
          )}

          <div ref={threadEndRef} />
        </div>

        {/* Prompt Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmitQuery();
          }}
          className="p-4 bg-slate-50 border-t border-slate-200 space-y-2"
        >
          <div className="flex flex-col sm:flex-row gap-2.5">
            <textarea
              rows={2}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmitQuery();
                }
              }}
              placeholder={
                contextMode === 'STOCK' && attachedSymbol
                  ? `Ask about ${attachedSymbol}'s latest results, corporate filings, sector catalysts, or valuation...`
                  : 'Ask about Indian stock news, quarterly earnings, RBI/SEBI updates, or sector trends...'
              }
              aria-label="AI research question"
              className="flex-1 bg-white border border-slate-300 rounded-md px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 resize-none"
            />
            <button
              type="submit"
              disabled={loading || !queryInput.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors shrink-0 sm:self-end min-h-[40px]"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{loading ? 'Searching...' : 'Ask Gemini'}</span>
            </button>
          </div>
          <div className="text-[11px] text-slate-500">
            Research assistant only — verify all corporate filings and numbers independently before trading.
          </div>
        </form>
      </section>
    </div>
  );
};
