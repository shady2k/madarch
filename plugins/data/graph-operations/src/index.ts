import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph, type ApplyOutcome, type Change, type Graph, type Query, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { z } from "zod";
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
  readonly assertActive: () => void;
}

const DEFAULT_MAX_CURSORS = 1024;
const APPLY_OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);

function extractOutcome(value: unknown): ApplyOutcome | undefined {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, "outcome")) return undefined;
  const { outcome } = value as { outcome?: unknown };
  return typeof outcome === "string" && APPLY_OUTCOMES.has(outcome)
    ? Object.freeze({ outcome: outcome as ApplyOutcome["outcome"] })
    : undefined;
}

async function invokeApply(
  backend: Graph,
  scope: Scope,
  id: string,
  cs: readonly Change[],
  sig: AbortSignal,
): Promise<ApplyOutcome> {
  try {
    return extractOutcome(await backend.apply(scope, id, cs, sig)) ?? Object.freeze({ outcome: "unknown" as const });
  } catch (error) {
    return extractOutcome(error) ?? Object.freeze({ outcome: "unknown" as const });
  }
}

function checkedScope(resolveScope: (context: OperationContext) => Scope, context: OperationContext): Scope {
  const scope = resolveScope(context);
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return { graphId: scope.graphId, subject: scope.subject, revision: scope.revision };
}

function toQuery(parsed: z.infer<typeof readSchema>): Query {
  return {
    ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    ...(parsed.asOf !== undefined ? { asOf: parsed.asOf } : {}),
  };
}

function buildReadOp(runtime: OpRuntime): OperationSpec {
  return Object.freeze({
    name: "graph.read",
    description: "Read a scoped page from the bound graph",
    permission: "graph.read",
    inputSchema: readSchema,
    mode: "read" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      runtime.assertActive();
      const signal = AbortSignal.any([runtime.lifecycle, context.signal]);
      signal.throwIfAborted();
      const parsed = raw as z.infer<typeof readSchema>;
      const scope = checkedScope(runtime.resolveScope, context);
      const query = runtime.cursors.resolve(toQuery(parsed), scope);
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
      runtime.assertActive();
      const signal = AbortSignal.any([runtime.lifecycle, context.signal]);
      signal.throwIfAborted();
      const parsed = raw as z.infer<typeof applySchema>;
      const scope = checkedScope(runtime.resolveScope, context);
      signal.throwIfAborted();
      const changes: readonly Change[] = parsed.changes.map((c) => ({ kind: c.kind, value: c.value }));
      return invokeApply(runtime.backend, scope, parsed.requestId, changes, signal);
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
  const assertActive = () => {
    lifecycle.signal.throwIfAborted();
  };
  return {
    runtime: {
      backend,
      cursors,
      searchCursors,
      resolveScope: options.resolveScope,
      lifecycle: lifecycle.signal,
      assertActive,
    },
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
        runtime.assertActive();
        const signal = AbortSignal.any([runtime.lifecycle, context.signal]);
        signal.throwIfAborted();
        const scope = checkedScope(runtime.resolveScope, context);
        const page = await backend.read(scope, { includeJustifications: true }, signal);
        signal.throwIfAborted();
        if (page.cursor !== undefined) throw new Error("Incomplete graph snapshot");
        return { snapshot: snapshotOf(page.items), scope, signal };
      }, runtime.searchCursors);
      const provider: OperationProvider = Object.freeze({
        owner: "graph-operations",
        prefix: "graph",
        operations: Object.freeze([buildReadOp(runtime), buildApplyOp(runtime, applySchema), ...reads]),
      });
      ctx.provide(graphOperations, provider);
    },
  };
}
