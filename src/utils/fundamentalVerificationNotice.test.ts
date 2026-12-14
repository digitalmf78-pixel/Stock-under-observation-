import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFundamentalVerificationNotice } from './fundamentalVerificationNotice.ts';

test('notice reports only source evidence present in API audit entry', () => {
  const notice = buildFundamentalVerificationNotice('TEST', {
    nseXbrlCount: 2,
    nseLatestFilingDate: '2026-11-13',
    bseFilingVerified: true,
    sources: ['NSE XBRL', 'BSE Official Filing', 'Screener.in (Secondary)'],
  }, 47);
  assert.match(notice, /NSE XBRL: 2 filing\(s\) indexed \(latest 2026-11-13\)/);
  assert.match(notice, /BSE Official Filing: verified/);
  assert.match(notice, /Screener\.in Secondary: present/);
  assert.match(notice, /Total cached: 47/);
});

test('notice does not claim source verification when evidence is absent', () => {
  const notice = buildFundamentalVerificationNotice('TEST', {
    nseXbrlCount: 0,
    bseFilingVerified: false,
    sources: ['Yahoo Finance'],
  }, undefined);
  assert.match(notice, /NSE XBRL: filing evidence not confirmed/);
  assert.match(notice, /BSE Official Filing: not verified/);
  assert.match(notice, /Screener\.in Secondary: not confirmed/);
  assert.match(notice, /Total cached count unavailable/);
});
