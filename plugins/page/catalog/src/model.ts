import { localizeAuthoringGuide, type AuthoringGuideText } from "@madarch/contract-operations";
import { localization, lookupLabel } from "@madarch/contract-i18n";
import {
  catalogTypeLocation,
  loadCollectionCounts,
  loadQueryHrefs,
  schemaPresentation,
  hashHref,
  jsonObject,
  type JsonObject,
  type JsonValue,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { catalogFieldLabel, catalogFieldPurpose } from "./field-labels.ts";
import { parseEndpoints, type CatalogDependencyEndpoint } from "./dependency-diagram.ts";
import {
  buildSchemaDiagram,
  buildSchemaDiagramEngines,
  schemaNodePrefixes,
  type DiagramEngineSource,
  type FieldEntry,
} from "./schema-diagram.ts";
import { t } from "./messages.ts";
import { navigation, placement, type CatalogBindings } from "./bindings.ts";

import {
  ownerPresentation,
  catalogRelations,
  relationSources,
  stringItems,
  translate,
  type OpDesc,
  type CatalogRelation,
} from "./presentation.ts";

type Json = JsonValue | undefined;

export type { FieldEntry };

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
  readonly authoringGuide?: AuthoringGuideText;
  readonly authoringGuideLabels?: Readonly<Record<string, string>>;
  readonly count?: number;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly CatalogRelation[];
  readonly endpoints?: readonly CatalogDependencyEndpoint[];
  readonly catalogSources?: readonly CatalogSourceEntry[];
  readonly schemaDiagram: string;
  readonly schemaDiagrams?: readonly DiagramEngineSource[];
  readonly schemaNodePrefixes?: ReadonlyMap<string, string>;
  readonly keyFields?: readonly string[];
  readonly idPrefix?: string;
}

interface CatalogSourceEntry {
  readonly id: string;
  readonly document: string;
  readonly details: string;
  readonly href: string | undefined;
  readonly kind: "defined" | "adapted";
  readonly internal: boolean;
}

function catalogSourceHref(raw: Json): string | undefined {
  const url = typeof raw === "string" ? URL.parse(raw) : null;
  return url?.protocol === "https:" ? url.href : undefined;
}

function readCatalogSources(raw: Json): readonly CatalogSourceEntry[] {
  if (!Array.isArray(raw)) return [];
  return (raw as JsonValue[]).flatMap((item) => {
    const source = jsonObject(item);
    if (!source || typeof source.id !== "string" || typeof source.document !== "string") return [];
    if (source.kind !== "defined" && source.kind !== "adapted") return [];
    const details = [source.publisher, source.version, source.locator]
      .filter((value): value is string => typeof value === "string")
      .join(" · ");
    return [
      {
        id: source.id,
        document: source.document,
        details,
        href: catalogSourceHref(source.url),
        kind: source.kind,
        internal: source.internal === true,
      },
    ];
  });
}

export interface CatalogArea {
  readonly id: string;
  readonly label: string;
  readonly items: readonly CatalogEntry[];
}

function kindLabel(rule: Json): string {
  const row = jsonObject(rule);
  const kind = typeof row?.type === "string" ? row.type : Array.isArray(row?.values) ? "enum" : "text";
  return translate(schemaPresentation, `type-${kind}`, kind);
}

function enumValuesRule(values: Json, op: OpDesc): string | undefined {
  const options = stringItems(values);
  if (!options.length) return undefined;
  const labels = options
    .slice(0, 4)
    .map((value) => lookupLabel(`entity.${op.owner}`, op.collection?.locales, `value-${value}`));
  if (labels.some((label) => label === undefined)) return undefined;
  const summary = labels.join(", ") + (options.length > labels.length ? "…" : "");
  return t("rule-values", { values: summary });
}

function keyRule(name: string, keys: ReadonlySet<string>, legacyKeys: ReadonlySet<string>): string | undefined {
  if (keys.has(name)) return t("rule-key");
  return legacyKeys.has(name) ? t("rule-legacy-key") : undefined;
}

function nullabilityRule(nullable: Json): string | undefined {
  if (nullable === false) return t("rule-required");
  return nullable === true ? t("rule-optional") : undefined;
}

