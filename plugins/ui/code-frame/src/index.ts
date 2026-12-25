import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const codeFrameUi: UiToken = { name: "ui.code-frame", version: "1.0.0" };

export function createCodeFrame() {
  return uiPlugin(codeFrameUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.code-frame",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
