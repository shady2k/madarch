/**
 * The closed replay seam (decision 0027, the stage barrier): a finalizing unit finishes one atomic group an
 * earlier, published producer's receipt recorded deferred. The case here is the authority question alone — the
 * caller hands over a reference, never a body, a source, a capability or a precondition — so every case below
 * asks what the writer refuses: a group the barrier does not wait for, a unit of another run, a generation that
 * never published or never completed cleanly, a receipt whose answer is not deferred, an attempt that lost its
 * lease, and an attempt some other claim owns. What the seam accepts is written under the ORIGINAL producer's
 * declaration, once, and answered from its own receipt after — and a call it refuses or answers from a standing
 * receipt writes nothing at all.
 */
import { expect, test } from 'bun:test';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { fixtureOperations, type FixtureProducer } from './fill-operation-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { EMPTY_CONTRACT, generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { createOperationHost, operationReceipt, resolveOperationScope } from '../src/graph/operation-host.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { agentJournalAttemptUid } from '../src/graph/agent-journal.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { readUnit } from '../src/graph/fill-state.js';
import { deferredSettlementKey, readDeferredSettlementsIn, readOpenDeferredIn } from '../src/graph/fill-orchestration.js';
import { readKindAssertions } from '../src/graph/records.js';
import { AGENT_RETIREMENTS_GROUP, recordedOperationDrafts } from '../src/graph/graph-writes.js';
import type { UnitPlanRecord } from '../src/graph/fill-orchestration.js';
import type { ClaimedJob, QueueService } from '../src/fill/queue.js';
import type { DeferredOperationRef } from '../src/fill/stage.js';
import type { UnitRecord } from '../src/graph/fill-state.js';
import { FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScope } from '../src/fill/plugin-turns.js';

const declaration = { name: 'replay-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
const RUN = 'run';
const BARRIER_UNIT = `plugin-turns/${FINALIZE_RETIREMENTS_UNIT}`;
const CONTRACT = withAssertionContract(EMPTY_CONTRACT);
const ROOT = 'disk:code.repository';
/** The sealed child of a split root, and the sealed child of that child: the nested split nine keys already make. */
const PARENT = `${ROOT}#aaaaaaaaaaaaaaaa`;
const LEAF = `${PARENT}#bbbbbbbbbbbbbbbb`;
/** The original producer: it may state the unit's own `scope`, and nothing else. */
const PRODUCER: FixtureProducer = { sourceName: 'fixture-a', permissions: [{ kind: 'system.unit', properties: ['$exists', 'scope'], assert: true, retractOwn: true }] };
/**
 * The group the original producer deferred: one vertex assertion on its own unit, with the body and terms the
 * receipt records. Its `producer` is the original source's uid, so a replay that writes it under any other
 * capability is refused by the writer itself.
 */
const SOURCE = { plugin: 'fixture-a', version: 'fixture-v1', support: { 'system.unit': ['scope'] } };
const group = (key: string, world: ReplayWorld, unitUid = world.originalUid) => ({
  key,
  operation: { vertices: [{ kind: 'system.unit', uid: unitUid, key: {}, values: { scope: `deferred-group/${key}` }, producer: world.capability.sourceUid, producerVersion: 'fixture-v1' }], removals: [] },
  preconditions: [],
});

interface ReplayWorld {
  readonly owner: TestDatabaseOwner;
  readonly queue: QueueService;
  /** The claim the barrier runs: its payload names the barrier generation, and its attempt is the unit's fence. */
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
async function world(options: { readonly run?: string; readonly contract?: GraphContract; readonly producer?: FixtureProducer; readonly declared?: GraphContract } = {}): Promise<ReplayWorld> {
  const declared = options.declared ?? CONTRACT;
  const producer = options.producer ?? PRODUCER;
  const owner = await createTestDatabaseOwner(options.contract === undefined ? {} : { graphContract: options.contract });
  const queue = await createPgBossQueue({ owner, supervise: false });
  await prepareQueueSchema(owner, { declarations: [declaration] });
  await queue.declare(declaration);
  await queue.enqueue({ queue: declaration.name, data: { unitId: BARRIER_UNIT, generation: 1 } });
  const [job] = await queue.claim({ queue: declaration.name });
  const installed = await owner.transaction('write', async (tx) => await startupBinding(tx, declared, producer.sourceName, producer.permissions));
  const barrier = await owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, installed.contract, 'scheduler-fixture');
    return await resolveOperationScope(tx, installed.contract, binding, { runId: RUN, unitId: BARRIER_UNIT, generation: 1 });
  });
  const original = await owner.transaction('write', async (tx) => await resolveOperationScope(tx, installed.contract, installed.binding, { runId: options.run ?? RUN, unitId: `plugin-turns/${ROOT}`, generation: 1 }));
  // The start step a real attempt takes: the generation's fence is the queue attempt the claim runs under.
  await owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, installed.contract, 'fixture-store', [{ kind: 'system.unit', properties: ['*'], assert: true, retractOwn: true }]);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, installed.contract, { vertices: [{ kind: 'system.unit', uid: barrier.unitUid, key: {}, values: { fence: job!.attempt }, producer: binding.sourceUid, producerVersion: 'fixture-v1' }], removals: [] });
  });
  return {
    owner, queue, job: job!, contract: installed.contract, capability: installed.binding,
    runUid: barrier.runUid, unitUid: barrier.unitUid, originalUid: original.unitUid,
    originalUnit: (await readUnit(owner, `plugin-turns/${ROOT}`))!,
    close: async () => { await queue.stop(); await owner.close(); },
  };
}

