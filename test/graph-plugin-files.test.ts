import { recordedRepositoryOf } from '../src/fill/agent-command-targets.js';
/**
 * One plugin turn lists a product's file vertices through `graphFiles` (madarch-64o5.74). The read asks for the
 * repository, path and key edges of every file once: its statement count does not grow with the number of files,
 * its rows are the same rows in the same order, and its failures are the same failures.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { graphFileBlobIn } from './source-lookup-fixture.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { graphFiles } from '../src/graph/plugin-turns.js';
import { answerPluginGraphQuery, createPluginTurnStage, pluginGraphAnswerer, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { closeTrace, currentSpan, openTrace, runInTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';
import type { GraphContract } from '../src/graph/contract.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';

/** The manifest's own encoding: a Map is a list of pairs, so the declaration survives JSON. */
const encode = (value: unknown): unknown => value instanceof Map
  ? { $map: [...value].map(([key, held]) => [key, encode(held)]) }
  : Array.isArray(value) ? value.map(encode)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, held]) => [key, encode(held)]))
  : value;

const manifestOf = (pathField = 'path', explicit = false): ReturnType<typeof parseKinds> => {
  const manifest = parseKinds({ root: {
    kinds: {
      'fixture.file': {
        source: 'graph', key: [explicit ? 'document_id' : 'path'], 'key-edges': [{ role: explicit ? 'parent' : 'repository', edge: 'fixture.owner', side: 'from' }],
        ...(explicit ? { 'file-text': { repository: 'parent', path: pathField, blob: 'revision' }, exclude: ['local-only/**'] } : {}),
        fields: [...new Set(['path', pathField, ...(explicit ? ['document_id', 'revision'] : [])])].map(name => ({ name, type: 'text', producers: ['fixture'] })),
      },
      'fixture.repository': { source: 'graph', key: [explicit ? 'slug' : 'name'], fields: [{ name: explicit ? 'slug' : 'name', type: 'text', producers: ['fixture'] }] },
      ...(explicit ? { 'fixture.archive': { source: 'graph', key: ['code'], fields: [{ name: 'code', type: 'text', producers: ['fixture'] }] } } : {}),
      'fixture.other': { source: 'graph', key: ['name'], fields: [{ name: 'name', type: 'text', producers: ['fixture'] }] },
    },
    edges: [
      { name: 'fixture.contains', from: ['fixture.file'], to: ['fixture.repository', 'fixture.other'],
        cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } },
        labels: { en: { out: 'contains', in: 'contains' }, ru: { out: 'содержит', in: 'содержит' } } },
      { name: 'fixture.owner', from: ['fixture.file'], to: explicit ? ['fixture.repository', 'fixture.archive'] : ['fixture.repository'], 'on-parent-delete': 'restrict',
        cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } },
        labels: { en: { out: 'belongs to', in: 'holds' }, ru: { out: 'принадлежит', in: 'держит' } } },
    ],
    'semantic-bindings': {
      file: { kind: 'fixture.file', fields: { path: pathField }, edges: { repository: { kind: 'fixture.contains', direction: 'from' } } },
      repository: { kind: 'fixture.repository', fields: { name: explicit ? 'slug' : 'name' } },
    },
  }, at: () => 1 }, '/fixture/catalog.yaml', '/fixture');
  expect(manifest.findings).toEqual([]);
  return manifest;
};

interface Fixture {
  readonly owner: DatabaseOwner;
  readonly contract: GraphContract;
  readonly publish: (draft: Parameters<typeof publishGraphDrafts>[2]) => Promise<number>;
}

async function fixture(manifest = manifestOf()): Promise<Fixture> {
  const contract = withManifestContract(graphContractOf(manifest));
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  const publish = async (draft: Parameters<typeof publishGraphDrafts>[2]): Promise<number> => await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    return await publishGraphDrafts(tx, contract, draft);
  });
  await publish({ vertices: [{ kind: 'manifest.catalogue', key: { name: 'product' }, values: { declaration: JSON.stringify(encode(manifest)) }, producer: 'fixture', producerVersion: '1' }], removals: [] });
  return { owner, contract, publish };
}

