import { activateGraphProducer, bindGraphProducer } from '../src/graph/producer-binding.js';
import { registerSystemSource } from '../src/graph/system-installation.js';
import { readKindAssertions, readKindsAssertions } from '../src/graph/records.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import {reconcileDisputes,resolveDispute} from '../src/graph/disputes.js';
import {readDispute} from '../src/graph/dispute-read.js';
import { writeAssertion } from '../src/graph/write.js';
import { keyUid } from '../src/graph/uid.js';
import { createHash } from 'node:crypto';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { byCodePoint } from '../src/model/order.js';
/**
 * The GraphQL executor on a real store (decision 0036, sections 2 to 5): one fixture product, one prepared graph, and
 * the operations a page and an agent ask: a field, an edge both ways, a backlink, a contested value, a filtered and
 * paged list, a catalogue entity, the depth refusal, and the statement count of a list with one edge per row.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner, OuterTransaction } from '../src/adapters/database-owner.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { assertionValueTableName, type EdgeDraft, type VertexDraft } from '../src/graph/contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { readKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { executeGraphql, type MessageBody } from '../src/graph/graphql-execute.js';
import { ReadContext, searchExcerpt, searchableKinds } from '../src/graph/graphql-read.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { readFolderTemplates, readTemplatesOf } from './page-templates-fixture.js';
import { SQL_TRANSACTION_KINDS } from '../src/sql-driver.js';
import { composePage, type Bootstrap } from '../src/page-contract/index.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

let root = '';
let folder = '';
let owner: DatabaseOwner;
let manifest: ReturnType<typeof readKinds> extends { present: true; manifest: infer M } ? M : never;
let contract: ReturnType<typeof graphContractOf>;
let searchManifest: KindsManifest;
let repositoryId = '';
let repository2Id = '';
let repository3Id = '';
let fileA = '';
let fileB = '';

/** The operation's answer, with any error thrown rather than read as a smaller result. */
async function graphql(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const answer = await executeGraphql(owner, { manifest, folder }, { query, ...(variables === undefined ? {} : { variables }) });
  const body = answer.body as MessageBody;
  if (body.errors !== undefined) throw new Error(`HTTP ${String(answer.status)}: ${body.errors.map((error) => error.message).join('; ')}`);
  return body.data as Record<string, unknown>;
}

/** The refusal one operation answers, when it is refused. */
async function refusal(query: string): Promise<{ status: number; code: string | undefined; message: string }> {
  const answer = await executeGraphql(owner, { manifest, folder }, { query });
  const body = answer.body as MessageBody;
  return { status: answer.status, code: body.errors?.[0]?.extensions?.code, message: body.errors?.[0]?.message ?? '' };
}

/** An owner whose statements are counted, so a batch is told apart from a query per row. */
function countingOwner(): { owner: DatabaseOwner; statements: () => number } {
  let count = 0;
  const wrap = (transaction: OuterTransaction): OuterTransaction => ({
    ...transaction,
    query: (sql: string, values?: readonly unknown[]) => { count += 1; return transaction.query(sql, values); },
  });
  return {
    owner: {
      ...owner,
      transaction: (kind, work) => owner.transaction(kind, (transaction) => work(wrap(transaction))),
      run: (work) => owner.run((transaction) => work(wrap(transaction))),
    },
    statements: () => count,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-graphql-executor-'));
  folder = join(root, 'product');
  mkdirSync(join(folder, 'madarch/kinds/demo/core'), { recursive: true });
  mkdirSync(join(folder, 'templates'), { recursive: true });
  writeFileSync(join(folder, 'templates/entity.yaml'), 'template: entity\nsections: []\n');
  // The starter's catalogue template composes into one operation over the catalogue (decision 0036, section 6).
  writeFileSync(join(folder, 'templates/catalogue.yaml'), readFileSync(join(import.meta.dir, '..', 'catalog/templates/pages/catalogue.yaml'), 'utf8'));
  writeFileSync(join(folder, 'templates/home.yaml'), 'template: home\nsections: []\n');
  // A record template and an entity's own template: the bootstrap names both, and an entity answers the one it opens.
  writeFileSync(join(folder, 'templates/record.yaml'), 'template: record\nextends: entity\nrecords: [demo.file]\nsections:\n  - id: files\n    component: table\n    after: header\n    query: |\n      id\n      label\n    params:\n      path: .\n      columns: [{ label: { en: Label }, path: label }]\n');
  writeFileSync(join(folder, 'templates/own.yaml'), 'template: own\nextends: entity\nentities: [own-entity]\nsections: []\n');
  // One role leads the demo area and reads its files: the frame's purposes and audiences, and the role's leading groups.
  const catalog = readFileSync(join(import.meta.dir, 'graphql/fixture-product-catalog.yaml'), 'utf8')
    .replace('language: en\n', 'language: en\nroles:\n  developer: { lead: [demo] }\n');
  writeFileSync(join(folder, 'madarch/catalog.yaml'), catalog + `
- name: demo.source-repository
  from: [demo.source]
  to: [demo.repository]
  cardinality:
    from: {min: 1, max: 1}
    to: {min: 0, max: null}
  labels:
    en: {out: belongs to, in: sources}
    ru: {out: принадлежит, in: исходники}
  on-parent-delete: restrict
`);
  writeFileSync(join(folder, 'madarch/kinds/demo/core/demo.repository.yaml'), readFileSync(join(import.meta.dir, 'graphql/fixture-product-demo.repository.yaml'), 'utf8'));
  writeFileSync(join(folder, 'madarch/kinds/demo/core/demo.file.yaml'), readFileSync(join(import.meta.dir, 'graphql/fixture-product-demo.file.yaml'), 'utf8')
    .replace('purpose: structure\n', 'purpose: structure\naudience: [developer]\n'));
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  writeFileSync(join(folder, 'madarch/kinds/demo/core/demo.source.yaml'), `id: demo.source
purpose: structure
definition: A source text fixture.
description: {en: A source text fixture., ru: Исходный текст для проверки.}
sources: [https://example.test/standard]
acquisition: [document]
relation-constraints: {out: [], in: []}
template-policy: page
source: graph
fields:
  - {name: path, type: text, producers: [agent]}
  - {name: blob, type: text, producers: [agent]}
key: [path]
derives-from: [demo.repository]
key-edges:
  - {role: repository, edge: demo.source-repository, side: from}
file-text: {repository: repository, path: path, blob: blob}
labels:
  en: {one: Source, many: Sources}
  ru: {one: Источник, many: Источники}
`);
  const metricFile = join(folder, 'madarch/kinds/demo/core/demo.metric.yaml');
  writeFileSync(metricFile, `id: demo.metric
purpose: structure
definition: A numbered observation.
description: {en: A numbered observation., ru: Нумерованное наблюдение.}
sources: [https://example.test/standard]
acquisition: [document]
relation-constraints: {out: [], in: []}
template-policy: page
source: graph
fields:
  - {name: number, type: integer, producers: [agent]}
key: [number]
labels:
  en: {one: Metric, many: Metrics}
  ru: {one: Метрика, many: Метрики}
`);
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture product holds no manifest');
  if (read.manifest.findings.length > 0) throw new Error(read.manifest.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  // The numeric kind belongs to the search fixture only. Keep the published catalogue of the other tests intact.
  searchManifest = read.manifest;
  const kinds = new Map(read.manifest.kinds);
  kinds.delete('demo.metric');
  manifest = { ...read.manifest, kinds } as never;
  rmSync(metricFile);
  // Every declared edge kind has its table (owner's rule): the manifest's own declaration is the contract.
  const schemaManifest = { ...read.manifest, kinds: new Map(read.manifest.kinds) };
  schemaManifest.kinds.set('demo.empty', { ...read.manifest.kinds.get('demo.repository')!, name: 'demo.empty' });
  contract = withManifestContract(graphContractOf(schemaManifest));

  owner = await createTestDatabaseOwner({ graphContract: contract });
  const repository = (name: string) => ({ kind: 'demo.repository', key: { name } });
  const file = (path: string) => ({ kind: 'demo.file', key: { path }, keyEdges: { repository: repository('r1') } });
  const big = 'x'.repeat(2_200_000);
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await bindTestWriteCapability(tx, contract, '7692c3ad-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { kind: 'demo.source', key: {path: 'sample.ts'}, keyEdges: {repository: repository('r1')}, values: {blob: 'source-blob'}, producer: 'one', producerVersion: '1' },
        { kind: 'demo.repository', key: { name: 'r1' }, values: { url: 'https://one.test', size: 2, archived: true }, producer: 'one', producerVersion: '1' },
        { ...file('a.ts'), values: { lines: 10, language: 'TypeScript' }, producer: 'one', producerVersion: '1' },
        { ...file('b.ts'), values: { lines: 20 }, producer: 'one', producerVersion: '1' },
        { ...file('c.ts'), values: {}, producer: 'one', producerVersion: '1' },
      ],
      edges: [
        { kind: 'demo.file-primary', from: file('a.ts'), to: repository('r1'), producer: 'one', producerVersion: '1' },
        { kind: 'demo.file-preferred', from: file('a.ts'), to: repository('r1'), producer: 'one', producerVersion: '1' },
        { kind: 'demo.contains', from: repository('r1'), to: file('a.ts'), values: { position: 1 }, producer: 'one', producerVersion: '1' },
        { kind: 'demo.contains', from: repository('r1'), to: file('b.ts'), values: { position: 2 }, producer: 'one', producerVersion: '1' },
        { kind: 'demo.contains', from: repository('r1'), to: file('c.ts'), values: { position: 3 }, producer: 'one', producerVersion: '1' },
        { kind: 'demo.related', from: file('a.ts'), to: file('b.ts'), producer: 'one', producerVersion: '1' },
        { kind: 'demo.touched', from: file('a.ts'), to: file('b.ts'), discriminator: 'w2', values: { weight: 2, changed_at: '2026-01-01T00:00:00Z' }, producer: 'one', producerVersion: '1' },
        { kind: 'demo.touched', from: file('a.ts'), to: file('c.ts'), discriminator: 'w10', values: { weight: 10, changed_at: '2026-02-01T00:00:00Z' }, producer: 'one', producerVersion: '1' },
      ],
      removals: [],
    }, 1, { author: 'one@1' });
    await bindTestWriteCapability(tx, contract, '3fc4ccfe-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { kind: 'demo.repository', key: { name: 'r1' }, values: { url: 'https://two.test' }, producer: 'two', producerVersion: '1' },
        { ...file('a.ts'), values: {}, producer: 'two', producerVersion: '1' },
        { ...file('b.ts'), values: {}, producer: 'two', producerVersion: '1' },
      ],
      removals: [],
    }, 1, { author: 'two@1' });
    await reconcileDisputes(tx, contract);
    await bindTestWriteCapability(tx, contract, '7e2372f4-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'demo.repository', key: { name: 'r1' }, values: { description: 'B' }, producer: 'neutral', producerVersion: '1' }],
      removals: [],
    }, 1, { author: 'neutral@1' });
    await bindTestWriteCapability(tx, contract, 'b6234d2e-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { kind: 'demo.repository', key: { name: 'r1' }, values: { description: 'Hello' }, lang: 'en', producer: 'english', producerVersion: '1' },
        { kind: 'demo.repository', key: { name: 'r1' }, values: { description: 'Привет' }, lang: 'ru', producer: 'russian', producerVersion: '1' },
      ],
      removals: [],
    }, 1, { author: 'translated@1' });
    await bindTestWriteCapability(tx, contract, '8b5b9db0-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { kind: 'demo.repository', key: { name: 'r2' }, values: { description: 'Second' }, producer: 'three', producerVersion: '1' },
        { kind: 'demo.repository', key: { name: 'r3' }, values: { description: big }, producer: 'three', producerVersion: '1' },
      ],
      removals: [],
    }, 1, { author: 'three@1' });
  });
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  if (validation.value !== undefined) await publishValidatedManifests(owner, validation.value);
  const ids = await owner.run(async (tx) => await tx.query<{ uid: string; entity: string; name: string | null; path: string | null }>(
    `SELECT n.uid::text AS uid, en.name AS entity, n.key->>'name' AS name, n.key->>'path' AS path FROM node n JOIN entity en ON en.id = n.entity_id WHERE en.name = ANY($1::text[])`,
    [['demo.repository', 'demo.file']],
  ));
  for (const row of ids.rows) {
    if (row.entity === 'demo.repository' && row.name === 'r1') repositoryId = row.uid;
    if (row.entity === 'demo.repository' && row.name === 'r2') repository2Id = row.uid;
    if (row.entity === 'demo.repository' && row.name === 'r3') repository3Id = row.uid;
    if (row.entity === 'demo.file' && row.path === 'a.ts') fileA = row.uid;
    if (row.entity === 'demo.file' && row.path === 'b.ts') fileB = row.uid;
  }
}, 120_000);

test('diagram neighbourhood refuses a deeper traversal of the real graph', async () => {
  const held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
  await expect(owner.transaction('snapshot', (tx) => new ReadContext(tx, manifest, publishedManifestOf(manifest), folder, 'en', 'test', held.templates, held.files, held.bodies, held.findings).diagramNeighbourhood(repositoryId, 2, 'en'))).rejects.toThrow('deeper diagram neighbourhoods are not supported');
});