function fieldRulesList(
  name: string,
  rule: Json,
  keys: ReadonlySet<string>,
  legacyKeys: ReadonlySet<string>,
  op: OpDesc,
): readonly string[] {
  const row = jsonObject(rule);
  const candidates = [
    keyRule(name, keys, legacyKeys),
    nullabilityRule(row?.nullable),
    row?.technical === true ? t("rule-technical") : undefined,
    row?.translatable === true ? t("rule-translatable") : undefined,
    enumValuesRule(row?.values, op),
  ];
  return candidates.filter((item): item is string => item !== undefined);
}

function fieldPurpose(rule: Json, op: OpDesc, name: string): string | undefined {
  const row = jsonObject(rule);
  if (typeof row?.description === "string" && row.description.trim()) return row.description.trim();
  if (typeof row?.purpose === "string" && row.purpose.trim()) return row.purpose.trim();
  return catalogFieldPurpose(op.owner, op.collection?.locales, name);
}

function parseFields(raw: JsonObject, op: OpDesc): readonly FieldEntry[] {
  const rules = jsonObject(raw.fieldRules) ?? {};
  const keys = new Set(stringItems(raw.key));
  const legacyKeys = new Set(stringItems(raw.legacyKey));
  const list = stringItems(raw.fields);
  const names = list.length ? list : Object.keys(rules);
  return names.map((name) => {
    const fieldRules = fieldRulesList(name, rules[name], keys, legacyKeys, op);
    const purpose = fieldPurpose(rules[name], op, name);
    return {
      name,
      label: catalogFieldLabel(op.owner, op.collection?.locales, name),
      kind: kindLabel(rules[name]),
      ...(fieldRules.length > 0 ? { rules: fieldRules } : {}),
      ...(purpose ? { purpose } : {}),
    };
  });
}

async function fetchSchema(context: UiComponentContext, op: OpDesc): Promise<JsonObject | undefined> {
  const type = op.entityType ?? op.name.replace(/\.list$/, "");
  const result = jsonObject((await context.invoke("graph.types", { type }, context.signal).catch(() => null)) as Json);
  return jsonObject(result?.schema);
}

function authoringGuideMeta(schema: JsonObject, op: OpDesc) {
  const authoringGuide = localizeAuthoringGuide(schema.authoringGuide, localization()?.language() ?? "en");
  if (!authoringGuide) return {};
  const authoringGuideLabels = Object.fromEntries(
    Object.keys(authoringGuide.hints).map((path) => [path, catalogFieldLabel(op.owner, op.collection?.locales, path)]),
  );
  return { authoringGuide, authoringGuideLabels };
}

function passportMeta(schema: JsonObject | undefined, op: OpDesc) {
  if (!schema) return {};
  const keyFields = stringItems(schema.key);
  const idPrefix = typeof schema.idPrefix === "string" ? schema.idPrefix : undefined;
  return {
    catalogSources: readCatalogSources(schema.catalogSources),
    ...authoringGuideMeta(schema, op),
    ...(keyFields.length > 0 ? { keyFields } : {}),
    ...(idPrefix ? { idPrefix } : {}),
  };
}

function schemaDiagramMeta(
  prefix: string,
  label: string,
  typeLabels: ReadonlyMap<string, string>,
  typeFields: ReadonlyMap<string, readonly FieldEntry[]>,
  schema: JsonObject | undefined,
  fields: readonly FieldEntry[],
  relations: readonly CatalogRelation[],
) {
  if (!schema && relations.length === 0) return { schemaDiagram: "" };
  const input = {
    prefix,
    label,
    typeLabels,
    typeFields,
    fields,
    relations,
  };
  return {
    schemaDiagram: buildSchemaDiagram(input),
    schemaDiagrams: buildSchemaDiagramEngines(input),
    schemaNodePrefixes: schemaNodePrefixes(input),
  };
}

function opEntryLabel(op: OpDesc, prefix: string): string {
  const presentation = ownerPresentation(op);
  return translate(presentation, "menu", translate(presentation, "label", op.collection?.label ?? prefix));
}

const EXTRA_RELATED_FIELDS_LIMIT = 4;

