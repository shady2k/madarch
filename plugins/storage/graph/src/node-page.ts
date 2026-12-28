import type {
  GraphStorage,
  Justification,
  NodeListFilter,
  NodeListPage,
  NodeListQuery,
  NodeListRelation,
  NodeListSort,
} from "@madarch/contract-graph";
import { sqlTimeCond } from "./statements.ts";

const MAX_FILTER_DEPTH = 12;

class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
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

function compileWhere(params: Params, rowValExpr: string, where: Readonly<Record<string, unknown>>): string[] {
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

function compileOrderBy(params: Params, rowValExpr: string, sort?: NodeListSort): string {
  if (!sort) return "id ASC";
  const fieldRef = params.add(sort.field);
  const expr = toStrExpr(fieldExpr(rowValExpr, fieldRef));
  const naturalKey = `(SELECT array_agg(ROW(
    CASE WHEN _m[1] IS NOT NULL THEN 1 ELSE 0 END,
    CASE WHEN _m[1] IS NOT NULL THEN length(ltrim(_m[1], '0')) ELSE 0 END,
    CASE WHEN _m[1] IS NOT NULL THEN ltrim(_m[1], '0') ELSE '' END,
    COALESCE(_m[2], '')
  ) ORDER BY _ord) FROM regexp_matches(lower(${expr}), '([0-9]+)|([^0-9]+)', 'g') WITH ORDINALITY AS _t(_m, _ord))`;
  const dir = sort.direction === "desc" ? "DESC NULLS LAST" : "ASC NULLS FIRST";
  return `${naturalKey} ${dir}, id ASC`;
}

export function buildNodePageSql(
  graphId: string,
  q: NodeListQuery,
  atIso: string,
  sqlDateRegex: string,
): { sql: string; params: unknown[] } {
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

export async function runNodePageQuery(
  queryFn: (
    sig: AbortSignal,
    sql: string,
    params: readonly unknown[],
  ) => Promise<readonly Readonly<Record<string, unknown>>[]>,
  toJustification: (row: Readonly<Record<string, unknown>>) => Justification,
  graphId: string,
  q: NodeListQuery,
  at: number,
  sqlDateRegex: string,
  signal: AbortSignal,
): Promise<NodeListPage> {
  const { sql, params } = buildNodePageSql(graphId, q, new Date(at).toISOString(), sqlDateRegex);
  const rows = await queryFn(signal, sql, params);
  const first = rows[0];
  if (!first) return { items: [], total: 0 };
  const total = Number(first["total"] ?? 0);
  if (first["id"] === null || first["id"] === undefined) return { items: [], total };
  return { items: rows.map(toJustification), total };
}

export type { GraphStorage };
