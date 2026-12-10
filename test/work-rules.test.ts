import { expect, test } from 'bun:test';
import { authoredEntity } from '../src/graph/authored.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { activateGraphProducer } from '../src/graph/producer-binding.js';
import { personBinding } from '../src/graph/system-installation.js';
import { createOneGraphSchema } from '../src/graph/one-graph.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner } from './test-database.js';

const file = '/fixture/madarch/catalog.yaml';
const source = (extra = '', behaviour = 'hierarchy') => `
properties:
  phase: { en: Phase, ru: Фаза, format: text }
kinds:
  card:
    source: graph
    origin: person
    title: title
    fields:
      - { name: title, type: text, producers: [person] }
      - { name: phase, type: text, producers: [person] }
    details:
      - field: phase
        statuses: [draft, ready, archived]
        transitions:
          - { from: draft, to: ready${extra} }
          - { from: ready, to: archived }
edges:
  - name: grouped-under
    from: [card]
    to: [card]
    behaviour: ${behaviour}
    labels: { en: { out: under, in: groups }, ru: { out: под, in: группа } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: waits-for
    from: [card]
    to: [card]
    behaviour: acyclic
    labels: { en: { out: waits, in: awaited }, ru: { out: ждёт, in: ожидается } }
    cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
`;

test('a manifest refuses unknown transition hooks and relation behaviour with source locations', () => {
  for (const [extra, reason] of [[', guards: [unknown]', 'guard'], [', effects: [unknown]', 'effect'], [', relation: unknown', 'relation']]) {
    const manifest = parseKinds(source(extra), file, '/fixture');
    expect(manifest.unreadable).toBe(true);
    expect(manifest.findings).toContainEqual(expect.objectContaining({ file, line: 16, message: expect.stringMatching(new RegExp(`card.*draft.*ready.*${reason}.*unknown`)) }));
  }
  const manifest = parseKinds(source('', 'unknown'), file, '/fixture');
  expect(manifest.unreadable).toBe(true);
  expect(manifest.findings).toContainEqual(expect.objectContaining({ file, message: expect.stringMatching(/grouped-under.*unknown/u) }));
  const weakened = parseKinds(source().replace('max: 1', 'max: null'), file, '/fixture');
  expect(weakened.unreadable).toBe(true);
  expect(weakened.findings).toContainEqual(expect.objectContaining({ file, message: expect.stringMatching(/grouped-under.*requires at most one/u) }));
});

test('authored edits and graph links enforce rules declared by a new kind', async () => {
  const manifest = parseKinds(source(), file, '/fixture');
  expect(manifest.findings).toEqual([]);
  const contract = graphContractOf(manifest);
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await createOneGraphSchema(owner, contract);
    const person = await personBinding(owner, contract);
    const call = (action: 'create' | 'edit' | 'read', args: Parameters<typeof authoredEntity>[6]) =>
      owner.transaction('write', tx => authoredEntity(tx, manifest, 'fixture', person, action, 'card', args));
    const create = async (title: string) => (await call('create', { values: { title, phase: 'draft' } })).entity!;
    const a = await create('A');
    const b = await create('B');
    const c = await create('C');
    await expect(call('edit', { uid: a.uid, ifRevision: a.revision, values: { phase: 'archived' } }))
      .rejects.toThrow(/catalog\.yaml:\d+:.*card.*draft.*archived.*not declared/u);
    expect((await call('read', { uid: a.uid })).entity?.values['phase']).toBe('draft');
    const ready = (await call('edit', { uid: a.uid, ifRevision: a.revision, values: { phase: 'ready' } })).entity!;
    expect(ready.values['phase']).toBe('ready');
    await expect(call('edit', { uid: a.uid, ifRevision: a.revision, values: { phase: 'archived' } }))
      .rejects.toThrow('changed since revision');

    const link = (kind: string, ...pairs: [string, string][]) => owner.transaction('write', async tx => {
      await activateGraphProducer(tx, contract, person);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edges: pairs.map(([from, to]) => ({
        kind, from: { kind: 'card', key: {}, uid: from }, to: { kind: 'card', key: {}, uid: to },
        producer: person.producer, producerVersion: person.version,
      })) });
    });
    await link('grouped-under', [a.uid, b.uid]);
    await expect(link('grouped-under', [a.uid, c.uid])).rejects.toThrow(/grouped-under.*at most one/u);
    await expect(link('grouped-under', [b.uid, a.uid])).rejects.toThrow(/grouped-under.*cycle/u);
    await expect(link('waits-for', [a.uid, b.uid], [b.uid, c.uid], [c.uid, a.uid])).rejects.toThrow(/waits-for.*cycle/u);
    await link('waits-for', [c.uid, a.uid], [c.uid, b.uid]);
  } finally {
    await owner.close();
  }
});
