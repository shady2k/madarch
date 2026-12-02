import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createTestDatabaseOwner } from './test-database.js';
import { advanceUnitIn, createUnitIn, fillEdge, readRunStateSnapshot, readUnit, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { createOrchestrator, schedulerPass, sweepUnits, workOnce, type FillOrchestrator } from '../src/fill/orchestrator.js';
import type { SqlExecutor, SqlTransactionKind } from '../src/sql-driver.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { appendProgressBatchIn, readProgress, readSealedChildren, recordUnitPlanIn, recordUnitReadBatchIn, sealSplitIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { newUid } from '../src/graph/uid.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { readKindAssertions } from '../src/graph/records.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import type { UnitState } from '../src/fill/fsm.js';
import { canonicalJsonDigest } from '../src/model/canonical.js';

// ---------------------------------------------------------------------------------------------
// The scheduler resumes sealed split checkpoints (madarch-47vw.8, ALX-2118).
// ---------------------------------------------------------------------------------------------

const graphContract = withAssertionContract(withManifestContract(EMPTY_CONTRACT));

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
let queue: Awaited<ReturnType<typeof createPgBossQueue>>;
const queueName = 'fill-units';
beforeAll(async () => {
  owner = await createTestDatabaseOwner();
  queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: queueName, leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
});
afterAll(async () => { await queue?.stop(); await owner?.close(); });

function orchestratorFor(stage: FillStage, database: Pick<typeof owner, 'transaction' | 'graphContract'> = owner, graph: Parameters<typeof createOrchestrator>[0]['graph'] = () => ({ query: async () => [] })): FillOrchestrator {
  return createOrchestrator({
    database, registry: new StageRegistry().register(stage), queue, queueName, product: stage.id,
    configuration: () => undefined,
    snapshot: () => ({ repository: `example.com/${stage.id}`, defaultBranch: 'main', commit: 'abc', registryHash: 'fixture' }),
    graph, inputs: () => ({}), operations: fixtureOperations(owner), clock: () => 10,
    limits: { maxSplitChildren: 2, maxSplitDepth: 1 },
  });
}

/** A committed checkpoint, built in one write without running the workers that produced it. */
async function seedRun(stage: string, units: readonly { readonly name: string; readonly state: UnitState; readonly parent?: string; readonly blockedBecause?: string }[], tracked?: string): Promise<void> {
  const run = newUid();
  const ids = new Map(units.map(unit => [unit.name, newUid()]));
  await writeOrchestration(owner, async tx => {
    const { binding, contract } = await startupBinding(tx, graphContract, 'fill-state');
    const producer = { producer: binding.sourceUid, producerVersion: '1' };
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { ...producer, kind: 'system.run', key: {}, uid: run, values: {
          run_name: stage, product_name: stage, state: 'running', planning_epoch: 1, planning_closed: true,
          has_selection: false, created_at: 1, updated_at: 1,
        } },
        ...units.map(({ name, state }, position) => ({ ...producer, kind: 'system.unit', key: {}, uid: ids.get(name)!, values: {
          unit_name: `${stage}/${name}`, product_name: stage, stage_name: stage, scope: name, generation: 1, state,
          inputs_digest: canonicalJsonDigest({ inputs: {}, versions: { stage: `${stage}@1` } }), fence: 0, attempt: 0, retries_left: 0, updated_at: 1,
          ...(state === 'published' ? { published_at: 1 } : {}),
          plan_stage_name: stage, plan_stage_unit_name: name, plan_scope: name, plan_stage_position: 0, plan_position: position, planned_at: 1,
        } })),
      ],
      edges: units.flatMap(({ name, parent }) => {
        const uid = ids.get(name)!;
        return [
          { ...fillEdge('system.unit-run', 'system.unit', uid, 'system.run', run), ...producer },
          ...(parent === undefined ? [] : [{ ...fillEdge('system.unit-parent', 'system.unit', uid, 'system.unit', ids.get(parent)!), ...producer, discriminator: uid, values: { sealed_at: 1 } }]),
        ];
      }),
      removals: [],
    });
    await appendProgressBatchIn(tx, units.flatMap<Parameters<typeof appendProgressBatchIn>[1][number]>(({ name, state, blockedBecause }) => {
      const subject = { runId: stage, at: 1, stage, unitId: `${stage}/${name}`, generation: 1 };
      if (state === 'waiting_children') return [{ ...subject, kind: 'unit-split' as const, summary: 'the unit split and waits for its children' }];
      if (blockedBecause !== undefined) return [{ ...subject, kind: 'unit-blocked' as const, summary: blockedBecause }];
      return [];
    }));
    if (tracked !== undefined) await recordUnitReadBatchIn(tx, [{ unitId: `${stage}/${tracked}`, generation: 1, query: 'SELECT module FROM modules', rows: [], at: 1 }]);
  });
}

