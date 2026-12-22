import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
type OpDesc = UiComponentContext["operations"][number];
import { AREA_LABELS, AREA_ORDER, ENTITY_META, FIELD_KINDS, FIELD_LABELS, RELATION_LABELS } from "./metadata.ts";
import { t } from "./messages.ts";

export interface FieldEntry {
  readonly name: string;
  readonly kind: string;
}

export interface CatalogEntry {
  readonly listOp: string;
  readonly prefix: string;
  readonly label: string;
  readonly areaId: string;
  readonly areaLabel: string;
  readonly section: string;
  readonly about: string;
  readonly count?: number;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly string[];
}

export interface CatalogArea {
  readonly id: string;
  readonly label: string;
  readonly items: readonly CatalogEntry[];
}

function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function kindLabel(rule: unknown): string {
  const row = record(rule);
  if (typeof row?.type === "string") return FIELD_KINDS.get(row.type)?.() ?? t("kind-text");
  return Array.isArray(row?.values) ? t("kind-enum") : t("kind-text");
}

function parseFields(raw: Record<string, unknown>): readonly FieldEntry[] {
  const rules = record(raw.fieldRules) ?? {};
  const list = stringItems(raw.fields);
  const names = list.length ? list : Object.keys(rules);
  return names.map((name) => ({ name, kind: kindLabel(rules[name]) }));
}

function parseRelations(raw: Record<string, unknown>): readonly string[] {
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  return [...new Set([...stringItems(rel.out), ...stringItems(rel.in)])];
}

function compareEntries(a: CatalogEntry, b: CatalogEntry): number {
  const ai = AREA_ORDER.indexOf(a.areaId);
  const bi = AREA_ORDER.indexOf(b.areaId);
  return ai !== bi ? ai - bi : a.label.localeCompare(b.label);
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

async function fetchSchema(context: UiComponentContext, prefix: string): Promise<Record<string, unknown> | undefined> {
  const opName = `${prefix}.schema`;
  if (!context.operations.some(({ name }) => name === opName)) return undefined;
  return record(await context.invoke(opName, {}, context.signal).catch(() => null));
}

function fallbackAreaLabel(areaId: string, op: OpDesc): string {
  const fn = AREA_LABELS.get(areaId);
  if (fn) return fn();
  return op.collection?.space ?? t("area-other");
}

function entryMeta(op: OpDesc, prefix: string) {
  const meta = ENTITY_META.get(prefix);
  const areaId = meta ? meta[0] : "other";
  return {
    label: op.collection?.label ?? prefix,
    areaId,
    areaLabel: fallbackAreaLabel(areaId, op),
    section: meta ? meta[1]() : "",
    about: meta ? meta[2]() : op.description,
  };
}

function toEntry(op: OpDesc, count: number | undefined, schema: Record<string, unknown> | undefined): CatalogEntry {
  const prefix = op.name.slice(0, -5);
  return {
    listOp: op.name,
    prefix,
    ...entryMeta(op, prefix),
    ...(count !== undefined ? { count } : {}),
    fields: schema ? parseFields(schema) : [],
    relations: schema ? parseRelations(schema) : [],
  };
}

export async function loadCatalogEntries(context: UiComponentContext): Promise<readonly CatalogEntry[]> {
  const ops = context.operations.filter((op) => op.collection && op.name.endsWith(".list"));
  const counts = await fetchCounts(
    context,
    ops.map((op) => op.name),
  );
  const items = await Promise.all(
    ops.map(async (op) => toEntry(op, counts.get(op.name), await fetchSchema(context, op.name.slice(0, -5)))),
  );
  return items.sort(compareEntries);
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
    ...entry.fields.flatMap((field) => [field.name, FIELD_LABELS.get(field.name)?.() ?? "", field.kind]),
    ...entry.relations.flatMap((rel) => [rel, RELATION_LABELS.get(rel)?.() ?? ""]),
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

export function entryHref(entry: CatalogEntry): string {
  return entry.prefix === "glossary-term" ? hashHref("glossary") : hashHref("collection", entry.listOp);
}

export function openEntryLabel(entry: CatalogEntry): string {
  if (entry.count !== undefined) return t("open-count-records", { count: entry.count });
  return entry.prefix === "glossary-term" ? t("open-glossary") : t("open-records");
}
