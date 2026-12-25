import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const toastUi: UiToken = { name: "ui.toast", version: "1.0.0" };

export function createToast() {
  return uiPlugin(toastUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.toast",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
