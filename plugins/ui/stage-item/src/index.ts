import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const stageItemUi: UiToken = { name: "ui.stage-item", version: "1.0.0" };

export function createStageItem() {
  return uiPlugin(stageItemUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.stage-item",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
