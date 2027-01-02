import {
  NODE_SORT_CASE_FOLD_FROM,
  NODE_SORT_CASE_FOLD_TO,
  NODE_SORT_DIGIT_KIND,
  NODE_SORT_TEXT_KIND,
  NODE_SORT_TOKEN_PATTERN,
  type NodeListFilter,
  type NodeListQuery,
  type NodeListRelation,
  type NodeListSort,
} from "@madarch/contract-graph";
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
const identityFields = ["id", "key", "identifier"] as const;
export const isIdentityField = (field: string): field is (typeof identityFields)[number] =>
  identityFields.some((item) => item === field);
const identityValue = (field: (typeof identityFields)[number]) => `btrim(fact #>> '{value,${field}}')`;
export const IDENTITY_INDEX_MIGRATION_ID = "graph.v1.schema.5";
export const IDENTITY_INDEX_MIGRATION_CHECKSUM = "sha256:graph-v1-progressive-lookup-5";
export const EDGE_ID_INDEX_MIGRATION_ID = "graph.v1.schema.6";
export const EDGE_ID_INDEX_MIGRATION_CHECKSUM = "sha256:graph-v1-edge-id-index-6";
export const EDGE_ID_INDEX_DDL = [
  `CREATE INDEX madarch_graph_edge_id ON madarch_graph_justifications
  (graph_id, (fact #>> '{value,id}')) WHERE fact->>'kind' = 'edge'`,
];
export const IDENTITY_INDEX_DDL = [
  ...identityFields.map(
    (field) => `CREATE INDEX madarch_graph_node_lookup_${field} ON madarch_graph_justifications
    (graph_id, left(${identityValue(field)}, 128)) WHERE fact->>'kind' = 'node'`,
  ),
  ...["fromId", "toId"].map(
    (field, index) => `CREATE INDEX madarch_graph_legacy_edge_${String(index)} ON madarch_graph_justifications
    (graph_id, (fact #>> '{value,${field}}')) WHERE id NOT LIKE 'node:%' AND id NOT LIKE 'edge:%' AND fact->>'kind' = 'edge'`,
  ),
];
export const selectNodeIdentity = (field: (typeof identityFields)[number]) => `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND fact->>'kind' = 'node' AND left(${identityValue(field)}, 128) = left($2, 128)
  AND ${identityValue(field)} = $2 ORDER BY id`;
export const selectEndpointEdges = (hasAfterId: boolean, hasLimit: boolean) => `
WITH candidate_edges AS (
  SELECT DISTINCT fact #>> '{value,id}' AS edge_id FROM (
    SELECT fact FROM madarch_graph_justifications
    WHERE graph_id = $1 AND fact->>'kind' = 'edge'
      AND (fact #>> '{value,fromId}' = ANY($2::text[]) OR fact #>> '{value,toId}' = ANY($2::text[]))
      AND (id LIKE 'node:%' OR id LIKE 'edge:%')
    UNION ALL
    SELECT fact FROM madarch_graph_justifications
    WHERE graph_id = $1 AND fact->>'kind' = 'edge'
      AND (fact #>> '{value,fromId}' = ANY($2::text[]) OR fact #>> '{value,toId}' = ANY($2::text[]))
      AND id NOT LIKE 'node:%' AND id NOT LIKE 'edge:%'
  ) AS raw_candidates
  WHERE fact #>> '{value,id}' IS NOT NULL
)
SELECT endpoint_edges.id, endpoint_edges.fact, endpoint_edges.valid_from, endpoint_edges.revoked_at
FROM madarch_graph_justifications AS endpoint_edges
JOIN candidate_edges ON (endpoint_edges.fact #>> '{value,id}') = candidate_edges.edge_id
WHERE endpoint_edges.graph_id = $1 AND endpoint_edges.fact->>'kind' = 'edge'${hasAfterId ? " AND endpoint_edges.id > $3" : ""}
ORDER BY endpoint_edges.id${hasLimit ? (hasAfterId ? " LIMIT $4" : " LIMIT $3") : ""}`;
export const SELECT_ENDPOINT_EDGES = selectEndpointEdges(false, false);
export const selectNodesByExactIds = (hasAfterId: boolean, hasLimit: boolean) => `
SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
WHERE graph_id = $1 AND fact->>'kind' = 'node'
  AND left(btrim(fact #>> '{value,id}'), 128) = ANY($2::text[])
  AND (fact #>> '{value,id}') = ANY($3::text[])${hasAfterId ? " AND id > $4" : ""}
ORDER BY id${hasLimit ? (hasAfterId ? " LIMIT $5" : " LIMIT $4") : ""}`;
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

