import type { ApplyOutcome, Change, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export type RecordData = Readonly<Record<string, unknown>>;
export const isRecord = (v: unknown): v is RecordData => typeof v === "object" && v !== null && !Array.isArray(v);
export type Node = RecordData & { id: string; entityType: string };
export type Edge = RecordData & { id: string; relationType: string; fromId: string; toId: string; active: boolean };
export type Snapshot = { nodeIds: Set<string>; nodes: Map<string, Node>; edges: Map<string, Edge> };
type ScopeFn = (c: OperationContext) => Scope;
export type Access = { scope: Scope; signal: AbortSignal };
type Paging = { maxPages?: number; pageSize?: number };
export type Runtime = Paging & { graph: Graph; signal: AbortSignal; scope: ScopeFn; now: () => string };
const isNode = (r: RecordData, kind: unknown): r is Node =>
  kind === "node" && typeof r["id"] === "string" && typeof r["entityType"] === "string";
const isEdge = (r: RecordData): r is Edge =>
  ["id", "relationType", "fromId", "toId"].every((k) => typeof r[k] === "string") && typeof r["active"] === "boolean";
const setLatest = <T extends Node | Edge>(m: Map<string, T>, v: T) => {
  if (Number(v["version"] ?? 0) >= Number(m.get(v.id)?.["version"] ?? 0)) m.set(v.id, v);
};
function fold(sn: Snapshot, row: unknown): void {
  if (!isRecord(row) || !isRecord(row["value"])) return;
  const v = row["value"];
  if (row["kind"] === "node" && typeof v["id"] === "string") sn.nodeIds.add(v["id"]);
  if (isNode(v, row["kind"])) setLatest(sn.nodes, v);
  if (row["kind"] === "edge" && isEdge(v)) setLatest(sn.edges, v);
}
const emptySnap = (): Snapshot => ({ nodeIds: new Set(), nodes: new Map(), edges: new Map() });
async function readInto(sn: Snapshot, g: Graph, sc: Scope, query: Query, sig: AbortSignal) {
  sig.throwIfAborted();
  const { items, cursor } = await g.read(sc, query, sig);
  sig.throwIfAborted();
  for (const row of items) fold(sn, row);
  return cursor;
}
export async function readSnapshot(g: Graph, sc: Scope, sig: AbortSignal, max = 200, size: number | Query = 200) {
  const [sn, seen] = [emptySnap(), new Set<string>()];
  let query: Query = typeof size === "number" ? { limit: size } : size;
  for (let p = 0; p < max; p++) {
    const cursor = await readInto(sn, g, sc, query, sig);
    if (cursor === undefined) return sn;
    if (seen.has(cursor)) throw new Error("Repeated graph cursor");
    seen.add(cursor);
    query = { ...query, cursor };
  }
  throw new Error("Graph pagination limit exceeded");
}
export async function readByIds(g: Graph, sc: Scope, ids: readonly string[], sig: AbortSignal): Promise<Snapshot> {
  const [sn, uniq] = [emptySnap(), [...new Set(ids)]];
  for (let i = 0; i < uniq.length; i += 200) await readInto(sn, g, sc, { ids: uniq.slice(i, i + 200) }, sig);
  return sn;
}
export function checkAccess(rt: Pick<Runtime, "scope" | "signal">, ctx: OperationContext) {
  const signal = AbortSignal.any([ctx.signal, rt.signal]);
  signal.throwIfAborted();
  const scope = rt.scope(ctx);
  if (![scope.graphId, scope.subject, scope.revision].every(Boolean)) throw new Error("Forbidden");
  return { scope, signal };
}
export const load = async (rt: Runtime, ctx: OperationContext, filter?: string | Query) => {
  const a = checkAccess(rt, ctx);
  const [pages, size] = [rt.maxPages ?? 200, rt.pageSize ?? 200];
  const base = typeof filter === "string" ? { nodeType: filter } : filter;
  const query = base === undefined ? size : { ...base, limit: pages * size };
  return { ...a, snapshot: await readSnapshot(rt.graph, a.scope, a.signal, base === undefined ? pages : 1, query) };
};
const unknown = Object.freeze({ outcome: "unknown" as const });
const conflictOf = (c: unknown) => (c === "version" || c === "relations" ? ({ conflict: c } as const) : {});
const isUpdate = (g: Parameters<Graph["apply"]>[4]) => g !== undefined && "patch" in g;
function normalize({ outcome, value, conflict }: ApplyOutcome, guard: Parameters<Graph["apply"]>[4]): ApplyOutcome {
  if (outcome === "rolled_back") return Object.freeze({ outcome, ...conflictOf(conflict) });
  if (outcome !== "committed") return unknown;
  if (!isUpdate(guard)) return Object.freeze({ outcome });
  if (!isRecord(value?.entity)) return unknown;
  return Object.freeze({
    outcome,
    value: Object.freeze({ entity: value.entity, ...(value.unchanged === true && { unchanged: true }) }),
  });
}
export const safeApply = async (backend: Graph, ...args: Parameters<Graph["apply"]>): Promise<ApplyOutcome> => {
  try {
    return normalize(await backend.apply(...args), args[4]);
  } catch {
    return unknown;
  }
};
export async function apply(g: Graph, a: Access, req: string, cs: readonly Change[], v: unknown) {
  a.signal.throwIfAborted();
  const { outcome } = await safeApply(g, a.scope, req, cs, a.signal);
  return outcome === "committed" ? { outcome, value: v } : { outcome };
}
