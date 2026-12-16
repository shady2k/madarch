/**
 * The database route's pages bound to a real graph (madarch-47vw.19, the architect's contract ALX-2610): a database's
 * page draws its tables with their columns inside them and lists every table with what it holds, a table's page lists its
 * columns with the foreign key each one carries and the statement the extractor read, and an index's page lists the
 * columns it covers in the order the SQL states them. The pages are the starter's own templates, composed and executed
 * against a graph holding what `db-schema` publishes, so the binding is proven by the answer the browser receives and
 * not by the shape the YAML was written in.
 */
import { browserFetch, browserGoto } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { buildSchema, parse, validate, type GraphQLSchema } from 'graphql';
import type { DatabaseOwner, OuterTransaction } from '../src/adapters/database-owner.js';
import { CLUSTER_USER, clusterEndpoint } from '../src/adapters/postgres-cluster.js';
import type { KnowledgeProduct } from '../src/knowledge/product.js';
import { DIAGRAM_MAX_BYTES, renderDiagram } from '../src/render/diagram-render.js';
import type { Frame, HTTPRequest, Page } from 'puppeteer';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { bootstrapWriteIdentity, publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { executeGraphql, readErdProjection, MAX_NODES, MAX_DEPTH, queryCost, queryDepth, type MessageBody } from '../src/graph/graphql-execute.js';
import { graphqlSchemaOf } from '../src/graphql/schema.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { composePage, splitResponse, titleIn, type Bootstrap, type PageComposition } from '../src/page-contract/index.js';
import { erdOf } from '../src/render/erd.js';
import { createTestDatabaseOwner, TEST_SERVER_VARIABLE } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createDraft } from '../src/product/draft.js';
import { addCodeRepository } from '../src/product/lifecycle.js';
import { readProduct } from '../src/product/manifest.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';

const browserEnabled = process.env['MADARCH_WIKI_E2E'] === '1';

/** The SQL the extractor read, and the lines each statement stands on. */
const SQL = [
  'CREATE TABLE orders (id bigint primary key, note text);',
  'CREATE TABLE items (id bigint primary key, order_id bigint REFERENCES orders (id), qty integer, CHECK (qty > 0));',
  'CREATE INDEX items_order ON items (order_id, qty);',
  'CREATE TRIGGER items_guard BEFORE INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION audit.guard();',
  '',
].join('\n');
const LINES = { orders: [1, 1], items: [2, 2], index: [3, 3], trigger: [4, 4] } as const;
const DIGEST = createHash('sha256').update(SQL).digest('hex');
const GIT_BLOB = createHash('sha1').update(`blob ${String(Buffer.byteLength(SQL))}\0`).update(SQL).digest('hex');
const ALTER = 'ALTER TABLE items ADD CONSTRAINT pair FOREIGN KEY (order_id, qty) REFERENCES orders (id, note);\n';
const ALTER_DIGEST = createHash('sha256').update(ALTER).digest('hex');
const alterLocator = { path: 'db/migration.sql', lineStart: 1, lineEnd: 1, digest: ALTER_DIGEST };

const RECORD_TEMPLATES = [['code.database', 'code-database'], ['code.table', 'code-table'], ['code.index', 'code-index']] as const;
/** The kind's own list page: the template a product names for its catalogue entry (madarch-47vw.23). */
const CATALOGUE_TEMPLATE = 'catalogue-code-database';
const LEGACY = join(import.meta.dir, 'fixtures/legacy-database-templates');

function legacyTemplate(name: 'code-database' | 'code-table'): string {
  const authored = readFileSync(join(LEGACY, `${name}.yaml`), 'utf8');
  // A product kept its own table-list title, FK display settings and graph context selector.
  return name === 'code-table' ? authored.replace('en: Foreign keys', 'en: References') : authored
    .replace('\n    en: Tables\n', '\n    en: Product tables\n')
    .replace('sections:', '# A product-maintained comment.\nvariables:\n  scope: { type: Int }\nsections:')
    .replace('after: $diagram_after, lang: $lang', 'after: $diagram_after, lang: $lang, context: $scope');
}

let root = '';
let folder = '';
let owner: DatabaseOwner;
let schema: GraphQLSchema;
const manifests = new Map<string, KindsManifest>();
const ids: Record<string, string> = {};
let bootstrap: Bootstrap;
let contract: ReturnType<typeof graphContractOf>;

/** One page's composed sections and the answer it drew. */
type PageAnswer = { composition: PageComposition; data: Record<string, unknown> };

/**
 * The pages the cases ask for, one answer each (madarch-ojbwq). Thirteen calls name five pages, and every call composes
 * the starter's template, validates its operation against the published schema and reads it in a snapshot of its own;
 * the file pays that five times instead of thirteen. Sharing changes no assertion: the cases hold the same fixture, the
 * same templates and the same entities, and the one write that follows the fixture — the padding publication of the
 * Databases list case — names no entity a page here asks about.
 *
 * An answer belongs to the bootstrap it was composed from, so `withLegacyTemplates` drops every answer when it
 * republishes: two historical template sets are published in turn, and each generation's page is composed, validated
 * and read of its own rather than answered from the generation before it.
 */
const pageAnswers = new Map<string, Promise<PageAnswer>>();

/** One page's answer, composed and read once for the file: a page is its kind and the entity's id. */
function page(kind: string, id: string): Promise<PageAnswer> {
  const key = `${kind}\u0000${id}`;
  const held = pageAnswers.get(key);
  if (held !== undefined) return held;
  const answer = readPage(kind, id);
  pageAnswers.set(key, answer);
  return answer;
}

/** One page's operation, validated against the schema the starter manifest publishes, and the answer it drew. */
async function readPage(kind: string, id: string): Promise<PageAnswer> {
  const composition = composePage(bootstrap, { kind, id });
  expect(composition.findings).toEqual([]);
  expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
  expect(queryDepth(parse(composition.operation))).toBeLessThanOrEqual(MAX_DEPTH);
  expect(queryCost(parse(composition.operation), schema, composition.variables)).toBeLessThanOrEqual(MAX_NODES);
  const variables = composition.variables;
  const answer = await executeGraphql(owner, { folder, manifests }, { query: composition.operation, variables });
  const body = answer.body as MessageBody;
  expect(body.errors).toBeUndefined();
  return { composition, data: splitResponse(composition, body.data as Record<string, unknown>) };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-database-pages-'));
  const git = gitEnv(SAMPLE_IDENTITY);
  const draft = createDraft({ home: root, name: 'madarch', template: 'everything', gitEnv: git });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  folder = draft.folder;
  mkdirSync(join(folder, 'db'), { recursive: true });
  writeFileSync(join(folder, 'db/schema.sql'), SQL);
  execFileSync('git', ['add', '-A'], { cwd: folder, env: git });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: git });
  const checkout = join(folder, 'repos', 'madarch');
  execFileSync('git', ['clone', '-q', folder, checkout], { cwd: root, env: git });
  const repositoryEntry = addCodeRepository({ folder, name: 'madarch', url: folder, gitEnv: git });
  expect(repositoryEntry.outcome).toBe('entered');
  expect(readProduct(folder)).toMatchObject({ ok: true, product: { name: 'madarch', repos: [{ name: 'madarch' }] } });
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  if (validation.value === undefined) throw new Error(`${join(folder, 'madarch/catalog.yaml')}:1: the starter manifest is missing`);
  const { manifest } = validation.value;
  schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  contract = withManifestContract(graphContractOf(manifest));
  const store = browserEnabled ? storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(root))) : undefined;
  owner = await createTestDatabaseOwner({ graphContract: contract, ...(store === undefined ? {} : { store }) });
  if (browserEnabled) {
    // This namespace puts the parallel FK routes on the same vertical grid column.
    const productUid = '019a0000-0000-7000-8000-000000000004';
    await owner.transaction('write', tx => bootstrapWriteIdentity(tx, 'system.product', productUid, productUid));
  }
  await publishValidatedManifests(owner, validation.value);

  const producer = { producer: 'db-schema', producerVersion: '1' };
  const repository = { kind: 'code.repository', key: { name: 'madarch' } };
  const file = { kind: 'code.file', key: { path: 'db/schema.sql' }, keyEdges: { 'code.file-repository': repository }, values: { blob: GIT_BLOB } };
  const blob = { kind: 'code.blob', key: { digest: DIGEST }, values: { content: SQL } };
  const alterFile = { ...file, key: { path: 'db/migration.sql' }, values: {} };
  const alterBlob = { kind: 'code.blob', key: { digest: ALTER_DIGEST }, values: { content: ALTER } };
  const alterEvidence = [{ target: alterBlob, locator: alterLocator }];
  const database = { kind: 'code.database', key: { name: 'madarch' }, keyEdges: { 'code.database-repository': repository }, values: { migrations: 'not-described', dbms: 'PostgreSQL' as string | null } };
  const otherDatabase = { ...database, key: { name: 'other' }, values: { ...database.values, dbms: null } };
  const emptyDatabase = { ...database, key: { name: 'empty' }, values: { ...database.values, dbms: null } };
  const table = (name: string, parent = database) => ({ kind: 'code.table', key: { name }, keyEdges: { 'code.table-database': parent }, values: { schema: 'public' } });
  const column = (tableName: string, name: string, values: Record<string, unknown>) =>
    ({ kind: 'code.column', key: { name }, keyEdges: { 'code.column-table': table(tableName) }, values });
  const otherColumn = { ...column('items', 'id', { type: 'bigint' }), keyEdges: { 'code.column-table': table('items', otherDatabase) } };
  const index = { kind: 'code.index', key: { name: 'items_order' }, keyEdges: { 'code.index-table': table('items') }, values: { unique: false, where: null, method: 'btree' } };
  const evidenceOf = (lines: readonly [number, number]) => [{ target: blob, locator: { path: 'db/schema.sql', lineStart: lines[0], lineEnd: lines[1], digest: DIGEST } }];
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        repository, file, blob, alterFile, alterBlob,
        { ...database, evidence: evidenceOf(LINES.orders) },
        { ...table('orders'), evidence: evidenceOf(LINES.orders) },
        { ...table('items'), evidence: evidenceOf(LINES.items) },
        table('unused'), otherDatabase, emptyDatabase, table('items', otherDatabase), otherColumn,
        { ...column('orders', 'id', { type: 'bigint', nullable: false, primary_key: true, unique: true }), evidence: evidenceOf(LINES.orders) },
        { ...column('orders', 'note', { type: 'text', nullable: true, primary_key: false, unique: false }), evidence: evidenceOf(LINES.orders) },
        { ...column('items', 'id', { type: 'bigint', nullable: false, primary_key: true, unique: true }), evidence: evidenceOf(LINES.items) },
        { ...column('items', 'order_id', { type: 'bigint', nullable: false, primary_key: false, unique: false }), evidence: evidenceOf(LINES.items) },
        { ...column('items', 'qty', { type: 'integer', primary_key: false, unique: false }), evidence: evidenceOf(LINES.items) },
        { ...index, evidence: evidenceOf(LINES.index) },
        { kind: 'code.trigger', key: { name: 'items_guard' }, keyEdges: { 'code.trigger-table': table('items') },
          values: { timing: 'BEFORE', events: ['INSERT', 'UPDATE'], function_name: 'audit.guard', body_unavailable: 'definition-not-found' }, evidence: evidenceOf(LINES.trigger) },
      ].map((vertex) => ({ ...vertex, ...producer })),
      edges: [
        { kind: 'code.blob-about', from: blob, to: file },
        { kind: 'code.blob-about', from: alterBlob, to: alterFile },
        { kind: 'code.declared-in', from: table('orders'), to: file },
        { kind: 'code.declared-in', from: table('items'), to: file },
        { kind: 'code.has-column', from: table('orders'), to: column('orders', 'id', {}) },
        { kind: 'code.has-column', from: table('orders'), to: column('orders', 'note', {}) },
        { kind: 'code.has-column', from: table('items'), to: column('items', 'id', {}) },
        { kind: 'code.has-column', from: table('items'), to: column('items', 'order_id', {}) },
        { kind: 'code.has-column', from: table('items'), to: column('items', 'qty', {}) },
        { kind: 'code.has-index', from: table('items'), to: index },
        { kind: 'code.index-columns', from: index, to: column('items', 'order_id', {}), discriminator: '0', values: { position: 0 } },
        { kind: 'code.index-columns', from: index, to: column('items', 'qty', {}), discriminator: '1', values: { position: 1 } },
        // `items.order_id` references `orders.id`: one constraint, stated in a table this graph holds.
        { kind: 'code.foreign-key', from: column('items', 'order_id', {}), to: column('orders', 'id', {}), discriminator: JSON.stringify(['named', 'items_order_id_fkey']), values: { constraint: 'items_order_id_fkey', target_column: 'id', position: 0 } },
        { kind: 'code.foreign-key', from: column('items', 'order_id', {}), to: column('orders', 'id', {}), discriminator: 'pair', values: { constraint: 'pair', position: 0 }, evidence: alterEvidence },
        ...['second', 'third'].map(name => ({
          kind: 'code.foreign-key', from: column('items', 'order_id', {}), to: column('orders', 'id', {}),
          discriminator: name, values: { constraint: name, position: 0 },
        })),
        { kind: 'code.foreign-key', from: column('items', 'qty', {}), to: column('orders', 'note', {}), discriminator: 'pair', values: { constraint: 'pair', position: 1 }, evidence: alterEvidence },
        { kind: 'code.foreign-key', from: column('orders', 'note', {}), to: otherColumn, discriminator: 'outside', values: { constraint: 'outside', position: 0 } },
      ].map((edge) => ({ ...edge, ...producer })),
      removals: [],
    }, 1, { author: 'db-schema@1' });
  });
  const published = await owner.run(async (tx) => await tx.query<{ uid: string; name: string | null }>(
    `SELECT n.uid::text AS uid, n.key->>'name' AS name FROM node n JOIN entity en ON en.id = n.entity_id
     WHERE en.name IN ('code.database', 'code.table', 'code.index', 'code.trigger') ORDER BY n.id`,
  ));
  const uidOf = (name: string) => {
    const found = published.rows.find((row) => row.name === name);
    if (found === undefined) throw new Error(`the graph holds no \`${name}\` entity`);
    return found.uid;
  };
  const catalogue = await owner.run(async (tx) => (await tx.query<{ uid: string }>(
    `SELECT n.uid::text AS uid FROM node n JOIN entity en ON en.id = n.entity_id
     WHERE en.name = 'manifest.kind' AND n.key->>'name' = 'code.database'`)).rows[0]?.uid);
  if (catalogue === undefined) throw new Error(`${import.meta.path}:1: the graph holds no catalogue entry for code.database`);
  bootstrap = await publishedBootstrap();
  ids['catalogue:code.database'] = catalogue;
  ids['app'] = uidOf('madarch');
  ids['items'] = uidOf('items');
  ids['orders'] = uidOf('orders');
  ids['unused'] = uidOf('unused');
  ids['empty'] = uidOf('empty');
  ids['other'] = uidOf('other');
  ids['items_order'] = uidOf('items_order');
  ids['items_guard'] = uidOf('items_guard');
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'doc.decision', key: { identifier: 'ADR-mentions' }, values: { title: 'Database decision', context: `See [[uid:${uidOf('items')}]].` }, producer: 'fixture', producerVersion: '1' }], removals: [] });
  });
}, 120_000);

