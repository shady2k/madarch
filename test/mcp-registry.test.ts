/**
 * One registry owns every engine MCP tool definition (decision 0042, T0): the fill's profile, the product profile
 * `madarch mcp` publishes and the verdict judge's batch-only profile. The lists a transport serves are the registry's
 * own, dispatch is registered by tool name there, and `initialize`'s instructions are derived from the same
 * definitions, so a session can never offer one list and dispatch another.
 */
import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentGraphSource } from '../src/graph/agent-reads.js';
import type { GraphContract } from '../src/graph/contract.js';
import { startAgentGraphMcp } from '../src/fill/agent-graph.js';
import { productSession } from '../src/mcp/authored.js';
import { AGENT_GRAPH_TOOLS } from '../src/mcp/registry/fill.js';
import { VERDICT_TOOL } from '../src/mcp/verdicts.js';
import { fillProfile, productProfile, verdictsProfile, type FillCommandPort } from '../src/mcp/registry.js';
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
  const client = new Client({ name: 'registry-fixture', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(started.server.url), {
    requestInit: { headers: started.server.headers ?? {} },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(client.getInstructions()).toContain(`Tools: ${tools.map((tool) => tool.name).join(', ')}.`);
    await expect(client.callTool({ name: 'submit_result' })).rejects.toThrow('is no tool of this server');
    await expect(client.callTool({ name: 'unregistered' })).rejects.toThrow('is no tool of this server');
    return tools.map((tool) => tool.name);
  } finally {
    await client.close();
    await started.close();
  }
}

const sharedReads = ['graph_overview', 'search_entities', 'get_entities', 'read_text'];
const commandPort = (overrides: Partial<FillCommandPort> = {}): FillCommandPort => ({
  contract, revision: 'fixture', relations: [], canRetract: false, canAsk: false,
  execute: async () => ({}), ...overrides,
});

test('the fill profile the registry builds is the tool list the fill server serves, with and without its conditional tools', async () => {
  const cases: readonly { readonly options: AgentGraphServerOptions; readonly expected: readonly string[] }[] = [
    { options: {}, expected: AGENT_GRAPH_TOOLS.map(tool => tool.name) },
    { options: { commands: commandPort() }, expected: [...sharedReads, 'report_problem', 'finish_fill'] },
    { options: { commands: commandPort({ canAsk: true, canRetract: true }) },
      expected: [...sharedReads, 'retract_facts', 'open_question', 'report_problem', 'finish_fill'] },
  ];
  for (const { options, expected } of cases) {
    const profile = fillProfile({ graphRead: (tool) => answered({ read: tool }),
      ...(options.commands === undefined ? {} : { commands: options.commands }),
    });
    expect(namesOf(profile.tools)).toEqual(expected);
    expect(await servedFillTools(options)).toEqual(expected);
    expect(profile.instructions).toContain(`Tools: ${expected.join(', ')}.`);
  }
});

test('the product profile the registry builds is the tool list `madarch mcp` publishes', async () => {
  const output: string[] = [];
  const ids: (string | undefined)[] = [];
  const session = productSession(contract, undefined, async (_tool, _args, requestId) => {
    ids.push(requestId);
    return answered({});
  });
  const requests = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'registry-fixture', version: '1' } } }),
    '{ malformed',
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'graph_query', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: '3', method: 'tools/call', params: { name: 'graph_query', arguments: {} } }),
  ].join('\n') + '\n';
  await session.serve({
    info: { name: 'madarch', version: '0.0.0' },
    streams: { input: (async function* () { yield requests; })(), output: { write: (text) => { output.push(text); } } },
  });
  const replies = output.join('').trim().split('\n').map((line) => JSON.parse(line) as { id: number; result?: unknown });
  expect(ids).toEqual(['3', '"3"']);
  expect(replies).toHaveLength(4);
  const listed = replies.find((reply) => reply.id === 2)!.result as { tools: McpToolDefinition[] };
  const profile = productProfile(contract, undefined, { door: async () => answered({}) });
  expect(listed.tools.map((tool) => tool.name)).toEqual([...namesOf(profile.tools)]);
  expect(listed.tools.map((tool) => tool.name)).toEqual([
    'graph_schema', 'graph_query', 'render_diagram', 'put_entity', 'put_edge', 'retract',
    'graph_resolve_dispute', 'graph_merge_duplicates', 'graph_unmerge',
  ]);
});

