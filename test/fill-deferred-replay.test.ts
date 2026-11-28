/**
 * The closed replay seam (decision 0027, the stage barrier): a finalizing unit finishes one atomic group an
 * earlier, published producer's receipt recorded deferred. The case here is the authority question alone — the
 * caller hands over a reference, never a body, a source, a capability or a precondition — so every case below
 * asks what the writer refuses: a group the barrier does not wait for, a unit of another run, a generation that
 * never published, a receipt whose answer is not deferred, and an attempt that lost its lease. What the seam
 * accepts is written under the ORIGINAL producer's declaration, once, and answered from its own receipt after.
 */
import { expect, test } from 'bun:test';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { fixtureOperations, type FixtureProducer } from './fill-operation-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { createOperationHost, operationReceipt, resolveOperationScope } from '../src/graph/operation-host.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { readUnit } from '../src/graph/fill-state.js';
import type { UnitPlanRecord } from '../src/graph/fill-orchestration.js';
import type { ClaimedJob, QueueService } from '../src/fill/queue.js';
import type { DeferredOperationRef } from '../src/fill/stage.js';
import type { UnitRecord } from '../src/graph/fill-state.js';
import { FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScope } from '../src/fill/plugin-turns.js';

const declaration = { name: 'replay-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
const RUN = 'run';
const ROOT = 'disk:code.repository';
const BARRIER_UNIT = `plugin-turns/${FINALIZE_RETIREMENTS_UNIT}`;
/** The original producer: it may state the unit's own `scope`, and nothing else. */
const PRODUCER: FixtureProducer = { sourceName: 'fixture-a', permissions: [{ kind: 'system.unit', properties: ['$exists', 'scope'], assert: true, retractOwn: true }] };
/**
 * The group the original producer deferred: one vertex assertion on its own unit, with the body and terms the
 * receipt records. Its `producer` is the original source's uid, so a replay that writes it under any other
 * capability is refused by the writer itself.
 */
const group = (key: string, world: ReplayWorld) => ({
  key,
  operation: { vertices: [{ kind: 'system.unit', uid: world.originalUid, key: {}, values: { scope: `deferred-group/${key}` }, producer: world.capability.sourceUid, producerVersion: 'fixture-v1' }], removals: [] },
  preconditions: [],
});

interface ReplayWorld {
  readonly owner: TestDatabaseOwner;
  readonly queue: QueueService;
  readonly job: ClaimedJob;
  readonly contract: Awaited<ReturnType<typeof startupBinding>>['contract'];
  readonly capability: Awaited<ReturnType<typeof startupBinding>>['binding'];
  readonly runUid: string;
  readonly unitUid: string;
  readonly originalUid: string;
  readonly originalUnit: UnitRecord;
  readonly close: () => Promise<void>;
}

/** The real store, queue and operation host: one published-or-not original unit, and the barrier's own unit. */
async function world(options: { readonly run?: string } = {}): Promise<ReplayWorld> {
  const owner = await createTestDatabaseOwner();
  const queue = await createPgBossQueue({ owner, supervise: false });
  await prepareQueueSchema(owner, { declarations: [declaration] });
  await queue.declare(declaration);
  await queue.enqueue({ queue: declaration.name, data: {} });
  const [job] = await queue.claim({ queue: declaration.name });
  const installed = await owner.transaction('write', async (tx) => await startupBinding(tx, EMPTY_CONTRACT, PRODUCER.sourceName, PRODUCER.permissions));
  const barrier = await owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, installed.contract, 'scheduler-fixture');
    return await resolveOperationScope(tx, installed.contract, binding, { runId: RUN, unitId: BARRIER_UNIT, generation: 1 });
  });
  const original = await owner.transaction('write', async (tx) => await resolveOperationScope(tx, installed.contract, installed.binding, { runId: options.run ?? RUN, unitId: 'plugin-turns/disk:code.repository', generation: 1 }));
  return {
    owner, queue, job: job!, contract: installed.contract, capability: installed.binding,
    runUid: barrier.runUid, unitUid: barrier.unitUid, originalUid: original.unitUid,
    originalUnit: (await readUnit(owner, 'plugin-turns/disk:code.repository'))!,
    close: async () => { await queue.stop(); await owner.close(); },
  };
}

