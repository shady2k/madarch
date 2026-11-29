/**
 * The typed retirement check a finalizing pass runs before a group is written (`blockedRetirements`, decision
 * 0027 and decision 0039 item 28). The cases here ask what the check answers on a real `on-parent-delete:
 * restrict` key edge and on a standing edge another source states: the structured blocker, the safe sibling it
 * does not name, and the graph it leaves exactly as it found — and that the same retirement written directly is
 * still refused, so nothing about the check turns a refusal into a deferral at the writer itself.
 */
import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability, TEST_SOURCE_UID } from './write-capability-fixture.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { admitRetirements, bindWriteCapability, blockedRetirements, blockedRetirementsByGroup, publishGraphDrafts, type WriteCapability } from '../src/graph/write.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';

const OTHER_SOURCE_UID = '019a0000-0000-7000-8000-000000000004';

const contract: GraphContract = {
  vertex: [
    { name: 'hub', table: generatedTableName('hub', 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' }], capability: 'blocked-probe' },
    { name: 'tag', table: generatedTableName('tag', 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' }], capability: 'blocked-probe' },
    {
      name: 'item', table: generatedTableName('item', 'vertex'), key: ['name'],
      keyEdges: [{ role: 'hub', edge: 'item-hub', direction: 'from', onDelete: 'restrict' }],
      fields: [{ name: 'name', type: 'text' }, { name: 'text', type: 'text' }], capability: 'blocked-probe',
    },
    // A key edge the writer CASCADES: retiring a hub retires its shelves, and a shelf a `restrict` book still holds
    // fails inside the writer — so the check must walk the same closure before it classifies anything (ALX-2107).
    { name: 'shelf', table: generatedTableName('shelf', 'vertex'), key: ['name'], keyEdges: [{ role: 'hub', edge: 'shelf-hub', direction: 'from', onDelete: 'cascade' }], fields: [{ name: 'name', type: 'text' }], capability: 'blocked-probe' },
    { name: 'book', table: generatedTableName('book', 'vertex'), key: ['name'], keyEdges: [{ role: 'shelf', edge: 'book-shelf', direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'name', type: 'text' }], capability: 'blocked-probe' },
  ],
  edge: [
    { name: 'item-hub', table: generatedTableName('item-hub', 'edge'), from: ['item'], to: ['hub'], repeats: false, cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'in hub', in: 'holds' }, ru: { out: 'в хабе', in: 'держит' } }, fields: [], capability: 'blocked-probe' },
    { name: 'item-tag', table: generatedTableName('item-tag', 'edge'), from: ['item'], to: ['tag'], repeats: true, cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'tagged', in: 'tags' }, ru: { out: 'помечен', in: 'метки' } }, fields: [], capability: 'blocked-probe' },
    { name: 'shelf-hub', table: generatedTableName('shelf-hub', 'edge'), from: ['shelf'], to: ['hub'], repeats: false, cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'in hub', in: 'holds' }, ru: { out: 'в хабе', in: 'держит' } }, fields: [], capability: 'blocked-probe' },
    { name: 'book-shelf', table: generatedTableName('book-shelf', 'edge'), from: ['book'], to: ['shelf'], repeats: false, cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'on shelf', in: 'holds' }, ru: { out: 'на полке', in: 'держит' } }, fields: [], capability: 'blocked-probe' },
  ],
  dictionary: [],
};
const producer = { producer: 'blocked-probe', producerVersion: '1' };
const hubRef = (name: string) => ({ kind: 'hub', key: { name } });
const tagRef = (name: string) => ({ kind: 'tag', key: { name } });
const itemRef = (name: string, hub: string) => ({ kind: 'item', key: { name }, keyEdges: { hub: hubRef(hub) } });
const shelfRef = (name: string, hub: string) => ({ kind: 'shelf', key: { name }, keyEdges: { hub: hubRef(hub) } });
const bookRef = (name: string, shelf: string) => ({ kind: 'book', key: { name }, keyEdges: { shelf: shelfRef(shelf, 'main') } });

