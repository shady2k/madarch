import { serialMcpFixture } from './mcp-fixtures.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { sha256Hex } from '../src/graph/digest.js';
import { developmentLinkSchema } from '../src/graph/door-contract.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { callProductTool, serveProductMcp } from '../src/mcp/authored.js';
import { mcpCommand } from '../src/mcp/cli.js';
import { byCodePoint } from '../src/model/order.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { knowledgeRootOf, productStoreFolder } from '../src/product/store.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { commitProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';

const source = { producer: 'fixture', version: '1' };
const common = { ...source, producerVersion: source.version };
const file = 'example.script';
const directory = 'example.folder';
const moduleKind = 'example.unit';
const component = 'example.service';
const repo = 'example.repo';
const ref = (kind: string, name: string) => ({ kind, key: { name } });
const refs = {
  seed: ref(file, 'seed.ts'), reader: ref(file, 'reader.ts'), extra: ref(file, 'extra.ts'), entry: ref(file, 'entry.ts'),
  sibling: ref(file, 'sibling.ts'), bystander: ref(file, 'bystander.ts'), isolated: ref(file, 'isolated.ts'),
  root: ref(directory, 'root'), nested: ref(directory, 'nested'), repository: ref(repo, 'repository'),
  first: ref(moduleKind, 'first'), second: ref(moduleKind, 'second'), outer: ref(moduleKind, 'outer'),
  consumer: ref(moduleKind, 'consumer'), one: ref(component, 'one'), two: ref(component, 'two'), outerService: ref(component, 'outer-service'),
};
const edge = (kind: string, from: keyof typeof refs, to: keyof typeof refs) => ({ kind, from: refs[from], to: refs[to], ...common });
const retracted = edge('example.used-by', 'reader', 'entry');
const edges = [
  edge('example.contains', 'repository', 'root'), edge('example.contains', 'root', 'nested'),
  edge('example.contains', 'nested', 'seed'), edge('example.contains', 'nested', 'sibling'),
  edge('example.unit-folder', 'first', 'root'), edge('example.unit-folder', 'second', 'root'),
  edge('example.unit-parent', 'outer', 'first'),
  edge('example.implementation', 'one', 'first'), edge('example.implementation', 'two', 'second'),
  edge('example.implementation', 'outerService', 'outer'),
  edge('example.used-by', 'seed', 'reader'), edge('example.used-by', 'seed', 'extra'), retracted,
  edge('example.used-by', 'extra', 'isolated'),
  edge('example.used-by', 'entry', 'seed'), edge('example.used-by', 'sibling', 'bystander'),
  edge('example.unit-needs', 'consumer', 'first'),
  edge('example.unrelated', 'seed', 'bystander'),
];

let home: string;
let folder: string;
let db: TestDatabaseOwner;
let product: KnowledgeProduct;
let contract: ReturnType<typeof writeContractOf>;
let version: string;
const ids = {} as Record<keyof typeof refs, string>;

function writeCatalogue(language = 'en', withBindings = true, fileParent = 'example.contains'): void {
  const baseKind = parse(readFileSync(join(import.meta.dir, 'graphql/fixture-product-demo.note.yaml'), 'utf8'));
  const kind = (name: string, en: string, ru: string) => ({
    ...baseKind, id: name, group: 'demo.core', 'template-policy': 'none', labels: { en: { one: en, many: en + 's' }, ru: { one: ru, many: ru } },
    title: 'label',
    key: ['name'],
    fields: [{ name: 'name', type: 'text', producers: ['agent'] }, { name: 'label', type: 'text', producers: ['agent'] }],
  });
  const { edges: _edges, ...catalog } = parse(readFileSync(join(import.meta.dir, 'graphql/fixture-product-catalog.yaml'), 'utf8'));
  const scriptKind = kind(file, 'Script', 'Скрипт');
  const script = {
    ...scriptKind, naming: { label: 'label', synonyms: 'aliases' },
    fields: [...scriptKind.fields, { name: 'aliases', type: 'aliases', producers: ['agent'], nullable: true,
      schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $ref: 'https://example.test/types/aliases/v1' } }],
  };
  const declaration = (name: string, from: string[], to: string[]) => ({
    name, from, to, labels: { en: { out: name, in: name }, ru: { out: name, in: name } },
    cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } },
  });
  const arrow = (kind: string, direction: 'from' | 'to') => ({ kind, direction });
  writeFolderManifest(folder, stringify({
    ...catalog, language,
    'value-types': {
      aliases: { storage: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://example.test/types/aliases/v1', type: 'array', items: { type: 'string' } } },
    },
    ...(withBindings ? { 'semantic-bindings': {
      'development.file': { kind: file, fields: {}, edges: { parent: arrow(fileParent, 'to'), dependency: arrow('example.used-by', 'to') } },
      'development.directory': { kind: directory, fields: {}, edges: { parent: arrow('example.contains', 'to'), module: arrow('example.unit-folder', 'to') } },
      'development.module': { kind: moduleKind, fields: {}, edges: { parent: arrow('example.unit-parent', 'to'), component: arrow('example.implementation', 'to'), dependency: arrow('example.unit-needs', 'from') } },
      'development.component': { kind: component, fields: {}, edges: { parent: arrow('example.service-parent', 'to') } },
    } } : {}),
    edges: [
      declaration('example.contains', [repo, directory], [directory, file]),
      declaration('example.file-repository', [repo], [file]),
      declaration('example.unit-folder', [moduleKind], [directory]),
      declaration('example.unit-parent', [moduleKind], [moduleKind]),
      declaration('example.implementation', [component], [moduleKind]),
      declaration('example.service-parent', [component], [component]),
      declaration('example.used-by', [file], [file]),
      declaration('example.unit-needs', [moduleKind], [moduleKind]),
      declaration('example.unrelated', [file], [file]),
    ],
    kinds: {
      [file]: script,
      [directory]: kind(directory, 'Folder', 'Папка'),
      [moduleKind]: { ...kind(moduleKind, 'Unit', 'Модуль'),
        fields: [...kind(moduleKind, 'Unit', 'Модуль').fields, { ...script.fields.at(-1)!, name: 'synonyms' }] },
      [component]: kind(component, 'Service', 'Компонент'),
      [repo]: kind(repo, 'Repository', 'Репозиторий'),
    },
  }));
}

