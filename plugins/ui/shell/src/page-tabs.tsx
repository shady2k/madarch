import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiActiveTab,
  type UiComponentContext,
  type UiShellProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenTab {
  readonly key: string;
  readonly href: string;
  readonly fallbackTitle: string;
}

function titleOverride(
  context: UiComponentContext,
  key: string,
  titles: UiShellProps["pageTitles"],
): string | undefined {
  if (context.discoveryCurrent === false || !titles || !Object.hasOwn(titles, key)) return undefined;
  return titles[key]?.trim() || undefined;
}

function pageFallback(activePage: UiShellProps["activePage"] | undefined): string {
  return activePage?.page.title ?? activePage?.page.id ?? "";
}

function resolveOpenTab(
  activeTab: UiActiveTab | undefined,
  routeKey: string,
  activePage: UiShellProps["activePage"] | undefined,
): OpenTab | undefined {
  if (activeTab) {
    return {
      key: activeTab.key,
      href: activeTab.href,
      fallbackTitle: activeTab.title || pageFallback(activePage) || activeTab.key,
    };
  }
  if (!activePage || hashHref(...activePage.route) !== routeKey) return undefined;
  return { key: routeKey, href: routeKey, fallbackTitle: pageFallback(activePage) };
}

function upsertTab(previous: readonly OpenTab[], next: OpenTab): readonly OpenTab[] {
  const existing = previous.find((item) => item.key === next.key);
  if (!existing) return [...previous, next];
  return existing.fallbackTitle === next.fallbackTitle && existing.href === next.href
    ? previous
    : previous.map((item) => (item.key === next.key ? next : item));
}

function activate(next: string): void {
  location.hash = next;
}

function adjacentTab(tabs: readonly OpenTab[], closed: string): OpenTab | undefined {
  const index = tabs.findIndex((item) => item.key === closed);
  return tabs[index + 1] ?? tabs[index - 1];
}

interface OpenPageTabsProps {
  readonly context: UiComponentContext;
  readonly route: readonly string[];
  readonly activeTab?: UiActiveTab;
  readonly activePage?: UiShellProps["activePage"];
  readonly pageTitles?: UiShellProps["pageTitles"];
  readonly onSelectTab?: UiShellProps["onSelectTab"];
  readonly onCloseTab?: UiShellProps["onCloseTab"];
}

function navigateTab(href: string, onSelectTab?: UiShellProps["onSelectTab"]): void {
  if (onSelectTab) onSelectTab(href);
  else activate(href);
}

export function OpenPageTabs(p: OpenPageTabsProps): ReactElement {
  const { context, route, activeTab, activePage, pageTitles, onSelectTab, onCloseTab } = p;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const routeKey = hashHref(...route);
  const activeKey = activeTab?.key ?? routeKey;
  const active = resolveOpenTab(activeTab, routeKey, activePage);
  const [tabs, setTabs] = useState<readonly OpenTab[]>([]);
  useEffect(() => {
    if (active) setTabs((previous) => upsertTab(previous, active));
  }, [active?.key, active?.href, active?.fallbackTitle]);
  const handleSelect = (id: string) => {
    const found = tabs.find((item) => item.key === id);
    if (found) navigateTab(found.href, onSelectTab);
  };
  const handleClose = (closed: string) => {
    const next = adjacentTab(tabs, closed);
    if (!next) return;
    setTabs(tabs.filter((item) => item.key !== closed));
    onCloseTab?.(closed);
    if (closed === activeKey) navigateTab(next.href, onSelectTab);
  };
  return (
    <Tabs
      items={tabs.map((item) => ({
        id: item.key,
        label: titleOverride(context, item.key, pageTitles) ?? item.fallbackTitle,
        href: item.href,
      }))}
      activeId={activeKey}
      label={t("pages")}
      variant="chrome"
      closeLabel={(name: string) => t("close-tab", { name })}
      onSelect={handleSelect}
      onClose={handleClose}
    />
  );
}
