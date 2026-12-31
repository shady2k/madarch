import { graphOperation, type CountsInput } from "@madarch/contract-graph/operations";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import {
  decodeGraphReadRow,
  GRAPH_MAX_LIMIT,
  graph,
  type ApplyOutcome,
  type Change,
  type Graph,
  type GraphRow,
  type Page,
  type Query,
  type Scope,
} from "@madarch/contract-graph";
import {
  entityTypesForRead,
  operationWriteTransaction,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "@madarch/contract-operations";
import { z } from "zod";
import { writeOperation } from "./write.ts";
import { typesOperation } from "./types.ts";
import { CursorStore, type CursorChange } from "./cursors.ts";
import { findNode, progressiveReads, snapshotOf, type Lookup } from "@madarch/graph-query";
import { countsSchema, makeApplySchema, nodesSchema, readSchema } from "./graph-operations.operation-schemas.ts";
import { createEventsOperationsPlugin, type EventCatalogItem, type TranslationHost } from "./events.ts";
const isoOffset = z.iso.datetime({ offset: true });
type ReadInput = { ids?: readonly string[]; idPrefix?: string; cursor?: string; limit?: number; asOf?: string };
const validateRead = (raw: unknown): boolean => {
  const { asOf } = raw as ReadInput;
  return asOf === undefined || isoOffset.safeParse(asOf).success;
};
export const graphOperations: ServiceToken<OperationProvider> = { name: "graph.operations", version: "1.0.0" };
interface GraphOperationsOptions {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly onAccessChange: (listener: (change?: CursorChange) => void) => () => void;
  readonly atomicWrites?: boolean;
  readonly allowedKinds?: readonly string[];
  readonly maxCursors?: number;
  readonly mode?: "graph" | "events";
  readonly translation?: ServiceToken<TranslationHost>;
  readonly ownerPrefixes?: readonly string[];
  readonly evidenceReferenceFields?: (entityType: string) => readonly string[];
  readonly eventCatalog?: () => readonly EventCatalogItem[];
}
interface OpRuntime {
  readonly backend: Graph;
  readonly cursors: CursorStore;
  readonly searchCursors: CursorStore;
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly evidenceReferenceFields?: GraphOperationsOptions["evidenceReferenceFields"];
}
const APPLY_OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
const extractOutcome = (value: unknown): ApplyOutcome => {
  const o = value as Partial<ApplyOutcome> | null;
  return o?.outcome && Object.hasOwn(o, "outcome") && APPLY_OUTCOMES.has(o.outcome)
    ? Object.freeze({ outcome: o.outcome })
    : Object.freeze({ outcome: "unknown" });
};
function readAccess(rt: OpRuntime, context: OperationContext) {
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const scope = rt.resolveScope(context);
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return { scope, signal };
}
type GraphReadItem = Page["items"][number];
async function readAllItems(backend: Graph, scope: Scope, query: Query, signal: AbortSignal) {
  const items: GraphReadItem[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await backend.read(
      scope,
      { ...query, limit: GRAPH_MAX_LIMIT, ...(cursor === undefined ? {} : { cursor }) },
      signal,
    );
    signal.throwIfAborted();
    for (const item of page.items) items.push(item);
    if (page.cursor !== undefined) {
      if (seen.has(page.cursor)) throw new Error("Incomplete graph snapshot");
      seen.add(page.cursor);
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  return items;
}
function countVisible(items: Page["items"], types: readonly string[]) {
  const ids = new Map(types.map((type) => [type, new Set<string>()]));
  for (const item of items) {
    const node = nodeFields(item);
    if (node) ids.get(node.entityType)?.add(node.id);
  }
  return new Map([...ids].map(([type, matches]) => [type, matches.size]));
}
async function countSnapshot(
  backend: Graph,
  scope: Scope,
  types: readonly string[],
  at: number,
  signal: AbortSignal,
  withRevision?: boolean,
) {
  if (withRevision) {
    const snapshot = await backend.countNodesWithRevision?.(scope, types, at, signal);
    if (!snapshot) throw new Error("Versioned graph counts unavailable");
    return { totals: snapshot.counts, revision: snapshot.revision };
  }
  const totals =
    (await backend.countNodes?.(scope, types, at, signal)) ??
    countVisible(await readAllItems(backend, scope, { asOf: new Date(at).toISOString() }, signal), types);
  return { totals };
}
function readableCollections(context: OperationContext, names: readonly string[]) {
  return (context.describeWorkspaceReads?.(names) ?? []).flatMap(({ name, collection, entityType }) =>
    collection && entityType ? [{ name, entityType }] : [],
  );
}
const buildCountsOp = (rt: OpRuntime): OperationSpec => ({
  name: graphOperation.counts.name,
  description: "Count visible graph nodes for readable collections",
  locales: { en: { title: "Count records" }, ru: { title: "Подсчёт записей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: countsSchema,
  inputDescription:
    "Object with a required collections array of up to 256 operation names ending in .list; [] returns {}",
  inputExample: { collections: ["task.list"] },
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const { collections, withRevision } = raw as CountsInput;
    const readable = readableCollections(context, [...new Set(collections)]);
    if (!readable.length && !withRevision) return {};
    const types = [...new Set(readable.map(({ entityType }) => entityType))];
    const { totals, revision } = await countSnapshot(rt.backend, scope, types, Date.now(), signal, withRevision);
    signal.throwIfAborted();
    const current = readableCollections(
      context,
      readable.map(({ name }) => name),
    );
    const counts = Object.fromEntries(current.map(({ name, entityType }) => [name, totals.get(entityType) ?? 0]));
    return revision === undefined ? counts : { revision, counts };
  },
});
const nodeTitle = (v: GraphRow, id: string): string => {
  for (const key of ["title", "name", "path"]) {
    const val = v[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return id;
};
function nodeFields(item: GraphReadItem) {
  const fact = decodeGraphReadRow(item)?.fact;
  if (fact?.kind !== "node" || typeof fact.value.entityType !== "string") return;
  return { fields: fact.value, id: fact.value.id, entityType: fact.value.entityType };
}
function nodeSummary(item: GraphReadItem) {
  const node = nodeFields(item);
  if (!node) return;
  const { id, entityType, fields } = node;
  return { id, entityType, title: nodeTitle(fields, id) };
}
function nodeSummaries(items: Page["items"], readable: ReadonlySet<string> | undefined) {
  const out = new Map<string, NonNullable<ReturnType<typeof nodeSummary>>>();
  for (const item of items) {
    const summary = nodeSummary(item);
    if (summary && (!readable || readable.has(summary.entityType))) out.set(summary.id, summary);
  }
  return Object.fromEntries(out);
}
const buildNodesOp = (rt: OpRuntime): OperationSpec => ({
  name: "graph.nodes",
  description: "Read metadata (id, entityType, title) for up to 200 visible graph nodes by id",
  locales: { en: { title: "Read node summaries" }, ru: { title: "Чтение сводок узлов" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: nodesSchema,
  inputDescription: "Object with a required ids array of up to 200 node ids; [] returns {}",
  inputExample: { ids: [] },
  async handler(raw, context) {
    const { scope, signal } = readAccess(rt, context);
    const ids = [...new Set((raw as { ids: string[] }).ids)];
    if (!ids.length) return {};
    const types = entityTypesForRead(context);
    const allowAll = !types || types.includes("*");
    const page = await rt.backend.read(scope, { ids: ids.map((id) => `node:${id}`) }, signal);
    signal.throwIfAborted();
    return nodeSummaries(page.items, allowAll ? undefined : new Set(types));
  },
});
const buildReadOp = (rt: OpRuntime): OperationSpec =>
  Object.freeze({
    name: "graph.read",
    description: "Read a scoped page from the bound graph",
    locales: { en: { title: "Read graph" }, ru: { title: "Чтение графа" } },
    permission: "graph.read",
    inputSchema: readSchema,
    validate: validateRead,
    mode: "read" as const,
    handler: async (raw: unknown, context: OperationContext) => {
      const { scope, signal } = readAccess(rt, context);
      const { ids, idPrefix, cursor, limit, asOf } = raw as ReadInput;
      const rawQ = {
        ...(ids && { ids }),
        ...(idPrefix && { idPrefix }),
        ...(cursor && { cursor }),
        ...(limit && { limit }),
        ...(asOf && { asOf }),
      };
      const q = rt.cursors.resolve(rawQ, scope);
      signal.throwIfAborted();
      const page = await rt.backend.read(scope, q, signal);
      signal.throwIfAborted();
      return rt.cursors.save(page, scope, signal);
    },
  });
type ApplyInput = {
  requestId: string;
  changes: readonly (
    | { kind: "support"; value: { id: string; fact: unknown; validFrom: string } }
    | { kind: "revoke"; value: { id: string; revokedAt: string } }
  )[];
};
const buildApplyOp = (rt: OpRuntime, applySchema: ReturnType<typeof makeApplySchema>): OperationSpec =>
  Object.freeze({
    name: "graph.apply",
    description: "Apply an idempotent batch of changes to the bound graph",
    locales: { en: { title: "Apply graph changes" }, ru: { title: "Применение изменений графа" } },
    permission: "graph.apply",
    inputSchema: applySchema,
    validate: (raw: unknown) =>
      (raw as ApplyInput).changes.every(
        (change) =>
          isoOffset.safeParse(change.kind === "support" ? change.value.validFrom : change.value.revokedAt).success,
      ),
    mode: "write" as const,
    handler: async (raw: unknown, context: OperationContext): Promise<ApplyOutcome> => {
      const { scope, signal } = readAccess(rt, context);
      const parsed = raw as ApplyInput;
      signal.throwIfAborted();
      const changes: readonly Change[] = parsed.changes.map(({ kind, value }) => ({ kind, value }));
      return rt.backend.apply(scope, parsed.requestId, changes, signal).catch(extractOutcome);
    },
  });
function wireRuntime(backend: Graph, options: GraphOperationsOptions, max: number) {
  const [lifecycle, cursors, searchCursors] = [new AbortController(), new CursorStore(max), new CursorStore(max)];
  const unlisten = options.onAccessChange((c) => {
    cursors.invalidate(c);
    searchCursors.invalidate(c);
  });
  if (typeof unlisten !== "function") throw new Error("Invalid onAccessChange unsubscribe");
  const stop = () => {
    lifecycle.abort(new Error("Graph operations stopped"));
    unlisten();
    cursors.stop();
    searchCursors.stop();
  };
  const runtime = {
    backend,
    cursors,
    searchCursors,
    resolveScope: options.resolveScope,
    lifecycle: lifecycle.signal,
    evidenceReferenceFields: options.evidenceReferenceFields,
  };
  return { runtime, stop };
}
type Snapshot = ReturnType<typeof snapshotOf>;
type ReadSnapshot = (query: Query, withEdges?: boolean) => Promise<Snapshot>;
async function resolveNodes(ids: readonly string[], read: ReadSnapshot) {
  if (!ids.length) return snapshotOf([]);
  const snapshot = await read({ ids: ids.map((id) => `node:${id}`) });
  const missing = [...new Set(ids)].filter((id) => !snapshot.nodes.has(id));
  for (const id of missing) {
    const direct = await read({ nodeFields: [{ field: "id", value: id }] });
    const node = direct.nodes.get(id);
    if (node) {
      snapshot.nodes.set(id, node);
      continue;
    }
    for (const field of ["key", "identifier"]) {
      const aliases = await read({ nodeFields: [{ field, value: id }] });
      for (const [key, alias] of aliases.nodes) snapshot.nodes.set(key, alias);
    }
  }
  return snapshot;
}
function edgeTarget(fields: GraphRow, id: string, direction: Lookup["direction"]) {
  if (id === fields.fromId && direction !== "in" && typeof fields.toId === "string") return fields.toId;
  if (id === fields.toId && direction !== "out" && typeof fields.fromId === "string") return fields.fromId;
  return undefined;
}
async function expandFrontier(
  snapshot: Snapshot,
  frontier: readonly string[],
  direction: Lookup["direction"],
  read: ReadSnapshot,
) {
  const next = new Set<string>();
  for (const id of frontier) {
    const { edges } = await read({ edgeEndpointId: id }, true);
    for (const [key, edge] of edges) {
      const target = edgeTarget(edge.fields, id, direction);
      if (target === undefined) continue;
      snapshot.edges.set(key, edge);
      next.add(target);
    }
  }
  const ids = [...next].filter((id) => !snapshot.nodes.has(id));
  const nodes = await resolveNodes(ids, read);
  for (const [id, node] of nodes.nodes) {
    if (next.has(id)) snapshot.nodes.set(id, node);
  }
  return next;
}
async function expandLookup(snapshot: Snapshot, lookup: Lookup, read: ReadSnapshot) {
  if (!lookup.depth) return;
  const node = findNode(snapshot, lookup.ids[0] ?? "");
  if (!node) return;
  const visited = new Set<string>();
  let frontier = [node.fields.id];
  for (let depth = 0; depth < lookup.depth && frontier.length; depth++) {
    for (const id of frontier) visited.add(id);
    const next = await expandFrontier(snapshot, frontier, lookup.direction, read);
    frontier = [...next].filter((id) => !visited.has(id) && snapshot.nodes.has(id));
  }
}
function pruneInaccessibleEdges(snapshot: Snapshot) {
  for (const [
    id,
    {
      fields: { fromId, toId },
    },
  ] of snapshot.edges) {
    if (
      typeof fromId !== "string" ||
      typeof toId !== "string" ||
      !snapshot.nodes.has(fromId) ||
      !snapshot.nodes.has(toId)
    )
      snapshot.edges.delete(id);
  }
}
function snapshotLoader(rt: ReturnType<typeof wireRuntime>["runtime"]) {
  return async (context: OperationContext, lookup?: Lookup) => {
    const { scope, signal } = readAccess(rt, context);
    const asOf = new Date().toISOString();
    const types = entityTypesForRead(context);
    const read: ReadSnapshot = async (query, withEdges) =>
      snapshotOf(
        await readAllItems(rt.backend, scope, { ...query, asOf, includeJustifications: true }, signal),
        withEdges ? undefined : types,
      );
    const snapshot = lookup ? await resolveNodes(lookup.ids, read) : await read({});
    if (lookup) await expandLookup(snapshot, lookup, read);
    if (types && !types.includes("*")) pruneInaccessibleEdges(snapshot);
    return { snapshot, scope, signal };
  };
}
const writeOperations = (rt: OpRuntime, atomicWrites: boolean | undefined) =>
  atomicWrites ? [writeOperation(rt.backend, (context) => readAccess(rt, context), rt.evidenceReferenceFields)] : [];
function setupGraphOperations(
  ctx: PluginContext,
  options: GraphOperationsOptions,
  applySchema: ReturnType<typeof makeApplySchema>,
  maxCursors: number,
) {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  if (options.atomicWrites) {
    const run = backend.atomic?.bind(backend);
    if (!run) throw new Error("Missing graph write transaction");
    ctx.provide(operationWriteTransaction, { run });
  }
  const { runtime: rt, stop } = wireRuntime(backend, options, maxCursors);
  ctx.effect(() => stop);
  const reads = progressiveReads(snapshotLoader(rt), rt.searchCursors, {
    access: (context) => readAccess(rt, context),
    ...(backend.digestFragments && { digestFragments: backend.digestFragments.bind(backend) }),
    observe: async (context) => {
      const { scope, signal } = readAccess(rt, context);
      return rt.backend.observe?.(scope, entityTypesForRead(context), signal);
    },
    search: async (context, query) => {
      const { scope, signal } = readAccess(rt, context);
      const allowed = entityTypesForRead(context);
      return rt.backend.search?.(scope, { ...query, ...(allowed === undefined ? {} : { allowed }) }, signal);
    },
  });
  const ops = Object.freeze([
    buildReadOp(rt),
    buildCountsOp(rt),
    buildNodesOp(rt),
    buildApplyOp(rt, applySchema),
    ...writeOperations(rt, options.atomicWrites),
    ...reads,
    typesOperation,
  ]);
  ctx.provide(graphOperations, Object.freeze({ owner: "graph-operations", prefix: "graph", operations: ops }));
}
export function createGraphOperations(options: GraphOperationsOptions): Plugin {
  if (options.mode === "events")
    return createEventsOperationsPlugin(
      options.resolveScope,
      options.translation,
      options.ownerPrefixes,
      options.eventCatalog,
    );
  if (typeof options.onAccessChange !== "function") throw new Error("Missing onAccessChange subscription");
  const applySchema = makeApplySchema(options.allowedKinds);
  const maxCursors = options.maxCursors ?? 1024;
  return {
    manifest: {
      version: "0.1.0",
      id: "graph-operations",
      requires: [graph],
      provides: options.atomicWrites ? [graphOperations, operationWriteTransaction] : [graphOperations],
    },
    setup: (ctx) => {
      setupGraphOperations(ctx, options, applySchema, maxCursors);
    },
  };
}
export { progressiveReadToolSchemas } from "@madarch/graph-query";
