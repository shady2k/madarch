import { messages } from "@madarch/contract-i18n";
import { record, text, type UiComponentContext, type UiSearchProps } from "@madarch/contract-ui";
import { label as tKey, t } from "./messages.ts";

type Op = UiComponentContext["operations"][number];
type CollectionMeta = NonNullable<Op["collection"]>;
type HitGroupMeta = { readonly kind: "entity" | "glossary"; readonly groupKey: string; readonly groupLabel: string };

export interface SearchHit {
  readonly kind: "entity" | "glossary";
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly id?: string;
  readonly operation?: string;
  readonly title: string;
  readonly snippet: string;
  readonly haystack: string;
}

const entityGroup = (): HitGroupMeta => ({ kind: "entity", groupKey: "entities", groupLabel: t("entities") });

function asArray(value: unknown): unknown[] {
  const items: unknown = record(value)?.items ?? value;
  return Array.isArray(items) ? items : [];
}

function pickStr(item: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

const uniqueKeys = (keys: readonly (string | undefined)[]): string[] => [
  ...new Set(keys.filter((key): key is string => Boolean(key))),
];

function pickHitId(row: Record<string, unknown>, idField?: string): string | undefined {
  if (idField && typeof row[idField] === "string") return row[idField];
  return typeof row.id === "string" ? row.id : undefined;
}

function groupLabel(labelKey: string, op?: Op): string {
  const locales = op?.collection?.locales;
  return op && locales?.en?.[labelKey] ? messages(`entity.${op.owner}`, locales)(labelKey) : tKey(labelKey);
}

const declaredGroup = (opName: string | undefined, raw: UiSearchProps) => {
  const group = opName ? raw.collections?.[opName]?.navigation?.searchGroup : undefined;
  return group?.key && group.labelKey ? group : undefined;
};

function resolveGroup(opName: string | undefined, raw: UiSearchProps, op?: Op): HitGroupMeta {
  const isGlossary = Boolean(opName && raw.glossaryOperation === opName);
  const kind = isGlossary ? "glossary" : "entity";
  const group = declaredGroup(opName, raw);
  if (group) return { kind, groupKey: group.key, groupLabel: groupLabel(group.labelKey, op) };
  return isGlossary ? { kind, groupKey: "glossary", groupLabel: t("glossary") } : entityGroup();
}

function hitMeta(meta?: CollectionMeta) {
  return {
    titleKeys: uniqueKeys([meta?.titleField, meta?.columns[0], "title", "name", "label", "id"]),
    snippetKeys: uniqueKeys([meta?.summaryField, "summary", "description"]),
  };
}

function toHit(raw: unknown, group: HitGroupMeta, operation: string | undefined, meta?: CollectionMeta): SearchHit {
  const opProp = operation ? { operation } : {};
  const row = record(raw);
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

function glossaryGroupFor(
  glossaryOp: string | undefined,
  collections: UiSearchProps["collections"],
  op?: Op,
): HitGroupMeta {
  const props: UiSearchProps = {
    ...(glossaryOp ? { glossaryOperation: glossaryOp } : {}),
    ...(collections ? { collections } : {}),
  };
  const resolved = glossaryOp ? resolveGroup(glossaryOp, props, op) : undefined;
  return resolved && resolved.groupKey !== "entities"
    ? resolved
    : { kind: "glossary", groupKey: "glossary", groupLabel: t("glossary") };
}

export function hitsFromData(
  data: unknown,
  glossaryOp?: string,
  collections?: UiSearchProps["collections"],
  operations?: UiComponentContext["operations"],
): SearchHit[] {
  const fallback = entityGroup();
  const obj = record(data);
  if (!obj || (!Array.isArray(obj.entities) && !Array.isArray(obj.glossary))) {
    return asArray(data).map((item) => toHit(item, fallback, undefined));
  }
  const op = glossaryOp ? operations?.find((item) => item.name === glossaryOp) : undefined;
  const gGroup = glossaryGroupFor(glossaryOp, collections, op);
  return [
    ...asArray(obj.entities).map((item) => toHit(item, fallback, undefined)),
    ...asArray(obj.glossary).map((item) => toHit(item, gGroup, glossaryOp, op?.collection)),
  ];
}

function targetOperations(ctx: UiComponentContext): UiComponentContext["operations"] {
  const explicit = ctx.props?.operations;
  if (Array.isArray(explicit)) {
    const allowed = new Set(explicit.filter((item): item is string => typeof item === "string"));
    return ctx.operations.filter((op) => allowed.has(op.name));
  }
  return ctx.operations.filter((op) => Boolean(op.collection));
}

export async function loadHitsFromOperations(
  ctx: UiComponentContext,
  signal: AbortSignal,
  raw: UiSearchProps = (ctx.props ?? {}) as UiSearchProps,
): Promise<SearchHit[]> {
  const ops = targetOperations(ctx);
  const batches = await Promise.all(
    ops.map(async (op) => {
      try {
        const res = await ctx.invoke(op.name, {}, signal);
        const group = resolveGroup(op.name, raw, op);
        return asArray(res).map((item) => toHit(item, group, op.name, op.collection));
      } catch {
        return [];
      }
    }),
  );
  return batches.flat();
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
