/** Moves the predecessor usage table into the graph within schema preparation. */
import { withSpan } from '../../obs/trace.js';
import { agentUsageUid, agentUsageValues, publishAgentUsage, type AgentUsageDraft } from '../../graph/agent-usage.js';
import type { GraphContract } from '../../graph/contract.js';
import { readRunPlansIn } from '../../graph/fill-orchestration.js';
import { readRunGraphUidIn, readUnitGraphUidIn } from '../../graph/fill-state.js';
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
}

export async function migrateAgentUsage(tx: OuterTransaction, declared: GraphContract): Promise<void> {
  await withSpan('db.graph.migrateAgentUsage', { 'db.system': 'postgres' }, async () => {
    // Exclude writers of the retired table until the transaction has verified and dropped it.
    await tx.query('LOCK TABLE public.agent_usage IN ACCESS EXCLUSIVE MODE');
    const { contract, binding } = await startupBinding(tx, declared, 'agent-usage-migration');
    let run: string | undefined;
    let runUid: string | undefined;
    let unitUids = new Map<string, string | undefined>();
    const properties = AGENT_USAGE_FIELDS.filter(field => field.name !== 'label').map(field => field.name);
    const pageSize = 100;
    let offset = 0;
    for (;;) {
      const page = await tx.query<LegacyUsage>(`
        SELECT run_id, unit, plugin, plugin_version, kind, field, model,
          input_tokens::text, output_tokens::text, total_tokens::text,
          coalesce(to_jsonb(old)->>'cache_write_tokens','0') AS cache_write_tokens,
          coalesce(to_jsonb(old)->>'cache_read_tokens','0') AS cache_read_tokens,
          cost_amount::text, cost_currency, turns, reported, stopped, to_jsonb(old)->>'stopped_scope' AS stopped_scope,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
        FROM public.agent_usage old
        ORDER BY run_id COLLATE "C", unit COLLATE "C", kind COLLATE "C", field COLLATE "C", model COLLATE "C" NULLS FIRST
        LIMIT $1 OFFSET $2`, [pageSize, offset]);
      if (page.rows.length === 0) break;
      const drafts: AgentUsageDraft[] = [];
      for (const row of page.rows) {
        if (run !== row.run_id) {
          run = row.run_id;
          runUid = await readRunGraphUidIn(tx, run);
          unitUids = new Map();
          if (runUid !== undefined) {
            for (const plan of await readRunPlansIn(tx, run, { history: true })) {
              const name = plan.stageUnitId;
              // Legacy usage is an aggregate across attempts. Only a unique generation can be attributed to it.
              unitUids.set(name, unitUids.has(name) ? undefined : await readUnitGraphUidIn(tx, plan.unitId, plan.generation));
            }
          }
        }
        const unitUid = unitUids.get(row.unit);
        drafts.push({
          record: {
            run: row.run_id, unit: row.unit, plugin: row.plugin, pluginVersion: row.plugin_version,
            kind: row.kind, field: row.field, model: row.model, inputTokens: row.input_tokens, outputTokens: row.output_tokens,
            cachedWriteTokens: row.cache_write_tokens, cachedReadTokens: row.cache_read_tokens, totalTokens: row.total_tokens,
            cost: null, costs: row.cost_amount === null ? [] : [{ amount: row.cost_amount, currency: row.cost_currency! }],
            turns: row.turns, reported: row.reported, stopped: row.stopped, stoppedScope: row.stopped_scope,
            updatedAt: row.updated_at,
          },
          ...(runUid === undefined ? {} : { runUid }), ...(unitUid === undefined ? {} : { unitUid }),
        });
      }
      await publishAgentUsage(tx, contract, binding, drafts);
      const expected = new Map(drafts.map(({ record }) => [agentUsageUid(record), agentUsageValues(record)]));
      const records = await readKindAssertions(tx, 'vertex', AGENT_USAGE, properties,
        { currentStatement: true, currentValues: true, subjectUids: [...expected.keys()] });
      if (records.length !== page.rows.length) throw new Error(`${import.meta.path}:74: migrated ${records.length} of ${page.rows.length} agent_usage rows at offset ${offset}`);
      for (const { uid, values: { $exists: _, ...values } } of records) {
        const before = expected.get(uid)!;
        for (const property of ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens', 'total_tokens']) values[property] = String(values[property]);
        before.updated_at = new Date(String(before.updated_at)).toISOString();
        if (canonicalJson(before) !== canonicalJson(values)) {
          throw new Error(`${import.meta.path}:80: migrated agent_usage differs from its source for ${before.run_name}/${before.unit_name}/${before.kind}/${before.field} (${uid})`);
        }
      }
      offset += page.rows.length;
    }
    await tx.query('DROP TABLE public.agent_usage');
  });
}
