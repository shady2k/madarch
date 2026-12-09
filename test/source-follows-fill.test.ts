/**
 * A source read follows a fill another process published (decision 0036, section 8: `/api/source` answers the text of the
 * filled commit). The api instance may have answered before the fill landed; the text it reads is the store's, so the
 * commit it reports and the kinds it reads must be the store's too — the follow step the old page context ran.
 */
import { parse, stringify } from 'yaml';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { createTestDatabaseOwner } from './test-database.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { FILE_TEXT_MAX_BYTES } from '../src/knowledge/file-text-shape.js';
import { closureOf } from '../src/plugin/closure.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { afterAll, beforeAll, expect, test, spyOn } from 'bun:test';
import { Client } from 'pg';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { fillInProcess } from './fill-inline.js';
import { activateTestProduct, startPreparedServer, retainTestStorePreparationOwner } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY, makeProduct } from './knowledge-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { composePage } from '../src/page-contract/compose.js';
import { startFileTextServer } from './file-text-server.js';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { agentSourceReads } from '../src/plugin/agent-source.js';
import { CODE_REPOSITORY_FORM } from '../src/fill/facts.js';

/** The host hands the plugin the git tool it resolved; a test that serves reads does the same. */
process.env['MADARCH_TOOL_GIT'] = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

/** The source-text kind the fixture declares: a file's text at the commit a fill recorded. */
const SOURCE_KIND = `id: fixture.source
purpose: history
audience: [developer, architect]
definition: A source text is the text of one repository file at the commit the fill recorded.
sources:
- https://git-scm.com/docs/git-show
acquisition:
- conversation
relation-constraints:
  out: []
  in: []
template-policy: page
source: graph
fields:
- name: path
  type: text
  producers:
  - person
- name: blob
  type: text
  producers:
  - person
- name: variant
  type: text
  producers:
  - person
key:
- path
- variant
key-edges:
- role: source-repository
  edge: source-repository
  side: from
labels:
  en:
    one: Source text
    many: Source texts
  ru:
    one: Исходный текст
    many: Исходные тексты
description:
  en: A source text is the text of one file of a repository at the commit a fill recorded, kept so a reader opens it without the repository.
  ru: Исходный текст — текст одного файла репозитория на коммите, который записал проход, чтобы читатель открыл его без репозитория.
`;

const env = gitEnv(SAMPLE_IDENTITY);
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

let work = '';
let home = '';
let folder = '';
let repository = '';
let closeOwner: (() => Promise<void>) | undefined;
let files: Awaited<ReturnType<typeof startFileTextServer>> | undefined;
let readOwner: DatabaseOwner | undefined;
let fillBudget: { statements: number; transactions: number };

/** The commit a repository stands at now. */
const headOf = (): string => git(repository, 'rev-parse', 'HEAD');
/** The blob of one file at the repository's head. */
const blobOf = (path: string): string => git(repository, 'rev-parse', `HEAD:${path}`);