function validatedCatalogue() {
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map(one => `${one.file}:${one.line}: ${one.message}`).join('\n'));
  if (validation.value === undefined) throw new Error(`${folder}/madarch/catalog.yaml:1: expected a published fixture catalogue`);
  return validation.value;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'madarch-development-read-'));
  folder = join(home, 'development-fixture');
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: 019a0000-0000-7000-8000-000000000005\nname: development-fixture\n');
  writeCatalogue();
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  commitProduct(folder, 'Create the development query fixture');
  const publication = validatedCatalogue();
  contract = writeContractOf(publication.manifest);
  const storeRoot = knowledgeRootOf(home);
  const store = join(productStoreFolder(folder, storeRoot), 'graph');
  db = await createTestDatabaseOwner({ store, graphContract: contract });
  await publishValidatedManifests(db, publication, contract);
  await db.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      removals: [], edges,
      vertices: Object.entries(refs).map(([key, entry]) => ({
        ...entry, ...common,
        values: { label: key === 'seed' || key === 'first' ? 'Runtime' : key,
          ...(key === 'seed' ? { aliases: ['Fast %Engine', 'fast %engine alternate', 'Straße', 'Быстрый движок'] } : {}),
          ...(key === 'first' ? { synonyms: ['Retained alternative name'] } : {}) },
      })),
    });
    const { rows } = await tx.query<{ uid: string; kind: string; name: string }>(
      "SELECT n.uid::text, e.name AS kind, n.key->>'name' AS name FROM node n JOIN entity e ON e.id=n.entity_id WHERE e.name LIKE 'example.%'",
    );
    for (const key of Object.keys(refs) as (keyof typeof refs)[]) {
      ids[key] = rows.find(row => row.kind === refs[key].kind && row.name === refs[key].key.name)!.uid;
    }
  });
  setManifestPublicationState(folder, { status: 'published' });
  product = new KnowledgeProduct({ productFolder: folder, storeRoot });
  version = (await product.requestCatalogue()).revision;
});

