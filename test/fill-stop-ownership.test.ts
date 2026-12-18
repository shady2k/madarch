import { operationRequest } from './operation-request.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { advanceChainIn, advanceRunIn, createRunIn, createUnitIn, openChainIn, readProductFillState, readRun, readRunUnits, type FillStateDatabase } from '../src/graph/fill-state.js';
import { appendProgress, peekRunControl, readFillEnd, readProgress, recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { claimFillRun, enqueueFillRun, FILL_RUN_QUEUE, openFillRunQueue } from '../src/fill/run-jobs.js';
import { FILL_UNIT_QUEUE } from '../src/fill/queue-limits.js';
import { RUN_ORPHAN_AFTER_MS, startRun, type FillOrchestrator } from '../src/fill/orchestrator.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { productStoreFolder } from '../src/product/store.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
let queue: Awaited<ReturnType<typeof openFillRunQueue>>;
const work = mkdtempSync(join(tmpdir(), 'madarch-fill-stop-owner-'));
beforeAll(async () => { owner = await createTestDatabaseOwner(); queue = await openFillRunQueue(owner); });
afterAll(async () => {
  await queue?.stop();
  await owner?.close();
  rmSync(work, { recursive: true, force: true });
});

function productOver(name: string, folder = join(work, name), fields: Record<string, unknown> = {}) {
  mkdirSync(folder, { recursive: true });
  const options = { productFolder: folder, storeRoot: join(work, 'knowledge'), fillQueued: true };
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, {
    options, listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, publicationWait: new AbortController(),
    open: async () => owner, fillDatabase: async () => owner,
    product: () => ({ name, folder }), repositories: () => [], chosenAgent: () => null,
    fill: { state: 'idle' }, writer: { state: 'idle', units: [] }, ...fields,
  });
  const api = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: (message) => { throw new Error(message); },
  }, product, () => []);
  return { product, folder, store: productStoreFolder(folder, options.storeRoot), api };
}

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function activeRun(name: string, runId: string, at: number, planning = false): Promise<void> {
  await writeOrchestration(owner, async (tx) => {
    await openChainIn(tx, { product: name, at });
    await createRunIn(tx, { runId, product: name, at });
    await advanceChainIn(tx, { product: name, event: { type: 'start', runId, at } });
    await advanceRunIn(tx, { runId, event: { type: 'plan', at, configuration: 'fixture' } });
    if (!planning) await advanceRunIn(tx, { runId, event: { type: 'start', at, stages: 1 } });
  });
}

const orphanAt = () => Date.now() - RUN_ORPHAN_AFTER_MS - 1000;

async function claim(runId: string) {
  const job = await claimFillRun(queue);
  if (job === null || job.data.runId !== runId) throw new Error(`test/fill-stop-ownership.test.ts: expected a claim on ${runId}, got ${job?.data.runId ?? 'none'}`);
  return job;
}

// An old timestamp cannot turn a real, active claim into an orphan.
test('a repeated Stop leaves control for the exact live claim', async () => {
  const { api, folder, store } = productOver('held');
  await activeRun('held', 'held-run', orphanAt());
  await enqueueFillRun(queue, { product: folder, store, runId: 'held-run' });
  const job = await claim('held-run');
  try {
    expect(await owner.run((tx) => queue.isActive(job, tx))).toBe(true);
    for (const path of ['/api/fill-runs/held-run/stop', '/api/fill-runs/held-run/stop']) {
      expect((await operationRequest(api, post(path, { confirm: true }))).response.status).toBe(200);
      expect(await peekRunControl(owner, 'held-run')).toBe('stop');
      expect((await readRun(owner, 'held-run'))?.state).toBe('cancelling');
      expect(await readFillEnd(owner, 'held-run')).toBeNull();
    }
    expect(await owner.run((tx) => queue.isActive(job, tx))).toBe(true);
  } finally {
    await queue.complete(FILL_RUN_QUEUE, job);
  }
});