afterAll(async () => {
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('the GraphQL executor', () => {
  test('temporal root selectors isolate valid and recorded snapshots', async () => {
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract, '7692c3ad-0000-7000-8000-000000000001');
      await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.file', key: { path: 'a.ts' }, keyEdges: { repository: { kind: 'demo.repository', key: { name: 'r1' } } }, values: { lines: 111 }, validFrom: '2099-01-01T00:00:00.000Z', producer: 'one', producerVersion: '1' }], edges: [], removals: [], edgeRemovals: [] });
    });
    const data = await graphql(`query ($id: ID!) {
      present: entity(id: $id, validAt: "2027-01-01T00:00:00.000Z") { ... on KindDemoFile { lines } }
      future: entity(id: $id, validAt: "2100-01-01T00:00:00.000Z") { ... on KindDemoFile { lines } }
      beforeRecording: entity(id: $id, recordedAt: "2000-01-01T00:00:00.000Z") { id }
    }`, { id: fileA });
    expect(data['present']).toEqual({ lines: 10 });
    expect(data['future']).toEqual({ lines: 111 });
    expect(data['beforeRecording']).toBeNull();
  });

  test('a pinned context hides assertion identities recorded after its ancestor snapshot', async () => {
    const held = await owner.transaction('write', async (tx) => {
      const branch = await tx.query<{ id: string }>(`INSERT INTO context(parent,ref,parent_recorded_seq) VALUES(1,'graphql-pinned-header',-1) RETURNING id::text`);
      await bindTestWriteCapability(tx, contract, '7692c3ad-0000-7000-8000-000000000001');
      await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.file', key: { path: 'a.ts' }, keyEdges: { repository: { kind: 'demo.repository', key: { name: 'r1' } } }, values: { lines: 10 }, producer: 'one', producerVersion: '1' }], edges: [], removals: [] });
      const assertion = await tx.query<{ uid: string }>(`SELECT n.uid::text FROM assertion a JOIN node n ON n.id=a.assertion_id JOIN assertion_vertex_subject s ON s.assertion_id=a.assertion_id JOIN edge subject_edge ON subject_edge.id=s.subject_edge_id JOIN node subject ON subject.id=subject_edge.to_node JOIN entity k ON k.id=subject.entity_id WHERE k.name='demo.file' AND subject.key->>'path'='a.ts' AND a.property='lines' ORDER BY a.recorded_sequence DESC LIMIT 1`);
      return { context: Number(branch.rows[0]!.id), uid: assertion.rows[0]!.uid };
    });
    const data = await graphql(`query ($id: ID!, $context: Int!) {
      current: entity(id: $id) { id kind }
      pinned: entity(id: $id, context: $context) { id kind }
    }`, { id: held.uid, context: held.context });
    expect(data['current']).toEqual({ id: held.uid, kind: 'system.assertion' });
    expect(data['pinned']).toBeNull();
  });

  test('sequence-pinned branches select inherited fields and SQL filters while local writes remain live', async () => {
    const { pinContext } = await import('../src/graph/context.js');
    const source = '019a0000-0000-7000-8000-000000000077';
    const write = async (context: number, name: string, url: string) => await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract, source, context);
      await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.repository', key: { name }, values: { url }, producer: 'fixture', producerVersion: '1' }], removals: [] }, context);
    });
    await write(1, 'sequence-inherited', 'old');
    const branch = Number(await owner.transaction('write', (tx) => pinContext(tx, '1', 'graphql-sequence-branch')));
    await write(1, 'sequence-inherited', 'later-parent');
    await write(1, 'sequence-after-pin', 'later-parent');
    await write(branch, 'sequence-local', 'local-first');
    await write(branch, 'sequence-local', 'local-latest');
    const data = await graphql(`query ($context: Int!) {
      inherited: allDemoRepository(context: $context, where: { name: { _eq: "sequence-inherited" }, url: { _eq: "old" } }) { totalCount edges { node { name url urlAssertions { value } } } }
      local: allDemoRepository(context: $context, where: { name: { _eq: "sequence-local" }, url: { _eq: "local-latest" } }) { totalCount edges { node { url } } }
      hidden: allDemoRepository(context: $context, where: { name: { _eq: "sequence-after-pin" } }) { totalCount }
      current: allDemoRepository(where: { name: { _eq: "sequence-inherited" }, url: { _eq: "later-parent" } }) { totalCount }
    }`, { context: branch });
    expect(data['inherited']).toEqual({ totalCount: 1, edges: [{ node: { name: 'sequence-inherited', url: 'old', urlAssertions: [{ value: 'old' }] } }] });
    expect(data['local']).toEqual({ totalCount: 1, edges: [{ node: { url: 'local-latest' } }] });
    expect(data['hidden']).toEqual({ totalCount: 0 });
    expect(data['current']).toEqual({ totalCount: 1 });
  });

  test('stable keys resolve entities without guessing a kind or leaking missing keys', async () => {
    const data = await graphql(`query { entityByKey(kind: "demo.repository", key: {name: "r1"}) { id label } missing: entityByKey(kind: "demo.repository", key: {name: "absent"}) { id } undeclared: entityByKey(kind: "missing.kind", key: {name: "r1"}) { id } }`);
    expect(data['entityByKey']).toEqual({ id: repositoryId, label: 'r1' });
    expect(data['missing']).toBeNull();
    expect(data['undeclared']).toBeNull();
  });

  test('generic relations filter, sort, page and inherit the nested entity', async () => {
    const query = `query ($id: ID!, $after: String) { entity(id: $id) { related(edge: "demo.contains", kinds: ["demo.file"], where: {lines: {_gte: 10}}, orderBy: [{field: "lines", direction: DESC}], first: 1, after: $after) { totalCount pageInfo { endCursor hasNextPage } edges { node { id label related(edge: "demo.contains", inverse: true) { totalCount edges { node { id } } } } } } } }`;
    const first = await graphql(query, { id: repositoryId });
    const connection = (first['entity'] as any).related;
    expect(connection.totalCount).toBe(2);
    expect(connection.pageInfo.hasNextPage).toBe(true);
    expect(connection.edges[0].node.label).toBe('b.ts');
    expect(connection.edges[0].node.related).toMatchObject({ totalCount: 1, edges: [{ node: { id: repositoryId } }] });
    const second = await graphql(query, { id: repositoryId, after: connection.pageInfo.endCursor });
    expect((second['entity'] as any).related).toMatchObject({ totalCount: 2, pageInfo: {hasNextPage: false}, edges: [{ node: { label: 'a.ts' } }] });
    const invalid = await refusal(`{ related(id:"${repositoryId}",edge:"demo.contains",depth:4) {totalCount} }`);
    expect(invalid).toMatchObject({ status: 400, code: 'SCHEMA_INVALID', message: '/depth: expected integer from 1 to 3' });
  });


  test('an entity by id answers its fields and its reference', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { id kind label ... on KindDemoFile { path lines demoFileRepository(first: 1) { edges { node { node { ... on KindDemoRepository { name } } } } } } } }`, { id: fileA });
    const entity = data['entity'] as Record<string, unknown>;
    expect(entity['id']).toBe(fileA);
    expect(entity['kind']).toBe('demo.file');
    expect(entity['label']).toBe('a.ts');
    expect(entity['path']).toBe('a.ts');
    expect(entity['lines']).toBe(10);
    expect(entity['demoFileRepository']).toMatchObject({ edges: [{ node: { node: { name: 'r1' } } }] });
  });

  test('an edge answers both ways with its record and attribute', async () => {
    const from = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { demoContains(first: 10, orderBy: [{field: position}]) { totalCount edges { node { discriminator position node { ... on KindDemoFile { path } } } } } } } }`, { id: repositoryId });
    const repository = from['entity'] as Record<string, any>;
    expect(repository.demoContains.totalCount).toBe(3);
    expect(repository.demoContains.edges.map((edge: any) => edge.node.node.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(repository.demoContains.edges[0].node.position).toBe(1);
    expect(repository.demoContains.edges[0].node.discriminator).toBe('');
    const to = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoFile { demoContainsOf(first: 10) { edges { node { node { ... on KindDemoRepository { name } } } } } } } }`, { id: fileA });
    const file = to['entity'] as Record<string, any>;
    expect(file.demoContainsOf.edges[0].node.node.name).toBe('r1');
  });

  test('a backlink names the inverse field and the vertex it comes from', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { backlinks(first: 10) { totalCount edges { node { relation from { ... on KindDemoRepository { name } } } } } } }`, { id: fileA });
    const entity = data['entity'] as Record<string, any>;
    expect(entity.backlinks.totalCount).toBe(1);
    expect(entity.backlinks.edges[0].node.relation).toBe('demoContainsOf');
    expect(entity.backlinks.edges[0].node.from.name).toBe('r1');
  });

  test('two producers that disagree give null, contested and both opinions', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { url urlAssertions { value source { id } } contested } } }`, { id: repositoryId });
    const repository = data['entity'] as Record<string, any>;
    expect(repository.url).toBe('https://two.test');
    expect(repository.contested).toContain('url');
    expect(repository.urlAssertions.map((one: any) => one.value).sort()).toEqual(['https://one.test', 'https://two.test']);
    expect(repository.urlAssertions.map((one: any) => one.source.id).sort()).toEqual(['3fc4ccfe-0000-7000-8000-000000000001', '7692c3ad-0000-7000-8000-000000000001']);
  });

  test('details answer every declared field with its value, its mark and its assertions', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { details { name type key value contested assertions { source { id } value selected } } } }`, { id: repositoryId });
    const details = (data['entity'] as Record<string, any>).details as Record<string, any>[];
    expect(details.map((one: Record<string, any>) => one.name)).toEqual(['archived', 'description', 'name', 'size', 'url']);
    const url = details.find((one: Record<string, any>) => one.name === 'url')!;
    expect(url.contested).toBe(true);
    expect(url.value).toBe('https://two.test');
    expect(url.assertions.map((one: Record<string, any>) => one.source.id).sort(byCodePoint)).toEqual([
      '3fc4ccfe-0000-7000-8000-000000000001', '7692c3ad-0000-7000-8000-000000000001',
    ]);
    expect(url.assertions.filter((one: Record<string, any>) => one.selected).map((one: Record<string, any>) => one.value)).toEqual(['https://two.test']);
    const size = details.find((one: Record<string, any>) => one.name === 'size')!;
    expect(size).toMatchObject({ type: 'integer', key: false, value: 2, contested: false });
    const key = details.find((one: Record<string, any>) => one.name === 'name')!;
    expect(key.key).toBe(true);
    expect(key.value).toBe('r1');
    expect(key.assertions.filter((one: Record<string, any>) => one.selected).map((one: Record<string, any>) => one.value)).toEqual(['r1']);
  });

  test('trail names the containers outermost first', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { label trail { id kind label } } }`, { id: fileA });
    const trail = (data['entity'] as Record<string, any>).trail as Record<string, any>[];
    expect(trail.map((one) => one.label)).toEqual(['r1']);
    expect(trail[0]!.kind).toBe('demo.repository');
    const repository = await graphql(`query ($id: ID!) { entity(id: $id) { trail { id } } }`, { id: repositoryId });
    expect((repository['entity'] as Record<string, any>).trail).toEqual([]);
  });

  test('origin names the place the newest opinion rests on', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { origin } }`, { id: repositoryId });
    expect((data['entity'] as Record<string, any>).origin).toBeNull();
  });

  test('a list filters, orders and pages with a cursor', async () => {
    const first = await graphql(`{ allDemoFile(where: { path: { _contains: "." } }, orderBy: [{ field: path, direction: DESC }], first: 1) { totalCount pageInfo { hasNextPage endCursor } edges { node { path } } } }`);
    const page = first['allDemoFile'] as Record<string, any>;
    expect(page.totalCount).toBe(3);
    expect(page.edges.map((edge: any) => edge.node.path)).toEqual(['c.ts']);
    expect(page.pageInfo.hasNextPage).toBe(true);
    const rest = await graphql(`query ($after: String) { allDemoFile(orderBy: [{ field: path, direction: DESC }], first: 1, after: $after) { edges { node { path } } } }`, { after: page.pageInfo.endCursor });
    expect((rest['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['b.ts']);
  });

  test('a catalogue entity comes from what start publishes into the graph', async () => {
    const one = await graphql(`{ catalogueEntity(name: "demo.file") { name title definition group taken plugins fields { name type } derivesFrom { edges { node { name } } } } }`);
    const entry = one['catalogueEntity'] as Record<string, any>;
    expect(entry.name).toBe('demo.file');
    expect(entry.title).toBe('File');
    expect(entry.definition).toBe('A file of the demo.');
    expect(entry.group).toBe('demo');
    expect(entry.taken).toBe(true);
    expect(entry.fields.map((field: any) => field.name)).toContain('path');
    expect(entry.fields.find((field: any) => field.name === 'path').type).toBe('text');
    expect(entry.derivesFrom.edges.map((edge: any) => edge.node.name)).toEqual(['demo.repository']);
    const all = await graphql(`{ allCatalogueEntity(first: 10) { totalCount edges { node { name } } } }`);
    expect((all['allCatalogueEntity'] as Record<string, any>).totalCount).toBe(3);
  });

  test('a query deeper than seven levels is refused with LIMIT_DEPTH', async () => {
    const answer = await refusal(`{ allDemoRepository { edges { node { demoContains { edges { node { demoContainsOf { edges { node { node { ... on KindDemoFile { path } } } } } } } } } } } }`);
    expect(answer.code).toBe('LIMIT_DEPTH');
    expect(answer.message).toContain('the limit is 7');
  });

  test('a list of fifty entities with one edge each costs a small constant number of statements', async () => {
    const { pinContext } = await import('../src/graph/context.js');
    const context = Number(await owner.transaction('write', tx => pinContext(tx, '1', 'bounded-list-fixture')));
    const many: VertexDraft[] = [{ kind: 'demo.repository', key: { name: 'batch-budget' }, values: {}, producer: 'bulk', producerVersion: '1' }];
    const edges: EdgeDraft[] = [];
    // Fifty files, each with one incoming contains edge: the same shape a page's list has.
    for (let at = 0; at < 50; at += 1) {
      const key = { path: `bulk-${String(at)}.ts` };
      const keyEdges = { repository: { kind: 'demo.repository', key: { name: 'batch-budget' } } };
      many.push({ kind: 'demo.file', key, keyEdges, producer: 'bulk', producerVersion: '1' });
      edges.push({ kind: 'demo.contains', from: { kind: 'demo.repository', key: { name: 'batch-budget' } }, to: { kind: 'demo.file', key, keyEdges }, producer: 'bulk', producerVersion: '1' });
    }
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract, 'bf8348b4-0000-7000-8000-000000000001', context);
    await publishGraphDrafts(tx, contract, {
        vertices: many.map((one) => ({ ...one, producer: 'bulk', producerVersion: '1' })),
        edges: edges.map((one) => ({ ...one, producer: 'bulk', producerVersion: '1' })),
        removals: [],
      }, context, { author: 'bulk@1' });
    });
    const counted = countingOwner();
    const answer = await executeGraphql(counted.owner, { manifest, folder }, {
      query: `{ allDemoFile(context: ${context}, where: { path: { _contains: "bulk-" } }, first: 50) { edges { node { path demoContainsOf(first: 1) { edges { cursor } } } } } }`,
    });
    expect((answer.body as MessageBody).errors).toBeUndefined();
    const data = (answer.body as MessageBody).data as Record<string, unknown>;
    expect((data['allDemoFile'] as { edges: unknown[] }).edges).toHaveLength(50);
    expect(counted.statements()).toBeLessThan(12);
  }, 60_000);

  test('a field answers its typed value, not a JSON text (#1)', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { size archived description } } }`, { id: repositoryId });
    const repository = data['entity'] as Record<string, unknown>;
    expect(repository['size']).toBe(2);
    expect(repository['archived']).toBe(true);
    expect(repository['description']).toBe('Hello');
  });

  test('relation counts agree with the same connection when it returns a page', async () => {
    const answer = await graphql(`{
      allDemoFileAggregate { count }
      allDemoRepository(where: { name: { _eq: "r1" } }) {
        edges { node {
          countOnly: demoFileRepositoryOf(first: 1) { n: totalCount }
          connection: demoFileRepositoryOf(first: 1) { totalCount edges { cursor } }
        } }
      }
    }`);
    const node = (answer.allDemoRepository as { edges: { node: unknown }[] }).edges[0]?.node;
    expect(node).toMatchObject({
      countOnly: { n: 3 },
      connection: { totalCount: 3, edges: [{ cursor: expect.any(String) }] },
    });
  });

  test('a key reference answers its inverse, and an agreed non-key reference answers it once (#2, #5)', async () => {
    const keyed = await graphql(`{ allDemoRepository(where: { name: { _eq: "r1" } }) { edges { node { demoFileRepositoryOf(first: 10) { totalCount edges { node { node { ... on KindDemoFile { path } } } } } } } } }`);
    const repository = (keyed['allDemoRepository'] as Record<string, any>).edges[0].node;
    expect(repository.demoFileRepositoryOf.totalCount).toBe(3);
    expect(repository.demoFileRepositoryOf.edges.map((edge: any) => edge.node.node.path).sort(byCodePoint)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    const agreed = await graphql(`query ($r1: ID!, $r2: ID!) { r1: entity(id: $r1) { ... on KindDemoRepository { demoFilePrimaryOf(first: 10) { totalCount edges { node { node { ... on KindDemoFile { path } } } } } backlinks(first: 20) { edges { node { relation } } } } } r2: entity(id: $r2) { ... on KindDemoRepository { demoFilePrimaryOf(first: 10) { totalCount } } } }`, { r1: repositoryId, r2: repository2Id });
    const r1 = agreed['r1'] as Record<string, any>;
    expect(r1.demoFilePrimaryOf.totalCount).toBe(1);
    expect(r1.demoFilePrimaryOf.edges.map((edge: any) => edge.node.node.path)).toEqual(['a.ts']);
    expect(r1.backlinks.edges.filter((edge: any) => edge.node.relation === 'demoFilePrimaryOf')).toHaveLength(1);
    expect(r1.backlinks.edges.map((edge: any) => edge.node.relation)).toContain('demoFileRepositoryOf');
    expect((agreed['r2'] as Record<string, any>).demoFilePrimaryOf.totalCount).toBe(0);
  });

  test('a reference declared text answers its inverse and its backlink, not a database error (madarch-64o5.83)', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { demoFilePreferredOf(first: 10) { totalCount edges { node { node { ... on KindDemoFile { path } } } } } backlinks(first: 20) { edges { node { relation } } } } } }`, { id: repositoryId });
    const repository = data['entity'] as Record<string, any>;
    expect(repository.demoFilePreferredOf.totalCount).toBe(1);
    expect(repository.demoFilePreferredOf.edges.map((edge: any) => edge.node.node.path)).toEqual(['a.ts']);
    expect(repository.backlinks.edges.map((edge: any) => edge.node.relation)).toContain('demoFilePreferredOf');
  });

  test('pagination over a null order value neither skips nor repeats a row (#6)', async () => {
    const where = '{ path: { _in: ["a.ts", "b.ts", "c.ts"] } }';
    const first = await graphql(`{ allDemoFile(where: ${where}, orderBy: [{ field: lines }], first: 1) { pageInfo { endCursor hasNextPage } edges { node { path } } } }`);
    let page = first['allDemoFile'] as Record<string, any>;
    expect(page.edges.map((edge: any) => edge.node.path)).toEqual(['a.ts']);
    let after: string = page.pageInfo.endCursor;
    const seen: string[] = [];
    for (let at = 0; at < 4; at += 1) {
      const next = await graphql(`query ($after: String) { allDemoFile(where: ${where}, orderBy: [{ field: lines }], first: 1, after: $after) { pageInfo { endCursor hasNextPage } edges { node { path } } } }`, { after });
      page = next['allDemoFile'] as Record<string, any>;
      if (page.edges.length === 0) break;
      seen.push(page.edges[0].node.path);
      after = page.pageInfo.endCursor;
      if (!page.pageInfo.hasNextPage) break;
    }
    expect(seen).toEqual(['b.ts', 'c.ts']);
    const nullsFirst = await graphql(`{ allDemoFile(where: ${where}, orderBy: [{ field: lines, nulls: FIRST }], first: 1) { edges { node { path } } pageInfo { endCursor } } }`);
    const firstNull = nullsFirst['allDemoFile'] as Record<string, any>;
    expect(firstNull.edges.map((edge: any) => edge.node.path)).toEqual(['c.ts']);
    const afterNull = await graphql(`query ($after: String) { allDemoFile(where: ${where}, orderBy: [{ field: lines, nulls: FIRST }], first: 1, after: $after) { edges { node { path } } } }`, { after: firstNull.pageInfo.endCursor });
    expect((afterNull['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['a.ts']);
  });

  test('a bigint edge attribute orders by its number, not its text (#7)', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoFile { demoTouched(orderBy: [{ field: weight }], first: 10) { edges { node { weight } } } } } }`, { id: fileA });
    const file = data['entity'] as Record<string, any>;
    expect(file.demoTouched.edges.map((edge: any) => edge.node.weight)).toEqual(['2', '10']);
  });

  test('the starter catalogue template composes its header, and its kinds are the command read', async () => {
    const bootstrap: Bootstrap = {
      structureRevision: 'r',
      home: null,
      catalogueTemplate: 'entity',
      templates: ['catalogue', 'entity'].map((name) => ({ name, body: readFileSync(join(folder, 'templates', `${name}.yaml`), 'utf8') })),
      recordTemplates: [], ownTemplates: [], roles: [], roleLeads: [],
    };
    const page = composePage(bootstrap, { template: 'catalogue' });
    expect(page.findings).toEqual([]);
    // The header names the page in the template's own words, so it asks the graph nothing (ALX-3088): the catalogue's
    // kinds come from the command's own index read, and the page never lists them by a query of its own.
    expect(page.operation).not.toContain('s_header');
    expect(page.operation).toContain('catalogueIndex');
    expect(page.operation).not.toContain('s_kinds');
    const data = await graphql(page.operation, page.variables);
    expect(data).toHaveProperty('s_catalogue');
  });

  test('the bootstrap names the templates, the pages they open and the roles', async () => {
    const data = await graphql(`{ bootstrap { structureRevision home { id kind template } catalogueTemplate templates { name } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`);
    const held = data['bootstrap'] as Record<string, any>;
    expect(held.structureRevision).toHaveLength(64);
    // This fixture holds no home kind: the home is null, and the mechanisms's other names stand.
    expect(held.home).toBeNull();
    expect(held.catalogueTemplate).toBe('entity');
    expect(held.templates.map((one: any) => one.name).sort()).toEqual(['catalogue', 'entity', 'home', 'own', 'record']);
    expect(held.recordTemplates).toEqual([{ kind: 'demo.file', template: 'record' }]);
    expect(held.ownTemplates).toEqual([{ id: 'own-entity', template: 'own' }]);
    expect(Array.isArray(held.roles)).toBe(true);
    expect(held.roles).toEqual(['developer']);
    // The groups a role lists first, as the manifest declares them: the sidebar reads them with the bootstrap.
    expect(held.roleLeads).toEqual([{ role: 'developer', lead: ['demo'] }]);
  });

  test('the navigation names each kind\'s purpose and the roles it is meant for', async () => {
    const data = await graphql(`{ navigation { purposes { id } kinds { kind purpose audience } } }`);
    const navigation = data['navigation'] as Record<string, any>;
    expect(navigation.purposes.map((one: any) => one.id)).toEqual(['structure']);
    const kinds = new Map(navigation.kinds.map((one: any) => [one.kind, one]));
    expect(kinds.get('demo.file')).toMatchObject({ purpose: 'structure', audience: ['developer'] });
    expect(kinds.get('demo.repository')).toMatchObject({ purpose: 'structure', audience: null });
  });

  test('an entity answers the template its kind\'s record template names', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { kind template } }`, { id: fileA });
    expect((data['entity'] as Record<string, any>).template).toBe('record');
  });

  test('a catalogue entity\'s template is the product\'s catalogue template', async () => {
    const data = await graphql(`{ catalogueEntity(name: "demo.file") { kind template } }`);
    expect((data['catalogueEntity'] as Record<string, any>).template).toBe('entity');
  });

  test('a catalogue entry lists its records through its instances relation, one page at a time', async () => {
    const first = await graphql(`{ catalogueEntity(name: "demo.file") { instances(first: 2) { totalCount pageInfo { hasNextPage endCursor } edges { node { id kind label } } } } }`);
    const page = (first['catalogueEntity'] as Record<string, any>).instances;
    expect(page.totalCount).toBeGreaterThanOrEqual(3);
    expect(page.edges).toHaveLength(2);
    expect(page.edges.map((edge: any) => edge.node.kind)).toEqual(['demo.file', 'demo.file']);
    expect(page.pageInfo.hasNextPage).toBe(true);
    const rest = await graphql(`query ($after: String) { catalogueEntity(name: "demo.file") { instances(first: 2, after: $after) { edges { node { id } } } } }`, { after: page.pageInfo.endCursor });
    const ids = (rest['catalogueEntity'] as Record<string, any>).instances.edges.map((edge: any) => edge.node.id);
    expect(ids).not.toContain(page.edges[0].node.id);
  });

  test('a records table searches and sorts a kind by the label its readers see, without the kind declaring that field', async () => {
    // `demo.source` names its records by `path` and declares no field called `label`, which is what a template's records
    // table filters and sorts by (ALX-3426): the engine reads the label the entity answers to, not a field of one kind.
    const filtered = await graphql(`{ catalogueEntity(name: "demo.source") { instances(where: { label: { _contains: "sample" } }) { totalCount edges { node { label } } } } }`);
    expect((filtered['catalogueEntity'] as Record<string, any>).instances).toEqual({
      totalCount: 1, edges: [{ node: { label: 'sample.ts' } }],
    });
    const ordered = await graphql(`{ catalogueEntity(name: "demo.source") { instances(orderBy: [{ field: "label", direction: "ASC" }]) { edges { node { label } } } } }`);
    expect((ordered['catalogueEntity'] as Record<string, any>).instances.edges.map((edge: any) => edge.node.label)).toEqual(['sample.ts']);
    // A name the kind does not declare, and that is no label either, is still refused by name rather than answered empty.
    const typo = await executeGraphql(owner, { manifest, folder }, {
      query: '{ catalogueEntity(name: "demo.source") { instances(where: { lable: { _contains: "s" } }) { totalCount } } }',
    });
    const refused = (typo.body as MessageBody).errors?.[0];
    expect(refused?.message).toContain('field of demo.source');
    expect(refused?.extensions?.path).toBe('/where/lable');
  });

  test('the wiki search covers the kinds the product declares, never the engine records published beside them', async () => {
    // The published manifest carries the engine's own kinds beside the product's: an operation, a unit, a problem.
    // Their values are machine words, and a reader's search answers the product's entities alone (ALX-3426).
    const declared = new Map((manifest as unknown as KindsManifest).kinds);
    const published = publishedManifestOf(manifest as unknown as KindsManifest);
    const engine = published.kinds.map(kind => kind.name).filter(name => !declared.has(name));
    expect(engine.length).toBeGreaterThan(0);
    const covered = searchableKinds(published, declared).map(kind => kind.name).sort(byCodePoint);
    expect(covered).toEqual([...declared.keys()].sort(byCodePoint));
    for (const name of engine) expect(covered).not.toContain(name);
  });

  test('an entity answers the relations it leads out with, as backlinks answer the ones it is reached by', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { outgoing(first: 10) { totalCount edges { node { relation to { kind ... on KindDemoFile { path } } } } } } }`, { id: repositoryId });
    const outgoing = (data['entity'] as Record<string, any>).outgoing;
    expect(outgoing.totalCount).toBeGreaterThanOrEqual(3);
    expect(new Set(outgoing.edges.map((edge: any) => edge.node.relation))).toEqual(new Set(['demoContains']));
    expect(outgoing.edges.map((edge: any) => edge.node.to.path)).toContain('a.ts');
  });

  test('relation exclusion uses edge names before pagination in both directions', async () => {
    const data = await graphql(`query ($repo: ID!, $file: ID!) {
      repo: entity(id: $repo) { all: outgoing(first: 1) { totalCount pageInfo { hasNextPage } } filtered: outgoing(first: 1, excludeEdges: ["demo.contains"]) { totalCount edges { node { edge } } pageInfo { hasNextPage } } }
      file: entity(id: $file) { backlinks(first: 20, excludeEdges: ["demo.contains"]) { edges { node { edge } } } }
    }`, { repo: repositoryId, file: fileA });
    const repo = data['repo'] as Record<string, any>;
    expect(repo.all.pageInfo.hasNextPage).toBe(true);
    expect(repo.filtered.totalCount).toBe(0);
    expect(repo.filtered.edges).toHaveLength(0);
    expect(repo.filtered.pageInfo.hasNextPage).toBe(false);
    expect((data['file'] as Record<string, any>).backlinks.edges.every((row: any) => row.node.edge !== 'demo.contains')).toBe(true);
  });

  test('excluded relations are removed before loading their other endpoints', async () => {
    const endpointBatches: unknown[] = [];
    const wrap = (transaction: OuterTransaction): OuterTransaction => ({
      ...transaction,
      query: (sql: string, values?: readonly unknown[]) => {
        if (sql.includes('SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, en.name AS entity FROM node n JOIN entity en')) endpointBatches.push(values?.[0]);
        return transaction.query(sql, values);
      },
    });
    const instrumented: DatabaseOwner = { ...owner, transaction: (kind, work) => owner.transaction(kind, tx => work(wrap(tx))), run: work => owner.run(tx => work(wrap(tx))) };
    const answer = await executeGraphql(instrumented, { manifest, folder }, { query: `query ($id: ID!) { entity(id: $id) { outgoing(excludeEdges: ["demo.contains"]) { totalCount edges { node { edge } } } } }`, variables: { id: repositoryId } });
    expect((answer.body as MessageBody).errors).toBeUndefined();
    expect(endpointBatches).toEqual([]);
  });

  test('a catalogue page with no order still pages by its id (#8)', async () => {
    const first = await graphql(`{ allCatalogueEntity(first: 1) { pageInfo { endCursor hasNextPage } edges { node { name } } } }`);
    const page = first['allCatalogueEntity'] as Record<string, any>;
    expect(page.pageInfo.hasNextPage).toBe(true);
    const rest = await graphql(`query ($after: String) { allCatalogueEntity(first: 1, after: $after) { edges { node { name } } } }`, { after: page.pageInfo.endCursor });
    expect((rest['allCatalogueEntity'] as Record<string, any>).edges).toHaveLength(1);
  });

  test('totalCount is the whole filtered set, not what is left after the cursor (#9)', async () => {
    const where = '{ path: { _in: ["a.ts", "b.ts", "c.ts"] } }';
    const first = await graphql(`{ allDemoFile(where: ${where}, orderBy: [{ field: lines }], first: 1) { totalCount pageInfo { endCursor } edges { node { path } } } }`);
    let page = first['allDemoFile'] as Record<string, any>;
    expect(page.totalCount).toBe(3);
    for (let at = 0; at < 2; at += 1) {
      const next = await graphql(`query ($after: String) { allDemoFile(where: ${where}, orderBy: [{ field: lines }], first: 1, after: $after) { totalCount pageInfo { endCursor } edges { node { path } } } }`, { after: page.pageInfo.endCursor });
      page = next['allDemoFile'] as Record<string, any>;
      expect(page.totalCount).toBe(3);
    }
  });

  test('a root lang chooses that reader language for its branch (#10)', async () => {
    const data = await graphql(`query ($id: ID!) { en: entity(id: $id) { ... on KindDemoRepository { description } } ru: entity(id: $id, lang: "ru") { ... on KindDemoRepository { description } } }`, { id: repositoryId });
    expect((data['en'] as Record<string, any>).description).toBe('Hello');
    expect((data['ru'] as Record<string, any>).description).toBe('Привет');
  });

  test('SQL filters and the field resolver choose the same language opinion (#11)', async () => {
    const filtered = await graphql(`{ allDemoRepository(where: { description: { _eq: "Hello" } }) { edges { node { name } } } }`);
    expect((filtered['allDemoRepository'] as Record<string, any>).edges.map((edge: any) => edge.node.name)).toEqual(['r1']);
    const read = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { description contested } } }`, { id: repositoryId });
    const repository = read['entity'] as Record<string, any>;
    expect(repository.description).toBe('Hello');
    expect(repository.contested).not.toContain('description');
  });

  test('a column read for one node is not read as loaded for another (#12)', async () => {
    const data = await graphql(`query ($a: ID!, $b: ID!, $r: ID!) { a: entity(id: $a) { ... on KindDemoFile { lines } } b: entity(id: $b) { ... on KindDemoFile { language } } deep: entity(id: $r) { ... on KindDemoRepository { demoContains(first: 3) { edges { node { node { ... on KindDemoFile { language } } } } } } } }`, { a: fileA, b: fileB, r: repositoryId });
    const deep = data['deep'] as Record<string, any>;
    const languages = deep.demoContains.edges.map((edge: any) => edge.node.node.language);
    expect(languages).toContain('TypeScript');
  });

  test('a camel-cased edge attribute answers its value and opinions (#13)', async () => {
    const data = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoFile { demoTouched(orderBy: [{ field: weight }], first: 10) { edges { node { weight changedAt changedAtAssertions { value } changedAtAssertions { id } } } } } } }`, { id: fileA });
    const file = data['entity'] as Record<string, any>;
    const edge = file.demoTouched.edges[0].node;
    expect(edge.weight).toBe('2');
    expect(JSON.stringify(edge.changedAt)).toContain('2026-01-01');
    expect(edge.changedAtAssertions).toHaveLength(1);
    expect(edge.changedAtAssertions).toHaveLength(1);
  });

  test('references of a list are batched, not one query per row (#14)', async () => {
    const counted = countingOwner();
    const answer = await executeGraphql(counted.owner, { manifest, folder }, { query: `{ allDemoFile(first: 50) { edges { node { path demoFileRepository(first: 1) { edges { node { node { ... on KindDemoRepository { name } } } } } } } } }` });
    expect((answer.body as MessageBody).errors).toBeUndefined();
    expect(counted.statements()).toBeLessThan(14);
  });

  test('opinions come newest first, and an edge without attributes still has opinions (#15)', async () => {
    const data = await graphql(`query ($id: ID!, $file: ID!) { entity(id: $id) { ... on KindDemoRepository { urlAssertions { source { id } } } } file: entity(id: $file) { ... on KindDemoFile { demoRelated(first: 5) { edges { node { assertions { source { id } } } } } } } }`, { id: repositoryId, file: fileA });
    const repository = data['entity'] as Record<string, any>;
    expect(repository.urlAssertions[0].source.id).toBe('3fc4ccfe-0000-7000-8000-000000000001');
    const file = data['file'] as Record<string, any>;
    expect(file.demoRelated.edges[0].node.assertions[0].source.id).toBe('7692c3ad-0000-7000-8000-000000000001');
    // Fifty-one authenticated producers add their opinions to the original source's opinion.
    await owner.transaction('write', async (tx) => {
      for (let at = 0; at < 51; at += 1) {
        const sourceUid = `0af96a8e-0000-7000-8000-${String(at + 1).padStart(12, '0')}`;
        await bindTestWriteCapability(tx, contract, sourceUid);
        await publishGraphDrafts(tx, contract, {
          vertices: [],
          edges: [{ kind: 'demo.related', from: { kind: 'demo.file', key: { path: 'a.ts' }, keyEdges: { repository: { kind: 'demo.repository', key: { name: 'r1' } } } }, to: { kind: 'demo.file', key: { path: 'b.ts' }, keyEdges: { repository: { kind: 'demo.repository', key: { name: 'r1' } } } }, producer: `many-${String(at)}`, producerVersion: '1' }],
          removals: [],
        }, 1, { author: 'many@1' });
      }
    });
    const bounded = await graphql(`query ($file: ID!) { entity(id: $file) { ... on KindDemoFile { demoRelated(first: 5) { edges { node { assertions { source { id } } } } } } } }`, { file: fileA });
    const related = (bounded['entity'] as Record<string, any>).demoRelated.edges[0].node.assertions;
    expect(related).toHaveLength(52);
    expect(related[0].source.id).toBeDefined();
  });

  test('a null where argument is an omitted filter (#16)', async () => {
    const data = await graphql(`{ allDemoFile(where: null, first: 2) { edges { node { path } } } catalogue: allCatalogueEntity(where: null, first: 1) { totalCount } filtered: allDemoFile(where: { lines: { _is_null: true }, path: { _in: ["a.ts", "b.ts", "c.ts"] } }, first: 2) { edges { node { path } } } }`);
    expect((data['catalogue'] as Record<string, any>).totalCount).toBe(3);
    expect((data['allDemoFile'] as Record<string, any>).edges).toHaveLength(2);
    expect((data['filtered'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['c.ts']);
  });

  test('the scalar filter operators answer (#17)', async () => {
    const gte2 = await graphql(`{ allDemoFile(where: { lines: { _gte: 10 }, path: { _in: ["a.ts", "b.ts", "c.ts"] } }, orderBy: [{ field: lines }], first: 10) { edges { node { path } } } }`);
    expect((gte2['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['a.ts', 'b.ts']);
    const like = await graphql(`{ allDemoFile(where: { path: { _like: "%.ts" } }, first: 10) { totalCount } }`);
    expect((like['allDemoFile'] as Record<string, any>).totalCount).toBeGreaterThanOrEqual(3);
    const neq = await graphql(`{ allDemoFile(where: { path: { _in: ["a.ts", "b.ts", "c.ts"], _neq: "a.ts", _nin: ["c.ts"] } }, first: 10) { edges { node { path } } } }`);
    expect((neq['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['b.ts']);
    const lte = await graphql(`{ allDemoFile(where: { lines: { _lte: 10 }, path: { _in: ["a.ts", "b.ts", "c.ts"] } }, first: 10) { edges { node { path } } } }`);
    expect((lte['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['a.ts']);
    const isNull = await graphql(`{ allDemoFile(where: { lines: { _is_null: true }, path: { _in: ["a.ts", "b.ts", "c.ts"] } }, first: 10) { edges { node { path } } } }`);
    expect((isNull['allDemoFile'] as Record<string, any>).edges.map((edge: any) => edge.node.path)).toEqual(['c.ts']);
  });

  test('depth admission looks only at the operation the request names (#20)', async () => {
    const document = `query Shallow { allDemoFile(first: 1) { edges { cursor } } } query Deep { allDemoRepository { edges { node { demoContains { edges { node { node { ... on KindDemoFile { demoContainsOf { edges { node { node { ... on KindDemoFile { path } } } } } } } } } } } } } }`;
    const shallow = await executeGraphql(owner, { manifest, folder }, { query: document, operationName: 'Shallow' });
    expect((shallow.body as MessageBody).errors).toBeUndefined();
    const deep = await executeGraphql(owner, { manifest, folder }, { query: document, operationName: 'Deep' });
    expect((deep.body as MessageBody).errors?.[0]?.extensions?.code).toBe('LIMIT_DEPTH');
  });
  test('a response over two megabytes is refused with TOO_LARGE (#3)', async () => {
    const answer = await executeGraphql(owner, { manifest, folder }, { query: `query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { description } } }`, variables: { id: repository3Id } });
    const body = answer.body as MessageBody;
    expect(body.errors?.[0]?.extensions?.code).toBe('TOO_LARGE');
    expect(body.data).toBeUndefined();
  });
  test('an edge connection keeps its whole count after a page (#9)', async () => {
    const first = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { demoContains(where: { position: { _in: [1, 2, 3] } }, first: 1) { totalCount pageInfo { endCursor } edges { node { position } } } } } }`, { id: repositoryId });
    let connection = (first['entity'] as Record<string, any>).demoContains;
    expect(connection.totalCount).toBe(3);
    for (let at = 0; at < 2; at += 1) {
      const next = await graphql(`query ($id: ID!, $after: String) { entity(id: $id) { ... on KindDemoRepository { demoContains(where: { position: { _in: [1, 2, 3] } }, first: 1, after: $after) { totalCount pageInfo { endCursor } edges { node { position } } } } } }`, { id: repositoryId, after: connection.pageInfo.endCursor });
      connection = (next['entity'] as Record<string, any>).demoContains;
      expect(connection.totalCount).toBe(3);
    }
  });

  test('an undeclared storage kind stops its field batch instead of requeuing forever', async () => {
    // Templates are the graph's entities (the owner's decision of 2026-11-15), read here outside the counted owner.
    const held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
    const counted = countingOwner();
    const label = await counted.owner.transaction('snapshot', async (tx) => {
      const read = new ReadContext(tx, manifest, publishedManifestOf(manifest), folder, 'en', 'fixture', held.templates, held.files, held.bodies, held.findings);
      return await read.resolve(
        { nodeId: '1', uid: 'missing', kind: 'undeclared', key: { name: 'Fallback' }, typeName: 'Undeclared' },
        {}, read, { parentType: { name: 'Undeclared' }, fieldName: 'label' } as never,
      );
    });
    // With no declared title or typed key field, stored key JSON is not a naming contract.
    expect(label).toBe('missing');
    expect(counted.statements()).toBe(0);
  });

  test('a declared text key labels an entity from its canonical assertion, not stored key JSON', async () => {
    const nodeId = await owner.transaction('snapshot', async (tx) => {
      const found = await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid = $1::uuid', [repositoryId]);
      return found.rows[0]!.id;
    });
    const declared: KindsManifest = manifest;
    const kinds = new Map(declared.kinds);
    kinds.set('demo.repository', { ...kinds.get('demo.repository')!, title: 'unpublished-title' });
    const withoutTitle: KindsManifest = { ...declared, kinds };
    const held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
    const counted = countingOwner();
    const label = await counted.owner.transaction('snapshot', async (tx) => {
      const read = new ReadContext(tx, withoutTitle, publishedManifestOf(withoutTitle), folder, 'en', 'fixture', held.templates, held.files, held.bodies, held.findings);
      return await read.resolve(
        { nodeId, uid: repositoryId, kind: 'demo.repository', key: { name: 'Not the canonical name' }, typeName: 'KindDemoRepository' },
        {}, read, { parentType: { name: 'KindDemoRepository' }, fieldName: 'label' } as never,
      );
    });
    expect(label).toBe('r1');
    expect(counted.statements()).toBe(1);
  });

  test('catalogue diagram labels use the translated catalogue title', async () => {
    const data = await graphql(`{ catalogueEntity(name: "demo.file") { id } }`);
    const id = (data['catalogueEntity'] as { id: string }).id;
    const held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
    const counted = countingOwner();
    const hood = await counted.owner.transaction('snapshot', async (tx) => {
      const read = new ReadContext(tx, manifest, publishedManifestOf(manifest), folder, 'ru', 'fixture', held.templates, held.files, held.bodies, held.findings);
      return await read.diagramNeighbourhood(id, 1, 'ru');
    });
    expect(hood).toBeDefined();
    expect(hood!.labels.get(id)).toBe('Файл');
    expect(counted.statements()).toBeLessThan(10);
  });

  test('a diagram counts 1 324 children but reads only the bounded sample', async () => {
    const repository = { kind: 'demo.repository', key: { name: 'diagram-budget' } };
    await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
      const files = Array.from({ length: 1324 }, (_, at) => ({ kind: 'demo.file', keyEdges: { repository }, key: { path: `budget-${String(at)}.ts` } }));
      await bindTestWriteCapability(tx, contract, '0af96a8e-0000-7000-8000-000000000001');
    await publishGraphDrafts(tx, contract, {
        vertices: [{ ...repository, values: {}, producer: 'budget', producerVersion: '1' }, ...files.map((file) => ({ ...file, values: {}, producer: 'budget', producerVersion: '1' }))],
        edges: files.map((file) => ({ kind: 'demo.contains', from: repository, to: file, values: {}, producer: 'budget', producerVersion: '1' })),
        removals: [],
      }, 1, { author: 'budget@1' });
    });
    const data = await graphql(`{ allDemoRepository(where: { name: { _eq: "diagram-budget" } }) { edges { node { id } } } }`);
    const id = (data['allDemoRepository'] as { edges: { node: { id: string } }[] }).edges[0]!.node.id;
    const held = await owner.transaction('snapshot', (tx) => readTemplatesOf(tx, manifest));
    const counted = countingOwner();
    const started = performance.now();
    const hood = await counted.owner.transaction('snapshot', async (tx) => {
      const read = new ReadContext(tx, manifest, publishedManifestOf(manifest), folder, 'en', 'fixture', held.templates, held.files, held.bodies, held.findings);
      return await read.diagramNeighbourhood(id, 1, 'en');
    });
    const elapsed = performance.now() - started;
    expect(hood).toBeDefined();
    expect(hood!.groups).toMatchObject([
      { relation: 'demo.file-repository', side: 'in', kind: 'demo.file', total: 1324 },
      { relation: 'demo.contains', side: 'out', kind: 'demo.file', total: 1324 },
    ]);
    for (const group of hood!.groups) expect(group.nodes).toHaveLength(12);
    expect(hood!.links).toHaveLength(24);
    expect(hood!.nodes.size).toBe(13);
    expect(hood!.labels.size).toBe(13);
    expect(hood!.truncated).toBe(true);
    expect(counted.statements()).toBeLessThan(10);
    console.log(`diagram read budget: ${elapsed.toFixed(1)} ms, ${String(counted.statements())} statements, ${String(hood!.nodes.size)} nodes`);
    expect(elapsed).toBeLessThan(2000);
  }, 60_000);
});

