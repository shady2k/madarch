import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const tabsUi: UiToken = { name: "ui.tabs", version: "1.0.0" };
export function createTabs() {
  return uiPlugin(tabsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.tabs",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
