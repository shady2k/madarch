import { operationRequest } from './operation-request.js';
/**
 * The db-schema path end to end (decision 0035, items 6, 7, 15, 17 and 18; task madarch-47vw.3): the plugin reads the SQL
 * its TypeScript literals hold with parsers — a TypeScript parser for the literals, libpg_query for the SQL — and answers
 * the graph's database, tables, columns, indexes and the edges between them. A fill publishes them, and the wiki reads
 * only the graph: a table's page lists its columns and its indexes and links the file and the line that declared it, and
 * the database's page draws the tables and their foreign keys.
 *
 * A literal the parsers cannot read whole is a partial unit naming its file and its line, never a smaller answer: the
 * case runs the plugin in the sandbox with a source it holds and reads the cause it answers with.
 */
import { createHash } from 'node:crypto';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { composePage, splitResponse, type Bootstrap } from '../src/page-contract/index.js';
import { executeGraphql, type MessageBody } from '../src/graph/graphql-execute.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import type { PluginEvidence } from '../src/plugin/protocol.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDraft } from '../src/product/draft.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { closureOf } from '../src/plugin/closure.js';
import type { FactsOperation } from '../src/plugin-sdk.js';
import { PluginHost } from '../src/plugin/host.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { gitEnv } from './git-env.js';
import { parseDocument } from 'yaml';
import { declaredEdgeReads, declaredKindReads, graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';
import { createTestDatabaseOwner } from './test-database.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { readRun, readRunUnits } from '../src/graph/fill-state.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { FILE_TEXT_MAX_BYTES } from '../src/knowledge/file-text-shape.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { readKindAssertions } from '../src/graph/records.js';
import { commitProduct, makeProduct } from './knowledge-fixture.js';

const IDENTITY = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
const PLUGINS = fileURLToPath(new URL('..', import.meta.url));

/** The source the product's code repository holds: two tables, a foreign key, an index, an ALTER TABLE, a template the
 * SQL cannot name (the table is composed at run time) and a string that is not SQL at all. */
const SOURCE = [
  '/** The schema the service keeps in its one database. */',
  'export const SCHEMA = `',
  'CREATE TABLE parent (',
  '  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,',
  '  name text NOT NULL',
  ');',
  'CREATE TABLE child (',
  '  id bigint PRIMARY KEY,',
  '  parent_id bigint NOT NULL REFERENCES parent (id) ON DELETE CASCADE,',
  "  note text NOT NULL DEFAULT ''",
  ');',
  'CREATE UNIQUE INDEX child_parent ON child (lower(note), parent_id, length(note));',
  'CREATE INDEX child_expression ON child ((lower(note))) WHERE note IS NOT NULL;',
  'CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE ON child FOR EACH ROW EXECUTE FUNCTION audit.guard();',
  '`;',
  "export const ALTER = 'ALTER TABLE child ADD COLUMN amount integer DEFAULT 0';",
  'export const composed = (table: string): string => `CREATE TABLE IF NOT EXISTS ${table} (id bigint)`;',
  "export const prose = 'the parser must not read this sentence as SQL';",
  '',
].join('\n');

/** The line the table's CREATE TABLE opens on in the source above: a reader of the page opens it there. */
const CHILD_LINE = SOURCE.split('\n').findIndex((line) => line.startsWith('CREATE TABLE child')) + 1;

/** The line the composed literal opens on: the table it names is made at run time. */
const COMPOSED_LINE = SOURCE.split('\n').findIndex((line) => line.includes('const composed')) + 1;

/** The reason this machine cannot run a plugin, when it cannot: the cases that need one are skipped with it. */
const sandboxProblem: string | undefined = await (async (): Promise<string | undefined> => {
  if (process.env['MADARCH_PLUGIN_SANDBOX'] === 'off') return undefined;
  const parent = cgroupParent();
  const delegation = checkCgroupDelegation(parent);
  if (delegation !== undefined) return delegation.message;
  const problem = await sandboxSetupProblem({ cgroupParent: parent });
  return problem?.message;
})();

/** One git command in a repository. */
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(IDENTITY) });

