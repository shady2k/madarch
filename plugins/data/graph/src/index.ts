import type { Plugin } from "@madarch/plugin-api";
import { graph, graphStorage } from "@madarch/contract-graph";
import type {
  Change,
  Graph,
  GraphStorage,
  Justification,
  Page,
  Query,
  Scope,
  SupportChange,
} from "@madarch/contract-graph";
type GraphAction =
  | SupportChange
  | { readonly action: "upsert"; readonly id: string; readonly fact: unknown; readonly validFrom: string };
type CursorEntry = { readonly scopeKey: string; readonly offset: number };
const SUPPORT_KEYS = new Set(["id", "fact", "validFrom"]);
const REVOKE_KEYS = new Set(["id", "revokedAt"]);
const RECORD_EPOCH = "1970-01-01T00:00:00.000Z";
const rolledBack = (msg: string): Error => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const cmpKey = ([a]: [string, unknown], [b]: [string, unknown]): number => (a < b ? -1 : a > b ? 1 : 0);
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalize(v))).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const pairs = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(cmpKey)
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`);
  return `{${pairs.join(",")}}`;
}
function asRecord(value: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw rolledBack("Invalid justification");
  const record = value as Record<string, unknown>;
  if (allowed) for (const key of Object.keys(record)) if (!allowed.has(key)) throw rolledBack("Invalid justification");
  return record;
}
const requireDate = (v: unknown): string => {
  if (typeof v !== "string" || !Number.isFinite(Date.parse(v))) throw rolledBack("Invalid justification");
  return v;
};
const requireId = (v: unknown): string => {
  if (typeof v !== "string" || v.length === 0) throw rolledBack("Invalid justification");
  return v;
};
function parseChange(change: Change): GraphAction {
  if (change.kind === "support") {
    const rec = asRecord(change.value, SUPPORT_KEYS);
    if (rec.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: requireId(rec.id), fact: rec.fact, validFrom: requireDate(rec.validFrom) };
  }
  if (change.kind === "revoke") {
    const rec = asRecord(change.value, REVOKE_KEYS);
    return { action: "revoke", id: requireId(rec.id), revokedAt: requireDate(rec.revokedAt) };
  }
  if (change.kind === "node" || change.kind === "edge") {
    const id = `${change.kind}:${requireId(asRecord(change.value).id)}`;
    return { action: "upsert", id, fact: { kind: change.kind, value: change.value }, validFrom: RECORD_EPOCH };
  }
  throw rolledBack("Unsupported graph change");
}
function applyOne(state: Map<string, Justification>, change: GraphAction): Justification {
  if (change.action === "support" && state.has(change.id)) throw rolledBack("Support already exists");
  if (change.action !== "revoke") return { id: change.id, fact: change.fact, validFrom: change.validFrom };
  const prev = state.get(change.id);
  if (!prev || prev.revokedAt || Date.parse(change.revokedAt) < Date.parse(prev.validFrom))
    throw rolledBack("Invalid retraction");
  return { ...prev, revokedAt: change.revokedAt };
}
function applyChanges(existing: readonly Justification[], changes: readonly GraphAction[]): Justification[] {
  const state = new Map(existing.map((entry) => [entry.id, entry]));
  const dirty = new Map<string, Justification>();
  for (const change of changes) {
    const next = applyOne(state, change);
    state.set(change.id, next);
    dirty.set(change.id, next);
  }
  return [...dirty.values()];
}
const validateScope = (scope: Scope): void => {
  if (!scope.graphId || !scope.subject || !scope.revision) throw rolledBack("Invalid graph scope");
};
const unwrapItem = (i: Justification): unknown => (i.id.startsWith("node:") || i.id.startsWith("edge:") ? i.fact : i);
function isTypedNode(item: Justification, type: string): boolean {
  const fact = unwrapItem(item) as { kind?: unknown; value?: { entityType?: unknown } } | null;
  return fact?.kind === "node" && fact.value?.entityType === type;
}
async function readRows(st: GraphStorage, sc: Scope, { ids, nodeType }: Query, sig: AbortSignal) {
  if (ids === undefined) {
    if (nodeType !== undefined && st.readNodes) return st.readNodes(sc, nodeType, sig);
    return st.read(sc, sig);
  }
  if (!Array.isArray(ids) || ids.some((id) => !id || typeof id !== "string")) throw new Error("Invalid ids");
  const u = [...new Set(ids)];
  if (!u.length) return [];
  return st.getByIds ? st.getByIds(sc, u, sig) : (await st.read(sc, sig)).filter((i) => u.includes(i.id));
}
function resolveOffset(cursors: Map<string, CursorEntry>, scopeKey: string, cursor?: string): number {
  if (cursor === undefined) return 0;
  const saved = cursors.get(cursor);
  cursors.delete(cursor);
  if (!saved || saved.scopeKey !== scopeKey) throw new Error("Invalid cursor");
  return saved.offset;
}
function paginate(cursors: Map<string, CursorEntry>, scope: Scope, query: Query, rows: readonly unknown[]): Page {
  const { limit, cursor } = query;
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) throw new Error("Invalid limit");
  const scopeKey = JSON.stringify([scope.graphId, scope.subject, scope.revision, query.nodeType]);
  const offset = resolveOffset(cursors, scopeKey, cursor);
  const end = limit === undefined ? rows.length : offset + limit;
  const items = offset === 0 && end >= rows.length ? rows : rows.slice(offset, end);
  if (end >= rows.length) return { items };
  const token = crypto.randomUUID();
  cursors.set(token, { scopeKey, offset: end });
  return { items, cursor: token };
}
function createBackend(storage: GraphStorage): Graph {
  const cursors = new Map<string, CursorEntry>();
  return {
    async apply(scope, requestId, changes, signal) {
      validateScope(scope);
      if (!requestId) throw rolledBack("Invalid graph request");
      if (signal.aborted) return { outcome: "rolled_back" };
      const parsed = changes.map(parseChange);
      const payload = canonicalize(parsed);
      const ids = [...new Set(parsed.map((c) => c.id))];
      return storage.transaction(scope, signal, async (tx) => {
        const prior = await tx.receipt(requestId);
        if (prior !== undefined) {
          if (prior !== payload) throw rolledBack("request conflict");
          return;
        }
        const updated = applyChanges(ids.length > 0 ? await tx.getByIds(ids) : [], parsed);
        signal.throwIfAborted();
        if (updated.length > 0) await tx.upsert(updated);
        await tx.record(requestId, payload);
      });
    },
    async read(scope, query, signal): Promise<Page> {
      signal.throwIfAborted();
      validateScope(scope);
      if (query.asOf !== undefined && !Number.isFinite(Date.parse(query.asOf))) throw new Error("Invalid asOf");
      const items = await readRows(storage, scope, query, signal);
      signal.throwIfAborted();
      const at = query.asOf === undefined ? Date.now() : Date.parse(query.asOf);
      const visible = items
        .filter((i) => Date.parse(i.validFrom) <= at && (i.revokedAt === undefined || Date.parse(i.revokedAt) > at))
        .filter((i) => query.nodeType === undefined || isTypedNode(i, query.nodeType))
        .map((item) => (query.includeJustifications ? item : unwrapItem(item)));
      const page = paginate(cursors, scope, query, visible);
      return Object.isFrozen(items) ? structuredClone(page) : page;
    },
  };
}
export function createGraph(): Plugin {
  return {
    manifest: { id: "system.graph", requires: [graphStorage.name], provides: [graph.name] },
    setup(ctx) {
      const store = ctx.get(graphStorage);
      if (!store) throw new Error("Graph storage service unavailable");
      ctx.provide(graph, createBackend(store));
    },
  };
}
