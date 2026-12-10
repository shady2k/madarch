/**
 * «Завершить с тем, что собрано» (owner's decision, 2026-11-30): a paused run ends as partially completed — the same run,
 * no new prompt, no absence sweep, and every published fact kept. A duplicate press is answered by the record, and a run
 * that ended another way takes no such end.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { advanceRun, createRun, readRun, readRunUnits } from '../src/graph/fill-state.js';
import { readFillEnd, readProgress, readRunPauseSetting, recordRunPauseSetting, writeFillEnd } from '../src/graph/fill-orchestration.js';
import { finishRunPartial, type RunControlContext } from '../src/fill/orchestrator.js';
import { createUnit } from './fill-unit-fixture.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** The store-only control a page's own press takes: no orchestrator drives the run, its rows are the whole record. */
function controlContext(): RunControlContext {
  return { database: owner, product: 'shop', clock: () => 5_000, authority: new Map(), sink: undefined, operations: { setRunState: async () => undefined } };
}

/**
 * One paused run holding what a pause leaves: a generation it never finished, and the bound and reason the soft budget
 * wrote on its own record.
 */
async function pausedRunWithWork(runId: string, scope = 'unfinished'): Promise<void> {
  await createRun(owner, { runId, product: 'shop', at: 1000, selection: { selected: ['doc.term'], order: ['doc.term'], groups: [{ kind: 'doc.term', group: null, plugin: 'fixture', stageUnitId: 'fixture-stage' }] } });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 1002, stages: 1 } });
  await createUnit(owner, { unitId: `${runId}-unfinished`, product: 'shop', runId, stageId: 'fixture-stage', scopeKey: scope, inputsDigest: 'fixture', retries: 0, at: 1003 });
  await advanceRun(owner, { runId, event: { type: 'pause', at: 2000 } });
  await advanceRun(owner, { runId, event: { type: 'drain', at: 2001, evidence: { runnable: 1, inFlight: 0, waiting: 0, coverageMet: false } } });
  await recordRunPauseSetting(owner, { runId, afterTokens: 1_000, reason: 'src/fill/run-budget-pause.ts: the run paused by its budget' });
}

test('a paused run ends with what it published: the same run, its facts kept, its unfinished scope skipped', async () => {
  await pausedRunWithWork('partial-run');
  const before = await readFillRunDetail(owner, 'partial-run', { now: 10_000 });
  const eventsBefore = (await readProgress(owner, 'partial-run')).length;
  const outcome = await finishRunPartial(controlContext(), { runId: 'partial-run' });
  expect(outcome.outcome).toBe('completed-partial');
  expect((await readRun(owner, 'partial-run'))?.state).toBe('completed_partial');
  const units = await readRunUnits(owner, 'partial-run');
  // The generation it never finished is a record of what the run left, not work: no retry was spent on it.
  expect(units.find((unit) => unit.unitId === 'partial-run-unfinished')?.state).toBe('skipped');
  expect(units.every((unit) => unit.context.attempt === 0)).toBe(true);
  // Nothing it had published is withdrawn: the run's own records and published units are the same after the end.
  const after = await readFillRunDetail(owner, 'partial-run', { now: 12_000 });
  if (before === null || after === null || !('recordCount' in before) || !('recordCount' in after)) throw new Error('missing run summary');
  expect(after.recordCount).toBe(before.recordCount);
  expect(after?.publishedUnits).toBe(before?.publishedUnits);
  const events = (await readProgress(owner, 'partial-run')).slice(eventsBefore);
  expect(events.some((event) => event.kind === 'run-completed-partial')).toBe(true);
  expect(events.some((event) => event.kind === 'unit-failed' || event.kind === 'unit-retried' || event.kind === 'run-failed')).toBe(false);
  // The pause's own record stays readable after the end: the reason, the bound and the published scope.
  const setting = await readRunPauseSetting(owner, 'partial-run');
  expect(setting.reason).toContain('paused by its budget');
  const detail = await readFillRunDetail(owner, 'partial-run', { now: 12_000, detail: true });
  expect(detail).toMatchObject({
    phase: 'partial', final: true,
    error: expect.stringContaining('partial-run-unfinished: the run ended with what it had published'),
  });
  expect((detail as { pauseAfterTokens?: number }).pauseAfterTokens).toBe(1_000);
});

