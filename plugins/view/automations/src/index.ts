import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const automationsUi: UiToken = { name: "view.automations", version: "1.0.0" };

export function createAutomationsView() {
  return uiPlugin(automationsUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.automations",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "automations",
      page: {
        id: "automations",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "automations" },
        nav: { icon: "activity", section: "bottom", anyOperation: ["automation.rule.list"] },
        nodes: [{ componentId: "view.automations", instanceId: "automations-main" }],
      },
    },
  ]);
}