/** One file's blob, as a fill states it: the text of a file is read by the blob the graph names (decision 0037). */
async function publishBlob(path: string, blob: string, previousCommit?: string, target = { repo: 'code', variant: 'primary' }): Promise<void> {
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture manifest is absent');
  const contract = graphContractOf(read.manifest);
  const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))), connectOnly: true });
  try {
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      const parent = { kind: 'code.repository', key: { name: target.repo } };
      const source = { kind: 'fixture-text', key: { path, variant: target.variant }, keyEdges: { 'source-repository': parent } };
      const revision = { kind: 'code.commit', key: { hash: git(join(folder, 'repos', target.repo), 'rev-parse', 'HEAD') } };
      const provenance = { producer: 'fixture', producerVersion: '1' };
      await publishGraphDrafts(tx, contract, { vertices: [{ ...parent, ...provenance }, { ...source, ...provenance, values: { blob } }, { ...revision, ...provenance }], removals: [], edges: [
        { kind: 'source-repository', from: source, to: parent, ...provenance },
        { kind: 'source-commit', from: source, to: revision, ...provenance },
      ], edgeRemovals: previousCommit === undefined ? [] : [
        { kind: 'source-commit', from: source, to: { kind: 'code.commit', key: { hash: previousCommit } }, producer: provenance.producer },
      ] });
    });
  } finally { await owner.close(); }
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'madarch-source-follow-'));
  home = join(work, 'products');
  repository = join(work, 'code');
  mkdirSync(join(repository, 'src'), { recursive: true });
  git(repository, 'init', '-q', '-b', 'main');
  writeFileSync(join(repository, 'src', 'a.ts'), 'export const a = 1;\n');
  mkdirSync(join(repository, 'local-only'));
  writeFileSync(join(repository, 'local-only', 'hidden.ts'), 'export {};\n');
  symlinkSync('src/a.ts', join(repository, 'link.ts'));
  git(repository, 'add', '-A');
  git(repository, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},module`);
  git(repository, 'commit', '-qm', 'first');
  folder = makeProduct(home, 'code', repository, 'code');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'src/a.ts'), 'export const product = 1;\n');
  mkdirSync(join(folder, 'node_modules/fixture'), { recursive: true });
  writeFileSync(join(folder, 'node_modules/fixture/hidden.ts'), 'export {};\n');
  git(folder, 'add', '-f', 'node_modules/fixture/hidden.ts');
  // The fixture declares its own source role and graph relationships; no field name selects it.
  mkdirSync(join(folder, 'madarch/kinds/common/attachment'), { recursive: true });
  writeFileSync(join(folder, 'madarch/kinds/common/attachment/fixture-text.yaml'), SOURCE_KIND);
  const declaration = parse(readFolderManifestText(folder));
  declaration.kinds['code.file'].exclude.push('local-only/**');
  declaration['semantic-bindings'].source = { kind: 'fixture-text', fields: { path: 'path', blob: 'blob' }, edges: {
    repository: { kind: 'source-repository', direction: 'from' }, commit: { kind: 'source-commit', direction: 'from' },
  } };
  for (const [name, target, required] of [['source-repository', 'code.repository', true], ['source-commit', 'code.commit', false]] as const) {
    declaration.edges.push({ name, from: ['fixture-text'], to: [target], cardinality: { from: { min: required ? 1 : 0, max: 1 }, to: { min: 0, max: null } },
      ...(required ? { 'on-parent-delete': 'restrict' } : {}), labels: { en: { out: name, in: 'source text' }, ru: { out: 'источник', in: 'исходный текст' } } });
  }
  writeFolderManifest(folder, stringify(declaration));
  useFixturePlugins(folder, ['disk', 'git'], ['fixture-text']);
  // Recreate the prior release's source-only plugins and their exact locks before the real fill and HTTP read.
  const locks = parse(readFileSync(join(folder, 'madarch/plugins.lock'), 'utf8')) as { plugins: { id: string; closure: string }[] };
  for (const name of ['git', 'disk'] as const) {
    const plugin = join(folder, 'plugins', name);
    for (const file of ['package.json', 'bun.lock', 'glob.ts', 'node_modules']) rmSync(join(plugin, file), { recursive: true, force: true });
    for (const file of ['reader', 'main']) writeFileSync(join(plugin, `${file}.ts`), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy', `${name}-${file}.ts.txt`)));
    if (name === 'git') {
      // Approval is for the exact closure bytes, including the legacy manifest's JSON representation.
      copyFileSync(join(import.meta.dir, 'fixtures/glob-legacy/git-plugin.json.txt'), join(plugin, 'plugin.json'));
    }
    const entry = locks.plugins.find(item => item.id === name)!;
    entry.closure = closureOf(plugin).hash;
  }
  writeFileSync(join(folder, 'madarch/plugins.lock'), stringify(locks));
  writeFileSync(join(folder, 'madarch', 'workflows.yaml'), 'workflows:\n  first-fill:\n    status: implemented\n    stages: [plugin-turns]\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'the product and its one repository');
  closeOwner = await retainTestStorePreparationOwner();
  let statements=0,transactions=0,databaseMs=0;
  const query=Client.prototype.query;
  const spy=spyOn(Client.prototype,'query').mockImplementation(function(this:Client,...args:unknown[]){
    statements++;
    if(typeof args[0]==='string'&&args[0].startsWith('BEGIN'))transactions++;
    const started=performance.now();
    const answer=Reflect.apply(query,this,args);
    if(answer&&typeof answer.then==='function')void answer.then(()=>{databaseMs+=performance.now()-started;},()=>{databaseMs+=performance.now()-started;});
    return answer;
  } as typeof query);
  const started=performance.now();
  try { await fillInProcess(folder, home); } finally { spy.mockRestore(); }
  console.log('source fixture fill',JSON.stringify({statements,transactions,databaseMs,elapsedMs:performance.now()-started}));
  fillBudget = { statements, transactions };
  await activateTestProduct(folder, home);
  // The api role waits on the store's read queue: the fill role answers it, and this test serves that side itself.
  const reader = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))), connectOnly: true });
  files = await startFileTextServer(reader, { store: productStoreFolder(folder, knowledgeRootOf(home)) });
  readOwner = reader;
}, 180_000);

afterAll(async () => {
  await files?.stop();
  await readOwner?.close();
  await closeOwner?.();
  if (work !== '') rmSync(work, { recursive: true, force: true });
});

test('the fixture fill stays within its measured query budget', () => {
  // Product repository extraction (29b6d567) adds the product repository to disk:code.file and git:code.commit,
  // crossing GROUP_BYTES into two partition children each (10 -> 12 units), plus queue enqueue reservations (3225b3c3).
  // Measured on this fixture after 747d89dd9 batching: 16,021-16,027 statements and 507 transactions.
  expect(fillBudget.statements).toBeLessThanOrEqual(16_100);
  expect(fillBudget.transactions).toBeLessThanOrEqual(510);
});

test('the first sources request after restart reports the filled repository', async () => {
  const appFolder = join(work, 'sources-app');
  mkdirSync(appFolder, { recursive: true });
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Sources</title>');
  const server = await startPreparedServer({ productFolder: folder, knowledgeRoot: knowledgeRootOf(home), appFolder, port: 0 });
  try {
    const response = await fetch(`${server.url}/api/sources`);
    expect(response.status).toBe(200);
    const body = await response.json() as { repositories: { name: string | null; filled: boolean }[] };
    expect(body.repositories.find(repository => repository.name === 'code')?.filled).toBe(true);
  } finally { await server.stop(); }
}, 60_000);

test('a page query answers a source read through the read worker, not inside its snapshot', async () => {
  await publishBlob('src/a.ts', blobOf('src/a.ts'));
  const api = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home) });
  try {
    // `source` asks the store's read queue from the read worker (decision 0037): the queue stands on an owner of its own,
    // because the worker's `executeGraphql` holds a read-only snapshot that cannot carry a `pg-boss` queue (ALX-1856).
    const answered = await api.graphql({ query: '{ source(repository: "code", path: "src/a.ts") { text } }' });
    const body = answered.body as { data?: { source: { text: string } | null } | null; errors?: readonly unknown[] };
    expect(body.errors).toBeUndefined();
    expect(body.data?.source?.text).toBe('export const a = 1;\n');
  } finally { await api.close(); }
}, 180_000);

test('a full source address opens the file in its own repository and the source template stays within the query limit', async () => {
  const appFolder = join(work, 'source-app');
  mkdirSync(appFolder, { recursive: true });
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Source fixture</title>');
  await publishBlob('src/a.ts', blobOf('src/a.ts'));
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture manifest is absent');
  const contract = graphContractOf(read.manifest);
  const repository = { kind: 'code.repository', key: { name: 'other-repository' } };
  const other = { kind: 'code.file', key: { path: 'src/a.ts' }, keyEdges: { 'code.file-repository': repository } };
  const provenance = { producer: 'fixture', producerVersion: '1' };
  await readOwner!.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...repository, ...provenance }, { ...other, ...provenance }],
      edges: [{ kind: 'code.file-repository', from: other, to: repository, ...provenance }],
      removals: [], edgeRemovals: [],
    });
  });
  const server = await startPreparedServer({ productFolder: folder, knowledgeRoot: knowledgeRootOf(home), appFolder, port: 0 });
  try {
    const post = async (query: string, variables: Record<string, unknown> = {}) => {
      const response = await fetch(`${server.url}/graphql`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }),
      });
      const result = await response.json() as any;
      expect(result.errors).toBeUndefined();
      expect(response.status).toBe(200);
      return result.data;
    };
    const query = `query FileInRepository($repository: String!, $path: String!) {
      repository: entityByKey(kind: "code.repository", key: { name: $repository }) {
        files: related(edge: "code.file-repository", inverse: true, kinds: ["code.file"], where: { path: { _eq: $path } }, first: 1) {
          edges { node { id kind } }
        }
      }
    }`;
    const linked = await post(query, { repository: 'code', path: 'src/a.ts' });
    const own = await post(query, { repository: 'other-repository', path: 'src/a.ts' });
    const file = linked.repository.files.edges[0]?.node;
    const ownFile = own.repository.files.edges[0]?.node;
    expect(file?.kind).toBe('code.file');
    expect(ownFile?.kind).toBe('code.file');
    expect(file.id).not.toBe(ownFile.id);
    for (const href of [`/e/code.file/${file.id}#L1`, '/p/source?repo=code&path=src%2Fa.ts&line=1#L1']) {
      const direct = await fetch(server.url + href);
      expect(direct.status).toBe(200);
      expect(await direct.text()).toContain('<title>Source fixture</title>');
    }

    const { bootstrap } = await post('{ bootstrap { structureRevision home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles } }');
    const page = composePage(bootstrap, { template: 'source', params: { repo: 'code', path: 'src/a.ts', line: '1' } });
    expect(page.findings).toEqual([]);
    const metadata = await post(page.operation, page.variables);
    const section = page.sections.find(one => one.id === 'metadata')!;
    expect(metadata[section.alias]).toMatchObject({ label: 'code', related: { edges: [{ node: { id: file.id, path: 'src/a.ts' } }] } });
    expect(await post('{ source(repository: "code", path: "src/a.ts") { text } }'))
      .toEqual({ source: { text: 'export const a = 1;\n' } });
  } finally { await server.stop(); }
}, 60_000);

