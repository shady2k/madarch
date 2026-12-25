import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const recordSummaryUi: UiToken = { name: "ui.record-summary", version: "1.0.0" };

export function createRecordSummary() {
  return uiPlugin(recordSummaryUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.record-summary",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
