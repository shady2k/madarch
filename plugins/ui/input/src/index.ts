import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const inputUi: UiToken = { name: "ui.input", version: "1.0.0" };

export function createInput() {
  return uiPlugin(inputUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.input",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
