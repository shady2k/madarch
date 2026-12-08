import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import type { SqlExecutor } from '../src/sql-driver.js';

/**
 * Writers may overlap in the opposite order of their transactions: a transaction that opened first waits for the graph
 * write lock while a transaction that opened later takes it and commits. A write dated by the transaction start then
 * lands *before* the statement it just followed, so the stream read at its own instant meets no current assertion and
 * publishes a second open one for the same slot — the intermittent red of the ordinary plugin partition job. A write
 * therefore dates at the slot's standing statement when that one is later and already acting, and at its acceptance
 * instant otherwise (0039 §25): a fact dated in the future is not standing yet, and a named end bounds the adopted start.
 */
const contract: GraphContract = {
  vertex: [{ name: 'instant-order', table: generatedTableName('instant-order', 'vertex'), key: ['name'], capability: 'fixture', fields: [
    { name: 'name', type: 'text' }, { name: 'note', type: 'text' },
  ] }],
  edge: [{ name: 'instant-link', capability: 'fixture', from: ['instant-order'], to: ['instant-order'], fields: [], repeats: false,
    cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'links', in: 'linked from' }, ru: { out: 'ссылается', in: 'ссылка от' } } }],
  dictionary: [],
};

const draft = (note: string, interval: { readonly validFrom?: string; readonly validTo?: string } = {}) =>
  ({ kind: 'instant-order', key: { name: 'one' }, values: { note }, producer: 'fixture', producerVersion: '1', ...interval });

/**
 * The first transaction opens first and reaches the lock last; the second opens later and commits while it waits. Both
 * writers are handed the first transaction's own instant, so a case can name a validity around it. The barrier is
 * released and the delayed transaction joined on the failing path too: a failure of the committed writer must surface as
 * itself, never as a transaction left open while the owners close.
 */
async function interleaved(delayedWrite: (tx: SqlExecutor, instant: number) => Promise<void>, committedWrite: (tx: SqlExecutor, instant: number) => Promise<void>) {
  const firstOwner = await createTestDatabaseOwner({ graphContract: contract });
  const connection = await firstOwner.run(async tx => await tx.query<{ name: string }>('SELECT current_database() AS name'));
  // A second owner opens its own connection to the SAME database: one owner runs one transaction at a time.
  const secondOwner = await createTestDatabaseOwner({ graphContract: contract, database: connection.rows[0]!.name });
  try {
    let opened!: () => void;
    const firstOpened = new Promise<void>(resolve => { opened = () => resolve(); });
    let resume!: () => void;
    const secondCommitted = new Promise<void>(resolve => { resume = () => resolve(); });
    let instant = 0;
    const delayed = firstOwner.transaction('write', async tx => {
      const held = await tx.query<{ instant: string }>('SELECT floor(extract(epoch FROM transaction_timestamp())*1000)::bigint AS instant');
      instant = Number(held.rows[0]!.instant);
      opened();
      await secondCommitted;
      await delayedWrite(tx, instant);
    });
    await firstOpened;
    let committedError: unknown;
    try {
      await secondOwner.transaction('write', async tx => { await committedWrite(tx, instant); });
    } catch (error) { committedError = error; }
    finally { resume(); }
    let delayedError: unknown;
    try { await delayed; } catch (error) { delayedError = error; }
    if (committedError !== undefined) throw committedError;
    if (delayedError !== undefined) throw delayedError;
    return await firstOwner.run(async tx => await loadAssertions(tx, 'vertex', 'instant-order', ['$exists', 'note']));
  } finally {
    await secondOwner.close();
    await firstOwner.close();
  }
}

const facts = (note: string) => async (tx: SqlExecutor) => {
  await publishGraphDrafts(tx, contract, { vertices: [draft(note)], removals: [] });
};

const from = (note: string, validFrom: string) => async (tx: SqlExecutor) => {
  await publishGraphDrafts(tx, contract, { vertices: [draft(note, { validFrom })], removals: [] });
};

const until = (note: string, validTo: string) => async (tx: SqlExecutor) => {
  await publishGraphDrafts(tx, contract, { vertices: [draft(note, { validTo })], removals: [] });
};

type Rows = Awaited<ReturnType<typeof loadAssertions>>;
const noteOf = (rows: Rows, value: string) => rows.find(row => row.property === 'note' && row.value === value)!;

test('the same fact written by two writers that overlap keeps one open assertion per property', async () => {
  const rows = await interleaved(facts('same'), facts('same'));
  for (const property of ['$exists', 'note']) {
    expect(rows.filter(row => row.property === property && row.validTo === null)).toHaveLength(1);
  }
  expect(rows).toHaveLength(2);
}, 30_000);

