export type AgentOpsAlertKind =
  | 'WORKER_UNAVAILABLE'
  | 'SQL_WRITE_FAILURE'
  | 'SQL_HYDRATION_FAILURE'
  | 'MISSED_CYCLE_STALL'
  | 'CATCHUP_FAILURE';

export interface AgentOpsAlertPayload {
  worker: string;
  kind: AgentOpsAlertKind;
  reasonCode: string;
  summary: string;
  occurredAtUtc?: string;
}

export interface AgentOpsAlertResult {
  sent: boolean;
  throttled: boolean;
  skippedReason?: 'THROTTLED' | 'RETRY_BACKOFF' | 'IN_FLIGHT' | 'UNCONFIGURED' | 'SEND_FAILED';
}

export interface AgentOpsAlertSenderInput {
  token: string;
  chatId: string;
  text: string;
  timeoutMs: number;
}

export interface AgentOpsAlertDeps {
  throttleMs?: number;
  retryBackoffMs?: number;
  unavailableThreshold?: number;
  timeoutMs?: number;
  getEnv?: () => { token?: string; chatId?: string };
  now?: () => number;
  sender?: (input: AgentOpsAlertSenderInput) => Promise<boolean>;
  logger?: Pick<Console, 'warn'>;
}

export const DEFAULT_OPS_ALERT_THROTTLE_MS = 60 * 60_000;
export const DEFAULT_OPS_ALERT_RETRY_BACKOFF_MS = 30_000;
export const DEFAULT_UNAVAILABLE_ALERT_THRESHOLD = 2;
const DEFAULT_SEND_TIMEOUT_MS = 8_000;
const TELEGRAM_RETRY_DELAY_MS = 500;

export function sanitizeOpsAlertText(input: string, maxLen = 220): string {
  const cleaned = String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/bot\d+:[A-Za-z0-9_-]+/gi, 'bot[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|passwd|pwd|secret|token|apikey|api_key)\s*[=:]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[SQL_URI_REDACTED]')
    .replace(/\/cloudsql\/[^\s]+/gi, '[SQL_SOCKET_REDACTED]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3)}...`;
}

interface InternalSendOutcome {
  ok: boolean;
  detail?: string;
}

