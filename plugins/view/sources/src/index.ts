import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sourcesUi: UiToken = { name: "view.sources", version: "1.0.0" };

export function createSources() {
  return uiPlugin(sourcesUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.sources",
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
        nodes: [{ componentId: "view.sources", instanceId: "sources-main" }],
      },
    },
  ]);
}