/** The groups each unit's attempt answered `deferred`: what its completion confirms, once it succeeds cleanly. */
const confirmedByUnit = new Map<string, readonly { readonly operationKey: string; readonly groupKey: string }[]>();

/** Records one operation receipt under the original unit, answering each group with the status the caller names. */
async function record(world: ReplayWorld, groups: readonly { readonly key: string; readonly status: string }[], key = 'batch', unitUid = world.originalUid): Promise<void> {
  const host = createOperationHost({ owner: world.owner, queue: world.queue, job: world.job, contract: world.contract, capability: world.capability, runUid: world.runUid, unitUid });
  await host.execute({ key, request: { unitId: ROOT, key, reconciliation: 'final', groups: groups.map((one) => group(one.key, world, unitUid)), source: SOURCE } }, async () => ({ groups }));
  confirmedByUnit.set(unitUid, groups.filter((one) => one.status === 'deferred').map((one) => ({ operationKey: key, groupKey: one.key })));
}

/**
 * Publishes a unit with the completion a successful attempt records. `completion` names the decorations a turn
 * writes beside its outcome — how it ended and how many places it could not read — so a case can publish a
 * partial answer that holds facts, or a complete answer that carries problems.
 */
async function publishUnit(world: ReplayWorld, uid: string, completion: { readonly state?: string; readonly outcome?: string; readonly end?: string; readonly problems?: number } = {}): Promise<void> {
  // Only a clean, complete answer confirms what its attempt deferred: a partial answer or one with problems confirms
  // nothing, exactly as the host records it (ALX-2101, PR B).
  const confirmed = (completion.end ?? 'complete') === 'complete' && (completion.problems ?? 0) === 0 ? confirmedByUnit.get(uid) ?? [] : [];
  await world.owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, world.contract, 'fixture-store', [{ kind: 'system.unit', properties: ['*'], assert: true, retractOwn: true }]);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, world.contract, {
      vertices: [{ kind: 'system.unit', uid, key: {}, values: {
        state: completion.state ?? 'published', outcome: completion.outcome ?? 'completed',
        ...(completion.end === undefined ? {} : { end_state: completion.end }),
        ...(completion.problems === undefined ? {} : { problems: completion.problems }),
        ...(confirmed.length === 0 ? {} : { confirmed_deferred: JSON.stringify(confirmed) }),
      }, producer: binding.sourceUid, producerVersion: 'fixture-v1' }],
      removals: [],
    });
  });
}

/** A unit of the same run, opened as an attempt opens it: running, and published where the case says so. */
async function childUnit(world: ReplayWorld, id: string): Promise<{ readonly uid: string }> {
  const created = await world.owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, world.contract, 'scheduler-fixture');
    return await resolveOperationScope(tx, world.contract, binding, { runId: RUN, unitId: `plugin-turns/${id}`, generation: 1 });
  });
  return { uid: created.unitUid };
}

/**
 * The split link a producer wrote: a child pointing at its parent, carrying the moment the parent joined it.
 * Without that moment the link is a split no join sealed, which confirms nothing to a later replay.
 */
async function seal(world: ReplayWorld, parent: { readonly uid: string }, child: { readonly uid: string }, options: { readonly sealed?: boolean } = {}): Promise<void> {
  await world.owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, world.contract, 'scheduler-fixture');
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, world.contract, { vertices: [], removals: [], edges: [{ kind: 'system.unit-parent', from: { kind: 'system.unit', uid: child.uid, key: {} }, to: { kind: 'system.unit', uid: parent.uid, key: {} }, discriminator: child.uid, ...(options.sealed === false ? {} : { values: { sealed_at: 1 } }), producer: binding.sourceUid, producerVersion: binding.contractVersion }] });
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

/** Every operation the store holds, and every author edge of one: the graph rows a call writes for its own sake. */
async function graphOperations(world: ReplayWorld): Promise<{ readonly operations: number; readonly authors: number }> {
  const row = (await world.owner.run((tx) => tx.query<{ operations: string; authors: string }>(`SELECT
    (SELECT count(*) FROM node n JOIN entity k ON k.id = n.entity_id WHERE k.name = 'system.operation')::text AS operations,
    (SELECT count(*) FROM edge e JOIN entity k ON k.id = e.entity_id WHERE k.name = 'system.operation-author')::text AS authors`))).rows[0]!;
  return { operations: Number(row.operations), authors: Number(row.authors) };
}

