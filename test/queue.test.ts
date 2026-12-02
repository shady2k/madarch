/**
 * The queue on the process's database owner (madarch-tzte.19.2, decision 0027
 * "Queue"): the shared behaviour `test/queue-expectations.ts` holds, run against
 * one run of `test/queue-scenario.ts`, and the three things only an owner can
 * show — the queue's tables living in the owner's own database under the schema
 * it was given, a declaration judged by its own fields, and an enqueue or a
 * settlement committing or rolling back with the caller's transaction beside the
 * fact log.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Clock, type CompiledElement, type CompiledModel } from './api.js';
import { databaseOwnerOf } from '../src/adapters/database-owner.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { QUEUE_SCENARIO_CHECKS } from './queue-expectations.js';
import { runQueueScenario, SCENARIO_QUEUES } from './queue-scenario.js';
import { createTestDatabaseOwner } from './test-database.js';
import { createHistoryStore } from '../src/adapters/sql-history.js';


test('repeated queue create/stop cycles leave no attached work on one owner', async () => {
  const shared = await createTestDatabaseOwner();
  try {
    await prepareStore(shared, { queue: { schema: 'close_cycles', declarations: [] } });
    const databaseOwner = await shared.run(async (executor) => databaseOwnerOf(executor));
    // Inspect the retained callbacks, not just their effects: an idempotent stop can hide a retained queue.
    const { attached } = (databaseOwner as unknown as { inner: { attached: unknown[] } }).inner;
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const queue = await createPgBossQueue({ owner: shared, schema: 'close_cycles', supervise: false });
      expect(attached).toHaveLength(1);
      await Promise.all([queue.stop(), queue.stop()]);
      expect(attached).toHaveLength(0);
    }
  } finally { await shared.close(); }
}, 60_000);

const DAY = (day: number) => Date.UTC(2026, 9, day); // October 2026

/** A clock a test moves by hand, never the real one. */
function fakeClock(initial: number): Clock & { set(t: number): void } {
  let current = initial;
  return {
    now: () => current,
    set(t: number) {
      current = t;
    },
  };
}

function model(elements: string[]): CompiledModel {
  return {
    schemaVersion: 1,
    elements: elements.map((id): CompiledElement => ({ id, kind: 'service', ancestors: [], zones: [], zonesByEnvironment: {}, environments: ['*'], states: ['as-is'] })),
    interfaces: [],
    relations: [],
    categories: [],
    entities: [],
    scenarios: [],
    zones: [],
    environments: [],
    states: [{ id: 'as-is' }],
  };
}

const folder = mkdtempSync(join(tmpdir(), 'madarch-queue-'));
/** The schema the scenario's queue declares its tables in: not pg-boss's default, so the option is read. */
const SCHEMA = 'madarch_queue';
const owner = await createTestDatabaseOwner({ store: join(folder, 'queue') });
/** One run of the scenario for every judgement below: the waits it makes are worth sharing. */
const scenario = runQueueScenario(owner, SCHEMA);

afterAll(async () => {
  await scenario.catch(() => undefined);
  await owner.close();
  rmSync(folder, { recursive: true, force: true });
});

for (const { name, check } of QUEUE_SCENARIO_CHECKS) {
  test(name, async () => {
    check(await scenario);
  }, 60_000);
}

