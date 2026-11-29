import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createTestDatabaseOwner } from './test-database.js';
import { createRun, readRun, readUnit } from '../src/graph/fill-state.js';
import { createOrchestrator, planRun, schedulerPass, sweepUnits, workOnce, type FillOrchestrator } from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage, type StageUnitScope } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { fixtureOperations } from './fill-operation-fixture.js';

// ---------------------------------------------------------------------------------------------
// The run seals the tree a plan declares: the depth a plan of more partitions than one level
// holds needs is the plan's own, and the run's generic bound still governs every other split
// (madarch-47vw.8, ALX-2118).
// ---------------------------------------------------------------------------------------------

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** One partition of a plan: the keys a producer answers for. */
type Partition = { readonly keys: readonly { readonly path: string }[] };

/** What a child of the tree holds: its own keys, or the partitions it descends into. */
interface TreeScope {
  readonly keys?: readonly { readonly path: string }[];
  readonly partitions?: readonly Partition[];
}

/**
 * The children one split of a plan seals: its partitions divided into groups of the run's fan-out, each group
 * carrying the partitions it holds. A group of one partition is a leaf.
 */
function splitGroups(id: string, partitions: readonly Partition[], fanout: number): StageUnitScope[] {
  const width = Math.ceil(partitions.length / fanout);
  const children: StageUnitScope[] = [];
  for (let offset = 0; offset < partitions.length; offset += width) {
    const group = partitions.slice(offset, offset + width);
    const scope = group.length === 1 ? { keys: group[0]!.keys } : { partitions: group };
    children.push({ id: `${id}#${group.map((partition) => partition.keys[0]!.path).join('+')}`, scope: JSON.stringify(scope) });
  }
  return children;
}

/**
 * The orchestrator of one case, with the queue and the store it runs on. Every case names its own product and its
 * own stage: a unit's identity is the stage's and the product's, and two cases that shared them would stand on one
 * another's units.
 */
async function orchestratorFor(stage: FillStage, product: string, limits: Record<string, number> = {}, database: typeof owner = owner): Promise<{ readonly orchestrator: FillOrchestrator; readonly queue: Awaited<ReturnType<typeof createPgBossQueue>> }> {
  const queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: 'fill-units', leaseSeconds: 60, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  const registry = new StageRegistry().register(stage);
  const orchestrator = createOrchestrator({
    database, registry, queue, queueName: 'fill-units', product,
    configuration: () => undefined,
    snapshot: () => ({ repository: `example.com/${product}`, defaultBranch: 'main', commit: 'abc', registryHash: 'fixture' }),
    graph: () => ({ query: async () => [] }), inputs: () => ({}), operations: fixtureOperations(owner), clock: () => 10,
    ...(Object.keys(limits).length === 0 ? {} : { limits: limits as never }),
  });
  return { orchestrator, queue };
}

