import {
  GRAPH_MAX_LIMIT,
  compareNodeSortTieBreaker,
  compareNodeSortValue,
  nodeListFilter,
  nodeListRelations,
  type GraphStorage,
  type GraphValue,
  type Justification as J,
  type NodeListFilter,
  type NodeListPage,
  type NodeListQuery,
  type NodeListRelation,
  type NodeListSort,
  type Scope,
} from "@madarch/contract-graph";
import { bodyOf, kindOf, isGraphArray, type Row } from "./grounding.ts";
import { isVisible } from "./placement.ts";
import { checkScope } from "./write.ts";

const optionalFilter = nodeListFilter.optional();
const nonBlank = (value: string): boolean => typeof value === "string" && value.trim().length > 0;
const isRec = (value: NodeListPage["items"][number]): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validDirection(direction: NodeListSort["direction"]): boolean {
  return ["asc", "desc"].includes(direction);
}

function validField(field: { readonly field: string; readonly value: string }): boolean {
  return isRec(field) && nonBlank(field.field) && typeof field.value === "string";
}

function validFields(fields: NodeListQuery["nodeFields"]): boolean {
  return fields === undefined || (Array.isArray(fields) && fields.every(validField));
}

function validateFieldFilters(q: NodeListQuery): void {
  if (q.where !== undefined && !isRec(q.where)) throw new Error("Invalid where");
  if (!validFields(q.nodeFields)) throw new Error("Invalid nodeFields");
  if (!validFields(q.arrayContains)) throw new Error("Invalid arrayContains");
}

function validateRelations(relations: NonNullable<NodeListQuery["relations"]>): void {
  if (!Array.isArray(relations)) throw new Error("Invalid relations");
  if (!nodeListRelations.safeParse(relations).success) throw new Error("Invalid relation filter");
}

function validateSort(sort: NodeListSort): void {
  if (!isRec(sort) || !nonBlank(sort.field) || !validDirection(sort.direction)) throw new Error("Invalid sort");
}

function validatePresentation(q: NodeListQuery): void {
  if (!optionalFilter.safeParse(q.filter).success) throw new Error("Invalid filter");
  if (q.search !== undefined && typeof q.search !== "string") throw new Error("Invalid search");
  if (q.sort !== undefined) validateSort(q.sort);
  if (q.relations !== undefined) validateRelations(q.relations);
}

const validLimit = (limit: number) => Number.isInteger(limit) && limit > 0 && limit <= GRAPH_MAX_LIMIT;
export function validateNodeListQuery(q: NodeListQuery): number {
  if (!nonBlank(q.nodeType)) throw new Error("Invalid nodeType");
  if (!Number.isInteger(q.offset) || q.offset < 0) throw new Error("Invalid offset");
  if (!validLimit(q.limit)) throw new Error("Invalid limit");
  const at = q.asOf === undefined ? Date.now() : Date.parse(q.asOf);
  if (!Number.isFinite(at)) throw new Error("Invalid asOf");
  validateFieldFilters(q);
  validatePresentation(q);
  return at;
}

type FilterLeaf = Extract<NodeListFilter, { field: string }>;
const toStr = (v: FilterLeaf["value"]): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

const isEmptyVal = (v: GraphValue | undefined): boolean =>
  v === undefined || v === null || v === "" || (isGraphArray(v) && v.length === 0);

const isMember = (value: GraphValue | undefined, target: FilterLeaf["value"]): boolean =>
  Array.isArray(target) && target.includes(value ?? null);

function matchLeaf(value: GraphValue | undefined, { op, value: target }: FilterLeaf): boolean {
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
      return isMember(value, target);
    case "contains":
      return toStr(value).toLowerCase().includes(toStr(target).toLowerCase());
    default:
      return false;
  }
}

export function matchNodeFilter(row: Row, filter: NodeListFilter): boolean {
  if ("items" in filter) {
    return filter.op === "and"
      ? filter.items.every((item) => matchNodeFilter(row, item))
      : filter.items.some((item) => matchNodeFilter(row, item));
  }
  return matchLeaf(row[filter.field], filter);
}

