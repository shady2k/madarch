import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const checkboxUi: UiToken = { name: "ui.checkbox", version: "1.0.0" };

export function createCheckbox() {
  return uiPlugin(checkboxUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.checkbox",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
