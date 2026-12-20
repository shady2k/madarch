import type { Plugin } from "@madarch/plugin-api";
import { graph, graphStorage } from "@madarch/contract-graph";
import type { Change, Graph, GraphStorage, Justification, Page, Query } from "@madarch/contract-graph";
import type { Scope, SupportChange } from "@madarch/contract-graph";
type Upsert = { readonly action: "upsert"; readonly id: string; readonly fact: unknown; readonly validFrom: string };
type GraphAction = SupportChange | Upsert;
type CursorEntry = { readonly scopeKey: string; readonly offset: number };
type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type FieldSpec = NonNullable<Query["nodeFields"]>[number];
const [SUPPORT_KEYS, REVOKE_KEYS] = [new Set(["id", "fact", "validFrom"]), new Set(["id", "revokedAt"])];
const EPOCH = "1970-01-01T00:00:00.000Z";
const rolledBack = (msg: string): Error => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const cmpKey = ([a]: [string, unknown], [b]: [string, unknown]): number => (a < b ? -1 : a > b ? 1 : 0);
const isStr = (x: unknown): x is string => typeof x === "string";
const norm = (v: string, ic?: boolean) => (ic ? v.trim().toLowerCase() : v.trim());
function canonicalize(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalize(x))).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  const ps = Object.entries(v as Record<string, unknown>);
  const s = ps.filter(([, x]) => x !== undefined).sort(cmpKey);
  return `{${s.map(([k, x]) => `${JSON.stringify(k)}:${canonicalize(x)}`).join(",")}}`;
}
function asRecord(v: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw rolledBack("Invalid justification");
  const r = v as Record<string, unknown>;
  if (allowed) for (const k of Object.keys(r)) if (!allowed.has(k)) throw rolledBack("Invalid justification");
  return r;
}
const rb = (cond: boolean, msg = "Invalid justification") => {
  if (cond) throw rolledBack(msg);
};
const reqDate = (v: unknown): string => (rb(!isStr(v) || !Number.isFinite(Date.parse(v))), v as string);
const reqId = (v: unknown): string => (rb(!isStr(v) || !v), v as string);
const up = (k: string, v: unknown): Upsert => ({
  action: "upsert",
  id: `${k}:${reqId(asRecord(v).id)}`,
  fact: { kind: k, value: v },
  validFrom: EPOCH,
});
function parseChange(c: Change): GraphAction {
  if (c.kind === "support") {
    const r = asRecord(c.value, SUPPORT_KEYS);
    if (r.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: reqId(r.id), fact: r.fact, validFrom: reqDate(r.validFrom) };
  }
  if (c.kind === "revoke") {
    const r = asRecord(c.value, REVOKE_KEYS);
    return { action: "revoke", id: reqId(r.id), revokedAt: reqDate(r.revokedAt) };
  }
  if (c.kind === "node" || c.kind === "edge") return up(c.kind, c.value);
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
  const [state, dirty] = [new Map(existing.map((e) => [e.id, e])), new Map<string, Justification>()];
  for (const c of cs) {
    const next = applyOne(state, c);
    state.set(c.id, next);
    dirty.set(c.id, next);
  }
  return [...dirty.values()];
}
const badField = (p?: FieldSpec) =>
  !p?.field || !isStr(p.field) || !isStr(p.value) || !(p.ignoreCase === undefined || typeof p.ignoreCase === "boolean");
const badFields = (fs: unknown) => fs !== undefined && (!Array.isArray(fs) || fs.some(badField));
const checkScope = (s: Scope): void => {
  rb(!s.graphId || !s.subject || !s.revision, "Invalid graph scope");
};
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
  if (!saved || saved.scopeKey !== key) throw new Error("Invalid cursor");
  return saved.offset;
}
function paginate(cs: Map<string, CursorEntry>, sc: Scope, q: Query, rows: readonly unknown[]): Page {
  if (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit <= 0)) throw new Error("Invalid limit");
  const key = JSON.stringify([sc.graphId, sc.subject, sc.revision, q.nodeType, q.edgeEndpointId, q.nodeFields]);
  const off = resolveOffset(cs, key, q.cursor);
  const end = q.limit === undefined ? rows.length : off + q.limit;
  const items = off === 0 && end >= rows.length ? rows : rows.slice(off, end);
  if (end >= rows.length) return { items };
  const token = crypto.randomUUID();
  cs.set(token, { scopeKey: key, offset: end });
  return { items, cursor: token };
}
const matchAll = (i: Justification, q: Query) => {
  const f = unwrap(i) as Fact;
  return mNode(f, q.nodeType) && mEdge(f, q.edgeEndpointId) && mFields(f, q.nodeFields);
};
function createBackend(st: GraphStorage): Graph {
  const cs = new Map<string, CursorEntry>();
  return {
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
    async read(sc, q, sig): Promise<Page> {
      sig.throwIfAborted();
      checkScope(sc);
      checkQuery(q);
      const items = await readRows(st, sc, q, sig);
      sig.throwIfAborted();
      const at = q.asOf === undefined ? Date.now() : Date.parse(q.asOf);
      const vis = items
        .filter((i) => Date.parse(i.validFrom) <= at && (i.revokedAt === undefined || Date.parse(i.revokedAt) > at))
        .filter((i) => matchAll(i, q))
        .map((i) => (q.includeJustifications ? i : unwrap(i)));
      const page = paginate(cs, sc, q, vis);
      return Object.isFrozen(items) ? structuredClone(page) : page;
    },
  };
}
export const createGraph = (): Plugin => ({
  manifest: { id: "system.graph", requires: [graphStorage.name], provides: [graph.name] },
  setup(ctx) {
    const store = ctx.get(graphStorage);
    if (!store) throw new Error("Graph storage service unavailable");
    ctx.provide(graph, createBackend(store));
  },
});