test('pipelined stdio calls attribute the client before dispatch, with or without initialized', async () => {
  for (const initialized of [true, false]) {
    const seen: string[] = [];
    let client = 'missing';
    const session = productSession(contract, undefined, async () => { seen.push(client); return answered({}); });
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pipelined-client', version: '1' } } },
      ...(initialized ? [{ jsonrpc: '2.0', method: 'notifications/initialized' }] : []),
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'graph_query', arguments: {} } },
    ].map((message) => JSON.stringify(message)).join('\n') + '\n';
    await session.serve({ info: { name: 'madarch', version: '1' }, onClientInfo: (info) => { client = info.name; }, streams: {
      input: (async function* () { yield requests; })(), output: { write: () => {} },
    } });
    expect(seen).toEqual(['pipelined-client']);
  }
});

test('internal failures retain diagnostics in the log but not the client response', async () => {
  const output: string[] = [];
  const logged: unknown[][] = [];
  const original = console.error;
  const failure = new Error('private diagnostic /secret/path');
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const session = productSession(contract, undefined, async () => { throw failure; });
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'graph_query', arguments: {} } },
    ].map((message) => JSON.stringify(message)).join('\n') + '\n';
    await session.serve({ info: { name: 'madarch', version: '1' }, streams: {
      input: (async function* () { yield requests; })(), output: { write: (text) => { output.push(text); } },
    } });
    const response = output.join('');
    const reference = /Reference: ([0-9a-f-]+)/u.exec(response)?.[1];
    expect(reference).toBeDefined();
    expect(response).not.toContain(failure.message);
    expect(logged).toHaveLength(1);
    expect(logged[0]![0]).toContain(reference!);
    expect(logged[0]![1]).toBe(failure);
  } finally { console.error = original; }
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
    graphRead: () => answered({}),
    sharedRead: (tool) => { seen.push(tool); return answered({ read: tool }); },
    commands: commandPort({ execute: async name => { seen.push(name); return { submitted: true }; } }),
  });
  expect(await profile.call('search_entities', {})).toMatchObject({ answer: { read: 'search_entities' } });
  expect(await profile.call('finish_fill', { status: 'complete' })).toMatchObject({ answer: { data: { submitted: true } } });
  expect(seen).toEqual(['search_entities', 'finish_fill']);
  const unnamed = await profile.call('put_entity', {});
  expect(unnamed.isError).toBe(true);
  expect(JSON.stringify(unnamed.answer)).toContain('is no tool of this fill profile');
});

