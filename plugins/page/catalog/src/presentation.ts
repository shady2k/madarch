import { lookupLabel, missingLabel } from "@madarch/contract-i18n";
import {
  ownerPresentation,
  record,
  relationSources,
  resolveRelationLabel,
  type UiComponentContext,
  type UiPresentation,
} from "@madarch/contract-ui";

export type OpDesc = UiComponentContext["operations"][number];
export type Presentation = UiPresentation;
export { ownerPresentation, relationSources };
export type RelationRole = "required" | "managed" | "key-only";
export interface CatalogRelation {
  readonly id: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
  readonly role?: RelationRole;
  readonly targetTypes?: readonly string[];
}

export interface CatalogRelationGroup {
  readonly id: "required" | "outgoing" | "incoming";
  readonly items: readonly CatalogRelation[];
}

export function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function lookup(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

export function translate(source: UiPresentation | undefined, key: string, fallback: string): string {
  return (source ? lookup(source, key) : undefined) ?? fallback;
}

function relationRole(
  id: string,
  direction: "forward" | "inverse",
  required: ReadonlySet<string>,
  managed: ReadonlySet<string>,
  keyOnly: ReadonlySet<string>,
): RelationRole | undefined {
  if (managed.has(id)) return "managed";
  if (keyOnly.has(id)) return "key-only";
  if (direction === "forward" && required.has(id)) return "required";
  return undefined;
}

function kindPrefix(raw: string): string {
  const parts = raw.split(".");
  return parts[parts.length - 1] || raw;
}

function explicitTargetPrefixes(
  raw: Record<string, unknown>,
  selfPrefix: string | undefined,
  relId: string,
  direction: "forward" | "inverse",
): string[] {
  const found = new Set<string>();
  const keyEdge = record(raw.keyEdge);
  if (keyEdge && keyEdge.relationType === relId && typeof keyEdge.target === "string") {
    found.add(kindPrefix(keyEdge.target));
  }
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  const requiredEntry = record(record(rel.required)?.[relId]);
  if (requiredEntry) {
    if (typeof requiredEntry.target === "string") found.add(kindPrefix(requiredEntry.target));
    for (const target of stringItems(requiredEntry.target)) found.add(kindPrefix(target));
  }
  const endpointPair = record(rel.endpoints)?.[relId];
  if (Array.isArray(endpointPair)) {
    const fromList = stringItems(endpointPair[0]).map(kindPrefix);
    const toList = stringItems(endpointPair[1]).map(kindPrefix);
    const primary = direction === "forward" ? toList : fromList;
    const secondary = direction === "forward" ? fromList : toList;
    const candidates =
      selfPrefix && primary.every((item) => item === selfPrefix) && secondary.some((item) => item !== selfPrefix)
        ? secondary
        : primary;
    for (const item of candidates) found.add(item);
  }
  return [...found];
}

export interface RelationTypeIndex {
  readonly labels: ReadonlyMap<string, string>;
  readonly outByRel: ReadonlyMap<string, readonly string[]>;
  readonly inByRel: ReadonlyMap<string, readonly string[]>;
}

function resolveTargetTypeLabels(
  raw: Record<string, unknown>,
  selfPrefix: string | undefined,
  relId: string,
  direction: "forward" | "inverse",
  typeIndex: RelationTypeIndex | undefined,
): readonly string[] | undefined {
  if (!typeIndex) return undefined;
  const explicit = explicitTargetPrefixes(raw, selfPrefix, relId, direction);
  const resolvedExplicit = explicit
    .map((prefix) => typeIndex.labels.get(prefix))
    .filter((label): label is string => label !== undefined);
  if (resolvedExplicit.length > 0) return [...new Set(resolvedExplicit)];
  const oppositeMap = direction === "forward" ? typeIndex.inByRel : typeIndex.outByRel;
  const inferred = (oppositeMap.get(relId) ?? []).filter((prefix) => prefix !== selfPrefix);
  const labels = inferred
    .map((prefix) => typeIndex.labels.get(prefix))
    .filter((label): label is string => label !== undefined);
  const unique = [...new Set(labels)];
  return unique.length > 0 ? unique : undefined;
}

export function parseRelations(
  raw: Record<string, unknown>,
  sources: ReadonlyMap<string, UiPresentation | undefined>,
  preset?: UiPresentation,
  owner?: string,
  selfPrefix?: string,
  typeIndex?: RelationTypeIndex,
): readonly CatalogRelation[] {
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  const keyEdge = record(raw.keyEdge);
  const ownerRelId = keyEdge && typeof keyEdge.relationType === "string" ? keyEdge.relationType : undefined;
  const required = new Set(Object.keys(record(rel.required) ?? {}));
  if (ownerRelId) required.add(ownerRelId);
  const managed = new Set(stringItems(rel.managed));
  const keyOnly = new Set(stringItems(rel.keyOnly));
  return (["out", "in"] as const).flatMap((side) => {
    const direction = side === "out" ? "forward" : "inverse";
    return [...new Set(stringItems(rel[side]))].map((id) => {
      const role = relationRole(id, direction, required, managed, keyOnly);
      const targetTypes = resolveTargetTypeLabels(raw, selfPrefix, id, direction, typeIndex);
      return {
        id,
        direction,
        ...(role ? { role } : {}),
        ...(targetTypes ? { targetTypes } : {}),
        label: resolveRelationLabel(id, lookup, {
          direction,
          sources,
          missing: missingLabel,
          ...(owner ? { owner } : {}),
          ...(preset ? { preset } : {}),
        }),
      };
    });
  });
}

function uniqueByLabel(items: readonly CatalogRelation[]): readonly CatalogRelation[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.label}:${item.role ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function groupRelations(relations: readonly CatalogRelation[]): readonly CatalogRelationGroup[] {
  const isRequired = (rel: CatalogRelation) =>
    rel.role === "required" || rel.role === "managed" || rel.role === "key-only";
  return [
    { id: "required", items: uniqueByLabel(relations.filter(isRequired)) },
    {
      id: "outgoing",
      items: uniqueByLabel(relations.filter((rel) => rel.direction === "forward" && !isRequired(rel))),
    },
    {
      id: "incoming",
      items: uniqueByLabel(relations.filter((rel) => rel.direction === "inverse" && !isRequired(rel))),
    },
  ];
}
