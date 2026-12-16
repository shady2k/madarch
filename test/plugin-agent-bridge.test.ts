import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AcpSession, ConnectAcpOptions } from '../src/fill/acp.js';
import { PluginAgentBridge, type PluginAgentOptions } from '../src/plugin/agent.js';
import type { AgentSubmissionView } from '../src/fill/agent-submit.js';
import { AgentMeter, AgentRunBudget } from '../src/fill/agent-meter.js';
import type { PluginContractDeclaration, PluginEntityRef } from '../src/plugin/protocol.js';
import { TurnBreaker } from '../src/fill/turn-breaker.js';

const outputs: PluginContractDeclaration = { vertices: [{ kind: 'summary', key: ['id'], fields: [{ name: 'title', type: 'text' as const, required: false, meaning: 'title', example: 'A' }] }], edges: [] };
const content = 'first\nsecond';
const evidenceTarget = { kind: 'fixture.evidence', key: { digest: createHash('sha256').update(content).digest('hex') } };
const graph = {
  files: async (): Promise<readonly PluginEntityRef[]> => [{ kind: 'code.file', key: { path: 'orphan.md' } }, { kind: 'code.file', key: { path: 'unbound.md' }, keyEdges: {} }, { kind: 'code.file', key: { path: 'docs/a.md' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'repo' } } } }, { kind: 'code.file', key: { path: 'private/b.md' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'repo' } } } }],
  value: async (kind: string, key: PluginEntityRef['key'], field: string) => kind === 'fixture.evidence' ? (key['digest'] === evidenceTarget.key.digest ? content : null) : field === 'blob' ? `blob-${String(key['path'])}` : null,
};
/** The one blob read the host answers: a file's text, by blob id and line range. */
const readFile = async (request: { readonly repository: string; readonly blob: string; readonly from?: number; readonly limit?: number }): Promise<string> => {
  const lines = ['first', 'second'];
  if (request.blob !== 'blob-docs/a.md') throw new Error(`no text for ${request.blob}`);
  const from = (request.from ?? 1) - 1;
  return lines.slice(from, request.limit === undefined ? undefined : from + request.limit).join('\n');
};
const result: Awaited<ReturnType<PluginAgentBridge['run']>> = { unitId: 'ignored', vertices: [{ kind: 'summary', key: { id: 'a' }, values: { title: 'A' }, evidence: { target: evidenceTarget, path: 'docs/a.md', lineStart: 1, lineEnd: 2 } }], end: { state: 'complete' } };
/** What the host holds from the scripted turn's submission. */
function viewOf(answer: unknown): AgentSubmissionView {
  const held = (answer ?? {}) as { vertices?: AgentSubmissionView['vertices']; edges?: AgentSubmissionView['edges']; removals?: AgentSubmissionView['removals']; problems?: AgentSubmissionView['problems']; end?: AgentSubmissionView['end'] };
  return { vertices: held.vertices ?? [], edges: held.edges ?? [], removals: held.removals ?? [], problems: held.problems ?? [], end: held.end, dropped: [] };
}

