import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';
import { pinContext } from '../src/graph/context.js';
import { publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { activeExistenceSql, activeSubjectsSql, loadAssertionsBatch } from '../src/graph/assertion-read.js';
import { resolveDuplicate, unmerge } from '../src/graph/merges.js';
import { contract, fixture } from './dispute-merge-fixture.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';

/**
 * Item 25's active subjects read as one set must agree with the correlated existence test in every selector shape the
 * reader passes: the same rows, never a smaller set and never one the reference refuses (madarch-47vw).
 */
const declared: GraphContract = withAssertionContract({
  vertex: [
    { name: 'probe', table: generatedTableName('probe', 'vertex'), key: ['name'], capability: 'fixture', fields: [{ name: 'name', type: 'text' }, { name: 'note', type: 'text', nullable: true }] },
    { name: 'retired', table: generatedTableName('retired', 'vertex'), key: ['name'], capability: 'fixture', fields: [{ name: 'name', type: 'text' }] },
  ],
  edge: [],
  dictionary: [],
});
interface Selector { readonly validAt: string; readonly recordedAt: string; readonly contexts: readonly number[]; readonly contextRecordedThrough?: Readonly<Record<number, string | null>>; readonly resolvedAssertionIds?: readonly string[]; readonly projectMergedSubjects?: boolean }

test('the set-based active subjects answer exactly what the correlated existence test answers', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: declared });
  try {
    const node = async (tx: Parameters<Parameters<typeof owner.transaction>[1]>[0], name: string): Promise<string> =>
      (await tx.query<{ id: string }>("SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='probe' AND n.key->>'name'=$1", [name])).rows[0]!.id;
    let branch = '0';
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, declared);
      branch = await pinContext(tx, '1', 'branch');
      await publishGraphDrafts(tx, declared, {
        vertices: [
          { kind: 'probe', key: { name: 'kept' }, values: { note: 'kept' }, validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' },
          { kind: 'probe', key: { name: 'retracted' }, values: { note: 'retracted' }, validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' },
          { kind: 'probe', key: { name: 'other-source' }, values: { note: 'other' }, validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' },
          { kind: 'probe', key: { name: 'future' }, values: { note: 'future' }, validFrom: '2099-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' },
          { kind: 'retired', key: { name: 'gone' }, values: {}, validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' },
        ],
        removals: [],
      });
      await writeAssertion(tx, declared, { sort: 'vertex', kind: 'probe', subjectId: await node(tx, 'retracted'), property: '$exists', operation: 'retract', validFrom: '2020-01-01T00:00:00Z' });
    });
    let branchRetraction = '';
    await owner.transaction('write', async tx => {
      // The same source retracts in the branch layer: the nearest layer's retraction masks its inherited assertion.
      await bindTestWriteCapability(tx, declared, TEST_SOURCE_UID, Number(branch));
      await writeAssertion(tx, declared, { sort: 'vertex', kind: 'probe', subjectId: await node(tx, 'kept'), property: '$exists', operation: 'retract', validFrom: '2020-01-01T00:00:00Z' }, Number(branch));
      // Another source's own stream says something else on the same subject.
      await bindTestWriteCapability(tx, declared, '019a0000-0000-7000-8000-000000000003', Number(branch));
      await writeAssertion(tx, declared, { sort: 'vertex', kind: 'probe', subjectId: await node(tx, 'other-source'), property: '$exists', operation: 'assert', value: true, validFrom: '2020-01-01T00:00:00Z' }, Number(branch));
      const written = await tx.query<{ uid: string }>("SELECT n.uid::text AS uid FROM assertion a JOIN node n ON n.id=a.assertion_id WHERE a.property='$exists' AND a.operation='retract' ORDER BY a.recorded_sequence DESC LIMIT 1");
      branchRetraction = written.rows[0]!.uid;
    });

    const now = new Date().toISOString();
    const recorded = await owner.transaction('snapshot', async tx => (await tx.query<{ seq: string }>('SELECT max(recorded_sequence)::text AS seq FROM assertion')).rows[0]!.seq);
    const selectors: readonly Selector[] = [
      { validAt: now, recordedAt: now, contexts: [1] },
      { validAt: now, recordedAt: now, contexts: [Number(branch)] },
      { validAt: now, recordedAt: now, contexts: [Number(branch), 1] },
      { validAt: now, recordedAt: now, contexts: [Number(branch), 1], contextRecordedThrough: { [Number(branch)]: null, 1: recorded } },
      { validAt: now, recordedAt: now, contexts: [1], contextRecordedThrough: { 1: '0' } },
      { validAt: '2019-01-01T00:00:00Z', recordedAt: now, contexts: [1] },
      { validAt: '2100-01-01T00:00:00Z', recordedAt: now, contexts: [1] },
      { validAt: now, recordedAt: '2019-01-01T00:00:00Z', contexts: [1] },
      { validAt: now, recordedAt: now, contexts: [1], resolvedAssertionIds: [] },
      { validAt: now, recordedAt: now, contexts: [1], resolvedAssertionIds: [branchRetraction] },
      { validAt: now, recordedAt: now, contexts: [1], projectMergedSubjects: true },
      { validAt: now, recordedAt: now, contexts: [1], projectMergedSubjects: false },
    ];
    const kinds = declared.vertex.map(kind => kind.name);
    const reference = async (selector: Selector, names: readonly string[] = kinds) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n WHERE ${activeExistenceSql('vertex', 'n', names, selector)}`)).rows.map(row => row.id).sort());
    const asSet = async (selector: Selector, names: readonly string[] = kinds) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN (${activeSubjectsSql('vertex', names, selector)}) active ON active.subject_id=n.id`)).rows.map(row => row.id).sort());
    for (const selector of selectors) expect(await asSet(selector), JSON.stringify(selector)).toEqual(await reference(selector));

    // The fixture names which side of the predicate each case lands on, so a silently narrower set cannot agree.
    const names = async (ids: readonly string[]) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ name: string }>("SELECT n.key->>'name' AS name FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='probe' AND n.id=ANY($1::bigint[])", [ids])).rows.map(row => row.name).sort());
    expect(await names(await asSet(selectors[0]!))).toEqual(['kept', 'other-source']);
    expect(await names(await asSet(selectors[2]!))).toEqual(['other-source']);
    // The future vertex is absent under today's validity and present under a later instant.
    expect(await names(await asSet(selectors[6]!))).toEqual(['future', 'kept', 'other-source']);
    // A kind-scoped caller says its kinds are never the header kind; on its own kinds the answer is the same one.
    const scoped = async (selector: Selector) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id JOIN (${activeSubjectsSql('vertex', ['probe'], { ...selector, structuralSubjects: false })}) active ON active.subject_id=n.id WHERE k.name='probe'`)).rows.map(row => row.id).sort());
    const scopedReference = async (selector: Selector) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='probe' AND ${activeExistenceSql('vertex', 'n', ['probe'], selector)}`)).rows.map(row => row.id).sort());
    for (const selector of selectors) expect(await scoped(selector), JSON.stringify(selector)).toEqual(await scopedReference(selector));
    // A kind list with no members keeps the structural assertion subjects and no asserted subject.
    expect(await asSet(selectors[0]!, [])).toEqual(await reference(selectors[0]!, []));
    expect((await reference(selectors[0]!, [])).length).toBeGreaterThan(0);
  } finally {
    await owner.close();
  }
}, 120_000);

