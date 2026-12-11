import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { bindWriteCapability, ensureVertex, publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { createOneGraphSchema } from '../src/graph/one-graph.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { activateGraphProducer, producerIdentityOf, type ProducerBinding } from '../src/graph/producer-binding.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { personBinding } from '../src/graph/system-installation.js';
import { authoredEntity } from '../src/graph/authored.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import * as uidAllocation from '../src/graph/uid.js';
import { createTestDatabaseOwner, TEST_SERVER_VARIABLE } from './test-database.js';

let owner: DatabaseOwner;
let person: ProducerBinding;
const manifest: KindsManifest = { ...parseKinds('kinds: {}', 'madarch/catalog.yaml', '/tmp'), kinds: new Map([
  ['native', { name: 'native', template: 'native.liquid', source: 'graph', origin: 'person', title: 'title', uidBirth: 'random', relations: [], line: 3, fields: [
    { name: 'title', type: 'text' },
  ] }],
  ['keyed', { name: 'keyed', template: 'keyed.liquid', source: 'graph', origin: 'person', title: 'title', key: ['name'], relations: [], line: 4, fields: [
    { name: 'name', type: 'text' }, { name: 'title', type: 'text' },
  ] }],
]), edges: new Map([
  ['parent', { name: 'parent', from: ['native', 'keyed'], to: ['native', 'keyed'], repeats: false, behaviour: 'hierarchy',
    labels: { en: { out: 'parent', in: 'parent of' }, ru: { out: 'родитель', in: 'родитель для' } }, cardinality: { from: 'optional', to: 'many' }, fields: [], line: 1 }],
  ['blocks', { name: 'blocks', from: ['native'], to: ['native'], repeats: false, behaviour: 'acyclic',
    labels: { en: { out: 'blocks', in: 'blocked by' }, ru: { out: 'блокирует', in: 'заблокировано' } }, cardinality: { from: 'many', to: 'many' }, fields: [], line: 2 }],
]) };
const native = (action: Parameters<typeof authoredEntity>[4], args: Parameters<typeof authoredEntity>[6], caller = person) =>
  owner.transaction('write', (tx) => authoredEntity(tx, manifest, 'fixture', caller, action, 'native', args));
beforeAll(async () => { owner = await createTestDatabaseOwner({ graphContract: graphContractOf(manifest), authenticated: false }); await createOneGraphSchema(owner, graphContractOf(manifest)); person = await personBinding(owner, graphContractOf(manifest)); });
afterAll(async () => { await owner.close(); });

async function addLinks(from: string, parent: string, blocked: string) {
  const contract = graphContractOf(manifest);
  const ref = (uid: string) => ({ kind: 'native', uid, key: {} });
  await owner.transaction('write', async tx => {
    await activateGraphProducer(tx, contract, person);
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [], edges: [
        { kind: 'parent', from: ref(from), to: ref(parent), producer: person.producer, producerVersion: person.version },
        { kind: 'blocks', from: ref(from), to: ref(blocked), producer: person.producer, producerVersion: person.version },
      ],
    });
  });
}

const graphSize = () => owner.run(async tx => (await tx.query(
  'SELECT (SELECT count(*) FROM node)::text AS nodes, (SELECT count(*) FROM assertion)::text AS assertions, (SELECT count(*) FROM edge)::text AS edges',
)).rows);

