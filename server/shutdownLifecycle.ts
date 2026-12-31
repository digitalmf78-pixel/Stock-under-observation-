export interface ShutdownSignalSource {
  once(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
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
    options.cancelPendingStartup();
    options.stopSchedulers();
    let hardTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => options.exit(0), hardTimeoutMs);
    hardTimer.unref?.();
    shutdownPromise = (async () => {
      try {
        const startupQueue = options.getStartupQueue();
        if (startupQueue) {
          let drainTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              startupQueue.then(() => undefined, () => undefined),
              new Promise<void>((resolve) => { drainTimer = setTimeout(resolve, startupDrainTimeoutMs); }),
            ]);
          } finally {
            if (drainTimer) clearTimeout(drainTimer);
          }
        }
        await options.closeVite().catch(() => undefined);
        await options.closeHttpServer();
        if (hardTimer) clearTimeout(hardTimer);
        hardTimer = null;
        options.exit(0);
      } catch (error) {
        options.onError?.(error);
        if (hardTimer) clearTimeout(hardTimer);
        hardTimer = null;
        options.exit(1);
      }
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
