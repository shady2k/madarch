import type { Plugin } from "@madarch/plugin-api";
import {
  graph,
  GRAPH_EVENTS,
  GRAPH_DEFAULT_LIMIT,
  GRAPH_MAX_LIMIT,
  graphStorage,
  type Graph,
  type GraphStorage,
  type GraphValue,
} from "@madarch/contract-graph";
import type { Justification as J, Query, Scope } from "@madarch/contract-graph";
import { batchTranslationProgress, checkScope, listBatchTranslationTargets, write } from "./write.ts";
import { atomicGraphStorage } from "./atomic.ts";
import { queryNodePage } from "./node-page.ts";
import {
  bodyOf,
  extractDeclaredFragments,
  fragmentDigestWithRefs,
  isLive,
  kindOf,
  obj,
  type Row,
} from "./grounding.ts";
import { isVisible } from "./placement.ts";
type CursorEntry = {
  readonly scopeKey: string;
  readonly offset: number;
  readonly afterId?: string;
  readonly at: number;
};
type FieldSpec = NonNullable<Query["nodeFields"]>[number];
const isStr = (x: GraphValue | undefined): x is string => typeof x === "string";
const nonempty = (x: GraphValue | undefined) => isStr(x) && x.length > 0;
const norm = (v: string, ic?: boolean) => (ic ? v.trim().toLowerCase() : v.trim());
const badField = (p?: FieldSpec) =>
  !p || !nonempty(p.field) || !isStr(p.value) || !(p.ignoreCase === undefined || typeof p.ignoreCase === "boolean");
const badFields = (fs: Query["nodeFields"]) => fs !== undefined && (!Array.isArray(fs) || fs.some(badField));
const unwrap = (i: J) => (/^(node|edge|overlay):/.test(i.id) ? i.fact : i);
const badIdList = (ids?: readonly string[]) => ids !== undefined && (!Array.isArray(ids) || !ids.every(nonempty));
function checkEdgeQuery(q: Query) {
  if (q.edgeEndpointId !== undefined && !nonempty(q.edgeEndpointId)) throw new Error("Invalid edgeEndpointId");
  if (badIdList(q.edgeEndpointIds)) throw new Error("Invalid edgeEndpointIds");
}
function checkQuery(q: Query) {
  if (q.asOf !== undefined && !Number.isFinite(Date.parse(q.asOf))) throw new Error("Invalid asOf");
  if (q.idPrefix !== undefined && !nonempty(q.idPrefix)) throw new Error("Invalid idPrefix");
  checkEdgeQuery(q);
  if (badIdList(q.nodeIds)) throw new Error("Invalid nodeIds");
  if (badFields(q.nodeFields)) throw new Error("Invalid nodeFields");
}
type ReadFact = { kind: string | undefined; value: Row };
const normalizedNodeIds = (q: Query): readonly string[] | undefined =>
  q.nodeIds === undefined ? undefined : [...new Set(q.nodeIds)].sort();
const mNode = (f: ReadFact, type?: string) =>
  type === undefined || (f.kind === "node" && f.value["entityType"] === type);
const mNodeIds = (f: ReadFact, nodeIds?: readonly string[]) =>
  !nodeIds || (f.kind === "node" && isStr(f.value["id"]) && nodeIds.includes(f.value["id"]));
function normalizedEdgeEndpoints(q: Query): readonly string[] | undefined {
  if (q.edgeEndpointId === undefined && q.edgeEndpointIds === undefined) return undefined;
  const ids = [...(q.edgeEndpointId === undefined ? [] : [q.edgeEndpointId]), ...(q.edgeEndpointIds ?? [])];
  return [...new Set(ids)].sort();
}
const mEdge = (f: ReadFact, ids?: readonly string[], allVersions?: boolean) =>
  !ids ||
  (f.kind === "edge" && (allVersions === true || ids.some((id) => f.value["fromId"] === id || f.value["toId"] === id)));
const mOne = (row: Row, p: FieldSpec) => {
  const v = row[p.field];
  return isStr(v) && norm(v, p.ignoreCase) === norm(p.value, p.ignoreCase);
};
const mFields = (f: ReadFact, fs?: Query["nodeFields"]) =>
  !fs || (f.kind === "node" && fs.every((p) => mOne(f.value, p)));
