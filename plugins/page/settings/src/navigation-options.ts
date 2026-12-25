import { messages } from "@madarch/contract-i18n";
import {
  DEFAULT_COLLECTION_VIEW,
  navigationViewKey,
  navigationViewLabel,
  readNavigationViews,
  type UiComponentContext,
  type UiWorkspaceNavigationPageOption,
  type UiWorkspaceNavigationViewOption,
  type WorkspaceNavigation,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Operation = UiComponentContext["operations"][number];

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

function defaultView(operation: Operation, label: string): readonly UiWorkspaceNavigationViewOption[] {
  return [{ operation: operation.name, view: DEFAULT_COLLECTION_VIEW, label }];
}

function operationViews(
  context: UiComponentContext,
  operation: Operation,
  declared: ReturnType<typeof readNavigationViews>,
): readonly UiWorkspaceNavigationViewOption[] {
  const label = operation.collection?.label ?? operation.name;
  const views = declared.get(operation.name);
  if (!views?.length) return defaultView(operation, label);
  return views.map((view): UiWorkspaceNavigationViewOption => {
    const resolved = presentationLabel(context, view.labelKey);
    const viewLabel = resolved ?? (view.key === DEFAULT_COLLECTION_VIEW ? label : view.labelKey);
    return {
      operation: operation.name,
      view: view.key,
      label: viewLabel,
      ...(viewLabel === label ? {} : { group: label }),
    };
  });
}

function viewOptions(context: UiComponentContext): readonly UiWorkspaceNavigationViewOption[] {
  const declared = readNavigationViews(context.pages);
  return context.operations.flatMap((operation) => {
    if (!operation.collection || !operation.name.endsWith(".list")) return [];
    return operationViews(context, operation, declared);
  });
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

function appendMissingViews(
  options: readonly UiWorkspaceNavigationViewOption[],
  navigation: WorkspaceNavigation | null,
): readonly UiWorkspaceNavigationViewOption[] {
  if (!navigation) return options;
  const known = new Set(options.map(navigationViewKey));
  const missing = navigation.views
    .filter((view) => !known.has(navigationViewKey(view)))
    .map(
      (view): UiWorkspaceNavigationViewOption => ({
        operation: view.operation,
        view: view.view,
        label: view.view === DEFAULT_COLLECTION_VIEW ? view.operation : `${view.operation} · ${view.view}`,
        group: view.operation,
      }),
    );
  return [...options, ...missing];
}

export function buildNavigationOptions(
  context: UiComponentContext,
  navigation: WorkspaceNavigation | null,
): NavigationOptions {
  return {
    pages: appendMissingPages(pageOptions(context), navigation),
    views: appendMissingViews(viewOptions(context), navigation),
  };
}
