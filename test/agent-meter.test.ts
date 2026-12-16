/**
 * The meter of a plugin's agent part (madarch-stm0.4, decision 0035, item 22): every model call is counted from the
 * agent's own reports — the model, the tokens in and out and the cost — per plugin run, kind and field; the run stops
 * with the reason when a bound its product declared or the fill's settings declared is crossed; what it spent is in the
 * graph the kind's page reads; and each turn's increment is one span of the run's trace.
 *
 * Nothing here runs a real model or a real agent: the agent is the fake ACP agent of `test/fixtures/acp-fake-agent`, a
 * program of the test's own that speaks ACP over stdio and reports the usage the script tells it to.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { agentUsageUid } from '../src/graph/agent-usage.js';
import { assertionValueTableName, EMPTY_CONTRACT } from '../src/graph/contract.js';
import { fillEdge, putFillVertexIn } from '../src/graph/fill-state.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { changeOperationRunState, createOperationHost, initializeOperationScope } from '../src/graph/operation-host.js';
import { readKindAssertions } from '../src/graph/records.js';
import { newUid } from '../src/graph/uid.js';
import { AGENT_USAGE, AGENT_USAGE_RUN, AGENT_USAGE_UNIT } from '../src/graph/system-contract.js';
import { writeUsageFixture, createLegacyUsage } from './agent-usage-fixture.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { KIND_USAGE_RUNS, noRunUsage, readAgentUsageRows, readKindUsage, readRunObservedUsage, readRunObservedUsages, type AgentUsageRecord } from '../src/adapters/agent-usage.js';
import { connectAcpAgent, type AcpConnection, type AcpSession } from '../src/fill/acp.js';
import { AgentMeter, AgentRunBudget, unitTokenShareOf } from '../src/fill/agent-meter.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { createTestDatabaseOwner } from './test-database.js';

const FAKE_AGENT = join(import.meta.dir, 'fixtures', 'acp-fake-agent', 'acp-fake-agent.ts');

const scratch: string[] = [];
const connections: AcpConnection[] = [];
const owners: DatabaseOwner[] = [];

afterEach(async () => {
  for (const connection of connections.splice(0)) await connection.close().catch(() => undefined);
  for (const owner of owners.splice(0)) await owner.close().catch(() => undefined);
  for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'madarch-agent-meter-'));
  scratch.push(made);
  return made;
}

function observeQueries(owner: DatabaseOwner, observe: (sql: string, params: readonly unknown[]) => void): DatabaseOwner {
  return new Proxy(owner, {
    get(target, property, receiver) {
      if (property === 'transaction') return (mode: 'snapshot' | 'write', work: Parameters<DatabaseOwner['transaction']>[1]) =>
        target.transaction(mode, tx => work(new Proxy(tx, {
          get(executor, key, executorReceiver) {
            if (key === 'query') return (sql: string, params: readonly unknown[] = []) => {
              observe(sql, params);
              return executor.query(sql, params);
            };
            return Reflect.get(executor, key, executorReceiver);
          },
        })));
      const held = Reflect.get(target, property, receiver);
      return typeof held === 'function' ? held.bind(target) : held;
    },
  });
}

/** One scripted step, as the fake agent's `script` scenario reads it. */
interface Step {
  readonly say?: string;
  readonly thought?: string;
  readonly usage?: { readonly used?: number; readonly size?: number; readonly cost?: { readonly amount: number; readonly currency: string } };
  readonly end?: { readonly stopReason?: string; readonly usage?: unknown };
  readonly wait?: boolean;
}

/**
 * A session of the fake agent running `steps` for every prompt, and answering a prompt that names `byPrompt`'s match
 * with that entry's steps. The agent reports what the script says, which is the only usage this test will ever see.
 */
async function sessionOf(script: { readonly steps?: readonly Step[]; readonly byPrompt?: readonly { readonly matches: string; readonly steps: readonly Step[] }[] }): Promise<AcpSession> {
  const where = folder();
  const file = join(where, 'script.json');
  writeFileSync(file, JSON.stringify(script));
  const connection = await connectAcpAgent({ id: 'fake', command: process.execPath, args: [FAKE_AGENT, '--scenario', 'script', '--script', file] }, { cwd: where });
  connections.push(connection);
  await connection.initialize();
  return await connection.newSession({ cwd: where });
}

/** The meter of one unit, saving nowhere unless a case names its store. */
function meterOf(options: Partial<ConstructorParameters<typeof AgentMeter>[0]> = {}): AgentMeter {
  return new AgentMeter({ run: 'fill-test', unit: 'glossary:doc.term', plugin: 'glossary', pluginVersion: '1.0.0', kind: 'doc.term', ...options });
}

/** One `session/update` as the meter reads it from the connection: a text chunk of the turn. */
function chunk(kind: 'message' | 'thought', text: string): import('../src/fill/acp.js').AcpUpdate {
  return { kind, text, sessionUpdate: kind === 'message' ? 'agent_message_chunk' : 'agent_thought_chunk', at: new Date().toISOString(), raw: { text } };
}

/** One `session/update` as the meter reads it from the connection: the agent starting a tool call, and its later updates. */
function toolCall(id: string, kind: 'tool-call' | 'tool-call-update' = 'tool-call'): import('../src/fill/acp.js').AcpUpdate {
  return {
    kind, toolCallId: id, title: 'Read the graph', status: 'pending', toolKind: 'read',
    sessionUpdate: kind === 'tool-call' ? 'tool_call' : 'tool_call_update', at: new Date().toISOString(), raw: { toolCallId: id },
  };
}

/** One `session/update` as the meter reads it from the connection: the context and cost the agent reports. */
function reported(used: number, size = 200_000): import('../src/fill/acp.js').AcpUpdate {
  return { kind: 'usage', contextUsed: used, contextSize: size, sessionUpdate: 'usage_update', at: new Date().toISOString(), raw: { used, size } };
}

const USAGE = { totalTokens: 1000, inputTokens: 800, outputTokens: 200 };

