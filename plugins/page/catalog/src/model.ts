import { localizeAuthoringGuide, type AuthoringGuideText } from "@madarch/contract-operations";
import { localization, lookupLabel } from "@madarch/contract-i18n";
import {
  catalogTypeLocation,
  loadCollectionCounts,
  loadQueryHrefs,
  schemaPresentation,
  hashHref,
  record,
  resolveRelationLabel,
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
  parseRelations,
  relationSources,
  stringItems,
  translate,
  type OpDesc,
  type Presentation,
  type CatalogRelation,
  type RelationTypeIndex,
} from "./presentation.ts";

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

function catalogSourceHref(raw: unknown): string | undefined {
  const url = typeof raw === "string" ? URL.parse(raw) : null;
  return url?.protocol === "https:" ? url.href : undefined;
}

function readCatalogSources(raw: unknown): readonly CatalogSourceEntry[] {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[]).flatMap((item) => {
    const source = record(item);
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

function kindLabel(rule: unknown): string {
  const row = record(rule);
  const kind = typeof row?.type === "string" ? row.type : Array.isArray(row?.values) ? "enum" : "text";
  return translate(schemaPresentation, `type-${kind}`, kind);
}

function enumValuesRule(values: unknown, op: OpDesc): string | undefined {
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

function nullabilityRule(nullable: unknown): string | undefined {
  if (nullable === false) return t("rule-required");
  return nullable === true ? t("rule-optional") : undefined;
}

function fieldRulesList(
  name: string,
  rule: unknown,
  keys: ReadonlySet<string>,
  legacyKeys: ReadonlySet<string>,
  op: OpDesc,
): readonly string[] {
  const row = record(rule);
  const candidates = [
    keyRule(name, keys, legacyKeys),
    nullabilityRule(row?.nullable),
    row?.technical === true ? t("rule-technical") : undefined,
    row?.translatable === true ? t("rule-translatable") : undefined,
    enumValuesRule(row?.values, op),
  ];
  return candidates.filter((item): item is string => item !== undefined);
}

function fieldPurpose(rule: unknown, op: OpDesc, name: string): string | undefined {
  const row = record(rule);
  if (typeof row?.description === "string" && row.description.trim()) return row.description.trim();
  if (typeof row?.purpose === "string" && row.purpose.trim()) return row.purpose.trim();
  return catalogFieldPurpose(op.owner, op.collection?.locales, name);
}

function parseFields(raw: Record<string, unknown>, op: OpDesc): readonly FieldEntry[] {
  const rules = record(raw.fieldRules) ?? {};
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

async function fetchSchema(context: UiComponentContext, op: OpDesc): Promise<Record<string, unknown> | undefined> {
  const opName = op.collection?.schemaOperation;
  if (!opName || !context.operations.some(({ name }) => name === opName)) return undefined;
  return record(await context.invoke(opName, {}, context.signal).catch(() => null));
}

function authoringGuideMeta(schema: Record<string, unknown>, op: OpDesc) {
  const authoringGuide = localizeAuthoringGuide(schema.authoringGuide, localization()?.language() ?? "en");
  if (!authoringGuide) return {};
  const authoringGuideLabels = Object.fromEntries(
    Object.keys(authoringGuide.hints).map((path) => [path, catalogFieldLabel(op.owner, op.collection?.locales, path)]),
  );
  return { authoringGuide, authoringGuideLabels };
}

function passportMeta(schema: Record<string, unknown> | undefined, op: OpDesc) {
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
  schema: Record<string, unknown> | undefined,
  fields: readonly FieldEntry[],
  relations: readonly CatalogRelation[],
  relationIndex: ReturnType<typeof indexCatalogEndpoints>,
) {
  if (!schema) return { schemaDiagram: "" };
  const directedRelations = {
    outgoing: relationIndex.outgoing.get(prefix) ?? [],
    inverse: relationIndex.inverse.get(prefix) ?? [],
    labels: Object.fromEntries(relationIndex.labels),
  };
  const input = {
    prefix,
    label,
    typeLabels,
    typeFields,
    schema: {
      ...schema,
      ...(schema.directedRelations || directedRelations.inverse.length ? { directedRelations } : {}),
    },
    fields,
    relations,
  };
  return {
    schemaDiagram: buildSchemaDiagram(input),
    schemaDiagrams: buildSchemaDiagramEngines(input),
    schemaNodePrefixes: schemaNodePrefixes(input),
  };
}

function addRelationPrefix(map: Map<string, Set<string>>, relId: string, prefix: string): void {
  const existing = map.get(relId) ?? new Set<string>();
  existing.add(prefix);
  map.set(relId, existing);
}

function indexSchemaRelations(
  schema: Record<string, unknown> | undefined,
  prefix: string,
  outByRel: Map<string, Set<string>>,
  inByRel: Map<string, Set<string>>,
): void {
  const rel = record(schema?.relations) ?? record(schema?.relationRules) ?? {};
  for (const relId of stringItems(rel.out)) addRelationPrefix(outByRel, relId, prefix);
  for (const relId of stringItems(rel.in)) addRelationPrefix(inByRel, relId, prefix);
}

function opEntryLabel(op: OpDesc, prefix: string): string {
  const presentation = ownerPresentation(op);
  return translate(presentation, "menu", translate(presentation, "label", op.collection?.label ?? prefix));
}

function buildRelationTypeIndex(
  ops: readonly OpDesc[],
  schemas: readonly (Record<string, unknown> | undefined)[],
  extraTypeLabels?: ReadonlyMap<string, string>,
): RelationTypeIndex {
  const labels = new Map<string, string>(extraTypeLabels);
  const outByRel = new Map<string, Set<string>>();
  const inByRel = new Map<string, Set<string>>();
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (!op) continue;
    const prefix = op.name.slice(0, -5);
    labels.set(prefix, opEntryLabel(op, prefix));
    indexSchemaRelations(schemas[i], prefix, outByRel, inByRel);
  }
  return {
    labels,
    outByRel: new Map([...outByRel.entries()].map(([k, v]) => [k, [...v]])),
    inByRel: new Map([...inByRel.entries()].map(([k, v]) => [k, [...v]])),
  };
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
  schemas: readonly (Record<string, unknown> | undefined)[],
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
  schema: Record<string, unknown> | undefined,
  config: CatalogBindings,
  sources: ReadonlyMap<string, Presentation | undefined>,
  queryHref: string | undefined,
  typeIndex: RelationTypeIndex,
  typeFields: ReadonlyMap<string, readonly FieldEntry[]>,
  relationIndex: ReturnType<typeof indexCatalogEndpoints>,
): CatalogEntry {
  const prefix = op.name.slice(0, -5);
  const presentation = ownerPresentation(op);
  const label = translate(presentation, "menu", translate(presentation, "label", op.collection?.label ?? prefix));
  const fields = schema ? parseFields(schema, op) : [];
  const relations = schema ? parseRelations(schema, sources, config.presentation, op.owner, prefix, typeIndex) : [];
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
    ...schemaDiagramMeta(prefix, label, typeIndex.labels, typeFields, schema, fields, relations, relationIndex),
  };
}

function translateDiagramLabel(source: Presentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

function diagramRelationLabel(
  id: string,
  direction: "forward" | "inverse",
  endpoints: readonly [string, string],
  sources: ReadonlyMap<string, Presentation | undefined>,
  preset?: Presentation,
): string {
  const owners = direction === "forward" ? endpoints : [endpoints[1], endpoints[0]];
  for (const owner of owners) {
    const label = resolveRelationLabel(id, translateDiagramLabel, {
      direction,
      endpoints,
      owner,
      sources,
      preset,
      missing: () => "",
    });
    if (label) return label;
  }
  return "";
}

function indexCatalogEndpoints(
  active: ReadonlySet<string>,
  schemas: readonly (Record<string, unknown> | undefined)[],
  sources: ReadonlyMap<string, Presentation | undefined>,
  preset: Presentation | undefined,
) {
  const outgoing = new Map<string, Record<string, unknown>[]>();
  const inverse = new Map<string, Record<string, unknown>[]>();
  for (const schema of schemas) {
    if (!schema) continue;
    const directed = record(schema.directedRelations);
    if (!directed) continue;
    for (const side of ["outgoing", "inverse"] as const) {
      const edges = directed[side];
      if (Array.isArray(edges)) indexDirectedEdges(edges as unknown[], active, outgoing, inverse);
    }
  }
  return { outgoing, inverse, labels: indexDiagramLabels([...outgoing.values()].flat(), sources, preset) };
}

function indexDiagramLabels(
  edges: readonly Record<string, unknown>[],
  sources: ReadonlyMap<string, Presentation | undefined>,
  preset?: Presentation,
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const { relation, from, to } of edges) {
    if (typeof relation !== "string" || typeof from !== "string" || typeof to !== "string") continue;
    for (const direction of ["forward", "inverse"] as const) {
      const label = diagramRelationLabel(relation, direction, [from, to], sources, preset);
      if (label) labels.set(JSON.stringify([direction, relation, from, to]), label);
    }
  }
  return labels;
}

function indexDirectedEdges(
  edges: readonly unknown[],
  active: ReadonlySet<string>,
  outgoing: Map<string, Record<string, unknown>[]>,
  inverse: Map<string, Record<string, unknown>[]>,
): void {
  for (const raw of edges) {
    const edge = record(raw);
    if (!edge || typeof edge.from !== "string" || typeof edge.to !== "string") continue;
    if (!active.has(edge.from) || !active.has(edge.to)) continue;
    appendDirectedEdge(outgoing, edge.from, edge);
    appendDirectedEdge(inverse, edge.to, edge);
  }
}

function appendDirectedEdge(
  index: Map<string, Record<string, unknown>[]>,
  prefix: string,
  edge: Record<string, unknown>,
): void {
  const edges = index.get(prefix) ?? [];
  const duplicate = edges.findIndex(
    ({ from, relation, to }) => from === edge.from && relation === edge.relation && to === edge.to,
  );
  if (duplicate < 0) edges.push(edge);
  else if (edge.labels && !edges[duplicate]?.labels) edges[duplicate] = { ...edges[duplicate], labels: edge.labels };
  index.set(prefix, edges);
}

export async function loadCatalogEntries(
  context: UiComponentContext,
  config: CatalogBindings = {},
  extraTypeLabels?: ReadonlyMap<string, string>,
): Promise<readonly CatalogEntry[]> {
  const ops = context.operations.filter((op) => op.collection && op.name.endsWith(".list"));
  const sources = relationSources(ops);
  const [counts, queryHrefs, schemas] = await Promise.all([
    loadCollectionCounts(
      context,
      ops.map((op) => op.name),
    ),
    loadQueryHrefs(context.operations, context.invoke, context.signal),
    Promise.all(ops.map((op) => fetchSchema(context, op))),
  ]);
  const typeIndex = buildRelationTypeIndex(ops, schemas, extraTypeLabels);
  const typeFields = buildTypeFieldsIndex(ops, schemas);
  const relationIndex = indexCatalogEndpoints(
    new Set(ops.map(({ owner }) => owner)),
    schemas,
    sources,
    config.presentation,
  );
  const items = ops.map((op, index) =>
    toEntry(
      op,
      counts.get(op.name),
      schemas[index],
      config,
      sources,
      queryHrefs.get(op.name),
      typeIndex,
      typeFields,
      relationIndex,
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
