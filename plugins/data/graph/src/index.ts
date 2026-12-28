import type { Plugin } from "@madarch/plugin-api";
import { graph, GRAPH_EVENTS, graphStorage, type Graph, type GraphStorage } from "@madarch/contract-graph";
import type { Justification as J, Page, Query, Scope } from "@madarch/contract-graph";
import { batchTranslationProgress, checkScope, listBatchTranslationTargets, write, type Fact } from "./write.ts";
import { atomicGraphStorage } from "./atomic.ts";
import { isVisible } from "./placement.ts";
type CursorEntry = { readonly scopeKey: string; readonly offset: number };
type FieldSpec = NonNullable<Query["nodeFields"]>[number];
const isStr = (x: unknown): x is string => typeof x === "string";
const nonempty = (x: unknown) => isStr(x) && x.length > 0;
const norm = (v: string, ic?: boolean) => (ic ? v.trim().toLowerCase() : v.trim());
const badField = (p?: FieldSpec) =>
  !p || !nonempty(p.field) || !isStr(p.value) || !(p.ignoreCase === undefined || typeof p.ignoreCase === "boolean");
const badFields = (fs: unknown) => fs !== undefined && (!Array.isArray(fs) || fs.some(badField));
const unwrap = (i: J): unknown => (/^(node|edge|overlay):/.test(i.id) ? i.fact : i);
function checkQuery(q: Query) {
  if (q.asOf !== undefined && !Number.isFinite(Date.parse(q.asOf))) throw new Error("Invalid asOf");
  if (q.edgeEndpointId !== undefined && !nonempty(q.edgeEndpointId)) throw new Error("Invalid edgeEndpointId");
  if (badFields(q.nodeFields)) throw new Error("Invalid nodeFields");
}
const mNode = (f: Fact, type?: string) => type === undefined || (f?.kind === "node" && f.value?.entityType === type);
const mEdge = (f: Fact, id?: string) => !id || (f?.kind === "edge" && [f.value?.fromId, f.value?.toId].includes(id));
const mOne = (v: unknown, p: FieldSpec) => isStr(v) && norm(v, p.ignoreCase) === norm(p.value, p.ignoreCase);
const mFields = (f: Fact, fs?: Query["nodeFields"]) =>
  !fs || (f?.kind === "node" && fs.every((p) => mOne(f.value?.[p.field], p)));
function readByIds(st: GraphStorage, sc: Scope, ids: readonly string[], sig: AbortSignal) {
  if (!Array.isArray(ids) || !ids.every(nonempty)) throw new Error("Invalid ids");
  const u = new Set(ids);
  if (!u.size) return Promise.resolve([]);
  return st.getByIds?.(sc, [...u], sig) ?? st.read(sc, sig).then((rs) => rs.filter((i) => u.has(i.id)));
}
function readRows(st: GraphStorage, sc: Scope, q: Query, sig: AbortSignal) {
  if (q.ids !== undefined) return readByIds(st, sc, q.ids, sig);
  if (q.edgeEndpointId !== undefined && st.readEdges) return st.readEdges(sc, q.edgeEndpointId, sig);
  if (q.nodeType !== undefined && st.readNodes) return st.readNodes(sc, q.nodeType, sig, q.nodeFields);
  return st.read(sc, sig);
}
function offset(cs: Map<string, CursorEntry>, key: string, cur?: string) {
  const saved = cur === undefined ? undefined : cs.get(cur);
  if (cur !== undefined) cs.delete(cur);
  if (cur !== undefined && saved?.scopeKey !== key) throw new Error("Invalid cursor");
  return saved?.offset ?? 0;
}
function paginate(cs: Map<string, CursorEntry>, sc: Scope, q: Query, rows: readonly unknown[]): Page {
  if (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit <= 0)) throw new Error("Invalid limit");
  const key = JSON.stringify([sc.graphId, sc.subject, sc.revision, q.nodeType, q.edgeEndpointId, q.nodeFields]);
  const start = offset(cs, key, q.cursor);
  const end = q.limit === undefined ? rows.length : start + q.limit;
  if (end >= rows.length) return { items: rows.slice(start) };
  const cursor = crypto.randomUUID();
  cs.set(cursor, { scopeKey: key, offset: end });
  return { cursor, items: rows.slice(start, end) };
}
const matchAll = (f: Fact, q: Query) =>
  f?.kind !== "overlay" && mNode(f, q.nodeType) && mEdge(f, q.edgeEndpointId) && mFields(f, q.nodeFields);
const bare = (q: Query) => q.nodeType === undefined && q.edgeEndpointId === undefined && q.nodeFields === undefined;
const matchOverlay = (i: J, q: Query) => (i.fact as Fact)?.kind === "overlay" && q.ids?.includes(i.id) && bare(q);
function runScoped<T>(sc: Scope, sig: AbortSignal, fn: () => Promise<T>): Promise<T> {
  checkScope(sc);
  sig.throwIfAborted();
  return fn().then((out) => (sig.throwIfAborted(), out));
}
function createBackend(storage: GraphStorage, allows: Parameters<typeof write>[1]): Graph {
  const cs = new Map<string, CursorEntry>();
  const { atomic, storage: st, inAtomic } = atomicGraphStorage(storage);
  return {
    atomic,
    async read(sc, q, sig) {
      checkQuery(q);
      const items = await runScoped(sc, sig, () => readRows(st, sc, q, sig));
      const at = q.asOf === undefined ? Date.now() : Date.parse(q.asOf);
      const vis = items.filter((i) => isVisible(i, at) && (matchOverlay(i, q) || matchAll(unwrap(i) as Fact, q)));
      const page = paginate(cs, sc, q, q.includeJustifications ? vis : vis.map(unwrap));
      return Object.isFrozen(items) ? structuredClone(page) : page;
    },
    countNodes: (sc, types, at, sig) => runScoped(sc, sig, () => Promise.resolve(st.countNodes?.(sc, types, at, sig))),
    countNodesWithRevision: (sc, types, at, sig) =>
      runScoped(sc, sig, () => Promise.resolve(st.countNodesWithRevision?.(sc, types, at, sig))),
    listEvents: (sc, q, sig) => runScoped(sc, sig, async () => (await st.listEvents?.(sc, q, sig)) ?? { items: [] }),
    ...batchTranslationProgress(storage),
    listBatchTranslationTargets: listBatchTranslationTargets(storage),
    apply: write(st, allows, inAtomic),
  };
}
export const createGraph = (allows?: Parameters<typeof write>[1]): Plugin => ({
  manifest: {
    version: "0.1.0",
    id: "system.graph",
    requires: [graphStorage],
    provides: [{ ...graph, extensions: GRAPH_EVENTS }],
  },
  setup(ctx) {
    const store = ctx.get(graphStorage);
    if (store) ctx.provide(graph, createBackend(store, allows));
    else throw new Error("Graph storage service unavailable");
  },
});
