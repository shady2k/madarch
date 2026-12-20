import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const tableUi: UiToken = { name: "ui.table", version: "1.0.0" };
export function createTable() {
  return uiPlugin(tableUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.table",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
