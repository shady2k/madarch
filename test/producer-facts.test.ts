import { expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { SQL_TRANSACTION_KINDS, type SqlExecutor } from '../src/sql-driver.js';
import type { PluginVertexResult, PluginEdgeResult, PluginEvidence, PluginKeyValues } from '../src/plugin/protocol.js';
import { withSpan } from '../src/obs/trace.js';
import { loadAssertions, type StoredAssertion } from '../src/graph/assertion-read.js';
import { referenceOf, sdkReference } from '../src/graph/plugin-turns.js';

import { sha256Hex } from '../src/graph/digest.js';
import { generatedTableName, type GraphContract, type VertexDraft } from '../src/graph/contract.js';
import { producerFacts, unsupportedEvidenceTargets } from '../src/graph/producer-facts.js';
import type { SemanticBinding } from '../src/product/manifest/kinds.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { canonicalJson } from '../src/model/canonical.js';
import { batchPreconditions, reconcileFacts } from '../src/plugin-sdk.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';

const retained = 'first\nsecond\nthird\nfourth';
const digest = sha256Hex(Buffer.from(retained));
const contract: GraphContract = {
  vertex: [{ name: 'fixture.snapshot', table: generatedTableName('fixture.snapshot', 'vertex'), key: ['digest'], capability: 'reader', fields: [{ name: 'digest', type: 'text' }, { name: 'content', type: 'text' }], evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } }, { name: 'fixture.item', table: generatedTableName('fixture.item', 'vertex'), key: ['name'], capability: 'reader', fields: [{ name: 'name', type: 'text' }, { name: 'text', type: 'text', nullable: true }] }],
  edge: [{ name: 'fixture.link', table: generatedTableName('fixture.link', 'edge'), from: ['fixture.item'], to: ['fixture.item'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'links', in: 'linked by' }, ru: { out: 'связан', in: 'связан' } }, repeats: true, discriminator: 'place', capability: 'reader', fields: [{ name: 'text', type: 'text', nullable: true }] }],
  dictionary: [],
};
const evidence = [{ target: { kind: 'fixture.snapshot', key: { digest } }, locator: { path: 'src/items.ts', lineStart: 2, lineEnd: 4 } }];
const otherSource = '019a0000-0000-7000-8000-000000000099';
const item = (name: string, text: string, producer = 'reader'): VertexDraft => ({ kind: 'fixture.item', key: { name }, values: { text }, producer, producerVersion: '1', evidence });
const ref = (name: string) => ({ kind: 'fixture.item', key: { name } });

test('own-fact storage reads only current producer opinions, retaining values and evidence for no-op reconciliation', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const publish = async (vertices: readonly VertexDraft[], source = TEST_SOURCE_UID) => await owner.transaction('write', async tx => { await bindTestWriteCapability(tx, contract, source); return await publishGraphDrafts(tx, contract, { vertices, removals: [] }, 1); });
    await publish([{ kind: 'fixture.snapshot', key: { digest }, values: { content: retained }, producer: 'reader', producerVersion: '1' }]);
    await publish([item('changed', 'old'), item('removed', 'gone')]);
    await publish([item('other-source', 'not ours', 'other')], otherSource);
    await publish([item('changed', 'current'), item('target', 'target')]);
    await owner.transaction('write', async tx => await publishGraphDrafts(tx, contract, { vertices: [], removals: [{ kind: 'fixture.item', key: { name: 'removed' }, producer: 'reader', evidence }], edges: [
      { kind: 'fixture.link', from: ref('changed'), to: ref('target'), discriminator: 'line:2', values: { text: 'linked' }, producer: 'reader', producerVersion: '1', evidence },
    ] }, 1));
    const facts = await producerFacts(owner, contract, TEST_SOURCE_UID, ['fixture.item'], ['fixture.link']);
    expect(facts.vertices.map(v => v.key['name']).sort()).toEqual(['changed', 'target']);
    expect(facts.vertices.find(v => v.key['name'] === 'changed')?.values).toEqual({ text: 'current' });
    const expectedEvidence = { target: { kind: 'fixture.snapshot', key: { digest } }, path: 'src/items.ts', lineStart: 2, lineEnd: 4 };
    for (const vertex of facts.vertices) expect(vertex.evidence).toMatchObject(expectedEvidence);
    expect(facts.edges).toMatchObject([{ kind: 'fixture.link', from: ref('changed'), to: ref('target'), discriminator: 'line:2', values: { text: 'linked' }, evidence: expectedEvidence }]);
    expect(reconcileFacts({ ...facts, end: { state: 'complete' } }, facts, {})).toEqual([]);
    const other = await producerFacts(owner, contract, otherSource, ['fixture.item'], ['fixture.link']);
    expect(other.vertices.map(v => v.key['name'])).toEqual(['other-source']);
    expect(other.edges).toEqual([]);
  } finally { await owner.close(); }
}, 30_000);

