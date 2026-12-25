import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const actionBindingUi: UiToken = { name: "ui.action-binding", version: "1.0.0" };

export function createActionBinding() {
  return uiPlugin(actionBindingUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.action-binding",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