function readByIds(st: GraphStorage, sc: Scope, ids: readonly string[], sig: AbortSignal) {
  if (!Array.isArray(ids) || !ids.every(nonempty)) throw new Error("Invalid ids");
  const u = new Set(ids);
  if (!u.size) return Promise.resolve([]);
  return st.getByIds?.(sc, [...u], sig) ?? st.read(sc, sig).then((rs) => rs.filter((i) => u.has(i.id)));
}
function readByIdPrefix(st: GraphStorage, sc: Scope, prefix: string, sig: AbortSignal) {
  if (!nonempty(prefix)) throw new Error("Invalid idPrefix");
  return (
    st.getByIdPrefix?.(sc, prefix, sig) ?? st.read(sc, sig).then((rs) => rs.filter((i) => i.id.startsWith(prefix)))
  );
}
const edgeArg = (ids: readonly string[]): string | readonly string[] =>
  ids.length === 1 && ids[0] !== undefined ? ids[0] : ids;
function matchesEndpoint(val: Row, epSet: ReadonlySet<string>): boolean {
  return (isStr(val["fromId"]) && epSet.has(val["fromId"])) || (isStr(val["toId"]) && epSet.has(val["toId"]));
}
function filterEdgeVersions(rows: readonly J[], endpoints: readonly string[]): J[] {
  const epSet = new Set(endpoints);
  const candidateIds = new Set<string>();
  for (const row of rows) {
    const fact = obj(row.fact);
    const val = obj(fact["value"]);
    if (fact["kind"] === "edge" && isStr(val["id"]) && matchesEndpoint(val, epSet)) candidateIds.add(val["id"]);
  }
  return rows.filter((row) => {
    const fact = obj(row.fact);
    const id = obj(fact["value"])["id"];
    return fact["kind"] === "edge" && isStr(id) && candidateIds.has(id);
  });
}
const readEndpointRows = (st: GraphStorage, sc: Scope, ids: readonly string[], sig: AbortSignal) =>
  ids.length && st.readEdges
    ? st.readEdges(sc, edgeArg(ids), sig)
    : ids.length
      ? st.read(sc, sig).then((rs) => filterEdgeVersions(rs, ids))
      : Promise.resolve([]);
const readByNodeIdsFallback = (st: GraphStorage, sc: Scope, nodeIds: readonly string[], sig: AbortSignal) =>
  nodeIds.length ? st.read(sc, sig) : Promise.resolve([]);
const isNodeFieldQuery = (q: Query) => q.nodeType !== undefined || q.nodeFields !== undefined;
function readRows(st: GraphStorage, sc: Scope, q: Query, sig: AbortSignal) {
  if (q.ids !== undefined) return readByIds(st, sc, q.ids, sig);
  if (q.idPrefix !== undefined) return readByIdPrefix(st, sc, q.idPrefix, sig);
  if (q.nodeIds !== undefined) return readByNodeIdsFallback(st, sc, q.nodeIds, sig);
  const endpoints = normalizedEdgeEndpoints(q);
  if (endpoints !== undefined && st.readEdges) return readEndpointRows(st, sc, endpoints, sig);
  return isNodeFieldQuery(q) && st.readNodes ? st.readNodes(sc, q.nodeType, sig, q.nodeFields) : st.read(sc, sig);
}
const continuation = (afterId?: string) => (afterId === undefined ? {} : { afterId });
const pageReader = (st: GraphStorage, q: Query) =>
  q.ids ||
  q.idPrefix !== undefined ||
  q.nodeIds !== undefined ||
  normalizedEdgeEndpoints(q) !== undefined ||
  q.nodeType === undefined
    ? undefined
    : st.readNodes?.bind(st);

const MAX_PREFIX_BATCH = 1024;
function prefixPageReader(st: GraphStorage, q: Query) {
  if (
    q.ids !== undefined ||
    q.nodeType !== undefined ||
    normalizedEdgeEndpoints(q) !== undefined ||
    q.nodeFields !== undefined
  )
    return undefined;
  const prefix = q.idPrefix;
  const read = st.getByIdPrefix?.bind(st);
  if (prefix === undefined || !read) return undefined;
  return (sc: Scope, sig: AbortSignal, options: NonNullable<Parameters<typeof read>[3]>) =>
    read(sc, prefix, sig, options);
}

function collectPrefixRows(rows: J[], batch: readonly J[], q: Query, at: number, limit: number): boolean {
  let filtered = false;
  for (const item of batch) {
    if (!matchesRead(item, q, at)) filtered = true;
    else if (rows.length <= limit) rows.push(item);
  }
  return filtered;
}

const lastRowId = (rows: readonly J[]) => rows.at(-1)?.id;

