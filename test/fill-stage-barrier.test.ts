/**
 * The stage barrier (decision 0027): the finalizing unit's plan scope, its dependencies on the roots a plan
 * actually selected, the generations it inherited, and the generations that block it. Every expectation is
 * taken from the contract the stage declares, never from a production plan: PR A wires the seam and does not
 * activate the barrier, so these cases stand a stage of their own over the real orchestrator, store and queue
 * (`fill-barrier-fixture.ts`).
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfirmedRoots, readProgress } from '../src/graph/fill-orchestration.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { readRun, readUnit } from '../src/graph/fill-state.js';
import { readUnitGeneration } from './fill-operation-fixture.js';
import { admitUnits, driveRun, planRun, startRun, workOnce } from '../src/fill/orchestrator.js';
import { FINALIZE_RETIREMENTS_UNIT, createPluginTurnStage, finalizeRetirementsScheduling, finalizeRetirementsScope, pluginTurnAuthority, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { BARRIER, barrierWorld, seamsStage } from './fill-barrier-fixture.js';

test('the finalizing scope is canonical: sorted, unique, the missing units included, itself and split children never', () => {
  expect(finalizeRetirementsScope(['seams/b', 'seams/a', 'missing:Summary', 'seams/a', FINALIZE_RETIREMENTS_UNIT, 'seams/b#abc']))
    .toBe('{"roots":["missing:Summary","seams/a","seams/b"]}');
  const scope = finalizeRetirementsScope(['seams/b', 'seams/a']);
  expect(finalizeRetirementsScheduling(scope)).toEqual({ after: ['seams/a', 'seams/b'], group: FINALIZE_RETIREMENTS_UNIT, concurrency: 1, reuseAcrossRuns: false });
  // A scope that names no root, is not JSON, or is not the canonical form refuses rather than waiting for nothing.
  expect(() => finalizeRetirementsScheduling(undefined)).toThrow(/stands planned with no plan scope/u);
  expect(() => finalizeRetirementsScheduling('{}')).toThrow(/names no root ids/u);
  // An empty list is a plan fault, not a barrier: nothing was selected, so there is no finalizing work to wait for.
  expect(() => finalizeRetirementsScheduling('{"roots":[]}')).toThrow(/names no root ids/u);
  expect(() => finalizeRetirementsScheduling(finalizeRetirementsScope([]))).toThrow(/names no root ids/u);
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

test('the barrier waits for every root its plan selected, and runs once they published', async () => {
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'] }));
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
    // The generations it confirmed are recorded with its own row, so the sweep can tell when they move on.
    expect(await readConfirmedRoots(orchestrator.database, BARRIER, 1)).toEqual([{ unitId: 'seams/a', generation: 1 }, { unitId: 'seams/b', generation: 1 }]);
  } finally {
    await opened.close();
  }
}, 30_000);

test('a root that ended un-successfully blocks the barrier, and the block names it', async () => {
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'], fail: ['b'] }));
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

test('a partial root that owes no deferred group does not block the barrier, and its run reaches its end', async () => {
  // The owner's rule of 2026-11-15 (`test/db-schema-path.test.ts`): a turn that publishes what it could read and leaves
  // places unread is `completed` with problems, and the kinds after it must still publish and the run still succeed. A
  // partial answer confirms no deferred group (the host confirms a set only for a clean `complete`), so it leaves the
  // barrier nothing to finish: the barrier runs, and only a root that FAILED — or one that left confirmed work nothing
  // may replay — stops finalization.
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'], partial: ['b'] }));
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    // The second root publishes facts and says, in its completion, that it left places unread: `completed`, and not clean.
    const results = [(await workOnce(orchestrator, { worker: 'worker-1' })).result, (await workOnce(orchestrator, { worker: 'worker-1' })).result].sort();
    expect(results).toEqual(['published', 'published']);
    expect((await readUnit(orchestrator.database, 'seams/b'))?.state).toBe('published');
    // The barrier is admitted over the partial root: it owes nothing, so finalization goes on.
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await readUnit(orchestrator.database, BARRIER))?.state).toBe('published');
    expect((await readProgress(orchestrator.database, 'run-1')).filter((event) => event.kind === 'unit-blocked')).toEqual([]);
    await driveRun(orchestrator, { runId: 'run-1' });
    expect((await readRun(orchestrator.database, 'run-1'))?.state).toBe('succeeded');
    // A later run inherits both roots: the inherited alias renames the run, never the answer, and the partial completion
    // behind it owes the new run's barrier nothing either.
    expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
    const planned = await planRun(orchestrator, { runId: 'run-2' });
    expect(planned.outcome).toBe('planned');
    if (planned.outcome !== 'planned') return;
    expect(planned.reused).toEqual(['seams/a', 'seams/b']);
    expect(planned.units.find((unit) => unit.unitId === BARRIER)?.generation).toBe(2);
    expect((await admitUnits(orchestrator, { runId: 'run-2' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('the barrier is planned again in the next run while its roots are inherited', async () => {
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'] }));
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

test('a stage that uses no deferred finalization keeps its published generation across runs', async () => {
  // ALX-2113: the settlement question belongs to stages whose plan holds a finalizing barrier (`finalizesDeferred`). A
  // stage that uses no deferred finalization leaves no deferred group behind, so nothing of its publications ever awaits
  // a barrier — and asking anyway would label every one of them unfinalized and replan work that did not move.
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'], barrier: false }));
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    const first = await planRun(orchestrator, { runId: 'run-1' });
    if (first.outcome !== 'planned') throw new Error(`run-1 did not plan: ${JSON.stringify(first)}`);
    expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');
    // The same run again over unchanged named inputs: every root is inherited, and this stage plans nothing at all.
    expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
    const second = await planRun(orchestrator, { runId: 'run-2' });
    if (second.outcome !== 'planned') throw new Error(`run-2 did not plan: ${JSON.stringify(second)}`);
    expect(second.reused).toEqual(['seams/a', 'seams/b']);
    expect(second.units).toEqual([]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('barrier admission with many partial roots settles every root in ONE read', async () => {
  // ALX-2113's cost, named by the store itself: readiness asks what each root the barrier waits for still owes, and with
  // U partial roots beside R clean ones a read per (partial, root) pair cost U×R of them under the write lock. The
  // settlement is one batched read, so the trace holds exactly one.
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b', 'c', 'd', 'e', 'f'], partial: ['a', 'b', 'c'] }));
  const { orchestrator } = opened;
  const store = mkdtempSync(join(tmpdir(), 'fill-barrier-admission-'));
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    // The run admits within its slots: every pass is worked to its end, and the six roots publish in a handful of them.
    // The pass that admits the barrier is the traced one, so the read the readiness makes is the only read measured.
    const roots = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (;;) {
      const pass = await admitUnits(orchestrator, { runId: 'run-1' });
      for (const unit of pass.admitted) {
        expect(unit.unitId).not.toBe(BARRIER);
        expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
      }
      const published = await Promise.all(roots.map(async (root) => (await readUnit(orchestrator.database, `seams/${root}`))?.state));
      if (published.every((state) => state === 'published')) break;
    }
    const trace = openTrace({ store, runId: 'barrier-admission' });
    let traced: readonly string[] = [];
    try {
      traced = await runInTrace(trace, async () => (await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId));
    } finally {
      closeTrace(trace);
    }
    expect(traced).toEqual([BARRIER]);
    const settlements = readTraceSpans(trace.file).filter((span) => span.name === 'graph.deferred.settlements');
    // Three partial roots beside three clean ones: one settlement read answers all six, where the per-root walk made twelve.
    expect(settlements).toHaveLength(1);
    expect(settlements[0]!.attributes['madarch.deferred.targets']).toBe(6);
  } finally {
    rmSync(store, { recursive: true, force: true });
    await opened.close();
  }
}, 60_000);
