/**
 * The stage barrier (decision 0027): the finalizing unit's plan scope, its dependencies on the roots a plan
 * actually selected, the generations it inherited, and the generations that block it. Every expectation is
 * taken from the contract the stage declares, never from a production plan: PR A wires the seam and does not
 * activate the barrier, so these cases stand a stage of their own over the real orchestrator, store and queue.
 */
import { expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createTestDatabaseOwner } from './test-database.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema, readProgress } from '../src/graph/fill-orchestration.js';
import { readRun, readUnit, readUnitGeneration } from '../src/graph/fill-state.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage, type StageUnitScope } from '../src/fill/stage.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, admitUnits, createOrchestrator, driveRun, planRun, startRun, stopHeartbeat, workOnce, type FillOrchestrator } from '../src/fill/orchestrator.js';
import { FINALIZE_RETIREMENTS_UNIT, createPluginTurnStage, finalizeRetirementsScheduling, finalizeRetirementsScope, pluginTurnAuthority, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';

const BARRIER = `seams/${FINALIZE_RETIREMENTS_UNIT}`;

test('the finalizing scope is canonical: sorted, unique, the missing units included, itself and split children never', () => {
  expect(finalizeRetirementsScope(['seams/b', 'seams/a', 'missing:Summary', 'seams/a', FINALIZE_RETIREMENTS_UNIT, 'seams/b#abc']))
    .toBe('{"roots":["missing:Summary","seams/a","seams/b"]}');
  const scope = finalizeRetirementsScope(['seams/b', 'seams/a']);
  expect(finalizeRetirementsScheduling(scope)).toEqual({ after: ['seams/a', 'seams/b'], group: FINALIZE_RETIREMENTS_UNIT, concurrency: 1, reuseAcrossRuns: false });
  // A scope that names no root, is not JSON, or is not the canonical form refuses rather than waiting for nothing.
  expect(() => finalizeRetirementsScheduling(undefined)).toThrow(/stands planned with no plan scope/u);
  expect(() => finalizeRetirementsScheduling('{}')).toThrow(/names no root ids/u);
  expect(() => finalizeRetirementsScheduling(JSON.stringify({ roots: ['seams/b', 'seams/a'] }))).toThrow(/is not canonical/u);
  expect(() => finalizeRetirementsScheduling(JSON.stringify({ roots: [FINALIZE_RETIREMENTS_UNIT] }))).toThrow(/names no root ids/u);
});

test('the plugin turn stage answers the service root and no producer authority', () => {
  const declaration = { version: '1.0.0', entry: 'index.ts', runtime: { name: 'bun', version: Bun.version }, name: 'index', produces: [{ kind: 'File', fields: '*' }] };
  const manifest = {
    file: '/product/kinds.yaml',
    kinds: new Map([['File', { name: 'File', fields: [{ name: 'title', type: 'text' }], derivesFrom: [], file: '/product/kinds.yaml', line: 4 }]]),
    plugins: new Map([['index', {
      id: 'index',
      declaration: parsePluginManifest(JSON.stringify(declaration, null, 2), '/product/index/plugin.json'),
      declarationFile: '/product/index/plugin.json',
      declarationText: JSON.stringify(declaration, null, 2),
    }]]),
  } as unknown as KindsManifest;
  const wiring = { manifest, productFolder: '/product', locks: new Map([['index', { id: 'index', version: '1.0.0', closure: 'a'.repeat(64), path: 'plugins/index', line: 1 }]]) } as unknown as PluginTurnWiring;
  const stage = createPluginTurnStage(wiring);
  const scope = finalizeRetirementsScope(['index:File']);
  expect(stage.unitScheduling!(FINALIZE_RETIREMENTS_UNIT, scope)).toEqual({ after: ['index:File'], group: FINALIZE_RETIREMENTS_UNIT, concurrency: 1, reuseAcrossRuns: false });
  // An ordinary unit keeps its behaviour: the scope plays no part in its answer.
  expect(stage.unitScheduling!('index:File', scope)).toEqual({ after: [], group: 'index', concurrency: 1 });
  // The service root produces nothing, so it holds no producer's authority — the barrier writes only what a receipt's own producer was granted.
  expect(pluginTurnAuthority(wiring, FINALIZE_RETIREMENTS_UNIT)).toBeUndefined();
});

/** A stage of the seam alone: roots it plans, and the finalizing barrier that waits for them. */
function seamsStage(options: { readonly roots: readonly string[]; readonly fail?: readonly string[] }): FillStage {
  const units = (): StageUnitScope[] => [
    ...options.roots.map((root) => ({ id: root, scope: root })),
    { id: FINALIZE_RETIREMENTS_UNIT, scope: finalizeRetirementsScope(options.roots) },
  ];
  return {
    id: 'seams', version: 1, consumes: { required: [], optional: [] }, produces: [],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 8 },
    plan: () => ({ units: units(), coverage: 'planned' }),
    unitScheduling(id, scope) {
      if (id === FINALIZE_RETIREMENTS_UNIT) return finalizeRetirementsScheduling(scope);
      return { after: [], group: id, concurrency: 1 };
    },
    execute: (unit, context) => {
      if (options.fail?.includes(unit.id) === true) throw new Error(`the ${unit.id} root failed`);
      context.completeOutcome?.({ plugin: 'seam', kind: 'seam-output', outcome: 'completed', produced: 1 });
      return { outcome: 'draft' };
    },
  };
}

