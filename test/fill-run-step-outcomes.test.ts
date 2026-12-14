import { expect, test } from 'bun:test';
import { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT } from '../src/graph/agent-journal.js';
import { appendProgress, recordRunBoundsIn, recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { advanceRun, advanceUnitIn, createRun, fillEdge, putFillVertexIn, readRunGraphUidIn, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { SYSTEM_CONTRACT } from '../src/graph/system-contract.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { createUnit } from './fill-unit-fixture.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

const stage = 'plugin-turns';
const kind = 'fixture.item';
const id = 'fixture:fixture.item';
const unitId = `${stage}/${id}`;
const stepPlan = [{ stage, id, kind, plugin: 'fixture', after: [] }];

async function seed(owner: TestDatabaseOwner, runId: string, retries = 0) {
  await createRun(owner, { runId, product: 'fixture', at: 1 });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 2, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 3, stages: 1 } });
  await createUnit(owner, { runId, unitId, product: 'fixture', stageId: stage, scopeKey: kind, at: 4, inputsDigest: 'fixture', retries });
  await writeOrchestration(owner, async tx => {
    await recordUnitPlanIn(tx, { runId, unitId, generation: 1, stageId: stage, stageUnitId: id, scope: kind, stagePosition: 0, planPosition: 0, at: 4 });
    await recordRunBoundsIn(tx, { runId, retries, maxUnits: null, plannedUnits: 1, leftOutUnits: 0 });
    expect((await advanceUnitIn(tx, { unitId, event: { type: 'admit', generation: 1, at: 5 } })).ok).toBe(true);
    expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', generation: 1, fence: 0, at: 6 } })).ok).toBe(true);
  });
}

async function stepOf(owner: TestDatabaseOwner, runId: string) {
  const view = await readFillRunDetail(owner, runId, {
    now: 20, detail: true, stepPlan, contract: SYSTEM_CONTRACT, question: { kind: 'question', text: 'label' },
  });
  if (view === null || !('steps' in view)) throw new Error('The run detail has no step projection');
  return view.steps[0];
}

test.each([{ end_state: 'partial', problems: 0 }, { end_state: 'complete', problems: 1 }])(
  'an inherited completion preserves its evidence limits (%j)', async decorations => {
    const owner = await createTestDatabaseOwner();
    try {
      await seed(owner, 'original');
      await createRun(owner, { runId: 'inheriting', product: 'fixture', at: 10 });
      await writeOrchestration(owner, async tx => {
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'complete', generation: 1, fence: 0, at: 8 } })).ok).toBe(true);
        const unit = (await readUnitGraphUidIn(tx, unitId, 1))!;
        const run = (await readRunGraphUidIn(tx, 'inheriting'))!;
        await putFillVertexIn(tx, 'system.unit', unit, {
          produced_kind: kind, producer: 'fixture', outcome: 'completed', produced: 1, ...decorations,
        }, [fillEdge('system.run-inherited-unit', 'system.run', run, 'system.unit', unit)]);
      });
      expect(await stepOf(owner, 'original')).toMatchObject({ outcome: 'insufficient-evidence' });
      expect(await stepOf(owner, 'inheriting')).toMatchObject({
        state: 'settled', outcome: 'insufficient-evidence',
        reuse: { runId: 'original', generation: 1, outcome: 'insufficient-evidence' },
      });
    } finally { await owner.close(); }
  },
);

test.each(['failed', 'cancelled', 'published', 'recorded-failure'] as const)(
  'an open question respects the step lifecycle (%s)', async state => {
    const owner = await createTestDatabaseOwner();
    try {
      await seed(owner, 'question-run');
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, SYSTEM_CONTRACT);
        const attempt = { kind: AGENT_JOURNAL_ATTEMPT, uid: newUid(), key: {} };
        const question = { kind: 'question', uid: newUid(), key: {} };
        const producer = { producer: 'fixture', producerVersion: '1' };
        await publishGraphDrafts(tx, SYSTEM_CONTRACT, {
          vertices: [
            { ...attempt, ...producer, values: { unit_name: unitId, run_name: 'question-run', unit_generation: 1, job: 'fixture', job_attempt: 1 } },
            { ...question, ...producer, values: { label: 'Which sources are in scope?' } },
          ],
          removals: [],
          edges: [{ kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from: question, to: attempt, ...producer }],
        });
      });
      const running = await stepOf(owner, 'question-run');
      await writeOrchestration(owner, async tx => {
        const context = { generation: 1, fence: 0, at: 10 };
        const event = state === 'failed' ? { ...context, type: 'fail', cause: 'budget-exhausted' } as const
          : state === 'cancelled' ? { ...context, type: 'cancel', cause: 'fixture stop' } as const
            : { ...context, type: 'complete' } as const;
        expect((await advanceUnitIn(tx, { unitId, event })).ok).toBe(true);
        if (event.type === 'complete') await putFillVertexIn(tx, 'system.unit', (await readUnitGraphUidIn(tx, unitId, 1))!, {
          produced_kind: kind, producer: 'fixture', outcome: state === 'recorded-failure' ? 'failed' : 'completed', produced: 0,
        });
      });
      const settled = await stepOf(owner, 'question-run');
      expect([running?.outcome, settled?.outcome]).toEqual([null,
        state === 'failed' || state === 'recorded-failure' ? 'failure' : state === 'cancelled' ? null : 'question']);
    } finally { await owner.close(); }
  },
);

test('a scheduled retry keeps its cause while it waits and after it starts', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const runId = 'retry-run';
    await seed(owner, runId, 1);
    const event = { unitId, runId, stage, generation: 1, at: 10 };
    const cause = 'The fixture input service timed out.';
    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'retry', generation: 1, fence: 0, at: 10, cause: 'transient-failure', retryAt: 11 } })).ok).toBe(true);
    });
    await appendProgress(owner, { ...event, kind: 'unit-retried', summary: cause });
    const waiting = await stepOf(owner, runId);
    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'retry', generation: 1, fence: null, at: 11, cause: 'transient-failure', retryAt: 11 } })).ok).toBe(true);
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', generation: 1, fence: 1, at: 12 } })).ok).toBe(true);
    });
    await appendProgress(owner, { ...event, at: 11, kind: 'unit-retried', summary: 'The scheduled retry is ready.' });
    await appendProgress(owner, { ...event, at: 12, kind: 'unit-started', summary: 'The retry started.' });
    await appendProgress(owner, { ...event, at: 12, kind: 'unit-started', summary: 'The retry took its fence.' });
    expect(waiting).toMatchObject({ state: 'running', wait: null, attempt: 1, attemptLimit: 2, attemptReason: cause });
    expect(await stepOf(owner, runId)).toMatchObject({ attempt: 2, attemptLimit: 2, attemptReason: cause });
  } finally { await owner.close(); }
});
