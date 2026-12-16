import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

type ReplayMode = 'selected' | 'mixed';
type ManifestEntry = { path: string; size: number; sha256: string };
type ReplayResult = {
  mode: ReplayMode;
  referenceIsoDate: string;
  bundleId: string;
  universeCount: number;
  stageCounts: Record<string, number>;
  stageSymbols: Record<string, string[]>;
  scoredCandidates: Array<Record<string, unknown>>;
  health: Record<string, unknown>;
  networkAttempts: string[];
  digest: string;
};

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildInputManifest(rootDir: string): ManifestEntry[] {
  const entries: ManifestEntry[] = [];
  const visit = (dir: string, relativeDir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolutePath = path.join(dir, entry.name);
      const relativePath = path.posix.join(relativeDir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Replay input contains a symlink: ${relativePath}`);
      if (entry.isDirectory()) visit(absolutePath, relativePath);
      else if (entry.isFile()) {
        const stat = fs.statSync(absolutePath);
        entries.push({ path: relativePath, size: stat.size, sha256: sha256File(absolutePath) });
      }
    }
  };
  for (const name of ['data', 'outputs']) {
    const source = path.join(rootDir, name);
    assert.ok(fs.existsSync(source), `Required replay input directory missing: ${name}`);
    visit(source, name);
  }
  return entries;
}

function copyReplayInputs(sourceRoot: string, targetRoot: string): void {
  fs.mkdirSync(targetRoot, { recursive: true });
  for (const name of ['data', 'outputs']) {
    fs.cpSync(path.join(sourceRoot, name), path.join(targetRoot, name), {
      recursive: true,
      dereference: true,
      preserveTimestamps: true,
    });
  }
}

function runReplay(params: {
  repoRoot: string;
  bundleRoot: string;
  tempRoot: string;
  mode: ReplayMode;
  runIndex: number;
  bundleId: string;
}): ReplayResult {
  const { repoRoot, bundleRoot, tempRoot, mode, runIndex, bundleId } = params;
  const runRoot = path.join(tempRoot, `${mode}-${runIndex}`);
  copyReplayInputs(bundleRoot, runRoot);
  const beforeManifest = buildInputManifest(runRoot);
  assert.deepEqual(beforeManifest, buildInputManifest(bundleRoot), 'Replay clone differs from immutable input bundle.');

  const require = createRequire(import.meta.url);
  const tsxLoader = require.resolve('tsx/esm');
  const workerPath = path.join(repoRoot, 'tests', 'helpers', 'module12FrozenReplayWorker.ts');
  const child = spawnSync(process.execPath, ['--import', tsxLoader, workerPath], {
    cwd: runRoot,
    encoding: 'utf8',
    timeout: 12 * 60 * 1000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      MODULE12_REPLAY_MODE: mode,
      MODULE12_REPLAY_REFERENCE_DATE: '2026-12-11',
      MODULE12_REPLAY_BUNDLE_ID: bundleId,
    },
  });

  try {
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.status, 0, `Replay worker failed (status ${child.status}). stderr: ${child.stderr}\nstdout: ${child.stdout.slice(-5000)}`);
    const marker = child.stdout.split('\n').find((line) => line.startsWith('MODULE12_REPLAY_JSON='));
    assert.ok(marker, `Replay worker did not emit machine-readable output. stderr: ${child.stderr}`);
    const result = JSON.parse(marker.slice('MODULE12_REPLAY_JSON='.length)) as ReplayResult;
    assert.equal(result.mode, mode);
    assert.equal(result.bundleId, bundleId);
    assert.deepEqual(result.networkAttempts, [], 'Offline replay attempted outbound network access.');
    assert.equal(result.health.dataContinuityStatus, 'COMPLETE', 'Frozen Bhavcopy archive is not complete.');
    assert.equal(result.health.latestValidatedEodDate, result.health.latestExpectedEodDate);
    assert.ok(String(result.health.latestValidatedEodDate) <= result.referenceIsoDate);
    assert.ok(result.universeCount > 0, 'Replay produced an empty NSE universe.');
    return result;
  } finally {
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
}

test('Module 12 frozen recommendation candidate replay is isolated, offline, and reproducible', {
  timeout: 30 * 60 * 1000,
}, () => {
  const repoRoot = process.cwd();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'module12-frozen-replay-'));
  const bundleRoot = path.join(tempRoot, 'immutable-bundle');
  const originalRepoManifest = buildInputManifest(repoRoot);

  try {
    copyReplayInputs(repoRoot, bundleRoot);
    const inputManifest = buildInputManifest(bundleRoot);
    const bundleId = createHash('sha256').update(JSON.stringify(inputManifest)).digest('hex');

    const selectedA = runReplay({ repoRoot, bundleRoot, tempRoot, mode: 'selected', runIndex: 1, bundleId });
    const selectedB = runReplay({ repoRoot, bundleRoot, tempRoot, mode: 'selected', runIndex: 2, bundleId });
    const mixedA = runReplay({ repoRoot, bundleRoot, tempRoot, mode: 'mixed', runIndex: 1, bundleId });
    const mixedB = runReplay({ repoRoot, bundleRoot, tempRoot, mode: 'mixed', runIndex: 2, bundleId });

    const stable = (result: ReplayResult) => ({
      universeCount: result.universeCount,
      stageCounts: result.stageCounts,
      stageSymbols: result.stageSymbols,
      scoredCandidates: result.scoredCandidates,
      health: result.health,
    });
    assert.deepEqual(stable(selectedA), stable(selectedB), 'Selected-series replay was not reproducible.');
    assert.deepEqual(stable(mixedA), stable(mixedB), 'Mixed-series replay was not reproducible.');
    assert.equal(selectedA.referenceIsoDate, mixedA.referenceIsoDate);
    assert.equal(selectedA.bundleId, mixedA.bundleId);

    const report = {
      schemaVersion: 1,
      rankingStatus: selectedA.scoredCandidates.length && mixedA.scoredCandidates.length ? "COMPARABLE" : "INCONCLUSIVE_EMPTY_POOL",
      sourceCommit: process.env.GITHUB_SHA || 'LOCAL',
      replayScope: 'deterministic pre-analysis recommendation candidate pool; V3/live quote-news enrichment NOT RUN',
      bundleId,
      inputManifest,
      selectedSeries: { first: selectedA, repeat: selectedB },
      mixedSeries: { first: mixedA, repeat: mixedB },
      comparison: {
        stageCountDeltaMixedMinusSelected: Object.fromEntries(
          Object.keys(selectedA.stageCounts).map((key) => [
            key,
            (mixedA.stageCounts[key] ?? 0) - (selectedA.stageCounts[key] ?? 0),
          ])
        ),
        selectedTop20: selectedA.stageSymbols.top20,
        mixedTop20: mixedA.stageSymbols.top20,
      },
    };

    const artifactRoot = process.env.RUNNER_TEMP || tempRoot;
    const artifactDir = path.join(artifactRoot, 'module12-frozen-replay');
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, 'module12-frozen-replay-evidence.json'), JSON.stringify(report, null, 2));

    assert.deepEqual(buildInputManifest(repoRoot), originalRepoManifest, 'Replay mutated the checked-out repository input files.');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