test('search accepts a kind filter when the selected kind has no declared title field', async () => {
  expect(await graphql('{ search(text: "sample.ts", kinds: ["demo.source"], first: 10) { totalCount } }')).toEqual({
    search: { totalCount: 1 },
  });
});

test('search transfers only requested SQL rows while keeping exact distinct totals', async () => {
  const repository = { kind: 'demo.repository', key: { name: 'search-bound' } };
  await owner.transaction('write', async (tx) => { await bindTestWriteCapability(tx, contract); return await publishGraphDrafts(tx, contract, {
    vertices: [{ ...repository, values: {}, producer: 'search', producerVersion: '1' }, ...Array.from({ length: 60 }, (_, at) => ({ kind: 'demo.file', keyEdges: { repository }, key: { path: `search-bound-${String(at)}.ts` }, values: {}, producer: 'search', producerVersion: '1' }))], edges: [], removals: [],
  }, 1, { author: 'search@1' }); });
  const transferred: number[] = [];
  let searchStatement = '';
  let searchParameters: readonly unknown[] = [];
  const wrapped: DatabaseOwner = { ...owner, transaction: (kind, work) => owner.transaction(kind, (tx) => work({ ...tx, query: async (sql: string, values?: readonly unknown[]) => {
    const answer = await tx.query(sql, values);
    if (sql.startsWith('WITH hits AS')) {
      transferred.push(answer.rows.length);
      searchStatement = sql;
      searchParameters = values ?? [];
    }
    return answer;
  } } as OuterTransaction)) };
  const run = async (query: string, searchManifest: KindsManifest = manifest) => {
    const result = await executeGraphql(wrapped, { manifest: searchManifest, folder }, { query });
    const body = result.body as MessageBody;
    expect(body.errors).toBeUndefined();
    return body.data as Record<string, unknown>;
  };
  const flat = await run('{ search(text: "search-bound", kinds: ["demo.file"], first: 2) { totalCount pageInfo { hasNextPage } edges { node { id } } } }');
  expect(flat['search']).toMatchObject({ totalCount: 60, pageInfo: { hasNextPage: true } });
  expect((flat['search'] as { edges: unknown[] }).edges).toHaveLength(2);
  expect(transferred.pop()).toBeLessThanOrEqual(2);
  // The stored repository owns the files, but its own existence cannot decide whether a file is active.
  expect(searchStatement).toContain(assertionValueTableName('demo.file', 'vertex', '$exists'));
  expect(searchStatement).not.toContain(assertionValueTableName('demo.repository', 'vertex', '$exists'));
  const empty = await run('{ search(text: "search-bound", kinds: ["demo.file"], first: 0) { totalCount pageInfo { hasNextPage } edges { node { id } } } }');
  expect(empty['search']).toMatchObject({ totalCount: 60, pageInfo: { hasNextPage: true }, edges: [] });
  expect(transferred.pop()).toBeLessThanOrEqual(1);
  const grouped = await run('{ searchGroups(text: "search-bound", kinds: ["demo.file"], perKind: 2) { kind count results { node { id } matched } } }');
  expect(grouped['searchGroups']).toMatchObject([{ kind: 'demo.file', count: 60 }]);
  expect((grouped['searchGroups'] as { results: unknown[] }[])[0]!.results).toHaveLength(2);
  // Each answer names the text of the field the words were found in: the row's excerpt under its title.
  for (const hit of (grouped['searchGroups'] as { results: { matched: string }[] }[])[0]!.results) expect(hit.matched).toContain('search-bound');
  expect(transferred.pop()).toBeLessThanOrEqual(40);

  // Like a fresh catalogue, the schema declares a searchable kind before it has any records.
  const fixture = manifest as KindsManifest;
  const kinds = new Map(fixture.kinds);
  kinds.set('demo.empty', { ...kinds.get('demo.repository')!, name: 'demo.empty' });
  searchParameters = [];
  const unfiltered = await run('{ searchGroups(text: "search-bound", perKind: 2) { kind count } }', { ...fixture, kinds });
  expect(unfiltered['searchGroups']).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'demo.file', count: 60 })]));
  expect(searchParameters).toContain('demo.file');
  expect(searchParameters).not.toContain('demo.empty');
});


