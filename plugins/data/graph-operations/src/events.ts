import { snapshotOf } from "@madarch/graph-query";
import { DEFAULT_TRACE_SPAN_LIMIT, TraceBuffer } from "./trace-buffer.ts";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { eventRelation, graph, type Graph, type Scope } from "@madarch/contract-graph";
import {
  entityTypesForRead,
  operationRegistry,
  type OperationContext,
  type OperationSpec,
} from "@madarch/contract-operations";
import { z } from "zod";
import { eventsCatalogSchema, eventsListSchema, eventsTraceSchema } from "./graph-operations.operation-schemas.ts";
const isoOffset = z.iso.datetime({ offset: true });
const okCur = (v: string) => /^\d{1,19}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const okSnapshot = (v: string) => /^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(v);
const okSince = (v: string) => isoOffset.safeParse(v).success && Number.isFinite(Date.parse(v));
type Load = NonNullable<Graph["listEvents"]>;
type EventsListInput = Parameters<Load>[1] & { technical?: boolean };
function validPeriod(since?: string, until?: string): boolean {
  if (since !== undefined && !okSince(since)) return false;
  if (until !== undefined && !okSince(until)) return false;
  return !since || !until || Date.parse(since) <= Date.parse(until);
}
function validateEventsList(raw: unknown): boolean {
  const { since, until, cursor, afterSnapshot } = raw as EventsListInput;
  return (
    validPeriod(since, until) &&
    (cursor === undefined || okCur(cursor)) &&
    (afterSnapshot === undefined || okSnapshot(afterSnapshot))
  );
}
function inWorkspace(scope: Scope) {
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return scope;
}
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
  const { actor, via, runId, causedBy, effectivePrincipal, issuedBy } = audit;
  return {
    ...row,
    audit: {
      actor,
      via,
      ...(runId && { runId }),
      ...(causedBy && (await visible(causedBy.eventId)) && { causedBy }),
      ...(detail && { effectivePrincipal, ...(issuedBy && { issuedBy }) }),
    },
  };
}
const labelIds = (item: EventPage["items"][number]): readonly string[] => {
  const edge = eventRelation(item);
  if (edge) return [edge.fromId, edge.toId];
  return item.entityId && (!item.summary || item.summary === item.entityId) ? [item.entityId] : [];
};
async function eventLabels(
  backend: Graph,
  scope: Scope,
  page: EventPage,
  context: OperationContext,
  signal: AbortSignal,
) {
  const targets = page.items.map(labelIds);
  const ids = [...new Set(targets.flat())];
  if (!ids.length) return targets.map(() => ({}));
  const nodes = await backend.read(scope, { ids: ids.map((id) => `node:${id}`) }, signal);
  const { nodes: visible } = snapshotOf(nodes.items, entityTypesForRead(context));
  return targets.map((row) =>
    Object.fromEntries(
      row.flatMap((id) => {
        const node = visible.get(id);
        if (!node) return [];
        const { title, name, path } = node.fields;
        const label = [title, name, path].find((v) => typeof v === "string" && v.trim());
        return typeof label === "string" && label.trim() && label !== id ? [[id, label]] : [];
      }),
    ),
  );
}
function withLabels<T>(event: T, names: Record<string, string> | undefined) {
  return names && Object.keys(names).length ? { ...event, labels: names } : event;
}
function eventHandler(backend: Graph, resolve: (c: OperationContext) => Scope, life: AbortSignal) {
  return async (raw: unknown, context: OperationContext) => {
    const sig = AbortSignal.any([life, context.signal]);
    sig.throwIfAborted();
    const sc = inWorkspace(resolve(context));
    const { technical, ...query } = raw as EventsListInput;
    const load = backend.listEvents?.bind(backend);
    if (!load) return { items: [] };
    const page = await load(sc, { category: query.id ? "all" : "changes", ...query }, sig);
    const visible = causeLookup(page, (id) => load(sc, { id, limit: 1 }, sig));
    const detail = technical === true && context.can?.("events.audit.read") === true;
    const [items, labels] = await Promise.all([
      Promise.all(page.items.map((event) => projectEvent(event, visible, detail))),
      eventLabels(backend, sc, page, context, sig),
    ]);
    return { ...page, items: items.map((event, index) => withLabels(event, labels[index])) };
  };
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
export type EventCatalogItem = {
  readonly topic: string;
  readonly owner: string;
  readonly locales: Readonly<Record<string, Readonly<{ title: string; description?: string }>>>;
  readonly description?: string;
  readonly triggerable: boolean;
};
const EVENTS_CATALOG_META = {
  name: "events.catalog",
  description: "List registered event definitions",
  permission: "graph.read",
  locales: { en: { title: "Event catalog" }, ru: { title: "Каталог событий" } },
};
function makeEventsOp(
  handler: OperationSpec["handler"],
  trace: OperationSpec,
  catalog?: () => readonly EventCatalogItem[],
) {
  const op = Object.freeze({
    ...EVENTS_META,
    mode: "read" as const,
    inputSchema: eventsListSchema,
    validate: validateEventsList,
    handler,
  });
  const ops: OperationSpec[] = [op, trace];
  if (catalog) {
    ops.push(
      Object.freeze({
        ...EVENTS_CATALOG_META,
        mode: "read" as const,
        inputSchema: eventsCatalogSchema,
        handler: () => Promise.resolve({ items: [...catalog()] }),
      }),
    );
  }
  return Object.freeze({ owner: "events-operations", prefix: "events", operations: Object.freeze(ops) });
}
function readReceiptTrace(
  traces: TraceBuffer,
  receipt: EventPage["items"][number] | undefined,
  workspace: Scope["graphId"],
) {
  const empty = { spans: [], complete: false };
  if (!receipt || receipt.workspaceId !== workspace || receipt.topic !== "operation.receipt") return empty;
  const payload = receipt.payload as Record<string, unknown> | undefined;
  if (typeof payload?.spanId !== "string" || typeof payload.traceId !== "string") return empty;
  return traces.read(payload.spanId, payload.traceId);
}
function observeTraces(ctx: PluginContext) {
  const configured = Number(process.env.MADARCH_EVENT_TRACE_SPANS);
  const traces = new TraceBuffer(
    Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, 100_000) : DEFAULT_TRACE_SPAN_LIMIT,
  );
  const logs = ctx.logs;
  if (logs)
    ctx.effect(() =>
      logs.subscribe((entry) => {
        traces.observe(entry);
      }),
    );
  return traces;
}
function makeTraceOperation(
  backend: Graph,
  resolveScope: (c: OperationContext) => Scope,
  life: AbortSignal,
  ctx: PluginContext,
): OperationSpec {
  const traces = observeTraces(ctx);
  return {
    name: "events.trace",
    description: "Read an operation receipt trace",
    locales: { en: { title: "Read operation trace" }, ru: { title: "Читать трассу операции" } },
    mode: "read",
    permission: "graph.read",
    inputSchema: eventsTraceSchema,
    async handler(raw, context) {
      const empty = { spans: [], complete: false };
      if (!context.can?.("graph.read") || !context.can("events.audit.read")) return empty;
      const signal = AbortSignal.any([life, context.signal]);
      signal.throwIfAborted();
      const scope = inWorkspace(resolveScope(context));
      const { eventId } = raw as { eventId: string };
      const page = await backend.listEvents?.(scope, { id: eventId, category: "all", limit: 1 }, signal);
      signal.throwIfAborted();
      if (!context.can("graph.read") || !context.can("events.audit.read")) return empty;
      const receipt = page?.items.find((item) => item.id === eventId);
      return readReceiptTrace(traces, receipt, scope.graphId);
    },
  };
}
export const createEventsOperationsPlugin = (
  resolveScope: (c: OperationContext) => Scope,
  translation?: ServiceToken<TranslationHost>,
  ownerPrefixes: readonly string[] = [],
  eventCatalog?: () => readonly EventCatalogItem[],
): Plugin => {
  const optional = translation ? [translation] : [];
  return {
    manifest: eventsManifest(optional),
    setup(ctx) {
      const [backend, reg] = [ctx.get(graph), ctx.get(operationRegistry)];
      if (!backend || !reg) throw new Error("Missing graph or operation registry");
      const life = new AbortController();
      const handler = eventHandler(backend, resolveScope, life.signal);
      const trace = makeTraceOperation(backend, resolveScope, life.signal, ctx);
      const off = reg.register(makeEventsOp(handler, trace, eventCatalog), {
        owner: "events-operations",
        prefix: "events",
      });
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