function checkpointStage(id: string): FillStage {
  return {
    id, version: 1, consumes: { required: [], optional: [] }, produces: [],
    configSchema: Type.Object({}), defaults: DEFAULT_STAGE_DEFAULTS,
    plan: () => { throw new Error('a committed checkpoint must not be replanned'); },
    execute: (_unit, context) => {
      if (!context.sealedChildren?.length) throw new Error('the resumed parent must build on its sealed child');
      if (context.split?.fanout !== 2 || context.split.depth !== 1) throw new Error('the resumed worker must see the configured split bounds');
      return { outcome: 'draft' };
    },
  };
}

test('a restarted worker joins a sealed four-level branch without replanning or splitting again', async () => {
  const id = 'deep';
  const options = { runId: id };
  await seedRun(id, [
    { name: 'root', state: 'waiting_children' },
    { name: 'one', state: 'waiting_children', parent: 'root' },
    { name: 'two', state: 'waiting_children', parent: 'one' },
    { name: 'three', state: 'waiting_children', parent: 'two' },
    { name: 'leaf', state: 'published', parent: 'three' },
  ]);
  const orchestrator = orchestratorFor(checkpointStage(id));
  const branch = ['root', 'one', 'two', 'three', 'leaf'];
  for (const [index, name] of branch.slice(0, -1).entries()) {
    expect(await readSealedChildren(owner, `${id}/${name}`, 1)).toEqual([{ unitId: `${id}/${branch[index + 1]}`, generation: 1, sealedAt: 1 }]);
  }
  const splits = (await readProgress(owner, id)).filter(event => event.kind === 'unit-split');
  expect(splits.map(event => [event.unitId, event.generation])).toEqual(branch.slice(0, -1).map(name => [`${id}/${name}`, 1]));
  const swept = await sweepUnits(orchestrator, options);
  expect(swept.swept).toEqual([expect.objectContaining({ unitId: `${id}/three`, outcome: 'join-enqueued' })]);
  expect((await workOnce(orchestrator, { worker: 'restarted' })).result).toBe('published');
  expect((await readUnit(owner, `${id}/three`))?.state).toBe('published');
  const events = await readProgress(owner, id);
  expect(events.filter(event => event.kind === 'unit-split')).toEqual(splits);
  expect(events.filter(event => event.kind === 'unit-joined').map(event => event.unitId)).toEqual([`${id}/three`]);
});

test('an unready split uses one snapshot and constant SQL for two or eight sealed children', async () => {
  async function measure(width: number): Promise<number> {
    const id = `waiting-${width}`;
    await seedRun(id, [
      { name: 'root', state: 'waiting_children' },
      { name: 'published', state: 'published', parent: 'root' },
      ...Array.from({ length: width - 1 }, (_, index) => ({ name: `leaf-${index}`, state: 'planned' as const, parent: 'root' })),
    ], 'published');
    const transactions: SqlTransactionKind[] = [];
    let statements = 0;
    const transaction: typeof owner.transaction = (kind, work, options) => owner.transaction(kind, tx => {
      transactions.push(kind);
      const query: SqlExecutor['query'] = (sql, values) => { statements += 1; return tx.query(sql, values); };
      return work(new Proxy(tx, { get: (target, property, receiver) => property === 'query' ? query : Reflect.get(target, property, receiver) }));
    }, options);
    const database = { transaction, graphContract: owner.graphContract };
    const orchestrator = orchestratorFor(checkpointStage(id), database, () => {
      throw new Error('an unready branch must not replay the published child’s tracked reads');
    });
    expect(await sweepUnits(orchestrator, { runId: id })).toEqual({ swept: [], refused: [] });
    expect(transactions).toEqual(['snapshot']);
    return statements;
  }
  const narrow = await measure(2);
  expect(narrow).toBeGreaterThan(0);
  expect(await measure(8)).toBe(narrow);
});

