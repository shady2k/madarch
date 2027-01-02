import { connectionsListOperation } from "@madarch/contract-fill";
import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sourcesUi: UiToken = { name: "page.sources", version: "1.0.0" };

export function createSources() {
  return uiPlugin(sourcesUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.sources",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "sources",
      page: {
        id: "sources",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "sources" },
        nav: { icon: "folder", section: "top", anyOperation: [connectionsListOperation.name] },
        nodes: [{ componentId: "page.sources", instanceId: "sources-main" }],
      },
    },
  ]);
}
