/**
 * Maps an event publication timestamp to the first NSE session used for EOD event-study
 * measurement. NSE session dates must come from the validated exchange calendar.
 *
 * Conservative timing rule: pre-open events (up to 09:15 IST inclusive) may map to
 * that day's session; events published after 09:15 IST map to the next listed session.
 * This avoids attributing the pre-publication portion of an intraday candle to an event.
 * The function is observational only and must not feed live stock-selection gates.
 */
export interface EffectiveEventSessionResult {
  effectiveSessionDate: string | null;
  status: 'MAPPED' | 'NO_FUTURE_SESSION' | 'INVALID_TIMESTAMP' | 'INVALID_CALENDAR';
  publicationDateIst: string | null;
  publicationTimeIst: string | null;
  rule: 'PRE_OPEN_SAME_SESSION' | 'NEXT_SESSION' | null;
}

function isValidDate(value: string): boolean {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function toIstParts(timestamp: string): { date: string; time: string } | null {
  // Require a timezone designator; interpreting timezone-less dates depends on host settings.
  if (!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:\\d{2})$/i.test(timestamp)) {
    return null;
  }
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime())) return null;
  const ist = new Date(parsed.getTime() + 330 * 60_000);
  return { date: ist.toISOString().slice(0, 10), time: ist.toISOString().slice(11, 16) };
}

export function mapPublicationToEffectiveNseSession(
  publishedAt: string,
  tradingSessions: ReadonlyArray<string>
): EffectiveEventSessionResult {
  const parts = toIstParts(publishedAt);
  if (!parts) {
    return { effectiveSessionDate: null, status: 'INVALID_TIMESTAMP', publicationDateIst: null, publicationTimeIst: null, rule: null };
  }

  if (tradingSessions.some((date) => !isValidDate(date))) {
    return { effectiveSessionDate: null, status: 'INVALID_CALENDAR', publicationDateIst: parts.date, publicationTimeIst: parts.time, rule: null };
  }

  const sessions = [...new Set(tradingSessions)].sort();
  const isPreOpen = parts.time <= '09:15';
  const candidate = isPreOpen
    ? sessions.find((date) => date >= parts.date)
    : sessions.find((date) => date > parts.date);

  if (!candidate) {
    return {
      effectiveSessionDate: null,
      status: 'NO_FUTURE_SESSION',
      publicationDateIst: parts.date,
      publicationTimeIst: parts.time,
      rule: isPreOpen ? 'PRE_OPEN_SAME_SESSION' : 'NEXT_SESSION',
    };
  }

  return {
    effectiveSessionDate: candidate,
    status: 'MAPPED',
    publicationDateIst: parts.date,
    publicationTimeIst: parts.time,
    rule: isPreOpen ? 'PRE_OPEN_SAME_SESSION' : 'NEXT_SESSION',
  };
}