export function matchNodeSearch(row: Row, search?: string): boolean {
  const needle = search?.trim();
  if (!needle) return true;
  const lower = needle.toLowerCase();
  return Object.values(row).some((v) => toStr(v).toLowerCase().includes(lower));
}

export function compareNodeSort(a: Row, b: Row, sort?: NodeListSort): number {
  if (sort) {
    const cmp = compareNodeSortValue(a[sort.field], b[sort.field]);
    if (cmp !== 0) return sort.direction === "desc" ? -cmp : cmp;
  }
  return compareNodeSortTieBreaker(a["id"], b["id"]);
}

function relationTargets(edges: readonly Row[], relation: NodeListRelation): Set<string> {
  const targets = new Set<string>();
  const [anchorKey, targetKey] = relation.direction === "out" ? ["fromId", "toId"] : ["toId", "fromId"];
  for (const edge of edges) {
    const target = edge[targetKey];
    if (edge["relationType"] === relation.key && edge[anchorKey] === relation.originId && typeof target === "string") {
      targets.add(target);
    }
  }
  return targets;
}

function allowedIdsByRelations(rows: readonly J[], at: number, relations: readonly NodeListRelation[]) {
  const edges = rows
    .filter((item) => isVisible(item, at) && kindOf(item) === "edge")
    .map(bodyOf)
    .filter((edge) => edge["active"] === true);
  let allowed: Set<string> | undefined;
  for (const relation of relations) {
    const targets = relationTargets(edges, relation);
    allowed = allowed ? new Set([...allowed].filter((id) => targets.has(id))) : targets;
    if (allowed.size === 0) break;
  }
  return allowed;
}

const unwrap = (item: J) => (/^(node|edge|overlay):/.test(item.id) ? item.fact : item);

function matchesStringField(row: Row, field: NonNullable<NodeListQuery["nodeFields"]>[number]): boolean {
  const value = row[field.field];
  if (typeof value !== "string") return false;
  return field.ignoreCase
    ? value.trim().toLowerCase() === field.value.trim().toLowerCase()
    : value.trim() === field.value.trim();
}

function matchesFields(row: Row, q: NodeListQuery): boolean {
  if (q.where && !Object.entries(q.where).every(([field, value]) => Object.is(row[field], value))) return false;
  if (q.nodeFields && !q.nodeFields.every((field) => matchesStringField(row, field))) return false;
  return (
    q.arrayContains?.every(({ field, value }) => {
      const raw = row[field];
      return isGraphArray(raw) && raw.includes(value);
    }) ?? true
  );
}

function selectedRow(row: Row, q: NodeListQuery, ids?: ReadonlySet<string>): boolean {
  const id = row["id"];
  if (row["entityType"] !== q.nodeType || (ids && (typeof id !== "string" || !ids.has(id)))) return false;
  if (!matchesFields(row, q) || (q.filter && !matchNodeFilter(row, q.filter))) return false;
  return matchNodeSearch(row, q.search);
}

const visibleNode = (item: J, at: number) => isVisible(item, at) && kindOf(item) === "node";

function fallbackQueryNodes(rows: readonly J[], q: NodeListQuery, at: number): NodeListPage {
  const relIds = q.relations?.length ? allowedIdsByRelations(rows, at, q.relations) : undefined;
  if (relIds?.size === 0) return { items: [], total: 0 };
  const matched: { readonly item: J; readonly row: Row }[] = [];
  for (const item of rows) {
    if (!visibleNode(item, at)) continue;
    const row = bodyOf(item);
    if (selectedRow(row, q, relIds)) matched.push({ item, row });
  }
  matched.sort((a, b) => {
    if (q.sort) {
      const cmp = compareNodeSortValue(a.row[q.sort.field], b.row[q.sort.field]);
      if (cmp !== 0) return q.sort.direction === "desc" ? -cmp : cmp;
    }
    return compareNodeSortTieBreaker(a.item.id, b.item.id);
  });
  const page = matched.slice(q.offset, q.offset + q.limit);
  return { items: structuredClone(page.map(({ item }) => unwrap(item))), total: matched.length };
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
          isRec(row) &&
          "id" in row &&
          typeof row.id === "string" &&
          "fact" in row &&
          /^(node|edge|overlay):/.test(row.id)
            ? row["fact"]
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
