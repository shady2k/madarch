import { parseViewSpec } from "@madarch/contract-object";
import { parseNavigation, type WorkspaceNavigation } from "@madarch/contract-workspace-state";
import { readPresentation, type UiPresentation } from "./type-presentation.ts";
import { record } from "./helpers.ts";
import type { UiNavigationView } from "./page.ts";
import type { UiComponentContext } from "./runtime.ts";
import { parseTarget, targetHref } from "./target.ts";

export const DEFAULT_COLLECTION_VIEW = "default";

export interface UiNavigationSnapshot {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly navigation: WorkspaceNavigation | null;
}

export function parseNavigationSnapshot(raw: unknown): UiNavigationSnapshot | undefined {
  const value = record(raw);
  if (typeof value?.workspaceId !== "string" || typeof value.principalId !== "string") return undefined;
  try {
    const navigation = value.navigation === null ? null : parseNavigation(value.navigation);
    return { workspaceId: value.workspaceId, principalId: value.principalId, navigation };
  } catch {
    return undefined;
  }
}

function readView(candidate: unknown): UiNavigationView | undefined {
  const view = record(candidate);
  if (typeof view?.key !== "string" || !view.key.trim() || typeof view.labelKey !== "string") return undefined;
  const settings = parseViewSpec(view.settings);
  return settings ? { key: view.key, labelKey: view.labelKey, settings } : undefined;
}

function navigationNodes(pages: UiComponentContext["pages"]) {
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
  pages: UiComponentContext["pages"],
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

export function navigationViewLabel(pages: UiComponentContext["pages"], key: string): UiPresentation | undefined {
  return navigationNodes(pages)
    .map(({ props }) => readPresentation(record(props?.catalog)?.presentation))
    .find((presentation) => presentation?.locales.en && Object.hasOwn(presentation.locales.en, key));
}
