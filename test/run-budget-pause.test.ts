/**
 * The optional soft pause of a fill (owner's decision, 2026-11-30): the spend a run observes is read from its own rows,
 * four fifths states a notice once, the bound asks the run to pause once — the same control a person's «Пауза» writes —
 * and a threshold and reason kept on the run's record survive the process that set them.
 *
 * No model runs here: the rows are written by the store's own adapter, and the control and the setting are read back
 * through the functions the scheduler and the run page read them with.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readRunObservedUsage } from '../src/adapters/agent-usage.js';
import type { AgentUsageRecord } from '../src/graph/agent-usage.js';
import { writeUsageFixture } from './agent-usage-fixture.js';
import { cappedTokensOf } from '../src/fill/agent-meter.js';
import { RunBudgetPause } from '../src/fill/run-budget-pause.js';
import { advanceRun, createRun } from '../src/graph/fill-state.js';
import { peekRunControl, readProgress, readRunPauseSetting, recordRunPauseSetting } from '../src/graph/fill-orchestration.js';
import { createTestDatabaseOwner } from './test-database.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;

beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** One row of a run's spend, as the meter writes it. */
function row(run: string, unit: string, tokens: { readonly input: number; readonly output: number; readonly write: number; readonly read?: number; readonly reported?: boolean }): AgentUsageRecord {
  return {
    run, unit, plugin: 'agent-fill', pluginVersion: '1.0.0', kind: 'doc.term', field: 'definition', model: 'fixture-model',
    inputTokens: tokens.input, outputTokens: tokens.output, cachedWriteTokens: tokens.write, cachedReadTokens: tokens.read ?? 0,
    totalTokens: tokens.input + tokens.output + tokens.write + (tokens.read ?? 0), cost: null, turns: 1,
    reported: tokens.reported ?? true, stopped: null, stoppedScope: null,
  };
}

/** One run standing in the store, as the product's press leaves it. */
async function runningRun(runId: string): Promise<void> {
  await createRun(owner, { runId, product: 'shop', at: 1000 });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 1002, stages: 1 } });
}

/** A gate over a run's stored spend, as the fill's wiring builds it. */
function gate(runId: string, afterTokens: number): RunBudgetPause {
  return new RunBudgetPause({ run: runId, afterTokens, owner, observe: async () => await readRunObservedUsage(owner, runId) });
}

test('a run with no rows is unknown, never a zero spend, and one reported row is a zero', async () => {
  await runningRun('silent');
  expect(await readRunObservedUsage(owner, 'silent')).toMatchObject({ rows: [], inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0, reported: false });
  await writeUsageFixture(owner, [row('silent', 'agent-fill:doc.term', { input: 0, output: 0, write: 0 })]);
  const reported = await readRunObservedUsage(owner, 'silent');
  expect(reported.reported).toBe(true);
  expect(cappedTokensOf(reported)).toBe(0);
});

test('a late cap overrun pauses a run even without a soft threshold', async () => {
  await runningRun('cap-overrun');
  const pause = new RunBudgetPause({ run: 'cap-overrun', owner, observe: async () => await readRunObservedUsage(owner, 'cap-overrun') });
  let cuts = 0;
  pause.bindCut(() => { cuts += 1; });
  await pause.overrun({ limit: 600, estimateAtStop: 590, reported: 630 }, true);
  expect(pause.paused).toBe(true);
  expect(cuts).toBe(1);
  expect(await peekRunControl(owner, 'cap-overrun')).toBe('pause');
  expect((await readRunPauseSetting(owner, 'cap-overrun')).reason).toContain('overrun');
  expect((await readProgress(owner, 'cap-overrun')).map(event => event.kind)).toEqual(['run-token-overrun', 'run-paused']);
});

test('the plugin bound counts input, output and cache writes, and the soft pause uses the reported total', async () => {
  await runningRun('spending');
  await writeUsageFixture(owner, [
    row('spending', 'agent-fill:doc.term', { input: 120, output: 30, write: 50, read: 90_000 }),
    row('spending', 'agent-fill:doc.term#2', { input: 200, output: 100, write: 0, read: 110_000 }),
  ]);
  const observed = await readRunObservedUsage(owner, 'spending');
  expect(cappedTokensOf(observed)).toBe(500);
  expect(observed.inputTokens).toBe(320);
  expect(observed.outputTokens).toBe(130);
  expect(observed.cachedReadTokens).toBe(200_000);
  expect(observed.reported).toBe(true);
  const pause = gate('spending', 200_000);
  const cuts: string[] = [];
  pause.bindCut((message) => { cuts.push(message); });
  expect(await Promise.all([pause.checkpoint(), pause.checkpoint()])).toEqual(['paused', 'paused']);
  expect(cuts).toHaveLength(1);
  expect(cuts[0]).toContain('200,500 tokens');
  const events = (await readProgress(owner, 'spending')).filter((event) => event.kind === 'run-paused');
  expect(events).toHaveLength(1);
  expect(events[0]?.summary).toContain('200,500 tokens');
});