/** Records one operation receipt under the original unit, answering each group with the status the caller names. */
async function record(world: ReplayWorld, groups: readonly { readonly key: string; readonly status: string }[], key = 'batch'): Promise<void> {
  const host = createOperationHost({ owner: world.owner, queue: world.queue, job: world.job, contract: world.contract, capability: world.capability, runUid: world.runUid, unitUid: world.originalUid });
  await host.execute({ key, request: { unitId: ROOT, key, reconciliation: 'final', groups: groups.map((one) => group(one.key, world)) } }, async () => ({ groups }));
}

/** Publishes the original unit with the completion a successful attempt records. */
async function publishOriginal(world: ReplayWorld, state = 'published', outcome = 'completed'): Promise<void> {
  await world.owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, world.contract, 'fixture-store', [{ kind: 'system.unit', properties: ['*'], assert: true, retractOwn: true }]);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, world.contract, {
      vertices: [{ kind: 'system.unit', uid: world.originalUid, key: {}, values: { state, outcome }, producer: binding.sourceUid, producerVersion: 'fixture-v1' }],
      removals: [],
    });
  });
}

/** The assertions the replay wrote for one unit's `scope`, with the source each stands under. */
async function scopeWrites(world: ReplayWorld, uid: string): Promise<readonly string[]> {
  return (await world.owner.run((tx) => tx.query<{ source: string }>(`SELECT DISTINCT source.uid::text AS source
    FROM assertion a
    JOIN edge lineage ON lineage.from_node = a.assertion_id
    JOIN entity lineage_kind ON lineage_kind.id = lineage.entity_id AND lineage_kind.name = 'system.assertion-source'
    JOIN node source ON source.id = lineage.to_node
    JOIN assertion_vertex_subject subject ON subject.assertion_id = a.assertion_id
    JOIN edge attachment ON attachment.id = subject.subject_edge_id
    JOIN node held ON held.id = attachment.to_node
    WHERE held.uid = $1::uuid AND a.property = 'scope' ORDER BY source.uid::text`, [uid]))).rows.map((row) => row.source);
}

/** The replay the fixture wires, over the real host: the roots, and the producers it declares. */
function replayOperations(world: ReplayWorld, roots: readonly string[], producers: Readonly<Record<string, FixtureProducer>> = { [ROOT]: PRODUCER }) {
  return fixtureOperations(world.owner, { roots, producers });
}

/** The barrier's own plan record, as its stored scope names the roots it waits for. */
function barrierPlan(roots: readonly string[]): UnitPlanRecord {
  return {
    unitId: BARRIER_UNIT, generation: 1, runId: RUN, stageId: 'plugin-turns', stageUnitId: FINALIZE_RETIREMENTS_UNIT,
    scope: finalizeRetirementsScope(roots), stagePosition: 1, planPosition: 1, plannedAt: 0, cacheVersions: {},
  } as unknown as UnitPlanRecord;
}

async function replay(world: ReplayWorld, ref: DeferredOperationRef, options: { readonly roots?: readonly string[]; readonly producers?: Readonly<Record<string, FixtureProducer>> } = {}) {
  const roots = options.roots ?? [ROOT];
  const operations = replayOperations(world, roots, options.producers);
  const unit = (await readUnit(world.owner, BARRIER_UNIT))!;
  return await operations.replayDeferredOperation!({ unit, plan: barrierPlan(roots), job: world.job, queue: world.queue }, ref);
}

