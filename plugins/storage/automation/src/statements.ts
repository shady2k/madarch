export type AutomationSqlParameter = string | null;

export const migration = [
  `CREATE TABLE automation_rules (
    workspace_id TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    record JSONB NOT NULL,
    PRIMARY KEY (workspace_id, rule_id)
  )`,
  `CREATE TABLE automation_runs (
    workspace_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ,
    record JSONB NOT NULL,
    PRIMARY KEY (workspace_id, run_id)
  )`,
  `CREATE INDEX automation_runs_history ON automation_runs (workspace_id, started_at DESC, run_id DESC)`,
  `CREATE TABLE automation_progress (
    workspace_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    sequence BIGINT NOT NULL CHECK (sequence >= 0),
    record JSONB NOT NULL,
    PRIMARY KEY (workspace_id, run_id, sequence),
    FOREIGN KEY (workspace_id, run_id) REFERENCES automation_runs (workspace_id, run_id)
  )`,
];

export const triggerMigration = `ALTER TABLE automation_rules ADD COLUMN saved_at timestamptz NOT NULL DEFAULT clock_timestamp()`;
export const schedules = `SELECT record || jsonb_build_object('savedAt', saved_at) AS record FROM automation_rules
  WHERE ($1 = '' OR workspace_id = $1) AND record->>'enabled' = 'true'`;
export const cancelRunning = `UPDATE automation_runs SET record = record || '{"cancelRequested":true}'::jsonb
  WHERE workspace_id = $1 AND run_id = $2 AND record->>'status' = 'running' AND NOT record ? 'cancelRequested' RETURNING run_id`;
export const listRules = `SELECT record FROM automation_rules WHERE workspace_id = $1 ORDER BY rule_id`;
export const getRule = `SELECT record FROM automation_rules WHERE workspace_id = $1 AND rule_id = $2`;
export const insertRule = `INSERT INTO automation_rules (workspace_id, rule_id, revision, record)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING rule_id`;
export const updateRule = `UPDATE automation_rules SET revision = $3, record = $4, saved_at = clock_timestamp()
  WHERE workspace_id = $1 AND rule_id = $2 AND revision = $5 AND revision <> $3 RETURNING rule_id`;
export const deleteRule = `DELETE FROM automation_rules
  WHERE workspace_id = $1 AND rule_id = $2 AND revision = $3 RETURNING rule_id`;
export const listRuns = `SELECT record FROM automation_runs WHERE workspace_id = $1
  ORDER BY started_at DESC, run_id DESC LIMIT 1000`;
export const getRun = `SELECT record FROM automation_runs WHERE workspace_id = $1 AND run_id = $2`;
export const createRun = `INSERT INTO automation_runs (workspace_id, run_id, started_at, record)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING record`;
export const lockRuleRevision = `SELECT rule_id FROM automation_rules
  WHERE workspace_id = $1 AND rule_id = $2 AND revision = $3 AND record->>'enabled' = 'true' AND ($4::timestamptz IS NULL OR saved_at <= $4) FOR SHARE`;
export const claimRun = `UPDATE automation_runs SET record = record || jsonb_build_object('status', 'running', 'startedAt', clock_timestamp())
  WHERE workspace_id = $1 AND run_id = $2 AND record->>'status' = 'queued' RETURNING record`;
export const cancelQueuedRun = `UPDATE automation_runs SET finished_at = $3::text::timestamptz,
  record = record || jsonb_build_object('finishedAt', $3::text, 'status', 'cancelled')
  WHERE workspace_id = $1 AND run_id = $2 AND record->>'status' = 'queued' RETURNING record`;
export const finishRun = `UPDATE automation_runs SET finished_at = $3::text::timestamptz,
  record = record || jsonb_build_object('finishedAt', $3::text, 'status', CASE WHEN record ? 'cancelRequested' AND $4::text <> 'revoked' AND $4::text <> 'unknown' THEN 'cancelled' ELSE $4::text END)
    || jsonb_strip_nulls(jsonb_build_object('error', CASE WHEN NOT record ? 'cancelRequested' AND $4::text = 'failed' THEN $5::text END, 'summary', $6::jsonb))
  WHERE workspace_id = $1 AND run_id = $2 AND finished_at IS NULL RETURNING record`;
export const appendProgress = `INSERT INTO automation_progress (workspace_id, run_id, sequence, record)
  SELECT workspace_id, run_id, $3, $4 FROM automation_runs
  WHERE workspace_id = $1 AND run_id = $2 AND finished_at IS NULL
  FOR UPDATE
  ON CONFLICT DO NOTHING RETURNING sequence`;
export const listProgress = `SELECT record FROM automation_progress
  WHERE workspace_id = $1 AND run_id = $2 ORDER BY sequence`;

// Rule edits update this partial index in the same transaction as the rule revision.
export const activeTopicIndex = `CREATE INDEX automation_rules_active_topic
  ON automation_rules (workspace_id, (record #>> '{trigger,topic}'), revision)
  WHERE record->>'enabled' = 'true' AND record #>> '{trigger,topic}' IS NOT NULL`;

export const activeTopicInterest = `SELECT revision FROM automation_rules
  WHERE workspace_id = $1 AND record->>'enabled' = 'true' AND record #>> '{trigger,topic}' = $2 LIMIT 1`;