/**
 * The cases' producer grant: bound once, in a transaction of its own, because installing a source writes its own
 * identity and the cases count the graph's rows before and after a check.
 */
async function granting(owner: DatabaseOwner, sourceUid: string): Promise<WriteCapability> {
  return await owner.transaction('write', async tx => await bindTestWriteCapability(tx, contract, sourceUid));
}

/** Publishes the case's own facts under one named source, exactly as a producer's operation writes them. */
async function publish(owner: DatabaseOwner, binding: WriteCapability, drafts: { readonly vertices?: readonly Record<string, unknown>[]; readonly edges?: readonly Record<string, unknown>[] }): Promise<void> {
  await owner.transaction('write', async tx => {
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, contract, { vertices: (drafts.vertices ?? []) as never, edges: (drafts.edges ?? []) as never, removals: [] });
  });
}

/** The check, inside a write transaction and a graph write lock the caller holds: it writes nothing at all. */
async function check(owner: DatabaseOwner, binding: WriteCapability, removals: readonly { readonly kind: string; readonly key: Record<string, unknown>; readonly selectedFields?: readonly string[]; readonly withdrawAll?: boolean }[]): Promise<readonly unknown[]> {
  return await owner.transaction('write', async tx => {
    bindWriteCapability(tx, binding);
    return await blockedRetirements(tx, contract, removals as never);
  });
}

/** The graph as counted rows: a check that mutates anything shows up here, whatever it changed. */
async function shape(owner: DatabaseOwner): Promise<{ readonly nodes: number; readonly edges: number; readonly assertions: number }> {
  const row = (await owner.run(tx => tx.query<{ nodes: string; edges: string; assertions: string }>(`SELECT
    (SELECT count(*) FROM node)::text AS nodes,
    (SELECT count(*) FROM edge)::text AS edges,
    (SELECT count(*) FROM assertion)::text AS assertions`))).rows[0]!;
  return { nodes: Number(row.nodes), edges: Number(row.edges), assertions: Number(row.assertions) };
}

async function active(owner: DatabaseOwner, kind: string, name: string): Promise<boolean> {
  return (await owner.run(tx => tx.query<{ active: boolean }>(`SELECT graph_vertex_active(n.id,$1::text,1) AS active
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 AND n.key->>'name'=$2`, [kind, name]))).rows[0]?.active ?? false;
}

