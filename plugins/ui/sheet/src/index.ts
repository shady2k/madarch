import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sheetUi: UiToken = { name: "ui.sheet", version: "1.0.0" };

export function createSheet() {
  return uiPlugin(sheetUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.sheet",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
