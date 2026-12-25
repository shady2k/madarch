import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const textUi: UiToken = { name: "ui.text", version: "1.0.0" };

export function createText() {
  return uiPlugin(textUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.text",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