describe('the meter counts what the agent reports', () => {
  test('the final report returned in response to cancellation replaces the stream estimate', async () => {
    const cwd = folder();
    const connection = await connectAcpAgent({ id: 'fake', command: process.execPath, args: [FAKE_AGENT, '--scenario', 'cancel-usage'] }, { cwd });
    connections.push(connection);
    await connection.initialize();
    const session = await connection.newSession({ cwd });
    const budget = new AgentRunBudget({ tokens: 1 });
    const charges: number[] = [];
    const meter = meterOf({ budget, onReportedNewTokens: tokens => { charges.push(tokens); } });
    const { result } = await meter.runTurn(session, 'Measure a cancelled turn.');
    expect(result.stopReason).toBe('cancelled');
    expect(meter.rows()).toMatchObject([{ inputTokens: 30, outputTokens: 12, totalTokens: 42, reported: true, final: true }]);
    expect(charges).toEqual([42]);
    expect(budget.tokens).toBe(42);
  });
  test('a late report records a run cap overrun before the next unit can start', async () => {
    const cwd = folder();
    const trace = openTrace({ store: cwd, runId: 'fill-test' });
    const connection = await connectAcpAgent({ id: 'fake', command: process.execPath, args: [FAKE_AGENT, '--scenario', 'cancel-usage'] }, { cwd });
    connections.push(connection);
    await connection.initialize();
    const session = await connection.newSession({ cwd });
    const budget = new AgentRunBudget({ tokens: 10 });
    const saved: AgentUsageRecord[] = [];
    const overruns: unknown[] = [];
    const meter = meterOf({
      budget, unitTokenShare: 1, save: rows => { saved.push(...rows); },
      onOverrun: async (overrun, afterCancellation) => { overruns.push({ ...overrun, afterCancellation }); },
    });
    try {
      const turn = await runInTrace(trace, async () => await meter.runTurn(session, 'Measure a cancelled turn.'));
      expect(turn.stop?.message).toContain('overrun');
      expect(turn.stop?.message).toContain('10');
      expect(turn.stop?.message).toContain('42');
      expect(saved.at(-1)?.final).toBe(true);
      expect(overruns).toEqual([{ limit: 10, estimateAtStop: 2, reported: 42, afterCancellation: true }]);
      expect(meterOf({ budget }).overBudget()).toMatchObject({ scope: 'run', spent: 42, limit: 10 });
    } finally { closeTrace(trace); }
    const span = readTraceSpans(trace.file).find(item => item.name === 'agent.usage');
    expect(span?.attributes).toMatchObject({ 'agent.budget.overrun': true, 'agent.budget.limit': 10, 'agent.budget.estimate_at_stop': 2, 'agent.budget.reported': 42 });
  });
  test('a normal final report above the run cap records an overrun, unlike one within the cap', async () => {
    const overruns: [number, boolean][] = [];
    const budget = new AgentRunBudget({ tokens: 10 });
    const meter = meterOf({ budget, onOverrun: async (item, afterCancellation) => { overruns.push([item.reported, afterCancellation]); } });
    await meter.endTurn({ usage: { inputTokens: 11, totalTokens: 11 } });
    expect(overruns).toEqual([[11, false]]);
    expect(meterOf({ budget }).overBudget()).toMatchObject({ scope: 'run', limit: 10, spent: 11 });
    const below = meterOf({ budget: new AgentRunBudget({ tokens: 10 }), onOverrun: async (item, afterCancellation) => { overruns.push([item.reported, afterCancellation]); } });
    await below.endTurn({ usage: { inputTokens: 10, totalTokens: 10 } });
    expect(overruns).toEqual([[11, false]]);
  });
  test('a cumulative report is counted once: the second turn adds the difference, per field and model', async () => {
    const session = await sessionOf({
      byPrompt: [
        { matches: 'field:definition', steps: [{ usage: { used: 100, size: 200_000, cost: { amount: 0.02, currency: 'USD' } } }, { end: { stopReason: 'end_turn', usage: USAGE } }] },
        { matches: 'field:name', steps: [{ usage: { used: 150, size: 200_000, cost: { amount: 0.05, currency: 'USD' } } }, { end: { stopReason: 'end_turn', usage: { totalTokens: 2500, inputTokens: 2000, outputTokens: 500 } } }] },
      ],
    });
    const meter = meterOf();
    await meter.runTurn(session, 'field:definition', { field: 'definition', model: 'sonnet' });
    await meter.runTurn(session, 'field:name', { field: 'name', model: 'sonnet' });
    const rows = meter.rows();
    expect(rows.map((row) => [row.field, row.inputTokens, row.outputTokens, row.totalTokens, row.cost?.amount, row.turns, row.reported])).toEqual([
      ['definition', 800, 200, 1000, 0.02, 1, true],
      ['name', 1200, 300, 1500, 0.03, 1, true],
    ]);
    expect(meter.spent()).toEqual({ tokens: 2500, inputTokens: 2000, outputTokens: 500, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 2500, cost: [{ amount: 0.05, currency: 'USD' }] });
    // The context the adapter updated is kept beside the spend, for the trace.
    expect(meter.context()).toEqual({ used: 150, size: 200_000 });
  });

  test('a second session starts from its own zero', async () => {
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: USAGE } }] });
    const meter = meterOf();
    await meter.runTurn(session, 'first', { field: 'name' });
    const other = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: { totalTokens: 400, inputTokens: 300, outputTokens: 100 } } }] });
    await meter.runTurn(other, 'another session', { field: 'name' });
    expect(meter.spent().tokens).toBe(1400);
    expect(meter.rows().map(row => row.turns)).toEqual([1, 1]);
  });

  test('cache reads are shown and a plugin manifest bound counts input, output and cache writes', async () => {
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50, cachedWriteTokens: 30, cachedReadTokens: 1_000_000, totalTokens: 1_000_180 } } }] });
    const charged: number[] = [];
    const meter = meterOf({ bounds: { tokens: 200 }, onReportedNewTokens: tokens => { charged.push(tokens); } });
    const turn = await meter.runTurn(session, 'a turn that re-reads its cache', { field: 'definition' });
    expect(turn.stop).toBeUndefined();
    expect(charged).toEqual([180]);
    expect(meter.spent()).toEqual({
      tokens: 180, inputTokens: 100, outputTokens: 50, cachedWriteTokens: 30, cachedReadTokens: 1_000_000, totalTokens: 1_000_180,
      cost: [],
    });
    expect(meter.rows()[0]).toMatchObject({ inputTokens: 100, outputTokens: 50, cachedWriteTokens: 30, cachedReadTokens: 1_000_000, stopped: null });
    // Four fifths of the cap are spent: the agent is told, once, to finish with what it has.
    const notice = meter.wrapNotice();
    expect(notice).toContain('spent 180 tokens of the plugin\'s 200-token bound (90%)');
    expect(notice).toContain('Finish with what you have');
    expect(meter.overBudget()).toBeUndefined();
  });

  test('the run cap counts new tokens, not the cache the provider re-sent', async () => {
    // The observed turn: 2,000,055 reported tokens of which 2,000,000 are the context the provider re-sent. A cache read
    // is the conversation's size, not what the run added, so it crosses no cap (owner's decision, 2026-12-12, ALX-3855).
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 15, cachedWriteTokens: 0, cachedReadTokens: 2_000_000, totalTokens: 2_000_055 } } }] });
    const budget = new AgentRunBudget({ tokens: 500 });
    const meter = meterOf({ budget });
    const turn = await meter.runTurn(session, 'a turn whose cache reads dominate it', { field: 'definition' });
    expect(turn.stop).toBeUndefined();
    expect(budget.tokens).toBe(55);
    // The reader still sees the whole report, cache reads included.
    expect(meter.spent()).toMatchObject({ tokens: 55, totalTokens: 2_000_055, cachedReadTokens: 2_000_000 });
    // A later unit of the same run asks its prompt: 55 tokens of the cap are spent, not two million.
    expect(meterOf({ budget }).overBudget()).toBeUndefined();
  });

  test('a turn that streams text is counted live: the cap stops it before the turn ends, by estimate', async () => {
    // ACP gives no token counts until the turn ends, and this agent reports its usage only on completion: the cap must
    // be held by what the stream carries, each chunk's tokens estimated from its text (owner's decision, 2026-11-15).
    const session = await sessionOf({
      steps: [
        { say: 'word '.repeat(2_000) },
        { end: { stopReason: 'end_turn', usage: { inputTokens: 10_100, outputTokens: 0, totalTokens: 10_100 } } },
      ],
    });
    const budget = new AgentRunBudget({ tokens: 100 });
    const meter = meterOf({ budget });
    const turn = await meter.runTurn(session, 'a long answer', { field: 'definition' });
    expect(turn.result.stopReason).toBe('cancelled');
    expect(turn.stop).toMatchObject({ scope: 'run', bound: 'tokens', limit: 100 });
    expect(turn.stop?.message).toContain('by estimate');
    expect(budget.tokens).toBeGreaterThanOrEqual(100);
    expect(meter.rows()[0]?.stopped).toBe('tokens');
  });

  test('a report of cache reads alone spends no new tokens against the run cap', async () => {
    const budget = new AgentRunBudget({ tokens: 100 });
    const meter = meterOf({ budget });
    const stop = await meter.endTurn({ usage: { cachedReadTokens: 1000 } });
    expect(stop).toBeUndefined();
    expect(meter.spent().tokens).toBe(0);
    expect(meter.spent().cachedReadTokens).toBe(1000);
    expect(budget.tokens).toBe(0);
  });

  test('a unit share counts the new tokens of this attempt and of the one a retry adopts', async () => {
    const budget = new AgentRunBudget({ tokens: 400 });
    // The share counts new tokens: the provider's 80 new tokens of this turn, not the 5,000 cache reads it re-sent, and
    // the notice names what the bundled agent does with the rest of its share (ALX-3869, ALX-3871).
    const first = meterOf({ budget, unitTokenShare: 100, plugin: 'agent-fill' });
    expect(await first.endTurn({ usage: { inputTokens: 40, outputTokens: 40, cachedReadTokens: 5_000 } })).toBeUndefined();
    const notice = first.wrapNotice();
    expect(notice).toContain("80 tokens of this unit's 100-token share");
    expect(notice).toContain('madarch submit --stdin');
    expect(notice).not.toContain('fill unit finish');

    const retry = meterOf({ budget, unitTokenShare: 100, adopted: first.rows() });
    const stop = await retry.endTurn({ usage: { inputTokens: 20 } });
    expect(stop).toMatchObject({ scope: 'unit', bound: 'tokens', spent: 100, limit: 100 });
    expect(budget.tokens).toBe(100);
    expect(meterOf({ budget, unitTokenShare: 100, adopted: retry.rows() }).overBudget()).toMatchObject({ scope: 'unit' });
    expect(meterOf({ budget, unitTokenShare: 100, unit: 'independent' }).overBudget()).toBeUndefined();
  });

  test('the share is the cap divided between the planned agent units, and one unit has nothing to share', () => {
    // The observed cap was 600,000 for a plan of several agent units; a quarter each leaves three quarters for the rest,
    // and a plan of four or more shares a quarter of the cap (madarch-hud54, review ALX-3632).
    expect(unitTokenShareOf(600_000, 0)).toBeUndefined();
    expect(unitTokenShareOf(600_000, 1)).toBeUndefined();
    expect(unitTokenShareOf(600_000, 2)).toBe(300_000);
    expect(unitTokenShareOf(600_000, 3)).toBe(200_000);
    expect(unitTokenShareOf(600_000, 4)).toBe(150_000);
    expect(unitTokenShareOf(600_000, 10)).toBe(150_000);
    expect(unitTokenShareOf(3, 10)).toBe(1);
  });

  test('a unit share stops a reading turn on the answers madarch served, not on the conversation they ride in', () => {
    // The observed profile: 903,262 of 949,604 tokens came as cache reads the provider reported only when the turn ended,
    // and the turn streamed almost no text. What madarch's own answers added is the live signal — charged once each, never
    // multiplied by the context every later request re-sends (owner's decision, 2026-12-12, ALX-3855).
    const budget = new AgentRunBudget({ tokens: 100_000 });
    const meter = meterOf({ budget, unitTokenShare: 1_500 });
    meter.beginTurn({ field: 'definition' });
    expect(meter.meterSessionUpdate(toolCall('read-1'))).toBeUndefined();
    meter.meterToolAnswer(4_000);
    // One answer of 4,000 bytes is 1,000 tokens of the 1,500-token share, however many calls carry it after this one.
    expect(meter.meterSessionUpdate(toolCall('read-2'))).toBeUndefined();
    expect(meter.spent().totalTokens).toBe(1_000);
    meter.meterToolAnswer(2_000);
    const stop = meter.meterSessionUpdate(toolCall('read-3'));
    expect(stop).toMatchObject({ scope: 'unit', bound: 'tokens', limit: 1_500, estimated: true });
    expect(stop?.message).toContain('estimated from the streamed text and the answers madarch served');
    expect(stop?.message).toContain('of its 1,500-token share');
  });

  test('the context an adapter reports is kept for the trace and spends nothing', () => {
    const budget = new AgentRunBudget({ tokens: 100_000 });
    const meter = meterOf({ budget, unitTokenShare: 2_000 });
    meter.beginTurn({ field: 'definition' });
    meter.meterSessionUpdate(reported(1_500));
    // The adapter's figure says how full the window is; it is not work the run added.
    expect(meter.meterSessionUpdate(toolCall('a'))).toBeUndefined();
    expect(meter.context()).toEqual({ used: 1_500, size: 200_000 });
    expect(meter.spent().tokens).toBe(0);
  });

  test('an answer madarch served is charged once, and the calls that follow it charge nothing', () => {
    const budget = new AgentRunBudget({ tokens: 100_000 });
    const meter = meterOf({ budget, unitTokenShare: 1_500 });
    meter.beginTurn({ field: 'definition' });
    meter.meterToolAnswer(2_000);
    expect(meter.meterSessionUpdate(toolCall('one'))).toBeUndefined();
    expect(meter.meterSessionUpdate(toolCall('one', 'tool-call-update'))).toBeUndefined();
    expect(meter.spent().totalTokens).toBe(500);
    expect(meter.meterSessionUpdate(toolCall('two'))).toBeUndefined();
    expect(meter.spent().totalTokens).toBe(500);
  });

  test('an answer of a finished turn is not charged to the next one', async () => {
    const budget = new AgentRunBudget({ tokens: 100_000 });
    const meter = meterOf({ budget, unitTokenShare: 1_500 });
    await meter.endTurn({ usage: { inputTokens: 40 } });
    // The answer of the turn that just ended is read after its report: it is that turn's context, and no new material
    // this share buys (review ALX-3897).
    meter.meterToolAnswer(4_000);
    meter.beginTurn({ field: 'definition' });
    expect(meter.meterSessionUpdate(toolCall('read'))).toBeUndefined();
    expect(meter.spent().totalTokens).toBe(40);
  });

  test('a plugin other than the bundled agent is asked for what it can submit, not for a command it may not hold', () => {
    const budget = new AgentRunBudget({ tokens: 10_000 });
    const meter = meterOf({ budget, unitTokenShare: 100 });
    meter.beginTurn({ field: 'definition' });
    const stop = meter.meterSessionUpdate({ kind: 'tool-call', toolCallId: 'read', sessionUpdate: 'tool_call', at: new Date().toISOString(), raw: {} });
    expect(stop).toBeUndefined();
    meter.meterToolAnswer(1_200);
    const cut = meter.meterSessionUpdate(toolCall('read-2'));
    expect(cut?.message).toContain('Submit the facts your evidence supports now');
    expect(cut?.message).not.toContain('madarch fill finish');
  });

  test('an agent that reports no usage is a row that says so, its spend the estimate of what it streamed', async () => {
    const where = folder();
    const connection = await connectAcpAgent({ id: 'fake', command: process.execPath, args: [FAKE_AGENT, '--scenario', 'no-usage'] }, { cwd: where });
    connections.push(connection);
    await connection.initialize();
    const session = await connection.newSession({ cwd: where });
    const meter = meterOf();
    await meter.runTurn(session, 'a turn that reports nothing', { field: 'definition', model: 'sonnet' });
    const [row] = meter.rows();
    // The row says its numbers are not a report (`reported: false`), and its spend is what the streamed text estimates:
    // an agent that never reports is still counted, never a silent zero.
    expect(row).toMatchObject({ field: 'definition', model: 'sonnet', outputTokens: 0, cost: null, turns: 1, reported: false });
    expect(row?.inputTokens).toBeGreaterThan(0);
    expect(row?.totalTokens).toBe(row?.inputTokens);
  });

  test('a model the agent switches to is a row of its own', async () => {
    const session = await sessionOf({
      byPrompt: [
        { matches: 'on sonnet', steps: [{ end: { stopReason: 'end_turn', usage: USAGE } }] },
        { matches: 'on opus', steps: [{ end: { stopReason: 'end_turn', usage: { totalTokens: 2500, inputTokens: 2000, outputTokens: 500 } } }] },
      ],
    });
    const meter = meterOf();
    await meter.runTurn(session, 'a turn on sonnet', { field: 'name', model: 'sonnet' });
    await meter.runTurn(session, 'a turn on opus', { field: 'name', model: 'opus' });
    expect(meter.rows().map((row) => [row.model, row.inputTokens, row.outputTokens])).toEqual([['sonnet', 800, 200], ['opus', 1200, 300]]);
  });
});

