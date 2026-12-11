/**
 * The record of an agent unit's whole exchange (madarch-64o5.88): madarch keeps what it handed the agent, every step it
 * streamed, the files it opened, the answer, the tokens and the time, beside the run's trace — bounded, and never a
 * secret of the adapter's environment.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentExchangeRecorder, MAX_STEPS, agentExchangeFile, agentExchangeFolder, readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { recordTextRead } from '../src/fill/agent-graph.js';
import { connectAcpAgent, type AcpConnection, type AcpAgentSpec, type AcpSession, type ConnectAcpOptions } from '../src/fill/acp.js';
import { PluginAgentBridge, type PluginAgentOptions } from '../src/plugin/agent.js';
import type { PluginUnitResult } from '../src/plugin/protocol.js';

const roots: string[] = [];
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-exchange-'));
  roots.push(root);
  return root;
}
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const outputs = { vertices: [{ kind: 'summary', key: ['id'], fields: [{ name: 'title', type: 'text' as const, required: false, meaning: 'title', example: 'A' }] }], edges: [] };
// A file's text is read by the blob the graph names (decision 0037): the graph holds the blob id, and the host's own
// read answers its text, as the page and the plugin share one read path.
const content = 'first\nsecond';
const snapshot = { kind: 'content-snapshot', key: { digest: createHash('sha256').update(content).digest('hex') } };
const graph = {
  files: async () => [{ kind: 'code.file', key: { path: 'docs/a.md' }, keyEdges: { 'code.file-repository': { kind: 'repository', key: { name: 'repo' } } } }],
  value: async (kind: string) => kind === snapshot.kind ? content : 'blob-1',
};
const result = { vertices: [{ kind: 'summary', key: { id: 'a' }, values: { title: 'A' }, evidence: { target: snapshot, path: 'docs/a.md', lineStart: 1, lineEnd: 2 } }], end: { state: 'complete' as const } };
const message = 'Submitted the summary.';

/** A connection whose one session streams a thought, a tool call and a message, and reads one graph file. */
function scripted(): (spec: AcpAgentSpec, options: ConnectAcpOptions) => Promise<AcpConnection> {
  return async (spec, options) => {
    const session = {
      sessionId: 'session-1', model: 'fixture-model', configOptions: [], models: null,
      modelState: () => ({ requested: null, confirmed: 'fixture-model', reported: 'fixture-model', effective: 'fixture-model' }),
      usage: () => ({ reported: true, turns: 1, reports: 1, inputTokens: 80, outputTokens: 20, totalTokens: 100, context: { used: 1200, size: 200_000 } }),
      prompt: async () => {
        const at = new Date().toISOString();
        options.onUpdate?.({ at, kind: 'thought', sessionUpdate: 'agent_thought_chunk', text: 'reading the document', raw: {} });
        options.onUpdate?.({ at, kind: 'tool-call', sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read docs/a.md', status: 'completed', toolKind: 'read', raw: { locations: [{ path: '/repo/docs/a.md' }], rawInput: { private: 'raw-tool-input' }, rawOutput: { private: 'raw-tool-output' } } });
        await options.files!.readTextFile!({ sessionId: 'session-1', path: '/repo/docs/a.md' });
        options.onUpdate?.({ at, kind: 'message', sessionUpdate: 'agent_message_chunk', text: message, raw: {} });
        return { stopReason: 'end_turn', text: message, updates: [] };
      },
    } as unknown as AcpSession;
    return {
      spec,
      executable: '/fixture/agent',
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }),
      newSession: async () => session,
      stderr: () => '',
      close: async () => undefined,
      closed: new Promise<void>(() => undefined),
    } as unknown as AcpConnection;
  };
}

