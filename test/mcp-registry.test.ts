/**
 * One registry owns every engine MCP tool definition (decision 0042, T0): the fill's profile, the product profile
 * `madarch mcp` publishes and the verdict judge's batch-only profile. The lists a transport serves are the registry's
 * own, dispatch is registered by tool name there, and `initialize`'s instructions are derived from the same
 * definitions, so a session can never offer one list and dispatch another.
 */
import { expect, test } from 'bun:test';
import type { AgentGraphSource } from '../src/graph/agent-reads.js';
import type { GraphContract } from '../src/graph/contract.js';
import { startAgentGraphMcp } from '../src/fill/agent-graph.js';
import { productSession } from '../src/mcp/authored.js';
import { AGENT_GRAPH_TOOLS, OPEN_QUESTION_TOOL, SUBMIT_RESULT_TOOL } from '../src/mcp/registry/fill.js';
import { VERDICT_TOOL } from '../src/mcp/verdicts.js';
import { fillProfile, productProfile, verdictsProfile } from '../src/mcp/registry.js';
import type { McpToolDefinition, UnitToolAnswer } from '../src/mcp/types.js';

type AgentGraphServerOptions = NonNullable<Parameters<typeof startAgentGraphMcp>[1]>;

const answered = (answer: unknown): Promise<UnitToolAnswer> => Promise.resolve({ answer, isError: false });

const contract: GraphContract = {
  vertex: [
    { name: 'sample', table: 'k_sample', capability: 'test', key: ['name'], fields: [{ name: 'name', type: 'text' }, { name: 'count', type: 'integer' }, { name: 'optional', type: 'boolean', nullable: true }] },
    { name: 'link', table: 'k_link', capability: 'test', key: [], keyEdges: [{ role: 'target', edge: 'link.target', direction: 'from', onDelete: 'restrict' }], fields: [] },
    { name: 'note', table: 'k_note', capability: 'test', key: [], fields: [{ name: 'title', type: 'text' }] },
  ], edge: [
    { name: 'relates', from: ['sample'], to: ['link'], repeats: false, capability: 'test', fields: [{ name: 'weight', type: 'integer' }], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'relates to', in: 'related from' }, ru: { out: 'связан с', in: 'связан из' } } },
    { name: 'link.target', from: ['link'], to: ['sample'], repeats: false, capability: 'test', fields: [], cardinality: { from: 'one', to: 'many' }, labels: { en: { out: 'targets', in: 'targeted by' }, ru: { out: 'указывает на', in: 'цель для' } } },
  ], dictionary: [],
};

/** The names a profile, or a served `tools/list`, holds. */
const namesOf = (tools: readonly { readonly definition: McpToolDefinition }[]): readonly string[] =>
  tools.map((registration) => registration.definition.name);

/** The tool names `tools/list` answers on the fill's own HTTP server, started for this check and closed after it. */
async function servedFillTools(options: AgentGraphServerOptions): Promise<readonly string[]> {
  const started = startAgentGraphMcp({} as AgentGraphSource, options);
  try {
    const post = async (message: unknown): Promise<{ result?: unknown; error?: unknown }> => {
      const response = await fetch(started.server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: started.server.headers?.authorization ?? '' },
        body: JSON.stringify(message),
      });
      return await response.json() as { result?: unknown; error?: unknown };
    };
    const initialized = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'registry-fixture', version: '1' } } });
    expect(initialized.error).toBeUndefined();
    const listed = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tools = (listed.result as { tools: McpToolDefinition[] }).tools;
    return tools.map((tool) => tool.name);
  } finally {
    await started.close();
  }
}

test('the fill profile the registry builds is the tool list the fill server serves, with and without its conditional tools', async () => {
  const submit = (): Promise<UnitToolAnswer> => answered({ accepted: true });
  const ask = (): Promise<UnitToolAnswer> => answered({ uid: 'question-uid' });
  const reads = AGENT_GRAPH_TOOLS.map((tool) => tool.name);
  const cases: readonly { readonly options: AgentGraphServerOptions; readonly expected: readonly string[] }[] = [
    { options: {}, expected: [...reads] },
    { options: { submit }, expected: [...reads, SUBMIT_RESULT_TOOL.name] },
    { options: { openQuestion: async () => 'question-uid' }, expected: [...reads, OPEN_QUESTION_TOOL.name] },
    { options: { submit, openQuestion: async () => 'question-uid' }, expected: [...reads, SUBMIT_RESULT_TOOL.name, OPEN_QUESTION_TOOL.name] },
  ];
  for (const held of cases) {
    const profile = fillProfile({
      graphRead: (tool) => answered({ read: tool }),
      ...(held.options.submit === undefined ? {} : { submit: held.options.submit }),
      ...(held.options.openQuestion === undefined ? {} : { openQuestion: ask }),
    });
    expect(namesOf(profile.tools)).toEqual(held.expected);
    expect(await servedFillTools(held.options)).toEqual(held.expected);
    expect(profile.instructions).toContain(`Tools: ${held.expected.join(', ')}.`);
  }
});

