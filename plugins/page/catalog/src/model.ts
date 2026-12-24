import { loadQueryHrefs, schemaPresentation, hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
import { catalogFieldLabel } from "./field-labels.ts";
import { t } from "./messages.ts";
import { navigation, placement, type CatalogBindings } from "./bindings.ts";

import {
  ownerPresentation,
  parseRelations,
  relationSources,
  stringItems,
  translate,
  type OpDesc,
  type Presentation,
  type CatalogRelation,
} from "./presentation.ts";

export interface FieldEntry {
  readonly name: string;
  readonly label: string;
  readonly kind: string;
}

export interface CatalogEntry {
  readonly pluginId: string;
  readonly enabled: boolean;
  readonly listOp: string;
  readonly prefix: string;
  readonly label: string;
  readonly areaId: string;
  readonly areaLabel: string;
  readonly areaOrder: number;
  readonly pageId?: string;
  readonly queryHref?: string;
  readonly openLabel: string;
  readonly section: string;
  readonly about: string;
  readonly count?: number;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly CatalogRelation[];
}

export interface CatalogArea {
  readonly id: string;
  readonly label: string;
  readonly items: readonly CatalogEntry[];
}

function kindLabel(rule: unknown): string {
  const row = record(rule);
  const kind = typeof row?.type === "string" ? row.type : Array.isArray(row?.values) ? "enum" : "text";
  return translate(schemaPresentation, `type-${kind}`, kind);
}

function parseFields(raw: Record<string, unknown>, op: OpDesc): readonly FieldEntry[] {
  const rules = record(raw.fieldRules) ?? {};
  const list = stringItems(raw.fields);
  const names = list.length ? list : Object.keys(rules);
  return names.map((name) => ({
    name,
    label: catalogFieldLabel(op.owner, op.collection?.locales, name),
    kind: kindLabel(rules[name]),
  }));
}

async function fetchCounts(
  context: UiComponentContext,
  collections: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (!collections.length || !context.operations.some(({ name }) => name === "graph.counts")) return new Map();
  const value = record(await context.invoke("graph.counts", { collections }, context.signal).catch(() => null));
  const map = new Map<string, number>();
  for (const name of collections) {
    const count = value?.[name];
    if (typeof count === "number") map.set(name, count);
  }
  return map;
}

async function fetchSchema(context: UiComponentContext, op: OpDesc): Promise<Record<string, unknown> | undefined> {
  const opName = op.collection?.schemaOperation;
  if (!opName || !context.operations.some(({ name }) => name === opName)) return undefined;
  return record(await context.invoke(opName, {}, context.signal).catch(() => null));
}

function toEntry(
  op: OpDesc,
  count: number | undefined,
  schema: Record<string, unknown> | undefined,
  config: CatalogBindings,
  sources: ReadonlyMap<string, Presentation | undefined>,
  queryHref: string | undefined,
): CatalogEntry {
  const prefix = op.name.slice(0, -5);
  const presentation = ownerPresentation(op);
  return {
    pluginId: op.owner,
    enabled: true,
    listOp: op.name,
    prefix,
    label: translate(presentation, "menu", translate(presentation, "label", op.collection?.label ?? prefix)),
    about: translate(presentation, "description", op.description),
    ...placement(op, config),
    ...navigation(op, config),
    ...(queryHref ? { queryHref } : {}),
    ...(count !== undefined ? { count } : {}),
    fields: schema ? parseFields(schema, op) : [],
    relations: schema ? parseRelations(schema, sources, config.presentation, op.owner) : [],
  };
}

export async function loadCatalogEntries(
  context: UiComponentContext,
  config: CatalogBindings = {},
): Promise<readonly CatalogEntry[]> {
  const ops = context.operations.filter((op) => op.collection && op.name.endsWith(".list"));
  const sources = relationSources(ops);
  const [counts, queryHrefs] = await Promise.all([
    fetchCounts(
      context,
      ops.map((op) => op.name),
    ),
    loadQueryHrefs(context.operations, context.invoke, context.signal),
  ]);
  const items = await Promise.all(
    ops.map(async (op) =>
      toEntry(op, counts.get(op.name), await fetchSchema(context, op), config, sources, queryHrefs.get(op.name)),
    ),
  );
  return items.sort((a, b) => a.areaOrder - b.areaOrder || a.label.localeCompare(b.label));
}

export function matchesQuery(entry: CatalogEntry, rawQuery: string): boolean {
  const term = rawQuery.trim().toLocaleLowerCase();
  if (!term) return true;
  const parts = [
    entry.label,
    entry.prefix,
    entry.areaLabel,
    entry.section,
    entry.about,
    ...entry.fields.flatMap((field) => [field.name, field.label, field.kind]),
    ...entry.relations.flatMap(({ id, label }) => [id, label]),
  ];
  return parts.some((part) => part.toLocaleLowerCase().includes(term));
}

export function groupAreas(entries: readonly CatalogEntry[]): readonly CatalogArea[] {
  const map = new Map<string, { label: string; items: CatalogEntry[] }>();
  for (const entry of entries) {
    const existing = map.get(entry.areaId) ?? { label: entry.areaLabel, items: [] };
    existing.items.push(entry);
    map.set(entry.areaId, existing);
  }
  return [...map.entries()].map(([id, value]) => ({ id, label: value.label, items: value.items }));
}

export function formatAreaCounts(items: readonly CatalogEntry[]): string {
  const typesText = t("type-count", { count: items.length });
  const hasCounts = items.some((item) => item.count !== undefined);
  if (!hasCounts) return typesText;
  const recordsTotal = items.reduce((sum, item) => sum + (item.count ?? 0), 0);
  return t("area-summary", { types: typesText, records: t("record-count", { count: recordsTotal }) });
}

export function entryHref(entry: CatalogEntry): string | undefined {
  return entry.pageId ? hashHref(entry.pageId) : entry.queryHref;
}

export function openEntryLabel(entry: CatalogEntry): string {
  if (entry.count !== undefined) return t("open-count-records", { count: entry.count });
  return entry.openLabel;
}
