import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import { operationRegistry, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
import { z } from "zod";
const opt = z.string().min(1).optional();
const okCur = (v: string) => /^\d{1,19}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const okSince = (v: string) => Number.isFinite(Date.parse(v));
const schema = z
  .object({
    id: opt,
    technical: z.boolean().optional(),
    topic: opt,
    entityType: opt,
    entityId: opt,
    search: z.string().max(200).optional(),
    since: z.iso.datetime({ offset: true }).refine(okSince).optional(),
    cursor: z.string().refine(okCur).optional(),
    limit: z.number().int().positive().max(200).optional(),
  })
  .strict();
type Query = z.infer<typeof schema>;
type Load = NonNullable<Graph["listEvents"]>;
type EventPage = Awaited<ReturnType<Load>>;
function causeLookup(page: EventPage, load: (id: string) => Promise<EventPage>) {
  const causes = new Map(page.items.map((event) => [event.id, Promise.resolve(true)]));
  return (id: string) => {
    const known = causes.get(id);
    if (known) return known;
    const result = load(id).then(({ items }) => items.some((item) => item.id === id));
    causes.set(id, result);
    return result;
  };
}
async function projectEvent(
  { audit, ...row }: EventPage["items"][number],
  visible: (id: string) => Promise<boolean>,
  detail: boolean,
) {
  if (!audit) return row;
  const { actor, via, runId, causedBy, effectivePrincipal } = audit;
  return {
    ...row,
    audit: {
      actor,
      via,
      ...(runId && { runId }),
      ...(causedBy && (await visible(causedBy.eventId)) && { causedBy }),
      ...(detail && { effectivePrincipal }),
    },
  };
}
function eventHandler(backend: Graph, resolve: (c: OperationContext) => Scope, life: AbortSignal) {
  return async (raw: unknown, context: OperationContext) => {
    const sig = AbortSignal.any([life, context.signal]);
    sig.throwIfAborted();
    const sc = resolve(context);
    if (!sc.graphId || !sc.subject || !sc.revision) throw new Error("Forbidden");
    const { technical, ...query } = raw as Query;
    const load = backend.listEvents?.bind(backend);
    if (!load) return { items: [] };
    const page = await load(sc, query, sig);
    const visible = causeLookup(page, (id) => load(sc, { id, limit: 1 }, sig));
    const detail = technical === true && context.can?.("events.audit.read") === true;
    return { ...page, items: await Promise.all(page.items.map((event) => projectEvent(event, visible, detail))) };
  };
}
type Group = { readonly owner: string; readonly operations: readonly OperationSpec[] };
export type TranslationHost = { ownerOperations: (g: Graph, p: readonly string[]) => readonly Group[] };
export const createEventsOperationsPlugin = (
  resolveScope: (c: OperationContext) => Scope,
  translation?: ServiceToken<TranslationHost>,
  ownerPrefixes: readonly string[] = [],
): Plugin => {
  const optional = translation ? [translation.name] : [];
  return {
    manifest: { id: "events-operations", requires: [graph.name, operationRegistry.name], optional, provides: [] },
    setup(ctx) {
      const [backend, reg] = [ctx.get(graph), ctx.get(operationRegistry)];
      if (!backend || !reg) throw new Error("Missing graph or operation registry");
      const life = new AbortController();
      const handler = eventHandler(backend, resolveScope, life.signal);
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