function setup(
  turn: (options: ConnectAcpOptions, signal?: AbortSignal) => Promise<unknown>,
  extra: Partial<PluginAgentOptions> = {},
  part: Partial<ConstructorParameters<typeof PluginAgentBridge>[0]> = { acpReadFiles: true },
) {
  const state = { opened: 0, closed: 0, frozen: 0, thawed: 0, fileLists: 0 };
  let produced: unknown;
  const submission = (): AgentSubmissionView => viewOf(produced);
  const bridge = new PluginAgentBridge({ prompt: 'extract', roots: ['repo/docs'], writeRoots: [], ...part }, {
    adapter: { id: 'fake', command: 'fake', env: { SECRET: 'must not pass' } }, readFile,
    evidenceContracts: [{ name: 'fixture.evidence', evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } }],
    readSubmission: () => submission(), ...extra,
    connect: async (spec, options) => {
      state.opened++;
      expect(spec.env).toEqual({ SECRET: 'must not pass' });
      const expectedEnv = extra.runEndpoint === undefined ? extra.environment : {
        ...extra.environment, MADARCH_API_URL: extra.runEndpoint.url, MADARCH_RUN_TOKEN: extra.runEndpoint.token,
        MADARCH_RUN_ID: extra.runEndpoint.runId, MADARCH_UNIT_ID: extra.runEndpoint.unitId,
      };
      expect(options.env).toEqual(expectedEnv);
      expect(options.exactEnv).toBe(extra.runEndpoint === undefined ? undefined : true);
      const session: AcpSession = {
        sessionId: 'session', model: 'fake-model', configOptions: [], models: null, modes: null,
        modelState: () => ({ requested: null, confirmed: 'fake-model', reported: 'fake-model', effective: 'fake-model' }),
        setConfigOption: async () => { throw new Error('No fixture config options'); },
        setModel: async () => { throw new Error('No fixture models'); },
        cancel: async () => undefined, running: () => false,
        usage: () => ({ reported: false, turns: 1, reports: 0 }),
        prompt: async (_text: string, opts?: { signal?: AbortSignal }) => {
          produced = await turn(options, opts?.signal);
          // The chat text is incidental. The bridge reads the structured submission.
          return { usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 }, stopReason: 'end_turn', text: 'the facts of this turn were submitted', updates: [] };
        },
      };
      return { spec, executable: '/fixture', stderr: () => '', closed: new Promise<void>(() => undefined), initialize: async () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }), newSession: async () => session, close: async () => { state.closed++; }, freeze: () => { state.frozen++; }, thaw: () => { state.thawed++; } };
    },
  }, {
    ...graph,
    files: async () => {
      state.fileLists++;
      return await graph.files();
    },
  }, outputs);
  return { bridge, state };
}

