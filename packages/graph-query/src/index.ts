import {
  graphBatchInput,
  graphImpactInput,
  graphNeighborsInput,
  graphSchemaInput,
  graphOperation,
  graphShowInput,
  graphTextInput,
  type SearchInput,
} from "@madarch/contract-graph/operations";
import { analyzeImpact } from "./impact.ts";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type {
  GraphObservation,
  GraphRow,
  GraphSearch,
  GraphSearchPage,
  Page,
  Query,
  Scope,
} from "@madarch/contract-graph";
import {
  batchSchema,
  emptySchema,
  impactSchema,
  neighborsSchema,
  searchSchema,
  showSchema,
  textSchema,
} from "./graph-query.operation-schemas.ts";
import { DEFAULT_SHOW_LIMIT, MAX_SHOW_LIMIT, readText, schemaFor, showNode } from "./inspect.ts";
import { batchGet, neighborEdges, pathMatches } from "./navigation.ts";
import { findNode, record, snapshotOf, summary, type Entry, type Snapshot } from "./snapshot.ts";
interface CursorStore {
  resolve(query: Query, scope: Scope): Query;
  save(page: Page, scope: Scope, signal: AbortSignal): Page;
}
interface Access {
  readonly snapshot: Snapshot;
  readonly scope: Scope;
  readonly signal: AbortSignal;
}
export type Lookup = {
  readonly ids: readonly string[];
  readonly depth?: number;
  readonly direction?: "in" | "out" | "both";
  readonly edgeTypes?: readonly string[];
  readonly target?: string;
};
type Load = (context: OperationContext, lookup?: Lookup) => Promise<Access>;
type ShowInput = {
  id: string;
  include: ("fields" | "edges" | "backlinks" | "evidence")[];
  depth?: number;
  limit?: number;
  direction: "in" | "out" | "both";
};
type TextInput = { id: string; field?: string; lineStart: number; lineEnd?: number; columnStart?: number };
type ReadMeta = Pick<OperationSpec, "name" | "description"> & {
  readonly locales: NonNullable<OperationSpec["locales"]>;
  readonly parameters: OperationSpec["inputSchema"];
};
const define = (
  name: string,
  description: string,
  locales: NonNullable<OperationSpec["locales"]>,
  parameters: ReadMeta["parameters"],
): ReadMeta => Object.freeze({ name, description, locales, parameters });
const READS = Object.freeze({
  schema: define(
    graphOperation.schema.name,
    "List observed graph types and relations, not the creation schema; use <type>.schema for creation fields.",
    { en: { title: "Graph schema" }, ru: { title: "Схема графа" } },
    emptySchema,
  ),
  search: define(
    graphOperation.search.name,
    "Search nodes with query, type, fields, path, limit and cursor (all optional).",
    { en: { title: "Search graph" }, ru: { title: "Поиск по графу" } },
    searchSchema,
  ),
  show: define(
    graphOperation.show.name,
    `Read id or key. Optional include (fields, edges, backlinks, evidence), depth (1–3), direction and limit (1–${String(MAX_SHOW_LIMIT)}, default ${String(DEFAULT_SHOW_LIMIT)} per edge section). Fields are previews. Use graph.text for full text.`,
    { en: { title: "Show record" }, ru: { title: "Просмотр записи" } },
    showSchema,
  ),
  neighbors: define(
    graphOperation.neighbors.name,
    "List direct neighbors by id or key. Filter by direction, relationTypes and nodeTypes. Defaults to both directions and 25 items; pass cursor for the next page and evidence: true for provenance.",
    { en: { title: "Graph neighbors" }, ru: { title: "Соседи узла графа" } },
    neighborsSchema,
  ),
  batch: define(
    graphOperation.batch.name,
    "Read cards in input order (up to 100 ids, 64 KiB total). Optionally select fields. Resubmit ids starting at processed if hasMore is true.",
    { en: { title: "Read graph cards" }, ru: { title: "Чтение карточек графа" } },
    batchSchema,
  ),
  impact: define(
    graphOperation.impact.name,
    "Analyze dependencies (outgoing), dependents (incoming), or both. Supply to for a shortest path.",
    { en: { title: "Analyze impact" }, ru: { title: "Анализ влияния" } },
    impactSchema,
  ),
  text: define(
    graphOperation.text.name,
    "Read text by id or key. Optional field, lineStart and lineEnd (inclusive, 1-based). Defaults to 100 lines; resume using continuation.lineStart and columnStart (UTF-16 units).",
    { en: { title: "Read record text" }, ru: { title: "Чтение текста записи" } },
    textSchema,
  ),
});
export function progressiveReadToolSchemas() {
  return Object.freeze(
    Object.values(READS).map(({ name, description, parameters }) => Object.freeze({ name, description, parameters })),
  );
}
function snippet(text: string, query: string): string {
  const start = Math.max(0, text.toLowerCase().indexOf(query) - 36);
  const fragment = text.slice(start, start + 120);
  return (start ? "…" : "") + fragment + (start + fragment.length < text.length ? "…" : "");
}
function searchItem(node: Entry, text: string | undefined, query: string) {
  const item = summary(node);
  return { ...item, snippet: snippet(text ?? item.title, query) };
}
function searchText(data: GraphRow, query: string) {
  return Object.values(data).find(
    (value): value is string => typeof value === "string" && value.toLowerCase().includes(query),
  );
}
function matches(snapshot: Snapshot, input: SearchInput) {
  const query = input.query?.toLowerCase() ?? "";
  const filters = Object.entries(input.fields ?? {});
  return [...snapshot.nodes.values()].flatMap((node) => {
    const item = summary(node);
    if (input.type && item.type !== input.type) return [];
    const data = { ...record(node.fields.fields), ...node.fields };
    if (!pathMatches(input.path, data.path, node.evidence.path)) return [];
    if (!filters.every(([key, expected]) => Object.hasOwn(data, key) && data[key] === expected)) return [];
    const matching = searchText(data, query);
    if (query && matching === undefined) return [];
    return [searchItem(node, matching, query)];
  });
}
const compareId = (a: string, b: string): number => (a < b ? -1 : Number(a !== b));