async function readPrefixPage(
  st: GraphStorage,
  sc: Scope,
  q: Query,
  sig: AbortSignal,
  limit: number,
  at: number,
  afterId?: string,
) {
  const read = prefixPageReader(st, q);
  if (!read) return undefined;
  const rows: J[] = [];
  let fetchLimit = limit + 1;
  while (rows.length <= limit) {
    const batch = await read(sc, sig, {
      limit: fetchLimit,
      at,
      ...continuation(afterId),
    });
    if (batch.length > fetchLimit || batch.some((item) => item.id === afterId)) return undefined;
    const filtered = collectPrefixRows(rows, batch, q, at, limit);
    if (batch.length < fetchLimit) break;
    const next = lastRowId(batch);
    if (next === undefined) return undefined;
    afterId = next;
    const needed = limit + 1 - rows.length;
    fetchLimit = filtered ? Math.min(Math.max(needed, fetchLimit * 2), MAX_PREFIX_BATCH) : needed;
  }
  return rows;
}
const onlyEdgeQuery = (q: Query) =>
  q.ids === undefined &&
  q.nodeIds === undefined &&
  q.idPrefix === undefined &&
  q.nodeType === undefined &&
  q.nodeFields === undefined;
function edgePageReader(st: GraphStorage, q: Query) {
  if (!onlyEdgeQuery(q)) return undefined;
  const endpoints = normalizedEdgeEndpoints(q);
  const read = st.readEdges?.bind(st);
  if (endpoints === undefined || !read) return undefined;
  return (sc: Scope, sig: AbortSignal, page: { readonly limit: number; readonly afterId?: string }) =>
    endpoints.length ? read(sc, edgeArg(endpoints), sig, page) : Promise.resolve([]);
}
async function readEdgePage(
  st: GraphStorage,
  sc: Scope,
  q: Query,
  sig: AbortSignal,
  limit: number,
  at: number,
  afterId?: string,
) {
  const read = edgePageReader(st, q);
  if (!read) return undefined;
  const rows: J[] = [];
  while (rows.length <= limit) {
    const wanted = limit + 1 - rows.length;
    const batch = await read(sc, sig, { limit: wanted, ...continuation(afterId) });
    if (batch.length > wanted || batch.some((item) => item.id === afterId)) return undefined;
    rows.push(...batch.filter((item) => matchesRead(item, q, at)));
    if (batch.length < wanted) break;
    const next = lastRowId(batch);
    if (next === undefined) return undefined;
    afterId = next;
  }
  return rows;
}
const isExactNodeIdsQuery = (q: Query) =>
  q.ids === undefined &&
  q.nodeIds !== undefined &&
  q.idPrefix === undefined &&
  q.nodeType === undefined &&
  !q.nodeFields?.length;