interface World {
  readonly orchestrator: FillOrchestrator;
  readonly close: () => Promise<void>;
}

/** The real store, queue and orchestrator, over one stage of the seam. */
async function world(stage: FillStage): Promise<World> {
  const owner = await createTestDatabaseOwner();
  await createOrchestratorSchema(owner);
  const queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  const orchestrator = createOrchestrator({
    database: owner, registry: new StageRegistry().register(stage), queue, queueName: 'fill-units', product: 'barrier-product',
    configuration: () => undefined,
    snapshot: () => ({ repository: 'example.invalid/product', defaultBranch: 'main', commit: 'abc', registryHash: 'registry' }),
    graph: () => ({ query: async () => [] }), inputs: () => ({ input: 'same' }),
    operations: fixtureOperations(owner),
    limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0 },
  });
  return { orchestrator, close: async () => { stopHeartbeat(orchestrator); await queue.stop(); await owner.close(); } };
}

test('the barrier waits for every root its plan selected, and runs once they published', async () => {
  const opened = await world(seamsStage({ roots: ['a', 'b'] }));
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    const first = await admitUnits(orchestrator, { runId: 'run-1' });
    expect(first.admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    expect(first.admittedNow).toBe(2);
    expect(first.waitingForSlot).toEqual([BARRIER]);
    // One root published: the barrier still waits, and it is admitted only after the second.
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted).toEqual([]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    const ready = await admitUnits(orchestrator, { runId: 'run-1' });
    expect(ready.admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
  } finally {
    await opened.close();
  }
}, 30_000);

test('a root that ended un-successfully blocks the barrier, and the block names it', async () => {
  const opened = await world(seamsStage({ roots: ['a', 'b'], fail: ['b'] }));
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    // The first attempt publishes `a`; the second fails `b` with no retry left.
    const results = [(await workOnce(orchestrator, { worker: 'worker-1' })).result, (await workOnce(orchestrator, { worker: 'worker-1' })).result].sort();
    expect(results).toEqual(['failed', 'published']);
    expect((await readUnit(orchestrator.database, 'seams/b'))?.state).toBe('failed');
    const blocked = await admitUnits(orchestrator, { runId: 'run-1' });
    expect(blocked.admitted).toEqual([]);
    expect((await readUnit(orchestrator.database, BARRIER))?.state).toBe('blocked');
    const blockedEvent = (await readProgress(orchestrator.database, 'run-1')).find((event) => event.kind === 'unit-blocked');
    expect(blockedEvent?.summary).toBe('required root seams/b generation 1 ended failed');
  } finally {
    await opened.close();
  }
}, 30_000);

test('the barrier is planned again in the next run while its roots are inherited', async () => {
  const opened = await world(seamsStage({ roots: ['a', 'b'] }));
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    await driveRun(orchestrator, { runId: 'run-1' });
    expect((await readRun(orchestrator.database, 'run-1'))?.state).toBe('succeeded');
    expect((await readUnit(orchestrator.database, BARRIER))?.state).toBe('published');
    expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
    const planned = await planRun(orchestrator, { runId: 'run-2' });
    expect(planned.outcome).toBe('planned');
    if (planned.outcome !== 'planned') return;
    // The roots stand unchanged, so the run inherits them; the barrier's work belongs to the run that recorded it.
    expect(planned.reused).toEqual(['seams/a', 'seams/b']);
    const plannedBarrier = planned.units.find((unit) => unit.unitId === BARRIER);
    expect(plannedBarrier?.generation).toBe(2);
    const current = await readUnit(orchestrator.database, BARRIER);
    expect(current?.runId).toBe('run-2');
    expect(current?.generation).toBe(2);
    const replaced = await readUnitGeneration(orchestrator.database, BARRIER, 1);
    expect(replaced?.state).toBe('stale');
    expect(replaced?.context.replacedBy).toBe(2);
  } finally {
    await opened.close();
  }
}, 30_000);
