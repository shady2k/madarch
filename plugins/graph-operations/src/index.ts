import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph } from "@madarch/contract-graph";
import type { Change, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { z } from "zod";
import { CursorStore, type CursorChange } from "./cursors.ts";

export const graphOperations: ServiceToken<OperationProvider> = { name: "graph.operations.v1" };

interface GraphOperationsOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly onAccessChange?: (listener: (change?: CursorChange) => void) => () => void;
  readonly allowedKinds?: readonly string[];
  readonly maxCursors?: number;
}

const DEFAULT_KINDS = ["node", "edge"] as const;
const DEFAULT_MAX_CURSORS = 1024;

const readSchema = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.number().int().positive().max(1000).optional(),
  })
  .strict();

function makeApplySchema(allowedKinds: readonly string[]) {
  if (!allowedKinds.length || allowedKinds.some((k) => !k.trim())) throw new Error("Invalid allowedKinds");
  const kindSet = new Set(allowedKinds);
  const changeSchema = z
    .object({
      kind: z
        .string()
        .min(1)
        .refine((k) => kindSet.has(k), "Unknown change kind"),
      value: z.unknown().refine((v) => v !== undefined, "Change value required"),
    })
    .strict();
  return z
    .object({
      requestId: z.string().min(1),
      changes: z.array(changeSchema),
    })
    .strict();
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
  };
}

function buildReadOp(
  backend: Graph,
  cursors: CursorStore,
  resolveScope: (context: OperationContext) => Scope,
): OperationSpec {
  return Object.freeze({
    name: "graph.read",
    description: "Read a scoped page from the bound graph",
    permission: "graph.read",
    inputSchema: readSchema,
    mode: "read" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      const parsed = raw as z.infer<typeof readSchema>;
      const scope = checkedScope(resolveScope, context);
      const query = cursors.resolve(toQuery(parsed), scope);
      context.signal.throwIfAborted();
      const page = await backend.read(scope, query, context.signal);
      context.signal.throwIfAborted();
      return cursors.save(page, scope, context.signal);
    },
  });
}

function buildApplyOp(
  backend: Graph,
  resolveScope: (context: OperationContext) => Scope,
  applySchema: ReturnType<typeof makeApplySchema>,
): OperationSpec {
  return Object.freeze({
    name: "graph.apply",
    description: "Apply scoped changes to the bound graph",
    permission: "graph.apply",
    inputSchema: applySchema,
    mode: "write" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      const parsed = raw as z.infer<typeof applySchema>;
      const scope = checkedScope(resolveScope, context);
      context.signal.throwIfAborted();
      const changes: readonly Change[] = parsed.changes.map((c) => ({ kind: c.kind, value: c.value }));
      await backend.apply(scope, parsed.requestId, changes, context.signal);
    },
  });
}

export function createGraphOperations(options: GraphOperationsOptions): Plugin {
  const applySchema = makeApplySchema(options.allowedKinds ?? DEFAULT_KINDS);
  const maxCursors = options.maxCursors ?? DEFAULT_MAX_CURSORS;
  return {
    manifest: { id: "graph-operations", requires: [graph.name], provides: [graphOperations.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const cursors = new CursorStore(maxCursors);
      const unlisten = options.onAccessChange?.((change) => {
        cursors.invalidate(change);
      });
      ctx.effect(() => () => {
        unlisten?.();
        cursors.stop();
      });
      const provider: OperationProvider = Object.freeze({
        owner: "graph-operations",
        prefix: "graph",
        operations: Object.freeze([
          buildReadOp(backend, cursors, options.resolveScope),
          buildApplyOp(backend, options.resolveScope, applySchema),
        ]),
      });
      ctx.provide(graphOperations, provider);
    },
  };
}