test('native rename preserves UID, both links and the creating operation words and attribution', async () => {
  // The parent shares the sibling's initial short prefix, so its creation lengthens the sibling's display ID.
  using births = spyOn(uidAllocation, 'randomBirthUid')
    .mockReturnValueOnce('a1000000-0000-0000-0000-000000000000')
    .mockReturnValueOnce('b1000000-0000-0000-0000-000000000000')
    .mockReturnValueOnce('b2000000-0000-0000-0000-000000000000');
  const words = '  Original naïve request\r\n次の行 🚀\n';
  const made = (await native('create', { values: { title: 'Initial title' }, words })).entity!;
  const other = (await native('create', { values: { title: 'Shared title' } })).entity!;
  expect(other.id).toBe('fixture-b');
  const parent = (await native('create', { values: { title: 'Parent' } })).entity!;
  expect(births).toHaveBeenCalledTimes(3);
  await addLinks(made.uid, parent.uid, other.uid);

  const originalOperation = String(made.assertions.find(row => row.property === '$exists' && row.operation === 'assert')!.operationUid);
  const request = () => owner.run(async tx => {
    const { rows: [operation] } = await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid = $1::uuid', [originalOperation]);
    return await loadAssertions(tx, 'vertex', 'system.operation', ['words'], [Number(operation!.id)]);
  });
  const identityAndLinks = () => owner.run(async tx => (await tx.query(
    `SELECT n.uid::text, n.key, n.identity_scope::text, ek.name, e.uid::text AS link, dest.uid::text AS target
       FROM node n JOIN edge e ON e.from_node = n.id JOIN node dest ON dest.id = e.to_node JOIN entity ek ON ek.id = e.entity_id
       WHERE n.uid = $1::uuid AND ek.name IN ('parent', 'blocks') ORDER BY ek.name`, [made.uid],
  )).rows);
  const before = await identityAndLinks();
  expect(before).toMatchObject([
    { name: 'blocks', key: {}, target: other.uid }, { name: 'parent', key: {}, target: parent.uid },
  ]);
  const original = await request();
  expect(original).toHaveLength(1);
  expect(original[0]).toMatchObject({ value: words, author: producerIdentityOf(person).principalUid, operationUid: originalOperation, recordedAt: expect.any(String) });

  const renamed = (await native('edit', { uid: made.uid, ifRevision: made.revision, values: { title: 'Shared title' }, words: 'Clarification' })).entity!;
  expect(renamed).toMatchObject({ uid: made.uid, values: { title: 'Shared title' } });
  expect((await native('read', { uid: other.uid })).entity).toEqual({ ...other, id: 'fixture-b1' });
  expect(await identityAndLinks()).toEqual(before);
  expect(await request()).toEqual(original);
  expect(Buffer.from(String((await request())[0]!.value), 'utf8')).toEqual(Buffer.from(words, 'utf8'));

  const beforeRefusals = await graphSize();
  await expect(native('edit', { uid: made.uid, ifRevision: made.revision, words: 'Discard this', values: { title: 'Stale' } })).rejects.toThrow('changed since revision');
  await expect(native('edit', { uid: made.uid, values: { title: 17 } })).rejects.toThrow('title');
  const contract = graphContractOf(manifest);
  for (const change of [{ operation: 'assert', value: 'Replacement' }, { operation: 'retract' }] as const) {
    await expect(owner.transaction('write', async tx => {
      const binding = await activateGraphProducer(tx, contract, person);
      bindWriteCapability(tx, { ...binding, permissions: [...binding.permissions, { kind: 'system.operation', properties: ['words'], assert: true, retractOwn: true }] });
      const { rows: [operation] } = await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid = $1::uuid', [originalOperation]);
      await writeAssertion(tx, contract, { ...change, sort: 'vertex', kind: 'system.operation', subjectId: operation!.id, property: 'words' });
    })).rejects.toThrow('IMMUTABLE_OPERATION_WORDS');
  }
  expect(await graphSize()).toEqual(beforeRefusals);
  expect((await native('read', { uid: made.uid })).entity).toEqual(renamed);
  expect(await request()).toEqual(original);
});

test('independent native creates ignore clock and title and cannot be assigned a UID by the caller', async () => {
  const second = await personBinding(owner, graphContractOf(manifest));
  const now = 1_790_000_000_000;
  const clock = spyOn(Date, 'now').mockReturnValue(now);
  try {
    const args = { values: { title: 'Same title' } };
    const firstItems = await Promise.all([native('create', args), native('create', args, second)]);
    const uids = firstItems.map(({ entity }) => entity!.uid);
    expect(new Set(uids).size).toBe(2);
    for (const uid of uids) expect(uid.replaceAll('-', '').slice(0, 12)).not.toBe(now.toString(16).padStart(12, '0'));
    await expect(native('create', { ...args, uid: uids[0] })).rejects.toThrow('assigned at birth');
  } finally {
    clock.mockRestore();
  }
});

test('native admission retries only full UID conflicts and rolls back an exhausted birth', async () => {
  const initialUid = 'f1234567-89ab-0def-0123-456789abcdef';
  const nextUid = 'f1234567-89ab-fdef-4123-456789abcdef';
  const rng = spyOn(uidAllocation, 'randomBirthUid').mockReturnValue(initialUid);
  try {
    const first = (await native('create', { values: { title: 'First' }, words: 'Original' })).entity!;
    expect(first.uid).toBe(initialUid);
    for (const withdrawn of [false, true]) {
      if (withdrawn) await native('delete', { uid: first.uid });
      const before = await graphSize();
      rng.mockClear();
      await expect(native('create', { values: { title: 'Uncommitted' }, words: 'Uncommitted' })).rejects.toThrow('after 4 attempts');
      expect(rng).toHaveBeenCalledTimes(4);
      expect(await graphSize()).toEqual(before);
      if (withdrawn) await expect(native('read', { uid: first.uid })).rejects.toThrow('entity was deleted');
      else expect((await native('read', { uid: first.uid })).entity).toEqual(first);
    }
    rng.mockClear();
    rng.mockReturnValueOnce(initialUid).mockReturnValueOnce(nextUid);
    const retried = (await native('create', { values: { title: 'Retried' }, words: 'Recorded once' })).entity!;
    expect(retried.uid).toBe(nextUid);
    expect(rng).toHaveBeenCalledTimes(2);
  } finally {
    rng.mockRestore();
  }
});