describe('a bound the product or the fill declared stops the run', () => {
  test('the plugin\'s token bound ends the turn that crossed it, and the words name the unit and the bound', async () => {
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: { totalTokens: 5000, inputTokens: 4000, outputTokens: 1000 } } }] });
    const meter = meterOf({ bounds: { tokens: 4000 } });
    const turn = await meter.runTurn(session, 'a turn that spends past its bound', { field: 'definition' });
    expect(turn.result.stopReason).toBe('end_turn');
    expect(turn.stop).toMatchObject({ scope: 'plugin', bound: 'tokens', spent: 5000, limit: 4000 });
    expect(turn.stop?.message).toContain('AgentMeter: the plugin run glossary:doc.term spent 5,000 tokens (input, output and cache writes; cache reads are not counted) in the kind doc.term');
    expect(turn.stop?.message).toContain("past the 4,000-token bound the product's manifest declares for one run of the plugin");
    expect(meter.rows()[0]?.stopped).toBe('tokens');
  });

  test('a cost report mid-turn cancels the turn at once, and the turn ends as cancelled', async () => {
    const session = await sessionOf({ steps: [{ usage: { used: 100, size: 200_000, cost: { amount: 0.5, currency: 'USD' } } }, { wait: true }] });
    const meter = meterOf({ bounds: { cost: { amount: 0.1, currency: 'USD' } } });
    const turn = await meter.runTurn(session, 'a turn whose cost passes its bound', { field: 'definition' });
    expect(turn.result.stopReason).toBe('cancelled');
    expect(turn.stop).toMatchObject({ scope: 'plugin', bound: 'cost', spent: 0.5, limit: 0.1, currency: 'USD' });
    expect(meter.rows()[0]?.stopped).toBe('cost');
  });

  test('the fill run\'s cap is one counter its plugin runs share, and the second run stops on it', async () => {
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: USAGE } }] });
    const budget = new AgentRunBudget({ tokens: 1500 });
    const first = meterOf({ unit: 'glossary:doc.term', budget });
    const second = meterOf({ unit: 'sections:doc.term', plugin: 'sections', budget });
    expect((await first.runTurn(session, 'the first unit', {})).stop).toBeUndefined();
    const crossing = await second.runTurn(session, 'the second unit', {});
    expect(crossing.stop).toMatchObject({ scope: 'run', bound: 'tokens', spent: 2000, limit: 1500 });
    expect(crossing.stop?.message).toContain("past the 1,500-token cap the fill's settings declare for the whole run");
    expect(budget.tokens).toBe(2000);
  });

  test('a run under its bounds is not stopped and writes no stop', async () => {
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: USAGE } }] });
    const meter = meterOf({ bounds: { tokens: 4000, cost: { amount: 1, currency: 'USD' } }, budget: new AgentRunBudget({ tokens: 4000 }) });
    const turn = await meter.runTurn(session, 'a turn inside its bounds', {});
    expect(turn.stop).toBeUndefined();
    expect(meter.rows()[0]?.stopped).toBeNull();
  });
});

