/**
 * The wake one committed publication raises (ALX-2181): the writer's notification is delivered when its transaction
 * commits and never when it rolls back, it names the scopes the publication touched, and a burst of commits reaches
 * the listening process once. The transport is the store's own PostgreSQL, so the case runs on the run's real server.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { clusterQuery, type RunningCluster } from '../src/adapters/postgres-cluster.js';
import { announceGraphChange, CHANGE_CHANNEL, changePayloadOf, changeScopesOf, listenForGraphChanges, noticeOfPayload, type ChangeListener, type ChangeScope } from '../src/graph/change-notifications.js';
import { testStoreServer } from './test-database.js';

let cluster: RunningCluster;
const opened: { readonly owner: DatabaseOwner; readonly database: string }[] = [];

beforeAll(async () => {
  const server = await testStoreServer();
  cluster = { dataDir: server.socketDir, socketDir: server.socketDir, port: server.port, user: server.user, bin: '', stop: async () => undefined };
}, 120_000);

afterAll(async () => {
  for (const held of opened) {
    await held.owner.close().catch(() => undefined);
    await clusterQuery(cluster, 'postgres', `DROP DATABASE IF EXISTS "${held.database}" WITH (FORCE)`).catch(() => undefined);
  }
});

/** The calls the listener made: read in order, each one waited for under a bound of its own. */
/** One wake the listener handed over: the scopes it named, and the kinds when it stated them. */
interface Wake {
  readonly scopes: readonly ChangeScope[];
  readonly kinds?: readonly string[];
}

class WakeRecorder {
  private readonly calls: Wake[] = [];
  private readonly waiting: ((wake: Wake) => void)[] = [];
  private heard = 0;

  record = (scopes: readonly ChangeScope[], kinds?: readonly string[]): void => {
    this.calls.push({ scopes: [...scopes], ...(kinds === undefined ? {} : { kinds: [...kinds] }) });
    this.flush();
  };

  /** The next call this case has not read yet, or a failure naming that none arrived within five seconds. */
  next = (): Promise<Wake> => new Promise<Wake>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no change notice arrived within 5 000 ms')), 5_000);
    this.waiting.push((wake) => { clearTimeout(timer); resolve(wake); });
    this.flush();
  });

  get count(): number {
    return this.calls.length;
  }

  private flush = (): void => {
    while (this.waiting.length > 0 && this.heard < this.calls.length) {
      const resolve = this.waiting.shift()!;
      resolve(this.calls[this.heard++]!);
    }
  };
}

/** A database of this file's own on the run's server: no schema is needed to raise and hear a notification. */
async function openCase(): Promise<DatabaseOwner> {
  const database = `t_notify_${String(process.pid)}_${String(opened.length)}`;
  await clusterQuery(cluster, 'postgres', `CREATE DATABASE "${database}"`);
  const owner = await createDatabaseOwner({ cluster: { socketDir: cluster.socketDir }, database, connectOnly: true });
  opened.push({ owner, database });
  return owner;
}

/** One publication's wake, raised inside a write transaction of its own. */
async function publish(owner: DatabaseOwner, kinds: readonly string[]): Promise<void> {
  await owner.transaction('write', async (tx) => { await announceGraphChange(tx, kinds); });
}

function listen(recorder: WakeRecorder, options: { readonly coalesceMs?: number; readonly onListening?: () => void } = {}): Promise<ChangeListener> {
  const database = opened.at(-1)!.database;
  // The listener names itself, so a case can find and end its own connection: the reconnect is what is measured there.
  return listenForGraphChanges({ host: cluster.socketDir, port: cluster.port, user: cluster.user, database, application_name: 'fixture-listener' }, recorder.record, options);
}

/** Ends the listener's own backend, as a restarted server or a dropped link does. */
async function dropListener(database: string): Promise<boolean> {
  const rows = await clusterQuery<{ ended: boolean }>(cluster, database, "SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity WHERE application_name='fixture-listener' AND datname=$1", [database]);
  return rows.some(row => row.ended);
}

