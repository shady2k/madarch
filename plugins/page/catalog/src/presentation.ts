import { localization, lookupLabel } from "@madarch/contract-i18n";
import {
  ownerPresentation,
  jsonObject,
  type JsonObject,
  type JsonValue,
  relationSources,
  resolveRelationLabel,
  type UiComponentContext,
  type UiPresentation,
} from "@madarch/contract-ui";

type Json = JsonValue | undefined;

export type OpDesc = UiComponentContext["operations"][number];
export type Presentation = UiPresentation;
export { ownerPresentation, relationSources };
export interface CatalogRelation {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
  readonly target: { readonly prefix: string; readonly label: string };
  readonly required: boolean;
  readonly managed: boolean;
  readonly keyOnly: boolean;
}

export interface CatalogRelationGroup {
  readonly id: "required" | "outgoing" | "incoming";
  readonly items: readonly CatalogRelation[];
}

export function stringItems(value: Json): string[] {
  return Array.isArray(value)
    ? (value as readonly JsonValue[]).filter((item): item is string => typeof item === "string")
    : [];
}

function lookup(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

export function translate(source: UiPresentation | undefined, key: string, fallback: string): string {
  return (source ? lookup(source, key) : undefined) ?? fallback;
}

interface RelationTriple {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
  readonly labels?: Json;
}

function readTriples(value: Json): readonly RelationTriple[] {
  if (!Array.isArray(value)) return [];
  return (value as JsonValue[]).flatMap((value) => {
    const edge = jsonObject(value);
    return edge && typeof edge.from === "string" && typeof edge.to === "string" && typeof edge.relation === "string"
      ? [{ from: edge.from, to: edge.to, relation: edge.relation, labels: edge.labels }]
      : [];
  });
}

function permitsTriple(edge: RelationTriple, schema: JsonObject | undefined): boolean {
  const rules = jsonObject(schema?.relations);
  const exact = Array.isArray(rules?.exact) ? (rules.exact as JsonValue[]).map(jsonObject) : [];
  const allowed = exact.filter((item) => item?.relation === edge.relation);
  return allowed.length === 0 || allowed.some((item) => item?.to === edge.to);
}

function matchingKey(schema: JsonObject | undefined, id: string, peer: string, side: string) {
  const key = jsonObject(schema?.keyEdge);
  return key?.relationType === id && key.target === peer && key.side === side ? key : undefined;
}

function isRequiredTarget(rules: JsonObject | undefined, id: string, to: string): boolean {
  const targets = jsonObject(jsonObject(rules?.required)?.[id])?.target;
  return targets === to || stringItems(targets).includes(to);
}

function keyRequired(key: JsonObject | undefined): boolean {
  return key !== undefined && key.optional !== true;
}

function relationFlags(
  edge: RelationTriple,
  direction: CatalogRelation["direction"],
  schemas: ReadonlyMap<string, JsonObject | undefined>,
) {
  const source = schemas.get(edge.from);
  const target = schemas.get(edge.to);
  const sourceRules = jsonObject(source?.relations);
  const ownRules = direction === "forward" ? sourceRules : jsonObject(target?.relations);
  const sourceKey = matchingKey(source, edge.relation, edge.to, "from");
  const targetKey = matchingKey(target, edge.relation, edge.from, "to");
  return {
    required: keyRequired(sourceKey) || keyRequired(targetKey) || isRequiredTarget(sourceRules, edge.relation, edge.to),
    managed: stringItems(ownRules?.managed).includes(edge.relation),
    keyOnly: stringItems(ownRules?.keyOnly).includes(edge.relation),
  };
}

function relationLabel(
  edge: RelationTriple,
  direction: CatalogRelation["direction"],
  sources: ReadonlyMap<string, UiPresentation | undefined>,
  preset?: UiPresentation,
): string {
  const language = localization()?.language().split("-")[0] === "ru" ? "ru" : "en";
  const labels = stringItems(jsonObject(edge.labels)?.[language]);
  return (
    labels[direction === "forward" ? 0 : 1] ??
    resolveRelationLabel(edge.relation, lookup, {
      direction,
      endpoints: [edge.from, edge.to],
      owner: direction === "forward" ? edge.from : edge.to,
      sources,
      ...(preset ? { preset } : {}),
      missing: () => edge.relation,
    })
  );
}

function schemaTriples(schema: JsonObject | undefined): readonly RelationTriple[] {
  const directed = jsonObject(schema?.directedRelations);
  return [...readTriples(directed?.outgoing), ...readTriples(directed?.inverse)];
}

function selectTriples(schemas: ReadonlyMap<string, JsonObject | undefined>) {
  const triples = new Map<string, RelationTriple>();
  for (const edge of [...schemas.values()].flatMap(schemaTriples)) {
    if (!schemas.has(edge.from) || !schemas.has(edge.to) || !permitsTriple(edge, schemas.get(edge.from))) continue;
    const key = JSON.stringify([edge.from, edge.relation, edge.to]);
    if (!triples.has(key) || edge.labels) triples.set(key, edge);
  }
  return triples.values();
}

export function catalogRelations(
  schemas: ReadonlyMap<string, JsonObject | undefined>,
  typeLabels: ReadonlyMap<string, string>,
  sources: ReadonlyMap<string, UiPresentation | undefined>,
  preset?: UiPresentation,
): ReadonlyMap<string, readonly CatalogRelation[]> {
  const byType = new Map<string, CatalogRelation[]>();
  for (const edge of selectTriples(schemas)) {
    for (const direction of ["forward", "inverse"] as const) {
      const [self, peer] = direction === "forward" ? [edge.from, edge.to] : [edge.to, edge.from];
      const label = typeLabels.get(peer);
      if (label === undefined) continue;
      const items = byType.get(self) ?? [];
      items.push({
        id: edge.relation,
        from: edge.from,
        to: edge.to,
        direction,
        target: { prefix: peer, label },
        label: relationLabel(edge, direction, sources, preset),
        ...relationFlags(edge, direction, schemas),
      });
      byType.set(self, items);
    }
  }
  return byType;
}

export function groupRelations(relations: readonly CatalogRelation[]): readonly CatalogRelationGroup[] {
  return [
    { id: "required", items: relations.filter((rel) => rel.required) },
    { id: "outgoing", items: relations.filter((rel) => rel.direction === "forward" && !rel.required) },
    { id: "incoming", items: relations.filter((rel) => rel.direction === "inverse" && !rel.required) },
  ];
}
