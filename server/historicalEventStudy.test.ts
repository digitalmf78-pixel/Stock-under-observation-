import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateHistoricalEventStudy,
  type HistoricalEventBar,
  type HistoricalEventRecord,
} from './historicalEventStudy.ts';

function makeBars(start: string, closes: number[]): HistoricalEventBar[] {
  const dates: string[] = [];
  let cursor = Date.parse(`${start}T00:00:00Z`);
  while (dates.length < closes.length) {
    const date = new Date(cursor).toISOString().slice(0, 10);
    const weekday = new Date(cursor).getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(date);
    cursor += 86_400_000;
  }
  return closes.map((close, index) => ({
    date: dates[index],
    open: close,
    high: close * 1.02,
    low: close * 0.98,
    close,
    volume: 1000,
  }));
}

function makeEvent(overrides: Partial<HistoricalEventRecord> = {}): HistoricalEventRecord {
  return {
    eventId: 'event-1',
    symbol: 'ABC',
    kind: 'COMPANY_NEWS',
    direction: 'POSITIVE',
    effectiveSessionDate: '2026-01-05',
    publishedAtUtc: '2026-01-04T12:00:00.000Z',
    verification: 'OFFICIAL',
    source: 'NSE Filing',
    sourceUrl: 'https://www.nseindia.com/example',
    sectorKey: 'INDUSTRIALS',
    ...overrides,
  };
}

describe('calculateHistoricalEventStudy', () => {
  it('measures event-window return, benchmark excess, MFE and MAE from the prior close', () => {
    const stock = makeBars('2026-01-02', [100, 110, 112, 108, 115, 120, 118]);
    const benchmark = makeBars('2026-01-02', [100, 101, 102, 103, 104, 105, 106]);
    const sector = makeBars('2026-01-02', [100, 102, 104, 105, 106, 107, 108]);
    const result = calculateHistoricalEventStudy({
      events: [makeEvent()],
      barsBySymbol: { ABC: stock },
      benchmarkBars: benchmark,
      sectorBarsByKey: { INDUSTRIALS: sector },
    });

    const dayOne = result.outcomes.find((item) => item.horizonSessions === 1);
    const dayThree = result.outcomes.find((item) => item.horizonSessions === 3);
    assert.equal(dayOne?.returnPct, 10);
    assert.equal(dayOne?.benchmarkReturnPct, 1);
    assert.equal(dayOne?.benchmarkExcessPct, 9);
    assert.equal(dayOne?.sectorReturnPct, 2);
    assert.equal(dayThree?.returnPct, 8);
    assert.equal(dayThree?.mfePct, 14.24);
    assert.equal(dayThree?.maePct, 5.84);
    assert.equal(result.diagnostics.acceptedEvents, 1);
  });

  it('marks horizons without enough future sessions as pending and excludes them from summaries', () => {
    const result = calculateHistoricalEventStudy({
      events: [makeEvent()],
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 101, 102]) },
    });
    assert.equal(result.outcomes.find((item) => item.horizonSessions === 1)?.status, 'MATURED');
    assert.equal(result.outcomes.find((item) => item.horizonSessions === 5)?.status, 'PENDING');
    assert.equal(result.summaries.some((item) => item.horizonSessions === 5), false);
  });

  it('rejects impossible effective dates and timestamps without an explicit timezone', () => {
    const invalidDate = calculateHistoricalEventStudy({
      events: [makeEvent({ effectiveSessionDate: '2026-02-30' })],
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 101, 102, 103, 104, 105]) },
    });
    const localTimestamp = calculateHistoricalEventStudy({
      events: [makeEvent({ publishedAtUtc: '2026-01-04T12:00:00' })],
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 101, 102, 103, 104, 105]) },
    });
    assert.equal(invalidDate.diagnostics.excludedInvalidMetadata, 1);
    assert.equal(localTimestamp.diagnostics.excludedInvalidMetadata, 1);
    assert.equal(invalidDate.diagnostics.acceptedEvents, 0);
    assert.equal(localTimestamp.diagnostics.acceptedEvents, 0);
  });

  it('excludes unverified rumours, invalid provenance and duplicate event IDs', () => {
    const events = [
      makeEvent(),
      makeEvent({ eventId: 'rumour', verification: 'UNVERIFIED' }),
      makeEvent({ eventId: 'no-source', sourceUrl: '' }),
      makeEvent(),
    ];
    const result = calculateHistoricalEventStudy({
      events,
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 101, 102, 103, 104, 105]) },
    });
    assert.equal(result.diagnostics.acceptedEvents, 1);
    assert.equal(result.diagnostics.excludedUnverified, 1);
    assert.equal(result.diagnostics.excludedInvalidMetadata, 1);
    assert.equal(result.diagnostics.duplicateEvents, 1);
  });

  it('keeps official and secondary-media evidence in separate summary groups', () => {
    const result = calculateHistoricalEventStudy({
      events: [
        makeEvent({ eventId: 'official' }),
        makeEvent({ eventId: 'secondary', verification: 'SECONDARY_MEDIA', source: 'Reuters' }),
      ],
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 102, 103, 104, 105, 106]) },
    });
    const dayOneGroups = result.summaries.filter((item) => item.horizonSessions === 1);
    assert.equal(dayOneGroups.length, 2);
    assert.deepEqual(dayOneGroups.map((item) => item.verification).sort(), ['OFFICIAL', 'SECONDARY_MEDIA']);
  });

  it('uses confidence labels based on matured event sample count, not one-off examples', () => {
    const events = Array.from({ length: 5 }, (_, index) =>
      makeEvent({
        eventId: `event-${index}`,
        effectiveSessionDate: '2026-01-05',
      })
    );
    const result = calculateHistoricalEventStudy({
      events,
      barsBySymbol: { ABC: makeBars('2026-01-02', [100, 101, 102, 103, 104, 105]) },
    });
    assert.equal(result.summaries.find((item) => item.horizonSessions === 1)?.confidence, 'LOW');
  });
});