describe('the spend in the graph', () => {
  function row(overrides: Partial<AgentUsageRecord> = {}): AgentUsageRecord {
    return {
      run: 'fill-1', unit: 'glossary:doc.term', plugin: 'glossary', pluginVersion: '1.0.0', kind: 'doc.term', field: 'definition',
      model: 'sonnet', inputTokens: 800, outputTokens: 200, cachedWriteTokens: 50, cachedReadTokens: 4_000, totalTokens: 1000, cost: { amount: 0.02, currency: 'USD' },
      turns: 1, reported: true, stopped: null, stoppedScope: null, ...overrides,
    };
  }

  test('a kind\'s page reads every run counted, the newest runs listed with their plugin runs, fields and models', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    await writeUsageFixture(owner, [
      row({ run: 'fill-1', field: 'name', inputTokens: 100, outputTokens: 50, totalTokens: 150, cost: { amount: 0.01, currency: 'USD' } }),
      row(),
      row({ run: 'fill-2', unit: 'sections:doc.term', plugin: 'sections', pluginVersion: '2.0.0', model: null, inputTokens: 2000, outputTokens: 500, totalTokens: 2500, cost: null, reported: true, stopped: 'tokens' }),
      row({ kind: 'code.file', field: 'path' }),
    ]);
    const usage = await readKindUsage(owner, 'doc.term');
    expect(usage.kind).toBe('doc.term');
    expect(usage.total).toEqual({ inputTokens: 2900, outputTokens: 750, cachedWriteTokens: 150, cachedReadTokens: 12_000, totalTokens: 3650, cost: [{ amount: 0.03, currency: 'USD' }], runs: 2 });
    expect(usage.moreRuns).toBe(false);
    // The newest run first: it was written last.
    expect(usage.runs.map((run) => run.run)).toEqual(['fill-2', 'fill-1']);
    expect(usage.runs[0]).toMatchObject({ stopped: 'tokens', inputTokens: 2000, outputTokens: 500 });
    expect(usage.runs[0]?.rows[0]).toMatchObject({ plugin: 'sections', model: null, stopped: 'tokens' });
    expect(usage.runs[1]?.rows.map((line) => [line.plugin, line.field, line.model])).toEqual([['glossary', 'definition', 'sonnet'], ['glossary', 'name', 'sonnet']]);
    // One row per identity: writing it again replaces its numbers rather than adding a second row.
    await writeUsageFixture(owner, [row({ inputTokens: 900, totalTokens: 1100 })]);
    expect((await readKindUsage(owner, 'doc.term')).runs[0]?.rows[0]?.inputTokens).toBe(900);
  });

  test('the page lists the newest runs and says the total counts the older ones', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    for (let at = 1; at <= KIND_USAGE_RUNS + 2; at += 1) await writeUsageFixture(owner, [row({ run: `fill-${String(at).padStart(2, '0')}` })]);
    const recentReads: unknown[] = [];
    let totalsReads = 0;
    const usage = await readKindUsage(observeQueries(owner, (sql, params) => {
      if (sql.includes('count(DISTINCT run)')) totalsReads += 1;
      if (sql.includes('AS value_type')) recentReads.push(params.find(value =>
        Array.isArray(value) && value.some(entry => typeof entry === 'string' && entry.startsWith('fill-'))));
    }), 'doc.term');
    expect(usage.runs.length).toBe(KIND_USAGE_RUNS);
    expect(usage.moreRuns).toBe(true);
    expect(usage.total.runs).toBe(KIND_USAGE_RUNS + 2);
    expect(totalsReads).toBe(1);
    expect(recentReads).toEqual([usage.runs.map(run => run.run)]);
  });

  test('store preparation moves legacy spend into the graph atomically and preserves attribution', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    await createLegacyUsage(owner);
    const legacyRunUid = newUid(), legacyUnitUid = newUid();
    await owner.transaction('write', tx => putFillVertexIn(tx, 'system.run', legacyRunUid, { run_name: 'legacy-run' }));
    await owner.transaction('write', async tx => {
      for (const [unitUid, name] of [[legacyUnitUid, 'legacy-unit'], [newUid(), 'unused-plan']] as const) {
        await putFillVertexIn(tx, 'system.unit', unitUid, { plan_stage_unit_name: name, planned_at: 1001 }, [
          fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', legacyRunUid),
        ]);
      }
    });
    await owner.transaction('write', tx => tx.query(`
      INSERT INTO public.agent_usage
      SELECT 'other-run', 'unit', 'fixture', '1', 'doc.term', '',
        CASE WHEN n=0 THEN null WHEN n=1 THEN '' ELSE 'model-' || n END,
        2, 1, 0, 0, 3, null, null, 1, true, null, null, '2026-11-16T12:00:00Z'
      FROM generate_series(0, 101) AS n`));
    const modelTable = assertionValueTableName(AGENT_USAGE, 'vertex', 'model_requested');
    await owner.transaction('write', async tx => {
      await tx.query(`DROP TABLE "${modelTable}" CASCADE`);
      await tx.query("UPDATE madarch_meta.schema_stamp SET stamp = 'legacy-contract' WHERE name = 'one-graph'");
    });
    const legacyReads: string[] = [];
    const targetBatches: string[] = [];
    expect(await prepareStore(observeQueries(owner, (sql) => {
      if (/FROM public\.agent_usage old|FETCH FORWARD/u.test(sql)) legacyReads.push(sql);
      if (sql.includes('WITH requested AS MATERIALIZED')) targetBatches.push(sql);
    }))).toEqual({ reset: false });
    expect(legacyReads.filter(sql => sql.includes('FETCH FORWARD'))).toHaveLength(3);
    expect(legacyReads.every(sql => !/\bOFFSET\b/u.test(sql))).toBe(true);
    expect(targetBatches).toHaveLength(1);
    expect(targetBatches[0]).toContain('requested.unit=units.unit');
    expect(await prepareStore(owner)).toEqual({ reset: false });
    const usage = await readRunObservedUsage(owner, 'legacy-run');
    expect(usage).toMatchObject({
      inputTokens: 1800, outputTokens: 500, cachedWriteTokens: 60, cachedReadTokens: 4700, totalTokens: 7060, turns: 5,
      cost: [{ currency: 'EUR', amount: 0.123456 }, { currency: 'USD', amount: 1.765432 }],
    });
    expect(usage.rows).toMatchObject([
      { model: 'sonnet', modelRequested: null, modelConfirmed: null, modelReported: null, attempt: null, turn: null, turns: 2, stoppedScope: 'run' },
      { model: 'legacy-alt', modelRequested: null, modelConfirmed: null, modelReported: null, attempt: null, turn: null, turns: 3, stoppedScope: null },
    ]);
    const other = await readRunObservedUsage(owner, 'other-run');
    expect(other).toMatchObject({ totalTokens: 306, turns: 102 });
    expect(other.rows.filter(row => row.model === null || row.model === '')).toHaveLength(2);
    await owner.transaction('snapshot', async tx => {
      const [unit] = await readKindAssertions(tx, 'vertex', 'system.unit', [], { subjectUids: [legacyUnitUid] });
      const edges = await readKindAssertions(tx, 'edge', AGENT_USAGE_UNIT, []);
      expect(edges.map(edge => edge.to)).toEqual([unit!.id, unit!.id]);
    });
    const standing = await owner.run(tx => tx.query<{ legacy: boolean; stamp: boolean }>(`
      SELECT to_regclass('public.agent_usage') IS NOT NULL AS legacy,
        EXISTS(SELECT 1 FROM madarch_meta.schema_stamp WHERE name = 'agent-usage') AS stamp
    `));
    expect(standing.rows).toEqual([{ legacy: false, stamp: false }]);
  });

  test('usage keeps its edges and settles under a paused run without publishing product operations', async () => {
    const owner = await createTestDatabaseOwner({ authenticated: false });
    owners.push(owner);
    const declaration = { name: 'usage-turn', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
    await prepareQueueSchema(owner, { declarations: [declaration] });
    const queue = await createPgBossQueue({ owner, supervise: false });
    try {
      await queue.declare(declaration);
      await queue.enqueue({ queue: declaration.name, data: {} });
      const [job] = await queue.claim({ queue: declaration.name });
      const { contract, binding } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'usage-host-fixture'));
      const runUid = newUid(), unitUid = newUid();
      await owner.transaction('write', tx => initializeOperationScope(tx, contract, binding, runUid, unitUid));
      const readScopes = () => owner.transaction('snapshot', async tx => ({
        operations: (await readKindAssertions(tx, 'vertex', 'system.operation', [])).length,
        unit: (await readKindAssertions(tx, 'vertex', 'system.unit', ['committed_operations', 'last_progress'], { subjectUids: [unitUid] }))[0]?.values,
      }));
      const before = await readScopes();
      const host = createOperationHost({ owner, queue, job: job!, contract, capability: binding, runUid, unitUid });
      const estimate = row({ generation: 1, attempt: 1, turn: 1, inputTokens: 90, turns: 0, estimate: true, final: false });
      const final = { ...estimate, inputTokens: 32, turns: 1, estimate: false, final: true };
      const traced = openTrace({ store: folder(), runId: 'accounting' });
      try {
        await runInTrace(traced, () => host.writeAgentUsage([estimate]));
      } finally {
        closeTrace(traced);
      }
      expect(readTraceSpans(traced.file).map(span => span.name)).not.toContain('graph.dispute.reconcile');
      expect(await readScopes()).toEqual(before);
      expect((await readRunObservedUsage(owner, estimate.run)).inputTokens).toBe(90);
      await owner.transaction('write', tx => changeOperationRunState(tx, contract, binding, runUid, 'paused'));
      await host.writeAgentUsage([{ ...estimate, inputTokens: 9_999 }]);
      expect((await readRunObservedUsage(owner, estimate.run)).inputTokens).toBe(90);
      await host.writeAgentUsage([final]);
      await expect(host.execute({ key: 'product-facts', request: {} }, async () => {
        throw new Error('product facts were writable');
      })).rejects.toThrow('RUN_NOT_WRITABLE');
      expect(await readScopes()).toEqual(before);
      const usage = await readRunObservedUsage(owner, estimate.run);
      expect(usage.rows).toMatchObject([{ inputTokens: 32, turns: 1, estimate: false, final: true }]);
      await owner.transaction('snapshot', async tx => {
        const [vertex] = await readKindAssertions(tx, 'vertex', AGENT_USAGE, [], { subjectUids: [agentUsageUid(estimate)] });
        expect(vertex?.uid).toBe(agentUsageUid(final));
        const run = await readKindAssertions(tx, 'vertex', 'system.run', [], { subjectUids: [runUid] });
        const unit = await readKindAssertions(tx, 'vertex', 'system.unit', [], { subjectUids: [unitUid] });
        const ran = await readKindAssertions(tx, 'edge', AGENT_USAGE_RUN, []);
        const spent = await readKindAssertions(tx, 'edge', AGENT_USAGE_UNIT, []);
        expect(ran.map(edge => [edge.from, edge.to])).toEqual([[vertex!.id, run[0]!.id]]);
        expect(spent.map(edge => [edge.from, edge.to])).toEqual([[vertex!.id, unit[0]!.id]]);
      });
      await queue.complete(declaration.name, job!);
      await expect(host.writeAgentUsage([{ ...final, inputTokens: 999 }])).rejects.toThrow('ATTEMPT_STALE');
      expect((await readRunObservedUsage(owner, estimate.run)).inputTokens).toBe(32);
    } finally {
      await queue.stop();
    }
  });

  test('a page of runs is one statement, and each run sums only its own rows', async () => {
    const counted = await createTestDatabaseOwner();
    owners.push(counted);
    await writeUsageFixture(counted, [
      row({ run: 'fill-a', unit: 'glossary:doc.term', inputTokens: 100, outputTokens: 50, totalTokens: 150, cost: { amount: 0.01, currency: 'USD' } }),
      row({ run: 'fill-a', unit: 'sections:doc.term', plugin: 'sections', model: null, inputTokens: 200, outputTokens: 100, totalTokens: 300, cost: null }),
      row({ run: 'fill-b', inputTokens: 7, outputTokens: 3, totalTokens: 10, cost: { amount: 0.5, currency: 'EUR' } }),
    ]);
    let statements = 0;
    const owner = new Proxy(counted, {
      get(target, property, receiver) {
        const held = Reflect.get(target, property, receiver) as unknown;
        if (property === 'transaction') return (mode: 'snapshot', work: Parameters<DatabaseOwner['transaction']>[1]) =>
          target.transaction(mode, tx => work(new Proxy(tx, {
            get(executor, key, executorReceiver) {
              if (key === 'query') return (...args: Parameters<typeof executor.query>) => {
                statements += 1;
                return executor.query(...args);
              };
              return Reflect.get(executor, key, executorReceiver);
            },
          })));
        return typeof held === 'function' ? (held as (...call: unknown[]) => unknown).bind(target) : held;
      },
    }) as DatabaseOwner;
    statements = 0;
    await readRunObservedUsages(owner, ['fill-a']);
    expect(statements).toBe(1);
    statements = 0;
    const usages = await readRunObservedUsages(owner, ['fill-b', 'fill-a', 'fill-missing']);
    expect(statements).toBe(1);
    expect(usages.get('fill-a')).toMatchObject({
      run: 'fill-a', inputTokens: 300, outputTokens: 150, cachedWriteTokens: 100, cachedReadTokens: 8_000, totalTokens: 450,
      cost: [{ amount: 0.01, currency: 'USD' }], turns: 2, reported: true,
    });
    expect(usages.get('fill-a')?.rows.map((held) => held.unit)).toEqual(['glossary:doc.term', 'sections:doc.term']);
    expect(usages.get('fill-b')).toMatchObject({ inputTokens: 7, outputTokens: 3, totalTokens: 10, cost: [{ amount: 0.5, currency: 'EUR' }] });
    // A run the store holds no row for reported nothing: an absent report is not a zero the agent reported.
    expect(usages.get('fill-missing')).toEqual(noRunUsage('fill-missing'));
    expect(usages.get('fill-missing')?.reported).toBe(false);
    expect(usages.get('fill-missing')?.rows).toEqual([]);
  });

  test('one run reads the same rows the page does, and the bound that ended a row keeps whose declaration it was', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    await writeUsageFixture(owner, [row({ stopped: 'tokens', stoppedScope: 'run' }), row({ field: 'name', stopped: 'cost', stoppedScope: 'plugin' })]);
    const usage = await readRunObservedUsage(owner, 'fill-1');
    expect(usage.rows.map((held) => [held.field, held.stopped, held.stoppedScope])).toEqual([['definition', 'tokens', 'run'], ['name', 'cost', 'plugin']]);
    expect(await readRunObservedUsage(owner, 'fill-none')).toEqual(noRunUsage('fill-none'));
  });

  test('the meter writes its rows through the save callback, one row per field and model', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    const session = await sessionOf({ steps: [{ end: { stopReason: 'end_turn', usage: USAGE } }] });
    const meter = meterOf({ run: 'fill-trace', save: async (rows) => await writeUsageFixture(owner, rows) });
    await meter.runTurn(session, 'a turn', { field: 'definition', model: 'sonnet' });
    const usage = await readKindUsage(owner, 'doc.term');
    expect(usage.runs[0]?.run).toBe('fill-trace');
    expect(usage.runs[0]?.rows[0]).toMatchObject({ field: 'definition', model: 'sonnet', inputTokens: 800, outputTokens: 200 });
  });
});

