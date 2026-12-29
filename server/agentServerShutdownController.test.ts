import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const childProcessSignalTestsSupported = process.platform !== 'win32';

async function startSignalTestChild(source: string) {
  const child = spawn(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    source,
  ], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { output += chunk; });
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`child did not become ready; stdout=${output}; stderr=${stderr}`)), 5_000);
    const onData = (chunk: string) => {
      if ((output + chunk).includes('READY')) {
        clearTimeout(timeout);
        child.stdout.off('data', onData);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`child exited before READY (code=${code}, signal=${signal}); stdout=${output}; stderr=${stderr}`));
    });
  });

  return {
    child,
    getOutput: () => output,
    getStderr: () => stderr,
  };
}

test('real SIGTERM drains a worker and exits cleanly through the server shutdown controller', {
  skip: !childProcessSignalTestsSupported,
}, async () => {
  const source = `
    import { registerAgentServerShutdown } from './server/agentServerShutdownController.ts';
    let shuttingDown = false;
    registerAgentServerShutdown({
      signalSource: process,
      beginShutdown: () => { if (shuttingDown) return false; shuttingDown = true; return true; },
      getSchedulers: () => [{ stop: async () => { await new Promise(resolve => setTimeout(resolve, 25)); console.log('WORKER_DRAINED'); } }],
      closeVite: async () => {},
      closeHttpServer: (callback) => setImmediate(callback),
      exit: (code) => process.exit(code),
      logError: (message) => console.error(message),
      drainDeadlineMs: 500,
      hardStopMs: 1_000,
    });
    console.log('READY');
  `;
  const child = await startSignalTestChild(source);
  child.child.kill('SIGTERM');
  const [code, signal] = await once(child.child, 'exit') as [number | null, NodeJS.Signals | null];
  assert.equal(signal, null);
  assert.equal(code, 0, child.getStderr());
  assert.match(child.getOutput(), /WORKER_DRAINED/);
});

test('hung worker hits bounded drain deadline and exits non-zero after HTTP close', {
  skip: !childProcessSignalTestsSupported,
}, async () => {
  const source = `
    import { registerAgentServerShutdown } from './server/agentServerShutdownController.ts';
    let shuttingDown = false;
    registerAgentServerShutdown({
      signalSource: process,
      beginShutdown: () => { if (shuttingDown) return false; shuttingDown = true; return true; },
      getSchedulers: () => [{ stop: () => new Promise(() => {}) }],
      closeVite: async () => {},
      closeHttpServer: (callback) => setImmediate(callback),
      exit: (code) => process.exit(code),
      logError: (message) => console.error(message),
      drainDeadlineMs: 30,
      hardStopMs: 500,
    });
    console.log('READY');
  `;
  const child = await startSignalTestChild(source);
  child.child.kill('SIGTERM');
  const [code, signal] = await once(child.child, 'exit') as [number | null, NodeJS.Signals | null];
  assert.equal(signal, null);
  assert.equal(code, 1, child.getStderr());
  assert.match(child.getStderr(), /did not drain before deadline/);
});
