import { eventPayload, projectEventPresentation } from "@madarch/contract-event-log";
import {
  eventsCatalogInput,
  eventsCatalogOperation,
  eventsCatalogResult,
  eventsListInput,
  eventsListOperation,
  eventsListResult,
  eventsTraceInput,
  eventsTraceOperation,
  type EventsListInput,
} from "@madarch/contract-graph/operations";
import { graphNodeSummary, snapshotOf } from "@madarch/graph-query";
import { DEFAULT_TRACE_SPAN_LIMIT, TraceBuffer } from "./trace-buffer.ts";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import {
  eventRelation,
  graph,
  GRAPH_MAX_LIMIT,
  hasGeneratedStatementSuffix,
  publicGraphTitle,
  type Graph,
  type Scope,
} from "@madarch/contract-graph";
import {
  entityTypesForRead,
  operationRegistry,
  type OperationContext,
  type OperationSpec,
} from "@madarch/contract-operations";
import { z } from "zod";
import { eventsCatalogSchema, eventsListSchema, eventsTraceSchema } from "./graph-operations.operation-schemas.ts";
type Load = NonNullable<Graph["listEvents"]>;
function inWorkspace(scope: Scope) {
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return scope;
}
type EventPage = Awaited<ReturnType<Load>>;
function causeLookup(page: EventPage, load: (id: string) => Promise<EventPage>) {
  const allIds = page.items.flatMap((event) => [event.id, ...(event.groupEvents?.map((m) => m.id) ?? [])]);
  const causes = new Map(allIds.map((id) => [id, Promise.resolve(true)]));
  return (id: string) => {
    const known = causes.get(id);
    if (known) return known;
    const result = load(id).then(({ items }) => items.some((item) => item.id === id));
    causes.set(id, result);
    return result;
  };
}
type ProjectedAudit = Omit<NonNullable<EventPage["items"][number]["audit"]>, "effectivePrincipal"> & {
  readonly effectivePrincipal?: NonNullable<EventPage["items"][number]["audit"]>["effectivePrincipal"];
};
type ProjectedEvent = Omit<EventPage["items"][number], "audit" | "groupEvents"> & {
  readonly audit?: ProjectedAudit;
  readonly groupEvents?: readonly ProjectedEvent[];
};
async function projectAudit(
  audit: NonNullable<EventPage["items"][number]["audit"]>,
  visible: (id: string) => Promise<boolean>,
  detail: boolean,
): Promise<ProjectedAudit> {
  const { actor, via, runId, causedBy, effectivePrincipal, issuedBy } = audit;
  const showCause = causedBy && (await visible(causedBy.eventId));
  return {
    actor,
    via,
    ...(runId && { runId }),
    ...(showCause && { causedBy }),
    ...(detail && { effectivePrincipal, ...(issuedBy && { issuedBy }) }),
  };
}
const cleanEventSummary = (entityType: string | undefined, summary: string | undefined) =>
  summary === undefined ? {} : { summary: publicGraphTitle(entityType, summary) };
