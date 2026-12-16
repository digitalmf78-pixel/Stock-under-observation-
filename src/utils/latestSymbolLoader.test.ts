import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLatestSymbolLoader } from './latestSymbolLoader.ts';

type Payload = { symbol: string; headline: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness() {
  const events: string[] = [];
  const loader = createLatestSymbolLoader<Payload>();
  const handlers = {
    onStart: () => { events.push('start'); },
    onSuccess: (value: Payload) => { events.push(value.headline); },
    onError: (error: unknown) => { events.push(String(error)); },
    onFinish: () => { events.push('finish'); },
  };
  return { events, loader, handlers };
}

test('older stock response cannot overwrite the current stock or finish its loading state', async () => {
  const { events, loader, handlers } = harness();
  const old = deferred<Payload>();
  const current = deferred<Payload>();
  const first = loader.load('AAA', () => old.promise, handlers);
  const second = loader.load('BBB', () => current.promise, handlers);
  old.resolve({ symbol: 'AAA', headline: 'old' });
  await first;
  assert.deepEqual(events, ['start', 'start']);
  current.resolve({ symbol: 'bbb', headline: 'current' });
  await second;
  assert.deepEqual(events, ['start', 'start', 'current', 'finish']);
});

test('late failure from an older refresh cannot overwrite the successful same-symbol refresh', async () => {
  const { events, loader, handlers } = harness();
  const old = deferred<Payload>();
  const first = loader.load('AAA', () => old.promise, handlers);
  await loader.load('AAA', async () => ({ symbol: 'AAA', headline: 'new' }), handlers);
  old.reject(new Error('old error'));
  await first;
  assert.deepEqual(events, ['start', 'start', 'new', 'finish']);
});

test('wrong or missing response symbol fails closed', async () => {
  const { events, loader, handlers } = harness();
  await loader.load('AAA', async () => ({ symbol: 'BBB', headline: 'wrong' }), handlers);
  await loader.load('AAA', async () => ({ symbol: '', headline: 'missing' }), handlers);
  assert.deepEqual(events, [
    'start', 'Error: Response missing or symbol mismatch', 'finish',
    'start', 'Error: Response missing or symbol mismatch', 'finish',
  ]);
});

test('invalidating on navigation or unmount prevents late state updates', async () => {
  const { events, loader, handlers } = harness();
  const old = deferred<Payload>();
  const pending = loader.load('AAA', () => old.promise, handlers);
  loader.invalidate();
  old.resolve({ symbol: 'AAA', headline: 'late' });
  await pending;
  assert.deepEqual(events, ['start']);
});

test('independent news and catalyst loaders do not cancel one another', async () => {
  const news = harness();
  const catalyst = harness();
  const pending = deferred<Payload>();
  const first = news.loader.load('AAA', () => pending.promise, news.handlers);
  await catalyst.loader.load('AAA', async () => ({ symbol: 'AAA', headline: 'catalyst' }), catalyst.handlers);
  pending.resolve({ symbol: 'AAA', headline: 'news' });
  await first;
  assert.deepEqual(news.events, ['start', 'news', 'finish']);
  assert.deepEqual(catalyst.events, ['start', 'catalyst', 'finish']);
});
