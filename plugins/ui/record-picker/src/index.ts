import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const recordPickerUi: UiToken = { name: "ui.record-picker", version: "1.0.0" };

export function createRecordPicker() {
  return uiPlugin(recordPickerUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.record-picker",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
