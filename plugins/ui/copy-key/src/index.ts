import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const copyKeyUi: UiToken = { name: "ui.copy-key", version: "1.0.0" };

export function createCopyKey() {
  return uiPlugin(copyKeyUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.copy-key",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
