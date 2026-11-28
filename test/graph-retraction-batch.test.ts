import { createHash } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import * as crypto from 'node:crypto';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { pinContext } from '../src/graph/context.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';

const producer = { producer: 'fixture', producerVersion: '1' };
const labels = { en: { out: 'relates to', in: 'related from' }, ru: { out: 'связан с', in: 'связь из' } };
const otherSource = '019a0000-0000-7000-8000-000000000004';
const key = { name: 'name', type: 'text' } as const;
const text = { name: 'text', type: 'text' } as const;
const graph: GraphContract = {
  vertex: [
    { name: 'retire.root', table: generatedTableName('retire.root','vertex'), key: ['name'], fields: [key, text], capability: 'fixture' },
    ...(['cascade', 'restrict'] as const).map(onDelete => ({
      name: 'retire.' + onDelete, table: generatedTableName('retire.' + onDelete,'vertex'), key: ['name'], fields: [key],
      keyEdges: [{ role: 'root', edge: 'retire.' + onDelete + '-root', direction: 'from' as const, onDelete }], capability: 'fixture',
    })),
    { name: 'retire.snapshot', table: generatedTableName('retire.snapshot','vertex'), key: ['digest'],
      fields: [{ name: 'digest', type: 'text' }, { name: 'content', type: 'text' }], capability: 'fixture',
      evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } },
  ],
  edge: [
    ...(['cascade', 'restrict'] as const).map(kind => ({
      name: 'retire.' + kind + '-root', from: ['retire.' + kind], to: ['retire.root'], fields: [], labels,
      repeats: false, cardinality: { from: 'many' as const, to: 'one' as const }, capability: 'fixture',
    })),
    { name: 'retire.link', from: ['retire.root'], to: ['retire.root'], fields: [text], labels,
      repeats: false, cardinality: { from: 'many', to: 'many' }, capability: 'fixture' },
  ],
  dictionary: [],
};
const root = (name: string) => ({ kind: 'retire.root', key: { name }, ...producer });
const child = (kind: 'cascade' | 'restrict', parent: ReturnType<typeof root>) => ({
  kind: 'retire.' + kind, key: { name: kind }, keyEdges: { root: parent }, ...producer,
});

test('batch retirement keeps language streams, prior valid and recorded views, and immutable evidence', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const a = root('a'), b = root('b'), c = root('c');
    const content = 'One immutable line.';
    const snapshot = { kind: 'retire.snapshot', key: { digest: createHash('sha256').update(content).digest('hex') }, ...producer };
    const evidence = [{ target: snapshot, locator: { start: 0, end: 3 } }];
    const link = { kind: 'retire.link', from: a, to: b, ...producer };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      const validFrom = '2020-01-01T00:00:00Z';
      for (const lang of ['en', 'ru']) await publishGraphDrafts(tx, graph, {
        vertices: [{ ...snapshot, values: { content }, validFrom }, ...[a, b, c].map(ref => ({ ...ref, values: { text: lang }, lang, validFrom, evidence }))],
        edges: [{ ...link, values: { text: lang }, lang, validFrom, evidence }], removals: [],
      });
      await bindTestWriteCapability(tx, graph, otherSource);
      await publishGraphDrafts(tx, graph, {
        vertices: [a, b].map(ref => ({ ...ref, values: { text: 'theirs' }, lang: 'en', validFrom })),
        edges: [{ ...link, values: { text: 'theirs' }, lang: 'en', validFrom }], removals: [],
      });
    });
    const { branch, recordedAt } = await owner.transaction('write', async tx => ({
      branch: Number(await pinContext(tx, '1', 'before-retirement')),
      recordedAt: (await tx.query<{ at: string }>('SELECT clock_timestamp()::text AS at')).rows[0]!.at,
    }));
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      expect(await publishGraphDrafts(tx, graph, { vertices: [], removals: [{ ...a, evidence }, { ...b, evidence }, { ...c, evidence }] })).toBe(3);
    });
    await owner.run(async tx => {
      const validAt = '2099-01-01T00:00:00Z';
      for (const [sort, kind, expected] of [['vertex', 'retire.root', 3], ['edge', 'retire.link', 1]] as const) {
        const read = (at: string, recorded?: string, context = 1) =>
          loadAssertions(tx, sort, kind, ['text', '$exists'], undefined, { validAt: at, recordedAt: recorded, contexts: [context] });
        const before = await read('2021-01-01T00:00:00Z');
        const countOwn = (rows: typeof before, language: string) =>
          rows.filter(row => row.active && row.source === TEST_SOURCE_UID && row.property === 'text' && row.language === language).length;
        expect(countOwn(before, 'en')).toBe(expected);
        expect(countOwn(before, 'ru')).toBe(expected);
        expect(countOwn(await read(validAt, recordedAt), 'ru')).toBe(expected);
        expect(countOwn(await read(validAt, undefined, branch), 'ru')).toBe(expected);
        const after = await read(validAt);
        expect(countOwn(after, 'en')).toBe(0);
        expect(countOwn(after, 'ru')).toBe(0);
        expect(after.filter(row => row.active && row.source === otherSource && row.property === 'text').map(row => row.value))
          .toEqual(sort === 'vertex' ? ['theirs', 'theirs'] : ['theirs']);
        const retractions = after.filter(row => row.operation === 'retract' && row.property === 'text');
        // The first endpoint's retirement withdraws the caller's two language streams; the second endpoint asks for the
        // same, already withdrawn streams and writes nothing — one stream is retracted once.
        expect(retractions).toHaveLength(sort === 'vertex' ? 6 : 2);
        for (const row of retractions) expect(row.evidenceAttachments).toHaveLength(1);
        expect(after.filter(row => row.operation === 'assert' && row.property === 'text' && row.source === TEST_SOURCE_UID)
          .every(row => row.evidenceAttachments.length === 1)).toBe(true);
      }
      expect((await loadAssertions(tx, 'vertex', 'retire.snapshot', ['content'])).map(row => row.value)).toEqual([content]);
    });
  } finally { await owner.close(); }
});