test('the run seals the split the plan declares, as deep as the plan needs', async () => {
  // A plan of more partitions than one level of the tree holds: three partitions at a fan-out of two need two
  // levels, and the run's own generic bound of one would refuse the second (madarch-47vw.8).
  const all: Partition[] = [{ keys: [{ path: 'file-1' }] }, { keys: [{ path: 'file-2' }] }, { keys: [{ path: 'file-3' }] }];
  const fanout = 2;
  const levels = 2;
  const stage: FillStage = {
    id: 'deep', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 8 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }], coverage: 'planned' }),
    execute: (unit, context) => {
      const scope = unit.scope === 'root' ? undefined : JSON.parse(unit.scope) as TreeScope;
      const answer = { plugin: 'fixture', kind: 'module-facts', producerVersion: '1', outcome: 'completed' as const, produced: 1, end: 'complete' as const, problems: 0 };
      // A leaf runs its one partition, and a parent whose children settled joins them.
      if (scope?.keys !== undefined) {
        context.completeOutcome?.(answer);
        return { outcome: 'draft' };
      }
      if (context.sealedChildren !== undefined) {
        context.completeOutcome?.(answer);
        return { outcome: 'draft' };
      }
      const held = scope?.partitions ?? all;
      return { outcome: 'split', children: splitGroups(unit.id, held, fanout), plan: { kind: 'key-plan', levels } };
    },
  };
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-deep', { maxInFlight: 64, maxSplitChildren: fanout, maxSplitDepth: 1 });
  try {
    await createRun(owner, { runId: 'deep-plan', product: 'shop-deep', at: 1 });
    expect((await planRun(orchestrator, { runId: 'deep-plan' })).outcome).toBe('planned');
    // The tree is worked level by level, and every level of it is sealed: the split that nests deeper than the run's
    // own bound is the one the plan's own depth allows.
    for (let round = 0; round < 12; round += 1) {
      await schedulerPass(orchestrator, { runId: 'deep-plan' });
      for (;;) {
        const worked = await workOnce(orchestrator, { worker: `worker-${String(round)}` });
        if (!worked.claimed) break;
      }
      const run = await readRun(owner, 'deep-plan');
      if (run !== null && ['succeeded', 'completed_partial', 'failed', 'cancelled'].includes(run.state)) break;
    }
    const units = await readFillRunDetail(owner, 'deep-plan', { now: 30 });
    expect(units?.units.filter((unit) => unit.status === 'blocked')).toEqual([]);
    // No unit of the tree was refused: the run's own bound of one level would have refused the second split with
    // "the split would nest 2 deep, past the 1 splits may nest".
    expect((await readProgress(owner, 'deep-plan')).filter((event) => event.kind === 'unit-blocked')).toEqual([]);
    // The plan's partitions all reached a leaf, and the root joined them.
    expect(units?.units.filter((unit) => unit.status === 'published').length).toBeGreaterThan(1);
    expect(units?.units.find((unit) => unit.unitId === 'deep/root')?.status).toBe('published');
  } finally { await queue.stop(); }
});

test('the stage is handed the split bounds the run holds, not the defaults', async () => {
  let seen: { readonly fanout: number; readonly depth: number } | undefined;
  const stage: FillStage = {
    id: 'bounds', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 1 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }], coverage: 'planned' }),
    execute: (_unit, context) => {
      seen = context.split;
      return { outcome: 'draft' };
    },
  };
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-bounds', { maxSplitChildren: 2, maxSplitDepth: 1 });
  try {
    await createRun(owner, { runId: 'effective-limits', product: 'shop-bounds', at: 1 });
    await planRun(orchestrator, { runId: 'effective-limits' });
    await schedulerPass(orchestrator, { runId: 'effective-limits' });
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    // The run's own limits, so the splits the stage asks for are the ones this run accepts (ALX-2118).
    expect(seen).toEqual({ fanout: 2, depth: 1 });
  } finally { await queue.stop(); }
});

// ---------------------------------------------------------------------------------------------
// A split child that is blocked settles its parent, and the run ends instead of holding it open.
// ---------------------------------------------------------------------------------------------