type CursorFilter = ReturnType<typeof searchFilter> | readonly (string | boolean | readonly string[])[];

function continuation(
  access: Omit<Access, "snapshot">,
  cursor: string | undefined,
  filter: CursorFilter,
  cursors: CursorStore,
) {
  const token = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  const prefix = JSON.stringify(filter) + ":";
  if (token !== undefined && !token.startsWith(prefix)) throw new Error("Invalid cursor");
  return { prefix, after: token?.slice(prefix.length) };
}

function searchFilter(input: SearchInput) {
  const { query, type, fields, path } = input;
  const filter = [query, type, Object.entries(fields ?? {}).sort(([a], [b]) => a.localeCompare(b))];
  if (path !== undefined) filter.push(path);
  return filter;
}
function searchResult(page: Page, total: number, more: boolean) {
  return { ...page, total, count: page.items.length, coverage: more ? "partial" : "complete" };
}
interface ReadSource {
  access(context: OperationContext): Omit<Access, "snapshot">;
  observe(context: OperationContext): Promise<GraphObservation | undefined>;
  search(context: OperationContext, query: GraphSearch): Promise<GraphSearchPage | undefined>;
  digestFragments?(
    value: GraphRow,
    fields: readonly string[],
  ): Promise<readonly { field: string; id: string; digest: string }[]>;
}
function renderSearchPage(page: GraphSearchPage, input: SearchInput) {
  const snapshot = snapshotOf(page.items);
  const query = input.query?.toLowerCase() ?? "";
  const items = [...snapshot.nodes.values()].map((node) =>
    searchItem(node, searchText({ ...record(node.fields.fields), ...node.fields }, query), query),
  );
  return { snapshot, items, total: page.total };
}
async function fallbackSearch(load: Load, context: OperationContext, input: SearchInput, after?: string) {
  const { snapshot } = await load(context);
  const found = matches(snapshot, input);
  const items = found.filter((item) => after === undefined || compareId(item.id, after) > 0);
  items.sort((a, b) => compareId(a.id, b.id));
  return { snapshot, items, total: found.length };
}
function saveSearch(
  access: Omit<Access, "snapshot">,
  cursors: CursorStore,
  prefix: string,
  limit: number,
  result: ReturnType<typeof renderSearchPage>,
) {
  const items = result.items.slice(0, limit);
  const last = items.at(-1);
  const more = result.items.length > items.length;
  const saved = cursors.save(
    { items, ...(more && last ? { cursor: `${prefix}${last.id}` } : {}) },
    access.scope,
    access.signal,
  );
  return { ...searchResult(saved, result.total, more), freshness: freshness(result.snapshot) };
}
function collectionInput({ query, fields, offset = 0, limit = 20, sort, relations, filter }: SearchInput) {
  return {
    offset,
    limit,
    ...(query && { search: query }),
    ...(fields && { where: fields }),
    ...(sort && { sort }),
    ...(relations && { relations }),
    ...(filter === undefined ? {} : { filter }),
  };
}

