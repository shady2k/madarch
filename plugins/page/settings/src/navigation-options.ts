import { useEffect, useState } from "react";
import { messages } from "@madarch/contract-i18n";
import {
  DEFAULT_COLLECTION_VIEW,
  navigationViewKey,
  navigationViewLabel,
  readNavigationViews,
  record,
  type UiComponentContext,
  type UiWorkspaceNavigationPageOption,
  type UiWorkspaceNavigationViewOption,
  type WorkspaceNavigation,
  type WorkspaceNavigationView,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

async function loadCollectionLabels(context: UiComponentContext): Promise<ReadonlyMap<string, string>> {
  const result = record(await context.invoke("graph.types", {}, context.signal));
  return new Map(Array.isArray(result?.types) ? result.types.flatMap(collectionLabel) : []);
}

function collectionLabel(raw: unknown): [string, string][] {
  const item = record(raw);
  const label = record(item?.collection)?.label ?? item?.title;
  return typeof item?.type === "string" && typeof label === "string" ? [[`${item.type}.list`, label]] : [];
}

export function useCollectionLabels(context: UiComponentContext) {
  const [collections, setCollections] = useState<{
    context: UiComponentContext;
    labels: ReadonlyMap<string, string>;
  }>();
  useEffect(() => {
    if (!context.operations.some(({ name }) => name === "graph.types")) return;
    let active = true;
    void loadCollectionLabels(context).then(
      (labels) => {
        if (active && !context.signal.aborted) setCollections({ context, labels });
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [context]);
  return collections?.context === context ? collections.labels : undefined;
}

interface NavigationOptions {
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly UiWorkspaceNavigationViewOption[];
}

type PageEntry = NonNullable<UiComponentContext["pages"]>[number];

function pageSection(nav: PageEntry["page"]["nav"]): "top" | "bottom" {
  return nav?.section === "bottom" ? "bottom" : "top";
}

function pageOptionRules(
  page: PageEntry,
  nav: PageEntry["page"]["nav"],
): Pick<UiWorkspaceNavigationPageOption, "hidden" | "requiresAll" | "anyOperation"> {
  const requiresAll = page.page.requiresAll?.length ? { requiresAll: page.page.requiresAll } : {};
  const anyOperation = nav?.anyOperation?.length ? { anyOperation: nav.anyOperation } : {};
  return {
    hidden: Boolean(nav?.hidden),
    ...requiresAll,
    ...anyOperation,
  };
}

function pageNavigationOption(page: PageEntry): UiWorkspaceNavigationPageOption {
  const nav = page.page.nav;
  return {
    id: page.pageId,
    label: page.page.title ?? page.pageId,
    icon: nav?.icon ?? "file-text",
    section: pageSection(nav),
    available: Boolean(page.href),
    hasNav: Boolean(nav),
    ...pageOptionRules(page, nav),
  };
}

function pageOptions(context: UiComponentContext): readonly UiWorkspaceNavigationPageOption[] {
  const pages = (context.pages ?? []).filter((page) => page.pageId !== "home").map(pageNavigationOption);
  return [{ id: "home", label: t("page-home"), icon: "home", section: "top", available: true, hasNav: true }, ...pages];
}

function presentationLabel(context: UiComponentContext, labelKey: string): string | undefined {
  const presentation = navigationViewLabel(context.pages, labelKey);
  if (!presentation) return undefined;
  const value = messages(presentation.namespace, presentation.locales)(labelKey);
  return value === labelKey ? undefined : value;
}

function defaultView(operation: string, label: string): readonly UiWorkspaceNavigationViewOption[] {
  return [{ operation, view: DEFAULT_COLLECTION_VIEW, label }];
}

function operationViews(
  context: UiComponentContext,
  operation: string,
  declared: ReturnType<typeof readNavigationViews>,
  collectionLabel: string | undefined,
): readonly UiWorkspaceNavigationViewOption[] {
  const label = collectionLabel && collectionLabel !== operation ? collectionLabel : t("navigation-unavailable-view");
  const views = declared.get(operation);
  if (!views?.length) return defaultView(operation, label);
  return views.map((view): UiWorkspaceNavigationViewOption => {
    const resolved = presentationLabel(context, view.labelKey);
    const viewLabel = resolved ?? label;
    return {
      operation,
      view: view.key,
      label: viewLabel,
      ...(viewLabel === label ? {} : { group: label }),
    };
  });
}

function viewOptions(
  context: UiComponentContext,
  collectionLabels?: ReadonlyMap<string, string>,
): readonly UiWorkspaceNavigationViewOption[] {
  const declared = readNavigationViews(context.pages);
  const labels = new Map(collectionLabels);
  for (const operation of context.operations) {
    if (!operation.collection || !operation.name.endsWith(".list")) continue;
    if (collectionLabels && operation.entityType) continue;
    labels.set(operation.name, operation.collection.label);
  }
  return [...labels].flatMap(([operation, label]) => operationViews(context, operation, declared, label));
}

function appendMissingPages(
  options: readonly UiWorkspaceNavigationPageOption[],
  navigation: WorkspaceNavigation | null,
): readonly UiWorkspaceNavigationPageOption[] {
  if (!navigation) return options;
  const known = new Set(options.map((option) => option.id));
  const missing = navigation.pages
    .filter((id) => !known.has(id))
    .map(
      (id): UiWorkspaceNavigationPageOption => ({
        id,
        label: id,
        icon: "file-text",
        section: "top",
        available: false,
        hasNav: false,
      }),
    );
  return [...options, ...missing];
}

export function unavailableView(
  context: UiComponentContext,
  view: WorkspaceNavigationView,
): UiWorkspaceNavigationViewOption {
  const views = readNavigationViews(context.pages).get(view.operation);
  const declared = views?.find(({ key }) => key === view.view);
  const label = declared ? presentationLabel(context, declared.labelKey) : undefined;
  const collectionLabel = presentationLabel(context, `section-${view.operation.replace(/\.list$/, "")}`);
  return { ...view, label: label ?? collectionLabel ?? t("navigation-unavailable-view") };
}

function appendMissingViews(
  context: UiComponentContext,
  options: readonly UiWorkspaceNavigationViewOption[],
  navigation: WorkspaceNavigation | null,
): readonly UiWorkspaceNavigationViewOption[] {
  if (!navigation) return options;
  const known = new Set(options.map(navigationViewKey));
  const missing = navigation.views
    .filter((view) => !known.has(navigationViewKey(view)))
    .map((view) => unavailableView(context, view));
  return [...options, ...missing];
}

export function buildNavigationOptions(
  context: UiComponentContext,
  navigation: WorkspaceNavigation | null,
  collectionLabels?: ReadonlyMap<string, string>,
): NavigationOptions {
  return {
    pages: appendMissingPages(pageOptions(context), navigation),
    views: appendMissingViews(context, viewOptions(context, collectionLabels), navigation),
  };
}
