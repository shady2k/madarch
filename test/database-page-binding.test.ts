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
import { basename, dirname, join } from 'node:path';
import { buildSchema, parse, validate } from 'graphql';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { readKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { executeGraphql, MAX_NODES, MAX_DEPTH, queryCost, queryDepth, type MessageBody } from '../src/graph/graphql-execute.js';
import { graphqlSchemaOf } from '../src/graphql/schema.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { composePage, splitResponse, titleIn, type Bootstrap, type PageComposition } from '../src/page-contract/index.js';
import { relationsOf } from '../wiki/app/src/components/entity-relations-model.js';
import { createTestDatabaseOwner } from './test-database.js';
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

let root = '';
let folder = '';
let owner: DatabaseOwner;
let manifest: KindsManifest;
const ids: Record<string, string> = {};
let bootstrap: Bootstrap;
let contract: ReturnType<typeof graphContractOf>;

/** One page's operation, validated against the schema the starter manifest publishes, and the answer it drew. */
async function page(kind: string, id: string, first?: number): Promise<{ composition: PageComposition; data: Record<string, unknown> }> {
  const composition = composePage(bootstrap, { kind, id });
  expect(composition.findings).toEqual([]);
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
  expect(queryDepth(parse(composition.operation))).toBeLessThanOrEqual(MAX_DEPTH);
  expect(queryCost(parse(composition.operation), schema, composition.variables)).toBeLessThanOrEqual(MAX_NODES);
  const variables = first === undefined ? composition.variables : { ...composition.variables, diagram_first: first };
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
  if (browserEnabled) for (const name of PAGES) {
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
        table('unused'), otherDatabase, table('items', otherDatabase), otherColumn,
        { ...column('orders', 'id', { type: 'bigint', nullable: false, primary_key: true, unique: true }), evidence: evidenceOf(LINES.orders) },
        { ...column('orders', 'note', { type: 'text', nullable: true, primary_key: false, unique: false }), evidence: evidenceOf(LINES.orders) },
        { ...column('items', 'id', { type: 'bigint', nullable: false, primary_key: true, unique: true }), evidence: evidenceOf(LINES.items) },
        { ...column('items', 'order_id', { type: 'bigint', nullable: false, primary_key: false, unique: false }), evidence: evidenceOf(LINES.items) },
        { ...column('items', 'qty', { type: 'integer', nullable: false, primary_key: false, unique: false }), evidence: evidenceOf(LINES.items) },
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

describe('the database page draws the schema and lists its tables', () => {
  test('the picture holds every table, field and directed constraint inside its database', async () => {
    const { composition, data } = await page('code.database', uid('app'), 2);
    const section = sectionOf(composition, 'diagram');
    expect(section.component).toBe('entity-relations');
    const model = relationsOf(await allProjection('code.database', uid('app'), section.id, data[section.id]), section.params);
    expect(model.nodes.map((node) => [node.label, node.fields.map((field) => field.label).sort()]).sort()).toEqual([
      ['items', ['id', 'order_id', 'qty']],
      ['orders', ['id', 'note']],
      ['unused', []],
    ]);
    const order = model.nodes.find(node => node.label === 'orders')!;
    const items = model.nodes.find(node => node.label === 'items')!;
    const field = (node: typeof order, label: string) => node.fields.find(field => field.label === label)!.id;
    const pairs = model.edges.map(edge => [edge.from.node, edge.from.field, edge.to.node, edge.to.field]);
    expect(pairs).toHaveLength(3);
    expect(pairs.filter(pair => pair[1] === field(items, 'order_id'))).toEqual([
      [items.id, field(items, 'order_id'), order.id, field(order, 'id')],
      [items.id, field(items, 'order_id'), order.id, field(order, 'id')],
    ]);
    expect(pairs).toContainEqual([items.id, field(items, 'qty'), order.id, field(order, 'note')]);
    // Every field is an entity of its own, so a press on a column opens the column's page.
    expect(model.nodes.flatMap((node) => node.fields).every((field) => field.kind === 'code.column' && field.id !== '')).toBe(true);
    expect(model.missing).toEqual({ rows: 0, edges: 0, pages: 0 });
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
    const { composition, data } = await page('code.table', uid('items'), 2);
    const rows = data[sectionOf(composition, 'columns').id] as { edges: { node: { label: string; codeForeignKey: { totalCount: number } } }[]; totalCount: number };
    expect(rows.totalCount).toBe(3);
    const byName = new Map(rows.edges.map((edge) => [edge.node.label, edge.node.codeForeignKey]));
    expect(byName.get('order_id')?.totalCount).toBe(2);
    expect(byName.get('qty')?.totalCount).toBe(1);
    const diagram = sectionOf(composition, 'diagram');
    const model = relationsOf(await allProjection('code.table', uid('items'), diagram.id, data[diagram.id]), diagram.params);
    expect(model.nodes.map(node => node.label).sort()).toEqual(['items', 'orders']);
    expect(model.edges.filter(edge => edge.group === 'pair').map(edge => edge.position).sort()).toEqual([0, 1]);
    expect(model.edges.filter(edge => edge.group === 'pair').map(edge => edge.evidence)).toEqual([
      expect.objectContaining({ locator: alterLocator }),
      expect.objectContaining({ locator: alterLocator }),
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

test.skipIf(!browserEnabled)('Chromium follows the complete database diagram to the local diagram and opens pinned DDL', async () => {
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
      let continuations = 0;
      let evidenceReads = 0;
      page.on('pageerror', error => errors.push(String(error)));
      page.on('response', response => {
        if (response.url().endsWith('/graphql') && response.status() >= 400) errors.push(`GraphQL HTTP ${response.status()}`);
      });
      page.on('request', request => {
        if (request.method() !== 'POST' || !request.url().endsWith('/graphql')) return;
        const body = JSON.parse(request.postData() ?? '{}') as { query?: string; variables?: Record<string, unknown> };
        if (typeof body.variables?.['diagram_after'] === 'string') continuations += 1;
        if (body.query?.includes('query RetainedCitation')) evidenceReads += 1;
      });
      const edge = '[data-testid="entity-relations-edge"] path[marker-end]';
      await page.goto(`${server.url}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(selector => document.querySelector(selector) !== null || document.querySelector('[data-testid="role-first-skip"]') !== null, {}, edge);
      if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
      await page.waitForSelector(edge);
      expect(await page.$$(edge)).toHaveLength(3);
      expect(continuations).toBeGreaterThan(0);
      const diagram = '[data-testid="entity-relations"]';
      await page.click(`${diagram} a[href$="/e/code.table/${uid('items')}"]`);
      await page.waitForFunction((id) => location.pathname.endsWith(id) && document.querySelector('[data-section="definition"] summary') !== null, {}, uid('items'));
      await page.waitForSelector(edge);
      expect(await page.$$(edge)).toHaveLength(3);
      const pairs = await page.$eval('[data-testid="entity-relations-link-list"]', panel => panel.textContent ?? '');
      expect(pairs).toContain('items.order_id');
      expect(pairs).toContain('items.qty');
      expect(pairs.indexOf('items.order_id')).toBeLessThan(pairs.indexOf('items.qty'));
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction((selector) => {
        const viewport = document.querySelector(`${selector} .dg-viewport`);
        return viewport !== null && viewport.clientWidth > 0 && viewport.clientWidth <= document.documentElement.clientWidth
          && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
      }, {}, diagram);
      const column = await page.$eval(`${diagram} a[data-row]`, link => link.getAttribute('href'));
      expect(column).toContain('/e/code.column/');
      await page.click(`${diagram} a[data-row]`);
      await page.waitForFunction((path) => location.pathname === path, {}, column);
      await page.goBack();
      await page.waitForSelector('[data-section="definition"] summary');
      expect(evidenceReads).toBe(0);
      const foreignKeySource = await page.waitForSelector('[data-testid="entity-relations-link-list"] summary');
      await foreignKeySource!.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="entity-relations-link-list"] [data-testid="source-excerpt"]')?.textContent?.includes('ALTER TABLE items ADD CONSTRAINT pair'));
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
}, 120_000);

/** The sections a page draws behind a press, and the ones a reader opened: the graph's own dump (madarch-47vw.20). */
async function collapsedSections(page: {
  $$eval: (selector: string, read: (nodes: Element[]) => { raw: [string, boolean][]; open: string[] }) => Promise<{ raw: [string, boolean][]; open: string[] }>;
}): Promise<{ raw: [string, boolean][]; open: string[] }> {
  return await page.$$eval('[data-testid="collapsed-section"]', (nodes) => {
    const raw = nodes.map((node): [string, boolean] => [node.getAttribute('data-section-id') ?? '', node.hasAttribute('open')]);
    return { raw, open: raw.filter(([, open]) => open).map(([id]) => id) };
  });
}

test.skipIf(!browserEnabled)('the database route draws the reader\'s first screen and one layout chunk from the product\'s own address', async () => {
  // The stand a reader reaches is a products home serving this wiki under `/products/<folder>/`, as `madarch serve` does.
  // Two acceptance defects of Iteration 1 are read on the pages as they are drawn: the graph's raw field dump and relation
  // lists stand behind their titles (madarch-47vw.20), and the layout library comes down once, from the address the product
  // serves it at — a preload named it from the server's root while the import named it beside the module, and the 1.4 MB
  // chunk was fetched twice (madarch-47vw.20).
  const [{ default: puppeteer }, { resolveBrowserExecutable }, { startPreparedServer }] = await Promise.all([
    import('puppeteer'), import('../scripts/chromium.js'), import('./prepared-server.js'),
  ]);
  const server = await startPreparedServer({ productHome: root, appFolder: join(import.meta.dir, '../wiki/app/dist'), port: 0, log() {} });
  try {
    const browser = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      const base = `/products/${basename(folder)}`;
      const chunks: string[] = [];
      const errors: string[] = [];
      page.on('request', request => { if (request.url().includes('elk.bundled')) chunks.push(new URL(request.url()).pathname); });
      page.on('pageerror', error => errors.push(String(error)));
      // Every raw section of the route, in the order the page inherits it, closed for the reader who opens the page.
      const raw: { raw: [string, boolean][]; open: string[] } = { raw: [['details', false], ['outgoing', false], ['backlinks', false]], open: [] };
      await page.setViewport({ width: 1150, height: 900 });
      await page.goto(`${server.url}${base}/e/code.database/${uid('app')}`, { waitUntil: 'domcontentloaded' });
      if (await page.$('[data-testid="role-first-skip"]')) await page.click('[data-testid="role-first-skip"]');
      await page.waitForSelector('[data-testid="entity-relations-edge"]');
      // Nothing on the first screen repeats what the reader's own sections state, and the evidence stays one press away.
      expect(await collapsedSections(page)).toEqual(raw);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]?.startsWith(`${base}/assets/elk.bundled-`)).toBe(true);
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
      await page.waitForSelector('[data-testid="entity-relations-edge"]');
      expect((await headingsOf()).filter((word) => word === 'Сведения')).toHaveLength(1);
      expect((await headingsOf()).filter((word) => word === 'Запись графа')).toHaveLength(1);
      await page.evaluate(() => localStorage.removeItem('madarch-wiki-language'));
      // Each page a reader opens under the product's own address draws the same first screen and asks the library once.
      chunks.length = 0;
      await page.goto(`${server.url}${base}/e/code.table/${uid('items')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="entity-relations-edge"]');
      expect(await collapsedSections(page)).toEqual(raw);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]?.startsWith(`${base}/assets/elk.bundled-`)).toBe(true);
      await page.goto(`${server.url}${base}/e/code.index/${uid('items_order')}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-section="definition"] summary');
      expect(await collapsedSections(page)).toEqual(raw);
      expect(await page.$('[data-testid="entity-relations"]')).toBeNull();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.stop(); }
}, 120_000);

describe('the index page lists the columns it covers in the stated order', () => {
  test('a position comes with the column, and the statement that creates the index stands behind the page', async () => {
    const { composition, data } = await page('code.index', uid('items_order'));
    const rows = data[sectionOf(composition, 'columns').id] as { codeIndexColumns: { edges: { node: { position: number; node: { label: string; type: string } } }[]; totalCount: number } };
    expect(rows.codeIndexColumns.totalCount).toBe(2);
    expect(rows.codeIndexColumns.edges.map((edge) => [edge.node.position, edge.node.node.label, edge.node.node.type])).toEqual([[0, 'order_id', 'bigint'], [1, 'qty', 'integer']]);
    expect(composition.sections.some(section => section.component === 'diagram' || section.component === 'entity-relations')).toBe(false);
    const facts = data[sectionOf(composition, 'diagram').id] as { unique: boolean; codeIndexTable: { edges: { node: { node: { label: string } } }[] } };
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

/** A reader can use the same compiled section and a smaller window to check link ends split across pages. */
async function allProjection(kind: string, id: string, section: string, firstAnswer: unknown) {
  type Projection = { edges: unknown[]; pageInfo: { endCursor: string; hasNextPage: boolean } };
  const first = firstAnswer as Projection;
  expect(first.edges).toHaveLength(2);
  expect(first.pageInfo.hasNextPage).toBe(true);
  const continuation = composePage(bootstrap, { kind, id }, section);
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
  const document = parse(continuation.operation);
  expect(continuation.sections.map(section => section.id)).toEqual([section]);
  expect(queryDepth(document)).toBeLessThanOrEqual(MAX_DEPTH);
  expect(queryCost(document, schema, continuation.variables)).toBeLessThanOrEqual(MAX_NODES);
  const edges = [...first.edges];
  let after: string | null = first.pageInfo.endCursor;
  while (after !== null) {
    const result = await executeGraphql(owner, { manifest, folder }, { query: continuation.operation, variables: {
      ...continuation.variables, [`${section}_first`]: 2, [`${section}_after`]: after,
    } });
    const body = result.body as MessageBody;
    expect(body.errors).toBeUndefined();
    const connection = splitResponse(continuation, body.data as Record<string, unknown> | null | undefined)[section] as Projection;
    edges.push(...connection.edges);
    expect(connection.pageInfo.endCursor).not.toBe(after);
    after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  }
  return { edges };
}
