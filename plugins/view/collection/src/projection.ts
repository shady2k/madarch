import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { readKeyEdge, type PathGroup } from "./path-groups.ts";
import { parseEntitySchema } from "./schema-form.ts";

export type Row = Record<string, unknown>;
type View = "list" | "board" | "tree" | "treemap";

function declaredPath(rules: unknown, name: unknown): string | undefined {
  return typeof name === "string" && record(record(rules)?.[name])?.type === "path" ? name : undefined;
}

function pathOptions(schema: unknown) {
  const config = record(schema);
  const projection = record(config?.pathProjection);
  const path = declaredPath(config?.fieldRules, projection?.path);
  const measures: readonly unknown[] = Array.isArray(projection?.measures) ? projection.measures : [];
  return { path, measures, keyEdge: readKeyEdge(config?.keyEdge) };
}

export function projectionCapabilities(prefix: string, schema: unknown) {
  const fields = parseEntitySchema(prefix, schema).fields;
  const { path, measures: configuredMeasures, keyEdge } = pathOptions(schema);
  const measures = path
    ? fields.filter(({ name, kind }) => kind === "number" && configuredMeasures.includes(name))
    : [];
  const relation = record(record(schema)?.listRelationFilter);
  const relationKey = relation?.alias ?? relation?.target;
  return {
    columns: fields.filter(({ kind }) => kind === "enum"),
    measures,
    path,
    keyEdge: path ? keyEdge : undefined,
    relationKey: typeof relationKey === "string" ? relationKey : undefined,
  };
}

type Capabilities = ReturnType<typeof projectionCapabilities>;

export function viewOptions({ columns, measures, path }: Capabilities): View[] {
  const views: View[] = ["list"];
  if (columns.length) views.push("board");
  if (path) views.push("tree");
  if (measures.length) views.push("treemap");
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

const readTotal = (result: unknown): number | undefined => {
  const total = record(result)?.total;
  return typeof total === "number" && Number.isFinite(total) ? total : undefined;
};
const finalTotal = (reported: number | undefined, length: number): number =>
  reported === undefined ? length : Math.max(reported, length);
const hasMorePages = (all: boolean, items: number, offset: number, total: number | undefined): boolean =>
  all && items > 0 && total !== undefined && offset < total;

export async function readCollectionPage(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  operation: string,
  input: Record<string, unknown>,
  all: boolean,
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;
  let reported: number | undefined;
  do {
    const req = all ? { ...input, limit: 500, offset } : input;
    const result = await context.invoke(operation, req, context.signal);
    const items = toRows(result);
    rows.push(...items);
    offset += items.length;
    const total = readTotal(result);
    if (total !== undefined) reported = total;
    if (!hasMorePages(all, items.length, offset, total)) break;
  } while (offset <= 100000);
  return { rows, total: finalTotal(reported, rows.length) };
}

export async function readRows(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  operation: string,
  input: Record<string, unknown>,
  all: boolean,
) {
  return (await readCollectionPage(context, operation, input, all)).rows;
}

export interface Folder {
  readonly name: string;
  readonly label: string;
  readonly folders: Map<string, Folder>;
  readonly rows: Row[];
  count: number;
  weight: number;
}

function folder(name: string, label = name): Folder {
  return { name, label, folders: new Map(), rows: [], count: 0, weight: 0 };
}

export function measure(row: Row, field: string): number {
  const raw = row[field];
  const size = typeof raw === "number" || typeof raw === "string" ? Number(raw) : 0;
  return Number.isFinite(size) && size >= 0 ? size : 0;
}

function pathGroup(root: Folder, group: PathGroup | undefined): Folder {
  if (!group) return root;
  const parent = root.folders.get(group.id) ?? folder(group.id, group.label);
  root.folders.set(group.id, parent);
  return parent;
}

export function buildTree(
  rows: readonly Row[],
  path: string,
  field: string,
  groups?: ReadonlyMap<string, PathGroup>,
): Folder {
  const root = folder("");
  for (const row of rows) {
    const weight = measure(row, field);
    const parent = pathGroup(root, groups?.get(String(row.id)));
    const value = row[path];
    const parts = typeof value === "string" && (!groups || parent !== root) ? value.split("/").filter(Boolean) : [];
    if (parent !== root) {
      root.count++;
      root.weight += weight;
    }
    addPath(parent, row, parts, weight);
  }
  return root;
}

function addPath(root: Folder, row: Row, parts: string[], weight: number): void {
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
