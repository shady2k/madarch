import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const viewSelectorUi: UiToken = { name: "ui.view-selector", version: "1.0.0" };
export function createViewSelector() {
  return uiPlugin(viewSelectorUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.view-selector",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