test('a retirement withdraws only the streams this source holds and leaves another source\'s edge as it stands', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const mine = root('mine'), theirs = root('theirs');
    const link = { kind: 'retire.link', from: mine, to: theirs, ...producer };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, { vertices: [mine, { ...theirs, values: { text: 'ours' }, lang: 'en' }], edges: [{ ...link, values: { text: 'ours' }, lang: 'en' }], removals: [] });
    });
    // The removing source states the vertex itself and holds no permission on the edge kind at all: the link is the
    // other source's stream, and a retraction of it is neither written nor demanded of a capability it never had.
    const retired = await owner.transaction('write', async tx => {
      const held = await bindTestWriteCapability(tx, graph, otherSource);
      await publishGraphDrafts(tx, graph, { vertices: [{ ...theirs, values: { text: 'theirs' }, lang: 'en' }], removals: [] });
      bindWriteCapability(tx, { ...held, permissions: held.permissions.filter(permission => permission.kind !== 'retire.link') });
      return await publishGraphDrafts(tx, graph, { vertices: [], removals: [theirs] });
    });
    expect(retired).toBe(1);
    await owner.run(async tx => {
      const validAt = '2099-01-01T00:00:00Z';
      const edges = await loadAssertions(tx, 'edge', 'retire.link', ['text', '$exists'], undefined, { validAt });
      // No phantom retraction stream of the removing source stands on another source's edge.
      expect(edges.filter(row => row.source === otherSource)).toEqual([]);
      expect(edges.filter(row => row.active && row.property === 'text').map(row => [row.source, row.value])).toEqual([[TEST_SOURCE_UID, 'ours']]);
      expect(edges.filter(row => row.active && row.property === '$exists')).toHaveLength(1);
      const vertices = await loadAssertions(tx, 'vertex', 'retire.root', ['text', '$exists'], undefined, { validAt });
      const theirsUid = (await tx.query<{ uid: string }>(`SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='retire.root' AND n.key->>'name'='theirs'`)).rows[0]!.uid;
      const onTheirs = (row: (typeof vertices)[number]) => row.subject.type === 'vertex' && row.subject.uid === theirsUid;
      // Its own streams are withdrawn, and the other source's statement on the same vertex stands.
      expect(vertices.filter(row => onTheirs(row) && row.operation === 'retract' && row.source === otherSource && row.property === 'text')).toHaveLength(1);
      expect(vertices.filter(row => onTheirs(row) && row.active && row.property === 'text').map(row => [row.source, row.value])).toEqual([[TEST_SOURCE_UID, 'ours']]);
      // Both existence streams decide for themselves: the removing source's is retracted, the other source's stands.
      expect(vertices.filter(row => onTheirs(row) && row.active && row.property === '$exists').map(row => row.source)).toEqual([TEST_SOURCE_UID]);
      expect(vertices.filter(row => onTheirs(row) && row.operation === 'retract' && row.property === '$exists').map(row => row.source)).toEqual([otherSource]);
    });
  } finally { await owner.close(); }
});

