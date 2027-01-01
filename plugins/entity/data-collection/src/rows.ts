import { graph, type Scope } from "@madarch/contract-graph";
import type { RowsResult, ViewSpec } from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import {
  decodeSourcePage,
  normalizeRowsInput,
  readCollectionRows,
  readRowSetText,
  readSnapshot,
  readStoredFilter,
  readStoredSort,
  rowSetFields,
  rowSetHints,
  rowSetRequest,
  verifyParentAccess,
  type Node,
  type RowSetInput,
} from "@madarch/entity-runtime";
import { rowsInput } from "./rows.operation-schemas.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

function buildView(node: Node, desc: OperationDescriptor, sort: ViewSpec["sort"], settings?: ViewSpec): ViewSpec {
  const cols = Array.isArray(node["defaultColumns"]) ? (node["defaultColumns"] as string[]) : desc.collection?.columns;
  return { ...(cols ? { columns: cols } : {}), ...(sort ? { sort } : {}), ...settings };
}

function buildRowsResult(
  node: Node,
  desc: OperationDescriptor,
  { rows, total }: ReturnType<typeof decodeSourcePage>,
  input: RowSetInput,
  sort: ViewSpec["sort"],
): RowsResult {
  const col = desc.collection;
  const idField = col?.detail?.idField ?? "id";
  return {
    format: "row-set",
    version: "1.0.0",
    rows,
    total,
    offset: input.offset,
    limit: input.limit,
    source: { entityKind: schema.kind, id: input.id },
    ...(desc.entityKind ? { entityKind: desc.entityKind } : {}),
    idField,
    ...rowSetHints(col),
    operation: desc.name,
    fields: rowSetFields(desc),
    view: buildView(node, desc, sort, input.settings),
  };
}

function resolveSourceDesc(node: Node, context: OperationContext) {
  const sourceOp = readRowSetText(node["sourceOperation"]);
  const reads = context.describeWorkspaceReads?.() ?? [];
  const desc = reads.find((d) => d.name === sourceOp);
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!desc || !invoke) throw new Error("Source read forbidden");
  return { desc, invoke, reads };
}

function collectionDefaults(input: RowSetInput, node: Node) {
  return {
    filter: input.settings?.filter ?? readStoredFilter(node["defaultFilterJson"]),
    sort: input.settings?.sort ?? readStoredSort(node["defaultSortJson"]),
  };
}

function collectionPageInput(
  input: RowSetInput,
  node: Node,
  relations: readonly { originId: string; key: string; direction: "in" | "out" }[],
) {
  const { filter, sort } = collectionDefaults(input, node);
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

async function runCollectionRows(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  input: RowSetInput,
  context: OperationContext,
): Promise<RowsResult> {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  const signal = AbortSignal.any([ctx.signal, context.signal]);
  signal.throwIfAborted();
  const scope = resolveScope(context);
  const node = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${input.id}`] })).nodes.get(input.id);
  if (!node || node.entityType !== "data-collection") throw new Error("Collection not found");
  const { desc, invoke, reads } = resolveSourceDesc(node, context);
  const relations: { originId: string; key: string; direction: "in" | "out" }[] = [];
  if (input.relationScope) {
    await verifyParentAccess(input.relationScope.origin, reads, invoke, signal);
    relations.push({
      originId: input.relationScope.origin.id,
      key: input.relationScope.key,
      direction: input.relationScope.direction,
    });
  }
  const { pageInput, sort } = collectionPageInput(input, node, relations);
  const response = await readCollectionRows(desc, reads, invoke, pageInput, signal);
  return buildRowsResult(node, desc, decodeSourcePage(response), input, sort);
}

export function createCollectionRowsOp(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec {
  return {
    name: "data-collection.rows",
    description: "Execute collection read and return row-set result",
    locales: { en: { title: "Read collection rows" }, ru: { title: "Чтение строк коллекции" } },
    permission: "data-collection.read",
    entityKind: schema.kind,
    mode: "read",
    scope: "workspace",
    objectRole: "rows",
    inputSchema: rowsInput,
    handler: (raw, context) =>
      runCollectionRows(ctx, resolveScope, normalizeRowsInput(rowSetRequest.parse(raw)), context),
  };
}
