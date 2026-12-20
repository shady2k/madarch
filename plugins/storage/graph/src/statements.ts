export const MIGRATION_ID = "graph.v1.schema.1";
export const MIGRATION_CHECKSUM = "sha256:graph-v1-justifications-receipts-1";

export const CREATE_JUSTIFICATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_justifications (graph_id TEXT NOT NULL, id TEXT NOT NULL, fact JSONB NOT NULL, valid_from TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY (graph_id, id))";

export const CREATE_RECEIPTS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_receipts (graph_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (graph_id, request_id))";

export const LOCK_GRAPH = "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))";

export const SELECT_BY_IDS =
  "SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications WHERE graph_id = $1 AND id = ANY($2::text[])";

export const SELECT_ALL =
  "SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications WHERE graph_id = $1 ORDER BY id";

export const UPSERT_BATCH =
  "INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at) SELECT $1, t.id, t.fact::jsonb, t.valid_from, t.revoked_at FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, fact, valid_from, revoked_at) ON CONFLICT (graph_id, id) DO UPDATE SET fact = EXCLUDED.fact, valid_from = EXCLUDED.valid_from, revoked_at = EXCLUDED.revoked_at";

export const SELECT_RECEIPT = "SELECT payload FROM madarch_graph_receipts WHERE graph_id = $1 AND request_id = $2";

export const INSERT_RECEIPT = "INSERT INTO madarch_graph_receipts (graph_id, request_id, payload) VALUES ($1, $2, $3)";
