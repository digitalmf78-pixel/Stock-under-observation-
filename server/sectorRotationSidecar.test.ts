import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSectorRotationSidecar,
  classifyTypedNewsSentiment,
  formatSectorRotationSidecarHinglishBlock,
  normalizeTypedNewsSentiment,
  TYPED_SENTIMENT_WEIGHTS,
} from './sectorRotationSidecar.ts';
import { partitionAndFormatDailyEodDigest } from './telegramAlerts.ts';

test('classifyTypedNewsSentiment weights ORDER_WIN, EARNINGS_BEAT, BEARISH_WARNING separately from PR_NOISE', () => {
  const order = classifyTypedNewsSentiment({ headline: 'Bags Rs 1,200 Cr defense order win' });
  assert.equal(order.category, 'ORDER_WIN');
  assert.equal(order.weight, TYPED_SENTIMENT_WEIGHTS.ORDER_WIN);
  assert.equal(order.isNoise, false);

  const beat = classifyTypedNewsSentiment({ headline: 'Reports Q3 earnings beat; profit jumps 32%' });
  assert.equal(beat.category, 'EARNINGS_BEAT');
  assert.equal(beat.weight, TYPED_SENTIMENT_WEIGHTS.EARNINGS_BEAT);
  assert.equal(beat.isNoise, false);

  const warn = classifyTypedNewsSentiment({ headline: 'SEBI show cause notice issued on subsidiary' });
  assert.equal(warn.category, 'BEARISH_WARNING');
  assert.equal(warn.weight, TYPED_SENTIMENT_WEIGHTS.BEARISH_WARNING);
  assert.equal(warn.isBearishWarning, true);
  assert.equal(warn.isNoise, false);

  const noise1 = classifyTypedNewsSentiment({ headline: 'Company wins Best Employer award at annual summit' });
  assert.equal(noise1.category, 'PR_NOISE');
  assert.equal(noise1.weight, 0);
  assert.equal(noise1.isNoise, true);

  const noise2 = classifyTypedNewsSentiment({ headline: 'Intimation of trading window closure and newspaper publication' });
  assert.equal(noise2.category, 'PR_NOISE');
  assert.equal(noise2.weight, 0);
  assert.equal(noise2.isNoise, true);
});

test('normalizeTypedNewsSentiment deduplicates headlines, resolves ticker aliases, filters PIT future dates, and separates PR noise', () => {
  const res = normalizeTypedNewsSentiment(
    [
      // Duplicate syndicated pair for TATAPOWER (BSE scrip 500400 vs .NS)
      {
        symbol: '500400',
        headline: 'Tata Power bags Rs 2,000 Cr solar EPC order win',
        publishedAt: '2026-12-23',
        source: 'News RSS',
      },
      {
        symbol: 'TATAPOWER.NS',
        headline: 'Tata Power bags Rs 2,000 Cr solar EPC order win',
        publishedAt: '2026-12-23',
        source: 'NSE Filing',
      },
      // PR noise (excluded from material drivers)
      {
        symbol: 'MOTHERSUMI',
        headline: 'Press release: webinar and brand campaign invite',
        publishedAt: '2026-12-22',
        source: 'PR Wire',
      },
      // Future-dated -> PIT excluded
      {
        symbol: 'BLUESTONE',
        headline: 'Future earnings beat should be ignored',
        publishedAt: '2026-12-29',
        source: 'NSE Filing',
      },
      // Undated -> PIT excluded
      {
        symbol: 'SYMBIOTEC',
        headline: 'Undated filing should be ignored',
        source: 'BSE Filing',
      },
      // Bearish warning
      {
        symbol: '544889',
        headline: 'USFDA warning letter received for Indore unit',
        publishedAt: '2026-12-22',
        source: 'BSE Filing',
      },
    ],
    {
      asOfDate: '2026-12-24',
      sectorBySymbol: {
        TATAPOWER: 'Power',
        MOTHERSON: 'Auto',
        SYMBIOTEC: 'Pharma',
      },
    }
  );

  assert.equal(res.readOnly, true);
  assert.equal(res.affectsScannerScore, false);
  assert.equal(res.affectsSlFloor, false);
  assert.equal(res.rawCount, 6);
  assert.equal(res.excludedPitCount, 2);
  assert.equal(res.dedupedCount, 3);
  assert.equal(res.noiseCount, 1);
  assert.equal(res.materialCount, 2);
  assert.equal(res.warningsCount, 1);

  // Kept higher-credibility NSE Filing on duplicate collapse
  assert.equal(res.bySymbol['TATAPOWER']?.[0]?.source, 'NSE Filing');
  assert.equal(res.bySymbol['TATAPOWER']?.[0]?.sector, 'Power');
  // Aliases resolved cleanly
  assert.equal(res.bySymbol['MOTHERSON']?.[0]?.isNoise, true);
  assert.equal(res.bySymbol['SYMBIOTEC']?.[0]?.isBearishWarning, true);
  // Top drivers exclude PR_NOISE and surface BEARISH_WARNING first
  assert.equal(res.topDrivers.length, 2);
  assert.equal(res.topDrivers[0]?.symbol, 'SYMBIOTEC');
  assert.equal(res.topDrivers[1]?.symbol, 'TATAPOWER');
});

