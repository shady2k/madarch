import type { Plugin } from "@madarch/plugin-api";
import { graph } from "@madarch/contract-graph";
import type { ApplyOutcome, Change, Graph, Justification, Page, Scope, SupportChange } from "@madarch/contract-graph";

/** A transaction serializes access to one graph and commits state and receipts together. */
export interface GraphTransaction {
  load(): Promise<readonly Justification[]>;
  save(items: readonly Justification[]): Promise<void>;
  receipt(requestId: string): Promise<string | undefined>;
  record(requestId: string, payload: string): Promise<void>;
}
/** Each graphId has serializable transactions. State and request receipts commit atomically;
 * failed work and cancellation before commit roll back. A lost commit confirmation returns unknown.
 * A read is isolated to the supplied scope and observes only committed data. */
export interface GraphStorage {
  transaction(scope: Scope, signal: AbortSignal, work: (tx: GraphTransaction) => Promise<void>): Promise<ApplyOutcome>;
  read(scope: Scope, signal: AbortSignal): Promise<readonly Justification[]>;
}

/** Providers serialize transactions per graphId, and atomically persist all writes and receipts.
 * Failed or aborted work rolls back; lost commit confirmation is unknown. Reads are scoped. */
function validateDate(value: string | undefined): void {
  if (!value || !Number.isFinite(Date.parse(value))) throw new Error("Invalid justification");
}

function parseChange(change: Change): SupportChange {
  if (change.kind !== "support" && change.kind !== "revoke") throw new Error("Unsupported graph change");
  if (!change.value || typeof change.value !== "object") throw new Error("Invalid justification");
  const value = change.value as Partial<Justification>;
  if (!value.id) throw new Error("Invalid justification");
  validateDate(value.validFrom);
  if (change.kind === "support" && value.fact === undefined) throw new Error("Missing fact");
  return { action: change.kind, justification: value as Justification };
}

function applyChanges(items: readonly Justification[], changes: readonly SupportChange[]): Justification[] {
  const next = [...items];
  for (const change of changes) {
    const item = change.justification;
    const index = next.findIndex((entry) => entry.id === item.id);
    if (change.action === "support") {
      if (index !== -1) throw new Error("Support already exists");
      next.push(item);
    } else {
      const previous = next[index];
      if (!previous || previous.revokedAt || Date.parse(item.validFrom) < Date.parse(previous.validFrom))
        throw new Error("Invalid retraction");
      next[index] = { ...previous, revokedAt: item.validFrom };
    }
  }
  return next;
}

function validateScope(scope: Scope): void {
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Invalid graph scope");
}

function createBackend(storage: GraphStorage): Graph {
  return {
    async apply(scope, requestId, changes, signal) {
      validateScope(scope);
      if (!requestId) throw new Error("Invalid graph request");
      if (signal.aborted) return { outcome: "rolled_back" };
      const parsed = changes.map(parseChange);
      const payload = JSON.stringify(changes);
      return storage.transaction(scope, signal, async (tx) => {
        const prior = await tx.receipt(requestId);
        if (prior !== undefined) {
          if (prior !== payload) throw new Error("request conflict");
          return;
        }
        const next = applyChanges(await tx.load(), parsed);
        signal.throwIfAborted();
        await tx.save(next);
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

export function createGraph(storage: GraphStorage): Plugin {
  return {
    manifest: { id: "system.graph", requires: [], provides: [graph.name] },
    setup(ctx) {
      ctx.provide(graph, createBackend(storage));
    },
  };
}
