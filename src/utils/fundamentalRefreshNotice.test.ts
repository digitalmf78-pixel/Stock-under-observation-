import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFundamentalBatchRefreshNotice } from './fundamentalRefreshNotice.ts';

test('all-current no-op batch is successful rather than an error', () => {
  const notice = buildFundamentalBatchRefreshNotice({
    succeeded: [],
    failed: [],
    message: 'All Tier 1–3 selected candidates already have complete fundamentals.',
  });
  assert.equal(notice.tone, 'ok');
  assert.match(notice.text, /already have complete fundamentals/);
});

test('partial batch refresh is warning when some symbols succeeded and some failed', () => {
  const notice = buildFundamentalBatchRefreshNotice({
    succeeded: ['AAA', 'BBB'],
    failed: ['CCC'],
    message: 'Collected 2/3 symbols.',
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /2\/3 symbols/);
});

test('batch refresh with failures and no successes is error', () => {
  const notice = buildFundamentalBatchRefreshNotice({
    succeeded: [],
    failed: ['AAA', 'BBB'],
    message: 'Collected 0/2 symbols.',
  });
  assert.equal(notice.tone, 'err');
  assert.match(notice.text, /0\/2 symbols/);
});

test('batch refresh with no failures is successful', () => {
  const notice = buildFundamentalBatchRefreshNotice({
    succeeded: ['AAA', 'BBB'],
    failed: [],
    message: 'Collected 2/2 symbols.',
  });
  assert.equal(notice.tone, 'ok');
  assert.match(notice.text, /2\/2 symbols/);
});
