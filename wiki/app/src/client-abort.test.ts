/**
 * A read that loses its body (ALX-3394): the page left while its answer was still travelling, so the request's signal is
 * aborted after the status line arrived. `response.json()` rejects with the abort's own error, and that rejection is an
 * answer of the transport, not an uncaught promise in the console. A body lost without an abort is the link failing, in
 * the same words a refused connection already had.
 */
import { afterEach, expect, test } from 'bun:test';
import { postQuery } from './client.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

/** A response whose status line arrived and whose body did not: `json()` rejects with `failure`. */
function bodyless(failure: unknown, status = 200): void {
  globalThis.fetch = (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => { throw failure; },
  }) as unknown as Response) as unknown as typeof fetch;
}

const aborted = () => new DOMException('signal is aborted without reason', 'AbortError');

test('an aborted body read is an answer, not an uncaught rejection', async () => {
  bodyless(aborted());
  const controller = new AbortController();
  controller.abort();
  const answer = await postQuery('', 'query {}', {}, controller.signal);
  expect(answer.errors).toEqual([]);
  expect(answer.offline).toBe(true);
});

test('a body read that failed without an abort reports the link, as a refused connection does', async () => {
  bodyless(new TypeError('terminated'));
  const answer = await postQuery('', 'query {}', {});
  expect(answer.errors).toEqual([]);
  expect(answer.offline).toBe(true);
});