afterAll(async () => {
  await product?.close();
  await db?.close();
});

const call = (name: string, args: Record<string, unknown>) => callProductTool(product, source, name, { contractVersion: version, ...args });
async function ask(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  if (result.isError || result.answer === null || typeof result.answer !== 'object') {
    throw new Error(`${import.meta.path}:167: ${name} returned ${JSON.stringify(result.answer)}`);
  }
  return result.answer as Record<string, unknown>;
}
const presence = { uid: expect.any(String), property: '$exists', source: TEST_SOURCE_UID, recordedAt: expect.any(String), validFrom: expect.any(String) };
const item = (key: keyof typeof refs, depth: number) => ({ uid: ids[key], depth });
const equalDepth = (depth: number, ...keys: (keyof typeof refs)[]) => keys.map(key => item(key, depth)).sort((a, b) => byCodePoint(a.uid, b.uid));

test('owner keeps all nearest modules and components with their asserted paths', async () => {
  const result = await ask('owner', { entity: ids.seed, lang: 'ru' });
  expect(result).toMatchObject({
    contractVersion: version, cap: { nodes: 50, depth: 50 }, truncated: false, reasons: [],
    subject: { uid: ids.seed, kind: file, kindLabel: 'Скрипт', label: 'Runtime', assertions: expect.arrayContaining([presence]) },
    owners: { modules: [ids.first, ids.second].sort(), components: [ids.one, ids.two].sort() },
    items: [...equalDepth(3, 'first', 'second'), ...equalDepth(4, 'one', 'two')],
    links: expect.arrayContaining([
      expect.objectContaining({ kind: 'example.contains', from: ids.nested, to: ids.seed, assertions: [presence] }),
      expect.objectContaining({ kind: 'example.unit-folder', from: ids.first, to: ids.root, assertions: [presence] }),
      expect.objectContaining({ kind: 'example.implementation', from: ids.two, to: ids.second, assertions: [presence] }),
    ]),
  });
  expect((await ask('owner', { entity: ids.isolated })).owners).toEqual({ modules: [], components: [] });
});

test('dependencies obey the declared physical orientation, depth and the unique-node budget', async () => {
  expect(await ask('dependencies', { entity: ids.reader, direction: 'out' })).toMatchObject({
    cap: { nodes: 50, depth: 1 }, items: [item('seed', 1)], truncated: true, reasons: ['depth'],
  });
  expect(await ask('dependencies', { entity: ids.seed, direction: 'in', depth: 2 })).toMatchObject({
    items: [...equalDepth(1, 'extra', 'reader'), ...equalDepth(2, 'entry', 'isolated')],
    truncated: false, reasons: [],
  });
  const first = equalDepth(1, 'extra', 'reader')[0]!;
  expect(await ask('dependencies', { entity: ids.seed, direction: 'in', limit: 1 })).toMatchObject({
    items: [first], truncated: true, reasons: ['nodes', 'depth'],
  });
  expect(await ask('dependencies', { entity: ids.seed, direction: 'in', limit: 2, depth: 2 })).toMatchObject({
    items: equalDepth(1, 'extra', 'reader'), truncated: true, reasons: ['nodes'],
  });
  expect(await ask('dependencies', { entity: ids.extra, direction: 'out', limit: 3, depth: 3 })).toMatchObject({
    items: [item('seed', 1), item('entry', 2), item('reader', 3)], truncated: false, reasons: [],
  });
});

test('impact takes dependant paths from the target, contents and owners without opening sibling scopes', async () => {
  const result = await ask('impact', { entity: ids.seed, depth: 5 });
  expect(result).toMatchObject({
    items: [...equalDepth(1, 'extra', 'reader'), ...equalDepth(2, 'entry', 'isolated'), item('consumer', 4)],
    truncated: false, reasons: [],
  });
  expect(JSON.stringify(result.items)).not.toContain(ids.bystander);
  expect(JSON.stringify(result.nodes)).not.toContain(ids.repository);
  expect(await ask('impact', { entity: ids.nested, depth: 2 })).toMatchObject({
    items: expect.arrayContaining([item('reader', 2), item('bystander', 2)]), truncated: true, reasons: ['depth'],
  });
});