describe('the pause a run takes after a spend', () => {
  test('below four fifths nothing is stated and nothing is paused', async () => {
    await runningRun('early');
    await writeUsageFixture(owner, [row('early', 'agent-fill:doc.term', { input: 100, output: 50, write: 0 })]);
    const pause = gate('early', 1_000);
    expect(await pause.checkpoint()).toBe('none');
    expect(pause.noticeText).toBeUndefined();
    expect(pause.paused).toBe(false);
    expect(await peekRunControl(owner, 'early')).toBeNull();
  });

  test('at four fifths the agent is told once to finish, and the run is not paused yet', async () => {
    await runningRun('wrapping');
    await writeUsageFixture(owner, [row('wrapping', 'agent-fill:doc.term', { input: 700, output: 100, write: 0 })]);
    const pause = gate('wrapping', 1_000);
    expect(await pause.checkpoint()).toBe('notice');
    const words = pause.noticeText ?? '';
    expect(words).toContain('800 tokens');
    expect(words).toContain('1,000-token pause threshold');
    expect(words).toContain('Finish with what you have');
    expect(pause.paused).toBe(false);
    expect(await peekRunControl(owner, 'wrapping')).toBeNull();
    // A later checkpoint states nothing new: one notice per threshold.
    expect(await pause.checkpoint()).toBe('notice');
    expect(pause.noticeText).toBe(words);
  });

  test('at the threshold the run asks to pause once, keeps the reason, and a later checkpoint asks nothing more', async () => {
    await runningRun('bound');
    await writeUsageFixture(owner, [row('bound', 'agent-fill:doc.term', { input: 900, output: 100, write: 0 })]);
    const pause = gate('bound', 1_000);
    expect(await pause.checkpoint()).toBe('paused');
    expect(pause.paused).toBe(true);
    expect(await peekRunControl(owner, 'bound')).toBe('pause');
    const setting = await readRunPauseSetting(owner, 'bound');
    expect(setting.afterTokens).toBe(1_000);
    expect(setting.reason).toContain('src/fill/run-budget-pause.ts');
    expect(setting.reason).toContain('1,000');
    expect((await readProgress(owner, 'bound')).some((event) => event.kind === 'run-paused' && event.summary.includes('paused by its budget'))).toBe(true);
    // A second checkpoint of the same gate, and a fresh gate after a restart, both ask nothing more.
    expect(await pause.checkpoint()).toBe('paused');
    const restarted = gate('bound', 1_000);
    expect(await restarted.checkpoint()).toBe('paused');
    expect(await peekRunControl(owner, 'bound')).toBe('pause');
  });

  test('a spend the agent never reported is unknown, so it takes neither the notice nor the pause', async () => {
    await runningRun('unreported');
    await writeUsageFixture(owner, [{ ...row('unreported', 'agent-fill:doc.term', { input: 5_000, output: 5_000, write: 0 }), reported: false }]);
    const pause = gate('unreported', 1_000);
    expect(await pause.checkpoint()).toBe('none');
    expect(pause.paused).toBe(false);
    expect(pause.noticeText).toBeUndefined();
    expect(await peekRunControl(owner, 'unreported')).toBeNull();
    expect((await readRunPauseSetting(owner, 'unreported')).reason).toBeNull();
  });

  test('a run that is no longer running takes no control from the pause', async () => {
    await runningRun('ended');
    await advanceRun(owner, { runId: 'ended', event: { type: 'cancel', at: 2000, cause: 'the person stopped the run' } });
    await advanceRun(owner, { runId: 'ended', event: { type: 'drained', at: 2001, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } } });
    await writeUsageFixture(owner, [row('ended', 'agent-fill:doc.term', { input: 2_000, output: 0, write: 0 })]);
    const pause = gate('ended', 1_000);
    expect(await pause.checkpoint()).toBe('paused');
    expect(await peekRunControl(owner, 'ended')).toBeNull();
    // The setting still says what the pause was, because the run's own record is where it is kept.
    expect((await readRunPauseSetting(owner, 'ended')).afterTokens).toBe(1_000);
  });
});