async function projectEvent(
  { audit, groupEvents, ...row }: EventPage["items"][number],
  visible: (id: string) => Promise<boolean>,
  detail: boolean,
): Promise<ProjectedEvent> {
  const presentation = row.presentation ?? projectEventPresentation(row);
  const projectedMembers = groupEvents?.length
    ? await Promise.all(groupEvents.map((member) => projectEvent(member, visible, detail)))
    : undefined;
  const base = {
    ...row,
    ...cleanEventSummary(row.entityType, row.summary),
    presentation,
    ...(projectedMembers?.length && { groupEvents: projectedMembers }),
  };
  return audit ? { ...base, audit: await projectAudit(audit, visible, detail) } : base;
}
type EventRow = EventPage["items"][number];
function receiptTargetId(item: EventRow): string | undefined {
  if (item.topic !== "operation.receipt") return undefined;
  const target = eventPayload(eventPayload(item.payload)?.target);
  return target?.kind === "object" && typeof target.id === "string" ? target.id : undefined;
}
const labelIds = (item: EventRow): readonly string[] => {
  const targetId = receiptTargetId(item);
  if (targetId) return [targetId];
  const edge = eventRelation(item);
  if (edge) return [edge.fromId, edge.toId];
  return item.entityId && (item.topic.startsWith("entity.") || !item.summary || item.summary === item.entityId)
    ? [item.entityId]
    : [];
};
function formatEventLabels(row: readonly string[], visible: ReturnType<typeof snapshotOf>["nodes"]) {
  const records = row.flatMap((id) => {
    const node = visible.get(id);
    if (!node) return [];
    const { type, key, title } = graphNodeSummary(node);
    return [[id, { type, ...(typeof key === "string" && key.trim() && { code: key }), title }]] as const;
  });
  if (!records.length) return undefined;
  return {
    records: Object.fromEntries(records),
    labels: Object.fromEntries(
      records.flatMap(([id, { title }]) => (title.trim() && title !== id ? [[id, title]] : [])),
    ),
  };
}
const needsHistoricalTitle = (item: EventRow, visible: ReturnType<typeof snapshotOf>["nodes"]) =>
  item.entityType === "statement" &&
  item.entityId !== undefined &&
  !visible.has(item.entityId) &&
  item.summary !== undefined &&
  hasGeneratedStatementSuffix(item.summary);