describe.skipIf(sandboxProblem !== undefined)('the db-schema plugin on a source it holds', () => {
  let work: string;
  let sourceFile: string;
  let folder: string;

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'madarch-db-schema-unit-'));
    sourceFile = join(work, 'src', 'schema.ts');
    mkdirSync(join(work, 'src'), { recursive: true });
    writeFileSync(sourceFile, SOURCE);
    folder = join(PLUGINS, 'plugins', 'db-schema');
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  test('it answers the tables, their columns, the index and the foreign key, and logs the composed table outside static coverage', async () => {
    const closure = closureOf(folder);
    const operations: FactsOperation[] = [];
    const host = new PluginHost({
      operations: { async apply(_unitId, _key, operation) {
        const facts = operation as FactsOperation;
        for (const edge of facts.edges ?? []) if (edge.kind === 'code.foreign-key') {
          expect(edge.values).toMatchObject({ target_column: 'id' });
        }
        operations.push(facts);
        return 1;
      } },
      pluginFolder: folder,
      closure,
      repository: work,
      workRoot: mkdtempSync(join(tmpdir(), 'madarch-db-schema-host-')),
      trust: 'production',
      releaseHashes: [closure.hash],
      ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
      graph: {
        // The plugin reconciles what it produced before (decision 0039): the host answers the unit's own facts, none here.
        ownFacts: async () => ({ vertices: [], edges: [] }),
        files: async (pattern) => (pattern.endsWith('.ts') ? [{ kind: 'code.file', key: { path: 'src/schema.ts' }, keyEdges:{'code.file-repository':{kind:'code.repository',key:{name:'app'}}} }] : []),
        value: async (_kind, _key, field) => field === 'blob' ? 'blob-src/schema.ts' : null,
      },
      readBlob: async (ask) => ({ text: ask.blob === 'blob-src/schema.ts' ? readFileSync(sourceFile, 'utf8') : '', lines: 1, bytes: 1, binary: false }),
    });
    const session = await host.open();
    try {
      const outcome = await session.runUnit({ unitId: 'db-schema', kind: 'code.database', key: { pattern: '**/*.ts' }, inputs: { patterns: ['**/*.ts'] } });
      if (outcome.state !== 'extracted') throw new Error(`the unit was not extracted: ${outcome.cause.code}: ${outcome.cause.message}`);
      const tables = operations.flatMap(operation=>operation.vertices??[]).filter((vertex) => vertex.kind === 'code.table').map((vertex) => String(vertex.key['name'])).sort();
      expect(tables).toEqual(['child', 'parent']);
      expect(outcome.result.end.state).toBe('complete');
      expect(outcome.result.problems ?? []).toEqual([]);
      expect(readFileSync(outcome.stderr.file, 'utf8')).toContain(
        `app/src/schema.ts:${String(COMPOSED_LINE)}: skipped SQL with a runtime object key`);

      const columns = operations.flatMap(operation=>operation.vertices??[]).filter((vertex) => vertex.kind === 'code.column' && vertex.keyEdges?.['code.column-table']?.key['name'] === 'child');
      expect(columns.map((column) => column.key['name']).sort()).toEqual(['amount', 'id', 'note', 'parent_id']);
      const note = columns.find((column) => column.key['name'] === 'note');
      expect(note?.values).toMatchObject({ type: 'text', nullable: false, primary_key: false, default: "''" });
      const amount = columns.find((column) => column.key['name'] === 'amount');
      expect(amount?.values).toMatchObject({ type: 'integer', default: '0' });
      const id = columns.find((column) => column.key['name'] === 'id');
      expect(id?.values).toMatchObject({ type: 'bigint', primary_key: true, nullable: false });

      const indexes = operations.flatMap(operation=>operation.vertices??[]).filter((vertex) => vertex.kind === 'code.index');
      expect(indexes.map((index) => [index.key['name'], index.values?.['unique']])).toEqual([['child_expression', false], ['child_parent', true]]);

      const key = operations.flatMap(operation=>operation.edges??[]).filter((edge) => edge.kind === 'code.foreign-key');
      expect(key.map((edge) => [edge.from.key, edge.from.keyEdges?.['code.column-table']?.key, edge.to.key, edge.to.keyEdges?.['code.column-table']?.key])).toEqual([[{ name: 'parent_id' }, {name:'child'}, { name: 'id' }, {name:'parent'}]]);
      expect(operations.flatMap(operation=>operation.edges??[]).filter(edge=>edge.kind==='code.index-columns').map(edge=>[edge.from.key,edge.to.key,edge.values?.['position']])).toEqual([[{name:'child_parent'},{name:'parent_id'},1]]);
      // A table is declared in the file that holds its SQL: the edge names the file vertex the host answered for.
      const declared = operations.flatMap(operation=>operation.edges??[]).filter((edge) => edge.kind === 'code.declared-in');
      expect(declared.map((edge) => edge.to.key)).toEqual([{ path: 'src/schema.ts' }, { path: 'src/schema.ts' }]);
      const parent = operations.flatMap(operation=>operation.vertices??[]).find((vertex) => vertex.kind === 'code.table' && vertex.key['name'] === 'parent');
      expect(parent?.evidence).toMatchObject({ target:{kind:'code.blob',key:{digest:createHash('sha256').update(SOURCE).digest('hex')}}, path: 'src/schema.ts' });
      const child = operations.flatMap(operation=>operation.vertices??[]).find((vertex) => vertex.kind === 'code.table' && vertex.key['name'] === 'child');
      expect(child?.evidence).toMatchObject({ target:{kind:'code.blob',key:{digest:createHash('sha256').update(SOURCE).digest('hex')}}, path: 'src/schema.ts', lineStart: CHILD_LINE });
      operations.length=0;
      const selected = await session.runUnit({ unitId: 'selected-database', kind: 'code.database', key: {}, inputs: {
        patterns: ['**/*.ts'], contract: { vertices: [{ kind: 'code.database', fields: [{ name: 'repository' }] }] }, edgeOutputs: [],
      } });
      if (selected.state !== 'extracted') throw new Error(JSON.stringify(selected));
      expect(operations.flatMap(operation=>operation.vertices??[]).map((vertex) => vertex.kind)).toEqual(['code.blob','code.database']);
      const selectedDatabase=operations.flatMap(operation=>operation.vertices??[]).find(vertex=>vertex.kind==='code.database');
      const selectedBlob=operations.flatMap(operation=>operation.vertices??[]).find(vertex=>vertex.kind==='code.blob');
      expect(selectedBlob?.values?.['content']).toBe(SOURCE);
      expect(selectedBlob?.key['digest']).toBe(createHash('sha256').update(SOURCE).digest('hex'));
      // The repository and the name are the database's key, as the catalogue declares them; neither is a value.
      expect(selectedDatabase?.key).toEqual({ name: 'app' });
      expect(selectedDatabase?.values).toBeUndefined();
      expect(selectedDatabase?.keyEdges?.['code.database-repository']).toEqual({kind:'code.repository',key:{name:'app'}});
      expect(operations.flatMap(operation=>operation.edges??[])).toEqual([{kind:'code.blob-about',from:{kind:'code.blob',key:{digest:createHash('sha256').update(SOURCE).digest('hex')}},to:{kind:'code.file',key:{path:'src/schema.ts'},keyEdges:{'code.file-repository':{kind:'code.repository',key:{name:'app'}}}}}]);
      expect(selected.result.end).toEqual(outcome.result.end);
    } finally {
      await session.close();
    }
  }, 120_000);
});