test('the API stops its own exhausted request and presses the next Fill on the freed chain', async () => {
  const { api, product, folder, store } = productOver('exhausted');
  mkdirSync(join(folder, 'madarch'));
  writeFolderManifest(folder, 'kinds:\n  probe.summary: {description: {en: A summary}, source: graph, derives-from: []}\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  git('init', '--quiet', '--initial-branch=main');
  git('add', 'madarch');
  git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Fixture catalogue');
  await publishFixtureCatalogue(owner, folder);
  const local = product as unknown as { running?: Promise<void>; fillRunId?: string; fill: { state: string } };
  const press = () => operationRequest(api, post('/api/fill-runs', { agent: null }));
  // Begin through the API so its local polling promise is real. Wait for the job, not for that poll's exhaustion check.
  const first = await press();
  expect(first.response.status, await first.response.clone().text()).toBe(202);
  const { fill: { runId } } = await first.response.json() as { fill: { runId: string } };
  const nextClaim = async (id: string) => {
    let answer: Awaited<ReturnType<typeof claimFillRun>> = null;
    for (let i = 0; i < 100 && answer === null; i++) {
      answer = await claimFillRun(queue);
      if (answer === null) await Bun.sleep(10);
    }
    if (answer === null || answer.data.runId !== id) throw new Error(`test/fill-stop-ownership.test.ts: expected the API to queue ${id}, got ${answer?.data.runId ?? 'none'}`);
    return answer;
  };
  try {
    const firstJob = await nextClaim(runId);
    const at = Date.now();
    await writeOrchestration(owner, async (tx) => {
      await openChainIn(tx, { product: 'exhausted', at });
      await advanceChainIn(tx, { product: 'exhausted', event: { type: 'start', runId, at } });
      await advanceRunIn(tx, { runId, event: { type: 'plan', at, configuration: 'fixture' } });
    });
    expect(await queue.fail(FILL_RUN_QUEUE, firstJob, 'first attempt ended')).toBe('retry');
    await owner.run((tx) => tx.query('UPDATE pgboss.job SET start_after=clock_timestamp() WHERE id=$1::uuid', [firstJob.id]));
    const retry = await claim(runId);
    expect(await queue.fail(FILL_RUN_QUEUE, retry, 'last attempt ended')).toBe('failed');
    expect(local.running).toBeDefined();
    expect(local.fillRunId).toBe(runId);
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(200);
    expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
    expect((await readProductFillState(owner, 'exhausted')).chain?.state).toBe('quiescent');
    await local.running;
    expect(local.fill.state).toBe('stopped');

    const next = await press();
    expect(next.response.status, await next.response.clone().text()).toBe(202);
    const { fill: { runId: nextId } } = await next.response.json() as { fill: { runId: string } };
    expect(nextId).not.toBe(runId);
    const nextJob = await nextClaim(nextId);
    expect(nextJob.data).toMatchObject({ product: folder, store, runId: nextId });
    // Admit the job the API actually queued; no product plugins are needed to prove chain ownership.
    const admitted = await startRun({ database: owner, product: 'exhausted', clock: Date.now } as unknown as FillOrchestrator,
      { runId: nextId, claim: { queueService: queue, queue: FILL_RUN_QUEUE, job: nextJob } });
    expect(admitted).toMatchObject({ ok: true, chain: { state: 'active', context: { activeRunId: nextId } } });
    await queue.complete(FILL_RUN_QUEUE, nextJob);
  } finally {
    Object.assign(product, { closed: true });
    await local.running;
    const fillQueue = (product as unknown as { fillQueue?: typeof queue }).fillQueue;
    await fillQueue?.stop();
  }
});

test('a recent direct Fill progress event protects planning even without queue jobs', async () => {
  await activeRun('direct', 'direct-run', orphanAt(), true);
  await appendProgress(owner, { runId: 'direct-run', at: Date.now(), stage: '', unitId: '', generation: null, kind: 'run-planned', summary: 'planning the direct fill' });
  const { api } = productOver('direct');
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await operationRequest(api, post('/api/fill-runs/direct-run/stop', { confirm: true }))).response.status).toBe(200);
    expect((await readRun(owner, 'direct-run'))?.state).toBe('cancelling');
    expect(await peekRunControl(owner, 'direct-run')).toBe('stop');
    expect(await readFillEnd(owner, 'direct-run')).toBeNull();
  }
});

