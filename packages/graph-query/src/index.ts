import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Page, Query, Scope } from "@madarch/contract-graph";
import {
  batchSchema,
  emptySchema,
  neighborsSchema,
  searchSchema,
  showSchema,
  textSchema,
} from "./graph-query.operation-schemas.ts";
import { DEFAULT_SHOW_LIMIT, MAX_SHOW_LIMIT, readText, schemaFor, showNode } from "./inspect.ts";
import { batchGet, neighborEdges, pathMatches, type BatchInput, type NeighborsInput } from "./navigation.ts";
import { record, snapshotOf, summary, type Snapshot } from "./snapshot.ts";
interface CursorStore {
  resolve(query: Query, scope: Scope): Query;
  save(page: Page, scope: Scope, signal: AbortSignal): Page;
}
interface Access {
  readonly snapshot: Snapshot;
  readonly scope: Scope;
  readonly signal: AbortSignal;
}
type Load = (context: OperationContext, target?: string) => Promise<Access>;
type SearchInput = {
  query?: string;
  path?: string;
  type?: string;
  fields?: Readonly<Record<string, string | number | boolean | null>>;
  cursor?: string;
  limit?: number;
};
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
  readonly parameters: Readonly<Record<string, unknown>>;
};
const define = (
  name: string,
  description: string,
  locales: NonNullable<OperationSpec["locales"]>,
  parameters: Readonly<Record<string, unknown>>,
): ReadMeta => Object.freeze({ name, description, locales, parameters });
const READS = Object.freeze({
  schema: define(
    "graph.schema",
    "List observed graph types and relations, not the creation schema; use <type>.schema for creation fields.",
    { en: { title: "Graph schema" }, ru: { title: "Схема графа" } },
    emptySchema,
  ),
  search: define(
    "graph.search",
    "Search nodes with query, type, fields, path, limit and cursor (all optional).",
    { en: { title: "Search graph" }, ru: { title: "Поиск по графу" } },
    searchSchema,
  ),
  show: define(
    "graph.show",
    `Read id or key. Optional include (fields, edges, backlinks, evidence), depth (1–3), direction and limit (1–${String(MAX_SHOW_LIMIT)}, default ${String(DEFAULT_SHOW_LIMIT)} per edge section). Fields are previews. Use graph.text for full text.`,
    { en: { title: "Show record" }, ru: { title: "Просмотр записи" } },
    showSchema,
  ),
  neighbors: define(
    "graph.neighbors",
    "List direct neighbors by id or key. Filter by direction, relationTypes and nodeTypes. Defaults to both directions and 25 items; pass cursor for the next page and evidence: true for provenance.",
    { en: { title: "Graph neighbors" }, ru: { title: "Соседи узла графа" } },
    neighborsSchema,
  ),
  batch: define(
    "graph.batch_get",
    "Read cards in input order (up to 100 ids, 64 KiB total). Optionally select fields. Resubmit ids starting at processed if hasMore is true.",
    { en: { title: "Read graph cards" }, ru: { title: "Чтение карточек графа" } },
    batchSchema,
  ),
  text: define(
    "graph.text",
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
function matches(snapshot: Snapshot, input: SearchInput) {
  const query = input.query?.toLowerCase() ?? "";
  const filters = Object.entries(input.fields ?? {});
  return [...snapshot.nodes.values()].flatMap((node) => {
    const item = summary(node);
    if (input.type && item.type !== input.type) return [];
    const data = { ...record(node.fields.fields), ...node.fields };
    if (!pathMatches(input.path, data.path, node.evidence.path)) return [];
    if (!filters.every(([key, expected]) => Object.hasOwn(data, key) && data[key] === expected)) return [];
    const values = Object.values(data).filter((value): value is string => typeof value === "string");
    const matching = values.find((value) => value.toLowerCase().includes(query));
    if (query && matching === undefined) return [];
    return [{ ...item, snippet: snippet(matching ?? String(item.title), query) }];
  });
}
const compareId = (a: string, b: string): number => (a < b ? -1 : Number(a !== b));

function continuation(access: Access, cursor: string | undefined, filter: unknown, cursors: CursorStore) {
  const token = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  const prefix = JSON.stringify(filter) + ":";
  if (token !== undefined && !token.startsWith(prefix)) throw new Error("Invalid cursor");
  return { prefix, after: token?.slice(prefix.length) };
}

function search(access: Access, input: SearchInput, cursors: CursorStore) {
  const { cursor, query, type, fields, path } = input;
  const filter = [query, type, Object.entries(fields ?? {}).sort(([a], [b]) => a.localeCompare(b))];
  if (path !== undefined) filter.push(path);
  const page = paginate(access, matches(access.snapshot, input), cursor, filter, input.limit ?? 20, cursors);
  const { hasMore, ...result } = page;
  return { ...result, count: page.items.length, coverage: hasMore ? "partial" : "complete" };
}

function paginate(
  access: Access,
  found: { id: unknown }[],
  cursor: string | undefined,
  filter: unknown,
  limit: number,
  cursors: CursorStore,
) {
  const { prefix, after } = continuation(access, cursor, filter, cursors);
  found.sort((a, b) => compareId(String(a.id), String(b.id)));
  const remaining = after === undefined ? found : found.filter((item) => compareId(String(item.id), after) > 0);
  const items = remaining.slice(0, limit);
  const last = items.at(-1);
  const more = remaining.length > items.length;
  const page = cursors.save(
    {
      items,
      ...(more && last ? { cursor: `${prefix}${String(last.id)}` } : {}),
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

function sourceMarker(evidence: Readonly<Record<string, unknown>>) {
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

function readOp<T>(
  load: Load,
  { name, description, locales }: ReadMeta,
  inputSchema: OperationSpec["inputSchema"],
  run: (access: Access, input: T) => object,
  opts?: { parse?: (input: unknown) => T; validate?: (input: unknown) => boolean; target?: (input: T) => string },
): OperationSpec {
  return Object.freeze({
    name,
    description,
    locales,
    permission: "graph.read",
    mode: "read",
    inputSchema,
    ...(opts?.validate ? { validate: opts.validate } : {}),
    handler: async (input: unknown, context: OperationContext) => {
      const parsed = opts?.parse ? opts.parse(input) : (input as T);
      const access = await load(context, opts?.target?.(parsed));
      return { ...run(access, parsed), freshness: freshness(access.snapshot) };
    },
  });
}
function normalizeShow(raw: unknown): ShowInput {
  const value = raw as Partial<ShowInput>;
  return {
    id: value.id as string,
    include: value.include ?? ["fields", "edges", "backlinks", "evidence"],
    ...(value.depth === undefined ? {} : { depth: value.depth }),
    direction: value.direction ?? "both",
    ...(value.limit === undefined ? {} : { limit: value.limit }),
  };
}
function normalizeText(raw: unknown): TextInput {
  const value = raw as Partial<TextInput>;
  return {
    id: value.id as string,
    ...(value.field === undefined ? {} : { field: value.field }),
    lineStart: value.lineStart ?? 1,
    ...(value.columnStart === undefined ? {} : { columnStart: value.columnStart }),
    ...(value.lineEnd === undefined ? {} : { lineEnd: value.lineEnd }),
  };
}
function validTextLines(raw: unknown): boolean {
  const value = raw as { lineStart?: number; lineEnd?: number; columnStart?: number };
  return value.lineEnd === undefined || value.lineEnd >= (value.lineStart ?? 1);
}
function showOperation(load: Load): OperationSpec {
  const operation = readOp(load, READS.show, showSchema, ({ snapshot }, input) => showNode(snapshot, input), {
    parse: normalizeShow,
  });
  return Object.freeze({
    ...operation,
    async handler(raw: unknown, context: OperationContext) {
      const input = normalizeShow(raw);
      if (
        input.depth === undefined &&
        !input.include.some((section) => section === "edges" || section === "backlinks")
      ) {
        const { snapshot } = await load(context, input.id);
        if (snapshot.nodes.has(input.id)) return { ...showNode(snapshot, input), freshness: freshness(snapshot) };
      }
      const { snapshot } = await load(context);
      return { ...showNode(snapshot, input), freshness: freshness(snapshot) };
    },
  });
}
export function progressiveReads(load: Load, cursors: CursorStore): OperationSpec[] {
  return [
    readOp(load, READS.schema, emptySchema, ({ snapshot }) => schemaFor(snapshot)),
    readOp<SearchInput>(load, READS.search, searchSchema, (access, input) => search(access, input, cursors)),
    showOperation(load),
    readOp<NeighborsInput>(load, READS.neighbors, neighborsSchema, (access, input) => {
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
    }),
    readOp<BatchInput>(load, READS.batch, batchSchema, ({ snapshot }, input) => batchGet(snapshot, input)),
    readOp(load, READS.text, textSchema, ({ snapshot }, input) => readText(snapshot, input), {
      parse: normalizeText,
      validate: validTextLines,
      target: (input) => input.id,
    }),
  ];
}

export { snapshotOf };
