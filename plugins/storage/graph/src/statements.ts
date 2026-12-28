export const MIGRATION_ID = "graph.v1.schema.1";
export const MIGRATION_CHECKSUM = "sha256:graph-v1-justifications-receipts-1";
export const CREATE_JUSTIFICATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_justifications (graph_id TEXT NOT NULL, id TEXT NOT NULL, fact JSONB NOT NULL, valid_from TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY (graph_id, id))";
export const CREATE_RECEIPTS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_graph_receipts (graph_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (graph_id, request_id))";
export const LOCK_GRAPH = "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))";
export const SELECT_BY_IDS =
  "SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications WHERE graph_id = $1 AND id = ANY($2::text[])";
const TEXT_DATE_RE = "^[A-Za-z]{3,9}[[:space:]]+[0-9]{1,2},?[[:space:]]+[0-9]{4}$";
export const sqlTimeCond = (col: string, dateIdx: number, op: string, atIdx: number) => {
  // Keep a ±1 day UTC bound around text dates so every IANA/DST/historical offset
  // (including multi-hour fallbacks like Antarctica/Casey) stays in the SQL superset
  // and JS Date.parse / isVisible remains the single authority matching read-by-ids.
  const margin = op === ">" ? "+ interval '1 day'" : "- interval '1 day'";
  return `CASE WHEN ${col} ~ $${dateIdx} AND pg_input_is_valid(${col}, 'timestamptz') THEN ${col}::timestamptz ${op} $${atIdx}::timestamptz WHEN ${col} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(${col} || 'T00:00:00Z', 'timestamptz') THEN (${col} || 'T00:00:00Z')::timestamptz ${op} $${atIdx}::timestamptz WHEN ${col} ~ '${TEXT_DATE_RE}' AND pg_input_is_valid(${col}, 'timestamp') THEN ((${col}::timestamp AT TIME ZONE 'UTC') ${margin}) ${op} $${atIdx}::timestamptz ELSE true END`;
};
export function selectByIdPrefix(open: boolean, after: boolean, withAt: boolean): string {
  const conds = ["graph_id = $1", 'id COLLATE "C" >= $2'];
  let next = 3;
  if (after) conds.push(`id COLLATE "C" > $${next++}`);
  if (!open) conds.push(`id COLLATE "C" < $${next++}`);
  const limitIdx = next++;
  if (withAt) {
    const atIdx = next++;
    const dateIdx = next++;
    conds.push(
      sqlTimeCond("valid_from", dateIdx, "<=", atIdx),
      `(revoked_at IS NULL OR ${sqlTimeCond("revoked_at", dateIdx, ">", atIdx)})`,
    );
  }
  return `SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications WHERE ${conds.join(" AND ")} ORDER BY id COLLATE "C" LIMIT $${limitIdx}`;
}
export const UPSERT_BATCH =
  "INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at) SELECT $1, t.id, t.fact::jsonb, t.valid_from, t.revoked_at FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, fact, valid_from, revoked_at) ON CONFLICT (graph_id, id) DO UPDATE SET fact = EXCLUDED.fact, valid_from = EXCLUDED.valid_from, revoked_at = EXCLUDED.revoked_at";
