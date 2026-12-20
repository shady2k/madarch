import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const filterBarUi: UiToken = { name: "ui.filter-bar.v1" };
export function createFilterBar() {
  return uiPlugin(filterBarUi, {
    slot: "component.v1",
    componentId: "ui.filter-bar",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
