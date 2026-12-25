import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const segmentedBarUi: UiToken = { name: "ui.segmented-bar", version: "1.0.0" };

export function createSegmentedBar() {
  return uiPlugin(segmentedBarUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.segmented-bar",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