describe.skipIf(sandboxProblem !== undefined)('declared SQL scope and explicit parser limits', () => {
  test('only declared files are read, duplicates are not merged, and table constraints stay the table\'s', async () => {
    const sources: Record<string, string> = {
      'src/a.ts': "const META = 'madarch_meta'; export const sql = `CREATE TABLE ${META}.schema_stamp (id bigint PRIMARY KEY); CREATE TABLE sample (a text, b text, UNIQUE (a,b), CHECK (a <> b)); CREATE INDEX expression_idx ON sample ((lower(a))); CREATE INDEX opclass_idx ON sample (a text_pattern_ops); CREATE INDEX method_idx ON sample USING hash (a);`;",
      'src/b.ts': 'export const sql = `CREATE TABLE sample (fixture_only boolean)`;',
      'src/shadow.ts': "const S = 'incorrect'; function ddl(S: string) { return `CREATE TABLE ${S}.shadowed (id bigint)`; }",
      'src/function-shadow.ts': "const F = 'incorrect'; function ddl() { function F() {} return `CREATE TABLE ${F}.function_shadowed (id bigint)`; }",
      'src/foreign-schema.ts': "export const sql = `CREATE TABLE known (id bigint REFERENCES ${unknownSchema}.parent(id))`;",
      'test/fixture.ts': 'export const sql = `CREATE TABLE unwanted (id bigint)`;',
    };
    const requested: string[] = [];
    const closure = closureOf(join(PLUGINS, 'plugins', 'db-schema'));
    const work = mkdtempSync(join(tmpdir(), 'madarch-schema-scope-'));
    const operations: FactsOperation[] = [];
    const host = new PluginHost({
      operations: {async apply(_unitId,_key,operation){operations.push(operation as FactsOperation);return 1;}},
      pluginFolder: join(PLUGINS, 'plugins', 'db-schema'), closure, repository: work, workRoot: join(work, 'host'),
      trust: 'production', releaseHashes: [closure.hash],
      ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
      graph: {
        ownFacts: async () => ({ vertices: [], edges: [] }),
        files: async (pattern) => {
          requested.push(pattern);
          return Object.keys(sources).filter((path) => pattern === 'src/*.ts' ? path.startsWith('src/') : true)
            .map((path) => ({ kind: 'code.file', key: { path },keyEdges:{'code.file-repository':{kind:'code.repository',key:{name:'app'}}} }));
        },
        // The graph names each file's blob; the host answers the text by it (decision 0037).
        value: async (_kind, key, field) => field === 'blob' ? `blob-${String(key['path'])}` : null,
      },
      readBlob: async (ask) => {
        const text = sources[String(ask.blob).replace(/^blob-/u, '')] ?? '';
        return { text, lines: text.split('\n').length, bytes: text.length, binary: false };
      },
    });
    const session = await host.open();
    try {
      const result = await session.runUnit({ unitId: 'scope', kind: 'code.table', key: {}, inputs: { patterns: ['src/*.ts', 'src/*.ts'] } });
      if (result.state !== 'extracted') throw new Error(JSON.stringify(result));
      const tables = operations.flatMap(operation=>operation.vertices??[]).filter((v) => v.kind === 'code.table');
      expect(tables.map((v) => v.key['name']).sort()).toEqual(['known', 'madarch_meta.schema_stamp', 'sample']);
      const sample = tables.find((v) => v.key['name'] === 'sample');
      // A composite UNIQUE key and a CHECK the SQL writes for the table are the table's constraints, not a column's.
      expect(sample?.values?.['constraint']).toEqual(['UNIQUE (a, b)', 'CHECK (a <> b)']);
      expect(sample?.values?.['unsupported']).toContain('src/a.ts:1: unsupported operator class on index opclass_idx: text_pattern_ops');
      expect(sample?.values?.['unsupported']).toContain('src/a.ts:');
      expect(sample?.values?.['unsupported']).toContain('src/b.ts:');
      const indexes = operations.flatMap(operation => operation.vertices ?? []).filter(vertex => vertex.kind === 'code.index');
      expect(indexes.map(index => [index.key['name'], index.values?.['method']])).toEqual([['expression_idx', 'btree'], ['method_idx', 'hash']]);
      const columns = operations.flatMap(operation=>operation.vertices??[]).filter((v) => v.kind === 'code.column' && v.keyEdges?.['code.column-table']?.key['name'] === 'sample');
      expect(columns.map((v) => v.key['name']).sort()).toEqual(['a', 'b']);
      expect(columns.every((v) => v.values?.['unique'] === false)).toBe(true);
      expect(columns.every((v) => v.values?.['check'] === undefined || (v.values?.['check'] as unknown[]).length === 0)).toBe(true);
      expect(result.result.end.state).toBe('partial');
      if (result.result.end.state !== 'partial') throw new Error('expected source diagnostics');
      const problems = (result.result.problems ?? []).map((problem) => `${problem.path}:${String(problem.line)}`);
      expect(problems).toContain('src/foreign-schema.ts:1');
      expect(problems).not.toContain('src/function-shadow.ts:1');
      expect(problems).not.toContain('src/shadow.ts:1');
      const log = readFileSync(result.stderr.file, 'utf8');
      expect(log).toContain('app/src/function-shadow.ts:1: skipped SQL with a runtime object key');
      expect(log).toContain('app/src/shadow.ts:1: skipped SQL with a runtime object key');
      const knownColumn = operations.flatMap(operation => operation.vertices ?? []).find(vertex =>
        vertex.kind === 'code.column' && vertex.keyEdges?.['code.column-table']?.key['name'] === 'known');
      expect(knownColumn?.key['name']).toBe('id');
      expect(requested.every((pattern) => pattern === 'src/*.ts')).toBe(true);
      requested.length = 0;
      operations.length=0;
      const empty = await session.runUnit({ unitId: 'empty', kind: 'code.table', key: {}, inputs: { patterns: [] } });
      if (empty.state !== 'extracted') throw new Error(JSON.stringify(empty));
      expect(operations.flatMap(operation=>operation.vertices??[])).toEqual([]);
      expect(requested).toEqual([]);
    } finally { await session.close(); rmSync(work, { recursive: true, force: true }); }
  }, 120_000);
});

