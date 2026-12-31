export interface ShutdownSignalSource {
  once(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}
export function stopAllSchedulers(stoppers: Array<(() => void) | null | undefined>): unknown[] {
  const errors: unknown[] = [];
  for (const stop of stoppers) {
    if (!stop) continue;
    try { stop(); } catch (error) { errors.push(error); }
  }
  return errors;
}

export interface GracefulShutdownOptions {
  signalSource: ShutdownSignalSource;
  cancelPendingStartup: () => void;
  stopSchedulers: () => void;
  getStartupQueue: () => Promise<void> | null;
  closeVite: () => Promise<void>;
  closeHttpServer: () => Promise<void>;
  exit: (code: number) => void;
  onError?: (error: unknown) => void;
  startupDrainTimeoutMs?: number;
  hardTimeoutMs?: number;
}
export function createGracefulShutdown(options: GracefulShutdownOptions): {
  shutdown: () => Promise<void>;
  install: () => void;
} {
  const startupDrainTimeoutMs = options.startupDrainTimeoutMs ?? 8_000;
  const hardTimeoutMs = options.hardTimeoutMs ?? 10_000;
  let shutdownPromise: Promise<void> | null = null;
  let installed = false;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    let hardDeadlineExpired = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      hardDeadlineExpired = true;
      options.exit(1);
    }, hardTimeoutMs);
    hardTimer.unref?.();
    shutdownPromise = (async () => {
      const errors: unknown[] = [];
      const attempt = async (operation: () => void | Promise<void>) => {
        try {
          await operation();
        } catch (error) {
          errors.push(error);
          options.onError?.(error);
        }
      };

      await attempt(options.cancelPendingStartup);
      await attempt(options.stopSchedulers);

      const startupQueue = options.getStartupQueue();
      if (startupQueue) {
        let drainTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            startupQueue.then(() => undefined, (error) => {
              errors.push(error);
              options.onError?.(error);
            }),
            new Promise<void>((resolve) => { drainTimer = setTimeout(resolve, startupDrainTimeoutMs); }),
          ]);
        } finally {
          if (drainTimer) clearTimeout(drainTimer);
        }
      }

      await attempt(options.closeVite);
      await attempt(options.closeHttpServer);
      if (hardTimer) clearTimeout(hardTimer);
      hardTimer = null;
      if (!hardDeadlineExpired) options.exit(errors.length === 0 ? 0 : 1);
    })();
    return shutdownPromise;
  };
  const install = (): void => {
    if (installed) return;
    installed = true;
    options.signalSource.once('SIGTERM', () => { void shutdown(); });
    options.signalSource.once('SIGINT', () => { void shutdown(); });
  };
  return { shutdown, install };
}