test('a random birth declaration must have neither a scalar key nor a key edge', () => {
  const declaration = `kinds:
  fixture:
    title: title
    source: graph
    origin: person
    uid-birth: random
    fields: [{ name: title, type: text, producers: [person] }]
`;
  const path = '/tmp/madarch/catalog.yaml';
  expect(parseKinds(declaration, path, '/tmp').kinds.get('fixture')?.uidBirth).toBe('random');
  for (const identity of ['key: [title]', 'key-edges: [{ role: parent, edge: parent, side: from }]']) {
    const result = parseKinds(`${declaration}    ${identity}\n`, path, '/tmp');
    expect(result.findings).toContainEqual(expect.objectContaining({ file: path, line: 6, message: expect.stringContaining('no scalar key, key edges or shared identity') }));
    expect(result.kinds.has('fixture')).toBe(false);
  }
});

test('reopening a store preserves active and withdrawn keyed identities and their edge records', async () => {
  const { rows: [location] } = await owner.run(tx => tx.query<{ name: string }>('SELECT current_database() AS name'));
  const socketDir = process.env[TEST_SERVER_VARIABLE]!;
  const graphContract = graphContractOf(manifest);
  const options = { database: location!.name, cluster: { socketDir }, connectOnly: true };
  let snapshot: Record<string, unknown>[];
  const persisted = (store: DatabaseOwner) => store.run(async tx => (await tx.query(
    `SELECT n.uid::text, n.key, n.identity_scope::text, graph_vertex_active(n.id, k.name, 1) AS active,
       ARRAY(SELECT e.uid::text FROM edge e JOIN entity ek ON ek.id=e.entity_id WHERE e.to_node=n.id AND ek.name='parent' ORDER BY e.uid) AS links
       FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='keyed' ORDER BY n.key->>'name'`,
  )).rows);
  const existing = await createDatabaseOwner(options);
  try {
    const author = await personBinding(existing, graphContract);
    const write = (action: Parameters<typeof authoredEntity>[4], args: Parameters<typeof authoredEntity>[6], kind = 'keyed') =>
      existing.transaction('write', tx => authoredEntity(tx, manifest, 'fixture', author, action, kind, args));
    const active = (await write('create', { values: { name: 'a', title: 'Active' } })).entity!;
    const withdrawn = (await write('create', { values: { name: 'b', title: 'Withdrawn' } })).entity!;
    const child = (await write('create', { values: { title: 'Child' } }, 'native')).entity!;
    await existing.transaction('write', async tx => {
      await activateGraphProducer(tx, graphContract, author);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [], removals: [], edges: [{
          kind: 'parent', from: { kind: 'native', uid: child.uid, key: {} }, to: { kind: 'keyed', uid: active.uid, key: { name: 'a' } },
          producer: author.producer, producerVersion: author.version,
        }],
      });
    });
    await expect(write('edit', { uid: active.uid, values: { name: 'different' } })).rejects.toThrow('an identity key cannot be edited');
    await expect(existing.transaction('write', async tx => {
      await activateGraphProducer(tx, graphContract, author);
      await ensureVertex(tx, graphContract, { kind: 'keyed', key: { name: 'a' }, uid: child.uid }, 1, 'birth');
    })).rejects.toThrow('birth requires a canonical UID and a keyless kind');
    await write('delete', { uid: withdrawn.uid });
    snapshot = await persisted(existing);
    expect(snapshot).toMatchObject([
      { uid: active.uid, key: { name: 'a' }, active: true, links: [expect.any(String)] },
      { uid: withdrawn.uid, key: { name: 'b' }, active: false, links: [] },
    ]);
  } finally {
    await existing.close();
  }
  const reopened = await createDatabaseOwner(options);
  try {
    expect(await persisted(reopened)).toEqual(snapshot);
  } finally {
    await reopened.close();
  }
});