test.each(['seal', 'snapshot'] as const)('a fresh child stays visible when the PostgreSQL clock steps back at the %s', async boundary => {
  const runId = `split-clock-${boundary}`;
  const parent = `${runId}/root`;
  const child = `${runId}/leaf`;
  const at = 10;
  await seedRun(runId, [{ name: 'root', state: 'running' }]);

  await writeOrchestration(owner, async tx => {
    await appendProgressBatchIn(tx, [{ runId, at, stage: '', unitId: '', generation: null, kind: 'run-started', summary: 'fixture run' }]);
    await tx.query('CREATE SCHEMA IF NOT EXISTS madarch_test_clock');
    await tx.query(`CREATE OR REPLACE FUNCTION madarch_test_clock.statement_timestamp() RETURNS timestamptz LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('madarch_test_clock.read_at', true), '')::timestamptz, pg_catalog.statement_timestamp()) $$`);
    await tx.query(`CREATE OR REPLACE FUNCTION madarch_test_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
      SELECT coalesce(nullif(current_setting('madarch_test_clock.write_at', true), '')::timestamptz, pg_catalog.clock_timestamp()) $$`);
    await tx.query('SET LOCAL search_path TO madarch_test_clock, pg_catalog, public');
    const times = (await tx.query<{ before: string; ahead: string }>(`SELECT pg_catalog.clock_timestamp()::text AS before,
      (pg_catalog.clock_timestamp() + interval '1 day')::text AS ahead`)).rows[0]!;
    // For the snapshot, simulate the clock running ahead during child creation and returning before
    // the seal and parent state are recorded. The SQL snapshot then contains both ends of the edge.
    if (boundary === 'snapshot') {
      await tx.query("SELECT set_config('madarch_test_clock.write_at', $1, true)", [times.ahead]);
      await tx.query("SELECT set_config('madarch_test_clock.read_at', $1, true)", [times.ahead]);
    }
    const unit = await createUnitIn(tx, { unitId: child, product: runId, runId, stageId: runId, scopeKey: 'leaf', inputsDigest: 'fixture', retries: 0, at });
    expect(unit.generation).toBe(1);
    // For the seal, move the read clock back immediately after creating the child.
    if (boundary === 'seal') await tx.query("SELECT set_config('madarch_test_clock.read_at', $1, true)", [times.before]);
    await recordUnitPlanIn(tx, { unitId: child, generation: 1, runId, stageId: runId, stageUnitId: 'leaf', scope: 'leaf', stagePosition: 0, planPosition: 1, at });
    if (boundary === 'snapshot') await tx.query("SELECT set_config('madarch_test_clock.write_at', '', true)");
    await sealSplitIn(tx, { parentUnitId: parent, parentGeneration: 1, children: [{ unitId: child, generation: 1 }], at });
    const waiting = await advanceUnitIn(tx, { unitId: parent, event: { type: 'wait-for-children', at, generation: 1, fence: 0,
      children: [{ unitId: child, generation: 1, published: false, fresh: false, failed: false }] } });
    expect(waiting.ok).toBe(true);
  });

  const snapshot = await readRunStateSnapshot(owner, runId);
  expect(snapshot.waitingChildStates?.get(parent)).toEqual(['planned']);
  expect(snapshot.units.find(unit => unit.unitId === child)).toMatchObject({ generation: 1, state: 'planned' });
  expect(await readSealedChildren(owner, parent, 1)).toEqual([{ unitId: child, generation: 1, sealedAt: at }]);
});

