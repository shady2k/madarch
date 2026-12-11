/**
 * The tracker's request record (Q1.5, docs/vision/tracker-decisions-2026-11-08.md): a person's words are kept byte for
 * byte with who wrote them and when, on the operation that created the item, while the item's own fields hold the
 * interpretation a person edits afterwards and a clarification is a later operation carrying words of its own. The cases
 * below are the owner's agreement: the request does not change when the interpretation does, its text compares equal
 * after the edit, the author and the time are the record's own, the words of the creating operation are never rewritten
 * or withdrawn, the clarifications come back in order, and text the store cannot keep as written is refused where it is
 * sent rather than stored.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { authoredEntity, AuthoredRefusal } from '../src/graph/authored.js';
import { createOneGraphSchema } from '../src/graph/one-graph.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { graphContractVersion } from '../src/graph/contract.js';
import { activateGraphProducer, producerIdentityOf, type ProducerBinding } from '../src/graph/producer-binding.js';
import { personBinding } from '../src/graph/system-installation.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { bindWriteCapability, writeAssertion } from '../src/graph/write.js';
import { newUid } from '../src/graph/uid.js';
import { requestBytes, RequestRefusal } from '../src/graph/person-request.js';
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
const read = async (uid: string) => await call('read', { uid });
beforeAll(async () => { owner = await createTestDatabaseOwner({ graphContract: graphContractOf(manifest), authenticated: false }); await createOneGraphSchema(owner, graphContractOf(manifest)); person = await personBinding(owner, graphContractOf(manifest)); });
afterAll(async () => { await owner.close(); });

/** One direct write of words onto an operation, with the capability a person's authoring holds. */
async function writeWordsOf(operationUid: string, operation: 'assert' | 'retract', value?: string): Promise<void> {
  const contract = withAssertionContract(writeContractOf(manifest));
  await owner.transaction('write', async (tx) => {
    const admitted = { ...await activateGraphProducer(tx, graphContractOf(manifest), person, 1), contractVersion: graphContractVersion(contract) };
    bindWriteCapability(tx, { ...admitted, permissions: [...admitted.permissions, { kind: 'system.operation', properties: ['words'], assert: true, retractOwn: true }] });
    const node = (await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [operationUid])).rows[0]!;
    await writeAssertion(tx, contract, { sort: 'vertex', kind: 'system.operation', subjectId: node.id, property: 'words', operation, ...(value === undefined ? {} : { value }) });
  });
}

test('the request survives every edit of the interpretation, with its text, digest, length, author and time', async () => {
  // CRLF, a mixed script, an emoji and the run of spaces at both ends: bytes an edit must never normalise.
  const words = '  Почини печь\r\nчтобы она пекла при 240 °C 🍞  ';
  const made = (await call('create', { values: { title: 'Bake the bread', count: 1 }, words })).entity!;
  const request = (await read(made.uid)).request!;
  expect(request.text).toBe(words);
  expect(request.digest).toBe(createHash('sha256').update(new TextEncoder().encode(words)).digest('hex'));
  expect(request.byteLength).toBe(new TextEncoder().encode(words).byteLength);
  expect(request.author).toBe(producerIdentityOf(person).principalUid);
  expect(Number.isFinite(Date.parse(request.at))).toBe(true);
  expect(request.operation).toMatch(/^[0-9a-f-]{36}$/u);
  // The record is JSON as it is: the words' buffer never leaves the module that keeps them.
  expect(Object.keys(request).sort()).toEqual(['at', 'author', 'byteLength', 'digest', 'operation', 'text']);
  expect(JSON.parse(JSON.stringify(request))).toEqual(request);

  // The interpretation is edited twice, once by the same person with words of its own.
  const edited = (await call('edit', { uid: made.uid, values: { title: 'Bake the sourdough', count: 2 } })).entity!;
  expect(edited.values).toEqual({ title: 'Bake the sourdough', count: 2, flag: null });
  await call('edit', { uid: made.uid, values: { flag: true }, words: 'and a second loaf' });
  const later = (await read(made.uid)).request!;
  // The same record, not a copy of it: the words, their digest and length, who wrote them and when.
  expect(later).toEqual(request);
  expect(later.text).toBe(words);
  expect((await call('read', { uid: made.uid })).entity!.values).toEqual({ title: 'Bake the sourdough', count: 2, flag: true });
});