test('names the restrict key edge that still holds a subject, and leaves the graph untouched', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...hubRef('spare'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
    });
    const before = await shape(owner);
    const blockers = await check(owner, testSource, [hubRef('main')]);
    expect(blockers).toEqual([{ subject: { kind: 'hub', key: { name: 'main' } }, role: 'hub', edge: 'item-hub', child: 'item', reason: 'restrict' }]);
    expect(await shape(owner)).toEqual(before);
    expect(await active(owner, 'hub', 'main')).toBe(true);
    expect(await active(owner, 'item', 'keep')).toBe(true);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a safe sibling is named by no blocker, so one batch can apply it and defer the other group', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...hubRef('spare'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
    });
    const before = await shape(owner);
    // The check one group asks alone: the spare hub has no child, so nothing holds it.
    expect(await check(owner, testSource, [hubRef('spare')])).toEqual([]);
    // The same two retirements in one read still name only the blocked subject: a safe sibling never inherits
    // its neighbour's blocker, and a deferral names what it defers.
    const mixed = await check(owner, testSource, [hubRef('main'), hubRef('spare')]);
    expect(mixed).toHaveLength(1);
    expect((mixed[0] as { subject: { key: { name: string } } }).subject.key.name).toBe('main');
    expect(await shape(owner)).toEqual(before);
    expect(await active(owner, 'hub', 'spare')).toBe(true);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a standing edge another source states is a dependency, and its own stated edge is not', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...tagRef('host'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
    });
    // The edge holds this source's item to the tag, and the OTHER source states it: this source cannot withdraw it,
    // so retiring the tag would leave a removed end behind.
    const otherSource = await granting(owner, OTHER_SOURCE_UID);
    await publish(owner, otherSource, { edges: [{ kind: 'item-tag', from: itemRef('keep', 'main'), to: tagRef('host'), ...producer }] });
    const foreign = await check(owner, testSource, [tagRef('host')]);
    // The blocker names the subject whole and the OTHER end of the standing edge whole — kind, key and the key-edge
    // chain behind it — so a finalizer's order can tell which group frees the subject without reading the graph again
    // (ALX-2113). The `uid` is the recorded identity's own and no part of the identity itself.
    expect(foreign).toHaveLength(1);
    const held = foreign[0] as { readonly subject: unknown; readonly role: string; readonly edge: string; readonly child: string; readonly reason: string; readonly counterpart?: Record<string, unknown> };
    expect({ subject: held.subject, role: held.role, edge: held.edge, child: held.child, reason: held.reason })
      .toEqual({ subject: { kind: 'tag', key: { name: 'host' } }, role: 'edge', edge: 'item-tag', child: 'item-tag', reason: 'dependency' });
    expect(held.counterpart).toMatchObject({ kind: 'item', key: { name: 'keep' }, keyEdges: { hub: { kind: 'hub', key: { name: 'main' } } } });
    // The tag now stands whole again once this source states no such edge of its own, so its own retraction of the
    // very same kind answers nothing: only another source's stream defers.
    const own = await check(owner, otherSource, [tagRef('host')]);
    expect(own).toEqual([]);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a shallow retirement another source\'s ordinary edge holds names the end whose group frees it', async () => {
  // The exact Q -> P shape a rank of depth cannot order (ALX-2113): source A retires P, a tag; source B states an
  // ordinary edge from its item Q to that tag, so P stands held while Q itself is held by a `restrict` child that a turn
  // of B retires before the barrier. Both retirements stand at one depth — P is a root and Q is a root — so the order
  // comes from the blocker's own record and from nothing else, and the group that retires Q is the one that frees P.
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    const otherSource = await granting(owner, OTHER_SOURCE_UID);
    await publish(owner, testSource, { vertices: [{ ...hubRef('main'), ...producer }, { ...tagRef('host'), ...producer }] });
    await publish(owner, otherSource, {
      vertices: [{ ...itemRef('peer', 'main'), values: { text: 'one' }, ...producer }],
      edges: [{ kind: 'item-tag', from: itemRef('peer', 'main'), to: tagRef('host'), ...producer }],
    });
    // A holds the tag alone and B holds the item alone: each group is a whole-vertex retirement of a root identity.
    const holder = (await check(owner, testSource, [tagRef('host')]))[0] as { readonly counterpart?: { readonly key: { readonly name: string } } };
    expect(holder.counterpart?.key.name).toBe('peer');
    // The group that retires the item is B's own, and it is written by B: the tag's retirement is free afterwards, so
    // replaying B's group before A's is what lets A's group apply at all.
    await owner.transaction('write', async (tx) => {
      bindWriteCapability(tx, otherSource);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [{ ...itemRef('peer', 'main'), ...producer }] as never });
    });
    expect(await check(owner, testSource, [tagRef('host')])).toEqual([]);
    await owner.transaction('write', async (tx) => {
      bindWriteCapability(tx, testSource);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [{ ...tagRef('host'), ...producer }] as never });
    });
    expect(await active(owner, 'tag', 'host')).toBe(false);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a partial withdrawal is no retirement candidate, and a hand retirement is not one either', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
    });
    expect(await check(owner, testSource, [{ ...hubRef('main'), selectedFields: ['name'] }])).toEqual([]);
    expect(await check(owner, testSource, [{ ...hubRef('main'), withdrawAll: true }])).toEqual([]);
  } finally {
    await owner.close();
  }
}, 30_000);