const repository = (name: string) => ({ kind: 'fixture.repository', key: { name } });
const repositoryDraft = (name: string) => ({ ...repository(name), values: {}, producer: 'fixture', producerVersion: '1' });
const file = (path: string, name: string) => ({
  kind: 'fixture.file', key: { path }, keyEdges: { repository: repository(name) }, producer: 'fixture', producerVersion: '1',
});
const membership = (path: string, owner: string, target: { readonly kind: string; readonly key: { readonly name: string } } = repository(owner)) => ({
  kind: 'fixture.contains',
  from: { kind: 'fixture.file', key: { path }, keyEdges: { repository: repository(owner) } },
  to: target,
  producer: 'fixture', producerVersion: '1',
});

/** Delete one repository node as the `gone` case does: replica mode leaves the key edges that named it dangling. */
async function deleteRepositoryNode(owner: DatabaseOwner, name: string): Promise<void> {
  const found = await owner.transaction('snapshot', tx => tx.query<{ id: string }>(
    "SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='fixture.repository' AND n.key->>'name'=$1", [name]));
  expect(found.rows).toHaveLength(1);
  await owner.transaction('write', async tx => {
    await tx.query('SET LOCAL session_replication_role = replica');
    await tx.query('DELETE FROM node WHERE id=$1::bigint', [found.rows[0]!.id]);
  });
}

/** One row as `repository/path`: the identity a listing answers, in words. */
const canonicalRow = (row: unknown): string => {
  const held = row as { readonly key: { readonly path: string }; readonly keyEdges: { readonly repository: { readonly key: { readonly name: string } } } };
  return `${held.keyEdges.repository.key.name}/${held.key.path}`;
};

/** Count the whole listing and the SQL it runs within reference resolution, including nested graph reads. */
async function measureListing(owner: DatabaseOwner, contract: GraphContract) {
  const store = mkdtempSync(join(tmpdir(), 'graph-plugin-files-'));
  try {
    const trace = openTrace({ store, runId: 'listing' });
    const parents: (string | undefined)[] = [];
    const counting = Object.create(owner) as DatabaseOwner;
    counting.transaction = (kind, work, options) => owner.transaction(kind, tx => work({
      ...tx,
      query: (sql, values) => {
        parents.push(currentSpan()?.spanContext().spanId);
        return tx.query(sql, values);
      },
    }), options);
    const rows = await runInTrace(trace, () => graphFiles(counting, contract)).finally(() => closeTrace(trace));
    const spans = readTraceSpans(trace.file);
    const byId = new Map(spans.map(span => [span.spanId, span]));
    const inReferenceRead = (parentId: string | undefined): boolean => {
      for (let id = parentId; id !== undefined; id = byId.get(id)?.parentSpanId) {
        if (byId.get(id)?.name === 'graph.plugin-turns.referencesOf') return true;
      }
      return false;
    };
    return { rows, statements: parents.length, referenceStatements: parents.filter(inReferenceRead).length };
  } finally {
    rmSync(store, { recursive: true, force: true });
  }
}

test('file listing issues the same statements for 10 and for 200 files', async () => {
  // Empty assertion batches can skip their own reads independently of the cost of resolving file references.
  const { owner, contract, publish } = await fixture();
  try {
    const empty = await measureListing(owner, contract);
    expect(empty.rows).toEqual([]);
    expect(empty.referenceStatements).toBe(0);
    const ten = Array.from({ length: 10 }, (_, index) => `f${String(index)}.ts`);
    await publish({
      vertices: [repositoryDraft('repo'), ...ten.map((path) => file(path, 'repo'))], removals: [],
      edges: ten.map((path) => membership(path, 'repo')),
    });
    const small = await measureListing(owner, contract);
    const rest = Array.from({ length: 190 }, (_, index) => `f${String(index + 10).padStart(3, '0')}.ts`);
    await publish({
      vertices: rest.map((path) => file(path, 'repo')), removals: [],
      edges: rest.map((path) => membership(path, 'repo')),
    });
    const large = await measureListing(owner, contract);
    console.log('graphFiles statements', JSON.stringify({
      empty: empty.statements, ten: small.statements, twoHundred: large.statements,
      referenceResolution: [small.referenceStatements, large.referenceStatements],
    }));
    expect(small.rows).toHaveLength(10);
    expect(large.rows).toHaveLength(200);
    expect(large.statements).toBe(small.statements);
    expect(small.referenceStatements).toBeGreaterThan(0);
    expect(large.referenceStatements).toBe(small.referenceStatements);
    expect(large.referenceStatements).toBeLessThanOrEqual(8);
  } finally { await owner.close(); }
}, 180_000);

