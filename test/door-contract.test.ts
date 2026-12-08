import { serialMcpFixture } from './mcp-fixtures.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { catalogueRequests, developmentRequests, parseRequest } from '../src/graph/door-contract.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { callProductTool } from '../src/mcp/authored.js';
import { productTools } from '../src/mcp/registry/product.js';
import { mcpCommand } from '../src/mcp/cli.js';
import type { McpToolDefinition } from '../src/mcp/types.js';
import type { GraphContract } from '../src/graph/contract.js';
import type { KnowledgeProduct } from '../src/knowledge/product.js';
import { createDraft } from '../src/product/draft.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { prepareTestProduct } from './prepared-server.js';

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
const evidence = [{ target: { kind: 'system.content-snapshot', key: { digest: 'a'.repeat(64) } } }];
const requests = catalogueRequests(contract);
const valid = { kind: 'sample', key: { name: 'n' }, values: { count: 2 }, evidence };

test('advertised tool schemas contain closed per-kind values and typed recursive keys', () => {
  const tools = productTools(contract);
  const json = JSON.stringify(tools.find(tool => tool.name === 'put_entity')!.inputSchema);
  expect(json).toContain('additionalProperties');
  expect(json).toContain('count');
  expect(json).toContain('target');
  expect(json).toContain('integer');
  expect(json).toContain('minProperties');
  expect(json).toContain('required');
  expect(json).toContain('anyOf');
  expect(tools.map(tool => tool.name)).toEqual(['graph_schema', 'graph_query', 'render_diagram', 'put_entity', 'put_edge', 'retract', 'graph_resolve_dispute', 'graph_merge_duplicates', 'graph_unmerge']);
});

test('development tool schemas bind the publication revision and advertise the request defaults', () => {
  const revision = 'published-catalogue';
  const tools = new Map(productTools(contract, revision).map(tool => [tool.name, tool.inputSchema]));
  for (const name of ['impact', 'owner', 'dependencies', 'search']) {
    expect(tools.get(name)?.['required']).toContain('contractVersion');
    expect(tools.get(name)).toMatchObject({
      additionalProperties: false,
      properties: { contractVersion: { const: revision }, limit: { minimum: 1, maximum: 200, default: 50 } },
    });
  }
  expect(tools.get('dependencies')).toMatchObject({ properties: { direction: { enum: ['out', 'in'] }, depth: { default: 1 } } });
  expect(tools.get('impact')?.['required']).toContain('entity');
  expect(tools.get('impact')?.['required']).toContain('depth');
  const read = developmentRequests();
  const entity = '019a0000-0000-7000-8000-000000000001';
  expect(parseRequest(read.dependencies, { entity, direction: 'out', contractVersion: revision })).toMatchObject({ depth: 1, limit: 50 });
  expect(() => parseRequest(read.impact, { entity, depth: 51, contractVersion: revision })).toThrow('/depth');
});

