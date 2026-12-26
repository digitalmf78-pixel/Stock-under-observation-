import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCatalystsDeskFeed, clearCatalystBridgeCacheForTests } from './catalystsDeskFeed';

function workspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalyst-window-policy-'));
  fs.mkdirSync(path.join(root, 'data', 'research'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'staging'), { recursive: true });
  return root;
}
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('Catalyst Desk uses seven calendar dates for news and announcements but thirty for bulk/block deals', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = workspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: { NEWSCO: { symbol: 'NEWSCO', companyName: 'News Company Ltd', fetchedAtUtc: '2026-12-23T11:00:00Z', items: [
        { headline: 'News at seven-day boundary', source: 'News RSS', dateIso: '2026-12-17' },
        { headline: 'News older than seven days', source: 'News RSS', dateIso: '2026-12-16' },
      ] } },
    });
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T11:00:00Z', items: [
        { symbol: 'ANNCO', companyName: 'Announcement Company Ltd', exchange: 'NSE', source: 'NSE_FILING', verified: true, url: 'https://www.nseindia.com/filing.pdf', headline: 'Announcement at seven-day boundary', publishedAtUtc: '2026-12-17T08:00:00Z' },
        { symbol: 'ANNCO', companyName: 'Announcement Company Ltd', exchange: 'NSE', source: 'NSE_FILING', verified: true, url: 'https://www.nseindia.com/old.pdf', headline: 'Announcement older than seven days', publishedAtUtc: '2026-12-16T08:00:00Z' },
      ],
    });
    writeJson(path.join(rootDir, 'data/research/bulk_block_deals_30d.json'), {
      lastSyncedUtc: '2026-12-23T11:00:00Z', deals: [
        { date: '2026-11-24', dealType: 'BULK', symbol: 'DEALCO', clientName: 'Institutional Client', buySell: 'BUY', quantity: 10000, tradePrice: 100, valueCr: 0.1, exchange: 'NSE' },
        { date: '2026-11-23', dealType: 'BLOCK', symbol: 'DEALCO', clientName: 'Institutional Client', buySell: 'BUY', quantity: 10000, tradePrice: 100, valueCr: 0.1, exchange: 'NSE' },
      ],
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir, days: 30, type: 'ALL', asOfDate: '2026-12-23', nowMs,
      scannerPassSymbols: new Set(), companyNameBySymbol: new Map([['DEALCO', 'Deal Company Ltd']]),
      bridgeUrl: '', useBridgeCache: false,
    });
    assert.equal(feed.windowDays, 7);
    assert.equal(feed.cutoffDate, '2026-12-17');
    assert.equal(feed.dealWindowDays, 30);
    assert.equal(feed.dealCutoffDate, '2026-11-24');
    assert.ok(feed.items.some((item) => item.headline === 'News at seven-day boundary'));
    assert.equal(feed.items.some((item) => item.headline === 'News older than seven days'), false);
    assert.ok(feed.items.some((item) => item.headline === 'Announcement at seven-day boundary'));
    assert.equal(feed.items.some((item) => item.headline === 'Announcement older than seven days'), false);
    const boundaryDeal = feed.items.find((item) => item.symbol === 'DEALCO');
    assert.ok(boundaryDeal);
    assert.equal(boundaryDeal?.publishedAt, '2026-11-24');
    assert.equal(boundaryDeal?.companyName, 'Deal Company Ltd');
    assert.equal(feed.items.some((item) => item.symbol === 'DEALCO' && item.publishedAt === '2026-11-23'), false);
    assert.equal(feed.groupSummary.byCompany.find((group) => group.symbol === 'DEALCO')?.companyName, 'Deal Company Ltd');
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