// Retained verbatim from the pre-batching reader, apart from the local function names.
async function oldEvidenceOf(tx: SqlExecutor, contract: GraphContract, assertions: readonly StoredAssertion[]): Promise<PluginEvidence | undefined> {
  if (assertions.every(assertion => assertion.evidence.length === 0)) return undefined;
  const links = await withSpan('graph.producer-facts.evidence', {}, async () => await tx.query<{ id: number; kind: string; discriminator: string }>(
    `SELECT target.id,k.name AS kind,e.discriminator FROM edge e JOIN entity ek ON ek.id=e.entity_id
     JOIN node origin ON origin.id=e.from_node JOIN node target ON target.id=e.to_node JOIN entity k ON k.id=target.entity_id
     WHERE ek.name='system.assertion-evidence' AND origin.uid=ANY($1::uuid[]) ORDER BY origin.uid,e.discriminator,e.uid LIMIT 1`, [assertions.map(assertion => assertion.id)]));
  const link = links.rows[0];
  if (link === undefined) return undefined;
  const target = await referenceOf(tx, contract, link.kind, Number(link.id));
  const { locator } = JSON.parse(link.discriminator) as { locator: Record<string, unknown> };
  return { target: sdkReference(target), ...(typeof locator['path'] === 'string' ? { path: locator['path'] } : {}),
    ...(typeof locator['commit'] === 'string' ? { commit: locator['commit'] } : {}),
    ...(typeof locator.digest === 'string' ? { digest: locator.digest } : {}),
    ...(typeof locator['lineStart'] === 'number' ? { lineStart: locator['lineStart'] } : {}),
    ...(typeof locator['lineEnd'] === 'number' ? { lineEnd: locator['lineEnd'] } : {}) };
}

/** The argument is the host-issued source uid, never a producer display name. */
async function oldProducerFacts(owner: DatabaseOwner, contract: GraphContract, sourceUid: string, kinds: readonly string[], edgeKinds: readonly string[]): Promise<{ vertices: PluginVertexResult[]; edges: PluginEdgeResult[] }> {
  return await withSpan('graph.producer-facts', { sourceUid }, async () => await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, async tx => {
    const now = new Date((await tx.query<{ now: string | Date }>('SELECT transaction_timestamp() AS now')).rows[0]!.now).toISOString();
    const selector = { validAt: now, recordedAt: now, contexts: [1] };
    const vertices: PluginVertexResult[] = [];
    const edges: PluginEdgeResult[] = [];
    for (const sort of ['vertex', 'edge'] as const) for (const name of sort === 'vertex' ? kinds : edgeKinds) {
      const kind = contract[sort].find(declaration => declaration.name === name);
      if (kind === undefined) throw new Error(`${import.meta.path}:39: unknown reconciliation ${sort} kind ${name}`);
      const identities = await tx.query<{ id: number; from_node?: number; to_node?: number; discriminator?: string }>(
        sort === 'vertex' ? 'SELECT n.id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 ORDER BY n.uid'
          : 'SELECT n.id,n.from_node,n.to_node,n.discriminator FROM edge n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 ORDER BY n.uid', [name]);
      const fields = kind.fields.filter(field => sort === 'edge' || !('key' in kind && kind.key.includes(field.name))).map(field => field.name);
      const assertions = (await loadAssertions(tx, sort, name, ['$exists', ...fields], identities.rows.map(row => Number(row.id)), { ...selector, sourceUids: [sourceUid] })).filter(assertion => assertion.source === sourceUid && assertion.language === null);
      const selected = new Set(assertions.filter(assertion => assertion.selected).map(assertion => assertion.id));
      for (const row of identities.rows) {
        const own = assertions.filter(assertion => assertion.subjectId === Number(row.id) && selected.has(assertion.id));
        if (!own.some(assertion => assertion.property === '$exists' && assertion.value === true)) continue;
        const values = Object.fromEntries(own.filter(assertion => assertion.property !== '$exists').map(assertion => [assertion.property, assertion.value]));
        const evidence = await oldEvidenceOf(tx, contract, own);
        if (sort === 'vertex') {
          const ref = sdkReference(await referenceOf(tx, contract, name, Number(row.id), new Set(), selector));
          vertices.push({ kind: name, key: ref.key, ...(ref.keyEdges === undefined ? {} : { keyEdges: ref.keyEdges }), values, ...(evidence === undefined ? {} : { evidence }) });
        } else {
          const ends = (await tx.query<{ id: number; kind: string }>('SELECT n.id,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])', [[row.from_node!, row.to_node!]])).rows;
          const fromKind = ends.find(end => Number(end.id) === Number(row.from_node))?.kind;
          const toKind = ends.find(end => Number(end.id) === Number(row.to_node))?.kind;
          if (fromKind === undefined || toKind === undefined) throw new Error(`${import.meta.path}:61: reconciliation edge has a missing endpoint`);
          edges.push({ kind: name, from: sdkReference(await referenceOf(tx, contract, fromKind, Number(row.from_node), new Set(), selector)), to: sdkReference(await referenceOf(tx, contract, toKind, Number(row.to_node), new Set(), selector)),
            ...(row.discriminator === '' ? {} : { discriminator: row.discriminator }), values, ...(evidence === undefined ? {} : { evidence }) });
        }
      }
    }
    return { vertices, edges };
  }));
}