afterAll(async () => {
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

const uid = (name: string): string => {
  const found = ids[name];
  if (found === undefined) throw new Error(`the fixture holds no id for \`${name}\``);
  return found;
};
const sectionOf = (composition: PageComposition, id: string) => {
  const held = composition.sections.find((one) => one.id === id);
  if (held === undefined) throw new Error(`the page holds no section \`${id}\`: ${composition.sections.map((one) => one.id).join(', ')}`);
  return held;
};


async function publishedBootstrap(): Promise<Bootstrap> {
  const answer = await executeGraphql(owner, { folder, manifests }, { query: `{
    bootstrap {
      structureRevision language home { id kind template } catalogueTemplate templates { name body }
      recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead }
    }
  }` });
  expect(answer.status).toBe(200);
  expect(answer.body.errors).toBeUndefined();
  return (answer.body.data as { bootstrap: Bootstrap }).bootstrap;
}

type LegacyGeneration = 'pre-a' | 'a' | 'custom';

/** Republish historical template sets over the fixture, then restore the starter declarations. */
async function withLegacyTemplates(work: (generation: LegacyGeneration) => Promise<void>, generations: readonly LegacyGeneration[] = ['custom']): Promise<void> {
  const files = [...RECORD_TEMPLATES.map(([, name]) => name), CATALOGUE_TEMPLATE];
  const pathOf = (name: string) => join(folder, 'templates', `${name}.yaml`);
  const originals = new Map(files.map((name) => [pathOf(name), readFileSync(pathOf(name))]));
  const customPath = pathOf('historical-custom');
  const customBytes = Buffer.from('# Product-maintained comment.\r\ntemplate: historical-custom\r\nextends: entity\r\n');
  const publish = async (message: string) => {
    execFileSync('git', ['add', '-A', '--', 'templates'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    execFileSync('git', ['commit', '-qm', message], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    const validation = validateProductManifests(folder);
    if (!validation.ok) throw new Error(validation.findings.map(finding => `${finding.file}:${finding.line}: ${finding.message}`).join('\n'));
    if (validation.value === undefined) throw new Error(`${join(folder, 'madarch/catalog.yaml')}:1: the fixture has no catalogue to publish`);
    await publishValidatedManifests(owner, validation.value);
    // A publication moves the bootstrap the pages are composed from: every answer composed before it is of a template
    // set that no longer stands, so the next page of each generation is composed, validated and read of its own.
    bootstrap = await publishedBootstrap();
    pageAnswers.clear();
  };
  writeFileSync(customPath, customBytes);
  try {
    unlinkSync(pathOf(CATALOGUE_TEMPLATE));
    for (const generation of generations) {
      for (const [, name] of RECORD_TEMPLATES) {
        const body = generation === 'custom' && name !== 'code-index'
          ? legacyTemplate(name)
          : readFileSync(join(LEGACY, generation === 'a' ? 'archify' : '', `${name}.yaml`));
        writeFileSync(pathOf(name), body);
      }
      await publish(`Publish ${generation} database templates`);
      const before = RECORD_TEMPLATES.map(([, name]) => readFileSync(pathOf(name)));
      await work(generation);
      expect(RECORD_TEMPLATES.map(([, name]) => readFileSync(pathOf(name)))).toEqual(before);
      expect(readFileSync(customPath)).toEqual(customBytes);
    }
  } finally {
    unlinkSync(customPath);
    for (const [file, before] of originals) writeFileSync(file, before);
    await publish('Restore the current fixture templates');
  }
}

test.each([
  ['code.table', 'catalogue-code-table', 20],
  ['code.column', 'catalogue-code-column', 10],
  ['code.index', 'catalogue-code-index', 20],
] as const)('the %s catalogue executes its published records operation within the server limits', async (kind, template, pageSize) => {
  const catalogue = await owner.run(async tx => (await tx.query<{ uid: string }>(
    "SELECT n.uid::text AS uid FROM node n JOIN entity en ON en.id=n.entity_id WHERE en.name='manifest.kind' AND n.key->>'name'=$1", [kind],
  )).rows[0]!.uid);
  const composition = composePage(bootstrap, { kind: 'catalogue', id: catalogue, view: 'records' });
  expect(composition.template).toBe(template);
  expect(composition.findings).toEqual([]);
  expect(composition.variables['records_first']).toBe(pageSize);
  const read = async (where?: Record<string, unknown>) => {
    const answer = await executeGraphql(owner, { folder, manifests }, {
      query: composition.operation, variables: { ...composition.variables, records_where: where },
    });
    expect(answer.body.errors).toBeUndefined();
    expect(answer.status).toBe(200);
    const data = splitResponse(composition, answer.body.data as Record<string, unknown>);
    return (data['records'] as { instances: { edges: { node: Record<string, unknown> }[] } }).instances.edges.map(edge => edge.node);
  };
  const rows = await read();
  if (kind === 'code.table') {
    expect(rows).toContainEqual(expect.objectContaining({
      id: uid('items'), relations: 4, trail: expect.arrayContaining([expect.objectContaining({ id: uid('app') })]),
      nameAssertions: expect.arrayContaining([expect.objectContaining({
        selected: true, evidence: expect.arrayContaining([expect.objectContaining({ locator: expect.objectContaining({ path: 'db/schema.sql', lineStart: 2 }) })]),
      })]),
    }));
  } else if (kind === 'code.column') {
    const filtered = await read({ _ownerName: { _contains: 'orders' } });
    expect(filtered.map(row => row['label']).sort()).toEqual(['id', 'note']);
    expect(filtered).toContainEqual(expect.objectContaining({ label: 'id', primaryKey: true }));
    expect(rows).toContainEqual(expect.objectContaining({ label: 'order_id', references: expect.objectContaining({ totalCount: 4 }) }));
  } else {
    expect(rows).toContainEqual(expect.objectContaining({ label: 'items_order', method: 'btree' }));
  }
});

test('owned link counts group visible foreign key parts', async () => {
  const count = 'ownedLinkCount(fieldOwner: {edge: "code.column-table", direction: OUT}, link: "code.foreign-key")';
  const answer = await executeGraphql(owner, { folder, manifests }, {
    query: `query ($orders: ID!, $items: ID!) {
      orders: entity(id: $orders) { count: ${count} }
      items: entity(id: $items) { count: ${count} }
    }`, variables: { orders: uid('orders'), items: uid('items') },
  });
  expect(answer.body).toEqual({ data: { orders: { count: 1 }, items: { count: 4 } } });
  await owner.transaction('write', async tx => {
    await tx.query('SAVEPOINT hidden_target');
    try {
      await bindTestWriteCapability(tx, contract);
      const { rows: [target] } = await tx.query<{ id: string }>(
        "SELECT to_node::text AS id FROM edge e JOIN entity en ON en.id=e.entity_id WHERE en.name='code.foreign-key' AND e.discriminator='outside'",
      );
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'code.column', subjectId: target!.id, property: '$exists', operation: 'assert', value: false });
      // Run the reader inside this transaction to exercise a hidden endpoint while the edge remains asserted.
      const view = new Proxy(owner, { get: (object, key, receiver) => key === 'transaction'
        ? (_mode: string, read: (snapshot: OuterTransaction) => unknown) => read(tx)
        : Reflect.get(object, key, receiver) });
      const hidden = await executeGraphql(view, { folder, manifests }, {
        query: `query ($id: ID!) { entity(id: $id) { count: ${count} } }`, variables: { id: uid('orders') },
      });
      expect(hidden.body).toEqual({ data: { entity: { count: 0 } } });
    } finally {
      await tx.query('ROLLBACK TO SAVEPOINT hidden_target');
      await tx.query('RELEASE SAVEPOINT hidden_target');
    }
  });
});

test('an owned link refusal closes the snapshot before an unrelated resolver finishes', async () => {
  const count = 'ownedLinkCount(fieldOwner: {edge: "code.column-table", direction: OUT}, link: "code.foreign-key")';
  const slowRead = Promise.withResolvers<null>();
  let slowStarted = false;
  let slowReleased = false;
  let countFinished = false;
  let columnBatchStarts = 0;
  let snapshotClosed = false;
  const releaseSlow = () => {
    slowReleased = true;
    slowRead.resolve(null);
  };
  const observed = new Proxy(owner, { get: (object, key, receiver) => key === 'transaction'
    ? (mode: 'snapshot', read: (snapshot: OuterTransaction) => Promise<unknown>) => object.transaction(mode, async tx => {
      const snapshot = new Proxy(tx, { get: (target, field, to) => field === 'query'
        ? async (...args: Parameters<OuterTransaction['query']>) => {
          if (args[1]?.includes('code.has-column')) columnBatchStarts += 1;
          if (args[0].includes('count(DISTINCT e.discriminator)')) {
            const result = await target.query(...args);
            // Keep the first batch in flight while the refusal closes the queue to the column batch.
            await Bun.sleep(30);
            countFinished = true;
            return result;
          }
          return await target.query(...args);
        }
        : Reflect.get(target, field, to) });
      return await read(snapshot);
    }).finally(() => { snapshotClosed = true; })
    : Reflect.get(object, key, receiver) });
  const deadlineMs = 3000;
  const watchdog = setTimeout(releaseSlow, deadlineMs * 2);
  try {
    const read = await executeGraphql(observed, { folder, manifests, deadlineMs, logs: () => {
      slowStarted = true;
      return slowRead.promise;
    } }, {
      query: `query ($id: ID!) {
        logs
        entity(id: $id) {
          refused: ${count.replace('code.foreign-key', 'code.renamed-from')}
          sibling: ${count}
          ... on KindCodeTable { codeHasColumn(first: 0) { totalCount } }
        }
      }`, variables: { id: uid('items') },
    });
    expect(slowStarted).toBe(true);
    expect({ status: read.status, body: read.body }).toMatchObject({
      status: 400, body: { errors: [{ extensions: { code: 'SCHEMA_INVALID', path: '/link' } }] },
    });
    expect(read.body.data).toBeUndefined();
    expect(slowReleased).toBe(false);
    expect(snapshotClosed).toBe(true);
    expect(countFinished).toBe(true);
    expect(columnBatchStarts).toBe(0);
    expect(JSON.stringify(read.body)).not.toMatch(/validation\.(?:js|ts)|\/\$bunfs\/|transaction has ended/u);
  } finally {
    clearTimeout(watchdog);
    releaseSlow();
  }
});

test.skipIf(!browserEnabled)('Chromium keeps database catalogue filters clear of column headings', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const base = `${server.url}/products/${basename(folder)}`;
    const count = 'ownedLinkCount(fieldOwner: {edge: "code.column-table", direction: OUT}, link: "code.foreign-key")';
    const refused = await browserFetch(`${base}/graphql`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `{ entity(id: "${uid('items')}") { refused: ${count.replace('code.foreign-key', 'code.renamed-from')} sibling: ${count} } }` }),
    });
    expect(refused.status).toBe(400);
    const body = await refused.text();
    expect(JSON.parse(body)).toMatchObject({ errors: [{ extensions: { code: 'SCHEMA_INVALID', path: '/link' } }] });
    expect(body).not.toMatch(/validation\.(?:js|ts)|\/\$bunfs\/|transaction has ended/u);

    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const records = '[data-section="records"]';
      const columns = '[data-section="columns"] tbody';
      for (const { width, height, lang } of [{ width: 1320, height: 750, lang: 'ru' }, { width: 1440, height: 900, lang: 'en' }]) {
        for (const theme of ['light', 'dark']) {
          const tab = await browser.newPage();
          const errors: string[] = [];
          tab.on('pageerror', error => errors.push(String(error)));
          tab.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
          tab.on('response', response => { if (response.status() >= 400) errors.push(`HTTP ${String(response.status())} ${response.url()}`); });
          try {
            await tab.setViewport({ width, height });
            await tab.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
            await tab.evaluateOnNewDocument(language => {
              if (window === window.top) localStorage.setItem('madarch-wiki-language', language);
            }, lang);
            for (const [name, heading] of [
              ['catalogue-code-column', lang === 'ru' ? 'Столбец' : 'Column'],
              ['catalogue-code-table', lang === 'ru' ? 'Таблица' : 'Table'],
            ] as const) {
              const catalogue = bootstrap.ownTemplates.find(entry => entry.template === name);
              expect(catalogue).toBeDefined();
              await browserGoto(tab, `${base}/e/catalogue/${catalogue!.id}?view=records`, { waitUntil: 'domcontentloaded' });
              await tab.waitForSelector(`${records} tbody tr, [data-testid="role-first-skip"]`);
              if (await tab.$('[data-testid="role-first-skip"]')) await tab.click('[data-testid="role-first-skip"]');
              await tab.waitForSelector(`${records} tbody tr`);
              const layout = await tab.$eval(records, section => {
                const sectionBox = section.getBoundingClientRect();
                const search = section.querySelector('[data-testid="table-search"]')!;
                const filter = search.getBoundingClientRect();
                const headers = [...section.querySelectorAll('thead th')].map(cell => {
                  const rect = cell.getBoundingClientRect();
                  return { text: cell.textContent?.trim(), width: rect.width, left: rect.left, right: rect.right, top: rect.top, clipped: cell.scrollWidth > cell.clientWidth + 1 };
                });
                return {
                  width: filter.width, heightsGap: headers[0]!.top - filter.bottom, headerWidths: headers.map(cell => Math.round(cell.width)),
                  heading: headers[0]!.text, clipped: headers.some(cell => cell.clipped),
                  overlap: headers.some((cell, index) => index > 0 && cell.left < headers[index - 1]!.right - 1),
                  outside: filter.left < sectionBox.left || filter.right > sectionBox.right,
                  insideCell: search.closest('th') !== null,
                };
              });
              console.log(`${name} ${String(width)}×${String(height)} ${theme}: ${JSON.stringify(layout)}`);
              expect(layout).toMatchObject({ heading, clipped: false, overlap: false, outside: false, insideCell: false });
              expect(layout.width).toBeGreaterThan(0);
              expect(layout.heightsGap).toBeGreaterThanOrEqual(0);
              if (name === 'catalogue-code-column') {
                const text = await tab.$eval(`${records} tbody`, section => section.textContent ?? '');
                for (const badge of ['PK', 'FK', 'UQ']) expect(text).toContain(badge);
                expect(text).not.toMatch(/ПК|ВК|УК/u);
              }
            }
            await browserGoto(tab, `${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
            await tab.waitForSelector(`${columns} tr`);
            const text = await tab.$eval(columns, section => section.textContent ?? '');
            for (const badge of ['PK', 'FK', 'UQ']) expect(text).toContain(badge);
            expect(text).not.toMatch(/ПК|ВК|УК/u);
            expect(errors).toEqual([]);
          } finally { await tab.close(); }
        }
      }
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 60_000);

// Republishing complete stock catalogues is part of the end-to-end run, alongside the Chromium checks.
// The stock fixtures come from 35911d404 (pre-A) and 408cec3cd (A).
test.skipIf(!browserEnabled)('published pre-A and A database templates keep their bindings, ERD and custom YAML bytes', async () => {
  await withLegacyTemplates(async () => {
    expect(bootstrap.recordTemplates).toEqual(expect.arrayContaining(
      RECORD_TEMPLATES.map(([kind, template]) => ({ kind, template })),
    ));
    expect(bootstrap.ownTemplates).not.toContainEqual({ id: uid('catalogue:code.database'), template: CATALOGUE_TEMPLATE });
    const records = composePage(bootstrap, { kind: 'catalogue', id: uid('catalogue:code.database'), view: 'records' });
    expect(records.template).toBe('catalogue-entity');
    const list = await executeGraphql(owner, { folder, manifests }, { query: records.operation, variables: records.variables });
    expect(list.body.errors).toBeUndefined();

    for (const [kind, entity] of [['code.database', 'app'], ['code.table', 'items']] as const) {
      const id = uid(entity);
      const diagram = composePage(bootstrap, { kind, id }, 'diagram');
      expect(diagram.findings).toEqual([]);
      expect(sectionOf(diagram, 'diagram').params['variant']).toBe('erd');
      const answer = await executeGraphql(owner, { folder, manifests }, { query: diagram.operation, variables: diagram.variables });
      expect(answer.body.errors).toBeUndefined();
      expect(splitResponse(diagram, answer.body.data as Record<string, unknown>)).toMatchObject({
        diagram: { edges: expect.arrayContaining([expect.objectContaining({ node: expect.objectContaining({ rowType: 'BOX' }) })]) },
      });
    }
    // Each generation's page is composed from the template set standing now, never answered from the generation
    // before it: the answers are dropped on every publication (madarch-ojbwq, ALX-3649).
    const index = await page('code.index', uid('items_order'));
    expect(index.composition).toEqual(composePage(bootstrap, { kind: 'code.index', id: uid('items_order') }));
    expect(index.composition.template).toBe('code-index');
    expect(bootstrap.templates).toContainEqual({
      name: 'historical-custom', body: '# Product-maintained comment.\r\ntemplate: historical-custom\r\nextends: entity\r\n',
    });
    // Reopening the product reads the same record and catalogue bindings in a new request.
    expect(await publishedBootstrap()).toEqual(bootstrap);
  }, ['pre-a', 'a']);
});

test.skipIf(browserEnabled)('the real ERD render preserves exact FK pairs and retained citations when SVG exceeds its limits', async () => {
  const socket = process.env[TEST_SERVER_VARIABLE];
  if (socket === undefined) throw new Error(`${import.meta.path}:243: the test PostgreSQL server has no socket`);
  const database = await owner.run(async tx => (await tx.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!.name);
  const product = {
    readDescriptor: async () => ({ folder, connection: { ...clusterEndpoint(socket), database, user: CLUSTER_USER } }),
  } as unknown as KnowledgeProduct;
  const runtime = Bun.which('node') ?? process.execPath;
  const shim = join(root, 'renderer-limit');
  mkdirSync(shim);
  // Run the pinned renderer, then make its output exceed the byte limit or
  // hold the renderer open after the worker has already collected the pairs.
  writeFileSync(join(shim, 'node'), `#!${process.execPath}
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
execFileSync(${JSON.stringify(runtime)}, args, { stdio: 'inherit' });
if (process.env.MADARCH_TEST_ERD_LIMIT === 'TIMEOUT') await new Promise(done => setTimeout(done, 30000));
else appendFileSync(args[2], '<!--' + 'x'.repeat(${DIAGRAM_MAX_BYTES}) + '-->');
`, { mode: 0o700 });
  // The deadline bounds the whole read — worker startup, the relation projection and the fold — and the worker posts its
  // fallback only once the pairs are collected. It sits above that read (3.9-4.0 s measured for this fixture in a 4 vCPU
  // box, where 3500 ms cut the read before the pairs) and below the 30 s the shim holds the renderer open, so the deadline
  // is what delivers the answer rather than a renderer failure of its own.
  const deadlineMs = 8000;
  for (const code of ['TOO_LARGE', 'TIMEOUT'] as const) {
    const worker = join(root, `renderer-${code}.ts`);
    const real = new URL('../src/graph/read-worker.ts', import.meta.url);
    writeFileSync(worker, `import ${JSON.stringify(real.href)};
process.env.PATH = ${JSON.stringify(shim + delimiter + process.env.PATH)};
process.env.MADARCH_TEST_ERD_LIMIT = ${JSON.stringify(code)};`);
    const answer = await renderDiagram(product, { entity: uid('items'), format: 'archify', section: 'diagram' },
      { deadlineMs, workerUrl: new URL(`file://${worker}`) });
    expect(answer.status).toBe(code === 'TIMEOUT' ? 504 : 200);
    if (!('html' in answer)) throw new Error(`${import.meta.path}:273: expected FK fallback for ${code}, got ${JSON.stringify(answer)}`);
    const data = answer.html.match(/<script id="madarch-erd-data" type="application\/json">([^<]*)<\/script>/u)?.[1] ?? '';
    expect(JSON.parse(data)).toMatchObject({ state: 'failed', code, constraints: expect.arrayContaining([expect.objectContaining({
      label: 'pair', pairs: [
        expect.objectContaining({ from: expect.objectContaining({ name: 'order_id' }), to: expect.objectContaining({ name: 'id' }), evidence: expect.objectContaining({ locator: alterLocator }) }),
        expect.objectContaining({ from: expect.objectContaining({ name: 'qty' }), to: expect.objectContaining({ name: 'note' }), evidence: expect.objectContaining({ locator: alterLocator }) }),
      ],
    })]) });
    expect(answer.html).not.toContain('<svg');
    expect(Buffer.byteLength(answer.html)).toBeLessThan(DIAGRAM_MAX_BYTES);
  }
}, 40_000);

describe('the database page draws the schema and lists its tables', () => {
  test('the database page explains the scope of the schema before its diagram', async () => {
    const { composition } = await page('code.database', uid('app'));
    const scope = sectionOf(composition, 'schema_scope');
    expect(scope.component).toBe('text');
    expect(scope.params['emptyText']).toEqual({
      en: 'The schema covers static declarations in source code. Objects created at runtime are outside its scope.',
      ru: 'Схема построена по статическим объявлениям из исходного кода. Объекты, создаваемые во время выполнения, остаются за её пределами.',
    });
    expect(composition.sections.indexOf(scope)).toBeLessThan(composition.sections.indexOf(sectionOf(composition, 'diagram')));
  });

  test('the picture holds every table, field and directed constraint inside its database', async () => {
    const { composition } = await page('code.database', uid('app'));
    const section = sectionOf(composition, 'diagram');
    expect(section.component).toBe('diagram');
    expect(section.params['variant']).toBe('erd');
    expect(composition.operation).not.toContain('s_diagram');
    const projection = await readErdProjection(owner, { folder }, { entity: uid('app'), section: section.id });
    expect(projection?.edges).toHaveLength(13);
    const { document } = erdOf(projection!.edges, { title: 'App', lang: 'en', base: '', subject: uid('app') });
    expect(document.entities.map(entity => [entity.label, entity.attributes.map(field => field.name)])).toEqual([
      ['items', ['id', 'order_id', 'qty']], ['orders', ['id', 'note']], ['unused', []],
    ]);
    expect(document.entities[0]?.attributes.map(field => field.type)).toEqual(['bigint NOT NULL', 'bigint NOT NULL', 'integer']);
    expect(document.relationships.map(link => link.label)).toEqual(['items_order_id_fkey', 'pair · minimum unknown', 'second', 'third']);
  });

  test('the list names every table with what it holds, and the migrations line states what the source said', async () => {
    const { composition, data } = await page('code.database', uid('app'));
    const rows = data[sectionOf(composition, 'tables').id] as { edges: { node: { label: string; relations: number; columns: { totalCount: number }; indexes: { totalCount: number } } }[]; totalCount: number };
    expect(rows.totalCount).toBe(3);
    expect(rows.edges.map((edge) => [edge.node.label, edge.node.columns.totalCount, edge.node.indexes.totalCount])).toEqual([
      ['items', 3, 1],
      ['orders', 2, 0],
      ['unused', 0, 0],
    ]);
    expect(rows.edges.map(edge => [edge.node.label, edge.node.relations])).toEqual([['items', 4], ['orders', 1], ['unused', 0]]);
    // One grid: the database's whole index amount stands beside its table amount, and the source's silence on the
    // migrations is no row at all — the template maps that state to no words (madarch-47vw.23).
    const factsSection = sectionOf(composition, 'migrations');
    expect(data['header']).toMatchObject({ indexes: 1, columns: 5, tables: { totalCount: 3 } });
    expect(data[factsSection.id]).toMatchObject({ migrations: 'not-described' });
    expect(composition.sections.filter((one) => one.component === 'facts')).toHaveLength(1);
    const migrationRow = (factsSection.params['rows'] as { readonly path: string; readonly values?: Record<string, Record<string, string>> }[]).find((row) => row.path === 'migrations')!;
    expect(migrationRow.values?.['not-described']).toEqual({ en: 'The source does not describe this database\'s migrations.', ru: 'Источник не описывает миграции этой базы.' });
    // The tables list keeps the schema inside the name the graph states and draws no separate column for it.
    expect((sectionOf(composition, 'tables').params['columns'] as { readonly path: string }[]).map((column) => column.path)).toEqual(['node.label', 'node.columns.totalCount', 'node.relations', 'node.indexes.totalCount']);
    expect(sectionOf(composition, 'tables').params['stickyHeader']).toBe(true);
    // The page's way into the graph's own record is gone, and its way into the journal stands below the sections.
    for (const id of ['details', 'outgoing', 'backlinks']) expect(composition.sections.map((one) => one.id)).not.toContain(id);
    expect(composition.journalLink).toBe('bottom');
  });
});

test('the published Databases list returns exact totals across cursor pages with batched aggregates', async () => {
  const repository = { kind: 'code.repository', key: { name: 'madarch' } };
  const database = (name: string) => ({ kind: 'code.database', key: { name }, keyEdges: { 'code.database-repository': repository } });
  const large = database('z-large');
  const padding = Array.from({ length: 17 }, (_, at) => database(`sample-${String(at + 1).padStart(2, '0')}`));
  const tables = Array.from({ length: 55 }, (_, at) => ({
    kind: 'code.table', key: { name: `table-${String(at + 1).padStart(2, '0')}` }, keyEdges: { 'code.table-database': large },
  }));
  const indexes = [1, 50, 55].map(position => ({
    kind: 'code.index', key: { name: `index-${String(position)}` }, keyEdges: { 'code.index-table': tables[position - 1]! },
  }));
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [...padding, large, ...tables, ...indexes].map(vertex => ({ ...vertex, producer: 'db-schema', producerVersion: '1' })),
      edges: [], removals: [],
    }, 1, { author: 'db-schema@1' });
  });

  const expectedTotals = new Map<string, readonly [number, number, number]>([
    ['empty', [0, 0, 0]], ['madarch', [3, 5, 1]], ['other', [1, 1, 0]],
    ...padding.map(({ key }) => [key.name, [0, 0, 0] as const] as const),
    ['z-large', [55, 0, 3]],
  ]);
  const { rows } = await owner.run(tx => tx.query<{ id: string; name: string }>(`
    SELECT n.uid::text AS id, n.key->>'name' AS name
    FROM node n JOIN entity en ON en.id=n.entity_id WHERE en.name='code.database'
    ORDER BY (n.key->>'name') COLLATE "C"`));
  const expected = rows.map(({ id, name }) => [id, name, ...expectedTotals.get(name)!]);

  const catalogue = uid('catalogue:code.database');
  const published = await publishedBootstrap();
  expect(published.ownTemplates).toContainEqual({ id: catalogue, template: CATALOGUE_TEMPLATE });
  const composition = composePage(published, { kind: 'catalogue', id: catalogue, view: 'records' });
  expect(composition.template).toBe(CATALOGUE_TEMPLATE);
  expect(composition.findings).toEqual([]);
  expect(composition.sections.map((one) => one.id)).toEqual(['header', 'stats', 'fillKind', 'createAuthored', 'records']);
  expect(composition.variables['records_first']).toBe(10);
  const document = parse(composition.operation);
  expect(validate(schema, document).map(error => error.message)).toEqual([]);
  const order = [{ field: 'name', direction: 'ASC' }];
  const variables = { ...composition.variables, records_orderBy: order };
  const depth = queryDepth(document);
  const cost = queryCost(document, schema, variables);
  expect(depth).toBeLessThanOrEqual(MAX_DEPTH);
  expect(cost).toBeLessThanOrEqual(MAX_NODES);

  type Records = {
    instances: {
      edges: { node: { id: string; label: string; tables: { totalCount: number }; columns: number; indexes: number; dbms: string | null } }[];
      pageInfo: { hasNextPage: boolean; endCursor: string };
      totalCount: number;
    };
  };
  const read = async (after?: string) => {
    const statements: string[] = [];
    const counting = new Proxy(owner, {
      get: (target, name, receiver) => name !== 'transaction' ? Reflect.get(target, name, receiver)
        : (kind: 'snapshot' | 'write', work: (tx: OuterTransaction) => Promise<unknown>, options?: unknown) =>
          (target.transaction as (one: 'snapshot' | 'write', run: (tx: OuterTransaction) => Promise<unknown>, more?: unknown) => Promise<unknown>)(
            kind, async (tx) => await work({ ...tx, query: (sql, values) => { statements.push(sql); return tx.query(sql, values); } }), options),
    }) as DatabaseOwner;
    const answer = await executeGraphql(counting, { folder, manifests }, {
      query: composition.operation, variables: { ...variables, records_after: after },
    });
    expect(answer.status).toBe(200);
    expect(answer.body.errors).toBeUndefined();
    const data = splitResponse(composition, answer.body.data as Record<string, unknown>);
    const { instances } = data['records'] as Records;
    const aggregates = statements.filter(sql => sql.includes('COUNT(DISTINCT target.id)')).length;
    return { ...instances, aggregates, reads: statements.length };
  };
  // Open the first page with the operation's own default and warm the cache for both measured reads.
  const defaultQuery = composition.operation.replace('$records_first: Int', '$records_first: Int = 10');
  expect(defaultQuery).not.toBe(composition.operation);
  const defaultVariables: Record<string, unknown> = { ...variables };
  delete defaultVariables['records_first'];
  const defaultPage = await executeGraphql(owner, { folder, manifests }, { query: defaultQuery, variables: defaultVariables });
  expect(defaultPage.body.errors).toBeUndefined();
  const defaultRecords = splitResponse(composition, defaultPage.body.data as Record<string, unknown>)['records'] as Records;
  expect(defaultRecords.instances.edges).toHaveLength(10);
  expect(defaultRecords.instances.edges.find(({ node }) => node.label === 'madarch')?.node.dbms).toBe('PostgreSQL');
  const first = await read();
  expect(first.totalCount).toBe(21);
  expect(first.edges).toHaveLength(10);
  expect(first.pageInfo).toEqual({ hasNextPage: true, endCursor: expect.any(String) });
  const second = await read(first.pageInfo.endCursor);
  expect(second.totalCount).toBe(21);
  expect(second.edges).toHaveLength(10);
  expect(second.pageInfo).toEqual({ hasNextPage: true, endCursor: expect.any(String) });
  const third = await read(second.pageInfo.endCursor);
  expect(third.edges).toHaveLength(1);
  expect(third.pageInfo).toEqual({ hasNextPage: false, endCursor: expect.any(String) });
  const actual = [...first.edges, ...second.edges, ...third.edges].map(({ node }) => [node.id, node.label, node.tables.totalCount, node.columns, node.indexes]);
  expect(actual).toEqual(expected);
  expect(new Set(actual.map(row => row[0])).size).toBe(21);
  expect(first.aggregates).toBe(2);
  expect(second.aggregates).toBe(2);
  expect(third.aggregates).toBe(2);
  expect(first.reads).toBe(second.reads);
  console.log(`Databases list depth/cost: ${depth}/${cost}; rows/aggregate/SQL: 10/${first.aggregates}/${first.reads}, 1/${third.aggregates}/${third.reads}`);
});

