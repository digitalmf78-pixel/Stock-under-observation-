export async function drainAgentWorkersWithinDeadline(
  drains: readonly Promise<unknown>[],
  deadlineMs: number,
): Promise<boolean> {
  if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60_000) {
    throw new Error('Worker drain deadline must be between 1 and 60000 milliseconds');
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const settled = Promise.allSettled(drains).then((results) => results.every((result) => result.status === 'fulfilled'));
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), deadlineMs);
  });
  const completed = await Promise.race([settled, deadline]);
  if (timer) clearTimeout(timer);
  return completed;
}
