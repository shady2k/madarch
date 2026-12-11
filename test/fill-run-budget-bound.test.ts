/**
 * The bound of the soft pause cuts the turn in flight (owner's decision, 2026-11-30): at 100% — a jump past four fifths
 * included — the turn's tool authority goes first, its ACP turn is cancelled, and only then does the run show
 * `Paused by budget`. One checkpoint asks once, and a resumed run reads the bound its record now states.
 *
 * No model runs here: the store's own adapter writes the spend, and the cut is the hook a plugin turn registers.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readRunObservedUsage } from '../src/adapters/agent-usage.js';
import type { AgentUsageRecord } from '../src/graph/agent-usage.js';
import { writeUsageFixture } from './agent-usage-fixture.js';
import { RunBudgetPause } from '../src/fill/run-budget-pause.js';
import { TurnBreaker, breakerLimitsOf } from '../src/fill/turn-breaker.js';
import { advanceRun, createRun, readRunUnits } from '../src/graph/fill-state.js';
import { peekRunControl, readRunPauseSetting, recordRunPauseSetting } from '../src/graph/fill-orchestration.js';
import { createTestDatabaseOwner } from './test-database.js';
import { Type } from 'typebox';
import { createOrchestrator, planRun, schedulerPass, workOnce } from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { UnitBoundStop } from '../src/fill/unit-bound.js';
import { fixtureOperations } from './fill-operation-fixture.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** One row of a run's spend, as the meter writes it: counted tokens are input, output and cache writes. */
function row(run: string, unit: string, tokens: { readonly input: number; readonly output: number; readonly write: number }): AgentUsageRecord {
  return {
    run, unit, plugin: 'agent-fill', pluginVersion: '1.0.0', kind: 'doc.term', field: 'definition', model: 'fixture-model',
    inputTokens: tokens.input, outputTokens: tokens.output, cachedWriteTokens: tokens.write, cachedReadTokens: 0,
    totalTokens: tokens.input + tokens.output + tokens.write, cost: null, turns: 1, reported: true, stopped: null, stoppedScope: null,
  };
}

/** One run standing in the store, as the product's press leaves it. */
async function runningRun(runId: string): Promise<void> {
  await createRun(owner, { runId, product: 'shop', at: 1000 });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 1002, stages: 1 } });
}

/** A gate over a run's stored spend, as the fill's wiring builds it. */
function gate(runId: string, afterTokens: number, withRecord = false): RunBudgetPause {
  return new RunBudgetPause({
    run: runId,
    afterTokens,
    ...(withRecord ? { afterTokensOf: async () => (await readRunPauseSetting(owner, runId)).afterTokens } : {}),
    owner,
    observe: async () => await readRunObservedUsage(owner, runId),
  });
}

test('a jump past four fifths to the bound cuts the turn once, and only then is the pause shown', async () => {
  await runningRun('jump');
  // 1 000 of 1 000 tokens at once: the four-fifths notice never stands, and the bound is met in one report.
  await writeUsageFixture(owner, [row('jump', 'agent-fill:doc.term', { input: 900, output: 100, write: 0 })]);
  const pause = gate('jump', 1_000);
  const cuts: { readonly message: string; readonly notice: string | undefined; readonly control: string | null; readonly reason: string | null }[] = [];
  pause.bindCut(async (message) => {
    cuts.push({
      message,
      notice: pause.noticeText,
      // Read while the cut runs: the authority is cut before the visible status is written, and the run's own record
      // already names why.
      control: await peekRunControl(owner, 'jump'),
      reason: (await readRunPauseSetting(owner, 'jump')).reason,
    });
  });
  expect(await pause.checkpoint()).toBe('paused');
  expect(cuts).toHaveLength(1);
  expect(cuts[0]?.message).toContain('paused by its budget');
  expect(cuts[0]?.notice).toBeUndefined();
  expect(cuts[0]?.control).toBeNull();
  expect(cuts[0]?.reason).toContain('paused by its budget');
  expect(await peekRunControl(owner, 'jump')).toBe('pause');
  // A second checkpoint of the same gate asks nothing more: one cut per bound.
  expect(await pause.checkpoint()).toBe('paused');
  expect(cuts).toHaveLength(1);
});

test('the cut takes the turn’s tool authority at once, and the run does not retry it', async () => {
  const breaker = new TurnBreaker(breakerLimitsOf({ kinds: 1, relations: 0, fields: 1 }));
  expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
  const stop = breaker.cut('budget-pause', 'src/fill/run-budget-pause.ts: the run paused by its budget');
  expect(stop.bound).toBe('budget-pause');
  // Every later call of the turn is refused with that stop, so no tool writes past the bound.
  expect(breaker.beforeToolCall('graph_query')).toEqual({ allowed: false, stop });
  expect(breaker.beforeToolCall('submit_result')).toEqual({ allowed: false, stop });
});

