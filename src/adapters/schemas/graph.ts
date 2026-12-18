/** Installs the final assertion graph. Existing products refill (0039 item 25). */
import type { DatabaseOwner } from '../database-owner.js';
import { withSpan } from '../../obs/trace.js';
import { storeSchemaLockKey } from '../schema-lock.js';
import { EMPTY_CONTRACT, type GraphContract } from '../../graph/contract.js';
import { withAssertionContract } from '../../graph/system-contract.js';
import { createContractTablesIn } from './graph-contract.js';
import { acquireGraphWriteLock } from '../../graph/write.js';
import { migrateAgentUsage } from './graph-agent-usage-migration.js';
import { validateValueContracts } from '../../graph/value-validation.js';
import { METADATA_SCHEMA, SCHEMA, SCHEMA_REVISION, graphSchemaStamp } from './graph-definition.js';

export const RETIRED_GRAPH_DROP_SQL: readonly string[] = [
  'DROP TABLE IF EXISTS assertion_vertex_subject CASCADE',
  'DROP TABLE IF EXISTS assertion_edge_subject CASCADE',
  'DROP TABLE IF EXISTS assertion CASCADE',
  'DROP TABLE IF EXISTS edge CASCADE',
  'DROP TABLE IF EXISTS node CASCADE',
  'DROP TABLE IF EXISTS entity CASCADE',
  'DROP TABLE IF EXISTS context CASCADE',
  'DROP TABLE IF EXISTS operation CASCADE',
  'DROP TABLE IF EXISTS unresolved_reference CASCADE',
  'DROP TABLE IF EXISTS claim CASCADE',
  'DROP TABLE IF EXISTS evidence CASCADE',
  'DROP TABLE IF EXISTS kind CASCADE',
];

export async function prepareGraphSchema(owner: DatabaseOwner, declared: GraphContract = EMPTY_CONTRACT, options?: { readonly preserveExisting: true }): Promise<{reset:boolean}> {
  return await withSpan('graph.schema.prepare',{},async () => await owner.transaction('write',async tx => {
    const contract=withAssertionContract(declared);
    validateValueContracts(contract);
    const metadata = await tx.query<{ standing: string | null; legacy_usage: boolean }>(`
      SELECT CASE WHEN to_regclass('public.agent_usage') IS NULL THEN pg_advisory_xact_lock($1::bigint) END,
        to_regclass('madarch_meta.schema_stamp')::text AS standing,
        to_regclass('public.agent_usage') IS NOT NULL AS legacy_usage`, [storeSchemaLockKey()]);
    let legacyUsage = metadata.rows[0]!.legacy_usage;
    if (legacyUsage) {
      // Migration publishes graph facts. Take the graph lock before the schema lock, as a store reset does.
      await acquireGraphWriteLock(tx);
      await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [storeSchemaLockKey()]);
      legacyUsage = (await tx.query<{ standing: boolean }>("SELECT to_regclass('public.agent_usage') IS NOT NULL AS standing")).rows[0]!.standing;
    }
    const held = metadata.rows[0]?.standing == null ? { rows: [] } : await tx.query<{ name: string; stamp: string }>(
      "SELECT name, stamp FROM madarch_meta.schema_stamp WHERE name IN ('one-graph','one-graph-revision','agent-usage')");
    const stamp = graphSchemaStamp(declared);
    const retiredStamp = held.rows.some(row => row.name === 'agent-usage');
    const current = held.rows.some(row => row.name === 'one-graph' && row.stamp === stamp)
      && held.rows.some(row => row.name === 'one-graph-revision' && row.stamp === String(SCHEMA_REVISION));
    if (current) {
      if (legacyUsage) await migrateAgentUsage(tx, contract);
      if (retiredStamp) await tx.query("DELETE FROM madarch_meta.schema_stamp WHERE name='agent-usage'");
      return { reset: false };
    }
    const reset=!held.rows.some(row=>row.name==='one-graph-revision'&&(row.stamp===String(SCHEMA_REVISION)||row.stamp==='10'));
    if (reset && options?.preserveExisting === true) {
      throw new Error(`${import.meta.path}:1: the stored graph needs a schema upgrade that would discard existing vertices`);
    }
    const statements:string[]=[...METADATA_SCHEMA];
    if(reset) {
      const tables=await tx.query<{name:string}>(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relkind='r'`);
      for(const row of tables.rows) if(['k_','e_','a_','d_'].some(prefix=>row.name.startsWith(prefix))) {
        statements.push(`DROP TABLE "${row.name.split('"').join('""')}" CASCADE`);
      }
      statements.push(...RETIRED_GRAPH_DROP_SQL,'DROP SEQUENCE IF EXISTS opinion_id','DROP SEQUENCE IF EXISTS graph_recorded_seq');
    }
    statements.push(...SCHEMA);
    statements.push(`INSERT INTO context(parent,ref,parent_recorded_seq) SELECT NULL,'',NULL WHERE NOT EXISTS(SELECT 1 FROM context WHERE parent IS NULL)`);
    await createContractTablesIn(tx,contract,statements,reset);
    if (legacyUsage) await migrateAgentUsage(tx, contract);
    if (retiredStamp) await tx.query("DELETE FROM madarch_meta.schema_stamp WHERE name='agent-usage'");
    await tx.query(`INSERT INTO madarch_meta.schema_stamp(name,stamp)
      VALUES('one-graph',$1),('one-graph-revision',$2)
      ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,created_at=now()`,[stamp,String(SCHEMA_REVISION)]);
    if(reset) await tx.query(`INSERT INTO madarch_meta.schema_stamp(name,stamp) VALUES('graph-reset',now()::text) ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,created_at=now()`);
    return {reset};
  }));
}
