import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL('../drizzle/0000_aimi_shadow_contract.sql', import.meta.url),
  'utf8',
);

test('AIMI shadow migration checks every legacy base-table prerequisite before ALTER', () => {
  const preflightEnd = migration.indexOf('ALTER TABLE "aimi_events"');
  assert.ok(preflightEnd > 0, 'preflight must run before the first ALTER TABLE');

  const preflight = migration.slice(0, preflightEnd);
  for (const table of [
    'users',
    'aimi_events',
    'casebook_entries',
    'forecast_ledger',
    'worker_checkpoints',
  ]) {
    assert.ok(preflight.includes(`('${table}')`), `missing prerequisite check for ${table}`);
  }

  assert.match(preflight, /to_regclass/);
  assert.match(preflight, /RAISE EXCEPTION/);
  assert.match(preflight, /Apply the documented baseline\/adoption procedure first/);
  assert.match(preflight, /ERRCODE = '42P01'/);
});
