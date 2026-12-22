import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiShellProps, type UiTabsProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenPage {
  readonly key: string;
  readonly route: readonly string[];
  readonly fallbackTitle: string;
}

function defaultTitle(context: UiComponentContext, tab: OpenPage): string {
  const [, operation, id] = tab.route;
  const collection =
    context.discoveryCurrent === false
      ? undefined
      : context.operations.find(({ name }) => name === operation)?.collection;
  const baseTitle = collection?.label ?? tab.fallbackTitle;
  return id ? `${baseTitle} · ${id}` : baseTitle;
}

function titleOverride(
  context: UiComponentContext,
  key: string,
  titles: UiShellProps["pageTitles"],
): string | undefined {
  if (context.discoveryCurrent === false || !titles || !Object.hasOwn(titles, key)) return undefined;
  return titles[key]?.trim() || undefined;
}

function resolveOpenPage(routeKey: string, activePage: UiShellProps["activePage"] | undefined): OpenPage | undefined {
  if (!activePage || hashHref(...activePage.route) !== routeKey) return undefined;
  return {
    key: routeKey,
    route: activePage.route,
    fallbackTitle: activePage.page.title ?? activePage.page.id,
  };
}

function upsertTab(previous: readonly OpenPage[], next: OpenPage): readonly OpenPage[] {
  const existing = previous.find((item) => item.key === next.key);
  if (!existing) return [...previous, next];
  return existing.fallbackTitle === next.fallbackTitle
    ? previous
    : previous.map((item) => (item.key === next.key ? next : item));
}

function activate(next: string): void {
  location.hash = next;
}

function adjacentTab(tabs: readonly OpenPage[], closed: string): OpenPage | undefined {
  const index = tabs.findIndex((item) => item.key === closed);
  return tabs[index + 1] ?? tabs[index - 1];
}

interface OpenPageTabsProps {
  readonly context: UiComponentContext;
  readonly route: readonly string[];
  readonly activePage?: UiShellProps["activePage"];
  readonly pageTitles?: UiShellProps["pageTitles"];
}

export function OpenPageTabs({ context, route, activePage, pageTitles }: OpenPageTabsProps): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const routeKey = hashHref(...route);
  const active = resolveOpenPage(routeKey, activePage);
  const [tabs, setTabs] = useState<readonly OpenPage[]>([]);
  useEffect(() => {
    if (!active) return;
    setTabs((previous) => upsertTab(previous, active));
  }, [active]);
  const onClose = (closed: string) => {
    const next = adjacentTab(tabs, closed);
    if (!next) return;
    setTabs(tabs.filter((item) => item.key !== closed));
    if (closed === routeKey) activate(next.key);
  };
  return (
    <Tabs
      items={tabs.map((item) => ({
        id: item.key,
        label: titleOverride(context, item.key, pageTitles) ?? defaultTitle(context, item),
        href: item.key,
      }))}
      activeId={routeKey}
      label={t("pages")}
      variant="chrome"
      closeLabel={(name: string) => t("close-tab", { name })}
      onSelect={activate}
      onClose={onClose}
    />
  );
}
