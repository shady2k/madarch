/**
 * The database route's pages bound to a real graph (madarch-47vw.19, the architect's contract ALX-2610): a database's
 * page draws its tables with their columns inside them and lists every table with what it holds, a table's page lists its
 * columns with the foreign key each one carries and the statement the extractor read, and an index's page lists the
 * columns it covers in the order the SQL states them. The pages are the starter's own templates, composed and executed
 * against a graph holding what `db-schema` publishes, so the binding is proven by the answer the browser receives and
 * not by the shape the YAML was written in.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { buildSchema, parse, validate } from 'graphql';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { CLUSTER_USER, clusterEndpoint } from '../src/adapters/postgres-cluster.js';
import type { KnowledgeProduct } from '../src/knowledge/product.js';
import { DIAGRAM_MAX_BYTES, renderDiagram } from '../src/render/diagram-render.js';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import type { HTTPRequest } from 'puppeteer';
import { readKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readPublishedTemplates } from '../src/graph/product-templates.js';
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
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';

const browserEnabled = process.env['MADARCH_WIKI_E2E'] === '1';

/** The SQL the extractor read, and the lines each statement stands on. */
const SQL = [
  'CREATE TABLE orders (id bigint primary key, note text);',
  'CREATE TABLE items (id bigint primary key, order_id bigint REFERENCES orders (id), qty integer, CHECK (qty > 0));',
  'CREATE INDEX items_order ON items (order_id, qty);',
  '',
].join('\n');
const LINES = { orders: [1, 1], items: [2, 2], index: [3, 3] } as const;
const DIGEST = createHash('sha256').update(SQL).digest('hex');
const GIT_BLOB = createHash('sha1').update(`blob ${String(Buffer.byteLength(SQL))}\0`).update(SQL).digest('hex');
const ALTER = 'ALTER TABLE items ADD CONSTRAINT pair FOREIGN KEY (order_id, qty) REFERENCES orders (id, note);\n';
const ALTER_DIGEST = createHash('sha256').update(ALTER).digest('hex');
const alterLocator = { path: 'db/migration.sql', lineStart: 1, lineEnd: 1, digest: ALTER_DIGEST };

const PAGES = ['entity', 'code-database', 'code-table', 'code-index'] as const;
const SOURCE = join(import.meta.dir, '../catalog/templates/pages');
const LEGACY = join(import.meta.dir, 'fixtures/legacy-database-templates');

function legacyTemplate(name: 'code-database' | 'code-table'): string {
  const authored = readFileSync(join(LEGACY, `${name}.yaml`), 'utf8');
  // A product kept its own table-list title, FK display settings and graph context selector.
  return name === 'code-table' ? authored.replace('en: Foreign keys', 'en: References') : authored
    .replace('\n    en: Tables\n', '\n    en: Product tables\n')
    .replace('sections:', 'variables:\n  scope: { type: Int }\nsections:')
    .replace('after: $diagram_after, lang: $lang', 'after: $diagram_after, lang: $lang, context: $scope');
}

let root = '';
let folder = '';
let owner: DatabaseOwner;
let manifest: KindsManifest;
const ids: Record<string, string> = {};
let bootstrap: Bootstrap;
let contract: ReturnType<typeof graphContractOf>;

