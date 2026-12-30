import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBrokerCallShadowNote,
  formatBrokerCallShadowNoteHinglish,
  selectTopBrokerCallShadowNoteForSymbol,
} from './brokerCallExtractor.ts';

describe('Inline BrokerCallShadowNote Extractor (PIT, Clickbait & Horizon Guards)', () => {
  it('extracts valid PIT-compliant broker call with 12M target and formats Hinglish line', () => {
    const note = extractBrokerCallShadowNote(
      {
        symbol: 'PRIVISCL',
        headline: 'Motilal Oswal initiates coverage on PRIVISCL with Buy, target price at Rs 4,850',
        source: 'Business Standard',
        kind: 'NEWS',
        dateIso: '2026-12-21',
      },
      '2026-12-21',
      'PRIVISCL'
    );

    assert.ok(note);
    assert.equal(note.symbol, 'PRIVISCL');
    assert.equal(note.brokerHouse, 'Motilal Oswal');
    assert.equal(note.brokerRating, 'BUY');
    assert.equal(note.brokerTarget12m, 4850);
    assert.equal(note.reportDate, '2026-12-21');
    assert.equal(note.verified, false);
    assert.equal(note.horizon, '12M_INSTITUTIONAL_SHADOW');
    assert.equal(note.observationStatus, 'SHADOW_UNVERIFIED');
    assert.equal(note.shadowConfidenceCap, 50);

    const line = formatBrokerCallShadowNoteHinglish(note);
    assert.equal(
      line,
      'Broker View (12M Shadow): Motilal Oswal — BUY ₹4,850 (2026-12-21, Swing T1/T2 se alag)'
    );
  });

  it('preserves null target without zero coercion when target price is omitted', () => {
    const note = extractBrokerCallShadowNote(
      {
        symbol: 'LAURUSLABS',
        headline: "Laurus Labs rallies 5% in weak market; Jefferies upgrades stock to 'BUY'",
        source: 'Business Standard',
        kind: 'NEWS',
        publishedAtUtc: '2026-12-21T08:30:00Z',
      },
      '2026-12-21',
      'LAURUSLABS',
      'Laurus Labs Limited'
    );
    assert.ok(note);
    assert.equal(note.brokerHouse, 'Jefferies');
    assert.equal(note.brokerRating, 'BUY');
    assert.equal(note.brokerTarget12m, null);
    assert.equal(
      formatBrokerCallShadowNoteHinglish(note),
      'Broker View (12M Shadow): Jefferies — BUY (2026-12-21, Swing T1/T2 se alag)'
    );
  });

  it('strictly rejects future-dated (> asOfDate) and undated items for PIT safety', () => {
    const futureNote = extractBrokerCallShadowNote(
      {
        symbol: 'HAL',
        headline: 'Kotak Neo raises HAL target price to Rs 5,200; Buy rating',
        source: 'Business Standard',
        publishedAtUtc: '2026-12-22T03:30:00Z',
      },
      '2026-12-21',
      'HAL'
    );
    assert.equal(futureNote, null);

    const undatedNote = extractBrokerCallShadowNote(
      {
        symbol: 'HAL',
        headline: 'Kotak Neo raises HAL target price to Rs 5,200; Buy rating',
        source: 'Business Standard',
        publishedAtUtc: '',
        dateIso: '',
      },
      '2026-12-21',
      'HAL'
    );
    assert.equal(undatedNote, null);
  });

  it('rejects listicles, clickbait, SEO target blogs, bulk deals, and official exchange announcements', () => {
    const rejectedInputs = [
      {
        symbol: 'ZAGGLE',
        headline: 'Zaggle Prepaid jumps 8% on fresh order win | Buy or sell?',
        source: 'LiveMint',
        dateIso: '2026-12-21',
      },
      {
        symbol: 'HDFCBANK',
        headline: 'Stocks to buy in 2027: ICICI Direct lists top 10 stock picks with up to 28% upside',
        source: 'Economic Times',
        dateIso: '2026-12-21',
      },
      {
        symbol: 'CENTENKA',
        headline: 'Century Enka Share Price Target 2026 Analyst Forecast Bull and Bear Case',
        source: 'Univest',
        dateIso: '2026-12-21',
      },
      {
        symbol: 'ANURAS',
        headline: 'BULK BUY: JAINAM BROKING LIMITED ₹91.3 Cr',
        source: 'BULK_BLOCK_CACHE',
        dateIso: '2026-12-21',
      },
      {
        symbol: 'PRIVISCL',
        headline: 'Motilal Oswal Buy rating filing disclosure',
        source: 'BSE Corporate Announcement',
        kind: 'ANNOUNCEMENT',
        dateIso: '2026-12-21',
      },
    ];

    for (const cand of rejectedInputs) {
      assert.equal(
        extractBrokerCallShadowNote(cand, '2026-12-21', cand.symbol),
        null,
        `Expected rejection for headline: ${cand.headline}`
      );
    }
  });

  it('caps selection to top 1 note per symbol per asOfDate prioritizing explicit 12M target and newest PIT date', () => {
    const selected = selectTopBrokerCallShadowNoteForSymbol({
      symbol: 'RELIANCE',
      companyName: 'Reliance Industries Limited',
      asOfDate: '2026-12-21',
      candidates: [
        {
          symbol: 'RELIANCE',
          headline: 'Jefferies maintains Buy on Reliance Industries',
          source: 'Economic Times',
          dateIso: '2026-12-21',
        },
        {
          symbol: 'RELIANCE',
          headline: 'Motilal Oswal reiterates Buy on RELIANCE with target price Rs 1,620',
          source: 'Business Standard',
          dateIso: '2026-12-20',
        },
        {
          symbol: 'RELIANCE',
          headline: 'Goldman Sachs upgrades RELIANCE to Buy, target ₹1,750',
          source: 'Business Standard',
          dateIso: '2026-12-22', // Future relative to asOfDate -> MUST ignore
        },
      ],
    });

    assert.ok(selected);
    assert.equal(selected.brokerHouse, 'Motilal Oswal');
    assert.equal(selected.brokerTarget12m, 1620);
    assert.equal(selected.reportDate, '2026-12-20');
  });

  it('isolates multi-stock semicolon summaries so another stock rating does not leak across symbols', () => {
    const multiStockHeadline =
      "Citi maintains sell on Hindustan Zinc; Motilal Oswal raises target price on Gopal Snacks";
    const gopalNoRating = extractBrokerCallShadowNote(
      {
        symbol: 'GOPAL',
        companyName: 'Gopal Snacks Limited',
        headline: multiStockHeadline,
        source: 'Economic Times',
        dateIso: '2026-12-21',
      },
      '2026-12-21',
      'GOPAL',
      'Gopal Snacks Limited'
    );
    // Clause for Gopal Snacks has no explicit rating -> must NOT inherit Citi's SELL on Hindustan Zinc
    assert.equal(gopalNoRating, null);

    const hzlSell = extractBrokerCallShadowNote(
      {
        symbol: 'HINDZINC',
        companyName: 'Hindustan Zinc Limited',
        headline: multiStockHeadline,
        source: 'Economic Times',
        dateIso: '2026-12-21',
      },
      '2026-12-21',
      'HINDZINC',
      'Hindustan Zinc Limited'
    );
    assert.ok(hzlSell);
    assert.equal(hzlSell.brokerHouse, 'Citi');
    assert.equal(hzlSell.brokerRating, 'SELL');
  });
});


test('BrokerCallShadowNote retains safe source URL and exact UTC publication timestamp', () => {
  const note = extractBrokerCallShadowNote({
    symbol: 'PRIVISCL',
    headline: 'Motilal Oswal initiates coverage on PRIVISCL with Buy, target price at Rs 4,850',
    source: 'Business Standard',
    kind: 'NEWS',
    publishedAtUtc: '2026-12-21T08:30:15.000Z',
    url: 'https://www.business-standard.com/markets/news/priviscl-broker-call',
  }, '2026-12-21', 'PRIVISCL');
  assert.ok(note);
  assert.equal(note.sourceUrl, 'https://www.business-standard.com/markets/news/priviscl-broker-call');
  assert.equal(note.publishedAtUtc, '2026-12-21T08:30:15.000Z');
  assert.equal(note.sourceVerification, 'UNVERIFIED');
});
