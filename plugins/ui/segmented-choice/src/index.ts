import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const segmentedChoiceUi: UiToken = { name: "ui.segmented-choice", version: "1.0.0" };

export function createSegmentedChoice() {
  return uiPlugin(segmentedChoiceUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.segmented-choice",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
