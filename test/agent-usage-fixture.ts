import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { publishAgentUsage, type AgentUsageRecord } from '../src/graph/agent-usage.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';

export async function writeUsageFixture(owner: DatabaseOwner, records: readonly AgentUsageRecord[]): Promise<void> {
  await owner.transaction('write', async tx => {
    const { contract, binding } = await startupBinding(tx, EMPTY_CONTRACT, 'usage-fixture');
    for (const record of records) await publishAgentUsage(tx, contract, binding, [{ record }]);
  });
}

/** Old writer's aggregates, including an older store without stopped_scope populated on every row. */
export async function createLegacyUsage(owner: DatabaseOwner): Promise<void> {
  await owner.transaction('write', async tx => {
    await tx.query(`CREATE TABLE public.agent_usage (
      run_id text, unit text, plugin text, plugin_version text, kind text, field text, model text,
      input_tokens bigint, output_tokens bigint, cache_write_tokens bigint, cache_read_tokens bigint,
      total_tokens bigint, cost_amount numeric(20,6), cost_currency text, turns integer, reported boolean,
      stopped text, stopped_scope text, updated_at timestamptz
    )`);
    await tx.query(`INSERT INTO public.agent_usage VALUES
      ('legacy-run', 'legacy-unit', 'legacy-plugin', '1.1', 'doc.term', 'definition', 'sonnet',
        800, 200, 50, 4000, 5050, 0.123456, 'EUR', 2, true, 'tokens', 'run', '2026-11-16T12:00:00Z'),
      ('legacy-run', 'legacy-unit', 'legacy-plugin', '1.1', 'doc.term', 'name', 'legacy-alt',
        1000, 300, 10, 700, 2010, 1.765432, 'USD', 3, true, null, null, '2026-11-16T12:00:01Z')`);
    await tx.query("INSERT INTO madarch_meta.schema_stamp(name,stamp) VALUES ('agent-usage','legacy') ON CONFLICT (name) DO NOTHING");
  });
}