test('the product profile the registry builds is the tool list `madarch mcp` publishes', async () => {
  const output: string[] = [];
  const session = productSession(contract, undefined, async () => answered({}));
  const requests = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'registry-fixture', version: '1' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  ].join('\n') + '\n';
  await session.serve({
    info: { name: 'madarch', version: '0.0.0' },
    streams: { input: (async function* () { yield requests; })(), write: (text) => { output.push(text); } },
  });
  const replies = output.join('').trim().split('\n').map((line) => JSON.parse(line) as { id: number; result?: unknown });
  const listed = replies.find((reply) => reply.id === 2)!.result as { tools: McpToolDefinition[] };
  const profile = productProfile(contract, undefined, { door: async () => answered({}) });
  expect(listed.tools.map((tool) => tool.name)).toEqual([...namesOf(profile.tools)]);
  expect(listed.tools.map((tool) => tool.name)).toEqual([
    'graph_schema', 'graph_query', 'render_diagram', 'put_entity', 'put_edge', 'retract',
    'graph_resolve_dispute', 'graph_merge_duplicates', 'graph_unmerge',
  ]);
});

test('the verdicts profile holds one definition, and the judge calls that definition', async () => {
  const profile = verdictsProfile({ verdicts: () => answered({ accepted: true, count: 1 }) });
  expect(namesOf(profile.tools)).toEqual(['verdicts']);
  expect(profile.tools[0]!.definition).toBe(VERDICT_TOOL);
  expect(await profile.call('verdicts', { answers: [] })).toEqual({ answer: { accepted: true, count: 1 }, isError: false });
  const foreign = await profile.call('graph_query', { query: '{ __typename }' });
  expect(foreign.isError).toBe(true);
  expect(JSON.stringify(foreign.answer)).toContain('is no tool of this verdicts profile');
});

test('a registered tool is answered through the registry dispatch, never by a list of its own', async () => {
  const seen: string[] = [];
  const profile = fillProfile({
    graphRead: (tool) => { seen.push(tool); return answered({ read: tool }); },
    submit: () => { seen.push(SUBMIT_RESULT_TOOL.name); return answered({ submitted: true }); },
    openQuestion: () => { seen.push(OPEN_QUESTION_TOOL.name); return answered({ uid: 'question-uid' }); },
  });
  expect(await profile.call('graph_query', {})).toMatchObject({ answer: { read: 'graph_query' } });
  expect(await profile.call(SUBMIT_RESULT_TOOL.name, {})).toMatchObject({ answer: { submitted: true } });
  expect(await profile.call(OPEN_QUESTION_TOOL.name, {})).toMatchObject({ answer: { uid: 'question-uid' } });
  expect(seen).toEqual(['graph_query', SUBMIT_RESULT_TOOL.name, OPEN_QUESTION_TOOL.name]);
  const unnamed = await profile.call('put_entity', {});
  expect(unnamed.isError).toBe(true);
  expect(JSON.stringify(unnamed.answer)).toContain('is no tool of this fill profile');
});

test('instructions list exactly the profile’s tools and name no other engine tool', () => {
  const profiles = [
    fillProfile({ graphRead: () => answered({}) }),
    fillProfile({ graphRead: () => answered({}), submit: () => answered({}), openQuestion: () => answered({}) }),
    productProfile(contract, undefined, { door: async () => answered({}) }),
    productProfile(contract, 'published-catalogue', { door: async () => answered({}) }),
    verdictsProfile({ verdicts: () => answered({}) }),
  ];
  const everyEngineTool = [
    'graph_schema', 'graph_query', 'graph_text', 'submit_result', 'open_question', 'render_diagram',
    'put_entity', 'put_edge', 'retract', 'graph_resolve_dispute', 'graph_merge_duplicates', 'graph_unmerge',
    'impact', 'owner', 'dependencies', 'search', 'verdicts',
  ];
  for (const profile of profiles) {
    const names = namesOf(profile.tools);
    expect(profile.instructions).toContain(`Tools: ${names.join(', ')}.`);
    for (const name of everyEngineTool) {
      const named = new RegExp(`(^|[^a-z_])${name}([^a-z_]|$)`, 'u').test(profile.instructions);
      expect(named, `${profile.name}: ${name}`).toBe(names.includes(name));
    }
  }
});
