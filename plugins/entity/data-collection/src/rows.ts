import { graph, type Scope } from "@madarch/contract-graph";
import {
  parseQueryFilter,
  parseQuerySort,
  parseViewSpec,
  type RowFieldMeta,
  type RowsResult,
  type ViewSpec,
} from "@madarch/contract-object";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { readSnapshot, type Node } from "@madarch/entity-runtime";
import { compareRows, matchFilter, matchSearch, toJsonRows, type Row } from "./filter.ts";
import { schema } from "./schema.ts";

type Data = Readonly<Record<string, unknown>>;
type ResolveScope = (c: OperationContext) => Scope;

const isRec = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const parseIntBound = (raw: unknown, fb: number, min: number, max: number): number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fb;

function parseInput(raw: unknown) {
  if (!isRec(raw)) throw new Error("Expected object");
  const id = nonEmpty(raw["id"]);
  if (!id) throw new Error("Expected id");
  const search = typeof raw["search"] === "string" ? raw["search"].trim() : "";
  const settings = raw["settings"] !== undefined ? parseViewSpec(raw["settings"]) : undefined;
  if (raw["settings"] !== undefined && !settings) throw new Error("Invalid view settings");
  return {
    id,
    search,
    offset: parseIntBound(raw["offset"], 0, 0, 10000),
    limit: parseIntBound(raw["limit"], 50, 1, 200),
    ...(settings ? { settings } : {}),
  };
}

const fieldLabelOf = (
  key: string,
  labels: Readonly<Record<string, string>>,
  fields: Readonly<Record<string, string>>,
) => labels[`field-${key}`] ?? fields[key] ?? key;

const localeLabels = (col: OperationDescriptor["collection"]): Readonly<Record<string, string>> =>
  col?.locales?.ru ?? col?.locales?.en ?? {};

function buildFields(desc: OperationDescriptor, rows: readonly Row[]): RowFieldMeta[] {
  const col = desc.collection;
  const fieldMap = col?.fields ?? {};
  const baseCols = col?.columns ?? [];
  const rowKeys = rows[0] ? Object.keys(rows[0]) : [];
  const labels = localeLabels(col);
  return [...new Set([...baseCols, ...Object.keys(fieldMap), ...rowKeys])]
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

function buildView(node: Node, sort: ViewSpec["sort"], settings?: ViewSpec): ViewSpec {
  const cols = Array.isArray(node["defaultColumns"]) ? (node["defaultColumns"] as string[]) : undefined;
  return { ...(cols ? { columns: cols } : {}), ...(sort ? { sort } : {}), ...settings };
}

function filterAndOrder(rows: readonly Row[], node: Node, input: ReturnType<typeof parseInput>) {
  const filter = input.settings?.filter ?? parseJsonField(node["defaultFilterJson"], parseQueryFilter);
  const sort = input.settings?.sort ?? parseJsonField(node["defaultSortJson"], parseQuerySort);
  const matched = rows.filter((r) => (!filter || matchFilter(r, filter)) && matchSearch(r, input.search));
  return { ordered: sort ? [...matched].sort((a, b) => compareRows(a, b, sort)) : matched, sort };
}

function buildRowsResult(
  node: Node,
  desc: OperationDescriptor,
  rawRows: unknown,
  input: ReturnType<typeof parseInput>,
): RowsResult {
  const allRows = toJsonRows(rawRows);
  const { ordered, sort } = filterAndOrder(allRows, node, input);
  const col = desc.collection;
  return {
    format: "row-set",
    version: "1.0.0",
    rows: ordered.slice(input.offset, input.offset + input.limit),
    total: ordered.length,
    offset: input.offset,
    limit: input.limit,
    source: { entityKind: schema.kind, id: input.id },
    ...(desc.entityKind ? { entityKind: desc.entityKind } : {}),
    idField: col?.detail?.idField ?? "id",
    titleField: col?.titleField ?? "title",
    fields: buildFields(desc, allRows),
    view: buildView(node, sort, input.settings),
  };
}

function resolveSourceDesc(node: Node, context: OperationContext) {
  const sourceOp = nonEmpty(node["sourceOperation"]);
  const desc = (context.describeWorkspaceReads?.() ?? []).find((d) => d.name === sourceOp);
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!desc || !invoke) throw new Error("Source read forbidden");
  return { desc, invoke };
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
  const input = parseInput(raw);
  const node = (
    await readSnapshot(backend, resolveScope(context), signal, 50, { ids: [`node:${input.id}`] })
  ).nodes.get(input.id);
  if (!node || node.entityType !== "data-collection") throw new Error("Collection not found");
  const { desc, invoke } = resolveSourceDesc(node, context);
  return buildRowsResult(node, desc, await invoke(desc.name, { limit: 200 }, signal), input);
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
    inputSchema: { parse: parseInput },
    handler: (raw, context) => runCollectionRows(ctx, resolveScope, raw, context),
  };
}