async function historicalStatementTitles(
  backend: Graph,
  scope: Scope,
  page: EventPage,
  visible: ReturnType<typeof snapshotOf>["nodes"],
  readableTypes: ReadonlySet<string> | undefined,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const candidates = page.items
    .flatMap((item) => [item, ...(item.groupEvents ?? [])])
    .filter((item) => needsHistoricalTitle(item, visible));
  const unique = [...new Map(candidates.map((item) => [`${item.entityId ?? ""}:${item.occurredAt}`, item])).values()];
  const titles = new Map<string, string>();
  await Promise.all(
    unique.map(async (item) => {
      const id = item.entityId ?? "";
      const read = await backend
        .read(scope, { ids: [`node:${id}`], limit: 1, asOf: item.occurredAt }, signal)
        .catch(() => undefined);
      const node = read ? snapshotOf(read.items, readableTypes).nodes.get(id) : undefined;
      if (node) titles.set(`${id}:${item.occurredAt}`, graphNodeSummary(node).title);
    }),
  );
  return titles;
}
async function eventLabels(
  backend: Graph,
  scope: Scope,
  page: EventPage,
  context: OperationContext,
  signal: AbortSignal,
) {
  const targets = page.items.map(labelIds);
  const memberTargets = page.items.map((item) => item.groupEvents?.map(labelIds) ?? []);
  const ids = [...new Set([...targets.flat(), ...memberTargets.flat(2)])];
  if (!ids.length)
    return {
      rows: targets.map(() => ({ label: undefined, members: [] as ReturnType<typeof formatEventLabels>[] })),
      historical: new Map<string, string>(),
    };
  const allItems: Awaited<ReturnType<Graph["read"]>>["items"][number][] = [];
  for (let offset = 0; offset < ids.length; offset += GRAPH_MAX_LIMIT) {
    const chunk = ids.slice(offset, offset + GRAPH_MAX_LIMIT).map((id) => `node:${id}`);
    const pageRead = await backend.read(scope, { ids: chunk, limit: chunk.length }, signal);
    allItems.push(...pageRead.items);
  }
  const readableTypes = entityTypesForRead(context);
  const { nodes: visible } = snapshotOf(allItems, readableTypes);
  const historical = await historicalStatementTitles(backend, scope, page, visible, readableTypes, signal);
  return {
    rows: targets.map((row, index) => ({
      label: formatEventLabels(row, visible),
      members: (memberTargets[index] ?? []).map((memberRow) => formatEventLabels(memberRow, visible)),
    })),
    historical,
  };
}
const enrichWithLabels = (
  event: ProjectedEvent,
  label: ReturnType<typeof formatEventLabels>,
  historical: ReadonlyMap<string, string>,
): ProjectedEvent => {
  const id = event.entityType === "statement" ? event.entityId : undefined;
  const resolved = id ? (label?.labels[id] ?? historical.get(`${id}:${event.occurredAt}`)) : undefined;
  return {
    ...event,
    ...label,
    ...(resolved ? { summary: resolved } : {}),
  };
};
function eventHandler(backend: Graph, resolve: (c: OperationContext) => Scope, life: AbortSignal) {
  return async ({ technical, ...query }: EventsListInput, context: OperationContext) => {
    const sig = AbortSignal.any([life, context.signal]);
    sig.throwIfAborted();
    const sc = inWorkspace(resolve(context));
    const load = backend.listEvents?.bind(backend);
    if (!load) return { items: [] };
    const page = await load(sc, { category: query.id ? "all" : "changes", ...query }, sig);
    const visible = causeLookup(page, (id) => load(sc, { id, limit: 1 }, sig));
    const detail = technical === true && context.can?.("events.audit.read") === true;
    const [items, { rows: labels, historical }] = await Promise.all([
      Promise.all(page.items.map((event) => projectEvent(event, visible, detail))),
      eventLabels(backend, sc, page, context, sig),
    ]);
    return eventsListResult.parse({
      ...page,
      items: items.map((event, index) => {
        const entry = labels[index];
        const groupEvents = event.groupEvents?.map((member, mIndex) =>
          enrichWithLabels(member, entry?.members[mIndex], historical),
        );
        return { ...enrichWithLabels(event, entry?.label, historical), ...(groupEvents?.length && { groupEvents }) };
      }),
    });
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
  description: "List registered event definitions",
  permission: "graph.read",
  locales: { en: { title: "Event catalog" }, ru: { title: "Каталог событий" } },
};
function makeEventsOp(
  handler: ReturnType<typeof eventHandler>,
  trace: OperationSpec,
  catalog?: () => readonly EventCatalogItem[],
) {
  const op = eventsListOperation.implement({
    ...EVENTS_META,
    mode: "read" as const,
    inputSchema: eventsListSchema,
    validate: (raw) => eventsListInput.safeParse(raw).success,
    parseInput: (raw) => eventsListInput.parse(raw),
    handler,
  });
  const ops: OperationSpec[] = [op, trace];
  if (catalog) {
    ops.push(
      eventsCatalogOperation.implement({
        ...EVENTS_CATALOG_META,
        mode: "read" as const,
        inputSchema: eventsCatalogSchema,
        parseInput: (raw) => eventsCatalogInput.parse(raw),
        handler: () => Promise.resolve(eventsCatalogResult.parse({ items: catalog() })),
      }),
    );
  }
  return Object.freeze({ owner: "events-operations", prefix: "events", operations: Object.freeze(ops) });
}
const receiptTraceIds = z.object({ spanId: z.string(), traceId: z.string() });

function readReceiptTrace(
  traces: TraceBuffer,
  receipt: EventPage["items"][number] | undefined,
  workspace: Scope["graphId"],
) {
  const empty = { spans: [], complete: false };
  if (!receipt || receipt.workspaceId !== workspace || receipt.topic !== "operation.receipt") return empty;
  const payload = receiptTraceIds.safeParse(receipt.payload);
  return payload.success ? traces.read(payload.data.spanId, payload.data.traceId) : empty;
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
  return eventsTraceOperation.implement({
    description: "Read an operation receipt trace",
    locales: { en: { title: "Read operation trace" }, ru: { title: "Читать трассу операции" } },
    mode: "read",
    permission: "graph.read",
    inputSchema: eventsTraceSchema,
    parseInput: (raw) => eventsTraceInput.parse(raw),
    async handler({ eventId }, context) {
      const empty = { spans: [], complete: false };
      if (!context.can?.("graph.read") || !context.can("events.audit.read")) return empty;
      const signal = AbortSignal.any([life, context.signal]);
      signal.throwIfAborted();
      const scope = inWorkspace(resolveScope(context));
      const page = await backend.listEvents?.(scope, { id: eventId, category: "all", limit: 1 }, signal);
      signal.throwIfAborted();
      if (!context.can("graph.read") || !context.can("events.audit.read")) return empty;
      const receipt = page?.items.find((item) => item.id === eventId);
      return readReceiptTrace(traces, receipt, scope.graphId);
    },
  });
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