describe('publishing prompt turns', () => {
  test('the open estimate coalesces chunks and the final report replaces the same turn', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    const budget = new AgentRunBudget({ tokens: 100_000 });
    let writes = 0;
    const meter = meterOf({ run: 'fill-open', budget, save: async rows => {
      writes += 1;
      await writeUsageFixture(owner, rows);
    } });
    meter.beginTurn({ field: 'definition', model: { requested: 'requested', confirmed: 'sonnet', reported: 'legacy', effective: 'sonnet' } });
    for (let at = 0; at < 400; at++) meter.meterSessionUpdate(chunk('thought', 'x'));
    await meter.flush();
    expect(writes).toBe(1);
    expect(budget.tokens).toBe(100);
    const live = await readRunObservedUsage(owner, 'fill-open');
    expect(live).toMatchObject({ inputTokens: 100, totalTokens: 100, turns: 0, reported: false });
    expect(live.rows).toMatchObject([{ generation: 1, attempt: 1, turn: 1, estimate: true, final: false }]);
    await meter.endTurn({ usage: { inputTokens: 120, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 214 } });
    await meter.flush();
    expect(writes).toBe(2);
    const settled = await readRunObservedUsage(owner, 'fill-open');
    expect(settled).toMatchObject({ inputTokens: 120, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 214, turns: 1, reported: true });
    expect(settled.rows).toMatchObject([{
      generation: 1, attempt: 1, turn: 1, estimate: false, final: true,
      model: 'sonnet', modelRequested: 'requested', modelConfirmed: 'sonnet', modelReported: 'legacy',
    }]);
    expect(budget.tokens).toBe(154);
  });

  test('delta reports keep cache buckets exclusive and context updates only contribute per-currency cost', async () => {
    const session = await sessionOf({ steps: [
      { usage: { used: 2000, size: 20_000, cost: { currency: 'USD', amount: 0.2 } } },
      { usage: { used: 5000, size: 20_000, cost: { currency: 'EUR', amount: 0.3 } } },
      { end: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10, cachedReadTokens: 40, cachedWriteTokens: 30, totalTokens: 110 } } },
    ] });
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    const budget = new AgentRunBudget({ tokens: 500 });
    const meter = meterOf({ run: 'delta', budget, save: rows => writeUsageFixture(owner, rows) });
    const accounting = { tokens: 'delta', cacheInInput: 'both' } as const;
    await meter.runTurn(session, 'first', { accounting });
    await meter.runTurn(session, 'second', { accounting });
    const usage = await readRunObservedUsage(owner, 'delta');
    expect(usage).toMatchObject({
      inputTokens: 60, outputTokens: 20, cachedReadTokens: 80, cachedWriteTokens: 60, totalTokens: 220, turns: 2,
      cost: [{ currency: 'EUR', amount: 0.3 }, { currency: 'USD', amount: 0.2 }],
    });
    expect(budget.tokens).toBe(140);
    expect(meter.context()).toEqual({ used: 5000, size: 20_000 });
  });

  test('a retry adopts earlier spend for bounds and writes only its own turn', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    const budget = new AgentRunBudget({ tokens: 100_000 });
    const save = async (rows: readonly AgentUsageRecord[]) => await writeUsageFixture(owner, rows);
    const first = meterOf({ run: 'fill-retry', budget, save });
    first.beginTurn({ field: 'definition', model: 'sonnet' });
    first.meterSessionUpdate(chunk('thought', 'x'.repeat(400)));
    await first.endTurn({});
    expect(budget.tokens).toBe(100);
    const adopted = await readAgentUsageRows(owner, 'fill-retry', 'glossary:doc.term');
    expect(adopted).toMatchObject([{ inputTokens: 100, turns: 1, reported: false, attempt: 1 }]);
    const second = meterOf({ run: 'fill-retry', attempt: 2, budget, save, adopted });
    second.beginTurn({ field: 'definition', model: 'sonnet' });
    await second.endTurn({ usage: { inputTokens: 120, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 214 } });
    const kind = await readKindUsage(owner, 'doc.term');
    expect(kind.runs[0]?.rows).toMatchObject([{ attempt: 1, turn: 1, inputTokens: 100 }, { attempt: 2, turn: 1, inputTokens: 120 }]);
    expect(kind.total).toMatchObject({ inputTokens: 220, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 314, runs: 1 });
    expect(budget.tokens).toBe(254);
  });

  test('a new meter charges only the advance in a restored ACP session from durable raw counters', async () => {
    const owner = await createTestDatabaseOwner();
    owners.push(owner);
    const run = 'restored-usage';
    const save = (rows: readonly AgentUsageRecord[]) => writeUsageFixture(owner, rows);
    const sessionOfUsage = async (total: number, cached: number, amount: number) => await sessionOf({ steps: [
      { usage: { used: total, size: 1_000, cost: { amount, currency: 'USD' } } },
      { end: { stopReason: 'end_turn', usage: { inputTokens: total, cachedReadTokens: cached, totalTokens: total } } },
    ] });
    const initial = await sessionOfUsage(100, 25, 1);
    const accounting = { tokens: 'cumulative', cacheInInput: 'read' } as const;
    await meterOf({ run, save }).runTurn(initial, 'first', { sessionId: initial.sessionId, accounting });
    const adopted = await readAgentUsageRows(owner, run, 'glossary:doc.term');
    expect(adopted).toMatchObject([{ inputTokens: 75, totalTokens: 100, acpSession: { id: initial.sessionId, tokens: { inputTokens: 100 } } }]);

    const restored = await sessionOfUsage(120, 30, 1.25);
    expect(restored.sessionId).toBe(initial.sessionId);
    const budget = new AgentRunBudget({ tokens: 130 });
    budget.spend(100);
    const resumed = meterOf({ run, save, adopted, attempt: 2, budget });
    const turn = await resumed.runTurn(restored, 'again', { sessionId: restored.sessionId, resumedSession: true, accounting });
    expect(turn.stop).toBeUndefined();
    expect(budget.tokens).toBe(115);
    const observed = await readRunObservedUsage(owner, run);
    expect(observed).toMatchObject({ totalTokens: 120, inputTokens: 90, cachedReadTokens: 30, cost: [{ currency: 'USD', amount: 1.25 }] });
    expect(observed.rows).toMatchObject([{ attempt: 1, totalTokens: 100 }, { attempt: 2, totalTokens: 20 }]);
  });

  test('the diagnostic span describes the turn and the bound that ended it', async () => {
    const session = await sessionOf({ steps: [{ usage: { used: 100, size: 200_000, cost: { amount: 0.5, currency: 'USD' } } }, { wait: true }] });
    const trace = openTrace({ store: folder(), runId: 'fill-traced' });
    const meter = meterOf({ run: 'fill-traced', bounds: { cost: { amount: 0.1, currency: 'USD' } } });
    try {
      await meter.runTurn(session, 'a turn that passes its cost bound', { field: 'definition', model: 'sonnet' });
    } finally {
      closeTrace(trace);
    }
    const usage = readTraceSpans(trace.file).filter(span => span.name === 'agent.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.attributes).toMatchObject({
      'agent.run': 'fill-traced', 'agent.unit': 'glossary:doc.term', 'agent.plugin': 'glossary', 'agent.kind': 'doc.term',
      'agent.field': 'definition', 'agent.model': 'sonnet', 'agent.cost.USD': 0.5,
      'agent.bound.stop': 'cost', 'agent.bound.scope': 'plugin', 'agent.context.used': 100, 'agent.context.size': 200_000,
    });
  });
});

