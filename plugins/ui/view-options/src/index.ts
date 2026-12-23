import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const viewOptionsUi: UiToken = { name: "ui.view-options", version: "1.0.0" };
export function createViewOptions() {
  return uiPlugin(viewOptionsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.view-options",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