describe('the agent unit exchange', () => {
  test('a session refusal names the adapter and requested model and preserves the RPC diagnostic', async () => {
    const traces = scratch();
    const fixture = join(import.meta.dir, 'fixtures/acp-fake-agent/acp-fake-agent.ts');
    const bridge = new PluginAgentBridge({ prompt: 'Fill the summary.', roots: [] }, {
      adapter: { id: 'fixture-acp', command: process.execPath, args: [fixture, '--scenario', 'refuse-session'] },
      preferences: { model: 'fixture-model' },
      exchange: { run: 'refused-session', traces },
      connect: connectAcpAgent,
    }, graph, outputs);
    try {
      await expect(bridge.run('agent-fill:summary', {})).rejects.toThrow(
        'Could not open an ACP session with fixture-acp for model "fixture-model". Check the adapter model and sign-in settings, then retry.',
      );
      expect(readRunAgentExchanges(traces, 'refused-session').units).toMatchObject([{
        unit: 'agent-fill:summary', agent: 'fixture-acp', session: null, steps: [], state: 'failed',
        failure: expect.stringContaining('Internal error (protocol error -32603). Adapter details: The provider does not list this model'),
      }]);
    } finally {
      await bridge.close();
    }
  });

  test('one unit records what it was given, did, opened and returned, and never the adapter environment', async () => {
    const traces = join(scratch(), 'traces');
    const bridge = new PluginAgentBridge({ prompt: 'Fill the kind from the documents.', acpReadFiles: true, roots: ['repo/docs'] }, {
      adapter: { id: 'fixture-agent', command: 'fixture', env: { API_TOKEN: 'secret-token-123' } },
      environment: { API_TOKEN: 'secret-token-123' },
      readFile: async () => content,
      evidenceContracts: [{ name: snapshot.kind, evidence: { immutable: true, contentField: 'content', digestField: 'digest', digestAlgorithm: 'sha256' } }],
      exchange: { run: 'fill-1', traces },
      readSubmission: () => ({ ...result, edges: [], removals: [], problems: [], dropped: [] }),
      connect: scripted(),
    } as PluginAgentOptions, graph, outputs);
    const answer = await bridge.run('agent-fill:summary', { kind: 'summary', fields: ['title'] });
    expect((answer as PluginUnitResult).end).toEqual({ state: 'complete' });

    const read = readRunAgentExchanges(traces, 'fill-1');
    expect(read.problems).toEqual([]);
    expect(read.units).toHaveLength(1);
    const unit = read.units[0]!;
    expect(unit).toMatchObject({
      schema: 'madarch.agent-exchange@1', run: 'fill-1', unit: 'agent-fill:summary', agent: 'fixture-agent',
      model: 'fixture-model', session: 'session-1', state: 'turned', stop: 'end_turn', failure: null,
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100, turns: 1, reported: true, context: { used: 1200, size: 200000 } },
      returned: { text: message },
      opened: [{ repository: 'repo', path: 'docs/a.md', bytes: 12 }],
    });
    expect(unit.durationMs).toBeGreaterThanOrEqual(0);
    // What it was given: the prompt as sent, the task object and the files it could open.
    expect(unit.given.prompt).toContain('Fill the kind from the documents.');
    expect(unit.given.prompt).not.toContain('repo/docs/a.md');
    expect(unit.given.prompt).toContain('Task: {"kind":"summary","fields":["title"]}');
    expect(unit.given.task).toEqual({ kind: 'summary', fields: ['title'] });
    expect(unit.given.files).toEqual(['repo/docs/a.md']);
    expect(unit.given.filesTotal).toBe(1);
    expect(unit.steps.map((step) => step.kind)).toEqual(['tool-call', 'message']);
    expect(unit.steps[0]).toMatchObject({ title: 'Read docs/a.md', tool: 'read', status: 'completed', path: '/repo/docs/a.md' });
    expect(unit.steps[1]?.text).toBe(message);
    // The file madarch wrote says the same, and no value the adapter was started with is in it.
    const file = readFileSync(agentExchangeFile(agentExchangeFolder(traces, 'fill-1'), 'agent-fill:summary'), 'utf8');
    expect(JSON.parse(file)).toEqual(unit as unknown as Record<string, unknown>);
    expect(file).not.toContain('secret-token-123');
    expect(file).not.toContain('raw-tool-');
    expect(file).not.toContain('reading the document');
  });

  test('the prompt, the steps and the answer are cut at the record bounds and the cut is said', () => {
    const traces = scratch();
    const recorder = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-2'), run: 'fill-2', unit: 'agent-fill:summary', agent: 'fixture' });
    recorder.setGiven({ prompt: 'p'.repeat(200_000), task: { kind: 'summary' }, files: [] });
    const at = new Date().toISOString();
    // Tool calls are one step each, so the bound is reached: consecutive message chunks are one step (see the merge case).
    for (let step = 0; step < MAX_STEPS + 10; step += 1) recorder.step({ at, kind: 'tool-call', sessionUpdate: 'tool_call', toolCallId: `call-${String(step)}`, title: `Read ${String(step)}`, status: 'completed', toolKind: 'read', raw: {} });
    recorder.answer('a'.repeat(20_000), 'end_turn');
    recorder.finish();
    const unit = readRunAgentExchanges(traces, 'fill-2').units[0]!;
    expect(unit.given.cut).toBe(true);
    expect(unit.given.bytes).toBe(200_000);
    expect(unit.given.prompt.length).toBeLessThan(200_000);
    expect(unit.steps.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(unit.stepsDropped).toBeGreaterThanOrEqual(10);
    expect(unit.returned?.cut).toBe(true);
    expect(unit.returned?.bytes).toBe(20_000);
  });

  test('a unit that failed keeps why it failed, and a folder that is not there reads as no exchange', () => {
    const traces = scratch();
    const recorder = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-3'), run: 'fill-3', unit: 'agent-fill:desk', agent: 'fixture' });
    recorder.setGiven({ prompt: 'work', task: null, files: [] });
    recorder.failed(new Error('src/plugin/agent.ts:1: the agent ended with cancelled'));
    recorder.finish();
    const unit = readRunAgentExchanges(traces, 'fill-3').units[0]!;
    expect(unit.state).toBe('failed');
    expect(unit.failure).toContain('the agent ended with cancelled');
    expect(readRunAgentExchanges(traces, 'fill-unknown')).toEqual({ units: [], problems: [] });
  });

  test('a record file that is not one is reported, and every other record still reads', () => {
    const traces = scratch();
    const folder = agentExchangeFolder(traces, 'fill-4');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'broken.json'), '{"schema":"other"}\n');
    const recorder = new AgentExchangeRecorder({ folder, run: 'fill-4', unit: 'agent-fill:summary', agent: 'fixture' });
    recorder.finish();
    const read = readRunAgentExchanges(traces, 'fill-4');
    expect(read.units).toHaveLength(1);
    expect(read.problems).toHaveLength(1);
    expect(read.problems[0]).toContain('broken.json');
  });
});

