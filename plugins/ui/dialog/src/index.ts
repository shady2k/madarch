import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const dialogUi: UiToken = { name: "ui.dialog", version: "1.0.0" };

export function createDialog() {
  return uiPlugin(dialogUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.dialog",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