// Fold visible supports before filtering, matching snapshot version and support-ID precedence.
const OBSERVED_FACTS = `
WITH visible AS (
  SELECT DISTINCT ON (fact->>'kind', fact #>> '{value,id}') id, fact, valid_from, revoked_at, fact->'value' AS v
  FROM madarch_graph_justifications
  WHERE graph_id = $1 AND fact->>'kind' IN ('node','edge') AND jsonb_typeof(fact #> '{value,id}') = 'string'
    AND CASE WHEN pg_input_is_valid(valid_from, 'timestamptz') THEN valid_from::timestamptz <= $2::timestamptz ELSE false END
    AND CASE WHEN revoked_at IS NULL THEN true WHEN pg_input_is_valid(revoked_at, 'timestamptz') THEN revoked_at::timestamptz > $2::timestamptz ELSE false END
  ORDER BY fact->>'kind', fact #>> '{value,id}',
    CASE WHEN pg_input_is_valid(fact #>> '{value,version}', 'numeric') THEN (fact #>> '{value,version}')::numeric ELSE 0 END DESC,
    id COLLATE "C" DESC
), nodes AS (
  SELECT *, COALESCE(NULLIF(v->'entityType','null'), NULLIF(v->'kind','null'), '"unknown"'::jsonb) AS type
  FROM visible WHERE fact->>'kind' = 'node'
    AND ($3::text[] IS NULL OR COALESCE(NULLIF(v->'entityType','null'), v->'kind') IN (SELECT to_jsonb(t) FROM unnest($3::text[]) t))
)`;
export const OBSERVE_GRAPH = `${OBSERVED_FACTS}, edges AS (
  SELECT v FROM visible e WHERE fact->>'kind' = 'edge' AND v->'active' IS DISTINCT FROM 'false'::jsonb
    AND ($3::text[] IS NULL OR (
      EXISTS (SELECT 1 FROM nodes n WHERE n.v->>'id' = e.v->>'fromId') AND
      EXISTS (SELECT 1 FROM nodes n WHERE n.v->>'id' = e.v->>'toId')
    ))
), typed AS (
  SELECT type, count(*) AS count, coalesce(jsonb_agg(DISTINCT v->'kind') FILTER (WHERE v ? 'kind'), '[]'::jsonb) AS kinds
  FROM nodes GROUP BY type
), fields AS (
  SELECT type, jsonb_agg(DISTINCT field ORDER BY field) AS fields
  FROM nodes CROSS JOIN LATERAL jsonb_object_keys(v) AS f(field) GROUP BY type
), markers AS (
  SELECT coalesce(v #>> '{evidence,verifiedAt}', v->>'verifiedAt') AS stamp,
    CASE WHEN jsonb_typeof(COALESCE(NULLIF(v #> '{evidence,commitSha}', 'null'), v->'commitSha')) = 'string'
      THEN COALESCE(v #>> '{evidence,commitSha}', v->>'commitSha') END AS sha
  FROM (SELECT v FROM nodes UNION ALL SELECT v FROM edges) facts
), latest AS (
  SELECT stamp, sha, dense_rank() OVER (ORDER BY stamp::timestamptz DESC) AS rank
  FROM markers WHERE pg_input_is_valid(stamp, 'timestamptz')
)
SELECT coalesce((SELECT jsonb_agg(to_jsonb(typed) || jsonb_build_object('fields', fields.fields) ORDER BY typed.type)
  FROM typed JOIN fields USING (type)), '[]'::jsonb) AS types,
  coalesce((SELECT jsonb_agg(DISTINCT v->'relationType' ORDER BY v->'relationType') FROM edges), '[]'::jsonb) AS relations,
  (SELECT min(stamp) FROM latest WHERE rank = 1) AS verified_at,
  (SELECT CASE WHEN count(sha) = count(*) AND count(DISTINCT sha) = 1 THEN min(sha) END FROM latest WHERE rank = 1) AS commit_sha`;
