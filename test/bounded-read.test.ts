/**
 * A product read held to its bound (ALX-2081). The Problems listing of a filled store ran 386 s with no deadline, one
 * statement of it took 109 s, and eight of its reads held all eight connections of the pool, so the pages waiting behind
 * them answered TIMEOUT. Every statement of such a read now ends at the product's read deadline, at most a share of the
 * pool's connections runs at once, and a reader that leaves takes its own statements with it.
 */
import { expect, test } from 'bun:test';
import { boundedReadOwner } from '../src/adapters/database-owner.js';
import { createTestDatabaseOwner } from './test-database.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';

const contract: GraphContract = {
  vertex: [{ name: 'sample', table: generatedTableName('sample', 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' }, { name: 'note', type: 'text', nullable: true }], capability: 'fixture' }],
  edge: [],
  dictionary: [],
};

/** The number of a statement's own work that is spent sleeping, in the store's clock. */
const sleep = (seconds: number): string => `SELECT pg_sleep(${String(seconds)})`;

test('a statement of a bounded read ends at the deadline, and the read says the clock is what ended it', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    const started = performance.now();
    const bound = boundedReadOwner(store, { deadlineMs: 300, connections: 2 });
    try {
      const failure = await bound.owner.transaction('snapshot', async tx => await tx.query(sleep(30))).then(() => undefined, (error: unknown) => error);
      const elapsed = performance.now() - started;
      expect(failure).toBeInstanceOf(Error);
      // PostgreSQL's own cancellation is what the store answers, or the read's own abort reason.
      expect(String((failure as Error).message)).toMatch(/statement timeout|did not finish within 300 ms/iu);
      expect(elapsed).toBeLessThan(5_000);
      expect(bound.timedOut()).toBe(true);
    } finally {
      bound.close();
    }
  } finally {
    await store.close();
  }
}, 30_000);

test('a bounded read holds no more connections than it is given, and the rest of the pool stays free', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    const bound = boundedReadOwner(store, { deadlineMs: 20_000, connections: 2 });
    let running = 0;
    let most = 0;
    try {
      const reads = Array.from({ length: 6 }, async () => await bound.owner.transaction('snapshot', async tx => {
        running += 1;
        most = Math.max(most, running);
        try {
          await tx.query(sleep(0.1));
          return (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        } finally {
          running -= 1;
        }
      }));
      const pids = await Promise.all(reads);
      expect(most).toBe(2);
      expect(new Set(pids).size).toBeLessThanOrEqual(2);
      expect(bound.timedOut()).toBe(false);
    } finally {
      bound.close();
    }
  } finally {
    await store.close();
  }
}, 30_000);

test('a reader that leaves takes its own statements with it', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    const leaves = new AbortController();
    const bound = boundedReadOwner(store, { deadlineMs: 20_000, connections: 1, signal: leaves.signal });
    try {
      const started = performance.now();
      const read = bound.owner.transaction('snapshot', async tx => {
        setTimeout(() => leaves.abort(new Error('the reader closed the page')), 100);
        return await tx.query(sleep(30));
      });
      const failure = await read.then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(performance.now() - started).toBeLessThan(5_000);
      // The caller's abort is not the deadline: the read did not run out of time, the reader left.
      expect(bound.timedOut()).toBe(false);
      expect(bound.signal.aborted).toBe(true);
    } finally {
      bound.close();
    }
  } finally {
    await store.close();
  }
}, 30_000);
