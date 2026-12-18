/**
 * The imports plugin end to end (decision 0035, items 3, 7, 8, 11, 15 and 24; task madarch-o0eq.6): the plugin reads the
 * graph's TypeScript files and the host publishes `code.imports` between two files and `code.imports-package` from a file
 * to the package entity the inventory turn creates. Each edge repeats, told apart by the line and column of its import, and
 * carries the specifier as written, the kind of import and the imported names.
 *
 * The fetch case runs the plugin in the sandbox with a source it holds; the fill case runs a product's own fill over a
 * fixture repository with the static plugins disk, git and imports and no agent, and reads the edges the graph holds.
 */
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { createDraft } from '../src/product/draft.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { closureOf } from '../src/plugin/closure.js';
import type {FactsOperation} from '../src/plugin-sdk.js';
import { PluginHost } from '../src/plugin/host.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { gitEnv } from './git-env.js';
import { matchesAny, readKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createTestDatabaseOwner } from './test-database.js';
import {readKindAssertions} from '../src/graph/records.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';

const IDENTITY = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
const PLUGINS = fileURLToPath(new URL('..', import.meta.url));

/** The fixture's files: one user per import form, its targets, a path alias and a package. */
const FILES: Record<string, string> = {
  'glossary.md': '- **Graph** — A model.\n',
  // The alias is declared by a base config under another name: the plugin must fetch that text from the graph, because
  // the files it reads up front are only the sources and the `tsconfig*.json`/`package.json` ones.
  'tsconfig.json': `{ "extends": ["./config/base.json"] }`,
  'config/base.json': `{ "compilerOptions": { "baseUrl": "..", "paths": { "@app/*": ["src/*"] } } }`,
  'src/graph/write.ts': "import { read } from './read.js';\nimport type { Shape } from '../shape.js';\nimport { helper } from '@app/helper.js';\nimport pg from 'pg';\n",
  'src/edges.ts': "import { write } from './graph/write.js';\n",
  'src/graph/read.ts': 'export const read = 1;\n',
  'src/shape.ts': 'export type Shape = { id: number };\n',
  'src/helper.ts': 'export const helper = 1;\n',
  'src/dangling.ts': "import './nope.js';\n",
  // A file no parser accepts: its place is reported and the other files' imports still stand.
  'src/broken.ts': 'export const broken = ;\n',
  'fixtures/templates/source.ts': '// @@ since first\nexport const version = 1;\n// @@ end\nexport const = ;\n',
};

/** The reason this machine cannot run a plugin, when it cannot: the cases that need one are skipped with it. */
const sandboxProblem: string | undefined = await (async (): Promise<string | undefined> => {
  if (process.env['MADARCH_PLUGIN_SANDBOX'] === 'off') return undefined;
  const parent = cgroupParent();
  const delegation = checkCgroupDelegation(parent);
  if (delegation !== undefined) return delegation.message;
  const problem = await sandboxSetupProblem({ cgroupParent: parent });
  return problem?.message;
})();

/** Whether the fake host answers no text for the file the unread-content case asks for. */
let broken = false;
const diskDigests = new Set(Object.values(FILES).map(text => createHash('sha256').update(text).digest('hex')));