const normalizedPath = (value: string) => `regexp_replace(regexp_replace(${value}, '^(\\./)+', ''), '/+$', '')`;
export const SEARCH_GRAPH = `${OBSERVED_FACTS}, candidates AS (
  SELECT *, (CASE WHEN jsonb_typeof(v->'fields') = 'object' THEN v->'fields' ELSE '{}'::jsonb END || v) AS data
  FROM nodes WHERE ($4::text IS NULL OR type = to_jsonb($4::text))
), filtered AS (
  SELECT id, fact, valid_from, revoked_at, v->>'id' AS node_id FROM candidates
  WHERE data @> $5::jsonb
    AND ($6::text = '' OR EXISTS (SELECT 1 FROM jsonb_each(data) f WHERE jsonb_typeof(f.value) = 'string' AND strpos(lower(f.value #>> '{}'), $6) > 0))
    AND ($7::text IS NULL OR ($7 <> '' AND EXISTS (
      SELECT 1 FROM (VALUES (data->'path'), (v #> '{evidence,path}')) paths(path)
      WHERE jsonb_typeof(path) = 'string' AND (${normalizedPath("path #>> '{}'")} = $7 OR starts_with(${normalizedPath("path #>> '{}'")}, $7 || '/'))
    )))
), paged AS (
  SELECT * FROM filtered WHERE ($8::text IS NULL OR node_id COLLATE "C" > $8)
  ORDER BY node_id COLLATE "C" LIMIT $9
)
SELECT totals.total, paged.* FROM (SELECT count(*)::int AS total FROM filtered) totals
LEFT JOIN paged ON true ORDER BY paged.node_id COLLATE "C"`;

export const UPDATE_RECEIPT = "UPDATE madarch_graph_receipts SET payload = $3 WHERE graph_id = $1 AND request_id = $2";

const MAX_FILTER_DEPTH = 12;

// This adapter sends scalar values and homogeneous arrays; JSON payloads are serialized before binding.
export type GraphSqlParameter = string | number | boolean | null | undefined | readonly string[] | readonly boolean[];

class Params {
  readonly values: GraphSqlParameter[] = [];
  add(value: GraphSqlParameter): string {
    this.values.push(value);
    return `$${String(this.values.length)}`;
  }
}

const toStrExpr = (valExpr: string) =>
  `CASE jsonb_typeof(${valExpr}) WHEN 'string' THEN ${valExpr} #>> '{}' WHEN 'number' THEN ${valExpr} #>> '{}' WHEN 'boolean' THEN ${valExpr} #>> '{}' ELSE '' END`;

const isEmptyExpr = (valExpr: string) =>
  `(${valExpr} IS NULL OR jsonb_typeof(${valExpr}) = 'null' OR ${valExpr} = '""'::jsonb OR ${valExpr} = '[]'::jsonb)`;

const fieldExpr = (rowValExpr: string, fieldRef: string) => `(${rowValExpr} -> ${fieldRef}::text)`;

function compileLeaf(
  params: Params,
  rowValExpr: string,
  leaf: Exclude<NodeListFilter, { readonly items: readonly NodeListFilter[] }>,
): string {
  const fieldRef = params.add(leaf.field);
  const valExpr = fieldExpr(rowValExpr, fieldRef);
  switch (leaf.op) {
    case "is-empty":
      return isEmptyExpr(valExpr);
    case "not-empty":
      return `NOT ${isEmptyExpr(valExpr)}`;
    case "eq": {
      if (leaf.value === undefined) return `${valExpr} IS NULL`;
      const targetRef = params.add(JSON.stringify(leaf.value));
      return `(${valExpr} IS NOT NULL AND ${valExpr} = ${targetRef}::text::jsonb)`;
    }
    case "neq": {
      if (leaf.value === undefined) return `${valExpr} IS NOT NULL`;
      const targetRef = params.add(JSON.stringify(leaf.value));
      return `(${valExpr} IS NULL OR ${valExpr} <> ${targetRef}::text::jsonb)`;
    }
    case "in": {
      if (!Array.isArray(leaf.value) || leaf.value.length === 0) return "false";
      const arrRef = params.add(JSON.stringify(leaf.value));
      return `EXISTS (SELECT 1 FROM jsonb_array_elements(${arrRef}::text::jsonb) AS _elem WHERE _elem = COALESCE(${valExpr}, 'null'::jsonb))`;
    }
    case "contains": {
      const needle =
        typeof leaf.value === "string"
          ? leaf.value
          : typeof leaf.value === "number" || typeof leaf.value === "boolean"
            ? String(leaf.value)
            : "";
      if (!needle) return "true";
      const needleRef = params.add(needle.toLowerCase());
      return `strpos(lower(${toStrExpr(valExpr)}), ${needleRef}) > 0`;
    }
    default:
      throw new Error(`Unsupported filter op: ${String(leaf.op)}`);
  }
}