/**
 * The same answer where the correlated test's own order decides it (ALX-2100): a subject a later unmerge split away with
 * an allocation, a pin that really cuts a later write, and the edges of the schema — asserted and structural alike. Each
 * case names the side of the predicate it lands on, so a set that agreed by being empty or by being the whole schema
 * would fail here.
 */
test('a subject split by an unmerge, a real pin and the edge kinds answer as the correlated test does', async () => {
  const f = await fixture();
  const owner = f.owner;
  try {
    const [survivor, alias] = [...f.rows].sort((left, right) => left.id - right.id) as [typeof f.rows[number], typeof f.rows[number]];
    const merged = await f.execute(f.r, (tx) => resolveDuplicate(tx, contract, f.r, f.input));
    expect(merged.kind).toBe('system.merge');
    // After the merge, on the merged subject the write is made for and from the source its own $exists comes from: the
    // two rows are one stream, which is exactly the stream whose pick the correlated test makes once it is filtered to the
    // subject it is read for — and the unmerge decides which member the later one belongs to.
    let later = '';
    const writtenAt = new Date().toISOString();
    later = await f.execute(f.a, async tx => {
      // The other language: a second, later row of the same stream, which the merge projects onto the survivor too.
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'sample', subjectId: String(survivor.id), property: '$exists', value: true, operation: 'assert', validFrom: writtenAt, language: 'ru' });
      return (await tx.query<{ uid: string }>("SELECT n.uid::text AS uid FROM assertion a JOIN node n ON n.id=a.assertion_id WHERE a.property='$exists' AND a.operation='assert' AND a.language='ru' ORDER BY a.recorded_sequence DESC LIMIT 1")).rows[0]!.uid;
    });
    // A real pin: the child layer keeps the base as it stood now, and the write that follows it is past the cutoff.
    let branch = '0';
    let pinned = '';
    await owner.transaction('write', async tx => {
      branch = await pinContext(tx, '1', 'split-after-review');
      pinned = (await tx.query<{ seq: string }>('SELECT max(recorded_sequence)::text AS seq FROM assertion')).rows[0]!.seq;
    });
    const undone = await f.execute(f.r, (tx) => unmerge(tx, contract, f.r, { mergeUid: merged.uid, reason: 'Split after review', evidence: f.input.evidence, allocations: [{ assertionUid: later, memberUid: alias.uid }] }));
    expect(undone.kind).toBe('system.merge');
    // A write after the pin: the base as the child layer pinned it does not carry it.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract, TEST_SOURCE_UID);
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'sample', subjectId: String(survivor.id), property: 'note', value: 'written after the pin', operation: 'assert', validFrom: '2020-01-01T00:00:00Z' });
    });
    const at = new Date().toISOString();
    // The allocation is what the case reads for: the retraction written for the merged subject is answered for the alias.
    expect(await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT graph_assertion_target($1::bigint,a.assertion_id,1,$2::timestamptz,$2::timestamptz)::text AS id FROM assertion a JOIN node n ON n.id=a.assertion_id WHERE n.uid=$3::uuid`, [survivor.id, at, later])).rows[0]!.id)).toBe(String(alias.id));

    const kinds = contract.vertex.map(kind => kind.name);
    const reference = async (selector: Selector, names: readonly string[] = kinds) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n WHERE ${activeExistenceSql('vertex', 'n', names, selector)}`)).rows.map(row => row.id).sort());
    const asSet = async (selector: Selector, names: readonly string[] = kinds) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN (${activeSubjectsSql('vertex', names, selector)}) active ON active.subject_id=n.id`)).rows.map(row => row.id).sort());
    const nameOf = async (uid: string) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ name: string }>("SELECT n.key->>'name' AS name FROM node n WHERE n.uid=$1::uuid", [uid])).rows[0]!.name);

    const selectors: readonly Selector[] = [
      { validAt: at, recordedAt: at, contexts: [1] },
      { validAt: at, recordedAt: at, contexts: [Number(branch), 1], projectMergedSubjects: true, contextRecordedThrough: { [Number(branch)]: null, 1: pinned } },
      { validAt: at, recordedAt: at, contexts: [1], projectMergedSubjects: true, resolvedAssertionIds: [later] },
    ];
    for (const selector of selectors) expect(await asSet(selector), JSON.stringify(selector)).toEqual(await reference(selector));

    // The split is what the case is about: the later $exists the allocation names is the alias's, while the survivor keeps
    // its own — and the set agrees, so it holds both and cannot agree by being empty.
    const split = selectors[0]!;
    const sampleNames = async (ids: readonly string[]) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ name: string }>("SELECT n.key->>'name' AS name FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='sample' AND n.id=ANY($1::bigint[])", [ids])).rows.map(row => row.name).sort());
    expect(await sampleNames(await asSet(split))).toEqual([await nameOf(survivor.uid), await nameOf(alias.uid)].sort());
    expect(await sampleNames(await asSet(selectors[0]!))).toEqual([await nameOf(survivor.uid), await nameOf(alias.uid)].sort());

    // The pin cuts the later write: the same contexts with the pin's cutoff leave the survivor's later note out of the
    // rows the read is made of, while the $exists written before the pin stays.
    const pinnedSet = selectors[1]!;
    expect(await asSet(pinnedSet)).toEqual(await reference(pinnedSet));
    const notes = async () => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM assertion a WHERE a.property='note'`)).rows[0]!.n);
    expect(await notes()).toBeGreaterThan(0);
    const notesBeforePin = async () => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM assertion a WHERE a.property='note' AND a.recorded_sequence<=$1::bigint`, [pinned])).rows[0]!.n);
    expect(await notesBeforePin()).toBeLessThan(await notes());


    // Edges answer the same way: the fixture's own relation kinds and the schema's structural ones.
    const structuralEdges = contract.edge.filter(kind => kind.capability === 'system').map(kind => kind.name);
    const edgeKinds = contract.edge.map(kind => kind.name);
    // The structural list a kind-scoped reader passes is the structural kinds of the kinds it asked for: a caller that
    // reads one declared edge kind names none of them, and the two sides then answer the same rows (ALX-2100).
    const edgeReference = async (selector: Selector, names: readonly string[], structural: readonly string[]) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT e.id::text AS id FROM edge e WHERE ${activeExistenceSql('edge', 'e', names, selector, structural)}`)).rows.map(row => row.id).sort());
    const edgeSet = async (selector: Selector, names: readonly string[], structural: readonly string[]) => await owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string }>(`SELECT e.id::text AS id FROM edge e JOIN (${activeSubjectsSql('edge', names, selector, structural)}) active ON active.subject_id=e.id`)).rows.map(row => row.id).sort());
    for (const selector of [selectors[0]!]) {
      expect(await edgeSet(selector, edgeKinds, structuralEdges), JSON.stringify(selector)).toEqual(await edgeReference(selector, edgeKinds, structuralEdges));
      expect(await edgeSet(selector, ['related'], []), JSON.stringify(selector)).toEqual(await edgeReference(selector, ['related'], []));
    }
    expect((await edgeSet(selectors[0]!, ['related'], [])).length).toBeGreaterThan(0);
    expect((await edgeSet(selectors[0]!, structuralEdges, structuralEdges)).length).toBeGreaterThan(0);
  } finally {
    await owner.close();
  }
}, 180_000);

