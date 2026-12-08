/**
 * The graph's answer to one repository file (madarch-8x7nc): the source view asks for the blob a path names in a
 * repository, and what that read costs is the path and the repository, never the catalogue's size. Store E holds a
 * repository with one file; store F holds that same file beside two hundred more files of the same repository, so a
 * read that walks the repository's own edges pays for them there and this one does not.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { assertionValueTableName, type GraphContract } from '../src/graph/contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { reconcileDisputes } from '../src/graph/disputes.js';
import { ReadContext } from '../src/graph/graphql-read.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { templatesOf } from '../src/graph/product-templates.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import type { SqlExecutor } from '../src/sql-driver.js';
import type { OuterTransaction } from '../src/adapters/database-owner.js';
import { repositoryContract, repositoryManifest } from './repository-contract-fixture.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';

const FILE = 'code.file';
const REPOSITORY = 'code.repository';
const PARENT = 'code.file-repository';
const OWNER = 'fixture';
const PATH = 'src/a.ts';

/** The statements a read sends and the rows it is answered with. */
interface Cost { statements: number; rows: number }

/**
 * The read's executor, counting what crosses the store's boundary: the statements it sends and the rows it is answered
 * with. Rows are counted as they arrive rather than from the server's statistics, so the count is the read's own.
 */
function counted(tx: OuterTransaction, cost: Cost): OuterTransaction {
  return {
    query: async <Row extends object>(sql: string, values?: readonly unknown[]): Promise<{ rows: Row[] }> => {
      cost.statements += 1;
      const held = await tx.query(sql, values) as { rows: Row[] };
      cost.rows += held.rows.length;
      return held;
    },
  };
}

/** One file the fixture's graph holds. */
interface FileDraft {
  readonly repository: string;
  readonly path: string;
  readonly blob: string;
  readonly mode?: string;
}

/** The fixture's own declarations, with the file kind keyed as a product may key it: a read follows the declaration. */
function keyedByFile(fields: readonly string[]): { manifest: KindsManifest; contract: GraphContract } {
  const manifest: KindsManifest = { ...repositoryManifest, kinds: new Map([...repositoryManifest.kinds].map(([name, kind]) => [name, name === FILE ? { ...kind, key: fields } : kind] as const)) };
  return { manifest, contract: graphContractOf(manifest) };
}

/** A graph's repositories, then the files they hold through the file kind's own parent edge. */
async function build(tx: SqlExecutor, contract: GraphContract, files: readonly FileDraft[] = []): Promise<void> {
  const producer = { producer: 'disk', producerVersion: '1' };
  const repositories = [...new Set(files.map(file => file.repository))];
  if (repositories.length > 0) {
    await publishGraphDrafts(tx, contract, { removals: [], vertices: repositories.map(name => ({ kind: REPOSITORY, key: { name }, ...producer })) });
  }
  if (files.length === 0) return;
  await publishGraphDrafts(tx, contract, {
    removals: [],
    vertices: files.map(file => ({
      kind: FILE, key: Object.fromEntries(contract.vertex.find(kind => kind.name === FILE)!.key.map(field => [field, field === 'path' ? file.path : file.blob])),
      keyEdges: { [PARENT]: { kind: REPOSITORY, key: { name: file.repository } } },
      values: { path: file.path, blob: file.blob, mode: file.mode ?? '100644' },
      ...producer,
    })),
  });
}

/** A store holding one graph, written by the fixture's own trusted source. */
async function store(contract: GraphContract, files: readonly FileDraft[], then?: (tx: SqlExecutor) => Promise<void>): Promise<TestDatabaseOwner> {
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await build(tx, contract, files);
    await then?.(tx);
  });
  return owner;
}

/** The graph's answer to one file, with what the read cost. */
async function answer(owner: TestDatabaseOwner, manifest: KindsManifest, repository: string, path: string): Promise<{ blob: string | null | undefined; cost: Cost; total: Cost; pathReads: number }> {
  const cost: Cost = { statements: 0, rows: 0 };
  let setup: Cost;
  let pathReads = 0;
  const blob = await owner.transaction('snapshot', async tx => {
    const executor = counted(tx, cost);
    const measured: OuterTransaction = { query: async <Row extends object>(sql: string, values?: readonly unknown[]) => {
      if (path === MISSING && sql.includes('AS blob')) {
        const plan = await tx.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, values);
        pathReads += pathValueReads(plan.rows[0]!['QUERY PLAN'][0]!.Plan);
      }
      return await executor.query<Row>(sql, values);
    } };
    const context = new ReadContext(measured, manifest, publishedManifestOf(manifest), '', undefined, '', templatesOf([], new Map()));
    await context.prepareSourceRead();
    setup = { ...cost };
    cost.statements = 0;
    cost.rows = 0;
    const result = await context.fileBlob(repository, path);
    return result === null ? null : result.blob;
  });
  return { blob, cost, total: { statements: cost.statements + setup!.statements, rows: cost.rows + setup!.rows }, pathReads };
}

