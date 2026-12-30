import { analyzeImpact, type ImpactInput } from "./impact.ts";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Page, Query, Scope } from "@madarch/contract-graph";
import { emptySchema, impactSchema, searchSchema, showSchema, textSchema } from "./graph-query.operation-schemas.ts";
import { readText, schemaFor, showNode } from "./inspect.ts";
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
type Load = (context: OperationContext) => Promise<Access>;
type SearchInput = {
  query?: string;
  type?: string;
  fields?: Readonly<Record<string, string | number | boolean | null>>;
  cursor?: string;
  limit?: number;
};
type ShowInput = {
  id: string;
  include: ("fields" | "edges" | "backlinks" | "evidence")[];
  depth?: number;
  direction: "in" | "out" | "both";
};
type TextInput = { id: string; field?: string; lineStart: number; lineEnd?: number };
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
    "List observed node types, fields, counts and relation types. Takes {}.",
    { en: { title: "Graph schema" }, ru: { title: "Схема графа" } },
    emptySchema,
  ),
  search: define(
    "graph.search",
    "Search nodes with query, type, fields, limit and cursor (all optional).",
    { en: { title: "Search graph" }, ru: { title: "Поиск по графу" } },
    searchSchema,
  ),
  show: define(
    "graph.show",
    "Read id or key. Optional include (fields, edges, backlinks, evidence), depth (1–3), direction.",
    { en: { title: "Show record" }, ru: { title: "Просмотр записи" } },
    showSchema,
  ),
  impact: define(
    "graph.impact",
    "Analyze dependencies (outgoing), dependents (incoming), or both. Supply to for a shortest path.",
    { en: { title: "Analyze impact" }, ru: { title: "Анализ влияния" } },
    impactSchema,
  ),
  text: define(
    "graph.text",
    "Read text by id or key. Optional field, lineStart and lineEnd (inclusive, 1-based). If supplied, lineEnd must be at least lineStart (defaults to 1).",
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
    if (!filters.every(([key, expected]) => Object.hasOwn(data, key) && data[key] === expected)) return [];
    const values = Object.values(data).filter((value): value is string => typeof value === "string");
    const matching = values.find((value) => value.toLowerCase().includes(query));
    if (query && matching === undefined) return [];
    return [{ ...item, snippet: snippet(matching ?? String(item.title), query) }];
  });
}
const compareId = (a: string, b: string): number => (a < b ? -1 : Number(a !== b));

function continuation(access: Access, input: SearchInput, cursors: CursorStore) {
  const { cursor, query, type, fields } = input;
  const filter = JSON.stringify([query, type, Object.entries(fields ?? {}).sort(([a], [b]) => a.localeCompare(b))]);
  const token = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  const prefix = filter + ":";
  if (token !== undefined && !token.startsWith(prefix)) throw new Error("Invalid cursor");
  return { prefix, after: token?.slice(prefix.length) };
}

function search(access: Access, input: SearchInput, cursors: CursorStore) {
  const { prefix, after } = continuation(access, input, cursors);
  const found = matches(access.snapshot, input).sort((a, b) => compareId(String(a.id), String(b.id)));
  const remaining = after === undefined ? found : found.filter((item) => compareId(String(item.id), after) > 0);
  const items = remaining.slice(0, input.limit ?? 20);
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
    count: page.items.length,
    total: found.length,
    coverage: more ? "partial" : "complete",
  };
}

function impactOffset(access: Access, input: ImpactInput, revision: string, cursors: CursorStore) {
  const { id, to, direction, depth, edgeTypes, entityTypes, cursor } = input;
  const prefix = JSON.stringify([id, to, direction, depth, edgeTypes, entityTypes, revision]) + ":";
  const saved = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  if (saved !== undefined && !saved.startsWith(prefix)) throw new Error("Impact cursor expired; restart analysis");
  return { prefix, offset: saved === undefined ? 0 : Number(saved.slice(prefix.length)) };
}

function impact(access: Access, input: ImpactInput, cursors: CursorStore) {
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

function readOp<T>(
  load: Load,
  { name, description, locales }: ReadMeta,
  inputSchema: OperationSpec["inputSchema"],
  run: (access: Access, input: T) => unknown,
  opts?: { parse?: (input: unknown) => T; validate?: (input: unknown) => boolean },
): OperationSpec {
  return Object.freeze({
    name,
    description,
    locales,
    permission: "graph.read",
    mode: "read",
    inputSchema,
    ...(opts?.validate ? { validate: opts.validate } : {}),
    handler: async (input: unknown, context: OperationContext) =>
      run(await load(context), opts?.parse ? opts.parse(input) : (input as T)),
  });
}
function normalizeShow(raw: unknown): ShowInput {
  const value = raw as Partial<ShowInput>;
  return {
    id: value.id as string,
    include: value.include ?? ["fields", "edges", "backlinks", "evidence"],
    ...(value.depth === undefined ? {} : { depth: value.depth }),
    direction: value.direction ?? "both",
  };
}
function normalizeText(raw: unknown): TextInput {
  const value = raw as Partial<TextInput>;
  return {
    id: value.id as string,
    ...(value.field === undefined ? {} : { field: value.field }),
    lineStart: value.lineStart ?? 1,
    ...(value.lineEnd === undefined ? {} : { lineEnd: value.lineEnd }),
  };
}
function validTextLines(raw: unknown): boolean {
  const value = raw as { lineStart?: number; lineEnd?: number };
  return value.lineEnd === undefined || value.lineEnd >= (value.lineStart ?? 1);
}
export function progressiveReads(load: Load, cursors: CursorStore): OperationSpec[] {
  return [
    readOp(load, READS.schema, emptySchema, ({ snapshot }) => schemaFor(snapshot)),
    readOp<SearchInput>(load, READS.search, searchSchema, (access, input) => search(access, input, cursors)),
    readOp(load, READS.show, showSchema, ({ snapshot }, input) => showNode(snapshot, input), { parse: normalizeShow }),
    readOp<ImpactInput>(load, READS.impact, impactSchema, (access, input) => impact(access, input, cursors)),
    readOp(load, READS.text, textSchema, ({ snapshot }, input) => readText(snapshot, input), {
      parse: normalizeText,
      validate: validTextLines,
    }),
  ];
}

export { snapshotOf };