function hasCollectionField(collection: object, field: string): boolean {
  return "fieldKeys" in collection && Array.isArray(collection.fieldKeys) && collection.fieldKeys.includes(field);
}

function validateCollectionType(type: string, sort: SearchInput["sort"], context: OperationContext) {
  const schema = context.visibleEntitySchemas?.().get(type);
  if (!schema) throw new Error("Collection type unavailable");
  if (!sort || ["id", "shortId", "summary"].includes(sort.field)) return;
  const { collection } = schema;
  if (collection !== null && typeof collection === "object" && hasCollectionField(collection, sort.field)) return;
  throw new Error("Unknown collection sort field");
}

function searchCollection(input: SearchInput, context: OperationContext) {
  const { type, cursor, path, relations, sort } = input;
  if (!type || cursor !== undefined || path !== undefined || !context.readEntityList)
    throw new Error("Collection search requires a type and accepts offset pagination");
  if (relations?.length && context.principal.types !== undefined)
    throw new Error("Relation filters require workspace access");
  validateCollectionType(type, sort, context);
  return context.readEntityList(type, collectionInput(input), context.signal);
}

function isCollectionSearch(input: SearchInput): boolean {
  return input.offset !== undefined || Boolean(input.sort || input.relations || input.filter);
}

function searchOperation(load: Load, cursors: CursorStore, source?: ReadSource): OperationSpec {
  const op = readSpec(READS.search);
  return {
    ...op,
    async handler(raw, context) {
      const { cursor, ...input } = raw as SearchInput;
      if (isCollectionSearch(input)) return searchCollection(raw as SearchInput, context);
      const limit = input.limit ?? 20;
      const access = source?.access(context) ?? (await load(context));
      const { prefix, after } = continuation(access, cursor, searchFilter(input), cursors);
      const page = await source?.search(context, {
        ...input,
        limit: limit + 1,
        ...(after === undefined ? {} : { after }),
      });
      const result = page ? renderSearchPage(page, input) : await fallbackSearch(load, context, input, after);
      return saveSearch(access, cursors, prefix, limit, result);
    },
  };
}

function paginate(
  access: Access,
  found: { id: string }[],
  cursor: string | undefined,
  filter: CursorFilter,
  limit: number,
  cursors: CursorStore,
) {
  const { prefix, after } = continuation(access, cursor, filter, cursors);
  found.sort((a, b) => compareId(a.id, b.id));
  const remaining = after === undefined ? found : found.filter((item) => compareId(item.id, after) > 0);
  const items = remaining.slice(0, limit);
  const last = items.at(-1);
  const more = remaining.length > items.length;
  const page = cursors.save(
    {
      items,
      ...(more && last ? { cursor: `${prefix}${last.id}` } : {}),
    },
    access.scope,
    access.signal,
  );
  return {
    ...page,
    total: found.length,
    hasMore: more,
  };
}

function sourceMarker(evidence: GraphRow) {
  const { verifiedAt, commitSha } = evidence;
  if (typeof verifiedAt !== "string" || !Number.isFinite(Date.parse(verifiedAt))) return undefined;
  return { verifiedAt, commitSha: typeof commitSha === "string" ? commitSha : null };
}
function sameTimeMarker(marker: NonNullable<ReturnType<typeof sourceMarker>>, latest: ReturnType<typeof sourceMarker>) {
  return latest?.commitSha === marker.commitSha ? marker : { ...marker, commitSha: null };
}
function freshness(snapshot: Snapshot) {
  let latest: ReturnType<typeof sourceMarker>;
  for (const entries of [snapshot.nodes, snapshot.edges]) {
    for (const { evidence } of entries.values()) {
      const marker = sourceMarker(evidence);
      if (!marker) continue;
      const delta = latest ? Date.parse(marker.verifiedAt) - Date.parse(latest.verifiedAt) : 1;
      if (delta > 0) latest = marker;
      else if (delta === 0) latest = sameTimeMarker(marker, latest);
    }
  }
  return latest ?? { verifiedAt: null, commitSha: null };
}

