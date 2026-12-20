import { useEffect, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface OpenPage {
  readonly key: string;
  readonly title: string;
  readonly route: readonly string[];
}

function resolvePage(context: UiComponentContext, route: readonly string[]): OpenPage {
  const [head, operation, id] = route;
  const collection = context.operations.find(({ name }) => name === operation)?.collection;
  const labels: Readonly<Record<string, string>> = {
    runs: t("runs"),
    logs: t("logs"),
    sources: t("sources"),
    onboarding: t("onboarding"),
  };
  const name = head === "page" ? operation : head;
  const title = collection?.label ?? (name ? (labels[name] ?? name) : t("home"));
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
}: {
  readonly context: UiComponentContext;
  readonly route: readonly string[];
}): ReactElement {
  const PageTabs = context.component("ui.page-tabs");
  const active = resolvePage(context, route);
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
    <PageTabs
      tabs={tabs}
      activeKey={key}
      label={t("pages")}
      closeLabel={(name: string) => t("close-tab", { name })}
      onActivate={activate}
      onClose={onClose}
    />
  );
}
