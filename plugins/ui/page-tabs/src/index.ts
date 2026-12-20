import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const pageTabsUi: UiToken = { name: "ui.page-tabs", version: "1.0.0" };

export function createPageTabs() {
  return uiPlugin(pageTabsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.page-tabs",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