function impactOffset(
  access: Access,
  input: ReturnType<typeof graphImpactInput.parse>,
  revision: string,
  cursors: CursorStore,
) {
  const { id, to, direction, depth, edgeTypes, entityTypes, cursor } = input;
  const prefix = JSON.stringify([id, to, direction, depth, edgeTypes, entityTypes, revision]) + ":";
  const saved = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  if (saved !== undefined && !saved.startsWith(prefix)) throw new Error("Impact cursor expired; restart analysis");
  return { prefix, offset: saved === undefined ? 0 : Number(saved.slice(prefix.length)) };
}

function impactDirection(direction: ReturnType<typeof graphImpactInput.parse>["direction"]): "in" | "out" | "both" {
  if (direction === "dependencies") return "out";
  if (direction === "dependents") return "in";
  return "both";
}

function impactLookup(input: ReturnType<typeof graphImpactInput.parse>): Lookup {
  return {
    ids: [input.id, ...(input.to === undefined ? [] : [input.to])],
    depth: input.depth ?? (input.to === undefined ? 3 : 20),
    direction: impactDirection(input.direction),
    ...(input.edgeTypes === undefined ? {} : { edgeTypes: input.edgeTypes }),
    ...(input.to === undefined ? {} : { target: input.to }),
  };
}

function impact(access: Access, input: ReturnType<typeof graphImpactInput.parse>, cursors: CursorStore) {
  const { items, ...summary } = analyzeImpact(access.snapshot, input);
  const { prefix, offset } = impactOffset(access, input, summary.revision, cursors);
  const page = items.slice(offset, offset + (input.limit ?? 20));
  const response = (next?: string) => ({
    revision: summary.revision,
    ...(offset === 0 && { countsByDepth: summary.countsByDepth, countsByType: summary.countsByType }),
    items: page,
    truncated: offset + page.length < items.length,
    ...(next && { cursor: next }),
  });
  const size = () => new TextEncoder().encode(JSON.stringify(response("00000000-0000-0000-0000-000000000000"))).length;
  while (page.length > 1 && size() > 32_768) page.pop();
  if (size() > 32_768) throw new Error("Impact result exceeds the response size limit");
  const next = offset + page.length;
  const stored = cursors.save(
    { items: [], ...(next < items.length && { cursor: prefix + String(next) }) },
    access.scope,
    access.signal,
  );
  return response(stored.cursor);
}

function readSpec({ name, description, locales, parameters }: ReadMeta): Omit<OperationSpec, "handler"> {
  return { name, description, locales, permission: "graph.read", mode: "read", inputSchema: parameters };
}

