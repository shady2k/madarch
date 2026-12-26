import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const progressBreakdownUi: UiToken = { name: "ui.progress-breakdown", version: "1.0.0" };

export function createProgressBreakdown() {
  return uiPlugin(progressBreakdownUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.progress-breakdown",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