const partitionContract: GraphContract = {
  vertex: [
    ...contract.vertex.filter(vertex => vertex.name === 'fixture.snapshot'),
    { name: 'code.repository', table: 'unused', key: ['name'], capability: 'reader', fields: [{ name: 'name', type: 'text' }] },
    { name: 'code.file', table: 'unused', key: ['path'], capability: 'reader', fields: [{ name: 'path', type: 'text' }, { name: 'text', type: 'text', nullable: true }], keyEdges: [{ role: 'repository', edge: 'code.file-repository', direction: 'from', onDelete: 'restrict' }] },
  ],
  edge: [
    { ...contract.edge[0]!, name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], repeats: false, discriminator: undefined, cardinality: { from: 'many', to: 'one' }, fields: [] },
    { ...contract.edge[0]!, name: 'code.file-link', from: ['code.file'], to: ['code.file'] },
    { ...contract.edge[0]!, name: 'fixture.snapshot-about', from: ['fixture.snapshot'], to: ['code.file'], repeats: false, discriminator: undefined, fields: [] },
  ],
  dictionary: [],
};
const repository = { kind: 'code.repository', key: { name: 'fixture' } };
const fileRef = (path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { repository } });
const fileEvidence = (path: string) => [{ target: { kind: 'fixture.snapshot', key: { digest } }, locator: { path, commit: 'fixture-commit', digest, lineStart: 2, lineEnd: 4 } }];

async function publishFiles(owner: DatabaseOwner, paths: readonly string[]): Promise<void> {
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, partitionContract);
    await publishGraphDrafts(tx, partitionContract, {
      vertices: [
        { kind: 'fixture.snapshot', key: { digest }, values: { content: retained }, producer: 'reader', producerVersion: '1' },
        { ...repository, values: {}, producer: 'reader', producerVersion: '1' },
        ...paths.map(path => ({ ...fileRef(path), values: { text: `contents of ${path}` }, producer: 'reader', producerVersion: '1', evidence: fileEvidence(path) })),
      ],
      edges: paths.map(path => ({ kind: 'code.file-repository', from: fileRef(path), to: repository, producer: 'reader', producerVersion: '1', evidence: fileEvidence(path) })),
      removals: [],
    }, 1);
  });
}

function recordingOwner(owner: DatabaseOwner) {
  const queries: string[] = [];
  let candidates = 0;
  let references = 0;
  let assertionRows = 0;
  let assertionCandidates = 0;
  let edgeSequenceCandidates = 0;
  const transaction: DatabaseOwner['transaction'] = (kind, work) => owner.transaction(kind, tx => {
    const query: SqlExecutor['query'] = async <Row extends object>(sql: string, values?: readonly unknown[]) => {
      queries.push(sql);
      const answer = await tx.query<Row>(sql, values);
      // Count the identity rows fed to the assertion reader, not the later reference resolution.
      if (sql.includes("'vertex' AS sort")) candidates += answer.rows.length;
      if (sql.includes('n.uid::text,n.key,k.name AS kind')) references += answer.rows.length;
      if (sql.includes('max(a.recorded_sequence)') && sql.includes('assertion_edge_subject') && Array.isArray(values?.[1])) {
        edgeSequenceCandidates += values[1].length;
      }
      if (sql.includes('evidence_attachments') && sql.includes('request_index')) {
        assertionRows += answer.rows.length;
        // Count the IDs submitted to the producer's assertion batches, including support carried by witnesses.
        if (values?.some(value => Array.isArray(value) && value.includes(TEST_SOURCE_UID))) {
          for (const [, parameter] of sql.matchAll(/AND \(subject\.id\)=ANY\(\$(\d+)::bigint\[\]\)/gu)) {
            const ids = values[Number(parameter) - 1];
            if (!Array.isArray(ids)) throw new Error('expected an array of assertion subject IDs');
            assertionCandidates += ids.length;
          }
        }
      }
      return answer;
    };
    return work(new Proxy(tx, { get: (target, property, receiver) => property === 'query' ? query : Reflect.get(target, property, receiver) }));
  });
  return {
    owner: new Proxy(owner, { get: (target, property, receiver) => property === 'transaction' ? transaction : Reflect.get(target, property, receiver) }),
    queries, candidateRows: () => candidates, referenceRows: () => references, assertionRows: () => assertionRows, assertionCandidates: () => assertionCandidates,
    edgeSequenceCandidates: () => edgeSequenceCandidates,
  };
}

test('an edge range submits only its own subjects for assertions and revisions', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const names = ['anchor', 'Ａ', '𐐀'];
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'fixture.snapshot', key: { digest }, values: { content: retained }, producer: 'reader', producerVersion: '1' },
          ...names.map(name => item(name, name)),
        ],
        removals: [],
        edges: Array.from({ length: 20 }, (_, line) => names.slice(1).map(name => ({
          kind: 'fixture.link', from: ref('anchor'), to: ref(name), discriminator: String(line + 1),
          values: { text: name }, producer: 'reader', producerVersion: '1', evidence,
        }))).flat(),
      });
    });
    const measured = recordingOwner(owner);
    const position = (name: string) => canonicalJson(['0000000000000010', ref('anchor'), ref(name)]);
    const facts = await producerFacts(measured.owner, contract, TEST_SOURCE_UID, [], ['fixture.link'], {
      kind: 'fixture.item', edgeOnly: true, keys: [{ name: 'anchor' }],
      ownedEdges: [{ kind: 'fixture.link', from: 'fixture.item', to: 'fixture.item', partitionBy: 'from' }],
      edgeRange: { lineOrder: true, start: position('Ａ'), end: position('𐐀') },
    });
    expect(measured.candidateRows()).toBe(2);
    expect(measured.assertionCandidates()).toBe(1);
    expect(measured.edgeSequenceCandidates()).toBe(1);
    expect(facts.edges.map(edge => [edge.discriminator, edge.to.key['name'], edge.evidence?.path])).toEqual([['10', 'Ａ', 'src/items.ts']]);
    expect(facts.revisions.map(revision => revision.subject)).toEqual([{
      sort: 'edge', kind: 'fixture.link', from: ref('anchor'), to: ref('Ａ'), discriminator: '10',
    }]);
  } finally { await owner.close(); }
});