test('file listing returns the same rows in the same order', async () => {
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [
      repositoryDraft('zeta'), repositoryDraft('alpha'),
      file('b.ts', 'zeta'), file('z.ts', 'alpha'), file('a.ts', 'zeta'), file('a.ts', 'alpha'), file('invisible.ts', 'zeta'),
    ], removals: [] });
    await publish({ vertices: [], removals: [], edges: [
      membership('b.ts', 'zeta'), membership('z.ts', 'alpha'), membership('a.ts', 'zeta'), membership('a.ts', 'alpha'),
    ] });
    const expected = [
      { repository: 'alpha', path: 'a.ts', reference: { kind: 'fixture.file', key: { path: 'a.ts' }, keyEdges: { repository: repository('alpha') } } },
      { repository: 'alpha', path: 'z.ts', reference: { kind: 'fixture.file', key: { path: 'z.ts' }, keyEdges: { repository: repository('alpha') } } },
      { repository: 'zeta', path: 'a.ts', reference: { kind: 'fixture.file', key: { path: 'a.ts' }, keyEdges: { repository: repository('zeta') } } },
      { repository: 'zeta', path: 'b.ts', reference: { kind: 'fixture.file', key: { path: 'b.ts' }, keyEdges: { repository: repository('zeta') } } },
    ];
    const rows = await graphFiles(owner, contract);
    expect(rows).toEqual(expected);
    expect(JSON.stringify(rows)).toBe(JSON.stringify(expected));
  } finally { await owner.close(); }
}, 60_000);

test('a plugin glob scopes assertion and key-edge reads to its matching paths', async () => {
  const { owner, contract, publish } = await fixture();
  const store = mkdtempSync(join(tmpdir(), 'graph-plugin-glob-'));
  const previousDetail = process.env['MADARCH_TRACE_DETAIL'];
  process.env['MADARCH_TRACE_DETAIL'] = '1';
  try {
    const paths = ['src/schema.ts', 'src/other.ts', ...Array.from({ length: 40 }, (_, i) => `docs/${i}.md`)];
    await publish({
      vertices: [repositoryDraft('repo'), ...paths.map(path => file(path, 'repo'))],
      edges: paths.map(path => membership(path, 'repo')),
      removals: [],
    });
    const answerer = pluginGraphAnswerer({ owner, contract, manifest: manifestOf(), sourceUid: TEST_SOURCE_UID });
    const read = async (pattern: string, paths?: readonly string[]) => {
      const trace = openTrace({ store, runId: pattern });
      const rows = await runInTrace(trace, () => answerer.files(pattern, undefined, paths)).finally(() => closeTrace(trace));
      const scopes = readTraceSpans(trace.file).filter(span => span.name === 'graph.assertions.read')
        .flatMap(({ attributes }) => {
          const kinds = JSON.parse(String(attributes['graph.kinds'])) as string[];
          const counts = JSON.parse(String(attributes['graph.subject.counts'])) as number[];
          return kinds.map((kind, index) => [kind, counts[index]]);
        });
      return { rows, scopes };
    };
    const { rows, scopes } = await read('src/**/*.ts', ['src/schema.ts', 'docs/0.md']);
    expect(rows.map(canonicalRow)).toEqual(['repo/src/schema.ts']);
    for (const kind of ['fixture.file', 'fixture.contains', 'fixture.owner']) {
      expect(scopes.filter(([name]) => name === kind)).toEqual([[kind, 1]]);
    }
    const empty = await read('src/**/*.tsx');
    expect(empty.rows).toEqual([]);
    expect(empty.scopes.filter(([name]) => String(name).startsWith('fixture.'))).toEqual([]);
  } finally {
    if (previousDetail === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
    else process.env['MADARCH_TRACE_DETAIL'] = previousDetail;
    await owner.close();
    rmSync(store, { recursive: true, force: true });
  }
}, 60_000);

test('a plugin glob uses the semantic path when the path is an asserted value', async () => {
  const manifest = manifestOf('source_path');
  const { owner, contract, publish } = await fixture(manifest);
  try {
    await publish({
      vertices: [
        repositoryDraft('repo'),
        { ...file('schema-id', 'repo'), values: { source_path: 'src/schema.ts' } },
        { ...file('other-id', 'repo'), values: { source_path: 'docs/notes.md' } },
      ],
      edges: [membership('schema-id', 'repo'), membership('other-id', 'repo')],
      removals: [],
    });
    const answerer = pluginGraphAnswerer({ owner, contract, manifest, sourceUid: TEST_SOURCE_UID });
    const rows = await answerer.files('src/**/*.ts');
    expect(rows.map(canonicalRow)).toEqual(['repo/schema-id']);
    const [row] = rows;
    expect(await answerer.value(row!.kind, row!.key, 'source_path', row!.keyEdges)).toBe('src/schema.ts');
  } finally { await owner.close(); }
}, 60_000);

test('file listing fails as before for ambiguous membership', async () => {
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [repositoryDraft('ambiguous'), repositoryDraft('ambiguous-other'), file('ambiguous.ts', 'ambiguous')], removals: [] });
    await publish({ vertices: [], removals: [], edges: [
      membership('ambiguous.ts', 'ambiguous'), membership('ambiguous.ts', 'ambiguous', repository('ambiguous-other')),
    ] });
    await expect(graphFiles(owner, contract)).rejects.toThrow(/\/fixture\/catalog\.yaml:1: file .* has ambiguous repository membership$/);
  } finally { await owner.close(); }
}, 60_000);

