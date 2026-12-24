import { graph, type Graph, type Scope } from "@madarch/contract-graph";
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
import { readListRows, readSnapshot, type Node } from "@madarch/entity-runtime";
import {
  buildFields,
  compareRows,
  isRec,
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

const unwrapDetail = (res: unknown, entityField?: string) => {
  if (!isRec(res)) return undefined;
  const inner = entityField ? res[entityField] : res;
  return isRec(inner) ? inner : undefined;
};

async function verifyParentAccess(
  ref: ObjectRef,
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  signal: AbortSignal,
): Promise<void> {
  const detail = reads.find((d) => d.entityKind === ref.entityKind && d.collection?.detail)?.collection?.detail;
  if (!detail || !reads.some((d) => d.name === detail.operation)) throw new Error("Parent context unavailable");
  const inner = unwrapDetail(
    await invoke(detail.operation, { [detail.inputField]: ref.id }, signal),
    detail.entityField,
  );
  if (!inner || inner[detail.idField] !== ref.id) throw new Error("Parent context not found");
}

function requireParentRef(node: Node, contextRef: ObjectRef | undefined): ObjectRef {
  if (!contextRef) throw new Error("Parent context required");
  const reqKind = nonEmpty(node["requiredParentKind"]);
  if (reqKind && contextRef.entityKind !== reqKind) throw new Error("Invalid parent context kind");
  return contextRef;
}

async function resolveParentIds(
  backend: Graph,
  scope: Scope,
  node: Node,
  contextRef: ObjectRef | undefined,
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  signal: AbortSignal,
): Promise<ReadonlySet<string> | undefined> {
  const rel = nonEmpty(node["requiredParentRelation"]);
  if (!rel) return undefined;
  const ref = requireParentRef(node, contextRef);
  await verifyParentAccess(ref, reads, invoke, signal);
  const snap = await readSnapshot(backend, scope, signal, 50, { edgeEndpointId: ref.id, limit: 500 });
  const ids = new Set<string>();
  for (const edge of snap.edges.values()) {
    if (edge.active && edge.relationType === rel && edge.toId === ref.id) ids.add(edge.fromId);
  }
  return ids;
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
    titleField: col?.titleField ?? "title",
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

async function runQueryRows(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  raw: unknown,
  context: OperationContext,
): Promise<RowsResult> {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  const signal = AbortSignal.any([ctx.signal, context.signal]);
  signal.throwIfAborted();
  const input = normalizeRowsInput(raw);
  const scope = resolveScope(context);
  const node = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${input.id}`] })).nodes.get(input.id);
  if (node?.entityType !== "data-query") throw new Error("Query not found");
  const { reads, desc, invoke } = resolveSource(node, context);
  const parentIds = await resolveParentIds(backend, scope, node, input.contextRef, reads, invoke, signal);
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
