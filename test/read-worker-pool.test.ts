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

afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

/**
 * One page's read through the pool: the real work shape, with the fixture's own fields carried beside it (the pool posts
 * the whole object to the worker, and the worker is this file's own program).
 */
function ask(extra: { readonly sleepMs?: number; readonly fail?: string; readonly echo?: string }, deadlineMs = 10_000): Promise<{ status: number; body?: { echo?: string | null } }> {
  const work = { kind: 'graphql', descriptor: { folder, connection: {} }, operation: { query: '{ a }' }, ...extra } as unknown as ReadWork;
  return readWorker(work, deadlineMs, workerUrl) as unknown as Promise<{ status: number; body?: { echo?: string | null } }>;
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
