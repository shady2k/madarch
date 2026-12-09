import { afterEach, beforeEach, expect, test } from 'bun:test';
import { postQuery } from './client.js';
import { connectionState, reportOffline, setConnectionProbe } from './connection.js';
import { readFillPlan } from './components/command.js';

const originalFetch = globalThis.fetch;
let clearConnection: () => void;
beforeEach(() => { clearConnection = setConnectionProbe(async () => {}); });
afterEach(() => {
  clearConnection();
  globalThis.fetch = originalFetch;
});

function bodyless(read: () => never, status = 200): void {
  globalThis.fetch = (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => read(),
  }) as unknown as Response) as unknown as typeof fetch;
}

test.each([200, 403, 503])('an aborted GraphQL body at HTTP %i does not change connection state', async (status) => {
  const controller = new AbortController();
  const failure = new DOMException('cancelled', 'AbortError');
  bodyless(() => { controller.abort(failure); throw failure; }, status);
  expect(await postQuery('', 'query {}', {}, controller.signal)).toEqual({ errors: [], offline: true });
  expect(connectionState().offline).toBe(false);
});

test('an aborted body does not announce recovery while the link is offline', async () => {
  reportOffline();
  const controller = new AbortController();
  const failure = new DOMException('cancelled', 'AbortError');
  bodyless(() => { controller.abort(failure); throw failure; });
  await postQuery('', 'query {}', {}, controller.signal);
  expect(connectionState().offline).toBe(true);
});

test('a lost GraphQL body reports the link offline', async () => {
  bodyless(() => { throw new TypeError('terminated'); });
  expect(await postQuery('', 'query {}', {})).toEqual({ errors: [], offline: true });
  expect(connectionState().offline).toBe(true);
});

test('an aborted command body rejects with the cancellation and leaves the link online', async () => {
  const controller = new AbortController();
  const failure = new DOMException('cancelled', 'AbortError');
  bodyless(() => { controller.abort(failure); throw failure; });
  await expect(readFillPlan('', [], controller.signal)).rejects.toBe(failure);
  expect(connectionState().offline).toBe(false);
});

test('a lost successful command body reports the link offline and rejects the answer', async () => {
  bodyless(() => { throw new TypeError('terminated'); });
  await expect(readFillPlan('', [])).rejects.toMatchObject({ code: 'offline' });
  expect(connectionState().offline).toBe(true);
});