test('the table page ties trigger declarations to their table and retained source', async () => {
  const populated = await page('code.table', uid('items'));
  const triggerSection = populated.composition.sections.map(section => section.id);
  expect(triggerSection.indexOf('triggers')).toBe(triggerSection.indexOf('indexes') + 1);
  expect(populated.data['triggers']).toMatchObject({ related: { totalCount: 1, edges: [{ node: {
    id: expect.any(String), kind: 'code.trigger',
    name: 'items_guard', timing: 'BEFORE', events: ['INSERT', 'UPDATE'], functionName: 'audit.guard', bodyUnavailable: 'definition-not-found',
    nameAssertions: [expect.objectContaining({ selected: true, evidence: [expect.objectContaining({
      targetUid: expect.any(String), locator: expect.objectContaining({ path: 'db/schema.sql', lineStart: 4, lineEnd: 4 }),
    })] })],
  } }] } });
  const empty = await page('code.table', uid('orders'));
  expect(empty.data['triggers']).toMatchObject({ related: { totalCount: 0, edges: [] } });
});

test('the trigger page states its own facts and the statement that declares it', async () => {
  const { composition, data } = await page('code.trigger', uid('items_guard'));
  // Its own template, not the base entity page whose Details would name the extractor's fields in one language.
  expect(composition.template).toBe('code-trigger');
  // No diagram of two boxes, no English field list and no raw relation lists: the index page's own choice.
  expect(composition.sections.map(section => section.id)).toEqual(['header', 'facts', 'definition', 'editAuthored']);
  expect(data[sectionOf(composition, 'facts').id]).toMatchObject({
    timing: 'BEFORE', events: ['INSERT', 'UPDATE'], functionName: 'audit.guard', bodyUnavailable: 'definition-not-found',
    codeTriggerTable: { edges: [{ node: { node: expect.objectContaining({ kind: 'code.table', label: 'items' }) } }] },
  });
  const definition = data[sectionOf(composition, 'definition').id] as { nameAssertions: { selected: boolean; evidence: { targetUid: string; locator: { path: string; lineStart: number; lineEnd: number } }[] }[] };
  const evidence = definition.nameAssertions.find(assertion => assertion.selected)?.evidence[0];
  expect(evidence?.locator).toMatchObject({ path: 'db/schema.sql', lineStart: LINES.trigger[0], lineEnd: LINES.trigger[1] });
  expect(typeof evidence?.targetUid).toBe('string');
});