test('file listing fails as before for a repository endpoint that is not an active repository', async () => {
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [
      repositoryDraft('active'), { kind: 'fixture.other', key: { name: 'gamma' }, values: {}, producer: 'fixture', producerVersion: '1' }, file('other.ts', 'active'),
    ], removals: [] });
    await publish({ vertices: [], removals: [], edges: [membership('other.ts', 'active', { kind: 'fixture.other', key: { name: 'gamma' } })] });
    await expect(graphFiles(owner, contract)).rejects.toThrow(/\/fixture\/catalog\.yaml:1: file .* repository endpoint is not an active fixture\.repository$/);
  } finally { await owner.close(); }
}, 60_000);

test('file listing fails as before when a key edge parent node is gone', async () => {
  // On H `referenceOf` reports the same body from `${path}:30`; the one batch reader reports it from
  // `referencesOf` at `${path}:73`, so the body is held and only the module line is allowed to move.
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [repositoryDraft('alpha5'), repositoryDraft('beta5'), file('gone.ts', 'beta5')], removals: [] });
    await publish({ vertices: [], removals: [], edges: [membership('gone.ts', 'beta5', repository('alpha5'))] });
    await deleteRepositoryNode(owner, 'beta5');
    await expect(graphFiles(owner, contract)).rejects.toThrow(/src\/graph\/entity-references\.ts:\d+: fixture\.file .* requires exactly one key edge repository, found 0$/);
  } finally { await owner.close(); }
}, 60_000);

test('file listing skips a file without membership whose key edge parent is gone', async () => {
  // The batch reader resolves references only for the files it lists: a file with no `contains` edge never reaches
  // that read, so the dangling key edge it holds is not an error.
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [repositoryDraft('orphan-key'), repositoryDraft('orphan-live'),
      file('orphan.ts', 'orphan-key'), file('normal.ts', 'orphan-live')], removals: [] });
    await publish({ vertices: [], removals: [], edges: [membership('normal.ts', 'orphan-live')] });
    await deleteRepositoryNode(owner, 'orphan-key');
    expect(await graphFiles(owner, contract)).toEqual([
      { repository: 'orphan-live', path: 'normal.ts', reference: { kind: 'fixture.file', key: { path: 'normal.ts' }, keyEdges: { repository: repository('orphan-live') } } },
    ]);
  } finally { await owner.close(); }
}, 60_000);