describe.skipIf(sandboxProblem !== undefined)('a product database, filled from its code through the plugin', () => {
  let work: string;
  let folder: string;
  let product: KnowledgeProduct;
  let closeOwner: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'madarch-db-schema-path-'));
    const draft = createDraft({ home: join(work, 'home'), name: 'schema-shop', gitEnv: gitEnv(IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(`the draft product was not made: ${JSON.stringify(draft)}`);
    folder = draft.folder;
    const code = join(folder, 'repos', 'app');
    mkdirSync(join(code, 'src'), { recursive: true });
    writeFileSync(join(code, 'src', 'schema.ts'), SOURCE);
    mkdirSync(join(code, 'fixtures'), { recursive: true });
    writeFileSync(join(code, 'fixtures', 'schema.ts'), 'export const sql = `CREATE TABLE unwanted_fixture (id bigint); CREATE TABLE child (kind_id bigint)`;');
    // The Problems route links findings through the catalogue's problem-task role.
    useFixturePlugins(folder, ['disk', 'git', 'db-schema'], ['task']);
    const kinds = parseDocument(readFolderManifestText(folder));
    // The delivered catalogue says where db-schema reads: a graph kind's `terms` are its producer's input selectors,
    // so the starter product plans its database units with no selector written here, and a sample under `fixtures/`
    // stays out of them.
    for (const output of ['code.database', 'code.table', 'code.column', 'code.index', 'code.trigger']) {
      expect(kinds.hasIn(['kinds', output])).toBe(true);
      expect((kinds.getIn(['kinds', output, 'terms']) as import('yaml').YAMLSeq).toJSON()).toEqual(['src/**/*.ts', 'src/**/*.tsx']);
    }
    // The fixture keeps no agent plugin: the field is a person's own writing, so no fill waits for one.
    kinds.addIn(['kinds', 'code.table', 'fields'], { name: 'source', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' }, lineStart: { type: 'integer' }, lineEnd: { type: 'integer' } }, required: ['repository', 'path'], additionalProperties: false }, nullable: true, producers: ['person'] });
    writeFolderManifest(folder, kinds.toString());
    git(code, 'init', '--quiet', '--initial-branch=main');
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'First commit');
    const manifest = join(folder, 'workspace.yaml');
    writeFileSync(manifest, manifestWithRepo(readFileSync(manifest, 'utf8'), { name: 'app', linked: true }));
    git(folder, 'add', '-A');
    git(folder, 'commit', '--quiet', '-m', 'Connect the code repository');
    closeOwner = await retainTestStorePreparationOwner();
    product = new KnowledgeProduct({ productFolder: folder, storeRoot: join(work, 'store') });
    const started = await product.startFill();
    if (!('started' in started) || started.started !== true) throw new Error(`the fill did not start: ${JSON.stringify(started)}`);
    await product.settled();
    const filledOwner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const outcomes = await readProducerOutcomes(filledOwner, {});
      const database = outcomes.find((outcome) => outcome.plugin === 'db-schema' && outcome.kind === 'code.database');
      expect(database).toBeDefined();
      expect(database).toMatchObject({ outcome: 'completed', end: 'complete', problems: 0 });
      expect(database?.produced).toBeGreaterThan(0);
      const run = await readRun(filledOwner, database!.runId);
      expect(run?.state).toBe('succeeded');
      // The owner rule: a final run leaves no blocked or waiting unit. The database published, so its dependants ran.
      const units = await readRunUnits(filledOwner, database!.runId);
      for (const kind of ['code.table', 'code.column', 'code.index']) {
        expect(units.find((unit) => unit.unitId.includes(`:${kind}`))?.state).toBe('published');
      }
    } finally { await filledOwner.close(); }

    const errors: string[] = [];
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: line => errors.push(line),
    }, product, () => []);
    const problems = (await part.problems(new Request('http://wiki.test/api/problems'))).response;
    const listing = await problems.text();
    expect(problems.status, JSON.stringify({ errors, listing })).toBe(200);
    expect(listing).not.toMatch(/substitution|runtime object key/u);
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const read = readKinds(folder);
      if (!read.present) throw new Error('the fixture manifest is absent');
      // Every table the SQL declares is in the graph, and nothing for the table the SQL composes at run time.
      const contract = graphContractOf(read.manifest);
      const reader = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, new Set([...contract.vertex.map((vertex) => vertex.name), ...contract.edge.map((edge) => edge.name)]), declaredKindReads(read.manifest), declaredEdgeReads(read.manifest), contract);
      const tables = await reader.list('code.table', { limit: 100 });
      expect(tables.rows.map((row) => row.properties['name']).sort()).toEqual(['child', 'parent']);
      const columns = await reader.list('code.column', { limit: 200 });
      const child = tables.rows.find((row) => row.properties['name'] === 'child');
      if (child === undefined) throw new Error(`${import.meta.path}:362: fixture table child is absent`);
      const childColumns = [];
      for (const column of columns.rows) {
        const table = await reader.edgesOf(column, 'code.column-table', 'out', 2);
        if (table.rows.some((edge) => edge.other.uid === child.uid)) childColumns.push(column);
      }
      expect(childColumns.map((row) => `app/child.${String(row.properties['name'])}`).sort()).toEqual(['app/child.amount', 'app/child.id', 'app/child.note', 'app/child.parent_id']);
      const indexes = await reader.list('code.index', { limit: 100 });
      expect(indexes.rows.map((row) => row.properties['name']).sort()).toEqual(['child_expression', 'child_parent']);
      const triggers = await reader.edgesOf(child, 'code.trigger-table', 'in', 10);
      expect(triggers.rows.map(row => row.other.properties)).toEqual([expect.objectContaining({
        name: 'child_guard', timing: 'BEFORE', events: ['INSERT', 'UPDATE'], function_name: 'audit.guard', body_unavailable: 'definition-not-found',
      })]);
      expect(child.properties['unsupported'] ?? null).toBeNull();
      const bootstrap: Bootstrap = {
        structureRevision: 'fixture', home: null, catalogueTemplate: 'entity',
        templates: ['entity', 'code-index'].map(name => ({
          name, body: readFileSync(join(PLUGINS, 'catalog/templates/pages', `${name}.yaml`), 'utf8'),
        })),
        recordTemplates: [{ kind: 'code.index', template: 'code-index' }], ownTemplates: [], roles: [], roleLeads: [],
      };
      for (const index of indexes.rows) {
        const expressionOnly = index.properties['name'] === 'child_expression';
        const page = composePage(bootstrap, { kind: 'code.index', id: index.uid });
        expect(page.findings).toEqual([]);
        const answer = await executeGraphql(owner, { manifest: read.manifest, folder }, { query: page.operation, variables: page.variables });
        const body = answer.body as MessageBody;
        expect(body.errors).toBeUndefined();
        const data = splitResponse(page, body.data as Record<string, unknown> | undefined);
        expect(data['facts']).toMatchObject({ method: 'btree', where: expressionOnly ? 'note IS NOT NULL' : null });
        expect(page.sections.find(section => section.id === 'columns')?.params['path']).toBe('keyParts');
        expect(data['columns']).toMatchObject({ keyParts: expressionOnly
          ? [{ position: 0, key: 'lower(note)' }]
          : [{ position: 0, key: 'lower(note)' }, { position: 1, key: 'parent_id', type: 'bigint' }, { position: 2, key: 'length(note)' }] });
      }
      // The foreign key is an edge between the two columns (code.foreign-key), naming the constraint and its target.
      const keyColumn = childColumns.find((row) => row.properties['name'] === 'parent_id')!;
      const keys = await reader.edgesOf(keyColumn, 'code.foreign-key', 'out', 20);
      expect(keys.rows.map((row) => row.other.properties['name'])).toEqual(['id']);
      expect(keys.rows[0]!.properties['target_column']).toBe('id');
    } finally { await owner.close(); }
  }, 300_000);

  afterAll(async () => {
    await product?.close();
    await closeOwner?.();
    rmSync(work, { recursive: true, force: true });
  });

  test('the variable table the SQL composes is no table of the graph, and the plugin said so rather than inventing one', async () => {
    const read = readKinds(folder);
    if (!read.present) throw new Error('the fixture manifest is absent');
    const contract = graphContractOf(read.manifest);
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const reader = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, new Set([...contract.vertex.map((vertex) => vertex.name), ...contract.edge.map((edge) => edge.name)]), declaredKindReads(read.manifest), declaredEdgeReads(read.manifest), contract);
      expect((await reader.list('code.table', { limit: 100 })).rows.map((row) => row.properties['name']).sort()).toEqual(['child', 'parent']);
      expect((await reader.find('code.table:app/madarch_substitution')).length).toBe(0);
    } finally { await owner.close(); }
  }, 300_000);
});