test('the queue holds its tables in the owner’s one database, in the schema it was given', async () => {
  await scenario;
  const jobs = await owner.run(async (transaction) => (await transaction.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${SCHEMA}.job`)).rows);
  // The scenario's jobs answer from the owner's own connection, which is what
  // "one database" means: a second database would answer nothing here.
  expect(jobs[0]?.count).toBeGreaterThan(0);
  const machinery = await owner.run(async (transaction) => (await transaction.query<{ name: string }>(
    'SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename = $2', [SCHEMA, 'madarch_enqueue_stamp'],
  )).rows);
  expect(machinery).toEqual([]);
  const schemas = await owner.run(async (transaction) => (await transaction.query<{ nspname: string }>('SELECT nspname FROM pg_namespace ORDER BY nspname')).rows.map((row) => row.nspname));
  expect(schemas).toContain(SCHEMA);
}, 60_000);

test('a declaration is judged by its own fields, and a queue declared again runs with the settings it now has', async () => {
  await prepareStore(owner, { queue: { schema: SCHEMA, declarations: [{ name: 'restated', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false }] } });
  const queue = await createPgBossQueue({ owner, schema: SCHEMA, supervise: false });
  try {
    await expect(queue.declare({ name: 'short-lease', leaseSeconds: 0, retries: 0, retryDelaySeconds: 0, retryBackoff: false })).rejects.toThrow(
      'the queue "short-lease" was declared with the lease of 0 seconds: a lease is a whole number of seconds, at least 1',
    );
    await expect(queue.declare({ name: 'bad heartbeat', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false })).rejects.toThrow(
      'the queue "bad heartbeat" is not a stored object\'s name',
    );
    await expect(queue.declare({ name: 'self-dead', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, deadLetter: 'self-dead' })).rejects.toThrow(
      'the queue "self-dead" names itself as its own dead letter queue',
    );
    await expect(queue.declare({ name: 'unknown-dead', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, deadLetter: 'never-declared' })).rejects.toThrow(
      'the queue "unknown-dead" names the dead letter queue "never-declared", which is not declared',
    );
    await queue.declare({ name: 'restated', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false });
    await queue.declare({ name: 'restated', leaseSeconds: 30, retries: 1, retryDelaySeconds: 2, retryBackoff: true });
    const claimed = await queue.enqueue({ queue: 'restated', data: { unit: 'restated' } });
    expect(claimed.created).toBe(true);
    const jobs = await queue.claim({ queue: 'restated' });
    // The restated lease is the one the claim reports: 30, not the 60 of the
    // first declaration.
    expect(jobs.map((job) => job.leaseSeconds)).toEqual([30]);
    // The one field a later declaration cannot change is the singleton rule: the
    // queue's own index over its unfinished keys is built when it is created.
    await expect(queue.declare({ name: 'restated', leaseSeconds: 30, retries: 1, retryDelaySeconds: 2, retryBackoff: true, singletons: true })).rejects.toThrow(
      'the queue "restated" was already created holding no singletons, and a queue\'s singleton rule cannot change after it is created',
    );
  } finally {
    await queue.stop();
  }
}, 60_000);

test('an enqueue inside the caller’s transaction commits with the fact log, and a rollback leaves neither', async () => {
  const clock = fakeClock(DAY(1));
  const sharedOwner = await createTestDatabaseOwner();
  await prepareStore(sharedOwner, { historyOnly: true });
  const history = createHistoryStore({ clock, owner: sharedOwner });
  await prepareStore(sharedOwner, { queue: { schema: 'shared_tx', declarations: [{ name: 'publication', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false }] } });
  const queue = await createPgBossQueue({ owner: sharedOwner, schema: 'shared_tx', supervise: false });
  try {
    await queue.declare({ name: 'publication', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false });

    await sharedOwner.transaction('write', async (transaction) => {
      const stored = await history.store({ source: 'github.com/acme/shop', commit: 'c1', committedAt: DAY(1), model: model(['shop']) }, undefined, transaction);
      expect(stored.errors).toEqual([]);
      const answer = await queue.enqueue({ queue: 'publication', data: { unit: 'shop' }, transaction });
      expect(answer.created).toBe(true);
    });
    expect(await history.commits('github.com/acme/shop')).toHaveLength(1);
    const claimed = await queue.claim<{ unit: string }>({ queue: 'publication' });
    expect(claimed.map((job) => job.data.unit)).toEqual(['shop']);

    await expect(sharedOwner.transaction('write', async (transaction) => {
      await history.store({ source: 'github.com/acme/cart', commit: 'c2', committedAt: DAY(1), model: model(['cart']) }, undefined, transaction);
      await queue.enqueue({ queue: 'publication', data: { unit: 'cart' }, transaction });
      throw new Error('the caller gave up on the unit');
    })).rejects.toThrow('the caller gave up on the unit');
    expect(await history.commits('github.com/acme/cart')).toEqual([]);
    expect((await queue.claim({ queue: 'publication' })).length).toBe(0);

    // A settlement given the caller's transaction rolls back with it too: the
    // attempt is still the one in force and settles afterwards.
    await expect(sharedOwner.transaction('write', async (transaction) => {
      expect(await queue.complete('publication', claimed[0]!, undefined, transaction)).toBe(true);
      throw new Error('the caller gave up on the settlement');
    })).rejects.toThrow('the caller gave up on the settlement');
    expect(await queue.complete('publication', claimed[0]!)).toBe(true);

    // A failure rolls back with the caller's transaction the same way, dead letter
    // or retry included: the attempt is the one in force afterwards and settles,
    // which an attempt the rolled-back failure had ended could not.
    await queue.enqueue({ queue: 'publication', data: { unit: 'crate' } });
    const second = (await queue.claim<{ unit: string }>({ queue: 'publication' }))[0]!;
    expect(second.data.unit).toBe('crate');
    await expect(sharedOwner.transaction('write', async (transaction) => {
      expect(await queue.fail('publication', second, 'the caller gave up on the failure', transaction)).toBe('failed');
      throw new Error('the caller gave up on the failure');
    })).rejects.toThrow('the caller gave up on the failure');
    expect(await queue.complete('publication', second)).toBe(true);
  } finally {
    await queue.stop();
    await history.close();
    await sharedOwner.close();
  }
}, 60_000);

test('every queue the scenario names was declared, and the one it never declares was not', async () => {
  await scenario;
  const names = await owner.run(async (transaction) => (await transaction.query<{ name: string }>(`SELECT name FROM ${SCHEMA}.queue`)).rows.map((row) => row.name));
  // Each queue the scenario uses, dead letter queues included, is a row of the
  // owner's own queue table; the one it only refuses against is not. The rows of
  // another test in this file (the declaration one) are beside them, which is why
  // this asks for these by name rather than for the whole table.
  expect(names).toEqual(expect.arrayContaining([...Object.values(SCENARIO_QUEUES)].filter((name) => name !== SCENARIO_QUEUES.undeclared)));
  expect(names).not.toContain(SCENARIO_QUEUES.undeclared);
}, 60_000);

test('a service left to itself recovers a lapsed claim without anyone asking', async () => {
  // The adapter's own passes are what make a killed worker recoverable while a
  // process lives; this shows the pass really runs on its own timer, over a
  // one-second lease with a pass every second.
  const alone = await createTestDatabaseOwner();
  await prepareStore(alone, { queue: { schema: 'supervised', declarations: [{ name: 'supervised', leaseSeconds: 1, retries: 2, retryDelaySeconds: 0, retryBackoff: false }] } });
  const queue = await createPgBossQueue({ owner: alone, schema: 'supervised', supervise: true, superviseIntervalSeconds: 1 });
  try {
    await queue.declare({ name: 'supervised', leaseSeconds: 1, retries: 2, retryDelaySeconds: 0, retryBackoff: false });
    await queue.enqueue({ queue: 'supervised', data: { unit: 'abandoned' } });
    const claimed = (await queue.claim<{ unit: string }>({ queue: 'supervised' }))[0]!;
    expect(claimed.attempt).toBe(0);
    const deadline = Date.now() + 15_000;
    let again = (await queue.claim<{ unit: string }>({ queue: 'supervised' }))[0];
    while (again === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      again = (await queue.claim<{ unit: string }>({ queue: 'supervised' }))[0];
    }
    // The claim that abandoned it is not the one the queue hands out any more.
    expect(again?.attempt).toBe(1);
    expect(await queue.complete('supervised', claimed)).toBe(false);
  } finally {
    await queue.stop();
    await alone.close();
  }
}, 60_000);

test('the queue stops with the owner that lent it: no pass of it asks a closed owner', async () => {
  // The client's own supervision is a timer (decision 0027's recovery pass). A
  // process that closes a case's database while the timer still runs gets a line
  // per interval — the shape that flooded a shard after a case was abandoned —
  // so the client stops with the owner instead of outliving it.
  const alone = await createTestDatabaseOwner();
  await prepareStore(alone, { queue: { schema: 'owner_lifetime', declarations: [{ name: 'supervised', leaseSeconds: 1, retries: 0, retryDelaySeconds: 0, retryBackoff: false }] } });
  const logged: string[] = [];
  const queue = await createPgBossQueue({ owner: alone, schema: 'owner_lifetime', supervise: true, superviseIntervalSeconds: 1, log: (line) => { logged.push(line); } });
  try {
    await queue.declare({ name: 'supervised', leaseSeconds: 1, retries: 0, retryDelaySeconds: 0, retryBackoff: false });
    await alone.close();
    // Two passes of the one-second supervision fall inside this wait. A client
    // that outlived the owner would ask it and log the refusal at each pass.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(logged).toEqual([]);
  } finally {
    await queue.stop().catch(() => undefined);
    await alone.close().catch(() => undefined);
  }
}, 60_000);

test('an unprepared queue client refuses without creating its schema, and attaches after preparation', async () => {
  const racing = await createTestDatabaseOwner();
  try {
    await expect(createPgBossQueue({ owner: racing, schema: 'racing_queue', supervise: false })).rejects.toThrow('no prepared queue:racing_queue schema');
    const absent = await racing.run((transaction) => transaction.query<{ held: string | null }>("SELECT to_regnamespace('racing_queue')::text AS held"));
    expect(absent.rows[0]?.held).toBeNull();
    await prepareStore(racing, { queue: { schema: 'racing_queue', declarations: [] } });
    const queue = await createPgBossQueue({ owner: racing, schema: 'racing_queue', supervise: false });
    try {
      await expect(queue.declare({ name: 'missing', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false })).rejects.toThrow('is not prepared');
    } finally { await queue.stop(); }
  } finally { await racing.close(); }
}, 60_000);