describe('the bounds a product declares for its plugins', () => {
  const CONTRACT = { id: 'g', version: '1.0.0', reads: 'whole-graph', outputs: { vertices: [{ kind: 'doc.term', key: ['name'], fields: [{ name: 'name', type: 'text', meaning: 'the term', example: 'x', required: true }] }], edges: [] } };

  function product(bounds: string): { folder: string; text: string } {
    const where = folder();
    mkdirSync(join(where, 'templates'), { recursive: true });
    mkdirSync(join(where, 'madarch'), { recursive: true });
    mkdirSync(join(where, 'plugins', 'g'), { recursive: true });
    writeFileSync(join(where, 'templates', 't.liquid'), '{% block lead %}{% endblock %}\n');
    writeFileSync(join(where, 'plugins', 'g', 'contract.json'), JSON.stringify(CONTRACT));
    writeFileSync(join(where, 'madarch', 'plugins.lock'), `plugins:\n  - { id: g, version: 1.0.0, closure: ${'a'.repeat(64)}, path: plugins/g }\n`);
    const text = [
      'kinds:',
      '  doc.term:',
      '    ',
      '    source: document',
      '    terms: ["**/glossary*.md"]',
      '    semantics: term',
      '    fields:',
      '      - { name: name, type: text, binding: "g@1.name" }',
      '    key: [name]',
      '    derives-from: []',
      'plugins:',
      `  - { id: g, version: 1, path: plugins/g, inputs: [doc.term], outputs: [doc.term], closure: [plugins/g/contract.json]${bounds} }`,
      '',
    ].join('\n');
    return { folder: where, text };
  }

  test('a plugin\'s declared token, cost and time bounds are read as its own, with no finding', () => {
    const { folder: where, text } = product(', bounds: { tokens: 200000, cost: { amount: 1.50, currency: USD }, minutes: 45 }');
    const read = parseKinds(text, 'madarch/catalog.yaml', where);
    expect(read.findings).toEqual([]);
    expect(read.plugins?.get('g')?.bounds).toEqual({ tokens: 200_000, cost: { amount: 1.5, currency: 'USD' }, minutes: 45 });
  });

  test('a bound the engine cannot hold a run to is the manifest\'s error, named with its line, and no plugin is loaded with it', () => {
    const cases: readonly [string, string][] = [
      [', bounds: { tokens: 0 }', '"bounds.tokens" is the most tokens one run may spend'],
      [', bounds: { tokens: 1.5 }', '"bounds.tokens" is the most tokens one run may spend'],
      [', bounds: { cost: { amount: 0, currency: USD } }', '"bounds.cost" is { amount: <a positive number>, currency: <the unit the agent reports> }'],
      [', bounds: { cost: { amount: 1 } }', '"bounds.cost" is'],
      [', bounds: { tokens: 10, mood: yes }', '"mood" is not a bound'],
      [', bounds: { minutes: 0 }', '"bounds.minutes" is the most wall-clock minutes one agent unit may take'],
      [', bounds: {}', '"bounds" declares no bound'],
      [', bounds: 7', '"bounds" is { tokens: <whole number>'],
    ];
    for (const [bounds, message] of cases) {
      const { folder: where, text } = product(bounds);
      const read = parseKinds(text, 'madarch/catalog.yaml', where);
      expect(read.findings.map((finding) => finding.message).join('\n'), bounds).toContain(message);
      expect(read.findings.every((finding) => finding.line > 0), bounds).toBe(true);
      expect(read.findings.some((finding) => finding.file === 'madarch/catalog.yaml'), bounds).toBe(true);
    }
  });
});
