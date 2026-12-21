import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph, type ApplyOutcome, type Change, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { z } from "zod";
import { CursorStore, type CursorChange } from "./cursors.ts";
import { progressiveReads, snapshotOf } from "@madarch/graph-query";
import { DEFAULT_KINDS, makeApplySchema, readSchema } from "./schemas.ts";
export const graphOperations: ServiceToken<OperationProvider> = { name: "graph.operations", version: "1.0.0" };
interface GraphOperationsOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly onAccessChange: (listener: (change?: CursorChange) => void) => () => void;
  readonly allowedKinds?: readonly string[];
  readonly maxCursors?: number;
}
interface OpRuntime {
  readonly backend: Graph;
  readonly cursors: CursorStore;
  readonly searchCursors: CursorStore;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
}
const DEFAULT_MAX_CURSORS = 1024;
const APPLY_OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
function extractOutcome(value: unknown): ApplyOutcome {
  const o = value as Partial<ApplyOutcome> | null;
  return o?.outcome && Object.hasOwn(o, "outcome") && APPLY_OUTCOMES.has(o.outcome)
    ? Object.freeze({ outcome: o.outcome })
    : Object.freeze({ outcome: "unknown" });
}
function readAccess(rt: OpRuntime, context: OperationContext) {
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const { graphId, subject, revision } = rt.resolveScope(context);
  if (!graphId || !subject || !revision) throw new Error("Forbidden");
  return { scope: { graphId, subject, revision }, signal };
}
const isNodeFact = (item: unknown) => (item as { kind?: unknown } | null)?.kind === "node";
function countVisible(page: Awaited<ReturnType<Graph["read"]>>, types: readonly string[]) {
  if (page.cursor !== undefined) throw new Error("Incomplete graph snapshot");
  const ids = new Map(types.map((type) => [type, new Set<string>()]));
  for (const item of page.items.filter(isNodeFact)) {
    const f = item as { kind?: string; value?: { entityType?: string; id?: unknown } } | null;
    if (f?.value?.entityType && typeof f.value.id === "string") ids.get(f.value.entityType)?.add(f.value.id);
  }
  return new Map([...ids].map(([type, members]) => [type, members.size]));
}
const countsSchema = z.object({ collections: z.array(z.string().regex(/^[a-z][a-z0-9-]*\.list$/)).max(256) }).strict();
const buildCountsOp = (rt: OpRuntime): OperationSpec => ({
  name: "graph.counts",
  description: "Count visible graph nodes for readable collections",
  permission: "graph.read",
  mode: "read",
  inputSchema: countsSchema,
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const { collections } = raw as z.infer<typeof countsSchema>;
    const readable = (names: readonly string[]) =>
      (context.describeWorkspaceReads?.(names) ?? []).filter((op) => op.collection).map((op) => op.name);
    const names = readable([...new Set(collections)]);
    if (!names.length) return {};
    const types = names.map((name) => name.slice(0, -5));
    const at = Date.now();
    const totals =
      (await rt.backend.countNodes?.(scope, types, at, signal)) ??
      countVisible(await rt.backend.read(scope, { asOf: new Date(at).toISOString() }, signal), types);
    signal.throwIfAborted();
    return Object.fromEntries(readable(names).map((name) => [name, totals.get(name.slice(0, -5)) ?? 0]));
  },
});
function buildReadOp(runtime: OpRuntime): OperationSpec {
  return Object.freeze({
    name: "graph.read",
    description: "Read a scoped page from the bound graph",
    permission: "graph.read",
    inputSchema: readSchema,
    mode: "read" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      const { scope, signal } = readAccess(runtime, context);
      const { cursor, limit, asOf } = raw as z.infer<typeof readSchema>;
      const query = runtime.cursors.resolve(
        { ...(cursor && { cursor }), ...(limit && { limit }), ...(asOf && { asOf }) },
        scope,
      );
      signal.throwIfAborted();
      const page = await runtime.backend.read(scope, query, signal);
      signal.throwIfAborted();
      return runtime.cursors.save(page, scope, signal);
    },
  });
}
function buildApplyOp(runtime: OpRuntime, applySchema: ReturnType<typeof makeApplySchema>): OperationSpec {
  return Object.freeze({
    name: "graph.apply",
    description: "Apply an idempotent batch of changes to the bound graph",
    permission: "graph.apply",
    inputSchema: applySchema,
    mode: "write" as const,
    handler: async (raw: unknown, context: OperationContext): Promise<ApplyOutcome> => {
      const { scope, signal } = readAccess(runtime, context);
      const parsed = raw as z.infer<typeof applySchema>;
      signal.throwIfAborted();
      const changes: readonly Change[] = parsed.changes.map(({ kind, value }) => ({ kind, value }));
      try {
        return extractOutcome(await runtime.backend.apply(scope, parsed.requestId, changes, signal));
      } catch (error) {
        return extractOutcome(error);
      }
    },
  });
}
function wireRuntime(
  backend: Graph,
  options: GraphOperationsOptions,
  maxCursors: number,
): { runtime: OpRuntime; stop: () => void } {
  const lifecycle = new AbortController();
  const cursors = new CursorStore(maxCursors);
  const searchCursors = new CursorStore(maxCursors);
  const unlisten = options.onAccessChange((change) => {
    cursors.invalidate(change);
    searchCursors.invalidate(change);
  });
  if (typeof unlisten !== "function") throw new Error("Invalid onAccessChange unsubscribe");
  const stop = () => {
    lifecycle.abort(new Error("Graph operations stopped"));
    unlisten();
    cursors.stop();
    searchCursors.stop();
  };
  return {
    runtime: { backend, cursors, searchCursors, resolveScope: options.resolveScope, lifecycle: lifecycle.signal },
    stop,
  };
}
export function createGraphOperations(options: GraphOperationsOptions): Plugin {
  if (typeof options.onAccessChange !== "function") throw new Error("Missing onAccessChange subscription");
  const applySchema = makeApplySchema(options.allowedKinds ?? DEFAULT_KINDS);
  const maxCursors = options.maxCursors ?? DEFAULT_MAX_CURSORS;
  return {
    manifest: { id: "graph-operations", requires: [graph.name], provides: [graphOperations.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const { runtime, stop } = wireRuntime(backend, options, maxCursors);
      ctx.effect(() => stop);
      const reads = progressiveReads(async (context) => {
        const { scope, signal } = readAccess(runtime, context);
        const page = await backend.read(scope, { includeJustifications: true }, signal);
        signal.throwIfAborted();
        if (page.cursor !== undefined) throw new Error("Incomplete graph snapshot");
        return { snapshot: snapshotOf(page.items), scope, signal };
      }, runtime.searchCursors);
      const provider: OperationProvider = Object.freeze({
        owner: "graph-operations",
        prefix: "graph",
        operations: Object.freeze([
          buildReadOp(runtime),
          buildCountsOp(runtime),
          buildApplyOp(runtime, applySchema),
          ...reads,
        ]),
      });
      ctx.provide(graphOperations, provider);
    },
  };
}

export { progressiveReadToolSchemas } from "@madarch/graph-query";