test('buildSectorRotationSidecar classifies LEADING, IMPROVING, WEAKENING, and LAGGING with 5d vs 20d sentiment delta and null safety', () => {
  const sentiment = normalizeTypedNewsSentiment(
    [
      // Power: strong recent ORDER_WIN (5d > 20d)
      { symbol: 'TATAPOWER', sector: 'Power', headline: 'Bags huge transmission order win', publishedAt: '2026-12-23' },
      { symbol: 'NTPC', sector: 'Power', headline: 'Capex expansion plan approved', publishedAt: '2026-12-10' },
      // Auto: improving delta (weak earlier, strong 5d)
      { symbol: 'MOTHERSON', sector: 'Auto', headline: 'Reports earnings beat; profit jumps 28%', publishedAt: '2026-12-23' },
      { symbol: 'MARUTI', sector: 'Auto', headline: 'Margin pressure flagged in Q2 update', publishedAt: '2026-12-10' },
      // Pharma: weakening (strong earlier, bearish warning Cluster in 5d)
      { symbol: 'SYMBIOTEC', sector: 'Pharma', headline: 'USFDA warning letter received', publishedAt: '2026-12-23' },
      { symbol: 'SUNPHARMA', sector: 'Pharma', headline: 'SEBI penalty notice on disclosure', publishedAt: '2026-12-22' },
      { symbol: 'CIPLA', sector: 'Pharma', headline: 'Record revenue and profit surges', publishedAt: '2026-12-11' },
      // Metals: PR noise only -> sentiment windows must stay null (never 0)
      { symbol: 'TATASTEEL', sector: 'Metals', headline: 'Sustainability award press release', publishedAt: '2026-12-23' },
    ],
    { asOfDate: '2026-12-24' }
  );

  const report = buildSectorRotationSidecar({
    asOfDate: '2026-12-24',
    sectors: [
      { sector: 'Power', rsScorePct: 3.5, primaryChangePct: 1.8, emaRegime: 'BULLISH', breadthPct: 72, avgDeliveryPct: 58, deliveryHitsCount: 5 },
      { sector: 'Auto', rsScorePct: -0.4, primaryChangePct: 0.6, emaRegime: 'SIDEWAYS', breadthPct: 48, avgDeliveryPct: 46, deliveryHitsCount: 2 },
      { sector: 'Pharma', rsScorePct: 2.2, primaryChangePct: -1.4, emaRegime: 'BULLISH', breadthPct: 42, avgDeliveryPct: 44, deliveryHitsCount: 1 },
      { sector: 'Metals', rsScorePct: -3.2, primaryChangePct: -1.8, emaRegime: 'BEARISH', breadthPct: 25, avgDeliveryPct: 34, deliveryHitsCount: 0 },
    ],
    sentiment,
  });

  assert.equal(report.readOnly, true);
  assert.equal(report.affectsScannerScore, false);
  assert.equal(report.affectsSlFloor, false);

  const byName = new Map(report.sectors.map((s) => [s.sector, s]));
  assert.equal(byName.get('Power')?.quadrant, 'LEADING');
  assert.ok((byName.get('Power')?.sentimentDelta5dVs20d ?? 0) > 0);

  assert.equal(byName.get('Auto')?.quadrant, 'IMPROVING');
  assert.equal(byName.get('Auto')?.earlyWarning, 'BREAKOUT_ROTATION_WATCH');
  assert.ok((byName.get('Auto')?.sentimentDelta5dVs20d ?? 0) > 0.25);

  assert.equal(byName.get('Pharma')?.quadrant, 'WEAKENING');
  assert.equal(byName.get('Pharma')?.earlyWarning, 'BEARISH_CATALYST_CLUSTER');
  assert.equal(byName.get('Pharma')?.bearishWarningCount20d, 2);

  assert.equal(byName.get('Metals')?.quadrant, 'LAGGING');
  assert.equal(byName.get('Metals')?.prNoiseFilteredCount, 1);
  assert.equal(byName.get('Metals')?.sentiment5dMean, null);
  assert.equal(byName.get('Metals')?.sentiment20dMean, null);
  assert.equal(byName.get('Metals')?.sentimentDelta5dVs20d, null);

  assert.deepEqual(report.summaryCounts, { leading: 1, improving: 1, weakening: 1, lagging: 1 });

  // Verify Hindi digest block & partitionAndFormatDailyEodDigest integration
  const block = formatSectorRotationSidecarHinglishBlock(report, 4, 3).join('\n');
  assert.ok(block.includes('सेक्टर रोटेशन अर्ली-वॉर्निंग (केवल पठन हेतु'));
  assert.ok(block.includes('BEARISH_CATALYST_CLUSTER'));
  assert.ok(block.includes('केवल संदर्भ, SL अपरिवर्तित'));

  const digest = partitionAndFormatDailyEodDigest({
    sessionDate: '2026-12-24',
    marketRegime: 'DEPLOY',
    sectorSummary: 'Power +1.8%',
    items: [],
    sectorRotationSidecar: report,
  });
  assert.ok(digest.text.includes('सेक्टर रोटेशन अर्ली-वॉर्निंग (केवल पठन हेतु'));
  assert.ok(digest.text.length <= 3500);
});