/** The replay the fixture wires, over the real host: the roots, and the producers it declares. */
function replayOperations(world: ReplayWorld, roots: readonly string[], producers: Readonly<Record<string, FixtureProducer>> = { [ROOT]: PRODUCER }, declared: GraphContract = CONTRACT) {
  return fixtureOperations(world.owner, { roots, producers }, declared);
}

/** The barrier's own plan record, as its stored scope names the roots it waits for. */
function barrierPlan(roots: readonly string[]): UnitPlanRecord {
  return {
    unitId: BARRIER_UNIT, generation: 1, runId: RUN, stageId: 'plugin-turns', stageUnitId: FINALIZE_RETIREMENTS_UNIT,
    scope: finalizeRetirementsScope(roots), stagePosition: 1, planPosition: 1, plannedAt: 0, cacheVersions: {},
  } as unknown as UnitPlanRecord;
}

async function replay(world: ReplayWorld, ref: DeferredOperationRef, options: { readonly roots?: readonly string[]; readonly producers?: Readonly<Record<string, FixtureProducer>>; readonly job?: ClaimedJob; readonly declared?: GraphContract } = {}) {
  const roots = options.roots ?? [ROOT];
  const operations = replayOperations(world, roots, options.producers, options.declared);
  const unit = (await readUnit(world.owner, BARRIER_UNIT))!;
  return await operations.replayDeferredOperation!({ unit, plan: barrierPlan(roots), job: options.job ?? world.job, queue: world.queue }, ref);
}