test('a pinned child retires a vertex its base stated, and the base keeps it', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const inherited = root('inherited');
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, { vertices: [{ ...inherited, values: { text: 'base' }, lang: 'en' }], removals: [] });
    });
    const branch = await owner.transaction('write', async tx => Number(await pinContext(tx, '1', 'retire-in-child')));
    const retired = await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph, TEST_SOURCE_UID, branch);
      return await publishGraphDrafts(tx, graph, { vertices: [], removals: [inherited] }, branch);
    });
    expect(retired).toBe(1);
    await owner.run(async tx => {
      const id = (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='retire.root' AND n.key->>'name'='inherited'`)).rows[0]!.id;
      const active = async (context: number) => (await tx.query<{ active: boolean }>(`SELECT graph_vertex_active($1::bigint,'retire.root',$2::bigint) AS active`, [id, context])).rows[0]!.active;
      // The inherited stream is masked in the pinned layer alone, so the identity stays active in its base.
      expect(await active(branch)).toBe(false);
      expect(await active(1)).toBe(true);
      const retractions = (await tx.query<{ context: string; operation: string }>(`SELECT a.context_id::text AS context,a.operation FROM assertion a JOIN assertion_vertex_subject s USING(assertion_id)
        WHERE a.property='$exists' AND s.subject_edge_id IN (SELECT e.id FROM edge e WHERE e.to_node=$1::bigint AND e.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject'))
        ORDER BY a.recorded_sequence DESC`, [id])).rows;
      expect(retractions[0]).toEqual({ context: String(branch), operation: 'retract' });
    });
  } finally { await owner.close(); }
});

test('an explicit edge removal without permission on the edge is refused', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const left = root('left'), right = root('right');
    const link = { kind: 'retire.link', from: left, to: right, ...producer };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, { vertices: [left, right], edges: [{ ...link, values: { text: 'ours' }, lang: 'en' }], removals: [] });
    });
    const refused = await owner.transaction('write', async tx => {
      const held = await bindTestWriteCapability(tx, graph, otherSource);
      bindWriteCapability(tx, { ...held, permissions: held.permissions.filter(permission => permission.kind !== 'retire.link') });
      return await publishGraphDrafts(tx, graph, { vertices: [], removals: [], edgeRemovals: [link] }).catch((error: unknown) => error);
    });
    // A named edge is an explicit request, judged by this source's capability even when it holds no stream on the edge.
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain('FORBIDDEN_SOURCE: retire.link.$exists');
  } finally { await owner.close(); }
});

test('an authorized explicit edge removal with no own stream withdraws nothing', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const left = root('left'), right = root('right');
    const link = { kind: 'retire.link', from: left, to: right, ...producer };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, { vertices: [left, right], edges: [{ ...link, values: { text: 'ours' }, lang: 'en' }], removals: [] });
    });
    const edgeAssertions = async () => await owner.run(async tx => (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM assertion a JOIN assertion_edge_subject s USING(assertion_id)
      JOIN edge e ON e.id=s.edge_id JOIN entity k ON k.id=e.entity_id WHERE k.name='retire.link'`)).rows[0]!.n);
    const before = await edgeAssertions();
    const written = await owner.transaction('write', async tx => {
      // Authorized for the kind, but the edge carries only the other source's streams.
      await bindTestWriteCapability(tx, graph, otherSource);
      return await publishGraphDrafts(tx, graph, { vertices: [], removals: [], edgeRemovals: [link] });
    });
    expect(written).toBe(0);
    expect(await edgeAssertions()).toBe(before);
    await owner.run(async tx => {
      const edges = await loadAssertions(tx, 'edge', 'retire.link', ['text', '$exists'], undefined, { validAt: '2099-01-01T00:00:00Z' });
      expect(edges.filter(row => row.source === otherSource)).toEqual([]);
      expect(edges.filter(row => row.active && row.property === '$exists').map(row => row.source)).toEqual([TEST_SOURCE_UID]);
    });
  } finally { await owner.close(); }
});

