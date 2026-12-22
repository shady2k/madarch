import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { readKeyEdge } from "./path-groups.ts";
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

const isDate = (raw: unknown) => record(raw)?.type === "date" || record(raw)?.type === "timestamp";
const declaredDateFields = (rules: unknown): ReadonlySet<string> =>
  new Set(Object.entries(record(rules) ?? {}).flatMap(([name, raw]) => (isDate(raw) ? [name] : [])));

function relationFilterKey(schema: unknown): string | undefined {
  const relation = record(record(schema)?.listRelationFilter);
  const key = relation?.alias ?? relation?.target;
  return typeof key === "string" ? key : undefined;
}

export function projectionCapabilities(prefix: string, schema: unknown) {
  const fields = parseEntitySchema(prefix, schema).fields;
  const { path, measures: configuredMeasures, keyEdge } = pathOptions(schema);
  const measures = path
    ? fields.filter(({ name, kind }) => kind === "number" && configuredMeasures.includes(name))
    : [];
  const dateFields = declaredDateFields(record(schema)?.fieldRules);
  return {
    columns: fields.filter(({ kind }) => kind === "enum"),
    measures,
    dateFields,
    path,
    keyEdge: path ? keyEdge : undefined,
    relationKey: relationFilterKey(schema),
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

const readTotal = (r: unknown) => {
  const t = record(r)?.total;
  return typeof t === "number" && Number.isFinite(t) ? t : undefined;
};
const morePages = (all: boolean, n: number, off: number, total?: number) =>
  all && n > 0 && total !== undefined && off < total;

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
    if (!morePages(all, items.length, offset, total)) break;
  } while (offset <= 100000);
  return { rows, total: reported === undefined ? rows.length : Math.max(reported, rows.length) };
}

export async function readRows(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  operation: string,
  input: Record<string, unknown>,
  all: boolean,
) {
  return (await readCollectionPage(context, operation, input, all)).rows;
}

export { buildTree, measure, tileSpan, type Folder } from "./projection-tree.ts";