test('a search excerpt keeps the match in a bounded window and marks each cut end', () => {
  const needle = 'multi-field-needle';
  expect(searchExcerpt(needle, needle)).toBe(needle);
  expect(searchExcerpt('short', 'absent')).toBe('short');
  // The match is found whatever its case, and sixty characters of context precede it.
  expect(searchExcerpt(`${'a'.repeat(500)}Multi-Field-Needle`, needle)).toBe(`…${'a'.repeat(60)}Multi-Field-Needle`);
  const middle = `${'a'.repeat(100)}${needle}${'b'.repeat(500)}`;
  expect(searchExcerpt(middle, needle)).toBe(`…${'a'.repeat(60)}${needle}${'b'.repeat(240 - 60 - needle.length)}…`);
  // A pattern has no single match position: the window starts at the field's beginning.
  expect(searchExcerpt(middle, '%ne_dle%')).toBe(`${'a'.repeat(100)}${needle}${'b'.repeat(240 - 100 - needle.length)}…`);
});

test('search ranks title and body matches across kinds and bounds each matched excerpt around its match', async () => {
  const needle = 'multi-field-needle';
  const long = `${'x'.repeat(1_100)}${needle}`;
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        { kind: 'demo.repository', key: { name: needle }, values: { description: long }, producer: 'search', producerVersion: '1' },
        { kind: 'demo.repository', key: { name: 'body-only-repository' }, values: { description: 'superseded-candidate' }, producer: 'search', producerVersion: '1' },
        { kind: 'demo.file', key: { path: 'body-only.ts' }, keyEdges: { repository: { kind: 'demo.repository', key: { name: needle } } }, values: { language: needle }, producer: 'search', producerVersion: '1' },
        { kind: 'demo.metric', key: { number: 42 }, values: {}, producer: 'search', producerVersion: '1' },
      ], edges: [], removals: [],
    }, 1, { author: 'search@1' });
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'demo.repository', key: { name: 'body-only-repository' }, values: { description: long }, producer: 'search', producerVersion: '1' }],
      edges: [], removals: [],
    }, 1, { author: 'search@1' });
  });

  const answer = await executeGraphql(owner, { manifest: searchManifest, folder }, { query: `{
    flat: search(text: "${needle}", kinds: ["demo.repository", "demo.file"], first: 2) {
      totalCount pageInfo { hasNextPage } edges { node { kind label } }
    }
    grouped: searchGroups(text: "${needle}", kinds: ["demo.repository", "demo.file"], perKind: 2) {
      kind count results { matched }
    }
    numeric: search(text: "42", kinds: ["demo.metric"], first: 2) { totalCount }
    metrics: allDemoMetric { totalCount }
    stale: search(text: "superseded-candidate", kinds: ["demo.repository"]) { totalCount }
    wildcard: searchGroups(text: "%multi-field-ne_dle", kinds: ["demo.repository"], perKind: 2) { count results { matched } }
  }` });
  const body = answer.body as MessageBody;
  expect(body.errors).toBeUndefined();
  const data = body.data as Record<string, unknown>;
  expect(data['flat']).toEqual({
    totalCount: 3, pageInfo: { hasNextPage: true }, edges: [
      { node: { kind: 'demo.repository', label: needle } },
      { node: { kind: 'demo.file', label: 'body-only.ts' } },
    ],
  });
  expect(data['grouped']).toEqual([
    { kind: 'demo.repository', count: 2, results: [{ matched: needle }, { matched: `…${'x'.repeat(60)}${needle}` }] },
    { kind: 'demo.file', count: 1, results: [{ matched: needle }] },
  ]);
  expect(data['numeric']).toEqual({ totalCount: 0 });
  expect(data['metrics']).toEqual({ totalCount: 1 });
  expect(data['stale']).toEqual({ totalCount: 0 });
  // A pattern carries no single match position, so its excerpt starts at the field's beginning.
  expect(data['wildcard']).toEqual([{ count: 2, results: [{ matched: needle }, { matched: `${'x'.repeat(240)}…` }] }]);

  await owner.transaction('snapshot', async (tx) => {
    const read = ReadContext.forDevelopment(tx, searchManifest, publishedManifestOf(searchManifest), folder, 'en');
    const kinds = ['demo.repository', 'demo.file', 'demo.metric'];
    const first = await read.developmentMatches(needle, kinds, 2, { offset: 0 });
    expect(first).toMatchObject([
      { node: { kind: 'demo.repository' }, match: { field: 'name', value: needle }, total: 3 },
      { node: { kind: 'demo.file' }, match: { field: 'language', value: needle }, total: 3 },
    ]);
    const next = await read.developmentMatches(needle, kinds, 2, { offset: 2 });
    expect(next).toMatchObject([
      { node: { kind: 'demo.repository' }, match: { field: 'description', value: 'x'.repeat(240) }, total: 3 },
    ]);
    expect(await read.developmentMatches('superseded-candidate', kinds, 2, { offset: 0 })).toEqual([]);
    expect(await read.developmentMatches('42', ['demo.metric'], 2, { offset: 0 })).toEqual([]);
  });
});

