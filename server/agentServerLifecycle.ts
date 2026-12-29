export interface AgentServerLifecycle {
  isShuttingDown(): boolean;
  scheduleStartup(callback: () => void, delayMs?: number): void;
  beginShutdown(): boolean;
}

export function createAgentServerLifecycle(): AgentServerLifecycle {
  let shuttingDown = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;

  return {
    isShuttingDown() {
      return shuttingDown;
    },
    scheduleStartup(callback, delayMs = 150) {
      if (shuttingDown) return;
      if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60_000) {
        throw new Error('Startup delay must be between 0 and 60000 milliseconds');
      }
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = setTimeout(() => {
        startupTimer = null;
        if (!shuttingDown) callback();
      }, delayMs);
      startupTimer.unref?.();
    },
    beginShutdown() {
      if (shuttingDown) return false;
      shuttingDown = true;
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      return true;
    },
  };
}


export interface AgentShutdownSignalSource {
  on(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}

export function registerAgentServerShutdownSignals(
  signalSource: AgentShutdownSignalSource,
  shutdown: () => void,
): void {
  // Keep handlers installed until process exit. The shutdown callback itself is idempotent,
  // so repeated signals cannot fall through to Node's default immediate termination.
  signalSource.on('SIGTERM', shutdown);
  signalSource.on('SIGINT', shutdown);
}
