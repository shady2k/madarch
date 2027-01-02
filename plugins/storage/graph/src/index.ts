import {
  graphStorage,
  graphObservation,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
} from "@madarch/contract-graph";
import { MigrationChecksumMismatchError, storage, type Storage } from "@madarch/contract-storage";
import { platformEvents, queue, type PlatformEvents, type Queue } from "@madarch/contract-queue";
import type { Plugin } from "@madarch/plugin-api";
import { stageAutomationEvents } from "./automation-events.ts";
import { graphCommitted, stageGraphCommit } from "./live-events.ts";
import { runNodePageQuery } from "./node-page.ts";
import * as SQL from "./statements.ts";
type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
type Route = (tx: StorageTx, delivery: Parameters<Queue["stage"]>[1][number]) => Promise<boolean>;
function routedQueue(broker: Queue, tx: StorageTx, route: Route): Queue {
  const decisions = new Map<string, Promise<boolean>>();
  return {
    ...broker,
    async stage(handle, deliveries) {
      const selected = [];
      for (const delivery of deliveries) {
        const key =
          delivery.subscriptionId === "translation.event"
            ? `${delivery.subscriptionId}\0${delivery.event.workspaceId}`
            : `${delivery.subscriptionId}\0${delivery.event.workspaceId}\0${delivery.event.topic}`;
        let decision = decisions.get(key);
        if (!decision) {
          decision = route(tx, delivery);
          decisions.set(key, decision);
        }
        if (await decision) selected.push(delivery);
      }
      if (selected.length) await broker.stage(handle, selected);
    },
  };
}
type Snapshot = { readonly revision: string; readonly items: readonly Justification[] };
const MAX_CACHED_GRAPHS = 4;
const MAX_CACHED_ROWS = 20_000;
type SqlRow = Awaited<ReturnType<StorageTx["query"]>>["rows"][number];
function toJustification(row: SqlRow): Justification {
  if (typeof row.id !== "string" || typeof row.valid_from !== "string") {
    throw new Error("Invalid justification row");
  }
  const base: Justification = { id: row.id, fact: row.fact, validFrom: row.valid_from };
  return typeof row.revoked_at === "string" ? { ...base, revokedAt: row.revoked_at } : base;
}
function freezeJson(value: Justification["fact"]): void {
  if (value === null || typeof value !== "object") return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}