async function sendTelegramOnce(input: AgentOpsAlertSenderInput): Promise<{
  ok: boolean;
  retryable: boolean;
  detail?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${input.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: input.chatId,
        text: input.text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    if (res.ok) return { ok: true, retryable: false };
    const status = res.status;
    const retryable = status === 429 || status >= 500;
    return { ok: false, retryable, detail: `http_${status}` };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      retryable: true,
      detail: isAbort ? 'timeout' : 'network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function defaultTelegramOpsSenderWithDetail(
  input: AgentOpsAlertSenderInput,
): Promise<InternalSendOutcome> {
  const first = await sendTelegramOnce(input);
  if (first.ok || !first.retryable) {
    return { ok: first.ok, detail: first.detail };
  }
  await new Promise((resolve) => setTimeout(resolve, TELEGRAM_RETRY_DELAY_MS));
  const second = await sendTelegramOnce(input);
  return { ok: second.ok, detail: second.detail };
}

export function createAgentOpsAlertEmitter(deps: AgentOpsAlertDeps = {}) {
  const throttleMs =
    typeof deps.throttleMs === 'number' && Number.isFinite(deps.throttleMs) && deps.throttleMs >= 0
      ? deps.throttleMs
      : DEFAULT_OPS_ALERT_THROTTLE_MS;
  const retryBackoffMs =
    typeof deps.retryBackoffMs === 'number' && Number.isFinite(deps.retryBackoffMs) && deps.retryBackoffMs >= 0
      ? deps.retryBackoffMs
      : DEFAULT_OPS_ALERT_RETRY_BACKOFF_MS;
  const unavailableThreshold =
    typeof deps.unavailableThreshold === 'number' &&
    Number.isInteger(deps.unavailableThreshold) &&
    deps.unavailableThreshold >= 1
      ? deps.unavailableThreshold
      : DEFAULT_UNAVAILABLE_ALERT_THRESHOLD;
  const timeoutMs =
    typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? deps.timeoutMs
      : DEFAULT_SEND_TIMEOUT_MS;
  const getEnv =
    deps.getEnv ??
    (() => ({
      token: process.env.TELEGRAM_BOT_TOKEN?.trim(),
      chatId: process.env.TELEGRAM_CHAT_ID?.trim(),
    }));
  const now = deps.now ?? (() => Date.now());
  const customSender = deps.sender;
  const logger = deps.logger ?? console;

  const lastAlertAtMsByKey = new Map<string, number>();
  const lastFailedAttemptAtMsByKey = new Map<string, number>();
  const inFlightKeys = new Set<string>();
  const consecutiveUnavailableByWorker = new Map<string, number>();

  function buildKey(worker: string, reasonCode: string): string {
    return `${sanitizeOpsAlertText(worker, 64).toLowerCase()}:${sanitizeOpsAlertText(reasonCode, 64).toUpperCase()}`;
  }

  async function emitAlert(payload: AgentOpsAlertPayload): Promise<AgentOpsAlertResult> {
    const worker = sanitizeOpsAlertText(payload.worker, 64) || 'unknown_worker';
    const reasonCode = sanitizeOpsAlertText(payload.reasonCode, 64) || payload.kind;
    const summary = sanitizeOpsAlertText(payload.summary, 240);
    const key = buildKey(worker, reasonCode);
    const nowMs = now();

    const lastSentMs = lastAlertAtMsByKey.get(key);
    if (lastSentMs !== undefined && nowMs - lastSentMs < throttleMs) {
      return { sent: false, throttled: true, skippedReason: 'THROTTLED' };
    }
    const lastFailedMs = lastFailedAttemptAtMsByKey.get(key);
    if (lastFailedMs !== undefined && nowMs - lastFailedMs < retryBackoffMs) {
      return { sent: false, throttled: true, skippedReason: 'RETRY_BACKOFF' };
    }
    if (inFlightKeys.has(key)) {
      return { sent: false, throttled: true, skippedReason: 'IN_FLIGHT' };
    }

    const { token, chatId } = getEnv();
    const cleanToken = token?.trim() ?? '';
    const cleanChatId = chatId?.trim() ?? '';
    if (!cleanToken || !cleanChatId) {
      lastFailedAttemptAtMsByKey.set(key, nowMs);
      logger.warn(
        `[AIMI ops alert skipped: unconfigured] worker=${worker} kind=${payload.kind} reason=${reasonCode}`,
      );
      return { sent: false, throttled: false, skippedReason: 'UNCONFIGURED' };
    }

    const timestamp = payload.occurredAtUtc ?? new Date(nowMs).toISOString();
    const text = [
      `[AIMI OPS ALERT] ${payload.kind}`,
      `Worker: ${worker}`,
      `Reason: ${reasonCode}`,
      `Detail: ${summary}`,
      `Time: ${timestamp}`,
    ].join('\n');

    inFlightKeys.add(key);
    try {
      const outcome: InternalSendOutcome = customSender
        ? { ok: await customSender({ token: cleanToken, chatId: cleanChatId, text, timeoutMs }) }
        : await defaultTelegramOpsSenderWithDetail({ token: cleanToken, chatId: cleanChatId, text, timeoutMs });
      if (!outcome.ok) {
        lastFailedAttemptAtMsByKey.set(key, now());
        const detailSuffix = outcome.detail ? ` detail=${outcome.detail}` : '';
        logger.warn(
          `[AIMI ops alert send failed] worker=${worker} kind=${payload.kind} reason=${reasonCode}${detailSuffix}`,
        );
        return { sent: false, throttled: false, skippedReason: 'SEND_FAILED' };
      }
      lastAlertAtMsByKey.set(key, now());
      lastFailedAttemptAtMsByKey.delete(key);
      return { sent: true, throttled: false };
    } catch {
      lastFailedAttemptAtMsByKey.set(key, now());
      logger.warn(
        `[AIMI ops alert send failed] worker=${worker} kind=${payload.kind} reason=${reasonCode} detail=sender_exception`,
      );
      return { sent: false, throttled: false, skippedReason: 'SEND_FAILED' };
    } finally {
      inFlightKeys.delete(key);
    }
  }

  async function recordWorkerOutcome(params: {
    worker: string;
    status: string;
    reasonCode?: string;
    summary?: string;
  }): Promise<AgentOpsAlertResult | null> {
    const workerKey = sanitizeOpsAlertText(params.worker, 64).toLowerCase();
    const normalizedStatus = String(params.status ?? '').trim().toUpperCase();

    if (normalizedStatus === 'UNAVAILABLE' || normalizedStatus === 'ERROR') {
      const count = (consecutiveUnavailableByWorker.get(workerKey) ?? 0) + 1;
      consecutiveUnavailableByWorker.set(workerKey, count);
      if (count >= unavailableThreshold) {
        return emitAlert({
          worker: params.worker,
          kind: 'WORKER_UNAVAILABLE',
          reasonCode: params.reasonCode ?? normalizedStatus,
          summary:
            params.summary ??
            `${params.worker} reported ${normalizedStatus} ${count} consecutive times.`,
        });
      }
      return null;
    }

    consecutiveUnavailableByWorker.delete(workerKey);
    return null;
  }

  function getConsecutiveUnavailableCount(worker: string): number {
    return consecutiveUnavailableByWorker.get(sanitizeOpsAlertText(worker, 64).toLowerCase()) ?? 0;
  }

  return {
    emitAlert,
    recordWorkerOutcome,
    getConsecutiveUnavailableCount,
  };
}

export const agentOpsAlert = createAgentOpsAlertEmitter();
