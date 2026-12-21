import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionUi: UiToken = { name: "view.collection", version: "1.0.0" };
export function createCollection() {
  return uiPlugin(collectionUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.collection",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "collection",
      page: {
        id: "collection",
        title: t("collection"),
        locales: pageLocales,
        route: { prefix: "collection", arity: 2 },
        nodes: [{ componentId: "view.collection", instanceId: "collection-main" }],
      },
    },
  ]);
}
