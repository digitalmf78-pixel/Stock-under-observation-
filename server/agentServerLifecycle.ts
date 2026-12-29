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