test('producer fact queries stay bounded and a pack stays unchanged among ten and two hundred files', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    const paths = Array.from({ length: 200 }, (_, index) => `src/file-${index}.ts`);
    const pack = paths.slice(0, 2);
    const packScope = {
      kind: 'code.file', keys: pack.map(path => ({ path })),
      ownedEdges: [{ kind: 'code.file-repository', from: 'code.file', to: 'code.repository' }],
    };
    const desired = {
      end: { state: 'complete' as const },
      vertices: pack.map(path => ({ ...fileRef(path), values: { text: `contents of ${path}` } })),
      edges: pack.map(path => ({ kind: 'code.file-repository', from: fileRef(path), to: repository })),
    };
    async function readUnchangedPack() {
      const measured = recordingOwner(owner);
      const facts = await producerFacts(measured.owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-repository'], packScope);
      expect(facts.vertices.map(vertex => vertex.key['path']).sort()).toEqual(pack);
      expect(facts.edges.map(edge => edge.from.key['path']).sort()).toEqual(pack);
      expect(reconcileFacts(desired, facts, {}, packScope)).toEqual([]);
      expect(measured.candidateRows()).toBe(2 * pack.length); // A file and its owned edge per key.
      return { facts, statements: measured.queries.length, referenceRows: measured.referenceRows() };
    }
    await publishFiles(owner, paths.slice(0, 10));
    const small = recordingOwner(owner);
    expect((await producerFacts(small.owner, partitionContract, TEST_SOURCE_UID, ['code.file'], [])).vertices).toHaveLength(10);
    expect(small.queries.length).toBeLessThanOrEqual(15);
    const smallPack = await readUnchangedPack();
    await publishFiles(owner, paths.slice(10));
    const large = recordingOwner(owner);
    expect((await producerFacts(large.owner, partitionContract, TEST_SOURCE_UID, ['code.file'], [])).vertices).toHaveLength(200);
    expect(large.queries.length).toBe(small.queries.length);
    const largePack = await readUnchangedPack();
    expect(largePack.referenceRows).toBe(smallPack.referenceRows);
    expect(largePack.referenceRows).toBeGreaterThan(0);
    expect(largePack).toEqual(smallPack);

    const wide = recordingOwner(owner);
    const keys = paths.slice(0, 100).map(path => ({ path }));
    const widePack = await producerFacts(wide.owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-repository'], { ...packScope, keys });
    expect(widePack.vertices).toHaveLength(keys.length);
    expect(widePack.edges).toHaveLength(keys.length);
    expect(wide.queries).toHaveLength(largePack.statements);
  } finally { await owner.close(); }
}, 30_000);

test('batched producer facts are byte-identical to the old reader for key edges, evidence and both edge endpoints', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    await publishFiles(owner, ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/retired.ts']);
    const anotherRepository = { ...repository, key: { name: 'another' } };
    const anotherFile = { ...fileRef('src/a.ts'), keyEdges: { repository: anotherRepository } };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, {
        vertices: [
          { ...fileRef('src/a.ts'), values: { text: 'overwritten' }, producer: 'reader', producerVersion: '1', evidence: fileEvidence('src/a.ts') },
          { ...anotherRepository, values: {}, producer: 'reader', producerVersion: '1' },
          { ...anotherFile, values: { text: 'same path, separate repository' }, producer: 'reader', producerVersion: '1', evidence: [...fileEvidence('src/z.ts'), ...fileEvidence('src/a.ts')] },
        ],
        removals: [{ ...fileRef('src/retired.ts'), producer: 'reader', evidence: fileEvidence('src/retired.ts') }],
        edges: [
          { kind: 'code.file-link', from: fileRef('src/a.ts'), to: fileRef('src/b.ts'), discriminator: 'line:2', values: { text: 'first link' }, producer: 'reader', producerVersion: '1', evidence: fileEvidence('src/a.ts') },
          { kind: 'code.file-link', from: fileRef('src/b.ts'), to: fileRef('src/c.ts'), discriminator: 'line:4', values: { text: null }, producer: 'reader', producerVersion: '1', evidence: fileEvidence('src/b.ts') },
        ],
      }, 1);
    });
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract, otherSource);
      await publishGraphDrafts(tx, partitionContract, { vertices: [
        { ...fileRef('src/a.ts'), values: { text: 'another source' }, producer: 'reader', producerVersion: '1', evidence: fileEvidence('src/a.ts') },
      ], removals: [] }, 1);
    });
    const kinds = ['code.file'];
    const edgeKinds = ['code.file-link', 'code.file-repository'];
    const expected = await oldProducerFacts(owner, partitionContract, TEST_SOURCE_UID, kinds, edgeKinds);
    expect(expected.vertices).toHaveLength(4);
    expect(expected.edges).toHaveLength(6);
    expect(expected.vertices.every(vertex => vertex.keyEdges?.repository?.kind === 'code.repository' && vertex.evidence?.commit === 'fixture-commit')).toBe(true);
    expect(expected.vertices.find(vertex => vertex.keyEdges?.repository?.key.name === 'another')?.evidence?.path).toBe('src/z.ts');
    const actual = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, kinds, edgeKinds);
    const { revisions: _revisions, coverage: _coverage, ...held } = actual;
    expect(JSON.stringify(held)).toBe(JSON.stringify(expected));
    const keys = [{ path: 'src/a.ts' }, { path: 'src/retired.ts' }];
    const selected = (key: PluginKeyValues) => keys.some(({ path }) => path === key.path);
    const scoped = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, kinds, edgeKinds, {
      kind: 'code.file', keys, ownedEdges: [
        { kind: 'code.file-link', from: 'code.file', to: 'code.file' },
        { kind: 'code.file-repository', from: 'code.file', to: 'code.repository' },
      ],
    });
    expect(scoped.vertices).toEqual(expected.vertices.filter(vertex => selected(vertex.key)));
    expect(scoped.edges).toEqual(expected.edges.filter(edge => selected(edge.from.key)));
    expect(scoped.vertices.map(vertex => vertex.values?.text).sort()).toEqual(['overwritten', 'same path, separate repository']);
    expect(scoped.revisions).toEqual(actual.revisions.filter(({ subject }) => selected(subject.sort === 'vertex' ? subject.key : subject.from.key)));
    expect(scoped.revisions.some(({ subject }) => subject.sort === 'vertex' && subject.key.path === 'src/retired.ts')).toBe(true);
    expect(scoped.coverage).toEqual({ vertices: { kind: 'code.file', keys }, edges: edgeKinds });
  } finally { await owner.close(); }
}, 30_000);