function nodeIdsPageReader(st: GraphStorage, q: Query) {
  const nodeIds = normalizedNodeIds(q);
  const read = st.readNodes?.bind(st);
  if (nodeIds === undefined || !read || !st.supportsNodeIds) return undefined;
  return { nodeIds, read };
}
async function collectKeysetRows(
  fetchBatch: (wanted: number, afterId?: string) => Promise<readonly J[]>,
  q: Query,
  limit: number,
  at: number,
  afterId?: string,
) {
  const rows: J[] = [];
  while (rows.length <= limit) {
    const wanted = limit + 1 - rows.length;
    const batch = await fetchBatch(wanted, afterId);
    if (batch.length > wanted || batch.some((item) => item.id === afterId)) return undefined;
    rows.push(...batch.filter((item) => matchesRead(item, q, at)));
    if (batch.length < wanted) break;
    const next = lastRowId(batch);
    if (next === undefined) return undefined;
    afterId = next;
  }
  return rows;
}
function readNodeIdsPage(
  st: GraphStorage,
  sc: Scope,
  q: Query,
  sig: AbortSignal,
  limit: number,
  at: number,
  afterId?: string,
) {
  const reader = nodeIdsPageReader(st, q);
  if (!reader) return Promise.resolve(undefined);
  if (!reader.nodeIds.length) return Promise.resolve([]);
  return collectKeysetRows(
    (wanted, after) =>
      reader.read(sc, undefined, sig, undefined, { limit: wanted, nodeIds: reader.nodeIds, ...continuation(after) }),
    q,
    limit,
    at,
    afterId,
  );
}
function readKeysetPage(
  st: GraphStorage,
  sc: Scope,
  q: Query,
  sig: AbortSignal,
  limit: number,
  at: number,
  afterId?: string,
) {
  if (isExactNodeIdsQuery(q)) return readNodeIdsPage(st, sc, q, sig, limit, at, afterId);
  if (q.ids === undefined && q.idPrefix !== undefined && st.getByIdPrefix) {
    return readPrefixPage(st, sc, q, sig, limit, at, afterId);
  }
  if (q.ids === undefined && normalizedEdgeEndpoints(q) !== undefined && st.readEdges) {
    return readEdgePage(st, sc, q, sig, limit, at, afterId);
  }
  return readNodePage(st, sc, q, sig, limit, at, afterId);
}
async function readNodePage(
  st: GraphStorage,
  sc: Scope,
  q: Query,
  sig: AbortSignal,
  limit: number,
  at: number,
  afterId?: string,
) {
  const read = pageReader(st, q);
  if (!read) return undefined;
  const rows: J[] = [];
  while (rows.length <= limit) {
    const wanted = limit + 1 - rows.length;
    const batch = await read(sc, q.nodeType, sig, q.nodeFields, {
      limit: wanted,
      ...continuation(afterId),
    });
    if (batch.length > wanted || batch.some((item) => item.id === afterId)) return undefined;
    rows.push(...batch.filter((item) => matchesRead(item, q, at)));
    if (batch.length < wanted) break;
    const next = lastRowId(batch);
    afterId = next;
  }
  return rows;
}
const matchAll = (f: ReadFact, q: Query) =>
  f.kind !== "overlay" &&
  mNode(f, q.nodeType) &&
  mNodeIds(f, normalizedNodeIds(q)) &&
  mEdge(f, normalizedEdgeEndpoints(q), q.edgeEndpointIds !== undefined) &&
  mFields(f, q.nodeFields);
const bare = (q: Query) =>
  q.idPrefix === undefined &&
  q.nodeIds === undefined &&
  q.nodeType === undefined &&
  normalizedEdgeEndpoints(q) === undefined &&
  q.nodeFields === undefined;
const matchOverlay = (i: J, q: Query) => kindOf(i) === "overlay" && q.ids?.includes(i.id) && bare(q);

function readFact(item: J, q: Query): ReadFact {
  const fact = obj(q.includeJustifications ? item.fact : unwrap(item));
  const kind = fact["kind"];
  return { kind: isStr(kind) ? kind : undefined, value: obj(fact["value"]) };
}
function runScoped<T>(sc: Scope, sig: AbortSignal, fn: () => Promise<T>): Promise<T> {
  checkScope(sc);
  sig.throwIfAborted();
  return fn().then((out) => (sig.throwIfAborted(), out));
}
const matchesRead = (item: J, q: Query, at: number) =>
  isVisible(item, at) &&
  (q.idPrefix === undefined || item.id.startsWith(q.idPrefix)) &&
  (q.ids === undefined || q.ids.includes(item.id)) &&
  (matchOverlay(item, q) || matchAll(readFact(item, q), q));

type Cursors = Map<string, CursorEntry>;
const cursorKey = (sc: Scope, q: Query) =>
  JSON.stringify([
    sc.graphId,
    sc.subject,
    sc.revision,
    q.ids,
    q.idPrefix,
    q.nodeType,
    normalizedNodeIds(q),
    normalizedEdgeEndpoints(q),
    q.nodeFields,
    q.asOf,
    q.includeJustifications,
  ]);
const readTime = (asOf?: string) => (asOf === undefined ? Date.now() : Date.parse(asOf));
function cursorPosition(cs: Cursors, cursor: string | undefined, key: string) {
  if (cursor === undefined) return undefined;
  const saved = cs.get(cursor);
  if (saved?.scopeKey !== key) throw new Error("Invalid cursor");
  return saved;
}
function pageLimit(limit?: number) {
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) throw new Error("Invalid limit");
  return Math.min(limit ?? GRAPH_DEFAULT_LIMIT, GRAPH_MAX_LIMIT);
}
function pagePosition(cs: Cursors, sc: Scope, q: Query) {
  const limit = pageLimit(q.limit);
  const key = cursorKey(sc, q);
  const saved = cursorPosition(cs, q.cursor, key);
  const at = saved?.at ?? readTime(q.asOf);
  const start = saved?.offset ?? 0;
  return { limit, key, at, start, afterId: saved?.afterId };
}

