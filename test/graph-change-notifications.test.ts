/**
 * The wake one committed publication raises (ALX-2181): the writer's notification is delivered when its transaction
 * commits and never when it rolls back, it names the scopes the publication touched, and a burst of commits reaches
 * the listening process once. The transport is the store's own PostgreSQL, so the case runs on the run's real server.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { clusterQuery, type RunningCluster } from '../src/adapters/postgres-cluster.js';
import { announceGraphChange, changePayloadOf, changeScopesOf, listenForGraphChanges, scopesOfPayload, type ChangeListener, type ChangeScope } from '../src/graph/change-notifications.js';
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
class WakeRecorder {
  private readonly calls: ChangeScope[][] = [];
  private readonly waiting: ((scopes: readonly ChangeScope[]) => void)[] = [];
  private heard = 0;

  record = (scopes: readonly ChangeScope[]): void => {
    this.calls.push([...scopes]);
    this.flush();
  };

  /** The next call this case has not read yet, or a failure naming that none arrived within five seconds. */
  next = (): Promise<readonly ChangeScope[]> => new Promise<readonly ChangeScope[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no change notice arrived within 5 000 ms')), 5_000);
    this.waiting.push((scopes) => { clearTimeout(timer); resolve(scopes); });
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
  expect(scopesOfPayload(changePayloadOf(['run', 'fact']))).toEqual(['fact', 'run']);
  expect(scopesOfPayload('not json')).toEqual([]);
  expect(scopesOfPayload('{"scopes":["other"]}')).toEqual([]);
});

test('a notification is delivered after the commit that raised it and never after a rollback', async () => {
  const owner = await openCase();
  const recorder = new WakeRecorder();
  const listener = await listen(recorder);
  try {
    await publish(owner, ['note']);
    expect(await recorder.next()).toEqual(['fact']);
    const before = recorder.count;
    await expect(owner.transaction('write', async (tx) => { await announceGraphChange(tx, ['manifest.kind']); throw new Error('fixture rollback'); })).rejects.toThrow('fixture rollback');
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
    expect([...(await recorder.next())].sort()).toEqual(['catalogue', 'fact', 'run']);
    await Bun.sleep(200);
    // Three commits inside one coalescing window: one read of the store's state, not three.
    expect(recorder.count).toBe(1);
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
    expect(await recorder.next()).toEqual(['fact']);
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