describe('plugin agent graph bridge', () => {
  test('one run cap counts scripted turns from different plugin agents, and the answer produced under it stands', async () => {
    const budget = new AgentRunBudget({ tokens: 150 });
    const make = (plugin: string) => new AgentMeter({ run: 'fill', unit: plugin, plugin, pluginVersion: '1', kind: 'summary', budget });
    const first = make('first');
    const second = make('second');
    await setup(async () => result, { meter: first }).bridge.run('first', {});
    // The second turn crosses the shared cap while it works: the owner's rule keeps what the agent produced, and the
    // meter states that the run's cap stopped it (owner's decision, 2026-11-15).
    const kept = await setup(async () => result, { meter: second }).bridge.run('second', {});
    expect(kept.vertices).toHaveLength(1);
    expect(budget.tokens).toBe(200);
    expect(second.stop()?.scope).toBe('run');
  });
  test('meters the real prompt with host-owned kind and model, and states the unit bound it crossed', async () => {
    const meter = new AgentMeter({ run: 'fill', unit: 'unit', plugin: 'extract', pluginVersion: '1', kind: 'summary', bounds: { tokens: 90 } });
    const { bridge, state } = setup(async () => result, { meter });
    // A turn admitted under the bound keeps its answer even if it crosses the bound.
    // Once the meter is over the bound, it refuses another run before it opens an ACP connection.
    const kept = await bridge.run('unit', { kind: 'made-up', field: 'title' });
    expect(kept.vertices).toHaveLength(1);
    expect(meter.rows()).toMatchObject([{ kind: 'summary', field: '', model: 'fake-model', inputTokens: 80, outputTokens: 20, totalTokens: 100, turns: 1, stopped: 'tokens' }]);
    await expect(bridge.run('unit', {})).rejects.toThrow('100 tokens');
    expect(state.opened).toBe(1);
    expect(state.closed).toBe(1);
  });

  test('meters a submission the contract cannot take before refusing it, and does not replace its error', async () => {
    const meter = new AgentMeter({ run: 'fill', unit: 'unit', plugin: 'extract', pluginVersion: '1', kind: 'summary' });
    const { bridge } = setup(async () => ({ ...result, vertices: [{ ...result.vertices![0], kind: 'other' }] }), { meter });
    // The contract's words are the unit's failure, and its spend is still counted: a refusal of the answer is no
    // reason to forget what the turn cost.
    const failure = await bridge.run('unit', {}).then(() => null, (error: Error) => error);
    expect(failure?.message).toContain('declares');
    expect(meter.rows()[0]).toMatchObject({ totalTokens: 100, turns: 1, stopped: null });
  });

  test('new agent sessions count their full usage even when their reports have the same total', async () => {
    const meter = new AgentMeter({ run: 'fill', unit: 'unit', plugin: 'extract', pluginVersion: '1', kind: 'summary' });
    const { bridge } = setup(async () => result, { meter });
    await bridge.run('unit', {});
    await bridge.run('unit', {});
    expect(meter.rows()).toMatchObject([
      { attempt: 1, turn: 1, totalTokens: 100, turns: 1 },
      { attempt: 1, turn: 2, totalTokens: 100, turns: 1 },
    ]);
  });

  test('a turn with no submission fails in words that name the source file, never the bundle', async () => {
    // A packaged binary's `import.meta.url` is `/$bunfs/root/madarch-linux-x64` (madarch-64o5.200), and this failure is
    // what the run's journal and the Logs page show the owner: the source the failure stands at, then its words. The
    // chat text supplies neither facts nor a coverage marker.
    const { bridge } = setup(async () => ({ nothing: true }), { readSubmission: () => undefined });
    const failure = await bridge.run('unit', {}).then(() => null, (error: Error) => error);
    expect(failure?.message).toBe('src/plugin/agent.ts:1: this host gives the unit no submission, so no answer of its agent can be taken');
    expect(failure?.message).not.toContain('bunfs');
    const empty = setup(async () => ({}));
    await expect(empty.bridge.run('unit', {})).rejects.toThrow('src/plugin/agent.ts:1: the agent submitted no facts and no result status');
  });

  test('keeps admitted facts with partial coverage when the agent sends no final marker', async () => {
    const { bridge } = setup(async () => ({ vertices: result.vertices }));
    const kept = await bridge.run('unit', {});
    expect(kept.vertices).toEqual(result.vertices);
    expect(kept.end).toEqual({ state: 'partial', cause: 'The agent did not submit a coverage marker.' });
  });

  test('retains failed prompt errors and counts the attempted turn', async () => {
    const meter = new AgentMeter({ run: 'fill', unit: 'unit', plugin: 'extract', pluginVersion: '1', kind: 'summary' });
    const failure = new Error('adapter disconnected');
    const { bridge } = setup(async () => { throw failure; }, { meter });
    await expect(bridge.run('unit', {})).rejects.toBe(failure);
    expect(meter.rows()[0]).toMatchObject({ totalTokens: 0, turns: 1, reported: false });
  });

  test('reads only allowed graph files, validates output and keeps credentials host-side', async () => {
    const { bridge, state } = setup(async (options) => {
      expect(await options.files!.readTextFile!({ sessionId: 'session', path: '/repo/docs/a.md', line: 2, limit: 1 })).toEqual({ content: 'second' });
      await expect(options.files!.readTextFile!({ sessionId: 'session', path: '/repo/private/b.md' })).rejects.toThrow('denied');
      await expect(options.files!.readTextFile!({ sessionId: 'session', path: '/repo/docs/../private/b.md' })).rejects.toThrow('non-canonical');
      await expect(options.files!.readTextFile!({ sessionId: 'other', path: '/repo/docs/a.md' })).rejects.toThrow('active');
      return result;
    }, { environment: { TOKEN: 'allowed' } });
    expect((await bridge.run('unit', {})).unitId).toBe('unit');
    expect(state.closed).toBe(1);
  });

  test('starts a sandboxed fill with an empty directory and supplies its endpoint in the environment', async () => {
    const workspaceGuide = 'Read the graph with madarch graph.';
    const runEndpoint = { url: 'http://127.0.0.1:1', token: 'fixture', runId: 'run', unitId: 'unit' };
    const { bridge } = setup(async (options) => {
      expect(readdirSync(options.cwd)).toEqual([]);
      expect(options.fillSandbox).toBe(true);
      expect(options.env).toMatchObject({ MADARCH_API_URL: runEndpoint.url, MADARCH_RUN_TOKEN: runEndpoint.token });
      return { end: { state: 'complete' } };
    }, { workspaceGuide, runEndpoint }, {});
    await bridge.run('unit', { kind: 'unique-fixture-kind' });
  });

  test('omitting acpReadFiles skips the graph file listing and provides no ACP file handlers', async () => {
    const { bridge, state } = setup(async (options) => {
      expect(options.files).toBeUndefined();
      return { end: { state: 'complete' } };
    }, {}, {});
    expect((await bridge.run('unit', {})).end).toEqual({ state: 'complete' });
    expect(state.fileLists).toBe(0);
  });

  test('accepts dot, slash, trailing-slash, exact-file and union roots; empty roots deny', async () => {
    for (const roots of [['.'], ['/'], ['repo/docs/'], ['repo/docs/a.md'], ['repo/private', 'repo/docs']]) {
      const { bridge } = setup(async (options) => {
        expect(await options.files!.readTextFile!({ sessionId: 'session', path: '/repo/docs/a.md' })).toEqual({ content: 'first\nsecond' });
        return result;
      }, {}, { acpReadFiles: true, roots });
      await bridge.run('unit', {});
    }
    const { bridge } = setup(async (options) => {
      await expect(options.files!.readTextFile!({ sessionId: 'session', path: '/repo/docs/a.md' })).rejects.toThrow('denied');
      return { end: { state: 'complete' } };
    }, {}, { acpReadFiles: true, roots: [] });
    await bridge.run('empty', {});
  });

  test('the agent gets no workspace and no write handler: an empty folder, its file read and nothing else', async () => {
    // Owner's rule (2026-11-15; decision 0038): the agent runs with no workspace, writes nothing and runs no shell. Its
    // one file read is a blob the graph names; a path that is no graph file, a write and a terminal ask are refused.
    let seen: ConnectAcpOptions | undefined;
    const { bridge } = setup(async (options) => {
      seen = options;
      expect(options.files!.writeTextFile).toBeUndefined();
      await expect(options.files!.readTextFile!({ sessionId: 'session', path: '/etc/hostname' })).rejects.toThrow('denied');
      return result;
    });
    await bridge.run('unit', {});
    const workspace = seen!.cwd;
    expect(workspace!.startsWith(tmpdir())).toBe(true);
    expect(existsSync(workspace!)).toBe(false);
  });

  test('propagates pause, resume and cancellation to a held agent turn', async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const { bridge, state } = setup(async (_options, signal) => {
      started();
      await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }));
      return undefined;
    });
    const pending = bridge.run('unit', {});
    await ready;
    bridge.pause(); bridge.resume();
    expect(state.frozen).toBe(1); expect(state.thawed).toBe(1);
    const refused = pending.catch((error: Error) => error);
    await bridge.close();
    expect((await refused as Error).message).toContain('cancelled');
    await expect(bridge.run('again', {})).rejects.toThrow('closed');
  });

  test('cancellation preserves a fact admitted before the turn stopped', async () => {
    let admitted = viewOf(undefined);
    let ready!: () => void;
    const held = new Promise<void>(resolve => { ready = resolve; });
    const { bridge } = setup(async (_options, signal) => {
      admitted = viewOf({ vertices: result.vertices });
      ready();
      await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }));
    }, { readSubmission: () => admitted });
    const pending = bridge.run('unit', {});
    await held;
    await bridge.close();
    const kept = await pending;
    expect(kept.vertices).toEqual(result.vertices);
    expect(kept.end.state).toBe('partial');
  });
});

describe('a bound keeps its typed reason across the plugin protocol (review ALX-2214)', () => {
  /** The typed reason a run ends with, or a failure saying it did not refuse at all. */
  const refusal = async (run: () => Promise<unknown>): Promise<{ readonly bound?: string; readonly message?: string }> => {
    try {
      await run();
    } catch (error) {
      return error as { readonly bound?: string; readonly message?: string };
    }
    throw new Error('the turn did not refuse');
  };

  test('a turn cut by the run\'s spend bound ends as a pause, not as a loop or a retryable failure', async () => {
    const breaker = new TurnBreaker({ calls: 10, idleCalls: 10, repeatedFailures: 3 });
    breaker.cut('budget-pause', 'the run spent its pause threshold');
    const { bridge } = setup(async () => result, { breaker });
    const stop = await refusal(async () => await bridge.run('unit', {}));
    expect(stop.bound).toBe('pause');
    expect(stop.message).toContain('the run spent its pause threshold');
  });

  test('an answer the engine cannot take ends as a typed answer, so the unit is never retried', async () => {
    const { bridge } = setup(async () => 'not json');
    const stop = await refusal(async () => await bridge.run('unit', {}));
    expect(stop.bound).toBe('answer');
  });
});