test('search distinguishes homonyms, matches a literal synonym and gives proof for both fields', async () => {
  const result = await ask('search', { text: '  rUnTiMe  ' });
  expect(result).toMatchObject({
    cap: { nodes: 50, depth: null }, truncated: false, reasons: [],
    hits: [
      { entity: { uid: ids.seed, kind: file, kindLabel: 'Script' }, match: { field: 'label', value: 'Runtime' } },
      { entity: { uid: ids.first, kind: moduleKind, kindLabel: 'Unit' }, match: { field: 'label', value: 'Runtime' } },
    ],
  });
  expect(await ask('search', { text: 'runtime', limit: 1 })).toMatchObject({ truncated: true, reasons: ['nodes'], hits: [{ entity: { uid: ids.seed } }] });
  expect(await ask('search', { text: 'runtime', kinds: [file], limit: 1 })).toMatchObject({ truncated: false, reasons: [] });
  expect(await ask('search', { text: ' %ENGINE' })).toMatchObject({
    hits: [{
      entity: { uid: ids.seed, assertions: expect.arrayContaining([
        presence, expect.objectContaining({ property: 'label', source: TEST_SOURCE_UID }),
        expect.objectContaining({ property: 'aliases', source: TEST_SOURCE_UID }),
      ]) },
      match: { field: 'aliases', value: 'Fast %Engine' },
    }],
  });
  expect(await ask('search', { text: 'Fast _Engine' })).toMatchObject({ hits: [], truncated: false, reasons: [] });
  expect(await ask('search', { text: 'STRASSE' })).toMatchObject({ hits: [{ match: { field: 'aliases', value: 'Straße' } }] });
  expect(await ask('search', { text: 'ДВИЖОК' })).toMatchObject({ hits: [{ match: { field: 'aliases', value: 'Быстрый движок' } }] });
});

test('typed refusals identify the precise request field', async () => {
  for (const [tool, args, code, path] of [
    ['owner', { entity: ids.seed, contractVersion: 'stale' }, 'CONTRACT_CONFLICT', '/contractVersion'],
    ['owner', { entity: ids.first }, 'END_KIND_INVALID', '/entity'],
    ['impact', { entity: ids.repository, depth: 2 }, 'END_KIND_INVALID', '/entity'],
    ['impact', { entity: ids.seed, limit: 2, depth: 3 }, 'SCHEMA_INVALID', '/depth'],
    ['owner', { entity: 'bad-uuid' }, 'SCHEMA_INVALID', '/entity'],
    ['dependencies', { entity: '019a0000-0000-7000-8000-000000000099', direction: 'out' }, 'TARGET_MISSING', '/entity'],
    ['search', { text: 'runtime', kinds: ['example.unknown'] }, 'SCHEMA_INVALID', '/kinds/0'],
    ['search', { text: ' ' }, 'SCHEMA_INVALID', '/text'],
    ['search', { text: 'a\0b' }, 'SCHEMA_INVALID', '/text'],
  ] as const) {
    expect(await call(tool, args)).toMatchObject({ isError: true, answer: { error: { code, path, retryable: false } } });
  }
});