test('parallel scan costs belong to the search statement in a mixed operation', async () => {
  const settings = new Map<string, string>();
  const readCost = async (tx: OuterTransaction): Promise<string> =>
    (await tx.query<{ cost: string }>("SELECT current_setting('parallel_setup_cost') AS cost")).rows[0]!.cost;
  const instrumented: DatabaseOwner = {
    ...owner,
    transaction: (kind, work) => owner.transaction(kind, async tx => {
      await tx.query("SELECT set_config('parallel_setup_cost', '713', true)");
      const result = await work({
        ...tx,
        query: async <Row extends object>(sql: string, values?: readonly unknown[]) => {
          if (sql.startsWith('WITH hits AS')) settings.set('search', await readCost(tx));
          if (sql.includes('pg_backend_pid()')) settings.set('snapshot', await readCost(tx));
          return await tx.query<Row>(sql, values);
        },
      });
      settings.set('after', await readCost(tx));
      return result;
    }),
  };
  const answer = await executeGraphql(instrumented, { manifest, folder }, { query: `{
    found: search(text: "r1", kinds: ["demo.repository"], first: 1) { totalCount }
    allDemoFile { totalCount }
  }` });
  expect((answer.body as MessageBody).errors).toBeUndefined();
  expect(Object.fromEntries(settings)).toEqual({ snapshot: '713', search: '0', after: '713' });
});

