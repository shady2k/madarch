import {
  GRAPH_MAX_LIMIT,
  type GraphStorage,
  type Justification as J,
  type NodeListFilter,
  type NodeListPage,
  type NodeListQuery,
  type NodeListRelation,
  type NodeListSort,
  type Scope,
} from "@madarch/contract-graph";
import { isVisible } from "./placement.ts";
import { checkScope, type Fact } from "./write.ts";

const MAX_FILTER_DEPTH = 12;
const LEAF_OPS = new Set(["eq", "neq", "in", "contains", "is-empty", "not-empty"]);
const isStr = (x: unknown): x is string => typeof x === "string";
const nonBlank = (x: unknown): x is string => isStr(x) && x.trim().length > 0;
const isRec = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

function validateFilter(f: unknown, depth = 0): void {
  if (depth > MAX_FILTER_DEPTH || !isRec(f)) throw new Error("Invalid filter");
  const op = f["op"];
  if (op === "and" || op === "or") {
    const items = f["items"];
    if (!Array.isArray(items)) throw new Error("Invalid filter");
    for (const item of items) validateFilter(item, depth + 1);
    return;
  }
  if (!isStr(op) || !LEAF_OPS.has(op) || !nonBlank(f["field"])) throw new Error("Invalid filter");
}

function validateSort(sort: unknown): void {
  if (!isRec(sort) || !nonBlank(sort["field"]) || (sort["direction"] !== "asc" && sort["direction"] !== "desc")) {
    throw new Error("Invalid sort");
  }
}

function validateRelation(rel: unknown): void {
  if (
    !isRec(rel) ||
    !nonBlank(rel["originId"]) ||
    !nonBlank(rel["key"]) ||
    (rel["direction"] !== "in" && rel["direction"] !== "out")
  ) {
    throw new Error("Invalid relation filter");
  }
}

export function validateNodeListQuery(q: NodeListQuery): number {
  if (!nonBlank(q.nodeType)) throw new Error("Invalid nodeType");
  if (!Number.isInteger(q.offset) || q.offset < 0) throw new Error("Invalid offset");
  if (!Number.isInteger(q.limit) || q.limit <= 0 || q.limit > GRAPH_MAX_LIMIT) throw new Error("Invalid limit");
  if (q.asOf !== undefined && !Number.isFinite(Date.parse(q.asOf))) throw new Error("Invalid asOf");
  if (q.where !== undefined && !isRec(q.where)) throw new Error("Invalid where");
  if (q.nodeFields !== undefined) {
    if (!Array.isArray(q.nodeFields)) throw new Error("Invalid nodeFields");
    for (const nf of q.nodeFields) {
      if (!isRec(nf) || !nonBlank(nf["field"]) || !isStr(nf["value"])) throw new Error("Invalid nodeFields");
    }
  }
  if (q.arrayContains !== undefined) {
    if (!Array.isArray(q.arrayContains)) throw new Error("Invalid arrayContains");
    for (const ac of q.arrayContains) {
      if (!isRec(ac) || !nonBlank(ac["field"]) || !isStr(ac["value"])) throw new Error("Invalid arrayContains");
    }
  }
  if (q.filter !== undefined) validateFilter(q.filter);
  if (q.search !== undefined && !isStr(q.search)) throw new Error("Invalid search");
  if (q.sort !== undefined) validateSort(q.sort);
  if (q.relations !== undefined) {
    if (!Array.isArray(q.relations)) throw new Error("Invalid relations");
    for (const rel of q.relations) validateRelation(rel);
  }
  return q.asOf === undefined ? Date.now() : Date.parse(q.asOf);
}

const toStr = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

const isEmptyVal = (v: unknown): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

function matchLeaf(value: unknown, op: string, target: unknown): boolean {
  switch (op) {
    case "is-empty":
      return isEmptyVal(value);
    case "not-empty":
      return !isEmptyVal(value);
    case "eq":
      return value === target;
    case "neq":
      return value !== target;
    case "in":
      return Array.isArray(target) && target.includes(value ?? null);
    case "contains":
      return toStr(value).toLowerCase().includes(toStr(target).toLowerCase());
    default:
      return false;
  }
}

export function matchNodeFilter(row: Readonly<Record<string, unknown>>, filter: NodeListFilter): boolean {
  if ("items" in filter) {
    return filter.op === "and"
      ? filter.items.every((item) => matchNodeFilter(row, item))
      : filter.items.some((item) => matchNodeFilter(row, item));
  }
  return matchLeaf(row[filter.field], filter.op, filter.value);
}

