import { record } from "./helpers.ts";
import type { UiNavPage } from "./page.ts";
import { readPresentation, type UiPresentation } from "./type-presentation.ts";

export interface UiCatalogArea {
  readonly id: string;
  readonly sections: Readonly<Record<string, readonly string[]>>;
  readonly label?: string;
}

export interface UiCatalogConfig {
  readonly areas: readonly UiCatalogArea[];
  readonly presentation?: UiPresentation;
}

export interface UiCatalogPlacement {
  readonly areaId: string;
  readonly areaOrder: number;
  readonly section: string;
}

const strVal = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function readArea(raw: unknown): UiCatalogArea | undefined {
  const area = record(raw);
  if (!area) return undefined;
  const id = strVal(area.id);
  const sectionsRaw = record(area.sections);
  if (!id || !sectionsRaw) return undefined;
  const sections: Record<string, readonly string[]> = {};
  for (const [section, operations] of Object.entries(sectionsRaw)) {
    if (!Array.isArray(operations)) continue;
    sections[section] = operations.filter(
      (operation): operation is string => typeof operation === "string" && !!operation,
    );
  }
  const label = strVal(area.label);
  return label ? { id, sections, label } : { id, sections };
}

export function readCatalogConfig(pages: readonly UiNavPage[] | undefined = []): UiCatalogConfig {
  const areas: UiCatalogArea[] = [];
  const seen = new Set<string>();
  let presentation: UiPresentation | undefined;
  for (const { page } of pages) {
    for (const node of page.nodes) {
      const catalog = record(node.props?.catalog);
      if (!catalog) continue;
      if (!presentation) presentation = readPresentation(catalog.presentation);
      if (!Array.isArray(catalog.areas)) continue;
      for (const raw of catalog.areas) {
        const area = readArea(raw);
        if (!area || seen.has(area.id)) continue;
        seen.add(area.id);
        areas.push(area);
      }
    }
  }
  return { areas, ...(presentation ? { presentation } : {}) };
}

export function catalogAreaOf(
  operation: string,
  config: Pick<UiCatalogConfig, "areas">,
): UiCatalogPlacement | undefined {
  for (const [areaOrder, area] of config.areas.entries()) {
    for (const [section, operations] of Object.entries(area.sections)) {
      if (operations.includes(operation)) return { areaId: area.id, areaOrder, section };
    }
  }
  return undefined;
}
