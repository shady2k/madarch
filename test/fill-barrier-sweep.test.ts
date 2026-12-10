/**
 * The stage barrier and the quiet sweep (decision 0027): a barrier that finalized the roots of generation 1
 * stands published, and a root's named inputs then move. The root is replaced with generation 2, and the
 * barrier must run again — otherwise the work generation 2 defers has no finalizer at all.
 */
import { expect, test } from 'bun:test';
import { deferredSettlementKey, readConfirmedRoots, readDeferredSettlements, readProgress } from '../src/graph/fill-orchestration.js';
import { readRun, readUnit } from '../src/graph/fill-state.js';
import { readUnitGeneration } from './fill-operation-fixture.js';
import { admitUnits, driveRun, invalidateStaleUnits, planRun, startRun, workOnce } from '../src/fill/orchestrator.js';
import { BARRIER, barrierWorld, seamsStage } from './fill-barrier-fixture.js';
import { FINALIZE_RETIREMENTS_UNIT } from '../src/fill/plugin-turns.js';

test('a published barrier runs again when a root it confirmed moved on to another generation', async () => {
  const inputs = { value: 'same' };
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'] }), inputs);
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    // The run is driven step by step, so it is still running when the sweep moves a root under the published barrier.
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await readRun(orchestrator.database, 'run-1'))?.state).toBe('running');
    expect((await readUnit(orchestrator.database, BARRIER))?.generation).toBe(1);
    expect((await readUnit(orchestrator.database, BARRIER))?.state).toBe('published');
    // A root's named inputs move: the quiet sweep replaces it with generation 2, and the barrier that finalized
    // generation 1 never saw what generation 2 will defer, so it must run again.
    inputs.value = 'moved';
    const swept = await invalidateStaleUnits(orchestrator, { runId: 'run-1' });
    expect(swept.invalidated.map((unit) => `${unit.unitId}/${unit.generation}`).sort()).toEqual(['seams/a/1', 'seams/b/1', BARRIER + '/1'].sort());
    expect((await readUnitGeneration(orchestrator.database, BARRIER, 1))?.state).toBe('stale');
    expect((await readUnit(orchestrator.database, BARRIER))?.generation).toBe(2);
    // The barrier waits for the new root generations, and runs once they settle.
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted).toEqual([]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await readUnit(orchestrator.database, BARRIER))?.generation).toBe(2);
    expect((await readUnit(orchestrator.database, BARRIER))?.state).toBe('published');
    expect(await readConfirmedRoots(orchestrator.database, BARRIER, 2)).toEqual([{ unitId: 'seams/a', generation: 2 }, { unitId: 'seams/b', generation: 2 }]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a clean barrier generation the sweep replaced never settles the root a newer generation failed over', async () => {
  // Decision 0027's settlement question, exactly as ALX-2113 states it: barrier generation 1 completes cleanly, the quiet
  // sweep replaces a root AND the barrier, and generation 2 fails. A settlement answer that asks only "did some barrier of
  // this run complete cleanly" keeps answering yes for the swept generation and lets the next run inherit a root whose
  // finalization never happened. The answer names the generation in force and the roots THAT generation confirmed.
  const inputs = { value: 'same' };
  const barrierFails = { value: false };
  const opened = await barrierWorld(seamsStage({ roots: ['a', 'b'], barrierFails }), inputs);
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    // Generation 1 is settled work: its own barrier named both roots and completed cleanly.
    const settledGeneration1 = await readDeferredSettlements(orchestrator.database, [{ unitId: 'seams/a', generation: 1 }]);
    expect(settledGeneration1.get(deferredSettlementKey('seams/a', 1))).toEqual({ open: [], finalized: true });
    // A root's named inputs move: the sweep replaces it and the barrier, and generation 2 fails.
    inputs.value = 'moved';
    expect((await invalidateStaleUnits(orchestrator, { runId: 'run-1' })).invalidated.map((unit) => `${unit.unitId}/${unit.generation}`).sort()).toEqual(['seams/a/1', 'seams/b/1', BARRIER + '/1']);
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual(['seams/a', 'seams/b']);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted).toEqual([]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('published');
    barrierFails.value = true;
    expect((await admitUnits(orchestrator, { runId: 'run-1' })).admitted.map((unit) => unit.unitId)).toEqual([BARRIER]);
    expect((await workOnce(orchestrator, { worker: 'worker-1' })).result).toBe('failed');
    // The root generation the failed barrier was for is NOT settled, whatever generation 1 answered.
    const settledGeneration2 = await readDeferredSettlements(orchestrator.database, [{ unitId: 'seams/a', generation: 2 }]);
    expect(settledGeneration2.get(deferredSettlementKey('seams/a', 2))).toEqual({ open: [], finalized: false });
    // Generation 1's own completion is still a clean answer this run holds — which is exactly what a settlement that asks
    // "did some barrier of this run finalize" would read — while the generation in force is the failed one.
    expect(await readConfirmedRoots(orchestrator.database, BARRIER, 1)).toEqual([{ unitId: 'seams/a', generation: 1 }, { unitId: 'seams/b', generation: 1 }]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a root published by a run whose barrier never ran is inherited where it confirmed nothing', async () => {
  // The shape the owner's stand had (madarch-aljjs): a run ended partially because one root failed, so its finalizing
  // barrier was skipped. The root that published confirmed no deferred group and owes no barrier, so a later run on the
  // same inputs inherits it — a publication that left no promise is not redone because the recording run's own barrier
  // never ran (decision 0027, ALX-2108).
  const inputs = { value: 'same' };
  // The stage declares the finalizing barrier its plan names, so a run's planning asks what the publication settled —
  // which is the read this case is about (madarch-aljjs).
  const stage = { ...seamsStage({ roots: ['a', 'b'], fail: ['b'] }), finalizesDeferred: FINALIZE_RETIREMENTS_UNIT };
  const opened = await barrierWorld(stage, inputs);
  const { orchestrator } = opened;
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    expect((await driveRun(orchestrator, { runId: 'run-1' })).settled).toBe(true);
    expect((await readUnit(orchestrator.database, 'seams/a'))?.state).toBe('published');
    expect((await readProgress(orchestrator.database, 'run-1')).filter((event) => event.kind === 'run-completed-partial')).toHaveLength(1);
    // The barrier never named the root generation: nothing finalized it, and nothing was deferred for it either.
    expect((await readDeferredSettlements(orchestrator.database, [{ unitId: 'seams/a', generation: 1 }])).get(deferredSettlementKey('seams/a', 1)))
      .toEqual({ open: [], finalized: false });

    expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
    const plan = await planRun(orchestrator, { runId: 'run-2' });
    if (plan.outcome !== 'planned') throw new Error(`the second run was not planned: ${JSON.stringify(plan)}`);
    expect(plan.reused).toEqual(['seams/a']);
    expect(plan.units.map((unit) => unit.unitId).sort()).toEqual(['seams/b', BARRIER]);
    expect((await readProgress(orchestrator.database, 'run-2')).filter((event) => event.kind === 'unit-stale')).toEqual([]);
  } finally {
    await opened.close();
  }
}, 60_000);