function finishPage(cs: Cursors, q: Query, rows: J[], position: CursorEntry, limit: number, keyset: boolean) {
  if (q.cursor) cs.delete(q.cursor);
  const page = rows.slice(0, limit);
  const items = structuredClone(q.includeJustifications ? page : page.map(unwrap));
  const last = page.at(-1);
  if (rows.length <= limit || !last) return { items };
  const cursor = crypto.randomUUID();
  cs.set(cursor, { ...position, ...(keyset ? { afterId: last.id } : {}) });
  return { items, cursor };
}

async function readPage(st: GraphStorage, cs: Cursors, sc: Scope, q: Query, sig: AbortSignal) {
  checkQuery(q);
  const { limit, key, at, start, afterId } = pagePosition(cs, sc, q);
  const keyset = await runScoped(sc, sig, () => readKeysetPage(st, sc, q, sig, limit, at, afterId));
  const rows =
    keyset ??
    (await runScoped(sc, sig, () => readRows(st, sc, q, sig)))
      .filter((item) => matchesRead(item, q, at))
      .slice(start, start + limit + 1);
  return finishPage(cs, q, rows, { scopeKey: key, at, offset: start + limit }, limit, keyset !== undefined);
}

function fragmentMethods(
  st: GraphStorage,
  policy: Parameters<typeof write>[3],
): Pick<Graph, "fragmentDigests" | "digestFragments" | "digestNewBinding"> {
  const digestFragments: NonNullable<Graph["digestFragments"]> = async (value, fields) => {
    const row = obj(value);
    const blocks = (policy?.(row)?.groundingBlocks ?? []).filter(({ field }) => fields.includes(field));
    return Promise.all(
      extractDeclaredFragments(row, blocks).map(async ({ field, id, text }) => ({
        field,
        id,
        digest: await fragmentDigestWithRefs(text),
      })),
    );
  };
  return {
    async fragmentDigests(scope, entity, fields, signal) {
      const [row] = await readByIds(st, scope, [`node:${entity.id}`], signal);
      if (!row || !isLive(row, Date.now())) return [];
      const value = bodyOf(row);
      if (value["id"] !== entity.id || (entity.type !== undefined && value["entityType"] !== entity.type)) return [];
      return digestFragments(value, fields);
    },
    digestFragments,
    async digestNewBinding(value, field, id) {
      const row = obj(value);
      const blocks = policy?.(row)?.groundingBlocks ?? [];
      const fragment = extractDeclaredFragments(row, blocks).find((item) => item.field === field && item.id === id);
      return fragment?.text.trim() ? fragmentDigestWithRefs(fragment.text) : undefined;
    },
  };
}

function createBackend(
  storage: GraphStorage,
  allows: Parameters<typeof write>[1],
  policy: Parameters<typeof write>[3],
): Graph {
  const cs = new Map<string, CursorEntry>();
  const { atomic, storage: st, inAtomic } = atomicGraphStorage(storage, policy);
  return {
    atomic,
    ...fragmentMethods(st, policy),
    read: (sc, q, sig) => readPage(st, cs, sc, q, sig),
    queryNodes: (sc, q, sig) => queryNodePage(st, sc, q, sig),
    countNodes: (sc, types, at, sig) => runScoped(sc, sig, () => Promise.resolve(st.countNodes?.(sc, types, at, sig))),
    countNodesWithRevision: (sc, types, at, sig) =>
      runScoped(sc, sig, () => Promise.resolve(st.countNodesWithRevision?.(sc, types, at, sig))),
    observe: (sc, allowed, sig) => runScoped(sc, sig, async () => st.observe?.(sc, allowed, sig)),
    search: (sc, q, sig) => runScoped(sc, sig, async () => st.search?.(sc, q, sig)),
    listEvents: (sc, q, sig) => runScoped(sc, sig, async () => (await st.listEvents?.(sc, q, sig)) ?? { items: [] }),
    ...batchTranslationProgress(storage),
    listBatchTranslationTargets: listBatchTranslationTargets(storage),
    apply: write(st, allows, inAtomic, policy),
  };
}
export const createGraph = (allows?: Parameters<typeof write>[1], policy?: Parameters<typeof write>[3]): Plugin => ({
  manifest: {
    version: "0.1.0",
    id: "system.graph",
    requires: [graphStorage],
    provides: [{ ...graph, extensions: GRAPH_EVENTS }],
  },
  setup(ctx) {
    const store = ctx.get(graphStorage);
    if (store) ctx.provide(graph, createBackend(store, allows, policy));
    else throw new Error("Graph storage service unavailable");
  },
});