test('source-denial-is-not-fallback: REST and GraphQL reject links and foreign repositories', async () => {
  const appFolder = join(work, 'denial-app');
  mkdirSync(appFolder, { recursive: true });
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Source</title>');
  const server = await startPreparedServer({ productFolder: folder, knowledgeRoot: knowledgeRootOf(home), appFolder, port: 0 });
  try {
    for (const query of ['repo=code&path=link.ts', 'repo=code&path=module', 'repo=foreign&path=src/a.ts']) {
      const response = await fetch(`${server.url}/api/source?${query}`);
      expect(response.status).toBe(404);
    }
    const response = await fetch(`${server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      query: '{ link: source(repository: "code", path: "link.ts") { text } module: source(repository: "code", path: "module") { text } foreign: source(repository: "foreign", path: "src/a.ts") { text } }',
    }) });
    expect(await response.json()).toEqual({ data: { link: null, module: null, foreign: null } });
  } finally { await server.stop(); }
}, 60_000);

test('source-pinned-not-checkout: REST and GraphQL retain pinned content after both HEADs move', async () => {
  const linkedCommit = headOf();
  const productCommit = git(folder, 'rev-parse', 'HEAD');
  const manifest = readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8');
  await publishBlob('src/a.ts', blobOf('src/a.ts'));
  const appFolder = join(work, 'app');
  mkdirSync(appFolder, { recursive: true });
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Source fixture</title>');
  const server = await startPreparedServer({ productFolder: folder, knowledgeRoot: knowledgeRootOf(home), appFolder, port: 0 });
  try {
    expect((await fetch(`${server.url}/graphql/schema`)).status).toBe(200);
    writeFileSync(join(repository, 'src/a.ts'), 'export const linkedHead = 2;\n');
    git(repository, 'commit', '-qam', 'new linked HEAD');
    writeFileSync(join(repository, 'src/a.ts'), 'export const dirty = 3;\n');
    writeFileSync(join(folder, 'src/a.ts'), 'export const productHead = 2;\n');
    writeFileSync(join(folder, 'madarch/catalog.yaml'), `${manifest}\n# later product HEAD\n`);
    git(folder, 'commit', '-qam', 'new product HEAD');
    writeFileSync(join(folder, 'src/uncommitted.ts'), 'export {};\n');
    const rest = async (query: string) => {
      const response = await fetch(`${server.url}/api/source?${query}`);
      expect(response.status).toBe(200);
      return await response.json();
    };
    expect(await rest('path=src/a.ts')).toMatchObject({ text: 'export const product = 1;\n', commit: productCommit });
    expect(await rest('repo=code&path=src/a.ts')).toMatchObject({ text: 'export const a = 1;\n', commit: linkedCommit });
    expect(await rest('repo=code-product&path=madarch/catalog.yaml')).toMatchObject({ text: manifest });
    const queried = await fetch(`${server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      query: `query Page { ...PinnedSources }
      fragment PinnedSources on Query {
        linked: source(repository: "code", path: "src/a.ts") { text }
        own: source(repository: "code-product", path: "src/a.ts") { text }
        published: source(repository: "code-product", path: "madarch/catalog.yaml") { text }
        excluded: source(repository: "code-product", path: "node_modules/fixture/hidden.ts") { text }
        dirty: source(repository: "code-product", path: "src/uncommitted.ts") { text } }`,
    }) });
    expect(await queried.json()).toEqual({ data: {
      linked: { text: 'export const a = 1;\n' }, own: { text: 'export const product = 1;\n' }, published: { text: manifest }, excluded: null, dirty: null,
    } });
  } finally {
    await server.stop();
    git(repository, 'update-ref', 'HEAD', linkedCommit);
    git(repository, 'restore', '--source=HEAD', '--staged', '--worktree', 'src/a.ts');
    git(folder, 'update-ref', 'HEAD', productCommit);
    git(folder, 'restore', '--source=HEAD', '--staged', '--worktree', 'src/a.ts', 'madarch');
    rmSync(join(folder, 'src/uncommitted.ts'), { force: true });
  }
}, 60_000);

test('a source read reports the commit of a fill another process published, with the text that fill left', async () => {
  const first = headOf();
  await publishBlob('src/a.ts', blobOf('src/a.ts'));
  const api = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home) });
  try {
    const before = await api.source('code', 'src/a.ts');
    expect(before).toEqual({ text: 'export const a = 1;\n', commit: first });
    // Another process fills: a new commit, a new pin, and the source text the fill's producer states for it.
    writeFileSync(join(repository, 'src', 'a.ts'), 'export const a = 2;\n');
    git(repository, 'add', '-A');
    git(repository, 'commit', '-qm', 'second');
    const second = headOf();
    await fillInProcess(folder, home);
    await publishBlob('src/a.ts', blobOf('src/a.ts'), first);
    // The text is read from the store; the commit and the kinds must be the store's too, without a status poll between.
    expect(await api.source('code', 'src/a.ts')).toEqual({ text: 'export const a = 2;\n', commit: second });
  } finally { await api.close(); }
}, 180_000);

test('source-shared-linked-path: pinned and wiki reads honor a renamed published file-text role', async () => {
  const expected = 'export const archived = 19;\n';
  const graphBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repository, input: expected, encoding: 'utf8' }).trim();
  expect(graphBlob).not.toBe(blobOf('src/a.ts'));
  await publishBlob('src/a.ts', graphBlob);
  await publishBlob('local-only/hidden.ts', blobOf('local-only/hidden.ts'));
  // Publish a catalogue revision after the bundled producers have filled their own declarations.
  const declaration = parse(readFolderManifestText(folder));
  delete declaration.kinds['code.file']['file-text'];
  declaration.kinds['code.file'].exclude = declaration.kinds['code.file'].exclude.filter((pattern: string) => pattern !== 'local-only/**');
  declaration.kinds['fixture-text']['file-text'] = { repository: 'source-repository', path: 'path', blob: 'blob' };
  declaration.kinds['fixture-text'].exclude = ['local-only/**'];
  writeFolderManifest(folder, stringify(declaration));
  const validation = validateProductManifests(folder);
  if (!validation.ok || validation.value === undefined) throw new Error(`${folder}:1: the renamed fixture catalogue did not validate: ${JSON.stringify(validation)}`);
  await publishValidatedManifests(readOwner!, validation.value);

  const api = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home) });
  try {
    expect(await api.fileText('code', 'src/a.ts')).toMatchObject({ text: expected });
    const target = { kind: 'fixture-text', key: { path: 'src/a.ts', variant: 'primary' },
      keyEdges: { 'source-repository': { kind: 'code.repository', key: { name: 'code' } } } };
    const mcp = new McpClient({ name: 'pinned-source-fixture', version: '1' });
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: ['scripts/madarch.ts', 'mcp', '--product', folder, '--home', home, '--read-profile', 'shared'],
      cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    }), { timeout: 30_000 });
    try {
      const read = async () => {
        const result = await mcp.callTool({ name: 'read_text', arguments: { target, field: 'source', lineStart: 1, lineEnd: 1 } });
        return { isError: result.isError, ...JSON.parse((result.content as { text: string }[])[0]!.text) };
      };
      const fill = agentSourceReads([{ id: 'code', root: repository, form: CODE_REPOSITORY_FORM, commit: headOf() }], validation.value.manifest);
      const coordinates = { repository: 'code', path: 'src/a.ts', from: 1, to: 1, moved: false };
      expect(await fill.readText({ ...coordinates, blob: graphBlob })).toBeUndefined();
      expect(await read()).toMatchObject({ isError: true, error: { code: 'SOURCE_UNAVAILABLE' } });
      const actualBlob = blobOf('src/a.ts');
      await publishBlob('src/a.ts', actualBlob);
      const pinned = await fill.readText({ ...coordinates, blob: actualBlob });
      expect(await read()).toMatchObject({ isError: false, data: { text: pinned?.text } });
      await publishBlob('src/a.ts', graphBlob);
      const lookup = await mcp.callTool({ name: 'get_entities', arguments: { targets: Object.values(target.keyEdges), include: [] } });
      const repositoryUid = JSON.parse((lookup.content as { text: string }[])[0]!.text).data.entities[0].ref.uid;
      const put = await mcp.callTool({ name: 'put_entity', arguments: {
        kind: target.kind, key: { ...target.key, path: 'src/authored.ts' },
        keyEdges: { 'source-repository': { kind: 'code.repository', uid: repositoryUid, key: {} } },
        values: { blob: actualBlob },
        evidence: [{ target: { kind: 'code.commit', key: { hash: headOf() } } }],
      } });
      const written = JSON.parse((put.content as { text: string }[])[0]!.text);
      expect(written).toMatchObject({ kind: target.kind, uid: expect.any(String) });
      const proof = await mcp.callTool({ name: 'get_entities', arguments: {
        targets: [{ ...target, key: { ...target.key, path: 'src/authored.ts' } }], include: ['evidence'],
      } });
      expect(JSON.parse((proof.content as { text: string }[])[0]!.text)).toMatchObject({
        data: { entities: [{ ref: { uid: written.uid }, evidence: expect.arrayContaining([expect.objectContaining({ target: { uid: expect.any(String) } })]) }] },
      });
    } finally { await mcp.close(); }
    expect(await api.fileText('code', 'local-only/hidden.ts')).toBeUndefined();
    expect(await api.fileText('code', './local-only/hidden.ts')).toBeUndefined();
    const answer = await api.graphql({ query: `{
      source(repository: "code", path: "src/a.ts") { text fileKind fileId }
      excluded: source(repository: "code", path: "local-only/hidden.ts") { text }
      excludedDot: source(repository: "code", path: "./local-only/hidden.ts") { text }
    }` });
    expect(answer.body).toEqual({ data: {
      source: { text: expected, fileKind: 'fixture-text', fileId: expect.any(String) },
      excluded: null, excludedDot: null,
    } });
  } finally { await api.close(); }
}, 60_000);

test('both source endpoints select a linked repository and refuse an ambiguous path before Git can answer', async () => {
  const path = 'src/a.ts';
  const linked = join(work, 'second-code');
  mkdirSync(join(linked, 'src'), { recursive: true });
  git(linked, 'init', '-q', '-b', 'main');
  writeFileSync(join(linked, path), 'export const second = 1;\n');
  git(linked, 'add', '-A');
  git(linked, 'commit', '-qm', 'second repository');
  const otherText = 'export const second = 2;\n';
  const publishedOtherBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: linked, input: otherText, encoding: 'utf8' }).trim();
  expect(publishedOtherBlob).not.toBe(git(linked, 'rev-parse', `HEAD:${path}`));

  const manifest = join(folder, 'workspace.yaml');
  const original = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, manifestWithRepo(original, { name: 'second', linked: true }));
  symlinkSync(linked, join(folder, 'repos', 'second'));
  const appFolder = join(work, 'two-repositories-app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Source</title>');
  // The graph deliberately names blobs distinct from the linked repositories' HEAD files.
  const codeText = 'export const graphCode = 3;\n';
  const codeBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repository, input: codeText, encoding: 'utf8' }).trim();
  await publishBlob(path, codeBlob);
  await publishBlob(path, publishedOtherBlob, undefined, { repo: 'second', variant: 'primary' });

  const server = await startPreparedServer({ productFolder: folder, knowledgeRoot: knowledgeRootOf(home), appFolder, port: 0 });
  const rest = (repo: string) => fetch(`${server.url}/api/source?${new URLSearchParams({ repo, path })}`);
  const graphql = async () => {
    const response = await fetch(`${server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      query: '{ first: source(repository: "code", path: "src/a.ts") { text blob } second: source(repository: "second", path: "src/a.ts") { text blob } }',
    }) });
    expect(response.status).toBe(200);
    return await response.json();
  };
  try {
    const first = { text: codeText, blob: codeBlob };
    const second = { text: otherText, blob: publishedOtherBlob };
    expect(await (await rest('code')).json()).toMatchObject(first);
    expect(await (await rest('second')).json()).toMatchObject(second);
    expect(await graphql()).toEqual({ data: { first, second } });

    // The existing filled Git pin contains this regular file. A fallback would turn the refusal into a successful read.
    await publishBlob(path, blobOf(path), undefined, { repo: 'code', variant: 'duplicate' });
    const [denied, graph] = await Promise.all([rest('code'), graphql()]);
    expect({ status: denied.status, graph }).toEqual({ status: 404, graph: { data: { first: null, second } } });
  } finally {
    await server.stop();
    writeFileSync(manifest, original);
  }
}, 60_000);

