import { isRef, version, type JsonValue, type ObjectRef, type Scalar } from "./object.ts";
import { array, int, key, oneOf, record, schema, shape, unique } from "./shape.ts";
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
const direction = oneOf("in", "out");
const scalar = (v: unknown): v is Scalar =>
  v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v);
const comparison = oneOf("eq", "lt", "gt", "contains");
const group = oneOf("and", "or");
function condition(raw: Record<string, unknown>): boolean {
  if (raw.op === "related") return shape(raw, { op: oneOf("related"), relation: key, direction, target: isRef });
  if (raw.op === "empty") return shape(raw, { op: oneOf("empty"), field: key });
  return shape(raw, { op: comparison, field: key, value: scalar });
}
function filter(raw: unknown): raw is Filter {
  let conditions = 0;
  const visit = (node: unknown, depth: number): node is Filter => {
    if (depth > 8 || !record(node)) return false;
    if (!group(node.op)) return ++conditions <= 100 && condition(node);
    return (
      shape(node, { op: group, args: array((arg): arg is Filter => visit(arg, depth + 1)) }) &&
      (node.args as unknown[]).length > 0
    );
  };
  return visit(raw, 1);
}
const sort = (raw: unknown): raw is Sort => shape(raw, { field: key, direction: oneOf("asc", "desc") });
const sorts = (raw: unknown) => array(sort)(raw) && unique(raw.map((s) => s.field));
const columns = (raw: unknown) => array(key)(raw) && unique(raw);
const view = (raw: unknown): raw is ViewSpec =>
  shape(
    raw,
    {
      version,
      where: filter,
      sort: sorts,
      columns,
      density: oneOf("normal", "compact"),
      renderer: oneOf("table", "board", "tree"),
      groupBy: key,
      parentRelation: key,
    },
    ["where", "groupBy", "parentRelation"],
  );
export const filterSchema = schema(filter);
export const sortSchema = schema(sort);
export const viewSpecSchema = schema(view);
export const rowsInputSchema = schema((raw): raw is RowsInput =>
  shape(
    raw,
    {
      source: isRef,
      view: isRef,
      host: isRef,
      draft: view,
      search: (v) => typeof v === "string",
      offset: int,
      limit: (v) => int(v) && v >= 1 && v <= 500,
    },
    ["view", "host", "draft", "search"],
  ),
);

export type ViewFields = Readonly<
  Record<
    string,
    Readonly<{
      operators: readonly ("eq" | "lt" | "gt" | "contains" | "empty")[];
      value: (value: Scalar) => boolean;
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
  if (!view(raw)) return undefined;
  const field = (name: string) => (Object.hasOwn(policy.fields, name) ? policy.fields[name] : undefined);
  if (raw.where && !allowedFilter(raw.where, policy)) return undefined;
  if (!raw.columns.every(field) || !raw.sort.every((item) => field(item.field)?.sort)) return undefined;
  return validGrouping(raw, policy) ? raw : undefined;
}

const base = { id: key, key, title: (v: unknown) => typeof v === "string", version: (v: unknown) => int(v) && v > 0 };
type RecordBase = Readonly<{ id: string; key: string; title: string; version: number }>;
export type CollectionRecord = RecordBase;
export type QueryRecord = RecordBase &
  Readonly<{
    sourceKind: string;
    where?: Filter;
    contextRule?: Readonly<{ relation: string; direction: "in" | "out"; hostKind: string }>;
  }>;
export type SavedViewRecord = RecordBase & Readonly<{ order: number; settings: ViewSpec }>;
export const collectionRecordSchema = schema((raw): raw is CollectionRecord => shape(raw, base));
export const queryRecordSchema = schema((raw): raw is QueryRecord =>
  shape(
    raw,
    {
      ...base,
      sourceKind: key,
      where: filter,
      contextRule: (rule) => shape(rule, { relation: key, direction, hostKind: key }),
    },
    ["where", "contextRule"],
  ),
);
export const savedViewRecordSchema = schema((raw): raw is SavedViewRecord =>
  shape(raw, { ...base, order: int, settings: view }),
);
export const saveViewInputSchema = schema(
  (
    raw,
  ): raw is Readonly<{
    source: ObjectRef;
    title: string;
    settings: ViewSpec;
    requestId: string;
  }> => shape(raw, { source: isRef, title: key, settings: view, requestId: key }),
);
