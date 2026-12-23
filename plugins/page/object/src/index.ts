import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { pageLocales, t } from "./messages.ts";

export const pageObjectUi: UiToken = { name: "page.object", version: "1.0.0" };

export function createPageObject() {
  return uiPlugin(pageObjectUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.object",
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
        nodes: [{ componentId: "page.object", instanceId: "object-main" }],
      },
    },
  ]);
}