describe('the pause of a run whose spend grows while its turn runs (review ALX-2214)', () => {
  test('the spend a meter charges is a delta: one full read of the run, never a sum per checkpoint', async () => {
    await runningRun('delta');
    await writeUsageFixture(owner, [row('delta', 'agent-fill:doc.term', { input: 100, output: 0, write: 0 })]);
    let reads = 0;
    const pause = new RunBudgetPause({
      run: 'delta', afterTokens: 1_000, owner,
      observe: async () => { reads += 1; return await readRunObservedUsage(owner, 'delta'); },
    });
    await pause.initialize();
    expect(reads).toBe(1);
    // The store's row is never written again: the turn's own charges are the whole growth.
    pause.charge(300);
    expect(await pause.checkpoint()).toBe('none');
    pause.charge(100, true);
    expect(await pause.checkpoint()).toBe('none');
    expect(reads).toBe(1);
    // At the bound the run pauses, decided from the store's figure plus the deltas, without another read.
    pause.charge(600);
    expect(await pause.checkpoint()).toBe('paused');
    expect(reads).toBe(1);
    expect(await peekRunControl(owner, 'delta')).toBe('pause');
  });

  test('a charge taken back is the estimate the turn corrected, and a cancelled turn counts what it spent', async () => {
    await runningRun('corrected');
    await writeUsageFixture(owner, [row('corrected', 'agent-fill:doc.term', { input: 100, output: 0, write: 0 })]);
    const pause = gate('corrected', 1_000);
    await pause.initialize();
    pause.charge(700);
    expect(await pause.checkpoint()).toBe('notice');
    // The report replaces the estimate: the stream charged too much, and the correction is the difference. The turn
    // spent less than the estimate said, so the bound is not crossed and the run does not pause.
    pause.charge(-700);
    pause.charge(200, true);
    expect(await pause.checkpoint()).toBe('notice');
    expect(pause.paused).toBe(false);
    expect(await peekRunControl(owner, 'corrected')).toBeNull();
  });

  test('the notice is delivered once, to whichever answer or prompt comes first', async () => {
    await runningRun('delivered');
    await writeUsageFixture(owner, [row('delivered', 'agent-fill:doc.term', { input: 800, output: 0, write: 0 })]);
    const pause = gate('delivered', 1_000);
    expect(await pause.checkpoint()).toBe('notice');
    const words = pause.takeNotice() ?? '';
    expect(words).toContain('Finish with what you have');
    // The words stand as the notice the gate stated, and no later answer repeats them.
    expect(pause.noticeText).toBe(words);
    expect(pause.takeNotice()).toBeUndefined();
    expect(pause.takeNotice()).toBeUndefined();
  });

  test('every active turn is cut at the bound, and one that ended takes only its own registration', async () => {
    await runningRun('many-cuts');
    await writeUsageFixture(owner, [row('many-cuts', 'agent-fill:doc.term', { input: 1_000, output: 0, write: 0 })]);
    const pause = gate('many-cuts', 1_000);
    const cut: string[] = [];
    const first = pause.bindCut((message) => { cut.push(`first:${message.slice(0, 12)}`); });
    pause.bindCut((message) => { cut.push(`second:${message.slice(0, 12)}`); });
    // A turn that ended unbinds itself, and the others stand.
    first();
    expect(await pause.checkpoint()).toBe('paused');
    expect(cut).toHaveLength(1);
    expect(cut[0]).toStartWith('second:src/fill/');
  });

  test('a run paused by hand takes the bound a resume adds, on its next checkpoint and without a restart', async () => {
    await runningRun('manual');
    await writeUsageFixture(owner, [row('manual', 'agent-fill:doc.term', { input: 700, output: 0, write: 0 })]);
    // The run was paused by a person while no threshold stood: the gate is built without one and reads the record.
    const pause = new RunBudgetPause({
      run: 'manual', owner,
      afterTokensOf: async () => (await readRunPauseSetting(owner, 'manual')).afterTokens,
      observe: async () => await readRunObservedUsage(owner, 'manual'),
    });
    await pause.initialize();
    expect(await pause.checkpoint()).toBe('none');
    expect(pause.afterTokens).toBeNull();
    // The person adds a budget and continues: the record now states the threshold, and the same gate takes it at once.
    await recordRunPauseSetting(owner, { runId: 'manual', afterTokens: 800, reason: null });
    expect(await pause.checkpoint()).toBe('notice');
    expect(pause.afterTokens).toBe(800);
    pause.charge(150);
    expect(await pause.checkpoint()).toBe('paused');
  });
});