test('sector catalyst driver retains safe source URL, verification and exact UTC timestamp', () => {
  const sentiment = normalizeTypedNewsSentiment([{
    symbol: 'BEL',
    headline: 'BEL receives a material defence order',
    publishedAtUtc: '2026-12-24T10:15:30.000Z',
    source: 'NSE_FILING',
    url: 'https://nsearchives.nseindia.in/content/filings/bel.pdf',
    sourceVerification: 'OFFICIAL_PRIMARY',
    category: 'ORDER_WIN',
  }], { asOfDate: '2026-12-24' });
  const report = buildSectorRotationSidecar({ asOfDate: '2026-12-24', sectors: [], sentiment });
  assert.equal(report.topCatalystDrivers[0]?.source, 'NSE_FILING');
  assert.equal(report.topCatalystDrivers[0]?.sourceUrl, 'https://nsearchives.nseindia.in/content/filings/bel.pdf');
  assert.equal(report.topCatalystDrivers[0]?.publishedAtUtc, '2026-12-24T10:15:30.000Z');
  assert.equal(report.topCatalystDrivers[0]?.sourceVerification, 'OFFICIAL_PRIMARY');
});

test('sector catalyst driver refuses unsafe non-HTTPS source links', () => {
  const sentiment = normalizeTypedNewsSentiment([{
    symbol: 'BEL',
    headline: 'BEL receives a material defence order',
    publishedAtUtc: '2026-12-24T10:15:30.000Z',
    source: 'News RSS',
    url: 'http://example.com/story',
    category: 'ORDER_WIN',
  }], { asOfDate: '2026-12-24' });
  const report = buildSectorRotationSidecar({ asOfDate: '2026-12-24', sectors: [], sentiment });
  assert.equal(report.topCatalystDrivers[0]?.sourceUrl, null);
});