test('instructions list exactly the profile’s tools and name no other engine tool', () => {
  const profiles = [
    fillProfile({ graphRead: () => answered({}) }),
    fillProfile({ graphRead: () => answered({}), commands: commandPort({ canAsk: true }) }),
    productProfile(contract, undefined, { door: async () => answered({}) }),
    productProfile(contract, 'published-catalogue', { door: async () => answered({}) }),
    verdictsProfile({ verdicts: () => answered({}) }),
  ];
  const everyEngineTool = [
    'graph_schema', 'graph_query', 'graph_text', 'submit_result', 'open_question', 'render_diagram',
    ...sharedReads, 'put_entities', 'put_relations', 'retract_facts', 'report_problem', 'finish_fill',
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

test('independent HTTP clients survive another session closing and can reconnect', async () => {
  const calls: string[] = [];
  const started = startAgentGraphMcp({} as AgentGraphSource, {
    commands: commandPort({ execute: async name => { calls.push(name); return { submitted: true }; } }),
  });
  const connect = async (name: string) => {
    const client = new Client({ name, version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(started.server.url), {
      requestInit: { headers: started.server.headers },
    });
    await client.connect(transport);
    return { client, transport };
  };
  const clients: Client[] = [];
  try {
    const first = await connect('omp');
    clients.push(first.client);
    const second = await connect('codex');
    clients.push(second.client);
    await second.transport.terminateSession();
    expect((await first.client.listTools()).tools.some(tool => tool.name === 'finish_fill')).toBe(true);
    const result = await first.client.callTool({ name: 'finish_fill', arguments: { status: 'complete' } });
    expect(result.isError).not.toBe(true);
    expect(calls).toEqual(['finish_fill']);
    await first.transport.terminateSession();
    const fresh = await connect('codex-reconnect');
    clients.push(fresh.client);
    expect((await fresh.client.listTools()).tools.length).toBeGreaterThan(0);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await started.close();
  }
});

test('missing and empty HTTP session headers follow the SDK method contract', async () => {
  const started = startAgentGraphMcp({} as AgentGraphSource, {});
  try {
    for (const id of [undefined, '']) {
      for (const [method, accept, status] of [
        ['GET', 'text/event-stream', 400], ['DELETE', '', 400],
        ['GET', 'application/json', 406], ['PUT', '', 405],
      ] as const) {
        const headers = new Headers(started.server.headers);
        if (id !== undefined) headers.set('mcp-session-id', id);
        if (accept) headers.set('accept', accept);
        const response = await fetch(started.server.url, { method, headers });
        expect(response.status).toBe(status);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(await response.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 } });
        if (status === 405) expect(response.headers.get('allow')).toBe('GET, POST, DELETE');
      }
    }
  } finally { await started.close(); }
});

test('cancelling a turn drops a queued call from a different session', async () => {
  const turn = new AbortController();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const submitted: unknown[] = [];
  const started = startAgentGraphMcp({} as AgentGraphSource, {
    signal: turn.signal,
    commands: commandPort({ async execute(_name, input) {
      submitted.push(input);
      entered.resolve();
      await release.promise;
      return input as Record<string, unknown>;
    } }),
  });
  const first = new Client({ name: 'first', version: '1' });
  const second = new Client({ name: 'second', version: '1' });
  try {
    for (const client of [first, second]) await client.connect(new StreamableHTTPClientTransport(new URL(started.server.url), {
      requestInit: { headers: started.server.headers },
    }));
    const submit = (client: Client, cause: string) => client.callTool({ name: 'finish_fill', arguments: { status: 'partial', cause } }).catch(() => undefined);
    const running = submit(first, 'first');
    await entered.promise;
    const queued = submit(second, 'second');
    await second.ping();
    turn.abort();
    release.resolve();
    await started.close();
    await Promise.all([running, queued]);
    expect(submitted).toEqual([{ status: 'partial', cause: 'first' }]);
  } finally {
    release.resolve();
    await Promise.all([first.close(), second.close()]);
    await started.close();
  }
});

test('fill HTTP bounds and authenticates requests before SDK dispatch', async () => {
  const stopped = new AbortController();
  const started = startAgentGraphMcp({} as AgentGraphSource, { signal: stopped.signal });
  const client = new Client({ name: 'wire-fixture', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(started.server.url), {
    requestInit: { headers: started.server.headers },
  });
  try {
    await client.connect(transport);
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 'ping', method: 'ping' });
    const post = (body: string, headers?: HeadersInit) => fetch(started.server.url, {
      method: 'POST',
      headers: {
        ...started.server.headers,
        'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-session-id': transport.sessionId!,
        ...headers,
      },
      body,
    });
    expect((await post(ping, { authorization: '' })).status).toBe(403);
    expect((await post(ping, { host: 'example.invalid' })).status).toBe(403);
    expect((await post(ping, { origin: 'https://example.invalid' })).status).toBe(403);
    expect((await post(ping, { 'mcp-session-id': 'another-session' })).status).toBe(404);
    const malformed = await post('{');
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
    const limit = 1024 * 1024;
    expect((await post(ping.padEnd(limit))).status).toBe(200);
    expect((await post(ping.padEnd(limit + 1))).status).toBe(413);

    stopped.abort();
    await started.close();
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
    await started.close();
  }
});

test('concurrent fill submissions run in order and receive their own receipts', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: unknown[] = [];
  const started = startAgentGraphMcp({} as AgentGraphSource, {
    commands: commandPort({ async execute(_name, input) {
      order.push(input);
      if (order.length === 1) {
        entered.resolve();
        await release.promise;
      }
      return input as Record<string, unknown>;
    } }),
  });
  const client = new Client({ name: 'concurrent-fixture', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(started.server.url), {
      requestInit: { headers: started.server.headers },
    }));
    const submit = (receipt: number) => client.callTool({ name: 'finish_fill', arguments: { status: 'partial', cause: String(receipt) } });
    const first = submit(1);
    await entered.promise;
    const second = submit(2);
    await client.ping();
    expect(order).toEqual([{ status: 'partial', cause: '1' }]);
    release.resolve();
    const results = await Promise.all([first, second]);
    expect(order).toEqual([{ status: 'partial', cause: '1' }, { status: 'partial', cause: '2' }]);
    expect(results.map(result => JSON.parse((result.content as { text: string }[])[0]!.text).data)).toEqual(order);
  } finally {
    release.resolve();
    await client.close();
    await started.close();
  }
});

