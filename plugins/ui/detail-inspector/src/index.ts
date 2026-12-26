import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const detailInspectorUi: UiToken = { name: "ui.detail-inspector", version: "1.0.0" };

export function createDetailInspector() {
  return uiPlugin(detailInspectorUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.detail-inspector",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
