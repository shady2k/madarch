import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const filterBarUi: UiToken = { name: "ui.filter-bar", version: "1.0.0" };
export function createFilterBar() {
  return uiPlugin(filterBarUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.filter-bar",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
