import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const progressSummaryUi: UiToken = { name: "ui.progress-summary", version: "1.0.0" };

export function createProgressSummary() {
  return uiPlugin(progressSummaryUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.progress-summary",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
