import { expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as assertionReads from '../src/graph/assertion-read.js';
import { authoredEntity } from '../src/graph/authored.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { activateGraphProducer } from '../src/graph/producer-binding.js';
import { personBinding } from '../src/graph/system-installation.js';
import { publishValidatedManifests, readPublishedManifest, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publicationContractOf } from '../src/graph/publication-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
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
  const unknownField = parseKinds(source().replace('  - name: grouped-under', '  - name: grouped-under\n    unexpected: true'), file, '/fixture');
  expect(unknownField.findings).toContainEqual(expect.objectContaining({ file, message: expect.stringMatching(/unexpected.*fields are.*behaviour/u) }));
  const weakened = parseKinds(source().replace('max: 1', 'max: null'), file, '/fixture');
  expect(weakened.unreadable).toBe(true);
  expect(weakened.findings).toContainEqual(expect.objectContaining({ file, message: expect.stringMatching(/grouped-under.*requires at most one/u) }));
});

test('queue workflow states and satisfying statuses must be declared and reversible', () => {
  const declare = (extra: string) => parseKinds(source().replace('        transitions:', `${extra}\n        transitions:`), file, '/fixture');
  const unknown = declare('        satisfies: [missing]');
  expect(unknown.unreadable).toBe(true);
  expect(unknown.findings).toContainEqual(expect.objectContaining({ file, line: 15, message: expect.stringContaining('satisfies lists distinct declared statuses') }));
  const oneWay = declare('        queue: { ready: draft, claimed: ready }');
  expect(oneWay.unreadable).toBe(true);
  expect(oneWay.findings).toContainEqual(expect.objectContaining({ file, line: 15, message: expect.stringContaining('transitions in both directions') }));
});

test('authored edits and graph links enforce rules declared by a new kind', async () => {
  const manifest = parseKinds(source(), file, '/fixture');
  expect(manifest.findings).toEqual([]);
  const contract = graphContractOf(manifest);
  const owner = await createTestDatabaseOwner({ graphContract: publicationContractOf(manifest) });
  try {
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

    const card = (uid: string) => ({ kind: 'card', key: {}, uid });
    const producer = { producer: person.producer, producerVersion: person.version };
    const batch = spyOn(assertionReads, 'loadAssertionsBatch');
    try {
      await owner.transaction('write', async tx => {
        await activateGraphProducer(tx, contract, person);
        await publishGraphDrafts(tx, contract, {
          vertices: [{ ...card(a.uid), ...producer, values: { phase: 'archived' } }, { ...card(b.uid), ...producer, values: { phase: 'ready' } }],
          removals: [],
        });
      });
      const reads = batch.mock.calls.filter(([, requests]) => requests.some(request => request.kind === 'card' && request.properties.includes('phase')));
      expect(reads).toHaveLength(1);
      expect(reads[0]![1]).toHaveLength(1);
      expect(reads[0]![1][0]).toMatchObject({ sort: 'vertex', kind: 'card', properties: ['phase'] });
      expect(new Set(reads[0]![1][0]!.subjectIds).size).toBe(2);
    } finally {
      batch.mockRestore();
    }
    expect((await call('read', { uid: a.uid })).entity?.values['phase']).toBe('archived');
    expect((await call('read', { uid: b.uid })).entity?.values['phase']).toBe('ready');

    const link = (kind: string, ...pairs: [string, string, string?][]) => owner.transaction('write', async tx => {
      await activateGraphProducer(tx, contract, person);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edges: pairs.map(([from, to, validFrom]) => ({
        kind, from: card(from), to: card(to), ...producer, ...(validFrom === undefined ? {} : { validFrom }),
      })) });
    });
    await expect(link('waits-for', [a.uid, b.uid, '2020-01-01T00:00:00.000Z'], [a.uid, b.uid])).rejects.toThrow(/waits-for.*immediate/u);
    await link('grouped-under', [a.uid, b.uid]);
    const refusal = link('grouped-under', [a.uid, c.uid]);
    await expect(refusal).rejects.toThrow(/grouped-under.*at most one.*"[0-9a-f-]{36}"/u);
    const response = await refusal.catch((error: unknown) => JSON.parse(JSON.stringify(error)));
    expect(response.actual).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
    await expect(link('grouped-under', [b.uid, a.uid])).rejects.toThrow(/grouped-under.*cycle/u);
    await expect(link('waits-for', [a.uid, b.uid], [b.uid, c.uid], [c.uid, a.uid])).rejects.toThrow(/waits-for.*cycle/u);
    await link('waits-for', [c.uid, a.uid], [c.uid, b.uid], [c.uid, a.uid]);
  } finally {
    await owner.close();
  }
});

test('republishing a manifest refuses removal of an installed link behaviour', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-work-rules-'));
  try {
    mkdirSync(join(folder, 'madarch'));
    execFileSync('git', ['init', '-q', folder]);
    execFileSync('git', ['-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', 'commit', '--allow-empty', '-qm', 'fixture']);
    writeFolderManifest(folder, source());
    const initial = validateProductManifests(folder);
    if (!initial.ok || initial.value === undefined) throw new Error(JSON.stringify(initial));
    const owner = await createTestDatabaseOwner({ graphContract: publicationContractOf(initial.value.manifest) });
    try {
      await publishValidatedManifests(owner, initial.value);
      writeFolderManifest(folder, source().replace('    behaviour: hierarchy\n', ''));
      const changed = validateProductManifests(folder);
      if (!changed.ok || changed.value === undefined) throw new Error(JSON.stringify(changed));
      await expect(publishValidatedManifests(owner, changed.value))
        .rejects.toThrow(/catalog\.yaml:\d+: edge "grouped-under": cannot remove its installed hierarchy behaviour/u);
      expect((await owner.run(tx => readPublishedManifest(tx)))?.edges?.get('grouped-under')?.behaviour).toBe('hierarchy');
    } finally {
      await owner.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
