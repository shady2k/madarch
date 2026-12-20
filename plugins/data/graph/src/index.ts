import type { Plugin } from "@madarch/plugin-api";
import { graph, graphStorage, type Graph, type GraphStorage } from "@madarch/contract-graph";
import type { Change, Justification, Page, Query, Scope, SupportChange } from "@madarch/contract-graph";
type GraphAction =
  | SupportChange
  | (Omit<Extract<SupportChange, { action: "support" }>, "action"> & { action: "upsert" });
type CursorEntry = { readonly scopeKey: string; readonly offset: number };
type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type FieldSpec = NonNullable<Query["nodeFields"]>[number];
const [SUPPORT_KEYS, REVOKE_KEYS] = [new Set(["id", "fact", "validFrom"]), new Set(["id", "revokedAt"])];
const EPOCH = "1970-01-01T00:00:00.000Z";
const rolledBack = (msg: string): Error => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const isStr = (x: unknown): x is string => typeof x === "string";
const norm = (v: string, ic?: boolean) => (ic ? v.trim().toLowerCase() : v.trim());
function canonicalize(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalize(x))).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  const fields = v as Record<string, unknown>;
  const keys = Object.keys(fields)
    .sort()
    .filter((k) => fields[k] !== undefined);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(fields[k])}`).join(",")}}`;
}
function asRecord(v: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw rolledBack("Invalid justification");
  if (allowed && Object.keys(v).some((k) => !allowed.has(k))) throw rolledBack("Invalid justification");
  return v as Record<string, unknown>;
}
function reqString(v: unknown, check: (s: string) => boolean = Boolean): string {
  if (!isStr(v) || !check(v)) throw rolledBack("Invalid justification");
  return v;
}
const reqDate = (v: unknown) => reqString(v, (s) => Number.isFinite(Date.parse(s)));
function parseChange(c: Change): GraphAction {
  if (c.kind === "support") {
    const r = asRecord(c.value, SUPPORT_KEYS);
    if (r.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: reqString(r.id), fact: r.fact, validFrom: reqDate(r.validFrom) };
  }
  if (c.kind === "revoke") {
    const r = asRecord(c.value, REVOKE_KEYS);
    return { action: "revoke", id: reqString(r.id), revokedAt: reqDate(r.revokedAt) };
  }
  if (c.kind === "node" || c.kind === "edge") {
    const id = `${c.kind}:${reqString(asRecord(c.value).id)}`;
    return { action: "upsert", id, fact: { kind: c.kind, value: c.value }, validFrom: EPOCH };
  }
  throw rolledBack("Unsupported graph change");
}
function applyOne(state: Map<string, Justification>, c: GraphAction): Justification {
  if (c.action === "support" && state.has(c.id)) throw rolledBack("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  const prev = state.get(c.id);
  if (!prev || prev.revokedAt || Date.parse(c.revokedAt) < Date.parse(prev.validFrom))
    throw rolledBack("Invalid retraction");
  return { ...prev, revokedAt: c.revokedAt };
}
function applyChanges(existing: readonly Justification[], cs: readonly GraphAction[]): Justification[] {
  const state = new Map(existing.map((e) => [e.id, e]));
  for (const c of cs) state.set(c.id, applyOne(state, c));
  return [...new Set(cs.map((c) => state.get(c.id)))].filter((row) => row !== undefined);
}
const badField = (p?: FieldSpec) =>
  !p?.field || !isStr(p.field) || !isStr(p.value) || !(p.ignoreCase === undefined || typeof p.ignoreCase === "boolean");
const badFields = (fs: unknown) => fs !== undefined && (!Array.isArray(fs) || fs.some(badField));
function checkScope({ graphId, subject, revision }: Scope): void {
  if (!(graphId && subject && revision)) throw rolledBack("Invalid graph scope");
}
const isVisible = ({ validFrom, revokedAt }: Justification, at: number) =>
  Date.parse(validFrom) <= at && (revokedAt === undefined || Date.parse(revokedAt) > at);
const unwrap = (i: Justification): unknown => (i.id.startsWith("node:") || i.id.startsWith("edge:") ? i.fact : i);
const mNode = (f: Fact, t?: string) => t === undefined || (f?.kind === "node" && f.value?.entityType === t);
const mEdge = (f: Fact, i?: string) => !i || (f?.kind === "edge" && (f.value?.fromId === i || f.value?.toId === i));
const mOne = (v: unknown, p: FieldSpec) => isStr(v) && norm(v, p.ignoreCase) === norm(p.value, p.ignoreCase);
const mFields = (f: Fact, fs?: Query["nodeFields"]) =>
  !fs || (f?.kind === "node" && fs.every((p) => mOne(f.value?.[p.field], p)));
function checkQuery(q: Query): void {
  if (q.asOf !== undefined && !Number.isFinite(Date.parse(q.asOf))) throw new Error("Invalid asOf");
  if (q.edgeEndpointId !== undefined && (!q.edgeEndpointId || !isStr(q.edgeEndpointId)))
    throw new Error("Invalid edgeEndpointId");
  if (badFields(q.nodeFields)) throw new Error("Invalid nodeFields");
}
function readByIds(st: GraphStorage, sc: Scope, ids: readonly string[], sig: AbortSignal) {
  if (!Array.isArray(ids) || ids.some((id) => !id || !isStr(id))) throw new Error("Invalid ids");
  const u = [...new Set(ids)];
  if (!u.length) return Promise.resolve([]);
  return st.getByIds ? st.getByIds(sc, u, sig) : st.read(sc, sig).then((rs) => rs.filter((i) => u.includes(i.id)));
}
function readRows(st: GraphStorage, sc: Scope, q: Query, sig: AbortSignal) {
  if (q.ids !== undefined) return readByIds(st, sc, q.ids, sig);
  if (q.edgeEndpointId !== undefined && st.readEdges) return st.readEdges(sc, q.edgeEndpointId, sig);
  if (q.nodeType !== undefined && st.readNodes) return st.readNodes(sc, q.nodeType, sig, q.nodeFields);
  return st.read(sc, sig);
}
function resolveOffset(cs: Map<string, CursorEntry>, key: string, cur?: string): number {
  if (cur === undefined) return 0;
  const saved = cs.get(cur);
  cs.delete(cur);
  if (saved?.scopeKey === key) return saved.offset;
  throw new Error("Invalid cursor");
}
function paginate(cs: Map<string, CursorEntry>, sc: Scope, q: Query, rows: readonly unknown[]): Page {
  if (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit <= 0)) throw new Error("Invalid limit");
  const key = JSON.stringify([sc.graphId, sc.subject, sc.revision, q.nodeType, q.edgeEndpointId, q.nodeFields]);
  const off = resolveOffset(cs, key, q.cursor);
  const end = q.limit === undefined ? rows.length : off + q.limit;
  const items = off === 0 && end >= rows.length ? rows : rows.slice(off, end);
  if (end >= rows.length) return { items };
  const cursor = crypto.randomUUID();
  cs.set(cursor, { scopeKey: key, offset: end });
  return { items, cursor };
}
const matchAll = (i: Justification, q: Query) => {
  const f = unwrap(i) as Fact;
  return mNode(f, q.nodeType) && mEdge(f, q.edgeEndpointId) && mFields(f, q.nodeFields);
};
function createBackend(st: GraphStorage): Graph {
  const cs = new Map<string, CursorEntry>();
  return {
    async read(sc, q, sig) {
      sig.throwIfAborted();
      checkScope(sc);
      checkQuery(q);
      const items = await readRows(st, sc, q, sig);
      sig.throwIfAborted();
      const at = q.asOf === undefined ? Date.now() : Date.parse(q.asOf);
      const vis = items.filter((i) => isVisible(i, at) && matchAll(i, q));
      const page = paginate(cs, sc, q, q.includeJustifications ? vis : vis.map(unwrap));
      return Object.isFrozen(items) ? structuredClone(page) : page;
    },
    async countNodes(sc, types, at, sig) {
      checkScope(sc);
      sig.throwIfAborted();
      const counts = await st.countNodes?.(sc, types, at, sig);
      sig.throwIfAborted();
      return counts;
    },
    async apply(sc, reqId, changes, sig) {
      checkScope(sc);
      if (!reqId) throw rolledBack("Invalid graph request");
      if (sig.aborted) return { outcome: "rolled_back" };
      const parsed = changes.map(parseChange);
      const [payload, ids] = [canonicalize(parsed), [...new Set(parsed.map((c) => c.id))]];
      return st.transaction(sc, sig, async (tx) => {
        const prior = await tx.receipt(reqId);
        if (prior !== undefined && prior !== payload) throw rolledBack("request conflict");
        if (prior !== undefined) return;
        const updated = applyChanges(ids.length > 0 ? await tx.getByIds(ids) : [], parsed);
        sig.throwIfAborted();
        if (updated.length > 0) await tx.upsert(updated);
        await tx.record(reqId, payload);
      });
    },
  };
}
export const createGraph = (): Plugin => ({
  manifest: { id: "system.graph", requires: [graphStorage.name], provides: [graph.name] },
  setup(ctx) {
    const store = ctx.get(graphStorage);
    if (store) ctx.provide(graph, createBackend(store));
    else throw new Error("Graph storage service unavailable");
  },
});