/** One page's operation, validated against the schema the starter manifest publishes, and the answer it drew. */
async function page(kind: string, id: string): Promise<{ composition: PageComposition; data: Record<string, unknown> }> {
  const composition = composePage(bootstrap, { kind, id });
  expect(composition.findings).toEqual([]);
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
  expect(queryDepth(parse(composition.operation))).toBeLessThanOrEqual(MAX_DEPTH);
  expect(queryCost(parse(composition.operation), schema, composition.variables)).toBeLessThanOrEqual(MAX_NODES);
  const variables = composition.variables;
  const answer = await executeGraphql(owner, { manifest, folder }, { query: composition.operation, variables });
  const body = answer.body as MessageBody;
  expect(body.errors).toBeUndefined();
  return { composition, data: splitResponse(composition, body.data as Record<string, unknown>) };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-database-pages-'));
  folder = join(root, 'app');
  if (browserEnabled) {
    const draft = createDraft({ home: root, name: 'app', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    folder = draft.folder;
  }
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  mkdirSync(join(folder, 'templates'), { recursive: true });
  for (const file of STARTER_FILES) {
    const path = join(folder, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content);
  }
  for (const name of PAGES) {
    const template = readFileSync(join(SOURCE, `${name}.yaml`), 'utf8');
    writeFileSync(join(folder, 'templates', `${name}.yaml`), template.replace(/pageSize: (150|65)\b/u, 'pageSize: 2'));
  }
  mkdirSync(join(folder, 'db'), { recursive: true });
  writeFileSync(join(folder, 'db/schema.sql'), SQL);
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  const read = readKinds(folder);
  if (!read.present) throw new Error(`${join(folder, 'madarch/catalog.yaml')}:1: the starter manifest is missing`);
  if (read.manifest.findings.length > 0) throw new Error(read.manifest.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  manifest = read.manifest;
  const validation = validateProductManifests(folder);
  if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  contract = withManifestContract(graphContractOf(manifest));
  const store = browserEnabled ? storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(root))) : undefined;
  owner = await createTestDatabaseOwner({ graphContract: contract, ...(store === undefined ? {} : { store }) });
  if (validation.value !== undefined) await publishValidatedManifests(owner, validation.value);

  const producer = { producer: 'db-schema', producerVersion: '1' };
  const repository = { kind: 'code.repository', key: { name: 'app' } };
  const file = { kind: 'code.file', key: { path: 'db/schema.sql' }, keyEdges: { 'code.file-repository': repository }, values: { blob: GIT_BLOB } };
  const blob = { kind: 'code.blob', key: { digest: DIGEST }, values: { content: SQL } };
  const alterFile = { ...file, key: { path: 'db/migration.sql' }, values: {} };
  const alterBlob = { kind: 'code.blob', key: { digest: ALTER_DIGEST }, values: { content: ALTER } };
  const alterEvidence = [{ target: alterBlob, locator: alterLocator }];
  const database = { kind: 'code.database', key: { name: 'app' }, keyEdges: { 'code.database-repository': repository }, values: { migrations: 'not-described' } };
  const otherDatabase = { ...database, key: { name: 'other' } };
  const emptyDatabase = { ...database, key: { name: 'empty' } };
  const table = (name: string, parent = database) => ({ kind: 'code.table', key: { name }, keyEdges: { 'code.table-database': parent }, values: { schema: 'public' } });
  const column = (tableName: string, name: string, values: Record<string, unknown>) =>
    ({ kind: 'code.column', key: { name }, keyEdges: { 'code.column-table': table(tableName) }, values });
  const otherColumn = { ...column('items', 'id', { type: 'bigint' }), keyEdges: { 'code.column-table': table('items', otherDatabase) } };
  const index = { kind: 'code.index', key: { name: 'items_order' }, keyEdges: { 'code.index-table': table('items') }, values: { unique: false, where: null } };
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
     WHERE en.name IN ('code.database', 'code.table', 'code.index') ORDER BY n.id`,
  ));
  const uidOf = (name: string) => {
    const found = published.rows.find((row) => row.name === name);
    if (found === undefined) throw new Error(`the graph holds no \`${name}\` entity`);
    return found.uid;
  };
  bootstrap = {
    structureRevision: 'fixture', home: null, catalogueTemplate: 'entity',
    templates: PAGES.map((name) => ({ name, body: readFileSync(join(SOURCE, `${name}.yaml`), 'utf8') })),
    recordTemplates: [{ kind: 'code.database', template: 'code-database' }, { kind: 'code.table', template: 'code-table' }, { kind: 'code.index', template: 'code-index' }],
    ownTemplates: [], roles: [], roleLeads: [],
  };
  ids['app'] = uidOf('app');
  ids['items'] = uidOf('items');
  ids['empty'] = uidOf('empty');
  ids['items_order'] = uidOf('items_order');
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


