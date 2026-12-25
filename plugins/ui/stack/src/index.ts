import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const stackUi: UiToken = { name: "ui.stack", version: "1.0.0" };

export function createStack() {
  return uiPlugin(stackUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.stack",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
