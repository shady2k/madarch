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
export interface CatalogRelation {
  readonly id: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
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

export function parseRelations(
  raw: Record<string, unknown>,
  sources: ReadonlyMap<string, UiPresentation | undefined>,
  preset?: UiPresentation,
  owner?: string,
): readonly CatalogRelation[] {
  const rel = record(raw.relations) ?? record(raw.relationRules) ?? {};
  return (["out", "in"] as const).flatMap((side) => {
    const direction = side === "out" ? "forward" : "inverse";
    return [...new Set(stringItems(rel[side]))].map((id) => ({
      id,
      direction,
      label: resolveRelationLabel(id, lookup, {
        direction,
        sources,
        missing: missingLabel,
        ...(owner ? { owner } : {}),
        ...(preset ? { preset } : {}),
      }),
    }));
  });
}