test('the next split transaction seals a committed generation whose validity starts after the clock moved back', async () => {
  const runId = 'split-clock-next-transaction';
  const parent = `${runId}/root`;
  const child = `${runId}/leaf`;
  const at = 10;
  await seedRun(runId, [{ name: 'root', state: 'running' }]);
  const childUid = await writeOrchestration(owner, async tx => {
    await tx.query('CREATE SCHEMA IF NOT EXISTS madarch_test_clock');
    await tx.query(`CREATE OR REPLACE FUNCTION madarch_test_clock.transaction_timestamp() RETURNS timestamptz LANGUAGE sql STABLE AS $$
      SELECT pg_catalog.transaction_timestamp() + interval '1 day' $$`);
    await tx.query('SET LOCAL search_path TO madarch_test_clock, pg_catalog, public');
    await createUnitIn(tx, { unitId: child, product: runId, runId, stageId: runId, scopeKey: 'leaf', inputsDigest: 'fixture', retries: 0, at });
    return await readUnitGraphUidIn(tx, child, 1);
  });
  expect(childUid).toBeDefined();

  await expect(writeOrchestration(owner, async tx => {
    const { binding, contract } = await startupBinding(tx, graphContract, 'fill-orchestration');
    const parentUid = await readUnitGraphUidIn(tx, parent, 1);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edges: [{
      kind: 'system.unit-parent', from: { kind: 'system.unit', uid: childUid!, key: {} },
      to: { kind: 'system.unit', uid: parentUid!, key: {} }, discriminator: childUid!, validFrom: '2000-01-01T00:00:00Z',
      producer: binding.sourceUid, producerVersion: binding.contractVersion,
    }] });
  })).rejects.toThrow(`MISSING_ENDPOINT system.unit ${childUid}`);

  await writeOrchestration(owner, async tx => {
    const subjectUids = [childUid!];
    const [current] = await readKindAssertions(tx, 'vertex', 'system.unit', ['generation'], { subjectUids, currentFillState: true });
    expect(current?.values.generation).toBe(1);
    expect(await readKindAssertions(tx, 'vertex', 'system.unit', ['generation'], { subjectUids })).toEqual([]);
    await sealSplitIn(tx, { parentUnitId: parent, parentGeneration: 1, children: [{ unitId: child, generation: 1 }], at });
    await recordUnitPlanIn(tx, { unitId: child, generation: 1, runId, stageId: runId, stageUnitId: 'leaf', scope: 'leaf', stagePosition: 0, planPosition: 1, at });
    const waiting = await advanceUnitIn(tx, { unitId: parent, event: { type: 'wait-for-children', at, generation: 1, fence: 0,
      children: [{ unitId: child, generation: 1, published: false, fresh: false, failed: false }] } });
    expect(waiting.ok).toBe(true);
  });

  const snapshot = await readRunStateSnapshot(owner, runId);
  expect(snapshot.waitingChildStates?.get(parent)).toEqual(['planned']);
  expect(snapshot.plans.find(plan => plan.unitId === child)?.generation).toBe(1);
  expect(await readSealedChildren(owner, parent, 1)).toEqual([{ unitId: child, generation: 1, sealedAt: at }]);
});

// ---------------------------------------------------------------------------------------------
// A split child that is blocked settles its parent, and the run ends instead of holding it open.
// ---------------------------------------------------------------------------------------------

test('a blocked child settles its parent and dependants, and the finished run retains its reason', async () => {
  const id = 'modules';
  const reason = 'the fixture cannot descend further';
  const stage: FillStage = {
    ...checkpointStage(id),
    unitScheduling: name => ({ after: name === 'middle' ? ['left'] : name === 'leaf' ? ['middle'] : [], group: id, concurrency: 4 }),
  };
  await seedRun(id, [
    { name: 'root', state: 'waiting_children' },
    { name: 'left', state: 'blocked', parent: 'root', blockedBecause: reason },
    { name: 'middle', state: 'planned' },
    { name: 'leaf', state: 'planned' },
  ]);
  let writes = 0;
  const transaction: typeof owner.transaction = (kind, work, options) => {
    if (kind === 'write') writes += 1;
    return owner.transaction(kind, work, options);
  };
  const orchestrator = orchestratorFor(stage, { transaction, graphContract: owner.graphContract });
  const swept = await sweepUnits(orchestrator, { runId: id });
  expect(swept.swept).toEqual([expect.objectContaining({ unitId: 'modules/root', outcome: 'join-failed' })]);
  expect((await readUnit(owner, 'modules/root'))?.state).toBe('failed');

  writes = 0;
  const pass = await schedulerPass(orchestrator, { runId: id });
  expect(pass.admitted).toBe(0);
  expect(pass.run.state).toBe('failed');
  const detail = await readFillRunDetail(owner, id, { now: 30, detail: true });
  expect(detail).toMatchObject({ units: expect.arrayContaining([expect.objectContaining({
    unitId: 'modules/left', status: 'skipped', blockedBecause: reason,
  })]) });
  const events = await readProgress(owner, id);
  expect(events.filter(event => event.kind === 'unit-blocked').map(event => event.unitId)).toEqual(['modules/left', 'modules/middle', 'modules/leaf']);
  expect(events.filter(event => event.kind === 'unit-failed' && event.unitId === 'modules/root')).toEqual([
    expect.objectContaining({ summary: expect.stringContaining('modules/left (generation 1)') }),
  ]);

  // Two admission blocks, one batch skip, one run settlement, and one chain check.
  expect(writes).toBe(5);
});