test('own facts name every covered subject\u2019s stream position, a retracted subject and its key edge included', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    await publishFiles(owner, ['src/a.ts', 'src/b.ts']);
    const before = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], []);
    const vertexSubjects = before.revisions.filter(revision => revision.subject.sort === 'vertex');
    expect(vertexSubjects.map(revision => revision.subject.sort === 'vertex' ? revision.subject.key['path'] : undefined).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(vertexSubjects.every(revision => revision.subject.sort === 'vertex' && revision.subject.keyEdges?.['repository']?.kind === 'code.repository' && /^[0-9]+$/u.test(revision.recordedSequence))).toBe(true);
    const sequenceOf = (path: string): string => before.revisions.find(revision => revision.subject.sort === 'vertex' && revision.subject.key['path'] === path)!.recordedSequence;
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, { vertices: [], removals: [{ ...fileRef('src/b.ts'), producer: 'reader' }] }, 1);
    });
    const after = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], []);
    expect(after.vertices.map(vertex => vertex.key['path'])).toEqual(['src/a.ts']);
    // A withdrawn subject stays in the stream: its key edge was retracted with it, so the parent role is read from the
    // rows the graph holds, never from an active assertion.
    const withdrawn = after.revisions.find(revision => revision.subject.sort === 'vertex' && revision.subject.key['path'] === 'src/b.ts');
    expect(withdrawn).toBeDefined();
    expect(withdrawn!.subject).toEqual({ sort: 'vertex', kind: 'code.file', key: { path: 'src/b.ts' }, keyEdges: { repository: { kind: 'code.repository', key: { name: 'fixture' } } } });
    expect(BigInt(withdrawn!.recordedSequence) > BigInt(sequenceOf('src/b.ts'))).toBe(true);
    expect(sequenceOf('src/a.ts')).toBe(after.revisions.find(revision => revision.subject.sort === 'vertex' && revision.subject.key['path'] === 'src/a.ts')!.recordedSequence);
    // A subject this source never asserted is named by no revision at all: a batch states that absence itself.
    expect(after.revisions.some(revision => revision.subject.sort === 'vertex' && revision.subject.key['path'] === 'src/never.ts')).toBe(false);
  } finally { await owner.close(); }
}, 30_000);

test('producer fact scope selects only owned endpoint triples, including a read-only owner', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    await publishFiles(owner, ['src/a.ts']);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, { vertices: [], removals: [], edges: [
        { kind: 'fixture.snapshot-about', from: { kind: 'fixture.snapshot', key: { digest } }, to: fileRef('src/a.ts'), producer: 'reader', producerVersion: '1' },
      ] }, 1);
    });
    const scopedProducerFacts = producerFacts as (owner: DatabaseOwner, contract: GraphContract, sourceUid: string, kinds: readonly string[], edgeKinds: readonly string[], scope: { readonly kind: string; readonly ownedEdges?: readonly { kind: string; from: string; to: string }[] }) => ReturnType<typeof producerFacts>;
    const supportEdges = ['fixture.snapshot-about'];
    const ownedEdges = [{ kind: 'fixture.snapshot-about', from: 'fixture.snapshot', to: 'code.file' }];
    const unscoped = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, [], supportEdges);
    expect(unscoped.edges).toHaveLength(1);
    expect(unscoped.edges[0]).toMatchObject({ from: { kind: 'fixture.snapshot', key: { digest } }, to: fileRef('src/a.ts') });
    const sourceScope = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, ['fixture.snapshot'], supportEdges, { kind: 'code.gitlink', ownedEdges: [] });
    expect(sourceScope.vertices).toEqual([]);
    expect(sourceScope.edges).toEqual([]);
    const targetScope = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], supportEdges, { kind: 'code.file', ownedEdges });
    expect(targetScope.edges).toEqual(unscoped.edges);
    const reader = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, [], supportEdges, { kind: 'reader.index', ownedEdges });
    expect(reader.edges).toEqual(unscoped.edges);
    const neitherEndpoint = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, ['fixture.snapshot'], ['code.file-repository'], { kind: 'fixture.snapshot' });
    expect(neitherEndpoint.edges).toEqual([]);
  } finally { await owner.close(); }
}, 30_000);

