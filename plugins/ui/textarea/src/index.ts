import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const textareaUi: UiToken = { name: "ui.textarea", version: "1.0.0" };

export function createTextarea() {
  return uiPlugin(textareaUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.textarea",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