interface PlanNode {
  readonly Alias?: string;
  readonly 'Relation Name'?: string;
  readonly 'Actual Loops': number;
  readonly Plans?: readonly PlanNode[];
}

function pathValueReads(plan: PlanNode): number {
  const own = plan.Alias !== 'path_opinion' && plan['Relation Name'] === assertionValueTableName(FILE, 'vertex', 'path') ? plan['Actual Loops'] : 0;
  return own + (plan.Plans ?? []).reduce((sum, child) => sum + pathValueReads(child), 0);
}

const MISSING = 'src/missing.ts';

/** Two hundred more files of the repository the answer names: the parent's own edge set, which the read must not walk. */
const MANY: readonly FileDraft[] = Array.from({ length: 200 }, (_, index) => ({
  repository: OWNER,
  path: `src/other-${String(index)}.ts`,
  blob: `BLOB-${String(index)}`,
}));

/** A path two repositories hold: the parent names the file, and one path in two repositories is no ambiguity. */
const SHARED_PATH = 'README.md';

const DECLARED = { manifest: repositoryManifest as KindsManifest, contract: repositoryContract };
/** A kind whose key names the path and the blob: two files of one path can stand beside each other. */
const BY_PATH_AND_BLOB = keyedByFile(['path', 'blob']);
/** A kind whose key does not name the path at all: the path's own value table names the file. */
const BY_BLOB = keyedByFile(['blob']);
const FILE_A = { repository: OWNER, path: PATH, blob: 'BLOB-A' };
const provenance = { producer: 'fixture', producerVersion: '1' };

async function addRepositoryMerge(tx: SqlExecutor): Promise<void> {
  const main = { kind: REPOSITORY, key: { name: OWNER } };
  const alias = { kind: REPOSITORY, key: { name: 'alias' } };
  const merge = { kind: 'system.merge', key: {}, uid: crypto.randomUUID() };
  await publishGraphDrafts(tx, DECLARED.contract, {
    removals: [],
    vertices: [{ ...alias, ...provenance }, { ...merge, ...provenance, values: { state: 'ACTIVE', reason: 'Same repository' } }],
    edges: [
      ...[main, alias].map(to => ({ kind: 'system.merge-member', from: merge, to, discriminator: to.key.name, ...provenance })),
      { kind: 'system.merge-survivor', from: merge, to: main, discriminator: OWNER, ...provenance },
    ],
  });
}

async function openOtherFileDisputes(tx: SqlExecutor): Promise<void> {
  await bindTestWriteCapability(tx, DECLARED.contract, '019a0000-0000-7000-8000-000000000003');
  await build(tx, DECLARED.contract, MANY.map(file => ({ ...file, blob: file.blob + '-different' })));
  await bindTestWriteCapability(tx, DECLARED.contract, TEST_SOURCE_UID);
  const paths = await loadAssertions(tx, 'vertex', FILE, ['path']);
  const ids = new Set(paths.filter(row => typeof row.value === 'string' && row.value.startsWith('src/other-')).map(row => row.subjectId));
  await reconcileDisputes(tx, DECLARED.contract, [...ids].map(subjectId => ({
    sort: 'vertex', kind: FILE, subjectId, property: 'blob', language: null,
  })), false);
}

test('reading one file has the same SQL cost beside two hundred unrelated disputes', async () => {
  const owner = await store(DECLARED.contract, [FILE_A, ...MANY]);
  try {
    const before = await answer(owner, DECLARED.manifest, OWNER, PATH);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, DECLARED.contract);
      await openOtherFileDisputes(tx);
    });
    const questions = await owner.transaction('snapshot', tx => loadAssertions(tx, 'vertex', 'system.dispute-question', ['state'], undefined, {}));
    expect(questions.filter(row => row.selected && row.value === 'OPEN')).toHaveLength(MANY.length);
    const after = await answer(owner, DECLARED.manifest, OWNER, PATH);
    console.log('Source SQL without and with 200 unrelated disputes', JSON.stringify({ before, after }));
    expect(after).toEqual(before);
    expect(after.cost).toEqual({ statements: 1, rows: 1 });
    // The same graph still follows the ordinary selection for a file whose blob is disputed.
    expect((await answer(owner, DECLARED.manifest, OWNER, MANY[0]!.path)).blob).toBe(MANY[0]!.blob + '-different');
  } finally { await owner.close(); }
}, 120_000);

test('a merge leaves missing path reads bounded by the path even as the repository grows', async () => {
  const owner = await store(DECLARED.contract, [FILE_A], addRepositoryMerge);
  try {
    const merges = await owner.transaction('snapshot', tx => loadAssertions(tx, 'vertex', 'system.merge', ['state'], undefined, {}));
    expect(merges.some(row => row.selected && row.value === 'ACTIVE')).toBe(true);
    const before = await answer(owner, DECLARED.manifest, OWNER, MISSING);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, DECLARED.contract);
      await build(tx, DECLARED.contract, MANY);
    });
    const after = await answer(owner, DECLARED.manifest, OWNER, MISSING);
    console.log('Source SQL for a missing path beside a merge, with 1 and 201 files', JSON.stringify({ before, after }));
    expect(after).toEqual(before);
    expect(after.blob).toBeUndefined();
    expect(after.cost).toEqual({ statements: 1, rows: 0 });
    expect(after.pathReads).toBe(0);
  } finally { await owner.close(); }
}, 120_000);

