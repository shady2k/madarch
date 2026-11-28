/**
 * A product read held to its bound (ALX-2081). The Problems listing of a filled store ran 386 s with no deadline, one
 * statement of it took 109 s, and eight of its reads held all eight connections of the pool, so the pages waiting behind
 * them answered TIMEOUT. Every statement of such a read now ends at the product's read deadline, at most a share of the
 * pool's connections runs at once, and a reader that leaves takes its own statements with it.
 */
import { expect, test } from 'bun:test';
import { boundedReadOwner, connectionShare } from '../src/adapters/database-owner.js';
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

test('a read whose first branch fails ends its other branches before it gives up the clock', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    const bound = boundedReadOwner(store, { deadlineMs: 60_000, connections: 1 });
    const started = performance.now();
    const active = bound.owner.transaction('snapshot', async tx => {
      await tx.query(sleep(20));
      return 'the branch that was already running';
    });
    const queued = bound.owner.transaction('snapshot', async () => 'the branch that waited for a connection');
    // The branches are waited for as they are made: a read that ends rejects them, and nothing is left unhandled.
    const outcomes = Promise.allSettled([active, queued]);
    // The first failure of a listing ends the read: the branch that is running is aborted, and the one that waited for
    // the read's own connection is refused instead of taking it after the read gave up (ALX-2100).
    await new Promise((resolve) => setTimeout(resolve, 300));
    await bound.close();
    expect((await outcomes).map((one) => one.status)).toEqual(['rejected', 'rejected']);
    expect(performance.now() - started).toBeLessThan(10_000);
    // A closed read starts nothing: no transaction outlives the deadline that was given it.
    expect(await active.then(() => 'answered', () => 'ended')).toBe('ended');
    const late = await bound.owner.transaction('snapshot', async () => 'late').then(() => 'answered', (error: unknown) => error);
    expect(late).toBeInstanceOf(Error);
    expect(bound.timedOut()).toBe(false);
  } finally {
    await store.close();
  }
}, 60_000);

test('a read whose deadline passes while the pool is busy stops waiting, and gives back what is granted after it', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    // The pool holds eight connections: every one of them is busy for the length of this case.
    const holders = Array.from({ length: 8 }, async () => await store.run(async tx => { await tx.query(sleep(2)); }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const bound = boundedReadOwner(store, { deadlineMs: 400, connections: 1 });
    const started = performance.now();
    const failure = await bound.owner.transaction('snapshot', async () => 'this read never gets a connection').then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(String((failure as Error).message)).toMatch(/did not finish within|timeout/iu);
    // The wait is the deadline's, not a connection's own: it ended with the clock, not after the holders.
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(bound.timedOut()).toBe(true);
    await bound.close();
    await Promise.all(holders);
    // A connection the pool granted after the read gave up was released: all eight are borrowable again.
    const again = await Promise.race([
      Promise.all(Array.from({ length: 8 }, async () => await Promise.race([
        store.run(async tx => (await tx.query<{ ok: number }>('SELECT 1 AS ok')).rows[0]!.ok),
        new Promise<number>((resolve) => setTimeout(() => resolve(-1), 15_000)),
      ]))),
      new Promise<string>((resolve) => setTimeout(() => resolve('the pool never answered'), 20_000)),
    ]);
    expect(again).not.toBe('the pool never answered');
    expect(again).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  } finally {
    await store.close();
  }
}, 60_000);

test('one share holds its connections for every read of it, however many reads a changed key replaced', async () => {
  const store = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    const share = connectionShare(2);
    // A product that starts a second listing when its key changes: the replaced walk and the new one wait for the same
    // two connections, so the pool never reaches the four or the eight a share per walk would take (ALX-2100).
    const replaced = boundedReadOwner(store, { deadlineMs: 60_000, connections: 2, share });
    const current = boundedReadOwner(store, { deadlineMs: 60_000, connections: 2, share });
    let running = 0;
    let most = 0;
    const read = (bound: typeof replaced) => bound.owner.transaction('snapshot', async tx => {
      running += 1;
      most = Math.max(most, running);
      try { await tx.query(sleep(0.2)); } finally { running -= 1; }
    });
    try {
      await Promise.all([
        ...Array.from({ length: 4 }, async () => await read(replaced)),
        ...Array.from({ length: 4 }, async () => await read(current)),
      ]);
      expect(most).toBe(2);
    } finally {
      await replaced.close();
      await current.close();
    }
    // A wait for a slot ends with its own read, not with the share: the waiter never takes a connection after its own
    // read gave up, and the slots the finished reads gave back are the share's to hand out again.
    const first = await share.acquire();
    const second = await share.acquire();
    const leaving = new AbortController();
    const waiting = share.acquire(leaving.signal);
    leaving.abort(new Error('this read is over'));
    expect(await waiting.then(() => undefined, (error: unknown) => error)).toBeInstanceOf(Error);
    first();
    second();
    const borrowed = await share.acquire();
    borrowed();
  } finally {
    await store.close();
  }
}, 60_000);