describe.skipIf(sandboxProblem !== undefined)('the imports plugin on a source the host holds', () => {
  let work: string;
  const operations:FactsOperation[]=[];
  let session: Awaited<ReturnType<PluginHost['open']>>;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'madarch-imports-unit-'));
    const closure = closureOf(join(PLUGINS, 'plugins', 'imports'));
    const host = new PluginHost({
      operations:{async apply(_unitId,_key,operation){operations.push(operation as FactsOperation);return 1;}},
      pluginFolder: join(PLUGINS, 'plugins', 'imports'),
      closure,
      repository: work,
      workRoot: mkdtempSync(join(tmpdir(), 'madarch-imports-host-')),
      trust: 'production',
      releaseHashes: [closure.hash],
      ...(cgroupParent() === undefined ? {} : { cgroupParent: cgroupParent() }),
      graph: {
        // The plugin reconciles what it produced before (decision 0039): the host answers the unit's own facts, none here.
        ownFacts: async ({ unitId }) => ({
          vertices: /unread|selection/u.test(unitId) ? [{ kind: 'code.package', key: { ecosystem: 'node', name: 'keep-me' } }] : [],
          edges: [],
        }),
        files: async (pattern, _snapshot, paths) => [...Object.keys(FILES), 'src/absent.ts'].filter(path => !path.startsWith('fixtures/templates/') && matchesAny([pattern], path) && (paths === undefined || paths.includes(path))).map((path) => ({ kind: 'code.file', key: { path }, keyEdges:{'code.file-repository':{kind:'code.repository',key:{name:'app'}}} })),
        value: async (_kind, key, field) => {
          if (field === 'blob') return `blob-${String(key['path'])}`;
          return field === 'digest' && diskDigests.has(String(key['digest'])) ? key['digest'] : null;
        },
      },
      // The one blob read (decision 0038): the graph names the blob, and the host answers its text — or cannot answer it,
      // which is the case one test names.
      readBlob: async (ask) => {
        const path = String(ask.blob).replace(/^blob-/u, '');
        if (path === 'src/absent.ts' && broken) throw new Error(`the host holds no text for ${path}`);
        const text = path === 'src/absent.ts' ? 'export const absent = 1;\n' : (FILES[path] ?? '');
        return { text, lines: text.split('\n').length, bytes: text.length, binary: false };
      },
    });
    session = await host.open();
  }, 120_000);
  afterAll(async () => { await session?.close(); rmSync(work, { recursive: true, force: true }); });

  test('package and file turns publish distinct facts and reuse immutable evidence', async () => {
    operations.length = 0;
    const packages = await session.runUnit({ unitId: 'imports-code.package', kind: 'code.package', key: {}, inputs: {} });
    if (packages.state !== 'extracted') throw new Error(packages.cause.message);
    const digest = createHash('sha256').update(FILES['src/graph/write.ts']!).digest('hex');
    const source = { kind: 'code.file', key: { path: 'src/graph/write.ts' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } };
    const evidence = { target: { kind: 'code.blob', key: { digest } }, source, path: 'src/graph/write.ts', lineStart: 4, lineEnd: 4, digest };
    expect(operations.flatMap(operation => operation.vertices ?? [])).toEqual([
      { kind: 'code.package', key: { ecosystem: 'node', name: 'pg' }, evidence },
    ]);
    expect(operations.flatMap(operation => operation.edges ?? [])).toEqual([]);

    operations.length = 0;
    const edges = await session.runUnit({
      unitId: 'imports-code.file', kind: 'code.file', key: {},
      inputs: { keys: [{ path: 'src/graph/write.ts' }] },
    });
    if (edges.state !== 'extracted') throw new Error(edges.cause.message);
    expect(edges.result.problems).toEqual([]);
    expect(operations.flatMap(operation => operation.vertices ?? [])).toEqual([]);
    const facts = operations.flatMap(operation => operation.edges ?? []);
    expect(facts.map(edge => [edge.kind, edge.from.key['path'], edge.discriminator, edge.to.key['path'] ?? edge.to.key['name'], edge.values?.['specifier']]).sort()).toEqual([
      ['code.imports', 'src/graph/write.ts', '1:1', 'src/graph/read.ts', './read.js'],
      ['code.imports', 'src/graph/write.ts', '2:1', 'src/shape.ts', '../shape.js'],
      ['code.imports', 'src/graph/write.ts', '3:1', 'src/helper.ts', '@app/helper.js'],
      ['code.imports-package', 'src/graph/write.ts', '4:1', 'pg', 'pg'],
    ].sort());
    expect(facts.find(edge => edge.discriminator === '1:1')?.evidence).toMatchObject({ ...evidence, lineStart: 1, lineEnd: 1 });
  }, 120_000);

  test('a file the host did not answer leaves the package reconciliation incomplete', async () => {
    broken = true;
    try {
      operations.length = 0;
      const outcome = await session.runUnit({ unitId: 'imports-unread', kind: 'code.package', key: {}, inputs: {} });
      if (outcome.state !== 'extracted') throw new Error(outcome.cause.message);
      expect(outcome.result.problems).toContainEqual({
        repository: 'app', path: 'src/absent.ts', line: 1,
        message: expect.stringContaining('SOURCE_UNAVAILABLE at /blob'),
      });
      expect(outcome.result.end.state).toBe('partial');
      expect(operations.flatMap(operation => operation.vertices ?? []).map(vertex => vertex.key['name'])).toEqual(['pg']);
      expect(operations.flatMap(operation => operation.removals ?? [])).toEqual([]);
    } finally { broken = false; }
    operations.length = 0;
    const selective = await session.runUnit({
      unitId: 'imports-selection', kind: 'code.package', key: {}, inputs: { paths: ['src/graph/write.ts'] },
    });
    if (selective.state !== 'extracted') throw new Error(selective.cause.message);
    expect(selective.result.end.state).toBe('partial');
    expect(operations.flatMap(operation => operation.removals ?? [])).toEqual([]);
  }, 120_000);

});

