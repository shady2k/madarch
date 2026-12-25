import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const recordHeaderUi: UiToken = { name: "ui.record-header", version: "1.0.0" };

export function createRecordHeader() {
  return uiPlugin(recordHeaderUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.record-header",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
