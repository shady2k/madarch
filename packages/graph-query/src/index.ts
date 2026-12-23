import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Page, Query, Scope } from "@madarch/contract-graph";
import { z } from "zod";
import { emptySchema, showSchema, textSchema } from "./graph-query.operation-schemas.ts";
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
const define = <T>(name: string, description: string, schema: z.ZodType<T>) =>
  Object.freeze({ name, description, schema });
const READS = Object.freeze({
  schema: define("graph.schema", "List observed node types, fields, counts and relation types. Takes {}.", schemaInput),
  search: define(
    "graph.search",
    "Search nodes with query, type, fields, limit and cursor (all optional).",
    searchInput,
  ),
  show: define(
    "graph.show",
    "Read id or key. Optional include (fields, edges, backlinks, evidence), depth (1–3), direction.",
    showInput,
  ),
  text: define(
    "graph.text",
    "Read text by id or key. Optional field, lineStart and lineEnd (inclusive, 1-based). If supplied, lineEnd must be at least lineStart (defaults to 1).",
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
  { name, description, schema }: ReturnType<typeof define<T>>,
  run: (access: Access, input: T) => unknown,
): OperationSpec {
  return Object.freeze({
    name,
    description,
    permission: "graph.read",
    mode: "read",
    inputSchema: schema,
    handler: async (input: unknown, context: OperationContext) => {
      const access = await load(context);
      return run(access, input as T);
    },
  });
}

function readDecl<T>(
  load: Load,
  { name, description }: { readonly name: string; readonly description: string },
  inputSchema: OperationSpec["inputSchema"],
  parse: (input: unknown) => T,
  run: (access: Access, input: T) => unknown,
  validate?: (input: unknown) => boolean,
): OperationSpec {
  return Object.freeze({
    name,
    description,
    permission: "graph.read",
    mode: "read",
    inputSchema,
    ...(validate ? { validate } : {}),
    handler: async (input: unknown, context: OperationContext) => {
      const access = await load(context);
      return run(access, parse(input));
    },
  });
}

function normalizeShow(raw: unknown): z.infer<typeof showInput> {
  const value = raw as Partial<z.infer<typeof showInput>>;
  return {
    id: value.id as string,
    include: value.include ?? ["fields", "edges", "backlinks", "evidence"],
    ...(value.depth === undefined ? {} : { depth: value.depth }),
    direction: value.direction ?? "both",
  };
}

function normalizeText(raw: unknown): z.infer<typeof textInput> {
  const value = raw as Partial<z.infer<typeof textInput>>;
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
    readDecl(load, READS.schema, emptySchema, (v) => v, ({ snapshot }) => schemaFor(snapshot)),
    read(load, READS.search, (access, input) => search(access, input, cursors)),
    readDecl(load, READS.show, showSchema, normalizeShow, ({ snapshot }, input) => showNode(snapshot, input)),
    readDecl(
      load,
      READS.text,
      textSchema,
      normalizeText,
      ({ snapshot }, input) => readText(snapshot, input),
      validTextLines,
    ),
  ];
}

export { snapshotOf };
