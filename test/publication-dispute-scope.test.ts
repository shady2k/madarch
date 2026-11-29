/**
 * A read of a few subjects, and the catalogue publication's own reconciliation, load the disputes of those subjects
 * and never the store's whole dispute history (madarch-47vw.8: startup publication of a filled store reached gigabytes
 * of resident memory and minutes of work on a store whose disputes were mostly elsewhere).
 */
import { test, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publicationCounts } from './publication-counts.js';
import { contract, contest, retain, resolveSlot, subjectIdOf } from './publication-dispute-fixture.js';

const ELSEWHERE = 24;
const elsewhere = Array.from({ length: ELSEWHERE }, (_, index) => ({ name: `elsewhere-${String(index)}`, amount: index }));

/**
 * The rows the anchor lookup itself reads: every statement's table reads are captured for one call, so the one that walks
 * the store's anchors is held to the tables it walks — the anchor edges and the assertions they name — rather than to the
 * whole read's cost (madarch-47vw.8).
 */
const WALKED_TABLES = ['edge', 'assertion', 'assertion_vertex_subject', 'assertion_edge_subject'] as const;
async function anchorTupleReads(owner: DatabaseOwner, work: (measured: DatabaseOwner) => Promise<unknown>): Promise<Record<string, number>> {
  const plans = join(tmpdir(), `alx2117-plans-${randomUUID()}.jsonl`);
  process.env['ALX132_PLANS'] = plans;
  try {
    await publicationCounts(owner, work);
    const captured = readFileSync(plans, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { sql: string; tables: Record<string, number> });
    const anchor = captured.filter(entry => entry.sql.includes("'system.dispute-anchor'"));
    expect(anchor).toHaveLength(1);
    return Object.fromEntries(WALKED_TABLES.map(table => [table, anchor[0]!.tables[table] ?? 0]));
  } finally { delete process.env['ALX132_PLANS']; }
}

test('a record read of one subject loads that subject\'s disputes and no other subject\'s', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await contest(owner, [{ name: 'target', amount: 0 }]);
    const target = await subjectIdOf(owner, 'target');
    const read = async () => await publicationCounts(owner, async measured => await measured.transaction('snapshot', async tx => {
      const [record] = await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
      // The contested slot answers with the source's own stream; its dispute is the only one the read may load.
      expect(record).toBeDefined();
    }));
    const anchorReads = async () => await anchorTupleReads(owner, async measured => await measured.transaction('snapshot', async tx => {
      // Index paths only: the tuple count is the lookup's own work, not whichever scan the planner picked that day.
      await tx.query("SELECT set_config('enable_seqscan','off',true)");
      await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
    }));
    const alone = await read();
    await contest(owner, elsewhere);
    const crowded = await read();
    expect(crowded.statements).toBe(alone.statements);
    expect(crowded.rows).toBe(alone.rows);
    expect(crowded.maxRows).toBe(alone.maxRows);
    // The anchor lookup starts at the subject's own attachments: the disputes elsewhere are rows it never visits, so it
    // reads fewer of them than the store has anchors, where a walk of the anchor history would read every one.
    const walked = await anchorReads();
    expect(Math.max(walked['edge'] ?? 0, walked['assertion'] ?? 0, walked['assertion_vertex_subject'] ?? 0)).toBeLessThan(ELSEWHERE);
  } finally { await owner.close(); }
}, 30_000);

test('a scoped read keeps the winning assertion of a resolved subject, however many disputes stand elsewhere', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await contest(owner, [{ name: 'target', amount: 0 }]);
    const target = await subjectIdOf(owner, 'target');
    const digest = await retain(owner, 'Retained bytes');
    await resolveSlot(owner, 'target', 1, digest);
    const read = async () => await publicationCounts(owner, async measured => await measured.transaction('snapshot', async tx => {
      const [record] = await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
      // The resolved slot answers with the decision's chosen value, not with whichever stream stood first.
      expect(record?.values['amount']).toBe(1);
      return record?.values['amount'];
    }));
    const anchorReads = async () => await anchorTupleReads(owner, async measured => await measured.transaction('snapshot', async tx => {
      // Index paths only: the tuple count is the lookup's own work, not whichever scan the planner picked that day.
      await tx.query("SELECT set_config('enable_seqscan','off',true)");
      await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
    }));
    const alone = await read();
    await contest(owner, elsewhere);
    const crowded = await read();
    expect(crowded.result).toBe(1);
    expect(crowded.statements).toBe(alone.statements);
    expect(crowded.rows).toBe(alone.rows);
    expect(crowded.maxRows).toBe(alone.maxRows);
    const walked = await anchorReads();
    expect(Math.max(walked['edge'] ?? 0, walked['assertion'] ?? 0, walked['assertion_vertex_subject'] ?? 0)).toBeLessThan(ELSEWHERE);
  } finally { await owner.close(); }
}, 30_000);