test('a publication is classified by the scopes its kinds move, by code point', () => {
  expect(changeScopesOf(['note'])).toEqual(['fact']);
  expect(changeScopesOf(['manifest.kind'])).toEqual(['catalogue']);
  expect(changeScopesOf(['system.run'])).toEqual(['run']);
  expect(changeScopesOf(['system.unit', 'system.progress'])).toEqual(['run']);
  expect(changeScopesOf(['manifest.kind', 'note', 'system.run'])).toEqual(['catalogue', 'fact', 'run']);
  // The engine's own bookkeeping kinds alone move nothing a page shows, and a publication that writes no declared kind
  // is still the product's facts moving.
  expect(changeScopesOf(['system.operation'])).toEqual(['fact']);
  expect(changeScopesOf([])).toEqual(['fact']);
  expect(noticeOfPayload(changePayloadOf(['run', 'fact']))?.scopes).toEqual(['fact', 'run']);
  expect(noticeOfPayload('not json')).toBeUndefined();
  expect(noticeOfPayload('{"scopes":["other"]}')).toBeUndefined();
  // A payload states its kinds whole or states none: a short one is what the channel's limit left of it.
  expect(noticeOfPayload(changePayloadOf(['fact'], ['quill.sheet', 'quill.file']))).toEqual({ scopes: ['fact'], kinds: ['quill.file', 'quill.sheet'] });
  expect(noticeOfPayload(changePayloadOf(['fact']))).toEqual({ scopes: ['fact'] });
});

test('a notification is delivered after the commit that raised it and never after a rollback', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  const listener = await listen(recorder);
  try {
    await publish(owner, ['note']);
    expect((await recorder.next()).scopes).toEqual(['fact']);
    const before = recorder.count;
    await expect(owner.transaction('write', async (tx) => { await announceGraphChange(tx, ['manifest.kind']); throw new Error('fixture rollback'); })).rejects.toThrow('fixture rollback');
    // A refused operation may commit its receipt and author without publishing any entity.
    await publish(owner, ['system.operation', 'system.operation-author']);
    // The rollback discards the notification with the transaction it was raised in.
    await Bun.sleep(150);
    expect(recorder.count).toBe(before);
  } finally { await listener.close(); }
}, 60_000);

test('a burst of commits reaches the listener once, with the union of its scopes', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  // The window is the case's own rather than the default 75 ms: three transactions of a loaded machine still land inside it,
  // and the observation does not depend on how fast this box is (the review of ALX-2200, finding 10).
  const listener = await listen(recorder, { coalesceMs: 1_500 });
  try {
    await Promise.all([publish(owner, ['note']), publish(owner, ['system.run']), publish(owner, ['manifest.kind'])]);
    expect([...(await recorder.next()).scopes].sort()).toEqual(['catalogue', 'fact', 'run']);
    await Bun.sleep(200);
    // Three commits inside one coalescing window: one read of the store's state, not three.
    expect(recorder.count).toBe(1);
  } finally { await listener.close(); }
}, 60_000);

test('a burst hands over every kind it wrote, and none when one of its payloads stated none (ALX-3478)', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  const listener = await listen(recorder, { coalesceMs: 1_500 });
  try {
    await Promise.all([publish(owner, ['quill.sheet']), publish(owner, ['quill.file'])]);
    // Every kind the burst wrote, in the order the reader compares them: the list a page reads as the whole movement.
    expect((await recorder.next()).kinds).toEqual(['quill.file', 'quill.sheet']);
    // A payload that stated no kinds is one the channel's limit shortened, or one written by an older writer: the reader
    // reads every kind the movement touched rather than a list that promises less than it holds.
    await owner.transaction('write', async (tx) => { await tx.query('SELECT pg_notify($1, $2)', [CHANGE_CHANNEL, JSON.stringify({ scopes: ['fact'] })]); });
    const shortened = await recorder.next();
    expect(shortened.scopes).toEqual(['fact']);
    expect(shortened.kinds).toBeUndefined();
  } finally { await listener.close(); }
}, 60_000);

test('the listener reports every connection it stands up, so a commit missed while away is compared afterwards', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  let listened = 0;
  const listener = await listen(recorder, { onListening: () => { listened += 1; } });
  try {
    // The first connection is reported before the listener answers, so a caller compares the store at once.
    expect(listened).toBe(1);
    expect(await dropListener(opened.at(-1)!.database)).toBe(true);
    const started = performance.now();
    while (performance.now() - started < 8_000 && listened < 2) await Bun.sleep(25);
    expect(listened).toBe(2);
    // The re-opened connection hears the next commit: the wake after a failure is not a wake this listener lost for good.
    await publish(owner, ['note']);
    expect((await recorder.next()).scopes).toEqual(['fact']);
  } finally { await listener.close(); }
}, 60_000);

test('a closed listener hears nothing more', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  const listener = await listen(recorder);
  await listener.close();
  await publish(owner, ['note']);
  await Bun.sleep(150);
  expect(recorder.count).toBe(0);
}, 60_000);
