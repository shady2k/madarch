import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiPageDefinition, type UiTabsProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenPage {
  readonly key: string;
  readonly title: string;
  readonly route: readonly string[];
}

function defaultPage(pages: readonly UiPageDefinition[]): UiPageDefinition | undefined {
  return (
    pages.find((page) => page.defaultRoute !== undefined && !page.defaultRoute.when) ??
    pages.find((page) => page.defaultRoute !== undefined)
  );
}

function matchRoutePage(pages: readonly UiPageDefinition[], route: readonly string[]): UiPageDefinition | undefined {
  const [head] = route;
  return pages.find(({ route: rule }) => {
    if (!rule || rule.prefix !== head) return false;
    return rule.arity === undefined || rule.arity === route.length;
  });
}

function namedPageTitle(pages: readonly UiPageDefinition[], id: string | undefined): string | undefined {
  if (!id) return undefined;
  return pages.find((page) => page.id === id)?.title ?? id;
}

function findPageTitle(
  pages: readonly UiPageDefinition[],
  route: readonly string[],
  activePage?: UiPageDefinition,
): string | undefined {
  const [head, second] = route;
  if (!head) return activePage?.title ?? defaultPage(pages)?.title;
  if (head === "page") return namedPageTitle(pages, second);
  return matchRoutePage(pages, route)?.title ?? head;
}

function resolvePage(context: UiComponentContext, route: readonly string[], activePage?: UiPageDefinition): OpenPage {
  const [, operation, id] = route;
  const collection = context.operations.find(({ name }) => name === operation)?.collection;
  const title = collection?.label ?? findPageTitle(context.pages ?? [], route, activePage) ?? t("home");
  return { key: hashHref(...route), title: id ? `${title} · ${id}` : title, route };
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
  readonly activePage?: UiPageDefinition;
}): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const active = resolvePage(context, route, activePage);
  const { key, title } = active;
  const [tabs, setTabs] = useState<readonly OpenPage[]>([]);
  useEffect(() => {
    setTabs((previous) => {
      const existing = previous.find((item) => item.key === key);
      if (!existing) return [...previous, { key, title, route }];
      return existing.title === title
        ? previous
        : previous.map((item) => (item.key === key ? { ...item, title } : item));
    });
  }, [key, title, route]);
  const onClose = (closed: string) => {
    const next = adjacentTab(tabs, closed);
    if (!next) return;
    setTabs(tabs.filter((item) => item.key !== closed));
    if (closed === key) activate(next.key);
  };
  return (
    <Tabs
      items={tabs.map((item) => ({ id: item.key, label: item.title, href: item.key }))}
      activeId={key}
      label={t("pages")}
      variant="chrome"
      closeLabel={(name: string) => t("close-tab", { name })}
      onSelect={activate}
      onClose={onClose}
    />
  );
}
