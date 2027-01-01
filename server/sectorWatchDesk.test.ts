import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSectorWatchDesk } from './brainDepartments.ts';
import type { LiveSectorIndexItem, LiveSectorRotationResponse, SectorSentimentItem } from '../src/types/trading.ts';

const sessionDate = '2026-12-24';
const eod = [{ sector: 'Technology', avgChangePct: -0.5 }] as SectorSentimentItem[];
const live = {
  available: true, status: 'PARTIAL', isMarketLive: false, lastMarketDateIst: sessionDate,
  fetchedAtUtc: '2026-12-27T07:00:00Z',
  items: [
    { sector: 'Flat', available: true, changePct: null, universeLiveAvgChangePct: 0 },
    { sector: 'Weak', available: true, changePct: -0.3 },
    { sector: 'Missing', available: true, changePct: null },
    { sector: 'Stale', available: false, changePct: 9 },
  ] as LiveSectorIndexItem[],
} as LiveSectorRotationResponse;

test('sector desk ranks only measured returns and uses the exchange date for a closing snapshot', t => {
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sector-watch-ranking-'));
  t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
  const inputs = { sessionDate, brainDir, liveSectorSnapshot: live, eodSectorSentiment: eod, announcementsSnapshot: null };
  const run = runSectorWatchDesk(inputs);
  assert.deepEqual(run.snapshot.laggingSectors.map(row => row.sector), ['Weak', 'Flat']);
  assert.equal(run.snapshot.topSectors[0].primaryChangePct, 0);
  assert.equal(run.snapshot.feedSource, 'CLOSING_SNAPSHOT');
  assert.equal(run.snapshot.feedAsOf, sessionDate);
  assert.equal(runSectorWatchDesk(inputs).skippedAsDuplicate, true);

  const saved = { ...run.snapshot, rankingVersion: undefined };
  fs.writeFileSync(path.join(brainDir, 'sector_watch_desk.json'), JSON.stringify(saved));
  const migrated = runSectorWatchDesk(inputs);
  assert.equal(migrated.skippedAsDuplicate, false);
  assert.equal(migrated.snapshot.sessionsProcessed, 1);
  assert.equal(migrated.snapshot.rollingHistory.length, 1);

  const newer = { ...live, lastMarketDateIst: '2026-12-28', isMarketLive: true };
  const refreshed = runSectorWatchDesk({ ...inputs, liveSectorSnapshot: newer, force: true, marketAsOfDate: '2026-12-28' });
  assert.equal(refreshed.snapshot.feedSource, 'LIVE_DAMPED');
  assert.equal(refreshed.snapshot.rollingHistory[0].feedAsOf, '2026-12-28');
  const restored = runSectorWatchDesk(inputs);
  assert.equal(restored.skippedAsDuplicate, false);
  assert.equal(restored.snapshot.feedAsOf, sessionDate);

  for (const bad of [{ lastMarketDateIst: null }, { lastMarketDateIst: '2026-12-28' },
    { status: 'DATA NOT AVAILABLE' as const }, { items: live.items.slice(2) }]) {
    const result = runSectorWatchDesk({ ...inputs, force: true, liveSectorSnapshot: { ...live, ...bad } });
    assert.equal(result.snapshot.feedSource, 'EOD_FALLBACK');
    assert.equal(result.snapshot.topSectors[0].sector, 'Technology');
  }
  const missing = runSectorWatchDesk({ ...inputs, force: true, liveSectorSnapshot: null,
    eodSectorSentiment: [{ sector: 'Missing', avgChangePct: NaN } as SectorSentimentItem] });
  assert.equal(missing.snapshot.feedSource, 'UNAVAILABLE');
  assert.deepEqual(missing.snapshot.topSectors, []);
  assert.deepEqual(missing.snapshot.laggingSectors, []);
});
