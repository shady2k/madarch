import { graph, graphValue, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import type { ApplyOutcome, Change, Graph, Page, Query, Scope } from "../packages/contracts/graph/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

interface StoredRecord {
  readonly kind: string;
  readonly value: GraphValue;
}

interface CursorEntry {
  readonly scopeKey: string;
  readonly offset: number;
}

interface GraphState {
  readonly graphs: Map<string, Map<string, StoredRecord>>;
  readonly receipts: Map<string, ApplyOutcome>;
  readonly cursors: Map<string, CursorEntry>;
  nextOutcome: "committed" | "rolled_back" | "unknown";
  applyHook: (() => void) | undefined;
  applies: number;
}

function recordKey(change: Change): string {
  if (typeof change.value === "object" && change.value !== null && "id" in change.value) {
    const id = change.value.id;
    if (typeof id === "string") return `${change.kind}:${id}`;
  }
  return `${change.kind}:${crypto.randomUUID()}`;
}

function assertScope(scope: Scope): void {
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
}

function cursorScope(scope: Scope): string {
  return `${scope.graphId}|${scope.subject}|${scope.revision}`;
}

function writeAll(state: GraphState, graphId: string, changes: readonly Change[]): void {
  let target = state.graphs.get(graphId);
  if (!target) {
    target = new Map<string, StoredRecord>();
    state.graphs.set(graphId, target);
  }
  for (const change of changes)
    target.set(recordKey(change), { kind: change.kind, value: graphValue.parse(change.value) });
}

function applyChanges(
  state: GraphState,
  scope: Scope,
  requestId: string,
  changes: readonly Change[],
  signal: AbortSignal,
): Promise<ApplyOutcome> {
  assertScope(scope);
  const rKey = `${scope.graphId}:${requestId}`;
  const prior = state.receipts.get(rKey);
  if (prior) return Promise.resolve(prior);
  if (signal.aborted) return Promise.resolve({ outcome: "rolled_back" as const });
  state.applies += 1;
  const mode = state.nextOutcome;
  state.nextOutcome = "committed";
  if (mode === "committed" || mode === "unknown") writeAll(state, scope.graphId, changes);
  state.applyHook?.();
  const result: ApplyOutcome = { outcome: mode };
  state.receipts.set(rKey, result);
  return Promise.resolve(result);
}

function resolveOffset(state: GraphState, scopeKey: string, cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const saved = state.cursors.get(cursor);
  state.cursors.delete(cursor);
  if (!saved || saved.scopeKey !== scopeKey) throw new Error("Invalid cursor");
  return saved.offset;
}

function readPage(state: GraphState, scope: Scope, query: Query, signal: AbortSignal): Promise<Page> {
  assertScope(scope);
  signal.throwIfAborted();
  const sk = cursorScope(scope);
  const offset = resolveOffset(state, sk, query.cursor);
  const records = state.graphs.get(scope.graphId);
  const rows = query.ids
    ? query.ids.flatMap((id) => {
        const row = records?.get(id);
        return row ? [row] : [];
      })
    : [...(records?.values() ?? [])];
  const limit = query.limit ?? 100;
  const items = rows.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  if (nextOffset >= rows.length) return Promise.resolve({ items });
  const token = crypto.randomUUID();
  state.cursors.set(token, { scopeKey: sk, offset: nextOffset });
  return Promise.resolve({ items, cursor: token });
}

export function createMemoryGraph(causeGraph?: string) {
  const state: GraphState = {
    graphs: new Map(),
    receipts: new Map(),
    cursors: new Map(),
    nextOutcome: "committed",
    applyHook: undefined,
    applies: 0,
  };
  if (causeGraph)
    writeAll(state, causeGraph, [{ kind: "node", value: { id: "fixture-cause", entityType: "requirement" } }]);
  const backend: Graph = {
    apply: (scope, requestId, changes, signal) => applyChanges(state, scope, requestId, changes, signal),
    read: (scope, query, signal) => readPage(state, scope, query, signal),
  };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "memory-graph", requires: [], provides: [graph] },
    setup(ctx) {
      ctx.provide(graph, backend);
    },
  };
  return {
    plugin,
    setNextOutcome(outcome: "committed" | "rolled_back" | "unknown") {
      state.nextOutcome = outcome;
    },
    setApplyHook(hook: (() => void) | undefined) {
      state.applyHook = hook;
    },
    applyCount: () => state.applies,
  };
}

export function createTestHost(
  principalId: string,
  workspaceId: string,
  permissions: readonly string[],
  revision = "r1",
) {
  let state = { principalId, workspaceId, permissions: [...permissions], revision };
  const listeners = new Set<() => void>();
  const abort = new AbortController();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const current = () => ({
    principal: { id: state.principalId },
    workspaceId: state.workspaceId,
    revision: state.revision,
    permissions: state.permissions,
    opaque: undefined,
    signal: abort.signal,
  });
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const set = (p: string, w: string, perms: readonly string[], rev?: string) => {
    state = { principalId: p, workspaceId: w, permissions: [...perms], revision: rev ?? `${state.revision}+` };
    notify();
  };
  const revokeAll = () => {
    state = { ...state, permissions: [], revision: `${state.revision}-revoked` };
    notify();
  };
  return { current, subscribe, set, revokeAll };
}
