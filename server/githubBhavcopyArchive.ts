export type BhavcopyArchiveDispatchStatus = 'TRIGGERED' | 'NOT_CONFIGURED' | 'FAILED';

export interface BhavcopyArchiveDispatchResult {
  status: BhavcopyArchiveDispatchStatus;
  message: string;
  workflowUrl?: string;
}

export interface BhavcopyArchiveDispatchOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

/**
 * Ask GitHub Actions to persist the already-validated daily Bhavcopy archive.
 * The GitHub token is read only on the server and is never returned to the client.
 */
export async function dispatchBhavcopyArchiveWorkflow(
  options: BhavcopyArchiveDispatchOptions = {}
): Promise<BhavcopyArchiveDispatchResult> {
  const env = options.env ?? process.env;
  const token = (env.BHAVCOPY_GITHUB_TOKEN ?? '').trim();
  if (!token) {
    return {
      status: 'NOT_CONFIGURED',
      message:
        'Local Bhavcopy sync completed, but permanent GitHub storage is not configured. Add BHAVCOPY_GITHUB_TOKEN in Google AI Studio Secrets.',
    };
  }

  const repository = (env.BHAVCOPY_GITHUB_REPOSITORY || 'digitalmf78-pixel/Stock-under-observation-').trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    return {
      status: 'FAILED',
      message: 'Bhavcopy archive repository configuration is invalid.',
    };
  }

  const workflow = (env.BHAVCOPY_ARCHIVE_WORKFLOW || 'bhavcopy-archive.yml').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(workflow)) {
    return {
      status: 'FAILED',
      message: 'Bhavcopy archive workflow configuration is invalid.',
    };
  }

  const ref = (env.BHAVCOPY_ARCHIVE_REF || 'main').trim();
  if (!/^[A-Za-z0-9_./-]+$/.test(ref)) {
    return {
      status: 'FAILED',
      message: 'Bhavcopy archive branch configuration is invalid.',
    };
  }

  const url = `https://api.github.com/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref }),
      signal: AbortSignal.timeout(12_000),
    });

    if (response.status === 204) {
      return {
        status: 'TRIGGERED',
        message: 'GitHub archive sync queued. Validated Bhavcopy CSV files will be committed to the repository after the workflow completes.',
        workflowUrl: `https://github.com/${repository}/actions/workflows/${workflow}`,
      };
    }

    let detail = '';
    try {
      const payload = (await response.json()) as { message?: unknown };
      if (typeof payload.message === 'string') detail = payload.message.slice(0, 240);
    } catch {
      // Do not expose response bodies or request headers in the client error.
    }
    return {
      status: 'FAILED',
      message: `GitHub archive sync could not be queued (HTTP ${response.status})${detail ? `: ${detail}` : ''}. Check the token's Actions permission and workflow availability.`,
      workflowUrl: `https://github.com/${repository}/actions/workflows/${workflow}`,
    };
  } catch (error) {
    return {
      status: 'FAILED',
      message: `GitHub archive sync request failed: ${error instanceof Error ? error.message : 'network error'}`,
      workflowUrl: `https://github.com/${repository}/actions/workflows/${workflow}`,
    };
  }
}