test('cancelling a fill turn closes its HTTP session and drops queued calls', async () => {
  const turn = new AbortController();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const submitted: unknown[] = [];
  const started = startAgentGraphMcp({} as AgentGraphSource, {
    signal: turn.signal,
    commands: commandPort({ async execute(_name, input) {
      submitted.push(input);
      entered.resolve();
      await release.promise;
      return input as Record<string, unknown>;
    } }),
  });
  const client = new Client({ name: 'cancel-fixture', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(started.server.url), {
      requestInit: { headers: started.server.headers },
    }));
    const submit = (batch: number) => client.callTool({ name: 'finish_fill', arguments: { status: 'partial', cause: String(batch) } }, undefined, { timeout: 10_000 })
      .then(() => 'answered', () => 'closed');
    const first = submit(1);
    await entered.promise;
    const queued = submit(2);
    await client.ping();
    turn.abort();
    release.resolve();
    await started.close();
    expect(await Promise.all([first, queued])).toEqual(['closed', 'closed']);
    expect(submitted).toEqual([{ status: 'partial', cause: '1' }]);
  } finally {
    release.resolve();
    await client.close();
    await started.close();
  }
});

test('an SDK stdio client initializes, reads and receives a refusal from the product profile', async () => {
  const profile = productProfile(contract, undefined, { door: (name) => answered({ name }) });
  const script = `
    import { serveMcpStdio } from ${JSON.stringify(fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url)))};
    await serveMcpStdio({
      ...${JSON.stringify(profile)},
      call: async (name, _args, id) => name === 'graph_query'
        ? { answer: { id, query: true }, isError: false }
        : { answer: { error: { code: 'SOURCE_FORBIDDEN' } }, isError: true },
    }, {});
  `;
  const client = new Client({ name: 'person', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['-e', script] });
  try {
    await client.connect(transport);
    expect(client.getInstructions()).toContain('Tools: graph_schema, graph_query');
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([...namesOf(profile.tools)]);
    expect(await client.callTool({ name: 'graph_query', arguments: {} })).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('"query":true') }], isError: false,
    });
    expect(await client.callTool({ name: 'graph_unmerge', arguments: {} })).toMatchObject({
      content: [{ type: 'text', text: '{"error":{"code":"SOURCE_FORBIDDEN"}}' }], isError: true,
    });
  } finally {
    await client.close();
  }
});

