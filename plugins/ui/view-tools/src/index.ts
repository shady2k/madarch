import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const viewToolsUi: UiToken = { name: "ui.view-tools", version: "1.0.0" };
export function createViewTools() {
  return uiPlugin(viewToolsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.view-tools",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
