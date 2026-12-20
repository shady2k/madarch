export const MIGRATION_ID = "graph.v1.schema.1";
export const MIGRATION_CHECKSUM = "sha256:graph-v1-justifications-receipts-1";

export const CREATE_JUSTIFICATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_justifications (graph_id TEXT NOT NULL, id TEXT NOT NULL, fact JSONB NOT NULL, valid_from TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY (graph_id, id))";

export const CREATE_RECEIPTS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_receipts (graph_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (graph_id, request_id))";

export const LOCK_GRAPH = "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))";

export const SELECT_BY_IDS =
  "SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications WHERE graph_id = $1 AND id = ANY($2::text[])";

export const UPSERT_BATCH =
  "INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at) SELECT $1, t.id, t.fact::jsonb, t.valid_from, t.revoked_at FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, fact, valid_from, revoked_at) ON CONFLICT (graph_id, id) DO UPDATE SET fact = EXCLUDED.fact, valid_from = EXCLUDED.valid_from, revoked_at = EXCLUDED.revoked_at";

export const SELECT_RECEIPT = "SELECT payload FROM madarch_graph_receipts WHERE graph_id = $1 AND request_id = $2";

export const INSERT_RECEIPT = "INSERT INTO madarch_graph_receipts (graph_id, request_id, payload) VALUES ($1, $2, $3)";

export const REVISION_MIGRATION_ID = "graph.v1.schema.2";
export const REVISION_MIGRATION_CHECKSUM = "sha256:graph-v1-snapshot-revisions-2";

export const CREATE_REVISIONS_DDL =
  "CREATE TABLE madarch_graph_revisions (graph_id TEXT PRIMARY KEY, revision TEXT NOT NULL)";

export const CREATE_REVISION_FUNCTION_DDL = `
CREATE FUNCTION madarch_bump_graph_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO madarch_graph_revisions (graph_id, revision)
  SELECT DISTINCT graph_id, pg_current_xact_id()::text FROM changed_rows ORDER BY graph_id
  ON CONFLICT (graph_id) DO UPDATE SET revision = EXCLUDED.revision
  WHERE madarch_graph_revisions.revision <> EXCLUDED.revision;
  RETURN NULL;
END;
$$`;

export const TRACK_INSERT_DDL =
  "CREATE TRIGGER madarch_graph_insert AFTER INSERT ON madarch_graph_justifications REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()";
export const TRACK_UPDATE_DDL =
  "CREATE TRIGGER madarch_graph_update AFTER UPDATE ON madarch_graph_justifications REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()";
export const TRACK_DELETE_DDL =
  "CREATE TRIGGER madarch_graph_delete AFTER DELETE ON madarch_graph_justifications REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()";

export const READ_SNAPSHOT = `
WITH current_revision AS (
  SELECT COALESCE((SELECT revision FROM madarch_graph_revisions WHERE graph_id = $1), '0') AS revision
)
SELECT current_revision.revision, graph.id, graph.fact, graph.valid_from, graph.revoked_at
FROM current_revision
LEFT JOIN LATERAL (
  SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
  WHERE graph_id = $1 AND current_revision.revision IS DISTINCT FROM $2
  OFFSET 0
) AS graph ON true
ORDER BY graph.id`;

export const INDEX_NODE_TYPE_DDL = `
CREATE INDEX madarch_graph_node_type ON madarch_graph_justifications (graph_id, (fact #>> '{value,entityType}'), id)
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'`;

export const SELECT_NODES = `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'
  AND fact #>> '{value,entityType}' = $2
ORDER BY id`;
