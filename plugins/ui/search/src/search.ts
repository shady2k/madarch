import { messages } from "@madarch/contract-i18n";
import {
  hashHref,
  jsonObject,
  text,
  type UiComponentContext,
  type UiSearchProps,
  type JsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { label as tKey } from "./messages.ts";

type CollectionMeta = NonNullable<UiComponentContext["operations"][number]["collection"]>;
type HitGroupMeta = { readonly kind: "entity" | "glossary"; readonly groupKey: string; readonly labelKey: string };

export interface SearchHit {
  readonly kind: "entity" | "glossary";
  readonly groupKey: string;
  readonly labelKey: string;
  readonly id?: string;
  readonly href?: string;
  readonly operation?: string;
  readonly title: string;
  readonly snippet: string;
  readonly haystack: string;
}

const ENTITY_GROUP: HitGroupMeta = { kind: "entity", groupKey: "entities", labelKey: "entities" };
const GLOSSARY_GROUP: HitGroupMeta = { kind: "glossary", groupKey: "glossary", labelKey: "glossary" };

function normalizeJson(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  if (Array.isArray(value)) return normalizeArray(value);
  return typeof value === "object" ? normalizeObject(value) : undefined;
}
function normalizeArray(value: readonly unknown[]): JsonValue[] {
  const values: JsonValue[] = [];
  for (const item of value) {
    const normalized = normalizeJson(item);
    if (normalized !== undefined) values.push(normalized);
  }
  return values;
}
function normalizeObject(value: object): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const normalized = normalizeJson(item);
    if (normalized !== undefined) out[key] = normalized;
  }
  return out;
}

function asArray(value: unknown): JsonValue[] {
  const normalized = normalizeJson(value);
  const items = normalized === undefined ? undefined : (jsonObject(normalized)?.items ?? normalized);
  return Array.isArray(items) ? normalizeArray(items) : [];
}

