export interface TelegramEntryAlertPayload {
  symbol: string;
  setupType: string;
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  target1: number;
  target2?: number | null;
  source: string;
  sessionDate?: string;
  radarDetectedDate?: string;
}

const sentAlertKeys = new Set<string>();

export function resetTelegramAlertsDedupForTesting(): void {
  sentAlertKeys.clear();
}

/**
 * Sends an optional free Telegram Bot alert when a stock transitions strictly
 * from OBSERVING -> ENTRY_TRIGGERED.
 * Gated strictly on TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID environment variables.
 * Skips silently with zero errors or log spam if env vars are missing or if fetch fails.
 */
export async function sendEntryTriggeredTelegramAlert(
  payload: TelegramEntryAlertPayload
): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();

  if (!token || !chatId) {
    return false;
  }

  const symbol = payload.symbol.trim().toUpperCase();
  const sessionDate = (
    payload.sessionDate ||
    payload.radarDetectedDate ||
    new Date().toISOString().slice(0, 10)
  ).trim();
  const setupType = payload.setupType.trim().toUpperCase();
  const dedupKey = `${symbol}_${sessionDate}_${setupType}_ENTRY_TRIGGERED`;

  if (sentAlertKeys.has(dedupKey)) {
    return false; // Already sent for this transition
  }

  const text = [
    `🎯 *ENTRY TRIGGERED ALERT (NSE V8)*`,
    `• *Symbol:* \`${symbol}\``,
    `• *Transition:* \`OBSERVING -> ENTRY_TRIGGERED\``,
    `• *Setup Type:* \`${payload.setupType}\``,
    `• *Trigger Price:* ₹${payload.triggerPrice.toFixed(2)}`,
    `• *Entry Zone:* ₹${payload.entryZoneLow.toFixed(2)} – ₹${payload.entryZoneHigh.toFixed(2)}`,
    `• *Stop-Loss:* ₹${payload.stopLoss.toFixed(2)}`,
    `• *Target 1:* ₹${payload.target1.toFixed(2)}`,
    payload.target2 ? `• *Target 2:* ₹${payload.target2.toFixed(2)}` : '',
    `• *Source:* \`${payload.source}\``,
  ]
    .filter(Boolean)
    .join('\n');

  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'Markdown',
      }),
      signal: controller.signal,
    });

    if (res.ok) {
      sentAlertKeys.add(dedupKey);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[telegramAlerts] Entry alert send failed for ${symbol}: ${(err as Error)?.message ?? err}`);
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

export interface TelegramBrainDigestPayload {
  sessionDate: string;
  marketRegime: string;
  summaryText: string;
  anomalyCount: number;
}

/**
 * Sends a single deduplicated EOD Silent Brain digest per sessionDate.
 * Gated strictly on TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID environment variables.
 */
export async function sendBrainDailyDigestTelegramAlert(
  payload: TelegramBrainDigestPayload
): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();

  if (!token || !chatId) {
    return false;
  }

  const sessionDate = (payload.sessionDate || '').trim();
  if (!sessionDate) return false;

  const dedupKey = `BRAIN_DIGEST_${sessionDate}`;
  if (sentAlertKeys.has(dedupKey)) {
    return false;
  }

  const text = [
    `🧠 EOD AI BRAIN BRIEF (${sessionDate})`,
    `• Regime: ${payload.marketRegime}`,
    `• Anomalies: ${payload.anomalyCount}`,
    '',
    payload.summaryText.slice(0, 1200),
  ].join('\n');

  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
      signal: controller.signal,
    });

    if (res.ok) {
      sentAlertKeys.add(dedupKey);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[telegramAlerts] Brain digest send failed for ${sessionDate}: ${(err as Error)?.message ?? err}`);
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

