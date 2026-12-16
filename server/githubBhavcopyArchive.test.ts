import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchBhavcopyArchiveWorkflow } from './githubBhavcopyArchive.ts';

test('Bhavcopy archive dispatch clearly reports missing Google AI Studio secret', async () => {
  let called = false;
  const result = await dispatchBhavcopyArchiveWorkflow({
    env: {},
    fetchImpl: (async () => {
      called = true;
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });
  assert.equal(result.status, 'NOT_CONFIGURED');
  assert.match(result.message, /BHAVCOPY_GITHUB_TOKEN/);
  assert.equal(called, false);
});

test('Bhavcopy archive dispatch triggers the main-branch GitHub workflow without exposing token', async () => {
  let requestUrl = '';
  let requestInit: RequestInit | undefined;
  const result = await dispatchBhavcopyArchiveWorkflow({
    env: {
      BHAVCOPY_GITHUB_TOKEN: 'test-secret-token',
      BHAVCOPY_GITHUB_REPOSITORY: 'digitalmf78-pixel/Stock-under-observation-',
      BHAVCOPY_ARCHIVE_WORKFLOW: 'bhavcopy-archive.yml',
      BHAVCOPY_ARCHIVE_REF: 'main',
    },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });

  assert.equal(result.status, 'TRIGGERED');
  assert.match(requestUrl, /actions\/workflows\/bhavcopy-archive\.yml\/dispatches$/);
  assert.equal((requestInit?.headers as Record<string, string>).Authorization, 'Bearer test-secret-token');
  assert.deepEqual(JSON.parse(String(requestInit?.body)), { ref: 'main', return_run_details: true });
  assert.equal(JSON.stringify(result).includes('test-secret-token'), false);
});

test('Bhavcopy archive dispatch normalizes a GitHub HTTPS clone URL from deployment secrets', async () => {
  let requestUrl = '';
  const result = await dispatchBhavcopyArchiveWorkflow({
    env: {
      BHAVCOPY_GITHUB_TOKEN: 'test-secret-token',
      BHAVCOPY_GITHUB_REPOSITORY: 'https://github.com/digitalmf78-pixel/Stock-under-observation-.git',
      BHAVCOPY_ARCHIVE_WORKFLOW: 'bhavcopy-archive.yml',
      BHAVCOPY_ARCHIVE_REF: 'main',
    },
    fetchImpl: (async (input: RequestInfo | URL) => {
      requestUrl = String(input);
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });
  assert.equal(result.status, 'TRIGGERED');
  assert.match(requestUrl, /api\.github\.com\/repos\/digitalmf78-pixel\/Stock-under-observation-\//);
});

test('Bhavcopy archive dispatch accepts SSH clone URLs and rejects unsupported hosts', async () => {
  let requestUrl = '';
  const accepted = await dispatchBhavcopyArchiveWorkflow({
    env: {
      BHAVCOPY_GITHUB_TOKEN: 'test-secret-token',
      BHAVCOPY_GITHUB_REPOSITORY: 'git@github.com:digitalmf78-pixel/Stock-under-observation-.git',
    },
    fetchImpl: (async (input: RequestInfo | URL) => {
      requestUrl = String(input);
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });
  assert.equal(accepted.status, 'TRIGGERED');
  assert.match(requestUrl, /api\.github\.com\/repos\/digitalmf78-pixel\/Stock-under-observation-\//);

  const rejected = await dispatchBhavcopyArchiveWorkflow({
    env: {
      BHAVCOPY_GITHUB_TOKEN: 'test-secret-token',
      BHAVCOPY_GITHUB_REPOSITORY: 'https://example.com/digitalmf78-pixel/Stock-under-observation-.git',
    },
    fetchImpl: (async () => {
      throw new Error('fetch must not run for an unsupported host');
    }) as typeof fetch,
  });
  assert.equal(rejected.status, 'FAILED');
  assert.match(rejected.message, /repository configuration is invalid/i);
});

test('Bhavcopy archive dispatch reports GitHub permission failures safely', async () => {
  const result = await dispatchBhavcopyArchiveWorkflow({
    env: { BHAVCOPY_GITHUB_TOKEN: 'test-secret-token' },
    fetchImpl: (async () =>
      new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch,
  });

  assert.equal(result.status, 'FAILED');
  assert.match(result.message, /HTTP 403/);
  assert.equal(result.message.includes('test-secret-token'), false);
});

test('concurrent dispatches return distinct trusted run URLs and never claim persistence', async () => {
  const dispatch = (id: unknown) => dispatchBhavcopyArchiveWorkflow({
    env: { BHAVCOPY_GITHUB_TOKEN: 'test-only', BHAVCOPY_GITHUB_REPOSITORY: 'org/archive' },
    fetchImpl: (async () => Response.json({ workflow_run_id: id, html_url: 'https://invalid.example' })) as typeof fetch,
  });
  const [a, b, invalid] = await Promise.all([dispatch(101), dispatch(102), dispatch(-1)]);
  assert.equal(a.workflowUrl, 'https://github.com/org/archive/actions/runs/101');
  assert.equal(b.runId, 102);
  assert.match(b.message, /102.*unconfirmed/);
  assert.equal(invalid.runId, undefined);
  assert.match(invalid.message, /unavailable/);
});