test('producer facts filter partition keys and evidence paths before returning own facts and edges', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    await publishFiles(owner, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
    const scopedProducerFacts = producerFacts as (owner: DatabaseOwner, contract: GraphContract, sourceUid: string, kinds: readonly string[], edgeKinds: readonly string[], scope: { readonly kind: string; readonly keys?: readonly PluginKeyValues[]; readonly paths?: readonly string[]; readonly ownedEdges?: readonly { kind: string; from: string; to: string }[] }) => ReturnType<typeof producerFacts>;
    const keys = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-repository'], { kind: 'code.file', ownedEdges: [{ kind: 'code.file-repository', from: 'code.file', to: 'code.repository' }], keys: [{ path: 'src/b.ts' }] });
    expect(keys.vertices.map(vertex => vertex.key)).toEqual([{ path: 'src/b.ts' }]);
    expect(keys.edges.map(edge => edge.from.key)).toEqual([{ path: 'src/b.ts' }]);
    const paths = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-repository'], { kind: 'code.file', ownedEdges: [{ kind: 'code.file-repository', from: 'code.file', to: 'code.repository' }], paths: ['src/c.ts'] });
    expect(paths.vertices.map(vertex => vertex.key)).toEqual([{ path: 'src/c.ts' }]);
    expect(paths.edges.map(edge => edge.from.key)).toEqual([{ path: 'src/c.ts' }]);
    const empty = await scopedProducerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-repository'], { kind: 'code.file', ownedEdges: [{ kind: 'code.file-repository', from: 'code.file', to: 'code.repository' }], keys: [] });
    expect(empty).toEqual({ vertices: [], edges: [], revisions: [], coverage: { vertices: { kind: 'code.file', keys: [] }, edges: ['code.file-repository'] } });
  } finally { await owner.close(); }
}, 30_000);

test('a read of one partition names the position of an own-kind support it resolved', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    // src/a.ts stands in the neighbouring partition; the link from this partition's key makes the read resolve it.
    await publishFiles(owner, ['src/a.ts', 'src/b.ts']);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, { vertices: [], removals: [], edges: [
        { kind: 'code.file-link', from: fileRef('src/b.ts'), to: fileRef('src/a.ts'), discriminator: 'line:2', producer: 'reader', producerVersion: '1' },
      ] }, 1);
    });
    const scope = { kind: 'code.file', ownedEdges: [{ kind: 'code.file-link', from: 'code.file', to: 'code.file' }], keys: [{ path: 'src/b.ts' }], supportKeys: true };
    const read = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-link'], scope);
    expect(read.vertices.map(vertex => vertex.key['path']).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    const positions = read.revisions.flatMap(revision => revision.subject.sort === 'vertex' ? [[String(revision.subject.key['path']), revision.recordedSequence] as const] : []);
    expect(positions.map(([path]) => path).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    // A batch that touches the support carries the sequence the stream holds, never a claim that it was never asserted.
    expect(batchPreconditions({ vertices: [fileRef('src/a.ts')] }, 'code.file', read)).toEqual([
      { subject: { sort: 'vertex', kind: 'code.file', key: { path: 'src/a.ts' }, keyEdges: { repository } }, recordedSequence: positions.find(([path]) => path === 'src/a.ts')![1] },
    ]);
  } finally { await owner.close(); }
}, 30_000);

