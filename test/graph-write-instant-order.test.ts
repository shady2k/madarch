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
 * therefore dates at the slot's standing statement when that one is later, and the transaction's own instant otherwise.
 */
const contract: GraphContract = {
  vertex: [{ name: 'instant-order', table: generatedTableName('instant-order', 'vertex'), key: ['name'], capability: 'fixture', fields: [
    { name: 'name', type: 'text' }, { name: 'note', type: 'text' },
  ] }],
  edge: [], dictionary: [],
};

const draft = (note: string) => ({ kind: 'instant-order', key: { name: 'one' }, values: { note }, producer: 'fixture', producerVersion: '1' });

/** The first transaction opens first and reaches the lock last; the second opens later and commits while it waits. */
async function interleaved(first: (tx: SqlExecutor) => Promise<void>, second: (tx: SqlExecutor) => Promise<void>) {
  const firstOwner = await createTestDatabaseOwner({ graphContract: contract });
  const connection = await firstOwner.run(async tx => await tx.query<{ name: string }>('SELECT current_database() AS name'));
  // A second owner opens its own connection to the SAME database: one owner runs one transaction at a time.
  const secondOwner = await createTestDatabaseOwner({ graphContract: contract, database: connection.rows[0]!.name });
  try {
    let opened!: () => void;
    const firstOpened = new Promise<void>(resolve => { opened = () => resolve(); });
    let resume!: () => void;
    const secondCommitted = new Promise<void>(resolve => { resume = () => resolve(); });
    const delayed = firstOwner.transaction('write', async tx => { opened(); await secondCommitted; await first(tx); });
    await firstOpened;
    await secondOwner.transaction('write', async tx => { await second(tx); });
    resume();
    await delayed;
    return await firstOwner.run(async tx => await loadAssertions(tx, 'vertex', 'instant-order', ['$exists', 'note']));
  } finally {
    await secondOwner.close();
    await firstOwner.close();
  }
}

const facts = (note: string) => async (tx: SqlExecutor) => {
  await publishGraphDrafts(tx, contract, { vertices: [draft(note)], removals: [] });
};

test('the same fact written by two writers that overlap keeps one open assertion per property', async () => {
  const rows = await interleaved(facts('same'), facts('same'));
  for (const property of ['$exists', 'note']) {
    expect(rows.filter(row => row.property === property && row.validTo === null)).toHaveLength(1);
  }
  expect(rows).toHaveLength(2);
}, 30_000);

test('a fact written after a committed one is valid after it, whatever order their transactions opened in', async () => {
  const rows = await interleaved(facts('delayed'), facts('committed'));
  const notes = rows.filter(row => row.property === 'note');
  expect(notes.map(row => row.value).sort()).toEqual(['committed', 'delayed']);
  const delayed = notes.find(row => row.value === 'delayed')!;
  const committed = notes.find(row => row.value === 'committed')!;
  // The later write is the later knowledge: a current read answers it, so its validity must not start before the row it
  // followed. With the bug it starts earlier, and the stale value stands as the newer of the two.
  expect(Date.parse(delayed.validFrom)).toBeGreaterThanOrEqual(Date.parse(committed.validFrom));
}, 30_000);

test('a validity the writer names explicitly is never moved by the slot\'s standing statement', async () => {
  const backdated = new Date(Date.now() - 60_000).toISOString();
  const backdatedFact = async (tx: SqlExecutor) => {
    await publishGraphDrafts(tx, contract, { vertices: [{ ...draft('backdated'), validFrom: backdated }], removals: [] });
  };
  const rows = await interleaved(backdatedFact, facts('committed'));
  const note = (value: string) => rows.find(row => row.property === 'note' && row.value === value)!;
  expect(note('backdated').validFrom).toBe(backdated);
  expect(Date.parse(note('backdated').validFrom)).toBeLessThan(Date.parse(note('committed').validFrom));
}, 30_000);