test.skipIf(sandboxProblem !== undefined)('incremental static schema coverage retires a removed table and replays its deferred file retirement', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-schema-incremental-'));
  const code = join(work, 'app');
  const owner = await createTestDatabaseOwner({ btreeGist: true });
  try {
    mkdirSync(join(code, 'src'), { recursive: true });
    git(code, 'init', '--quiet', '--initial-branch=main');
    const keptPath = join(code, 'src', 'kept.ts');
    const keptSource = [
      "const tableName = 'orders';",
      'export const ddl = `CREATE TABLE ${tableName} (id bigint PRIMARY KEY);',
      'CREATE TABLE kept (id bigint PRIMARY KEY);',
      'CREATE TRIGGER kept_guard BEFORE INSERT OR UPDATE ON kept EXECUTE FUNCTION guard();',
      'CREATE TABLE "${runtimeTable}" (id bigint);',
      'CREATE INDEX "${runtimeIndex}" ON kept (id);',
      'CREATE TRIGGER dynamic_guard BEFORE INSERT ON ${runtimeTable} EXECUTE FUNCTION guard();`;',
    ].join('\n');
    writeFileSync(keptPath, keptSource);
    const removedPath = 'src/removed.ts';
    writeFileSync(join(code, removedPath), 'export const ddl = `CREATE TABLE retired (id bigint PRIMARY KEY);`;');
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'Two schema sources');

    const home = join(work, 'home');
    const product = makeProduct(home, 'schema-incremental', code, 'app');
    useFixturePlugins(product, ['disk', 'git', 'db-schema']);
    commitProduct(product, 'Use repository and database schema plugins');
    const contract = await readPinnedGraphContract(product);
    await prepareStore(owner, { contract });
    const kinds = ['code.file', 'code.database', 'code.table', 'code.column', 'code.index', 'code.trigger'];

    const fill = async (runId: string) => {
      const result = await runFill({
        product, database: owner, home, runId, steps: ['plugin-turns'],
        targets: { kinds, pluginsOnly: true },
        prepareContract: async held => { await prepareStore(owner, { contract: held }); },
      });
      if (!result.ok) throw new Error(`${product}:1: fill ${runId} refused (${result.code}): ${result.reason}`);
      const tables = await owner.transaction('snapshot', tx =>
        readKindAssertions(tx, 'vertex', 'code.table', [], { contract, currentValues: true }));
      const triggers = await owner.transaction('snapshot', tx =>
        readKindAssertions(tx, 'vertex', 'code.trigger', [], { contract, currentValues: true }));
      const files = await owner.transaction('snapshot', tx =>
        readKindAssertions(tx, 'vertex', 'code.file', ['blob'], { contract, currentValues: true }));
      const barrier = (await readProgress(owner, runId)).filter(event => event.unitId === 'plugin-turns/finalize-retirements');
      return {
        state: result.state,
        // Git can retain a file's history. The disk producer is the source of the current blob.
        files: files.filter(file => typeof file.values['blob'] === 'string').map(file => String(file.key['path'])).sort(),
        progress: barrier.filter(event => event.kind === 'unit-progress').map(event => event.summary),
        blocked: barrier.filter(event => event.kind === 'unit-blocked').map(event => event.summary),
        outcomes: await readProducerOutcomes(owner, { runId }),
        tables: tables.map(table => String(table.key['name'])).sort(),
        triggers: triggers.map(trigger => String(trigger.key['name'])).sort(),
      };
    };

    const first = await fill('initial');
    expect(first.state, JSON.stringify(first.outcomes)).toBe('succeeded');
    expect(first.tables).toEqual(['kept', 'orders', 'retired']);
    expect(first.triggers).toEqual(['kept_guard']);
    expect(first.files).toEqual(['src/kept.ts', removedPath]);

    // The file is still held by the schema's declaration edge when disk sees its absence.
    rmSync(join(code, removedPath));
    // The destructuring key spells the same name as the SQL constant but binds only alias.
    writeFileSync(keptPath, `${keptSource}\nexport function describe({ tableName: alias }: { tableName: string }) { return alias; }\n`);
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'Delete one static declaration and its source');
    const second = await fill('incremental');

    expect(second.tables).toEqual(['kept', 'orders']);
    expect(second.blocked, JSON.stringify(second.outcomes)).toEqual([]);
    expect(second.state, JSON.stringify(second.outcomes)).toBe('succeeded');
    expect(second.progress.join('\n')).toMatch(/the finalizing barrier replayed [1-9][0-9]* deferred groups?: [1-9][0-9]* statements?/u);
    for (const kind of kinds.filter(kind => kind !== 'code.file')) {
      expect(second.outcomes.find(outcome => outcome.plugin === 'db-schema' && outcome.kind === kind))
        .toMatchObject({ end: 'complete', problems: 0 });
    }
    expect(second.triggers).toEqual(['kept_guard']);
    expect(second.files).toEqual(['src/kept.ts']);

    const repeat = await fill('repeat');
    expect(repeat.state).toBe('succeeded');
    expect(repeat.tables).toEqual(second.tables);
    expect(repeat.files).toEqual(second.files);
    expect(repeat.progress.join('\n')).not.toContain('barrier replayed');
  } finally {
    await owner.close();
    rmSync(work, { recursive: true, force: true });
  }
}, 120_000);

/**
 * A partial read keeps what earlier runs published (madarch-47vw.29, ALX-2923; ALX-2926, step 4). Two sources state one
 * table each. The next fill cannot read the first and finds the second changed, so the graph must keep the first table
 * exactly as it stood — never inventing the column the unread file gained — take the changed second one and record
 * partial coverage. The fill after that reads neither: nothing is retired, and the producer abstains instead of reporting
 * a completion. A unit's end, a producer's outcome and the run's own state are read apart, and the run's history is read
 * through the route a reader uses.
 */
