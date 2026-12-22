import type { Plugin } from "@madarch/plugin-api";
import { graph, type Scope } from "@madarch/contract-graph";
import { operationRegistry, type OperationContext } from "@madarch/contract-operations";
import { z } from "zod";
const opt = z.string().min(1).optional();
const okCur = (v: string) => /^\d{1,19}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const okSince = (v: string) => Number.isFinite(Date.parse(v));
const schema = z
  .object({
    topic: opt,
    entityType: opt,
    entityId: opt,
    search: z.string().max(200).optional(),
    since: z.iso.datetime({ offset: true }).refine(okSince).optional(),
    cursor: z.string().refine(okCur).optional(),
    limit: z.number().int().positive().max(200).optional(),
  })
  .strict();
export const createEventsOperationsPlugin = (resolveScope: (c: OperationContext) => Scope): Plugin => ({
  manifest: { id: "events-operations", requires: [graph.name, operationRegistry.name], provides: [] },
  setup(ctx) {
    const [backend, reg] = [ctx.get(graph), ctx.get(operationRegistry)];
    if (!backend || !reg) throw new Error("Missing graph or operation registry");
    const life = new AbortController();
    const handler = (raw: unknown, context: OperationContext) => {
      const sig = AbortSignal.any([life.signal, context.signal]);
      sig.throwIfAborted();
      const sc = resolveScope(context);
      if (!sc.graphId || !sc.subject || !sc.revision) throw new Error("Forbidden");
      return backend.listEvents?.(sc, raw as z.infer<typeof schema>, sig) ?? Promise.resolve({ items: [] });
    };
    const meta = { name: "events.list", description: "List workspace events", permission: "graph.read" };
    const op = Object.freeze({ ...meta, mode: "read" as const, inputSchema: schema, handler });
    const provider = Object.freeze({ owner: "events-operations", prefix: "events", operations: Object.freeze([op]) });
    const off = reg.register(provider, { owner: "events-operations", prefix: "events" });
    ctx.effect(() => () => {
      life.abort(new Error("Events operations stopped"));
      off();
    });
  },
});
