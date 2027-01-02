import {
  graphApplyInput,
  graphApplyResult,
  graphCountsInput,
  GRAPH_COUNTS_MAX_COLLECTIONS,
  graphNodesInput,
  graphOperation,
  graphReadInput,
  graphReadResult,
  type ApplyInput,
  type ApplyResult,
} from "@madarch/contract-graph/operations";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import {
  decodeGraphReadRow,
  GRAPH_MAX_LIMIT,
  publicGraphTitle,
  graph,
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
import { writeOperation } from "./write.ts";
import { typesOperation } from "./types.ts";
import { CursorStore, type CursorChange } from "./cursors.ts";
import { findNode, progressiveReads, snapshotOf, type Lookup } from "@madarch/graph-query";
import { countsSchema, makeApplySchema, nodesSchema, readSchema } from "./graph-operations.operation-schemas.ts";
import { createEventsOperationsPlugin, type EventCatalogItem, type TranslationHost } from "./events.ts";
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
const buildCountsOp = (rt: OpRuntime): OperationSpec =>
  graphOperation.counts.implement({
    description: "Count visible graph nodes for readable collections",
    locales: { en: { title: "Count records" }, ru: { title: "Подсчёт записей" } },
    permission: "graph.read",
    mode: "read",
    inputSchema: countsSchema,
    inputDescription: `Object with a required collections array of up to ${String(GRAPH_COUNTS_MAX_COLLECTIONS)} operation names. Only readable collections are counted; [] returns {} unless withRevision is true.`,
    inputExample: { collections: ["task.list"] },
    parseInput: (raw) => graphCountsInput.parse(raw),
    async handler({ collections, withRevision }, context) {
      const { scope, signal } = readAccess(rt, context);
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
  return { id, entityType, title: publicGraphTitle(entityType, nodeTitle(fields, id), fields.text) };
}
function nodeSummaries(items: Page["items"], readable: ReadonlySet<string> | undefined) {
  const out = new Map<string, NonNullable<ReturnType<typeof nodeSummary>>>();
  for (const item of items) {
    const summary = nodeSummary(item);
    if (summary && (!readable || readable.has(summary.entityType))) out.set(summary.id, summary);
  }
  return Object.fromEntries(out);
}
const buildNodesOp = (rt: OpRuntime): OperationSpec =>
  graphOperation.nodes.implement({
    description: "Read metadata (id, entityType, title) for up to 200 visible graph nodes by id",
    locales: { en: { title: "Read node summaries" }, ru: { title: "Чтение сводок узлов" } },
    permission: "graph.read",
    mode: "read",
    inputSchema: nodesSchema,
    inputDescription: "Object with a required ids array of up to 200 node ids; [] returns {}",
    inputExample: { ids: [] },
    parseInput: (raw) => graphNodesInput.parse(raw),
    async handler(input, context) {
      const { scope, signal } = readAccess(rt, context);
      const ids = [...new Set(input.ids)];
      if (!ids.length) return {};
      const types = entityTypesForRead(context);
      const allowAll = !types || types.includes("*");
      const page = await rt.backend.read(scope, { ids: ids.map((id) => `node:${id}`), limit: ids.length }, signal);
      signal.throwIfAborted();
      return nodeSummaries(page.items, allowAll ? undefined : new Set(types));
    },
  });
const buildReadOp = (rt: OpRuntime): OperationSpec =>
  graphOperation.read.implement({
    description: "Read a scoped page from the bound graph",
    locales: { en: { title: "Read graph" }, ru: { title: "Чтение графа" } },
    permission: "graph.read",
    inputSchema: readSchema,
    validate: (raw) => graphReadInput.safeParse(raw).success,
    parseInput: (raw) => graphReadInput.parse(raw),
    mode: "read",
    async handler({ ids, idPrefix, cursor, limit, asOf }, context) {
      const { scope, signal } = readAccess(rt, context);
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
      const { items } = graphReadResult.parse(page);
      return { ...rt.cursors.save(page, scope, signal), items };
    },
  });
async function applyGraphChanges(
  rt: OpRuntime,
  { requestId, changes }: ApplyInput,
  context: OperationContext,
): Promise<ApplyResult> {
  const { scope, signal } = readAccess(rt, context);
  let result: Awaited<ReturnType<Graph["apply"]>>;
  try {
    result = await rt.backend.apply(scope, requestId, changes, signal);
  } catch (error) {
    const raw =
      error && typeof error === "object" && "outcome" in error && Object.hasOwn(error, "outcome")
        ? error.outcome
        : undefined;
    const parsed = graphApplyResult.shape.outcome.safeParse(raw);
    return { outcome: parsed.success ? parsed.data : "unknown" };
  }
  return graphApplyResult.parse(result);
}
function buildApplyOp(
  rt: OpRuntime,
  inputSchema: ReturnType<typeof makeApplySchema>,
  allowedKinds?: readonly string[],
) {
  const allowed = allowedKinds && new Set(allowedKinds);
  const allowedChanges = ({ changes }: ApplyInput) => !allowed || changes.every(({ kind }) => allowed.has(kind));
  return graphOperation.apply.implement({
    description: "Apply an idempotent batch of changes to the bound graph",
    locales: { en: { title: "Apply graph changes" }, ru: { title: "Применение изменений графа" } },
    permission: "graph.apply",
    inputSchema,
    validate(raw) {
      const parsed = graphApplyInput.safeParse(raw);
      return parsed.success && allowedChanges(parsed.data);
    },
    parseInput(raw) {
      const parsed = graphApplyInput.parse(raw);
      if (!allowedChanges(parsed)) throw new Error("Invalid graph change kind");
      return parsed;
    },
    mode: "write",
    handler: (input, context) => applyGraphChanges(rt, input, context),
  });
}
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
async function readNodeIdPass(snapshot: Snapshot, ids: readonly string[], read: ReadSnapshot) {
  for (let offset = 0; offset < ids.length; offset += GRAPH_MAX_LIMIT) {
    const page = await read({ ids: ids.slice(offset, offset + GRAPH_MAX_LIMIT) });
    for (const [key, node] of page.nodes) snapshot.nodes.set(key, node);
  }
}
async function readNodesByIdChunks(ids: readonly string[], read: ReadSnapshot) {
  const snapshot = snapshotOf([]);
  const unique = [...new Set(ids)];
  await readNodeIdPass(
    snapshot,
    unique.map((id) => `node:${id}`),
    read,
  );
  const missing = unique.filter((id) => !snapshot.nodes.has(id));
  if (missing.length) await readNodeIdPass(snapshot, missing, read);
  return snapshot;
}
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
function matchesEdgeType(fields: GraphRow, selected?: ReadonlySet<string>): boolean {
  return !selected || (typeof fields.relationType === "string" && selected.has(fields.relationType));
}
function recordEdgeEnd(
  snapshot: Snapshot,
  key: string,
  edge: Snapshot["edges"] extends Map<string, infer V> ? V : never,
  target: string | undefined,
  next: Set<string>,
) {
  if (target === undefined) return;
  snapshot.edges.set(key, edge);
  next.add(target);
}
function collectBatchEdges(
  snapshot: Snapshot,
  edges: Snapshot["edges"],
  chunkSet: ReadonlySet<string>,
  direction: Lookup["direction"],
  selected: ReadonlySet<string> | undefined,
  next: Set<string>,
) {
  for (const [key, edge] of edges) {
    if (!matchesEdgeType(edge.fields, selected)) continue;
    const { fromId, toId } = edge.fields;
    if (typeof fromId === "string" && chunkSet.has(fromId))
      recordEdgeEnd(snapshot, key, edge, edgeTarget(edge.fields, fromId, direction), next);
    if (typeof toId === "string" && chunkSet.has(toId))
      recordEdgeEnd(snapshot, key, edge, edgeTarget(edge.fields, toId, direction), next);
  }
}
async function resolveFrontierNodes(snapshot: Snapshot, next: Set<string>, read: ReadSnapshot, attempted: Set<string>) {
  const ids = [...next].filter((id) => !snapshot.nodes.has(id) && !attempted.has(id));
  for (const id of ids) attempted.add(id);
  const nodes = await readNodesByIdChunks(ids, read);
  for (const [id, node] of nodes.nodes) {
    if (next.has(id)) snapshot.nodes.set(id, node);
  }
}
async function expandFrontier(
  snapshot: Snapshot,
  frontier: readonly string[],
  lookup: Lookup,
  read: ReadSnapshot,
  attempted: Set<string>,
) {
  const selected = lookup.edgeTypes ? new Set(lookup.edgeTypes) : undefined;
  const next = new Set<string>();
  for (let offset = 0; offset < frontier.length; offset += GRAPH_MAX_LIMIT) {
    const chunk = frontier.slice(offset, offset + GRAPH_MAX_LIMIT);
    const { edges } = await read({ edgeEndpointIds: chunk }, true);
    collectBatchEdges(snapshot, edges, new Set(chunk), lookup.direction, selected, next);
  }
  await resolveFrontierNodes(snapshot, next, read, attempted);
  return next;
}
function lookupGoal(snapshot: Snapshot, target?: string): string | undefined {
  return target === undefined ? undefined : findNode(snapshot, target)?.fields.id;
}
function canExpand(frontier: readonly string[], goal?: string): boolean {
  return frontier.length > 0 && !(goal && frontier.includes(goal));
}
async function expandLookup(snapshot: Snapshot, lookup: Lookup, read: ReadSnapshot) {
  if (!lookup.depth) return;
  const node = findNode(snapshot, lookup.ids[0] ?? "");
  if (!node) return;
  const goal = lookupGoal(snapshot, lookup.target);
  const [visited, attempted] = [new Set<string>(), new Set<string>([node.fields.id])];
  let frontier = [node.fields.id];
  for (let depth = 0; depth < lookup.depth && canExpand(frontier, goal); depth++) {
    for (const id of frontier) visited.add(id);
    const next = await expandFrontier(snapshot, frontier, lookup, read, attempted);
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
    buildApplyOp(rt, applySchema, options.allowedKinds),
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