test('batch retirement honours earlier removals before RESTRICT and rolls back a mid-batch refusal', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const first = root('first'), protectedRoot = root('protected'), cascadingRoot = root('cascading');
    const protectedChild = child('restrict', protectedRoot), cascadingChild = child('cascade', cascadingRoot);
    const retire = (removals: Parameters<typeof publishGraphDrafts>[2]['removals']) =>
      owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, graph);
        return await publishGraphDrafts(tx, graph, { vertices: [], removals });
      });
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, { vertices: [first, protectedRoot, protectedChild, cascadingRoot, cascadingChild], removals: [] });
    });
    const history = async () => await owner.run(async tx => (await tx.query<{ kind: string; name: string }>(
      `SELECT k.name AS kind, n.key->>'name' AS name FROM assertion a JOIN assertion_vertex_subject s USING(assertion_id)
       JOIN edge e ON e.id=s.subject_edge_id JOIN node n ON n.id=e.to_node JOIN entity k ON k.id=n.entity_id
       WHERE a.operation='retract' AND a.property='$exists' ORDER BY a.recorded_sequence`,
    )).rows);
    await expect(retire([first, cascadingRoot, protectedRoot])).rejects.toThrow('PARENT_DELETE_RESTRICTED retire.restrict.root');
    expect(await history()).toEqual([]);
    expect(await retire([first, protectedChild, protectedRoot, cascadingRoot])).toBe(4);
    expect(await history()).toEqual([
      { kind: 'retire.root', name: 'first' },
      { kind: 'retire.restrict', name: 'restrict' },
      { kind: 'retire.root', name: 'protected' },
      { kind: 'retire.cascade', name: 'cascade' },
      { kind: 'retire.root', name: 'cascading' },
    ]);
  } finally { await owner.close(); }
});

async function measure(count: number) {
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  try {
    const roots = Array.from({ length: count }, (_, i) => root('retired-' + i));
    const anchor = root('kept');
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      await publishGraphDrafts(tx, graph, {
        vertices: [anchor, ...roots], edges: roots.map(from => ({ kind: 'retire.link', from, to: anchor, ...producer })), removals: [],
      });
      // Unrelated assertions live in the same property and source as the outgoing roots.
      await publishGraphDrafts(tx, graph, {
        vertices: Array.from({ length: 200 }, (_, i) => ({ ...root('history-' + i), values: { text: 'past' }, lang: 'en' })), removals: [],
      });
    });
    return await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      const query = tx.query.bind(tx);
      const languageCalls: { sql: string; parameters?: readonly unknown[] }[] = [];
      let statements = 0, preparations = 0;
      const original = crypto.createHash;
      const spy = spyOn(crypto, 'createHash').mockImplementation(((...args: Parameters<typeof createHash>) => {
        if (new Error().stack?.includes('preparePublicationContract')) preparations++;
        return original(...args);
      }) as typeof createHash);
      tx.query = async (sql, parameters) => {
        statements++;
        if (sql.includes('AS language')) {
          languageCalls.push({ sql, parameters });
        }
        return await query(sql, parameters);
      };
      try {
        expect(await publishGraphDrafts(tx, graph, { vertices: [], removals: roots })).toBe(count);
      } finally {
        tx.query = query;
        spy.mockRestore();
      }
      expect(languageCalls.length).toBeGreaterThan(0);
      expect(languageCalls.length).toBeLessThanOrEqual(2);
      for (const { sql, parameters } of languageCalls) {
        const result = await query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, parameters);
        type Plan = { 'Relation Name'?: string; 'Node Type': string; 'Index Cond'?: string; Plans?: Plan[] };
        const plans = (node: Plan): Plan[] => [node, ...(node.Plans ?? []).flatMap(plans)];
        const headers = plans((result.rows[0]!['QUERY PLAN'] as { Plan: Plan }[])[0]!.Plan)
          .filter(node => node['Relation Name'] === 'assertion');
        expect(headers.length).toBeGreaterThan(0);
        for (const header of headers) {
          expect(header['Node Type']).toContain('Index');
          expect(header['Index Cond']).toContain('assertion_id');
        }
      }
      return { statements, preparations, languageCalls: languageCalls.length };
    });
  } finally { await owner.close(); }
}

test('independent retirements reuse the writer contract and bound language lookups to assertion identities', async () => {
  const small = await measure(3);
  const large = await measure(40);
  expect(large).toEqual(small);
  expect(large.preparations).toBeLessThanOrEqual(1);
  expect(large.statements).toBeLessThanOrEqual(12);
});