export function compactRelatedFields(fields: readonly FieldEntry[]): readonly FieldEntry[] {
  const isTechnical = (field: FieldEntry) => field.rules?.includes(t("rule-technical")) === true;
  const isKey = (field: FieldEntry) => field.rules?.includes(t("rule-key")) === true;
  const keys = fields.filter((field) => isKey(field));
  const extra = [
    ...fields.filter((field) => !isKey(field) && !isTechnical(field)),
    ...fields.filter((field) => !isKey(field) && isTechnical(field)),
  ].slice(0, EXTRA_RELATED_FIELDS_LIMIT);
  return [...keys, ...extra];
}

function buildTypeFieldsIndex(
  ops: readonly OpDesc[],
  schemas: readonly (JsonObject | undefined)[],
): ReadonlyMap<string, readonly FieldEntry[]> {
  const map = new Map<string, readonly FieldEntry[]>();
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    const schema = schemas[i];
    if (!op || !schema) continue;
    const prefix = op.name.slice(0, -5);
    map.set(prefix, compactRelatedFields(parseFields(schema, op)));
  }
  return map;
}

function toEntry(
  op: OpDesc,
  count: number | undefined,
  schema: JsonObject | undefined,
  config: CatalogBindings,
  queryHref: string | undefined,
  typeLabels: ReadonlyMap<string, string>,
  relations: readonly CatalogRelation[],
  typeFields: ReadonlyMap<string, readonly FieldEntry[]>,
): CatalogEntry {
  const prefix = op.name.slice(0, -5);
  const presentation = ownerPresentation(op);
  const label = translate(presentation, "menu", translate(presentation, "label", op.collection?.label ?? prefix));
  const fields = schema ? parseFields(schema, op) : [];
  const endpoints = schema ? parseEndpoints(schema, relations) : [];
  return {
    pluginId: op.owner,
    enabled: true,
    listOp: op.name,
    prefix,
    label,
    about: translate(presentation, "description", op.description),
    ...placement(op, config),
    ...navigation(op, config),
    ...passportMeta(schema, op),
    ...(queryHref ? { queryHref } : {}),
    ...(count !== undefined ? { count } : {}),
    fields,
    relations,
    endpoints,
    ...schemaDiagramMeta(prefix, label, typeLabels, typeFields, schema, fields, relations),
  };
}

function withCollectionPresentation(op: OpDesc, schema: JsonObject | undefined): OpDesc {
  const presentation = jsonObject(schema?.collection);
  if (!presentation || !op.collection) return op;
  const { space, label, columns } = presentation;
  const collection = {
    ...op.collection,
    ...(typeof space === "string" && { space }),
    ...(typeof label === "string" && { label }),
    ...(Array.isArray(columns) && { columns: stringItems(columns) }),
  };
  return { ...op, collection };
}

function typeCollection(raw: Json, types: ReadonlyMap<string | undefined, OpDesc>): OpDesc[] {
  const type = jsonObject(raw);
  if (typeof type?.type !== "string") return [];
  const metadata = jsonObject(type.collection);
  if (typeof metadata?.label !== "string" || typeof metadata.space !== "string") return [];
  const descriptor: OpDesc = types.get(type.type) ?? {
    name: `${type.type}.list`,
    owner: type.type,
    description: metadata.label,
    entityType: type.type,
  };
  const collection = {
    ...descriptor.collection,
    space: metadata.space,
    label: metadata.label,
    columns: stringItems(metadata.columns),
  };
  return [{ ...descriptor, ...(typeof type.entityKind === "string" && { entityKind: type.entityKind }), collection }];
}

async function catalogDescriptors(context: UiComponentContext): Promise<readonly OpDesc[]> {
  const collections = context.operations.filter((op) => op.collection !== undefined);
  if (!context.operations.some(({ name }) => name === "graph.types")) return collections;
  const result = jsonObject((await context.invoke("graph.types", {}, context.signal).catch(() => null)) as Json);
  if (!Array.isArray(result?.types)) return collections;
  const types = new Map(collections.map((op) => [op.entityType, op]));
  const registered = result.types.flatMap((raw: Json) => typeCollection(raw, types));
  const discovered = new Set(registered.map(({ name }) => name));
  return [...registered, ...collections.filter(({ name }) => !discovered.has(name))];
}

