import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Page, Query, Scope } from "@madarch/contract-graph";
import { z } from "zod";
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
const nonempty = z.string().min(1);
const line = z.number().int().positive();
const schemaInput = z.strictObject({});
const searchInput = z.strictObject({
  query: nonempty.optional(),
  type: nonempty.optional(),
  fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  cursor: nonempty.optional(),
  limit: line.max(100).default(20),
});
const showInput = z.strictObject({
  id: nonempty,
  include: z
    .array(z.enum(["fields", "edges", "backlinks", "evidence"]))
    .default(["fields", "edges", "backlinks", "evidence"]),
  depth: line.max(3).optional(),
  direction: z.enum(["in", "out", "both"]).default("both"),
});
const textInput = z
  .strictObject({
    id: nonempty,
    field: nonempty.optional(),
    lineStart: line.default(1),
    lineEnd: line.optional(),
  })
  .refine((input) => input.lineEnd === undefined || input.lineEnd >= input.lineStart);
const define = <T>(
  name: string,
  description: string,
  locales: NonNullable<OperationSpec["locales"]>,
  schema: z.ZodType<T>,
) => Object.freeze({ name, description, locales, schema });
const READS = Object.freeze({
  schema: define(
    "graph.schema",
    "List observed node types, fields, counts and relation types. Takes {}.",
    { en: { title: "Graph schema" }, ru: { title: "Схема графа" } },
    schemaInput,
  ),
  search: define(
    "graph.search",
    "Search nodes with query, type, fields, limit and cursor (all optional).",
    { en: { title: "Search graph" }, ru: { title: "Поиск по графу" } },
    searchInput,
  ),
  show: define(
    "graph.show",
    "Read id or key. Optional include (fields, edges, backlinks, evidence), depth (1–3), direction.",
    { en: { title: "Show record" }, ru: { title: "Просмотр записи" } },
    showInput,
  ),
  text: define(
    "graph.text",
    "Read text by id or key. Optional field, lineStart and lineEnd (inclusive, 1-based). If supplied, lineEnd must be at least lineStart (defaults to 1).",
    { en: { title: "Read record text" }, ru: { title: "Чтение текста записи" } },
    textInput,
  ),
});
export function progressiveReadToolSchemas() {
  return Object.freeze(
    Object.values(READS).map(({ name, description, schema }) =>
      Object.freeze({ name, description, parameters: z.toJSONSchema(schema, { io: "input" }) }),
    ),
  );
}
function snippet(text: string, query: string): string {
  const start = Math.max(0, text.toLowerCase().indexOf(query) - 36);
  const fragment = text.slice(start, start + 120);
  return (start ? "…" : "") + fragment + (start + fragment.length < text.length ? "…" : "");
}
function matches(snapshot: Snapshot, input: z.infer<typeof searchInput>) {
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

function continuation(access: Access, input: z.infer<typeof searchInput>, cursors: CursorStore) {
  const { cursor, query, type, fields } = input;
  const filter = JSON.stringify([query, type, Object.entries(fields ?? {}).sort(([a], [b]) => a.localeCompare(b))]);
  const token = cursors.resolve(cursor === undefined ? {} : { cursor }, access.scope).cursor;
  const prefix = filter + ":";
  if (token !== undefined && !token.startsWith(prefix)) throw new Error("Invalid cursor");
  return { prefix, after: token?.slice(prefix.length) };
}

function search(access: Access, input: z.infer<typeof searchInput>, cursors: CursorStore) {
  const { prefix, after } = continuation(access, input, cursors);
  const found = matches(access.snapshot, input).sort((a, b) => compareId(String(a.id), String(b.id)));
  const remaining = after === undefined ? found : found.filter((item) => compareId(String(item.id), after) > 0);
  const items = remaining.slice(0, input.limit);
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

function read<T>(
  load: Load,
  { name, description, locales, schema }: ReturnType<typeof define<T>>,
  run: (access: Access, input: T) => unknown,
): OperationSpec {
  return Object.freeze({
    name,
    description,
    locales,
    permission: "graph.read",
    mode: "read",
    inputSchema: schema,
    handler: async (input: unknown, context: OperationContext) => {
      const access = await load(context);
      return run(access, input as T);
    },
  });
}

export function progressiveReads(load: Load, cursors: CursorStore): OperationSpec[] {
  return [
    read(load, READS.schema, ({ snapshot }) => schemaFor(snapshot)),
    read(load, READS.search, (access, input) => search(access, input, cursors)),
    read(load, READS.show, ({ snapshot }, input) => showNode(snapshot, input)),
    read(load, READS.text, ({ snapshot }, input) => readText(snapshot, input)),
  ];
}

export { snapshotOf };
