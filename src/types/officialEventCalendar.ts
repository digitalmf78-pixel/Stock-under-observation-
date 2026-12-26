export type OfficialEventType =
  | 'RESULTS'
  | 'BOARD_MEETING'
  | 'AGM'
  | 'EGM'
  | 'DIVIDEND'
  | 'RECORD_DATE'
  | 'BONUS'
  | 'STOCK_SPLIT'
  | 'BUYBACK';

export interface OfficialUpcomingEvent {
  id: string;
  symbol: string | null;
  companyName: string;
  eventDate: string;
  eventType: OfficialEventType;
  headline: string;
  detail: string | null;
  source: string;
  sources: string[];
  sourceUrl: string | null;
  publishedDate: string | null;
  verifiedAtUtc: string | null;
  stale: boolean;
}

export interface OfficialEventCalendarResponse {
  asOfDate: string;
  windowStartDate: string;
  windowEndDate: string;
  fetchedAtUtc: string | null;
  status: 'OK' | 'PARTIAL' | 'STALE' | 'DATA NOT AVAILABLE';
  total: number;
  sources: Array<{
    name: 'NSE' | 'BSE' | 'RESULT_DATE_CACHE';
    status: 'OK' | 'UNAVAILABLE' | 'CACHE';
    itemCount: number;
  }>;
  companyWebsiteSourceAvailable: false;
  note: string;
  items: OfficialUpcomingEvent[];
}
