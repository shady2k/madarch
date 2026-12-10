import { expect, test } from 'bun:test';
import { Buffer } from 'node:buffer';
import { fillProfile, productProfile } from '../src/mcp/registry.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeKind } from '../src/product/manifest/kinds.js';
import { createDraft } from '../src/product/draft.js';
import { startAgentGraphMcp } from '../src/fill/agent-graph.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { createTestDatabaseOwner, testStoreServer } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { sharedGraphRead } from '../src/mcp/shared-reads.js';
import { countStatements } from './sql-statements.js';

test('compact authored discovery distinguishes natural and UID parent references', () => {
  const uid = '00000000-0000-7000-8000-000000000001';
  const repository = { kind: 'code.repository', key: { name: 'fixture' } };
  const operation = {
    kind: 'code.file', key: { path: 'README.md' }, values: { mode: '100644' },
    evidence: [{ target: repository }],
  };
  const inert = async () => ({ answer: {}, isError: false });
  const profile = productProfile(EMPTY_CONTRACT, 'fixture', { door: inert, sharedRead: inert }, 'shared');
  const advertised = profile.definitions.find(tool => tool.name === 'put_entity')!;
  const validate = addFormats(new Ajv2020({ strict: false })).compile(advertised.inputSchema);
  const parses = (parent: unknown) => validate({
    ...operation, keyEdges: { repository: parent },
  });
  expect(parses(repository)).toBe(true);
  expect(parses({ kind: repository.kind, uid, key: {} })).toBe(true);
  expect(parses({ ...repository, uid })).toBe(false);
  expect(parses({ ...repository, keyEdges: { nested: { ...repository, uid } } })).toBe(false);
});
test('lean discovery shares the four read definitions without expanding per catalogue kind', () => {
  const sharedRead = async () => ({ answer: {}, isError: false });
  const contract = {
    ...EMPTY_CONTRACT,
    vertex: Array.from({ length: 504 }, (_, index) => ({
      name: `example.kind${index}`, table: `kind_${index}`, key: ['name'], capability: 'fixture',
      fields: [{ name: 'name', type: 'text' as const }],
    })),
  };
  const fill = fillProfile({ graphRead: sharedRead, sharedRead });
  const external = productProfile(contract, 'catalogue-504', { door: sharedRead, sharedRead }, 'shared');
  const names = ['graph_overview', 'search_entities', 'get_entities', 'read_text'];
  expect(fill.definitions.map(({ name }) => name)).toEqual(names);
  expect(external.definitions.filter(({ name }) => names.includes(name))).toEqual([...fill.definitions]);
  expect(external.definitions.map(({ name }) => name)).not.toContain('graph_query');
  expect(external.definitions.map(({ name }) => name)).toContain('put_entity');
  for (const profile of [fill, external]) {
    const bytes = Buffer.byteLength(JSON.stringify({ tools: profile.definitions }));
    const instructions = Buffer.byteLength(profile.instructions);
    console.info('504-kind discovery', { profile: profile.name, bytes, instructions });
    expect(bytes).toBeLessThanOrEqual(24_576);
    expect(instructions).toBeLessThanOrEqual(8_192);
  }
});

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const started = performance.now();
  const response = await client.callTool({ name, arguments: args });
  const content = response.content as { type: string; text: string }[];
  expect(content[0]?.type).toBe('text');
  expect(content.reduce((bytes, block) => bytes + Buffer.byteLength(block.text), 0)).toBeLessThanOrEqual(8_192);
  return { ...JSON.parse(content[0]!.text), isError: response.isError, ms: Math.round(performance.now() - started) };
}