export function matchNodeSearch(row: Readonly<Record<string, unknown>>, search?: string): boolean {
  const needle = search?.trim();
  if (!needle) return true;
  const lower = needle.toLowerCase();
  return Object.values(row).some((v) => toStr(v).toLowerCase().includes(lower));
}

export function compareNodeSort(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  sort?: NodeListSort,
): number {
  if (sort) {
    const cmp = toStr(a[sort.field]).localeCompare(toStr(b[sort.field]), undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (cmp !== 0) return sort.direction === "desc" ? -cmp : cmp;
  }
  return toStr(a["id"]).localeCompare(toStr(b["id"]));
}

function allowedIdsByRelations(
  rows: readonly J[],
  at: number,
  relations: readonly NodeListRelation[],
): ReadonlySet<string> | undefined {
  if (!relations.length) return undefined;
  const activeEdges: Readonly<Record<string, unknown>>[] = [];
  for (const item of rows) {
    if (!isVisible(item, at)) continue;
    const fact = item.fact as Fact | undefined;
    if (fact?.kind === "edge" && fact.value?.["active"] === true) activeEdges.push(fact.value);
  }
  let allowed: Set<string> | undefined;
  for (const rel of relations) {
    const set = new Set<string>();
    const [anchorKey, targetKey] = rel.direction === "out" ? ["fromId", "toId"] : ["toId", "fromId"];
    for (const edge of activeEdges) {
      if (edge["relationType"] === rel.key && edge[anchorKey] === rel.originId) {
        const target = edge[targetKey];
        if (typeof target === "string") set.add(target);
      }
    }
    allowed = allowed ? new Set([...allowed].filter((id) => set.has(id))) : set;
    if (allowed.size === 0) return allowed;
  }
  return allowed;
}

const unwrap = (item: Pick<J, "id" | "fact">): unknown => (/^(node|edge|overlay):/.test(item.id) ? item.fact : item);

function fallbackQueryNodes(rows: readonly J[], q: NodeListQuery, at: number): NodeListPage {
  const relIds = q.relations?.length ? allowedIdsByRelations(rows, at, q.relations) : undefined;
  if (relIds && relIds.size === 0) return { items: [], total: 0 };
  const whereEntries = q.where ? Object.entries(q.where) : [];
  const matched: J[] = [];
  for (const item of rows) {
    if (!isVisible(item, at)) continue;
    const fact = item.fact as Fact | undefined;
    if (fact?.kind !== "node" || fact.value?.["entityType"] !== q.nodeType) continue;
    const val = fact.value;
    if (relIds && (typeof val["id"] !== "string" || !relIds.has(val["id"]))) continue;
    if (whereEntries.length && !whereEntries.every(([k, v]) => Object.is(val[k], v))) continue;
    if (
      q.nodeFields?.length &&
      !q.nodeFields.every((nf) => {
        const raw = val[nf.field];
        if (typeof raw !== "string") return false;
        return nf.ignoreCase
          ? raw.trim().toLowerCase() === nf.value.trim().toLowerCase()
          : raw.trim() === nf.value.trim();
      })
    )
      continue;
    if (
      q.arrayContains?.length &&
      !q.arrayContains.every((ac) => {
        const raw = val[ac.field];
        return Array.isArray(raw) && raw.includes(ac.value);
      })
    )
      continue;
    if (q.filter && !matchNodeFilter(val, q.filter)) continue;
    if (!matchNodeSearch(val, q.search)) continue;
    matched.push(item);
  }
  matched.sort((a, b) => {
    const av = isRec(a.fact) && isRec(a.fact["value"]) ? a.fact["value"] : {};
    const bv = isRec(b.fact) && isRec(b.fact["value"]) ? b.fact["value"] : {};
    return compareNodeSort(av, bv, q.sort);
  });
  const page = matched.slice(q.offset, q.offset + q.limit);
  return {
    items: structuredClone(page.map(unwrap)),
    total: matched.length,
  };
}

export async function queryNodePage(
  st: GraphStorage,
  sc: Scope,
  q: NodeListQuery,
  sig: AbortSignal,
): Promise<NodeListPage> {
  checkScope(sc);
  sig.throwIfAborted();
  const at = validateNodeListQuery(q);
  if (st.readNodePage) {
    const page = await st.readNodePage(sc, q, at, sig);
    sig.throwIfAborted();
    return {
      items: structuredClone(
        page.items.map((row) =>
          isRec(row) && typeof row["id"] === "string" && "fact" in row
            ? unwrap({ id: row["id"], fact: row["fact"] })
            : row,
        ),
      ),
      total: page.total,
    };
  }
  const rows = await st.read(sc, sig);
  sig.throwIfAborted();
  return fallbackQueryNodes(rows, q, at);
}
