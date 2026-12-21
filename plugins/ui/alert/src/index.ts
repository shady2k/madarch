import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const alertUi: UiToken = { name: "ui.alert", version: "1.0.0" };

export function createAlert() {
  return uiPlugin(alertUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.alert",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
