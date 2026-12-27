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
}

export interface CatalogRelationGroup {
  readonly id: "outgoing" | "incoming" | "managed";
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

export function parseRelations(
  raw: Record<string, unknown>,
  sources: ReadonlyMap<string, UiPresentation | undefined>,
  preset?: UiPresentation,
  owner?: string,
): readonly CatalogRelation[] {
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  const required = new Set(Object.keys(record(rel.required) ?? {}));
  const managed = new Set(stringItems(rel.managed));
  const keyOnly = new Set(stringItems(rel.keyOnly));
  return (["out", "in"] as const).flatMap((side) => {
    const direction = side === "out" ? "forward" : "inverse";
    return [...new Set(stringItems(rel[side]))].map((id) => {
      const role = relationRole(id, direction, required, managed, keyOnly);
      return {
        id,
        direction,
        ...(role ? { role } : {}),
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
  const isManaged = (rel: CatalogRelation) => rel.role === "managed" || rel.role === "key-only";
  return [
    { id: "outgoing", items: uniqueByLabel(relations.filter((rel) => rel.direction === "forward" && !isManaged(rel))) },
    { id: "incoming", items: uniqueByLabel(relations.filter((rel) => rel.direction === "inverse" && !isManaged(rel))) },
    { id: "managed", items: uniqueByLabel(relations.filter(isManaged)) },
  ];
}