describe('the graph answers one file', () => {
  let one: TestDatabaseOwner;
  let many: TestDatabaseOwner;
  let links: TestDatabaseOwner;
  let shared: TestDatabaseOwner;
  let named: TestDatabaseOwner;
  let unkeyed: TestDatabaseOwner;
  let twoRepositories: TestDatabaseOwner;
  beforeAll(async () => {
    one = await store(DECLARED.contract, [{ repository: OWNER, path: PATH, blob: 'BLOB-A' }]);
    many = await store(DECLARED.contract, [{ repository: OWNER, path: PATH, blob: 'BLOB-A' }, ...MANY]);
    // A file is a link or a submodule by its mode: the graph holds it, and its text is not in the graph.
    links = await store(DECLARED.contract, [
      { repository: OWNER, path: 'link', blob: '../../../etc/passwd', mode: '120000' },
      { repository: OWNER, path: 'submodule', blob: '1600000000000000000000000000000000000000', mode: '160000' },
    ]);
    shared = await store(BY_PATH_AND_BLOB.contract, [
      { repository: OWNER, path: PATH, blob: 'BLOB-A' },
      { repository: OWNER, path: PATH, blob: 'BLOB-B' },
    ]);
    named = await store(BY_BLOB.contract, [{ repository: OWNER, path: PATH, blob: 'BLOB-A' }]);
    unkeyed = await store(BY_BLOB.contract, [
      { repository: OWNER, path: PATH, blob: 'BLOB-A' },
      { repository: OWNER, path: PATH, blob: 'BLOB-B' },
    ]);
    // One path in two repositories: the key cannot name the path alone, and the parent decides which file answers.
    twoRepositories = await store(BY_PATH_AND_BLOB.contract, [
      { repository: OWNER, path: SHARED_PATH, blob: 'BLOB-OWN' },
      { repository: 'elsewhere', path: SHARED_PATH, blob: 'BLOB-THEIRS' },
    ]);
  }, 240_000);
  afterAll(async () => {
    await one?.close();
    await many?.close();
    await links?.close();
    await shared?.close();
    await named?.close();
    await unkeyed?.close();
    await twoRepositories?.close();
  });

  test('a path in a repository answers its blob, and what the graph does not hold answers nothing', async () => {
    expect((await answer(one, DECLARED.manifest, OWNER, PATH)).blob).toBe('BLOB-A');
    expect((await answer(one, DECLARED.manifest, OWNER, 'src/missing.ts')).blob).toBeUndefined();
    expect((await answer(one, DECLARED.manifest, 'elsewhere', PATH)).blob).toBeUndefined();
    // The path's own value table names a file the kind's key does not name.
    expect((await answer(named, BY_BLOB.manifest, OWNER, PATH)).blob).toBe('BLOB-A');
    expect((await answer(named, BY_BLOB.manifest, 'elsewhere', PATH)).blob).toBeUndefined();
  }, 60_000);

  test('the read costs the path and the repository, not the repository\'s files', async () => {
    const alone = await answer(one, DECLARED.manifest, OWNER, PATH);
    const beside = await answer(many, DECLARED.manifest, OWNER, PATH);
    expect(beside.blob).toBe(alone.blob);
    // Two hundred more files of the same repository change neither what the read sends nor what it is answered with.
    expect(beside.cost).toEqual(alone.cost);
    expect(alone.cost).toEqual({ statements: 1, rows: 1 });
  }, 60_000);

  test('one path in two repositories answers each repository its own file, and is no ambiguity', async () => {
    expect((await answer(twoRepositories, BY_PATH_AND_BLOB.manifest, OWNER, SHARED_PATH)).blob).toBe('BLOB-OWN');
    expect((await answer(twoRepositories, BY_PATH_AND_BLOB.manifest, 'elsewhere', SHARED_PATH)).blob).toBe('BLOB-THEIRS');
  }, 60_000);

  test('two files of one path in one repository refuse the answer, as an ambiguous lookup did before', async () => {
    expect((await answer(shared, BY_PATH_AND_BLOB.manifest, OWNER, PATH)).blob).toBeNull();
    expect((await answer(unkeyed, BY_BLOB.manifest, OWNER, PATH)).blob).toBeNull();
  }, 60_000);

  test('a link and a submodule are no file to read', async () => {
    expect((await answer(links, DECLARED.manifest, OWNER, 'link')).blob).toBeNull();
    expect((await answer(links, DECLARED.manifest, OWNER, 'submodule')).blob).toBeNull();
  }, 60_000);
});