const REF: DeferredOperationRef = { unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g1' };

test('a deferred group replays under its own producer, once, and answers its own receipt after', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishOriginal(opened);
    const first = await replay(opened, REF);
    expect(first.status).toBe('applied');
    expect(first.written).toBeGreaterThan(0);
    // The assertion stands under the ORIGINAL producer, never under the barrier's unit or its source.
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([opened.capability.sourceUid]);
    // The new receipt names the original receipt's uid and the group, and its unit link is the active barrier's.
    const originalReceipt = (await opened.owner.transaction('snapshot', (tx) => operationReceipt(tx, opened.contract, opened.originalUid, 'batch')))!;
    const replayReceipt = await opened.owner.transaction('snapshot', (tx) => operationReceipt(tx, opened.contract, opened.unitUid, `replay/${originalReceipt.uid}/g1`));
    expect(JSON.parse(replayReceipt!.result!)).toEqual({ status: 'applied', written: first.written });
    // A second replay after the first answers the standing receipt and writes nothing again.
    const second = await replay(opened, REF);
    expect(second).toEqual({ status: 'existing', written: first.written });
    expect(await scopeWrites(opened, opened.originalUid)).toHaveLength(1);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses a group whose producer the fixture does not declare, and a group the barrier does not wait for', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishOriginal(opened);
    await expect(replay(opened, REF, { producers: {} })).rejects.toThrow(/the fixture declares no producer for disk:code.repository/u);
    await expect(replay(opened, REF, { roots: ['git:code.commit'] })).rejects.toThrow(/is no root the barrier waits for/u);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses a receipt of another run, a generation that never published, and a group not recorded deferred', async () => {
  const other = await world({ run: 'other' });
  try {
    await record(other, [{ key: 'g1', status: 'deferred' }]);
    await publishOriginal(other);
    await expect(replay(other, REF)).rejects.toThrow(/is not this run's/u);
  } finally {
    await other.close();
  }
  const unpublished = await world();
  try {
    await record(unpublished, [{ key: 'g1', status: 'deferred' }]);
    await expect(replay(unpublished, REF)).rejects.toThrow(/stands running, not published/u);
    await expect(replay(unpublished, { ...REF, generation: 2 })).rejects.toThrow(/TARGET_MISSING unit disk:code.repository generation 2/u);
  } finally {
    await unpublished.close();
  }
  const applied = await world();
  try {
    await record(applied, [{ key: 'g1', status: 'applied' }]);
    await publishOriginal(applied);
    await expect(replay(applied, REF)).rejects.toThrow(/is not recorded deferred/u);
  } finally {
    await applied.close();
  }
}, 60_000);

test('writes only what the original producer was granted, and refuses a body that asks for more', async () => {
  const opened = await world();
  try {
    // The receipt records a group whose body states a property the producer's declaration never granted.
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: opened.job, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    await host.execute({ key: 'batch', request: { unitId: ROOT, key: 'batch', reconciliation: 'final', groups: [{
      key: 'g1',
      operation: { vertices: [{ kind: 'system.unit', uid: opened.originalUid, key: {}, values: { inputs_digest: 'widened' }, producer: opened.capability.sourceUid, producerVersion: 'fixture-v1' }], removals: [] },
      preconditions: [],
    }] } }, async () => ({ groups: [{ key: 'g1', status: 'deferred' }] }));
    await publishOriginal(opened);
    // The barrier is the unit asking, and it holds no grant of its own: the group writes under the original producer's
    // declaration, so the writer refuses the wider statement instead of lending the barrier any authority.
    await expect(replay(opened, REF)).rejects.toThrow(/FORBIDDEN_SOURCE: system\.unit\.inputs_digest/u);
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([]);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses after the attempt loses its lease, and answers nothing it wrote before', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishOriginal(opened);
    expect((await replay(opened, REF)).status).toBe('applied');
    // The receipt stands, and the barrier's claim is settled: the standing receipt must not be answered by an
    // attempt that no longer holds the lease.
    await opened.queue.complete(declaration.name, opened.job, { reason: 'case settles the attempt' });
    await expect(replay(opened, REF)).rejects.toThrow(/ATTEMPT_STALE replay/u);
  } finally {
    await opened.close();
  }
}, 30_000);
