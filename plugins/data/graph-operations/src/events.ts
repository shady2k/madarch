import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import { operationRegistry, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
import { z } from "zod";
import { eventsListSchema } from "./graph-operations.operation-schemas.ts";
const isoOffset = z.iso.datetime({ offset: true });
const okCur = (v: string) => /^\d{1,19}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const okSince = (v: string) => isoOffset.safeParse(v).success && Number.isFinite(Date.parse(v));
type EventsListInput = {
  topic?: string;
  entityType?: string;
  entityId?: string;
  search?: string;
  since?: string;
  cursor?: string;
  limit?: number;
};
function validateEventsList(raw: unknown): boolean {
  const input = raw as EventsListInput;
  if (input.since !== undefined && !okSince(input.since)) return false;
  if (input.cursor !== undefined && !okCur(input.cursor)) return false;
  return true;
}
type Group = { readonly owner: string; readonly operations: readonly OperationSpec[] };
export type TranslationHost = { ownerOperations: (g: Graph, p: readonly string[]) => readonly Group[] };
const eventsManifest = (optional: Plugin["manifest"]["requires"]): Plugin["manifest"] => ({
  version: "0.1.0",
  id: "events-operations",
  requires: [graph, operationRegistry],
  optional,
  provides: [],
});
const EVENTS_META = {
  name: "events.list",
  description: "List workspace events",
  permission: "graph.read",
  locales: { en: { title: "List events" }, ru: { title: "Список событий" } },
};
function makeEventsOp(handler: OperationSpec["handler"]) {
  const op = Object.freeze({
    ...EVENTS_META,
    mode: "read" as const,
    inputSchema: eventsListSchema,
    validate: validateEventsList,
    handler,
  });
  return Object.freeze({ owner: "events-operations", prefix: "events", operations: Object.freeze([op]) });
}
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
        return backend.listEvents?.(sc, raw as EventsListInput, sig) ?? Promise.resolve({ items: [] });
      };
      const off = reg.register(makeEventsOp(handler), { owner: "events-operations", prefix: "events" });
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
