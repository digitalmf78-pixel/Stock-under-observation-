import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deduplicateStockLiveNewsItems, isStockNewsCacheCurrent, loadCachedStockNewsUrlsBySymbol, sanitizeStockNewsResponseUrls } from './stockNewsFetcher.ts';
import type { StockLiveNewsResponse } from '../src/types/trading.ts';

function makeTmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stock-news-url-safety-'));
}

test('URL sanitization preserves every news item and its evidence while disabling unsafe links', () => {
  const response: StockLiveNewsResponse = {
    symbol: 'INFY', companyName: 'Infosys', cacheDateIst: '2026-12-26',
    fetchedAtUtc: '2026-12-26T06:00:00.000Z', providerUsed: 'Google News RSS + BSE Announcements',
    hasRecentAnnouncement: true, recentAnnouncementLabel: 'Results', hasRiskAlert: false,
    items: [
      { id: 'safe', headline: 'Infosys announces a new contract', source: 'Economic Times', publishedAt: '2026-12-26T05:00:00.000Z', dateIso: '2026-12-26', url: 'https://economictimes.indiatimes.com/markets/stocks/news', kind: 'NEWS', isRiskAlert: false },
      { id: 'unsafe', headline: 'Infosys files a corporate announcement', source: 'BSE Corporate Announcement', publishedAt: '2026-12-26T04:00:00.000Z', dateIso: '2026-12-26', url: 'javascript:alert(1)', kind: 'ANNOUNCEMENT', isRiskAlert: false },
    ],
  };
  const sanitized = sanitizeStockNewsResponseUrls(response);
  assert.equal(sanitized.items.length, 2);
  assert.equal(sanitized.items[0].url, 'https://economictimes.indiatimes.com/markets/stocks/news');
  assert.equal(sanitized.items[1].url, '');
  assert.equal(sanitized.items[1].headline, response.items[1].headline);
  assert.equal(sanitized.items[1].source, response.items[1].source);
  assert.equal(sanitized.items[1].id, response.items[1].id);
  assert.equal(sanitized.hasRecentAnnouncement, true);
});

test('legacy cached URL map returns only safe links without dropping headline records elsewhere', () => {
  const rootDir = makeTmpWorkspace();
  try {
    const cachePath = path.join(rootDir, 'data', 'research', 'daily_stock_news_cache.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({
      entries: { INFY: { symbol: 'INFY', items: [
        { headline: 'Safe headline', url: 'https://www.moneycontrol.com/news/1' },
        { headline: 'Unsafe headline', url: 'javascript:alert(1)' },
        { headline: 'Local target', url: 'https://127.0.0.1/admin' },
      ] } },
    }), 'utf8');
    const urlMap = loadCachedStockNewsUrlsBySymbol(rootDir).get('INFY');
    assert.ok(urlMap);
    assert.equal(urlMap.get('safe headline'), 'https://www.moneycontrol.com/news/1');
    assert.equal(urlMap.has('unsafe headline'), false);
    assert.equal(urlMap.has('local target'), false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('stock news deduplication does not impose a ten-item presentation cap', () => {
  const items = Array.from({ length: 25 }, (_, index) => {
    const dateIso = new Date(Date.UTC(2026, 0, 1 + index * 3)).toISOString().slice(0, 10);
    return { id: `news-${index}`, headline: `Distinct corporate market disclosure ${index}`, source: 'Moneycontrol',
      publishedAt: `${dateIso}T10:00:00Z`, dateIso, url: 'https://www.moneycontrol.com/news', kind: 'NEWS' as const, isRiskAlert: false };
  });
  assert.equal(deduplicateStockLiveNewsItems(items).length, 25);
});


test('same-day stock news cache is current only after complete provider coverage', () => {
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26' }, '2026-12-26'), false);
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26', coverageVersion: 1, coverageComplete: true }, '2026-12-26'), false);
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26', coverageVersion: 2, coverageComplete: true }, '2026-12-26'), false);
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26', coverageVersion: 3, coverageComplete: false }, '2026-12-26'), false);
  // Version 3 entries predate the apostrophe/company-name matcher fix and must be refetched.
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26', coverageVersion: 3, coverageComplete: true }, '2026-12-26'), false);
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-26', coverageVersion: 4, coverageComplete: true }, '2026-12-26'), true);
  assert.equal(isStockNewsCacheCurrent({ cacheDateIst: '2026-12-25', coverageVersion: 4, coverageComplete: true }, '2026-12-26'), false);
});
