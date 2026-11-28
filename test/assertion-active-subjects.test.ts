import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';
import { pinContext } from '../src/graph/context.js';
import { publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { activeExistenceSql, activeSubjectsSql } from '../src/graph/assertion-read.js';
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