test('the real product stdio transport advertises the published revision and returns graph proof', async () => {
  const output: string[] = [];
  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'development-fixture', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'impact', arguments: { entity: ids.seed, depth: 2, contractVersion: version } } },
    { id: 4, method: 'tools/call', params: { name: 'search', arguments: { text: '%engine', contractVersion: version } } },
    { id: 5, method: 'tools/call', params: { name: 'search', arguments: { text: '%engine', contractVersion: 'stale' } } },
  ].map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n';
  const status = await serveProductMcp({ productFolder: folder, home, input: (async function* () { yield messages; })(), output: { write: text => output.push(text) } });
  expect(status).toBe(0);
  const replies = new Map(output.flatMap(chunk => chunk.trim().split('\n')).map(line => {
    const reply = JSON.parse(line);
    return [reply.id, reply.result];
  }));
  for (const name of ['impact', 'owner', 'dependencies', 'search']) {
    const tool = replies.get(2).tools.find((tool: { name: string }) => tool.name === name);
    expect(tool.inputSchema).toMatchObject({ required: expect.arrayContaining(['contractVersion']), properties: { contractVersion: { const: version } } });
  }
  expect(JSON.parse(replies.get(3).content[0].text)).toMatchObject({
    subject: { uid: ids.seed, assertions: expect.arrayContaining([presence]) }, truncated: true, reasons: ['depth'],
    items: expect.arrayContaining([item('entry', 2)]),
  });
  expect(JSON.parse(replies.get(4).content[0].text)).toMatchObject({ hits: [{ entity: { uid: ids.seed } }] });
  expect(replies.get(5).isError).toBe(true);
  expect(JSON.parse(replies.get(5).content[0].text)).toMatchObject({ error: { code: 'CONTRACT_CONFLICT' } });
});

test('search finds typed synonyms on published kinds created before explicit naming slots', async () => {
  expect(await ask('search', { text: 'retained alternative name' })).toMatchObject({
    hits: [{ entity: { uid: ids.first, kindLabel: 'Unit' }, match: { field: 'synonyms', value: 'Retained alternative name' } }],
  });
});

test('local MCP merges same-kind duplicates and unmerges them through the durable writer', async () => {
  const primary = ref(file, 'review-main.ts');
  const duplicate = ref(file, 'review-copy.ts');
  const content = 'Both paths describe the same reviewed script.';
  const snapshot = { kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(content)) } };
  const evidence = [{ target: snapshot }];
  const members = await db.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { ...primary, ...common, validFrom: '2020-01-01T00:00:00Z', values: { label: 'Reviewed Script', aliases: ['Current Script Alias'] } },
        { ...snapshot, ...common, values: { content } },
      ], removals: [],
    });
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...duplicate, ...common, validFrom: '2021-01-01T00:00:00Z', values: { label: 'Former Script', aliases: ['Archived Script Alias'] } }],
      edges: [primary, duplicate].map(entry => ({ ...common, kind: 'example.contains', from: refs.root, to: entry })),
      removals: [],
    });
    const { rows } = await tx.query<{ uid: string }>("SELECT uid::text FROM node WHERE key->>'name'=ANY($1::text[]) ORDER BY id", [[primary.key.name, duplicate.key.name]]);
    return rows.map(row => row.uid);
  });

  const replies = new Map<number, { result?: { isError?: boolean; content?: readonly { text: string }[]; tools?: readonly { name: string }[] } }>();
  const request = (method: string, id?: number, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n';
  const send = (id: number, name: string, args: Record<string, unknown>) => request('tools/call', id, { name, arguments: args });
  const result = (id: number) => {
    const reply = replies.get(id);
    if (reply?.result?.content === undefined) throw new Error(`No MCP result for request ${id}: ${JSON.stringify(reply)}`);
    return { isError: reply.result.isError === true, answer: JSON.parse(reply.result.content[0]!.text) };
  };
  const merge = { members, kind: file, edges: ['example.contains'], decision: 'sure', reason: 'Checked against the snapshot', evidence, contractVersion: version, operationKey: 'review-merge' };
  async function* input() {
    yield request('initialize', 1, { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'reviewer', version: '1' } });
    yield request('notifications/initialized');
    yield request('tools/list', 2);
    expect(replies.get(2)?.result?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['graph_merge_duplicates', 'graph_unmerge']));
    yield send(3, 'graph_merge_duplicates', { ...merge, operationKey: 'reject-cross-kind', members: [members[0], ids.first] });
    expect(JSON.stringify(result(3))).toContain('END_KIND_INVALID');
    yield send(4, 'graph_merge_duplicates', merge);
    const merged = result(4);
    const mergeUid = merged.answer.uid;
    expect(merged).toMatchObject({ isError: false, answer: { kind: 'system.merge' } });
    expect(typeof mergeUid).toBe('string');
    yield send(5, 'graph_merge_duplicates', merge);
    expect(result(5)).toEqual(merged);
    yield send(6, 'search', { text: 'former script', contractVersion: version });
    expect(result(6)).toMatchObject({ isError: false, answer: {
      hits: [{ entity: { uid: members[0], kindLabel: 'Script' }, match: { field: 'aliases', value: 'Former Script' } }],
    } });
    yield send(7, 'graph_unmerge', { mergeUid, reason: 'Restore the separately reviewed script', evidence, contractVersion: version, operationKey: 'review-unmerge' });
    expect(result(7)).toMatchObject({ isError: false, answer: { kind: 'system.merge', uid: mergeUid } });
    yield send(8, 'search', { text: 'former script', contractVersion: version });
    expect(result(8)).toMatchObject({ isError: false, answer: {
      hits: [{ entity: { uid: members[1], kindLabel: 'Script' }, match: { field: 'label', value: 'Former Script' } }],
    } });
    yield send(9, 'search', { text: 'runtime', contractVersion: version });
    expect(result(9)).toMatchObject({ isError: false, answer: { hits: [
      { entity: { uid: ids.seed, kindLabel: 'Script' } }, { entity: { uid: ids.first, kindLabel: 'Unit' } },
    ] } });
    for (const [id, text, uid] of [[10, 'Current Script Alias', members[0]], [11, 'Archived Script Alias', members[1]]] as const) {
      yield send(id, 'search', { text, contractVersion: version });
      expect(result(id)).toMatchObject({ isError: false, answer: {
        hits: [{ entity: { uid }, match: { field: 'aliases', value: text } }],
      } });
    }
  }
  const status = await mcpCommand(['--product', folder, '--home', home, '--as-person'], { ...serialMcpFixture(input(), line => {
    const reply = JSON.parse(line);
    replies.set(reply.id, reply);
  }) });
  expect(status).toBe(0);
  expect(replies.has(11)).toBe(true);
});

