import { readPresentation, type UiPresentation } from "./type-presentation.ts";
import { record } from "./helpers.ts";
import type { UiNavigationView, UiNavPage } from "./page.ts";
import { parseTarget, targetHref } from "./target.ts";

type NavValue = string | number | boolean | null | undefined | readonly NavValue[] | { readonly [key: string]: NavValue };

export const DEFAULT_COLLECTION_VIEW = "default";

function readView(candidate: NavValue): UiNavigationView | undefined {
  const view = record(candidate);
  if (typeof view?.key !== "string" || !view.key.trim() || typeof view.labelKey !== "string") return undefined;
  const settings = record(view.settings) as UiNavigationView["settings"] | undefined;
  return settings ? { key: view.key, labelKey: view.labelKey, settings } : undefined;
}

function navigationNodes(pages: readonly UiNavPage[] | undefined) {
  return (pages ?? []).flatMap(({ page }) => page.nodes);
}

function collectViews(out: Map<string, UiNavigationView[]>, operation: string, binding: NavValue): void {
  const views = record(record(binding)?.navigation)?.views;
  if (!Array.isArray(views)) return;
  const entries = out.get(operation) ?? [];
  for (const candidate of views as NavValue[]) {
    const view = readView(candidate);
    if (view && !entries.some(({ key }) => key === view.key)) entries.push(view);
  }
  out.set(operation, entries);
}

export function readNavigationViews(
  pages: readonly UiNavPage[] | undefined,
): ReadonlyMap<string, readonly UiNavigationView[]> {
  const out = new Map<string, UiNavigationView[]>();
  for (const { props } of navigationNodes(pages)) {
    const collections = record(record(props?.catalog)?.collections ?? props?.collections);
    for (const [operation, binding] of Object.entries(collections ?? {}))
      collectViews(out, operation, binding as NavValue);
  }
  return out;
}

export function navigationViewHref(href: string, view: string): string | undefined {
  const target = parseTarget(href);
  if (!target || target.kind !== "object") return undefined;
  return targetHref({ kind: "object", ref: target.ref, ...(view === DEFAULT_COLLECTION_VIEW ? {} : { view }) });
}

export function navigationViewLabel(pages: readonly UiNavPage[] | undefined, key: string): UiPresentation | undefined {
  return navigationNodes(pages)
    .map(({ props }) => readPresentation(record(props?.catalog)?.presentation))
    .find((presentation) => presentation?.locales.en && Object.hasOwn(presentation.locales.en, key));
}

function catalogAreaId(catalog: ReturnType<typeof record>, operation: string): string | undefined {
  const areas: readonly NavValue[] = Array.isArray(catalog?.areas) ? (catalog.areas as NavValue[]) : [];
  const area = areas
    .map(record)
    .find((candidate) =>
      Object.values(record(candidate?.sections) ?? {}).some((ops) => Array.isArray(ops) && ops.includes(operation)),
    );
  return typeof area?.id === "string" ? area.id : undefined;
}

/** Locate a collection's type in the catalog contributed by the active preset. */
export function catalogTypeLocation(pages: readonly UiNavPage[] | undefined, operation: string) {
  for (const page of pages ?? []) {
    const node = page.page.nodes.find((candidate) => candidate.componentId === "page.catalog");
    if (!node) continue;
    const catalog = record(node.props?.catalog);
    const areaId = catalogAreaId(catalog, operation);
    const params = new URLSearchParams(areaId ? { area: areaId } : {});
    const areaHref = params.size ? `${page.href}?${params}` : page.href;
    params.set("type", operation);
    return {
      areaId,
      areaHref,
      typeHref: `${page.href}?${params}`,
      presentation: readPresentation(catalog?.presentation),
    };
  }
  return undefined;
}
