import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createTestDatabaseOwner } from './test-database.js';
import { fillEdge, readUnit } from '../src/graph/fill-state.js';
import { createOrchestrator, schedulerPass, sweepUnits, workOnce, type FillOrchestrator } from '../src/fill/orchestrator.js';
import type { SqlExecutor, SqlTransactionKind } from '../src/sql-driver.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { appendProgressBatchIn, readProgress, readSealedChildren, recordUnitReadBatchIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { newUid } from '../src/graph/uid.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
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
  const detail = await readFillRunDetail(owner, id, { now: 30 });
  expect(detail?.units.find(unit => unit.unitId === 'modules/left')).toMatchObject({ status: 'skipped', blockedBecause: reason });
  const events = await readProgress(owner, id);
  expect(events.filter(event => event.kind === 'unit-blocked').map(event => event.unitId)).toEqual(['modules/left', 'modules/middle', 'modules/leaf']);
  expect(events.filter(event => event.kind === 'unit-failed' && event.unitId === 'modules/root')).toEqual([
    expect.objectContaining({ summary: expect.stringContaining('modules/left (generation 1)') }),
  ]);

  // Two admission blocks, one batch skip, one run settlement, and one chain check.
  expect(writes).toBe(5);
});