function readOp<T>(
  load: Load,
  meta: ReadMeta,
  run: (access: Access, input: T, context: OperationContext) => object | Promise<object>,
  opts: {
    parse: (input: Parameters<OperationSpec["handler"]>[0]) => T;
    validate?: NonNullable<OperationSpec["validate"]>;
    target?: (input: T) => Lookup;
    freshness?: false;
  },
): OperationSpec {
  return Object.freeze({
    ...readSpec(meta),
    ...(opts.validate ? { validate: opts.validate } : {}),
    handler: async (input: Parameters<OperationSpec["handler"]>[0], context: OperationContext) => {
      const parsed = opts.parse(input);
      const access = await load(context, opts.target?.(parsed));
      return {
        ...(await run(access, parsed, context)),
        ...(opts.freshness !== false && { freshness: freshness(access.snapshot) }),
      };
    },
  });
}
function normalizeShow(value: ReturnType<typeof graphShowInput.parse>): ShowInput {
  return {
    id: value.id,
    include: value.include ?? ["fields", "edges", "backlinks", "evidence"],
    ...(value.depth === undefined ? {} : { depth: value.depth }),
    direction: value.direction ?? "both",
    ...(value.limit === undefined ? {} : { limit: value.limit }),
  };
}
function normalizeText(value: ReturnType<typeof graphTextInput.parse>): TextInput {
  return {
    id: value.id,
    ...(value.field === undefined ? {} : { field: value.field }),
    lineStart: value.lineStart ?? 1,
    ...(value.columnStart === undefined ? {} : { columnStart: value.columnStart }),
    ...(value.lineEnd === undefined ? {} : { lineEnd: value.lineEnd }),
  };
}
function neighborsOperation(load: Load, cursors: CursorStore) {
  return readOp<ReturnType<typeof graphNeighborsInput.parse>>(
    load,
    READS.neighbors,
    (access, input) => {
      const {
        id,
        direction = "both",
        relationTypes,
        nodeTypes,
        evidence = false,
        cursor,
        limit = DEFAULT_SHOW_LIMIT,
      } = input;
      const filter = [
        "neighbors",
        id,
        direction,
        [...new Set(relationTypes)].sort(),
        [...new Set(nodeTypes)].sort(),
        evidence,
      ];
      const edges = neighborEdges(access.snapshot, input);
      return { status: edges ? "found" : "unknown", ...paginate(access, edges ?? [], cursor, filter, limit, cursors) };
    },
    {
      parse: (raw) => graphNeighborsInput.parse(raw),
      target: (input) => ({ ids: [input.id], depth: 1, direction: input.direction ?? "both" }),
    },
  );
}
function textOperation(load: Load, source?: ReadSource) {
  return readOp<TextInput>(
    load,
    READS.text,
    async ({ snapshot }, input) => {
      const value = readText(snapshot, input);
      if (value.status !== "found" || typeof value.field !== "string") return value;
      const node = findNode(snapshot, input.id);
      const fragments = node && (await source?.digestFragments?.(node.fields, [value.field]));
      return fragments?.length ? { ...value, fragments } : value;
    },
    {
      parse: (raw) => normalizeText(graphTextInput.parse(raw)),
      validate: (raw) => graphTextInput.safeParse(raw).success,
      target: (input) => ({ ids: [input.id] }),
    },
  );
}

function batchOperation(load: Load): OperationSpec {
  const { description, locales } = READS.batch;
  return graphOperation.batch.implement({
    description,
    locales,
    permission: "graph.read",
    mode: "read",
    inputSchema: batchSchema,
    parseInput: (raw) => graphBatchInput.parse(raw),
    async handler(input, context) {
      const { snapshot } = await load(context, { ids: input.ids });
      return batchGet(snapshot, input, freshness(snapshot));
    },
  });
}

function schemaOperation(load: Load, source?: ReadSource): OperationSpec {
  return graphOperation.schema.implement({
    ...readSpec(READS.schema),
    parseInput: (raw) => graphSchemaInput.parse(raw),
    async handler(_input, context) {
      const observed = await source?.observe(context);
      if (observed) return observed;
      const { snapshot } = await load(context);
      return { ...schemaFor(snapshot), freshness: freshness(snapshot) };
    },
  });
}

export function progressiveReads(load: Load, cursors: CursorStore, source?: ReadSource): OperationSpec[] {
  return [
    schemaOperation(load, source),
    searchOperation(load, cursors, source),
    readOp<ShowInput>(
      load,
      READS.show,
      ({ snapshot }, input, context) => showNode(snapshot, input, context.audit?.via === "web"),
      {
        parse: (raw) => normalizeShow(graphShowInput.parse(raw)),
        target: (input) => ({
          ids: [input.id],
          depth: input.depth ?? Number(input.include.some((section) => section === "edges" || section === "backlinks")),
          direction: input.include.includes("edges") || input.include.includes("backlinks") ? "both" : input.direction,
        }),
      },
    ),
    neighborsOperation(load, cursors),
    batchOperation(load),
    readOp<ReturnType<typeof graphImpactInput.parse>>(
      load,
      READS.impact,
      (access, input) => impact(access, input, cursors),
      {
        parse: (raw) => graphImpactInput.parse(raw),
        target: impactLookup,
        freshness: false,
      },
    ),
    textOperation(load, source),
  ];
}

export { findNode, snapshotOf, summary as graphNodeSummary } from "./snapshot.ts";
