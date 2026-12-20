import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('Overview vs Results Tab Isolation Architecture', () => {
  const root = process.cwd();
  const overviewSource = fs.readFileSync(
    path.join(root, 'src', 'components', 'OverviewView.tsx'),
    'utf-8'
  );
  const resultsSource = fs.readFileSync(
    path.join(root, 'src', 'components', 'ResultsView.tsx'),
    'utf-8'
  );
  const appSource = fs.readFileSync(
    path.join(root, 'src', 'App.tsx'),
    'utf-8'
  );

  // 1. Overview Isolation: OverviewView no longer fetches /api/upcoming-results directly
  assert.equal(
    overviewSource.includes('/api/upcoming-results'),
    false,
    'OverviewView must NOT fetch /api/upcoming-results directly; upcoming results must be isolated to Results tab'
  );

  // OverviewView must link to the dedicated results tab via onNavigate('results')
  assert.ok(
    overviewSource.includes("onNavigate('results')"),
    'OverviewView must render a card/link navigating to the dedicated results tab'
  );

  // 2. Dedicated Results View: ResultsView encapsulates upcoming results observation watch
  assert.ok(
    resultsSource.includes('/api/upcoming-results'),
    'ResultsView must fetch /api/upcoming-results'
  );
  assert.ok(
    resultsSource.includes('catalystStatus'),
    'ResultsView must surface catalyst verification status'
  );
  assert.ok(
    resultsSource.includes('avwapProxyState'),
    'ResultsView must surface avwapProxy state'
  );
  assert.ok(
    resultsSource.includes('activeCapTier'),
    'ResultsView must surface active cap tier'
  );

  // 3. App.tsx Tab Key and Navigation
  assert.ok(
    appSource.includes("| 'results'"),
    "App.tsx TabKey must include 'results'"
  );
  assert.ok(
    appSource.includes("key: 'results'"),
    "App.tsx navGroups must include results tab item"
  );
  assert.ok(
    appSource.includes("<ResultsView"),
    'App.tsx must conditionally render ResultsView'
  );
});