test('a commit partition reads only its keys and directly witnessed own-kind support', async () => {
  const kind = 'code.commit';
  const relation = 'code.parent';
  const commitContract: GraphContract = {
    vertex: [{
      name: kind, table: generatedTableName(kind, 'vertex'), capability: 'reader', key: ['hash'],
      fields: [{ name: 'hash', type: 'text' }, { name: 'text', type: 'text' }],
      evidence: { immutable: true, digestField: 'hash' },
    }],
    edge: [{ ...contract.edge[0]!, name: relation, from: [kind], to: [kind], fields: [] }],
    dictionary: [],
  };
  const owner = await createTestDatabaseOwner({ graphContract: commitContract });
  const commit = (hash: string) => ({ kind, key: { hash } });
  const parent = (from: string, to: string) => ({ kind: relation, from: commit(from), to: commit(to), producer: 'reader', producerVersion: '1' });
  const publish = (hashes: string[], edges: ReturnType<typeof parent>[] = []) => owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, commitContract);
    await publishGraphDrafts(tx, commitContract, {
      vertices: hashes.map(hash => ({
        ...commit(hash), values: { text: hash }, producer: 'reader', producerVersion: '1',
        ...(hash === 'selected' ? { evidence: [{ target: commit('evidence'), locator: { commit: 'evidence' } }] } : {}),
      })),
      edges, removals: [],
    }, 1);
  });
  const scope = { kind, keys: [commit('selected').key], ownedEdges: [{ kind: relation, from: kind, to: kind }], supportKeys: true };
  async function measure() {
    const measured = recordingOwner(owner);
    const facts = await producerFacts(measured.owner, commitContract, TEST_SOURCE_UID, [kind], [relation], scope);
    expect(facts.vertices.map(vertex => vertex.key.hash).sort()).toEqual(['evidence', 'parent', 'selected']);
    expect(facts.revisions.flatMap(({ subject }) => subject.sort === 'vertex' ? [subject.key.hash] : []).sort()).toEqual(['evidence', 'parent', 'selected']);
    expect(facts.vertices.find(vertex => vertex.key.hash === 'selected')?.evidence?.target).toEqual(commit('evidence'));
    expect(facts.edges.map(edge => [edge.from.key.hash, edge.to.key.hash])).toEqual([['selected', 'parent']]);
    return { facts, candidates: measured.assertionCandidates(), initialRows: measured.candidateRows(), assertions: measured.assertionRows(), statements: measured.queries.length };
  }
  try {
    await publish(['parent', 'evidence', 'grandparent']);
    await publish(['selected'], [parent('selected', 'parent'), parent('parent', 'grandparent')]);
    const small = await measure();
    await publish(Array.from({ length: 200 }, (_, index) => `unrelated-${index}`));
    const large = await measure();
    expect(small.candidates).toBe(4);
    expect(small.initialRows).toBe(2);
    expect(large.candidates).toBe(small.candidates);
    expect(large.assertions).toBeGreaterThan(0);
    expect(large).toEqual(small);
  } finally { await owner.close(); }
}, 30_000);

test('a reconciliation answer states the subjects it covered, and a batch claims nothing about one it did not', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    // The neighbouring partition asserted src/a.ts; this partition's own key stands in no assertion of its own yet.
    await publishFiles(owner, ['src/a.ts']);
    const scope = { kind: 'code.file', ownedEdges: [{ kind: 'code.file-link', from: 'code.file', to: 'code.file' }], keys: [{ path: 'src/b.ts' }], supportKeys: true };
    const before = await producerFacts(owner, partitionContract, TEST_SOURCE_UID, ['code.file'], ['code.file-link'], scope);
    expect(before.vertices).toEqual([]);
    expect(before.revisions).toEqual([]);
    expect(before.coverage).toEqual({ vertices: { kind: 'code.file', keys: [{ path: 'src/b.ts' }] }, edges: ['code.file-link'] });
    // The batch this read decides adds the partition's key, the neighbouring support and the link between them. src/a.ts
    // already stands in the other partition's stream, so the batch must claim nothing about it: the read did not cover it.
    const conditions = batchPreconditions({
      vertices: [{ ...fileRef('src/b.ts'), values: { text: 'contents of src/b.ts' } }, fileRef('src/a.ts')],
      edges: [{ kind: 'code.file-link', from: fileRef('src/b.ts'), to: fileRef('src/a.ts'), discriminator: 'line:2' }],
    }, 'code.file', before);
    expect(conditions).toEqual([
      { subject: { sort: 'edge', kind: 'code.file-link', from: fileRef('src/b.ts'), to: fileRef('src/a.ts'), discriminator: 'line:2' } },
      { subject: { sort: 'vertex', kind: 'code.file', key: { path: 'src/b.ts' }, keyEdges: { repository } } },
    ]);
  } finally { await owner.close(); }
}, 30_000);

test('a path-limited read names the position of every subject it returns, the path in its evidence', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'fixture.snapshot', key: { digest }, values: { content: retained }, producer: 'reader', producerVersion: '1' },
          item('inside', 'selected'),
          { ...item('outside', 'elsewhere'), evidence: [{ target: { kind: 'fixture.snapshot', key: { digest } }, locator: { path: 'elsewhere/items.ts', lineStart: 2, lineEnd: 4 } }] },
        ], removals: [] }, 1);
    });
    const read = await producerFacts(owner, contract, TEST_SOURCE_UID, ['fixture.item'], [], { kind: 'fixture.item', paths: ['src'] });
    expect(read.vertices.map(vertex => vertex.key['name'])).toEqual(['inside']);
    // The subject the answer returns carries the position the stream holds, read from the path its evidence names.
    expect(read.revisions.map(revision => revision.subject.sort === 'vertex' ? revision.subject.key['name'] : '')).toEqual(['inside']);
    // A path-limited read cannot enumerate the keys it covered, so it vouches for no absent subject.
    expect(read.coverage).toEqual({ vertices: { kind: 'fixture.item', keys: [] }, edges: [] });
  } finally { await owner.close(); }
}, 30_000);

