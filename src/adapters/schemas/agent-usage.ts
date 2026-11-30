/** Store-owner preparation of agent usage tables. */
import type { DatabaseOwner } from '../database-owner.js';
import { withSpan } from '../../obs/trace.js';
import { createSchemaOnce } from '../schema-stamp.js';

/** The tables' names, in code point order, as the schema's stamp holds them. */
const TABLES = ['agent_usage'] as const;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS agent_usage (
    run_id text NOT NULL CHECK (run_id <> ''),
    unit text NOT NULL CHECK (unit <> ''),
    plugin text NOT NULL CHECK (plugin <> ''),
    plugin_version text NOT NULL CHECK (plugin_version <> ''),
    kind text NOT NULL CHECK (kind <> ''),
    field text NOT NULL DEFAULT '',
    model text,
    input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
    output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
    cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
    cache_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
    total_tokens bigint NOT NULL CHECK (total_tokens >= 0),
    cost_amount numeric(20, 6),
    cost_currency text,
    turns integer NOT NULL CHECK (turns >= 0),
    reported boolean NOT NULL,
    stopped text CHECK (stopped IS NULL OR stopped IN ('tokens', 'cost')),
    stopped_scope text CHECK (stopped_scope IS NULL OR stopped_scope IN ('plugin', 'run')),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((cost_amount IS NULL) = (cost_currency IS NULL)),
    CHECK (cost_currency IS NULL OR cost_currency <> '')
  )`,
  // One row per run, unit, kind, field and model: a model the agent reported no name for is one model, not every null
  // different from every other (`NULLS NOT DISTINCT`).
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_usage_identity ON agent_usage (run_id, unit, kind, field, model) NULLS NOT DISTINCT`,
  // The kind's page reads the runs of one kind, newest first.
  `CREATE INDEX IF NOT EXISTS agent_usage_kind ON agent_usage (kind, updated_at)`,
  // A store written before the owner's accounting decision of 2026-11-15 has the row without the cache counts: the two
  // columns are added in place, so the store's own spend stays and the next write states them.
  `ALTER TABLE agent_usage ADD COLUMN IF NOT EXISTS cache_write_tokens bigint NOT NULL DEFAULT 0`,
  `ALTER TABLE agent_usage ADD COLUMN IF NOT EXISTS cache_read_tokens bigint NOT NULL DEFAULT 0`,
  // A row written before the bound's scope was kept says which bound ended it and not whose declaration it was: the
  // column is added in place, and the row answers null until a later write states the scope (madarch-stm0.15).
  `ALTER TABLE agent_usage ADD COLUMN IF NOT EXISTS stopped_scope text`,
  `DO $scope$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_usage_stopped_scope') THEN
       ALTER TABLE agent_usage ADD CONSTRAINT agent_usage_stopped_scope CHECK (stopped_scope IS NULL OR stopped_scope IN ('plugin', 'run'));
     END IF;
   END $scope$`,
];

/** Makes this module's table in a store that has none; a second call runs no DDL (`schema-stamp.ts`). */
async function prepare(owner: DatabaseOwner): Promise<void> {
  await createSchemaOnce(owner, {
    name: 'agent-usage',
    tables: TABLES,
    parts: SCHEMA,
    create: async (transaction) => {
      for (const statement of SCHEMA) await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
        const statementSql = statement;
        span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
        const answer = await transaction.query(statementSql);
        span.setAttribute('db.rows', answer.rows.length);
        return answer;
      });
    },
  });
}

export const agentUsageSchema = { name: 'agent-usage', prepare };