export const SELECT_RECEIPT = "SELECT payload FROM madarch_graph_receipts WHERE graph_id = $1 AND request_id = $2";
export const INSERT_RECEIPT = "INSERT INTO madarch_graph_receipts (graph_id, request_id, payload) VALUES ($1, $2, $3)";
export const REVISION_MIGRATION_ID = "graph.v1.schema.2";
export const REVISION_MIGRATION_CHECKSUM = "sha256:graph-v1-snapshot-revisions-2";
export const REVISION_DDL = [
  "CREATE TABLE madarch_graph_revisions (graph_id TEXT PRIMARY KEY, revision TEXT NOT NULL)",
  `
CREATE FUNCTION madarch_bump_graph_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO madarch_graph_revisions (graph_id, revision)
  SELECT DISTINCT graph_id, pg_current_xact_id()::text FROM changed_rows ORDER BY graph_id
  ON CONFLICT (graph_id) DO UPDATE SET revision = EXCLUDED.revision
  WHERE madarch_graph_revisions.revision <> EXCLUDED.revision;
  RETURN NULL;
END;
$$`,
  "CREATE TRIGGER madarch_graph_insert AFTER INSERT ON madarch_graph_justifications REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()",
  "CREATE TRIGGER madarch_graph_update AFTER UPDATE ON madarch_graph_justifications REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()",
  "CREATE TRIGGER madarch_graph_delete AFTER DELETE ON madarch_graph_justifications REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION madarch_bump_graph_revision()",
  `
CREATE INDEX madarch_graph_node_type ON madarch_graph_justifications (graph_id, (fact #>> '{value,entityType}'), id)
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'`,
];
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
export const SELECT_NODES = `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'
  AND fact #>> '{value,entityType}' = $2
AND ($4::text IS NULL OR id > $4)
ORDER BY id LIMIT $3`;
export const LOOKUP_INDEX_MIGRATION_ID = "graph.v1.schema.3";
export const LOOKUP_INDEX_MIGRATION_CHECKSUM = "sha256:graph-v1-edge-and-field-indexes-3";
export const ID_PREFIX_INDEX_MIGRATION_ID = "graph.v1.schema.4";
export const ID_PREFIX_INDEX_MIGRATION_CHECKSUM = "sha256:graph-v1-id-prefix-index-4";
export const ID_PREFIX_INDEX_DDL = [
  'CREATE INDEX madarch_graph_id_prefix_c ON madarch_graph_justifications (graph_id, id COLLATE "C")',
];
export const LOOKUP_DDL = [
  `
CREATE INDEX madarch_graph_edge_from ON madarch_graph_justifications (graph_id, (fact #>> '{value,fromId}'), id)
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'edge'`,
  `
CREATE INDEX madarch_graph_edge_to ON madarch_graph_justifications (graph_id, (fact #>> '{value,toId}'), id)
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'edge'`,
  `
CREATE FUNCTION madarch_node_fields(gid text, val jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(tag), ARRAY[]::text[])
  FROM jsonb_each_text(CASE WHEN jsonb_typeof(val) = 'object' THEN val ELSE '{}'::jsonb END) AS kv(k, v)
  CROSS JOIN LATERAL (VALUES
    (CASE WHEN length(btrim(v)) <= 256 THEN jsonb_build_array(gid, val->>'entityType', 'e', k, btrim(v))::text END),
    (CASE WHEN length(lower(btrim(v))) <= 256 THEN jsonb_build_array(gid, val->>'entityType', 'i', k, lower(btrim(v)))::text END)
  ) AS tags(tag)
  WHERE jsonb_typeof(val->k) = 'string' AND tag IS NOT NULL
$$`,
  `
CREATE INDEX madarch_graph_node_fields ON madarch_graph_justifications
USING gin (madarch_node_fields(graph_id, fact->'value')) WITH (fastupdate = off)
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'`,
];
const EDGE_ROWS = `SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'edge'`;
export const SELECT_EDGES = `${EDGE_ROWS} AND (fact #>> '{value,fromId}' = $2 OR fact #>> '{value,toId}' = $2) ORDER BY id`;
export const SELECT_ACTIVE_EDGES = `SELECT id, fact, valid_from, revoked_at FROM (${SELECT_EDGES}) AS edge
WHERE fact #> '{value,active}' IS DISTINCT FROM 'false'::jsonb`;
export const selectOrderedEdges = (
  incoming: boolean,
) => `${EDGE_ROWS} AND fact #>> '{value,${incoming ? "toId" : "fromId"}}' = $2
AND fact #>> '{value,relationType}' = $3 AND fact #> '{value,active}' = 'true'::jsonb`;
export const SELECT_NODES_BY_KEY = `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND fact->>'kind' = 'node' AND btrim(fact->'value'->>($3::text)) = $2
ORDER BY id`;
export const SELECT_NODES_BY_FIELDS = `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'
  AND madarch_node_fields(graph_id, fact->'value') @> (
    SELECT array_agg(jsonb_build_array($1::text, $2::text, CASE WHEN ic THEN 'i' ELSE 'e' END, f, v)::text)
    FROM unnest($3::text[], $4::text[], $5::boolean[]) AS q(f, v, ic)
  )
  AND graph_id || '' = $1 AND (fact #>> '{value,entityType}') || '' = $2
AND ($7::text IS NULL OR id > $7)
ORDER BY id LIMIT $6`;
// Nonstandard timestamps stay on the portable Date.parse path rather than changing read semantics.
export const COUNT_NODES = `
WITH current_revision AS (
  SELECT COALESCE((SELECT revision FROM madarch_graph_revisions WHERE graph_id = $1), '0') AS revision
), times AS (
  SELECT fact #>> '{value,entityType}' AS type, fact #>> '{value,id}' AS node_id, revoked_at,
    CASE WHEN valid_from ~ $4 AND pg_input_is_valid(valid_from, 'timestamptz') THEN valid_from::timestamptz END AS starts,
    CASE WHEN revoked_at ~ $4 AND pg_input_is_valid(revoked_at, 'timestamptz') THEN revoked_at::timestamptz END AS ends
  FROM madarch_graph_justifications
  WHERE graph_id = $1 AND (id LIKE 'node:%' OR id LIKE 'edge:%') AND fact->>'kind' = 'node'
    AND fact #>> '{value,entityType}' = ANY($2::text[]) AND jsonb_typeof(fact #> '{value,entityType}') = 'string'
    AND jsonb_typeof(fact #> '{value,id}') = 'string'
), totals AS (
SELECT type, count(DISTINCT node_id) FILTER (WHERE starts <= $3 AND (revoked_at IS NULL OR ends > $3))::text AS count,
  bool_or(starts IS NULL OR (revoked_at IS NOT NULL AND ends IS NULL)) AS fallback FROM times GROUP BY type
)
SELECT revision, totals.* FROM current_revision LEFT JOIN totals ON true`;
