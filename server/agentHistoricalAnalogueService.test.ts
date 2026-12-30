import test from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  createAgentHistoricalAnalogueService,
  type AgentHistoricalAnalogueServiceDependencies,
} from './agentHistoricalAnalogueService.ts';
import type { AgentForecastIssue } from './agentForecastLedger.ts';
import type { HistoricalPriceHistory } from './agentHistoricalAnalogueModel.ts';

function dates(count: number): string[] {
  const out: string[] = [];
  const d = new Date('2026-01-01T00:00:00.000Z');
  while (out.length < count) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function histories(symbolCount: number): HistoricalPriceHistory[] {
  const sessions = dates(160);
  return Array.from({ length: symbolCount }, (_, s) => {
    const symbol = `SYM${String(s).padStart(2, '0')}`;
    const bars: DailyBhavRow[] = sessions.map((date, i) => {
      const close = 100 + s * 3 + i * 0.1 + Math.sin(i / 4 + s) * 2 + Math.cos(i / 9) * 1.5;
      return {
        date, symbol, series: 'EQ', prevClose: close * 0.999,
        open: close * 0.998, high: close * 1.01, low: close * 0.99,
        close, avgPrice: close, volume: 10_000 + i * 10 + s * 30,
        turnoverLacs: 100, trades: 500, delivQty: 5_000, delivPer: 50,
      };
    });
    return { symbol, bars };
  });
}


test('historical analogue uses validated EOD session when audit reference date is newer', async () => {
  const data = histories(40);
  const validatedSession = data[0]!.bars.at(-1)!.date;
  const nextCalendarDate = new Date(Date.parse(validatedSession + 'T00:00:00.000Z') + 24 * 60 * 60_000).toISOString().slice(0, 10);
  const recorded: AgentForecastIssue[] = [];
  const service = createAgentHistoricalAnalogueService({
    priceSource: {
      getLatestValidatedSessionDate: () => validatedSession,
      getValidatedSessionCloseUtc: () => validatedSession + 'T10:00:00.000Z',
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      async issue(input) {
        recorded.push(input);
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    now: () => new Date(nextCalendarDate + 'T02:00:00.000Z'),
  });
  const result = await service.generateAndRecord('SYM00', 5);
  assert.equal(result.status, 'RECORDED');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.asOfSessionDate, validatedSession);
  assert.equal(recorded[0]!.trainingDataCutoffDate, validatedSession);
});

test('historical analogue service appends a deterministic issue to the immutable ledger', async () => {
  const data = histories(40);
  const asOf = data[0]!.bars.at(-1)!.date;
  const recorded: AgentForecastIssue[] = [];
  const deps: AgentHistoricalAnalogueServiceDependencies = {
    priceSource: {
      getLatestValidatedSessionDate: () => asOf,
      getValidatedSessionCloseUtc: () => asOf + 'T10:00:00.000Z',
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      issue: async input => {
        recorded.push(input);
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    casebook: {
      async listSymbolEvidence(symbol, options) {
        assert.equal(symbol, 'SYM00');
        assert.equal(options.eventCutoffUtc, new Date(Date.parse(asOf + 'T10:00:00.000Z')).toISOString());
        return [{
          eventId: 'a'.repeat(64),
          eventType: 'NEWS_ITEM',
          source: 'NSE',
          eventTimeUtc: new Date(Date.parse(options.eventCutoffUtc) - 60 * 60_000).toISOString(),
          observedAtUtc: '2026-12-29T01:00:00.000Z',
          ingestedAtUtc: '2026-12-29T01:00:01.000Z',
          casebookLinkedAtUtc: '2026-12-29T01:00:02.000Z',
          sourceUrl: 'https://www.nseindia.com/example',
          headline: 'Verified company filing',
          sourceVerification: 'OFFICIAL_PRIMARY',
          stale: false,
        }, {
          eventId: 'b'.repeat(64),
          eventType: 'NEWS_ITEM',
          source: 'GNEWS',
          eventTimeUtc: new Date(Date.parse(options.eventCutoffUtc) - 30 * 60_000).toISOString(),
          observedAtUtc: '2026-12-29T01:00:00.000Z',
          ingestedAtUtc: '2026-12-29T01:00:02.000Z',
          sourceUrl: 'http://unsafe.example/article',
          headline: 'Unverified syndicated item',
          sourceVerification: 'UNVERIFIED',
          unsafeOrMissingSourceUrl: true,
          stale: true,
        }];
      },
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  };
  const service = createAgentHistoricalAnalogueService(deps);
  const result = await service.generateAndRecord('sym00', 20);
  assert.equal(result.status, 'RECORDED');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.symbol, 'SYM00');
  assert.equal(recorded[0]!.horizon, 20);
  assert.equal(recorded[0]!.target, 'CLOSE_ABOVE_BASELINE');
  assert.equal(recorded[0]!.probabilityBasis, 'DETERMINISTIC_MODEL');
  assert.ok(recorded[0]!.confidenceInterval95Pct);
  assert.ok((recorded[0]!.effectiveSampleSize ?? 0) > 0);
  assert.equal(recorded[0]!.asOfSessionDate, asOf);
  assert.equal(recorded[0]!.trainingDataCutoffDate, asOf);
  assert.equal(recorded[0]!.evidenceRefs.length, 2);
  assert.equal(recorded[0]!.evidenceRefs[0]!.refType, 'AGENT_EVENT');
  assert.equal(recorded[0]!.evidenceRefs[0]!.refId, 'a'.repeat(64));
  assert.equal(recorded[0]!.evidenceRefs[0]!.verification, 'OFFICIAL_PRIMARY');
  assert.equal(recorded[0]!.evidenceRefs[0]!.ingestedAtUtc, '2026-12-29T01:00:01.000Z');
  assert.equal(recorded[0]!.evidenceRefs[0]!.casebookLinkedAtUtc, '2026-12-29T01:00:02.000Z');
  assert.equal(recorded[0]!.evidenceRefs[0]!.freshness, 'FRESH');
  assert.equal(recorded[0]!.evidenceRefs[1]!.sourceUrl, null);
  assert.equal(recorded[0]!.evidenceRefs[1]!.verification, 'UNVERIFIED');
  assert.equal(recorded[0]!.evidenceRefs[1]!.freshness, 'STALE');
  assert.match(recorded[0]!.trainingDatasetHash, /^[a-f0-9]{64}$/);
});

test('historical analogue service never writes a forecast when analogue breadth is inadequate', async () => {
  const data = histories(5);
  const asOf = data[0]!.bars.at(-1)!.date;
  let writes = 0;
  const service = createAgentHistoricalAnalogueService({
    priceSource: {
      getLatestValidatedSessionDate: () => asOf,
      getValidatedSessionCloseUtc: () => asOf + 'T10:00:00.000Z',
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      issue: async input => {
        writes++;
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });
  const result = await service.generateAndRecord('SYM00', 20);
  assert.equal(result.status, 'INSUFFICIENT_ANALOGUES');
  assert.equal(writes, 0);
});


test('forecast evidence cutoff never extends beyond issue time during the trading session', async () => {
  const data = histories(40);
  const asOf = data[0]!.bars.at(-1)!.date;
  const issuedAt = new Date(asOf + 'T08:45:00.000Z');
  const capturedOptions: Array<{ eventCutoffUtc: string; observedCutoffUtc: string; sinceEventUtc: string; limit?: number }> = [];
  const recorded: AgentForecastIssue[] = [];
  const service = createAgentHistoricalAnalogueService({
    priceSource: {
      getLatestValidatedSessionDate: () => asOf,
      getValidatedSessionCloseUtc: () => asOf + 'T10:00:00.000Z',
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      async issue(input) {
        recorded.push(input);
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    casebook: {
      async listSymbolEvidence(_symbol, options) {
        capturedOptions.push(options);
        return [];
      },
    },
    now: () => issuedAt,
  });
  const result = await service.generateAndRecord('SYM00', 5);
  assert.equal(result.status, 'RECORDED');
  assert.equal(capturedOptions[0]?.eventCutoffUtc, issuedAt.toISOString());
  assert.equal(capturedOptions[0]?.observedCutoffUtc, issuedAt.toISOString());
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.evidenceRefs.length, 0);
  assert.ok(recorded[0]!.limitations.some(item => item.includes('No qualifying same-symbol event evidence')));
});

test('forecast remains recordable with an explicit limitation when Casebook evidence is unavailable', async () => {
  const data = histories(40);
  const asOf = data[0]!.bars.at(-1)!.date;
  const recorded: AgentForecastIssue[] = [];
  const service = createAgentHistoricalAnalogueService({
    priceSource: {
      getLatestValidatedSessionDate: () => asOf,
      getValidatedSessionCloseUtc: () => asOf + 'T10:00:00.000Z',
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      async issue(input) {
        recorded.push(input);
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    casebook: {
      async listSymbolEvidence() {
        throw new Error('CASEBOOK_TEMPORARILY_UNAVAILABLE');
      },
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });
  const result = await service.generateAndRecord('SYM00', 5);
  assert.equal(result.status, 'RECORDED');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.evidenceRefs.length, 0);
  assert.ok(recorded[0]!.limitations.some(item => item.includes('could not be read at issue time')));
});


test('historical analogue fails closed for special sessions without an authoritative exchange close time', async () => {
  const data = histories(40);
  const asOf = data[0]!.bars.at(-1)!.date;
  let writes = 0;
  const service = createAgentHistoricalAnalogueService({
    priceSource: {
      getLatestValidatedSessionDate: () => asOf,
      getValidatedSessionCloseUtc: () => null,
      getAllHistoricalPriceHistories: () => data,
    },
    ledger: {
      issue: async input => {
        writes++;
        return { duplicate: false, event: { forecastId: input.forecastId, eventType: 'ISSUED' } };
      },
    },
    now: () => new Date(asOf + 'T12:00:00.000Z'),
  });
  const result = await service.generateAndRecord('SYM00', 5);
  assert.equal(result.status, 'DATA_QUALITY_BLOCKED');
  assert.equal(writes, 0);
});
