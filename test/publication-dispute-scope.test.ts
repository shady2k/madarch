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

/** Measure both the existence probe and the scoped anchor lookup against their own tuple budgets (madarch-47vw.8). */
const WALKED_TABLES = ['edge', 'assertion', 'assertion_vertex_subject', 'assertion_edge_subject'] as const;
async function expectScopedAnchorReads(owner: DatabaseOwner, work: (measured: DatabaseOwner) => Promise<unknown>): Promise<void> {
  const plans = join(tmpdir(), `alx2117-plans-${randomUUID()}.jsonl`);
  process.env['ALX132_PLANS'] = plans;
  try {
    const { answers } = await publicationCounts(owner, work);
    const captured = readFileSync(plans, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { sql: string; tables: Record<string, number> });
    const anchorReads = captured.filter(entry => entry.sql.includes("'system.dispute-anchor'"));
    const lookups = anchorReads.filter(entry => entry.sql.startsWith('WITH anchors AS MATERIALIZED'));
    const probes = anchorReads.filter(entry => entry.sql.includes(' AS anchored'));
    expect(anchorReads).toHaveLength(2);
    expect(probes).toHaveLength(1);
    expect(lookups).toHaveLength(1);
    expect(answers.find(answer => answer.sql === lookups[0]!.sql)?.rows).toBe(1);
    for (const table of WALKED_TABLES) {
      expect(probes[0]!.tables[table] ?? 0).toBeLessThanOrEqual(table === 'edge' ? 1 : 0);
      expect(lookups[0]!.tables[table] ?? 0).toBeLessThan(ELSEWHERE);
    }
  } finally { delete process.env['ALX132_PLANS']; }
}

test('a record read of one subject loads that subject\'s disputes and no other subject\'s', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await contest(owner, [{ name: 'target', amount: 0 }]);
    const target = await subjectIdOf(owner, 'target');
    const read = async () => await publicationCounts(owner, async measured => await measured.transaction('snapshot', async tx => {
      const records = await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
      expect(records.map(record => record.id)).toEqual([target]);
    }));
    const checkAnchorReads = async () => await expectScopedAnchorReads(owner, async measured => await measured.transaction('snapshot', async tx => {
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
    await checkAnchorReads();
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
      const records = await readKindAssertions(tx, 'vertex', 'sample', ['amount'], { contract, subjectIds: [target],
        validAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
      expect(records.map(record => record.id)).toEqual([target]);
      // The resolved slot answers with the decision's chosen value, not with whichever stream stood first.
      expect(records[0]?.values['amount']).toBe(1);
      return records[0]?.values['amount'];
    }));
    const checkAnchorReads = async () => await expectScopedAnchorReads(owner, async measured => await measured.transaction('snapshot', async tx => {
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
    await checkAnchorReads();
  } finally { await owner.close(); }
}, 30_000);
