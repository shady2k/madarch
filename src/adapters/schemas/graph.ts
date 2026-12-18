/** Installs the final assertion graph. Existing products refill (0039 item 25). */
import type { DatabaseOwner, OuterTransaction } from '../database-owner.js';
import { withSpan } from '../../obs/trace.js';
import { storeSchemaLockKey } from '../schema-lock.js';
import { EMPTY_CONTRACT, assertionValueTableName, type GraphContract } from '../../graph/contract.js';
import {
  FILL_DEP_INDEX_LEGACY,
  FILL_DEP_INDEX_READY,
  FILL_DEP_INDEX_STAMP,
  withAssertionContract,
} from '../../graph/system-contract.js';
import { createContractTablesIn } from './graph-contract.js';
import { acquireGraphWriteLock } from '../../graph/write.js';
import { migrateAgentUsage } from './graph-agent-usage-migration.js';
import { validateValueContracts } from '../../graph/value-validation.js';
import { METADATA_SCHEMA, SCHEMA, SCHEMA_REVISION, graphSchemaStamp } from './graph-definition.js';

/**
 * One-time upgrade check: detects whether an existing store holds pre-index fill records
 * (tracked reads without `dependency_key` or unreplaced published units with zero tracked reads
 * and no `untracked_reads` marker) so delta-scoped consumer selection stays conservative even after
 * new indexed reads are written alongside them.
 */
async function hasUnindexedLegacyFillRecordsIn(tx: OuterTransaction): Promise<boolean> {
  return await withSpan('graph.schema.legacyDepIndexCheck', {}, async () => {
    const depKeyTable = assertionValueTableName('system.tracked-read', 'vertex', 'dependency_key');
    const stateTable = assertionValueTableName('system.unit', 'vertex', 'state');
    const untrackedTable = assertionValueTableName('system.unit', 'vertex', 'untracked_reads');
    const row = (await tx.query<{ legacy: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1
           FROM node n
           WHERE n.entity_id = (SELECT id FROM entity WHERE name = $1 AND sort = 'node')
             AND NOT EXISTS (
               SELECT 1
               FROM "${depKeyTable}" dv
               JOIN assertion_vertex_subject avs ON avs.assertion_id = dv.assertion_id
               JOIN edge se ON se.id = avs.subject_edge_id
               WHERE se.to_node = n.id
             )
         )
         OR EXISTS (
           SELECT 1
           FROM node n
           WHERE n.entity_id = (SELECT id FROM entity WHERE name = $2 AND sort = 'node')
             AND NOT EXISTS (
               SELECT 1
               FROM edge rep
               WHERE rep.from_node = n.id
                 AND rep.entity_id = (SELECT id FROM entity WHERE name = $3 AND sort = 'edge')
             )
             AND EXISTS (
               SELECT 1
               FROM "${stateTable}" stv
               JOIN assertion_vertex_subject sts ON sts.assertion_id = stv.assertion_id
               JOIN edge ste ON ste.id = sts.subject_edge_id
               WHERE ste.to_node = n.id AND stv.value = 'published'
             )
             AND NOT EXISTS (
               SELECT 1
               FROM edge tr
               WHERE tr.to_node = n.id
                 AND tr.entity_id = (SELECT id FROM entity WHERE name = $4 AND sort = 'edge')
             )
             AND NOT EXISTS (
               SELECT 1
               FROM "${untrackedTable}" uv
               JOIN assertion_vertex_subject uvs ON uvs.assertion_id = uv.assertion_id
               JOIN edge ue ON ue.id = uvs.subject_edge_id
               WHERE ue.to_node = n.id
             )
         )
       ) AS legacy`,
      ['system.tracked-read', 'system.unit', 'system.unit-replacement', 'system.tracked-read-unit'],
    )).rows[0];
    return row?.legacy === true;
  });
}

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
      `SELECT name, stamp FROM madarch_meta.schema_stamp WHERE name IN ('one-graph','one-graph-revision','agent-usage',$1)`,
      [FILL_DEP_INDEX_STAMP],
    );
    const stamp = graphSchemaStamp(declared);
    const retiredStamp = held.rows.some(row => row.name === 'agent-usage');
    const heldDepIndex = held.rows.find(row => row.name === FILL_DEP_INDEX_STAMP)?.stamp;
    const current = held.rows.some(row => row.name === 'one-graph' && row.stamp === stamp)
      && held.rows.some(row => row.name === 'one-graph-revision' && row.stamp === String(SCHEMA_REVISION));
    if (current) {
      if (legacyUsage) await migrateAgentUsage(tx, contract);
      if (retiredStamp) await tx.query("DELETE FROM madarch_meta.schema_stamp WHERE name='agent-usage'");
      if (heldDepIndex === undefined) {
        const depIndexState = (await hasUnindexedLegacyFillRecordsIn(tx)) ? FILL_DEP_INDEX_LEGACY : FILL_DEP_INDEX_READY;
        await tx.query(
          `INSERT INTO madarch_meta.schema_stamp(name,stamp) VALUES($1,$2)
           ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,created_at=now()`,
          [FILL_DEP_INDEX_STAMP, depIndexState],
        );
      }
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
    const depIndexState = reset
      ? FILL_DEP_INDEX_READY
      : (heldDepIndex ?? ((await hasUnindexedLegacyFillRecordsIn(tx)) ? FILL_DEP_INDEX_LEGACY : FILL_DEP_INDEX_READY));
    await tx.query(`INSERT INTO madarch_meta.schema_stamp(name,stamp)
      VALUES('one-graph',$1),('one-graph-revision',$2),($3,$4)
      ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,created_at=now()`,[stamp,String(SCHEMA_REVISION),FILL_DEP_INDEX_STAMP,depIndexState]);
    if(reset) await tx.query(`INSERT INTO madarch_meta.schema_stamp(name,stamp) VALUES('graph-reset',now()::text) ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,created_at=now()`);
    return {reset};
  }));
}
