import { messages } from "@madarch/contract-i18n";
import {
  DEFAULT_COLLECTION_VIEW,
  navigationViewLabel,
  readNavigationViews,
  type UiComponentContext,
  type UiWorkspaceNavigationPageOption,
  type UiWorkspaceNavigationViewOption,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { NavigationInfo } from "./navigation-data.ts";

type Operation = UiComponentContext["operations"][number];

const viewKey = (view: { readonly operation: string; readonly view: string }): string =>
  JSON.stringify([view.operation, view.view]);

interface NavigationOptions {
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly UiWorkspaceNavigationViewOption[];
  readonly pinned: readonly UiWorkspaceNavigationViewOption[];
}

type HasOperation = (name: string) => boolean;
type Page = NonNullable<UiComponentContext["pages"]>[number];

function anyPresent(names: readonly string[] | undefined, has: HasOperation): boolean {
  if (!names?.length) return true;
  return names.some(has);
}

function pageAvailable(page: Page, has: HasOperation): boolean {
  const nav = page.page.nav;
  if (nav?.hidden || !page.href) return false;
  return (page.page.requiresAll ?? []).every(has) && anyPresent(nav?.anyOperation, has);
}

function pageOptions(context: UiComponentContext): readonly UiWorkspaceNavigationPageOption[] {
  const has = (name: string): boolean => context.operations.some((operation) => operation.name === name);
  const linked = (context.pages ?? []).filter((page) => pageAvailable(page, has));
  const pages = linked
    .filter((page) => page.pageId !== "home")
    .map(
      (page): UiWorkspaceNavigationPageOption => ({
        id: page.pageId,
        label: page.page.title ?? page.pageId,
        icon: page.page.nav?.icon ?? "file-text",
        section: page.page.nav?.section === "bottom" ? "bottom" : "top",
      }),
    );
  return [{ id: "home", label: t("page-home"), icon: "home", section: "top" }, ...pages];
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
  navigation: NavigationInfo["navigation"],
): readonly UiWorkspaceNavigationPageOption[] {
  const known = new Set(options.map((option) => option.id));
  const missing = navigation.pages
    .filter((id) => !known.has(id))
    .map((id): UiWorkspaceNavigationPageOption => ({ id, label: id, icon: "file-text", section: "top" }));
  return [...options, ...missing];
}

function appendMissingViews(
  options: readonly UiWorkspaceNavigationViewOption[],
  navigation: NavigationInfo["navigation"],
): readonly UiWorkspaceNavigationViewOption[] {
  const known = new Set(options.map(viewKey));
  const missing = navigation.views
    .filter((view) => !known.has(viewKey(view)))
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

export function buildNavigationOptions(context: UiComponentContext, info: NavigationInfo): NavigationOptions {
  const pages = appendMissingPages(pageOptions(context), info.navigation);
  const views = appendMissingViews(viewOptions(context), info.navigation);
  const byKey = new Map(views.map((option) => [viewKey(option), option]));
  const pinned = info.pinnedViews.flatMap((view) => {
    const option = byKey.get(viewKey(view));
    return option ? [option] : [];
  });
  return { pages, views, pinned };
}
