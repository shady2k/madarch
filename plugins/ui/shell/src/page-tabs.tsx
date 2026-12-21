import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiShellProps, type UiTabsProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenPage {
  readonly key: string;
  readonly title: string;
  readonly route: readonly string[];
}

function resolveOpenPage(
  context: UiComponentContext,
  routeKey: string,
  activePage?: UiShellProps["activePage"],
): OpenPage | undefined {
  if (!activePage || hashHref(...activePage.route) !== routeKey) return undefined;
  const [, operation, id] = activePage.route;
  const collection = context.operations.find(({ name }) => name === operation)?.collection;
  const baseTitle = collection?.label ?? activePage.page.title ?? activePage.page.id;
  return { key: routeKey, title: id ? `${baseTitle} · ${id}` : baseTitle, route: activePage.route };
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
  const active = resolveOpenPage(context, routeKey, activePage);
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
