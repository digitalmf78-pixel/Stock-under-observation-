export interface FundamentalBatchRefreshResult {
  succeeded?: string[];
  failed?: string[];
  message?: string;
}

export interface FundamentalBatchRefreshNotice {
  tone: 'ok' | 'warn' | 'err';
  text: string;
}

/** Zero failures is a successful no-op when every candidate is already current. */
export function buildFundamentalBatchRefreshNotice(
  result: FundamentalBatchRefreshResult
): FundamentalBatchRefreshNotice {
  const succeededCount = result.succeeded?.length ?? 0;
  const failedCount = result.failed?.length ?? 0;
  const tone = failedCount === 0 ? 'ok' : succeededCount > 0 ? 'warn' : 'err';
  const text =
    result.message ||
    `Fundamental batch refresh completed: ${succeededCount} succeeded, ${failedCount} failed.`;
  return { tone, text };
}