test('unsupportedEvidenceTargets resolves sources in constant batched SQL queries and preserves source identity', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: partitionContract });
  try {
    const bindings = new Map<string, SemanticBinding>([
      ['evidence-support', { kind: 'fixture.snapshot', fields: {}, edges: { about: { kind: 'fixture.snapshot-about', direction: 'from', line: 1 } }, line: 1 }],
    ]);
    const repoA = { kind: 'code.repository', key: { name: 'A' } };
    const repoB = { kind: 'code.repository', key: { name: 'B' } };
    const fileIn = (repo: typeof repoA, path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { repository: repo } });
    const sharedBody = 'shared-readme-content';
    const sharedDigest = sha256Hex(Buffer.from(sharedBody));
    const sharedSnap = { kind: 'fixture.snapshot', key: { digest: sharedDigest } };
    const extraCount = 40;
    const extraSnaps = Array.from({ length: extraCount }, (_, i) => {
      const content = `extra-file-${i}`;
      return { path: `src/extra-${i}.ts`, content, digest: sha256Hex(Buffer.from(content)) };
    });
    const newBody = 'updated-readme-A';
    const newDigest = sha256Hex(Buffer.from(newBody));

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, {
        vertices: [
          { ...sharedSnap, values: { content: sharedBody }, producer: 'reader', producerVersion: '1' },
          { kind: 'fixture.snapshot', key: { digest: newDigest }, values: { content: newBody }, producer: 'reader', producerVersion: '1' },
          ...extraSnaps.map(item => ({ kind: 'fixture.snapshot', key: { digest: item.digest }, values: { content: item.content }, producer: 'reader', producerVersion: '1' })),
          { ...repoA, values: {}, producer: 'reader', producerVersion: '1' },
          { ...repoB, values: {}, producer: 'reader', producerVersion: '1' },
          { ...fileIn(repoA, 'README.md'), values: { text: sharedBody }, producer: 'reader', producerVersion: '1' },
          { ...fileIn(repoB, 'README.md'), values: { text: sharedBody }, producer: 'reader', producerVersion: '1' },
          ...extraSnaps.map(item => ({ ...fileIn(repoB, item.path), values: { text: item.content }, producer: 'reader', producerVersion: '1' })),
        ],
        edges: [
          { kind: 'code.file-repository', from: fileIn(repoA, 'README.md'), to: repoA, producer: 'reader', producerVersion: '1' },
          { kind: 'code.file-repository', from: fileIn(repoB, 'README.md'), to: repoB, producer: 'reader', producerVersion: '1' },
          ...extraSnaps.map(item => ({ kind: 'code.file-repository', from: fileIn(repoB, item.path), to: repoB, producer: 'reader', producerVersion: '1' })),
          { kind: 'fixture.snapshot-about', from: sharedSnap, to: fileIn(repoA, 'README.md'), producer: 'reader', producerVersion: '1' },
          { kind: 'fixture.snapshot-about', from: sharedSnap, to: fileIn(repoB, 'README.md'), producer: 'reader', producerVersion: '1' },
          ...extraSnaps.map(item => ({ kind: 'fixture.snapshot-about', from: { kind: 'fixture.snapshot', key: { digest: item.digest } }, to: fileIn(repoB, item.path), producer: 'reader', producerVersion: '1' })),
        ],
        removals: [],
      }, 1);
    });

    // A updates README.md (retracts A support for sharedSnap), while B still supports sharedSnap and all extra files.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, partitionContract);
      await publishGraphDrafts(tx, partitionContract, {
        vertices: [],
        edges: [
          { kind: 'fixture.snapshot-about', from: { kind: 'fixture.snapshot', key: { digest: newDigest } }, to: fileIn(repoA, 'README.md'), producer: 'reader', producerVersion: '1' },
        ],
        edgeRemovals: [
          { kind: 'fixture.snapshot-about', from: sharedSnap, to: fileIn(repoA, 'README.md'), producer: 'reader' },
        ],
        removals: [],
      }, 1);
    });

    const smallMeasured = recordingOwner(owner);
    const smallResult = await unsupportedEvidenceTargets(smallMeasured.owner, partitionContract, bindings, [
      { target: sharedSnap, source: fileIn(repoA, 'README.md') },
      { target: sharedSnap, source: fileIn(repoB, 'README.md') },
    ]);
    expect(smallResult).toEqual([{ target: sharedSnap, source: fileIn(repoA, 'README.md') }]);
    expect(await unsupportedEvidenceTargets(owner, partitionContract, bindings, [
      { target: sharedSnap, source: fileIn(repoB, 'README.md') },
    ])).toEqual([]);

    const largeMeasured = recordingOwner(owner);
    const largeResult = await unsupportedEvidenceTargets(largeMeasured.owner, partitionContract, bindings, [
      { target: sharedSnap, source: fileIn(repoA, 'README.md') },
      { target: sharedSnap, source: fileIn(repoB, 'README.md') },
      ...extraSnaps.map(item => ({ target: { kind: 'fixture.snapshot', key: { digest: item.digest } }, source: fileIn(repoB, item.path) })),
    ]);
    expect(largeResult).toEqual([{ target: sharedSnap, source: fileIn(repoA, 'README.md') }]);
    // Query count must remain constant regardless of how many files/sources are checked.
    expect(largeMeasured.queries.length).toBe(smallMeasured.queries.length);
    expect(smallMeasured.queries.length).toBeLessThanOrEqual(12);

    // Unbound legacy sharedSnap is ambiguous (A retired, B active) so it requires re-verification; sole active extraSnap does not.
    const legacy = await unsupportedEvidenceTargets(owner, partitionContract, bindings, [
      sharedSnap,
      { kind: 'fixture.snapshot', key: { digest: extraSnaps[0]!.digest } },
    ]);
    expect(legacy).toEqual([sharedSnap]);
  } finally { await owner.close(); }
}, 30_000);
