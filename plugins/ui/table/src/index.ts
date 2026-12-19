import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const tableUi: UiToken = { name: "ui.table.v1" };
export function createTable() {
  return uiPlugin(tableUi, {
    slot: "component.v1",
    componentId: "ui.table",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
