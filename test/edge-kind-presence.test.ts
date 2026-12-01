import { expect, test } from 'bun:test';
import { edgeKindPresentSql } from '../src/graph/system-contract.js';
import { createTestDatabaseOwner } from './test-database.js';

test('edge kind presence uses a bounded index probe on skewed data', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  try {
    await expect(owner.transaction('write', async tx => {
      // Discard these synthetic edges before deferred graph constraints are checked.
      await tx.query(`INSERT INTO node(entity_id,uid,identity_scope) SELECT id,gen_random_uuid(),gen_random_uuid() FROM entity WHERE name='system.assertion'`);
      await tx.query(`INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator)
        SELECT gen_random_uuid(), (SELECT id FROM entity WHERE name='system.assertion-source'),
          (SELECT min(id) FROM node), (SELECT min(id) FROM node), n::text
        FROM generate_series(1, 20000) n`);
      await tx.query('ANALYZE edge');
      for (const [kind, expected] of [['system.dispute-anchor', false], ['system.assertion-source', true], ['not-a-kind', false], ["missing'kind", false]] as const) {
        const sql = `SELECT ${edgeKindPresentSql(kind)} AS present`;
        expect((await tx.query<{ present: boolean }>(sql)).rows[0]!.present).toBe(expected);
        const plan = await tx.query<{ 'QUERY PLAN': { Plan: { 'Shared Hit Blocks': number; 'Shared Read Blocks': number } }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
        const root = plan.rows[0]!['QUERY PLAN'][0]!.Plan;
        const text = JSON.stringify(root);
        expect(text).toContain('edge_once');
        expect(root['Shared Hit Blocks'] + root['Shared Read Blocks']).toBeLessThan(50);
      }
      throw new Error('discard fixture');
    })).rejects.toThrow('discard fixture');
  } finally { await owner.close(); }
}, 60_000);