test('the same retirement written directly is refused, never deferred', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
    });
    const before = await shape(owner);
    // No `reconciliation: 'final'` and no group: a retirement the writer cannot make refuses with its own typed
    // error, which is the answer a direct `facts.apply` carries. The check above is what lets a finalizing pass
    // decide to defer instead — it never changes this refusal.
    await expect(owner.transaction('write', async tx => {
      bindWriteCapability(tx, testSource);
      return await publishGraphDrafts(tx, contract, { vertices: [], removals: [{ ...hubRef('main'), ...producer }] as never });
    })).rejects.toThrow(/PARENT_DELETE_RESTRICTED item\.hub/u);
    expect(await shape(owner)).toEqual(before);
    expect(await active(owner, 'hub', 'main')).toBe(true);
  } finally {
    await owner.close();
  }
}, 30_000);

/** One batch of groups, checked under the caller's own transaction and write lock. */
async function checkGroups(owner: DatabaseOwner, binding: WriteCapability, groups: readonly { readonly key: string; readonly removals: readonly Record<string, unknown>[] }[]): Promise<ReadonlyMap<string, readonly unknown[]>> {
  return await owner.transaction('write', async tx => {
    bindWriteCapability(tx, binding);
    return await blockedRetirementsByGroup(tx, contract, groups as never);
  });
}

test('a foreign stream that was withdrawn no longer holds the retirement', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    const otherSource = await granting(owner, OTHER_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...tagRef('host'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }],
      edges: [{ kind: 'item-tag', from: itemRef('keep', 'main'), to: tagRef('host'), ...producer }],
    });
    await publish(owner, otherSource, { edges: [{ kind: 'item-tag', from: itemRef('keep', 'main'), to: tagRef('host'), ...producer }] });
    expect(await check(owner, testSource, [tagRef('host')])).toHaveLength(1);
    // The other source withdraws its own statement: the edge stands under THIS source alone, whose own removals it is,
    // so the retirement is no longer held. A historical assertion is no standing stream (ALX-2107).
    await owner.transaction('write', async tx => {
      bindWriteCapability(tx, otherSource);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edgeRemovals: [{ kind: 'item-tag', from: itemRef('keep', 'main'), to: tagRef('host'), producer: 'blocked-probe' }] as never });
    });
    expect(await check(owner, testSource, [tagRef('host')])).toEqual([]);
  } finally {
    await owner.close();
  }
}, 30_000);