describe('merged vertices', () => {
  let survivor: string;
  let member: string;
  let caller: string;
  let labelAssertion: string;
  let synonymAssertion: string;
  const canonical = ref(file, 'survivor.ts');
  const historical = ref(file, 'member.ts');
  const neighbour = ref(file, 'caller.ts');

  beforeAll(async () => {
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...canonical, ...common, validFrom: '2020-01-01T00:00:00Z', values: { label: 'Older name' } }],
        removals: [],
      });
      const content = 'The old and new names refer to the same module file.';
      const evidence = { kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(content)) } };
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { ...historical, ...common, validFrom: '2021-01-01T00:00:00Z', values: { label: 'Merged label', aliases: ['Former alias'] } },
          { ...neighbour, ...common, values: { label: 'Client file' } },
          { ...evidence, ...common, values: { content } },
        ],
        edges: [
          { ...common, kind: 'example.used-by', from: neighbour, to: historical },
          { ...common, kind: 'example.used-by', from: historical, to: neighbour },
          { ...common, kind: 'example.contains', from: refs.nested, to: historical },
        ],
        removals: [],
      });
      const { rows } = await tx.query<{ id: string; uid: string; name: string }>(
        "SELECT n.id::text, n.uid::text, n.key->>'name' AS name FROM node n JOIN entity e ON e.id=n.entity_id WHERE e.name=$1 AND n.key->>'name'=ANY($2::text[])",
        [file, [canonical, historical, neighbour].map(entry => entry.key.name)],
      );
      const identity = (entry: typeof canonical) => rows.find(row => row.name === entry.key.name)!;
      survivor = identity(canonical).uid;
      member = identity(historical).uid;
      caller = identity(neighbour).uid;
      const opinions = await loadAssertions(tx, 'vertex', file, ['label', 'aliases'], [Number(identity(historical).id)]);
      labelAssertion = opinions.find(row => row.property === 'label')!.id;
      synonymAssertion = opinions.find(row => row.property === 'aliases')!.id;
      const merge = { kind: 'system.merge', key: {}, uid: crypto.randomUUID() };
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...merge, ...common, values: { state: 'ACTIVE', reason: 'Both names refer to the same file' }, evidence: [{ target: evidence }] }],
        edges: [
          ...[survivor, member].map(uid => ({ ...common, kind: 'system.merge-member', from: merge, to: { kind: file, key: {}, uid }, discriminator: uid })),
          { ...common, kind: 'system.merge-survivor', from: merge, to: { kind: file, key: {}, uid: survivor }, discriminator: survivor },
        ],
        removals: [],
      });
    });
  });

  test('search selects merged labels and synonyms on the surviving vertex with their original assertions', async () => {
    const entity = { uid: survivor, label: 'Merged label', assertions: expect.arrayContaining([
      expect.objectContaining({ property: 'label', uid: labelAssertion }),
    ]) };
    expect(await ask('search', { text: 'merged label', kinds: [file], limit: 1 })).toMatchObject({
      hits: [{ entity, match: { field: 'label', value: 'Merged label' } }], truncated: false, reasons: [],
    });
    expect(await ask('search', { text: 'former alias', kinds: [file], limit: 1 })).toMatchObject({
      hits: [{ entity: { ...entity, assertions: expect.arrayContaining([
        expect.objectContaining({ property: 'label', uid: labelAssertion }),
        expect.objectContaining({ property: 'aliases', uid: synonymAssertion }),
      ]) }, match: { field: 'aliases', value: 'Former alias' } }],
      truncated: false, reasons: [],
    });
    expect(await ask('search', { text: 'older name', kinds: [file] })).toMatchObject({ hits: [] });
  });

  test('walk proof connects projected nodes while preserving the stored edge endpoints', async () => {
    const outgoing = await ask('dependencies', { entity: survivor, direction: 'out' });
    expect(outgoing).toMatchObject({ subject: { uid: survivor }, items: [{ uid: caller, depth: 1 }] });
    const links = developmentLinkSchema.array().parse(outgoing.links);
    expect(links).toMatchObject([{ from: caller, to: member, projectedEnds: { from: caller, to: survivor } }]);
    expect(await ask('impact', { entity: survivor, depth: 1 })).toMatchObject({
      items: [{ uid: caller, depth: 1 }],
      links: expect.arrayContaining([expect.objectContaining({ from: member, to: caller, projectedEnds: { from: survivor, to: caller } })]),
    });
    expect(await ask('owner', { entity: survivor })).toMatchObject({
      owners: { modules: [ids.first, ids.second].sort() },
      links: expect.arrayContaining([expect.objectContaining({
        from: ids.nested, to: member, projectedEnds: { from: ids.nested, to: survivor },
      })]),
    });
  });
});

