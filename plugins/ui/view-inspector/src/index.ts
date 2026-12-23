import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const viewInspectorUi: UiToken = { name: "ui.view-inspector", version: "1.0.0" };
export function createViewInspector() {
  return uiPlugin(viewInspectorUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.view-inspector",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