function compileFilter(params: Params, rowValExpr: string, filter: NodeListFilter, depth = 0): string {
  if (depth > MAX_FILTER_DEPTH) throw new Error("Filter depth exceeded");
  if ("items" in filter) {
    if (filter.items.length === 0) return filter.op === "and" ? "true" : "false";
    const parts = filter.items.map((item) => compileFilter(params, rowValExpr, item, depth + 1));
    return `(${parts.join(filter.op === "and" ? " AND " : " OR ")})`;
  }
  return compileLeaf(params, rowValExpr, filter);
}

function compileWhere(params: Params, rowValExpr: string, where: NonNullable<NodeListQuery["where"]>): string[] {
  const conds: string[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (v !== null && typeof v === "object") {
      conds.push("false");
      continue;
    }
    const fieldRef = params.add(k);
    if (v === undefined) {
      conds.push(`${fieldExpr(rowValExpr, fieldRef)} IS NULL`);
    } else {
      const targetRef = params.add(JSON.stringify(v));
      conds.push(`${fieldExpr(rowValExpr, fieldRef)} = ${targetRef}::text::jsonb`);
    }
  }
  return conds;
}

function compileRelation(
  params: Params,
  graphRef: string,
  nodeIdExpr: string,
  atIdx: number,
  dateIdx: number,
  rel: NodeListRelation,
): string {
  const keyRef = params.add(rel.key);
  const originRef = params.add(rel.originId);
  const [anchorField, targetField] = rel.direction === "out" ? ["fromId", "toId"] : ["toId", "fromId"];
  return `EXISTS (
    SELECT 1 FROM madarch_graph_justifications e
    WHERE e.graph_id = ${graphRef}
      AND (e.id LIKE 'node:%' OR e.id LIKE 'edge:%')
      AND e.fact->>'kind' = 'edge'
      AND e.fact #> '{value,active}' = 'true'::jsonb
      AND e.fact #>> '{value,relationType}' = ${keyRef}
      AND e.fact #>> '{value,${anchorField}}' = ${originRef}
      AND e.fact #>> '{value,${targetField}}' = ${nodeIdExpr}
      AND ${sqlTimeCond("e.valid_from", dateIdx, "<=", atIdx)}
      AND (e.revoked_at IS NULL OR ${sqlTimeCond("e.revoked_at", dateIdx, ">", atIdx)})
  )`;
}

const toSortStrExpr = (valExpr: string) =>
  `CASE jsonb_typeof(${valExpr}) WHEN 'string' THEN ${valExpr} #>> '{}' WHEN 'number' THEN trim_scale((${valExpr} #>> '{}')::numeric)::text WHEN 'boolean' THEN ${valExpr} #>> '{}' ELSE '' END`;

function compileOrderBy(params: Params, rowValExpr: string, sort?: NodeListSort): string {
  if (!sort) return 'id COLLATE "C" ASC';
  const fieldRef = params.add(sort.field);
  const fromRef = params.add(NODE_SORT_CASE_FOLD_FROM);
  const toRef = params.add(NODE_SORT_CASE_FOLD_TO);
  const expr = toSortStrExpr(fieldExpr(rowValExpr, fieldRef));
  const folded = `translate(${expr}, ${fromRef}, ${toRef})`;
  const naturalKey = `(SELECT array_agg(ROW(
    CASE WHEN _m[1] IS NOT NULL THEN ${String(NODE_SORT_DIGIT_KIND)} ELSE ${String(NODE_SORT_TEXT_KIND)} END,
    CASE WHEN _m[1] IS NOT NULL THEN length(ltrim(_m[1], '0')) ELSE 0 END,
    CASE WHEN _m[1] IS NOT NULL THEN ltrim(_m[1], '0') COLLATE "C" ELSE ''::text COLLATE "C" END,
    COALESCE(_m[2], '') COLLATE "C"
  ) ORDER BY _ord) FROM regexp_matches(${folded}, '${NODE_SORT_TOKEN_PATTERN}', 'g') WITH ORDINALITY AS _t(_m, _ord))`;
  const dir = sort.direction === "desc" ? "DESC NULLS LAST" : "ASC NULLS FIRST";
  return `${naturalKey} ${dir}, id COLLATE "C" ASC`;
}