test('a task fill lists unit-specific schemas and dispatches only tools the unit holds', async () => {
  const revision = 'fixture-revision';
  const fixtureCatalogue: GraphContract = {
    ...contract,
    vertex: [...contract.vertex, ...Array.from({ length: 504 }, (_, index) => ({
      ...contract.vertex[0]!, name: `unused.${index}`, table: `k_unused_${index}`,
    }))],
  };
  const seen: string[] = [];
  const server = startAgentGraphMcp({} as AgentGraphSource, {
    commands: {
      contract: fixtureCatalogue, revision, primary: { kind: 'sample', fields: ['count'] },
      relations: [{ kind: 'relates', fields: ['weight'] }], canRetract: false, canAsk: true,
      execute: async name => { seen.push(name); return { status: 'opened', uid: 'f24f13bd-7336-4e7f-8c50-97a6db1b97a7' }; },
    },
  });
  const client = new Client({ name: 'task-fill-fixture', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(server.server.url), {
    requestInit: { headers: server.server.headers ?? {} },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name);
    expect(names).toEqual([
      'graph_overview', 'search_entities', 'get_entities', 'read_text',
      'put_entities', 'put_relations', 'open_question', 'report_problem', 'finish_fill',
    ]);
    expect(client.getInstructions()).toContain(`Tools: ${names.join(', ')}.`);
    const put = tools.find(tool => tool.name === 'put_entities')!;
    const serialized = JSON.stringify(put.inputSchema);
    expect(serialized).toContain('"name"');
    expect(serialized).toContain('"count"');
    expect(serialized).not.toContain('"optional"');
    expect(serialized).not.toContain('unused.');
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThan(24 * 1024);

    const invalid = await client.callTool({ name: 'open_question', arguments: { target: { uid: 'invalid' }, question: 'Any source?' } });
    expect(invalid).toMatchObject({ isError: true });
    expect(seen).toEqual([]);
    const valid = await client.callTool({ name: 'open_question', arguments: {
      target: { uid: 'b6b1e90d-68c9-4f50-9dab-0acd830d65ca' }, question: 'Any source?',
    } });
    expect(valid).toMatchObject({ isError: false, content: [{ type: 'text', text: JSON.stringify({
      data: { status: 'opened', uid: 'f24f13bd-7336-4e7f-8c50-97a6db1b97a7' }, _meta: { catalogueRevision: revision, truncated: false },
    }) }] });
    expect(seen).toEqual(['open_question']);
  } finally {
    await client.close();
    await server.close();
  }
}, 30_000);

test('entity discovery admits only granted mandatory non-key roles, in either direction', () => {
  const [optional, keyEdge] = contract.edge;
  const primary = { kind: 'sample', fields: ['count'] };
  const edge = { ...optional!, fields: [] };
  const restricted = {
    ...contract,
    edge: [
      optional!,
      { ...edge, name: 'fixture.outward', cardinality: { from: 'many', to: 'one' } as const },
      { ...edge, name: 'fixture.inward', from: ['link'], to: ['sample'], cardinality: { from: 'some', to: 'many' } as const },
      { ...edge, name: 'fixture.ungranted', cardinality: { from: 'many', to: 'one' } as const },
      keyEdge!,
    ],
  };
  const relations = restricted.edge.filter(grant => grant.name !== 'fixture.ungranted').map(grant => ({ kind: grant.name, fields: [] }));
  const profile = fillProfile({ graphRead: () => answered({}), commands: commandPort({ contract: restricted, primary, relations }) });
  const schema = JSON.stringify(profile.definitions.find(tool => tool.name === 'put_entities')?.inputSchema);
  expect(schema).toContain('requiredRelations');
  expect(schema).toContain('"kind":{"type":"string","const":"fixture.outward"}');
  expect(schema).toContain('"side":{"type":"string","const":"from"}');
  expect(schema).toContain('"kind":{"type":"string","const":"fixture.inward"}');
  expect(schema).toContain('"side":{"type":"string","const":"to"}');
  for (const excluded of [optional!.name, keyEdge!.name, 'fixture.ungranted']) expect(schema).not.toContain(excluded);
});
