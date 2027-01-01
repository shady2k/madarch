import {
  graphBatchItems,
  type ApplyOutcome,
  type Change,
  type Graph,
  type NodeListQuery,
  type Query,
  type Scope,
} from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
import type { IdPrefixOverrides } from "./id-prefix.ts";
export type RecordData = Readonly<Record<string, unknown>>;
export const isRecord = (v: unknown): v is RecordData => typeof v === "object" && v !== null && !Array.isArray(v);
export type Node = RecordData & { id: string; entityType: string };
export type Edge = RecordData & { id: string; relationType: string; fromId: string; toId: string; active: boolean };
export type Snapshot = { nodeIds: Set<string>; nodes: Map<string, Node>; edges: Map<string, Edge> };
type Q = number | Query;
type ScopeFn = (c: OperationContext) => Scope;
export type Access = { scope: Scope; signal: AbortSignal };
type Paging = { maxPages?: number; pageSize?: number };
export type Runtime = Paging & {
  graph: Graph;
  signal: AbortSignal;
  scope: ScopeFn;
  now: () => string;
  idPrefixes?: IdPrefixOverrides;
};
const isNode = (r: RecordData): r is Node => typeof r["id"] === "string" && typeof r["entityType"] === "string";
const isEdge = (r: RecordData): r is Edge =>
  ["id", "relationType", "fromId", "toId"].every((k) => typeof r[k] === "string") && typeof r["active"] === "boolean";
const setLatest = <T extends Node | Edge>(m: Map<string, T>, v: T) =>
  Number(v["version"] ?? 0) >= Number(m.get(v.id)?.["version"] ?? 0) && m.set(v.id, v);