test('the shared profile in both SDK transports reads the same published everything catalogue', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-shared-mcp-'));
  const http = new Client({ name: 'shared-fixture', version: '1' });
  const stdio = new Client({ name: 'shared-fixture', version: '1' });
  let server: ReturnType<typeof startAgentGraphMcp> | undefined;
  let db: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home, name: 'shared', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const { manifest } = checked.value;
    const declared = writeContractOf(manifest);
    const repository = manifest.semanticBindings?.get('repository');
    const kind = repository?.kind;
    const name = repository?.fields['name'];
    const fileKind = manifest.semanticBindings?.get('file')?.kind;
    const directory = declared.vertex.find(vertex => vertex.name === manifest.semanticBindings?.get('directory')?.kind);
    const directoryRole = directory?.keyEdges?.[0];
    const file = declared.vertex.find(vertex => vertex.name === fileKind);
    const role = file?.keyEdges?.[0];
    if (kind === undefined || name === undefined || file === undefined || role === undefined || directory === undefined || directoryRole === undefined) {
      throw new Error('Fixture needs the declared repository and file identities');
    }
    // Discovery uses the full built catalogue. Only the two fixture kinds need
    // physical rows and their value tables in this test.
    const homeKindName = homeKind(manifest)?.name;
    const contract = {
      ...declared,
      vertex: declared.vertex.filter(vertex => vertex.name === kind || vertex.name === fileKind || vertex.name === directory.name || vertex.name === homeKindName || vertex.name.startsWith('system.') || vertex.name.startsWith('manifest.')),
      edge: declared.edge.filter(edge => edge.name === role.edge || edge.name === directoryRole.edge || edge.name.startsWith('system.') || edge.name.startsWith('manifest.')),
    };
    const database = `shared_mcp_${process.pid}`;
    const endpoint = await testStoreServer();
    db = await createTestDatabaseOwner({ database, graphContract: contract });
    const catalogue = checked.value.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
    const digests = new Set(catalogue.evidence?.map(entry => entry.target.key.digest));
    await publishValidatedManifests(db, {
      ...checked.value, vertices: [catalogue], edges: [], templates: [], starterValues: [],
      snapshots: checked.value.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    }, contract);
    const content = ('🚀' + '\\'.repeat(2_000)).repeat(14);
    const language = manifest.language ?? 'en';
    const producer = { producer: 'fixture', producerVersion: '1' };
    const readRepository = (keyValue: string) => ({ kind, key: { [name]: keyValue } });
    const repositoryVertex = (keyValue: string, label: string) => ({
      ...readRepository(keyValue), values: { default_branch: label }, ...producer, lang: language,
    });
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [repositoryVertex('fixture', 'First line\n' + content + '\n')], edges: [], removals: [],
      });
    });

    server = startAgentGraphMcp({ owner: db, manifest, contract, folder }, { readProfile: 'shared', notice: () => 'Fixture wrap notice.' });
    await http.connect(new StreamableHTTPClientTransport(new URL(server.server.url), {
      requestInit: { headers: server.server.headers },
    }), { timeout: 30_000 });
    const script = `
      import { createPostgresDatabaseOwner } from './src/adapters/database-owner.ts';
      import { productProfile } from './src/mcp/registry.ts';
      import { serveMcpStdio } from './src/mcp/server.ts';
      import { sharedGraphRead } from './src/mcp/shared-reads.ts';
      import { readPublishedManifestWithRevision } from './src/graph/manifest-publication.ts';
      import { writeContractOf } from './src/graph/graph-writes.ts';
      const owner = await createPostgresDatabaseOwner(${JSON.stringify({ host: endpoint.socketDir, port: endpoint.port, user: endpoint.user, database })});
      const read = sharedGraphRead({ owner, folder: ${JSON.stringify(folder)} });
      const catalogue = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
      const profile = productProfile(writeContractOf(catalogue.manifest), catalogue.revision,
        { door: async () => ({ answer: null, isError: true }), sharedRead: read }, 'shared');
      try { await serveMcpStdio(profile, { info: { name: 'madarch', version: '1' } }); }
      finally { await owner.close(); }
    `;
    await stdio.connect(new StdioClientTransport({
      command: process.execPath, args: ['-e', script], cwd: process.cwd(),
    }), { timeout: 30_000 });

    for (const [profile, client] of [['fill', http], ['external', stdio]] as const) {
      const list = await client.listTools();
      const instructions = Buffer.byteLength(client.getInstructions() ?? '');
      const bytes = Buffer.byteLength(JSON.stringify(list));
      console.info('everything discovery', { profile, kinds: declared.vertex.length, bytes, instructions });
      expect(bytes).toBeLessThanOrEqual(24_576);
      expect(instructions).toBeLessThanOrEqual(8_192);
    }
    const argumentSets = [
      ['graph_overview', { kinds: [kind, 'missing.kind'] }],
      ['search_entities', { query: 'fixture', kinds: [kind] }],
      ['get_entities', { targets: [readRepository('fixture'), readRepository('absent')], include: ['fields', 'edges', 'opinions'] }],
      ['read_text', { target: readRepository('fixture'), field: 'default_branch', lineStart: 1, lineEnd: 1 }],
    ] as const;
    for (const [tool, args] of argumentSets) {
      const [{ ms: fillMs, ...fill }, { ms: externalMs, ...external }] =
        await Promise.all([call(http, tool, args), call(stdio, tool, args)]);
      console.info('everything read', { tool, fillMs, externalMs });
      expect(fill.isError).toBe(false);
      if (tool === 'graph_overview') {
        expect(JSON.stringify(fill.data)).not.toMatch(/"graphql(Field|Type)"|"listRoot"/u);
        expect(JSON.stringify(external.data)).toContain('"graphqlType"');
        expect(fill.data.total).toBe(external.data.total);
      } else {
        expect(fill).toEqual(external);
      }
      if (tool === 'graph_overview') expect(fill.data.kinds).toMatchObject([{ kind, count: 1 }]);
      if (tool === 'search_entities') expect(fill.data).toMatchObject({ total: 1, coverage: { graph: 'complete', sourceText: 'unavailable' } });
      if (tool === 'get_entities') expect(fill.data).toMatchObject({ entities: [{ index: 0 }], missing: [{ index: 1, error: { code: 'TARGET_UNAVAILABLE' } }] });
      if (tool === 'read_text') expect(fill.data.text).toBe('First line');
    }

    const unknown = await call(http, 'search_entities', { query: 'fixture', kinds: ['missing.kind'] });
    expect(unknown.data).toMatchObject({ hits: [], total: 0 });
    expect(unknown._meta.ignored_arguments).toMatchObject([{ path: '/kinds/0', value: 'missing.kind' }]);
    const first = await call(http, 'graph_overview', { includeEmpty: true, limit: 1 });
    const cursor = first._meta.nextCursor;
    expect(cursor).toBeString();
    expect((await call(http, 'graph_overview', { includeEmpty: true, limit: 1, cursor: cursor + 'x' })).error.code).toBe('CURSOR_INVALID');
    expect((await call(stdio, 'graph_overview', { includeEmpty: true, limit: 1, cursor })).error.code).toBe('CURSOR_INVALID');
    const path = { path: 'README.md' };
    const sourceFile = (repository: string) => ({
      kind: file.name, key: path, keyEdges: { [role.role]: readRepository(repository) },
    });
    const paths = Array.from({ length: 80 }, (_, index) => `fixture-${index}.txt`);
    const files = paths.map(path => ({ ...sourceFile('fixture'), key: { path } }));
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          repositoryVertex('new-fixture', 'Another file'),
          ...[sourceFile('fixture'), sourceFile('new-fixture'), ...files]
            .map(file => ({ ...file, ...producer, values: { mode: '100644' } })),
        ],
        edges: [], removals: [],
      });
    });
    expect((await call(http, 'graph_overview', { includeEmpty: true, limit: 1, cursor })).error.code).toBe('CURSOR_STALE');
    const repeated = await call(http, 'get_entities', {
      targets: [{ kind: file.name, key: path }, sourceFile('fixture'), sourceFile('new-fixture')], include: [],
    });
    expect(repeated.data.missing).toMatchObject([{ index: 0, error: { code: 'INVALID_ARGUMENT' } }]);
    expect(repeated.data.entities.map((entity: { index: number }) => entity.index)).toEqual([1, 2]);
    expect(repeated.data.entities[0].ref.uid).not.toBe(repeated.data.entities[1].ref.uid);

    const bounded = sharedGraphRead({ owner: db, folder });
    const tally = countStatements(db);
    const include = ['edges', 'backlinks'];
    const args = { targets: [readRepository('fixture'), ...files.slice(0, 19)], include };
    const backlinks: string[] = [];
    const seen = new Set<number>();
    let linkCursor: string | undefined;
    for (let index = 0; index < 8; index += 1) {
      tally.reset();
      const result = await bounded('get_entities', { ...args, cursor: linkCursor });
      expect(result.isError).toBe(false);
      const answer = JSON.parse(JSON.stringify(result.answer));
      const observed = { page: index + 1, statements: tally.statements, rows: tally.rows };
      console.info('get_entities SQL window', observed);
      expect(tally.statements).toBeLessThanOrEqual(20);
      expect(tally.rows).toBeLessThanOrEqual(190);
      expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(8_192);
      const parent = answer.data.entities.find((entity: { index: number }) => entity.index === 0);
      backlinks.push(...(parent?.backlinks ?? []).map((edge: { uid: string }) => edge.uid));
      for (const entity of answer.data.entities) seen.add(entity.index);
      if (index === 0) expect(backlinks.length).toBeGreaterThan(0);
      linkCursor = answer._meta.nextCursor;
      if (linkCursor === undefined) break;
    }
    expect(linkCursor).toBeUndefined();
    expect(backlinks).toHaveLength(paths.length + 1);
    expect(backlinks).toEqual([...new Set(backlinks)].sort());
    expect([...seen]).toEqual(args.targets.map((_, index) => index));

    const directories = Array.from({ length: 210 }, (_, index) => ({
      kind: directory.name, key: { path: `handbook/changes/entry-${index}` },
      keyEdges: { [directoryRole.role]: readRepository('fixture') }, ...producer,
    }));
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          ...directories,
          ...([
            ['handbook/vision.md', 'text'], ['handbook/glossary.md', 'text'], ['handbook/000.png', 'binary'],
            ['handbook/changes/entry-0/notes.md', 'text'],
          ] as const).map(([path, form]) => ({ ...sourceFile('new-fixture'), key: { path }, ...producer, values: { form } })),
        ], edges: [], removals: [],
      });
    });
    const searchArgs = { query: 'handbook', kinds: [file.name, directory.name], limit: 50 };
    const firstSearch = await call(http, 'search_entities', searchArgs);
    expect(firstSearch.data.total).toBe(214);
    expect(firstSearch.data.hits.slice(0, 3).map((hit: { label: string }) => hit.label)).toEqual([
      'handbook/glossary.md', 'handbook/vision.md', 'handbook/changes/entry-0/notes.md',
    ]);
    expect(firstSearch.data.hits.every((hit: { textFields?: unknown }) => hit.textFields === undefined)).toBe(true);
    expect(Object.keys(firstSearch.data.textFields)).toEqual([file.name, directory.name]);
    const seenHits = new Set<string>();
    let searchPage = firstSearch;
    for (let pages = 0; pages < 20; pages += 1) {
      for (const hit of searchPage.data.hits) {
        expect(seenHits.has(hit.ref.uid)).toBe(false);
        seenHits.add(hit.ref.uid);
      }
      const next = searchPage._meta.nextCursor;
      if (next === undefined) break;
      searchPage = await call(http, 'search_entities', { ...searchArgs, cursor: next });
      expect(searchPage.data.total).toBe(214);
    }
    expect(seenHits.size).toBe(214);
    expect(searchPage.data.hits.at(-1).label).toBe('handbook/000.png');

    const textArgs = { target: readRepository('fixture'), field: 'default_branch', lineStart: 2, lineEnd: 120 };
    let position: string | undefined;
    let read = '';
    for (let pages = 0; pages < 10; pages += 1) {
      const part = await call(http, 'read_text', { ...textArgs, ...(position === undefined ? {} : { cursor: position }) });
      expect(part.isError).toBe(false);
      if (pages === 0) expect(part.data.range.endsMidLine).toBe(true);
      else if (part.data.range.lineStart === 2) expect(part.data.range.startsMidLine).toBe(true);
      read += part.data.text;
      position = part._meta.nextCursor;
      if (position === undefined) break;
    }
    expect(position).toBeUndefined();
    expect(read).toBe(content + '\n');
  } finally {
    await stdio.close();
    await http.close();
    await server?.close();
    await db?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