test('retained-proof-after-support-withdrawal: exact digest and bounded historical text remain readable', async () => {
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
    const foreignContext = await owner.transaction('write', async tx => Number((await tx.query<{ id: string }>("INSERT INTO context(ref) VALUES('isolated-proof') RETURNING id::text")).rows[0]!.id));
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
      query: `query ($snapshot: ID!, $missing: ID!, $path: String!, $from: Int!, $to: Int!, $foreign: Int!) {
        current: source(repository: "app", path: "src/schema.ts") { text }
        original: source(repository: "app", path: $path, evidenceTarget: $snapshot, from: $from, to: $to) { text blob from moved }
        bounded: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, from: 3, to: 3) { text complete next { line column } }
        inverted: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, from: 3, to: 2) { text }
        missing: source(repository: "app", path: "src/schema.ts", evidenceTarget: $missing, from: 2, to: 2) { text }
        excluded: source(repository: "app", path: "node_modules/fixture/hidden.ts", evidenceTarget: $snapshot, from: 2, to: 2) { text }
        unrelated: source(repository: "app", path: "src/another.ts", evidenceTarget: $snapshot, from: 2, to: 2) { text }
        foreign: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, context: $foreign) { text }
        earlyValid: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, validAt: "1970-01-01T00:00:00Z") { text }
        earlyRecorded: source(repository: "app", path: "src/schema.ts", evidenceTarget: $snapshot, recordedAt: "1970-01-01T00:00:00Z") { text }
        inaccessible: source(repository: "other", path: "src/schema.ts", evidenceTarget: $snapshot, from: 2, to: 2, context: 1) { text }
      }`, variables: { snapshot: blob.targetUid, missing: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        foreign: foreignContext, path: blob.locator.path, from: blob.locator.lineStart, to: blob.locator.lineEnd },
    });
    expect(answer.body.errors).toBeUndefined();
    expect(answer.body.data).toMatchObject({
      current: { text: current },
      original: { text: 'CREATE TABLE old (id bigint);\n', blob: digest, from: 2, moved: null },
      bounded: { complete: false, next: { line: 3, column: FILE_TEXT_MAX_BYTES - 1 } },
      inverted: null, missing: null, excluded: null, unrelated: null, inaccessible: null, foreign: null, earlyValid: null, earlyRecorded: null,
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
