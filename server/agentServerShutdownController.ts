import { drainAgentWorkersWithinDeadline } from './agentWorkerShutdown.ts';
import { registerAgentServerShutdownSignals, type AgentShutdownSignalSource } from './agentServerLifecycle.ts';

export interface AgentServerStoppable {
  stop(): Promise<void>;
}

export interface AgentServerShutdownOptions {
  signalSource: AgentShutdownSignalSource;
  beginShutdown: () => boolean;
  getSchedulers: () => readonly AgentServerStoppable[];
  closeVite: () => Promise<void> | void;
  closeHttpServer: (callback: (error?: Error) => void) => void;
  exit: (code: number) => void;
  logError: (message: string) => void;
  drainDeadlineMs?: number;
  hardStopMs?: number;
}

export function registerAgentServerShutdown(options: AgentServerShutdownOptions): () => void {
  const drainDeadlineMs = options.drainDeadlineMs ?? 9_000;
  const hardStopMs = options.hardStopMs ?? 10_000;

  const shutdown = () => {
    if (!options.beginShutdown()) return;

    const schedulers = [...options.getSchedulers()];
    const hardStop = setTimeout(() => {
      options.logError('[AIMI shutdown] worker drain deadline exceeded; forcing process exit.');
      options.exit(1);
    }, hardStopMs);
    hardStop.unref();

    void (async () => {
      const drainCompleted = await drainAgentWorkersWithinDeadline(
        schedulers.map((scheduler) => Promise.resolve().then(() => scheduler.stop())),
        drainDeadlineMs,
      );
      if (!drainCompleted) {
        options.logError('[AIMI shutdown] one or more workers did not drain before deadline.');
      }

      let viteCloseFailed = false;
      await Promise.resolve().then(() => options.closeVite()).catch((error) => {
        viteCloseFailed = true;
        options.logError(`[AIMI shutdown] Vite close failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      options.closeHttpServer((error) => {
        clearTimeout(hardStop);
        if (error) {
          options.logError(`[AIMI shutdown] HTTP server close failed: ${error.message}`);
        }
        options.exit(drainCompleted && !viteCloseFailed && !error ? 0 : 1);
      });
    })().catch((error) => {
      options.logError(`[shutdown] cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  registerAgentServerShutdownSignals(options.signalSource, shutdown);
  return shutdown;
}
