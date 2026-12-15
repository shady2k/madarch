/**
 * «Добавить бюджет и продолжить» (owner's decision, 2026-11-30): a run paused by its spend bound continues as the same run
 * under a bound that stands strictly above what the store observes, and a duplicate or stale click adds nothing.
 *
 * No model and no queue run here: the run's own rows are written by the store's own adapter, and the resume is the step the
 * run's state machine takes through the functions the fill driver and the page press it with.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { createTestDatabaseOwner } from './test-database.js';
import { advanceRun, createRun, readRun } from '../src/graph/fill-state.js';
import { askRunControl, peekRunControl, readProgress, readRunConfiguration, readRunPauseSetting, recordRunConfigurationIn, recordRunPauseSetting } from '../src/graph/fill-orchestration.js';
import { resumeRun, type RunControlContext } from '../src/fill/orchestrator.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { createStagesFill } from '../src/product/fill-stages.js';
import { publishedFixtureStages } from './fill-publication-fixture.js';
import { createProbeSummaryFixture } from './probe-summary-fixture.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** The store-only control a page's own press takes: no orchestrator drives the run, its rows are the whole record. */
function controlContext(): RunControlContext {
  return { database: owner, product: 'shop', clock: () => 5_000, authority: new Map(), sink: undefined, operations: { setRunState: async () => undefined } };
}

/** One run standing where the soft budget left it: paused, its control written, its bound and reason kept. */
async function pausedRun(runId: string, afterTokens: number): Promise<number> {
  await createRun(owner, { runId, product: 'shop', at: 1000 });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 1002, stages: 1 } });
  const paused = await advanceRun(owner, { runId, event: { type: 'pause', at: 2000 } });
  expect(paused.ok).toBe(true);
  await advanceRun(owner, { runId, event: { type: 'drain', at: 2001, evidence: { runnable: 1, inFlight: 0, waiting: 0, coverageMet: false } } });
  await recordRunPauseSetting(owner, { runId, afterTokens, reason: 'src/fill/run-budget-pause.ts: the run paused by its budget' });
  expect(await askRunControl(owner, { runId, action: 'pause', at: 2002, whileStates: ['running', 'paused'] })).toBe(true);
  const run = await readRun(owner, runId);
  expect(run?.state).toBe('paused');
  return run!.updatedAt;
}

test('a resume adds its budget once, takes the pause control and keeps the run', async () => {
  const revision = await pausedRun('resume-once', 1_000);
  const resumed = await resumeRun(controlContext(), { runId: 'resume-once', revision, budget: { addTokens: 500, observed: { tokens: 980, reported: true } } });
  expect(resumed.state).toBe('planning');
  const setting = await readRunPauseSetting(owner, 'resume-once');
  expect(setting.afterTokens).toBe(1_500);
  expect(setting.reason).toBeNull();
  expect(setting.resumeRevision).toBe(revision);
  // The control the budget wrote is taken by the resume: a run that kept it would pause again on its first step.
  expect(await peekRunControl(owner, 'resume-once')).toBeNull();
  expect((await readProgress(owner, 'resume-once')).filter((event) => event.kind === 'run-resumed')).toHaveLength(1);
});

test('a duplicate click at the same revision is answered by the record and adds nothing', async () => {
  const revision = await pausedRun('resume-twice', 1_000);
  await resumeRun(controlContext(), { runId: 'resume-twice', revision, budget: { addTokens: 500, observed: { tokens: 980, reported: true } } });
  const again = await resumeRun(controlContext(), { runId: 'resume-twice', revision, budget: { addTokens: 500, observed: { tokens: 980, reported: true } } });
  expect(again.state).toBe('planning');
  expect((await readRunPauseSetting(owner, 'resume-twice')).afterTokens).toBe(1_500);
  expect((await readProgress(owner, 'resume-twice')).filter((event) => event.kind === 'run-resumed')).toHaveLength(1);
});

