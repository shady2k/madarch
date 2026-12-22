import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const objectPageUi: UiToken = { name: "view.object-page", version: "1.0.0" };
export function createObjectPage() {
  return uiPlugin(objectPageUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.object",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "object",
      page: {
        id: "object",
        title: t("object"),
        locales: pageLocales,
        route: { prefix: "collection", arity: 3 },
        nodes: [{ componentId: "view.object", instanceId: "object-main" }],
      },
    },
  ]);
}