test('search uses the declared evidence content field rather than conventional property names', async () => {
  const held = manifest as KindsManifest;
  const declared = held.kinds.get('demo.file')!;
  const original = held.kinds;
  const searchManifest = { ...held, kinds: new Map(original) };
  searchManifest.kinds.set('demo.file', { ...declared, evidence: { immutable: true, contentField: 'payload', digestField: 'digest', digestAlgorithm: 'sha256' }, fields: [
    { name: 'path', type: 'text' }, { name: 'body', type: 'text' }, { name: 'payload', type: 'text' },
  ] });
  const statements: string[] = [];
  const values: unknown[] = [];
  await owner.transaction('snapshot', async tx => {
    const context = new ReadContext({ ...tx, query: async (sql: string, parameters?: readonly unknown[]) => {
      statements.push(sql);
      values.push(...parameters ?? []);
      if (sql.startsWith('WITH hits AS')) return { rows: [] };
      return await tx.query(sql, parameters);
    } } as OuterTransaction, searchManifest, { kinds: [{ name: 'demo.file', key: ['path'], fields: [
      { name: 'path', type: 'text' }, { name: 'body', type: 'text' }, { name: 'payload', type: 'text' },
    ] }], edges: [], relations: [] }, folder, 'en', 'fixture', (await readTemplatesOf(tx, searchManifest)).templates);
    await context.resolve(undefined, { text: 'needle', kinds: ['demo.file'], first: 2 }, context, { fieldName: 'search', parentType: { name: 'Query' } } as never);
  });
  expect(statements.some(sql => sql.startsWith('WITH hits AS'))).toBe(true);
  expect(values).toContain('body');
  expect(values).not.toContain('payload');
});

test('a durable resolution selects the same value for fields, filters, order and aggregates', async () => {
  const disputeContract = withAssertionContract(contract);
  const a = await registerSystemSource(owner, disputeContract, { type: 'plugin', installationKey: 'resolution-a', scope: 'fixture', version: '1' });
  const b = await registerSystemSource(owner, disputeContract, { type: 'plugin', installationKey: 'resolution-b', scope: 'fixture', version: '1' });
  const judge = await registerSystemSource(owner, disputeContract, { type: 'plugin', installationKey: 'resolution-judge', scope: 'fixture', version: '1' });
  const grant = (principal: typeof a.principal, resolve = false) => bindGraphProducer(owner, disputeContract, { principal, vertices: { 'demo.repository': ['description'], 'system.content-snapshot': ['digest', 'content'] }, edges: {}, actions: resolve ? ['assert', 'retract-own', 'resolve'] : ['assert', 'retract-own'] });
  const ga = grant(a.principal), gb = grant(b.principal), gj = grant(judge.principal, true);
  const target = await owner.run(async tx => (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [repository3Id])).rows[0]!.id);
  const write = async (binding: typeof ga, value: string, append?: true) => owner.transaction('write', async tx => {

    await activateGraphProducer(tx, disputeContract, binding);
    await writeAssertion(tx, disputeContract, { sort: 'vertex', kind: 'demo.repository', subjectId: target, property: 'description', operation: 'assert', value, ...(append === true ? { append } : {}), language: 'en', validFrom: '2020-01-01T00:00:00Z' });
    await reconcileDisputes(tx, contract);

  });
  await write(ga, 'Chosen resolution');
  await write(gb, 'Newest losing value');
  const question = await owner.transaction('snapshot', async tx => readDispute(tx, disputeContract, (await loadAssertions(tx, 'vertex', 'demo.repository', ['description'], [Number(target)])).filter(row => row.language === 'en'), { validAt: new Date().toISOString(), recordedAt: new Date().toISOString(), contexts: [1] }));
  expect(question?.state).toBe('OPEN');
  const rows = await owner.run(tx => loadAssertions(tx, 'vertex', 'demo.repository', ['description'], [Number(target)]));
  const chosen = rows.find(row => row.value === 'Chosen resolution')!;
  const content = 'A durable resolution evidence snapshot';
  const digest = createHash('sha256').update(content).digest('hex');
  await owner.transaction('write', async tx => {

    await activateGraphProducer(tx, disputeContract, gj);
    await publishGraphDrafts(tx, disputeContract, { vertices: [{ kind: 'system.content-snapshot', key: { digest }, values: { content }, producer: 'fixture', producerVersion: '1' }], removals: [] });
    await resolveDispute(tx, disputeContract, gj, { questionUid: question!.id, chosenAssertionUid: chosen.id, expectedCandidates: question!.candidates, rationale: 'Confirmed by snapshot', evidence: [{ target: { kind: 'system.content-snapshot', key: { digest } } }] });

  });
  const result = await graphql(`query ($id: ID!) {
    entity(id: $id) { ... on KindDemoRepository { description contested descriptionAssertions { id selected question { id state candidates { id } resolution { id value source { id } } supersededResolutions { id } } } } }
    allDemoRepository(where: { description: { _eq: "Chosen resolution" } }, orderBy: [{field: description}]) { totalCount edges { node { description } } }
    ordered: allDemoRepository(orderBy: [{field: description}], first: 1) { edges { node { name } } }
    allDemoRepositoryAggregate(where: { description: { _eq: "Chosen resolution" } }) { count }
  }`, { id: repository3Id });
  const entity = result['entity'] as Record<string, any>;
  expect(entity.description).toBe('Chosen resolution');
  const exposed = entity.descriptionAssertions.find((row: any) => row.id === chosen.id).question;
  expect(exposed.id).toBe(question!.id);
  expect(exposed.state).toBe('RESOLVED');
  expect(exposed.candidates.map((row: any) => row.id).sort()).toEqual([...question!.candidates].sort());
  expect(exposed.resolution.value).toBe('Chosen resolution');
  expect(exposed.resolution.source.id).toBe(keyUid('system.resolution-source', [gj.principalUid]));
  expect(exposed.supersededResolutions).toEqual([]);
  expect(entity.contested).not.toContain('description');
  expect(entity.descriptionAssertions.filter((row: any) => row.selected).map((row: any) => row.id)).toEqual([exposed.resolution.id]);
  expect((result['allDemoRepository'] as Record<string, any>).totalCount).toBe(1);
  expect((result['allDemoRepository'] as Record<string, any>).edges[0].node.description).toBe('Chosen resolution');
  expect((result['allDemoRepositoryAggregate'] as Record<string, any>).count).toBe(1);
  expect((result['ordered'] as Record<string, any>).edges[0].node.name).toBe('r3');
  const record = await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'demo.repository', ['description'], { contract: disputeContract, subjectIds: [Number(target)] }));
  expect(record[0]!.values['description']).toBe('Chosen resolution');
  await write(gb, 'Newest losing value', true);
  await owner.transaction('snapshot', async tx => {
    const hydration: string[] = [];
    const measured = { query: async <Row extends object>(sql: string, params?: readonly unknown[]) => {
      if (sql.includes('AS property_rank') && params?.some(value => Array.isArray(value) && value.includes('$exists') && value.includes('description'))) hydration.push(sql);
      return await tx.query<Row>(sql, params);
    } };
    const selectedOnly = await readKindsAssertions(measured,
      [{ sort: 'vertex', kind: 'demo.repository', fields: ['description'], identities: record }],
      { contract: disputeContract, currentValues: true, selectedOnly: true });
    expect(selectedOnly[0]?.[0]?.values['description']).toBe('Chosen resolution');
    expect(hydration).toHaveLength(1);
  });
  const resolvedAt = new Date().toISOString();
  await write(gb, 'Changed losing value');
  const reopened = await graphql(`query ($id: ID!) { entity(id: $id) { ... on KindDemoRepository { description contested descriptionAssertions { question { state resolution { id } supersededResolutions { id } } } } } }`, { id: repository3Id });
  const openEntity = reopened['entity'] as Record<string, any>;
  expect(openEntity.description).toBe('Changed losing value');
  expect(openEntity.contested).toContain('description');
  expect(openEntity.descriptionAssertions[0].question.state).toBe('OPEN');
  expect(openEntity.descriptionAssertions[0].question.resolution).toBeNull();
  expect(openEntity.descriptionAssertions[0].question.supersededResolutions).toHaveLength(1);
  const historical = await graphql(`query ($id: ID!, $at: DateTime!) { entity(id: $id, recordedAt: $at) { ... on KindDemoRepository { description contested } } }`, { id: repository3Id, at: resolvedAt });
  expect((historical['entity'] as Record<string, any>).description).toBe('Chosen resolution');
  expect((historical['entity'] as Record<string, any>).contested).not.toContain('description');
  // A newer false value is visible until its source withdraws it. The other source's true value then wins again.
  await owner.transaction('write', async tx => {

    await activateGraphProducer(tx, disputeContract, gb);
    await writeAssertion(tx, disputeContract, { sort: 'vertex', kind: 'demo.repository', subjectId: target, property: '$exists', operation: 'assert', value: false });

  });
  const readExists = () => graphql(`query ($id: ID!) {
    entity(id: $id) { id }
    allDemoRepositoryAggregate(where: { name: { _eq: "r3" } }) { count }
  }`, { id: repository3Id });
  expect(await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'demo.repository', [], { contract: disputeContract, subjectIds: [Number(target)] }))).toHaveLength(0);
  expect(await readExists()).toMatchObject({ entity: null, allDemoRepositoryAggregate: { count: 0 } });
  await owner.transaction('write', async tx => {

    await activateGraphProducer(tx, disputeContract, gb);
    await writeAssertion(tx, disputeContract, { sort: 'vertex', kind: 'demo.repository', subjectId: target, property: '$exists', operation: 'retract' });

  });
  expect(await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'demo.repository', [], { contract: disputeContract, subjectIds: [Number(target)] }))).toHaveLength(1);
  expect(await readExists()).toMatchObject({ entity: { id: repository3Id }, allDemoRepositoryAggregate: { count: 1 } });
}, 30000);


test('assertion evidence metadata batches one hundred distinct rows', async () => {
  const content = 'Shared immutable evidence for the metadata batch';
  const digest = createHash('sha256').update(content).digest('hex');
  const snapshot = { kind: 'system.content-snapshot', key: { digest } };
  await owner.transaction('write', async tx => {

    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...snapshot, values: { digest, content }, producer: 'metadata-batch', producerVersion: '1' },
        ...Array.from({ length: 100 }, (_, index) => ({ kind: 'demo.repository', key: { name: `metadata-batch-${String(index).padStart(3, '0')}` },
          values: { url: `https://batch.test/${String(index)}` }, producer: 'metadata-batch', producerVersion: '1',
          evidence: [{ target: snapshot, relation: 'supports' as const, locator: {} }] }))], removals: [],
    });

  });
  const statements: string[] = [];
  const counted: DatabaseOwner = { ...owner, transaction: (kind, work) => owner.transaction(kind, tx => work({ ...tx,
    query: (sql: string, parameters?: readonly unknown[]) => { statements.push(sql); return tx.query(sql, parameters); },
  } as OuterTransaction)) };
  const run = async (first: number) => await executeGraphql(counted, { manifest, folder }, { query: `{
    allDemoRepository(first: ${String(first)}, where: { name: { _like: "metadata-batch-%" } }) {
      edges { node { name urlAssertions { value evidence { targetUid historicalValidity currentApplicability availability issues } } } }
    }
  }` });
  const one = await run(1);
  expect(one.body.errors).toBeUndefined();
  expect((one.body.data as Record<string, any>)['allDemoRepository'].edges).toHaveLength(1);
  const singleCount = statements.length;
  statements.length = 0;
  const answer = await run(100);
  const body = answer.body as { errors?: unknown[]; data: { allDemoRepository: { edges: { node: { urlAssertions: { evidence: { historicalValidity: string; availability: string }[] }[] } }[] } } };
  expect(body.errors).toBeUndefined();
  const edges = body.data.allDemoRepository.edges;
  expect(edges).toHaveLength(100);
  for (const edge of edges) {
    expect(edge.node.urlAssertions).toHaveLength(1);
    expect(edge.node.urlAssertions[0]!.evidence).toHaveLength(1);
    expect(edge.node.urlAssertions[0]!.evidence[0]!.historicalValidity).toBe('VALID');
    expect(edge.node.urlAssertions[0]!.evidence[0]!.availability).toBe('AVAILABLE');
  }
  const evidenceStatements = statements.filter(sql => sql.includes('AS assertion_uid,target.uid'));
  expect(evidenceStatements).toHaveLength(1);
  expect(statements.length).toBe(singleCount);
  console.log(`metadata batch: 100 assertions, ${String(evidenceStatements.length)} evidence-link statement, ${String(singleCount)} one-row / ${String(statements.length)} hundred-row total statements`);
}, 60000);