describe.skipIf(sandboxProblem !== undefined)('a product repository filled with the static plugins and no agent', () => {
  let work: string;
  let folder: string;
  let product: KnowledgeProduct;
  let latestRun: string;
  let closeOwner: (() => Promise<void>) | undefined;

  /** The code.store rows the fill published: every import edge with its place and the two files it joins. */
  async function importEdges(): Promise<{ kind: string; discriminator: string; place: string; specifier: string; form: string; from: string; to: string; repository: string }[]> {
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const kinds = readKinds(folder);
      if (!kinds.present) throw new Error('the fixture manifest is absent');
      const contract = graphContractOf(kinds.manifest);
      const imports = contract.edge.find((edge) => edge.name === 'code.imports')!;
      const packages = contract.edge.find((edge) => edge.name === 'code.imports-package')!;
      const read=async(edge:typeof imports,packageEdge:boolean)=>await owner.run(async tx=>{
        const assertions=await readKindAssertions(tx,'edge',edge.name,['place','specifier','form'],{contract});
        const nodes=await tx.query<{id:number;key:Record<string,string>}>('SELECT id,key FROM node');
        const keys = new Map(nodes.rows.map(node => [Number(node.id), node.key]));
        const parents = await readKindAssertions(tx, 'edge', 'code.file-repository', [], { contract });
        const repositories = new Map(parents.map(parent => [parent.from!, keys.get(parent.to!)?.['name']]));

        return assertions.sort((a,b)=>(a.discriminator??'')<(b.discriminator??'')?-1:1).map(row=>({kind:edge.name,discriminator:row.discriminator!,place:String(row.values['place']),specifier:String(row.values['specifier']),form:String(row.values['form']),from:String(keys.get(row.from!)?.['path']),to:String(keys.get(row.to!)?.[packageEdge?'name':'path']),repository: String(repositories.get(row.from!))}));
      });
      return [...(await read(imports, false)), ...(await read(packages, true))];
    } finally { await owner.close(); }
  }

  function commitCode(code: string, message: string): void {
    execFileSync('git', ['add', '-A'], { cwd: code, env: gitEnv(IDENTITY) });
    execFileSync('git', ['commit', '--quiet', '-m', message], { cwd: code, env: gitEnv(IDENTITY) });
  }

  async function fill(): Promise<void> {
    const started = await product.startFill();
    if (!('started' in started) || started.started !== true) throw new Error(`the fill did not start: ${JSON.stringify(started)}`);
    latestRun = started.runId;
    await product.settled();
    const state = product.fillState();
    if (state.state !== 'done') throw new Error(`the fill did not finish: ${JSON.stringify(state)}`);
  }

  async function catalogueFacts() {
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const kinds = readKinds(folder);
      if (!kinds.present) throw new Error('the fixture catalogue is absent');
      const contract = graphContractOf(kinds.manifest);
      const inventory = (await readProducerOutcomes(owner, { runId: latestRun })).find(outcome => outcome.plugin === 'imports' && outcome.kind === 'code.package');
      return await owner.run(async tx => {
        const packages = await readKindAssertions(tx, 'vertex', 'code.package', [], { contract });
        const usages = await readKindAssertions(tx, 'edge', 'doc.term-usage', ['line_start', 'line_end', 'count'], { contract });
        const files = await readKindAssertions(tx, 'vertex', 'code.file', [], { contract });
        const sources = await readKindAssertions(tx, 'vertex', 'plugin', ['label'], { contract });
        const names = new Map(sources.map(source => [source.uid, source.values['label']]));
        const paths = new Map(files.map(file => [file.id, file.key['path']]));
        return {
          inventory,
          packages: packages.map(record => record.key['name']),
          usages: usages.map(record => ({
            path: paths.get(record.to!), line: record.values['line_start'], end: record.values['line_end'], count: record.values['count'],
          })).sort((a, b) => String(a.path) < String(b.path) ? -1 : 1),
          fileSources: [...new Set(files.flatMap(file => file.activeSources.map(uid => names.get(uid))))],
        };
      });
    } finally { await owner.close(); }
  }

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'madarch-imports-path-'));
    const draft = createDraft({ home: join(work, 'home'), name: 'imports-shop', template: 'extracted-glossary', gitEnv: gitEnv(IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(`the draft product was not made: ${JSON.stringify(draft)}`);
    folder = draft.folder;
    const source = join(work, 'app-source');
    const code = join(folder, 'repos', 'app');
    for (const [path, text] of Object.entries(FILES)) {
      mkdirSync(join(source, path.slice(0, path.lastIndexOf('/'))), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: source, env: gitEnv(IDENTITY) });
    commitCode(source, 'First commit');
    // The linked checkout's .git file points outside its folder. A sandbox with only that checkout bound at /repo
    // cannot follow it, while the fill's isolated pinned object store contains the blobs for both ordinary plugins.
    mkdirSync(join(folder, 'repos'), { recursive: true });
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'app', code], { cwd: source, env: gitEnv(IDENTITY) });
    const tools = join(folder, 'repos', 'tools');
    mkdirSync(join(tools, 'src', 'graph'), { recursive: true });
    // The two paths exceed the import weight budget together; the two repositories sharing one path stay paired.
    const padding = `// ${'x'.repeat(265 * 1024)}\n`;
    writeFileSync(join(tools, 'src', 'graph', 'write.ts'), "// Graph and Graph\nimport 'pg';\n" + padding);
    writeFileSync(join(tools, 'src', 'old-only.ts'), "// Graph, Graph, Graph\nimport 'pg';\n" + padding);
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: tools, env: gitEnv(IDENTITY) });
    commitCode(tools, 'Add the tool entry point');
    useFixturePlugins(folder, ['disk', 'git', 'glossary', 'imports']);
    const fileKindPath = join(folder, 'madarch/kinds/code/structure/code.file.yaml');
    const fileKind = parseDocument(readFileSync(fileKindPath, 'utf8'));
    fileKind.addIn(['exclude'], 'fixtures/templates/**');
    writeFileSync(fileKindPath, fileKind.toString());
    // History links retain their endpoints. This catalogue tests the lifetime of live source relations.
    const cataloguePath = join(folder, 'madarch/catalog.yaml');
    const catalogue = parseDocument(readFileSync(cataloguePath, 'utf8'));
    const edges = catalogue.toJS().edges as { name: string }[];
    catalogue.set('edges', edges.filter(edge => !['code.file-added-in', 'code.file-removed-in', 'code.touched'].includes(edge.name)));
    catalogue.deleteIn(['semantic-bindings', 'commit', 'edges', 'touched']);
    writeFileSync(cataloguePath, catalogue.toString());
    const manifest = join(folder, 'workspace.yaml');
    const app = manifestWithRepo(readFileSync(manifest, 'utf8'), { name: 'app', linked: true });
    writeFileSync(manifest, manifestWithRepo(app, { name: 'tools', linked: true }));
    execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(IDENTITY) });
    execFileSync('git', ['commit', '--quiet', '-m', 'Connect the code repository'], { cwd: folder, env: gitEnv(IDENTITY) });
    closeOwner = await retainTestStorePreparationOwner();
    product = new KnowledgeProduct({ productFolder: folder, storeRoot: join(work, 'store') });
    await fill();
  }, 600_000);

  afterAll(async () => {
    await product?.close();
    await closeOwner?.();
    rmSync(work, { recursive: true, force: true });
  });

  test('the graph holds the imports of src/graph/write.ts and the files that import it, with their places', async () => {
    const edges = (await importEdges()).filter((edge) => edge.repository === 'app');
    const imports = edges.filter((edge) => edge.kind === 'code.imports' && edge.from === 'src/graph/write.ts').map((edge) => [edge.place, edge.to, edge.specifier, edge.form]);
    expect(imports.sort()).toEqual([
      ['1:1', 'src/graph/read.ts', './read.js', 'static'],
      ['2:1', 'src/shape.ts', '../shape.js', 'type'],
      ['3:1', 'src/helper.ts', '@app/helper.js', 'static'],
    ]);
    const importers = edges.filter((edge) => edge.kind === 'code.imports' && edge.to === 'src/graph/write.ts').map((edge) => [edge.from, edge.place, edge.specifier]);
    expect(importers).toEqual([['src/edges.ts', '1:1', './graph/write.js']]);
    const packages = edges.filter((edge) => edge.kind === 'code.imports-package' && edge.from === 'src/graph/write.ts').map((edge) => [edge.place, edge.to, edge.specifier]);
    expect(packages).toEqual([['4:1', 'pg', 'pg']]);
  }, 300_000);

  test('0039.1: a missing import target never creates an edge or placeholder vertex',async()=>{
    const edges=await importEdges();
    expect(edges.filter(edge=>edge.kind==='code.imports'&&edge.from==='src/dangling.ts')).toEqual([]);
    const owner=await createTestDatabaseOwner({store:storeDatabasePath(productStoreFolder(folder,join(work,'store'))),graphContract:withManifestContract(await readPinnedGraphContract(folder))});
    try{
      const absent=await owner.run(tx=>tx.query("SELECT n.uid FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='code.file' AND n.key->>'path'='src/nope.js'"));
      expect(absent.rows).toEqual([]);
    }finally{await owner.close();}
  },300000);

  test('the unparseable file and unresolved import retain their locations in the leaf outcome', async () => {
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(folder, join(work, 'store'))),
      graphContract: withManifestContract(await readPinnedGraphContract(folder)),
    });
    try {
      const outcomes = await readProducerOutcomes(owner, {});
      const imports = outcomes.find((outcome) => outcome.plugin === 'imports' && outcome.kind === 'code.file' && outcome.reason?.includes('src/broken.ts'));
      expect(imports?.outcome).toBe('completed');
      expect(imports?.reason).toContain('2 places could not be read:');
      expect(imports?.reason).toContain('app/src/broken.ts:1:23 the parser refused the file: Unexpected token (1:22)');
      expect(imports?.reason).toContain('app/src/dangling.ts:1:1 the relative specifier "./nope.js" resolves to no file of the repository');
    } finally { await owner.close(); }
  }, 300_000);
  test('same-path files and shared packages retain their own identities through clean retirement', async () => {
    const packageEdges = async () => (await importEdges()).filter(edge => edge.kind === 'code.imports-package');
    expect((await packageEdges()).map(edge => [edge.repository, edge.from, edge.to]).sort()).toEqual([
      ['app', 'src/graph/write.ts', 'pg'], ['tools', 'src/graph/write.ts', 'pg'], ['tools', 'src/old-only.ts', 'pg'],
    ]);
    const initial = await catalogueFacts();
    expect(initial.inventory).toMatchObject({ end: 'partial', problems: 1 });
    expect(initial.packages).toContain('pg');
    expect(initial.usages).toEqual([
      { path: 'src/edges.ts', line: 1, end: 1, count: 1 },
      { path: 'src/graph/write.ts', line: 1, end: 1, count: 2 },
      { path: 'src/old-only.ts', line: 1, end: 1, count: 3 },
    ]);
    const graph = await product.graphql({ query: `{
      entityByKey(kind: "doc.term", key: {name: "Graph"}) {
        ... on KindDocTerm {
          docTermUsage(first: 10) {
            totalCount
            edges { node { lineStart lineEnd count node { ... on KindCodeFile { path } } } }
          }
        }
      }
    }` });
    expect(graph.body.errors).toBeUndefined();
    expect(graph.body.data).toMatchObject({ entityByKey: { docTermUsage: {
      totalCount: 3,
      edges: expect.arrayContaining(initial.usages.map(({ path, line, end, count }) =>
        ({ node: { lineStart: line, lineEnd: end, count, node: { path } } }))),
    } } });
    expect(initial.fileSources).toContain('disk');
    expect(initial.fileSources).not.toContain('imports');
    expect(initial.fileSources).not.toContain('glossary');

    const app = join(folder, 'repos', 'app');
    const tools = join(folder, 'repos', 'tools');
    writeFileSync(join(app, 'src/broken.ts'), 'export {};\n');
    writeFileSync(join(app, 'src/dangling.ts'), 'export {};\n');
    commitCode(app, 'Clean the application inputs');
    rmSync(join(tools, 'src/graph/write.ts'));
    rmSync(join(tools, 'src/old-only.ts'));
    writeFileSync(join(tools, 'README.md'), '# Tools\n');
    commitCode(tools, 'Remove the tool entry point');
    await fill();
    expect((await packageEdges()).map(edge => edge.repository)).toEqual(['app']);
    const one = await catalogueFacts();
    expect(one.inventory).toMatchObject({ end: 'complete', problems: 0 });
    expect(one.packages).toContain('pg');
    expect(one.usages).toEqual([{ path: 'src/edges.ts', line: 1, end: 1, count: 1 }]);

    writeFileSync(join(app, 'src/graph/write.ts'), FILES['src/graph/write.ts']!.replace("import pg from 'pg';\n", ''));
    commitCode(app, 'Remove the final package use');
    await fill();
    expect(await packageEdges()).toEqual([]);
    const retired = await catalogueFacts();
    expect(retired.inventory).toMatchObject({ end: 'complete', problems: 0 });
    expect(retired.packages).not.toContain('pg');
  }, 300_000);

});
