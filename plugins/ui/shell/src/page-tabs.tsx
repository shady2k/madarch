import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiShellProps, type UiTabsProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenPage {
  readonly key: string;
  readonly title: string;
  readonly route: readonly string[];
}

interface PageTitleDetail {
  readonly routeKey?: unknown;
  readonly title?: unknown;
}

const PAGE_TITLE_EVENT = "madarch:page-title";

function defaultTitle(context: UiComponentContext, activePage: NonNullable<UiShellProps["activePage"]>): string {
  const [, operation, id] = activePage.route;
  const collection = context.operations.find(({ name }) => name === operation)?.collection;
  const baseTitle = collection?.label ?? activePage.page.title ?? activePage.page.id;
  return id ? `${baseTitle} · ${id}` : baseTitle;
}

function resolveOpenPage(
  context: UiComponentContext,
  routeKey: string,
  activePage: UiShellProps["activePage"] | undefined,
  titles: Readonly<Record<string, string>>,
): OpenPage | undefined {
  if (!activePage || hashHref(...activePage.route) !== routeKey) return undefined;
  return { key: routeKey, title: titles[routeKey] ?? defaultTitle(context, activePage), route: activePage.route };
}

function upsertTab(previous: readonly OpenPage[], next: OpenPage): readonly OpenPage[] {
  const existing = previous.find((item) => item.key === next.key);
  if (!existing) return [...previous, next];
  return existing.title === next.title
    ? previous
    : previous.map((item) => (item.key === next.key ? { ...item, title: next.title } : item));
}

function activate(next: string): void {
  location.hash = next;
}

function adjacentTab(tabs: readonly OpenPage[], closed: string): OpenPage | undefined {
  const index = tabs.findIndex((item) => item.key === closed);
  return tabs[index + 1] ?? tabs[index - 1];
}

function usePageTitleOverrides(): Readonly<Record<string, string>> {
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({});
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTitle = (event: Event): void => {
      const detail = (event as CustomEvent<PageTitleDetail | undefined>).detail;
      if (typeof detail?.routeKey !== "string" || typeof detail.title !== "string" || !detail.title.trim()) return;
      const key = detail.routeKey;
      const title = detail.title.trim();
      setTitles((prev) => (prev[key] === title ? prev : { ...prev, [key]: title }));
    };
    window.addEventListener(PAGE_TITLE_EVENT, onTitle);
    return () => {
      window.removeEventListener(PAGE_TITLE_EVENT, onTitle);
    };
  }, []);
  return titles;
}

export function OpenPageTabs({
  context,
  route,
  activePage,
}: {
  readonly context: UiComponentContext;
  readonly route: readonly string[];
  readonly activePage?: UiShellProps["activePage"];
}): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const routeKey = hashHref(...route);
  const titles = usePageTitleOverrides();
  const active = resolveOpenPage(context, routeKey, activePage, titles);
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
      items={tabs.map((item) => ({ id: item.key, label: item.title, href: item.key }))}
      activeId={routeKey}
      label={t("pages")}
      variant="chrome"
      closeLabel={(name: string) => t("close-tab", { name })}
      onSelect={activate}
      onClose={onClose}
    />
  );
}