function createSnapshotReader(svc: Storage): GraphStorage["read"] {
  const snapshots = new Map<string, Snapshot>();
  const loading = new Map<string, Promise<readonly Justification[]>>();
  const read = async (graphId: string, signal: AbortSignal) => {
    const cached = snapshots.get(graphId);
    // The revision and any replacement rows come from the same PostgreSQL statement snapshot.
    const result = await svc.transaction(signal, async (tx): Promise<Snapshot> => {
      const { rows } = await tx.query(SQL.READ_SNAPSHOT, [graphId, cached?.revision ?? null]);
      const [first] = rows;
      if (typeof first?.revision !== "string") throw new Error("Invalid graph revision");
      const { revision } = first;
      if (cached?.revision === revision) return cached;
      const items = first.id === null ? [] : rows.map(toJustification);
      freezeJson(items);
      return { revision, items };
    });
    if (result.outcome !== "committed") throw new Error("Graph read failed");
    signal.throwIfAborted();
    snapshots.delete(graphId);
    if (result.value.items.length <= MAX_CACHED_ROWS) snapshots.set(graphId, result.value);
    const oldest = snapshots.keys().next().value;
    if (oldest !== undefined && snapshots.size > MAX_CACHED_GRAPHS) snapshots.delete(oldest);
    return result.value.items;
  };
  return async ({ graphId }, signal) => {
    // Let a cold read populate the cache, then check the revision with this caller's own transaction.
    const initial = loading.get(graphId);
    if (initial) await initial.catch(() => undefined);
    signal.throwIfAborted();
    const result = read(graphId, signal);
    if (initial || snapshots.has(graphId)) return result;
    loading.set(graphId, result);
    try {
      return await result;
    } finally {
      loading.delete(graphId);
    }
  };
}
async function readLiveEdges(tx: StorageTx, graphId: string, id: string, at: string) {
  const time = Date.parse(at);
  const { rows } = await tx.query(SQL.SELECT_ACTIVE_EDGES, [graphId, id]);
  return rows
    .filter((r) => !(Date.parse(String(r.valid_from)) > time || Date.parse(String(r.revoked_at)) <= time))
    .map(toJustification);
}
async function readGraphRows(tx: StorageTx, graphId: string) {
  const { rows } = await tx.query(SQL.READ_SNAPSHOT, [graphId, null]);
  return rows[0]?.id === null ? [] : rows.map(toJustification);
}
function normalizedFields(nodeFields: Parameters<NonNullable<GraphStorage["readNodes"]>>[3]) {
  return nodeFields?.map((p) => ({
    f: p.field,
    v: p.ignoreCase ? p.value.trim().toLowerCase() : p.value.trim(),
    ic: Boolean(p.ignoreCase),
  }));
}
const pageParams = (page?: Parameters<NonNullable<GraphStorage["readNodes"]>>[4]) => [
  page?.limit ?? null,
  page?.afterId ?? null,
];
function nodeLookup(
  graphId: string,
  nodeType: string,
  nodeFields?: Parameters<NonNullable<GraphStorage["readNodes"]>>[3],
  page?: Parameters<NonNullable<GraphStorage["readNodes"]>>[4],
) {
  const nf = normalizedFields(nodeFields);
  const indexed = Boolean(nf?.length && nf.every((p) => p.v.length <= 256));
  const params =
    indexed && nf
      ? [graphId, nodeType, nf.map((p) => p.f), nf.map((p) => p.v), nf.map((p) => p.ic)]
      : [graphId, nodeType];
  return [indexed ? SQL.SELECT_NODES_BY_FIELDS : SQL.SELECT_NODES, [...params, ...pageParams(page)]] as const;
}
function transactionReads(
  tx: StorageTx,
  graphId: string,
): Pick<GraphTransaction, "read" | "readNodes" | "readEdges" | "getByIds"> {
  return {
    read: () => readGraphRows(tx, graphId),
    readNodes: async (type, fields) => (await tx.query(...nodeLookup(graphId, type, fields))).rows.map(toJustification),
    readEdges: async (id) => (await tx.query(SQL.SELECT_EDGES, [graphId, id])).rows.map(toJustification),
    getByIds: async (ids) => (await tx.query(SQL.SELECT_BY_IDS, [graphId, [...ids]])).rows.map(toJustification),
  };
}
function receiptAccess(tx: StorageTx, graphId: string): Pick<GraphTransaction, "updateReceipt" | "receipt"> {
  return {
    async updateReceipt(requestId, payload) {
      await tx.query(SQL.UPDATE_RECEIPT, [graphId, requestId, payload]);
    },
    async receipt(requestId) {
      const payload = (await tx.query(SQL.SELECT_RECEIPT, [graphId, requestId])).rows[0]?.payload;
      return typeof payload === "string" ? payload : undefined;
    },
  };
}
function makeGraphTx(
  tx: StorageTx,
  handle: symbol,
  graphId: string,
  svc: Storage,
  broker?: Queue,
  isEventRegistered?: (topic: string) => boolean,
  live?: PlatformEvents,
): GraphTransaction {
  const liveEdges = (id: string, at: string) => readLiveEdges(tx, graphId, id, at);
  return {
    liveEdges,
    hasLiveEdges: async (id, at) => (await liveEdges(id, at)).length > 0,
    orderedEdges: async (id, type, incoming) =>
      (await tx.query(SQL.selectOrderedEdges(incoming), [graphId, id, type])).rows.map(toJustification),
    ...transactionReads(tx, graphId),
    async upsert(items) {
      await tx.query(SQL.UPSERT_BATCH, [
        graphId,
        items.map((i) => i.id),
        items.map((i) => JSON.stringify(i.fact)),
        items.map((i) => i.validFrom),
        items.map((i) => i.revokedAt ?? null),
      ]);
    },
    ...receiptAccess(tx, graphId),
    async record(requestId, payload, events, dispatch = events) {
      await tx.query(SQL.INSERT_RECEIPT, [graphId, requestId, payload]);
      if (!events?.length) return;
      await svc.eventLog?.append(handle, events);
      if (live) await stageGraphCommit(live, handle, graphId, requestId);
      if (broker) await stageAutomationEvents(broker, handle, dispatch ?? [], isEventRegistered);
    },
  };
}
function rethrowGraphRollback(result: Awaited<ReturnType<Storage["transaction"]>>): void {
  if (result.outcome !== "rolled_back") return;
  const { cause } = result;
  if (cause instanceof Error && "outcome" in cause && cause.outcome === "rolled_back") throw cause;
}
const SQL_DATE =
  "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\\.[0-9]{1,3})?(Z|[+-](0[0-9]|1[0-5]):[0-5][0-9])$";
