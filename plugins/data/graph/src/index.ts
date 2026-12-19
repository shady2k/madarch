import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { graph } from "@madarch/contract-graph";
import type { Change, Graph, GraphStorage, Justification, Page, Scope, SupportChange } from "@madarch/contract-graph";

const SUPPORT_KEYS = new Set(["id", "fact", "validFrom"]);
const REVOKE_KEYS = new Set(["id", "revokedAt"]);

const rolledBack = (message: string): Error => Object.assign(new Error(message), { outcome: "rolled_back" as const });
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

function asRecord(value: unknown, allowed: ReadonlySet<string>): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw rolledBack("Invalid justification");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) if (!allowed.has(key)) throw rolledBack("Invalid justification");
  return record;
}

function requireDate(value: unknown): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw rolledBack("Invalid justification");
  return value;
}

function requireId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw rolledBack("Invalid justification");
  return value;
}

function parseChange(change: Change): SupportChange {
  if (change.kind === "support") {
    const record = asRecord(change.value, SUPPORT_KEYS);
    if (record.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: requireId(record.id), fact: record.fact, validFrom: requireDate(record.validFrom) };
  }
  if (change.kind === "revoke") {
    const record = asRecord(change.value, REVOKE_KEYS);
    return { action: "revoke", id: requireId(record.id), revokedAt: requireDate(record.revokedAt) };
  }
  throw rolledBack("Unsupported graph change");
}

function applyChanges(existing: readonly Justification[], changes: readonly SupportChange[]): Justification[] {
  const state = new Map(existing.map((entry) => [entry.id, entry]));
  const dirty = new Map<string, Justification>();
  for (const change of changes) {
    if (change.action === "support") {
      if (state.has(change.id)) throw rolledBack("Support already exists");
      const next: Justification = { id: change.id, fact: change.fact, validFrom: change.validFrom };
      state.set(change.id, next);
      dirty.set(change.id, next);
    } else {
      const prev = state.get(change.id);
      if (!prev || prev.revokedAt || Date.parse(change.revokedAt) < Date.parse(prev.validFrom))
        throw rolledBack("Invalid retraction");
      const next: Justification = { ...prev, revokedAt: change.revokedAt };
      state.set(change.id, next);
      dirty.set(change.id, next);
    }
  }
  return [...dirty.values()];
}

function validateScope(scope: Scope): void {
  if (!scope.graphId || !scope.subject || !scope.revision) throw rolledBack("Invalid graph scope");
}

function createBackend(storage: GraphStorage): Graph {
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
        const existing = ids.length > 0 ? await tx.getByIds(ids) : [];
        const updated = applyChanges(existing, parsed);
        signal.throwIfAborted();
        if (updated.length > 0) await tx.upsert(updated);
        await tx.record(requestId, payload);
      });
    },
    async read(scope, query, signal): Promise<Page> {
      signal.throwIfAborted();
      validateScope(scope);
      if (query.asOf !== undefined && !Number.isFinite(Date.parse(query.asOf))) throw new Error("Invalid asOf");
      if (query.cursor !== undefined || query.limit !== undefined) throw new Error("Pagination is not supported");
      const items = await storage.read(scope, signal);
      signal.throwIfAborted();
      const at = query.asOf === undefined ? Date.now() : Date.parse(query.asOf);
      return {
        items: items.filter(
          (item) =>
            Date.parse(item.validFrom) <= at && (item.revokedAt === undefined || Date.parse(item.revokedAt) > at),
        ),
      };
    },
  };
}

type GraphStorageSource =
  | GraphStorage
  | {
      readonly requires: readonly string[];
      open(ctx: PluginContext): Promise<GraphStorage>;
    };

export function createGraph(source: GraphStorageSource): Plugin {
  if ("open" in source) {
    return {
      manifest: { id: "system.graph", requires: [...source.requires], provides: [graph.name] },
      async setup(ctx) {
        ctx.provide(graph, createBackend(await source.open(ctx)));
      },
    };
  }
  return {
    manifest: { id: "system.graph", requires: [], provides: [graph.name] },
    setup(ctx) {
      ctx.provide(graph, createBackend(source));
    },
  };
}
