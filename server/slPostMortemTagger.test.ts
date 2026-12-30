import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  buildSlPostMortemInputFromHistory,
  buildSlPostMortemReport,
  isValidSlPostMortemReport,
  classifySlPostMortem,
  formatSlPostMortemHinglishBlock,
  isFnoExpiryWeekWindow,
  SL_POST_MORTEM_SHADOW_CAP_PCT,
  selectRecentSlPostMortemEvents,
} from './slPostMortemTagger.ts';
import {
  partitionAndFormatDailyEodDigest,
  splitTelegramMessage,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from './telegramAlerts.ts';
import { createExpressApp } from '../server.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';

function makeBar(overrides: Partial<DailyBhavRow> & { date: string }): DailyBhavRow {
  return {
    symbol: 'TESTSYM',
    series: 'EQ',
    prevClose: 1000,
    open: 1000,
    high: 1015,
    low: 985,
    close: 995,
    volume: 100000,
    avgPrice: 998,
    turnoverLacs: 1000,
    trades: 2000,
    delivQty: 45000,
    delivPer: 45,
    ...overrides,
  };
}

test('classifySlPostMortem tags GAP_DOWN on open gap <= -2% or open below SL floor', () => {
  const res = classifySlPostMortem({
    symbol: 'BHARATFORG',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    stopLossPrice: 1200,
    invalidatingPriceFloor: 1205,
    prevClose: 1230,
    openPrice: 1190, // -3.25% gap AND below 1205 floor
    highPrice: 1202,
    lowPrice: 1175,
    closePrice: 1180,
    rvol: 1.8,
    delivPer: 52,
    providerSector: 'Auto Ancillary',
    sectorDayChangePct: -0.3,
    isFno: false,
    shadowConfidenceCap: 85, // must clamp <= 50
  });

  assert.equal(res.pitStatus, 'PIT_VALID');
  assert.equal(res.primaryTag, 'GAP_DOWN');
  assert.equal(res.horizon, 'T_PLUS_1_TO_T_PLUS_21_SWING');
  assert.equal(res.shadowGuard.observationStatus, 'SHADOW_UNVERIFIED');
  assert.equal(res.shadowGuard.capPct, SL_POST_MORTEM_SHADOW_CAP_PCT);
  assert.equal(res.shadowGuard.autoBoostBlocked, true);
  assert.ok(res.metrics.gapPct !== null && res.metrics.gapPct <= -2.0);
  assert.equal(res.hinglishNote.includes('GAP_DOWN'), true);
});

test('classifySlPostMortem tags LIQUIDITY_TRAP on weak RVOL/delivery or wide slippage', () => {
  const res = classifySlPostMortem({
    symbol: 'PRIVISCL',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    stopLossPrice: 1500,
    exitPrice: 1470, // 2.0% slippage
    prevClose: 1520,
    openPrice: 1515,
    highPrice: 1518,
    lowPrice: 1465,
    closePrice: 1472,
    rvol: 0.62,
    delivPer: 21.4,
    providerSector: 'Specialty Chemicals',
    sectorDayChangePct: 0.2,
    isFno: false,
  });

  assert.equal(res.primaryTag, 'LIQUIDITY_TRAP');
  assert.equal(res.metrics.slippagePct, 2);
  assert.equal(res.hinglishNote.includes('LIQUIDITY_TRAP'), true);
  assert.equal(res.flags.includes('INSUFFICIENT_EVIDENCE'), false);
});

test('classifySlPostMortem tags SECTOR_DRAG for mapped Public Sector Bank -> NIFTY PSU BANK and flags UNMAPPED_SECTOR_DRAG without guessing', () => {
  const mapped = classifySlPostMortem({
    symbol: 'SBIN',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    stopLossPrice: 820,
    prevClose: 830,
    openPrice: 828,
    highPrice: 831,
    lowPrice: 812,
    closePrice: 814,
    rvol: 1.4,
    delivPer: 44,
    providerSector: 'Public Sector Bank',
    sectorDayChangePct: -2.4,
    sectorRrgQuadrant: 'WEAKENING',
    isFno: true,
    isExpiryWindow: false,
  });

  assert.equal(mapped.primaryTag, 'SECTOR_DRAG');
  assert.equal(mapped.metrics.mappedSectorIndex, 'NIFTY PSU BANK');
  assert.equal(mapped.flags.includes('UNMAPPED_SECTOR_DRAG'), false);
  assert.equal(mapped.hinglishNote.includes('NIFTY PSU BANK'), true);

  const unmapped = classifySlPostMortem({
    symbol: 'SUGARCO',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    stopLossPrice: 200,
    prevClose: 203,
    openPrice: 202,
    highPrice: 204,
    lowPrice: 198,
    closePrice: 199,
    rvol: 1.1,
    delivPer: 40,
    providerSector: 'Sugar',
    sectorDayChangePct: -4.0, // must NOT trigger SECTOR_DRAG when unmapped!
    isFno: false,
  });

  assert.equal(unmapped.primaryTag, 'UNCLASSIFIED_SL');
  assert.equal(unmapped.metrics.mappedSectorIndex, null);
  assert.equal(unmapped.flags.includes('UNMAPPED_SECTOR_DRAG'), true);
});

test('classifySlPostMortem tags EXPIRY_WHIPSAW for F&O inside expiry window with wick-through reversal (16.57% Day 1-2 guard)', () => {
  assert.equal(isFnoExpiryWeekWindow('2026-12-29'), true);
  assert.equal(isFnoExpiryWeekWindow('2026-12-10'), false);

  const fnoExpiry = classifySlPostMortem({
    symbol: 'HAL',
    slDate: '2026-12-29',
    asOfDate: '2026-12-29',
    stopLossPrice: 4200,
    entryPrice: 4320,
    prevClose: 4280,
    openPrice: 4270,
    highPrice: 4300,
    lowPrice: 4165, // wicked below 4200
    closePrice: 4255, // recovered above 4200
    rvol: 1.5,
    delivPer: 48,
    providerSector: 'Aerospace & Defense',
    sectorDayChangePct: -0.2,
    isFno: true,
    daysSinceEntry: 2,
    brokerCallShadow: {
      brokerHouse: 'Motilal Oswal',
      brokerRating: 'BUY',
      reportDate: '2026-12-20',
      verified: false,
      horizon: '12M_INSTITUTIONAL_SHADOW',
    },
  });

  assert.equal(fnoExpiry.primaryTag, 'EXPIRY_WHIPSAW');
  assert.equal(fnoExpiry.metrics.isExpiryWindow, true);
  assert.equal(fnoExpiry.metrics.wickThroughRecovered, true);
  assert.equal(fnoExpiry.flags.includes('FNO_EXPIRY_WEEK_FAST_SL_16_57'), true);
  assert.equal(fnoExpiry.hinglishNote.includes('16.57%'), true);
  assert.ok(fnoExpiry.brokerShadowIsolated);
  assert.equal(fnoExpiry.brokerShadowIsolated.horizon, '12M_BROKER_SHADOW');
  assert.equal(fnoExpiry.brokerShadowIsolated.verified, false);
  assert.equal(fnoExpiry.brokerShadowIsolated.overwroteSwingLevels, false);

  // Cash stock on the exact same expiry date must NOT get EXPIRY_WHIPSAW
  const cashSameDate = classifySlPostMortem({
    symbol: 'PRIVISCL',
    slDate: '2026-12-29',
    asOfDate: '2026-12-29',
    stopLossPrice: 4200,
    prevClose: 4280,
    openPrice: 4270,
    highPrice: 4300,
    lowPrice: 4165,
    closePrice: 4255,
    rvol: 1.5,
    delivPer: 48,
    providerSector: 'Specialty Chemicals',
    sectorDayChangePct: -0.2,
    isFno: false,
  });

  assert.equal(cashSameDate.primaryTag, 'UNCLASSIFIED_SL');
  assert.equal(cashSameDate.metrics.isExpiryWindow, false);
});

test('classifySlPostMortem fails closed on future slDate, missing dates, and missing footprint without coercing to 0', () => {
  const futureRes = classifySlPostMortem({
    symbol: 'TESTFUTURE',
    slDate: '2026-12-22',
    asOfDate: '2026-12-21',
    prevClose: 100,
    openPrice: 90,
    stopLossPrice: 95,
  });
  assert.equal(futureRes.pitStatus, 'PIT_FUTURE_SL_BLOCKED');
  assert.equal(futureRes.primaryTag, 'UNCLASSIFIED_SL');
  assert.equal(futureRes.flags.includes('PIT_FUTURE_SL_BLOCKED'), true);
  assert.equal(futureRes.metrics.gapPct, null);

  const missingDateRes = classifySlPostMortem({
    symbol: 'TESTNODATE',
    slDate: null,
    asOfDate: '2026-12-21',
  });
  assert.equal(missingDateRes.pitStatus, 'DATE_UNAVAILABLE');
  assert.equal(missingDateRes.primaryTag, 'UNCLASSIFIED_SL');
  assert.equal(missingDateRes.flags.includes('INSUFFICIENT_EVIDENCE'), true);

  const missingFootprintRes = classifySlPostMortem({
    symbol: 'TESTNOFP',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    stopLossPrice: 500,
    prevClose: 510,
    openPrice: 508,
    highPrice: 512,
    lowPrice: 498,
    closePrice: 502,
    rvol: null,
    delivPer: null,
    slippagePct: null,
    providerSector: 'Auto',
    sectorDayChangePct: 0.5,
    isFno: false,
  });
  assert.equal(missingFootprintRes.primaryTag, 'UNCLASSIFIED_SL');
  assert.equal(missingFootprintRes.flags.includes('INSUFFICIENT_EVIDENCE'), true);
  assert.ok(missingFootprintRes.evidenceMissing.includes('RVOL/Delivery footprint'));
});

test('buildSlPostMortemInputFromHistory enforces zero lookahead against future bars (> slDate)', () => {
  const history: DailyBhavRow[] = [
    makeBar({ date: '2026-12-17', close: 1000 }),
    makeBar({ date: '2026-12-18', prevClose: 1000, open: 970, high: 985, low: 960, close: 965, delivPer: 42 }),
    makeBar({ date: '2026-12-21', prevClose: 965, open: 1050, high: 1080, low: 1040, close: 1070, delivPer: 70 }),
  ];

  const input = buildSlPostMortemInputFromHistory({
    symbol: 'TESTSYM',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    history,
    stopLossPrice: 980,
    rvol: 1.2,
    isFno: false,
    providerSector: 'IT Services',
  });
  assert.equal(input.openPrice, 970);
  assert.equal(input.closePrice, 965);
  assert.equal(input.delivPer, 42);
  assert.equal(input.exitPrice, null, 'planned stop threshold is not an executed fill');
  const res = classifySlPostMortem(input);
  assert.equal(res.primaryTag, 'GAP_DOWN');
});

test('buildSlPostMortemReport and EOD Digest integration stay PIT-safe and <= 4,000 chars per Telegram chunk', () => {
  const report = buildSlPostMortemReport(
    [
      {
        symbol: 'BHARATFORG',
        slDate: '2026-12-18',
        asOfDate: '2026-12-21',
        stopLossPrice: 1200,
        prevClose: 1230,
        openPrice: 1190,
        rvol: 1.3,
        delivPer: 45,
        providerSector: 'Auto',
        isFno: false,
      },
      {
        symbol: 'FUTURELEAK',
        slDate: '2026-12-22',
        asOfDate: '2026-12-21',
        stopLossPrice: 500,
        prevClose: 520,
        openPrice: 490,
      },
    ],
    { asOfDate: '2026-12-21', maxItems: 5 }
  );

  assert.equal(report.readOnly, true);
  assert.equal(report.countsByTag.GAP_DOWN, 1);
  assert.equal(report.countsByTag.UNCLASSIFIED_SL, 1);
  assert.ok(formatSlPostMortemHinglishBlock(report).length >= 2);

  const digest = partitionAndFormatDailyEodDigest({
    sessionDate: '2026-12-21',
    marketRegime: 'CAUTION_50_PCT',
    sectorSummary: 'NIFTY PSU BANK Leading',
    items: [],
    slPostMortem: report,
  });

  assert.equal(digest.text.includes('SL पोस्ट-मॉर्टम ऑडिट'), true);
  assert.equal(digest.text.includes('BHARATFORG'), true);
  assert.equal(digest.text.includes('FUTURELEAK'), false);
  for (const ch of splitTelegramMessage(digest.text, TELEGRAM_MAX_MESSAGE_LENGTH)) {
    assert.ok(ch.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
  }
});

test('POST /api/brain/sl-post-mortem enforces 401 admin auth guard and returns read-only diagnostics when authenticated', async () => {
  const prevPass = process.env.ADMIN_PASSCODE;
  const prevSecret = process.env.ADMIN_SESSION_SECRET;
  process.env.ADMIN_PASSCODE = 'test-passcode-sl-pm-99';
  process.env.ADMIN_SESSION_SECRET = 'test-secret-sl-pm-99-abcdef123456';

  const app = await createExpressApp({
    skipPipelineWarmup: true,
    serveFrontend: false,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const unauth = await fetch(`http://127.0.0.1:${port}/api/brain/sl-post-mortem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    });
    assert.equal(unauth.status, 401);

    const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'test-passcode-sl-pm-99' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };

    const authRes = await fetch(`http://127.0.0.1:${port}/api/brain/sl-post-mortem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        asOfDate: '2026-12-21',
        events: [
          {
            symbol: 'SBIN',
            slDate: '2026-12-18',
            stopLossPrice: 820,
            prevClose: 830,
            openPrice: 828,
            lowPrice: 812,
            closePrice: 814,
            rvol: 1.4,
            delivPer: 44,
            providerSector: 'Public Sector Bank',
            sectorDayChangePct: -2.2,
            isFno: true,
            exitPrice: 819,
            slippagePct: 8,
          },
        ],
      }),
    });
    assert.equal(authRes.status, 200);
    const body = (await authRes.json()) as {
      ok: boolean;
      readOnly: boolean;
      items: Array<{ primaryTag: string; metrics: { mappedSectorIndex: string | null; slippagePct: number | null } }>;
      shadowGuard: { capPct: number; autoBoostBlocked: boolean };
    };
    assert.equal(body.ok, true);
    assert.equal(body.readOnly, true);
    assert.equal(body.items[0].primaryTag, 'SECTOR_DRAG');
    assert.equal(body.items[0].metrics.mappedSectorIndex, 'NIFTY PSU BANK');
    assert.equal(body.items[0].metrics.slippagePct, null, 'unverified client exit price and slippage must not be trusted');
    assert.equal(body.shadowGuard.capPct, 50);
    assert.equal(body.shadowGuard.autoBoostBlocked, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevPass === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPass;
    if (prevSecret === undefined) delete process.env.ADMIN_SESSION_SECRET;
    else process.env.ADMIN_SESSION_SECRET = prevSecret;
  }
});

test('selectRecentSlPostMortemEvents selects newest valid unique events independent of display order', () => {
  const rows = [
    { symbol: 'OLD', slHit: true, slHitDate: '2026-12-01' },
    { symbol: 'NEWER', slHit: true, slHitDate: '2026-12-20' },
    { symbol: 'LATEST', slHit: true, slHitDate: '2026-12-22' },
    { symbol: 'LATEST', slHit: true, slHitDate: '2026-12-22' },
    { symbol: 'FUTURE', slHit: true, slHitDate: '2026-12-24' },
    { symbol: 'BAD', slHit: true, slHitDate: '2026-02-30' },
    { symbol: 'NOTSL', slHit: false, slHitDate: '2026-12-23' },
  ];
  assert.deepEqual(selectRecentSlPostMortemEvents(rows, '2026-12-23', 2).map((r) => r.symbol), ['LATEST', 'NEWER']);
  const tied = selectRecentSlPostMortemEvents([
    { symbol: 'ZZZ', slHit: true, slHitDate: '2026-12-22' },
    { symbol: 'AAA', slHit: true, slHitDate: '2026-12-22' },
  ], '2026-12-23', 2);
  assert.deepEqual(tied.map((r) => r.symbol), ['AAA', 'ZZZ']);
  assert.deepEqual(selectRecentSlPostMortemEvents(rows, null, 5), []);
});

test('isValidSlPostMortemReport rejects malformed nested cached report items', () => {
  const report = buildSlPostMortemReport([{ symbol: 'INFY', slDate: '2026-12-18', asOfDate: '2026-12-18', stopLossPrice: 100, lowPrice: 99, closePrice: 101 }], { asOfDate: '2026-12-18' });
  assert.equal(isValidSlPostMortemReport(report), true);
  const malformed = structuredClone(report) as unknown as { items: Array<Record<string, unknown>> };
  malformed.items[0].metrics = null;
  assert.equal(isValidSlPostMortemReport(malformed), false);
});

test('buildSlPostMortemInputFromHistory includes the SL-date open price and excludes later bars', () => {
  const input = buildSlPostMortemInputFromHistory({
    symbol: 'TESTSYM',
    slDate: '2026-12-18',
    asOfDate: '2026-12-21',
    history: [
      makeBar({ date: '2026-12-17', close: 1000 }),
      makeBar({ date: '2026-12-18', prevClose: 1000, open: 970, high: 980, low: 950, close: 960 }),
      makeBar({ date: '2026-12-21', prevClose: 960, open: 1200, high: 1210, low: 1190, close: 1205 }),
    ],
  });
  assert.equal(input.openPrice, 970);
  assert.equal(input.highPrice, 980);
  assert.equal(input.lowPrice, 950);
  assert.equal(input.closePrice, 960);
  assert.equal(input.prevClose, 1000);
});
