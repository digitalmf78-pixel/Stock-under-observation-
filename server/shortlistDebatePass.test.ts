import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShortlistDebatePass,
  evaluateShortlistDebateCandidate,
  formatShortlistDebateHinglishBlock,
  MAX_SHORTLIST_DEBATE_ITEMS,
  SHORTLIST_DEBATE_SHADOW_CAP_PCT,
  type ShortlistDebateCandidateInput,
} from './shortlistDebatePass.ts';
import {
  partitionAndFormatDailyEodDigest,
  splitTelegramMessage,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from './telegramAlerts.ts';

function makeValidCandidate(
  symbol: string,
  overrides?: Partial<ShortlistDebateCandidateInput>
): ShortlistDebateCandidateInput {
  return {
    symbol,
    asOfDate: '2026-12-21',
    closePrice: 1250,
    changePct: 3.4,
    rvol: 2.35,
    delivPer: 58.2,
    deliveryCategory: 'A_DELIV',
    avwapState: 'RETEST_RECLAIM',
    avwapDistancePct: 2.1,
    anchorType: 'HIGH_RVOL_BRK_2BAR',
    stopLoss: 1185,
    invalidationFloor: 1180,
    entryLow: 1235,
    entryHigh: 1260,
    target1: 1350,
    target2: 1420,
    displayLabel: '[N500-CASH]',
    isFno: false,
    marketRegime: 'CAUTION_50_PCT',
    sectorName: 'Chemicals',
    sectorRrgQuadrant: 'LEADING',
    sectorReturn1mPct: 4.5,
    filingDataStatus: 'VERIFIED_FILING',
    verifiedFilings: [
      {
        headline: 'Export order win worth INR 210 Cr',
        publishedAtUtc: '2026-12-20T09:15:00Z',
        source: 'NSE',
        exchange: 'NSE',
        sentiment: 'POSITIVE',
      },
    ],
    shadowConfidenceCap: 80, // should always be clamped <= 50
    ...overrides,
  };
}

test('buildShortlistDebatePass enforces hard top-3 cap and deduplicates symbols', () => {
  const candidates = [
    makeValidCandidate('PRIVISCL'),
    makeValidCandidate('PRIVISCL'), // duplicate
    makeValidCandidate('BHARATFORG'),
    makeValidCandidate('MAZDOCK'),
    makeValidCandidate('BEL'),
    makeValidCandidate('HAL'),
  ];

  const result = buildShortlistDebatePass(candidates, { asOfDate: '2026-12-21', maxItems: 5 });
  assert.equal(result.readOnly, true);
  assert.equal(result.maxItemsCap, MAX_SHORTLIST_DEBATE_ITEMS);
  assert.equal(result.candidatePoolCount, 6);
  assert.equal(result.evaluatedCount, 3);
  assert.equal(result.items.length, 3);
  assert.deepEqual(
    result.items.map((it) => it.symbol),
    ['PRIVISCL', 'BHARATFORG', 'MAZDOCK']
  );
  for (const item of result.items) {
    assert.equal(item.horizon, 'T_PLUS_1_TO_T_PLUS_21_SWING');
    assert.equal(item.shadowGuard.observationStatus, 'SHADOW_UNVERIFIED');
    assert.equal(item.shadowGuard.autoBoostBlocked, true);
    assert.ok(item.shadowGuard.capPct <= SHORTLIST_DEBATE_SHADOW_CAP_PCT);
  }
});

test('evaluateShortlistDebateCandidate enforces strict PIT filtering on filings and 12M broker shadow', () => {
  const item = evaluateShortlistDebateCandidate(
    makeValidCandidate('PRIVISCL', {
      asOfDate: '2026-12-21',
      verifiedFilings: [
        {
          headline: 'Future leaked announcement',
          publishedAtUtc: '2026-12-22T06:00:00Z',
          source: 'NSE',
        },
        {
          headline: 'Undated announcement',
          publishedAtUtc: null,
          source: 'BSE',
        },
        {
          headline: 'PIT valid capacity commissioning update',
          publishedAtUtc: '2026-12-21T08:30:00Z',
          source: 'NSE',
          sentiment: 'POSITIVE',
        },
      ],
      brokerCallShadow: {
        symbol: 'PRIVISCL',
        brokerHouse: 'Motilal Oswal',
        brokerRating: 'BUY',
        brokerTarget12m: 4850,
        reportDate: '2026-12-22', // future > asOfDate -> must be excluded
        headline: 'Future 12M call',
        source: 'RSS_NEWS',
        verified: false,
        horizon: '12M_INSTITUTIONAL_SHADOW',
        observationStatus: 'SHADOW_UNVERIFIED',
        shadowConfidenceCap: 50,
      },
    })
  );

  assert.equal(item.pitStatus, 'PIT_FILTERED_PARTIAL');
  assert.equal(item.brokerShadowIsolated, null);
  assert.equal(item.bullCase.includes('Future leaked'), false);
  assert.equal(item.bullCase.includes('Undated announcement'), false);
  assert.equal(item.bullCase.includes('PIT valid capacity commissioning'), true);
});

test('evaluateShortlistDebateCandidate isolates valid 12M broker shadow from T+1..T+21 SL floor', () => {
  const item = evaluateShortlistDebateCandidate(
    makeValidCandidate('PRIVISCL', {
      asOfDate: '2026-12-21',
      stopLoss: 1185,
      invalidationFloor: 1180,
      brokerCallShadow: {
        symbol: 'PRIVISCL',
        brokerHouse: 'Motilal Oswal',
        brokerRating: 'BUY',
        brokerTarget12m: 4850,
        reportDate: '2026-12-18',
        headline: 'Specialty chemicals exports improving',
        source: 'RSS_NEWS',
        verified: false,
        horizon: '12M_INSTITUTIONAL_SHADOW',
        observationStatus: 'SHADOW_UNVERIFIED',
        shadowConfidenceCap: 50,
      },
    })
  );

  assert.equal(item.horizon, 'T_PLUS_1_TO_T_PLUS_21_SWING');
  assert.ok(item.brokerShadowIsolated);
  assert.equal(item.brokerShadowIsolated.horizon, '12M_BROKER_SHADOW');
  assert.equal(item.brokerShadowIsolated.verified, false);
  assert.equal(item.brokerShadowIsolated.overwroteSwingLevels, false);
  assert.equal(item.invalidatingPriceFloor, 1185); // >= Pakka SL Floor (1180) and matches tradePlan.stopLoss
  assert.equal(item.invalidatingTrigger.includes('1,185'), true);
  assert.equal(item.bearCase.includes('12M Broker Shadow'), true);
});

test('evaluateShortlistDebateCandidate abstains cleanly with INSUFFICIENT_EVIDENCE / WAIT when RVOL/AVWAP/filings missing', () => {
  const missingItem = evaluateShortlistDebateCandidate({
    symbol: 'TESTSYM',
    asOfDate: '2026-12-21',
    closePrice: 500,
    rvol: null,
    delivPer: null,
    avwapState: null,
    avwapDistancePct: null,
    filingDataStatus: 'FILINGS_UNAVAILABLE',
    stopLoss: null,
    invalidationFloor: null,
  });

  assert.equal(missingItem.evidenceStatus, 'INSUFFICIENT_EVIDENCE');
  assert.equal(missingItem.verdict, 'NO_TRADE_WAIT');
  assert.ok(missingItem.abstentionReason?.includes('INSUFFICIENT_EVIDENCE / WAIT'));
  assert.equal(missingItem.shadowGuard.capPct <= 50, true);
  assert.equal(missingItem.shadowGuard.autoBoostBlocked, true);
  assert.equal(missingItem.bullCase.includes('INSUFFICIENT_EVIDENCE / WAIT'), true);
  assert.equal(missingItem.invalidatingTrigger.includes('INSUFFICIENT_EVIDENCE / WAIT'), true);
});

test('partitionAndFormatDailyEodDigest integrates debatePass safely and stays <= 4,000 chars per Telegram chunk', () => {
  const candidates = [
    makeValidCandidate('PRIVISCL'),
    makeValidCandidate('BHARATFORG', {
      isFno: true,
      displayLabel: '[F&O]',
      stopLoss: 1410,
      invalidationFloor: 1425, // higher Pakka SL Floor must dominate invalidatingPriceFloor
    }),
    makeValidCandidate('MAZDOCK'),
    makeValidCandidate('EXTRA_SHOULD_BE_DROPPED'),
  ];
  const debatePass = buildShortlistDebatePass(candidates, { asOfDate: '2026-12-21' });
  assert.equal(debatePass.items[1].invalidatingPriceFloor, 1425);

  const hinglishLines = formatShortlistDebateHinglishBlock(debatePass);
  assert.ok(hinglishLines.length > 0);
  assert.equal(hinglishLines.some((l) => l.includes('EXTRA_SHOULD_BE_DROPPED')), false);

  const digest = partitionAndFormatDailyEodDigest({
    sessionDate: '2026-12-21',
    marketRegime: 'CAUTION_50_PCT',
    sectorSummary: 'NIFTY PSU BANK Leading',
    items: [
      {
        symbol: 'PRIVISCL',
        closePrice: 1250,
        avwapDistancePct: 2.1,
        anchorType: 'HIGH_RVOL_BRK_2BAR',
        catalystStatus: 'FILING_BACKED',
        capTier: 'CAP_50',
        riskPlanText: '30/70 split | Invalidation Floor: ₹1,180',
        rvol: 2.35,
        delivPer: 58.2,
        entryLow: 1235,
        entryHigh: 1260,
        target1: 1350,
        target2: 1420,
        stopLoss: 1185,
        invalidationFloor: 1180,
      },
    ],
    debatePass,
  });

  assert.equal(digest.text.includes('Top-3 Bull vs Bear Debate'), true);
  assert.equal(digest.text.includes('PRIVISCL'), true);
  assert.equal(digest.text.includes('EXTRA_SHOULD_BE_DROPPED'), false);

  const chunks = splitTelegramMessage(digest.text, TELEGRAM_MAX_MESSAGE_LENGTH);
  assert.ok(chunks.length >= 1);
  for (const ch of chunks) {
    assert.ok(ch.length <= TELEGRAM_MAX_MESSAGE_LENGTH);
  }
});