test('a stale click neither reopens the run nor adds its budget', async () => {
  const revision = await pausedRun('resume-stale', 1_000);
  await resumeRun(controlContext(), { runId: 'resume-stale', revision, budget: { addTokens: 500, observed: { tokens: 980, reported: true } } });
  await expect(resumeRun(controlContext(), { runId: 'resume-stale', revision: revision + 1, budget: { addTokens: 5_000, observed: { tokens: 980, reported: true } } })).rejects.toThrow(/stale/);
  expect((await readRunPauseSetting(owner, 'resume-stale')).afterTokens).toBe(1_500);
});

test('a new bound at or below the observed spend is refused and nothing moves', async () => {
  const revision = await pausedRun('resume-below', 1_000);
  await expect(resumeRun(controlContext(), { runId: 'resume-below', revision, budget: { addTokens: 100, observed: { tokens: 1_200, reported: true } } })).rejects.toThrow(/does not stand above/);
  expect((await readRun(owner, 'resume-below'))?.state).toBe('paused');
  const setting = await readRunPauseSetting(owner, 'resume-below');
  expect(setting.afterTokens).toBe(1_000);
  expect(setting.resumeRevision).toBeNull();
  expect(await peekRunControl(owner, 'resume-below')).toBe('pause');
});

test('an unreported spend is unknown, never a zero one, and no bound is placed over it', async () => {
  const revision = await pausedRun('resume-unknown', 1_000);
  await expect(resumeRun(controlContext(), { runId: 'resume-unknown', revision, budget: { addTokens: 5_000, observed: { tokens: 0, reported: false } } })).rejects.toThrow(/unknown/);
  expect((await readRun(owner, 'resume-unknown'))?.state).toBe('paused');
  expect((await readRunPauseSetting(owner, 'resume-unknown')).afterTokens).toBe(1_000);
});

test('a run that ended takes no resume, and a resumed run without a bound keeps the one it had', async () => {
  const revision = await pausedRun('resume-ended', 1_000);
  await advanceRun(owner, { runId: 'resume-ended', event: { type: 'complete-partial', at: 3000, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } } });
  await expect(resumeRun(controlContext(), { runId: 'resume-ended', revision, budget: { addTokens: 100, observed: { tokens: 10, reported: true } } })).rejects.toThrow(/cannot resume from completed_partial/);

  const other = await pausedRun('resume-plain', 2_500);
  const resumed = await resumeRun(controlContext(), { runId: 'resume-plain', revision: other });
  expect(resumed.state).toBe('planning');
  const setting = await readRunPauseSetting(owner, 'resume-plain');
  expect(setting.afterTokens).toBe(2_500);
  expect(setting.resumeRevision).toBe(other);
});

test('a delayed duplicate of the first pause click never continues the second pause (review ALX-2214)', async () => {
  const first = await pausedRun('resume-two-pauses', 1_000);
  await resumeRun(controlContext(), { runId: 'resume-two-pauses', revision: first, budget: { addTokens: 500, observed: { tokens: 980, reported: true } } });
  expect((await readRunPauseSetting(owner, 'resume-two-pauses')).afterTokens).toBe(1_500);
  // The run works again and pauses a second time: the pause writes its own setting, and the record of the click already
  // applied stands, because a later pause never clears it.
  await advanceRun(owner, { runId: 'resume-two-pauses', event: { type: 'start', at: 4_000, stages: 1 } });
  await advanceRun(owner, { runId: 'resume-two-pauses', event: { type: 'pause', at: 4_100 } });
  await advanceRun(owner, { runId: 'resume-two-pauses', event: { type: 'drain', at: 4_200, evidence: { runnable: 1, inFlight: 0, waiting: 0, coverageMet: false } } });
  await recordRunPauseSetting(owner, { runId: 'resume-two-pauses', afterTokens: 1_500, reason: 'src/fill/run-budget-pause.ts: the run paused by its budget' });
  const second = await readRun(owner, 'resume-two-pauses');
  expect(second?.state).toBe('paused');
  expect((await readRunPauseSetting(owner, 'resume-two-pauses')).resumeRevision).toBe(first);
  // The duplicate of the first click arrives while the second pause stands: it adds nothing and continues nothing.
  await expect(resumeRun(controlContext(), { runId: 'resume-two-pauses', revision: first, budget: { addTokens: 500, observed: { tokens: 1_200, reported: true } } })).rejects.toThrow(/stale/);
  expect((await readRun(owner, 'resume-two-pauses'))?.state).toBe('paused');
  expect((await readRunPauseSetting(owner, 'resume-two-pauses')).afterTokens).toBe(1_500);
  // A click made against the second pause is the one that continues it, and only above the revision already applied.
  const applied = await resumeRun(controlContext(), { runId: 'resume-two-pauses', revision: second!.updatedAt + 1, budget: { addTokens: 300, observed: { tokens: 1_200, reported: true } } });
  expect(applied.state).toBe('planning');
  const setting = await readRunPauseSetting(owner, 'resume-two-pauses');
  expect(setting.afterTokens).toBe(1_800);
  expect(setting.resumeRevision).toBe(second!.updatedAt + 1);
});