async function query(svc: Storage, sig: AbortSignal, sql: string, params: readonly SQL.GraphSqlParameter[]) {
  const res = await svc.transaction(sig, async (tx) => (await tx.query(sql, params)).rows);
  if (res.outcome !== "committed") throw new Error("Graph read failed");
  return res.value;
}
const createCounter =
  (svc: Storage): NonNullable<GraphStorage["countNodesWithRevision"]> =>
  async ({ graphId }, types, at, signal) => {
    const rows = await query(svc, signal, SQL.COUNT_NODES, [graphId, [...types], new Date(at).toISOString(), SQL_DATE]);
    if (rows.some((row) => row.fallback === true)) return undefined;
    const revision = rows[0]?.revision;
    if (typeof revision !== "string") return undefined;
    const counts = new Map(
      rows.filter(({ type }) => typeof type === "string").map(({ type, count }) => [String(type), Number(count)]),
    );
    return { revision, counts };
  };
function countMethods(svc: Storage): Pick<GraphStorage, "countNodes" | "countNodesWithRevision"> {
  const count = createCounter(svc);
  return { countNodesWithRevision: count, countNodes: async (...args) => (await count(...args))?.counts };
}
type ReadRows = (
  signal: AbortSignal,
  sql: string,
  params: readonly SQL.GraphSqlParameter[],
) => Promise<Justification[]>;
function pgIdPrefix(id: string): string {
  return [...id.replace(/^ +| +$/g, "")].slice(0, 128).join("");
}
function readNodesByExactIds(
  read: ReadRows,
  graphId: string,
  signal: AbortSignal,
  nodeIds: readonly string[],
  page: { readonly limit: number; readonly afterId?: string },
) {
  if (!nodeIds.length) return Promise.resolve([]);
  const prefixes = [...new Set(nodeIds.map(pgIdPrefix))];
  const rawIds = [...new Set(nodeIds)];
  const afterId = page.afterId;
  const params: SQL.GraphSqlParameter[] = [graphId, prefixes, rawIds];
  if (afterId !== undefined) params.push(afterId);
  params.push(page.limit);
  return read(signal, SQL.selectNodesByExactIds(afterId !== undefined, true), params);
}
function nodeReader(svc: Storage, read: ReadRows): NonNullable<GraphStorage["readNodes"]> {
  return (scope, nodeType, signal, fields, page) => {
    const { graphId } = scope;
    if (page?.nodeIds !== undefined && nodeType === undefined && !fields?.length)
      return readNodesByExactIds(read, graphId, signal, page.nodeIds, page);
    if (nodeType === undefined) return readUntypedNodes(svc, read, scope, signal, fields);
    return read(signal, ...nodeLookup(graphId, nodeType, fields, page));
  };
}
function readUntypedNodes(
  svc: Storage,
  read: ReadRows,
  scope: Parameters<GraphStorage["read"]>[0],
  signal: AbortSignal,
  fields: Parameters<NonNullable<GraphStorage["readNodes"]>>[3],
) {
  const key = fields?.[0];
  return fields?.length === 1 && key && SQL.isIdentityField(key.field) && !key.ignoreCase
    ? read(signal, SQL.selectNodeIdentity(key.field), [scope.graphId, key.value.trim()])
    : createSnapshotReader(svc)(scope, signal);
}
function prefixUpperBound(prefix: string): string | null {
  const chars = Array.from(prefix);
  for (let i = chars.length - 1; i >= 0; i--) {
    const cp = chars[i]?.codePointAt(0);
    if (cp === undefined || cp >= 0x10ffff) continue;
    const next = cp === 0xd7ff ? 0xe000 : cp + 1;
    return chars.slice(0, i).join("") + String.fromCodePoint(next);
  }
  return null;
}
const permittedTypes = (types: readonly string[] | undefined) => (!types || types.includes("*") ? null : [...types]);
function searchParams(graphId: string, input: Parameters<NonNullable<GraphStorage["search"]>>[1]) {
  const { type = null, fields = {}, query = "", path, after = null, allowed, limit } = input;
  const root = path?.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "") ?? null;
  return [
    graphId,
    new Date().toISOString(),
    permittedTypes(allowed),
    type,
    JSON.stringify(fields),
    query.toLowerCase(),
    root,
    after,
    limit,
  ];
}
function progressiveQueries(svc: Storage): Pick<GraphStorage, "observe" | "search"> {
  return {
    async observe({ graphId }, allowed, signal) {
      const [row] = await query(svc, signal, SQL.OBSERVE_GRAPH, [
        graphId,
        new Date().toISOString(),
        permittedTypes(allowed),
      ]);
      if (!row) throw new Error("Invalid graph observation");
      return graphObservation.parse({
        types: row.types,
        relations: row.relations,
        freshness: {
          verifiedAt: typeof row.verified_at === "string" ? row.verified_at : null,
          commitSha: typeof row.commit_sha === "string" ? row.commit_sha : null,
        },
      });
    },
    search: async ({ graphId }, input, signal) => {
      const rows = await query(svc, signal, SQL.SEARCH_GRAPH, searchParams(graphId, input));
      return { total: Number(rows[0]?.total ?? 0), items: rows.filter((row) => row.id !== null).map(toJustification) };
    },
  };
}
function createPgGraphStorage(
  svc: Storage,
  broker?: Queue,
  isEventRegistered?: (topic: string) => boolean,
  live?: PlatformEvents,
  route?: Route,
): GraphStorage {
  const readTx = async (sig: AbortSignal, sql: string, params: readonly SQL.GraphSqlParameter[]) =>
    (await query(svc, sig, sql, params)).map(toJustification);
  return {
    async transaction(scope, signal, work) {
      const res = await svc.transaction(signal, async (tx, handle) => {
        await tx.query(SQL.LOCK_GRAPH, ["madarch_graph", scope.graphId]);
        const routing = broker && route ? routedQueue(broker, tx, route) : broker;
        await work(makeGraphTx(tx, handle, scope.graphId, svc, routing, isEventRegistered, live));
      });
      rethrowGraphRollback(res);
      return { outcome: res.outcome };
    },
    read: createSnapshotReader(svc),
    ...countMethods(svc),
    ...progressiveQueries(svc),
    supportsNodeIds: true,
    readNodes: nodeReader(svc, readTx),
    readNodePage: (scope, q, at, signal) =>
      runNodePageQuery(
        (sig, sql, params) => query(svc, sig, sql, params),
        toJustification,
        scope.graphId,
        q,
        at,
        SQL_DATE,
        signal,
      ),
    readEdges: ({ graphId }, endpointIds, signal, page) => {
      const ids = typeof endpointIds === "string" ? [endpointIds] : [...new Set(endpointIds)];
      if (!ids.length) return Promise.resolve([]);
      const afterId = page?.afterId;
      const limit = page?.limit;
      const params: SQL.GraphSqlParameter[] = [graphId, ids];
      if (afterId !== undefined) params.push(afterId);
      if (limit !== undefined) params.push(limit);
      return readTx(signal, SQL.selectEndpointEdges(afterId !== undefined, limit !== undefined), params);
    },
    getByIds: (scope, ids, signal) =>
      ids.length ? readTx(signal, SQL.SELECT_BY_IDS, [scope.graphId, [...ids]]) : Promise.resolve([]),
    getByIdPrefix: (scope, prefix, signal, page) => {
      if (!prefix.length) return Promise.resolve([]);
      const upper = prefixUpperBound(prefix);
      const limit = page?.limit ?? null;
      const afterId = page?.afterId;
      const at = page?.at;
      const params: SQL.GraphSqlParameter[] = [scope.graphId, prefix];
      if (afterId !== undefined) params.push(afterId);
      if (upper !== null) params.push(upper);
      params.push(limit);
      if (at !== undefined) params.push(new Date(at).toISOString(), SQL_DATE);
      return readTx(signal, SQL.selectByIdPrefix(upper === null, afterId !== undefined, at !== undefined), params);
    },
    listEvents: (sc, q, sig) =>
      svc.eventLog ? svc.eventLog.list({ workspaceId: sc.graphId, ...q }, sig) : Promise.resolve({ items: [] }),
  };
}
const migrationFailed = ({ cause: error }: ErrorOptions) =>
  error instanceof MigrationChecksumMismatchError
    ? error
    : new Error("Graph storage migration failed", { cause: error });

