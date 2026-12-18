import { expect, test } from 'bun:test';
import { createPgBossQueue, holdsAnyUnfinishedIn } from '../src/adapters/pg-boss-queue.js';
import { beginRunHeartbeat, stopHeartbeat, type RunClaim } from '../src/fill/orchestrator.js';
import { claimFillRun, enqueueFillRun, openFillRunQueue } from '../src/fill/run-jobs.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { createTestDatabaseOwner } from './test-database.js';
import { fileTextAnswer, FILE_TEXT_QUEUE } from '../src/knowledge/file-texts.js';

const declaration = { name: 'fenced', leaseSeconds: 60, retries: 1, retryDelaySeconds: 0, retryBackoff: false };

test('a failed file read returns the queue refusal with its original location', async () => {
  const spec = { name: FILE_TEXT_QUEUE, leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
  const owner = await createTestDatabaseOwner({ authenticated: false });
  await prepareQueueSchema(owner, { declarations: [spec] });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await queue.declare(spec);
    const { id } = await queue.enqueue({ queue: FILE_TEXT_QUEUE, data: {} });
    if (id === null) throw new Error('file read was not queued');
    const [job] = await queue.claim({ queue: FILE_TEXT_QUEUE });
    const reason = '/product/plugins/git/plugin.json:1: ClosureRefusal [needs-approval]';
    await queue.fail(FILE_TEXT_QUEUE, job!, reason);
    expect(await fileTextAnswer(queue, id)).toEqual({ error: reason });
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('operation fence checks active attempt and database expiry without supervisor recovery', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  await prepareQueueSchema(owner, { declarations: [declaration] });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await queue.declare(declaration);
    await queue.enqueue({ queue: declaration.name, data: {} });
    const [job] = await queue.claim({ queue: declaration.name });
    expect(job).toBeDefined();
    await owner.transaction('write', async (tx) => {
      expect(await queue.fence(job!, tx)).toBe(true);
      expect(await queue.fence({ ...job!, attempt: job!.attempt + 1 }, tx)).toBe(false);
      await tx.query("UPDATE pgboss.job SET started_on = clock_timestamp() - interval '61 seconds' WHERE id = $1", [job!.id]);
      expect(await queue.fence(job!, tx)).toBe(false);
    });
    await owner.run((tx) => tx.query('UPDATE pgboss.job SET started_on = clock_timestamp() WHERE id = $1', [job!.id]));
    await queue.fail(declaration.name, job!, 'retry');
    await owner.transaction('write', async (tx) => { expect(await queue.fence(job!, tx)).toBe(false); });
    const [retried] = await queue.claim({ queue: declaration.name });
    await owner.transaction('write', async (tx) => {
      expect(await queue.fence(job!, tx)).toBe(false);
      expect(await queue.fence(retried!, tx)).toBe(true);
      expect(await queue.complete(declaration.name, retried!, {}, tx)).toBe(true);
      expect(await queue.fence(retried!, tx)).toBe(false);
    });
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('job lock serializes concurrent completion and rollback preserves the active attempt', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  await prepareQueueSchema(owner, { declarations: [declaration] });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await queue.declare(declaration);
    await queue.enqueue({ queue: declaration.name, data: {} });
    const [job] = await queue.claim({ queue: declaration.name });
    let locked!: () => void;
    const lockReady = new Promise<void>((resolve) => { locked = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const writing = owner.transaction('write', async (tx) => {
      expect(await queue.fence(job!, tx)).toBe(true);
      locked();
      await released;
      throw new Error('rollback');
    });
    const rejected = writing.catch(error => error as Error);
    await lockReady;
    expect(await owner.run(tx => queue.isActive(job!, tx))).toBe(true);
    const lock = await owner.run((other) => other.query("SELECT id FROM pgboss.job WHERE id = $1 FOR UPDATE SKIP LOCKED", [job!.id]));
    expect(lock.rows).toEqual([]);
    release();
    expect((await rejected).message).toBe('rollback');
    expect(await queue.complete(declaration.name, job!)).toBe(true);
    await owner.transaction('write', async (tx) => { expect(await queue.fence(job!, tx)).toBe(false); });
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('heartbeat renews from after waiting for the claim row lock', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const withHeartbeat = { ...declaration, heartbeatSeconds: 30 };
  await prepareQueueSchema(owner, { declarations: [withHeartbeat] });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await queue.declare(withHeartbeat);
    await queue.enqueue({ queue: withHeartbeat.name, data: {} });
    const [job] = await queue.claim({ queue: withHeartbeat.name });
    if (job === undefined) throw new Error('the fixture job was not claimed');

    const locked = Promise.withResolvers<void>();
    const beforeRelease = owner.transaction('write', async tx => {
      await tx.query('SELECT id FROM pgboss.job WHERE name = $1 AND id = $2 FOR UPDATE', [job.queue, job.id]);
      locked.resolve();
      const deadline = performance.now() + 10_000;
      do {
        const waiting = await tx.query<{ blocked: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS blocked`);
        if (waiting.rows[0]?.blocked === true) {
          return (await tx.query<{ sampled: string }>('SELECT clock_timestamp()::text AS sampled')).rows[0]!.sampled;
        }
        await Bun.sleep(10);
      } while (performance.now() < deadline);
      throw new Error('the heartbeat did not reach the held claim row lock');
    });
    const heartbeat = locked.promise.then(() => queue.heartbeat(job.queue, job));
    const [releaseSample, refreshed] = await Promise.all([beforeRelease, heartbeat]);
    expect(refreshed).toBe(true);

    const expiry = await owner.run(tx => tx.query<{ renewed: boolean }>(`
      SELECT heartbeat_on + heartbeat_seconds * interval '1 second'
          >= $3::timestamptz + interval '30 seconds' AS renewed
        FROM pgboss.job WHERE name = $1 AND id = $2`, [job.queue, job.id, releaseSample]));
    expect(expiry.rows[0]?.renewed).toBe(true);
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('the run heartbeats through the queue client that owns its claim, not the units client', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const runs = await openFillRunQueue(owner);
  const units = await createPgBossQueue({ owner, supervise: false });
  const orchestrator = { queue: units, heartbeat: { runId: null, timer: undefined, ownerToken: null } } as unknown as Parameters<typeof beginRunHeartbeat>[0];
  try {
    await enqueueFillRun(runs, { product: 'shop', store: 'store', runId: 'claimed-run' });
    const job = await claimFillRun(runs);
    expect(job).not.toBeNull();
    const heartbeat = async () => (await owner.run(tx => tx.query<{ heartbeat_on: Date }>('SELECT heartbeat_on FROM pgboss.job WHERE id = $1', [job!.id]))).rows[0]!.heartbeat_on.getTime();
    const before = await heartbeat();
    const claim: RunClaim = { queue: 'fill-runs', job: job!, queueService: runs };
    beginRunHeartbeat(orchestrator, 'claimed-run', claim);
    await Bun.sleep(5_500);
    expect(await heartbeat()).toBeGreaterThan(before);
  } finally {
    stopHeartbeat(orchestrator);
    await units.stop();
    await runs.stop();
    await owner.close();
  }
}, 15_000);


test('ownership check locks a queued unit against a concurrent claim', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const spec = { ...declaration, singletons: true };
  await prepareQueueSchema(owner, { declarations: [spec] });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await queue.declare(spec);
    const job = await queue.enqueue({ queue: spec.name, data: {}, singletonKey: 'unit-key' });
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const transaction = owner.transaction('write', async tx => {
      expect(await holdsAnyUnfinishedIn(tx, { queue: spec.name, singletonKeys: ['unit-key'], lock: true })).toBe(false);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    try {
      const rows = await owner.run(tx => tx.query('SELECT id FROM pgboss.job WHERE id = $1 FOR UPDATE SKIP LOCKED', [job.id]));
      expect(rows.rows).toEqual([]);
    } finally { release.resolve(); }
    await transaction;
    expect(await queue.claim({ queue: spec.name })).toHaveLength(1);
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);