test('a duplicate press is answered by the record and writes no second end', async () => {
  await pausedRunWithWork('partial-twice');
  expect((await finishRunPartial(controlContext(), { runId: 'partial-twice' })).outcome).toBe('completed-partial');
  const before = (await readProgress(owner, 'partial-twice')).length;
  expect((await finishRunPartial(controlContext(), { runId: 'partial-twice' })).outcome).toBe('completed-partial');
  expect((await readProgress(owner, 'partial-twice')).length).toBe(before);
  expect((await readRun(owner, 'partial-twice'))?.state).toBe('completed_partial');
});

test('a run that ended stopped or running takes no partial end, and nothing of it is mutated', async () => {
  await createRun(owner, { runId: 'partial-stopped', product: 'shop', at: 1000 });
  await advanceRun(owner, { runId: 'partial-stopped', event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'partial-stopped', event: { type: 'start', at: 1002, stages: 1 } });
  await advanceRun(owner, { runId: 'partial-stopped', event: { type: 'cancel', at: 2000, cause: 'a person stopped it' } });
  await advanceRun(owner, { runId: 'partial-stopped', event: { type: 'drained', at: 2001, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } } });
  const refused = await finishRunPartial(controlContext(), { runId: 'partial-stopped' });
  expect(refused.outcome).toBe('unchanged');
  expect(refused.refusal?.code).toBe('fill-orchestrator/control-refused');
  expect((await readRun(owner, 'partial-stopped'))?.state).toBe('cancelled');
});

test('a press that arrives after the run already ended finishes what the first press may have been cut before', async () => {
  // A scope of its own: a unit is unique per product, stage and scope, and this case needs its own generation.
  await pausedRunWithWork('partial-cut', 'cut-unfinished');
  // The first press moved the run and was cut before it skipped its unfinished generation.
  await advanceRun(owner, { runId: 'partial-cut', event: { type: 'complete-partial', at: 3_000, evidence: { runnable: 1, inFlight: 0, waiting: 0, coverageMet: false } } });
  expect((await readRun(owner, 'partial-cut'))?.state).toBe('completed_partial');
  expect((await readRunUnits(owner, 'partial-cut')).find((unit) => unit.unitId === 'partial-cut-unfinished')?.state).toBe('planned');
  // The same command again finishes the work the first attempt left, and nothing it published moves.
  const again = await finishRunPartial(controlContext(), { runId: 'partial-cut' });
  expect(again.outcome).toBe('completed-partial');
  expect(again.skipped).toContain('partial-cut-unfinished');
  expect((await readRunUnits(owner, 'partial-cut')).find((unit) => unit.unitId === 'partial-cut-unfinished')?.state).toBe('skipped');
});

test('a late failure never replaces the end a partial press wrote (review ALX-2214)', async () => {
  await pausedRunWithWork('partial-end');
  expect((await finishRunPartial(controlContext(), { runId: 'partial-end' })).outcome).toBe('completed-partial');
  await writeFillEnd(owner, { runId: 'partial-end', state: 'completed_partial', message: 'the run ended with what it had published' });
  // The executor that finishes afterwards records its own failure: the person's answer stands.
  await writeFillEnd(owner, { runId: 'partial-end', state: 'failed', message: 'the unit that was still running failed' });
  const end = await readFillEnd(owner, 'partial-end');
  expect(end?.state).toBe('completed_partial');
  expect(end?.message).toBe('the run ended with what it had published');
});