test('a fact written after a committed one is valid after it, whatever order their transactions opened in', async () => {
  const rows = await interleaved(facts('delayed'), facts('committed'));
  const delayed = noteOf(rows, 'delayed'), committed = noteOf(rows, 'committed');
  // The later write is the later knowledge: a current read answers it, so its validity must not start before the row it
  // followed. With the bug it starts earlier, and the stale value stands as the newer of the two.
  expect(Date.parse(delayed.validFrom)).toBeGreaterThanOrEqual(Date.parse(committed.validFrom));
}, 30_000);

test('a validity the writer names explicitly is never moved by the slot\'s standing statement', async () => {
  const backdated = new Date(Date.now() - 60_000).toISOString();
  const rows = await interleaved(from('backdated', backdated), facts('committed'));
  expect(noteOf(rows, 'backdated').validFrom).toBe(backdated);
  expect(Date.parse(noteOf(rows, 'backdated').validFrom)).toBeLessThan(Date.parse(noteOf(rows, 'committed').validFrom));
}, 30_000);

test('a fact dated in the future does not date the next default write in the future', async () => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const rows = await interleaved(facts('today'), from('tomorrow', tomorrow));
  const today = noteOf(rows, 'today'), planned = noteOf(rows, 'tomorrow');
  expect(planned.validFrom).toBe(tomorrow);
  // The write without dates is accepted now, not at the future fact's start, so today's view answers it.
  expect(Date.parse(today.validFrom)).toBeLessThanOrEqual(Date.now());
  expect(Date.parse(today.validFrom)).toBeLessThan(Date.parse(planned.validFrom));
  expect(today.validTo).toBeNull();
  expect(planned.validTo).toBeNull();
}, 30_000);

test('a write that names only its end keeps the interval valid under a future-dated standing fact', async () => {
  const end = new Date(Date.now() + 3_600_000).toISOString();
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const rows = await interleaved(until('ended', end), from('tomorrow', tomorrow));
  const ended = noteOf(rows, 'ended');
  // [now, +1h): a start taken from the fact dated tomorrow would give [tomorrow, +1h) and the assertion CHECK would
  // refuse the whole batch instead of keeping the write.
  expect(ended.validTo).toBe(end);
  expect(Date.parse(ended.validFrom)).toBeLessThan(Date.parse(end));
  expect(Date.parse(ended.validFrom)).toBeLessThanOrEqual(Date.now());
}, 30_000);

test('a write that names only its end never starts at or after that end', async () => {
  // The standing fact starts 20 ms after this transaction opened, so it is already acting when the delayed write is
  // accepted; the end is that same start. Only the end bound keeps the interval [opened, end) instead of [end, end).
  const start = (instant: number) => new Date(instant + 20).toISOString();
  const rows = await interleaved(
    async (tx, instant) => { await until('only-end', start(instant))(tx); },
    async (tx, instant) => { await from('near', start(instant))(tx); },
  );
  const ended = noteOf(rows, 'only-end'), near = noteOf(rows, 'near');
  expect(ended.validTo).toBe(near.validFrom);
  expect(Date.parse(ended.validFrom)).toBeLessThan(Date.parse(ended.validTo!));
}, 30_000);

test('an implicit edge never starts before an endpoint admitted by a competing writer', async () => {
  const first = { kind: 'instant-order', key: { name: 'one' } };
  const second = { kind: 'instant-order', key: { name: 'two' } };
  const source = { producer: 'fixture', producerVersion: '1' };
  let edgeStart: number | undefined;
  let endpointStart: number | undefined;
  const rows = await interleaved(async tx => {
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...first, ...source }], removals: [],
      edges: [{ kind: 'instant-link', from: first, to: second, ...source }],
    });
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    const [edge] = await loadAssertions(tx, 'edge', 'instant-link', ['$exists']);
    edgeStart = Date.parse(edge!.validFrom);
  }, async (tx, openedAt) => {
    // Make the endpoint valid strictly after the first transaction opened, and already valid when it resumes.
    await tx.query('SELECT pg_sleep(0.005)');
    endpointStart = openedAt + 1;
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...second, ...source, validFrom: new Date(endpointStart).toISOString() }], removals: [],
    });
  });
  expect(edgeStart!).toBeGreaterThanOrEqual(endpointStart!);
  const births = rows.filter(row => row.property === '$exists').map(row => Date.parse(row.validFrom));
  expect(births.toSorted((a, b) => a - b)).toEqual([endpointStart!, edgeStart!]);
}, 30_000);