test('a blocked child settles its parent and the run, and the reason stands on the blocked unit', async () => {
  const stage: FillStage = {
    id: 'modules', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 2 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }], coverage: 'planned' }),
    execute: (unit) => unit.id === 'root'
      ? { outcome: 'split', children: [{ id: 'left', scope: 'left' }] }
      : { outcome: 'blocked', reason: 'the fixture cannot descend further' },
  };
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-blocked');
  try {
    await createRun(owner, { runId: 'blocked-child', product: 'shop-blocked', at: 1 });
    expect((await planRun(orchestrator, { runId: 'blocked-child' })).outcome).toBe('planned');
    // The parent splits and its child blocks: the block is the step the reason is recorded with.
    expect((await schedulerPass(orchestrator, { runId: 'blocked-child' })).admitted).toBe(1);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('split');
    expect((await schedulerPass(orchestrator, { runId: 'blocked-child' })).admitted).toBe(1);
    expect((await workOnce(orchestrator, { worker: 'worker-2' })).result).toBe('blocked');
    expect((await readUnit(owner, 'modules/left'))?.state).toBe('blocked');
    // The blocked unit's own record carries the reason its block step recorded, without reading the journal.
    const blockedDetail = await readFillRunDetail(owner, 'blocked-child', { now: 20 });
    const child = blockedDetail?.units.find((unit) => unit.unitId === 'modules/left');
    expect(child).toMatchObject({ status: 'blocked' });
    expect(child !== undefined && 'blockedBecause' in child ? child.blockedBecause : undefined).toContain('the fixture cannot descend further');
    // The join settles the parent on the blocked child rather than leaving it waiting for it: one sweep, and the
    // run's remaining work is its own failure to settle, never a parent that waits on a child nothing will move.
    const swept = await sweepUnits(orchestrator, { runId: 'blocked-child' });
    expect(swept.swept.map((unit) => `${unit.unitId}:${unit.outcome}`)).toEqual(['modules/root:join-failed']);
    expect((await readUnit(owner, 'modules/root'))?.state).toBe('failed');
    const events = await readProgress(owner, 'blocked-child');
    const parent = events.filter((event) => event.kind === 'unit-failed' && event.unitId === 'modules/root');
    expect(parent).toHaveLength(1);
    expect(parent[0]?.summary).toContain('a child it waits for is blocked');
    // The child that is blocked is named with the generation that stands blocked.
    expect(parent[0]?.summary).toContain('modules/left (generation 1)');
    // Nothing is runnable, in flight or waiting any more, so the run ends instead of being driven pass after pass.
    const settled = await schedulerPass(orchestrator, { runId: 'blocked-child' });
    expect(['failed', 'completed_partial']).toContain(settled.run.state);
    expect(await readRun(owner, 'blocked-child')).not.toBeNull();
  } finally { await queue.stop(); }
});

test('the finished run still says why its unit was blocked', async () => {
  const stage: FillStage = {
    id: 'cause', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 2 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }], coverage: 'planned' }),
    execute: (unit) => unit.id === 'root'
      ? { outcome: 'split', children: [{ id: 'left', scope: 'left' }] }
      : { outcome: 'blocked', reason: 'the split would nest four deep' },
  };
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-cause');
  try {
    await createRun(owner, { runId: 'blocked-cause', product: 'shop-cause', at: 1 });
    await planRun(orchestrator, { runId: 'blocked-cause' });
    await schedulerPass(orchestrator, { runId: 'blocked-cause' });
    await workOnce(orchestrator, { worker: 'worker-1' });
    await schedulerPass(orchestrator, { runId: 'blocked-cause' });
    await workOnce(orchestrator, { worker: 'worker-2' });
    await sweepUnits(orchestrator, { runId: 'blocked-cause' });
    await schedulerPass(orchestrator, { runId: 'blocked-cause' });
    // The settlement ends the run and skips the blocked generation: a reader of the finished run still learns why
    // the unit was left out, and not only that the run ended partially (ALX-2118).
    const detail = await readFillRunDetail(owner, 'blocked-cause', { now: 30 });
    const child = detail?.units.find((unit) => unit.unitId === 'cause/left');
    expect(child?.status).toBe('skipped');
    expect(child !== undefined && 'blockedBecause' in child ? child.blockedBecause : undefined).toContain('the split would nest four deep');
  } finally { await queue.stop(); }
});

// ---------------------------------------------------------------------------------------------
// A dependant of a blocked unit is blocked with it: the cascade advances without a queue claim,
// and the run settles instead of holding a unit nothing can move (ALX-2118).
// ---------------------------------------------------------------------------------------------

