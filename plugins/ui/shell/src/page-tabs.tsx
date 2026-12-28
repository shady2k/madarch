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
  readonly scope: string;
  readonly href: string;
  readonly fallbackTitle: string;
  readonly pageId?: string;
}

function tabScope(key: string): string {
  const idx = key.indexOf("|");
  return idx >= 0 ? key.slice(0, idx) : "";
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

function routeFallbackTitle(activePage: NonNullable<UiShellProps["activePage"]>): string {
  const base = pageFallback(activePage);
  const id = activePage.route[2];
  return id ? `${base} · ${id}` : base;
}

function resolveOpenTab(
  activeTab: UiActiveTab | undefined,
  routeKey: string,
  activePage: UiShellProps["activePage"] | undefined,
): OpenTab | undefined {
  if (activeTab) {
    const fallbackTitle =
      activeTab.target.kind === "object"
        ? activeTab.target.ref.id
        : pageFallback(activePage) || activeTab.target.pageId;
    return { key: activeTab.key, scope: tabScope(activeTab.key), href: activeTab.href, fallbackTitle };
  }
  if (!activePage || hashHref(...activePage.route) !== routeKey) return undefined;
  return {
    key: routeKey,
    scope: "",
    href: routeKey,
    fallbackTitle: routeFallbackTitle(activePage),
    pageId: activePage.pageId,
  };
}

function upsertTab(previous: readonly OpenTab[], next: OpenTab): readonly OpenTab[] {
  const scoped = previous.filter(
    (item) =>
      item.scope === next.scope &&
      !(next.key !== hashHref() && item.key === hashHref() && next.pageId && item.pageId === next.pageId),
  );
  const existing = scoped.find((item) => item.key === next.key);
  if (!existing) return [...scoped, next];
  return existing.fallbackTitle === next.fallbackTitle && existing.href === next.href
    ? scoped
    : scoped.map((item) => (item.key === next.key ? next : item));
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

function useScopedTabs(active: OpenTab | undefined, current: boolean) {
  const [tabs, setTabs] = useState<readonly OpenTab[]>([]);
  useEffect(() => {
    if (!current || !active) return;
    setTabs((previous) => upsertTab(previous, active));
  }, [current, active?.key, active?.scope, active?.href, active?.fallbackTitle]);
  const visibleTabs = tabs.filter((item) => !active || item.scope === active.scope);
  return { visibleTabs, setTabs };
}

export function OpenPageTabs(p: OpenPageTabsProps): ReactElement {
  const { context, route, activeTab, activePage, pageTitles, onSelectTab, onCloseTab } = p;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const routeKey = hashHref(...route);
  const active = resolveOpenTab(activeTab, routeKey, activePage);
  const activeKey = active?.key ?? routeKey;
  const { visibleTabs, setTabs } = useScopedTabs(active, context.discoveryCurrent !== false);
  const handleSelect = (id: string) => {
    const found = visibleTabs.find((item) => item.key === id);
    if (found) navigateTab(found.href, onSelectTab);
  };
  const handleClose = (closed: string) => {
    const next = adjacentTab(visibleTabs, closed);
    if (!next) return;
    setTabs(visibleTabs.filter((item) => item.key !== closed));
    onCloseTab?.(closed);
    if (closed === activeKey) navigateTab(next.href, onSelectTab);
  };
  return (
    <Tabs
      items={visibleTabs.map((item) => ({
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
