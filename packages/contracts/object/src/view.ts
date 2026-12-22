import { z } from "zod";
import { objectRefSchema, version, type JsonValue, type ObjectRef, type Scalar } from "./object.ts";
import { bounded, int, key, unique } from "./shape.ts";
export type Filter = Readonly<
  | { op: "and" | "or"; args: readonly Filter[] }
  | { op: "eq" | "lt" | "gt" | "contains"; field: string; value: Scalar }
  | { op: "empty"; field: string }
  | { op: "related"; relation: string; direction: "in" | "out"; target: ObjectRef }
>;
export type Sort = Readonly<{ field: string; direction: "asc" | "desc" }>;
export type ViewSpec = Readonly<{
  version: "1.0.0";
  where?: Filter;
  sort: readonly Sort[];
  columns: readonly string[];
  density: "normal" | "compact";
  renderer: "table" | "board" | "tree";
  groupBy?: string;
  parentRelation?: string;
}>;
export type RowsInput = Readonly<{
  source: ObjectRef;
  view?: ObjectRef;
  host?: ObjectRef;
  draft?: ViewSpec;
  search?: string;
  offset: number;
  limit: number;
}>;
export type RowsResult = Readonly<{
  items: readonly Readonly<{ ref: ObjectRef; cells: Readonly<Record<string, JsonValue>> }>[];
  total: number;
  revision: string;
  effective: ViewSpec;
}>;
const direction = z.enum(["in", "out"]);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const clause: z.ZodType<Filter> = z.lazy(() =>
  z.discriminatedUnion("op", [
    z.strictObject({ op: z.enum(["and", "or"]), args: z.array(clause).min(1) }),
    z.strictObject({ op: z.enum(["eq", "lt", "gt", "contains"]), field: key, value: scalar }),
    z.strictObject({ op: z.literal("empty"), field: key }),
    z.strictObject({ op: z.literal("related"), relation: key, direction, target: objectRefSchema }),
  ]),
);
export const filterSchema = z
  .unknown()
  .refine((raw) => bounded(raw, "args", 8, 100, false))
  .pipe(clause);
export const sortSchema = z.strictObject({ field: key, direction: z.enum(["asc", "desc"]) });
export const viewSpecSchema = z.strictObject({
  version,
  where: filterSchema.optional(),
  sort: z.array(sortSchema).refine((sort) => unique(sort.map((s) => s.field))),
  columns: z.array(key).refine(unique),
  density: z.enum(["normal", "compact"]),
  renderer: z.enum(["table", "board", "tree"]),
  groupBy: key.optional(),
  parentRelation: key.optional(),
}) as z.ZodType<ViewSpec>;
export const rowsInputSchema = z.strictObject({
  source: objectRefSchema,
  view: objectRefSchema.optional(),
  host: objectRefSchema.optional(),
  draft: viewSpecSchema.optional(),
  search: z.string().optional(),
  offset: int,
  limit: int.min(1).max(500),
}) as z.ZodType<RowsInput>;

export type ViewFields = Readonly<
  Record<
    string,
    Readonly<{
      operators: readonly ("eq" | "lt" | "gt" | "contains" | "empty")[];
      value: (value: Scalar) => boolean;
      cell?: (value: JsonValue) => boolean;
      sort?: boolean;
      group?: boolean;
    }>
  >
>;
export type ViewPermissions = Readonly<{
  fields: ViewFields;
  related: (relation: string, direction: "in" | "out", target: ObjectRef) => boolean;
  parent: (relation: string) => boolean;
}>;
function allowedFilter(filter: Filter, policy: ViewPermissions): boolean {
  if ("args" in filter) return filter.args.every((arg) => allowedFilter(arg, policy));
  if (filter.op === "related") return policy.related(filter.relation, filter.direction, filter.target);
  const rule = Object.hasOwn(policy.fields, filter.field) ? policy.fields[filter.field] : undefined;
  return Boolean(rule?.operators.includes(filter.op) && (filter.op === "empty" || rule.value(filter.value)));
}
function validGrouping(raw: ViewSpec, policy: ViewPermissions): boolean {
  const field = raw.groupBy;
  const parent = raw.parentRelation;
  return (
    (field === undefined ||
      (raw.renderer === "board" && Object.hasOwn(policy.fields, field) && policy.fields[field]?.group === true)) &&
    (parent === undefined || (raw.renderer === "tree" && policy.parent(parent)))
  );
}
export function validateView(raw: unknown, policy: ViewPermissions): ViewSpec | undefined {
  const result = viewSpecSchema.safeParse(raw);
  if (!result.success) return undefined;
  const view = result.data;
  const field = (name: string) => (Object.hasOwn(policy.fields, name) ? policy.fields[name] : undefined);
  if (view.where && !allowedFilter(view.where, policy)) return undefined;
  if (!view.columns.every(field) || !view.sort.every((item) => field(item.field)?.sort)) return undefined;
  return validGrouping(view, policy) ? view : undefined;
}

const base = z.strictObject({ id: key, key, title: z.string(), version: int.positive() });
export const collectionRecordSchema = base;
export const queryRecordSchema = base.extend({
  sourceKind: key,
  where: filterSchema.optional(),
  contextRule: z.strictObject({ relation: key, direction, hostKind: key }).optional(),
});
export const savedViewRecordSchema = base.extend({ order: int, settings: viewSpecSchema });
export const saveViewInputSchema = z.strictObject({
  source: objectRefSchema,
  title: key,
  settings: viewSpecSchema,
  requestId: key,
});
export type CollectionRecord = Readonly<z.output<typeof collectionRecordSchema>>;
export type QueryRecord = Readonly<z.output<typeof queryRecordSchema>>;
export type SavedViewRecord = Readonly<z.output<typeof savedViewRecordSchema>>;

const rowsResult = z.strictObject({
  items: z.array(z.strictObject({ ref: objectRefSchema, cells: z.record(key, z.json()) })).max(500),
  total: int,
  revision: key,
  effective: viewSpecSchema,
});
export function rowsResultSchema(policy: ViewPermissions) {
  return rowsResult.refine(({ items, total, effective }) => {
    const view = validateView(effective, policy);
    if (!view || total < items.length) return false;
    const columns = new Set(view.columns);
    return items.every(({ cells }) =>
      Object.entries(cells).every(
        ([field, value]) => columns.has(field) && policy.fields[field]?.cell?.(value) === true,
      ),
    );
  }) satisfies z.ZodType<RowsResult>;
}
