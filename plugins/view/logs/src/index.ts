import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const logsUi: UiToken = { name: "view.logs", version: "1.0.0" };

export function createLogs() {
  return uiPlugin(logsUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.logs",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "logs",
      page: {
        id: "logs",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "logs" },
        nodes: [{ componentId: "view.logs", instanceId: "logs-main" }],
      },
    },
  ]);
}
