import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSafeBseAttachmentUrl, resolveSafeBseRedirectUrl, safeExternalHttpsUrl, safeOfficialExchangeUrl } from './safeExternalUrl.ts';

test('safeExternalHttpsUrl accepts public HTTPS links and canonicalizes the default port', () => {
  assert.equal(safeExternalHttpsUrl('https://example.com/news'), 'https://example.com/news');
  assert.equal(safeExternalHttpsUrl('https://example.com:443/news'), 'https://example.com/news');
  assert.equal(safeExternalHttpsUrl(' https://news.google.com/rss/articles/abc '), 'https://news.google.com/rss/articles/abc');
});

test('safeExternalHttpsUrl rejects unsafe schemes, authorities, local hosts, and malformed links', () => {
  for (const value of [
    'http://example.com/news', 'javascript:alert(1)', 'data:text/html,hello',
    'https://user:pass@example.com/news', 'https://example.com:8443/news',
    'https://127.0.0.1/news', 'https://127.1/news', 'https://0x7f000001/news',
    'https://[::1]/news', 'https://localhost/news', 'https://feed.local/news',
    'https://internal/news', 'not a URL', '', null,
  ]) assert.equal(safeExternalHttpsUrl(value), null, String(value));
});

test('official exchange URL checks reject publisher spoofing and cross-exchange links', () => {
  assert.equal(safeOfficialExchangeUrl('https://www.bseindia.com/file.pdf', 'BSE'), 'https://www.bseindia.com/file.pdf');
  assert.equal(safeOfficialExchangeUrl('https://api.bseindia.com/file.pdf', 'BSE'), 'https://api.bseindia.com/file.pdf');
  assert.equal(safeOfficialExchangeUrl('https://bseindia.com.evil.test/file.pdf', 'BSE'), null);
  assert.equal(safeOfficialExchangeUrl('https://www.nseindia.com/file.pdf', 'NSE'), 'https://www.nseindia.com/file.pdf');
  assert.equal(safeOfficialExchangeUrl('https://nsearchives.nseindia.in/file.pdf', 'NSE'), 'https://nsearchives.nseindia.in/file.pdf');
  assert.equal(safeOfficialExchangeUrl('https://bseindia.com/file.pdf', 'NSE'), null);
});

test('BSE attachment builder keeps valid official attachments and rejects unsafe attachment/fallback URLs', () => {
  assert.equal(buildSafeBseAttachmentUrl('announcement.pdf'), 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/announcement.pdf');
  assert.equal(buildSafeBseAttachmentUrl('https://www.bseindia.com/xml-data/corpfiling/AttachLive/result.pdf'), 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/result.pdf');
  assert.equal(buildSafeBseAttachmentUrl('../../outside.pdf'), null);
  assert.equal(buildSafeBseAttachmentUrl('javascript:alert(1)'), null);
  assert.equal(buildSafeBseAttachmentUrl('..%2f..%2foutside.pdf'), null);
  assert.equal(buildSafeBseAttachmentUrl('https://evil.test/file.pdf'), null);
  assert.equal(buildSafeBseAttachmentUrl('', 'https://www.bseindia.com/corporates/notice.pdf'), 'https://www.bseindia.com/corporates/notice.pdf');
  assert.equal(buildSafeBseAttachmentUrl('', 'http://www.bseindia.com/notice.pdf'), null);
  assert.equal(buildSafeBseAttachmentUrl('', 'https://www.bseindia.com.evil.test/notice.pdf'), null);
});

test('BSE redirects are allowed only to HTTPS BSE authorities', () => {
  const base = 'https://api.bseindia.com/BseIndiaAPI/feed';
  assert.equal(resolveSafeBseRedirectUrl('https://www.bseindia.com/feed', base), 'https://www.bseindia.com/feed');
  assert.equal(resolveSafeBseRedirectUrl('/BseIndiaAPI/feed2', base), 'https://api.bseindia.com/BseIndiaAPI/feed2');
  assert.equal(resolveSafeBseRedirectUrl('https://evil.test/steal', base), null);
  assert.equal(resolveSafeBseRedirectUrl('http://www.bseindia.com/feed', base), null);
});