/** Reopen the existing graph with the previous binary's templates, then restore the fresh fixture. */
async function withLegacyTemplates(work: () => Promise<void>): Promise<void> {
  const current = bootstrap;
  const originals = new Map<string, string>();
  const publish = async (message: string) => {
    execFileSync('git', ['add', '--', 'templates/code-database.yaml', 'templates/code-table.yaml'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    execFileSync('git', ['commit', '-qm', message], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    const validation = validateProductManifests(folder);
    if (!validation.ok || validation.value === undefined) throw new Error(`${folder}/madarch/catalog.yaml:1: legacy fixture did not validate`);
    await publishValidatedManifests(owner, validation.value);
  };
  try {
    for (const name of ['code-database', 'code-table'] as const) {
      const file = join(folder, 'templates', `${name}.yaml`);
      originals.set(file, readFileSync(file, 'utf8'));
      writeFileSync(file, legacyTemplate(name));
    }
    await publish('Install the earlier stock templates');
    bootstrap = { ...current, templates: (await owner.run(tx => readPublishedTemplates(tx, manifest))).templates.templates };
    await work();
  } finally {
    bootstrap = current;
    for (const [file, before] of originals) writeFileSync(file, before);
    await publish('Restore the current fixture templates');
  }
}

test('published legacy database and table YAML upgrade without overwriting product edits', async () => {
  await withLegacyTemplates(async () => {
    for (const [name, kind, entity] of [['code-database', 'code.database', 'app'], ['code-table', 'code.table', 'items']] as const) {
      const file = join(folder, 'templates', `${name}.yaml`);
      const original = legacyTemplate(name);
      const { composition } = await page(kind, uid(entity));
      expect(composition.template).toBe(name);
      expect(composition.sections.filter(section => section.id === 'diagram')).toHaveLength(1);
      const diagram = sectionOf(composition, 'diagram');
      expect(diagram.params['variant']).toBe('erd');
      expect(await readErdProjection(owner, { folder }, { entity: uid(entity), section: 'diagram' })).toBeDefined();
      expect(readFileSync(file, 'utf8')).toBe(original);
    }
    const database = await page('code.database', uid('app'));
    expect(titleIn(sectionOf(database.composition, 'tables').title, 'en')).toBe('Product tables');
    const table = await page('code.table', uid('items'));
    expect(sectionOf(table.composition, 'diagram').params['linkListTitle']).toMatchObject({ en: 'References' });
    expect(table.data['definition']).toBeDefined();
  });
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
  for (const code of ['TOO_LARGE', 'TIMEOUT'] as const) {
    const worker = join(root, `renderer-${code}.ts`);
    const real = new URL('../src/graph/read-worker.ts', import.meta.url);
    writeFileSync(worker, `import ${JSON.stringify(real.href)};
process.env.PATH = ${JSON.stringify(shim + delimiter + process.env.PATH)};
process.env.MADARCH_TEST_ERD_LIMIT = ${JSON.stringify(code)};`);
    const answer = await renderDiagram(product, { entity: uid('items'), format: 'archify', section: 'diagram' },
      { deadlineMs: code === 'TIMEOUT' ? 3500 : 8000, workerUrl: new URL(`file://${worker}`) });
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
    const rows = data[sectionOf(composition, 'tables').id] as { edges: { node: { label: string; columns: { totalCount: number }; indexes: { totalCount: number } } }[]; totalCount: number };
    expect(rows.totalCount).toBe(3);
    expect(rows.edges.map((edge) => [edge.node.label, edge.node.columns.totalCount, edge.node.indexes.totalCount])).toEqual([
      ['items', 3, 1],
      ['orders', 2, 0],
      ['unused', 0, 0],
    ]);
    expect(data['indexCount']).toMatchObject({ fieldCount: 1 });
    const facts = data[sectionOf(composition, 'facts').id] as { migrations: string };
    expect(facts.migrations).toBe('not-described');
  });
});

describe('the table page lists its columns with the foreign key each one carries', () => {
  test('a column names the column it references, and the page carries the statement that declares the table', async () => {
    const { composition, data } = await page('code.table', uid('items'));
    const rows = data[sectionOf(composition, 'columns').id] as { edges: { node: { label: string; codeForeignKey: { totalCount: number } } }[]; totalCount: number };
    expect(rows.totalCount).toBe(3);
    const byName = new Map(rows.edges.map((edge) => [edge.node.label, edge.node.codeForeignKey]));
    expect(byName.get('order_id')?.totalCount).toBe(4);
    expect(byName.get('qty')?.totalCount).toBe(1);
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
      source(repository: "app", path: $path, evidenceTarget: $id, from: 2, to: 2) { text moved }
    }`;
    const source = await executeGraphql(owner, { manifest, folder, readText: async () => { throw new Error('the current file cannot prove the statement'); } }, { query, variables });
    expect(source.body).toMatchObject({ data: { source: { text: `${SQL.split('\n')[1]}\n`, moved: null } } });
    const unavailable = await executeGraphql(owner, { manifest, folder }, { query, variables: { ...variables, path: 'another.sql' } });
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
      await page.goto(`${server.url}/e/code.database/${uid('app')}?scope=1&unused=ignored`, { waitUntil: 'domcontentloaded' });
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
      await page.waitForFunction((id) => location.pathname.endsWith(id) && document.querySelector('[data-section="definition"] summary') !== null, {}, uid('items_order'));
      expect(await page.$(diagram)).toBeNull();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}), 120_000);

/** The sections a page draws behind a press, and the ones a reader opened: the graph's own dump (madarch-47vw.20). */
async function collapsedSections(page: {
  $$eval: (selector: string, read: (nodes: Element[]) => { raw: [string, boolean][]; open: string[] }) => Promise<{ raw: [string, boolean][]; open: string[] }>;
}): Promise<{ raw: [string, boolean][]; open: string[] }> {
  return await page.$$eval('[data-testid="collapsed-section"]', (nodes) => {
    const raw = nodes.map((node): [string, boolean] => [node.getAttribute('data-section-id') ?? '', node.hasAttribute('open')]);
    return { raw, open: raw.filter(([, open]) => open).map(([id]) => id) };
  });
}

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
      // Every raw section of the route, in the order the page inherits it, closed for the reader who opens the page.
      const raw: { raw: [string, boolean][]; open: string[] } = { raw: [['details', false], ['outgoing', false], ['backlinks', false]], open: [] };
      await page.setViewport({ width: 1150, height: 900 });
      await page.goto(`${server.url}${base}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      // Nothing on the first screen repeats what the reader's own sections state, and the evidence stays one press away.
      expect(await collapsedSections(page)).toEqual(raw);
      expect(requests).toEqual([`${base}/render/diagram`]);
      // A reader reads one heading per thing: the fields the page states first stand under «Details», and the graph's own
      // dump under words of its own (ALX-2703, finding 1).
      const headingsOf = async (): Promise<string[]> => await page.$$eval('[data-testid="page"] h2', (nodes) => nodes.map((node) => node.textContent ?? ''));
      expect((await headingsOf()).filter((word) => word === 'Details')).toHaveLength(1);
      expect((await headingsOf()).filter((word) => word === 'Graph record')).toHaveLength(1);
      // The press opens the dump the page kept: every field the graph answered is reachable, not only its title.
      await page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="collapsed-section"][data-section-id="details"] > summary')?.click());
      await page.waitForFunction(() => document.querySelector('[data-testid="collapsed-section"][data-section-id="details"]')?.hasAttribute('open') === true);
      const dumpFields = await page.$$eval('[data-section="details"] [data-testid="details"] code', (nodes) => nodes.map((node) => node.textContent ?? ''));
      expect(dumpFields.length).toBeGreaterThan(0);
      expect(dumpFields).toContain('name');
      // The same page in Russian states the same two headings in the reader's words.
      await page.evaluate(() => localStorage.setItem('madarch-wiki-language', 'ru'));
      await page.goto(`${server.url}${base}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect((await headingsOf()).filter((word) => word === 'Сведения')).toHaveLength(1);
      expect((await headingsOf()).filter((word) => word === 'Запись графа')).toHaveLength(1);
      await page.evaluate(() => localStorage.removeItem('madarch-wiki-language'));
      // Each page a reader opens under the product's own address draws the same first screen and asks Archify once.
      requests.length = 0;
      await page.goto(`${server.url}${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect(await collapsedSections(page)).toEqual(raw);
      expect(requests).toEqual([`${base}/render/diagram`]);
      await page.goto(`${server.url}${base}/e/code.index/${uid('items_order')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-section="definition"] summary');
      expect(await collapsedSections(page)).toEqual(raw);
      expect(await page.$('[data-testid="projected-diagram"]')).toBeNull();
      expect(errors).toEqual([]);

      await page.goto(`${server.url}${base}/e/code.database/${uid('empty')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('[data-testid="projected-diagram"] [role="status"]')?.textContent?.includes('no table'));
      expect(await page.$('[data-testid="archify-pane"]:not([data-hidden])')).toBeNull();
      const route = new URL(`${base}/render/diagram`, server.url);
      route.search = new URLSearchParams({ entity: uid('items_order'), format: 'archify', section: 'diagram' }).toString();
      expect((await fetch(route)).status).toBe(404);
      route.searchParams.set('entity', 'invalid-graph-id');
      expect((await fetch(route)).status).toBe(400);

      // A refused render is an error on the page, and retry reopens the valid section once.
      await page.setRequestInterception(true);
      let refused = false;
      page.on('request', request => {
        if (!refused && request.url().includes('/render/diagram?')) {
          refused = true;
          const wrong = new URL(request.url());
          wrong.searchParams.set('section', 'missing');
          void request.continue({ url: wrong.href });
        } else void request.continue();
      });
      await page.goto(`${server.url}${base}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="projected-diagram"] [role="alert"]');
      await page.click('[data-testid="diagram-retry"]');
      await page.waitForSelector('[data-testid="archify-pane"]:not([data-hidden]) iframe');
      expect(await page.$$('[data-testid="projected-diagram"] iframe')).toHaveLength(1);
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

describe('the database route keeps the graph\'s own dump behind a press', () => {
  test('every page still asks every raw field and relation list, and draws it collapsed', async () => {
    for (const [kind, name] of [['code.database', 'app'], ['code.table', 'items'], ['code.index', 'items_order']] as const) {
      const { composition } = await page(kind, uid(name));
      const drawn = composition.sections.filter((section) => RAW_SECTIONS.includes(section.id));
      // Nothing is deleted: each page still reads the graph's own fields and relations, so the evidence stays one press away.
      expect(drawn.map((section) => section.id).sort()).toEqual(RAW_SECTIONS);
      for (const section of drawn) {
        expect({ id: section.id, collapsed: section.collapsed, asked: (section.query ?? '').trim() !== '' })
          .toEqual({ id: section.id, collapsed: true, asked: true });
      }
      // The reader's own sections stand on the first screen: a clean section is never hidden behind a press.
      expect(composition.sections.filter((section) => !RAW_SECTIONS.includes(section.id)).every((section) => section.collapsed !== true)).toBe(true);
    }
  });

  test('the graph\'s own dump stands under words of its own, after the sections a page states first', async () => {
    const summary = { en: 'Details', ru: 'Сведения' } as const;
    const dump = { en: 'Graph record', ru: 'Запись графа' } as const;
    for (const [kind, name] of [['code.database', 'app'], ['code.table', 'items'], ['code.index', 'items_order']] as const) {
      const { composition } = await page(kind, uid(name));
      // What a reader sees is the title each section stands under: the header draws the page's own title, and a section
      // behind a press stands under the words of that press. One page never says one word twice (ALX-2703, finding 1).
      const words = (language: 'en' | 'ru'): string[] => composition.sections
        .filter((section) => section.component !== 'header')
        .map((section) => titleIn(section.title, language) ?? '')
        .filter((word) => word !== '');
      for (const language of ['en', 'ru'] as const) {
        const seen = words(language);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.filter((word) => word === summary[language])).toHaveLength(1);
        expect(seen.filter((word) => word === dump[language])).toHaveLength(1);
      }
      // The dump stands after every section the page states first, whatever the kind of page it stands on.
      const at = composition.sections.findIndex((section) => section.id === 'details');
      const firstScreen = composition.sections
        .map((section, index) => ({ section, index }))
        .filter(({ section }) => section.collapsed !== true && section.component !== 'header');
      expect(firstScreen.length).toBeGreaterThan(0);
      expect(at).toBeGreaterThan(Math.max(...firstScreen.map(({ index }) => index)));
    }
  });
});