test('the run\'s code pins decide which files a plugin reads, through the plugin RPC', async () => {
  // A file's identity is its whole key-edge chain, so `src/main.ts` under two repositories is two files (ALX-2113). The
  // listing answers only the repositories the run pins: a renamed or unlinked repository is no input of this run's turns,
  // while the producer's `ownFacts` still keeps its facts in the producer's own scope.
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [
      repositoryDraft('repo-old'), repositoryDraft('repo-new'),
      file('src/main.ts', 'repo-old'), file('src/main.ts', 'repo-new'), file('only-old.ts', 'repo-old'),
    ], removals: [] });
    await publish({ vertices: [], removals: [], edges: [
      membership('src/main.ts', 'repo-old'), membership('src/main.ts', 'repo-new'), membership('only-old.ts', 'repo-old'),
    ] });
    const manifest = manifestOf();
    const answerer = (pinnedRepositories?: readonly string[]) => pluginGraphAnswerer({
      owner, contract, manifest, sourceUid: TEST_SOURCE_UID, ...(pinnedRepositories === undefined ? {} : { pinnedRepositories }),
    });
    const asked = async (pinned: readonly string[] | undefined): Promise<unknown> =>
      (await answerPluginGraphQuery(answerer(pinned), JSON.stringify({ read: 'plugin', method: 'files', args: ['**'] })))[0];
    // The pinned run reads the file of its own repository alone, and never the same path under the old one.
    expect(await asked(['repo-new'])).toEqual([
      { kind: 'fixture.file', key: { path: 'src/main.ts' }, keyEdges: { repository: { kind: 'fixture.repository', key: { name: 'repo-new' } } } },
    ]);
    // An unpinned read lists every active file: a conformance probe and a stage fixture ask it that way.
    expect((await asked(undefined) as readonly unknown[]).map((row) => canonicalRow(row))).toEqual([
      'repo-new/src/main.ts', 'repo-old/only-old.ts', 'repo-old/src/main.ts',
    ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)));
    // The recorded-snapshot branch applies the same membership rule to the row's OWN recorded key edges, never to a second
    // read of the graph: the snapshot keeps the identity and time it recorded, and the pin set still decides.
    const recorded = (name: string) => ({ repository: { kind: 'fixture.repository', key: { name } } });
    expect(recordedRepositoryOf(manifest, recorded('repo-new'))).toBe('repo-new');
    expect(recordedRepositoryOf(manifest, recorded('repo-old'))).toBe('repo-old');
    expect(recordedRepositoryOf(manifest, { directoryOwner: repository('repo-old') })).toBe('repo-old');
    expect(new Set(['repo-new']).has(recordedRepositoryOf(manifest, recorded('repo-old')) ?? '')).toBe(false);
  } finally { await owner.close(); }
}, 60_000);

test('membership errors are reported for every file before any key edge error', async () => {
  // File A is published first and the parent of its key edge is gone; file B has two `contains` edges. The candidate
  // checks the membership of every file before it resolves references, so B's error is raised; the reader of
  // c18818a50 resolved A's reference first and raised its key edge error here.
  const { owner, contract, publish } = await fixture();
  try {
    await publish({ vertices: [repositoryDraft('mixed-a-key'), repositoryDraft('mixed-a-live'),
      file('mixed-a.ts', 'mixed-a-key')], removals: [] });
    await publish({ vertices: [], removals: [], edges: [membership('mixed-a.ts', 'mixed-a-key', repository('mixed-a-live'))] });
    await deleteRepositoryNode(owner, 'mixed-a-key');
    await publish({ vertices: [repositoryDraft('mixed-b-live'), repositoryDraft('mixed-b-other'),
      file('mixed-b.ts', 'mixed-b-live')], removals: [] });
    await publish({ vertices: [], removals: [], edges: [
      membership('mixed-b.ts', 'mixed-b-live'),
      membership('mixed-b.ts', 'mixed-b-live', repository('mixed-b-other')),
    ] });
    await expect(graphFiles(owner, contract)).rejects.toThrow(/\/fixture\/catalog\.yaml:1: file .* has ambiguous repository membership$/);
  } finally { await owner.close(); }
}, 60_000);