const REF: DeferredOperationRef = { unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g1' };

test('a deferred group replays under its own producer, once, and answers its own receipt after', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(opened, opened.originalUid);
    const first = await replay(opened, REF);
    expect(first.status).toBe('applied');
    const written = first.status === 'blocked' ? 0 : first.written;
    expect(written).toBeGreaterThan(0);
    // The assertion stands under the ORIGINAL producer, never under the barrier's unit or its source.
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([opened.capability.sourceUid]);
    // The new receipt names the original receipt's uid and the group, and its unit link is the active barrier's.
    const originalReceipt = (await opened.owner.transaction('snapshot', (tx) => operationReceipt(tx, opened.contract, opened.originalUid, 'batch')))!;
    const replayReceipt = await opened.owner.transaction('snapshot', (tx) => operationReceipt(tx, opened.contract, opened.unitUid, `replay/${originalReceipt.uid}/g1`));
    expect(JSON.parse(replayReceipt!.result!)).toEqual({ status: 'applied', written });
    // A second replay after the first answers the standing receipt and writes nothing again — no fact, no
    // operation, and no author edge.
    const before = await graphOperations(opened);
    const second = await replay(opened, REF);
    expect(second).toEqual({ status: 'existing', written });
    expect(await scopeWrites(opened, opened.originalUid)).toHaveLength(1);
    expect(await graphOperations(opened)).toEqual(before);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses a group whose producer the fixture does not declare, and a group the barrier does not wait for', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(opened, opened.originalUid);
    await expect(replay(opened, REF, { producers: {} })).rejects.toThrow(/the fixture declares no producer for disk:code.repository/u);
    await expect(replay(opened, REF, { roots: ['git:code.commit'] })).rejects.toThrow(/is no sealed descendant of a root the barrier waits for/u);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses a receipt of another run, a generation that never published, and a group not recorded deferred', async () => {
  const other = await world({ run: 'other' });
  try {
    await record(other, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(other, other.originalUid);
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
    await publishUnit(applied, applied.originalUid);
    await expect(replay(applied, REF)).rejects.toThrow(/is not recorded deferred/u);
  } finally {
    await applied.close();
  }
}, 60_000);

test('refuses a receipt a later successful attempt of the same generation never confirmed', async () => {
  const opened = await world();
  try {
    // The attempt records a deferred group, then loses its lease: its receipt stands, and the generation later
    // publishes cleanly from a SECOND attempt that deferred nothing. The old receipt is not made valid by that
    // publication — the winning completion confirms only what its own attempt answered (ALX-2101, PR B).
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    confirmedByUnit.set(opened.originalUid, []);
    await publishUnit(opened, opened.originalUid);
    const before = await graphOperations(opened);
    await expect(replay(opened, REF)).rejects.toThrow(/was not confirmed by the completion/u);
    expect(await graphOperations(opened)).toEqual(before);
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([]);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses a partial answer that published facts, and a complete one that carries problems', async () => {
  const partial = await world();
  try {
    await record(partial, [{ key: 'g1', status: 'deferred' }]);
    // A turn that published entries and could not read every place it selected: `completed`, and not a clean answer.
    await publishUnit(partial, partial.originalUid, { outcome: 'completed', end: 'partial', problems: 2 });
    const before = await graphOperations(partial);
    await expect(replay(partial, REF)).rejects.toThrow(/recorded no complete, problem-free completion/u);
    expect(await graphOperations(partial)).toEqual(before);
    expect(await scopeWrites(partial, partial.originalUid)).toEqual([]);
  } finally {
    await partial.close();
  }
  const problems = await world();
  try {
    await record(problems, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(problems, problems.originalUid, { outcome: 'completed', end: 'complete', problems: 1 });
    await expect(replay(problems, REF)).rejects.toThrow(/recorded no complete, problem-free completion/u);
    expect(await scopeWrites(problems, problems.originalUid)).toEqual([]);
  } finally {
    await problems.close();
  }
}, 60_000);

test('writes only what the original producer was granted, and refuses a body that asks for more', async () => {
  const opened = await world();
  try {
    // The receipt records a group whose body states a property the producer's declaration never granted.
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: opened.job, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    await host.execute({ key: 'batch', request: { unitId: ROOT, key: 'batch', reconciliation: 'final', groups: [{
      key: 'g1',
      operation: { vertices: [{ kind: 'system.unit', uid: opened.originalUid, key: {}, values: { inputs_digest: 'widened' } }], removals: [] },
      preconditions: [],
    }], source: { plugin: 'fixture-a', version: 'fixture-v1', support: { 'system.unit': ['inputs_digest'] } } } }, async () => ({ groups: [{ key: 'g1', status: 'deferred' }] }));
    confirmedByUnit.set(opened.originalUid, [{ operationKey: 'batch', groupKey: 'g1' }]);
    await publishUnit(opened, opened.originalUid);
    // The barrier is the unit asking, and it holds no grant of its own: the group writes under the original producer's
    // declaration, so the writer refuses the wider statement instead of lending the barrier any authority.
    await expect(replay(opened, REF)).rejects.toThrow(/FORBIDDEN_SOURCE: system\.unit\.inputs_digest/u);
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([]);
  } finally {
    await opened.close();
  }
}, 30_000);

test("refuses a recorded body that reaches for the host's own bookkeeping properties", async () => {
  const opened = await world();
  try {
    // The flaw this case guards: running the receipt's body with the host's grant would lend the producer
    // `system.unit.committed_operations`, a property its declaration never granted.
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: opened.job, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    await host.execute({ key: 'batch', request: { unitId: ROOT, key: 'batch', reconciliation: 'final', groups: [{
      key: 'g1',
      operation: { vertices: [{ kind: 'system.unit', uid: opened.originalUid, key: {}, values: { committed_operations: 99 } }], removals: [] },
      preconditions: [],
    }], source: { plugin: 'fixture-a', version: 'fixture-v1', support: { 'system.unit': ['committed_operations'] } } } }, async () => ({ groups: [{ key: 'g1', status: 'deferred' }] }));
    confirmedByUnit.set(opened.originalUid, [{ operationKey: 'batch', groupKey: 'g1' }]);
    await publishUnit(opened, opened.originalUid);
    await expect(replay(opened, REF)).rejects.toThrow(/FORBIDDEN_SOURCE: system\.unit\.committed_operations/u);
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([]);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses after the attempt loses its lease, and writes nothing on the way', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(opened, opened.originalUid);
    expect((await replay(opened, REF)).status).toBe('applied');
    // The receipt stands, and the barrier's claim is settled: the standing receipt must not be answered by an
    // attempt that no longer holds the lease, and the refused call must leave the graph without an operation of its own.
    const before = await graphOperations(opened);
    await opened.queue.complete(declaration.name, opened.job, { reason: 'case settles the attempt' });
    await expect(replay(opened, REF)).rejects.toThrow(/ATTEMPT_STALE replay/u);
    expect(await graphOperations(opened)).toEqual(before);
  } finally {
    await opened.close();
  }
}, 30_000);

test('refuses another live claim: another unit, another generation', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(opened, opened.originalUid);
    // Three other claims are live at once: a unit of its own, another generation of the barrier, and a second
    // attempt of this very generation. A lease alone is not the authority the barrier's replay rests on.
    for (const data of [{ unitId: 'plugin-turns/disk:other', generation: 1 }, { unitId: BARRIER_UNIT, generation: 2 }]) {
      await opened.queue.enqueue({ queue: declaration.name, data });
    }
    const claims = await opened.queue.claim({ queue: declaration.name, limit: 2 });
    expect(claims).toHaveLength(2);
    const before = await graphOperations(opened);
    for (const claim of claims) {
      await expect(replay(opened, REF, { job: claim })).rejects.toThrow(/ATTEMPT_MISMATCH/u);
    }
    expect(await graphOperations(opened)).toEqual(before);
    expect(await scopeWrites(opened, opened.originalUid)).toEqual([]);
  } finally {
    await opened.close();
  }
}, 30_000);

test('accepts a published leaf of a sealed nested split, and refuses an unsealed one', async () => {
  const nested = await world();
  try {
    await publishUnit(nested, nested.originalUid);
    const parent = await childUnit(nested, PARENT);
    const leaf = await childUnit(nested, LEAF);
    // root -sealed-> PARENT -sealed-> LEAF: nine keys already make this shape through the default fan-out of eight.
    await seal(nested, { uid: nested.originalUid }, parent);
    await seal(nested, parent, leaf);
    // The leaf records its deferred group while it runs, and publishes with the completion its attempt answered.
    await record(nested, [{ key: 'g1', status: 'deferred' }], 'batch', leaf.uid);
    await publishUnit(nested, leaf.uid);
    await publishUnit(nested, parent.uid);
    // The reader's own answer names the SEALED LEAF in the stage's vocabulary, and the replay seam takes it directly.
    const open = await openDeferred(nested, { runId: RUN, unitId: `${BARRIER_UNIT}`, generation: 1, roots: [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }] });
    expect(open).toEqual([{ unitId: LEAF, generation: 1, operationKey: 'batch', groupKey: 'g1', }]);
    // Readiness asks the SAME walk what the root still owes (ALX-2113): a group a leaf a join sealed confirmed is part of
    // that root's settlement, so a partial sibling root is never admitted over it, and the execution walk finds it too.
    const settled = (await nested.owner.transaction('snapshot', async (tx) => await readDeferredSettlementsIn(tx, [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }])))!;
    expect(settled.get(deferredSettlementKey(`plugin-turns/${ROOT}`, 1))?.open).toEqual([{ operationKey: 'batch', groupKey: 'g1' }]);
    const applied = await replay(nested, { ...REF, unitId: open[0]!.unitId, generation: open[0]!.generation }, { producers: { [LEAF]: PRODUCER } });
    expect(applied.status).toBe('applied');
    // The replay closed the leaf's group for the root as well: both reads answer no open work once it stands.
    expect(await openDeferred(nested, { runId: RUN, unitId: BARRIER_UNIT, generation: 1, roots: [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }] })).toEqual([]);
    const closed = (await nested.owner.transaction('snapshot', async (tx) => await readDeferredSettlementsIn(tx, [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }])))!;
    expect(closed.get(deferredSettlementKey(`plugin-turns/${ROOT}`, 1))?.open).toEqual([]);
  } finally {
    await nested.close();
  }
  const unsealed = await world();
  try {
    await publishUnit(unsealed, unsealed.originalUid);
    const parent = await childUnit(unsealed, PARENT);
    const leaf = await childUnit(unsealed, LEAF);
    await seal(unsealed, { uid: unsealed.originalUid }, parent);
    // The link a split writes before its join: no `sealed_at`, so the join never confirmed this child.
    await seal(unsealed, parent, leaf, { sealed: false });
    await record(unsealed, [{ key: 'g1', status: 'deferred' }], 'batch', leaf.uid);
    await publishUnit(unsealed, leaf.uid);
    await publishUnit(unsealed, parent.uid);
    await expect(replay(unsealed, { ...REF, unitId: LEAF }, { producers: { [LEAF]: PRODUCER } })).rejects.toThrow(/is no sealed descendant of a root the barrier waits for/u);
  } finally {
    await unsealed.close();
  }
}, 60_000);

