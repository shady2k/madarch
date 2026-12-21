import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { parseEntitySchema } from "./schema-form.ts";

export type Row = Record<string, unknown>;
type View = "list" | "board" | "tree" | "treemap";

function isPathSchema(schema: unknown): boolean {
  const path = record(record(record(schema)?.fieldRules)?.path)?.type;
  return path === "path" || path === "text";
}

export function projectionCapabilities(prefix: string, schema: unknown) {
  const fields = parseEntitySchema(prefix, schema).fields;
  const measures = isPathSchema(schema)
    ? fields.filter(({ name, kind }) => kind === "number" && (name === "lines" || name === "bytes"))
    : [];
  const relation = record(record(schema)?.listRelationFilter);
  const relationKey = relation?.alias ?? relation?.target;
  return {
    columns: fields.filter(({ kind }) => kind === "enum"),
    measures,
    relationKey: typeof relationKey === "string" ? relationKey : undefined,
  };
}

type Capabilities = ReturnType<typeof projectionCapabilities>;

export function viewOptions({ columns, measures }: Capabilities): View[] {
  const views: View[] = ["list"];
  if (columns.length) views.push("board");
  if (measures.length) views.push("tree", "treemap");
  return views;
}

export function relationInput(key: string | undefined, target: string): Row {
  return key && target.trim() ? { [key]: target.trim() } : {};
}

function toRows(value: unknown): Record<string, unknown>[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) throw new Error(t("invalid-collection"));
  return items.map((item: unknown) => record(item) ?? { value: item });
}

export async function readRows(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  operation: string,
  input: Record<string, unknown>,
  all: boolean,
) {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;
  do {
    const result = await context.invoke(operation, all ? { ...input, limit: 500, offset } : input, context.signal);
    const items = toRows(result);
    rows.push(...items);
    offset += items.length;
    const total = record(result)?.total;
    if (!all || !items.length || typeof total !== "number" || offset >= total) return rows;
  } while (offset <= 100000);
  return rows;
}

export interface Folder {
  readonly name: string;
  readonly folders: Map<string, Folder>;
  readonly rows: Row[];
  count: number;
  weight: number;
}

function folder(name: string): Folder {
  return { name, folders: new Map(), rows: [], count: 0, weight: 0 };
}

export function measure(row: Row, field: string): number {
  const raw = row[field];
  const size = typeof raw === "number" || typeof raw === "string" ? Number(raw) : 0;
  return Number.isFinite(size) && size >= 0 ? size : 0;
}

export function buildTree(rows: readonly Row[], field: string): Folder {
  const root = folder("");
  for (const row of rows) addPath(root, row, measure(row, field));
  return root;
}

function addPath(root: Folder, row: Row, weight: number): void {
  const parts = typeof row.path === "string" ? row.path.split("/").filter(Boolean) : [];
  let parent = root;
  parent.count++;
  parent.weight += weight;
  for (const segment of parts.slice(0, -1)) {
    const child = parent.folders.get(segment) ?? folder(segment);
    parent.folders.set(segment, child);
    child.count++;
    child.weight += weight;
    parent = child;
  }
  parent.rows.push(row);
}

const SPANS = [
  "col-span-1",
  "col-span-2",
  "col-span-3",
  "col-span-4",
  "col-span-5",
  "col-span-6",
  "col-span-7",
  "col-span-8",
  "col-span-9",
  "col-span-10",
  "col-span-11",
  "col-span-12",
];

export function tileSpan(weight: number, total: number): string {
  const units = total > 0 ? Math.round((12 * weight) / total) : 1;
  return SPANS[Math.max(0, Math.min(11, units - 1))] ?? "col-span-1";
}