test.skipIf(!browserEnabled)('Chromium shows trigger facts, opens their pinned source and describes an empty table', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const tab = await browser.newPage();
      await tab.setViewport({ width: 1320, height: 900 });
      await tab.evaluateOnNewDocument(() => { if (window === window.top) localStorage.setItem('madarch-wiki-language', 'ru'); });
      const base = `${server.url}/products/${basename(folder)}`;
      const triggers = '[data-section="triggers"]';
      await browserGoto(tab, `${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
      await tab.waitForSelector(`${triggers} tbody tr, [data-testid="role-first-skip"]`);
      if (await tab.$('[data-testid="role-first-skip"]')) await tab.click('[data-testid="role-first-skip"]');
      const row = await tab.waitForSelector(`${triggers} tbody tr`);
      expect(await row!.$$eval('td', cells => cells.map(cell => cell.textContent?.trim()))).toEqual([
        'items_guard', 'BEFORE', 'INSERT, UPDATE', expect.stringContaining('audit.guard'), 'db/schema.sql:4',
      ]);
      expect(await row!.$eval('td:nth-child(4)', cell => cell.textContent)).toContain('Определение функции не найдено');
      expect(await tab.$(`${triggers} [data-testid="source-excerpt"]`)).toBeNull();
      // The name is the trigger's own page, not text: a section that quotes a declaration opens it (madarch-47vw.53).
      const name = await tab.waitForSelector(`${triggers} tbody tr a[href*="/e/code.trigger/"]`);
      expect(await name!.evaluate(link => link.textContent?.trim())).toBe('items_guard');
      const triggerHref = await name!.evaluate(link => link.getAttribute('href'));
      const citation = await tab.waitForSelector(`${triggers} a[href*="/p/source-evidence"]`);
      await citation!.evaluate(link => link.scrollIntoView({ block: 'center' }));
      await citation!.click();
      await tab.waitForFunction(() => location.pathname.endsWith('/p/source-evidence'));
      const sourceLine = await tab.waitForSelector('[data-testid="source-page"] #L4');
      expect(await sourceLine!.evaluate(line => line.textContent)).toContain('CREATE TRIGGER items_guard');
      // The trigger's page draws its own template: the labels are the reader's, and the statement's source stands on it.
      await browserGoto(tab, `${server.url}${triggerHref}`, { waitUntil: 'domcontentloaded' });
      const facts = '[data-section="facts"]';
      const readTriggerPage = async (open: Page, labels: string[], values: string[], source: string) => {
        await open.waitForSelector(`${facts} [data-testid="facts"], [data-testid="role-first-skip"]`);
        if (await open.$('[data-testid="role-first-skip"]')) await open.click('[data-testid="role-first-skip"]');
        expect({
          labels: await open.$$eval(`${facts} dt`, terms => terms.map(term => term.textContent?.trim())),
          values: await open.$$eval(`${facts} [data-testid="fact-value"]`, cells => cells.map(cell => cell.textContent?.trim())),
        }).toEqual({ labels, values });
        // The table the trigger stands on is its own page, and the definition is the statement the source proves.
        expect(await open.$eval(`${facts} a[href*="/e/code.table/"]`, link => link.textContent?.trim())).toBe('items');
        expect(await open.$$eval('[data-section="definition"] summary', summaries => summaries.map(summary => summary.textContent?.trim())))
          .toEqual([source]);
        await open.click('[data-section="definition"] summary');
        const declaration = await open.waitForSelector('[data-section="definition"] [data-testid="source-excerpt"]');
        expect(await declaration!.evaluate(box => box.textContent)).toContain('CREATE TRIGGER items_guard');
      };
      await readTriggerPage(tab, ['Таблица', 'Когда', 'События', 'Функция', 'Тело функции'],
        ['items', 'BEFORE', 'INSERT, UPDATE', 'audit.guard', 'Определение функции не найдено'], 'Открыть исходный код');
      // A reader whose language is English reads the same page in English: every label is the template's own text.
      const english = await browser.newPage();
      try {
        await english.setViewport({ width: 1320, height: 900 });
        await english.evaluateOnNewDocument(() => { if (window === window.top) localStorage.setItem('madarch-wiki-language', 'en'); });
        await browserGoto(english, `${server.url}${triggerHref}`, { waitUntil: 'domcontentloaded' });
        await readTriggerPage(english, ['Table', 'When', 'Events', 'Function', 'Function body'],
          ['items', 'BEFORE', 'INSERT, UPDATE', 'audit.guard', 'Function definition not found'], 'Open source');
      } finally { await english.close(); }
      await browserGoto(tab, `${base}/e/code.table/${uid('orders')}`, { waitUntil: 'domcontentloaded' });
      await tab.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('У таблицы нет триггеров'), {}, triggers);
      expect(await tab.$(`${triggers} table`)).toBeNull();
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 60_000);

test.skipIf(!browserEnabled)('Chromium follows a document mention and omits empty relation sections', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const tab = await browser.newPage();
      const base = `${server.url}/products/${basename(folder)}`;
      await browserGoto(tab, `${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
      await tab.waitForSelector('[data-section="mentions"] a, [data-testid="role-first-skip"]');
      if (await tab.$('[data-testid="role-first-skip"]')) await tab.click('[data-testid="role-first-skip"]');
      const documentLink = await tab.waitForSelector('[data-section="mentions"] a[href*="doc.decision"]');
      expect(await documentLink!.evaluate(link => link.textContent)).toContain('Database decision');
      await documentLink!.click();
      await tab.waitForFunction(() => location.pathname.includes('/e/doc.decision/'));
      await browserGoto(tab, `${base}/e/code.table/${uid('unused')}`, { waitUntil: 'domcontentloaded' });
      await tab.waitForSelector('[data-section="header"]');
      expect(await tab.$('[data-section="mentions"]')).toBeNull();
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 60_000);

test.skipIf(!browserEnabled)('Chromium keeps the ERD control bar off the tables at 390×844 in both schemes', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      const frameSelector = '[data-testid="projected-diagram"] [data-testid="archify-pane"]:not([data-hidden]) iframe';
      await page.setViewport({ width: 390, height: 844 });
      await browserGoto(page, `${server.url}/products/${basename(folder)}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      // The reader's role card is drawn once the page answers its settings, not at `domcontentloaded`: wait for the card
      // or the page, and let the card close before the picture's geometry is read (madarch-47vw.53 review).
      await page.waitForFunction(() => document.querySelector('[data-testid="page-title"]') !== null
        || document.querySelector('[data-testid="role-first-skip"]') !== null);
      if (await page.$('[data-testid="role-first-skip"]')) {
        await page.click('[data-testid="role-first-skip"]');
        await page.waitForSelector('[data-testid="role-first"]', { hidden: true });
      }
      const iframe = await page.waitForSelector(frameSelector);
      const frame = await iframe!.contentFrame();
      if (frame === null) throw new Error(`${import.meta.path}: the ERD frame did not load`);
      await frame.waitForSelector('svg[data-erd-ui] [data-node-id]');
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        // The camera settles on the fitted picture before the bar's own place in the frame is read.
        await new Promise(resolve => setTimeout(resolve, 500));
        const measured = await frame.evaluate(() => {
          const container = document.querySelector('.diagram-container');
          const nav = document.querySelector('.diagram-nav');
          const svg = container?.querySelector('svg[data-erd-ui]');
          if (container === null || nav === null || svg === null || svg === undefined) throw new Error('the ERD frame holds no control bar');
          const box = (element: Element) => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
          };
          const bar = box(nav);
          const surface = box(container);
          const picture = box(svg);
          const cards = [...svg.querySelectorAll('[data-node-id]')].map(node => ({ id: node.getAttribute('data-node-id'), ...box(node) }));
          // Two rectangles meet when each side reaches past the other's.
          const covered = cards.filter(card => card.left < bar.right - 1 && card.right > bar.left + 1
            && card.top < bar.bottom - 1 && card.bottom > bar.top + 1);
          return { bar, surface, picture, cards: cards.length, covered: covered.map(card => card.id) };
        });
        console.log(`ERD 390×844 ${scheme}: ${JSON.stringify(measured)}`);
        expect(measured.cards, `${scheme}: the picture draws its tables`).toBeGreaterThan(2);
        expect(measured.covered, `${scheme}: the control bar covers no table`).toEqual([]);
        expect(measured.picture.height, `${scheme}: the picture keeps its room above the bar`).toBeGreaterThan(150);
        // The bar stands whole inside the frame, below the drawing rather than over it.
        expect(measured.bar.top).toBeGreaterThanOrEqual(measured.picture.bottom - 1);
        expect(measured.bar.bottom).toBeLessThanOrEqual(measured.surface.bottom + 1);
        expect(measured.bar.left).toBeGreaterThanOrEqual(measured.surface.left - 1);
        expect(measured.bar.right).toBeLessThanOrEqual(measured.surface.right + 1);
        expect(measured.bar.height).toBeLessThanOrEqual(measured.surface.height / 2);
      }
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 60_000);

describe('the table page lists its columns with the foreign key each one carries', () => {
  test('a column names the column it references, and the page carries the statement that declares the table', async () => {
    const { composition, data } = await page('code.table', uid('items'));
    const rows = data[sectionOf(composition, 'columns').id] as { edges: { node: { label: string; references: { totalCount: number; edges: { node: { node: { label: string } } }[] } } }[]; totalCount: number };
    expect(rows.totalCount).toBe(3);
    const byName = new Map(rows.edges.map((edge) => [edge.node.label, edge.node.references]));
    expect(byName.get('order_id')?.totalCount).toBe(4);
    expect(byName.get('qty')?.totalCount).toBe(1);
    expect(byName.get('qty')?.edges[0]?.node.node.label).toBe('note');
    const diagram = sectionOf(composition, 'diagram');
    const projection = await readErdProjection(owner, { folder }, { entity: uid('items'), section: diagram.id });
    const model = erdOf(projection!.edges, { title: 'Items', lang: 'en', base: '', subject: uid('items') });
    expect(model.document.entities.map(entity => entity.label)).toEqual(['items', 'orders']);
    const pair = model.constraints.find(constraint => constraint.label === 'pair');
    expect(pair?.pairs.map(pair => [pair.from.name, pair.to.name])).toEqual([['order_id', 'id'], ['qty', 'note']]);
    expect(pair?.pairs.map(pair => pair.evidence)).toEqual([
      expect.objectContaining({ locator: alterLocator }), expect.objectContaining({ locator: alterLocator }),
    ]);
    const definition = data[sectionOf(composition, 'definition').id] as { nameAssertions: { selected: boolean; evidence: { targetUid: string; locator: { path: string; lineStart: number; lineEnd: number } }[] }[] } | null;
    const evidence = definition?.nameAssertions.find(assertion => assertion.selected)?.evidence[0];
    expect(evidence?.locator).toMatchObject({ path: 'db/schema.sql', lineStart: LINES.items[0], lineEnd: LINES.items[1] });
    expect(typeof evidence?.targetUid).toBe('string');
    const variables = { id: evidence!.targetUid, path: evidence!.locator.path };
    const query = `query Retained($id: ID!, $path: String!) {
      source(repository: "madarch", path: $path, evidenceTarget: $id, from: 2, to: 2) { text moved }
    }`;
    const source = await executeGraphql(owner, { folder, manifests, readText: async () => { throw new Error('the current file cannot prove the statement'); } }, { query, variables });
    expect(source.body).toMatchObject({ data: { source: { text: `${SQL.split('\n')[1]}\n`, moved: null } } });
    const unavailable = await executeGraphql(owner, { folder, manifests }, { query, variables: { ...variables, path: 'another.sql' } });
    expect(unavailable.body).toMatchObject({ data: { source: null } });
  });
});

test.skipIf(!browserEnabled)('Chromium follows the complete database diagram to the local diagram and opens pinned DDL', () => withLegacyTemplates(async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productFolder: folder, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1150, height: 900 });
      const errors: string[] = [];
      const renderRequests: string[] = [];
      const firstRender = Promise.withResolvers<HTTPRequest>();
      await page.setRequestInterception(true);
      let evidenceReads = 0;
      page.on('pageerror', error => errors.push(String(error)));
      page.on('response', response => {
        if (/\/(graphql|render\/diagram)(\?|$)/u.test(response.url()) && response.status() >= 400) errors.push(`HTTP ${response.status()} ${response.url()}`);
      });
      page.on('request', request => {
        if (request.url().includes('/render/diagram?')) {
          renderRequests.push(request.url());
          if (renderRequests.length === 1) { firstRender.resolve(request); return; }
        }
        void request.continue();
        if (request.method() !== 'POST' || !request.url().endsWith('/graphql')) return;
        const body = JSON.parse(request.postData() ?? '{}') as { query?: string };
        if (body.query?.includes('query RetainedCitation')) evidenceReads += 1;
      });
      const diagram = '[data-testid="projected-diagram"]';
      const edge = 'svg[data-erd-ui] path[data-edge-id]';
      const frameOf = async () => {
        const iframe = await page.waitForSelector(`${diagram} [data-testid="archify-pane"]:not([data-hidden]) iframe`);
        const frame = await iframe?.contentFrame();
        if (frame == null) throw new Error(`${import.meta.path}:297: Archify iframe did not load`);
        await frame.waitForSelector('svg[data-erd-ui]');
        return frame;
      };
      await browserGoto(page, `${server.url}/e/code.database/${uid('app')}?scope=1&unused=ignored`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(selector => document.querySelector(selector) !== null || document.querySelector('[data-testid="role-first-skip"]') !== null, {}, diagram);
      if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
      await page.waitForSelector(`${diagram} [role="status"]`);
      expect(await page.$(`${diagram} [data-testid="archify-pane"]:not([data-hidden])`)).toBeNull();
      const render = await firstRender.promise;
      expect(new URL(render.url()).searchParams.get('params')).toBe('{"scope":"1"}');
      expect(new URL(render.url()).searchParams.get('role')).toBe('everything');
      await render.continue();
      const database = await frameOf();
      expect(await database.$$(edge)).toHaveLength(4);
      const optionality = await database.$$eval(edge, edges => edges.map(path => [path.getAttribute('data-edge-label'), path.getAttribute('marker-end')]));
      expect(optionality.find(([label]) => label === 'pair · minimum unknown')?.[1]).toBeNull();
      expect(optionality.find(([label]) => label === 'second')?.[1]).toBe('url(#er-one-end)');
      expect(renderRequests).toHaveLength(1);
      await page.evaluate(id => {
        const origin = location.origin;
        dispatchEvent(new MessageEvent('message', { origin, source: window, data: { madarch: 'open', href: `/e/code.table/${id}` } }));
      }, uid('items'));
      expect(new URL(page.url()).pathname).toBe(`/e/code.database/${uid('app')}`);
      const scale = () => database.$eval('[data-view-percent]', element => element.textContent);
      const fitted = await scale();
      await database.click('[data-view="in"]');
      expect(await scale()).not.toBe(fitted);
      await database.click('[data-view="reset"]');
      expect(await scale()).toBe(fitted);
      const titles = await database.$$('svg[data-erd-ui] [data-node-label]');
      const items = await Promise.all(titles.map(title => title.evaluate(node => node.textContent)));
      expect(await page.$eval('[data-section="tables"] h2', heading => heading.textContent)).toBe('Product tables');
      const tableTitle = titles[items.indexOf('items')];
      expect(tableTitle).toBeDefined();
      await tableTitle!.click();
      await page.waitForFunction(id => location.pathname.endsWith(id) && document.querySelector('[data-section="definition"] summary') !== null, {}, uid('items'));
      const table = await frameOf();
      expect(await table.$$(edge)).toHaveLength(4);
      expect(renderRequests).toHaveLength(2);
      const pairs = await page.$eval('[data-testid="diagram-constraints"]', panel => panel.textContent ?? '');
      expect(pairs).toContain('order_id');
      expect(pairs).toContain('qty');
      expect(pairs.indexOf('order_id')).toBeLessThan(pairs.indexOf('qty'));
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction(selector => {
        const viewport = document.querySelector(`${selector} iframe`) as HTMLIFrameElement | null;
        return viewport !== null && viewport.clientWidth > 0 && viewport.clientWidth <= document.documentElement.clientWidth
          && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
      }, {}, diagram);
      await table.waitForFunction(() => document.documentElement.scrollHeight <= innerHeight + 2);
      const columnLink = 'a[data-madarch-link]:has([data-er-row])';
      const href = await table.$eval(columnLink, column => column.getAttribute('href'));
      expect(href).toMatch(/^\/e\/code\.column\//u);
      const opened = browser.waitForTarget(target => target.type() === 'page' && new URL(target.url()).pathname === href, { timeout: 8000 });
      await page.keyboard.down('Control');
      try { await table.click(`${columnLink} text.t-primary`); } finally { await page.keyboard.up('Control'); }
      await (await (await opened).page())?.close();
      expect(new URL(page.url()).pathname).toBe(`/e/code.table/${uid('items')}`);
      await table.$eval(columnLink, column => column.focus());
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => location.pathname.includes('/e/code.column/'));
      await page.goBack();
      await page.waitForSelector('[data-section="definition"] summary');
      expect(evidenceReads).toBe(0);
      const foreignKeySource = await page.waitForSelector('[data-testid="diagram-constraints"] summary');
      await foreignKeySource!.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="diagram-constraints"] [data-testid="source-excerpt"]')?.textContent?.includes('ALTER TABLE items ADD CONSTRAINT pair'));
      expect(evidenceReads).toBe(1);
      await page.click('[data-section="definition"] summary');
      await page.waitForFunction(() => document.querySelector('[data-section="definition"] [data-testid="source-excerpt"]')?.textContent?.includes('CREATE TABLE items'));
      expect(evidenceReads).toBe(2);
      writeFileSync(join(folder, 'db/schema.sql'), '-- newer content\n');
      execFileSync('git', ['add', 'db/schema.sql'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
      execFileSync('git', ['commit', '-qm', 'replace schema file'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
      await page.click('[data-section="definition"] [data-testid="source-card"] a');
      await page.waitForFunction(() => location.pathname.endsWith('/p/source-evidence')
        && document.querySelector('[data-testid="source-page"] #L2')?.textContent?.includes('CREATE TABLE items'));
      expect(evidenceReads).toBe(3);
      await page.goBack();
      await page.waitForSelector('[data-section="indexes"]');
      await page.click(`[data-section="indexes"] a[href$="/e/code.index/${uid('items_order')}"]`);
      await page.waitForFunction((id) => location.pathname.endsWith(id)
        && document.querySelector('[data-section="definition"] summary') !== null
        && document.querySelector('[data-testid="projected-diagram"]') === null, {}, uid('items_order'));
      expect(await page.$(diagram)).toBeNull();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}), 120_000);

/**
 * Opens a page and answers the reader's first-visit role card before the test presses anything (madarch-47vw.25). The card
 * is drawn once `/api/settings` answers, so that answer is the signal that says whether it is drawn at all: a check of the
 * page right after `domcontentloaded` finds neither the card nor its absence, and the card then opens over a page the test
 * is already pressing — every press lands on the card's overlay instead, and the run times out without a cause on screen.
 *
 * The answer is required, never guessed (the review of madarch-47vw.25): a page whose own settings read timed out, failed
 * or answered no boolean `asked` fails here with that cause. A run that carried on without the answer would press a page
 * whose card may still open, and the card that opens after the fixture's check takes the press (`#root` becomes
 * `aria-hidden` with `pointer-events: none`, so every press lands on the card's overlay instead).
 */
async function visit(page: Page, url: string): Promise<void> {
  const settings = page.waitForResponse(
    response => response.request().method() === 'GET' && response.url().endsWith('/api/settings') && response.frame() === page.mainFrame(),
    { timeout: 15_000 });
  await browserGoto(page, url, { waitUntil: 'domcontentloaded' }).catch((cause: unknown) => {
    void settings.catch(() => undefined);
    throw new Error(`the fixture could not open ${url}`, { cause });
  });
  const answer = await settings.catch((cause: unknown) => {
    throw new Error(`the page ${url} did not answer its own GET /api/settings, so whether the reader's role card is drawn stays unknown`, { cause });
  });
  if (!answer.ok()) throw new Error(`the page ${url} answered its own GET /api/settings with ${answer.status()}, so whether the reader's role card is drawn stays unknown`);
  const body = await answer.json().catch((cause: unknown) => {
    throw new Error(`the page ${url} answered its own GET /api/settings with a body that is not JSON`, { cause });
  }) as { asked?: unknown };
  if (typeof body.asked !== 'boolean') throw new Error(`the page ${url} answered its own GET /api/settings without the boolean asked: ${JSON.stringify(body.asked)}`);
  if (body.asked) return; // The reader already said which role they read as on this machine: the card is not drawn.
  await page.waitForSelector('[data-testid="role-first-skip"]', { timeout: 15_000 }).catch((cause: unknown) => {
    throw new Error(`the page ${url} says the reader was not asked their role yet, but drew no role card to answer`, { cause });
  });
  await page.click('[data-testid="role-first-skip"]');
  await page.waitForSelector('[data-testid="role-first"]', { hidden: true, timeout: 30_000 }).catch((cause: unknown) => {
    throw new Error(`the reader's role card stayed open on ${url} after the fixture skipped it`, { cause });
  });
}

/** The sections a page draws behind a press, and the ones a reader opened: the graph's own dump (madarch-47vw.20). */
async function collapsedSections(page: {
  $$eval: (selector: string, read: (nodes: Element[]) => { raw: [string, boolean][]; open: string[] }) => Promise<{ raw: [string, boolean][]; open: string[] }>;
}): Promise<{ raw: [string, boolean][]; open: string[] }> {
  return await page.$$eval('[data-testid="collapsed-section"]', (nodes) => {
    const raw = nodes.map((node): [string, boolean] => [node.getAttribute('data-section-id') ?? '', node.hasAttribute('open')]);
    return { raw, open: raw.filter(([, open]) => open).map(([id]) => id) };
  });
}

test.skipIf(!browserEnabled)('Chromium switches between table structure and retained SQL', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      const base = `/products/${basename(folder)}`;
      const problems: string[] = [];
      page.on('pageerror', error => problems.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
      page.on('response', response => { if (response.status() >= 400) problems.push(`HTTP ${response.status()} ${response.url()}`); });
      await page.setViewport({ width: 390, height: 844 });
      await visit(page, `${server.url}${base}/e/code.table/${uid('items')}`);
      const table = '[data-section="columns"] tbody';
      const source = '[data-section="definition"] [data-testid="source-excerpt"]';
      const tabs = '[data-section="structure"] [role="tab"]';
      await page.waitForSelector(table, { visible: true }).catch(async (error) => {
        const text = await page.$eval('body', element => element.innerText.slice(-1500));
        throw new Error(`Could not open table: ${text}; ${problems.join(', ')}`, { cause: error });
      });
      expect(await page.$(source)).toBeNull();
      const triggers = await page.$$(tabs);
      await triggers[0]!.focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector(source, { visible: true });
      expect(await page.$eval(source, node => node.textContent)).toContain('CREATE TABLE items');
      expect(await page.$eval(table, node => node.closest('[role="tabpanel"]')?.hasAttribute('hidden'))).toBe(true);
      await page.keyboard.press('ArrowLeft');
      await page.waitForSelector(table, { visible: true });
      expect(await triggers[0]!.evaluate(tab => tab.getAttribute('aria-selected'))).toBe('true');
      await page.click('[data-section="indexes"] a[href*="/e/code.index/"]');
      await page.waitForFunction(() => location.pathname.includes('/e/code.index/')
        && document.querySelector('[data-testid="page-title"]')?.textContent?.trim() === 'items_order');
      await page.waitForSelector(table, { visible: true });
      await page.click(tabs + '[aria-selected=false]');
      await page.waitForSelector(source, { visible: true });
      expect(await page.$eval(source, node => node.textContent)).toContain('CREATE INDEX items_order');
      await page.click('[data-section="definition"] [data-testid="source-card"] a');
      await page.waitForSelector('[data-testid="source-page"] #L3', { visible: true });
      expect(await page.$eval('[data-testid="source-page"] #L3', node => node.textContent)).toContain('CREATE INDEX items_order');
      expect(problems).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

test.skipIf(!browserEnabled)('Chromium follows the normal published Databases-to-DDL route in English and Russian', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const base = `/products/${basename(folder)}`;
      const steps = [
        { lang: 'en', width: 1440, height: 900, list: 'Indexes' },
        { lang: 'ru', width: 1320, height: 750, list: 'Индексов' },
        { lang: 'ru', width: 390, height: 844, list: 'Индексов' },
      ];
      const walk = async ({ lang, width, height, list }: typeof steps[number]) => {
        const started = performance.now();
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        const errors: string[] = [];
        const replies: Promise<void>[] = [];
        let renders = 0;
        const diagramMetrics: { width: number; height: number; nodes: number }[] = [];
        page.on('pageerror', error => errors.push(String(error)));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        page.on('response', response => {
          const path = new URL(response.url()).pathname;
          if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${response.url()}`);
          if (path.endsWith('/render/diagram')) renders += 1;
          if (path.endsWith('/graphql')) replies.push(response.json().then((body: MessageBody) => {
            if (body.errors?.length) errors.push(JSON.stringify(body.errors));
          }));
        });
        const inBothThemes = async (check: (theme: 'light' | 'dark') => Promise<void>) => {
          for (const theme of ['light', 'dark'] as const) {
            await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
            await check(theme);
          }
        };
        const openDiagram = async () => {
          const iframe = await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
          const frame = await iframe?.contentFrame();
          if (frame == null) throw new Error(`${import.meta.path}: Archify iframe did not load`);
          await frame.waitForSelector('svg[data-erd-ui]');
          diagramMetrics.push(await frame.$eval('.diagram-container', container => ({
            width: Math.round(container.getBoundingClientRect().width),
            height: Math.round(container.getBoundingClientRect().height),
            nodes: container.querySelectorAll('svg[data-erd-ui] [data-node-label]').length,
          })));
          const zoom = (direction: string) => `button[data-view="${direction}"]`;
          const percent = () => frame.$eval('[data-view-percent]', label => label.textContent);
          const checkControls = async () => {
            for (const direction of ['in', 'out', 'reset']) {
              const control = zoom(direction);
              const visible = await frame.$eval(control, button => {
                const rect = button.getBoundingClientRect();
                const dock = button.parentElement!.getBoundingClientRect();
                return rect.width > 0 && rect.left >= Math.max(dock.left, 0) &&
                  rect.right <= Math.min(dock.right, innerWidth) && rect.top >= Math.max(dock.top, 0) &&
                  rect.bottom <= Math.min(dock.bottom, innerHeight) && !!button.getAttribute('aria-label') &&
                  button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
              });
              expect({ direction, lang, width, visible }).toEqual({ direction, lang, width, visible: true });
            }
          };
          await iframe!.scrollIntoView();
          await inBothThemes(async theme => {
            await frame.waitForFunction(scheme => document.documentElement.dataset['theme'] === scheme, {}, theme);
            await checkControls();
          });
          expect(await frame.$eval(zoom('in'), button => button.getAttribute('aria-label')))
            .toBe(lang === 'ru' ? 'Приблизить' : 'Zoom in');
          const initial = await percent();
          for (let step = 0; step < 4; step++) await frame.click(zoom('in'));
          expect(await percent()).not.toBe(initial);
          await checkControls();
          const enlarged = await percent();
          await frame.click(zoom('out'));
          expect(await percent()).not.toBe(enlarged);
          const surface = await frame.$('.diagram-container');
          const origin = await surface!.boundingBox();
          const point = await frame.$eval('.diagram-container', container => {
            const rect = container.getBoundingClientRect();
            for (let y = 12; y < rect.height - 50; y += 12) {
              for (let x = 12; x < rect.width - 50; x += 12) {
                const hit = document.elementFromPoint(rect.left + x, rect.top + y);
                if (hit && container.contains(hit) &&
                    !hit.closest('[data-node-id], [data-relationship-hit-key], button, [role="toolbar"]')) return { x, y };
              }
            }
            return null;
          });
          expect(origin).not.toBeNull();
          expect(point).not.toBeNull();
          const transform = () => frame.$eval('svg[data-erd-ui]', svg => svg.style.transform);
          const before = await transform();
          await page.mouse.move(origin!.x + point!.x, origin!.y + point!.y);
          await page.mouse.down();
          await page.mouse.move(origin!.x + point!.x + 45, origin!.y + point!.y + 45, { steps: 5 });
          await page.mouse.up();
          expect(await transform()).not.toBe(before);
          await checkControls();
          await frame.click(zoom('reset'));
          expect(await percent()).toBe(initial);
          return frame;
        };
        const follow = async (section: string, kind: string, id: string) => {
          const suffix = `/e/${kind}/${id}`;
          const link = await page.waitForSelector(`[data-section="${section}"] a[href$="${suffix}"]`);
          await link!.click();
          const journalHref = `${base}${suffix}?view=journal`;
          await page.waitForFunction((path, href) => location.pathname.endsWith(path)
            && document.querySelector('[data-testid="page"] > [data-journal="navigation"]:last-child a')?.getAttribute('href') === href,
          {}, suffix, journalHref);
          const journal = await page.waitForSelector('[data-testid="page"] > [data-journal="navigation"]:last-child a');
          expect(await journal!.evaluate(link => link.getAttribute('href'))).toBe(journalHref);
        };
        await page.setViewport({ width, height });
        await page.evaluateOnNewDocument(language => {
          if (window === window.top) localStorage.setItem('madarch-wiki-language', language);
        }, lang);
        await browserGoto(page, `${server.url}${base}/e/catalogue/${uid('catalogue:code.database')}?view=records`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-section="records"] tbody, [data-testid="role-first-skip"]');
        if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
        await page.waitForSelector('[data-testid="page-title"]');
        expect(await page.$eval('[data-testid="page-title"]', el => el.textContent)).toBe(lang === 'ru' ? 'Базы данных' : 'Databases');
        await page.waitForSelector('[data-testid="page-header"] [data-testid="page-action"] [data-testid="fill-kind"]');
        const fillAction = await page.$eval('[data-testid="page-header"]', header => {
          const area = header.getBoundingClientRect();
          const buttons = header.querySelectorAll('[data-testid="page-action"] [data-testid="fill-kind"]');
          const button = buttons[0]?.getBoundingClientRect();
          return {
            count: buttons.length,
            inside: button !== undefined && button.top >= area.top - 1 && button.bottom <= area.bottom + 1
              && button.left >= area.left - 1 && button.right <= area.right + 1,
          };
        });
        expect(fillAction).toEqual({ count: 1, inside: true });
        const measureHeaders = async (section: string, theme: 'light' | 'dark') => {
          const metrics = await page.$$eval(`[data-section="${section}"] th`, heads => heads.map(th => ({ text: th.textContent?.trim(), width: th.getBoundingClientRect().width, client: th.clientWidth, scroll: th.scrollWidth, left: th.getBoundingClientRect().left, right: th.getBoundingClientRect().right })));
          const overflow = metrics.filter(th => th.scroll > th.client + 1);
          const overlap = metrics.filter((th, i) => i > 0 && th.left < metrics[i - 1]!.right - 1);
          console.log(`HEADER ${width}x${height} ${theme} ${section} ${JSON.stringify({ metrics, overflow, overlap })}`);
          expect(overflow).toEqual([]);
          expect(overlap).toEqual([]);
        };
        if (width > 767) await inBothThemes(theme => measureHeaders('records', theme));
        const row = await page.waitForSelector(`[data-section="records"] tr:has(a[href$="/e/code.database/${uid('app')}"])`);
        const cells = await row!.$$eval('td', values => values.map(cell => cell.textContent?.trim()));
        expect(cells.slice(0, 4)).toEqual(['madarch', '3', '5', '1']);
        expect(cells.at(-1)).toBe('PostgreSQL');
        const totals = await page.$$eval('[data-testid="stats-strip"] dd', counters => counters.map(counter => Number(counter.textContent)));
        expect(totals).toHaveLength(4);
        expect(totals.every(total => total > 0)).toBe(true);
        expect(await page.$$eval('[data-section="records"] th', cells => cells.map(cell => cell.textContent?.trim()))).toContain(list);
        const searched = page.waitForResponse(response => {
          if (!new URL(response.url()).pathname.endsWith('/graphql')) return false;
          const request = response.request().postData();
          return request !== undefined && JSON.parse(request).variables?.records_where !== undefined;
        });
        await page.type('[data-section="records"] [data-testid="table-search"]', 'madarch');
        await page.keyboard.press('Enter');
        const searchReply = await searched;
        expect((await searchReply.json() as MessageBody).errors).toBeUndefined();
        expect(JSON.parse(searchReply.request().postData()!).variables.records_where).toEqual({ name: { _contains: 'madarch' } });
        await page.waitForFunction(() => {
          const rows = document.querySelectorAll('[data-section="records"] tbody tr');
          return rows.length === 1 && rows[0]?.querySelector('td')?.textContent?.trim() === 'madarch';
        });
        await follow('records', 'code.database', uid('app'));
        const schemaFrame = await openDiagram();
        expect(await page.$('[data-section="facts"]')).toBeNull();
        // The header states where the page's data comes from as one compact chip of the parts the graph answered: the
        // place the statement was read at, with its line, never the content digest the store keeps for the text. The
        // origin reads as that place rather than as the blob's name since `madarch-47vw.38`; the chip itself and the
        // parts a readable source yields are proven on the header in `wiki/app/src/page.test.tsx` (madarch-47vw.39).
        expect(await page.$$('[data-testid="header-metadata"] [data-testid="provenance-chip"]')).toHaveLength(1);
        expect(await page.$eval('[data-testid="provenance-chip"] a[href*="/p/source-evidence"]', link => link.textContent)).toBe('db/schema.sql:1');
        expect(await page.$eval('[data-testid="page-header"]', header => header.textContent ?? '')).not.toContain(DIGEST);
        // Archify puts its index under the picture at this width. The page's override keeps every table's whole name on
        // one line with an ellipsis and the whole name on hover: Archify's own bottom rail wraps a long name mid-word and
        // outranks the override at its earlier weight (madarch-47vw.39).
        if (width >= 1440) {
          await schemaFrame.waitForSelector('.node-outline-item strong');
          await schemaFrame.waitForFunction(() => document.documentElement.getAttribute('data-reader-rail') === 'bottom');
          const index = await schemaFrame.$$eval('.node-outline-item', (nodes) => nodes.map((node) => {
            const label = node.querySelector('strong');
            const style = label === null ? null : getComputedStyle(label);
            return {
              label: label?.textContent ?? '', title: node.getAttribute('title') ?? '',
              whiteSpace: style?.whiteSpace ?? '', textOverflow: style?.textOverflow ?? '', overflowX: style?.overflowX ?? '',
            };
          }));
          expect(index.map(one => one.label).sort()).toEqual(['items', 'orders', 'unused']);
          expect(index.map(one => [one.whiteSpace, one.textOverflow, one.overflowX])).toEqual(index.map(() => ['nowrap', 'ellipsis', 'hidden']));
          // The whole name stands on hover: an ellipsis never hides the table a reader means to open.
          expect(index.every(one => one.title.startsWith(one.label) && one.title.length >= one.label.length)).toBe(true);
        }
        const header = '[data-section="tables"] th';
        await page.waitForSelector(header);
        await inBothThemes(async theme => {
          if (width > 767) await measureHeaders('tables', theme);
          expect(await page.$eval(header, th => ({
            position: getComputedStyle(th).position,
            top: getComputedStyle(th).top,
            wrap: getComputedStyle(th.closest('.table-wrap')!).overflow,
            scrollRegion: th.closest('.shell-scroll') !== null,
          }))).toEqual({ position: 'sticky', top: '0px', wrap: width === 390 ? 'auto' : 'visible', scrollRegion: true });
        });
        const tablePath = `/e/code.table/${uid('items')}`;
        await schemaFrame.click(`svg a[data-madarch-link][href$="${tablePath}"]`);
        await page.waitForFunction(path => location.pathname.endsWith(path), {}, tablePath);
        const schemaViews = '[data-section="structure"] [role="tab"]';
        await page.waitForSelector(schemaViews);
        await openDiagram();
        const [tableTab, sourceTab] = await page.$$(schemaViews);
        expect(await tableTab!.evaluate(tab => tab.textContent)).toBe(lang === 'ru' ? 'Таблица' : 'Table');
        expect(await sourceTab!.evaluate(tab => tab.textContent)).toBe(lang === 'ru' ? 'Исходник' : 'Source');
        await tableTab!.focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('[data-section="definition"] [data-testid="source-excerpt"]')
          ?.textContent?.includes('CREATE TABLE items'));
        expect(await sourceTab!.evaluate(tab => tab.getAttribute('aria-selected'))).toBe('true');
        expect(await page.$eval('[data-section="columns"]', section => section.closest('[role="tabpanel"]')?.hasAttribute('hidden'))).toBe(true);
        await page.keyboard.press('ArrowLeft');
        expect(await tableTab!.evaluate(tab => tab.getAttribute('aria-selected'))).toBe('true');
        await page.waitForSelector('[data-section="columns"] tbody', { visible: true });
        expect(await page.$$('[data-testid="header-metadata"] [data-testid="provenance-chip"]')).toHaveLength(1);
        await page.click('[data-testid="header-metadata"] [data-testid="provenance-chip"] a[href*="/p/source-evidence"]');
        await page.waitForFunction(() => location.pathname.endsWith('/p/source-evidence')
          && document.querySelector('[data-testid="source-page"] #L2')?.textContent?.includes('CREATE TABLE items'));
        await page.goBack();
        await page.waitForSelector('[data-section="columns"] tbody');
        const tableFrameAgain = await openDiagram();
        const columnLink = 'svg a[data-madarch-link]:has([data-er-row])';
        const columnPath = await tableFrameAgain.$eval(columnLink, link => link.getAttribute('href'));
        expect(columnPath).toMatch(new RegExp(`^${base}/e/code\\.column/`));
        const opened = context.waitForTarget(target => target.type() === 'page' && new URL(target.url()).pathname === columnPath);
        await page.keyboard.down('Control');
        try { await tableFrameAgain.click(`${columnLink} text.t-primary`); } finally { await page.keyboard.up('Control'); }
        await (await (await opened).page())?.close();
        await page.waitForFunction(() => document.querySelector('[data-section="columns"] tbody')?.textContent?.includes('orders.id'));
        expect(await page.$$('[data-section="columns"] th')).toHaveLength(4);
        expect(await page.$eval('[data-section="columns"] tbody', body => body.textContent)).toContain('NOT NULL');
        const fkTable = '[data-testid="diagram-constraints"] table';
        await page.waitForSelector(fkTable);
        expect(await page.$eval(fkTable, table => table.textContent)).toContain(lang === 'ru' ? 'Исходящий ↗' : 'Outgoing ↗');
        const citation = await page.waitForSelector(`${fkTable} a[href*="/p/source-evidence"]`);
        expect(await citation!.evaluate(link => link.textContent)).toBe('db/migration.sql:1');
        await citation!.click();
        await page.waitForFunction(() => location.pathname.endsWith('/p/source-evidence'));
        await page.waitForFunction(title => document.querySelector('[data-testid="tab-bar"] [role="tab"][aria-selected="true"]')?.textContent?.trim() === title, {}, 'migration.sql');
        const retained = await page.waitForSelector('[data-testid="source-page"]');
        expect(await retained!.$eval('#L1 .file-source-code', line => line.textContent)).toBe(ALTER.trim());
        expect(await retained!.$('#L2')).toBeNull();
        await page.goBack();
        await page.waitForSelector('[data-section="columns"] tbody');
        const orderColumn = await page.$eval('[data-section="columns"] tbody tr:has(a[href*="/e/code.column/"])', row => {
          const matches = [...document.querySelectorAll('[data-section="columns"] tbody tr')];
          const held = matches.find(item => item.querySelector('td')?.textContent?.includes('order_id')) ?? row;
          return held.querySelector('a[href*="/e/code.column/"]')!.getAttribute('href')!;
        });
        await follow('columns', 'code.column', orderColumn.split('/').at(-1)!);
        expect(await page.$('[data-testid="projected-diagram"]')).toBeNull();
        await page.waitForSelector('[data-section="references"] [data-testid="relation-chips"] a');
        const refs = await page.$$eval('[data-section="references"] [data-testid="relation-chips"] a', links => links.map(link => link.textContent));
        expect(refs).toContain('orders.id');
        expect(await page.$eval('[data-testid="header-metadata"]', header => header.textContent)).toContain('NOT NULL');
        await page.click('[data-section="definition"] summary');
        await page.waitForSelector('[data-section="definition"] [data-testid="source-excerpt"]');
        await page.goBack();
        await follow('indexes', 'code.index', uid('items_order'));
        const tabs = await page.$$(schemaViews);
        expect(tabs).toHaveLength(2);
        await tabs[1]!.click();
        await page.waitForFunction(() => document.querySelector('[data-section="definition"] [data-testid="source-excerpt"]')
          ?.textContent?.includes('CREATE INDEX items_order'));
        const source = await page.waitForSelector('[data-section="definition"] [data-testid="source-card"] a');
        await source!.click();
        await page.waitForFunction(() => location.pathname.endsWith('/p/source-evidence')
          && document.querySelector('[data-testid="source-page"] #L3')?.textContent?.includes('CREATE INDEX items_order'));
        await Promise.all(replies);
        expect(renders).toBeGreaterThanOrEqual(2);
        expect(errors).toEqual([]);
        console.log(`Chromium ${lang} ${width}×${height} (${Math.round(performance.now() - started)} ms): catalogue, database, table, column and index; ${renders} ERD responses, ${replies.length} GraphQL responses, ${errors.length} errors, diagrams ${JSON.stringify(diagramMetrics)}`);
        await context.close();
      };
      // Check both palettes on the same rendered page. Restarting the route for each palette doubles the graph and ERD
      // reads even though the app switches palette in place. Contexts isolate language, history and new tabs by viewport.
      await Promise.all(steps.map(walk));
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

test.skipIf(!browserEnabled)('Chromium keeps a wide table local and its header sticky while scrolling on a phone', async () => {
  const repository = { kind: 'code.repository', key: { name: 'madarch' } };
  const database = { kind: 'code.database', key: { name: 'other' }, keyEdges: { 'code.database-repository': repository } };
  const producer = { producer: 'db-schema', producerVersion: '1' };
  const tables = Array.from({ length: 19 }, (_, at) => ({
    kind: 'code.table', key: { name: `table_${String(at).padStart(2, '0')}` },
    keyEdges: { 'code.table-database': database }, ...producer,
  }));
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: tables, edges: [], removals: [] }, 1, { author: 'db-schema@1' });
  });

  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 390, height: 844 });
      const base = `/products/${basename(folder)}`;
      const list = '[data-section="records"]';
      const tablesSection = '[data-section="tables"]';
      await browserGoto(page, `${server.url}${base}/e/catalogue/${uid('catalogue:code.database')}?view=records`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`${list} tbody, [data-testid="role-first-skip"]`);
      if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
      const link = await page.waitForSelector(`${list} a[href$="/e/code.database/${uid('other')}"]`);
      await link!.click();
      await page.waitForFunction(section => document.querySelectorAll(section + ' tbody tr').length === 20, {}, tablesSection);
      const metrics = await page.$eval(`${tablesSection} .table-wrap`, async wrap => {
        const shell = wrap.closest('.shell-scroll')!;
        const header = wrap.querySelector('thead th')!;
        const row = wrap.querySelector('tbody tr')!;
        wrap.scrollIntoView({ block: 'start' });
        const beforeHeader = header.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
        const beforeRow = row.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
        wrap.scrollLeft = 120;
        wrap.scrollTop = 180;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        return {
          shellWidth: shell.clientWidth, shellScrollWidth: shell.scrollWidth, shellScrollLeft: shell.scrollLeft,
          wrapWidth: wrap.clientWidth, wrapScrollWidth: wrap.scrollWidth, localX: wrap.scrollLeft, localY: wrap.scrollTop,
          headerDrift: Math.abs(header.getBoundingClientRect().top - wrap.getBoundingClientRect().top - beforeHeader),
          rowTravel: beforeRow - (row.getBoundingClientRect().top - wrap.getBoundingClientRect().top),
        };
      });
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      console.log(`Chromium 390×844 table geometry: ${JSON.stringify(metrics)}`);
      expect(metrics.shellScrollWidth).toBe(metrics.shellWidth);
      expect(metrics.shellScrollLeft).toBe(0);
      expect(metrics.wrapScrollWidth).toBeGreaterThan(metrics.wrapWidth);
      expect(metrics.localX).toBeGreaterThan(0);
      expect(metrics.localY).toBeGreaterThan(0);
      expect(metrics.headerDrift).toBeLessThanOrEqual(1);
      expect(metrics.rowTravel).toBeCloseTo(metrics.localY, 0);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

test.skipIf(!browserEnabled)('the database route draws the reader\'s first screen and one Archify frame at the product\'s own address', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      const base = `/products/${basename(folder)}`;
      const requests: string[] = [];
      const errors: string[] = [];
      page.on('request', request => { if (request.url().includes('/render/diagram?')) requests.push(new URL(request.url()).pathname); });
      page.on('pageerror', error => errors.push(String(error)));
      // The graph's own record of the entity, its raw relation lists and its neighbourhood picture are no part of the
      // three pages (madarch-47vw.23): the base template keeps them, and each page names them in `excludeSections`. No
      // unnamed press stands behind the reader's first screen either.
      await page.setViewport({ width: 1150, height: 900 });
      await visit(page, `${server.url}${base}/e/code.database/${uid('app')}`);
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect(await collapsedSections(page)).toEqual({ raw: [], open: [] });
      expect(await page.$$('[data-testid="collapsed-section"]')).toHaveLength(0);
      expect(requests).toEqual([`${base}/render/diagram`]);
      // A reader reads one heading per thing: the page states its own grid once and names nothing the graph keeps for itself.
      const headingsOf = async (): Promise<string[]> => await page.$$eval('[data-testid="page"] h2', (nodes) => nodes.map((node) => node.textContent ?? ''));
      expect((await headingsOf()).filter((word) => word === 'Details')).toHaveLength(0);
      expect((await headingsOf()).filter((word) => word === 'Graph record')).toHaveLength(0);
      // The header states where the page's data comes from as one compact chip of readable parts, never as the content
      // digest the graph also records (madarch-47vw.39): the digest is no provenance a reader reads. The one part here is
      // the place db-schema read the statement at, `db/schema.sql` line 1, which is what `madarch-47vw.38` made the
      // origin say instead of the blob's name. The page's way into the journal stands below its content rather than
      // above its title (madarch-47vw.23).
      const provenance = async (): Promise<string[]> => await page.$$eval('[data-testid="header-metadata"] [data-testid="provenance-chip"]', (nodes) => nodes.map((node) => node.textContent?.trim() ?? ''));
      expect(await provenance()).toEqual([expect.stringContaining('db/schema.sql:1')]);
      expect(await page.$eval('[data-testid="page-header"]', (header) => header.textContent ?? '')).not.toContain(DIGEST);
      expect(await page.$$eval('[data-testid="page"] > *', (nodes) => nodes.at(-1)?.getAttribute('data-journal') ?? null)).toBe('navigation');
      const journal = await page.$eval('[data-journal="navigation"] a', (link) => link.getAttribute('href') ?? '');
      expect(journal).toBe(`${base}/e/code.database/${uid('app')}?view=journal`);
      // The same page in Russian states the same one heading and no record of the graph.
      await page.evaluate(() => localStorage.setItem('madarch-wiki-language', 'ru'));
      await browserGoto(page, `${server.url}${base}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect((await headingsOf()).filter((word) => word === 'Сведения')).toHaveLength(0);
      expect((await headingsOf()).filter((word) => word === 'Запись графа')).toHaveLength(0);
      expect(await provenance()).toEqual([expect.stringContaining('db/schema.sql:1')]);
      await page.evaluate(() => localStorage.removeItem('madarch-wiki-language'));
      // Each page a reader opens under the product's own address draws the same first screen and asks Archify once.
      requests.length = 0;
      await browserGoto(page, `${server.url}${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect(await collapsedSections(page)).toEqual({ raw: [], open: [] });
      expect(await page.$$('[data-section="structure"] [role="tab"]')).toHaveLength(2);
      expect(await page.$$eval('[data-testid="page"] > *', (nodes) => nodes.at(-1)?.getAttribute('data-journal') ?? null)).toBe('navigation');
      expect(requests).toEqual([`${base}/render/diagram`]);
      await browserGoto(page, `${server.url}${base}/e/code.index/${uid('items_order')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-section="structure"] [role="tab"]');
      expect(await collapsedSections(page)).toEqual({ raw: [], open: [] });
      expect(await page.$$eval('[data-testid="page"] > *', (nodes) => nodes.at(-1)?.getAttribute('data-journal') ?? null)).toBe('navigation');
      expect(await page.$('[data-testid="projected-diagram"]')).toBeNull();
      expect(errors).toEqual([]);

      await browserGoto(page, `${server.url}${base}/e/code.database/${uid('empty')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('[data-testid="projected-diagram"] [role="status"]')?.textContent?.includes('no table'));
      expect(await page.$('[data-testid="archify-pane"]:not([data-hidden])')).toBeNull();
      const route = new URL(`${base}/render/diagram`, server.url);
      route.search = new URLSearchParams({ entity: uid('items_order'), format: 'archify', section: 'diagram' }).toString();
      expect((await browserFetch(route)).status).toBe(404);
      route.searchParams.set('entity', 'invalid-graph-id');
      expect((await browserFetch(route)).status).toBe(400);

      // A refused render is an error on the page, and retry reopens the valid section once. Every render the page asks
      // for while the reader has not pressed Retry is refused: a re-render replaces the frame and asks for the picture
      // again, so a refusal that spent itself on the frame it replaced lets the page draw a picture this test never meant
      // to allow — and a run that let that replacement through would pass without the press doing anything at all
      // (madarch-47vw.25 — the ask that goes unanswered is never the one that was refused).
      await page.setRequestInterception(true);
      // Every ask the page made for its picture: the URL it asked, whether the run refused it, and the answer it got.
      const asks: { request: HTTPRequest; url: string; refused?: boolean; status?: number; frame?: Frame | null }[] = [];
      page.on('request', (request) => {
        if (!request.url().includes('/render/diagram?')) { void request.continue(); return; }
        const normal = new URL(request.url());
        const ask: (typeof asks)[number] = { request, url: normal.href };
        asks.push(ask);
        // The reader's own press on the page's Retry is the only thing that lets a render through. A re-render in the gap
        // between the refusal and the press opens a frame too, and that frame's ask stays refused: the picture can only
        // come from the press, never from the replacement of the frame the refusal answered.
        void page.evaluate(() => (window as unknown as { madarchRetryPressed?: unknown }).madarchRetryPressed === true)
          .catch(() => false)
          .then((pressed) => {
            ask.refused = !pressed;
            if (pressed) return request.continue();
            const missing = new URL(normal);
            missing.searchParams.set('section', 'missing');
            return request.continue({ url: missing.href });
          });
      });
      // A continued request reports the URL it asked, not the one the run sent it to, so the answer is bound to the ask
      // itself: the status and the frame are the injected 404's own.
      page.on('response', (response) => {
        const ask = asks.find((one) => one.request === response.request());
        if (ask === undefined) return;
        ask.status = response.status();
        ask.frame = response.frame();
      });
      await visit(page, `${server.url}${base}/e/code.database/${uid('app')}`);
      await page.waitForSelector('[data-testid="projected-diagram"] [role="alert"]');
      // The refusal landed in the page: the failed picture draws no frame, every ask the page made was refused with the
      // injected missing section's own 404, and a retry is what brings the picture back.
      expect(await page.$('[data-testid="projected-diagram"] iframe')).toBeNull();
      expect(asks.length).toBeGreaterThan(0);
      expect(asks.filter((one) => one.refused !== true)).toEqual([]);
      expect(asks.map((one) => one.status)).toEqual(asks.map(() => 404));
      // The press is the reader's: a capture listener on the button records that the press reached it, and the interceptor
      // allows a render only after that record stands.
      await page.evaluate(() => {
        const press = document.querySelector('[data-testid="diagram-retry"]');
        if (press === null) throw new Error('the page drew no Retry press to take');
        press.addEventListener('click', () => { (window as unknown as { madarchRetryPressed?: boolean }).madarchRetryPressed = true; }, { capture: true, once: true });
      });
      await page.click('[data-testid="diagram-retry"]');
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      // The press reopened the section exactly once: one ask passed, it is the last one, it asked the same section the
      // refusal answered, and its own 200 is what the picture stands on.
      const passed = asks.filter((one) => one.refused === false);
      expect(passed).toHaveLength(1);
      expect(asks.at(-1)).toBe(passed[0]!);
      expect(passed[0]?.url).toBe(asks[0]?.url);
      expect(passed[0]?.status).toBe(200);
      expect(await page.$$('[data-testid="projected-diagram"] iframe')).toHaveLength(1);
      expect(await page.$('[data-testid="projected-diagram"] [role="alert"]')).toBeNull();
      // The picture stands in the frame the press opened, and that frame's own answer is the ready ERD.
      const drawn = await (await page.$('[data-testid="archify-pane"]:not([data-hidden]) iframe'))?.contentFrame();
      expect(drawn).not.toBeNull();
      expect(passed[0]?.frame).toBe(drawn);
      expect(await drawn?.evaluate(() => {
        const data = document.getElementById('madarch-erd-data')?.textContent ?? '';
        try { return (JSON.parse(data) as { state?: unknown }).state; } catch { return data; }
      })).toBe('ready');
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

describe('the index page lists the columns it covers in the stated order', () => {
  test('a position comes with the column, and the statement that creates the index stands behind the page', async () => {
    const { composition, data } = await page('code.index', uid('items_order'));
    const rows = data[sectionOf(composition, 'columns').id] as { codeIndexColumns: { edges: { node: { position: number; node: { label: string; type: string } } }[]; totalCount: number } };
    expect(rows.codeIndexColumns.totalCount).toBe(2);
    expect(rows.codeIndexColumns.edges.map((edge) => [edge.node.position, edge.node.node.label, edge.node.node.type])).toEqual([[0, 'order_id', 'bigint'], [1, 'qty', 'integer']]);
    expect(composition.sections.some(section => section.component === 'diagram')).toBe(false);
    const facts = data[sectionOf(composition, 'facts').id] as { unique: boolean; codeIndexTable: { edges: { node: { node: { label: string } } }[] } };
    expect(facts.unique).toBe(false);
    expect(facts.codeIndexTable.edges[0]?.node.node.label).toBe('items');
    const definition = data[sectionOf(composition, 'definition').id] as { nameAssertions: { evidence: { locator: { lineStart: number } }[] }[] };
    expect(definition.nameAssertions[0]?.evidence[0]?.locator.lineStart).toBe(LINES.index[0]);
  });
});

/** The sections a page inherits from `entity` and draws in the reader's words instead (madarch-47vw.20). */
const RAW_SECTIONS = ['backlinks', 'details', 'outgoing'];

describe('the database route reads as documentation, not as the graph own record', () => {
  test('the raw record and the relation lists are gone from every page, and the named evidence stands', async () => {
    for (const [kind, name] of [['code.database', 'app'], ['code.table', 'items'], ['code.index', 'items_order']] as const) {
      const { composition, data } = await page(kind, uid(name));
      const ids = composition.sections.map((section) => section.id);
      // The graph's own dump, its raw relation lists and its neighbourhood picture are no reader's documentation: the
      // page says what the entity is, and a press it keeps is one it names (madarch-47vw.23).
      for (const id of RAW_SECTIONS) expect(ids).not.toContain(id);
      for (const section of composition.sections) {
        if (section.collapsed !== true) continue;
        expect(titleIn(section.title, 'en') ?? '').not.toBe('');
      }
      // The statement the extractor read stays reachable from the table and the index pages.
      if (kind !== 'code.database') {
        const definition = composition.sections.find((section) => section.id === 'definition')!;
        expect(definition.component).toBe('source');
        expect(definition.params['openExcerpt']).toBe(true);
        const structure = sectionOf(composition, 'structure');
        expect(structure.component).toBe('tabs');
        expect(structure.params['groups']).toEqual([
          { title: { en: 'Table', ru: 'Таблица' }, sections: kind === 'code.table' ? ['columns', 'indexes', 'triggers', 'diagram'] : ['columns'] },
          { title: { en: 'Source', ru: 'Исходник' }, sections: ['definition'] },
        ]);
        const held = data[definition.id] as { nameAssertions: { evidence: { locator: { path: string } }[] }[] };
        expect(held.nameAssertions[0]?.evidence[0]?.locator.path).toContain('schema.sql');
      }
    }
  });

  test('the page says one word once and puts its way into the journal below its sections', async () => {
    const summary = { en: 'Details', ru: 'Сведения' } as const;
    for (const [kind, name] of [['code.database', 'app'], ['code.table', 'items'], ['code.index', 'items_order']] as const) {
      const { composition } = await page(kind, uid(name));
      const words = (language: 'en' | 'ru'): string[] => composition.sections
        .filter((section) => section.component !== 'header')
        .map((section) => titleIn(section.title, language) ?? '')
        .filter((word) => word !== '');
      for (const language of ['en', 'ru'] as const) {
        const seen = words(language);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.filter((word) => word === summary[language])).toHaveLength(kind === 'code.index' ? 1 : 0);
        expect(seen).not.toContain(language === 'en' ? 'Graph record' : 'Запись графа');
      }
      // The way into the journal is one press away, under the page's own content, and its address is unchanged.
      expect(composition.journalLink).toBe('bottom');
      expect(composition.journal).toBeDefined();
    }
  });
});

test.skipIf(!browserEnabled)('Chromium settles embedded ERDs across direct opens, reloads and language changes', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productFolder: folder, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1905, height: 995 });
      const errors: string[] = [];
      const renders: string[] = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('requestfailed', request => {
        const failure = request.failure()?.errorText;
        if (failure !== 'net::ERR_ABORTED') errors.push(`${request.url()} ${failure}`);
      });
      page.on('response', response => {
        if (!response.ok() && response.status() !== 304) errors.push(`HTTP ${response.status()} ${response.url()}`);
        if (new URL(response.url()).pathname === '/render/diagram') renders.push(response.url());
      });
      const frameSelector = '[data-testid="projected-diagram"] [data-testid="archify-pane"]:not([data-hidden]) iframe';
      const loaded = async (lang: 'en' | 'ru', table: boolean) => {
        const links = table ? lang === 'ru' ? 'Внешние ключи' : 'Foreign keys' : null;
        await page.waitForFunction((selector, expected, language) => {
          const frame = document.querySelector<HTMLIFrameElement>(selector);
          const data = frame?.contentDocument;
          return document.documentElement.lang === language && !!data?.querySelector('svg[data-erd-ui]')
            && !!data.getElementById('madarch-erd-data') && !!frame?.style.height
            && (expected === null || document.querySelector('[data-testid="diagram-constraints"]')?.textContent?.includes(expected));
        }, { timeout: 12_000 }, frameSelector, links, lang).catch(async (cause: unknown) => {
          const state = await page.evaluate(() => {
            const section = document.querySelector('[data-testid="projected-diagram"]');
            return {
              language: document.documentElement.lang,
              document: section?.querySelector('iframe')?.contentDocument?.URL,
              status: section?.querySelector('[role="status"], [role="alert"]')?.textContent,
            };
          });
          throw new Error(`${page.url()}: waiting for the ${lang} ERD timed out with ${JSON.stringify({ ...state, renders, errors })}`, { cause });
        });
        expect(new URL(renders.at(-1)!).searchParams.get('lang')).toBe(lang);
        expect(await page.$('[data-testid="projected-diagram"] [role="status"]')).toBeNull();
      };
      const measure = async (name: string) => {
        const sizes = await page.$eval(frameSelector, async (node) => {
          const frame = node as HTMLIFrameElement;
          const child = frame.contentDocument!;
          const inner = child.querySelector('.diagram-container')!;
          const root = child.documentElement;
          const previousArea = root.getAttribute('data-reader-area');
          const previousFloor = root.style.getPropertyValue('--archify-diagram-min-height');
          const first = { outer: frame.clientHeight, inner: inner.getBoundingClientRect().height };
          // Exercise the upstream reader floor even when the neutral fixture fits without it.
          root.setAttribute('data-reader-area', 'true');
          root.style.setProperty('--archify-diagram-min-height', `${frame.clientHeight + 160}px`);
          const withReaderFloor = inner.getBoundingClientRect().height;
          if (previousArea === null) root.removeAttribute('data-reader-area');
          else root.setAttribute('data-reader-area', previousArea);
          root.style.setProperty('--archify-diagram-min-height', previousFloor);
          await new Promise(resolve => setTimeout(resolve, 3000));
          return { first, withReaderFloor, last: { outer: frame.clientHeight, inner: inner.getBoundingClientRect().height } };
        });
        expect(sizes.last.outer, name).toBeLessThanOrEqual(900);
        expect(sizes.first.inner, name).toBe(510);
        expect(sizes.withReaderFloor, name).toBe(sizes.first.inner);
        expect(Math.abs(sizes.last.outer - sizes.first.outer), name).toBeLessThanOrEqual(2);
        expect(sizes.last.inner, name).toBe(sizes.first.inner);
      };
      const choose = async (label: string, option: string) => {
        await page.click(`button[aria-label="${label}"]`);
        await page.waitForFunction(choice => {
          const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
            .find(menuItem => menuItem.textContent?.trim() === choice);
          item?.focus();
          return item !== undefined;
        }, {}, option);
        await page.keyboard.press('Enter');
      };
      const reloadInterruptedAtResponse = async (table: boolean) => {
        const client = await page.createCDPSession();
        const settled = Promise.withResolvers<void>();
        let settingsNetworkId: string | undefined;
        let cancelledSettingsId: string | undefined;
        let stoppingAgain = false;
        const deadline = setTimeout(() => settled.reject(new Error(`${page.url()}: no diagram response and recovery probe reached the browser`)), 15_000);
        try {
          await client.send('Network.enable');
          client.on('Network.loadingFailed', event => {
            if (event.canceled === true && event.requestId === settingsNetworkId) cancelledSettingsId = event.requestId;
          });
          await client.send('Fetch.enable', { patterns: [
            { urlPattern: '*/render/diagram?*', requestStage: 'Response' },
            { urlPattern: '*/api/product', requestStage: 'Request' },
            { urlPattern: '*/api/settings', requestStage: 'Request' },
          ] });
          let interrupted = false;
          let released = false;
          const diagramStatuses: (number | undefined)[] = [];
          const pendingFrame = '[data-testid="projected-diagram"] iframe';
          client.on('Fetch.requestPaused', ({ requestId, request, responseStatusCode, networkId }) => {
            void (async () => {
              const path = new URL(request.url).pathname;
              if (!stoppingAgain && path.endsWith('/api/settings') && request.method === 'GET') {
                settingsNetworkId = networkId;
                return;
              }
              if (path === '/render/diagram') {
                diagramStatuses.push(responseStatusCode);
                if (!interrupted) {
                  interrupted = true;
                  await page.evaluate(() => window.stop());
                  return; // This response belonged to the cancelled navigation.
                }
              } else if (path.endsWith('/api/product') && interrupted && !released) {
                expect(await page.$eval(pendingFrame, (node) => (node as HTMLIFrameElement).contentDocument?.URL)).toBe('about:blank');
                expect(diagramStatuses).toEqual([200]);
                released = true;
                await client.send('Fetch.continueRequest', { requestId });
                settled.resolve();
                return;
              }
              await client.send('Fetch.continueRequest', { requestId });
            })().catch(settled.reject);
          });
          await Promise.all([page.reload({ waitUntil: 'domcontentloaded' }), settled.promise]);
          await loaded('en', table);
          expect(diagramStatuses).toEqual([200, 200]);
          const frame = (await page.$(frameSelector))!;
          const diagram = (await frame.contentFrame())!;
          await frame.scrollIntoView();
          const percent = () => diagram.$eval('[data-view-percent]', node => node.textContent);
          const fitted = await percent();
          await diagram.click('button[data-view="in"]');
          const zoomed = await percent();
          expect(zoomed).not.toBe(fitted);
          // The second stop must cancel the reload's pending settings read. Let the app's next attempt reach the server.
          if (settingsNetworkId === undefined) throw new Error(`${page.url()}: no paused settings request before the second stop`);
          expect(cancelledSettingsId).not.toBe(settingsNetworkId);
          stoppingAgain = true;
          const [settings] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith('/api/settings'), { timeout: 12_000 }),
            page.evaluate(() => window.stop()),
          ]);
          expect(cancelledSettingsId).toBe(settingsNetworkId);
          expect(settings.status()).toBe(200);
          expect(await frame.evaluate(node => node.isConnected)).toBe(true);
          expect(await percent()).toBe(zoomed);
          expect(diagramStatuses).toEqual([200, 200]);
          await diagram.click('button[data-view="reset"]');
          expect(await percent()).toBe(fitted);
          if (table) {
            const endpoints = await page.$$eval('[data-testid="diagram-constraints"] a', links => links.map(link => link.textContent));
            expect(endpoints).toEqual(expect.arrayContaining(['items.order_id', 'orders.id']));
            const path = `/e/code.table/${uid('orders')}`;
            await diagram.click(`svg a[data-madarch-link][href="${path}"]`);
            await page.waitForFunction(next => location.pathname === next, {}, path);
          }
        } finally {
          clearTimeout(deadline);
          await client.detach();
        }
      };
      const reachEndOfTallFrame = async () => {
        const frame = (await page.$(frameSelector))!;
        const diagram = (await frame.contentFrame())!;
        await diagram.evaluate(() => {
          const container = document.querySelector('.container')!;
          const start = document.createElement('button');
          const end = document.createElement('button');
          end.id = 'browser-test-frame-end';
          end.style.cssText = 'display:block; margin-top:950px';
          start.textContent = 'Start';
          end.textContent = 'End';
          container.append(start, end);
          start.focus({ preventScroll: true });
        });
        await page.waitForFunction(selector => document.querySelector(selector)?.getBoundingClientRect().height === 900, {}, frameSelector);
        await page.keyboard.press('Tab');
        await diagram.waitForFunction(() => {
          const end = document.getElementById('browser-test-frame-end');
          return document.activeElement === end && scrollY > 0 && end!.getBoundingClientRect().bottom <= innerHeight;
        });
      };

      for (const [kind, name] of [['code.database', 'app'], ['code.table', 'items'], ['code.table', 'orders']] as const) {
        const url = `${server.url}/e/${kind}/${uid(name)}`;
        const settings = page.waitForResponse(response => response.url().endsWith('/api/settings'), { timeout: 12_000 });
        await browserGoto(page, url, { waitUntil: 'domcontentloaded' });
        if (!(await (await settings).json() as { asked: boolean }).asked) {
          const skip = await page.waitForSelector('[data-testid="role-first-skip"]');
          await skip!.click();
          await page.waitForSelector('[data-testid="role-first"]', { hidden: true });
        }
        const table = kind === 'code.table';
        if (name === 'orders') {
          await loaded('en', true);
          const frame = (await page.$(frameSelector))!;
          const diagram = (await frame.contentFrame())!;
          const layout = await diagram.evaluate(() => {
            const labels = Array.from(document.querySelectorAll<SVGGElement>('svg g[data-edge-label]'))
              .flatMap(group => {
                const mask = group.querySelector<SVGRectElement>('rect.c-mask');
                if (mask === null) return [];
                const { x, y, width, height } = mask.getBBox();
                return [{ label: group.getAttribute('data-edge-label'), x, y, width, height }];
              });
            const overlaps = labels.flatMap((a, index) => labels.slice(index + 1)
              .filter(b => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
              .map(b => [a.label, b.label]));
            return {
              labels: labels.map(({ label }) => label).sort(),
              overlaps,
              routes: new Set(Array.from(
                document.querySelectorAll('svg path[data-er-ends][data-edge-id]'), path => path.getAttribute('data-edge-id'),
              )).size,
              links: Array.from(document.querySelectorAll('svg a[data-madarch-link]'), link => link.getAttribute('href')),
            };
          });
          expect(layout.labels).toEqual(['items_order_id_fkey', 'outside', 'pair · minimum unknown', 'second', 'third']);
          expect(layout.overlaps).toEqual([]);
          expect(layout.routes).toBe(5);
          expect(layout.links).toContain(`/e/code.table/${uid('items')}`);
          await measure(name);
          await reachEndOfTallFrame();
          continue;
        }
        await loaded('en', table);
        if (table) await measure(name);
        await reloadInterruptedAtResponse(table);
        if (table) {
          await page.goBack({ waitUntil: 'domcontentloaded' });
          await loaded('en', true);
        }
        await choose('Language', 'Russian');
        await loaded('ru', table);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await loaded('ru', table);
        await browserGoto(page, url, { waitUntil: 'domcontentloaded' });
        await loaded('ru', table);
        await choose('Язык', 'English');
        await loaded('en', table);
      }
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

test.skipIf(!browserEnabled)('Chromium holds the ERD steady and switches it to Mermaid at 1320×750 and 1440×900', async () => {
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productFolder: folder, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      const frameSelector = '[data-testid="projected-diagram"] [data-testid="archify-pane"]:not([data-hidden]) iframe';
      const openDatabase = async (width: number, height: number) => {
        await page.setViewport({ width, height });
        const settings = page.waitForResponse(response => response.url().endsWith('/api/settings'), { timeout: 12_000 });
        await browserGoto(page, `${server.url}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
        if (!(await (await settings).json() as { asked: boolean }).asked) {
          const skip = await page.waitForSelector('[data-testid="role-first-skip"]');
          await skip!.click();
          await page.waitForSelector('[data-testid="role-first"]', { hidden: true });
        }
        // The archify page measured its own height and the parent applied it.
        await page.waitForFunction((selector) => {
          const frame = document.querySelector<HTMLIFrameElement>(selector);
          return frame !== null && frame.contentDocument?.querySelector('svg[data-erd-ui]') != null
            && Number.parseFloat(getComputedStyle(frame).height) > 200;
        }, { timeout: 12_000 }, frameSelector);
      };
      // A frame that stopped moving: the page's own container reports the same height twice a second apart.
      const settled = async () => {
        await page.waitForFunction((selector) => {
          const frame = document.querySelector<HTMLIFrameElement>(selector);
          const container = frame?.contentDocument?.querySelector('.container');
          if (container === undefined || container === null) return false;
          const held = (window as unknown as { __madarchBottom?: number }).__madarchBottom;
          const bottom = container.getBoundingClientRect().bottom;
          (window as unknown as { __madarchBottom?: number }).__madarchBottom = bottom;
          return held !== undefined && Math.abs(held - bottom) < 0.5;
        }, { timeout: 12_000, polling: 1000 }, frameSelector);
      };
      const drift = async (width: number, height: number) => {
        await openDatabase(width, height);
        await settled();
        // Watch the frame's own container and the parent's message channel for four seconds: the viewer chrome probes its
        // stage rail on resize, and a change to the container's style is exactly what wrote the height loop (ALX-2962).
        const counted = await page.evaluate(async (selector) => {
          const frame = document.querySelector<HTMLIFrameElement>(selector);
          const child = frame?.contentDocument;
          const container = child?.querySelector('.diagram-container');
          if (frame === null || child === null || child === undefined || container === null || container === undefined) {
            throw new Error('the ERD frame is not mounted');
          }
          let styleMutations = 0;
          const observer = new child.defaultView!.MutationObserver((records) => {
            for (const record of records) if (record.attributeName === 'style') styleMutations += 1;
          });
          observer.observe(container, { attributes: true, attributeFilter: ['style'] });
          let heights = 0;
          const listen = (event: MessageEvent): void => {
            const data = event.data as { madarch?: unknown } | null;
            if (data?.madarch === 'height') heights += 1;
          };
          window.addEventListener('message', listen);
          const before = frame.style.height;
          await new Promise(resolve => setTimeout(resolve, 4000));
          observer.disconnect();
          window.removeEventListener('message', listen);
          return { styleMutations, heights, before, after: frame.style.height, bottom: container.getBoundingClientRect().bottom };
        }, frameSelector);
        console.log(`Archify ${width}×${height}: ${counted.styleMutations} style mutations, ${counted.heights} height messages in 4 s`);
        expect(counted.styleMutations, `${width}×${height}: the container's style never moves once settled`).toBe(0);
        expect(counted.heights, `${width}×${height}: the frame reports no further height once settled`).toBe(0);
        expect(counted.after, `${width}×${height}: the applied height is the one it reported`).toBe(counted.before);
      };
      await drift(1320, 750);
      await drift(1440, 900);
      // The same section draws Mermaid's own ERD: its table boxes open their pages, and «На весь экран» keeps it.
      await page.setViewport({ width: 1440, height: 900 });
      await openDatabase(1440, 900);
      await page.click('[data-testid="diagram-renderer-mermaid"]');
      await page.waitForSelector('[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg', { timeout: 15_000 }).catch(async (cause: unknown) => {
        const state = await page.evaluate(() => {
          const section = document.querySelector('[data-testid="projected-diagram"]');
          const frame = section?.querySelector('iframe') as HTMLIFrameElement | null;
          return {
            selected: [...document.querySelectorAll('[data-testid^="diagram-renderer-"]')].map(button => [button.getAttribute('data-testid'), button.getAttribute('data-state')]),
            text: section?.textContent,
            iframe: frame?.getAttribute('src'),
            mermaid: section?.querySelector('[data-testid="mermaid-pane"]')?.innerHTML?.slice(0, 500),
          };
        });
        throw new Error(`${page.url()}: the ERD Mermaid picture did not draw with ${JSON.stringify({ ...state, errors })}`, { cause });
      });
      const mermaidSvg = '[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg';
      for (const scheme of ['light', 'dark']) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await page.waitForFunction((selector, dark) => {
          const shape = document.querySelector(`${selector} .row-rect-odd path`);
          if (shape === null) return false;
          const color = getComputedStyle(shape).fill.match(/\d+/gu);
          return color?.length === 3 && (Number(color[0]) < 128) === dark;
        }, { timeout: 12_000 }, mermaidSvg, scheme === 'dark');
        const rows = await page.$eval(mermaidSvg, svg => {
          const tint = (css: string): number => {
            const channels = css.match(/\d+/gu)?.slice(0, 3).map(value => {
              const srgb = Number(value) / 255;
              return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
            });
            if (channels?.length !== 3) throw new Error(`expected an RGB colour, got ${css}`);
            return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
          };
          const foreground = tint(getComputedStyle(svg.querySelector('.attribute-name')!).fill);
          const shades = ['odd', 'even'].map(parity => getComputedStyle(svg.querySelector(`.row-rect-${parity} path`)!).fill);
          const contrast = shades.map(shade => {
            const background = tint(shade);
            return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
          });
          return { shades, contrast, scale: Number(getComputedStyle(svg.parentElement!).zoom) };
        });
        console.log(`Mermaid ${scheme}: ${rows.shades.join(' and ')}, contrast ${rows.contrast.map(value => value.toFixed(2)).join(' / ')}, scale ${rows.scale}`);
        expect(new Set(rows.shades).size).toBe(2);
        expect(Math.min(...rows.contrast)).toBeGreaterThanOrEqual(4.5);
        expect(rows.scale).toBeGreaterThanOrEqual(0.75);
      }
      const entityLinks = await page.$$eval('[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg a[data-madarch-link]',
        links => links.map(link => [link.getAttribute('href'), link.textContent]));
      expect(entityLinks.map(([href]) => href)).toEqual(expect.arrayContaining([
        `/e/code.table/${uid('items')}`, `/e/code.table/${uid('orders')}`,
      ]));
      expect(entityLinks.map(([, label]) => label)).toEqual(expect.arrayContaining(['items', 'orders']));
      const press = await page.$('[data-testid="projected-diagram"] [data-testid="diagram-fullscreen"]');
      await press!.click();
      await page.waitForSelector('[data-testid="diagram-fullscreen-body"] [data-testid="mermaid-pane"] svg', { timeout: 12_000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('[data-testid="diagram-fullscreen-body"]') === null);
      await page.waitForSelector('[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg a[data-madarch-link]', { timeout: 15_000 });
      // A press on a table's box walks to the table's page; the table page then draws the ERD Mermaid too.
      const target = `/e/code.table/${uid('items')}`;
      await page.click(`[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg a[data-madarch-link][href="${target}"]`);
      await page.waitForFunction(next => location.pathname === next, { timeout: 12_000 }, target);
      await page.waitForSelector('[data-testid="projected-diagram"] [data-testid="mermaid-pane"] svg', { timeout: 15_000 });
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

test.skipIf(browserEnabled)('the database ERD answers Mermaid text with the same projection, keys and table pages', async () => {
  const socket = process.env[TEST_SERVER_VARIABLE];
  if (socket === undefined) throw new Error(`${import.meta.path}:1: the test PostgreSQL server has no socket`);
  const database = await owner.run(async tx => (await tx.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!.name);
  const product = {
    readDescriptor: async () => ({ folder, connection: { ...clusterEndpoint(socket), database, user: CLUSTER_USER } }),
  } as unknown as KnowledgeProduct;
  const answer = await renderDiagram(product, { entity: uid('app'), format: 'mermaid', section: 'diagram', base: '/products/app' });
  if (!('body' in answer)) throw new Error(`${import.meta.path}:1: expected Mermaid data, got ${JSON.stringify(answer)}`);
  const body = answer.body as { state: string; source: string; constraints: { id: string }[]; links: Record<string, string> };
  expect(body.state).toBe('ready');
  expect(body.source.startsWith('erDiagram\n')).toBe(true);
  // Every table of the fixture is an entity box with its columns, and its keys are Mermaid's own words.
  expect(body.source).toContain('[ "items" ]');
  expect(body.source).toContain('[ "orders" ]');
  expect(body.source).toContain('[ "unused" ]');
  expect(body.source).toContain('bigint id PK');
  expect(body.source).toContain('bigint order_id FK');
  // The foreign keys are the same relation list the archify page draws, by the labels the graph holds.
  expect(body.source).toContain(' : "items_order_id_fkey"');
  expect(body.source).toContain(' : "pair · minimum unknown"');
  expect(body.source).toContain(' : "second"');
  expect(body.source).toContain(' : "third"');
  // The database page lists no separate reference list; a table page's section does (its own test covers it).
  expect(body.constraints).toEqual([]);
  // A table box opens its page under the product's own base.
  const links = Object.values(body.links);
  expect(links).toContain(`/products/app/e/code.table/${uid('items')}`);
  expect(links).toContain(`/products/app/e/code.table/${uid('orders')}`);
});