test('a second Stop finishes cancellation after an API interruption, ignoring another job of the product', async () => {
  const runId = 'interrupted-run';
  await activeRun('interrupted', runId, orphanAt());
  // The API dies once, in the transaction that would settle the cancellation: the intent it committed stands and the end
  // it would write does not, so the next press carries the run to its end (ALX-2172). The store is opened once per press,
  // so the interruption is asked for by the recorded state rather than by a count of opens.
  let interrupted = false;
  const { api, folder, store } = productOver('interrupted', undefined, {
    fillDatabase: async () => ({
      graphContract: owner.graphContract,
      transaction: async (kind, apply) => {
        if (!interrupted && (await readRun(owner, runId))?.state === 'cancelling') {
          interrupted = true;
          throw new Error('fixture: API stopped between committing cancellation intent and settling it');
        }
        return await owner.transaction(kind, apply);
      },
    } satisfies FillStateDatabase),
  });
  await enqueueFillRun(queue, { product: folder, store, runId: 'other-press' });
  try {
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(500);
    expect((await readRun(owner, runId))?.state).toBe('cancelling');
    expect(await readFillEnd(owner, runId)).toBeNull();
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(200);
    expect((await readRun(owner, runId))?.state).toBe('cancelled');
    expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
    expect(await peekRunControl(owner, runId)).toBeNull();
    expect((await readProgress(owner, runId)).filter((event) => event.kind === 'run-cancelling')).toHaveLength(1);
  } finally {
    await queue.complete(FILL_RUN_QUEUE, await claim('other-press'));
  }
});

test('a real PostgreSQL error in the queue read still commits Stop', async () => {
  const runId = 'unreadable-job';
  await activeRun('queue-error', runId, orphanAt());
  let failedRead = false;
  const database: FillStateDatabase = {
    graphContract: owner.graphContract,
    transaction: (kind, apply) => owner.transaction(kind, (tx) => apply(new Proxy(tx, {
      get: (target, key, receiver) => key !== 'query' ? Reflect.get(target, key, receiver) : (sql: string, parameters?: readonly unknown[]) => {
        if (!sql.includes('FROM pgboss.job')) return tx.query(sql, parameters);
        failedRead = true;
        return tx.query('SELECT 1 / 0');
      },
    }))),
  };
  const { api } = productOver('queue-error', undefined, { fillDatabase: async () => database });
  expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(503);
  expect(failedRead).toBe(true);
  expect((await readRun(owner, runId))?.state).toBe('running');
  expect(await peekRunControl(owner, runId)).toBe('stop');
});

test('Stop completes when a pausing run drains before the lock and the queue cannot open', async () => {
  const name = 'draining-pause';
  const runId = 'draining-pause-run';
  await activeRun(name, runId, orphanAt());
  await writeOrchestration(owner, async tx => {
    expect(await advanceRunIn(tx, { runId, event: { type: 'pause', at: Date.now() } })).toMatchObject({ ok: true });
  });
  let queueOpenFailed = false;
  let readPausing = false;
  const unavailableQueueOwner: typeof owner = {
    ...owner,
    transaction: async <T>(...args: Parameters<typeof owner.transaction<T>>): Promise<T> => {
      if (readPausing) {
        queueOpenFailed = true;
        throw new Error('fixture: queue schema is unavailable');
      }
      readPausing = true;
      return await owner.transaction(...args);
    },
  };
  // The product's first read sees pausing. The worker drains while Stop is opening its database for the locked decision.
  const { api } = productOver(name, undefined, {
    open: async () => unavailableQueueOwner,
    fillDatabase: async () => {
      await writeOrchestration(owner, async tx => {
        expect(await advanceRunIn(tx, { runId, event: {
          type: 'drain', at: Date.now(), evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false },
        } })).toMatchObject({ ok: true });
      });
      return owner;
    },
  });
  expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(200);
  expect(queueOpenFailed).toBe(true);
  expect((await readRun(owner, runId))?.state).toBe('cancelled');
  expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
  expect((await readProductFillState(owner, name)).chain?.state).toBe('quiescent');
});

