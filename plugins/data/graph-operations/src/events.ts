import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import { operationRegistry, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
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
type Group = { readonly owner: string; readonly operations: readonly OperationSpec[] };
export type TranslationHost = { ownerOperations: (g: Graph, p: readonly string[]) => readonly Group[] };
const eventsManifest = (optional: Plugin["manifest"]["requires"]): Plugin["manifest"] => ({
  version: "0.1.0",
  id: "events-operations",
  requires: [graph, operationRegistry],
  optional,
  provides: [],
});
export const createEventsOperationsPlugin = (
  resolveScope: (c: OperationContext) => Scope,
  translation?: ServiceToken<TranslationHost>,
  ownerPrefixes: readonly string[] = [],
): Plugin => {
  const optional = translation ? [translation] : [];
  return {
    manifest: eventsManifest(optional),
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
      const meta = {
        name: "events.list",
        description: "List workspace events",
        permission: "graph.read",
        locales: { en: { title: "List events" }, ru: { title: "Список событий" } },
      };
      const op = Object.freeze({ ...meta, mode: "read" as const, inputSchema: schema, handler });
      const provider = Object.freeze({ owner: "events-operations", prefix: "events", operations: Object.freeze([op]) });
      const off = reg.register(provider, { owner: "events-operations", prefix: "events" });
      const host = translation ? ctx.get(translation) : undefined;
      for (const { owner, operations } of host?.ownerOperations(backend, ownerPrefixes) ?? []) {
        ctx.effect(() => reg.register({ owner, prefix: owner, operations: [...operations] }, { owner, prefix: owner }));
      }
      ctx.effect(() => () => {
        life.abort(new Error("Events operations stopped"));
        off();
      });
    },
  };
};