test('language fallback agrees with SQL after temporal and context selection', async () => {
  const key = { name: 'language-fallback-snapshot' };
  await owner.transaction('write', async tx => {

    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.repository', key, values: { description: 'Active English fallback' }, lang: 'en', producer: 'language-fixture', producerVersion: '1' }], removals: [] });

  });
  const recordedAt = await owner.run(async tx => new Date((await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now).toISOString());
  const context = await owner.transaction('write', async tx => {

    const id = Number((await tx.query<{ id: string }>("INSERT INTO context(parent,ref,parent_recorded_seq) VALUES(1,'language-fallback-pinned',-1) RETURNING id::text")).rows[0]!.id);

    return id;
  });
  const id = await owner.run(async tx => (await tx.query<{ uid: string }>("SELECT n.uid::text FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='demo.repository' AND n.key->>'name'=$1", [key.name])).rows[0]!.uid);
  await owner.transaction('write', async tx => {

    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.repository', key, values: { description: 'Future Russian' }, lang: 'ru', validFrom: '2099-01-01T00:00:00.000Z', producer: 'language-fixture', producerVersion: '1' }], removals: [] });

  });
  const check = async (selectors: string) => {
    const data = await graphql(`query ($id: ID!) {
      entity(id: $id, lang: "ru", ${selectors}) { ... on KindDemoRepository { description } }
      filtered: allDemoRepository(lang: "ru", ${selectors}, where: { name: { _eq: "language-fallback-snapshot" }, description: { _eq: "Active English fallback" } }) { totalCount edges { node { description } } }
      ordered: allDemoRepository(lang: "ru", ${selectors}, where: { name: { _eq: "language-fallback-snapshot" } }, orderBy: [{ field: description }]) { edges { node { description } } }
      aggregate: allDemoRepositoryAggregate(lang: "ru", ${selectors}, where: { name: { _eq: "language-fallback-snapshot" }, description: { _eq: "Active English fallback" } }) { count }
    }`, { id });
    expect(data['entity']).toEqual({ description: 'Active English fallback' });
    expect(data['filtered']).toEqual({ totalCount: 1, edges: [{ node: { description: 'Active English fallback' } }] });
    expect(data['ordered']).toEqual({ edges: [{ node: { description: 'Active English fallback' } }] });
    expect(data['aggregate']).toEqual({ count: 1 });
  };
  await check('validAt: "2027-01-01T00:00:00.000Z"');
  await check(`recordedAt: "${recordedAt}"`);
  await check(`context: ${String(context)}`);
  await owner.transaction('write', async tx => {

    await bindTestWriteCapability(tx, contract);
    const subject = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [id])).rows[0]!.id;
    await writeAssertion(tx, contract, { sort: 'vertex', kind: 'demo.repository', subjectId: subject, property: 'description', operation: 'retract', language: 'ru', validFrom: '2020-01-01T00:00:00.000Z' });

  });
  await check('validAt: "2100-01-01T00:00:00.000Z"');
}, 30000);

test('recursive generic relations deduplicate paths, stop cycles and page their full count', async () => {
  const ref = (name: string) => ({kind: 'demo.repository', key: {name}});
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    return await publishGraphDrafts(tx, contract, {
    vertices: ['depth-root', 'depth-a', 'depth-b', 'depth-c'].map((name) => ({...ref(name), values: {}, producer: 'depth', producerVersion: '1'})),
    edges: [['depth-root', 'depth-a'], ['depth-root', 'depth-b'], ['depth-a', 'depth-c'], ['depth-b', 'depth-c'], ['depth-c', 'depth-root']].map(([from, to]) => ({kind: 'mentions', from: ref(from!), to: ref(to!), discriminator: 'depth', producer: 'depth', producerVersion: '1'})),
    removals: [],
  }, 1, {author: 'depth@1'});
  });
  const found = await graphql(`{entityByKey(kind:"demo.repository",key:{name:"depth-root"}) {id}}`);
  const id = (found['entityByKey'] as any).id;
  const query = `query($id:ID!,$depth:Int!,$after:String){related(id:$id,edge:"mentions",depth:$depth,kinds:["demo.repository"],orderBy:[{field:"name"}],first:2,after:$after){totalCount edges{node{label}} pageInfo{endCursor hasNextPage}}}`;
  const one = (await graphql(query, {id,depth:1}))['related'] as any;
  expect(one.totalCount).toBe(2);
  expect(one.edges.map((e:any)=>e.node.label)).toEqual(['depth-a','depth-b']);
  const two = (await graphql(query, {id,depth:2}))['related'] as any;
  expect(two.totalCount).toBe(3);
  expect(two.pageInfo.hasNextPage).toBe(true);
  const rest = (await graphql(query, {id,depth:3,after:two.pageInfo.endCursor}))['related'] as any;
  expect(rest.totalCount).toBe(3);
  expect(rest.edges.map((e:any)=>e.node.label)).toEqual(['depth-c']);
  expect(rest.pageInfo.hasNextPage).toBe(false);
});

test('related pages every link between the same entities, and a page past the last link still counts them', async () => {
  const ref = (name: string) => ({kind: 'demo.repository', key: {name}});
  // Two constraints from the root to one entity, and one to another: a page of one row must not skip the second
  // constraint between the same two entities, because the row after it reaches the same entity (madarch-47vw.18).
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    return await publishGraphDrafts(tx, contract, {
      vertices: ['paged-root', 'paged-a', 'paged-b'].map((name) => ({...ref(name), values: {}, producer: 'paged', producerVersion: '1'})),
      edges: [['paged-root', 'paged-a', 'first'], ['paged-root', 'paged-a', 'second'], ['paged-root', 'paged-b', 'third']]
        .map(([from, to, discriminator]) => ({kind: 'mentions', from: ref(from!), to: ref(to!), discriminator: discriminator!, producer: 'paged', producerVersion: '1'})),
      removals: [],
    }, 1, {author: 'paged@1'});
  });
  const idOf = async (name: string): Promise<string> => (((await graphql(`{entityByKey(kind:"demo.repository",key:{name:"${name}"}) {id}}`))['entityByKey'] as any).id as string);
  const root = await idOf('paged-root');
  const first = await idOf('paged-a');
  const whole = (await graphql(`query($id:ID!){related(id:$id,edge:"mentions",kinds:["demo.repository"],first:10){totalCount edges{node{label} edgeId} pageInfo{hasNextPage}}}`, {id: root}))['related'] as any;
  expect(whole.totalCount).toBe(3);
  expect(whole.pageInfo.hasNextPage).toBe(false);
  expect(whole.edges.map((edge: any) => edge.node.label)).toEqual(['paged-a', 'paged-a', 'paged-b']);
  const everyLink: string[] = whole.edges.map((edge: any) => edge.edgeId);
  expect(new Set(everyLink).size).toBe(3);

  // A page of one row answers every link exactly once, in the order the connection ranks its rows, and the page past
  // the last link holds no row while it still states the whole answer; every statement is one batch of the level.
  const walk = async (args: string, id: string, expected: readonly string[]): Promise<string[]> => {
    const query = `query($id:ID!,$after:String){related(id:$id,edge:"mentions",kinds:["demo.repository"],${args}first:1,after:$after){totalCount edges{node{label} edgeId} pageInfo{endCursor hasNextPage}}}`;
    const labels: string[] = [];
    const ids: string[] = [];
    let after: string | null = null;
    for (let at = 0; at <= expected.length; at += 1) {
      const answer = (await graphql(query, {id, after}))['related'] as any;
      expect(answer.totalCount).toBe(expected.length);
      const rows = answer.edges as {node: {label: string}; edgeId: string}[];
      if (rows.length === 0) {
        expect(answer.pageInfo.hasNextPage).toBe(false);
        expect(labels).toEqual([...expected]);
        expect(new Set(ids).size).toBe(ids.length);
        return ids;
      }
      expect(rows).toHaveLength(1);
      labels.push(rows[0]!.node.label);
      ids.push(rows[0]!.edgeId);
      expect(answer.pageInfo.hasNextPage).toBe(at < expected.length - 1);
      after = answer.pageInfo.endCursor as string;
    }
    throw new Error(`the connection did not end past the last link: ${labels.join(', ')}`);
  };
  expect(new Set(await walk('', root, ['paged-a', 'paged-a', 'paged-b']))).toEqual(new Set(everyLink));
  expect(new Set(await walk('orderBy: [{field: "name"}], ', root, ['paged-a', 'paged-a', 'paged-b']))).toEqual(new Set(everyLink));
  // The way back reads the links that arrive at the entity: both constraints of the same pair are still two links.
  expect(new Set(await walk('inverse: true, ', first, ['paged-root', 'paged-root'])).size).toBe(2);

  // A page that ends inside the pair leaves the second constraint of the same pair to the page after it.
  const page = `query($id:ID!,$after:String){related(id:$id,edge:"mentions",kinds:["demo.repository"],first:2,after:$after){totalCount edges{node{label} edgeId} pageInfo{endCursor hasNextPage}}}`;
  const head = (await graphql(page, {id: root}))['related'] as any;
  expect(head.totalCount).toBe(3);
  expect(head.pageInfo.hasNextPage).toBe(true);
  expect(head.edges.map((edge: any) => edge.node.label)).toEqual(['paged-a', 'paged-a']);
  const tail = (await graphql(page, {id: root, after: head.pageInfo.endCursor}))['related'] as any;
  expect(tail).toMatchObject({totalCount: 3, pageInfo: {hasNextPage: false}, edges: [{node: {label: 'paged-b'}}]});

  // A cursor this connection wrote before its page named the link — the order key and the node id alone — is not refused:
  // it pages on by the node id, which is what its reader's next page meant when the server wrote it.
  const single = (await graphql(`query($id:ID!){related(id:$id,edge:"mentions",kinds:["demo.repository"],first:1){edges{node{label}} pageInfo{endCursor}}}`, {id: root}))['related'] as any;
  const written = JSON.parse(Buffer.from(single.pageInfo.endCursor as string, 'base64url').toString('utf8')) as {o: unknown[]; id: string; e?: string};
  delete written['e'];
  const legacy = Buffer.from(JSON.stringify(written), 'utf8').toString('base64url');
  const fromLegacy = (await graphql(`query($id:ID!,$after:String){related(id:$id,edge:"mentions",kinds:["demo.repository"],first:10,after:$after){totalCount edges{node{label}}}}`, {id: root, after: legacy}))['related'] as any;
  expect(fromLegacy.totalCount).toBe(3);
  expect(fromLegacy.edges.map((edge: any) => edge.node.label)).toEqual(['paged-b']);
  // Any other connection refuses a cursor that names a link it has no row to place: the key belongs to `related`.
  const foreign = await refusal(`{ allDemoRepository(first: 1, after: "${Buffer.from(JSON.stringify({o: [], id: written.id, e: '1'}), 'utf8').toString('base64url')}") { totalCount } }`);
  expect(foreign.message).toContain('cursor returned by this connection');
});

test('cochange counts distinct shared events and the target event denominator', async () => {
  const ref = (name: string) => ({kind: 'demo.repository', key: {name}});
  const names = ['co-target','co-sibling','co-once','co-event1','co-event2','co-event3'];
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    return await publishGraphDrafts(tx, contract, {
    vertices: names.map((name)=>({...ref(name),values:{},producer:'cochange',producerVersion:'1'})),
    edges: [
      ['co-event1','co-target','a'], ['co-event1','co-target','b'], ['co-event2','co-target','a'], ['co-event3','co-target','a'],
      ['co-event1','co-sibling','a'], ['co-event1','co-sibling','b'], ['co-event2','co-sibling','a'], ['co-event1','co-once','a'],
    ].map(([from,to,discriminator])=>({kind:'mentions',from:ref(from!),to:ref(to!),discriminator:discriminator!,producer:'cochange',producerVersion:'1'})),
    removals: [],
  },1,{author:'cochange@1'});
  });
  const found = await graphql(`{entityByKey(kind:"demo.repository",key:{name:"co-target"}){id}}`);
  const data = await graphql(`query($id:ID!){cochange(id:$id,edge:"mentions"){node{label}count total share}}`,{id:(found['entityByKey'] as any).id});
  const rows = data['cochange'] as any[];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({node:{label:'co-sibling'},count:2,total:3});
  expect(rows[0].share).toBeCloseTo(200/3,8);
});

test('source answers the canonical byte count through the actual GraphQL response', async () => {
  const asks: Record<string, unknown>[] = [];
  const answer = await executeGraphql(owner, {
    manifest, folder,
    readText: async (ask) => {
      asks.push(ask);
      return {text: 'const n = 1;\n', blob: ask.blob, lines: 1, bytes: 13, binary: false, from: ask.from, complete: true, language: 'TypeScript', moved: ask.moved, next: null};
    },
  }, {query: '{source(repository:"r1",path:"sample.ts"){text blob lines bytes binary from complete language moved next{line column}}}'});
  const body = answer.body as MessageBody;
  expect(answer.status).toBe(200);
  expect(body.errors).toBeUndefined();
  expect(body.data).toEqual({source: {text: 'const n = 1;\n', blob: 'source-blob', lines: 1, bytes: 13, binary: false, from: 1, complete: true, language: 'TypeScript', moved: false, next: null}});
  expect(asks).toEqual([{repository: 'r1', path: 'sample.ts', blob: 'source-blob', from: 1, moved: false}]);
});