export async function loadCatalogEntries(
  context: UiComponentContext,
  config: CatalogBindings = {},
  extraTypeLabels?: ReadonlyMap<string, string>,
  liveCounts?: ReadonlyMap<string, number>,
): Promise<readonly CatalogEntry[]> {
  const descriptors = await catalogDescriptors(context);
  const names = descriptors.map((op) => op.name);
  const missing = liveCounts ? names.filter((name) => !liveCounts.has(name)) : names;
  const [fetched, queryHrefs, schemas] = await Promise.all([
    missing.length
      ? loadCollectionCounts({ ...context, operations: [...context.operations, ...descriptors] }, missing)
      : Promise.resolve(new Map<string, number>()),
    loadQueryHrefs(context.operations, context.invoke, context.signal),
    Promise.all(descriptors.map((op) => fetchSchema(context, op))),
  ]);
  const counts = new Map<string, number>([...(liveCounts ?? []), ...fetched]);
  const ops = descriptors.map((op, index) => withCollectionPresentation(op, schemas[index]));
  const sources = relationSources(ops);
  const typeLabels = new Map(extraTypeLabels);
  const schemasByPrefix = new Map(ops.map((op, index) => [op.name.slice(0, -5), schemas[index]]));
  for (const op of ops) {
    const prefix = op.name.slice(0, -5);
    typeLabels.set(prefix, opEntryLabel(op, prefix));
  }
  const typeFields = buildTypeFieldsIndex(ops, schemas);
  const relations = catalogRelations(schemasByPrefix, typeLabels, sources, config.presentation);
  const items = ops.map((op, index) =>
    toEntry(
      op,
      counts.get(op.name),
      schemas[index],
      config,
      queryHrefs.get(op.name),
      typeLabels,
      relations.get(op.name.slice(0, -5)) ?? [],
      typeFields,
    ),
  );
  return items.sort((a, b) => a.areaOrder - b.areaOrder || a.label.localeCompare(b.label));
}

const includesTerm = (value: string, term: string): boolean => value.toLocaleLowerCase().includes(term);

function primaryMatchRank(entry: CatalogEntry, term: string): number | undefined {
  const label = entry.label.toLocaleLowerCase();
  const prefix = entry.prefix.toLocaleLowerCase();
  if (label === term) return 0;
  if (prefix === term) return 1;
  if (label.startsWith(term)) return 2;
  if (prefix.startsWith(term)) return 3;
  if (label.split(/[\s\-_/.,()]+/).some((word) => word.startsWith(term))) return 4;
  if (label.includes(term)) return 5;
  return prefix.includes(term) ? 6 : undefined;
}

function secondaryMatchRank(entry: CatalogEntry, term: string): number | undefined {
  if (includesTerm(entry.about, term)) return 7;
  if (includesTerm(entry.areaLabel, term) || includesTerm(entry.section, term)) return 8;
  const inFields = entry.fields.some((f) => [f.name, f.label, f.kind].some((v) => includesTerm(v, term)));
  const inRels = entry.relations.some(({ id, label }) => includesTerm(id, term) || includesTerm(label, term));
  return inFields || inRels ? 9 : undefined;
}

export function queryMatchRank(entry: CatalogEntry, rawQuery: string): number | undefined {
  const term = rawQuery.trim().toLocaleLowerCase();
  if (!term) return 0;
  return primaryMatchRank(entry, term) ?? secondaryMatchRank(entry, term);
}

export function matchesQuery(entry: CatalogEntry, rawQuery: string): boolean {
  return queryMatchRank(entry, rawQuery) !== undefined;
}

export function rankCatalogEntries(entries: readonly CatalogEntry[], rawQuery: string): readonly CatalogEntry[] {
  const term = rawQuery.trim();
  if (!term) return entries;
  return entries
    .map((entry, index) => ({ entry, index, rank: queryMatchRank(entry, term) }))
    .filter((item): item is { entry: CatalogEntry; index: number; rank: number } => item.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.entry);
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

export function catalogTypeHref(
  pages: UiComponentContext["pages"],
  entry: Pick<CatalogEntry, "enabled" | "listOp"> | undefined,
): string | undefined {
  if (!entry?.enabled || !entry.listOp) return undefined;
  return catalogTypeLocation(pages, entry.listOp)?.typeHref;
}
