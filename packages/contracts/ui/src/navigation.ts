import { readPresentation, type UiPresentation } from "./type-presentation.ts";
import { record } from "./helpers.ts";
import type { UiNavigationView, UiNavPage } from "./page.ts";
import { parseTarget, targetHref } from "./target.ts";

export const DEFAULT_COLLECTION_VIEW = "default";

function readView(candidate: unknown): UiNavigationView | undefined {
  const view = record(candidate);
  if (typeof view?.key !== "string" || !view.key.trim() || typeof view.labelKey !== "string") return undefined;
  const settings = record(view.settings) as UiNavigationView["settings"] | undefined;
  return settings ? { key: view.key, labelKey: view.labelKey, settings } : undefined;
}

function navigationNodes(pages: readonly UiNavPage[] | undefined) {
  return (pages ?? []).flatMap(({ page }) => page.nodes);
}

function collectViews(out: Map<string, UiNavigationView[]>, operation: string, binding: unknown): void {
  const views = record(record(binding)?.navigation)?.views;
  if (!Array.isArray(views)) return;
  const entries = out.get(operation) ?? [];
  for (const candidate of views as unknown[]) {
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
    for (const [operation, binding] of Object.entries(collections ?? {})) collectViews(out, operation, binding);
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
