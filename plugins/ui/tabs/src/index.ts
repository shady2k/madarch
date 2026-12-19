import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const tabsUi: UiToken = { name: "ui.tabs.v1" };
export function createTabs() {
  return uiPlugin(tabsUi, {
    slot: "component.v1",
    componentId: "ui.tabs",
    entry: new URL("./browser.ts", import.meta.url).pathname,
  });
}