export function createPostgresGraphStorage(
  automationEvents = false,
  isEventRegistered?: (topic: string) => boolean,
  live = false,
  route?: Route,
): Plugin {
  const setup: Plugin["setup"] = async (ctx) => {
    const svc = ctx.get(storage);
    if (!svc) throw new Error("Storage service unavailable");
    const run = (id: string, sum: string, ddls: readonly string[]) =>
      svc.migrate(id, sum, async (tx) => {
        for (const d of ddls) await tx.query(d);
      });
    try {
      await run(SQL.MIGRATION_ID, SQL.MIGRATION_CHECKSUM, [SQL.CREATE_JUSTIFICATIONS_DDL, SQL.CREATE_RECEIPTS_DDL]);
      await run(SQL.REVISION_MIGRATION_ID, SQL.REVISION_MIGRATION_CHECKSUM, SQL.REVISION_DDL);
      await run(SQL.LOOKUP_INDEX_MIGRATION_ID, SQL.LOOKUP_INDEX_MIGRATION_CHECKSUM, SQL.LOOKUP_DDL);
      await run(SQL.ID_PREFIX_INDEX_MIGRATION_ID, SQL.ID_PREFIX_INDEX_MIGRATION_CHECKSUM, SQL.ID_PREFIX_INDEX_DDL);
      await run(SQL.IDENTITY_INDEX_MIGRATION_ID, SQL.IDENTITY_INDEX_MIGRATION_CHECKSUM, SQL.IDENTITY_INDEX_DDL);
      await run(SQL.EDGE_ID_INDEX_MIGRATION_ID, SQL.EDGE_ID_INDEX_MIGRATION_CHECKSUM, SQL.EDGE_ID_INDEX_DDL);
    } catch (error) {
      throw migrationFailed({ cause: error });
    }
    ctx.provide(
      graphStorage,
      createPgGraphStorage(
        svc,
        automationEvents ? ctx.get(queue) : undefined,
        isEventRegistered,
        live ? ctx.get(platformEvents) : undefined,
        route,
      ),
    );
  };
  const requires = [storage, ...(automationEvents ? [queue] : []), ...(live ? [platformEvents] : [])];
  if (live) {
    return {
      manifest: {
        version: "0.1.0",
        id: "graph-storage-postgres",
        requires,
        provides: [{ ...graphStorage, extensions: [graphCommitted] }],
      },
      setup,
    };
  }
  return {
    manifest: { version: "0.1.0", id: "graph-storage-postgres", requires, provides: [graphStorage] },
    setup,
  };
}
