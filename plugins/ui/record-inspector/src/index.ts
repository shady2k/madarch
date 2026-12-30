import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const recordInspectorUi: UiToken = { name: "ui.record-inspector", version: "1.0.0" };

export function createRecordInspector() {
  return uiPlugin(recordInspectorUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.record-inspector",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