describe('read selectors are validated without partial data', () => {
  test.each([
    ['{ search(text: "a", kinds: ["missing.kind"]) { totalCount } }', '/kinds/0'],
    ['{ allDemoFile(first: -1) { totalCount } }', '/first'],
    ['{ allDemoFile(after: "broken") { totalCount } }', '/after'],
    ['{ allDemoFile(orderBy: [{field: missing}]) { totalCount } }', '/query'],
    ['{ allDemoFileAggregate { groupBy(field: "missing") { count } } }', '/field'],
  ])('refuses %s', async (query, path) => {
    const answer = await executeGraphql(owner, { manifest, folder }, { query });
    expect(answer.status).toBe(400);
    expect(answer.body.data).toBeUndefined();
    expect(answer.body.errors?.[0]?.extensions).toMatchObject({ code: 'SCHEMA_INVALID', path, retryable: false });
    expect(answer.body.errors?.[0]?.extensions).toHaveProperty('actual');
    expect(answer.body.errors?.[0]?.extensions).toHaveProperty('expected');
  });
});


test('GraphQL variable coercion returns a coded refusal without partial data', async () => {
  const answer = await executeGraphql(owner, { manifest, folder }, { query: 'query ($first: Int) { allDemoFile(first: $first) { totalCount } }', variables: { first: 'wrong' } });
  expect(answer.status).toBe(400);
  expect(answer.body.data).toBeUndefined();
  expect(answer.body.errors?.[0]?.extensions).toMatchObject({ code: 'SCHEMA_INVALID', path: '/variables', actual: { first: 'wrong' }, retryable: false });
});

test('0039.20/32 merged member ids resolve to the survivor in one metadata batch', async () => {
  const { generatedTableName } = await import('../src/graph/contract.js');
  const { cataloguePageTemplate } = await import('../src/knowledge/page-template-kind.js');
  const { resolveDuplicate } = await import('../src/graph/merges.js');
  const { startupBinding } = await import('../src/graph/manifest-publication.js');
  const mergeContract = withAssertionContract(withManifestContract({ vertex: [{ name: 'sample', table: generatedTableName('sample', 'vertex'), key: ['name'], capability: 'fixture', fields: [
    { name: 'name', type: 'text' as const }, { name: 'synonyms', type: 'json' as const, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } },
  ] }, cataloguePageTemplate().vertex], edge: [{ name: 'related', from: ['sample'], to: ['sample'], repeats: false, cardinality: { from: 'many' as const, to: 'many' as const }, labels: { en: { out: 'related', in: 'related' }, ru: { out: 'related', in: 'related' } }, fields: [], capability: 'fixture' }], dictionary: [] }));
  const database = await createTestDatabaseOwner({ graphContract: mergeContract });
  try {
    const scope = await database.transaction(SQL_TRANSACTION_KINDS.write, async tx => (await startupBinding(tx, mergeContract, 'fixture')).binding.productUid);
    const source = await registerSystemSource(database, mergeContract, { type: 'plugin', installationKey: 'executor-merge', scope, version: '1' });
    const binding = bindGraphProducer(database, mergeContract, { principal: source.principal, vertices: { sample: ['synonyms'], 'system.content-snapshot': ['content', 'digest'] }, edges: { related: [] }, actions: ['assert', 'merge', 'retract-own'] });
    const digest = createHash('sha256').update('Merge evidence').digest('hex');
    const ref = (name: string) => ({ kind: 'sample', key: { name } });
    await database.transaction(SQL_TRANSACTION_KINDS.write, async tx => {
      await activateGraphProducer(tx, mergeContract, binding);
      await publishGraphDrafts(tx, mergeContract, { vertices: [
        ...['one', 'two', 'parent'].map(name => ({ ...ref(name), values: { synonyms: ['shared'] }, producer: 'fixture', producerVersion: '1' })),
        { kind: 'system.content-snapshot', key: { digest }, values: { content: 'Merge evidence' }, producer: 'fixture', producerVersion: '1' },
      ], edges: ['one', 'two'].map(name => ({ kind: 'related', from: ref(name), to: ref('parent'), producer: 'fixture', producerVersion: '1' })), removals: [] });
    });
    const members = (await database.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readKindAssertions(tx, 'vertex', 'sample', ['name'], { contract: mergeContract }))).filter(row => row.values['name'] !== 'parent');
    await database.transaction(SQL_TRANSACTION_KINDS.write, async tx => {
      await activateGraphProducer(tx, mergeContract, binding);
      await resolveDuplicate(tx, mergeContract, binding, { members: members.map(row => ({ kind: 'sample', key: {}, uid: row.uid })) as unknown as readonly [import('../src/graph/contract.js').EntityRefDraft, import('../src/graph/contract.js').EntityRefDraft],
        signals: { kind: 'sample', name: 'name', synonyms: 'synonyms', edges: ['related'] }, decision: 'sure', reason: 'Confirmed duplicate', evidence: [{ target: { kind: 'system.content-snapshot', key: { digest } } }] });
    });
    const survivor = (await database.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readKindAssertions(tx, 'vertex', 'sample', ['name'], { contract: mergeContract }))).find(row => row.values['name'] !== 'parent')!;
    await database.transaction(SQL_TRANSACTION_KINDS.write, async tx => {
      await activateGraphProducer(tx, mergeContract, binding);
      await writeAssertion(tx, mergeContract, { sort: 'vertex', kind: 'sample', subjectId: String(survivor.id), property: '$exists', operation: 'retract' });
    });
    await database.transaction(SQL_TRANSACTION_KINDS.snapshot, async tx => {
      const baseManifest = manifest as KindsManifest;
      const sampleManifest = { ...baseManifest, kinds: new Map([['sample', { ...baseManifest.kinds.get('demo.repository')!, name: 'sample', key: ['name'], fields: [{ name: 'name', type: 'text' as const }, { name: 'synonyms', type: 'json' as const, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } }] }]]), edges: new Map() };
      const held = readFolderTemplates(folder);
      let metadataBatches = 0;
      const counted = { ...tx, query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
        if (sql.includes('AS requested_uid')) metadataBatches += 1;
        return await tx.query<Row>(sql, values);
      } };
      const read = new ReadContext(counted, sampleManifest, { kinds: [{ name: 'sample', key: ['name'], fields: [{ name: 'name', type: 'text' }] }], edges: [], relations: [] }, folder, 'en', 'fixture', held.templates, held.files, held.bodies, held.findings);
      const info = { fieldName: 'entity', parentType: { name: 'Query' } } as never;
      const entities = await Promise.all(members.map(row => read.resolve(undefined, { id: row.uid }, read, info)));
      expect(entities).toHaveLength(2);
      expect(entities.map(entity => (entity as { uid: string } | null)?.uid)).toEqual([survivor.uid, survivor.uid]);
      expect(metadataBatches).toBe(1);
    });
  } finally { await database.close(); }
}, 60000);

test('aggregates retain both allocated streams after an unmerge', async () => {
  const { fixture, contract } = await import('./dispute-merge-fixture.js');
  const { resolveDuplicate, unmerge } = await import('../src/graph/merges.js');
  const { loadAssertions } = await import('../src/graph/assertion-read.js');
  const f = await fixture();
  try {
    const [survivor, alias] = [...f.rows].sort((a, b) => a.id - b.id) as [typeof f.rows[number], typeof f.rows[number]];
    const merged = await f.execute(f.r, tx => resolveDuplicate(tx, contract, f.r, f.input));
    await f.execute(f.a, tx => writeAssertion(tx, contract, { sort: 'vertex', kind: 'sample', subjectId: String(survivor.id), property: 'note', value: 'new', operation: 'assert' }));
    const edits = await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => loadAssertions(tx, 'vertex', 'sample', ['note'], [survivor.id]));
    const latest = edits.find(row => row.value === 'new')!;
    expect((await f.execute(f.r, tx => unmerge(tx, contract, f.r, { mergeUid: merged.uid, reason: 'Allocate later edit', evidence: f.input.evidence, allocations: [{ assertionUid: latest.id, memberUid: alias.uid }] }))).kind).toBe('system.merge');
    const base = manifest as KindsManifest;
    const sample = { ...base.kinds.get('demo.repository')!, name: 'sample', key: ['name'], fields: [{ name: 'name', type: 'text' as const }, { name: 'note', type: 'text' as const, nullable: true }] };
    const sampleManifest = { ...base, kinds: new Map([['sample', sample]]), edges: new Map() };
    const answer = await executeGraphql(f.owner, { manifest: sampleManifest, folder }, { query: `{
      allSample { edges { node { name note } } }
      old: allSampleAggregate(where: {note: {_eq: "one"}}) { count }
      allSampleAggregate { groupBy(field: "note") { key count } }
    }` });
    expect(answer.body.errors).toBeUndefined();
    expect(answer.body.data).toMatchObject({
      allSample: { edges: expect.arrayContaining([{ node: { name: 'one', note: 'one' } }, { node: { name: 'two', note: 'new' } }]) },
      old: { count: 1 }, allSampleAggregate: { groupBy: expect.arrayContaining([{ key: 'one', count: 1 }, { key: 'new', count: 1 }]) },
    });
  } finally { await f.owner.close(); }
}, 60000);

test('navigation honors declared kind order with stable ties and absent orders', async () => {
  const held = manifest as KindsManifest;
  const entries = [...held.kinds.values()].filter(kind => kind.templatePolicy !== 'none');
  expect(entries).toHaveLength(3);
  const [first, second, third] = [entries[0]!, entries[1]!, entries[2]!];
  const later = { ...first, name: 'demo.extra', order: 1 };
  const last = { ...first, name: 'demo.last' };
  const kinds = [first, { ...second, order: 2 }, { ...third, order: 1 }, later, last];
  const ordered = { ...held, kinds: new Map(kinds.map(kind => [kind.name, kind])) };
  const answer = await executeGraphql(owner, { manifest: ordered, folder }, { query: '{ navigation { kinds { kind } } }' });
  const body = answer.body as MessageBody;
  expect(body.errors).toBeUndefined();
  const data = body.data as { navigation: { kinds: { kind: string }[] } };
  expect(data.navigation.kinds.map(kind => kind.kind)).toEqual([third.name, later.name, second.name, first.name, last.name]);
});

test('navigation counts use one aggregate over active vertices, not one graph selector per kind', async () => {
  const held = manifest as KindsManifest;
  const navigationManifest = { ...held, kinds: new Map(held.kinds) };
  navigationManifest.kinds.set('demo.empty', { ...held.kinds.get('demo.repository')!, name: 'demo.empty' });
  let aggregates = 0;
  const countStatements: string[] = [];
  const counted: DatabaseOwner = {
    ...owner,
    transaction: (kind, work) => owner.transaction(kind, tx => work({
      ...tx,
      query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
        if (sql.includes('AS kind, count(*)::int AS n')) {
          countStatements.push(sql);
          const plan = await tx.query<{ 'QUERY PLAN': { Plan: Record<string, unknown> }[] }>(`EXPLAIN (FORMAT JSON) ${sql}`, values);
          const visit = (node: Record<string, unknown>): void => {
            if (node['Node Type'] === 'Aggregate' && (node['Group Key'] as string[] | undefined)?.includes('en.name')) aggregates += 1;
            for (const child of (node['Plans'] ?? []) as Record<string, unknown>[]) visit(child);
          };
          visit(plan.rows[0]!['QUERY PLAN'][0]!.Plan);
        }
        return await tx.query<Row>(sql, values);
      },
    })),
  };
  const answer = await executeGraphql(counted, { manifest: navigationManifest, folder }, { query: `{
    navigation { kinds { kind count } }
    allDemoFile { totalCount }
    allDemoRepository { totalCount }
    allDemoSource { totalCount }
  }` });
  const body = answer.body as MessageBody;
  expect(body.errors).toBeUndefined();
  const data = body.data as Record<string, any>;
  const counts = new Map(data['navigation'].kinds.map((kind: { kind: string; count: number }) => [kind.kind, kind.count]));
  expect(counts.get('demo.file')).toBe(data['allDemoFile'].totalCount);
  expect(counts.get('demo.repository')).toBe(data['allDemoRepository'].totalCount);
  expect(counts.get('demo.source')).toBe(data['allDemoSource'].totalCount);
  expect(counts.get('demo.empty')).toBe(0);
  expect(aggregates).toBe(1);
  expect(countStatements).toHaveLength(1);
  expect(countStatements[0]?.includes(assertionValueTableName('demo.empty', 'vertex', '$exists'))).toBe(false);
});

test('search shares one active vertex selector across kinds and text fields', async () => {
  const statements: string[] = [];
  const counted: DatabaseOwner = {
    ...owner,
    transaction: (kind, work) => owner.transaction(kind, tx => work({
      ...tx,
      query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
        if (sql.startsWith('WITH hits AS')) {
          statements.push(sql);
          // The unfiltered catalogue case checks generation without executing every text selector.
          if (statements.length === 3) return { rows: [] };
        }
        return await tx.query<Row>(sql, values);
      },
    })),
  };
  for (const kinds of ['kinds: ["demo.file"]', 'kinds: ["demo.file", "demo.repository", "demo.source"]', '']) {
    const answer = await executeGraphql(counted, { manifest, folder }, { query: `{ search(text: "a", ${kinds}) { totalCount } }` });
    expect(answer.body.errors).toBeUndefined();
  }
  expect(statements).toHaveLength(3);
  // Field-value selectors also grow with the fields; count only the existence selector.
  for (const sql of statements) {
    expect(sql.match(/a\.property='\$exists'/g)).toHaveLength(1);
  }
});