test('the group order decides a restrict child: retired first it holds nothing, retired last it holds', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, { vertices: [{ ...hubRef('main'), ...producer }, { ...itemRef('keep', 'main'), values: { text: 'one' }, ...producer }] });
    // The writer retires the group in its own order, so its own child retired before its parent leaves nothing behind.
    const ordered = await checkGroups(owner, testSource, [{ key: 'g1', removals: [itemRef('keep', 'main'), hubRef('main')] }]);
    expect(ordered.get('g1') ?? []).toEqual([]);
    // The same two retired the other way round is the writer's own refusal, named as a blocker instead.
    const held = await checkGroups(owner, testSource, [{ key: 'g1', removals: [hubRef('main'), itemRef('keep', 'main')] }]);
    expect(held.get('g1')).toEqual([{ subject: { kind: 'hub', key: { name: 'main' } }, role: 'hub', edge: 'item-hub', child: 'item', reason: 'restrict' }]);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a cascaded child whose restrict grandchild stands is named before the writer fails', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...shelfRef('s1', 'main'), ...producer }, { ...bookRef('b1', 's1'), ...producer }],
    });
    const before = await shape(owner);
    // Retiring the hub cascades into its shelf, and the shelf's book is a `restrict` child: the check names it, so the
    // group is deferred instead of failing inside the writer's cascade (ALX-2107).
    const held = await checkGroups(owner, testSource, [{ key: 'g1', removals: [hubRef('main')] }]);
    expect(held.get('g1')).toEqual([{ subject: { kind: 'hub', key: { name: 'main' } }, role: 'shelf', edge: 'book-shelf', child: 'book', reason: 'restrict' }]);
    expect(await shape(owner)).toEqual(before);
    // The writer's own order again: the book retired first, then its shelf, then the hub leaves nothing behind.
    const ordered = await checkGroups(owner, testSource, [{ key: 'g1', removals: [bookRef('b1', 's1'), shelfRef('s1', 'main'), hubRef('main')] }]);
    expect(ordered.get('g1') ?? []).toEqual([]);
    // Retiring the shelf while its book still stands is the same refusal the writer makes, named as a blocker.
    const parentFirst = await checkGroups(owner, testSource, [{ key: 'g1', removals: [shelfRef('s1', 'main'), hubRef('main')] }]);
    // The subject is the whole identity the group named, its key edge included: a child at the same scalar key under
    // another parent is another identity, and the blocker says which one it holds (ALX-2113).
    expect(parentFirst.get('g1')).toEqual([{ subject: { kind: 'shelf', key: { name: 's1' }, keyEdges: { hub: hubRef('main') } }, role: 'shelf', edge: 'book-shelf', child: 'book', reason: 'restrict' }]);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a batch of many independent groups reads its endpoints, adjacency and streams once', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const testSource = await granting(owner, TEST_SOURCE_UID);
    const tags = Array.from({ length: 50 }, (_, index) => tagRef(`t${String(index).padStart(2, '0')}`));
    const items = tags.map((_, index) => itemRef(`i${String(index).padStart(2, '0')}`, 'main'));
    await publish(owner, testSource, {
      vertices: [{ ...hubRef('main'), ...producer }, ...tags.map(tag => ({ ...tag, ...producer })), ...items.map((item, index) => ({ ...item, values: { text: `t${String(index)}` }, ...producer }))],
      edges: items.map((item, index) => ({ kind: 'item-tag', from: item, to: tags[index]!, ...producer })),
    });
    const statements: string[] = [];
    const answers = await owner.transaction('write', async tx => {
      bindWriteCapability(tx, testSource);
      const query = tx.query.bind(tx);
      tx.query = (async (sql: string, values?: readonly unknown[]) => { statements.push(sql); return await query(sql, values); }) as typeof tx.query;
      try {
        return await blockedRetirementsByGroup(tx, contract, items.map((item, index) => ({ key: `g${String(index)}`, removals: [item] })) as never);
      } finally { tx.query = query; }
    });
    expect(answers.size).toBe(0);
    // Two reads of the whole batch — the locked endpoints and the incident edges — plus one of the standing streams,
    // never a read per group.
    expect(statements.filter(sql => /unnest\(\$1::text\[\]\)/u.test(sql))).toHaveLength(1);
    expect(statements.filter(sql => /unnest\(\$1::bigint\[\]\) targets\(id\)/u.test(sql))).toHaveLength(1);
    expect(statements.filter(sql => /system\.assertion-source/u.test(sql))).toHaveLength(1);
  } finally {
    await owner.close();
  }
}, 30_000);

test('a retirement the producer may not retract is refused before any dependency is classified', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    // A grant that may assert but not withdraw: the writer would refuse, so the check must refuse rather than answer
    // a blocker the finalize pass would record as a deferral (ALX-2107).
    const readOnly = (await owner.transaction('write', async tx => await startupBinding(tx, contract, 'grants-probe', [{ kind: 'hub', properties: ['*'], assert: true, retractOwn: false }]))).binding;
    await publish(owner, readOnly, { vertices: [{ ...hubRef('main'), ...producer }] });
    await expect(owner.transaction('write', async tx => { bindWriteCapability(tx, readOnly); await admitRetirements(tx, contract, [hubRef('main')] as never); })).rejects.toThrow(/FORBIDDEN_SOURCE: hub\.\$exists/u);
    await expect(owner.transaction('write', async tx => { bindWriteCapability(tx, readOnly); await admitRetirements(tx, contract, [{ ...hubRef('main'), withdrawAll: true }] as never); })).rejects.toThrow(/GLOBAL_REMOVAL_REQUIRES_AUTHORIZED_OPERATION/u);
  } finally {
    await owner.close();
  }
}, 30_000);