/** The barrier's open deferred groups, read in a snapshot transaction of the store. */
async function openDeferred(world: ReplayWorld, options: { readonly runId: string; readonly unitId: string; readonly generation: number; readonly roots: readonly { readonly unitId: string; readonly generation: number }[] }) {
  return await world.owner.transaction('snapshot', async (tx) => await readOpenDeferredIn(tx, options));
}

/** Whether the graph still holds an active vertex of this kind under this key value. */
async function activeVertex(world: ReplayWorld, kind: string, field: string, value: string): Promise<boolean> {
  return (await world.owner.run((tx) => tx.query<{ active: boolean }>(`SELECT graph_vertex_active(n.id,$1::text,1) AS active
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 AND n.key->>$2::text=$3::text`, [kind, field, value]))).rows[0]?.active ?? false;
}

/**
 * The real `on-parent-delete: restrict` shape: a repository whose file is a `restrict` child, the file stated by
 * another source (a person's own stream), and a deferred group that asks to retire the repository. The replay cannot
 * withdraw the child, so it answers `blocked` with the typed blocker and writes nothing — never a refusal read back
 * from an error text, and never a retry in a loop.
 */
const RETIRED = 'fixture.repo';
const CHILD = 'fixture.file';
const RESTRICT_EDGE = 'fixture.file-repository';
const restrictedContract: GraphContract = {
  vertex: [
    { name: RETIRED, table: generatedTableName(RETIRED, 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' }], capability: 'fixture' },
    { name: CHILD, table: generatedTableName(CHILD, 'vertex'), key: ['path'], keyEdges: [{ role: 'repository', edge: RESTRICT_EDGE, direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'path', type: 'text' }], capability: 'fixture' },
  ],
  edge: [{ name: RESTRICT_EDGE, table: generatedTableName(RESTRICT_EDGE, 'edge'), from: [CHILD], to: [RETIRED], repeats: false, cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'in repository', in: 'holds' }, ru: { out: 'в репозитории', in: 'держит' } }, fields: [], capability: 'fixture' }],
  dictionary: [],
};
const RESTRICT_CONTRACT = withAssertionContract(restrictedContract);
const REPO_REF = { kind: RETIRED, key: { name: 'example' } };
const FILE_REF = { kind: CHILD, key: { path: 'src/main.ts' }, keyEdges: { repository: REPO_REF } };
const HUMAN_SOURCE = '019a0000-0000-7000-8000-0000000000aa';
/** The producer may retire its own repository — the writer is never the thing that stops this replay. */
const RESTRICT_PRODUCER: FixtureProducer = { sourceName: 'fixture-a', permissions: [
  { kind: 'system.unit', properties: ['$exists', 'scope'], assert: true, retractOwn: true },
  { kind: RETIRED, properties: ['$exists'], assert: true, retractOwn: true },
] };

