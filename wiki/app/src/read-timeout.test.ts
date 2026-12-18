/**
 * A read that meets its deadline is madarch's own JSON refusal with HTTP 504 and code TIMEOUT. It says the link is up
 * and only that read timed out; a proxy's 502/504 without that refusal still means the link is gone (ALX-4528).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { postQuery } from './client.js';
import { connectionGeneration, connectionState, setConnectionProbe } from './connection.js';
import { CommandError, readProblemsCount } from './components/command.js';

const originalFetch = globalThis.fetch;
let clearConnection: () => void;
beforeEach(() => { clearConnection = setConnectionProbe(async () => {}); });
afterEach(() => {
  clearConnection();
  globalThis.fetch = originalFetch;
});

const timeoutBody = {
  message: 'the problems did not finish within 30000 ms; open the page again to read them',
  error: { message: 'the problems did not finish within 30000 ms; open the page again to read them', code: 'TIMEOUT' },
};

function answer(body: unknown, status: number): void {
  globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch;
}

test('a GraphQL 504 JSON timeout is an error answer, not a lost link', async () => {
  answer(timeoutBody, 504);
  const before = connectionGeneration();
  const result = await postQuery('', 'query {}', {});
  expect(connectionState().offline).toBe(false);
  expect(connectionGeneration()).toBe(before);
  expect(result.offline).toBeUndefined();
  expect(result.errors).toEqual([{ message: timeoutBody.message, extensions: { code: 'TIMEOUT' } }]);
});

test('a GraphQL 504 proxy answer without a madarch timeout refusal still reports the link offline', async () => {
  answer({ error: { message: 'Bad Gateway' } }, 504);
  expect(await postQuery('', 'query {}', {})).toEqual({ errors: [], offline: true });
  expect(connectionState().offline).toBe(true);
});

test('a command 504 JSON timeout keeps the link online and keeps its timeout words', async () => {
  answer(timeoutBody, 504);
  let probes = 0;
  clearConnection();
  clearConnection = setConnectionProbe(async () => { probes += 1; });
  const before = connectionGeneration();
  const failure = await readProblemsCount('').catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CommandError);
  expect((failure as CommandError).code).toBe('TIMEOUT');
  expect((failure as CommandError).status).toBe(504);
  expect((failure as Error).message).toBe(timeoutBody.message);
  expect(connectionState().offline).toBe(false);
  expect(connectionGeneration()).toBe(before);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(probes).toBe(0);
  expect(connectionState().offline).toBe(false);
});

test('a command 504 proxy answer without a madarch timeout refusal reports the link offline', async () => {
  answer({ error: { message: 'Bad Gateway' } }, 504);
  const failure = await readProblemsCount('').catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CommandError);
  expect((failure as CommandError).code).toBe('offline');
  expect(connectionState().offline).toBe(true);
});