export function fold(sn: Snapshot, row: Change | RecordData): void {
  if (!isRecord(row["value"])) return;
  const v = row["value"];
  if (row["kind"] === "node" && isNode(v)) void (sn.nodeIds.add(v.id), setLatest(sn.nodes, v));
  if (row["kind"] === "edge" && isEdge(v)) setLatest(sn.edges, v);
}
export function batchSnapshot(rows: readonly import("@madarch/contract-graph").Justification[]): Snapshot {
  const sn = emptySnap();
  for (const { fact } of rows) if (isRecord(fact)) fold(sn, fact);
  return sn;
}
const emptySnap = (): Snapshot => ({ nodeIds: new Set(), nodes: new Map(), edges: new Map() });
async function readInto(sn: Snapshot, g: Graph, sc: Scope, query: Query, sig: AbortSignal) {
  const { items, cursor } = await g.read(sc, query, (sig.throwIfAborted(), sig));
  for (const row of (sig.throwIfAborted(), items)) if (isRecord(row)) fold(sn, row);
  return cursor;
}
const filterSnap = async (
  sn: Snapshot,
  g: Graph,
  sc: Scope,
  s: AbortSignal,
  a?: readonly string[],
  keepPeers = false,
) => {
  if (!a || a.includes("*")) return sn;
  const mapped = [...sn.edges.values()].flatMap((e) => [`node:${e.fromId}`, `node:${e.toId}`]);
  const got = await readByIds(g, sc, mapped, s);
  const pool = keepPeers ? [...got.nodes, ...sn.nodes] : [...sn.nodes];
  const ids = new Set([...sn.nodes, ...got.nodes].filter(([, n]) => a.includes(n.entityType)).map(([id]) => id));
  sn.edges = new Map([...sn.edges].filter(([, e]) => [e.fromId, e.toId].every((x) => ids.has(x))));
  sn.nodeIds = new Set((sn.nodes = new Map(pool.filter(([id]) => ids.has(id)))).keys());
  return sn;
};
export async function readSnapshot(g: Graph, c: Scope, s: AbortSignal, m = 200, q: Q = 200, a?: readonly string[]) {
  const keepPeers = typeof q === "object" && typeof q.edgeEndpointId === "string";
  const [sn, seen] = [emptySnap(), new Set<string>()];
  for (let p = 0, query: Query = typeof q === "number" ? { limit: q } : q; p < m; p++) {
    const cursor = await readInto(sn, g, c, query, s);
    if (cursor === undefined) return filterSnap(sn, g, c, s, a, keepPeers);
    if (seen.has(cursor)) throw new Error("Repeated graph cursor");
    query = (seen.add(cursor), { ...query, cursor });
  }
  throw new Error("Graph pagination limit exceeded");
}
export async function readNodePage<T = Node>(
  graph: Graph,
  access: Access,
  query: NodeListQuery,
  map?: (node: Node) => T,
): Promise<{ items: T[]; total: number }> {
  if (!graph.queryNodes) {
    throw new Error("Graph backend does not support paginated queryNodes");
  }
  const page = await graph.queryNodes(access.scope, query, access.signal);
  access.signal.throwIfAborted();
  const items: T[] = [];
  for (const row of page.items) {
    if (!isRecord(row) || !isRecord(row["value"])) continue;
    const v = row["value"];
    if (row["kind"] !== "node" || !isNode(v)) continue;
    items.push(map ? map(v) : (v as T));
  }
  return { items, total: page.total };
}
// Offset clients require an exact total and locale-aware ordering. Keep only the
// requested prefix while visiting graph pages; never build an entity snapshot.
export async function readOrderedList<T extends { id: string }>(
  graph: Graph,
  access: Access,
  query: Query,
  maxPages: number,
  page: { offset: number; limit: number },
  select: (node: Node) => T | undefined,
) {
  let items: T[] = [];
  let total = 0;
  const end = page.offset + page.limit;
  for (let index = 0; index < maxPages; index++) {
    const batch = emptySnap();
    const cursor = await readInto(batch, graph, access.scope, query, access.signal);
    for (const node of batch.nodes.values()) {
      const item = select(node);
      if (!item) continue;
      items.push(item);
      total++;
    }
    items = items.sort((a, b) => a.id.localeCompare(b.id)).slice(0, end);
    if (cursor === undefined) return { items: items.slice(page.offset), total };
    if (cursor === query.cursor) throw new Error("Repeated graph cursor");
    query = { ...query, cursor };
  }
  throw new Error("Graph pagination limit exceeded");
}
export async function readByIds(g: Graph, sc: Scope, ids: readonly string[], sig: AbortSignal): Promise<Snapshot> {
  const [sn, uniq] = [emptySnap(), [...new Set(ids)]];
  for (let i = 0; i < uniq.length; i += 200)
    await readInto(sn, g, sc, { ids: uniq.slice(i, i + 200), limit: 200 }, sig);
  return sn;
}
export function checkAccess(rt: Pick<Runtime, "scope" | "signal">, ctx: OperationContext) {
  const signal = AbortSignal.any([ctx.signal, rt.signal]);
  const scope = (signal.throwIfAborted(), rt.scope(ctx));
  if (![scope.graphId, scope.subject, scope.revision].every(Boolean)) throw new Error("Forbidden");
  return { scope, signal };
}
export const load = async (rt: Runtime, ctx: OperationContext, filter?: string | Query) => {
  const a = checkAccess(rt, ctx),
    [pages, size] = [rt.maxPages ?? 200, rt.pageSize ?? 200];
  const base = typeof filter === "string" ? { nodeType: filter } : filter;
  const query = base === undefined ? size : { limit: size, ...base };
  const snapshot = await readSnapshot(rt.graph, a.scope, a.signal, pages, query, ctx.principal.types);
  return { ...a, snapshot };
};
const unknown = Object.freeze({ outcome: "unknown" as const });
type Receipt = Omit<ApplyOutcome, "value"> & { value?: ApplyOutcome["value"] & { changedCount?: number } };
function chunkReceipt(items: NonNullable<ApplyOutcome["value"]>["entity"]): Receipt {
  const parsed = graphBatchItems.safeParse(items);
  if (!parsed.success) return unknown;
  const changedCount = parsed.data.filter((item) => item.changed).length;
  return { outcome: "committed", value: { entity: parsed.data, changedCount } };
}
function singleReceipt(value: ApplyOutcome["value"], update: boolean): Receipt {
  const outcome = "committed" as const;
  if (!update) return Object.freeze({ outcome });
  if (!isRecord(value?.entity)) return unknown;
  const v = { entity: value.entity, ...(value.unchanged === true && { unchanged: true as const }) };
  return Object.freeze({ outcome, value: Object.freeze(v) });
}
export function decodeApplyReceipt(
  { outcome, conflict: c, value, gaps, reason }: Omit<ApplyOutcome, "outcome"> & { outcome: string },
  update: boolean,
  chunk: boolean,
): Receipt {
  if (outcome === "rolled_back")
    return Object.freeze({
      outcome,
      ...(/^[vr]/.test(c as string) && { conflict: c }),
      ...(reason && { reason }),
      ...(gaps && { gaps }),
    });
  if (outcome !== "committed") return unknown;
  return chunk ? chunkReceipt(value?.entity) : singleReceipt(value, update);
}
export const safeApply = (g: Graph, ...a: Parameters<Graph["apply"]>): Promise<Receipt> =>
  Promise.resolve()
    .then(() => g.apply(...a))
    .then((r) => decodeApplyReceipt(r, Boolean(a[4] && "patch" in a[4]), Boolean(a[5])))
    .catch(() => unknown);
export async function apply<T extends object>(g: Graph, a: Access, req: string, cs: readonly Change[], v: T) {
  const result = (a.signal.throwIfAborted(), await safeApply(g, a.scope, req, cs, a.signal));
  return result.outcome === "committed" ? { outcome: result.outcome, value: v } : result;
}