test('published file-text roles select source identity and inventory, and exclude the same paths', async () => {
  const manifest = manifestOf('location', true);
  const { owner, contract, publish } = await fixture(manifest);
  try {
    const primary = { kind: 'fixture.repository', key: { slug: 'repo' } };
    const archive = { kind: 'fixture.archive', key: { code: 'archive' } };
    const revision = 'a'.repeat(40);
    const olderRevision = 'b'.repeat(40);
    const producer = { producer: 'fixture', producerVersion: '1' };
    const ref = (id: string, parent: typeof primary | typeof archive) => ({
      kind: 'fixture.file', key: { document_id: id }, keyEdges: { parent },
    });
    const visible = ref('a', primary);
    const archived = ref('archived', archive);
    await publish({
      vertices: [
        { ...primary, ...producer }, { ...archive, ...producer },
        { ...visible, ...producer, values: { location: 'src/a.ts', revision } },
        { ...archived, ...producer, values: { location: 'src/a.ts', revision: olderRevision } },
        { ...ref('private', primary), ...producer, values: { location: 'local-only/private.ts', revision } },
      ],
      removals: [],
    });
    const answerer = pluginGraphAnswerer({ owner, contract, manifest, sourceUid: TEST_SOURCE_UID, pinnedRepositories: ['repo'] });
    const at = await owner.transaction('snapshot', async tx => (await tx.query<{ at: string }>(
      'SELECT clock_timestamp()::text AS at',
    )).rows[0]!.at);
    const captured = { unitUid: TEST_SOURCE_UID, validAt: at, recordedAt: at, standing: true } as const;
    for (const snapshot of [undefined, captured]) {
      const [listed] = await answerer.files('**', snapshot);
      expect(listed).toMatchObject(visible);
      expect(await answerer.value(listed!.kind, listed!.key, 'revision', listed!.keyEdges, snapshot)).toBe(revision);
      expect(await answerer.files('**', snapshot, ['local-only/private.ts'])).toEqual([]);
    }
    const blobAt = (repository: string) => owner.transaction('snapshot', tx => graphFileBlobIn(tx, manifest, repository, 'src/a.ts'));
    expect(await blobAt('repo')).toBe(revision);
    expect(await blobAt('archive')).toBe(olderRevision);
    expect(await blobAt('missing')).toBeUndefined();
    const read: string[] = [];
    const answer = await executeGraphql(owner, {
      folder: '/fixture', manifest, sourceProduct: { own: '', linked: ['repo'] },
      readText: async ask => {
        read.push(ask.path);
        expect(ask.blob).toBe(revision);
        return { text: 'visible' };
      },
    }, { query: `{
      shown: source(repository: "repo", path: "src/a.ts") { text fileId fileKind }
      excluded: source(repository: "repo", path: "local-only/private.ts") { text }
    }` });
    expect(answer.body).toEqual({ data: {
      shown: { text: 'visible', fileId: expect.any(String), fileKind: 'fixture.file' },
      excluded: null,
    } });
    expect(read).toEqual(['src/a.ts']);
    const reader = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, undefined,
      new Map([['fixture.file', { kind: 'fixture.file', table: 'fixture_file', key: ['document_id'], keyEdges: manifest.kinds.get('fixture.file')?.keyEdges, columns: ['location'], types: {} }]]),
      undefined, contract, manifest);
    expect(await reader.fileFacts('', 10)).toEqual({ total: 2, rows: expect.arrayContaining([
      expect.objectContaining({ path: 'src/a.ts', repository: 'repo', scope: expect.any(String) }),
      expect.objectContaining({ path: 'src/a.ts', repository: 'archive', scope: expect.any(String) }),
    ]) });
  } finally { await owner.close(); }
}, 60_000);

test('same-context files outside the run pins cannot satisfy a required parent role', async () => {
  const manifest = manifestOf();
  const { owner, contract, publish } = await fixture(manifest);
  try {
    await publish({ vertices: [repositoryDraft('unlinked'), file('legacy.ts', 'unlinked')], removals: [] });
    await publish({ vertices: [], edges: [membership('legacy.ts', 'unlinked')], removals: [] });
    const check = async (pinnedRepositories: readonly string[]) => {
      const stage = createPluginTurnStage({ manifest, owner, contract, pinnedRepositories } as PluginTurnWiring);
      return await owner.transaction('snapshot', tx => stage.requiredParentAvailable!(tx, ['fixture.file']));
    };
    expect(await check(['linked'])).toBe(false);
    expect(await check(['unlinked'])).toBe(true);
  } finally { await owner.close(); }
}, 60_000);
