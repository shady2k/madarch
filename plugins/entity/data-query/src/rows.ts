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
import { readCollectionRows, readSnapshot, rowSetHints, verifyParentAccess, type Node } from "@madarch/entity-runtime";
import {
  buildFields,
  isRec,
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

function pageTotal(raw: unknown, rowCount: number): number {
  return isRec(raw) && typeof raw["total"] === "number" ? raw["total"] : rowCount;
}

function assembleResult(
  node: Node,
  desc: OperationDescriptor,
  rawPage: unknown,
  system: boolean,
  sort: ViewSpec["sort"],
  input: QueryRowsInput,
): RowsResult {
  const col = desc.collection;
  const idField = col?.detail?.idField ?? "id";
  const rows = toJsonRows(rawPage);
  return {
    format: "row-set",
    version: "1.0.0",
    rows,
    total: pageTotal(rawPage, rows.length),
    offset: input.offset,
    limit: input.limit,
    source: { entityKind: schema.kind, id: input.id },
    ...(desc.entityKind ? { entityKind: desc.entityKind } : {}),
    idField,
    ...rowSetHints(col),
    ...(system ? { systemView: true } : {}),
    operation: desc.name,
    fields: buildFields(desc),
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

function queryPageInput(
  node: Node,
  input: QueryRowsInput,
  relations: readonly { originId: string; key: string; direction: "in" | "out" }[],
) {
  const filter = combineFilters(parseJsonField(node["filterJson"], parseQueryFilter), input.settings?.filter);
  const sort = input.settings?.sort ?? parseJsonField(node["sortJson"], parseQuerySort);
  const pageInput = {
    limit: input.limit,
    offset: input.offset,
    ...(filter ? { filter } : {}),
    ...(sort ? { sort } : {}),
    ...(input.search ? { search: input.search } : {}),
    ...(relations.length ? { relations } : {}),
  };
  return { pageInput, sort };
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
  const relations: { originId: string; key: string; direction: "in" | "out" }[] = [];
  if (parentKey) {
    const parentRef = requireParentRef(node, input.contextRef);
    await verifyParentAccess(parentRef, reads, invoke, signal);
    relations.push({ originId: parentRef.id, key: parentKey, direction: "in" });
  }
  if (input.relationScope) {
    await verifyParentAccess(input.relationScope.origin, reads, invoke, signal);
    relations.push({
      originId: input.relationScope.origin.id,
      key: input.relationScope.key,
      direction: input.relationScope.direction,
    });
  }
  const system = await isDefaultQuery(nonEmpty(node["slug"]), node.id, desc);
  const { pageInput, sort } = queryPageInput(node, input, relations);
  const rawPage = await readCollectionRows(desc, reads, invoke, pageInput, signal);
  return assembleResult(node, desc, rawPage, system, sort, input);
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
