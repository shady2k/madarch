/**
 * An authored deletion is a committed change like any other (ALX-2181, the review of ALX-2200 finding 7): it goes through
 * `removeEntity`, which now raises the same transaction's `pg_notify` as the one writer's publication, so a page open in
 * the serving process hears it — the local `notify()` of the CLI that pressed the delete reaches no other process. The
 * wake is delivered by the store itself, on commit and never on rollback, so the case runs on the run's real server.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { listenForGraphChanges, type ChangeListener, type ChangeScope } from '../src/graph/change-notifications.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { personBinding } from '../src/graph/system-installation.js';
import { authoredEntity } from '../src/graph/authored.js';
import type { ProducerBinding } from '../src/graph/producer-binding.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { createTestDatabaseOwner, dropDatabase, testStoreServer } from './test-database.js';

const manifest: KindsManifest = { ...parseKinds('kinds: {}', 'madarch/catalog.yaml', '/tmp'), kinds: new Map([
  ['note', { name: 'note', template: 'note.liquid', source: 'graph', origin: 'person', title: 'title', relations: [], line: 1, fields: [
    { name: 'title', type: 'text' },
  ] }],
]) };

let owner: DatabaseOwner;
let person: ProducerBinding;
let database = '';
let socket = '';
let port = 0;
let user = '';
let listener: ChangeListener | undefined;
const heard: ChangeScope[][] = [];

beforeAll(async () => {
  const server = await testStoreServer();
  socket = server.socketDir;
  port = server.port;
  user = server.user;
  database = `t_remove_notify_${String(process.pid)}`;
  // A database this file names is this file's to drop; it is prepared with the graph schema before the first write.
  owner = await createTestDatabaseOwner({ graphContract: graphContractOf(manifest), authenticated: false, database, socket });
  person = await personBinding(owner, graphContractOf(manifest));
  listener = await listenForGraphChanges({ host: socket, port, user, database }, (scopes) => { heard.push([...scopes]); });
}, 120_000);

afterAll(async () => {
  await listener?.close().catch(() => undefined);
  await owner?.close().catch(() => undefined);
  if (database !== '') await dropDatabase(socket, database).catch(() => undefined);
});

/** Waits for a wake after the position this case read, under a bound of its own. */
async function wokenAfter(position: number): Promise<readonly ChangeScope[] | undefined> {
  const started = performance.now();
  while (performance.now() - started < 5_000) {
    if (heard.length > position) return heard[position];
    await Bun.sleep(25);
  }
  return undefined;
}

/**
 * An authored entity the cases delete, created through the same path a person's page uses. Its own wake is read here, so
 * the position a case takes afterwards stands after every notice the creation raised: a wake arrives when the store
 * delivers it, never when the transaction that raised it returns.
 */
async function made(title: string): Promise<string> {
  const position = heard.length;
  const created = await owner.transaction('write', async tx => await authoredEntity(tx, manifest, 'fixture', person, 'create', 'note', { values: { title } }));
  expect(await wokenAfter(position)).toEqual(['fact']);
  return created.entity!.uid;
}

test('a committed deletion wakes a listener in another process with the fact scope', async () => {
  const uid = await made('Committed deletion');
  const position = heard.length;
  await owner.transaction('write', async tx => await authoredEntity(tx, manifest, 'fixture', person, 'delete', 'note', { uid, words: 'withdraw precisely' }));
  expect(await wokenAfter(position)).toEqual(['fact']);
}, 60_000);

test('a deletion that rolls back raises no wake', async () => {
  const uid = await made('Rolled-back deletion');
  const position = heard.length;
  await expect(owner.transaction('write', async tx => {
    await authoredEntity(tx, manifest, 'fixture', person, 'delete', 'note', { uid });
    throw new Error('fixture rollback');
  })).rejects.toThrow('fixture rollback');
  // PostgreSQL discards the notification with the transaction that raised it, so nothing is read that did not land.
  await Bun.sleep(300);
  expect(heard.length).toBe(position);
  const read = await owner.transaction('snapshot', async tx => await authoredEntity(tx, manifest, 'fixture', person, 'read', 'note', { uid }));
  expect(read.entity?.values).toEqual({ title: 'Rolled-back deletion' });
}, 60_000);