describe('the exchange records what the agent actually read and wrote', () => {
  test('ALX-3124: consecutive streaming chunks of one message are one step, not a card per token', () => {
    const traces = scratch();
    const recorder = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-5'), run: 'fill-5', unit: 'agent-fill:doc.term', agent: 'fixture' });
    recorder.setGiven({ prompt: 'work', task: null, files: [] });
    const at = new Date().toISOString();
    for (const chunk of ['I', "'ll", ' inspect', ' the', ' graph', ' schema', ' first']) {
      recorder.step({ at, kind: 'message', sessionUpdate: 'agent_message_chunk', text: chunk, raw: {} });
    }
    // A tool call ends the message: the next chunks are a message of their own.
    recorder.step({ at, kind: 'tool-call', sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'graph_schema', status: 'completed', toolKind: 'other', raw: {} });
    recorder.step({ at, kind: 'message', sessionUpdate: 'agent_message_chunk', text: 'Now the terms.', raw: {} });
    recorder.answer('done', 'end_turn');
    recorder.finish();
    const unit = readRunAgentExchanges(traces, 'fill-5').units[0]!;
    expect(unit.steps.map((step) => step.kind)).toEqual(['message', 'tool-call', 'message']);
    expect(unit.steps[0]?.text).toBe("I'll inspect the graph schema first");
    expect(unit.steps[0]?.cut).toBe(false);
    expect(unit.steps[1]?.title).toBe('graph_schema');
    expect(unit.steps[2]?.text).toBe('Now the terms.');
  });

  test('ALX-3124: a merged message stops at the step bound and says it was cut', () => {
    const traces = scratch();
    const recorder = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-6'), run: 'fill-6', unit: 'agent-fill:doc.term', agent: 'fixture' });
    recorder.setGiven({ prompt: 'work', task: null, files: [] });
    const at = new Date().toISOString();
    for (let chunk = 0; chunk < 40; chunk += 1) recorder.step({ at, kind: 'message', sessionUpdate: 'agent_message_chunk', text: 'x'.repeat(200), raw: {} });
    recorder.answer('done', 'end_turn');
    recorder.finish();
    const unit = readRunAgentExchanges(traces, 'fill-6').units[0]!;
    expect(unit.steps).toHaveLength(1);
    expect(unit.steps[0]?.cut).toBe(true);
    expect(unit.steps[0]?.bytes).toBe(8_000);
    expect((unit.steps[0]?.text ?? '').length).toBe(4_000);
  });

  test('ALX-3124: a read through graph text is recorded beside the files the agent opened', () => {
    const traces = scratch();
    const recorder = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-7'), run: 'fill-7', unit: 'agent-fill:doc.term', agent: 'fixture' });
    recorder.setGiven({ prompt: 'work', task: null, files: [] });
    recorder.fileOpen({ repository: 'repo', path: 'docs/a.md', line: 1, limit: 2, bytes: 12 });
    recorder.fileOpen({ graph: { kind: 'doc.page', key: '{"path":"docs/b.md"}', field: 'content' }, line: 1, limit: 40, bytes: 900 });
    recorder.answer('done', 'end_turn');
    recorder.finish();
    const unit = readRunAgentExchanges(traces, 'fill-7').units[0]!;
    expect(unit.opened).toEqual([
      { at: expect.any(String), repository: 'repo', path: 'docs/a.md', line: 1, limit: 2, bytes: 12 },
      { at: expect.any(String), graph: { kind: 'doc.page', key: '{"path":"docs/b.md"}', field: 'content' }, line: 1, limit: 40, bytes: 900 },
    ]);
  });
});

describe('a graph text read reaches the exchange', () => {
  test('ALX-3124: graph text is told with its entity, field, range and bytes, and no other tool is', () => {
    const told: unknown[] = [];
    const tell = (read: unknown) => { told.push(read); };
    const uid = '155f9750-6f70-440f-97c3-950256355101';
    recordTextRead(tell, 'read_text', { data: {
      ref: { uid }, kind: 'doc.page', label: 'A page', field: 'content',
      range: { lineStart: 3, lineEnd: 9 }, text: 'one\ntwo',
    } });
    recordTextRead(tell, 'search_entities', { data: { total: 0, hits: [] } });
    recordTextRead(tell, 'read_text', { error: { message: 'refused' } });
    expect(told).toEqual([{ kind: 'doc.page', key: uid, label: 'A page', field: 'content', lineStart: 3, lineEnd: 9, bytes: 7 }]);
  });
});
