/** Moves the predecessor usage table into the graph within schema preparation. */
import { withSpan } from '../../obs/trace.js';
import { agentUsageUid, agentUsageValues, publishAgentUsage, type AgentUsageDraft } from '../../graph/agent-usage.js';
import { selectedVertexValuesSql } from '../../graph/assertion-read.js';
import { assertionValueTableName, type GraphContract } from '../../graph/contract.js';
import { startupBinding } from '../../graph/manifest-publication.js';
import { readKindAssertions } from '../../graph/records.js';
import { AGENT_USAGE, AGENT_USAGE_FIELDS } from '../../graph/system-contract.js';
import { canonicalJson } from '../../graph/write.js';
import type { OuterTransaction } from '../database-owner.js';

interface LegacyUsage {
  readonly run_id: string; readonly unit: string; readonly plugin: string; readonly plugin_version: string;
  readonly kind: string; readonly field: string; readonly model: string | null;
  readonly input_tokens: string; readonly output_tokens: string; readonly cache_write_tokens: string;
  readonly cache_read_tokens: string; readonly total_tokens: string; readonly cost_amount: string | null;
  readonly cost_currency: string | null; readonly turns: number; readonly reported: boolean;
  readonly stopped: 'tokens' | 'cost' | null; readonly stopped_scope: 'plugin' | 'run' | null;
  readonly updated_at: string;
  readonly run_uid: string | null;
  readonly unit_uid: string | null;
}

/** Resolve legacy names in one pass over the run and unit pairs mentioned in the table. */
function legacyUsageQuery() {
  const parameters: unknown[] = [];
  const parameter = (value: unknown): string => `$${parameters.push(value)}`;
  const runs = selectedVertexValuesSql('system.run', ['$exists', 'run_name'], `
    SELECT DISTINCT link.to_node AS id
    FROM "${assertionValueTableName('system.run', 'vertex', 'run_name')}" v
    JOIN assertion_vertex_subject subject USING (assertion_id)
    JOIN edge link ON link.id=subject.subject_edge_id
    WHERE v.value IN (SELECT run FROM requested)`, parameter, true);
  const units = selectedVertexValuesSql('system.unit', ['$exists', 'plan_stage_unit_name', 'planned_at'], `
    SELECT DISTINCT unit_id AS id FROM run_units`, parameter, true);
  const sql = `
    WITH requested AS MATERIALIZED (
      SELECT DISTINCT run_id AS run, unit FROM public.agent_usage
    ), runs AS MATERIALIZED (
      SELECT id, properties->>'run_name' AS run FROM (${runs}) r WHERE properties->>'$exists'='true'
    ), run_units AS MATERIALIZED (
      SELECT runs.run, link.from_node AS unit_id FROM runs
      JOIN edge link ON link.to_node=runs.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.unit-run')
    ), units AS (
      SELECT id, properties->>'plan_stage_unit_name' AS unit
      FROM (${units}) u WHERE properties->>'$exists'='true' AND properties ? 'planned_at'
    ), targets AS (
      SELECT requested.run, requested.unit,
        CASE WHEN count(DISTINCT units.id)=1 THEN min(unit_node.uid::text) END AS unit_uid
      FROM run_units
      JOIN units ON units.id=run_units.unit_id
      JOIN requested ON requested.run=run_units.run AND requested.unit=units.unit
      JOIN node unit_node ON unit_node.id=units.id
      GROUP BY requested.run, requested.unit
    )
    SELECT run_id, old.unit, plugin, plugin_version, kind, field, model,
      input_tokens::text, output_tokens::text, total_tokens::text,
      coalesce(to_jsonb(old)->>'cache_write_tokens','0') AS cache_write_tokens,
      coalesce(to_jsonb(old)->>'cache_read_tokens','0') AS cache_read_tokens,
      cost_amount::text, cost_currency, turns, reported, stopped, to_jsonb(old)->>'stopped_scope' AS stopped_scope,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      run_node.uid::text AS run_uid, targets.unit_uid
    FROM public.agent_usage old
    LEFT JOIN runs ON runs.run=old.run_id
    LEFT JOIN node run_node ON run_node.id=runs.id
    LEFT JOIN targets ON targets.run=old.run_id AND targets.unit=old.unit
    ORDER BY old.run_id COLLATE "C", old.unit COLLATE "C", old.kind COLLATE "C", old.field COLLATE "C", old.model COLLATE "C" NULLS FIRST`;
  return { sql, parameters };
}

export async function migrateAgentUsage(tx: OuterTransaction, declared: GraphContract): Promise<void> {
  await withSpan('db.graph.migrateAgentUsage', { 'db.system': 'postgres' }, async () => {
    // Exclude writers of the retired table until the transaction has verified and dropped it.
    await tx.query('LOCK TABLE public.agent_usage IN ACCESS EXCLUSIVE MODE');
    const { contract, binding } = await startupBinding(tx, declared, 'agent-usage-migration');
    const properties = AGENT_USAGE_FIELDS.filter(field => field.name !== 'label').map(field => field.name);
    // PostgreSQL keeps its place in the ordered legacy identity, including rows with a null model.
    const { sql, parameters } = legacyUsageQuery();
    await tx.query(`DECLARE agent_usage_migration NO SCROLL CURSOR FOR ${sql}`, parameters);
    for (;;) {
      const page = await tx.query<LegacyUsage>('FETCH FORWARD 100 FROM agent_usage_migration');
      if (page.rows.length === 0) break;
      const drafts: AgentUsageDraft[] = [];
      for (const row of page.rows) {
        drafts.push({
          record: {
            run: row.run_id, unit: row.unit, plugin: row.plugin, pluginVersion: row.plugin_version,
            kind: row.kind, field: row.field, model: row.model, inputTokens: row.input_tokens, outputTokens: row.output_tokens,
            cachedWriteTokens: row.cache_write_tokens, cachedReadTokens: row.cache_read_tokens, totalTokens: row.total_tokens,
            cost: null, costs: row.cost_amount === null ? [] : [{ amount: row.cost_amount, currency: row.cost_currency! }],
            turns: row.turns, reported: row.reported, stopped: row.stopped, stoppedScope: row.stopped_scope,
            updatedAt: row.updated_at,
          },
          ...(row.run_uid === null ? {} : { runUid: row.run_uid }),
          ...(row.unit_uid === null ? {} : { unitUid: row.unit_uid }),
        });
      }
      await publishAgentUsage(tx, contract, binding, drafts);
      const expected = new Map(drafts.map(({ record }) => [agentUsageUid(record), agentUsageValues(record)]));
      const records = await readKindAssertions(tx, 'vertex', AGENT_USAGE, properties,
        { currentStatement: true, currentValues: true, subjectUids: [...expected.keys()] });
      const first = page.rows[0]!;
      if (records.length !== page.rows.length) throw new Error(`${import.meta.path}:106: migrated ${records.length} of ${page.rows.length} agent_usage rows from ${first.run_id}/${first.unit}/${first.kind}/${first.field}`);
      for (const { uid, values: { $exists: _, ...values } } of records) {
        const before = expected.get(uid)!;
        for (const property of ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens', 'total_tokens']) values[property] = String(values[property]);
        before.updated_at = new Date(String(before.updated_at)).toISOString();
        if (canonicalJson(before) !== canonicalJson(values)) {
          throw new Error(`${import.meta.path}:80: migrated agent_usage differs from its source for ${before.run_name}/${before.unit_name}/${before.kind}/${before.field} (${uid})`);
        }
      }
    }
    await tx.query('CLOSE agent_usage_migration');
    await tx.query('DROP TABLE public.agent_usage');
  });
}