test('Stop cancels an orphaned run even when fill-units holds dead created or expired active unit jobs', async () => {
  const name = 'dead-units';
  const runId = 'update-dead-units-6feb1d09d64e';
  const at = orphanAt();
  await activeRun(name, runId, at);
  await writeOrchestration(owner, async (tx) => {
    for (const [position, unitId] of ['dead-created-unit', 'dead-active-unit'].entries()) {
      await createUnitIn(tx, { unitId, product: name, runId, stageId: 'fixture-stage', scopeKey: unitId, inputsDigest: 'fixture', retries: 0, at });
      await recordUnitPlanIn(tx, { unitId, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: unitId, scope: unitId, stagePosition: 0, planPosition: position, at });
    }
  });
  await queue.declare({ name: FILL_UNIT_QUEUE, leaseSeconds: 300, heartbeatSeconds: 30, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  await queue.enqueue({ queue: FILL_UNIT_QUEUE, data: { unitId: 'dead-active-unit', generation: 1 }, singletonKey: 'dead-active-unit' });
  const [claimed] = await queue.claim({ queue: FILL_UNIT_QUEUE, limit: 1 });
  if (claimed === undefined) throw new Error('test/fill-stop-ownership.test.ts: expected to claim dead-active-unit');
  // Simulate a dead worker whose heartbeat lapsed without an explicit supervise pass on fill-units.
  await owner.run((tx) => tx.query("UPDATE pgboss.job SET heartbeat_on = clock_timestamp() - interval '60 seconds' WHERE id = $1::uuid", [claimed.id]));
  await queue.enqueue({ queue: FILL_UNIT_QUEUE, data: { unitId: 'dead-created-unit', generation: 1 }, singletonKey: 'dead-created-unit' });
  try {
    const { api } = productOver(name);
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(200);
    expect((await readRun(owner, runId))?.state).toBe('cancelled');
    expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
    expect((await readProductFillState(owner, name)).chain?.state).toBe('quiescent');

    const admitted = await startRun({ database: owner, product: name, clock: Date.now } as unknown as FillOrchestrator, { runId: 'next-after-dead-units' });
    expect(admitted).toMatchObject({ ok: true, chain: { state: 'active', context: { activeRunId: 'next-after-dead-units' } } });
  } finally {
    await owner.run((tx) => tx.query("DELETE FROM pgboss.job WHERE name = $1 AND singleton_key = ANY($2::text[])", [FILL_UNIT_QUEUE, ['dead-created-unit', 'dead-active-unit']]));
  }
});

test('a live active fill-units claim still protects an old run from immediate cancellation', async () => {
  const name = 'live-unit';
  const runId = 'update-live-unit';
  const at = orphanAt();
  await activeRun(name, runId, at);
  await writeOrchestration(owner, async (tx) => {
    await createUnitIn(tx, { unitId: 'live-active-unit', product: name, runId, stageId: 'fixture-stage', scopeKey: 'live-active-unit', inputsDigest: 'fixture', retries: 0, at });
    await recordUnitPlanIn(tx, { unitId: 'live-active-unit', generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'live-active-unit', scope: 'live-active-unit', stagePosition: 0, planPosition: 0, at });
  });
  await queue.declare({ name: FILL_UNIT_QUEUE, leaseSeconds: 300, heartbeatSeconds: 30, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  await queue.enqueue({ queue: FILL_UNIT_QUEUE, data: { unitId: 'live-active-unit', generation: 1 }, singletonKey: 'live-active-unit' });
  const [claimed] = await queue.claim({ queue: FILL_UNIT_QUEUE, limit: 1 });
  if (claimed === undefined) throw new Error('test/fill-stop-ownership.test.ts: expected to claim live-active-unit');
  try {
    const { api } = productOver(name);
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(200);
    expect((await readRun(owner, runId))?.state).toBe('cancelling');
    expect(await peekRunControl(owner, runId)).toBe('stop');
  } finally {
    await queue.complete(FILL_UNIT_QUEUE, claimed);
  }
});

test('startup recovery settles a pre-startup cancelling run and releases its chain', async () => {
  const name = 'cancelling-startup';
  const runId = 'update-cancelling-startup';
  const at = Date.now() - 5_000;
  await activeRun(name, runId, at);
  await writeOrchestration(owner, async (tx) => {
    await createUnitIn(tx, { unitId: 'cancelling-unit', product: name, runId, stageId: 'fixture-stage', scopeKey: 'cancelling-unit', inputsDigest: 'fixture', retries: 0, at });
    await recordUnitPlanIn(tx, { unitId: 'cancelling-unit', generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'cancelling-unit', scope: 'cancelling-unit', stagePosition: 0, planPosition: 0, at });
    await advanceRunIn(tx, { runId, event: { type: 'cancel', at: at + 1, cause: 'stopped before restart' } });
  });
  const { product } = productOver(name, undefined, { startedAt: Date.now() });
  const recover = (product as unknown as { recoverInterruptedRun(db: typeof owner): Promise<boolean> }).recoverInterruptedRun.bind(product);
  expect(await recover(owner)).toBe(true);
  expect((await readRun(owner, runId))?.state).toBe('cancelled');
  expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
  expect((await readProductFillState(owner, name)).chain?.state).toBe('quiescent');
});

test('startup recovery preserves a post-startup direct run and retries after an expired lease', async () => {
  // Post-startup direct run (e.g. daemonUpdateWatch) is never killed by startup recovery.
  const freshName = 'post-startup-direct';
  const freshRunId = 'update-post-startup';
  const startedAt = Date.now() - 1_000;
  await activeRun(freshName, freshRunId, Date.now());
  const folder = join(work, freshName);
  mkdirSync(folder, { recursive: true });
  const freshProduct = new KnowledgeProduct({ productFolder: folder, storeRoot: join(work, 'knowledge'), fillQueued: true, daemonStartedAt: startedAt });
  Object.assign(freshProduct, { fillDatabase: async () => owner, product: () => ({ name: freshName, folder }) });
  const recoverFresh = (freshProduct as unknown as { recoverInterruptedRun(db: typeof owner): Promise<boolean> }).recoverInterruptedRun.bind(freshProduct);
  expect(await recoverFresh(owner)).toBe(true);
  expect((await readRun(owner, freshRunId))?.state).toBe('running');

  // Pre-startup run with an initially valid claim defers recovery (returns false) and settles once the claim expires.
  const retryName = 'retry-after-lease';
  const retryRunId = 'update-retry-after-lease';
  const beforeStart = Date.now() - 10_000;
  await activeRun(retryName, retryRunId, beforeStart);
  await writeOrchestration(owner, async (tx) => {
    await createUnitIn(tx, { unitId: 'retry-lease-unit', product: retryName, runId: retryRunId, stageId: 'fixture-stage', scopeKey: 'retry-lease-unit', inputsDigest: 'fixture', retries: 0, at: beforeStart });
    await recordUnitPlanIn(tx, { unitId: 'retry-lease-unit', generation: 1, runId: retryRunId, stageId: 'fixture-stage', stageUnitId: 'retry-lease-unit', scope: 'retry-lease-unit', stagePosition: 0, planPosition: 0, at: beforeStart });
  });
  await queue.declare({ name: FILL_UNIT_QUEUE, leaseSeconds: 300, heartbeatSeconds: 30, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  await queue.enqueue({ queue: FILL_UNIT_QUEUE, data: { unitId: 'retry-lease-unit', generation: 1 }, singletonKey: 'retry-lease-unit' });
  const [claimed] = await queue.claim({ queue: FILL_UNIT_QUEUE, limit: 1 });
  if (claimed === undefined) throw new Error('test/fill-stop-ownership.test.ts: expected to claim retry-lease-unit');
  try {
    const { product: retryProduct } = productOver(retryName, undefined, { startedAt: Date.now() });
    const ensure = (retryProduct as unknown as { ensureStartupRecovery(db: typeof owner): Promise<void> }).ensureStartupRecovery.bind(retryProduct);
    await ensure(owner);
    expect((await readRun(owner, retryRunId))?.state).toBe('running');
    // Once the lease expires, a subsequent call retries and recovers the run.
    await owner.run((tx) => tx.query("UPDATE pgboss.job SET heartbeat_on = clock_timestamp() - interval '60 seconds' WHERE id = $1::uuid", [claimed.id]));
    await ensure(owner);
    expect((await readRun(owner, retryRunId))?.state).toBe('failed');
    expect((await readProductFillState(owner, retryName)).chain?.state).toBe('quiescent');
  } finally {
    await owner.run((tx) => tx.query("DELETE FROM pgboss.job WHERE name = $1 AND singleton_key = $2", [FILL_UNIT_QUEUE, 'retry-lease-unit']));
  }
});


test('direct ownership protects only the matching run', async () => {
  for (const [name, directId, expected] of [['direct-own', 'direct-own-run', 200], ['direct-other', 'another-run', 200]] as const) {
    const runId = `${name}-run`;
    await activeRun(name, runId, orphanAt());
    const folder = join(work, name);
    const { api } = productOver(name, folder, { options: { productFolder: folder, storeRoot: join(work, 'knowledge'), fillQueued: true, directFillRunId: () => directId } });
    expect((await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }))).response.status).toBe(expected);
    if (directId === runId) {
      expect((await readRun(owner, runId))?.state).toBe('cancelling');
      expect(await readFillEnd(owner, runId)).toBeNull();
      expect(await peekRunControl(owner, runId)).toBe('stop');
    } else {
      expect((await readRun(owner, runId))?.state).toBe('cancelled');
      expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
    }
  }
});

test('startup retries a partially cancelled run after a transient write failure', async () => {
  const name = 'partial-recovery';
  const runId = 'partial-recovery-run';
  const at = Date.now() - 5000;
  await activeRun(name, runId, at);
  await writeOrchestration(owner, async tx => {
    for (const [position, unitId] of ['partial-one', 'partial-two'].entries()) {
      await createUnitIn(tx, { unitId, product: name, runId, stageId: 'fixture-stage', scopeKey: unitId, inputsDigest: 'fixture', retries: 0, at });
      await recordUnitPlanIn(tx, { unitId, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: unitId, scope: unitId, stagePosition: 0, planPosition: position, at });
    }
    await advanceRunIn(tx, { runId, event: { type: 'cancel', at: at + 1, cause: 'stopped before restart' } });
  });
  let writes = 0;
  let interruptedWhileCancelling = false;
  let interruptedBeforeChainSettled = false;
  const database: FillStateDatabase = { graphContract: owner.graphContract, transaction: async (kind, apply) => {
    if (kind === 'write') {
      if (++writes === 3) {
        interruptedWhileCancelling = true;
        throw new Error('fixture: recovery interrupted while cancelling units');
      }
      if (!interruptedBeforeChainSettled && (await readRun(owner, runId))?.state === 'cancelled') {
        interruptedBeforeChainSettled = true;
        throw new Error('fixture: recovery interrupted after cancellation, before settling the chain');
      }
    }
    return await owner.transaction(kind, apply);
  } };
  const { product } = productOver(name, undefined, { startedAt: Date.now(), recoveryCancellations: new Set<string>(), fillDatabase: async () => database });
  const recover = (product as unknown as { recoverInterruptedRun(db: typeof owner): Promise<boolean> }).recoverInterruptedRun.bind(product);
  expect(await recover(owner)).toBe(false);
  expect(interruptedWhileCancelling).toBe(true);
  expect((await readRun(owner, runId))?.state).toBe('cancelling');
  expect(await recover(owner)).toBe(false);
  expect(interruptedBeforeChainSettled).toBe(true);
  expect((await readRun(owner, runId))?.state).toBe('cancelled');
  expect((await readProductFillState(owner, name)).chain?.state).toBe('active');
  expect(await readFillEnd(owner, runId)).toBeNull();
  // A fresh recovery attempt must find the terminal run even without the original attempt's in-memory state.
  const { product: restarted } = productOver(name, undefined, { startedAt: Date.now(), fillDatabase: async () => owner });
  const ensure = (restarted as unknown as { ensureStartupRecovery(db: typeof owner): Promise<void> }).ensureStartupRecovery.bind(restarted);
  await ensure(owner);
  expect((await readProductFillState(owner, name)).chain?.state).toBe('quiescent');
  expect((await readFillEnd(owner, runId))?.state).toBe('cancelled');
});


test('stopping hundreds of units commits one guarded cancellation and leaves no live work', async () => {
  const name = 'batch-stop';
  const runId = 'batch-stop-run';
  const at = orphanAt();
  await activeRun(name, runId, at);
  await writeOrchestration(owner, async tx => {
    for (let index = 0; index < 200; index++) {
      const unitId = `batch-stop-unit-${index}`;
      await createUnitIn(tx, { unitId, product: name, runId, stageId: 'fixture-stage', scopeKey: unitId, inputsDigest: 'fixture', retries: 0, at });
      await recordUnitPlanIn(tx, { unitId, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: unitId, scope: unitId, stagePosition: 0, planPosition: index, at });
    }
  });
  let writes = 0;
  let ownershipReads = 0;
  const database: FillStateDatabase = {
    graphContract: owner.graphContract,
    transaction: (kind, apply) => {
      if (kind === 'write') writes++;
      return owner.transaction(kind, tx => apply(new Proxy(tx, {
        get: (target, key, receiver) => key !== 'query' ? Reflect.get(target, key, receiver) : (sql: string, parameters?: readonly unknown[]) => {
          if (sql.includes('FROM pgboss.job')) ownershipReads++;
          return tx.query(sql, parameters);
        },
      })));
    },
  };
  const { api } = productOver(name, undefined, { fillDatabase: async () => database });
  const response = await operationRequest(api, post(`/api/fill-runs/${runId}/stop`, { confirm: true }));
  expect(response.response.status).toBe(200);
  expect((await readRun(owner, runId))?.state).toBe('cancelled');
  const units = await readRunUnits(owner, runId);
  expect(units).toHaveLength(200);
  expect(units.every(unit => unit.state === 'cancelled')).toBe(true);
  expect(await readFillEnd(owner, runId)).toMatchObject({ state: 'cancelled' });
  expect(ownershipReads).toBeLessThan(20);
  expect(writes).toBeLessThan(15);
}, 120_000);
