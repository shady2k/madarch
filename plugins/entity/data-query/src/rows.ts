import { graph, type Scope } from "@madarch/contract-graph";
import {
  parseQueryFilter,
  parseQuerySort,
  type ObjectRef,
  type QueryFilter,
  type RowsResult,
  type ViewSpec,
} from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { readListRows, readRelatedIds, readSnapshot, type Node } from "@madarch/entity-runtime";
import {
  buildFields,
  compareRows,
  matchFilter,
  matchSearch,
  nonEmpty,
  parseJsonField,
  normalizeRowsInput,
  toJsonRows,
  type QueryRowsInput,
} from "./eval.ts";
import { rowsInput } from "./rows.operation-schemas.ts";
import { isDefaultQuery } from "./defaults.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

function requireParentRef(node: Node, contextRef: ObjectRef | undefined): ObjectRef {
  if (!contextRef) throw new Error("Parent context required");
  const reqKind = nonEmpty(node["requiredParentKind"]);
  if (reqKind && contextRef.entityKind !== reqKind) throw new Error("Invalid parent context kind");
  return contextRef;
}

const combineFilters = (a?: QueryFilter, b?: QueryFilter): QueryFilter | undefined =>
  a && b ? { op: "and", items: [a, b] } : (a ?? b);

function filterAndOrder(
  allRows: ReturnType<typeof toJsonRows>,
  idField: string,
  node: Node,
  parentIds: ReadonlySet<string> | undefined,
  input: QueryRowsInput,
) {
  const filter = combineFilters(parseJsonField(node["filterJson"], parseQueryFilter), input.settings?.filter);
  const sort = input.settings?.sort ?? parseJsonField(node["sortJson"], parseQuerySort);
  const scoped = parentIds
    ? allRows.filter((r) => typeof r[idField] === "string" && parentIds.has(r[idField]))
    : allRows;
  const matched = scoped.filter((r) => (!filter || matchFilter(r, filter)) && matchSearch(r, input.search));
  return { ordered: sort ? [...matched].sort((a, b) => compareRows(a, b, sort)) : matched, sort };
}

function buildView(
  node: Node,
  sourceColumns: readonly string[] | undefined,
  system: boolean,
  sort: ViewSpec["sort"],
  settings?: ViewSpec,
): ViewSpec {
  const stored = Array.isArray(node["defaultColumns"]) ? (node["defaultColumns"] as string[]) : undefined;
  const columns = system ? sourceColumns : (stored ?? sourceColumns);
  return { ...(columns ? { columns } : {}), ...(sort ? { sort } : {}), ...settings };
}

type RowSetHints = {
  titleField: string;
  keyField?: string;
  badgeColumns?: readonly string[];
};

function rowSetHints(col: OperationDescriptor["collection"]): RowSetHints {
  const out: RowSetHints = { titleField: col?.titleField ?? "title" };
  if (col?.keyField) out.keyField = col.keyField;
  if (col?.badgeColumns?.length) out.badgeColumns = col.badgeColumns;
  return out;
}

function assembleResult(
  node: Node,
  desc: OperationDescriptor,
  rawRows: unknown,
  system: boolean,
  parentIds: ReadonlySet<string> | undefined,
  input: QueryRowsInput,
): RowsResult {
  const col = desc.collection;
  const idField = col?.detail?.idField ?? "id";
  const allRows = toJsonRows(rawRows);
  const { ordered, sort } = filterAndOrder(allRows, idField, node, parentIds, input);
  return {
    format: "row-set",
    version: "1.0.0",
    rows: ordered.slice(input.offset, input.offset + input.limit),
    total: ordered.length,
    offset: input.offset,
    limit: input.limit,
    source: { entityKind: schema.kind, id: input.id },
    ...(desc.entityKind ? { entityKind: desc.entityKind } : {}),
    idField,
    ...rowSetHints(col),
    operation: desc.name,
    fields: buildFields(desc, allRows),
    view: buildView(node, col?.columns, system, sort, input.settings),
  };
}

function resolveSource(node: Node, context: OperationContext) {
  const reads = context.describeWorkspaceReads?.() ?? [];
  const desc = reads.find((d) => d.name === nonEmpty(node["sourceOperation"]));
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!desc || !invoke) throw new Error("Source read forbidden");
  return { reads, desc, invoke };
}

function requireGraph(ctx: PluginContext) {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  return backend;
}

async function runQueryRows(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  raw: unknown,
  context: OperationContext,
): Promise<RowsResult> {
  const backend = requireGraph(ctx);
  const signal = AbortSignal.any([ctx.signal, context.signal]);
  signal.throwIfAborted();
  const input = normalizeRowsInput(raw);
  const scope = resolveScope(context);
  const node = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${input.id}`] })).nodes.get(input.id);
  if (node?.entityType !== "data-query") throw new Error("Query not found");
  const { reads, desc, invoke } = resolveSource(node, context);
  const parentKey = nonEmpty(node["requiredParentRelation"]);
  const parent = parentKey
    ? await readRelatedIds(
        backend,
        scope,
        {
          origin: requireParentRef(node, input.contextRef),
          key: parentKey,
          direction: "in",
        },
        reads,
        invoke,
        signal,
      )
    : undefined;
  const related = input.relationScope
    ? await readRelatedIds(backend, scope, input.relationScope, reads, invoke, signal)
    : undefined;
  const parentIds = parent && related ? new Set([...related].filter((id) => parent.has(id))) : (related ?? parent);
  const system = await isDefaultQuery(node, desc);
  const rawRows = await readListRows(invoke, desc.name, signal);
  return assembleResult(node, desc, rawRows, system, parentIds, input);
}

export function createQueryRowsOp(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec {
  return {
    name: "data-query.rows",
    description: "Execute query with optional required parent context and return row-set",
    locales: { en: { title: "Run query" }, ru: { title: "Выполнение запроса" } },
    permission: "data-query.read",
    entityKind: schema.kind,
    mode: "read",
    scope: "workspace",
    objectRole: "rows",
    inputSchema: rowsInput,
    handler: (raw, context) => runQueryRows(ctx, resolveScope, raw, context),
  };
}
