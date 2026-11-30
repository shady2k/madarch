/**
 * The bounded read pool (ALX-2181): a page's read runs on one of at most `MAX_READ_WORKERS` warm workers, a request that
 * waits for a slot still answers or fails by its own deadline, and a worker that failed never answers again.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_READ_WORKERS, readWorker, type ReadWork } from '../src/render/read-worker.js';

const folder = mkdtempSync(join(tmpdir(), 'madarch-read-pool-'));
const program = join(folder, 'worker.ts');
writeFileSync(program, `
self.onmessage = async (event) => {
  const asked = event.data;
  if (asked.sleepMs) await new Promise((resolve) => setTimeout(resolve, asked.sleepMs));
  if (asked.fail) { self.postMessage({ kind: 'error', message: asked.fail }); return; }
  self.postMessage({ kind: 'read-complete', answer: { status: 200, body: { echo: asked.echo ?? null } } });
};
`);
const workerUrl = new URL(`file://${program}`);
// A second program of the pool's own (the review of ALX-2200, finding 8): a slot is a process and a program, and a worker
// that runs one of them never answers a request of the other.
const otherProgram = join(folder, 'other-worker.ts');
writeFileSync(otherProgram, `
self.onmessage = async (event) => {
  const asked = event.data;
  if (asked.sleepMs) await new Promise((resolve) => setTimeout(resolve, asked.sleepMs));
  self.postMessage({ kind: 'read-complete', answer: { status: 200, body: { program: 'other', echo: asked.echo ?? null } } });
};
`);
const otherUrl = new URL(`file://${otherProgram}`);

afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

/**
 * One page's read through the pool: the real work shape, with the fixture's own fields carried beside it (the pool posts
 * the whole object to the worker, and the worker is this file's own program).
 */
function ask(extra: { readonly sleepMs?: number; readonly fail?: string; readonly echo?: string }, deadlineMs = 10_000, url: URL = workerUrl): Promise<{ status: number; body?: { echo?: string | null; program?: string } }> {
  const work = { kind: 'graphql', descriptor: { folder, connection: {} }, operation: { query: '{ a }' }, ...extra } as unknown as ReadWork;
  return readWorker(work, deadlineMs, url) as unknown as Promise<{ status: number; body?: { echo?: string | null; program?: string } }>;
}

test('more reads than the pool holds all answer', async () => {
  const answers = await Promise.all(Array.from({ length: MAX_READ_WORKERS + 2 }, (_, index) => ask({ echo: `read-${String(index)}` })));
  expect(answers.map((answer) => answer.body?.echo).sort()).toEqual(Array.from({ length: MAX_READ_WORKERS + 2 }, (_, index) => `read-${String(index)}`).sort());
}, 60_000);

test('a read whose deadline passes while it waits for a slot fails by its own deadline, and the reads before it answer', async () => {
  const holding = Array.from({ length: MAX_READ_WORKERS }, (_, index) => ask({ sleepMs: 600, echo: `held-${String(index)}` }, 10_000));
  const waiting = ask({ echo: 'waited' }, 120);
  const failure = await waiting.then(() => undefined, (error: unknown) => error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure?.name).toBe('TimeoutError');
  expect(failure?.message).toContain('120');
  // The requests that hold the pool are not disturbed by the one that gave up waiting.
  const held = await Promise.all(holding);
  expect(held.map((answer) => answer.body?.echo).sort()).toEqual(Array.from({ length: MAX_READ_WORKERS }, (_, index) => `held-${String(index)}`).sort());
  // The slot the failed request never took is still there for the next read.
  expect((await ask({ echo: 'after' })).body?.echo).toBe('after');
}, 60_000);

test('a worker that failed gives its slot to the next read', async () => {
  const failure = await ask({ fail: 'fixture worker failure' }).then(() => undefined, (error: unknown) => error as Error);
  expect(failure?.message).toContain('fixture worker failure');
  expect((await ask({ echo: 'recovered' })).body?.echo).toBe('recovered');
}, 60_000);

test('an idle worker is reused only for the program it runs', async () => {
  expect((await ask({ echo: 'first' })).body?.echo).toBe('first');
  // The warm worker stands idle and runs the first program: a request of the second one must not be answered by it.
  const second = await ask({ echo: 'second' }, 10_000, otherUrl);
  expect(second.body?.program).toBe('other');
  expect(second.body?.echo).toBe('second');
  // Both programs answer the next request of their own without opening a third worker.
  expect((await ask({ echo: 'again' })).body?.echo).toBe('again');
  expect((await ask({ echo: 'again-other' }, 10_000, otherUrl)).body?.program).toBe('other');
}, 60_000);

test('a slot handed on from the queue belongs to the request's own program, not to the worker that freed it', async () => {
  const holding = Array.from({ length: MAX_READ_WORKERS }, (_, index) => ask({ sleepMs: 400, echo: `held-${String(index)}` }, 20_000));
  // Every slot is busy with the first program when the second one waits for one.
  const waiting = ask({ echo: 'queued-other' }, 20_000, otherUrl);
  const held = await Promise.all(holding);
  expect(held.map((answer) => answer.body?.echo).sort()).toEqual(Array.from({ length: MAX_READ_WORKERS }, (_, index) => `held-${String(index)}`).sort());
  const answer = await waiting;
  expect(answer.body?.program).toBe('other');
  expect(answer.body?.echo).toBe('queued-other');
}, 60_000);