export function buildNodePageSql(
  graphId: string,
  q: NodeListQuery,
  atIso: string,
  sqlDateRegex: string,
): { sql: string; params: GraphSqlParameter[] } {
  const params = new Params();
  const graphRef = params.add(graphId);
  const typeRef = params.add(q.nodeType);
  params.add(atIso);
  const atIdx = params.values.length;
  params.add(sqlDateRegex);
  const dateIdx = params.values.length;
  const rowVal = "n.fact->'value'";
  const conds = [
    `n.graph_id = ${graphRef}`,
    "(n.id LIKE 'node:%' OR n.id LIKE 'edge:%')",
    "n.fact->>'kind' = 'node'",
    `n.fact #>> '{value,entityType}' = ${typeRef}`,
    sqlTimeCond("n.valid_from", dateIdx, "<=", atIdx),
    `(n.revoked_at IS NULL OR ${sqlTimeCond("n.revoked_at", dateIdx, ">", atIdx)})`,
  ];
  if (q.where) conds.push(...compileWhere(params, rowVal, q.where));
  if (q.nodeFields?.length) {
    for (const nf of q.nodeFields) {
      const fieldRef = params.add(nf.field);
      const valExpr = fieldExpr(rowVal, fieldRef);
      if (nf.ignoreCase) {
        const targetRef = params.add(nf.value.trim().toLowerCase());
        conds.push(`(jsonb_typeof(${valExpr}) = 'string' AND lower(btrim(${valExpr} #>> '{}')) = ${targetRef})`);
      } else {
        const targetRef = params.add(nf.value.trim());
        conds.push(`(jsonb_typeof(${valExpr}) = 'string' AND btrim(${valExpr} #>> '{}') = ${targetRef})`);
      }
    }
  }
  if (q.arrayContains?.length) {
    for (const ac of q.arrayContains) {
      const fieldRef = params.add(ac.field);
      const valExpr = fieldExpr(rowVal, fieldRef);
      const targetRef = params.add(JSON.stringify([ac.value]));
      conds.push(`(jsonb_typeof(${valExpr}) = 'array' AND ${valExpr} @> ${targetRef}::text::jsonb)`);
    }
  }
  if (q.filter) conds.push(compileFilter(params, rowVal, q.filter));
  const needle = q.search?.trim();
  if (needle) {
    const needleRef = params.add(needle.toLowerCase());
    conds.push(
      `EXISTS (SELECT 1 FROM jsonb_each(${rowVal}) AS _kv(_k, _v) WHERE jsonb_typeof(_v) IN ('string', 'number', 'boolean') AND strpos(lower(_v #>> '{}'), ${needleRef}) > 0)`,
    );
  }
  if (q.relations?.length) {
    for (const rel of q.relations) {
      conds.push(compileRelation(params, graphRef, `n.fact #>> '{value,id}'`, atIdx, dateIdx, rel));
    }
  }
  const orderBy = compileOrderBy(params, "fact->'value'", q.sort);
  const limitRef = params.add(q.limit);
  const offsetRef = params.add(q.offset);
  const sql = `
WITH filtered AS (
  SELECT n.id, n.fact, n.valid_from, n.revoked_at
  FROM madarch_graph_justifications n
  WHERE ${conds.join("\n    AND ")}
),
counted AS (
  SELECT count(*)::int AS total FROM filtered
),
paged AS (
  SELECT id, fact, valid_from, revoked_at,
    row_number() OVER (ORDER BY ${orderBy}) AS _rn
  FROM filtered
  ORDER BY ${orderBy}
  LIMIT ${limitRef} OFFSET ${offsetRef}
)
SELECT c.total, p.id, p.fact, p.valid_from, p.revoked_at
FROM counted c
LEFT JOIN paged p ON true
ORDER BY p._rn ASC NULLS FIRST`;
  return { sql, params: params.values };
}
