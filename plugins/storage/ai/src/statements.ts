export const MIGRATION_ID = "ai_storage_v2";
export const MIGRATION_CHECKSUM = "ai-storage-v2-20261228";

export const CREATE_POLICIES_DDL = `
CREATE TABLE IF NOT EXISTS ai_workspace_policies ( workspace_id TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT FALSE, profile_id TEXT, driver_id TEXT, model TEXT, thought_level TEXT, max_turns INTEGER DEFAULT 100, max_tokens INTEGER, timeout_ms INTEGER DEFAULT 900000, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

export const ALTER_POLICIES_DDL = `
ALTER TABLE ai_workspace_policies
  ADD COLUMN IF NOT EXISTS model TEXT,
  ADD COLUMN IF NOT EXISTS thought_level TEXT,
  ALTER COLUMN max_turns SET DEFAULT 100,
  ALTER COLUMN timeout_ms SET DEFAULT 900000`;

export const CREATE_RESERVATIONS_DDL = `
CREATE TABLE IF NOT EXISTS ai_budget_reservations ( reservation_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, consumer_id TEXT NOT NULL, request_id TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, settled_tokens INTEGER, usage_kind TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
)`;

export const INDEX_RESERVATIONS_DDL = `
CREATE INDEX IF NOT EXISTS idx_ai_budget_ws_req
  ON ai_budget_reservations (workspace_id, request_id)`;

export const LOCK_WORKSPACE = `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`;

export const SELECT_POLICY = `
SELECT workspace_id, enabled, profile_id, driver_id, model, thought_level, max_turns, max_tokens, timeout_ms
FROM ai_workspace_policies
WHERE workspace_id = $1`;

const INSERT_POLICY = `
INSERT INTO ai_workspace_policies (workspace_id, enabled, profile_id, driver_id, model, thought_level, max_turns, max_tokens, timeout_ms, updated_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, 900000), NOW())`;

export const SEED_POLICY = `${INSERT_POLICY} ON CONFLICT (workspace_id) DO NOTHING`;

export const UPSERT_POLICY = `${INSERT_POLICY}
ON CONFLICT (workspace_id) DO UPDATE SET
  enabled = EXCLUDED.enabled,
  profile_id = EXCLUDED.profile_id,
  driver_id = EXCLUDED.driver_id,
  model = EXCLUDED.model,
  thought_level = EXCLUDED.thought_level,
  max_turns = EXCLUDED.max_turns,
  max_tokens = EXCLUDED.max_tokens,
  timeout_ms = EXCLUDED.timeout_ms,
  updated_at = NOW()`;

export const SELECT_RESERVATION = `
SELECT reserved_tokens
FROM ai_budget_reservations
WHERE workspace_id = $1 AND reservation_id = $2`;

export const SUM_REQUEST_USED = `
SELECT COALESCE(SUM(COALESCE(settled_tokens, reserved_tokens)), 0)::bigint AS used
FROM ai_budget_reservations
WHERE workspace_id = $1 AND request_id = $2`;

export const INSERT_RESERVATION = `
INSERT INTO ai_budget_reservations (reservation_id, workspace_id, consumer_id, request_id, reserved_tokens)
VALUES ($1, $2, $3, $4, $5)`;
export const SETTLE_REPORTED = `UPDATE ai_budget_reservations SET settled_tokens = $3, usage_kind = 'reported', settled_at = NOW() WHERE workspace_id = $1 AND reservation_id = $2`;
export const SETTLE_PARTIAL = `UPDATE ai_budget_reservations SET settled_tokens = GREATEST(reserved_tokens, $3), usage_kind = 'partial', settled_at = NOW() WHERE workspace_id = $1 AND reservation_id = $2`;
export const SETTLE_UNKNOWN = `UPDATE ai_budget_reservations SET settled_tokens = reserved_tokens, usage_kind = 'unknown', settled_at = NOW() WHERE workspace_id = $1 AND reservation_id = $2`;