describe.skipIf(sandboxProblem !== undefined)('a product database whose sources the next fill cannot read', () => {
  const ALPHA = 'export const ALPHA = `CREATE TABLE alpha (id bigint PRIMARY KEY);`;';
  const ALPHA_CHANGED = 'export const ALPHA = `CREATE TABLE alpha (id bigint PRIMARY KEY, extra text);`;';
  const ALPHA_LATER = 'export const ALPHA = `CREATE TABLE alpha (id bigint PRIMARY KEY, extra text, later integer);`;';
  const OUTSIDE_STATIC_SCOPE = 'CREATE TABLE "${runtimeTable}" (id bigint);';
  const BETA = `export const BETA = \`CREATE TABLE beta (id bigint PRIMARY KEY); ${OUTSIDE_STATIC_SCOPE}\`;`;
  const BETA_CHANGED = `export const BETA = \`CREATE TABLE beta (id bigint PRIMARY KEY, note text); ${OUTSIDE_STATIC_SCOPE}\`;`;
  const BETA_LATER = 'export const BETA = `CREATE TABLE beta (id bigint PRIMARY KEY, note text, later integer);`;';
  /** The answer that carries no text: a file the host reads as binary. */
  const BINARY_ANSWER = '\u0000binary';
  /** The blob Git names for one text: the object the host's reader is asked for (src/knowledge/product-pinned-source.ts). */
  const gitBlob = (source: string) => createHash('sha1').update(`blob ${String(Buffer.byteLength(source))}\u0000`).update(source).digest('hex');

  let work: string;
  let folder: string;
  let product: KnowledgeProduct;
  let closeOwner: (() => Promise<void>) | undefined;
  /** The blobs whose text the host stops answering, by blob id: the refusal's own words, or the binary answer. */
  const unreadable = new Map<string, string>();

  /** One table as the graph holds it: its identity, its own values and the columns it declares. */
  interface TableRead {
    readonly name: string;
    readonly uid: string;
    readonly values: Readonly<Record<string, unknown>>;
    readonly columns: readonly { readonly name: string; readonly uid: string }[];
  }

  /** What one fill left: the run, the reader's outcomes, the graph's tables and the history a reader is served. */
  interface Filled {
    readonly state: string;
    readonly end: string | undefined;
    readonly outcome: string | undefined;
    readonly produced: number | undefined;
    readonly problems: number | undefined;
    readonly tables: readonly TableRead[];
    readonly historyStatus: number;
    readonly reason: string;
  }

  /**
   * Runs one fill of the product and waits for it to end, whether it ended done or failed: what the run itself answered
   * is read back from its record, never assumed from the fill's message.
   */
  async function fill(): Promise<string> {
    const started = await product.startFill({ agent: null });
    if (!('started' in started) || started.started !== true) throw new Error(`the fill did not start: ${JSON.stringify(started)}`);
    await product.settled();
    const state = product.fillState();
    if (state.state !== 'done' && state.state !== 'failed') throw new Error(`the fill did not finish: ${JSON.stringify(state)}`);
    return started.runId;
  }

  /** Reads one fill back: its outcomes, the graph's tables and the product's own fill history for that run. */
  async function readFilled(runId: string): Promise<Filled> {
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const run = await readRun(owner, runId);
      const producer = (await readProducerOutcomes(owner, { runId })).find((one) => one.plugin === 'db-schema' && one.kind === 'code.database');
      const read = readKinds(folder);
      if (!read.present) throw new Error('the fixture manifest is absent');
      const contract = graphContractOf(read.manifest);
      const reader = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, new Set([...contract.vertex.map((vertex) => vertex.name), ...contract.edge.map((edge) => edge.name)]), declaredKindReads(read.manifest), declaredEdgeReads(read.manifest), contract);
      const columns = await reader.list('code.column', { limit: 200 });
      const tables: TableRead[] = [];
      for (const row of (await reader.list('code.table', { limit: 100 })).rows) {
        const held: { readonly name: string; readonly uid: string }[] = [];
        for (const column of columns.rows) {
          const ends = await reader.edgesOf(column, 'code.column-table', 'out', 2);
          if (ends.rows.some((edge) => edge.other.uid === String(row.uid))) held.push({ name: String(column.properties['name']), uid: String(column.uid) });
        }
        tables.push({ name: String(row.properties['name']), uid: String(row.uid), values: row.properties, columns: held.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) });
      }
      const part = createKnowledgePart({ json: (status: number, body: unknown) => Response.json(body, { status }), refused: (status: number, error: unknown) => ({ response: Response.json({ error }, { status }) }), errorLog: () => undefined } as never, product, () => []);
      const response = (await operationRequest(part, new Request(`http://wiki.test/api/fill-runs/${encodeURIComponent(runId)}`))).response;
      const body = await response.json() as { run?: { outcomes?: readonly { plugin: string; kind: string; reason?: string }[] } };
      const listed = body.run?.outcomes?.find((one) => one.plugin === 'db-schema' && one.kind === 'code.database');
      return {
        state: String(run?.state),
        end: producer?.end,
        outcome: producer?.outcome,
        produced: producer?.produced,
        problems: producer?.problems,
        tables: tables.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
        historyStatus: response.status,
        reason: listed?.reason ?? '',
      };
    } finally { await owner.close(); }
  }

  const fills: Filled[] = [];

  beforeAll(async () => {
    const fileReads = await import('../src/plugin/file-reads.js');
    // The real reader is held before the module is replaced: the cases that are not about a broken read keep reading git
    // through it, and the intercept never calls itself. The intercept names the blob Git gives a text, so it decides by
    // the file the run asks for, never by a blob the test guessed from an earlier graph read.
    const realRead = fileReads.readBlobThroughPlugin;
    mock.module(new URL('../src/plugin/file-reads.js', import.meta.url).pathname, () => ({
      ...fileReads,
      readBlobThroughPlugin: async (read: Parameters<typeof realRead>[0], options?: Parameters<typeof realRead>[1]) => {
        const held = unreadable.get(read.blob);
        if (held === BINARY_ANSWER) return { text: '', lines: 0, bytes: 0, binary: true, complete: true, next: null };
        if (held !== undefined) throw new Error(held);
        return await realRead(read, options);
      },
    }));
    work = mkdtempSync(join(tmpdir(), 'madarch-db-schema-unread-fill-'));
    const draft = createDraft({ home: join(work, 'home'), name: 'schema-unread', gitEnv: gitEnv(IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(`the draft product was not made: ${JSON.stringify(draft)}`);
    folder = draft.folder;
    const code = join(folder, 'repos', 'app');
    mkdirSync(join(code, 'src'), { recursive: true });
    writeFileSync(join(code, 'src', 'alpha.ts'), ALPHA);
    writeFileSync(join(code, 'src', 'beta.ts'), BETA);
    useFixturePlugins(folder, ['disk', 'git', 'db-schema']);
    const kinds = parseDocument(readFolderManifestText(folder));
    kinds.addIn(['kinds', 'code.table', 'fields'], { name: 'source', type: 'json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' }, lineStart: { type: 'integer' }, lineEnd: { type: 'integer' } }, required: ['repository', 'path'], additionalProperties: false }, nullable: true, producers: ['person'] });
    writeFolderManifest(folder, kinds.toString());
    git(code, 'init', '--quiet', '--initial-branch=main');
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'Two sources, one table each');
    const manifest = join(folder, 'workspace.yaml');
    writeFileSync(manifest, manifestWithRepo(readFileSync(manifest, 'utf8'), { name: 'app', linked: true }));
    git(folder, 'add', '-A');
    git(folder, 'commit', '--quiet', '-m', 'Connect the code repository');
    closeOwner = await retainTestStorePreparationOwner();
    product = new KnowledgeProduct({ productFolder: folder, storeRoot: join(work, 'store') });

    // The first fill reads both sources: the graph holds both tables and the run says it read everything.
    fills.push(await readFilled(await fill()));

    // The next fill cannot read the first source and finds the second changed. The refusal is an OS error naming the
    // product's own absolute path, as the host writes one (src/plugin/file-reads.ts:92).
    const refusal = (name: string) => `EACCES: permission denied, open '${join(folder, 'repos', 'app', '.git', 'objects', 'ab', name)}'`;
    unreadable.set(gitBlob(ALPHA_CHANGED), refusal('alpha'));
    writeFileSync(join(code, 'src', 'alpha.ts'), ALPHA_CHANGED);
    writeFileSync(join(code, 'src', 'beta.ts'), BETA_CHANGED);
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'Both sources change');
    fills.push(await readFilled(await fill()));

    // The third fill reads neither source: one is refused, the other is answered as binary. Nothing is retired, and the
    // producer abstains rather than reporting a completion over no fact at all.
    unreadable.set(gitBlob(ALPHA_LATER), refusal('alpha-later'));
    unreadable.set(gitBlob(BETA_LATER), BINARY_ANSWER);
    writeFileSync(join(code, 'src', 'alpha.ts'), ALPHA_LATER);
    writeFileSync(join(code, 'src', 'beta.ts'), BETA_LATER);
    git(code, 'add', '-A');
    git(code, 'commit', '--quiet', '-m', 'Both sources change again');
    fills.push(await readFilled(await fill()));
  }, 600_000);

  afterAll(async () => {
    mock.restore();
    await product?.close();
    await closeOwner?.();
    rmSync(work, { recursive: true, force: true });
  });

  test('a partial read keeps the unread source\'s table and publishes the changed one', () => {
    const [first, second] = fills;
    if (first === undefined || second === undefined) throw new Error(`${import.meta.path}: the fills did not run`);
    // The first fill read everything: complete, no problem, both tables with the one column each declares.
    expect(first.state).toBe('succeeded');
    expect(first.end).toBe('complete');
    expect(first.problems).toBe(0);
    expect(first.tables.map((table) => [table.name, table.columns.map((column) => column.name)])).toEqual([['alpha', ['id']], ['beta', ['id']]]);
    // The second fill read one source: the first table keeps its identity, its values and its columns — the column the
    // unread file gained is never invented — and the second takes the column it gained.
    const before = first.tables.find((table) => table.name === 'alpha');
    const after = second.tables.find((table) => table.name === 'alpha');
    expect(after?.uid).toBe(before?.uid);
    expect(after?.values).toEqual(before?.values);
    expect(after?.columns).toEqual(before?.columns);
    expect(second.tables.find((table) => table.name === 'beta')?.columns.map((column) => column.name)).toEqual(['id', 'note']);
    // The unit's end, the producer's outcome and the run's state are three different answers, and each says its own.
    expect(second.end).toBe('partial');
    expect(second.problems).toBe(1);
    expect(second.produced).toBeGreaterThan(0);
    expect(second.outcome).toBe('completed');
    expect(second.state).toBe('succeeded');
    // The unread place is named by the history a reader is served: the repository, the relative path and the line, and
    // neither the host's absolute path nor its OS error.
    expect(second.historyStatus).toBe(200);
    expect(second.reason).toContain('app/src/alpha.ts:1');
    expect(second.reason).toContain("the host refused this file's text, so it was not read");
    expect(second.reason).not.toContain(folder);
    expect(second.reason).not.toContain('EACCES');
    expect(second.reason).not.toContain('permission denied');
  }, 300_000);

  test('a fill that reads none of its sources retires nothing and abstains instead of completing', () => {
    const [, second, third] = fills;
    if (second === undefined || third === undefined) throw new Error(`${import.meta.path}: the fills did not run`);
    // Both tables stand exactly as the second fill left them: a failed read never retires a fact.
    expect(third.tables.map((table) => [table.name, table.uid])).toEqual(second.tables.map((table) => [table.name, table.uid]));
    expect(third.tables.map((table) => [table.name, table.columns.map((column) => column.name)])).toEqual([['alpha', ['id']], ['beta', ['id', 'note']]]);
    expect(third.end).toBe('partial');
    expect(third.produced).toBe(0);
    expect(third.outcome).toBe('abstained');
    // The producer abstained, so the run that required it ends named for what it covered: the run's own state says
    // `completed_partial`, never a success over the sources it could not read, and this change does not move that.
    expect(third.state).toBe('completed_partial');
    expect(third.historyStatus).toBe(200);
    // Both boundaries are told apart in the reason, each with its own repository-relative place, and neither carries the
    // host's own words.
    expect(third.reason).toContain('app/src/alpha.ts:1');
    expect(third.reason).toContain('app/src/beta.ts:1');
    expect(third.reason).toContain("the host refused this file's text, so it was not read");
    expect(third.reason).toContain('the host returned this file as binary, so its text was not read');
    expect(third.reason).not.toContain(folder);
    expect(third.reason).not.toContain('EACCES');
  }, 300_000);
});

