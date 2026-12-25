import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const radioGroupUi: UiToken = { name: "ui.radio-group", version: "1.0.0" };

export function createRadioGroup() {
  return uiPlugin(radioGroupUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.radio-group",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