test('an edge withdrawal and a republished catalogue take effect in the next snapshot', async () => {
  await db.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edgeRemovals: [retracted] });
  });
  expect(await ask('dependencies', { entity: ids.seed, direction: 'in', depth: 2 })).toMatchObject({
    items: [...equalDepth(1, 'extra', 'reader'), item('isolated', 2)],
    truncated: false, reasons: [],
  });
  writeCatalogue('ru', false);
  await publishValidatedManifests(db, validatedCatalogue(), contract);
  expect(await call('owner', { entity: ids.seed })).toMatchObject({ isError: true, answer: { error: { code: 'CONTRACT_CONFLICT', path: '/contractVersion' } } });
  const { revision } = await product.requestCatalogue();
  expect(revision).not.toBe(version);
  expect(await call('owner', { entity: ids.seed, contractVersion: revision })).toMatchObject({
    isError: true, answer: { error: { code: 'CONTRACT_CONFLICT', path: '/semantic-bindings/development.file' } },
  });
});

test('impact refuses a declared parent slot without a compatible far endpoint', async () => {
  writeCatalogue('en', true, 'example.file-repository');
  await publishValidatedManifests(db, validatedCatalogue(), contract);
  const { revision } = await product.requestCatalogue();
  expect(await call('impact', { entity: ids.seed, depth: 2, contractVersion: revision })).toMatchObject({
    isError: true, answer: { error: { code: 'CONTRACT_CONFLICT', path: '/semantic-bindings/development.file/edges/parent',
      actual: 'example.file-repository' } },
  });
});