function pickStr(item: JsonObject, keys: readonly string[]): string {
  for (const key of keys) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

const uniqueKeys = (keys: readonly (string | undefined)[]): string[] => [
  ...new Set(keys.filter((key): key is string => Boolean(key))),
];

function pickHitId(row: JsonObject, idField?: string): string | undefined {
  if (idField && typeof row[idField] === "string") return row[idField];
  return typeof row.id === "string" ? row.id : undefined;
}

const findOp = (name: string | undefined, ops?: UiComponentContext["operations"]) =>
  name ? ops?.find((item) => item.name === name) : undefined;

export function groupLabel(
  hit: Pick<SearchHit, "labelKey" | "operation">,
  operations?: UiComponentContext["operations"],
): string {
  const op = findOp(hit.operation, operations);
  const locales = op?.collection?.locales;
  return op && locales?.en?.[hit.labelKey] ? messages(`entity.${op.owner}`, locales)(hit.labelKey) : tKey(hit.labelKey);
}

const declaredGroup = (opName: string | undefined, raw: UiSearchProps) => {
  const group = opName ? raw.collections?.[opName]?.navigation?.searchGroup : undefined;
  return group?.key && group.labelKey ? group : undefined;
};

function resolveGroup(opName: string | undefined, raw: UiSearchProps): HitGroupMeta {
  const isGlossary = Boolean(opName && raw.glossaryOperation === opName);
  const kind = isGlossary ? "glossary" : "entity";
  const group = declaredGroup(opName, raw);
  if (group) return { kind, groupKey: group.key, labelKey: group.labelKey };
  return isGlossary ? GLOSSARY_GROUP : ENTITY_GROUP;
}

function hitMeta(meta?: CollectionMeta) {
  return {
    titleKeys: uniqueKeys([meta?.titleField, meta?.columns[0], "title", "name", "label", "id"]),
    snippetKeys: uniqueKeys([meta?.summaryField, "summary", "description"]),
  };
}

function toHit(
  raw: JsonValue | undefined,
  group: HitGroupMeta,
  operation: string | undefined,
  meta?: CollectionMeta,
): SearchHit {
  const opProp = operation ? { operation } : {};
  const row = jsonObject(raw);
  if (!row) {
    const label = text(raw);
    return { ...group, title: label, snippet: "", haystack: label.toLowerCase(), ...opProp };
  }
  const { titleKeys, snippetKeys } = hitMeta(meta);
  const id = pickHitId(row, meta?.detail?.idField);
  const title = pickStr(row, titleKeys) || text(row);
  return {
    ...group,
    title,
    snippet: pickStr(row, snippetKeys),
    haystack: text(row).toLowerCase(),
    ...(id ? { id } : {}),
    ...opProp,
  };
}

function glossaryGroupFor(glossaryOp?: string, collections?: UiSearchProps["collections"]): HitGroupMeta {
  const props: UiSearchProps = {
    ...(glossaryOp ? { glossaryOperation: glossaryOp } : {}),
    ...(collections ? { collections } : {}),
  };
  const resolved = glossaryOp ? resolveGroup(glossaryOp, props) : undefined;
  return resolved && resolved.groupKey !== "entities" ? resolved : GLOSSARY_GROUP;
}

export function hitsFromData(
  data: unknown,
  glossaryOp?: string,
  collections?: UiSearchProps["collections"],
  operations?: UiComponentContext["operations"],
): SearchHit[] {
  const op = glossaryOp ? operations?.find((item) => item.name === glossaryOp) : undefined;
  const gGroup = glossaryGroupFor(glossaryOp, collections);
  const normalized = normalizeJson(data);
  const obj = normalized === undefined ? undefined : jsonObject(normalized);
  if (obj && (Array.isArray(obj.entities) || Array.isArray(obj.glossary))) {
    return [
      ...asArray(obj.entities).map((item) => toHit(item, ENTITY_GROUP, undefined)),
      ...asArray(obj.glossary).map((item) => toHit(item, gGroup, glossaryOp, op?.collection)),
    ];
  }
  const group = glossaryOp ? gGroup : ENTITY_GROUP;
  return asArray(data).map((item) => toHit(item, group, glossaryOp, op?.collection));
}

function targetOperations(ctx: UiComponentContext): UiComponentContext["operations"] {
  const explicit = ctx.props?.operations;
  if (Array.isArray(explicit)) {
    const allowed = new Set(explicit.filter((item): item is string => typeof item === "string"));
    return ctx.operations.filter((op) => allowed.has(op.name));
  }
  return ctx.operations.filter((op) => Boolean(op.collection));
}

function typeHit(ctx: UiComponentContext, op: UiComponentContext["operations"][number]): SearchHit[] {
  if (!op.collection) return [];
  const typeKey = op.entityType ?? op.name.replace(/\.list$/, "");
  const title = groupLabel({ labelKey: "menu", operation: op.name }, ctx.operations);
  const label = title === "menu" ? op.collection.label : title;
  return [
    {
      ...ENTITY_GROUP,
      groupKey: "entity-types",
      labelKey: "entity-types",
      title: label,
      snippet: "",
      haystack: `${label} ${op.name}`.toLowerCase(),
      href: `${hashHref("catalog")}?${new URLSearchParams({ q: typeKey })}`,
    },
  ];
}

export async function loadHitsFromOperations(
  ctx: UiComponentContext,
  signal: AbortSignal,
  raw: UiSearchProps = (ctx.props ?? {}) as UiSearchProps,
): Promise<SearchHit[]> {
  const ops = targetOperations(ctx);
  const results = await Promise.all(
    ops.map(async (op) => {
      try {
        const res = op.entityType
          ? await ctx.invoke("graph.search", { type: op.entityType, offset: 0 }, signal)
          : await ctx.invoke(op.name, {}, signal);
        const group = resolveGroup(op.name, raw);
        return asArray(res).map((item) => toHit(item, group, op.name, op.collection));
      } catch {
        return [];
      }
    }),
  );
  const types = raw.shellSearch === false ? [] : ops.flatMap((op) => typeHit(ctx, op));
  return [...types, ...results.flat()];
}

export function filterHits(hits: readonly SearchHit[], query: string, limit: number): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const groups = new Map<string, SearchHit[]>();
  for (const hit of hits) {
    if (!hit.haystack.includes(needle)) continue;
    const bucket = groups.get(hit.groupKey);
    if (!bucket) groups.set(hit.groupKey, [hit]);
    else if (bucket.length < limit) bucket.push(hit);
  }
  const entities = groups.get("entities") ?? [];
  groups.delete("entities");
  return [...entities, ...[...groups.values()].flat()];
}
