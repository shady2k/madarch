import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const buttonUi: UiToken = { name: "ui.button", version: "1.0.0" };

export function createButton() {
  return uiPlugin(buttonUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.button",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
