import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Database,
  Globe,
  RefreshCw,
  Send,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { AiGroundingSource } from '../types/trading';
import { parseJsonResponseSafe } from '../utils/safeJsonFetch';
import { authFetch } from '../utils/authClient';

type CitationBadge = 'SCANNER_DATA' | 'LOGBOOK_MEMORY' | 'LIVE_WEB';

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
  citations?: CitationBadge[];
  groundingSources?: AiGroundingSource[];
  sourceMode?: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  timestamp: string;
}

interface SetupEpisodicStat {
  setupType: string;
  totalObserved: number;
  triggeredCount: number;
  evaluatedCount: number;
  openCount: number;
  missedExpiredCount: number;
  invalidatedCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  t1HitCount: number;
  t2HitCount: number;
  slHitCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

interface SectorEpisodicStat {
  sector: string;
  totalObserved: number;
  triggeredCount: number;
  evaluatedCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

interface NewsRedFlagPattern {
  pattern: string;
  count: number;
  examples: string[];
  lastSeenDate: string;
}

interface AgentMemoryState {
  lastUpdatedUtc: string;
  windowStartDate: string | null;
  windowEndDate: string | null;
  marketRegime: string | null;
  totalLogbookEntriesAnalyzed: number;
  triggeredCount: number;
  evaluatedCount: number;
  overallWinRatePct: number | null;
  overallAvgReturnPct: number | null;
  setupStats: Record<string, SetupEpisodicStat>;
  sectorPerformance: Record<string, SectorEpisodicStat>;
  newsRedFlags: NewsRedFlagPattern[];
  keyLessons: string[];
  recentFailurePatterns: string[];
  hasGeminiKey?: boolean;
}

interface AdvisorChatApiResponse {
  answer: string;
  sourceMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  citations: CitationBadge[];
  groundingSources: AiGroundingSource[];
  webSearchQueries: string[];
  scannerDataTimestamp: string;
  hasGeminiKey: boolean;
  webGroundingRequested: boolean;
  webGroundingUsed: boolean;
  fallbackReason: string | null;
  model: string;
}

interface AiAdvisorPanelProps {
  selectedSymbol?: string;
}

function CitationPill({ citation }: { citation: CitationBadge }) {
  if (citation === 'LIVE_WEB') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-[10px] font-semibold text-cyan-800">
        <Globe className="h-3 w-3" />
        Live Web
      </span>
    );
  }
  if (citation === 'LOGBOOK_MEMORY') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
        <TrendingUp className="h-3 w-3" />
        Logbook Memory
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
      <Database className="h-3 w-3" />
      Scanner Data
    </span>
  );
}

const STARTER_PROMPTS = [
  'Aaj ke top setups?',
  'Logbook se best strategy?',
  'Sector rotation overview',
];

