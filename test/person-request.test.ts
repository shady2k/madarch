/**
 * The tracker's request record (Q1.5, docs/vision/tracker-decisions-2026-11-08.md): a person's words are kept byte for
 * byte with who wrote them and when, on the operation that created the item, while the item's own fields hold the
 * interpretation a person edits afterwards. The cases below are the owner's agreement: the request does not change when
 * the interpretation does, its bytes compare equal after the edit, and the author and the time stay the item's own.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { authoredEntity, AuthoredRefusal } from '../src/graph/authored.js';
import { createOneGraphSchema } from '../src/graph/one-graph.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { producerIdentityOf, type ProducerBinding } from '../src/graph/producer-binding.js';
import { personBinding } from '../src/graph/system-installation.js';
import { newUid } from '../src/graph/uid.js';
import { originalRequestOf, requestBytes, RequestRefusal } from '../src/graph/person-request.js';
import { parseKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner } from './test-database.js';

let owner: DatabaseOwner;
let person: ProducerBinding;
const manifest: KindsManifest = { ...parseKinds('kinds: {}', 'madarch/catalog.yaml', '/tmp'), kinds: new Map([
  ['note', { name: 'note', template: 'note.liquid', source: 'graph', origin: 'person', title: 'title', relations: [], line: 1, fields: [
    { name: 'title', type: 'text' }, { name: 'count', type: 'integer', nullable: true }, { name: 'flag', type: 'boolean', nullable: true },
  ] }],
  ['derived', { name: 'derived', template: 'derived.liquid', source: 'graph', origin: 'agent', title: 'title', relations: [], line: 2 }],
]) };
const call = (action: Parameters<typeof authoredEntity>[4], args: Parameters<typeof authoredEntity>[6] = {}) => owner.transaction('write', async (tx) => authoredEntity(tx, manifest, 'fixture', person, action, 'note', args));
const requestOf = (uid: string) => owner.run((tx) => originalRequestOf(tx, 'note', uid));
beforeAll(async () => { owner = await createTestDatabaseOwner({ graphContract: graphContractOf(manifest), authenticated: false }); await createOneGraphSchema(owner, graphContractOf(manifest)); person = await personBinding(owner, graphContractOf(manifest)); });
afterAll(async () => { await owner.close(); });

test('the original request survives every edit of the interpretation, byte for byte, with its author and time', async () => {
  // CRLF, a mixed script, an emoji and the run of spaces at both ends: bytes an edit must never normalise.
  const words = '  Почини печь\r\nчтобы она пекла при 240 °C 🍞  ';
  const made = (await call('create', { values: { title: 'Bake the bread', count: 1 }, words })).entity!;
  const request = (await requestOf(made.uid))!;
  expect(request.text).toBe(words);
  expect([...request.bytes]).toEqual([...new TextEncoder().encode(words)]);
  expect(request.digest).toBe(createHash('sha256').update(new TextEncoder().encode(words)).digest('hex'));
  expect(request.author).toBe(producerIdentityOf(person).principalUid);
  expect(Number.isFinite(Date.parse(request.at))).toBe(true);
  expect(request.operation).toMatch(/^[0-9a-f-]{36}$/u);

  // The interpretation is edited twice, once by the same person with words of its own.
  const edited = (await call('edit', { uid: made.uid, values: { title: 'Bake the sourdough', count: 2 } })).entity!;
  expect(edited.values).toEqual({ title: 'Bake the sourdough', count: 2, flag: null });
  await call('edit', { uid: made.uid, values: { flag: true }, words: 'and a second loaf' });
  const later = (await requestOf(made.uid))!;
  // The same record, not a copy of it: the words, their bytes, their digest, who wrote them and when.
  expect(later).toEqual(request);
  expect([...later.bytes]).toEqual([...request.bytes]);
  expect(later.text).toBe(words);
  expect(later.author).toBe(request.author);
  expect(later.at).toBe(request.at);
  expect(later.operation).toBe(request.operation);
  expect((await call('read', { uid: made.uid })).entity!.values).toEqual({ title: 'Bake the sourdough', count: 2, flag: true });
  // A read of the item shows the request beside its fields: the record a page or a CLI prints without a second walk.
  expect((await call('read', { uid: made.uid })).request).toEqual(request);
});

test('an item created without words has no request, and one item has one request', async () => {
  const silent = (await call('create', { values: { title: 'No words were said' } })).entity!;
  expect(await requestOf(silent.uid)).toBeUndefined();
  const said = (await call('create', { values: { title: 'Words were said' }, words: 'first words' })).entity!;
  await call('edit', { uid: said.uid, values: { count: 4 }, words: 'more words' });
  expect((await requestOf(said.uid))!.text).toBe('first words');
});

test('words UTF-8 cannot store as written are refused before they reach the store', () => {
  expect(() => requestBytes('half a pair \ud83d')).toThrow(RequestRefusal);
  expect(() => requestBytes('\udc00 alone')).toThrow(RequestRefusal);
  expect(requestBytes('a pair 🍞 and an \u{1F600} emoji')).toEqual(new TextEncoder().encode('a pair 🍞 and an \u{1F600} emoji'));
});

test('a request the store cannot keep verbatim is refused by the authored write, and nothing is written', async () => {
  const before = (await call('list')).entities!.length;
  try {
    await call('create', { values: { title: 'Broken request' }, words: 'a lone surrogate \ud83d in the middle' });
    throw new Error('expected a refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(AuthoredRefusal);
    expect((error as AuthoredRefusal).status).toBe(400);
    expect((error as AuthoredRefusal).message).toContain('UTF-8 cannot store as written');
  }
  expect((await call('list')).entities!.length).toBe(before);
});

test('the record names entities by their uid and answers nothing for an item the store does not hold', async () => {
  const made = (await call('create', { values: { title: 'Identity check' }, words: 'what identifies this' })).entity!;
  const request = (await requestOf(made.uid))!;
  // No machine-local id the store keeps for itself leaves it: the operation is a graph uid, not a row number.
  expect(request.operation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  expect(await owner.run((tx) => originalRequestOf(tx, 'note', newUid()))).toBeUndefined();
});