describe('a resumed run reads the bound its own record states', () => {
  test('a raised bound lets the run spend past the bound the press was made with', async () => {
    await runningRun('raised');
    await writeUsageFixture(owner, [row('raised', 'agent-fill:doc.term', { input: 1_200, output: 0, write: 0 })]);
    // The gate was built for the press's bound, and the resume raised the record's to 1 500 before the turn ran.
    await recordRunPauseSetting(owner, { runId: 'raised', afterTokens: 1_500, reason: null, resumeRevision: 42 });
    const pause = gate('raised', 1_000, true);
    // The first checkpoint reads the record's bound, not the one the press was made with.
    expect(await pause.checkpoint()).toBe('notice');
    expect(pause.afterTokens).toBe(1_500);
    expect(await peekRunControl(owner, 'raised')).toBeNull();
    // The turn's own meter charges the spend it makes as a delta of the store's figure (review ALX-2214): no checkpoint
    // reads the run's rows again.
    pause.charge(400);
    expect(await pause.checkpoint()).toBe('paused');
    expect(await peekRunControl(owner, 'raised')).toBe('pause');
  });

  test('a run whose record states no bound keeps the one the gate was built with', async () => {
    await runningRun('unstated');
    await writeUsageFixture(owner, [row('unstated', 'agent-fill:doc.term', { input: 1_000, output: 0, write: 0 })]);
    const pause = gate('unstated', 1_000, true);
    expect(await pause.checkpoint()).toBe('paused');
    expect((await readRunPauseSetting(owner, 'unstated')).afterTokens).toBe(1_000);
  });
});

test('a generation the bound cut is released as cancelled, its claim settles, and no retry is spent', async () => {
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    const registry = new StageRegistry();
    registry.register({
      id: 'paused-producer', version: 1, consumes: { required: [], optional: [] },
      produces: [{ kind: 'facts', schemaVersion: 1, scope: 'repository' }],
      configSchema: Type.Object({}), defaults: DEFAULT_STAGE_DEFAULTS,
      plan: () => ({ units: [{ id: 'one', scope: 'one' }], coverage: 'planned' }),
      // The turn the run's own bound cut: the plugin turn raises the typed stop the pause's cut puts on it.
      execute: () => { throw new UnitBoundStop('pause', 'src/fill/run-budget-pause.ts: the run paused by its budget'); },
    });
    await queue.declare({ name: 'fill-units', leaseSeconds: 60, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    const orchestrator = createOrchestrator({
      database: owner, registry, queue, queueName: 'fill-units', product: 'shop',
      configuration: () => undefined,
      snapshot: () => ({ repository: 'example.com/shop', defaultBranch: 'main', commit: 'abc', registryHash: 'fixture' }),
      graph: () => ({ query: async () => [] }), inputs: () => ({}), operations: fixtureOperations(owner), clock: () => 10,
    });
    await createRun(owner, { runId: 'bound-cut', product: 'shop', at: 1 });
    expect((await planRun(orchestrator, { runId: 'bound-cut' })).outcome).toBe('planned');
    await schedulerPass(orchestrator, { runId: 'bound-cut' });
    const before = (await readRunUnits(owner, 'bound-cut'))[0]!;
    const worked = await workOnce(orchestrator, { worker: 'fixture' });
    expect(worked.claimed).toBe(true);
    expect(worked.result).toBe('cancelled');
    // The claim settles as completed — the pause is no failure of the fill — and the generation is a released record.
    expect(worked.job).toBe('completed');
    expect(await queue.holdsUnfinished('fill-units', before.unitId)).toBe(false);
    const units = await readRunUnits(owner, 'bound-cut');
    expect(units.map((unit) => unit.state)).toEqual(['cancelled']);
    // The first attempt is numbered one, and its retry budget is exactly what it was: the pause spends none of it.
    expect(units[0]?.context.attempt).toBe(1);
    expect(units[0]?.context.retriesLeft).toBe(before.context.retriesLeft);
    const events = await readProgress(owner, 'bound-cut');
    expect(events.some((event) => event.kind === 'unit-cancelled' && event.summary.includes("run's spend bound"))).toBe(true);
    expect(events.some((event) => event.kind === 'unit-retried' || event.kind === 'unit-failed')).toBe(false);
  } finally {
    await queue.stop();
  }
});