export const AiAdvisorPanel: React.FC<AiAdvisorPanelProps> = ({ selectedSymbol }) => {
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      role: 'model',
      text: 'Namaste! Main aapka Free AI Trading Advisor hoon. Main sirf aapke verified Swing Radar, 21-session Radar Logbook, fundamentals, heavyweight-damped sector rotation aur bulk/block deals data par based guidance deta hoon. Missing metrics hamesha UNAVAILABLE mark honge — zero fabrication.',
      citations: ['SCANNER_DATA', 'LOGBOOK_MEMORY'],
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);
  const [promptInput, setPromptInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [useWebGrounding, setUseWebGrounding] = useState(false);
  const [memory, setMemory] = useState<AgentMemoryState | null>(null);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<'chat' | 'memory'>('chat');
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const fetchMemory = async () => {
    try {
      setMemoryError(null);
      const res = await authFetch('/api/advisor/memory');
      const json = await parseJsonResponseSafe<AgentMemoryState>(res);
      setMemory(json);
    } catch (err) {
      setMemoryError((err as Error).message || 'Could not load episodic strategy memory.');
    }
  };

  useEffect(() => {
    void fetchMemory();
  }, []);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const handleSend = async (queryText?: string) => {
    const textToSend = (queryText !== undefined ? queryText : promptInput).trim();
    if (!textToSend || loading) return;

    const userTurn: ChatTurn = {
      role: 'user',
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const nextHistory = [...messages, userTurn];
    setMessages(nextHistory);
    if (queryText === undefined) {
      setPromptInput('');
    }
    setLoading(true);

    try {
      const res = await authFetch('/api/advisor/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          prompt: textToSend,
          useWebGrounding,
          symbol: selectedSymbol || undefined,
          history: nextHistory.slice(-8).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await parseJsonResponseSafe<AdvisorChatApiResponse>(res);

      const modelTurn: ChatTurn = {
        role: 'model',
        text: data.answer,
        citations: data.citations ?? ['SCANNER_DATA', 'LOGBOOK_MEMORY'],
        groundingSources: data.groundingSources ?? [],
        sourceMode: data.sourceMode,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages([...nextHistory, modelTurn]);
      void fetchMemory();
    } catch (err) {
      const errTurn: ChatTurn = {
        role: 'model',
        text: `Unable to reach the advisor endpoint: ${(err as Error).message}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages([...nextHistory, errTurn]);
    } finally {
      setLoading(false);
    }
  };

  const formatPct = (val: number | null | undefined) =>
    typeof val === 'number' && Number.isFinite(val) ? `${val}%` : 'UNAVAILABLE';

  const setupEntries = memory ? Object.values(memory.setupStats) : [];
  const sectorEntries = memory
    ? Object.values(memory.sectorPerformance)
        .sort((a, b) => b.evaluatedCount - a.evaluatedCount || b.totalObserved - a.totalObserved)
        .slice(0, 8)
    : [];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">AI Trading Advisor</h2>
            <p className="text-xs text-slate-500">
              Decision-support advisor grounded in NSE scanner data, 21-session logbook memory, and optional web search.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
          <button
            type="button"
            onClick={() => setActiveSubTab('chat')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeSubTab === 'chat'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Advisor Chat
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveSubTab('memory');
              void fetchMemory();
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeSubTab === 'memory'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Episodic Memory ({memory?.totalLogbookEntriesAnalyzed ?? 0})
          </button>
        </div>
      </div>

      {memory?.hasGeminiKey === false && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <strong>Deterministic Fallback Mode:</strong> Optional <code className="font-mono">GEMINI_API_KEY</code> is not configured in server environment secrets. You can still ask questions and view verified Scanner Data and Logbook Memory briefs right now.
          </div>
        </div>
      )}

      {memoryError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
          {memoryError}
        </div>
      )}

      {activeSubTab === 'chat' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
          {/* Sidebar */}
          <div className="space-y-4 lg:col-span-1">
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
                <Brain className="h-3.5 w-3.5 text-emerald-600" />
                Source Legend
              </h3>
              <div className="space-y-2 text-[11px] text-slate-600">
                <div className="space-y-1">
                  <CitationPill citation="SCANNER_DATA" />
                  <p>Verified EOD Bhavcopy, EMAs, Delivery %, RVOL, fundamentals & bulk deals.</p>
                </div>
                <div className="space-y-1">
                  <CitationPill citation="LOGBOOK_MEMORY" />
                  <p>Rolling 21-session setup win rates, sector performance & failure patterns.</p>
                </div>
                <div className="space-y-1">
                  <CitationPill citation="LIVE_WEB" />
                  <p>Optional live web search context (clearly separated from scanner numbers).</p>
                </div>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Quick Starter Prompts
              </h3>
              <div className="space-y-1.5">
                {STARTER_PROMPTS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    disabled={loading}
                    onClick={() => void handleSend(sp)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800 disabled:opacity-50"
                  >
                    {sp}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Chat Area */}
          <div className="flex h-[600px] flex-col rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-3">
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex max-w-3xl gap-2.5 ${
                    m.role === 'user' ? 'ml-auto flex-row-reverse' : 'mr-auto'
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${
                      m.role === 'user'
                        ? 'bg-slate-800 text-white'
                        : 'bg-emerald-600 text-white'
                    }`}
                  >
                    {m.role === 'user' ? 'U' : <Bot className="h-4 w-4" />}
                  </div>

                  <div
                    className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-900'
                    }`}
                  >
                    {m.role === 'model' && m.citations && m.citations.length > 0 && (
                      <div className="mb-2 flex flex-wrap items-center gap-1.5">
                        {m.citations.map((cit) => (
                          <CitationPill key={cit} citation={cit} />
                        ))}
                        {m.sourceMode === 'DETERMINISTIC_FALLBACK' && (
                          <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            Verified Fallback
                          </span>
                        )}
                      </div>
                    )}

                    <div className="whitespace-pre-wrap text-[13px]">{m.text}</div>

                    {m.groundingSources && m.groundingSources.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-200 pt-2">
                        <span className="flex items-center gap-1 text-[10px] font-semibold text-cyan-800">
                          <Globe className="h-3 w-3" /> Web Sources:
                        </span>
                        {m.groundingSources.map((src) => (
                          <a
                            key={src.url}
                            href={src.url}
                            target="_blank"
                            rel="noreferrer"
                            className="max-w-[200px] truncate rounded-md border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-[10px] font-medium text-cyan-800 hover:bg-cyan-100"
                          >
                            {src.title}
                          </a>
                        ))}
                      </div>
                    )}

                    <div
                      className={`mt-1.5 text-right text-[10px] ${
                        m.role === 'user' ? 'text-slate-300' : 'text-slate-400'
                      }`}
                    >
                      {m.timestamp}
                    </div>
                  </div>
                </div>
              ))}

              {loading && (
                <div className="mr-auto flex max-w-2xl gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                    Reading scanner snapshots and episodic logbook memory...
                  </div>
                </div>
              )}
              <div ref={chatBottomRef} />
            </div>

            <div className="space-y-2.5 rounded-b-xl border-t border-slate-200 bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={useWebGrounding}
                    onChange={(e) => setUseWebGrounding(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <Globe className="h-3.5 w-3.5 text-cyan-700" />
                  Include optional Live Web grounding
                </label>
                <span className="text-[11px] text-slate-500">
                  Research only · Never auto-executes trades
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder="Ask about setups, a symbol (e.g. TCS), logbook stats, or sector rotation..."
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={loading || !promptInput.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  Send
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">21-Session Entries Analyzed</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">
                {memory?.totalLogbookEntriesAnalyzed ?? 0}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Window: {memory?.windowStartDate ?? 'UNAVAILABLE'} → {memory?.windowEndDate ?? 'UNAVAILABLE'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Triggered Win Rate</div>
              <div className="mt-1 text-2xl font-bold text-emerald-700">
                {formatPct(memory?.overallWinRatePct)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Evaluated: {memory?.evaluatedCount ?? 0} · Avg Return: {formatPct(memory?.overallAvgReturnPct)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Last Updated</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {memory?.lastUpdatedUtc ? new Date(memory.lastUpdatedUtc).toLocaleString() : 'Not updated yet'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Regime: {memory?.marketRegime ?? 'UNAVAILABLE'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <TrendingUp className="h-4 w-4 text-emerald-600" />
                Setup Type Performance
              </h3>
              {setupEntries.length > 0 ? (
                <div className="space-y-2">
                  {setupEntries.map((st) => (
                    <div
                      key={st.setupType}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5"
                    >
                      <div>
                        <div className="text-xs font-bold text-slate-900">{st.setupType}</div>
                        <div className="text-[11px] text-slate-500">
                          Obs {st.totalObserved} · Trig {st.triggeredCount} · W {st.winCount} / L {st.lossCount} · Inv {st.invalidatedCount}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-bold text-emerald-700">
                          {formatPct(st.winRatePct)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Avg: {formatPct(st.avgReturnPct)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No setup statistics recorded yet.</p>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                Key Episodic Lessons
              </h3>
              <div className="space-y-2">
                {(memory?.keyLessons ?? []).map((lesson, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs text-slate-800"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600" />
                    <span>{lesson}</span>
                  </div>
                ))}
              </div>
              {memory?.newsRedFlags && memory.newsRedFlags.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-200 pt-2">
                  <div className="text-[11px] font-bold uppercase text-rose-700">
                    Tracked News / State Red Flags
                  </div>
                  {memory.newsRedFlags.slice(0, 4).map((rf) => (
                    <div
                      key={rf.pattern}
                      className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900"
                    >
                      <strong>{rf.pattern}</strong> ({rf.count}x) — {rf.examples.join(', ')}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {sectorEntries.length > 0 && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900">Sector Cohort Performance</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {sectorEntries.map((sec) => (
                  <div
                    key={sec.sector}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="truncate font-semibold text-slate-900">{sec.sector}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Win: <strong>{formatPct(sec.winRatePct)}</strong> (n={sec.evaluatedCount})
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
