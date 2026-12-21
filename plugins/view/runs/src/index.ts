import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const runsUi: UiToken = { name: "view.runs", version: "1.0.0" };

export function createRuns() {
  return uiPlugin(runsUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.runs",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "runs",
      page: {
        id: "runs",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "runs" },
        nav: { icon: "history", section: "top", anyOperation: ["fill.status"] },
        nodes: [{ componentId: "view.runs", instanceId: "runs-main" }],
      },
    },
  ]);
}
