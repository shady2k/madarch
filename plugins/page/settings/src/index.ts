import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { pageLocales, t } from "./messages.ts";
export const settingsUi: UiToken = { name: "page.settings", version: "1.0.0" };
export function createSettings() {
  return uiPlugin(settingsUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.settings",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.settings.sidebar",
      framework: "react",
      entry: new URL("./sidebar.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "settings",
      page: {
        id: "settings",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "settings" },
        nav: { icon: "settings", section: "bottom", sidebar: "page.settings.sidebar" },
        nodes: [{ componentId: "page.settings", instanceId: "settings-main" }],
      },
    },
  ]);
}
