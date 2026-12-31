import { graph, type Scope } from "@madarch/contract-graph";
import {
  parseQueryFilter,
  parseQuerySort,
  type RelationScope,
  type RowFieldMeta,
  type RowsResult,
  type ViewSpec,
} from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { readSnapshot, rowSetHints, verifyParentAccess, type Node } from "@madarch/entity-runtime";
import { toJsonRows } from "./filter.ts";
import { rowsInput } from "./rows.operation-schemas.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const parseIntBound = (raw: unknown, fb: number, min: number, max: number): number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fb;

function normalizeRowsInput(raw: unknown) {
  const input = raw as {
    id: string;
    search?: string;
    offset?: number;
    limit?: number;
    settings?: ViewSpec;
    relationScope?: RelationScope;
  };
  return {
    ...input,
    id: input.id.trim(),
    search: input.search?.trim() ?? "",
    offset: parseIntBound(input.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: parseIntBound(input.limit, 50, 1, 200),
  };
}

const fieldLabelOf = (
  key: string,
  labels: Readonly<Record<string, string>>,
  fields: Readonly<Record<string, string>>,
) => labels[`field-${key}`] ?? fields[key] ?? key;

const localeLabels = (col: OperationDescriptor["collection"]): Readonly<Record<string, string>> =>
  col?.locales?.ru ?? col?.locales?.en ?? {};

function buildFields(desc: OperationDescriptor): RowFieldMeta[] {
  const col = desc.collection;
  const fieldMap = col?.fields ?? {};
  const baseCols = col?.columns ?? [];
  const labels = localeLabels(col);
  if (col?.fieldKeys)
    return col.fieldKeys.flatMap((key) => {
      const label = labels[`field-${key}`] ?? fieldMap[key];
      if (!label) return [];
      const localized = Object.entries(col.locales ?? {}).flatMap(([lang, messages]) => {
        const value = messages[`field-${key}`];
        return value ? [[lang, value] as const] : [];
      });
      return [{ key, label, labels: Object.fromEntries(localized), format: "text", sortable: true }];
    });
  return [...new Set([...baseCols, ...Object.keys(fieldMap)])]
    .filter((k) => k !== "entityType")
    .map((key) => ({ key, label: fieldLabelOf(key, labels, fieldMap), format: "text", sortable: true }));
}

function parseJsonField<T>(raw: unknown, parse: (v: unknown) => T | undefined): T | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    return parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function buildView(node: Node, desc: OperationDescriptor, sort: ViewSpec["sort"], settings?: ViewSpec): ViewSpec {
  const cols = Array.isArray(node["defaultColumns"]) ? (node["defaultColumns"] as string[]) : desc.collection?.columns;
  return { ...(cols ? { columns: cols } : {}), ...(sort ? { sort } : {}), ...settings };
}

function buildRowsResult(
  node: Node,
  desc: OperationDescriptor,
  rawPage: unknown,
  input: ReturnType<typeof normalizeRowsInput>,
  sort: ViewSpec["sort"],
): RowsResult {
  const rows = toJsonRows(rawPage);
  const col = desc.collection;
  const idField = col?.detail?.idField ?? "id";
  const total =
    typeof rawPage === "object" && rawPage !== null && typeof (rawPage as { total?: unknown }).total === "number"
      ? (rawPage as { total: number }).total
      : rows.length;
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
    fields: buildFields(desc),
    view: buildView(node, desc, sort, input.settings),
  };
}

function resolveSourceDesc(node: Node, context: OperationContext) {
  const sourceOp = nonEmpty(node["sourceOperation"]);
  const reads = context.describeWorkspaceReads?.() ?? [];
  const desc = reads.find((d) => d.name === sourceOp);
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!desc || !invoke) throw new Error("Source read forbidden");
  return { desc, invoke, reads };
}

function collectionDefaults(input: ReturnType<typeof normalizeRowsInput>, node: Node) {
  return {
    filter: input.settings?.filter ?? parseJsonField(node["defaultFilterJson"], parseQueryFilter),
    sort: input.settings?.sort ?? parseJsonField(node["defaultSortJson"], parseQuerySort),
  };
}

function collectionPageInput(
  input: ReturnType<typeof normalizeRowsInput>,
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

function readRows(
  desc: ReturnType<typeof resolveSourceDesc>["desc"],
  reads: ReturnType<typeof resolveSourceDesc>["reads"],
  invoke: ReturnType<typeof resolveSourceDesc>["invoke"],
  input: ReturnType<typeof collectionPageInput>["pageInput"],
  signal: AbortSignal,
) {
  if (!desc.entityType || !reads.some(({ name }) => name === "graph.search")) return invoke(desc.name, input, signal);
  const { search, ...pagination } = input;
  return invoke("graph.search", { ...pagination, type: desc.entityType, ...(search && { query: search }) }, signal);
}

async function runCollectionRows(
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
  const response = await readRows(desc, reads, invoke, pageInput, signal);
  return buildRowsResult(node, desc, response, input, sort);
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
    handler: (raw, context) => runCollectionRows(ctx, resolveScope, raw, context),
  };
}