test('a clarification is a later operation carrying its own words, read back in order beside the request', async () => {
  const made = (await call('create', { values: { title: 'Clarified' }, words: 'first words' })).entity!;
  expect((await read(made.uid)).clarifications).toBeUndefined();
  await call('edit', { uid: made.uid, values: { count: 1 }, words: 'make it twice as big' });
  await call('edit', { uid: made.uid, values: { flag: true }, words: 'and mark it urgent' });
  const answer = await read(made.uid);
  expect(answer.request!.text).toBe('first words');
  expect(answer.clarifications!.map((held) => held.text)).toEqual(['make it twice as big', 'and mark it urgent']);
  for (const clarification of answer.clarifications!) {
    expect(clarification.author).toBe(producerIdentityOf(person).principalUid);
    expect(Number.isFinite(Date.parse(clarification.at))).toBe(true);
    expect(clarification.operation).not.toBe(answer.request!.operation);
  }
});

test('an item created without words has no request, and its edits are still clarifications', async () => {
  const silent = (await call('create', { values: { title: 'No words were said' } })).entity!;
  expect((await read(silent.uid)).request).toBeUndefined();
  await call('edit', { uid: silent.uid, values: { count: 4 }, words: 'here is why' });
  const answer = await read(silent.uid);
  expect(answer.request).toBeUndefined();
  expect(answer.clarifications!.map((held) => held.text)).toEqual(['here is why']);
});

test('the words of the creating operation cannot be stated again, nor withdrawn', async () => {
  const made = (await call('create', { values: { title: 'Never rewritten' }, words: 'the first words' })).entity!;
  const operation = (await read(made.uid)).request!.operation;
  await expect(writeWordsOf(operation, 'assert', 'a rewritten request')).rejects.toThrow('IMMUTABLE_OPERATION_WORDS');
  await expect(writeWordsOf(operation, 'retract')).rejects.toThrow('IMMUTABLE_OPERATION_WORDS');
  // The record is untouched by the refused writes.
  const answer = await read(made.uid);
  expect(answer.request!.text).toBe('the first words');
  expect(answer.clarifications).toBeUndefined();
});

test('words the store cannot keep as written are refused before they reach it', async () => {
  expect(() => requestBytes('half a pair \ud83d')).toThrow(RequestRefusal);
  expect(() => requestBytes('\udc00 alone')).toThrow(RequestRefusal);
  expect(() => requestBytes('before \0 after')).toThrow(/NUL character/u);
  expect([...requestBytes('a pair 🍞 and an \u{1F600} emoji')]).toEqual([...new TextEncoder().encode('a pair 🍞 and an \u{1F600} emoji')]);

  const before = (await call('list')).entities!.length;
  for (const words of ['a lone surrogate \ud83d in the middle', 'a NUL \0 in the middle']) {
    try {
      await call('create', { values: { title: 'Broken request' }, words });
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(AuthoredRefusal);
      expect((error as AuthoredRefusal).status).toBe(400);
      expect((error as AuthoredRefusal).message).toMatch(/UTF-8 cannot store as written|NUL character/u);
    }
  }
  expect((await call('list')).entities!.length).toBe(before);
});

test('the record names entities by their uid and answers nothing for an item the store does not hold', async () => {
  const made = (await call('create', { values: { title: 'Identity check' }, words: 'what identifies this' })).entity!;
  const request = (await read(made.uid)).request!;
  // No machine-local id the store keeps for itself leaves it: the operation is a graph uid, not a row number.
  expect(request.operation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  await expect(call('read', { uid: newUid() })).rejects.toThrow(/entity not found/u);
});
