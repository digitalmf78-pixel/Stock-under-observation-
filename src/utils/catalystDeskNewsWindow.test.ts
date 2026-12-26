import test from 'node:test';
import assert from 'node:assert/strict';
import type { StockLiveNewsItem } from '../types/trading.ts';
import {
  countOfficialAnnouncementsInLastSevenIstDates,
  filterStockNewsToLastSevenIstDates,
} from './catalystDeskNewsWindow.ts';

function item(id: string, dateIso: string, kind: StockLiveNewsItem['kind'], verificationStatus: StockLiveNewsItem['verificationStatus'] = 'SECONDARY_MEDIA', dateStatus: StockLiveNewsItem['dateStatus'] = 'VERIFIED'): StockLiveNewsItem {
  return {
    id, headline: id, source: 'Test', publishedAt: `${dateIso}T08:00:00Z`, dateIso,
    dateStatus, ageDays: 0, isFresh: true, url: 'https://example.com/news', kind,
    isRiskAlert: false, classification: 'NEUTRAL', verificationStatus, negatedRiskCleared: false,
  };
}

test('company News Search includes exactly seven IST calendar dates and excludes stale, future and unverified dates', () => {
  const rows = [
    item('boundary-included', '2026-12-17', 'NEWS'),
    item('today', '2026-12-23', 'NEWS'),
    item('one-day-old', '2026-12-16', 'NEWS'),
    item('future', '2026-12-24', 'NEWS'),
    item('unverified', '2026-12-22', 'NEWS', 'SECONDARY_MEDIA', 'UNVERIFIED'),
  ];
  assert.deepEqual(
    filterStockNewsToLastSevenIstDates(rows, '2026-12-23').map((row) => row.id),
    ['boundary-included', 'today']
  );
});

test('official announcement count includes only official filings inside the seven-day filtered set', () => {
  const rows = [
    item('official-bse', '2026-12-23', 'ANNOUNCEMENT', 'OFFICIAL_FILING'),
    item('official-nse', '2026-12-22', 'ANNOUNCEMENT', 'OFFICIAL_FILING'),
    item('media-announcement', '2026-12-22', 'ANNOUNCEMENT', 'SECONDARY_MEDIA'),
    item('official-old', '2026-12-16', 'ANNOUNCEMENT', 'OFFICIAL_FILING'),
    item('official-news-kind', '2026-12-23', 'NEWS', 'OFFICIAL_FILING'),
  ];
  const filtered = filterStockNewsToLastSevenIstDates(rows, '2026-12-23');
  assert.equal(countOfficialAnnouncementsInLastSevenIstDates(filtered), 2);
});