test('a dependant of a blocked unit is blocked with it, and the run settles without a claim', async () => {
  const stage: FillStage = {
    id: 'cascade', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 4 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }, { id: 'middle', scope: 'middle' }, { id: 'leaf', scope: 'leaf' }], coverage: 'planned' }),
    unitScheduling: (id) => ({ after: id === 'middle' ? ['root'] : id === 'leaf' ? ['middle'] : [], group: 'cascade', concurrency: 4 }),
    execute: (unit) => unit.id === 'root'
      ? { outcome: 'blocked', reason: 'the fixture root is blocked' }
      : { outcome: 'draft' },
  };
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-cascade');
  try {
    await createRun(owner, { runId: 'blocked-cascade', product: 'shop-cascade', at: 1 });
    await planRun(orchestrator, { runId: 'blocked-cascade' });
    await schedulerPass(orchestrator, { runId: 'blocked-cascade' });
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('blocked');
    expect((await readUnit(owner, 'cascade/root'))?.state).toBe('blocked');
    // The pass that admits the dependants blocks them in one go: the middle one on the root, the leaf on the
    // middle one. The pass's own view of the run moves with the block, so the second dependant is not left waiting
    // for a producer that is blocked and will never publish.
    const admission = await schedulerPass(orchestrator, { runId: 'blocked-cascade' });
    const events = await readProgress(owner, 'blocked-cascade');
    expect(events.filter((event) => event.kind === 'unit-blocked' && event.unitId === 'cascade/middle')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'unit-blocked' && event.unitId === 'cascade/leaf')).toHaveLength(1);
    expect(admission.moved).toBe(true);
    // Nothing is runnable, in flight or waiting: the run settles without a claim.
    expect(['failed', 'completed_partial']).toContain(admission.run.state);
  } finally { await queue.stop(); }
});

// ---------------------------------------------------------------------------------------------
// The settlement of a run reads its units once, not once per unit (ALX-2118).
// ---------------------------------------------------------------------------------------------

test('the settlement of a run reads its unit set once, not once per unit', async () => {
  const stage: FillStage = {
    id: 'settle', version: 1, consumes: { required: [], optional: [] },
    produces: [{ kind: 'module-facts', schemaVersion: 1, scope: 'cluster' }],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 4 },
    plan: () => ({ units: [{ id: 'root', scope: 'root' }, ...Array.from({ length: 15 }, (_value, index) => ({ id: `dependent-${String(index)}`, scope: `dependent-${String(index)}` }))], coverage: 'planned' }),
    unitScheduling: (id) => ({ after: id.startsWith('dependent') ? ['root'] : [], group: 'settle', concurrency: 4 }),
    execute: (unit) => unit.id === 'root'
      ? { outcome: 'blocked', reason: 'the fixture root is blocked' }
      : { outcome: 'draft' },
  };
  // The store counts the transactions the settlement opens: a run of sixteen units must not cost one read of its
  // whole unit set per unit, or the settlement of a run of thousands costs the square of its size (ALX-2118).
  let transactions = 0;
  const counted = new Proxy(owner, {
    get: (target, property) => {
      if (property === 'transaction') return async (...args: never[]) => {
        transactions += 1;
        return await (target.transaction as unknown as (...rest: never[]) => Promise<unknown>)(...args);
      };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as typeof owner;
  const { orchestrator, queue } = await orchestratorFor(stage, 'shop-settle', {}, counted);
  try {
    await createRun(owner, { runId: 'bounded-settlement', product: 'shop-settle', at: 1 });
    await planRun(orchestrator, { runId: 'bounded-settlement' });
    await schedulerPass(orchestrator, { runId: 'bounded-settlement' });
    await workOnce(orchestrator, { worker: 'worker-1' });
    // The dependants are blocked on the root, and the run settles with sixteen blocked units to skip.
    await schedulerPass(orchestrator, { runId: 'bounded-settlement' });
    transactions = 0;
    const settled = await schedulerPass(orchestrator, { runId: 'bounded-settlement' });
    expect(settled.run.state).not.toBe('running');
    const detail = await readFillRunDetail(owner, 'bounded-settlement', { now: 40 });
    expect(detail?.units.filter((unit) => unit.status === 'skipped').length).toBe(16);
    // The settlement reads the run's units once and skips them in one batch: its transactions do not grow with the
    // number of units the run holds.
    expect(transactions).toBeLessThanOrEqual(12);
  } finally { await queue.stop(); }
});
