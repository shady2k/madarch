import { messages, type Dictionaries } from "@madarch/contract-i18n";
import { record, schemaPresentation, type UiComponentContext } from "@madarch/contract-ui";

export type OpDesc = UiComponentContext["operations"][number];
export type Presentation = { readonly namespace: string; readonly locales: Dictionaries };
export interface CatalogRelation {
  readonly id: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
}

export function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function translate(source: Presentation | undefined, key: string, fallback: string): string {
  if (!source) return fallback;
  const label = messages(source.namespace, source.locales)(key);
  return label === key ? fallback : label;
}

export function ownerPresentation(op: OpDesc): Presentation | undefined {
  return op.collection?.locales ? { namespace: `entity.${op.owner}`, locales: op.collection.locales } : undefined;
}

export function relationSources(operations: readonly OpDesc[]): ReadonlyMap<string, Presentation | undefined> {
  const sources = new Map<string, Presentation | undefined>();
  for (const op of operations) {
    const source = ownerPresentation(op);
    if (source) addRelationSources(source, sources);
  }
  return sources;
}

function addRelationSources(source: Presentation, sources: Map<string, Presentation | undefined>): void {
  for (const key of Object.keys(source.locales.en ?? {})) {
    if (!key.endsWith(":forward") && !key.endsWith(":inverse")) continue;
    if (!sources.has(key)) sources.set(key, source);
    else if (sources.get(key)?.namespace !== source.namespace) sources.set(key, undefined);
  }
}

export function parseRelations(
  raw: Record<string, unknown>,
  sources: ReadonlyMap<string, Presentation | undefined>,
  preset?: Presentation,
): readonly CatalogRelation[] {
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  return (["out", "in"] as const).flatMap((side) => {
    const direction = side === "out" ? "forward" : "inverse";
    return [...new Set(stringItems(rel[side]))].map((id) => {
      const key = `rel-${encodeURIComponent(id)}:${direction}`;
      const label = translate(sources.get(key), key, translate(preset, key, translate(schemaPresentation, key, id)));
      return { id, direction, label };
    });
  });
}