/**
 * The `picked` read of the same subjects (ALX-2100): a current-values read is the history read filtered to its `active`
 * and `selected` rows, with the unit and source filters narrowing the same rows on both sides — and where two active
 * sources both stand, the resolution names the one the answer selects.
 */
test('the current-values read of the subjects answers exactly the history rows that stand', async () => {
  const f = await fixture();
  try {
    const samples = await f.owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: number; uid: string }>("SELECT n.id, n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='sample' ORDER BY n.id")).rows);
    const members = samples.map(row => Number(row['id']));
    const memberUids = samples.map(row => row.uid);
    const units = await f.owner.transaction('snapshot', async tx =>
      (await tx.query<{ uid: string }>("SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.unit' ORDER BY n.uid::text COLLATE \"C\"")).rows.map(row => row.uid));
    // Two members merged: each one's `note` is its own stream, both are read for the survivor, and the resolution is what
    // decides which of the two the answer selects.
    const merge = { kind: 'system.merge', key: {}, uid: crypto.randomUUID() };
    await f.owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
      vertices: [{ ...merge, values: { state: 'ACTIVE', reason: 'Same entity checked' }, evidence: f.input.evidence, producer: 'fixture', producerVersion: '1' }],
      edges: [
        ...members.map((_id, index) => ({ kind: 'system.merge-member', from: merge, to: { kind: 'sample', key: {}, uid: memberUids[index]! }, discriminator: memberUids[index]!, producer: 'fixture', producerVersion: '1' })),
        { kind: 'system.merge-survivor', from: merge, to: { kind: 'sample', key: {}, uid: memberUids[0]! }, discriminator: memberUids[0]!, producer: 'fixture', producerVersion: '1' },
      ],
      removals: [],
      });
    });
    // The merge is read at an instant after it was written: its own validity window starts at the write.
    const at = new Date().toISOString();
    const notes = await f.owner.transaction('snapshot', async tx =>
      (await tx.query<{ id: string; subject: string }>(`SELECT n.uid::text AS id, se.to_node::text AS subject FROM assertion a JOIN node n ON n.id=a.assertion_id JOIN assertion_vertex_subject av ON av.assertion_id=a.assertion_id JOIN edge se ON se.id=av.subject_edge_id WHERE a.property='note' ORDER BY se.to_node, a.recorded_sequence`)).rows);
    const older = notes[0]!.id;
    const newer = notes[1]!.id;
    const requests = [{ sort: 'vertex' as const, kind: 'sample', properties: ['$exists', 'note', 'name'], subjectIds: members }];
    for (const selector of [
      {},
      { validAt: at, recordedAt: at },
      { validAt: at, recordedAt: at, projectMergedSubjects: true },
      { sourceUids: [TEST_SOURCE_UID] },
      { unitUids: units.slice(0, 1) },
      { resolvedAssertionIds: [older] },
      { resolvedAssertionIds: [newer] },
    ]) {
      const history = await f.owner.transaction('snapshot', async tx => await loadAssertionsBatch(tx, requests, selector));
      const current = await f.owner.transaction('snapshot', async tx => await loadAssertionsBatch(tx, requests, { ...selector, currentValues: true }));
      const standing = history.map(rows => rows.filter(row => row.selected === true || row.active === true).map(row => JSON.stringify(row)));
      expect(current.map(rows => rows.map(row => JSON.stringify(row))), JSON.stringify(selector)).toEqual(standing);
      expect(current.flat().every(row => row.selected === true || row.active === true)).toBe(true);
    }
    // The resolution is what the answer reads: naming the older assert selects it, naming the newer one selects that.
    const selectedNote = async (resolved: string) => await f.owner.transaction('snapshot', async tx => {
      const rows = await loadAssertionsBatch(tx, requests, { validAt: at, recordedAt: at, projectMergedSubjects: true, resolvedAssertionIds: [resolved], currentValues: true });
      return rows.flat().filter(row => row.property === 'note' && row.selected === true).map(row => row.id);
    });
    expect(await selectedNote(older)).toEqual([older]);
    expect(await selectedNote(newer)).toEqual([newer]);
    expect(older).not.toBe(newer);
  } finally {
    await f.owner.close();
  }
}, 120_000);