test('GraphQL serves a bounded retained file range after the source changes', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-db-snapshot-'));
  for (const file of STARTER_FILES) {
    const path = join(folder, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content);
  }
  const read = readKinds(folder);
  if (!read.present) throw new Error(`${folder}/madarch/catalog.yaml:1: fixture manifest is absent`);
  const contract = withManifestContract(graphContractOf(read.manifest));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const original = ['export const sql = `', 'CREATE TABLE old (id bigint);', '-- ' + 'x'.repeat(FILE_TEXT_MAX_BYTES - 7) + '😀tail', '`;', ''].join('\n');
    const digest = createHash('sha256').update(original).digest('hex');
    const current = 'export const sql = "CREATE TABLE new (id bigint);";\n';
    const gitBlob = (source: string) => createHash('sha1').update(`blob ${Buffer.byteLength(source)}\0`).update(source).digest('hex');
    const repository = { kind: 'code.repository', key: { name: 'app' } };
    const fileAt = (path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repository } });
    const oldFile = fileAt('src/schema.ts');
    const hiddenFile = fileAt('node_modules/fixture/hidden.ts');
    const snapshot = { kind: 'code.blob', key: { digest } };
    const about = { kind: 'code.blob-about', from: snapshot, to: oldFile };
    const database = { kind: 'code.database', key: { name: 'app' }, keyEdges: { 'code.database-repository': repository } };
    // The read that produced the fact was pinned at a commit, and the locator keeps it beside the place (ALX-3016).
    const commit = 'd1527d2c0f4f6e5e3e5d4c3b2a1908070605040302010f0e0d0c0b0a09080706';
    const table = { kind: 'code.table', key: { name: 'old' }, keyEdges: { 'code.table-database': database },
      values: { schema: 'public' }, evidence: [{ target: snapshot, locator: { path: 'src/schema.ts', lineStart: 2, lineEnd: 2, digest, commit } }] };
    const producer = { producer: 'fixture', producerVersion: '1' };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [repository, { ...oldFile, values: { blob: gitBlob(original) } }, hiddenFile, database, table,
          { ...snapshot, values: { content: original } }].map(vertex => ({ ...vertex, ...producer })),
        edges: [about, { ...about, to: hiddenFile }].map(edge => ({ ...edge, ...producer })),
        removals: [],
      });
    });
    const product = {
      manifest: read.manifest, folder, sourceProduct: { own: 'wiki', linked: ['app'] },
      readText: async (ask: { blob: string }) => {
        expect(ask.blob).toBe(gitBlob(current));
        return { text: current, from: 1, blob: ask.blob, lines: 1, bytes: Buffer.byteLength(current), binary: false, complete: true };
      },
    };
    const evidence = await executeGraphql(owner, product, { query: `{
      allCodeTable(where: { name: { _eq: "old" } }) { edges { node { origin schemaAssertions {
        evidence { targetUid locator target { details { name } } }
      } } } }
    }` });
    expect(evidence.body.errors).toBeUndefined();
    type Evidence = { targetUid: string; locator: { path: string; lineStart: number; lineEnd: number; commit: string }; target: { details: { name: string }[] } };
    const held = (evidence.body.data as { allCodeTable: { edges: { node: { origin: string | null; schemaAssertions: { evidence: Evidence[] }[] } }[] } }).allCodeTable.edges[0]!.node;
    const blob = held.schemaAssertions[0]!.evidence[0]!;
    expect(blob.locator).toMatchObject({ path: 'src/schema.ts', lineStart: 2, lineEnd: 2 });
    // The page's origin is the place a reader opens, never the 64-character digest the store keeps for the text
    // (ALX-3016): the locator names the file and the line, the seven characters of the commit it was read at, and the
    // digest stays for the fragment read alone.
    expect(held.origin).toBe('src/schema.ts:2 · d1527d2');

    // The current source has moved on and the old snapshot's support edge is historical.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...oldFile, ...producer, values: { blob: gitBlob(current) } }],
        removals: [], edgeRemovals: [{ ...about, ...producer }],
      });
    });
    const answer = await executeGraphql(owner, product, {
      query: `query ($snapshot: ID!, $missing: ID!, $path: String!, $from: Int!, $to: Int!) {
        current: source(repository: "app", path: "src/schema.ts") { text }
        original: source(repository: "app", path: $path, evidenceTarget: $snapshot, from: $from, to: $to) { text blob from moved }
        bounded: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, from: 3, to: 3) { text complete next { line column } }
        inverted: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, from: 3, to: 2) { text }
        missing: source(repository: "app", path: "src/schema.ts", evidenceTarget: $missing, from: 2, to: 2) { text }
        excluded: source(repository: "app", path: "node_modules/fixture/hidden.ts", evidenceTarget: $snapshot, from: 2, to: 2) { text }
        unrelated: source(repository: "app", path: "src/another.ts", evidenceTarget: $snapshot, from: 2, to: 2) { text }
        inaccessible: source(repository: "other", path: "src/schema.ts", evidenceTarget: $snapshot, from: 2, to: 2, context: 1) { text }
      }`, variables: { snapshot: blob.targetUid, missing: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        path: blob.locator.path, from: blob.locator.lineStart, to: blob.locator.lineEnd },
    });
    expect(answer.body.errors).toBeUndefined();
    expect(answer.body.data).toMatchObject({
      current: { text: current },
      original: { text: 'CREATE TABLE old (id bigint);\n', blob: digest, from: 2, moved: null },
      bounded: { complete: false, next: { line: 3, column: FILE_TEXT_MAX_BYTES - 1 } },
      inverted: null, missing: null, excluded: null, unrelated: null, inaccessible: null,
    });
    const data = answer.body.data as { bounded: { text: string } };
    expect(Buffer.byteLength(data.bounded.text)).toBe(FILE_TEXT_MAX_BYTES);
    expect(data.bounded.text.endsWith('😀')).toBe(true);
    expect(blob.target.details.map(detail => detail.name)).toEqual(['digest']);
    const raw = await executeGraphql(owner, product, { query: '{ allCodeBlob { edges { node { content } } } }' });
    expect(raw.body.errors?.[0]?.extensions?.code).toBe('SCHEMA_INVALID');
  } finally {
    await owner.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

describe.skipIf(sandboxProblem !== undefined)('db-schema output in the table page index columns cell', () => {
  for (const width of [1, 11]) test(`all ${width} index columns reach the page cell through the declared edge`, async () => {
    const work = mkdtempSync(join(tmpdir(), 'madarch-index-page-'));
    const folder = join(work, 'product');
    const names = width === 1 ? ['parent_id'] : ['zeta', 'alpha', 'mid', 'beta', 'theta', 'delta', 'omega', 'eta', 'gamma', 'iota', 'epsilon'];
    const source = width === 1 ? SOURCE : `export const sql = \`CREATE TABLE child (${names.map(name => `${name} bigint`).join(', ')}); CREATE INDEX child_parent ON child USING btree (${names.join(', ')});\`;`;
    for (const file of STARTER_FILES) {
      const path = join(folder, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.bytes ?? file.content);
    }
    const read = readKinds(folder);
    if (!read.present) throw new Error(`${folder}/madarch/catalog.yaml:1: fixture manifest is absent`);
    expect(read.manifest.findings).toEqual([]);
    const contract = withManifestContract(graphContractOf(read.manifest));
    const owner = await createTestDatabaseOwner({ graphContract: contract });
    const operations: FactsOperation[] = [];
    const pluginFolder = join(PLUGINS, 'plugins/db-schema');
    const closure = closureOf(pluginFolder);
    const repository = { kind: 'code.repository', key: { name: 'app' } };
    const file = { kind: 'code.file', key: { path: 'src/schema.ts' }, keyEdges: { 'code.file-repository': repository } };
    const host = new PluginHost({
      operations: { async apply(_unitId, _key, operation) { operations.push(operation as FactsOperation); return 1; } },
      pluginFolder, closure, repository: folder, workRoot: join(work, 'host'),
      trust: 'production', releaseHashes: [closure.hash],
      ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
      graph: {
        ownFacts: async () => ({ vertices: [], edges: [] }),
        files: async () => [file],
        value: async (_kind, _key, field) => field === 'blob' ? 'source-blob' : null,
      },
      readBlob: async () => ({ text: source, lines: source.split('\n').length, bytes: source.length, binary: false }),
    });
    const session = await host.open();
    try {
      const outcome = await session.runUnit({ unitId: 'index-page', kind: 'code.database', key: {}, inputs: { patterns: ['src/*.ts'] } });
      if (outcome.state !== 'extracted') throw new Error(JSON.stringify(outcome));
      const vertices = operations.flatMap(operation => operation.vertices ?? []);
      const edges = operations.flatMap(operation => operation.edges ?? []);
      // Assert the producer/catalogue boundary before publication, rather than accepting an empty cell.
      expect(edges.filter(edge => edge.from.kind === 'code.index').map(edge => edge.kind)).toEqual(names.map(() => 'code.index-columns'));
      const evidence = (value: PluginEvidence | undefined) => value === undefined ? [] : [{
        target: value.target, locator: { path: value.path, lineStart: value.lineStart, lineEnd: value.lineEnd },
      }];
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, contract);
        await publishGraphDrafts(tx, contract, {
          vertices: [repository, file, ...vertices].map(vertex => ({ ...vertex, evidence: evidence('evidence' in vertex ? vertex.evidence : undefined), producer: 'db-schema', producerVersion: '1' })),
          edges: edges.map(edge => ({ ...edge, evidence: evidence(edge.evidence), producer: 'db-schema', producerVersion: '1' })),
          removals: [],
        }, 1, { author: 'db-schema@1' });
      });
      const reader = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined,
        new Set(contract.vertex.map(vertex => vertex.name)), declaredKindReads(read.manifest), declaredEdgeReads(read.manifest), contract);
      const table = (await reader.list('code.table', { limit: 100 })).rows.find(row => row.properties['name'] === 'child');
      expect(table).toBeDefined();
      const bootstrap: Bootstrap = {
        structureRevision: 'fixture', home: null, catalogueTemplate: 'entity',
        templates: ['entity', 'code-table'].map(name => ({ name, body: readFileSync(join(PLUGINS, 'catalog/templates/pages', `${name}.yaml`), 'utf8') })),
        recordTemplates: [{ kind: 'code.table', template: 'code-table' }], ownTemplates: [], roles: [], roleLeads: [],
      };
      const page = composePage(bootstrap, { kind: 'code.table', id: table!.uid });
      expect(page.findings).toEqual([]);
      const answer = await executeGraphql(owner, { manifest: read.manifest, folder }, { query: page.operation, variables: page.variables });
      const body = answer.body as MessageBody;
      expect(body.errors).toBeUndefined();
      const data = splitResponse(page, body.data as Record<string, unknown> | undefined);
      const indexes = data['indexes'] as { edges: { node: { name: string; columns: { edges: { node: { node: { label: string } } }[]; totalCount: number; pageInfo: { hasNextPage: boolean } } } }[] };
      const index = indexes.edges.find(edge => edge.node.name === 'child_parent')?.node;
      expect(index).toBeDefined();
      const cell = page.sections.find(section => section.id === 'indexes')?.params['columns'] as { path: string; format?: string }[];
      // The index's columns are chips in the compact data dictionary of the accepted redesign (ALX-2609, package C),
      // while the binding this case guards is unchanged: every column reaches the cell through the declared edge.
      expect(cell.find(column => column.path === 'node.columns')?.format).toBe('chips');
      expect(index!.columns.edges.map(edge => edge.node.node.label)).toEqual(names);
      expect(index!.columns.totalCount).toBe(width);
      expect(index!.columns.pageInfo.hasNextPage).toBe(false);
    } finally {
      await session.close();
      await owner.close();
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