test('a resume whose claim lapsed changes no budget and lifts no pause (review ALX-2214)', async () => {
  const revision = await pausedRun('resume-unowned', 1_000);
  await expect(resumeRun(controlContext(), {
    runId: 'resume-unowned', revision, budget: { addTokens: 500, observed: { tokens: 980, reported: true } },
    eligible: async () => false,
  })).rejects.toThrow(/claim on run/);
  expect((await readRun(owner, 'resume-unowned'))?.state).toBe('paused');
  expect((await readRunPauseSetting(owner, 'resume-unowned')).afterTokens).toBe(1_000);
  expect(await peekRunControl(owner, 'resume-unowned')).toBe('pause');
});

test('the run\'s recorded configuration carries the press a resume continues (review ALX-2214)', async () => {
  await createRun(owner, { runId: 'resume-press', product: 'shop', at: 1000 });
  const snapshot = {
    repository: 'example.com/shop', defaultBranch: 'main', commit: 'abc', registryHash: 'fixture',
    targets: { kinds: ['doc.term'], vertex: 'doc.term:a', requested: ['doc.term'], pluginsOnly: false },
    press: { agent: 'gigachat', model: 'GigaChat-4', reasoning: 'medium', language: 'ru', tokenCap: 5_000 },
  };
  await owner.transaction('write', async (tx) => await recordRunConfigurationIn(tx, { runId: 'resume-press', digest: 'fixture', snapshot, at: 1001 }));
  const read = await readRunConfiguration(owner, 'resume-press');
  // The scope and the press come back as the run was asked for them, so a resume never widens the scope or takes the
  // product's current agent instead of the one the run used.
  expect(read?.snapshot.targets).toEqual(snapshot.targets);
  expect(read?.snapshot.press).toEqual(snapshot.press);
});

test('resume preserves the saved agent cache input when the adapter offered no reasoning setting', async () => {
  const fixture = createProbeSummaryFixture(true, '');
  const database = await createTestDatabaseOwner();
  try {
    const runId = 'resume-agent-execution';
    const adapterRevision = 'fixture-adapter-v1';
    const pluginAgent = {
      adapter: { id: 'fixture-acp', command: process.execPath, args: [fixture.fake] },
      preferences: { model: 'fixture-model' },
      adapterRevision,
      connect: connectAcpAgent,
    };
    const press = { agent: pluginAgent.adapter.id, model: pluginAgent.preferences.model, adapterRevision, reasoningUnavailable: true };
    const options = { product: fixture.product, database, runId };
    const initial = await publishedFixtureStages({ ...options, press, pluginAgent: { ...pluginAgent, reasoningUnavailable: true } });
    await createRun(database, { runId, product: initial.product.name, at: 1000 });
    const snapshot = await initial.wiring.snapshot();
    await database.transaction('write', tx => recordRunConfigurationIn(tx, { runId, digest: 'fixture', snapshot, at: 1001 }));

    const ref = {
      stageId: 'plugin-turns', stageUnitId: 'probe-summary:probe.summary',
      unitId: 'plugin-turns/probe-summary:probe.summary', scope: 'probe.summary', generation: 1,
    };
    const before = await initial.wiring.inputs(ref);
    expect(before['agent-execution']).toMatch(/"reasoningId":null/u);
    const resumed = await createStagesFill({ ...options, resume: true, pluginAgent });
    expect((await resumed.wiring.inputs(ref))['agent-execution']).toBe(before['agent-execution']);
  } finally {
    await database.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
});