test('answers blocked, writing nothing, where a restrict child another source states still holds the retirement', async () => {
  const opened = await world({ contract: restrictedContract, declared: RESTRICT_CONTRACT, producer: RESTRICT_PRODUCER });
  try {
    // The producer's declaration is installed once before the case counts rows, so the replay's own resolution meets
    // a remembered installation and writes no operation of the fixture's.
    await opened.owner.transaction('write', async (tx) => await startupBinding(tx, RESTRICT_CONTRACT, RESTRICT_PRODUCER.sourceName, RESTRICT_PRODUCER.permissions));
    // The repository and the file belong to a person, not to the producer whose group is replayed.
    await opened.owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, RESTRICT_CONTRACT, HUMAN_SOURCE);
      await publishGraphDrafts(tx, RESTRICT_CONTRACT, {
        vertices: [{ ...REPO_REF, producer: 'human', producerVersion: '1' }, { ...FILE_REF, producer: 'human', producerVersion: '1' }],
        edges: [{ kind: RESTRICT_EDGE, from: FILE_REF, to: REPO_REF, producer: 'human', producerVersion: '1' }],
        removals: [],
      });
    });
    // The original producer's receipt records the group its final pass left deferred: one retirement of the repository.
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: opened.job, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    await host.execute({ key: 'batch', request: { unitId: ROOT, key: 'batch', reconciliation: 'final', groups: [{
      key: 'g1',
      operation: { vertices: [], removals: [{ ...REPO_REF }] },
      preconditions: [],
    }], source: SOURCE } }, async () => ({ groups: [{ key: 'g1', status: 'deferred' }] }));
    confirmedByUnit.set(opened.originalUid, [{ operationKey: 'batch', groupKey: 'g1' }]);
    await publishUnit(opened, opened.originalUid);
    /** The replay receipts the barrier holds: one per group it actually replayed, and none for a blocked answer. */
    const replayReceipts = async (): Promise<number> => {
      const uids = (await opened.owner.run((tx) => tx.query<{ uid: string }>(`SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id
        WHERE k.name='system.operation' AND EXISTS(SELECT 1 FROM edge e JOIN entity ek ON ek.id=e.entity_id
          WHERE ek.name='system.operation-unit' AND e.from_node=n.id AND e.to_node=(SELECT id FROM node WHERE uid=$1::uuid))`, [opened.unitUid]))).rows.map((row) => row.uid);
      const receipts = await opened.owner.transaction('snapshot', async (tx) => await readKindAssertions(tx, 'vertex', 'system.operation', ['key'], { subjectUids: uids }));
      return receipts.filter((row) => String(row.values['key'] ?? '').startsWith('replay/')).length;
    };
    const before = Number(await replayReceipts());
    // Nothing at all is written: no replay receipt, and no operation or author edge of the resolution's own.
    const rows = await graphOperations(opened);
    const answer = await replay(opened, REF, { declared: RESTRICT_CONTRACT, producers: { [ROOT]: RESTRICT_PRODUCER } });
    expect(answer.status).toBe('blocked');
    expect(answer.status === 'blocked' ? answer.blockers : []).toEqual([{ subject: { kind: RETIRED, key: { name: 'example' } }, role: 'repository', edge: RESTRICT_EDGE, child: CHILD, reason: 'restrict' }]);
    // A blocked answer is no write at all: no replay receipt of its own, and the person's rows stand as they were.
    expect(Number(await replayReceipts())).toBe(before);
    expect(await graphOperations(opened)).toEqual(rows);
    expect(await activeVertex(opened, RETIRED, 'name', 'example')).toBe(true);
    expect(await activeVertex(opened, CHILD, 'path', 'src/main.ts')).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('the open deferred reader answers confirmed, not-yet-replayed groups in code-point order', async () => {
  const opened = await world();
  try {
    // One receipt deferred two groups and applied a third: only what a barrier must still finish is open.
    await record(opened, [{ key: 'g2', status: 'deferred' }, { key: 'g1', status: 'deferred' }, { key: 'g3', status: 'applied' }]);
    await publishUnit(opened, opened.originalUid);
    const options = { runId: RUN, unitId: BARRIER_UNIT, generation: 1, roots: [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }] };
    expect(await openDeferred(opened, options)).toEqual([
      { unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g1', },
      { unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g2', },
    ]);
    // The reader's own answer is what a production barrier hands the replay seam, unchanged: a root's reference is
    // already in the stage's vocabulary, so the group resolves and applies (ALX-2107).
    const first = (await openDeferred(opened, options))[0]!;
    expect((await replay(opened, { unitId: first.unitId, generation: first.generation, operationKey: first.operationKey, groupKey: first.groupKey })).status).toBe('applied');
    // The replay closes the group it wrote: it is no longer open, and its sibling still waits.
    expect(await openDeferred(opened, options)).toEqual([
      { unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g2', },
    ]);
    // A generation a barrier does not cover — one the plan did not name — is no open work of this barrier.
    const elsewhere = await world({ run: 'other' });
    try {
      await record(elsewhere, [{ key: 'g1', status: 'deferred' }]);
      await publishUnit(elsewhere, elsewhere.originalUid);
      expect(await openDeferred(elsewhere, options)).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  } finally {
    await opened.close();
  }
}, 60_000);

/**
 * The receipt the SDK really records: a body in the plugin protocol's own shape, where removals are the only array and
 * the vertices key is absent altogether, and an evidence object rather than the writer's array. The replay translates it
 * through the same function the initial apply uses (ALX-2107).
 */
test('replays an agent removal-only receipt under the original attempt, using the barrier’s separate claim', async () => {
  const producer: FixtureProducer = { sourceName: 'fixture-a', permissions: [
    { kind: 'system.unit', properties: ['$exists', 'scope'], assert: true, retractOwn: true },
    { kind: RETIRED, properties: ['$exists', 'name'], assert: true, retractOwn: true },
  ] };
  const opened = await world({ contract: restrictedContract, declared: RESTRICT_CONTRACT, producer });
  try {
    await opened.owner.transaction('write', async (tx) => {
      const { binding } = await startupBinding(tx, RESTRICT_CONTRACT, producer.sourceName, producer.permissions);
      bindWriteCapability(tx, binding);
      await publishGraphDrafts(tx, RESTRICT_CONTRACT, {
        vertices: [
          { ...REPO_REF, producer: producer.sourceName, producerVersion: 'fixture-v1' },
          { kind: RETIRED, key: { name: 'own' }, producer: producer.sourceName, producerVersion: 'fixture-v1' },
        ],
        removals: [],
      });
    });
    await opened.queue.enqueue({ queue: declaration.name, data: { unitId: `plugin-turns/${ROOT}`, generation: 1 } });
    const [originalClaim] = await opened.queue.claim({ queue: declaration.name });
    expect(originalClaim!.id).not.toBe(opened.job.id);
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: originalClaim!, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    const ref = { ...REF, groupKey: AGENT_RETIREMENTS_GROUP };
    await host.execute({ key: ref.operationKey, agentSubmission: true, request: { removals: [{ kind: RETIRED, key: { name: 'own' } }] } },
      async () => ({ written: 0, agentRetirements: SOURCE, groups: [{ key: ref.groupKey, status: 'deferred' }] }));
    confirmedByUnit.set(opened.originalUid, [{ operationKey: ref.operationKey, groupKey: ref.groupKey }]);
    await publishUnit(opened, opened.originalUid);
    const journalLineage = async () => (await opened.owner.run(tx => tx.query<{ attempt: string }>(`
      SELECT target.uid::text AS attempt FROM edge e JOIN entity ek ON ek.id=e.entity_id
      JOIN node target ON target.id=e.to_node WHERE ek.name='system.agent-journal-operation-attempt' ORDER BY e.id`))).rows.map(row => row.attempt);
    const originalAttempt = agentJournalAttemptUid({ unitGeneration: 1, job: originalClaim!.id, jobAttempt: originalClaim!.attempt });
    expect(await journalLineage()).toEqual([originalAttempt]);
    expect(await opened.owner.transaction('snapshot', async tx =>
      (await readKindAssertions(tx, 'vertex', RETIRED, [], { contract: opened.contract, currentValues: true })).map(row => row.key['name']).sort())).toEqual(['example', 'own']);
    expect((await replay(opened, ref, { declared: RESTRICT_CONTRACT, producers: { [ROOT]: producer } })).status).toBe('applied');
    expect(await journalLineage()).toEqual([originalAttempt, originalAttempt]);
    expect(await activeVertex(opened, RETIRED, 'name', 'own')).toBe(false);
    expect(await activeVertex(opened, RETIRED, 'name', 'example')).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('the recorded operation is translated into the writer\'s drafts, evidence included', () => {
  // The SDK's body is the plugin protocol's shape, the writer's is another: absent arrays are empty, and one evidence
  // object becomes the writer's evidence array. Both paths translate through this function (ALX-2107).
  const drafts = recordedOperationDrafts({ removals: [{ kind: RETIRED, key: { name: 'own' } }], vertices: [{ kind: CHILD, key: { path: 'src/main.ts' }, evidence: { target: REPO_REF, path: 'src/main.ts', lineStart: 3, lineEnd: 4 } }] }, SOURCE);
  expect(drafts.vertices).toEqual([{ kind: CHILD, key: { path: 'src/main.ts' }, evidence: [{ target: REPO_REF, locator: { path: 'src/main.ts', lineStart: 3, lineEnd: 4 } }], producer: 'fixture-a', producerVersion: 'fixture-v1' }]);
  expect(drafts.edges).toEqual([]);
  expect(drafts.edgeRemovals).toEqual([]);
  expect(drafts.removals).toEqual([{ kind: RETIRED, key: { name: 'own' }, evidence: [], producer: 'fixture-a' }]);
});

test('checks a group\'s terms before it can be answered blocked, and a stale group is a revision conflict', async () => {
  const opened = await world({ contract: restrictedContract, declared: RESTRICT_CONTRACT, producer: RESTRICT_PRODUCER });
  try {
    await opened.owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, RESTRICT_CONTRACT, HUMAN_SOURCE);
      await publishGraphDrafts(tx, RESTRICT_CONTRACT, {
        vertices: [{ ...REPO_REF, producer: 'human', producerVersion: '1' }, { ...FILE_REF, producer: 'human', producerVersion: '1' }],
        edges: [{ kind: RESTRICT_EDGE, from: FILE_REF, to: REPO_REF, producer: 'human', producerVersion: '1' }],
        removals: [],
      });
    });
    const host = createOperationHost({ owner: opened.owner, queue: opened.queue, job: opened.job, contract: opened.contract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.originalUid });
    await host.execute({ key: 'batch', request: { unitId: ROOT, key: 'batch', reconciliation: 'final', groups: [{
      key: 'g1',
      operation: { removals: [{ ...REPO_REF }] },
      // A read that saw a sequence the graph has left behind: the terms are checked before the blockers, so the answer
      // is a revision conflict to reread and replan from, never `blocked` against a newer fact (ALX-2107).
      preconditions: [{ subject: { sort: 'vertex', kind: RETIRED, key: { name: 'example' } }, recordedSequence: '999' }],
    }], source: SOURCE } }, async () => ({ groups: [{ key: 'g1', status: 'deferred' }] }));
    confirmedByUnit.set(opened.originalUid, [{ operationKey: 'batch', groupKey: 'g1' }]);
    await publishUnit(opened, opened.originalUid);
    const before = await graphOperations(opened);
    await expect(replay(opened, REF, { declared: RESTRICT_CONTRACT, producers: { [ROOT]: RESTRICT_PRODUCER } })).rejects.toThrow(/REVISION_CONFLICT/u);
    expect(await graphOperations(opened)).toEqual(before);
    expect(await activeVertex(opened, RETIRED, 'name', 'example')).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a many-rooted barrier reads its open groups in one lookup and one receipt read', async () => {
  const opened = await world();
  try {
    await record(opened, [{ key: 'g1', status: 'deferred' }]);
    await publishUnit(opened, opened.originalUid);
    const roots: { readonly unitId: string; readonly generation: number }[] = [{ unitId: `plugin-turns/${ROOT}`, generation: 1 }];
    for (let index = 0; index < 40; index += 1) {
      const id = `disk:code.repository#${String(index).padStart(4, '0')}`;
      const { uid } = await childUnit(opened, id);
      await publishUnit(opened, uid);
      roots.push({ unitId: `plugin-turns/${id}`, generation: 1 });
    }
    const measure = async (measured: readonly { readonly unitId: string; readonly generation: number }[]): Promise<{ readonly answer: readonly unknown[]; readonly statements: number }> => {
      let statements = 0;
      const answer = await opened.owner.transaction('snapshot', async (tx) => {
        const query = tx.query.bind(tx);
        tx.query = (async (sql: string, values?: readonly unknown[]) => { statements += 1; return await query(sql, values); }) as typeof tx.query;
        try { return await readOpenDeferredIn(tx, { runId: RUN, unitId: BARRIER_UNIT, generation: 1, roots: measured }); } finally { tx.query = query; }
      });
      return { answer, statements };
    };
    const few = await measure(roots.slice(0, 1));
    const many = await measure(roots);
    expect(many.answer).toEqual([{ unitId: ROOT, generation: 1, operationKey: 'batch', groupKey: 'g1', }]);
    // Forty-one roots cost what one root costs: the reader's reads are fixed, never one or two per root.
    expect(many.statements - few.statements).toBeLessThanOrEqual(2);
    // Readiness asks the same store what every root still OWES, and that read is batched the same way: forty-one roots
    // cost what one costs, where a settlement read per root cost U×R under the write lock (ALX-2113).
    const settle = async (measured: readonly { readonly unitId: string; readonly generation: number }[]): Promise<{ readonly statements: number }> => {
      let statements = 0;
      await opened.owner.transaction('snapshot', async (tx) => {
        const query = tx.query.bind(tx);
        tx.query = (async (sql: string, values?: readonly unknown[]) => { statements += 1; return await query(sql, values); }) as typeof tx.query;
        try { await readDeferredSettlementsIn(tx, measured); } finally { tx.query = query; }
      });
      return { statements };
    };
    const fewSettled = await settle(roots.slice(0, 1));
    const manySettled = await settle(roots);
    expect(manySettled.statements - fewSettled.statements).toBeLessThanOrEqual(2);
  } finally {
    await opened.close();
  }
}, 60_000);