test('the everything draft lists compact, self-contained MCP schemas and admits a typed write', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-tool-discovery-'));
  let closeProduct: (() => Promise<void>) | undefined;
  try {
    const identity = gitEnv(SAMPLE_IDENTITY);
    const draft = createDraft({ home, name: 'catalogue-fixture', template: 'everything', gitEnv: identity });
    if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
    const { folder } = draft;
    const declared = readKinds(folder);
    if (!declared.present) throw new Error(`${folder}:1: the everything draft has no catalogue`);
    const kinds = writeContractOf(declared.manifest);
    closeProduct = await prepareTestProduct(folder, home);

    const replies = new Map<number, { line: string; result: unknown }>();
    const request = (method: string, id: number | undefined, params: unknown = {}) =>
      JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    const call = (id: number, name: string, args: unknown) => request('tools/call', id, { name, arguments: args });
    const reply = (id: number) => {
      const held = replies.get(id);
      if (held === undefined) throw new Error(`${import.meta.path}:65: missing MCP response ${id}`);
      return held;
    };
    const resultOf = (id: number) => {
      const result = reply(id).result as { isError: boolean; content: [{ text: string }] };
      return { isError: result.isError, content: JSON.parse(result.content[0].text) as unknown };
    };
    let valid: unknown;
    let invalid: unknown;

    async function* input() {
      yield request('initialize', 1, { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture-agent', version: '1' } });
      yield request('notifications/initialized', undefined);
      yield request('tools/list', 2);
      yield call(3, 'graph_query', { query: '{ allSystemContentSnapshot(first: 1) { edges { node { id } } } }' });
      const snapshotReply = resultOf(3);
      if (snapshotReply.isError) throw new Error(`${import.meta.path}:81: fixture snapshot query failed: ${JSON.stringify(snapshotReply.content)}`);
      const snapshots = snapshotReply.content as { data: { allSystemContentSnapshot: { edges: { node: { id: string } }[] } } };
      const id = snapshots.data.allSystemContentSnapshot.edges[0]?.node.id;
      if (id === undefined) throw new Error(`${folder}:1: the everything draft has no published snapshot for write evidence`);
      const write = {
        kind: 'domain', key: { name: 'Payments' }, values: { description: 'The payments area' },
        evidence: [{ target: { kind: 'system.content-snapshot', uid: id, key: {} } }],
      };
      valid = write;
      invalid = { ...write, values: { description: 42 } };
      yield call(4, 'put_entity', valid);
      yield call(5, 'put_entity', invalid);
      yield call(6, 'put_entity', {
        kind: 'doc.term', key: { identifier: 'payment-approval' },
        keyEdges: { 'doc.term-subject': { kind: 'domain', key: { name: 'Payments' } } },
        values: { name: 'Payment approval', definition: 'Verification before payment.', synonyms: ['Cleared payment'] },
        evidence: write.evidence,
      });
      const listed = reply(2).result as { tools: McpToolDefinition[] };
      const search = listed.tools.find(tool => tool.name === 'search')?.inputSchema.properties as { contractVersion: { const: string } };
      yield call(7, 'search', { text: 'cleared payment', kinds: ['doc.term'], contractVersion: search.contractVersion.const });
      yield call(8, 'graph_unmerge', { mergeUid: id, operationKey: 'unauthorized-unmerge', reason: 'Fixture', evidence: write.evidence });
    }

    const env = { ...process.env, ...identity };
    const exit = await mcpCommand(['--product', folder, '--home', home], { env, ...serialMcpFixture(input(), (line) => {
      const message = JSON.parse(line) as { jsonrpc: string; id: number; result?: unknown; error?: unknown };
      expect(message.jsonrpc).toBe('2.0');
      expect(message.error).toBeUndefined();
      replies.set(message.id, { line, result: message.result });
    }) });
    expect(exit).toBe(0);
    expect(reply(1).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    const listed = reply(2);
    const bytes = Buffer.byteLength(listed.line);
    expect(bytes, `everything tools/list was ${bytes} bytes`).toBeLessThanOrEqual(1024 * 1024);
    const { tools, nextCursor } = listed.result as { tools: McpToolDefinition[]; nextCursor?: string };
    expect(nextCursor).toBeUndefined();
    expect(tools.find(tool => tool.name === 'put_entity')?.inputSchema.anyOf).toHaveLength(kinds.vertex.length);
    expect(tools.find(tool => tool.name === 'put_edge')?.inputSchema.anyOf).toHaveLength(kinds.edge.length);
    for (const { name, inputSchema } of tools) {
      expect(inputSchema.type, name).toBe('object');
      // Compile each schema in isolation using only the reply, strict, with the standard
      // formats. A type array is standard JSON Schema, which Ajv only logs under strictTypes.
      const client = new Ajv2020({ inlineRefs: false, allowUnionTypes: true });
      addFormats(client);
      const validate = client.compile(inputSchema);
      if (name === 'put_entity') {
        expect(validate(valid), JSON.stringify(validate.errors)).toBe(true);
        expect(validate(invalid)).toBe(false);
      }
    }
    expect(resultOf(4)).toMatchObject({ isError: false, content: { kind: 'domain', uid: expect.any(String) } });
    expect(resultOf(5)).toMatchObject({ isError: true, content: { error: { code: 'SCHEMA_INVALID', path: '/values/description', actual: 42 } } });
    expect(resultOf(6)).toMatchObject({ isError: false, content: { kind: 'doc.term' } });
    expect(resultOf(7)).toMatchObject({ isError: false, content: {
      hits: [{ entity: { kind: 'doc.term', kindLabel: 'Glossary term' }, match: { field: 'synonyms', value: 'Cleared payment' } }],
    } });
    expect(resultOf(8)).toMatchObject({ isError: true, content: { error: { code: 'SOURCE_FORBIDDEN' } } });
  } finally {
    try { await closeProduct?.(); } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

test('catalogue types, ranges, keys and closed values are refused before product writes', async () => {
  let calls = 0;
  const product = { requestContract: async () => contract, putEntity: async () => { calls++; return {}; } } as unknown as KnowledgeProduct;
  for (const input of [
    { ...valid, values: { count: '2' } },
    { ...valid, values: { count: 2147483648 } },
    { ...valid, values: { count: null } },
    { ...valid, values: { typo: 1 } },
    { ...valid, key: { name: 1 } },
    { ...valid, key: { name: 'n', typo: true } },
    { ...valid, kind: 'unknown' },
    { ...valid, words: false },
  ]) {
    const answer = await callProductTool(product, { producer: 'test', version: '1' }, 'put_entity', input);
    expect(answer.isError).toBe(true);
    expect((answer.answer as { error: { code: string } }).error.code).toBe('SCHEMA_INVALID');
  }
  expect(calls).toBe(0);
  expect(parseRequest(requests.put_entity, { ...valid, values: { optional: null } })).toMatchObject({ values: { optional: null } });
});

test('field refusals report the declared field type', () => {
  try { parseRequest(requests.put_entity, { ...valid, values: { count: '2' } }); throw new Error('accepted invalid field'); }
  catch (error) { expect(error).toMatchObject({ expected: 'integer', path: '/values/count', actual: '2' }); }
});


test('named field refusals report the declared value type, not JSON storage', () => {
  const aliases = { storage: 'json' as const, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://example.test/types/aliases/v1', type: 'array', items: { type: 'string' } } };
  const named: GraphContract = { vertex: [{ name: 'demo.note', table: 'k_note', capability: 'test', key: [], fields: [{ name: 'aliases', type: 'json', valueType: 'aliases', schema: { $schema: aliases.schema.$schema, $ref: aliases.schema.$id } }] }], edge: [], dictionary: [], valueTypes: { aliases } };
  const door = catalogueRequests(named);
  for (const schema of [door.put_entity, door.authored('demo.note', 'create')]) {
    const envelope = schema === door.put_entity ? { kind: 'demo.note', evidence } : {};
    expect(parseRequest(schema, { ...envelope, values: { aliases: ['First', 'Second'] } })).toMatchObject({ values: { aliases: ['First', 'Second'] } });
    expect(() => parseRequest(schema, { ...envelope, values: { aliases: 1 } })).toThrow(expect.objectContaining({ code: 'SCHEMA_INVALID', expected: 'aliases', path: '/values/aliases', actual: 1 }));
  }
  const advertised = productTools(named).find(tool => tool.name === 'put_entity')!.inputSchema;
  const client = new Ajv2020({ allowUnionTypes: true });
  addFormats(client);
  const validate = client.compile(advertised);
  expect(validate({ kind: 'demo.note', values: { aliases: ['First', 'Second'] }, evidence })).toBe(true);
  expect(validate({ kind: 'demo.note', values: { aliases: 1 }, evidence })).toBe(false);
});

test('advertised schemas state server-only formats as portable constraints', () => {
  const remote = { storage: 'text' as const, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:example:git-remote:v1', type: 'string', format: 'git-remote' } };
  const named: GraphContract = { vertex: [{ name: 'demo.repo', table: 'k_repo', capability: 'test', key: [], fields: [{ name: 'url', type: 'text', valueType: 'git-remote' }] }], edge: [], dictionary: [], valueTypes: { 'git-remote': remote } };
  const advertised = productTools(named).find(tool => tool.name === 'put_entity')!.inputSchema;
  // A standard client knows no custom format; the same refusal travels as a portable constraint.
  expect(JSON.stringify(advertised)).not.toContain('"format":"git-remote"');
  const client = new Ajv2020({ allowUnionTypes: true });
  addFormats(client);
  const validate = client.compile(advertised);
  const envelope = (url: string) => ({ kind: 'demo.repo', values: { url }, evidence });
  expect(validate(envelope('git@example.test:team/repository.git')), JSON.stringify(validate.errors)).toBe(true);
  expect(validate(envelope('nul\u0000byte'))).toBe(false);
  const door = catalogueRequests(named);
  expect(parseRequest(door.put_entity, envelope('git@example.test:team/repository.git'))).toMatchObject({ values: { url: 'git@example.test:team/repository.git' } });
  expect(() => parseRequest(door.put_entity, envelope('nul\u0000byte'))).toThrow(expect.objectContaining({ code: 'SCHEMA_INVALID', path: '/values/url' }));
});

test('portable git-remote preserves both a custom pattern and the NUL prohibition', () => {
  const remote = { storage: 'text' as const, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:example:patterned-remote:v1', type: 'string', format: 'git-remote', pattern: '^ssh://' } };
  const named: GraphContract = { vertex: [{ name: 'demo.repo', table: 'k_repo', capability: 'test', key: [], fields: [{ name: 'url', type: 'text', valueType: 'remote' }] }], edge: [], dictionary: [], valueTypes: { remote } };
  const client = new Ajv2020({ allowUnionTypes: true });
  addFormats(client);
  const validate = client.compile(productTools(named).find(tool => tool.name === 'put_entity')!.inputSchema);
  const door = catalogueRequests(named);
  const envelope = (url: string) => ({ kind: 'demo.repo', values: { url }, evidence });
  const good = envelope('ssh://example.test/repo');
  const nul = envelope('ssh://example.test/repo\u0000tail');
  const wrongPattern = envelope('https://example.test/repo');
  expect(validate(good), JSON.stringify(validate.errors)).toBe(true);
  expect(parseRequest(door.put_entity, good)).toMatchObject(good);
  for (const invalid of [nul, wrongPattern]) {
    expect(validate(invalid)).toBe(false);
    expect(() => parseRequest(door.put_entity, invalid)).toThrow(expect.objectContaining({ code: 'SCHEMA_INVALID', path: '/values/url' }));
  }
});

test('key-edge identities and edge attributes follow their own catalogue contracts', () => {
  const link = { kind: 'link', key: {}, keyEdges: { target: { kind: 'sample', key: { name: 'n' } } } };
  expect(parseRequest(requests.put_entity, { ...link, values: {}, evidence })).toMatchObject(link);
  expect(() => parseRequest(requests.put_entity, { ...link, keyEdges: { target: { kind: 'sample', key: { name: 8 } } }, values: {}, evidence })).toThrow();
  expect(() => parseRequest(requests.put_edge, { kind: 'relates', from: { kind: 'sample', key: { name: 'n' } }, to: link, values: { weight: 'bad' }, evidence })).toThrow('/values/weight');
});

test('read tools refuse malformed envelopes rather than dropping properties', async () => {
  const product = {} as KnowledgeProduct;
  for (const [name, args] of [['graph_schema', { kind: 'unknown' }], ['graph_query', { query: '{}', variables: [] }], ['graph_query', { query: '{}', typo: true }], ['render_diagram', { entity: 'n', depth: 2 }]] as const) {
    const answer = await callProductTool(product, { producer: 'test', version: '1' }, name, args);
    expect(answer.isError).toBe(true);
    expect((answer.answer as { error: { code: string } }).error.code).toBe('SCHEMA_INVALID');
  }
});

test('authored values include natural key fields on create and edit', () => {
  expect(parseRequest(requests.authored('sample', 'create'), { values: { name: 'n', count: 1 } })).toMatchObject({ values: { name: 'n' } });
  expect(parseRequest(requests.authored('sample', 'edit'), { uid: 'n', values: { name: 'n' } })).toMatchObject({ values: { name: 'n' } });
});
